import { useEffect, useState } from "react";
import { useStore, toast } from "../../lib/store";
import CharLimits from "../../components/CharLimits";
import { GROUPS, ROLES, SIMPLE, fieldLabel, fieldMode } from "../../lib/charFields";
import { completion, countNameText, renameRefs, replaceNameText, snapshot } from "../../lib/chars";
import { allChapters, findChapter } from "../../lib/outline";
import * as T from "../../lib/ai/tasks";
import { errText } from "../../lib/ai/client";
import { uid } from "../../lib/util";
import { AsyncButton, Empty } from "../../components/ui";
import type { Say } from "./Outline";
import type { Character, FieldMut, RevealState } from "../../lib/types";
import { ctx } from "./ctx";
import { RevealTable, SecretsEditor } from "../../components/Secrets";

export type CharMode = "simple" | "detail" | "reveal";

export function CharActions({ mode, setMode, say }: { mode: CharMode; setMode: (m: CharMode) => void; say: Say }) {
  const [role, setRole] = useState("配角");
  const edit = useStore((s) => s.edit);
  return (
    <div className="acts">
      <span className="seg" role="group" aria-label="人物视图" style={{ margin: 0, minWidth: 0 }}>
        <button type="button" aria-pressed={mode === "simple"} onClick={() => setMode("simple")}>
          简单版
        </button>
        <button type="button" aria-pressed={mode === "detail"} onClick={() => setMode("detail")}>
          详细版
        </button>
        <button type="button" aria-pressed={mode === "reveal"} onClick={() => setMode("reveal")} title="所有人物的隐藏身份、计划和实际揭示章">
          揭示表
        </button>
      </span>
      <select className="btn" value={role} aria-label="新人物定位" onChange={(e) => setRole(e.target.value)}>
        {ROLES.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
      <button
        className="btn"
        type="button"
        onClick={() => {
          edit("chars", (d) => void d.push({ id: uid("p"), role, name: "", f: {} }));
          toast("已添加，可以点「AI 起草空白项」");
        }}
      >
        添加人物
      </button>
      <AsyncButton
        primary
        onClick={async () => {
          say(<Empty>正在读已写的章节……</Empty>);
          try {
            const r = await T.scanCharacters(ctx());
            if (!r.updates.length && !r.added.length) return say(<Empty>还没有正文，或者没有发现新的人物信息。</Empty>);
            const lines = applyCharScan(r);
            say(
              <>
                <p style={{ margin: "0 0 8px" }}>更新了 {lines.length} 处：</p>
                <ul style={{ margin: 0, paddingLeft: 18 }}>{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
                <p className="empty">每一项都标了来源章节。没有覆盖你写过的内容，只有“关系”会追加。不对可以到「记忆」页的变更记录里整组撤销。</p>
              </>,
            );
          } catch (e) {
            say(<p className="lint bad">{errText(e)}</p>);
          }
        }}
      >
        从正文整理人物
      </AsyncButton>
    </div>
  );
}

/** 把「从正文整理人物」的结果写进人物表：已填的不覆盖，只有“关系”追加；返回改了哪些 */
export function applyCharScan(r: T.ScanResult): string[] {
  const lines: string[] = [];
  useStore.getState().aiEdit("从正文整理人物", ["chars"], (d) => {
    for (const u of r.updates) {
      const p = d.chars.find((x) => x.name === u.name);
      if (!p || !u.field || !u.value) continue;
      if (p.f[u.field] && u.field !== "rel") continue;
      p.f[u.field] = u.field === "rel" && p.f.rel ? p.f.rel + "；" + u.value : u.value;
      (p.ai ??= {})[u.field] = 1;
      (p.src ??= {})[u.field] = `第${u.ch}章`;
      lines.push(`${p.name} · ${fieldLabel(u.field)}`);
    }
    for (const a of r.added) {
      if (d.chars.some((x) => x.name === a.name)) continue;
      const ai: Record<string, 1> = {};
      const src: Record<string, string> = {};
      Object.keys(a.fields || {}).forEach((k) => ((ai[k] = 1), (src[k] = `第${a.ch}章`)));
      d.chars.push({ id: uid("p"), role: ROLES.includes(a.role) ? a.role : "配角", name: a.name, f: a.fields || {}, ai, src });
      lines.push(`新发现人物：${a.name}`);
    }
  });
  return lines;
}

async function draft(i: number, scope: string, say: Say) {
  const c = useStore.getState().chars[i];
  try {
    const r = await T.draftCharacter(ctx(), c, scope);
    const n = Object.keys(r).length;
    if (!n) return say(<Empty>没有空白项需要补。</Empty>);
    useStore.getState().aiEdit(`AI 起草「${c.name || c.role}」`, ["chars"], (d) => {
      const p = d.chars.find((x) => x.id === c.id);
      if (!p) return;
      for (const [k, v] of Object.entries(r)) {
        if (k === "__name") {
          p.name = v;
          continue;
        }
        if (p.f[k]) continue;
        p.f[k] = v;
        (p.ai ??= {})[k] = 1;
      }
    });
    say(
      <>
        <p style={{ margin: "0 0 8px" }}>为「{c.name || c.role}」补了 {n} 项，浅黄底是 AI 写的。</p>
        <p className="empty" style={{ margin: 0 }}>
          起草时参考了核心摘要（作品简介、主要人物、文风）。不会改动你已经填的内容。你改过的项会变回普通底色。
        </p>
      </>,
    );
  } catch (e) {
    say(<p className="lint bad">{errText(e)}</p>);
  }
}

/** 改名前的名字：姓名框获得焦点时记下，失去焦点时把称呼表、场景人物等引用一起改过来 */
let nameBefore = "";
const nameFocus = (e: { target: HTMLInputElement }) => void (nameBefore = e.target.value);
function nameBlur(e: { target: HTMLInputElement }) {
  const from = nameBefore;
  const to = e.target.value;
  nameBefore = to;
  if (from.trim() === to.trim()) return;
  useStore.getState().editMany(["vols", "events", "calls", "style"], (d) => renameRefs({ chars: d.chars, vols: d.vols, events: d.events, calls: d.calls, limits: d.style.limits }, from, to));
  // 大纲、时间线文字里还写着旧名：问作者是全部换掉，还是保留旧名当别名
  const st = useStore.getState();
  const n = st.chars.some((c) => c.name.trim() === from.trim()) ? 0 : countNameText(st, from);
  const p = st.chars.find((c) => c.name.trim() === to.trim());
  if (n > 0 && p) setRename({ id: p.id, from: from.trim(), to: to.trim(), n });
}

/** 改名后待处理的旧名（只有一条，新的改名会顶掉旧的） */
type Pending = { id: string; from: string; to: string; n: number };
let pending: Pending | null = null;
const subs = new Set<(p: Pending | null) => void>();
function setRename(p: Pending | null) {
  pending = p;
  subs.forEach((f) => f(p));
}

/** 改名提示：大纲和时间线里还有 N 处旧名，全部替换或记为别名 */
function RenamePrompt() {
  const [p, setP] = useState<Pending | null>(pending);
  useEffect(() => {
    subs.add(setP);
    return () => void subs.delete(setP);
  }, []);
  if (!p) return null;
  return (
    <div className="panel" role="alert" style={{ marginBottom: 10, background: "var(--accent-soft)" }}>
      <p style={{ margin: "0 0 6px" }}>
        「{p.from}」改成了「{p.to}」。出场人物、视角、事件人物、称呼表已经跟着改了，但大纲、时间线和卷纲的文字里还有 <b>{p.n}</b> 处写着「{p.from}」。
      </p>
      <div className="addrow" style={{ marginTop: 0 }}>
        <button
          className="btn primary"
          type="button"
          onClick={() => {
            let n = 0;
            useStore.getState().editMany(["vols", "events"], (d) => void (n = replaceNameText(d, p.from, p.to)));
            toast(`已把 ${n} 处「${p.from}」换成「${p.to}」。正文没动，要换正文用写作页的「查找 → 全书替换」`);
            setRename(null);
          }}
        >
          全部换成「{p.to}」
        </button>
        <button
          className="btn"
          type="button"
          onClick={() => {
            useStore.getState().edit("chars", (d) => {
              const c = d.find((x) => x.id === p.id);
              if (!c) return;
              const al = (c.f.alias || "").split(/[、，,]/).map((x) => x.trim()).filter(Boolean);
              if (!al.includes(p.from)) c.f.alias = [...al, p.from].join("、");
            });
            toast(`已把「${p.from}」记为「${p.to}」的别名，识别人物时两个名字都算`);
            setRename(null);
          }}
        >
          保留旧名，记为别名
        </button>
        <button className="btn" type="button" onClick={() => setRename(null)}>
          先不管
        </button>
      </div>
    </div>
  );
}

function setField(id: string, k: string, v: string) {
  useStore.getState().edit("chars", (d) => {
    const p = d.find((x) => x.id === id);
    if (!p) return;
    p.f[k] = v;
    if (p.ai) delete p.ai[k];
  });
}

export function SimpleChars({ say }: { say: Say }) {
  const chars = useStore((s) => s.chars);
  const edit = useStore((s) => s.edit);
  if (!chars.length) return <Empty>还没有人物，点右上角「添加人物」。</Empty>;
  return (
    <>
    <RenamePrompt />
    <div className="chars">
      {chars.map((c, i) => (
        <div className="cc" key={c.id}>
          <div className="hd">
            <select value={c.role} aria-label="定位" onChange={(e) => edit("chars", (d) => void (d[i].role = e.target.value))}>
              {[...new Set([...ROLES, c.role])].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
            <input value={c.name} placeholder="姓名（可让 AI 起）" aria-label="姓名" onFocus={nameFocus} onBlur={nameBlur} onChange={(e) => edit("chars", (d) => void (d[i].name = e.target.value))} />
          </div>
          {SIMPLE.map(([k, l]) => (
            <div className="fld" key={k}>
              <span>
                {l}
                {k === "look" && <MutToggle c={c} k={k} />}
              </span>
              <div>
                <textarea rows={1} className={c.ai?.[k] ? "aid" : ""} aria-label={l} value={c.f[k] || ""} onChange={(e) => setField(c.id, k, e.target.value)} />
                {c.src?.[k] && <div className="src">来源：{c.src[k]}</div>}
              </div>
            </div>
          ))}
          <details className="sec-fold" open={!!c.secrets?.length}>
            <summary>身份摘要{c.secrets?.length ? `（${c.secrets.length}）` : ""}：隐藏身份，揭示前不写进正文</summary>
            <SecretsEditor c={c} />
          </details>
          <div className="ft">
            <AsyncButton onClick={() => draft(i, "simple", say)}>AI 起草空白项</AsyncButton>
            <button className="btn" type="button" onClick={() => confirm(`删除「${c.name || c.role}」？`) && edit("chars", (d) => void d.splice(i, 1))}>
              删除
            </button>
          </div>
        </div>
      ))}
    </div>
    </>
  );
}

const FLAG: Record<string, string> = { lock: "锁定", hid: "可隐藏", dyn: "随剧情变化" };

/** 字段旁边的小开关：点一下在「锁定」和「随剧情变化」之间切换 */
function MutToggle({ c, k }: { c: Character; k: string }) {
  const edit = useStore((s) => s.edit);
  const m = fieldMode(c, k);
  if (m === "hid") return null;
  const next: FieldMut = m === "lock" ? "dyn" : "lock";
  return (
    <button
      type="button"
      className={"tg mut " + m}
      aria-pressed={m === "lock"}
      title={
        m === "lock"
          ? "锁定：AI 写正文不会改它，正文写出不一样的会报矛盾，每日整理时发现的变化要你点「采纳」才生效。点一下改成随剧情变化。"
          : "随剧情变化：正文写了变化（例如毁容、换装、升级），每日整理时自动记进人设时间轴，之后的章节按新状态写。点一下改成锁定。"
      }
      onClick={() => {
        // 改成随剧情变化时，之前被锁定拦下的变化可以一起采纳
        const held = (c.changes ?? []).filter((x) => x.field === k && x.status === "conflict").length;
        const adopt = next === "dyn" && held > 0 && confirm(`「${fieldLabel(k)}」有 ${held} 条之前因为锁定没有生效的变化，要一起采纳吗？`);
        edit("chars", (d) => {
          const p = d.find((x) => x.id === c.id);
          if (!p) return;
          (p.mut ??= {})[k] = next;
          if (adopt) for (const x of p.changes ?? []) if (x.field === k && x.status === "conflict") x.status = "applied";
        });
      }}
    >
      {m === "lock" ? "锁定" : "随剧情变化"}
    </button>
  );
}

export function RevealChars() {
  return (
    <div className="panel">
      <p className="legend" style={{ marginTop: 0 }}>
        按揭示章排序。揭示章取最早的一个：实际揭示章、计划揭示章、场景卡里选的揭示、写作页里确认的「本章揭示」。归档时 AI 会核对正文，确认揭示了就填实际揭示章，并给得知的人加知情范围。
      </p>
      <RevealTable />
    </div>
  );
}

export function DetailChars({ say }: { say: Say }) {
  const chars = useStore((s) => s.chars);
  const vols = useStore((s) => s.vols);
  const edit = useStore((s) => s.edit);
  const [sel, setSel] = useState(0);
  const [newF, setNewF] = useState<Record<string, string>>({});
  const chs = allChapters(vols);
  const [at, setAt] = useState<number | null>(null);
  // 详细版字段很多，分组默认收起，只展开第一组
  const [openG, setOpenG] = useState<Record<string, boolean>>({ [GROUPS[0]?.id ?? ""]: true });
  const [mc, setMc] = useState<{ ch: string; field: string; to: string; cause: string } | null>(null);
  const c: Character | undefined = chars[Math.min(sel, chars.length - 1)];
  if (!c) return <Empty>还没有人物。</Empty>;
  const ci = chars.indexOf(c);
  const comp = completion(c);
  const no = at ?? chs.length;
  const snap = snapshot(c, vols, no);
  // 挂的章已经删掉的变化排在最后，不生效
  const changes = (c.changes ?? []).slice().sort((a, b) => (findChapter(vols, a.ch)?.no ?? Infinity) - (findChapter(vols, b.ch)?.no ?? Infinity));

  return (
    <>
    <RenamePrompt />
    <div className="cd">
      <div className="cd-list">
        {chars.map((x, i) => {
          const cp = completion(x);
          return (
            <button key={x.id} type="button" aria-current={i === ci} onClick={() => setSel(i)}>
              <b>{x.name || "（未命名）"}</b>
              <small>
                {x.role} · 已填 {cp.done}/{cp.all}
              </small>
              <span className="meter">
                <span style={{ width: (cp.done / cp.all) * 100 + "%" }} />
              </span>
            </button>
          );
        })}
      </div>
      <div>
        <div className="cd-head">
          <div className="r1">
            <select value={c.role} aria-label="定位" onChange={(e) => edit("chars", (d) => void (d[ci].role = e.target.value))}>
              {[...new Set([...ROLES, c.role])].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
            <input value={c.name} placeholder="姓名" aria-label="姓名" onFocus={nameFocus} onBlur={nameBlur} onChange={(e) => edit("chars", (d) => void (d[ci].name = e.target.value))} />
            <AsyncButton primary onClick={() => draft(ci, "all", say)}>
              AI 补全全部空白
            </AsyncButton>
          </div>
          <div className="cd-nav">
            {GROUPS.map((g) => (
              <a key={g.id} href={"#g-" + g.id} onClick={(e) => { e.preventDefault(); setOpenG({ ...openG, [g.id]: true }); setTimeout(() => document.getElementById("g-" + g.id)?.scrollIntoView({ behavior: "smooth" }), 0); }}>
                {g.name}
                <i>
                  {comp.groups[g.id][0]}/{comp.groups[g.id][1]}
                </i>
              </a>
            ))}
            <a href="#g-secrets" onClick={(e) => (e.preventDefault(), document.getElementById("g-secrets")?.scrollIntoView({ behavior: "smooth" }))}>
              身份摘要<i>{c.secrets?.length ?? 0}</i>
            </a>
            <a href="#g-timeline" onClick={(e) => (e.preventDefault(), document.getElementById("g-timeline")?.scrollIntoView({ behavior: "smooth" }))}>
              人设时间轴<i>{changes.length}</i>
            </a>
          </div>
        </div>

        <div className="grp" id="g-limits">
          <header>
            <b>写作限制</b>
            <span className="cnt">给这个人放宽或收紧，例如爱装腔的人可以说文绉绉的词</span>
          </header>
          <div style={{ padding: "10px 14px" }}>
            <CharLimits name={c.name} />
          </div>
        </div>

        <div className="grp" id="g-timeline">
          <header>
            <b>人设时间轴</b>
            <span className="cnt">拖动看他在任意一章的状态</span>
          </header>
          <div style={{ padding: "10px 14px" }}>
            <div className="inline-num">
              <span className="src">第 {no} 章</span>
              <input type="range" min={1} max={Math.max(1, chs.length)} value={no} onChange={(e) => setAt(+e.target.value)} aria-label="章节" />
            </div>
            {changes.length ? (
              <table className="ev" style={{ marginTop: 8 }}>
                <thead>
                  <tr>
                    <th>章</th>
                    <th>字段</th>
                    <th>变化</th>
                    <th>原因</th>
                    <th>状态</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {changes.map((x) => {
                    const n = findChapter(vols, x.ch)?.no;
                    return (
                      <tr key={x.id} style={{ opacity: n == null || n > no ? 0.45 : 1 }}>
                        <td className="num">{n == null ? <span title="这一章已经删除，这条变化不生效">章已删除</span> : `第${n}章`}</td>
                        <td>{fieldLabel(x.field)}</td>
                        <td>
                          {x.from || "（空）"} → <b>{x.to}</b>
                          {x.quote && <div className="src">原文：{x.quote}</div>}
                        </td>
                        <td>{x.cause}</td>
                        <td>{x.status === "conflict" ? <span className="ty pay">锁定项冲突</span> : x.status === "undone" ? "已撤销" : x.by === "ai" ? "AI 记录" : "手动"}</td>
                        <td>
                          {x.status === "conflict" && (
                            <>
                              <button className="btn" type="button" onClick={() => edit("chars", (d) => { const p = d.find((y) => y.id === c.id)!; p.changes!.find((y) => y.id === x.id)!.status = "applied"; })}>
                                采纳
                              </button>{" "}
                            </>
                          )}
                          {x.status !== "undone" && (
                            <button className="btn" type="button" onClick={() => edit("chars", (d) => void (d.find((y) => y.id === c.id)!.changes!.find((y) => y.id === x.id)!.status = "undone"))}>
                              撤销
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <Empty>还没有变化记录。每日整理时，AI 读新写的章节，把人物的变化记在这里；标了「锁定」的字段，变化要你点「采纳」才生效。字段名旁边的标签可以点，在「锁定」和「随剧情变化」之间切换。</Empty>
            )}
            {mc ? (
              <div className="mc-form">
                <select value={mc.ch} aria-label="哪一章" onChange={(e) => setMc({ ...mc, ch: e.target.value })}>
                  {chs.map((r) => (
                    <option key={r.ch.id} value={r.ch.id}>
                      第{r.no}章 {r.ch.title}
                    </option>
                  ))}
                </select>
                <select value={mc.field} aria-label="哪一项" onChange={(e) => setMc({ ...mc, field: e.target.value })}>
                  {GROUPS.flatMap((g) => g.fields.filter((f) => f.flag !== "hid")).map((f) => (
                    <option key={f.k} value={f.k}>
                      {f.label}
                    </option>
                  ))}
                </select>
                <input value={mc.to} placeholder="变成什么，例如：左脸有一道疤" aria-label="变成" onChange={(e) => setMc({ ...mc, to: e.target.value })} />
                <input value={mc.cause} placeholder="原因，例如：火场救人被烧伤" aria-label="原因" onChange={(e) => setMc({ ...mc, cause: e.target.value })} />
                <button
                  className="btn primary"
                  type="button"
                  disabled={!mc.to.trim() || !mc.ch}
                  onClick={() => {
                    const from = snapshot(c, vols, Math.max(0, (findChapter(vols, mc.ch)?.no ?? 1) - 1))[mc.field] ?? c.f[mc.field] ?? "";
                    edit("chars", (d) => void (d[ci].changes ??= []).push({ id: uid("cc"), ch: mc.ch, field: mc.field, from, to: mc.to.trim(), cause: mc.cause.trim(), by: "author", at: Date.now(), status: "applied" }));
                    setMc(null);
                    toast("已加进人设时间轴");
                  }}
                >
                  加上
                </button>
                <button className="btn" type="button" onClick={() => setMc(null)}>
                  取消
                </button>
              </div>
            ) : (
              <button className="btn sm" type="button" disabled={!chs.length} onClick={() => setMc({ ch: chs[Math.max(0, Math.min(no, chs.length) - 1)]?.ch.id ?? "", field: GROUPS.flatMap((g) => g.fields).find((f) => f.flag !== "hid")?.k ?? "", to: "", cause: "" })}>
                ＋ 手动加一条变化
              </button>
            )}
            <div className="legend">滑块所在章的状态：{Object.entries(snap).filter(([k, v]) => v && v !== c.f[k]).map(([k, v]) => `${fieldLabel(k)}：${v}`).join("；") || "和初始卡一样"}</div>
          </div>
        </div>

        {GROUPS.map((g) => (
          <div className={"grp" + (openG[g.id] ? "" : " shut")} id={"g-" + g.id} key={g.id}>
            <header>
              <button type="button" className="fold" aria-expanded={!!openG[g.id]} onClick={() => setOpenG({ ...openG, [g.id]: !openG[g.id] })}>
                {openG[g.id] ? "▾" : "▸"} <b>{g.name}</b>
              </button>
              <span className="cnt">
                {comp.groups[g.id][0]}/{comp.groups[g.id][1]}
              </span>
              <span className="sp">
                <AsyncButton onClick={() => draft(ci, g.id, say)}>AI 补全本组</AsyncButton>
              </span>
            </header>
            {g.note && <div className="note">{g.note}</div>}
            <div className="rows">
              {[...g.fields, ...(c.custom?.[g.id] ?? []).map((x) => ({ k: x.k, label: x.label, hint: "", flag: undefined }))].map((f) => (
                <div className="dfl" key={f.k}>
                  <span className="lb">
                    {f.label}
                    {f.flag === "hid" ? <span className="tg hid">{FLAG.hid}</span> : <MutToggle c={c} k={f.k} />}
                    {c.src?.[f.k] && <span className="src">来源：{c.src[f.k]}</span>}
                  </span>
                  <textarea rows={2} className={c.ai?.[f.k] ? "aid" : ""} placeholder={f.hint} aria-label={f.label} value={c.f[f.k] || ""} onChange={(e) => setField(c.id, f.k, e.target.value)} />
                  {f.flag === "hid" && (
                    <span className="rev">
                      揭示：
                      <select
                        value={c.rev?.[f.k]?.s ?? "未揭示"}
                        aria-label="揭示状态"
                        onChange={(e) => edit("chars", (d) => { const p = d[ci]; (p.rev ??= {})[f.k] = { ...(p.rev[f.k] ?? {}), s: e.target.value as RevealState }; })}
                      >
                        <option>未揭示</option>
                        <option>部分揭示</option>
                        <option>已揭示</option>
                      </select>
                      计划在
                      <input value={c.rev?.[f.k]?.ch ?? ""} placeholder="第几章" aria-label="计划揭示章节" onChange={(e) => edit("chars", (d) => { const p = d[ci]; (p.rev ??= {})[f.k] = { s: p.rev[f.k]?.s ?? "未揭示", ch: e.target.value }; })} />
                    </span>
                  )}
                </div>
              ))}
            </div>
            <div className="addf">
              <input value={newF[g.id] ?? ""} placeholder="加一个自定义字段，例如：武器名" onChange={(e) => setNewF({ ...newF, [g.id]: e.target.value })} />
              <button
                className="btn"
                type="button"
                onClick={() => {
                  const label = (newF[g.id] || "").trim();
                  if (!label) return;
                  edit("chars", (d) => { const p = d[ci]; ((p.custom ??= {})[g.id] ??= []).push({ k: "x_" + uid(), label }); });
                  setNewF({ ...newF, [g.id]: "" });
                }}
              >
                添加字段
              </button>
            </div>
          </div>
        ))}

        <div className="grp" id="g-secrets">
          <header>
            <b>身份摘要</b>
            <span className="cnt">隐藏身份、出身、能力、关系：AI 知道，揭示前不写进正文</span>
          </header>
          <div style={{ padding: "10px 14px" }}>
            <SecretsEditor c={c} />
          </div>
        </div>

        <div className="grp">
          <header>
            <b>知情范围</b>
            <span className="cnt">这个人从哪一章起知道什么，防止角色知道不该知道的事</span>
          </header>
          <div style={{ padding: "10px 14px" }}>
            {(c.knows ?? []).map((k, i) => (
              <div className="addrow" key={i} style={{ marginTop: 4 }}>
                <input value={k.secret} aria-label="知道的事" onChange={(e) => edit("chars", (d) => void (d[ci].knows![i].secret = e.target.value))} />
                <select className="btn" value={k.ch ?? ""} aria-label="从哪一章起" onChange={(e) => edit("chars", (d) => void (d[ci].knows![i].ch = e.target.value || null))}>
                  <option value="">一开始就知道</option>
                  {chs.map((r) => (
                    <option key={r.ch.id} value={r.ch.id}>
                      第{r.no}章起
                    </option>
                  ))}
                </select>
                <button className="x" type="button" aria-label="删除" onClick={() => edit("chars", (d) => void d[ci].knows!.splice(i, 1))}>
                  ×
                </button>
              </div>
            ))}
            <div className="addrow">
              <button className="btn" type="button" onClick={() => edit("chars", (d) => void (d[ci].knows ??= []).push({ secret: "", ch: null }))}>
                加一条
              </button>
              <label className="src" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                死亡于
                <select className="btn" value={c.dead ?? ""} onChange={(e) => edit("chars", (d) => void (d[ci].dead = e.target.value || null))}>
                  <option value="">（还活着）</option>
                  {chs.map((r) => (
                    <option key={r.ch.id} value={r.ch.id}>
                      第{r.no}章
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </div>
        <CallTable />
      </div>
    </div>
    </>
  );
}

function CallTable() {
  const calls = useStore((s) => s.calls);
  const chars = useStore((s) => s.chars);
  const edit = useStore((s) => s.edit);
  const names = [...new Set(chars.map((c) => c.name).filter(Boolean))];
  // 人物删了或老数据里名字对不上：照样显示出来并提示，不显示成空的「谁」
  const gone = (n: string) => n && !names.includes(n) && <option value={n}>{n}（不在人物表里）</option>;
  return (
    <div className="grp">
      <header>
        <b>称呼表</b>
        <span className="cnt">A 叫 B 什么，一目了然。写正文时会检查</span>
      </header>
      <div style={{ padding: "10px 14px" }}>
        {calls.map((x, i) => (
          <div className="addrow" key={i} style={{ marginTop: 4 }}>
            <select className="btn" value={x.from} aria-label="谁" onChange={(e) => edit("calls", (d) => void (d[i].from = e.target.value))}>
              <option value="">谁</option>
              {gone(x.from)}
              {names.map((n) => <option key={n}>{n}</option>)}
            </select>
            <span className="src">叫</span>
            <select className="btn" value={x.to} aria-label="叫谁" onChange={(e) => edit("calls", (d) => void (d[i].to = e.target.value))}>
              <option value="">谁</option>
              {gone(x.to)}
              {names.map((n) => <option key={n}>{n}</option>)}
            </select>
            <input value={x.term} placeholder="称呼" aria-label="称呼" onChange={(e) => edit("calls", (d) => void (d[i].term = e.target.value))} />
            <button className="x" type="button" aria-label="删除" onClick={() => edit("calls", (d) => void d.splice(i, 1))}>
              ×
            </button>
          </div>
        ))}
        <div className="addrow">
          <button className="btn" type="button" onClick={() => edit("calls", (d) => void d.push({ from: "", to: "", term: "" }))}>
            加一条称呼
          </button>
        </div>
      </div>
    </div>
  );
}
