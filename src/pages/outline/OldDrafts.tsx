// 「整理旧稿」：导入或已经写了好几章的书，一次把旧章归档、补本章大纲、整理人物、提取时间线事件，
// 后面 AI 写大纲和正文时才接得上前情。
import { useEffect, useRef, useState } from "react";
import { useStore, toast } from "../../lib/store";
import { useSetting } from "../../lib/hooks";
import { allChapters, sortEvents, type ChRef } from "../../lib/outline";
import { olText } from "../../lib/chapterOutline";
import * as repo from "../../lib/repo";
import * as arc from "../../lib/ai/archive";
import * as T from "../../lib/ai/tasks";
import { errText } from "../../lib/ai/client";
import { uid } from "../../lib/util";
import { ctx } from "./ctx";
import { applyCharScan } from "./Chars";

export interface DraftFacts {
  /** 有正文的章 */
  texted: ChRef[];
  words: Map<string, number>;
  /** 有正文但本章大纲空着 */
  noOl: number;
  /** 有正文但时间线上没有事件 */
  noEv: number;
}

export async function draftFacts(work: string): Promise<DraftFacts> {
  const s = useStore.getState();
  const ts = await repo.allTexts(work);
  const words = new Map(ts.map((t) => [t.id, t.words ?? 0]));
  const texted = allChapters(s.vols).filter((r) => (words.get(r.ch.id) ?? 0) > 0);
  const evCh = new Set(s.events.map((e) => e.ch).filter(Boolean));
  return { texted, words, noOl: texted.filter((r) => !olText(r.ch)).length, noEv: texted.filter((r) => !evCh.has(r.ch.id)).length };
}

type Prog = { step: string; done: number; total: number };

export function OldDrafts({ force = false, onClose }: { force?: boolean; onClose?: () => void }) {
  const work = useStore((s) => s.work);
  const vols = useStore((s) => s.vols);
  const events = useStore((s) => s.events);
  const chars = useStore((s) => s.chars);
  const [hide, setHide, ready] = useSetting<Record<string, number>>("oldDrafts", {});
  const [f, setF] = useState<DraftFacts | null>(null);
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(0);
  const [doOl, setDoOl] = useState(true);
  const [doChars, setDoChars] = useState(true);
  const [doEv, setDoEv] = useState(true);
  const [prog, setProg] = useState<Prog | null>(null);
  const [result, setResult] = useState<string[] | null>(null);
  const stop = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!work) return;
    draftFacts(work.id).then((x) => {
      setF(x);
      if (x.texted.length) {
        setFrom((v) => (v === 1 ? x.texted[0].no : v));
        setTo((v) => v || x.texted[x.texted.length - 1].no);
      }
    });
  }, [work?.id, vols, events]);
  useEffect(() => setDoChars(!chars.length), [chars.length === 0]);

  if (!ready || !work || !f) return null;
  const need = f.noOl > 0 || f.noEv > 0 || !chars.length;
  // 只有写了好几章、还缺东西的书才自动出现；点按钮打开的随时都显示
  if (!force && (hide[work.id] || f.texted.length < 3 || !need) && !prog && !result) return null;
  const pick = f.texted.filter((r) => r.no >= from && r.no <= (to || Infinity));
  const evCh = new Set(events.map((e) => e.ch));
  const evList = pick.filter((r) => !evCh.has(r.ch.id));
  const w = pick.map((r) => f.words.get(r.ch.id) ?? 0);
  // 归档一章一次请求，提取事件再一次，整理人物整批一次
  const cost = arc.estimateCost(w) + (doEv ? arc.estimateCost(evList.map((r) => f.words.get(r.ch.id) ?? 0)) : 0) + (doChars ? 0.02 : 0);
  const close = () => {
    setHide({ ...hide, [work.id]: 1 });
    onClose?.();
  };

  async function run() {
    stop.current = new AbortController();
    const sig = stop.current.signal;
    const lines: string[] = [];
    try {
      // 1. 归档：本章摘要、章末状态、人物变化。没归档过或者改动大的才跑
      const arcs = await arc.archiveMap(work!.id);
      const todo = pick.filter((r) => !arcs.get(r.ch.id)?.summary);
      if (todo.length) {
        setProg({ step: "归档旧章", done: 0, total: todo.length });
        const r = await arc.archiveMany(todo, (done, total, cur) => setProg({ step: `归档旧章${cur ? "：" + cur : ""}`, done, total }), sig, 3);
        lines.push(`归档了 ${r.ok} 章${r.failed ? `，${r.failed} 章失败（${r.err ?? ""}）` : ""}`);
        if (r.failed && !r.ok) throw new Error(r.err || "归档失败");
      }
      if (sig.aborted) throw new Error("已停止");
      // 2. 空着的本章大纲用归档摘要填上，不另外花钱
      if (doOl) {
        const m = await arc.archiveMap(work!.id);
        let n = 0;
        useStore.getState().aiEdit("整理旧稿：用归档摘要填本章大纲", ["vols"], (d) => {
          for (const r of pick) {
            const ch = d.vols[r.v]?.chapters[r.c];
            const sum = m.get(r.ch.id)?.summary;
            if (ch && ch.id === r.ch.id && !olText(ch) && sum) {
              ch.ol = sum;
              n++;
            }
          }
        });
        lines.push(`填了 ${n} 章空着的本章大纲（用的是归档摘要，可以再改）`);
      }
      // 3. 人物
      if (doChars) {
        setProg({ step: "从正文整理人物", done: 0, total: 1 });
        const r = await T.scanCharacters(ctx(), (no) => no >= from && no <= (to || Infinity));
        const got = applyCharScan(r);
        lines.push(`人物表更新了 ${got.length} 处${got.some((x) => x.startsWith("新发现")) ? `，新加 ${got.filter((x) => x.startsWith("新发现")).length} 个人物` : ""}`);
      }
      // 4. 时间线：只提取还没有事件的章，最后一次写进去
      if (doEv && evList.length) {
        const out: { e: Awaited<ReturnType<typeof T.extractEvents>>[number] }[] = [];
        for (const [i, r] of evList.entries()) {
          if (sig.aborted) break;
          setProg({ step: `提取时间线事件：第${r.no}章`, done: i, total: evList.length });
          const t = await repo.loadText(r.ch.id);
          if (!t?.plain?.trim()) continue;
          try {
            const evs = await T.extractEvents(ctx(), r, t.plain);
            out.push(...evs.map((e) => ({ e })));
          } catch (e) {
            lines.push(`第${r.no}章提取事件失败：${errText(e)}`);
          }
        }
        if (out.length)
          useStore.getState().aiEdit(`整理旧稿：从 ${evList.length} 章提取事件`, ["events"], (d) => {
            for (const { e } of out) d.events.push({ ...e, id: uid("e") });
            sortEvents(d.events as any);
          });
        lines.push(`时间线加了 ${out.length} 个事件（标了「AI 提取」）`);
      }
      setResult(lines);
      toast("旧稿整理完了");
    } catch (e) {
      lines.push(sig.aborted ? "已停止，已经做完的部分保留了" : "出错了：" + errText(e));
      setResult(lines);
    } finally {
      setProg(null);
      stop.current = null;
    }
  }

  return (
    <div className="route old-drafts" role="note">
      <div className="route-h">
        <b>整理旧稿</b>
        <span className="muted">
          这本书已有 {f.texted.length} 章正文{f.noOl ? `，${f.noOl} 章没有本章大纲` : ""}{f.noEv ? `，${f.noEv} 章没进时间线` : ""}{chars.length ? "" : "，人物表是空的"}。整理一遍，AI 写后面的大纲和正文时才接得上前情。
        </span>
        {!prog && (
          <button type="button" className="btn sm" onClick={close}>
            {result ? "收起" : "不用了，关掉"}
          </button>
        )}
      </div>
      {result ? (
        <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
          {result.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
          <li className="muted">不满意的可以在「记忆 → AI 变更记录」里整组撤销。</li>
        </ul>
      ) : prog ? (
        <div style={{ marginTop: 6 }}>
          <p style={{ margin: "0 0 4px" }}>
            {prog.step}（{prog.done}/{prog.total}）
          </p>
          <progress max={prog.total || 1} value={prog.done} style={{ width: "100%" }} />
          <button className="btn sm" type="button" onClick={() => stop.current?.abort()}>
            停止
          </button>
        </div>
      ) : (
        <div className="addrow" style={{ flexWrap: "wrap", marginTop: 6 }}>
          <label className="legend" style={{ margin: 0 }}>
            范围：第
            <input type="number" min={1} value={from} style={{ width: 64 }} aria-label="从第几章" onChange={(e) => setFrom(Math.max(1, +e.target.value || 1))} />
            章到第
            <input type="number" min={1} value={to} style={{ width: 64 }} aria-label="到第几章" onChange={(e) => setTo(Math.max(1, +e.target.value || 1))} />章（{pick.length} 章有正文）
          </label>
          <label className="legend" style={{ margin: 0 }}>
            <input type="checkbox" checked={doOl} onChange={(e) => setDoOl(e.target.checked)} /> 归档后用摘要填空着的本章大纲
          </label>
          <label className="legend" style={{ margin: 0 }}>
            <input type="checkbox" checked={doChars} onChange={(e) => setDoChars(e.target.checked)} /> 从正文整理人物
          </label>
          <label className="legend" style={{ margin: 0 }}>
            <input type="checkbox" checked={doEv} onChange={(e) => setDoEv(e.target.checked)} /> 提取时间线事件（{evList.length} 章还没有）
          </label>
          <button className="btn primary" type="button" disabled={!pick.length} onClick={run}>
            开始整理
          </button>
          <span className="legend" style={{ margin: 0 }}>逐章归档是必做的一步。大约要花 {cost < 0.01 ? "不到 1 分钱" : `${cost.toFixed(2)} 元`}（按 DeepSeek 价格粗估），可以随时停。</span>
        </div>
      )}
    </div>
  );
}
