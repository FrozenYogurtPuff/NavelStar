import { diffChars, laidParts, type DiffParagraph, type DiffPart, type DiffRun, type LaidPart } from "./diff";

/**
 * 在 diff 上直接改提议（作者 10-15 第 4 条）要的几样纯算法：一处改动是哪几片、撤销一处、作者自己改过的那几句不套用「交错时先红后绿分开摆」。
 *
 * 画的永远是「书里现在的字」（`before`）对「提议现在这一份」（`after`，改过就是改过的）；作者手上改的是 `after`。`ai` 是 AI 原稿那一格
 * （没改过就和 `after` 一样）——只拿来认出「这几个字是作者自己改出来的」。
 */

/** 一处改动：`before` 里那一截、`after` 里那一截（都是 UTF-16 半开区间）。 */
export type DiffHunk = {
  readonly before: readonly [number, number];
  readonly after: readonly [number, number];
};

/**
 * 一串排好的片段（逐字的 `DiffPart`，或者按段按句排出来的 `LaidPart`）里有哪几处改动：**挨着的几片不是「没动」的就是同一处**——红绿混在
 * 一起的那一截（逐字的删 + 增、先红后绿的原文 + 改后两块）算一处，作者在那一处上点「撤销这一处」撤的就是这一整截。
 *
 * `of[i]` 是第 `i` 片属于第几处（没动的那几片是 `null`），画的那一头拿它挂 `data-hunk`，悬停哪一片都认得出是哪一处。
 *
 * 位置：没动的那一片两边各走它那么长；删掉的（含先红后绿的「原文」那一块）只走 `before`；加上的（含「改后」那一块）只走 `after`。
 * 先红后绿那两块里各自带着那一句没动的字（`sideOf`），两边照样各走各的，拼回去和原文、改后一字不差。
 */
export function hunksOf(parts: readonly (DiffPart | LaidPart)[]): { hunks: DiffHunk[]; of: (number | null)[] } {
  const hunks: DiffHunk[] = [];
  const of: (number | null)[] = [];
  let b = 0;
  let a = 0;
  let open: { b0: number; a0: number } | null = null;
  const close = () => {
    if (open === null) return;
    hunks.push({ before: [open.b0, b], after: [open.a0, a] });
    open = null;
  };
  for (const part of parts) {
    if (part.kind === "same") {
      close();
      of.push(null);
      b += part.text.length;
      a += part.text.length;
      continue;
    }
    if (open === null) open = { b0: b, a0: a };
    of.push(hunks.length);
    if (part.kind === "removed") b += part.text.length;
    else a += part.text.length;
  }
  close();
  return { hunks, of };
}

/**
 * 撤销这一处：`after` 里这一处换回 `before` 里那一截（「书里现在的字」，也就是不要这一处改动），别的地方一个字不动。
 */
export function undoHunk(before: string, after: string, hunk: DiffHunk): string {
  return after.slice(0, hunk.after[0]) + before.slice(hunk.before[0], hunk.before[1]) + after.slice(hunk.after[1]);
}

/**
 * `edited` 里哪几截是作者自己改出来的（和 AI 原稿 `ai` 比）：加上的那几截是一段区间，删掉的那几处是一个点（`[p, p]`）。都在 `edited` 的位置上。
 * 一样就是空表。
 */
export function authorRanges(ai: string, edited: string): [number, number][] {
  if (ai === edited) return [];
  const ranges: [number, number][] = [];
  let at = 0;
  for (const part of diffChars(ai, edited)) {
    if (part.kind === "same") {
      at += part.text.length;
    } else if (part.kind === "added") {
      ranges.push([at, at + part.text.length]);
      at += part.text.length;
    } else {
      ranges.push([at, at]);
    }
  }
  return ranges;
}

/** `[start, end]` 这一截有没有碰到作者改过的哪一处（两头都算：贴着这一截删掉的、接在这一截后面加的，都算这一截被作者动过）。 */
function touches(ranges: readonly [number, number][], start: number, end: number): boolean {
  return ranges.some(([from, to]) => from <= end && to >= start);
}

const afterLength = (parts: readonly DiffPart[]) =>
  parts.reduce((sum, part) => sum + (part.kind === "removed" ? 0 : part.text.length), 0);

/**
 * 按段、按句排（`diffParagraphs` 出来的那一串），但**作者自己改过的那几截不套用「交错时先红后绿分开摆」**（作者 10-15 当面确认：「你自己改的
 * 地方原位标红绿」，免得一边改一边被拆成两段）：那几截（整段对照的那一段、段里先红后绿的那几句）改回逐字。AI 原来那些没被作者碰过的照旧。
 *
 * `ranges` 是 `authorRanges(ai, after)`（`after` 的位置）；空表就是原样。
 */
export function withAuthorEditsInline(paragraphs: readonly DiffParagraph[], ranges: readonly [number, number][]): DiffParagraph[] {
  if (ranges.length === 0) return [...paragraphs];
  let at = 0;
  return paragraphs.map((paragraph) => {
    const start = at;
    const runs: DiffRun[] = paragraph.runs.map((run) => {
      const from = at;
      at += afterLength(run.parts);
      return run.layout === "stacked" && touches(ranges, from, at) ? { layout: "inline", parts: run.parts } : run;
    });
    const end = at;
    if (paragraph.breakAfter) at += 1;
    if (paragraph.layout === "stacked" && touches(ranges, start, end)) {
      return { ...paragraph, layout: "inline", runs: [{ layout: "inline", parts: paragraph.parts }] };
    }
    return runs.every((run, index) => run === paragraph.runs[index]) ? paragraph : { ...paragraph, runs };
  });
}

/** 同 `laidParts`，作者改过的那几截逐字（`withAuthorEditsInline`）。 */
export function laidWithAuthorEdits(paragraphs: readonly DiffParagraph[], ranges: readonly [number, number][]): LaidPart[] {
  return laidParts(withAuthorEditsInline(paragraphs, ranges));
}
