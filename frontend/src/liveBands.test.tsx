import { render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PlainTextManuscript, type ManuscriptBeatBand } from "./PlainTextManuscript";
import type { LiveBand } from "./liveShadow";

/**
 * live 的候选范围画在正文色带**上面那一层**（L4b）。
 *
 * 钉住三件事：
 *
 * 1. 候选真的画出来了，红绿按 `liveBandsOf` 给的顺序摆（红先绿后，绿因此叠在红上面）；
 * 2. **它和真实色带是两层**——两层同时在屏幕上，候选不是把真实那一层的范围改掉；
 * 3. 它不吃指针、不进无障碍树：还没被采纳的东西不该能动（prd：应用之后才算数）。
 *
 * 几何桩照 `beatRangeDrag.test.tsx` 那一份：jsdom 没有排版，不补 `getClientRects`
 * 就一个矩形都量不出来，而量不出来这一层**根本不渲染**——装了修与没装修，从外面看
 * 一模一样。
 */

/** 每行 5 个字，回车换行。行起点 [0, 6, 12, 18]。 */
const TEXT = "第一行文字\n第二行文字\n第三行文字\n第四行文字";
const LINE_STARTS = [0, 6, 12, 18];
const LINE_LENGTH = 5;
const LINE_HEIGHT = 20;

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
});

function installGeometry() {
  const heldElementBox = Element.prototype.getBoundingClientRect;
  const heldRects = Range.prototype.getClientRects;
  const heldRangeBox = Range.prototype.getBoundingClientRect;

  Element.prototype.getBoundingClientRect = function () {
    return rect(0, 800);
  };
  /*
   * 整章的字符下标,**不是节点内的下标**——和 `beatRangeDrag.test.tsx` 里那一份同一个
   * 理由、同一段话：2026-09-20 起编辑器在段与段之间塞了不含文字的占位,一章正文不再是
   * 一个文本节点。走 `Range#toString().length` 算,占位不含文字,数和从前一模一样。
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
    return LINE_STARTS.map((start, index) => ({ start, end: start + LINE_LENGTH, index }))
      .filter((line) => line.start < to && line.end > from)
      .map((line) => rect(line.index * LINE_HEIGHT, LINE_HEIGHT)) as unknown as DOMRectList;
  };
  // 塌缩的区间（拆的切点）走的是这一个，不是上面那张表。
  Range.prototype.getBoundingClientRect = function () {
    return rect(0, LINE_HEIGHT);
  };

  restore = [
    () => (Element.prototype.getBoundingClientRect = heldElementBox),
    () => (Range.prototype.getClientRects = heldRects),
    () => (Range.prototype.getBoundingClientRect = heldRangeBox),
  ];
}

function mount(liveBands: readonly LiveBand[], beatBands: readonly ManuscriptBeatBand[] = []) {
  installGeometry();
  return render(
    <PlainTextManuscript
      chapterKey="c3"
      chapterTitle="第三章 · 青绫纸"
      text={TEXT}
      resetSelectionToken={0}
      beatBands={beatBands}
      liveBands={liveBands}
      onTextChange={() => {}}
    />,
  );
}

const bandsIn = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("[data-live-band]")).map((one) =>
    one.getAttribute("data-live-band"),
  );

describe("正文上的候选色带", () => {
  it("旧范围红、新范围绿，跨行就一行一段，红摆在绿前面", () => {
    // 旧 [0,11) 压前两行、新 [0,5) 只压第一行。
    const { container } = mount([
      { of: "removed", start: 0, end: 11 },
      { of: "added", start: 0, end: 5 },
    ]);
    /*
      红在前是 `liveBandsOf` 给的承诺，这一层照序摆：绿画在红上面，露出来的那截红
      正好是「要让出去的一段」。倒过来摆，屏幕上只剩一片红。
    */
    expect(bandsIn(container)).toEqual(["removed", "removed", "added"]);
  });

  it("只有新范围的只画绿", () => {
    const { container } = mount([{ of: "added", start: 6, end: 11 }]);
    expect(bandsIn(container)).toEqual(["added"]);
  });

  it("拆的切点画成一条界，不是一段色带", () => {
    const { container } = mount([{ of: "splitAt", at: 12 }]);
    const cut = container.querySelector('[data-live-band="splitAt"]');
    expect(cut).not.toBeNull();
    // 一条界没有宽度可言：`getClientRects` 对塌缩的区间回空表，量的是光标那个矩形。
    expect((cut as HTMLElement).style.width).toBe("2px");
    expect((cut as HTMLElement).style.height).toBe(`${LINE_HEIGHT}px`);
  });

  it("合并：要消失的那几条界画成红，和拆那条绿界同一个形状", () => {
    /*
      拆画要**多出来**的一条界（绿），合画要**消失**的那几条（红）——两者对称，
      一眼看得出「多一条 / 少几条」。不铺色的理由写在 `liveBandsOf` 抬头里。
    */
    const { container } = mount([
      { of: "mergeAt", at: 6 },
      { of: "mergeAt", at: 12 },
    ]);
    const cuts = Array.from(container.querySelectorAll('[data-live-band="mergeAt"]'));
    expect(cuts.length).toBe(2);
    // 同一个形状：2px 宽的一条竖线，只有颜色和拆那一条不同。
    expect((cuts[0] as HTMLElement).style.width).toBe("2px");
    expect(cuts[0].className).toContain("bg-(color:--c-9d5050)");
    expect(container.querySelector('[data-live-band="splitAt"]')).toBeNull();
  });

  it("一段都没有的时候，正文上一层壳都不多", () => {
    const { container } = mount([]);
    expect(bandsIn(container)).toEqual([]);
  });

  it("和真实色带是两层：两层同时在，真实那一层照它自己的范围画", () => {
    /*
      **这一条守的是「另画一层」**（变异一）。把候选写进 `beatBands` 的话，屏幕上就
      只剩一层——真实色带按候选的范围画出来，作者看见的是「范围已经改了」，而那一条
      提议还没被采纳（prd：真实数据不随显示改变）。那时 `[data-live-band]` 一个都
      没有，这一条当场红。
    */
    const real: ManuscriptBeatBand[] = [
      { id: "b4", title: "雨停", range: { start: 0, end: 11 }, colorIndex: 0, active: true },
    ];
    const { container } = mount([{ of: "added", start: 0, end: 5 }], real);

    // 真实那一层：`beatModeActive` 下每一行一段，画在 z-[3]。
    const realBands = Array.from(container.querySelectorAll("div")).filter((one) =>
      one.className.includes("z-[3]"),
    );
    expect(realBands.length).toBe(2);
    expect(bandsIn(container)).toEqual(["added"]);
  });

  it("候选不吃指针、不进无障碍树", () => {
    const { container } = mount([{ of: "removed", start: 0, end: 5 }]);
    const band = container.querySelector('[data-live-band="removed"]') as HTMLElement;
    // 它还不是一条真的节拍：拖不动、点不着，读屏也不该把它念成正文的一部分。
    expect(band.className).toContain("pointer-events-none");
    expect(band.getAttribute("aria-hidden")).toBe("true");
  });
});
