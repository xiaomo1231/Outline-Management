import { describe, expect, it } from "vitest";
import { charsCsv, eventsCsv, outlineCsv, outlineMd, toCsv } from "../planExport";

const vols: any[] = [
  { id: "v", title: "第一卷 雨夜", outline: "林舟收到船票", chapters: [
    { id: "c1", title: "雨夜来客", status: "大纲", ol: "苏晚上门", scenes: [{ id: "s", t: "码头夜会", goal: "弄清船票", conf: "苏晚隐瞒, 试探", who: ["林舟", "苏晚"], plant: "船票", pay: "", day: 1 }] },
    { id: "c2", title: "", status: "大纲", scenes: [] },
  ] },
];

describe("导出大纲、时间线、人物表", () => {
  it("Markdown 按卷、章、场景分层", () => {
    const md = outlineMd({ name: "雾港旧事" }, vols);
    expect(md).toContain("# 雾港旧事");
    expect(md).toContain("## 第一卷 雨夜");
    expect(md).toContain("### 第1章 雨夜来客");
    expect(md).toContain("1. **码头夜会**");
    expect(md).toContain("### 第2章 （未命名）");
  });
  it("CSV 带 BOM，有逗号的格加引号，没场景的章也有一行", () => {
    const csv = outlineCsv(vols);
    expect(csv.startsWith("\ufeff卷,章号")).toBe(true);
    expect(csv).toContain('"苏晚隐瞒, 试探"');
    expect(csv.trim().split("\r\n")).toHaveLength(3);
    expect(toCsv([['a"b']])).toBe('\ufeff"a""b"\r\n');
  });
  it("时间线和人物表", () => {
    expect(eventsCsv(vols, [{ id: "e", day: 2, t: "报警", who: "林舟", ty: "main", ch: "c1" } as any])).toContain("2,,报警,主线,林舟,,第1章");
    expect(charsCsv([{ id: "p", name: "林舟", role: "主角", f: { tag: "冷静" } } as any])).toContain("林舟,主角,冷静");
  });
});
