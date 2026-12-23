// 导出大纲、时间线、人物表：Markdown（卷 → 章 → 场景）和 CSV（表格软件能直接打开）
import type { Character, StoryEvent, Volume } from "./types";
import { allChapters, dayLabel, findChapter } from "./outline";
import { olText } from "./chapterOutline";
import { fieldLabel } from "./charFields";

/** CSV 一格：有逗号、引号、换行就加引号 */
function cell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** 前面加 BOM，Excel 打开中文不乱码 */
export function toCsv(rows: unknown[][]): string {
  return "\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

export function outlineMd(book: { name: string; intro?: string }, vols: Volume[]): string {
  const out: string[] = [`# ${book.name}`];
  if (book.intro?.trim()) out.push("", book.intro.trim());
  const all = allChapters(vols);
  vols.forEach((v, vi) => {
    out.push("", `## ${v.title || `第${vi + 1}卷`}`);
    if (v.outline?.trim()) out.push("", v.outline.trim());
    const meta = [v.goal && `本卷目标：${v.goal}`, v.climax && `本卷高潮：${v.climax}`, v.hook && `卷末钩子：${v.hook}`].filter(Boolean);
    if (meta.length) out.push("", ...meta.map((m) => `- ${m}`));
    for (const r of all.filter((x) => x.v === vi)) {
      out.push("", `### 第${r.no}章 ${r.ch.title || "（未命名）"}`);
      if (olText(r.ch)) out.push("", olText(r.ch));
      if (r.ch.focus?.trim()) out.push("", `写作重点：${r.ch.focus.trim()}`);
      if (r.ch.hook?.trim()) out.push("", `章末钩子：${r.ch.hook.trim()}`);
      r.ch.scenes.forEach((s, i) => {
        const bits = [s.goal && `目标：${s.goal}`, s.conf && `冲突：${s.conf}`, s.who.length && `人物：${s.who.join("、")}`, s.pov && `视角：${s.pov}`, s.day != null && `故事时间：${dayLabel(s.day)}${s.time ? " " + s.time : ""}`, s.place && `地点：${s.place}`, s.plant && `埋：${s.plant}`, s.pay && `收：${s.pay}`].filter(Boolean);
        out.push(`${i ? "" : "\n"}${i + 1}. **${s.t}**${bits.length ? "　" + bits.join("；") : ""}`);
      });
    }
  });
  return out.join("\n").replace(/\n{3,}/g, "\n\n") + "\n";
}

export function outlineCsv(vols: Volume[]): string {
  const rows: unknown[][] = [["卷", "章号", "章名", "本章大纲", "场景", "第几天", "时刻", "地点", "视角", "人物", "目标", "冲突", "埋伏笔", "收伏笔"]];
  for (const r of allChapters(vols)) {
    const vt = vols[r.v]?.title ?? "";
    if (!r.ch.scenes.length) rows.push([vt, r.no, r.ch.title, olText(r.ch), "", "", "", "", "", "", "", "", "", ""]);
    r.ch.scenes.forEach((s, i) => rows.push([vt, r.no, r.ch.title, i ? "" : olText(r.ch), s.t, s.day ?? "", s.time ?? "", s.place ?? "", s.pov ?? "", s.who.join("、"), s.goal, s.conf, s.plant, s.pay]));
  }
  return toCsv(rows);
}

const TY: Record<string, string> = { main: "主线", side: "支线", hidden: "暗线", plant: "埋伏笔", pay: "收伏笔" };
export function eventsCsv(vols: Volume[], events: StoryEvent[]): string {
  const rows: unknown[][] = [["第几天", "时刻", "事件", "类型", "人物", "地点", "章", "起因", "经过", "结果", "信息揭示", "伏笔"]];
  for (const e of [...events].sort((a, b) => a.day - b.day)) {
    const r = findChapter(vols, e.ch);
    rows.push([e.day, e.time ?? "", e.t, TY[e.ty] ?? e.ty, e.who, e.place ?? "", r ? `第${r.no}章` : "", e.cause ?? "", e.process ?? "", e.result ?? "", e.reveal ?? "", e.fore ?? ""]);
  }
  return toCsv(rows);
}

export function charsCsv(chars: Character[]): string {
  const keys = [...new Set(chars.flatMap((c) => Object.keys(c.f).filter((k) => c.f[k]?.trim())))];
  const rows: unknown[][] = [["姓名", "定位", ...keys.map((k) => fieldLabel(k))]];
  for (const c of chars) rows.push([c.name, c.role, ...keys.map((k) => c.f[k] ?? "")]);
  return toCsv(rows);
}
