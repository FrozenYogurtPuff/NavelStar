import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { work } from "../fixture";
import { floatLayoutKey, getFloatLayout, minimizeWindow, reloadFloatLayoutStore, revealPage, updateFloatLayout } from "../floatLayout";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { TABS_STORAGE_PREFIX } from "./tabModel";

/**
 * 浮窗里那一页收起它那一栏时也留一条竖条（单子 order-float-strip，SIDEBARSTRIP 延后的那一条；`variants/LeftRail.tsx` 的 `ListColumnInFloat`、`TabsWorkbench.tsx` 的
 * `FloatPagePanel`、`FloatListToggle.tsx`）。整页那一种（大纲、设定卡总览……）才有；正文拖进浮窗是章卡（卡片目录 `FloatSidebar`，CONTROL 11-21 认的前提更正），不在这里。
 * 真浏览器（拖出来、最小化、刷新、最窄那一档）在 e2e `float-strip.spec.ts`。这里问：
 * - 大纲：一章一颗「大纲图标 + 章号」、卷和卷之间一道线、44 宽；最上面是「显示列表」，标签条上那一颗这时不画；主界面那条竖条不出、列表栏照旧。
 * - 单编里当前那一章亮；点另一章浮窗里那一页换过去、主界面那一章不动；点「显示列表」那一栏回来、页面不重挂。
 * - 设定卡：主界面那一组也开着设定卡、侧栏也收着——点浮窗竖条里一张卡，开在浮窗那一页上，主界面那一页、那一条竖条都不动（刀「点浮窗竖条动了主界面」）。
 * - 协作那一种不出竖条，开 / 收那一颗照旧在标签条上。
 * - 焦点：键盘按的才交给换过去的那一颗；鼠标点不抢。
 * - 最小化再还原、关掉再开（重读那一份）：照旧记着收没收。
 */

const TABS_KEY = `${TABS_STORAGE_PREFIX}${work.packageName}`;
const FLOAT_KEY = floatLayoutKey(work.packageName);

type SeedTab = { id: string; kind: string; target: string | null };

/**
 * 开书之前先存好：左组 `left`（最后一个是当前）、右组协作、浮窗里一扇窗装着 `floating` 那一页（整页标签），那一栏开没开 `listOpen`；侧栏收没收 `sidebarCollapsed`。
 * 读回来的浮窗一律最小化（刷新的规矩），挂上以后摆回眼前。
 */
function open({ left, floating, listOpen, sidebarCollapsed = false }: { left: SeedTab[]; floating: SeedTab; listOpen: boolean; sidebarCollapsed?: boolean }) {
  window.localStorage.clear();
  window.localStorage.setItem(
    TABS_KEY,
    JSON.stringify({
      tabs: {
        left: { tabs: left, active: left[left.length - 1].id, minimized: false },
        right: { tabs: [{ id: "t9", kind: "collab", target: "home:t9" }], active: "t9", minimized: false },
        focus: "left",
        seq: 10,
        floating: [floating],
      },
      sidebarCollapsed,
    }),
  );
  window.localStorage.setItem(
    FLOAT_KEY,
    JSON.stringify({
      v: 2,
      windows: [
        {
          id: "w1",
          left: 420,
          top: 80,
          width: 760,
          height: 620,
          tabs: [{ id: "f1", card: null, title: "浮窗那一页", page: floating.id }],
          activeTabId: "f1",
          opacity: 1,
          minimized: false,
          sidebarOpen: listOpen,
          recent: [],
        },
      ],
    }),
  );
  reloadFloatLayoutStore();
  const view = render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  reveal(floating.id);
  return view;
}

function reveal(page: string) {
  act(() => updateFloatLayout((layout) => revealPage(layout, page)));
}

const WRITE: SeedTab = { id: "t1", kind: "write", target: "c3" };
const OUTLINE: SeedTab = { id: "t3", kind: "volumes", target: null };

const win = () => document.querySelector<HTMLElement>("[data-float-window]")!;
const tabStrip = () => win().querySelector<HTMLElement>("[data-float-tabstrip]")!;
const floatStrip = () => win().querySelector<HTMLElement>("[data-float-list-strip]");
const floatItems = () => [...(floatStrip()?.querySelectorAll<HTMLButtonElement>("[data-strip-item]") ?? [])];
/** 竖条从上到下：一颗写它下面那个字，细线写「—」。 */
const floatOrder = () =>
  [...(floatStrip()?.querySelectorAll("[data-strip-item], [data-strip-break]") ?? [])].map((one) => (one.hasAttribute("data-strip-break") ? "—" : one.lastElementChild?.textContent));
const currentOf = (strip: HTMLElement | null) => strip?.querySelector<HTMLElement>('[data-strip-item][aria-current="true"]')?.dataset.stripItem ?? null;
const mainStrip = () => document.querySelector<HTMLElement>("[data-list-strip]");
const mainTab = () => document.querySelector<HTMLElement>('[data-tab-group="left"] [role="tab"][aria-selected="true"]')!.getAttribute("aria-label");

/** 真点一下：按下（浮窗那一页的原生捕获认这一下，会话换到这一页）、松开、点击。 */
function press(target: Element) {
  fireEvent.pointerDown(target, { button: 0 });
  fireEvent.mouseDown(target, { button: 0 });
  fireEvent.pointerUp(target, { button: 0 });
  fireEvent.mouseUp(target, { button: 0 });
  fireEvent.click(target, { button: 0 });
}

beforeEach(() => {
  window.innerWidth = 1440;
  window.innerHeight = 900;
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  reloadFloatLayoutStore();
  window.innerWidth = 1024;
  window.innerHeight = 768;
});

describe("浮窗里那一页收起它那一栏：留一条竖条", () => {
  it("大纲：一章一颗「大纲图标 + 章号」、卷和卷之间一道线、44 宽；最上面「显示列表」，标签条上那一颗不画；主界面那条竖条不出、列表栏照旧", () => {
    open({ left: [WRITE], floating: OUTLINE, listOpen: false });
    const strip = floatStrip();
    expect(strip).not.toBeNull();
    expect(strip).toHaveAttribute("aria-label", "列表：卷与章");
    expect(strip!.style.width).toBe("44px");
    // 样书：卷一 c1–c6、卷二 c7–c8。
    expect(floatOrder()).toEqual(["1", "2", "3", "4", "5", "6", "—", "7", "8"]);
    expect(floatItems()[2]).toHaveAttribute("title", "第3章 青绫纸");
    expect(floatItems()[2].querySelector("[data-icon]")).toHaveAttribute("data-icon", "rail-outline");
    // 总览里一颗都不亮（同主界面那一条）。
    expect(currentOf(strip)).toBeNull();
    // 最上面那颗是「显示列表」；标签条上那一颗挪走了，那一栏不画。
    const head = strip!.firstElementChild!;
    expect(head).toHaveAttribute("aria-label", "显示列表");
    expect(head).toHaveAttribute("data-float-list-toggle", "expand");
    expect(tabStrip().querySelector("[data-float-list-toggle]")).toBeNull();
    expect(win().querySelector("[data-float-page-list]")).toBeNull();
    expect(win().querySelector("aside[aria-label='卷与章']")).toBeNull();
    // 主界面：侧栏展开着，列表栏照旧是左组那一页（正文章树），没有竖条；也不认浮窗里那一条（它不带 `data-list-strip`）。
    expect(mainStrip()).toBeNull();
    expect(document.querySelector("[data-list-column] aside[aria-label='卷与章']")).toBeNull();
    expect(document.querySelector("[data-list-column] [data-float-rail]")).not.toBeNull();
  });

  it("大纲单编：当前那一章亮；点另一章浮窗里那一页换过去、主界面那一章不动；「显示列表」那一栏回来、页面不重挂；标签条上「收起列表」又收成竖条", () => {
    open({ left: [WRITE], floating: OUTLINE, listOpen: true });
    const before = mainTab();
    const heading = document.querySelector('[data-tab-group="left"] h1')!.textContent;
    press(within(win()).getByRole("button", { name: "展开第3章全屏编辑" }));
    expect(within(win()).getByRole("button", { name: "退出第3章全屏编辑" })).toBeInTheDocument();
    const page = win().querySelector("[data-testid='volumes-surface']");
    expect(page).not.toBeNull();

    press(within(tabStrip()).getByRole("button", { name: "收起列表" }));
    expect(floatStrip()).not.toBeNull();
    expect(currentOf(floatStrip())).toBe("c3");

    press(within(floatStrip()!).getByRole("button", { name: "第5章 火班" }));
    expect(within(win()).getByRole("button", { name: "退出第5章全屏编辑" })).toBeInTheDocument();
    expect(currentOf(floatStrip())).toBe("c5");
    expect(mainTab()).toBe(before);
    expect(document.querySelector('[data-tab-group="left"] h1')!.textContent).toBe(heading);

    press(within(floatStrip()!).getByRole("button", { name: "显示列表" }));
    expect(floatStrip()).toBeNull();
    expect(win().querySelector("[data-float-page-list] aside[aria-label='卷与章']")).not.toBeNull();
    expect(within(tabStrip()).getByRole("button", { name: "收起列表" })).toBeInTheDocument();
    // 开收那一下页面不卸不重挂、还开着第 5 章。
    expect(win().querySelector("[data-testid='volumes-surface']")).toBe(page);
    expect(within(win()).getByRole("button", { name: "退出第5章全屏编辑" })).toBeInTheDocument();

    press(within(tabStrip()).getByRole("button", { name: "收起列表" }));
    expect(currentOf(floatStrip())).toBe("c5");
    expect(win().querySelector("[data-testid='volumes-surface']")).toBe(page);
  });

  it("设定卡：主界面那一组也开着设定卡、侧栏也收着——点浮窗竖条里一张卡，开在浮窗那一页上；主界面那一页、那一条竖条都不动", () => {
    open({
      left: [WRITE, { id: "t2", kind: "setting", target: null }],
      floating: { id: "t3", kind: "setting", target: null },
      listOpen: false,
      sidebarCollapsed: true,
    });
    expect(mainStrip()).toHaveAttribute("aria-label", "侧栏：设定卡");
    expect(floatStrip()).toHaveAttribute("aria-label", "列表：设定卡");
    const mainCurrent = currentOf(mainStrip());
    const mainKeys = [...mainStrip()!.querySelectorAll<HTMLElement>("[data-strip-item]")].map((one) => one.dataset.stripItem);
    const before = mainTab();
    const floatCurrent = currentOf(floatStrip());
    const target = floatItems().find((one) => one.dataset.stripItem!.startsWith("concept:") && one.dataset.stripItem !== floatCurrent && one.dataset.stripItem !== mainCurrent)!;
    expect(target).toBeDefined();
    const title = target.getAttribute("aria-label")!;

    press(target);
    expect(currentOf(floatStrip())).toBe(target.dataset.stripItem);
    // 浮窗那个标签就地变成这一张。
    expect(within(tabStrip()).getByRole("tab", { name: title })).toBeInTheDocument();
    // 主界面：那一组当前那一页、那一条竖条（条目和亮着的那一颗）都没动。
    expect(mainTab()).toBe(before);
    expect(currentOf(mainStrip())).toBe(mainCurrent);
    expect([...mainStrip()!.querySelectorAll<HTMLElement>("[data-strip-item]")].map((one) => one.dataset.stripItem)).toEqual(mainKeys);
  });

  it("协作那一种：收起也不出竖条，开 / 收那一颗照旧在标签条上", () => {
    open({ left: [WRITE], floating: { id: "t3", kind: "collab", target: "home:t3" }, listOpen: false });
    expect(win().querySelector('[data-float-page-kind="collab"]')).not.toBeNull();
    expect(floatStrip()).toBeNull();
    expect(win().querySelector("[data-float-page-list]")).toBeNull();
    expect(within(tabStrip()).getByRole("button", { name: "显示列表" })).toBeInTheDocument();
  });

  it("焦点：键盘按的「收起列表」交给竖条最上面那颗，回车再交回标签条上那一颗；鼠标点（焦点不在那一颗上）不抢", () => {
    open({ left: [WRITE], floating: OUTLINE, listOpen: true });
    const collapse = within(tabStrip()).getByRole("button", { name: "收起列表" });
    collapse.focus();
    fireEvent.click(collapse);
    const head = within(floatStrip()!).getByRole("button", { name: "显示列表" });
    expect(document.activeElement).toBe(head);
    fireEvent.click(head);
    expect(floatStrip()).toBeNull();
    expect(document.activeElement).toBe(within(tabStrip()).getByRole("button", { name: "收起列表" }));

    // 鼠标：焦点在页面里（筛选章节那一格），点标签条上那一颗不把它抢走。
    const filter = within(win()).getByRole("textbox", { name: "筛选章节" });
    filter.focus();
    press(within(tabStrip()).getByRole("button", { name: "收起列表" }));
    expect(floatStrip()).not.toBeNull();
    expect(document.activeElement).not.toBe(within(floatStrip()!).getByRole("button", { name: "显示列表" }));
  });

  it("最小化再还原、关掉再开（重读存下的那一份）：照旧记着收没收", () => {
    const view = open({ left: [WRITE], floating: OUTLINE, listOpen: true });
    press(within(tabStrip()).getByRole("button", { name: "收起列表" }));
    expect(floatStrip()).not.toBeNull();
    act(() => updateFloatLayout((layout) => minimizeWindow(layout, "w1")));
    expect(win().style.display).toBe("none");
    reveal(OUTLINE.id);
    expect(win().style.display).toBe("");
    expect(floatStrip()).not.toBeNull();
    expect(floatOrder()).toHaveLength(9);

    // 关掉再开：存下的那一份里记着收着；重读、摆回眼前，照旧是竖条。
    expect(JSON.parse(window.localStorage.getItem(FLOAT_KEY)!).windows[0].sidebarOpen).toBe(false);
    view.unmount();
    reloadFloatLayoutStore();
    render(
      <SessionProvider work={work} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    reveal(OUTLINE.id);
    expect(getFloatLayout().windows[0].sidebarOpen).toBe(false);
    expect(floatStrip()).not.toBeNull();
    expect(floatOrder()).toEqual(["1", "2", "3", "4", "5", "6", "—", "7", "8"]);
  });
});
