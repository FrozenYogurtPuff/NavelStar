import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setAppearance, type RailPosition } from "../appearance";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";

/**
 * 图标栏上同一时间只有一张弹出来的列表（作者 11-21「合，叠一下那处接着修」，单子 order-rail-one-popup，`variants/railPopup.ts`）：
 * 悬停列表（历史这几颗）和浮窗列表一张弹出来、另一张**当场**收（不等 250ms）；「更多」菜单开着时这两张都不弹。
 * 真浏览器里鼠标一步步挪过去、全程数屏幕上几张的，在 e2e `rail-one-popup.spec.ts`。
 */
const rail = () => document.querySelector<HTMLElement>("[data-icon-rail]")!;
const railButton = (key: string) => rail().querySelector<HTMLElement>(`[data-rail-item="${key}"]`)!;
const floatButton = () => rail().querySelector<HTMLElement>("[data-float-launcher-button]")!;
const hoverList = () => document.querySelector<HTMLElement>("[data-rail-tabs]");
const floatList = () => document.querySelector<HTMLElement>("[data-float-list]");
const moreMenu = () => document.querySelector<HTMLElement>("[data-rail-more-menu]");
/** 屏幕上弹着的那几张：悬停列表、浮窗列表、「更多」菜单。 */
const popups = () => document.querySelectorAll("[data-rail-tabs], [data-float-list], [data-rail-more-menu]").length;
/** 鼠标从 `from` 挪到 `to`（先离开、再进来，同真浏览器的先后）。 */
function move(from: HTMLElement | null, to: HTMLElement) {
  if (from !== null) fireEvent.pointerLeave(from, { pointerType: "mouse", relatedTarget: to });
  fireEvent.pointerEnter(to, { pointerType: "mouse", relatedTarget: from });
}
/** 点一下（真浏览器先 `pointerdown` 再 `click`）。 */
function press(target: HTMLElement) {
  fireEvent.pointerDown(target, { pointerType: "mouse" });
  fireEvent.click(target);
}

function open(position: RailPosition) {
  act(() => setAppearance({ railPosition: position }));
  return render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
}

afterEach(() => {
  vi.useRealTimers();
  act(() => setAppearance({ railPosition: "top" }));
});

describe.each(["top", "left"] as const)("图标栏在%s：悬停列表和浮窗列表同时只有一张", (position) => {
  it("浮窗 → 历史：历史那张弹出来那一刻浮窗那张已经收了（不等 250ms）；停在历史上那张不收；离开历史照旧 250ms 以后收", () => {
    vi.useFakeTimers();
    open(position);
    move(null, floatButton());
    expect(floatList()).not.toBeNull();
    move(floatButton(), railButton("history"));
    // 一点时间都没走：只有历史那张。
    expect(hoverList()?.dataset.railTabs).toBe("history");
    expect(floatList()).toBeNull();
    expect(popups()).toBe(1);
    // 浮窗那张离开时起的 250ms 计时也撤了：过了 1 秒历史那张还在。
    act(() => vi.advanceTimersByTime(1000));
    expect(hoverList()?.dataset.railTabs).toBe("history");
    expect(floatList()).toBeNull();
    // 别的收法照旧：离开历史 250ms 以后收。
    fireEvent.pointerLeave(railButton("history"), { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(249));
    expect(hoverList()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(hoverList()).toBeNull();
  });

  it("历史 → 浮窗：浮窗那张弹出来那一刻历史那张已经收了；停在浮窗上那张不收；从按钮挪进浮窗列表不收、离开照旧 250ms 以后收", () => {
    vi.useFakeTimers();
    open(position);
    move(null, railButton("history"));
    expect(hoverList()?.dataset.railTabs).toBe("history");
    move(railButton("history"), floatButton());
    expect(floatList()).not.toBeNull();
    expect(hoverList()).toBeNull();
    expect(popups()).toBe(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(floatList()).not.toBeNull();
    expect(hoverList()).toBeNull();
    // 挪进浮窗列表（同一格里）：不收。
    fireEvent.pointerEnter(floatList()!, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(1000));
    expect(floatList()).not.toBeNull();
    // 离开：250ms 以后收。
    fireEvent.pointerLeave(floatList()!, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(249));
    expect(floatList()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(floatList()).toBeNull();
  });

  it("「更多」点开着：移到设置、浮窗上都不弹，菜单留着；Esc 收了菜单以后照旧弹。悬停列表 / 浮窗列表开着时点「更多」：那张当场收、只剩菜单", () => {
    vi.useFakeTimers();
    open(position);
    press(railButton("more"));
    expect(moreMenu()).not.toBeNull();
    move(railButton("more"), railButton("settings"));
    expect(hoverList()).toBeNull();
    move(railButton("settings"), floatButton());
    expect(floatList()).toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    expect(moreMenu()).not.toBeNull();
    expect(popups()).toBe(1);
    // 收了菜单：再移上去照旧弹。
    fireEvent.keyDown(document, { key: "Escape" });
    expect(moreMenu()).toBeNull();
    move(floatButton(), railButton("settings"));
    expect(hoverList()?.dataset.railTabs).toBe("settings");
    // 悬停列表开着时点「更多」：悬停那张当场收。
    move(railButton("settings"), railButton("more"));
    press(railButton("more"));
    expect(moreMenu()).not.toBeNull();
    expect(hoverList()).toBeNull();
    expect(popups()).toBe(1);
    press(railButton("more"));
    expect(moreMenu()).toBeNull();
    // 浮窗列表开着时点「更多」：浮窗那张当场收。
    move(railButton("more"), floatButton());
    expect(floatList()).not.toBeNull();
    move(floatButton(), railButton("more"));
    press(railButton("more"));
    expect(moreMenu()).not.toBeNull();
    expect(floatList()).toBeNull();
    expect(popups()).toBe(1);
  });
});

describe("「浮窗」挪进了「更多」：从菜单里那一行点开的浮窗列表也照这一条", () => {
  const proto = HTMLElement.prototype;
  const held = {
    offsetWidth: Object.getOwnPropertyDescriptor(proto, "offsetWidth")!,
    offsetHeight: Object.getOwnPropertyDescriptor(proto, "offsetHeight")!,
    clientWidth: Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")!,
  };
  afterEach(() => {
    Object.defineProperty(proto, "offsetWidth", held.offsetWidth);
    Object.defineProperty(proto, "offsetHeight", held.offsetHeight);
    Object.defineProperty(Element.prototype, "clientWidth", held.clientWidth);
  });

  it("横着放不下三项（历史、浮窗、设置挪进「更多」）：菜单里点「浮窗」→ 菜单收、浮窗列表出来；移到「正文」上：正文那张弹出来那一刻浮窗那张已经收了", () => {
    // 量法同 railPosition.test「横着时放不下挪进「更多」」：每一项 56 宽，中间那几组差三项的地方。
    Object.defineProperty(proto, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.railItem === "more") return 56;
        if (this.hasAttribute("data-rail-pages-list")) return 700;
        return 0;
      },
    });
    Object.defineProperty(proto, "offsetHeight", { configurable: true, get: () => 0 });
    Object.defineProperty(Element.prototype, "clientWidth", {
      configurable: true,
      get(this: Element) {
        return this.hasAttribute("data-rail-pages") ? 700 - 3 * 58 : 0;
      },
    });
    vi.useFakeTimers();
    open("top");
    press(railButton("more"));
    const row = document.querySelector<HTMLElement>('[data-rail-more-moved="float"]')!;
    expect(row).not.toBeNull();
    press(row);
    expect(moreMenu()).toBeNull();
    expect(floatList()).not.toBeNull();
    expect(document.querySelector("[data-float-launcher]")?.getAttribute("data-float-launcher-place")).toBe("more");
    // 鼠标从浮窗列表挪到「正文」上。
    move(floatList(), railButton("write"));
    expect(hoverList()?.dataset.railTabs).toBe("write");
    expect(floatList()).toBeNull();
    expect(popups()).toBe(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(hoverList()?.dataset.railTabs).toBe("write");
    expect(floatList()).toBeNull();
  });
});

describe("点出来那张「已经开着」小列表（`OpenCopiesMenu`）开着时，浮窗列表弹出来它当场收（SIDEBARSTRIP fe 那一支顺手一处，RAILONEPOPUP 报告第 5 节）", () => {
  const copiesMenu = () => document.querySelector<HTMLElement>("[data-open-copies]");
  const clickChapter = (title: string) => fireEvent.click(within(screen.getAllByRole("complementary")[0]).getByText(title).closest("button")!);
  /** 屏幕上弹着的那几张，连这一张小列表一起数。 */
  const shownNow = () => document.querySelectorAll("[data-rail-tabs], [data-float-list], [data-rail-more-menu], [data-open-copies]").length;

  it.each(["top", "left"] as const)("图标栏在%s：章树点开着的那一章弹出小列表，鼠标移到「浮窗」上：浮窗列表弹出来那一刻小列表已经收了，屏幕上一张", (position) => {
    vi.useFakeTimers();
    open(position);
    clickChapter("青绫纸");
    clickChapter("入司");
    expect(copiesMenu()).not.toBeNull();
    move(null, floatButton());
    expect(floatList()).not.toBeNull();
    expect(copiesMenu()).toBeNull();
    expect(shownNow()).toBe(1);
  });
});
