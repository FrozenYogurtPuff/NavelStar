import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ulid } from "../ids";
import { chapterLabel, derivedTextRefs, derivedTimeRange, timeTitle } from "../model";
import { useSession } from "../session";
import type { NarrativeSpan, PlanNode, StoryLine, TextRef, Work } from "../types";
import { Caret, Glyph, Kicker } from "../ui";
import { NewStoryLineField } from "../variants/Onboarding";
import { commit, endTyping, redo, startHistory, undo, type FocusTarget, type OutlineHistory } from "./outlineHistory";
import * as model from "./outlineModel";
import { useDraftSlot } from "./prototype";

/**
 * 故事计划页「故事线」那一格的大纲（作者 10-06：「变成纵向的……多层次缩进列表式样」，参考 Workflowy 的布局）。
 *
 * 作者定的四条：左栏胶囊「全部」显示所有线（每条线一个可折叠的顶层分组）、选一条只显示这一条；摘要在大纲里（Shift+回车）和详情栏
 * 里都能改；取消原来中间那排横向的「当前层」卡片；**先做原型**——这一版的改动只在页面内存里（`useDraftSlot`），不写盘。
 *
 * 层级靠字重、颜色、缩进和竖向引导线说话，不是每项一张卡片。左边圆点是拖动手柄（原型里只摆样子），旁边三角折叠 / 展开。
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

export type OutlineDetailsArgs = {
  work: Work;
  node: PlanNode;
  edit: DetailsEdit;
  onDelete: (node: PlanNode) => void;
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
    >
      <div
        onMouseDown={(event) => {
          // 点在行上（不是点进字里）：选中这个节点，详情栏跟过来；不进编辑。
          if (event.target instanceof HTMLTextAreaElement) return;
          ctx.select(node.id);
        }}
        className={`group/row relative flex items-start rounded-lg pr-2 transition-colors ${
          selected ? "bg-[#fbf0d9] shadow-[inset_0_0_0_1px_rgba(214,170,94,0.35)]" : "hover:bg-[#f1ebe3]"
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
          title="拖动排序（原型里还不能拖）"
          className="grid h-7 w-[18px] shrink-0 cursor-grab place-items-center"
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
                    className={`inline-flex min-w-0 items-center gap-1 rounded-md bg-[#f2e8d6] px-1.5 text-[11.5px] leading-[18px] text-[#8b6c42] ${time.derived ? "opacity-55" : ""}`}
                  >
                    <Glyph name="clock" className="text-[10px]" />
                    <span className="truncate">{time.text}</span>
                  </span>
                )}
                {refs !== null && (
                  <span
                    title={refs.derived ? `对应正文（取自子节点）：${refs.full}` : `对应正文：${refs.full}`}
                    className={`inline-flex min-w-0 items-center gap-1 rounded-md bg-[#e6ece9] px-1.5 text-[11.5px] leading-[18px] text-[#4f6a64] ${refs.derived ? "opacity-55" : ""}`}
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

function Toolbar({
  canEdit,
  canUndo,
  canRedo,
  levels,
  level,
  show,
  query,
  hits,
  onAdd,
  onIndent,
  onOutdent,
  onMove,
  onUndo,
  onRedo,
  onLevel,
  onShow,
  onQuery,
}: {
  canEdit: boolean;
  canUndo: boolean;
  canRedo: boolean;
  levels: number;
  level: number | null | "custom";
  show: Show;
  query: string;
  hits: number;
  onAdd: () => void;
  onIndent: () => void;
  onOutdent: () => void;
  onMove: (direction: -1 | 1) => void;
  onUndo: () => void;
  onRedo: () => void;
  onLevel: (level: number | null) => void;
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
        （展开到第几层、显示哪几样）。这一栏窄（右边还有详情和协作），一行摆不下全部，硬塞会折成三截。窄过 600 只留图标，悬停看名字和键。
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
        <div role="group" aria-label="展开到第几层" className="flex items-center gap-1.5">
          <span>展开到</span>
          <div className="flex items-center rounded-full bg-[#efe9e1] p-0.5">
            {[...Array.from({ length: levels }, (_, index) => index + 1), null].map((value) => {
              const active = level === value;
              return (
                <button
                  key={value ?? "all"}
                  type="button"
                  aria-pressed={active}
                  onMouseDown={keepFocus}
                  onClick={() => onLevel(value)}
                  aria-label={value === null ? "全部展开" : `展开到第 ${value} 层`}
                  title={value === null ? "全部展开" : `展开到第 ${value} 层`}
                  className={`h-[22px] min-w-[22px] rounded-full px-1.5 text-[12px] tabular-nums transition ${
                    active ? "bg-[#fffdf9] text-[#2f2925] shadow-[0_1px_3px_rgba(73,58,43,0.18)]" : "text-[#8a7f74] hover:text-[#2f2925]"
                  }`}
                >
                  {value === null ? "全部" : value}
                </button>
              );
            })}
          </div>
          <span>层</span>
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

export function OutlineWorkbench({
  renderDetails,
  frame = defaultFrame,
}: {
  renderDetails: (args: OutlineDetailsArgs) => ReactNode;
  frame?: OutlineFrame;
}) {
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
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedLines, setCollapsedLines] = useState<ReadonlySet<string>>(() => new Set());
  const [level, setLevel] = useState<number | null | "custom">(null);
  const [show, setShow] = useState<Show>({ summary: true, time: true, refs: true });
  const [query, setQuery] = useState("");
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingSummaryId, setEditingSummaryId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ target: FocusTarget; nonce: number } | null>(null);
  const [hint, setHint] = useState<{ text: string; nonce: number } | null>(null);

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
  const levels = Math.max(3, model.deepestLevel(present, lineFilter ?? undefined));
  const selectedNode = selectedId === null ? undefined : model.findNode(present, selectedId);

  const pin = (id: string) => {
    if (searching) setPinned((current) => new Set(current).add(id));
  };
  const expand = (id: string) =>
    setCollapsed((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });

  const insertAfter = (id: string, focus: FocusTarget | null) => {
    const fresh = ulid();
    pin(fresh);
    run((draft) => model.insertSiblingAfter(draft, id, fresh), { focus, after: { id: fresh, field: "title", caret: 0 } });
  };
  const appendTo = (lineId: string) => {
    const fresh = ulid();
    pin(fresh);
    setCollapsedLines((current) => {
      const next = new Set(current);
      next.delete(lineId);
      return next;
    });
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
    toggle: (id) => {
      setLevel("custom");
      setCollapsed((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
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
      say(`删掉了「${node.title || "未命名节点"}」和它下面的节点。⌘Z 撤回。`);
    }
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
              setCollapsedLines((current) => {
                const next = new Set(current);
                if (next.has(line.id)) next.delete(line.id);
                else next.add(line.id);
                return next;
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
          levels={levels}
          level={level}
          show={show}
          query={query}
          hits={hits}
          onAdd={onAdd}
          onIndent={() => selectedHere !== null && indentNode(selectedHere.id, selectedHere)}
          onOutdent={() => selectedHere !== null && outdentNode(selectedHere.id, selectedHere)}
          onMove={(direction) => selectedHere !== null && moveNode(selectedHere.id, direction, selectedHere)}
          onUndo={() => travel("undo")}
          onRedo={() => travel("redo")}
          onLevel={(value) => {
            setLevel(value);
            setCollapsed(model.collapsedForLevel(present, value));
          }}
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
          role="tree"
          aria-label="故事线大纲"
          onKeyDown={onTreeKey}
          className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-[calc(2.5rem+var(--collab-dock-space,0px))] @min-[480px]/outline:px-7"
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
                    {!folded && <div>{lineBody(line)}</div>}
                  </section>
                );
              })}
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
          renderDetails({ work, node: selectedNode, edit, onDelete: deleteNode })
        ) : (
          <div className="rounded-2xl border border-dashed border-[#d8cfc4] bg-white/55 p-6 text-[13px] leading-6 text-[#a0958a]">
            点大纲里的一个节点，这里显示它的详情。
          </div>
        )}
      </div>
    </div>
  );

  return <RowCtx.Provider value={rowCtx}>{frame({ rail, pane })}</RowCtx.Provider>;
}
