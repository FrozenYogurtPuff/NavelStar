import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import { stepUpdate, updatedMoments, versionRail } from "./versionRail";
import type { Tensed } from "./types";

function tensed(overrides: Partial<Tensed>): Tensed {
  return {
    description: "初始描述",
    snapshots: {},
    existsFrom: null,
    existsUntil: null,
    ...overrides,
  };
}

const folded = new Set<string>();

describe("stepping through a card's versions", () => {
  // 同一张卡，只有存在区间不同：t0-t3 时四份版本都读得到，收成 t1-t2 后两端读不到。
  const wide = tensed({
    snapshots: { t0: "最早", t1: "登场那一刻", t2: "退场那一刻", t3: "最晚" },
    existsFrom: "t0",
    existsUntil: "t3",
  });
  const narrow = { ...wide, existsFrom: "t1", existsUntil: "t2" };

  it("walks every version while the range holds them all", () => {
    expect(updatedMoments(work, wide)).toEqual([null, "t0", "t1", "t2", "t3"]);
  });

  it("steps over a version the range no longer holds", () => {
    // 往前一步不能落在 t3：作者到了那一刻，读到的却是 t2 那一版。
    expect(stepUpdate(work, wide, "t2", 1)).toBe("t3");
    expect(stepUpdate(work, narrow, "t2", 1)).toBeUndefined();

    // 往后一步同理，跳过 t0 直接回到 t1。
    expect(stepUpdate(work, wide, "t1", -1)).toBe("t0");
    expect(stepUpdate(work, narrow, "t1", -1)).toBe(null);
  });

  it("brings the skipped versions back when the range is widened again", () => {
    const widened = { ...narrow, existsFrom: "t0", existsUntil: "t3" };
    expect(updatedMoments(work, widened)).toEqual([
      null,
      "t0",
      "t1",
      "t2",
      "t3",
    ]);
    expect(stepUpdate(work, widened, "t2", 1)).toBe("t3");
  });

  it("never steps over 初始 — it is bound to no moment", () => {
    const card = tensed({
      snapshots: { t0: "最早" },
      existsFrom: "t4",
      existsUntil: "t5",
    });
    expect(updatedMoments(work, card)).toEqual([null]);
  });

  it("leaves the ticks solid where the card really does have a version", () => {
    // 视觉不变：那些点确实各有一份版本，而整段本来就已经灰掉了。
    const rail = versionRail(work, narrow, "t2", "t2", folded);
    const tick = (id: string) => rail.ticks.find((item) => item.id === id)!;
    expect(tick("t0")).toMatchObject({ updated: true, onStage: false });
    expect(tick("t3")).toMatchObject({ updated: true, onStage: false });
    expect(tick("t1")).toMatchObject({ updated: true, onStage: true });
  });
});
