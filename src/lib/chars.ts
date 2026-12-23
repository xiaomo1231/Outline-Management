import { GROUPS, fieldDef, fieldLabel, isLocked, SIMPLE } from "./charFields";
import type { Character, CallEntry, Scene, StoryEvent, Volume, WriteLimit } from "./types";
import { allChapters, findChapter, type ChRef } from "./outline";
import { cnToNum } from "./util";
import { allLines, leakScan, leakText, openLines, secretContext } from "./secrets";

/** 人物在第 no 章时的状态：初始卡加上这一章及之前已生效的变化 */
export function snapshot(c: Character, vols: Volume[], no: number): Record<string, string> {
  const f = { ...c.f };
  const chs = allChapters(vols);
  // 挂的章已经不在了（老数据里删章后留下的）：不知道该从哪章起算，不生效，免得从第 1 章起就变了
  const nOf = (id: string) => chs.find((x) => x.ch.id === id)?.no ?? Infinity;
  const list = (c.changes ?? []).filter((x) => x.status === "applied" && nOf(x.ch) <= no).sort((a, b) => nOf(a.ch) - nOf(b.ch) || a.at - b.at);
  for (const x of list) f[x.field] = x.to;
  return f;
}

/** 某个字段在第 no 章是否还不能写进正文 */
export function hiddenAt(c: Character, k: string, no: number): boolean {
  const d = fieldDef(k);
  if (d?.flag !== "hid") return false;
  const r = c.rev?.[k];
  if (!r || r.s === "未揭示") {
    // 「第10章」「第十章」都认
    const m = r?.ch && /\d+|[零〇一二两三四五六七八九十百千万]+/.exec(r.ch);
    const at = m ? (/\d/.test(m[0]) ? +m[0] : cnToNum(m[0])) : NaN;
    return !(at <= no);
  }
  return false;
}

/**
 * 写成给 AI 看的人设描述。forProse 时去掉还没揭示的隐藏项（它们另外放进 proseSecrets 的「只给你看」一段），
 * 已经揭示的身份摘要当普通设定写进来。
 */
export function describe(c: Character, vols: Volume[], no: number, opts: { forProse?: boolean; brief?: boolean } = {}): string {
  const f = snapshot(c, vols, no);
  const lines = [`【${c.name || "（未命名）"}】${c.role}`];
  const keys = opts.brief ? SIMPLE.map((x) => x[0]) : Object.keys(f);
  for (const k of keys) {
    const v = f[k];
    if (!v) continue;
    if (opts.forProse && hiddenAt(c, k, no)) continue;
    const d = fieldDef(k);
    const flag = isLocked(c, k) ? "（锁定，不能写出矛盾，也不能改）" : d?.flag === "hid" && !opts.forProse ? `（${c.rev?.[k]?.s ?? "未揭示"}）` : "";
    lines.push(`${fieldLabel(k)}${flag}：${v}`);
  }
  lines.push(...(opts.forProse ? openLines(c, vols, no) : allLines(c, vols, no)));
  const knows = (c.knows ?? []).filter((x) => !x.ch || (findChapter(vols, x.ch)?.no ?? Infinity) <= no);
  if (knows.length) lines.push("已经知道：" + knows.map((x) => x.secret).join("；"));
  if (c.dead && (findChapter(vols, c.dead)?.no ?? Infinity) <= no) lines.push("状态：已死亡");
  return lines.join("\n");
}

/** 写正文时的隐藏设定：还要保密的（AI 知道但不能写破）和本章揭示的 */
export function proseSecrets(people: Character[], vols: Volume[], r: ChRef) {
  return secretContext(people, vols, r, (c) => snapshot(c, vols, r.no), hiddenAt);
}

export function completion(c: Character): { done: number; all: number; groups: Record<string, [number, number]> } {
  let done = 0;
  let all = 0;
  const groups: Record<string, [number, number]> = {};
  for (const g of GROUPS) {
    const keys = [...g.fields.map((f) => f.k), ...(c.custom?.[g.id] ?? []).map((x) => x.k)];
    const d = keys.filter((k) => (c.f[k] || "").trim()).length;
    groups[g.id] = [d, keys.length];
    done += d;
    all += keys.length;
  }
  return { done, all, groups };
}

export interface RuleIssue {
  lv: "r" | "y";
  text: string;
  quote?: string;
}

/** 第一层人设检查：不调 AI。已死人物出场、称呼不符、锁定项关键词冲突 */
export function ruleCheck(text: string, chars: Character[], calls: CallEntry[], vols: Volume[], no: number): RuleIssue[] {
  const out: RuleIssue[] = [];
  for (const c of chars) {
    if (!c.name) continue;
    const deadNo = c.dead ? findChapter(vols, c.dead)?.no : undefined;
    if (deadNo && deadNo < no && text.includes(c.name)) {
      const i = text.indexOf(c.name);
      const around = text.slice(Math.max(0, i - 20), i + 30);
      if (!/(想起|记得|坟|遗|生前|死去|已故|当年)/.test(around)) out.push({ lv: "r", text: `「${c.name}」在第 ${deadNo} 章已经死亡，这里又出场了。`, quote: around });
    }
    // 锁定的外貌：例如设定“左眉有疤”，正文写“右眉的疤”。外貌设成随剧情变化时不查
    if (!isLocked(c, "look")) continue;
    const look = snapshot(c, vols, no).look || "";
    const side = /(左|右)(眉|眼|手|脸|耳|臂|腿)/.exec(look);
    if (side) {
      const other = (side[1] === "左" ? "右" : "左") + side[2];
      const re = new RegExp(`${c.name}[^。]{0,20}${other}`);
      const m = re.exec(text);
      if (m) out.push({ lv: "r", text: `「${c.name}」的锁定外貌是「${look}」，这里写成了「${other}」。`, quote: m[0] });
    }
  }
  // 隐藏设定：还没到揭示章就写出了泄露词
  const seen = new Set<string>();
  for (const h of leakScan(text, chars, vols, no)) {
    const k = h.secret.id + h.word;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ lv: "r", text: leakText(h) + "改掉这句，或者在写作页「出场人物」里把这一条改成本章揭示。", quote: text.slice(Math.max(0, h.from - 15), h.to + 15) });
  }
  // 称呼表：在对白里用错称呼
  for (const e of calls) {
    if (!e.from || !e.to || !e.term) continue;
    const re = new RegExp(`${e.from}[^。“]{0,12}[道说问喊叫][:：，,]?“([^”]{0,40})”`, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const line = m[1];
      const target = chars.find((c) => c.name === e.to);
      const aliases = [target?.name, ...(target?.f.alias || "").split(/[、，,（）()]/)].filter(Boolean) as string[];
      if (aliases.some((a) => line.startsWith(a)) && !line.includes(e.term)) out.push({ lv: "y", text: `称呼表里「${e.from}」叫「${e.to}」为「${e.term}」，这句对白用了别的叫法。`, quote: m[0] });
    }
  }
  return out;
}

/** 名字列表里换一个名字（场景出场人物、写作限制管的人） */
function swap(list: string[], from: string, to: string): string[] {
  return list.includes(from) ? [...new Set(list.map((x) => (x === from ? to : x)))] : list;
}

/**
 * 人物改名后，按名字引用他的地方跟着改：称呼表、场景出场人物和视角、事件人物、写作限制管的人。
 * 改成空名字、或者别的人物还在用旧名字（重名）时不动，免得把别人的也改了。
 */
export function renameRefs(d: { chars: Character[]; vols: Volume[]; events: StoryEvent[]; calls: CallEntry[]; limits?: WriteLimit[] }, from: string, to: string) {
  from = from.trim();
  to = to.trim();
  if (!from || !to || from === to || d.chars.some((c) => c.name.trim() === from)) return;
  for (const e of d.calls) {
    if (e.from === from) e.from = to;
    if (e.to === from) e.to = to;
  }
  const scene = (s: Scene) => {
    s.who = swap(s.who, from, to);
    if (s.pov === from) s.pov = to;
  };
  d.vols.forEach((v) => v.chapters.forEach((ch) => ch.scenes.forEach(scene)));
  for (const e of d.events)
    if (e.who)
      e.who = e.who
        .split(/([、,，\s]+)/)
        .map((x) => (x === from ? to : x))
        .join("");
  for (const l of d.limits ?? []) if (l.who?.names.includes(from)) l.who.names = swap(l.who.names, from, to);
}

/** 大纲、时间线、卷纲里写着人名的文字字段（改名时一起看） */
function nameTexts(d: { vols: Volume[]; events: StoryEvent[] }): [Record<string, any>, string][] {
  const out: [Record<string, any>, string][] = [];
  for (const v of d.vols) {
    for (const k of ["title", "outline", "goal", "climax", "hook"]) out.push([v, k]);
    for (const ch of v.chapters) {
      for (const k of ["title", "ol", "hook", "fn", "note", "focus"]) out.push([ch, k]);
      for (const sc of ch.scenes) for (const k of ["t", "goal", "conf", "turn", "result", "plant", "pay", "reveal", "note", "place"]) out.push([sc, k]);
    }
  }
  for (const e of d.events) for (const k of ["t", "cause", "process", "result", "impact", "reveal", "note", "fore", "place"]) out.push([e, k]);
  return out;
}

/** 大纲、时间线、卷纲里还有几处写着这个名字 */
export function countNameText(d: { vols: Volume[]; events: StoryEvent[] }, name: string): number {
  name = name.trim();
  if (name.length < 2) return 0;
  return nameTexts(d).reduce((a, [o, k]) => a + (typeof o[k] === "string" ? o[k].split(name).length - 1 : 0), 0);
}

/** 把大纲、时间线、卷纲文字里的旧名换成新名，返回换了几处 */
export function replaceNameText(d: { vols: Volume[]; events: StoryEvent[] }, from: string, to: string): number {
  from = from.trim();
  to = to.trim();
  if (from.length < 2 || !to || from === to) return 0;
  let n = 0;
  for (const [o, k] of nameTexts(d)) {
    if (typeof o[k] !== "string" || !o[k].includes(from)) continue;
    n += o[k].split(from).length - 1;
    o[k] = o[k].split(from).join(to);
  }
  return n;
}
