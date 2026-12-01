import { beforeEach, describe, expect, it, vi } from "vitest";

// 生成前补归档：要补的几章一起跑、只等自己那几章、最多等一会儿，超时不挡生成
const calls: string[] = [];
let gate: Promise<void> = Promise.resolve();
const texts = [1, 2, 3, 4].map((i) => ({ id: "c" + i, plain: "正文".repeat(400) + i, words: 800, updated: 0 }));
vi.mock("../repo", () => ({
  getSetting: async (_k: string, fb: unknown) => (_k === "ai" ? { provider: "custom", baseUrl: "http://x", model: "m" } : fb),
  saveDoc: async () => {},
  loadDoc: async (_w: string, _k: string, fb: unknown) => fb,
  addUsage: async () => {},
  getUsage: async () => [],
  allTexts: async () => texts,
  loadText: async (id: string) => texts.find((t) => t.id === id) ?? null,
  loadArchive: async (id: string) => saved.get(id) ?? null,
  saveArchive: async (_w: string, id: string, plain: string, a: unknown) => void saved.set(id, { id, plain, data: JSON.stringify(a), at: 0 }),
  allArchives: async () => [...saved.values()],
}));
const saved = new Map<string, { id: string; plain: string; data: string; at: number }>();
vi.mock("../memory", () => ({ getBible: async () => ({ text: "", at: 0 }), items: async () => [], voteHit: async () => {}, getResident: async () => null, replaceChapterFacts: async () => {} }));
vi.mock("../ai/client", async (orig) => ({
  ...((await orig()) as object),
  aiReady: async () => true,
  chatJson: async (msgs: { content: string }[]) => {
    calls.push(msgs[1].content.slice(0, 4));
    await gate;
    return { summary: "摘要", end: "", facts: [], done: [], changes: [] };
  },
}));

import { useStore } from "../store";
import { check, ensureFresh } from "../ai/archive";

const vols = [{ id: "v", title: "一", chapters: [1, 2, 3, 4, 5].map((i) => ({ id: "c" + i, title: "", status: "写作中", scenes: [], ol: "" })) }];

beforeEach(() => {
  calls.length = 0;
  saved.clear();
  gate = Promise.resolve();
  useStore.setState({ work: { id: "w" } as any, vols: vols as any, chars: [], events: [], changesets: [] });
});

describe("生成前补归档", () => {
  it("前三章一起归档，不一章一章排队", async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const p = ensureFresh("w", 5, 3, () => {}, undefined, 5000);
    await new Promise((r) => setTimeout(r, 20));
    // 三章的请求都已经发出去了，还没有一章回来
    expect(calls.length).toBe(3);
    open();
    expect(await p).toBe(3);
    expect([...saved.keys()].sort()).toEqual(["c2", "c3", "c4"]);
  });

  it("超过等待上限就不等了，归档在后台接着跑完", async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const steps: string[] = [];
    const t = Date.now();
    const n = await ensureFresh("w", 5, 3, (s) => steps.push(s), undefined, 50);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(n).toBe(0);
    expect(steps[0]).toContain("先整理第2、3、4章");
    expect(steps[steps.length - 1]).toContain("还没整理完");
    open();
    await new Promise((r) => setTimeout(r, 20));
    expect(saved.size).toBe(3);
  });

  it("后台正在归档的章，等那一份，不重复调 AI", async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const bg = check("c4");
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.length).toBe(1);
    const p = ensureFresh("w", 5, 1, () => {}, undefined, 5000);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.length).toBe(1);
    open();
    await p;
    await bg;
    expect(calls.length).toBe(1);
  });

  it("点了停止就不再等", async () => {
    gate = new Promise(() => {});
    const ac = new AbortController();
    const p = ensureFresh("w", 5, 3, () => {}, ac.signal, 5000);
    await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    expect(await p).toBe(0);
  });
});
