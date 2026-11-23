import { usePageMemoryPeek, usePageMemoryWrite, useRemembered, useRestorePageScroll } from "../pageMemory";
import { useFocusHandoff, useTabFocused } from "../tabs/inTabs";
import { requestItemHistory } from "../history/itemHistoryRequest";
import { deleteWithUndo, deleteWithUndoAsync } from "../history/deleteUndo";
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
  useSyncExternalStore,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";
import { settingsDropImpacts, type SettingsDropImpacts } from "../settingsDropImpact";
import { useDraftHistory } from "../draftHistory";
import { lineAround, pastedText } from "../textChange";
import { FindReplaceBar } from "../FindReplaceBar";
import { ManuscriptToolbar } from "../ManuscriptToolbar";
import { beatCharacterCount, CHARACTER_COUNT_RULE, manuscriptCharacterCount, quotedText } from "../manuscript";
import { MIN_VISIBLE_CENTER_WIDTH, useHeaderPinned, usePageOnRight, usePanesSwapped } from "../appearance";
import { SQUEEZE_CLASS, squeezeProps, useSqueezeGuard } from "./centerSqueeze";
import { ChapterOverview } from "./ChapterOverview";
import { TURNING_NOTE } from "../atMention";
import type { RoundMention } from "../mentionLinks";
import { centerPaneStyle } from "./paneSwap";
import { LeftRail, RAIL_SCROLL_END, useRailInStrip } from "./LeftRail";
import { firstChar, type StripItem, type StripList } from "../tabs/ListStrip";
import { firstLiveMark, useLandOnReveal } from "../landing";
import { DIFF_SIDE } from "../diff";
import { buildWritingBrief } from "../writingBrief";
import { useFloatLayout } from "../floatLayout";
import { floatContextAdditions } from "../floatContext";
import type { AdoptBy, LiveDeckHandle } from "../agent/cardDecisions";
import {
  afterIdOf,
  chapterHeading,
  // 本文件里 `chapterLabel` 已经是那行小字的名字，进口时改个名，免得两者对撞。
  chapterLabel as modelChapterLabel,
  normalizeChapterTitle,
  UNVOLUMED_TITLE,
  nodeById,
  nodeLabel,
  noteTitle,
  planAfterIdOf,
  planPositionAfter,
  refOrdinalAt,
  relationLabel,
  subtreeOf,
  tensedCardById,
  positionAfter,
  timeTitle,
  versionAt,
  fieldValueAt,
  UNNAMED_CHAPTER,
  afterIdByPosition,
  chapterAfterIdOf,
  chapterPositionAfter,
  chapterSiblings,
  positionAfterByPosition,
  beatsInTextOrder,
  volumeBuckets,
  type VolumeBucket,
} from "../model";
import {
  applyContextOverrides,
  manualChangeCount,
  useChapter,
  useLiveLock,
  useSession,
  type Session,
} from "../session";
import { useDataColor } from "../theme/dataColor";
// 删卷、挪章那两处用（作者 09-30）。单独一行：上面那一段 import fe 那一边也在改。
import type { VolumeDissolvePlan } from "../session";
// 采纳 AI 改字段表 / 节点模板（EXP-BATCH4 P2）：会清掉值先问作者（同设置里删有值的字段那一个框），替 AI 按的那只手回 needs_author。单独几行，理由同上。
import type { AuthorStructureStep, WriteRefusal } from "../session";
import type { FieldDef } from "../types";
import { fetchCardCategoryFieldsImpact, fetchStoryLineFieldsImpact } from "../api/writes";
import { normalizeTemplate } from "../fieldTemplates";
import { aiDropWhy, dropsAny } from "../settingsDropImpact";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { SelectBar, SelectBox, SelectToggle, useBatchDelete, useListSelection, type PickState } from "./listSelection";
import {
  chaptersInBookOrder,
  charactersAfter,
  crossingBeat,
  crossingSentence,
  defaultSplitTitle,
  mergeTargets,
  nextInBook,
  SPLIT_HERE_LABEL,
  splitCandidates,
  type MergeSide,
  type SplitMode,
} from "../chapterSplit";
import { SplitConfirm } from "../ChapterStructureControls";
import { fieldDropMessage } from "./WorldSettingRail";
import { nodeDropMessage } from "../outline/StoryLineSettings";
import { HISTORY_WORD, STATUS_WORD } from "../statusWords";
import { RECALLED_MOVED_NOTE } from "./LiveHead";
import type { PlanNode, Volume } from "../types";
// 标签那一排、输入框提示跟着页面走（作者 11-14 · B，`composerPlaceholder`）。
import type { Surface } from "../types";
import { chapterOrderAfterDrop, chapterPlanNodeLabel, chapterPlanNodes, planNodesAnchoredAtBeat } from "../model";
import { timeDeleteConfirmText, timeDeleteImpact } from "../timeDelete";
import { batchDeleteMessage } from "../batchDeleteAsk";
import { invertedAfterMove } from "../timeMove";
import { noteFolderTitle } from "../noteFolders";
import { LAYER } from "../layers";
import { useChapterDrag } from "./chapterDrag";
import { NewStoryLineField, WorkTitleField } from "./Onboarding";
import { useExistenceGate } from "./ExistenceHost";
import { useTimeMoveGate } from "./TimeMoveHost";
import { usePicker } from "./PickerHost";
import { useHeaderReveal } from "./headerRevealHook";
import { focusables, trapTarget } from "../settings/focusTrap";
import {
  assembleContextList,
  buildContextList,
  chapterTextCount,
  contextSections,
  entrySignatures,
  renderContextList,
  renderContextSend,
  selectionQuote,
} from "../contextList";
import { pageRuleScopes } from "../ruleScopes";
import type {
  ContextEntry,
  ContextList,
  ContextSection,
  ContextSectionId,
} from "../contextList";
import {
  defaultMoments,
  materialPickerRows,
  outlinePickerRows,
  planNodePickerRows,
  settingPickerRows,
  type PickerRow,
} from "../pickers";
import { cardPickerRows, rowCard } from "../cardDirectory";
import { cardContext, type CardKind } from "../cardTemplates";
import type {
  CardCategory,
  Chapter,
  FieldValue,
  ManuscriptSelection,
  NarrativePoint,
  Work,
} from "../types";
import type { StoryTime } from "../model";
import {
  PlainTextManuscript,
  type ManuscriptBeatBand,
  type ManuscriptReveal,
} from "../PlainTextManuscript";
import {
  CARET_CLOSED,
  CARET_OPEN,
  Caret,
  Chevron,
  DISCLOSURE_MARK,
  DrawerCaret,
  Glyph,
  Kicker,
  Tag,
  TinyButton,
} from "../ui";
import { CollabThread, type PendingAsk } from "../agent/CollabThread";
import { SKILL_PICKERS, withForcedSkill, type ForcedSkill } from "../agent/forcedSkills";
import { cardQuote } from "../agent/quote";
import { SKILL_KINDS, type SkillKind } from "../settings/panel";
import { useFoldAnchor } from "../agent/foldAnchor";
import { readChangeList, wroteChangeList } from "../agent/changeListReads";
import { AUTO_RUNNING_TITLE, useAutoRunning } from "../agent/autoMode";
import { roundRunningTitle } from "../agent/roundRunning";
import { needsAuthorMarks, type NeedsAuthorMark } from "../agent/needsAuthor";
import { NewVolumeDialog } from "./NewVolumeDialog";
import { CollabHistory, type DirectoryMemory } from "../agent/CollabHistory";
import { CollabManage, useCollabManageRequests } from "../agent/CollabManage";
import { CollabPane, type LiveLanding, type PaneView } from "../agent/CollabPane";
import type { ThreadFilter } from "../agent/collabOutcome";
import type {
  LookupCardLabel,
  LookupPlanNodeDescendantCount,
} from "../agent/toolSummary";
import {
  ChangeListPanel,
  type ApplyEcho,
  type ChangeListPanelProps,
  type ChangePreview,
} from "../agent/ChangeListPanel";
import type { VersionDeckState } from "../agent/VersionDeck";
import { fetchChapterDeleteImpact, fetchDeletionImpact, type ChangeItemView, type ChapterDeleteImpact } from "../api/writes";
import { HeldRemovedNotices } from "./HeldRemoved";
import { PreviewManuscript } from "./PreviewManuscript";
import { accelLabel, isAccelKey } from "../platform";
import { imeComposing } from "../ime";
import { bucketsWithGhosts, ghostsAfter, liveBandsOf, liveBeatAnchorOf, liveBeatLabelsOf, liveFieldsOf, liveShadowOf, liveValueOf, type LiveFaint, type LiveLayer, type LiveRowMark } from "../liveShadow";
import type { LiveSpan } from "../liveTarget";
import {
  liveChangedLabel,
  LiveCharDiff,
  LiveGhostRow,
  LiveHit,
  LiveName,
  LiveValuePreviewOf,
  liveMarkClass,
  liveMarkLabel,
  useRevealLiveItem,
  type LivePreviewSide,
} from "./liveShadowUi";
import { useShownDiffView } from "./DiffViewPicker";
import { CollabPaneSlot, useAnsweredElsewhere, useCollabInstance, useNoteCollabRunning, useRevealItem } from "./CollabDock";
import { useOptionalTabs } from "../tabs/TabsProvider";
import { collabTarget, locateTab, threadLabel } from "../tabs/tabModel";
import { tabFullTitle } from "../tabs/tabPlaces";
import { collabFocus, focusChapterId, focusLabel, liveNowTimeId } from "../agent/focus";
import { newThreadId } from "../agent/activeThread";
import { moveChatDraft, NEW_CHAT_SLOT } from "../agent/chatDrafts";
import type { ProposalGrouping, RenderProposedItem } from "../agent/CollabRound";
import type { PickDirection } from "../agent/directions";
import { fetchOpenThread, putOpenThread, sameOpenThread, type OpenThread } from "../api/openThread";
import { loadThreadList } from "../agent/transport";
import { noteThreadTitles, useThreadTitle } from "../agent/threadTitles";
import { LANDING_MARGIN } from "../agent/roundTracking";
import { cardDescriptionKey, categoryNameOf, failedProposals, proposalsInCardOrder, ruleHead, sameSpotRuns } from "../changeList";
import type { InsertGroup, UndoApply, UndoWork, WorkText } from "../changeList";
import { lockStateOf, type LockTarget } from "../lockTouches";
import { LockButton, LockToggle, lockLookOf } from "./LockToggle";
import { useOptionalLiveDeckUi } from "./liveDeckUi";
import { lockKey } from "../locks";
import { lockViewOf, type LockView } from "../lockView";
import {
  SidebarBanner,
  UnifiedSidebar,
  type SidebarSection,
} from "./UnifiedSidebar";

/**
 * 卷与章树上那一行小字：这一卷 / 这一章的纲目，**只取第一行**。
 *
 * 这里是预览，不是摘要——一整段卷纲塞进 232px 的侧栏，这棵树就不再是一棵树了。
 * 第二行往下去故事计划的「卷与章」那一格看，右边那个箭头就是去那里的路。
 *
 * 纲目是空的（或者第一行本来就没有字）就**整行不画**，不画「还没写」占位：这棵树
 * 是作者一天里看得最多的一片，在一部还没写完的书上，每一行底下重复一遍他本来就
 * 知道的事，那不是提示，那是噪音。行高也跟着少一行，行数才对得上有几条纲目。
 */
function OutlinePreview({
  outline,
  subject,
  layers,
  side,
}: {
  outline: string;
  subject?: string;
  /** live 那几层、改得碎的句子留哪一版：由章树那一层递（`TreeRowContext`），~~这一格自己订阅会话~~（EXP-BATCH2 单 5 · M4）。 */
  layers: readonly LiveLayer[];
  side: LivePreviewSide;
}) {
  /*
    `subject`：这是哪一章的章纲（章那一行给，卷抬头那一处不给）。live 正看着这一章的「改章纲」时，这一格画那一整段的 diff（`LiveValuePreview`，
    CONTROL 10-05：预览行要画）。~~卷抬头那一行的卷纲预览也画~~——卷抬头是卷名、卷纲在创作页的回声，不追（规矩在 `LiveCell` 头上）。

    画 diff 的那一阵 `truncate` 换成 `line-clamp-1`：diff 那一层是 `pre-wrap`（换行算数），`truncate` 的不折行压不住它，一行会撑成好几行。
    原来那一行一个字都不变。**那一阵不带 `block`**：两个都写 `display`，`block` 在样式表里排在 `line-clamp-*` 后面，把它的
    `display: -webkit-box` 顶掉，行数限制就失效了（真浏览器量过：计划页节点那一行写的是 `block line-clamp-1`，算出来 `display: block`、
    摆了三行）。`line-clamp-1` 自己就是块级的。计划页那一行和别处那九处 `block line-clamp-*` 10-05 一并删了 `block`；同一个字面量里
    `line-clamp-*` 不许再和 `display` 那一族的类写在一起，`line-clamp-display.test.ts` 扫着全仓。
  */
  const live = subject === undefined ? null : liveValueOf(layers, subject);
  const first = outline.split("\n")[0];
  if (live === null && first.trim() === "") return null;
  return (
    <span className={`${live === null ? "block truncate" : "line-clamp-1"} text-[12px] leading-4 text-(color:--c-a79b8d)`}>
      {subject === undefined ? first : (
        <LiveValuePreviewOf layers={layers} side={side} subject={subject}>
          {first}
        </LiveValuePreviewOf>
      )}
    </span>
  );
}

/**
 * 删这一章之前，先把代价摆到作者眼前。
 *
 * **这一段是从大纲那一格整段搬过来的**（`VolumesWorkbench`），因为按钮搬过来了；
 * 删章的入口只有一个，摆它的那句话也就只该有一份。搬家没改一个字的措辞，理由在下
 * 面每一段里各自写着。
 *
 * 版式照「删时间点」那一处（`TimelineWorkbench` 的 `confirmDeletePoint`）：标题、
 * 空行、「会受影响：」、缩进两格的那几行数、空行、一句收尾。同一件事在两个地方长
 * 成两个样子，作者第二次读的时候得重新认一遍。
 *
 * **数是 0 的那一行照样印。**「0 处对应正文会消失」是一句有用的话：它回答的正是
 * 作者按下去之前心里的那个问题，答案是「这一项不用担心」。少印一行，作者得自己数
 * 缺了哪一项才知道那一项是 0——而他多半不会去数。（删线那一处的规矩正好相反：
 * 它的模型只含真实级联的两级，节拍与协作脉络压根不在回包里。）
 *
 * **最后那一句不许删。** 协作脉络本身不跟着删：`CollabHistory` 里那条脉络照样列
 * 出来，写明「已删除的章」，记录还在、能读不能接着说。不说这一句，作者会以为自己
 * 刚刚顺手删掉了一段谈过的话。
 *
 * `impact` 是 `null` 表示这一次没能算出来（预检读失败）。**不许当成 0 放行，也不
 * 拦住不让删**——摆确认，在这一格里明说这次没算出来，让作者自己决定（同
 * `ExistenceHost` 那道门的裁决）。当成 0 放行是把一次「不知道」画成了「没事」。
 */
function confirmDeleteChapter(
  title: string,
  impact: ChapterDeleteImpact | null,
): boolean {
  const affected =
    impact === null
      ? ["  这次没能算出来会带走多少东西。"]
      : [
          `  ${impact.textRefs} 处对应正文会消失`,
          `  ${impact.planNodes} 条计划安排会少掉它们的对应处`,
          `  ${impact.beats} 个节拍会跟着删掉`,
          `  ${impact.threads} 条协作脉络会失去它钉着的这一章`,
        ];
  return window.confirm(
    [
      `删除「${title}」？`,
      "",
      "会受影响：",
      ...affected,
      "",
      "这一章的正文会一起删掉。协作脉络本身不删，还能读。",
    ].join("\n"),
  );
}

/**
 * 删这一卷之前问一句（作者 2026-09-30：「参考侧边栏删除章节的方式，添加删除卷」）。版式照上面删章那一个：标题、空行、会发生的事。
 *
 * 要说清两件事：**里面的章去了哪儿、号变不变**（作者原话「默认卷中的内容保持章节数字不变」——作者按下去之前担心的正是这一句），
 * 和**卷纲跟着没了**（章并过去了，这一卷自己那一段纲目没有地方可去）。卷纲是空的也照说，同删章「数是 0 的那一行照样印」。
 * 前后都没有卷时章进「未分卷」，那三个字就是侧栏那一组的名字（`UNVOLUMED_TITLE`），不另起说法。
 *
 * 四样都是这一端手上的（卷名、并进哪一卷、几章），不像删章要等一次预检，所以这里是同步的。
 */
function confirmDissolveVolume({ volume, into, chapters }: VolumeDissolvePlan): boolean {
  const name = (one: Volume) => (one.title === "" ? "未命名卷" : one.title);
  return window.confirm(
    [
      `删除「${name(volume)}」？`,
      "",
      chapters === 0
        ? "这一卷里没有章。"
        : `里面的 ${chapters} 章会并进${into === null ? UNVOLUMED_TITLE : `「${name(into)}」`}（章的序号不变）。`,
      "这一卷的卷纲会一起删掉。",
    ].join("\n"),
  );
}

/**
 * 删这一拍之前问一句（作者 10-25：「侧边栏节拍hover上去显示删除按钮」；同删章、删卷那一族，`window.confirm`、标题、空行、会发生的事）。
 *
 * 要说清的是**正文不动**：节拍只是正文上划出来的一段，删掉的是这一道划分，字一个不少——作者按下去之前担心的正是这个。
 *
 * 计划节点的对应正文要是有一处起点或终点就是这一拍（`planNodesAnchoredAtBeat`），多说一句：删了以后那几处找不到这一拍。数是 0 就**不说这一句**
 * （不印「0 条」）：同删卷那一句的口径，没有受影响的就不提；数是会话手上的作品现数的，不猜。
 */
export function confirmDeleteBeat(title: string, anchoredNodes: number): boolean {
  return window.confirm(
    [
      `删除节拍「${title}」？`,
      "",
      "这一段正文不会删，只是不再分成这一拍。",
      ...(anchoredNodes > 0 ? [`${anchoredNodes} 条计划安排的对应正文指着它，删掉以后会找不到这一拍。`] : []),
    ].join("\n"),
  );
}

/**
 * 「去故事计划里改这一段纲目」——作者的原话是「点击右侧的箭头可以跳转到故事计划
 * 对应的卷与章的地方编辑」。
 *
 * **写没写过都在。** 只给有纲目的那几行画箭头，等于让作者先猜哪一行点得动，而还
 * 没写的那几行正是最需要这条路的。样子沿用节点详情里「跳转到第 N 处对应正文」那
 * 个方块箭头——同一件事在应用里只有一种画法。
 *
 * 给了 `onDelete` 就多长出一个 ×，和 ↗ 分踞这一行的**右上角与右下角**——作者
 * 2026-09-09 的原话：「即章节标题右上角 ↗ 右下角 x」。两条规矩缺一不可：
 *
 * - **× 不是 ↗ 的孩子，也不是那一行主按钮的孩子。** 按钮套按钮不是 DOM 里有的东
 *   西（同 `VariantA` 那个设定卡片的 `row`）。这里两颗都是那一行的兄弟，装在一根
 *   `flex-col` 里，`self-stretch justify-between` 把它们顶到那一行的两头。
 * - **两颗必须在对角，不能挨着。** 理由就是大纲那一格原本不肯放它的那一条：一次
 *   奔着 ↗ 去的手滑，不能落在删章上。分踞上下两角之后这条反对意见才算被回答。
 *
 * ~~**只有章给 ×，卷不给。**……一卷底下那些章往哪去，没有人裁过~~——作者 2026-09-30 裁了：「鼠标hover到卷上的时候，↗ 旁边
 * 也出现一个 x，点击后可以删除卷。默认卷中的内容保持章节数字不变」。门照旧开在参数上、不开在 `scope` 的分支里，卷那一行现在
 * 也传 `onDelete`（`session.dissolveVolume`）。× 两种 `scope` 一个样子、一个出现法（指到那一行才显）；卷上的 ↗ 照旧常显
 * （下面 `scope === "volume"` 那一支），所以卷那一行指上去是 ↗ 旁边多出一颗 ×，正是作者说的那样。
 */
function OutlineJump({
  scope,
  title,
  onJump,
  onDelete,
  lock,
}: {
  scope: "volume" | "chapter";
  title: string;
  /** ↗ 那一下（`session.openOutlineAt`）。~~这一格自己订阅会话~~：章树一章一颗，由那一层递（EXP-BATCH2 单 5 · M4）。 */
  onJump: () => void;
  onDelete?: () => void;
  /**
   * 锁那一颗，摆在 × 和 ↗ 中间（作者 11-15「统一成× 🔒↗ 吧」：七页行上那几颗一律从左到右删除、锁、跳过去）。~~锁是这一行最右边那一格、↗ 在它左边~~
   * （作者 10-21）——推翻了。× 和 ↗ 平时 `opacity-0` 照样占位，锁着的行平时只露锁，指上去另外两颗出来，锁不挪地方。
   */
  lock?: ReactNode;
  // ~~`merge`：「和下一章合并」那一颗（EXP-BATCH10 单 29）~~——作者 11-12 取消，合并挪到正文工具条拆章那一颗旁边（`ChapterStructureControls.tsx`）。
}) {
  const jump = (
    <button
      type="button"
      aria-label={`去故事计划改「${title}」的${scope === "volume" ? "卷纲" : "章纲"}`}
      onClick={onJump}
      /*
       * 和底下那颗 × 同一套：平时是淡的，指到这一行才实（作者 2026-09-09：「这个图标
       * 也改成 hover 上去显示」，「也」指的就是旁边那颗 ×）。`focus-visible` 那一支
       * 管键盘，不然 Tab 走过来的人面对的是一颗看不见的按钮。
       *
       * **用 `opacity-0`，不是条件渲染、不是 `hidden`。** 那颗按钮一进一出就改行宽，
       * 鼠标扫过整行的东西会左右跳；而且卷、章两行的 ↗ 右缘对齐（见下面卷那一行的
       * `pr-1`）立刻作废——一边有元素一边没有，根本无从对齐。
       *
       * ~~`group-hover:` 要祖先上有 `group` 才生效。章那一行本来就有；**卷那一行是这
       * 次跟着补上的**，漏了的话卷上这颗 ↗ 会永久不可见，而 jsdom 不算 CSS，整套单元
       * 测试一条都不会红。~~
       *
       * **卷那一行 2026-09-12 起不再悬停显形**。作者原话：「原本的卷上hover出现的跳转
       * 符号在+号右边，两个都设置为一直显示，不再响应hover事件hide&show。」——所以
       * `scope === "volume"` 那一支不带 `opacity-0` / `focus-visible:` / `group-hover:`
       * 这一套，一直是实的；卷那一行的 `group` 类跟着撤了（那一行子树里再没有别的
       * `group-*` 用户）。**章那一行不动**：作者只说了卷，章上的 ↗ 和 × 照旧指到那一行
       * 才显、`group` 类照旧在章那一行上。
       */
      /* `focus-visible:bg-white`：这一摞是叠在行上的，键盘走到它身上时它正压着字数
         那一格，没有底色就是两样字叠在一起。点击不触发 `focus-visible`，所以这一笔
         不会在鼠标那条路上冒出来。 */
      className={`grid h-6 w-6 shrink-0 place-items-center rounded-md text-(color:--c-b3a89c) transition hover:bg-white hover:text-(color:--c-9a5a00)${
        scope === "volume" ? "" : " opacity-0 focus-visible:bg-white focus-visible:opacity-100 group-hover:opacity-100"
      }`}
    >
      <Glyph name="arrow" />
    </button>
  );
  if (onDelete === undefined) {
    return (
      <span className="flex shrink-0 items-center gap-0.5">
        {lock}
        {jump}
      </span>
    );
  }
  return (
    /*
     * **这一摞就是章那一行的地板。** ↗ 是 `h-6`（24px）、× 是 `h-4`（16px），上下
     * 叠着；作者 2026-09-09 说「章节的 item 的高度有点高了」的时候，量出来没有纲目
     * 的那一行是 46px——不是里面那颗按钮撑的（`py-2` 时它只有 37px），是这一摞
     * ~~`gap-0.5 py-0.5`~~ 加上 24+16 正好 46。只收里面那颗按钮的 `py`，没有纲目的
     * 行一个像素都不会动。
     *
     * 所以把这一摞自己的 4px 上下内边距和 2px 间距撤掉，地板落到 40px。**两颗按钮
     * 的尺寸一个都没动**：可点面积是这个仓库反复付过代价的东西，行矮下去不该拿它换。
     * `justify-between` 还在——行被纲目撑高时，两颗仍旧一上一下贴着行的两端。
     */
    /*
      **两颗横着并排，不再竖着摞**（作者 2026-09-20：「现在列高太窄了。导致x按钮
      overflow了」）。

      为什么会窄：~~竖着摞的 24 + 16 = 40px 就是章那一行的地板~~——这句话在这一摞排在
      行里的时候成立。2026-09-20 把它挪出流、叠到行上之后（那一处的注释说了为什么），
      它就不再撑着行了，行落回按钮自己的 29px，而这一摞还是 40px，于是 × 掉到下一行去，
      压在下一章上面还点得着。

      两条路：把行撑回 40px，或者两颗横过来。**选横过来**：
      - 行高一个像素都不用加。作者这本书 300 章，行高每多 4px 就是一屏少看两章
        （CONTROL 2026-09-20 点名的代价），而竖排要的是 +11px；
      - 两颗按钮**自己的尺寸一个没动**（24 和 16）——可点面积是这个仓库反复付过代价的
        东西，行矮下去不该拿它换；
      - ↗ 仍旧是最右边那一颗，卷、章两行的 ↗ 右缘照旧对齐（× 排在它左边；11-15 起锁夹在两颗中间，见 `lock`）。

      ~~`justify-between self-stretch`（行被纲目撑高时两颗一上一下贴着行的两端）~~随这
      一次作废：横排之后它们在行里竖直居中，纲目把行撑高也不会把两颗拉开。
    */
    <span className="flex shrink-0 items-center gap-0.5">
      {/* × 排在最左（11-15 起「× 🔒 ↗」，锁在中间）：右边那一颗 ↗ 要和卷那一行的 ↗ 对齐。

          平时是淡的，指到这一行才实：删章不该是一行里第二显眼的东西。
          `focus-visible` 那一支管键盘——只靠 `group-hover` 的话，Tab 走过来的人
          面对的是一颗看不见的按钮。 */}
      <button
        type="button"
        aria-label={`删除「${title}」`}
        onClick={onDelete}
        className="grid h-4 w-4 shrink-0 place-items-center rounded text-[13px] leading-none text-(color:--c-bdb1a5) opacity-0 transition hover:bg-white hover:text-(color:--c-a66060) focus-visible:bg-white focus-visible:opacity-100 group-hover:opacity-100"
      >
        <Glyph name="close" />
      </button>
      {lock}
      {jump}
    </span>
  );
}

// ~~`NewVolumeDialog`~~ 搬到 `NewVolumeDialog.tsx`（作者 11-14 批的左侧导航：大纲页列表栏上也开它）。

/**
 * 树里「＋ 添加节奏」「＋ 添加章」那两行的虚线外框。两行 10-04 起是两种东西（一个是输入框、一个是按钮），样子还是同一个：
 * 类写一份，挨着的两行才不会各调各的。
 */
const ADD_ROW_FRAME =
  "mt-1 flex w-full items-center gap-2 rounded-md border border-dashed border-(color:--c-cfc4b8) px-2 py-1.5 transition";

/**
 * 树里那一行虚线框：节拍底下的「＋ 添加节奏」。
 *
 * ~~节拍底下的「＋ 添加节奏」和每一卷末尾的「＋ 添加章」是**同一个**它。~~ ~~作者 2026-09-14：「删掉卷标
 * 题旁的新建章按钮。改成每卷末尾一行「+ 添加章」，交互照抄「+ 添加节奏」：点上去输入章名，有字时右侧出现 ✓，
 * 点 ✓ 建新章。」调度那一头加了一句「复用添加节奏那套，不要另写一份」——所以从前长在节拍那一处的输入框、✓、
 * 回车、Esc 整个搬到了这里，两处各递自己的名字和「按下去建什么」。~~
 *
 * **作者 2026-10-04 把章那一半拆走了**：「点击添加章的时候，先创建好新章节（默认名 未命名）、再进入章名编辑
 * 模式 默认全选文本，可以直接输入文字替换，旁边仍然有 ✅ 号」——章那一行不再先敲字，点一下就建，改名挪到新那
 * 一章自己那一行上（`ChapterNameField`）。节拍这一半作者没说，照旧是先敲字再建。外框那一串类留成一份
 * （`ADD_ROW_FRAME`），两行看着还是同一种虚线框。
 *
 * ~~框里敲了一半的字存在**这一格自己身上**：每一卷各一格，互不串。~~（章那一半拆走之后只剩节拍这一格。）节拍
 * 那一格跟着那一章走——从前它存在树上，换一章，敲了一半的字会跟过去。
 *
 * `onAdd` 回 `false` 是「没建成」（节拍那边会话拒了），字留在框里给作者再试；别的都算建成，
 * 框清空。
 */
function AddRowField({
  label,
  placeholder,
  confirmLabel,
  onAdd,
}: {
  /** 输入框的可访问名。 */
  label: string;
  placeholder: string;
  /** ✓ 的可访问名。 */
  confirmLabel: string;
  onAdd: (title: string) => boolean | void;
}) {
  const [title, setTitle] = useState("");
  // 那颗 ✓ 看不看得见、按不按得下，读的是**同一个**它。见那颗按钮里的注释。
  const addable = title.trim() !== "";
  const add = () => {
    // 空的不往下递。节拍那边会话自己也挡（`addBeat` 先 trim）。~~章那边不挡——`createChapter`
    // 得还一个 id，「真要挡得由调用方在按下去之前挡」（见它头上）。挡在这一处，两边一样。~~ 章那一半 10-04
    // 拆走了，同一道挡跟着去了 `ChapterNameField`（空名不往 `renameChapter` 递）。
    if (!addable) return;
    if (onAdd(title) === false) return;
    setTitle("");
  };
  return (
    <div className={ADD_ROW_FRAME}>
      <span className="w-2.5 text-center text-[14px] text-(color:--c-b29f89)">＋</span>
      <input
        aria-label={label}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          // 输入法选字时的回车 / Esc 是给输入法的，不是给这个框的（`ime.ts`）。
          if (imeComposing(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
          if (event.key === "Escape") setTitle("");
        }}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent font-mono text-[12px] text-(color:--c-6f655c) outline-none placeholder:text-(color:--c-aa9e92)"
      />
      <button
        type="button"
        aria-label={confirmLabel}
        disabled={!addable}
        onClick={add}
        className={`${
          addable ? "" : "invisible "
        }grid h-5 w-5 place-items-center rounded-md text-[14px] text-(color:--c-8e651f)`}
      >
        {/*
          从前没输入的时候这里印的是一根「—」。作者 2026-09-09 已经
          为侧栏字数裁过一次：「没有字数的时候不显示 -」——一根旁边
          没有任何字说明它在说什么的破折号，读不出意思。这一颗是同一
          件事：它旁边那个输入框是空的，破折号不比 ✓ 多说明任何东西。

          按钮本身不撤（撤了这一行会左右跳），改成**一直是 ✓**。

          ~~空的时候 `disabled` 淡着：能不能按看颜色和光标。~~ ~~同一天
          作者又往前推了一步：「当且仅当添加节奏hover，并且上方输入文
          字后，对勾符号才可见。」——所以四格里只有「悬停 + 有字」那
          一格看得见，其余三格 `invisible`。~~ 淡色那一条是被那一步带着
          作废的，这一半今天仍然成立：`disabled` 的时候它根本不显形，
          `disabled:text-` 是一条永远看不到的样式，撤掉了就别加回来。

          **2026-09-11 作者把悬停那一半推翻了**：「只要添加节拍这里有
          字，右侧就要显示对勾。去掉hover判断机制。」——四格塌成两格：
          **有字就看得见，没字就 `invisible`，悬停不管。** 这一行原来带
          着一个 `group` 类，只为让这里的 `group-hover:` 认得祖先；那一
          支拆掉之后它没有别的用户（这一行的子树里只有 ＋、输入框和这颗
          按钮），跟着一起撤了。

          **是 `invisible` 不是不渲染**——撤掉这颗按钮，这一行的宽度
          会跟着输入框里有没有字左右跳，那正是上面刚为「一直是 ✓」付
          过的学费。

          「有字」是 `addable`（`title.trim() !== ""`），
          `disabled` 读的也是它——**同一句判断**：分成两句的话，敲三个
          空格就会有一颗看得见、按下去没反应的 ✓。

          ~~`visibility: hidden` 的元素不在 Tab 序里，所以藏起来的这几格
          键盘走不到这颗按钮（这一点和 `:230` 那颗删除按钮不同，那颗
          用的是 `opacity-0`，藏着还能聚焦）。加节奏于是全靠输入框里
          那一下回车，它自己有一条判据钉着。~~ 2026-09-11 之后这句不对
          了：有字的时候 ✓ 看得见、在 Tab 序里，键盘**走得到**它。没字
          的时候它仍是 `invisible`、不在 Tab 序里——但那时它本来就
          `disabled`，走到了也按不下去，没少一条路。输入框里那一下回车
          照旧是最短的那一条，它自己有一条判据钉着。

          `disabled` 留着不动，它不是装饰：**看不看得见是样式那一侧的
          事，能不能按是行为这一侧的事**，两侧各挡一次。哪天有人把上
          面那个三元条件改松了，这一句还在原地拦着。
        */}
        ✓
      </button>
    </div>
  );
}

/**
 * 左栏章那一行的就地改名：「＋ 添加章」和空书引导那颗「建第一章」（2026-10-05 起同一条，`createUnnamedChapterIn`）建出来的那一章，
 * 那一行当场变成它。作者 2026-10-04：「点击添加章的时候，先创建好新章
 * 节（默认名 未命名）、再进入章名编辑模式 默认全选文本，可以直接输入文字替换，旁边仍然有 ✅ 号」。
 *
 * 路数照节拍那一行的改名（`editingBeatId` / `confirmRename`）：进编辑那一下 `focus()` + `select()`（在 `StructureTree` 的
 * effect 里），回车和 ✓ 是同一件事——落名字、退出编辑；Esc 是不落、退出。
 *
 * - **空的时候 ✓ 按不下去、回车也不落**，照「＋ 添加章」原来那一格（`AddRowField` 的 `addable`）：看不看得见、按不按得下读的是
 *   **同一句**判断（`namable`），藏用 `invisible`、不撤（撤了这一行会左右跳）。来由都写在 `AddRowField` 那颗 ✓ 里。
 * - **点别处和 Esc 一样：不改名、退出编辑**，那一章就叫「未命名」（作者原话没说点别处，这一条是 CONTROL 10-04 派单时定的）。
 *   不算确认，照节拍那一行：它没有 `onBlur`，点别处从来不落名字（它点别处也不一定关框，要等选中那一拍被撤掉；这里单子要「退出
 *   编辑」，所以关）。正文抬头那个章名框是反过来的（`onBlur` 落名字），这里没照它：两处挨着却一处点走就存、一处点走就丢，是这
 *   一条的代价，记在这儿。
 * - **切到别的程序不算点别处**：窗口失焦也会给框派一次 `blur`，那一刻 `document.hasFocus()` 是 `false`。不挡的话作者切出去查个
 *   名字，回来框没了、敲了一半的字跟着丢；挡住之后焦点还在框里，切回来接着敲。
 * - **✓ 按下去时框不失焦**（`onMouseDown` 里 `preventDefault`）：不然按下那一刻框先 `blur`、上面那一条把编辑关了，✓ 跟着这一
 *   行一起撤掉，松手时 `click` 落了空，这颗 ✓ 永远点不着。（只在真浏览器里会：jsdom 的 `fireEvent.click` 不挪焦点，e2e 点的那一
 *   下守着它。）
 */
function ChapterNameField({
  lead,
  label,
  inputRef,
  value,
  onChange,
  onConfirm,
  onCancel,
}: {
  /** 名字左边那两格（「·」/ ▼ 和号），照章那一行原样摆，进出编辑这一行左边不挪。 */
  lead: ReactNode;
  /** 输入框的可访问名；✓ 的是它前面加「确认」。 */
  label: string;
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (value: string) => void;
  /** 落名字。空的到不了这里。 */
  onConfirm: () => void;
  /** 不落、退出编辑（Esc、点别处）。 */
  onCancel: () => void;
}) {
  const namable = value.trim() !== "";
  const confirm = () => {
    if (!namable) return;
    onConfirm();
  };
  return (
    /* 外形照章那一行那颗主按钮（`gap-1.5`、`py-1`、`pr-0.5`、撑满行高），名字那一格换成输入框、字数那一格换成 ✓。 */
    <div className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch py-1 pl-0 pr-0.5">
      {lead}
      <input
        ref={inputRef}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // 输入法选字时的回车 / Esc 是给输入法的，不是给这个框的（`ime.ts`）。
          if (imeComposing(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            confirm();
          }
          if (event.key === "Escape") onCancel();
        }}
        onBlur={() => {
          if (!document.hasFocus()) return;
          onCancel();
        }}
        className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[14px] font-semibold text-(color:--c-2c3734) outline-none"
      />
      <button
        type="button"
        aria-label={`确认${label}`}
        disabled={!namable}
        onMouseDown={(event) => event.preventDefault()}
        onClick={confirm}
        className={`${
          namable ? "" : "invisible "
        }grid h-5 w-5 shrink-0 place-items-center rounded-md bg-white/80 text-[14px] text-(color:--c-8e651f) shadow-sm`}
      >
        ✓
      </button>
    </div>
  );
}

/** 拖着一章停在一卷折起来的抬头上多久，那一卷自己展开（ms，见 `StructureTree` 里 `dropHead` 那一段）。 */
const DROP_UNFOLD_MS = 600;

/**
 * 章树递给每一章那一行的那一份（`ChapterRow`，EXP-BATCH2 单 5 · M4）：点下去那几下（读章树那一层最新的那一份）、live 那几层、章纲预览留哪一版、
 * 看历史修改时按不下去那一句、锁的样子。跟着 live、锁、在途那几把换；作者打字时一样都不换。
 */
type TreeRowCtx = {
  acts: {
    select: (id: string) => void;
    beginDrag: (id: string, event: ReactPointerEvent<HTMLElement>) => void;
    jump: (id: string) => void;
    remove: (id: string) => void;
    toggleLock: (target: LockTarget) => void;
    /** 多选开着时行前那个勾（`useListSelection.pick`，BATCHDELETE 第 4 步）。 */
    pick: (ids: readonly string[], checked: boolean, shift: boolean) => void;
  };
  layers: readonly LiveLayer[];
  previewSide: LivePreviewSide;
  recalled: boolean;
  lockView: (target: LockTarget) => LockView;
  lockBlocked: string | null;
};
const TreeRowContext = createContext<TreeRowCtx | null>(null);
function useTreeRowContext(): TreeRowCtx {
  const value = useContext(TreeRowContext);
  if (value === null) throw new Error("ChapterRow 只在章树里画（`StructureTree` 递 `TreeRowContext`）");
  return value;
}

/**
 * 章树上一章那一行（EXP-BATCH2 单 5 · M4，exp W8）。**照它自己的数据 memo**：~~整棵树一个组件、每打一个字 310 行全画一遍~~（310 章 180 万字的书上
 * 每个字 76–82 ms 脚本，真浏览器采样）。这一行要画的都由 props 递进来（号、名字、字数、当前不当前、记号……），点下去那几下、live 那几层、锁走
 * `TreeRowContext`（章树那一层读一次，跟着那几样换）；这一行自己不订阅会话——它里面那几格（章纲预览、↗ ×、锁）也不订阅。
 *
 * 改名那一支、这一章的节拍那一块、排在它后面的绿影由章树那一层拼好递进来（`rename` / `beats` / `ghosts`，没有就是 `null`）：它们用着那一层的
 * 一堆状态（改着的节拍、颜色板……），只在打开的那一章、正改名的那一章有。
 */
const ChapterRow = memo(function ChapterRow({
  item,
  number,
  name,
  label,
  count,
  current,
  beatsFolded,
  dragging,
  draggable,
  dimmed,
  mark,
  rename,
  beats,
  ghosts,
  pick,
}: {
  item: Chapter;
  number: string;
  name: string;
  /** ↗ × 那两句话里的名字（「第3章 青绫纸」，同 `chapterLabel`）。 */
  label: string;
  count: number;
  current: boolean;
  beatsFolded: boolean;
  dragging: boolean;
  draggable: boolean;
  dimmed: boolean;
  mark: (LiveRowMark & LiveFaint) | undefined;
  rename: ReactNode;
  beats: ReactNode;
  ghosts: ReactNode;
  /** 多选开着时这一章勾没勾（`null` = 多选没开，行前没有勾）。一个字串、不是对象：310 行照旧按 props 一样就不重画。 */
  pick: PickState | null;
}) {
  const ctx = useTreeRowContext();
  const lockTarget = useMemo<LockTarget>(() => ({ kind: "chapter", id: item.id }), [item.id]);
  const lockView = ctx.lockView(lockTarget);
  const onLock = useCallback(() => ctx.acts.toggleLock(lockTarget), [ctx, lockTarget]);
  const { glyph: handleGlyph, tone: handleTone } = chapterHandle(current, beatsFolded);
  const numberCell = <ChapterNumberCell current={current} number={number} />;
  return (
    /* 正拖着的就是这一章：它原地留一个淡的虚影（连同它展开的节拍），跟着指针走的是底下那一行半透明的。 */
    <div data-tree-row={item.id} data-chapter-block={item.id} className={dragging ? "opacity-40" : undefined}>
      <div
        data-chapter-row=""
        data-live-mark={mark?.of}
        // 浅的那几层（本轮走过的那几处）：落到改动上时不认它（`landing.ts` 的 `firstLiveMark`）。
        data-live-faint={mark?.faint ? "" : undefined}
        /*
          记号那几档**顶掉**「当前章 / 悬停」那一档，不和它拼在一起：两边都写
          `bg-`，谁赢看的是生成的样式表里谁在后面，那不是这里说了算的。
        */
        /* `relative` 是给底下那一摞 ↗ × 的：它 2026-09-20 起**叠在这一行
           上**、不再占位（见那一处的注释）。 */
        /* 正拖着的就是这一行：它不吃悬停那一套（`group` 撤掉、悬停底色不给）。指针被捕获在它的「·」上，浏览器一路把它
           算作「指着」，不撤的话原地那个淡虚影上一直亮着 × ↗ 和悬停底色，字数也藏着。 */
        // 七页同一个骨架的列表行（作者 11-14 批的左侧导航）：选中白底细边框、悬停半透明白底；行高和行里那几格照旧（作者 09-20「行高和行内其它元素别动」）。
        className={`${dragging ? "" : "group "}relative mb-[2px] flex items-center gap-1 rounded-lg border pr-1 transition ${
          dimmed ? "pointer-events-none opacity-35" : ""
        } ${
          mark !== undefined
            ? `border-transparent ${liveMarkClass(mark)}`
            : current
              ? "border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) shadow-sm"
              : dragging
                ? "border-transparent"
                : "border-transparent hover:bg-(color:--c-fffdf9)/60"
        }`}
      >
        {/* 多选开着时行前那个勾（BATCHDELETE 第 4 步，`listSelection.tsx`）：勾的是这一章；按着 Shift 点勾上一段。点它不切章、不拖。 */}
        {pick !== null && (
          <SelectBox
            label={`选中「${label}」`}
            state={pick}
            onPick={(checked, shift) => ctx.acts.pick([item.id], checked, shift)}
            // 和卷那一行的勾左沿对齐（树 10px + 行的边框 1px + 4px = 卷那一行的 `pl-1` 4px + 1px）。
            className="ml-1"
          />
        )}
        {rename !== null ? (
          rename
        ) : (
        <button
          type="button"
          aria-expanded={current ? !beatsFolded : undefined}
          // 点当前章：收 / 开它的节拍；点别的章：切过去（那一下照章树那一层最新的那一份做，`TreeRowContext.acts`）。
          onClick={() => ctx.acts.select(item.id)}
          /*
           * `py-2` → `py-1`：作者 2026-09-09「可以适当减小显得紧凑一些」。
           * 上下各收 4px，有纲目的那一行 53 → 45。
           *
           * `self-stretch` 是跟着这一收补上的，不是顺手加的：外层是
           * `items-center`，按钮从前只有自己内容那么高（37px，行 46px），
           * 收成 29px 之后行里上下各会多出 5.5px 点不着的死区。撑满之后
           * 可点高度是整行的 40px——比改之前的 37px 还大一点。
           */
          /*
           * 横向那几格：**`gap-2` → `gap-1.5`、`px-2.5` → `pl-2.5 pr-0.5`**
           * （作者 2026-09-20：「标题显示出的字数太少，总字数更往右移动，缩小
           * 字数数字与功能按钮之间的gap」）。
           *
           * 这一行是一笔算得出来的账，232px 的侧栏里一格挨一格：左右两头的
           * 内边距 8 + 9、按钮自己的 `px-2.5` 20、▼/· 13、号 16、三道 `gap-2`
           * 24、字数 20（四位数 27）、↗ × 那一摞 24、行的 `gap-1` + `pr-1` 8。
           * 剩给标题的只有 **90px**（作者那本书四位数字数时 83px ≈ 5.9 个 14px
           * 的字）——截图上「4 杀人与复… 3919」削到五个字就是这么来的。
           *
           * 动的只有**空隙**，一格东西都没少、字号行高一个没改：
           * - 右内边距 10 → 2：标题多 8px，字数**整体右移 8px**，它和 ↗ 之间
           *   那道空隙 14 → 6（作者要的「缩小 gap」就是这一道：10px 是按钮自己
           *   的内边距，4px 才是行的 `gap-1`）；
           * - 三道横向间隙 8 → 6：标题再多 6px。
           *
           * 合起来标题 90 → 104（四位数时 83 → 97），**多一个字**。这已经是
           * 作者提的那个办法能挖出来的全部：再往上只能动侧栏 232px 这个宽度、
           * 或者字数那一格的字号——两样作者都没说，别顺手改。
           *
           * **`pr-0.5` 不许收成 `pr-0`**：那 2px 是字数右边最后一点呼吸，收光
           * 之后四位数会贴着按钮那一摞的左沿。
           *
           * 行高与 `py-1` / `self-stretch` 一个字没动（作者：「行高和行内其它
           * 元素别动」），可点高度照旧是整行 40px，理由见上面那一段。
           *
           * **左内边距 2026-09-30 挪进了底下那个「·」**（`pl-2.5` → 按钮 `pl-0`、「·」那一格
           * `pl-2.5`）：那一格是拖章的抓手，左边那 10px 要算在它的热区里。「·」离行左沿还是
           * 10px，一个像素都没挪，上面那笔账照旧。
           */
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch rounded-lg py-1 pl-0 pr-0.5 text-left"
        >
          {/* ▼ 从 13px 收到 11px（作者 2026-09-14：「那个 ▼ 开关图标，小一到两号」）。只收
              ▼ 那一支：「·」本来就只是一个点，跟着收会淡得看不见。节拍收起来时换成 ►，
              同一个字号（见上面 `beatsFoldedFor`）。

              **这一格是拖章的抓手**（作者 2026-09-30：「cursor移动到章节左侧的 · 附近时会变成可
              移动光标」）：热区是「·」连同它左边那 10px、上下撑满这一行（`-my-1 py-1` 把按钮的上下
              内边距也吃进来），别的地方都不是——整行都能拖的话，作者点一下章名切章时手一抖就挪了。
              按下没挪出门槛就松手，还是这颗按钮原来那一下（切章 / 收节拍）。拖不动的时候（live、
              冻着）不给抓手光标。 */}
          <span
            data-drag-handle=""
            onPointerDown={(event) => ctx.acts.beginDrag(item.id, event)}
            className={`-my-1 flex items-center self-stretch py-1 pl-2.5 ${draggable ? "cursor-grab" : ""} ${handleTone}`}
          >
            {handleGlyph}
          </span>
          {/* 编号与章名是两个 part，所以两个 span：编号走
              等宽数字 + 字距，章名走正文字号。同一个 <span> 里
              换不了字形。

              号那一格**留够两位数的宽再右对齐**，否则一位数的章和两
              位数的章，右边章名的左边缘差一个数字（作者 2026-09-10
              报的「对不齐啊」：《巡夜录》有 11 章，第 10 行起整列往
              右错开）。

              宽度是 `2ch + 0.16em` 而不是 `2ch`：`tracking-[0.08em]`
              在**每个**数字后面都补一格，所以两位数占的是
              2×(1ch + 0.08em)，只留 2ch 还差那两格字距。`tabular-nums`
              保证每个数字等宽，这笔账才算得准——别删它。

              是**最小**宽度不是固定宽度：写到第 100 章那一格自己撑
              开，撑开之后那一列一起右移，仍然是齐的。 */}
          {numberCell}
          <span className="flex min-w-0 flex-1 flex-col">
            {/*
              章名这一格**贴着字收窄**（`self-start max-w-full`；~~撑满 flex-1 那一格~~）：长名字照旧在那一格的右沿出省略号，短名字的盒子只有字那么宽。
              为什么（单 29）：指到这一行时右边叠着的那一摞多了「和下一章合并」一颗、宽了 18px；没有字数的章（空章）章名那一格一直铺到右沿，
              它的正中落进了那一摞里——「点章名」点到的是合章那一颗（e2e 点章名点的就是正中：author-split-merge 点空章「对质」红在这儿，
              auto-stop、adopt-on-backend-auto 也点「对质」）。点的地方本来就在整行那一颗按钮里，收窄的只是这一格的盒子：切章、行高、截断都不变。
            */}
            <span
              className={`max-w-full self-start truncate text-[13.5px] ${
                current
                  ? "font-semibold text-(color:--c-38332e)"
                  : "text-(color:--c-4d4540)"
              }`}
            >
              {/* **只补名字这一半**，不走 `chapterLabel`：号已经由左
                  边那一格单独画了（上面那个 `.number`），这里再拼一个
                  进去就成了「3 第3章 青绫纸」。 */}
              <LiveName
                mark={mark}
                title={name || UNNAMED_CHAPTER}
              />
            </span>
            <OutlinePreview outline={item.outline} subject={item.id} layers={ctx.layers} side={ctx.previewSide} />
          </span>
          {/*
            一个字都没有就**整格不渲染**（作者 2026-09-09：「没有字数的
            时候不显示 -」）。不是渲染空串：空串是一个没有字的元素，屏幕上
            看不出来，读屏器那边却还报得出一格。

            正文抬头那个「0 字」不跟着改：作者反对的是**那根破折号**，不是
            数字 0。抬头上「0 字」是一句读得出来的话；侧栏这里一根孤零零的
            「—」不是——它旁边没有任何字说明它在说什么。
          */}
          {/*
            画着影子的时候这一格让给那句短话：232px 一行里塞不下「号 + 名字 +
            字数 + 那句话 + ↗ ×」，先被挤掉的是名字（1024 的截图上「青绫纸」
            削成了「青...」）。这一刻要说的是这一行在被动，字数不是。
          */}
          {/*
            **指到这一行时字数让位给 ↗ ×**（2026-09-20）。两样东西叠在同一
            处，所以是一次原地交换，不是谁把谁挤走：行宽一个像素都不动。

            代价照实记：指着一行的时候看不见它的字数。换来的是那 24px 不再
            是死空间——作者报的「这个章节条目右侧空出来一块，没有顶满」就是
            它（实测：章名被截到 100px 就出省略号，而右边还空着 34px）。

            **只认 hover，~~不认 `group-focus-within`~~**（作者 2026-09-20：
            「章节选中但是没有hover的时候，希望右侧也照样显示字数」）。
            `focus-within` 那一版错在：点一下章那一行，行里那颗主按钮就取得
            了焦点，于是**只要这一章是选中的，字数就一直隐着**——作者截图上
            选中那一行右边空着，上下几行都好好显示，就是它。

            那一版是为了「Tab 走到 ↗ 上时两样字别叠在一起」。这件事改成让
            那两颗在 `focus-visible` 时自带白底（见 `OutlineJump`）：键盘走到
            它们身上时它们盖在字数上面，读得清；而点击不会触发
            `focus-visible`，字数照旧在。
          */}
          {count > 0 && mark === undefined && (
            <span
              title={CHARACTER_COUNT_RULE}
              className={`text-[12px] text-(color:--c-aaa095) transition group-hover:opacity-0 ${
                // 锁显出来时（锁着、继承来的、部分锁定）它叠在这一行右边：字数往左让开，不叠在一起。~~让一格（`mr-6`：锁在最右边那一格）~~——作者 11-15
                // 「统一成× 🔒↗ 吧」：锁夹在 × 和 ↗ 中间，右边还有 ↗ 那一格（平时看不见、照样占位），让两格（e2e row-icon-order 量锁和字数不相交）。
                lockView.look === "none" ? "" : "mr-12"
              }`}
            >
              {count}
            </span>
          )}
        </button>
        )}
        {/* 这个 `title` 只进两句话——↗ 的读屏文本「去故事计划改
            「X」的章纲」，和 × 弹出来那句「删除「X」？」。两句都是一
            行字，旁边没有号；名字为空时括号里会是空的，作者在一个删除
            确认框上看不出自己要删的是哪一章。 */}
        {/* 那几个色块说的是什么，用一句短话摆出来——只有颜色的话，作者看不出
            「红」是要删掉还是被并走了。改名那一档不摆：名字上那串红绿自己就是
            那句话。 */}
        {liveMarkLabel(mark, ctx.recalled) !== undefined && (
          <span className="shrink-0 rounded bg-white/70 px-1 text-[11px] text-(color:--c-7d7268)">
            {liveMarkLabel(mark, ctx.recalled)}
          </span>
        )}
        {/*
          ~~↗ × 那一摞排在行里、占一格 24px 的位~~——那 24px **平时是看不见
          的**（两颗都 `opacity-0`，指到这一行才实），于是每一行右边都有一块
          谁也用不上的空地，而左边的章名已经在出省略号了。作者 2026-09-20：
          「这个章节条目右侧空出来一块，没有顶满，有问题啊」。

          所以改成**叠在行上**：挪出流之后那颗按钮一直铺到行的右边，章名那一
          格跟着多拿 28px（实测 100 → 128，14px 的字多两个）。

          原来不敢条件渲染的两条理由，叠加层都没有违反：
          - 「一进一出就改行宽」——它根本不在流里，行宽从头到尾不动；
          - 「卷、章两行的 ↗ 右缘对齐立刻作废」——`right-1` 就是卷那一行的
            `pr-1`，右缘照旧对齐。

          改名那一阵整摞不画（`renaming`）：叠在右边上会盖住 ✓，指到这一行时作者看见的是 ↗ × 而不是 ✓。
        */}
        {rename === null && (
        <span className="pointer-events-none absolute inset-y-0 right-1 z-10 flex [&>*]:pointer-events-auto">
        <OutlineJump
          scope="chapter"
          title={label}
          onJump={() => ctx.acts.jump(item.id)}
          /* 走的是**带影响预览**的那条路，不是裸 `deleteChapter(id)`：
             作者早先裁过「补删章，先给影响预览」，这一次只是把按钮挪
             了地方，那条裁决没跟着挪走。 */
          // 画着影子的时候删不掉章（判据只有会话的 `liveLocked` 一个），见 `TreeRowContext.acts.remove`。
          onDelete={() => ctx.acts.remove(item.id)}
          /*
            锁定（作者 10-21）：~~这一行最右边那一格，同卷那一行~~——作者 11-15「统一成× 🔒↗ 吧」：夹在 × 和 ↗ 中间（`OutlineJump` 的 `lock`），
            同卷那一行；× 和 ↗ 平时看不见照样占位，锁着时只露锁、指上去两边出来，锁不挪。
          */
          lock={
            <LockButton view={lockView} targetKey={lockKey(lockTarget)} blocked={ctx.lockBlocked} onToggle={onLock} className="mx-0.5 self-center" />
          }
        />
        </span>
        )}
      </div>
      {beats}
      {ghosts}
    </div>
  );
});

/** 章那一行行头那一格（「·」/ ▼ / ►）的字形与颜色（`ChapterRow` 和改名那一阵同一份）。来由写在 `ChapterRow` 用到它们的那一处。 */
function chapterHandle(current: boolean, beatsFolded: boolean): { glyph: string; tone: string } {
  return {
    glyph: !current ? "·" : beatsFolded ? CARET_CLOSED : CARET_OPEN,
    tone: current ? "text-[11px] text-(color:--c-b87819)" : "text-[13px] text-(color:--c-a79b8d)",
  };
}

/** 章那一行号那一格（`ChapterRow` 和改名那一阵同一份）。 */
function ChapterNumberCell({ current, number }: { current: boolean; number: string }) {
  return (
    <span
      className={`shrink-0 min-w-[calc(2ch+0.16em)] text-right text-[12px] font-semibold tabular-nums tracking-[0.08em] ${
        current ? "text-(color:--c-8d7f6d)" : "text-(color:--c-b3a89c)"
      }`}
    >
      {number}
    </span>
  );
}

function StructureTree({
  dimmed = false,
  onBeatSelect,
  onBeatModeClear,
  onBeatTitleConfirm,
}: {
  dimmed?: boolean;
  onBeatSelect?: (beatId: string) => void;
  onBeatModeClear?: () => void;
  onBeatTitleConfirm?: (beatId: string) => void;
  /*
    ~~`onChapterCreate`：刚建出来的那一章的号，递给正文那一边打开抬头（作者 09-09：「此时正文章节部分标题区域focus，可以更改
    标题。」）。~~ 2026-10-05 撤了：最后一个调用点「建第一章」也改成在左栏那一行改名（`createUnnamedChapterIn`），正文抬头不再
    跟着打开。
  */
}) {
  const session = useSession();
  const { chapter } = useChapter();
  // 节拍色是作者给的数据色：深色下只调明暗（`theme/dataColor.ts`），只在画的地方换；章树在列表栏里，看列表栏那一块的明暗。
  const shownData = useDataColor("list");
  /**
   * Which row in the tree below is the open one — null in a work with no
   * chapters, where the loop that reads it never runs because there is no
   * chapter row to draw.
   */
  const currentChapterId = chapter?.id ?? null;
  const [editingBeatId, setEditingBeatId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  // ~~`newBeatTitle` / `beatAddable`~~ 搬进了 `AddRowField`：「＋ 添加章」要同一套（2026-09-14）。10-04 章那一半拆走了
  // （点一下就建，见 `ChapterNameField`），它们仍旧住在 `AddRowField` 里，没有搬回来的理由。
  const [colorBeatId, setColorBeatId] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  /**
   * 左栏哪一章那一行正改着名字（`ChapterNameField`），和框里那串字。只有「＋ 添加章」「建第一章」建出来的那一章会进来（作者
   * 2026-10-04、10-05）——
   * 已有的章在左栏照旧是点一下切过去，改名在正文抬头。
   *
   * 记在标签的记忆里（作者 11-15 批的标签页）：建出来的那一章开在一个新标签里（`tabs/TabsProvider.tsx` 的 `inheritMemory`），这棵树跟着重挂，
   * 改名框得在新标签那棵树上接着开着；这几格是**挪**过去的（原来那个标签里清掉），不是抄一份——不然切回原来那一章，框又冒出来。
   */
  const [renamingChapterId, setRenamingChapterId] = useRemembered<string | null>("write:renaming", null);
  // ~~「和下一章合并」那一套（`mergeAsk` 确认框、`mergeBusy`、`mergeNote`，EXP-BATCH10 单 29）~~：作者 11-12 取消，合并挪到正文工具条（不再确认）。
  const [chapterDraft, setChapterDraft] = useRemembered("write:chapter-draft", "");
  const chapterNameRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement | null>(null);

  /**
   * 「搜索全书」上印的那个快捷键真的接上（~~印着 ⌘ K 却没接键~~，fe 浮窗卡片化设计里顺带查出来的，作者 09-29 同意修）。
   *
   * - **按钮在哪儿、键就在哪儿**：装在这颗按钮所在的这一栏，所以只在创作页；节拍调整那一阵这一栏是灰的、按钮按不下去
   *   （`dimmed`），这个键也不开。
   * - **在正文里打字时也要开得出来**：装在 `window` 的捕获阶段，先于正文和别的任何一层；`preventDefault`，别让浏览器接走
   *   （Windows 上 Ctrl+K 是跳到地址栏搜索）。
   * - **不叠第二层**：搜索已经开着就只把光标送回搜索框；页面上开着别的模态框（`aria-modal="true"`：设置、改名、历史版本……）
   *   就吞掉、不开——两层模态叠在一起，Esc 先关哪一层作者说不准。
   * - 苹果那一边只认 ⌘、别的只认 Ctrl，印的字跟着变（`platform.ts`）。Esc 那一半在 `SearchLayer` 里。
   */
  useEffect(() => {
    if (dimmed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isAccelKey(event, "k")) return;
      event.preventDefault();
      if (session.searchOpen) {
        document.querySelector<HTMLInputElement>("[data-search-input]")?.focus();
        return;
      }
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      session.setSearchOpen(true);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [dimmed, session.searchOpen, session.setSearchOpen]);
  /**
   * 「刚建了一章」这一下。
   *
   * **点一下是一个动作，不是一份状态**——所以存的是个对象：每点一次
   * `setJustCreated` 拿到的都是新的一个，`Object.is` 认不出来，下面那个 effect 一定
   * 再跑一次。收成 `useState<string | null>` 装章号的话，连着建两章之间要是没别的
   * 事发生（作者建完一章什么都没干，又建一章），第二下 React 当场 bail out，侧栏纹
   * 丝不动。写法照 `VolumesWorkbench.tsx:120-127`。
   *
   * **依赖数组绝不能写「`chapters.length` 变了」**：删一章它也变，作者删掉中间某一
   * 章之后侧栏会当场被拽到最后一行；正文里敲字让某一章字数变了，树也重画。滚动只该
   * 跟着「刚建了一章」这一个事件走。
   *
   * 里面存的是新章的 id。这个 effect 只用它的**身份**，id 本身没读——~~留着是因为
   * 「建完把正文那边的标题 focus 起来」要认它（作者原话的后半句），那一步等后端那条
   * 改名路由，今天这棵树上还没有。~~ 那一步这一趟做了，但**没有走这里**：~~id 是在点
   * `+` 的那一处直接递给 `onChapterCreate` 的~~（2026-10-05 撤了，建完改名在左栏那一行上，
   * `createUnnamedChapterIn`）。这里仍然只管滚动。
   */
  // 记在标签记忆里、换标签挪过去，同上面的 `renamingChapterId`：新标签那棵树挂上时也滚过去。滚完下一拍把这一格清掉（下面那个 effect），切回来不再滚一次。
  const [justCreated, setJustCreated] = useRemembered<{ id: string } | null>("write:just-created", null);
  const writeTreeMemory = usePageMemoryWrite();
  /** 「+ 新增卷」那个小窗开着没有。 */
  const [creatingVolume, setCreatingVolume] = useState(false);
  /**
   * 折起来的是哪几卷（认 `bucket.key`：真的卷是卷 id，「未分卷」那一组是它那三个字）。
   *
   * 作者 2026-09-14：「结构树：卷也要能折叠（和章一样）。」默认全开——这棵树一直是全开的，打开
   * 一本书先看见一排折着的卷，是悄悄换了一种样子。存在这棵树上、不进 session：折不折是这一格的
   * 看法，别的页面用不着知道（component-guidelines「Per-view state should be per view」）。
   */
  // 切走再切回来原样还在（作者 11-15「九页各记各的状态」，`pageMemory.tsx`）：折起的卷、收起节拍的那一章、章树滚到哪（`data-page-scroll`）。
  const [foldedVolumes, setFoldedVolumes] = useRemembered<ReadonlySet<string>>("write:folded-volumes", () => new Set());
  useRestorePageScroll("write");
  const toggleVolume = (key: string) =>
    setFoldedVolumes((held) => {
      const next = new Set(held);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  /**
   * 当前那一章的节拍收起来没有。存的是**收起来的那一章的 id**，不是一个布尔。
   *
   * 作者 2026-09-14：「结构树里章旁边的 ▼ 开关，点了收不起节拍。要能点一下收起、再点展开。」——这里
   * **本来就没有**收起这回事：节拍只看「是不是当前章」，章那一行点下去只会切章（`ui.tsx` 的
   * `CARET_OPEN` 头上当时写着它「not a fold mark」）。现在点当前章那一行就是收 / 开——▼ 和章名是
   * 同一颗按钮，同卷那一行（component-guidelines「Putting a caret and its title in two separate
   * buttons」）；点别的章是切过去、展开着。
   *
   * 存 id 的理由：换了章，这个 id 对不上新的当前章，那一章自己就是展开的，不用再写一个 effect 去清。
   */
  const [beatsFoldedFor, setBeatsFoldedFor] = useRemembered<string | null>("write:beats-folded", null);

  /**
   * ~~建完把树滚到最后——新的一章就在那儿（落点是全书最后一格，见 `session.tsx` 的
   * `createChapter`），不滚的话作者点完 + 屏幕上什么都没变。~~
   *
   * **2026-09-12 起「最后」不再是它。** 新的一章落在点的那一卷的末尾（不一定是全书最后），
   * 新的一卷落在所有卷的最后（「未分卷」那一桶还在它下面）。所以改成**把刚建的那一行滚到树
   * 的正中**：认的是那一行的 `data-tree-row`（卷那一行是卷 id、章那一行是章 id），算式照
   * `VolumesWorkbench` 的 `scrollRowIntoPane` 的 `center` 那一支（`TreePicker` 是同一个）——
   * 量那一行和树两个矩形、只写树这一个容器的 `scrollTop`。不滚的话作者点完屏幕上什么都没变。
   *
   * **只滚 `treeRef` 这一个容器，`scrollTop` 自己写。** 不用 `scrollIntoView`：它按
   * 规范会把目标每一个可滚的祖先都滚一遍、`overflow: hidden` 的也在内，这一页上就
   * 压着 `App.tsx` 最外面那层没有滚动条的 `relative h-full overflow-hidden`（同一个
   * 毛病作者 2026-09-09 已经在时间轴和时间点选择器上撞过两次）。B6 起那一层是
   * `overflow-clip`，滚不动了；这里照旧只写树这一个容器，不把指望放在外面那一层身上。
   *
   * ~~递一个**必定越界**的 `scrollHeight` 进去，意思就是「到底」：浏览器把它夹到
   * `scrollHeight - clientHeight`。这里不自己减一遍 `clientHeight`——夹的规则只该有
   * 一份。~~ jsdom 没有排版，`getBoundingClientRect` 全是 0、`scrollTop` 恒为 0，所以测试
   * 钉得住的是「写的是树这一个容器、量的是刚建的那一行」（`scrollProbe` 的 `scrolledRow`）；
   * 真数字在浏览器里量。
   */
  useEffect(() => {
    if (justCreated === null) return;
    const tree = treeRef.current;
    if (tree === null) return;
    const row = Array.from(tree.querySelectorAll<HTMLElement>("[data-tree-row]")).find(
      (one) => one.dataset.treeRow === justCreated.id,
    );
    if (row === undefined) return;
    const rect = row.getBoundingClientRect();
    const treeRect = tree.getBoundingClientRect();
    const top = rect.top - treeRect.top + tree.scrollTop;
    tree.scrollTop = Math.max(0, top - (treeRect.height - rect.height) / 2);
    // 不在这一拍清：同一拍里标签层（外层的 effect，比这里晚跑）还要把它挪给新开的那个标签。
    const timer = window.setTimeout(() => writeTreeMemory("write:just-created", null), 0);
    return () => window.clearTimeout(timer);
  }, [justCreated, writeTreeMemory]);

  /**
   * 进章名编辑那一下：光标落进框里、整串选中，直接敲字就替换（同节拍那一行，见下面 `editingBeatId` 那个 effect）。
   *
   * **`preventScroll`**：`focus()` 缺省会把框滚进视野，滚的是它每一个可滚的祖先——上面那个 effect 不用 `scrollIntoView` 是同一
   * 个理由。刚建的那一行上面那个 effect 已经滚到树的正中了；这个写在它后面，同一次提交里按先后跑。
   */
  useEffect(() => {
    if (renamingChapterId === null) return;
    chapterNameRef.current?.focus({ preventScroll: true });
    chapterNameRef.current?.select();
  }, [renamingChapterId]);

  useEffect(() => {
    if (editingBeatId === null) return;
    titleInputRef.current?.focus();
    titleInputRef.current?.select();
  }, [editingBeatId]);

  useEffect(() => {
    if (session.beatId !== null) return;
    setEditingBeatId(null);
    setColorBeatId(null);
  }, [session.beatId]);

  // 从正文那一边挑中了一拍（点节拍色带、搜索跳过来）：那一拍得在树上看得见，收着就打开。
  useEffect(() => {
    if (session.beatId !== null) setBeatsFoldedFor(null);
  }, [session.beatId]);

  const confirmRename = (beatId: string) => {
    if (chapter === null) return;
    // 画着影子的时候改不动节拍名。
    if (treeLocked) return;
    session.renameBeat(chapter.id, beatId, editingTitle);
    setEditingBeatId(null);
    onBeatTitleConfirm?.(beatId);
  };

  /**
   * 落定左栏那一章的新名字（`ChapterNameField` 的 ✓ / 回车；空的到不了这里）。**走 `session.renameChapter`，不自己发
   * `PATCH`**：剥号、空名那道闸、合并器都在那一头（见它头上）。
   *
   * 一个字没改（还是「未命名」就按了回车）不发，同正文抬头那个框（`confirmChapterTitle`）：不该换来一次写入。
   */
  const confirmChapterName = (chapterId: string) => {
    // 画着影子的时候改不动章名（同 `confirmRename`）：框留着，影子收了再按。
    if (treeLocked) return;
    setRenamingChapterId(null);
    const name = chapterDraft.trim();
    if (name === session.planWork.chapters.find((one) => one.id === chapterId)?.title) return;
    session.renameChapter(chapterId, name);
  };

  const addBeat = (title: string): boolean => {
    if (chapter === null) return false;
    // 画着影子的时候加不了节拍。回 `false` = 框里的字留着。
    if (treeLocked) return false;
    const id = session.addBeat(chapter.id, title);
    if (id === null) return false;
    session.setBeatId(null);
    setEditingBeatId(null);
    return true;
  };

  /*
    ~~`const buckets = volumeBuckets(session.planWork);`~~——挪到下面 `nameOf` 后面：空书上它要看「未分卷」那一组有没有
    影子要画（见那里）。
  */
  /**
   * 书里一个卷都没有吗。作者 2026-09-12：「一个卷都没有时，章建进「未分卷」；有了卷以后只建进
   * 卷里。」——判的是「书里有没有卷」，不是「未分卷」这三个字：真的卷也可以叫「未分卷」。
   */
  const noVolumes = session.planWork.volumes.length === 0;
  /**
   * 正画着的那一条提议（L2 的落点）。影子按「画的是哪一组」现算，见 `liveShadow.ts`。
   */
  const liveTarget = session.liveTarget;
  /** 影子那一族收的是分层（浅的那几处 + 正看着的这一处），不是单独一条。 */
  const liveLayers = session.liveLayers;
  /**
   * 画着影子的时候这棵树上一个字都写不出去。
   *
   * **判据只有 `session.liveLocked` 一个**（`liveIsLocked(live)`，全仓一处）——不在这里
   * 另立一个「树是不是只读」的标记，两份说法迟早分家。
   *
   * 闸放在每一个写入口的处理器里，不是靠上面那层 `dimmed` 的 `pointer-events-none`：
   * 「看起来灰了」不是锁住了（`implement.md` §7）。淡色照加，那是说给作者听的。
   */
  const treeLocked = session.liveLocked;
  /*
    换到一条落在这棵树上的提议时（章、节拍那几类：点卡、胶囊前进后退、采纳拒绝后跳下一条……），树落到它的第一处改动上（作者 10-12：
    「diff mode里预览部分，直接移动到出现diff的部分」，`landing.ts`）。~~这棵树一处 `scrollTop` 都不为 live 写~~：作者停在树的下面一截时，
    改动那一行滚在上面，换过来看到的是一棵没变的树。

    - 只认**画在列表上**的那几族（`fields` / `structure`）：正文那两类（`manuscript`）落在这一页，但树上画的只有本轮走过的浅影，落过去是落到
      别的一条上。正文那一边由正文预览自己落。
    - 落点认**正看着的这一条**（`firstLiveMark`，跳过 `data-live-faint`）：同一棵树上本轮走过的那几行还画着、可能排在前面。
    - 只滚这棵树自己（`treeRef`），外面一层不碰。节拍那几类正文里另有「滚到那一拍开头」（`liveBeatAnchor`，认 itemId + 位置），滚的是正文
      那一层，两处各落各的。
  */
  const livePlace = liveTarget?.place ?? null;
  const paintsInTree = liveTarget !== null && (liveTarget.paint.of === "fields" || liveTarget.paint.of === "structure");
  useLandOnReveal(treeRef, livePlace?.page === "write" && paintsInTree, firstLiveMark);
  /**
   * 这一行现在叫什么。挪动那几类的绿影画的是同一条记录，名字该跟着真实那一份走——
   * 从提议里另抄一份，作者刚改过名时抄到的就是旧的。
   */
  const nameOf = (id: string): string | undefined =>
    session.planWork.chapters.find((one) => one.id === id)?.title ??
    session.planWork.chapters
      .flatMap((one) => one.beats)
      .find((one) => one.id === id)?.title;
  /**
   * 按卷分组，末尾多一个「未分卷」桶（岔路 B-甲）。规则本身连同它的来由都搬进了
   * `model.ts` 的 `volumeBuckets`——计划页的「卷与章」那一格问的是同一件事，两边
   * 各写一份，迟早有一边先学会「未分卷也有卷纲」。
   *
   * **「未分卷」那一组一章都没有、却正画着要落进它的影子时，照样摆出来**（2026-10-01：空书也能协作）。~~规则写在这里~~——
   * 2026-10-05 搬进 `liveShadow.ts` 的 `bucketsWithGhosts`：大纲页要的是同一份（空书上新添一章，大纲页一个字都没有）。
   */
  const buckets: VolumeBucket[] = bucketsWithGhosts(session.planWork, liveLayers, nameOf);
  /**
   * 在某一卷（`null` = 「未分卷」那一组）的末尾建一章，把树滚过去。~~三处入口共用：卷那一行的
   * 〔＋〕、书里还没有卷时「未分卷」那一行的〔＋〕、空书引导那颗「建第一章」。~~ 2026-09-14 起
   * 入口是每一卷末尾那一行「＋ 添加章」（书里还没有卷时是「未分卷」那一组末尾那一行）和空书引导
   * 那颗「建第一章」。
   *
   * ~~**「正文那边的标题同时进编辑态」只留给「建第一章」**：那一颗建出来叫「新的一章」，作者得马上
   * 改。~~ 2026-10-05 起两颗一样（作者：「可以」，CONTROL 问的是「建第一章」要不要和「＋ 添加章」一样）：
   * 建出来叫「未命名」（`UNNAMED_CHAPTER`），改名就在左栏新那一行上（`ChapterNameField`，作者 10-04：「再进入
   * 章名编辑模式 默认全选文本」）。正文抬头不再跟着打开——两个框抢一个光标。~~`onChapterCreate`（建完递给正文
   * 那一边打开抬头）~~ 跟着撤了：它只剩「建第一章」一个调用点。两颗走的是下面同一条 `createUnnamedChapterIn`。
   */
  const createChapterIn = (volumeId: string | null, title: string): string => {
    const id = session.createChapter(title, volumeId);
    setJustCreated({ id });
    return id;
  };
  /**
   * 在某一组末尾建一章「未命名」，新那一行当场变成章名框（聚焦、全选，见 `chapterNameRef` 那个 effect）。「＋ 添加章」和空书引导那颗
   * 「建第一章」都走这一条，**别另写一份**：两颗的区别只在落进哪一组（「建第一章」是「未分卷」，`null`）。画着影子的时候建不出章来。
   */
  const createUnnamedChapterIn = (volumeId: string | null) => {
    if (treeLocked) return;
    const id = createChapterIn(volumeId, UNNAMED_CHAPTER);
    setChapterDraft(UNNAMED_CHAPTER);
    setRenamingChapterId(id);
  };

  /**
   * 按住章那一行最左边的「·」拖，换顺序、换卷（作者 2026-09-30：「在侧边栏cursor移动到章节左侧的 · 附近时会变成可移动光标，此时
   * 按住章节拖动可以更换顺序（有虚影+插入线提示位置），松手后插入；也可以拖动到其它卷中」）。指针那一半（落点、插入线、贴边自动滚、
   * Esc）在 `chapterDrag.ts`；这里只说哪一章拖得动、松手之后写什么。
   *
   * - **拖不动**：画着影子（`treeLocked`，同删章、建章那几处）；节拍调整态（`dimmed`，这一栏本来就点不着）；这一章冻着（正在拆 /
   *   合，`frozenChapters`）。按下那一刻问一次，拖不动的那一章「·」上也不给抓手光标。
   * - **写的是哪一条**：那一组的完整新顺序由 `chapterOrderAfterDrop` 算，走 `session.relocateChapter`——采纳「挪章」提议走的就是它，
   *   先 flush、乐观摆好、`PUT /chapters/{id}/location`、失败回滚、拆 / 合在路上的那两组不挪，都是那一条现成的。落回原处一笔不写。
   * - 节拍挂在章底下，跟着章走；号是它在全书里排第几（`chapterHeading`），挪完自己跟着变。
   */
  const chapterDrag = useChapterDrag({
    treeRef,
    canDrag: (id) => !treeLocked && !dimmed && session.frozenChapters[id] === undefined,
    onDrop: (id, target) => {
      if (treeLocked) return;
      const order = chapterOrderAfterDrop(session.planWork.chapters, id, target.volumeId, target.beforeId);
      if (order !== null) session.relocateChapter(id, target.volumeId, order);
    },
  });
  /**
   * 拖着一章停在一卷折起来的抬头上，停一会儿那一卷自己展开（作者没说，调度端让我定：「卷折着的话悬停一会儿自动展开，你定」）。
   * 不展开也能落——落在抬头上就是「放进这一卷末尾」——展开是为了能排进这一卷中间。`DROP_UNFOLD_MS` 比一次随手划过长，比
   * 作者等得不耐烦短。
   */
  const dropHead = chapterDrag.drag?.target?.header ?? null;
  useEffect(() => {
    if (dropHead === null || !foldedVolumes.has(dropHead)) return;
    const timer = window.setTimeout(
      () =>
        setFoldedVolumes((held) => {
          const next = new Set(held);
          next.delete(dropHead);
          return next;
        }),
      DROP_UNFOLD_MS,
    );
    return () => window.clearTimeout(timer);
  }, [dropHead, foldedVolumes]);
  const draggingId = chapterDrag.drag?.chapterId ?? null;
  const dropLine = chapterDrag.drag?.target ?? null;
  /**
   * 拖章时临时露出来的「未分卷」落点（CONTROL 09-30）。书里的章全在卷里时侧栏没有「未分卷」那一组，拖章就拖不出卷（AI 的挪章可以）。
   * 所以**正拖着、书里又没有「未分卷」那一组**时，在树的最下面露一格：样子照「＋ 添加章」那种虚线框，写「拖到这里：移出卷，放进未分卷」；
   * 指上去亮，松手这一章进未分卷（未分卷总在最后，它的号跟着变成最后一章）。不拖的时候不画；书里本来有「未分卷」那一组就照旧落在那一组里，
   * 不另画一格。
   *
   * 它就是一组（`data-tree-group` 是「未分卷」那一组的 key，`data-group-volume` 空串 = 未分卷），里面只有一行、当抬头用（`data-tree-head`）：
   * `chapterDrag.ts` 的 `dropTargetAt` 照「指着一组的抬头 = 放进这一组末尾」认它，落点 `{ volumeId: null, beforeId: null }`、`header` 是
   * 这一组的 key，写走的还是上面那一条 `relocateChapter`。亮不亮照卷抬头那一套认 `header`（不看落点落进哪一卷——那是另一件事）；指着它时不画
   * 插入线，这一格自己亮就是在说「落在这里」。
   */
  const looseDrop = draggingId !== null && !buckets.some((bucket) => bucket.volume === null);
  const looseLit = looseDrop && dropLine?.header === UNVOLUMED_TITLE;

  /*
    章那一行（`ChapterRow`）递下去的那一份（`TreeRowContext`）：点下去那几下照这一层**最新的**那一份做（`rowActs` 记在 ref 里，递下去的是一份稳定的、
    里面读 ref 的），live 那几层、留哪一版、看历史修改时按不下去那一句、锁的样子跟着它们自己换——作者打字时这几样都不动，310 行的 props 也一样，
    就一行都不重画（EXP-BATCH2 单 5 · M4）。锁的样子照最新那一份书算（`latestWork`）：章挪了卷、行对象跟着换，那一行自己会重画。
  */
  /*
    多选删章（BATCHDELETE 第 4 步 4a，作者 11-21「正文……都要支持批量删除」；PLAN 8.1 / 8.2 正文那一行；共用件 `listSelection.tsx`）。
    - 能勾的是章，照树上的先后（卷的先后、卷里章的先后，折着的卷也算在里头）：Shift 区间照这个先后——从第 9 章 Shift 点到第 116 章，中间折着的那几卷的章
      也勾上；卷那一行就在两头之间，「勾卷 = 勾这一卷全部章」是同一个意思，确认框里会照号写成「第 9–116 章」。节拍不勾，卷本身不删（卷第一版不进批量，CONTROL 定）。
    - 章树没有筛选框：「全选」就是全书的章。
    - 画着 AI 影子时「多选」「删除 N 项」都灰着（同单删一章的闸，`treeLocked`）；锁着的章照样勾得上、删得掉（锁只管 AI 的提议）。
  */
  const pickOrderKey = buckets.map((bucket) => bucket.chapters.map((one) => one.id).join(",")).join(",");
  const pickOrder = useMemo(() => pickOrderKey.split(",").filter((id) => id !== ""), [pickOrderKey]);
  // 按「正文」这一页共用一份（`scope`）：一章一个标签，点开另一章章树卸了再挂，勾选不能跟着没了（e2e 探针查出来的）。
  const selection = useListSelection(pickOrder, "write");
  const batchDelete = useBatchDelete(selection);
  const pickLiveLock = useLiveLock();
  const deleteBlocked = treeLocked ? pickLiveLock.step("删除") : null;
  const deletePicked = () => {
    if (treeLocked) return;
    const chapters = pickOrder.filter((id) => selection.picked.has(id));
    void batchDelete.run(
      chapters.map((id) => ({ kind: "chapter" as const, id })),
      (impact) => ({
        title: "删除章",
        message: batchDeleteMessage(session.planWork, { chapters, timeNodes: [], others: 0 }, impact?.sections.find((one) => one.kind === "chapter")?.impact.threads ?? null),
      }),
    );
  };
  const rowActs = {
    select: (id: string) => {
      // 刚按着「·」拖完松手：那一下 `click` 落在这颗按钮上（指针捕获在它里面），不是作者点了这一章。
      if (chapterDrag.justDropped()) return;
      // 点当前章：收 / 开它的节拍（作者 2026-09-14）。点别的章：切过去，展开着。
      setBeatsFoldedFor((held) => (id === currentChapterId && held !== id ? id : null));
      session.setChapterId(id);
      session.setParagraph(null);
      session.setBeatId(null);
      onBeatModeClear?.();
    },
    beginDrag: (id: string, event: ReactPointerEvent<HTMLElement>) => chapterDrag.begin(id, event),
    jump: (id: string) => session.openOutlineAt({ scope: "chapter", id }),
    remove: (id: string) => {
      // 画着影子的时候删不掉章（判据只有 `session.liveLocked` 一个）。走的是**带影响预览**的那条路，不是裸 `deleteChapter(id)`。
      if (treeLocked) return;
      // 带墓碑删、记一笔（单 31 第一步）：删完底下「撤回删除」/ ⌘Z（`DeleteUndoBar`）。
      const label = modelChapterLabel(session.planWork, id);
      void deleteWithUndoAsync(label, async (option) => (await session.deleteChapter(id, (impact) => confirmDeleteChapter(label, impact), option)) === true);
    },
    pick: (ids: readonly string[], checked: boolean, shift: boolean) => selection.pick(ids, checked, shift),
    // 同 `LockToggle` 的那一下：看历史修改时按不下去；照点下去那一刻最新的书算锁着没有。
    toggleLock: (target: LockTarget) => {
      if (rowLockBlocked !== null) return;
      const view = lockViewOf(lockStateOf(session.planWork), target, { pending: session.lockPending[lockKey(target)] });
      session.toggleLock({ kind: target.kind, id: target.id, versionKey: target.versionKey ?? null }, view.locked);
    },
  };
  const rowActsRef = useRef(rowActs);
  rowActsRef.current = rowActs;
  /*
    侧栏收着时那一条竖条（作者 11-21，单子 order-sidebar-strip 第 2 步，`tabs/ListStrip.tsx`）：一章一颗——正文那颗图标 + 章号（没有号写章名头一个字），悬停「第3章 青绫纸」，
    当前那一章高亮，卷和卷之间一道细线（卷折着照样画它的章：竖条里展不开它）；节拍、绿影、改名框不进（PLAN 1.1）。
    - 点一章同点章树那一行（`rowActs.select`：切过去、清段落和节拍；别处开着照样弹「开在哪」）。**点当前那一章不做事**：展开时那一下是收 / 开节拍，竖条里看不见节拍，
      收了要等展开侧栏才发现。调节拍那一阵（`dimmed`）整条按不下去，同展开时整棵树灰着。
    - 只在收着、这一页是列表栏的主人时算（`useRailInStrip`）。依赖只放书的结构（章、卷那两份）、当前那一章、`dimmed`，不放字数和草稿：作者打字时还是同一份，
      竖条一行都不画（`structure-tree-renders.test.tsx`）。~~`bucketsWithGhosts`~~：那一份多一组只为影子摆的空「未分卷」，竖条不画影子，用不着。
  */
  const inStrip = useRailInStrip();
  const stripCurrentRef = useRef(currentChapterId);
  stripCurrentRef.current = currentChapterId;
  const stripPick = useCallback((id: string) => {
    if (id === stripCurrentRef.current) return;
    rowActsRef.current.select(id);
  }, []);
  const stripWork = session.planWork;
  const stripList = useMemo<StripList | undefined>(() => {
    if (!inStrip) return undefined;
    const items: StripItem[] = [];
    for (const bucket of volumeBuckets(stripWork)) {
      bucket.chapters.forEach((item, at) => {
        const { number, name } = chapterHeading(stripWork, item.id);
        items.push({
          key: item.id,
          glyph: "railWrite",
          mark: number !== "" ? number : firstChar(name),
          title: modelChapterLabel(stripWork, item.id),
          current: item.id === currentChapterId,
          breakBefore: at === 0,
        });
      });
    }
    return { label: "作品结构", items, pick: stripPick, disabled: dimmed };
    // 只认章、卷那两份（换了一份才重算）：整本书那个对象在别的格子换时（打字、存档回来）这一份不跟着换。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inStrip, stripWork.chapters, stripWork.volumes, currentChapterId, dimmed, stripPick]);
  const latestWork = useRef(session.planWork);
  latestWork.current = session.planWork;
  const rowRecalled = session.liveRecalled !== null;
  const rowLiveLock = useLiveLock();
  const rowLockBlocked = rowRecalled ? rowLiveLock.step("改锁定") : null;
  const rowPreviewSide: LivePreviewSide = useShownDiffView() === "old" ? "before" : "after";
  const rowLockPending = session.lockPending;
  const rowLocks = session.planWork.locks;
  const rowCtx = useMemo<TreeRowCtx>(
    () => ({
      acts: {
        select: (id) => rowActsRef.current.select(id),
        beginDrag: (id, event) => rowActsRef.current.beginDrag(id, event),
        jump: (id) => rowActsRef.current.jump(id),
        remove: (id) => rowActsRef.current.remove(id),
        toggleLock: (target) => rowActsRef.current.toggleLock(target),
        pick: (ids, checked, shift) => rowActsRef.current.pick(ids, checked, shift),
      },
      layers: liveLayers,
      previewSide: rowPreviewSide,
      recalled: rowRecalled,
      lockView: (target) => lockViewOf(lockStateOf(latestWork.current), target, { pending: rowLockPending[lockKey(target)] }),
      lockBlocked: rowLockBlocked,
    }),
    // 锁换了（`rowLocks`）每一行的锁都可能跟着换样子：这一份要换、行全画。读书走 ref，不靠这张表。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [liveLayers, rowPreviewSide, rowRecalled, rowLockBlocked, rowLockPending, rowLocks],
  );

  return (
    <TreeRowContext.Provider value={rowCtx}>
    {/*
      宽度 ~~`w-[232px]`~~ 改成从那份程序设置里读（作者 2026-09-20 要的可拖动）。232 现在是
      `DEFAULT_APPEARANCE.leftWidth`，同一个数，只是有了第二个来源。10-12 起故事计划几页的左栏也读它、挂同一条拖动边
      （`LeftRail`：宽度、拖动边、`relative`、`data-float-rail` 都在那一层），这一栏 180 就放得下，不夹。

      **`relative` 是跟着分割线补的**：热区用 `absolute` 骑在这一栏的右边上，没有这一层
      它会去找更外面那个定位祖先，然后落在整页的右边。

      `transition` 撤了：拖动时每一帧都在改宽度，留着的话栏会追着鼠标慢半拍，手感像在拉
      一根皮筋。
    */}
    <LeftRail strip={stripList} className="flex min-h-0 shrink-0 flex-col border-r border-(color:--c-d8cfc4) bg-(color:--c-f4f0ea)">
      <div
        className={`flex items-center justify-between gap-2 pb-3 pl-[18px] pr-[10px] pt-[15px] transition ${
          dimmed ? "pointer-events-none opacity-35" : ""
        }`}
      >
        {/* ~~小号 `Kicker`「作品结构」+ 底下一行「卷与章」~~ 作者 2026-09-14：「结构树顶部只留「作品
            结构」四个字并放大；下面「卷与章」那行删掉。」 */}
        {/* 七页同一个骨架的页名那一行（作者 11-14 批的左侧导航）：~~16px~~ 15px、主字色，右边主按钮；~~搜索框在它上面~~，搜索框挪到它底下（原型）。 */}
        <div className="min-w-0 flex-1 text-[15px] font-semibold tracking-[0.01em] text-(color:--c-38332e)">作品结构</div>
        {/*
          ~~新建章从前是树底下那一颗常驻按钮。作者 2026-09-09 实测把它挪到了这里
          （原话：「最后，删掉这里的新建章，取而代之使用目前左侧右上角的 + 按钮实现
          新建章。」）。~~

          ~~`aria-label` 是这一趟新加的：这颗按钮身子里只有一个 `+` 字形，读屏器那边
          读出来是一颗没有名字的按钮……~~

          **作者 2026-09-12 把这一颗改了**，原话：「现在原本的+改成「+ 新增卷」，点击后弹
          出窗口新建卷名。在卷上最右侧添加+号，点击+号后在该卷结尾新增章节。」——所以这里
          **不再建章**：它印着「+ 新增卷」这几个字（作者写的就是这个，不是只剩一个 ＋ 字形，
          可访问名也就是这几个字），点了开 `NewVolumeDialog`。建章挪到了每一卷那一行最右边的
          〔＋〕上（见下面卷那一行）。

          dimmed 那条约束没有丢，它长在外面那一行上：`pointer-events-none` 管到里面每一个
          后代，`opacity-35` 也是整行一起淡。
        */}
        {/* 「多选」（BATCHDELETE 第 4 步）：在「+ 新增卷」左边，同提议列表那一颗；开着时搜索框下面多一行「全选」「删除 N 项」。
            和「作品结构」「+ 新增卷」排在同一行里、不另包一层（页名那一格 `flex-1` 吃掉多出来的宽，两颗靠右）。 */}
        <SelectToggle selection={selection} blocked={deleteBlocked} />
        <TinyButton
          // 画着影子的时候新建不了卷。
          onClick={() => {
            if (treeLocked) return;
            setCreatingVolume(true);
          }}
          // 主按钮那一身（浅琥珀底、细边框，同 `ListAction`）；字照旧「+ 新增卷」——作者 09-12 写的就是这几个字，可访问名也是它。
          className="h-[26px] rounded-[7px] border border-(color:--c-e6d3ae) bg-(color:--c-fbf3e6) px-2 py-0 text-[12px] text-(color:--c-8b5716) shadow-sm hover:bg-(color:--c-fdf7ec)"
        >
          + 新增卷
        </TinyButton>
      </div>
      <div
        className={`transition ${
          dimmed ? "pointer-events-none opacity-35" : ""
        }`}
      >
        <button
          type="button"
          onClick={() => session.setSearchOpen(true)}
          // 七页同一个骨架的搜索框（作者 11-14 批的左侧导航，`ListSkeleton.tsx` 的 `ListSearch`）：这一页它是一颗按钮（开全书搜索），样子同那一格，快捷键画成键帽。
          className="mx-[10px] mb-[10px] flex h-8 w-[calc(100%-20px)] items-center gap-[7px] rounded-[9px] border border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) pl-[10px] pr-2 text-left text-[12.5px] text-(color:--c-a1968b) transition-colors hover:border-(color:--c-c59a62)"
        >
          <Glyph name="search" className="text-[14px]" />搜索全书
          <kbd data-shortcut="" className="ml-auto rounded-[5px] border border-b-2 border-(color:--c-e1d8ce) bg-white px-1 font-sans text-[10.5px] leading-[15px] text-(color:--c-81766d)">{accelLabel("k")}</kbd>
        </button>
        <SelectBar
          selection={selection}
          blocked={deleteBlocked}
          busy={batchDelete.busy}
          note={batchDelete.note}
          onDelete={deletePicked}
          className="mx-[10px] mb-[10px]"
        />
        {batchDelete.dialog}
        {/*
          这里原来还有第二颗——「章内查找」，紧挨着上面那颗，因为在作者脑子里它们是
          一对。作者 2026-09-09 实测把它裁掉了（原话：「因此可以删去左上角的章内查找
          搜索框。」），因为查找搬去了正文上头那条编辑按钮条，那里离要找的字更近。

          **裁掉的只是这个入口，功能一个字没少**：同一个 `FindReplaceBar`、同一条
          ⌘F、同一条 Esc，改在 `WriteSurface` 里由按钮条那颗「查找」开。上面那颗
          「搜索全书」留在原地——它问的是整本书，不属于哪一块正文。
        */}
      </div>
      {/* `relative`：拖章那条插入线（`dropLine`）按树的内容定位、跟着内容一起滚。 */}
      {/* 底边 ~~`pb-6`~~ 垫到浮窗按钮上面（`RAIL_SCROLL_END`）：书长了，最后一卷的「＋ 添加章」滚到底时停在按钮上面，不被它盖住。 */}
      <div ref={treeRef} data-page-scroll="write:tree" className={`relative min-h-0 flex-1 overflow-y-auto px-[10px] ${RAIL_SCROLL_END.tree}`}>
        {/* A package with nothing in it yet is the first one an author makes,
            so the tree says so rather than going blank and reading as a
            failure to load.

            这一支从「一句话」扩写成开工引导（岔路 C-甲，AC7）：空包上作者盯着的
            就是这棵空树，所以三件事在这里同时摆出来。摆的是**常驻控件本身**，不是
            它们的复制品——起名那个也长在顶栏、建线那个也长在计划页的「线」侧栏，
            非空包里照样改得到（见 `Onboarding.tsx`）。第三件事就是~~下面那个常驻的
            〔＋新建章〕~~~~上面「卷与章」右边那颗〔＋〕，不在这里再做一个。~~
            2026-09-12 起「卷与章」右边那颗是「+ 新增卷」，不建章了——这句话再指着它就是假
            的。所以第三件事在这里**自带一颗「建第一章」**：建进「未分卷」（作者同一天：「一
            个卷都没有时，章建进「未分卷」」），走的是和卷上〔＋〕同一个 `createChapterIn`。 */}
        {session.planWork.volumes.length === 0 &&
          session.planWork.chapters.length === 0 && (
            <div
              data-testid="empty-onboarding"
              className="mb-3 rounded-xl border border-dashed border-(color:--c-d8cfc4) bg-white/50 px-3 py-3"
            >
              <p className="text-[13px] leading-6 text-(color:--c-a1968b)">
                还没有卷章。这个包是空的——从下面三件事里挑一件开始，顺序随你。
              </p>
              <div className="mt-3">
                <div className="text-[12px] text-(color:--c-988d82)">① 给作品起名</div>
                <WorkTitleField
                  className="mt-1 w-full rounded-md border border-dashed border-(color:--c-cfc4b8) px-2 py-1.5 text-[13px] text-(color:--c-645b53)"
                  inputClassName="mt-1 w-full rounded-md border border-(color:--c-cfc4b8) px-2 py-1.5 text-[13px] text-(color:--c-4f4842)"
                />
              </div>
              <div className="mt-3">
                <div className="text-[12px] text-(color:--c-988d82)">② 建一条故事线</div>
                <NewStoryLineField className="mt-1" />
              </div>
              <div className="mt-3">
                <div className="text-[12px] text-(color:--c-988d82)">③ 建第一章</div>
                {/* ~~「下面那个〔＋新建章〕」~~——按钮 2026-09-09 挪到了「卷与章」
                    右边，这句话跟着改，不然它指着一个空地方。~~「上面『卷与章』右边那颗
                    〔＋〕」~~ 2026-09-12 那一颗成了「+ 新增卷」，这里改成自带一颗。 */}
                {/* 和「＋ 添加章」同一条（`createUnnamedChapterIn`）：建「未命名」、左栏那一行改名（作者 2026-10-05）。
                    ~~建出来叫「新的一章」、正文抬头进编辑态~~。 */}
                <button
                  type="button"
                  onClick={() => createUnnamedChapterIn(null)}
                  className="mt-1 w-full rounded-md border border-dashed border-(color:--c-cfc4b8) px-2 py-1.5 text-left text-[13px] text-(color:--c-645b53) transition hover:bg-white"
                >
                  建第一章
                </button>
                <p className="mt-1 text-[12px] leading-5 text-(color:--c-a1968b)">
                  第一章先放在「未分卷」里，卷可以以后再用「+ 新增卷」分。
                </p>
              </div>
            </div>
          )}
        {buckets.map((bucket) => {
          /*
            这一卷该画的影子。一卷一组：绿影要认组，不然「把第三章挪到卷二」会在每一卷
            底下都画一行（`liveShadow.ts` 抬头）。
          */
          const shadow = liveShadowOf(
            liveLayers,
            { in: "chapters", volumeId: bucket.volume?.id ?? null },
            nameOf,
          );
          return (
          /* `data-tree-group`：一组（一卷，或「未分卷」那一组）从哪到哪。删卷、拖章的 e2e 按它读侧栏上每一组底下的号。
             `data-group-volume`：拖章落进这一组时落进哪一卷（空串 = 未分卷）；这一组里的 `data-tree-head` / `data-chapter-block`
             / `data-tree-tail` 是拖章认落点的那几样（`chapterDrag.ts` 头上）。 */
          <div key={bucket.key} data-tree-group={bucket.key} data-group-volume={bucket.volume?.id ?? ""} className="mb-3">
            {/*
              ~~`group`：卷上那颗 ↗ 靠 `group-hover:` 显形（见 `OutlineJump`），没有
              这个类它永久不可见——章那一行一直有，卷这一行是补的。~~ 2026-09-12 起卷上的
              ↗ 和〔＋〕都常显（作者：「两个都设置为一直显示，不再响应hover事件hide&show」），
              这一行子树里再没有 `group-*` 的用户（点、卷名、纲目预览、〔＋〕、↗ 挨个看过），
              `group` 类跟着撤了。**2026-09-30 又加回来**：删卷那颗 ×（`OutlineJump` 的 `onDelete`）照章那一行
              的样子，指到这一行才显，靠的就是 `group-hover:`。↗ 仍旧常显，它那一支不带 `group-*`。

              右内边距从 `px-2`（8px）拆成 `pl-2 pr-1`（左 8px 不动，右 4px）：卷、章
              两行在同一个 `.mb-5` 里同宽，章那一行是 `pr-1`，右边差 4px 就是作者
              2026-09-09 说的「卷的右上箭头和章没有对齐」。**改的是卷这一边**：章那
              一行的 `pr-1` 和它里面 `OutlineJump` 那根 `flex-col items-center` 的宽度
              是配套的，动章要重配两处。
            */}
            <div
              data-tree-row={bucket.volume?.id}
              data-tree-head=""
              // 卷那一行照骨架的分组标题（作者 11-14 批的左侧导航）：灰字小一号、加粗，后面「N 章」。折叠、↗、锁、拖章落点都照旧。
              className={`group mb-1 mt-3 flex items-center gap-1.5 pl-1 pr-1 transition ${
                dimmed ? "pointer-events-none opacity-35" : ""
              }`}
            >
              {/*
                ~~卷名左边那颗金色小圆点~~ 换成了折叠的 ► / ▼（作者 2026-09-14：「卷也要能折叠（和章
                一样）」）。三角、卷名、纲目预览是**一颗按钮**：点哪儿都是折 / 开，一件事一个靶子
                （component-guidelines「Putting a caret and its title in two separate buttons」）。三角
                用 `Caret`——树上折叠的记号只有这一个；颜色留着原来那颗圆点的金色。

                拖着一章指到这一行上（落点是「放进这一卷末尾」）这颗按钮亮一下，底色照「字」面板里挑中那一档。
              */}
              {/* 多选开着时卷那一行也有一个勾：勾卷 = 勾这一卷里全部章（卷本身不删）；勾了其中几章是半勾。一章都没有的卷勾不了。 */}
              {selection.on && (
                <SelectBox
                  label={`选中「${bucket.title}」里的全部章`}
                  state={selection.stateOf(bucket.chapters.map((one) => one.id))}
                  disabled={bucket.chapters.length === 0}
                  onPick={(checked, shift) => selection.pick(bucket.chapters.map((one) => one.id), checked, shift)}
                  className="ml-px"
                />
              )}
              <button
                type="button"
                aria-expanded={!foldedVolumes.has(bucket.key)}
                onClick={() => toggleVolume(bucket.key)}
                className={`flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-md text-left ${
                  dropLine?.header === bucket.key ? "bg-(color:--c-f3e6d2) ring-1 ring-(color:--c-dcc49a)" : ""
                }`}
              >
                <Caret open={!foldedVolumes.has(bucket.key)} className="text-(color:--c-d79a35)" />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[11.5px] font-semibold text-(color:--c-6b6058)">
                    {bucket.title}
                  </span>
                  <OutlinePreview outline={bucket.volume?.outline ?? ""} layers={liveLayers} side={rowPreviewSide} />
                </span>
                {/* 「N 章」（骨架的分组标题带条数，作者 11-14 批的左侧导航）：摆在卷名那一格外面、紧跟着它，卷名那一格里照旧只有卷名和纲目那一行。 */}
                <span className="mr-auto shrink-0 self-start text-[11.5px] leading-[1.6] text-(color:--c-a1968b)">{bucket.chapters.length} 章</span>
              </button>
              {/* 「未分卷」是一个虚构的分组、不是一个卷：它没有大纲，也就没有
                  「去改它的大纲」这个地方可以跳。这里判的是 `bucket.volume`，
                  不是标题里那三个字——真的卷也可以叫「未分卷」。 */}
              {/*
                ~~作者 2026-09-12：「在卷上最右侧添加+号，点击+号后在该卷结尾新增章节。……」~~ 作者
                2026-09-14 把这颗〔＋〕删了：「删掉卷标题旁的新建章按钮。改成每卷末尾一行「+ 添加
                章」」——见这一卷最后一章下面那一行。~~↗ 仍旧是这一行最后一个孩子、贴着右缘~~：~~10-21 起最右边是锁定那颗锁
                （见下面），↗ 在它左边~~——作者 11-15「统一成× 🔒↗ 吧」：从左到右 ×、锁、↗（锁夹在中间，`OutlineJump` 的 `lock`），↗ 又是最右边那一颗，
                和章那一行的 ↗ 照旧右缘对齐。
              */}
              {bucket.volume !== null && (
                <OutlineJump
                  scope="volume"
                  title={bucket.volume.title}
                  onJump={() => {
                    if (bucket.volume !== null) session.openOutlineAt({ scope: "volume", id: bucket.volume.id });
                  }}
                  /*
                    删卷（作者 2026-09-30）：章交给相邻那一卷、号不变，确认框说清并进哪一卷、卷纲一起没了。「未分卷」
                    那一组不是一个卷，走不到这里（`bucket.volume !== null`）。
                  */
                  onDelete={() => {
                    // 画着影子的时候删不掉卷（判据只有 `session.liveLocked` 一个，同删章）。章冻着交给会话那一层挡。
                    if (treeLocked || bucket.volume === null) return;
                    const doomed = bucket.volume;
                    deleteWithUndo(doomed.title, (option) => session.dissolveVolume(doomed.id, confirmDissolveVolume, option) === true);
                  }}
                  /*
                    锁定（作者 10-21）：~~卷、章、节拍三行的锁都是这一行最右边那一格，右缘对齐~~——作者 11-15「统一成× 🔒↗ 吧」：夹在 × 和 ↗ 中间，
                    同章那一行；点了它不挪地方。节拍那一行没有 ↗，就是 × 🔒。
                  */
                  lock={<LockToggle target={{ kind: "volume", id: bucket.volume.id }} className="mx-0.5" />}
                />
              )}
            </div>
            {/* 排在这一卷最前面的绿影（`afterId` 为 null）。真实那几行一格没动。 */}
            {!foldedVolumes.has(bucket.key) &&
              ghostsAfter(shadow, null).map((ghost, at) => (
                <LiveGhostRow key={`${ghost.title}-${at}`} ghost={ghost} indent="px-2.5" />
              ))}
            {!foldedVolumes.has(bucket.key) &&
              bucket.chapters.map((item) => {
              /**
               * 章那一行报的字数，和它底下节拍那一行报的，必须是同一份文本、同一把尺。
               *
               * 从前这里写的是 `item.wordCount` —— 服务端算好存在作品树上的那个数。
               * 作者 2026-09-09 实测报的就是它：打字的时候章字数不动，节拍字数在动。
               * 底下那一行一直是现算的（`session.drafts[item.id] ?? item.text` 过
               * `manuscriptCharacterCount`），所以差的不是「热更新」这一件事，是**两行
               * 各用各的口径**：一行读落库的数，一行读手上的草稿。
               *
               * 两件都跟着改：文本取草稿（没有草稿才退回落库的正文），数法用节拍那一行
               * 用的同一个函数（不计空白）。合起来一章报的数就是它各节拍报的数之和，
               * 作者打一个字两行一起动。
               */
              /** 这一行上要画什么（没有影子就是 undefined，什么都不加）。 */
              const mark = shadow.rows[item.id];
              const itemText = session.drafts[item.id] ?? item.text;
              // 按章、按这一份正文记住数过的那一个（`chapterTextCount`，同协作格的 `chapterWords`）：~~每画一次全书每章重数一遍~~——310 章 180 万字
              // 每打一个字 8 ms 光数字数（EXP-BATCH2 单 5 · M4）。打字那一章正文换了一份才重数它。
              const itemCount = chapterTextCount(item.id, itemText);
              /** 这一章此刻拖不拖得动（同 `chapterDrag` 的 `canDrag`）：拖不动的「·」上不给抓手光标。 */
              const draggable = !treeLocked && session.frozenChapters[item.id] === undefined;
              /**
               * 这一行正改着名字（`ChapterNameField`）：主按钮换成输入框 + ✓，↗ × 那一摞不画（它叠在行的右边上，会盖住 ✓）。
               */
              const renaming = renamingChapterId === item.id;
              /*
                「·」/ ▼ 那一格的字形与颜色、号那一格：主按钮和改名那一阵摆的是同样的两格，写一份，进出编辑这一行左边一个像素都不挪。
                两格各自的来由写在主按钮里用到它们的那一处。
              */
              const { glyph: handleGlyph, tone: handleTone } = chapterHandle(item.id === currentChapterId, beatsFoldedFor === item.id);
              const heading = chapterHeading(session.planWork, item.id);
              const number = heading.number;
              /*
                改名那一支、这一章的节拍（只有正打开的那一章展开时有）、排在它后面的绿影：照旧在这一层拼（它们用着这一层的一堆状态），交给
                `ChapterRow` 摆；没有的时候是 `null`，那几行（别的 300 章）的 props 一样就不重画。
              */
              const rename = renaming ? (
                  <ChapterNameField
                    lead={
                      <>
                        {/* 只是那个记号，不是抓手：改名那一阵这一行拖不动。 */}
                        <span aria-hidden="true" className={`-my-1 flex items-center self-stretch py-1 pl-2.5 ${handleTone}`}>
                          {handleGlyph}
                        </span>
                        <ChapterNumberCell current={item.id === currentChapterId} number={number} />
                      </>
                    }
                    label={`第${number}章章名`}
                    inputRef={chapterNameRef}
                    value={chapterDraft}
                    onChange={setChapterDraft}
                    onConfirm={() => confirmChapterName(item.id)}
                    onCancel={() => setRenamingChapterId(null)}
                  />
              ) : null;
              /*
                这一章那一组节拍的影子。**一章一组**：节拍的「排在谁后面」只在它自己那
                一章里说得通，不认组的话别的章的绿影会画到这一章底下来。只在这一章展开着时算（别的章不画节拍）。
              */
              const beatShadow =
                chapter !== null && item.id === chapter.id && beatsFoldedFor !== item.id
                  ? liveShadowOf(liveLayers, { in: "beats", chapterId: item.id }, nameOf)
                  : null;
              const beats =
                beatShadow === null || chapter === null ? null : (
                  <div className="mb-2 ml-5 border-l border-(color:--c-e1d8ce) pl-2">
                    {/* 排在这一章最前面的那几拍绿影（`afterId` 为 null）。 */}
                    {ghostsAfter(beatShadow, null).map((ghost, at) => (
                      <LiveGhostRow key={`${ghost.title}-${at}`} ghost={ghost} indent="pl-2 pr-1" />
                    ))}
                    {/*
                      按正文里的次序摆（作者 2026-09-27：「章节下的节拍显示顺序调整，永远按照正文中的顺序显示，最早的文本区域显示第一个
                      节拍，最晚的显示最后一个」）；没定范围的排在最后。只是摆的次序，存下的 `position` 不动（`beatsInTextOrder`）。
                    */}
                    {beatsInTextOrder(chapter.beats).map((beat) => {
                      const active = session.beatId === beat.id;
                      /** 这一拍上要画什么（没有影子就是 undefined）。 */
                      const beatMark = beatShadow.rows[beat.id];
                      /*
                        改色那一条（H 单 `beat.fields`）：颜色就显示在这一行（行头那颗点），改的那一格只画 diff——那颗能点的不画，换成前后两颗
                        （旧的淡、红圈，新的绿圈），行尾也就不再多一句「改动」。「跟着正文长」这一行不显示，照旧只靠底色和「改动」。
                      */
                      const colorDiff = beatMark?.of === "changed" ? beatMark.fields.find((one) => one.key === "color") : undefined;
                      /** 改名那一条（`beat.fields` 的标题）：名字那一格的前后，作者能直接在新名字上改（见下面画名字那一格）。 */
                      const titleDiff = beatMark?.of === "changed" ? beatMark.fields.find((one) => one.key === "title") : undefined;
                      const editing = editingBeatId === beat.id;
                      const color = shownData(beat.color);
                      // 本章总览「节拍」那一段报的也是这一个数（`beatCharacterCount`，同一个函数）。
                      const characterCount = beatCharacterCount(itemText, beat.range);
                      return (
                        <div key={beat.id}>
                        <div
                          /*
                           * 右内边距从 `px-2`（8px）拆成 `pl-2 pr-1`（左 8px 不动，
                           * 右 4px），和卷那一行同一个理由、同一个写法（见上面那一段
                           * 「卷的右上箭头和章没有对齐」）——这一行右边那一条现在要和
                           * 章那一行右边那一条按同样的四段拼出来，见底下那个占位。
                           *
                           * `hover:bg-white/60` 是作者 2026-09-09 要的（「节拍 hover
                           * 到上面没有阴影，应该参考章的hover效果」）。**照抄章那一行
                           * 没选中时的那一个类**，不是另调一个近似色：两行挨着，两种
                           * 白就是两种东西。底下那个 `style` 只在选中时才写
                           * `background`，所以没选中这一支不会被行内样式盖掉。
                           *
                           * ~~`hover:text-[#5a5149]`~~ 跟着删了：它从来没生效过。底下
                           * `style` 里的 `color` 是行内样式，任何类都盖不过它——浏览器
                           * 里指上去读到的是 `color(srgb 0.343 0.547 0.404)`（那句
                           * `color-mix`），不是 `#5a5149`。留着就是一个没人知道还算不
                           * 算数的类。
                           */
                          data-beat-row={beat.id}
                          data-live-mark={beatMark?.of}
                          // 浅的那几层：落点不认它（同章那一行）。
                          data-live-faint={beatMark?.faint ? "" : undefined}
                          className={`group/beat relative flex w-full items-center gap-2 rounded-md py-1.5 pl-2 pr-1 text-left text-[13px] transition ${
                            beatMark !== undefined
                              ? liveMarkClass(beatMark)
                              : active
                                ? "z-20 font-medium opacity-100 shadow-sm"
                                : "text-(color:--c-958a7f) hover:bg-white/60"
                          }`}
                          /*
                            有记号的时候**不写那一行 `background`**：行内样式盖得过任何
                            类，写了的话红影绿影会被这一拍自己的颜色顶掉，屏幕上就只剩
                            一圈边。文字颜色照旧跟着这一拍走，那是它的身份。
                          */
                          style={{
                            color: active
                              ? color
                              : `color-mix(in srgb, ${color} 48%, var(--c-71675e))`,
                            ...(active && beatMark === undefined
                              ? {
                                  background: `color-mix(in srgb, ${color} 13%, white)`,
                                }
                              : {}),
                          }}
                          onClick={() => {
                            if (!active) onBeatSelect?.(beat.id);
                            setEditingBeatId(beat.id);
                            setEditingTitle(beat.title);
                          }}
                        >
                          {colorDiff !== undefined ? (
                            <span data-live-beat-color="" className="flex shrink-0 items-center gap-1">
                              {/* 两颗点的底色就是那两种颜色（`style`），挂不带底色的 `before` / `after`：换看法只藏另一颗，不压它的颜色。 */}
                              <span
                                data-diff="removed"
                                title={`原来的颜色 ${colorDiff.before}`}
                                className={`${DIFF_SIDE.before} h-2.5 w-2.5 rounded-full opacity-45 ring-2 ring-(color:--c-9c4c4c)/45`}
                                style={{ background: colorDiff.before }}
                              />
                              <span
                                data-diff="added"
                                title={`改成的颜色 ${colorDiff.after}`}
                                className={`${DIFF_SIDE.after} h-2.5 w-2.5 rounded-full ring-2 ring-(color:--c-2f6b41)/45`}
                                style={{ background: colorDiff.after }}
                              />
                            </span>
                          ) : (
                          <button
                            type="button"
                            aria-label={`更改节拍「${beat.title}」颜色`}
                            className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white/75 transition hover:scale-125"
                            style={{
                              background: color,
                              boxShadow: active
                                ? `0 0 0 2px color-mix(in srgb, ${color} 28%, transparent)`
                                : "none",
                            }}
                            onClick={(event) => {
                              event.stopPropagation();
                              setColorBeatId((current) =>
                                current === beat.id ? null : beat.id,
                              );
                            }}
                          />
                          )}
                          {editing ? (
                            <input
                              ref={titleInputRef}
                              aria-label={`节拍「${beat.title}」名称`}
                              value={editingTitle}
                              onChange={(event) =>
                                setEditingTitle(event.target.value)
                              }
                              onClick={(event) => event.stopPropagation()}
                              onKeyDown={(event) => {
                                // 输入法选字时的回车 / Esc 是给输入法的，不是给这个框的（`ime.ts`）。
                                if (imeComposing(event)) return;
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  confirmRename(beat.id);
                                }
                                if (event.key === "Escape") {
                                  setEditingBeatId(null);
                                }
                              }}
                              className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] font-medium outline-none"
                            />
                          ) : (
                            /*
                              截断放在**名字那一行自己身上**，不放在外面这一层：改范围
                              那一类的引文另起一行，外层要是 `truncate`，那一行连同它一
                              起被削掉——1440 的截图上看到的就是半句话断在「沈砚入司的」。
                            */
                            <span className="min-w-0 flex-1">
                              {titleDiff !== undefined ? (
                                /*
                                  live 画着给这一拍改名：新名字能直接改（作者 10-16：「proposal 修改节拍标题或章名的情况下，它改了什么用户就也能在 diff
                                  界面改什么」；`editable`，认不出 / 显示旧版 / 不是待处理就照旧只读）。节拍名在创作页只显示在这一行（正文色带不写名字），
                                  能改的就是这一处。只有名字那一格接编辑，这一行其余的地方照旧点了选这一拍；点在名字上是落光标（`EditableLiveDiff`
                                  拦下了点击，这一行的 `onClick` 收不到）。**不截断**：截断的格子里光标走到右边就看不见了，改名那几拍折成两行。
                                */
                                <span data-live-beat-title="" className="block break-words">
                                  <LiveHit>
                                    <LiveCharDiff before={titleDiff.before} after={titleDiff.after} oneLine editable />
                                  </LiveHit>
                                </span>
                              ) : (
                                <span className="block truncate">
                                  <LiveName mark={beatMark} title={beat.title} />
                                </span>
                              )}
                              {/*
                                ~~`<LiveFields mark={beatMark} />`（一行「范围从「…」到「…」」）~~：行上只画它平时显示的那几格（作者 10-05，
                                规矩在 `LiveCell` 头上）。这一行显示的是节拍名和字数，**范围平时显示在正文里**（节拍色带），改范围那一条的
                                前后也已经画在那儿（`liveBandsOf`：旧范围红、新范围绿）。这一行只靠底色说「这一拍被动了」。
                              */}
                            </span>
                          )}
                          {/*
                            作者 2026-09-09：「你看看，对不齐啊」——章那一行的字数
                            右缘在 181，节拍这一行的在 215，差 34px。

                            **这里不写 34。** 34 是两边各自算完之后的差，谁改了任何
                            一边它当场就是错的。章那一行从右边缘往里数是四段：
                            外层 `pr-1`（4）→ `OutlineJump` 的 `w-6`（24）→ 外层
                            `gap-1`（4）→ 按钮的 `px-2.5` 右半边（10），合起来 42。
                            这一条把**同样四段、同样的类**照原样摆一遍：行上的
                            `pr-1`、这里的 `pr-2.5`、`gap-1`，加一个和 ↗ 同宽的
                            `w-6` 占位。节拍没有 ↗/× 这两颗按钮，那一格就是空的——
                            空的也得占着，不然右缘无从对齐。

                            占位是 `aria-hidden` 的空 `<span>`：屏幕上什么都没有，
                            读屏器那边也不多报一格。

                            **上面这笔账 2026-09-20 起就对不上了，10-25 重算**（作者 10-25 要节拍那一行加删除按钮那一单，量出来节拍的字数右缘比章
                            那一行的往左差 36px，在改之前的 main `8472514` 上就是这样）：那天章那一行的 ↗ × 挪成叠在行上（见章那一行「叠在行上」
                            那一段），章名那颗按钮一直铺到行的右边，章的字数右缘离行右边只剩 6px（行的 `pr-1` 4 + 按钮的 `pr-0.5` 2），节拍这边
                            还照四段 42px 留着那一格空地。~~`pr-2.5` + `gap-1` + `w-6` 占位~~ → 下面那一格只留 `pr-0.5`：行上 `pr-1` 4 + 2 = 6，
                            和章那一行同样两段、同样的类。
                            - 锁显出来时（锁着、继承来的、部分锁定）：字数往左让开锁（`mr-12`），同章那一行那一句。~~`mr-6`（锁在最右边那一格）~~——作者 11-15 起
                              ↗ 那一格空着、锁和章那一行对齐（见锁那一段）。
                            - 指着这一行时锁（淡）和删除那颗 × 都显出来：字数让到 × 左边（`mr-[68px]`，~~`mr-11`~~），不叠在一起（见 × 那一段）。
                            - 改名那一阵 ✓ 同样让开锁（`mr-12`，~~`mr-6`~~）：改名时多半正指着这一行，锁是显着的。
                          */}
                          {(liveMarkLabel(beatMark, session.liveRecalled !== null) ?? liveChangedLabel(beatMark, ["title", "color"])) !== undefined && (
                            <span className="shrink-0 rounded bg-white/70 px-1 text-[11px] text-(color:--c-7d7268)">
                              {liveMarkLabel(beatMark, session.liveRecalled !== null) ?? liveChangedLabel(beatMark, ["title", "color"])}
                            </span>
                          )}
                          <span className="ml-auto flex shrink-0 items-center pr-0.5">
                          {editing ? (
                            <button
                              type="button"
                              aria-label={`确认节拍「${beat.title}」名称`}
                              onClick={(event) => {
                                event.stopPropagation();
                                confirmRename(beat.id);
                              }}
                              className="mr-12 grid h-5 w-5 place-items-center rounded-md bg-white/80 text-[14px] shadow-sm"
                            >
                              ✓
                            </button>
                          ) : (
                            /*
                              章那一行报不报数、节拍这一行报不报数，是**同一条规矩**
                              ——上面那段注释说的「同一份文本、同一把尺」不只管数怎么
                              算，也管什么时候不报。一个字都没有就整格不渲染。

                              这一格的两个 0 没有分别：没有范围的节拍和有范围但一个字
                              没写的节拍，从前印的都是同一根「—」，撤掉它没有抹掉任何
                              今天分得开的区别。它也不是这一行唯一的点击目标——外层那个
                              `<div>` 的 `onClick` 干的是同一件事（选中并改名）。
                            */
                            characterCount > 0 && (
                              <button
                                type="button"
                                aria-label={`节拍「${beat.title}」字数 ${characterCount}`}
                                title={CHARACTER_COUNT_RULE}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  if (!active) onBeatSelect?.(beat.id);
                                  setEditingBeatId(beat.id);
                                  setEditingTitle(beat.title);
                                }}
                                /*
                                  让位（作者 10-25，照章那一行「锁显出来时字数往左让一格」那种让法，见上面那一段）：平时右缘和章那一行的字数对齐；锁显出来
                                  时让开锁（`mr-12`，同章那一行：锁在右边 33–53px，字数右缘落在 54px）；指着这一行时让到删除那颗 × 左边（`mr-[68px]`：× 占右边 57–73px，字数右缘
                                  落在 74px）。~~`mr-6` / `mr-11`~~：那时锁在最右边那一格（4–24px）、× 在 28–44px——作者 11-15 要节拍行的锁和章行对齐（见锁那一段）。
                                */
                                className={`text-[12px] tabular-nums opacity-60 transition-[margin] group-hover/beat:mr-[68px] ${
                                  lockLookOf(session, { kind: "beat", id: beat.id }) === "none" ? "" : "mr-12"
                                }`}
                              >
                                {characterCount}
                              </button>
                            )
                          )}
                          </span>
                          {/*
                            锁定（作者 10-21）：落在上面那一格留出来的右边那一块里，不挤字数。没锁时指到这一行才显（`group/beat`）。~~同卷、章那两行，最右边那一格~~
                            ——作者 11-15「统一成× 🔒↗ 吧」：卷、章两行是 × 🔒 ↗，节拍这一行没有 ↗，就是 × 🔒（× 在锁左边）。~~锁照旧是最右边那一格~~——作者 11-15
                            （单子 order-chapter-header-three-lines · B，回「可以」）：**↗ 那一格空着**，锁照样落在「× 🔒 ↗」中间那一格，和章那一行的锁上下对齐成一列：
                            章那一行那一摞贴在 `right-1`，↗ 24px + 间距 2px + 锁自己 `mx-0.5` 2px → 锁的右缘在 32px，再加章那一行一直带着的 1px 边框（不选中时是透明的，`right-*` 从边框
                            里面量）→ 这里 `right-[33px]`（~~`right-8`~~：差那 1px，e2e 量出来章 244 / 节拍 245）；× 照章那一行在锁左边隔 4px（`right-[57px]`）。
                            e2e row-icon-order 量同一棵树里章行、节拍行的锁 x 相同。
                          */}
                          {/*
                            删这一拍（作者 10-25：「侧边栏节拍hover上去显示删除按钮」）：样子照章那一行那颗 ×（同一个 `Glyph`、同尺寸、同颜色、同悬停红），
                            平时看不见，指到这一行（`group/beat`）或 Tab 停上去（`focus-visible`，自带白底，压在字数上也读得清，同 `OutlineJump`）才显。
                            叠在锁左边：锁占右边 33–53px（↗ 那一格空着，见锁那一段），× 隔 4px（同章那一行 × 和锁的间距）占 57–73px；字数指着时让到它左边（见字数那一格）。
                            ~~锁占右边 4–24px，× 占 28–44px~~（作者 11-15 锁对齐那一笔以前）。

                            - 改名那一阵（显示 ✓）不画：作者正在给它起名，旁边冒一颗删除是手滑的地方。
                            - 锁着照样能删：锁只管 AI（作者 10-21「只有用户本人通过前端能修改」），这一颗不因为锁灰掉。全局锁定、自动模式在跑也照常
                              （10-22 CONTROL 定：跑着时正文编辑不锁，章树也一样）。
                            - 画着影子（`treeLocked`）的时候删不掉，同删章那一句。
                            - 先问一句（`confirmDeleteBeat`），作者自己删不带墓碑；会话当场拒了（这一章冻着之类）照写入失败那一套报。
                          */}
                          {!editing && (
                            <button
                              type="button"
                              data-beat-delete=""
                              aria-label={`删除节拍「${beat.title === "" ? "未命名节拍" : beat.title}」`}
                              onClick={(event) => {
                                event.stopPropagation();
                                if (treeLocked) return;
                                const title = beat.title === "" ? "未命名节拍" : beat.title;
                                if (!confirmDeleteBeat(title, planNodesAnchoredAtBeat(session.planWork, beat.id).length)) return;
                                deleteWithUndo(title, (option) => {
                                  const refused = session.deleteBeat(beat.id, option);
                                  if (refused !== undefined) session.reportRefusal(`节拍「${title}」没有删：${refused.why}`);
                                  return refused === undefined;
                                });
                              }}
                              className="absolute right-[57px] top-1/2 grid h-4 w-4 -translate-y-1/2 place-items-center rounded text-[13px] leading-none text-(color:--c-bdb1a5) opacity-0 transition hover:bg-white hover:text-(color:--c-a66060) focus-visible:bg-white focus-visible:opacity-100 group-hover/beat:opacity-100"
                            >
                              <Glyph name="close" />
                            </button>
                          )}
                          <LockToggle
                            target={{ kind: "beat", id: beat.id }}
                            reveal="group-hover/beat:opacity-60"
                            className="absolute right-[33px] top-1/2 -translate-y-1/2"
                          />
                          {colorBeatId === beat.id && (
                            <div
                              className={`absolute left-1 top-8 ${LAYER.popup} w-[164px] rounded-xl border border-(color:--c-ddd2c5) bg-(color:--c-fffdf9) p-2.5 shadow-xl`}
                              onClick={(event) => event.stopPropagation()}
                            >
                              <div className="grid grid-cols-4 gap-2">
                                {[
                                  "#5b8def",
                                  "#3cb371",
                                  "#d49a18",
                                  "#d4679a",
                                  "#8a7ce6",
                                  "#2aa8a0",
                                  "#e07a4c",
                                  "#6b9e3a",
                                ].map((preset) => (
                                  <button
                                    type="button"
                                    key={preset}
                                    aria-label={`使用颜色 ${preset}`}
                                    className="h-6 rounded-md border-2 border-white shadow-sm transition hover:scale-110"
                                    style={{ background: preset }}
                                    onClick={() => {
                                      // 画着影子的时候改不了颜色。
                                      if (treeLocked) return;
                                      session.setBeatColor(beat.id, preset);
                                      setColorBeatId(null);
                                    }}
                                  />
                                ))}
                              </div>
                              <label className="mt-2 flex items-center justify-between text-[12px] text-(color:--c-8f8378)">
                                自定义颜色
                                <input
                                  type="color"
                                  aria-label="自定义节拍颜色"
                                  value={color}
                                  onChange={(event) => {
                                    if (treeLocked) return;
                                    session.setBeatColor(beat.id, event.target.value);
                                  }}
                                  className="h-6 w-10 cursor-pointer border-0 bg-transparent p-0"
                                />
                              </label>
                            </div>
                          )}
                        </div>
                        {/* 排在这一拍后面的绿影。 */}
                        {ghostsAfter(beatShadow, beat.id).map((ghost, at) => (
                          <LiveGhostRow
                            key={`${ghost.title}-${at}`}
                            ghost={ghost}
                            indent="pl-2 pr-1"
                          />
                        ))}
                        </div>
                      );
                    })}
                    <AddRowField
                      label="添加节奏"
                      placeholder="添加节奏"
                      confirmLabel="确认添加节奏"
                      onAdd={addBeat}
                    />
                  </div>
                );
              const ghostRows = ghostsAfter(shadow, item.id);
              const ghosts =
                ghostRows.length === 0 ? null : (
                  <>
                    {/* 排在这一章后面的绿影。摆在这一章整块（含它那几拍）之后，
                      「排在谁后面」在屏幕上才对得上。 */}
                    {ghostRows.map((ghost, at) => (
                      <LiveGhostRow key={`${ghost.title}-${at}`} ghost={ghost} indent="px-2.5" />
                    ))}
                  </>
                );
              return (
                <ChapterRow
                  key={item.id}
                  item={item}
                  number={number}
                  name={heading.name}
                  label={modelChapterLabel(session.planWork, item.id)}
                  count={itemCount}
                  current={item.id === currentChapterId}
                  beatsFolded={beatsFoldedFor === item.id}
                  dragging={draggingId === item.id}
                  draggable={draggable}
                  dimmed={dimmed}
                  mark={mark}
                  rename={rename}
                  beats={beats}
                  ghosts={ghosts}
                  pick={selection.on ? selection.stateOf([item.id]) : null}
                />
              );
            })}
            {/*
              每一卷末尾那一行「＋ 添加章」（作者 2026-09-14）。~~和节拍底下那一行是同一个 `AddRowField`。~~ 作者
              2026-10-04 起它是**一颗按钮**：「点击添加章的时候，先创建好新章节（默认名 未命名）、再进入章名编辑模式 默认全
              选文本，可以直接输入文字替换」——点一下就在这一组末尾建一章、名字是「未命名」（`UNNAMED_CHAPTER`，屏幕上本来就
              这么叫没起名的章），新那一行当场变成章名输入框（`ChapterNameField`）。样子不变：同一个虚线框，「添加章」那三个字
              还是从前占位字的颜色。
              挂不挂照旧是 09-12 那一条：真的卷都挂；「未分卷」那一组**只在书里一个卷都没有时**挂
              （「一个卷都没有时，章建进「未分卷」；有了卷以后只建进卷里。」）——判的是 `noVolumes`，
              不是标题。卷折起来时它跟着这一卷的章一起收；`dimmed` 时和章那几行一起淡、一起点不着。
            */}
            {!foldedVolumes.has(bucket.key) && (bucket.volume !== null || noVolumes) && (
              /* `data-tree-tail`：拖着一章指到这一行，落点是这一组末尾（`chapterDrag.ts`）。 */
              <div data-tree-tail="" className={dimmed ? "pointer-events-none opacity-35" : ""}>
                <button
                  type="button"
                  aria-label={`在「${bucket.title}」末尾添加章`}
                  onClick={() => createUnnamedChapterIn(bucket.volume?.id ?? null)}
                  className={`${ADD_ROW_FRAME} text-left hover:bg-white/60`}
                >
                  <span className="w-2.5 text-center text-[14px] text-(color:--c-b29f89)">＋</span>
                  <span className="font-mono text-[12px] text-(color:--c-aa9e92)">添加章</span>
                </button>
              </div>
            )}
          </div>
          );
        })}
        {/*
          ~~树底下那颗常驻的〔＋新建章〕~~ 撤了。作者 2026-09-09 实测：「删掉这里的
          新建章，取而代之使用目前左侧右上角的 + 按钮实现新建章。」——它干的那件事
          （连同「建完当场切过去」，AC5）原样搬到了上面「卷与章」右边那颗 + 上。

          撤的是这个入口，不是这条路：同一个 `session.createChapter`、同一个默认名
          ~~「新的一章」~~（2026-10-04 起「＋ 添加章」、10-05 起「建第一章」都建「未命名」）。两颗一起留着不行——一颗在树里跟着滚、一颗在抬头上不动，作者
          得先想「按哪一颗」，而它们做的是同一件事。

          2026-09-12 又挪了一次：抬头那一颗成了「+ 新增卷」，建章落到每一卷那一行最右边的
          〔＋〕上（书里还没有卷时是「未分卷」那一行、以及空书引导那颗「建第一章」）。

          2026-09-14 再挪一次：卷那一行的〔＋〕撤了，改成每一卷末尾一行「＋ 添加章」。
        */}
        {/* 拖章时临时露出来的「未分卷」落点（见上面 `looseDrop`）。 */}
        {looseDrop && (
          <div data-tree-group={UNVOLUMED_TITLE} data-group-volume="" data-loose-drop="" className="mb-5">
            <div
              data-tree-head=""
              data-lit={looseLit ? "" : undefined}
              className={`mt-1 flex w-full items-center gap-2 rounded-md border border-dashed px-2 py-1.5 text-[12px] transition ${
                looseLit ? "border-(color:--c-c69745) bg-(color:--c-f3e6d2) text-(color:--c-6f5226) ring-1 ring-(color:--c-dcc49a)" : "border-(color:--c-cfc4b8) text-(color:--c-8d8277)"
              }`}
            >
              {/* 和「＋ 添加章」那一行的字对齐：那一行字前面是一格「＋」。这一格不是「添加」，留空。 */}
              <span aria-hidden="true" className="w-2.5 shrink-0" />
              拖到这里：移出卷，放进未分卷
            </div>
          </div>
        )}
        {/* 拖章：松手会插在哪儿（`chapterDrag.ts` 量的，从树的内容顶上算，跟着内容一起滚）。指针出了这棵树就没有这条线——松手不挪。
            指着临时露出来的「未分卷」那一格时也不画：那一格自己亮着。 */}
        {dropLine !== null && !looseLit && (
          <div
            aria-hidden="true"
            data-drop-line=""
            className="pointer-events-none absolute left-2 right-2 z-20 h-0.5 rounded-full bg-(color:--c-b87819)"
            style={{ top: dropLine.lineTop - 1 }}
          />
        )}
      </div>
      {/* 拖章：跟着指针走的那一行，半透明。位置由 `chapterDrag` 每一下 `pointermove` 直接写，不经 React 重画。 */}
      {draggingId !== null && (
        <div
          ref={chapterDrag.ghostRef}
          aria-hidden="true"
          data-drag-ghost=""
          className={`pointer-events-none fixed left-0 top-0 ${LAYER.drag} flex max-w-[220px] items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 opacity-80 shadow-md ring-1 ring-(color:--c-ded4c9)`}
        >
          <span className="text-[13px] text-(color:--c-a79b8d)">·</span>
          <span className="shrink-0 text-[12px] font-semibold tabular-nums tracking-[0.08em] text-(color:--c-8d7f6d)">
            {chapterHeading(session.planWork, draggingId).number}
          </span>
          <span className="truncate text-[14px] text-(color:--c-645b53)">
            {chapterHeading(session.planWork, draggingId).name || UNNAMED_CHAPTER}
          </span>
        </div>
      )}
      {creatingVolume && (
        <NewVolumeDialog
          onCancel={() => setCreatingVolume(false)}
          onConfirm={(title) => {
            if (treeLocked) return;
            const id = session.createVolume(title);
            setCreatingVolume(false);
            // 新的一卷排在所有卷的最后，把它那一行滚到树的正中（「未分卷」还在它下面）。
            if (id !== null) setJustCreated({ id });
          }}
        />
      )}
    </LeftRail>
    </TreeRowContext.Provider>
  );
}

/**
 * 章节抬头右边那三行（作者 11-15，单子 order-chapter-header-three-lines：「这两个按钮现在有点挤，可以重新设计下，去掉按钮边框，上下并排两行文字，点击后保留
 * dropdown配置这些」「把本章总览放在这两行的下一行，这样相当于三行并排」「第三行本章总览末尾也加一个 ›」）每一行的样子：不带边框，靠右，指上去一层浅底；
 * 末尾一颗同样大小、同样淡的箭头（`Chevron`），三行右对齐，三颗箭头在同一条竖线上（e2e 量）。颜色另给（节点 / 时间点同一套，总览琥珀色）。
 * ~~带边框的那一颗时间点、节点那一枚~~（C 那一版）。
 */
const HEADER_LINE = "inline-flex h-6 min-w-0 max-w-full shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[13px] transition";
const HEADER_LINE_PLAIN = "text-(color:--c-514840) hover:bg-(color:--c-f2ede5)";

/**
 * 章节抬头右边第一行：这一章对应的故事线节点（作者 11-14 批，单子 order-collab-layout-abcf · C；11-15 改成三行里的第一行）。
 *
 * - 从各节点自己的对应正文反查（`chapterPlanNodes`，口径写在那里），不加新数据；一个都没对应就这一行不画。
 * - 写第一个（线的颜色点 + 「主线 · 1 沈砚入巡夜司」），不止一个时后面「等 N 个」，末尾下拉箭头。**整行点了出下拉**，列出全部节点，每行带 ↗、点了跳到故事计划
 *   选中那个节点（`session.revealCard`，同浮窗「在主界面打开」那一下）。只有一个节点时也是先出下拉（~~点那一枚直接跳~~，作者 11-15）。
 * - 字太长截短，悬停看全名（`title` 列全部）。只读：这里不改对应正文。
 */
function ChapterPlanNodes({ chapterId }: { chapterId: string }) {
  const session = useSession();
  // 写字那一栏抬头上的计划节点：看正文纸面那一块的明暗。
  const shownData = useDataColor("paper");
  const work = session.planWork;
  const nodes = useMemo(() => chapterPlanNodes(work, chapterId), [work, chapterId]);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
  // 换一章时收起（列的是上一章的）。
  useEffect(() => setOpen(false), [chapterId]);
  if (nodes.length === 0) return null;
  const colorOf = (node: PlanNode) => shownData(work.lines.find((line) => line.id === node.lineId)?.color ?? "#b3a89c");
  const go = (node: PlanNode) => {
    setOpen(false);
    session.revealCard({ kind: "planNode", id: node.id });
  };
  const first = nodes[0];
  const firstLabel = chapterPlanNodeLabel(work, first.id);
  const more = nodes.length > 1 ? ` 等 ${nodes.length} 个` : "";
  return (
    <div ref={rootRef} data-chapter-plan-nodes="" className="relative flex min-w-0 max-w-full justify-end">
      <button
        type="button"
        data-chapter-plan-more=""
        aria-expanded={open}
        aria-label={`这一章对应的故事线节点：${firstLabel}${more}`}
        title={nodes.map((node) => chapterPlanNodeLabel(work, node.id)).join("\n")}
        onClick={() => setOpen((value) => !value)}
        className={`${HEADER_LINE} ${HEADER_LINE_PLAIN} max-w-[320px] ${open ? "bg-(color:--c-f2ede5)" : ""}`}
      >
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colorOf(first) }} />
        <span className="min-w-0 truncate">{firstLabel}</span>
        {more !== "" && <span className="shrink-0 text-(color:--c-a1968b)">等 {nodes.length} 个</span>}
        <Chevron open={open} className="text-(color:--c-aa9a89)" />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="这一章对应的故事线节点"
          className={`absolute right-0 top-full mt-1 ${LAYER.popup} w-[300px] rounded-xl border border-(color:--c-ddd2c5) bg-(color:--c-fffdf9) p-1.5 shadow-xl`}
        >
          <ul className="flex flex-col gap-[2px]">
            {nodes.map((node) => {
              const label = chapterPlanNodeLabel(work, node.id);
              return (
                <li key={node.id}>
                  <button
                    type="button"
                    data-chapter-plan-node={node.id}
                    title={`去故事计划看「${label}」`}
                    onClick={() => go(node)}
                    className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-(color:--c-514840) transition hover:bg-(color:--c-f2ede5)"
                  >
                    <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colorOf(node) }} />
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    <Glyph name="arrow" className="shrink-0 text-(color:--c-aa9a89)" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * 正文抬头那一行窄过这么多就折（`useHeaderFold`）：章名那一块和右边三行并排放不下了。480 = 1280 宽、图标栏在左、协作 400 时左组那一页抬头那一行（1280 − 68 − 240 − 400 −
 * 两边 40 = 492）还不折，作者在 1280 上一直看到的样子不变；两组都放正文、1280 宽、图标栏在上（各 520，抬头那一行 440）折。原来右边那一格（316 / 260）当然折。
 */
const HEADER_FOLD_WIDTH = 480;

/**
 * 抬头那一行（`node`）此刻窄不窄：量它自己的宽（不量里面：折了以后里面变高、宽不变，不会来回跳）。量不出（还没挂上、jsdom 里是 0）交 `fallback`。挂点用 state 递进来，
 * 抬头晚挂上（先画「没有这一章」那一种）时照样接得上（记忆 mount-once-observer-misses-late-nodes）。
 */
function useHeaderFold(node: HTMLElement | null, fallback: boolean): boolean {
  const [narrow, setNarrow] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    if (node === null) return;
    const measure = () => {
      const width = node.clientWidth;
      setNarrow(width > 0 ? width < HEADER_FOLD_WIDTH : null);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return narrow ?? fallback;
}

function CurrentStoryTimePicker({
  time,
  derived,
  rowLayout,
}: {
  time: StoryTime;
  derived: StoryTime;
  /**
   * 抬头是不是「三样排成一行」那种排法（这一页贴着窗口右边那一格：换过位置，或标签页里在右组，`usePageOnRight`）：是就让 ↺ 跟在后面占位。由抬头递进来，和它排成
   * 一行那一下读同一个数。~~自己读 `usePanesSwapped()`~~——标签页里那个开关恒为 false，右组那一页抬头排成了一行、↺ 还按绝对定位伸出去，压在「本章总览」上
   * （CONTROL 整门槛 @2b31407，e2e header-three-lines「换位置那种排法」）。
   */
  rowLayout: boolean;
}) {
  const session = useSession();
  const openPicker = usePicker();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const overridden = session.timeOverride !== null;
  // Conflicts belong to the derived result: an override is the author already
  // having settled it for this round.
  const conflicts = derived.conflicts ?? [];
  const selectedId = overridden
    ? session.timeOverride || "baseline"
    : derived.id ?? "default-baseline";

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        rootRef.current !== null &&
        !rootRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative flex justify-end">
      {/*
        章节抬头右边第二行（作者 11-15，`HEADER_LINE`）：◷ + 时间点名 + 「本轮」「N 处冲突」小签 + 下拉箭头，不带边框，点了出那张时间点设置（内容没动）。
        ~~带边框、金边的那一颗~~。
        「重置为默认时点」↺：~~挪到这一行前面~~（HEADER3 那一版，为了三颗箭头对齐）——作者 11-16（exp EXP-BATCH34）：「那个 ↺ 挪到了时间点那一行的最后，但是不影响
        三个箭头对齐……相当于这个元素和那些在同一行，但是不参与他们的对齐。在箭头后面的一定距离后有 ↺」。所以它挂在这一行**后面**、⌄ 右边隔约 8px（按钮右内边距
        6px + 这里 2px），**绝对定位、不占位**：三颗箭头的位置和没有它时一像素不差，它伸进抬头右边那 40px 留白里（`px-10`）。换位置那种排法三样排成一行、没有
        对齐可言，它照常跟在后面占位（不然压到右边那一样上）。
      */}
      <div className="relative flex min-w-0 items-center">
        <button
          type="button"
          aria-label={`当前故事时间：${time.title}`}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className={`${HEADER_LINE} ${open ? "bg-(color:--c-f2ede5) text-(color:--c-7f541b)" : HEADER_LINE_PLAIN}`}
        >
          <Glyph name="clock" className="text-[14px] text-(color:--c-b87819)" />
          <span className="min-w-0 truncate font-medium">{time.title}</span>
          {overridden && <Tag tone="accent" className="shrink-0 px-1.5 py-0.5">本轮</Tag>}
          {conflicts.length > 0 && (
            <Tag tone="pink" className="shrink-0 px-1.5 py-0.5">
              {conflicts.length} 处冲突
            </Tag>
          )}
          <Chevron open={open} className="text-(color:--c-aa9a89)" />
        </button>
        {overridden && (
          <button
            type="button"
            data-time-reset=""
            aria-label="重置为默认时点"
            title="重置为默认时点"
            onClick={() => session.setTimeOverride(null)}
            className={`grid h-[26px] w-[22px] shrink-0 place-items-center rounded-md text-[15px] text-(color:--c-927044) transition hover:bg-(color:--c-f2ede5) ${
              rowLayout ? "ml-0.5" : "absolute left-full top-1/2 ml-0.5 -translate-y-1/2"
            }`}
          >
            ↺
          </button>
        )}
      </div>
      {open && (
        <div
          role="dialog"
          aria-label="选择当前故事时间"
          className={`absolute right-0 top-full mt-1 ${LAYER.popup} w-[326px] rounded-2xl border border-(color:--c-dfd2c1) bg-(color:--c-fffdf9) p-4 shadow-[0_18px_55px_var(--c-r70-56-41-0_18)]`}
        >
          <div className="flex items-start justify-between gap-3 border-b border-(color:--c-eee5da) pb-3">
            <div>
              <Kicker className="text-(color:--c-a0958a)">本轮当前故事时间</Kicker>
              <div className="mt-1 text-[14px] font-medium text-(color:--c-4c443c)">
                {overridden ? "已手动覆盖" : "按作品规则计算"}
              </div>
            </div>
            <Tag tone={overridden ? "accent" : "green"}>
              {overridden ? "本轮覆盖" : "默认"}
            </Tag>
          </div>
          {conflicts.length > 0 && (
            <div
              role="group"
              aria-label="互相矛盾的时间标注"
              className="mt-3 rounded-xl border border-(color:--c-eccfcf) bg-(color:--c-fdf4f4) p-3"
            >
              <div className="text-[13px] font-medium text-(color:--c-96504f)">
                此处有 {conflicts.length} 处互相矛盾的标注
              </div>
              <p className="mt-1 text-[12px] leading-4 text-(color:--c-a7807f)">
                系统不会替你挑一个。下面选定只对本轮生效，不会改动计划。
              </p>
              <div className="mt-2 space-y-1">
                {conflicts.map((conflict) => (
                  <button
                    type="button"
                    key={`${conflict.nodeId}-${conflict.refId}`}
                    onClick={() => {
                      session.setTimeOverride(conflict.timePointId);
                      setOpen(false);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-2 text-left text-[12px] text-(color:--c-7c6b5c) ring-1 ring-(color:--c-f0dede) hover:ring-(color:--c-dcb0b0)"
                  >
                    <span className="font-medium text-(color:--c-5f544a)">
                      {timeTitle(session.planWork, conflict.timePointId)}
                    </span>
                    <span className="truncate text-(color:--c-a89a8c)">
                      {nodeLabel(session.planWork, conflict.nodeId)}
                    </span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  session.setNodeId(conflicts[0].nodeId);
                  session.setSurface("plan");
                  setOpen(false);
                }}
                className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-(color:--c-e6cccc) px-2 py-1.5 text-[12px] text-(color:--c-96504f) hover:bg-white"
              >
                去计划页查看这 {conflicts.length} 处 <Glyph name="arrow" />
              </button>
            </div>
          )}
          <div className="mt-4 space-y-1 border-l border-(color:--c-e1d5c6) pl-3">
            <button
              type="button"
              onClick={() => {
                session.setTimeOverride(null);
                setOpen(false);
              }}
              className={`relative block w-full rounded-xl px-3 py-2.5 text-left ${selectedId === (derived.id ?? "default-baseline") && !overridden ? "bg-(color:--c-fff4dc)" : "hover:bg-(color:--c-faf6ef)"}`}
            >
              <span className="absolute -left-[19px] top-3 h-2.5 w-2.5 rounded-full border-2 border-(color:--c-fffdf9) bg-(color:--c-b87819)" />
              <div className="flex items-center justify-between text-[13px] font-medium text-(color:--c-51483e)">
                <span>{derived.title}</span>
                {!overridden && <span className="text-[12px] text-(color:--c-b87819)">当前默认</span>}
              </div>
              <div className="mt-1 text-[12px] leading-4 text-(color:--c-9b8d7d)">{derived.source}</div>
            </button>
            {/* 具体时刻改由时间轴 picker 选取：扁平列表在压力样本的
                240 个时间点下完全不可用，也看不见作者建的分组。 */}
            <button
              type="button"
              onClick={() => {
                openPicker({
                  kind: "time",
                  title: "本轮改用哪个时间点",
                  current: overridden ? session.timeOverride || null : derived.id,
                  onPick: (id) => session.setTimeOverride(id ?? ""),
                });
                setOpen(false);
              }}
              className="relative block w-full rounded-xl px-3 py-2.5 text-left hover:bg-(color:--c-faf6ef)"
            >
              <span className="absolute -left-[19px] top-3 h-2.5 w-2.5 rounded-full border-2 border-(color:--c-fffdf9) bg-(color:--c-c69745)" />
              <div className="flex items-center justify-between text-[13px] font-medium text-(color:--c-51483e)">
                <span>
                  {overridden
                    ? timeTitle(session.planWork, session.timeOverride || null)
                    : "改用别的时间点…"}
                </span>
                <Chevron className="text-(color:--c-a79b8d)" />
              </div>
              <div className="mt-1 text-[12px] leading-4 text-(color:--c-9b8d7d)">
                在时间轴上按分组查找，可搜索
              </div>
            </button>
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-(color:--c-eee5da) pt-3">
            <span className="text-[12px] text-(color:--c-a0958a)">手动选择只影响本轮协作与查看</span>
            <button
              type="button"
              disabled={!overridden}
              onClick={() => {
                session.setTimeOverride(null);
                setOpen(false);
              }}
              className="text-[12px] text-(color:--c-9a5a00) disabled:cursor-not-allowed disabled:opacity-35"
            >
              ↺ 重置为默认
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/*
 * ~~`SelectionPrompt`——正文里那张「焦点协作」卡（「就这段 / 当前位置」、三个预设、「协作提示」、
 * 「生成正文候选」、从 `candidates` 里拿一版假的「纯正文候选」、「预览并采纳」、「再要一版」）。~~
 *
 * 作者 2026-09-12：「取消正文中点击、或选择文本时的小圆点按钮和弹出对话框。取而代之地，职能
 * 移交给下方的输入框」。卡和它背后那几样只为它活着的东西（`submitted`、`replaceSelection`、会话上的
 * `compose` / `candidateId`、`withMockedPanels` 补的 `candidates`）一起撤了。它的职能交给了
 * 底栏输入框上方那条引用条（`agent/CollabThread.tsx` 的 `Composer`）：选区从那里送进真的对话，
 * 改稿走的是 agent 的提议那一整条（`ChangeListPanel`），这张卡上那一版假的候选从来没连到过它。
 */

/**
 * 创作页的统一侧边栏 —— 标注 1 与标注 2 的落点。
 *
 * 三格页签拆掉了：竖列上的每一段可以同时摊开。`当前故事时间` 从正文抬头收进这里的
 * 抬头位（标注 2），于是「本轮按哪个时刻协作」和「本轮实际会参考什么」在同一栏里。
 *
 * **段落本身已经不住在这里了。** 作者 2026-09-09：「现在三个页面上共享页边协作的
 * 内容，协作清单都撤掉」，追问「『正在参考』跟着一起过去吗」答「跟着一起过去」。
 * 所以「协作」和「正在参考」变成 ~~`collabSection()` / `contextSection()` 两个不收
 * props 的段落~~ 三个页面共用的一格（B8-3 起是没有标题条的 `CollabBody`；B8-4 起「正在参考」收进了它里面的
 * 「下一轮」卡），三个页面各排一份；这一层只剩下这一屏独有的那一件事：~~抬头~~ 那个
 * `header` 位（2026-09-16 作者裁掉了「页边协作」那条抬头，这一格现在就是预览横幅本身；
 * 当前故事时间 2026-09-09 已经搬回正文抬头去了），外加
 * 把「协作」点名摊开的那条指令（`useCollabReveal`，只这一栏
 * 有，理由写在它头上）。中间原来那一段「变更清单」整格撤了，去处见 `ChangeListTab`
 * 头上那一段。
 */
function WriteSidebar({ dimmed }: { dimmed: boolean }) {
  // ~~`useCollabReveal`：从底栏发出去那一下把折着的「协作」摊开~~——B8-3 起「协作」不是一段了、不能折（D63）；
  // 从目录 / 只读那一条发出去回到正在说的那一条，由 `CollabTab` 那一层管（D69）。
  return (
    <UnifiedSidebar
      dimmed={dimmed}
      // ~~`SidebarHeader kicker="页边协作"`~~ 作者 2026-09-16 第二轮验收：「右侧顶栏页边协作
      // 这一条删掉」。四个字、底下那条 `border-b`、为空横幅留的那一格，一起走。
      //
      // **横幅留着**（CONTROL 2026-09-16 裁决）：那是作者 2026-09-10 自己要的「⚠ 正在应用
      // 变更清单预览 / 退出预览」，也是这一页退出预览的两个出口之一（另一个是再点一下那条
      // 点亮着的提议卡）。现在它**就是** `header`：没有预览时它 `return null`，而
      // `UnifiedSidebar` 那一层是光秃秃的一句 `{header}`（没有包一层带边框或内边距的壳），
      // 所以常态下右侧栏顶上一个像素都不出——不留空横线，也不留空白占位。
      header={<ChangePreviewBanner />}
      sections={[]}
      // 作者 2026-09-15 第 4 条：「将协作作为侧边栏唯一的section」（D63）。「正在参考」B8-4 之前暂时挂在它下面。
      // LB：协作那一格只挂一份、换页不卸，这里只是它在这一页侧栏里的位置（`CollabDock.tsx`）。
      pane={<CollabPaneSlot />}
    />
  );
}

/**
 * 「协作」那一格接进真对话的地方。
 *
 * 这里只做三件 MarginPanel 才知道的事，剩下的都在 `src/agent/`：
 *
 * - **焦点是章**，不是选区。选区一直在动，章不动；`focus.ts` 说明了为什么焦点里
 *   只放 id 不放标题。
 * - **送出的清单原文就是「正在参考」那一格给作者看的那一段**——同一个
 *   `renderContextList(list)`，不是照它再拼一份。「作者确认的就是送出的」因此是
 *   字面成立的。
 * - **「此刻」先确认还活着**。服务端不校验这个 id，传一个已删的时间点不会报错，
 *   只会让五个工具一致地答「此刻尚未出现」。
 */
/**
 * 这一轮主要对着谁——标签那一排页面那一枚（作者 11-14 · B）。故事计划「故事线」那一格选中的节点、世界观「设定」那一格打开的卡；创作页、
 * 别的那几格、没选中都是 `null`（第一枚就是「本章」）。读的是作者此刻在屏幕上选着的那一个（`session.nodeId` / `conceptId`）。
 */
function useContextFocusChip(): ContextFocusChip | null {
  const session = useSession();
  const work = session.bookWork;
  if (session.surface === "plan" && session.planPane === "tree" && session.nodeId !== null) {
    const node = nodeById(work, session.nodeId);
    if (node !== undefined) return { label: "节点", name: node.title.trim() === "" ? "未命名节点" : node.title };
  }
  if (session.surface === "world" && session.worldPane === "setting" && session.settingView === "concept" && session.conceptId !== null) {
    const card = work.concepts.find((one) => one.id === session.conceptId);
    if (card !== undefined) return { label: "设定卡", name: card.title.trim() === "" ? "未命名设定" : card.title };
  }
  return null;
}

/**
 * 框里看得见的那句提示，跟着页面走（作者 11-14 · B）。创作页不给（`undefined`）：照旧「对这一章说点什么…」/ 书里还没有章时「对这本书说点什么…」。
 * 可访问名不跟着变（CONTROL 定，`CollabThreadProps.placeholder`）。
 */
function composerPlaceholder(surface: Surface, focus: ContextFocusChip | null): string | undefined {
  if (surface === "plan") return focus?.label === "节点" ? "对这个节点说点什么…" : "对故事计划说点什么…";
  if (surface === "world") return focus?.label === "设定卡" ? `对『${focus.name}』这张卡说点什么…` : "对设定说点什么…";
  return undefined;
}

/** 照标签记录开书以后问过一次目录的那几层标签页（按那一层的 `collab` 认，换一本书是新的一层）。 */
const RECORD_CHECKED = new WeakSet<object>();
/** 开书以后问过后端「上次开着哪条」的那几层标签页（同 `RECORD_CHECKED`，按那一层的 `collab` 认）。 */
const OPEN_ASKED = new WeakSet<object>();
/** 目录上一次滚到哪儿记在协作标签页记忆里的那一格（`CollabTab` 的 `directoryMemory`）。 */
const DIRECTORY_KEY = "collab:directory";

function CollabTab({
  selection,
  list,
  pendingAsk,
  onPendingAskSent,
}: {
  selection: ManuscriptSelection | null;
  list: ContextList;
  /** 页边提议卡上拟好、等着送进这条脉络的一句话。见 `MarginPanel` 里那一段。 */
  pendingAsk: PendingAsk | null;
  onPendingAskSent: () => void;
}) {
  const session = useSession();
  const existenceGate = useExistenceGate();
  const { chapter } = useChapter();
  /*
    协作标签（第二期，单子 order-tabs 5.1；`design-2.md`「同一时间只有一条对话在跑」）：协作那一格挂在哪个协作标签上（`liveCollab`），那个标签指着什么——主页 /
    一条对话 / 还没建的新对话——这一格就画什么（下面「标签 → 这一格」那个 effect）；这一格里点的「‹ 历史」、目录里一行、「＋ 新对话」、发出第一句……都改标签
    （`collabTabs`），不自己换视图。没挂标签页那一层（单挂协作格的测试）照旧自己换。
  */
  /*
    **每个协作标签一份**（不同对话同时回答，作者 11-16，单子 order-dual-run；`CollabDock` 文件头）：这一份挂在哪个协作标签上（`useCollabInstance`），那几下改的就是
    它自己那个标签（`collabFor`）——~~协作那一格只挂在 `liveCollab` 上~~。`live`：这一份是不是 live 的那一份（只有它碰会话上「开着哪条」那一份记录，见下面）。
  */
  const instance = useCollabInstance();
  const tabsApi = useOptionalTabs();
  const collabAll = tabsApi?.collab ?? null;
  const collabFor = tabsApi?.collabFor ?? null;
  const collabTabs = useMemo(
    () => (instance.tabId === null || collabFor === null ? collabAll : collabFor(instance.tabId)),
    [instance.tabId, collabFor, collabAll],
  );
  const ownTab =
    tabsApi === null ? null : instance.tabId === null ? (tabsApi.liveCollab?.tab ?? null) : locateTab(tabsApi.state, instance.tabId);
  const ownTarget = ownTab === null ? null : collabTarget(ownTab);
  const ownKey = ownTab === null ? null : `${ownTab.id}|${ownTab.target ?? ""}`;
  /*
    全自动替身问下一步之前要作者自己定的那几条（H1 跟进单 order-fe-standin-needs-author，`autoNeedsAuthorMarks`）：照问的那一刻的会话算（隔着几拍才问，
    读 ref 里最新那一份）。会清掉值那一种问后端的数单独记一份（卡上那一份在 `ChangeListTab` 里、卡没画出来时不在）。
  */
  const standinDrops = useMemo(() => settingsDropImpacts(), []);
  const standinNow = useRef<() => StandinNow>(() => {
    throw new Error("standinNow 还没接上");
  });
  standinNow.current = () => ({
    book: session.bookWork,
    drafts: session.drafts,
    globalLock: session.globalLock,
    cardOrder: session.cardOrder,
    version: session.collabActivity + session.changeDecisionCount,
  });
  const autoNeedsAuthor = useCallback(
    (threadId: string, signal: AbortSignal) => autoNeedsAuthorMarks(threadId, signal, () => standinNow.current(), standinDrops),
    [standinDrops],
  );
  /*
    光标所在那一章；书里一章都没有就是整本书（作者 2026-10-01：「刚创建的书为什么不显示协作框……包括没有章节的时候」）。
    ~~`chapterFocus(chapter?.id ?? null)`，没有章就是 `null`~~——`null` 一路挡到底：铸不出新对话的 id、发问和
    「＋ 新对话」都被挡住，新建的书三个页面都协作不了。
  */
  const focus = collabFocus(chapter?.id ?? null);
  /**
   * 哪一条对话**已经建起来**了（作者 2026-09-12：「一章可有多条，手动开新的」）。规矩写在
   * `agent/activeThread.ts` 头上。目录里那一行「当前」、页边提议卡认的都是它。
   */
  // 钉子不带章了（⑤-3b）：读就是读那一格，换章不动它——接着哪一条在发问那一刻判
  // （`agent/continuation.ts`）。
  const pinnedThreadId = session.threadPin?.threadId ?? null;
  /**
   * 还没建起来的那条新对话的 id。
   *
   * 作者 2026-09-17（⑤-3d）：「这一个空对话就不应该出现。它的创建应该推迟到出现用户发问之后。
   * 在用户发问时，按照逻辑，如果需要创建再进行创建。」问「＋ 新对话」是不是同一个原则，答「同意」。
   *
   * ~~开页（重开页面、重开作品）钉的是一条当场 mint 出来的空对话，视图停在目录（⑤-3c）~~
   * ——**钉上就等于建了**：目录那一片给还没落库的那条补的「当前」行当场出现，而作者看见的正是
   * 它（「当前无协作记录 · 0 轮 · 当前 · 刚刚」），问「是不是启动时建了一条对话」。
   *
   * **可输入框长在 `PinnedThread` 里**（`CollabThread` 没有 threadId 时那一支没有输入框），而作者
   * 09-11 定的是「底栏总是出现」，⑤ 规则 1 又要求在目录上发得出话。所以这一枚 id 照旧当场铸，只是
   * **不钉**：屏幕上那条还没建的新对话该有的都有（输入框、「上下文」卡），而「建没建起来」由
   * `session.threadPin` 一个字段单说——目录和页边卡问的是那一个。
   *
   * **它住在会话上（`session.draftThread`），不住在这一格自己手里**：换页是把整页卸掉换上另一页，
   * 放在这一格的 state 里，作者在计划页的新对话里点「使用新版重做」，换页那一下这一枚就
   * 重铸了，那句话从此对不上任何人。理由写全在 `session.tsx` 的 `draftThread` 那一段上。
   *
   * **为什么不让它进 `threadPin` 再补一个「其实还没建」的旗子**：钉子有没有值就是「建起来了」的
   * 定义（`agent/activeThread.ts`）。补旗子等于同一件事两条路，而目录、页边卡、接续规则各读一条。
   *
   * **不拿 `threadIdForFocus(focus)` 顶上**：那是这一章的旧形状 id，库里多半真有一条（作者一直在
   * 说的那条），拿它当新对话就是把作废的那套「自动认」换个写法再做一遍。`newThreadId` 后半截是
   * ULID，一定是新的、一定不在目录里。
   *
   * 用「还没有才铸」那一支：StrictMode 下这个 effect 跑两遍，第二遍不许换一枚。**换章不重铸**
   * ——同 ⑤-3b 的钉子，换章一个字都不动。
   */
  const draftThreadId = session.draftThread?.threadId ?? null;
  /**
   * 协作这一格此刻**跑**哪一条：建起来的那一条，还没建就是上面那一枚。
   *
   * 往下传的是它（对话那一格、页边提议卡、「上下文」卡的基准）。**「跑哪一条」和「建没建」是两件
   * 事**，`runningThreadId` 是全项目唯一把两者合起来的地方——下游一个字都不必分辨。
   */
  const threadId = runningThreadId(session);
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  /*
    焦点永远在（没有章就是整本书），所以这一枚永远铸得出来。**铸的时候钉在哪就用哪一个当前半截**（空书上是
    `work~<ULID>`），之后换焦点不重铸——同上面「换章不重铸」，空书里建了第一章也一样。依赖里只有 `threadId`：焦点
    变了不该让它再跑一遍（它跑了也什么都不做，`threadId` 已经有了）。
  */
  const focusRef = useRef(focus);
  focusRef.current = focus;
  useEffect(() => {
    if (threadId !== null) return;
    session.setDraftThreadIfAbsent({ threadId: newThreadId(focusRef.current) });
  }, [threadId, session.setDraftThreadIfAbsent]);
  /*
    ~~把作者那两项协作设置读回来（`ensureCollabSettings`）：判定路同步读 `currentContinuationSettings()`~~——单 32 删了那两项设置（超时时间、跨章
    直接开新对话），判定不再读设置（`agent/continuation.ts`），`/settings/collaboration` 后端也拿掉了。
  */
  /** 正在说的这一条眼下在不在回答、说过几轮——「＋ 新对话」按不按得下看它。 */
  const [conversation, setConversation] = useState<{
    running: boolean;
    roundCount: number;
    firstQuestion: string | null;
    /** 这一份是哪一条报的（`onConversationState`）；还没报过是 `null`。 */
    threadId: string | null;
    /** 对话停用着（告示挂着的那三种）。目录那句空状态的话听它（CONTROL 2026-09-17）。 */
    disabled: boolean;
  }>({ threadId: null, running: false, roundCount: 0, firstQuestion: null, disabled: false });
  /**
   * 「上下文」卡折叠态下半段要的基准（B9-2）：**这一条脉络上一次已经完成的那一轮，真的发出去的那一份清单**。
   *
   * 时机取 `onConversationState` 报的 `running` 翻转：
   *
   * - **false → true**：这一轮刚发出去，此刻手上的 `list` 就是它带走的那一份（`contextText` 也是同一份算出来的），
   *   先记成 pending；
   * - **true → false**：它跑完了，pending 从此就是「上一次已经完成」的基准，落到会话上（换页不丢）。
   *
   * 跑到一半换页把这一层卸了，pending 跟着没——那一轮就没有基准，卡上下半段留空。不编。
   *
   * **这个回调的身份必须是稳的。** `CollabThread` 那一头是在 effect 里调它的，而它本身在那个 effect 的依赖里：
   * 传一个每次渲染都新的函数，effect 每次渲染都重跑、`setConversation` 每次拿到一个新对象，就是一个停不下来的
   * 重渲染圈。所以外面的东西一律走 ref，`useCallback` 的依赖是空的。
   */
  const listRef = useRef(list);
  listRef.current = list;
  const noteContextSentRef = useRef(session.noteContextSent);
  noteContextSentRef.current = session.noteContextSent;
  const runningRef = useRef(false);
  const sentPending = useRef<{
    threadId: string;
    /** 这一轮落在哪一章；整本书是 `null`（`focusChapterId`）。基准只认「同为本章」或「同为整本书」的上一轮。 */
    chapterId: string | null;
    entries: Record<string, string>;
  } | null>(null);
  const handleConversationState = useCallback(
    (state: {
      threadId: string | null;
      running: boolean;
      roundCount: number;
      firstQuestion: string | null;
      disabled: boolean;
    }) => {
      setConversation(state);
      if (!runningRef.current && state.running) {
        sentPending.current =
          state.threadId === null
            ? null
            : {
                threadId: state.threadId,
                chapterId: focusChapterId(focusRef.current),
                entries: entrySignatures(listRef.current),
              };
      }
      if (runningRef.current && !state.running) {
        const sent = sentPending.current;
        sentPending.current = null;
        if (sent !== null) noteContextSentRef.current(sent.threadId, sent.chapterId, sent.entries);
      }
      runningRef.current = state.running;
    },
    [],
  );
  /* 「＋ 新对话」按不按得下去（`newThreadBlocked`）挪到了下面 `newThread` 那一处：⑤-3d 之后它要看
     `view`（在目录上按得下去、在空对话里按不下去），而 `view` 在这一行下面才声明。 */
  /**
   * 协作这一格此刻是哪一种视图（B8-3，`design.md` §13.2，D60）：正在说的那一条、目录、只读的某一条。
   *
   * ~~`historyOpen`：「▸ 历史」摊开 / 收起，历史画在活的那一格上面~~——作者 2026-09-15 第 5 条：「删除历史部分的折叠=返回
   * 逻辑，严肃按照原型D的模式改造。以后侧边栏就是原型D那样，点击之后进去是协作具体历史，返回是历史条目记录。」
   *
   * 2026-09-11 那条照旧成立：**正在说的那一条常驻**，看目录或只读那一条时只藏（`CollabPane`），runtime、正在跑的那一轮、
   * 还没落库的轮次都不断；输入框也不跟着视图出没（「底栏总是出现」）。
   */
  /*
    **开页回到上次开着的那一条**（EXP-BATCH13 单 32，作者 11-10「刷新后，停在原来开着的那一条」）：刷新、重开书、重启程序以后，上次开着的是一条对话
    就回那一条里，是目录就回目录，是一条还没说过话的新对话就回新对话界面（框里没发的字在 `chatDrafts.ts`「新对话」那一格，照旧在）。记在后端协作库里
    （`api/openThread.ts`），下面 `restoredOpen` 那一段读回来再落。

    ~~**开页停在目录**（⑤-3c）。作者 2026-09-16：「停在历史列表上，你自己点。」2026-09-17：「打开后默认显示协作消息列表。」~~——作者 11-10 推翻了：
    那时对话还属于章、换章就换对话；对话不再钉在章上以后，刷新停在目录、在下面输入框一发就是另开一条（规则一），作者以为原来那条丢了、问「为什么要
    开一个新的对话」（exp 复现：刷新 → 停在目录 → 发第 3 句另开一条，屏幕上一个字都没说）。

    **初值仍是目录**：上次开着哪条要问一趟后端，读回来之前不知道；读回来再落。~~那一批判据「渲染完先点进正在说的那一条」（各测试文件自己的渲染帮手）~~
    照旧成立：测试里不回 `/agent/open-thread`（或回认不出的）就是「还没记过」，停在目录，**产品这一侧不为测试开任何口子**。
  */
  const [view, setView] = useState<PaneView>({ kind: "index" });
  /**
   * 作者在「上下文」里点名这一轮直接带上的技能（作者 10-10，`agent/forcedSkills.ts`）。挂在这一格（常驻、不跟着换对话重挂）：选好了
   * 换一条对话再发，带的还是它们。后端收下那一轮之后，那一轮带的几项从这里拿掉（`onForcedSkillsAccepted`）。
   */
  const [forcedSkills, setForcedSkills] = useState<readonly ForcedSkill[]>([]);
  /**
   * 「上下文」那张清单摊没摊开（作者 11-14 · B：默认收起成输入框上面一排标签，点「共 N 项 ›」摊开）。记在这一格（常驻）：换章、换一条对话
   * 不收回去，同原来卡自己记着的那一位。`contextReveal`：点的是哪一枚标签，摊开以后滚到那一段（`NextRoundCard`）。
   */
  const [contextOpen, setContextOpen] = useState(false);
  const [contextReveal, setContextReveal] = useState<ContextReveal | null>(null);
  const clearContextReveal = useCallback(() => setContextReveal(null), []);
  const focusChip = useContextFocusChip();
  /** 正在说的那一条要换的落点（`CollabPane`）：新的那一轮顶端 +10、最底下，或者顶上（「＋ 新对话」）。 */
  const [landing, setLanding] = useState<LiveLanding | null>(null);
  const land = useCallback((kind: LiveLanding["kind"], threadId?: string) => {
    setLanding((was) => ({ kind, threadId, token: (was?.token ?? 0) + 1 }));
  }, []);
  /*
    **此刻开着哪条**（单 32）：目录 → `list`；正在说的那一条建起来了（钉着）→ `thread`；还没建（新对话界面）→ `new`。只从这两格推，不另记一份。
  */
  const openNow: OpenThread =
    view.kind === "index"
      ? { kind: "list", threadId: null }
      : pinnedThreadId !== null
        ? { kind: "thread", threadId: pinnedThreadId }
        : { kind: "new", threadId: null };
  const openNowRef = useRef(openNow);
  openNowRef.current = openNow;
  /**
   * 上次开着哪条读回来、落完了没有（单 32）。**没落完不写**：开页那一帧手上是初值「目录」，先写回去就把记着的那一条盖掉了。
   *
   * 开页读一次（`fetchOpenThread`；读不到、认不出、记着的那一条已经没了，后端或这一侧都回「目录」，不报错）。**读回来之前作者自己动过**（点了目录里一行、
   * 「＋ 新对话」、别处拟好一句送进来把这一格换到了正在说的那一条）：照作者的，读回来那一份不落——那一下比几百毫秒前记下的更新。
   */
  const [restoredOpen, setRestoredOpen] = useState(false);
  const collabTabsRef = useRef(collabTabs);
  collabTabsRef.current = collabTabs;
  const tabsApiRef = useRef(tabsApi);
  tabsApiRef.current = tabsApi;
  /**
   * 照标签记录开的书：记着的那几条对话还在不在，问过了没有（下面那个 effect 读一次目录）。没问完之前「标签 → 这一格」不钉记着的那一条——钉上一条已经删掉的，
   * 读回来是 404、画成一条还没说过话的新对话。没有记录（照后端那一份开的）不用问：后端那一份自己会把没了的那一条说成「目录」。
   */
  /*
    只在开书那一下挂上的那几份问（`RECORD_CHECKED` 记着这一层问过了）：每个协作标签一份之后，点到一个没挂着的协作标签就挂一份，每挂一次就问一次、问完才钉，切一下标签就慢一拍
    ——之后挂上的照记录直接钉（那几分钟里在别处删掉的少见；删掉的那一条读回来是空的新对话，同第二期之前）。
  */
  const [recordCheck] = useState(() => tabsApi?.fromRecord === true && collabAll !== null && !RECORD_CHECKED.has(collabAll));
  const [recordChecked, setRecordChecked] = useState(() => !recordCheck);
  /**
   * 读回来的那一份交给了协作标签（`enterThread` / `toDraft`），等它落到这一格上（「标签 → 这一格」那个 effect 下一拍才钉上、换视图）：中间那一拍「此刻开着哪条」还是
   * 初值「目录」，不许写回去（把记着的那一条盖成「目录」，再写一遍那一条——CONTROL 那份 continuation-flow「开页那一下没有把记着的那一条写回成别的」守着）。
   * 对上了就清掉、记成写过。
   */
  const awaitingTab = useRef<OpenThread | null>(null);
  const ownTabRef = useRef(ownTab);
  ownTabRef.current = ownTab;
  /** 上一次写出去的是哪一处：同一处不重写（读回来那一份落下去以后算写过了）。 */
  const writtenOpen = useRef<OpenThread | null>(null);
  useEffect(() => {
    /*
      这本书在这台电脑上有标签记录（第二期）：开着哪条记在协作标签上（`thread:<id>` / `home:` / `draft:`），读回来那一刻就摆好了（下面「标签 → 这一格」），
      不再问后端——问回来的那一份会把标签上记着的盖掉。没有记录（第一次开、标签页上线前的书）照旧问，读回来改那个协作标签。
    */
    if (tabsApi?.fromRecord === true) {
      setRestoredOpen(true);
      if (!recordCheck) return;
      /*
        标签记录里记着的对话可能已经没了（另一个浏览器标签页、别的设备上删的）：读一次目录，没了的那几个协作标签回主页（`collab.gone`，同删掉正开着的那一条）——
        ~~照记录直接钉上~~：e2e thread-stay「记着的那一条被删了 → 刷新落在目录」（第二期全量 @980cf00）刷新以后停在一条空的新对话上。读不了（老后端、连不上）
        就照记录摆、不动标签。
      */
      let alive = true;
      void loadThreadList().then((result) => {
        // 每条对话现在的标题（作者 11-18）：记进这一页那一份，标签上的名字跟着对上（`TabsProvider`）；读到的不算换，不动。
        if (result.kind === "ok") noteThreadTitles(result.threads);
        if (!alive) return;
        // 只看这一份自己那个标签（每个协作标签一份，各问各的）。
        const own = ownTabRef.current;
        const at = own === null ? null : collabTarget(own);
        if (result.kind === "ok" && at !== null && at.kind === "thread" && !result.threads.some((one) => one.threadId === at.threadId)) {
          collabTabsRef.current?.gone(at.threadId);
        }
        if (collabAll !== null) RECORD_CHECKED.add(collabAll);
        setRecordChecked(true);
      });
      return () => {
        alive = false;
      };
    }
    /*
      问后端「上次开着哪条」**开书那一下问一次**、只交给 live 那一份（每个协作标签一份时几份同时挂上，不能各自把那一条摆到自己标签上）。~~每一份挂上时都问~~：之后新开的协作主页
      一挂上也去问，就照记着的那一条把别的标签里那条对话挪过来、切过去（e2e dual-run @c07c1ba：左组开一个主页，右组那条对话跑到了左组）——那一下只该在开书时摆。按这一层标签页认
      （`OPEN_ASKED`，同 `RECORD_CHECKED`）；没挂标签页那一层（单挂协作格）照旧每次挂上问。
    */
    // ~~只交给 live 那一份~~：主页不跟 live 以后（作者 11-16「回到主页就收掉」）开书时右组那个主页不是 live 的，交给看得见的那个协作标签那一份（`front`）。
    if (!instance.front || (collabAll !== null && OPEN_ASKED.has(collabAll))) {
      setRestoredOpen(true);
      return;
    }
    const abort = new AbortController();
    const initial = openNowRef.current;
    void fetchOpenThread(abort.signal).then((saved) => {
      if (abort.signal.aborted) return;
      // 读回来了才记「问过了」（~~发之前就记~~：StrictMode 下 effect 先跑一遍就清掉，那一趟被掐了，再跑那一遍见「问过了」就不问，开书那一下什么都不摆）。
      if (collabAll !== null) OPEN_ASKED.add(collabAll);
      if (sameOpenThread(openNowRef.current, initial)) {
        const tabs = collabTabsRef.current;
        if (saved.kind === "thread" && saved.threadId !== null) {
          if (tabs !== null && ownTabRef.current !== null) {
            awaitingTab.current = saved;
            tabs.enterThread(saved.threadId);
          } else {
            session.pinThread({ threadId: saved.threadId });
            setView({ kind: "live" });
            // 回到那一条就停在最底下，等**这一条**读回来再落（同目录里点一行，`land("bottom", entered)`）。
            land("bottom", saved.threadId);
          }
        } else if (saved.kind === "new") {
          if (tabs !== null && ownTabRef.current !== null) {
            awaitingTab.current = saved;
            tabs.toDraft();
          } else setView({ kind: "live" });
        }
        writtenOpen.current = saved;
      }
      setRestoredOpen(true);
    });
    return () => abort.abort();
    // 开页读一次：`session.pinThread` / `land` 身份是稳的（`useCallback`），不该让它再读一遍。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /**
   * 每切一次就写一次（**几个标签页各开各的，后切换的那一个算**，CONTROL 定）：目录 ↔ 那一条、目录里点开另一条、「＋ 新对话」、新对话发出第一句钉上、
   * 删了正开着的那一条回目录，都走这里。写不上不说（`putOpenThread` 头上写了为什么）。
   */
  useEffect(() => {
    // 只 live 那一份写（每个协作标签一份时，几份各写各的就是谁后画谁算；记的是看得见 / 聚焦的那一条，单子 order-dual-run）。
    // ~~只 live 那一份写~~：看得见的那个协作标签那一份写（`front`，主页也算——回到主页要记成「目录」，主页不跟 live 以后 live 那一份管不到它）。
    if (!restoredOpen || !instance.front) return;
    const waiting = awaitingTab.current;
    if (waiting !== null) {
      if (!sameOpenThread(waiting, openNow)) return;
      awaitingTab.current = null;
      writtenOpen.current = openNow;
      return;
    }
    const held = writtenOpen.current;
    if (held !== null && sameOpenThread(held, openNow)) return;
    writtenOpen.current = openNow;
    void putOpenThread(openNow);
    // `openNow` 每次渲染是一份新对象：比的是它那两格。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoredOpen, instance.front, openNow.kind, openNow.threadId]);
  /**
   * 目录上一次滚到哪儿（D60：再进目录回到这里）。本页内记住，同排法与筛选。标签页里记在这个协作标签的页记忆里（`collab:directory`）：每个协作标签一份协作格，
   * 看不见了那一份就卸了，~~记在这一格的 state 里~~ 点回来就从顶上开始；这一份开出来的新标签（「＋ 新对话」、主页就地变成对话时补的新主页）接这个标签那一份
   （`TabsProvider` 的 `collabFor` → `inheritMemory`），同从前一个协作格里「＋ 新对话」再回目录回到原处。
   */
  const tabMemory = tabsApi !== null && instance.tabId !== null ? tabsApi.memoryOf(instance.tabId) : null;
  const [directoryMemory, setDirectoryMemoryState] = useState<DirectoryMemory | null>(
    () => (tabMemory?.values.get(DIRECTORY_KEY) as DirectoryMemory | undefined) ?? null,
  );
  const setDirectoryMemory = useCallback(
    (next: DirectoryMemory | null) => {
      if (next === null) tabMemory?.values.delete(DIRECTORY_KEY);
      else tabMemory?.values.set(DIRECTORY_KEY, next);
      setDirectoryMemoryState(next);
    },
    [tabMemory],
  );
  /**
   * 历史的三个筛选（B5，D24；~~排法~~ B9-3 之后只按时间排，没有排法可记）。放在这一层、不放进 `CollabHistory`：历史一收起那一格整个卸掉，
   * 而作者切到按时间、关掉历史，下次打开还得是按时间（prd「历史」：本页内记住）。
   */
  // ~~`historyGroupBy`：目录按章还是按时间排~~——B9-3 之后只按时间，这一格连同那个开关一起删。
  const [historyFilter, setHistoryFilter] = useState<ThreadFilter | null>(null);
  /**
   * 提议卡拟好一句话送过来时，历史让位。
   *
   * ~~这是 `SidebarReveal` 那个洞的同一形状：那一句是发给活脉络的，而摊开历史时活
   * 脉络已经卸掉了——`pendingAsk` 会落在一个不存在的组件上，静悄悄地没了。~~ 活脉络
   * 2026-09-11 起常驻（见上一段），这一条理由不成立了：历史开着的时候话照样有人收，
   * 照样发得出去。
   *
   * **留着，理由换成另一条**：回答画在活脉络的轮次列表里，而那一片在历史开着时是藏着
   * 的。「使用新版重做」是作者为了**看一版新的**才点的，话发出去了、回答却落
   * 在一片看不见的地方，那一下和「没反应」在屏幕上分不出来。
   *
   * ~~这不算和底栏「联动」：作者说的是底栏不跟着历史出没。这一条管的是一句从提议卡上
   * 拟好的话——它的来路不是底栏。**从底栏自己发出去的那一句不收起历史**，那一下由作
   * 者自己决定什么时候回来看（报告里已把这一点写给作者）。~~ 作者 2026-09-12 看过之后
   * 选的是「发了就自动收起历史」：从底栏发出去那一句**也收**（`onComposerSend`，见下面
   * `<CollabThread>` 那一处）。两条路今天是同一个结果，各走各的口子：这一条听的是
   * `pendingAsk`，那一条听的是输入框。
   *
   * **和 `useCollabReveal` 一样，它今天也没有一条路走得到。** 2026-09-09 撤掉右栏
   * 「变更清单」那一格之前，那一格里整本清单每一条都带一颗「使用新版重做」，
   * 摊开着历史去点的就是那一颗。今天那颗按钮只剩提议卡上一处，而卡是 `CollabThread`
   * 画出来的（`renderProposedItem`，历史那一格根本不传它）——摊开历史，按钮跟着活脉络
   * ~~一起卸掉~~ 的对话那一片一起藏起来，点不到。哪天重出多一个入口（顶栏、横幅、整本
   * 清单回来），它立刻是承重的，而它坏起来是静悄悄的。
   */
  const pendingAskRef = useRef(pendingAsk);
  pendingAskRef.current = pendingAsk;
  useEffect(() => {
    // B8-3（D69）：~~收起历史~~ 回到正在说的那一条，停在新的那一轮。
    if (pendingAsk === null) return;
    // 标签页里：话是对着哪一条拟的，协作标签就切到那一条（开着就切过去，没开就在挂着协作的那一组新开；协作这会儿看不见就不动标签）。
    const tabs = collabTabsRef.current;
    const at = ownTabRef.current === null ? null : collabTarget(ownTabRef.current);
    if (tabs !== null && at !== null) {
      /*
        话对着的就是这一份手上那一条（新对话那个标签 / 主页手上那一枚还没建的）：这个标签就地变成那一条（`draftBecame` / `homeBecame`），~~`focusThread` 另开一个标签~~
        ——另开的是另一份协作格（每个协作标签一份，单子 order-dual-run），话却在这一份上发出去（这一份的 `CollabThread` 认得那一枚），这一份一看不见就卸了、那一轮跟着停。
      */
      const own = threadIdRef.current;
      if (pendingAsk.threadId === own && at.kind !== "thread") {
        session.pinThreadIfUnpinned({ threadId: own });
        if (at.kind === "draft") tabs.draftBecame(own);
        else tabs.homeBecame(own);
      } else if (!(at.kind === "thread" && at.threadId === pendingAsk.threadId)) tabs.focusThread(pendingAsk.threadId);
    }
    setView({ kind: "live" });
    land("land");
    // `session` 只用它的 `pinThreadIfUnpinned`（这一份自己的，身份稳）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAsk, land]);
  const nowTimeId = useMemo(
    () => liveNowTimeId(session.planWork.timeNodes, session.nowTimeId),
    [session.planWork.timeNodes, session.nowTimeId],
  );
  // ~~`focusLabel`：「本条脉络钉在：X」那一句的 X~~ —— 那个横幅作者 2026-09-14 删掉了，这里
  // 跟着不再算它（见 `CollabThread` 里原来挂 `FocusBanner` 的那一处）。
  // 工具摘要里的 `{章节名}`。查的是**已加载的作品树**，所以显示的是「现在」的
  // 章节名——作者改过章名之后回看历史轮次看到的是新名字（`design.md` §4.3 记着
  // 这么做的代价，别当成 bug 去「修」）。
  //
  // `useCallback` 包一层图的是身份稳定，**不是**因为不包会让 `CollabThread` 重挂：
  // 那边的 runtime 和 `key` 都只看 `threadId`，这个回调不在任何依赖数组里，换个
  // 身份既不换 runtime 也不重跑 effect。哪天下游加了 `memo`、或者有人把它写进某个
  // 依赖数组，稳定身份才是那时候不出事的前提。
  /**
   * **三块屏幕共这一个**：工具摘要那一行小字、协作历史每一行的标题
   * （`agent/CollabHistory.tsx` 的 `identify`）、变更清单。所以号和空名兜底接在这
   * 里，三块一起好；接在下游就要写三遍。
   *
   * ~~从前返回的是裸 `title`~~：号还搭着标题便车的时候看不出来，剥掉之后协作历史上
   * 那一行标题会**整行空白**，而它左右两种失败态（「认不出钉在哪」「已删除的章」）
   * 都是有字的——空白混在里面，作者看见的是「这一行坏了」而不是「这一章还没起名」。
   *
   * **`null` 的含义一个字都不能动**：只有「这一章不在书里了」才回 `null`，下游据
   * 此印「已删除的章」。空名走不到这一支——把没起名的章说成已删除，比留一片空白还糟。
   */
  const chapters = session.planWork.chapters;
  /*
    **按名字认，不按书认**（EXP-BATCH3 单 14 · U3）：协作那一格的每一轮照 props memo，这几个查表就是它的 props。~~依赖 `chapters` / `session.planWork`~~——作者在正文里每打
    一个字，这两样都是新的一份，查表跟着换身份，长对话的几百轮全画一遍（153 轮那一条开着，正文里每个字约 360 ms）。查的时候照旧读**现在**的书（`namesWork`，上面
    那段「显示的是现在的名字」不变）；身份只跟着查得出来的那几样名字换：章（连号）、节拍、卷、线、分类。
  */
  const namesWork = useRef(session.planWork);
  namesWork.current = session.planWork;
  const chapterNamesKey = JSON.stringify([
    chapters.map((item) => [item.id, modelChapterLabel(session.planWork, item.id), item.beats.map((beat) => [beat.id, beat.title])]),
    session.planWork.volumes.map((item) => [item.id, item.title]),
    session.planWork.lines.map((item) => [item.id, item.title]),
    session.planWork.cardCategories.map((item) => [item.id, item.name]),
  ]);
  const lookupChapterName = useCallback(
    (chapterId: string) => {
      const work = namesWork.current;
      return work.chapters.some((item) => item.id === chapterId)
        ? modelChapterLabel(work, chapterId)
        : (work.volumes.find((item) => item.id === chapterId)?.title ??
          // 故事线（单子 fe-pending-names）：「过程」里线那几句（改名 / 挪 / 删 / 改设置）借这一张查（`toolSummary` 的 `chapterName`），
          // ~~只查章和卷~~——书里有的线也查不到，一律说成「书里没有的一条故事线」。
          work.lines.find((item) => item.id === chapterId)?.title ??
          // 设定卡的分类（D）：「过程」里分类那一句借这一条查分类名（同卷名借它，`toolSummary.ts` 的 `propose_card_category`）。分类 id 和章、卷、
          // 线的 id 是不同的 ULID，撞不上；`null` 照旧只在几样都查不到时才回。
          work.cardCategories.find((item) => item.id === chapterId)?.name ??
          null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 按名字认（`chapterNamesKey`），查的时候读 `namesWork`
    [chapterNamesKey],
  );
  // 工具摘要里的 `{节拍标题}`。上面那三段话——查已加载的树、显示的是「现在」的
  // 名字、`useCallback` 图的是身份稳定——一字不差地也管这一个。
  //
  // 节拍挂在章上，所以要摊平了找：`read_context_list` 的焦点在合同里是一对
  // `chapter_id` / `beat_id`，摘要那一侧只拿得到光秃秃一个 `beat_id`，不知道它是
  // 哪一章的。全书节拍 id 本来就唯一（`ids.ts`），摊平找不会撞。
  const lookupBeatTitle = useCallback(
    (beatId: string) =>
      namesWork.current.chapters.flatMap((item) => item.beats).find((beat) => beat.id === beatId)?.title ?? null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 同上：节拍名在 `chapterNamesKey` 里
    [chapterNamesKey],
  );
  // 工具摘要里的 `{时刻标题}`。上面那三段话——查已加载的树、显示的是「现在」的
  // 名字、`useCallback` 图的是身份稳定——一字不差地也管这一个。
  //
  // 「初始」那个时刻不在 `timeNodes` 里（它是后端 `origin_point` 出的一个虚拟
  // 时刻），所以这里查不到它；`toolSummary` 在调这个函数**之前**就把 `"origin"`
  // 认掉了，轮不到这儿。
  const timeNodes = session.planWork.timeNodes;
  const lookupTimePointTitle = useCallback(
    (timePointId: string) => timeNodes.find((item) => item.id === timePointId)?.title ?? null,
    [timeNodes],
  );
  // 提议改描述那一行里的「哪张卡 / 哪个节点」。上面那几段话——查已加载的树、显示的
  // 是「现在」的名字、`useCallback` 图的是身份稳定——一字不差地也管这一个。
  //
  // **按 id 反查，由查到的东西自报是什么**：AI 在 `target.kind` 里报的那个词会错，
  // 后端波 B 之后也不再信它（改成由 id 反查）。前缀「设定卡 / 计划节点」跟着这里
  // 返回的 `kind` 走，不跟着 AI 报的走。
  //
  // 概念 → 关系 → 节点 → 资料，第一个命中就返回。撞名不报错、也不「不敢替你选」：
  // 那是后端提议路径上的事（那边撞名会拒绝这一笔），这里只是印一行字，为了印一行字
  // 把整句话吞掉是赔本的。两处规矩不一样是故意的。
  //
  // 参考资料是第四支（124-FE 补的）。它不是给「提议改描述」用的——后端那条路根本不认
  // 参考资料，摘要那一侧按「反查落空」处理。它是给**读**那一族用的：`read_material`
  // 这一支从此真的查得到，而另外三支拿到一份参考资料的 id 会认出这是别族、退回原样
  // 显示（族过滤在 `toolSummary.ts` 的 `SETTING_CARD_KINDS` 那一段）。少了这一支，
  // 那四条族过滤全都只剩「查不到」一种走法，等于四段没人守的死码。
  // 真的那一份书（看历史修改时各页换成撤掉之后那一份，卡和判定照旧对着真的，fix1）。
  const planWork = session.bookWork;
  /*
    同上「按名字认」（EXP-BATCH3 单 14 · U3）：~~依赖整本书（`planWork`）~~——正文里每打一个字它都是新的一份。查的时候读现在的书（`cardWork`），身份跟着查得到的
    那几张表换（卡、关系、节点、资料、笔记、笔记夹、写作规则；正文打字不动它们）。
  */
  const cardWork = useRef(planWork);
  cardWork.current = planWork;
  const lookupCardLabel = useCallback<LookupCardLabel>(
    (id) => {
      const planWork = cardWork.current;
      const concept = planWork.concepts.find((item) => item.id === id);
      if (concept !== undefined) return { kind: "concept", label: concept.title };
      const relation = planWork.relations.find((item) => item.id === id);
      // 「沈砚 →怀疑→ 程录事」那个形状，用现成的 `relationLabel`——关系卡没有标题，
      // 在别处（卡片列表、变更清单）作者看见的就是这一串，这里再造一套写法只会让
      // 同一张卡在两个地方叫两个名字。
      if (relation !== undefined)
        return { kind: "relation", label: relationLabel(planWork, relation) };
      const node = planWork.nodes.find((item) => item.id === id);
      if (node !== undefined) return { kind: "plan.node", label: node.title };
      const material = planWork.materials.find((item) => item.id === id);
      if (material !== undefined) return { kind: "material", label: material.title };
      // 笔记是第五支（2026-10-05，`read_note`）：笔记没有单独的标题，名字就是正文第一行（`noteTitle`，后端 `note_title` 同一条规矩）。
      const note = planWork.notes.find((item) => item.id === id);
      if (note !== undefined) return { kind: "note", label: noteTitle(note.body) };
      // 笔记文件夹是第六支（G 单，`propose_note` 那几句要写文件夹的名字）。
      const folder = planWork.noteFolders.find((item) => item.id === id);
      if (folder !== undefined) return { kind: "noteFolder", label: noteFolderTitle(folder) };
      // 写作守则是第七支（F 单，`propose_writing_rule` 改字 / 停用启用 / 删那几句）：守则没有标题，名字是正文头几个字，同卡上那一条。
      const rule = planWork.writingRules.find((item) => item.id === id);
      if (rule !== undefined) return { kind: "writingRule", label: ruleHead(rule.text) };
      return null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 按那几张表认，查的时候读 `cardWork`
    [planWork.concepts, planWork.relations, planWork.nodes, planWork.materials, planWork.notes, planWork.noteFolders, planWork.writingRules],
  );
  // 「提议删计划节点 · {标题}（带 N 个子节点）」里那个 N。上面那几段话——查已加载的
  // 树、看见的是**现在**的树形、`useCallback` 图的是身份稳定——一字不差地也管这个。
  //
  // **那个 `- 1` 不能省。** `subtreeOf` 是含自己的（`model.ts`），少减一次，一个叶子
  // 会印成「带 1 个子节点」，而这半句存在的理由就是警告连带删除——它报的数一旦不对，
  // 作者按「采纳」之前读到的最后一行字就是错的。口径对齐后端 `change_set.py` 里
  // `plan.node.remove` 的 `descendants`：BFS 铺开全部层级，不只直接子女；`subtreeOf`
  // 自己就是铺开全部层级的那一份。
  //
  // 节点不在树上给 `null`，不给 `0`：那两件事在摘要那一层的结果一样（都不印括号），
  // 但把它们在这里合并掉，「树还没加载」和「真的是叶子」从此就分不开了。
  const lookupPlanNodeDescendantCount = useCallback<LookupPlanNodeDescendantCount>(
    (id) => {
      const planWork = cardWork.current;
      const node = planWork.nodes.find((item) => item.id === id);
      if (node === undefined) return null;
      return subtreeOf(planWork, node).length - 1;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 子树只看节点那一张表（`subtreeOf`），查的时候读 `cardWork`
    [planWork.nodes],
  );
  /**
   * 「上下文」卡折叠态下半段的基准：这一条脉络上一轮发出去的那一份，而且那一轮和现在**同为本章**
   * （作者第 4 条：「上次已经完成、且都为本章的聊天」）。章对不上、或者根本没有记录，就是 `null`
   * ——判不出基准，下半段留空，不把整张清单当成「全是新增」。
   */
  const sent = threadId === null ? undefined : session.sentContext[threadId];
  // 整本书那一头两边都是 `null`：空书里说的上一轮，就是这一轮的基准（同为整本书）。建了第一章之后就对不上了。
  const contextBasis =
    sent !== undefined && sent.chapterId === focusChapterId(focus) ? sent.entries : null;
  /**
   * 这一句另起一条对话（接续规则判成 `new`，而手上这条已经说过话了）。
   *
   * **走 `pendingAsk`，不是自己发**：换一条就是换 `CollabThread` 的 `key`，那一格连同输入框里的
   * 字一起重挂，发送口（`runtime.thread.append`）也跟着换。`pendingAsk` 正是为「话对着那一刻钉着
   * 的那一条拟的，换过去之后收话那一头得还认得它」修好的一条路，且已经有 StrictMode 双跑、跨挂载
   * 重发两道守卫。
   *
   * 顺序要紧：先 `pinThread` 再 `askAgainAt`。两个都是同一拍里的 setState，新的 `PinnedThread`
   * 挂起来时手上的 `pendingAsk.threadId` 已经等于它自己的 `threadId`，它那个 effect 当拍就认得下来。
   *
   * ~~没有焦点章就 mint 不出 id：**交回 `false`**~~——焦点永远在了（没有章就是整本书），这一支随它删。
   */
  const startNewThreadWith = (text: string, mentions: readonly RoundMention[] = []): boolean => {
    const id = newThreadId(focus);
    // 输入框里那句话的 @ 链接一起交过去（作者 11-21，单子 order-mention-link）：没有就整格不带。
    const named = mentions.length === 0 ? {} : { mentions };
    /*
      标签页里在一条对话里另起：开在新标签里，**那个标签那一份协作格**接这一句（钉、发、落点都在那一份上，`pendingAsk` 只交给 live 的那一份）；这一份手上那一条不动
      （每个协作标签一份，单子 order-dual-run）。~~这一份先钉上新那一条再开标签~~：钉了就是换了这一份的 `CollabThread`，而这一份马上就看不见、卸掉了。
    */
    if (collabTabs !== null && ownTarget?.kind === "thread") {
      session.askAgainAt({ threadId: id, text, derivedFromItemId: null, direction: null, quote: null, ...named });
      collabTabs.openThread(id);
      return true;
    }
    session.pinThread({ threadId: id });
    session.askAgainAt({ threadId: id, text, derivedFromItemId: null, direction: null, quote: null, ...named });
    /*
      手上是还没建的新对话那个标签：就是它自己变成这一条。主页上（目录里发的一句）：这个主页标签就地变成那一条、左边原位补一个新主页（`homeBecame`，同输入框那一路），
      ~~开在新标签里~~——那一句是这一份发出去的，新标签是另一份。
    */
    if (collabTabs !== null && ownTarget !== null) {
      if (ownTarget.kind === "draft") collabTabs.draftBecame(id);
      else collabTabs.homeBecame(id);
    }
    setView({ kind: "live" });
    land("top");
    return true;
  };

  /*
    ~~「接着哪条对话」那个框（⑤；只在设置里那个开关**关着**时才走到）：`asking` / `askContinuation` / `answerContinuation`~~——单 32（作者 11-10）
    删掉了「跨章 + 超时」整条，判定只剩「接着 / 另起」，不再有要问作者的那一种（`agent/continuation.ts`）。
  */

  /**
   * 「＋ 新对话」按不下去的三种时候：
   *
   * - **id 还没铸出来**（`threadId === null`，挂载那一帧）：没有对话可言。
   * - **正在回答**：换一条就是换 `CollabThread` 的 `key`，runtime 连同正在跑的那一轮一
   *   起卸掉——作者点一下「新对话」，刚问的那句就断在半截。等这一轮说完再开。
   * - **眼前就是一条一轮都还没说过的对话**（`view.kind === "live" && roundCount === 0`）：点了也
   *   只是把一条空的换成另一条空的，屏幕上什么都不变——与其让作者以为没点上，不如按不下去。
   *   作者 2026-09-17 说的就是这一句：「在这个界面里再点『＋ 新对话』什么都不发生。」
   *
   * ~~第三条是「这一条一轮都还没说过」，不看在哪个视图~~ —— ⑤-3d 改了：开页停在**目录**，而那时
   * 手上正是一条还没建、一轮没说的新对话。照旧条判，目录抬头上那颗从此永远按不下去，作者就再也
   * 没有路进到那个新对话界面（「上下文」卡只长在那里）。**在目录上它按得下去**，按下去 = 进那个
   * 还没建的新对话界面，正是作者要的第 3 条。
   */
  /*
    框里的字记在哪一格（`chatDrafts.ts`，EXP-BATCH3 单 14 · U4）：手上是那条还没建的新对话（没钉：`threadPin ?? draftThread` 落在草稿那一枚上）——「新对话」那一格，
    ~~记在草稿那一枚 id 下~~：钉子不过刷新、草稿 id 刷新后重铸，记在旧 id 下的字再也对不上；钉着的（建起来的）按它自己的 id 记，切走再切回来、刷新后从历史点开都还在。
    新对话发出第一句就钉上（`pinThreadIfUnpinned`），发的那一下框已经清了，换到它自己那一格时那一格是空的。
  */
  const draftSlot = pinnedThreadId ?? NEW_CHAT_SLOT;
  /*
    ~~正在回答时按不下去~~（标签页里）：「＋ 新对话」开在一个新标签里（`collabTabs.openNew`），这一份正在回答的那一条不动（不同对话同时回答，单子 order-dual-run）。
    没挂标签页那一层（单挂协作格的测试）「＋ 新对话」换的是这一格自己那一条，照旧挡。
  */
  const newThreadBlocked =
    threadId === null ||
    (collabTabs === null && conversation.running) ||
    (view.kind === "live" && conversation.roundCount === 0);

  /**
   * 目录里别的行点不点得进（EXP-BATCH3 单 13 · U2）：正在回答、全自动模式在跑都点不进，悬停说为什么（`CollabHistory` 的 `enterBlocked`）。理由同上面
   * 「正在回答」那一条——换一条就是换 `CollabThread` 的 `key`，那一轮被悄悄停掉、后端存成「已停止」；批准那一轮正文模型写到一半被停；全自动模式悄悄
   * 结束。~~点哪一行就钉哪一条~~。列表照样能翻、能看。
   */
  const autoRunning = useAutoRunning();
  /** 这一份手上那一条正在回答 / 全自动在跑：换这一份的那一条就把它停了。 */
  const busy = conversation.running || autoRunning;
  /*
    标签页里不挡（不同对话同时回答，作者 11-16，单子 order-dual-run）：这一份正在回答时点目录里别的一行，那一条开在一个新标签里（`onEnter`），这一份正在回答的那一条不动、
    照常答完。~~点不进，悬停说为什么~~。没挂标签页那一层照旧挡（那时只有这一格，换了就停了）。
  */
  const enterBlocked = collabTabs !== null ? null : autoRunning ? AUTO_RUNNING_TITLE : conversation.running ? roundRunningTitle("打开别的对话") : null;
  /*
    看不见了、关掉了标签也得挂着（`CollabDock`；作者 11-16 定（丙）关掉标签在后台答完）：正在回答 / 全自动在跑的这一份卸了，那一轮就停了。报上手上那一条、第一句、几轮——
    协作主页那一行照它写「正在回答」（还没进库的补一行），别处打开这一条就接回这一份。
  */
  useNoteCollabRunning(busy ? { threadId, firstMessage: conversation.firstQuestion, roundCount: conversation.roundCount } : null);

  /*
    **标签 → 这一格**（第二期，单子 5.1）：协作那一格挂上的那个标签指着什么，这一格就换成什么——主页 → 目录；一条对话 → 钉上那一条（停在最底下，同目录里点一行）；
    还没建的新对话 → 解钉、铸一枚新的（同原来「＋ 新对话」）。只在挂上的标签（或它指的东西）换了的那一下摆一次（`appliedTab`），之后这一格里自己换视图不被拽回来。
    **这一份正在回答 / 全自动在跑时不换**（换一条就是换 `CollabThread` 的 `key`，那一轮会被停掉）：等这一轮答完（`blocked` 翻回来）这里再跑一遍接上。~~这一页先是说明页
    （`waitingFor`）~~——每个协作标签一份之后，正在回答的那一份自己那个标签很少会换（目录里点别的一行开在新标签里，`onEnter`），换了也只是晚一会儿接上。
  */
  const blocked = busy;
  const appliedTab = useRef<string | null>(null);
  useEffect(() => {
    if (ownKey === null || ownTarget === null || appliedTab.current === ownKey) return;
    if (ownTarget.kind === "home") {
      appliedTab.current = ownKey;
      setView((was) => (was.kind === "index" ? was : { kind: "index" }));
      return;
    }
    if (ownTarget.kind === "thread") {
      // 照标签记录开的书，记着的那几条还没问过在不在（`recordChecked`）：先不钉，问完了这里再跑一遍（没了的那个标签已经回了主页）。
      if (!recordChecked) return;
      const id = ownTarget.threadId;
      if (id === pinnedThreadId) {
        appliedTab.current = ownKey;
        setView((was) => (was.kind === "live" ? was : { kind: "live" }));
        return;
      }
      if (blocked) return;
      appliedTab.current = ownKey;
      session.pinThread({ threadId: id });
      setView({ kind: "live" });
      // 这个标签是为接一句拟好的话开的（一条对话里另起一条 → 开在新标签里，`startNewThreadWith`）：落点照那一句那一轮（新的那一轮顶端 +10，同上面 `pendingAsk` 那个 effect），不落到底。
      if (pendingAskRef.current?.threadId === id) land("land");
      else land("bottom", id);
      return;
    }
    if (pinnedThreadId !== null) {
      if (blocked) return;
      session.pinThread(null);
      session.setDraftThread({ threadId: newThreadId(focusRef.current) });
    }
    appliedTab.current = ownKey;
    setView({ kind: "live" });
    land("top");
    // 只看挂上的是哪个标签、指着什么，和挡没挡着；钉子、落点那几样身份是稳的或者就是这一下要改的。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownKey, blocked, recordChecked]);
  /*
    ~~说明页（CONTROL 11-16，`agent/CollabTabNotes.tsx`）：挂上的标签要换一条，而这会儿另一条正在回答，这一页先说一句、输入框藏起来~~——作者 11-16 推翻（单子 order-dual-run：
    「同一时间只有一条对话在回答：不可以」）。每个协作标签一份，各说各的；同一份里正在回答时它自己那个标签换了一条（很少：别处删掉了它……），等这一轮答完再换（`blocked`）。
  */
  /**
   * 对话标签上写第一轮问的那句（单子第 1 节「协作写那个对话第一轮问的（截短）」）：这一条自己报上来的那一份才记。**这个标签指着的换了也再记一遍**（`ownKey`）：
   * 回主页那一下标签上的名字跟着清了，正在答时再从目录点回它自己那一条（就地回去，这一份没换、第一句也没变），~~只看第一句变没变~~ 标签上就一直写「对话」。
   */
  const reportedThread = conversation.threadId;
  const reportedFirst = conversation.firstQuestion;
  /*
    作者 11-18（单子 order-ai-thread-title fe 第 2 条）：有 AI 起的标题就写标题（这一页那一份，`threadTitles.ts`），没有照旧第一句——新对话发出第一句以后先写第一句，
    标题回来再换。标签栏上那一颗自己也读那一份（当场换、做动效，`TabsWorkbench` 的 `TabChip`）；记在标签上的这一句是给刷新以后、这一格还没读到时用的
    （另有 `TabsProvider` 那一头把标签上的名字跟上那一份，这一格不在时也换）。
  */
  const { title: reportedTitle } = useThreadTitle(reportedThread);
  useEffect(() => {
    if (collabTabs === null || reportedThread === null || reportedThread !== pinnedThreadId) return;
    const said = threadLabel(reportedTitle ?? reportedFirst ?? "");
    if (said !== "") collabTabs.label(reportedThread, said);
  }, [collabTabs, reportedThread, reportedFirst, reportedTitle, pinnedThreadId, ownKey]);

  /**
   * 「协作对话管理」开着没有、开到哪一条（EXP-BATCH15 单 35）：目录抬头那颗「管理」开到列表；别处按 thread id 开（`requestCollabManage`，单 31 时间线用）。
   */
  const [manage, setManage] = useState<{ threadId: string | null } | null>(null);
  useCollabManageRequests((target) => setManage({ threadId: target }));
  /**
   * 在那里改过之后协作栏这一侧要重读的两样：目录（挂上时才读一遍，`key` 带上这个数换一次就重挂、重读）、正在说的那一条（撤回删除了它的一轮、恢复了它整条，
   * 让它重挂、从库里重读——正在回答时不换，重挂会把那一轮停掉）。
   */
  const [manageEpoch, setManageEpoch] = useState(0);
  const [threadEpoch, setThreadEpoch] = useState(0);
  /*
    同一条对话开了两份、另一个标签正在答这一条（作者 11-20 定「能开两份，在答时另一边等着」，单子 order-1119-layout-text「D 第 4 条定了」；`CollabDock` 的
    `useAnsweredElsewhere`）：这一份发不了、写明原因（`CollabThread` 的 `answeredElsewhere`）。**那一边答完：这一份重挂、从库里重读**（`threadEpoch` 加一，
    同对话管理里改了这一条那一下）——~~只重读库里那几轮~~：这一份本次自己答过的几轮在 runtime 里，库里那一份也有，叠两遍；重挂连 runtime 一起换。框里没发的字
    住在 `chatDrafts.ts` 那一格里，重挂不丢。换了一条对话不算「答完」（认的是同一条）。
  */
  const answeredElsewhere = useAnsweredElsewhere(threadId);
  const elsewhereSeen = useRef<{ threadId: string | null; elsewhere: boolean }>({ threadId, elsewhere: answeredElsewhere });
  useEffect(() => {
    const was = elsewhereSeen.current;
    elsewhereSeen.current = { threadId, elsewhere: answeredElsewhere };
    if (was.threadId === threadId && was.elsewhere && !answeredElsewhere) setThreadEpoch((value) => value + 1);
  }, [threadId, answeredElsewhere]);

  /** 「＋ 新对话」：目录抬头上一颗、正在说的那一条抬头上一颗（D68），按了都回到这一条新的。 */
  const newThread = {
    blocked: newThreadBlocked,
    onNew: () => {
      // ~~`focus === null ||`~~：空书上焦点是整本书，「＋ 新对话」照样开得出来（2026-10-01）。
      if (newThreadBlocked) return;
      /*
        标签页里（第二期，单子 5.1「＋ 新对话也开在新标签里」）：开一个新对话标签、切过去，那个标签挂上时这一格换成还没建的新对话（「标签 → 这一格」那个
        effect 解钉、铸一枚新的）；这个标签不动。框里没发的字照旧跟过去（下面那一段）。
      */
      if (collabTabs !== null) {
        if (pinnedThreadId !== null) moveChatDraft(session.bookWork.packageName, draftSlot, NEW_CHAT_SLOT);
        collabTabs.openNew("draft");
        return;
      }
      /*
        **不建，只是进到一个还没建的新对话界面**（⑤-3d）。作者 2026-09-17 答「同意」：点了只进
        一个还没建的新对话界面，列表里不多一行，发出第一句才建。

        ~~`session.pinThread({ threadId: newThreadId(focus) })`~~：当场钉上就是当场建，目录里立刻
        多一行「当前无协作记录 · 0 轮」。所以这里**解钉**（`pinThread(null)`）再铸一枚新的草稿 id
        ——两句都是这一拍里的 setState，下一次 render 手上的 `threadId` 就是新那一枚。

        **手上这条本来就没建（`pinnedThreadId === null`）就一枚都不换**：它**就是**那条新对话，
        作者在目录上按这一颗只是要回到它。重铸一枚等于换 `CollabThread` 的 `key`——他在里面打了
        一半的那句话（~~住在 `PinnedThread` 的 `draft` 里~~：单 14 起住在 `chatDrafts.ts`「新对话」那一格，重挂也不丢了）会跟着重挂没掉，而屏幕上什么都没变，看着
        就像这一下把字吃了。这也正是作者那句「在这个界面里再点『＋ 新对话』什么都不发生」。
      */
      if (pinnedThreadId !== null) {
        const next = newThreadId(focus);
        /*
          框里没发的字**跟到新对话里**（EXP-BATCH3 单 14 · U4，CONTROL 定）：作者打了一半点「＋ 新对话」，意思就是「这句另开一条发」。~~跟着
          `CollabThread` 的 key 一起没了~~。旧的那一条那一格清掉（挪过去，不是抄一份），挪进「新对话」那一格（新的这一条还没建，字记在那一格，见 `draftSlot`）。
        */
        moveChatDraft(session.bookWork.packageName, draftSlot, NEW_CHAT_SLOT);
        session.pinThread(null);
        session.setDraftThread({ threadId: next });
      }
      setView({ kind: "live" });
      land("top");
    },
  };

  /**
   * 删掉了一轮 / 一整条之后（作者 10-07）：那几条提议从 live 队列、「待处理 N 条」里拿掉（`forgetProposals`），这一条的清单缓存作废、
   * 各处的清单重读一遍（`noteCollabActivity`）。`threadGone`：这一条整个没了，而它正开着——解钉、换一条新的空对话（同「＋ 新对话」，
   * 只是不进那个界面，停在哪由调用方定）。
   */
  const forgetDeleted = (deleted: string, itemIds: readonly string[], threadGone: boolean) => {
    session.forgetProposals(itemIds);
    wroteChangeList(deleted);
    // 整条没了：指着它的协作标签变回主页（第二期）。
    if (threadGone) collabTabs?.gone(deleted);
    if (threadGone && (deleted === pinnedThreadId || deleted === draftThreadId)) {
      session.pinThread(null);
      session.setDraftThread({ threadId: newThreadId(focus) });
    }
    session.noteCollabActivity();
  };

  /**
   * 目录里那一行「当前」认哪一条、以及它还没落库时那一行写什么（⑤-3d）。
   *
   * **只认建起来的那一条**：还没建的时候目录里一行都不多（作者 2026-09-17）。轮数与第一句**只收
   * 这一条自己报的那一份**——换过去那一下手上的还是上一条报的（同 `CollabPane` 的 `want.thread`），
   * 拿它去补行会把别人的第一句写上去。对不上就当「还没有第一句」，那一行晚一拍出来，不出空行。
   */
  const currentThread =
    pinnedThreadId === null
      ? null
      : {
          threadId: pinnedThreadId,
          roundCount: conversation.threadId === pinnedThreadId ? conversation.roundCount : 0,
          firstMessage:
            conversation.threadId === pinnedThreadId ? conversation.firstQuestion : null,
        };

  /*
    「回复」里哪几条是同一处连着改的（`proposalGrouping.sameSpot`）：拿这一轮提的那几条（段流上的快照）对着屏幕上的作品叠
    一遍。作品是 `workTextOf`，和卡上判定用的是同一份。
  */
  const sameSpotWork = useMemo<WorkText>(
    () => workTextOf(session.bookWork, session.drafts, session.globalLock),
    [session.bookWork, session.drafts],
  );
  /*
    递给 `CollabThread` 的画卡、合并、点方向那三样**身份稳定**（EXP-BATCH3 单 14 · U3）：那边每一轮（`CollabRound`）照 props memo，流进一段回答时只重画正在流的
    那一轮——~~写在 JSX 里、每画一次换一个新的~~，等于每一轮的 props 都换了、全画。画卡那一个只看卡 id 和这条对话（卡是 `ChangeListTab`，自己订阅清单）；
    合并那一份跟着光标停的那一条、屏幕上的作品换；点方向那一下照点下去那一刻最新的会话发（`askAgainAt` 记在 ref 里）。
  */
  const renderProposedItem = useCallback<RenderProposedItem>(
    (itemId, sameSpot) => <ChangeListTab onlyItemId={itemId} sameSpot={sameSpot} threadId={threadId} />,
    [threadId],
  );
  const liveCursorItemId = session.liveCursorItemId;
  const proposalGrouping = useMemo<ProposalGrouping>(
    () => ({
      categoryOf: categoryNameOf,
      renderSummary: (itemIds, headerOnly) => <ChangeListTab summaryOf={itemIds} summaryHeaderOnly={headerOnly} threadId={threadId} />,
      activeItemId: liveCursorItemId,
      sameSpot: {
        runsOf: (proposals) => sameSpotRuns([...proposals], sameSpotWork),
        renderSummary: (itemIds, headerOnly) => <ChangeListTab sameSpotOf={itemIds} summaryHeaderOnly={headerOnly} threadId={threadId} />,
      },
    }),
    [threadId, liveCursorItemId, sameSpotWork],
  );
  const askAgainAt = useRef(session.askAgainAt);
  askAgainAt.current = session.askAgainAt;
  const pickDirection = useMemo<PickDirection | undefined>(
    () =>
      threadId === null
        ? undefined
        : (direction, text, quote) =>
            askAgainAt.current({
              threadId,
              text,
              derivedFromItemId: null,
              direction,
              // 气泡顶上「方向：……」那一条引用块（作者 10-11），由那一块交出来（`directionsQuote`）。
              quote,
            }),
    [threadId],
  );
  /** 全书待处理里哪几条判成「失败」（历史红点不替它们亮）。跟着作品变才重算。 */
  const failedOf = useCallback(
    (items: readonly ChangeItemView[]) => failedProposals(items, sameSpotWork),
    [sameSpotWork],
  );
  /*
    这一轮发出去的那一份（EXP-BATCH4 单 16 · I2）：送出去的字、勾着的守则 id、守则以外每一条带没带，**同一次算**（`renderContextSend`）。三样都从这一个
    值往下交，作者勾掉一条之后三样一起变；~~`contextText={renderContextList(list)}` 之外另算两格~~——两处各算一遍，迟早一处跟上了、一处还是旧的。
  */
  const send = renderContextSend(list);

  return (
    <>
    {/*
      上次开着哪条读回来、落完了没有（单 32）：`pending` 是还在读，读回来是此刻开着的那一种。不画、不占位——给要跨过「刷新」那一下的人（e2e）认
      「开页那一下落定了」：读回来之前屏幕上是初值「目录」，紧接着可能换到那一条里，那一拍里点目录里的一行会点空。只是把已有的状态写在 DOM 上，不改行为。
    */}
    <span hidden data-open-thread={restoredOpen ? openNow.kind : "pending"} />
    {/*
      不是 live 的这一份（看不见的、关掉了标签在后台答的）：AI 替它采纳的那一阵（`aiAdopting`），这条对话每一条也登记批阅入口，卡没画出来（折着、那一轮切到了「过程」）
      的也有人登记（同 `LiveDeckHost`，那一份只登记 live 那一条）——be 11-16 盘点第 17 行：过渡期前端执行的采纳要跟着每一条对话自己的回包，没跟着的那一条里 AI 说
      「可以，采纳」会等满 30 秒、回「没采纳」。
    */}
    {!instance.live && session.aiAdopting && threadId !== null && <ChangeListTab threadId={threadId} deckOnly />}
    <CollabPane
      view={view}
      // 抬头那一行小字：钉在哪。书里还没有章时是「整本书」（`focusLabel`）。
      chapterLabel={focusLabel(focus, lookupChapterName)}
      title={conversation.firstQuestion}
      // 标签页里：这个标签变回主页（单子 5.1「对话页左上角「‹ 列表」：这个标签回到主页列表」），那一格跟着换成目录（「标签 → 这一格」）。
      onHistory={() => (collabTabs !== null && ownTab !== null ? collabTabs.backHome() : setView({ kind: "index" }))}
      newThread={newThread}
      // 抬头那颗「压缩」（单 33 第二步）：手上这一条说过话才压得了（还没建的新对话、一轮都没有的灰着）；回答中灰着。
      compress={{ threadId: conversation.roundCount > 0 ? conversation.threadId : null, answering: conversation.running }}
      liveRoundCount={conversation.roundCount}
      liveThreadId={conversation.threadId}
      landing={landing}
      /*
        ~~`nextRound`：抬头下面那一格，「提议列表」卡在上、「上下文」摊开卡在下~~——第二期（作者 11-15，单子 order-tabs 5.2「完全拿掉协作栏上半截的「提议列表」卡和
        「上下文」卡那两个容器」）：提议列表搬进输入框上面那一条弹出来那一栏（2c，`ProposalBar`），上下文摊开卡换成弹窗（2d，下面 `NextRoundCard`）。
      */
      history={
        view.kind === "live" ? null : (
        <CollabHistory
          /*
            **换一次页重挂一次**（LB）。目录那一片只在挂上时读一遍目录和全书提议（`CollabHistory` 头上「每次摊开历史都重读一遍」），
            从前三页各挂一份协作格，换页就是重挂、就是重读。LB 起协作格常驻不卸，不给这个 key 的话作者在别处多出来的对话（另一个
            标签页、后台造出来的那一轮）换多少次页都不出现——e2e `apply-change-set` 就是这么红的。目录这一片没有 runtime、
            滚到哪儿记在外面（`directoryMemory`），重挂没有别的代价。
          */
          key={`${session.surface}#${manageEpoch}`}
          // 红点不替「失败」的那几条亮（作者 2026-09-23）：判失败要作品，这一层有（同「回复」里算同一处那一份）。
          failedOf={failedOf}
          newThread={newThread}
          directoryMemory={directoryMemory}
          onDirectoryMemory={setDirectoryMemory}
          current={currentThread}
          chatDisabled={conversation.disabled}
          wholeBook={focus.kind === "work"}
          filter={historyFilter}
          onFilter={setHistoryFilter}
          lookupChapterName={lookupChapterName}
          enterBlocked={enterBlocked}
          onEnter={(entered) => {
            // 点不进的时候行是灰的；这里再挡一道，同「＋ 新对话」的 `onNew`（按钮没挡住的那一下照样不切）。
            if (enterBlocked !== null) return;
            /*
              标签页里：这个主页标签变成那一条；那一条在别的标签开着就挪过来、切过去，这个主页不动（单子 5.1）。钉上、落到底由「标签 → 这一格」做。
              这一份手上那一条正在回答：别的一条开在一个新标签里（不同对话同时回答，单子 order-dual-run），换这一份就把它停了；点的就是正在答的那一条（答着回了主页）：
              这个标签变回它，这一份手上本来就是它，不换。
            */
            if (collabTabs !== null && ownTab !== null) {
              if (busy && entered !== pinnedThreadId) collabTabs.openThread(entered);
              else collabTabs.enterThread(entered);
              return;
            }
            /*
              目录里点一行 = **进这条对话**（作者 2026-09-16：只读那一层「去掉吧」）。

              ~~先 `setChapterId` 切到那一章再钉~~：作者同日定了「不跳。对话已经不属于任何章，
              跳过去会把光标从你正在写的地方拉走。」所以这里**一个字都不碰光标**——
              `session.setChapterId` / `setParagraph` / `setBeatId` 三句连同它们的理由一起删了。

              ~~钉子上写的章因此是光标此刻所在的那一章~~——⑤-3b 起钉子不带章了，这里只交出
              thread id，一个字都不提章。
            */
            session.pinThread({ threadId: entered });
            setView({ kind: "live" });
            // 打开一条就停在最底下（原型 D），等**这一条**读回来再落——换过去那一下手上的轮数
            // 还是上一条报的，只看「有没有轮次」会当场落在上一条的高度上。
            land("bottom", entered);
          }}
          runningThreadId={conversation.running ? conversation.threadId : null}
          onThreadDeleted={(deleted, itemIds) => forgetDeleted(deleted, itemIds, deleted === pinnedThreadId)}
          onManage={() => setManage({ threadId: null })}
          onBackToLive={() => {
            // 标签页里：这个主页标签回到正在说的那一条（开着就切过去）；手上是还没建的新对话，这个标签变成新对话。
            if (collabTabs !== null && ownTab !== null) {
              if (pinnedThreadId !== null) collabTabs.enterThread(pinnedThreadId);
              else collabTabs.toDraft();
              session.noteCollabActivity();
              return;
            }
            setView({ kind: "live" });
            // 回来那一下重读一遍页边提议卡的清单（CONTROL 2026-09-16）：离开的这段时间里，别处可能已经处理掉了那一条（另一个
            // 标签页里放弃、正文上的预览里采纳）。~~原来靠「协作」折起再摊开那一下（`reveal`，B3）~~——B8-3 起没有那一下了，
            // 回来就是它。「接着这条说」「＋ 新对话」换了一条，自己会读，不用管。
            session.noteCollabActivity();
          }}
        />
        )
      }
      live={
      <CollabThread
        threadId={threadId}
        epoch={threadEpoch}
        answeredElsewhere={answeredElsewhere}
        // 框里没发出去的字记在这本书名下（`chatDrafts.ts`，同 `draftBackup.ts` 认 `packageName`，EXP-BATCH3 单 14 · U4）。
        draftBook={session.bookWork.packageName}
        draftSlot={draftSlot}
        // 三个模式（作者 10-26）：左下角那个下拉，整本书一个档，存在书里（会话那一格）；换档那一行要本次会话里换过的那几次。
        // 只读锁定此刻管不管用（`globalLock`，交接单「批准」照它灰）是会话算好的。~~底栏「全局锁定」开关~~（作者 10-21）。
        aiMode={session.aiMode}
        onAiMode={session.setAiMode}
        modeChanges={session.modeChanges}
        globalLock={session.globalLock}
        /* 看目录或只读那一条时，正在说的那一条藏着（`CollabPane`），导航条也不挂（D18）。 */
        transcriptHidden={view.kind !== "live"}
        onConversationState={handleConversationState}
        onRoundDeleted={(itemIds, threadGone) => {
          if (threadId !== null) forgetDeleted(threadId, itemIds, threadGone);
          // 删的是剩下的最后一轮：后端连整条对话一起删了，回到目录（作者 10-07：删的是当前正开着的对话，回到对话清单）。
          if (threadGone) setView({ kind: "index" });
        }}
        /* ⑤ 接续规则判成「另起一条」那一条出路（走 `pendingAsk`）。~~另一条是问作者一句（「接着哪条对话」那个框）~~：单 32 拿掉了。 */
        onStartNewThread={startNewThreadWith}
        // 作者点「重试」发出去了（SENDTOP）：同从输入框发一句，停在新的那一轮顶端（重试新起一轮，失败那一轮原样留着）。
        onRetrySent={() => land("land")}
        // 长对话提示条、太长失败那一句里的「＋ 新对话」（单 33 第二步）：同抬头那一颗。
        newThread={newThread}
        // AI 照作者的话采纳之前的提议（`decide_proposals`，作者 10-11）：后端正在等的那几条交给会话，照点「应用」那条路去做。
        onAiDecision={session.noteAiDecision}
        // 名单里的类 AI 在后端采纳成了：把新的书接进来（采纳搬到后端，4.2 第 3 步）。
        onAiAdopted={(_threadId, _callId, itemIds) => session.landAiAdoptions(itemIds)}
        // 作者点了停止以后接一次书（单子 order-fe-auto-stop）：全自动停下、聊天停下等这一轮收完、重新挂上时停下的那一轮。
        onLandAfterStop={session.landAfterStop}
        // 自动模式的替身这一步怎么拍板（作者 10-21）：同 AI 采纳那只没包的手、同一条队（`session.decideForAuto`）。
        onAutoDecisions={session.decideForAuto}
        // 替身问下一步之前先算要作者自己定的那几条，跟着问出去（H1 跟进单）：替身拍板之前就知道、那一步告诉作者。
        autoNeedsAuthor={autoNeedsAuthor}
        /*
         * 作者 2026-09-12 定了两句，都是「发了就是要看回答」：「发了就自动收起历史」、「发了
         * 就自动摊开『协作』」。只管输入框那一条路——摊开历史、折起「协作」这两个动作本身
         * 照旧不碰输入框，`pendingAsk` 那一条由上面那个 effect 和 `askAgainAt` 收。
         */
        onComposerSend={() => {
          /*
            **这一句真的发出去了 = 这条对话此刻建起来了**（⑤-3d，作者 2026-09-17：「它的创建应该
            推迟到出现用户发问之后」）。这是唯一把一条新对话建起来的地方，另一条路（接续规则判成
            「另起一条」）走 `startNewThreadWith`——那边钉上时话已经在飞了，是同一个时刻。

            **口子只有这一个，且它只在真发出去时才叫**（`CollabThread` 的 `sendHere`：写入没存上、
            承诺兑现 `false` 都不叫）。挂在这里而不是「按下发送」那一刻：按下去不等于发得出去，
            按一下就建一条，作者的写入一失败目录里就多一行空的。

            `pinThreadIfUnpinned` 不是 `pinThread`：在一条**已经建起来**的对话里发话走的也是这个
            口子，那时候不许把钉子重写一遍（换一条对话是别人的事）。
          */
          if (threadId !== null) session.pinThreadIfUnpinned({ threadId });
          /*
            标签页里，这一句把一条还没建的新对话建起来了（第二期，单子 5.1）：在新对话那个标签里发的 → 这个标签改指那一条；在主页上发的 → 那一条开在新标签里、
            切过去，主页不动（「在主页上发一句：开一个新对话，开在新标签里」）。
          */
          /*
            主页上发的：~~`openThread`（开一个新标签）~~——这一句是这一份协作格发出去、正在它手上答的；新标签是另一份，这一份一看不见就卸了、那一轮跟着停（不同对话同时回答，
            单子 order-dual-run）。这个标签就地变成那一条、左边原位补一个新主页（`homeBecame`），屏幕上还是「开在新标签里、主页不动」。
          */
          if (collabTabs !== null && ownTarget !== null && threadId !== null && pinnedThreadId === null) {
            if (ownTarget.kind === "draft") collabTabs.draftBecame(threadId);
            else if (ownTarget.kind === "home") collabTabs.homeBecame(threadId);
          }
          // B8-3（D69）：~~收起历史、摊开「协作」~~ 在目录里发了一句，回到正在说的那一条，停在新的那一轮。
          if (view.kind !== "live") setView({ kind: "live" });
          /*
            **在哪发都停在新的那一轮顶端**（SENDTOP，作者 11-23「应该在最下面一条的顶端，不跟随」；单子 order-send-follow 末尾「作者改主意」）：顶端放到可视区顶端下方
            10px，那一轮还没一屏高就停在最底下，回答长到够得着了停在那儿、不再跟着往下滚（`CollabPane` 的 `land`）。
            - ~~在正在说的那一条里发不要落点~~：作者往上翻看过再发，协作栏停在原地，刚发的那句和回答长在视线下面（作者 11-22「回车后页面总是跳到开始」，SENDJUMP 记的 A′）。
            - ~~到最底下、一直跟着回答长~~（SENDFOLLOW f1e5952，作者先选了又推翻，没合）。
          */
          land("land");
        }}
        /*
         * 输入框上方那条引用（作者 2026-09-12）。**印的字从清单里原样读回来**：清单那一格由
         * `useContextList` 拿 `quotedText` 填，下面 `contextText` 送出去的也是这同一份清单——
         * 屏幕上那一条和请求体里那一段是同一个值，不是两边各算一份。
         *
         * × 和「点它滚过去」都只往会话上递一句（`requestSelection`），正文那一层在
         * `WriteSurface` 里接；这一格不知道也不该知道正文在不在屏幕上。
         */
        quote={selectionQuote(list)}
        onQuoteDismiss={() => session.requestSelection("dismiss")}
        onQuoteReveal={() => session.requestSelection("reveal")}
        /* 输入框上面那一排上下文标签（作者 11-14 · B）：数从同一张清单（`list`）数，点了摊开上面那张卡（`contextOpen`）。 */
        contextChips={
          <ContextChips
            list={list}
            basis={contextBasis}
            forcedSkills={forcedSkills}
            focus={focusChip}
            chapterName={chapter === null ? "" : chapterHeading(session.bookWork, chapter.id).name || UNNAMED_CHAPTER}
            /*
              卡只挂在正在说的那一条里（目录上没有），可标签那一排在输入框上、目录上也看得见。停在目录上点「共 N 项」或哪一枚：先回到正在说的那一条
              再摊开（同目录上「返回当前」那一下），不然点了屏幕上什么都不变。所以「摊开着」只在那一条里算数。
            */
            /*
              点「共 N 项」/ 某一枚开那个弹窗（2d）。~~停在目录上先回到正在说的那一条再摊开~~：摊开卡只挂在那一条里，弹窗不挂在哪一条里，在主页上也开得了。
            */
            open={contextOpen}
            onToggle={() => {
              setContextReveal(null);
              setContextOpen((was) => !was);
            }}
            onReveal={(target) => {
              setContextReveal(target);
              setContextOpen(true);
            }}
          />
        }
        /*
          停在协作主页上（不是在一条对话里）发一句开一个新对话，开在新标签里（作者 11-15，单子 order-tabs 5.1）：提示语照原型「对这一章说点什么，发出去会开一个新对话…」
          （单子第 7 节：作者这一轮同意的；~~EXP-BATCH22 A「＋ 在这里发，会开一条新对话」那一行~~ 照旧不回来）。各页那一句（故事计划、设定卡）后面接同一句。
        */
        placeholder={
          view.kind === "index"
            ? `${(composerPlaceholder(session.surface, focusChip) ?? (focus.kind === "work" ? "对这本书说点什么" : "对这一章说点什么")).replace(/…$/, "")}，发出去会开一个新对话…`
            : composerPlaceholder(session.surface, focusChip)
        }
        focus={focus}
        contextText={send.text}
        contextTicks={send}
        ruleScopes={list.ruleScopes}
        forcedSkills={forcedSkills}
        onForcedSkillsAccepted={(sent) => setForcedSkills((current) => current.filter((skill) => !sent.includes(skill.id)))}
        /*
          送不送「前情提要」（T9-b）：**恒为 `true`**。那一块的正文由后端按预算拼（每章摘要不下发给前端，设计 §9），前端送的
          只有这个布尔。~~跟着清单里那一格的勾~~——作者 2026-09-23 让面板上那一格删掉（「上下文中『前情提要 1 项 / 前情提要 ·
          前面几章的摘要』删除」），没说不要前情提要；那一格没了，作者也就没有关掉它的入口，照旧带。
        */
        includeRecap={true}
        nowTimeId={nowTimeId}
        lookupChapterName={lookupChapterName}
        lookupTimePointTitle={lookupTimePointTitle}
        lookupCardLabel={lookupCardLabel}
        lookupBeatTitle={lookupBeatTitle}
        lookupPlanNodeDescendantCount={lookupPlanNodeDescendantCount}
        onFlushWrites={() => {
          // 两处待写入各有各的防抖：卡片正文压在写入队列里，资料压在自己的待发
          // 表里。工具读的是作品包，两边都得先发。
          //
          // ~~**只能发，不能等。** 这两个函数都不返回 Promise（两个都通到
          // `queue.flush()`，签名就是 `() => void`），所以这一侧拿不到「这一笔
          // 落盘了」这个信号。~~ 145-FE 起**等**：链上多了一个 `settle()`（会话上是
          // `settleWrites`），推出去之后交回一个在「这一刻挂着的那几笔」落定时兑现的承诺。
          // 下面那段「为什么不能拿 `saveStatus` 当信号」照旧成立——`settle` 就是为此另开的。
          //
          // 写入队列的 `onStatus` **是接出来的**——`session.tsx` 挂的是
          // `setSaveStatus`，会话对外也暴露 `saveStatus`（变更清单面板用的就是
          // 它）。但它是**整条链的档位**，不是这一笔的完成信号：一条链、所有
          // 槽共用，`saved` 说的是「链空了且当下没挂着失败」，可能是别人那一笔落
          // 的；这一刻本来就没有待写入时，档位早就停在 `saved`/`idle`，等它等于
          // 没等。~~`ChangeListPanel` 那边要靠「先见 `saving` 再见落定」才敢用它~~——
          // 那一处也换成了 `settle`（fe-writeq）：跨几次 render 看档位跳变，回包抢在渲染
          // 前面时两档并成一次，永远见不到 `saving`。改掉的只是这一句依据，下面这个判断照旧：
          //
          // ~~**这里有一个竞态，不是没有**：flush 发出去的 PUT 与下面这一轮
          // 协作请求是两条并行的路，服务端先处理哪一条没有保证。极端情况下工具
          // 会读到没落盘的旧状态，而「工具读到的世界与作者屏幕上的世界必须是同
          // 一个」是 design 的要求。本轮判为可接受（写入链串行、防抖窗口几百毫
          // 秒，而一轮协作要等模型往返，量级差很远），但它是被接受的风险，
          // **不是已经解决的问题**。~~
          // 2026-09-13 改掉（145-FE）：「判为可接受」是当时写代码的人自己的判断，不是作者的
          // 裁决；作者定了「全补完再合」，142-FE 的探针又量出这个竞态真的会发生（flush 还没
          // 落定，对话请求已经出去 1 条）。现在是：等落定再发；没存上就不发，那句话留在输入框
          // 里，旁边一颗「重试保存」（`CollabThread` 的 `send`）。
          //
          // ~~将来 `flush()` 返回 Promise 之后要改的就是这一处：把这个回调改成
          // async、`await` 这两句，并把 `CollabThread` 的 `onFlushWrites`
          // 类型从 `() => void` 改成 `() => void | Promise<void>`，在 `send`
          // 里 await 它之后再 `runtime.thread.append(text)`。~~ 照这个改了，改法有一处不同：
          // 没让 `flush()` 本身返回 Promise，而是另开 `settleWrites()`——`flush` 的调用点有的在
          // 测试的 `act(() => …)` 里，交回承诺会把那些 `act` 变成异步的那一种。两片（卡片正文、
          // 资料）早就在同一条链上了，所以一次 `settleWrites()` 就等全了。没东西可等时它同步
          // 交回 `null`，发送照旧即时。
          return session.settleWrites();
        }}
        retryWrite={session.retryWrite}
        saveFailing={session.saveStatus === "error"}
        pendingAsk={pendingAsk}
        onPendingAskSent={onPendingAskSent}
        // 那一句那一轮的结局交回会话：live 面板多选「继续抽卡」（~~✎~~）逐条发、等前一轮回完（`session.waitForAsk`）。
        onPendingAskDone={session.notePendingAskDone}
        onPendingAskRetry={session.notePendingAskRetry}
        // 「看这一版」（继续抽卡折成的那一行整行点、后来那几版留下的那一行）：卡组翻过去（会话里那一份，正文里的 live 跟着画它）。
        onShowVersion={session.showVersion}
        /*
         * 「刚才这一轮里发生了一件可能生出新条目的事」——这一头接住，随手往
         * 会话上记一笔，读清单的那一头看着那个数自己重读。
         *
         * **为什么不是一根横线——理由缩水了，说清楚缩到哪儿。** 上一版写的是「协作和
         * 『变更清单』是 `UnifiedSidebar` 的两段，收起哪一段就把它整个卸掉（裁决
         * Q3），而清单三个页面都挂、协作只在创作页，两头随时可能有一头不在」。右栏那
         * 一格 2026-09-09 撤了，**那个强版本跟着作废了**：读清单的现在是提议卡
         * （`renderProposedItem`），而卡就长在这一段自己里边，收起「协作」是两头一起
         * 卸掉，不会再有「只剩一头」的那一刻。
         *
         * 留着的是弱版本：记这一笔的人在 `CollabThread` 里边，读它的人是这一层交给
         * `CollabThread` 去画的一个节点，两边只在 `renderProposedItem` 那个回调上碰
         * 得着头。为一个计数把那个回调的签名撑宽，不如走会话——`changePreview` 和
         * `pendingAsk` 这两条同形状的线本来就在那儿。
         *
         * **不许让面板自己去摸 runtime**：runtime 关在 `CollabThread` 里边，裁决
         * Q3 收窄的时候定死那条口子只准接发送口。所以线从那一头抛上来到这里，
         * 再从会话上落下去，不是把 runtime 提出来给两家用。
         */
        onCollabActivity={session.noteCollabActivity}
        // ~~一轮的边界：live 拿它恢复自动跳（L11）`onRoundStart`~~——作者 10-15「live mode不自动跳转」，拿掉了。
        // 一轮的另一头（流完、停掉、出错）：live 拿它重算一遍队列（作者 2026-10-12）。~~收掉「轮播中」、跳回第一条待处理的（作者 2026-10-11）~~。
        onRoundEnd={session.noteRoundEnd}
        // 最新那一轮在后端叫什么：live 重算队列时认「最近一轮」处理过的留、更早的拿掉（作者 2026-10-12）。
        onLatestRound={session.noteLatestRound}
        // 「第 N 条提议到了」——live 的排队顺序只有这一头知道（L10）。
        onProposed={session.noteProposalArrived}
        // 每一轮的卡从上往下按什么先后画（回复里调用的先后）：live 队列照它排，不照落库的 `position`（作者 09-27）。
        onCardOrder={session.noteCardOrder}
        /*
         * 导航条读提议状态的重读时机（B4，D25）：agent 刚有动静（上面那根线）或作者刚在卡上做了决定（下面
         * `ChangeListTab` 的 `onDecision`），两个数加起来一涨就重读。
         */
        proposalVersion={session.collabActivity + session.changeDecisionCount}
        /*
         * 作者实测第 12 条：「当工具使用了 propose* 后，直接在下方渲染卡片显示
         * 变更清单」。画的人是这里，不是 `CollabThread`——那张卡就是**这一格
         * 下面那个 `ChangeListTab`**，一个字都没另画（作者原话「复用现成的卡片
         * 渲染」；另画一套 diff 的话，同一条提议在页边和清单里会长成两个样）。
         *
         * `CollabThread` 只知道「这次调用往清单里记了 id 为 X 的一条」，把 X 递
         * 上来；作品正文、作者停在哪一刻、采纳 / 放弃那一整套动作全在这一层手上，
         * 它那一头一样都没有，也不该有。
         *
         * **代价说在明处**：每张卡是一个自己读一遍清单的 `ChangeListPanel`，
         * 一轮里提了 N 笔就是 N 次「列出变更集 + 列出条目」两个 GET。换成把清单
         * 提到上层读一次、往下发，就得把 `ChangeListTab` 这四百行拆成「读」和
         * 「画」两半——那是另一张单子。条目数是个位数，先按贵的这条走。
         *
         * **这张卡现在是它们唯一的家。** 作者第 12 条后半句「不再单列」已经落地：
         * 2026-09-09「现在三个页面上共享页边协作的内容，协作清单都撤掉」——页边协作
         * 那一格上了三个页面，右栏「变更清单」那一格三页全撤。所以采纳 / 退回 / 编辑 /
         * 使用新版重做 / 预览这几个动作在这张卡上一个都不能少，它们没有第二
         * 个入口了。
         */
        renderProposedItem={renderProposedItem}
        /*
          同一轮同一类的几条合成一行（作者 2026-09-21：「一轮37条感觉可以合并一下，加上一些toggle，比如新~~资料卡~~参考资料（作者 09-24 改的名）：
          A；B；C，然后有一些最基本的内容，比如依据。这个toggle展开后是现在的样子」）。

          ~~合在整格清单里（5993520 的 `CategoryRow`）~~：整格清单 09-09 撤了，那一行作者一次都没看见过。合在
          这里——每次提议下面长卡的那一处。哪几条合、摆在哪由 `CollabRound` 说（它手上有段流）；那一行上写什么
          由这里说（要活的清单和作品），展开之后就是上面那张卡，一个 prop 都不差（`CollabRound` 的 `ProposedCard`）。
          ~~只合有类名的那 16 类，另外 14 类照旧逐条摆着，等作者给名字~~——作者 2026-09-23 给 30 类都起了名（`categoryNameOf`）。

          同一处连着改了几次（作者 2026-09-23「可以」）另成一行，同一处赢过同类（`CollabRound` 的 `groupProposals`）。哪几串
          是同一处，拿这一轮提的那几条和屏幕上的作品（`sameSpotWork`）叠一遍（`sameSpotRuns`）。
        */
        proposalGrouping={proposalGrouping}
        /*
          作者在「给方向」那一块上点定了（T8）。走的是 `pendingAsk` 那条现成的路——发消息的口子只在
          `CollabThread` 里边（裁决 Q3），这一层只负责把「要说的话」和「选的是哪一个」
          交过去。

          两样都由那一块交出来（`PickDirection`）：点方向时话里带标题、`direction` 带 id——前者是作者过两天回头翻这条对话时读得懂
          的那一行，后者是模型认的那一格；「其他：我自己说」时话就是作者写的那段原样，`direction` 是 `custom`。
        */
        onPickDirection={
          /*
            没有脉络就整个不传（那几个选项因此不画，见 `Directions`）。**不写成「点了
            什么都不做」**：那正是这一格最不该有的样子——摆着能点、点下去没反应。

            实际走不到：方向是某一轮回答里的一次工具调用，有那一轮就有这根脉络。这一支
            是给编译器的，也是给下一个人的说明。
          */
          pickDirection
        }
      />
      }
    />
    {contextOpen && (
      <NextRoundCard
        list={list}
        forcedSkills={forcedSkills}
        onForcedSkills={setForcedSkills}
        reveal={contextReveal}
        onRevealed={clearContextReveal}
        onClose={() => setContextOpen(false)}
      />
    )}
    {manage !== null && (
      <CollabManage
        threadId={manage.threadId}
        onClose={() => setManage(null)}
        // 同协作栏那一张卡，只是连已删除那几轮一起读、撤不回的「撤回」灰着写原因（`manage`）。
        renderItem={(managed, itemId) => <ChangeListTab onlyItemId={itemId} threadId={managed} manage />}
        openBlocked={enterBlocked}
        onOpenInSidebar={(opened) => {
          // 同目录里点一行（`onEnter`）：钉上那一条、回到正在说的那一条、停在最底下。已归档的接着说一句，后端自己取消归档。
          if (enterBlocked !== null) return;
          // 标签页里：停在主页上就是这个主页变成那一条；在一条对话里（或这一份手上那一条正在回答）就开在新标签里（这一条的标签留着、照常答完）。
          if (collabTabs !== null && ownTarget !== null) {
            if (ownTarget.kind === "home" && (!busy || opened === pinnedThreadId)) collabTabs.enterThread(opened);
            else collabTabs.focusThread(opened);
            return;
          }
          session.pinThread({ threadId: opened });
          setView({ kind: "live" });
          land("bottom", opened);
        }}
        onChanged={(changed) => {
          setManageEpoch((value) => value + 1);
          if (changed === threadId && !conversation.running) setThreadEpoch((value) => value + 1);
          session.noteCollabActivity();
        }}
      />
    )}
    </>
  );
}

type ChangeListTabProps = {
  /**
   * 这张卡读哪一条对话的清单（`listChangeSets(threadId)` 按对话拉）。`null` = 还没有对话可读。
   *
   * ~~这一格自己从会话上读那枚钉子~~ —— ⑤-3d 起钉子只说「哪一条**已经建起来**」，而卡是
   * `CollabTab` 画出来的、跟着**那一格正在跑的那一条**（建起来的、或者还没建的那一枚）。两边各读
   * 各的就会分叉：还没建的那条对话里钉子是 `null`，卡会当「没有清单」，而屏幕上它明明贴在一轮
   * 对话下面。**改成由上面递下来**，「卡和对话跑同一条」从此是字面成立的，不是两处各算一遍。
   */
  threadId: string | null;
  /**
   * 只画清单上这一条。**必填**。
   *
   * 上一版它可以不传，不传就是整格清单——右栏「变更清单」那一段走的就是不传那条路。
   * 那一段 2026-09-09 整格撤了（作者：「协作清单都撤掉」），这个组件就只剩页边提议卡
   * 一个调用方，而它每次都指名道姓要一条。所以改成必填：留着一个没人传的可选参数，
   * 等于在这里养一条谁也走不到的分支。
   *
   * （下游 `ChangeListPanel` 的同名 prop 是可选的，因为那一层有四种画法、一次给一种；~~那一层的整格路还有人走~~——整格那一路
   * CONTROL 2026-09-23 D 删了。）
   *
   * 传下去之后由 `ChangeListPanel` 在读回来的清单上按 id 找那一条，**找不到要说出口**
   * （条目被撤掉了、清单还没读回来，是两句不同的话）。
   *
   * 不传的只有 `LiveDeckHost` 那一处（`deckOnly`）：一张卡都不画，只替胶囊登记。
   */
  onlyItemId: string;
  /** 「同一处」那一行展开之后画的一步：这一条在哪一串里。见 `ChangeListPanel` 的同名 prop。 */
  sameSpot?: readonly string[];
  /** 「协作对话管理」里画的那一张（EXP-BATCH15 单 35）：连已删除那几轮一起读、撤不回的「撤回」灰着写原因。见 `ChangeListPanel` 的同名 prop。 */
  manage?: boolean;
  deckOnly?: undefined;
  summaryOf?: undefined;
  sameSpotOf?: undefined;
  summaryHeaderOnly?: undefined;
} | {
  threadId: string | null;
  onlyItemId?: undefined;
  sameSpot?: undefined;
  /** 见 `LiveDeckHost`。 */
  deckOnly: true;
  summaryOf?: undefined;
  sameSpotOf?: undefined;
  summaryHeaderOnly?: undefined;
  manage?: undefined;
} | {
  threadId: string | null;
  onlyItemId?: undefined;
  sameSpot?: undefined;
  deckOnly?: undefined;
  /**
   * 「回复」里合起来那一行折着时摆的东西（类名与名字、依据、状态句），这几条按 AI 提的次序。见 `CollabTab` 的
   * `proposalGrouping` 与 `ChangeListPanel` 的 `summaryOf`。
   */
  summaryOf: readonly string[];
  sameSpotOf?: undefined;
  /** 那一行展开着：只画表头（见 `ChangeListPanel` 的同名 prop）。 */
  summaryHeaderOnly?: boolean;
  manage?: undefined;
} | {
  threadId: string | null;
  onlyItemId?: undefined;
  sameSpot?: undefined;
  deckOnly?: undefined;
  summaryOf?: undefined;
  /** 「同一处」那一行折着时摆的「最初 → 最后」。见 `ChangeListPanel` 的同名 prop。 */
  sameSpotOf: readonly string[];
  /** 同上。 */
  summaryHeaderOnly?: boolean;
  manage?: undefined;
};

/**
 * 页边提议卡接进面板的地方。
 *
 * 和 `CollabTab` 一样，这里只做 `MarginPanel` 才知道的那几件事——判定在
 * `changeList.ts`，措辞在 `ChangeListPanel.tsx`，两处都不在这里重来一遍：
 *
 * - **焦点是章**，用的是 `CollabTab` 那一个 `chapterFocus`。所以清单和对话钉在
 *   同一根脉络上，作者不必去想「我现在看的这份清单是哪根脉络的」。2026-09-12 起一章
 *   可以有好几条对话，「同一根」靠的不再是两边各从焦点算出同一个 id，而是两边都读会话
 *   上那枚钉子（`session.threadPin`）。
 * - **章的正文取屏幕上那一份**（`drafts[id] ?? chapter.text`）。作者刚敲进去还没
 *   落盘的那几个字也算「当前」；拿落盘的那份去比，会把他自己刚写的东西判成
 *   「没变过」，然后照旧提议原样盖回去。
 * - **卡片那一头给的是 `cardTextAt`，一个函数，不是一张表**：`card.description`
 *   现在带时间点了（后端波 B），提议改的可能是初始那份、也可能是某一刻的那份。
 *   卡 × 时刻是个乘积，铺不平；而且铺平之后每次时间轴变动都要整张重建。
 *   「某一刻在场的那份」用现成的 `versionAt` 算——**不在这里再写一遍**，后端
 *   `projection.py` 的 `version_at` 和它是同一套算法，三处各写一遍就是三处各错一遍。
 * - **作者停在哪一刻仍然不进判定层**（裁决 Q5）：`at` 是 agent 说的，`nowTimeId`
 *   是作者站的，两者对不上是一个要说出口的落差，由 `timePoint` 交给面板去说，
 *   **不在这里把两者混成一份**。
 */
/**
 * 量锁那一份作品：章的正文换成屏幕上那一份（`drafts[id] ?? chapter.text`）。
 *
 * ~~`lockStateOf(planWork)`~~：`planWork` 的章正文是载入时那一份（`chapter.text`，本次会话里改过的字只在 `drafts`），节拍范围却已经跟着改过的字换算过了
 * （`beatsByChapter`，`session.tsx` 的 `planWork`）——旧正文配新范围，量「这一条碰到哪几拍」就错位。这一章本次会话里改过字（采纳过一条提议、作者打过字）
 * 以后，别的正文提议可能被错挡、也可能该挡的没挡。段号链「连同它依赖的那几条一起采纳」撞上的：第一块落下以后第二块被错挡在第 2 步（单子
 * order-fe-chain-lock-grey，e2e `chain-lock.spec.ts`）。
 *
 * 一章都没改过就原样交回 `planWork`（`lockStateOf` 按对象认、只建一次）；改过的章换一份，没改过的章原样。
 */
export function lockWorkOf(planWork: Work, chapters: Readonly<Record<string, string>>): Work {
  if (planWork.chapters.every((item) => (chapters[item.id] ?? item.text) === item.text)) return planWork;
  return {
    ...planWork,
    chapters: planWork.chapters.map((item) => {
      const text = chapters[item.id] ?? item.text;
      return text === item.text ? item : { ...item, text };
    }),
  };
}

/**
 * 判定层要看的那一份「屏幕上现在是什么」（`WorkText`）。
 *
 * **提出来是为了别处也能拿到同一份。** 它本来长在 `ChangeListTab` 的 `useMemo` 里，
 * 而测试要问「点这一条会跳到哪、画什么」时，只能自己照着再拼一份夹具——拼出来的那
 * 一份和屏幕上这一份迟早不一样，于是测试绿着、屏幕上错着。函数是纯的，`useMemo` 那
 * 一头一个字没变，只是改成调它。
 *
 * `drafts` 优先于已存的正文：判定比的是**作者眼前**那一份。
 */
export function workTextOf(
  planWork: Work,
  drafts: Record<string, string>,
  globalLock = false,
  /** 「采纳后 会清掉 …」那一句按现在的书现算的那一份（EXP-BATCH4 P2，`settingsDropImpact.ts`）；不给就照提议那一刻的 `base.impact`（`WorkText` 那一格）。 */
  settingsDropImpact?: WorkText["settingsDropImpact"],
): WorkText {
    const chapters: Record<string, string> = {};
    planWork.chapters.forEach((item) => {
      chapters[item.id] = drafts[item.id] ?? item.text;
    });
    const nodeBodies: Record<string, string> = {};
    planWork.nodes.forEach((node) => {
      nodeBodies[node.id] = node.body;
    });
    const cardTextAt: WorkText["cardTextAt"] = (kind, id, at) => {
      const card = (kind === "concept" ? planWork.concepts : planWork.relations).find(
        (item) => item.id === id,
      );
      if (card === undefined) return undefined;
      return at === null ? card.description : versionAt(planWork, card, at).text;
    };
    // 卡上的字段值（C2，`card.field_values`）：写过的那几格，每格各自按 `at` 那一刻取最近一次——同 `cardTextAt` 用 `versionAt`，这里用
    // `model.ts` 的 `fieldValueAt`（同一个 `latestVersionKey`），不在这里再写一遍「往前找」。
    const cardFieldValuesAt: WorkText["cardFieldValuesAt"] = (kind, id, at) => {
      const card = (kind === "concept" ? planWork.concepts : planWork.relations).find(
        (item) => item.id === id,
      );
      if (card === undefined) return undefined;
      const values: Record<string, FieldValue> = {};
      for (const fieldId of Object.keys(card.fieldValues ?? {})) {
        const found = fieldValueAt(planWork, card, fieldId, at);
        if (found.written) values[fieldId] = found.value;
      }
      return values;
    };
    // 结构族那一头的现值（§8.8）。两处都**不按 kind 挑**：文件夹也是一条时刻，
    // 一条提议指着文件夹时该说「这一条改的是文件夹」，而不是说「这条时刻不存在」。
    const timePointNow: WorkText["timePoint"] = (id) => {
      const node = planWork.timeNodes.find((item) => item.id === id);
      if (node === undefined) return undefined;
      return {
        id: node.id,
        kind: node.kind,
        title: node.title,
        description: node.description,
        parentId: node.parentId,
        // 直接挂在它底下的有几个（H 单：解散分组那张卡说「里面 N 个接到它原来的位置」）。
        childCount: planWork.timeNodes.filter((item) => item.parentId === node.id).length,
        // **`afterId` 的换算只有 `model.ts` 里那一处**（`afterIdOf`）。判定层拿到的是
        // 已经换好的 id，不自己从 `position` 算——后端有它自己的一份，两份是认了的，
        // 第三份就是三处各错一遍。
        afterId: afterIdOf(planWork.timeNodes, node.id),
      };
    };
    const cardExistence: WorkText["cardExistence"] = (kind, id) => {
      const card = (kind === "concept" ? planWork.concepts : planWork.relations).find(
        (item) => item.id === id,
      );
      if (card === undefined) return undefined;
      return { existsFrom: card.existsFrom, existsUntil: card.existsUntil };
    };
    // 计划树那一格。和上面时刻那一格是**两张表**：两边的 `parentId` / `afterId` 键名
    // 一样，装的东西不一样，判定层靠 `CHANGE_KINDS` 里那一列分辨（见 `IdFamily`）。
    const planNodeNow: WorkText["planNode"] = (id) => {
      const node = planWork.nodes.find((item) => item.id === id);
      if (node === undefined) return undefined;
      return {
        id: node.id,
        lineId: node.lineId,
        title: node.title,
        body: node.body,
        parentId: node.parentId,
        // 对应正文那三类要问「那一段还在不在、现在什么样」：原样递，判定层不排序、不改。
        textRefs: node.textRefs,
        // 「改时间」那一类（`plan.node.fields`，作者 10-07）比它。
        timePointId: node.timePointId,
        // 换算同样只有 `model.ts` 那一份，这一族的入口是 `planAfterIdOf`。
        afterId: planAfterIdOf(planWork.nodes, node.id),
        // 「改字段值」那一格（C2 B 步，`plan.node.fields` 的 `values`）比它。
        fieldValues: node.fieldValues,
      };
    };
    const relationNow: WorkText["relation"] = (id) => {
      const card = planWork.relations.find((item) => item.id === id);
      if (card === undefined) return undefined;
      return {
        id: card.id,
        aId: card.aId,
        bId: card.bId,
        type: card.type,
        value: card.value,
        directed: card.directed,
        description: card.description,
        // 「改别名」那一条（`card.fields` 的 `aliases`，E 单）比它。
        aliases: card.aliases,
      };
    };
    // 稿子那一族的四张查表（`design-proposal-cards.md` §3.2）。和上面几张同一条规矩：
    // 查不到回 `undefined`，**「排在谁后面」的换算只有 `model.ts` 一份**，这一层不自己算。
    const chapterNow: WorkText["chapter"] = (id) => {
      const item = planWork.chapters.find((one) => one.id === id);
      if (item === undefined) return undefined;
      return {
        id: item.id,
        title: item.title,
        label: modelChapterLabel(planWork, item.id),
        volumeId: item.volumeId,
        afterId: chapterAfterIdOf(planWork.chapters, item.id),
        siblings: chapterSiblings(planWork.chapters, item.volumeId).map((one) => one.id),
        hasBeats: item.beats.length > 0,
        beats: [...item.beats].sort((a, b) => a.position - b.position).map((one) => one.id),
        // 引用的**任何一端**落在这一章就算（撤回「新添一章」要求级联为空）：只看
        // `from` 那一头的话，一条指进这一章的引用会被漏掉，章删下去就剩一条指向空处的引用。
        hasTextRefs: planWork.nodes.some((node) =>
          node.textRefs.some(
            (ref) => ref.from.chapterId === item.id || ref.to.chapterId === item.id,
          ),
        ),
        // `planWork` 上的章纲已经合并了合并器里压着的那一笔（`session.tsx` 的 `planWork`），就是屏幕上那一份。
        outline: item.outline,
      };
    };
    const beatNow: WorkText["beat"] = (id) => {
      const holder = planWork.chapters.find((one) =>
        one.beats.some((beat) => beat.id === id),
      );
      const beat = holder?.beats.find((one) => one.id === id);
      if (holder === undefined || beat === undefined) return undefined;
      return {
        id: beat.id,
        chapterId: holder.id,
        title: beat.title,
        // 范围在 payload 里是**两个数**（`design.md §6.1.0` 的 `BeatRow`），两边同名才比得上；
        // 「还没定范围」是两头同为 `null`，那是真值，不是「没查到」。
        rangeStart: beat.range?.start ?? null,
        rangeEnd: beat.range?.end ?? null,
        color: beat.color,
        tailFollowing: beat.tailFollowing,
        afterId: afterIdByPosition(holder.beats, beat.id),
        siblings: [...holder.beats]
          .sort((a, b) => a.position - b.position)
          .map((one) => one.id),
      };
    };
    const materialNow: WorkText["material"] = (id) => {
      const card = planWork.materials.find((one) => one.id === id);
      if (card === undefined) return undefined;
      return {
        id: card.id,
        title: card.title,
        useWhen: card.useWhen,
        body: card.body,
        afterId: afterIdByPosition(planWork.materials, card.id),
      };
    };
    const writingRuleNow: WorkText["writingRule"] = (id) => {
      const rule = planWork.writingRules.find((one) => one.id === id);
      if (rule === undefined) return undefined;
      return { id: rule.id, text: rule.text, enabled: rule.enabled, scope: rule.scope };
    };
    // 卷那一张。**只有名字**：这一族拿它翻「所在卷」那一格的 id，以及回答「这一卷还在不在」
    // （`chapter.add` 判 missing）。卷内那一组章的先后在 `chapterNow.siblings` 上，不在这里。
    const volumeNow: WorkText["volume"] = (id) => {
      const volume = planWork.volumes.find((one) => one.id === id);
      if (volume === undefined) return undefined;
      return {
        id: volume.id,
        title: volume.title,
        // 提议卡 fe-newkinds 补的四格：卷纲（屏幕上那一份，同章纲）、全书卷的先后（换算只有 `model.ts` 那一份）、卷里几章。
        outline: volume.outline,
        afterId: afterIdByPosition(planWork.volumes, volume.id),
        siblings: [...planWork.volumes].sort((a, b) => a.position - b.position).map((one) => one.id),
        chapterCount: planWork.chapters.filter((chapter) => chapter.volumeId === volume.id).length,
      };
    };
    /*
      脉络与概念卡各一张（2026-09-20 补）。作者：「**id 和所属脉络都是乱码**」——
      `bc3e270` 治了 id 那一半，「所属脉络」这一半到今天还是一串 id，因为判定那一层
      当时没有这两张表可查。

      **两张，不是一张**：脉络、计划节点、概念卡、关系卡是四族，各查各的。合并任何两张
      的下场写在 `changeList.ts` 的 `IdFamily` 抬头上——撞上同一个 id 时屏幕上那一行会
      把一样东西说成另一样，而且不报错。
    */
    const storyLineNow: WorkText["storyLine"] = (id) => {
      const line = planWork.lines.find((one) => one.id === id);
      if (line === undefined) return undefined;
      return {
        id: line.id,
        title: line.title,
        // 提议卡 fe-newkinds 补的四格：颜色、全书线的先后、线下几个计划节点（删线连节点一起删，判定要问它）。
        color: line.color,
        afterId: afterIdByPosition(planWork.lines, line.id),
        siblings: [...planWork.lines].sort((a, b) => a.position - b.position).map((one) => one.id),
        nodeCount: planWork.nodes.filter((node) => node.lineId === line.id).length,
        // C2 B 步：作用描述、节点模板（「改故事线的设置」比它们；节点字段值那两类按模板认格子）。
        description: line.description,
        fields: line.fields,
      };
    };
    const conceptNow: WorkText["concept"] = (id) => {
      const card = planWork.concepts.find((one) => one.id === id);
      // 别名（E 单）：「改别名」那一条比它。
      return card === undefined ? undefined : { id: card.id, title: card.title, type: card.type, aliases: card.aliases };
    };
    // 两端有这张概念卡的关系卡（E 单，删概念卡）：外键会连带删掉的那几张，live 里那几行跟着罩红。
    const conceptRelations: WorkText["conceptRelations"] = (id) =>
      planWork.relations.filter((one) => one.aId === id || one.bId === id).map((one) => one.id);
    // 笔记、笔记文件夹（G 单）。文件夹带「里面直接放着几条、几个」：删文件夹只对空的开放，判定要问它。
    const noteNow: WorkText["note"] = (id) => {
      const note = planWork.notes.find((one) => one.id === id);
      return note === undefined
        ? undefined
        : { body: note.body, folderId: note.folderId, createdAt: note.createdAt, updatedAt: note.updatedAt };
    };
    const noteFolderNow: WorkText["noteFolder"] = (id) => {
      const folder = planWork.noteFolders.find((one) => one.id === id);
      if (folder === undefined) return undefined;
      return {
        title: folder.title,
        parentId: folder.parentId,
        notes: planWork.notes.filter((note) => note.folderId === folder.id).length,
        folders: planWork.noteFolders.filter((one) => one.parentId === folder.id).length,
      };
    };
    return {
      chapters,
      nodeBodies,
      cardTextAt,
      timePoint: timePointNow,
      cardExistence,
      planNode: planNodeNow,
      relation: relationNow,
      storyLine: storyLineNow,
      concept: conceptNow,
      chapter: chapterNow,
      beat: beatNow,
      material: materialNow,
      writingRule: writingRuleNow,
      // 「书名修改」那一类（F 单）比的是屏幕上这一份书名（顶栏那一格）。
      workTitle: planWork.title,
      volume: volumeNow,
      // 拆 / 合那几类现算结构要的整份书稿（`manuscriptStructure.ts`）：章表与计划节点直接是 `planWork` 上的，
      // 正文是上面那一份屏幕上的字。
      manuscript: { chapters: planWork.chapters, chapterTexts: chapters, nodes: planWork.nodes },
      // 字段值那两类（C2）：分类清单（字段表挂在分类上）和上面那一格按时刻取值。
      cardCategories: planWork.cardCategories,
      cardFieldValuesAt,
      note: noteNow,
      noteFolder: noteFolderNow,
      // 设定卡的分类那几类（D）：删分类只对一张卡都没用的开放，改名的卡上说几张卡跟着改——数这一类里分类是这个名字的卡。
      categoryCardCount: (kind, name) =>
        (kind === "concept" ? planWork.concepts : planWork.relations).filter((card) => card.type === name).length,
      conceptRelations,
      // 一组兄弟现在的先后（EXP-BATCH4 P5）：采纳「插在 X 后面」时跳过前面几张卡建出来的那几行（`afterEarlierCards`）。
      siblingIds: (group) => siblingIdsOf(planWork, group),
      // 删时间点 / 连内容删文件夹（EXP-BATCH4 P1）：会带走什么，按这一份书现算（同作者自己在时间轴里删时那个框）。卡上那几行、时间轴影子照它说。
      timeDelete: (id) => timeDeleteImpact(planWork, id),
      // 挪时间点会让哪几张卡的在场区间颠倒（单 10 那一种）：全自动替身拍板之前先说给它听（H1 跟进单，`agent/needsAuthor.ts`）。真去挪的那一下照旧问后端。
      timeMoveInverts: (id, parentId, afterId) => invertedAfterMove(planWork, id, parentId, afterId),
      // 锁定（作者 10-21）：动到锁着的东西的那几条，「应用」灰掉、替 AI 按的那只手落空（`ChangeListPanel`）。
      lockState: lockStateOf(lockWorkOf(planWork, chapters)),
      // 全局锁定（作者 10-21「全局锁定（只读模式）」）开着：每一条都那样（同一处判，`lockOfItem`）。
      globalLock,
      ...(settingsDropImpact === undefined ? {} : { settingsDropImpact }),
    };
}

/** `autoNeedsAuthorMarks` 每一次算的时候读的那一刻（会话那几格，照最新的读）。 */
export type StandinNow = {
  book: Work;
  drafts: Record<string, string>;
  globalLock: boolean;
  cardOrder: ReadonlyMap<string, number>;
  /** 卡上那个 `activity`（协作活动 + 做了决定）：读清单要反映到第几次动静（`changeListReads.ts`）。 */
  version: number;
};

/**
 * 全自动替身问下一步之前，这条对话这一刻待处理的提议里替作者按的那只手会挡下、报 `needs_author` 的那几条（H1 跟进单 order-fe-standin-needs-author，
 * `CollabThread` 的 `autoNeedsAuthor` → `requestAutoStep` 的 `needsAuthor`）。**不看卡画没画出来**：读这条对话的清单（同卡读的那一份，
 * `readChangeList`）、按卡的先后排（`proposalsInCardOrder`，同面板的 `ordered`），照屏幕上那一份书搭 `WorkText`（`workTextOf`，同面板那一份），
 * 逐条 `needsAuthorMarks`。
 *
 * 会清掉作者填的值那一种要问后端（`settingsDropImpacts`，同卡上那一句）：还没问回来的那几条等它问回来再算一遍（问不到的当没有）——卡没画出来就
 * 从没人问过。作者半路停下（`signal`）就不等了，照手上那一份交。读清单读不回来交空的（照旧问，不带这一格）。
 */
export async function autoNeedsAuthorMarks(
  threadId: string,
  signal: AbortSignal,
  now: () => StandinNow,
  drops: SettingsDropImpacts,
): Promise<readonly NeedsAuthorMark[]> {
  const read = await readChangeList(threadId, { since: now().version });
  if (!read.ok) return [];
  const ordered = proposalsInCardOrder(read.sets, read.items, now().cardOrder);
  for (;;) {
    const at = now();
    let asking = false;
    const work = workTextOf(at.book, at.drafts, at.globalLock, (kind, id, fields) => {
      const value = drops.read(kind, id, fields, at.book);
      if (value === undefined) asking = true;
      return value;
    });
    const marks = needsAuthorMarks(ordered, work);
    if (!asking || signal.aborted) return marks;
    await new Promise<void>((done) => {
      const finish = () => {
        off();
        signal.removeEventListener("abort", finish);
        done();
      };
      const off = drops.subscribe(finish);
      signal.addEventListener("abort", finish);
    });
  }
}

/** 按 `position` 排好的那一组的 id（`WorkText.siblingIds`，EXP-BATCH4 P5）。查不到那一组（节拍那一章不在）回 `undefined`。 */
function siblingIdsOf(planWork: Work, group: InsertGroup): readonly string[] | undefined {
  const ids = (rows: readonly { id: string; position: number }[]) => [...rows].sort((a, b) => a.position - b.position).map((one) => one.id);
  switch (group.of) {
    case "chapters":
      return ids(planWork.chapters.filter((one) => one.volumeId === group.volumeId));
    case "timeNodes":
      return ids(planWork.timeNodes.filter((one) => one.parentId === group.parentId));
    case "planNodes":
      return ids(planWork.nodes.filter((one) => one.lineId === group.lineId && one.parentId === group.parentId));
    case "materials":
      return ids(planWork.materials);
    case "beats": {
      const chapter = planWork.chapters.find((one) => one.id === group.chapterId);
      return chapter === undefined ? undefined : ids(chapter.beats);
    }
    case "storyLines":
      return ids(planWork.lines);
    case "volumes":
      return ids(planWork.volumes);
    case "cardCategories":
      return ids(planWork.cardCategories.filter((one) => one.kind === group.cardKind));
  }
}

/**
 * 撤回判定（与采纳记录）要看的整张表（BU-F，`changeList.ts` 的 `UndoWork`）。章正文是屏幕上那一份（`chapterTexts`，含还没存下去的草稿，
 * 同 `workTextOf` 的 `chapters`）；其余几张表直接是 `planWork` 上的（章钉的时刻已经合并了作者重新钉过的那一份）。
 *
 * 提出来是为了合同（采纳搬到后端第 1 批，`contracts/adopt-cases.json`）：用例里的作品是 `GET /work` 那一份，撤回、记录那两段拿它转成
 * `UndoWork` 再判，同 `cases` 那一段拿 `workTextOf(work, {})`。~~`ChangeListTab` 里内联的 `useMemo`~~：测试照着再拼一份，和屏幕上这一份
 * 迟早不一样（同 `workTextOf` 抬头那一段）。`chapterTexts` 不给就是各章已存的正文。
 */
export function undoWorkOf(
  planWork: Work,
  chapterTexts: Record<string, string> = Object.fromEntries(planWork.chapters.map((item) => [item.id, item.text])),
): UndoWork {
  return {
    chapterTexts,
    chapters: planWork.chapters,
    timeNodes: planWork.timeNodes,
    lines: planWork.lines,
    nodes: planWork.nodes,
    concepts: planWork.concepts,
    relations: planWork.relations,
    // 稿子那一族要看的另外三张（§3.2）。同样直接是 `planWork` 上的那几份，不新取数据。
    volumes: planWork.volumes,
    materials: planWork.materials,
    writingRules: planWork.writingRules,
    // 撤回「书名修改」要比现在的书名（F 单）。
    title: planWork.title,
    // 撤回「改字段值」要问那几格还在不在卡现在的分类里、叫什么、是什么类型（C2）。
    cardCategories: planWork.cardCategories,
    // 笔记那 8 类（G 单）：撤回要比正文、所在文件夹，删文件夹要问里面空不空。
    notes: planWork.notes,
    noteFolders: planWork.noteFolders,
  };
}

/**
 * live 预览开着时，把这条对话**每一条**提议的批阅入口登记给 live 卡抬头（~~胶囊~~）——一张卡都不画（CONTROL 2026-09-23
 * 返修 R1）。
 *
 * 登记本来只挂在卡上，卡没画出来胶囊停在它身上就一颗按钮都没有：一轮切到「过程」页签，那一轮的
 * 回复连同卡一起卸掉，而队列里还有它那几条。这一份是兜底（`registerLiveDeck(…, true)`）——卡还在的
 * 时候胶囊用的仍是卡上那一份，转圈、落盘之后那句话出在作者看得见的地方。
 *
 * 只在预览开着时挂：预览开着时正文锁着，一个字都打不进去，这一份逐条判定不会跟着按键重算；也不必
 * 在不看预览的时候多读一遍清单。和 live 卡抬头同一个条件（`LiveHead` 的 `liveActive && nav`；~~和胶囊同一个挂点~~，2026-10-05 胶囊
 * 并进协作栏那张卡，这一份照旧挂在 `Workbench` 里）。另外 AI 照作者的话采纳、还没走完时也挂（作者 10-11，见函数体里那一段）。
 */
export function LiveDeckHost() {
  const session = useSession();
  // 和页边提议卡读同一条（`CollabTab` 往下传的那一个）：卡在哪条对话下面，兜底就登记哪条。
  const threadId = runningThreadId(session);
  /*
    **AI 照作者的话采纳、还没走完时也挂**（`session.aiAdopting`，作者 10-11）：替 AI 按「应用」用的是登记表里那一条的入口，卡没画出来（协作栏
    收着、那一轮切到「过程」、合成那一行折着）就只有这一份登记得上。走完才卸：采纳是这个面板在做，半路卸掉，记账那一步就没人收了。
  */
  const previewOpen = session.liveActive && session.liveNav !== null;
  /*
    **输入框上面那一条的弹出栏开着时也挂**（第二期 5.2 补，exp EXP-BATCH36）：那一栏每一行的「应用」「拒绝」「撤回」走的就是这张登记表，一打开就得按得下去——
    ~~只在预览时挂~~：不在预览时只有对话里画出来的那几张卡登记了，合成一行的、折着的、往上滚出去没画的全灰着（「这一条的卡还没读回来」），要先点「预览」才亮。
    这一栏开着时正文照样能打字，这一份跟着重算；只在开着时挂，收起就卸。
  */
  const listOpen = useOptionalLiveDeckUi()?.listOpen ?? false;
  if ((!previewOpen && !session.aiAdopting && !listOpen) || threadId === null) return null;
  return <ChangeListTab threadId={threadId} deckOnly />;
}

/**
 * 协作这一格此刻**跑**哪一条：建起来的那一条（`threadPin`），还没建就是那一枚新对话的 id
 * （`draftThread`）。**全项目唯一把「跑哪一条」和「建没建」合起来的地方**（`CollabTab` 那一段写了为什么
 * 两件事要分开存）；`LiveDeckHost` 读的也是它，所以兜底登记的和卡上登记的是同一条对话。
 */
function runningThreadId(session: Pick<Session, "threadPin" | "draftThread">): string | null {
  return session.threadPin?.threadId ?? session.draftThread?.threadId ?? null;
}

function ChangeListTab({
  onlyItemId,
  sameSpot,
  threadId,
  deckOnly,
  summaryOf,
  sameSpotOf,
  summaryHeaderOnly,
  manage,
}: ChangeListTabProps) {
  const session = useSession();
  /*
    滚到另一张卡（「看那一版」、点已处理的卡）。走协作栏那一份（最终是 `revealProposedItem`：找卡 + 滚过去 + 闪一下），和主界面上点一处 diff
    回侧栏是同一条路——另写一份滚动，同一件事迟早一份滚得准一份滚不准。~~「看上一版 / 看新一版」（L7）~~：作者 10-28 起一家几版收进一张卡组。
  */
  const revealItem = useRevealItem();
  /**
   * 版本卡组那一层（单子 order-fe-reroll-version-deck）：会话里那一份（翻到哪一版、正在生成的那几页），和正文里的 live、胶囊同一份。只换得出新的一份
   * 时才换（卡组靠它的那几个回调做 effect 依赖）。
   */
  const versionDeckState = useMemo<VersionDeckState>(
    () => ({
      shown: session.versionShown,
      show: session.showVersion,
      noteFamily: session.noteVersionFamily,
      drawings: session.versionDrawings,
      dropDrawing: session.dropVersionDrawing,
      redraw: session.redrawVersion,
    }),
    [session.versionShown, session.showVersion, session.noteVersionFamily, session.versionDrawings, session.dropVersionDrawing, session.redrawVersion],
  );
  const existenceGate = useExistenceGate();
  // 挪时间点那道门（EXP-BATCH3 单 10 · T6）：AI「挪时间点」卡上按「应用」同作者自己拖那一下，会颠倒的先问。
  const timeMoveGate = useTimeMoveGate();
  /*
    「一起清掉」那一问（EXP-BATCH4 P2，合同 `contracts/field-drop.json` 的 `adoption`）：采纳 AI 改分类字段表 / 故事线节点模板时，后端说会清掉作者填的值（409，
    书一个字没动），照回包的数问作者——同作者自己在设置里删有值的字段那一个框、那一句（`fieldDropMessage` / `nodeDropMessage`）。上一问还悬着又来一问：
    上一个结成「取消」（同 `TimeMoveHost`）。
  */
  const [askingDrop, setAskingDrop] = useState<{ message: string; settle: (ok: boolean) => void } | null>(null);
  const askDropOf = useCallback(
    (message: string) =>
      new Promise<boolean>((settle) => {
        setAskingDrop((held) => {
          held?.settle(false);
          return { message, settle };
        });
      }),
    [],
  );
  const answerDrop = (ok: boolean) => {
    if (askingDrop === null) return;
    setAskingDrop(null);
    askingDrop.settle(ok);
  };
  /*
    「全部应用」里一次删好几章 / 好几个时间点只问一次（BATCHDELETE 第 0 步，`remote.gateMany`、`batchDeleteAsk.ts`）：一个应用里的确认框
    （~~`window.confirm`~~：108 章的名字和几段数排不下、也截不到图）。上一问还悬着又来一问：上一个结成「取消」（同 `askingDrop`）。
  */
  const [askingBatch, setAskingBatch] = useState<{ message: string; settle: (ok: boolean) => void } | null>(null);
  const askBatchOf = useCallback(
    (message: string) =>
      new Promise<boolean>((settle) => {
        setAskingBatch((held) => {
          held?.settle(false);
          return { message, settle };
        });
      }),
    [],
  );
  const answerBatch = (ok: boolean) => {
    if (askingBatch === null) return;
    setAskingBatch(null);
    askingBatch.settle(ok);
  };
  /**
   * 替 AI 按的那只手（`by === "ai"`，`decide_proposals`、全自动替身）碰上换字段表 / 节点模板：不替作者确认（合同 `aiHand`）。先把压着的那几笔推出去、等它们落定
   * （后端是对着盘上那一份算的），再问按现在的书会不会清掉值；会就回 `needs_author`（`aiDropWhy`），一笔不发。问不到就照样不带 `dropValues` 发——会清值的话
   * 后端 409，一格不清。
   */
  const aiDropRefusal = async (
    kind: "card_category.settings" | "story_line.settings",
    id: string,
    fields: FieldDef[],
  ): Promise<WriteRefusal | null> => {
    await session.settleWrites();
    const body = normalizeTemplate(fields);
    const answer = kind === "card_category.settings" ? await fetchCardCategoryFieldsImpact(id, body) : await fetchStoryLineFieldsImpact(id, body);
    if (!answer.ok || !dropsAny(answer.value)) return null;
    return { why: aiDropWhy(answer.value), wait: false, code: "needs_author" };
  };
  // ~~`const { chapter } = useChapter(); const focus = chapterFocus(chapter?.id ?? null);`~~——两样这一格都没读（2026-10-01 撤，
  // 焦点多了整本书那一种，留着一个没人读的旧写法只会让下一个人以为卡跟着章走）。
  // 页边提议卡读的是**正在说的那一条**的清单：由画它的那一格（`CollabTab`）递下来，不各自从焦点
  // 算、~~也不各自去会话上读那枚钉子~~（⑤-3d，理由写在那个 prop 上）。旧对话里没处理的提议不在
  // 这里——作者接受了这笔代价，由历史那一行上的小红点补。
  // 真的那一份书（看历史修改时各页换成撤掉之后那一份，卡和判定照旧对着真的，fix1）。
  const planWork = session.bookWork;
  const drafts = session.drafts;
  const registerLiveDeck = session.registerLiveDeck;
  const registerFallbackDeck = useCallback(
    (handle: LiveDeckHandle) => registerLiveDeck(handle, true),
    [registerLiveDeck],
  );

  /**
   * 「点开这一条，在正文上看」那条路。
   *
   * **上一版这是一个 prop**，由 `WriteSurface` 算好递进来；后来这一格上了三个页面，
   * 计划页和世界观页上没有一块正文可言，那条线就断了，于是改成在这里从 session 上取。
   * 那条理由今天不成立了——右栏那一格 2026-09-09 撤掉，这个组件只剩页边提议卡一个
   * 落点，而页边就长在正文里。**改回 prop 还是不划算**：`itemId` 本来就存在 session 上
   * （`ChangePreviewTarget`），两个动作也本来就是 session 上那两条，改回去等于为了同一
   * 份数据，从 `WriteSurface` 起穿过 `MarginPanel` 再长一条三层的线出来。
   *
   * **那道换章的闸留着。** `itemId` 只在预览挂的确实是眼前这一章时才交出去：清单是
   * 按脉络（也就是按章）拉的，别的章那一条的 id 拿到这一份清单里对不上任何一行，
   * 交出去只会让面板去找一条它没有的条目。session 上那个「预览换章就熄掉」的 effect
   * 会把这种状态清掉，但它是 effect——真正落定之前有一帧两者是对不上的，那一帧也不
   * 该把别的章的选择摆到这一份清单上。
   */
  /*
    ~~那道换章的闸~~ 撤了（L4）。它上一版是这么写的：`itemId` 只在预览挂的确实是眼前
    这一章时才交出去，因为「别的章那一条的 id 拿到这一份清单里对不上任何一行」。

    撤的理由：亮着的那一条现在不一定挂在某一章上——改章名不必选中哪一章，新添一章那
    一章还不存在，拆 / 合跨着两章。拿 `chapter?.id` 去比，这几类点亮之后卡上那一格当场
    就熄了，而主界面上影子还画着。

    它挡的那件事本身没有丢：`itemId` 对不上这份清单里任何一行时，没有一张卡会亮
    （每张卡自己比 `actions.preview.itemId === item.id`）——那道闸挡的本来就只是这个。
  */
  const preview: ChangePreview = {
    itemId: session.liveTarget?.itemId ?? null,
    toggle: session.toggleChangePreview,
    // 已处理的卡 ↗：进 live 看它当时的改动（作者 10-29）。
    recall: session.recallChange,
    recalled: session.liveRecalled !== null,
    // 已采纳、照记录画不出来的那几类在内存里撤掉再画（fix1）：撤的是真的那一份书，撤完照同一份 `workTextOf` 判（草稿不带：撤掉的那几章拿草稿一盖就不是撤掉之后的样子）。
    revert: { book: session.bookWork, textOf: (book: Work) => workTextOf(book, {}, session.globalLock) },
    /*
      面板自己收摊（采纳走到终点、亮着的那一条不再待处理）走 `releasePreview`，**不是**横幅上
      那颗「退出预览」：live 预览开着时处理过的那一条留在原位（作者 2026-09-23），普通模式下
      照旧熄掉。
    */
    clear: session.releasePreview,
  };

  const globalLock = session.globalLock;
  /*
    「改分类的设置」「改故事线的设置」卡上那一句「采纳后 会清掉 …」按现在的书现算（EXP-BATCH4 P2，`settingsDropImpact.ts`）：判定那一层读到哪一条就问哪一条，
    按这一份书（`planWork`）认，书一变就重问；问回来加一（`dropImpactsVersion`），卡面跟着重算。~~照提议那一刻的 `base.impact`~~：作者提议之后填的值卡上不提。
  */
  const dropImpacts = useMemo(() => settingsDropImpacts(), []);
  const dropImpactsVersion = useSyncExternalStore(dropImpacts.subscribe, dropImpacts.version);
  const work = useMemo<WorkText>(
    () => workTextOf(planWork, drafts, globalLock, (kind, id, fields) => dropImpacts.read(kind, id, fields, planWork)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 问回来那一下（`dropImpactsVersion`）也要重算
    [planWork, drafts, globalLock, dropImpacts, dropImpactsVersion],
  );

  // 撤回判定（与采纳记录）要看的整张表（`undoWorkOf`）。章正文就是上面那一份——屏幕上的字，含还没存下去的草稿。
  const undoWork = useMemo<UndoWork>(() => undoWorkOf(planWork, work.chapters), [work, planWork]);

  // 和 `CollabTab` 同一道校验：服务端不校验这个 id，一个已删的时间点不会报错，只会
  // 让下面那句落差提醒指着一个不存在的时刻。
  const nowTimeId = useMemo(
    () => liveNowTimeId(planWork.timeNodes, session.nowTimeId),
    [planWork.timeNodes, session.nowTimeId],
  );

  const timePoint = useMemo<ChangeListPanelProps["timePoint"]>(() => {
    const cardOverrides: Record<string, string> = {};
    if (nowTimeId !== null) {
      planWork.concepts.forEach((card) => {
        const own = card.snapshots[nowTimeId];
        if (own !== undefined) cardOverrides[cardDescriptionKey("concept", card.id)] = own;
      });
      planWork.relations.forEach((card) => {
        const own = card.snapshots[nowTimeId];
        if (own !== undefined) cardOverrides[cardDescriptionKey("relation", card.id)] = own;
      });
    }
    return {
      // 只收**这一刻自己那一份**：`snapshots` 里没有这个键就是「这一刻沿用初始的」，
      // 沿用的时候屏幕上和初始是同一份，没有落差可说。
      cardOverrides,
      now: nowTimeId === null ? null : { id: nowTimeId, title: timeTitle(planWork, nowTimeId) },
      // 和上面的 `lookupTimePointTitle` 同一个查法、同一条理由：查不到就回 `null`，
      // **不回 id 本身**。回 id 的话面板上会出现一行看着正常、但指不到东西的字。
      titleOf: (timeId) =>
        planWork.timeNodes.find((item) => item.id === timeId && item.kind === "point")?.title ??
        null,
    };
  }, [planWork, nowTimeId]);

  /**
   * 「排在谁后面」换算成槽号。`time.point.add` 与 `time.point.move` 共用这一处
   * ——**换算本身只有 `model.ts` 的 `positionAfter` 一份**，这里是它在采纳这条路
   * 上的唯一调用点。
   *
   * **落点已经不在了怎么办：两条路里选了 (b)「这一条压根就不该是 `ready`」**，
   * 而不是 (a)「作者按下采纳的那一刻看见一句话」。理由是这两处问的其实是同一个
   * 谓词，而 (b) 那一头的门已经在了：
   *
   * - 判定那一层是 `changeList.ts` 的 `landingExists`：`parent_id` 那条还在，且
   *   `after_id` 那条**真的在那一层**。`assessTimePointAdd` 与 `assessTimePointMove`
   *   都拿它当门，过不去就判 `missing`，屏幕上是「目标已经找不到」，**采纳按钮
   *   根本不亮**。
   * - 这一层是 `positionAfter`：`after_id` 不在 `parent_id` 那组兄弟里就回 `null`。
   *
   * 两处读的还是**同一次渲染的同一棵 `planWork`**（上面那个 `work` 是它 `useMemo`
   * 出来的，这个闭包也是它），所以「判成 `ready`」蕴含「算得出槽号」。选 (b) 是
   * 因为 (a) 要到采纳的那一刻才说话，而作者早在按钮亮起之前就该被告知；更要紧的
   * 是 (a) 会留着一条「按钮亮着、按下去没反应」的路，(b) 把那条路堵死。
   *
   * 那为什么还留这一句：`positionAfter` 的返回类型是 `number | null`，得收。
   * **收的方式不是静默 `return`**——那正是「作者点了采纳，什么都没发生」：屏幕上
   * 一个字不变，他只会以为自己没点中。这里抛。走到这一句就说明上面那条不变量断
   * 了；断了的不变量要喊出来，不许闷声吞掉，也不许夹一个位置出来凑。`adoptTogether`
   * 那一串会因此停在这一条上——方向是对的一侧：不变量既然断了，后面几条更不该照着
   * 一棵已经读错了的树接着写。
   *
   * 咬住这条不变量的是 `agent/change-apply.test.tsx` 里那条
   * 「判定说 ready，这一层就一定算得出槽号」：把 `landingExists` 那道门从
   * `assessTimePointAdd` 里删掉，它就红。
   */
  const slotFor = (parentId: string | null, afterId: string | null): number => {
    const slot = positionAfter(planWork.timeNodes, parentId, afterId);
    if (slot === null) {
      throw new Error(
        `落点已经不在了（上级 ${parentId ?? "顶层"}、排在 ${afterId ?? "最前"} 后面）：` +
          "判定那一层的 landingExists 本该先把这一条判成「目标已经找不到」。",
      );
    }
    return slot;
  };

  /**
   * 计划树那一族的同一件事，同一条不变量（见上面 `slotFor` 那一整段）。
   *
   * 分成两个函数而不是一个带 `lineId?` 的：一层由**脉络 + 上级**两件事说定，脉络那一格
   * 不是可选的。写成可选的话，漏给一次不会有任何东西报错，只会把别根脉络的顶层算进
   * 同一组，槽号于是指到另一根脉络里去。
   *
   * 把它判成「落不下去」的那道门是 `planLandingExists`（`changeList.ts`），**不是**
   * 时间轴那个 `landingExists`。
   */
  const planSlotFor = (
    lineId: string,
    parentId: string | null,
    afterId: string | null,
  ): number => {
    const slot = planPositionAfter(planWork.nodes, lineId, parentId, afterId);
    if (slot === null) {
      throw new Error(
        `落点已经不在了（脉络 ${lineId}、上级 ${parentId ?? "顶层"}、` +
          `排在 ${afterId ?? "最前"} 后面）：` +
          "判定那一层的 planLandingExists 本该先把这一条判成「目标已经找不到」。",
      );
    }
    return slot;
  };

  /**
   * 稿子那一族的同一件事，同一条不变量（见上面 `slotFor` 那一整段）。
   *
   * **章那一组严格按卷分**，所以换出来的是**卷内槽号**——`Chapter.position` 每卷从 0 重新
   * 数，后端 `POST /chapters` 收的也是这一个。拿全书顺序去数，一本有两卷的书上这两个数不
   * 一样，新章会落到本卷的另一个位置上，而且不报错。
   *
   * 把它判成「落不下去」的那道门是 `assessChapterAdd`（查卷在不在、`afterId` 在不在这一卷
   * 那一组里），**不是**时间轴那个 `landingExists`。
   */
  const chapterSlotFor = (
    volumeId: string | null,
    afterId: string | null,
  ): number => {
    const slot = chapterPositionAfter(planWork.chapters, volumeId, afterId);
    if (slot === null) {
      throw new Error(
        `落点已经不在了（卷 ${volumeId ?? "卷外"}、排在 ${afterId ?? "最前"} 后面）：` +
          "判定那一层的 assessChapterAdd 本该先把这一条判成「目标已经找不到」。",
      );
    }
    return slot;
  };

  /** 参考资料那一组：**全书一组**，按 `position` 排，没有分组这一维。同上那条不变量。 */
  const materialSlotFor = (afterId: string | null): number => {
    const slot = positionAfterByPosition(planWork.materials, afterId);
    if (slot === null) {
      throw new Error(
        `落点已经不在了（排在 ${afterId ?? "最前"} 后面）：` +
          "判定那一层的 assessMaterialAdd 本该先把这一条判成「目标已经找不到」。",
      );
    }
    return slot;
  };

  /**
   * 节拍那一组：**一组就是一章**，按 `position` 排。同上那条不变量；判成「落不下去」的那道门是
   * `assessBeatAdd`（章不在、`afterId` 不在本章）。
   */
  const beatSlotFor = (chapterId: string, afterId: string | null): number => {
    const beats = planWork.chapters.find((one) => one.id === chapterId)?.beats;
    const slot = beats === undefined ? null : positionAfterByPosition(beats, afterId);
    if (slot === null) {
      throw new Error(
        `落点已经不在了（章 ${chapterId}、排在 ${afterId ?? "最前"} 后面）：` +
          "判定那一层的 assessBeatAdd 本该先把这一条判成「目标已经找不到」。",
      );
    }
    return slot;
  };

  /**
   * payload 里的范围是**两个数**，写入口收的是**一个对象**（`BeatBody` / `BeatPatch` 的
   * `range: {start, end} | null`）。这一道转换只在这一层做，采纳与撤回共用。
   *
   * 转漏了请求体里就没有 `range` 这一格：新添节拍那一笔服务端照缺省建一个「还没定范围」的
   * 节拍，而且不报错——作品上多了一个节拍，范围却不是提议里那一段。
   */
  const beatRangeOf = (
    rangeStart: number | null,
    rangeEnd: number | null,
  ): { start: number; end: number } | null =>
    rangeStart === null || rangeEnd === null ? null : { start: rangeStart, end: rangeEnd };

  /**
   * 挪章那一笔要发的**目标组完整的新顺序**（`PUT /chapters/{id}/location` 的 `orderedSiblingIds`）：
   * 目标卷那一组现在的顺序**去掉它**、插在 `afterId` 后面。采纳与撤回共用。
   *
   * 从**当前作品**现拼，不从提议里抄：提议那一刻的 `base.siblings` 是原来那一组、而且是那一刻的，
   * 只发挪动的那一章更是过不了服务端「完整的一组」那道校验。
   *
   * 槽号的算术只有 `model.ts` 那一份（`chapterPositionAfter`），喂的是**去掉它之后**的章表：同组里
   * 往后挪，拿含它的那一组去数会多数一格。落不下去同上面那条不变量——判定层 `assessChapterMove`
   * 本该先判「目标已经找不到」，走到这里就抛。
   */
  const chapterOrderFor = (
    chapterId: string,
    volumeId: string | null,
    afterId: string | null,
  ): string[] => {
    const rest = planWork.chapters.filter((one) => one.id !== chapterId);
    const slot =
      rest.length === planWork.chapters.length
        ? null
        : chapterPositionAfter(rest, volumeId, afterId);
    if (slot === null) {
      throw new Error(
        `落点已经不在了（章 ${chapterId}、卷 ${volumeId ?? "卷外"}、排在 ${afterId ?? "最前"} 后面）：` +
          "判定那一层的 assessChapterMove 本该先把这一条判成「目标已经找不到」。",
      );
    }
    const order = chapterSiblings(rest, volumeId).map((one) => one.id);
    order.splice(slot, 0, chapterId);
    return order;
  };

  /**
   * 挪节拍那一笔要发的**本章全部节拍的新顺序**（`PUT /chapters/{id}/beats/order` 的 `beatIds`）：
   * 本章现在的顺序去掉它、插在 `afterId` 后面。理由与上面 `chapterOrderFor` 一字不差——服务端
   * `reorder_beats` 要的是恰好本章全部节拍，提议之后添过、删过的节拍只有当前作品上才有。
   */
  const beatOrderFor = (
    chapterId: string,
    beatId: string,
    afterId: string | null,
  ): string[] => {
    const beats = planWork.chapters.find((one) => one.id === chapterId)?.beats ?? [];
    const rest = beats.filter((one) => one.id !== beatId);
    const slot = rest.length === beats.length ? null : positionAfterByPosition(rest, afterId);
    if (slot === null) {
      throw new Error(
        `落点已经不在了（章 ${chapterId}、节拍 ${beatId}、排在 ${afterId ?? "最前"} 后面）：` +
          "判定那一层的 assessBeatMove 本该先把这一条判成「目标已经找不到」。",
      );
    }
    const order = [...rest].sort((a, b) => a.position - b.position).map((one) => one.id);
    order.splice(slot, 0, beatId);
    return order;
  };

  /**
   * 挪线 / 挪卷那一笔要发的**全书那一组的新顺序**（`PUT /story-lines/order` 的 `lineIds`、`PUT /volumes/order` 的
   * `volumeIds`）：现在的顺序去掉它、插在 `afterId` 后面（提议卡 fe-newkinds）。理由同 `beatOrderFor`——服务端 `_set_order` 要
   * 每一行恰好一次，提议之后添过、删过的只有当前作品上才有。
   *
   * 和上面两个不同，落不下去**回 `null`、不抛**：采纳（`assessOwnerMove` 判过）和撤回（`undoOrder` 判过成员没变）两条路都先
   * 判了，走到这里还落不下，是判定之后那一刻刚被删掉——`applyToWork` 回 `false`，一个请求都不发。
   */
  const orderAfter = (
    rows: readonly { id: string; position: number }[],
    id: string,
    afterId: string | null,
  ): string[] | null => {
    const rest = rows.filter((one) => one.id !== id);
    const slot = rest.length === rows.length ? null : positionAfterByPosition(rest, afterId);
    if (slot === null) return null;
    const order = [...rest].sort((a, b) => a.position - b.position).map((one) => one.id);
    order.splice(slot, 0, id);
    return order;
  };

  /**
   * 新建（或照原样建回）一个分类之后这一类的整份先后（D）：这一类现在那一组按清单的先后，把它插在 `afterId` 后面（`null` = 最前）、或者插回第
   * `position` 格。落点那一个分类已经不在、槽号插不进去回 `null`，同 `orderAfter`：判定那一层判过，走到这里是判定之后那一刻刚被删掉。
   */
  const categoryOrderWith = (
    categories: readonly CardCategory[],
    kind: CardCategory["kind"],
    id: string,
    at: { afterId: string | null } | { position: number },
  ): string[] | null => {
    const order = categories
      .filter((one) => one.kind === kind && one.id !== id)
      .sort((a, b) => a.position - b.position)
      .map((one) => one.id);
    let slot: number;
    if ("position" in at) slot = at.position;
    else if (at.afterId === null) slot = 0;
    else {
      const index = order.indexOf(at.afterId);
      if (index < 0) return null;
      slot = index + 1;
    }
    if (slot > order.length) return null;
    order.splice(slot, 0, id);
    return order;
  };

  if (threadId === null) {
    // 和 `CollabThread` 那一格同一句话、同一个长相：两格钉的是同一个焦点，焦点没有
    // 的时候说两种话，作者会以为其中一格出了别的毛病。
    return (
      <div className="rounded-xl border border-(color:--c-e1d8ce) bg-(color:--c-f7f4ef) px-3 py-2.5">
        <p className="text-[13px] font-medium text-(color:--c-3f4844)">还没有落在哪一章上</p>
        <p className="mt-1 text-[12px] leading-5 text-(color:--c-81766d)">
          把光标放进正文，这一格才知道要看哪一根脉络的提议。
        </p>
      </div>
    );
  }

  return (
    <>
    <ChangeListPanel
      threadId={threadId}
      manage={manage}
      onlyItemId={onlyItemId}
      sameSpot={sameSpot}
      deckOnly={deckOnly}
      summaryOf={summaryOf}
      sameSpotOf={sameSpotOf}
      summaryHeaderOnly={summaryHeaderOnly}
      work={work}
      undoWork={undoWork}
      // 集内的先后照协作栏里卡片的先后排（`proposalsInCardOrder`），名次跟着报给 live 那一队。
      cardOrder={session.cardOrder}
      // 「这一条读到了、落点是这个」——live 那一队的另一半（L10）。
      onLocated={session.noteProposalLocated}
      // 「这一条已经有结论了」——进和出要成一对，理由写在那个 prop 上（L11）。
      onSettled={session.noteProposalSettled}
      // 「这一条正在落定」开始 / 结束：会话据此不认那一拍报上来的「定位不住」（胶囊不闪成失败，按钮照样转圈）。
      onSettling={session.noteLiveSettling}
      // 胶囊上批阅光标停着的那一条，用的就是这里登记上来的入口（`decideCard`）。`LiveDeckHost` 那一份是兜底。
      liveDeck={deckOnly ? registerFallbackDeck : session.registerLiveDeck}
      // 卡上按「应用」「放弃」：照胶囊 ✓ ✕ 那样记下之后跳下一条待处理的（作者 2026-10-11：「行为不一致」）。规矩在会话那一层。
      onCardDecided={session.liveCardDecided}
      onCardTogether={session.liveCardTogether}
      // ~~已处理的卡上「在主界面看」（`session.openLiveAt`）~~：作者 2026-09-23 不再让已处理的卡进 live，点它只在侧栏里滚到它。
      /*
        「继续抽卡」（~~「在此基础上继续修改」~~，作者 2026-10-11；L7）：卡上写的那句话（没写就是替作者说的那一句）进对话，并且带上「基于哪一条」。

        和隔壁 `onAskAgain` 差的就是那一格 `derivedFromItemId`——「重出」是让 AI 照新
        原文再提一次，没有上下版关系；这一个是作者按着这一版说「再收一点」，出来的那
        几条要认得回来。两条路共用一条 `askAgainAt`，因为送话进对话的口子只有那一个。
      */
      /*
        气泡顶上「卡片：<标题>」那一条引用块（作者 10-11）：卡上、胶囊上、多选逐条、「使用新版重做」都经这一条发，在这里一处带上。
        标题是那张提议卡头上显示的那个（面板报上来的 `LiveFace.title`）；面板还没报过这一条（读不到）就不带引用，这一轮照发。
      */
      onRefine={(itemId, text, knownVersionIds) => {
        const title = session.proposalTitle(itemId);
        // 点的那一刻这一家已经有哪几版：卡组那一页「正在生成」认得出抽出来的新那一版（单子 order-fe-reroll-version-deck 第 4 条）。
        session.askAgainAt(
          {
            threadId,
            text,
            derivedFromItemId: itemId,
            direction: null,
            quote: title === null ? null : cardQuote(itemId, title),
          },
          { knownVersionIds },
        );
      }}
      versions={versionDeckState}
      onRevealItem={revealItem}
      timePoint={timePoint}
      applyToWork={async (apply: UndoApply, echo: ApplyEcho, by: AdoptBy = "author") => {
        // 这里调到的打字那几格一律传 `"rollback"`（EXP-BATCH2 单 4 · M2）：D-3 的「存不上留在屏幕上、等重试」只给作者亲手打的字。采纳 / 撤回
        // 存不上要退回去——卡上说的是「这一条没有写进作品」，留在屏幕上、过一会儿又自己重试存进去，作品里有了、清单上还是待处理。
        // 三条路都走 `session.*`，一条都不许绕过它直接调 `writes.ts`（规格 §6.7）：
        // 绕过去写的那一笔不进乐观链，屏幕上的字和链手上的已确认值就分了叉。
        //
        // 回的是 `Promise<boolean>`：只有 `cardExistence` 那一支真的会等——它要
        // 先问一句「改完之后有几份版本落在登场区间外」，作者可能在那道门上按取消。
        // 其余各支立刻 `true`，没有等待可言。
        //
        // fe-frozen 起还可能回 `WriteRefusal`：会话那一层看见某个条件、一笔都没往链上放（这一章冻着、那一条已经不在了……），
        // 各支把它原样交回去（`session.x(...) ?? true`），**不许吞掉再回 `true`**——链上挂着别的一笔时，面板会拿那一笔的落定当
        // 这一条写成了。
        //
        // BU-F：写进去之后才知道的东西经 `echo` 交回面板（新增类建出来的 id、复原的结局）。
        // ~~删除类的墓碑 id：面板给了 `echo.tombstone` 才要墓碑（`tombstoneWrite()`）——采纳的删除要，撤回一条「新增」时的删除不要~~：
        // 要墓碑的只有采纳那七类带墓碑的删除，那七类搬到了后端（采纳搬到后端第 1 批，`adoptRemote.ts`），后端删的时候自己要墓碑。
        // 这一层剩下的删除只有撤回「新增」那一路，一律不要墓碑。
        if (apply.to === "chapter") {
          // 提议知道改在哪儿（插在第几段后面、换掉了哪几段、锚点那一处、末尾追加；撤回是采纳时写进去的那一截换回去）就一起交上去（EXP-BATCH17
          // 「单 36 补」）：插在第 N 段后面的归第 N 段所在的节拍，换掉的那几段在哪个节拍里、换进来的就留在哪个节拍里（`shiftBeatRangesAtEdits`）。
          // ~~只交改完的整章、走掐头去尾比~~：A 最后一段后面插的一段归了 B（exp 复现）。
          return session.setDraftText(apply.chapterId, apply.text, apply.edits, apply.edits === undefined ? undefined : "located") ?? true;
        }
        if (apply.to === "node") {
          session.updateNode(apply.nodeId, { body: apply.body }, "rollback");
          return true;
        }
        // 落点跟着 **agent 说的那一刻**走：`apply.at` 是 `null` 就写初始那一份，
        // 否则写那一刻自己的那一份（`session.tsx` 的 `writeCardText` 第三个参数）。
        //
        // **仍然不许改成「写作者现在停着的那一刻」。** 那条道理一个字没变，而且现在
        // 更要紧：`at` 落地之后这一行看着像是可以顺手接上 `nowTimeId` 了，但作者站在
        // 哪一刻是他自己在读稿，agent 没说过要往那儿写——照他站的地方写，就是替 agent
        // 决定它没说过的事，而且会**悄悄**写到另一份描述上。两者对不上时的落差已经在
        // 面板上说出来了，作者看得见，由他决定采不采纳。
        if (apply.to === "card") {
          session.writeCardText(apply.cardKind, apply.id, apply.at, apply.description, "rollback");
          return true;
        }
        // 撤回才有的两支。卡片描述写的那一刻原来没有自己的版本：撤回就删掉那一份快照（D44），走作者自己在卡上删
        // 某一刻版本的同一条路。删除三类的撤回交给复原接口，一个事务放回去（D55），结局经 `echo.restored` 交回。
        if (apply.to === "cardSnapshotRemove") {
          session.clearCardVersion(apply.cardKind, apply.id, apply.at);
          return true;
        }
        if (apply.to === "restoreRemoved") {
          session.restoreRemoved(apply.itemId, (outcome) => echo.restored?.(outcome));
          return true;
        }
        // 拆 / 合那几类的撤回（提议卡 S7）：交给 `restore-structure`，结局同样经 `echo.restored` 交回。
        if (apply.to === "restoreStructure") {
          // 参与的那几章已经在另一笔拆 / 合里：不开这一笔，「没写」原样往上交（fe-frozen2 B）。
          return session.restoreStructure(apply.itemId, apply.after, (outcome) => echo.restored?.(outcome)) ?? true;
        }

        // 结构族那五条，走的还是 `session.*`——理由和上面三条一模一样。
        // **`afterId` → 槽号的换算只有 `model.ts` 的 `positionAfter` 一处**：
        // `session.insertTimeNode` / `relocateTimeNode` 收的是位置数字，判定层与面板
        // 全程只认「排在谁后面」，换算在这一层做一次。
        if (apply.to === "timePointEdit") {
          session.updateTimeNode(apply.id, apply.patch, "rollback");
          return true;
        }
        // 撤回「新增时刻」（~~采纳「删时刻」带墓碑~~：搬到后端了，见上）。
        if (apply.to === "timePointRemove") {
          return session.deleteTimeNode(apply.id) ?? true;
        }
        // 落点二：从变更清单采纳 agent 提的那一笔。**和作者自己去点卡片上那颗
        // 「登场时间」是同一道门**（`ExistenceHost`）——两条路的后果一模一样，
        // 不该只有一条路上有话说。
        //
        // `apply.patch` 可能只带一头（`changeList.ts` 的 `cardExistence`），另一
        // 头由门里的 `resolveExistenceRange` 从当前卡上补；那不是可有可无的补全，
        // 见 `cardExistence.ts` 里为什么。
        //
        // 作者在门上按取消 → 回 `false` → 采纳链当场停下（`ChangeListPanel` 的
        // `adopt`）。
        if (apply.to === "cardExistence") {
          return await existenceGate(apply.cardKind, apply.id, apply.patch);
        }
        if (apply.to === "timePointMove") {
          // 「落点还在不在」不在这一层判——见 `slotFor` 的注释：那道门在判定那一层，
          // 这一层要么算得出槽号，要么不变量已经断了。
          //
          // 挪之前先过问颠倒那道门（`TimeMoveHost`，同作者自己在时间轴上拖）：会让卡的在场区间颠倒的，作者在按就弹框，取消回 `false`（采纳链当场
          // 停下、条目留待处理）；替 AI 按的那只手（`by === "ai"`）不替作者确认，回带 `needs_author` 的拒绝，一笔不发（合同 `timeMove.aiHand`）。
          //
          // 撤回那一次挪（`apply.swapped` 是采纳记录里记下的当场对调了的那几张）：问出来会颠倒的正好是这几张就不弹框、照它带确认（CONTROL 11-05）。
          // 采纳那一下挪成以后对调了哪几张，交回面板记进采纳记录（`echo.swapped`）。
          return await timeMoveGate(
            { id: apply.id, parentId: apply.parentId, position: slotFor(apply.parentId, apply.afterId) },
            by,
            {
              ...(apply.swapped === undefined ? {} : { swapped: apply.swapped }),
              ...(echo.swapped === undefined ? {} : { onSwapped: echo.swapped }),
            },
          );
        }
        // 新建再补内容：`insertTimeNode` 同步给回新 id（`session.tsx`），所以标题和
        // 描述能立刻写上去，不用等一轮往返。
        //
        // **id 递下去、不让它现铸**，同下面 `planNodeAdd` 那一段（理由写在那里）。
        // 差别只有一处：时刻这条的 `apply.id` 可空，`null` 时 `insertTimeNode` 照旧
        // 自己铸——所以往下写标题用的是 `created`，不是 `apply.id`。
        if (apply.to === "timePointAdd") {
          const created = session.insertTimeNode(
            "point",
            apply.parentId,
            slotFor(apply.parentId, apply.afterId),
            apply.id,
          );
          session.updateTimeNode(created, {
            title: apply.title,
            description: apply.description,
          }, "rollback");
          echo.created?.(created);
          return true;
        }

        // 计划树那三条。
        //
        // **id 是判定层递下来的那个**（`apply.id`），不让 `insertPlanNode` 现铸一个：
        // 同一轮里 agent 常常接着提「把刚才那个节点的正文改成…」，那一条指名道姓就是
        // 提议里铸好的那个 ULID。这一层另铸一个，第二条提议会落到一个不存在的节点上，
        // 而且是安静地落空——采纳链不报错，屏幕上只是少了一次改动。
        if (apply.to === "planNodeAdd") {
          // 字段值（C2 B 步）：提议带了就随建节点那一笔一起发（第 6 个参数，`POST /plan-nodes` 的 `fieldValues`）；没带就和从前一样。
          const created = session.insertPlanNode(
            apply.lineId,
            apply.parentId,
            planSlotFor(apply.lineId, apply.parentId, apply.afterId),
            apply.id,
            undefined,
            apply.values,
          );
          session.updateNode(created, { title: apply.title, body: apply.body }, "rollback");
          echo.created?.(created);
          return true;
        }
        if (apply.to === "planNodeRemove") {
          // **走 `deletePlanNode`，不自己发 DELETE。** 它先 `queue.flush()`：这棵子树上
          // 可能还压着没发出去的标题 / 正文编辑，不先发就成了「先删后写」，那一笔回来
          // 是 404——顺序不对，不是内容不对。撤回「新增节点」走它（~~采纳「删节点」带墓碑~~：搬到后端了）。
          return session.deletePlanNode(apply.id) ?? true;
        }
        if (apply.to === "planNodeMove") {
          /*
            挪节点连同整棵子树（作者 10-07：缩进、提级、挪到别的上级或别的线）：三格原样交给 `movePlanNode`（`POST /plan-nodes/{id}/move`，
            大纲上拖动、缩进、提级走的同一条）。~~同层换先后走 `reorderPlanNode`、落点那一层取它现在的线和上级~~：老提议那一种判定层已经把
            它现在那条线、那个上级填进 `apply` 了，这一层不再分两种。撤回挪回原处也走这一支。

            **线那一格照 `apply` 发，不许换成它现在那条线**：跨线挪动那一条要的就是换线，发成原来那条线，服务端照样成功、节点只在原线上
            换了个位置——一声不响。挪不了（会话那一层看见目标不成立）一笔不写，「没写」原样往上交。
          */
          return (
            session.movePlanNode(apply.id, { lineId: apply.lineId, parentId: apply.parentId, afterId: apply.afterId }) ?? true
          );
        }
        /*
          改计划节点的标题 / 对应时间（`plan.node.fields`，作者 10-07）。走 `updateNode`——大纲和详情栏里作者自己改标题、选时间走的那一条，
          `patch` 原样递（只含要改的那一格；`timePointId: null` 是清掉）。撤回写回采纳记录的 `before`，走的也是这一支。
        */
        if (apply.to === "planNodeFields") {
          if (!planWork.nodes.some((node) => node.id === apply.id)) {
            return { why: "这条计划节点已经不在了", wait: false };
          }
          /*
            字段值那一格（C2 B 步，`set_fields`）走 `setNodeFieldValues`——作者在节点详情里改值走的那一条（只改给了的几格、空值清掉、按线的模板
            校验）；`values` 原样递（就是 payload，采纳记录的 `after` 要和它逐字相等）。会话那一层看见那几格不在模板里、选项外的值，一笔不写、
            交回为什么，原样往上交（不许吞成 `true`）。标题 / 时间那两格照旧 `updateNode`。
          */
          const { values, ...cells } = apply.patch;
          if (values !== undefined) {
            const refused = session.setNodeFieldValues(apply.id, values);
            if (refused !== undefined) return refused;
          }
          if (Object.keys(cells).length > 0) session.updateNode(apply.id, cells, "rollback");
          return true;
        }

        // 稿子那一族。**走 `session.renameChapter`，不自己发 `PATCH`**（规格 §6.7）：
        // 它那一头有一道闸（章不在就不写）、走的是合并器（改名是打字，一个字一次 PATCH
        // 是三十次写入），还会再规整一次标题——payload 里那个已经是规整过的，所以那一次
        // 是空操作，写进去的字和 payload 一字不差。
        if (apply.to === "chapterRename") {
          return session.renameChapter(apply.chapterId, apply.title, "rollback") ?? true;
        }
        // 改参考资料。**`apply.patch` 原样递下去，不补全另一个键**：它就是 `payload.after`，
        // 而后端采纳绑定比的是 `application["after"] == payload["after"]`，补全那一笔当场
        // 422。`updateMaterial` 收的正是一份补丁（没给的键不写），两处的语义本来就对得上。
        if (apply.to === "materialEdit") {
          session.updateMaterial(apply.materialId, apply.patch, "rollback");
          return true;
        }
        /*
          改设定卡的几格（`card.fields`，作者 10-06）。**照原样写，不走 `changeCardCategory`**：那一条按规矩套模板，而提议里的正文后端
          记提议时已经套好了（`patch.description`，同一条里），再套一遍就成了两次。分类、值走卡片那一槽（落定后读回分类清单——后端自动加 /
          删分类），正文写「最初那一份」。撤回写回采纳记录的 `before`，走的也是这一支。
        */
        /*
          E 单（作者 10-15）多出来的几格，各走作者界面改那一格走的那一条：改名 `updateConcept({title})`（同卡上「设定标题」那一格，**旧名不进别名**——
          作者界面改名时也不放）；别名 `writeCardAliases`（同别名那一段，整份换，合并器那一条路）；两端 / 方向 `updateRelation({aId, bId, directed})`
          （后端 `PATCH /relations` 核两端在且不同）。撤回写回 `before`，同一支。

          卡已经不在了（判定之后、写之前那段空档里被删）：一笔不写，交回为什么——这几条写入回 `void`，往链上放一笔指着不存在的卡的 PATCH，404 是
          整条链的失败横条，面板还拿链上别人的落定当这一条写成了（同 `planNodeRefAdd` 那一支，fe-frozen）。
        */
        if (apply.to === "cardFields") {
          const { cardType, value, description, title, aliases, aId, bId, directed } = apply.patch;
          const cards: readonly { id: string }[] = apply.cardKind === "concept" ? planWork.concepts : planWork.relations;
          if (!cards.some((card) => card.id === apply.id)) return { why: "这张设定卡已经不在了", wait: false };
          if (apply.cardKind === "concept") {
            if (cardType !== undefined || title !== undefined) {
              session.updateConcept(apply.id, {
                ...(cardType === undefined ? {} : { type: cardType }),
                ...(title === undefined ? {} : { title }),
              });
            }
          } else if (cardType !== undefined || value !== undefined || aId !== undefined || bId !== undefined || directed !== undefined) {
            session.updateRelation(apply.id, {
              ...(cardType === undefined ? {} : { type: cardType }),
              ...(value === undefined ? {} : { value }),
              ...(aId === undefined ? {} : { aId }),
              ...(bId === undefined ? {} : { bId }),
              ...(directed === undefined ? {} : { directed }),
            });
          }
          if (aliases !== undefined) session.writeCardAliases(apply.cardKind, apply.id, [...aliases], "rollback");
          if (description !== undefined) session.writeCardText(apply.cardKind, apply.id, null, description, "rollback");
          return true;
        }
        /*
          ~~`session.deleteConcept(apply.id, tombstoneWrite())`~~：「删概念卡」只有采纳这一条路走它（撤回「新建设定卡」走的是 `cardRemove`），这一类
          搬到了后端（采纳搬到后端第 1 批）——卡上「应用」、AI、替身都调 `POST /change-items/adopt`，一笔都不经这里。还走到这里就是接线错了：
          一笔不写，交回为什么。
        */
        if (apply.to === "conceptRemove") {
          return { why: "删概念卡由后端采纳，这一层不写", wait: false };
        }
        /*
          改字段值（`card.field_values`，C2）：那几格从 `apply.at` 那一刻起写（`null` = 最初那一份），**跟着提议说的那一刻走**，理由同上面
          `card` 那一支。`values` 原样递下去——它就是 payload，采纳记录的 `after` 要和它逐字相等。
        */
        if (apply.to === "cardFieldValues") {
          session.writeCardFieldValues(apply.cardKind, apply.id, apply.at, apply.values);
          return true;
        }
        /*
          撤回一条「改字段值」：原来有自己一行的那几格写回去（`write`；最初那一份原来没填的那几格，写的是那一类的空值——最初那一份写空值
          就是删那一行），原来没有的那几格撤掉这一笔立的那一行（`unset`，回到接着用前面的，同作者在卡上撤掉某一刻自己那一格）。
        */
        if (apply.to === "cardFieldValuesRestore") {
          if (Object.keys(apply.write).length > 0) {
            session.writeCardFieldValues(apply.cardKind, apply.id, apply.at, apply.write);
          }
          if (apply.at !== null && apply.unset.length > 0) {
            session.clearCardFieldValues(apply.cardKind, apply.id, apply.at, apply.unset);
          }
          return true;
        }
        // 加进写作守则。**id 与来源都得给**：id 是后端提议那一刻铸好的（不给，服务端自己
        // 铸一个，和记录里那个对不上，撤回就找不到那一条）；`sourceChangeItemId` 指回这条
        // 变更条目，是「AI 提的这一条」和「作者自己写的那一条」唯一的分别。
        if (apply.to === "writingRuleAdd") {
          session.insertWritingRule(apply.text, {
            id: apply.ruleId,
            sourceChangeItemId: apply.sourceItemId,
            // 适用范围（作者 10-21 使用意见第 8 条）：照提议的建（全部是空的，请求体和从前一样）。
            scope: apply.scope,
          });
          return true;
        }
        // 撤回「加进写作守则」= 删掉它（§5.2）；F 单起采纳「写作守则删除」也走这一支。**不带墓碑**：守则没有墓碑那一套，撤回「写作守则
        // 删除」照采纳记录建回来（下面 `writingRuleRestore`），不靠墓碑。
        if (apply.to === "writingRuleRemove") {
          session.deleteWritingRule(apply.ruleId);
          return true;
        }
        /*
          写作守则改一格、撤回删守则、改书名（F 单）。改一格走守则页那一个写法（`updateWritingRule`），写完马上发出去：守则页上是失焦才发，
          这里没有失焦。撤回删守则照采纳记录六格建回来（同 id、同正文、同启用、同两个时刻、同来源）。改书名走顶栏那一个写法。
        */
        if (apply.to === "writingRuleEdit") {
          // 撤回那一路带着采纳之前的「改的时刻」，一起写回（见 `ChangeApply` 那一支）。
          session.updateWritingRule(apply.ruleId, apply.updatedAt === undefined ? apply.patch : { ...apply.patch, updatedAt: apply.updatedAt }, "rollback");
          session.flushWritingRuleWrites();
          return true;
        }
        if (apply.to === "writingRuleRestore") {
          session.insertWritingRule(apply.text, {
            id: apply.ruleId,
            sourceChangeItemId: apply.sourceChangeItemId,
            restore: { enabled: apply.enabled, createdAt: apply.createdAt, updatedAt: apply.updatedAt },
            scope: apply.scope,
          });
          return true;
        }
        if (apply.to === "workTitle") {
          session.setWorkTitle(apply.title);
          return true;
        }
        /*
         * 稿子那一族的两条「新添」。**id 一律用后端提议那一刻铸好的那个**
         * （`design.md §10`），这一层不重铸：另铸一个，后端采纳绑定当场 422；就算绕过去了，
         * 撤回也按记录里那个 id 去删，删的是一条根本不存在的东西。
         *
         * **`afterId` → 槽号的换算只在这一层做一次**，而且各走各的入口：章按卷分组
         * （`chapterSlotFor`），参考资料全书一组（`materialSlotFor`）。判定层与面板全程只认
         * 「排在谁后面」。
         */
        if (apply.to === "chapterAdd") {
          session.addChapter({
            id: apply.chapterId,
            volumeId: apply.volumeId,
            position: chapterSlotFor(apply.volumeId, apply.afterId),
            title: apply.title,
            text: apply.text,
            outline: apply.outline,
          });
          /*
           * **不叫 `echo.created`**：id 不是这一层铸的，`applicationOf` 那一支也不看
           * `receipt.createdId`（同 `writingRuleAdd`）。
           *
           * **也不把光标切过去**（§9.1 第 1 条）：作者可能正在别处写，采纳一条提议就把他
           * 从正在写的地方拉走，正是那一条明写着不要的。`session.addChapter` 因此不叫
           * `goToChapter`——那一下留在 `createChapter` 里，两条路分开就是为了这个。
           */
          return true;
        }
        if (apply.to === "materialAdd") {
          session.insertMaterial({
            id: apply.materialId,
            position: materialSlotFor(apply.afterId),
            title: apply.title,
            useWhen: apply.useWhen,
            body: apply.body,
          });
          return true;
        }
        /*
         * 新建设定卡（第 16 类）。**id 同上面两条「新添」**：后端提议那一刻铸好的，
         * 这一层不重铸。
         *
         * **没有 `afterId` → 槽号这一道**：设定卡没有作者可见的顺序（`Concept` 上没有
         * `position`，`POST /concepts` 也不收），所以这一支和上面两条差的正是那一道。
         *
         * **在场区间那两头要第二笔**：`POST /concepts` 只收 id / 标题 / 分类 / 描述，
         * 区间走 `PATCH /cards/concept/{id}/existence`。两头都没说（提议里一律是 `null`，
         * 那是「不设限」这个真值）就不发那一笔——发一笔把 `null` 写成 `null` 是一次空写，
         * 在写入链上它和一次真的收窄长得一模一样。
         *
         * **不走 `existenceGate`**，和采纳一条 `card.existence` 那一支正相反：那道门问的
         * 是「收窄之后有几份版本落到区间外」，而这张卡是这一刻刚建出来的，一份版本都还
         * 没有，那个数必然是 0。把一个永远答 0 的框摆给作者，是一次纯粹的打扰。
         *
         * **不切光标**（§9.1 第 1 条）：作者可能正在别处写，同 `chapterAdd` 那一支。
         */
        if (apply.to === "cardAdd") {
          // 不套模板：后端记提议时已经套好了（spec「模板怎么套」最后一条），提议里的正文原样写。
          // 字段值（C2）：提议带了最初那一份就随建卡那一笔一起发（`POST /concepts` 的 `fieldValues`）；没带就和从前一样。
          session.insertConcept(
            {
              id: apply.cardId,
              title: apply.title,
              type: apply.cardType,
              description: apply.description,
              ...(apply.values === undefined ? {} : { fieldValues: apply.values }),
            },
            { template: false },
          );
          if (apply.existsFrom !== null || apply.existsUntil !== null) {
            session.setCardExistence(apply.cardKind, apply.cardId, {
              existsFrom: apply.existsFrom,
              existsUntil: apply.existsUntil,
            });
          }
          return true;
        }
        /*
         * 撤回一条「新建设定卡」= 删掉它（§5.2）。**不带墓碑**，同 `writingRuleRemove` /
         * `materialRemove`：撤回一条「新增」以后没有人会去复原它。
         *
         * **也没有确认框**：`deleteConcept` 会连带删掉两端里有它的关系卡，而撤回判定
         * 那一层已经要求那份级联为空才给得出「撤回」那颗按钮（`assessUndo` 的 `cardAdd`
         * 那一支）——走到这里，要删的就只有这一张卡。
         */
        if (apply.to === "cardRemove") {
          session.deleteConcept(apply.cardId);
          return true;
        }
        /*
         * 删章（`ChangeApply.chapterRemove` 头上）。~~两条路，要不要墓碑就是分岔：面板只在采纳时给 `echo.tombstone`。**采纳一条「删章」**
         * 带墓碑，并且弹删章影响确认框（`confirmDeleteChapter`）……作者按取消 → `deleteChapter` 回 `false`、一个 `DELETE` 都不发~~——
         * 采纳那一条搬到了后端（采纳搬到后端第 1 批）：框照旧是那一个、那四个数照旧现算，挪到调后端之前问（`remote.gate`）。
         *
         * **撤回一条「新添一章」**（§5.2）：不带墓碑，**`ask` 写成恒 `true`**：撤回那条路已经问过作者
         * 一次了（`ChangeListPanel` 的 `UNDO_CONFIRM`），那个框在这里只是第二次打扰——而且它要报的那几个数
         * 在这一刻必然全是 0：撤回判定要求级联为空才给得出「撤回」那颗按钮。
         *
         * 两条都复用 `deleteChapter` 而不另写一条：级联对账那一套（`chapterCascadeMismatch`）只该有一份。
         */
        /*
          ~~采纳一条「删章」那一支（带墓碑、弹删章影响框 `confirmDeleteChapter`）~~：搬到了后端（采纳搬到后端第 1 批）——框挪到调后端之前问
          （`ChangeListPanel` 的 `remote.gate`，见下面 `remote` 那一格），删在后端做。剩下撤回「新添一章」这一支，不要墓碑，`ask` 恒 `true`（理由见上）。
        */
        if (apply.to === "chapterRemove") {
          // ~~`await …; return true;`~~：章已经不在时它回的「没写」被扔掉了（fe-frozen 清点表）。
          return await session.deleteChapter(apply.id, () => true);
        }
        if (apply.to === "materialRemove") {
          session.deleteMaterial(apply.materialId);
          return true;
        }
        /*
          参考资料挪 / 删的另外两支（H 单）。挪：`afterId` → 整串先后只在这一层算一次（同 `volumeMove`）。撤回删：照记录原样建回来（同 id、
          四格、同一格位置，走作者新建资料那一个写法）。
        */
        if (apply.to === "materialMove") {
          const order = orderAfter(planWork.materials, apply.materialId, apply.afterId);
          if (order === null) return false;
          session.reorderMaterials(order);
          return true;
        }
        if (apply.to === "materialRestore") {
          session.insertMaterial({
            id: apply.materialId,
            position: apply.position,
            title: apply.title,
            useWhen: apply.useWhen,
            body: apply.body,
          });
          return true;
        }
        /*
          改节拍的一格（H 单）：走作者在节拍上用的那三个写法，只写 `patch` 里那一格。改名要所在的章（`renameBeat` 按章找节拍），从作品里查。
        */
        if (apply.to === "beatFields") {
          const holder = planWork.chapters.find((chapter) => chapter.beats.some((beat) => beat.id === apply.beatId));
          if (holder === undefined) return false;
          const { title, color, tailFollowing } = apply.patch;
          if (title !== undefined) session.renameBeat(holder.id, apply.beatId, title, "rollback");
          if (color !== undefined) session.setBeatColor(apply.beatId, color);
          if (tailFollowing !== undefined) session.setBeatTailFollowing(apply.beatId, tailFollowing);
          return true;
        }
        /*
          时间轴分组（H 单）。新建同 `timePointAdd`（id 用提议铸的，建好再写名字和说明）；解散走作者在时间轴上点「解散」那一个写法；撤回
          解散在原处把分组建回来、里面那几个放回去。
        */
        if (apply.to === "timeFolderAdd") {
          const created = session.insertTimeNode("folder", apply.parentId, slotFor(apply.parentId, apply.afterId), apply.folderId);
          session.updateTimeNode(created, { title: apply.title, description: apply.description }, "rollback");
          return true;
        }
        if (apply.to === "timeFolderDissolve") {
          session.dissolveFolder(apply.folderId);
          return true;
        }
        if (apply.to === "timeFolderRegroup") {
          return (
            session.regroupTimeFolder({
              folderId: apply.folderId,
              parentId: apply.parentId,
              position: apply.position,
              title: apply.title,
              description: apply.description,
              childIds: apply.childIds,
            }) ?? true
          );
        }
        /*
         * 笔记那 8 类（G 单）。走作者在浮窗侧栏里用的那几个写法（`session` 的笔记那一片：乐观改本地、写入队列、失败回滚），不另发请求。
         * 新建两类的 id 用后端提议那一刻铸的（理由同 `materialAdd`）。都不切到笔记那里去：作者可能正在别处写（§9.1 第 1 条）。
         *
         * 会话那几个写法自己有闸（笔记 / 文件夹不在了、挪进自己底下就一笔不写），判定那一层已经先拦过；走到这里那几道闸不会落下。
         */
        if (apply.to === "noteAdd") {
          session.insertNote(apply.folderId, { id: apply.noteId, body: apply.body });
          return true;
        }
        if (apply.to === "noteRestore") {
          session.insertNote(apply.folderId, {
            id: apply.noteId,
            body: apply.body,
            createdAt: apply.createdAt,
            updatedAt: apply.updatedAt,
          });
          return true;
        }
        if (apply.to === "noteEdit") {
          // 撤回那一支带着原来的最后修改时间（`updatedAt`），照它写回去；采纳那一支不带，时间是现在。
          session.updateNote(apply.noteId, apply.body, apply.updatedAt, "rollback");
          return true;
        }
        if (apply.to === "noteMove") {
          session.moveNote(apply.noteId, apply.folderId);
          return true;
        }
        if (apply.to === "noteRemove") {
          session.deleteNote(apply.noteId);
          return true;
        }
        if (apply.to === "noteFolderAdd") {
          session.insertNoteFolder(apply.parentId, apply.title, apply.folderId);
          return true;
        }
        if (apply.to === "noteFolderRename") {
          session.renameNoteFolder(apply.folderId, apply.title);
          return true;
        }
        if (apply.to === "noteFolderMove") {
          session.moveNoteFolder(apply.folderId, apply.parentId);
          return true;
        }
        if (apply.to === "noteFolderRemove") {
          session.deleteNoteFolder(apply.folderId);
          return true;
        }
        /*
         * 节拍那两类（S4）。**id 用后端铸好的那个**（理由同上面两条「新添」）；**槽号按本章那一组
         * 换**（`beatSlotFor`）；**范围转成对象**（`beatRangeOf`）。三件事都只在这一层做一次。
         *
         * `insertBeat` 不替作者交棒、`setBeatRange` 走单个节拍那一条写——理由各写在
         * `session.tsx` 那两个实现头上。都不切光标：作者可能正在别处写（§9.1 第 1 条的同一个
         * 道理）。
         */
        if (apply.to === "beatAdd") {
          return (
            session.insertBeat({
              chapterId: apply.chapterId,
              id: apply.beatId,
              position: beatSlotFor(apply.chapterId, apply.afterId),
              title: apply.title,
              range: beatRangeOf(apply.rangeStart, apply.rangeEnd),
              color: apply.color,
              tailFollowing: apply.tailFollowing,
            }) ?? true
          );
        }
        if (apply.to === "beatRange") {
          return session.setBeatRange(apply.beatId, beatRangeOf(apply.rangeStart, apply.rangeEnd)) ?? true;
        }
        // 删节拍：撤回「新添节拍」= 删掉它，不带墓碑（~~采纳一条「删节拍」带墓碑（S6）~~：搬到了后端）。没有确认框：删节拍不连带删别的。
        if (apply.to === "beatRemove") {
          return session.deleteBeat(apply.id) ?? true;
        }
        /*
         * 挪动那两类（S5），采纳与撤回同一条路。**整组的新顺序在这一层从当前作品现拼**
         * （`chapterOrderFor` / `beatOrderFor`），会话那一层原样发出去——写入口要的是完整的一组，
         * 判定层与面板全程只认「排在谁后面」。都不切光标（§9.1 第 1 条的同一个道理）。
         */
        if (apply.to === "chapterMove") {
          return (
            session.relocateChapter(
              apply.chapterId,
              apply.volumeId,
              chapterOrderFor(apply.chapterId, apply.volumeId, apply.afterId),
            ) ?? true
          );
        }
        if (apply.to === "beatMove") {
          return (
            session.reorderBeats(
              apply.chapterId,
              beatOrderFor(apply.chapterId, apply.beatId, apply.afterId),
            ) ?? true
          );
        }

        /*
         * 拆一章 / 拆一个节拍（提议卡 S7，§2 表第 5、11 行）。请求体是意图三格，id 用提议里铸好的那一个。先冲正文保存、
         * 冻结、发、落地，全在会话那一层（`session.splitChapter` 头上）；回包经 `echo.structure` 交回，采纳记录原样抄。
         * 本地已经没有这一章 / 这个节拍（判定之后刚被删）回 `false`：什么都没发，采纳当场停下。
         */
        if (apply.to === "chapterSplit") {
          return session.splitChapter(
            apply.chapterId,
            { newChapterId: apply.newChapterId, offset: apply.offset, newTitle: apply.newTitle },
            (change) => echo.structure?.(change),
          );
        }
        if (apply.to === "beatSplit") {
          return session.splitBeat(
            apply.beatId,
            { newBeatId: apply.newBeatId, offset: apply.offset, newTitle: apply.newTitle },
            (change) => echo.structure?.(change),
          );
        }
        /*
         * 合并几章 / 几个节拍（提议卡 S8，§2 表第 6、12 行）。请求体是意图两格，原样抄（`chapterIds` / `beatIds` 的先后
         * 就是后端绑定比的那一份）。其余同上面拆分那两支：冲、冻、发、落地全在会话那一层（`session.mergeChapters` 头上）。
         */
        if (apply.to === "chapterMerge") {
          return session.mergeChapters(
            { chapterIds: [...apply.chapterIds], keepChapterId: apply.keepChapterId },
            (change) => echo.structure?.(change),
          );
        }
        if (apply.to === "beatMerge") {
          return session.mergeBeats(
            { beatIds: [...apply.beatIds], keepBeatId: apply.keepBeatId },
            (change) => echo.structure?.(change),
          );
        }

        /*
         * 提议卡 fe-newkinds 的十类，加撤回里才有的两支（重建删掉的线 / 卷）。全走 `session.*`（规格 §6.7）；「排在谁后面」
         * 换槽号、拼整组顺序在这一层做一次（`slotAfter` / `orderAfter`），会话那一层只认槽号和完整顺序（同 `addChapter` /
         * `relocateChapter` 的分工）。落点那一条已经不在（判定之后刚被删）回 `false`：一个请求都不发，采纳当场停下。
         *
         * 章纲 / 卷纲走现成的 `setOutlineText`（合并器；`settleWork` 会把它推出去并等它落定）。删线走现成的 `deleteStoryLine`，
         * 问作者那一下恒 `true`：判定那一层只在线下**没有**节点时才给这一支，没有东西要连带删，框里说不出一件后果。
         */
        if (apply.to === "chapterOutline") {
          return session.setOutlineText("chapter", apply.chapterId, apply.outline, "rollback") ?? true;
        }
        if (apply.to === "volumeOutline") {
          return session.setOutlineText("volume", apply.volumeId, apply.outline, "rollback") ?? true;
        }
        if (apply.to === "storyLineAdd") {
          const position = positionAfterByPosition(planWork.lines, apply.afterId);
          if (position === null) return false;
          // 作用描述、节点模板（C2 B 步）：提议里写好的、套好的（字段连 id 原样），随建线那一笔一起发；老提议没有就是空的。
          session.addStoryLine({
            id: apply.id,
            position,
            title: apply.title,
            color: apply.color,
            ...(apply.description === undefined ? {} : { description: apply.description }),
            ...(apply.fields === undefined ? {} : { fields: apply.fields }),
          });
          return true;
        }
        if (apply.to === "storyLineRestore") {
          // 撤回「故事线删除」照原样建回来，连作用描述、节点模板（C2 B 步起的记录才有这两格）。
          session.addStoryLine({
            id: apply.id,
            position: apply.position,
            title: apply.title,
            color: apply.color,
            ...(apply.description === undefined ? {} : { description: apply.description }),
            ...(apply.fields === undefined ? {} : { fields: apply.fields }),
          });
          return true;
        }
        /*
          改故事线的设置（`story_line.settings`，C2 B 步）：作用描述走 `setStoryLineDescription`，节点模板走 `setStoryLineFields`——作者在线的
          设置里改走的那两条。~~换模板要清掉节点上的值就带 `dropValues`：提议卡上说清了会清掉几处，作者点采纳就是确认~~（EXP-BATCH4 P2）——卡上那一句
          是提议那一刻算的，作者之后填的值谁都没问就清掉了。现在不带：后端说会清掉值（409），作者在按就照回包的数问它（`askDrop`，同作者自己在线的设置里
          删有值的字段那一个框），取消就不清；替 AI 按的那只手不替作者确认——先问按现在的书会不会清值，会就回 `needs_author`（合同 `aiHand`），一笔不发。
        */
        if (apply.to === "storyLineSettings") {
          const line = planWork.lines.find((one) => one.id === apply.id);
          if (line === undefined) return { why: "这条故事线已经不在了", wait: false };
          if (apply.fields !== undefined) {
            if (by === "ai") {
              const held = await aiDropRefusal("story_line.settings", apply.id, apply.fields);
              if (held !== null) return held;
            }
            const refused = session.setStoryLineFields(
              apply.id,
              apply.fields,
              by === "author" ? { askDrop: (impact) => askDropOf(nodeDropMessage(impact)) } : undefined,
            );
            if (refused !== undefined) return refused;
          }
          if (apply.description !== undefined) return session.setStoryLineDescription(apply.id, apply.description, "rollback") ?? true;
          return true;
        }
        /*
          撤回一条「改故事线的设置」：先写回模板（节点的值按线的模板校验，模板里还没有那一格就写不进去），再写回描述，最后把换模板时清掉的那几格
          写回去（`restore`，判定那一层只给了节点还在、那一格还是采纳留下的样子的那几格）。
        */
        if (apply.to === "storyLineSettingsRestore") {
          if (apply.fields !== undefined) {
            const refused = session.setStoryLineFields(apply.id, apply.fields);
            if (refused !== undefined) return refused;
          }
          if (apply.description !== undefined) {
            const refused = session.setStoryLineDescription(apply.id, apply.description, "rollback");
            if (refused !== undefined) return refused;
          }
          for (const [nodeId, cells] of Object.entries(apply.restore)) {
            const refused = session.setNodeFieldValues(nodeId, cells);
            if (refused !== undefined) return refused;
          }
          return true;
        }
        if (apply.to === "storyLineRename") {
          return session.renameStoryLine(apply.id, apply.title) ?? true;
        }
        if (apply.to === "storyLineMove") {
          const order = orderAfter(planWork.lines, apply.id, apply.afterId);
          if (order === null) return false;
          session.reorderStoryLines(order);
          return true;
        }
        if (apply.to === "storyLineRemove") {
          return await session.deleteStoryLine(apply.id, () => true);
        }
        if (apply.to === "volumeAdd") {
          const position = positionAfterByPosition(planWork.volumes, apply.afterId);
          if (position === null) return false;
          session.addVolume({ id: apply.volumeId, position, title: apply.title, outline: apply.outline });
          return true;
        }
        if (apply.to === "volumeRestore") {
          session.addVolume({
            id: apply.volumeId,
            position: apply.position,
            title: apply.title,
            outline: apply.outline,
          });
          return true;
        }
        if (apply.to === "volumeRename") {
          return session.renameVolume(apply.volumeId, apply.title) ?? true;
        }
        if (apply.to === "volumeMove") {
          const order = orderAfter(planWork.volumes, apply.volumeId, apply.afterId);
          if (order === null) return false;
          session.reorderVolumes(order);
          return true;
        }
        if (apply.to === "volumeRemove") {
          return session.deleteVolume(apply.volumeId) ?? true;
        }

        /*
         * 设定卡的分类那五类（D，作者 10-14），加撤回里才有的两支（照原样建回删掉的分类、写回改字段表清掉的值）。全走 `session.*`——作者在世界观
         * 左栏分类那一段改走的那几条（规格 §6.7）。「排在谁后面」拼成这一类整份先后在这一层做一次（`categoryOrderWith` / `orderAfter`），会话那一层
         * 只认整份先后（`PUT /card-categories/order` 要这一类全部分类，同 `relocateChapter` 的分工）。落点那一条已经不在（判定之后刚被删）回 `false`。
         */
        if (apply.to === "cardCategoryAdd" || apply.to === "cardCategoryRestore") {
          // 新建一个分类，照提议里铸好的 id（撤回删分类时是原来那个 id），连描述、正文模板、字段表（字段连 id 原样）一起建，建好排到该在的那一格。
          const order = categoryOrderWith(
            planWork.cardCategories,
            apply.cardKind,
            apply.id,
            apply.to === "cardCategoryAdd" ? { afterId: apply.afterId } : { position: apply.position },
          );
          if (order === null) return false;
          return (
            session.createCardCategory(apply.cardKind, apply.name, apply.template, {
              id: apply.id,
              description: apply.description,
              fields: apply.fields,
              order,
            }) ?? true
          );
        }
        if (apply.to === "cardCategoryRename") {
          return session.renameCardCategory(apply.id, apply.name) ?? true;
        }
        if (apply.to === "cardCategoryMove") {
          const category = planWork.cardCategories.find((one) => one.id === apply.id);
          if (category === undefined) return { why: "这个分类已经不在了", wait: false };
          const order = orderAfter(planWork.cardCategories.filter((one) => one.kind === category.kind), apply.id, apply.afterId);
          if (order === null) return false;
          // 照发，排在原处也发（`always`）：提议说的就是「排到那儿」，一笔不发这一条就记不成已采纳（`settleWork` 等不到落定）。
          session.orderCardCategories(category.kind, order, { always: true });
          return true;
        }
        // 删一个分类（采纳「分类删除」、撤回「分类新增」）：判定那一层只在一张卡都没用它时才给这一支，用它的卡变成未分类那件事不会发生。
        if (apply.to === "cardCategoryRemove") {
          return session.deleteCardCategory(apply.id) ?? true;
        }
        /*
          改分类的设置（`card_category.settings`）：描述走 `setCardCategoryDescription`、正文模板走 `setCardCategoryTemplate`、字段表走
          `setCardCategoryFields`——作者在分类编辑那一块改走的那三条。~~换字段表要清掉卡上的值就带 `dropValues`：提议卡上说清了会清掉几张卡上的值，
          作者点采纳就是确认~~（EXP-BATCH4 P2，同上面故事线那一段）：不带发，后端 409 会清掉值就问作者（`askDrop`，同分类编辑里删有值的字段那一个框），
          取消就不清；替 AI 按的那只手先问，会清值就回 `needs_author`，一笔不发。
        */
        if (apply.to === "cardCategorySettings") {
          const category = planWork.cardCategories.find((one) => one.id === apply.id);
          if (category === undefined) return { why: "这个分类已经不在了", wait: false };
          if (apply.fields !== undefined) {
            if (by === "ai") {
              const held = await aiDropRefusal("card_category.settings", apply.id, apply.fields);
              if (held !== null) return held;
            }
            const refused = session.setCardCategoryFields(
              apply.id,
              apply.fields,
              by === "author" ? { askDrop: (impact) => askDropOf(fieldDropMessage(impact)) } : undefined,
            );
            if (refused !== undefined) return refused;
          }
          if (apply.description !== undefined) return session.setCardCategoryDescription(apply.id, apply.description, "rollback") ?? true;
          if (apply.template !== undefined) return session.setCardCategoryTemplate(apply.id, apply.template, "rollback") ?? true;
          return true;
        }
        /*
          撤回一条「改分类的设置」：先写回字段表（卡上的值按卡的分类的字段表校验，字段表里还没有那一格就写不进去），再写回描述 / 正文模板，最后把
          换字段表时清掉的那几格按「卡 + 哪一刻」写回去（`restore`，判定那一层只给了卡还在这个分类里、那一格还是采纳留下的样子的那几格）。
        */
        if (apply.to === "cardCategorySettingsRestore") {
          if (apply.fields !== undefined) {
            const refused = session.setCardCategoryFields(apply.id, apply.fields);
            if (refused !== undefined) return refused;
          }
          if (apply.description !== undefined) {
            const refused = session.setCardCategoryDescription(apply.id, apply.description, "rollback");
            if (refused !== undefined) return refused;
          }
          if (apply.template !== undefined) {
            const refused = session.setCardCategoryTemplate(apply.id, apply.template, "rollback");
            if (refused !== undefined) return refused;
          }
          for (const one of apply.restore) {
            session.writeCardFieldValues(one.cardKind, one.cardId, one.timePointId, one.values);
          }
          return true;
        }

        // 关系那两条。
        if (apply.to === "relationAdd") {
          // id 的理由同 `planNodeAdd`。描述走 `writeCardText` 而不是 `updateRelation`：
          // 关系卡的描述是**分时刻**的那一份（`session.tsx` 的写入分工），`at` 给 `null`
          // 就是写初始那一份——一条刚建出来的关系还没有任何一刻的分叉。
          /*
            字段值（C2 B 步，`propose_relation` 的 add 带 `fields`）：最初那一份随建关系那一笔一起发（`POST /relations` 的 `fieldValues`）——后端
            按**这一笔里的分类**校验字段值，所以带值的那一种分类、线上的字、方向也在建的那一笔里一起给（`insertRelation` 第 4 个参数）。不带值的
            照旧：先建一条空的，再 `updateRelation`。
          */
          if (apply.values !== undefined) {
            const created = session.insertRelation(apply.aId, apply.bId, apply.id, {
              type: apply.type,
              value: apply.value,
              directed: apply.directed,
              fieldValues: apply.values,
            });
            session.writeCardText("relation", created, null, apply.description, "rollback");
            echo.created?.(created);
            return true;
          }
          const created = session.insertRelation(apply.aId, apply.bId, apply.id);
          // 作者 10-06：`type` 是分类（可空）、`value` 是线上的字，两格都写（空也写）。~~值空着就不带这一格~~：那是夹具阶段老后端不认这个键时的权宜。
          session.updateRelation(created, {
            type: apply.type,
            value: apply.value,
            directed: apply.directed,
          });
          session.writeCardText("relation", created, null, apply.description, "rollback");
          echo.created?.(created);
          return true;
        }
        // 撤回「新建关系」（~~采纳「删关系」带墓碑~~：搬到了后端）。
        if (apply.to === "relationRemove") {
          session.deleteRelation(apply.id);
          return true;
        }

        /*
          对应正文那三条（作者 10-05）。走会话的 `addTextRef` / `updateTextRef` / `removeTextRef`——作者自己在节点详情里
          编辑走的那一条（单子口径 4），不另写一个写入口。

          加：id 是提议铸好的那一个（理由同 `planNodeAdd`：同一轮里后一条提议指名道姓改的就是它），对应时间照提议挂上。
          `addTextRef` 节点不在手上时一笔不写、照样回 id——判定层先判过节点在不在，这里再拦一道，不在就交回「没写」，
          不让面板拿链上别人的落定当这一条写成了（fe-frozen）。
        */
        if (apply.to === "planNodeRefAdd") {
          if (!planWork.nodes.some((node) => node.id === apply.nodeId)) {
            return { why: "这条计划节点已经不在了", wait: false };
          }
          session.addTextRef(apply.nodeId, apply.span, { id: apply.refId, timePointId: apply.timePointId });
          return true;
        }
        if (apply.to === "planNodeRefUpdate") {
          const holder = planWork.nodes.find((node) => node.id === apply.nodeId);
          if (holder === undefined || !holder.textRefs.some((ref) => ref.id === apply.refId)) {
            return { why: "这一段对应正文已经不在了", wait: false };
          }
          // 整段换：两端和对应时间三格都写（`null` 的对应时间就是把它摘掉），不是只写变了的那几格。
          session.updateTextRef(apply.nodeId, apply.refId, {
            from: apply.span.from,
            to: apply.span.to,
            timePointId: apply.timePointId,
          });
          return true;
        }
        // 删：撤回一条「加对应正文」，不要墓碑（~~采纳「删对应正文」那一笔面板给了 `echo.tombstone`，要墓碑~~：搬到了后端）。
        return session.removeTextRef(apply.nodeId, apply.refId) ?? true;
      }}
      // 推出去并且等落定（`writeQueue.settle`）。写入链只有一条，上面那几条路分别压在章正文、计划树、卡片几个槽里，
      // 一次全发、一起等。~~`flushWork={() => session.flushCardWrites()}` 只发不等~~：面板从前靠看 `saveStatus` 的
      // 中间帧推断写完了，回包抢在渲染前面时永远等不到（fe-writeq）。
      settleWork={() => session.settleWrites()}
      /*
        名单里的类（采纳搬到后端）卡上「应用」「撤回」走后端那一趟：落定、冻结、调后端、接书都在会话那一层。`gate` 是调后端之前问作者的那一道
        （5.4）：删章影响框，四个数照旧现算——同作者自己在章上点删除那一个框；~~`applyToWork` 的 `chapterRemove` 那一支里问~~（点先打、框后问，
        按取消也多一个空打的点）。按取消就什么都不发。删时间点 / 连内容删文件夹（EXP-BATCH4 P1）也问：同作者自己在时间轴里删时那个框。名单里别的几类卡上就把
        后果写清了（删概念卡连带几张关系卡、正文里几处出场），不另弹框，同老路。
      */
      remote={{
        open: session.openRemoteRun,
        adopt: session.adoptRemote,
        close: session.closeRemoteRun,
        undo: session.undoRemote,
        undoBatch: session.undoRemoteBatch,
        gate: async (apply) => {
          /*
            删时间点 / 连内容删文件夹（EXP-BATCH4 P1，作者 11-03）：采纳前问作者，同作者自己在时间轴里删时那一个框、那几个数（`timeDeleteConfirmText`，
            按这一份书现算，同卡上那几行）。~~不问~~：后端删整棵子树、那几刻的快照和字段值、清登场 / 退场、解开计划节点 / 对应正文 / 章的钉。
            那一刻已经不在了就不问（后端判「找不到」、一个字不写）。
          */
          if (apply.to === "timePointRemove") {
            const impact = timeDeleteImpact(session.planWork, apply.id);
            return impact === undefined || window.confirm(timeDeleteConfirmText(impact));
          }
          if (apply.to !== "chapterRemove") return true;
          const impact = await fetchChapterDeleteImpact(apply.id);
          return confirmDeleteChapter(modelChapterLabel(session.planWork, apply.id), impact.ok ? impact.value : null);
        },
        /*
          一趟里要问的有两条以上（BATCHDELETE 第 0 步）：开跑之前一个框问完。数读后端的批量影响面（第 3 步，`POST /deletions/impact`，章和时间点一起问一次，
          后端去重；~~按这一份书去重数、协作脉络逐章问单章那个口子加起来~~），读不回来框里明说没能算出来（`batchDeleteAsk.ts`）。点了「删除」照旧逐条采纳，
          问过的那几条不再走上面那一个框。
        */
        gateMany: async (asked, others) => {
          const chapters = asked.flatMap((apply) => (apply.to === "chapterRemove" ? [apply.id] : []));
          const timeNodes = asked.flatMap((apply) => (apply.to === "timePointRemove" ? [apply.id] : []));
          const impact = await fetchDeletionImpact([
            ...chapters.map((id) => ({ kind: "chapter" as const, id })),
            ...timeNodes.map((id) => ({ kind: "timePoint" as const, id })),
          ]);
          return askBatchOf(batchDeleteMessage(session.planWork, { chapters, timeNodes, others }, impact.ok ? impact.value : null));
        },
      }}
      // AI、全自动替身让后端采纳成了的那几条：接书之前就照已采纳画，不等清单重读（见 `Session.adoptedAhead`）。
      adoptedAhead={session.adoptedAhead}
      workGeneration={session.workGeneration}
      saveStatus={session.saveStatus}
      /*
       * 「使用新版重做」。
       *
       * **两个实参都是承重的。** 面板给的是 `(text: string) => void`，这一格接的时候
       * 要把「对着哪根脉络拟的」补上：这句话里嵌着「现在是：<那一段原文>」，只对这一
       * 根脉络成立，收话那一头拿 `threadId` 挡住「拟完之后焦点换了」的那一种。上一版
       * 有一阵这里写成 `() => void`，多出来的那个实参被静默丢掉，屏幕上什么都不发生，
       * 而 TypeScript 一个字都不会说（少收几个参数是合法的子类型）。
       *
       * 这一格不自己发：发消息的口子是 `runtime.thread.append`，per-thread，只在
       * `CollabThread.tsx` 里边（裁决 Q3 收窄后仍然只准接上发送口，不许把 runtime
       * 提出来）。所以这里只交出「要说的话」，谁去说、什么时候说不在这里决定——
       * `session.askAgainAt` 负责把作者带到有那个口子的页面上去。
       */
      preview={preview}
      /*
       * 热刷新那根线的下半截。协作那一侧每发生一件「可能生出新条目」的事，
       * `noteCollabActivity` 就把这个数加一；面板只认「涨了」，涨一次重读一遍。
       *
       * **这一格没有定时器，一颗刷新按钮也没有。** `ChangeListPanel` 里那句
       * 「定时刷新会在作者读到一半时把列表换掉」的理由没有变；变的是现在有真
       * 时刻可以听——不必每三秒赌一次。
       */
      /*
        作者在**别的**卡上做了决定，这一份也要重读（`changeDecisionCount`，导航条的琥珀点读的也是这两个数的和）：

        - 同组的另一版被采纳，后端当场把这一版顶成「已作废」——不重读，这张卡还挂着「待你处理」和一颗按得下去的「应用」，
          作者点下去就把刚采纳的那一版又顶掉了（`sibling-superseded.test.tsx`）；
        - 合起来那一行上的状态句（「3 条待处理 · 1 条已采纳」）、「同一处」展开里每一步是第几步，看的都是别的几条。

        ~~只画一张卡的那几份照旧只听协作活动：它们各自的决定自己会重读~~——那句只想到了自己的决定。从前整格清单里同组几版在
        同一个面板上，天然跟着变，面板那一层的测试也是在那一路上绿的；整格那一路删掉（CONTROL 2026-09-23 D）、测试换成产品的
        形状（一条一个面板）才露出来。代价是一次决定，挂着的每张卡各重读一遍清单。
      */
      activity={session.collabActivity + session.changeDecisionCount}
      onDecision={session.noteChangeDecision}
    />
    {/* 采纳 AI 改字段表 / 节点模板、后端说会清掉作者填的值（EXP-BATCH4 P2）：同作者自己在设置里删有值的字段那一个框；取消一格不清，这一条留待处理。 */}
    {askingDrop !== null && (
      <ConfirmDeleteDialog
        title="删掉有值的字段"
        confirmLabel="删掉"
        message={askingDrop.message}
        onCancel={() => answerDrop(false)}
        onConfirm={() => answerDrop(true)}
      />
    )}
    {askingBatch !== null && (
      <ConfirmDeleteDialog
        title="一起删除"
        message={askingBatch.message}
        lines
        onCancel={() => answerBatch(false)}
        onConfirm={() => answerBatch(true)}
      />
    )}
    </>
  );
}

/**
 * 「协作」与「正在参考」—— 三个页面共用的**同两行**。
 *
 * 作者 2026-09-09：「现在三个页面上共享页边协作的内容，协作清单都撤掉」，追问
 * 「『正在参考』跟着一起过去吗」答「跟着一起过去」。所以同一栏上的这两段在这里各只
 * 有一份，创作页、故事计划页、世界观页各自把它们排进自己那一栏，顺序照 2026-09-07
 * 那条裁决：协作在上，正在参考在下。写作页里留一份、别的页面再抄一份的话，两份迟早
 * 长歪。
 *
 * 这一处原来住的是「变更清单」那一段（上一版的裁决是「清单三个页面都在」）。那一段
 * 整格撤了——**撤的是那一格，不是这套东西**：agent 提出来的改动今天就在这一段自己里
 * 边就地长成一张卡，紧挨着提它的那一轮对话（`CollabTab` 的 `renderProposedItem` →
 * `ChangeListTab` → `ChangeListPanel`）。作者在哪句话里收到的提议就在那句话下面点头，
 * 同一栏里再摆一份整本的清单是同一件事说两遍。`ChangeListTab` 因此留着，只是不再有人
 * 从右栏另开一格进去。
 *
 * 顺带一个后果，写在这里免得下次有人重新发现一遍：**这一段上了三页，那张提议卡跟着
 * 上了三页**——「采纳」「预览」「使用新版重做」这几颗按钮今天在故事计划页和
 * 世界观页上一样点得到。
 *
 * **两段都不收任何 props。** 要的东西全从 `useSession()` / `useChapter()` 上取——尤其
 * 是选区：它住在 session 上（`types.ts` 的 `ManuscriptSelection`），不是从创作页往下
 * 传的一条线。于是「挂在哪一页」这件事对这两段来说根本不存在，这正是它们能被摆到三处
 * 的原因；作者在正文上选中一段、切去故事计划页发问，「正在参考」里那一段还在。
 *
 * 角标是 `ReactNode`（`SidebarSection.badge`），所以数它的那两下也各自关在一个小组件
 * 里：这两个函数自己一个 hook 都不调，摆在三个页面的任何位置上都不牵扯调用顺序。
 *
 * **给的是函数，不是现成的常量。** 段落对象里坐着 React 元素；三个页面各取一份，谁也
 * 不共用同一个对象。（今天同一时刻只挂得起一个页面——`Workbench` 那个三元——所以共用
 * 其实也不会出事，但那是那个三元的偶然，不该由这里去依赖。）
 *
 * 段落 id 不带页面前缀，理由同上：三处是同一行。`UnifiedSidebar` 的开合账是按页面各记
 * 各的（那一栏随页面卸掉），所以 id 只要在一栏之内唯一。
 */
export function CollabBody() {
  const session = useSession();
  const list = useContextList(session.selection);
  /**
   * 「使用新版重做」拟好、还没送进对话的那句话。
   *
   * **它不存在这一层。** 上一版的理由是「拟话的那一格和收话的这一段谁都可能正收着」；
   * 今天两头进了同一段（提议卡就长在下面这条脉络里），可这一层照样不该存它——收起来
   * 的段落是**卸掉**的，`CollabBody` 自己也在卸掉的那一片里，话存在这儿就等于收起来
   * 就丢。所以它住在 session 上（`PendingAskTarget`），这一层只负责把它换个形状递下去。
   *
   * **递下去那一份必须 memo 住。** `CollabThread` 收话那个 effect 的清理里有一句
   * `clearTimeout`（推迟一拍是为了躲开 StrictMode 那次丢弃，理由写在它头上）。每渲染
   * 一次现拼一个新对象，那个 effect 就跟着重跑一遍：上一拍排的定时器被清掉、重排，
   * 渲染够密的时候那句话一次也发不出去。`session.pendingAsk` 自己是 state，身份稳，
   * 换成什么形状递下去才是这一层的事。
   *
   * **这一条今天没有守卫咬着，别当它被测过。** 把这个 memo 拆成每渲染现拼一个，跑
   * 全量仍然全绿——jsdom 里从「排下那一拍」到「发出去」之间挤不进足够密的重渲染，
   * 单独一次重渲染只会把它推迟一拍，不会丢。留着是因为它便宜且理由在真机上成立。
   */
  const pending = session.pendingAsk;
  const pendingAsk = useMemo<PendingAsk | null>(
    () =>
      pending === null
        ? null
        : {
            id: pending.requestId,
            threadId: pending.threadId,
            text: pending.text,
            derivedFromItemId: pending.derivedFromItemId,
            direction: pending.direction,
            quote: pending.quote,
            ...(pending.mentions === undefined ? {} : { mentions: pending.mentions }),
          },
    [pending],
  );
  return (
    <CollabTab
      selection={session.selection}
      list={list}
      pendingAsk={pendingAsk}
      onPendingAskSent={session.clearPendingAsk}
    />
  );
}

/** 点了一枚标签之后，摊开的那张清单要滚到哪一段（`ContextChips` → `NextRoundCard`）。 */
type ContextReveal = { readonly kind: "section"; readonly id: ContextSectionId } | { readonly kind: "skills" };

/**
 * 这一轮主要对着谁——页面那一枚（作者 11-14 · B：「故事计划页选中节点『节点 节点名』；世界观页选中卡『设定卡 卡名』」）。创作页是 `null`
 * （第一枚就是「本章」）。**不是清单里的条目**，见 `ContextChips`。
 */
type ContextFocusChip = { readonly label: "节点" | "设定卡"; readonly name: string };

/*
  ~~`CHIP` / `CHIP_PLAIN` / `CHIP_STRONG` / `CHIP_PRESS`：一枚枚带边框的胶囊，三行~~——作者 11-15（单子 order-tabs 5.2「去掉胶囊边框，改成一行轻的字……数字用强调色，放不下的渐隐，
  右边「共 N 项 ›」永远看得见。400 宽也是一行」）。
*/
const LINE_ITEM = "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-0.5";
const LINE_PRESS = "transition hover:bg-(color:--c-efe7db) hover:text-(color:--c-3f3934)";
const LINE_NUMBER = "font-semibold text-(color:--c-8b5716)";

/** 和上一轮比，这一段 / 这一条有新增或改过：标签末尾一个小圆点（原来在收起态那几行里名字后面，作者 09-26）。 */
function ChangedMark() {
  return (
    <span data-context-changed-mark="" title="和上一轮比新增或改过" className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-(color:--c-c98a3a)">
      <span className="sr-only">（和上一轮比有变化）</span>
    </span>
  );
}

/**
 * **一行**（第二期 2d，作者 11-15，单子 order-tabs 5.2「上下文只占一行：去掉胶囊边框，改成一行轻的字（「本章 入司 · ◷ 入司夜 · 选区邻近 2 · ……」，数字用强调色），
 * 放不下的渐隐，右边「共 N 项 ›」永远看得见。400 宽也是一行」）：~~一枚枚带边框的胶囊、放不下折成两三行~~。下面说的每一项照旧，只是不再是胶囊；点哪一项 / 「共 N 项」
 * 开的是弹窗（`NextRoundCard`），~~摊开那张卡~~。
 *
 * 输入框上面那一排上下文标签（作者 11-14，单子 order-collab-layout-abcf · B：「『上下文 · N 项』那张清单默认收起，换成输入框上面一排小标签」；
 * 原型 `exp-batch9-evidence/ui/proto.mjs`）。画在白胶囊里最上面（`Composer` 的 `contextChips`）。从左到右：
 *
 * - **页面那一枚**（`focus`：故事计划选中的节点「节点 X」、世界观打开的卡「设定卡 X」）：说这一轮主要对着谁。**不是清单里的条目**——清单永远
 *   按正文光标那一章算（`useContextList`），选中的节点、打开的卡不在里面——所以只是指一下：不带数、不进加总、不能点。创作页没有这一枚。
 * - **「本章 章名」**：清单里「当前选区」那一条（光标所在那一章 / 那一拍），**算 1**。创作页它就是第一枚。书里还没有章时没有这一条，也就没有这一枚。
 * - **「此刻 时间点」**：清单算在哪一刻（`list.now`）。不是条目，不进加总、不能点。
 * - **清单其余各段一枚**：名字照段名（`contextSections`，同一个次序），只出非零的；数 = 那一段会发出去的条数（`sectionSummaries`：勾着、这一刻
 *   出得来）。点名的技能一枚「技能 N」，排在「写作守则」后面（同摊开时，`withSkillsLine`）。点哪一枚 = 摊开清单、滚到那一段。
 * - **「共 N 项 ›」**：点了摊开那张清单（`NextRoundCard`，原来能做的移除、手动加、改一样不少），再点收回。可访问名「上下文 · 共 N 项」。
 *
 * **口径**：本章（1）+ 各段的数 + 技能 = 「共 N 项」的 N = 卡抬头「上下文 · N 项」= `sendableCount(list) + 技能数`。都从同一张清单数，不另算。
 *
 * 原来收起态那几行（作者 09-16 / 09-26 / 09-30 / 10-10 那几版，~~`data-context-summary`~~）里的东西，去向：
 * - 和上一轮比变了的小圆点 → 那一段的标签上（`ChangedMark`）；
 * - 「管理」写作守则 → 摊开后「写作守则」那一段底下（`ContextSectionBlock` 的 `onManageRules`）；
 * - 长度提醒（勾着的过 3 万字）→ 这一排上面，照旧不用摊开就看得见；
 * - 「选区邻近」那几段原文 → **不再显示**：摊开的面板本来就不画那一段（作者 09-19），只剩「选区邻近 N」这一枚。字照旧送出去。
 */
function ContextChips({
  list,
  basis,
  forcedSkills,
  focus,
  chapterName,
  open,
  onToggle,
  onReveal,
}: {
  list: ContextList;
  basis: Record<string, string> | null;
  forcedSkills: readonly ForcedSkill[];
  focus: ContextFocusChip | null;
  /** 「本章」那一枚写的章名；书里还没有章时不用。 */
  chapterName: string;
  open: boolean;
  onToggle: () => void;
  onReveal: (target: ContextReveal) => void;
}) {
  const session = useSession();
  const summaries = sectionSummaries(list);
  const count = sendableCount(list) + forcedSkills.length;
  const pinnedEntries = list.sections.flatMap((section) => section.entries).filter((entry) => entry.pinned);
  const size = useMemo(() => sentSize(list), [list]);
  const changed = new Set(changedEntries(list, basis).map((entry) => entry.id));
  const selection = summaries.find((summary) => summary.id === "selection");
  const sections = withSkillsLine(
    summaries.filter((summary) => summary.id !== "selection"),
    forcedSkills.length > 0,
  );
  const now = list.now.title;
  /** 放不下才渐隐（右边一截）：放得下时最后一枚不该被淡掉。 */
  const lineRef = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  useLayoutEffect(() => {
    const line = lineRef.current;
    if (line === null) return;
    const measure = () => setOverflowing(line.scrollWidth > line.clientWidth + 1);
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(line);
    return () => observer?.disconnect();
  });
  /** 一项之间那个「·」（读屏不念）。 */
  const dot = (key: string) => (
    <span key={`dot-${key}`} aria-hidden="true" className="shrink-0 text-(color:--c-cfc6bb)">
      ·
    </span>
  );
  const items: ReactNode[] = [];
  const push = (key: string, node: ReactNode) => {
    if (items.length > 0) items.push(dot(key));
    items.push(node);
  };
  if (focus !== null)
    push(
      "focus",
      <span key="focus" data-context-chip="focus" title={`${focus.label}「${focus.name}」`} className={`${LINE_ITEM} text-(color:--c-8b5716)`}>
        <span className="opacity-70">{focus.label}</span>
        <b className="font-semibold">{focus.name}</b>
      </span>,
    );
  if (selection !== undefined)
    push(
      "selection",
      <button
        key="selection"
        type="button"
        data-context-chip="selection"
        data-context-count={selection.entries.length}
        aria-label={`在上下文里查看 本章 ${chapterName}`}
        title={selection.entries[0]?.title}
        onClick={() => onReveal({ kind: "section", id: "selection" })}
        className={`${LINE_ITEM} ${LINE_PRESS} ${focus === null ? "text-(color:--c-5a5149)" : ""}`}
      >
        <span className="opacity-70">本章</span>
        <b className="font-medium">{chapterName}</b>
        {selection.entries.some((entry) => changed.has(entry.id)) && <ChangedMark />}
      </button>,
    );
  if (now !== "")
    push(
      "now",
      <span key="now" data-context-chip="now" className={LINE_ITEM}>
        <Glyph name="clock" className="text-[11px] text-(color:--c-b87819)" />
        <span className="sr-only">此刻</span>
        <b className="font-medium">{now}</b>
      </span>,
    );
  for (const summary of sections) {
    if (summary === "skills")
      push(
        "skills",
        <button
          key="skills"
          type="button"
          data-context-chip="skills"
          data-context-count={forcedSkills.length}
          aria-label="在上下文里查看「技能」"
          onClick={() => onReveal({ kind: "skills" })}
          className={`${LINE_ITEM} ${LINE_PRESS}`}
        >
          技能<b className={LINE_NUMBER}>{forcedSkills.length}</b>
        </button>,
      );
    else
      push(
        summary.id,
        <button
          key={summary.id}
          type="button"
          data-context-chip={summary.id}
          data-context-count={summary.entries.length}
          aria-label={`在上下文里查看「${summary.title}」`}
          onClick={() => onReveal({ kind: "section", id: summary.id })}
          className={`${LINE_ITEM} ${LINE_PRESS}`}
        >
          {summary.title}
          <b className={LINE_NUMBER}>{summary.entries.length}</b>
          {summary.entries.some((entry) => changed.has(entry.id)) && <ChangedMark />}
        </button>,
      );
  }
  /*
    手动加进来的那几条（「＋ 添加」挑的、输入框里 @ 引用的，作者 11-14 批 · F）：一条一项，写它的名字，带 × 移除（`removeContextEntry`，同弹窗清单里那颗 ✕）。只是指一下：
    它们已经算在各自那一段的数里，不进「共 N 项」的加总。浮窗开着带进来的那几条不算手动加的，没有这一项。
  */
  for (const entry of pinnedEntries)
    push(
      `pinned-${entry.id}`,
      <span key={`pinned-${entry.id}`} data-context-chip="pinned" data-context-pinned={entry.id} title={entry.title} className={`${LINE_ITEM} text-(color:--c-8b5716)`}>
        <b className="font-medium">{entry.title}</b>
        <button
          type="button"
          aria-label={`从上下文移除「${entry.title}」`}
          onClick={() => session.removeContextEntry(entry.id)}
          className="grid h-4 w-4 shrink-0 place-items-center rounded-full text-[12px] leading-none opacity-70 transition hover:bg-(color:--c-f3e8d6) hover:opacity-100"
        >
          ×
        </button>
      </span>,
    );
  return (
    <div data-context-chips="" className="mb-1.5">
      {size > LONG_CONTEXT && (
        /*
          勾着的总量过 3 万字，提醒一句（F5，设计 §7「长条目」）。只提醒、不替作者拿掉什么。~~在「上下文」卡抬头下面，收着、摊开都在~~——
          卡默认收起了（作者 11-14 · B），挪到这一行上面，照旧不用打开就看得见。
        */
        <p data-context-long="" className="mb-1.5 text-[11px] leading-4 text-(color:--c-9a5a00)">
          上下文约 {(size / 10000).toFixed(1)} 万字，有点长：AI 要读很久，也更费钱。用不上的可以打开取消勾选。
        </p>
      )}
      <div className="flex items-center gap-1.5 text-[11.5px] leading-[18px] text-(color:--c-81766d)">
        <div
          ref={lineRef}
          data-context-line=""
          data-context-overflow={overflowing ? "" : undefined}
          className={`flex min-w-0 flex-1 items-center gap-1 overflow-hidden whitespace-nowrap ${
            overflowing ? "[mask-image:linear-gradient(to_right,#000_calc(100%-28px),transparent)]" : ""
          }`}
        >
          {items}
        </div>
        {/* 「共 N 项 ›」不在渐隐里，一直看得见（单子 5.2）。点了开弹窗、全部展开。 */}
        <button
          type="button"
          data-context-chip="total"
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={`上下文 · 共 ${count} 项`}
          onClick={onToggle}
          className={`${LINE_ITEM} ${LINE_PRESS} shrink-0 font-medium text-(color:--c-8b5716)`}
        >
          共 {count} 项<span aria-hidden="true">›</span>
        </button>
      </div>
    </div>
  );
}

/**
 * 「上下文」弹窗（第二期 2d，作者 11-15，单子 order-tabs 5.2「点「共 N 项」：弹窗里列出全部上下文、每一组都展开。点某一枚：同一个弹窗、全部上下文都在，只有点的
 * 那一组展开、别的收起，视口落在这一组」「原来「共 N 项」点开的那张摊开卡不要了，换成这个弹窗」）。最上面「此刻」能改（同正文抬头那一颗）；下面照旧是那张清单
 * （`ContextPanel`：勾、改、移除、「＋ 添加」、管理写作守则、技能）。~~钉在协作那一格抬头下面、最高一半、分割线可拖的那张摊开卡~~（下面原来那段说的是它）。
 *
 * 「上下文」卡（B9-2）——~~「下一轮」卡（B8-4，`design.md` §13.4、D64）~~，再往前是~~侧栏里单独一段「正在参考」~~。
 *
 * **作者 11-14（单子 order-collab-layout-abcf · B）起默认收起成输入框上面那一排标签（`ContextChips`），这张卡只在摊开时画**：点「共 N 项 ›」
 * 或哪一枚标签摊开，卡抬头右边那颗（「收起上下文」）或再点「共 N 项」收回。摊开的样子照旧（`ContextPanel`：能勾、能改、能移除、能手动加），
 * 照旧钉在协作那一格抬头下面、不随对话滚、最高一半、分割线可拖（`CollabPane` 的 `nextRound`）。
 *
 * ~~收起态：抬头「上下文 · N 项」下面每一系一行「{系名}（N 条）：标题、标题…」（作者 09-16 第 4 条；09-26 撤掉下半段的整张卡、只留一行一样的
 * 东西；09-30 列表型一条一行、「选区邻近」画原文；10-10 技能一行）~~——那几样的去向写在 `ContextChips` 头上。
 *
 * 发出去的仍然就是这一份（`CollabTab` 头上「作者确认的就是送出的」那一段照旧）。只挂在正在说的那一条里：目录里没有；不进导航条；换章不收回去
 * （开没开记在 `CollabTab`，那一层常驻）。
 */
function NextRoundCard({
  list,
  forcedSkills,
  onForcedSkills,
  reveal,
  onRevealed,
  onClose,
}: {
  list: ContextList;
  /**
   * 这一轮直接带上的技能（作者 10-10）：摊开时是摊开那一段里的一块「技能」（`ForcedSkillsBlock`，紧跟在「写作守则」下面，自己底下两颗
   * 「＋ 添加内置技能」「＋ 添加外部技能」）；抬头的 N 也算它们。
   */
  forcedSkills: readonly ForcedSkill[];
  onForcedSkills: Dispatch<SetStateAction<readonly ForcedSkill[]>>;
  /** 点了哪一枚打开的：只展开那一组、滚到那一组；点「共 N 项」打开是 `null`（全部展开）。滚完交回 `onRevealed`。 */
  reveal: ContextReveal | null;
  onRevealed: () => void;
  onClose: () => void;
}) {
  const skillsSlot: ForcedSkillsSlot = { picked: forcedSkills, onChange: onForcedSkills };
  /*
    「管理写作守则」：~~点开挂在这张卡上的那个设置框（`rulesOpen` + `SettingsModal initialCategory="rules"`）~~——作者 11-15「设置也做成全局页面吧」：换到设置页、
    落到「写作守则」那一类（`session.openSettingsAt`）。入口照旧在「写作守则」那一段底下（`ContextPanel` → `ContextSectionBlock` 的 `onManageRules`）。
  */
  const session = useSession();
  const { chapter, time, derived } = useChapter();
  /* 点名的技能也算进 N（作者 10-10 23:4x「像其他部分一样」），同那一行「共 N 项」那个数。 */
  const count = sendableCount(list) + forcedSkills.length;
  /** 只展开哪一组：开的那一刻照点的是哪一枚定（之后作者自己开合，`ContextPanel` 的 `only`）。 */
  const [only] = useState<ContextSectionId | "skills" | null>(() => (reveal === null ? null : reveal.kind === "skills" ? "skills" : reveal.id));
  const bodyRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (reveal === null) return;
    // 按属性找，不按标题、不按行号：标题会重名，行号随清单重算而变（同 `CollabRound` 找步骤的那一处）。只在弹窗里找。
    const body = bodyRef.current;
    const target =
      body === null
        ? null
        : reveal.kind === "skills"
          ? body.querySelector<HTMLElement>("[data-forced-skills]")
          : body.querySelector<HTMLElement>(`[data-context-section="${reveal.id}"]`);
    onRevealed();
    if (target !== null) scrollRowIntoPane(target);
  }, [reveal, onRevealed]);

  /*
    Esc 关。两种时候那一下不归这里：在框里打字（某一行的说明）；上面还压着别的框（从这里点开的「＋ 添加…」那几把选择框、「此刻」那张时间点设置，都是 `role="dialog"`）
    ——那一下只关上面那一个，这个弹窗还在（作者接着加第二条）。
  */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target;
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) return;
      if (document.querySelector('[role="dialog"]:not([data-context-dialog])') !== null) return;
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div
      data-context-dialog-backdrop=""
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={`fixed inset-0 ${LAYER.modal} flex items-center justify-center bg-(color:--c-r48-40-32-0_24) p-4`}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="上下文"
        data-next-round=""
        data-context-dialog=""
        // ~~`overflow-hidden`~~：「此刻」那一颗点开的时间点设置往下弹、压在清单上面，裁边就被裁掉一截。里面几格都没有自己的底色，圆角不靠裁。
        className="flex max-h-[min(84vh,760px)] w-[min(560px,100%)] flex-col rounded-2xl border border-(color:--c-e4d9cb) bg-(color:--c-fbf8f3) shadow-[0_18px_55px_var(--c-r70-56-41-0_22)]"
      >
        <div data-next-round-head="" className="flex shrink-0 items-center gap-2 border-b border-(color:--c-ece3d8) px-4 py-3">
          <h2 className="min-w-0 flex-1 text-[14px] font-semibold text-(color:--c-3f4844)">上下文 · {count} 项</h2>
          <button
            type="button"
            aria-label="关闭上下文"
            title="关闭"
            onClick={onClose}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[16px] leading-none text-(color:--c-8d8278) transition hover:bg-(color:--c-efe8de) hover:text-(color:--c-5a5149)"
          >
            ×
          </button>
        </div>
        {/*
          「此刻」（作者 11-15「此刻也可以在这里配置，效果与在章节右上角配置相同」）：就是正文抬头时间点那一行那一颗（`CurrentStoryTimePicker`，同一份状态
          `timeOverride`），改哪边两边都变。书里还没有章时没有「此刻」可改，这一行不画。
        */}
        {chapter !== null && (
          <div data-context-now="" className="flex shrink-0 items-center justify-between gap-2 border-b border-(color:--c-ece3d8) px-4 py-2">
            <span className="text-[12px] font-medium text-(color:--c-81766d)">此刻</span>
            {/* ↺ 跟在后面占位（`rowLayout`）：这一行没有三颗箭头要对齐；绝对定位会伸进弹窗右边那 16px 内边距外面去。 */}
            <CurrentStoryTimePicker time={time} derived={derived} rowLayout />
          </div>
        )}
        <div ref={bodyRef} data-collab-scroll="context" className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-3">
          {/* 直接落在「写作守则」那一类：从守则那一段点进来的人要找的就是它。 */}
          <ContextPanel list={list} skills={skillsSlot} onManageRules={() => session.openSettingsAt("rules")} only={only} />
        </div>
      </section>
    </div>,
    document.body,
  );
}

/*
  ~~`LISTED_SUMMARIES`（收起态一条一行的那几系）、`ForcedSkillsSummary`（收起态技能那一行）、`SummaryName`（摘要里名字末尾的括号不拆开）、
  `PassageParagraphs`（收起态「选区邻近」画原文）~~：收起态那几行收成标签了（作者 11-14 · B，`ContextChips`）。
*/

/**
 * 摊开时技能那一块排在哪一区后面；标签那一排里技能那一枚同一个位置：「写作守则」（作者 10-10：「应该在写作守则的下面显示「技能」」）。
 * 这是「屏幕次序 = 送出次序」的例外，理由写在 `ForcedSkillsBlock` 上。
 */
const SKILLS_AFTER: ContextSectionId = "rule";

/**
 * 标签那一排（`ContextChips`）里技能那一枚（`"skills"`）插在 `SKILLS_AFTER` 那一区后面——那一区自己没有条目、不出标签，也照样排在它该在的位置。
 * 没点技能就原样交回。
 */
function withSkillsLine<T extends { id: ContextSectionId }>(summaries: T[], show: boolean): (T | "skills")[] {
  if (!show) return summaries;
  const rank = (id: ContextSectionId) => contextSections.findIndex((section) => section.id === id);
  const cut = summaries.filter((summary) => rank(summary.id) <= rank(SKILLS_AFTER)).length;
  return [...summaries.slice(0, cut), "skills", ...summaries.slice(cut)];
}

/**
 * 标签那一排（`ContextChips`）每一段一枚：~~折叠态上半段每一系一行~~（作者 11-14 · B）。**顺序照 `contextSections`**（送出顺序），不按清单里
 * 碰巧的次序；只列有条目的系；数的是真的会发出去的那些。
 */
export function sectionSummaries(
  list: ContextList,
): { id: ContextSectionId; title: string; entries: ContextEntry[] }[] {
  return contextSections
    .map(({ id, title }) => ({
      id,
      title,
      entries: (list.sections.find((section) => section.id === id)?.entries ?? []).filter(
        (entry) => entry.included && entry.available,
      ),
    }))
    .filter((summary) => summary.entries.length > 0);
}

/**
 * 和上一轮比，**新增或改动**的那几条。`basis` 为 `null`（判不出基准）时是空的。
 *
 * 比的是 `entrySignatures`——也就是**这一条在送出文本里的那一块**：上一轮没有它，是新增；有它但那一块
 * 不一样（改了版本、换了正文、勾选变了导致内容不同），是改动。上一轮有、这一轮发不出去的那些不在这里：
 * 它们不是「变化的部分」，是没带上。
 */
export function changedEntries(
  list: ContextList,
  basis: Record<string, string> | null,
): ContextEntry[] {
  if (basis === null) return [];
  const now = entrySignatures(list);
  const changed: ContextEntry[] = [];
  for (const section of list.sections) {
    for (const entry of section.entries) {
      const signature = now[entry.id];
      if (signature !== undefined && basis[entry.id] !== signature) changed.push(entry);
    }
  }
  return changed;
}

/**
 * 滚到「上下文」卡里的某一条。
 *
 * **只滚协作那一格自己的滚动容器**（`data-collab-scroll`），`scrollTop` 自己写。不用 `scrollIntoView`：
 * 它按规范滚的是目标**每一个**可滚的祖先，作者 2026-09-09 报的那个「严重UI bug」就是这么来的（同一段教训
 * 写在 `VolumesWorkbench`、`TimelineWorkbench` 和本文件 `treeRef` 那几处）。落点留 `LANDING_MARGIN`，
 * 和导航条跳过去那一下同一个数，免得两处各留各的。
 */
function scrollRowIntoPane(row: HTMLElement) {
  const pane = row.closest<HTMLElement>("[data-collab-scroll]");
  if (pane === null) return;
  const top = row.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
  pane.scrollTop = Math.max(0, top - LANDING_MARGIN);
}

/**
 * 下一轮**真的会发出去**的条目数——原来「正在参考」角标上那个数，算法照搬。
 *
 * `included` 和 `available` 要一起看——作者勾着、但这一刻还没出现（时间点在「此刻」
 * 之后）的那些条目不算数，因为它们发不出去。
 */
export function sendableCount(list: ContextList): number {
  return list.sections.reduce(
    (sum, section) => sum + section.entries.filter((entry) => entry.included && entry.available).length,
    0,
  );
}

/** 过了这个字数，「上下文」抬头下面提醒一句「有点长」（设计 §7 定的「比如 3 万字」）。 */
export const LONG_CONTEXT = 30_000;

/**
 * 这一轮真的会发出去的字有多少：就量**要发出去的那一段**（`renderContextList(list)`，勾着的才在里面），用正文、行上「N 字」
 * 同一把尺（`manuscriptCharacterCount`，不数空白）。不按各行的「N 字」加：设定卡、计划节点那些行上没有字数，加出来会少一截。
 */
export function sentSize(list: ContextList): number {
  const text = renderContextList(list);
  return manuscriptCharacterCount(text, 0, text.length);
}

/*
  ~~`selectionOf` / `clip`~~：折叠态原来单独露一行「选区：章名「前几个字…」」，B9-2 之后那一行由
  「当前选区（1 条）：…」这条摘要统一说了（作者第二轮验收第 4 条），两处再各说一遍就是同一件事写两份。
  两个函数只被那一行用过，跟着删。
*/

/**
 * 「正在预览提议」（~~「正在应用变更清单预览」~~，10-29 改字）——右侧栏抬头上那条横幅。
 *
 * 作者 2026-09-07：「现在应用变更清单预览，进入状态与退出提示都不醒目」。原来
 * 进入预览这件事只在正文里说：逐字上色，外加抬头右端一颗小小的「退出预览」。上
 * 了色的字本身就是他要读的东西，读着读着就忘了这一份不是自己的稿子；而那颗出口
 * 贴在正文抬头右端，和「预览」两个字隔了半屏。所以改成和另外两条「不是常态」同
 * 一副长相（`SidebarBanner`），摆在右侧栏抬头最上面——横幅在，就说明屏幕上这一份
 * 是提议的样子，出口就在这句话底下。
 *
 * ~~**三个页面都挂。**~~ **今天挂两页**：创作页（`VariantAWrite.tsx` 的
 * `WriteSidebar` 把它**直接当 `UnifiedSidebar` 的 `header`** 递进去——「页边协作」那条
 * 抬头 2026-09-16 被作者裁掉了，横幅留着）和世界观页
 * （`VariantA.tsx` 的 `SidebarHeader kicker="此刻"`）。故事计划页那一份 2026-09-10
 * 被 E4（`22291c5`）连着整块「此刻」抬头一起删掉了——作者原话「此刻这个板块，好像在
 * 故事计划这四个标签页里都是没用的。可以直接删掉」，裁决「选2，整块删掉，连抬头一
 * 起」。横幅是挂在那块抬头里的，抬头没了它就跟着没了，**不是有人单独撤掉了这条横幅**。
 *
 * 开预览的口子照旧三页都在：它是「协作」里那张提议卡上的「预览」，而「协作」三页都挂。
 * 预览本身也仍是会话级的一个开关，不是创作页的局部状态：作者点开预览再切去世界观查一
 * 条设定，那时候预览还亮着，只做创作页等于让他在另外两页看不见自己开着什么。
 *
 * **出口有两个**，~~不是「只有 `session.clearChangePreview()` 这一个」~~（那句话从写
 * 下的那天起就是错的，不是被 E4 改错的）：
 *
 * 1. 这条横幅上的「退出预览」→ `session.clearChangePreview()`（`session.tsx`）。
 *    **只有创作页和世界观页有**，因为横幅只剩这两页。
 * 2. **再点一下那条已经点亮的提议卡** → `session.toggleChangePreview()` 自己的头一
 *    支：同一条同一章再点一次就 `setChangePreview(null)` 并当场 `return`，走不到
 *    `setSurface("write")`（`session.tsx` 的 `toggleChangePreview`）。屏幕上那一下点
 *    的是 `agent/ChangeListPanel.tsx` 里提议卡的 `<li onClick>`，而提议卡长在「协
 *    作」里，**三个页面都挂**——所以故事计划页丢了横幅之后，退出预览的出口没有丢，
 *    只是只剩这一条。这条路已经在 jsdom 里正向走通并有守卫（把那一下点击去掉当场红）。
 */
export function ChangePreviewBanner() {
  const session = useSession();
  if (session.changePreview === null) return null;
  return (
    // `data-preview-banner`：认这一条横幅（它那颗「退出审阅」和胶囊上那颗同名，作者 11-17「记得统一叫退出审阅」；测试按所在的地方找）。
    <div data-preview-banner="" className="mb-2">
      <SidebarBanner
        // 已处理的卡 ↗ 进来看当时的改动（作者 10-29）：不是「应用」，是看。
        // ~~「⚠ 正在应用变更清单预览」~~——作者 10-29 文案自查（「能短就短」，不用「变更清单」这类行话），CONTROL 定。
        message={session.liveRecalled !== null ? <>正在查看{HISTORY_WORD}</> : <>正在审阅提议</>}
        actionLabel="退出审阅"
        actionAriaLabel="退出审阅"
        onAction={session.clearChangePreview}
      />
    </div>
  );
}

/**
 * The default list, then the author's edits — recomputed, never stored.
 *
 * The chapter being typed into lives in `drafts` until it is saved, and the
 * preview has to show what is actually about to be sent, so the drafts are
 * patched into the `Work` handed to the pure layer rather than the panel
 * quietly sending the last saved text.
 */
/** 前面那几章各带几段结尾（T5）。 */
const TAIL_PARAGRAPHS = 3;

function useContextList(selection: ManuscriptSelection | null): ContextList {
  const session = useSession();
  // 正文本身这里不再要了：引用只认选区那段字，不再按光标位置去切章。
  const { chapter } = useChapter();
  /*
   * **光标折叠 → 这一格是空的，什么都不送**（作者 2026-09-20：「普通点击不应显示引用部分」，
   * 来龙去脉写在 `manuscript.ts` 的 `quotedText` 上）。~~2026-09-12 到 09-20 之间，光标那
   * 一支印的是「光标所在那一段」~~——那一刀在作者那本 TXT 导进来的书上切不开，印出来的是
   * 整整一章。
   *
   * 仍旧是**同一个** `quotedText` 填「当前选区」这一格：`renderEntry` 照旧只在这一格有字
   * 时才印 `选区：…`，引用条也照旧从清单里读回这一格——**屏幕上少一条的同时请求体里就少
   * 一段**，不是两处各判一次（调度端：「一字不差」）。标签「当前选区」「选区：」一个字没
   * 改：黄金合同钉着它们。
   */
  const selected = quotedText(selection);
  const drafts = session.drafts;

  /*
    照真的那一份书拼（`session.bookWork`）：看历史修改时 `planWork` 是内存里撤完那一份（fix1），这一轮发出去的开场要是照它拼，AI 读到的是一本「那一条还没采纳」
    的书，照着它提的改动对不上作者真的稿子（CONTROL 10-29：凡是从撤完那一份拼请求体的地方都要查）。
  */
  const work = useMemo<Work>(
    () => ({
      ...session.bookWork,
      chapters: session.bookWork.chapters.map((item) =>
        item.id in drafts ? { ...item, text: drafts[item.id] } : item,
      ),
    }),
    [session.bookWork, drafts],
  );

  // No chapter is no caret, and a list built from nowhere is empty rather than
  // wrong: every section is read out of the work at a position, and a work
  // with no chapters holds nothing at any position. `NarrativePoint` cannot
  // spell 「不在任何位置」, so this spells it the way the session does.
  const chapterId = chapter?.id ?? "";
  const caret = selection?.from ?? 0;
  /*
    这一轮开场带全文的那几档写作守则（作者 10-21 使用意见第 8 条，CONTROL 10-22 定：按作者发这一轮时在哪一页）。清单带出去（`ruleScopes`），
    发的时候照它填 `forwardedProps.ruleScopes`——开场里带了什么、告诉后端的是同一份。
  */
  const hasChapters = work.chapters.length > 0;
  const ruleScopes = useMemo(
    () => pageRuleScopes({ surface: session.surface, planPane: session.planPane, hasChapters }),
    [session.surface, session.planPane, hasChapters],
  );
  const base = useMemo(
    () => {
      const built = buildContextList(
        work,
        {
          at: { chapterId, beatId: session.beatId },
          selection: selected,
        },
        session.nowTimeId,
        /*
          前面那几章只带**结尾几段**（T5）。整章进整章出的毛病是「全有或全无」：前一章
          长过预算时作者一段上文都拿不到，而接着往下写最要紧的恰恰是上一章怎么收的。
          三段是「一个场面的收束」那个量级——两段常常只剩一句对话，四段往上就开始把
          预算吃回去了。

          **不写死在 `buildContextList` 里**：那个函数被黄金合同整份钉着（见那个选项上
          的注释）。
        */
        { tailParagraphs: TAIL_PARAGRAPHS, ruleScopes },
      );
      /*
        写作简报那几块（T5）和「笔记」那一段（09-30）**在这里合进来**，不在 `buildContextList` 里边：那个函数被
        `contracts/context-list-golden.json` 整份钉着（12 条 `toEqual` 比的是整个返回值），而合同这一单不许碰。理由与代价写在
        `writingBrief.ts` 的文件头上。插的位置照 `contextSections` 那张表的顺序（`assembleContextList`）。
      */
      const brief = buildWritingBrief(
        work,
        { chapterId, beatId: session.beatId },
        session.nowTimeId,
        { caret },
      );
      return assembleContextList(built, brief);
    },
    [work, chapterId, session.beatId, selected, session.nowTimeId, caret, ruleScopes],
  );

  /*
    第三个来源：浮窗里开着的卡（F5）。每个窗口（开着的、最小化的都算）当前那个标签页的卡——浮窗那一层只挂在创作页上，布局却在
    模块级 store 里，所以在故事计划 / 世界观页发问时它们照样在（窗口没关，只是这一页不画）。
  */
  const layout = useFloatLayout(session.planWork.packageName);
  const floats = useMemo(
    () => floatContextAdditions(layout, session.planWork),
    [layout, session.planWork],
  );

  /*
    第四个来源：故事计划「故事线」那一格（大纲）里选中的节点（作者 10-06：选中写回会话 `nodeId`，「正在参考」跟着它）。只在那一格
    算：别的页面上 `nodeId` 也会被设（搜索结果、跳转、正文光标所在那一段），那不是作者在大纲上指着它。
  */
  const pointedNodeId =
    session.surface === "plan" && session.planPane === "tree" ? session.nodeId : null;
  const selectedNode = useMemo(() => {
    if (pointedNodeId === null) return [];
    const addition = cardContext(session.planWork, { kind: "planNode", id: pointedNodeId });
    return addition === null ? [] : [addition];
  }, [pointedNodeId, session.planWork]);

  return useMemo(
    () =>
      applyContextOverrides(
        base,
        work,
        session.nowTimeId,
        session.contextOverrides,
        session.contextAdditions,
        floats,
        selectedNode,
      ),
    [
      base,
      work,
      session.nowTimeId,
      session.contextOverrides,
      session.contextAdditions,
      floats,
      selectedNode,
    ],
  );
}

/** What ＋添加设定 writes into the note box when the card turns at 此刻. */
/** 正文工具条底下那一行（拆章为什么拆不了、拆 / 合完了那一句和撤回，EXP-BATCH10 单 29）：同工具条那一行的底色和左右边距，字同剪贴板那一句。 */
const UNDER_TOOLBAR_ROW =
  "shrink-0 flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-(color:--c-ece4d9) bg-(color:--c-fffdf9) px-8 py-1.5 text-[12px] leading-5 text-(color:--c-8a6a3c)";
const UNDER_TOOLBAR_ACTION =
  "shrink-0 rounded-md px-2 py-0.5 font-medium text-(color:--c-9a5a00) hover:bg-(color:--c-f3e8d6) disabled:cursor-not-allowed disabled:opacity-50";

// ~~`splitExplanation`：拆章那个起名窗抬头底下那一句（单 29）~~——作者 11-12 重做，起名的大框换成线下面的小确认（`SplitConfirm`）。

/** 抬头底下那条状态格子的外观。两支共用，别让它们长得不一样。离上面 ~~`mt-4`~~ `mt-2`（11-19 抬头压矮，同抬头那一段）。 */
const STATUS_ROW =
  "mt-2 flex items-center gap-2 rounded-lg bg-(color:--c-faf7f1) px-3 py-2 text-[12px] text-(color:--c-9a8c7e)";

/** 正文先不能打字时那一句里「这一条要动什么」，按类说（单子 order-fe-preview-lock 第 2 条：「字可以按类微调，结构不变」）。 */
const TYPING_LOCK_WHAT: ReadonlyMap<string, string> = new Map([
  ["chapter.split", "要拆这一章"],
  ["chapter.merge", "要合并这几章"],
  ["beat.split", "要拆节拍"],
  ["beat.merge", "要合并节拍"],
  ["beat.range", "要改节拍的范围"],
  ["beat.add", "要在这一章新添节拍"],
]);

/**
 * 预览打字会让它作废的那几类时正文上方那一句（作者 11-01，`Session.typingLock`）。表里没有的类说「对着这一章的正文」。
 *
 * 出口说「退出 live mode」，~~单子原句的「退出预览」~~：那一颗只在正文那一族预览时有（右栏抬头那条横幅，`ChangePreviewBanner`），拆章 / 合章 /
 * 节拍这几类预览时屏幕上没有它；这时的出口是 live 卡抬头那一颗「退出 live mode」，别处锁着时那几句也这么说（`liveMode.ts` 的 `liveLockedStep`）。
 */
export function typingLockNote(kind: string): string {
  return `这一条${TYPING_LOCK_WHAT.get(kind) ?? "对着这一章的正文"}，打字会让它作废，预览时先不能打字。点「退出审阅」就能接着写。`;
}

// `TURNING_NOTE`（此刻正在转变的卡加进来时那一句）挪进了 `atMention.ts`：输入框里 @ 一张卡也带它，一句话一份。

/**
 * Why a row in any of the four ＋添加 pickers cannot be taken again.
 *
 * 已添加 is 「pinned by hand」, not 「on the list」: an entry the list brought in
 * on its own is still worth adding, because adding it is exactly what pins it
 * in place. Written once and handed to `TreePicker`, so the four pickers dim
 * the same way and say the same word.
 */
const ADDED_REASON = "已添加";

/**
 * Which rows of the shared chapter picker 「＋ 添加正文」 has already taken.
 *
 * What gets added is a whole chapter — a beat row hands back the chapter it
 * sits in and nothing else — so once a chapter is on the list its beats are
 * blocked with it. Left open they would be rows that click to nothing, which
 * is the same wrong answer as the chapter row itself.
 */
function addedChapterRowIds(
  session: ReturnType<typeof useSession>,
): ReadonlySet<string> {
  const chapters = new Set(
    session.contextAdditions
      .filter((entry) => entry.section === "text")
      .map((entry) => entry.id.slice("text:".length)),
  );
  const ids = new Set(chapters);
  session.planWork.chapters
    .filter((chapter) => chapters.has(chapter.id))
    .forEach((chapter) =>
      chapter.beats.forEach((beat) => ids.add(`${chapter.id}:${beat.id}`)),
    );
  return ids;
}

/**
 * What the ✎ next to an entry offers. An icon on its own said only 「something
 * happens to this row」; the word says which of the two it is, and 编辑 against
 * 添加 is also how the author reads off whether a line is already written
 * without opening the box.
 */
function noteAction(entry: ContextEntry): string {
  return entry.note.trim() === "" ? "添加说明文本" : "编辑说明文本";
}

/**
 * 这四类「＋ 添加」挑的是**卡**（作者 09-30：「如果现在有什么内容浮窗能够显示但是上下文中不支持（比如笔记），那么尽快添加相关类型在
 * 上下文中的支持」——浮窗开得了、手动挑不了的就是这四类）。行是浮窗目录里那一组（`cardPickerRows`，同一棵树），挑中的那张进哪一条、
 * 落哪一段问模板（`cardContext`）——**和浮窗开着它时是同一个条目 id、同一段**，一张卡既手动加了又开在浮窗里，清单上才并得成一行
 * （`applyContextOverrides` 按 id 并）。按钮上的词和框的抬头用同一个动词（「按钮的词和它点开那个框的抬头是同一个词」那条判据）。
 */
const CARD_PICKERS = {
  beat: { button: "＋ 添加节拍", title: "添加节拍", placeholder: "搜索节拍…" },
  line: { button: "＋ 添加故事线", title: "添加故事线", placeholder: "搜索故事线…" },
  // 文件夹（一段时间）也是一张卡，也能挑：它送的是说明 + 底下那几个时间点（`buildTimeEntry`），同浮窗开着它时。
  timeNode: { button: "＋ 添加时间点", title: "添加时间点或时间段", placeholder: "搜索时间点…" },
  note: { button: "＋ 添加笔记", title: "添加笔记", placeholder: "搜索笔记…" },
} as const satisfies Partial<Record<CardKind, { button: string; title: string; placeholder: string }>>;

type CardPicker = keyof typeof CARD_PICKERS;

function isCardPicker(section: AddSection): section is CardPicker {
  return section in CARD_PICKERS;
}

/**
 * 哪几个 ＋添加… 自己搭树，交给 `AddPicker`。
 *
 * `outline` 不是清单上的一个区——卷纲章纲和计划节点同住「计划」那一段。它在这里
 * 是一把选择器的名字，不是一个 `ContextSection["id"]`；两者同名会让人以为清单上
 * 该有第五段。挑卡的那四把（`CARD_PICKERS`）同理，名字是卡的类名，不是段名。
 */
type AddSection = "plan" | "outline" | "setting" | "material" | CardPicker | `skill:${SkillKind}`;

function ContextPanel({
  list,
  skills,
  onManageRules,
  only,
}: {
  list: ContextList;
  skills: ForcedSkillsSlot;
  /** 「写作守则」那一段底下那颗「管理写作守则」（作者 11-14 · B：原来在收起态那一行里）。不给就不摆。 */
  onManageRules?: () => void;
  /**
   * 弹窗里（第二期 2d）：每一组能收起 / 展开；`null` 是全部展开（点「共 N 项」），某一组是只展开它、别的收着（点了那一枚）。不给是原来那样、不能收。
   */
  only?: ContextSectionId | "skills" | null;
}) {
  const session = useSession();
  const [noting, setNoting] = useState<string | null>(null);
  const openAdd = useAddPicker(setNoting, skills);
  /**
   * 收着的那几组（`only`）：开弹窗那一刻定，之后作者自己点开、收起。点的那一组面板上不画（「选区邻近」：作者 09-19 起摊开的清单不画那一段，字照旧送出去）时照「共 N 项」
   * 全部展开——~~只展开它~~，展开的是一个看不见的组，屏幕上一组都没开。
   */
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => {
    const drawn = [...list.sections.filter((section) => section.id !== "passage").map((section) => section.id as string), "skills"];
    if (only === undefined || only === null || !drawn.includes(only)) return new Set();
    return new Set(drawn.filter((id) => id !== only));
  });
  const foldOf = (id: string): SectionFold | undefined =>
    only === undefined
      ? undefined
      : {
          open: !closed.has(id),
          onToggle: () =>
            setClosed((held) => {
              const next = new Set(held);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            }),
        };

  // ~~两本账的总条数~~——换章不跟着变（作者 2026-09-14）。数的是这一份清单上动过的行，见
  // `manualChangeCount` 头上。
  const touched = manualChangeCount(
    list,
    session.contextOverrides,
    session.contextAdditions,
  );

  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-(color:--c-e4d9cb) bg-(color:--c-fffaf1) px-3 py-2">
        <span className="min-w-0 flex-1 text-[12px] leading-4 text-(color:--c-8c7860)">
          {touched === 0
            ? "基于当前选区自动计算"
            : `已手动改动 ${touched} 处`}
        </span>
        <TinyButton
          onClick={session.resetContext}
          disabled={touched === 0}
          aria-label="重置上下文清单"
          className={
            touched === 0
              ? "cursor-default text-(color:--c-c6bcae)"
              : "text-(color:--c-8b5716) hover:bg-(color:--c-f6ead6)"
          }
        >
          重置 <Glyph name="history" />
        </TinyButton>
      </div>

      {/*
        **已知：这一整块在第一轮对话之前作者看不到。** 「上下文」那张卡挂在协作那一格的
        某一轮上，刚开的书右栏只有「历史」（「这本书还没有过协作记录」），清单一个区都不
        渲染——2026-09-19 自查时在真浏览器里撞到的（截图与读数在那一单的收尾里）。

        **这一单不动它**（CONTROL 裁决）：它是早就在的行为，要动就是「空对话时清单也渲染」，
        那是另一件事。写在这里是因为它影响一条今天刚定的口径——「前情提要」默认勾上，而作者
        在发第一句话之前既看不到也改不了这个默认。

        **「选区邻近」（~~「光标前后原文」~~，09-30 改名）不画在摊开的面板上，但照旧送出去**（作者 2026-09-19：「这部分直接去掉吧，
        不用显示在界面上，实际你自己带在上下文里就行了」）。

        所以过滤只发生在**画**这一层：`list` 里那一段一个字没动，`renderContextList` 照旧
        把它拼进送出去的文字（判据分成两条，一条问面板上找不到它、一条问送出去的文字里它
        还在）。

        **代价照实说**：看不见就勾不掉了，它照样按 `PASSAGE_RADIUS` 占字数预算。这是作者
        要的——他要的是屏幕上少一块，不是模型少一块材料。
      */}
      {list.sections
        .filter((section) => section.id !== "passage")
        .map((section) => (
        <Fragment key={section.id}>
          <ContextSectionBlock
            section={section}
            at={list.focus}
            noting={noting}
            setNoting={setNoting}
            onAdd={openAdd}
            onManageRules={onManageRules}
            fold={foldOf(section.id)}
          />
          {section.id === SKILLS_AFTER && <ForcedSkillsBlock skills={skills} onAdd={(kind) => openAdd(`skill:${kind}`)} fold={foldOf("skills")} />}
        </Fragment>
      ))}

      {/*
        这里原本有一颗「预览实际上下文清单」，点开是一整块 `renderContextList(list)`
        的原文。作者 2026-09-09 点名删掉了它。

        **原文并没有从界面上消失**：发过一轮之后，那一轮送出去的清单原文在协作那一段
        的「展开本轮明细 → 本轮上下文清单」里，而且那一份是**真的发出去的那一份**
        （`round.contextText`），比这颗按钮预览的「现在如果发会是什么」更准。这颗按钮
        是发之前的一次彩排，作者要的信息在发之后有更硬的来源，所以撤掉不亏。

        上面那些分段的行还在：作者要挑要勾的东西一直在那儿，撤掉的只是这一大块原文。
      */}

    </>
  );
}

function ContextSectionBlock({
  section,
  at,
  noting,
  setNoting,
  onAdd,
  onManageRules,
  fold,
}: {
  section: ContextSection;
  /**
   * 这一份清单是在哪一点上算出来的。**取 `list.focus`，不在行里另找一份。**
   *
   * `buildContextList` 把入参的 `at` 原样放回 `focus`（`contextList.ts`），所以它
   * 就是「计划」那一段各行的来由本身。行里若改读 `useChapter()`，拿到的是
   * `chapterOf` 兜底后的章——章 id 失效时它退回第一章，那时行上会印出一个和这份
   * 清单无关的序号；而 `session.chapterId` 是 `string | null`，也不是一个落点。
   */
  at: NarrativePoint;
  noting: string | null;
  setNoting: (id: string | null) => void;
  onAdd: (section: AddSection) => void;
  onManageRules?: () => void;
  /** 弹窗里这一组收着 / 展开（`SectionFold`）；收着只剩块头。 */
  fold?: SectionFold;
}) {
  const session = useSession();
  const openPicker = usePicker();

  return (
    // `data-context-section`：点标签那一排里这一段那一枚，摊开后滚到这里（`NextRoundCard` 的 `reveal`）。
    <section aria-label={section.title} data-context-section={section.id} className="mb-4">
      <SectionHeading title={section.title} hint={section.hint} fold={fold} />
      {fold?.open !== false && (
      <>

      {section.id === "selection" ? (
        <SelectionCard section={section} />
      ) : (
        <div className="space-y-1.5">
          {section.entries.map((entry) => (
            <ContextRow
              key={entry.id}
              entry={entry}
              at={at}
              noting={noting === entry.id}
              setNoting={setNoting}
            />
          ))}
          {section.entries.length === 0 && <EmptySection />}
        </div>
      )}

      {section.more > 0 && (
        <div className="mt-1 px-1 text-[12px] text-(color:--c-a99e92)">
          还有 {section.more} 条，可从下方添加
        </div>
      )}

      {section.id !== "selection" && (
        <div className="mt-1.5 flex flex-wrap justify-end gap-1">
          {section.id === "plan" && (
            <>
              <AddButton label="＋ 添加计划节点" onClick={() => onAdd("plan")} />
              <AddButton label="＋ 添加大纲" onClick={() => onAdd("outline")} />
              {/* 故事线、时间点（09-30）：它们进的也是「计划」这一段（`buildLineEntry` / `buildTimeEntry`），同浮窗开着它们时。 */}
              <AddButton label={CARD_PICKERS.line.button} onClick={() => onAdd("line")} />
              <AddButton label={CARD_PICKERS.timeNode.button} onClick={() => onAdd("timeNode")} />
            </>
          )}
          {section.id === "text" && (
            <>
              <AddButton
                label="＋ 添加正文"
                onClick={() =>
                  openPicker({
                    kind: "chapter",
                    title: "添加哪一章正文",
                    current: null,
                    unavailable: {
                      ids: addedChapterRowIds(session),
                      reason: ADDED_REASON,
                    },
                    onPick: (point) =>
                      session.addContextEntry({
                        id: `text:${point.chapterId}`,
                        section: "text",
                      }),
                  })
                }
              />
              {/* 节拍（09-30）：送的是那一拍那一截正文（`buildBeatEntry`），落在正文这一段，同浮窗开着它时。 */}
              <AddButton label={CARD_PICKERS.beat.button} onClick={() => onAdd("beat")} />
            </>
          )}
          {section.id === "setting" && (
            <AddButton label="＋ 添加设定" onClick={() => onAdd("setting")} />
          )}
          {section.id === "material" && (
            <AddButton label="＋ 添加参考资料" onClick={() => onAdd("material")} />
          )}
          {section.id === "note" && (
            <AddButton label={CARD_PICKERS.note.button} onClick={() => onAdd("note")} />
          )}
          {section.id === "rule" && onManageRules !== undefined && (
            // 可访问名照旧「管理写作守则」（原来收起态那一行里那一颗）；挪到这里以后看得见的字也写全，这张卡里按钮不少。
            <AddButton label="管理写作守则" onClick={onManageRules} />
          )}
        </div>
      )}
      </>
      )}
    </section>
  );
}

/** 这一轮直接带上的技能，从 `NextRoundCard` 递到摊开那一段里技能那一块（小签、底下那两颗「＋ 添加内置技能」「＋ 添加外部技能」）。 */
type ForcedSkillsSlot = {
  picked: readonly ForcedSkill[];
  onChange: Dispatch<SetStateAction<readonly ForcedSkill[]>>;
};

/** 清单每一区的块头：区名在左，提示（「3 项」「约 1.2 万字」）在右。技能那一块（`ForcedSkillsBlock`）也用这一个——同一个样子。 */
/** 弹窗里一组能收起 / 展开（第二期 2d，作者 11-15「点具体某个胶囊时……其它的都 toggle 关闭了，只有点击的该分类展开」）：给了就把区名换成一颗开关。 */
type SectionFold = { open: boolean; onToggle: () => void };

function SectionHeading({ title, hint, fold }: { title: string; hint: string; fold?: SectionFold }) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-2 px-0.5">
      {fold === undefined ? (
        <div className="text-[12px] font-semibold tracking-[0.08em] text-(color:--c-9a8d81)">{title}</div>
      ) : (
        <button
          type="button"
          aria-expanded={fold.open}
          data-context-fold=""
          onClick={fold.onToggle}
          className="flex items-center gap-1 rounded text-[12px] font-semibold tracking-[0.08em] text-(color:--c-9a8d81) transition hover:text-(color:--c-6b6157)"
        >
          <Caret open={fold.open} className="text-[9px]" />
          {title}
        </button>
      )}
      {hint !== "" && (
        <div className="text-[12px] text-(color:--c-a99e92)">{hint}</div>
      )}
    </div>
  );
}

/**
 * 摊开时「技能」那一块（作者 10-10：「上下文展开时，技能也应像其他部分一样在内部显示」「应该在写作守则的下面显示「技能」，然后下方
 * 一行有「＋ 添加技能」」）。
 *
 * - 和别的区是兄弟（`ContextPanel` 里同一层）：块头（`SectionHeading`）、块间距（`mb-4`）、空着时那一句（`EmptySection`）、底下右对齐
 *   那一排「＋ …」（`AddButton`）都是同一份。
 * - 点了的画成小签带 ×（点 × 这一轮不带它）；最多 3 项、只管这一轮（后端收下那一轮就清空，422 时留着），这些照旧。
 * - 底下两颗「＋ 添加内置技能」「＋ 添加外部技能」（作者 10-11：「「添加技能」改为「添加内置技能」，旁边再加上「添加外部技能」」，
 *   ~~一颗「＋ 添加技能」~~），各点开一个全局框（`PickerHost` 的 `kind: "skills"`，`source` 分两类），同别的区那几颗「＋ 添加…」。
 *   小签、块头的「N 项」、收着时摘要那一行不分类，两类混在一排。一轮最多 3 项是两类合起来算（`skillPickerRows`）。
 *   ~~块里一颗「＋ 选技能」、点开一个
 *   贴着它的下拉~~（`ForcedSkillsRow`，已删：作者 10-10「选技能部分也弹出一个全局modal」）。~~按钮放进「计划」那一排~~：作者
 *   10-10 先这么说、随后更正「我看错了，按钮不应该放在一起」。
 * - **紧跟在「写作守则」下面**（`SKILLS_AFTER`，作者 10-10 更正）。这是「屏幕次序 = 送出次序」那条规矩（`contextSections`）的
 *   例外：技能正文是后端附在整份清单之后的（`backend/agent.py` 的 `round_text`，`forced_skills_section` 在 `context_text` 后面），
 *   挪不到守则紧后面；它也不是清单上的一段，不在 `contextSections` 那张表里。屏幕上挨着守则，是因为两样都在说「这一轮照什么做」。
 *   ~~排在最后（「笔记」后面），照送出顺序~~：CONTROL 10-10 定过一次，作者更正推翻了。收着时摘要那一行同一个位置。
 */
function ForcedSkillsBlock({ skills, onAdd, fold }: { skills: ForcedSkillsSlot; onAdd: (kind: SkillKind) => void; fold?: SectionFold }) {
  const { picked, onChange } = skills;
  return (
    <section aria-label="技能" data-forced-skills="" className="mb-4">
      <SectionHeading title="技能" hint={`${picked.length} 项`} fold={fold} />
      {fold?.open === false ? null : picked.length === 0 ? (
        <EmptySection />
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {picked.map((skill) => (
            <span
              key={skill.id}
              data-forced-skill={skill.id}
              className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-(color:--c-f1e6d5) py-0.5 pl-2 pr-0.5 text-[12px] leading-5 text-(color:--c-6b4f2a)"
            >
              <span className="min-w-0 truncate">{skill.name}</span>
              <button
                type="button"
                aria-label={`这一轮不带技能「${skill.name}」`}
                // 按函数改：同一拍里这一轮刚被后端收下、清空了，不拿一份旧的把清掉的几项写回来。
                onClick={() => onChange((current) => current.filter((one) => one.id !== skill.id))}
                className="grid h-5 w-5 shrink-0 place-items-center rounded text-(color:--c-a0866a) transition hover:bg-(color:--c-e8d8c1) hover:text-(color:--c-6b4f2a)"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {/* 同 `ContextSectionBlock` 底下那一排（右对齐）。动词照这一面板的「添加」（作者 09-11；CONTROL 10-10 不为它开例外）。 */}
      {fold?.open !== false && (
        <div className="mt-1.5 flex flex-wrap justify-end gap-1">
          {SKILL_KINDS.map((kind) => (
            <AddButton key={kind.id} label={SKILL_PICKERS[kind.id].button} onClick={() => onAdd(kind.id)} />
          ))}
        </div>
      )}
    </section>
  );
}

/** 清单里空着的那一区那一句。「当前选区」那一区空着（书里还没有章）也说这一句，同一个长相。 */
function EmptySection() {
  return (
    <div className="rounded-xl border border-dashed border-(color:--c-ded4c9) px-3 py-2.5 text-[12px] text-(color:--c-a99e92)">
      这一区暂时没有内容
    </div>
  );
}

/**
 * 清单每一区底下那一颗「＋ 添加…」。
 *
 * 原来它还带着 `disabled` / `hint` 两个口，用来把「＋ 添加大纲」画成一颗按不动的、
 * 后面缀着「—— 尚未支持 ——」的灰按钮。卷纲章纲落地之后没有第二个这样的口子了，
 * 那两个口跟着删掉——留着一条没有调用方的失效路径，下一个人得先证明它不会被走到。
 */
function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <TinyButton
      onClick={onClick}
      aria-label={label}
      className="text-(color:--c-8b5716) hover:bg-(color:--c-f6ead6)"
    >
      {label}
    </TinyButton>
  );
}

/** ①当前选区 — the words under the caret, never ticked off. */
function SelectionCard({ section }: { section: ContextSection }) {
  const entry = section.entries[0];
  /*
    书里还没有章：没有光标可言，这一区是空的（`contextList.ts` 的 `selectionSection`，2026-10-01）。照别的空区那一句说，
    ~~`return null`~~——那样屏幕上只剩一行孤零零的「当前选区」抬头，看着像少画了什么。
  */
  if (entry === undefined) return <EmptySection />;
  if (entry.detail.kind !== "selection") return null;
  return (
    <div className="rounded-xl border border-(color:--c-e1d4c3) bg-white p-3">
      <div className="text-[12px] text-(color:--c-a0958a)">{entry.detail.where}</div>
      <p className="mt-1 text-[13px] leading-5 text-(color:--c-514840)">
        {entry.detail.text.trim() === ""
          ? "还没有选中任何文字。"
          : entry.detail.text}
      </p>
    </div>
  );
}

function ContextRow({
  entry,
  at,
  noting,
  setNoting,
}: {
  entry: ContextEntry;
  at: NarrativePoint;
  noting: boolean;
  setNoting: (id: string | null) => void;
}) {
  const session = useSession();
  const openPicker = usePicker();
  const card = entry.detail.kind === "card" ? entry.detail : null;
  /*
    这一行**念出来**叫什么。看得见的标题照旧只有名字（作者 2026-09-19 要的就是卡名）。

    「此刻在场与称谓」（10-06 起叫「此刻在场」，称谓删了）拆成一人一条之后，同一个名字在屏幕上有两条：一条是那张设定卡
    （「关联设定与关系」），一条是在场名单里的他。两条各自带一颗勾选、一颗「添加说明
    文本」——**可及名字一样的话，读屏的人听到两个「选中 沈砚」，分不出哪个是哪个**，
    而这两颗管的是两件事（发不发那张卡的描述 / 发不发这个人在名单里）。所以在场那一族
    的可及名字上补一句限定，屏幕上一个字不多。
  */
  const spokenTitle = entry.section === "cast" ? `${entry.title}（此刻在场）` : entry.title;
  /**
   * 「第 N / M 处」——PRD 08-14 §150 的后半句：「在正文一侧看得到「这是第 N / M 处」」。
   *
   * 只对「计划」那一段的行算。算法就是 `model.ts` 的 `refOrdinalAt`，不在这里另写一
   * 个「按章数一遍」的：M 是**这个节点全部对应处的条数**，不是落在本章的那几处的
   * 条数，两者在一个三处、只有两处落在本章的节点上就分了叉。
   *
   * 三种不印：
   *
   * - 节点查不到——作者手动加进来的别处节点，它在这份 `planWork` 里没有对应处可数。
   * - `refOrdinalAt` 交回 `null`——这一行是上级安排（`contextList.ts` 的
   *   `reason: "上级安排"`），光标这一点没落在它自己的任何一处上。**不许当成 0 处照
   *   印「第 0 / M 处」**，也不许退回去按章重算一个凑上：没有「这一处」就是没有。
   * - `total === 1`——「第 1 / 1 处」没有别的处可以拿来比，不回答任何问题。
   *   （与 08-15-outline-drilldown-view/design.md 里「单处对应不显示 N/M」一致。）
   *
   * 光标在节拍上和不在节拍上是两种答案：`spanCovers` 拿 `narrativeIndex` 比槽位，
   * 章级的点落在章自己那一格上，盖不住章里某个节拍的区间——所以一个节拍级的对应处
   * 只有光标落在那个节拍上才算「当前这一处」。`at` 因此整点带下来，`beatId` 不能丢。
   *
   * 算在 UI 里、算完就画：这个序号是给作者看的，不进 `entry.title` / `sendTitle`，
   * 也不进发给模型的那一份——那一份由 `contracts/context-list-golden.json` 钉着。
   */
  const planNode =
    entry.detail.kind === "plan"
      ? nodeById(session.planWork, entry.detail.nodeId)
      : undefined;
  const ordinal =
    planNode === undefined
      ? null
      : refOrdinalAt(session.planWork, planNode, at);
  const placeLabel =
    ordinal === null || ordinal.total === 1
      ? ""
      : `第 ${ordinal.index} / ${ordinal.total} 处`;
  const reVersioned =
    session.contextOverrides[entry.id]?.moments !== undefined;
  const changingNow = entry.reason === "此刻正在改变";
  /**
   * 「用于写纸色、封缄、辨伪」——这一条为什么会被自动带进清单。**只有资料条目有。**
   *
   * 闸门认的是 `entry.section === "material"`，**不是「`reason` 非空」**。`reason`
   * 一个字段两用：设定卡那一支装的是 `此刻正在改变` / `此刻成立` 这类状态词（上一行
   * `changingNow` 读的就是它），只判非空会把状态词也当成来由再印一遍，而「此刻正在
   * 改变」在同一行上已经有自己的位置了。把 `reason` 拆成两个字段是另一单的事，这里
   * 先用 `section` 挡住。
   *
   * 取的是 `entry.reason` 本身，不从 `entry.detail.useWhen` 就地再拼一遍。那句话是
   * 算好了跨端对齐的：`contextList.ts` 的 `materialSection` 与后端 `context_list.py`
   * 出的是同一句，`contracts/context-list-golden.json` 把它钉死。在这里重拼等于开出
   * 第二个说法——哪天两边的拼法分了叉，屏幕上照样看不出来。
   *
   * 先落成一个值再用，是为了让闸门和印出来的字读的是同一份：分成两处各读一次
   * `entry.reason`，改了印的那一处、闸门还照旧拿原值判，这一行会静静地换掉内容而
   * 没有任何一条断言够得着。
   */
  const whyHere = entry.section === "material" ? entry.reason : "";

  /** Which moment the 「◷ …」 label points at — the version actually in force. */
  const inForce = card?.versions.at(-1)?.asOf ?? null;

  const jumpToCard = () => {
    if (card === null) return;
    session.setSurface("world");
    session.setWorldPane("setting");
    if (card.cardKind === "relation") {
      session.setSettingView("relation");
      session.setRelationId(card.cardId);
    } else {
      session.setSettingView("concept");
      session.setConceptId(card.cardId);
    }
    session.setWorldTimeId(inForce);
  };

  /** The 计划 rows are also how the author gets back to the arrangement itself. */
  const jumpToPlan = () => {
    if (entry.detail.kind !== "plan") return;
    const node = nodeById(session.planWork, entry.detail.nodeId);
    if (node === undefined) return;
    session.setSurface("plan");
    session.setPlanPane("tree");
    session.setLineId(node.lineId);
    session.setPlanFocus(node.parentId);
    session.setNodeId(node.id);
  };

  const pickMoments = () => {
    if (card === null) return;
    const found = tensedCardById(session.planWork, card.cardId);
    if (found === undefined) return;
    openPicker({
      kind: "moments",
      title: `${entry.title} · 取哪几刻的版本`,
      card: found.card,
      now: session.nowTimeId,
      current: card.moments,
      onPick: (ids) => session.setContextMoments(entry.id, ids),
    });
  };

  return (
    <div
      role="group"
      aria-label={entry.title}
      // 「上下文」卡折叠态里点某一条，摊开之后要滚到**那一条**（B9-2）。滚动那一头按这个属性
      // 找落点，不靠行号、不靠标题——标题会重名，行号会随清单重算而变。
      data-context-entry={entry.id}
      className={`rounded-xl border p-3 ${
        entry.available
          ? entry.included
            ? "border-(color:--c-e1d4c3) bg-white"
            : "border-transparent bg-(color:--c-eeeae5) opacity-70"
          : "border-dashed border-(color:--c-ded4c9) bg-(color:--c-f3efe9) opacity-70"
      }`}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={entry.included && entry.available}
          disabled={!entry.available}
          aria-label={`选中 ${spokenTitle}`}
          onChange={(event) =>
            session.setContextIncluded(entry.id, event.target.checked)
          }
          className="mt-0.5 accent-(color:--c-b87819)"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5">
            {entry.pinned && (
              <span title="手动添加，固定不动" aria-label="手动添加">
                📌
              </span>
            )}
            {entry.detail.kind === "plan" ? (
              <button
                type="button"
                onClick={jumpToPlan}
                aria-label={`去计划页查看 ${entry.title}`}
                className="min-w-0 flex-1 truncate text-left text-[13px] font-medium text-(color:--c-514840) hover:text-(color:--c-8b5716)"
              >
                {entry.title}
              </button>
            ) : (
              <span className="min-w-0 flex-1 text-[13px] font-medium text-(color:--c-514840)">
                {entry.title}
              </span>
            )}
            {entry.float === true && (
              /*
                浮窗里正开着这张卡（F5）。窗口图标 + 「浮窗」两个字，读屏听到的是「来自浮窗」。这一行**没有 ×**：要拿掉就关掉那个
                标签页、或在那一页换一张卡（手动加过的另有 📌 和 ×，× 拿掉的是手动那一笔，浮窗开着它就还在）。
              */
              <span
                data-context-float=""
                title="浮窗里开着这张卡。关掉那个标签页、或换一张卡，这一行就拿掉"
                className="inline-flex shrink-0 items-center gap-0.5 self-center rounded-full bg-(color:--c-f3ece2) px-1.5 text-[11px] leading-4 text-(color:--c-8c7860)"
              >
                <Glyph name="floatWindow" />
                <span aria-hidden="true">浮窗</span>
                <span className="sr-only">来自浮窗</span>
              </span>
            )}
            {entry.badge !== "" &&
              (card === null ? (
                <span className="shrink-0 text-[12px] text-(color:--c-a0958a)">
                  {entry.badge}
                </span>
              ) : (
                /*
                  ~~时间那一格本来是一颗带点线下划线的按钮，点了跳转。~~ **2026-09-19 作者改了**
                  （「时间节点本身去掉超链接……在时间旁边有一个编辑笔 icon 一个右上箭头跳转
                  icon」）：这一格回到**纯文字**，两件事各给一颗只有图标的小钮摆在它旁边。

                  为什么这样更清楚：一格字同时兼着「这是哪一刻」和「点我跳过去」，作者得先猜
                  它点不点得动；拆开之后字就是字，能点的长得像按钮。
                */
                <span
                  className="shrink-0 px-1 text-[12px] text-(color:--c-a0958a)"
                  aria-label={`${entry.title} · ${entry.badge}`}
                >
                  {entry.badge}
                </span>
              ))}
            {card !== null && (
              /*
                时间旁边那两颗。**只有图标、没有字**——底下那一排里已经有一颗带字的
                「✎ 添加说明文本」，两颗靠位置和可及名字分开（判据认的就是 `aria-label`）。
              */
              <span className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={pickMoments}
                  aria-label={`为 ${entry.title} 选取时间节点`}
                  title="选取时间节点"
                  className="grid h-5 w-5 place-items-center rounded text-[12px] text-(color:--c-9a8d81) transition hover:bg-(color:--c-f5f1eb) hover:text-(color:--c-5c554e)"
                >
                  <Glyph name="write" />
                </button>
                <button
                  type="button"
                  onClick={jumpToCard}
                  aria-label={`跳到 ${entry.title}`}
                  title="跳到这张卡"
                  className="grid h-5 w-5 place-items-center rounded text-[12px] text-(color:--c-8b5716) transition hover:bg-(color:--c-f6ead6)"
                >
                  <Glyph name="arrow" />
                </button>
              </span>
            )}
            {placeLabel !== "" && (
              <span className="shrink-0 text-[12px] text-(color:--c-a0958a)">
                {placeLabel}
              </span>
            )}
          </div>

          {changingNow && (
            <div className="mt-1 text-[12px] text-(color:--c-9a5a00)">此刻正在改变</div>
          )}

          {/*
           * 自成一行，排在正文摘要前面，也不并进 `RowExcerpt`：摘要说的是「这张卡里
           * 写了什么」，这一行说的是「它为什么在这里」，两件事挤成一段，作者就分不出
           * 哪半句是卡的内容。样式也是故意错开的（11px、另一种灰），不跟摘要一样。
           *
           * 空串整行不出现——「用于」后面没有东西的时候，这一行没有话可说。
           *
           * `role="note"` 不是为测试挂的把手：这一行是旁注，既不是标题也不是正文，读屏
           * 的人也该听得出它是附带的一句。它顺带才是「空串不出行」唯一验得着的形状——
           * 空串真印出来是一个没有字的元素，只按文字找是找不着的。
           */}
          {whyHere.trim() !== "" && (
            <p role="note" className="mt-1 text-[11px] leading-4 text-(color:--c-a0958a)">
              {whyHere}
            </p>
          )}

          {card === null ? (
            <RowExcerpt entry={entry} />
          ) : (
            <div className="mt-1 space-y-0.5">
              {card.versions.map((version, index) => (
                <p
                  key={`${version.at ?? "初始"}-${index}`}
                  className="text-[12px] leading-4 text-(color:--c-958a80)"
                >
                  {version.order === ""
                    ? version.text
                    : `${version.order}（${version.name}）：${version.text}`}
                </p>
              ))}
            </div>
          )}

          {entry.note.trim() !== "" && !noting && (
            <p className="mt-1.5 text-[12px] leading-4 text-(color:--c-8b5716)">
              ↳ {entry.note}
            </p>
          )}

          {noting && (
            <textarea
              autoFocus
              aria-label={`${entry.title} 的说明`}
              value={entry.note}
              onChange={(event) =>
                session.setContextNote(entry.id, event.target.value)
              }
              onBlur={() => setNoting(null)}
              rows={2}
              placeholder="写一句说明，随这一项一起送出"
              className="mt-1.5 w-full rounded-lg border border-(color:--c-ded4c9) bg-white p-2 text-[12px] leading-4 text-(color:--c-514840)"
            />
          )}

          {/*
            手动加的那一行（📌）**勾不动的时候也拿得掉**（09-30）：~~这一排整个跟着 `available` 藏~~——空的章纲 / 卷纲、空笔记、还没落进
            正文的节拍，手动加进来就只剩「重置」一条路拿掉（连带把别的改动一起清掉）。说明、退回默认版本照旧只给勾得动的行：一行发不出去的
            东西，写说明也没处送。
          */}
          {(entry.available || entry.pinned) && (
            <div className="mt-1 flex flex-wrap items-center justify-end gap-0.5">
              {entry.available && (
                <TinyButton
                  onClick={() => setNoting(noting ? null : entry.id)}
                  // The row is still what tells two of these apart, so the name
                  // keeps the title — but it now carries the visible wording
                  // too, or the words next to the ✎ would be the one thing a
                  // screen reader could not hear.
                  aria-label={`为 ${spokenTitle} ${noteAction(entry)}`}
                  className="px-1.5 py-1 text-(color:--c-9a8d81) hover:bg-(color:--c-f5f1eb)"
                >
                  <Glyph name="write" />
                  {noteAction(entry)}
                </TinyButton>
              )}
              {/*
                ~~「选取时间节点」那颗文字按钮本来在这一排。~~ **2026-09-19 挪到时间那一格
                旁边**，变成只有图标的 ✎（作者原话见上面 badge 那一段）。这一排从此不再有它。
              */}
              {entry.available && reVersioned && !entry.pinned && (
                <TinyButton
                  onClick={() => session.clearContextMoments(entry.id)}
                  aria-label={`把 ${entry.title} 的版本退回默认`}
                  className="px-1.5 py-1 text-(color:--c-8b5716) hover:bg-(color:--c-f6ead6)"
                >
                  <Glyph name="history" />
                </TinyButton>
              )}
              {entry.pinned && (
                <TinyButton
                  onClick={() => session.removeContextEntry(entry.id)}
                  aria-label={`移除 ${entry.title}`}
                  className="px-1.5 py-1 text-(color:--c-9a8d81) hover:bg-(color:--c-f5f1eb)"
                >
                  <Glyph name="close" />
                </TinyButton>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * One line of what a non-card entry actually holds.
 *
 * A chapter shows only where the selection fell, never its text: the whole
 * chapter is what is being sent, and pouring it into a 316px column would bury
 * every other section under it. The 字数 badge is what the author judges it by.
 *
 * 纲目跟计划节点一样给正文的头两行：它本来就短，而作者勾它的时候要认的正是「这一
 * 卷写的是哪一段」——只给标题的话，卷纲和章纲在清单上看着一模一样。
 */
function RowExcerpt({ entry }: { entry: ContextEntry }) {
  const detail = entry.detail;
  const text =
    detail.kind === "plan"
      ? detail.body
      : detail.kind === "outline"
        ? detail.body
        : detail.kind === "chapter"
          ? detail.current && detail.beatTitle !== null
            ? `选区在「${detail.beatTitle}」这一节拍`
            : ""
          : detail.kind === "material"
            ? detail.body
            : // 浮窗带进来的那几种（F5）。节拍同章：送的是整一截正文，这一栏里只看字数，不摊开。
              detail.kind === "line"
              ? detail.nodes.map((node) => node.label).join("、")
              : detail.kind === "time" || detail.kind === "note"
                ? detail.body
                : "";
  if (text.trim() === "") return null;
  return (
    <p className="mt-1 line-clamp-2 text-[12px] leading-4 text-(color:--c-958a80)">
      {text}
    </p>
  );
}

/**
 * ＋ 添加其他… for the sections the shared pickers do not already cover.
 *
 * 正文 reuses the chapter picker as it stands; the rest hand their rows to the same `TreePicker`, so search, folding and
 * dismissal stay one implementation. ~~build their rows here~~——行生成器 09-29 挪进了 `pickers.ts`（`planNodePickerRows` /
 * `outlinePickerRows` / `materialPickerRows` / `settingPickerRows`，原样搬），这里只管选中之后进上下文。
 *
 * **框由 `PickerHost` 画**（`kind: "rows"`），盖在整个页面上，同「＋ 添加正文」那一把。~~从前这里是一个组件，直接画
 * `TreePicker`~~——它是 `absolute inset-0` 的一层，画在右栏里只盖得住右栏：520px 的框左边被栏裁掉一截、右边伸出屏幕（09-30 真浏览器里
 * 量的）。所以这里交回的是「按下哪一颗就开哪一把」，行在按下那一刻算。
 */
function useAddPicker(onNote: (id: string | null) => void, skills: ForcedSkillsSlot): (section: AddSection) => void {
  const session = useSession();
  const openPicker = usePicker();
  return (section) => {
    if (section === "skill:builtin" || section === "skill:file") {
      /*
        「＋ 添加内置技能」「＋ 添加外部技能」（作者 10-10 23:5x：「选技能部分也弹出一个全局modal」；10-11 分两类）。不进清单：点名的技能随这一轮走
        （`forwardedProps.forcedSkillIds`），画在「技能」那一块（`ForcedSkillsBlock`）。行由框自己现读（`PickerHost` 的 `kind: "skills"`）。
        按函数改：框开着的时候这一轮刚被后端收下、清空了，不拿打开时那一份把清掉的几项带回来。
        ~~点上之后滚到技能那一块、新小签亮一下~~（CONTROL 10-10，那时按钮在「计划」那一排、和技能那一块隔着好几区）：作者 10-10 更正
        之后按钮就在那一块底下，点完小签就出在按钮上面，不用滚，这一样撤了。
      */
      openPicker({
        kind: "skills",
        source: section === "skill:builtin" ? "builtin" : "file",
        picked: skills.picked,
        onPick: (skill) => skills.onChange((current) => withForcedSkill(current, skill)),
      });
      return;
    }
    const work = session.planWork;
    const listed = new Set(session.contextAdditions.map((entry) => entry.id));
    /** 已经手动加过的那几行照旧在，只是挑不动（`idOf`：这一行挑中了会是哪一条条目；认不出是 `null`）。 */
    const added = (rows: PickerRow[], idOf: (rowId: string) => string | null) => ({
      ids: new Set(
        rows
          .filter((row) => {
            const id = idOf(row.id);
            return id !== null && listed.has(id);
          })
          .map((row) => row.id),
      ),
      reason: ADDED_REASON,
    });

    if (isCardPicker(section)) {
      const words = CARD_PICKERS[section];
      const rows = cardPickerRows(work, section);
      // 挑中的那一行 → 那张卡 → 它进哪一条（模板说，同浮窗那一路）。抬头、分格那几行认不出卡，是 `null`。
      const additionOf = (rowId: string) => {
        const card = rowCard(rowId);
        return card === null ? null : cardContext(work, card);
      };
      openPicker({
        kind: "rows",
        title: words.title,
        placeholder: words.placeholder,
        rows,
        unavailable: added(rows, (id) => additionOf(id)?.id ?? null),
        onPick: (id) => {
          const addition = additionOf(id);
          if (addition !== null) session.addContextEntry(addition);
        },
      });
      return;
    }

    if (section === "plan") {
      const rows = planNodePickerRows(work);
      openPicker({
        kind: "rows",
        title: "添加计划节点",
        placeholder: "搜索计划节点…",
        rows,
        unavailable: added(rows, (id) => `plan:${id}`),
        onPick: (id) => session.addContextEntry({ id: `plan:${id}`, section: "plan" }),
      });
      return;
    }

    if (section === "outline") {
      const rows = outlinePickerRows(work);
      openPicker({
        kind: "rows",
        title: "添加卷纲与章纲",
        placeholder: "搜索卷或章…",
        rows,
        unavailable: added(rows, (id) => `plan:outline:${id}`),
        // `id` 已经是 `volume:v1` / `chapter:c1`，接上前缀正好是
        // `buildOutlineEntry` 给那一行的 id，也正好是 `manualEntry` 认的形状。
        onPick: (id) => session.addContextEntry({ id: `plan:outline:${id}`, section: "plan" }),
      });
      return;
    }

    if (section === "material") {
      const rows = materialPickerRows(work);
      openPicker({
        kind: "rows",
        title: "添加参考资料",
        placeholder: "搜索参考资料…",
        rows,
        unavailable: added(rows, (id) => `material:${id}`),
        onPick: (id) => session.addContextEntry({ id: `material:${id}`, section: "material" }),
      });
      return;
    }

    const rows = settingPickerRows(work, session.nowTimeId);
    openPicker({
      kind: "rows",
      title: "添加设定与关系",
      placeholder: "搜索设定或关系…",
      rows,
      unavailable: added(rows, (id) => `card:${id}`),
      onPick: (cardId) => {
        const found = tensedCardById(work, cardId);
        if (found === undefined) return;
        // A card that turns exactly at 此刻 opens on both sides of the turn and
        // says so in the note box, so the model can write the *becoming* rather
        // than just the new fact. Both are defaults; the author edits or clears
        // either one.
        const turning = defaultMoments(work, found.card, session.nowTimeId)
          .changingNow;
        openPicker({
          kind: "moments",
          title: `${found.label} · 取哪几刻的版本`,
          card: found.card,
          now: session.nowTimeId,
          onPick: (ids) => {
            session.addContextEntry(
              { id: `card:${cardId}`, section: "setting" },
              { moments: ids, ...(turning ? { note: TURNING_NOTE } : {}) },
            );
            if (turning) onNote(`card:${cardId}`);
          },
        });
      },
    });
  };
}

export function WriteSurface() {
  const session = useSession();
  const { chapter, text, derived, time } = useChapter();
  /*
    正文那一格滚到哪（`write:manuscript:<章>`）照这个标签的记忆摆回去（作者 11-15 批的标签页，单子 order-tabs「两个正文标签各自的滚动位置……来回切都在」）。
    ~~只在章树那一格里摆~~（`StructureTree` 照旧也摆）：这一页不是列表栏的主人时（另一组、侧栏收起）章树不画，靠这里。摆在 `chapter === null` 那道闸前面。
  */
  useRestorePageScroll("write");
  /*
    光标 / 选区记在这个标签的记忆里（`write:caret`，作者 11-15 批的标签页「两个正文标签各自的……光标……来回切都在」）：每挪一下写一次（不重画）；这一页挂上时
    摆回去（`PlainTextManuscript` 的 `restoreCaret`），只在刚操作的那一组（`useTabFocused`：Chrome 放选区会顺手给焦点，另一组那一页不该抢）。
  */
  const writeMemory = usePageMemoryWrite();
  const peekMemory = usePageMemoryPeek();
  const tabFocused = useTabFocused();
  const focusHandoff = useFocusHandoff();
  const [caretToRestore] = useState<{ from: number; to: number; focus?: boolean } | null>(() => {
    if (!tabFocused) return null;
    const held = peekMemory("write:caret") as { chapterId: string; from: number; to: number } | undefined;
    if (held !== undefined && held.chapterId === chapter?.id) return { from: held.from, to: held.to };
    // 换章那一刻焦点在上一个标签的正文里（不经焦点换的那一下）：焦点跟过来，光标放在开头（~~同一个编辑器换了字，焦点本来就在~~：标签页里换章是另一页）。
    return focusHandoff() ? { from: 0, to: 0, focus: true } : null;
  });
  /**
   * 正文那一列和右边协作栏换没换位置（`paneSwap.ts`）：换了正文那一列在右边、`rightWidth` 宽。只订阅这一位，不订阅整份设置：
   * 拖栏宽时那一份每一帧都在变，订阅整份这一屏就每一帧重画、正文每一帧重量节拍标签。
   */
  const panesSwapped = usePanesSwapped();
  // 贴着窗口右边那一格（换过位置，或标签页里在右组，`usePageOnRight`）。排法另读 `panesSwapped`（标签页里恒为 false）。
  const pageOnRight = usePageOnRight();
  /*
    抬头那几样折不折（下面「右边三行」那一段）：~~在右组就折~~——作者 11-19 单子 A 第 6 条「互换左右栏……保留状态和显示位置，导致原页面观感不变」：互换以后宽度跟着页面走，
    同一页换到右边还是那么宽，按「在不在右组」折的话一换抬头就变样（截图量到三行变一行）。折的理由本来就是**那一格窄**（换到右边那一格时默认 316、最窄 260），改成量抬头那一行
    多宽（`useHeaderFold`）；量不出（jsdom）照旧按在不在右组。
  */
  const [headerRow, setHeaderRow] = useState<HTMLDivElement | null>(null);
  const headerFolded = useHeaderFold(headerRow, pageOnRight);
  const centerStyle = centerPaneStyle(panesSwapped);
  /**
   * 正文那一列被挤得太窄就糊上、点不动，拉回来恢复（作者 2026-10-01，`centerSqueeze.ts`）。只是盖一层，不卸：光标、撤销那一摞、正在
   * 打的字都还在。~~换过位置时正文在右边那一格，不归它管~~（CONTROL 2026-10-01「右边那一格也适用」）：换过去正文在右边那一格被拖窄，
   * 窄过同一个数一样糊——只是那时它不在中间，不报给底栏（`center: false`；中间的协作栏另有一个钩子管）。
   */
  const centerGuard = useSqueezeGuard(true, MIN_VISIBLE_CENTER_WIDTH, { center: !panesSwapped });
  /**
   * 作者停在正文哪一处。**这一层只是读写它，不存它**——状态在 session 上
   * （`ManuscriptSelection`），理由和 `changePreview` 同一条：读它的「协作」和
   * 「正在参考」两格三个页面都挂，而这一屏一换页就卸掉。留在这里的话，作者选中一段
   * 切到故事计划页发问，送出去的材料清单里那一段会悄悄没了。
   *
   * 写它的~~仍然只有这一屏：下面 `onSelectionChange` 那一处，和「采纳」替换完正文之后
   * 的那一次清空~~（「采纳」那张卡 2026-09-12 撤了）：这一屏下面 `onSelectionChange` 那一处，
   * 和底栏引用条的 ×（`session.requestSelection("dismiss")`，三页都按得到）。
   */
  const selection = session.selection;
  const setSelection = session.setSelection;
  const [resetSelectionToken, setResetSelectionToken] = useState(0);
  const [initialBeatId, setInitialBeatId] = useState<string | null>(null);
  /*
    ~~`chapterHistoryOpen`：「本章历史」开着没有~~——作者 2026-09-30：「删除正文区右上角的本章历史，只保留「历史版本」按钮」。
    那具抽屉（`ChapterHistoryPanel`）连同这一格一起删了；它的本事（只看这一章、前后对照、只拿回这一章）并进了作品级的
    「历史版本」面板（「本章」筛选、详情里点开一章、底部「只拿回这一章」），入口只剩正文按钮条 ▤ 和顶栏作品菜单。
  */
  /**
   * 抬头那个章名正被改着没有。作者 2026-09-09 实测的后半句：「并且标题部分可以点击
   * 修改。」
   *
   * **连着章号一起存**：这一屏不随换章卸载（`session.chapterId` 一变它就换一章接着
   * 画），编辑态要是只存一个字符串，作者改到一半从侧栏点去别的章，输入框会原样留在
   * 屏幕上、落定时改的却是**另一章**的名字。所以下面读它的地方都先对一次
   * `chapterId`，对不上就当没在改。
   *
   * `draft` 是 `null` 意思是「刚点开、还没动过」，此时框里印的是当前章名。这样两个
   * 入口（点标题、右上角那颗 `+` 建完一章）走的是同一句 `setTitleEdit`，谁都不必在
   * 自己那头先把名字算一遍——名字只该有一份，就是 `chapterHeading` 报的那个。
   */
  const [titleEdit, setTitleEdit] = useState<{
    chapterId: string;
    draft: string | null;
  } | null>(null);
  const titleFieldRef = useRef<HTMLInputElement>(null);
  /**
   * 一变成编辑态就把光标放进去、并把名字整个选中——作者点标题是要改名，不是要在
   * 「青绫纸」中间某一处落个光标。同 `StructureTree` 里节拍改名那一处（`:303`）。
   *
   * 依赖是**章号**，不是 `titleEdit` 整个：后者每敲一个字都是新的一个对象，跟着它
   * 走的话 `select()` 会在每一次按键之后把刚敲的字重新选中，打不出第二个字来。
   */
  const titleEditingId = titleEdit?.chapterId ?? null;
  useEffect(() => {
    if (titleEditingId === null) return;
    titleFieldRef.current?.focus();
    titleFieldRef.current?.select();
  }, [titleEditingId]);
  /* ~~`openTitleEditor`：把某一章的标题打开成编辑态，两支 return 里的结构树都递这一个~~——2026-10-05 建章不再打开正文抬头
     （`StructureTree` 的 `createUnnamedChapterIn`），它没有调用点了。点抬头打开编辑态走的是抬头自己那一处。 */
  /**
   * 正在正文上看的那一条提议。**这一层只是读它，不存它**——状态在 session 上
   * （`ChangePreviewTarget`）。上一版的理由是「清单三个页面都挂得住，从计划页点开的
   * 那一条要落在这块正文上」；右栏那一格 2026-09-09 撤了，点开预览的口子今天只剩页边
   * 提议卡一个，和这块正文同页。**留在 session 上的理由换成了另一条**：预览是会话级的
   * 一个开关（见 `ChangePreviewBanner`），作者切去世界观查一条设定再回来，预览还在；
   * 「换章就熄掉」也跟着挪去了 session——这一屏一切走就卸掉，effect 跟着卸掉，作者在
   * 别的页面上换章就没人管了。
   */
  const preview = session.changePreview;
  /** 章内查找那一条开着没有。**只有开着的时候屏幕上才有它**，关掉就整条不画。 */
  const [finding, setFinding] = useState(false);
  /**
   * 让正文把哪一处选中并（必要时）滚进视野。形状照 `writingTarget` 那一套：带一个
   * `requestId`，消费者记住自己吃过哪一号——不然连着两次跳到同一处（比如只有一处
   * 命中时按两下「下一处」），第二次因为对象值相同而不会重新执行。
   */
  const [reveal, setReveal] = useState<ManuscriptReveal | null>(null);
  /** 撤销 / 重做交回去的那一份（`PlainTextManuscript` 的 `restoredText`），每一次一个号。 */
  const [restoredText, setRestoredText] = useState<{ text: string; requestId: number } | null>(null);
  const revealCountRef = useRef(0);
  const writeColumnRef = useRef<HTMLElement>(null);
  /*
    本章总览（作者 11-14 批，单子 order-chapter-overview；`ChapterOverview.tsx`）：抬头「本章总览」点开，这一列盖上那一页，「返回正文」/ Esc 回去。
    - 开着的是哪一章（`useRemembered`：切到别的页再切回来照旧开着，同「九页各记各的状态」）；换一章就收（列的是上一章的）。
    - **正文不卸、不藏**：那一页盖在上面（`absolute inset-0`），底下这一列照旧挂着、排着版——滚到哪一点不动；整列 `inert`（点不到、Tab 不进、读屏跳过）。
      光标：`inert` 会把焦点挪走，所以点开那一下把正文里的选区记下来，回来时把焦点和选区还回去（同 `centerSqueeze.ts` 挤小再拉回来那一套）；
      点开时正文里没有光标，就把焦点还给「本章总览」那一颗。
  */
  const [overviewFor, setOverviewFor] = useRemembered<string | null>("write:overview", null);
  const overviewHeld = useRef<{ range: Range | null; restore: boolean }>({ range: null, restore: false });
  const overviewButtonRef = useRef<HTMLButtonElement>(null);
  const guardRef = centerGuard.ref;
  /** 正文那一列：键盘那一层要的 `writeColumnRef`，和挤小时糊上那一层（`centerGuard`）要的，是同一个节点。 */
  const writeColumn = useCallback(
    (node: HTMLElement | null) => {
      writeColumnRef.current = node;
      guardRef(node);
    },
    [guardRef],
  );
  // ~~`composerSlot`：正文底下那个空挂点的 DOM 节点~~——LB 起底栏是三页外面唯一的一条浮层（`CollabDock.tsx`），这一屏
  // 不再摆它的位置、也不拿着节点。

  /**
   * 撤销 / 重做的那摞快照。**记的是这一章的草稿文本**，不是 contentEditable 的
   * DOM 历史——为什么不能用后者，写在 `draftHistory.ts` 头上。
   *
   * 挂在这一层而不是正文那一层：作者按「全部替换」、采纳一条提议、从历史版本还原，
   * 改的都是同一份 `session.drafts`，而那几条路一条都不经过正文那个编辑器。挂在
   * 编辑器上，撤销就只撤得动作者自己敲的字。
   *
   * 在 `chapter === null` 那道闸**之前**调：hook 不能写在提前 return 后面。没有章
   * 的时候它拿到的是一摞空的，`canUndo` / `canRedo` 都是 false，而那一屏本来也没有
   * 按钮条。
   */
  /*
    拆章 / 合章 / 撤销它们落地那一下（作者 11-12 重做拆合，单子 order-split-merge-redesign「⌘Z 同样能撤销」）：
    - 这一章的撤销摞清掉（`structureEpoch` → `useDraftHistory` 的 `resetKey`）：合进来、拆走的字不是一次打字，⌘Z 不该一格一格把它们撤回去。
    - 刚做完那一下、还没打过字（`structureUndoArmed`）：⌘Z / 工具条上的撤销撤的是那一步（走 `undoAuthorStructure`，同底下那一行「撤销」）。打了字就先撤字。
  */
  const [structureEpoch, setStructureEpoch] = useState(0);
  const [structureUndoArmed, setStructureUndoArmed] = useState(false);
  const seenStructureStep = useRef(session.authorStructureStep);
  useEffect(() => {
    if (seenStructureStep.current === session.authorStructureStep) return;
    seenStructureStep.current = session.authorStructureStep;
    if (session.authorStructureStep === null) return;
    setStructureEpoch((epoch) => epoch + 1);
    setStructureUndoArmed(true);
  }, [session.authorStructureStep]);
  /** ⌘Z / 工具条撤销先问这一下：撤了拆合那一步就交回 `true`（不再撤字）。闸后面那一段填（要用到 `undoStep`）。 */
  const structureUndoRef = useRef<() => boolean>(() => false);
  const history = useDraftHistory({
    chapterId: chapter?.id ?? null,
    text: text ?? "",
    resetKey: structureEpoch,
    // 同一章开两份（左右两组各一份……）共用这一摞（作者 11-19 多开，单子 order-1119-layout-text D 第 3 条；理由在 `draftHistory.ts` 文件头）。
    share: true,
    onRestore: (restored) => {
      if (chapter === null) return;
      session.setDraftText(chapter.id, restored);
      // 正文那一层据此把光标放在撤回 / 重做的那一处末尾（`PlainTextManuscript` 的 `restoredText`），不按原来的光标换算。
      setRestoredText((previous) => ({ text: restored, requestId: (previous?.requestId ?? 0) + 1 }));
    },
  });
  // 这两个是稳的（`useCallback` 空依赖），所以下面那个键盘 effect 依赖它们不会
  // 每渲染重挂一次监听；`canUndo` / `canRedo` 会变，但键盘那条路不看它们——两个
  // 函数自己会在到头的时候什么都不做。
  const { undo, redo } = history;

  const showMatch = (match: { start: number; end: number }, keepFocus = false) => {
    revealCountRef.current += 1;
    setReveal({
      start: match.start,
      end: match.end,
      requestId: revealCountRef.current,
      ...(keepFocus ? { keepFocus: true } : {}),
    });
  };
  /**
   * 章内查找停到一处：手在查找框里，**不许把选区放进正文**（`ManuscriptReveal.keepFocus`）。~~同 `showMatch`~~：原生选区放进正文，Chrome
   * 把焦点一起挪进去，查找框里接着打的字、按的回车落进正文（10-14，「北衙」→「衙衙」）。
   */
  const showFindMatch = (match: { start: number; end: number }) => showMatch(match, true);
  /** 关章内查找时把查找停着的那一处放回正文、焦点回正文（`restoreSelectionToken`）。 */
  const [restoreSelectionToken, setRestoreSelectionToken] = useState(0);

  /**
   * 关掉章内查找。**一个字都不写回正文。**
   *
   * 这里没有「顺手把作者刚才改了一半的东西落一下盘」这种事：替换在按下去的那一刻
   * 就已经交出去了，关掉只是把这一条从屏幕上收走。关闭动作再发一次正文，等于在
   * 作者以为自己在放弃的时候替他做了一次写入。
   */
  const closeFind = () => {
    setFinding(false);
    setReveal(null);
    // 查找开着的时候命中只画在浮层上；关掉就把它变成正文里真的选区、焦点回正文（作者没在正文里另选过的话）。
    setRestoreSelectionToken((value) => value + 1);
  };

  /**
   * 底栏引用条那两下（作者 2026-09-12）落到正文上：
   *
   * - **×**（`"dismiss"`）：会话上那一份选区在 `requestSelection` 里已经清了；这里再照现成
   *   那条路（`resetSelectionToken`）把正文里的原生选区也清掉——作者：「与上方文本选区取消」。
   * - **点引用条**（`"reveal"`）：走章内查找「跳到那一处」同一条 `showMatch`，选中的还是那一段、
   *   光标还是那一处，只是需要的话滚进视野——作者：「会scroll到文本选区部分」。
   *
   * 一次性请求，带号；这一屏记着吃过哪一号。**起点是挂上来那一刻会话上的那一号**：作者在故事
   * 计划页上按过 ×，走回创作页不该再清一遍（那时正文里本来就没有选区），更不该回放一次滚动。
   */
  const handledSelectionRequestRef = useRef(session.selectionRequest?.requestId ?? 0);
  useEffect(() => {
    const request = session.selectionRequest;
    if (request === null || request.requestId === handledSelectionRequestRef.current) return;
    handledSelectionRequestRef.current = request.requestId;
    if (request.kind === "dismiss") {
      setResetSelectionToken((value) => value + 1);
      return;
    }
    if (selection !== null) showMatch({ start: selection.from, end: selection.to });
    // 只跟着请求走：`selection` 在这一拍读当下那一份就对了，它自己变不该触发一次滚动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.selectionRequest]);

  /**
   * ⌘F / Ctrl+F 打开查找，Esc 关掉；⌘Z / ⇧⌘Z（Windows 再加一个 Ctrl+Y）走撤销重做
   * ——**只在作者的手在这一列里的时候**。焦点在右侧栏的协作框里时，⌘F 该是浏览器
   * 的事，⌘Z 该是那个输入框自己的事，都不该把正文这一列掀起来。
   *
   * `preventDefault` 两处都是必须的，理由不同：
   *
   *  - ⌘F：浏览器自带的查找条找的是整屏渲染出来的字（连侧栏和节拍标题一起找），
   *    找到了也改不了，两条一起亮着只会让作者对着错的那条打字。
   *  - ⌘Z：**正文是 contentEditable，浏览器自己有一份编辑历史，而那一份是错的**。
   *    换章、查找替换、采纳提议、从历史版本还原，这几条路都是把 `textContent`
   *    整段换掉，浏览器那份历史一次都没见过；不拦下来，作者按 ⌘Z 撤出来的是一段
   *    从来没存在过的文本。拦掉之后走的是同一摞快照，和按钮条上那颗「撤销」一模
   *    一样。（`draftHistory.ts` 抬头写了为什么不能用 `execCommand("undo")`。）
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const column = writeColumnRef.current;
      // 键盘事件的落点就是当前有焦点的那个元素——浏览器里两者是同一个，读事件的
      // 落点比读 `document.activeElement` 少一层假设（也让这条路测得动）。
      const focused =
        event.target instanceof Node ? event.target : document.activeElement;
      if (column === null || focused === null || !column.contains(focused)) {
        return;
      }
      // 本章总览盖着这一列（`ChapterOverview`，只读）：手在那一页上，⌘Z 撤的、⌘F 开的都不该是底下的正文。
      if (column.querySelector("[data-chapter-overview]")?.contains(focused) === true) return;
      /*
        live 正画着 diff：这一列里此刻没有一样东西是作者的稿子，⌘Z 撤的、⌘F 找的都是
        提议改完的那一份。**判据只有 `session.liveLocked` 一个**（`liveMode.ts` 抬头写了
        为什么只读不另立一份状态）。要改先应用 / 放弃，或者退出 live。

        这一道非有不可：预览把正文那块整个换掉了，工具条和查找条也不画，可这个监听装在
        `document` 上，光标落在预览那块字里照样够得着——撤销走的是同一摞快照
        （`useDraftHistory`），真会把作者的稿子改掉。
      */
      if (session.liveLocked) return;
      const accel = (event.metaKey || event.ctrlKey) && !event.altKey;
      /*
        输入法正在拼字（同 `ime.ts` 那两种说法）：这一下键是给输入法的，⌘Z / ⌘F 都不接（单子 order-fe-editor-b2 第二条）。~~照接~~：拼到一半按
        ⌘Z，撤销把这一章的字从外面换掉，组字被打断（exp 11-03：CDP 在真 Chromium 里按出来的）。撤销 / 重做那几下照旧 `preventDefault`：
        浏览器自己那一份撤销是错的（下面那一段），拼到一半也不许它走。
      */
      if (event.isComposing || event.keyCode === 229) {
        const undoKey = event.key === "z" || event.key === "Z" || (!event.shiftKey && (event.key === "y" || event.key === "Y"));
        if (accel && undoKey) event.preventDefault();
        return;
      }
      if (accel && (event.key === "f" || event.key === "F")) {
        event.preventDefault();
        setFinding(true);
        return;
      }
      if (accel && (event.key === "z" || event.key === "Z")) {
        event.preventDefault();
        if (event.shiftKey) redo();
        else if (!structureUndoRef.current()) undo();
        return;
      }
      // Windows / Linux 上重做的第二个说法。Mac 上 ⌘Y 不是重做，但那边按不出
      // 这一条来——那里按的是 ⇧⌘Z，上面那一支已经接住了。
      if (accel && !event.shiftKey && (event.key === "y" || event.key === "Y")) {
        event.preventDefault();
        redo();
        return;
      }
      if (event.key === "Escape" && finding) {
        closeFind();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [finding, redo, undo, session.liveLocked]);

  /**
   * 点一下 live 画的那一处 → 回侧栏看那张卡（L7x）。没有正亮着的那一条时是 `null`。
   *
   * **在 `chapter === null` 那道闸之前调**（2026-10-01）：hook 不能写在提前 return 后面。~~写在闸后面~~——空书上建出第一章
   * （侧栏「建第一章」、采纳一条「新添一章」）这一屏不卸、从闸前那一支换到闸后那一支，hook 多出一个，React 当场报「hook
   * 的次序变了」（`empty-book-collab.test.tsx` 的 live 那一条收 `console.error` 收到的就是它）。
   */
  const revealLive = useRevealLiveItem();

  /*
    作者自己拆章、合章（EXP-BATCH10 单 29；作者 11-12 重做，单子 `orders/order-split-merge-redesign.md`）：
    - `structureMode`：工具条上拆章那一颗按着、是哪一种（并入下一章 / 独立成章）。只认按下去时的那一章：换章就松开。
    - `splitPending`：点了正文里那条线、小确认开着的那一处（那一刻的正文一起记下，发之前核屏幕上还是它）；`splitName` 是确认框里的新章节名。
    - `blockNote`：按不下去 / 没拆成 / 没合成时工具条下面那一句。`structureNote`：撤销之后那一句。
    ~~`splitNote`（光标在节拍中间那一条拦截提示 +「挪到节拍开头 / 结尾」）、`splitAsk`（起名的大框）~~：作者 11-12 取消。
    hook 摆在 `chapter === null` 那道闸前面（同上一段）。
  */
  const liveLock = useLiveLock();
  const [structureMode, setStructureMode] = useState<{ chapterId: string; mode: SplitMode } | null>(null);
  const [splitPending, setSplitPending] = useState<{ chapterId: string; offset: number; text: string } | null>(null);
  const [splitName, setSplitName] = useState("");
  const [splitBusy, setSplitBusy] = useState(false);
  const [blockNote, setBlockNote] = useState<{ chapterId: string; why: string } | null>(null);
  const [structureNote, setStructureNote] = useState<string | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  // 换了章：按着的拆章松开、开着的确认收掉、那一句收掉（说的已经不是这一章）。
  const structureChapterKey = chapter?.id ?? "";
  useEffect(() => {
    setStructureMode(null);
    setSplitPending(null);
    setBlockNote(null);
  }, [structureChapterKey]);
  // Esc：先收开着的确认，再按一次松开拆章（作者 11-12「再按一次按钮或 Esc 退出」）。下拉开着时那一下归下拉（它在捕获阶段先接、不往下传）。
  const splitEscapeArmed = structureMode !== null;
  useEffect(() => {
    if (!splitEscapeArmed) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (splitBusyRef.current) return;
      if (splitPendingRef.current !== null) {
        setSplitPending(null);
        return;
      }
      setStructureMode(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [splitEscapeArmed]);
  const splitPendingRef = useRef(splitPending);
  splitPendingRef.current = splitPending;
  const splitBusyRef = useRef(splitBusy);
  splitBusyRef.current = splitBusy;

  /*
    本章总览开着（这一章的；`overviewFor` 头上那一段）、开 / 收、收起后还光标、什么时候自动收。**摆在 `chapter === null` 那道闸前面**（同上面几段）：
    ~~写在闸后面~~——空书上建出第一章这一屏不卸、从闸前换到闸后，hook 多出两个，React 报「hook 的次序变了」（整门槛 @5902151：Onboarding / 空书那几条红）。
    所以这里认的是可空的 `chapter`，「预览提议 / 调节拍范围」照闸后 `previewing`、`beatModeActive` 的同一个判法就地算。
  */
  const overviewChapterId = chapter?.id ?? null;
  const overviewOpen = overviewChapterId !== null && overviewFor === overviewChapterId;
  const openOverview = () => {
    if (overviewChapterId === null) return;
    const column = writeColumnRef.current;
    const picked = window.getSelection();
    const range =
      column !== null && picked !== null && picked.rangeCount > 0 && column.contains(picked.getRangeAt(0).startContainer)
        ? picked.getRangeAt(0).cloneRange()
        : null;
    overviewHeld.current = { range, restore: false };
    setOverviewFor(overviewChapterId);
  };
  const closeOverview = () => {
    overviewHeld.current = { ...overviewHeld.current, restore: true };
    setOverviewFor(null);
  };
  // 收起以后（`inert` 已经撤了）把焦点和选区还回去：选区还连在文档里就落回正文那一处，不然还给「本章总览」那一颗。
  useLayoutEffect(() => {
    if (overviewOpen || !overviewHeld.current.restore) return;
    const { range } = overviewHeld.current;
    overviewHeld.current = { range: null, restore: false };
    const holder = range === null ? null : range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    const editor = holder?.closest<HTMLElement>('[contenteditable="true"]') ?? null;
    if (range !== null && editor !== null && range.endContainer.isConnected && editor.contains(range.endContainer)) {
      editor.focus({ preventScroll: true });
      const picked = window.getSelection();
      picked?.removeAllRanges();
      picked?.addRange(range);
      return;
    }
    overviewButtonRef.current?.focus({ preventScroll: true });
  }, [overviewOpen]);
  // 换一章就收；正文那一列要亮出来的事（预览提议、查找、调节拍范围、跳到正文某一处、live 落地）来了也收——不收的话那几样都被这一页盖着。
  const overviewInterrupted =
    overviewChapterId !== null &&
    ((session.changePreview !== null && session.changePreview.chapterId === overviewChapterId) ||
      finding ||
      (!session.liveLocked && chapter !== null && chapter.beats.some((beat) => beat.id === session.beatId)) ||
      session.manuscriptJump?.chapterId === overviewChapterId ||
      session.writingTarget?.chapterId === overviewChapterId ||
      session.formalLanding?.chapterId === overviewChapterId);
  useEffect(() => {
    if (overviewFor === null) return;
    if (overviewFor !== overviewChapterId || overviewInterrupted) {
      overviewHeld.current = { range: null, restore: false };
      setOverviewFor(null);
    }
  }, [overviewFor, overviewChapterId, overviewInterrupted, setOverviewFor]);

  /**
   * A package with no chapters has nothing to type into: the column below is
   * built out of one chapter's text, beats and caret, and there is no honest
   * stand-in for a chapter that does not exist. So the surface says that and
   * keeps the structure tree, which is where the first one gets made.
   *
   * This is the one guard the whole file needs. `useChapter` hands back the
   * chapter, its text and its two story times together, so ruling out the
   * empty case here rules it out for every line after it.
   *
   * **右边那一栏照样挂**（作者 2026-10-01：「包括没有章节的时候，右侧也应该有协作侧边栏」）：和有章时同一个
   * `WriteSidebar`——同一个 `CollabPaneSlot`、同一套抬头（预览横幅）。~~这一支只画结构树和中间那一句~~：右栏
   * 不在，协作格就没有落脚的地方，底栏那一条也跟着不画（`CollabDock` 的 `shown` 数的是侧栏里的空位置）。
   * 协作在这里钉的是整本书（`CollabTab` 的 `collabFocus`）。
   */
  /*
   * 正文抬头随滚动收起 / 出来、工具栏那颗图钉（作者 11-19，单子 order-1119-layout-text C；`headerReveal.ts` 头上写着为什么叠在正文上）。
   * **两个 hook 都在这道闸前面**（记忆 hooks-before-early-return）：闸后面的三样条件经 `headerReveal.configure` 交进去。
   */
  const headerReveal = useHeaderReveal();
  const headerPinned = useHeaderPinned();
  if (chapter === null) {
    return (
      <div className="relative flex min-h-0 flex-1">
        {/* 空包上建的是**第一章**，建完这一屏就换成下面那一支；编辑态存在这一层
            （不在提前 return 后面），所以那一章的标题一样是点开就能改的。建完改名在左栏那一行上（`createUnnamedChapterIn`）。 */}
        <StructureTree />
        <main
          ref={guardRef}
          style={centerStyle}
          {...squeezeProps(centerGuard.squeezed)}
          className={`flex min-h-0 flex-1 flex-col bg-(color:--c-fbfaf7) ${SQUEEZE_CLASS}`}
        >
          {/* AI 删掉的正是最后那一章、上面还有没存的字（10.2）：同下面那一支，摆在这一栏最上面。 */}
          <HeldRemovedNotices held={session.heldRemoved} onDismiss={session.dismissHeldRemoved} />
          <div className="grid min-h-0 flex-1 place-items-center px-8">
            <div className="max-w-[420px] text-center">
              <div className="text-[15px] font-medium text-(color:--c-6b6058)">
                这个作品还没有任何卷章
              </div>
              <p className="mt-2 text-[13px] leading-6 text-(color:--c-a1968b)">
                正文写在章里，所以这一页暂时空着。故事计划与世界两页不依赖卷章，现在就可以用。
              </p>
            </div>
          </div>
        </main>
        {/* 没有章就没有节拍模式可言，不淡。 */}
        <WriteSidebar dimmed={false} />
      </div>
    );
  }

  const selectedBeat =
    chapter.beats.find((beat) => beat.id === session.beatId) ?? null;
  const selectedBeatColor =
    selectedBeat === null
      ? "#b87819"
      : selectedBeat.color;
  /*
    `active` 决定正文上那一拍要不要摆出可拖的把手和浮标，也就是「节拍模式」在正文那
    一半。**它跟着 `beatModeActive` 让位**，理由同下面那一段：节拍那几类的落点会选中
    那一拍，不让位的话，作者一点开就得到一屏可拖的把手——而他此刻看的是一份还没采纳
    的提议，拖了也写不出去（会话那一层的闸拦着），只剩一个能动却没有用的东西。

    `beatModeActive` 要用到 `selectedBeat`，它在下面才算得出来，所以这里直接问同一个
    判据 `session.liveLocked`——不是第二份说法，是同一句话在两处各自最早能问到的地方。
  */
  const beatBands: readonly ManuscriptBeatBand[] = chapter.beats.map(
    (beat, index) => ({
      id: beat.id,
      title: beat.title,
      range: beat.range,
      colorIndex: index,
      color: beat.color,
      active: beat.id === session.beatId && !session.liveLocked,
    }),
  );
  /**
   * 某一拍现在压在正文哪一段（`liveBandsOf` 的 `rangeOf`）。
   *
   * **全书找，不只找这一章**：合并那一族要画的那几条界来自被并掉的那几拍，而「它们
   * 在不在作者正打开的这一章里」得由查出来的 `chapterId` 说了算。只喂这一章的那几拍，
   * 纯函数那一侧的认章就成了一道永远不响的闸。
   *
   * 还没定范围的回 `null`：那一拍没压在正文上，界也就无处可画（定位不住就不画）。
   */
  /*
    ~~`const revealLive = useRevealLiveItem();`~~——挪到了 `chapter === null` 那道闸**上面**（见那里）。
  */
  const beatSpanOf = (beatId: string): LiveSpan | null => {
    for (const one of session.planWork.chapters) {
      const beat = one.beats.find((each) => each.id === beatId);
      if (beat === undefined) continue;
      return beat.range === null
        ? null
        : { chapterId: one.id, start: beat.range.start, end: beat.range.end };
    }
    return null;
  };
  /** 某一拍现在叫什么（正文里另画的那一行标签要写它的名字）。 */
  const beatTitleOf = (beatId: string): string | undefined => {
    for (const one of session.planWork.chapters) {
      const beat = one.beats.find((each) => each.id === beatId);
      if (beat !== undefined) return beat.title;
    }
    return undefined;
  };
  /** 正看着的那一条是节拍那几类、落在这一章：正文滚到那一拍的开头。换一条就是换一个 `key`。 */
  const liveBeatAnchorAt = liveBeatAnchorOf(session.liveTarget, chapter.id, beatSpanOf);
  const liveBeatAnchor =
    liveBeatAnchorAt === null || session.liveTarget === null
      ? null
      : { key: `${session.liveTarget.itemId}:${liveBeatAnchorAt}`, at: liveBeatAnchorAt };
  const previewing = preview !== null && preview.chapterId === chapter.id;
  /**
   * 正在查看历史修改（已处理的卡 ↗，`session.liveRecalled`）：这一章画的是内存里撤完那一份书（`session.planWork`，fix1）上的样子，不是作者的稿子
   * ——拆章那一条看的时候，这里是拆之前那一整章。在上面打一个字，自动保存存回去的就是撤完那一整章（CONTROL 10-29：撤完那一份不许写回书）。
   * 同预览一样只能看：正文只读，撤销 / 重做 / 粘贴 / 查找那一条不画。⌘Z / ⌘F 那条键盘路本来就读 `liveLocked`（下面 `onKeyDown`）。
   */
  const viewingHistory = session.liveRecalled !== null;
  /**
   * 正在预览的那一条在这一章正文上打字会作废（作者 11-01：预览拆章 / 合章 / 节拍范围这几类时锁正文；`session.typingLock`）：正文只读、
   * 撤销 / 粘贴 / 查找那一条不画，同拆章进行中、同文字预览。别的章不锁；改章名、挪章、删章那几类预览时照样能写（`typingLock` 是 `null`）。
   */
  const typingLocked = session.typingLock?.chapterIds.includes(chapter.id) === true;
  /**
   * live 画着东西的时候节拍模式让位。
   *
   * 节拍模式把抬头和侧边栏一起挂上 `pointer-events-none`，而「退出预览」那颗按钮
   * 两边都在过：原来在正文抬头里，现在在右侧栏抬头那条横幅里——两个一起亮着，作者
   * 哪一边都点不到，退不出去。屏幕中间那两个浮标（「正在调整…」）也会压在预览上面。
   * 能撞上的次序是：先预览，再从结构树里点一个节拍——结构树只被 dim，没有被禁用。
   *
   * **判据从 `previewing` 换成了 `session.liveLocked`**（L4）。两件事：
   *
   * 1. `previewing` 只认正文那一族（`changePreview` 是它的投影），而节拍那六类点开之后
   *    画的是树上的影子，`changePreview` 是 `null`；
   * 2. 节拍那几类的落点**会选中那一拍**（`LivePlace.beatId`），于是一点开就进节拍模式，
   *    整棵树连同刚画上去的红影绿影一起淡成 35% 并且点不着——影子等于没画。
   *
   * 换得动是因为 `previewing` 蕴含 `liveLocked`：正文那一份预览本来就是「正画着一条」
   * 的一种。所以这不是多加一道闸，是把两句话合回同一句。
   *
   * **只是让位，不是关掉**：`session.beatId` 一个字没动，退出之后节拍模式原样回来。
   * 作者的选择不该被另一个功能顺手清掉。
   */
  const beatModeActive = selectedBeat !== null && !session.liveLocked;
  const initialBeatSelection =
    !session.liveLocked && selectedBeat !== null && initialBeatId === selectedBeat.id;


  /**
   * 剪贴板里读到的字，落在光标那一处。有选区就把选区换掉，没选区就在光标处插进去
   * ——和作者按 ⌘V 得到的结果一样。
   *
   * 光标停在插进来那一段的后面（`showMatch` 那条一次性请求，和查找「跳到下一处」
   * 走的是同一条路）。不这么做的话，正文那一层因为文本从外面变了会把焦点整个清掉，
   * 作者粘完一段还得自己再点一下才能接着写。
   */
  /*
    作者自己拆章、合章（单 29；作者 11-12 重做，单子 `orders/order-split-merge-redesign.md`）：两颗按不按得下去、下拉里每一项选不选得了（`chapterSplit.ts`）。
    画着 AI 影子的时候都不行（同删章、建章，判据只有 `session.liveLocked`）；这一章冻着（拆 / 合 / 撤销在路上）不行。
    ~~光标停在哪儿就从哪儿拆（`splitPointAt`）、光标在节拍中间就拦（「挪到节拍开头 / 结尾」）~~：拆点只在两段之间（那条线），跨节拍不拦、后端把节拍拆成两段。
  */
  const frozenNote = session.frozenChapters[chapter.id];
  const structureBlocked = session.liveLocked
    ? liveLock.step("拆分或合并章节")
    : frozenNote !== undefined
      ? `${frozenNote}好了再拆分或合并。`
      : null;
  const splitPoints = splitCandidates(text);
  const noSplitPoint = splitPoints.length === 0 ? "这一章没有可以拆开的地方：拆分只在两段之间，先在要拆开的地方回车分段。" : null;
  const nextChapter = nextInBook(chaptersInBookOrder(session.planWork), chapter.id);
  const merges = mergeTargets(chaptersInBookOrder(session.planWork), chapter.id);
  const splitMode = structureMode?.chapterId === chapter.id ? structureMode.mode : null;
  const pending = splitPending?.chapterId === chapter.id ? splitPending : null;
  const pendingBeat = pending === null ? null : crossingBeat(chapter.beats, pending.offset);
  const nameProblem = splitName.trim() === "" ? "写一个章名。" : normalizeChapterTitle(splitName) === "" ? "只写了章号：章号是自动排的，写一个名字。" : null;

  /** 点了正文里那条线：开小确认（独立成章时新章节名先填「{原章名}（下）」）。 */
  const pickSplit = (offset: number) => {
    setBlockNote(null);
    setStructureNote(null);
    setSplitName(defaultSplitTitle(chapterName));
    setSplitPending({ chapterId: chapter.id, offset, text });
  };
  const confirmSplit = async () => {
    const ask = pending;
    if (ask === null || splitMode === null || splitBusy) return;
    if (splitMode === "independent" && nameProblem !== null) return;
    setSplitBusy(true);
    const result =
      splitMode === "independent"
        ? await session.splitChapterHere(ask.chapterId, ask.offset, normalizeChapterTitle(splitName), ask.text)
        : await session.moveTailToNextChapter(ask.chapterId, ask.offset, ask.text);
    setSplitBusy(false);
    setSplitPending(null);
    if (!result.ok) {
      setBlockNote({ chapterId: ask.chapterId, why: result.why });
      return;
    }
    // 拆完一次自动松开（CONTROL 补定）。
    setStructureMode(null);
    if (splitMode !== "independent") return;
    // 独立成章：跟去新的那一章、光标落在它开头（拆走的就是作者看着的那条线下面那一截；章树上它排在原来那一章底下）。
    const fresh = result.change.after.chapters.find((row) => row.id !== ask.chapterId);
    if (fresh !== undefined) {
      session.setChapterId(fresh.id);
      session.setParagraph(null);
      session.setBeatId(null);
      showMatch({ start: 0, end: 0 });
    }
  };
  /** 合并下拉里点了一项：直接合（不再确认，CONTROL 补定），留前面那一章；和上一章合时跟过去（这一章并进它了）。 */
  const mergeWith = async (side: MergeSide) => {
    setBlockNote(null);
    setStructureNote(null);
    setStructureMode(null);
    setSplitPending(null);
    const result = await session.mergeChapterWith(chapter.id, side);
    if (!result.ok) {
      setBlockNote({ chapterId: chapter.id, why: result.why });
      return;
    }
    const kept = result.change.after.chapters[0];
    if (kept !== undefined && kept.id !== chapter.id) {
      session.setChapterId(kept.id);
      session.setParagraph(null);
      session.setBeatId(null);
    }
  };
  /** 撤销那一行上那一句：刚才那一下做了什么（CONTROL 补定的说法）。 */
  const stepSentence = (step: AuthorStructureStep): string => {
    if (step.kind === "chapterSplit") {
      const [kept, fresh] = step.change.after.chapters;
      return `已拆分为「${kept?.title ?? ""}」和「${fresh?.title ?? ""}」。`;
    }
    if (step.kind === "chapterSplitIntoNext") {
      const [source, target] = step.change.after.chapters;
      return `已将「${source?.title ?? ""}」拆出的内容移入「${target?.title ?? ""}」开头。`;
    }
    const [kept] = step.change.after.chapters;
    return `已合并为「${kept?.title ?? ""}」。`;
  };
  const undoStep = async () => {
    const step = session.authorStructureStep;
    if (step === null || undoBusy) return;
    setUndoBusy(true);
    const result = await session.undoAuthorStructure();
    setUndoBusy(false);
    setStructureUndoArmed(false);
    if (!result.ok) {
      setStructureNote(result.why);
      return;
    }
    // 撤销那一下也是结构的一步：这一章的撤销摞清掉（`structureEpoch`）。
    setStructureEpoch((epoch) => epoch + 1);
    const kind = result.step.kind;
    if (result.outcome === "restored") {
      if (kind === "chapterSplit") {
        const [first, second] = result.step.change.after.chapters;
        setStructureNote(`已撤销拆分：「${first?.title ?? ""}」和「${second?.title ?? ""}」合回原来那一章。`);
      } else if (kind === "chapterSplitIntoNext") {
        const [source, target] = result.step.change.before.chapters;
        setStructureNote(`已撤销移动：移入「${target?.title ?? ""}」的内容回到「${source?.title ?? ""}」末尾。`);
      } else {
        const [first, second] = result.step.change.before.chapters;
        setStructureNote(`已撤销合并：「${second?.title ?? ""}」从「${first?.title ?? ""}」里拆回来，回到原来的位置。`);
      }
      return;
    }
    // 书在那之后被动过（409 `already_modified`，后端一笔没写）：照实说，不硬撤（单 29 第 3 条）。
    const what = kind === "chapterSplit" ? "拆分" : kind === "chapterSplitIntoNext" ? "移动" : "合并";
    setStructureNote(`${what}之后这几章又改过（正文、节拍、章纲或章名），没法原样撤销；书照现在的样子留着。`);
  };
  // ⌘Z / 工具条撤销：刚拆完、合完还没打过字，撤的是那一步（同底下那一行「撤销」）。画着 AI 影子时不撤（同那一行按不下去）。
  structureUndoRef.current = () => {
    if (!structureUndoArmed || session.authorStructureStep === null || undoBusy || session.liveLocked) return false;
    void undoStep();
    return true;
  };

  const pasteAtCaret = (raw: string) => {
    if (selection === null) return;
    // 剪贴板里的 `\r\n`、`\r` 换成 `\n`（`plainText`）：这一路不经浏览器插字，`\r` 不换就原样存进书里（单子 order-fe-editor-b2 第四条）。
    // 再去掉粘进来的空行、每段一行，同导入一个口径（`pastedText`，作者 11-19，单子 order-1119-layout-text B 第 7 条）；全是空白就什么都不贴。
    // 头一截、末一截看粘完以后那一行（`lineAround`）：段末贴「\n贴一」照样另起一段。
    const value = pastedText(raw, lineAround(text, selection.from, selection.to));
    if (value === "") return;
    const nextText =
      text.slice(0, selection.from) + value + text.slice(selection.to);
    // 贴在哪儿是确知的：选区那一截换成剪贴板里的字（单 36 · R14，节拍交界上贴的两段照位置归节拍）。
    session.setDraftText(chapter.id, nextText, [{ start: selection.from, end: selection.to, text: value }], "located");
    const caret = selection.from + value.length;
    showMatch({ start: caret, end: caret });
  };

  /** 抬头那三行里的后两行：号和名。取的是侧栏那一行用的同一个函数。 */
  /**
   * live 正看着的那一条要是给这一章改名（`chapter.rename`），名字那一格的前后；不是就 `null`。画在抬头那一行名字上——章名平时显示
   * 在两处（侧栏章那一行、这里），两处都画（作者 10-05 那条规矩：每一格的 diff 画在它平时显示的地方）。~~从前只有侧栏那一行画~~，
   * 抬头这里还是旧名（10-05 自查）。按 `subject` 认这一章（`liveFieldsOf`）。
   */
  const liveTitle = liveFieldsOf(session.liveLayers, chapter.id).find((one) => one.key === "title") ?? null;
  const { number: chapterNumber, name: chapterName } = chapterHeading(
    session.planWork,
    chapter.id,
  );
  /**
   * 这一章的名字正被改着。换章之后残留的那份不算（见 `titleEdit` 头上）。
   *
   * **live 画着 diff 的时候一律不算**，而且这一句就是章标题这个写入口**唯一的**闸：
   * 编辑框不画出来，改名那条路（`confirmChapterTitle` → `session.renameChapter`）就
   * 一处也走不到——它只从框的 `onBlur` / Enter 上来。连点开的那颗按钮一起管住了：
   * 按钮照旧点得下去，但点完这里仍是 `false`，框不出现。
   *
   * 之所以把闸放在这一句而不是放在 `confirmChapterTitle` 里：闸挡住「作者已经在改
   * 了」这件事本身，比在他敲完之后把那次改名悄悄吞掉要诚实；也不必在两处各放一道
   * ——两道等价的闸门谁都以为对方守着，拆掉一道时测试还是绿的。
   */
  const titleEditing =
    titleEdit !== null && titleEdit.chapterId === chapter.id && !session.liveLocked;
  /*
   * 抬头叠在正文上、随滚动收起的条件（`useHeaderReveal`）：正文编辑那一支才叠（预览提议那一支是另一块正文 `PreviewManuscript`，抬头照旧在排版里、不收）；
   * 调节拍时「完成」在抬头那一行里、改章名时框在抬头里，这两种时候整块露着。
   */
  const headerOverlay = !previewing;
  headerReveal.configure({ enabled: headerOverlay, pinned: headerPinned, forceShown: beatModeActive || titleEditing });
  /** 框里印的字：动过就是作者敲的那串，没动过就是当前章名。 */
  const titleDraft = titleEdit?.draft ?? chapterName;
  /**
   * 这一章接成一句话的名字（「第3章 青绫纸」）：节拍范围浮标那一句（`PlainTextManuscript` 的 `chapterTitle`）用它。
   * ~~还有「本章历史」抬头下面那行小字~~——那具抽屉 2026-09-30 拆了（「历史版本」面板的「本章」筛选用的是 `VariantA` 里
   * 同一个 `chapterLabel`）。
   *
   * 抬头把号和名画成两行，一行的位置放不下两行，所以接成一句。~~这段拼装从前写在这里~~，现在是 `model.ts` 的
   * `chapterLabel`——`spanLabel` 拼在句子里的那一截是同一句话，两份各写一遍的话，「空号省掉」「空名补「未命名」」这两条
   * 规矩迟早对不上。
   */
  const chapterLabel = modelChapterLabel(session.planWork, chapter.id);

  /**
   * 落定改名。
   *
   * **写回去的就是框里那个名字，一个字都不添。** 章号归系统管——它是这一章在书里排
   * 第几，由 `chapterHeading` 从位置算出来（作者 2026-09-10：「就不允许章名写第几
   * 章。直接替章名做主。」）。所以改名只写名字，写进去的号在 `renameChapter` 那头
   * 会被 `normalizeChapterTitle` 剥掉，这里不用再剥第二遍。
   *
   * ~~2026-09-10 的裁决之前这里是反过来做的：每次改名都主动把作者原来那截「第X章 」
   * 拼回去再写。~~ 当时的理由是章号不是一个字段、而是作者写在 `chapter.title` 前面
   * 的一截约定，只写名字回去等于把作者自己编的号顺手删掉。裁决把这个前提整个换掉
   * 了：号从此是字段，「保留那一截」正是现在要禁的事。留着这段是为了让下一个读到
   * 「为什么不拼号」的人不必再推一遍。
   *
   * 名字 `trim` 完是空的就**什么都不做**（前端先挡一次，后端 `update_chapter` 里有
   * 同一道）。
   *
   * 一个字没改也不发：点开标题又点去别处（`onBlur`）是很平常的一下，不该换来一次
   * 写入。
   */
  const confirmChapterTitle = () => {
    if (titleEdit === null) return;
    const name = (titleEdit.draft ?? chapterName).trim();
    setTitleEdit(null);
    if (name === "") return;
    if (name === chapter.title) return;
    session.renameChapter(chapter.id, name);
  };

  return (
    <div className="relative flex min-h-0 flex-1">
      <StructureTree
        dimmed={beatModeActive}
        onBeatModeClear={() => setInitialBeatId(null)}
        onBeatTitleConfirm={() => {
          session.setBeatId(null);
          setInitialBeatId(null);
        }}
        onBeatSelect={(beatId) => {
          const alreadyActive = session.beatId === beatId;
          if (alreadyActive) {
            session.setBeatId(null);
            setInitialBeatId(null);
            return;
          }
          session.setBeatId(beatId);
          setInitialBeatId(
            chapter.beats.find((beat) => beat.id === beatId)?.range === null
              ? beatId
              : null,
          );
        }}
      />
      <main
        ref={writeColumn}
        style={centerStyle}
        // 主题「正文纸面」管的那一块：写字那一栏（含本章总览），挑了别的纸面时这一栏另有一组颜色（`theme/engine.ts` 的 `ZONE_SELECTORS.paper`）。
        data-theme-zone="paper"
        {...squeezeProps(centerGuard.squeezed)}
        className={`relative flex min-h-0 min-w-0 flex-1 flex-col bg-(color:--c-fffdf9) ${SQUEEZE_CLASS}`}
      >
        {/*
          本章总览开着时底下这一列整个 `inert`（`overviewFor` 头上那一段）。这一层 `display: contents`，不占盒子、不动排版——里面那几样照旧是 `<main>`
          这一列 flex 的直接一项。为了不把下面几百行整体挪一格缩进，里面照原来的缩进写。
        */}
        <div className="contents" inert={overviewOpen ? true : undefined} data-overview-under={overviewOpen ? "" : undefined}>
        {/*
          后端写书时删掉的章 / 节拍上作者没存进去的字（采纳搬到后端 10.2，`HeldRemoved.tsx`）。摆在这一栏最上面、不挂在这一章的抬头里：删掉的那一章
          已经不在章树里了，光标落到了接在它后面那一章上；换到哪一章都在，点「知道了」才收。
        */}
        <HeldRemovedNotices held={session.heldRemoved} onDismiss={session.dismissHeldRemoved} />
        {/*
          抬头、工具栏和工具栏底下那几行（拆章那一句、撤销那一句、查找条）是一整块（`data-header-zone`），**叠在正文滚动区上面**（作者 11-19 抬头随滚动收起，
          单子 order-1119-layout-text C；为什么叠着、不在排版里收，见 `headerReveal.ts` 头上）：正文顶上留同样高的空白（`topInset`），往下滚这一块跟着字往上走、
          抬头那一截滑出去，只剩工具栏那几行贴在顶上；往上滚一下、回到这一章开头整块回来。`top` 由 `useHeaderReveal` 直接写，不经 React。
          - 这一层（`data-write-stage`）竖着把上面那一截裁掉（`overflow-y: clip`）：滑出去的抬头不压到标签栏上。横着不裁，「字」那一片往外长照旧。
          - 那一块 `z-30`（页面本身最高那一档，`layers.ts`）：正文里的节拍标签（`z-[22]`）滚到它底下时被它盖住。它自己弹的东西（「字」那一片 `popup`）
            在它的层叠里，整块抬到 `popup` 那一档（`index.css` 的 `[data-header-zone]:has(…)`）。
          - 右边让出正文的滚动条（`style.right`，`useHeaderReveal` 量）：不盖住滚动条上头那一截。
          - 预览提议那一支（`PreviewManuscript`）不叠：这一块照旧在排版里、不收。
        */}
        <div data-write-stage="" className="relative flex min-h-0 flex-1 flex-col overflow-y-clip">
        <div
          ref={headerReveal.zoneRef}
          data-header-zone=""
          data-header-overlay={headerOverlay ? "" : undefined}
          className={headerOverlay ? "absolute inset-x-0 top-0 z-30 bg-(color:--c-fffdf9)" : "shrink-0"}
        >
        {/*
          抬头压矮（作者 11-19「压缩正文中顶端章节名等的空间：表头部分可适当减小高度」，单子 order-1119-layout-text C 第 1 条）：几样都留着——卷名 / 章号那一行、
          章名 + 字数、右边三行（故事线节点、时间点、本章总览）——只收空：上下内边距 ~~`pt-6 pb-4`~~ `pt-3 pb-2.5`、章名 ~~31px~~ 26px、面包屑和章名之间
          ~~`mt-2`~~ `mt-0.5`、右边三行每行 ~~26px~~ 24px（`HEADER_LINE`）、行间 ~~6px~~ 2px。三行仍旧第一行对面包屑、第二行对章名。
        */}
        <header
          ref={headerReveal.headerRef}
          className={`shrink-0 border-b border-(color:--c-e4ddd5) px-10 pb-2.5 pt-3 transition ${
            beatModeActive ? "pointer-events-none opacity-35" : ""
          }`}
        >
          {/*
            换到右边那一格时（`paneSwap.ts`，默认 316px、最窄 260px）**这一行可以折**：不折的话左右两块一起挤，章名截成一个字加「…」、
            右边那颗故事时间一个字一行竖着排（2026-10-01 真浏览器截到的）。折了右边那一块落到下一行，章名拿到整行。~~只在换过去时折~~ 只在这一行窄时折
            （`headerFolded`，作者 11-19 互换不变样）：够宽时章名很长照旧是章名截断、右边那块不动——那是作者一直看到的样子。
          */}
          <div ref={setHeaderRow} data-chapter-header-row="" className={`flex items-start justify-between gap-x-5 gap-y-3 ${headerFolded ? "flex-wrap" : ""}`}>
            <div>
              {/*
                卷名和「第X章」**一行**（作者 2026-09-19：「卷一·xx 第X章 可以合并成
                一行」）。~~2026-09-09 那一版拆成三行：卷名 / 第X章 / 章名，13 → 15 → 31
                三档。~~ 拆开那一版的理由是让号显眼一点；作者看过实物之后改回一行。

                分隔用 ` · `，和别处一样（卷名自己就写作「卷一 · 青绫」，工具摘要里串
                多截也是这根点）。合并的代价照实说：号原来比卷名大两档（15 对 13），
                一行里塞两个字号反而更碎，所以**整行统一 13px**——「号略大」那条随这
                一次合并作废。

                号取 `chapterHeading`，也就是**侧栏那一行用的同一个函数**（`:537`）。
                不在这儿另写一份解析「第X章」的逻辑：那是第二把尺，两处迟早给同一章
                报出两个号。它报的是阿拉伯数字（标题里写着「第三章」，这里印「第3
                章」），侧栏一直如此，两处一致；要改成中文数字得回 `chapterHeading`
                改，改一处两边一起动。

                号是空串就**连分隔一起不画**：`chapterHeading` 的契约允许空号，画出来
                是「卷一 · 青绫 · 第章」，或者一根挂在半空的点。两截各自成段（不是拼成
                一个字符串），判据才分得开「卷名」和「号」这两样。
              */}
              <div className="flex items-center gap-2 text-[13px] text-(color:--c-a0958a)">
                {/*
                  没有卷的那一支：印「未分卷」，**不是印一个空的**（作者 2026-09-20：
                  「未分卷的话应该显示 未分卷·第1章」）。空的时候画出来是
                  「· 第1章」——一根挂在半空的点，前面还空着一段，正是上面那句
                  「号是空串就连分隔一起不画」想避免的样子，只是漏在了卷这一半。

                  `??` 同时接住两种「认不到卷」：`volumeId` 是 null，和它指着一个这个
                  包里已经没有的卷。判定和 `volumeBuckets` 那一刀一致——侧栏把这两类章
                  收进同一个「未分卷」桶，抬头这里得给出同一个答案。

                  说法取 `UNVOLUMED_TITLE`，不另写一个串：屏幕上两种说法比没有说法更糟。
                */}
                <span>
                  {session.planWork.volumes.find(
                    (volume) => volume.id === chapter.volumeId,
                  )?.title ?? UNVOLUMED_TITLE}
                </span>
                {chapterNumber !== "" && (
                  <>
                    <span aria-hidden>·</span>
                    <span>第{chapterNumber}章</span>
                  </>
                )}
              </div>
              <div className="mt-0.5 flex items-baseline justify-between gap-5">
                {/*
                  h1 里只剩名字。名字是空的（标题就写着「第一章」，后面什么都没有）
                  时印一句占位的话：一块 ~~31px~~ 26px 高的空白看不出是「还没起名」还是「这里
                  坏了」。侧栏那一行（`:547`）有一模一样的情形，这一趟没动它。

                  ~~**这一趟标题还点不动。** 就地改名等后端那条改名路由，所以这里不给
                  悬停下划线、不换光标——点不动的暗示比没有暗示更糟。~~
                  后端那条路由（`PATCH /chapters/{id}`）到了，这一趟接上：名字变成一颗
                  按钮，点下去就地换成输入框（作者原话「并且标题部分可以点击修改」）。
                  于是下划线和光标反过来要给——现在点得动了，没有暗示才是骗人。

                  **框和按钮共用一份排版**（`font-serif ~~text-[31px]~~ text-[26px] …`）：两者是同一
                  行字的两个态，字号或字体在一边改了另一边没跟上，点一下标题满页的字
                  会跳一下。

                  h1 两个态里都在：读屏器那边这一章的标题不该因为作者正在改它就消失，
                  测试里「抬头」这一块也是从 h1 往上找的。
                */}
                <h1 className="min-w-0 font-serif text-[26px] leading-[1.25] font-semibold tracking-tight text-(color:--c-2b3432)">
                  {titleEditing ? (
                    <input
                      ref={titleFieldRef}
                      aria-label="章标题"
                      value={titleDraft}
                      onChange={(event) =>
                        setTitleEdit({
                          chapterId: chapter.id,
                          draft: event.target.value,
                        })
                      }
                      // 点开标题又点去别处也是一次落定：不接这一下，输入框会一直挂在
                      // 抬头上，作者回正文接着写，改的那个名字一辈子发不出去。
                      onBlur={confirmChapterTitle}
                      onKeyDown={(event) => {
                        // 输入法选字时的回车 / Esc 是给输入法的，不是给这个框的（`ime.ts`）。
                        if (imeComposing(event)) return;
                        if (event.key === "Enter") {
                          event.preventDefault();
                          confirmChapterTitle();
                        }
                        if (event.key === "Escape") setTitleEdit(null);
                      }}
                      className="w-full border-0 bg-transparent p-0 font-serif text-[26px] leading-[1.25] font-semibold tracking-tight text-(color:--c-2b3432) outline-none"
                    />
                  ) : liveTitle !== null ? (
                    /*
                      live 画着改名（`chapter.rename`）：名字画在**按钮外面**，作者能直接在新名字上改（作者 10-16：「proposal 修改节拍标题或章名的
                      情况下，它改了什么用户就也能在 diff 界面改什么」；`editable`，认不出 / 显示旧版 / 不是待处理就照旧只读）。章名平时显示的两处
                      里只开这一处：侧栏章那一行是选章的按钮，照旧只读——一个名字只有一处能改，两处都能改就会互相打架。~~画在那颗点开改名的按钮
                      里~~：按钮里放不下光标，空格、回车也是按钮的；live 时点它本来就开不了改名框（`titleEditing` 要 `!liveLocked`）。
                    */
                    <span data-live-chapter-title="" className="block max-w-full break-words">
                      <LiveHit>
                        <LiveCharDiff before={liveTitle.before} after={liveTitle.after} oneLine editable />
                      </LiveHit>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        setTitleEdit({ chapterId: chapter.id, draft: null })
                      }
                      className="max-w-full truncate text-left underline-offset-4 hover:underline"
                    >
                      {/* 抬头这一格早就有兜底了，这一单只把那三个字换成
                          `model.ts` 里的常量——同一个词在屏幕上有三处画法（这里、
                          侧栏、`chapterLabel`），拆成三份字面量就会各改各的。 */}
                      {chapterName === "" ? (
                        <span className="text-(color:--c-c3b8ab)">{UNNAMED_CHAPTER}</span>
                      ) : (
                        chapterName
                      )}
                    </button>
                  )}
                </h1>
                {/*
                  和侧边栏章那一行**同一把尺**。
                  从前这里写的是 `text.length`：空格、换行全都算。侧栏那一行走的是
                  `manuscriptCharacterCount`（不计空白）。两边读的是同一份文本
                  （草稿优先，没有草稿才退回落库的正文），差的只有尺——分段越多差得
                  越远。作者 2026-09-09 实测报的就是这个：「侧边栏和正文标题栏旁边的
                  章节字数对不上」。跟过来的是抬头，不是侧栏：不计空白那把尺是作者认
                  过的那把，一章报的数等于它各节拍报的数之和。
                */}
                {/* 悬停说字数怎么数（作者 10-21 转来的使用意见第 10 条：「196 字」是怎么数的）。 */}
                {/* ~~字数旁边：本章总览~~——作者 11-15 挪到右边那三行的第三行（见下面）。 */}
                <span title={CHARACTER_COUNT_RULE} className="shrink-0 text-[13px] tabular-nums text-(color:--c-9b9086)">
                  {manuscriptCharacterCount(text, 0, text.length)} 字
                </span>
              </div>
            </div>
            {/*
              右边三行（作者 11-15，单子 order-chapter-header-three-lines）：从上到下故事线节点（`ChapterPlanNodes`，一个都没对应就不画）、时间点
              （`CurrentStoryTimePicker`）、本章总览。不带边框、靠右，末尾三颗箭头在同一条竖线上（`HEADER_LINE`）。第一行和面包屑、第二行和章名大致同高，
              第三行在下面——抬头因此高出约一行，作者看原型时认了。
              - 这一栏拿**剩下的宽度**（`min-w-0 flex-1`）：~~按自己的内容宽一起收~~——C 那一版在 1280 宽时把左边挤窄（面包屑折三行）；节点那一行在剩下的地方里截短。
              - **~~「● 自动保存」~~ 那一行删了**（作者 11-15：「同时删掉正文右上角的正在保存指示；章节栏右上角已经有一个状态了」）：那是写死的一句字，
                从不会变成「正在保存」「保存失败」；真正会变的保存状态在列表栏书名那一行（「● 已保存」），各种说法在那边。~~09-30 删「本章历史」以后这一行只剩
                「自动保存」那个圆点和字~~，随这一行一起没了。
              - 那一格窄时（~~`panesSwapped`~~ ~~`pageOnRight`：标签页里是在右组~~ `headerFolded`：抬头那一行窄过 `HEADER_FOLD_WIDTH`，作者 11-19 互换不变样）这一块折到下一行：
                三样排成一行、自己折行，不竖着摞（那一格窄，竖着摞右边一大块空着）。
            */}
            <div
              data-chapter-header-meta=""
              data-chapter-header-folded={headerFolded ? "" : undefined}
              className={headerFolded ? "flex flex-wrap items-center gap-x-1 gap-y-1" : "flex min-w-0 flex-1 flex-col items-end gap-0.5"}
            >
              <ChapterPlanNodes chapterId={chapter.id} />
              <CurrentStoryTimePicker time={time} derived={derived} rowLayout={headerFolded} />
              {/*
                第三行：本章总览（作者 11-14 批，`ChapterOverview.tsx`；11-15 从字数旁边挪到这里，前面一个小图标、末尾一颗「›」，同上面两行的箭头一样大、一样淡）。
                预览提议时不给——那时这一列要给作者看的是提议改完的正文。
              */}
              {!previewing && (
                <button
                  ref={overviewButtonRef}
                  type="button"
                  data-chapter-overview-open=""
                  onClick={openOverview}
                  className={`${HEADER_LINE} text-(color:--c-9a5a00) hover:bg-(color:--c-f3e8d6)`}
                >
                  <Glyph name="outline" className="text-[13px]" />
                  <span>本章总览</span>
                  <Chevron className="-rotate-90 text-(color:--c-aa9a89)" />
                </button>
              )}
            </div>
          </div>
          {/*
            这条格子只在**有话要说**的时候才占位置。它原本有三支，常态那一支写的是
            「选中文本会自动打开协作卡；单击正文任意位置……」——作者 2026-09-09 实测
            之后把它删了（原话：这句描述没有用）。剩下的两支都是有前提的：预览态要
            解释「你看的不是你的稿子」，选中节拍时要说正在调整哪一条。所以常态下连
            壳一起不画，不留一条空 div 白占行高；两支各自带壳而不是共用一层再在里面
            分支，是为了让 `selectedBeat` 在第二支里收得住窄。
          */}
          {previewing ? (
            <div className={STATUS_ROW}>
              {/*
                预览占的是同一条格子，不是再挤一条出来：这一条说的一直是「正文现在
                是什么状态」，而「你看的不是你的稿子」正是最该说的那一种。

                出口原来也在这一行的右端。作者 2026-09-07 说进出都不醒目，出口收进
                了右侧栏抬头那条横幅（`ChangePreviewBanner`）：一句话配一颗整行按钮，
                比贴在这一行末尾的一颗小字醒目。两颗同名按钮隔着半屏各说各的没有价
                值，所以这里只留下解释，不再留第二个出口。
              */}
              <Glyph name="write" className="text-(color:--c-b87819)" />
              {/*
                **已应用的那一处换一句**（作者 2026-09-23：已应用的画淡一档）：「还没有采纳，你的
                稿子一个字都没动」这时候是反话——这一条已经写进稿子了，淡的那几个字是它改掉的地方。
              */}
              {/*
                **已处理的卡 ↗ 进来看当时的改动**（作者 10-29）：说它是哪一档、画的是当时的、只能看；位置是当时的再说一句。「可以直接在上面改」那句在这里是反话：
                改提议只认待处理的（`canEditProposal`），这一份落不了光标。
              */}
              {session.liveRecalled !== null ? (
                <>
                  <strong className="font-medium text-(color:--c-69543a)">{HISTORY_WORD}</strong>
                  <span>
                    {STATUS_WORD[session.liveRecalled.outcome]}
                    {session.liveRecalled.outcome === "adopted"
                      ? "，只能看。淡色的是当时改动的地方。"
                      : "，没有写进稿子，只能看。带颜色的是当时要改的地方。"}
                    {session.liveRecalled.moved && `${RECALLED_MOVED_NOTE}。`}
                  </span>
                </>
              ) : preview.faint ? (
                <>
                  {/* ~~「这一条已经采纳了」~~（作者 10-29 文案自查，CONTROL 定） */}
                  <strong className="font-medium text-(color:--c-69543a)">已采纳</strong>
                  <span>已写进稿子。淡色的是当时改动的地方。</span>
                </>
              ) : typingLocked && session.typingLock !== null ? (
                /*
                  合章（EXP-BATCH4 P3）也画在正文上了（合出来那一份，`changePreview`），可它不是一条能在上面改字的提议（`useManuscriptEdit` 只认正文那两类），
                  而且打字会让它作废：说下面那一支同一句（为什么先不能打字、怎么接着写），~~「可以直接在上面改」~~——那一句在这里是反话。
                */
                <>
                  <strong className="font-medium text-(color:--c-69543a)">预览提议</strong>
                  <span>{typingLockNote(session.typingLock.kind)}</span>
                </>
              ) : (
                <>
                  {/*
                    作者 10-15 第 4 条起能直接在上面改这一条提议（`PreviewManuscript`）：说一句，不然没人知道那一块能落光标。~~「这是提议改完之后的样子 还没有采纳，
                    你的稿子一个字都没动；带颜色的是它要增删的地方，可以直接在上面改这一条提议。」~~——作者 10-29 文案自查，CONTROL 定。
                  */}
                  <strong className="font-medium text-(color:--c-69543a)">预览提议</strong>
                  <span>还没采纳，稿子没动。带颜色的是要改的地方，可以直接在上面改。</span>
                </>
              )}
            </div>
          ) : typingLocked && session.typingLock !== null ? (
            /*
              预览打字会让它作废的那几类（作者 11-01）：正文是作者的稿子，可是先打不了字——不说出来，作者只看见光标落不进去。同上面那一支一个
              样子：粗字「预览提议」，后面一句为什么、怎么解。
            */
            <div className={STATUS_ROW}>
              <Glyph name="write" className="text-(color:--c-b87819)" />
              <strong className="font-medium text-(color:--c-69543a)">预览提议</strong>
              <span>{typingLockNote(session.typingLock.kind)}</span>
            </div>
          ) : beatModeActive && selectedBeat !== null ? (
            <div className={STATUS_ROW}>
              <span
                className="h-2 w-2 rounded-full"
                style={{ background: selectedBeatColor }}
              />
              <strong className="font-medium text-(color:--c-69543a)">
                正在调整节拍「{selectedBeat.title}」
              </strong>
              <span>
                {initialBeatSelection
                  ? "在正文中按下一个段落并上下拖动，松手后完成初始范围。"
                  : "在正文里上下拖动就改这个节拍的范围，点一下切到别的节拍；横向起止控制柄照旧可用。范围按整段吸附，一次回车就是一段。"}
              </span>
              <button
                type="button"
                onClick={() => {
                  session.setBeatId(null);
                  setInitialBeatId(null);
                }}
                className="ml-auto text-(color:--c-9a5a00)"
              >
                完成
              </button>
            </div>
          ) : null}
          {/*
            整章落地那一刻作者正好又在这一章上打过字（`session.tsx` 的 `landChapterRows`）：屏幕上留着的是作者那一份，
            包里是落地的那一份。不说出来，作者会以为屏幕上的就是包里的。和上面两支不互斥，所以单独一行。
          */}
          {/*
            拆 / 合（或它们的撤回）在路上：这一章冻结，正文只读、章纲与节拍改不动（`session.tsx` 的 `freezeChapters`）。
            说一句，不然作者只看见打不进字。
          */}
          {session.frozenChapters[chapter.id] !== undefined && (
            <div role="status" className={STATUS_ROW}>
              <Glyph name="write" className="text-(color:--c-b87819)" />
              <strong className="font-medium text-(color:--c-69543a)">{session.frozenChapters[chapter.id]}</strong>
              <span>好了之前这一章先不能改。</span>
            </div>
          )}
          {/*
            ~~「要留的字先复制出来，重新打开这本书就是包里那一份」~~（提议卡 S7 改，CONTROL 2026-09-17）：正文存的是整章，
            作者再敲一个字，屏幕上这一份就存进包里了，「重新打开就是包里那一份」在下一个字之后就不成立。只说此刻真的
            成立的两件事：屏幕上是作者那一份；再打字存进去的是屏幕上这一份。
          */}
          {session.heldDrafts[chapter.id] === true && (
            <div role="status" className={STATUS_ROW}>
              <Glyph name="write" className="text-(color:--c-b87819)" />
              <strong className="font-medium text-(color:--c-69543a)">这一章在你打字时被整章换过</strong>
              <span>屏幕上是你打的那一份；再打字，存进去的就是屏幕上这一份。</span>
            </div>
          )}
        </header>
        {/*
          正文上头那条编辑按钮条。**预览的时候整条不画**——那一屏的正文是提议改完的
          样子，不是作者的稿子，在它上面撤销、粘贴、开协作卡都是对着一份不属于他的
          文本动手。同一条理由让下面那条查找也在预览时不画。

          节拍模式下跟着抬头一起让位：那时候屏幕上唯一该点的是正文和「完成」。
        */}
        {!previewing && !viewingHistory && !typingLocked && (
          <div
            className={`shrink-0 transition ${
              beatModeActive ? "pointer-events-none opacity-35" : ""
            }`}
          >
            <ManuscriptToolbar
              // 刚拆完、合完还没打过字：撤销那一颗撤的是那一步（`structureUndoRef`），所以它也算「能撤销」。
              canUndo={history.canUndo || (structureUndoArmed && session.authorStructureStep !== null)}
              canRedo={history.canRedo}
              onUndo={() => {
                if (!structureUndoRef.current()) undo();
              }}
              onRedo={redo}
              finding={finding}
              onToggleFind={() => (finding ? closeFind() : setFinding(true))}
              selectedText={
                selection === null || selection.to <= selection.from
                  ? null
                  : selection.text
              }
              hasCaret={selection !== null}
              onPaste={pasteAtCaret}
              // 没选的时候那颗复制复制的全文（~~「复制本章全文」那一颗~~，10-29 两颗合成一颗）：屏幕上这一章此刻的那一份（`useChapter` 的 `text`，草稿优先），点的那一刻取。
              chapterText={() => text}
              onOpenVersions={() => {
                // ~~画着影子的时候不开（L8）~~ 照开、能翻能看，恢复那几步在页里按不下去（`HistoryPage` 的 `liveLocked`）。
                // ~~`session.setVersionsOpen(true)`：开历史版本面板~~——作者 11-15：换到历史页、单项、选中这一章（`Workbench` 看到请求就换页）。
                requestItemHistory("chapter", chapter.id);
              }}
              structure={{
                blocked: structureBlocked,
                onBlocked: (why) => setBlockNote({ chapterId: chapter.id, why }),
                splitMode,
                onSplitMode: (mode) => {
                  setSplitPending(null);
                  setBlockNote(null);
                  setStructureMode(mode === null ? null : { chapterId: chapter.id, mode });
                },
                // 全书最后一章先说没有下一章（那一项根本没处并），再说没有可拆的地方。
                splitBlocked: { intoNext: nextChapter.ok ? noSplitPoint : nextChapter.why, independent: noSplitPoint },
                mergeBlocked: { previous: merges.previous.ok ? null : merges.previous.why, next: merges.next.ok ? null : merges.next.why },
                onMerge: (side) => void mergeWith(side),
              }}
            />
          </div>
        )}
        {/*
          拆章、合章按不下去 / 没拆成 / 没合成（单 29；作者 11-12 重做）：为什么，一句话。换一章就收。~~光标停在节拍中间那一条拦截 +「挪到节拍开头 / 结尾」~~：
          作者 11-12 取消（跨节拍不拦了，拆点只在两段之间）。
        */}
        {blockNote !== null && blockNote.chapterId === chapter.id && (
          <div role="status" data-split-note="" className={UNDER_TOOLBAR_ROW}>
            <span className="min-w-[12em] flex-1">{blockNote.why}</span>
            <button type="button" aria-label="收起这一句" onClick={() => setBlockNote(null)} className="ml-auto shrink-0 text-(color:--c-a99e93) hover:text-(color:--c-6f6459)">
              ×
            </button>
          </div>
        )}
        {/*
          作者自己拆 / 合的最后那一下（`session.authorStructureStep`，单 29）：一句做了什么 +「撤销」（一步，~~「撤回拆章 / 撤回合并」~~，作者 11-12 重做）+「知道了」。撤销之后那一句
          （撤回了 / 书又改过撤不回了 / 为什么没撤成）也在这一行（`structureNote`）。拆在正文这里、合在章树上，撤回都在这一行：作者拆完、合完正看着的
          就是正文这一栏。
        */}
        {(session.authorStructureStep !== null || structureNote !== null) && (
          <div role="status" data-structure-undo="" className={UNDER_TOOLBAR_ROW}>
            {/* 同上面拆不了那一行：话占剩下的地方、自己折行，「知道了」不被挤到第二行。 */}
            {structureNote !== null && <span className="min-w-[12em] flex-1">{structureNote}</span>}
            {session.authorStructureStep !== null && structureNote === null && (
              <span className="min-w-[12em] flex-1">{stepSentence(session.authorStructureStep)}</span>
            )}
            {session.authorStructureStep !== null && (
              <button
                type="button"
                disabled={undoBusy}
                className={UNDER_TOOLBAR_ACTION}
                onClick={() => void undoStep()}
              >
                {/* ~~撤回拆章 / 撤回合并~~：作者 11-12 重做，同常见软件说「撤销」。 */}
                撤销
              </button>
            )}
            <button
              type="button"
              className="ml-auto shrink-0 rounded-md px-2 py-0.5 text-[12px] text-(color:--c-8a6d45) hover:bg-(color:--c-f3e8d6)"
              onClick={() => {
                session.dismissAuthorStructureStep();
                setStructureNote(null);
                setStructureUndoArmed(false);
              }}
            >
              知道了
            </button>
          </div>
        )}
        {finding && !previewing && !viewingHistory && !typingLocked && (
          // 抬头底下、正文上头，占一条自己的横格——**不浮在正文上**。预览的时候不
          // 画：那一屏的正文是提议改完的样子，不是作者的稿子，在上面替换没有意义。
          <FindReplaceBar
            key={chapter.id}
            text={text}
            onTextChange={(next, edits) =>
              session.setDraftText(chapter.id, next, edits)
            }
            onReveal={showFindMatch}
            onClose={closeFind}
          />
        )}
        </div>
        {/*
          ~~live mode 那枚导航胶囊，摆在章抬头和正文之间。~~ **2026-09-18 挪到三页外面
          那一层**（`VariantA.tsx` 的 `Workbench`，`TopBar` 底下）：挂在这一页里的时候，
          ~~29 类里落在故事计划 / 世界观的那 12 类~~（这个数 2026-09-20 复现不出来（按 live 落点数到 15，按只算设定卡那一栏数到 13），先去掉；要用这个数的地方请当场数。）跳过去就看不到
          胶囊了。挪出去之后三页共用同一枚、同一份数。「自己占一行不浮」那条口径没变，只是让位的对象从正文变成了
          整屏。
        */}
        {previewing ? (
          // 整块换掉，不是盖一层——理由写在 `PreviewManuscript` 抬头里（输入法、
          // 节拍色带、以及「增」的那些字根本不在当前正文里）。
          <PreviewManuscript
            // 底是拼这一份 `text` 用的同一份字（`ChangePreviewTarget.base`），不是屏幕上此刻
            // 的正文——两份一旦不同，差出来的那一截会被画成「要撤回」（CONTROL 2026-09-23 D）。
            before={preview.base}
            after={preview.text}
            faint={preview.faint}
            // 「跳到那一处」：每亮一次这个号涨一格（`session.tsx` 的 `runLive`），所以
            // 前进 / 后退回到同一条上也会重新滚一次。
            revealToken={preview.requestId}
          />
        ) : (
          <PlainTextManuscript
            chapterKey={chapter.id}
            // 拆 / 合在路上：正文只读（会话那一层同样不收这一章的字，这里是让作者一眼看出来、光标也落不进去）。看历史修改时也只读（`viewingHistory`）。
            // 预览打字会让它作废的那几类、这一章是它动到的那一章：也只读（`typingLocked`，作者 11-01）。
            // 同一本书在另一个页面里开着（H5）：这一页只能看。
            readOnly={session.frozenChapters[chapter.id] !== undefined || viewingHistory || typingLocked || session.bookElsewhere}
            // 这不是正文抬头（抬头在上面，号和名分两行画）——它一路传到
            // `PlainTextManuscript` 里那颗节拍范围浮标：「章名 · 节拍名 · N 段 · M
            // 字」，一句话，旁边没有号。所以用抬头那一行小字的同一份拼装。
            chapterTitle={chapterLabel}
            text={text}
            restoredText={restoredText}
            resetSelectionToken={resetSelectionToken}
            restoreSelectionToken={restoreSelectionToken}
            beatBands={beatBands}
            /*
              live 正画着的那一条在这一章正文上的候选范围（L4b）。**另铺一层**，真实
              色带一个字不动——`beatBands` 上面那一段说了为什么两层不能合成一层。
              这一条不在这一章、或者这一类根本没有范围可画时，`liveBandsOf` 回空表。
            */
            liveBands={liveBandsOf(session.liveLayers, chapter.id, beatSpanOf)}
            // 节拍那几类：正文里那一行小字标题跟着画 diff，切过去时滚到那一拍的开头（作者 2026-09-27）。
            liveBeatLabels={liveBeatLabelsOf(session.liveLayers, chapter.id, beatSpanOf, beatTitleOf)}
            liveAnchor={liveBeatAnchor}
            // 点一下正文上那一段候选 → 回侧栏看那张卡（L7x）。
            onLiveBandClick={revealLive ?? undefined}
            initialBeatSelection={initialBeatSelection}
            writingTarget={
              session.writingTarget?.chapterId === chapter.id
                ? session.writingTarget
                : null
            }
            onWritingTargetHandled={session.clearWritingTarget}
            reveal={reveal}
            // live 里 ✓ 写成之后的正式页面：改完的那一截滚进视野、罩一层淡黄（作者 2026-09-26）。不走 `reveal`——那会动作者的选区。
            landing={session.formalLanding?.chapterId === chapter.id ? session.formalLanding : null}
            // 回复里的段落链接点过来（作者 10-21 转来的使用意见第 7 条，`agent/paragraphLinks.tsx`）：只给跳到的那一章。
            jump={session.manuscriptJump?.chapterId === chapter.id ? session.manuscriptJump : null}
            // 卡上 ↗ 进 live、退出以后滚回 ↗ 之前那一处（作者 10-29）：登记「此刻滚到哪」，回来时吃会话上那一号（只认这一章的）。
            scrollMemory={{
              register: session.registerManuscriptScroll,
              restore: session.manuscriptRestore?.chapterId === chapter.id ? session.manuscriptRestore : null,
            }}
            // 编辑器认得出改在哪儿就一起交上去（单 36 · R14）：节拍交界上回车、接着打、粘贴的那一句照位置归节拍（`shiftBeatRangesAtEdits`）。
            onTextChange={(next, edits) => {
              // 打了字：⌘Z 先撤字，不再直接撤刚才那一下拆合（`structureUndoArmed`）。
              setStructureUndoArmed(false);
              session.setDraftText(chapter.id, next, edits, edits === undefined ? undefined : "located");
            }}
            /*
              拆章按着（作者 11-12）：段与段之间那条线 +「✂ 在这里拆分章节」，点了在线下面开小确认（`SplitConfirm`）。按不下去了（画上 AI 影子、这一章冻住）就不画。
            */
            splitLine={
              splitMode !== null && structureBlocked === null
                ? {
                    candidates: splitPoints,
                    label: SPLIT_HERE_LABEL,
                    onPick: pickSplit,
                    pending: pending?.offset ?? null,
                    confirm:
                      pending === null ? null : (
                        <SplitConfirm
                          mode={splitMode}
                          characters={charactersAfter(pending.text, pending.offset)}
                          nextLabel={nextChapter.ok ? modelChapterLabel(session.planWork, nextChapter.next.id) : ""}
                          crossing={pendingBeat === null ? null : crossingSentence(pendingBeat)}
                          name={splitName}
                          onName={setSplitName}
                          problem={nameProblem}
                          busy={splitBusy}
                          onConfirm={() => void confirmSplit()}
                          onCancel={() => setSplitPending(null)}
                        />
                      ),
                  }
                : null
            }
            onBeatRangesDraft={(updates) => session.setBeatRanges(updates)}
            onBeatRangesCommit={(updates, reason, activeBeatId) => {
              session.setBeatRanges(updates);
              const lastBeat = chapter.beats.at(-1);
              if (
                reason !== "start" &&
                lastBeat !== undefined &&
                activeBeatId === lastBeat.id
              ) {
                session.setBeatTailFollowing(lastBeat.id, false);
              }
            }}
            onBeatRangeRemove={(beatId) => {
              session.setBeatRanges([{ beatId, range: null }]);
              session.setBeatTailFollowing(beatId, false);
              session.setBeatId(null);
              setInitialBeatId(null);
            }}
            onBeatAtCaret={(beatId) => {
              session.setBeatId(beatId);
              setInitialBeatId(null);
            }}
            onBeatModeExit={() => {
              session.setBeatId(null);
              setInitialBeatId(null);
            }}
            onInitialBeatSelectionComplete={() => setInitialBeatId(null)}
            onInitialBeatSelectionCancel={() => {
              session.setBeatId(null);
              setInitialBeatId(null);
            }}
            onSelectionChange={(next) => {
              setSelection(next);
              if (next !== null) {
                session.setParagraph(next.paragraphIndex);
                writeMemory("write:caret", { chapterId: chapter.id, from: next.from, to: next.to });
              }
            }}
            restoreCaret={caretToRestore}
            /*
             * ~~`renderSelectionPanel`：查找开着的时候不弹协作卡。正文那边「新选中一段就自动打开
             * 协作卡」是平时想要的，但跳到下一处命中也是一次新选中——不挡的话，作者每按一次
             * ↓ 就被弹一张卡，卡还盖在他要看的那一处上。关掉查找就照旧。~~
             *
             * 作者 2026-09-12：「取消正文中点击、或选择文本时的小圆点按钮和弹出对话框。取而代之地，职能移交给下方的输入框」。卡撤了，这条口子跟着撤了。
             * 查找开着时，底栏那条引用条照样跟着选区走：每按一次 ↓ 选中换一处，引用条上的字跟着
             * 换一次。调度端的话是「照实报，别自己加规则」——这里**没有**加「查找开着就不跟」这一类
             * 判断；浏览器里量出来吵不吵，写在 131 的报告里。
             */
            topInset={headerOverlay ? headerReveal.zoneHeight : 0}
            headerCover={headerOverlay ? headerReveal.cover : null}
          />
        )}
        </div>
        {/*
         * ~~协作输入框浮在正文底栏上的那个位置（`<main>` 底部一个空盒子，输入框 portal 过来）~~——LB（作者 2026-09-18「其它部分
         * 仍然占据完整height，协作栏在低端居中且float」）起底栏是三页外面**唯一的一条**浮层（`CollabDock.tsx`），横向铺的就是这一列
         * （左边章树 232px、右边侧栏 316px），里面照旧 `mx-auto max-w-[760px] px-14`，和正文那一栏同宽：框的左右边正对着字的左右边。
         *
         * **作者 11-14（单子 order-collab-layout-abcf · A）：输入框挪进协作栏最底下，不再浮在这一列上**，下面这一大段
         * （横着铺在这一列、`pb-52` 为它留的那 208px）都是历史；正文两处的底边收成 `pb-16`（`PlainTextManuscript`、`PreviewManuscript`）。
         *
         * ~~**正文两处 `pb-52` 一个字没动，是量过之后决定的。**~~ 2026-09-10 在
         * 127.0.0.1:5174 上，窗口内高 1002、正文滚到底，量「正文最后一行的下沿」到
         * 「白药丸的上沿」：
         *
         * - 正常态（`PlainTextManuscript`，`pb-52` 在它的 `mx-auto` 那一层）：**121px**
         * - 预览态（`PreviewManuscript`，同样 `pb-52`）：**121px**
         *
         * 两态同数，因为两边正文栏用的是同一套 `mx-auto max-w-[760px] px-14 pb-52 pt-7`。
         * 121 > 0 就是没盖住，所以不加 padding——`pb-52` 本来就是为「底下有东西」留的
         * 那 208px，浮栏（药丸 90.5 + 底距 24）正好落在这段留白里。真要有一天盖住了
         * （比如药丸涨到五行），回来的判据是把这个数重量一遍，而不是凭手感加。
         * LB 挪完底栏之后在真 chromium 里重量过，数写在 `CollabDock.tsx` 头上。
         */}
        </div>
        {overviewOpen && <ChapterOverview chapterId={chapter.id} text={text} onClose={closeOverview} />}
      </main>
      {/*
       * ~~挂点只递给侧边栏这一支~~——LB 起挂点由 `CollabDock` 给，三页一样；这一页不再包 `ComposerSlotProvider`。
       */}
      <WriteSidebar dimmed={beatModeActive} />
      {beatModeActive && !initialBeatSelection && selectedBeat !== null && (
        <button
          type="button"
          aria-label="完成节拍范围调整"
          onClick={() => {
            session.setBeatId(null);
            setInitialBeatId(null);
          }}
          className={`absolute left-1/2 top-3 ${LAYER.popup} flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/45 bg-(color:--c-172c2a)/90 px-4 py-2 text-[13px] text-white shadow-lg`}
        >
          <span
            className="h-2 w-2 rounded-full"
            style={{ background: selectedBeatColor }}
          />
          正在调整「{selectedBeat.title}」 · 点击完成
        </button>
      )}
      {initialBeatSelection && (
        <button
          type="button"
          aria-label="取消设置节拍初始范围"
          onClick={() => {
            session.setBeatId(null);
            setInitialBeatId(null);
          }}
          className={`absolute left-1/2 top-3 ${LAYER.popup} -translate-x-1/2 rounded-full border border-white/45 bg-(color:--c-172c2a)/90 px-4 py-2 text-[13px] text-white shadow-lg`}
        >
          在文稿中点击一个段落，或按住并上下拖动选择连续段落 · Esc 取消
        </button>
      )}
      {/*
        ~~正文界面的浮窗挂在这里（创作页一卸它跟着卸）~~——作者 09-29「action button 跨页面，在其他页面也应该显示按钮和浮窗，就像AI协作
        按钮一样」：挪到三页外面那一层（`VariantA` 的 `Workbench`），换页不卸。
      */}
    </div>
  );
}
