import { describe, expect, it } from "vitest";
import { findEnglish, fromPreset, limitsBlock, limitsTail, scanLimits, seedLimits } from "../limits";

const en = () => fromPreset("english")!;

describe("不夹英文单词", () => {
  it("标出中文句子里夹的英文单词", () => {
    const t = "沉寂了许久的凤溟忽然在体内 lazily 地出声。";
    const r = scanLimits(t, [en()]);
    expect(r.hits.map((h) => h.word)).toEqual(["lazily"]);
    expect(t.slice(r.hits[0].from, r.hits[0].to)).toBe("lazily");
    expect(r.stats[0].over).toBe(true);
  });

  it("缩写、单个字母、人名和大纲里的英文不算", () => {
    expect(findEnglish("他是 CEO，玩家都叫他 NPC，穿着 T恤去拍 X光。")).toEqual([]);
    const r = scanLimits("Alice 推开门，走进 Arcadia 城，忽然 suddenly 停住。", [en()], {
      people: [{ name: "Alice", names: ["Alice"] }],
      known: ["Arcadia"],
    });
    expect(r.hits.map((h) => h.word)).toEqual(["suddenly"]);
  });

  it("点过「不算」的例外词不再标，大小写都认", () => {
    const l = { ...en(), except: ["emo"] };
    expect(scanLimits("她有点 Emo，又有点 okay。", [l]).hits.map((h) => h.word)).toEqual(["okay"]);
  });

  it("全角字母也认", () => {
    expect(findEnglish("他ｓｍｉｌｅ了一下").map((h) => h.word)).toEqual(["ｓｍｉｌｅ"]);
  });

  it("写进提示词和末尾提醒", () => {
    expect(limitsBlock([en()])).toContain("不夹英文单词");
    expect(limitsBlock([en()])).toContain("全文只用中文");
    expect(limitsTail([en()])).toContain("不夹英文单词");
  });

  it("每本书默认加一次，删掉后不再加回来", () => {
    const a = seedLimits([], undefined);
    expect(a.limits.map((l) => l.preset)).toEqual(["english"]);
    expect(a.seeded).toEqual(["english"]);
    const b = seedLimits([], a.seeded);
    expect(b.limits).toEqual([]);
    const own = en();
    const c = seedLimits([own], undefined);
    expect(c.limits).toEqual([own]);
  });
});
