// 各个 AI 功能的提示词和返回格式。界面拿到结果后用 aiEdit 写入，所以都能整组撤销。
import { AiError, chat, chatJson, type Msg } from "./client";
import { type Ctx, FLOW_RULE, NATURAL, NO_REPEAT, atOf, chapterContext, limitsReminder, outlineOf, priorStory, stablePrefix, tailBlock, writtenSoFar } from "./context";
import { activeLimits, applySentenceFixes, badSentences, limitsBlock, type LimitHit } from "../limits";
import { GROUPS, fieldLabel, SIMPLE } from "../charFields";
import type { Character, Scene, StoryEvent, StyleBlock, StyleDims, WriteLimit } from "../types";
import { allChapters, type ChRef } from "../outline";
import { compileStyle, DIMS, leak, normDraft } from "../style";
import { describe } from "../chars";
import * as repo from "../repo";
import { clip, countWords } from "../util";
import { archiveMap } from "./archive";
import { DEFAULT_CONT_LEN, lenSpec, writeToTarget } from "./length";
import { getBible } from "../memory";
import { olText } from "../chapterOutline";
import { arr, eventType, lv, names, num, obj, str } from "./norm";
import { focusBlock, focusHint, focusTail, sceneWords } from "../focus";

const sys = (content: string): Msg => ({ role: "system", content });
const user = (content: string): Msg => ({ role: "user", content });

/* ---------- 人物 ---------- */

/** 补人物的空白项。group 为空时补全部（详细版）或简单版常用项 */
export async function draftCharacter(c: Ctx, ch: Character, scope: "simple" | "all" | string): Promise<Record<string, string>> {
  const keys = scope === "simple" ? SIMPLE.map((x) => x[0]) : scope === "all" ? GROUPS.flatMap((g) => g.fields.map((f) => f.k)) : GROUPS.find((g) => g.id === scope)?.fields.map((f) => f.k) ?? [];
  const empty = keys.filter((k) => !(ch.f[k] || "").trim());
  if (!empty.length && ch.name) return {};
  const others = c.chars.filter((x) => x !== ch && x.name).map((x) => `${x.name}（${x.role}）：${x.f.tag || x.f.core || ""}`).join("\n");
  const filled = Object.entries(ch.f).filter(([, v]) => v).map(([k, v]) => `${fieldLabel(k)}：${v}`).join("\n");
  const r = await chatJson<{ name?: string; fields: Record<string, string> }>(
    [
      sys(await stablePrefix(c, "你是小说作者的人设助手。你只补空白项，不改作者已经写的内容。", "plan")),
      user(`给这个人物补全空白项。
定位：${ch.role}
${ch.name ? "姓名：" + ch.name : "还没有名字，请起一个符合作品气质、不俗套的名字，放在 name 里"}
已经填的：
${filled || "（无）"}

其他人物：
${others || "（无）"}

要补的项（键：名称）：
${empty.map((k) => `${k}：${fieldLabel(k)}`).join("\n")}

要求：
- 把形容词落到读者看得见的行为上。例如「可爱」要写成具体的小动作、说话习惯，而不是重复“可爱”。
- 和已经填的内容、其他人物不矛盾，避免常见网文人设套路。
- 每项一两句话，具体，不空泛。
只返回 JSON：{"name": "...", "fields": {"键": "内容"}}${limitsReminder(c, "plan")}`),
    ],
    { temperature: 1.1 },
  );
  const out: Record<string, string> = {};
  const fields = obj(r?.fields);
  for (const k of empty) if (str(fields[k])) out[k] = str(fields[k]);
  if (!ch.name && str(r?.name)) out.__name = str(r.name);
  return out;
}

export interface ScanResult {
  updates: { name: string; field: string; value: string; ch: number }[];
  added: { name: string; role: string; fields: Record<string, string>; ch: number }[];
}

/** 从已写章节整理人物：更新已有人物、发现新人物 */
export async function scanCharacters(c: Ctx, only?: (no: number) => boolean): Promise<ScanResult> {
  const chs = allChapters(c.vols).filter((r) => !only || only(r.no));
  const texts: string[] = [];
  for (const r of chs) {
    const t = await repo.loadText(r.ch.id);
    if (t?.plain) texts.push(`【第${r.no}章】\n` + (r.ch.summary && t.plain.length > 3000 ? "摘要：" + r.ch.summary : clip(t.plain, 3000)));
  }
  if (!texts.length) return { updates: [], added: [] };
  const known = c.chars.filter((x) => x.name).map((x) => `${x.name}（${x.role}）`).join("、");
  const keys = SIMPLE.map((x) => `${x[0]}：${x[1]}`).join("\n");
  const res = await chatJson<ScanResult>(
    [
      sys("你是小说作者的人设整理助手，从正文里提取人物信息，每条都标来源章节。只写正文里确实出现的内容。"),
      user(`已知人物：${known || "（无）"}

可以填的字段（键：名称）：
${keys}

正文：
${texts.join("\n\n").slice(0, 60000)}

返回 JSON：
{"updates":[{"name":"已知人物名","field":"键","value":"内容","ch":章号}],
 "added":[{"name":"新人物名","role":"配角","fields":{"键":"内容"},"ch":首次出场章号}]}`),
    ],
    { temperature: 0.3 },
  );
  return normScan(res);
}

/** 整理人物的结果：名字、字段、内容一律成文字，缺的丢掉 */
export function normScan(res: unknown): ScanResult {
  const o = obj(res);
  return {
    updates: arr(o.updates).map((u) => obj(u)).map((u) => ({ name: str(u.name), field: str(u.field), value: str(u.value), ch: num(u.ch) ?? 0 })).filter((u) => u.name && u.field && u.value),
    added: arr(o.added)
      .map((a) => obj(a))
      .map((a) => ({ name: str(a.name), role: str(a.role), fields: Object.fromEntries(Object.entries(obj(a.fields)).map(([k, v]) => [k, str(v)]).filter(([, v]) => v)), ch: num(a.ch) ?? 0 }))
      .filter((a) => a.name),
  };
}

/** 人设检查的问题：每项都成文字，change 缺字段就不给 */
export function normOoc(v: unknown): OocIssue[] {
  return arr(obj(v).issues)
    .map((x) => obj(x))
    .map((x) => {
      const ch = obj(x.change);
      const change = str(ch.field) && str(ch.to) ? { field: str(ch.field), to: str(ch.to), cause: str(ch.cause) } : undefined;
      return { lv: lv(x.lv, ["r", "y", "g"] as const, "y"), layer: lv(x.layer, ["事实", "性格"] as const, "性格"), who: str(x.who), quote: str(x.quote), setting: str(x.setting), src: str(x.src), suggestion: str(x.suggestion), change };
    })
    .filter((x) => x.suggestion || x.quote);
}

/** 前后文、限制检查的问题 */
export function normCont(v: unknown): ContIssue[] {
  return arr(obj(v).issues)
    .map((x) => obj(x))
    .map((x) => ({ lv: lv(x.lv, ["r", "y", "g"] as const, "y"), kind: str(x.kind), quote: str(x.quote), conflict: str(x.conflict), src: str(x.src) || undefined, suggestion: str(x.suggestion) }))
    .filter((x) => x.suggestion || x.quote || x.conflict);
}

export interface OocIssue {
  lv: "r" | "y" | "g";
  layer: "事实" | "性格";
  who: string;
  quote: string;
  setting: string;
  src: string;
  suggestion: string;
  /** 如果是合理的成长，建议补一条变化 */
  change?: { field: string; to: string; cause: string };
}

/** 第二、三层人设检查（事实和性格） */
export async function checkCharacters(c: Ctx, r: ChRef, text: string): Promise<OocIssue[]> {
  const people = c.chars.filter((x) => x.name && text.includes(x.name));
  if (!people.length) return [];
  const res = await chatJson<{ issues: OocIssue[] }>(
    [
      sys(await stablePrefix(c, "你是严格的人设校对。只指出确实矛盾的地方，不挑文笔。", "check")),
      user(`检查第${r.no}章里的人物有没有前后矛盾。
分两层：
1. 事实：和人物当前状态、知情范围（不该知道的事）、所在位置、标了「锁定」的设定是否矛盾；还没到揭示章的隐藏设定被正文说破或明显暗示了，也算事实问题（lv 用 r）。没标锁定的设定允许随剧情变化，有明确原因的变化不算矛盾。
2. 性格：行为和对白是否符合性格、动机和说话方式。如果是合理的成长，不要报错，给出 change 建议补一条人设变化。

人物在第${r.no}章时的设定：
${people.map((p) => describe(p, c.vols, r.no)).join("\n\n")}

正文：
${text.slice(0, 30000)}

返回 JSON：{"issues":[{"lv":"r|y|g","layer":"事实|性格","who":"人物","quote":"原文引用","setting":"冲突的设定","src":"设定出处，例如人物卡/第3章","suggestion":"一句修改建议","change":{"field":"字段键","to":"新值","cause":"触发事件"}}]}
没有问题就返回 {"issues":[]}`),
    ],
    { model: "write", temperature: 0.2 },
  );
  return normOoc(res);
}

export interface ContIssue {
  lv: "r" | "y" | "g";
  kind: string;
  quote: string;
  conflict: string;
  src?: string;
  suggestion: string;
}

/** 设定、时间线、前文剧情、伏笔和写作限制的一致性检查（人物之外的部分） */
export async function checkContinuity(c: Ctx, r: ChRef, text: string): Promise<ContIssue[]> {
  if (!text.trim()) return [];
  const bible = await getBible(c.work.id);
  // 前文：读归档（摘要、已做过的事、上一章原文），用来查跨章重复
  const prior = await priorStory(c, r.no, { n: 6, tail: 4000, bible: false, ensure: true });
  const evs = c.events.filter((e) => e.ch === r.ch.id).map((e) => `第${e.day}天${e.time ? " " + e.time : ""}：${e.t}${e.place ? "（" + e.place + "）" : ""}`);
  const res = await chatJson<{ issues: ContIssue[] }>(
    [
      sys(await stablePrefix(c, "你是严格的连载校对。只指出确实和前文、设定矛盾的地方，以及违反本书写作限制的地方，不挑文笔，不评价剧情好坏。", "check")),
      user(`检查第${r.no}章正文有没有和已有内容矛盾。人物性格另有检查，这里只看：
1. 设定：世界观、能力体系、物品、地名、组织，和设定集或核心摘要冲突的。
2. 时间线：和前几章、本章时间线事件对不上的时间、地点、先后顺序。
3. 前文：和前几章已经发生的事冲突，例如已死的人出场、已用掉的东西又出现；以及跨章重复：把「前几章已经做过、说过的事」和上一章正文里已经发生过的事又写了一遍（同一件事换个说法、换个场合再写也算），已经问过答过的话又问一遍，已经定下的安排又安排一遍。
4. 伏笔：提前揭开还没到时候的伏笔，或者收了没埋过的伏笔。
5. 写作限制：违反系统提示里「本书写作限制」的地方（用词、内容尺度、情节走向、人物言行、标点）。「一笔带过」的内容写了过程和细节也算；「尽量少用」的只在明显过多时报。

设定集：
${clip(bible.text || "（还没有）", 6000)}

${prior.text || "前几章：（没有）"}

本章时间线事件：
${evs.join("\n") || "（没有）"}

本章大纲：
${outlineOf(c, r)}

正文：
${text.slice(0, 30000)}

返回 JSON：{"issues":[{"lv":"r|y|g","kind":"设定|时间线|前文|伏笔|限制","quote":"原文引用","conflict":"和什么冲突","src":"出处，例如设定集/第3章","suggestion":"一句修改建议"}]}
r 是确定矛盾，y 是可能矛盾，g 是提醒。没有问题就返回 {"issues":[]}`),
    ],
    { model: "write", temperature: 0.2 },
  );
  return normCont(res);
}

export interface ChangeOut {
  name: string;
  field: string;
  from: string;
  to: string;
  cause: string;
  quote: string;
}

/* ---------- 大纲 ---------- */

export async function splitScenes(c: Ctx, sentence: string, r: ChRef): Promise<Scene[]> {
  const prior = await priorStory(c, r.no, { ensure: true });
  const res = await chatJson<{ scenes: { t: string; goal: string; conf: string; who: string[]; plant?: string; pay?: string; key?: boolean }[] }>(
    [
      sys(await stablePrefix(c, "你是小说大纲助手。只给结构，不写正文和对白。", "plan")),
      user(`${prior.text ? prior.text + "\n\n" : ""}把这一句拆成 2–4 个场景，放进第${r.no}章。
一句话：${sentence}

本章现有大纲：
${outlineOf(c, r)}${focusBlock(r.ch) ? "\n\n" + focusBlock(r.ch) : ""}${r.ch.focus?.trim() ? "\n写作重点落在的部分可以多拆一个场景，这些场景的 key 填 true，其余填 false。" : ""}

每个场景给标题、目标、冲突、出场人物；如果顺带埋或收伏笔就写上。不要写具体对白和描写。${prior.text ? "\n第一个场景要从上一章结束时的局面接着开始，出场人物要包括上一章结尾还和主角在一起的人（除非这一句明确写了他们离开）。" : ""}
返回 JSON：{"scenes":[{"t":"","goal":"","conf":"","who":[""],"plant":"","pay":""${r.ch.focus?.trim() ? ',"key":false' : ""}}]}${limitsReminder(c, "plan")}`),
    ],
    { temperature: 1.0 },
  );
  // 模型常把 who 返回成「林舟、苏晚」这样的字符串，规整成数组
  return arr(obj(res).scenes).map((x) => obj(x)).map((s) => ({ id: "", t: str(s.t) || "场景", goal: str(s.goal), conf: str(s.conf), who: names(s.who), plant: str(s.plant), pay: str(s.pay), ...(s.key === true && r.ch.focus?.trim() ? { key: true } : {}), ai: true }));
}

export interface SplitChapter {
  t: string;
  ol: string;
  hook?: string;
  scenes: { t: string; goal: string; conf: string; who: string[]; plant?: string; pay?: string; day?: number | null; place?: string }[];
}

/** 一次请求最多拆几章：再多输出容易被模型的长度上限截断，JSON 就解析不了 */
export const SPLIT_BATCH = 20;
/** 分段规划最多分几段，每段一句话，几十段一次就能返回 */
export const SPLIT_SEGS = 50;
/** 一卷最多拆几章 */
export const SPLIT_MAX = 2000;

const SPLIT_SHAPE = `返回 JSON：{"chapters":[{"t":"章名","ol":"本章大纲","hook":"章末钩子","scenes":[{"t":"","goal":"","conf":"","who":[""],"plant":"","pay":"","day":null,"place":""}]}]}`;
const SPLIT_ASK = (n: number) =>
  `${n} 章，按顺序给出每章的章名、本章大纲（2–4 句，写清这一章发生什么、推进了什么）、章末钩子，以及 2–4 个场景（标题、目标、冲突、出场人物，顺带埋或收的伏笔，能确定的话给故事里的第几天和地点）。`;
const SPLIT_RULE = "节奏要有起伏：铺垫、推进、转折、高潮分布开，不要每章都是高潮。只用卷大纲和已有设定里的人物和事，不要编造重大新设定。";

export interface SplitProgress {
  /** 已经拆好的章数 */
  done: number;
  total: number;
  /** 现在在做什么，给界面显示 */
  step: string;
  /** 到目前为止拆好的章，停下或出错时可以先用这些 */
  list: SplitChapter[];
}
export interface SplitOpts {
  signal?: AbortSignal;
  onProgress?: (p: SplitProgress) => void;
  /** 在本卷最后一章后面接着加 n 章，已有的章一概不动 */
  append?: boolean;
}

/** 拆卷时卷内已有章的情况：哪些写了正文、正文讲了什么（归档摘要，没归档取开头一段） */
async function volFacts(c: Ctx, chs: ChRef[]): Promise<Map<string, string>> {
  if (!chs.length) return new Map();
  const texts = new Map((await repo.allTexts(c.work.id).catch(() => [])).map((t) => [t.id, t.plain ?? ""]));
  const arcs = await archiveMap(c.work.id).catch(() => new Map<string, { summary?: string }>());
  const out = new Map<string, string>();
  for (const r of chs) {
    const t = texts.get(r.ch.id)?.trim();
    if (!t) continue;
    out.set(r.ch.id, arcs.get(r.ch.id)?.summary || r.ch.summary || clip(t.replace(/\s+/g, " "), 300));
  }
  return out;
}

/** 前面几章里时间线已经到第几天（没有就是 0） */
export function lastDay(events: StoryEvent[], chs: ChRef[], beforeNo: number): number {
  const ids = new Set(chs.filter((r) => r.no < beforeNo).map((r) => r.ch.id));
  return events.filter((e) => e.ch && ids.has(e.ch)).reduce((a, e) => Math.max(a, e.day), 0);
}

/** 把 n 章分成若干段，每段再分成不超过 SPLIT_BATCH 章的批；返回每批的 [起, 止)（卷内序号，从 0 开始）和所属段 */
export function splitPlan(n: number): { segs: [number, number][]; batches: { a: number; b: number; seg: number }[] } {
  const S = Math.min(SPLIT_SEGS, Math.ceil(n / SPLIT_BATCH));
  const segs: [number, number][] = [];
  for (let j = 0; j < S; j++) segs.push([Math.floor((j * n) / S), Math.floor(((j + 1) * n) / S)]);
  const batches: { a: number; b: number; seg: number }[] = [];
  segs.forEach(([a, b], seg) => {
    const k = Math.ceil((b - a) / SPLIT_BATCH);
    for (let i = 0; i < k; i++) batches.push({ a: a + Math.floor((i * (b - a)) / k), b: a + Math.floor(((i + 1) * (b - a)) / k), seg });
  });
  return { segs, batches };
}

/**
 * 把一卷（或一段剧情）的大纲拆成逐章大纲，每章再给 2–4 个场景。
 * 不超过 SPLIT_BATCH 章时一次拆完；更多时先把卷大纲按顺序分成几段，再一批一批接着拆，
 * 每批带上前面刚拆好的几章，这样上千章也不会被输出长度截断。
 */
export async function splitVolume(c: Ctx, v: number, n: number, o: SplitOpts = {}): Promise<SplitChapter[]> {
  n = Math.max(1, Math.min(SPLIT_MAX, Math.floor(n) || 1));
  const vol = c.vols[v];
  const all = allChapters(c.vols);
  const inVol = all.filter((r) => r.v === v);
  const append = !!o.append && inVol.length > 0;
  // 追加：已有的章不再拆，新章接在本卷最后一章后面
  const chs = append ? [] : inVol;
  const firstNo = append ? (inVol.length ? inVol[inVol.length - 1].no + 1 : all.filter((r) => r.v < v).length + 1) : (inVol[0]?.no ?? all.filter((r) => r.v < v).length + 1);
  const report = (done: number, step: string, list: SplitChapter[]) => o.onProgress?.({ done, total: n, step, list });
  // 上一卷的卷末钩子、时间线已经到第几天：新的一卷从这里接着走，不要从第 1 天重新开始
  const prevVol = v > 0 && !inVol.some((r) => r.no < firstNo) ? c.vols[v - 1] : undefined;
  const day = lastDay(c.events, all, firstNo);
  const carry = [prevVol?.hook?.trim() && `上一卷「${prevVol.title}」的卷末钩子：${prevVol.hook.trim()}，这一卷开头要接住它。`, day > 0 && `时间线上前面的章已经到第 ${day} 天，新章的故事时间从第 ${day} 天或之后接着算，不要从第 1 天重新开始。`].filter(Boolean).join("\n");
  const head = `卷名：${vol?.title ?? ""}\n卷大纲：\n${vol?.outline ?? ""}${carry ? "\n" + carry : ""}`;
  const facts = await volFacts(c, chs);
  // 作者在这一卷已经写了的章，只给落在这一批范围里的；写了正文的带上正文概要，大纲要照着正文来
  const mine = (a: number, b: number, what = "这一批里") => {
    const xs = chs.slice(a, b).filter((r) => r.ch.title || olText(r.ch) || r.ch.scenes.length || facts.has(r.ch.id));
    if (!xs.length) return "";
    const anyText = xs.some((r) => facts.has(r.ch.id));
    return `\n${what}已经有的章（作者写的，要保留它们的意思，接着补全）：\n` + xs.map((r) => outlineOf(c, r) + (facts.has(r.ch.id) ? `｜已写正文，正文讲的是：${facts.get(r.ch.id)}` : "")).join("\n") + (anyText ? "\n已写正文的章，本章大纲要照着正文概要写，不能改掉正文里已经发生的事。" : "");
  };

  report(0, "正在整理前文……", []);
  const prior = await priorStory(c, firstNo, { ensure: true, signal: o.signal });
  const priorBlock = prior.text ? "第一章要从下面「前文」最后的局面接着开始，不要跳过或重置前文留下的处境。\n\n" + prior.text + "\n" : "";
  const sysMsg = sys(await stablePrefix(c, "你是小说大纲助手。只给结构和情节走向，不写正文和对白。", "plan"));

  if (n <= SPLIT_BATCH) {
    report(0, `正在把卷大纲拆成 ${n} 章……`, []);
    const res = await chatJson<{ chapters: SplitChapter[] }>(
      [
        sysMsg,
        user(`${append ? `这一卷已经写到第 ${firstNo - 1} 章，接着往下再规划 ` : "把下面这一卷的大纲拆成 "}${SPLIT_ASK(n)}
${SPLIT_RULE}
${priorBlock}
${head}
${mine(0, chs.length, "这一卷")}

${SPLIT_SHAPE}${limitsReminder(c, "plan")}`),
      ],
      { temperature: 0.9, signal: o.signal },
    );
    const list = normSplit(res, n);
    report(list.length, "拆完了", list);
    return list;
  }

  const { segs, batches } = splitPlan(n);
  const range = (a: number, b: number) => (append ? `全书第 ${firstNo + a}–${firstNo + b - 1} 章（这次新加的第 ${a + 1}–${b} 章）` : `卷内第 ${a + 1}–${b} 章（全书第 ${firstNo + a}–${firstNo + b - 1} 章）`);

  // 第一步：把卷大纲按顺序分成几段，定下每段大致发生什么，后面每批照着拆，全卷的走向才连得上
  report(0, `正在规划 ${n} 章的整体走向（分成 ${segs.length} 段）……`, []);
  const segRes = await chatJson<{ segs: unknown }>(
    [
      sysMsg,
      user(`${append ? `这一卷已经写到第 ${firstNo - 1} 章，接着再写 ${n} 章。把下面卷大纲里还没写到的部分` : `这一卷计划写 ${n} 章。把下面的卷大纲`}按顺序分成 ${segs.length} 段，每段对应下面列出的章节范围，用 2–3 句写清这一段发生什么、推进到哪里、段末停在什么局面。
节奏要有起伏：整卷的转折和高潮按卷大纲分布在合适的段里，不要平均摊开，也不要都挤在最后。只用卷大纲和已有设定里的人物和事。
${priorBlock}
${head}

各段的范围：
${segs.map(([a, b], j) => `${j + 1}. ${range(a, b)}`).join("\n")}

返回 JSON：{"segs":["第 1 段发生什么","第 2 段发生什么"]}，一共 ${segs.length} 条，按顺序。${limitsReminder(c, "plan")}`),
    ],
    { temperature: 0.8, signal: o.signal },
  );
  const segText = arr(obj(segRes).segs).map((x) => (typeof x === "string" ? x : str(obj(x).text ?? obj(x).t ?? obj(x).ol))).filter(Boolean);
  // 段数对不上时按比例对应，不让某一批没有段落提示
  const segOf = (j: number) => (segText.length ? segText[Math.min(segText.length - 1, Math.floor((j * segText.length) / segs.length))] : "");

  const out: SplitChapter[] = [];
  for (const [i, bt] of batches.entries()) {
    const k = bt.b - bt.a;
    const [sa, sb] = segs[bt.seg];
    const recent = out.slice(-3).map((x, j) => `第${firstNo + out.length - Math.min(3, out.length) + j}章「${x.t}」：${x.ol}${x.hook ? "（章末：" + x.hook + "）" : ""}`);
    const nextSeg = bt.b === sb && bt.seg + 1 < segs.length ? `\n下一段（${range(...segs[bt.seg + 1])}）要写：${segOf(bt.seg + 1)}\n这一批最后一章要为下一段做好铺垫。` : "";
    report(out.length, `正在拆第 ${i + 1}/${batches.length} 批：${range(bt.a, bt.b)}……`, out);
    const ask = `${append ? `这次在第 ${firstNo - 1} 章后面一共新加 ${n} 章` : `这一卷一共 ${n} 章`}，前面的章已经拆好。现在只拆${range(bt.a, bt.b)}，一共 ${SPLIT_ASK(k)}
${SPLIT_RULE}
${i === 0 ? priorBlock : ""}
${head}

这一批属于第 ${bt.seg + 1}/${segs.length} 段（${range(sa, sb)}），这一段要写：${segOf(bt.seg) || "（按卷大纲的进度推进）"}${bt.a > sa ? `\n这一段前面的 ${bt.a - sa} 章已经拆好，接着往下写，到第 ${sb} 章时这一段要写完。` : ""}${nextSeg}
${recent.length ? "\n紧挨着这一批前面的几章（已经拆好，第一章要接着它们往下走，不要重复它们的情节）：\n" + recent.join("\n") + "\n" : ""}${mine(bt.a, bt.b)}

正好给 ${k} 章。${SPLIT_SHAPE}${limitsReminder(c, "plan")}`;
    let got: SplitChapter[] = [];
    // 少给了章就再要一次，还少就先收下，免得一直卡在这一批
    for (let t = 0; t < 2 && got.length < k; t++) {
      const res = await chatJson<{ chapters: SplitChapter[] }>([sysMsg, user(ask)], { temperature: 0.9, signal: o.signal });
      const r = normSplit(res, k).slice(0, k);
      if (r.length > got.length) got = r;
    }
    if (!got.length) throw new AiError(`${range(bt.a, bt.b)}没拆出来，AI 返回的是空的，请重试。`, "parse");
    out.push(...got);
    report(out.length, `已拆好 ${out.length}/${n} 章`, out);
  }
  return out;
}

/** 拆卷的结果：章名、大纲、场景字段一律成文字，人物成名字列表 */
export function normSplit(res: unknown, n: number): SplitChapter[] {
  return arr(obj(res).chapters)
    .map((c) => obj(c))
    .slice(0, Math.max(n, 1) + 2)
    .map((x) => ({
      t: str(x.t),
      ol: str(x.ol),
      hook: str(x.hook),
      scenes: arr(x.scenes)
        .map((s) => obj(s))
        .map((s) => {
          const day = num(s.day);
          return { t: str(s.t) || "场景", goal: str(s.goal), conf: str(s.conf), who: names(s.who), plant: str(s.plant), pay: str(s.pay), day: day != null && day > 0 ? day : null, place: str(s.place) };
        }),
    }));
}

export async function fillScene(c: Ctx, r: ChRef, s: Scene): Promise<{ goal?: string; conf?: string }> {
  const prior = await priorStory(c, r.no, { n: 3, bible: false, ensure: true });
  const res = await chatJson(
    [
      sys(await stablePrefix(c, "你是小说大纲助手。只补空白，不改作者写的。", "plan")),
      user(`${prior.text ? prior.text + "\n\n" : ""}第${r.no}章的场景「${s.t}」缺目标或冲突，请补上。
本章大纲：
${outlineOf(c, r)}
返回 JSON：{"goal":"${s.goal ? "（已有，返回空字符串）" : ""}","conf":"${s.conf ? "（已有，返回空字符串）" : ""}"}${limitsReminder(c, "plan")}`),
    ],
    { temperature: 0.9 },
  );
  const o = obj(res);
  return { goal: str(o.goal), conf: str(o.conf) };
}

export interface AlignFix {
  no: number;
  /** 新的本章大纲，不用改就空 */
  ol?: string;
  /** 要改的场景：i 是场景序号（从 0 开始） */
  scenes?: { i: number; goal?: string; conf?: string; who?: string[] }[];
  why: string;
}

/** 前文改了：检查后面还没写正文的章，大纲哪里和新的前文对不上，给出最小改动 */
export async function alignOutlines(c: Ctx, changedNo: number, what: string, written: Set<string>): Promise<AlignFix[]> {
  const later = allChapters(c.vols).filter((r) => r.no > changedNo && !written.has(r.ch.id)).slice(0, 10);
  if (!later.length) return [];
  const prior = await priorStory(c, later[0].no, { ensure: true });
  const res = await chatJson<{ chapters: AlignFix[] }>(
    [
      sys(await stablePrefix(c, "你是小说大纲助手。作者改了前文，你帮他把后面的大纲对齐。只做必要的最小改动，保留作者原来的意图和写法。", "plan")),
      user(`作者刚改了第${changedNo}章，改动是：${what}

${prior.text}

后面还没写正文的章的大纲：
${later.map((r) => outlineOf(c, r).replace(/场景(\d+)「/g, (_m, n) => `场景${n}（i=${+n - 1}）「`)).join("\n\n")}

逐章检查：哪些地方和新的前文对不上（人物去向、在不在场、处境、关键物品、已经发生过的事）。只列需要改的章，不用改的不要列。
返回 JSON：{"chapters":[{"no":章号,"ol":"改后的本章大纲，不用改就空字符串","scenes":[{"i":场景序号,"goal":"","conf":"","who":["人物"]}],"why":"一句话说为什么改"}]}
scenes 里只放要改的场景和要改的字段，不改的字段不要写。大纲里如果有「【起因】」这类段名，改后的大纲也照样按段写、保留段名。${limitsReminder(c, "plan")}`),
    ],
    { temperature: 0.4 },
  );
  const nos = new Set(later.map((r) => r.no));
  return normAlign(res, nos);
}

/** 对齐后续大纲的结果 */
export function normAlign(res: unknown, nos: Set<number>): AlignFix[] {
  return arr(obj(res).chapters)
    .map((x) => obj(x))
    .map((x) => ({
      no: num(x.no) ?? 0,
      ol: str(x.ol),
      scenes: arr(x.scenes)
        .map((y) => obj(y))
        .filter((y) => num(y.i) != null)
        .map((y) => ({ i: num(y.i)!, goal: str(y.goal), conf: str(y.conf), who: y.who == null ? undefined : names(y.who) })),
      why: str(x.why),
    }))
    .filter((x) => nos.has(x.no));
}

export interface TidyIssue {
  lv: "r" | "y" | "g";
  text: string;
  /** 可以一键加的场景 */
  add?: { chapter: number; scene: { t: string; goal: string; conf: string; who: string[]; plant?: string; pay?: string } };
  /** 定位到第几章 */
  goto?: number;
}

function outlineDigest(c: Ctx): string {
  let lastV = -1;
  return allChapters(c.vols)
    .map((r) => {
      const head = r.v !== lastV ? `【${c.vols[r.v].title}】${c.vols[r.v].outline?.trim() ? "卷大纲：" + c.vols[r.v].outline!.trim() : ""}\n` : "";
      lastV = r.v;
      return head + chLine(r);
    })
    .join("\n");
}

function chLine(r: ChRef): string {
  return `第${r.no}章 ${r.ch.title || "（未命名）"} [${r.ch.status}]${olText(r.ch) ? "｜大纲：" + olText(r.ch) : ""}` + (r.ch.scenes.length ? "\n" + r.ch.scenes.map((s) => `  - ${s.t}｜目标:${s.goal || "无"}｜冲突:${s.conf || "无"}｜人物:${s.who.join("、") || "无"}${s.plant ? "｜埋:" + s.plant : ""}${s.pay ? "｜收:" + s.pay : ""}`).join("\n") : "");
}

export async function tidyOutline(c: Ctx): Promise<TidyIssue[]> {
  const res = await chatJson<{ issues: TidyIssue[] }>(
    [
      sys(await stablePrefix(c, "你是小说结构编辑。指出大纲里的问题，按严重度排序，不超过 8 条。", "check")),
      user(`检查这份大纲：断线、人物长期缺席、伏笔埋了没收、空章、重复的场景、节奏拖沓${activeLimits(c.style?.limits, "plan").length ? "，以及违反本书写作限制的情节（情节走向、内容尺度、人物言行）" : ""}。
人物：${c.chars.filter((x) => x.name).map((x) => `${x.name}（${x.role}）`).join("、")}

大纲：
${outlineDigest(c).slice(0, 40000)}

返回 JSON：{"issues":[{"lv":"r|y|g","text":"问题和理由","goto":章号,"add":{"chapter":章号,"scene":{"t":"","goal":"","conf":"","who":[""],"plant":"","pay":""}}}]}
lv：r 必改，y 建议，g 可选。add 只在补一个场景就能解决时给。`),
    ],
    { temperature: 0.4 },
  );
  return normTidy(res);
}

/** 检查大纲的问题：文字、章号、要加的场景都规整好 */
export function normTidy(res: unknown): TidyIssue[] {
  return arr(obj(res).issues)
    .map((x) => obj(x))
    .map((x) => {
      const a = obj(x.add);
      const sc = obj(a.scene);
      const chapter = num(a.chapter);
      const add = chapter != null && str(sc.t) ? { chapter, scene: { t: str(sc.t), goal: str(sc.goal), conf: str(sc.conf), who: names(sc.who), plant: str(sc.plant), pay: str(sc.pay) } } : undefined;
      return { lv: lv(x.lv, ["r", "y", "g"] as const, "y"), text: str(x.text), goto: num(x.goto) ?? undefined, add };
    })
    .filter((x) => x.text);
}

/* ---------- 事件 ---------- */

export async function extractEvents(c: Ctx, r: ChRef, text: string): Promise<Omit<StoryEvent, "id">[]> {
  const known = c.events.filter((e) => e.ch === r.ch.id).map((e) => e.t);
  const res = await chatJson<{ events: { day: number; time?: string; t: string; who: string; ty: StoryEvent["ty"]; place?: string; fore?: string }[] }>(
    [
      sys("你从小说正文里提取故事内的事件，按故事内时间推算第几天。只提取确实发生的事。"),
      user(`第${r.no}章正文：
${text.slice(0, 30000)}

已经记录的事件（不要重复）：${known.join("；") || "无"}
上一章大致在故事第 ${Math.max(1, ...c.events.filter((e) => e.ch && allChapters(c.vols).find((x) => x.ch.id === e.ch && x.no < r.no)).map((e) => e.day))} 天。

返回 JSON：{"events":[{"day":第几天,"time":"时刻，可空","t":"一句话事件","who":"人物，用顿号分隔","ty":"main|side|plant|pay|hidden（hidden 是读者暂时看不到的暗线、幕后发生的事）","place":"地点","fore":"如果是伏笔，写伏笔名"}]}`),
    ],
    { temperature: 0.3 },
  );
  return normEvents(res, r.ch.id);
}

/** 提取出的事件：人物成「、」分隔的字符串，天数成数字（认不出就第 1 天），类型不认识算主线 */
export function normEvents(res: unknown, ch: string): Omit<StoryEvent, "id">[] {
  return arr(obj(res).events)
    .map((e) => obj(e))
    .filter((e) => str(e.t))
    .map((e) => ({ day: num(e.day) ?? 1, time: str(e.time), t: str(e.t), who: names(e.who).join("、"), ty: eventType(e.ty), place: str(e.place), fore: str(e.fore), ch, ai: true }));
}

export async function checkTimeline(c: Ctx): Promise<{ lv: "r" | "y"; text: string }[]> {
  const evs = c.events.map((e) => `第${e.day}天${e.time ? " " + e.time : ""}｜${allChapters(c.vols).find((x) => x.ch.id === e.ch)?.no ?? "?"}章｜${e.t}｜${e.who}${e.place ? "｜" + e.place : ""}${e.pre ? "｜前置:" + (c.events.find((x) => x.id === e.pre)?.t ?? "") : ""}`);
  const res = await chatJson<{ issues: { lv: "r" | "y"; text: string }[] }>(
    [
      sys("你检查小说时间线的矛盾：先后顺序、同一人同时出现在两地、前置事件晚于后续事件、伏笔埋了没收。"),
      user(`事件表：
${evs.join("\n")}

章节摘要：
${allChapters(c.vols).filter((r) => r.ch.summary).map((r) => `第${r.no}章：${r.ch.summary}`).join("\n") || "（无）"}

返回 JSON：{"issues":[{"lv":"r|y","text":"问题"}]}，没有问题返回空数组。`),
    ],
    { temperature: 0.2 },
  );
  return arr(obj(res).issues)
    .map((x) => obj(x))
    .map((x) => ({ lv: lv(x.lv, ["r", "y"] as const, "y"), text: str(x.text) }))
    .filter((x) => x.text);
}

/* ---------- 正文 ---------- */

/** Ctrl+Enter：给三个不同方向的下一句 */
export async function suggestNext(c: Ctx, r: ChRef, before: string, after = ""): Promise<{ t: string; d: string }[]> {
  const ctx = await chapterContext(c, r, { text: before });
  const res = await chatJson<{ options: { t: string; d: string }[] }>(
    [
      sys((await stablePrefix(c, "你是作者的写作搭子。只给接下来的一两句，三个方向要明显不同。", "prose", atOf(c, r))) + "\n\n" + compileStyle(c.style) + "\n\n" + NATURAL),
      user(`${ctx.text}

本章大纲：
${outlineOf(c, r)}${focusHint(r.ch)}

本章已经写好的正文（光标前）：
${writtenSoFar(before)}
${after.trim() ? "\n光标后面已经写好的正文（不要写到它前面去重复）：\n" + after.slice(0, 800) + "\n" : ""}
${NO_REPEAT}

${FLOW_RULE}

${tailBlock(before, 200)}

给三个接下来的写法，每个一到两句，紧接光标处。d 写这个方向的思路（不超过 15 字）。
返回 JSON：{"options":[{"t":"正文","d":"方向"}]}${limitsReminder(c, "prose", atOf(c, r))}`),
    ],
    { model: "write", temperature: 1.2 },
  );
  // 缺 t 的选项点了会出错，丢掉
  return arr(obj(res).options)
    .map((o) => obj(o))
    .filter((o) => str(o.t))
    .map((o) => ({ t: str(o.t), d: str(o.d) }));
}

export const SEL_OPS: Record<string, string> = {
  续写: "从「原文」的最后一句接着往下写，衔接自然。只输出新写的部分，不要复述原文。",
  扩写: "把「原文」扩写到原来的一倍半到两倍：按原文的顺序，逐句保留原文的情节、人物、对白和关键句子，只在句子之间补动作、神态、细节和心理。不新增情节，不改变谁说了什么、做了什么。",
  缩写: "把「原文」压缩到原来的一半左右：按原文顺序保留关键情节、动作和对白，只删重复和可有可无的描写。",
  改写: "换一种写法重写「原文」，情节、人物、对白的意思和先后顺序都不变。",
  换说法: "「原文」每句的意思和先后顺序都不变，只换一种说法：换掉用词和句式，不增删内容。",
  润色: "对「原文」做轻度润色：只改确实有问题的地方——理顺不通的句子，去掉重复和套话，改正错别字、病句和“的地得”，保留作者的用词习惯。没有问题的句子原样保留；整段都没有问题就原样输出。",
  改对白口吻: "只改「原文」里的对白，让每个人说话更符合他的人设和说话方式，叙述部分一字不动。",
};

/** 扩写、改写这类“改原文”的操作：结果必须还是这一段 */
const KEEP_RULE = `忠于原文的硬性要求：
- 结果必须是对「原文」这一段的处理，读者一看就能对上原文的每个情节和每句对白。
- 「前文」「后文」只用来对齐语气、人物关系和已发生的事实，不能把它们的内容写进结果，也不能写原文之外的新情节。`;

/** 作者给这次续写、扩写等的额外要求；不填就按上下文和大纲来 */
export function noteLine(note?: string): string {
  const n = (note ?? "").trim();
  return n ? `作者对这一次的要求（风格、走向等），优先照着做，但不能违反本书写作限制：${n}` : "作者没有额外要求：按前文、本章大纲和人物设定自然地写。";
}

/** 续写、扩写会多写内容，带上本章写作重点；缩写、润色这类忠于原文的操作不带 */
export const FOCUS_OPS = new Set(["续写", "扩写"]);

function selPrompt(ctxText: string, op: string, sel: string, before: string, after: string, note?: string, focus = "", len = DEFAULT_CONT_LEN): string {
  const cont = op === "续写";
  return `${ctxText}
${focus ? "\n" + focus + "\n" : ""}
=== ${cont ? "本章已经写好的正文" : "本章前文（仅供参考，不要写进结果）"} ===
${writtenSoFar(before)}
${after.trim() ? `\n=== 后文（仅供参考：已经写好的，${cont ? "续写不要写到它的情节里去，也不要重复" : "不要写进结果"}）===\n${after.slice(0, 800)}\n` : ""}
任务：${SEL_OPS[op] ?? op}${cont ? "这次写" + lenSpec(len) + "。" : ""}
${noteLine(note)}

${cont ? NO_REPEAT : KEEP_RULE}${FOCUS_OPS.has(op) ? "\n\n" + FLOW_RULE : ""}

=== 原文（${cont ? "从这段最后一句接着写" : "要处理的就是这一段"}）===
${sel}
=== 原文结束 ===`;
}

/** len：续写的目标字数，其它操作的长度由原文决定，不用 */
export async function selectionOp(c: Ctx, r: ChRef | undefined, op: string, sel: string, before: string, onDelta: (t: string) => void, signal?: AbortSignal, note?: string, after = "", len = DEFAULT_CONT_LEN): Promise<string> {
  const ctx = r ? await chapterContext(c, r, { full: op === "续写", signal, text: before + "\n" + sel }) : { text: "" };
  const msgs = [
    sys((await stablePrefix(c, "你是作者的写作搭子。直接输出正文，不加任何说明、引号或标题。", "prose", atOf(c, r))) + "\n\n" + compileStyle(c.style) + "\n\n" + NATURAL),
    user(selPrompt(ctx.text, op, sel, before, after, note, r && FOCUS_OPS.has(op) ? focusBlock(r.ch) : "", len) + (r && FOCUS_OPS.has(op) ? focusTail(r.ch) : "") + limitsReminder(c, "prose", atOf(c, r))),
  ];
  // 续写按目标字数控制：超了在句末停，太短补写一轮
  if (op === "续写") return writeToTarget(msgs, len, { model: "write", onDelta, signal, temperature: 1.0, rounds: 1 });
  const res = await chat(msgs, { model: "write", onDelta, signal, temperature: op === "润色" ? 0.6 : 0.8 });
  return res.content.trim();
}

/** 按大纲生成草稿默认写多少字：已有正文写「每章字数」减去已写（至少 500），拆了场景按场景预估字数加起来 */
export function fillTarget(c: Pick<Ctx, "work">, r: ChRef, existing = ""): number {
  const chap = c.work.chapWords || 3000;
  const have = countWords(existing);
  if (have > 0) return Math.max(500, chap - have);
  if (!r.ch.scenes.length) return chap;
  const per = Math.round(chap / r.ch.scenes.length);
  return r.ch.scenes.reduce((a, s) => a + (s.words || per), 0);
}

/** 分场景写时，第二个场景起的开头要求：从上一个场景结束的局面接着来，换地点、时间要交代过渡 */
export function sceneJoin(prev: Scene, s: Scene): string {
  const moved = ((!!prev.place && !!s.place && prev.place !== s.place) || (prev.day != null && s.day != null && (prev.day !== s.day || (prev.time ?? "") !== (s.time ?? ""))));
  return `场景「${s.t}」的开头要从上一个场景「${prev.t}」结束时的局面接着来：如果上一个场景还没写到它的结果，先用一两句收住；${moved ? "大纲里这两个场景换了地点或时间，先写清楚是怎么过去的、过了多久，再进入新场景。" : "要换地点、换时间，先写清楚是怎么过去的，再进入新场景。"}视角人物的位置和状态要接得上。`;
}

/** 按大纲填充一章：逐个场景写，每个场景接着上一个 */
/**
 * target：这次要写多少字，不传就用 fillTarget 算的默认值。
 * 拆了场景时按各场景的预估字数按比例分；每次生成超了在句末停，不够自动补写。
 */
export async function fillChapter(c: Ctx, r: ChRef, onScene: (i: number, title: string) => void, onDelta: (t: string) => void, signal?: AbortSignal, existing = "", target?: number, onWait?: (s: string) => void): Promise<string[]> {
  // onWait：还没出字时在等什么（整理前文、等模型开始写），让作者看得出卡在哪一步
  let late = "";
  const step = (s: string) => {
    if (s.includes("还没整理完")) late = "（前文整理没等完，这次先用旧的归档）";
    if (onWait) onWait(s.includes("还没整理完") ? s : s + "（最多等 15 秒）……");
    else onScene(0, s + "（整理完再写）");
  };
  const ctx = await chapterContext(c, r, { full: true, onStep: step, signal, text: existing });
  const sent = () => onWait?.("已发出，等模型开始写……" + late);
  const at = atOf(c, r);
  const prefix = (await stablePrefix(c, "你是作者的代笔。按大纲写正文，直接输出正文段落，不加标题和说明。", "prose", at)) + "\n\n=== 文风 ===\n" + compileStyle(c.style) + "\n\n" + NATURAL;
  const out: string[] = [];
  const f = focusBlock(r.ch);
  const fb = f ? "\n\n" + f : "";
  // 本章已经有正文：从正文结尾接着写大纲里还没写到的部分，不从头再来
  if (existing.trim()) {
    onScene(0, "接着已有正文");
    sent();
    const left = target || fillTarget(c, r, existing);
    const res = await writeToTarget(
      [
        sys(prefix),
        user(`${ctx.text}

本章大纲：
${outlineOf(c, r)}${fb}

本章已经写好的正文：
${writtenSoFar(existing)}

${NO_REPEAT}

${FLOW_RULE}

${tailBlock(existing)}

先对照本章大纲，找出已经写到哪里；然后从已有正文的最后一句接着往下写，只写大纲里还没写到的部分，写到本章结束为止。这次写${lenSpec(left)}。大纲写完了还不够字数，就把最后几个情节写细，不要编大纲以外的新情节。${focusTail(r.ch)}${limitsReminder(c, "prose", at)}`),
      ],
      left,
      { model: "write", onDelta, signal, temperature: 1.0, onTopUp: (n) => onScene(0, `接着已有正文 · 字数不够，补写第 ${n} 次`) },
    );
    out.push(res);
    return out;
  }
  // 没拆场景、只有一段章大纲时，按整章大纲一次写完
  if (!r.ch.scenes.length) {
    if (!olText(r.ch)) return out;
    onScene(0, "整章");
    sent();
    const n = target || fillTarget(c, r);
    const res = await writeToTarget(
      [
        sys(prefix),
        user(`${ctx.text}

本章大纲：
${outlineOf(c, r)}${fb}

${FLOW_RULE}

这是本章开头。按上面的本章大纲写完整一章，${lenSpec(n)}。大纲里的情节都要写到，按字数安排每个情节的篇幅，写到本章结束为止，不要写下一章。${focusTail(r.ch)}${limitsReminder(c, "prose", at)}`),
      ],
      n,
      { model: "write", onDelta, signal, temperature: 1.0, onTopUp: (k) => onScene(0, `整章 · 字数不够，补写第 ${k} 次`) },
    );
    out.push(res);
    return out;
  }
  const base = sceneWords(r.ch.scenes, c.work.chapWords || 3000);
  const sum = base.reduce((a, b) => a + b, 0) || 1;
  // 作者改了这次的总字数：各场景按原来的比例放大缩小（重点场景本来分得多，放缩后仍然多）
  const scale = target ? target / sum : 1;
  for (let i = 0; i < r.ch.scenes.length; i++) {
    if (signal?.aborted) break;
    const s = r.ch.scenes[i];
    onScene(i, s.t);
    sent();
    const want = Math.max(100, Math.round(base[i] * scale));
    const res = await writeToTarget(
      [
        sys(prefix),
        user(`${ctx.text}

本章大纲：
${outlineOf(c, r)}${fb}

${out.length ? "本章已经写好的正文：\n" + writtenSoFar(out.join("\n\n")) + "\n\n" + NO_REPEAT : "这是本章开头。"}

${FLOW_RULE}
${out.length ? "\n" + tailBlock(out.join("\n\n")) + "\n\n" + sceneJoin(r.ch.scenes[i - 1], s) + "\n" : ""}
现在只写场景${i + 1}「${s.t}」，${lenSpec(want)}。${s.key ? "这是本章的重点场景，按上面的写作重点写足过程和细节。" : ""}写到这个场景的结果为止，不要写下一个场景。${focusTail(r.ch)}${limitsReminder(c, "prose", at)}`),
      ],
      want,
      { model: "write", onDelta, signal, temperature: 1.0, rounds: 1, onTopUp: () => onScene(i, `${s.t} · 字数不够，补写`) },
    );
    out.push(res);
    onDelta("\n\n");
  }
  return out;
}

/** 只改违反写作限制的句子：把这些句子发给 AI 按限制重写，其余字原样保留 */
export async function fixLimits(c: Ctx, text: string, hits: LimitHit[], signal?: AbortSignal): Promise<string> {
  const bad = badSentences(text, hits);
  if (!bad.length) return text;
  const limits = c.style?.limits ?? [];
  const why = (i: number) => {
    const hs = hits.filter((h) => h.from < bad[i].to && h.to > bad[i].from);
    return [...new Set(hs.map((h) => `「${h.word}」违反「${limits.find((l) => l.id === h.id)?.text ?? ""}」`))].join("，");
  };
  const res = await chatJson<{ fixes: { i: number; t: string }[] }>(
    [
      sys("你帮小说作者改句子：只改下面这几句里违反写作限制的地方，意思、情节结果、人物和语气都不变，长短接近原句，其余不要动。\n\n" + limitsBlock(limits)),
      user(`要改的句子：
${bad.map((s, i) => `${i}. ${s.t.trim()}\n   问题：${why(i)}`).join("\n")}

前后文（只用来理解，不要改）：
${text.slice(0, 2000)}

返回 JSON：{"fixes":[{"i":序号,"t":"改好的整句"}]}`),
    ],
    { model: "write", temperature: 0.5, signal },
  );
  // 保留原句的首尾空白，免得段落粘在一起
  const fixes = arr(obj(res).fixes)
    .map((f) => obj(f))
    .map((f) => ({ i: num(f.i) ?? -1, t: str(f.t) }))
    .filter((f) => bad[f.i] && f.t)
    .map((f) => {
      const o = bad[f.i].t;
      return { i: f.i, t: o.match(/^\s*/)![0] + f.t + o.match(/\s*$/)![0] };
    });
  return applySentenceFixes(text, bad, fixes);
}

/** 「帮我列词」：按限制的说明、例子和本书题材，列一批检查用的词，作者再勾掉不要的 */
export async function suggestLimitWords(c: Ctx, l: WriteLimit): Promise<string[]> {
  const res = await chatJson<{ words: string[] }>(
    [
      sys("你帮小说作者整理检查词表：作者给这本书定了一条写作限制，你列出正文里可能违反它的具体词语或短语，用来自动检查。只列确实属于这一类、在这类小说里常见的写法；不要列本书题材必需的正常词（例如修仙小说的「道友」「灵气」不算文绉绉）。"),
      user(`本书：${c.work.name}${c.work.intro ? "｜" + c.work.intro : ""}
限制：${l.text}（${l.type}）${l.examples ? "\n作者给的例子：" + l.examples : ""}${l.want ? "\n作者想要的写法：" + l.want : ""}
已经有的词（不要重复）：${l.words.join("、") || "（无）"}

列 30–50 个，每个 1–6 个字，尽量是正文里会原样出现的写法。
返回 JSON：{"words":["",""]}`),
    ],
    { temperature: 0.6 },
  );
  const have = new Set([...l.words, ...l.except]);
  return [...new Set(arr(obj(res).words).map((w) => str(w)).filter((w) => w && w.length <= 8 && !have.has(w)))];
}

/** 只查写作限制：情节走向、人物言行这些词表查不出来的，交给 AI 看 */
export async function checkLimits(c: Ctx, r: ChRef, text: string): Promise<ContIssue[]> {
  if (!text.trim() || !activeLimits(c.style?.limits).length) return [];
  const res = await chatJson<{ issues: ContIssue[] }>(
    [
      sys(await stablePrefix(c, "你是严格的校对，只查正文有没有违反作者给这本书定的写作限制，别的都不管。", "check", atOf(c, r))),
      user(`检查第${r.no}章正文有没有违反本书写作限制。重点看词表查不出来的：情节走向、人物言行、内容尺度（「一笔带过」的写了过程和细节也算）。有人物例外的，例外人物的对白不算违反。

正文：
${text.slice(0, 30000)}

返回 JSON：{"issues":[{"lv":"r|y|g","kind":"限制","quote":"原文引用","conflict":"违反了哪条限制","suggestion":"一句修改建议"}]}
r 是明确违反，y 是可能违反，g 是提醒。没有问题就返回 {"issues":[]}`),
    ],
    { model: "write", temperature: 0.2 },
  );
  return normCont(res);
}

/* ---------- 风格 ---------- */

export interface StyleDraft {
  name: string;
  desc: string;
  dims: StyleDims;
  reply: string;
}

export async function styleChat(history: { role: "user" | "assistant"; content: string }[]): Promise<StyleDraft> {
  const dimList = DIMS.map(([k, l]) => `${k}：${l}`).join("\n");
  const res = await chatJson<unknown>(
    [
      sys(`你帮小说作者把想要的“写法”整理成风格块。风格块只描述怎么写（视角、语言、词汇质感、节奏、对白、基调、避免什么），绝不包含人物、情节、桥段、设定名词和套路。
用户提到具体情节时，把它翻译成写法，或者说明风格块不放这些。
维度：
${dimList}
返回 JSON：{"name":"风格名","desc":"适用场景","dims":{"pov":"","lang":"","vocab":"","rhythm":"","dialog":"","tone":"","avoid":""},"reply":"给作者的一两句说明，以及可以怎么调"}`),
      ...history.map((m) => ({ role: m.role, content: m.content }) as Msg),
    ],
    { temperature: 0.9 },
  );
  return normDraft(res);
}

export async function fuseStyles(blocks: StyleBlock[], note: string): Promise<StyleDraft> {
  const res = await chatJson<unknown>(
    [
      sys("你把几个小说风格块融合成一个新的风格块。只写怎么写，不写内容。冲突的地方要做取舍并说明。返回 JSON：{name, desc, dims:{pov,lang,vocab,rhythm,dialog,tone,avoid}, reply}"),
      user(`要融合的风格：\n${blocks.map((b) => `【${b.name}】${b.desc}\n` + DIMS.filter(([k]) => b.dims[k]).map(([k, l]) => `${l}：${b.dims[k]}`).join("\n")).join("\n\n")}\n\n作者的要求：${note || "以第一个为主"}`),
    ],
    { temperature: 0.8 },
  );
  return normDraft(res, blocks.map((b) => b.name).join("×"));
}

/** 拆书：根据统计数字和三段样本，描述这本书的写法（不复述情节） */
export async function describeStyle(title: string, metricsLine: string, samples: string[]): Promise<StyleDraft> {
  const res = await chatJson<unknown>(
    [
      sys(`你是小说编辑，帮作者把一本书的“写法”提炼成风格块。只描述怎么写：视角、语言质感、词汇质感、节奏、对白、基调、避免什么。
绝不写人物名、情节、设定名词、桥段和套路，也不要引用原文句子。描述要具体到能照着写，比如“动作句多用单字动词”“心理活动借一个小动作带过”。
返回 JSON：{"name":"风格名（不用书名，用写法特点命名，6 字内）","desc":"适用场景","dims":{"pov":"","lang":"","vocab":"","rhythm":"","dialog":"","tone":"","avoid":""},"reply":"一两句说明这本书写法最值得学的地方"}`),
      user(`书名：${title}\n${metricsLine}\n\n下面是从书里抽的三段（开头、中段、后段），只用来观察写法：\n\n${samples.map((x, i) => `【片段${i + 1}】\n${x}`).join("\n\n")}`),
    ],
    { temperature: 0.6 },
  );
  return normDraft(res, "拆书风格");
}

export { leak };
