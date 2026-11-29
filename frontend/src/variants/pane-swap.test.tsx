import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, getAppearance, groupWidth, reloadAppearanceStore, setAppearance } from "../appearance";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "./VariantA";

/**
 * ~~协作栏和中间那一块交换位置（作者 2026-10-01：「移动到侧边协作栏与中心正文区域的边界线时……中部再添加一个交换icon按钮，点击后侧边协作栏
 * 与中心区域交换位置……」）。摆法在 `paneSwap.ts`，按钮在 `ResizeHandle.tsx` 的 `CollabBoundary`。~~
 *
 * 作者 11-15 批的标签页（单子 order-tabs 第 2 节）起：**左右互换是两组标签页整组对换**，那颗按钮在两组中间那条分隔线顶上、**常驻**（~~指到线上才出~~，
 * 第 7 节推翻的旧规矩）。按钮在 `ResizeHandle.tsx` 的 `TabSwapButton`，换的是 `tabs/tabModel.ts` 的 `swapGroups`。原来这个文件守的几样，现在守在：
 *
 * - 点一下换、再点换回来、宽度跟着走 → 下面「点一下」（宽度现在跟着**内容**走：协作那一格在哪组，哪组就是协作那一个宽，`fixedGroup`）；
 * - 刷新还在 → 下面「刷新之后」（~~记在程序设置里 `panesSwapped`~~ 记在这本书的标签记录里，同别的标签状态）；
 * - 键盘回车换、焦点不丢 → 下面「键盘」；
 * - 按住按钮拖 = 拖线（作者 2026-10-20，没推翻）、拖的收尾 → 下面两条，拖的是定宽那一组的那个宽；
 * - ~~鼠标按下带来的焦点不算（按钮藏不藏）~~：按钮常驻，没有「藏」了；
 * - ~~三页都换：故事计划 / 世界观排成三格的网格、左栏留在最左边~~：各页不再自己换排法（`usePanesSwapped` 在标签页里恒为 false），页面整页住在
 *   右组里 → 下面「页面在右组」，真浏览器里不糊在 e2e `tabs.spec.ts`「每种页面放在左组、右组都不糊」；
 * - 「字」往左长、浮窗那一项在图标栏 → 最后那一组，换法改成点这颗按钮。
 *
 * 真浏览器里量的（按钮常驻、拖线、宽度记住）在 e2e `tabs.spec.ts`。
 */

function mount(surface: "write" | "plan" | "world" = "write") {
  return render(
    <SessionProvider work={work} initialSurface={surface}>
      <VariantA />
    </SessionProvider>,
  );
}

const collab = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const separator = () => screen.getByRole("separator", { name: "调整右侧栏宽度" });
const swapButton = () => screen.getByRole("button", { name: "左右两栏互换" });
const group = (side: "left" | "right") => document.querySelector<HTMLElement>(`[data-tab-group="${side}"]`)!;
const editor = () => screen.getByRole("textbox", { name: "章节正文" });
const tabsIn = (side: "left" | "right") => [...group(side).querySelectorAll('[role="tab"]')].map((one) => one.getAttribute("aria-label"));

/** 定宽那一组：行内写死的宽、不伸缩。 */
function isFixed(node: HTMLElement, width: number) {
  expect(node.style.width).toBe(`${width}px`);
  // 写的是 `flex: none`（jsdom 读回来是「0 0 auto」）：不长、不缩。
  expect(node.style.flexGrow).toBe("0");
  expect(node.style.flexShrink).toBe("0");
}

/** 占剩下的那一组：`flex: 1`、没有定死的宽度。 */
function takesTheRest(node: HTMLElement) {
  expect(node.style.flexGrow).toBe("1");
  expect(node.style.width).toBe("");
}

/**
 * 两组都放页面：左组开第 3 章、互换（协作到左组）、关掉协作、空着那一组 [+]「正文」（开最近看过的那一章：第 3 章）、关掉右组那一份第 3 章，右组留着第 1 章。
 * ~~从空状态「打开正文」——第 3 章在右组开着，弹小列表：× 关掉右组那一个、「新建页面」开在左组~~：作者 11-21 起点到已经开着的直接切过去、不弹（单子 order-copies-active
 * 「补 2」）。~~第 3 章挪回左组~~。
 */
function twoPages() {
  const tree = screen.getAllByRole("complementary")[0];
  fireEvent.click(within(tree).getByText("青绫纸").closest("button")!);
  fireEvent.click(swapButton(), { detail: 1 });
  fireEvent.click(screen.getByRole("button", { name: "关闭「协作」" }));
  fireEvent.click(document.querySelector<HTMLElement>('[data-tab-new="left"]')!);
  fireEvent.click(document.querySelector<HTMLElement>('[data-tab-new-menu="left"] [data-tab-new-kind="write"]')!);
  expect(tabsIn("left")).toEqual(["3 青绫纸"]);
  fireEvent.click(within(group("right")).getByRole("button", { name: "关闭「3 青绫纸」" }));
  expect(tabsIn("left")).toEqual(["3 青绫纸"]);
  expect(tabsIn("right")).toEqual(["1 入司"]);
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

describe("两组中间那颗互换按钮", () => {
  it("常驻：不用指上去就看得见、指得着（~~指到线上才看得见~~，作者 11-15 推翻）；悬停的字多一句「按住左右拖」，读屏念的是按下去会怎样", () => {
    mount();
    const button = swapButton();
    expect(button).toBeVisible();
    expect(button.style.opacity).toBe("");
    expect(button.style.pointerEvents).toBe("");
    expect(button).toHaveAttribute("title", "左右两栏互换（按住左右拖可调宽度）");
    expect(button).toHaveAccessibleName("左右两栏互换");
    // 在分隔线顶上，不在哪一组里。
    expect(button.closest("[data-group-divider]")).not.toBeNull();
    expect(button.closest("[data-tab-group]")).toBeNull();
  });

  it("点一下：两组整组对换（协作到左组、正文到右组）；宽度跟着内容走——协作那一格到了左组还是没换时那个宽，正文那一组占剩下的；设置里不记换没换；再点换回来原样", () => {
    setAppearance({ rightWidth: 360 });
    mount();
    expect(group("right")).toContainElement(collab());
    expect(group("left")).toContainElement(editor());
    isFixed(group("right"), 360);
    takesTheRest(group("left"));

    fireEvent.click(swapButton(), { detail: 1 });
    expect(group("left")).toContainElement(collab());
    expect(group("right")).toContainElement(editor());
    isFixed(group("left"), 360);
    takesTheRest(group("right"));
    expect(getAppearance().panesSwapped).toBe(false);
    expect(getAppearance().rightWidth).toBe(360);
    // 按钮还在原处（分隔线顶上），说的还是同一句。
    expect(swapButton()).toBeVisible();

    fireEvent.click(swapButton(), { detail: 1 });
    expect(group("right")).toContainElement(collab());
    isFixed(group("right"), 360);
    takesTheRest(group("left"));
  });

  it("两组都是页面：右组定宽、是右组放页面那一个宽（~~换过时正文那一格的宽~~ 同一个数 `rightWidthSwapped`），没拖过两组平分（~~缺省窗口一半~~：左组只剩 412、正文糊了）；正文最窄 520，放不进协作那 400", () => {
    mount();
    twoPages();
    // ~~1600 − 68（图标栏）− 240（列表栏）= 1292，一人一半~~：图标栏缺省在上（作者 11-19），不占这一行——1600 − 240（列表栏）= 1360，一人一半。
    expect(groupWidth(DEFAULT_APPEARANCE, "page", 1600)).toBe(680);
    // 图标栏在左 / 在右时照旧减它那 68：1292，一人一半。
    expect(groupWidth({ ...DEFAULT_APPEARANCE, railPosition: "left" }, "page", 1600)).toBe(646);
    expect(groupWidth({ ...DEFAULT_APPEARANCE, railPosition: "right" }, "page", 1600)).toBe(646);
    expect(groupWidth({ ...DEFAULT_APPEARANCE, railPosition: "bottom" }, "page", 1600)).toBe(680);
    isFixed(group("right"), 680);
    takesTheRest(group("left"));
  });

  it("刷新之后还在换过去的样子：~~记的是程序设置那一份~~ 记在这本书的标签记录里（关掉重开照摆）", async () => {
    const first = mount();
    fireEvent.click(swapButton(), { detail: 1 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    first.unmount();
    act(() => reloadAppearanceStore());
    mount();
    expect(group("left")).toContainElement(collab());
    expect(group("right")).toContainElement(editor());
    expect(getAppearance().panesSwapped).toBe(false);
  });

  it("键盘：焦点在按钮上回车（原生按钮的那一下 click，detail 为 0）换过去，焦点和按钮都还在，再按一次换回来", () => {
    mount();
    act(() => swapButton().focus());
    fireEvent.click(swapButton(), { detail: 0 });
    expect(group("left")).toContainElement(collab());
    expect(document.activeElement).toBe(swapButton());
    fireEvent.click(swapButton(), { detail: 0 });
    expect(group("right")).toContainElement(collab());
    expect(document.activeElement).toBe(swapButton());
  });

  /*
    按住按钮也能拖（作者 2026-10-20「你应该改成按住按钮也能拖动」，标签页里没推翻）：挪过 4px（横竖合起来）就是拖线，没挪过松手是点击。拖的是**定宽那一组**的
    那个宽：协作在右组时往右拖变窄（同原来）；协作在左组时往右拖变宽（~~换没换都是往右拖变窄~~：原来换过以后右边那一格是正文，现在协作跟着按钮到了左边）。
  */
  it("按在按钮上挪过 4px 就是拖线：宽度跟手、`<body>` 上那两笔、松手不交换；没挪过 4px 松手是点击、照旧交换；协作在左组时往右拖是它变宽；刷新还在", () => {
    const undo = stubPointerCapture();
    mount();
    const D = DEFAULT_APPEARANCE.rightWidth;

    // 按在按钮上，横着挪正好 4px：还不算拖——宽度不动、`<body>` 不动、按钮的光标照旧。
    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(swapButton(), { clientX: 504, clientY: 300, pointerId: 1 });
    expect(getAppearance().rightWidth).toBe(D);
    expect(document.body.style.cursor).toBe("");
    expect(swapButton().style.cursor).toBe("");
    // 横竖各 3px：合起来 4.24，算拖了。从按下那一点起算：往右 3 就窄 3。
    fireEvent.pointerMove(swapButton(), { clientX: 503, clientY: 303, pointerId: 1 });
    expect(getAppearance().rightWidth).toBe(D - 3);
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");
    expect(swapButton().style.cursor).toBe("col-resize");
    fireEvent.pointerMove(swapButton(), { clientX: 540, clientY: 300, pointerId: 1 });
    expect(getAppearance().rightWidth).toBe(D - 40);
    // 松手：浏览器随后派那一下 click——不交换。
    fireEvent.pointerUp(swapButton(), { clientX: 540, clientY: 300, pointerId: 1 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(group("right")).toContainElement(collab());
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    isFixed(group("right"), D - 40);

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
    expect(group("left")).toContainElement(collab());
    expect(getAppearance().rightWidth).toBe(D - 20);
    isFixed(group("left"), D - 20);

    // 协作在左组：线是它的右边，往右拖它变宽、往左拖变窄——按钮上拖、线上拖都一样，改的还是协作那一个宽。
    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, clientY: 300, pointerId: 4 });
    fireEvent.pointerMove(swapButton(), { clientX: 530, clientY: 300, pointerId: 4 });
    fireEvent.pointerUp(swapButton(), { clientX: 530, clientY: 300, pointerId: 4 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(group("left")).toContainElement(collab());
    expect(getAppearance().rightWidth).toBe(D - 20 + 30);
    fireEvent.pointerDown(separator(), { button: 0, clientX: 500, pointerId: 5 });
    fireEvent.pointerMove(separator(), { clientX: 490, pointerId: 5 });
    fireEvent.pointerUp(separator(), { pointerId: 5 });
    expect(getAppearance().rightWidth).toBe(D - 20 + 30 - 10);
    expect(getAppearance().rightWidthSwapped).toBeNull();
    isFixed(group("left"), D);

    // 刷新还在。
    act(() => reloadAppearanceStore());
    expect(getAppearance().rightWidth).toBe(D);
    undo();
  });

  it("两组都是页面时拖的是右组放页面那一个宽（`rightWidthSwapped`），协作那一个宽不动", () => {
    const undo = stubPointerCapture();
    mount();
    twoPages();
    fireEvent.pointerDown(separator(), { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(separator(), { clientX: 470, pointerId: 1 });
    fireEvent.pointerUp(separator(), { pointerId: 1 });
    // ~~646 + 30~~：缺省两组平分的那一半跟着图标栏在上变成 680（上一条）。
    expect(getAppearance().rightWidthSwapped).toBe(680 + 30);
    expect(getAppearance().rightWidth).toBe(DEFAULT_APPEARANCE.rightWidth);
    isFixed(group("right"), 710);
    undo();
  });

  it("按钮上拖的收尾同线上那条：右键不起拖；拖到一半 pointercancel 收干净、不交换；拖完没跟着 click 时，下一次鼠标点、键盘回车都照旧换", () => {
    const undo = stubPointerCapture();
    mount();
    const D = DEFAULT_APPEARANCE.rightWidth;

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
    expect(group("right")).toContainElement(collab());

    // 上面那一下拖完没跟着 click。接着在按钮上点一下（按下、挪 1px、松手、click）：新的一次按下，照旧换过去。
    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, clientY: 300, pointerId: 3 });
    fireEvent.pointerMove(swapButton(), { clientX: 501, clientY: 300, pointerId: 3 });
    fireEvent.pointerUp(swapButton(), { clientX: 501, clientY: 300, pointerId: 3 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(group("left")).toContainElement(collab());

    // 再拖一下、松在别处（浏览器不派 click）。焦点在按钮上按回车：照旧换回来，不被「刚拖过」吞掉。
    fireEvent.pointerDown(swapButton(), { button: 0, clientX: 500, clientY: 300, pointerId: 4 });
    fireEvent.pointerMove(swapButton(), { clientX: 490, clientY: 300, pointerId: 4 });
    fireEvent.pointerUp(swapButton(), { clientX: 490, clientY: 300, pointerId: 4 });
    expect(getAppearance().rightWidth).toBe(D - 20 - 10);
    act(() => swapButton().focus());
    fireEvent.click(swapButton(), { detail: 0 });
    expect(group("right")).toContainElement(collab());
    undo();
  });
});

/**
 * ~~三页都换：故事计划页、世界观页的左栏留在最左边，剩下的和协作栏对换（排成三格的网格）~~——标签页里各页不再自己换排法：互换的是两组，页面整页住在
 * 右组里（左栏照旧在列表栏里），协作在左组；没有哪一层排成网格、认格子。
 */
/**
 * 互换不卸页面、宽度跟着页面走（作者 11-19：「交换左右栏位置的时候，左右栏的当前尺寸比例也应该交换，保留状态和显示位置，导致原页面观感不变。注意交换时忽略侧边栏宽度、
 * 不要算错。」单子 order-1119-layout-text A 第 6 条）。DOM 次序不动、只换 `order`（`TabsWorkbench` 的 `TabGroups`），宽度按互换前量到的两组那两格对调
 * （`tabModel.ts` 的 `swapWidthPatch`）。jsdom 不排版：两组的宽照 `measured` 桩出来。真浏览器里量的（±1px、scrollTop、光标、侧栏开着 / 收着、图标栏在左 / 上）
 * 在 e2e `tabs-swap-keep.spec.ts`。
 */
describe("互换：页面不卸、宽度跟着页面走", () => {
  const rect = HTMLElement.prototype.getBoundingClientRect;
  /** 两组那两格量出来多宽（`[data-tab-group]`）；别的照旧。 */
  function measured(widths: { left: number; right: number }) {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const side = this.dataset.tabGroup as "left" | "right" | undefined;
      if (side === "left" || side === "right") return { ...rect.call(this), width: widths[side] } as DOMRect;
      return rect.call(this);
    };
  }
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = rect;
  });

  it("两组都是页面：同一个正文节点换到右边那一组（不重挂），DOM 里谁先谁后不动、靠 order 摆；右组写成原来左组的宽，左组占剩下的；再换回来原样", () => {
    mount();
    twoPages();
    const third = within(group("left")).getByRole("textbox", { name: "章节正文" });
    const first = within(group("right")).getByRole("textbox", { name: "章节正文" });
    const domOrder = () => [...document.querySelectorAll<HTMLElement>("[data-tab-groups] > [data-tab-group]")].map((node) => node.dataset.tabGroup);
    const before = domOrder();
    measured({ left: 920, right: 440 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(tabsIn("right")).toEqual(["3 青绫纸"]);
    expect(tabsIn("left")).toEqual(["1 入司"]);
    // 还是那两个节点，只是换了一组。
    expect(group("right")).toContainElement(third);
    expect(group("left")).toContainElement(first);
    expect(third.isConnected && first.isConnected).toBe(true);
    // DOM 里那两格没挪（换的是哪一格画哪一组）：原来在前面那一格现在是右组，画到右边靠 order。
    expect(domOrder()).toEqual(before.map((side) => (side === "left" ? "right" : "left")));
    expect(group("left").style.order).toBe("0");
    expect(group("right").style.order).toBe("2");
    expect(getAppearance().rightWidthSwapped).toBe(920);
    isFixed(group("right"), 920);
    takesTheRest(group("left"));

    measured({ left: 440, right: 920 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(group("left")).toContainElement(third);
    expect(group("right")).toContainElement(first);
    expect(getAppearance().rightWidthSwapped).toBe(440);
    isFixed(group("right"), 440);
  });

  it("一组协作、一组页面：协作那一组本来就定宽、跟着换过去，存着的宽不改（窗口窄时夹过的那个数不写回去）；协作那一格还是原来那个节点", () => {
    setAppearance({ rightWidth: 1300 });
    mount();
    const pane = collab();
    // 1600 宽、图标栏在上：最宽 1600 × 70% = 1120，画的是夹过的 1120。
    isFixed(group("right"), 1120);
    measured({ left: 240, right: 1120 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(group("left")).toContainElement(pane);
    isFixed(group("left"), 1120);
    expect(getAppearance().rightWidth).toBe(1300);
  });

  it("量不出宽（没排版）：只对调，宽度一个不写", () => {
    mount();
    twoPages();
    const stored = getAppearance().rightWidthSwapped;
    fireEvent.click(swapButton(), { detail: 1 });
    expect(getAppearance().rightWidthSwapped).toBe(stored);
  });

  it("勾选「交换区域时不修改布局宽度」：页+协互换把新定宽侧写成该侧原宽、页+页不动存盘宽度，不卸载节点，鼠标点互换不偷走编辑器焦点且键盘互换保留按钮焦点", () => {
    setAppearance({ swapKeepLayoutWidth: true, rightWidth: 400 });
    mount();
    const textBox = editor();
    const pane = collab();
    isFixed(group("right"), 400);
    takesTheRest(group("left"));

    // 聚焦编辑器，模拟鼠标按下 + 点击互换（mousedown 应阻止默认夺焦）。
    act(() => textBox.focus());
    expect(document.activeElement).toBe(textBox);
    measured({ left: 960, right: 400 });
    const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    swapButton().dispatchEvent(mouseDown);
    expect(mouseDown.defaultPrevented).toBe(true);
    fireEvent.click(swapButton(), { detail: 1 });

    // 页+协互换后：协作到左组且左组定宽为 960（保持左 960 / 右 400），节点不重挂，焦点保留在编辑器。
    expect(group("left")).toContainElement(pane);
    expect(group("right")).toContainElement(textBox);
    expect(textBox.isConnected && pane.isConnected).toBe(true);
    expect(getAppearance().rightWidth).toBe(960);
    isFixed(group("left"), 960);
    takesTheRest(group("right"));
    expect(document.activeElement).toBe(textBox);

    // 键盘回车互换（detail: 0）：协作回右组且右组定宽写回 400，键盘焦点仍停在互换按钮。
    act(() => swapButton().focus());
    measured({ left: 960, right: 400 });
    fireEvent.click(swapButton(), { detail: 0 });
    expect(group("right")).toContainElement(pane);
    expect(group("left")).toContainElement(textBox);
    expect(getAppearance().rightWidth).toBe(400);
    isFixed(group("right"), 400);
    expect(document.activeElement).toBe(swapButton());

    // 极端边界（1600 宽，右协作 260、左正文 1296 > 70% = 1120）：写入前经 fitGroupWidth 夹到 1120，不写越界值。
    measured({ left: 1296, right: 260 });
    fireEvent.click(swapButton(), { detail: 1 });
    expect(getAppearance().rightWidth).toBe(1120);
    isFixed(group("left"), 1120);
  });

  it("勾选「交换区域时不修改布局宽度」且两组都是页面：互换不改 rightWidthSwapped，左右两栏宽度不变", () => {
    setAppearance({ swapKeepLayoutWidth: false });
    mount();
    twoPages();
    act(() => setAppearance({ swapKeepLayoutWidth: true, rightWidthSwapped: 560 }));
    isFixed(group("right"), 560);
    const third = within(group("left")).getByRole("textbox", { name: "章节正文" });
    const first = within(group("right")).getByRole("textbox", { name: "章节正文" });
    measured({ left: 800, right: 560 });

    fireEvent.click(swapButton(), { detail: 1 });
    expect(group("right")).toContainElement(third);
    expect(group("left")).toContainElement(first);
    expect(getAppearance().rightWidthSwapped).toBe(560);
    isFixed(group("right"), 560);
    takesTheRest(group("left"));
  });
});

describe("页面在右组：整页住在右组里，不再排成网格", () => {
  it("故事计划页四个视图、世界观页：互换以后整页在右组、协作在左组；没有一层写着 grid-area；左栏照旧在列表栏里", () => {
    mount("plan");
    fireEvent.click(swapButton(), { detail: 1 });
    expect(group("left")).toContainElement(collab());
    const noGrid = () => expect(document.querySelector('[style*="grid-area"]')).toBeNull();
    const inColumn = (rail: HTMLElement) => expect(rail.closest("[data-list-column]"), "左栏不在列表栏里").not.toBeNull();
    expect(group("right")).toContainElement(screen.getByRole("main"));
    inColumn(screen.getByRole("complementary", { name: "故事线" }));
    noGrid();
    for (const name of ["大纲", "时间轴", "时序图", "设定卡"]) {
      fireEvent.click(within(screen.getByRole("navigation", { name: "页面" })).getByRole("button", { name }));
      expect(tabsIn("left")).toEqual(["协作"]);
      noGrid();
    }
    // 设定卡总览那一块也整块在右组里。
    expect(group("right")).toContainElement(screen.getByTestId("world-list-scroll"));
  });
});

describe("底下那几样浮层跟着协作那一格", () => {
  it("输入框那一截在协作那一格最底下：互换前后都在协作里、是同一个节点、不带行内的左右", () => {
    mount();
    const bar = document.querySelector<HTMLElement>("[data-collab-dock]")!;
    expect(collab()).toContainElement(bar);
    expect(bar.style.left).toBe("");
    fireEvent.click(swapButton(), { detail: 1 });
    expect(document.querySelector("[data-collab-dock]")).toBe(bar);
    expect(collab()).toContainElement(bar);
    expect(bar.style.right).toBe("");
  });

  /*
    「收起后那颗按钮」~~换过时在中间那一格的右下角~~：协作到了左组时那颗按钮落在哪，跟第二期协作改版（单子第 5 节）一起定；第一期协作那一格照旧，
    这里只守协作在右组（新书默认）时的那一半。
  */
  it("收起后那颗按钮（没拖过时）：协作在右组时在窗口右下角（协作那一格的右下角）", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "收起协作栏" }));
    // 44 是按钮的边长，24 是离边的那道缝（`CollabDock` 的 `FAB_SIZE` / `FAB_MARGIN`）。
    expect(screen.getByRole("button", { name: "展开协作栏" }).style.left).toBe(`${1600 - 24 - 44}px`);
  });

  it("正文按钮条上的「字」：正文在右组时那一片往左长（往右长会伸出窗口；~~换到右边那一格时~~）", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "排版设置" }));
    expect(screen.getByRole("group", { name: "排版" }).className).toMatch(/\bleft-0\b/);
    fireEvent.click(screen.getByRole("button", { name: "排版设置" }));

    fireEvent.click(swapButton(), { detail: 1 });
    expect(group("right")).toContainElement(editor());
    fireEvent.click(screen.getByRole("button", { name: "排版设置" }));
    const panel = screen.getByRole("group", { name: "排版" });
    expect(panel.className).toMatch(/\bright-0\b/);
    expect(panel.className).not.toMatch(/\bleft-0\b/);
  });

  // ~~「浮窗按钮（没拖过时）：跟着底栏……」~~——作者 10-11 挪到窗口左下角；作者 11-14 批的左侧导航挪进图标栏左下角那一组。
  it("浮窗那一项在图标栏里，互换前后都一样（图标栏不跟着换）", () => {
    mount();
    const launcher = document.querySelector<HTMLElement>("[data-float-launcher]")!;
    expect(launcher.closest("[data-icon-rail]")).not.toBeNull();
    fireEvent.click(swapButton(), { detail: 1 });
    expect(document.querySelector<HTMLElement>("[data-float-launcher]")).toBe(launcher);
    expect(launcher.closest("[data-icon-rail]")).not.toBeNull();
  });
});
