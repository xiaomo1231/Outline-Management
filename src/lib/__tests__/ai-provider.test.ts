import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

let settings: Record<string, unknown> = {};
let secrets: Record<string, string> = {};
vi.mock("../repo", () => ({
  getSetting: async (k: string, fb: unknown) => settings[k] ?? fb,
  addUsage: async () => {},
  getUsage: async () => [],
}));
vi.mock("../secret", () => ({ getSecret: async (n: string) => secrets[n] ?? "" }));
vi.mock("../db", () => ({ isTauri: false }));

import { DEFAULT_AI, PROVIDERS, aiReady, chat, chatJson, getLastCall, listModels, normAi, switchProvider } from "../ai/client";

let fetchMock: ReturnType<typeof vi.fn>;
const ok = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
beforeEach(() => {
  settings = {};
  secrets = {};
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("AI 服务商", () => {
  it("旧设置没有 provider，按 DeepSeek 处理", async () => {
    expect(normAi({ ...DEFAULT_AI, provider: undefined as any }).provider).toBe("deepseek");
    secrets.deepseek = "sk-1";
    settings.ai = { model: "deepseek-chat" };
    fetchMock.mockResolvedValue(ok("好"));
    await chat([]);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.deepseek.com/chat/completions");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer sk-1");
  });

  it("Gemini 用固定地址和 Gemini 自己的密钥", async () => {
    secrets.deepseek = "sk-1";
    settings.ai = { provider: "gemini", baseUrl: "https://乱填的" };
    expect(await aiReady()).toBe(false);
    secrets.gemini = "AIza-x";
    expect(await aiReady()).toBe(true);
    fetchMock.mockResolvedValue(ok("好"));
    await chat([], { model: "write" });
    expect(fetchMock.mock.calls[0][0]).toBe(PROVIDERS.gemini.baseUrl + "/chat/completions");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer AIza-x");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe(PROVIDERS.gemini.writeModel);
  });

  it("没填 Gemini 密钥时提示填 Gemini 密钥", async () => {
    settings.ai = { provider: "gemini" };
    await expect(chat([])).rejects.toThrow("Gemini 密钥");
  });

  it("自定义接口可以不填密钥，不带 Authorization；写正文模型空着用日常模型", async () => {
    settings.ai = { provider: "custom", baseUrl: "http://localhost:11434/v1/", model: "qwen3", writeModel: "" };
    expect(await aiReady()).toBe(true);
    fetchMock.mockResolvedValue(ok("好"));
    await chat([], { model: "write" });
    expect(fetchMock.mock.calls[0][0]).toBe("http://localhost:11434/v1/chat/completions");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe("qwen3");
  });

  it("自定义接口没填地址或模型时给出提示", async () => {
    settings.ai = { provider: "custom", baseUrl: "", model: "" };
    expect(await aiReady()).toBe(false);
    await expect(chat([])).rejects.toThrow("自定义接口的地址");
    settings.ai = { provider: "custom", baseUrl: "https://x.com/v1", model: "" };
    await expect(chat([])).rejects.toThrow("模型名");
  });

  it("接口不认 response_format 时去掉再试一次", async () => {
    secrets.gemini = "k";
    settings.ai = { provider: "gemini" };
    fetchMock.mockResolvedValueOnce(new Response("bad response_format", { status: 400 })).mockResolvedValueOnce(ok('{"a":1}'));
    expect(await chatJson<{ a: number }>([])).toEqual({ a: 1 });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).response_format).toBeTruthy();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).response_format).toBeUndefined();
  });

  it("模型列表去掉 models/ 前缀；报错带服务商名字", async () => {
    secrets.gemini = "k";
    settings.ai = { provider: "gemini" };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: "models/gemini-flash-latest" }, { id: "x" }] }), { status: 200 }));
    expect(await listModels()).toEqual(["gemini-flash-latest", "x"]);
    fetchMock.mockResolvedValueOnce(new Response('{"error":{"message":"User location is not supported for the API use."}}', { status: 400 }));
    await expect(listModels()).rejects.toThrow(/Gemini 返回 400.*地区/);
  });

  it("切换服务商保留各家的地址和模型", () => {
    let a = normAi({ ...DEFAULT_AI, baseUrl: "https://代理.example/v1", model: "deepseek-reasoner" });
    a = switchProvider(a, "custom");
    expect(a).toMatchObject({ provider: "custom", baseUrl: "", model: "" });
    a = switchProvider({ ...a, baseUrl: "https://openrouter.ai/api/v1", model: "m1" }, "gemini");
    expect(a).toMatchObject({ provider: "gemini", model: PROVIDERS.gemini.model });
    a = switchProvider(a, "deepseek");
    expect(a).toMatchObject({ provider: "deepseek", baseUrl: "https://代理.example/v1", model: "deepseek-reasoner" });
    a = switchProvider(a, "custom");
    expect(a).toMatchObject({ baseUrl: "https://openrouter.ai/api/v1", model: "m1" });
  });

  it("记下最近一次实际调用的模型（接口返回的名字）", async () => {
    secrets.gemini = "k";
    settings.ai = { provider: "gemini" };
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ model: "models/gemini-3.8-flash", choices: [{ message: { content: "好" } }] }), { status: 200 }));
    await chat([]);
    expect(getLastCall()).toMatchObject({ provider: "Gemini", asked: "gemini-flash-latest", model: "gemini-3.8-flash" });
    const enc = new TextEncoder();
    fetchMock.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(enc.encode('data: {"model":"gemini-3.5-pro","choices":[{"delta":{"content":"甲"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
            c.close();
          },
        }),
        { status: 200 },
      ),
    );
    await chat([], { model: "write", onDelta: () => {} });
    expect(getLastCall()).toMatchObject({ asked: "gemini-pro-latest", model: "gemini-3.5-pro" });
  });
});
