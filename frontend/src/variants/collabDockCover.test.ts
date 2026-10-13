import { afterEach, describe, expect, it } from "vitest";
import { collabDockCover } from "./collabDockCover";

/**
 * `collabDockCover`：底部协作栏此刻从底下真压住一块多高。数照 10-14 在 1440 宽的真页面上量到的摆法取
 * （大纲那棵树 / 协作栏的矩形，e2e `outline-drag-edge.spec.ts` 用的是同几种）。jsdom 不排版，矩形是桩。
 */

type Box = { top: number; bottom: number; left: number; right: number };

function mountDock(box: Box | null): void {
  const dock = document.createElement("div");
  dock.dataset.collabDock = "";
  const rect = box ?? { top: 0, bottom: 0, left: 0, right: 0 };
  dock.getBoundingClientRect = () =>
    ({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top, x: rect.left, y: rect.top, toJSON: () => rect }) as DOMRect;
  document.body.appendChild(dock);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("collabDockCover", () => {
  it("左右排：协作栏压在树底下，扣它上沿到树下沿那一截", () => {
    mountDock({ top: 671.5, bottom: 900, left: 232, right: 1124 });
    expect(collabDockCover({ top: 225, bottom: 900, left: 232, right: 775 })).toBe(228.5);
  });

  it("上下排、窗口高：协作栏整个在大纲下面（压的是详情），不扣", () => {
    mountDock({ top: 651.5, bottom: 900, left: 232, right: 788 });
    expect(collabDockCover({ top: 225, bottom: 581, left: 232, right: 788 })).toBe(0);
  });

  it("上下排、窗口矮：只扣压住的那一截，不是协作栏整个的高", () => {
    mountDock({ top: 451.5, bottom: 700, left: 232, right: 788 });
    expect(collabDockCover({ top: 225, bottom: 461, left: 232, right: 788 })).toBe(9.5);
  });

  it("换过位置：协作栏在中间那一格底下，横着和树错开（边挨着边也算错开），上沿再高也不扣", () => {
    mountDock({ top: 631.5, bottom: 900, left: 232, right: 580 });
    expect(collabDockCover({ top: 263, bottom: 900, left: 580, right: 1091 })).toBe(0);
  });

  it("收起：高 0（里面那一格 hidden），不扣", () => {
    mountDock({ top: 900, bottom: 900, left: 232, right: 1124 });
    expect(collabDockCover({ top: 225, bottom: 900, left: 232, right: 775 })).toBe(0);
  });

  it("这一页没挂协作栏，不扣", () => {
    expect(collabDockCover({ top: 225, bottom: 900, left: 232, right: 775 })).toBe(0);
  });

  it("协作栏上沿比这一块的上沿还高：整块都被压住，扣整块的高（不扣出负的可见范围）", () => {
    mountDock({ top: 400, bottom: 700, left: 232, right: 788 });
    expect(collabDockCover({ top: 450, bottom: 600, left: 232, right: 788 })).toBe(150);
  });
});
