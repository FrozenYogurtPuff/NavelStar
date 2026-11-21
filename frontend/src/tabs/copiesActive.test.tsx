import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { floatLayoutKey, focusWindow, minimizeWindow, updateFloatLayout } from "../floatLayout";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { TABS_STORAGE_PREFIX, type Tab, type TabsState } from "./tabModel";

/**
 * 开着的标签页列表里，此刻显示着的那几行画成按下（作者 11-21「如果现在正在打开的左、右是这个页面，条目应该显示成按下（或者说是激活）状态。已经被折叠起来的标签页也算」；
 * 浮窗作者选「浮窗开着算、最小化不算」；单子 order-copies-active）。两张列表一份行（`CopiesRows`）：图标栏悬停那张、章树点到已经开着时弹的那张。
 * 真浏览器里拖进浮窗、截图在 e2e `copies-active.spec.ts`。
 */

const write = (id: string, chapter: string): Tab => ({ id, kind: "write", target: chapter });
const collab: Tab = { id: "t1", kind: "collab", target: "home:t1" };

/** 先在这台电脑上存一份标签记录（同 `TabsProvider` 存的那一份）。 */
function seed(state: TabsState) {
  window.localStorage.setItem(`${TABS_STORAGE_PREFIX}${work.packageName}`, JSON.stringify({ tabs: state, sidebarCollapsed: false }));
}

function open() {
  return render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
}

const railButton = (key: string) => document.querySelector<HTMLElement>(`[data-icon-rail] [data-rail-item="${key}"]`)!;
const hover = (key: string) => fireEvent.pointerEnter(railButton(key), { pointerType: "mouse" });
const hoverList = () => document.querySelector<HTMLElement>("[data-rail-tabs]")!;
const copiesMenu = () => document.querySelector<HTMLElement>("[data-open-copies]");
const clickChapter = (title: string) => fireEvent.click(within(screen.getAllByRole("complementary")[0]).getByText(title).closest("button")!);

/**
 * 列表里每一行：标签 id → 按下没有。读屏那一格（`aria-current`）和样子（深一档的底色）一起看：两样对不上直接红，不让「只改了一样」过关。
 */
function pressed(box: HTMLElement): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const row of box.querySelectorAll<HTMLElement>("[data-open-copy]")) {
    const id = row.dataset.openCopy!;
    const current = row.querySelector("[data-open-copy-main]")?.getAttribute("aria-current") === "true";
    const look = row.className.split(/\s+/).includes("bg-(color:--c-ebe4da)");
    const bold = row.querySelector("[data-open-copy-name]")!.className.split(/\s+/).includes("font-semibold");
    expect({ id, look, bold }, "读屏和样子要一致").toEqual({ id, look: current, bold: current });
    out[id] = current;
  }
  return out;
}

describe("图标栏悬停那张：此刻显示着的那几行按下", () => {
  it("左两份正文（一份当前）、右两份正文（一份当前）→ 悬停「正文」：两组当前那一行按下，同一组后台那一行不按下", () => {
    seed({
      left: { tabs: [write("w1", "c1"), write("w2", "c1")], active: "w2", minimized: false },
      right: { tabs: [collab, write("w3", "c3"), write("w4", "c2")], active: "w3", minimized: false },
      focus: "left",
      seq: 10,
    });
    open();
    hover("write");
    expect(pressed(hoverList())).toEqual({ w1: false, w2: true, w3: true, w4: false });
  });

  it("左组折叠成竖条：它当前那一行照样按下，后台那一行照旧不按下；还原以后一样", () => {
    seed({
      left: { tabs: [write("w1", "c1"), write("w2", "c3")], active: "w1", minimized: false },
      right: { tabs: [collab, write("w3", "c2")], active: "t1", minimized: false },
      focus: "right",
      seq: 10,
    });
    open();
    fireEvent.click(screen.getByRole("button", { name: "最小化左边标签栏" }));
    expect(document.querySelector('[data-tab-group="left"][data-tab-minimized]')).not.toBeNull();
    hover("write");
    // 右组当前是协作：右边那一份正文在后台，不按下。
    expect(pressed(hoverList())).toEqual({ w1: true, w2: false, w3: false });
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "还原左边标签栏" }));
    hover("write");
    expect(pressed(hoverList())).toEqual({ w1: true, w2: false, w3: false });
  });

  it("浮窗：开着的那扇当前那一页按下、同一扇后面那一页不按下；最小化以后都不按下，再打开又按下", () => {
    seed({
      left: { tabs: [write("w1", "c1"), { id: "h1", kind: "history", target: null }], active: "w1", minimized: false },
      right: { tabs: [collab], active: "t1", minimized: false },
      focus: "left",
      seq: 10,
      floating: [
        { id: "hf1", kind: "history", target: null },
        { id: "hf2", kind: "history", target: null },
      ],
    });
    // 浮窗那一份：一扇窗两页，当前是第二页（装着 hf2）。读回来一律最小化（同刷新），开书以后再打开。
    window.localStorage.setItem(
      floatLayoutKey(work.packageName),
      JSON.stringify({
        windows: [
          {
            id: "win1",
            left: 300,
            top: 200,
            width: 420,
            height: 320,
            tabs: [
              { id: "ft1", card: null, title: "历史", page: "hf1" },
              { id: "ft2", card: null, title: "历史", page: "hf2" },
            ],
            activeTabId: "ft2",
            opacity: 1,
            minimized: false,
            sidebarOpen: false,
            recent: [],
          },
        ],
      }),
    );
    open();
    hover("history");
    // 刚开书：浮窗读回来是最小化的。
    expect(pressed(hoverList())).toEqual({ h1: false, hf1: false, hf2: false });
    act(() => updateFloatLayout((layout) => focusWindow(layout, "win1")));
    expect(pressed(hoverList())).toEqual({ h1: false, hf1: false, hf2: true });
    act(() => updateFloatLayout((layout) => minimizeWindow(layout, "win1")));
    expect(pressed(hoverList())).toEqual({ h1: false, hf1: false, hf2: false });
    act(() => updateFloatLayout((layout) => focusWindow(layout, "win1")));
    expect(pressed(hoverList())).toEqual({ h1: false, hf1: false, hf2: true });
  });

  it("点按下的那一行照旧切过去、收起；× 照旧关它", () => {
    seed({
      left: { tabs: [write("w1", "c1"), write("w2", "c1")], active: "w2", minimized: false },
      right: { tabs: [collab, write("w3", "c3")], active: "w3", minimized: false },
      focus: "left",
      seq: 10,
    });
    open();
    hover("write");
    fireEvent.click(within(hoverList()).getByRole("button", { name: "切到右边的「3 青绫纸」" }));
    expect(document.querySelector("[data-rail-tabs]")).toBeNull();
    expect(document.querySelector('[data-tab-group="right"] [role="tab"][aria-selected="true"]')?.getAttribute("data-tab-id")).toBe("w3");
    hover("write");
    fireEvent.click(within(hoverList()).getByRole("button", { name: "关闭右边的「3 青绫纸」" }));
    expect(pressed(hoverList())).toEqual({ w1: false, w2: true });
  });
});

describe("点出来那张（章树点到已经开着的那一章）：同一份行，同样按下", () => {
  it("入司左一份在后台、右两份（一份当前）→ 章树点入司：右当前那一行按下，别的不按下；右组折叠以后照样按下", () => {
    seed({
      left: { tabs: [write("w1", "c1"), write("w2", "c3")], active: "w2", minimized: false },
      right: { tabs: [write("w3", "c1"), write("w4", "c1")], active: "w3", minimized: false },
      focus: "left",
      seq: 10,
    });
    open();
    clickChapter("入司");
    expect(copiesMenu()).not.toBeNull();
    expect(pressed(copiesMenu()!)).toEqual({ w1: false, w3: true, w4: false });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(copiesMenu()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "最小化右边标签栏" }));
    clickChapter("入司");
    expect(pressed(copiesMenu()!)).toEqual({ w1: false, w3: true, w4: false });
  });

  it("入司左两份（一份当前）、正在操作的是右组（青绫纸）→ 章树点入司：左当前那一行按下、左后台那一行不按下", () => {
    // 章树跟着正在操作的那一组（右，青绫纸）；点的那一章正在眼前时不弹（已经在那儿），所以入司放在左组。
    seed({
      left: { tabs: [write("w1", "c1"), write("w2", "c1")], active: "w1", minimized: false },
      right: { tabs: [write("w3", "c3")], active: "w3", minimized: false },
      focus: "right",
      seq: 10,
    });
    open();
    clickChapter("入司");
    expect(copiesMenu()).not.toBeNull();
    expect(pressed(copiesMenu()!)).toEqual({ w1: true, w2: false });
  });
});
