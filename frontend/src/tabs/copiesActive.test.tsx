import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { floatLayoutKey, focusWindow, getFloatLayout, minimizeWindow, updateFloatLayout } from "../floatLayout";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { TABS_STORAGE_PREFIX, type Tab, type TabsState } from "./tabModel";

/**
 * 开着的标签页列表里，此刻显示着的那几行画成按下（作者 11-21「如果现在正在打开的左、右是这个页面，条目应该显示成按下（或者说是激活）状态。已经被折叠起来的标签页也算」；
 * 浮窗作者选「浮窗开着算、最小化不算」；单子 order-copies-active）——行在图标栏悬停那张（`CopiesRows`）。~~章树点到已经开着时弹的那张~~作者 11-21 拆了（「补 2」）。
 * 另两件同一单：点图标栏按钮开着就切到最近用过的那一份、摆到最前，没开才新开（「补」）；侧栏这几处点到已经开着的不弹小列表、同样摆到最前（「补 2」）。
 * 真浏览器里拖进浮窗、截图在 e2e `copies-active.spec.ts`。
 */

const write = (id: string, chapter: string): Tab => ({ id, kind: "write", target: chapter });
const collab: Tab = { id: "t1", kind: "collab", target: "home:t1" };

/** 先在这台电脑上存一份标签记录（同 `TabsProvider` 存的那一份）。`used`：最近用过的标签 id，最近的在前（同存着的那一格；刷新以后读回来的就是它）。 */
function seed(state: TabsState, used?: string[]) {
  window.localStorage.setItem(`${TABS_STORAGE_PREFIX}${work.packageName}`, JSON.stringify({ tabs: state, sidebarCollapsed: false, ...(used === undefined ? {} : { used }) }));
}

type StoredTab = { id: string; card: { kind: string; id: string } | null; title: string; page?: string };
/** 浮窗那一份（读回来一律最小化，同刷新）：每扇窗一组标签页、当前那一页。 */
function seedFloat(windows: { id: string; tabs: StoredTab[]; activeTabId: string }[]) {
  window.localStorage.setItem(
    floatLayoutKey(work.packageName),
    JSON.stringify({
      windows: windows.map((win, at) => ({ ...win, left: 300 + at * 30, top: 200 + at * 30, width: 420, height: 320, opacity: 1, minimized: false, sidebarOpen: false, recent: [] })),
    }),
  );
}
const timeline: Tab = { id: "tl", kind: "timeline", target: null };
const selected = (side: "left" | "right") => document.querySelector(`[data-tab-group="${side}"] [role="tab"][aria-selected="true"]`)?.getAttribute("data-tab-id") ?? null;
const groupIds = (side: "left" | "right") => [...document.querySelectorAll(`[data-tab-group="${side}"] [data-tab-id]:not([role="menuitem"])`)].map((one) => one.getAttribute("data-tab-id"));
const minimized = (side: "left" | "right") => document.querySelector(`[data-tab-group="${side}"][data-tab-minimized]`) !== null;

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

/*
  ~~点出来那张（章树点到已经开着的那一章）：同一份行，同样按下~~——那张作者 11-21 拆了（单子「补 2」），按下那一半里「点出来那张也改」作废。
*/

describe("点图标栏按钮：开着就切到最近用过的那一份、摆到最前，没开才新开（「补」）", () => {
  it("开着一份：点「正文」切过去，标签数不变", () => {
    seed({ left: { tabs: [write("w1", "c1"), timeline], active: "tl", minimized: false }, right: { tabs: [collab], active: "t1", minimized: false }, focus: "left", seq: 10 });
    open();
    fireEvent.click(railButton("write"));
    expect(selected("left")).toBe("w1");
    expect(groupIds("left")).toEqual(["w1", "tl"]);
    expect(groupIds("right")).toEqual(["t1"]);
  });

  it("开着两份（左一、右一）：切到最近用过的那一份——照存着的那一格（刷新以后还在），两种先后各开一遍", () => {
    const state: TabsState = {
      left: { tabs: [write("w1", "c1"), timeline], active: "tl", minimized: false },
      right: { tabs: [collab, write("w3", "c3")], active: "t1", minimized: false },
      focus: "left",
      seq: 10,
    };
    seed(state, ["tl", "w3", "w1"]);
    const first = open();
    fireEvent.click(railButton("write"));
    expect(selected("right")).toBe("w3");
    expect(selected("left")).toBe("tl");
    first.unmount();
    seed(state, ["tl", "w1", "w3"]);
    open();
    fireEvent.click(railButton("write"));
    expect(selected("left")).toBe("w1");
    expect(selected("right")).toBe("t1");
    expect([...groupIds("left"), ...groupIds("right")]).toEqual(["w1", "tl", "t1", "w3"]);
  });

  it("那一份所在的栏折叠着：先展开、它是当前", () => {
    seed({ left: { tabs: [write("w1", "c1"), timeline], active: "tl", minimized: true }, right: { tabs: [collab], active: "t1", minimized: false }, focus: "right", seq: 10 });
    open();
    expect(minimized("left")).toBe(true);
    fireEvent.click(railButton("write"));
    expect(minimized("left")).toBe(false);
    expect(selected("left")).toBe("w1");
    expect(groupIds("left")).toEqual(["w1", "tl"]);
  });

  it("在最小化的浮窗里（历史）：那扇浮窗打开、摆到最上面，组里不另开", () => {
    seed({
      left: { tabs: [write("w1", "c1")], active: "w1", minimized: false },
      right: { tabs: [collab], active: "t1", minimized: false },
      focus: "left",
      seq: 10,
      floating: [{ id: "hf", kind: "history", target: null }],
    });
    // 两扇窗：装着历史的那一扇在下面，上面压着一扇章卡。读回来都是最小化的。
    seedFloat([
      { id: "win1", tabs: [{ id: "ft1", card: null, title: "历史", page: "hf" }], activeTabId: "ft1" },
      { id: "win2", tabs: [{ id: "ft2", card: { kind: "chapter", id: "c3" }, title: "青绫纸" }], activeTabId: "ft2" },
    ]);
    open();
    expect(getFloatLayout().windows.map((win) => [win.id, win.minimized])).toEqual([["win1", true], ["win2", true]]);
    act(() => fireEvent.click(railButton("history")));
    const layout = getFloatLayout();
    expect(layout.windows.at(-1)?.id).toBe("win1");
    expect(layout.windows.find((win) => win.id === "win1")?.minimized).toBe(false);
    expect(groupIds("left")).toEqual(["w1"]);
    expect(groupIds("right")).toEqual(["t1"]);
  });

  it("一个都没开（时间轴）：在正在操作的那一组新开一个", () => {
    seed({ left: { tabs: [write("w1", "c1")], active: "w1", minimized: false }, right: { tabs: [collab], active: "t1", minimized: false }, focus: "left", seq: 10 });
    open();
    fireEvent.click(railButton("timeline"));
    expect(groupIds("left")).toHaveLength(2);
    expect(selected("left")).not.toBe("w1");
    expect(groupIds("right")).toEqual(["t1"]);
  });
});

describe("侧栏这几处点到已经开着的：不弹小列表，直接摆到最前（「补 2」）", () => {
  it("章树点的那一章开在折叠着的那一栏里：那一栏展开、它是当前，不弹、不另开", () => {
    seed({ left: { tabs: [write("w1", "c1")], active: "w1", minimized: true }, right: { tabs: [write("w3", "c3")], active: "w3", minimized: false }, focus: "right", seq: 10 });
    open();
    expect(minimized("left")).toBe(true);
    clickChapter("入司");
    expect(document.querySelectorAll("[data-open-copy]")).toHaveLength(0);
    expect(minimized("left")).toBe(false);
    expect(selected("left")).toBe("w1");
    expect(groupIds("left")).toEqual(["w1"]);
    expect(groupIds("right")).toEqual(["w3"]);
  });

  it("「本章历史」那一项的历史开在最小化的浮窗里：浮窗打开、摆到最上面，组里不另开", () => {
    seed({
      left: { tabs: [write("w3", "c3")], active: "w3", minimized: false },
      right: { tabs: [collab], active: "t1", minimized: false },
      focus: "left",
      seq: 10,
      floating: [{ id: "hf", kind: "history", target: "chapter:c3" }],
    });
    seedFloat([
      { id: "win1", tabs: [{ id: "ft1", card: null, title: "历史 · 3 青绫纸", page: "hf" }], activeTabId: "ft1" },
      { id: "win2", tabs: [{ id: "ft2", card: { kind: "chapter", id: "c1" }, title: "入司" }], activeTabId: "ft2" },
    ]);
    open();
    act(() => fireEvent.click(screen.getByRole("button", { name: "本章历史" })));
    const layout = getFloatLayout();
    expect(layout.windows.at(-1)?.id).toBe("win1");
    expect(layout.windows.find((win) => win.id === "win1")?.minimized).toBe(false);
    expect(document.querySelectorAll("[data-open-copy]")).toHaveLength(0);
    expect(groupIds("left")).toEqual(["w3"]);
  });
});
