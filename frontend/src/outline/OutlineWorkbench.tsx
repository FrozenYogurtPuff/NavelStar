import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ulid } from "../ids";
import { chapterLabel, derivedTextRefs, derivedTimeRange, nodeNumber, timeTitle } from "../model";
import { useSession } from "../session";
import type { NarrativeSpan, PlanNode, StoryLine, TextRef, Work } from "../types";
import { Caret, Glyph, Kicker } from "../ui";
import { ConfirmDeleteDialog } from "../variants/ConfirmDeleteDialog";
import { NewStoryLineField } from "../variants/Onboarding";
import { DERIVED, REFS_TAG, TIME_TAG } from "./look";
import { OutlineDetails } from "./OutlineDetails";
import { commit, endTyping, redo, startHistory, undo, type FocusTarget, type OutlineHistory } from "./outlineHistory";
import * as model from "./outlineModel";
import { useDraftSlot } from "./prototype";

/**
 * 故事计划页「故事线」那一格的大纲（作者 10-06：「变成纵向的……多层次缩进列表式样」，参考 Workflowy 的布局）。
 *
 * 作者定的四条：左栏胶囊「全部」显示所有线（每条线一个可折叠的顶层分组）、选一条只显示这一条；摘要在大纲里（Shift+回车）和详情栏
 * 里都能改；取消原来中间那排横向的「当前层」卡片；**先做原型**——这一版的改动只在页面内存里（`useDraftSlot`），不写盘。
 *
 * 层级靠字重、颜色、缩进和竖向引导线说话，不是每项一张卡片。左边圆点按住拖（`startDrag`）：竖向定插在哪两行之间、横向定挂到哪一层，
 * 拖动时一条插入线说清会变成什么；旁边三角折叠 / 展开。
 *
 * 第二版（作者 10-06 试过之后的四条）：能拖；「展开到第 N 层」换成收起全部 / 收起一层 / 展开一层 / 展开全部；「＋ 节点」旁边一颗红色
 * 「删除」（非空节点先问）；详情栏照大纲的设计语言重做（`OutlineDetails`），那一框叫「摘要」。
 *
 * 键盘照写字的手感（`onTitleKey` / `onSummaryKey`）：回车新建同级、Tab 缩进、Shift+Tab 提级、Shift+回车写摘要、Esc 退出编辑、
 * 退格删空节点、Alt/Option+↑↓ 挪、⌘Z 撤回。**中文输入法选字时按的回车 / Tab 一律不算**（`composing`）。
 */

/** 详情栏写东西走的那几个口子。原型里接到内存里这一份；正式版接会话那一层（`session.updateNode` 等，签名一样）。 */
export type DetailsEdit = {
  updateNode: (nodeId: string, patch: Partial<Pick<PlanNode, "title" | "body" | "timePointId">>) => void;
  addTextRef: (nodeId: string, span: NarrativeSpan) => void;
  updateTextRef: (nodeId: string, refId: string, patch: Partial<Pick<TextRef, "from" | "to" | "timePointId">>) => void;
  removeTextRef: (nodeId: string, refId: string) => void;
};

/** 左栏和右边那一块交给外面摆（故事计划页那一层管换位置、挤窄那一套，`VariantA` 的 `PlanWorkbench`）。 */
export type OutlineFrame = (parts: { rail: ReactNode; pane: ReactNode }) => ReactNode;

const defaultFrame: OutlineFrame = ({ rail, pane }) => (
  <div className="grid h-full min-h-0 grid-cols-[232px_minmax(0,1fr)] overflow-hidden">
    <aside aria-label="故事线" className="min-h-0 overflow-y-auto border-r border-[#ded5cb] bg-[#f4f0ea] px-4 pt-5">
      {rail}
    </aside>
    <div className="flex min-h-0 min-w-0 flex-col">{pane}</div>
  </div>
);

/** 会话那边新建线的缺省色（`session.tsx` 的 `firstStoryLineColor`）。 */
const NEW_LINE_COLOR = "#5b8def";

/** 每一层往里缩多少：三角那一格 16 + 圆点那一格 18 = 34，再减一点让引导线正好落在上一层圆点的正下方。 */
const INDENT = 26;

/** 层越深字越轻：字号、字重、颜色一起往下走，第 4 层以后不再变。 */
const TITLE_TONE = [
  "text-[16px] font-semibold text-[#2f2925]",
  "text-[15px] font-medium text-[#463e37]",
  "text-[14.5px] font-normal text-[#5b524a]",
  "text-[14px] font-normal text-[#6d635a]",
];
const NUMBER_TONE = ["font-semibold text-[#a3907c]", "text-[#b0a091]", "text-[#bbad9f]", "text-[#c4b8ab]"];
const BULLET_SIZE = [8, 7, 6, 6];
const toneAt = <T,>(list: readonly T[], depth: number): T => list[Math.min(depth, list.length - 1)];

/**
 * 输入法正在选字：这一下回车 / Tab 是给输入法的，不是给大纲的。`isComposing` 是标准说法；Safari 选字确认那一下 `compositionend`
 * 先到、`keydown` 后到，那时 `isComposing` 已经是 false，只剩 `keyCode` 229 说得出来。两条都认。
 */
export function composing(event: KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

const isMod = (event: KeyboardEvent) => event.metaKey || event.ctrlKey;

/** 一行文字在不在第一行 / 最后一行：标题一般就一行，折了行时 ↑↓ 先在框里走，走到头再跳行。 */
function caretOnEdgeLine(field: HTMLTextAreaElement, edge: "first" | "last"): boolean {
  const lineHeight = Number.parseFloat(getComputedStyle(field).lineHeight) || 24;
  if (field.scrollHeight <= lineHeight * 1.5) return true;
  return edge === "first" ? field.selectionStart === 0 : field.selectionEnd === field.value.length;
}

type Show = { summary: boolean; time: boolean; refs: boolean };

type RowContext = {
  work: Work;
  lineColor: (lineId: string) => string;
  show: Show;
  searching: boolean;
  selectedId: string | null;
  editingSummaryId: string | null;
  register: (id: string, field: FocusTarget["field"], element: HTMLTextAreaElement | null) => void;
  select: (id: string) => void;
  toggle: (id: string) => void;
  onTitleChange: (id: string, value: string) => void;
  onSummaryChange: (id: string, value: string) => void;
  onTitleKey: (row: model.OutlineRow, event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onSummaryKey: (row: model.OutlineRow, event: KeyboardEvent<HTMLTextAreaElement>) => void;
  openSummary: (id: string) => void;
  closeSummary: (id: string) => void;
  endTyping: () => void;
  /** 正在被拖的那一个（拖过了起步那几像素才算）。它连同子树压淡。 */
  dragId: string | null;
  startDrag: (row: model.OutlineRow, event: ReactPointerEvent<HTMLElement>) => void;
};

const RowCtx = createContext<RowContext | null>(null);

function useRowCtx(): RowContext {
  const ctx = useContext(RowCtx);
  if (ctx === null) throw new Error("OutlineRowView 只在 OutlineWorkbench 里用");
  return ctx;
}

/** 右边那两枚小签的文字：对应时间（时间点）、对应正文（章名）。拆解来的（自己没填、取自子节点）压淡。 */
function timeTag(work: Work, node: PlanNode): { text: string; derived: boolean } | null {
  const range = derivedTimeRange(work, node.id);
  if (range === null) return null;
  const text = range.from === range.to ? timeTitle(work, range.from) : `${timeTitle(work, range.from)} – ${timeTitle(work, range.to)}`;
  return { text, derived: range.derived };
}

function refsTag(work: Work, node: PlanNode): { text: string; full: string; derived: boolean } | null {
  const refs = derivedTextRefs(work, node.id);
  if (refs.spans.length === 0) return null;
  const chapterOf = (span: NarrativeSpan) =>
    span.from.chapterId === span.to.chapterId
      ? chapterLabel(work, span.from.chapterId)
      : `${chapterLabel(work, span.from.chapterId)} – ${chapterLabel(work, span.to.chapterId)}`;
  const names = refs.spans.map(chapterOf);
  const text = names.length > 1 ? `${names[0]} 等 ${names.length} 处` : names[0];
  return { text, full: names.join("、"), derived: refs.derived };
}

function OutlineRowView({ row }: { row: model.OutlineRow }) {
  const ctx = useRowCtx();
  const { node, depth, number, hasChildren, collapsed, matched, children } = row;
  const selected = ctx.selectedId === node.id;
  const editingSummary = ctx.editingSummaryId === node.id;
  const color = ctx.lineColor(node.lineId);
  const bullet = toneAt(BULLET_SIZE, depth);
  const time = ctx.show.time ? timeTag(ctx.work, node) : null;
  const refs = ctx.show.refs ? refsTag(ctx.work, node) : null;
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={selected}
      aria-expanded={hasChildren ? !collapsed : undefined}
      data-node-id={node.id}
      className={ctx.dragId === node.id ? "opacity-35" : undefined}
    >
      <div
        data-outline-row={node.id}
        onMouseDown={(event) => {
          // 点在行上（不是点进字里）：选中这个节点，详情栏跟过来；不进编辑。
          if (event.target instanceof HTMLTextAreaElement) return;
          ctx.select(node.id);
        }}
        className={`group/row relative flex items-start rounded-lg pr-2 transition-colors ${
          selected ? "bg-[#fbf0d9] shadow-[inset_0_0_0_1px_rgba(214,170,94,0.35)]" : ctx.dragId === null ? "hover:bg-[#f1ebe3]" : ""
        } ${matched ? "" : "opacity-45"}`}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={hasChildren ? `${collapsed ? "展开" : "收起"}「${node.title || "未命名节点"}」` : undefined}
          aria-hidden={hasChildren ? undefined : true}
          disabled={!hasChildren || ctx.searching}
          onClick={() => ctx.toggle(node.id)}
          className="grid h-7 w-4 shrink-0 place-items-center text-[#c3b6a8] transition hover:text-[#7f7266] disabled:cursor-default"
        >
          {hasChildren && <Caret open={!collapsed} className="!text-[10px]" />}
        </button>
        <span
          aria-hidden="true"
          data-drag-handle={node.id}
          title="按住拖：上下换位置，左右改层级"
          onPointerDown={(event) => ctx.startDrag(row, event)}
          className="grid h-7 w-[18px] shrink-0 cursor-grab touch-none place-items-center active:cursor-grabbing"
        >
          <span
            className="grid place-items-center rounded-full transition"
            style={
              collapsed
                ? { width: bullet + 9, height: bullet + 9, backgroundColor: `${color}2e` }
                : { width: bullet + 9, height: bullet + 9 }
            }
          >
            <span
              className="block rounded-full"
              style={{ width: bullet, height: bullet, backgroundColor: color, opacity: depth === 0 ? 1 : depth === 1 ? 0.8 : 0.62 }}
            />
          </span>
        </span>
        <div className="ml-1.5 min-w-0 flex-1 py-0.5">
          <div className="flex min-w-0 items-start gap-2">
            <span className={`shrink-0 pt-px text-[12px] leading-6 tabular-nums ${toneAt(NUMBER_TONE, depth)}`}>{number}</span>
            <textarea
              ref={(element) => ctx.register(node.id, "title", element)}
              aria-label={`${number} 标题`}
              rows={1}
              value={node.title}
              placeholder="新节点"
              spellCheck={false}
              onFocus={() => ctx.select(node.id)}
              onBlur={ctx.endTyping}
              onChange={(event) => ctx.onTitleChange(node.id, event.target.value)}
              onKeyDown={(event) => ctx.onTitleKey(row, event)}
              className={`min-w-0 flex-1 resize-none overflow-hidden bg-transparent leading-6 outline-none [field-sizing:content] placeholder:font-normal placeholder:text-[#c7bbae] ${toneAt(TITLE_TONE, depth)}`}
            />
            {(time !== null || refs !== null) && (
              <span className="flex max-w-[46%] shrink-0 items-center gap-1.5 pt-[3px]">
                {time !== null && (
                  <span
                    title={time.derived ? `对应时间（取自子节点）：${time.text}` : `对应时间：${time.text}`}
                    className={`${TIME_TAG} text-[11.5px] leading-[18px] ${time.derived ? DERIVED : ""}`}
                  >
                    <Glyph name="clock" className="text-[10px]" />
                    <span className="truncate">{time.text}</span>
                  </span>
                )}
                {refs !== null && (
                  <span
                    title={refs.derived ? `对应正文（取自子节点）：${refs.full}` : `对应正文：${refs.full}`}
                    className={`${REFS_TAG} text-[11.5px] leading-[18px] ${refs.derived ? DERIVED : ""}`}
                  >
                    <Glyph name="file" className="text-[10px]" />
                    <span className="truncate">{refs.text}</span>
                  </span>
                )}
              </span>
            )}
          </div>
          {editingSummary ? (
            <textarea
              ref={(element) => ctx.register(node.id, "body", element)}
              aria-label={`${number} 摘要`}
              value={node.body}
              placeholder="写几句摘要……（Shift+回车回到标题，Esc 退出）"
              onChange={(event) => ctx.onSummaryChange(node.id, event.target.value)}
              onKeyDown={(event) => ctx.onSummaryKey(row, event)}
              onBlur={() => {
                ctx.endTyping();
                ctx.closeSummary(node.id);
              }}
              className="mb-1 mt-0.5 block min-h-[42px] w-full resize-none rounded-md border border-[#e6d6bb] bg-[#fffdf9] px-2 py-1 text-[13px] leading-5 text-[#6a5f55] outline-none [field-sizing:content] placeholder:text-[#c2b5a7] focus:border-[#d2ad6b]"
            />
          ) : ctx.show.summary && node.body.trim() !== "" ? (
            <p
              onClick={() => ctx.openSummary(node.id)}
              title="点一下改摘要（Shift+回车）"
              className="mb-0.5 line-clamp-1 cursor-text text-[13px] leading-5 text-[#9b8f84]"
            >
              {node.body}
            </p>
          ) : selected && ctx.show.summary ? (
            <button
              type="button"
              tabIndex={-1}
              onClick={() => ctx.openSummary(node.id)}
              className="mb-0.5 text-[12px] leading-5 text-[#c0b3a5] transition hover:text-[#8f8276]"
            >
              ＋ 摘要（Shift+回车）
            </button>
          ) : null}
        </div>
      </div>
      {children.length > 0 && (
        <div role="group" className="relative" style={{ paddingLeft: INDENT }}>
          {/* 竖向引导线：落在上一层圆点的正下方，把这一组子节点连到它们的父节点上。 */}
          <span aria-hidden="true" className="pointer-events-none absolute bottom-1.5 top-0 w-px bg-[#e2d8cc]" style={{ left: 24.5 }} />
          {children.map((child) => (
            <OutlineRowView key={child.node.id} row={child} />
          ))}
        </div>
      )}
    </div>
  );
}

/** 工具栏上那几颗自己画的图标：缩进、提级（字符里的 ⇥ ⇤ 在不同字体里粗细差得远）。 */
function IndentIcon({ outward = false }: { outward?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-[15px] w-[15px]">
      <path d="M7 3.5h6.5M7 8h6.5M7 12.5h6.5" />
      {outward ? <path d="M4.6 5.6 2.2 8l2.4 2.4" /> : <path d="M2.2 5.6 4.6 8l-2.4 2.4" />}
    </svg>
  );
}

function ArrowIcon({ up }: { up: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-[15px] w-[15px]">
      {up ? <path d="M8 13V3.4M4.4 7 8 3.4 11.6 7" /> : <path d="M8 3v9.6M4.4 9 8 12.6 11.6 9" />}
    </svg>
  );
}

const TOOL_CLASS =
  "inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-[#5f554c] transition hover:bg-white hover:text-[#2f2925] hover:shadow-[0_1px_3px_rgba(73,58,43,0.12)] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:shadow-none";

/** 按下工具栏按钮时不让焦点离开正在写的那个标题：按完光标还在原处，接着打字。 */
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

/** 四颗展开收起：哪一颗此刻按下去有东西可做（没得做就灰掉）。 */
type FoldControls = {
  foldAll: (() => void) | null;
  foldOne: (() => void) | null;
  unfoldOne: (() => void) | null;
  unfoldAll: (() => void) | null;
};

function FoldIcon({ kind }: { kind: "foldAll" | "foldOne" | "unfoldOne" | "unfoldAll" }) {
  // 收：箭头往里（朝一道横线）；展：箭头往外。一道 / 两道箭头 = 一层 / 全部。
  const paths = {
    foldAll: "M4.5 2.5 8 5.5l3.5-3M4.5 13.5 8 10.5l3.5 3M3 8h10",
    foldOne: "M4.5 4 8 7l3.5-3M3 10.5h10",
    unfoldOne: "M4.5 7 8 4l3.5 3M3 10.5h10",
    unfoldAll: "M4.5 5.5 8 2.5l3.5 3M4.5 10.5 8 13.5l3.5-3M3 8h10",
  } as const;
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-[13px] w-[13px]">
      <path d={paths[kind]} />
    </svg>
  );
}

function Toolbar({
  canEdit,
  canUndo,
  canRedo,
  fold,
  show,
  query,
  hits,
  onAdd,
  onDelete,
  onIndent,
  onOutdent,
  onMove,
  onUndo,
  onRedo,
  onShow,
  onQuery,
}: {
  canEdit: boolean;
  canUndo: boolean;
  canRedo: boolean;
  fold: FoldControls;
  show: Show;
  query: string;
  hits: number;
  onAdd: () => void;
  onDelete: () => void;
  onIndent: () => void;
  onOutdent: () => void;
  onMove: (direction: -1 | 1) => void;
  onUndo: () => void;
  onRedo: () => void;
  onShow: (key: keyof Show) => void;
  onQuery: (query: string) => void;
}) {
  const shows: { key: keyof Show; label: string }[] = [
    { key: "summary", label: "摘要" },
    { key: "time", label: "时间点" },
    { key: "refs", label: "对应正文" },
  ];
  return (
    <div className="shrink-0 px-4 pt-3 pb-1 @min-[480px]/outline:px-6">
      {/*
        两层，是排出来的不是挤出来的：上面那一条白胶囊是「动这棵树」（新建、缩进、提级、挪、撤回）加搜索，下面那一行浅字是「怎么看」
        （展开收起、显示哪几样）。这一栏窄（右边还有详情和协作），一行摆不下全部，硬塞会折成三截。窄过 600 只留图标，悬停看名字和键。
      */}
      <div
        role="toolbar"
        aria-label="大纲编辑"
        className="flex items-center gap-1.5 rounded-2xl bg-[#fffdf9] p-1.5 shadow-[0_6px_22px_rgba(73,58,43,0.07)] ring-1 ring-[#e8e0d6]"
      >
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={onAdd}
          title="在选中的节点下面新建一个同级节点（回车）"
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-xl bg-[#172c2a] pl-2.5 pr-3 text-[13px] font-medium text-[#f6e7b0] shadow-[0_3px_10px_rgba(23,44,42,0.22)] transition hover:bg-[#22403c]"
        >
          <span className="text-[16px] leading-none">＋</span>节点
        </button>
        {/* 红色「删除」（作者 10-06）：删选中的那一个连同子树；非空的先问（`requestDelete`）。 */}
        <button
          type="button"
          disabled={!canEdit}
          onMouseDown={keepFocus}
          onClick={onDelete}
          title="删除选中的节点（连同它下面的）"
          className="inline-flex h-8 shrink-0 items-center rounded-xl bg-[#fbe9e5] px-3 text-[13px] font-medium text-[#b23f34] ring-1 ring-[#efc4bb] transition hover:bg-[#f7d9d2] hover:text-[#962f26] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-[#fbe9e5]"
        >
          删除
        </button>
        <div className="flex shrink-0 items-center gap-0.5 rounded-xl bg-[#f3eee7] p-0.5">
          <button type="button" aria-label="缩进" disabled={!canEdit} onMouseDown={keepFocus} onClick={onIndent} title="缩进：变成上一个同级节点的子节点（Tab）" className={TOOL_CLASS}>
            <IndentIcon /><span className="hidden @min-[600px]/outline:inline">缩进</span>
          </button>
          <button type="button" aria-label="提级" disabled={!canEdit} onMouseDown={keepFocus} onClick={onOutdent} title="提级：排到原父节点后面（Shift+Tab）" className={TOOL_CLASS}>
            <IndentIcon outward /><span className="hidden @min-[600px]/outline:inline">提级</span>
          </button>
          <button type="button" aria-label="上移" disabled={!canEdit} onMouseDown={keepFocus} onClick={() => onMove(-1)} title="上移（Alt/Option+↑）" className={TOOL_CLASS}>
            <ArrowIcon up /><span className="hidden @min-[600px]/outline:inline">上移</span>
          </button>
          <button type="button" aria-label="下移" disabled={!canEdit} onMouseDown={keepFocus} onClick={() => onMove(1)} title="下移（Alt/Option+↓）" className={TOOL_CLASS}>
            <ArrowIcon up={false} /><span className="hidden @min-[600px]/outline:inline">下移</span>
          </button>
        </div>
        <div className="flex shrink-0 items-center">
          <button type="button" aria-label="撤回" title="撤回（⌘Z）" disabled={!canUndo} onMouseDown={keepFocus} onClick={onUndo} className={`${TOOL_CLASS} w-7 justify-center px-0 text-[15px]`}>
            <Glyph name="undo" />
          </button>
          <button type="button" aria-label="重做" title="重做（⇧⌘Z）" disabled={!canRedo} onMouseDown={keepFocus} onClick={onRedo} className={`${TOOL_CLASS} w-7 justify-center px-0 text-[15px]`}>
            <Glyph name="redo" />
          </button>
        </div>
        <label className="ml-auto flex h-8 min-w-0 max-w-[260px] flex-1 items-center gap-1.5 rounded-xl bg-[#f6f2ec] px-2.5 ring-1 ring-transparent transition focus-within:bg-white focus-within:ring-[#d2ad6b]">
          <Glyph name="search" className="shrink-0 text-[14px] text-[#a0958a]" />
          <input
            type="search"
            aria-label="搜索标题和摘要"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onQuery("");
            }}
            placeholder="搜标题和摘要"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-[#4f4842] outline-none placeholder:text-[#b3a89c] [&::-webkit-search-cancel-button]:hidden"
          />
          {query.trim() !== "" && (
            <>
              <span className="shrink-0 text-[11.5px] tabular-nums text-[#a0958a]">{hits} 个</span>
              <button type="button" aria-label="清掉搜索" onClick={() => onQuery("")} className="shrink-0 text-[14px] leading-none text-[#a99e93] hover:text-[#5f554c]">
                ×
              </button>
            </>
          )}
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 pt-2 text-[12px] text-[#a0958a]">
        <div role="group" aria-label="展开收起" className="flex items-center rounded-full bg-[#efe9e1] p-0.5">
          {(
            [
              ["foldAll", "收起全部"],
              ["foldOne", "收起一层"],
              ["unfoldOne", "展开一层"],
              ["unfoldAll", "展开全部"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              disabled={fold[key] === null}
              onMouseDown={keepFocus}
              onClick={() => fold[key]?.()}
              className="inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[12px] text-[#7a6f65] transition hover:bg-[#fffdf9] hover:text-[#2f2925] hover:shadow-[0_1px_3px_rgba(73,58,43,0.18)] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:shadow-none"
            >
              <FoldIcon kind={key} />
              {label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="显示" className="flex items-center gap-1">
          <span className="mr-0.5">显示</span>
          {shows.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={show[item.key]}
              onMouseDown={keepFocus}
              onClick={() => onShow(item.key)}
              className={`inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[12px] transition ${
                show[item.key] ? "bg-[#f6ead2] text-[#7a5520]" : "text-[#a0958a] hover:text-[#6f6459]"
              }`}
            >
              <span aria-hidden="true" className={`grid h-3 w-3 place-items-center rounded-[4px] text-[9px] leading-none ${show[item.key] ? "bg-[#b87819] text-white" : "ring-1 ring-[#c8bcaf]"}`}>
                {show[item.key] ? "✓" : ""}
              </span>
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 拖动起步前要挪过几个像素：少于这个算点一下（选中），不算拖。 */
const DRAG_THRESHOLD = 4;
/** 贴着大纲上 / 下沿多宽开始自动滚，最快每帧滚几个像素。 */
const EDGE_ZONE = 56;
const EDGE_SPEED = 16;

/** 一次拖动的现场：指针在哪、从哪按下去的、过没过起步那几像素。放在 ref 里，指针每动一下不必重渲。 */
type DragLive = {
  id: string;
  startX: number;
  startY: number;
  /** 按下去那一刻指针离这一行左缘多远：横向看的是「这一行的左缘被拖到了哪」，不是指针本身。 */
  grabOffsetX: number;
  started: boolean;
  x: number;
  y: number;
};

/** 屏幕上要画的那一份：落点、插入线在大纲里的位置（相对滚动内容）、那一句话。 */
type DragView = {
  id: string;
  x: number;
  y: number;
  plan: model.DropPlan | null;
  line: { top: number; left: number; width: number; label: string } | null;
};

export function OutlineWorkbench({ frame = defaultFrame }: { frame?: OutlineFrame }) {
  const session = useSession();
  const slot = useDraftSlot();
  const seed = useMemo<model.OutlineDraft>(
    () => ({ lines: session.planWork.lines, nodes: session.planWork.nodes }),
    [session.planWork.lines, session.planWork.nodes],
  );
  /*
    最新的那一份历史。一次按键里可能连着改两回（打字之后马上回车、详情栏选完时间点又回调），读渲染那一拍的 `slot.history` 会读到旧的
    ——第二回把第一回盖掉。每次改完先写进这里，再交给 React。
  */
  const latest = useRef<OutlineHistory | null>(slot.history);
  latest.current = slot.history;
  const seedRef = useRef(seed);
  seedRef.current = seed;
  const present = slot.history?.present ?? seed;
  const work = useMemo<Work>(() => ({ ...session.planWork, lines: present.lines, nodes: present.nodes }), [session.planWork, present]);
  const lines = model.linesInOrder(present);

  const [lineFilter, setLineFilter] = useState<string | null>(null);
  const [fold, setFold] = useState<model.FoldState>(() => ({ nodes: new Set(), lines: new Set() }));
  const collapsed = fold.nodes;
  const collapsedLines = fold.lines;
  const [show, setShow] = useState<Show>({ summary: true, time: true, refs: true });
  const [query, setQuery] = useState("");
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingSummaryId, setEditingSummaryId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ target: FocusTarget; nonce: number } | null>(null);
  const [hint, setHint] = useState<{ text: string; nonce: number } | null>(null);
  /** 等作者点头的那一次删除（非空节点）。 */
  const [confirming, setConfirming] = useState<{ node: PlanNode; descendants: number } | null>(null);
  const [drag, setDrag] = useState<DragView | null>(null);
  const dragLive = useRef<DragLive | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  const fields = useRef(new Map<string, Partial<Record<FocusTarget["field"], HTMLTextAreaElement>>>());
  const register = (id: string, field: FocusTarget["field"], element: HTMLTextAreaElement | null) => {
    const entry = fields.current.get(id) ?? {};
    if (element === null) {
      if (entry[field] !== undefined && !entry[field]!.isConnected) delete entry[field];
    } else {
      entry[field] = element;
    }
    fields.current.set(id, entry);
  };

  const requestFocus = (target: FocusTarget) => {
    if (target.field === "body") setEditingSummaryId(target.id);
    setFocusRequest({ target, nonce: Date.now() + Math.random() });
  };
  useLayoutEffect(() => {
    if (focusRequest === null) return;
    const element = fields.current.get(focusRequest.target.id)?.[focusRequest.target.field];
    if (element === undefined || !element.isConnected) return;
    element.focus();
    const { caret } = focusRequest.target;
    const at = caret === "end" ? element.value.length : Math.min(caret, element.value.length);
    element.setSelectionRange(at, at);
  }, [focusRequest]);

  const say = (text: string) => setHint({ text, nonce: Date.now() });
  useEffect(() => {
    if (hint === null) return;
    const timer = window.setTimeout(() => setHint(null), 3600);
    return () => window.clearTimeout(timer);
  }, [hint]);

  /** 做一步：成了就记进撤回、把光标放到 `after`；被拒就说一句为什么，树不动。 */
  const run = (
    step: (draft: model.OutlineDraft) => model.OutlineStep | model.OutlineDraft,
    options: { focus: FocusTarget | null; coalesce?: string; after?: FocusTarget },
  ): boolean => {
    const base = latest.current ?? startHistory(seedRef.current);
    const result = step(base.present);
    if ("refused" in result) {
      say(model.refusalText(result.refused));
      return false;
    }
    const draft = "draft" in result ? result.draft : result;
    const next = commit(base, draft, { focus: options.focus, coalesce: options.coalesce ?? null });
    latest.current = next;
    slot.setHistory(next);
    if (options.after !== undefined) requestFocus(options.after);
    return true;
  };

  const travel = (direction: "undo" | "redo") => {
    const base = latest.current;
    const result = base === null ? null : direction === "undo" ? undo(base) : redo(base);
    if (result === null) {
      say(direction === "undo" ? "没有可以撤回的了。" : "没有可以重做的了。");
      return;
    }
    latest.current = result.history;
    slot.setHistory(result.history);
    if (result.focus !== null) requestFocus(result.focus);
  };

  /*
    Esc 退出编辑之后焦点不在任何框里（落在 body 上），⌘Z 照样撤大纲——作者按完 Esc 想撤一步，不该先点回某个标题。焦点在别的
    输入框里（搜索框、底栏协作框）时不管，那些框有自己的撤回。
  */
  const travelRef = useRef(travel);
  travelRef.current = travel;
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const active = document.activeElement;
      if (active !== null && active !== document.body) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        travelRef.current(event.shiftKey ? "redo" : "undo");
      } else if (key === "y") {
        event.preventDefault();
        travelRef.current("redo");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const searching = query.trim() !== "";
  const shownLines = lineFilter === null ? lines : lines.filter((line) => line.id === lineFilter);
  const treeOf = (lineId: string) => model.outlineRows(present, lineId, { collapsed, query, keep: pinned });
  const trees = new Map(shownLines.map((line) => [line.id, treeOf(line.id)]));
  /** 屏幕上从上到下的顺序：↑↓ 走行、退格删完光标落到上一个，都按这个走。收起的线不算。 */
  const flat = shownLines.flatMap((line) =>
    lineFilter === null && collapsedLines.has(line.id) && !searching ? [] : model.flattenRows(trees.get(line.id) ?? []),
  );
  const hits = searching
    ? present.nodes.filter((node) => shownLines.some((line) => line.id === node.lineId) && model.matchesQuery(node, query)).length
    : 0;
  const grouped = lineFilter === null;
  const shownLineIds = shownLines.map((line) => line.id);
  const foldOne = model.foldOneLevel(present, shownLineIds, grouped, fold);
  const unfoldOne = model.unfoldOneLevel(present, shownLineIds, grouped, fold);
  const foldControls: FoldControls = {
    foldAll: foldOne === null ? null : () => setFold(model.foldAll(present, shownLineIds, grouped, fold)),
    foldOne: foldOne === null ? null : () => setFold(foldOne),
    unfoldOne: unfoldOne === null ? null : () => setFold(unfoldOne),
    unfoldAll: unfoldOne === null ? null : () => setFold(model.unfoldAll(present, shownLineIds, grouped, fold)),
  };
  const selectedNode = selectedId === null ? undefined : model.findNode(present, selectedId);

  const pin = (id: string) => {
    if (searching) setPinned((current) => new Set(current).add(id));
  };
  const expand = (id: string) =>
    setFold((current) => {
      if (!current.nodes.has(id)) return current;
      const nodes = new Set(current.nodes);
      nodes.delete(id);
      return { ...current, nodes };
    });
  const expandLine = (lineId: string) =>
    setFold((current) => {
      if (!current.lines.has(lineId)) return current;
      const lines = new Set(current.lines);
      lines.delete(lineId);
      return { ...current, lines };
    });

  const insertAfter = (id: string, focus: FocusTarget | null) => {
    const fresh = ulid();
    pin(fresh);
    run((draft) => model.insertSiblingAfter(draft, id, fresh), { focus, after: { id: fresh, field: "title", caret: 0 } });
  };
  const appendTo = (lineId: string) => {
    const fresh = ulid();
    pin(fresh);
    expandLine(lineId);
    run((draft) => model.appendRoot(draft, lineId, fresh), { focus: null, after: { id: fresh, field: "title", caret: 0 } });
  };
  const indentNode = (id: string, here: FocusTarget) => {
    const node = model.findNode(latest.current?.present ?? seedRef.current, id);
    if (node !== undefined) {
      const group = model.siblingGroup(latest.current?.present ?? seedRef.current, node.lineId, node.parentId);
      const above = group[group.findIndex((one) => one.id === id) - 1];
      if (above !== undefined) expand(above.id);
    }
    run((draft) => model.indent(draft, id), { focus: here, after: here });
  };
  const outdentNode = (id: string, here: FocusTarget) => run((draft) => model.outdent(draft, id), { focus: here, after: here });
  const moveNode = (id: string, direction: -1 | 1, here: FocusTarget) =>
    run((draft) => model.moveWithinSiblings(draft, id, direction), { focus: here, after: here });

  const neighbour = (id: string, direction: -1 | 1): model.OutlineRow | undefined => {
    const at = flat.findIndex((row) => row.node.id === id);
    return at < 0 ? undefined : flat[at + direction];
  };

  const onTitleKey = (row: model.OutlineRow, event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing(event)) return;
    const field = event.currentTarget;
    const id = row.node.id;
    const here: FocusTarget = { id, field: "title", caret: field.selectionStart ?? 0 };
    if (isMod(event) && !event.altKey && (event.key === "z" || event.key === "Z")) {
      event.preventDefault();
      travel(event.shiftKey ? "redo" : "undo");
      return;
    }
    if (isMod(event) && !event.altKey && (event.key === "y" || event.key === "Y")) {
      event.preventDefault();
      travel("redo");
      return;
    }
    if (event.key === "Enter" && !isMod(event) && !event.altKey) {
      event.preventDefault();
      if (event.shiftKey) {
        requestFocus({ id, field: "body", caret: "end" });
        return;
      }
      insertAfter(id, here);
      return;
    }
    if (event.key === "Tab" && !isMod(event) && !event.altKey) {
      event.preventDefault();
      if (event.shiftKey) outdentNode(id, here);
      else indentNode(id, here);
      return;
    }
    if (event.key === "Backspace" && !isMod(event) && field.value === "" && field.selectionStart === 0 && field.selectionEnd === 0) {
      event.preventDefault();
      const before = neighbour(id, -1);
      const after = neighbour(id, 1);
      const landing = before ?? after;
      run((draft) => model.removeByBackspace(draft, id), {
        focus: here,
        after: landing === undefined ? undefined : { id: landing.node.id, field: "title", caret: before !== undefined ? "end" : 0 },
      });
      return;
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && event.altKey && !isMod(event)) {
      event.preventDefault();
      moveNode(id, event.key === "ArrowUp" ? -1 : 1, here);
      return;
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !event.shiftKey && !isMod(event) && !event.altKey) {
      const up = event.key === "ArrowUp";
      if (!caretOnEdgeLine(field, up ? "first" : "last")) return;
      const target = neighbour(id, up ? -1 : 1);
      if (target === undefined) return;
      event.preventDefault();
      requestFocus({ id: target.node.id, field: "title", caret: here.caret });
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      field.blur();
    }
  };

  const onSummaryKey = (row: model.OutlineRow, event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing(event)) return;
    const field = event.currentTarget;
    const id = row.node.id;
    const here: FocusTarget = { id, field: "body", caret: field.selectionStart ?? 0 };
    if (isMod(event) && !event.altKey && (event.key === "z" || event.key === "Z")) {
      event.preventDefault();
      travel(event.shiftKey ? "redo" : "undo");
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setEditingSummaryId(null);
      field.blur();
      return;
    }
    if (event.key === "Enter" && event.shiftKey && !isMod(event) && !event.altKey) {
      event.preventDefault();
      setEditingSummaryId(null);
      requestFocus({ id, field: "title", caret: "end" });
      return;
    }
    if (event.key === "Tab" && !isMod(event) && !event.altKey) {
      event.preventDefault();
      if (event.shiftKey) outdentNode(id, here);
      else indentNode(id, here);
      return;
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && event.altKey && !isMod(event)) {
      event.preventDefault();
      moveNode(id, event.key === "ArrowUp" ? -1 : 1, here);
    }
  };

  const rowCtx: RowContext = {
    work,
    lineColor: (lineId) => present.lines.find((line) => line.id === lineId)?.color ?? "#9a8f84",
    show,
    searching,
    selectedId,
    editingSummaryId,
    register,
    select: (id) => setSelectedId(id),
    toggle: (id) =>
      setFold((current) => {
        const nodes = new Set(current.nodes);
        if (nodes.has(id)) nodes.delete(id);
        else nodes.add(id);
        return { ...current, nodes };
      }),
    onTitleChange: (id, value) =>
      run((draft) => model.patchNode(draft, id, { title: value }), { focus: { id, field: "title", caret: "end" }, coalesce: `title:${id}` }),
    onSummaryChange: (id, value) =>
      run((draft) => model.patchNode(draft, id, { body: value }), { focus: { id, field: "body", caret: "end" }, coalesce: `body:${id}` }),
    onTitleKey,
    onSummaryKey,
    openSummary: (id) => {
      setSelectedId(id);
      requestFocus({ id, field: "body", caret: "end" });
    },
    endTyping: () => {
      if (latest.current === null || latest.current.coalesce === null) return;
      const next = endTyping(latest.current);
      latest.current = next;
      slot.setHistory(next);
    },
    dragId: drag?.id ?? null,
    startDrag: (row, event) => startDrag(row, event),
    closeSummary: (id) => {
      // 结构变了这一行会重挂，旧的那个框失焦——那不是作者要退出；新挂上的那个框接着拿焦点，就别收。
      window.setTimeout(() => {
        const current = fields.current.get(id)?.body;
        if (current !== undefined && current.isConnected && document.activeElement === current) return;
        setEditingSummaryId((editing) => (editing === id ? null : editing));
      }, 0);
    },
  };

  const edit: DetailsEdit = {
    updateNode: (nodeId, patch) =>
      run((draft) => model.patchNode(draft, nodeId, patch), {
        focus: null,
        // 和大纲里那两格分开记：在大纲里打完字又到详情栏改，是两步，不是一段。
        coalesce: patch.title !== undefined ? `details-title:${nodeId}` : patch.body !== undefined ? `details-body:${nodeId}` : undefined,
      }),
    addTextRef: (nodeId, span) => run((draft) => model.addTextRef(draft, nodeId, span, ulid()), { focus: null }),
    updateTextRef: (nodeId, refId, patch) => run((draft) => model.updateTextRef(draft, nodeId, refId, patch), { focus: null }),
    removeTextRef: (nodeId, refId) => run((draft) => model.removeTextRef(draft, nodeId, refId), { focus: null }),
  };
  const deleteNode = (node: PlanNode) => {
    if (run((draft) => model.removeSubtree(draft, node.id), { focus: { id: node.id, field: "title", caret: "end" } })) {
      setSelectedId(null);
      say(`删掉了「${node.title.trim() || "未命名节点"}」。⌘Z 撤回。`);
    }
  };
  /**
   * 工具栏那颗红色「删除」和详情栏那颗「删除」走这一条（作者 10-06）：**非空先问**（`deleteImpact`），空节点直接删。问用应用里的确认框
   * （`ConfirmDeleteDialog`），不用 `window.confirm`——那个框截不到图、还会卡住浏览器自查。
   */
  const requestDelete = (node: PlanNode) => {
    const impact = model.deleteImpact(latest.current?.present ?? seedRef.current, node.id);
    if (impact === null) return;
    if (!impact.nonEmpty) {
      deleteNode(node);
      return;
    }
    setConfirming({ node, descendants: impact.descendants });
  };
  const deleteLine = (line: StoryLine) => {
    if (run((draft) => model.removeLine(draft, line.id), { focus: null })) {
      if (lineFilter === line.id) setLineFilter(null);
      say(`删掉了故事线「${line.title}」。⌘Z 撤回。`);
    }
  };
  const createLine = (title: string) => {
    const id = ulid();
    run((draft) => model.addLine(draft, id, title, NEW_LINE_COLOR), { focus: null });
    setLineFilter(id);
  };

  /** 工具栏按的是「选中的那一个」：光标在哪个标题里，选中的就是哪个（`onFocus`）。 */
  const selectedHere: FocusTarget | null = selectedNode === undefined ? null : { id: selectedNode.id, field: "title", caret: "end" };
  const onAdd = () => {
    if (selectedNode !== undefined && flat.some((row) => row.node.id === selectedNode.id)) {
      insertAfter(selectedNode.id, selectedHere);
      return;
    }
    const target = shownLines[0];
    if (target === undefined) {
      say("先在左边〔新建故事线〕建一条。");
      return;
    }
    appendTo(target.id);
  };

  const onTreeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    // 焦点在行上（不在字里）时的撤回；字里的那一份在 onTitleKey / onSummaryKey 里先接走了。
    if (event.defaultPrevented || composing(event)) return;
    if (isMod(event) && !event.altKey && (event.key === "z" || event.key === "Z")) {
      event.preventDefault();
      travel(event.shiftKey ? "redo" : "undo");
    }
  };

  /*
    拖动（作者 10-06：「移动 / 缩进 / 提级 / 移动+缩进 / 移动+提级都有可能」）。

    按住左边圆点（`startDrag`）。指针动过起步那几像素才算拖，不然就是点一下（选中）。拖的时候每次指针动、每帧自动滚之后都重算落点
    （`measure`）：竖向看指针落在哪两行之间（行的中线为界），横向看「这一行的左缘」被拖到了哪——每往右一格（`INDENT`）深一层，往左一格
    浅一层，再夹进 `planDrop` 给的上下限里。被拖的那一棵从行里扣掉再算，拖进自己子孙这件事在这里就到不了。

    「全部」视图里看指针在哪条线的那一块里（离得最近的那一块）——能跨线拖，整棵子树换到那条线上（原型里放开，正式版后端要不要接由
    CONTROL 定，见报告）。收着的线不当落点。

    松手挪一次（一次撤回）；Esc、指针被系统收走都是取消，什么都不动。用的是 pointer 事件 + 窗口上的监听，不用 HTML 拖放：那一套在
    Chrome 里拖完松手不派 click、拖影也画不了插入线。
  */
  const viewRef = useRef({ trees, present, lines });
  viewRef.current = { trees, present, lines };

  const measure = (): DragView | null => {
    const live = dragLive.current;
    const container = treeRef.current;
    if (live === null || container === null || !live.started) return null;
    const bare: DragView = { id: live.id, x: live.x, y: live.y, plan: null, line: null };
    let body: HTMLElement | null = null;
    let distance = Number.POSITIVE_INFINITY;
    for (const one of container.querySelectorAll<HTMLElement>("[data-outline-body]")) {
      const rect = one.getBoundingClientRect();
      const away = live.y < rect.top ? rect.top - live.y : live.y > rect.bottom ? live.y - rect.bottom : 0;
      if (away < distance) {
        body = one;
        distance = away;
      }
    }
    const lineId = body?.dataset.outlineBody;
    if (body === null || lineId === undefined) return bare;
    const { trees: shown, present: draft, lines: allLines } = viewRef.current;
    const rows = model.rowsWithout(model.flattenRows(shown.get(lineId) ?? []), live.id);
    const rects = rows.map((row) => container.querySelector<HTMLElement>(`[data-outline-row="${row.node.id}"]`)?.getBoundingClientRect() ?? null);
    let gap = rows.length;
    for (let index = 0; index < rows.length; index += 1) {
      const rect = rects[index];
      if (rect !== null && live.y < rect.top + rect.height / 2) {
        gap = index;
        break;
      }
    }
    const bodyRect = body.getBoundingClientRect();
    const plan = model.planDrop(draft, lineId, rows, gap, (live.x - live.grabOffsetX - bodyRect.left) / INDENT, live.id);
    const edge = gap < rows.length ? rects[gap]?.top : rows.length > 0 ? rects[rows.length - 1]?.bottom : bodyRect.top + 2;
    if (edge === undefined) return { ...bare, plan };
    const box = container.getBoundingClientRect();
    const left = bodyRect.left + plan.depth * INDENT + 16;
    const lineTitle = allLines.find((one) => one.id === lineId)?.title ?? "故事线";
    const fromLine = model.findNode(draft, live.id)?.lineId;
    const label = (fromLine !== undefined && fromLine !== lineId ? `挪到「${lineTitle}」，` : "") + model.dropLabel(plan, lineTitle);
    return {
      ...bare,
      plan,
      line: { top: edge - box.top + container.scrollTop, left: left - box.left + container.scrollLeft, width: Math.max(96, bodyRect.right - left), label },
    };
  };

  const refreshDrag = () => {
    const next = measure();
    setDrag((current) =>
      current !== null &&
      next !== null &&
      current.x === next.x &&
      current.y === next.y &&
      current.line?.top === next.line?.top &&
      current.line?.left === next.line?.left &&
      current.line?.label === next.line?.label
        ? current
        : next,
    );
  };

  const finishDrag = (drop: boolean) => {
    const live = dragLive.current;
    const last = drop ? measure() : null;
    dragLive.current = null;
    setDrag(null);
    document.body.style.removeProperty("user-select");
    document.body.style.removeProperty("cursor");
    const on = dragListeners.current;
    window.removeEventListener("pointermove", on.move);
    window.removeEventListener("pointerup", on.up);
    window.removeEventListener("pointercancel", on.cancel);
    window.removeEventListener("keydown", on.key, true);
    const plan = last?.plan ?? null;
    if (!drop || live === null || !live.started || plan === null) return;
    const draft = latest.current?.present ?? seedRef.current;
    const before = model.placementOf(draft, live.id);
    if (before === null || model.samePlacement(before, plan)) return;
    // 落进一个收着的节点底下、或一条收着的线里：摊开，落下去的那一行得看得见。
    if (plan.parentId !== null) expand(plan.parentId);
    expandLine(plan.lineId);
    if (run((current) => model.moveTo(current, live.id, plan), { focus: null })) {
      setSelectedId(live.id);
      if (before.lineId !== plan.lineId) {
        say(`挪到了「${present.lines.find((line) => line.id === plan.lineId)?.title ?? "另一条线"}」。⌘Z 撤回。`);
      }
    }
  };

  const dragFns = useRef({ refreshDrag, finishDrag });
  dragFns.current = { refreshDrag, finishDrag };
  /** 挂在窗口上的那几个监听：引用一直是同一份（拆得掉），里面转到这一拍的 `dragFns`。 */
  const dragListeners = useRef({
    move: (event: PointerEvent) => {
      const live = dragLive.current;
      if (live === null) return;
      live.x = event.clientX;
      live.y = event.clientY;
      if (!live.started) {
        if (Math.hypot(live.x - live.startX, live.y - live.startY) < DRAG_THRESHOLD) return;
        live.started = true;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
      }
      dragFns.current.refreshDrag();
    },
    up: () => dragFns.current.finishDrag(true),
    cancel: () => dragFns.current.finishDrag(false),
    key: (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dragFns.current.finishDrag(false);
    },
  });

  const startDrag = (row: model.OutlineRow, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || dragLive.current !== null) return;
    // 不让按下去这一下抢走焦点、选中字。
    event.preventDefault();
    const rowLeft = event.currentTarget.closest<HTMLElement>("[data-outline-row]")?.getBoundingClientRect().left ?? event.clientX;
    dragLive.current = {
      id: row.node.id,
      startX: event.clientX,
      startY: event.clientY,
      grabOffsetX: event.clientX - rowLeft,
      started: false,
      x: event.clientX,
      y: event.clientY,
    };
    setSelectedId(row.node.id);
    const on = dragListeners.current;
    window.addEventListener("pointermove", on.move);
    window.addEventListener("pointerup", on.up);
    window.addEventListener("pointercancel", on.cancel);
    window.addEventListener("keydown", on.key, true);
  };
  useEffect(() => () => {
    if (dragLive.current !== null) dragFns.current.finishDrag(false);
  }, []);

  /*
    拖到大纲上 / 下沿自动滚：每帧看一次指针离边多近，越近越快；鼠标不动也接着滚（指针停在边上就是要它一直滚）。滚过之后落点按滚完的
    位置重算。底下那条协作栏盖着大纲的下沿，「下沿」按它上面那一道算（`--collab-dock-space`）。
  */
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    let frame = 0;
    const tick = () => {
      const live = dragLive.current;
      const container = treeRef.current;
      if (live !== null && live.started && container !== null) {
        const box = container.getBoundingClientRect();
        const dock = Number.parseFloat(getComputedStyle(container).getPropertyValue("--collab-dock-space")) || 0;
        const top = box.top;
        const bottom = box.bottom - dock;
        let step = 0;
        if (live.y < top + EDGE_ZONE) step = -EDGE_SPEED * Math.min(1, (top + EDGE_ZONE - live.y) / EDGE_ZONE);
        else if (live.y > bottom - EDGE_ZONE) step = EDGE_SPEED * Math.min(1, (live.y - (bottom - EDGE_ZONE)) / EDGE_ZONE);
        if (step !== 0) {
          const before = container.scrollTop;
          container.scrollTop = before + step;
          if (container.scrollTop !== before) dragFns.current.refreshDrag();
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [dragging]);

  const capsuleTone = (active: boolean) =>
    active ? "bg-[#172c2a] text-[#f6e7b0] shadow-sm" : "bg-white/70 text-[#655a51] ring-1 ring-[#e4ddd5] hover:bg-white hover:ring-[#c8b9a8]";
  const countOf = (lineId: string) => present.nodes.filter((node) => node.lineId === lineId).length;

  const rail = (
    <>
      <Kicker className="mb-3 text-[#a0958a]">线</Kicker>
      <div className="flex flex-col gap-1.5">
        <button
          type="button"
          aria-pressed={lineFilter === null}
          onClick={() => setLineFilter(null)}
          className={`flex items-center gap-2 rounded-full px-3.5 py-1.5 text-left text-[13px] transition ${capsuleTone(lineFilter === null)}`}
        >
          <span className="min-w-0 flex-1 truncate">全部</span>
          <span className="text-[11px] tabular-nums opacity-60">{present.nodes.length}</span>
        </button>
        {lines.map((line) => (
          <button
            key={line.id}
            type="button"
            aria-pressed={lineFilter === line.id}
            onClick={() => {
              setLineFilter(line.id);
              if (selectedNode !== undefined && selectedNode.lineId !== line.id) setSelectedId(null);
            }}
            className={`flex items-center gap-2 rounded-full px-3.5 py-1.5 text-left text-[13px] transition ${capsuleTone(lineFilter === line.id)}`}
          >
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: line.color }} />
            <span className="min-w-0 flex-1 truncate">{line.title}</span>
            <span className="text-[11px] tabular-nums opacity-60">{countOf(line.id)}</span>
          </button>
        ))}
      </div>
      <NewStoryLineField className="mt-4" onCreate={createLine} />
    </>
  );

  const lineHeader = (line: StoryLine, grouped: boolean) => {
    const folded = grouped && collapsedLines.has(line.id) && !searching;
    return (
      <header className={`group/line flex items-center gap-2 ${grouped ? "mb-1.5 border-b border-[#e7dfd5] pb-2" : "mb-3 pb-1"}`}>
        {grouped ? (
          <button
            type="button"
            aria-label={`${folded ? "展开" : "收起"}故事线「${line.title}」`}
            aria-expanded={!folded}
            onClick={() =>
              setFold((current) => {
                const lines = new Set(current.lines);
                if (lines.has(line.id)) lines.delete(line.id);
                else lines.add(line.id);
                return { ...current, lines };
              })
            }
            className="grid h-7 w-4 shrink-0 place-items-center text-[#b3a597] transition hover:text-[#6f6459]"
          >
            <Caret open={!folded} className="!text-[10px]" />
          </button>
        ) : null}
        <span aria-hidden="true" className={`shrink-0 rounded-full ${grouped ? "h-5 w-[5px]" : "h-7 w-1.5"}`} style={{ backgroundColor: line.color }} />
        <h2 className={`min-w-0 truncate font-serif text-[#2d3733] ${grouped ? "text-[19px]" : "text-[26px] leading-tight"}`}>{line.title}</h2>
        <span className="shrink-0 pt-1 text-[12px] tabular-nums text-[#aa9e93]">{countOf(line.id)} 个节点</span>
        <span className="ml-auto flex shrink-0 items-center gap-1 opacity-0 transition focus-within:opacity-100 group-hover/line:opacity-100">
          <button
            type="button"
            onClick={() => appendTo(line.id)}
            className="rounded-md px-2 py-1 text-[12px] text-[#8e651f] transition hover:bg-white"
          >
            ＋ 在末尾添节点
          </button>
          <button
            type="button"
            aria-label={`删除故事线「${line.title}」`}
            onClick={() => deleteLine(line)}
            className="grid h-6 w-6 place-items-center rounded-md text-[#bdb2a6] transition hover:bg-white hover:text-[#a03c2e]"
          >
            <Glyph name="close" />
          </button>
        </span>
      </header>
    );
  };

  const lineBody = (line: StoryLine) => {
    const rows = trees.get(line.id) ?? [];
    if (rows.length > 0) return rows.map((row) => <OutlineRowView key={row.node.id} row={row} />);
    if (searching) return <p className="py-2 pl-[34px] text-[13px] text-[#b3a89c]">这条线上没有搜到。</p>;
    return (
      <button
        type="button"
        onClick={() => appendTo(line.id)}
        className="my-1 flex w-full items-center gap-2 rounded-lg border border-dashed border-[#dcd2c6] px-3 py-2.5 text-left text-[13px] text-[#a0958a] transition hover:border-[#c69745] hover:bg-white/60 hover:text-[#8e651f]"
      >
        <span className="text-[15px] leading-none">＋</span>这条线还没有节点，从这里写第一个
      </button>
    );
  };

  const pane = (
    <div className="flex min-h-0 flex-1 flex-col @min-[700px]:grid @min-[700px]:grid-cols-[minmax(0,1fr)_348px] @min-[700px]:grid-rows-[minmax(0,1fr)]">
      <main className="@container/outline flex max-h-[60%] min-h-0 min-w-0 shrink-0 flex-col border-b border-[#e0d7ce] bg-[#f8f5f0] @min-[700px]:max-h-none @min-[700px]:border-r @min-[700px]:border-b-0">
        <Toolbar
          canEdit={selectedNode !== undefined}
          canUndo={(slot.history?.past.length ?? 0) > 0}
          canRedo={(slot.history?.future.length ?? 0) > 0}
          fold={foldControls}
          show={show}
          query={query}
          hits={hits}
          onAdd={onAdd}
          onDelete={() => selectedNode !== undefined && requestDelete(selectedNode)}
          onIndent={() => selectedHere !== null && indentNode(selectedHere.id, selectedHere)}
          onOutdent={() => selectedHere !== null && outdentNode(selectedHere.id, selectedHere)}
          onMove={(direction) => selectedHere !== null && moveNode(selectedHere.id, direction, selectedHere)}
          onUndo={() => travel("undo")}
          onRedo={() => travel("redo")}
          onShow={(key) => setShow((current) => ({ ...current, [key]: !current[key] }))}
          onQuery={(value) => {
            setQuery(value);
            setPinned(new Set());
          }}
        />
        <div aria-live="polite" className="relative h-0 shrink-0">
          {hint !== null && (
            <p role="status" className="absolute left-1/2 top-0 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#3b2f24] px-3.5 py-1.5 text-[12.5px] text-[#fbecd0] shadow-[0_8px_22px_rgba(59,47,36,0.25)]">
              {hint.text}
            </p>
          )}
        </div>
        <div
          ref={treeRef}
          role="tree"
          aria-label="故事线大纲"
          onKeyDown={onTreeKey}
          className="relative min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-[calc(2.5rem+var(--collab-dock-space,0px))] @min-[480px]/outline:px-7"
        >
          {lines.length === 0 ? (
            <p className="max-w-[520px] rounded-2xl border border-dashed border-[#d8cfc4] bg-white/55 px-5 py-4 text-[13px] leading-6 text-[#8a7f74]">
              还没有故事线。先在左边〔新建故事线〕建一条，节点在这里一层一层往下写。
            </p>
          ) : (
            <div className="mx-auto max-w-[880px]">
              {shownLines.map((line) => {
                const grouped = lineFilter === null;
                const folded = grouped && collapsedLines.has(line.id) && !searching;
                return (
                  <section key={line.id} aria-label={line.title} className={grouped ? "mb-8" : ""}>
                    {lineHeader(line, grouped)}
                    {!folded && <div data-outline-body={line.id}>{lineBody(line)}</div>}
                  </section>
                );
              })}
            </div>
          )}
          {drag?.line != null && (
            // 插入线：左端缩进到将要落下的那一层，旁边一句话说清会变成什么。
            <div
              aria-hidden="true"
              data-drop-line=""
              className="pointer-events-none absolute z-20"
              style={{ top: drag.line.top - 1, left: drag.line.left, width: drag.line.width }}
            >
              <div className="h-[2px] rounded-full bg-[#b87819]" />
              <span className="absolute -left-[5px] -top-[4px] h-[10px] w-[10px] rounded-full border-2 border-[#b87819] bg-[#fffdf9]" />
              <span data-drop-label="" className="absolute bottom-2 left-1 whitespace-nowrap rounded-md bg-[#3b2f24] px-2 py-0.5 text-[12px] text-[#fbecd0] shadow-[0_4px_12px_rgba(59,47,36,0.25)]">
                {drag.line.label}
              </span>
            </div>
          )}
        </div>
      </main>
      <div
        data-plan-details=""
        onKeyDown={onTreeKey}
        className="min-h-0 flex-1 overflow-y-auto bg-[#f3eee8] px-3 pt-4 pb-[calc(1.25rem+var(--collab-dock-space,0px))] @min-[480px]:px-5 @min-[480px]:pt-5"
      >
        {selectedNode !== undefined ? (
          <OutlineDetails work={work} node={selectedNode} number={nodeNumber(work, selectedNode.id)} edit={edit} onDelete={requestDelete} />
        ) : (
          <div className="rounded-2xl border border-dashed border-[#d8cfc4] bg-white/55 p-6 text-[13px] leading-6 text-[#a0958a]">
            点大纲里的一个节点，这里显示它的详情。
          </div>
        )}
      </div>
    </div>
  );

  const dragged = drag === null ? undefined : model.findNode(present, drag.id);
  const draggedBelow = dragged === undefined ? 0 : model.subtreeIds(present, dragged.id).size - 1;

  return (
    <RowCtx.Provider value={rowCtx}>
      {frame({ rail, pane })}
      {drag !== null &&
        dragged !== undefined &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed z-[80] flex max-w-[260px] items-center gap-2 rounded-xl bg-[#fffaf0]/95 px-3 py-1.5 text-[13px] text-[#403a35] shadow-[0_10px_26px_rgba(73,58,43,0.18)] ring-1 ring-[#d9b77a]/70"
            style={{ left: drag.x + 14, top: drag.y + 12 }}
          >
            <span className="tabular-nums text-[12px] text-[#a3907c]">{nodeNumber(work, dragged.id)}</span>
            <span className="min-w-0 truncate font-medium">{dragged.title || "未命名节点"}</span>
            {draggedBelow > 0 && <span className="shrink-0 text-[12px] text-[#a0958a]">+{draggedBelow}</span>}
          </div>,
          document.body,
        )}
      {confirming !== null && (
        <ConfirmDeleteDialog
          title="删除节点"
          message={model.deletePrompt(confirming.node, confirming.descendants)}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const target = confirming.node;
            setConfirming(null);
            deleteNode(target);
          }}
        />
      )}
    </RowCtx.Provider>
  );
}
