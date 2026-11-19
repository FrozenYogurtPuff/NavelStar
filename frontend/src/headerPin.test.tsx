import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, getAppearance, reloadAppearanceStore, setAppearance } from "./appearance";
import { PIN_HEADER_LABEL } from "./ManuscriptToolbar";
import { work } from "./fixture";
import { SessionProvider } from "./session";
import { VariantA } from "./variants/VariantA";

/**
 * 正文抬头钉住 / 随滚动收起（作者 11-19：「添加pin固定钉按钮在历史按钮旁边，若未按下（默认）状态，向下滚动时表头也随滚动渐隐藏，只剩下工具栏」，单子
 * order-1119-layout-text C）。
 *
 * 这里问两件事：**钉没钉存下来**（跟着这台电脑，刷新还在）、**接线**（图钉在历史旁边；正文滚动区的 `scroll` 真的接到了那一整块、钉住时不收）。
 * 算法本身在 `variants/headerReveal.test.ts`；正文跳不跳、`scrollTop` 回不回退只有真浏览器量得准，在 e2e `header-pin.spec.ts`。
 *
 * jsdom 不排版：抬头的高、滚动区的 `scrollTop` 都是 0。下面在那两个元素身上各装一个假的（`fakeLayout`），只够让 `useHeaderReveal` 读到数。
 */
const KEY = "navelstar.appearance.v1";

function mount() {
  return render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
}

const toolbar = () => screen.getByRole("toolbar", { name: "正文编辑" });
const pin = () => within(toolbar()).getByRole("button", { name: PIN_HEADER_LABEL });
const zone = () => document.querySelector<HTMLElement>("[data-header-zone]")!;
const scroller = () => document.querySelector<HTMLElement>('[data-page-scroll^="write:manuscript:"]')!;

/** 给抬头一个高、给那一整块一个高、给滚动区一个能写的 `scrollTop`。返回「滚到这儿」。 */
function fakeLayout(headerHeight: number, zoneHeight: number) {
  const header = zone().querySelector("header")!;
  Object.defineProperty(header, "offsetHeight", { configurable: true, get: () => headerHeight });
  Object.defineProperty(zone(), "offsetHeight", { configurable: true, get: () => zoneHeight });
  let top = 0;
  const box = scroller();
  Object.defineProperty(box, "scrollTop", { configurable: true, get: () => top, set: (value: number) => (top = value) });
  // 抬头高是滚动那一下当场读的（`useHeaderReveal`），装上就生效，不用等 `ResizeObserver`。
  return (next: number) =>
    act(() => {
      top = next;
      box.dispatchEvent(new Event("scroll"));
    });
}

describe("正文抬头钉住 · 存法", () => {
  it("缺省不钉；钉了存进这台电脑那一份，刷新（重读）还钉着；放开也存", () => {
    expect(DEFAULT_APPEARANCE.headerPinned).toBe(false);
    expect(getAppearance().headerPinned).toBe(false);
    setAppearance({ headerPinned: true });
    expect(JSON.parse(window.localStorage.getItem(KEY)!).headerPinned).toBe(true);
    reloadAppearanceStore();
    expect(getAppearance().headerPinned).toBe(true);
    setAppearance({ headerPinned: false });
    reloadAppearanceStore();
    expect(getAppearance().headerPinned).toBe(false);
  });

  it("升级上来的（老版本存的那一份没有这一格）当不钉；写坏了的（字符串、数字）也当不钉，别的格照旧", () => {
    for (const bad of [undefined, "true", 1, null]) {
      window.localStorage.setItem(KEY, JSON.stringify({ ...DEFAULT_APPEARANCE, headerPinned: bad, fontSize: 24 }));
      reloadAppearanceStore();
      expect(getAppearance()).toMatchObject({ headerPinned: false, fontSize: 24 });
    }
  });
});

describe("正文抬头钉住 · 接线", () => {
  it("图钉在工具栏右头、紧挨着「本章历史」左边；点一下按下去（aria-pressed）、存下来，再点放开", () => {
    mount();
    const buttons = within(toolbar()).getAllByRole("button");
    const at = buttons.indexOf(pin());
    expect(buttons[at + 1]).toHaveAccessibleName("本章历史");
    expect(at + 2).toBe(buttons.length);
    expect(pin()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(pin());
    expect(pin()).toHaveAttribute("aria-pressed", "true");
    expect(getAppearance().headerPinned).toBe(true);
    fireEvent.click(pin());
    expect(pin()).toHaveAttribute("aria-pressed", "false");
    expect(getAppearance().headerPinned).toBe(false);
  });

  it("那一整块（抬头 + 工具栏）叠在正文滚动区上：往下滚跟着收、只收抬头那么高；往上滚一下整块出来；回到开头整块在", () => {
    mount();
    expect(zone()).toHaveAttribute("data-header-overlay");
    expect(zone()).toContainElement(toolbar());
    const scrollTo = fakeLayout(90, 140);
    scrollTo(30);
    expect(zone().dataset.headerState).toBe("partial");
    expect(zone().style.top).toBe("-30px");
    scrollTo(600);
    expect(zone().dataset.headerState).toBe("hidden");
    expect(zone().style.top).toBe("-90px");
    scrollTo(560);
    expect(zone().dataset.headerState).toBe("shown");
    expect(zone().style.top).toBe("0px");
    scrollTo(900);
    expect(zone().dataset.headerHidden).toBe("90");
    scrollTo(0);
    expect(zone().dataset.headerState).toBe("shown");
  });

  it("钉住：往下滚多少抬头都在；钉住那一下藏着的整块回来", () => {
    mount();
    const scrollTo = fakeLayout(90, 140);
    scrollTo(900);
    expect(zone().dataset.headerState).toBe("hidden");
    fireEvent.click(pin());
    expect(zone().dataset.headerState).toBe("shown");
    scrollTo(1800);
    scrollTo(2400);
    expect(zone().dataset.headerState).toBe("shown");
    expect(zone().style.top).toBe("0px");
  });
});
