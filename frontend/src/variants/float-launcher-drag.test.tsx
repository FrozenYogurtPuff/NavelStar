import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as fabDrag from "../fabDrag";
import { work } from "../fixture";
import { FLOAT_LIST_GAP, floatListPlacement } from "../floatLayout";
import { SessionProvider } from "../session";
import { VariantA } from "./VariantA";

/**
 * 浮窗那颗常驻按钮能拖（作者 09-29：「浮窗的action button也应该像协作的一样能随意拖动」）。
 *
 * - **拖法和协作栏收起后那颗是同一份**：`vi.mock` 把 `useFabDrag` 包成探针（里面照跑真的），问两颗各调没调——只比两颗拖出来的样子
 *   拦不住「逐字抄一份」，探针拦得住。
 * - 拖了不算点（列表不开）、点一下开列表、夹在窗口里、窗口缩小夹回来；列表贴着按钮弹、不出可视区（`floatListPlacement`，真排版下
 *   那一遍在 `e2e/float-launcher.spec.ts`）。
 *
 * 顺序照浏览器真实发生的那一串（同 `collab-dock.test.tsx` 那一族）：按下 → 移动 → 松手 → **浏览器补发一次 `click`**（`detail` ≥ 1）。
 */

vi.mock("../fabDrag", async (importOriginal) => {
  const real = await importOriginal<typeof import("../fabDrag")>();
  return { ...real, useFabDrag: vi.fn(real.useFabDrag) };
});

const launcher = () => screen.getByRole("button", { name: "浮窗" });
const holder = () => document.querySelector<HTMLElement>("[data-float-launcher]")!;
const list = () => document.querySelector<HTMLElement>("[data-float-list]");
const collabFab = () => screen.queryByRole("button", { name: "展开协作栏" });

function openWrite() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
}

function dragBy(button: HTMLElement, dx: number, dy: number) {
  fireEvent.pointerDown(button, { pointerId: 7, button: 0, clientX: 500, clientY: 400 });
  fireEvent.pointerMove(button, { pointerId: 7, clientX: 500 + dx / 2, clientY: 400 + dy / 2 });
  fireEvent.pointerMove(button, { pointerId: 7, clientX: 500 + dx, clientY: 400 + dy });
  fireEvent.pointerUp(button, { pointerId: 7, clientX: 500 + dx, clientY: 400 + dy });
  fireEvent.click(button, { detail: 1 });
}

function tap(button: HTMLElement) {
  fireEvent.pointerDown(button, { pointerId: 8, button: 0, clientX: 500, clientY: 400 });
  fireEvent.pointerUp(button, { pointerId: 8, clientX: 500, clientY: 400 });
  fireEvent.click(button, { detail: 1 });
}

const place = () => ({ left: holder().style.left, top: holder().style.top });

describe("浮窗按钮能拖：拖法和协作栏那颗是同一份", () => {
  it("两颗按钮都走 `useFabDrag`（模块探针）：协作栏那颗、浮窗那颗各有一次调用对得上", async () => {
    openWrite();
    fireEvent.click(await screen.findByLabelText("收起协作栏"));
    await waitFor(() => expect(collabFab()).not.toBeNull());
    const probe = vi.mocked(fabDrag.useFabDrag);
    const calls = probe.mock.calls.map(([options]) => options);
    expect(calls.length).toBeGreaterThan(0);

    // 协作栏那颗：还没拖过时按下去，起点是它默认那一处（协作栏右下角；~~主内容区右下角，窗口宽 − 316~~，作者 11-14 · A：输入框挪进协作栏）。
    const collabOrigin = { left: window.innerWidth - 24 - 44, top: window.innerHeight - 24 - 44 };
    expect(calls.some((options) => JSON.stringify(options.origin()) === JSON.stringify(collabOrigin))).toBe(true);

    // 浮窗那颗：它交出去的 `onPress` 就是开 / 收窗口列表。只调最后一次渲染交出去的那一份（闭包是最新的）。
    const pressOpensList = calls.filter((options) => {
      if (list() !== null) return false;
      act(() => options.onPress());
      const opened = list() !== null;
      if (opened) act(() => options.onPress());
      return opened;
    });
    expect(pressOpensList.length).toBeGreaterThan(0);
  });

  it("拖一下：按钮跟着走，列表不开（松手时补发的那一下点击不算）；点一下：列表开", () => {
    openWrite();
    expect(list()).toBeNull();
    dragBy(launcher(), 300, -200);
    // jsdom 没有排版，没拖过时量到的起点是 (0, 0)。
    expect(place()).toEqual({ left: "300px", top: "0px" });
    dragBy(launcher(), 120, 260);
    expect(place()).toEqual({ left: "420px", top: "260px" });
    expect(holder().style.bottom).toBe("");
    expect(list(), "拖了一下，列表就开了").toBeNull();

    tap(launcher());
    expect(list()).not.toBeNull();
    tap(launcher());
    expect(list()).toBeNull();
  });

  it("列表开着时拖：一拖起来列表就收起", () => {
    openWrite();
    tap(launcher());
    expect(list()).not.toBeNull();
    dragBy(launcher(), 200, 100);
    expect(list()).toBeNull();
  });

  it("拖不出窗口；窗口缩小了也夹回来", () => {
    openWrite();
    dragBy(launcher(), 99999, 99999);
    expect(place()).toEqual({ left: `${window.innerWidth - 44}px`, top: `${window.innerHeight - 44}px` });
    const width = window.innerWidth;
    const height = window.innerHeight;
    try {
      act(() => {
        window.innerWidth = 600;
        window.innerHeight = 500;
        window.dispatchEvent(new Event("resize"));
      });
      expect(place()).toEqual({ left: `${600 - 44}px`, top: `${500 - 44}px` });
    } finally {
      act(() => {
        window.innerWidth = width;
        window.innerHeight = height;
        window.dispatchEvent(new Event("resize"));
      });
    }
  });

  it("键盘按的那一下永远算点（拖完马上按回车也开列表）", () => {
    openWrite();
    dragBy(launcher(), 50, 50);
    fireEvent.click(launcher(), { detail: 0 });
    expect(list()).not.toBeNull();
  });
});

describe("列表贴着按钮弹，不出可视区", () => {
  const viewport = { width: 1280, height: 800 };
  const list264 = { width: 264, height: 180 };
  const button = (left: number, top: number) => ({ left, top, right: left + 44, bottom: top + 44 });

  it("默认那一处（左下角）：上面、左边齐往右长", () => {
    expect(floatListPlacement(button(256, 700), list264, viewport)).toEqual({ vertical: "above", horizontal: "start" });
  });

  it("拖到右上角：翻到下面、右边齐往左长", () => {
    expect(floatListPlacement(button(1236, 0), list264, viewport)).toEqual({ vertical: "below", horizontal: "end" });
  });

  it("上面刚好差一点放不下（按钮顶离窗口顶 < 列表高 + 缝）就翻下去；刚好放得下就在上面", () => {
    expect(floatListPlacement(button(100, 180 + FLOAT_LIST_GAP - 1), list264, viewport).vertical).toBe("below");
    expect(floatListPlacement(button(100, 180 + FLOAT_LIST_GAP), list264, viewport).vertical).toBe("above");
  });

  it("右边刚好放不下就往左长；左右都放不下挑地方大的那边", () => {
    expect(floatListPlacement(button(1280 - 263, 400), list264, viewport).horizontal).toBe("end");
    expect(floatListPlacement(button(1280 - 264, 400), list264, viewport).horizontal).toBe("start");
    const narrow = { width: 300, height: 800 };
    expect(floatListPlacement(button(10, 400), list264, narrow).horizontal).toBe("start");
    expect(floatListPlacement(button(200, 400), list264, narrow).horizontal).toBe("end");
  });
});
