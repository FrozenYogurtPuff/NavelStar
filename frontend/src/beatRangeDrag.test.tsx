import { useState } from "react";
import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PlainTextManuscript,
  type ManuscriptBeatBand,
} from "./PlainTextManuscript";
import { manuscriptParagraphRanges, paragraphs } from "./manuscript";
import { manuscriptPoint, selectManuscriptRange } from "./test-setup";
import type {
  BeatRangeUpdate,
  BeatTextRange,
  ManuscriptSelection,
} from "./types";

/**
 * 在编辑器里拖节拍范围。两条现场缺陷都钉在这里。
 *
 * 作者报的两件事:
 *  A. 节拍句柄拖不动;
 *  B. 四行已经属于节拍 A,选中一个**没有范围**的节拍 B,在选区模式下只拖后两行,
 *     **B 抢走了 A 的整段范围**。
 *
 * 两条同源,根因不在这个组件里,在 `manuscript.ts` 的段落模型:分隔符原来是
 * `/\n(?:[\t ]*\n)+/g`,**只按空行切段**。而作者是按回车换行写的——一次回车在
 * `innerText` 里只有**一个** `\n`(在真浏览器里量过:contentEditable 的 Enter
 * 生成 `<div>` 块,块之间是单个 `\n`)。于是整章是**一个段落**:句柄只有一个档位
 * (现场 DOM 上就写着 `aria-valuemin="1" aria-valuemax="1"`),而
 * `updatesForInitialRange` 给 A 算的剩余是 `rangeFromParagraphs(paragraphs, 0, -1)`
 * —— `endIndex < startIndex`,得 `null`,A 被整段清零。
 *
 * 作者拍板选甲:**回车即分段**,`+` 改成 `*`。这个文件从此守着两件事别再退回去。
 *
 * 下面两条**对照**是同样的桩、同样的拖动,只把文本换成真有空行分段的。
 * 没有它们,上面两条的红只能证明「什么都没发生」,不能证明缺陷存在
 * (`.trellis/spec/guides/can-this-check-fail.md`)。
 */

/** 每行 5 个字。jsdom 没有排版,「行」是这里定义出来的。 */
const LINE_HEIGHT = 20;
const LINE_LENGTH = 5;

type Layout = {
  readonly text: string;
  /** 每一视觉行在文本里的起点。 */
  readonly lineStarts: readonly number[];
};

/** 按回车换行写的四行:单个 `\n`,在段落模型里是**一个**段落。 */
const TYPED_LINES: Layout = {
  text: "第一行文字\n第二行文字\n第三行文字\n第四行文字",
  lineStarts: [0, 6, 12, 18],
};

/** 对照:真有空行分段的四段。 */
const BLANK_LINES: Layout = {
  text: "第一行文字\n\n第二行文字\n\n第三行文字\n\n第四行文字",
  lineStarts: [0, 7, 14, 21],
};

const rect = (top: number, height: number) =>
  ({
    top,
    left: 100,
    right: 400,
    bottom: top + height,
    width: 300,
    height,
    x: 100,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

let restore: Array<() => void> = [];

afterEach(() => {
  restore.forEach((undo) => undo());
  restore = [];
  delete (document as unknown as Record<string, unknown>)
    .caretPositionFromPoint;
});

/**
 * jsdom 没有布局:`Range.getClientRects()` 是空的,`caretPositionFromPoint` 压根
 * 不存在。不补这两样,拖动那条路一进去就掉头——**装了修与没装修,从外面看一模一样**。
 *
 * 必须在 `render` **之前**装:句柄的位置是 `measureBeatVisuals` 在首帧的
 * `useLayoutEffect` 里量出来的,量不到就一个句柄都不渲染。
 */
function installGeometry(layout: Layout) {
  const heldElementBox = Element.prototype.getBoundingClientRect;
  const heldRects = Range.prototype.getClientRects;
  const heldRangeBox = Range.prototype.getBoundingClientRect;

  Element.prototype.getBoundingClientRect = function () {
    return rect(0, 800);
  };
  /*
   * 整章的字符下标,**不是节点内的下标**。2026-09-20 起编辑器在段与段之间塞了不含文字的
   * 占位（`paragraphGapNode`）,一章正文不再是一个文本节点,`this.startOffset` 于是变成
   * 「在第几段里的第几个字」——桩照它去挑行,挑出来的是第 0 行,整套句柄位置全错。
   * 走 `Range#toString().length` 算:和产品里 `rangeOffset` 同一把尺,占位不含文字,
   * 算出来的数和从前一模一样。
   */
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
    return layout.lineStarts
      .map((start, index) => ({ start, end: start + LINE_LENGTH, index }))
      .filter((line) => line.start < to && line.end > from)
      .map((line) =>
        rect(line.index * LINE_HEIGHT, LINE_HEIGHT),
      ) as unknown as DOMRectList;
  };
  Range.prototype.getBoundingClientRect = function () {
    return rect(0, LINE_HEIGHT);
  };
  (document as unknown as Record<string, unknown>).caretPositionFromPoint = (
    _x: number,
    y: number,
  ) => {
    const line = Math.max(
      0,
      Math.min(layout.lineStarts.length - 1, Math.floor(y / LINE_HEIGHT)),
    );
    const editor = document.querySelector('[aria-label="章节正文"]');
    if (editor === null) return null;
    const point = manuscriptPoint(editor as HTMLElement, layout.lineStarts[line]);
    return { offsetNode: point.node, offset: point.offset };
  };

  restore = [
    () => (Element.prototype.getBoundingClientRect = heldElementBox),
    () => (Range.prototype.getClientRects = heldRects),
    () => (Range.prototype.getBoundingClientRect = heldRangeBox),
  ];
}

/** 落到第 `index` 行中间。 */
const atLine = (index: number) => index * LINE_HEIGHT + LINE_HEIGHT / 2;

type Ranges = Record<string, BeatTextRange | null>;

/**
 * 把提交的更新按 `session.setBeatRanges` 的规矩落一遍:
 * 空范围归一成 `null`。
 */
type Commit = {
  ranges: Ranges;
  reason: string;
  activeBeatId: string;
};

/**
 * `activeId` 为 `null` 就是**退出调整模式**：`beatModeActive` 的定义是
 * `beatBands.some((band) => band.active)`（`PlainTextManuscript.tsx`），
 * 一个 band 都不 active，模式就没了。AC7 的后半条和 AC7b 都要靠它。
 */
function Harness({
  layout,
  initial,
  activeId,
  initialBeatSelection,
  onDraft,
  onCommit,
  onSwitch,
  onSelection,
  onCancel,
}: {
  layout: Layout;
  initial: Ranges;
  activeId: string | null;
  initialBeatSelection: boolean;
  onDraft: (ranges: Ranges) => void;
  onCommit: (ranges: Ranges, reason: string, activeBeatId: string) => void;
  onSwitch: (beatId: string) => void;
  onSelection: (selection: ManuscriptSelection | null) => void;
  onCancel: () => void;
}) {
  const [ranges, setRanges] = useState<Ranges>(initial);
  const apply = (
    updates: readonly BeatRangeUpdate[],
    committed: { reason: string; activeBeatId: string } | null,
  ) => {
    setRanges((current) => {
      const next = { ...current };
      updates.forEach((update) => {
        next[update.beatId] =
          update.range !== null && update.range.end > update.range.start
            ? update.range
            : null;
      });
      if (committed === null) onDraft(next);
      else onCommit(next, committed.reason, committed.activeBeatId);
      return next;
    });
  };
  const bands: readonly ManuscriptBeatBand[] = Object.keys(initial).map(
    (id, index) => ({
      id,
      title: id,
      range: ranges[id],
      colorIndex: index,
      active: id === activeId,
    }),
  );
  return (
    <PlainTextManuscript
      chapterKey="c1"
      chapterTitle="章"
      text={layout.text}
      resetSelectionToken={0}
      beatBands={bands}
      initialBeatSelection={initialBeatSelection}
      onTextChange={() => undefined}
      onBeatRangesDraft={(updates) => apply(updates, null)}
      onBeatRangesCommit={(updates, reason, activeBeatId) =>
        apply(updates, { reason, activeBeatId })
      }
      onBeatAtCaret={onSwitch}
      onSelectionChange={onSelection}
      onInitialBeatSelectionCancel={onCancel}
    />
  );
}

function mount(
  layout: Layout,
  initial: Ranges,
  activeId: string,
  initialBeatSelection: boolean,
) {
  installGeometry(layout);
  let applied: Ranges = { ...initial };
  const commits: Commit[] = [];
  const switched: string[] = [];
  const selections: Array<ManuscriptSelection | null> = [];
  const cancels: number[] = [];
  const props = (id: string | null, initialMode: boolean) => (
    <Harness
      layout={layout}
      initial={initial}
      activeId={id}
      initialBeatSelection={initialMode}
      onDraft={(next) => (applied = next)}
      onCommit={(next, reason, activeBeatId) => {
        applied = next;
        commits.push({ ranges: next, reason, activeBeatId });
      }}
      onSwitch={(beatId) => switched.push(beatId)}
      onSelection={(selection) => selections.push(selection)}
      onCancel={() => cancels.push(1)}
    />
  );
  const view = render(props(activeId, initialBeatSelection));
  return {
    editor: screen.getByRole("textbox", { name: "章节正文" }),
    /** 最后一次 **落定** 之后的范围。 */
    latest: () => commits.at(-1)?.ranges ?? { ...initial },
    /** 最后一次 draft **或** 落定之后的范围——回滚只走 draft，这条才看得见。 */
    current: () => applied,
    commits,
    switched,
    selections,
    cancels,
    /** 退出调整模式：所有 band 都不 active。 */
    exitBeatMode: () => view.rerender(props(null, false)),
  };
}

function endHandle() {
  const handle = screen
    .getAllByRole("slider")
    .find((slider) =>
      slider.getAttribute("aria-label")?.includes("结束"),
    );
  if (handle === undefined) throw new Error("结束句柄没渲染出来");
  return handle;
}

/**
 * 按下，并把事件对象交回来——AC7 要读它的 `defaultPrevented`。
 * `fireEvent.pointerDown` 只回一个布尔,读不出「有没有被拦」这件事本身。
 */
function pressAt(
  target: HTMLElement | Window,
  pointerId: number,
  line: number,
) {
  const event = createEvent.pointerDown(target as HTMLElement, {
    pointerId,
    clientX: 150,
    clientY: atLine(line),
  });
  fireEvent(target as HTMLElement, event);
  return event;
}

function drag(
  target: HTMLElement | Window,
  pointerId: number,
  fromLine: number,
  toLine: number,
) {
  pressAt(target, pointerId, fromLine);
  fireEvent.pointerMove(window, {
    pointerId,
    clientX: 150,
    clientY: atLine(toLine),
  });
  fireEvent.pointerUp(window, {
    pointerId,
    clientX: 150,
    clientY: atLine(toLine),
  });
}

/**
 * 按下即松开,中间**不跨段**。`moveTo` 给的是「动了,但还在同一行」那种,
 * 用来证明判据是段落序号而不是有没有发过 pointermove。
 */
function tap(
  target: HTMLElement | Window,
  pointerId: number,
  line: number,
  moveTo: number = line,
) {
  const event = pressAt(target, pointerId, line);
  fireEvent.pointerMove(window, {
    pointerId,
    clientX: 150,
    clientY: atLine(moveTo),
  });
  fireEvent.pointerUp(window, {
    pointerId,
    clientX: 150,
    clientY: atLine(moveTo),
  });
  return event;
}

/**
 * 不变量:拖动**没有碰到**的那部分,A 必须原样保住,绝不清零。
 * 只拖第 3、4 行,那么第 1、2 行的字必须还在 A 的范围里——
 * 无论最终段落粒度按整段算还是按行算,这条都成立。
 */
function expectKeepsFirstTwoLines(
  layout: Layout,
  range: BeatTextRange | null,
) {
  expect(range).not.toBeNull();
  expect(range?.start).toBeLessThanOrEqual(0);
  expect(range?.end).toBeGreaterThanOrEqual(
    layout.lineStarts[1] + LINE_LENGTH,
  );
}

describe("节拍范围 · 在编辑器里拖", () => {
  it("回车即分段:按回车写的四行就是四段,空行分段的四段也还是四段", () => {
    // 不是断言实现,是把下面几条测试站的地基说清楚。作者拍板选了甲:
    // 单个 `\n` 也算段落分隔,于是「看着是几行」和「模型里是几段」从此一致。
    // 这条在修之前断言的是 1 段(旧模型),翻面是对的,不是 bug。
    expect(manuscriptParagraphRanges(TYPED_LINES.text)).toHaveLength(4);
    expect(manuscriptParagraphRanges(BLANK_LINES.text)).toHaveLength(4);
  });

  it("两个切分函数说的是同一套话:paragraphs() 也是回车即分段", () => {
    // `paragraphs()` 目前全仓没有调用点,但它是导出的,而且跟
    // `manuscriptParagraphRanges` 同住一个文件、共用一套段落口径。真正的风险不是
    // 「界面会坏」——没人调用它,界面坏不了——而是**两条规则各说各话**:改甲的时候
    // 只改一个、漏掉另一个,以后谁接上这个导出就会拿到旧模型。这条守的是这个。
    expect(paragraphs(TYPED_LINES.text)).toEqual([
      "第一行文字",
      "第二行文字",
      "第三行文字",
      "第四行文字",
    ]);
    // 对照:空行分段的那份,新旧两套规则都切成四段,单独看它拦不住任何东西。
    expect(paragraphs(BLANK_LINES.text)).toHaveLength(4);
    expect(paragraphs(TYPED_LINES.text)).toHaveLength(
      manuscriptParagraphRanges(TYPED_LINES.text).length,
    );
  });

  it("给没有范围的 B 划范围时,拖动没碰到的那部分 A 原样保住,绝不清零", () => {
    const { editor, latest } = mount(
      TYPED_LINES,
      { A: { start: 0, end: TYPED_LINES.text.length }, B: null },
      "B",
      true,
    );
    // 只拖后两行。第 1、2 行 A 一个字都没被碰到。
    drag(editor, 1, 2, 3);
    expectKeepsFirstTwoLines(TYPED_LINES, latest().A);
  });

  it("对照 · 真有空行分段时,只拖后两段不会把前两段从 A 手里夺走", () => {
    const { editor, latest } = mount(
      BLANK_LINES,
      { A: { start: 0, end: BLANK_LINES.text.length }, B: null },
      "B",
      true,
    );
    drag(editor, 1, 2, 3);
    expectKeepsFirstTwoLines(BLANK_LINES, latest().A);
    expect(latest().B).not.toBeNull();
  });

  it("四行都属于 A 时,A 的结束句柄拖得动", () => {
    const { latest } = mount(
      TYPED_LINES,
      { A: { start: 0, end: TYPED_LINES.text.length }, B: null },
      "A",
      false,
    );
    const handle = endHandle();
    // 现场 DOM 上这两个数就是缺陷本身:只有一个档位,拖不动。
    expect(handle.getAttribute("aria-valuemax")).not.toBe(
      handle.getAttribute("aria-valuemin"),
    );
    drag(handle, 2, 3, 1);
    expect(latest().A?.end).toBeLessThan(TYPED_LINES.text.length);
  });

  it("对照 · 真有空行分段时,结束句柄有四个档位并且拖得动", () => {
    const { latest } = mount(
      BLANK_LINES,
      { A: { start: 0, end: BLANK_LINES.text.length }, B: null },
      "A",
      false,
    );
    const handle = endHandle();
    expect(handle.getAttribute("aria-valuemin")).toBe("1");
    expect(handle.getAttribute("aria-valuemax")).toBe("4");
    drag(handle, 2, 3, 1);
    expect(latest().A?.end).toBeLessThan(BLANK_LINES.text.length);
  });
});

/**
 * 波5:调整模式下,正文里的按下被接管。
 *
 * 下面每条对着 `prd.md` 的一条判据,顺序与判据号一致。地基是同一份
 * `TYPED_LINES`:四行 = 四段,`p0{0,5} p1{6,11} p2{12,17} p3{18,23}`,
 * 四个节拍一段一个。`caretPositionFromPoint` 的桩把第 n 行落在
 * `paragraphs[n].from` 上,所以「第 n 行」和「第 n 段」在这份布局里是同一件事。
 */
const FOUR_BEATS: Ranges = {
  A: { start: 0, end: 5 },
  B: { start: 6, end: 11 },
  C: { start: 12, end: 17 },
  D: { start: 18, end: 23 },
};

describe("节拍范围 · 调整模式下正文里的按下", () => {
  it("AC1 · 正文里按下并跨段拖动,落定的是这个节拍的新范围", () => {
    const { editor, commits, latest } = mount(TYPED_LINES, FOUR_BEATS, "B", false);
    drag(editor, 1, 1, 2);
    // 只问「有没有落定、有没有真的长过去」。**具体吸到哪个字**是 AC2 的事,
    // 这条不重复断言,否则吸附那条变异会同时打红两条,分不出是哪一件坏了。
    expect(commits).toHaveLength(1);
    expect(latest().B?.start).toBeLessThanOrEqual(6);
    expect(latest().B?.end).toBeGreaterThanOrEqual(12);
  });

  it("AC2 · 范围按整段吸附:松手在第 3 段的段首,范围也补齐到段尾", () => {
    const { editor, latest } = mount(TYPED_LINES, FOUR_BEATS, "B", false);
    drag(editor, 1, 1, 2);
    // 指针停在 offset 12(第 3 段段首),吸附之后是 17(第 3 段段尾)。
    // 12 和 17 的差就是「有没有吸附」本身。
    expect(latest().B).toEqual({ start: 6, end: 17 });
  });

  // AC3 分成上下两条:一条测试只挂一个编辑器,`getByRole` 才不会撞见两个。
  it("AC3 上界 · 往下拖过头,止步于 nextNext 的外沿,不吃掉 D", () => {
    const { editor, latest } = mount(TYPED_LINES, FOUR_BEATS, "B", false);
    drag(editor, 1, 1, 3);
    // 只问「有没有越过 D 的地界」,不问吸到 11 还是 17——吸附是 AC2 的事。
    expect(latest().B?.end).toBeLessThan(18);
  });

  it("AC3 下界 · 往上拖过头,止步于 previousPrevious 的外沿,不吃掉 A", () => {
    const { editor, latest } = mount(TYPED_LINES, FOUR_BEATS, "C", false);
    drag(editor, 1, 0, 2);
    expect(latest().C?.start).toBeGreaterThanOrEqual(6);
  });

  it("AC4 · 按下即松开、没跨段,是切换节拍,一个字的范围都不写", () => {
    const { editor, switched, commits } = mount(TYPED_LINES, FOUR_BEATS, "B", false);
    tap(editor, 1, 0);
    expect(switched).toEqual(["A"]);
    expect(commits).toHaveLength(0);
  });

  it("AC4 · 切换认的是按下点那一段,不是被夹过的锚点", () => {
    // 当前是 C:锚点被夹在 `previousPrevious(A).end + 1 = 1` 上,点第 1 段拿到的
    // 锚点是 1(B)。切换若读锚点就会切到 B——隔一个以上的节拍从此点不中。
    const { editor, switched } = mount(TYPED_LINES, FOUR_BEATS, "C", false);
    tap(editor, 1, 0);
    expect(switched).toEqual(["A"]);
  });

  it("AC5 · 调整模式落定的理由是 drag,不是 initial", () => {
    const { editor, commits } = mount(TYPED_LINES, FOUR_BEATS, "D", false);
    drag(editor, 1, 3, 2);
    expect(commits.at(-1)?.reason).toBe("drag");
    expect(commits.at(-1)?.activeBeatId).toBe("D");
  });

  it("AC6 · 拖到一半按 Escape:范围回到原样,人留在调整模式里", () => {
    const { editor, current, commits, cancels } = mount(
      TYPED_LINES,
      FOUR_BEATS,
      "B",
      false,
    );
    pressAt(editor, 1, 1);
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: atLine(2) });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: atLine(2) });
    expect(current()).toEqual(FOUR_BEATS);
    expect(commits).toHaveLength(0);
    // 调整模式的 Escape 不退出模式:`onInitialBeatSelectionCancel` 是初始选区
    // 模式的退出回调,消费端拿它把节拍整个取消掉。这里一次都不许响。
    expect(cancels).toHaveLength(0);
  });

  it("AC7 · 接管只在调整模式里发生:退出之后按下不再被拦", () => {
    const { editor, exitBeatMode } = mount(TYPED_LINES, FOUR_BEATS, "B", false);
    expect(tap(editor, 1, 1).defaultPrevented).toBe(true);
    exitBeatMode();
    expect(tap(editor, 2, 1).defaultPrevented).toBe(false);
  });

  it("AC7b · 退出之后浏览器自己的划词还能把选区交出来", () => {
    const { editor, commits, selections, exitBeatMode } = mount(
      TYPED_LINES,
      FOUR_BEATS,
      "B",
      false,
    );
    // 先真的走一遍接管:不这样,「退出后能划词」在一个从没接管过的编辑器上
    // 也是绿的——那证明不了接管**放开了**手。
    drag(editor, 1, 1, 2);
    expect(commits).toHaveLength(1);

    exitBeatMode();

    const nativeSelection = window.getSelection();
    if (nativeSelection === null) throw new Error("jsdom 没给出 Selection");
    // 跨过第 1 段和第 2 段的边界,选出来的文本里必然带一个 `\n`。
    const range = selectManuscriptRange(editor, 2, 9);
    nativeSelection.removeAllRanges();
    nativeSelection.addRange(range);
    fireEvent.mouseUp(editor);

    const last = selections.at(-1) ?? null;
    expect(last).not.toBeNull();
    // `?? -1` 是为了让空选区在这两条上也各红一次,而不是抛在断言之前。
    expect(last?.from ?? -1).toBeLessThan(last?.to ?? -1);
    expect(last?.text ?? "").toContain("\n");
  });

  it("F1 · 按下点在允许范围之外时,跨段拖动仍然是拖动,不是点击", () => {
    // 正在调整 B(p1),允许范围是 p0..p2——上界是 nextNext(D) 的外沿。
    // 手指落在 p3,**在允许范围之外**,再拖回 p2。
    //
    // 跨段判定原来拿两个**夹过**的数比:anchor 夹成 2、current 也夹成 2,
    // `2 !== 2` 为假,于是整段路程都看不见,一次货真价实的拖动被读成点击,
    // 反手切到按下点所属的 D 上去。判身份要用没夹过的段落序号,
    // 与「点一下切节拍」认 `pressedParagraphIndex` 是同一条口径。
    const { editor, commits, switched, latest } = mount(
      TYPED_LINES,
      FOUR_BEATS,
      "B",
      false,
    );
    drag(editor, 1, 3, 2);
    expect(switched).toEqual([]);
    expect(commits).toHaveLength(1);
    expect(commits.at(-1)?.reason).toBe("drag");
    // 范围吸到哪一段是 AC2 的事,这条只问「B 到底动没动」。
    expect(latest().B).not.toEqual(FOUR_BEATS.B);
  });

  /**
   * jsdom 没有真实排版,所以「视觉上不压到上下两行的字」这件事**这里测不到**——
   * 那是在真浏览器里量的,数写在 `PlainTextManuscript.tsx` 顶上那段注释里
   * （行盒 43 / 字形盒 29 / 空隙 14 / 标签高 12）。
   *
   * 这条测的是能测的那一半:**摆放公式**。给定 `rects[0].top`（桩里就是行号 ×20）,
   * 标签的 `top` 必须是「这一行的字形盒顶 − 空隙的一半 − 标签高的一半」,
   * 也就是把标签的中心放在空隙中点上。退回成 `- 22`（把整个标签顶进空隙,
   * 往上啃上一行）必须红。
   */
  it("标签摆在行间空隙的正中,不是整个顶进上一行", () => {
    const { exitBeatMode } = mount(TYPED_LINES, FOUR_BEATS, "B", false);
    // 标签只在**非**调整态渲染（`!beatModeActive`）。
    exitBeatMode();

    // C 占第 2 行,桩给的字形盒顶是 2×20 = 40。
    // 40 − 14/2 − 12/2 = 27。原来的 40 − 22 = 18。
    const labelC = screen.getByRole("button", {
      name: "调整节拍「C」的正文范围",
    });
    expect(labelC.style.top).toBe("27px");

    // A 占第 0 行,字形盒顶是 0:上面没有行可让,`Math.max(6, ...)` 得把它按在 6,
    // 不许算出负数跑到容器外面去。这条守的是那个下限本身。
    const labelA = screen.getByRole("button", {
      name: "调整节拍「A」的正文范围",
    });
    expect(labelA.style.top).toBe("6px");
  });
});

describe("节拍范围 · 选区模式下两侧的页边", () => {
  /**
   * 作者 2026-09-09 实测报的原话：「点击节拍进入选区模式后，出现的正文两侧 dim 部分
   * 只覆盖了当前屏幕，滚动正文后，下方 dim 部分消失。应将 dim 部分覆盖全章正文两侧，
   * 而不只是当前的视窗。」
   *
   * 那个「一屏」不是谁写死的高度，是 `absolute inset-y-0` 量错了盒子。`absolute` 量的
   * 是**最近那个定位祖先的 padding box**；从前最近的是外面那个 `overflow-y-auto` 的
   * 滚动容器，而滚动容器的 padding box 就是它露出来的那一屏，不是它肚子里那一长条正文。
   *
   * jsdom 没有排版，「撑到两屏、滚到底、两侧还是暗的」这句话在这里量不出来——那是在真
   * 浏览器里量的。这条守的是能守的那一半，也正好是修法本身：两侧页边和正文必须挂在
   * **同一层** `relative` 上，而那一层不能是滚动容器；那一层的高度就是全章正文的高度。
   * 把这一层拆掉、两颗按钮退回去直接挂在滚动容器下面，这条必须红。
   */
  it("两侧页边和正文长在同一层上，不是挂在只有一屏高的滚动容器上", () => {
    mount(TYPED_LINES, FOUR_BEATS, "B", false);
    const left = screen.getByRole("button", {
      name: "退出节拍范围调整（左页边）",
    });
    const right = screen.getByRole("button", {
      name: "退出节拍范围调整（右页边）",
    });
    const editor = screen.getByRole("textbox", { name: "章节正文" });

    const stretcher = left.parentElement;
    if (stretcher === null) throw new Error("左页边没有父元素");
    expect(right.parentElement).toBe(stretcher);
    // 正文在同一层里——所以这一层有多高，全章正文就有多高。
    expect(stretcher.contains(editor)).toBe(true);
    // 这一层得是定位祖先本身，并且短章保底一屏。
    expect(stretcher.className).toContain("relative");
    expect(stretcher.className).toContain("min-h-full");
    // 并且它不能就是那个滚动容器：滚动容器的 padding box 只有一屏。
    expect(stretcher.className).not.toContain("overflow-y-auto");
    // 页边自己照旧上下贴满这一层，不是量出来的一个死高度。
    expect(left.className).toContain("inset-y-0");
    expect(right.className).toContain("inset-y-0");
  });

  /**
   * 作者 09-30 截图：「节拍选区编辑时，两侧阴影区域未根据当前设置的宽度等进行调整」——「字」里调宽了，两块页边还按「标准」
   * 那一档画（`calc(50% - 324px)`），盖进正文里。现在两块各多宽是**量**出来的：正文那一框的左右边对着页边挂的那一层的左右边。
   *
   * jsdom 没有排版，这里把两个矩形桩成给定的数，问的是「宽度是照它们算的，而且那一层 / 那一框一变就重算」——写死一个宽度（哪怕
   * 是按「标准」算对的那个）必须红。真浏览器里宽 / 标准 / 窄三档各量一遍在 `e2e/beat-margins.spec.ts`。
   */
  it("两块页边的内沿贴着正文那一框的左右边，那一层或那一框变了就跟着重量", () => {
    const observers: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: ResizeObserverCallback) {
          observers.push(() => this.callback([], this as unknown as ResizeObserver));
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    mount(TYPED_LINES, FOUR_BEATS, "B", false);
    // 挂在 `mount` 之后：`installGeometry` 会整个换掉 `restore`。
    restore.push(() => vi.unstubAllGlobals());
    const left = screen.getByRole("button", { name: "退出节拍范围调整（左页边）" });
    const right = screen.getByRole("button", { name: "退出节拍范围调整（右页边）" });
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    const frame = left.parentElement!;

    const boxes = new Map<Element, { left: number; right: number }>([
      [frame, { left: 0, right: 1200 }],
      // 「标准」那一档：正文那一框 648 宽、居中。
      [editor, { left: 276, right: 924 }],
    ]);
    const generic = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const box = boxes.get(this);
      if (box === undefined) return generic.call(this);
      return { ...rect(0, 800), left: box.left, right: box.right, x: box.left, width: box.right - box.left };
    };
    const resized = () => observers.forEach((notify) => notify());

    resized();
    expect(left.style.width).toBe("276px");
    expect(right.style.width).toBe("276px");

    // 「字」里换成「宽」：那一框变宽，两块跟着变窄。
    boxes.set(editor, { left: 206, right: 994 });
    resized();
    expect(left.style.width).toBe("206px");
    expect(right.style.width).toBe("206px");

    // 左栏拖宽：那一层整体变窄，正文那一框跟着居中挪过去。
    boxes.set(frame, { left: 0, right: 1000 });
    boxes.set(editor, { left: 106, right: 894 });
    resized();
    expect(left.style.width).toBe("106px");
    expect(right.style.width).toBe("106px");
  });
});
