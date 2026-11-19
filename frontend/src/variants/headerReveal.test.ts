import { describe, expect, it } from "vitest";
import { coverAfter, nextReveal, REVEAL_AFTER_UP, REVEAL_SHOWN, scrollTopToShow, type RevealInput, type RevealState } from "./headerReveal";

/**
 * 正文抬头随滚动收起 / 出来的算法（作者 11-19，单子 order-1119-layout-text C）。挂监听、写样式的那一层在 `headerPin.test.tsx` 和 e2e `header-pin.spec.ts`；
 * 这里把 `headerReveal.ts` 头上那五条规矩各走一遍，不用排版。
 */

const H = 90;
const base: Omit<RevealInput, "scrollTop" | "delta"> = { headerHeight: H, pinned: false, forceShown: false, reduced: false };

/** 从 `state` 起，按一串 `scrollTop` 一下一下滚过去。 */
function run(tops: readonly number[], options: Partial<RevealInput> = {}, start: RevealState = REVEAL_SHOWN, from = 0): RevealState[] {
  let state = start;
  let last = from;
  return tops.map((top) => {
    state = nextReveal(state, { ...base, ...options, scrollTop: top, delta: top - last });
    last = top;
    return state;
  });
}

describe("抬头随滚动收起 · 算法", () => {
  it("往下滚：藏起来的跟着滚的量一个像素一个像素涨，涨满抬头那么高为止；不会过头", () => {
    expect(run([10, 30, 60, 89, 90, 200, 5000]).map((one) => one.hidden)).toEqual([10, 30, 60, 89, 90, 90, 90]);
  });

  it("往上滚一下（累计到 REVEAL_AFTER_UP）整块出来；回弹的那一两个像素不算", () => {
    const down = run([400, 800]).at(-1)!;
    expect(down.hidden).toBe(H);
    const bounce = run([798], {}, down, 800).at(-1)!;
    expect(bounce.hidden).toBe(H);
    const up = run([800 - REVEAL_AFTER_UP], {}, down, 800).at(-1)!;
    expect(up).toEqual(REVEAL_SHOWN);
    // 一点一点往上挪，累计够了也算：触控板慢慢往回拨。
    expect(run([799, 797, 795, 792], {}, down, 800).map((one) => one.hidden)).toEqual([H, H, H, 0]);
  });

  it("往上滚到一半又往下：累计清零，接着从露着的样子往下收", () => {
    const down = run([400, 800]).at(-1)!;
    const states = run([796, 900], {}, down, 800);
    expect(states[0]).toEqual({ hidden: H, upRun: 4 });
    expect(states[1]).toEqual({ hidden: H, upRun: 0 });
    const shown = run([700], {}, down, 800).at(-1)!;
    expect(run([730, 800], {}, shown, 700).map((one) => one.hidden)).toEqual([30, H]);
  });

  it("回到这一章开头（scrollTop 0）整块都在，不管从哪儿来、刚才藏了多少", () => {
    const hidden: RevealState = { hidden: H, upRun: 0 };
    expect(nextReveal(hidden, { ...base, scrollTop: 0, delta: 0 })).toEqual(REVEAL_SHOWN);
    expect(nextReveal(hidden, { ...base, scrollTop: 0, delta: -3 })).toEqual(REVEAL_SHOWN);
  });

  it("钉住、必须露着、量不到抬头：一直整块都在，往下滚多少都一样", () => {
    for (const options of [{ pinned: true }, { forceShown: true }, { headerHeight: 0 }]) {
      expect(run([100, 500, 2000], options).every((one) => one.hidden === 0)).toBe(true);
    }
    // 藏着的时候钉住：下一下（哪怕没动）整块出来。
    expect(nextReveal({ hidden: H, upRun: 0 }, { ...base, pinned: true, scrollTop: 900, delta: 0 })).toEqual(REVEAL_SHOWN);
  });

  it("减少动态效果：往下滚一下就整块收起（不一点点跟着走），往上滚一下就整块出来", () => {
    expect(run([5, 6, 300], { reduced: true }).map((one) => one.hidden)).toEqual([H, H, H]);
    expect(run([300 - REVEAL_AFTER_UP], { reduced: true }, { hidden: H, upRun: 0 }, 300).at(-1)).toEqual(REVEAL_SHOWN);
  });

  it("抬头变矮了（改名少一行、窗口宽了不折了）：藏着的那一截夹到新的高度；没变就是同一个对象", () => {
    const state: RevealState = { hidden: H, upRun: 0 };
    expect(nextReveal(state, { ...base, headerHeight: 60, scrollTop: 900, delta: 0 })).toEqual({ hidden: 60, upRun: 0 });
    expect(nextReveal(state, { ...base, scrollTop: 900, delta: 0 })).toBe(state);
  });
});

describe("自己滚过去时落在哪 · 盖住多少", () => {
  const Z = 140;
  const coverFrom = (state: RevealState, options: Partial<RevealInput> = {}) => (from: number, to: number) =>
    coverAfter(state, { ...base, ...options, from, to, zoneHeight: Z });

  it("往下跳一大截：滚完抬头收了，上面只盖工具栏那几行（Z − H），那一处落在它底下 72px", () => {
    const top = scrollTopToShow(3000, 72, 0, coverFrom(REVEAL_SHOWN), Z);
    expect(top).toBe(3000 - 72 - (Z - H));
    expect(coverFrom(REVEAL_SHOWN)(0, top)).toBe(Z - H);
  });

  it("往上跳：滚完整块出来，那一处落在整块底下 72px（不会被抬头盖住）", () => {
    const hidden: RevealState = { hidden: H, upRun: 0 };
    const top = scrollTopToShow(500, 72, 2000, coverFrom(hidden), Z);
    expect(top).toBe(500 - 72 - Z);
    expect(coverFrom(hidden)(2000, top)).toBe(Z);
  });

  it("往下跳一小截（不到抬头高）：抬头只收一截，按那一截补；那一处只会比想要的低一点，不会被盖住", () => {
    const want = 72 + Z + 30;
    const top = scrollTopToShow(want + 0, 72, 0, coverFrom(REVEAL_SHOWN), Z);
    const covered = coverFrom(REVEAL_SHOWN)(0, top);
    // 落点 = 那一处在可见区里的位置：在盖住那一截底下，离它不少于 72。
    expect(want - top - covered).toBeGreaterThanOrEqual(72);
    expect(want - top - covered).toBeLessThanOrEqual(72 + H);
  });

  it("钉住：滚完照旧整块都在，按整块算", () => {
    const top = scrollTopToShow(3000, 72, 0, coverFrom(REVEAL_SHOWN, { pinned: true }), Z);
    expect(top).toBe(3000 - 72 - Z);
  });

  it("那一处离开头不到一屏：夹到 0", () => {
    expect(scrollTopToShow(100, 72, 400, coverFrom(REVEAL_SHOWN), Z)).toBe(0);
  });
});
