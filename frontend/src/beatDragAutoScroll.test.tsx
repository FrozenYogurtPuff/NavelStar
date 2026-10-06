import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTOSCROLL_BASE_SPEED,
  AUTOSCROLL_EDGE,
  AUTOSCROLL_MAX_SPEED,
  autoScrollSpeed,
} from "./beatDragAutoScroll";
import { PlainTextManuscript, type ManuscriptBeatBand } from "./PlainTextManuscript";
import { manuscriptPoint } from "./test-setup";
import type { BeatRangeUpdate, BeatTextRange } from "./types";

/**
 * 节拍模式里拖到正文滚动区上 / 下沿外，正文跟着滚（作者 10-06：「节拍编辑模式中，向上、向下拖动超出边界的时候，需要跟着滚动」）。
 *
 * jsdom 没有排版，几何照 `beatRangeDrag.test.tsx` 那一套桩出来，再加上**滚动**：
 * - 正文滚动区（外面那一层 `overflow-y-auto`）露出来的那一块固定在视口 0–200px，能滚 0–200（`scrollTop` 照浏览器夹在这一段里）；
 * - 正文 20 段、一段一行、一行 20px，跟着 `scrollTop` 往上挪：第 i 段在视口里的 top 是 `i * 20 - scrollTop`；
 * - `caretPositionFromPoint(x, y)` 按**滚过之后**的位置认段：`floor((y + scrollTop) / 20)`——指针不动、内容挪走了，底下那一段就换了。
 * - rAF 由测试一帧一帧推（`frames(n)`，每帧 16ms），不靠真时钟。
 */

const LINE = 20;
const LINES = 20;
const VIEW = 200;
const MAX_SCROLL = LINES * LINE - VIEW;
const TEXT = Array.from({ length: LINES }, (_, index) => `第${String(index).padStart(2, "0")}段字`).join("\n");
const LINE_STARTS = Array.from({ length: LINES }, (_, index) => index * 6);

const box = (top: number, height: number, left = 100, width = 300) =>
  ({
    top,
    left,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

let restore: Array<() => void> = [];
let queued: Array<{ id: number; run: FrameRequestCallback }> = [];
let nextFrame = 1;
let clock = 0;

beforeEach(() => {
  queued = [];
  nextFrame = 1;
  clock = 0;
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    const id = nextFrame++;
    queued.push({ id, run });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queued = queued.filter((frame) => frame.id !== id);
  });
});

afterEach(() => {
  restore.forEach((undo) => undo());
  restore = [];
  vi.unstubAllGlobals();
  delete (document as unknown as Record<string, unknown>).caretPositionFromPoint;
});

/** 推 `count` 帧，每帧 `step` ms（缺省 16，60Hz）。每一帧只跑上一帧排进来的那些回调（照浏览器）。 */
function frames(count: number, step = 16) {
  for (let index = 0; index < count; index += 1) {
    clock += step;
    const due = queued;
    queued = [];
    act(() => due.forEach((frame) => frame.run(clock)));
  }
}

const scroller = () => {
  const node = screen.getByRole("textbox", { name: "章节正文" }).closest(".overflow-y-auto");
  if (!(node instanceof HTMLElement)) throw new Error("没找到正文滚动区");
  return node;
};

/** 必须在 `render` 之前装：把手的位置是首帧 layout effect 里量出来的。 */
function installGeometry(options: { coveredEdges?: number; dockTop?: number } = {}) {
  let scrolled = 0;
  const heldElementBox = Element.prototype.getBoundingClientRect;
  const heldRects = Range.prototype.getClientRects;
  const heldRangeBox = Range.prototype.getBoundingClientRect;
  const heldScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");

  Object.defineProperty(Element.prototype, "scrollTop", {
    configurable: true,
    get(this: Element) {
      return this.classList.contains("overflow-y-auto") ? scrolled : 0;
    },
    set(this: Element, value: number) {
      if (this.classList.contains("overflow-y-auto")) {
        scrolled = Math.max(0, Math.min(MAX_SCROLL, value));
      }
    },
  });
  Element.prototype.getBoundingClientRect = function (this: Element) {
    // 滚动区自己不动；它里面的东西（正文那一列、撑满全章的那一层）跟着滚往上挪。
    if (this.classList.contains("overflow-y-auto")) return box(0, VIEW, 0, 500);
    // 底下浮着的协作栏：横着压在正文那一列上，上沿在 `dockTop`。
    if (this.hasAttribute("data-collab-dock")) return box(options.dockTop ?? VIEW, VIEW - (options.dockTop ?? VIEW), 50, 400);
    return box(-scrolled, LINES * LINE);
  };
  const chapterOffset = (node: Node, offset: number) => {
    const editor = document.querySelector('[aria-label="章节正文"]');
    if (editor === null) return offset;
    const probe = document.createRange();
    probe.selectNodeContents(editor);
    try {
      probe.setEnd(node, offset);
    } catch {
      return offset;
    }
    return probe.toString().length;
  };
  Range.prototype.getClientRects = function (this: Range) {
    const from = chapterOffset(this.startContainer, this.startOffset);
    const to = chapterOffset(this.endContainer, this.endOffset);
    return LINE_STARTS.map((start, index) => ({ start, end: start + 5, index }))
      .filter((line) => line.start < to && line.end > from)
      .map((line) => box(line.index * LINE - scrolled, LINE)) as unknown as DOMRectList;
  };
  Range.prototype.getBoundingClientRect = function () {
    return box(-scrolled, LINE);
  };
  (document as unknown as Record<string, unknown>).caretPositionFromPoint = (_x: number, y: number) => {
    // 可见区上下沿 `coveredEdges` 以内压着别的东西（拖着的把手、顶上的引用条）：命中测试探到的不是正文。
    const covered = options.coveredEdges ?? 0;
    if (covered > 0 && (y < covered || y > VIEW - covered)) return { offsetNode: document.body, offset: 0 };
    const line = Math.max(0, Math.min(LINES - 1, Math.floor((y + scrolled) / LINE)));
    const editor = document.querySelector('[aria-label="章节正文"]');
    if (editor === null) return null;
    const point = manuscriptPoint(editor as HTMLElement, LINE_STARTS[line]);
    return { offsetNode: point.node, offset: point.offset };
  };

  restore = [
    () => (Element.prototype.getBoundingClientRect = heldElementBox),
    () => (Range.prototype.getClientRects = heldRects),
    () => (Range.prototype.getBoundingClientRect = heldRangeBox),
    () => {
      if (heldScrollTop === undefined) delete (Element.prototype as unknown as Record<string, unknown>).scrollTop;
      else Object.defineProperty(Element.prototype, "scrollTop", heldScrollTop);
    },
  ];
  return {
    scrollTo: (value: number) => {
      scrolled = Math.max(0, Math.min(MAX_SCROLL, value));
    },
  };
}

type Ranges = Record<string, BeatTextRange | null>;
type Commit = { ranges: Ranges; reason: string };

/** 第 `from`–`to` 段（含）的字符范围。 */
const span = (from: number, to: number): BeatTextRange => ({ start: LINE_STARTS[from], end: LINE_STARTS[to] + 5 });
/** 一个范围的终点落在第几段。 */
const lastParagraph = (range: BeatTextRange | null) =>
  range === null ? null : LINE_STARTS.findIndex((start) => range.end <= start + 5);
const firstParagraph = (range: BeatTextRange | null) =>
  range === null ? null : LINE_STARTS.findIndex((start) => range.start <= start);

function Harness({
  initial,
  activeId,
  initialBeatSelection,
  onRanges,
  onCommit,
}: {
  initial: Ranges;
  activeId: string;
  initialBeatSelection: boolean;
  onRanges: (ranges: Ranges) => void;
  onCommit: (commit: Commit) => void;
}) {
  const [ranges, setRanges] = useState<Ranges>(initial);
  const apply = (updates: readonly BeatRangeUpdate[], reason: string | null) => {
    setRanges((current) => {
      const next = { ...current };
      updates.forEach((update) => {
        next[update.beatId] = update.range !== null && update.range.end > update.range.start ? update.range : null;
      });
      onRanges(next);
      if (reason !== null) onCommit({ ranges: next, reason });
      return next;
    });
  };
  const bands: readonly ManuscriptBeatBand[] = Object.keys(initial).map((id, index) => ({
    id,
    title: id,
    range: ranges[id],
    colorIndex: index,
    active: id === activeId,
  }));
  return (
    <PlainTextManuscript
      chapterKey="c1"
      chapterTitle="章"
      text={TEXT}
      resetSelectionToken={0}
      beatBands={bands}
      initialBeatSelection={initialBeatSelection}
      onTextChange={() => undefined}
      onBeatRangesDraft={(updates) => apply(updates, null)}
      onBeatRangesCommit={(updates, reason) => apply(updates, reason)}
    />
  );
}

function mount(
  initial: Ranges,
  activeId: string,
  options: { initialBeatSelection?: boolean; scrollTop?: number; coveredEdges?: number; dockTop?: number; dockHidden?: boolean } = {},
) {
  const geometry = installGeometry(options);
  geometry.scrollTo(options.scrollTop ?? 0);
  let current: Ranges = { ...initial };
  const commits: Commit[] = [];
  const harness = (
    <Harness
      initial={initial}
      activeId={activeId}
      initialBeatSelection={options.initialBeatSelection ?? false}
      onRanges={(next) => (current = next)}
      onCommit={(commit) => commits.push(commit)}
    />
  );
  render(
    options.dockTop === undefined ? (
      harness
    ) : (
      <div data-collab-dock-root="">
        {harness}
        <div data-collab-dock="" hidden={options.dockHidden ?? false} />
      </div>
    ),
  );
  return { current: () => current, commits, container: scroller() };
}

function handle(which: "起始" | "结束") {
  const found = screen.getAllByRole("slider").find((slider) => slider.getAttribute("aria-label")?.includes(which));
  if (found === undefined) throw new Error(`${which}把手没渲染出来`);
  return found;
}

const press = (target: HTMLElement, clientY: number) =>
  fireEvent.pointerDown(target, { pointerId: 1, clientX: 150, clientY });
const moveTo = (clientY: number, clientX = 150) =>
  fireEvent.pointerMove(window, { pointerId: 1, clientX, clientY });
const release = (clientY: number) => fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY });

/** 指针按住不动、连推几帧，每一帧之后 `scrollTop` 是多少。 */
function scrollTrail(container: HTMLElement, count: number) {
  const trail: number[] = [];
  for (let index = 0; index < count; index += 1) {
    frames(1);
    trail.push(container.scrollTop);
  }
  return trail;
}

const strictlyIncreasing = (values: readonly number[]) => values.every((value, index) => index === 0 || value > values[index - 1]);
const strictlyDecreasing = (values: readonly number[]) => values.every((value, index) => index === 0 || value < values[index - 1]);

describe("速度：越靠边越快，有上限", () => {
  it("中间不滚；进了边上那一条才滚，越深越快，往上为负、往下为正", () => {
    expect(autoScrollSpeed(100, 0, VIEW)).toBe(0);
    expect(autoScrollSpeed(VIEW - AUTOSCROLL_EDGE, 0, VIEW)).toBe(0);
    const near = autoScrollSpeed(VIEW - 10, 0, VIEW);
    const atEdge = autoScrollSpeed(VIEW, 0, VIEW);
    const outside = autoScrollSpeed(VIEW + 30, 0, VIEW);
    expect(0 < near && near < atEdge && atEdge < outside).toBe(true);
    expect(atEdge).toBe(AUTOSCROLL_BASE_SPEED);
    expect(autoScrollSpeed(-30, 0, VIEW)).toBe(-outside);
    expect(autoScrollSpeed(VIEW + 5000, 0, VIEW)).toBe(AUTOSCROLL_MAX_SPEED);
    expect(autoScrollSpeed(-5000, 0, VIEW)).toBe(-AUTOSCROLL_MAX_SPEED);
  });

  it("刚进边上那一条（每帧该挪不到一像素）：零头攒着，照样慢慢滚——滚动那一圈不随着每次重画重起", () => {
    const view = mount({ B: span(2, 3) }, "B");
    press(handle("结束"), 3 * LINE + LINE / 2);
    moveTo(VIEW - AUTOSCROLL_EDGE + 2); // 进带子 2px：每秒 25px，每帧 0.4px
    frames(60);
    expect(view.container.scrollTop).toBeGreaterThanOrEqual(15);
    expect(view.container.scrollTop).toBeLessThanOrEqual(30);
    release(VIEW - AUTOSCROLL_EDGE + 2);
  });

  it("两帧之间隔了很久（切走标签页再回来，rAF 停了两秒）：这一帧最多按 50ms 滚，不一下滚出去几屏", () => {
    const view = mount({ B: span(2, 3) }, "B");
    press(handle("结束"), 3 * LINE + LINE / 2);
    moveTo(VIEW + 30);
    frames(1);
    const before = view.container.scrollTop;
    frames(1, 2000);
    const jumped = view.container.scrollTop - before;
    // 这一处每秒 975px：按 50ms 是 48.75px（零头至多再进 1px）；按 2 秒算就是 1950px，一下滚到底。
    const capped = (autoScrollSpeed(VIEW + 30, 0, VIEW) * 50) / 1000;
    expect(jumped).toBeGreaterThan(0);
    expect(jumped).toBeLessThanOrEqual(Math.ceil(capped) + 1);
    release(VIEW + 30);
  });

  it("按时间滚，不按帧：同样 480ms，120Hz 和 60Hz 滚得一样远", () => {
    const scrolledIn = (count: number, step: number) => {
      const view = mount({ B: span(2, 3) }, "B");
      press(handle("结束"), 3 * LINE + LINE / 2);
      moveTo(VIEW + 30);
      frames(count, step);
      const scrolled = view.container.scrollTop;
      release(VIEW + 30);
      document.body.innerHTML = "";
      restore.forEach((undo) => undo());
      restore = [];
      return scrolled;
    };
    const sixty = scrolledIn(30, 16);
    const oneTwenty = scrolledIn(60, 8);
    expect(sixty).toBeGreaterThan(100);
    expect(Math.abs(oneTwenty - sixty)).toBeLessThanOrEqual(2);
  });

  it("拖着的时候：指针越出界，同样几帧滚得越多", () => {
    const deltaWhenPointerAt = (clientY: number) => {
      const view = mount({ B: span(2, 3) }, "B");
      press(handle("结束"), 3 * LINE + LINE / 2);
      moveTo(clientY);
      frames(5);
      const scrolled = view.container.scrollTop;
      release(clientY);
      document.body.innerHTML = "";
      restore.forEach((undo) => undo());
      restore = [];
      return scrolled;
    };
    const shallow = deltaWhenPointerAt(VIEW - 10);
    const deep = deltaWhenPointerAt(VIEW + 60);
    expect(shallow).toBeGreaterThan(0);
    expect(deep).toBeGreaterThan(shallow);
  });
});

describe("起止把手", () => {
  it("把终点把手拖到正文下沿外停住：鼠标不动也一帧帧往下滚，落点跟着走，松手后终点落在原本看不见的那一段，然后不再滚", () => {
    const view = mount({ A: span(0, 1), B: span(2, 3) }, "B");
    press(handle("结束"), 3 * LINE + LINE / 2);
    moveTo(VIEW + 30);
    const trail = scrollTrail(view.container, 8);
    expect(strictlyIncreasing([0, ...trail])).toBe(true); // 每一帧都滚，不是只在 pointermove 那一下
    // 落点跟着滚：终点是露在最下沿的那一段（夹进看得见的那一块），随着滚动往后走。
    const end = lastParagraph(view.current().B);
    expect(end).toBe(Math.floor((VIEW - 1 + view.container.scrollTop) / LINE));
    expect(end).toBeGreaterThan(9); // 一开始只露出第 0–9 段

    release(VIEW + 30);
    expect(view.commits.at(-1)?.reason).toBe("end");
    expect(lastParagraph(view.commits.at(-1)?.ranges.B ?? null)).toBe(end);
    expect(firstParagraph(view.commits.at(-1)?.ranges.B ?? null)).toBe(2);
    expect(view.commits.at(-1)?.ranges.A).toEqual(span(0, 1)); // 不改落下的语义：前一拍原样
    const stopped = view.container.scrollTop;
    frames(10);
    expect(view.container.scrollTop).toBe(stopped);
  });

  it("把起点把手拖到正文上沿外：往上滚，松手后起点落在原本看不见的那一段", () => {
    const view = mount({ B: span(14, 16) }, "B", { scrollTop: MAX_SCROLL });
    press(handle("起始"), 14 * LINE - MAX_SCROLL + LINE / 2);
    moveTo(-30);
    const trail = scrollTrail(view.container, 8);
    expect(strictlyDecreasing([MAX_SCROLL, ...trail])).toBe(true);
    release(-30);
    const start = firstParagraph(view.commits.at(-1)?.ranges.B ?? null);
    expect(view.commits.at(-1)?.reason).toBe("start");
    expect(start).toBe(Math.floor((1 + view.container.scrollTop) / LINE));
    expect(start).toBeLessThan(10); // 一开始只露出第 10–19 段
    expect(lastParagraph(view.commits.at(-1)?.ranges.B ?? null)).toBe(16);
  });

  it("指针停在边上那一条里（还没出界）：滚过之后落点按新的滚动位置重算，不停在滚之前那一段", () => {
    const view = mount({ B: span(2, 3) }, "B");
    press(handle("结束"), 3 * LINE + LINE / 2);
    moveTo(VIEW - 10); // 在下沿往里 10px：原地就探得到正文
    expect(lastParagraph(view.current().B)).toBe(9);
    frames(20);
    expect(view.container.scrollTop).toBeGreaterThan(LINE);
    expect(lastParagraph(view.current().B)).toBe(Math.floor((VIEW - 10 + view.container.scrollTop) / LINE));
    release(VIEW - 10);
    expect(lastParagraph(view.commits.at(-1)?.ranges.B ?? null)).toBeGreaterThan(9);
  });

  it("指针在正文中间：一点都不滚", () => {
    const view = mount({ B: span(2, 3) }, "B");
    press(handle("结束"), 3 * LINE + LINE / 2);
    moveTo(100);
    frames(10);
    expect(view.container.scrollTop).toBe(0);
    release(100);
  });

  it("取消（pointercancel）就停，范围回到拖之前", () => {
    const view = mount({ B: span(2, 3) }, "B");
    press(handle("结束"), 3 * LINE + LINE / 2);
    moveTo(VIEW + 30);
    frames(3);
    expect(view.container.scrollTop).toBeGreaterThan(0); // 停之前确实滚起来了
    fireEvent.pointerCancel(window, { pointerId: 1 });
    const stopped = view.container.scrollTop;
    frames(10);
    expect(view.container.scrollTop).toBe(stopped);
    expect(view.current().B).toEqual(span(2, 3));
  });

  it("这个指针失去捕获、窗口失焦：停滚（拖动照旧等松手）", () => {
    for (const lose of [
      () => fireEvent(window, new PointerEvent("lostpointercapture", { pointerId: 1 })),
      () => fireEvent(window, new FocusEvent("blur")),
    ]) {
      const view = mount({ B: span(2, 3) }, "B");
      press(handle("结束"), 3 * LINE + LINE / 2);
      moveTo(VIEW + 30);
      frames(3);
      expect(view.container.scrollTop).toBeGreaterThan(0);
      lose();
      const stopped = view.container.scrollTop;
      frames(10);
      expect(view.container.scrollTop).toBe(stopped);
      release(VIEW + 30);
      expect(view.commits.at(-1)?.reason).toBe("end");
      document.body.innerHTML = "";
      restore.forEach((undo) => undo());
      restore = [];
    }
  });

  it("可见区边上压着东西（命中测试探不到正文）：落点照样跟着滚动走——按每段的矩形认，不靠命中测试", () => {
    const view = mount({ B: span(2, 3) }, "B", { coveredEdges: 12 });
    press(handle("结束"), 3 * LINE + LINE / 2);
    moveTo(VIEW + 30);
    frames(20);
    expect(view.container.scrollTop).toBeGreaterThan(2 * LINE);
    expect(lastParagraph(view.current().B)).toBe(Math.floor((VIEW - 1 + view.container.scrollTop) / LINE));
    release(VIEW + 30);
    expect(lastParagraph(view.commits.at(-1)?.ranges.B ?? null)).toBeGreaterThan(9);
  });

  it("底下浮着协作栏：拖到它上面就算出了正文下沿，跟着滚，落点是它上面露出来的最后一段；它收着时同一处不滚", () => {
    const covered = mount({ B: span(2, 3) }, "B", { dockTop: 150 });
    press(handle("结束"), 3 * LINE + LINE / 2);
    moveTo(130); // 离协作栏上沿 20px：在边上那一条里
    frames(20);
    expect(covered.container.scrollTop).toBeGreaterThan(0);
    // 指针还在协作栏上面（看得见的正文里）：落点是指针底下那一段，跟着滚动往后走。
    expect(lastParagraph(covered.current().B)).toBe(Math.floor((130 + covered.container.scrollTop) / LINE));
    moveTo(VIEW - 10); // 拖到协作栏上：落点是它上面露出来的最后一段
    frames(5);
    expect(lastParagraph(covered.current().B)).toBe(Math.floor((150 - 1 + covered.container.scrollTop) / LINE));
    release(VIEW - 10);
    document.body.innerHTML = "";
    restore.forEach((undo) => undo());
    restore = [];

    const collapsed = mount({ B: span(2, 3) }, "B", { dockTop: 150, dockHidden: true });
    press(handle("结束"), 3 * LINE + LINE / 2);
    moveTo(130); // 协作栏收着：离正文滚动区下沿 70px，不在边上
    frames(20);
    expect(collapsed.container.scrollTop).toBe(0);
    release(130);
  });

  it("别的指针失去捕获不算", () => {
    const view = mount({ B: span(2, 3) }, "B");
    press(handle("结束"), 3 * LINE + LINE / 2);
    moveTo(VIEW + 30);
    frames(2);
    fireEvent(window, new PointerEvent("lostpointercapture", { pointerId: 7 }));
    const before = view.container.scrollTop;
    frames(3);
    expect(view.container.scrollTop).toBeGreaterThan(before);
    release(VIEW + 30);
  });
});

describe("正文上拖范围", () => {
  it("初始选区模式：从第 8 段按下往下拖出正文，停住也接着滚，松手后范围一直到原本看不见的那一段", () => {
    const view = mount({ B: null }, "B", { initialBeatSelection: true });
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    press(editor, 8 * LINE + LINE / 2);
    moveTo(VIEW + 30);
    const trail = scrollTrail(view.container, 8);
    expect(strictlyIncreasing([0, ...trail])).toBe(true);
    release(VIEW + 30);
    const committed = view.commits.at(-1);
    expect(committed?.reason).toBe("initial");
    expect(firstParagraph(committed?.ranges.B ?? null)).toBe(8);
    expect(lastParagraph(committed?.ranges.B ?? null)).toBe(Math.floor((VIEW - 1 + view.container.scrollTop) / LINE));
    expect(lastParagraph(committed?.ranges.B ?? null)).toBeGreaterThan(9);
    const stopped = view.container.scrollTop;
    frames(10);
    expect(view.container.scrollTop).toBe(stopped);
  });

  it("调整模式：在正文上往上拖出上沿，往上滚，松手后范围的起点在原本看不见的那一段", () => {
    const view = mount({ B: span(14, 16) }, "B", { scrollTop: MAX_SCROLL });
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    press(editor, 15 * LINE - MAX_SCROLL + LINE / 2);
    moveTo(-30);
    const trail = scrollTrail(view.container, 8);
    expect(strictlyDecreasing([MAX_SCROLL, ...trail])).toBe(true);
    release(-30);
    const committed = view.commits.at(-1);
    expect(committed?.reason).toBe("drag");
    expect(firstParagraph(committed?.ranges.B ?? null)).toBe(Math.floor((1 + view.container.scrollTop) / LINE));
    expect(firstParagraph(committed?.ranges.B ?? null)).toBeLessThan(10);
  });

  it("Esc 取消初始选区：停滚", () => {
    const view = mount({ B: null }, "B", { initialBeatSelection: true });
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    press(editor, 8 * LINE + LINE / 2);
    moveTo(VIEW + 30);
    frames(3);
    expect(view.container.scrollTop).toBeGreaterThan(0);
    fireEvent.keyDown(window, { key: "Escape" });
    const stopped = view.container.scrollTop;
    frames(10);
    expect(view.container.scrollTop).toBe(stopped);
  });
});
