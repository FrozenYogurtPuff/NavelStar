import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import { timeDeleteAccount, timePointUsage } from "./model";
import { timeDeleteImpact, timeDeleteMembers } from "./timeDelete";
import type { Work } from "./types";

/**
 * 删时刻那一把尺（`timeDeleteAccount`）把卡在那几刻写的字段值也数上（EXP-BATCH4 单 18 · B1）。形状照后端 `card_field_value`：
 * `fieldValues[字段 id][时刻 id]`，最初那一份的键是空串。后端删时刻 `DELETE FROM card_field_value WHERE time_point_id=?`、`cleared.cards`
 * 把这几张卡并进去（`cards.py` 的 `card_ids_referencing_time_nodes`）。
 */

const withValues: Work = {
  ...work,
  concepts: work.concepts.map((card) =>
    card.id === "k4"
      ? { ...card, fieldValues: { "f-realm": { "": "练气", t4: "筑基" }, "f-side": { t4: "正派", t5: "反派" } } }
      : card.id === "k2"
        ? { ...card, fieldValues: { "f-realm": { "": "金丹" } } }
        : card,
  ),
  relations: work.relations.map((card) => (card.id === "rel2" ? { ...card, fieldValues: { "f-tie": { t4: ["o1"] } } } : card)),
};

describe("timeDeleteAccount 数字段值（B1）", () => {
  it("一刻上写了几格就是几格，几张卡就是几张；最初那一份不算（它不属于哪一刻）", () => {
    const account = timeDeleteAccount(withValues, new Set(["t4"]));
    expect(account.valueCards).toEqual(["concept:k4", "relation:rel2"]);
    // k4 两格（境界、阵营）+ rel2 一格。
    expect(account.valueCells).toBe(3);
    expect(account.cards).toEqual(expect.arrayContaining(["concept:k4", "relation:rel2"]));
    // k2 只有最初那一份：不在账上。
    expect(account.cards).not.toContain("concept:k2");
  });

  it("卡只在这一刻写了字段值（没有快照、登场 / 退场不在这一刻）：`cards` 里照样有那几张（同后端 `cleared.cards`）", () => {
    // 南市火后（t4）上没有谁的快照、谁的登场 / 退场（exp 量的 t4 那一行），卡只因为字段值在账上。
    const account = timeDeleteAccount(withValues, new Set(["t4"]));
    expect(account.snapshotCards).toEqual([]);
    expect(account.boundCards).toEqual([]);
    expect(account.cards).toEqual(["concept:k4", "relation:rel2"]);
    // 不写字段值的时候这一刻一张卡都不在账上（对照）。
    expect(timeDeleteAccount(work, new Set(["t4"])).cards).toEqual([]);
  });

  it("没删到写过值的那一刻：一格都不算", () => {
    const account = timeDeleteAccount(withValues, new Set(["t1"]));
    expect(account.valueCards).toEqual([]);
    expect(account.valueCells).toBe(0);
  });

  it("timePointUsage 带上那两个数（行上、「无引用」、确认框读它）", () => {
    expect(timePointUsage(withValues, "t4")).toMatchObject({ valueCards: 2, values: 3 });
    expect(timePointUsage(withValues, "t1")).toMatchObject({ valueCards: 0, values: 0 });
  });
});

describe("timeDeleteImpact：删文件夹点名里面的", () => {
  it("「卷一 · 青绫」：时间点按树上先后，下级文件夹另列；整棵子树的字段值一起数", () => {
    const impact = timeDeleteImpact(withValues, "sf2");
    expect(impact?.kind).toBe("folder");
    expect(impact?.points.map((one) => one.title)).toEqual(["入司夜", "名册被点", "青绫抵司", "南市火后", "结案前夜"]);
    expect(impact?.folders.map((one) => one.title)).toEqual(["青绫案发"]);
    // t4 三格 + t5 一格，都在「青绫案发」里。
    expect(impact?.account.valueCells).toBe(4);
    expect(timeDeleteMembers(impact!)).toBe("里面的 5 个时间点一起删除：入司夜、名册被点、青绫抵司、南市火后、结案前夜；还有 1 个文件夹：青绫案发");
  });

  it("空文件夹说「里面没有时间点」；一个时间点没有那一句", () => {
    expect(timeDeleteMembers(timeDeleteImpact(work, "sf4")!)).toBe("里面没有时间点");
    expect(timeDeleteMembers(timeDeleteImpact(work, "t3")!)).toBeNull();
    expect(timeDeleteImpact(work, "gone")).toBeUndefined();
  });
});
