import type { Character, Scene } from "./types";

/** 人物的所有叫法：名字、别名、身份摘要里的对外称呼（化名），太短（单字）的别名不算，免得误认 */
export function namesOf(c: Pick<Character, "name" | "f"> & Partial<Pick<Character, "secrets">>): string[] {
  const alias = [...(c.f?.alias || "").split(/[、，,；;（）()\s/]+/), ...(c.secrets ?? []).map((s) => s.cover || "")].map((x) => x.trim()).filter((x) => x.length >= 2);
  return [...new Set([c.name.trim(), ...alias].filter(Boolean))];
}

/** 文字里提到了哪些人物（按名字或别名），返回人物表里的正式名字 */
export function mentioned(chars: (Pick<Character, "name" | "f"> & Partial<Pick<Character, "secrets">>)[], text: string): string[] {
  if (!text) return [];
  return chars.filter((c) => c.name.trim() && namesOf(c).some((n) => text.includes(n))).map((c) => c.name.trim());
}

/** 场景卡里算「大纲」的文字 */
export const SCENE_TEXT = ["t", "goal", "conf", "turn", "result", "plant", "pay", "reveal", "note"] as const;
/** 自动勾出场人物只看这几项：信息揭示、伏笔、备注里写到的人常常只是被提到，不一定在场 */
export const WHO_TEXT = ["t", "goal", "conf", "turn", "result"] as const;
export function whoText(s: Partial<Scene>): string {
  return WHO_TEXT.map((k) => (s[k] as string) || "").join("\n");
}
export function sceneText(s: Partial<Scene>): string {
  return SCENE_TEXT.map((k) => (s[k] as string) || "").join("\n");
}

/** 补上新提到的人物：只加不减，作者手动取消勾选的不会被加回来，除非文字里又新提到了他 */
export function addMentioned(who: string[], chars: Pick<Character, "name" | "f">[], before: string, after: string): string[] {
  const old = new Set(mentioned(chars, before));
  const add = mentioned(chars, after).filter((n) => !old.has(n) && !who.includes(n));
  return add.length ? [...who, ...add] : who;
}
