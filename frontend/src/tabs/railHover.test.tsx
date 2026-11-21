import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setAppearance } from "../appearance";
import { setDeveloperMode } from "../developerMode";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";

/**
 * 图标栏悬停那张列表 + 点按钮本身新开（作者 11-19「参考浮窗设计，上面会弹出一个tooltip显示所有开着的标签页」、11-20「移动上去就弹列表，点了直接在当前栏目新建标签页开新标签」，
 * 单子 order-rail-hover）。真浏览器里量的（列表在窗口里、压着标签栏 / 浮窗、四个位置、鼠标真挪过去）在 e2e `rail-hover.spec.ts`。
 */
const railButton = (key: string) => document.querySelector<HTMLElement>(`[data-icon-rail] [data-rail-item="${key}"]`)!;
const list = () => document.querySelector<HTMLElement>("[data-rail-tabs]");
/** 列表里一行行写的（「名字 [左]」），最后加一格「新建页面」在不在。 */
const rows = (box: HTMLElement) =>
  [...box.querySelectorAll("[data-open-copy]")].map((row) => `${row.querySelector("[data-open-copy-name]")?.textContent} ${row.querySelector("[data-open-copy-tag]")?.textContent}`);
const groupTabs = (side: "left" | "right") =>
  [...document.querySelectorAll(`[data-tab-group="${side}"] [role="tab"][data-tab-id]`)].map((one) => one.getAttribute("aria-label"));
const selected = (side: "left" | "right") => document.querySelector(`[data-tab-group="${side}"] [role="tab"][aria-selected="true"]`)?.getAttribute("aria-label");
const hover = (key: string) => fireEvent.pointerEnter(railButton(key), { pointerType: "mouse" });
const unhover = (key: string) => fireEvent.pointerLeave(railButton(key), { pointerType: "mouse" });
const tree = () => screen.getAllByRole("complementary")[0];

function open() {
  return render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
}

/** 那一组标签栏 [+] → 那一种。 */
function newTabIn(side: "left" | "right", kind: string) {
  fireEvent.click(document.querySelector<HTMLElement>(`[data-tab-new="${side}"]`)!);
  fireEvent.click(document.querySelector<HTMLElement>(`[data-tab-new-menu="${side}"] [data-tab-new-kind="${kind}"]`)!);
}

/** 正文开三个：左两份同一章（入司），右一份别的章（青绫纸）；右组原来那个协作照旧。 */
function threeWriteTabs() {
  newTabIn("left", "write");
  newTabIn("right", "write");
  // 右组那一份（入司）当前、列表栏跟着它：章树点青绫纸，右组新开一个青绫纸；再关掉右组那一份入司。
  fireEvent.click(within(tree()).getByText("青绫纸").closest("button")!);
  const rightGroup = document.querySelector<HTMLElement>('[data-tab-group="right"]')!;
  fireEvent.click(within(rightGroup).getByRole("button", { name: "关闭「1 入司」" }));
  expect(groupTabs("left")).toEqual(["1 入司", "1 入司"]);
  expect(groupTabs("right")).toEqual(["协作", "3 青绫纸"]);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("图标栏悬停：开着的这一种页面列出来", () => {
  it("正文开三个（左两份同一章、右一份别的章）→ 移到「正文」上：三行、写对 [左] [右]，最下面「新建页面」；× 一行关那个标签、列表还在、少一行；点一行切过去、收起", () => {
    open();
    threeWriteTabs();
    hover("write");
    const box = list()!;
    expect(box).not.toBeNull();
    expect(box.getAttribute("aria-label")).toBe("开着的「正文」");
    expect(rows(box)).toEqual(["1 入司 [左]", "1 入司 [左]", "3 青绫纸 [右]"]);
    expect(within(box).getByRole("button", { name: "新建页面" })).toBeInTheDocument();

    // ×：右组那个青绫纸关掉，列表不收、少一行。
    fireEvent.click(within(box).getByRole("button", { name: "关闭右边的「3 青绫纸」" }));
    expect(groupTabs("right")).toEqual(["协作"]);
    expect(list()).toBe(box);
    expect(rows(box)).toEqual(["1 入司 [左]", "1 入司 [左]"]);

    // 点一行：切到左组那一个（不挪），列表收起。
    const leftIds = [...document.querySelectorAll<HTMLElement>('[data-tab-group="left"] [role="tab"][data-tab-id]')].map((one) => one.dataset.tabId);
    fireEvent.click(within(box).getAllByRole("button", { name: "切到左边的「1 入司」" })[1]);
    expect(list()).toBeNull();
    expect(document.querySelector('[data-tab-group="left"] [role="tab"][aria-selected="true"]')?.getAttribute("data-tab-id")).toBe(leftIds[1]);
    expect(groupTabs("left")).toEqual(["1 入司", "1 入司"]);
  });

  it("「新建页面」：在正在操作的那一组新开一个正文（开哪一章同标签栏 [+]：这一组正在看的那一章），列表收起", () => {
    open();
    threeWriteTabs();
    // 正在操作的是右组（刚在那里开的青绫纸）。
    hover("write");
    fireEvent.click(within(list()!).getByRole("button", { name: "新建页面" }));
    expect(list()).toBeNull();
    expect(groupTabs("right")).toEqual(["协作", "3 青绫纸", "3 青绫纸"]);
    expect(groupTabs("left")).toEqual(["1 入司", "1 入司"]);
  });

  it("一个都没开的那一种（时序图）：只有「新建页面」", () => {
    open();
    hover("chronology");
    const box = list()!;
    expect(box.getAttribute("aria-label")).toBe("开着的「时序图」");
    expect(rows(box)).toEqual([]);
    expect(within(box).getAllByRole("button")).toHaveLength(1);
    expect(within(box).getByRole("button", { name: "新建页面" })).toBeInTheDocument();
  });

  it("每一颗打开页面的都弹（正文、故事线、大纲、时间轴、时序图、设定卡、参考资料、协作、历史、设置，开发者模式开着加调试）；书架、更多不弹", () => {
    act(() => setDeveloperMode(true));
    try {
      open();
      for (const key of ["write", "tree", "volumes", "timeline", "chronology", "setting", "material", "collab", "debug", "history", "settings"]) {
        hover(key);
        expect(list()?.dataset.railTabs, key).toBe(key);
      }
      expect(rows(list()!)).toEqual([]);
      hover("collab");
      expect(rows(list()!)).toEqual(["协作 [右]"]);
      unhover("collab");
      for (const key of ["shelf", "more"]) {
        const button = document.querySelector<HTMLElement>(`[data-icon-rail] [data-rail-item="${key}"]`);
        if (button === null) continue;
        fireEvent.pointerEnter(button, { pointerType: "mouse" });
        expect(list()?.dataset.railTabs ?? null, key).not.toBe(key);
      }
    } finally {
      act(() => setDeveloperMode(false));
    }
  });

  it("挪进「更多」里的那几行不弹（菜单里本来就有字）；单挂图标栏……见 railPosition.test；四个位置都弹，`data-rail-tabs-place` 跟着位置", () => {
    open();
    for (const position of ["top", "left", "bottom", "right"] as const) {
      act(() => setAppearance({ railPosition: position }));
      hover("write");
      expect(list()?.dataset.railTabsPlace, position).toBe(position);
      unhover("write");
    }
    act(() => setAppearance({ railPosition: "top" }));
  });
});

describe("图标栏悬停：收起同浮窗", () => {
  it("鼠标离开按钮 250ms 以后收；从按钮挪进列表的路上（离开按钮、紧跟着进列表）不收；离开列表照样收", () => {
    vi.useFakeTimers();
    open();
    hover("write");
    expect(list()).not.toBeNull();
    // 离开按钮、100ms 里进了列表（垫着的那道空也在列表那一层里）：不收。
    unhover("write");
    act(() => vi.advanceTimersByTime(100));
    fireEvent.pointerEnter(list()!, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(1000));
    expect(list()).not.toBeNull();
    // 直接从按钮挪到列表上（中间不经过别处）：也不收。
    fireEvent.pointerLeave(list()!, { pointerType: "mouse", relatedTarget: railButton("write") });
    fireEvent.pointerLeave(railButton("write"), { pointerType: "mouse", relatedTarget: list()!.querySelector("[data-open-copy-new]") });
    act(() => vi.advanceTimersByTime(1000));
    expect(list()).not.toBeNull();
    // 离开列表：250ms 以后收。
    fireEvent.pointerLeave(list()!, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(200));
    expect(list()).not.toBeNull();
    act(() => vi.advanceTimersByTime(100));
    expect(list()).toBeNull();
  });

  it("移到另一颗上：换成那一颗的列表（同时只有一张）", () => {
    open();
    hover("write");
    unhover("write");
    hover("tree");
    expect(document.querySelectorAll("[data-rail-tabs]")).toHaveLength(1);
    expect(list()?.dataset.railTabs).toBe("tree");
  });

  it("Esc 收；点外面收；触控的「悬停」不算", () => {
    open();
    hover("write");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(list()).toBeNull();
    hover("tree");
    fireEvent.pointerDown(document.body);
    expect(list()).toBeNull();
    fireEvent.pointerEnter(railButton("tree"), { pointerType: "touch" });
    expect(list()).toBeNull();
  });

  it("键盘 Tab 到按钮（焦点落上去）就弹；↓ 进列表头一行，Esc 收起、焦点回到按钮、不再弹；焦点离开收；鼠标点按钮给的焦点不算", () => {
    open();
    // 键盘带过来的焦点（Tab）：先按一下键。
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => railButton("volumes").focus());
    expect(list()?.dataset.railTabs).toBe("volumes");
    fireEvent.keyDown(railButton("volumes"), { key: "ArrowDown" });
    expect(document.activeElement?.getAttribute("data-open-copy-new")).toBe("");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(railButton("volumes"));
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => railButton("timeline").focus());
    expect(list()?.dataset.railTabs).toBe("timeline");
    act(() => (document.activeElement as HTMLElement).blur());
    expect(list()).toBeNull();
    // 鼠标按下去那一下给的焦点：不弹（悬停那一下才弹）。
    fireEvent.pointerDown(railButton("chronology"));
    act(() => railButton("chronology").focus());
    expect(list()).toBeNull();
  });
});

/*
  ~~点按钮本身：在正在操作的那一组新开一个（作者 11-20「点了直接在当前栏目新建标签页开新标签」）~~——作者 11-21「点击按钮的逻辑改成：如果之前已打开的页面中有，就切换到对应页面最前；
  否则再新建页面吧」（单子 order-copies-active「补」）。好几份挑最近用过的、折叠的栏展开、最小化的浮窗打开那几条在 `copiesActive.test.tsx`（要先摆好标签记录）。
*/
describe("点按钮本身：开着就切到那一个，没开才新开（作者 11-21）", () => {
  it("正文开着：点「正文」切过去、不新开，标签数不变；悬停那张跟着收", () => {
    open();
    expect(groupTabs("left")).toEqual(["1 入司"]);
    hover("write");
    fireEvent.click(railButton("write"));
    expect(list()).toBeNull();
    expect(groupTabs("left")).toEqual(["1 入司"]);
    expect(selected("left")).toBe("1 入司");
  });

  it("时序图没开：点了新开，再点切过去、不另开；设定卡没开就开列表页（同标签栏 [+]）；协作开着（右组）：切到右组那一个，左组不多", () => {
    open();
    fireEvent.click(railButton("chronology"));
    expect(groupTabs("left")).toEqual(["1 入司", "时序图"]);
    expect(selected("left")).toBe("时序图");
    fireEvent.click(railButton("chronology"));
    expect(groupTabs("left")).toEqual(["1 入司", "时序图"]);
    fireEvent.click(railButton("setting"));
    expect(groupTabs("left")).toEqual(["1 入司", "时序图", "设定卡"]);
    fireEvent.click(railButton("collab"));
    expect(groupTabs("left")).toEqual(["1 入司", "时序图", "设定卡"]);
    expect(groupTabs("right")).toEqual(["协作"]);
    expect(selected("right")).toBe("协作");
  });
});
