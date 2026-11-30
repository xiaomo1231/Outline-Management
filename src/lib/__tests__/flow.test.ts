import { beforeEach, describe, expect, it, vi } from "vitest";

// 正文前后连贯：每次写正文都带连贯规则，分场景写时把上一个场景的结尾单独放在任务前面
const sent: string[] = [];
let n = 0;
vi.mock("../repo", () => ({ getSetting: async (_k: string, fb: unknown) => fb, saveDoc: async () => {}, addUsage: async () => {}, getUsage: async () => [] }));
vi.mock("../memory", () => ({ getBible: async () => ({ text: "", at: 0 }), items: async () => [], voteHit: async () => {}, getResident: async () => null }));
vi.mock("../ai/client", async (orig) => ({
  ...((await orig()) as object),
  chat: async (msgs: { content: string }[]) => {
    sent.push(msgs.map((m) => m.content).join("\n----\n"));
    n++;
    return { content: `第${n}段开头。` + "她站在偏房门口。".repeat(250) + `第${n}段停在灶房门口。`, toolCalls: [], usage: null };
  },
  chatJson: async (msgs: { content: string }[]) => {
    sent.push(msgs.map((m) => m.content).join("\n----\n"));
    return { options: [] };
  },
}));
vi.mock("../ai/context", async (orig) => ({
  ...((await orig()) as object),
  stablePrefix: async (_c: unknown, s: string) => s,
  priorStory: async () => ({ text: "", refs: [], names: [] }),
  chapterContext: async () => ({ text: "", refs: [] }),
}));

import { fillChapter, sceneJoin, selectionOp, suggestNext } from "../ai/tasks";
import { FLOW_RULE, tailBlock } from "../ai/context";
import { emptySetup } from "../style";
import type { Chapter, Scene } from "../types";

const sc = (t: string, p: Partial<Scene> = {}): Scene => ({ id: t, t, goal: "", conf: "", who: [], plant: "", pay: "", ...p });
const chap = (p: Partial<Chapter> = {}): Chapter => ({ id: "c1", title: "仰息", status: "写作中", scenes: [], ol: "江彤云醒来，看见原身的记忆。", ...p });
const ctxOf = (ch: Chapter) => ({ work: { id: "w", name: "书", intro: "", goal: 0, chapWords: 3000, created: 0, updated: 0 }, vols: [{ id: "v", title: "一", chapters: [ch] }], chars: [], events: [], plan: [], style: emptySetup(), calls: [], changesets: [] }) as any;
const ref = (ch: Chapter) => ({ v: 0, c: 0, no: 1, ch }) as any;

beforeEach(() => {
  sent.length = 0;
  n = 0;
});

describe("上文最后几句", () => {
  it("短文整段给；长文从一个句子开头截起", () => {
    expect(tailBlock("她推开门。")).toContain("她推开门。");
    const t = "甲".repeat(500) + "。乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙。" + "丙".repeat(250) + "。";
    const b = tailBlock(t);
    expect(b).not.toContain("甲");
    expect(b).toContain("丙。");
    expect(tailBlock("  ")).toBe("");
  });
});

describe("分场景写：场景之间接得上", () => {
  it("第二个场景起，任务前面放上一个场景的结尾和衔接要求；第一个场景不放", async () => {
    const ch = chap({ scenes: [sc("回忆偏房", { place: "偏房" }), sc("灶房下毒", { place: "灶房" })] });
    await fillChapter(ctxOf(ch), ref(ch), () => {}, () => {});
    expect(sent).toHaveLength(2);
    expect(sent[0]).not.toContain("上文最后几句");
    expect(sent[1]).toContain("上文最后几句");
    expect(sent[1]).toContain("第1段停在灶房门口。");
    expect(sent[1]).toContain("上一个场景「回忆偏房」结束时的局面接着来");
    expect(sent[1]).toContain("换了地点或时间");
    // 结尾紧挨着任务，不被大段规则隔开
    const tail = sent[1].indexOf("上文到此");
    const task = sent[1].indexOf("现在只写场景2");
    expect(tail).toBeGreaterThan(0);
    expect(task).toBeGreaterThan(tail);
    expect(sent[1].slice(tail, task)).not.toContain("硬性要求");
  });
  it("大纲没标地点时间，也提醒换场要交代过渡", () => {
    expect(sceneJoin(sc("甲"), sc("乙"))).toContain("要换地点、换时间，先写清楚是怎么过去的");
    expect(sceneJoin(sc("甲", { day: 1, time: "夜" }), sc("乙", { day: 2 }))).toContain("换了地点或时间");
  });
});

describe("写正文都带连贯规则", () => {
  it("整章、分场景、接着已有正文都带，接着写时带上文结尾", async () => {
    await fillChapter(ctxOf(chap()), ref(chap()), () => {}, () => {});
    await fillChapter(ctxOf(chap({ scenes: [sc("甲")] })), ref(chap({ scenes: [sc("甲")] })), () => {}, () => {});
    await fillChapter(ctxOf(chap()), ref(chap()), () => {}, () => {}, undefined, "教室的日光骤然熄灭。");
    expect(sent.every((x) => x.includes(FLOW_RULE))).toBe(true);
    expect(sent[sent.length - 1]).toContain("上文最后几句");
    expect(sent[sent.length - 1]).toContain("教室的日光骤然熄灭。");
  });
  it("续写、扩写、Ctrl+Enter 带；润色、缩写、改写不带", async () => {
    const ch = chap();
    for (const op of ["续写", "扩写", "润色", "缩写", "改写"]) await selectionOp(ctxOf(ch), ref(ch), op, "原文一段。", "前文。", () => {});
    expect(sent.map((x) => x.includes(FLOW_RULE))).toEqual([true, true, false, false, false]);
    await suggestNext(ctxOf(ch), ref(ch), "她闻到一股药味。");
    expect(sent[sent.length - 1]).toContain(FLOW_RULE);
    expect(sent[sent.length - 1]).toContain("她闻到一股药味。");
  });
});
