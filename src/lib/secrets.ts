// 身份摘要：人物的隐藏身份、出身、能力、关系。AI 写正文时知道，但到揭示那一章之前不能写破。
import type { Character, CharSecret, Volume } from "./types";
import { allChapters, findChapter, type ChRef } from "./outline";
import { fieldDef, fieldLabel } from "./charFields";
import { olText } from "./chapterOutline";
import { sceneText } from "./mention";
import { cnToNum } from "./util";

export const SECRET_KINDS = ["身份", "出身 / 血统", "能力", "关系", "其他"];

/** 老版本「隐藏属性」组的字段，迁移成身份摘要 */
const LEGACY: Record<string, string> = { hid_id: "身份", hid_blood: "出身 / 血统", hid_ab: "能力", hid_rel: "关系" };

export type SecretState = "hidden" | "reveal" | "open";

/** 「第10章」「第十章」「10」→ 章号 */
function chNo(s: string | undefined): number {
  const m = s && /\d+|[零〇一二两三四五六七八九十百千万]+/.exec(s);
  return m ? (/\d/.test(m[0]) ? +m[0] : cnToNum(m[0])) : NaN;
}

/**
 * 老数据迁移：隐藏属性组（隐藏身份、出身、能力、关系、已经埋下的暗示）转成身份摘要。
 * id 按人物和字段固定，没保存就再打开一次也得到同样的 id，场景卡里选的揭示不会对不上。
 */
export function migrateSecrets(chars: Character[], vols: Volume[]): Character[] {
  const chs = allChapters(vols);
  return chars.map((c) => {
    const keys = Object.keys(LEGACY).filter((k) => (c.f?.[k] || "").trim());
    const hint = (c.f?.hid_hint || "").trim();
    if (!keys.length && !hint && !Object.keys(LEGACY).some((k) => k in (c.f ?? {}) || c.rev?.[k])) return c;
    const f = { ...c.f };
    const rev = { ...(c.rev ?? {}) };
    const list: CharSecret[] = [...(c.secrets ?? [])];
    for (const k of keys) {
      const id = `sec_${c.id}_${k}`;
      if (list.some((x) => x.id === id)) continue;
      const r = c.rev?.[k];
      const plan = chs.find((x) => x.no === chNo(r?.ch))?.ch.id ?? null;
      const s: CharSecret = { id, kind: LEGACY[k], truth: f[k].trim(), plan };
      if (r?.s === "已揭示") s.done = plan ?? chs[0]?.ch.id ?? "start";
      list.push(s);
    }
    if (hint) {
      const first = list.find((x) => x.id.startsWith(`sec_${c.id}_`)) ?? list[0];
      if (first) first.hint = [first.hint, "已经埋下的暗示：" + hint].filter(Boolean).join("\n");
      else list.push({ id: `sec_${c.id}_hid_hint`, kind: "身份", truth: "", hint: "已经埋下的暗示：" + hint });
    }
    for (const k of [...Object.keys(LEGACY), "hid_hint"]) {
      delete f[k];
      delete rev[k];
    }
    const out: Character = { ...c, f, secrets: list };
    if (c.rev) out.rev = rev;
    return out;
  });
}

/** 一条隐藏设定在哪一章揭示：取最早的一章；作者在某章标了「不揭示」的，那一章不算。没有就是 Infinity */
export function revealNo(s: CharSecret, vols: Volume[]): number {
  if (s.done === "start") return 0;
  let best = Infinity;
  for (const r of allChapters(vols)) {
    if (r.no >= best) break;
    const x = r.ch.rvx?.[s.id];
    if (x === 0) continue;
    if (x === 1 || s.done === r.ch.id || s.plan === r.ch.id || r.ch.scenes.some((sc) => sc.rv?.includes(s.id))) best = r.no;
  }
  return best;
}

/** 第 no 章时：还要保密、本章揭示、已经公开 */
export function stateAt(s: CharSecret, vols: Volume[], no: number): SecretState {
  const at = revealNo(s, vols);
  return no < at ? "hidden" : no === at ? "reveal" : "open";
}

/** 本章揭示的依据，给作者看 */
export function revealWhy(s: CharSecret, r: ChRef): string {
  if (r.ch.rvx?.[s.id] === 1) return "你在写作页确认的";
  const sc = r.ch.scenes.find((x) => x.rv?.includes(s.id));
  if (sc) return `场景「${sc.t || "未命名"}」里选了揭示`;
  if (s.plan === r.ch.id) return "人物卡里的计划揭示章";
  if (s.done === r.ch.id) return "归档时确认本章已经揭示";
  return "";
}

export function secretTitle(s: CharSecret): string {
  return "隐藏" + (s.kind || "设定").replace(/ \/ .*/, "");
}

/** 泄露关键词：作者填的，加上不太长的真相原文 */
export function leakWords(s: CharSecret): string[] {
  const ws = (s.words || "").split(/[、，,；;\s]+/).map((x) => x.trim()).filter((x) => x.length >= 2);
  const t = s.truth.trim();
  if (t.length >= 2 && t.length <= 12 && !/[，。；、,;]/.test(t)) ws.push(t);
  return [...new Set(ws)];
}

const REVEAL_RE = /(亮明|表明|暴露|揭穿|揭露|揭开|揭晓|拆穿|识破|看穿|坦白|摊牌|公开|承认|说出|道破|点破|曝光)[^。！？\n]{0,6}(身份|真身|来历|出身|身世|血统|秘密|真面目|实力|能力|修为|关系)|真实身份|真面目|真身|身份(曝光|暴露|揭晓|大白|败露)|原来(他|她)?(就)?是|竟然是|竟是/;
const NEG_RE = /(不|没|未|仍|继续|依旧|还在|隐瞒|瞒着|不能|不敢|险些|差点|差一点|避免|以免|免得|防止)[^。！？，\n]{0,4}(暴露|揭穿|亮明|识破|看穿|说破|道破|点破|坦白|摊牌|公开|承认|曝光|发现|说出)/;
const KIND_RE: Record<string, RegExp> = { 身份: /身份|真身|真面目/, "出身 / 血统": /出身|身世|血统|来历/, 能力: /能力|实力|修为|本事/, 关系: /关系|父|母|兄|弟|姐|妹|师/ };

export interface Guess {
  char: Character;
  secret: CharSecret;
  quote: string;
}

/**
 * 从本章大纲和场景卡的文字里猜：是不是要揭示某人的隐藏设定。
 * 只猜还在保密、作者也没在本章确认过的；猜出来不生效，要作者在写作页点确认。
 */
export function guessReveals(chars: Character[], vols: Volume[], r: ChRef): Guess[] {
  const text = [olText(r.ch), ...r.ch.scenes.map((s) => sceneText(s))].join("\n");
  if (!text.trim()) return [];
  const sents = text.split(/[。！？!?\n]+/).filter((x) => x.trim());
  const out: Guess[] = [];
  for (const c of chars) {
    const list = (c.secrets ?? []).filter((s) => s.truth.trim() && r.ch.rvx?.[s.id] == null && stateAt(s, vols, r.no) === "hidden");
    if (!list.length || !c.name.trim()) continue;
    const names = [c.name.trim(), ...(c.f?.alias || "").split(/[、，,；;（）()\s/]+/).filter((x) => x.length >= 2), ...list.map((s) => (s.cover || "").trim()).filter((x) => x.length >= 2)];
    for (const st of sents) {
      if (!names.some((n) => st.includes(n))) continue;
      if (!REVEAL_RE.test(st) || NEG_RE.test(st)) continue;
      const hitWord = list.find((s) => leakWords(s).some((w) => st.includes(w)));
      // 一个人有几条隐藏设定：按句子里的词认是哪一条，认不出就算最早要揭示的那条
      const s = hitWord ?? list.find((x) => KIND_RE[x.kind]?.test(st)) ?? list[0];
      if (!out.some((g) => g.secret.id === s.id)) out.push({ char: c, secret: s, quote: st.trim().slice(0, 60) });
    }
  }
  return out;
}

/** 某人物在第 no 章还要保密的老式可隐藏字段（隐藏性格、心结、秘密） */
function legacyHidden(c: Character, f: Record<string, string>, no: number, hiddenAt: (c: Character, k: string, no: number) => boolean): [string, string][] {
  return Object.keys(f)
    .filter((k) => f[k] && fieldDef(k)?.flag === "hid" && hiddenAt(c, k, no))
    .map((k) => [fieldLabel(k), f[k]]);
}

function knownAt(s: CharSecret, vols: Volume[], no: number): string[] {
  return (s.known ?? []).filter((k) => k.name && (!k.ch || (findChapter(vols, k.ch)?.no ?? Infinity) <= no)).map((k) => k.name);
}

export const SECRET_RULE = `隐藏设定的写法规定：
- 正文的叙述和对白里，不能说出、点明或明显暗示这些真相，下面列的泄露词一个都不能出现。人物按对外身份称呼和介绍。
- 不知情的人物不能表现出知道；知情的人物可以按知道的去行动、做决定，但在不知情的人面前不说破。
- 这个人物是视角人物时，他的内心活动也不能直接想出真相，只写符合对外身份的念头，或者含糊带过。
- 人物的言行和本事要和真相合得上，不要写出和真相矛盾的事，但表面上要有对外身份说得通的理由。
- 只能埋「可以埋的暗示」里写明的线索，没写的一律不加暗示，也不要用「他似乎藏着什么」这类旁白去暗示。`;

/**
 * 写正文用的隐藏设定提示：还要保密的、本章揭示的。已经公开的并入人物描述（见 openLines）。
 * hiddenAt 由 chars.ts 传进来，避免循环引用。
 */
export function secretContext(people: Character[], vols: Volume[], r: ChRef, f: (c: Character) => Record<string, string>, hiddenAt: (c: Character, k: string, no: number) => boolean): { hidden: string; reveal: string } {
  const hid: string[] = [];
  const rev: string[] = [];
  for (const c of people) {
    const lines: string[] = [];
    const cover = (c.secrets ?? []).map((s) => s.cover?.trim()).find(Boolean);
    for (const s of c.secrets ?? []) {
      if (!s.truth.trim()) continue;
      const st = stateAt(s, vols, r.no);
      if (st === "hidden") {
        if (s.ai === "hide") continue;
        const known = knownAt(s, vols, r.no);
        const ws = leakWords(s);
        lines.push(`- ${secretTitle(s)}：${s.truth.trim()}。知情的人：${known.length ? known.join("、") : "没有别人知道"}。${s.hint?.trim() ? "可以埋的暗示：" + s.hint.trim().replace(/\n+/g, "；") : "不要埋任何暗示。"}${ws.length ? "泄露词：" + ws.join("、") + "。" : ""}`);
      } else if (st === "reveal") {
        rev.push(`- ${c.name}的${secretTitle(s).slice(2)}：${s.truth.trim()}。揭示给：读者${s.to?.length ? "，以及" + s.to.join("、") : "，在场人物谁知道了按大纲写"}。`);
      }
    }
    for (const [k, v] of legacyHidden(c, f(c), r.no, hiddenAt)) lines.push(`- ${k}：${v}。不要埋任何暗示。`);
    if (lines.length) hid.push(`【${c.name}】正文里按对外身份写：${f(c).id || "见人物描述"}${cover ? `，称呼用「${cover}」` : ""}\n${lines.join("\n")}`);
  }
  return {
    hidden: hid.length ? `=== 人物的隐藏设定（只给你看，第${r.no}章还不能写破）===\n${hid.join("\n\n")}\n\n${SECRET_RULE}` : "",
    reveal: rev.length ? `=== 本章要揭示的隐藏设定（大纲要求在本章亮明）===\n${rev.join("\n")}\n按本章大纲安排揭示的时机和方式写出来：揭示之前的段落仍按对外身份写，不要提前透露；没被揭示到的人物在本章仍然不知道。` : "",
  };
}

/** 已经公开的隐藏设定：写进人物描述，当普通设定用 */
export function openLines(c: Character, vols: Volume[], no: number): string[] {
  return (c.secrets ?? [])
    .filter((s) => s.truth.trim() && stateAt(s, vols, no) === "open")
    .map((s) => {
      const at = revealNo(s, vols);
      return `${secretTitle(s)}（${at ? `第${at}章已揭示` : "已公开"}）：${s.truth.trim()}`;
    });
}

/** 给作者用的完整描述（助手聊天、人设检查）：全部隐藏设定和状态 */
export function allLines(c: Character, vols: Volume[], no: number): string[] {
  return (c.secrets ?? [])
    .filter((s) => s.truth.trim())
    .map((s) => {
      const st = stateAt(s, vols, no);
      const at = revealNo(s, vols);
      const known = knownAt(s, vols, no);
      const tag = st === "open" ? (at ? `第${at}章已揭示` : "已公开") : st === "reveal" ? "本章揭示" : `未揭示${at < Infinity ? `，计划第${at}章揭示` : ""}，揭示前正文不能写破${known.length ? "；知情：" + known.join("、") : ""}`;
      return `${secretTitle(s)}（${tag}）：${s.truth.trim()}`;
    });
}

export interface LeakHit {
  from: number;
  to: number;
  word: string;
  name: string;
  secret: CharSecret;
  /** 计划第几章揭示，没有计划是 Infinity */
  at: number;
}

/** 揭示之前正文里出现了泄露词 */
export function leakScan(text: string, chars: Character[], vols: Volume[], no: number): LeakHit[] {
  const out: LeakHit[] = [];
  if (!text) return out;
  for (const c of chars)
    for (const s of c.secrets ?? []) {
      if (stateAt(s, vols, no) !== "hidden") continue;
      for (const w of leakWords(s)) {
        let i = text.indexOf(w);
        while (i >= 0) {
          out.push({ from: i, to: i + w.length, word: w, name: c.name, secret: s, at: revealNo(s, vols) });
          i = text.indexOf(w, i + w.length);
        }
      }
    }
  // 重叠的只留最长的（「魔尊独子」里的「魔尊」不再单报）
  let end = -1;
  return out
    .sort((a, b) => a.from - b.from || b.to - a.to)
    .filter((h) => (h.from >= end ? ((end = h.to), true) : false));
}

export function leakText(h: Pick<LeakHit, "name" | "secret" | "at" | "word">): string {
  return `「${h.name}」的${secretTitle(h.secret)}${h.at < Infinity ? `计划第${h.at}章才揭示` : "还没有安排揭示"}，这里写出了「${h.word}」。`;
}

/** 人物最早在哪一章出场（场景出场人物、视角、本章大纲提到） */
export function firstSeen(c: Character, vols: Volume[]): number {
  const names = [c.name.trim(), ...(c.secrets ?? []).map((s) => (s.cover || "").trim())].filter((x) => x.length >= 1);
  for (const r of allChapters(vols)) {
    if (r.ch.scenes.some((s) => s.who.includes(c.name) || s.pov === c.name)) return r.no;
    const t = olText(r.ch);
    if (names.some((n) => n.length >= 2 && t.includes(n))) return r.no;
  }
  return Infinity;
}

/**
 * 记下一条隐藏设定在某章揭示了：实际揭示章、揭示给谁，并给这些人加知情范围（标了来源，撤回时能一起去掉）。
 * 在 immer 草稿上改。
 */
export function recordReveal(chars: Character[], owner: Character, s: CharSecret, chId: string, to: string[]) {
  s.done = chId;
  const names = [...new Set([...(s.to ?? []), ...to.map((x) => x.trim()).filter((x) => x && x !== owner.name)])];
  if (names.length) s.to = names;
  for (const n of names) {
    const p = chars.find((x) => x.name === n);
    if (!p) continue;
    p.knows = (p.knows ?? []).filter((k) => k.sec !== s.id);
    p.knows.push({ secret: `${owner.name}的${secretTitle(s).slice(2)}：${s.truth.trim()}`, ch: chId, sec: s.id });
  }
}

/** 撤回揭示：归档发现揭示段落被删掉了 */
export function undoReveal(chars: Character[], s: CharSecret) {
  s.done = null;
  for (const p of chars) if (p.knows?.some((k) => k.sec === s.id)) p.knows = p.knows.filter((k) => k.sec !== s.id);
}

/** 所有人物的所有隐藏设定，揭示表用 */
export function allSecrets(chars: Character[]): { c: Character; s: CharSecret }[] {
  return chars.flatMap((c) => (c.secrets ?? []).map((s) => ({ c, s })));
}
