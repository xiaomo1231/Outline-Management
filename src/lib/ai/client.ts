import { isTauri } from "../db";
import { addUsage, getSetting } from "../repo";
import { getSecret } from "../secret";
import { today } from "../util";

/** 接入哪家的接口。都走 OpenAI 兼容的 /chat/completions */
export type Provider = "deepseek" | "gemini" | "custom";

export interface ProviderInfo {
  name: string;
  baseUrl: string;
  model: string;
  writeModel: string;
  /** 申请密钥的网页 */
  keyUrl?: string;
  keyHint: string;
}
export const PROVIDERS: Record<Provider, ProviderInfo> = {
  deepseek: { name: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat", writeModel: "deepseek-chat", keyUrl: "https://platform.deepseek.com/api_keys", keyHint: "sk-…" },
  gemini: {
    name: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-flash-latest",
    writeModel: "gemini-pro-latest",
    keyUrl: "https://aistudio.google.com/apikey",
    keyHint: "AIza…",
  },
  custom: { name: "自定义接口", baseUrl: "", model: "", writeModel: "", keyHint: "没有密钥可以不填" },
};
const isProvider = (p: unknown): p is Provider => p === "deepseek" || p === "gemini" || p === "custom";

/** 某家接口的地址和模型；切换服务商时把原来那家的存起来，切回去还在 */
export interface ProviderProfile {
  baseUrl: string;
  model: string;
  writeModel: string;
}

export interface AiSettings {
  provider: Provider;
  baseUrl: string;
  /** 日常用的模型：起草、梳理、聊天 */
  model: string;
  /** 写正文和深度检查用的模型 */
  writeModel: string;
  temperature: number;
  /** 每天的 token 上限，0 表示不限 */
  dailyLimit: number;
  profiles?: Partial<Record<Provider, ProviderProfile>>;
}
export const DEFAULT_AI: AiSettings = { provider: "deepseek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat", writeModel: "deepseek-chat", temperature: 1.0, dailyLimit: 0 };

export async function aiSettings(): Promise<AiSettings> {
  const saved = await getSetting<Partial<AiSettings>>("ai", {});
  // 没存的字段按所选服务商的默认值补，不要拿 DeepSeek 的模型名去调 Gemini
  const pre = PROVIDERS[isProvider(saved.provider) ? saved.provider : "deepseek"];
  return normAi({ ...DEFAULT_AI, baseUrl: pre.baseUrl, model: pre.model, writeModel: pre.writeModel, ...saved });
}

/** 设置里填错的值规整一下：温度夹到 0–2，模型名去空格、空了用默认 */
export function normAi(a: AiSettings): AiSettings {
  const t = Number(a.temperature);
  const provider = isProvider(a.provider) ? a.provider : "deepseek";
  const pre = PROVIDERS[provider];
  // Gemini 的地址是固定的；其他的空了用默认
  const baseUrl = provider === "gemini" ? pre.baseUrl : String(a.baseUrl ?? "").trim() || pre.baseUrl;
  const model = String(a.model ?? "").trim() || pre.model;
  return {
    ...a,
    provider,
    baseUrl,
    model,
    // 自定义接口没有默认模型，写正文的模型空着就跟日常模型一样
    writeModel: String(a.writeModel ?? "").trim() || pre.writeModel || model,
    temperature: Number.isFinite(t) ? Math.min(2, Math.max(0, t)) : DEFAULT_AI.temperature,
  };
}

/** 切换服务商：存下当前这家的地址和模型，换上目标那家上次用的（没有就用默认） */
export function switchProvider(a: AiSettings, to: Provider): AiSettings {
  if (a.provider === to) return a;
  const profiles = { ...a.profiles, [a.provider]: { baseUrl: a.baseUrl, model: a.model, writeModel: a.writeModel } };
  const pre = PROVIDERS[to];
  const p = profiles[to] ?? { baseUrl: pre.baseUrl, model: pre.model, writeModel: pre.writeModel };
  return { ...a, provider: to, profiles, ...p };
}

/** 各家的密钥分开存，切换服务商不会丢 */
export const keyName = (p: Provider) => p;

export function providerName(a: Pick<AiSettings, "provider">): string {
  return PROVIDERS[a.provider]?.name ?? "AI 接口";
}

/** 能不能调 AI：有密钥，或者是不需要密钥的自定义接口（比如本机的 Ollama） */
export async function aiReady(): Promise<boolean> {
  try {
    const cfg = await aiSettings();
    if (cfg.provider === "custom") return !!cfg.baseUrl;
    return !!(await getSecret(keyName(cfg.provider)));
  } catch {
    return false;
  }
}

/** 设置改了或调用了 AI 后发这个事件，界面上显示的模型名跟着刷新 */
export const AI_CHANGED = "moshu:ai-changed";
export function notifyAi() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(AI_CHANGED));
}

/** 最近一次实际调用：服务商名、请求的模型、接口返回的模型名（Gemini 的 latest 会返回具体版本） */
export interface LastCall {
  provider: string;
  asked: string;
  model: string;
  at: number;
}
let lastCall: LastCall | null = null;
export const getLastCall = () => lastCall;
function noteCall(provider: string, asked: string, model: unknown) {
  const m = typeof model === "string" && model.trim() ? model.trim().replace(/^models\//, "") : asked;
  if (lastCall && lastCall.provider === provider && lastCall.asked === asked && lastCall.model === m) {
    lastCall.at = Date.now();
    return;
  }
  lastCall = { provider, asked, model: m, at: Date.now() };
  notifyAi();
}

export class AiError extends Error {
  constructor(msg: string, public code: "nokey" | "http" | "net" | "limit" | "abort" | "parse") {
    super(msg);
  }
}

export interface Msg {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}
export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
export interface ToolDef {
  type: "function";
  function: { name: string; description: string; parameters: object };
}
export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  prompt_cache_hit_tokens?: number;
}

async function doFetch(url: string, init: RequestInit): Promise<Response> {
  if (isTauri) {
    // 走原生网络层，绕开浏览器的跨域限制
    const { fetch: tfetch } = await import("@tauri-apps/plugin-http");
    return tfetch(url, init);
  }
  return fetch(url, init);
}

async function prepare() {
  const cfg = await aiSettings();
  const name = providerName(cfg);
  if (!cfg.baseUrl) throw new AiError("还没有填自定义接口的地址，请到「设置」里填写。", "nokey");
  if (!cfg.model) throw new AiError("还没有填模型名，请到「设置 → AI 接口」里填写。", "nokey");
  const key = await getSecret(keyName(cfg.provider));
  if (!key && cfg.provider !== "custom") throw new AiError(`还没有填 ${name} 密钥，请到「设置」里填写。`, "nokey");
  if (cfg.dailyLimit > 0) {
    const { getUsage } = await import("../repo");
    // 只看今天的用量；最近一条记录可能是哪天的
    const u = (await getUsage(1))[0];
    if (u && u.day === today() && u.prompt + u.completion > cfg.dailyLimit) throw new AiError(`今天的用量已经超过你设的上限（${cfg.dailyLimit} token），可以在「设置」里调整。`, "limit");
  }
  return { cfg, key, name };
}

function headers(key: string): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (key) h.Authorization = "Bearer " + key;
  return h;
}

const endpoint = (cfg: AiSettings, path: string) => cfg.baseUrl.replace(/\/+$/, "") + path;

export interface ChatOpts {
  model?: "main" | "write";
  json?: boolean;
  temperature?: number;
  tools?: ToolDef[];
  maxTokens?: number;
  signal?: AbortSignal;
  /** 传入后用流式返回，每收到一段就回调 */
  onDelta?: (text: string) => void;
}
export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  usage: Usage | null;
}

export async function chat(messages: Msg[], o: ChatOpts = {}): Promise<ChatResult> {
  const { cfg, key, name } = await prepare();
  const body: any = {
    model: o.model === "write" ? cfg.writeModel : cfg.model,
    messages,
    temperature: o.temperature ?? cfg.temperature,
    stream: !!o.onDelta,
  };
  if (o.maxTokens) body.max_tokens = o.maxTokens;
  if (o.json) body.response_format = { type: "json_object" };
  if (o.tools?.length) body.tools = o.tools;
  if (o.onDelta) body.stream_options = { include_usage: true };
  const send = async () => {
    try {
      return await doFetch(endpoint(cfg, "/chat/completions"), { method: "POST", headers: headers(key), body: JSON.stringify(body), signal: o.signal });
    } catch (e: any) {
      if (e?.name === "AbortError") throw new AiError("已停止", "abort");
      throw new AiError(`连不上 ${name}：` + (e?.message || e), "net");
    }
  };
  let res = await send();
  // 有的兼容接口不认 response_format，去掉再试一次；提示词里本来就要求返回 JSON
  if (res.status === 400 && body.response_format) {
    delete body.response_format;
    res = await send();
  }
  if (!res.ok) await httpError(res, name);
  // 流式的用量在 readStream 里记，截断报错前也要记上
  if (o.onDelta && res.body) return readStream(res, o.onDelta, o.signal, name, (m) => noteCall(name, body.model, m));
  const j = await readJson(res, name);
  noteCall(name, body.model, j.model);
  const m = j.choices?.[0]?.message;
  if (!m) throw new AiError(`${name} 返回的内容无法识别，请稍后重试。` + (j.error?.message ? "（" + String(j.error.message).slice(0, 200) + "）" : ""), "parse");
  const out: ChatResult = { content: m.content ?? "", toolCalls: m.tool_calls ?? [], usage: j.usage ?? null };
  if (out.usage) await addUsage(out.usage.prompt_tokens, out.usage.prompt_cache_hit_tokens ?? 0, out.usage.completion_tokens).catch(() => {});
  return out;
}

/** 非 2xx：按状态码给出能看懂的原因 */
async function httpError(res: Response, name = "AI 接口"): Promise<never> {
  const t = await res.text().catch(() => "");
  const hint = /location is not supported/i.test(t)
    ? "Google 不对你当前所在的地区开放 Gemini 接口，需要换个能用的网络（比如开系统代理）再试。"
    : /api key not valid|API_KEY_INVALID/i.test(t)
      ? "密钥不对或已失效。"
      : res.status === 401
        ? "密钥不对或已失效。"
        : res.status === 403
          ? "密钥没有权限，或这个地区不能用。"
        : res.status === 402
          ? "账户余额不足。"
          : res.status === 404
            ? "接口地址或模型名不对，检查一下设置。"
            : res.status === 429
              ? "请求太频繁或额度用完了，稍后再试。"
              : "";
  throw new AiError(`${name} 返回 ${res.status}。${hint}${t.slice(0, 200)}`, "http");
}

/** 200 但包体不是 JSON（网关页面、空包体）时给可读的提示 */
async function readJson(res: Response, name = "AI 接口"): Promise<any> {
  try {
    const j = await res.json();
    if (j && typeof j === "object") return j;
  } catch {
    /* 下面统一报错 */
  }
  throw new AiError(`${name} 返回的内容无法识别，请稍后重试。`, "parse");
}

function isAbort(e: any, signal?: AbortSignal) {
  return e?.name === "AbortError" || !!signal?.aborted;
}

async function readStream(res: Response, onDelta: (t: string) => void, signal?: AbortSignal, name = "AI 接口", onModel?: (m: unknown) => void): Promise<ChatResult> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let content = "";
  let usage: Usage | null = null;
  const tools: ToolCall[] = [];
  // 收到 [DONE] 或 finish_reason 才算正常结束；length 表示被长度上限截断
  let finish = "";
  let gotDone = false;
  for (;;) {
    let r: ReadableStreamReadResult<Uint8Array>;
    try {
      r = await reader.read();
    } catch (e: any) {
      if (isAbort(e, signal)) throw new AiError("已停止", "abort");
      throw new AiError(`和 ${name} 的连接中途断开，结果可能不完整，请重试。`, "net");
    }
    const { done, value } = r;
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        gotDone = true;
        continue;
      }
      try {
        const j = JSON.parse(data);
        if (onModel) {
          onModel(j.model);
          onModel = undefined;
        }
        if (j.usage) usage = j.usage;
        if (j.choices?.[0]?.finish_reason) finish = j.choices[0].finish_reason;
        const d = j.choices?.[0]?.delta;
        if (d?.content) {
          content += d.content;
          onDelta(d.content);
        }
        for (const tc of d?.tool_calls ?? []) {
          const t = (tools[tc.index] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
          if (tc.id) t.id = tc.id;
          if (tc.function?.name) t.function.name += tc.function.name;
          if (tc.function?.arguments) t.function.arguments += tc.function.arguments;
        }
      } catch {
        /* 半截的行等下一段 */
      }
    }
  }
  if (usage) await addUsage(usage.prompt_tokens, usage.prompt_cache_hit_tokens ?? 0, usage.completion_tokens).catch(() => {});
  if (signal?.aborted) throw new AiError("已停止", "abort");
  if (finish === "length") throw new AiError("AI 输出到了长度上限，后面被截断了，结果不完整。", "parse");
  if (!gotDone && !finish) throw new AiError(`和 ${name} 的连接中途断开，结果可能不完整，请重试。`, "net");
  return { content, toolCalls: tools.filter(Boolean), usage };
}

/** 让模型返回 JSON 并解析；解析失败重试一次 */
export async function chatJson<T>(messages: Msg[], o: ChatOpts = {}): Promise<T> {
  for (let i = 0; i < 2; i++) {
    const r = await chat(messages, { ...o, json: true });
    try {
      const t = r.content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "");
      return JSON.parse(t) as T;
    } catch {
      if (i === 1) throw new AiError("AI 返回的内容格式不对，请再试一次。", "parse");
    }
  }
  throw new AiError("AI 返回的内容格式不对", "parse");
}

export async function listModels(): Promise<string[]> {
  const { cfg, key, name } = await prepare();
  let res: Response;
  try {
    res = await doFetch(endpoint(cfg, "/models"), { headers: headers(key) });
  } catch (e: any) {
    throw new AiError(`连不上 ${name}：` + (e?.message || e), "net");
  }
  if (!res.ok) await httpError(res, name);
  const j = await readJson(res, name);
  // Gemini 列出来的是 models/gemini-…，调用时用不带前缀的名字
  return (Array.isArray(j.data) ? j.data : []).map((m: any) => String(m?.id ?? "").replace(/^models\//, "")).filter(Boolean);
}

export function errText(e: unknown): string {
  return e instanceof AiError ? e.message : "出错了：" + ((e as any)?.message || String(e));
}
