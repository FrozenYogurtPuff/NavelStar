import { describe, expect, it, vi } from "vitest";
import type { Fetched } from "./api/writes";
import { settingsDropImpacts } from "./settingsDropImpact";
import type { FieldDef } from "./types";

/**
 * 卡上「采纳后 会清掉 …」那一句现算用的那一份记账（EXP-BATCH4 P2，`settingsDropImpact.ts`）：读到哪一条问哪一条、按这一份书认，书一变就重问、重问回来之前
 * 先交上一份；问回来通知读它的那一层。问后端那两样换成桩，问的是什么、问了几次都记下来。
 */
const FIELDS: FieldDef[] = [{ id: "f1", name: "境界", type: "text", options: [] }];

/** 走完排着的那几拍（推到下一拍才问、问回来是承诺）。 */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function asks() {
  const category = vi.fn(async (id: string, fields: FieldDef[]): Promise<Fetched<unknown>> => ({
    ok: true,
    value: { cards: category.mock.calls.length, id, fields },
  }));
  const line = vi.fn(async (): Promise<Fetched<unknown>> => ({ ok: false, failure: { kind: "http_422", detail: "字段表不合规矩" } }));
  return { category, line };
}

describe("卡上那一句现算的那一份（settingsDropImpacts）", () => {
  it("头一次读还没有（undefined），问回来通知一声、再读就是那一份；同一份书不再问", async () => {
    const ask = asks();
    const impacts = settingsDropImpacts(ask);
    const heard = vi.fn();
    impacts.subscribe(heard);
    const book = {};
    expect(impacts.read("card_category.settings", "cat", FIELDS, book)).toBeUndefined();
    await tick();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(impacts.version()).toBe(1);
    expect(impacts.read("card_category.settings", "cat", FIELDS, book)).toEqual({ cards: 1, id: "cat", fields: FIELDS });
    await tick();
    expect(ask.category).toHaveBeenCalledTimes(1);
    expect(ask.category).toHaveBeenCalledWith("cat", FIELDS);
  });

  it("书变了就重问：问回来之前先交上一份（卡上那一句不闪），问回来换成新的", async () => {
    const ask = asks();
    const impacts = settingsDropImpacts(ask);
    impacts.read("card_category.settings", "cat", FIELDS, "第一份书");
    await tick();
    expect(impacts.read("card_category.settings", "cat", FIELDS, "作者填了值以后那一份")).toEqual({ cards: 1, id: "cat", fields: FIELDS });
    await tick();
    expect(ask.category).toHaveBeenCalledTimes(2);
    expect(impacts.read("card_category.settings", "cat", FIELDS, "作者填了值以后那一份")).toEqual({ cards: 2, id: "cat", fields: FIELDS });
  });

  it("问不到（422 之类）是 null；故事线那一类问的是故事线那一条", async () => {
    const ask = asks();
    const impacts = settingsDropImpacts(ask);
    impacts.read("story_line.settings", "line", FIELDS, "书");
    await tick();
    expect(ask.line).toHaveBeenCalledTimes(1);
    expect(ask.category).not.toHaveBeenCalled();
    expect(impacts.read("story_line.settings", "line", FIELDS, "书")).toBeNull();
  });
});
