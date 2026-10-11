import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppearance } from "../appearance";
import { work } from "../fixture";
import {
  FLOAT_EDGE,
  FLOAT_MIN_HEIGHT,
  FLOAT_MIN_WIDTH,
  FLOAT_TAB_STRIP_HEIGHT,
  FLOAT_TABS_OFFSET,
  NEW_TAB_TITLE,
  floatLayoutKey,
  reloadFloatLayoutStore,
} from "../floatLayout";
import { LAYER } from "../layers";
import { SessionProvider, useSession, type Session } from "../session";
import { ACTION_FAB_CLASS, Glyph } from "../ui";
import { FloatWindows } from "./FloatWindows";
import { VariantA } from "./VariantA";

/**
 * 正文界面的浮窗外壳（作者 2026-09-29 三段话；CONTROL 单子 `order-float-window.md`）。从按钮和列表点进来，问作者看得见的那几件事：
 * 列表每一行写什么、窗口多大在哪、谁在最上面、标签页怎么拆、透明度落在哪一层、刷新之后什么样。
 *
 * 几何的边界数在 `floatLayout.test.ts` 里一格一格钉；这里问的是**界面接对了没有**——同一条规则两边各问一次，界面那一层换一个
 * 字段、漏一次夹取，这边红。
 *
 * jsdom 不排版：窗口的位置大小读的是 `style`（界面就是按那几个数画的），拖动时指针的 `pointermove` / `pointerup` 发在 `window` 上
 * （界面把拖动挂在那里，见 `FloatWindows.tsx` 头上）。真浏览器里的那一遍在 `e2e/float-windows.spec.ts`。
 */

const JSDOM_VIEWPORT = { width: window.innerWidth, height: window.innerHeight };

function setViewport(width: number, height: number) {
  act(() => {
    window.innerWidth = width;
    window.innerHeight = height;
    window.dispatchEvent(new Event("resize"));
  });
}

beforeEach(() => {
  setViewport(1440, 900);
});

afterEach(() => {
  vi.useRealTimers();
  setViewport(JSDOM_VIEWPORT.width, JSDOM_VIEWPORT.height);
});

/** 浮窗那一层读 session（卡片要书、草稿、此刻；布局按包名分开记），所以包在样例书的 session 里画。挂上去一个请求都不发。 */
function renderFloat() {
  return render(
    <SessionProvider work={work}>
      <FloatWindows />
    </SessionProvider>,
  );
}

const FLOAT_LAYOUT_KEY = floatLayoutKey(work.packageName);

const launcher = () => screen.getByRole("button", { name: "浮窗" });
const launcherRoot = () => launcher().closest<HTMLElement>("[data-float-launcher]")!;
const list = () => document.querySelector<HTMLElement>("[data-float-list]");
const rows = () => [...(list()?.querySelectorAll<HTMLElement>("[data-float-row]") ?? [])];
const frames = () => [...document.querySelectorAll<HTMLElement>("[data-float-window]")];
const openFrames = () => frames().filter((frame) => frame.style.display !== "none");

function hover() {
  fireEvent.pointerEnter(launcherRoot(), { pointerType: "mouse" });
}

function unhover() {
  fireEvent.pointerLeave(launcherRoot(), { pointerType: "mouse" });
}

/** 列表那一行作者读到的样子：`(n) 标题`。 */
function rowLabel(row: HTMLElement): string {
  const count = row.querySelector("[data-float-row-count]")?.textContent ?? "";
  const title = row.querySelector("[data-float-row-title]")?.textContent ?? "";
  return `${count} ${title}`;
}

/** 从列表新建一个窗口（鼠标点的），返回它。 */
function createFromList(): HTMLElement {
  const before = new Set(frames().map((frame) => frame.dataset.floatWindow));
  if (list() === null) fireEvent.click(launcher());
  fireEvent.click(within(list()!).getByRole("button", { name: /新建窗口/ }));
  const created = frames().find((frame) => !before.has(frame.dataset.floatWindow));
  if (created === undefined) throw new Error("没有多出一个窗口");
  return created;
}

function frameById(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-float-window="${id}"]`);
  if (found === null) throw new Error(`窗口 ${id} 不在了`);
  return found;
}

function rectOf(frame: HTMLElement) {
  return {
    left: parseFloat(frame.style.left),
    top: parseFloat(frame.style.top),
    width: parseFloat(frame.style.width),
    height: parseFloat(frame.style.height),
  };
}

const stackOf = (frame: HTMLElement) => Number(frame.style.zIndex);

function tabsOf(frame: HTMLElement): HTMLElement[] {
  return [...frame.querySelectorAll<HTMLElement>("[data-float-tab]")];
}

/** 按下 → 挪几步 → 松手。按下发在元素上（React 的处理器在那），挪和松手发在 `window` 上（界面在那里接）。 */
function drag(target: Element, from: { x: number; y: number }, to: { x: number; y: number }, onMid?: () => void) {
  fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: from.x, clientY: from.y });
  for (const share of [0.25, 0.5, 1]) {
    fireEvent.pointerMove(window, {
      pointerId: 1,
      clientX: from.x + (to.x - from.x) * share,
      clientY: from.y + (to.y - from.y) * share,
    });
  }
  onMid?.();
  fireEvent.pointerUp(window, { pointerId: 1, clientX: to.x, clientY: to.y });
}

/** 这一块的 opacity（行内那一格；`var(--x, d)` 从它自己往上找 `--x` 的值，同 CSS 的继承）。 */
function ownOpacity(node: HTMLElement): number {
  const raw = node.style.opacity;
  if (raw === "") return 1;
  const match = /^var\((--[\w-]+)(?:,\s*([\d.]+))?\)$/.exec(raw);
  if (match === null) return Number(raw);
  for (let at: HTMLElement | null = node; at !== null; at = at.parentElement) {
    const value = at.style.getPropertyValue(match[1]);
    if (value !== "") return Number(value);
  }
  return match[2] === undefined ? 1 : Number(match[2]);
}

/** `rgb(…)` / `rgba(…)` 拆成颜色和 alpha（jsdom 把 alpha 1 写成 `rgb(…)`）。 */
function colorOf(value: string): { rgb: string; alpha: number } {
  const match = /^rgba?\(([^)]*)\)$/.exec(value.trim());
  if (match === null) throw new Error(`不是 rgb 颜色：${value}`);
  const parts = match[1].split(",").map((part) => part.trim());
  return { rgb: parts.slice(0, 3).join(","), alpha: parts.length > 3 ? Number(parts[3]) : 1 };
}

/** 实际显示出来的不透明度：父链上每一层的 opacity 乘起来（父层的 opacity 乘到所有子元素上）。 */
function effectiveOpacity(node: Element): number {
  let product = 1;
  for (let at: Element | null = node; at !== null; at = at.parentElement) {
    if (at instanceof HTMLElement) product *= ownOpacity(at);
  }
  return product;
}

describe("常驻按钮", () => {
  function openWrite(surface: "write" | "plan" = "write") {
    let captured: Session | null = null;
    function Probe() {
      captured = useSession();
      return null;
    }
    render(
      <SessionProvider work={work} initialSurface={surface}>
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    return () => captured!;
  }

  it("创作页上常驻、默认一个浮窗都没有；图标是线框窗口", () => {
    openWrite();
    expect(launcher()).toBeVisible();
    expect(frames()).toEqual([]);
    const drawn = launcher().querySelector("svg");
    const wanted = render(<Glyph name="floatWindow" />).container.querySelector("svg");
    expect(drawn?.innerHTML).toBe(wanted?.innerHTML);
  });

  it("皮和底部协作栏收起后那颗是同一份（`ACTION_FAB_CLASS`），不是另抄的一份", async () => {
    openWrite();
    fireEvent.click(screen.getByLabelText("收起协作栏"));
    const collabFab = await screen.findByRole("button", { name: "展开协作栏" });
    const skin = ACTION_FAB_CLASS.split(/\s+/);
    // 两颗都带着那一身皮的每一个类：换底色 / 尺寸 / 投影改的是同一处，两颗一起变。
    for (const token of skin) {
      expect(collabFab.classList.contains(token), `协作栏那颗缺 ${token}`).toBe(true);
      expect(launcher().classList.contains(token), `浮窗按钮缺 ${token}`).toBe(true);
    }
    // 各自多出来的只有定位 / 光标，不许另带一套颜色、尺寸、投影把那一身皮盖掉。~~浮窗按钮一个都不多~~——作者 09-29 要它「像协作的
    // 一样能随意拖动」，多了同那一颗的两个光标类（定位在外面那一格上）。
    const extras = [...launcher().classList].filter((token) => !skin.includes(token));
    expect(extras.every((token) => /^(cursor-grab|active:cursor-grabbing)$/.test(token))).toBe(true);
    expect(extras).toHaveLength(2);
    const fabExtras = [...collabFab.classList].filter((token) => !skin.includes(token));
    // 层级是 `LAYER.dock` 那一档（~~`z-30`~~，09-30 起收成具名的几档，见 `layers.ts`）。
    expect(fabExtras.every((token) => ["fixed", LAYER.dock, "cursor-grab", "active:cursor-grabbing"].includes(token))).toBe(true);
  });

  // ~~「只挂在创作页上（正文界面）；故事计划页没有」~~——作者 09-29：「action button 跨页面，在其他页面也应该显示按钮和浮窗，就像AI
  // 协作按钮一样」。三页都在、换页不卸那几条在 `float-cross-page.test.tsx`。
  it("故事计划页上也有（跨页，同协作按钮）", () => {
    openWrite("plan");
    expect(screen.getByRole("button", { name: "浮窗" })).toBeVisible();
  });

  // ~~「离这一页左栏 24px（创作页是左边章树，多宽就从哪算起）、底边在协作栏之上 24px」~~——作者 10-11：「浮窗那个action button，默认初始化
  // 位置在界面左下角吧，现在在正文区域左下角还是有点遮挡，应默认移动到左侧栏左下角」。
  it("没拖过时在窗口左下角：离窗口左边 24px、离窗口底 24px（不看左栏多宽、不垫协作栏）", () => {
    openWrite();
    expect(launcherRoot().style.left).toBe("24px");
    expect(launcherRoot().style.bottom).toBe("24px");
    // 章树拖宽了也不动。
    act(() => setAppearance({ leftWidth: 300 }));
    expect(launcherRoot().style.left).toBe("24px");
    expect(launcherRoot().style.bottom).toBe("24px");
  });
});

describe("窗口列表", () => {
  it("没有窗口时只有「新建窗口」；悬停出来，离开一小会儿才收起；中途回来不收", () => {
    vi.useFakeTimers();
    renderFloat();
    expect(list()).toBeNull();
    hover();
    expect(list()).not.toBeNull();
    expect(rows()).toEqual([]);
    expect(within(list()!).getAllByRole("button").map((button) => button.textContent)).toEqual(["+新建窗口"]);
    expect(launcher()).toHaveAttribute("aria-expanded", "true");

    // 从按钮挪去列表的路上擦出去一下：没到时间就回来了，列表不收。
    unhover();
    act(() => vi.advanceTimersByTime(100));
    expect(list()).not.toBeNull();
    hover();
    act(() => vi.advanceTimersByTime(1000));
    expect(list()).not.toBeNull();

    // 真离开了：一小会儿之后收起。
    unhover();
    act(() => vi.advanceTimersByTime(300));
    expect(list()).toBeNull();
    expect(launcher()).toHaveAttribute("aria-expanded", "false");
  });

  it("Esc 收起；点按钮 = 开 / 收；点外面收起；键盘 Tab 到按钮也出来", () => {
    renderFloat();
    hover();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(list()).toBeNull();
    unhover();

    fireEvent.click(launcher());
    expect(list()).not.toBeNull();
    fireEvent.click(launcher());
    expect(list()).toBeNull();

    fireEvent.click(launcher());
    fireEvent.pointerDown(document.body);
    expect(list()).toBeNull();

    act(() => launcher().focus());
    expect(list()).not.toBeNull();
    // 焦点在列表里按 Esc：收起，焦点回到按钮，**不因为这一下又开起来**。
    act(() => within(list()!).getByRole("button", { name: /新建窗口/ }).focus());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(launcher());
  });

  it("触控的「悬停」不算：一点就开，不是开了又关", () => {
    renderFloat();
    fireEvent.pointerEnter(launcherRoot(), { pointerType: "touch" });
    expect(list()).toBeNull();
    fireEvent.click(launcher());
    expect(list()).not.toBeNull();
  });

  it("每一行 `(标签页数) 当前标签页的标题` + 两颗按钮，最下面固定一行「新建窗口」", () => {
    renderFloat();
    const first = createFromList();
    createFromList();
    fireEvent.click(within(first).getByRole("button", { name: "新标签页" }));
    hover();
    expect(rows().map(rowLabel)).toEqual([`(2) ${NEW_TAB_TITLE}`, `(1) ${NEW_TAB_TITLE}`]);
    for (const row of rows()) {
      const buttons = within(row).getAllByRole("button");
      expect(buttons.slice(1).map((button) => button.getAttribute("aria-label"))).toEqual(["最小化", "关闭"]);
    }
    const all = [...list()!.querySelectorAll("button")];
    expect(all.at(-1)).toHaveAttribute("data-float-new");
    expect(all.at(-1)?.textContent).toBe("+新建窗口");
  });

  /*
    层级（CONTROL 09-30，`layers.ts`）：浮窗压在这颗按钮上面，但在它弹出来的列表下面。按钮那一格是 `fixed`、自成层叠上下文，列表长在
    它里面跑不出它那一档，所以列表开着时整颗抬到 `popup`，收了落回 `dock`。真浏览器里「那一点上是谁」在 `e2e/float-layers.spec.ts`。
  */
  it("层级：浮窗那一层是 `float`；按钮平时 `dock`（在浮窗底下），列表开着时整颗抬到 `popup`（压着浮窗），收了落回去", () => {
    vi.useFakeTimers();
    renderFloat();
    const layer = document.querySelector<HTMLElement>("[data-float-layer]")!;
    expect(layer.classList.contains(LAYER.float)).toBe(true);
    const tier = () => [LAYER.dock, LAYER.popup].filter((token) => launcherRoot().classList.contains(token));
    expect(tier()).toEqual([LAYER.dock]);
    hover();
    expect(list()).not.toBeNull();
    expect(tier()).toEqual([LAYER.popup]);
    unhover();
    act(() => vi.advanceTimersByTime(300));
    expect(list()).toBeNull();
    expect(tier()).toEqual([LAYER.dock]);
    // 键盘 Tab 到按钮也开列表，也抬上来；Esc 收起就落回去。
    fireEvent.focus(launcher());
    expect(list()).not.toBeNull();
    expect(tier()).toEqual([LAYER.popup]);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(list()).toBeNull();
    expect(tier()).toEqual([LAYER.dock]);
  });
});

describe("浮窗", () => {
  it("新建：默认可视区域宽、高各 1/5（两种可视区域各一次），开着、在正中", () => {
    renderFloat();
    const wide = createFromList();
    expect(rectOf(wide)).toEqual({ left: (1440 - 288) / 2, top: (900 - 180) / 2, width: 288, height: 180 });
    expect(openFrames()).toEqual([wide]);
    cleanup();
    window.localStorage.removeItem(FLOAT_LAYOUT_KEY);
    reloadFloatLayoutStore();
    setViewport(1920, 1080);
    renderFloat();
    const bigger = createFromList();
    expect(rectOf(bigger)).toMatchObject({ width: 384, height: 216 });
  });

  it("新建两个不完全重叠；点下面那个（窗口里任何一处）它就到最上层", () => {
    renderFloat();
    const a = createFromList();
    const b = createFromList();
    expect([rectOf(a).left, rectOf(a).top]).not.toEqual([rectOf(b).left, rectOf(b).top]);
    expect(stackOf(b)).toBeGreaterThan(stackOf(a));
    fireEvent.pointerDown(a.querySelector("[data-float-body]")!);
    expect(stackOf(a)).toBeGreaterThan(stackOf(b));
    fireEvent.pointerDown(b.querySelector("[data-float-tabstrip]")!);
    expect(stackOf(b)).toBeGreaterThan(stackOf(a));
  });

  it("最小化 → 列表那一行换成「放大」；点这一行 → 打开、在原处、到最上层、亮一下；关闭 → 列表少一行", () => {
    renderFloat();
    const a = createFromList();
    const b = createFromList();
    const aId = a.dataset.floatWindow!;
    // 先挪个地方：点回来要在挪过的这里，不是新建时那一处。
    drag(a.querySelector("[data-float-drag]")!, { x: 800, y: 377 }, { x: 900, y: 200 });
    const moved = rectOf(frameById(aId));
    expect(moved).toMatchObject({ left: 576 + 100, top: 360 - 177 });

    fireEvent.click(within(a).getByRole("button", { name: "最小化" }));
    expect(frameById(aId)).not.toBeVisible();
    hover();
    const row = rows().find((one) => one.dataset.floatRow === aId)!;
    expect(row).toHaveAttribute("data-minimized");
    expect(within(row).queryByRole("button", { name: "最小化" })).toBeNull();
    expect(within(row).getByRole("button", { name: "放大" })).toBeInTheDocument();

    fireEvent.click(row.querySelector("[data-float-row-main]")!);
    expect(frameById(aId)).toBeVisible();
    expect(rectOf(frameById(aId))).toEqual(moved);
    expect(stackOf(frameById(aId))).toBeGreaterThan(stackOf(b));
    expect(frameById(aId)).toHaveAttribute("data-flash");

    hover();
    const again = rows().find((one) => one.dataset.floatRow === aId)!;
    expect(within(again).getByRole("button", { name: "最小化" })).toBeInTheDocument();
    // 列表上那颗「最小化」/「放大」自己也管用。
    fireEvent.click(within(again).getByRole("button", { name: "最小化" }));
    expect(frameById(aId)).not.toBeVisible();
    fireEvent.click(within(rows().find((one) => one.dataset.floatRow === aId)!).getByRole("button", { name: "放大" }));
    expect(frameById(aId)).toBeVisible();
    expect(rectOf(frameById(aId))).toEqual(moved);

    fireEvent.click(within(rows().find((one) => one.dataset.floatRow === aId)!).getByRole("button", { name: "关闭" }));
    expect(rows()).toHaveLength(1);
    expect(frames()).toEqual([b]);
  });

  it("窗口左上的「关闭」：窗口连同所有标签页一起没了", () => {
    renderFloat();
    const a = createFromList();
    fireEvent.click(within(a).getByRole("button", { name: "新标签页" }));
    fireEvent.click(within(a).getByRole("button", { name: "关闭窗口" }));
    expect(frames()).toEqual([]);
    hover();
    expect(rows()).toEqual([]);
  });

  it("标签页：「+」开新的并切过去、点切换、关一个、关最后一个 = 关窗口；列表里的 (n) 和标题跟着变", () => {
    renderFloat();
    const a = createFromList();
    const plus = within(a).getByRole("button", { name: "新标签页" });
    fireEvent.click(plus);
    fireEvent.click(plus);
    const tabs = within(a).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([NEW_TAB_TITLE, NEW_TAB_TITLE, NEW_TAB_TITLE]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);
    hover();
    expect(rows().map(rowLabel)).toEqual([`(3) ${NEW_TAB_TITLE}`]);
    unhover();

    fireEvent.click(tabs[0]);
    expect(within(a).getAllByRole("tab").map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    // 标签条里按下就切（同 Chrome），不必等松手。
    fireEvent.pointerDown(tabsOf(a)[1], { pointerId: 3, button: 0, clientX: 700, clientY: 377 });
    fireEvent.pointerUp(window, { pointerId: 3, clientX: 700, clientY: 377 });
    expect(within(a).getAllByRole("tab")[1]).toHaveAttribute("aria-selected", "true");

    fireEvent.click(within(tabsOf(a)[1]).getByRole("button", { name: "关闭标签页" }));
    expect(tabsOf(a)).toHaveLength(2);
    hover();
    expect(rows().map(rowLabel)).toEqual([`(2) ${NEW_TAB_TITLE}`]);
    // 列表那一行印的是当前那个标签页的名字。
    const selected = within(a).getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true");
    expect(rows()[0].querySelector("[data-float-row-title]")?.textContent).toBe(selected?.textContent);

    fireEvent.click(within(tabsOf(a)[0]).getByRole("button", { name: "关闭标签页" }));
    expect(rows().map(rowLabel)).toEqual([`(1) ${NEW_TAB_TITLE}`]);
    fireEvent.click(within(tabsOf(a)[0]).getByRole("button", { name: "关闭标签页" }));
    expect(frames()).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("拖一个标签出标签条：多一个窗口、里面是那个标签、大小同原窗口、原窗口少一个；拖的路上有虚线框", () => {
    renderFloat();
    const a = createFromList();
    const aId = a.dataset.floatWindow!;
    // 先把原窗口改个大小：新窗口要「同原来那个」，不是默认大小碰巧一样。
    drag(a.querySelector('[data-float-resize="bottom-right"]')!, { x: 864, y: 540 }, { x: 944, y: 600 });
    const size = rectOf(frameById(aId));
    expect(size).toMatchObject({ width: 368, height: 240 });
    fireEvent.click(within(a).getByRole("button", { name: "新标签页" }));
    const dragged = tabsOf(a)[1].dataset.floatTab!;
    const kept = tabsOf(a)[0].dataset.floatTab!;

    let ghost: Element | null = null;
    drag(tabsOf(a)[1], { x: 740, y: 377 }, { x: 900, y: 560 }, () => {
      ghost = document.querySelector("[data-float-ghost]");
    });
    expect(ghost).not.toBeNull();
    expect(document.querySelector("[data-float-ghost]")).toBeNull();

    expect(frames()).toHaveLength(2);
    expect(tabsOf(frameById(aId)).map((tab) => tab.dataset.floatTab)).toEqual([kept]);
    const fresh = frames().find((frame) => frame.dataset.floatWindow !== aId)!;
    expect(tabsOf(fresh).map((tab) => tab.dataset.floatTab)).toEqual([dragged]);
    expect(rectOf(fresh)).toMatchObject({ width: size.width, height: size.height });
    expect(stackOf(fresh)).toBeGreaterThan(stackOf(frameById(aId)));
    // 落在松手的地方：那个标签页摆回指针底下——标签条竖着对准指针，指针落在第一个标签页那一格里。
    const landed = rectOf(fresh);
    expect(landed.top + FLOAT_TAB_STRIP_HEIGHT / 2).toBe(560);
    expect(landed.left + FLOAT_TABS_OFFSET).toBeLessThanOrEqual(900);
    expect(landed.left + FLOAT_TABS_OFFSET + 150).toBeGreaterThanOrEqual(900);
  });

  it("拖标签在条里没拖远（没出标签条）：不拆", () => {
    renderFloat();
    const a = createFromList();
    fireEvent.click(within(a).getByRole("button", { name: "新标签页" }));
    drag(tabsOf(a)[1], { x: 740, y: 377 }, { x: 790, y: 385 });
    expect(frames()).toHaveLength(1);
    expect(tabsOf(a)).toHaveLength(2);
  });

  it("窗口只剩一个标签页时拖它 = 拖整个窗口：窗口数不变、还是那个窗口、挪了", () => {
    renderFloat();
    const a = createFromList();
    const aId = a.dataset.floatWindow!;
    const before = rectOf(a);
    drag(tabsOf(a)[0], { x: 640, y: 377 }, { x: 740, y: 677 });
    expect(frames()).toHaveLength(1);
    expect(frames()[0].dataset.floatWindow).toBe(aId);
    expect(tabsOf(frames()[0])).toHaveLength(1);
    expect(rectOf(frames()[0])).toEqual({ ...before, left: before.left + 100, top: before.top + 300 });
  });

  it("只有标签条的空白处拖得动位置；窗口正文空白处拖不动；拖的时候不选字、不抢光标", () => {
    renderFloat();
    const a = createFromList();
    const before = rectOf(a);
    drag(a.querySelector("[data-float-body]")!, { x: 700, y: 450 }, { x: 800, y: 500 });
    expect(rectOf(a)).toEqual(before);

    const blank = a.querySelector("[data-float-drag]")!;
    // 按下去不挪焦点、不开始选字：正文里的光标还在原处。
    expect(fireEvent.mouseDown(blank)).toBe(false);
    let selectDuringDrag = "";
    drag(blank, { x: 820, y: 377 }, { x: 900, y: 427 }, () => {
      selectDuringDrag = document.body.style.userSelect;
    });
    expect(selectDuringDrag).toBe("none");
    expect(document.body.style.userSelect).toBe("");
    expect(rectOf(a)).toEqual({ ...before, left: before.left + 80, top: before.top + 50 });
  });

  it("拖出可视区域夹回来；可视区域变小，窗口先夹大小再夹位置", () => {
    renderFloat();
    const a = createFromList();
    drag(a.querySelector("[data-float-drag]")!, { x: 820, y: 377 }, { x: 99999, y: 99999 });
    expect(rectOf(a)).toEqual({ left: 1440 - FLOAT_EDGE - 288, top: 900 - FLOAT_EDGE - 180, width: 288, height: 180 });
    drag(a.querySelector("[data-float-drag]")!, { x: 1300, y: 720 }, { x: -99999, y: -99999 });
    expect(rectOf(a)).toMatchObject({ left: FLOAT_EDGE, top: FLOAT_EDGE });
    drag(a.querySelector("[data-float-drag]")!, { x: 200, y: 30 }, { x: 99999, y: 99999 });

    // 可视区域变小：大小还放得下 → 只把位置夹回来。
    setViewport(800, 500);
    expect(rectOf(a)).toEqual({ left: 800 - FLOAT_EDGE - 288, top: 500 - FLOAT_EDGE - 180, width: 288, height: 180 });
    // 再小到连大小都放不下 → 先夹大小（到「可视区域减边距」），再夹位置。
    setViewport(300, 200);
    expect(rectOf(a)).toEqual({ left: FLOAT_EDGE, top: FLOAT_EDGE, width: 300 - 2 * FLOAT_EDGE, height: 200 - 2 * FLOAT_EDGE });
  });

  it("缩放：拖右下角 / 左边 / 上边改大小；太大停在「可视区域减边距」，太小停在最小值", () => {
    renderFloat();
    const a = createFromList();
    const handle = (key: string) => a.querySelector(`[data-float-resize="${key}"]`)!;
    expect(
      ["top", "bottom", "left", "right", "top-left", "top-right", "bottom-left", "bottom-right"].map(
        (key) => (handle(key) as HTMLElement).style.cursor,
      ),
    ).toEqual(["ns-resize", "ns-resize", "ew-resize", "ew-resize", "nwse-resize", "nesw-resize", "nesw-resize", "nwse-resize"]);

    drag(handle("bottom-right"), { x: 864, y: 540 }, { x: 914, y: 580 });
    expect(rectOf(a)).toEqual({ left: 576, top: 360, width: 338, height: 220 });
    drag(handle("left"), { x: 576, y: 450 }, { x: 526, y: 450 });
    expect(rectOf(a)).toEqual({ left: 526, top: 360, width: 388, height: 220 });
    drag(handle("top"), { x: 700, y: 360 }, { x: 700, y: 300 });
    expect(rectOf(a)).toEqual({ left: 526, top: 300, width: 388, height: 280 });

    drag(handle("top-left"), { x: 526, y: 300 }, { x: -99999, y: -99999 });
    drag(handle("bottom-right"), { x: 1000, y: 600 }, { x: 99999, y: 99999 });
    expect(rectOf(a)).toEqual({ left: FLOAT_EDGE, top: FLOAT_EDGE, width: 1440 - 2 * FLOAT_EDGE, height: 900 - 2 * FLOAT_EDGE });

    drag(handle("bottom-right"), { x: 1400, y: 880 }, { x: -99999, y: -99999 });
    expect(rectOf(a)).toMatchObject({ width: FLOAT_MIN_WIDTH, height: FLOAT_MIN_HEIGHT });
  });

  /**
   * ~~「作用在整个窗口那一层」~~——作者 09-29：文字的衰减是背景的一半（滑条 s → 外壳 s、文字 (1+s)/2，`floatOpacities`）。判据跟着改：
   * 问的是**实际显示出来的**不透明度——沿父链把每一层的 opacity 乘起来（`var(...)` 就地解析），外壳那几块 = s、文字那几块 = (1+s)/2；
   * 窗口那一层自己不挂 opacity（挂了就乘到文字上，文字比 (1+s)/2 更淡），底色 / 描边跟着 s。
   */
  it("透明度：默认 100%；最左 10%；外壳（底色、描边、标签条、按钮）按滑条，文字（卡片区、侧栏）衰减一半、不和外壳相乘；读屏说得出「透明度 xx%」", () => {
    renderFloat();
    const a = createFromList();
    const slider = within(a).getByRole("slider", { name: "透明度" });
    expect(slider).toHaveValue("100");
    expect(slider).toHaveAttribute("aria-valuetext", "透明度 100%");
    const shellParts = () =>
      [...a.querySelectorAll<HTMLElement>("[data-float-tabstrip], [data-float-card-bar], [data-float-slider-row]")];
    // 文字那几块：空白标签页上那一行字（卡片区）、目录里的一行（侧栏；新窗口的空白标签页目录是开着的）。
    const textParts = () => [
      a.querySelector<HTMLElement>("[data-float-blank] p")!,
      a.querySelector<HTMLElement>("[data-float-sidebar] [data-row-id]")!,
    ];
    const check = (s: number) => {
      expect(a.style.opacity, "窗口那一层自己挂了 opacity（会乘到文字上）").toBe("");
      expect(colorOf(a.style.background)).toEqual({ rgb: "255,255,255", alpha: s });
      expect(colorOf(a.style.borderColor)).toEqual({ rgb: "219,208,194", alpha: s });
      expect(shellParts()).toHaveLength(3);
      for (const part of shellParts()) expect(effectiveOpacity(part)).toBeCloseTo(s, 6);
      for (const part of textParts()) expect(effectiveOpacity(part)).toBeCloseTo((1 + s) / 2, 6);
    };
    check(1);

    fireEvent.change(slider, { target: { value: "80" } });
    expect(slider).toHaveAttribute("aria-valuetext", "透明度 80%");
    // 作者举的那个例子：滑到 80%，背景 80%、正文 90%。
    check(0.8);
    expect(effectiveOpacity(textParts()[0])).toBeCloseTo(0.9, 6);

    fireEvent.change(slider, { target: { value: "55" } });
    expect(slider).toHaveAttribute("aria-valuetext", "透明度 55%");
    check(0.55);

    // 拖到最左：停在 10%，不是 0（0 就找不回来了）；文字这时是 0.55。
    expect(slider).toHaveAttribute("min", "10");
    fireEvent.change(slider, { target: { value: "0" } });
    expect(slider).toHaveAttribute("aria-valuetext", "透明度 10%");
    check(0.1);
    expect(effectiveOpacity(textParts()[1])).toBeCloseTo(0.55, 6);
    // 透明时照样能拖、能调回来。
    drag(a.querySelector("[data-float-drag]")!, { x: 820, y: 377 }, { x: 830, y: 387 });
    expect(rectOf(a)).toMatchObject({ left: 586, top: 370 });
    fireEvent.change(slider, { target: { value: "100" } });
    check(1);
  });
});

describe("记忆（只在 localStorage）", () => {
  it("改完位置 / 大小 / 透明度 / 标签 → 刷新：都在列表里、都是最小化；点开和刷新前一样", () => {
    const view = renderFloat();
    const a = createFromList();
    const b = createFromList();
    drag(a.querySelector("[data-float-drag]")!, { x: 820, y: 377 }, { x: 700, y: 250 });
    drag(a.querySelector('[data-float-resize="bottom-right"]')!, { x: 700, y: 400 }, { x: 760, y: 450 });
    fireEvent.change(within(a).getByRole("slider", { name: "透明度" }), { target: { value: "40" } });
    fireEvent.click(within(b).getByRole("button", { name: "新标签页" }));
    fireEvent.click(within(b).getByRole("button", { name: "新标签页" }));
    fireEvent.click(within(b).getAllByRole("tab")[1]);
    fireEvent.pointerDown(a.querySelector("[data-float-body]")!);
    const snapshot = (frame: HTMLElement) => ({
      id: frame.dataset.floatWindow,
      rect: rectOf(frame),
      opacity: frame.style.getPropertyValue("--float-shell"),
      tabs: tabsOf(frame).map((tab) => tab.dataset.floatTab),
      selected: within(frame).getAllByRole("tab").map((tab) => tab.getAttribute("aria-selected")),
      stack: stackOf(frame),
    });
    const before = [snapshot(a), snapshot(b)];
    expect(before[0].stack).toBeGreaterThan(before[1].stack);

    // 刷新：卸掉、忘掉内存里那一份（localStorage 不抹），再挂回来。
    view.unmount();
    reloadFloatLayoutStore();
    renderFloat();
    expect(openFrames()).toEqual([]);
    hover();
    expect(rows()).toHaveLength(2);
    expect(rows().every((row) => row.hasAttribute("data-minimized"))).toBe(true);
    expect(rows().map(rowLabel)).toEqual([`(1) ${NEW_TAB_TITLE}`, `(3) ${NEW_TAB_TITLE}`]);

    // 先点开下面那个（b），再点开 a：上下层照点开的先后。位置、大小、透明度、标签照刷新前。
    fireEvent.click(rows()[1].querySelector("[data-float-row-main]")!);
    hover();
    fireEvent.click(rows()[0].querySelector("[data-float-row-main]")!);
    const after = [snapshot(frameById(before[0].id!)), snapshot(frameById(before[1].id!))];
    expect(after.map(({ stack: _stack, ...rest }) => rest)).toEqual(before.map(({ stack: _stack, ...rest }) => rest));
  });

  it("刷新时记下的位置大小先夹进这一刻的可视区域", () => {
    const view = renderFloat();
    const a = createFromList();
    drag(a.querySelector("[data-float-drag]")!, { x: 820, y: 377 }, { x: 99999, y: 99999 });
    view.unmount();
    reloadFloatLayoutStore();
    setViewport(800, 500);
    renderFloat();
    hover();
    fireEvent.click(rows()[0].querySelector("[data-float-row-main]")!);
    const rect = rectOf(frames()[0]);
    expect(rect.left + rect.width).toBeLessThanOrEqual(800 - FLOAT_EDGE);
    expect(rect.top + rect.height).toBeLessThanOrEqual(500 - FLOAT_EDGE);
  });

  it("localStorage 被清掉 / 写坏 / 取用就抛：列表只剩「新建窗口」，不报错，照样能用", () => {
    /*
      「不报错」要单独问：读的时候抛了，React 会把这一次渲染整个重来一遍，第二遍 store 已经记着「读过了」、拿到空的，屏幕照样对——
      列表对不等于没崩过。所以把这一路上冒到 window 上的错、打到 console.error 的都收着，最后要是空的。
    */
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.error ?? event.message);
    window.addEventListener("error", onError);
    const consoleError = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    try {
      corruptedStorageRoundTrip();
    } finally {
      window.removeEventListener("error", onError);
      consoleError.mockRestore();
    }
    expect(errors).toEqual([]);
  });

  function corruptedStorageRoundTrip() {
    const view = renderFloat();
    createFromList();
    view.unmount();

    window.localStorage.removeItem(FLOAT_LAYOUT_KEY);
    reloadFloatLayoutStore();
    const cleared = renderFloat();
    hover();
    expect(rows()).toEqual([]);
    cleared.unmount();

    for (const broken of ["{坏了", "null", "[]", '{"v":1,"windows":"nope"}', '{"v":1,"windows":[{"id":1}]}']) {
      window.localStorage.setItem(FLOAT_LAYOUT_KEY, broken);
      reloadFloatLayoutStore();
      const again = renderFloat();
      hover();
      expect(rows(), broken).toEqual([]);
      expect(within(list()!).getByRole("button", { name: /新建窗口/ })).toBeInTheDocument();
      again.unmount();
    }

    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      reloadFloatLayoutStore();
      renderFloat();
      hover();
      expect(rows()).toEqual([]);
      const made = createFromList();
      expect(made).toBeVisible();
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  }

  it("一个请求都不发：布局不写后端、不写配置文件，只写 localStorage 那一格", async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockClear();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    renderFloat();
    const a = createFromList();
    fireEvent.click(within(a).getByRole("button", { name: "新标签页" }));
    drag(tabsOf(a)[1], { x: 740, y: 377 }, { x: 900, y: 700 });
    drag(a.querySelector("[data-float-drag]")!, { x: 820, y: 377 }, { x: 700, y: 300 });
    fireEvent.change(within(a).getByRole("slider", { name: "透明度" }), { target: { value: "30" } });
    fireEvent.click(within(a).getByRole("button", { name: "最小化" }));
    await waitFor(() => expect(setItem).toHaveBeenCalled());
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(new Set(setItem.mock.calls.map(([key]) => key))).toEqual(new Set([FLOAT_LAYOUT_KEY]));
    setItem.mockRestore();
  });
});
