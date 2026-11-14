import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_APPEARANCE,
  MIN_VISIBLE_CENTER_WIDTH,
  MIN_VISIBLE_COLLAB_WIDTH,
  getAppearance,
  setAppearance,
} from "../appearance";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import {
  CHRONOLOGY_MIN_WIDTH,
  DOCUMENT_MIN_WIDTH,
  OUTLINE_MIN_WIDTH,
  STORY_LINE_MIN_WIDTH,
  TIMELINE_MIN_WIDTH,
  WORLD_OVERVIEW_MIN_WIDTH,
} from "./paneFit";
import { VariantA } from "./VariantA";

/**
 * 右栏能拖到窗口宽的 70%；中间那一格被挤得太窄时盖一层模糊、内容照旧挂着（作者 2026-10-01：「右侧侧边栏的比例应该能至少拖动到
 * 60%甚至70%左右。中间部分如果被挤压得比较小，可以暂时不显示内容，只显示高斯模糊效果，等拖动达到最小可显示比例的时候再显示」）。
 *
 * jsdom 没有排版、没有 `ResizeObserver`：这里装一个假的，`resize(元素, 宽)` 就是「浏览器量到这一格这么宽」。问的是结构——谁被糊上
 * （`inert` + `data-squeezed`）、里面的节点是不是原来那一个、拉回来焦点和选区还没还、底栏挪没挪；真的 `filter: blur` 在真浏览器里量
 * （`e2e/pane-swap.spec.ts`）。
 */

type Observed = { callback: ResizeObserverCallback; targets: Set<Element> };
const observers = new Set<Observed>();

class FakeResizeObserver {
  private readonly own: Observed;
  constructor(callback: ResizeObserverCallback) {
    this.own = { callback, targets: new Set() };
    observers.add(this.own);
  }
  observe(target: Element) {
    this.own.targets.add(target);
  }
  unobserve(target: Element) {
    this.own.targets.delete(target);
  }
  disconnect() {
    this.own.targets.clear();
    observers.delete(this.own);
  }
}

/** 浏览器量到 `target` 这么宽：所有盯着它的观察者各收一条。 */
function resize(target: Element, width: number) {
  const entry = {
    target,
    borderBoxSize: [{ inlineSize: width, blockSize: 800 }],
    contentBoxSize: [{ inlineSize: width, blockSize: 800 }],
    contentRect: { width, height: 800 },
  } as unknown as ResizeObserverEntry;
  act(() => {
    for (const one of [...observers]) {
      if (one.targets.has(target)) one.callback([entry], one as unknown as ResizeObserver);
    }
  });
}

function watched(target: Element): boolean {
  return [...observers].some((one) => one.targets.has(target));
}

function isVeiled(node: Element) {
  expect(node.hasAttribute("inert"), "没盖上（inert）").toBe(true);
  expect(node.hasAttribute("data-squeezed"), "没盖上（data-squeezed）").toBe(true);
}

function isClear(node: Element) {
  expect(node.hasAttribute("inert"), "还盖着（inert）").toBe(false);
  expect(node.hasAttribute("data-squeezed"), "还盖着（data-squeezed）").toBe(false);
}

function mount(surface: "write" | "plan" | "world") {
  render(
    <SessionProvider work={work} initialSurface={surface}>
      <VariantA />
    </SessionProvider>,
  );
}

const collab = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const separator = () => screen.getByRole("separator", { name: "调整右侧栏宽度" });
const editor = () => screen.getByRole("textbox", { name: "章节正文" });
function writeColumn(): HTMLElement {
  const main = editor().closest("main");
  if (main === null) throw new Error("正文那一列不在");
  return main;
}
function collabBody(): HTMLElement {
  const body = collab().querySelector<HTMLElement>("[data-collab-body]");
  if (body === null) throw new Error("协作栏那一整块不在");
  return body;
}
const bar = () => document.querySelector<HTMLElement>("[data-collab-dock]")!;

const innerWidth = window.innerWidth;
beforeEach(() => {
  observers.clear();
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth });
});

/** jsdom 里没有 `setPointerCapture`，补空的（同 `appearance.test.tsx`）。 */
function stubPointerCapture() {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  const held = { set: proto.setPointerCapture, has: proto.hasPointerCapture, release: proto.releasePointerCapture };
  proto.setPointerCapture = () => undefined;
  proto.hasPointerCapture = () => true;
  proto.releasePointerCapture = () => undefined;
  return () => {
    proto.setPointerCapture = held.set;
    proto.hasPointerCapture = held.has;
    proto.releasePointerCapture = held.release;
  };
}

describe("右栏最宽到窗口宽的 70%", () => {
  it("往左拖：拖到 70% 停住，再拖也不动；线上报的上限就是这个数", () => {
    const undo = stubPointerCapture();
    mount("write");
    // 1600 的 70% 是 1120（左栏 232，「窗口减左栏」1368 更宽，不起作用）。
    expect(separator()).toHaveAttribute("aria-valuemax", "1120");

    fireEvent.pointerDown(separator(), { button: 0, clientX: 1200, pointerId: 1 });
    fireEvent.pointerMove(separator(), { clientX: 1200 - 700, pointerId: 1 });
    // 从缺省宽往左拖 700（缺省 ~~316~~ 400，作者 11-14（单子 order-collab-layout-abcf · A））。
    expect(getAppearance().rightWidth).toBe(DEFAULT_APPEARANCE.rightWidth + 700);
    fireEvent.pointerMove(separator(), { clientX: 1200 - 804, pointerId: 1 });
    expect(getAppearance().rightWidth).toBe(1120);
    fireEvent.pointerMove(separator(), { clientX: 1200 - 1100, pointerId: 1 });
    expect(getAppearance().rightWidth).toBe(1120);
    fireEvent.pointerUp(separator(), { pointerId: 1 });
    expect(collab().style.width).toBe("1120px");
    undo();
  });

  it("换过位置也是同一个上限：右边那一格（正文）也拉得到 70%，记在换过时那一个宽度上", () => {
    const undo = stubPointerCapture();
    act(() => setAppearance({ panesSwapped: true }));
    mount("write");
    fireEvent.pointerDown(separator(), { button: 0, clientX: 1200, pointerId: 1 });
    fireEvent.pointerMove(separator(), { clientX: 0, pointerId: 1 });
    fireEvent.pointerUp(separator(), { pointerId: 1 });
    expect(getAppearance().rightWidthSwapped).toBe(1120);
    expect(getAppearance().rightWidth).toBe(DEFAULT_APPEARANCE.rightWidth);
    const root = writeColumn().closest<HTMLElement>("[data-collab-dock-root]")!;
    expect(root.style.getPropertyValue("--pane-right-width")).toBe("1120px");
    undo();
  });
});

describe("中间那一格挤小了：盖一层、不卸", () => {
  it(`创作页（没换位置）：正文那一列窄过 ${MIN_VISIBLE_CENTER_WIDTH} 就糊上，里面还是原来那些节点；拉回来立刻恢复，焦点和光标还回去`, () => {
    mount("write");
    const column = writeColumn();
    const text = editor();
    const before = text.textContent;
    expect(before).not.toBe("");
    expect(watched(column)).toBe(true);

    // 作者在正文里点着、光标落在第 3 个字后面。
    act(() => text.focus());
    const caret = document.createRange();
    caret.setStart(text.firstChild!.firstChild ?? text.firstChild!, 3);
    caret.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(caret);
    const caretNode = caret.startContainer;

    resize(column, MIN_VISIBLE_CENTER_WIDTH);
    isClear(column);
    resize(column, MIN_VISIBLE_CENTER_WIDTH - 1);
    isVeiled(column);
    // 不卸：还是那一个编辑器节点、字一个没少；分界线、交换按钮在外面，不被糊（拖得回来）。
    expect(editor()).toBe(text);
    expect(text.textContent).toBe(before);
    expect(separator().closest("[inert]")).toBeNull();
    expect(screen.getByRole("button", { name: "把协作栏换到中间" }).closest("[inert]")).toBeNull();
    expect(collab().closest("[inert]")).toBeNull();

    // 浏览器给 `inert` 的那一格做的事：焦点挪走（jsdom 不做，这里照做一遍），选区也被别处换掉。
    act(() => text.blur());
    window.getSelection()!.removeAllRanges();

    resize(column, MIN_VISIBLE_CENTER_WIDTH + 80);
    isClear(column);
    expect(editor()).toBe(text);
    expect(document.activeElement).toBe(text);
    const back = window.getSelection()!;
    expect(back.rangeCount).toBe(1);
    expect(back.getRangeAt(0).startContainer).toBe(caretNode);
    expect(back.getRangeAt(0).startOffset).toBe(3);
  });

  it("挤小那一下焦点要是被别处拿走了（作者点了别处），拉回来不抢", () => {
    mount("write");
    const column = writeColumn();
    act(() => editor().focus());
    resize(column, 300);
    act(() => separator().focus());
    resize(column, 900);
    expect(document.activeElement).toBe(separator());
  });

  /*
    ~~「底栏、收起后那颗：中间糊上时挪到右边那一格（协作栏）底下；拉回来回到中间」~~——作者 11-14（单子 order-collab-layout-abcf · A）：输入框就在协作栏最底下，中间糊不糊
    它都不挪，也不带行内的左右。
  */
  it("输入框在协作栏最底下：中间那一列糊上、拉回来，它都在协作栏里不挪、不糊", () => {
    mount("write");
    const column = writeColumn();
    expect(collab()).toContainElement(bar());
    resize(column, 300);
    isVeiled(column);
    expect(collab()).toContainElement(bar());
    expect(bar().closest("[inert]")).toBeNull();
    expect(bar().style.left).toBe("");
    expect(bar().style.right).toBe("");
    resize(column, 900);
    expect(collab()).toContainElement(bar());
  });

  it(`换过位置：中间的协作栏窄过 ${MIN_VISIBLE_COLLAB_WIDTH} 糊上；那一条对话还是原来那个节点`, () => {
    act(() => setAppearance({ panesSwapped: true }));
    mount("write");
    const column = writeColumn();
    const body = collabBody();
    const pane = body.querySelector('[data-collab-slot="pane"]');
    expect(pane).not.toBeNull();
    expect(watched(body)).toBe(true);

    resize(body, MIN_VISIBLE_COLLAB_WIDTH);
    isClear(body);
    resize(body, MIN_VISIBLE_COLLAB_WIDTH - 1);
    isVeiled(body);
    isClear(column);
    // 线、交换按钮不在糊上的那一层里：拖得回来、换得回去。
    expect(separator().closest("[inert]")).toBeNull();
    expect(screen.getByRole("button", { name: "把协作栏换回右边" }).closest("[inert]")).toBeNull();
    expect(body.querySelector('[data-collab-slot="pane"]')).toBe(pane);

    resize(body, 600);
    isClear(body);
    expect(collabBody()).toBe(body);
    expect(body.querySelector('[data-collab-slot="pane"]')).toBe(pane);

    // 换回去：协作栏不在中间了，糊着也要撤掉、不再盯它；正文那一列照旧盯着（它这时回到中间）。
    resize(body, 100);
    isVeiled(body);
    act(() => setAppearance({ panesSwapped: false }));
    isClear(body);
    expect(watched(body)).toBe(false);
    expect(watched(column)).toBe(true);
  });

  /*
    右边那一格也糊（CONTROL 2026-10-01「窄了换紧凑摆法，窄到放不下再糊……右边那一格也适用」）：换过位置以后正文在右边那一格，作者把那一格
    拖窄，窄过同一个数（`MIN_VISIBLE_CENTER_WIDTH`）一样糊、一样不卸。它不在中间，**不报给底栏**：底栏照旧在协作栏底下。
  */
  it(`换过位置：正文在右边那一格窄过 ${MIN_VISIBLE_CENTER_WIDTH} 一样糊上、不卸；输入框在中间的协作栏里不挪`, () => {
    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 700 }));
    mount("write");
    const column = writeColumn();
    const text = editor();
    const before = text.textContent;
    expect(watched(column)).toBe(true);
    expect(collab()).toContainElement(bar());

    resize(column, MIN_VISIBLE_CENTER_WIDTH);
    isClear(column);
    resize(column, MIN_VISIBLE_CENTER_WIDTH - 1);
    isVeiled(column);
    expect(editor()).toBe(text);
    expect(text.textContent).toBe(before);
    isClear(collabBody());
    expect(separator().closest("[inert]")).toBeNull();
    // 输入框还在中间那一格（协作栏）最底下、没糊。
    expect(collab()).toContainElement(bar());
    expect(bar().closest("[inert]")).toBeNull();

    resize(column, 700);
    isClear(column);
  });

  it("故事计划页换过位置：管的是中间的协作栏，不是主体；协作栏糊上时输入框跟着它一起糊（~~挪到右边那一格~~）", () => {
    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 700 }));
    mount("plan");
    const body = collabBody();
    expect(watched(body)).toBe(true);
    expect(body).toContainElement(bar());
    resize(body, MIN_VISIBLE_COLLAB_WIDTH - 1);
    isVeiled(body);
    // 作者 11-14（单子 order-collab-layout-abcf · A）：输入框是协作栏最底下那一截，协作栏糊上它就在糊着的那一层里；拉宽就回来（「显示不下，拖宽就恢复」）。
    expect(bar().closest("[inert]")).toBe(body);
    resize(body, 500);
    isClear(body);
    expect(bar().closest("[inert]")).toBeNull();
  });

});

/**
 * 故事计划、世界观那几块**各有一个「再窄就没法用」的数**（`paneFit.ts`），量的是那一块自己（`data-pane-fit`，不算那一页自己的左栏），
 * 在中间、在右边那一格是同一个数（CONTROL 2026-10-01：「换没换、在中间还是在右边，同一套规矩」）。窄过它：没换位置时整个中间那一格糊上
 * （连左栏一起），底栏挪去右边；换过位置时右边那一格糊上，左栏、协作栏照常，底栏不动。
 */
describe("故事计划、世界观：按那一块自己的宽度糊，中间、右边同一个数", () => {
  const PLAN_VIEWS = [
    { tab: "故事线", min: STORY_LINE_MIN_WIDTH, rail: "故事线" },
    { tab: "大纲", min: OUTLINE_MIN_WIDTH, rail: "卷与章" },
    { tab: "时间轴", min: TIMELINE_MIN_WIDTH, rail: null },
    { tab: "时序图", min: CHRONOLOGY_MIN_WIDTH, rail: null },
  ] as const;

  function paneOf(name: string): HTMLElement {
    const found = document.querySelector<HTMLElement>(`[data-pane-fit="${name}"]`);
    if (found === null) throw new Error(`「${name}」那一块不在`);
    return found;
  }

  /** 没换位置时那一行里协作栏以外那一格：整个中间那一格。 */
  function centerCell(): HTMLElement {
    const row = collab().parentElement!;
    return [...row.children].find((child) => child !== collab()) as HTMLElement;
  }

  // ~~糊整个中间那一格（左栏一起）~~：作者 11-14 批的左侧导航，各页左栏住进了常驻的列表栏，不在中间那一格里，糊不到它。
  it("故事计划页没换位置：四个视图各按自己那一块的数糊整个中间那一格（左栏在列表栏里、不糊），输入框不挪；拉回来恢复", () => {
    mount("plan");
    for (const view of PLAN_VIEWS) {
      fireEvent.click(screen.getByRole("button", { name: view.tab }));
      const pane = paneOf(view.tab);
      const center = centerCell();
      expect(watched(pane), view.tab).toBe(true);
      expect(watched(center), `${view.tab}：量的是那一块，不是整个中间（那里面还有左栏）`).toBe(false);

      resize(pane, view.min);
      isClear(center);
      resize(pane, view.min - 1);
      isVeiled(center);
      isClear(pane);
      // 输入框在协作栏最底下，中间糊了它不挪、不糊（~~底栏挪去右边~~，作者 11-14（单子 order-collab-layout-abcf · A））。
      expect(collab(), view.tab).toContainElement(bar());
      expect(bar().closest("[inert]"), view.tab).toBeNull();
      expect(separator().closest("[inert]")).toBeNull();
      if (view.rail !== null) expect(screen.getByRole("complementary", { name: view.rail }).closest("[inert]"), `${view.tab}：左栏被糊进去了`).toBeNull();

      resize(pane, view.min + 200);
      isClear(center);
      expect(collab(), view.tab).toContainElement(bar());
    }
  });

  it("故事计划页换过位置：同一个数，糊的是右边那一格；左栏、协作栏照常点得动，底栏不挪", () => {
    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 700 }));
    mount("plan");
    for (const view of PLAN_VIEWS) {
      fireEvent.click(screen.getByRole("button", { name: view.tab }));
      const pane = paneOf(view.tab);
      expect(watched(pane), view.tab).toBe(true);

      resize(pane, view.min);
      isClear(pane);
      resize(pane, view.min - 1);
      isVeiled(pane);
      // ~~大纲连它顶上的抬头一起糊~~：那一条抬头 10-06 去掉了。
      if (view.rail !== null) expect(screen.getByRole("complementary", { name: view.rail }).closest("[inert]")).toBeNull();
      expect(collab().closest("[inert]")).toBeNull();
      isClear(collabBody());
      // 输入框在中间的协作栏（没糊）最底下。
      expect(collab(), view.tab).toContainElement(bar());
      expect(bar().closest("[inert]"), view.tab).toBeNull();

      resize(pane, view.min + 200);
      isClear(pane);
    }
  });

  it(`大纲开着章纲单编：那一块按正文类编辑器的数（${DOCUMENT_MIN_WIDTH}）糊，没换、换过都一样`, () => {
    for (const swapped of [false, true]) {
      act(() => setAppearance({ panesSwapped: swapped, rightWidthSwapped: 700 }));
      const view = render(
        <SessionProvider work={work} initialSurface="plan">
          <VariantA />
        </SessionProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "大纲" }));
      fireEvent.click(screen.getByRole("button", { name: "展开第1章全屏编辑" }));
      expect(screen.getByRole("region", { name: "第1章章纲文档" })).toBeInTheDocument();
      const pane = paneOf("大纲");
      const veil = swapped ? pane : centerCell();
      resize(pane, DOCUMENT_MIN_WIDTH);
      isClear(veil);
      resize(pane, DOCUMENT_MIN_WIDTH - 1);
      isVeiled(veil);
      resize(pane, DOCUMENT_MIN_WIDTH + 100);
      isClear(veil);
      view.unmount();
    }
  });

  it(`世界观页总览：设定卡那一块窄过 ${WORLD_OVERVIEW_MIN_WIDTH}——没换时糊整个中间那一格（清单一起），换过时只糊右边那一格`, () => {
    mount("world");
    const pane = paneOf("世界观");
    const overview = screen.getByTestId("world-list-scroll");
    expect(watched(pane)).toBe(true);
    resize(pane, WORLD_OVERVIEW_MIN_WIDTH);
    isClear(overview);
    resize(pane, WORLD_OVERVIEW_MIN_WIDTH - 1);
    isVeiled(overview);
    isClear(pane);
    expect(collab()).toContainElement(bar());
    resize(pane, 700);
    isClear(overview);

    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 700 }));
    const swappedPane = paneOf("世界观");
    /*
      换过位置时滚的是右边那一格（`scroll: "cell"`），卡在它里面往下长：糊它，量的照旧是里面那一块。~~糊里面那一块~~：它只有一格高，
      滚过一屏再挤窄，看得见的那一截一片空白、牌子在视口外（作者 10-11；真浏览器里的判据在 `e2e/squeeze-scrolled.spec.ts`）。
    */
    const rightCell = swappedPane.closest<HTMLElement>('[data-swap-cell="center"]')!;
    expect(watched(swappedPane)).toBe(true);
    resize(swappedPane, WORLD_OVERVIEW_MIN_WIDTH - 1);
    isVeiled(rightCell);
    isClear(swappedPane);
    isClear(screen.getByTestId("world-list-scroll"));
    expect(document.querySelector('[data-swap-cell="rail"]')!.closest("[inert]")).toBeNull();
    expect(collab()).toContainElement(bar());
    resize(swappedPane, WORLD_OVERVIEW_MIN_WIDTH);
    isClear(rightCell);
  });

  it(`世界观页单编参考资料：那一块窄过 ${DOCUMENT_MIN_WIDTH} 就糊上，没换、换过都一样`, () => {
    for (const swapped of [false, true]) {
      act(() => setAppearance({ panesSwapped: swapped, rightWidthSwapped: 700 }));
      const view = render(
        <SessionProvider work={work} initialSurface="world">
          <VariantA />
        </SessionProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "参考资料" }));
      fireEvent.click(screen.getByRole("button", { name: "展开参考资料正文全屏编辑" }));
      const doc = screen.getByRole("region", { name: "参考资料正文文档" });
      expect(watched(doc)).toBe(true);
      resize(doc, DOCUMENT_MIN_WIDTH);
      isClear(doc);
      resize(doc, DOCUMENT_MIN_WIDTH - 1);
      isVeiled(doc);
      expect(collab()).toContainElement(bar());
      expect(bar().closest("[inert]")).toBeNull();
      resize(doc, 700);
      isClear(doc);
      view.unmount();
    }
  });
});

/**
 * 糊着的那一格正中叠一张不糊的牌子（作者 10-06：「在因为大小缩小而虚化玻璃的界面上标明当前区域显示不下，请放大以恢复显示」）。
 *
 * 牌子是 `SqueezeNotice.tsx` 那一层看着 `data-squeezed` 摆的（`MutationObserver` 在同一个微任务检查点回调，真浏览器里和糊同一帧）：
 * 这里每次挤 / 拉之后先等一拍微任务再问。问的是它在不在、说的是不是那句、**在不在被糊的那一块外面**（在里面就跟着糊、跟着 `inert`）、
 * 拉宽之后还在不在。真的「看得清、背后糊着」在 `e2e/squeeze-notice.spec.ts` 里截图看。
 */
describe("糊着的那一格叠一张「显示不下」的牌子", () => {
  const notices = () => [...document.querySelectorAll<HTMLElement>("[data-squeeze-notice]")];
  /** 等 `MutationObserver` 那一拍（它在微任务里回调）。 */
  const settle = () => act(async () => {});

  /**
   * 那一张牌子：正好一张，说的就是那一句（一字不差，作者 10-06 改定；~~主句 + 副句~~），读屏是 status；不在被糊的那一块里、不在任何
   * `inert` 里、也不在任何糊着的那一层里。
   */
  async function expectNotice(veiled: HTMLElement) {
    await settle();
    expect(notices(), "牌子没出来（或不止一张）").toHaveLength(1);
    const notice = notices()[0];
    const status = within(notice).getByRole("status");
    expect(status.textContent).toBe("拓宽本栏宽度以完整显示");
    expect(veiled.contains(notice), "牌子放进了被糊的那一块里").toBe(false);
    expect(notice.closest("[inert]"), "牌子在 inert 里").toBeNull();
    expect(notice.closest("[data-squeezed]"), "牌子在糊着的那一层里").toBeNull();
    // 不挡拖分隔线。
    expect(notice).toHaveClass("pointer-events-none");
  }

  async function expectNoNotice() {
    await settle();
    expect(notices(), "拉宽之后牌子还在").toEqual([]);
  }

  it("创作页：正文那一列挤窄 → 正中一张牌子（在那一列外面、不 inert）；拉宽 → 没了", async () => {
    mount("write");
    await expectNoNotice();
    resize(writeColumn(), MIN_VISIBLE_CENTER_WIDTH - 1);
    isVeiled(writeColumn());
    await expectNotice(writeColumn());
    resize(writeColumn(), MIN_VISIBLE_CENTER_WIDTH + 100);
    isClear(writeColumn());
    await expectNoNotice();
  });

  it("换过位置：正文在右边那一格挤窄 → 同一张牌子（叠在右边那一格上）；拉宽 → 没了", async () => {
    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 700 }));
    mount("write");
    resize(writeColumn(), MIN_VISIBLE_CENTER_WIDTH - 1);
    isVeiled(writeColumn());
    await expectNotice(writeColumn());
    resize(writeColumn(), MIN_VISIBLE_CENTER_WIDTH + 100);
    await expectNoNotice();
  });

  it("换过位置：中间的协作栏挤窄 → 同一张牌子、同一句话；拉宽 → 没了", async () => {
    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 700 }));
    mount("write");
    resize(collabBody(), MIN_VISIBLE_COLLAB_WIDTH - 1);
    isVeiled(collabBody());
    await expectNotice(collabBody());
    resize(collabBody(), MIN_VISIBLE_COLLAB_WIDTH + 80);
    isClear(collabBody());
    await expectNoNotice();
  });

  it("故事计划页四个视图（没换：糊整个中间那一格；换过：糊右边那一格，大纲连顶上那条抬头也只一张）", async () => {
    for (const swapped of [false, true]) {
      act(() => setAppearance({ panesSwapped: swapped, rightWidthSwapped: 700 }));
      const view = render(
        <SessionProvider work={work} initialSurface="plan">
          <VariantA />
        </SessionProvider>,
      );
      for (const [tab, min] of [
        ["故事线", STORY_LINE_MIN_WIDTH],
        ["大纲", OUTLINE_MIN_WIDTH],
        ["时间轴", TIMELINE_MIN_WIDTH],
        ["时序图", CHRONOLOGY_MIN_WIDTH],
      ] as const) {
        fireEvent.click(screen.getByRole("button", { name: tab }));
        const pane = document.querySelector<HTMLElement>(`[data-pane-fit="${tab}"]`)!;
        resize(pane, min - 1);
        const veiled = swapped ? pane : (pane.closest("[data-squeezed]") as HTMLElement);
        expect(veiled, `${tab}：没糊`).not.toBeNull();
        await expectNotice(veiled);
        resize(pane, min + 200);
        await expectNoNotice();
      }
      view.unmount();
    }
  });

  it("世界观页：设定卡那一块挤窄（没换、换过）→ 一张牌子；拉宽 → 没了", async () => {
    mount("world");
    const pane = () => document.querySelector<HTMLElement>('[data-pane-fit="世界观"]')!;
    resize(pane(), WORLD_OVERVIEW_MIN_WIDTH - 1);
    await expectNotice(screen.getByTestId("world-list-scroll"));
    resize(pane(), 700);
    await expectNoNotice();

    act(() => setAppearance({ panesSwapped: true, rightWidthSwapped: 700 }));
    resize(pane(), WORLD_OVERVIEW_MIN_WIDTH - 1);
    // 换过位置糊的是右边那一格（滚的那一格），不是里面那一块（见上面「世界观页总览」那一条）。
    await expectNotice(pane().closest<HTMLElement>('[data-swap-cell="center"]')!);
    resize(pane(), 700);
    await expectNoNotice();
  });
});
