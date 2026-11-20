import { describe, expect, it } from "vitest";
import { centerShift, RAIL_SQUEEZE_ORDER, squeezeCount } from "./IconRail";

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

/**
 * 横着时中间那几组按整条栏的中线居中（作者 11-20，单子 order-1119-layout-text F 第 1 条 + F 补）：放得下才居中，放不下贴着书架那一头（0），不为了居中多挪。
 * 真浏览器里量的那一套在 e2e `rail-center.spec.ts`。
 */
describe("centerShift", () => {
  // 1440 宽的一条栏；书架那一头占到 80，右头那一组从 1180 起：中间那一格 [80, 1180)。
  const bar = { left: 0, right: 1440 };
  const box = { left: 80, width: 1100 };

  it("放得下：那几组的中点落在整条栏的中线上（不是那一格的中线）", () => {
    const natural = 600;
    const shift = centerShift(bar, box, natural);
    expect(box.left + shift + natural / 2).toBe(720);
    // 那一格的中线是 630：按它摆就差 90（两种中线差多少）。
    expect(box.left + box.width / 2).toBe(630);
  });

  it("对的是看得见的那一截（头一组那一块的左边到最后一颗），不是连着头上那道空的整层：整层 688 宽、头上空 13、看得见的 674 宽，看得见那一截的中点在中线上", () => {
    const content = { lead: 13, width: 674 };
    const shift = centerShift(bar, box, 688, content);
    expect(box.left + shift + content.lead + content.width / 2).toBe(720);
    // 按整层居中会往右偏（13 − 1）/ 2 = 6。
    expect(box.left + centerShift(bar, box, 688) + content.lead + content.width / 2).toBe(726);
  });

  /*
    ~~居中会压到右头那一组：不居中、贴着书架那一头（0）~~（F 补那一版，一下跳过去）——作者 11-20「改成慢慢滑」（单子 F「作者定了」）：贴着右头那一组往左滑，滑到贴着书架为止。
  */
  it("居中会压到右头那一组（右边越出那一格）：往左滑到贴着右头那一组（右边齐那一格右边），不是一下跳到贴着书架", () => {
    // 中线 720，自然宽 1000：居中要摆在 [220, 1220)，越过 1180——贴着右头那一组：[180, 1180)。
    expect(centerShift(bar, box, 1000)).toBe(100);
    // 刚好贴着右头那一组：还是居中那一处。
    expect(centerShift(bar, box, 920)).toBe(720 - 460 - 80);
  });

  it("窗口一点点变窄：那几组的左边一点点往左（单调不增、每窄 1px 最多挪 1px），不跳；滑到贴着书架为止", () => {
    const natural = 688;
    const content = { lead: 13, width: 674 };
    // 书架那一头占到 68，右头那一组 239 宽、离栏右边 12、离中间那一格 12：中间那一格 [68, W − 263)。
    const leftAt = (width: number) => 68 + centerShift({ left: 0, right: width }, { left: 68, width: width - 263 - 68 }, natural, content);
    let last = leftAt(1440);
    for (let width = 1439; width >= 900; width -= 1) {
      const now = leftAt(width);
      expect(now, `${width}：往右挪了`).toBeLessThanOrEqual(last);
      expect(last - now, `${width}：一下挪了 ${last - now}`).toBeLessThanOrEqual(1);
      last = now;
    }
    expect(leftAt(1440) + content.lead + content.width / 2).toBe(720);
    expect(leftAt(900)).toBe(68);
  });

  it("居中会压到书架那一头（左边越出那一格）：也贴着书架那一头", () => {
    expect(centerShift(bar, { left: 500, width: 900 }, 600)).toBe(0);
  });

  it("那几组比那一格还宽（要横着滚）：0", () => {
    expect(centerShift(bar, box, 1300)).toBe(0);
  });
});
