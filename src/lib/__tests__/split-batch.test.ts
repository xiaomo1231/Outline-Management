import { describe, expect, it, vi } from "vitest";

// 按提示词回答：规划段落时给段，拆章时按「一共 N 章」给 N 章，章名带上全书章号方便检查顺序
const prompts: string[] = [];
let short = 0;
vi.mock("../repo", () => ({ getSetting: async (_k: string, fb: unknown) => fb, saveDoc: async () => {}, addUsage: async () => {}, getUsage: async () => [] }));
vi.mock("../memory", () => ({ getBible: async () => ({ text: "", at: 0 }), items: async () => [], voteHit: async () => {}, getResident: async () => null }));
vi.mock("../ai/client", async (orig) => ({
  ...((await orig()) as object),
  chatJson: async (msgs: { content: string }[], o: { signal?: AbortSignal } = {}) => {
    const { AiError } = (await orig()) as any;
    if (o.signal?.aborted) throw new AiError("已停止", "abort");
    const p = msgs[msgs.length - 1].content;
    prompts.push(p);
    const segs = p.match(/分成 (\d+) 段/);
    if (segs && p.includes('"segs"')) return { segs: Array.from({ length: +segs[1] }, (_, i) => `第${i + 1}段的走向`) };
    const m = p.match(/全书第 (\d+)–(\d+) 章/) ;
    const k = +(p.match(/一共 (\d+) 章，按顺序/)?.[1] ?? p.match(/拆成 (\d+) 章，按顺序/)?.[1] ?? 0);
    const from = m ? +m[1] : 1;
    const n = short > 0 ? (short--, k - 3) : k;
    return { chapters: Array.from({ length: n }, (_, i) => ({ t: `章${from + i}`, ol: `大纲${from + i}`, scenes: [{ t: "场", goal: "g", conf: "c", who: ["甲"] }] })) };
  },
  chat: async () => ({ content: "", toolCalls: [], usage: null }),
}));
vi.mock("../ai/context", async (orig) => ({
  ...((await orig()) as object),
  stablePrefix: async (_c: unknown, s: string) => s,
  priorStory: async () => ({ text: "", refs: [], names: [] }),
}));

import { emptySetup } from "../style";
import { splitPlan, splitVolume, SPLIT_BATCH, type SplitProgress } from "../ai/tasks";

const ctx = (pre = 0) =>
  ({
    work: { id: "w" },
    vols: [
      { id: "v1", title: "第一卷", chapters: Array.from({ length: pre }, (_, i) => ({ id: "c" + i, title: "", status: "大纲", scenes: [] })) },
      { id: "v2", title: "第二卷", outline: "主角进京，一路升级打怪。", chapters: [] },
    ],
    chars: [],
    events: [],
    plan: [],
    style: emptySetup(),
    calls: [],
    changesets: [],
  }) as any;

describe("AI 拆章分批接力", () => {
  it("分段分批：批不超过 SPLIT_BATCH，首尾相接，覆盖全部章", () => {
    for (const n of [21, 40, 41, 999, 1000, 2000]) {
      const { segs, batches } = splitPlan(n);
      expect(segs.length).toBeLessThanOrEqual(50);
      expect(batches[0].a).toBe(0);
      expect(batches[batches.length - 1].b).toBe(n);
      batches.forEach((b, i) => {
        expect(b.b - b.a).toBeGreaterThan(0);
        expect(b.b - b.a).toBeLessThanOrEqual(SPLIT_BATCH);
        if (i) expect(b.a).toBe(batches[i - 1].b);
      });
    }
  });

  it("20 章以内还是一次拆完", async () => {
    prompts.length = 0;
    const list = await splitVolume(ctx(), 1, 12);
    expect(list).toHaveLength(12);
    expect(prompts).toHaveLength(1);
  });

  it("1000 章：先规划 50 段，再分 50 批拆，按顺序接起来，章号接着上一卷", async () => {
    prompts.length = 0;
    const seen: SplitProgress[] = [];
    const list = await splitVolume(ctx(30), 1, 1000, { onProgress: (p) => seen.push(p) });
    expect(list).toHaveLength(1000);
    expect(list[0].t).toBe("章31");
    expect(list[999].t).toBe("章1030");
    expect(list.every((x, i) => x.t === `章${31 + i}`)).toBe(true);
    expect(prompts).toHaveLength(1 + 50);
    // 第二批起带上前面刚拆好的章，接着往下写
    expect(prompts[2]).toContain("第50章「章50」");
    expect(prompts[2]).toContain("第2段的走向");
    expect(seen[seen.length - 1].done).toBe(1000);
  });

  it("少给了章会再要一次", async () => {
    prompts.length = 0;
    short = 1;
    const list = await splitVolume(ctx(), 1, 40);
    expect(list).toHaveLength(40);
    expect(prompts).toHaveLength(1 + 2 + 1);
  });

  it("中途停止：抛出停止，已拆好的章在进度里拿得到", async () => {
    const stop = new AbortController();
    let last: SplitProgress | null = null;
    await expect(
      splitVolume(ctx(), 1, 100, {
        signal: stop.signal,
        onProgress: (p) => {
          last = p;
          if (p.done >= 40) stop.abort();
        },
      }),
    ).rejects.toThrow("已停止");
    expect(last!.list).toHaveLength(40);
  });
});
