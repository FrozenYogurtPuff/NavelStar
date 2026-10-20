import { describe, expect, it } from "vitest";
import { currentIndex, currentRoundAt, landingScrollTop, track } from "./roundTracking";

/*
 * 导航条「当前」与落点的纯函数（design §5.1、§5.2）。界线一律写数字，不拿常量名反断言：常量改错了，这里就对不上。
 */

describe("「当前」是哪一轮：第一张底边还在可视区顶端以下的那一轮", () => {
  it("卡片占着顶端的那一轮", () => {
    expect(currentRoundAt([100, 200, 300], 150)).toBe(1);
    expect(currentRoundAt([100, 200, 300], 0)).toBe(0);
  });

  it("底边压在顶端下面 1px 以内的不算——那张已经滚过去了", () => {
    expect(currentRoundAt([101, 200], 100)).toBe(1);
    expect(currentRoundAt([101.5, 200], 100)).toBe(0);
  });

  it("一轮都没有是 -1；整段都滚到顶端上面去了是最后一轮", () => {
    expect(currentRoundAt([], 0)).toBe(-1);
    expect(currentRoundAt([10, 20], 500)).toBe(1);
  });
});

describe("跳过去落在哪", () => {
  it("卡片顶端对齐可视区顶端，留 10px", () => {
    expect(landingScrollTop({ cardTop: 400, paneTop: 100, scrollTop: 50, maxScroll: 10_000 })).toBe(340);
  });

  it("最后几轮滚不到顶就停在最底；最前面不往负数滚", () => {
    expect(landingScrollTop({ cardTop: 900, paneTop: 0, scrollTop: 0, maxScroll: 500 })).toBe(500);
    expect(landingScrollTop({ cardTop: 5, paneTop: 0, scrollTop: 0, maxScroll: 500 })).toBe(0);
  });
});

describe("落点状态机：按意图钉住，作者动手才解钉，停下时校正（D19）", () => {
  it("跳过去就钉在那一轮：深的是跳去的那一根，哪怕按可视区量出来是别的（最后几轮滚不到顶）", () => {
    const pinned = track(null, { type: "jump", index: 4, scrollTop: 800 }).landing;
    expect(currentIndex(pinned, 3)).toBe(4);
    expect(currentIndex(null, 3)).toBe(3);
  });

  it("作者自己动手才解钉", () => {
    const pinned = track(null, { type: "jump", index: 4, scrollTop: 800 }).landing;
    expect(track(pinned, { type: "intent" })).toEqual({ landing: null, correctTo: null });
  });

  it("滚动停下时没落到位就直接写到位；差 2px 以内不动，也不解钉", () => {
    const landing = { index: 4, scrollTop: 800 };
    expect(track(landing, { type: "settle", scrollTop: 777 })).toEqual({ landing, correctTo: 800 });
    expect(track(landing, { type: "settle", scrollTop: 797 })).toEqual({ landing, correctTo: 800 });
    expect(track(landing, { type: "settle", scrollTop: 798 })).toEqual({ landing, correctTo: null });
    expect(track(landing, { type: "settle", scrollTop: 802 })).toEqual({ landing, correctTo: null });
  });

  it("停下时按那张卡此刻的位置重算落点（半路上面长高、滚动锚定推开过）：照新的写到位，钉着的也换成新的；不给就照旧用跳的那一刻那一个", () => {
    const landing = { index: 4, scrollTop: 800 };
    // 停在跳的那一刻算的 800 上，可卡片已经被上面长出来的 400 推到了 1200：写到 1200。
    expect(track(landing, { type: "settle", scrollTop: 800, target: 1200 })).toEqual({
      landing: { index: 4, scrollTop: 1200 },
      correctTo: 1200,
    });
    // 已经在新落点上：不动，钉着的换成新的。
    expect(track(landing, { type: "settle", scrollTop: 1199, target: 1200 })).toEqual({
      landing: { index: 4, scrollTop: 1200 },
      correctTo: null,
    });
    expect(track(landing, { type: "settle", scrollTop: 777 })).toEqual({ landing, correctTo: 800 });
  });

  it("没钉着的时候，停下就停下", () => {
    expect(track(null, { type: "settle", scrollTop: 5 })).toEqual({ landing: null, correctTo: null });
  });
});
