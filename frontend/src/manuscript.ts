import type { TextEdit } from "./findReplace";

export type ManuscriptParagraphRange = {
  index: number;
  from: number;
  to: number;
};

type OffsetRange = {
  id: string;
  start: number;
  end: number;
};

/**
 * The colour a beat gets when nothing has chosen one for it. Beats carry their
 * own colour now, so this is only reached twice: seeding the sample book, and
 * minting a beat the author just added.
 */
const DEFAULT_BEAT_COLORS = [
  "#5b8def",
  "#3cb371",
  "#d49a18",
  "#d4679a",
  "#8a7ce6",
  "#2aa8a0",
  "#e07a4c",
  "#6b9e3a",
] as const;

export function defaultBeatColor(index: number): string {
  return DEFAULT_BEAT_COLORS[index % DEFAULT_BEAT_COLORS.length];
}

export function paragraphs(text: string): string[] {
  if (!text.trim()) return ["（这一章还没有正文。）"];
  return text.split(/\n\s*/);
}

/** Paragraphs are separated by a line break. One Enter starts a new one. */
export function manuscriptParagraphRanges(
  text: string,
): ManuscriptParagraphRange[] {
  if (text.length === 0) return [];

  const ranges: ManuscriptParagraphRange[] = [];
  const separator = /\n(?:[\t ]*\n)*/g;
  let from = 0;
  let match = separator.exec(text);

  while (match !== null) {
    if (match.index > from) {
      ranges.push({ index: ranges.length, from, to: match.index });
    }
    from = match.index + match[0].length;
    match = separator.exec(text);
  }

  if (from < text.length) {
    ranges.push({ index: ranges.length, from, to: text.length });
  }

  return ranges;
}

function nearestIndex(values: readonly number[], target: number): number {
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  values.forEach((value, index) => {
    const distance = Math.abs(value - target);
    if (distance < bestDistance) {
      bestIndex = index;
      bestDistance = distance;
    }
  });
  return bestIndex;
}

/**
 * Convert fixture-era character ranges to whole-paragraph ranges. Ranges are
 * processed in beat order so a later beat never reclaims a paragraph already
 * assigned to an earlier beat.
 */
export function alignBeatRangesToParagraphs(
  text: string,
  beats: readonly OffsetRange[],
): Record<string, { start: number; end: number } | null> {
  const paragraphRanges = manuscriptParagraphRanges(text);
  if (paragraphRanges.length === 0) {
    return Object.fromEntries(beats.map((beat) => [beat.id, null]));
  }

  const starts = paragraphRanges.map((paragraph) => paragraph.from);
  const ends = paragraphRanges.map((paragraph) => paragraph.to);
  let previousEnd = 0;

  return Object.fromEntries(
    beats.map((beat) => {
      const firstAvailable = paragraphRanges.findIndex(
        (paragraph) => paragraph.from >= previousEnd,
      );
      if (firstAvailable === -1) {
        return [beat.id, null];
      }

      const startIndex = Math.max(
        firstAvailable,
        nearestIndex(starts, beat.start),
      );
      if (startIndex >= paragraphRanges.length) {
        return [beat.id, null];
      }
      const endIndex = Math.max(startIndex, nearestIndex(ends, beat.end));
      const range = {
        start: paragraphRanges[startIndex].from,
        end: paragraphRanges[Math.min(endIndex, paragraphRanges.length - 1)].to,
      };
      previousEnd = range.end;
      return [beat.id, range.end > range.start ? range : null];
    }),
  );
}

export function remapBeatRangesAfterTextChange(
  previousText: string,
  nextText: string,
  beats: readonly OffsetRange[],
  currentRanges: Readonly<
    Record<string, { start: number; end: number } | null>
  >,
): Record<string, { start: number; end: number } | null> {
  let changeStart = 0;
  const commonLength = Math.min(previousText.length, nextText.length);
  while (
    changeStart < commonLength &&
    previousText[changeStart] === nextText[changeStart]
  ) {
    changeStart += 1;
  }

  let suffixLength = 0;
  while (
    suffixLength < previousText.length - changeStart &&
    suffixLength < nextText.length - changeStart &&
    previousText[previousText.length - suffixLength - 1] ===
      nextText[nextText.length - suffixLength - 1]
  ) {
    suffixLength += 1;
  }

  const previousChangeEnd = previousText.length - suffixLength;
  const nextChangeEnd = nextText.length - suffixLength;
  const delta = nextChangeEnd - previousChangeEnd;
  const mapOffset = (offset: number, association: -1 | 1) => {
    if (previousText === nextText) return offset;
    const safe = Math.max(0, Math.min(offset, previousText.length));
    if (safe <= changeStart) return safe;
    if (safe >= previousChangeEnd) {
      return Math.max(0, Math.min(nextText.length, safe + delta));
    }
    return association < 0 ? changeStart : nextChangeEnd;
  };

  const remappable = beats.flatMap((beat) => {
    const current = currentRanges[beat.id];
    if (current === null) return [];
    const range = current ?? { start: beat.start, end: beat.end };
    return [
      {
        id: beat.id,
        start: mapOffset(range.start, -1),
        end: mapOffset(range.end, 1),
      },
    ];
  });
  const aligned = alignBeatRangesToParagraphs(nextText, remappable);

  return Object.fromEntries(
    beats.map((beat) => [
      beat.id,
      currentRanges[beat.id] === null ? null : (aligned[beat.id] ?? null),
    ]),
  );
}

/**
 * 一次**散点**改动之后的节拍范围。上面那一个的姊妹，用在已经知道「改了哪几处」的
 * 时候——今天只有一处来路：章内查找的「替换」与「全部替换」。
 *
 * **为什么不能用上面那一个。** `remapBeatRangesAfterTextChange` 求的是公共前缀与
 * 公共后缀，中间**当成一次连续改动**，落在里面的偏移一律塌到区间边界上。作者敲字
 * 时这个模型是对的（改动本来就只有一处）；「全部替换」不是：第 1 段和第 40 段各换
 * 一处，改动区间就横跨 1 到 40，**中间每一条节拍范围的起止都会被塌到两端**，再经
 * `alignBeatRangesToParagraphs` 一吸附，一条本来只圈着第 20 段的范围会张开成 1 到
 * 40 段。作者按一次「全部替换」，整章的节拍标记静默作废，屏幕上什么都不说。
 *
 * 这里不猜：每一处替换的位置和长度差都是现成的，一条范围端点的位移量就等于**所有
 * 结束位置在它之前的替换**的长度差之和——精确，不是近似。
 *
 * **端点跨在某一处替换中间时的规矩：把整处替换算进这条范围里**（起点退到替换的开
 * 头，终点推到替换的结尾）。这样两边都不会把一处替换切成两半分给两条范围，而不变
 * 式「替换前后，每一条节拍范围圈住的正文在语义上还是同一段」也就守得住。它今天走
 * 不到：查找框是一行输入，命中里不会有换行，所以一处命中整个落在一个段落里，而节
 * 拍范围的端点都在段落边界上。规矩写在这里是为了它哪天走到时不用现编。
 *
 * 末尾照样过一遍 `alignBeatRangesToParagraphs`，和上面那一个一样：范围按整段吸附
 * 是这个项目里节拍范围的形状，替换的正文里带了换行时也得还是这个形状。
 */
export function shiftBeatRangesAcrossEdits(
  nextText: string,
  edits: readonly TextEdit[],
  beats: readonly OffsetRange[],
  currentRanges: Readonly<
    Record<string, { start: number; end: number } | null>
  >,
): Record<string, { start: number; end: number } | null> {
  const shifted = (offset: number, association: -1 | 1) => {
    let shift = 0;
    for (const edit of edits) {
      if (edit.end <= offset) {
        shift += edit.text.length - (edit.end - edit.start);
        continue;
      }
      if (edit.start >= offset) break;
      return association < 0
        ? edit.start + shift
        : edit.start + shift + edit.text.length;
    }
    return offset + shift;
  };

  const moved = beats.flatMap((beat) => {
    const current = currentRanges[beat.id];
    if (current === null) return [];
    const range = current ?? { start: beat.start, end: beat.end };
    return [
      {
        id: beat.id,
        start: shifted(range.start, -1),
        end: shifted(range.end, 1),
      },
    ];
  });
  const aligned = alignBeatRangesToParagraphs(nextText, moved);
  return Object.fromEntries(
    beats.map((beat) => [
      beat.id,
      currentRanges[beat.id] === null ? null : (aligned[beat.id] ?? null),
    ]),
  );
}

export function manuscriptCharacterCount(
  text: string,
  start: number,
  end: number,
): number {
  return text.slice(start, end).replace(/\s/g, "").length;
}

export function beatForParagraph(index: number): {
  id: string;
  title: string;
  tone: string;
} {
  if (index <= 0) return { id: "b4", title: "雨停", tone: "bg-amber-50" };
  if (index === 1) {
    return { id: "b5", title: "未拆的信", tone: "bg-rose-50" };
  }
  return { id: "b6", title: "南市火光", tone: "bg-sky-50" };
}
