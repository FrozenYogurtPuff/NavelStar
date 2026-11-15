import type { TextEdit } from "./findReplace";
import type { ManuscriptSelection } from "./types";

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

/**
 * 「一段」的切法：**空行分段**（两个换行之间只夹空白）。
 *
 * 正文那一层报的 `ManuscriptSelection.paragraphIndex` 和底栏引用条上「光标所在那一段」
 * 读的是这同一刀——两处各切一次，迟早有一处先学会别的切法，然后引用条印的那一段和
 * `paragraphIndex` 指的那一段对不上。
 *
 * （和下面 `manuscriptParagraphRanges` 不是同一个切法：那一个是「一个 Enter 就是新的一段」，
 * 给节拍范围按段吸附用；这一个是 `paragraphIndex` 从来就用的那一个，原样搬出来，没改。）
 */
const PARAGRAPH_BREAK = /\n\s*\n/;

/** `offset` 落在第几段（从 0 数）。`PlainTextManuscript` 报 `paragraphIndex` 用的就是它。 */
export function paragraphIndexAt(text: string, offset: number): number {
  return Math.max(0, text.slice(0, offset).split(PARAGRAPH_BREAK).length - 1);
}

/**
 * 底栏引用条引用的是哪一段字——**这一轮送给 AI 的「当前选区」也是它**。
 *
 * **只有真的选中了一段才有引用**（作者 2026-09-20：「现在只要点击文本框，底栏就会显示
 * 从该章第一个字开始的引用。引用应该只有选择某个选区的时候才显示。普通点击不应显示引用
 * 部分。」）。光标折叠（`selection.text` 是空串）→ 空串 → 引用条不挂、`renderEntry`
 * 那一行 `选区：…` 也不印。**屏幕和请求体同进同退**，靠的就是这一个返回值。
 *
 * ~~从前还有第二支：只点一个位置时印「光标所在的那一段」（作者 2026-09-12：「当用户点击
 * 文本位置、或选择文本后，下方输入框上方应有小引用部分显示已经引用的文本段落」）。~~
 * **2026-09-20 作者亲自撤掉了它。** 为什么会变成一件坏事：那一支拿
 * `PARAGRAPH_BREAK`（`/\n\s*\n/`，空行分段）切段，而作者从 TXT 导进来的那本书**是单个
 * `\n` 分段**——一刀下去切不开，「光标所在那一段」就是**整整一章**。作者看到的
 * 「从该章第一个字开始的引用」正是它。所以这一支不是「口径变了」，是它在真实的书上从来
 * 就没成立过。
 *
 * 没有选区 → 空串。**这个函数是唯一的一处**：`VariantAWrite` 的 `useContextList` 拿它填
 * 「当前选区」，引用条再从清单里原样读回来（`contextList.ts` 的 `selectionQuote`），屏幕
 * 上那一条和请求体里那一段因此是同一个值，不是两边各算一份。
 */
export function quotedText(selection: ManuscriptSelection | null): string {
  return selection === null ? "" : selection.text;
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

/**
 * 「第 a 段」「第 a—b 段」在这段正文里是哪一截（作者 10-21 转来的使用意见第 7 条：回复里的段号点一下跳过去）：段号同 `read_chapter`
 * （一个换行就是一段，空行不算一段，1 起），按 `manuscriptParagraphRanges` 那一刀——采纳正文提议换算段号用的也是它，不另写一份。和后端那一份
 * （`agent_tools._paragraph_spans`）对拍：`contracts/paragraph-numbering-golden.json`。
 *
 * 起段不在这一章里（小于 1、比全章段数大、这一章没有正文）回 `null`。止段比全章段数大截到最后一段；比起段小照起段。
 */
export function paragraphSpanByNumber(text: string, from: number, to: number): { start: number; end: number } | null {
  const ranges = manuscriptParagraphRanges(text);
  if (!Number.isInteger(from) || from < 1 || from > ranges.length) return null;
  const last = ranges[Math.min(Math.max(to, from), ranges.length) - 1];
  return { start: ranges[from - 1].from, end: last.to };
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

/** 一条节拍范围还没吸到整段的样子（`shiftBeatRangesAtEdits` 交回、下一笔改动接着用）。 */
export type BeatRangeClaim = { start: number; end: number };

/**
 * **改动位置确知的那几路**挪节拍范围（EXP-BATCH16 单 36 · R14，作者 11-10 批）：作者在正文里打字、回车、粘贴（编辑器按光标交出那一处，`textChange.ts`
 * 的 `editEndingAt`）、工具条「粘贴」、采纳 / 撤回 AI 的正文提议（提议自己知道插在哪一段后面、换掉了哪几段）。
 *
 * ~~打字那一路走 `remapBeatRangesAfterTextChange`、只拿改前改后两份正文掐头去尾比~~：在 A 最后一段末尾回车和在 B 第一段段首回车，改后的正文一模一样，
 * 只比正文分不出是哪一种；分不出就按「起点 −1、终点 +1」归，A 末尾回车接着打的那一句两边都不归，一次贴进来的两段归了 B（exp 复现，R14）。
 *
 * 位移同 `shiftBeatRangesAcrossEdits`（终点上的插入算进这条范围），**交界处的规矩**：
 *
 * - 在某个节拍最后一段末尾回车、粘贴、接着打的，归这个节拍——插入点正好在它的终点上，终点跟着往后挪；
 * - 在一个节拍第一段段首回车、再回上一行打的，也归这个节拍（同拆段：两半都还在原来那一节）——**纯插入正好落在起点上，起点不动**，插进来的字算在里面。
 *   这一条是和「全部替换」那一个唯一不同的地方：那一个的起点上的插入挪到插入之后；它今天碰不到纯插入（查找命中都有字），这里不改它（单子「别碰」）；
 * - 本来就夹在两个节拍中间、这次没碰到的老段落照旧不归：插入不在任何一条范围的端点上，两头都照常位移。
 *
 * **回车之后那一行是空的**：吸到整段（`alignBeatRangesToParagraphs`，空行不算段）会把终点缩回上一段末尾、起点推到下一段段首，下一笔在那一行上打的字
 * 就两边都不归了。所以除了吸好的范围，还交回一份**没吸之前**的（`claims`）：只留「比吸好的多出来的那一截全是空白」的端点——这一行是从哪个节拍里回车
 * 出来的，下一笔接着用它（`held`）位移，那一行上打的字就还算在那个节拍里。别的情形 `claims` 就是吸好的那一份。
 *
 * `held`：上一次交回的 `claims`。调用方只在「正文和范围都还是上一次交出去的那一份」时才给（会话那一层核，`session.tsx` 的 `heldClaimsRef`），别处
 * 改过正文或范围（撤销、拖边界、全部替换、拆合落地……）就不给，照现在的范围算。
 */
export function shiftBeatRangesAtEdits(
  nextText: string,
  edits: readonly TextEdit[],
  beats: readonly OffsetRange[],
  currentRanges: Readonly<Record<string, { start: number; end: number } | null>>,
  held: Readonly<Record<string, BeatRangeClaim>> | null = null,
): { ranges: Record<string, { start: number; end: number } | null>; claims: Record<string, BeatRangeClaim> } {
  const shifted = (offset: number, side: "start" | "end") => {
    let shift = 0;
    for (const edit of edits) {
      const insertion = edit.start === edit.end;
      // 起点上的纯插入不算在它前面（段首回车、段首接着打，归这个节拍）；别的照 `shiftBeatRangesAcrossEdits`。
      const before = edit.end < offset || (edit.end === offset && !(insertion && side === "start"));
      if (before) {
        shift += edit.text.length - (edit.end - edit.start);
        continue;
      }
      if (edit.start >= offset) break;
      return side === "start" ? edit.start + shift : edit.start + shift + edit.text.length;
    }
    return offset + shift;
  };

  const moved = beats.flatMap((beat) => {
    const current = currentRanges[beat.id];
    if (current === null) return [];
    const range = held?.[beat.id] ?? current ?? { start: beat.start, end: beat.end };
    return [{ id: beat.id, start: shifted(range.start, "start"), end: shifted(range.end, "end") }];
  });
  const aligned = alignBeatRangesToParagraphs(nextText, moved);
  const blank = (from: number, to: number) => from < to && nextText.slice(from, to).trim() === "";
  const claims: Record<string, BeatRangeClaim> = {};
  for (const raw of moved) {
    const snapped = aligned[raw.id];
    if (snapped === null || snapped === undefined) continue;
    claims[raw.id] = {
      start: raw.start < snapped.start && blank(raw.start, snapped.start) ? raw.start : snapped.start,
      end: raw.end > snapped.end && blank(snapped.end, raw.end) ? raw.end : snapped.end,
    };
  }
  return {
    ranges: Object.fromEntries(
      beats.map((beat) => [beat.id, currentRanges[beat.id] === null ? null : (aligned[beat.id] ?? null)]),
    ),
    claims,
  };
}

export function manuscriptCharacterCount(
  text: string,
  start: number,
  end: number,
): number {
  return text.slice(start, end).replace(/\s/g, "").length;
}

/**
 * 一个节拍多少字：这一章这一份正文里它那一截（`range`），同 `manuscriptCharacterCount` 一把尺；还没落在正文里（没有范围）是 0。章节树上节拍那一行
 * 报的数、本章总览「节拍」那一段的数都调它（单子 order-chapter-overview：~~范围长度~~——「南市火光」按范围长度是 137、树上是 133，两处要一个数）。
 */
export function beatCharacterCount(
  text: string,
  range: { start: number; end: number } | null | undefined,
): number {
  return range === null || range === undefined ? 0 : manuscriptCharacterCount(text, range.start, range.end);
}

/**
 * 界面上摆「N 字」的那几处悬停看到的那一句（作者 10-21 转来的使用意见第 10 条：「196 字」是怎么数的）。说的就是上面
 * `manuscriptCharacterCount` 的数法：`\s` 那一套空白（空格、全角空格、换行、制表……）去掉，别的每个字符算一个，标点也算。后端
 * `text_metrics.manuscript_character_count` 是同一套（照 ECMAScript 的 `\s` 一字不差）。
 */
export const CHARACTER_COUNT_RULE = "按字符数：去掉空格和换行，标点也算。";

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
