import { useState } from "react";
import {
  chronologyAxis,
  defaultChapterExpansion,
  type ChartColumn,
  type ChartMark,
  type ChronologyMode,
} from "../chronology";
import { nodeById, timeTitle } from "../model";
import { useSession } from "../session";
import type { Work } from "../types";
import { Kicker } from "../ui";

const COL_W = 58;
const ROW_H = 26;
const BAND_H = 18;
const AXIS_W = 108;
const PAD_TOP = 10;
const PAD_BOTTOM = 34;

const NEUTRAL = "#8b8177";

function markColor(currentWork: Work, mark: ChartMark): string {
  const line = currentWork.lines.find((item) => item.id === mark.lineId);
  return line?.color ?? NEUTRAL;
}

/**
 * Three tiers, not two. `carried` means nothing marked this stretch at all —
 * folding it in with `inherited` would hide exactly the gaps worth seeing.
 */
function Mark({ x, y, color, tier }: { x: number; y: number; color: string; tier: ChartMark["tier"] }) {
  if (tier === "carried") {
    return (
      <circle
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
  onToggle,
  onSelect,
  selectedId,
}: {
  currentWork: Work;
  mode: ChronologyMode;
  lineId: string;
  expanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onSelect: (column: ChartColumn) => void;
  selectedId: string | null;
}) {
  const axis = chronologyAxis(currentWork, mode, { lineId, expanded });
  const bandRows = axis.bands.length
    ? Math.max(...axis.bands.map((band) => band.depth)) + 1
    : 0;
  const bandsH = bandRows * BAND_H;
  const plotTop = PAD_TOP + bandsH;
  const height = plotTop + axis.rows.length * ROW_H + PAD_BOTTOM;
  const width = AXIS_W + axis.columns.length * COL_W;
  const rowY = (index: number) => plotTop + index * ROW_H + ROW_H / 2;
  const colX = (index: number) => AXIS_W + index * COL_W + COL_W / 2;
  const rankOf = new Map(axis.rows.map((row, index) => [row.id, index]));

  if (axis.columns.length === 0) {
    return (
      <p className="px-6 py-10 text-[11px] leading-5 text-[#a0958a]">
        这条线上还没有节点。
      </p>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <svg
        width={width}
        height={height}
        role="img"
        aria-label="时序图"
        className="block"
      >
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
            <text
              x={AXIS_W - 10}
              y={rowY(index) + 3.5}
              textAnchor="end"
              className="fill-[#7d7268] text-[10px]"
            >
              {row.title}
            </text>
          </g>
        ))}

        {/* The band is the only way back: an expanded item has given up its
            column, so collapsing has to live here. */}
        {axis.bands.map((band) => (
          <foreignObject
            key={`${band.depth}-${band.id}`}
            x={AXIS_W + band.from * COL_W + 2}
            y={PAD_TOP + band.depth * BAND_H}
            width={(band.to - band.from + 1) * COL_W - 4}
            height={BAND_H - 4}
          >
            <button
              type="button"
              aria-label={`收起 ${band.label}`}
              onClick={() => onToggle(band.id)}
              className="flex h-full w-full items-center gap-1 truncate rounded px-1.5 text-left text-[9px] text-[#7d7268] transition hover:bg-[#e6ddd3]"
              style={{ backgroundColor: "rgba(139,129,119,0.10)" }}
            >
              <span className="shrink-0">▾</span>
              <span className="truncate">{band.label}</span>
            </button>
          </foreignObject>
        ))}

        {axis.columns.map((column, index) => {
          const x = colX(index);
          const ys = column.marks
            .map((mark) => rankOf.get(mark.timePointId ?? ""))
            .filter((value): value is number => value !== undefined)
            .map(rowY);
          const selected = selectedId === column.id;
          return (
            <g key={column.id}>
              {selected && (
                <rect
                  x={AXIS_W + index * COL_W}
                  y={plotTop - 4}
                  width={COL_W}
                  height={axis.rows.length * ROW_H + 8}
                  fill="#c69745"
                  opacity={0.1}
                />
              )}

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
                  stroke={markColor(currentWork, column.marks[0])}
                  strokeWidth={1}
                  opacity={0.22}
                />
              )}

              {column.marks.map((mark) => {
                const index = rankOf.get(mark.timePointId ?? "");
                if (index === undefined) return null;
                return (
                  <Mark
                    key={`${column.id}-${mark.timePointId}`}
                    x={x}
                    y={rowY(index)}
                    color={markColor(currentWork, mark)}
                    tier={mark.tier}
                  />
                );
              })}

              {column.conflicts > 0 && (
                <text
                  x={x}
                  y={plotTop - 3}
                  textAnchor="middle"
                  className="fill-[#a66060] text-[10px]"
                  aria-label={`${column.label} 有 ${column.conflicts} 处冲突标注`}
                >
                  ⚠
                </text>
              )}

              <foreignObject
                data-testid="column-label"
                x={AXIS_W + index * COL_W}
                y={plotTop + axis.rows.length * ROW_H + 4}
                width={COL_W}
                height={PAD_BOTTOM - 6}
              >
                <div className="flex h-full items-start justify-center gap-0.5 px-0.5">
                  {column.expandable && (
                    <button
                      type="button"
                      aria-label={`展开 ${column.label}`}
                      onClick={() => onToggle(column.id)}
                      className="shrink-0 text-[9px] leading-4 text-[#a79b8d] hover:text-[#5a5149]"
                    >
                      ▸
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelect(column)}
                    title={column.label}
                    className={`min-w-0 truncate text-[9px] leading-4 ${
                      selected ? "font-medium text-[#8b5716]" : "text-[#7d7268]"
                    }`}
                  >
                    {column.label}
                  </button>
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
  const [mode, setMode] = useState<ChronologyMode>("node");
  const [nodeExpanded, setNodeExpanded] = useState<Set<string>>(new Set());
  const [chapterExpanded, setChapterExpanded] = useState<Set<string>>(() =>
    defaultChapterExpansion(currentWork),
  );

  const expanded = mode === "node" ? nodeExpanded : chapterExpanded;
  const setExpanded = mode === "node" ? setNodeExpanded : setChapterExpanded;

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const select = (column: ChartColumn) => {
    if (column.kind === "node") {
      const node = nodeById(currentWork, column.id);
      if (!node) return;
      session.setLineId(node.lineId);
      session.setPlanFocus(node.parentId);
      session.setNodeId(node.id);
      return;
    }
    if (column.kind === "chapter") session.setChapterId(column.id);
    if (column.kind === "beat") {
      const [chapterId] = column.id.split(":");
      session.setChapterId(chapterId);
    }
  };

  const selectedId =
    mode === "node" ? session.nodeId : session.chapterId;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#f8f5f0]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#e2d9cf] px-6 py-3">
        <div className="flex items-center gap-2">
          <Kicker className="mr-1 text-[#a0958a]">横轴</Kicker>
          {(
            [
              ["node", "节点序"],
              ["chapter", "全书章序"],
            ] as const
          ).map(([id, label]) => (
            <button
              type="button"
              key={id}
              onClick={() => setMode(id)}
              className={`rounded-lg px-3 py-1.5 text-[11px] transition ${
                mode === id
                  ? "bg-[#172c2a] text-[#f6e7b0] shadow-sm"
                  : "bg-white text-[#756b62] ring-1 ring-[#e4ddd5] hover:ring-[#c8b9a8]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {mode === "node" && (
          <div className="flex items-center gap-2">
            <Kicker className="mr-1 text-[#a0958a]">线</Kicker>
            {currentWork.lines.map((line) => (
              <button
                type="button"
                key={line.id}
                onClick={() => session.setLineId(line.id)}
                className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[10px] transition ${
                  session.lineId === line.id
                    ? "bg-[#172c2a] text-[#f6e7b0] shadow-sm"
                    : "bg-white text-[#756b62] ring-1 ring-[#e4ddd5]"
                }`}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: line.color }}
                />
                {line.title}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-4 border-b border-[#eee6dd] px-6 py-2 text-[10px] text-[#8b8177]">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-[#7d7268]" />
          显式标注
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-[#7d7268] opacity-55" />
          从计划继承
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full border border-dashed border-[#7d7268]" />
          沿叙述顺序顺下来，这一段没人标过
        </span>
      </div>

      <Chart
        currentWork={currentWork}
        mode={mode}
        lineId={session.lineId}
        expanded={expanded}
        onToggle={toggle}
        onSelect={select}
        selectedId={selectedId}
      />

      <div className="shrink-0 border-t border-[#eee6dd] px-6 py-2 text-[10px] text-[#a0958a]">
        纵轴是故事时间，横轴是叙述顺序。顺叙向右下走；某一列往上跳，就是插叙或倒叙。
        {mode === "chapter" && " 一列有多个点，说明这一段内部时间不一致——展开看是哪一节拍。"}
      </div>
    </div>
  );
}
