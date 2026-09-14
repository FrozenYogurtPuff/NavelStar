import { describe, expect, it } from "vitest";
import { diffChars, type DiffPart } from "../../diff";
import {
  diffLayout,
  diffShape,
  STACK_CHANGED_RATIO,
  STACK_HUNKS_ALWAYS,
  STACK_MAX_AVG_GAP,
  STACK_MIN_HUNKS,
} from "./diffLayout";
import { changeItem } from "./fixture";

/*
 * 改动卡的「逐字 / 上下对照」判据（BRIEF「D · 改动卡太碎就改成上下对照」）。
 *
 * 三条判据各有一条「只有它成立」的用例：另外两条用 `diffShape` 的数明确算成不成立。这样把哪一个阈值
 * 改错，红的就是那一条——而不是被另一条判据顺手接住、照样绿。
 */

const same = (text: string): DiffPart => ({ text, kind: "same" });
const removed = (text: string): DiffPart => ({ text, kind: "removed" });
const added = (text: string): DiffPart => ({ text, kind: "added" });

function average(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

describe("改动卡：逐字还是上下对照", () => {
  it("作者给的反例 → 上下对照", () => {
    const parts = diffChars("北衙与南衙心照谁都不宣的界限", "两衙之间谁都不提的那条线");
    const shape = diffShape(parts);
    // BRIEF 里算过：4 处改动，夹缝「衙」「谁都不」「的」。
    expect(shape.hunks).toBe(4);
    expect(shape.gaps).toEqual([1, 3, 1]);
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("只换一个词 → 逐字", () => {
    expect(diffLayout(diffChars("伍长应声下去。", "伍长应声退下。"))).toBe("inline");
  });

  it("两处改动隔得很远 → 逐字", () => {
    const before = "沈砚说：今夜的雨一直没有停，廊下的灯也没有人去点，巡夜司里安静得只剩下铜铃。";
    const after = before.replace("沈砚", "伍长").replace("铜铃", "风铃");
    const parts = diffChars(before, after);
    expect(diffShape(parts).hunks).toBe(2);
    expect(diffLayout(parts)).toBe("inline");
  });

  it("改掉一半以上 → 上下对照（只有判据二成立）", () => {
    const parts = [removed("今天天气"), added("明日"), same("很好的"), removed("日子"), added("恐有大雨将至")];
    const shape = diffShape(parts);
    expect(shape.hunks).toBeLessThan(STACK_MIN_HUNKS); // 判据一不成立
    expect(shape.hunks).toBeLessThan(STACK_HUNKS_ALWAYS); // 判据三不成立
    expect(shape.changed).toBeGreaterThan(shape.total * STACK_CHANGED_RATIO);
    expect(diffLayout(parts)).toBe("stacked");
  });

  /**
   * 纯追加、纯删除一律逐字（CONTROL 2026-09-14 定、同日修正）：只有一种颜色，「原文 + 一块绿」一眼就看得
   * 懂。这两条特意挑了新增 / 删掉的字**超过一半**的：不先把纯追加 / 纯删除放过去，判据二就会把它们翻成对照。
   */
  it("纯追加一大段 → 逐字", () => {
    const parts = diffChars("火班先到", "火班先到，水车轧过青石，一路响到巷口");
    const shape = diffShape(parts);
    expect(shape.removed).toBe(0);
    expect(shape.changed).toBeGreaterThan(shape.total * STACK_CHANGED_RATIO);
    expect(diffLayout(parts)).toBe("inline");
  });

  it("纯删除一大段 → 逐字", () => {
    // 删掉的字要**超过总字数的一半**（这里 14 / 22），不然判据二本来就不成立，这一条问不到「纯删除放过去」。
    const parts = diffChars("火班先到，水车轧过青石，一路响到巷口", "火班先到");
    const shape = diffShape(parts);
    expect(shape.added).toBe(0);
    expect(shape.changed).toBeGreaterThan(shape.total * STACK_CHANGED_RATIO);
    expect(diffLayout(parts)).toBe("inline");
  });

  it("几处零散的纯插入挤在一起 → 还是逐字（「一律」连判据一也不看）", () => {
    // 形状跟下面「只有判据一成立」那条一样，只是没有删：逐字显示就是改后的句子加三小块绿，照着读就是一句话。
    const parts = [
      same("开头很长的一段保留"),
      added("甲"),
      same("两字"),
      added("丙"),
      same("三个"),
      added("戊"),
      same("结尾也很长的一段"),
    ];
    const shape = diffShape(parts);
    expect(shape.hunks).toBeGreaterThanOrEqual(STACK_MIN_HUNKS);
    expect(average(shape.gaps)).toBeLessThan(STACK_MAX_AVG_GAP); // 判据一的形状成立
    expect(shape.removed).toBe(0);
    expect(diffLayout(parts)).toBe("inline");
  });

  it("整句换掉 → 上下对照（只有一处改动，但既删又增）", () => {
    // 两句一个字都对不上，`diffChars` 给的是一整块删紧接一整块增：只有一处改动。被推翻的第一版拿「改动处
    // ≥ 2」挡纯追加，把这一句也挡在了逐字（CONTROL 2026-09-14 修正）。
    const parts = diffChars("北衙今晚无人值守", "巡夜司灯火通明");
    const shape = diffShape(parts);
    expect(shape.hunks).toBe(1);
    expect(shape.removed).toBeGreaterThan(0);
    expect(shape.added).toBeGreaterThan(0);
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("三处挤在一起、改得不多 → 上下对照（只有判据一成立）", () => {
    const parts = [
      same("开头很长的一段保留"),
      removed("甲"),
      added("乙"),
      same("两字"),
      removed("丙"),
      added("丁"),
      same("三个"),
      removed("戊"),
      added("己"),
      same("结尾也很长的一段"),
    ];
    const shape = diffShape(parts);
    expect(shape.hunks).toBe(3);
    expect(average(shape.gaps)).toBeLessThan(STACK_MAX_AVG_GAP);
    expect(shape.changed).toBeLessThanOrEqual(shape.total * STACK_CHANGED_RATIO); // 判据二不成立
    expect(shape.hunks).toBeLessThan(STACK_HUNKS_ALWAYS); // 判据三不成立
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("六处改动、夹缝都够宽 → 上下对照（只有判据三成立）", () => {
    const parts: DiffPart[] = [same("开头")];
    for (let index = 0; index < 6; index += 1) {
      if (index > 0) parts.push(same("中间四字"));
      parts.push(removed("甲"), added("乙"));
    }
    parts.push(same("结尾"));
    const shape = diffShape(parts);
    expect(shape.hunks).toBe(6);
    expect(average(shape.gaps)).toBeGreaterThanOrEqual(STACK_MAX_AVG_GAP); // 判据一不成立
    expect(shape.changed).toBeLessThanOrEqual(shape.total * STACK_CHANGED_RATIO); // 判据二不成立
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("三处改动但夹缝都宽、改得也少 → 逐字", () => {
    const parts = [
      same("开头"),
      removed("甲"),
      added("乙"),
      same("这里隔着很多个字"),
      removed("丙"),
      added("丁"),
      same("这里也隔着很多字"),
      removed("戊"),
      added("己"),
      same("结尾"),
    ];
    expect(diffLayout(parts)).toBe("inline");
  });

  it("原文和改后一样 → 逐字", () => {
    expect(diffLayout(diffChars("一字不改", "一字不改"))).toBe("inline");
  });

  it("两头的保留字不算夹缝", () => {
    const shape = diffShape([same("前面"), removed("甲"), added("乙"), same("后面")]);
    expect(shape.gaps).toEqual([]);
  });
});

describe("fixture 里两种都有", () => {
  function textParts(itemId: string): DiffPart[] {
    const item = changeItem(itemId);
    if (item === null) throw new Error(`fixture 里没有 ${itemId}`);
    return diffChars(String(item.base.text), String(item.payload.text));
  }

  it("第 5 轮第 2 条是作者那个反例，自动对照", () => {
    expect(diffLayout(textParts("item-long-05-2"))).toBe("stacked");
  });

  it("第 3 轮那条只换一个词，保持逐字", () => {
    expect(diffLayout(textParts("item-long-03-1"))).toBe("inline");
  });

  it("第 2 轮那条整句换掉：只有一处改动，自动对照", () => {
    const parts = textParts("item-long-02-1");
    expect(diffShape(parts).hunks).toBe(1);
    expect(diffLayout(parts)).toBe("stacked");
  });
});
