/**
 * 正文排版那一套怎么落到像素上（作者 11-19：「更全面的文本设置……参考 Word 的段落设置，可支持手工设置缩进，首行缩进，段落间距、行距。这些都要支持手工设置
 * 数字，取代现在粗糙简陋的文本设置」，单子 order-1119-layout-text B）。纯计算：存的那几格在 `appearance.ts`（跟着这台电脑），画的是 `PlainTextManuscript`
 * 的 `manuscriptLook`（编辑器和 diff 预览读同一份），设置面板是 `TypographyPanel`。
 *
 * ## 几个数为什么是这样
 *
 * - **行距以现在的样子为「1.5 倍」**：正文一直是行高 = 字号 × 2.15（`MANUSCRIPT_LEADING`，在 20px 上量过的那个 43px 行盒）。把它定成「1.5 倍行距」，
 *   单倍就是字号 × 1.433——和这套字体的字形盒（字号 × 1.45，`GLYPH_RATIO`）差不多高，同 Word 的「单倍 = 字体自己那一行」一个意思；升级上来的人落在
 *   「1.5 倍行距」上，一个像素不变（单子 B 第 3 条）。
 * - **「行」这个单位是单倍行距那一行**（字号 × 1.433）：段前、段后几行不跟着行距变，同 Word。
 * - **段前、段后都画在两段之间（加在一起）**：正文是一整块连着的字，没有页，第一段前、最后一段后不加——加了第一行就整体往下挪，和别的设置没有区别。
 * - **字号、宽度、固定行距用 px**：屏幕上的正文本来就按 px 排，原来存的也是 px（16–28、620 / 760 / 900），升级不用换算；字号只取整数，小数 px 的字在
 *   不同缩放下发虚。Word 的「磅」是印刷单位，这里没有纸。
 * - **宽度按像素、不按「一行几个字」**：换字号时正文那一列不跟着变宽变窄（同 Word 换字号不改版心），面板上另写「约 N 字一行」给人看。
 */
import type { Appearance } from "./appearance";

/**
 * 原来那个行高倍数（20 × 2.15 = 43 就是量到的那个行盒）和字形盒占字号的比例（29 / 20）。来历见 `PlainTextManuscript` 头上那一段（节拍标签那几个数）。
 * 「1.5 倍行距」就是它，所以这两个数一个不改。
 */
export const MANUSCRIPT_LEADING = 2.15;
export const GLYPH_RATIO = 29 / 20;
/** 单倍行距的行高占字号几倍：「1.5 倍」正好是原来的 2.15。 */
export const LINE_SINGLE = MANUSCRIPT_LEADING / 1.5;

export type LineSpacing = "single" | "onehalf" | "double" | "multiple" | "fixed";
export const LINE_SPACINGS: readonly { id: LineSpacing; label: string }[] = [
  { id: "single", label: "单倍行距" },
  { id: "onehalf", label: "1.5 倍行距" },
  { id: "double", label: "2 倍行距" },
  { id: "multiple", label: "多倍行距" },
  { id: "fixed", label: "固定值" },
];

export type FirstLine = "none" | "first" | "hanging";
export const FIRST_LINES: readonly { id: FirstLine; label: string }[] = [
  { id: "none", label: "无" },
  { id: "first", label: "首行缩进" },
  { id: "hanging", label: "悬挂缩进" },
];

/** 一格数字能填多少：越界的夹回来（面板上照实说一句），`digits` 是留几位小数。 */
export type NumberRange = { min: number; max: number; step: number; unit: string; digits: number };

export const TEXT_RANGES = {
  fontSize: { min: 12, max: 48, step: 1, unit: "px", digits: 0 },
  measureWidth: { min: 400, max: 1600, step: 20, unit: "px", digits: 0 },
  indentBefore: { min: 0, max: 20, step: 0.5, unit: "字符", digits: 2 },
  indentAfter: { min: 0, max: 20, step: 0.5, unit: "字符", digits: 2 },
  firstLineChars: { min: 0.5, max: 10, step: 0.5, unit: "字符", digits: 2 },
  spaceBefore: { min: 0, max: 5, step: 0.5, unit: "行", digits: 2 },
  spaceAfter: { min: 0, max: 5, step: 0.5, unit: "行", digits: 2 },
  lineMultiple: { min: 0.5, max: 5, step: 0.25, unit: "倍", digits: 2 },
  lineFixed: { min: 12, max: 120, step: 1, unit: "px", digits: 0 },
} as const satisfies Record<string, NumberRange>;

/** 字号常用的那几档（原来「字」里那六档，一点就换；别的手填）。 */
export const FONT_SIZE_PRESETS: readonly number[] = [16, 18, 20, 22, 24, 28];

/** 宽度那几档（作者「宽度可调节更多档位」）：原来的窄 / 标准 / 宽（620 / 760 / 900）还在，两头各多一档、再加一档填满。 */
export const MEASURE_PRESETS: readonly { label: string; width: number }[] = [
  { label: "很窄", width: 540 },
  { label: "窄", width: 620 },
  { label: "标准", width: 760 },
  { label: "宽", width: 900 },
  { label: "很宽", width: 1080 },
  { label: "最宽", width: 1600 },
];

/** 正文排版那几格（`Appearance` 里的这一截）。 */
export type TextLayout = Pick<
  Appearance,
  | "fontSize"
  | "measureWidth"
  | "indentBefore"
  | "indentAfter"
  | "firstLine"
  | "firstLineChars"
  | "spaceBefore"
  | "spaceAfter"
  | "lineSpacing"
  | "lineMultiple"
  | "lineFixed"
  | "blankLineBetween"
>;

/**
 * 新装的缺省：和改之前缺省那一份的样子一模一样（20px、760、不缩进、段距「宽」、行高 2.15）。段后 0.5 行 = 14.33px，取整正好是原来「宽」那 14px。
 */
export const DEFAULT_TEXT_LAYOUT: TextLayout = {
  fontSize: 20,
  measureWidth: 760,
  indentBefore: 0,
  indentAfter: 0,
  firstLine: "none",
  firstLineChars: 2,
  spaceBefore: 0,
  spaceAfter: 0.5,
  lineSpacing: "onehalf",
  lineMultiple: 1.5,
  lineFixed: 43,
  blankLineBetween: false,
};

/** 按这一格的范围夹、按位数取舍。`clamped` 说夹到了哪一头（面板上那一句提示用）。不是数（空、乱填）返回 `null`。 */
export function fitNumber(range: NumberRange, raw: unknown): { value: number; clamped: "min" | "max" | null } | null {
  const number = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw.trim()) : Number.NaN;
  if (!Number.isFinite(number)) return null;
  const scale = 10 ** range.digits;
  const rounded = Math.round(number * scale) / scale;
  if (rounded < range.min) return { value: range.min, clamped: "min" };
  if (rounded > range.max) return { value: range.max, clamped: "max" };
  return { value: rounded, clamped: null };
}

/** 显示用：去掉多余的 0（`0.50` → `0.5`，`2.00` → `2`）。 */
export function formatNumber(range: NumberRange, value: number): string {
  return String(Math.round(value * 10 ** range.digits) / 10 ** range.digits);
}

/** 这一档行距的行高是字号的几倍；固定值不按字号算，是 `null`。「1.5 倍」直接取 `MANUSCRIPT_LEADING`，不经过乘除——升级前后一个比特都不差。 */
export function lineMultiplier(layout: Pick<TextLayout, "lineSpacing" | "lineMultiple">): number | null {
  switch (layout.lineSpacing) {
    case "single":
      return LINE_SINGLE;
    case "onehalf":
      return MANUSCRIPT_LEADING;
    case "double":
      return LINE_SINGLE * 2;
    case "multiple":
      return LINE_SINGLE * layout.lineMultiple;
    case "fixed":
      return null;
  }
}

/** 「行」这个单位多少 px：单倍行距那一行（不跟着行距变，同 Word 的段前段后）。 */
export function oneLinePx(fontSize: number): number {
  return fontSize * LINE_SINGLE;
}

/**
 * 正文排版落到像素上的那几样：
 *
 * - `lineHeight`：写进行内样式的行高（按字号的倍数照旧不带单位；固定值带 px）；`lineBox` 是这一行多高（px）。
 * - `lineGap`：行与行之间看得见的那道空隙（行盒减字形盒）——节拍标签居中放进这一道。「1.5 倍」照原来那个式子算，一个比特都不差。
 * - `paragraphExtra`：段与段之间比行与行之间多出来的那一道（段前 + 段后，勾了「段落间显示空行」再加一整行）。
 * - `gapHeight`：单个 `\n` 分段处那个占位多高 = 一行 + 多出来的那一道（同原来 `paragraphGapHeight`）。
 * - `padLeft` / `padRight`：文本之前 / 之后缩进几个字（悬挂缩进时左边再加那几个字）；`textIndent`：每段第一行多缩（负数是悬挂）几个字。
 */
export function textMetrics(layout: TextLayout): {
  fontSize: number;
  lineHeight: number | string;
  lineBox: number;
  lineGap: number;
  paragraphExtra: number;
  gapHeight: number;
  padLeft: number;
  padRight: number;
  textIndent: number;
} {
  const fontSize = layout.fontSize;
  const multiplier = lineMultiplier(layout);
  const lineBox = multiplier === null ? layout.lineFixed : fontSize * multiplier;
  const lineGap =
    layout.lineSpacing === "onehalf"
      ? Math.round(fontSize * (MANUSCRIPT_LEADING - GLYPH_RATIO))
      : Math.round(lineBox - fontSize * GLYPH_RATIO);
  const paragraphExtra = Math.round((layout.spaceBefore + layout.spaceAfter) * oneLinePx(fontSize)) + (layout.blankLineBetween ? lineBox : 0);
  const chars = layout.firstLine === "none" ? 0 : layout.firstLineChars;
  return {
    fontSize,
    lineHeight: multiplier === null ? `${layout.lineFixed}px` : multiplier,
    lineBox,
    lineGap,
    paragraphExtra,
    gapHeight: lineBox + paragraphExtra,
    padLeft: layout.indentBefore + (layout.firstLine === "hanging" ? chars : 0),
    padRight: layout.indentAfter,
    textIndent: layout.firstLine === "first" ? chars : layout.firstLine === "hanging" ? -chars : 0,
  };
}

/** 一行大约放几个字（面板上「约 N 字一行」）：正文那一列减掉左右各 4px 的内边距和文本之前 / 之后，按一个字一个字号宽算（字距 0.01em）。 */
export function charsPerLine(layout: TextLayout): number {
  const em = layout.fontSize * 1.01;
  const text = layout.measureWidth - 8 - (layout.indentBefore + layout.indentAfter) * layout.fontSize;
  return Math.max(0, Math.floor(text / em));
}

/*
 * ## 升级（单子 B 第 3 条「升级不跳样子」）
 *
 * 老版本存的是字号（16 / 18 / 20 / 22 / 24 / 28 六档之一）、宽度三档（`measure`）、首行缩进几个字（`indent`，0–4）、段距三档（`paragraphSpacing`）。
 * 换到新的几格，屏幕上一个像素不变：字号原样；宽度换成那一档的 px；缩进换成「首行缩进 N 字符」；行距是「1.5 倍」（= 原来的 2.15）；段距换成段后几行——
 * 原来那一道是 `round(round(字号 × 0.7) × 那一档的比例)` px，换成「行」以后取整要正好回到这个数（`legacySpaceAfter`）。
 */

/** 老版本的宽度三档（px）。只给升级用。 */
export const LEGACY_MEASURE_WIDTH = { wide: 900, standard: 760, narrow: 620 } as const;
/** 老版本的段距三档各是「宽」的几成。只给升级用。 */
export const LEGACY_SPACING_SHARE = { wide: 1, standard: 0.5, narrow: 0.25 } as const;

/** 老版本那一档段距在这个字号下是几 px（原来 `manuscriptParagraphGap` 那个式子，原样照抄）。 */
export function legacyParagraphGapPx(fontSize: number, spacing: keyof typeof LEGACY_SPACING_SHARE): number {
  return Math.round(Math.round(fontSize * (MANUSCRIPT_LEADING - GLYPH_RATIO)) * LEGACY_SPACING_SHARE[spacing]);
}

/**
 * 老版本那一档段距换成「段后几行」：取整以后正好是原来那几 px。先找 0.05 行一格里最近、能对上的那个（面板上好看：20px「宽」是 0.5 行、「标准」0.25、
 * 「窄」0.15），找不到再 0.01 一格（存的数只到两位小数，读回来照两位取舍）。
 */
export function legacySpaceAfter(fontSize: number, spacing: keyof typeof LEGACY_SPACING_SHARE): number {
  const px = legacyParagraphGapPx(fontSize, spacing);
  const line = oneLinePx(fontSize);
  const exact = px / line;
  for (const grid of [0.05, 0.01]) {
    const near = Math.round(exact / grid) * grid;
    for (const candidate of [near, near - grid, near + grid]) {
      const value = Math.round(candidate * 100) / 100;
      if (value >= 0 && Math.round(value * line) === px) return value;
    }
  }
  // 0.01 行一格时每格不到 1px（字号 48 时 0.69px），上面一定找得到；留一句兜底，存的数也只到两位小数（读回来时 `fitNumber` 照两位取舍）。
  return Math.round(exact * 100) / 100;
}
