import { describe, expect, it, vi } from "vitest";

// 卷纲拆章：在卷末追加、已写正文的章带上正文概要、接上一卷钩子和时间线天数
const prompts: string[] = [];
vi.mock("../repo", () => ({
  getSetting: async (_k: string, fb: unknown) => fb,
  saveDoc: async () => {},
  addUsage: async () => {},
  getUsage: async () => [],
  allTexts: async () => [{ id: "c1", plain: "林舟在码头找到了沉船名单。", words: 12 }],
}));
vi.mock("../memory", () => ({ getBible: async () => ({ text: "", at: 0 }), items: async () => [], voteHit: async () => {}, getResident: async () => null }));
vi.mock("../ai/archive", async (orig) => ({ ...((await orig()) as object), archiveMap: async () => new Map([["c1", { summary: "林舟查到父亲在沉船名单上" }]]) }));
vi.mock("../ai/client", async (orig) => ({
  ...((await orig()) as object),
  chatJson: async (msgs: { content: string }[]) => {
    const p = msgs[msgs.length - 1].content;
    prompts.push(p);
    const k = +(p.match(/(?:规划|拆成) (\d+) 章，按顺序/)?.[1] ?? 0);
    return { chapters: Array.from({ length: k }, (_, i) => ({ t: `新${i + 1}`, ol: `大纲${i + 1}`, scenes: [] })) };
  },
  chat: async () => ({ content: "", toolCalls: [], usage: null }),
}));
vi.mock("../ai/context", async (orig) => ({
  ...((await orig()) as object),
  stablePrefix: async (_c: unknown, s: string) => s,
  priorStory: async (_c: unknown, no: number) => ({ text: `前文到第${no - 1}章`, refs: [], names: [] }),
}));

import { emptySetup } from "../style";
import { lastDay, splitVolume } from "../ai/tasks";
import { allChapters, applyVolumeSplit } from "../outline";

const ctx = () =>
  ({
    work: { id: "w" },
    vols: [
      { id: "v1", title: "第一卷", hook: "苏晚失踪", chapters: [{ id: "c0", title: "雨夜", status: "已写", scenes: [] }] },
      { id: "v2", title: "第二卷", outline: "码头查案。", chapters: [{ id: "c1", title: "码头", status: "已写", scenes: [] }, { id: "c2", title: "", status: "大纲", scenes: [] }] },
    ],
    chars: [],
    events: [{ id: "e1", day: 5, ch: "c0", t: "x", who: "", ty: "main" }],
    plan: [],
    style: emptySetup(),
    calls: [],
    changesets: [],
  }) as any;

describe("卷纲拆章：追加和已写章", () => {
  it("追加：从本卷最后一章后面接着规划，不再列已有的章，带上时间线天数", async () => {
    prompts.length = 0;
    const list = await splitVolume(ctx(), 1, 3, { append: true });
    expect(list).toHaveLength(3);
    const p = prompts[0];
    expect(p).toContain("已经写到第 3 章");
    expect(p).not.toContain("这一卷已经有的章");
    expect(p).toContain("第 5 天");
  });

  it("重新规划：已写正文的章带上正文概要，并要求大纲照着正文", async () => {
    prompts.length = 0;
    await splitVolume(ctx(), 1, 3);
    const p = prompts[0];
    expect(p).toContain("已写正文，正文讲的是：林舟查到父亲在沉船名单上");
    expect(p).toContain("不能改掉正文里已经发生的事");
  });

  it("新一卷的第一章：带上一卷卷末钩子", async () => {
    prompts.length = 0;
    const c = ctx();
    c.vols[1].chapters = [];
    await splitVolume(c, 1, 2);
    expect(prompts[0]).toContain("上一卷「第一卷」的卷末钩子：苏晚失踪");
  });

  it("写进大纲：start 之后全部新建，已有的章不动", () => {
    const c = ctx();
    const res = applyVolumeSplit(c.vols, c.events, 1, [{ t: "甲", ol: "a", scenes: [] }, { t: "乙", ol: "b", scenes: [] }], false, [], 2);
    expect(res).toEqual({ filled: 0, added: 2, scenes: 0 });
    expect(c.vols[1].chapters.map((x: any) => x.title)).toEqual(["码头", "", "甲", "乙"]);
    expect(c.vols[1].chapters[1].ol).toBeUndefined();
  });

  it("lastDay 只看前面的章", () => {
    const c = ctx();
    expect(lastDay(c.events, allChapters(c.vols), 2)).toBe(5);
    expect(lastDay(c.events, allChapters(c.vols), 1)).toBe(0);
  });
});
