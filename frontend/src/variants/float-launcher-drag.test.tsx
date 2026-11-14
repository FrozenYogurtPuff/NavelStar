import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as fabDrag from "../fabDrag";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "./VariantA";

/**
 * ~~浮窗那颗常驻按钮能拖（作者 09-29：「浮窗的action button也应该像协作的一样能随意拖动」）：拖法和协作栏收起后那颗是同一份（`useFabDrag`）、拖了
 * 不算点、夹在窗口里、窗口缩小夹回来；列表贴着按钮弹、不出可视区（`floatListPlacement`）~~——作者 11-14 批的左侧导航：「浮窗不再使用圆钮，而是改动到
 * 最左侧边栏，放到最左下角」，单子：「圆钮原来会的（点开、悬停弹出全部浮窗的列表）都搬过来；不再能拖」。这一份改守：
 *
 * - **协作栏收起后那颗照旧能拖**（这一单不动它），拖法还是 `useFabDrag`（模块探针问它调没调）；浮窗那一项**不再**走它。
 * - 浮窗那一项在图标栏里：按住拖一下它不跟着走（没有行内位置），点一下开 / 收列表；键盘按的那一下照样开。
 * - 列表往右弹（`data-float-list-placement="beside"`）。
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
}

describe("协作栏收起后那颗照旧能拖；浮窗那一项进了图标栏、不能拖", () => {
  it("协作栏那颗走 `useFabDrag`（模块探针）；浮窗那一项不走它", async () => {
    openWrite();
    fireEvent.click(await screen.findByLabelText("收起协作栏"));
    await waitFor(() => expect(collabFab()).not.toBeNull());
    const probe = vi.mocked(fabDrag.useFabDrag);
    const calls = probe.mock.calls.map(([options]) => options);
    expect(calls.length).toBeGreaterThan(0);

    // 协作栏那颗：还没拖过时按下去，起点是它默认那一处（协作栏右下角；~~主内容区右下角，窗口宽 − 316~~，作者 11-14 · A：输入框挪进协作栏）。
    const collabOrigin = { left: window.innerWidth - 24 - 44, top: window.innerHeight - 24 - 44 };
    expect(calls.some((options) => JSON.stringify(options.origin()) === JSON.stringify(collabOrigin))).toBe(true);

    // ~~浮窗那颗：它交出去的 `onPress` 就是开 / 收窗口列表~~：浮窗那一项不拖了，交出去的那几份里没有一份按下去会开列表。
    const pressOpensList = calls.filter((options) => {
      if (list() !== null) return false;
      act(() => options.onPress());
      const opened = list() !== null;
      if (opened) act(() => options.onPress());
      return opened;
    });
    expect(pressOpensList).toHaveLength(0);
  });

  it("浮窗那一项在图标栏里：按住拖一下它不跟着走（没有行内位置），列表往右弹；点一下开、再点收", () => {
    openWrite();
    expect(holder().closest("[data-icon-rail]")).not.toBeNull();
    expect(list()).toBeNull();
    dragBy(launcher(), 300, -200);
    expect({ left: holder().style.left, top: holder().style.top, bottom: holder().style.bottom }).toEqual({ left: "", top: "", bottom: "" });

    fireEvent.click(launcher(), { detail: 1 });
    expect(list()).not.toBeNull();
    expect(document.querySelector("[data-float-list-placement]")?.getAttribute("data-float-list-placement")).toBe("beside");
    fireEvent.click(launcher(), { detail: 1 });
    expect(list()).toBeNull();
  });

  it("键盘按的那一下照样开列表", () => {
    openWrite();
    fireEvent.click(launcher(), { detail: 0 });
    expect(list()).not.toBeNull();
  });
});
