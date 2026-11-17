import { describe, expect, it } from "vitest";
import { RAIL_SQUEEZE_ORDER, squeezeCount } from "./IconRail";

/**
 * 图标栏放不下时挪几项进「更多」（作者 11-17，单子 order-rail-overflow）。数照 DEBUG-FE 报告第 1 条量的：每一项 47 高 + 2 间隔 = 49；
 * 1440×900 开发者模式开着差 49、1280×800 关着差 100、开着差 149。真浏览器里量的那一套在 e2e `rail-overflow.spec.ts`。
 */
describe("squeezeCount", () => {
  it("放得下（差 ≤ 0）一项都不挪；差不到半个像素也不挪", () => {
    expect(squeezeCount(0, 49, 4)).toBe(0);
    expect(squeezeCount(-120, 49, 4)).toBe(0);
    expect(squeezeCount(0.4, 49, 4)).toBe(0);
  });

  it("差多少挪几项，刚好够就停：49 → 1，100 → 3，149 → 4", () => {
    expect(squeezeCount(49, 49, 4)).toBe(1);
    expect(squeezeCount(50, 49, 4)).toBe(2);
    expect(squeezeCount(98, 49, 3)).toBe(2);
    expect(squeezeCount(100, 49, 3)).toBe(3);
    expect(squeezeCount(149, 49, 4)).toBe(4);
  });

  it("挪光了还差就不再挪（中间那几组自己滚）；量不出高（jsdom）一项都不挪", () => {
    expect(squeezeCount(400, 49, 3)).toBe(3);
    expect(squeezeCount(400, 49, 4)).toBe(4);
    expect(squeezeCount(100, 0, 4)).toBe(0);
    expect(squeezeCount(Number.NaN, 49, 4)).toBe(0);
  });

  it("先后：调试 → 历史 → 设置 → 浮窗（作者原话「优先挤压左下侧调试、历史、设置、浮窗」）", () => {
    expect(RAIL_SQUEEZE_ORDER).toEqual(["debug", "history", "settings", "float"]);
  });
});
