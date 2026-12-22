import { useCallback, useMemo, useRef, useState, type MouseEvent } from "react";
import { useDataColor } from "../theme/dataColor";
import { useRemembered, useRestorePageScroll } from "../pageMemory";
import {
  chronologyAxis,
  firstLookExpansion,
  type ChartColumn,
  type ChartMark,
  type ChronologyMode,
} from "../chronology";
import { nodeById, timeTitle } from "../model";
import { useSession } from "../session";
import type { Work } from "../types";
import { Caret } from "../ui";
import { CHRONOLOGY_NO_STORY_LINES, NO_VOLUMES_OR_CHAPTERS_YET } from "./Onboarding";
import { firstChar, type StripList } from "../tabs/ListStrip";
import { LeftRail, useRailInStrip } from "./LeftRail";
import { LIST_ROW, LIST_ROW_MARK, LIST_ROW_META, LIST_ROW_NAME, LIST_ROW_OFF, LIST_ROW_ON, ListDot, ListHead, ListNote, ListSearch, ListSection } from "./ListSkeleton";

// Sized to the text they hold: every one of these grew when the labels did.
const ROW_H = 30;
const BAND_H = 26;
const LABEL_H = 30;
// Wide enough that the indent has somewhere to go without eating the titles.
const AXIS_W = 168;
const PAD_TOP = 8;
const PAD_BOTTOM = 14;

const NEUTRAL = "#8b8177";

const TIER_RANK: Record<ChartMark["tier"], number> = {
  explicit: 0,
  inherited: 1,
  carried: 2,
};

/** Room a fold caret takes out of the label beside it. */
const CARET_W = 14;
/** Padding and gap inside a column label, plus a little slack. */
const LABEL_CHROME = 20;

/**
 * `1 沈砚入巡夜司` is nine characters but not nine of anything: the number and
 * its space are about half as wide as the hanzi. Counting characters made the
 * column too narrow for exactly the labels worth reading.
 */
function labelWidth(label: string): number {
  let width = 0;
  for (const char of label) {
    width += /[⺀-鿿＀-￯]/.test(char) ? 13 : 7;
  }
  return width;
}

/**
 * Columns widen to fit their longest label rather than truncating everything
 * to a fixed width — a chart of 「1.1.1 墨点是谁点的」 is unreadable at 58px.
 * The caret counts too: it is drawn inside the column, so a width measured
 * from the text alone truncates exactly the columns you can open.
 */
function columnWidth(labels: string[], withCaret: boolean): number {
  const widest = labels.reduce((max, label) => Math.max(max, labelWidth(label)), 0);
  const room = widest + LABEL_CHROME + (withCaret ? CARET_W : 0);
  return Math.min(190, Math.max(84, room));
}

function lineColor(currentWork: Work, lineId: string | null): string {
  const line = currentWork.lines.find((item) => item.id === lineId);
  return line?.color ?? NEUTRAL;
}

function markColor(currentWork: Work, mark: ChartMark): string {
  return lineColor(currentWork, mark.lineId);
}

/**
 * Three tiers, not two. `carried` means nothing marked this stretch at all —
 * folding it in with `inherited` would hide exactly the gaps worth seeing.
 */
function Mark({ x, y, color, tier }: { x: number; y: number; color: string; tier: ChartMark["tier"] }) {
  if (tier === "carried") {
    return (
      <circle
        data-chart-mark=""
        cx={x}
        cy={y}
        r={3.5}
        fill="none"
        stroke={color}
        strokeWidth={1}
        strokeDasharray="2 2"
        opacity={0.75}
      />
    );
  }
  return (
    <circle
      data-chart-mark=""
      cx={x}
      cy={y}
      r={4}
      fill={color}
      opacity={tier === "inherited" ? 0.55 : 1}
    />
  );
}

function Chart({
  currentWork,
  mode,
  lineId,
  expanded,
  rowExpanded,
  onToggle,
  onToggleRow,
  onSelect,
  onOpenRow,
}: {
  currentWork: Work;
  mode: ChronologyMode;
  lineId: string;
  expanded: ReadonlySet<string>;
  rowExpanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onToggleRow: (id: string) => void;
  onSelect: (column: ChartColumn) => void;
  onOpenRow: (timeNodeId: string) => void;
}) {
  const frame = useRef<SVGSVGElement>(null);
  // -1 on either coordinate means the pointer is beside that axis rather than
  // on it: over a row's title, or over a column's label above the plot.
  const [hover, setHover] = useState<{ row: number; col: number } | null>(null);

  // Resolving every position's story time is the expensive part of a redraw,
  // and the pointer moving must not pay for it.
  // 线色是作者给的数据色：深色主题下只调明暗（`theme/dataColor.ts`），只在画的地方换。
  const shownData = useDataColor();
  const axis = useMemo(
    () => chronologyAxis(currentWork, mode, { lineId, expanded, rowExpanded }),
    [currentWork, mode, lineId, expanded, rowExpanded],
  );
  const bandRows = axis.bands.length
    ? Math.max(...axis.bands.map((band) => band.depth)) + 1
    : 0;
  const colW = columnWidth(
    [
      ...axis.columns.map((column) => column.label),
      ...axis.bands.map((band) => band.label),
    ],
    axis.columns.some((column) => column.expandable),
  );
  const bandsH = bandRows * BAND_H;
  const labelsTop = PAD_TOP + bandsH;
  // Bands and column labels both live above the plot, so an item does not jump
  // from the bottom of the chart to the top just because it was expanded.
  const plotTop = labelsTop + LABEL_H;
  const height = plotTop + axis.rows.length * ROW_H + PAD_BOTTOM;
  const width = AXIS_W + axis.columns.length * colW;
  const rowY = (index: number) => plotTop + index * ROW_H + ROW_H / 2;
  const colX = (index: number) => AXIS_W + index * colW + colW / 2;

  const track = (event: MouseEvent<SVGSVGElement>) => {
    const box = frame.current?.getBoundingClientRect();
    if (!box) return;
    const row = Math.floor((event.clientY - box.top - plotTop) / ROW_H);
    const col = Math.floor((event.clientX - box.left - AXIS_W) / colW);
    const at = {
      row: row >= 0 && row < axis.rows.length ? row : -1,
      col: col >= 0 && col < axis.columns.length ? col : -1,
    };
    // Same cell, same object: the pointer crossing a row must not redraw a
    // chart that has not changed.
    setHover((held) =>
      held && held.row === at.row && held.col === at.col ? held : at,
    );
  };

  /*
    ~~一个分支管所有「画不出列」：一律「这条线上还没有节点。」~~ —— 作者 10-05 同意拆开：那一句只在「有这条线、线上没节点」时是
    真话。包里一条线都没有时它说的是一条不存在的线（那一种现在根本走不到这里，`ChronologySurface` 先接住了）；「全书章序」
    不看线，它空着说的是「没有卷也没有章」。
  */
  if (axis.columns.length === 0) {
    return (
      <p className="px-6 py-10 text-[13px] leading-5 text-(color:--c-a0958a)">
        {mode === "node" ? "这条线上还没有节点。" : NO_VOLUMES_OR_CHAPTERS_YET}
      </p>
    );
  }

  return (
    // 图在自己的滚动区里横着滚、竖着滚（`data-scrolls-x`）：这一块被挤窄时（`paneFit.ts`）图不缩，页面本身不横滚。
    <div data-scrolls-x="" data-page-scroll="plan-chronology:chart" className="min-h-0 flex-1 overflow-auto">
      <svg
        ref={frame}
        width={width}
        height={height}
        role="img"
        aria-label="时序图"
        className="block"
        onMouseMove={track}
        onMouseLeave={() => setHover(null)}
      >
        {/* The row and column under the pointer, from one piece of state rather
            than two `:hover` rules — only the topmost element under the pointer
            takes `:hover`, so a crosshair cannot be written that way. They are
            translucent, so the cell where they cross is the darkest thing on
            the chart without anything special being drawn there. */}
        {hover && hover.row >= 0 && (
          <rect
            data-testid="hover-row"
            x={0}
            y={rowY(hover.row) - ROW_H / 2}
            width={width}
            height={ROW_H}
            fill={NEUTRAL}
            opacity={0.08}
          />
        )}
        {hover && hover.col >= 0 && (
          <rect
            data-testid="hover-column"
            x={AXIS_W + hover.col * colW}
            y={labelsTop}
            width={colW}
            height={LABEL_H + axis.rows.length * ROW_H}
            fill={NEUTRAL}
            opacity={0.08}
          />
        )}

        {axis.rows.map((row, index) => (
          <g key={row.id}>
            <line
              x1={AXIS_W}
              x2={width}
              y1={rowY(index)}
              y2={rowY(index)}
              stroke={NEUTRAL}
              strokeWidth={1}
              opacity={0.08}
            />
            <foreignObject
              data-testid="row-label"
              x={0}
              y={rowY(index) - ROW_H / 2}
              width={AXIS_W - 8}
              height={ROW_H}
            >
              {/* Indented from the left, like the timeline page and the pickers.
                  Right-aligning these lined up every label's *end*, which put a
                  top-level 卷2 further right than a nested 第2段 and read as no
                  hierarchy at all. */}
              <div
                className="flex h-full items-center pr-2"
                style={{ paddingLeft: row.depth * 12 + 6 }}
              >
                {/* A group folds; a moment is a place, so it opens. The caret
                    and the title are one button either way — two buttons doing
                    the same thing would only be two things to aim at. */}
                {row.expandable ? (
                  <button
                    type="button"
                    aria-label={`${rowExpanded.has(row.id) ? "收起" : "展开"}时间分组 ${row.label}`}
                    title={row.label}
                    onClick={() => onToggleRow(row.id)}
                    className="flex min-w-0 items-center gap-1 text-left text-(color:--c-8d8277) transition hover:text-(color:--c-6f655c)"
                  >
                    <Caret open={rowExpanded.has(row.id)} className="text-(color:--c-8b7f72)" />
                    <span className="min-w-0 truncate text-[12px] font-semibold uppercase tracking-[0.04em]">
                      {row.label}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={`跳到时间点 ${row.label}`}
                    title={row.label}
                    onClick={() => onOpenRow(row.id)}
                    className="flex min-w-0 items-center gap-1 text-left text-(color:--c-6f655c) transition hover:text-(color:--c-3f3730)"
                  >
                    {/* A moment keeps the caret's gutter, so its title lines up
                        with the titles around it, not with their arrows. */}
                    <span className="w-3.5 shrink-0" />
                    <span className="min-w-0 truncate text-[13px]">
                      {row.label}
                    </span>
                  </button>
                )}
              </div>
            </foreignObject>
          </g>
        ))}

        {/* The band is the only way back: an expanded item has given up its
            column, so collapsing has to live here. */}
        {axis.bands.map((band) => (
          <foreignObject
            key={`${band.depth}-${band.id}`}
            x={AXIS_W + band.from * colW + 2}
            y={PAD_TOP + band.depth * BAND_H}
            width={(band.to - band.from + 1) * colW - 4}
            height={BAND_H - 4}
          >
            <button
              type="button"
              aria-label={`收起 ${band.label}`}
              onClick={() => onToggle(band.id)}
              className="flex h-full w-full items-center gap-1 truncate rounded px-2 text-left text-[13px] text-(color:--c-6f655c) transition hover:bg-(color:--c-e6ddd3)"
              style={{ backgroundColor: "var(--c-r139-129-119-0_10)" }}
            >
              <Caret open className="text-(color:--c-8b7f72)" />
              <span className="truncate">{band.label}</span>
            </button>
          </foreignObject>
        ))}

        {/* 同一个计划节点挂的几处正文，按叙述先后连成一条折线（章序模式；计划节点序那边 `traces` 恒为空）。
            作者 2026-09-13 选的「照文档补上」——PRD 那句「这五处横向散开并以同色细线相连」。

            **画在点下面**：先画的在下面，点盖在线的拐角上，线不遮任何一个点。
            **和列内那条竖线分得出来**：竖线说的是「同一列」，1px、不透明度 0.22，只是一道影子；这条线说的是
            「同一个节点」，稍粗一点（1.5px）、实一点（0.4），圆角拐弯——但仍是半透明的细线，点才是主角。
            要是作者看了嫌乱，下一步是「只在指到某个点时才连」（作者自己说的退路），不是再加粗减淡。 */}
        {axis.traces.map((trace) => (
          <polyline
            key={`trace-${trace.nodeId}`}
            data-testid={`trace-${trace.nodeId}`}
            points={trace.points.map((point) => `${colX(point.col)},${rowY(point.row)}`).join(" ")}
            fill="none"
            stroke={shownData(lineColor(currentWork, trace.lineId))}
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            opacity={0.4}
          />
        ))}

        {axis.columns.map((column, index) => {
          const x = colX(index);
          // Folding the vertical axis can land several moments on one row;
          // that column then shows one mark there, at the strongest tier.
          const byRow = new Map<number, ChartMark>();
          column.marks.forEach((mark) => {
            const at = mark.timePointId
              ? axis.rowOfPoint.get(mark.timePointId)
              : undefined;
            if (at === undefined) return;
            const held = byRow.get(at);
            if (!held || TIER_RANK[mark.tier] < TIER_RANK[held.tier]) {
              byRow.set(at, mark);
            }
          });
          const placed = [...byRow.entries()].sort((a, b) => a[0] - b[0]);
          const ys = placed.map(([at]) => rowY(at));
          return (
            <g key={column.id}>
              {/* A column with nothing to place still exists; a faint dashed
                  spine says so rather than leaving a hole that reads as a bug. */}
              {ys.length === 0 && (
                <line
                  data-testid={`empty-${column.id}`}
                  x1={x}
                  x2={x}
                  y1={plotTop}
                  y2={plotTop + axis.rows.length * ROW_H}
                  stroke={NEUTRAL}
                  strokeWidth={1}
                  strokeDasharray="3 4"
                  opacity={0.1}
                />
              )}

              {/* Kept deliberately faint: the connector says "same column",
                  the marks carry the meaning. */}
              {ys.length > 1 && (
                <line
                  data-testid={`span-${column.id}`}
                  x1={x}
                  x2={x}
                  y1={Math.min(...ys)}
                  y2={Math.max(...ys)}
                  stroke={shownData(markColor(currentWork, placed[0][1]))}
                  strokeWidth={1}
                  opacity={0.22}
                />
              )}

              {placed.map(([at, mark]) => (
                <Mark
                  key={`${column.id}-${at}`}
                  x={x}
                  y={rowY(at)}
                  color={shownData(markColor(currentWork, mark))}
                  tier={mark.tier}
                />
              ))}

              <foreignObject
                data-testid="column-label"
                x={AXIS_W + index * colW}
                y={labelsTop}
                width={colW}
                height={LABEL_H}
              >
                <div className="flex h-full items-center gap-1 px-1.5">
                  {column.expandable && (
                    <button
                      type="button"
                      aria-label={`展开 ${column.label}`}
                      onClick={() => onToggle(column.id)}
                      className="text-(color:--c-8b7f72) transition hover:text-(color:--c-3f3730)"
                    >
                      <Caret open={false} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelect(column)}
                    title={column.label}
                    className="min-w-0 flex-1 truncate text-left text-[13px] leading-tight text-(color:--c-6f655c) transition hover:text-(color:--c-3f3730)"
                  >
                    {column.label}
                  </button>
                  {column.conflicts > 0 && (
                    <span
                      role="img"
                      aria-label={`${column.label} 有 ${column.conflicts} 处冲突标注`}
                      className="shrink-0 text-[13px] leading-none text-(color:--c-a66060)"
                    >
                      ⚠
                    </span>
                  )}
                </div>
              </foreignObject>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function ChronologySurface() {
  const session = useSession();
  const currentWork = session.planWork;
  // 切走再切回来原样还在（作者 11-15「九页各记各的状态」，`pageMemory.tsx`）：排法、展开的列和行、图滚到哪（`data-page-scroll`）。
  const [mode, setMode] = useRemembered<ChronologyMode>("plan-chronology:mode", "node");
  /*
    第一次进来展开到图上有东西可看（通读清单 12-22 之后的小项，单子 UIPOLISH 7，`firstLookExpansion`）：从最外层往里一层层展开，直到露出的点不少于 8 个或者全展开。
    ~~列全折（计划节点序）/ 只展开卷（全书章序），行照 `defaultRowExpansion`~~：写开了的书一进来整张图只有两个点。只在页记忆里还没有这一格时算（`useRemembered`
    的初值），作者自己折过、展开过的照旧记着；同一面的列和行一起算一次（`firstLook`）。
  */
  const firstLookRef = useRef<Partial<Record<ChronologyMode, ReturnType<typeof firstLookExpansion>>>>({});
  const firstLook = (of: ChronologyMode) => (firstLookRef.current[of] ??= firstLookExpansion(currentWork, of, session.lineId));
  const [nodeExpanded, setNodeExpanded] = useRemembered<Set<string>>("plan-chronology:node-expanded", () => firstLook("node").expanded);
  const [chapterExpanded, setChapterExpanded] = useRemembered<Set<string>>("plan-chronology:chapter-expanded", () => firstLook("chapter").expanded);
  // Each mode keeps its own vertical fold: the timeline is the same, but how
  // much of it you want open differs between reading a line and reading the book.
  const [nodeRows, setNodeRows] = useRemembered<Set<string>>("plan-chronology:node-rows", () => firstLook("node").rowExpanded);
  const [chapterRows, setChapterRows] = useRemembered<Set<string>>("plan-chronology:chapter-rows", () => firstLook("chapter").rowExpanded);
  useRestorePageScroll("plan-chronology");

  const expanded = mode === "node" ? nodeExpanded : chapterExpanded;
  const setExpanded = mode === "node" ? setNodeExpanded : setChapterExpanded;
  const rowExpanded = mode === "node" ? nodeRows : chapterRows;
  const setRowExpanded = mode === "node" ? setNodeRows : setChapterRows;

  const toggleRow = (id: string) =>
    setRowExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /**
   * A column that can still be opened is a group, whatever it is made of, and
   * opening it is what its title means — the same rule the time axis follows.
   * Only a column with nothing left inside it is a place, and then it is a way
   * in to wherever that place actually lives.
   *
   * A column is only ever drawn collapsed: an expanded one has given up its
   * slot to its children and lives on the band, which is where its collapse
   * lives too. So `expandable` here always means "opens".
   */
  const select = (column: ChartColumn) => {
    if (column.expandable) {
      toggle(column.id);
      return;
    }
    if (column.kind === "node") {
      const node = nodeById(currentWork, column.id);
      if (!node) return;
      session.setLineId(node.lineId);
      session.setPlanFocus(node.parentId);
      session.setNodeId(node.id);
      session.setPlanPane("tree");
      return;
    }
    if (column.kind === "beat") {
      const [chapterId, beatId] = column.id.split(":");
      session.openWritingAt({ chapterId, beatId });
      return;
    }
    if (column.kind === "chapter") {
      session.openWritingAt({ chapterId: column.id, beatId: null });
    }
    // A volume with no chapters is neither a group nor a place; it stays put.
  };

  const openTimeNode = (timeNodeId: string) => {
    session.setTimeNodeId(timeNodeId);
    session.setPlanPane("timeline");
  };

  /*
    空包上不画一层空架子（作者 10-05：同意把上一单列的「时序图没有故事线」一起改）。~~原来一条线都没有时照旧画：空的选线下拉、
    两种排法、图例、「这条线上还没有节点。」~~——一个没有选项的下拉、一句说「这条线」的话，指的都是不存在的东西。

    两件事分开问，因为两种排法要的东西不一样：
    - **没有线**：认会话交出来的 `lineId === null`（会话里收口过，null 只表示「包里一条线都没有」），不在这里另数一遍
      `lines`。「计划节点序」靠线，没线时那一面只有一句话，选线下拉、图例都不画。
    - **没有卷也没有章**：「全书章序」只按卷和章排，不看线——包里有章、还没建线的时候它画得出真东西，所以没线时那两颗切换
      **留着**；两样都没有（空包）才整块只剩一句话，切换、图例、底下那行读法说明一起不画。
  */
  const noLines = session.lineId === null;
  const noNarrative = currentWork.volumes.length === 0 && currentWork.chapters.length === 0;
  /** 这一面眼下画不画图：没线的计划节点序不画（只有那一句）。图例、底下的读法说明只跟着图走。 */
  const lineless = mode === "node" && noLines;

  if (noLines && noNarrative) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-(color:--c-f8f5f0) px-4 pt-4 @min-[600px]:px-6 @min-[600px]:pt-5">
        <ChronologyLegend mode={mode} />
        <ChronologyEmpty text={CHRONOLOGY_NO_STORY_LINES} />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-(color:--c-f8f5f0)">
      <ChronologyLegend mode={mode} />
      {/*
        工具条按这一块拿到的宽度排（容器在外面那一层，`paneFit.ts`）：放得下是三格（线｜两种排法｜图例），放不下就折行——线和排法
        一行、图例另起一行，再窄排法也另起一行。每颗按钮、每个图例的字都不拆开（`whitespace-nowrap`），宁可整颗换行。
      */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-(color:--c-e2d9cf) px-4 py-3 @min-[600px]:grid @min-[600px]:grid-cols-[1fr_auto_1fr] @min-[600px]:gap-4 @min-[600px]:px-6">
        <div className="hidden @min-[600px]:block">
          {/*
            ~~选线的下拉（色点 +「主线 ▾」）~~——作者 11-14 批的左侧导航：「时序图左栏按你说的，放线清单当图例」，左栏那张线的清单
            （`ChronologyLegend`）点哪条图上就显示哪条，代替这个下拉。这一格留着空，排法那两颗照旧在正中；窄了（折行的那一种排法）不画，
            不然它在排法前面白占一道缝。
          */}
        </div>

        <div className="flex items-center rounded-xl bg-(color:--c-eee9e2) p-1">
          {(
            [
              ["node", "计划节点序"],
              ["chapter", "全书章序"],
            ] as const
          ).map(([id, label]) => (
            <button
              type="button"
              key={id}
              onClick={() => setMode(id)}
              className={`whitespace-nowrap rounded-lg px-3 py-2 text-[14px] font-medium transition @min-[600px]:px-4 ${
                mode === id
                  ? "bg-(color:--c-172c2a) text-(color:--c-f6e7b0) shadow-sm"
                  : "text-(color:--c-756b62) hover:bg-white/75"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {!lineless && (
        <div className="flex flex-wrap items-center gap-3 text-[13px] text-(color:--c-8b8177) @min-[600px]:justify-end">
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-(color:--c-7d7268)" />
            声明
          </span>
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-(color:--c-7d7268) opacity-55" />
            继承
          </span>
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="inline-block h-2.5 w-2.5 rounded-full border border-dashed border-(color:--c-7d7268)" />
            补间
          </span>
        </div>
        )}
      </div>

      {lineless ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 @min-[600px]:px-6 @min-[600px]:pt-5">
          <ChronologyEmpty text={CHRONOLOGY_NO_STORY_LINES} />
        </div>
      ) : (
      <Chart
        currentWork={currentWork}
        mode={mode}
        // 同样是渲染边界：`rootNodesOf` 拿一个没有线认领的 id 回来就是空的。
        lineId={session.lineId ?? ""}
        expanded={expanded}
        rowExpanded={rowExpanded}
        onToggle={toggle}
        onToggleRow={toggleRow}
        onSelect={select}
        onOpenRow={openTimeNode}
      />
      )}

      {/*
        ~~底边多垫底栏那么高（`--collab-dock-space`，LB）：这一行图例不滚动，底栏浮在这一格底部，不垫就被盖住~~——（作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上），
        这一行只留自己的内边距。
      */}
      {!lineless && (
      <div className="shrink-0 border-t border-(color:--c-eee6dd) px-4 pt-2 pb-2 text-[12px] text-(color:--c-8d8277) @min-[600px]:px-6">
        纵轴是故事时间，横轴是叙述顺序。顺叙向右下走；某一列往上跳，就是插叙或倒叙。
        {mode === "chapter" &&
          " 一列有多个点，说明这一段内部时间不一致——展开看是哪一节拍。同色细线连着的，是同一个计划节点挂的几处正文。"}
      </div>
      )}
    </div>
  );
}

/** 时序图左栏「计划节点序」那一面线清单底下那一句（作者 11-15 · 导航4）。 */
export const CHRONOLOGY_NODE_NOTE = "点一条线，图上只显示这条线的节点。";
/** 「全书章序」那一面那一句（作者 11-15 · 导航4）。 */
export const CHRONOLOGY_CHAPTER_NOTE = "图上画出所有线，颜色和这里一样。";

/**
 * 时序图的左栏：线的清单当图例（作者 11-14 批的左侧导航：「时序图左栏按你说的，放线清单当图例」，单子 order-left-rail「点哪条线图上就显示
 * 哪条，代替图上那个「主线 ▾」下拉框」）。点一行 = 原来下拉选那一条（`session.setLineId`，和故事线页共用的「选中的线」）；选中那一行白底
 * 细边框。「计划节点序」靠线：图上画的就是选中那一条的节点；「全书章序」不按线排，这一列照旧是颜色图例（图上同色细线连着的是同一条线的
 * 节点），点了换的是回「计划节点序」时看哪一条。
 *
 * 住在列表栏里（`LeftRail` portal 进去），样子是七页同一个骨架（`ListSkeleton.tsx`）。上面一格「筛选故事线」照原型：线多了按名字找。
 */
function ChronologyLegend({ mode }: { mode: ChronologyMode }) {
  const session = useSession();
  const currentWork = session.planWork;
  const [query, setQuery] = useRemembered("plan-chronology:line-query", "");
  const wanted = query.trim();
  const lines = currentWork.lines.filter((line) => wanted === "" || line.title.includes(wanted));
  /*
    侧栏收着时那一条竖条（作者 11-21，单子 order-sidebar-strip，PLAN 第 1.5 节）：每条线一条，色点同那一行、字是线名头一个字，当前那一条是选中的线。
    「筛选故事线」不照（收起前框里留着字，竖条也不少几条）。没有线时一条都没有。点了同点那一行（`session.setLineId`，走 ref 里最新的那一份）。
  */
  const inStrip = useRailInStrip();
  const shown = useDataColor("list");
  const pickRef = useRef((id: string) => session.setLineId(id));
  pickRef.current = (id: string) => session.setLineId(id);
  const stripPick = useCallback((key: string) => pickRef.current(key), []);
  const allLines = currentWork.lines;
  const lineId = session.lineId;
  const strip = useMemo<StripList | undefined>(
    () =>
      inStrip
        ? {
            label: "时序图",
            items: allLines.map((line) => ({ key: line.id, dot: shown(line.color ?? NEUTRAL), mark: firstChar(line.title), title: line.title, current: line.id === lineId })),
            pick: stripPick,
          }
        : undefined,
    [inStrip, allLines, lineId, shown, stripPick],
  );
  return (
    <LeftRail aria-label="时序图" strip={strip} className="flex min-h-0 flex-col">
      <ListHead title="时序图" />
      {currentWork.lines.length > 0 && (
        <ListSearch aria-label="筛选故事线" placeholder="筛选故事线" value={query} onChange={(event) => setQuery(event.target.value)} />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        <ListSection title="线" count={currentWork.lines.length} />
        {lines.map((line) => {
          const on = line.id === session.lineId;
          const nodes = currentWork.nodes.filter((node) => node.lineId === line.id).length;
          return (
            <button
              key={line.id}
              type="button"
              data-chronology-line={line.id}
              aria-pressed={on}
              onClick={() => session.setLineId(line.id)}
              className={`${LIST_ROW} w-[calc(100%-20px)] text-left ${on ? LIST_ROW_ON : LIST_ROW_OFF}`}
            >
              <span className={LIST_ROW_MARK}>
                <ListDot color={lineColor(currentWork, line.id)} />
              </span>
              <span className={`${LIST_ROW_NAME} ${on ? "font-semibold" : ""}`}>{line.title}</span>
              <span className={LIST_ROW_META}>{nodes} 个节点</span>
            </button>
          );
        })}
        {currentWork.lines.length === 0 ? (
          <ListNote>还没有故事线。</ListNote>
        ) : wanted !== "" && lines.length === 0 ? (
          <ListNote>没有名字里带「{wanted}」的线。</ListNote>
        ) : (
          /* 作者 11-15（导航4）照 exp 的建议定的两句：~~「选一条线，图上显示它的节点。」~~、~~「颜色同图上的连线；换回「计划节点序」时，图上显示选中那一条。」~~ */
          <ListNote>{mode === "node" ? CHRONOLOGY_NODE_NOTE : CHRONOLOGY_CHAPTER_NOTE}</ListNote>
        )}
      </div>
    </LeftRail>
  );
}

/**
 * 时序图那一块安静的空态。样子照故事线视图那一块（`VariantA.tsx` 的 `NO_STORY_LINES_YET`）：一个虚线框、一句话。
 * 宽到 640：这一句比故事线视图那句长，520 宽会把最后「图。」两个字单独挤到第二行。
 */
function ChronologyEmpty({ text }: { text: string }) {
  return (
    <p className="max-w-[640px] rounded-2xl border border-dashed border-(color:--c-d8cfc4) bg-white/55 px-5 py-4 text-[13px] leading-6 text-(color:--c-8a7f74)">
      {text}
    </p>
  );
}
