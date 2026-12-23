import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import type { Work } from "../types";
import { defaultConcept } from "./WorldSettingRail";

/**
 * 没选过卡时中间那一块画哪一张（单子 UIPOLISH 7）：此刻已经登场的第一张，一张都没登场才落第一张。~~`concepts[0]`~~。
 * 夹具里排第一的是沈砚（k1，自始至终在场）；把它的登场挪到「结案前夜」（t5），站在「入司夜」（t1）看，它还没登场。
 */
describe("defaultConcept · 此刻已经登场的第一张", () => {
  const lateFirst: Work = {
    ...work,
    concepts: work.concepts.map((card, index) => (index === 0 ? { ...card, existsFrom: "t5" } : card)),
  };

  it("排第一的那张此刻还没登场：落在后面第一张已经登场的", () => {
    expect(lateFirst.concepts[0].id).toBe("k1");
    const picked = defaultConcept(lateFirst, "t1");
    expect(picked?.id).not.toBe("k1");
    expect(picked?.id).toBe(lateFirst.concepts[1].id);
  });

  it("站到它已经登场的那一刻：照旧是第一张", () => {
    expect(defaultConcept(lateFirst, "t5")?.id).toBe("k1");
  });

  it("排第一的那张在场：就是它（同从前）", () => {
    expect(defaultConcept(work, "t1")?.id).toBe(work.concepts[0].id);
  });

  it("一张都没登场：落第一张", () => {
    const noneYet: Work = { ...work, concepts: work.concepts.map((card) => ({ ...card, existsFrom: "t5" })) };
    expect(defaultConcept(noneYet, "t1")?.id).toBe("k1");
  });

  it("没有卡：没有可画的", () => {
    expect(defaultConcept({ ...work, concepts: [] }, "t1")).toBeUndefined();
  });
});
