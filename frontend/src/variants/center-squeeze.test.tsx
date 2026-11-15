import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_APPEARANCE,
  MIN_VISIBLE_CENTER_WIDTH,
  getAppearance,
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

/*
  作者 11-15 批的标签页（单子 order-tabs）起没有「换过位置」了：左右互换是两组整组对换（`TabSwapButton`），协作那一格定宽、不再夹在中间被挤
  （`tabs/tabModel.ts` 的 `fixedGroup`：协作窄、页面宽）。原来「没换 / 换过」那两半，现在是「页面在左组 / 在右组」——同一套规矩、同一个数，
  换法是点那颗互换按钮。~~换过位置：中间的协作栏窄过 260 糊上~~：协作那一格不会在中间被挤，不再盯它的宽（下面「正文在右组」那一条问这件事）。
*/
const swapButton = () => screen.getByRole("button", { name: "左右两栏互换" });
const group = (side: "left" | "right") => document.querySelector<HTMLElement>(`[data-tab-group="${side}"]`)!;
/** 把页面那一组换到右组（协作到左组）。页面整页重挂：之后要重新取节点。 */
const toRight = () => fireEvent.click(swapButton(), { detail: 1 });

/** 两组都放页面：左组开第 3 章、互换、关掉协作、从空状态「打开正文」——第 3 章挪回左组，右组留着第 1 章。 */
function twoPages() {
  const tree = screen.getAllByRole("complementary")[0];
  fireEvent.click(within(tree).getByText("青绫纸").closest("button")!);
  toRight();
  fireEvent.click(screen.getByRole("button", { name: "关闭「协作」" }));
  fireEvent.click(within(group("left")).getByRole("button", { name: "打开正文" }));
}

describe("定宽那一组最宽到窗口宽的 70%", () => {
  it("协作在右组：往左拖到 70% 停住，再拖也不动；线上报的上限就是这个数", () => {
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
    // ~~`collab().style.width`~~：宽写在协作那一格所在的那一组上（标签页）。
    expect(group("right").style.width).toBe("1120px");
    undo();
  });

  it("两组都是页面（~~换过位置~~）：右组那一页也拉得到 70%，记在右组放页面那一个宽度上（`rightWidthSwapped`），协作那一个宽不动", () => {
    const undo = stubPointerCapture();
    mount("write");
    twoPages();
    fireEvent.pointerDown(separator(), { button: 0, clientX: 1200, pointerId: 1 });
    fireEvent.pointerMove(separator(), { clientX: 0, pointerId: 1 });
    fireEvent.pointerUp(separator(), { pointerId: 1 });
    expect(getAppearance().rightWidthSwapped).toBe(1120);
    expect(getAppearance().rightWidth).toBe(DEFAULT_APPEARANCE.rightWidth);
    expect(group("right").style.width).toBe("1120px");
    undo();
  });
});

describe("页面挤小了：盖一层、不卸（左组、右组同一套）", () => {
  it(`正文在左组：正文那一列窄过 ${MIN_VISIBLE_CENTER_WIDTH} 就糊上，里面还是原来那些节点；拉回来立刻恢复，焦点和光标还回去`, () => {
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
    // 不卸：还是那一个编辑器节点、字一个没少；分界线、互换按钮在外面，不被糊（拖得回来、换得过去）。
    expect(editor()).toBe(text);
    expect(text.textContent).toBe(before);
    expect(separator().closest("[inert]")).toBeNull();
    expect(swapButton().closest("[inert]")).toBeNull();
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
  it("输入框在协作栏最底下：正文那一列糊上、拉回来，它都在协作栏里不挪、不糊", () => {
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

  /*
    右边那一格也糊（CONTROL 2026-10-01「窄了换紧凑摆法，窄到放不下再糊……右边那一格也适用」）：~~换过位置以后~~ 正文在右组，窄过同一个数一样糊、一样不卸。
    ~~换过位置：中间的协作栏窄过 260 糊上~~：协作那一格在左组、定宽，不在中间被挤，不再盯它的宽度。
  */
  it(`正文在右组（互换以后）：窄过 ${MIN_VISIBLE_CENTER_WIDTH} 一样糊上、不卸；协作那一格在左组、定宽，不盯它的宽度；输入框在协作里不挪、不糊`, () => {
    mount("write");
    toRight();
    expect(group("right")).toContainElement(editor());
    const column = writeColumn();
    const text = editor();
    const before = text.textContent;
    expect(watched(column)).toBe(true);
    expect(watched(collabBody())).toBe(false);
    expect(collab()).toContainElement(bar());

    resize(column, MIN_VISIBLE_CENTER_WIDTH);
    isClear(column);
    resize(column, MIN_VISIBLE_CENTER_WIDTH - 1);
    isVeiled(column);
    expect(editor()).toBe(text);
    expect(text.textContent).toBe(before);
    isClear(collabBody());
    expect(separator().closest("[inert]")).toBeNull();
    expect(swapButton().closest("[inert]")).toBeNull();
    expect(collab()).toContainElement(bar());
    expect(bar().closest("[inert]")).toBeNull();

    resize(column, 700);
    isClear(column);
  });
});

/**
 * 故事计划、世界观那几块**各有一个「再窄就没法用」的数**（`paneFit.ts`），量的是那一块自己（`data-pane-fit`，不算那一页自己的左栏），
 * ~~在中间、在右边那一格~~ 在左组、在右组是同一个数。窄过它糊那一页（左栏在列表栏里、不糊），协作那一格、输入框不动。
 */
describe("故事计划、世界观：按那一块自己的宽度糊，左组、右组同一个数", () => {
  const PLAN_VIEWS = [
    { tab: "故事线", min: STORY_LINE_MIN_WIDTH, rail: "故事线" },
    { tab: "大纲", min: OUTLINE_MIN_WIDTH, rail: "卷与章" },
    { tab: "时间轴", min: TIMELINE_MIN_WIDTH, rail: null },
    { tab: "时序图", min: CHRONOLOGY_MIN_WIDTH, rail: null },
  ] as const;
  const SIDES = ["left", "right"] as const;

  function paneOf(name: string): HTMLElement {
    const found = document.querySelector<HTMLElement>(`[data-pane-fit="${name}"]`);
    if (found === null) throw new Error(`「${name}」那一块不在`);
    return found;
  }

  /** 页面那一组（`side`）里糊着的那一层：正好一层、在那一组里。 */
  function veiledIn(side: "left" | "right"): HTMLElement {
    const found = [...document.querySelectorAll<HTMLElement>("[data-squeezed]")];
    expect(found, "没糊（或糊了不止一层）").toHaveLength(1);
    expect(group(side), "糊的不在页面那一组里").toContainElement(found[0]);
    isVeiled(found[0]);
    return found[0];
  }

  function nothingVeiled() {
    expect(document.querySelectorAll("[data-squeezed]")).toHaveLength(0);
  }

  function openOn(surface: "plan" | "world", side: "left" | "right") {
    const view = render(
      <SessionProvider work={work} initialSurface={surface}>
        <VariantA />
      </SessionProvider>,
    );
    if (side === "right") toRight();
    return view;
  }

  // ~~糊整个中间那一格（左栏一起）~~：作者 11-14 批的左侧导航，各页左栏住进了常驻的列表栏，糊不到它。
  it("故事计划页四个视图（左组、右组）：各按自己那一块的数糊那一页（左栏在列表栏里、不糊），协作、输入框、分隔线不动；拉回来恢复", () => {
    for (const side of SIDES) {
      const view = openOn("plan", side);
      for (const plan of PLAN_VIEWS) {
        fireEvent.click(screen.getByRole("button", { name: plan.tab }));
        const pane = paneOf(plan.tab);
        expect(group(side), `${side} ${plan.tab}`).toContainElement(pane);
        expect(watched(pane), `${side} ${plan.tab}`).toBe(true);

        resize(pane, plan.min);
        nothingVeiled();
        resize(pane, plan.min - 1);
        const veiled = veiledIn(side);
        expect(veiled.contains(pane) || veiled === pane, `${side} ${plan.tab}：糊的不是这一页`).toBe(true);
        expect(collab(), plan.tab).toContainElement(bar());
        expect(bar().closest("[inert]"), plan.tab).toBeNull();
        expect(collab().closest("[inert]")).toBeNull();
        expect(separator().closest("[inert]")).toBeNull();
        if (plan.rail !== null) expect(screen.getByRole("complementary", { name: plan.rail }).closest("[inert]"), `${plan.tab}：左栏被糊进去了`).toBeNull();

        resize(pane, plan.min + 200);
        nothingVeiled();
      }
      view.unmount();
    }
  });

  it(`大纲开着章纲单编（左组、右组）：那一块按正文类编辑器的数（${DOCUMENT_MIN_WIDTH}）糊`, () => {
    for (const side of SIDES) {
      const view = openOn("plan", side);
      fireEvent.click(screen.getByRole("button", { name: "大纲" }));
      fireEvent.click(screen.getByRole("button", { name: "展开第1章全屏编辑" }));
      expect(screen.getByRole("region", { name: "第1章章纲文档" })).toBeInTheDocument();
      const pane = paneOf("大纲");
      resize(pane, DOCUMENT_MIN_WIDTH);
      nothingVeiled();
      resize(pane, DOCUMENT_MIN_WIDTH - 1);
      veiledIn(side);
      resize(pane, DOCUMENT_MIN_WIDTH + 100);
      nothingVeiled();
      view.unmount();
    }
  });

  it(`世界观页总览（左组、右组）：设定卡那一块窄过 ${WORLD_OVERVIEW_MIN_WIDTH} 糊总览那一层（清单在列表栏里、不糊）`, () => {
    for (const side of SIDES) {
      const view = openOn("world", side);
      const pane = paneOf("世界观");
      const overview = screen.getByTestId("world-list-scroll");
      expect(group(side)).toContainElement(overview);
      expect(watched(pane)).toBe(true);
      resize(pane, WORLD_OVERVIEW_MIN_WIDTH);
      isClear(overview);
      resize(pane, WORLD_OVERVIEW_MIN_WIDTH - 1);
      isVeiled(overview);
      isClear(pane);
      expect(document.querySelector("[data-world-list]")!.closest("[inert]")).toBeNull();
      expect(collab()).toContainElement(bar());
      resize(pane, 700);
      isClear(overview);
      view.unmount();
    }
  });

  it(`世界观页单编参考资料（左组、右组）：那一块窄过 ${DOCUMENT_MIN_WIDTH} 就糊上`, () => {
    for (const side of SIDES) {
      const view = openOn("world", side);
      fireEvent.click(screen.getByRole("button", { name: "参考资料" }));
      fireEvent.click(screen.getByRole("button", { name: "展开参考资料正文全屏编辑" }));
      const doc = screen.getByRole("region", { name: "参考资料正文文档" });
      expect(group(side)).toContainElement(doc);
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

  it("正文在左组：正文那一列挤窄 → 正中一张牌子（在那一列外面、不 inert）；拉宽 → 没了", async () => {
    mount("write");
    await expectNoNotice();
    resize(writeColumn(), MIN_VISIBLE_CENTER_WIDTH - 1);
    isVeiled(writeColumn());
    await expectNotice(writeColumn());
    resize(writeColumn(), MIN_VISIBLE_CENTER_WIDTH + 100);
    isClear(writeColumn());
    await expectNoNotice();
  });

  it("正文在右组（~~换过位置~~）：挤窄 → 同一张牌子；拉宽 → 没了", async () => {
    mount("write");
    toRight();
    resize(writeColumn(), MIN_VISIBLE_CENTER_WIDTH - 1);
    isVeiled(writeColumn());
    await expectNotice(writeColumn());
    resize(writeColumn(), MIN_VISIBLE_CENTER_WIDTH + 100);
    await expectNoNotice();
  });

  // ~~换过位置：中间的协作栏挤窄 → 同一张牌子~~：协作那一格定宽、不在中间被挤（见文件上面那一段）。

  it("故事计划页四个视图（左组、右组）：挤窄 → 一张牌子；拉宽 → 没了", async () => {
    for (const side of ["left", "right"] as const) {
      const view = render(
        <SessionProvider work={work} initialSurface="plan">
          <VariantA />
        </SessionProvider>,
      );
      if (side === "right") toRight();
      for (const [tab, min] of [
        ["故事线", STORY_LINE_MIN_WIDTH],
        ["大纲", OUTLINE_MIN_WIDTH],
        ["时间轴", TIMELINE_MIN_WIDTH],
        ["时序图", CHRONOLOGY_MIN_WIDTH],
      ] as const) {
        fireEvent.click(screen.getByRole("button", { name: tab }));
        const pane = document.querySelector<HTMLElement>(`[data-pane-fit="${tab}"]`)!;
        resize(pane, min - 1);
        const veiled = pane.closest<HTMLElement>("[data-squeezed]");
        expect(veiled, `${side} ${tab}：没糊`).not.toBeNull();
        await expectNotice(veiled!);
        resize(pane, min + 200);
        await expectNoNotice();
      }
      view.unmount();
    }
  });

  it("世界观页：设定卡那一块挤窄（左组、右组）→ 一张牌子；拉宽 → 没了", async () => {
    for (const side of ["left", "right"] as const) {
      const view = render(
        <SessionProvider work={work} initialSurface="world">
          <VariantA />
        </SessionProvider>,
      );
      if (side === "right") toRight();
      const pane = () => document.querySelector<HTMLElement>('[data-pane-fit="世界观"]')!;
      resize(pane(), WORLD_OVERVIEW_MIN_WIDTH - 1);
      await expectNotice(screen.getByTestId("world-list-scroll"));
      resize(pane(), 700);
      await expectNoNotice();
      view.unmount();
    }
  });
});
