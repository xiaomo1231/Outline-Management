import { describe, expect, it } from "vitest";
import { dropTrailingAsk, outlineTargets, plainMd, splitOptions, tidyAnswer } from "../assistSave";

describe("助手回答存进大纲前的整理", () => {
  it("去掉 Markdown 符号和结尾问句", () => {
    expect(plainMd("## 标题\n**林舟**去了码头，*悄悄地*。")).toBe("标题\n林舟去了码头，悄悄地。");
    expect(dropTrailingAsk("方向一：码头\n方向二：旧宅\n\n你更想先推哪一个？")).toBe("方向一：码头\n方向二：旧宅");
    expect(tidyAnswer("**好**\n需要我再展开吗")).toBe("好");
  });

  it("认出编号方案，最后一条去掉问句", () => {
    const o = splitOptions("可以这样：\n1. 码头夜会：林舟独自赴约\n2. 旧宅搜查：苏晚带路\n3. 茶楼对峙：老陈摊牌\n你更想先推哪一个？");
    expect(o.map((x) => x.t)).toEqual(["码头夜会", "旧宅搜查", "茶楼对峙"]);
    expect(o[2].body).toBe("老陈摊牌");
    expect(splitOptions("方向一：码头\n方向二：旧宅").length).toBe(2);
    expect(splitOptions("只有一段话")).toEqual([]);
  });

  it("多章大纲：和已有章同名的标成重复，列出本章大纲空着的章", () => {
    const chs = [
      { id: "a", title: "雨天的绣球", ol: "已有" },
      { id: "b", title: "", ol: "" },
    ];
    const t = outlineTargets(chs as any, [{ t: "雨天的绣球" }, { t: "新的一章" }]);
    expect(t[0].dup).toBe("a");
    expect(t[1].dup).toBeNull();
    expect(t[1].empties).toEqual(["b"]);
  });
});

import { countNameText, replaceNameText } from "../chars";
describe("改名联动大纲文字", () => {
  it("数出并替换章名、大纲、场景、事件里的旧名", () => {
    const d: any = {
      vols: [{ title: "卷", outline: "林霁查案", chapters: [{ title: "林霁报警", ol: "林霁和周砚", scenes: [{ t: "x", goal: "林霁要找到证据", who: [] }] }] }],
      events: [{ t: "林霁报警", note: "" }],
    };
    expect(countNameText(d, "林霁")).toBe(5);
    expect(replaceNameText(d, "林霁", "林霏")).toBe(5);
    expect(d.vols[0].chapters[0].ol).toBe("林霏和周砚");
    expect(countNameText(d, "林霁")).toBe(0);
  });
});

import { buildSync, newChapter } from "../outline";
describe("同步去重", () => {
  it("同章同天、人物有交集的场景和事件：默认关联，不新建", () => {
    const c = newChapter("第一章");
    c.scenes.push({ id: "s1", t: "报警", goal: "", conf: "", who: ["林霁"], plant: "", pay: "", day: 1 });
    const events: any[] = [{ id: "e1", day: 1, ch: c.id, t: "林霁报警，周砚接案", who: "林霁、周砚", ty: "main" }];
    const { items } = buildSync({ vols: [{ id: "v", title: "一", chapters: [c] }], events, plan: [] });
    expect(items.find((i) => i.key === "BLs1")?.on).toBe(true);
    expect(items.find((i) => i.key === "Bs1")?.on).toBe(false);
    const d: any = { vols: [{ id: "v", title: "一", chapters: [structuredClone(c)] }], events: structuredClone(events), plan: [] };
    for (const it of items) if (it.on) it.run(d, []);
    expect(d.events).toHaveLength(1);
    expect(d.vols[0].chapters[0].scenes[0].ev).toBe("e1");
  });
});
