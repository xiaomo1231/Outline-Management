import { useEffect, useState } from "react";
import { AI_CHANGED, aiSettings, getLastCall, providerName, type AiSettings, type LastCall } from "../lib/ai/client";
import { useStore } from "../lib/store";

/** 当前设置里的服务商和模型，设置改了、调用了 AI 都会刷新 */
export function useAiModel(): { cfg: AiSettings | null; last: LastCall | null } {
  const [cfg, setCfg] = useState<AiSettings | null>(null);
  const [last, setLast] = useState<LastCall | null>(getLastCall());
  useEffect(() => {
    let alive = true;
    const load = () => {
      aiSettings().then(
        (c) => alive && setCfg(c),
        () => {},
      );
      setLast(getLastCall() ? { ...getLastCall()! } : null);
    };
    load();
    window.addEventListener(AI_CHANGED, load);
    return () => {
      alive = false;
      window.removeEventListener(AI_CHANGED, load);
    };
  }, []);
  return { cfg, last };
}

function tip(cfg: AiSettings, last: LastCall | null) {
  const lines = [`服务商：${providerName(cfg)}`, `日常模型（起草、梳理、聊天）：${cfg.model || "未填"}`, `写正文和深度检查：${cfg.writeModel || "未填"}`];
  if (last) lines.push(`最近一次实际调用：${last.provider} · ${last.model}${last.model !== last.asked ? `（请求的是 ${last.asked}）` : ""}，${new Date(last.at).toLocaleTimeString()}`);
  lines.push("点这里去「设置 → AI 接口」修改");
  return lines.join("\n");
}

/** 顶栏上的「当前 AI」：服务商 · 模型，点开去设置 */
export function AiModelBar() {
  const { cfg, last } = useAiModel();
  if (!cfg) return null;
  const both = cfg.writeModel && cfg.writeModel !== cfg.model;
  return (
    <button type="button" className="membar aibar" onClick={() => useStore.getState().go("settings")} title={tip(cfg, last)}>
      AI · {providerName(cfg)} · {cfg.model || "未填模型"}
      {both && ` / ${cfg.writeModel}`}
    </button>
  );
}

/** 面板里的一行小字：这次用的是哪个模型。生成过之后显示接口实际返回的模型名 */
export function ModelTag({ kind }: { kind: "main" | "write" }) {
  const { cfg, last } = useAiModel();
  if (!cfg) return null;
  const asked = kind === "write" ? cfg.writeModel : cfg.model;
  const name = providerName(cfg);
  const real = last && last.provider === name && last.asked === asked && last.model !== asked ? last.model : "";
  return (
    <p className="model-tag" title={tip(cfg, last)}>
      用 {name} · {asked || "未填模型"}
      {real && <span>（实际：{real}）</span>}
    </p>
  );
}
