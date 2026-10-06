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
import type { StoryLineDeleteImpact } from "../api/writes";
import { startAutoScroll } from "../dragAutoScroll";
import { ulid } from "../ids";
import { imeComposing } from "../ime";
import { chapterLabel, derivedTextRefs, derivedTimeRange, nodeNumber, planNodeAtCaret, timeTitle } from "../model";
import { useSession, type WriteRefusal } from "../session";
import type { NarrativeSpan, PlanNode, StoryLine, TextRef, Work } from "../types";
import { LAYER } from "../layers";
import { Caret, Glyph, Kicker } from "../ui";
import { ConfirmDeleteDialog } from "../variants/ConfirmDeleteDialog";
import { NewStoryLineField, NO_STORY_LINES_YET } from "../variants/Onboarding";
import { DERIVED, REFS_TAG, TIME_TAG } from "./look";
import { OutlineDetails } from "./OutlineDetails";
import * as model from "./outlineModel";
import { endTyping, record, takeRedo, takeUndo, type FieldPatch, type FocusTarget, type TombstoneHold, type UndoState, type UndoStep } from "./undo";
import { useUndoSlot } from "./undoSlot";

/**
 * 故事计划页「故事线」那一格的大纲（作者 10-06：「变成纵向的……多层次缩进列表式样」，参考 Workflowy 的布局）。
 *
 * 作者定的四条：左栏胶囊「全部」显示所有线（每条线一个可折叠的顶层分组）、选一条只显示这一条；摘要在大纲里（Shift+回车）和详情栏
 * 里都能改；取消原来中间那排横向的「当前层」卡片；~~**先做原型**——这一版的改动只在页面内存里（`useDraftSlot`），不写盘。~~
 *
 * **正式版**（作者 10-06 试过原型第二版：「可以的，第二版没问题，可以先合并了」）：替换掉原来的故事线页，改的是书——每一下都走会话
 * 那几条写入（建 `insertPlanNode`、改字 `updateNode`、删 `deletePlanNode`、同组换先后 `reorderPlanNode`、换上级 / 换线
 * `movePlanNode`），失败照写入链的规矩整份回滚、挂一句人话。⌘Z 撤回发的是反向的真写入（`undo.ts`），删除的撤回照墓碑原样复原。选中
 * 写回会话的 `nodeId`。
 *
 * 层级靠字重、颜色、缩进和竖向引导线说话，不是每项一张卡片。左边圆点按住拖（`startDrag`）：竖向定插在哪两行之间、横向定挂到哪一层，
 * 拖动时一条插入线说清会变成什么；旁边三角折叠 / 展开。
 *
 * 第二版（作者 10-06 试过之后的四条）：能拖；「展开到第 N 层」换成收起全部 / 收起一层 / 展开一层 / 展开全部；「＋ 节点」旁边一颗红色
 * 「删除」（非空节点先问）；详情栏照大纲的设计语言重做（`OutlineDetails`），那一框叫「摘要」。
 *
 * 键盘照写字的手感（`onTitleKey` / `onSummaryKey`）：回车新建同级、Tab 缩进、Shift+Tab 提级、Shift+回车写摘要、Esc 退出编辑、
 * 退格删空节点、Alt/Option+↑↓ 挪、⌘Z 撤回。**中文输入法选字时按的回车 / Tab 一律不算**（`imeComposing`）。
 *
 * ⌘Z 只在焦点在大纲这一块里时归大纲（`onPaneKey`）：正文、协作框、搜索框都有它们自己的撤回，不抢。
 */

/** 详情栏写东西走的那几个口子：接会话那一层（`session.updateNode` 等），中间过一道撤回记账和 live 只读。 */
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
  /** 正文光标所在那一段对应的节点（`planNodeAtCaret`，只认唯一的那一个）：那一行常驻一道竖线。 */
  caretNodeId: string | null;
  /** live mode 正画着影子：大纲只读。 */
  locked: boolean;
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
        // 行本身可以拿焦点（不进 Tab 顺序）：点在行上、Esc 退出编辑之后，键盘还在大纲里，⌘Z 归大纲。
        tabIndex={-1}
        aria-current={ctx.caretNodeId === node.id ? "true" : undefined}
        onMouseDown={(event) => {
          // 点在行上（不是点进字里）：选中这个节点，详情栏跟过来；不进编辑。
          if (event.target instanceof HTMLTextAreaElement) return;
          ctx.select(node.id);
        }}
        className={`group/row relative isolate flex items-start rounded-lg pr-2 outline-none transition-colors ${
          selected ? "bg-[#fbf0d9] shadow-[inset_0_0_0_1px_rgba(214,170,94,0.35)]" : ctx.dragId === null ? "hover:bg-[#f1ebe3]" : ""
        } ${matched ? "" : "opacity-45"}`}
      >
        {/*
          正文光标所在那一段对应的就是这个节点（原来那棵节点树上的那一道，搬过来）：一层浅罩子 + 左边一道竖线。和选中是两件事——选中
          是作者点出来的（琥珀底），这一道说的是「你正写的那一段在这儿」，两者能落在同一行上，所以不动这一行的底色，另画一层。
        */}
        {ctx.caretNodeId === node.id && (
          <>
            <span aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 rounded-lg bg-[#172c2a]/[0.045]" />
            <span aria-hidden="true" data-testid="caret-rail" className="pointer-events-none absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-[#172c2a]" />
          </>
        )}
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
          {/*
            时间、对应正文那两枚小签平时排在标题右边（最多占四成多一点，长了截断、悬停看全）。大纲窄过 520（换到右边那一格、拖窄了，
            `paneFit.ts`；两枚常见的小签要两百来宽，四成多一点在这个宽度以下就不够了）右边放不下，它们折到标题底下自己一行，不截断。
          */}
          <div className="flex min-w-0 items-start gap-2 @max-[520px]/outline:flex-wrap @max-[520px]/outline:gap-y-0.5">
            <span className={`shrink-0 pt-px text-[12px] leading-6 tabular-nums ${toneAt(NUMBER_TONE, depth)}`}>{number}</span>
            <textarea
              ref={(element) => ctx.register(node.id, "title", element)}
              aria-label={`${number} 标题`}
              rows={1}
              value={node.title}
              placeholder="新节点"
              spellCheck={false}
              readOnly={ctx.locked}
              onFocus={() => ctx.select(node.id)}
              onBlur={ctx.endTyping}
              onChange={(event) => ctx.onTitleChange(node.id, event.target.value)}
              onKeyDown={(event) => ctx.onTitleKey(row, event)}
              className={`min-w-0 flex-1 resize-none overflow-hidden bg-transparent leading-6 outline-none [field-sizing:content] placeholder:font-normal placeholder:text-[#c7bbae] ${toneAt(TITLE_TONE, depth)}`}
            />
            {(time !== null || refs !== null) && (
              <span className="flex max-w-[46%] shrink-0 items-center gap-1.5 pt-[3px] @max-[520px]/outline:max-w-full @max-[520px]/outline:basis-full @max-[520px]/outline:flex-wrap @max-[520px]/outline:pt-0">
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
              readOnly={ctx.locked}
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
        再窄（换到右边那一格、拖到 260–360，`paneFit.ts`）连图标那一排都放不下：搜索框先折到下一行，还放不下按钮再折——不横着溢出这一块。
      */}
      <div
        role="toolbar"
        aria-label="大纲编辑"
        className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-[#fffdf9] p-1.5 shadow-[0_6px_22px_rgba(73,58,43,0.07)] ring-1 ring-[#e8e0d6]"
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
        <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-xl bg-[#f3eee7] p-0.5">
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
        <label className="ml-auto flex h-8 min-w-0 max-w-[260px] flex-1 basis-[140px] items-center gap-1.5 rounded-xl bg-[#f6f2ec] px-2.5 ring-1 ring-transparent transition focus-within:bg-white focus-within:ring-[#d2ad6b]">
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
        <div role="group" aria-label="展开收起" className="flex flex-wrap items-center rounded-full bg-[#efe9e1] p-0.5">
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
        <div role="group" aria-label="显示" className="flex flex-wrap items-center gap-1">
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
  /** 贴边自动滚的「停」（`dragAutoScroll.ts`），起步之后才有。 */
  stopScroll: (() => void) | null;
};

/** 屏幕上要画的那一份：落点、插入线在大纲里的位置（相对滚动内容）、那一句话。 */
type DragView = {
  id: string;
  x: number;
  y: number;
  plan: model.DropPlan | null;
  line: { top: number; left: number; width: number; label: string } | null;
};

/** live mode 正画着影子时，大纲上按下去的那一下说这一句（作者 10-06：画着影子时大纲只读）。 */
export const OUTLINE_LOCKED = "live mode 正在看提议，大纲先不能改；退出 live mode 再改。";

/**
 * 删一条故事线之前，先把代价摆到作者眼前。从原来那一页（`VariantA` 的故事线页，10-06 换成大纲）原样搬来。
 *
 * 版式照删章那一处（`VolumesWorkbench` 的 `confirmDeleteChapter`）：标题、空行、「会受影响：」、缩进两格的那几行数、空行、一句收尾。
 * **只念两个数，而且 0 的那一行不印**：节点是 0 的时候对应必然也是 0，两行一起印等于把同一句话说两遍。两个数都是 0（空线）就明说。
 * `impact` 是 `null` 表示这一次没能算出来（预检读失败）：不许当成 0 放行，也不拦住不让删——摆确认，在这一格里明说这次没算出来。
 */
export function confirmDeleteLine(title: string, impact: StoryLineDeleteImpact | null): boolean {
  const counted =
    impact === null
      ? null
      : [
          impact.planNodes > 0 ? `  ${impact.planNodes} 个计划节点会跟着删掉` : null,
          impact.textRefs > 0 ? `  ${impact.textRefs} 处对应正文会消失` : null,
        ].filter((line): line is string => line !== null);
  const affected =
    counted === null ? ["  这次没能算出来会带走多少东西。"] : counted.length === 0 ? ["  这条线上还没有节点。"] : counted;
  return window.confirm(
    [`删除「${title}」？`, "", "会受影响：", ...affected, "", "正文本身不删，消失的是节点与正文之间的那条对应。"].join("\n"),
  );
}

const refusal = (why: string): WriteRefusal => ({ why, wait: false });

export function OutlineWorkbench({ frame = defaultFrame }: { frame?: OutlineFrame }) {
  const session = useSession();
  const work = session.planWork;
  const present = useMemo<model.OutlineDraft>(() => ({ lines: work.lines, nodes: work.nodes }), [work.lines, work.nodes]);
  const lines = model.linesInOrder(present);
  const locked = session.liveLocked;

  /*
    撤回那一叠（`undo.ts`）。最新的一份先写进 ref 再交给 React：一次按键里可能连着记两步（打完字马上回车），读渲染那一拍的会读到旧的。
  */
  const undoSlot = useUndoSlot(work.packageName);
  const undoRef = useRef<UndoState>(undoSlot.state);
  undoRef.current = undoSlot.state;
  const setUndo = (next: UndoState) => {
    undoRef.current = next;
    undoSlot.set(next);
  };
  const remember = (step: UndoStep, typing: string | null = null) => setUndo(record(undoRef.current, step, typing));

  const [lineFilter, setLineFilter] = useState<string | null>(null);
  const [fold, setFold] = useState<model.FoldState>(() => ({ nodes: new Set(), lines: new Set() }));
  const collapsed = fold.nodes;
  const collapsedLines = fold.lines;
  const [show, setShow] = useState<Show>({ summary: true, time: true, refs: true });
  const [query, setQuery] = useState("");
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => new Set());
  const [editingSummaryId, setEditingSummaryId] = useState<string | null>(null);
  const [hint, setHint] = useState<{ text: string; nonce: number } | null>(null);
  /** 等作者点头的那一次删除（非空节点）。 */
  const [confirming, setConfirming] = useState<{ node: PlanNode; descendants: number } | null>(null);
  const [drag, setDrag] = useState<DragView | null>(null);
  const dragLive = useRef<DragLive | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  /** 选中的就是会话的 `nodeId`（作者 10-06：选中写回会话）。 */
  const selectedId = session.nodeId;
  const select = (id: string) => {
    if (session.nodeId !== id) session.setNodeId(id);
  };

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

  /*
    把光标放到某个节点的某一格。那一格这一拍不一定在：撤回一次删除要等复原的回包到了节点才回到屏幕上（`restorePlanNode` 不先乐观地
    放）。所以请求先挂着，每次渲染之后看一眼，那一格出现了才放进去、放完就清。
  */
  const pendingFocus = useRef<FocusTarget | null>(null);
  const [, setFocusTick] = useState(0);
  const requestFocus = (target: FocusTarget) => {
    if (target.field === "body") setEditingSummaryId(target.id);
    pendingFocus.current = target;
    setFocusTick((tick) => tick + 1);
  };
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    const element = fields.current.get(target.id)?.[target.field];
    if (element === undefined || !element.isConnected) return;
    pendingFocus.current = null;
    element.focus();
    const at = target.caret === "end" ? element.value.length : Math.min(target.caret, element.value.length);
    element.setSelectionRange(at, at);
  });

  /** 焦点掉到了页面上（删掉了正在写的那一行、拖完）：放回大纲这一块，⌘Z 还归大纲。 */
  const keepKeyboard = () =>
    window.requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active === null || active === document.body) treeRef.current?.focus({ preventScroll: true });
    });

  const say = (text: string) => setHint({ text, nonce: Date.now() });
  useEffect(() => {
    if (hint === null) return;
    const timer = window.setTimeout(() => setHint(null), 3600);
    return () => window.clearTimeout(timer);
  }, [hint]);

  /** 画着影子时一个字都写不出去（`session.liveLocked`，全仓一个判据）。闸在每个处理器开头，不靠罩一层 `pointer-events-none`。 */
  const blocked = (): boolean => {
    if (!locked) return false;
    say(OUTLINE_LOCKED);
    return true;
  };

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
  /** 「我正写的这一段，对应哪个计划节点」——只认 `one`（两个节点各执一词时没有一个可以亮的答案），同原来那棵节点树。 */
  const caret = planNodeAtCaret(work, { chapterId: session.chapterId ?? "", beatId: session.beatId });
  const caretNodeId = caret.kind === "one" ? caret.nodeId : null;

  /*
    选中从别处换了（浮窗里点「在故事线里看」、时序图点一个节点、全书搜索跳过来——它们都只把会话的 `nodeId` 指过去）：大纲跟过去。
    摊开它的上级和它那条线，只看一条线、它又不在这条线上就切到它那条线，滚到那一行。只在选中**换了**的那一拍做：作者自己收起一个
    装着选中节点的父节点，不该被这里又摊开。大纲自己点出来的选中，上级本来就是摊开的，这一下什么都不动。
  */
  // 挂上那一拍也算「换了」：从浮窗点过来时会话先指好节点、故事计划页后挂上，这时也要滚过去。
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (selectedId === followed.current) return;
    followed.current = selectedId;
    const node = selectedId === null ? undefined : model.findNode(present, selectedId);
    if (node === undefined) return;
    const above = new Set<string>();
    for (let parent = node.parentId; parent !== null; ) {
      above.add(parent);
      parent = model.findNode(present, parent)?.parentId ?? null;
    }
    setFold((current) => {
      if (![...above].some((id) => current.nodes.has(id)) && !current.lines.has(node.lineId)) return current;
      const nodes = new Set([...current.nodes].filter((id) => !above.has(id)));
      const lines = new Set([...current.lines].filter((id) => id !== node.lineId));
      return { nodes, lines };
    });
    setLineFilter((current) => (current !== null && current !== node.lineId ? node.lineId : current));
    window.requestAnimationFrame(() =>
      treeRef.current?.querySelector<HTMLElement>(`[data-outline-row="${node.id}"]`)?.scrollIntoView?.({ block: "nearest" }),
    );
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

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

  /**
   * 把一个节点挪到 `target`（那一组兄弟里排第几，不算它自己）：还在同一组兄弟里就是换先后（`reorderPlanNode`，发整组新次序），
   * 换了上级或线就是挪（`movePlanNode`，`POST /plan-nodes/{id}/move`）。不记撤回，记账在调用方。
   */
  const relocate = (id: string, target: model.Placement): WriteRefusal | undefined => {
    const node = model.findNode(present, id);
    if (node === undefined) return refusal("这条计划节点已经不在了");
    if (node.lineId === target.lineId && node.parentId === target.parentId) {
      const from = model.siblingGroup(present, node.lineId, node.parentId).findIndex((one) => one.id === id);
      // `reorderPlanNode` 收的是挪之前那一组的插入缝（三个兄弟四个缝）：往后挪要多算它自己让出来的那一格。
      return session.reorderPlanNode(id, target.position >= from ? target.position + 1 : target.position);
    }
    return session.movePlanNode(id, {
      lineId: target.lineId,
      parentId: target.parentId,
      afterId: model.afterIdFor(present, id, target),
    });
  };

  /** 挪一步并记撤回。原地不动就什么都不做（不记一步、不发请求）。 */
  const moveAndRemember = (id: string, target: model.Placement, focus: FocusTarget | null): boolean => {
    const before = model.placementOf(present, id);
    if (before === null || model.samePlacement(before, target)) return false;
    const refused = relocate(id, target);
    if (refused !== undefined) {
      say(refused.why);
      return false;
    }
    remember({ kind: "move", id, before, after: target, focus });
    return true;
  };

  /** 结构上的一步（缩进、提级、上下移）：先在纯数据上算出挪到哪（`outlineModel`），被拒就说为什么，不发请求。 */
  const restructure = (id: string, step: (draft: model.OutlineDraft) => model.OutlineStep, here: FocusTarget) => {
    if (blocked()) return;
    const result = step(present);
    if ("refused" in result) {
      say(model.refusalText(result.refused));
      return;
    }
    const target = model.placementOf(result.draft, id);
    if (target === null) return;
    if (target.parentId !== null) expand(target.parentId);
    if (moveAndRemember(id, target, here)) requestFocus(here);
  };

  const create = (lineId: string, parentId: string | null, position: number, focus: FocusTarget | null) => {
    if (blocked()) return;
    const fresh = ulid();
    pin(fresh);
    session.insertPlanNode(lineId, parentId, position, fresh, "");
    remember({ kind: "create", node: model.blankNode(fresh, lineId, parentId, position), focus });
    requestFocus({ id: fresh, field: "title", caret: 0 });
  };
  const insertAfter = (id: string, focus: FocusTarget | null) => {
    const node = model.findNode(present, id);
    if (node === undefined) return;
    create(node.lineId, node.parentId, node.position + 1, focus);
  };
  const appendTo = (lineId: string) => {
    expandLine(lineId);
    create(lineId, null, model.siblingGroup(present, lineId, null).length, null);
  };
  const indentNode = (id: string, here: FocusTarget) => {
    const node = model.findNode(present, id);
    if (node !== undefined) {
      const group = model.siblingGroup(present, node.lineId, node.parentId);
      const above = group[group.findIndex((one) => one.id === id) - 1];
      if (above !== undefined) expand(above.id);
    }
    restructure(id, (draft) => model.indent(draft, id), here);
  };
  const outdentNode = (id: string, here: FocusTarget) => restructure(id, (draft) => model.outdent(draft, id), here);
  const moveNode = (id: string, direction: -1 | 1, here: FocusTarget) =>
    restructure(id, (draft) => model.moveWithinSiblings(draft, id, direction), here);

  /** 改标题 / 摘要 / 对应时间：写进去（会话那一层把连着打的字攒成一次 PATCH），记一步撤回；连着打的字并成一步（`typing`）。 */
  const changeFields = (id: string, patch: FieldPatch, typing: string | null, focus: FocusTarget | null) => {
    if (blocked()) return;
    const node = model.findNode(present, id);
    if (node === undefined) return;
    const before: FieldPatch = {};
    if (patch.title !== undefined) before.title = node.title;
    if (patch.body !== undefined) before.body = node.body;
    if (patch.timePointId !== undefined) before.timePointId = node.timePointId;
    session.updateNode(id, patch);
    remember({ kind: "fields", id, before, after: patch, focus }, typing);
  };

  /**
   * 删一个节点连同子树。**要墓碑**（`tombstone: true`）：撤回照它原样复原整棵子树、对应正文、时间点。删的那一刻手上那几行记进撤回
   * 那一步——复原成功之后原样放回屏幕（`restorePlanNode`）。
   */
  const deleteNode = (node: PlanNode) => {
    if (blocked()) return;
    const doomed = model.subtreeIds(present, node.id);
    const removed = present.nodes.filter((one) => doomed.has(one.id)).map((one) => ({ ...one, textRefs: one.textRefs.map((ref) => ({ ...ref })) }));
    const tombstone: TombstoneHold = { id: undefined };
    const refused = session.deletePlanNode(node.id, {
      tombstone: true,
      onTombstone: (id) => {
        tombstone.id = id;
      },
    });
    if (refused !== undefined) {
      say(refused.why);
      return;
    }
    remember({ kind: "delete", root: { ...node }, removed, tombstone, focus: { id: node.id, field: "title", caret: "end" } });
    say(`删掉了「${node.title.trim() || "未命名节点"}」。⌘Z 撤回。`);
    keepKeyboard();
  };

  /** 撤回 / 重做那一步，发反向（或原样）的真写入。交回一句「做不了」的理由，或者 `undefined`。 */
  const replay = (step: UndoStep, direction: "undo" | "redo"): WriteRefusal | undefined => {
    switch (step.kind) {
      case "create":
        if (direction === "undo") return session.deletePlanNode(step.node.id);
        session.insertPlanNode(step.node.lineId, step.node.parentId, step.node.position, step.node.id, step.node.title);
        return undefined;
      case "fields":
        if (model.findNode(present, step.id) === undefined) return refusal("这条计划节点已经不在了");
        session.updateNode(step.id, direction === "undo" ? step.before : step.after);
        return undefined;
      case "move":
        return relocate(step.id, direction === "undo" ? step.before : step.after);
      case "delete": {
        if (direction === "undo") {
          // 删除那一笔没存上、回滚了：节点本来就还在，没有东西要复原。
          if (model.findNode(present, step.root.id) !== undefined) return refusal("那次删除没有存上，节点还在。");
          const hold = step.tombstone;
          session.restorePlanNode(() => hold.id ?? null, step.removed, (outcome, detail) => {
            // 后端那句是人话（「复原不了：它原来那一组兄弟的次序变过了」）；没带话才用这一句顶上。
            if (outcome === "modified") say(detail || "删掉之后这一块又被改过，没法原样撤回。");
          });
          return undefined;
        }
        // 重做一次删除：再删、换一张新墓碑（下一次撤回照新的这张复原）。
        step.tombstone.id = undefined;
        return session.deletePlanNode(step.root.id, {
          tombstone: true,
          onTombstone: (id) => {
            step.tombstone.id = id;
          },
        });
      }
    }
  };

  const travel = (direction: "undo" | "redo") => {
    if (blocked()) return;
    const taken = direction === "undo" ? takeUndo(undoRef.current) : takeRedo(undoRef.current);
    if (taken === null) {
      say(direction === "undo" ? "没有可以撤回的了。" : "没有可以重做的了。");
      return;
    }
    setUndo(taken.state);
    const refused = replay(taken.step, direction);
    if (refused !== undefined) {
      say(refused.why);
      return;
    }
    const step = taken.step;
    if (direction === "redo" && step.kind === "create") requestFocus({ id: step.node.id, field: "title", caret: 0 });
    else if (step.focus !== null && !(direction === "redo" && step.kind === "delete")) requestFocus(step.focus);
    else keepKeyboard();
  };

  const neighbour = (id: string, direction: -1 | 1): model.OutlineRow | undefined => {
    const at = flat.findIndex((row) => row.node.id === id);
    return at < 0 ? undefined : flat[at + direction];
  };

  /** 退出编辑：焦点交给这一行本身（不是交给整页），键盘还在大纲里，⌘Z 还归大纲。 */
  const leaveEditing = (id: string, field: HTMLElement) => {
    const row = treeRef.current?.querySelector<HTMLElement>(`[data-outline-row="${id}"]`);
    if (row !== null && row !== undefined) row.focus({ preventScroll: true });
    else field.blur();
  };

  const onTitleKey = (row: model.OutlineRow, event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (imeComposing(event)) return;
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
      if (blocked()) return;
      const refused = model.backspaceRefusal(present, id);
      if (refused !== null) {
        say(model.refusalText(refused));
        return;
      }
      const before = neighbour(id, -1);
      const after = neighbour(id, 1);
      const landing = before ?? after;
      deleteNode(row.node);
      if (landing !== undefined) requestFocus({ id: landing.node.id, field: "title", caret: before !== undefined ? "end" : 0 });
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
      leaveEditing(id, field);
    }
  };

  const onSummaryKey = (row: model.OutlineRow, event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (imeComposing(event)) return;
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
      leaveEditing(id, field);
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
    select,
    toggle: (id) =>
      setFold((current) => {
        const nodes = new Set(current.nodes);
        if (nodes.has(id)) nodes.delete(id);
        else nodes.add(id);
        return { ...current, nodes };
      }),
    onTitleChange: (id, value) => changeFields(id, { title: value }, `title:${id}`, { id, field: "title", caret: "end" }),
    onSummaryChange: (id, value) => changeFields(id, { body: value }, `body:${id}`, { id, field: "body", caret: "end" }),
    onTitleKey,
    onSummaryKey,
    openSummary: (id) => {
      select(id);
      requestFocus({ id, field: "body", caret: "end" });
    },
    endTyping: () => {
      if (undoRef.current.typing !== null) setUndo(endTyping(undoRef.current));
    },
    dragId: drag?.id ?? null,
    caretNodeId,
    locked,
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
      changeFields(
        nodeId,
        patch,
        // 和大纲里那两格分开记：在大纲里打完字又到详情栏改，是两步，不是一段。对应时间是点一下选的，不并。
        patch.title !== undefined ? `details-title:${nodeId}` : patch.body !== undefined ? `details-body:${nodeId}` : null,
        null,
      ),
    addTextRef: (nodeId, span) => {
      if (blocked()) return;
      session.addTextRef(nodeId, span);
    },
    updateTextRef: (nodeId, refId, patch) => {
      if (blocked()) return;
      session.updateTextRef(nodeId, refId, patch);
    },
    removeTextRef: (nodeId, refId) => {
      if (blocked()) return;
      const refused = session.removeTextRef(nodeId, refId);
      if (refused !== undefined) say(refused.why);
    },
  };
  /**
   * 工具栏那颗红色「删除」和详情栏那颗「删除」走这一条（作者 10-06）：**非空先问**（`deleteImpact`），空节点直接删。问用应用里的确认框
   * （`ConfirmDeleteDialog`），不用 `window.confirm`——那个框截不到图、还会卡住浏览器自查。
   */
  const requestDelete = (node: PlanNode) => {
    if (blocked()) return;
    const impact = model.deleteImpact(present, node.id);
    if (impact === null) return;
    if (!impact.nonEmpty) {
      deleteNode(node);
      return;
    }
    setConfirming({ node, descendants: impact.descendants });
  };
  /** 删线照原来那一页：先问后端这一刀带走多少（预检），拿到数再摆确认（`confirmDeleteLine`）。不进大纲的撤回。 */
  const deleteLine = (line: StoryLine) => {
    if (blocked()) return;
    void session.deleteStoryLine(line.id, (impact) => confirmDeleteLine(line.title, impact)).then((done) => {
      if (done === true && lineFilter === line.id) setLineFilter(null);
    });
  };
  const createLine = (title: string) => {
    if (blocked()) return;
    setLineFilter(session.createStoryLine(title));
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

  /**
   * ⌘Z / ⇧⌘Z / ⌘Y：焦点在大纲这一块里（行、工具栏、详情栏）时归大纲。标题、摘要那两个框自己先接了（`onTitleKey` / `onSummaryKey`）；
   * 搜索框留给它自己的撤回。别处（正文、协作框）不经过这里，不抢。
   */
  const onPaneKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || imeComposing(event)) return;
    if (event.target instanceof HTMLInputElement && event.target.type === "search") return;
    if (!isMod(event) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "z") {
      event.preventDefault();
      travel(event.shiftKey ? "redo" : "undo");
    } else if (key === "y") {
      event.preventDefault();
      travel("redo");
    }
  };

  /*
    拖动（作者 10-06：「移动 / 缩进 / 提级 / 移动+缩进 / 移动+提级都有可能」）。

    按住左边圆点（`startDrag`）。指针动过起步那几像素才算拖，不然就是点一下（选中）。拖的时候每次指针动、每帧自动滚之后都重算落点
    （`measure`）：竖向看指针落在哪两行之间（行的中线为界），横向看「这一行的左缘」被拖到了哪——每往右一格（`INDENT`）深一层，往左一格
    浅一层，再夹进 `planDrop` 给的上下限里。被拖的那一棵从行里扣掉再算，拖进自己子孙这件事在这里就到不了。

    「全部」视图里看指针在哪条线的那一块里（离得最近的那一块）——能跨线拖，整棵子树换到那条线上（`movePlanNode`）。收着的线不当落点。

    松手挪一次（一次撤回）；Esc、指针被系统收走都是取消，什么都不动。用的是 pointer 事件 + 窗口上的监听，不用 HTML 拖放：那一套在
    Chrome 里拖完松手不派 click、拖影也画不了插入线。贴边自动滚和拖节拍是同一份（`dragAutoScroll.ts`）。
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
    live?.stopScroll?.();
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
    if (blocked()) return;
    const before = model.placementOf(present, live.id);
    if (before === null || model.samePlacement(before, plan)) return;
    // 落进一个收着的节点底下、或一条收着的线里：摊开，落下去的那一行得看得见。
    if (plan.parentId !== null) expand(plan.parentId);
    expandLine(plan.lineId);
    if (moveAndRemember(live.id, plan, null)) {
      select(live.id);
      if (before.lineId !== plan.lineId) {
        say(`挪到了「${present.lines.find((line) => line.id === plan.lineId)?.title ?? "另一条线"}」。⌘Z 撤回。`);
      }
    }
    keepKeyboard();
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
        const container = treeRef.current;
        if (container !== null) {
          /*
            贴边自动滚（和拖节拍同一份，`dragAutoScroll.ts`）：看得见的下沿按底下那条协作栏上面那一道算（`--collab-dock-space`）；
            每滚一帧按滚完的位置重算落点。
          */
          live.stopScroll = startAutoScroll({
            container,
            viewport: () => {
              const box = container.getBoundingClientRect();
              const dock = Number.parseFloat(getComputedStyle(container).getPropertyValue("--collab-dock-space")) || 0;
              return { top: box.top, bottom: box.bottom - dock };
            },
            pointer: () => (dragLive.current === null ? null : { x: dragLive.current.x, y: dragLive.current.y }),
            onEdgeFrame: () => dragFns.current.refreshDrag(),
          });
        }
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
    if (locked) {
      say(OUTLINE_LOCKED);
      return;
    }
    const rowLeft = event.currentTarget.closest<HTMLElement>("[data-outline-row]")?.getBoundingClientRect().left ?? event.clientX;
    dragLive.current = {
      id: row.node.id,
      startX: event.clientX,
      startY: event.clientY,
      grabOffsetX: event.clientX - rowLeft,
      started: false,
      x: event.clientX,
      y: event.clientY,
      stopScroll: null,
    };
    select(row.node.id);
    const on = dragListeners.current;
    window.addEventListener("pointermove", on.move);
    window.addEventListener("pointerup", on.up);
    window.addEventListener("pointercancel", on.cancel);
    window.addEventListener("keydown", on.key, true);
  };
  useEffect(() => () => {
    if (dragLive.current !== null) dragFns.current.finishDrag(false);
  }, []);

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
              session.setLineId(line.id);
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

  /*
    一条故事线都没有：中间不画大纲、工具栏，右边的节点详情也不画，整块只有一句话说下一步（作者 2026-10-04：「没有添加故事线的时候，不要
    显示中间的故事线层次，会让人困惑」，原来那一页定的，照旧）。建出第一条线，这一块当场换成大纲。
  */
  const pane = lines.length === 0 ? (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[#f8f5f0] px-4 pt-4 pb-[calc(1.25rem+var(--collab-dock-space,0px))] @min-[480px]:px-6 @min-[480px]:pt-5">
      <p className="max-w-[520px] rounded-2xl border border-dashed border-[#d8cfc4] bg-white/55 px-5 py-4 text-[13px] leading-6 text-[#8a7f74]">{NO_STORY_LINES_YET}</p>
    </div>
  ) : (
    <div
      onKeyDown={onPaneKey}
      className="flex min-h-0 flex-1 flex-col @min-[700px]:grid @min-[700px]:grid-cols-[minmax(0,1fr)_348px] @min-[700px]:grid-rows-[minmax(0,1fr)]"
    >
      <main className="@container/outline flex max-h-[60%] min-h-0 min-w-0 shrink-0 flex-col border-b border-[#e0d7ce] bg-[#f8f5f0] @min-[700px]:max-h-none @min-[700px]:border-r @min-[700px]:border-b-0">
        <Toolbar
          canEdit={selectedNode !== undefined}
          canUndo={undoSlot.state.past.length > 0}
          canRedo={undoSlot.state.future.length > 0}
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
          tabIndex={-1}
          className="relative min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-[calc(2.5rem+var(--collab-dock-space,0px))] outline-none @min-[480px]/outline:px-7"
        >
          {(
            <div className="mx-auto max-w-[880px]">
              {shownLines.map((line) => {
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
            className={`pointer-events-none fixed ${LAYER.drag} flex max-w-[260px] items-center gap-2 rounded-xl bg-[#fffaf0]/95 px-3 py-1.5 text-[13px] text-[#403a35] shadow-[0_10px_26px_rgba(73,58,43,0.18)] ring-1 ring-[#d9b77a]/70`}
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
