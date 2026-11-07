import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE, getAppearance, reloadAppearanceStore, setAppearance } from "../appearance";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { STORY_LINE_DETAILS_MIN_WIDTH, STORY_LINE_DETAILS_WIDTH, STORY_LINE_OUTLINE_MIN_WIDTH, STORY_LINE_SIDE_BY_SIDE_WIDTH } from "../variants/paneFit";
import { recordScrolls, restoreScrollProbe } from "../variants/scrollProbe";
import { VariantA } from "../variants/VariantA";
import { STORY_SPLIT_MIN_BOTTOM, STORY_SPLIT_MIN_TOP } from "./StorySplit";

/*
  大纲那一层（`OutlineWorkbench`）每画一次数一下：包一层探针（真组件照跑），数它被画了几次。
  ~~数 `model.outlineRows` 被调了几次~~（「每画一次就按线算一遍行」）：EXP-BATCH4 单 20 · B3 起大纲那一份按 `present` + 折叠 memo
  （`model.outlineView`，模块里头直接调 `outlineRows`、不经过这个导出），那一层重画了也不一定再算——数它就数不到「订阅了宽度、跟着重画」那一刀。
*/
const outlineRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("./OutlineWorkbench", async (importOriginal) => {
  const real = await importOriginal<typeof import("./OutlineWorkbench")>();
  return {
    ...real,
    OutlineWorkbench: (props: Parameters<typeof real.OutlineWorkbench>[0]) => {
      outlineRenders.count += 1;
      return real.OutlineWorkbench(props);
    },
  };
});

/**
 * 故事线那一块中间那条分隔线（`StorySplit.tsx`，作者 10-12）。真排版、真鼠标在 `e2e/story-split.spec.ts`；这里问 jsdom 问得到的几件事：
 *
 * - **拖线时大纲那一层一次都不重画**：只有分隔那一层订阅那两个数，大纲、详情是递进去的元素（单子第 6 条）。刀：让大纲那一层订阅宽度 / 比例，
 *   这里必须红。
 * - 两条线的读屏属性、方向键（Shift 大步）、双击复原、拖的时候按量到的范围夹、存下的是夹过的数。jsdom 不排版：给那一层、大纲、详情各安一个
 *   矩形（`layout`）。
 * - 画的时候夹写在那一层的 CSS 变量里：存的数原样、`clamp` 的两头是那两个具名常量。
 */

const PANE_WIDTH = 900;
const PANE_HEIGHT = 800;

function open() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
}

const split = () => {
  const found = document.querySelector<HTMLElement>("[data-story-split]");
  if (found === null) throw new Error("故事线那一块不在");
  return found;
};
const main = () => split().querySelector<HTMLElement>(":scope > main")!;
const details = () => split().querySelector<HTMLElement>(":scope > [data-plan-details]")!;
const widthLine = () => screen.getByRole("separator", { name: "调整节点详情宽度" });
const heightLine = () => screen.getByRole("separator", { name: "调整大纲与节点详情的分界" });

/** 给那一层、大纲、详情安矩形：这一块 900 × 800；详情 `detailsWidth` 宽（左右排，靠右）、大纲 `outlineHeight` 高（上下排，靠上）。 */
function layout({ detailsWidth = STORY_LINE_DETAILS_WIDTH, outlineHeight = 480 }: { detailsWidth?: number; outlineHeight?: number } = {}) {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  split().getBoundingClientRect = () => rect(0, 0, PANE_WIDTH, PANE_HEIGHT);
  main().getBoundingClientRect = () => rect(0, 0, PANE_WIDTH - detailsWidth, outlineHeight);
  details().getBoundingClientRect = () => rect(PANE_WIDTH - detailsWidth, 0, detailsWidth, PANE_HEIGHT - outlineHeight);
}

/** 按住线拖：一下按下、几下挪（每一下是一帧）、松手。 */
function drag(line: HTMLElement, axis: "x" | "y", steps: number[]) {
  const key = axis === "x" ? "clientX" : "clientY";
  fireEvent.pointerDown(line, { button: 0, [key]: 500, pointerId: 1 });
  for (const by of steps) fireEvent.pointerMove(line, { [key]: 500 + by, pointerId: 1 });
  fireEvent.pointerUp(line, { [key]: 500 + steps[steps.length - 1], pointerId: 1 });
}

const rowsCalls = () => outlineRenders.count;

describe("拖线时大纲那一层不重画", () => {
  it("左右排拖竖线：每一帧分隔那一层跟着变（CSS 变量里是新宽），大纲那一层一次都不画", () => {
    open();
    layout();
    expect(rowsCalls(), "大纲那一层压根没画过，探针没接上").toBeGreaterThan(0);
    const before = rowsCalls();
    drag(widthLine(), "x", [-10, -30, -60, -100]);
    expect(getAppearance().storyDetailsWidth).toBe(STORY_LINE_DETAILS_WIDTH + 100);
    expect(split().style.getPropertyValue("--story-details-width")).toContain(`${STORY_LINE_DETAILS_WIDTH + 100}px`);
    expect(rowsCalls() - before, "拖竖线时大纲那一层跟着重画了").toBe(0);
  });

  it("上下排拖横线：每一帧大纲的高（CSS 变量）跟着变，大纲那一层一次都不画", () => {
    open();
    layout();
    const before = rowsCalls();
    drag(heightLine(), "y", [10, 30, 60]);
    expect(getAppearance().storyOutlineShare).toBe(Math.round(((480 + 60) / PANE_HEIGHT) * 10000) / 10000);
    expect(split().style.getPropertyValue("--story-outline-height")).toContain(`${(Math.round(((480 + 60) / PANE_HEIGHT) * 10000) / 100).toString()}%`);
    expect(rowsCalls() - before, "拖横线时大纲那一层跟着重画了").toBe(0);
  });

  it("从别处改那两个数（另一个窗口、设置面板）也一样：只有分隔那一层画", () => {
    open();
    const before = rowsCalls();
    act(() => setAppearance({ storyDetailsWidth: 420 }));
    act(() => setAppearance({ storyOutlineShare: 0.4 }));
    expect(split().style.getPropertyValue("--story-details-width")).toContain("420px");
    expect(split().style.getPropertyValue("--story-outline-max")).toBe("none");
    expect(rowsCalls() - before).toBe(0);
  });
});

describe("挂上时不量", () => {
  /*
    jsdom 里没有 `ResizeObserver`：读屏那几个数不量，挂上这一下一个元素都不量。量了会混进别的测试记「量过谁」的探针（`scrollProbe.ts`）——
    大纲页那几条（`volumes.test.tsx`「左边那条快速道」）一开页先挂的是故事线这一块，探针拿「量过、不是容器」的头一个当被滚到的那一行，
    拿到的是这一层（门槛 2bf911f 上红过三条）。
  */
  it("没有 ResizeObserver 时，挂上故事线这一块一个元素都不量", () => {
    const probe = recordScrolls();
    try {
      open();
      expect(probe.measured.filter((el) => split().contains(el))).toEqual([]);
    } finally {
      restoreScrollProbe();
    }
  });
});

describe("两条线", () => {
  it("读屏：竖线 vertical、横线 horizontal，都能 Tab 到；排在大纲和详情中间", () => {
    open();
    expect(widthLine()).toHaveAttribute("aria-orientation", "vertical");
    expect(heightLine()).toHaveAttribute("aria-orientation", "horizontal");
    expect(widthLine()).toHaveAttribute("tabindex", "0");
    expect(heightLine()).toHaveAttribute("tabindex", "0");
    expect(widthLine().className).toContain("cursor-col-resize");
    expect(heightLine().className).toContain("cursor-row-resize");
    // 换摆法的那个宽度：竖线只在左右排时出，横线那一行只在上下排时出（容器查询，类名里写的是同一个数）。
    expect(widthLine().className.split(/\s+/)).toContain(`@min-[${STORY_LINE_SIDE_BY_SIDE_WIDTH}px]:block`);
    expect(heightLine().parentElement!.className.split(/\s+/)).toContain(`@min-[${STORY_LINE_SIDE_BY_SIDE_WIDTH}px]:hidden`);
    const order = [...split().children];
    expect(order.indexOf(main())).toBeLessThan(order.indexOf(widthLine()));
    expect(order.indexOf(widthLine())).toBeLessThan(order.indexOf(details()));
    // 拖的时候不选字、换光标；松手撤掉。
    layout();
    fireEvent.pointerDown(widthLine(), { button: 0, clientX: 500, pointerId: 1 });
    expect([document.body.style.userSelect, document.body.style.cursor]).toEqual(["none", "col-resize"]);
    fireEvent.pointerUp(widthLine(), { clientX: 500, pointerId: 1 });
    expect([document.body.style.userSelect, document.body.style.cursor]).toEqual(["", ""]);
    fireEvent.pointerDown(heightLine(), { button: 0, clientY: 500, pointerId: 1 });
    expect(document.body.style.cursor).toBe("row-resize");
    fireEvent.pointerUp(heightLine(), { clientY: 500, pointerId: 1 });
    expect(document.body.style.cursor).toBe("");
  });

  it("竖线：方向键挪 16、Shift 挪 64（往左详情变宽）；拖到两头按这一块的宽夹，存的是夹过的数；双击回到缺省", () => {
    open();
    layout();
    const line = widthLine();
    fireEvent.keyDown(line, { key: "ArrowLeft" });
    expect(getAppearance().storyDetailsWidth).toBe(STORY_LINE_DETAILS_WIDTH + 16);
    fireEvent.keyDown(line, { key: "ArrowLeft", shiftKey: true });
    expect(getAppearance().storyDetailsWidth).toBe(STORY_LINE_DETAILS_WIDTH + 80);
    fireEvent.keyDown(line, { key: "ArrowRight" });
    expect(getAppearance().storyDetailsWidth).toBe(STORY_LINE_DETAILS_WIDTH + 64);

    drag(line, "x", [-2000]);
    expect(getAppearance().storyDetailsWidth).toBe(PANE_WIDTH - STORY_LINE_OUTLINE_MIN_WIDTH);
    layout({ detailsWidth: PANE_WIDTH - STORY_LINE_OUTLINE_MIN_WIDTH });
    drag(line, "x", [3000]);
    expect(getAppearance().storyDetailsWidth).toBe(STORY_LINE_DETAILS_MIN_WIDTH);

    fireEvent.doubleClick(line);
    expect(getAppearance().storyDetailsWidth).toBeNull();
  });

  it("竖线：存的比这一块放得下的宽时，夹在边上再往外推不写——存的那个留着（这一块放宽了还要回到它）", () => {
    open();
    act(() => setAppearance({ storyDetailsWidth: 700 }));
    // 画出来是夹过的：900 − 352 = 548。
    layout({ detailsWidth: PANE_WIDTH - STORY_LINE_OUTLINE_MIN_WIDTH });
    drag(widthLine(), "x", [-40]);
    fireEvent.keyDown(widthLine(), { key: "ArrowLeft" });
    expect(getAppearance().storyDetailsWidth).toBe(700);
    // 往里拖：从画出来的那个宽起（548 − 20）。
    drag(widthLine(), "x", [20]);
    expect(getAppearance().storyDetailsWidth).toBe(PANE_WIDTH - STORY_LINE_OUTLINE_MIN_WIDTH - 20);
  });

  it("横线：方向键挪 16、Shift 挪 64；拖到两头停在下限（量不到时是两个保底的数），按这一块的高存比例；双击回到缺省", () => {
    open();
    layout();
    const line = heightLine();
    fireEvent.keyDown(line, { key: "ArrowUp" });
    expect(getAppearance().storyOutlineShare).toBe((480 - 16) / PANE_HEIGHT);
    layout({ outlineHeight: 464 });
    fireEvent.keyDown(line, { key: "ArrowDown", shiftKey: true });
    expect(getAppearance().storyOutlineShare).toBe((464 + 64) / PANE_HEIGHT);

    layout({ outlineHeight: 528 });
    drag(line, "y", [-2000]);
    expect(getAppearance().storyOutlineShare).toBe(Math.round((STORY_SPLIT_MIN_TOP / PANE_HEIGHT) * 10000) / 10000);
    layout({ outlineHeight: STORY_SPLIT_MIN_TOP });
    drag(line, "y", [2000]);
    expect(getAppearance().storyOutlineShare).toBe(Math.round(((PANE_HEIGHT - STORY_SPLIT_MIN_BOTTOM) / PANE_HEIGHT) * 10000) / 10000);

    fireEvent.doubleClick(line);
    expect(getAppearance().storyOutlineShare).toBeNull();
  });

  it("横线：此刻已经越过下限（没拖过时的 60% 压到了详情的下限里），再往外拖不动，往里拖照常", () => {
    open();
    // 大纲此刻 760 高：详情只剩 40，比下限（93）矮。
    layout({ outlineHeight: 760 });
    drag(heightLine(), "y", [30]);
    fireEvent.keyDown(heightLine(), { key: "ArrowDown" });
    expect(getAppearance().storyOutlineShare).toBeNull();
    drag(heightLine(), "y", [-10]);
    expect(getAppearance().storyOutlineShare).toBe(Math.round(((PANE_HEIGHT - STORY_SPLIT_MIN_BOTTOM) / PANE_HEIGHT) * 10000) / 10000);
  });

  it("两个数各记各的：拖竖线不动比例，拖横线不动宽", () => {
    open();
    act(() => setAppearance({ storyOutlineShare: 0.3, storyDetailsWidth: 400 }));
    layout({ detailsWidth: 400, outlineHeight: 240 });
    drag(widthLine(), "x", [-20]);
    expect(getAppearance()).toMatchObject({ storyDetailsWidth: 420, storyOutlineShare: 0.3 });
    drag(heightLine(), "y", [40]);
    expect(getAppearance()).toMatchObject({ storyDetailsWidth: 420, storyOutlineShare: (240 + 40) / PANE_HEIGHT });
  });
});

describe("画的时候夹（CSS 变量）", () => {
  it("没拖过：详情 348、夹在 [最窄, 这一块 − 352]；大纲没有高的变量（照原来按内容画、最多 60%）", () => {
    open();
    expect(split().style.getPropertyValue("--story-details-width")).toBe(
      `clamp(${STORY_LINE_DETAILS_MIN_WIDTH}px, ${STORY_LINE_DETAILS_WIDTH}px, calc(100% - ${STORY_LINE_OUTLINE_MIN_WIDTH}px))`,
    );
    expect(split().style.getPropertyValue("--story-outline-height")).toBe("");
    expect(main().className.split(/\s+/)).toEqual(expect.arrayContaining(["h-[var(--story-outline-height,auto)]", "max-h-[var(--story-outline-max,60%)]"]));
    expect(STORY_LINE_OUTLINE_MIN_WIDTH + STORY_LINE_DETAILS_WIDTH).toBe(STORY_LINE_SIDE_BY_SIDE_WIDTH);
  });

  it("存的数原样写进去（比放得下的宽也不改），夹交给 clamp；比例换成百分比、两头是保底的数", () => {
    open();
    act(() => setAppearance({ storyDetailsWidth: 1600, storyOutlineShare: 0.3125 }));
    expect(split().style.getPropertyValue("--story-details-width")).toBe(
      `clamp(${STORY_LINE_DETAILS_MIN_WIDTH}px, 1600px, calc(100% - ${STORY_LINE_OUTLINE_MIN_WIDTH}px))`,
    );
    expect(split().style.getPropertyValue("--story-outline-height")).toBe(`clamp(${STORY_SPLIT_MIN_TOP}px, 31.25%, calc(100% - ${STORY_SPLIT_MIN_BOTTOM}px))`);
    expect(getAppearance().storyDetailsWidth).toBe(1600);
  });
});

describe("外观设置里那两格", () => {
  it("缺省都是 null；存下去、刷新读回来还是", () => {
    expect(DEFAULT_APPEARANCE.storyDetailsWidth).toBeNull();
    expect(DEFAULT_APPEARANCE.storyOutlineShare).toBeNull();
    setAppearance({ storyDetailsWidth: 431, storyOutlineShare: 0.4375 });
    reloadAppearanceStore();
    expect(getAppearance()).toMatchObject({ storyDetailsWidth: 431, storyOutlineShare: 0.4375 });
  });

  it("读回来逐项过筛：写坏了的、越界的回到缺省，宽取整", () => {
    const read = (value: Record<string, unknown>) => {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify(value));
      reloadAppearanceStore();
      return getAppearance();
    };
    expect(read({ storyDetailsWidth: 400.6, storyOutlineShare: 0.5 })).toMatchObject({ storyDetailsWidth: 401, storyOutlineShare: 0.5 });
    for (const bad of ["400", -5, 0, 199, 4001, null, true]) {
      expect(read({ storyDetailsWidth: bad }).storyDetailsWidth, String(bad)).toBeNull();
    }
    for (const bad of ["0.5", 0, 0.04, 0.96, 1, null, false]) {
      expect(read({ storyOutlineShare: bad }).storyOutlineShare, String(bad)).toBeNull();
    }
  });
});
