// 身份摘要：人物卡里的编辑、全书揭示表、写作页「出场人物」里的本章状态
import { useStore, toast } from "../lib/store";
import { allChapters, findChapter, type ChRef } from "../lib/outline";
import { SECRET_KINDS, firstSeen, guessReveals, leakScan, leakText, revealNo, revealWhy, secretTitle, stateAt, allSecrets } from "../lib/secrets";
import { uid } from "../lib/util";
import { Empty } from "./ui";
import type { Character, CharSecret } from "../lib/types";

const split = (v: string) => [...new Set(v.split(/[、，,；;\s]+/).map((x) => x.trim()).filter(Boolean))];

function useSecretEdit(cid: string) {
  const edit = useStore((s) => s.edit);
  return (sid: string, fn: (s: CharSecret, c: Character) => void) =>
    edit("chars", (d) => {
      const c = d.find((x) => x.id === cid);
      const s = c?.secrets?.find((x) => x.id === sid);
      if (c && s) fn(s, c);
    });
}

/** 人物卡里的身份摘要 */
export function SecretsEditor({ c }: { c: Character }) {
  const vols = useStore((s) => s.vols);
  const chars = useStore((s) => s.chars);
  const edit = useStore((s) => s.edit);
  const set = useSecretEdit(c.id);
  const chs = allChapters(vols);
  const names = chars.map((x) => x.name.trim()).filter((n) => n && n !== c.name.trim());
  const list = c.secrets ?? [];
  const chOpts = chs.map((r) => (
    <option key={r.ch.id} value={r.ch.id}>
      第{r.no}章 {r.ch.title}
    </option>
  ));
  const seen = firstSeen(c, vols);
  return (
    <div className="secs">
      <p className="legend" style={{ marginTop: 0 }}>
        对外身份就是上面的「身份」，正文里只按它写。这里记真实身份、出身、能力、关系：AI 写正文时知道，但到揭示那一章之前不会写破。揭示章可以在这里定，也可以在场景卡里选，或者在写作页确认大纲里的「亮明身份」。
      </p>
      {list.map((s, i) => {
        const at = revealNo(s, vols);
        const st = at === Infinity ? "未安排揭示" : at === 0 ? "一开始就公开" : s.done ? `第${at}章已揭示` : `计划第${at}章揭示`;
        return (
          <div className="sec" key={s.id}>
            <div className="sec-hd">
              <select value={s.kind} aria-label="哪一类" onChange={(e) => set(s.id, (x) => void (x.kind = e.target.value))}>
                {[...new Set([...SECRET_KINDS, s.kind])].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              <span className={"tg " + (s.done ? "dyn" : "hid")}>{st}</span>
              {at !== Infinity && at > 0 && seen !== Infinity && at < seen && <span className="chip warn" title="章节挪动过？揭示章排到了这个人第一次出场之前">揭示章在首次出场（第{seen}章）之前</span>}
              <button className="x" type="button" aria-label="删除这一条" style={{ marginLeft: "auto" }} onClick={() => confirm(`删除这一条${secretTitle(s)}？`) && edit("chars", (d) => void d.find((x) => x.id === c.id)!.secrets!.splice(i, 1))}>
                ×
              </button>
            </div>
            <label className="sec-f">
              <span>真相</span>
              <textarea rows={2} value={s.truth} placeholder="例如：魔尊独子，奉命潜入青云宗" onChange={(e) => set(s.id, (x) => void (x.truth = e.target.value))} />
            </label>
            <div className="sec-2">
              <label className="sec-f">
                <span>对外称呼（用化名时）</span>
                <input value={s.cover ?? ""} placeholder="例如：林三" onChange={(e) => set(s.id, (x) => void (x.cover = e.target.value))} />
              </label>
              <label className="sec-f">
                <span>泄露关键词</span>
                <input value={s.words ?? ""} placeholder="顿号分隔，例如：魔尊、少主" title="揭示之前正文里出现这些词会标红。真相本身不太长时也会自动查" onChange={(e) => set(s.id, (x) => void (x.words = e.target.value))} />
              </label>
            </div>
            <label className="sec-f">
              <span>可以埋的暗示</span>
              <textarea rows={2} value={s.hint ?? ""} placeholder="不写就不加任何暗示。例如：偶尔流露出不合杂役身份的见识；第3章已经埋过他认得魔教暗号" onChange={(e) => set(s.id, (x) => void (x.hint = e.target.value))} />
            </label>
            <div className="sec-2">
              <label className="sec-f">
                <span>计划揭示章</span>
                <select value={s.plan ?? ""} onChange={(e) => set(s.id, (x) => void (x.plan = e.target.value || null))}>
                  <option value="">（还没定）</option>
                  {chOpts}
                </select>
              </label>
              <label className="sec-f">
                <span>实际揭示章</span>
                <select value={s.done ?? ""} title="归档时 AI 核对正文后自动填，也可以手动改" onChange={(e) => set(s.id, (x) => void (x.done = e.target.value || null))}>
                  <option value="">（还没揭示）</option>
                  <option value="start">一开始就公开</option>
                  {chOpts}
                </select>
              </label>
            </div>
            <label className="sec-f">
              <span>揭示给谁（读者总会知道）</span>
              <input value={(s.to ?? []).join("、")} placeholder={names.slice(0, 3).join("、") || "人物名，顿号分隔"} onChange={(e) => set(s.id, (x) => void (x.to = split(e.target.value)))} />
            </label>
            <div className="sec-f">
              <span>揭示之前就知情的人</span>
              {(s.known ?? []).map((k, j) => (
                <div className="addrow" key={j} style={{ marginTop: 2 }}>
                  <select className="btn" value={k.name} aria-label="谁" onChange={(e) => set(s.id, (x) => void (x.known![j].name = e.target.value))}>
                    <option value="">谁</option>
                    {k.name && !names.includes(k.name) && <option value={k.name}>{k.name}（不在人物表里）</option>}
                    {names.map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                  <select className="btn" value={k.ch ?? ""} aria-label="从哪一章起" onChange={(e) => set(s.id, (x) => void (x.known![j].ch = e.target.value || null))}>
                    <option value="">一开始就知道</option>
                    {chs.map((r) => (
                      <option key={r.ch.id} value={r.ch.id}>
                        第{r.no}章起
                      </option>
                    ))}
                  </select>
                  <button className="x" type="button" aria-label="删除" onClick={() => set(s.id, (x) => void x.known!.splice(j, 1))}>
                    ×
                  </button>
                </div>
              ))}
              <div>
                <button className="btn sm" type="button" onClick={() => set(s.id, (x) => void (x.known ??= []).push({ name: "", ch: null }))}>
                  ＋ 加知情人
                </button>
              </div>
            </div>
            <label className="sec-chk" title="默认 AI 知道真相，写出来的言行才合得上；勾上后 AI 完全不知道，只做泄露检查">
              <input type="checkbox" checked={s.ai === "hide"} onChange={(e) => set(s.id, (x) => (e.target.checked ? (x.ai = "hide") : delete x.ai))} />
              连 AI 也不告诉
            </label>
            {(s.leak ?? []).map((l) => {
              const n = findChapter(vols, l.ch)?.no;
              return (
                <p className="lint bad" key={l.ch} style={{ margin: "4px 0 0" }}>
                  归档时发现第{n ?? "?"}章可能提前写破了：「{l.quote}」
                  <button className="btn sm" type="button" style={{ marginLeft: 6 }} onClick={() => set(s.id, (x) => void (x.leak = x.leak?.filter((y) => y.ch !== l.ch)))}>
                    知道了
                  </button>
                </p>
              );
            })}
          </div>
        );
      })}
      <button className="btn" type="button" onClick={() => edit("chars", (d) => void (d.find((x) => x.id === c.id)!.secrets ??= []).push({ id: uid("sec"), kind: "身份", truth: "" }))}>
        ＋ 加一条隐藏设定
      </button>
    </div>
  );
}

/** 全书揭示表 */
export function RevealTable({ open }: { open?: (cid: string) => void }) {
  const vols = useStore((s) => s.vols);
  const chars = useStore((s) => s.chars);
  const rows = allSecrets(chars).filter((x) => x.s.truth.trim());
  if (!rows.length) return <Empty>还没有隐藏设定。在详细版人物卡的「身份摘要」里加。</Empty>;
  const no = (id?: string | null) => (id ? findChapter(vols, id)?.no : undefined);
  rows.sort((a, b) => revealNo(a.s, vols) - revealNo(b.s, vols));
  return (
    <table className="ev">
      <thead>
        <tr>
          <th>人物</th>
          <th>隐藏设定</th>
          <th>知情人</th>
          <th>计划</th>
          <th>实际</th>
          <th>状态</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ c, s }) => {
          const at = revealNo(s, vols);
          const seen = firstSeen(c, vols);
          const p = no(s.plan);
          const d = s.done === "start" ? 0 : no(s.done);
          return (
            <tr key={s.id}>
              <td>
                {open ? (
                  <button className="btn sm" type="button" onClick={() => open(c.id)}>
                    {c.name || "（未命名）"}
                  </button>
                ) : (
                  c.name
                )}
                {s.cover && <div className="src">化名：{s.cover}</div>}
              </td>
              <td>
                <b>{secretTitle(s)}</b>：{s.truth}
                {s.ai === "hide" && <div className="src">AI 不知道</div>}
              </td>
              <td>{(s.known ?? []).map((k) => k.name).filter(Boolean).join("、") || "—"}</td>
              <td className="num">{p ? `第${p}章` : "—"}</td>
              <td className="num">{d === 0 ? "一开始" : d ? `第${d}章` : "—"}</td>
              <td>
                {at === Infinity ? "未安排" : s.done ? "已揭示" : at < Infinity ? `第${at}章揭示` : ""}
                {at > 0 && at < Infinity && seen !== Infinity && at < seen && <div className="chip warn">在首次出场（第{seen}章）之前</div>}
                {(s.leak?.length ?? 0) > 0 && <div className="chip warn">可能写破 {s.leak!.length} 处</div>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** 写作页「出场人物」里：这个人的隐藏设定在本章是保密、揭示还是已公开，可以临时切换 */
export function ChapterSecrets({ c, r, plain }: { c: Character; r: ChRef; plain: string }) {
  const vols = useStore((s) => s.vols);
  const edit = useStore((s) => s.edit);
  const list = (c.secrets ?? []).filter((s) => s.truth.trim());
  if (!list.length) return null;
  const guesses = guessReveals([c], vols, r);
  const leaks = leakScan(plain, [c], vols, r.no);
  const setX = (sid: string, v: 0 | 1 | null) =>
    edit("vols", (d) => {
      const at = findChapter(d, r.ch.id);
      if (!at) return;
      const ch = d[at.v].chapters[at.c];
      const m = { ...(ch.rvx ?? {}) };
      if (v == null) delete m[sid];
      else m[sid] = v;
      if (Object.keys(m).length) ch.rvx = m;
      else delete ch.rvx;
    });
  return (
    <div className="sec-now">
      {list.map((s) => {
        const st = stateAt(s, vols, r.no);
        const g = guesses.find((x) => x.secret.id === s.id);
        const x = r.ch.rvx?.[s.id];
        const n = leaks.filter((h) => h.secret.id === s.id).length;
        return (
          <div key={s.id} className={"sec-st " + st} title={`${secretTitle(s)}：${s.truth}`}>
            {st === "open" ? (
              <span>🔓 {secretTitle(s)}已公开</span>
            ) : st === "reveal" ? (
              <>
                <span>🔓 本章揭示{secretTitle(s)}</span>
                <small>依据：{revealWhy(s, r) || "计划"}</small>
                <button className="btn sm" type="button" onClick={() => setX(s.id, x === 1 ? null : 0)} title="这一章不揭示，仍然保密">
                  {x === 1 ? "取消确认" : "本章不揭示"}
                </button>
              </>
            ) : (
              <>
                <span>🔒 本章保密：{secretTitle(s)}</span>
                {g && <small>大纲里像是要揭示：「{g.quote}」</small>}
                {x === 0 ? (
                  <button className="btn sm" type="button" onClick={() => setX(s.id, null)}>
                    撤销「不揭示」
                  </button>
                ) : (
                  <button className={"btn sm" + (g ? " primary" : "")} type="button" onClick={() => (setX(s.id, 1), toast(`第${r.no}章写正文时会按大纲揭示「${c.name}」的${secretTitle(s).slice(2)}`))}>
                    {g ? "确认本章揭示" : "改成本章揭示"}
                  </button>
                )}
                {g && x !== 0 && (
                  <button className="btn sm" type="button" onClick={() => setX(s.id, 0)}>
                    不是
                  </button>
                )}
              </>
            )}
            {n > 0 && <small className="bad">正文里有 {n} 处泄露词，「一致性检查」会列出来</small>}
          </div>
        );
      })}
    </div>
  );
}

/** AI 写好的一段：揭示之前出现了泄露词就提醒 */
export function LeakWarn({ text, done }: { text: string; done: boolean }) {
  const vols = useStore((s) => s.vols);
  const chars = useStore((s) => s.chars);
  const chapterId = useStore((s) => s.chapterId);
  if (!done || !text) return null;
  const r = findChapter(vols, chapterId) ?? allChapters(vols)[0];
  if (!r) return null;
  const hits = leakScan(text, chars, vols, r.no);
  if (!hits.length) return null;
  const seen = new Set<string>();
  const uniq = hits.filter((h) => !seen.has(h.secret.id + h.word) && seen.add(h.secret.id + h.word));
  return (
    <div className="lim-check">
      <b>可能写破了隐藏设定</b>，用之前看一下：
      <ul>
        {uniq.map((h) => (
          <li key={h.secret.id + h.word}>{leakText(h)}</li>
        ))}
      </ul>
      <p className="legend">如果本章就是要揭示，到右边「出场人物」里点「改成本章揭示」。</p>
    </div>
  );
}
