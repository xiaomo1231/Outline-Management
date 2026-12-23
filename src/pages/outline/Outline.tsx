import { useEffect, useState, type ReactNode } from "react";
import { useStore, toast } from "../../lib/store";
import { buildSync, RUN_ORDER, SEC, type SyncItem, type SyncSec } from "../../lib/outline";
import { Empty } from "../../components/ui";
import { CharActions, DetailChars, RevealChars, SimpleChars, type CharMode } from "./Chars";
import { Tree, TreeActions, type Sel } from "./Tree";
import { EventActions, Events } from "./Events";
import { Plan, PlanActions } from "./Plan";
import { names } from "./ctx";
import { Guide } from "../../components/Guide";
import { RouteCard } from "../../components/RouteCard";
import { OldDrafts } from "./OldDrafts";
import { PlanExport } from "../DataPanels";

export type Say = (node: ReactNode) => void;
type Tab = "chars" | "tree" | "events" | "plan";

const HINT: Record<Tab, string> = {
  chars: "每个人物卡都可以点「AI 起草空白项」，或点「从正文整理人物」从已写章节里提取。AI 写的内容是浅黄底，你改过之后变回普通底色。字段名旁边的「锁定 / 随剧情变化」可以点击切换：外貌默认锁定，正文写出矛盾会报错；如果剧情里要毁容、换装，把它改成随剧情变化。「详细版」有 11 组完整档案、身份摘要、人设时间轴、知情范围和称呼表。隐藏身份写在「身份摘要」里：AI 知道，到揭示章之前不写进正文；「揭示表」看全书的揭示安排。",
  tree: "拖动 ⋮⋮ 调整章节和场景顺序，点章或场景在右边编辑。「详细版」放开视角、故事时间、地点、转折、结果、情绪、信息揭示等全部字段。「同步」可以把大纲导入时间线和篇幅规划，也能反过来导入。",
  events: "事件按故事内的时间排。伏笔的埋和收也是事件。点任一事件打开事件卡，「详细版」可以写起因、经过、结果、影响、信息揭示和前后因果。「同步」会把还没进大纲的事件变成场景，也会把大纲里的场景加进时间线。",
  plan: "给每个事件段定总章数和阶段，段与段之间留几章过渡。拖动标尺上的竖线，或直接改数字。「同步到大纲」会给章节标上所属阶段、补建空章；大纲里改了章的归属，也能回写到这里。",
};

const GUIDES: Record<Tab, { title: string; steps: ReactNode[]; tip?: ReactNode }> = {
  chars: {
    title: "人物怎么用",
    steps: [
      "点右上角「添加人物」，先填名字、身份和几项最重要的设定，其余空着也没关系。",
      "空着的项可以点「AI 起草空白项」；已经写了几章的，点「从正文整理人物」让 AI 从正文里提取。",
      "字段旁的「锁定 / 随剧情变化」可以点：锁定的设定写出矛盾会提醒你；随剧情变化的（比如毁容、换装）会在每日小结时自动记进人设时间轴。",
    ],
    tip: "写正文时，AI 只会看到本章出场的人物，并按这一章时的状态来写。",
  },
  tree: {
    title: "大纲怎么写",
    steps: [
      "先点卷名旁的「卷大纲」，用几句话写这一卷（或接下来几章）的完整走向。",
      "写好后点「AI 拆成逐章大纲」，先看预览、勾选要用的章，再写进大纲，场景自动加进时间线。也可以在同一页里自己逐章写，或点「一次加多章」一行一章地贴进来。",
      "点左边任一章，在右边改「本章大纲」、加场景；拖动 ⋮⋮ 调整顺序。",
      "写正文时 AI 会照着卷大纲、本章大纲和场景来写，所以大纲写得越清楚，AI 越不跑偏。",
    ],
    tip: "只有一个想法时，也可以在上面「一句话拆成场景」里写一句，AI 拆成几个场景放进选中的章。",
  },
  events: {
    title: "时间线怎么用",
    steps: [
      "时间线按故事里的时间（第几天、几点）排列所有事件，用来检查先后顺序和伏笔。",
      "大纲里 AI 拆出来的场景会自动出现在这里；自己写的场景，在场景卡里点「加入时间线」，或用上面的「同步」一次性导入。还没拆场景的章，同步时会按整章记一条。没填故事时间的，按章节顺序推断天数，推断的默认不勾，确认后再勾。",
      "已经关联的场景和事件会自动保持一致：改了场景的时间、地点、结果，这里跟着变，反过来也一样。",
      "伏笔的「埋」和「收」也是事件，方便看哪些还没收。",
    ],
  },
  plan: {
    title: "篇幅规划怎么用",
    steps: [
      "把全书分成几个事件段，每段定总章数和几个阶段（铺垫、推进、高潮、收尾）。",
      "拖动标尺上的竖线或直接改数字调整长短。",
      "点「同步」把规划写回大纲：章节会标上属于哪个阶段，写正文时 AI 会知道这一章在节奏上的位置。",
    ],
    tip: "不想规划这么细可以跳过，大纲和正文照样能用。",
  },
};

export default function Outline() {
  const [tab, setTab] = useState<Tab>("tree");
  const [cmode, setCmode] = useState<CharMode>("simple");
  const [omode, setOmode] = useState<"simple" | "detail">("simple");
  const [emode, setEmode] = useState<"simple" | "detail">("simple");
  const vols = useStore((s) => s.vols);
  // 默认选中写作页正在写的那一章
  const [sel, setSel] = useState<Sel>(() => {
    const cur = useStore.getState().chapterId;
    const has = cur && vols.some((v) => v.chapters.some((c) => c.id === cur));
    return { ch: has ? cur : vols[0]?.chapters[0]?.id ?? null, s: -1 };
  });
  // 大纲页选中的章就是「当前章」：助手、写作页都跟着它
  useEffect(() => {
    if (sel.ch && useStore.getState().chapterId !== sel.ch) useStore.setState({ chapterId: sel.ch });
  }, [sel.ch]);
  const [esel, setEsel] = useState<string | null>(null);
  const [old, setOld] = useState(false);
  const [ai, setAi] = useState<{ tab: Tab; node: ReactNode } | null>(null);
  const say: Say = (node) => setAi({ tab, node });
  const shown = ai && ai.tab === tab ? ai.node : <Empty>{HINT[tab]}</Empty>;
  const openSync = (focus: Tab) => setAi({ tab, node: <SyncPanel focus={focus} done={(n) => setAi({ tab, node: n })} /> });

  return (
    <section id="outline" className="view">
      <div className="ol-head">
        <div className="seg" role="group" aria-label="大纲页分区">
          {(
            [
              ["tree", "大纲"],
              ["chars", "人物"],
              ["events", "时间线"],
              ["plan", "篇幅规划"],
            ] as [Tab, string][]
          ).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}>
              {l}
            </button>
          ))}
        </div>
        {tab === "chars" && <CharActions mode={cmode} setMode={setCmode} say={say} />}
        {tab === "tree" && <TreeActions mode={omode} setMode={setOmode} say={say} onSync={() => openSync("tree")} sel={sel} setSel={setSel} />}
        {tab === "events" && <EventActions mode={emode} setMode={setEmode} say={say} onSync={() => openSync("events")} />}
        {tab === "plan" && <PlanActions say={say} onSync={() => openSync("plan")} />}
        <button className="btn" type="button" title="把大纲、时间线、人物表导出成 Markdown 或 CSV 表格" onClick={() => say(<><p style={{ margin: "0 0 6px" }}>导出成文件，CSV 可以用 Excel 或 WPS 打开：</p><PlanExport /></>)}>
          导出
        </button>
        {(tab === "tree" || tab === "events") && !old && (
          <button className="btn" type="button" title="把已写的旧章一起归档、补本章大纲、整理人物、提取时间线事件" onClick={() => setOld(true)}>
            整理旧稿
          </button>
        )}
      </div>
      <OldDrafts key={old ? "open" : "auto"} force={old} onClose={() => setOld(false)} />
      <RouteCard
        go={{
          intro: () => {
            setTab("tree");
            setTimeout(() => (document.querySelector('[aria-label="全书梗概"]') as HTMLElement | null)?.focus(), 50);
          },
          vol: () => {
            setTab("tree");
            setSel({ ch: null, s: -1, vol: vols[0]?.id ?? null });
          },
          chs: () => {
            setTab("tree");
            setSel({ ch: null, s: -1, vol: vols[0]?.id ?? null });
            toast("在卷大纲下面点「AI 拆成逐章大纲」，或者自己逐章写");
          },
          scenes: () => {
            setTab("tree");
            setSel({ ch: vols[0]?.chapters[0]?.id ?? null, s: -1 });
            setTimeout(() => (document.querySelector(".split input") as HTMLElement | null)?.focus(), 50);
            toast("在「一句话拆成场景」里写一句这章发生什么");
          },
          sync: () => {
            setTab("events");
            openSync("events");
          },
          write: () => useStore.getState().go("write"),
        }}
      />
      <Guide id={"outline-" + tab} {...GUIDES[tab]} />
      <div className="grid-ol">
        <div>
          {tab === "chars" && (cmode === "simple" ? <SimpleChars say={say} /> : cmode === "reveal" ? <RevealChars /> : <DetailChars say={say} />)}
          {tab === "tree" && (
            <Tree
              mode={omode}
              say={say}
              sel={sel}
              setSel={setSel}
              goEvent={(id) => {
                setEsel(id);
                setTab("events");
              }}
            />
          )}
          {tab === "events" && (
            <Events
              mode={emode}
              sel={esel}
              setSel={setEsel}
              goScene={(ch, s) => {
                setSel({ ch, s });
                setTab("tree");
              }}
            />
          )}
          {tab === "plan" && <Plan say={say} />}
        </div>
        <aside className="panel ai-box">
          <h3>
            <span>AI 助手</span>
          </h3>
          <div>{shown}</div>
        </aside>
      </div>
    </section>
  );
}

function SyncPanel({ focus, done }: { focus: Tab; done: (n: ReactNode) => void }) {
  const vols = useStore((s) => s.vols);
  const events = useStore((s) => s.events);
  const plan = useStore((s) => s.plan);
  const [{ items, notes }] = useState(() => buildSync({ vols, events, plan }));
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(items.map((i) => [i.key, i.on])));
  const order: SyncSec[] = focus === "events" ? ["A", "B", "C", "D"] : focus === "plan" ? ["C", "D", "A", "B"] : ["B", "A", "D", "C"];

  function run() {
    const big = items.find((i) => i.key === "C3");
    if (big && on.C3 && !confirm(`你勾了「${big.lab}」。\n这会在大纲最后一卷一次性加很多空章（只有章号和阶段，没有内容），目录会变得很长。\n确定要建吗？不想要的话，取消后把这一项的勾去掉。`)) return;
    const picked: SyncItem[] = [];
    for (const k of RUN_ORDER) for (const it of items) if (it.sec === k && on[it.key]) picked.push(it);
    const nm = names();
    useStore.getState().aiEdit(`同步 ${picked.length} 项`, ["vols", "events", "plan"], (d) => {
      for (const it of picked) it.run(d as any, nm);
    });
    toast(picked.length ? `已同步 ${picked.length} 项` : "没有执行任何改动");
    done(
      picked.length ? (
        <>
          <p style={{ margin: "0 0 6px" }}>已执行 {picked.length} 项：</p>
          <ul style={{ margin: "0 0 6px", paddingLeft: 18 }}>
            {picked.map((p) => (
              <li key={p.key}>
                {SEC[p.sec][0]}：{p.lab}
              </li>
            ))}
          </ul>
          <p className="empty" style={{ margin: 0 }}>新建的场景和事件标了来源，只搬了标题、时间、人物这些已有信息，没有替你写情节。整组撤销在「记忆」页的变更记录里。</p>
        </>
      ) : (
        <Empty>没有勾选任何改动。</Empty>
      ),
    );
  }

  return (
    <div>
      <p style={{ margin: "0 0 4px" }}>
        <b>同步预览</b>
      </p>
      <p className="empty" style={{ margin: "0 0 8px" }}>
        只执行勾选的项。已经关联的场景和事件，故事时间、地点、结果、信息揭示会自动保持一致，不用再同步。
      </p>
      {order.map((k) => {
        const its = items.filter((i) => i.sec === k);
        const ns = notes.filter((n) => n.sec === k);
        return (
          <div className="sy" key={k}>
            <div className="sy-t">
              {SEC[k][0]}
              <small>{SEC[k][1]}</small>
            </div>
            {its.map((p) => (
              <label className={"sy-i" + (p.key === "C3" ? " sy-warn" : "")} key={p.key}>
                <input type="checkbox" checked={!!on[p.key]} onChange={(e) => setOn({ ...on, [p.key]: e.target.checked })} />
                <span>
                  {p.lab}
                  {p.why && <small>{p.why}</small>}
                  {p.key === "C3" && <small className="warn-t">⚠ 会一次性新建很多空章，一般用不到；只有想先把整本的章号排出来时才勾。</small>}
                </span>
              </label>
            ))}
            {ns.map((n, i) => (
              <div className="sy-n" key={i}>
                {n.t}
              </div>
            ))}
            {!its.length && !ns.length && (
              <div className="sy-n">{k === "D" ? "大纲里各阶段的章数和规划一致。在大纲「详细版」里改某一章的所属阶段，这里会列出要改的章数。" : k === "C" && !plan.length ? "还没有篇幅规划。" : "两边一致，没有要改的。"}</div>
            )}
          </div>
        );
      })}
      <button className="btn primary" type="button" id="sy-go" disabled={!items.some((i) => on[i.key])} title={items.some((i) => on[i.key]) ? "" : "先勾选要执行的项"} onClick={run}>
        执行勾选的改动
      </button>
    </div>
  );
}
