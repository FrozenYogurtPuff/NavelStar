import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, getAppearance, reloadAppearanceStore, setAppearance } from "../appearance";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { PANE_RIGHT_WIDTH_VAR } from "./paneSwap";
import { VariantA } from "./VariantA";

/**
 * 协作栏和中间那一块交换位置（作者 2026-10-01：「移动到侧边协作栏与中心正文区域的边界线时，除了可以移动，中部再添加一个交换icon按钮，
 * 点击后侧边协作栏与中心区域交换位置……交换后移动到同样的边界线上点击交换按钮还能交换回去」）。摆法在 `paneSwap.ts`，按钮在
 * `ResizeHandle.tsx` 的 `CollabBoundary`。
 *
 * **jsdom 能问的是结构**：那颗按钮看不看得见（行内 `opacity`）、一行里谁排第几（flex 的 `order`）、谁的宽度从哪来（行内 `width` /
 * `flex`）、设置里记下没有。真的量「协作栏落在中间、比正文那一块宽」只有真浏览器量得出（`e2e/pane-swap.spec.ts`）。
 *
 * 「排第几」按 `order` 排、`order` 一样按 DOM 先后——就是浏览器摆 flex 子项的规矩。**DOM 次序本身换前换后一个节点都不动**（这一条
 * 也钉住：挪节点会丢正文的光标、选区和每个滚动区的位置，见 `paneSwap.ts`）。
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

/**
 * 这一格是右边那一格：宽度就是 `rightWidth`，不长也不缩。数写在三页外面那一层（`CollabDock` 的根）的 `--pane-right-width` 上，这一格
 * 引用它（`paneSwap.ts`「右边那一格的宽度走 CSS 变量」）——两头都问：引用的是那个变量，那个变量是此刻的 `rightWidth`。
 */
function isRightWidth(node: HTMLElement) {
  expect(node.style.width).toBe(`var(${PANE_RIGHT_WIDTH_VAR}, ${DEFAULT_APPEARANCE.rightWidth}px)`);
  const root = node.closest<HTMLElement>("[data-collab-dock-root]");
  expect(root, "这一格不在三页外面那一层里").not.toBeNull();
  expect(root!.style.getPropertyValue(PANE_RIGHT_WIDTH_VAR)).toBe(`${getAppearance().rightWidth}px`);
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

  it("点一下：协作栏排到中间那一格、占剩下那一大块，正文那一列排到右边、是 rightWidth 宽；设置里记下了；再点换回来", () => {
    setAppearance({ rightWidth: 360 });
    mount("write");
    const column = writeColumn();
    const side = collab();
    const row = column.parentElement!;
    expect(side.parentElement).toBe(row);
    const domBefore = [...row.children];

    // 起点：正文那一列在中间、占剩下的；协作栏在右边、360 宽。
    expect(visualOrder(row).indexOf(column)).toBe(1);
    expect(visualOrder(row).at(-1)).toBe(side);
    expect(side.style.width).toBe("360px");
    expect(column.style.width).toBe("");

    fireEvent.pointerEnter(boundary());
    fireEvent.click(swapButton(), { detail: 1 });

    expect(getAppearance().panesSwapped).toBe(true);
    // 左栏（章树）照旧第一，协作栏第二，正文那一列最后。
    const order = visualOrder(row);
    expect(order.indexOf(side)).toBe(1);
    expect(order.at(-1)).toBe(column);
    // 宽度跟着位置走，不跟着内容走：协作栏占剩下那一大块，正文那一列是右边那一格的宽。
    takesTheRest(side);
    isRightWidth(column);
    expect(getAppearance().rightWidth).toBe(360);
    // DOM 一个节点都没挪。
    expect([...row.children]).toEqual(domBefore);
    // 按钮还在原处、还看得见（右边那一格宽度没变，线在屏幕上没挪），说的是这一下会怎样。
    expect(swapButton()).toBeVisible();
    expect(swapButton()).toHaveAccessibleName("把协作栏换回右边");

    fireEvent.click(swapButton(), { detail: 1 });
    expect(getAppearance().panesSwapped).toBe(false);
    expect(visualOrder(row).indexOf(column)).toBe(1);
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
    isRightWidth(column);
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

  it("按在按钮上不起拖；按在线上其它地方照旧拖（换没换都是往右拖变窄）", () => {
    const undo = stubPointerCapture();
    mount("write");
    fireEvent.pointerEnter(boundary());

    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(swapButton(), { clientX: 540, pointerId: 1 });
    fireEvent.pointerMove(separator(), { clientX: 540, pointerId: 1 });
    expect(getAppearance().rightWidth).toBe(DEFAULT_APPEARANCE.rightWidth);
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    fireEvent.pointerUp(swapButton(), { pointerId: 1 });

    fireEvent.pointerDown(separator(), { button: 0, clientX: 500, pointerId: 2 });
    fireEvent.pointerMove(separator(), { clientX: 540, pointerId: 2 });
    expect(getAppearance().rightWidth).toBe(DEFAULT_APPEARANCE.rightWidth - 40);
    fireEvent.pointerUp(separator(), { pointerId: 2 });

    fireEvent.click(swapButton(), { detail: 1 });
    expect(getAppearance().panesSwapped).toBe(true);
    // 换过去之后线是「右边那一格（正文那一列）」的左边：往左拖照旧是它变宽。
    fireEvent.pointerDown(separator(), { button: 0, clientX: 500, pointerId: 3 });
    fireEvent.pointerMove(separator(), { clientX: 470, pointerId: 3 });
    expect(getAppearance().rightWidth).toBe(DEFAULT_APPEARANCE.rightWidth - 40 + 30);
    isRightWidth(writeColumn());
    fireEvent.pointerUp(separator(), { pointerId: 3 });
    undo();
  });
});

describe("三页一起：故事计划页、世界观页同一颗按钮、同一份设置", () => {
  it("故事计划页：换过去协作栏排中间、占剩下的，这一页的主体排右边、rightWidth 宽", () => {
    mount("plan");
    const side = collab();
    const row = side.parentElement!;
    const body = visualOrder(row)[0];
    expect(body).not.toBe(side);

    fireEvent.pointerEnter(boundary());
    fireEvent.click(swapButton(), { detail: 1 });

    expect(visualOrder(row)).toEqual([side, body]);
    takesTheRest(side);
    isRightWidth(body);
  });

  it("世界观页（总览和单编）：在别的页换过的，这一页进来就是换过的样子", () => {
    act(() => setAppearance({ panesSwapped: true }));
    mount("world");
    const side = collab();
    const body = screen.getByTestId("world-list-scroll");
    expect(body.parentElement).toBe(side.parentElement);
    expect(visualOrder(side.parentElement!)).toEqual([side, body]);
    takesTheRest(side);
    isRightWidth(body);
    expect(swapButton()).toHaveAccessibleName("把协作栏换回右边");

    // 单编参考资料正文：左边那条清单照旧在最左，协作栏中间，单编那一块在右边。
    fireEvent.click(screen.getByRole("button", { name: "参考资料" }));
    fireEvent.click(screen.getByRole("button", { name: "展开参考资料正文全屏编辑" }));
    const doc = screen.getByRole("region", { name: "参考资料正文文档" });
    const list = screen.getByTestId("world-list-rail");
    expect(visualOrder(collab().parentElement!)).toEqual([list, collab(), doc]);
    takesTheRest(collab());
    isRightWidth(doc);
  });
});

describe("按「正文那一列」摆位置的浮层，换过去之后跟着正文那一列走", () => {
  it("底部协作栏：没换时铺在左栏和协作栏之间；换了铺在右边那一格（正文那一列）底下", () => {
    mount("write");
    const bar = document.querySelector<HTMLElement>("[data-collab-dock]")!;
    expect(bar.style.left).toBe(`${DEFAULT_APPEARANCE.leftWidth}px`);
    expect(bar.style.right).toBe(`${DEFAULT_APPEARANCE.rightWidth}px`);

    act(() => setAppearance({ panesSwapped: true, rightWidth: 400 }));
    expect(bar.style.left).toBe("");
    expect(bar.style.right).toBe("0px");
    expect(bar.style.width).toBe("400px");

    act(() => setAppearance({ panesSwapped: false }));
    expect(bar.style.left).toBe(`${DEFAULT_APPEARANCE.leftWidth}px`);
    expect(bar.style.right).toBe("400px");
    expect(bar.style.width).toBe("");
  });

  it("底栏收起后那颗按钮（没拖过时）：在正文那一列的右下角——换了就是窗口右下角", async () => {
    mount("write");
    const collapse = await screen.findByRole("button", { name: "收起协作栏" });
    fireEvent.click(collapse);
    const fab = () => screen.getByRole("button", { name: "展开协作栏" });
    // 44 是按钮的边长，24 是离边的那道缝（`CollabDock` 的 `FAB_SIZE` / `FAB_MARGIN`）。
    expect(fab().style.left).toBe(`${1600 - DEFAULT_APPEARANCE.rightWidth - 24 - 44}px`);

    act(() => setAppearance({ panesSwapped: true }));
    expect(fab().style.left).toBe(`${1600 - 24 - 44}px`);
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

  it("浮窗按钮（没拖过时）：从正文那一列的左边算起——换了就是右边那一格的左边", () => {
    mount("write");
    const launcher = document.querySelector<HTMLElement>("[data-float-launcher]")!;
    // jsdom 没排版，章树量不出来，退回那一栏的宽度（`FloatWindows` 的 `railRight`）。
    expect(launcher.style.left).toBe(`${DEFAULT_APPEARANCE.leftWidth + 24}px`);

    act(() => setAppearance({ panesSwapped: true, rightWidth: 400 }));
    expect(launcher.style.left).toBe(`${1600 - 400 + 24}px`);
  });
});
