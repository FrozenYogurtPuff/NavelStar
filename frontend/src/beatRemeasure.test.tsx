import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlainTextManuscript, REMEASURE_SETTLE_MS } from "./PlainTextManuscript";

/**
 * 节拍标签（和同一趟量出来的色带、选区高亮、淡黄落点）**跟着正文那一列的实际排版重量**（作者 2026-09-29：「节奏在正文中的显示严重
 * 错位了……刷新了一下又对了」）。
 *
 * jsdom 不排版，所以三样都桩：
 *
 * - `Range.getClientRects`：「此刻那一行在 (`lineLeft`, `lineTop`)」。改这两个数 = 真浏览器里正文重新折行 / 整栏挪了位置；标签不重量
 *   的话它停在旧值上。顺手数它被调了几次——每量一趟，这一章一拍就调一次，数它就是数量了几趟。
 * - `ResizeObserver`：jsdom 没有。桩一个能由测试「报尺寸」的，报法同浏览器：刚 `observe` 时报一次起点，之后每次变了再报。
 * - `document.fonts`：jsdom 也没有。桩成一个 `EventTarget`，测试自己发 `loadingdone`、自己把 `ready` 放行。
 *
 * 真浏览器那几种（拖左栏、拖右栏、样式热更新、窗口缩放）在 `e2e/beat-label-remeasure.spec.ts`。
 */

const TEXT = "第一段。\n第二段。\n第三段。";

let lineTop = 100;
let lineLeft = 40;
let rectCalls = 0;
const proto = Range.prototype as unknown as { getClientRects?: () => DOMRect[] };
const heldRects = proto.getClientRects;

class FakeResizeObserver {
  static live: FakeResizeObserver[] = [];
  readonly targets = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.live.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
  deliver(target: Element, width: number, height: number) {
    if (!this.targets.has(target)) return;
    this.callback([{ target, contentRect: { width, height } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
}

function report(target: Element, width: number, height: number) {
  act(() => {
    for (const observer of FakeResizeObserver.live) observer.deliver(target, width, height);
  });
}

type FakeFonts = EventTarget & { status: "loading" | "loaded"; ready: Promise<unknown> };

function installFonts(status: "loading" | "loaded"): { fonts: FakeFonts; release: () => void } {
  let release = () => undefined as void;
  const fonts = new EventTarget() as FakeFonts;
  fonts.status = status;
  fonts.ready = new Promise((resolve) => {
    release = () => {
      fonts.status = "loaded";
      resolve(fonts);
    };
  });
  Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
  return { fonts, release };
}

beforeEach(() => {
  lineTop = 100;
  lineLeft = 40;
  rectCalls = 0;
  proto.getClientRects = () => {
    rectCalls += 1;
    return [new DOMRect(lineLeft, lineTop, 120, 29)];
  };
  FakeResizeObserver.live = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  proto.getClientRects = heldRects;
  delete (document as unknown as { fonts?: unknown }).fonts;
});

function renderColumn() {
  const view = render(
    <PlainTextManuscript
      chapterKey="c1"
      chapterTitle="第一章"
      text={TEXT}
      resetSelectionToken={0}
      beatBands={[{ id: "b1", title: "未拆的信", range: { start: 5, end: 9 }, colorIndex: 0, active: false }]}
      onTextChange={() => undefined}
    />,
  );
  const editor = screen.getByRole("textbox");
  const scroll = editor.closest<HTMLElement>(".overflow-y-auto")!;
  // 刚 observe 时浏览器报的那一次起点。
  report(scroll, 700, 600);
  report(editor, 648, 900);
  const label = () => screen.getByRole("button", { name: "调整节拍「未拆的信」的正文范围" });
  return { view, editor, scroll, label };
}

/** 行顶往上让半道行间空隙（20px 下 14 / 2）、再让标签自己一半高（6）；左边让 3。 */
const expectedTop = (top: number) => `${top - 7 - 6}px`;
const expectedLeft = (left: number) => `${left - 3}px`;

function settle() {
  act(() => {
    vi.advanceTimersByTime(REMEASURE_SETTLE_MS + 20);
  });
}

describe("正文那一列的宽度变了（拖左栏、拖右栏、窗口缩放）", () => {
  it("滚动区报了新宽度：停下来之后量一次，标签跟到新位置；停下来之前不量", () => {
    const { scroll, label } = renderColumn();
    expect(label().style.left).toBe(expectedLeft(40));
    const before = rectCalls;

    // 左栏拖宽：正文那一栏整个往右挪了（居中的那一栏跟着滚动区变窄挪位置）。
    lineLeft = 106;
    report(scroll, 634, 600);
    act(() => {
      vi.advanceTimersByTime(REMEASURE_SETTLE_MS / 2);
    });
    expect(rectCalls).toBe(before);
    expect(label().style.left).toBe(expectedLeft(40));

    settle();
    expect(label().style.left).toBe(expectedLeft(106));
    expect(label().style.top).toBe(expectedTop(100));
  });

  it("滚动区只变了高度（查找条开合、抬头多一行）不量：标签的坐标是相对滚动区内容的，没动", () => {
    const { scroll } = renderColumn();
    const before = rectCalls;
    report(scroll, 700, 540);
    settle();
    expect(rectCalls).toBe(before);
  });

  it("正文那一框变了（样式热更新换了内边距、字号，折行变了）：宽或高一变就量", () => {
    const { editor, label } = renderColumn();
    lineTop = 143;
    report(editor, 648, 943);
    settle();
    expect(label().style.top).toBe(expectedTop(143));

    lineLeft = 128;
    report(editor, 560, 943);
    settle();
    expect(label().style.left).toBe(expectedLeft(128));
  });

  it("拖栏时每一帧都报一次（40 帧）：只量一次，不是每一帧量一次", () => {
    const { scroll, label } = renderColumn();
    // 先量出「量一趟调几次 getClientRects」。
    let before = rectCalls;
    report(scroll, 690, 600);
    settle();
    const perMeasure = rectCalls - before;
    expect(perMeasure).toBeGreaterThan(0);

    before = rectCalls;
    for (let frame = 1; frame <= 40; frame += 1) {
      lineLeft = 40 + frame;
      report(scroll, 690 - frame * 4, 600);
      act(() => {
        vi.advanceTimersByTime(16);
      });
    }
    settle();
    expect(rectCalls - before).toBe(perMeasure);
    expect(label().style.left).toBe(expectedLeft(80));
  });
});

describe("字体", () => {
  it("每加载完一批字体（loadingdone）量一次：字形换了，折行可能跟着变", () => {
    const { fonts } = installFonts("loaded");
    const { label } = renderColumn();
    lineTop = 60;
    act(() => {
      fonts.dispatchEvent(new Event("loadingdone"));
    });
    settle();
    expect(label().style.top).toBe(expectedTop(60));
  });

  it("挂上时还有字体在路上：等 ready 放行之后量一次", async () => {
    const { release } = installFonts("loading");
    const { label } = renderColumn();
    lineTop = 70;
    await act(async () => {
      release();
      await Promise.resolve();
      await Promise.resolve();
    });
    settle();
    expect(label().style.top).toBe(expectedTop(70));
  });
});

it("卸掉之后：再报尺寸、再来字体事件，都不量、不抛", () => {
  const { fonts } = installFonts("loaded");
  const { view, scroll, editor } = renderColumn();
  view.unmount();
  const before = rectCalls;
  report(scroll, 300, 600);
  report(editor, 200, 900);
  act(() => {
    fonts.dispatchEvent(new Event("loadingdone"));
  });
  settle();
  expect(rectCalls).toBe(before);
  expect(FakeResizeObserver.live.every((observer) => observer.targets.size === 0)).toBe(true);
});
