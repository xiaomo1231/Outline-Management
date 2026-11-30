import { beforeEach, describe, expect, it, vi } from "vitest";

// 身份摘要：AI 知道隐藏身份但揭示前不写破；大纲里亮明身份才揭示；归档时记下实际揭示章
const sent: string[] = [];
let reply: unknown = {};
vi.mock("../repo", () => ({
  getSetting: async (_k: string, fb: unknown) => fb,
  saveDoc: async () => {},
  loadDoc: async (_w: string, _k: string, fb: unknown) => fb,
  addUsage: async () => {},
  getUsage: async () => [],
  loadArchive: async () => null,
  saveArchive: async () => {},
}));
vi.mock("../memory", () => ({ getBible: async () => ({ text: "", at: 0 }), items: async () => [], voteHit: async () => {}, getResident: async () => null, replaceChapterFacts: async () => {} }));
vi.mock("../ai/client", async (orig) => ({
  ...((await orig()) as object),
  chatJson: async (msgs: { content: string }[]) => {
    sent.push(msgs.map((m) => m.content).join("\n----\n"));
    return reply;
  },
  chat: async () => ({ content: "", toolCalls: [], usage: null }),
}));

import { useStore } from "../store";
import { emptySetup } from "../style";
import { describe as describeChar, proseSecrets, ruleCheck } from "../chars";
import { guessReveals, leakScan, migrateSecrets, recordReveal, revealNo, stateAt, undoReveal } from "../secrets";
import { mentioned } from "../mention";
import { allChapters } from "../outline";
import { archiveChapter } from "../ai/archive";
import type { Chapter, Character, CharSecret, Scene, Volume } from "../types";

const sc = (t: string, p: Partial<Scene> = {}): Scene => ({ id: t, t, goal: "", conf: "", who: [], plant: "", pay: "", ...p });
const chap = (i: number, p: Partial<Chapter> = {}): Chapter => ({ id: "c" + i, title: "第" + i + "章", status: "写作中", scenes: [], ol: "", ...p });
const vols = (chs: Chapter[]): Volume[] => [{ id: "v", title: "一", chapters: chs }];
const SEC: CharSecret = { id: "s1", kind: "身份", truth: "魔尊独子", cover: "林三", words: "魔尊、少主", plan: "c5", known: [{ name: "张老", ch: null }] };
const lin = (s: Partial<CharSecret> = {}): Character => ({ id: "p1", role: "男主", name: "萧尘", f: { id: "青云宗杂役", alias: "" }, secrets: [{ ...SEC, ...s }] });
const book = (n = 6, patch: Record<number, Partial<Chapter>> = {}) => vols(Array.from({ length: n }, (_, i) => chap(i + 1, patch[i + 1])));
const ref = (v: Volume[], no: number) => allChapters(v)[no - 1];

beforeEach(() => {
  sent.length = 0;
  reply = {};
});

describe("揭示章", () => {
  it("计划揭示章之前保密、当章揭示、之后公开", () => {
    const v = book();
    const s = lin().secrets![0];
    expect(revealNo(s, v)).toBe(5);
    expect(stateAt(s, v, 4)).toBe("hidden");
    expect(stateAt(s, v, 5)).toBe("reveal");
    expect(stateAt(s, v, 6)).toBe("open");
  });
  it("场景卡里选了揭示、作者在写作页确认的，取最早一章；标了不揭示的章不算", () => {
    const s = lin().secrets![0];
    expect(revealNo(s, book(6, { 3: { scenes: [sc("对峙", { rv: ["s1"] })] } }))).toBe(3);
    expect(revealNo(s, book(6, { 2: { rvx: { s1: 1 } } }))).toBe(2);
    expect(revealNo(s, book(6, { 5: { rvx: { s1: 0 } } }))).toBe(Infinity);
    expect(revealNo({ ...s, done: "start" }, book())).toBe(0);
    expect(revealNo({ ...s, plan: null }, book())).toBe(Infinity);
  });
});

describe("写正文的提示词", () => {
  it("揭示前：人物描述里没有真相，单独一段告诉 AI 真相、知情人和不能写破的规定", () => {
    const v = book();
    const c = lin();
    const d = describeChar(c, v, 2, { forProse: true });
    expect(d).toContain("青云宗杂役");
    expect(d).not.toContain("魔尊");
    const p = proseSecrets([c], v, ref(v, 2));
    expect(p.hidden).toContain("魔尊独子");
    expect(p.hidden).toContain("张老");
    expect(p.hidden).toContain("称呼用「林三」");
    expect(p.hidden).toContain("不要埋任何暗示");
    expect(p.hidden).toContain("内心活动也不能直接想出真相");
    expect(p.reveal).toBe("");
  });
  it("写了可以埋的暗示才让埋", () => {
    const v = book();
    expect(proseSecrets([lin({ hint: "偶尔露出不合身份的见识" })], v, ref(v, 2)).hidden).toContain("可以埋的暗示：偶尔露出不合身份的见识");
  });
  it("揭示章：告诉 AI 本章要亮明、揭示给谁", () => {
    const v = book();
    const p = proseSecrets([lin({ to: ["苏晴"] })], v, ref(v, 5));
    expect(p.hidden).toBe("");
    expect(p.reveal).toContain("本章要揭示");
    expect(p.reveal).toContain("魔尊独子");
    expect(p.reveal).toContain("苏晴");
  });
  it("揭示之后：并进人物描述，当普通设定", () => {
    const v = book();
    expect(proseSecrets([lin()], v, ref(v, 6)).hidden).toBe("");
    expect(describeChar(lin(), v, 6, { forProse: true })).toContain("第5章已揭示");
  });
  it("连 AI 也不告诉的，不进提示词", () => {
    const v = book();
    expect(proseSecrets([lin({ ai: "hide" })], v, ref(v, 2)).hidden).toBe("");
  });
  it("给作者看的完整描述带全部隐藏设定和状态", () => {
    const v = book();
    const d = describeChar(lin(), v, 2);
    expect(d).toContain("魔尊独子");
    expect(d).toContain("计划第5章揭示");
  });
  it("老式可隐藏字段（秘密）揭示前也是 AI 知道但不写破", () => {
    const v = book();
    const c: Character = { id: "p2", role: "配角", name: "苏晴", f: { secret: "偷过师父的剑谱" } };
    expect(describeChar(c, v, 2, { forProse: true })).not.toContain("剑谱");
    expect(proseSecrets([c], v, ref(v, 2)).hidden).toContain("偷过师父的剑谱");
  });
  it("化名也算出场", () => {
    expect(mentioned([lin()], "林三扛着柴走进院子")).toEqual(["萧尘"]);
  });
});

describe("从大纲判断亮明身份", () => {
  it("人名加亮明身份：猜出来，等作者确认", () => {
    const v = book(6, { 3: { ol: "宗门大比上萧尘被逼亮明身份，全场哗然。" } });
    const g = guessReveals([lin()], v, ref(v, 3));
    expect(g.map((x) => x.secret.id)).toEqual(["s1"]);
    expect(g[0].quote).toContain("亮明身份");
  });
  it("化名和场景卡的信息揭示也认", () => {
    const v = book(6, { 3: { scenes: [sc("夜谈", { reveal: "林三向苏晴坦白身份" })] } });
    expect(guessReveals([lin()], v, ref(v, 3))).toHaveLength(1);
  });
  it("否定说法不算：仍然隐瞒、险些暴露", () => {
    for (const ol of ["萧尘险些暴露身份，好在张老替他遮掩。", "萧尘继续隐瞒身份，混进内门。", "萧尘不能暴露身份。"]) {
      const v = book(6, { 3: { ol } });
      expect(guessReveals([lin()], v, ref(v, 3))).toEqual([]);
    }
  });
  it("作者点过「不是」的、已经公开的，不再猜", () => {
    let v = book(6, { 3: { ol: "萧尘亮明身份。", rvx: { s1: 0 } } });
    expect(guessReveals([lin()], v, ref(v, 3))).toEqual([]);
    v = book(6, { 6: { ol: "萧尘亮明身份。" } });
    expect(guessReveals([lin()], v, ref(v, 6))).toEqual([]);
  });
  it("一个人几条隐藏设定：按句子里的词认是哪一条", () => {
    const c: Character = { ...lin(), secrets: [{ id: "a", kind: "身份", truth: "魔尊独子" }, { id: "b", kind: "能力", truth: "金丹修为" }] };
    const v = book(6, { 2: { ol: "萧尘在擂台上暴露了真实修为。" } });
    expect(guessReveals([c], v, ref(v, 2)).map((x) => x.secret.id)).toEqual(["b"]);
  });
});

describe("泄露检查", () => {
  it("揭示前出现泄露词或真相原文就报，揭示章和之后不报", () => {
    const v = book();
    const text = "他低声道：“少主，属下来迟了。”萧尘不动声色。他是魔尊独子。";
    const hits = leakScan(text, [lin()], v, 2);
    expect(hits.map((h) => h.word)).toEqual(["少主", "魔尊独子"]);
    expect(leakScan(text, [lin()], v, 5)).toEqual([]);
    expect(leakScan(text, [lin()], v, 6)).toEqual([]);
  });
  it("一致性检查的本地规则里报红", () => {
    const v = book();
    const r = ruleCheck("黑衣人跪下：“少主。”", [lin()], [], v, 2);
    expect(r.some((x) => x.lv === "r" && x.text.includes("计划第5章才揭示") && x.text.includes("少主"))).toBe(true);
  });
});

describe("老数据迁移", () => {
  it("隐藏属性组转成身份摘要：计划章换成章节、已揭示记成实际揭示章、埋下的暗示并进来", () => {
    const v = book();
    const old: Character = { id: "p", role: "反派", name: "沈墨", f: { hid_id: "前朝太子", hid_ab: "能御剑", hid_hint: "第2章认出了玉佩", id: "书生" }, rev: { hid_id: { s: "未揭示", ch: "第四章" }, hid_ab: { s: "已揭示", ch: "3" } } };
    const [c] = migrateSecrets([old], v);
    expect(c.f.hid_id).toBeUndefined();
    expect(c.f.id).toBe("书生");
    const [a, b] = c.secrets!;
    expect(a).toMatchObject({ id: "sec_p_hid_id", kind: "身份", truth: "前朝太子", plan: "c4" });
    expect(a.hint).toContain("第2章认出了玉佩");
    expect(b).toMatchObject({ kind: "能力", truth: "能御剑", done: "c3" });
    // 再迁移一次不变（id 固定）
    expect(migrateSecrets([c], v)[0]).toBe(c);
    expect(migrateSecrets([old], v)[0].secrets!.map((x) => x.id)).toEqual(c.secrets!.map((x) => x.id));
  });
});

describe("记下揭示", () => {
  it("给得知的人加知情范围，撤回时一起去掉", () => {
    const owner = lin();
    const su: Character = { id: "p2", role: "女主", name: "苏晴", f: {}, knows: [{ secret: "别的事", ch: null }] };
    const chars = [owner, su];
    const s = owner.secrets![0];
    recordReveal(chars, owner, s, "c5", ["苏晴", "萧尘"]);
    expect(s.done).toBe("c5");
    expect(s.to).toEqual(["苏晴"]);
    expect(su.knows!.map((k) => k.secret)).toEqual(["别的事", "萧尘的身份：魔尊独子"]);
    recordReveal(chars, owner, s, "c5", ["苏晴"]);
    expect(su.knows).toHaveLength(2);
    undoReveal(chars, s);
    expect(s.done).toBeNull();
    expect(su.knows!.map((k) => k.secret)).toEqual(["别的事"]);
  });
});

describe("归档", () => {
  const setup = (v: Volume[], chars: Character[]) => {
    useStore.setState({ work: { id: "w", name: "书", intro: "", goal: 0, chapWords: 3000, created: 0, updated: 0 }, vols: v, chars, events: [], plan: [], style: emptySetup(), calls: [], changesets: [] } as any);
    return { ...useStore.getState() } as any;
  };
  it("揭示章：AI 确认写了揭示，记下实际揭示章并给得知的人加知情范围", async () => {
    const v = book();
    const c = setup(v, [lin(), { id: "p2", role: "女主", name: "苏晴", f: {} }]);
    reply = { summary: "摘要", end: "末", facts: [], done: [], changes: [], reveals: [{ id: "s1", shown: true, to: ["苏晴"] }] };
    await archiveChapter(c, ref(v, 5), "萧尘亮出魔尊令牌，苏晴愣住了。");
    expect(sent[0]).toContain("本章计划揭示的隐藏设定");
    expect(sent[0]).toContain("[s1]");
    const st = useStore.getState();
    expect(st.chars[0].secrets![0].done).toBe("c5");
    expect(st.chars[1].knows?.[0]).toMatchObject({ ch: "c5", sec: "s1" });
  });
  it("揭示前：AI 发现写破了，记在这条设定上；真相不进对外身份", async () => {
    const v = book();
    const c = setup(v, [lin()]);
    reply = { summary: "摘要", end: "末", facts: [], done: [], changes: [{ name: "萧尘", field: "id", to: "魔尊独子", cause: "暴露", quote: "" }, { name: "萧尘", field: "look", to: "左脸有疤", cause: "受伤", quote: "" }], leaks: [{ id: "s1", quote: "他是魔尊的儿子" }] };
    await archiveChapter(c, ref(v, 2), "萧尘被黑衣人认出。");
    expect(sent[0]).toContain("还没到揭示时候的隐藏设定");
    const p = useStore.getState().chars[0];
    expect(p.secrets![0].leak).toEqual([{ ch: "c2", quote: "他是魔尊的儿子" }]);
    expect((p.changes ?? []).map((x) => x.field)).toEqual(["look"]);
  });
  it("没有隐藏设定要核对的章，不问也不记", async () => {
    const v = book();
    const c = setup(v, [lin()]);
    reply = { summary: "摘要", end: "末", facts: [], done: [], changes: [] };
    await archiveChapter(c, ref(v, 2), "苏晴在练剑。");
    expect(sent[0]).not.toContain("隐藏设定");
    expect(useStore.getState().changesets).toHaveLength(0);
  });
});
