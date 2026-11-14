import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_APPEARANCE,
  defaultSwappedRightWidth,
  effectiveRightWidth,
  getAppearance,
  reloadAppearanceStore,
  setAppearance,
} from "../appearance";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { PANE_RIGHT_WIDTH_VAR } from "./paneSwap";
import { VariantA } from "./VariantA";
import { railButton, railLabel } from "./railTestKit";

/**
 * 协作栏和中间那一块交换位置（作者 2026-10-01：「移动到侧边协作栏与中心正文区域的边界线时，除了可以移动，中部再添加一个交换icon按钮，
 * 点击后侧边协作栏与中心区域交换位置……交换后移动到同样的边界线上点击交换按钮还能交换回去」）。摆法在 `paneSwap.ts`，按钮在
 * `ResizeHandle.tsx` 的 `CollabBoundary`。
 *
 * **jsdom 能问的是结构**：那颗按钮看不看得见（行内 `opacity`）、一行里谁排第几（创作页：flex 的 `order`；故事计划 / 世界观总览：网格
 * 里认哪一格）、谁的宽度从哪来（行内 `width` / `flex` / 那个 CSS 变量）、设置里记下没有。真的量「协作栏落在中间、比右边那一块宽」
 * 只有真浏览器量得出（`e2e/pane-swap.spec.ts`）。
 *
 * 「排第几」按 `order` 排、`order` 一样按 DOM 先后——就是浏览器摆 flex 子项的规矩。**DOM 次序本身换前换后一个节点都不动**（这一条
 * 也钉住：挪节点会丢正文的光标、选区和每个滚动区的位置，见 `paneSwap.ts`）。
 *
 * 换没换右边那一格各记一个宽度（`rightWidth` / `rightWidthSwapped`，CONTROL 2026-10-01 返修）：换过去默认是窗口一半（这里窗口 1600，
 * 就是 800），拖了记 `rightWidthSwapped`，换回来 `rightWidth` 原样。
 */

function mount(surface: "write" | "plan" | "world") {
  render(
    <SessionProvider work={work} initialSurface={surface}>
      <VariantA />
    </SessionProvider>,
  );
}

function collab(): HTMLElement {
  return screen.getByRole("complementary", { name: "统一侧边栏" });
}

function boundary(): HTMLElement {
  const found = collab().querySelector<HTMLElement>("[data-collab-boundary]");
  if (found === null) throw new Error("协作栏那条分界线不在");
  return found;
}

function separator(): HTMLElement {
  return screen.getByRole("separator", { name: "调整右侧栏宽度" });
}

/** 那颗交换按钮。一直在 DOM 里（键盘两个方向都停得上去），看不看得见另说。 */
function swapButton(): HTMLElement {
  return screen.getByRole("button", { name: /^把协作栏换(到中间|回右边)$/ });
}

/** 创作页正文那一列。 */
function writeColumn(): HTMLElement {
  const main = screen.getByRole("textbox", { name: "章节正文" }).closest("main");
  if (main === null) throw new Error("正文那一列不在");
  return main;
}

/** 一行里眼睛看到的先后：按 `order` 排，一样的按 DOM 先后（浏览器摆 flex 子项就是这么摆的）。 */
function visualOrder(row: HTMLElement): HTMLElement[] {
  return [...row.children]
    .filter((child): child is HTMLElement => child instanceof HTMLElement)
    .map((child, index) => ({ child, index, order: Number(child.style.order || "0") }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map(({ child }) => child);
}

/** 这一格占「剩下那一大块」：`flex-grow` 是 1，没有定死的宽度。 */
function takesTheRest(node: HTMLElement) {
  expect(node.style.flexGrow).toBe("1");
  expect(node.style.width).toBe("");
}

/** 三页外面那一层（`CollabDock` 的根）上写着的「右边那一格多宽」。 */
function rightVar(node: HTMLElement): string {
  const root = node.closest<HTMLElement>("[data-collab-dock-root]");
  expect(root, "这一格不在三页外面那一层里").not.toBeNull();
  return root!.style.getPropertyValue(PANE_RIGHT_WIDTH_VAR);
}

/**
 * 创作页这一格是右边那一格：不长也不缩，宽度引用那个 CSS 变量（`paneSwap.ts`「右边那一格的宽度走 CSS 变量」），变量是此刻按窗口夹过的
 * 右栏宽——换过时是 `rightWidthSwapped`（没拖过就是默认那一半）。
 */
function isRightWidth(node: HTMLElement, expected = effectiveRightWidth(getAppearance(), 1600)) {
  expect(node.style.width).toBe(`var(${PANE_RIGHT_WIDTH_VAR}, 50vw)`);
  expect(rightVar(node)).toBe(`${expected}px`);
  expect(node.style.flexGrow).toBe("0");
  expect(node.style.flexShrink).toBe("0");
}

/** jsdom 里没有 `setPointerCapture`，补空的（同 `appearance.test.tsx`）。 */
function stubPointerCapture() {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  const held = {
    set: proto.setPointerCapture,
    has: proto.hasPointerCapture,
    release: proto.releasePointerCapture,
  };
  proto.setPointerCapture = () => undefined;
  proto.hasPointerCapture = () => true;
  proto.releasePointerCapture = () => undefined;
  return () => {
    proto.setPointerCapture = held.set;
    proto.hasPointerCapture = held.has;
    proto.releasePointerCapture = held.release;
  };
}

const innerWidth = window.innerWidth;
beforeEach(() => {
  // 232 + 316 + 正文那条 520 的底线是 1068，jsdom 默认 1024 一上来就在「挤」的状态里，拖动会被底线吃掉（同 `appearance.test.tsx`）。
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
});
afterEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth });
});

describe("分界线上那颗交换按钮", () => {
  it("指到线上才看得见、指得着；离开就藏起来、不挡指针", () => {
    mount("write");
    const button = swapButton();
    expect(button).not.toBeVisible();
    expect(button.style.pointerEvents).toBe("none");

    fireEvent.pointerEnter(boundary());
    expect(button).toBeVisible();
    expect(button.style.pointerEvents).toBe("auto");
    expect(button).toHaveAccessibleName("把协作栏换到中间");

    fireEvent.pointerLeave(boundary());
    expect(button).not.toBeVisible();
    expect(button.style.pointerEvents).toBe("none");
  });

  it("点一下：协作栏排到中间那一格、占剩下那一大块，正文那一列排到右边、宽度是换过时那一个（默认窗口一半）；设置里记下了；再点换回来、没换时的宽度原样", () => {
    setAppearance({ rightWidth: 360 });
    mount("write");
    const column = writeColumn();
    const side = collab();
    const row = column.parentElement!;
    expect(side.parentElement).toBe(row);
    const domBefore = [...row.children];

    // 起点：正文那一列在中间、占剩下的；协作栏在右边、360 宽。~~正文那一列排第二（第一是章树）~~：作者 11-14 批的左侧导航，章树住进了常驻的列表栏，
    // 不在这一行里，正文那一列排第一。
    expect(row.contains(document.querySelector("aside[data-float-rail]"))).toBe(false);
    expect(visualOrder(row).indexOf(column)).toBe(0);
    expect(visualOrder(row).at(-1)).toBe(side);
    expect(side.style.width).toBe("360px");
    expect(column.style.width).toBe("");

    fireEvent.pointerEnter(boundary());
    fireEvent.click(swapButton(), { detail: 1 });

    expect(getAppearance().panesSwapped).toBe(true);
    // ~~左栏（章树）照旧第一，协作栏第二~~，协作栏第一（章树在列表栏里，不在这一行），正文那一列最后。
    const order = visualOrder(row);
    expect(order.indexOf(side)).toBe(0);
    expect(order.at(-1)).toBe(column);
    // 宽度跟着位置走，不跟着内容走：协作栏占剩下那一大块，正文那一列是右边那一格——换过时那一个宽，不是没换时的 360。
    takesTheRest(side);
    isRightWidth(column, defaultSwappedRightWidth(1600));
    expect(defaultSwappedRightWidth(1600)).toBe(800);
    expect(getAppearance().rightWidth).toBe(360);
    expect(getAppearance().rightWidthSwapped).toBeNull();
    // DOM 一个节点都没挪。
    expect([...row.children]).toEqual(domBefore);
    // 鼠标还没动，按钮还亮着（线跟着右边那一格挪了位置，鼠标一动离开就藏），说的是这一下会怎样。
    expect(swapButton()).toBeVisible();
    expect(swapButton()).toHaveAccessibleName("把协作栏换回右边");

    fireEvent.click(swapButton(), { detail: 1 });
    expect(getAppearance().panesSwapped).toBe(false);
    expect(visualOrder(row).indexOf(column)).toBe(0);
    expect(visualOrder(row).at(-1)).toBe(side);
    expect(side.style.width).toBe("360px");
    expect(column.style.width).toBe("");
    expect(column.style.order).toBe("");
  });

  it("刷新之后还在换过去的样子：记的是程序设置那一份，不是这一次打开", () => {
    mount("write");
    fireEvent.pointerEnter(boundary());
    fireEvent.click(swapButton(), { detail: 1 });
    expect(getAppearance().panesSwapped).toBe(true);

    // 刷新 = 内存里那一份忘掉、从 localStorage 重读（只看内存的话，没存下去也照样对）。
    act(() => reloadAppearanceStore());
    expect(getAppearance().panesSwapped).toBe(true);
    const column = writeColumn();
    expect(visualOrder(column.parentElement!).at(-1)).toBe(column);
    isRightWidth(column, 800);
    expect(swapButton()).toHaveAccessibleName("把协作栏换回右边");
  });

  it("键盘：焦点落到线上按钮现身；回车（原生按钮的那一下 click，detail 为 0）换过去，焦点和按钮都还在，再按一次换回来", () => {
    mount("write");
    act(() => separator().focus());
    expect(swapButton()).toBeVisible();

    act(() => swapButton().focus());
    expect(swapButton()).toBeVisible();
    fireEvent.click(swapButton(), { detail: 0 });
    expect(getAppearance().panesSwapped).toBe(true);
    expect(document.activeElement).toBe(swapButton());
    expect(swapButton()).toBeVisible();
    expect(swapButton()).toHaveAccessibleName("把协作栏换回右边");

    fireEvent.click(swapButton(), { detail: 0 });
    expect(getAppearance().panesSwapped).toBe(false);

    // 焦点离开这条线：按钮藏回去。
    act(() => swapButton().blur());
    expect(swapButton()).not.toBeVisible();
  });

  it("鼠标按下带来的焦点不算：按住线拖完松手，指针一走按钮就藏，不一直挂着", () => {
    const undo = stubPointerCapture();
    mount("write");
    fireEvent.pointerEnter(boundary());
    fireEvent.pointerDown(separator(), { button: 0, clientX: 500, pointerId: 1 });
    act(() => separator().focus());
    fireEvent.pointerUp(separator(), { pointerId: 1 });
    fireEvent.pointerLeave(boundary());
    expect(document.activeElement).toBe(separator());
    expect(swapButton()).not.toBeVisible();
    undo();
  });

  /*
    ~~「按在按钮上不起拖」~~：作者 2026-10-20 改成按住按钮也能拖（「是对方理解有误，以为应该拖住按钮。你应该改成按住按钮也能拖动」）。
    这一条原来按在按钮上挪 40、断宽度不变 / `<body>` 不写；现在挪过 4px（横竖合起来）就是拖线，没挪过松手照旧是点击。
  */
  it("按在按钮上挪过 4px（横竖合起来）就是拖线：宽度跟手、`<body>` 上那两笔、松手不交换；没挪过 4px 松手是点击、照旧交换；按在线上其它地方照旧拖（换没换都是往右拖变窄）；换过时两处拖的都是换过时那一个宽度，刷新还在，换回来没换时的原样", () => {
    const undo = stubPointerCapture();
    mount("write");
    fireEvent.pointerEnter(boundary());
    const D = DEFAULT_APPEARANCE.rightWidth;

    // 按在按钮上，横着挪正好 4px：还不算拖——宽度不动、`<body>` 不动、按钮的光标照旧。
    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(swapButton(), { clientX: 504, clientY: 300, pointerId: 1 });
    expect(getAppearance().rightWidth).toBe(D);
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    expect(swapButton().style.cursor).toBe("");
    // 横竖各 3px：各自都没过 4，合起来是 4.24，算拖了。从按下那一点起算：往右 3 就窄 3。
    fireEvent.pointerMove(swapButton(), { clientX: 503, clientY: 303, pointerId: 1 });
    expect(getAppearance().rightWidth).toBe(D - 3);
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");
    expect(swapButton().style.cursor).toBe("col-resize");
    fireEvent.pointerMove(swapButton(), { clientX: 540, clientY: 300, pointerId: 1 });
    expect(getAppearance().rightWidth).toBe(D - 40);
    // 拖的时候按钮一直亮着。
    expect(swapButton()).toBeVisible();
    // 松手：鼠标还在按钮上（它跟着线走），浏览器随后派那一下 click——不交换。
    fireEvent.pointerUp(swapButton(), { clientX: 540, clientY: 300, pointerId: 1 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(getAppearance().panesSwapped).toBe(false);
    expect(getAppearance().rightWidth).toBe(D - 40);
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    expect(swapButton().style.cursor).toBe("");
    expect(collab().style.width).toBe(`${D - 40}px`);

    // 按在线上其它地方照旧一按就拖（往左拖变宽）。
    fireEvent.pointerDown(separator(), { button: 0, clientX: 500, pointerId: 2 });
    expect(document.body.style.cursor).toBe("col-resize");
    fireEvent.pointerMove(separator(), { clientX: 480, pointerId: 2 });
    expect(getAppearance().rightWidth).toBe(D - 20);
    fireEvent.pointerUp(separator(), { pointerId: 2 });

    // 按在按钮上挪 2px 就松手：是点击，照旧换过去；宽度一个像素没动。
    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, clientY: 300, pointerId: 3 });
    fireEvent.pointerMove(swapButton(), { clientX: 502, clientY: 300, pointerId: 3 });
    fireEvent.pointerUp(swapButton(), { clientX: 502, clientY: 300, pointerId: 3 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(getAppearance().panesSwapped).toBe(true);
    expect(getAppearance().rightWidth).toBe(D - 20);
    expect(getAppearance().rightWidthSwapped).toBeNull();

    // 换过去之后线是「右边那一格（正文那一列）」的左边：往左拖照旧是它变宽。从换过时那一个宽（默认 800）起拖，改的也是它——按钮上拖、
    // 线上拖都一样。
    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, clientY: 300, pointerId: 4 });
    fireEvent.pointerMove(swapButton(), { clientX: 470, clientY: 300, pointerId: 4 });
    fireEvent.pointerUp(swapButton(), { clientX: 470, clientY: 300, pointerId: 4 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(getAppearance().panesSwapped).toBe(true);
    expect(getAppearance().rightWidthSwapped).toBe(800 + 30);
    fireEvent.pointerDown(separator(), { button: 0, clientX: 500, pointerId: 5 });
    fireEvent.pointerMove(separator(), { clientX: 510, pointerId: 5 });
    fireEvent.pointerUp(separator(), { pointerId: 5 });
    expect(getAppearance().rightWidthSwapped).toBe(830 - 10);
    expect(getAppearance().rightWidth).toBe(D - 20);
    isRightWidth(writeColumn(), 820);

    // 刷新还在。
    act(() => reloadAppearanceStore());
    expect(getAppearance().rightWidthSwapped).toBe(820);
    isRightWidth(writeColumn(), 820);

    // 换回来：协作栏回到右边，是没换时那一个宽，一个像素没动过。
    fireEvent.pointerEnter(boundary());
    fireEvent.click(swapButton(), { detail: 1 });
    expect(collab().style.width).toBe(`${D - 20}px`);
    undo();
  });

  it("按钮上拖的收尾同线上那条：右键不起拖；拖到一半 pointercancel 收干净、不交换；拖完没跟着 click 时，下一次鼠标点、键盘回车都照旧换；悬停的字多一句「按住左右拖」，读屏念的不变", () => {
    const undo = stubPointerCapture();
    mount("write");
    fireEvent.pointerEnter(boundary());
    const D = DEFAULT_APPEARANCE.rightWidth;
    expect(swapButton()).toHaveAttribute("title", "把协作栏换到中间（按住左右拖可调宽度）");
    expect(swapButton()).toHaveAccessibleName("把协作栏换到中间");

    // 右键：不起拖。
    fireEvent.pointerDown(swapButton(), { button: 2, clientX: 500, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(swapButton(), { clientX: 560, clientY: 300, pointerId: 1 });
    expect(getAppearance().rightWidth).toBe(D);
    expect(document.body.style.cursor).toBe("");
    fireEvent.pointerUp(swapButton(), { button: 2, pointerId: 1 });

    // 拖到一半被浏览器收走（`pointercancel`）：`<body>` 撤干净、宽度停在半路、不交换；之后再挪也不跟。
    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, clientY: 300, pointerId: 2 });
    fireEvent.pointerMove(swapButton(), { clientX: 520, clientY: 300, pointerId: 2 });
    expect(getAppearance().rightWidth).toBe(D - 20);
    fireEvent.pointerCancel(swapButton(), { pointerId: 2 });
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    expect(swapButton().style.cursor).toBe("");
    fireEvent.pointerMove(swapButton(), { clientX: 560, clientY: 300, pointerId: 2 });
    expect(getAppearance().rightWidth).toBe(D - 20);
    expect(getAppearance().panesSwapped).toBe(false);

    // 上面那一下拖完没跟着 click（被收走时浏览器不派）。接着在按钮上点一下（按下、挪 1px、松手、click）：这是新的一次按下，照旧换过去，
    // 不被「刚才拖过」吞掉。
    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, clientY: 300, pointerId: 3 });
    fireEvent.pointerMove(swapButton(), { clientX: 501, clientY: 300, pointerId: 3 });
    fireEvent.pointerUp(swapButton(), { clientX: 501, clientY: 300, pointerId: 3 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(getAppearance().panesSwapped).toBe(true);
    expect(getAppearance().rightWidth).toBe(D - 20);
    expect(swapButton()).toHaveAttribute("title", "把协作栏换回右边（按住左右拖可调宽度）");
    expect(swapButton()).toHaveAccessibleName("把协作栏换回右边");

    // 再拖一下、松在别处（浏览器不派 click）。焦点在按钮上按回车（原生按钮的 click，detail 为 0）：照旧换回来，不被「刚拖过」吞掉。
    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, clientY: 300, pointerId: 4 });
    fireEvent.pointerMove(swapButton(), { clientX: 490, clientY: 300, pointerId: 4 });
    fireEvent.pointerUp(swapButton(), { clientX: 490, clientY: 300, pointerId: 4 });
    expect(getAppearance().rightWidthSwapped).toBe(800 + 10);
    act(() => swapButton().focus());
    fireEvent.click(swapButton(), { detail: 0 });
    expect(getAppearance().panesSwapped).toBe(false);
    undo();
  });
});

/** 点顶栏上那一页（同 `collab-dock.test.tsx` 的 `goToSurface`）。 */
async function goToSurface(label: "创作" | "故事计划" | "世界观") {
  await act(async () => {
    fireEvent.click(railButton(railLabel(label)));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 那一行（协作栏的父元素）换过时是三列的网格：左栏 auto｜协作栏 1fr｜右边那一格（引那个 CSS 变量）。 */
function isSwappedGrid(row: HTMLElement) {
  expect(row.style.display).toBe("grid");
  expect(row.style.gridTemplateColumns).toBe(`auto minmax(0, 1fr) var(${PANE_RIGHT_WIDTH_VAR}, 50vw)`);
  // ~~两行，顶上一行给大纲的抬头（`head`）~~：那一条 10-06 去掉了，一行到底。
  expect(row.style.gridTemplateAreas).toBe('"rail collab center"');
  expect(collab().style.gridArea).toBe("collab");
}

/**
 * 没换时那一行照旧是 flex：协作栏在最后、是没换时的右栏宽；没有一处认网格的格子，中间隔着的那几层也没有被压成 `contents`。套在左栏 /
 * 主体外面的那一层（`data-swap-cell`）没换时本来就是 `contents`（不出盒子，排版不变），不算。
 */
function isUsualRow(row: HTMLElement) {
  expect(row.style.display).toBe("");
  expect(collab().style.gridArea).toBe("");
  expect(collab().style.width).toBe(`${getAppearance().rightWidth}px`);
  expect(row.querySelector('[style*="grid-area"]')).toBeNull();
  const flattened = [...row.querySelectorAll<HTMLElement>('[style*="display: contents"]')].filter(
    (node) => !node.hasAttribute("data-swap-cell"),
  );
  expect(flattened).toEqual([]);
}

/** `node` 认的是网格里哪一格：它自己或它外面套的那一层（`data-swap-cell`）写的 `grid-area`。 */
function cellOf(node: HTMLElement): string {
  let at: HTMLElement | null = node;
  while (at !== null && at.style.gridArea === "") at = at.parentElement;
  return at?.style.gridArea ?? "";
}

/** 从 `node` 往上到那一行之间的每一层：换过时要么是 `contents`（不出盒子），要么就是认了格的那一层。 */
function flattenedUpTo(node: HTMLElement, row: HTMLElement) {
  let at = node.parentElement;
  while (at !== null && at !== row) {
    if (at.style.gridArea === "") expect(at.style.display, `${at.className.slice(0, 40)} 没有让开`).toBe("contents");
    at = at.parentElement;
  }
  expect(at).toBe(row);
}

/**
 * 故事计划页、世界观页也换（作者 2026-10-01：「另两页不能支持吗？？」）：这两页自己的左栏留在最左边，协作栏在中间，剩下的主体去
 * 右边那一格、宽度是 `rightWidthSwapped`。
 */
describe("三页都换：故事计划页、世界观页的左栏留在最左边，剩下的和协作栏对换", () => {
  it("故事计划页四个视图：左栏（有的话）认 rail 那一格，主体认 center 那一格，协作栏在中间；宽度来自 rightWidthSwapped", async () => {
    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 700 }));
    mount("plan");
    const row = collab().parentElement!;
    isSwappedGrid(row);
    expect(rightVar(row)).toBe("700px");

    /*
      ~~各视图那一条左栏留在左边，认 rail 那一格~~——作者 11-14 批的左侧导航：几页的左栏都住进了常驻的列表栏（`LeftRail.tsx` 的 `ListColumn`），不在这一行
      里；这一行里只剩协作栏（中间）和主体（右边那一格，认 center）。宽度是共用的 `leftWidth`，写在列表栏上。
    */
    const inColumn = (rail: HTMLElement) => {
      expect(rail.closest("[data-list-column]"), "左栏不在列表栏里").not.toBeNull();
      expect(row.contains(rail), "左栏还在这一行里").toBe(false);
    };
    expect(document.querySelector<HTMLElement>("[data-list-column]")!.style.width).toBe(`${DEFAULT_APPEARANCE.leftWidth}px`);
    // 故事线：主列 + 详情是右边那一格（格子里面那一层是「这一块」，按它的宽度排，`paneFit.ts`）。
    inColumn(screen.getByRole("complementary", { name: "故事线" }));
    const main = screen.getByRole("main");
    expect(cellOf(main)).toBe("center");
    flattenedUpTo(main.closest<HTMLElement>('[data-swap-cell="center"]')!, row);

    // 大纲：下面那一块是右边那一格。
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    inColumn(screen.getByRole("complementary", { name: "卷与章" }));
    expect(cellOf(screen.getByTestId("volumes-list-scroll"))).toBe("center");

    // 时间轴：清单在列表栏里（~~留在左边那一格~~），详情是右边那一格。
    fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
    inColumn(screen.getByRole("textbox", { name: "筛选时间点" }).closest<HTMLElement>("aside[data-float-rail]")!);
    expect(row.querySelector<HTMLElement>('[data-swap-cell="center"]')!.style.gridArea).toBe("center");

    // 时序图：~~没有左栏~~ 左栏是线的清单（图例，在列表栏里），整块是右边那一格。
    fireEvent.click(screen.getByRole("button", { name: "时序图" }));
    expect(row.querySelector('[data-swap-cell="rail"]')).toBeNull();
    inColumn(screen.getByRole("complementary", { name: "时序图" }));
    const chronology = row.querySelector<HTMLElement>('[data-swap-cell="center"]')!;
    expect(chronology.style.gridArea).toBe("center");
    flattenedUpTo(chronology, row);
  });

  it("世界观页总览：清单（共用的左栏宽）留在左边、里面那一层自己滚，设定卡那一块是右边那一格；单编参考资料：清单｜协作栏｜单编", () => {
    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 700 }));
    mount("world");
    const row = collab().parentElement!;
    isSwappedGrid(row);
    expect(rightVar(row)).toBe("700px");
    const listScroll = screen.getByTestId("world-list-scroll");
    expect(listScroll.style.display).toBe("contents");
    // ~~清单认 rail 那一格、`aside` 自己写宽~~：作者 11-14 批的左侧导航，清单住进常驻的列表栏，不在这一行里；宽度写在列表栏上，里面装清单那一层滚。
    const rail = document.querySelector<HTMLElement>("aside[data-float-rail]")!;
    expect(rail.closest("[data-list-column]")).not.toBeNull();
    expect(row.contains(rail)).toBe(false);
    expect(document.querySelector<HTMLElement>("[data-list-column]")!.style.width).toBe(`${DEFAULT_APPEARANCE.leftWidth}px`);
    const listLayer = rail.querySelector<HTMLElement>(":scope > :not([data-resize-handle])")!;
    expect(listLayer.className).toContain("overflow-y-auto");
    expect(within(listLayer).getByPlaceholderText("搜索设定与参考资料")).toBeInTheDocument();
    // ~~`flattenedUpTo(rail, row)`~~：清单不在这一行里了（列表栏），往上走不到这一行。
    const card = row.querySelector<HTMLElement>("[data-world-main]")!;
    expect(cellOf(card)).toBe("center");

    fireEvent.click(screen.getByRole("button", { name: "参考资料" }));
    fireEvent.click(screen.getByRole("button", { name: "展开参考资料正文全屏编辑" }));
    const doc = screen.getByRole("region", { name: "参考资料正文文档" });
    // 单编那一栏也是 `LeftRail`，滚的是它里面那一层（`world-list-rail`）。~~排在那一行里的是那一栏~~：它住在列表栏里（作者 11-14 批的左侧导航），
    // 这一行里只剩协作栏｜单编。
    const list = screen.getByTestId("world-list-rail").closest<HTMLElement>("aside[data-float-rail]")!;
    expect(list.closest("[data-list-column]")).not.toBeNull();
    expect(document.querySelector<HTMLElement>("[data-list-column]")!.style.width).toBe(`${DEFAULT_APPEARANCE.leftWidth}px`);
    expect(visualOrder(collab().parentElement!)).toEqual([collab(), doc]);
    takesTheRest(collab());
    isRightWidth(doc, 700);
  });

  it("换回来：故事计划页、世界观页那一行照旧是 flex、一层 contents 都没有，协作栏是没换时的宽", async () => {
    act(() => setAppearance({ panesSwapped: true, rightWidth: 360 }));
    mount("plan");
    fireEvent.pointerEnter(boundary());
    fireEvent.click(swapButton(), { detail: 1 });
    isUsualRow(collab().parentElement!);
    expect(collab().style.width).toBe("360px");
    await goToSurface("世界观");
    isUsualRow(collab().parentElement!);
  });
});

/**
 * 底下那几样浮层**跟着中间那一格**（CONTROL 2026-10-01 返修，`paneSwap.ts`「底下那几样浮层跟着中间那一格走」）：换过以后中间是协作栏，
 * 底栏就在对话底下——从中间那一格的左边（jsdom 量不出，退回 `leftWidth`；真浏览器里量协作栏，e2e 里问）铺到右边那一格的左边。中间糊上
 * 了才挪去右边（`center-squeeze.test.tsx`）。
 */
describe("底下那几样浮层跟着中间那一格", () => {
  it("输入框那一截在协作栏最底下：没换时在右边那一格里，换了在中间那一格（协作栏）里，换不换都是同一个节点、不带行内的左右", () => {
    // ~~「底部协作栏：没换时在正文底下；换了在协作栏（中间）底下——右边让出的是换过时那一个右栏宽」~~——作者 11-14（单子 order-collab-layout-abcf · A）。
    mount("write");
    const bar = document.querySelector<HTMLElement>("[data-collab-dock]")!;
    const collabPane = () => screen.getByRole("complementary", { name: "统一侧边栏" });
    expect(collabPane()).toContainElement(bar);
    expect(bar.style.left).toBe("");

    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 640 }));
    expect(document.querySelector("[data-collab-dock]")).toBe(bar);
    expect(collabPane()).toContainElement(bar);
    expect(bar.style.right).toBe("");

    act(() => setAppearance({ panesSwapped: false }));
    expect(collabPane()).toContainElement(bar);
  });

  it("收起后那颗按钮（没拖过时）：在协作栏的右下角——没换时是窗口右下角，换了是中间那一格的右下角", async () => {
    mount("write");
    const collapse = await screen.findByRole("button", { name: "收起协作栏" });
    fireEvent.click(collapse);
    const fab = () => screen.getByRole("button", { name: "展开协作栏" });
    // 44 是按钮的边长，24 是离边的那道缝（`CollabDock` 的 `FAB_SIZE` / `FAB_MARGIN`）。~~没换时在中间那一格（正文）的右下角~~——作者 11-14（单子 order-collab-layout-abcf · A）：
    // 输入框原来在的那一角，协作栏的右下角。
    expect(fab().style.left).toBe(`${1600 - 24 - 44}px`);

    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 640 }));
    expect(fab().style.left).toBe(`${1600 - 640 - 24 - 44}px`);
  });

  it("正文按钮条上的「字」：换到右边那一格时那一片往左长（往右长会伸出窗口）", () => {
    mount("write");
    const column = writeColumn();
    fireEvent.click(within(column).getByRole("button", { name: "排版设置" }));
    expect(within(column).getByRole("group", { name: "排版" }).className).toMatch(/\bleft-0\b/);
    fireEvent.click(within(column).getByRole("button", { name: "排版设置" }));

    act(() => setAppearance({ panesSwapped: true }));
    fireEvent.click(within(column).getByRole("button", { name: "排版设置" }));
    const panel = within(column).getByRole("group", { name: "排版" });
    expect(panel.className).toMatch(/\bright-0\b/);
    expect(panel.className).not.toMatch(/\bleft-0\b/);
  });

  // ~~「浮窗按钮（没拖过时）：跟着底栏、在中间那一格的左下角——换没换都从左栏右沿算起」~~——作者 10-11 挪到了窗口左下角（「应默认移动到
  // 左侧栏左下角」），不再跟着中间那一格。~~「窗口左下角，换没换位置都一样」~~——作者 11-14 批的左侧导航，浮窗挪进了图标栏左下角那一组。
  it("浮窗那一项在图标栏里，换没换位置都一样（图标栏不跟着换）", () => {
    mount("write");
    const launcher = document.querySelector<HTMLElement>("[data-float-launcher]")!;
    expect(launcher.closest("[data-icon-rail]")).not.toBeNull();
    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 640 }));
    expect(document.querySelector<HTMLElement>("[data-float-launcher]")).toBe(launcher);
    expect(launcher.closest("[data-icon-rail]")).not.toBeNull();
  });
});
