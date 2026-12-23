// 助手回答存进大纲、时间线、记忆之前的整理：去掉 Markdown 符号和结尾问句，认出编号方案、和已有章重名的章。
import type { Chapter } from "./types";
import { olText } from "./chapterOutline";

/** 去掉 Markdown 符号（加粗、标题、引用、行内代码），保留文字和换行 */
export function plainMd(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(#{1,6}|>)\s*/, "").replace(/^\s*[-*•]\s+/, "· ").replace(/\*\*|__|`/g, "").replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 去掉结尾那种「你更想先推哪一个？」「需要我再展开吗？」的问句 */
export function dropTrailingAsk(text: string): string {
  const lines = text.split("\n");
  while (lines.length > 1) {
    const l = lines[lines.length - 1].trim();
    if (!l || /[？?]\s*$/.test(l) || /^(需要|要不要|如果你|你可以告诉我|告诉我)/.test(l)) lines.pop();
    else break;
  }
  return lines.join("\n").trim();
}

/** 存之前统一整理一遍 */
export function tidyAnswer(text: string): string {
  return dropTrailingAsk(plainMd(text));
}

const OPT_HEAD = /^\s*(?:[#>*\s]*)(?:(?:方向|方案|思路|选项|可能)\s*([0-9一二三四五六七八九十]+)|([0-9]+)[.、)）]|([一二三四五六七八九十]+)[、.．])\s*[：:、.．\s]*(.*)$/;

/** 认出回答里的编号方案（「1. …」「方向一：…」），两条以上才算；每条带标题和正文 */
export function splitOptions(text: string): { t: string; body: string }[] {
  const out: { t: string; body: string[] }[] = [];
  for (const raw of plainMd(text).split("\n")) {
    const l = raw.trim();
    if (!l) continue;
    const m = OPT_HEAD.exec(l);
    // 「第1章」这种是多章大纲，不当成方案
    if (m && !/^第\s*[0-9一二三四五六七八九十]+\s*章/.test(l)) {
      const rest = (m[4] ?? "").trim();
      const [t, ...more] = rest.split(/[：:—]\s*/);
      out.push({ t: (t || rest || `方案${out.length + 1}`).replace(/\*\*/g, "").slice(0, 30), body: more.length ? [more.join("：")] : [] });
    } else if (out.length) out[out.length - 1].body.push(l);
  }
  if (out.length < 2) return [];
  return out.map((x, i) => {
    const body = (i === out.length - 1 ? dropTrailingAsk(x.body.join("\n")) : x.body.join("\n")).trim();
    return { t: x.t, body: body || x.t };
  });
}

/** 多章大纲存进卷里时，每条默认去哪：和已有章同名的标成可能重复，默认不勾 */
export function outlineTargets(chapters: Pick<Chapter, "id" | "title" | "ol" | "olSeg">[], items: { t: string }[]): { dup: string | null; empties: string[] }[] {
  const norm = (s: string) => s.replace(/[\s「」《》“”"'：:，,。.！!？?]/g, "");
  const empties = chapters.filter((c) => !olText(c as Chapter)).map((c) => c.id);
  return items.map((x) => {
    const n = norm(x.t);
    const dup = n.length >= 2 ? chapters.find((c) => norm(c.title) && norm(c.title).length >= 2 && (norm(c.title) === n || norm(c.title).includes(n) || n.includes(norm(c.title))))?.id ?? null : null;
    return { dup, empties };
  });
}
