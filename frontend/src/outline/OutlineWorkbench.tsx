import { REDO_KEYS, UNDO_KEYS, keysLabel } from "../shortcuts";
import { deleteWithUndo, deleteWithUndoAsync } from "../history/deleteUndo";
import { useRemembered, useRestorePageScroll } from "../pageMemory";
import { failedLine } from "../failureReason";
import {
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { restoreDeletionBatch, type StoryLineDeleteImpact } from "../api/writes";
import { batchLabel, type DeletionItem } from "../deleteMany";
import { actionFailedLine } from "../history/versions";
import { blockedBefore, settleBeforeLeaving } from "../packages/library";
import { DIFF_SIDE, markClass } from "../diff";
import { startAutoScroll } from "../dragAutoScroll";
import { ulid } from "../ids";
import { imeComposing } from "../ime";
import { chapterHeading, chapterLabel, derivedTextRefs, derivedTimeRange, nodeNumber, planNodeAtCaret, timeTitle } from "../model";
import { liveLockLead } from "../liveMode";
import { useLiveLock, useSession, type WriteRefusal } from "../session";
import { elsewhereStep } from "../bookReadOnly";
import { useDataColor } from "../theme/dataColor";
import type { FieldDef, FieldValue, NarrativeSpan, PlanNode, StoryLine, TextRef, Work } from "../types";
import { emptyValue } from "../fieldTemplates";
import { useFieldSizingFallback } from "../fieldSizingFallback";
import { LAYER } from "../layers";
import { landOn } from "../landing";
import { ghostsAfter, liveShadowOf, liveValueMarkOf, type LiveFaint, type LiveGhost, type LiveLayer, type LiveRowMark, type LiveShadow } from "../liveShadow";
import { Caret, Glyph } from "../ui";
import { LockButton, LockToggle, lockLookOf } from "../variants/LockToggle";
import { ChapterNameField } from "../variants/NameField";
import { RowMenu, useRowMenu } from "../variants/RowMenu";
import { useStructureEdits } from "../variants/structureEdits";
import { claimUndoKey, runLatestUndo, useWorldUndo } from "../variants/worldUndo";
import { lockKey } from "../locks";
import { lockStateOf, type LockTarget } from "../lockTouches";
import { lockViewOf, type LockView } from "../lockView";
import { ConfirmDeleteDialog } from "../variants/ConfirmDeleteDialog";
import { SelectBar, SelectBox, SelectToggle, useBatchDelete, useListSelection } from "../variants/listSelection";
import { liveAddedWord, LiveGhostCapsule, liveGhostTone, LiveHit, LiveName, liveMarkClass, liveMarkLabel, LiveValuePreviewOf, useLiveRecalled, type LivePreviewSide } from "../variants/liveShadowUi";
import { useShownDiffView } from "../variants/DiffViewPicker";
import { NewStoryLineField, NO_STORY_LINES_YET } from "../variants/Onboarding";
import { firstChar, type StripItem, type StripList } from "../tabs/ListStrip";
import { RAIL_SCROLL_END, useRailInStrip } from "../variants/LeftRail";
import { LIST_ROW, LIST_ROW_MARK, LIST_ROW_META, LIST_ROW_NAME, LIST_ROW_OFF, LIST_ROW_ON, ListAction, ListDot, ListHead, ListNote, ListSearch, ListSection } from "../variants/ListSkeleton";
import { cameraOf, liveMoveOf, liveNodeAddOf, liveNodeFieldsChange, liveRefsChange, moveTagText, type LiveMove } from "./liveOutline";
import { CUSTOM_TEMPLATE, templateFieldsWords, templateTitle } from "../changeList";
import { LineSettingsLive } from "./LineSettingsLive";
import { DERIVED, REFS_TAG, TIME_TAG } from "./look";
import { NodeFieldTags, type NodeFieldsChange } from "./NodeFieldTags";
import { OutlineDetails, ProposedNodeDetails } from "./OutlineDetails";
import { createPickStore, landingAfterBatch, outlineBatchPrompt, usePick, type PickStore } from "./outlineBatch";
import * as model from "./outlineModel";
import { StoryLineSettings } from "./StoryLineSettings";
import { StorySplit } from "./StorySplit";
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
  /**
   * 改节点的几格字段值（C2 B 步）：`{字段 id: 值}`，空值清掉那一格（`session.setNodeFieldValues`，按线的模板校验）。进大纲的撤回：任意值
   * 是打字，同一格连着打的并成一步；单选 / 多选点一下一步。
   */
  setFieldValues: (nodeId: string, changes: Record<string, FieldValue>) => void;
};

/**
 * 左栏和右边那一块交给外面摆（故事计划页那一层管换位置、挤窄那一套，`VariantA` 的 `PlanWorkbench`）。`strip`：侧栏收着时竖条那一份条目清单（作者 11-21，
 * 单子 order-sidebar-strip），外面递给那一颗 `LeftRail`；不在竖条里时是 `undefined`。
 */
export type OutlineFrame = (parts: { rail: ReactNode; pane: ReactNode; strip?: StripList }) => ReactNode;

/** 竖条里「全部」那一条的键（线的 id 不会是它）。 */
const STRIP_ALL_LINES = "strip:all-lines";

const defaultFrame: OutlineFrame = ({ rail, pane }) => (
  <div className="grid h-full min-h-0 grid-cols-[232px_minmax(0,1fr)] overflow-hidden">
    <aside aria-label="故事线" className="min-h-0 overflow-y-auto border-r border-(color:--c-ded5cb) bg-(color:--c-f4f0ea) px-4 pt-5">
      {rail}
    </aside>
    <div className="flex min-h-0 min-w-0 flex-col">{pane}</div>
  </div>
);

/** 每一层往里缩多少：三角那一格 16 + 圆点那一格 18 = 34，再减一点让引导线正好落在上一层圆点的正下方。 */
const INDENT = 26;

/** 层越深字越轻：字号、字重、颜色一起往下走，第 4 层以后不再变。 */
const TITLE_TONE = [
  "text-[16px] font-semibold text-(color:--c-2f2925)",
  "text-[15px] font-medium text-(color:--c-463e37)",
  "text-[14.5px] font-normal text-(color:--c-5b524a)",
  "text-[14px] font-normal text-(color:--c-6d635a)",
];
// 按层级那四档（默认主题对比度单 CONTRAST，11-25）：~~a3907c / b0a091 / bbad9f / c4b8ab 一档比一档淡~~——后三档对窗口底都不到 3:1，到 3:1 最浅也得 8d8277，
// 三档并成一档；层级照旧看得出（序号本身写成「1.1」「1.1.1」）。第一档还是琥珀、加粗。
const NUMBER_TONE = ["font-semibold text-(color:--c-a0866a)", "text-(color:--c-8d8277)", "text-(color:--c-8d8277)", "text-(color:--c-8d8277)"];
const BULLET_SIZE = [8, 7, 6, 6];
const toneAt = <T,>(list: readonly T[], depth: number): T => list[Math.min(depth, list.length - 1)];

/*
  节点那一行编号后面那一截：**标题先排，小标签跟在后面、靠右**（作者 10-21：「故事线节点的标题应该占满第一行，仅在确保第一行能放下的情况下，
  右侧再显示tag标签。tag标签显示不完的话，可以在第二行、第三行继续右对齐显示标签进行接续。节点标题超过一行的话，折行到第二行。」）。
  那一截是一个折行的 flex（`HEAD_ROW`），标题第一个、小标签一枚一枚跟在后面：

  - 标题那一格就是字那么宽（`TITLE_CELL`：`max-w-full` 夹住、`shrink-0` 不被挤）：比一行短，它自己那么宽，第一行剩下的地方给小标签；比一行长，
    它占满一整行、自己折到第二行、第三行，小标签全排到它下面一行起。
  - 小标签一枚一枚是这一截的格子：第一行放得下的跟在标题后面，放不下的一枚一枚折到下一行（不是整组一起折）。整截 `justify-end`：小标签每一行都
    靠右；标题 `mr-auto` 吃掉第一行中间那段空，自己留在左边。
  - 每一枚上下各 3px（`TAG_SLOT`）：一枚连上下一共 24px，同标题一行高——第一行和标题对在同一行（照旧是在标题那一行里居中），折下去的每一行
    也是这个行距。

  ~~标题 `flex-1`，后面几组小标签 `shrink-0`、各自最多四成（`max-w-[40%]`）/ 四成多一点（`max-w-[46%]`）~~：小标签一多，标题只剩一成多宽，
  一个标题折成五行（作者 10-21 的截图）。整组的那两个上限跟着整组一起拆了，每一枚自己的上限（任意值那一枚 9 个字宽）、截断、悬停看全照旧；
  时间、对应正文那两枚自己没有上限，最宽一整行，再长截断加省略号。
*/
const HEAD_ROW = "flex min-w-0 flex-1 flex-wrap items-start justify-end gap-x-1.5";
const TITLE_CELL = "mr-auto min-w-0 max-w-full shrink-0";
const TAG_SLOT = "my-[3px] max-w-full";

/** 线抬头右边「＋ 在末尾添节点」「×」：平时透明，指到这一行（或键盘走到它）才出来。设置那颗齿轮不在里面，一直显示（作者 10-21）。 */
const LINE_ACTION_HOVER = "opacity-0 focus-visible:opacity-100 group-hover/line:opacity-100";

/**
 * 线抬头那枚节点模板小签上的字（作者 10-21「模板还有字段在前端无法修改」——入口找不到）：同某个预设逐字一样写预设名（「情绪折线」），别的写
 * 「自定义模板 · N 个字段」，没模板写「＋ 节点模板」（点开去加）。认预设的办法同新线绿影那一句（`templateTitle`）。
 */
export function lineTemplateWords(fields: readonly FieldDef[]): string {
  const name = templateTitle(fields);
  if (name === null) return "＋ 节点模板";
  return name === CUSTOM_TEMPLATE ? `${CUSTOM_TEMPLATE} · ${fields.length} 个字段` : name;
}

const isMod =(event: KeyboardEvent) => event.metaKey || event.ctrlKey;

/** 一行文字在不在第一行 / 最后一行：标题一般就一行，折了行时 ↑↓ 先在框里走，走到头再跳行。 */
function caretOnEdgeLine(field: HTMLTextAreaElement, edge: "first" | "last"): boolean {
  const lineHeight = Number.parseFloat(getComputedStyle(field).lineHeight) || 24;
  if (field.scrollHeight <= lineHeight * 1.5) return true;
  return edge === "first" ? field.selectionStart === 0 : field.selectionEnd === field.value.length;
}

type Show = { summary: boolean; time: boolean; refs: boolean };

type RowContext = {
  work: Work;
  /**
   * 正看着的是不是一条已处理的卡当时的改动（`useLiveRecalled`）。**由大纲那一层读一次递下来**（EXP-BATCH4 单 20 · B3）：~~每一行自己
   * `useLiveRecalled()`~~——那是订阅整个会话，作者每打一个字会话就换一份，1,500 行跟着全重画，行上的 `memo` 形同虚设（真浏览器采样：
   * 打 5 个字，行那一层 2 秒）。
   */
  recalled: boolean;
  /**
   * 这一行那颗锁（同 `LockToggle` 画的那一颗）：样子（`lockViewOf`）、看历史修改时按不下去那一句、点一下。**由大纲那一层递下来**（EXP-BATCH4 单 20 · B3）：
   * ~~每一行一颗 `LockToggle`~~——它订阅整个会话，1,500 颗跟着作者每打一个字、每一次「保存中 / 已保存」全画一遍（真浏览器采样里打字卡那几拍的大头）。
   * 锁、点了还没落定的那几把、这一句换了，`rowCtx` 跟着换、行全画。
   */
  /**
   * 摘要预览那一格画 diff 用的（`LiveValuePreviewOf`）：live 那几层、改得碎的句子留哪一版。**由大纲那一层读一次递下来**（EXP-BATCH2 单 5 · M4，
   * 接单 20 B3）：~~每一行一格 `LiveValuePreview`~~——它订阅整个会话，1,500 格跟着作者每打一个字全画一遍。
   */
  layers: readonly LiveLayer[];
  previewSide: LivePreviewSide;
  lockView: (target: LockTarget) => LockView;
  lockBlocked: string | null;
  toggleLock: (target: LockTarget) => void;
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
  /** live mode 那一组兄弟的影子（`liveShadowOf`，按线 + 上级认组）。没在 live 时是空的。 */
  shadowOf: (lineId: string, parentId: string | null) => LiveShadow;
  /** 整格换一份那一类（改摘要，`plan.node.body`）在这一行上的记号。 */
  valueMark: (id: string) => (LiveRowMark & LiveFaint) | undefined;
  /** 这个节点「对应正文」那枚小签的「旧 → 新」（`plan.node.ref.*`）。 */
  refsChange: (node: PlanNode) => { before: string; after: string; faint: boolean } | null;
  /** 这条线的节点模板（C2 B 步）：那一行的字段小标签（`NodeFieldTags`）按它画；没有模板是空表，整块不画。 */
  lineFields: (lineId: string) => FieldDef[];
  /** live 里这一行正亮着的「改字段值」（`plan.node.fields` 的 `values`）：小标签画旧的划掉、新的绿。没在 live、没改值是 null。 */
  fieldsChange: (node: PlanNode) => NodeFieldsChange | null;
  /** live 里要把这个节点挪到哪（`plan.node.move`，作者 10-07）：原来那一行压淡、挂一枚小签说去哪。 */
  moveOf: (id: string) => LiveMove | null;
  /** 这个节点底下一共几个节点（不含它自己）：挪来的那一行绿影说「连同 N 个子节点」。 */
  descendantsOf: (id: string) => number;
  startDrag: (row: model.OutlineRow, event: ReactPointerEvent<HTMLElement>) => void;
  /**
   * 行尾那颗 ×（BATCHDELETE 第 1 步）：同工具栏红色「删除」、详情栏「删除」那一条（`requestDelete`：非空先问、同一个确认框、同一个撤回栈）。经 `rowActs` 递
   * （同上面那几只手）：引用不换，`rowCtx` 不跟着它换，1,500 行的 `memo` 照旧挡得住（`OutlineWorkbench.tsx` 里那条打字卡的注释）。
   */
  requestDelete: (node: PlanNode) => void;
  /** 多选开着时每一行勾没勾（BATCHDELETE 第 4 步 4c，`outlineBatch.ts`）：一行按自己的 id 读，勾一下只重画那几行。 */
  picks: PickStore;
  /** 行前那个勾（`useListSelection.pick`）：Shift 点勾上一段（照大纲里摊开的先后）。 */
  pick: (id: string, checked: boolean, shift: boolean) => void;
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
  return { text: refsShortText(work, refs.spans) ?? (names.length > 1 ? `${names[0]} 等 ${names.length} 处` : names[0]), full: names.join("、"), derived: refs.derived };
}

/**
 * 对应正文那一枚写短（通读清单 12-22 第 18 条，单子 UIPOLISH 5）：只写章号「第 1–45 章」，悬停（`title`，`refsTag` 的 `full`）看章名。
 * ~~「第1章 空座位与夜班收银台 – 第45章 只是暂住」~~：长章名一枚就占满一行。几处写成「第 1–3、7 章」，多过三处只写头一处「第 1–3 章 等 5 处」。
 * 有一章认不出号（已失效的章、不在叙事次序里）交回 `null`，照旧写章名。
 */
export function refsShortText(work: Work, spans: readonly NarrativeSpan[]): string | null {
  const numbers = spans.map((span) => {
    const from = chapterHeading(work, span.from.chapterId).number;
    const to = chapterHeading(work, span.to.chapterId).number;
    if (from === "" || to === "") return null;
    return from === to ? from : `${from}–${to}`;
  });
  if (numbers.some((one) => one === null)) return null;
  if (numbers.length > 3) return `第 ${numbers[0]} 章 等 ${numbers.length} 处`;
  return `第 ${numbers.join("、")} 章`;
}

/** 子树跟着一起删的那几行（删的是它们的上级，`plan.node.remove` 连子树）：淡红，比删的那一行本身浅一档。是旧版那一侧（`DIFF_SIDE.removed`）。 */
const CASCADE_TONE = `${DIFF_SIDE.removed} bg-(color:--c-f6e0e0)/45`;

/** 行尾那一句短话（「要删掉」「挪走」「改动」），样子同原来节点树那一行。 */
function LiveLabel({ text }: { text: string }) {
  return <span data-live-label="" className={`${TAG_SLOT} shrink-0 self-center rounded bg-white/70 px-1.5 text-[11px] leading-[18px] text-(color:--c-7c6f63)`}>{text}</span>;
}

/**
 * live mode 的一行绿影：新添的那一个、挪来的那一个落在这里（`liveShadowOf` 的 `ghosts`）。缩进、圆点的位置和真行一样，圆点换成绿色空心圈；
 * **不是一行真的记录**——不可编辑、不可拖、没有任何写入口（同 `LiveGhostRow`，采纳了才算数）。正看着的那一条带 `data-live-current`（镜头
 * 滚到它）。
 *
 * `selected`：右边节点详情正画着的就是它（live 停在新添它的那一条，落点选中的是它铸好的 id，作者 10-15）——虚线框换成实线、里面再描一圈，
 * 和详情对得上。底色仍是绿的（它是一行新添的，不换成真行选中那一种黄）。挂 `data-live-selected`。
 */
function OutlineGhost({
  ghost,
  depth,
  below = 0,
  fields = [],
  selected = false,
}: {
  ghost: LiveGhost & LiveFaint;
  depth: number;
  below?: number;
  /** 它那条线的节点模板（C2 B 步）：新添的那一个带着字段值（`ghost.values`）就照真行的样子画小标签。待定新线是那条提议里的模板。 */
  fields?: readonly FieldDef[];
  selected?: boolean;
}) {
  const recalled = useLiveRecalled();
  const tone = selected
    ? `${DIFF_SIDE.added} border-solid border-(color:--c-5f9d72) bg-(color:--c-dff0e2) shadow-[inset_0_0_0_1px_var(--c-r63-138-88-0_35)]`
    : `border-dashed ${liveGhostTone(ghost.faint)}`;
  /*
    缩进照**它落进的那一层**（作者 10-07：「缩进照目标层级」）：绿影画在目标那一组里（`liveShadowOf` 按线 + 上级认组），外面那几层
    `role="group"` 的左内边距就是它的缩进——和那一层的真行一模一样。`data-depth` 只是把这一层报出来给测试认。
  */
  return (
    <LiveHit ghost={ghost.title} className={`my-0.5 flex w-full items-start rounded-lg border ${tone} pr-2 text-(color:--c-2f6b41)`}>
      <span
        data-live-current={ghost.faint ? undefined : ""}
        data-live-selected={selected ? "" : undefined}
        data-depth={depth}
        className="flex min-w-0 flex-1 items-start"
      >
        <span aria-hidden="true" className="w-4 shrink-0" />
        <span aria-hidden="true" data-ghost-bullet="" className="grid h-7 w-[18px] shrink-0 place-items-center">
          <span className="block h-[9px] w-[9px] rounded-full border-[1.5px] border-(color:--c-3f8a58)" />
        </span>
        {/*
          同真行那一截（`HEAD_ROW`，作者 10-21）：标题先排、长了折行，小标签跟在后面靠右、放不下一枚一枚往下折。~~标题 `flex-1 truncate`
          截成一行、字段小标签最多占四成~~。
        */}
        <span data-ghost-head="" className={`ml-1.5 py-0.5 ${HEAD_ROW}`}>
          <span className={`${TITLE_CELL} whitespace-pre-wrap break-words text-[14.5px] leading-6`}>{ghost.title || "未命名节点"}</span>
          {/* 新添的那一个带的字段值（C2 B 步）：同真行那一排小标签（`NodeFieldTags`），紧跟在标题后面。 */}
          {ghost.values !== undefined && <NodeFieldTags fields={fields} values={ghost.values} spread tagClassName={TAG_SLOT} />}
          {/* 挪来的那一个带着整棵子树一起来（`movePlanNode` 连子树挪）：说一句带了几个，不在这一处一行一行摆出来。 */}
          {ghost.moved && below > 0 && <span className={`${TAG_SLOT} shrink-0 text-[12px] leading-[18px] opacity-80`}>连同 {below} 个子节点</span>}
          <span className={`${TAG_SLOT} shrink-0 rounded bg-white/70 px-1.5 text-[11px] leading-[18px]`}>{ghost.moved ? "挪到这里" : liveAddedWord(recalled)}</span>
        </span>
      </span>
    </LiveHit>
  );
}

/**
 * 一行绿影，连同挂在它身上的那几行（C1 1.2）：同一轮里新节点挂在待定的新节点底下、排在它后面时，那几行的组和「排在谁后面」说的是
 * 这一行的 `newId`——书里没有这一行，真行那一头问不到，只有这里接着往下摆。底下那一组照真行的样子包一层 `role="group"`（缩进照目标
 * 层级，作者 10-07），后面那几行摆在同一层。没有 `newId` 的（挪来的那一行）就是原来那一行绿影。
 */
function GhostBranch({
  ghost,
  lineId,
  parentId,
  depth,
  below = 0,
  fields,
}: {
  ghost: LiveGhost & LiveFaint;
  lineId: string;
  parentId: string | null;
  depth: number;
  below?: number;
  /**
   * 这条线的节点模板（C2 B 步）。不给就是书里那条线的（`ctx.lineFields`）；挂在待定新线上的那几行由 `GhostLineSection` 给那条
   * `story_line.add` 提议里的模板——那条线还不在书里，`ctx.lineFields` 查不到。往下那几行原样接着递。
   */
  fields?: readonly FieldDef[];
}) {
  const ctx = useRowCtx();
  const id = ghost.newId;
  const template = fields ?? ctx.lineFields(lineId);
  // 一条链最深也就几层；防的是后端哪天给出一个绕成圈的形状，这里不跟着无限往下摆。
  const children = id === undefined || depth > 32 ? [] : ghostsAfter(ctx.shadowOf(lineId, id), null);
  const next = id === undefined || depth > 32 ? [] : ghostsAfter(ctx.shadowOf(lineId, parentId), id);
  return (
    <>
      <OutlineGhost ghost={ghost} depth={depth} below={below} fields={template} selected={id !== undefined && !ghost.faint && id === ctx.selectedId} />
      {id !== undefined && children.length > 0 && (
        <div role="group" data-ghost-group={id} className="relative" style={{ paddingLeft: INDENT }}>
          <span aria-hidden="true" className="pointer-events-none absolute bottom-1.5 top-0 w-px bg-(color:--c-cfe3d5)" style={{ left: 24.5 }} />
          {children.map((child, at) => (
            <GhostBranch key={`in-${at}`} ghost={child} lineId={lineId} parentId={id} depth={depth + 1} fields={template} />
          ))}
        </div>
      )}
      {next.map((sibling, at) => (
        <GhostBranch key={`next-${at}`} ghost={sibling} lineId={lineId} parentId={parentId} depth={depth} fields={template} />
      ))}
    </>
  );
}

/**
 * 新添的一条故事线在大纲里那一块（C1 1.2）：同一轮里新节点就挂在这条还没采纳的线上，线那一栏只有一颗绿影胶囊，节点没地方摆。
 * 照分组时真线那一块的样子：抬头（颜色、线名、「提议新增」）罩一层绿影，底下是挂在它上面的那几行绿影（`GhostBranch`）。不可编辑、
 * 不可拖、没有任何写入口——采纳了才算数。
 */
function GhostLineSection({ ghost }: { ghost: LiveGhost & LiveFaint & { newId: string } }) {
  const ctx = useRowCtx();
  const recalled = useLiveRecalled();
  const tone = liveGhostTone(ghost.faint);
  const nodes = ghostsAfter(ctx.shadowOf(ghost.newId, null), null);
  /*
    这条新线带的节点模板、作用描述（C2 B 步，`story_line.add` 的 `fields` / `description`）：模板和某个预设逐字一样就写预设名（「情绪折线」），
    不一样写「自定义模板」+ 字段名；有作用描述也摆上（抬头底下一行，长了截断、悬停看全）。挂在它上面的那几行绿影照这份模板画字段小标签。
  */
  const template = ghost.line?.fields ?? [];
  const templateName = templateTitle(template);
  const description = ghost.line?.description ?? "";
  return (
    // 整块是新版那一侧（新线还不在书里）：显示旧版时连同挂在它上面的那几行一起不画。抬头那一行自己带绿底（`liveGhostTone`）。
    <section aria-label={ghost.title} data-ghost-line={ghost.newId} className={`${DIFF_SIDE.after} mb-8`}>
      <LiveHit ghost={ghost.title} className={`mb-1.5 flex w-full flex-col gap-0.5 rounded-lg border border-dashed ${tone} px-2 py-1.5 text-(color:--c-2f6b41)`}>
        <span data-live-current={ghost.faint ? undefined : ""} className="flex w-full min-w-0 items-center gap-2">
          <span aria-hidden="true" className="h-5 w-[5px] shrink-0 rounded-full" style={{ backgroundColor: ghost.color }} />
          <span className="min-w-0 flex-1 truncate font-serif text-[19px]">{ghost.title}</span>
          {templateName !== null && (
            <span
              data-ghost-line-template=""
              title={templateFieldsWords(template) ?? undefined}
              className="min-w-0 max-w-[45%] shrink truncate rounded bg-white/70 px-1.5 text-[11.5px] leading-[18px]"
            >
              {templateName === CUSTOM_TEMPLATE ? `${CUSTOM_TEMPLATE}：${template.map((field) => field.name).join("、")}` : templateName}
            </span>
          )}
          <span className="shrink-0 rounded bg-white/70 px-1.5 text-[11px] leading-[18px]">{liveAddedWord(recalled)}</span>
        </span>
        {description !== "" && (
          <span data-ghost-line-description="" title={description} className="w-full truncate pl-[13px] text-[12.5px] leading-5 opacity-85">
            {description}
          </span>
        )}
      </LiveHit>
      <div data-outline-body={ghost.newId}>
        {nodes.map((node, at) => (
          <GhostBranch key={`root-${at}`} ghost={node} lineId={ghost.newId} parentId={null} depth={0} fields={template} />
        ))}
      </div>
    </section>
  );
}

/**
 * 要挪走的那一行挂的那枚小签：「将挪到 ‹线名› · ‹上级› 下」（`moveTagText`）。**不跟着那一行压淡**——行压淡说的是「它要走了」，这枚
 * 小签说的是「去哪」，得看得清。
 */
function MoveTag({ text, faint }: { text: string; faint: boolean }) {
  return (
    // 「去哪」只在对照里说得通（`DIFF_SIDE.pair`）：显示新版时原位那一行整个不画，显示旧版时它就是一行原样的节点。
    // 外面那一层（`LiveHit`）是标题后面那一截里的一格（`TAG_SLOT`）；`flex` 让里面那枚就是自己那么高，不被行高撑高。
    <LiveHit className={`${DIFF_SIDE.pair} flex ${TAG_SLOT}`}>
      <span
        data-live-move-tag=""
        className={`inline-block shrink-0 self-center rounded px-1.5 text-[11.5px] leading-[18px] ${
          faint ? "bg-(color:--c-dff0e2)/40 text-(color:--c-4f7a5c)" : "bg-(color:--c-dff0e2) text-(color:--c-2f6b41) ring-1 ring-(color:--c-a8cdb4)"
        }`}
      >
        {text}
      </span>
    </LiveHit>
  );
}

/** 时间那枚小签在 live 里的样子（改时间，`plan.node.fields`）：旧的划掉（红）、新的绿；清掉就只有旧的划掉，新添就只有新的。 */
function LiveTimeTag({ change, className }: { change: { before: string; after: string }; className: string }) {
  return (
    <span className={`${TIME_TAG} text-[11.5px] leading-[18px] ${className}`}>
      <Glyph name="clock" className="text-[10px]" />
      <LiveHit>
        <span data-live-time="">
          {change.before !== "" && (
            <span data-diff="removed" className={markClass("removed")}>
              {change.before}
            </span>
          )}
          {change.before !== "" && change.after !== "" && <span aria-hidden="true" className="px-0.5" />}
          {change.after !== "" && (
            <span data-diff="added" className={markClass("added")}>
              {change.after}
            </span>
          )}
        </span>
      </LiveHit>
    </span>
  );
}

/** 对应正文那枚小签在 live 里的样子：改之前那一串划掉（红），→，改之后那一串（绿）。不截断——要看清改成了什么（长过一行就在这一枚里折行）。 */
function LiveRefsTag({ change, className }: { change: { before: string; after: string }; className: string }) {
  return (
    <span className={`${REFS_TAG} whitespace-normal py-0.5 text-[11.5px] leading-[18px] ${className}`}>
      <Glyph name="file" className="shrink-0 text-[10px]" />
      <LiveHit>
        <span data-live-refs-line="">
          <span data-diff="removed" className={markClass("removed")}>{change.before}</span>
          <span aria-hidden="true" data-arrow="" className={`${DIFF_SIDE.pair} px-1 opacity-60`}>→</span>
          <span data-diff="added" className={markClass("added")}>{change.after}</span>
        </span>
      </LiveHit>
    </span>
  );
}

/**
 * 大纲的一行（连同它摊开着的孩子）。照行对象 `memo`（EXP-BATCH4 单 20 · B3）：`model.outlineRows` 对没变的节点交回同一个行对象（`shared`），`RowCtx` 只照画到行上的
 * 那几样换——打一个字只有那一行和它的祖先重画。~~1.5k 行每打一个字全部重画~~（exp 真浏览器量过：每个字 0.4–0.5 秒）。
 *
 * **里面那个函数不许也叫 `OutlineRowView`**（EXP-BATCH2 单 5 · M4 查出来的）：具名函数表达式的名字在它自己的函数体里指的是它自己——底下摆孩子那一句
 * `<OutlineRowView row={child} />` 摆的就成了没 memo 的那一个，改一个带子节点的节点，它整棵子树跟着重画（真浏览器：在一幕的标题上打字，每个字画 41 行）。
 * 叫 `OutlineRowBody`，孩子那一句才是外面这个 memo 的。
 */
const OutlineRowView = memo(function OutlineRowBody({ row, cascade = false }: { row: model.OutlineRow; cascade?: boolean }) {
  const ctx = useRowCtx();
  // 多选开着时这一行勾没勾（BATCHDELETE 第 4 步 4c）；没开是 `null`，行前不画勾。
  const pick = usePick(ctx.picks, row.node.id);
  // 线色是作者给的数据色：深色主题下只调明暗（`theme/dataColor.ts`），只在画的地方换。
  const shownData = useDataColor();
  const recalled = ctx.recalled;
  const { node, depth, number, hasChildren, collapsed, matched, children } = row;
  // 这一行那颗锁（见 `RowContext.lockView`）：对象、点一下都按节点 id 记住，按钮样子没变就不重画（`LockButton` 是 memo 的）。
  const lockTarget = useMemo<LockTarget>(() => ({ kind: "plan_node", id: node.id }), [node.id]);
  const onLock = useCallback(() => ctx.toggleLock(lockTarget), [ctx, lockTarget]);
  const selected = ctx.selectedId === node.id;
  // 画着影子时不开摘要框（打不进字，开着反倒把预览那一行的 diff 盖掉）。
  const editingSummary = ctx.editingSummaryId === node.id && !ctx.locked;
  const color = shownData(ctx.lineColor(node.lineId));
  const bullet = toneAt(BULLET_SIZE, depth);
  /*
    live mode（作者 10-06：「合并前必须补齐 live mode 的对比」）。影子照原来那棵节点树的问法（`liveShadowOf`，按线 + 上级认组）：这一行
    问它自己那一组（`mine`：它自己的记号、排在它后面的绿影），再问它底下那一组（`below`：那一组最前的绿影——那一组没有真行可挂时只有
    这里问得到）。**只画这一行显示的那几格**（作者定过的规矩）：标题、摘要预览（显示摘要时）、对应正文小签（显示对应正文时）；改了却
    没显示的那一格，这一行只靠底色和「改动」说被动了。
  */
  const mine = ctx.shadowOf(node.lineId, node.parentId);
  const below = ctx.shadowOf(node.lineId, node.id);
  const valueMark = ctx.valueMark(node.id);
  const refsChange = ctx.refsChange(node);
  const mark = mine.rows[node.id] ?? valueMark ?? (refsChange === null ? undefined : { of: "changed" as const, fields: [], faint: refsChange.faint });
  const titleDiff = mark?.of === "changed" ? mark.fields.find((one) => one.key === "title") : undefined;
  /*
    标题那一格跟着字长高靠 `field-sizing: content`；不认的浏览器（Firefox 152、Safari 26.2 之前）里它停在一行高、`overflow-hidden`，长标题
    折行后只露第一行——那时用 JS 按 `scrollHeight` 写高度（`useFieldSizingFallback`，认的浏览器里什么都不做）。
  */
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  // 宽也跟着字（`width`）：标题先排，那一格就是字那么宽（`TITLE_CELL`）；不认的浏览器里不写宽，它停在 20 个字宽，短标题把小标签挤到下一行。
  useFieldSizingFallback(titleRef, node.title, { width: true });
  /*
    挪走（作者 10-07，spec「live」）：原来那一行留着、**压淡**，挂一枚小签说去哪（`MoveTag`：「将挪到 ‹线名› · ‹上级› 下」）。~~罩红、
    标题划线、说「挪走」~~——那是删除的样子，挪走的东西一个字没丢，只是换了地方。它底下那一整棵跟着一起挪，跟着一起压淡（不淡红）。
  */
  const move = mark?.of === "removed" && mark.moved ? ctx.moveOf(node.id) : null;
  // 原位压淡的那一行连同它底下那一组是挪走之前的样子（旧版那一侧，`DIFF_SIDE.before`）：显示新版时不画，新位置那一行绿影就是它。
  const fade = move !== null ? `${DIFF_SIDE.before} opacity-45` : "";
  const removing = mark?.of === "removed" && move === null;
  /** 改时间（`plan.node.fields`）：时间那枚小签画旧的划掉、新的绿。 */
  const timeDiff = mark?.of === "changed" ? mark.fields.find((one) => one.key === "timePointId") : undefined;
  const timeLive = timeDiff !== undefined && ctx.show.time;
  const time = ctx.show.time && !timeLive ? timeTag(ctx.work, node) : null;
  /** 它底下那几行跟着淡红：删的是这一行（连子树）、或它的上级。挪走不算——子树跟着它一起挪过去。 */
  const doomed = cascade || (mark?.of === "removed" && !mark.moved);
  /*
    改字段值（C2 B 步，`plan.node.fields` 的 `values`）：那一排字段小标签就在这一行上（线有模板才画），旧的划掉、新的绿画在小标签上——
    这一行显示了这一处改动，不再说「改动」。
  */
  const fieldsChange = ctx.fieldsChange(node);
  const fieldsLive = fieldsChange !== null && ctx.lineFields(node.lineId).length > 0;
  const shownDiff =
    titleDiff !== undefined ||
    timeLive ||
    fieldsLive ||
    (valueMark !== undefined && ctx.show.summary) ||
    (refsChange !== null && ctx.show.refs);
  const label = move !== null ? undefined : liveMarkLabel(mark, recalled) ?? (mark?.of === "changed" && !shownDiff ? "改动" : undefined);
  const refsLive = refsChange !== null && ctx.show.refs;
  const refs = ctx.show.refs && !refsLive ? refsTag(ctx.work, node) : null;
  const headGhosts = collapsed ? [] : ghostsAfter(below, null);
  const ghostBelow = (ghost: LiveGhost) => (ghost.node === undefined ? 0 : ctx.descendantsOf(ghost.node));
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
        data-live-mark={move !== null ? "moved" : mark?.of}
        // 浅的那几层（本轮走过的那几处）：落到改动上时不认它（`landing.ts` 的 `firstLiveMark`）。
        data-live-faint={mark?.faint ? "" : undefined}
        data-live-current={mark !== undefined && !mark.faint ? "" : undefined}
        // 行本身可以拿焦点（不进 Tab 顺序）：点在行上、Esc 退出编辑之后，键盘还在大纲里，⌘Z 归大纲。
        tabIndex={-1}
        aria-current={ctx.caretNodeId === node.id ? "true" : undefined}
        onMouseDown={(event) => {
          // 点在行上（不是点进字里）：选中这个节点，详情栏跟过来；不进编辑。点的是多选那个勾（`SelectBox`，BATCHDELETE 4c）也不选中：勾一项不该换掉详情栏那一个
          // （共用件只拦了按下 / 点击的指针事件，这一行认的是 mousedown——截图里勾第 3 个、详情栏跟着换成了它）。
          if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return;
          ctx.select(node.id);
        }}
        /*
          有 live 记号就只给记号那一套底色（同原来节点树那一行：选中的黄、悬停的底色不叠上来，叠写的话谁赢看样式表里谁在后面——
          10-05 真浏览器量过，挪走的那一行该是红底，量出来是选中的黄）。
        */
        className={`group/row relative isolate flex items-start rounded-lg pr-2 outline-none transition-colors ${
          mark !== undefined
            ? move !== null
              ? DIFF_SIDE.before
              : liveMarkClass(mark)
            : cascade
              ? CASCADE_TONE
              : selected
                ? "bg-(color:--c-fbf0d9) shadow-[inset_0_0_0_1px_var(--c-r214-170-94-0_35)]"
                : ctx.dragId === null
                  ? "hover:bg-(color:--c-f1ebe3)"
                  : ""
        } ${matched ? "" : "opacity-45"}`}
      >
        {/*
          正文光标所在那一段对应的就是这个节点（原来那棵节点树上的那一道，搬过来）：一层浅罩子 + 左边一道竖线。和选中是两件事——选中
          是作者点出来的（琥珀底），这一道说的是「你正写的那一段在这儿」，两者能落在同一行上，所以不动这一行的底色，另画一层。
        */}
        {ctx.caretNodeId === node.id && (
          <>
            <span aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 rounded-lg bg-(color:--c-172c2a)/[0.045]" />
            <span aria-hidden="true" data-testid="caret-rail" className="pointer-events-none absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-(color:--c-172c2a)" />
          </>
        )}
        {/*
          多选开着时行前那个勾（BATCHDELETE 第 4 步 4c，共用件 `SelectBox`）：勾的是这一个节点（删它连同子树，框里写一起删掉几个子节点）；按着 Shift 点勾上一段。
          点它不拖（`SelectBox` 拦了按下和点击）、不选中这一行（这一行的 mousedown 认出点的是勾就不选）。
        */}
        {pick !== null && (
          <SelectBox
            label={`选中「${node.title.trim() || "未命名节点"}」`}
            state={pick}
            onPick={(checked, shift) => ctx.pick(node.id, checked, shift)}
            className="mr-1 mt-[7px]"
          />
        )}
        <button
          type="button"
          tabIndex={-1}
          aria-label={hasChildren ? `${collapsed ? "展开" : "收起"}「${node.title || "未命名节点"}」` : undefined}
          aria-hidden={hasChildren ? undefined : true}
          disabled={!hasChildren || ctx.searching}
          onClick={() => ctx.toggle(node.id)}
          className={`grid h-7 w-4 shrink-0 place-items-center text-(color:--c-8d8277) transition hover:text-(color:--c-7f7266) disabled:cursor-default ${fade}`}
        >
          {hasChildren && <Caret open={!collapsed} className="!text-[10px]" />}
        </button>
        <span
          aria-hidden="true"
          data-drag-handle={node.id}
          title="按住拖：上下换位置，左右改层级"
          onPointerDown={(event) => ctx.startDrag(row, event)}
          className={`grid h-7 w-[18px] shrink-0 cursor-grab touch-none place-items-center active:cursor-grabbing ${fade}`}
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
            编号照旧在最左；编号后面那一截标题先排、小标签跟在后面靠右（`HEAD_ROW`，作者 10-21）。~~大纲窄过 520（`@max-[520px]/outline`）时
            两组小签折到标题底下自己一行；对应正文画「旧 → 新」时也整组折下去~~：新的排法本来就一枚一枚往下折、每一行靠右，那一档和那一种
            用不着另说，并进来了。
          */}
          <div className="flex min-w-0 items-start gap-2">
            <span className={`shrink-0 pt-px text-[12px] leading-6 tabular-nums ${toneAt(NUMBER_TONE, depth)} ${fade}`}>{number}</span>
            <div data-outline-head={node.id} className={HEAD_ROW}>
              {titleDiff !== undefined || removing ? (
                /*
                  改标题：标题那一格原地画逐字 diff（红删绿增）；要删掉 / 挪走：标题划一道（`LiveName`，同原来节点树那一行）。都不是框——画着
                  影子时本来就打不进字，而且 textarea 里的字划不了线（Chrome 不给输入框的内容画 text-decoration，只挂类名是假的）。也是字那么宽
                  （`TITLE_CELL`），同框的排法。
                */
                <div data-live-title="" className={`${TITLE_CELL} whitespace-pre-wrap break-words leading-6 ${toneAt(TITLE_TONE, depth)}`}>
                  <LiveName mark={mark} title={node.title} />
                </div>
              ) : (
                <textarea
                  ref={(element) => {
                    titleRef.current = element;
                    ctx.register(node.id, "title", element);
                  }}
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
                  className={`${TITLE_CELL} resize-none overflow-hidden bg-transparent leading-6 outline-none [field-sizing:content] placeholder:font-normal placeholder:text-(color:--c-c7bbae) ${toneAt(TITLE_TONE, depth)} ${fade}`}
                />
              )}
              {/*
                小标签，先后照旧：字段小标签 → live 那几枚（「改动」「要删掉」、挪去哪）→ 时间 → 对应正文。每一枚自己是这一截的一格（`TAG_SLOT`），
                ~~两组各包一层（字段小标签那一组、时间 + 对应正文那一组）~~：包着就只能整组一起折。压淡（`fade`）挂在每一枚上。

                字段小标签（C2 B 步）：单选 / 多选的值一个选项一枚、任意值一枚淡色短签，紧跟在标题后面（作者看过的 `[↘] [铺垫]`）；任意值那一枚
                长了截掉（悬停看全）。
              */}
              <NodeFieldTags fields={ctx.lineFields(node.lineId)} values={node.fieldValues} change={fieldsChange} spread tagClassName={`${TAG_SLOT} ${fade}`} />
              {label !== undefined && <LiveLabel text={label} />}
              {move !== null && <MoveTag text={moveTagText(ctx.work, node, move.to, recalled)} faint={move.faint} />}
              {timeLive && timeDiff !== undefined && <LiveTimeTag change={timeDiff} className={`${TAG_SLOT} ${fade}`} />}
              {time !== null && (
                <span
                  title={time.derived ? `对应时间（取自子节点）：${time.text}` : `对应时间：${time.text}`}
                  className={`${TIME_TAG} ${TAG_SLOT} text-[11.5px] leading-[18px] ${time.derived ? DERIVED : ""} ${fade}`}
                >
                  <Glyph name="clock" className="text-[10px]" />
                  <span className="truncate">{time.text}</span>
                </span>
              )}
              {refs !== null && (
                <span
                  title={refs.derived ? `对应正文（取自子节点）：${refs.full}` : `对应正文：${refs.full}`}
                  className={`${REFS_TAG} ${TAG_SLOT} text-[11.5px] leading-[18px] ${refs.derived ? DERIVED : ""} ${fade}`}
                >
                  <Glyph name="file" className="text-[10px]" />
                  <span className="truncate">{refs.text}</span>
                </span>
              )}
              {refsLive && refsChange !== null && <LiveRefsTag change={refsChange} className={`${TAG_SLOT} ${fade}`} />}
            </div>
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
              className="mb-1 mt-0.5 block min-h-[42px] w-full resize-none rounded-md border border-(color:--c-e6d6bb) bg-(color:--c-fffdf9) px-2 py-1 text-[13px] leading-5 text-(color:--c-6a5f55) outline-none [field-sizing:content] placeholder:text-(color:--c-c2b5a7) focus:border-(color:--c-d2ad6b)"
            />
          ) : ctx.show.summary && (node.body.trim() !== "" || valueMark !== undefined) ? (
            <p
              onClick={() => ctx.openSummary(node.id)}
              title="点一下改摘要（Shift+回车）"
              className={`mb-0.5 line-clamp-1 cursor-text text-[13px] leading-5 text-(color:--c-8d8277) ${fade}`}
            >
              {/* 改摘要（`plan.node.body`）：这一行摘要预览画那一整段的 diff，从改动那一行起，行数照旧一行（同原来节点树那一行）。 */}
              <LiveValuePreviewOf layers={ctx.layers} side={ctx.previewSide} subject={node.id} oneLine>
                {node.body}
              </LiveValuePreviewOf>
            </p>
          ) : selected && ctx.show.summary && !ctx.locked ? (
            <button
              type="button"
              tabIndex={-1}
              onClick={() => ctx.openSummary(node.id)}
              className="mb-0.5 text-[12px] leading-5 text-(color:--c-c0b3a5) transition hover:text-(color:--c-8f8276)"
            >
              ＋ 摘要（Shift+回车）
            </button>
          ) : null}
        </div>
        {/*
          行尾那颗 ×（BATCHDELETE 第 1 步；作者 11-15「统一成× 🔒↗ 吧」：从左到右删除、锁）：16px、同设定卡那一行；平时看不见、照样占位（同锁），指到这一行
          才出来；和标题第一行对齐（`mt-1.5`：行高 28、× 16）。点了走工具栏红色「删除」那一条（`ctx.requestDelete`）。
          画着 AI 影子时（大纲只读）照样占位、按不下去、指着也不出来：~~不画~~——一进一出这一行的东西就少一颗，live 亮着 / 退出时抬头那一条带上的可点元素
          对不上（e2e live-capsule-float「亮着和退出之后位置一样」红在这）。点了也拦得住（`requestDelete` 头上的 `blocked()`）。
          不进 Tab 次序（同「＋ 摘要」那一颗）：1,500 行一行一个停靠点，Tab 在标题之间走不动；键盘删照旧走工具栏「删除」、空节点 Backspace。
          锁着的（作者的锁）照样能删：锁只管 AI 的提议。
        */}
        <button
          type="button"
          data-outline-remove={node.id}
          aria-label={`删除「${node.title === "" ? "未命名节点" : node.title}」`}
          title="删除"
          tabIndex={-1}
          disabled={ctx.locked}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            ctx.requestDelete(node);
          }}
          className={`mt-1.5 grid h-4 w-4 shrink-0 self-start place-items-center rounded text-[13px] leading-none text-(color:--c-8d8277) opacity-0 transition ${
            ctx.locked ? "cursor-default" : "hover:bg-white hover:text-(color:--c-a66060) group-hover/row:opacity-100"
          }`}
        >
          <Glyph name="close" />
        </button>
        {/* 锁定（作者 10-21）：这一行最右边，和标题第一行对齐（`mt-1`：行高 28、锁 20）。没锁时指到这一行才显。 */}
        <LockButton
          view={ctx.lockView(lockTarget)}
          targetKey={lockKey(lockTarget)}
          blocked={ctx.lockBlocked}
          onToggle={onLock}
          reveal="group-hover/row:opacity-60"
          className="mt-1 self-start"
        />
      </div>
      {(children.length > 0 || headGhosts.length > 0) && (
        <div role="group" className={`relative ${fade}`} style={{ paddingLeft: INDENT }}>
          {/* 竖向引导线：落在上一层圆点的正下方，把这一组子节点连到它们的父节点上。 */}
          <span aria-hidden="true" className="pointer-events-none absolute bottom-1.5 top-0 w-px bg-(color:--c-e2d8cc)" style={{ left: 24.5 }} />
          {headGhosts.map((ghost, at) => (
            <GhostBranch key={`head-${at}`} ghost={ghost} lineId={node.lineId} parentId={node.id} depth={depth + 1} below={ghostBelow(ghost)} />
          ))}
          {children.map((child) => (
            <OutlineRowView key={child.node.id} row={child} cascade={doomed} />
          ))}
        </div>
      )}
      {/* 排在这一行（连同它的子树）后面的绿影：同一组的下一个位置。绿影没有自己的行 id，「摆在谁后面」只能由真行这一头问。 */}
      {ghostsAfter(mine, node.id).map((ghost, at) => (
        <GhostBranch key={`after-${at}`} ghost={ghost} lineId={node.lineId} parentId={node.parentId} depth={depth} below={ghostBelow(ghost)} />
      ))}
    </div>
  );
});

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
  "inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-(color:--c-5f554c) transition hover:bg-white hover:text-(color:--c-2f2925) hover:shadow-[0_1px_3px_var(--c-r73-58-43-0_12)] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:shadow-none";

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
  multi,
  multiBar,
  blocked = null,
}: {
  canEdit: boolean;
  /** 这一页只能看（单子 order-fix-readonly-import）：这一排改东西的都灰着、悬停这一句；能改是 `null`。 */
  blocked?: string | null;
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
  /** 「多选」那一颗（BATCHDELETE 第 4 步 4c，共用件 `SelectToggle`）：排在红色「删除」后面。 */
  multi: ReactNode;
  /** 多选开着时那一行「全选」「删除 N 项」（共用件 `SelectBar`）：在这一条白胶囊底下、「展开收起」那一行上面。 */
  multiBar: ReactNode;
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
        className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-(color:--c-fffdf9) p-1.5 shadow-[0_6px_22px_var(--c-r73-58-43-0_07)] ring-1 ring-(color:--c-e8e0d6)"
      >
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={onAdd}
          disabled={blocked !== null}
          title={blocked ?? "在选中的节点下面新建一个同级节点（回车）"}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-xl bg-(color:--c-172c2a) pl-2.5 pr-3 text-[13px] font-medium text-(color:--c-f6e7b0) shadow-[0_3px_10px_var(--c-r23-44-42-0_22)] transition hover:bg-(color:--c-22403c)"
        >
          <span className="text-[16px] leading-none">＋</span>节点
        </button>
        {/* 红色「删除」（作者 10-06）：删选中的那一个连同子树；非空的先问（`requestDelete`）。 */}
        <button
          type="button"
          disabled={!canEdit || blocked !== null}
          onMouseDown={keepFocus}
          onClick={onDelete}
          title={blocked ?? "删除选中的节点（连同它下面的）"}
          // 样子同右边详情栏那颗「删除」：不带底的红字，指上去才有一层浅红底（通读清单 12-22 第 18 条，单子 UIPOLISH 5）。~~粉底、红边框~~：同一页两颗「删除」两种样子。
          className="inline-flex h-8 shrink-0 items-center rounded-xl px-3 text-[13px] text-(color:--c-a0524a) transition hover:bg-(color:--c-f6e3df) disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
        >
          删除
        </button>
        {multi}
        <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-xl bg-(color:--c-f3eee7) p-0.5">
          <button type="button" aria-label="缩进" disabled={!canEdit || blocked !== null} onMouseDown={keepFocus} onClick={onIndent} title={blocked ?? "缩进：变成上一个同级节点的子节点（Tab）"} className={TOOL_CLASS}>
            <IndentIcon /><span className="hidden @min-[600px]/outline:inline">缩进</span>
          </button>
          <button type="button" aria-label="提级" disabled={!canEdit || blocked !== null} onMouseDown={keepFocus} onClick={onOutdent} title={blocked ?? "提级：排到原父节点后面（Shift+Tab）"} className={TOOL_CLASS}>
            <IndentIcon outward /><span className="hidden @min-[600px]/outline:inline">提级</span>
          </button>
          <button type="button" aria-label="上移" disabled={!canEdit || blocked !== null} onMouseDown={keepFocus} onClick={() => onMove(-1)} title={blocked ?? "上移（Alt/Option+↑）"} className={TOOL_CLASS}>
            <ArrowIcon up /><span className="hidden @min-[600px]/outline:inline">上移</span>
          </button>
          <button type="button" aria-label="下移" disabled={!canEdit || blocked !== null} onMouseDown={keepFocus} onClick={() => onMove(1)} title={blocked ?? "下移（Alt/Option+↓）"} className={TOOL_CLASS}>
            <ArrowIcon up={false} /><span className="hidden @min-[600px]/outline:inline">下移</span>
          </button>
        </div>
        <div className="flex shrink-0 items-center">
          <button type="button" aria-label="撤回" title={blocked ?? `撤回（${keysLabel(UNDO_KEYS)}）`} disabled={!canUndo || blocked !== null} onMouseDown={keepFocus} onClick={onUndo} className={`${TOOL_CLASS} w-7 justify-center px-0 text-[15px]`}>
            <Glyph name="undo" />
          </button>
          <button type="button" aria-label="重做" title={blocked ?? `重做（${keysLabel(REDO_KEYS)}）`} disabled={!canRedo || blocked !== null} onMouseDown={keepFocus} onClick={onRedo} className={`${TOOL_CLASS} w-7 justify-center px-0 text-[15px]`}>
            <Glyph name="redo" />
          </button>
        </div>
        <label className="ml-auto flex h-8 min-w-0 max-w-[260px] flex-1 basis-[140px] items-center gap-1.5 rounded-xl bg-(color:--c-f6f2ec) px-2.5 ring-1 ring-transparent transition focus-within:bg-white focus-within:ring-(color:--c-d2ad6b)">
          <Glyph name="search" className="shrink-0 text-[14px] text-(color:--c-8d8277)" />
          <input
            type="search"
            aria-label="搜索标题和摘要"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onQuery("");
            }}
            placeholder="搜标题和摘要"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-(color:--c-4f4842) outline-none placeholder:text-(color:--c-b3a89c) [&::-webkit-search-cancel-button]:hidden"
          />
          {query.trim() !== "" && (
            <>
              <span className="shrink-0 text-[11.5px] tabular-nums text-(color:--c-a0958a)">{hits} 个</span>
              <button type="button" aria-label="清掉搜索" onClick={() => onQuery("")} className="shrink-0 text-[14px] leading-none text-(color:--c-a99e93) hover:text-(color:--c-5f554c)">
                ×
              </button>
            </>
          )}
        </label>
      </div>
      {multiBar}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 pt-2 text-[12px] text-(color:--c-8d8277)">
        <div role="group" aria-label="展开收起" className="flex flex-wrap items-center rounded-full bg-(color:--c-efe9e1) p-0.5">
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
              className="inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[12px] text-(color:--c-7a6f65) transition hover:bg-(color:--c-fffdf9) hover:text-(color:--c-2f2925) hover:shadow-[0_1px_3px_var(--c-r73-58-43-0_18)] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:shadow-none"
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
                show[item.key] ? "bg-(color:--c-f6ead2) text-(color:--c-7a5520)" : "text-(color:--c-a0958a) hover:text-(color:--c-6f6459)"
              }`}
            >
              <span aria-hidden="true" className={`grid h-3 w-3 place-items-center rounded-[4px] text-[9px] leading-none ${show[item.key] ? "bg-(color:--c-b87819) text-white" : "ring-1 ring-(color:--c-c8bcaf)"}`}>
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
/**
 * 大纲锁着时那一句（~~「live mode 正在看提议，大纲先不能改；退出 live mode 再改。」~~，作者 10-29 文案自查，CONTROL 定）：开头分预览提议 / 查看历史修改
 * （`liveLockLead`）。
 */
export const outlineLocked = (recalled: boolean): string => `${liveLockLead(recalled)}，大纲先不能改。退出审阅再改。`;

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
  /*
    故事线改名（单子 UIPOLISH 1）：左栏那一行右键「重命名」、正页段头的线名双击或右键「重命名」，都在原地改，回车 / ✓ 存、Esc / 点别处退回（`ChapterNameField`，
    同章、卷）。拦、写、撤销在 `useStructureEdits`（同卷）。改名那一阵左栏那一行和段头只有一处是框：哪一处开的就是哪一处（`renamingLine.at`）。
  */
  const edits = useStructureEdits();
  const lineMenu = useRowMenu();
  const [lineMenuId, setLineMenuId] = useState<string | null>(null);
  const [renamingLine, setRenamingLine] = useState<{ id: string; at: "rail" | "head" } | null>(null);
  const [lineDraft, setLineDraft] = useState("");
  const lineNameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (renamingLine === null) return;
    lineNameRef.current?.focus({ preventScroll: true });
    lineNameRef.current?.select();
  }, [renamingLine]);
  const startLineRename = (id: string, at: "rail" | "head") => {
    if (edits.blocked("重命名") !== null) return;
    setLineDraft(session.planWork.lines.find((one) => one.id === id)?.title ?? "");
    setRenamingLine({ id, at });
  };
  const confirmLineName = (id: string) => {
    if (edits.blocked("重命名") !== null) return;
    setRenamingLine(null);
    edits.renameLine(id, lineDraft.trim());
  };
  const lineNameField = (id: string, lead: ReactNode, className: string, inputClassName: string) => (
    <ChapterNameField
      lead={lead}
      label="故事线名"
      inputRef={lineNameRef}
      value={lineDraft}
      onChange={setLineDraft}
      onConfirm={() => confirmLineName(id)}
      onCancel={() => setRenamingLine(null)}
      className={className}
      inputClassName={inputClassName}
    />
  );
  const openLineMenu = (id: string, at: "rail" | "head", event: ReactMouseEvent) => {
    setLineMenuId(`${at}:${id}`);
    lineMenu.open(event);
  };
  // 线色是作者给的数据色：深色主题下只调明暗（`theme/dataColor.ts`），只在画的地方换。
  const shownData = useDataColor();
  const work = session.planWork;
  const present = useMemo<model.OutlineDraft>(() => ({ lines: work.lines, nodes: work.nodes }), [work.lines, work.nodes]);
  const lines = model.linesInOrder(present);
  const locked = session.writeLocked;
  // 递给每一行（`RowContext.recalled`）：行自己不订阅会话。
  const recalled = useLiveRecalled();
  // 每一行那颗锁（`RowContext.lockView` 那几格），同 `LockToggle`：看历史修改时按不下去、点了还没落定的那几把。
  const liveLock = useLiveLock();
  /** 多选时每一行勾没勾（BATCHDELETE 第 4 步 4c，`outlineBatch.ts`）：行按自己的 id 读，`rowCtx` 里一份、不跟着勾选换。勾选本身在下面 `selection`。 */
  const picks = useMemo(() => createPickStore(), []);
  // 在看历史修改，或者这一页只能看（单子 order-fix-readonly-import）：节点上的锁改不了。
  const lockBlocked = recalled || session.bookElsewhere ? liveLock.step("改锁定") : null;
  const lockPending = session.lockPending;
  // 摘要预览那一格留哪一版（`RowContext.previewSide`），同 `LiveValuePreview`。
  const previewSide: LivePreviewSide = useShownDiffView() === "old" ? "before" : "after";

  /*
    撤回那一叠（`undo.ts`）。最新的一份先写进 ref 再交给 React：一次按键里可能连着记两步（打完字马上回车），读渲染那一拍的会读到旧的。
  */
  /*
    按「哪本书 · 换过几次」认这一叠：整本被换过（`reloadWork`：全局历史还原、本章历史换回、导入之后重读——`workGeneration` 加一），
    之前那几步说的是换掉之前的那一本，再按 ⌘Z 就是对着另一份书发反向写入，所以那一叠作废，从空的起。
  */
  const undoSlot = useUndoSlot(`${work.packageName}#${session.workGeneration}`);
  const undoRef = useRef<UndoState>(undoSlot.state);
  undoRef.current = undoSlot.state;
  const setUndo = (next: UndoState) => {
    undoRef.current = next;
    undoSlot.set(next);
  };
  const remember = (step: UndoStep, typing: string | null = null) => setUndo(record(undoRef.current, step, typing));
  /*
    多选删的那一批（BATCHDELETE 第 4 步 4c）删完、撤回、重做都整份重读（`session.deleteMany` / `reloadWork`），重读把 `workGeneration` 加一，上面那一叠按书认、跟着作废
    （那是给「换了一本书」用的）。这一批换的不是书：节点 id 删前删后、拿回前后都一样，前面那几步照样对得上。所以这三下各自记下「走完以后撤回栈该是什么样」，
    走完了在新的那一格里摆回去（`carryUndo`）。~~直接 `remember`~~：记进的是重读之前那一格，下一拍换了格就没了（vitest 实测：删完按 ⌘Z 说「没有可以撤回的了」）。
  */
  const carried = useRef<UndoState | null>(null);
  const [carryTick, setCarryTick] = useState(0);
  const carryUndo = (state: UndoState) => {
    carried.current = state;
    setCarryTick((tick) => tick + 1);
  };
  // 画之前就摆好（`useLayoutEffect`，~~`useEffect`~~）：树已经画回来、撤回栈还空着的那一拍里按 ⌘Z 会落空（12-23 门槛偶发红过一次）。
  useLayoutEffect(() => {
    if (carried.current === null) return;
    setUndo(carried.current);
    carried.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在记下了一份、或者换了格（重读）的那一拍摆回去
  }, [carryTick, session.workGeneration]);

  /*
    下面几格切走再切回来原样还在（作者 11-15「九页各记各的状态」，`pageMemory.tsx`）：看哪一条线、收起了哪些、显示哪几样、搜的词。滚到哪见 `data-page-scroll`。
  */
  const [lineFilter, setLineFilter] = useRemembered<string | null>("plan-tree:line-filter", null);
  const [fold, setFold] = useRemembered<model.FoldState>("plan-tree:fold", () => ({ nodes: new Set(), lines: new Set() }));
  useRestorePageScroll("plan-tree");
  /*
    live mode（作者 10-06 第二步：「合并前必须补齐 live mode 的对比」）。影子照原来那棵节点树的算法（`liveShadowOf`，按线 + 上级认一组
    兄弟），一次渲染里同一组只算一遍。没在 live 时 `liveShadowOf` 交回空的那一份，什么都不画。
  */
  const layers = session.liveLayers;
  /*
    没在 live 时这一份不随大纲变（影子是空的、不认名字）：打字换了 `present`，`shadowOf` 照旧是同一个，大纲每一行读的那一份（`rowCtx`）也就不跟着换
    （EXP-BATCH4 单 20 · B3）。在 live 时照这一份大纲认名字。~~每次渲染一个新的~~。
  */
  const liveDraft = layers.length === 0 ? null : present;
  const shadowOf = useMemo(() => {
    const shadows = new Map<string, LiveShadow>();
    const nameOf = (id: string): string | undefined => (liveDraft === null ? undefined : model.findNode(liveDraft, id)?.title);
    return (lineId: string, parentId: string | null): LiveShadow => {
      const key = `${lineId}/${parentId ?? ""}`;
      let found = shadows.get(key);
      if (found === undefined) {
        found = liveShadowOf(layers, { in: "planNodes", lineId, parentId }, nameOf);
        shadows.set(key, found);
      }
      return found;
    };
  }, [layers, liveDraft]);
  /*
    镜头（`cameraOf`）叠在作者的折叠上：live 正看着的那一条要看得见的那几层临时当成摊开、它那条线临时摊开，只看一条线而它在另一条线上
    就临时看它那条线。**作者那一份（`fold`、`lineFilter`）一格不改**——live 一收，屏幕回到作者自己折的样子。
  */
  const camera = useMemo(() => cameraOf(present.nodes, session.liveTarget), [present.nodes, session.liveTarget]);
  const collapsed = camera.open.size === 0 ? fold.nodes : new Set([...fold.nodes].filter((id) => !camera.open.has(id)));
  const cameraLines = camera.lines.filter((id) => lines.some((line) => line.id === id));
  const collapsedLines = cameraLines.some((id) => fold.lines.has(id))
    ? new Set([...fold.lines].filter((id) => !cameraLines.includes(id)))
    : fold.lines;
  /*
    屏幕上摆哪几条线：`null` = 全部（分组）。只看一条线、镜头要的那几条又不全是它时，临时摆镜头那几条——一条就临时看那一条（原来那一套）；
    **跨线挪动**两条（原来那条线、目标那条线，作者 10-07）就两条一起、照「全部」那样分组摆：原位那一行的小签和新位置的绿影都看得见。
    ~~只看一条线时临时切到落点那一条~~——跨线挪动只切到一条，另一头就不在屏幕上。作者选的那一条（`lineFilter`）一格不改。
  */
  const viewLines: readonly string[] | null =
    lineFilter === null ? null : cameraLines.length === 0 || cameraLines.every((id) => id === lineFilter) ? [lineFilter] : cameraLines;
  const [show, setShow] = useRemembered<Show>("plan-tree:show", { summary: true, time: true, refs: true });
  const [query, setQuery] = useRemembered("plan-tree:query", "");
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => new Set());
  const [editingSummaryId, setEditingSummaryId] = useState<string | null>(null);
  const [hint, setHint] = useState<{ text: string; nonce: number } | null>(null);
  /** 等作者点头的那一次删除（非空节点）。 */
  const [confirming, setConfirming] = useState<{ node: PlanNode; descendants: number } | null>(null);
  /** 开着设置框的那条线（`StoryLineSettings`：作用描述、节点模板）。线抬头上那颗「设置」、详情栏「这条线还没有节点模板」旁边那颗打开它。 */
  const [settingsLineId, setSettingsLineId] = useState<string | null>(null);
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
    say(outlineLocked(session.liveRecalled !== null));
    return true;
  };

  const searching = query.trim() !== "";
  const shownLines = viewLines === null ? lines : lines.filter((line) => viewLines.includes(line.id));
  /** 按线分组摆（每条线一个可折叠的顶层分组）：看全部、或者镜头临时摆着两条线的时候。只看一条线时那一条不分组。 */
  const grouped = viewLines === null || viewLines.length > 1;
  const shownKey = shownLines.map((line) => line.id).join("\u0000");
  const shownLineIds = useMemo(() => (shownKey === "" ? [] : shownKey.split("\u0000")), [shownKey]);
  /*
    每条线摆出来的树、摊平的那一串（↑↓ 走行、退格删完光标落到上一个都按它走）、「收起一层」「展开一层」能做成什么，一次算好（`model.outlineView`，EXP-BATCH4
    单 20 · B3）。~~每次渲染都把 `outlineRows`、`foldOneLevel`、`unfoldOneLevel` 全算一遍~~（只为了四颗折叠按钮按不按得下去）：1.5k 个节点每打一个字
    光模型就 100 ms 以上。照 `present` + 折叠 + 搜索记住，别的东西变了（选中、提示、拖动……）不重算；打字换了 `present` 照样重算，靠的是模型里那几样
    不再是 O(N²)。
  */
  const view = useMemo(
    () => model.outlineView(present, shownLineIds, { collapsed, query, keep: pinned, grouped, fold, collapsedLines }),
    [present, shownLineIds, collapsed, query, pinned, grouped, fold, collapsedLines],
  );
  const trees = view.trees;
  const flat = view.flat;
  const hits = searching
    ? present.nodes.filter((node) => shownLines.some((line) => line.id === node.lineId) && model.matchesQuery(node, query)).length
    : 0;
  const foldOne = view.foldOne;
  const unfoldOne = view.unfoldOne;
  const foldControls: FoldControls = {
    foldAll: foldOne === null ? null : () => setFold(model.foldAll(present, shownLineIds, grouped, fold)),
    foldOne: foldOne === null ? null : () => setFold(foldOne),
    unfoldOne: unfoldOne === null ? null : () => setFold(unfoldOne),
    unfoldAll: unfoldOne === null ? null : () => setFold(model.unfoldAll(present, shownLineIds, grouped, fold)),
  };
  const selectedNode = selectedId === null ? undefined : model.findNode(present, selectedId);
  /**
   * 选中的是书里没有的一个 id、live 正看着新添它的那一条（落点选中的是提议铸好的 id，作者 10-15）：详情照提议画一份绿的（`ProposedNodeDetails`），
   * 大纲那一行绿影标成选中。翻走 / 放弃之后它不再是正看着的那一条，这里回 `null`，详情退回「点大纲里的一个节点」；采纳之后它进了书，`selectedNode`
   * 就是它。
   */
  const proposedNode = selectedNode === undefined && selectedId !== null ? liveNodeAddOf(work, layers, selectedId) : null;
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
  /**
   * live 把选中带走之前作者选中的那一个（`undefined` = live 没带走过）。live 一收、选中回到它——退出 live 回到点 ↗ 之前那一处（作者 10-29：「这样退出之后
   * 又回到正常正文或者之前的界面」，会话的 `goBack`）——不算从别处换过来：作者的过滤、折叠原样，不切线、不摊开。
   */
  const beforeLive = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (selectedId === followed.current) return;
    const previous = followed.current;
    followed.current = selectedId;
    // live 把选中带过来的（落点选中提议说的那个节点）：摊开、切线、滚动都归镜头（临时的），这里不动作者的折叠。
    if (session.liveTarget !== null) {
      if (beforeLive.current === undefined) beforeLive.current = previous;
      return;
    }
    const returning = beforeLive.current !== undefined && beforeLive.current === selectedId;
    beforeLive.current = undefined;
    if (returning) return;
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
  // live 收了、选中没回去（作者自己换走了，不回 ↗ 之前那一处）：那一个不再是「live 之前的」，之后作者从别处选回它照常跟过去。排在上面那个 effect 后面：同一拍里先认「回去了」。
  useEffect(() => {
    if (session.liveTarget === null) beforeLive.current = undefined;
  }, [session.liveTarget]);

  /**
   * 镜头滚到那一行：live 跳到一条提议、或那一条的影子刚画出来时。落点选中的那个节点那一行；新添的那一个不在书里，滚到正看着的那一行绿影。
   * **两处都在时认排在前面的那一处**（落到第一处改动上）：往上挪的那一个，新位置那一行绿影排在原位那一行上面——~~只认原位那一行~~，摆到
   * 离顶 72 之后绿影滚出了视野（10-13 摸底量出来的：挪动那一类「落到（78）」变成「没落到（-62）」，摆在正中时两处碰巧都看得见）。
   *
   * **落法同别处的落点**（`landing.ts` 的 `landOn`，CONTROL 10-13 定）：那一行顶上离大纲这一层顶 `LANDING_TOP`（72），已经整个看得见（扣掉
   * 底部协作栏）就不动；只滚大纲这一层（`treeRef`）。~~`scrollIntoView({ block: "center" })`~~：它按规范把每一个可滚的祖先都滚一遍，
   * `overflow: hidden` 的也在内（`variants/scrollProbe.ts` 抬头；作者 09-09 撞过「整个页面会向上错误推动」）；摆在正中也和别处离顶 72 那一套
   * 高低不一——同一类东西落点不一样，作者会以为跳到了不同的地方。认 itemId 那一套照旧（`cameraKey`）。
   */
  const cameraKey = session.liveTarget?.itemId ?? null;
  useEffect(() => {
    if (cameraKey === null) return;
    const frame = window.requestAnimationFrame(() => {
      const tree = treeRef.current;
      if (tree === null) return;
      const row = camera.focus === null ? null : tree.querySelector<HTMLElement>(`[data-outline-row="${camera.focus}"]`);
      const current = tree.querySelector<HTMLElement>("[data-live-current]");
      const mark =
        row === null ? current : current === null || !(row.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_PRECEDING) ? row : current;
      if (mark !== null) landOn(mark, tree);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [cameraKey, camera]);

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
    // 单 copy-pass B 段：~~删掉了「X」。⌘Z 撤回。~~
    say(`已删除「${node.title.trim() || "未命名节点"}」。按 ${keysLabel(UNDO_KEYS)} 撤回删除。`);
    keepKeyboard();
  };

  /** 撤回 / 重做那一步，发反向（或原样）的真写入。交回一句「做不了」的理由，或者 `undefined`。 */
  const replay = (step: UndoStep, direction: "undo" | "redo"): WriteRefusal | undefined => {
    switch (step.kind) {
      case "create":
        if (direction === "undo") return session.deletePlanNode(step.node.id);
        session.insertPlanNode(step.node.lineId, step.node.parentId, step.node.position, step.node.id, step.node.title);
        return undefined;
      case "fields": {
        if (model.findNode(present, step.id) === undefined) return refusal("这条计划节点已经不在了");
        const { fieldValues, ...patch } = direction === "undo" ? step.before : step.after;
        if (Object.keys(patch).length > 0) session.updateNode(step.id, patch);
        // 字段值（C2 B 步）走它自己那一条（按线的模板校验）：模板后来删了那一格、节点挪到了别的线上，交回为什么、一笔不发。
        return fieldValues === undefined ? undefined : session.setNodeFieldValues(step.id, fieldValues);
      }
      case "move":
        return relocate(step.id, direction === "undo" ? step.before : step.after);
      case "delete": {
        if (direction === "undo") {
          // 删除那一笔没存上、回滚了：节点本来就还在，没有东西要复原。
          if (model.findNode(present, step.root.id) !== undefined) return refusal("删除未保存，节点仍在。");
          const hold = step.tombstone;
          session.restorePlanNode(() => hold.id ?? null, step.removed, (outcome, detail) => {
            // 后端那句是整句（单 copy-pass B 段起「撤回删除失败：{原因}。」，~~「复原不了：……」~~）；没带话才用这一句顶上。
            if (outcome === "modified") say(failedLine("撤回删除失败：", detail || "删除之后这一项又被修改过。"));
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
      case "deleteBatch": {
        // 撤回栈此刻的样子（`travel` 刚把这一步挪过去）：重读换了格以后摆回去（`carryUndo`）。
        const keep = undoRef.current;
        if (direction === "undo") {
          const id = step.batch.id;
          if (id === null || id === undefined) return refusal("删除未保存，节点仍在。");
          void undoBatch(step, id, keep);
          return undefined;
        }
        // 重做：同一批再删一次（不再问，同单个删除的重做）、换一个新批号（下一次撤回照新的这个拿回）。
        step.batch.id = undefined;
        void (async () => {
          const again = await session.deleteMany(step.items, async () => true);
          if (again === false) return;
          if (!again.ok) {
            say(actionFailedLine("删除失败：", again.failure));
            return;
          }
          step.batch.id = again.value.batchId;
          carryUndo(keep);
          say(`已删除 ${step.label}。`);
        })();
        return undefined;
      }
    }
  };

  /**
   * 撤回多选删的那一批（BATCHDELETE 第 4 步 4c，大纲撤回栈里一步）：先等写入链落定（拿回来要整份重读，没存上的那一笔会被盖掉——冲不掉就把这一步放回撤回栈、
   * 说一句，同底下那一行「撤回删除」被拦），再 `POST /deletions/{batchId}/restore`、整份重读。拿不回照后端那一句说（哪一样、为什么），这一步不放回去：
   * 后端那一批原样还在删除记录里，历史页也能拿回。
   */
  const undoBatch = async (step: Extract<UndoStep, { kind: "deleteBatch" }>, batchId: string, keep: UndoState) => {
    const leave = await settleBeforeLeaving({
      flushAllWrites: session.flushAllWrites,
      settleWrites: session.settleWrites,
      retryable: () => session.retryWrite !== null,
    });
    if (leave === "stop") {
      const held = undoRef.current;
      setUndo({ past: [...held.past, step], future: held.future.filter((one) => one !== step), typing: null });
      say(blockedBefore("撤回删除"));
      return;
    }
    const back = await restoreDeletionBatch(batchId);
    if (!back.ok) {
      const which = back.itemTitle !== null && back.itemTitle !== "" ? `撤回删除失败（「${back.itemTitle}」）：` : "撤回删除失败：";
      say(actionFailedLine(which, back.failure));
      return;
    }
    // 重读之前就记下要摆回去的那一叠：换格那一拍（`workGeneration` 加一）树和撤回栈一起回来。~~重读完了才记~~：中间作者紧跟着按的那一下 ⌘Z 落空。
    // 没换格（重读没成）才在后面补摆；已经摆过的不再摆一次——作者可能又撤了一步，再摆就把那一步放回来了。
    carried.current = keep;
    await session.reloadWork();
    if (carried.current !== null) carryUndo(keep);
    say(`已撤回删除 ${step.label}。`);
  };

  /*
    ⌘Z 只撤**最近的那一步**，不管它记在大纲这一叠还是底下那一行（改线名、上下移卷、删线、删卷……，`DeleteUndoBar`）（单子 UIPOLISH 返修 1）。
    ~~焦点在大纲里时大纲撤一步、底下那一行听 window 也撤一步~~：作者看到的是线名回来了，前面改的一个节点也悄悄没了。
    两叠领的是同一个号（`nextUndoStamp`）：大纲把自己栈顶那一步登记进同一张表（`useWorldUndo`），按键时挑号最大的那一笔跑（`runLatestUndo`），
    这一下记成已接过（`claimUndoKey`），冒到 window 上那一个不再撤。重做（⇧⌘Z）照旧只管大纲自己这一叠（底下那一行没有重做）。
  */
  const undoTop = undoSlot.state.past[undoSlot.state.past.length - 1];
  useWorldUndo(undoTop?.at ?? null, () => travel("undo"));
  const undoLatest = (event: Event) => {
    claimUndoKey(event);
    if (!runLatestUndo()) travel("undo");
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
      if (event.shiftKey) travel("redo");
      else undoLatest(event.nativeEvent);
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
      if (event.shiftKey) travel("redo");
      else undoLatest(event.nativeEvent);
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

  /*
    大纲每一行读的那一份（`RowCtx`）。**只照画到行上的那几样换**（EXP-BATCH4 单 20 · B3）：选中、开着摘要的那一行、拖着的那一行、正文光标那一行、只读、
    显示哪几格、搜没搜、线的颜色和模板、时间点 / 章节 / 卷（时间、对应正文那两枚小签照它们说）、live 那几层。~~每次渲染一个新的~~：它一换，每一行
    （`OutlineRowView`，照行对象 `memo`）都跟着重画——1.5k 行每打一个字全部重画。按键那几只手照最新那一份调（`rowActs`）；`work` 是读的那一刻最新的
    那一份（getter）：一行重画了就照最新的书说，没重画的那几行它们的小签只看它们自己那棵子树（子树一动行对象就换，`model.outlineRows` 的 `shared`）
    和上面那几样。
  */
  const rowActs = {
    register,
    select,
    // 行尾那颗 ×：`requestDelete` 在下面才定义，这里点的时候才去拿（`rowActsRef` 每次画都换成这一份）。
    requestDelete: (node: PlanNode) => requestDelete(node),
    pick: (id: string, checked: boolean, shift: boolean) => selection.pick([id], checked, shift),
    toggle: (id: string) =>
      setFold((current) => {
        const nodes = new Set(current.nodes);
        if (nodes.has(id)) nodes.delete(id);
        else nodes.add(id);
        return { ...current, nodes };
      }),
    onTitleChange: (id: string, value: string) => changeFields(id, { title: value }, `title:${id}`, { id, field: "title", caret: "end" }),
    onSummaryChange: (id: string, value: string) => changeFields(id, { body: value }, `body:${id}`, { id, field: "body", caret: "end" }),
    onTitleKey,
    onSummaryKey,
    openSummary: (id: string) => {
      select(id);
      if (blocked()) return;
      requestFocus({ id, field: "body", caret: "end" });
    },
    endTyping: () => {
      if (undoRef.current.typing !== null) setUndo(endTyping(undoRef.current));
    },
    startDrag: (row: model.OutlineRow, event: ReactPointerEvent<HTMLElement>) => startDrag(row, event),
    // 同 `LockToggle` 的那一下：看历史修改时按不下去；照点下去那一刻最新的书算锁着没有。
    toggleLock: (target: LockTarget) => {
      if (lockBlocked !== null) return;
      const view = lockViewOf(lockStateOf(latestWork.current), target, { pending: lockPending[lockKey(target)] });
      session.toggleLock({ kind: target.kind, id: target.id, versionKey: target.versionKey ?? null }, view.locked);
    },
    closeSummary: (id: string) => {
      // 结构变了这一行会重挂，旧的那个框失焦——那不是作者要退出；新挂上的那个框接着拿焦点，就别收。
      window.setTimeout(() => {
        const current = fields.current.get(id)?.body;
        if (current !== undefined && current.isConnected && document.activeElement === current) return;
        setEditingSummaryId((editing) => (editing === id ? null : editing));
      }, 0);
    },
  };
  const rowActsRef = useRef(rowActs);
  rowActsRef.current = rowActs;
  const latestWork = useRef(work);
  latestWork.current = work;
  const latestPresent = useRef(present);
  latestPresent.current = present;
  const dragId = drag?.id ?? null;
  const lineList = present.lines;
  const liveWork = layers.length === 0 ? null : work;
  const rowCtx = useMemo<RowContext>(() => {
    const acts = () => rowActsRef.current;
    return {
      get work() {
        return latestWork.current;
      },
      recalled,
      layers,
      previewSide,
      lockView: (target) => lockViewOf(lockStateOf(latestWork.current), target, { pending: lockPending[lockKey(target)] }),
      lockBlocked,
      toggleLock: (target) => acts().toggleLock(target),
      lineColor: (lineId) => lineList.find((line) => line.id === lineId)?.color ?? "#9a8f84",
      show,
      searching,
      selectedId,
      editingSummaryId,
      register: (id, field, element) => acts().register(id, field, element),
      select: (id) => acts().select(id),
      toggle: (id) => acts().toggle(id),
      onTitleChange: (id, value) => acts().onTitleChange(id, value),
      onSummaryChange: (id, value) => acts().onSummaryChange(id, value),
      onTitleKey: (row, event) => acts().onTitleKey(row, event),
      onSummaryKey: (row, event) => acts().onSummaryKey(row, event),
      openSummary: (id) => acts().openSummary(id),
      endTyping: () => acts().endTyping(),
      dragId,
      caretNodeId,
      locked,
      shadowOf,
      valueMark: (id) => liveValueMarkOf(layers, id),
      refsChange: (node) => (liveWork === null ? null : liveRefsChange(liveWork, node, layers)),
      lineFields: (lineId) => lineList.find((line) => line.id === lineId)?.fields ?? [],
      // live 里「改字段值」那一条的旧 / 新（C2 B 步，`plan.node.fields` 的 `values`）：小标签画旧的划掉、新的绿（`liveNodeFieldsChange`）。
      fieldsChange: (node) => (layers.length === 0 ? null : liveNodeFieldsChange(layers, node.id)),
      moveOf: (id) => (layers.length === 0 ? null : liveMoveOf(layers, id)),
      descendantsOf: (id) => model.subtreeIds(latestPresent.current, id).size - 1,
      startDrag: (row, event) => acts().startDrag(row, event),
      closeSummary: (id) => acts().closeSummary(id),
      requestDelete: (node) => acts().requestDelete(node),
      picks,
      pick: (id, checked, shift) => acts().pick(id, checked, shift),
    };
    // 时间点、章、卷：时间那一枚、对应正文那一枚小签照它们说（`timeTag` / `refsTag` 读 `work`），它们换了每一行都要重画。
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 读 `work` 走 getter，这三样只是「要重画」的记号
  }, [recalled, previewSide, lockBlocked, lockPending, work.locks, show, searching, selectedId, editingSummaryId, dragId, caretNodeId, locked, shadowOf, layers, liveWork, lineList, work.timeNodes, work.chapters, work.volumes, picks]);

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
      // 带墓碑删、记一笔（单 31 第一步；~~不进撤回~~）：删完底下「撤回删除」/ ⌘Z。大纲自己的撤回栈不管对应正文（`outline/undo.ts` 头上）。
      deleteWithUndo("对应正文", (option) => {
        const refused = session.removeTextRef(nodeId, refId, option);
        if (refused !== undefined) say(refused.why);
        return refused === undefined;
      });
    },
    setFieldValues: (nodeId, changes) => {
      if (blocked()) return;
      const node = model.findNode(present, nodeId);
      if (node === undefined) return;
      const fields = present.lines.find((line) => line.id === node.lineId)?.fields ?? [];
      // 撤回发回去的那一份：改之前那几格的值；没填的是那一类的空值（任意值 ""、单选 null、多选 []），发它就是清掉。
      const before: Record<string, FieldValue> = {};
      for (const fieldId of Object.keys(changes)) {
        const type = fields.find((field) => field.id === fieldId)?.type;
        before[fieldId] = node.fieldValues[fieldId] ?? (type === undefined ? null : emptyValue(type));
      }
      const refused = session.setNodeFieldValues(nodeId, changes);
      if (refused !== undefined) {
        say(refused.why);
        return;
      }
      const ids = Object.keys(changes);
      const typing =
        ids.length === 1 && fields.find((field) => field.id === ids[0])?.type === "text" ? `details-field:${nodeId}:${ids[0]}` : null;
      remember({ kind: "fields", id: nodeId, before: { fieldValues: before }, after: { fieldValues: changes }, focus: null }, typing);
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
  /*
    多选删除（BATCHDELETE 第 4 步 4c，作者 11-21「故事线……都要支持批量删除」；PLAN 8.2 故事线那一行；共用件 `variants/listSelection.tsx`，不改）：
    - 能勾的是中间这棵树里摊开着的节点，照屏幕上的先后（Shift 区间照它；收着的子树不单独列——勾它的上级就连它一起删）；搜着的时候只算命中的那几行
      （「全选」只管筛出来的，没命中、只为连上命中的子孙才摆出来的祖先不算）。左栏的线第一版不做多选（几条线，单个 × 够，PLAN 8.2）。
    - 「删除 N 项」：共用件 `useBatchDelete`（先等写入链落定 → 一次影响面 → 一个框 → 一次批量删除），框里写的是 `outlineBatchPrompt`（子树并集几个子节点、
      几处对应正文）；撤回进大纲撤回栈、一步回整批（`record` 接 `deleteBatch`），不进底下那一行；删完焦点落到批里最前那一行的上一个还在的节点（`landingAfterBatch`，
      同退格删的落点）。
    - 画着影子时「多选」「删除 N 项」都灰着（同单个删除的闸）；锁着的节点照样勾得上、删得掉（锁只管 AI 的提议）。
  */
  const pickOrder = useMemo(() => flat.filter((row) => row.matched).map((row) => row.node.id), [flat]);
  const selection = useListSelection(pickOrder, "outline");
  useLayoutEffect(() => {
    picks.set(selection.on, selection.picked);
  }, [picks, selection.on, selection.picked]);
  /*
    删成了那一笔记进大纲撤回栈（共用件 `useBatchDelete` 的 `record`，fe 794a436；~~大纲这一路自己跑落定 / 影响面 / 框 / 删除~~，CONTROL 11-24「别另起一套」）：
    一步 `deleteBatch`（⌘Z 整批拿回、⇧⌘Z 同一批再删），状态行「已删除 N 个计划节点。按 ⌘Z 撤回删除。」，焦点落到批里最前那一行的上一个还在的节点。
    重做要那一批是哪几样、落点要删之前那一份树：点「删除 N 项」那一刻记在 `pendingBatch` 里，`record` 拿出来用。
  */
  const pendingBatch = useRef<{ items: DeletionItem[]; landing: string | null; undo: UndoState } | null>(null);
  const recordInOutline = async (label: string, run: () => Promise<string | null>): Promise<boolean> => {
    const batchId = await run();
    const pending = pendingBatch.current;
    pendingBatch.current = null;
    if (batchId === null || pending === null) return false;
    // 记进删之前那一叠的后面，重读换了格以后摆回去（`carryUndo`）。
    carryUndo(record(pending.undo, { kind: "deleteBatch", items: pending.items, label, batch: { id: batchId }, focus: null }));
    say(`已删除 ${label}。按 ${keysLabel(UNDO_KEYS)} 撤回删除。`);
    if (pending.landing !== null) {
      select(pending.landing);
      requestFocus({ id: pending.landing, field: "title", caret: "end" });
    } else keepKeyboard();
    return true;
  };
  const batchDelete = useBatchDelete(selection, recordInOutline);
  const deleteBlocked = locked ? liveLock.step("删除") : null;
  const deletePicked = () => {
    if (blocked()) return;
    const ids = pickOrder.filter((id) => selection.picked.has(id));
    if (ids.length === 0) return;
    const nodes = ids.flatMap((id) => {
      const node = model.findNode(present, id);
      return node === undefined ? [] : [node];
    });
    // 落点照删之前那一份摊平的树、连子树一起算（删完那几行就不在了）。
    const doomed = new Set<string>();
    for (const id of ids) for (const one of model.subtreeIds(present, id)) doomed.add(one);
    const items: DeletionItem[] = ids.map((id) => ({ kind: "planNode", id }));
    pendingBatch.current = { items, landing: landingAfterBatch(flat.map((row) => row.node.id), doomed), undo: endTyping(undoRef.current) };
    void batchDelete.run(items, (impact) => outlineBatchPrompt(nodes, impact));
  };

  /** 删线照原来那一页：先问后端这一刀带走多少（预检），拿到数再摆确认（`confirmDeleteLine`）。不进大纲的撤回。 */
  const deleteLine = (line: StoryLine) => {
    if (blocked()) return;
    // 带墓碑删、记一笔（单 31 第一步）：删完底下「撤回删除」/ ⌘Z。
    void deleteWithUndoAsync(line.title, async (option) => (await session.deleteStoryLine(line.id, (impact) => confirmDeleteLine(line.title, impact), option)) === true).then((done) => {
      if (done && lineFilter === line.id) setLineFilter(null);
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
      if (event.shiftKey) travel("redo");
      else undoLatest(event.nativeEvent);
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
        say(`挪到了「${present.lines.find((line) => line.id === plan.lineId)?.title ?? "另一条线"}」。${keysLabel(UNDO_KEYS)} 撤回。`);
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
            贴边自动滚（和拖节拍同一份，`dragAutoScroll.ts`）：看得见的下沿就是树的下沿；每滚一帧按滚完的位置重算落点。
            ~~减去底部协作栏此刻真压住这棵树的那一截（`collabDockCover`）~~——（作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上），谁也不压这棵树。
            ~~`box.bottom − --collab-dock-space`~~（10-14 fe 查出、CONTROL 定修）：协作栏多高就整截扣，前提是它一定盖在树底下——
            左右排成立；上下排时它压的是下面的详情（1440 × 900、这一块 556：贴边带从可见范围往下 17% 处就开始，按住把手停在大纲中间
            偏上，大纲自己往下滚），换过位置时它在中间那一格底下、横着根本不压这一块，也照样扣。
          */
          live.stopScroll = startAutoScroll({
            container,
            viewport: () => {
              const box = container.getBoundingClientRect();
              return { top: box.top, bottom: box.bottom };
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
      say(outlineLocked(session.liveRecalled !== null));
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

  /*
    ~~`capsuleTone`：选中的胶囊深底琥珀字、没选的白底细圈~~——作者 11-14 批的左侧导航把这一栏换成七页同一个骨架（列表行，`ListSkeleton.tsx`）。
  */
  /** 列表栏上点了「＋ 新建故事线」：清单底下出那一格（`NewStoryLineField`），用完收回去。 */
  const [creatingLine, setCreatingLine] = useState(false);
  /** 列表栏上那一格筛选框里的字（按名字筛线，作者 11-14 批的原型上有）。 */
  const [lineQuery, setLineQuery] = useRemembered("plan-tree:line-query", "");
  const countOf = (lineId: string) => present.nodes.filter((node) => node.lineId === lineId).length;
  const lineShadow = liveShadowOf(layers, { in: "storyLines" }, (id) => present.lines.find((one) => one.id === id)?.title);
  /** 线那一栏的绿影胶囊：排在一条真线（或最前）后面的，连同排在这几颗新线后面的（同一轮连着提了两条新线，C1 1.2）。 */
  const capsulesAfter = (afterId: string | null): (LiveGhost & LiveFaint)[] =>
    ghostsAfter(lineShadow, afterId).flatMap((ghost) => [ghost, ...(ghost.newId === undefined ? [] : capsulesAfter(ghost.newId))]);
  /** 新添的线（不是挪来的）在大纲里那几块，同样一条接一条（`GhostLineSection`）。 */
  const newLinesAfter = (afterId: string | null): (LiveGhost & LiveFaint & { newId: string })[] =>
    capsulesAfter(afterId).filter((ghost): ghost is LiveGhost & LiveFaint & { newId: string } => ghost.newId !== undefined);
  const newLines = [null, ...lines.map((line) => line.id)].flatMap((afterId) => newLinesAfter(afterId));

  /*
    左栏（作者 11-14 批的左侧导航，单子 order-left-rail：七页同一个骨架，`ListSkeleton.tsx`）。~~小字「线」+ 一排胶囊 + 底下常驻的「新建故事线」
    那一格~~ → 页名「故事线」+ 主按钮「＋ 新建故事线」、筛选框、分组「线 N ＋」、一行一条（全部 / 各条线，圆点、名字、「N 个节点」）。
    - 「新建故事线」进主按钮（单子原话）：点了才在清单底下出那一格、拿着焦点，建好一条或者空着按 Esc 就收回去；建线还是同一个 `createLine`。
    - 筛选框：exp 原型上有（作者「照它做，样子以截图为准」），按名字筛线；筛着时「全部」照旧在最上面。
    - 选中那一行白底细边框；live 的影子（改名、删、加）照旧画在这一行上（`liveMarkClass`），绿影那几颗照旧插在它后面。
  */
  const wantedLine = lineQuery.trim();
  const railLines = wantedLine === "" ? lines : lines.filter((line) => line.title.includes(wantedLine));
  const lineRow = (active: boolean) => `${LIST_ROW} w-[calc(100%-20px)] text-left ${active ? LIST_ROW_ON : LIST_ROW_OFF}`;
  const rail = (
    <>
      <ListHead title="故事线" action={<ListAction onClick={() => setCreatingLine(true)}>新建故事线</ListAction>} />
      <ListSearch aria-label="筛选故事线" placeholder="筛选故事线" value={lineQuery} onChange={(event) => setLineQuery(event.target.value)} />
      <div data-page-scroll="plan-tree:lines" className={`min-h-0 flex-1 overflow-y-auto ${RAIL_SCROLL_END.lane}`}>
        <ListSection title="线" count={lines.length} add={{ label: "新建一条故事线", onClick: () => setCreatingLine(true) }} />
        <div className="flex flex-col gap-[2px]">
          <button type="button" aria-pressed={viewLines === null} onClick={() => setLineFilter(null)} className={lineRow(viewLines === null)}>
            <span className={LIST_ROW_MARK} />
            <span className={`${LIST_ROW_NAME} ${viewLines === null ? "font-semibold" : ""}`}>全部</span>
            <span className={`${LIST_ROW_META} tabular-nums`}>{present.nodes.length}</span>
          </button>
          {/*
            故事线那四类提议（加、删、改名、挪）的影子画在这一行上（同原来那一栏：原位那一行罩红 / 改名逐字，新位置插一颗绿影胶囊）。线的主显示处
            就是这一行；大纲里那条线的抬头是同一个名字的回声，不追（CONTROL 10-05 定的口径）。
          */}
          {capsulesAfter(null).map((ghost, at) => (
            <LiveGhostCapsule key={`line-ghost-head-${at}`} ghost={ghost} />
          ))}
          {railLines.map((line) => {
            const mark = lineShadow.rows[line.id];
            const label = liveMarkLabel(mark, session.liveRecalled !== null);
            const active = viewLines !== null && viewLines.includes(line.id);
            return (
              <Fragment key={line.id}>
                {/*
                  行尾「× 🔒」（BATCHDELETE 第 1 步；作者「故事线侧栏每条线悬停出「删除」「锁」两颗……侧栏只摆按钮、调正页同一个处理」；11-15「统一成× 🔒↗ 吧」）：
                  指到这一行才出来，叠在「N 个节点」那一格上（那一格跟着隐掉，同章树那一行的字数）；锁着的线平时只露锁，「N 个节点」往左让出锁那一格。
                  两颗都不套在这一行的按钮里（按钮里不许再有按钮），挂在外面这一层上。× 走中间段头那一颗同一个处理（`deleteLine`：先问后端预检、同一个框、
                  底下那一行撤回），锁同一个目标（`story_line`）。~~侧栏不放锁、不放删除~~：10-21 那次把锁挪去段头是 fe 为了让开版式（85b2428），不是作者定的。
                  画着 AI 影子时不画 ×（大纲只读）。
                */}
                <div className="group/railline relative" onContextMenu={(event) => openLineMenu(line.id, "rail", event)}>
                {renamingLine?.id === line.id && renamingLine.at === "rail" ? (
                  lineNameField(
                    line.id,
                    <span className={LIST_ROW_MARK}>
                      <ListDot color={line.color} />
                    </span>,
                    `${LIST_ROW} w-[calc(100%-20px)]`,
                    "min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-(color:--c-4d4540) outline-none",
                  )
                ) : (
                <button
                  type="button"
                  data-live-mark={mark?.of}
                  data-live-faint={mark?.faint ? "" : undefined}
                  aria-pressed={active}
                  onClick={() => {
                    setLineFilter(line.id);
                    session.setLineId(line.id);
                  }}
                  className={mark === undefined ? lineRow(active) : `${LIST_ROW} w-[calc(100%-20px)] text-left ${liveMarkClass(mark)} text-(color:--c-4d4540)`}
                >
                  <span className={LIST_ROW_MARK}>
                    <ListDot color={line.color} />
                  </span>
                  <span className={`${LIST_ROW_NAME} ${active ? "font-semibold" : ""}`}>
                    <LiveName mark={mark} title={line.title} />
                  </span>
                  {label !== undefined && <span className="shrink-0 rounded bg-white/70 px-1 text-[11px] text-(color:--c-7d7268)">{label}</span>}
                  <span
                    data-rail-line-count=""
                    className={`${LIST_ROW_META} transition group-hover/railline:opacity-0 ${
                      lockLookOf(session, { kind: "story_line", id: line.id }) === "none" ? "" : "mr-[22px]"
                    }`}
                  >
                    {countOf(line.id)} 个节点
                  </span>
                </button>
                )}
                <span data-rail-line-actions={line.id} className="pointer-events-none absolute right-[16px] top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                  {!locked && (
                    <button
                      type="button"
                      aria-label={`删除「${line.title}」`}
                      title="删除这条故事线"
                      onClick={() => deleteLine(line)}
                      className="grid h-4 w-4 place-items-center rounded text-[13px] leading-none text-(color:--c-8d8277) opacity-0 transition hover:bg-white hover:text-(color:--c-a66060) focus-visible:pointer-events-auto focus-visible:bg-white focus-visible:opacity-100 group-hover/railline:pointer-events-auto group-hover/railline:opacity-100"
                    >
                      <Glyph name="close" />
                    </button>
                  )}
                  {/* 指到这一行才点得到：没锁时它看不见，叠在「N 个节点」上，平时也点得到的话，点那一行选线会点成上锁。 */}
                  <LockToggle target={{ kind: "story_line", id: line.id }} reveal="group-hover/railline:opacity-60" className="group-hover/railline:pointer-events-auto" />
                </span>
                </div>
                {capsulesAfter(line.id).map((ghost, at) => (
                  <LiveGhostCapsule key={`line-ghost-${line.id}-${at}`} ghost={ghost} />
                ))}
              </Fragment>
            );
          })}
          {wantedLine !== "" && railLines.length === 0 && <ListNote>没有名字里带「{wantedLine}」的线。</ListNote>}
        </div>
        {/*
          一条线都没有时那一格一直摆着（不用先点主按钮）：中间那一句说「先在左边〔新建故事线〕建一条」，作者第一眼要找得到它；建出第一条以后它收回去，
          再要就点「＋ 新建故事线」。
        */}
        {(creatingLine || lines.length === 0) && (
          <NewStoryLineField className="mx-[10px] mt-2" autoFocus={creatingLine} onCreate={createLine} onDone={() => setCreatingLine(false)} />
        )}
      </div>
    </>
  );

  const lineHeader = (line: StoryLine, grouped: boolean) => {
    const folded = grouped && collapsedLines.has(line.id) && !searching;
    return (
      /*
        右边那一小块（添节点、设置、删除，平时透明）放不下时折到下一行（大纲窄过 520，同节点行上那几枚小签）：多了「设置」那一颗（C2 B 步）
        之后，360 宽里线名会被挤成截断。折行只在真放不下时发生，宽的时候还是一行。
      */
      /*
        ~~放不下时折到下一行（`@max-[520px]/outline:flex-wrap`）~~：一折，齿轮那一块就掉到单独一行（通读清单 12-22 第 18 条，`shots/33-plan.png`）。现在不折：窄过 520 时「＋ 在末尾添节点」只露「＋」（字留给读屏），窄过 420 时
        「N 个节点」不画，都给线名让地方；还放不下（线名很长）才截线名（`min-w-0 truncate`，悬停看全）。
      */
      <header className={`group/line flex items-center gap-2 ${grouped ? "mb-1.5 border-b border-(color:--c-e7dfd5) pb-2" : "mb-3 pb-1"}`}>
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
            className="grid h-7 w-4 shrink-0 place-items-center text-(color:--c-8d8277) transition hover:text-(color:--c-6f6459)"
          >
            <Caret open={!folded} className="!text-[10px]" />
          </button>
        ) : null}
        <span aria-hidden="true" className={`shrink-0 rounded-full ${grouped ? "h-5 w-[5px]" : "h-7 w-1.5"}`} style={{ backgroundColor: shownData(line.color) }} />
        {renamingLine?.id === line.id && renamingLine.at === "head" ? (
          lineNameField(
            line.id,
            null,
            "flex min-w-0 flex-1 items-center gap-1.5 pr-0.5",
            `min-w-0 flex-1 border-0 bg-transparent p-0 font-serif text-(color:--c-2d3733) outline-none ${grouped ? "text-[19px]" : "text-[26px] leading-tight"}`,
          )
        ) : (
          <h2
            title={line.title}
            data-line-name={line.id}
            onDoubleClick={() => startLineRename(line.id, "head")}
            onContextMenu={(event) => openLineMenu(line.id, "head", event)}
            className={`min-w-0 truncate font-serif text-(color:--c-2d3733) ${grouped ? "text-[19px]" : "text-[26px] leading-tight"}`}
          >
            {line.title}
          </h2>
        )}
        {/*
          节点模板那一枚小签，一直摆着（作者 10-21：「故事计划里的故事线，模板还有字段在前端无法修改，只能ai改吗？这个应该前端也支持修改的。」）：
          前端本来就能改，入口是右边那颗齿轮，可它和「＋ 在末尾添节点」「×」一起平时透明、指到这一行才出来，颜色又淡，作者找不到。小签写这条线
          用的是什么模板（`lineTemplateWords`），点它就是那个设置框。
        */}
        <button
          type="button"
          data-line-template={line.id}
          title={templateFieldsWords(line.fields) ?? "给这条线的节点加几格字段（单选、多选、任意值）"}
          onClick={() => setSettingsLineId(line.id)}
          className="shrink-0 rounded-md bg-(color:--c-f1ebe3) px-1.5 text-[11.5px] leading-5 text-(color:--c-8a7f74) transition hover:bg-(color:--c-e9e0d4) hover:text-(color:--c-5f554c)"
        >
          {lineTemplateWords(line.fields)}
        </button>
        {/* 窄过 420 时让位给线名（左栏那一行本来就写着几个节点）：~~线名先截~~，四个字的线名在 360 里就剩两个字（12-23 整门槛 narrow-plan-views 红出来的）。 */}
        <span className="shrink-0 pt-1 text-[12px] tabular-nums text-(color:--c-8d8277) @max-[420px]/outline:hidden">{countOf(line.id)} 个节点</span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={session.bookElsewhere}
            title={session.bookElsewhere ? elsewhereStep("添节点") : undefined}
            onClick={() => appendTo(line.id)}
            // 名字写死（窄的时候只露「＋」，读屏照旧念全）：两段字拼起来的名字各家算法不一（jsdom 就拼不出中间那个空格）。
            aria-label="＋ 在末尾添节点"
            className={`rounded-md px-2 py-1 text-[12px] text-(color:--c-8e651f) transition hover:bg-white ${LINE_ACTION_HOVER}`}
          >
            ＋<span aria-hidden="true" className="@max-[520px]/outline:hidden"> 在末尾添节点</span>
          </button>
          {/*
            故事线设置（C2 B 步）：作用描述、节点模板。画着影子时也能打开看（框里整块只读）。**一直显示**（作者 10-21，同上那枚小签）；~~淡色~~——CONTROL 11-25 核了 10-21 原话：作者问的是模板字段前端能不能改、找不到这颗齿轮，「淡色」是当时实现的人配的，不是作者定的；默认主题对比度单（CONTRAST）换成 `--c-8d8277`（对窗口底 3.4:1）；
            ~~同「＋ 在末尾添节点」「×」一起平时透明~~。
          */}
          <button
            type="button"
            aria-label={`设置故事线「${line.title}」`}
            title="作用描述、节点模板"
            onClick={() => setSettingsLineId(line.id)}
            className="grid h-6 w-6 place-items-center rounded-md text-[13px] text-(color:--c-8d8277) transition hover:bg-white hover:text-(color:--c-6f6459)"
          >
            <Glyph name="settings" />
          </button>
          <button
            type="button"
            aria-label={`删除故事线「${line.title}」`}
            disabled={session.bookElsewhere}
            title={session.bookElsewhere ? elsewhereStep("删除故事线") : undefined}
            onClick={() => deleteLine(line)}
            className={`grid h-6 w-6 place-items-center rounded-md text-(color:--c-8d8277) transition hover:bg-white hover:text-(color:--c-a03c2e) ${LINE_ACTION_HOVER}`}
          >
            <Glyph name="close" />
          </button>
          {/*
            锁定（作者 10-21）：整条线的锁（锁一条线 = 锁它底下所有节点），这一行最右边；锁着一直显示，没锁时指到这一行才显（同「＋ 在末尾添节点」
            「×」）。~~摆在左栏那颗胶囊右边~~：那一列是一组「按线收窄」的开关，混进一颗锁就不是一列开关了，左栏也窄。
          */}
          <LockToggle target={{ kind: "story_line", id: line.id }} reveal="group-hover/line:opacity-60" />
        </span>
      </header>
    );
  };

  const lineBody = (line: StoryLine) => {
    const rows = trees.get(line.id) ?? [];
    // 这条线顶层那一组最前的绿影：它前面没有真行可挂，只有这里问得到。空线上新添第一个也画在这里（不画「从这里写第一个」那一行）。
    const head = ghostsAfter(shadowOf(line.id, null), null).map((ghost, at) => (
      <GhostBranch
        key={`root-${at}`}
        ghost={ghost}
        lineId={line.id}
        parentId={null}
        depth={0}
        below={ghost.node === undefined ? 0 : model.subtreeIds(present, ghost.node).size - 1}
      />
    ));
    if (rows.length > 0) return [...head, ...rows.map((row) => <OutlineRowView key={row.node.id} row={row} />)];
    if (head.length > 0) return head;
    if (searching) return <p className="py-2 pl-[34px] text-[13px] text-(color:--c-b3a89c)">这条线上没有搜到。</p>;
    return (
      <button
        type="button"
        disabled={session.bookElsewhere}
        title={session.bookElsewhere ? elsewhereStep("添节点") : undefined}
        onClick={() => appendTo(line.id)}
        className="my-1 flex w-full items-center gap-2 rounded-lg border border-dashed border-(color:--c-dcd2c6) px-3 py-2.5 text-left text-[13px] text-(color:--c-a0958a) transition hover:border-(color:--c-c69745) hover:bg-white/60 hover:text-(color:--c-8e651f)"
      >
        <span className="text-[15px] leading-none">＋</span>这条线还没有节点，从这里写第一个
      </button>
    );
  };

  /*
    一条故事线都没有：中间不画大纲、工具栏，右边的节点详情也不画，整块只有一句话说下一步（作者 2026-10-04：「没有添加故事线的时候，不要
    显示中间的故事线层次，会让人困惑」，原来那一页定的，照旧）。建出第一条线，这一块当场换成大纲。
  */
  /*
    新添的线那几块摆不摆：看「全部」时摆；只看一条线时，live 正看着的那一条落在这条新线上（镜头要它）才摆。每一块排在它「排在谁后面」
    那一条真线的后面（那一条没摆出来就排到最后）。
  */
  const shownNewLines = newLines.filter((ghost) => viewLines === null || camera.lines.includes(ghost.newId));
  const newLineSections = (afterId: string | null) =>
    newLinesAfter(afterId)
      .filter((ghost) => shownNewLines.includes(ghost))
      .map((ghost) => <GhostLineSection key={`new-line-${ghost.newId}`} ghost={ghost} />);
  const strandedNewLines = shownNewLines.filter(
    (ghost) => !newLinesAfter(null).includes(ghost) && !shownLines.some((line) => newLinesAfter(line.id).includes(ghost)),
  );
  const pane = lines.length === 0 && shownNewLines.length === 0 ? (
    <div className="min-h-0 flex-1 overflow-y-auto bg-(color:--c-f8f5f0) px-4 pt-4 pb-5 @min-[480px]:px-6 @min-[480px]:pt-5">
      <p className="max-w-[520px] rounded-2xl border border-dashed border-(color:--c-d8cfc4) bg-white/55 px-5 py-4 text-[13px] leading-6 text-(color:--c-8a7f74)">{NO_STORY_LINES_YET}</p>
    </div>
  ) : (
    /*
      大纲和详情交给 `StorySplit` 摆（左右排 / 上下排、中间那条能拖的线，作者 10-12）。两样都在这里画好递进去：拖线时只有那一层跟着每一帧重画，
      这一大块不订阅那两个数（`StorySplit.tsx` 文件头）。大纲那一块的高读那一层身上的 CSS 变量：没拖过是原来的按内容画、最多 60%。
    */
    <StorySplit
      onKeyDown={onPaneKey}
      outline={
      <main className="@container/outline flex h-[var(--story-outline-height,auto)] max-h-[var(--story-outline-max,60%)] min-h-0 min-w-0 shrink-0 flex-col border-b border-(color:--c-e0d7ce) bg-(color:--c-f8f5f0) @min-[700px]:h-auto @min-[700px]:max-h-none @min-[700px]:border-r @min-[700px]:border-b-0">
        <Toolbar
          blocked={session.bookElsewhere ? elsewhereStep("改大纲") : null}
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
          multi={<SelectToggle selection={selection} blocked={deleteBlocked} />}
          multiBar={
            <SelectBar
              selection={selection}
              blocked={deleteBlocked}
              busy={batchDelete.busy}
              note={batchDelete.note}
              onDelete={deletePicked}
              className="px-2 pt-2"
            />
          }
        />
        <div aria-live="polite" className="relative h-0 shrink-0">
          {hint !== null && (
            <p role="status" className="absolute left-1/2 top-0 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-(color:--c-3b2f24) px-3.5 py-1.5 text-[12.5px] text-(color:--c-fbecd0) shadow-[0_8px_22px_var(--c-r59-47-36-0_25)]">
              {hint.text}
            </p>
          )}
        </div>
        {/*
          底边那段余量（`2.5rem`；~~+ 底部协作栏那么高~~，（作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上））是滚动内容最后那一格垫块（`data-scroll-end`），不挂在这一层的 `pb` 上。
          ~~`pb-[calc(2.5rem+var(--collab-dock-space,0px))]`~~（作者 10-13：「这里UI显示有点交错」）：内边距算在盒子的最小高里，`min-h-0`
          压不掉它，协作栏一高（样例世界 229～249）树最矮就是 12 + 40 + 那么高。上下排时 `<main>` 装不下它，树从 `<main>` 底下伸出去，
          滚动内容画在下面节点详情的抬头上，两层字交错；左右排窗口矮时同样伸出这一块，外框（`PANE_FIT_CLASS` 的 `overflow-hidden`）多出
          一截能滚的高，点一个节点 `scrollIntoView` 把整块往上滚，工具条顶上被切掉。垫块只撑滚动内容、不撑这一层的最小高：滚到底时最后
          一项照旧停在协作栏上方，这一层最矮只剩 `pt-3`。上下排照旧垫协作栏那一截：大纲在上面不一定压不着——窗口矮、协作栏高时它的下沿
          照样在协作栏上沿底下（1440 × 700 没拖过：大纲下沿 462、协作栏上沿 451.5）。节点详情同一个改法（下面 `data-plan-details`）。
        */}
        <div
          ref={treeRef}
          role="tree"
          aria-label="故事线大纲"
          tabIndex={-1}
          data-page-scroll="plan-tree:outline"
          className="relative min-h-0 flex-1 overflow-y-auto px-4 pt-3 outline-none @min-[480px]/outline:px-7"
        >
          {(
            <div className="mx-auto max-w-[880px]">
              {newLineSections(null)}
              {shownLines.map((line) => {
                const folded = grouped && collapsedLines.has(line.id) && !searching;
                return (
                  <Fragment key={line.id}>
                    <section aria-label={line.title} className={grouped ? "mb-8" : ""}>
                      {lineHeader(line, grouped)}
                      {/* live 里改这条线的作用描述 / 节点模板（C2 B 步，`story_line.settings`）：抬头底下说清改了什么。 */}
                      <LineSettingsLive layers={layers} lineId={line.id} />
                      {!folded && <div data-outline-body={line.id}>{lineBody(line)}</div>}
                    </section>
                    {newLineSections(line.id)}
                  </Fragment>
                );
              })}
              {strandedNewLines.map((ghost) => (
                <GhostLineSection key={`new-line-${ghost.newId}`} ghost={ghost} />
              ))}
            </div>
          )}
          <div aria-hidden="true" data-scroll-end="" className="h-10" />
          {drag?.line != null && (
            // 插入线：左端缩进到将要落下的那一层，旁边一句话说清会变成什么。
            <div
              aria-hidden="true"
              data-drop-line=""
              className="pointer-events-none absolute z-20"
              style={{ top: drag.line.top - 1, left: drag.line.left, width: drag.line.width }}
            >
              <div className="h-[2px] rounded-full bg-(color:--c-b87819)" />
              <span className="absolute -left-[5px] -top-[4px] h-[10px] w-[10px] rounded-full border-2 border-(color:--c-b87819) bg-(color:--c-fffdf9)" />
              <span data-drop-label="" className="absolute bottom-2 left-1 whitespace-nowrap rounded-md bg-(color:--c-3b2f24) px-2 py-0.5 text-[12px] text-(color:--c-fbecd0) shadow-[0_4px_12px_var(--c-r59-47-36-0_25)]">
                {drag.line.label}
              </span>
            </div>
          )}
        </div>
      </main>
      }
      details={
      /*
        底边那段余量同大纲那棵树，是最后那一格垫块（~~`pb-[calc(1.25rem+var(--collab-dock-space,0px))]`~~；~~+ 底部协作栏那么高~~，（作者 11-14 · A：输入框挪进协作栏最底下，不再浮在中间那一栏上））：上下排时详情在最底下，大纲
        拖得高、协作栏又高，内边距撑出这一块的底，外框多出能滚的高，选节点时整块被滚上去、工具条顶上被切。
      */
      <div
        data-plan-details=""
        data-page-scroll={`plan-tree:details:${selectedNode?.id ?? ""}`}
        className="min-h-0 flex-1 overflow-y-auto bg-(color:--c-f3eee8) px-3 pt-4 @min-[480px]:px-5 @min-[480px]:pt-5"
      >
        {selectedNode !== undefined ? (
          <OutlineDetails
            work={work}
            node={selectedNode}
            number={nodeNumber(work, selectedNode.id)}
            edit={edit}
            onDelete={requestDelete}
            onLineSettings={setSettingsLineId}
          />
        ) : proposedNode !== null ? (
          <ProposedNodeDetails add={proposedNode} />
        ) : (
          <div className="rounded-2xl border border-dashed border-(color:--c-d8cfc4) bg-white/55 p-6 text-[13px] leading-6 text-(color:--c-a0958a)">
            点大纲里的一个节点，这里显示它的详情。
          </div>
        )}
        <div aria-hidden="true" data-scroll-end="" className="h-5" />
      </div>
      }
    />
  );

  const dragged = drag === null ? undefined : model.findNode(present, drag.id);
  const draggedBelow = dragged === undefined ? 0 : model.subtreeIds(present, dragged.id).size - 1;

  /*
    侧栏收着时那一条竖条（作者 11-21，单子 order-sidebar-strip，PLAN 第 1.2 节）：「全部」一条（图标同图标栏「故事线」、字「全」），一道细线，每条线一条
    （色点同那一行、字是线名头一个字）。当前那一条同那一行亮着的（没只看一条线是「全部」）。「筛选故事线」不照；新建线那一格、live 的影子不进。
    点了同点那一行（走 ref 里最新的那一份）。清单只认线、看哪几条线，不认节点和字：每打一个字不重算。
  */
  const inStrip = useRailInStrip();
  const shownList = useDataColor("list");
  const stripPickNow = (key: string) => {
    if (key === STRIP_ALL_LINES) {
      setLineFilter(null);
      return;
    }
    setLineFilter(key);
    session.setLineId(key);
  };
  const stripPickRef = useRef(stripPickNow);
  stripPickRef.current = stripPickNow;
  const stripPick = useCallback((key: string) => stripPickRef.current(key), []);
  const viewKey = viewLines === null ? null : viewLines.join("\n");
  const strip = useMemo<StripList | undefined>(() => {
    if (!inStrip) return undefined;
    const viewing = viewKey === null ? null : new Set(viewKey.split("\n"));
    const items: StripItem[] = [{ key: STRIP_ALL_LINES, glyph: "railLines", mark: "全", title: "全部", current: viewing === null }];
    for (const line of model.linesInOrder(present)) {
      items.push({ key: line.id, dot: shownList(line.color), mark: firstChar(line.title), title: line.title, current: viewing !== null && viewing.has(line.id), breakBefore: items.length === 1 });
    }
    return { label: "故事线", items, pick: stripPick };
  }, [inStrip, present, viewKey, shownList, stripPick]);

  const menuLine = lineMenuId === null ? undefined : lines.find((one) => lineMenuId.endsWith(`:${one.id}`));
  return (
    <RowCtx.Provider value={rowCtx}>
      {frame({ rail, pane, strip })}
      {lineMenu.menu !== null && menuLine !== undefined && lineMenuId !== null && (
        <RowMenu
          label={`故事线「${menuLine.title}」的菜单`}
          at={lineMenu.menu}
          onClose={lineMenu.close}
          items={[{ label: "重命名", blocked: edits.blocked("重命名"), act: () => startLineRename(menuLine.id, lineMenuId.startsWith("rail:") ? "rail" : "head") }]}
        />
      )}
      {drag !== null &&
        dragged !== undefined &&
        createPortal(
          <div
            aria-hidden="true"
            className={`pointer-events-none fixed ${LAYER.drag} flex max-w-[260px] items-center gap-2 rounded-xl bg-(color:--c-fffaf0)/95 px-3 py-1.5 text-[13px] text-(color:--c-403a35) shadow-[0_10px_26px_var(--c-r73-58-43-0_18)] ring-1 ring-(color:--c-d9b77a)/70`}
            style={{ left: drag.x + 14, top: drag.y + 12 }}
          >
            <span className="tabular-nums text-[12px] text-(color:--c-a0866a)">{nodeNumber(work, dragged.id)}</span>
            <span className="min-w-0 truncate font-medium">{dragged.title || "未命名节点"}</span>
            {draggedBelow > 0 && <span className="shrink-0 text-[12px] text-(color:--c-978c82)">+{draggedBelow}</span>}
          </div>,
          document.body,
        )}
      {batchDelete.dialog}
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
      {/* 挂在大纲那一块（`onPaneKey`）的 React 树外面：框里按 ⌘Z 是输入框自己的撤回，不冒上去撤大纲的节点。 */}
      {settingsLineId !== null && (
        <StoryLineSettings key={settingsLineId} lineId={settingsLineId} onClose={() => setSettingsLineId(null)} />
      )}
    </RowCtx.Provider>
  );
}
