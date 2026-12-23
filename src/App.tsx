import { useEffect, useRef, useState } from "react";
import { AiModelBar } from "./components/AiModel";
import { useStore, toast, type Page } from "./lib/store";
import * as repo from "./lib/repo";
import * as mem from "./lib/memory";
import { isTauri } from "./lib/db";
import * as bk from "./lib/backup";
import { purgeOld } from "./lib/trash";
import { MEM_DEFAULT, migrateMemPrefs, type EditorPrefs, type MemPrefs } from "./lib/hooks";
import { loadSavedFonts } from "./lib/fonts";
import { fmtTime, today } from "./lib/util";
import Library from "./pages/Library";
import NewWork from "./pages/NewWork";
import Write from "./pages/Write";
import Outline from "./pages/outline/Outline";
import Style from "./pages/Style";
import Memory, { runAll } from "./pages/Memory";
import * as arc from "./lib/ai/archive";
import Settings from "./pages/Settings";
import Assistant from "./components/Assistant";

const TABS: [Page, string, boolean][] = [
  ["library", "作品库", false],
  ["write", "写作", true],
  ["outline", "大纲", true],
  ["style", "风格与限制", true],
  ["memory", "记忆", true],
  ["settings", "设置", false],
];

async function prefs(): Promise<MemPrefs> {
  return { ...MEM_DEFAULT, ...(await repo.getSetting<Partial<MemPrefs>>("memory", {})) };
}

export default function App() {
  const page = useStore((s) => s.page);
  const work = useStore((s) => s.work);
  const msg = useStore((s) => s.toast);
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      setBroken(await bk.checkIntegrity());
      purgeOld().catch(() => {});
      // 核心摘要默认上限从 3000 调到 10000：老设置里的旧默认值跟着升
      const mp = migrateMemPrefs(await repo.getSetting<Partial<MemPrefs>>("memory", {}));
      if (mp) await repo.setSetting("memory", mp);
      await loadSavedFonts((await repo.getSetting<Partial<EditorPrefs>>("editor", {})).fonts ?? []);
      const s = useStore.getState();
      await s.loadWorks();
      const last = await repo.getSetting<string | null>("lastWork", null);
      if (last && useStore.getState().works.some((w) => w.id === last)) await s.openWork(last);
      setReady(true);
    })();
  }, []);

  useScheduler(work?.id ?? null);
  useAutoBackup();

  if (!ready) return <div className="boot">墨枢</div>;
  const needWork = !work && page !== "library" && page !== "new" && page !== "settings";

  return (
    <>
      <header className="top">
        <div className="brand">
          <b>墨枢</b>
          <span>{work ? work.name : "小说写作"}</span>
        </div>
        <nav className="tabs" aria-label="视图">
          {TABS.map(([p, l, w]) =>
            w && !work ? null : (
              <a
                key={p}
                href={"#" + p}
                aria-current={page === p ? "page" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  useStore.getState().go(p);
                }}
              >
                {l}
              </a>
            ),
          )}
        </nav>
        <AiModelBar />
        {work && <MemoryBar work={work.id} />}
      </header>
      {broken && (
        <div className="banner bad" role="alert">
          数据库检查发现问题（{broken}）。建议到「设置 → 备份与恢复」从最近一份备份恢复。
          <button className="btn" type="button" onClick={() => useStore.getState().go("settings")}>
            去恢复
          </button>
          <button className="x" type="button" aria-label="关闭" onClick={() => setBroken(null)}>
            ×
          </button>
        </div>
      )}
      <main>
        {(page === "library" || needWork) && <Library />}
        {page === "new" && <NewWork />}
        {work && page === "write" && <Write />}
        {work && page === "outline" && <Outline />}
        {work && page === "style" && <Style />}
        {work && page === "memory" && <Memory />}
        {page === "settings" && <Settings />}
      </main>
      {work && <Assistant key={work.id} />}
      {work && <DayReport work={work.id} />}
      {msg && (
        <div className="toast" role="status">
          {msg}
        </div>
      )}
    </>
  );
}

/** 顶栏右侧的记忆健康：有问题时变色，点开去记忆页 */
function MemoryBar({ work }: { work: string }) {
  const page = useStore((s) => s.page);
  const [h, setH] = useState<mem.Health | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const p = await prefs();
      const x = await mem.health(work, p.dailyAt);
      if (alive) setH(x);
    };
    load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [work, page]);
  if (!h) return null;
  // 只是今天还没到点整理不算出错，不用红色；真的整理出错才标红
  const bad = h.lastScript?.ok === false || h.lastModel?.ok === false;
  return (
    <button type="button" className={"membar" + (bad ? " bad" : "")} onClick={() => useStore.getState().go("memory")} title="记忆健康，点开看详情">
      <i />
      记忆 {h.counts.reduce((a, b) => a + b, 0)} 条
      {bad ? " · 整理出错了" : h.overdue ? " · 待整理" : h.lastScript ? ` · 上次整理 ${md(h.lastScript.at)}` : ""}
    </button>
  );
}

/** 写作时每 2 小时自动备份一次数据库（每日整理和关窗时另有备份） */
function useAutoBackup() {
  useEffect(() => {
    if (!isTauri) return;
    const tick = async () => {
      const last = await repo.getSetting<number>("lastBackup", 0);
      if (Date.now() - last >= bk.BACKUP_EVERY) await bk.backup();
    };
    const t = setInterval(() => void tick(), 10 * 60_000);
    return () => clearInterval(t);
  }, []);
}

/** 每天定时做每日整理；打开时发现漏跑就补；关窗口时跑一次自动整理并备份 */
function useScheduler(workId: string | null) {
  const running = useRef(false);
  useEffect(() => {
    if (!workId) return;
    const run = async (why: string) => {
      if (running.current) return;
      running.current = true;
      try {
        const r = await runAll();
        if (r) toast(`${why}：记忆已整理`);
      } finally {
        running.current = false;
      }
    };
    const check = async () => {
      const p = await prefs();
      const h = await mem.health(workId, p.dailyAt);
      if (h.overdue) run(h.owe < today() ? "补跑漏掉的整理" : "到点了");
    };
    const t0 = setTimeout(check, 8000);
    const t = setInterval(check, 60_000);
    // 上次关窗前改了还没来得及归档的章，打开后补上
    const t1 = setTimeout(() => void arc.catchUpRecent(workId).catch(() => {}), 20_000);
    return () => {
      clearTimeout(t0);
      clearTimeout(t1);
      arc.cancelPending();
      clearInterval(t);
    };
  }, [workId]);

  useEffect(() => {
    if (!isTauri) {
      const f = () => void useStore.getState().flushSaves();
      window.addEventListener("beforeunload", f);
      return () => window.removeEventListener("beforeunload", f);
    }
    let un: (() => void) | undefined;
    let closing = false;
    (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      un = await win.onCloseRequested(async (e) => {
        // 收尾期间再点「×」也要拦住：不调用 preventDefault，Tauri 会立刻销毁窗口，打断备份和整理
        e.preventDefault();
        if (closing) return;
        closing = true;
        const s = useStore.getState();
        const t0 = Date.now();
        const finish = async () => {
          // 正在整库恢复、或刚恢复完等重新加载：界面手里是恢复前的旧数据，不能再存盘、整理，等恢复跑完直接关
          // （20 秒没跑完就关窗也不怕：恢复在一个事务里，没提交的部分下次打开会被退回）
          const r = bk.restoring();
          if (r) return void (await r.catch(() => {}));
          await s.flushSaves();
          if (s.work) await mem.scriptRun(s.work, s.vols);
          // 没打开书、或整理正在跑被跳过时，scriptRun 不会备份，这里补一份
          if ((await repo.getSetting<number>("lastBackup", 0)) < t0) await bk.backup();
        };
        try {
          // 正常等收尾跑完；万一卡住，最多等 20 秒也要能关掉
          await Promise.race([finish(), new Promise((r) => setTimeout(r, 20_000))]);
        } catch {
          /* 收尾出错也照样关窗 */
        } finally {
          await win.destroy();
        }
      });
    })();
    return () => un?.();
  }, []);
}

/** 每天第一次打开时的三行自报 */
function DayReport({ work }: { work: string }) {
  const [lines, setLines] = useState<string[] | null>(null);
  useEffect(() => {
    (async () => {
      const key = "dayReport:" + work;
      if ((await repo.getSetting<string>(key, "")) === today()) return;
      await repo.setSetting(key, today());
      const s = useStore.getState();
      const p = await prefs();
      const [days, h] = await Promise.all([repo.dailyWords(work, 7), mem.health(work, p.dailyAt)]);
      const y = days.find((d) => d.day < today());
      if (!y && !h.lastScript) {
        setLines([
          `欢迎！今天的目标是 ${s.work?.goal.toLocaleString()} 字，写作页底栏会实时显示进度。`,
          "写的内容每隔几秒自动保存，不用手动点保存。",
          s.vols.flatMap((v) => v.chapters).filter((c) => c.status !== "大纲").length >= 3
            ? "已经写了好几章？到「大纲」点「整理旧稿」，把旧章归档、补大纲和人物，AI 才接得上前情。"
            : "不知道从哪开始？先去「大纲」写一句话梗概，或者直接在这里开写。",
        ]);
        return;
      }
      setLines([
        y ? `上次写作 ${y.day}，写了 ${y.words.toLocaleString()} 字。今天目标 ${s.work?.goal.toLocaleString()} 字。` : `今天目标 ${s.work?.goal.toLocaleString()} 字。`,
        `记忆：${h.counts.map((n, i) => `${mem.LAYER[i + 1]} ${n}`).join("、")}；核心摘要 ${h.residentChars ? h.residentChars + " 字" : "还没生成"}。`,
        h.lastScript ? `上次整理 ${fmtTime(h.lastScript.at)}，${h.lastScript.ok ? "正常" : "出错了，去记忆页看看"}${h.overdue ? "；有漏跑，稍后自动补上" : ""}。` : "还没整理过，今晚会第一次每日整理。",
      ]);
    })();
  }, [work]);
  useEffect(() => {
    if (!lines) return;
    const t = setTimeout(() => setLines(null), 10_000);
    return () => clearTimeout(t);
  }, [lines]);
  if (!lines) return null;
  return (
    <div className="day-report" role="status">
      <b>今天开工</b>
      {lines.map((l, i) => (
        <div key={i}>{l}</div>
      ))}
      <button type="button" className="x" aria-label="关闭" onClick={() => setLines(null)}>
        ×
      </button>
    </div>
  );
}

/** 月日，比如「12月23日」，不跟浏览器的日期格式走 */
function md(at: number) {
  const d = new Date(at);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
