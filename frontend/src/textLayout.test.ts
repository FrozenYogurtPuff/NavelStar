import { describe, expect, it } from "vitest";
import {
  DEFAULT_TEXT_LAYOUT,
  FONT_SIZE_PRESETS,
  LEGACY_SPACING_SHARE,
  LINE_SINGLE,
  TEXT_RANGES,
  charsPerLine,
  fitNumber,
  formatNumber,
  legacyParagraphGapPx,
  legacySpaceAfter,
  oneLinePx,
  textMetrics,
  type TextLayout,
} from "./textLayout";

/**
 * 正文排版落到像素上的那一层（作者 11-19 的文本设置，单子 order-1119-layout-text B；`textLayout.ts`）。期望值用**改之前那一版的式子**当场算的地方都标了：
 * 借新代码里的式子的话，它自己变了这里跟着一起变。
 */
const layout = (patch: Partial<TextLayout> = {}): TextLayout => ({ ...DEFAULT_TEXT_LAYOUT, ...patch });

describe("textLayout：缺省就是改之前的样子", () => {
  it("20px、1.5 倍行距（= 原来的 2.15）、段后 0.5 行（取整 14 = 原来「宽」）：行盒 43、行间空隙 14、占位 57", () => {
    const one = textMetrics(DEFAULT_TEXT_LAYOUT);
    expect(one.lineHeight).toBe(2.15);
    expect(one.lineBox).toBe(43);
    expect(one.lineGap).toBe(14);
    expect(one.paragraphExtra).toBe(14);
    expect(one.gapHeight).toBe(57);
    expect([one.padLeft, one.padRight, one.textIndent]).toEqual([0, 0, 0]);
    expect(DEFAULT_TEXT_LAYOUT.measureWidth).toBe(760);
  });

  it("升级：老的每一档字号 × 每一档段距换成「段后几行」，取整正好是原来那几 px（原来的式子当场算）；数只到两位小数", () => {
    for (const size of FONT_SIZE_PRESETS) {
      for (const spacing of Object.keys(LEGACY_SPACING_SHARE) as (keyof typeof LEGACY_SPACING_SHARE)[]) {
        const before = Math.round(Math.round(size * (2.15 - 29 / 20)) * LEGACY_SPACING_SHARE[spacing]);
        expect(legacyParagraphGapPx(size, spacing)).toBe(before);
        const lines = legacySpaceAfter(size, spacing);
        expect(Math.round(lines * 100) / 100).toBe(lines);
        const after = textMetrics(layout({ fontSize: size, spaceAfter: lines }));
        expect(after.paragraphExtra).toBe(before);
        // 行盒、行间空隙也和原来一样（原来：字号 × 2.15、round(字号 × 0.7)）。
        expect(after.lineBox).toBe(size * 2.15);
        expect(after.lineGap).toBe(Math.round(size * (2.15 - 29 / 20)));
      }
    }
    // 20px 那三档换出来的数好看：0.5 / 0.25 / 0.15 行。
    expect([legacySpaceAfter(20, "wide"), legacySpaceAfter(20, "standard"), legacySpaceAfter(20, "narrow")]).toEqual([0.5, 0.25, 0.15]);
  });
});

describe("textLayout：行距、段距、缩进", () => {
  it("行距：单倍 = 1.5 倍的三分之二；2 倍是单倍的两倍；多倍按倍数；固定值按 px、不跟字号走", () => {
    expect(LINE_SINGLE).toBeCloseTo(2.15 / 1.5, 12);
    expect(textMetrics(layout({ lineSpacing: "single" })).lineBox).toBeCloseTo(20 * LINE_SINGLE, 9);
    expect(textMetrics(layout({ lineSpacing: "double" })).lineBox).toBeCloseTo(20 * LINE_SINGLE * 2, 9);
    expect(textMetrics(layout({ lineSpacing: "multiple", lineMultiple: 3 })).lineBox).toBeCloseTo(20 * LINE_SINGLE * 3, 9);
    const fixed = textMetrics(layout({ lineSpacing: "fixed", lineFixed: 50, fontSize: 30 }));
    expect(fixed.lineBox).toBe(50);
    expect(fixed.lineHeight).toBe("50px");
    // 行间空隙 = 行盒 − 字形盒（字号 × 1.45），节拍标签居中放进这一道。
    expect(fixed.lineGap).toBe(Math.round(50 - 30 * 1.45));
  });

  it("段前、段后都画在两段之间（加在一起），一行 = 单倍行距那一行；勾「段落间显示空行」再多一整行（按这一档行距的行盒）", () => {
    expect(oneLinePx(20)).toBeCloseTo(28.6667, 3);
    expect(textMetrics(layout({ spaceBefore: 1, spaceAfter: 1 })).paragraphExtra).toBe(Math.round(2 * oneLinePx(20)));
    const blank = textMetrics(layout({ blankLineBetween: true, lineSpacing: "double" }));
    expect(blank.paragraphExtra).toBeCloseTo(14 + 20 * LINE_SINGLE * 2, 9);
    expect(blank.gapHeight).toBeCloseTo(blank.lineBox * 2 + 14, 9);
  });

  it("缩进：文本之前 / 之后进左右内边距；首行缩进是正的 text-indent；悬挂缩进是负的、左边再多缩那么多（第一行伸出去）", () => {
    expect(textMetrics(layout({ indentBefore: 2, indentAfter: 1.5 }))).toMatchObject({ padLeft: 2, padRight: 1.5, textIndent: 0 });
    expect(textMetrics(layout({ firstLine: "first", firstLineChars: 2 }))).toMatchObject({ padLeft: 0, textIndent: 2 });
    expect(textMetrics(layout({ firstLine: "hanging", firstLineChars: 2, indentBefore: 1 }))).toMatchObject({ padLeft: 3, textIndent: -2 });
    // 选「无」时度量值留着、不起作用。
    expect(textMetrics(layout({ firstLine: "none", firstLineChars: 4 }))).toMatchObject({ padLeft: 0, textIndent: 0 });
  });

  it("「约 N 字一行」：760、20px 一行约 37 字；文本之前 / 之后各吃掉几个字", () => {
    expect(charsPerLine(DEFAULT_TEXT_LAYOUT)).toBe(37);
    expect(charsPerLine(layout({ indentBefore: 2, indentAfter: 2 }))).toBe(33);
  });
});

describe("textLayout：手填的数怎么夹", () => {
  it("越界夹到那一头并说夹到了哪一头；按位数取舍；不是数返回 null", () => {
    expect(fitNumber(TEXT_RANGES.fontSize, 100)).toEqual({ value: 48, clamped: "max" });
    expect(fitNumber(TEXT_RANGES.fontSize, "3")).toEqual({ value: 12, clamped: "min" });
    expect(fitNumber(TEXT_RANGES.fontSize, "21.6")).toEqual({ value: 22, clamped: null });
    expect(fitNumber(TEXT_RANGES.spaceAfter, "0.333")).toEqual({ value: 0.33, clamped: null });
    expect(fitNumber(TEXT_RANGES.spaceAfter, " 1 ")).toEqual({ value: 1, clamped: null });
    for (const bad of ["", "abc", null, undefined, Number.NaN, "1/2"]) expect(fitNumber(TEXT_RANGES.fontSize, bad)).toBeNull();
    expect(formatNumber(TEXT_RANGES.spaceAfter, 0.5)).toBe("0.5");
    expect(formatNumber(TEXT_RANGES.measureWidth, 760)).toBe("760");
  });
});
