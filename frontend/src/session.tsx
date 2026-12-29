import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { fetchCardCategories, fetchWork, packageGeneration, type WorkLoadFailure } from "./api/client";
import { fetchWorkRevision, subscribeRemoteEvents } from "./remoteEvents";
import { DEFAULT_AI_MODE, fetchAiMode, putAiMode, type AiMode, type AiModeState, type ModeChange } from "./api/aiMode";
import { rememberStatuses, rememberedStatus } from "./chapterStatus";
import type { ThreadPin } from "./agent/activeThread";
import {
  createBeat,
  createChapter as sendCreateChapter,
  createVolume as sendCreateVolume,
  createConcept,
  createMaterial,
  createNote,
  createNoteFolder,
  createPlanNode,
  createRelation,
  createTextRef,
  createTimeNode,
  createWritingRule,
  deleteBeat as deleteBeatWrite,
  deleteCardSnapshot,
  deleteChapter as deleteChapterWrite,
  deleteConcept as deleteConceptWrite,
  deleteMaterial as deleteMaterialWrite,
  deleteNote as deleteNoteWrite,
  deleteNoteFolder as deleteNoteFolderWrite,
  deletePlanNode as deletePlanNodeWrite,
  deleteRelation as deleteRelationWrite,
  deleteStoryLine as deleteStoryLineWrite,
  deleteTextRef as deleteTextRefWrite,
  deleteTimeNode as deleteTimeNodeWrite,
  deleteWritingRule as deleteWritingRuleWrite,
  dissolveTimeNode,
  fetchChapterDeleteImpact,
  fetchDeletionImpact,
  deleteBatch,
  type BatchDeletion,
  type BatchDeletionImpact,
  fetchStoryLineDeleteImpact,
  patchBeat as patchBeatWrite,
  patchChapter as patchChapterWrite,
  createStoryLine as sendCreateStoryLine,
  deleteVolume as deleteVolumeWrite,
  reorderStoryLines as reorderStoryLinesWrite,
  reorderVolumes as reorderVolumesWrite,
  reorderMaterials as reorderMaterialsWrite,
  regroupTimeNode,
  updateStoryLine as updateStoryLineWrite,
  updateVolume as updateVolumeWrite,
  patchCardExistence,
  patchConcept,
  patchMaterial,
  patchNote,
  patchNoteFolder,
  patchPlanNode,
  movePlanNode as movePlanNodeWrite,
  restoreTombstone,
  patchRelation,
  patchTextRef,
  patchTimeNode,
  patchWritingRule,
  putBeatRanges,
  putCardText,
  putCardFieldValues,
  fetchCardCategoryFieldsImpact,
  fetchStoryLineFieldsImpact,
  type CardCategoryFieldsImpact,
  type Fetched,
  patchWork,
  relocateNote,
  relocateNoteFolder,
  relocateChapter as relocateChapterWrite,
  setChapterStatuses as setChapterStatusesWrite,
  relocateTimeNode as relocateTimeNodeWrite,
  TIME_MOVE_INVERTS,
  type InvertedCard,
  reorderBeats as reorderBeatsWrite,
  reorderPlanNodes,
  saveChapterText,
  saveChapterOutline,
  saveVolumeOutline,
  restoreRemovedChange,
  undoChapterStructure,
  mergeChapters as mergeChaptersWrite,
  splitChapter as splitChapterWrite,
  splitChapterIntoNext as splitChapterIntoNextWrite,
  type ChapterSplitIntoNextChange,
  type ChapterStructureUndoResponse,
  type ChapterMergeBody,
  type ChapterSplitBody,
  type ChapterStructureChange,
  type RestoredRows,
  type BeatPatchBody,
  type ChapterClearedRefs,
  type ChapterDeleteImpact,
  type StoryLineDeleteImpact,
  type StoryLineFieldsImpact,
  type ClearedRefs,
  type BeatRangesBody,
  type MaterialPatch,
  type WritingRulePatch,
  type WriteResult,
  type WriteFailure,
  createCardCategory as createCardCategoryWrite,
  patchCardCategory,
  patchCardCategoryFields,
  patchStoryLineFields as patchStoryLineFieldsWrite,
  FIELD_VALUES_WOULD_DROP,
  deleteCardCategory as deleteCardCategoryWrite,
  putCardCategoryOrder,
  postLockToggle,
  adoptOnBackend,
  undoOnBackend,
  undoBatchOnBackend,
  type AdoptResponse,
  type AdoptSeen,
  type BatchUndoResponse,
  type UndoResponse,
} from "./api/writes";
import { lockKey } from "./locks";
import { chapterAfterDelete, type DeletionItem } from "./deleteMany";
import { useBookLease } from "./bookLease";
import { BOOK_ELSEWHERE_DETAIL, ELSEWHERE_LEAD, elsewhereStep, setBookReadOnly } from "./bookReadOnly";
import { backupOffers, dropBackups, readBackups, writeBackups, type BackupOffer, type BookBackups } from "./draftBackup";
import { invertsAfterMove, pointRanksOf, swapRange } from "./timeMove";
import type { SwappedCard } from "./changeList";
import { rebase, rebaseRecord, rebaseRows, removedKeys } from "./remoteLanding";
import { proposalOf } from "./agent/proposalEdits";
import {
  chaptersDropped,
  isChapterShaped,
  landBeatGroups,
  landChapters,
  landPairBeatGroups,
  landPairChapters,
  landTextRefs,
  type ChapterPairStructure,
  type Structure,
} from "./manuscriptStructure";
import {
  sameValue,
  useWriteQueue,
  type BaseCells,
  type BaseCheck,
  type Conflict,
  type FailureMode,
  type GoneWrite,
  type Slot,
  type WriteAction,
  type WriteDescription,
  type WriteStatus,
} from "./api/writeQueue";
import { chaptersInBookOrder, mergeTargets, nextInBook, type MergeSide } from "./chapterSplit";
import { work as sampleWork } from "./fixture";
import { ulid } from "./ids";
import {
  NEW_NOTE_FOLDER_TITLE,
  canMoveNoteFolder,
  noteFolderSubtree,
  noteFolderTitle,
  orderNoteFolders,
} from "./noteFolders";
import { WorkLoading, WorkUnavailable } from "./WorkGate";
import { hasUnsavedWork, registerUnsavedProbe } from "./unsavedWork";
import { WorkHome } from "./packages/WorkHome";
import type { TextEdit } from "./findReplace";
import {
  defaultBeatColor,
  remapBeatRangesAfterTextChange,
  shiftBeatRangesAcrossEdits,
  shiftBeatRangesAtEdits,
  type BeatRangeClaim,
} from "./manuscript";
import {
  buildNarrativeOrder,
  chapterLabel,
  chapterOf,
  currentStoryTime,
  dissolveTimeFolder,
  regroupTimeFolder as regroupTimeNodes,
  insertChapterAt,
  insertNodeAt,
  insertTimeNodeAt,
  moveSiblingNode,
  moveTimeNode,
  nodeById,
  normalizeChapterTitle,
  noteTitle,
  UNNAMED_CHAPTER,
  planNodeNumberLabel,
  relocateChapterIn,
  dissolveVolumeIn,
  relocatePlanNode,
  removeNodeSubtree,
  removeTimeSubtree,
  tensedCardById,
  timeDeleteAccount,
  timeSubtreeIds,
  planSiblings,
  timeSiblings,
  withSiblingOrder,
  withTimeOrderApplied,
  versionAt,
  type StoryTime,
} from "./model";
import type { LiveApplied, LiveFace, LivePlace, LiveTarget } from "./liveTarget";
import type { LiveThen } from "./liveThen";
import { sectionOf, type LiveSection } from "./liveScrubber";
import type { CardStatus } from "./statusWords";
import type { LiveLayer } from "./liveShadow";
import type { SettingsCategoryId, SettingsLanding } from "./settings/panel";
// ~~`currentLiveModeEnabled` / `useCollabSettingsQuiet`（`./settings/collabStore`）~~：live mode 的开关 10-15 拿掉了，会话不再读那一份设置。
import {
  LIVE_RANK_UNKNOWN,
  liveAllHandled,
  liveCursor,
  liveCursorStatus,
  liveNextPending,
  liveFaint,
  liveInit,
  liveIsLocked,
  liveLockedStep,
  liveLockLead,
  liveNote,
  livePosition,
  liveReduce,
  liveShowing,
  liveSlotStatus,
  liveTrail,
  liveTypingLock,
  liveVersions,
  liveUnseenCount,
  type LiveEvent,
  type LiveOutcome,
  type LiveSeed,
  type LiveState,
} from "./liveMode";
import { NO_TALLY, settleAutoDecisions, useAutoRunning, type AutoDecision, type AutoTally } from "./agent/autoMode";
import type { LiveDeckHandle, TogetherEnd } from "./agent/cardDecisions";
import { defaultMoments } from "./pickers";
import { cardReveal, type CardRef } from "./cardTemplates";
import { buildCardEntry, buildOutlineEntry, chapterWords } from "./contextList";
import { revealInFloat, updateFloatLayout } from "./floatLayout";
import {
  carriedFieldValues,
  droppedFieldValues,
  droppedNodeValues,
  fieldsOfCategory,
  isEmptyValue,
  mergeNodeValues,
  normalizeTemplate,
  normalizeValue,
  templateProblem,
  valueProblem,
} from "./fieldTemplates";
import type {
  ContextEntry,
  ContextList,
  ContextSection,
} from "./contextList";
// 浮窗里开着的卡才会带进来的四种条目（F5）：见 `applyContextOverrides` 的第三个来源。
import { buildBeatEntry, buildLineEntry, buildNoteEntry, buildTimeEntry } from "./contextList";
import type {
  Beat,
  BeatRangeUpdate,
  BeatTextRange,
  CardCategory,
  FieldDef,
  FieldValue,
  Fielded,
  LockRef,
  ChangePreviewTarget,
  Chapter,
  ChapterStatus,
  LiveShot,
  Concept,
  ContextAddition,
  ContextOverride,
  ManuscriptSelection,
  Material,
  NarrativePoint,
  Note,
  NoteFolder,
  NarrativeSpan,
  OutlineTarget,
  AskOutcome,
  FormalLanding,
  PendingAskTarget,
  PlanNode,
  PlanPane,
  Relation,
  SettingView,
  StoryLine,
  Page,
  Surface,
  Tensed,
  TextRef,
  TimeNode,
  Work,
  RuleScope,
  WorldPane,
  WritingRule,
  WritingTarget,
  Volume,
  VersionDrawing,
} from "./types";
import { saidOf } from "./agent/versionFamilies";

export type CardKind = "concept" | "relation";

/** 换一次分类动了什么（`changeCardCategory`）：换之前、换之后的分类和「最初那一份」正文；正文换成了模板时 `templated` 是那个分类名。 */
export type CardCategoryChange = {
  kind: CardKind;
  id: string;
  before: { type: string; description: string };
  after: { type: string; description: string };
  templated: string | null;
};

/**
 * 换完分类卡上挂着的那一句（「正文换成了『…』的模板 · 撤回」「换成「X」后，这几格不在新分类里：……」，`WorldSettingRail.tsx` 的
 * `CardCategoryControl`）记着的那一下：换分类那一下动了什么，加上留在旧分类里的那几格的名字。
 */
export type HeldCategoryChange = CardCategoryChange & { leftBehind: string[] };

/** 照提议建一个分类时（D：采纳「分类新增」、撤回「分类删除」）`createCardCategory` 多收的那几格，见那一处。 */
export type CardCategorySeed = {
  /** 照这个 id 建（提议里铸好的、撤回时原来那一个），不给后端铸。 */
  id?: string;
  description?: string;
  fields?: FieldDef[];
  /** 建好之后这一类的整份先后（含它自己）；建出来排在这一类最后（同后端），先后不一样就跟着发一笔 `PUT /card-categories/order`。 */
  order?: readonly string[];
};

/**
 * 新增一条写作守则时，**由调用方说了算**的那两格（`insertWritingRule` 的第二个参数）。
 *
 * 两格都不给就是守则页那条路：id 自己铸、没有来源。给的只有一处——采纳「加进写作守则」
 * 那张提议卡（`design-proposal-cards.md §2`）：id 要用后端提议那一刻铸好的那个
 * （`design.md §10`：id 一律用 payload 里的，前端不重铸），来源指回那条变更条目。
 */
export type WritingRuleOrigin = {
  id?: string;
  sourceChangeItemId?: string | null;
  /**
   * 撤回一条「写作守则删除」（F 单）：照采纳记录原样建回来——启用、两个时刻都照记录（守则按建的那一刻排，时刻放回去位置就回去了），
   * 也照这几格发给服务端（`createWritingRule` 的 `restore`）。别的路不给。
   */
  restore?: { enabled: boolean; createdAt: string; updatedAt: string };
  /** 适用范围（作者 10-21 使用意见第 8 条）：采纳一条带范围的「新增守则」、撤回删掉的一条有范围的守则时给；不给是全部。 */
  scope?: RuleScope[];
};

/**
 * 采纳一条「新添一章」提议时，那一章的每一格由调用方说了算
 * （`design-proposal-cards.md` §2 表第 3 行）。
 *
 * `id` 是**后端提议那一刻铸好的**，这一侧不重铸（`design.md §10`）；`position` 是**卷内
 * 槽号**（`Chapter.position` 每卷从 0 重新数），由接线层拿 `model.ts` 的
 * `chapterPositionAfter` 从 `afterId` 换出来——会话这一层不认识「排在谁后面」。
 */
export type ChapterSeed = {
  id: string;
  volumeId: string | null;
  position: number;
  title: string;
  text: string;
  outline: string;
};

/**
 * 删一卷（连章）之前摆给作者看的那几样（`dissolveVolume` 交给 `ask`）：删的是哪一卷、里面的章并进哪一卷（`null` = 未分卷）、
 * 有几章。确认框上的话由界面拟（同 `deleteChapter` 的 `ask`）。
 */
export type VolumeDissolvePlan = {
  volume: Volume;
  into: Volume | null;
  chapters: number;
};

/**
 * 采纳一条「新参考资料」提议时那张卡的每一格（§2 表第 14 行）。`id` 同 `ChapterSeed`。
 * `position` 是全书那一组里的槽号（参考资料不分组），由 `positionAfterByPosition` 换出来。
 */
export type MaterialSeed = {
  id: string;
  position: number;
  title: string;
  useWhen: string;
  body: string;
};

/**
 * 采纳一条 AI 提的「新笔记」、撤回一条「删笔记」时那张笔记（G 单）。`id` 同 `ChapterSeed`。两个时间只有撤回删笔记给（照原样放回去）。
 */
export type NoteSeed = {
  id: string;
  body: string;
  createdAt?: string;
  updatedAt?: string;
};

/**
 * 采纳一条「新添节拍」提议时那个节拍的每一格（§2 表第 7 行）。`id` 同 `ChapterSeed`。
 *
 * `position` 是**本章那一组**里的槽号，由接线层拿 `positionAfterByPosition` 从 `afterId`
 * 换出来；`range` 已经是写入口要的那个对象（payload 里的两个数由接线层转好）。
 */
export type BeatSeed = {
  chapterId: string;
  id: string;
  position: number;
  title: string;
  range: BeatTextRange | null;
  color: string;
  tailFollowing: boolean;
};

/** live 面板那张紧凑列表的一行：这一次预览队列里的一格。 */
export type LiveProgressRow = {
  itemId: string;
  status: CardStatus;
  /**
   * 这一格落在哪一章（或哪一栏）——胶囊上的拖动条按它分段（`liveScrubber.ts` 的 `sectionOf`）。画不出来的那几格（`target` 是
   * `null`）是 `null`，拖动条让它跟着前一格。
   */
  section: LiveSection | null;
  /** 面板还没报过它是什么（不该发生：进队列之前都报过）时是 `null`，那一行只摆状态。 */
  face: LiveFace | null;
  /** 胶囊正停在这一格。 */
  current: boolean;
  /** 这一处有几个版本（继续抽卡出来的几版并在一处）：≥ 2 时那一行写「· N 版」（单子 order-fe-reroll-version-deck 第 6 条：一家几版算一行）。 */
  versions: number;
};

/**
 * 这条对话里的一条提议（一家几版算一条），协作输入框上面那一条和它弹出来那一栏用（第二期 2c，单子 order-tabs 5.2）。不在预览时也有——面板报上来的那份目录
 * （`liveCardsRef`），同「待处理 N 条」（`livePending`）一处数。
 */
export type LiveOverviewRow = {
  /** 这一家第一版（面板最先报上来的那一条）。 */
  itemId: string;
  /** 一家里有一版采纳了就是已采纳；都没结论、定位得住是待处理；用不上 / 定位不住是失败；否则是那一版的结论。 */
  status: CardStatus;
  face: LiveFace | null;
  versions: number;
};
export type LiveOverview = { readonly rows: readonly LiveOverviewRow[] };

/**
 * 正文先不能打字的那一条（`Session.typingLock`）：哪一类（正文上方那一句按类说它要动什么）、动到哪几章。`outlineChapterIds`：这几章的章纲也先不能改
 * （拆章 / 合章，EXP-BATCH4 P7，`LiveTarget.outlineVoids`）；别的类是空的。
 */
export type TypingLock = { kind: string; chapterIds: readonly string[]; outlineChapterIds: readonly string[] };

/**
 * 要设置页落到哪一类 / 哪一节（两处「前往设置」、上下文清单里写作守则那一行、live 落到写作守则）。设置页认 `requestId`：每来一个新号落一次，
 * 落完作者自己点别的类照旧（作者 11-15 批，单子 order-history-settings-pages）。
 */
export type SettingsRequest = { category: SettingsCategoryId; landing: SettingsLanding | null; requestId: number };

export type Session = {
  /** 最近一个内容页（创作 / 故事计划 / 世界观）。在「历史」「设置」页上照旧是进来之前那一页——协作栏的上下文、live 都认它；画哪一页认 `page`。 */
  surface: Surface;
  /** 作者眼前是哪一页（`Page`，作者 11-15）：`surface` 之外多了「历史」「设置」两页。主区按它画、图标栏按它亮。 */
  page: Page;
  /**
   * Which chapter the author is on, or null when the work has none — 没有选中
   * is a state the surfaces render, not a value that failed to arrive. The
   * selected node, concept, relation and material read the same way.
   */
  chapterId: string | null;
  beatId: string | null;
  writingTarget: WritingTarget | null;
  /**
   * 一次性的「去计划页改这一卷 / 这一章的纲目」，`null` = 没有人在请求。
   * 见 `types.ts` 的 `OutlineTarget`——那里写了 `requestId` 在这条路上为什么承重。
   */
  outlineTarget: OutlineTarget | null;
  /**
   * 正在正文上看的那一条提议，`null` = 没有人在预览。见 `ChangePreviewTarget`。
   *
   * **只有「选中的是哪一条」上到这一层。** 整份清单、`editing`、`awaiting` 都还留在
   * `ChangeListPanel` 自己里：那些是「作者正在这一格里做到一半的事」，跟着那一格
   * 重挂清掉才对，跨页面带过去只会把一次半途的编辑摆到另一屏上去（裁决 Q3）。
   *
   * 上一版这里的理由写的是「变更清单三个页面都挂」。那一格 2026-09-09 撤掉了
   * （作者：「协作清单都撤掉」），理由换成了同一形状的另一条：提议现在长在页边协作
   * 里那张卡上，而**协作**三个页面都挂——作者可以在世界观页点开预览、再切回创作页
   * 读正文，预览得跨过这次换页活下来。见 ~~`collabSection`~~ `CollabBody`（B8-3 起协作那一格不是一段了）。
   */
  changePreview: ChangePreviewTarget | null;
  /*
   * ~~`liveEnabled`：设置里那个 live mode 的勾（跟人走、持久化，L9）。开着 = AI 新提的每一条都往队列里排、自动跳；关着 = 普通模式，点一张
   * 卡只在正文上看那一条~~——作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用，成为程序的默认启用项，不再
   * 支持禁用。」这一格拿掉了：一直是开着的那一样。
   */
  /**
   * 这一次预览开没开——~~和上面那个勾是两件事（作者 2026-09-22）~~（那个勾 10-15 没了）。胶囊上「退出」只把它关掉；
   * 胶囊只在它开着的时候画。
   */
  liveActive: boolean;
  /**
   * 作者**这一次**预览里自己把章纲 / 卷纲的单编缩小回总览过（提议卡 fe-newkinds）。
   *
   * 看一条章纲 / 卷纲修改时默认用单编（全屏）看（作者 09-23：「在切换到章纲/卷纲编辑diff预览的时候默认用全屏方式预览」）；
   * 作者缩小回总览了，这一次 live 里就尊重他，下一条章纲不再拽回单编（09-23 定的口径），总览里那一行照样画 diff。**记在会话
   * 上、不记在大纲那一格里**：live 跳到别的页再回来，那一格卸掉又挂上，这件事得还在。预览一关就清（`liveActive` 落回 `false`）。
   */
  liveOutlineOverview: boolean;
  /** 作者在一条章纲 / 卷纲修改的单编上按了缩小（或 Esc）。见 `liveOutlineOverview`。 */
  noteLiveOutlineOverview: () => void;
  /**
   * 正画着 diff，所以作品这会儿改不动。
   *
   * **它就是 `liveIsLocked(live)`，全仓只有这一个判据**（`liveMode.ts` 抬头写了为什么
   * 锁不另立一个状态：两份说法迟早分家，分家的结果是「画着 diff 却能打字」或者「什么
   * 都没画却改不了字」）。各处写入口读它，自己不再算第二遍「是不是只读」。
   *
   * 唯一的例外跟着「什么都没画」走：✓ 写成之后光标停在那一条的正式页面上（`liveFormalPlace`）时一笔 diff 都不画，也就不锁。
   */
  liveLocked: boolean;
  /**
   * 作品这会儿改不动：live 锁着（`liveLocked`），**或者**这一页只能看（`bookElsewhere`：这本书在另一个页面里开着、或者刚接手那一遍重读还没回来）。
   * 写入口（按钮、拖拽、输入框）读这一格灰掉 / 只读；那一句由 `useLiveLock` 按哪一样锁着说（单子 order-fix-readonly-import，CONTROL 11-27）。
   * 只管 live 自己那几样的地方（切书、新建书不归只能看管；节拍高亮、⌘F 查找）照旧读 `liveLocked`。
   */
  writeLocked: boolean;
  /**
   * 正在预览的这一条在哪几章正文上打字会作废、正文先不能打字（作者 11-01：预览拆章 / 合章 / 节拍范围这几类时锁正文；`liveMode.ts` 的
   * `liveTypingLock`）。`null` = 不锁：没在预览、光标那一条不是那几类、已经有了结论、或者是 ↗ 进来看的已处理的卡（那时另有
   * `liveRecalled` 只读）。
   *
   * **和 `liveLocked` 不是一回事**：那一格锁的是作品别处（章树、大纲、浮窗……），正文那一块的只读不看它——改章名、挪章、删章预览时照样能写
   * （作者同一句话）。这一格只管正文：屏幕上这一章在 `chapterIds` 里，正文只读（`VariantAWrite.tsx` 的 `WriteSurface`）。它亮着时
   * `liveLocked` 一定也亮着（都要光标停在一条画得出来的上面），所以 ⌘Z / ⌘F 那条键盘路、节拍把手照旧由 `liveLocked` 挡。
   */
  typingLock: TypingLock | null;
  /**
   * ✓ 写成之后正显示的那一条的**正式页面**在哪（作者 2026-09-26：「live mode中点击✓后，应该将当前页切换到最近审批确认的这个
   * 条目的正式页面」）；没在显示是 `null`。这时候光标停在它身上，但 `liveTarget` / `changePreview` / `liveLayers` 都是空的——主界面
   * 就是改完之后真的那一处。光标一走开（›、‹、点面板上一行）就回到普通的预览。
   *
   * 读它的只有「要按落点开东西」的那几处（章纲 / 卷纲的单编）：画 diff 的地方读 `liveTarget`，这时候什么都不画。
   */
  liveFormalPlace: LivePlace | null;
  /** 正文那一族切到正式页面时，要选中、滚进视野的那一截（`FormalLanding`）。创作页正文吃掉它。 */
  formalLanding: FormalLanding | null;
  /**
   * 胶囊上那一格：第 `at` / `total` 处。`null` = 这一轮还没有可看的。
   *
   * `unseen`（还有几处没亮过）照旧算、照旧给，**胶囊上不画**——作者 2026-09-22：「胶囊中
   * 还有 X 处没看的提示去掉」。
   */
  liveNav: {
    at: number;
    total: number;
    unseen: number;
    /** 光标停着的那一处要说的一句（已应用、已拒绝、失败……）；什么都不用说是 `null`。 */
    note: string | null;
    /**
     * 这一次的队列里一条待处理的都不剩了（`liveAllHandled`）：胶囊换成「完成」的样子（作者 2026-09-27）。和 live 面板上「待处理 X」
     * 那个数同一个口径（都问 `liveSlotStatus`）：X 是 0 的时候它就是 `true`。
     */
    done: boolean;
    /**
     * 光标停着的那一处的状态（`liveCursorStatus`），没有光标是 `null`。胶囊按它整枚换色、不摆状态小签（作者 2026-09-27：「显示已同意的
     * 条目时badge不是添加一个新的「已应用的小气泡」，而是整个badge变绿」「已拒绝的也是显示成淡红色的，失效显示成淡灰色的，不再显示状态
     * 小签」）。~~`adopted: boolean`~~——只认已采纳那一版，下午扩成四种。退出钮变实心绿只看 `done`。
     */
    status: CardStatus | null;
  } | null;
  /*
   * ~~`liveCarousel`：胶囊下面写不写「轮播中」（作者 2026-10-11：「上面proposal轮播可以提示正在轮播中」）~~——作者 2026-10-15：「live mode不自动
   * 跳转，只要用户不点击，永远停留在第一条」。没有轮播，这一句不再有。
   */
  /**
   * **协作历史跟着 live 光标走**（作者 2026-10-11：「livemode胶囊上点击采纳，跳转到下一条的时候，下方协作历史也应该移动到下一条所在的位置。
   * 同一个卡片存在多版的时候，在胶囊上切换版本时，下方协作历史也应该移动到切换条所在的位置」）：光标停到另一条上时记一次「去那张卡」，
   * 协作格那一层（`CollabDock`）照它找卡、滚过去、闪一下——走主界面点 diff 回侧栏那同一条路（`revealProposedItem`），这里不碰 DOM。
   *
   * 哪几路算（CONTROL 2026-10-11 定，`runLiveFollowing`）：胶囊 ✓ ✕ / 卡上「应用」「放弃」之后跳下一条（`afterDecision`）、批量停下跳到
   * 停下那一条、一条不剩切到正式页面、切「第 N 版」、‹ › / 拖动条 / 提议列表点一行、「进入」、~~生成完跳回第一条~~（作者 10-15 不自动跳，
   * 拆了）。**不算的**：作者在协作历史里点卡进来（`toggleChangePreview`，卡就在他眼前）、生成中新到的第一条亮起来（`proposed`，~~生成中自动
   * 轮播~~；对话正贴着底往下长，滚上去会和贴底打架）。
   *
   * `requestId` 每次加一：同一条连着来两次（走开又走回来）也要再滚一次。`null` = 还一次都没有。
   */
  liveFollow: { itemId: string; requestId: number } | null;
  /**
   * live **换到某一条**的那一下记一个号（状态机发 `reveal` 效果：点卡进来、胶囊前进后退 / 切版本、采纳拒绝后跳下一条、生成中新到的第一条亮起来（~~生成中轮播换过来~~）……
   * 哪一路都算）：主界面落到那一条第一处改动上，认的就是它（作者 10-12：「diff mode里预览部分，直接移动到出现diff的部分」，`landing.ts`）。
   *
   * **认令牌，不认内容**：同一条又亮一次（走开又走回来、熄了再点亮）号涨一格、再落一次；生成中这一条的字还在长（状态机只发 `highlight`，不发
   * `reveal`）号不变，不把作者自己滚过的位置拉回去。和正文预览的 `changePreview.requestId` 是同一个计数（`changePreviewSequenceRef`），令牌
   * 只有一份来源。`null` = 还一次都没有。
   */
  liveReveal: { itemId: string; requestId: number } | null;
  /**
   * 作者在**对话里那张提议卡**上按了「应用」（「覆盖应用」「就用这一处」同）或者「放弃」。预览开着、这一处在这一次的队列里，
   * 就照胶囊上的 ✓ ✕ 走（`afterDecision`）：记下来之后跳到下一条待处理的，一条都不剩才停下（作者 2026-10-11：「点击对话中的那个卡片上的
   * 应用或者拒绝不会自动跳转，行为不一致」）。别的时候什么都不做。按下去那一下调，在动手之前（同胶囊）。
   */
  liveCardDecided: (itemId: string, outcome: "adopted" | "rejected") => void;
  /**
   * 对话里那张卡上的「连同它依赖的那几条一起采纳」按下去那一下：交回一只「走完 / 停下时叫我」，规矩同胶囊 ✓✓ 那一路（走完跳下一条待处理的，
   * 停下跳到停下的那一条）。预览没开、这几条一条都不在这一次的队列里时是 `null`（照旧不跳）。
   */
  liveCardTogether: (itemIds: readonly string[]) => ((end: TogetherEnd) => void) | null;
  /*
   * ~~`liveCardTouched`：作者在协作历史里对某一张提议卡动了手，生成中这一轮算作者接手、停轮播（作者 2026-10-14：「点击具体卡片时，停止 live mode
   * 轮播」）~~——10-15 起没有轮播可停，连同 `ChangeListPanel.tsx` 的 `onCardTouched` 一起拆了（be 的 `270f75b`）。
   */
  /**
   * 自动模式的替身这一步怎么拍板（作者 10-21，`agent/autoMode.ts`；第 6 批收官 order-adopt-b6 后全部 69 类采纳均由后端在回包前完成并带 `result`，
   * 这里接回后端已采纳的书，并按给的先后替它按放弃 `rejectForAi`）。交回这一步的结局（几条成了、几条为什么没动）。`cancelled` 每做一条之前问一次：作者半路停了就不再按。
   */
  decideForAuto: (decisions: readonly AutoDecision[], cancelled: () => boolean) => Promise<AutoTally>;
  /**
   * 有全自动替身拍板（放弃 `rejectForAi`）还没走完。兜底面板（`LiveDeckHost`）照它也挂上：卡没画出来时登记表里那一条由它登记；走完才卸。
   */
  aiAdopting: boolean;
  /**
   * 胶囊上的「‹ 上一处」「下一处 ›」。按到头也算作者接管本轮（`liveMode.ts` 的 `stepped`）。
   *
   * 不只 ±1：live 面板上点队列里的某一行，跳过去走的也是这一步（作者 2026-09-23 P4：「点某一行 = 胶囊上跳到那一处」，同一条路、
   * 不另写），隔几处就走几步。
   */
  liveStep: (delta: number) => void;
  /**
   * 胶囊下面那条拖动条：跳到队列里第 `index` 条（从 0 数）。走的还是 `liveStep` 那一步（`stepped`），只是**步数按此刻的光标现算**
   * （`liveRef`，同 `liveEnter`）——拖得快时一帧里能来好几下，拿画面上那一份 `liveNav.at` 去减会是上一拍的数，几下叠起来就跳过头。
   */
  liveJump: (index: number) => void;
  /**
   * 此刻进入预览会排进队列的有几条（live 面板不在预览时那句「待处理 N 条」，作者 2026-09-23 P4）。和进入预览算队列是**同一份**
   * （`previewSeeds`）：失败的、定位不住的不在里面，所以按下「进入 live mode」之后胶囊上的总数就是这个数。
   */
  livePending: number;
  /**
   * 这条对话的提议，一家一行、按面板报上来的先后（第二期 2c：输入框上面那一条「提议 N 条 · 第 N 轮：……」、弹出栏不在预览时那一串）。和 `livePending` 同一份目录、
   * 同一时刻重数。
   */
  liveOverview: LiveOverview;
  /**
   * 这一次预览是谁开起来的（第二期 2c，输入框上面那一条往上弹出的那一栏）：`"author"` = 作者点的（「进入 live mode」、弹出栏一行的「预览」、卡上 ↗、
   * 已处理的卡 ↗ 看当时的改动），`"ai"` = AI 在预览没开时提了新的、顺势进来的；没开过是 `null`。弹出栏只在作者自己点进来时自己打开——AI 顺势进来的那一下
   * 弹出栏要是也打开，会盖住协作栏下半截，刚回来的那一段话、失败那一格的「重试」都在底下（e2e collab-running U6）。
   */
  liveEnteredBy: "author" | "ai" | null;
  /**
   * 这条对话里每一条提议是第几轮提的（和对话里每一轮头上「第 2 轮」同一个数，`CollabThread` 的 `ordinals` 报上来）。输入框上面那一条写「第 N 轮：<最新那条的一句说明>」
   * 读它（第二期 5.2 补 2，exp EXP-BATCH38）。换对话时那一份对话自己重报。
   */
  liveOrdinals: ReadonlyMap<string, number>;
  noteRoundOrdinals: (ordinals: ReadonlyMap<string, number>) => void;
  /**
   * live 面板上那颗「进入 live mode」：此刻算队列（同点一张卡进来），落在第一条待处理上。落过去走胶囊「下一处」那一步（`stepped`），
   * 不另写一条「跳到第 1 处」。给了 `itemId`（弹出栏里那一行的「预览」，第二期 2c）就落在那一条所在的那一格上（不在队列里照旧落第一条）。
   */
  liveEnter: (itemId?: string) => void;
  /**
   * 这一次预览的队列，一格一行（live 面板那张紧凑列表，作者 2026-09-23 P4）。`null` = 不在预览（和胶囊同一个条件：`liveActive` 且
   * 有 `liveNav`）。状态走 `liveSlotStatus`，和胶囊上那一句同一个判据；数也从这里数，不另算一份。
   */
  liveProgress: readonly LiveProgressRow[] | null;
  /**
   * 正看着的这一处有几种改法、现在画的是哪一种（prd 第 42 行的「第 1 / 2 版」）。
   * `null` = 这一处只有一版，或者没有正在看的那一处——两种情形胶囊上都不摆这一格。
   *
   * `ids` 按产生顺序，`liveVersionPick` 收的就是里面的 id。
   */
  liveVersions: { at: number; total: number; ids: readonly string[] } | null;
  /**
   * 切到这一处的另一版：主界面改画那一版，侧栏那两张卡一张不动（并排摆着的就是它们）。
   *
   * 走的是和「点侧栏那张卡」同一条路（`picked`）——两处按下去要的是同一件事：这一处，
   * 现在给我画这一版。各写一条的话，胶囊切过去和点卡切过去迟早画出两种结果。
   */
  liveVersionPick: (itemId: string) => void;
  /**
   * 胶囊上的「退出」：**只结束这一次预览**——收掉 diff、解锁、拆计时器；设置里的勾不动，
   * 不发 settings PUT（作者 2026-09-22：「设置中不要取消勾选开启 live mode」）。
   */
  liveExit: () => void;
  /**
   * 一趟「一起采纳」（胶囊 ✓✓、live 面板多选 ✓）正在走：已经写成几条 / 一共几条（作者 2026-09-28：「全部应用按钮，应该在loading动画
   * （如胶囊下方出现一个正在应用的转圈icon）时显示进度」）。胶囊下面照它画「正在应用 3 / 7」；走完 / 停下就回 `null`。
   */
  liveApplying: { done: number; total: number } | null;
  /**
   * 胶囊下面那一句：一趟「一起采纳」停下时停在哪、为什么（`batchStopNote`），或者没开始的那一句。**胶囊 ✓✓ 和 live 面板多选 ✓ 共用
   * 这一处**——两路的进度都画在胶囊下面，停下时那一行换成这一句。全部写成就不留话（跳到下一条待处理的，那一下就是回音）。
   * 作者点 × 收起、下一趟开跑、退出 live 时清掉。
   */
  liveBatchNote: string | null;
  setLiveBatchNote: (note: string | null) => void;
  /**
   * 某一个面板开始 / 结束落定某一条（`kind` 为 `null` 是结束）。会话据此不认那一拍报上来的「定位不住」：采纳时正文先写进去、状态后记，
   * 那一拍它对着新正文判「找不到」，照收的话胶囊会闪成失败、按钮全没（作者 2026-09-28 要的是转圈）。
   */
  noteLiveSettling: (itemId: string, kind: "adopt" | "reject" | null) => void;
  /**
   * 「使用新版重做」拟好、还没送进对话的那句话，`null` = 没有人在等着说。
   * 见 `PendingAskTarget`——那里写了它为什么非上到这一层不可。
   *
   * **和 `changePreview` 是一对**，而这一对的理由 2026-09-09 只换了半句：拟话的口子
   * 从右栏「变更清单」那一格挪到了「协作」里那张提议卡上，而「协作」同一天上了三页，
   * 所以「三页都点得到、出口只在创作页」这件事一字未改，`askAgainAt` 末尾那句
   * `setSurface("write")` 就是那一跨。换页是把整页卸掉换上另一页（`Workbench` 那个
   * 三元），会话仍是拟话那一刻和收话那一刻唯一同时看得见的那一层。
   */
  pendingAsk: PendingAskTarget | null;
  /**
   * 上一轮**真的发出去**的那一份上下文清单，按脉络记：条目 id → 它在送出文本里的那一块
   * （`contextList.ts` 的 `entrySignatures`）。
   *
   * 「上下文」卡折叠时拿它和当前清单逐条比，只把变了的那几条摊开（B9-2，作者第二轮验收
   * 第 4 条）。**记在会话上，不在 `CollabTab` 里**：换一次页那一层就卸了，而作者切去世界观
   * 查一条设定再回来，基准不该跟着没。
   *
   * 查不到这一条脉络 = **判不出基准**（重开应用、本章第一轮、跑到一半换了页）：下半段留空，
   * 不把整张清单当成「全是新增」铺开。
   */
  sentContext: Record<string, { chapterId: string | null; entries: Record<string, string> }>;
  /**
   * 底栏引用条那两下要正文那一层做的事（作者 2026-09-12）：× 取消正文选区、点引用条滚到
   * 那一处。引用条长在「协作」那一段里（底栏 portal 到正文下面），正文在 `WriteSurface` 里，
   * 两边只在会话上碰头——同 `pendingAsk` / `writingTarget` 那几条线。**一次性请求，带号**：
   * 正文那一层记着自己吃过哪一号，重挂时从当下那一号起算，不重放旧的。
   */
  selectionRequest: { kind: "dismiss" | "reveal"; requestId: number } | null;
  /**
   * 协作那一侧「刚可能生出新东西」的计数，只增不减。清单那一头看着它重读。
   *
   * **为什么是 session 上的一个数，而不是两处之间一根直线——理由缩水了，说清楚缩到
   * 哪儿。** 上一版是「协作和变更清单是并排两段，收起哪一段就整个卸掉，而清单三页都
   * 挂、协作只在创作页，两头随时可能有一头不在」。那一格 2026-09-09 撤掉之后两头挪进
   * 了同一段——页边协作里 `propose_*` 底下那张卡——**那个强版本作废了**：卡是
   * `CollabThread` 在渲染里长出来的，收起「协作」是两头一起卸掉，不会再有「只剩一头」
   * 的那一刻。
   *
   * 留着的是弱版本：喊话的是 `CollabThread`，听话的是 `CollabTab` 交给它去画的一个
   * 节点，两边只在 `renderProposedItem` 那个回调上碰得着头（`CollabTab` 确实是两者共
   * 同的父组件，但它手上没有这个数）。为一个计数把那个回调的签名撑宽，不如走这一层
   * ——`changePreview` 和 `pendingAsk` 这两条同形状的线本来就在。
   *
   * **单调计数，不是布尔也不是时间戳。** 收话那一头拿它和自己上次见到的那个数比，
   * 差多少都只重读一次；重挂时把当下这个数当成「已经见过」，于是重挂本身不触发重读
   * （重挂那条路自己会读一遍）。布尔要有人负责清掉，时间戳在同一毫秒里连着两次就丢
   * 一次。
   */
  collabActivity: number;
  /**
   * 作者对一条提议做了决定的次数：应用落定、放弃落定、一起采纳的每一步（BU-F 起撤回也算）。和 `collabActivity`
   * 同一个形状、同一条理由——单调计数，收话那一头只认「涨了」。
   *
   * 导航条的琥珀点靠它重读（B4，D25）：作者在卡上点了应用，那一轮的点要跟着灭，而这件事协作那一侧的活动计数一次
   * 都不会报——那一侧只报 agent 的动静。
   */
  changeDecisionCount: number;
  /**
   * 协作栏里提议卡**从上往下按什么先后画**：条目 id → 它在那一轮里排第几（`CollabRound` 的 `cardOrderOf`，每一轮画完报一次）。
   *
   * live 队列照它排（作者 2026-09-27：「live mode队列为什么不按照输出的顺序显示？」）：清单面板排 `ordered` 时，一个变更集里的条目
   * 都有这一格就照它排，缺一条就退回 `position`（老数据、回复没存下来的中断轮）。~~只按 `position`~~——那是后端落库的先后，一轮里
   * 并发执行的几次提议抢锁落库，和回复里的先后对不上（真书上一轮 38 条节拍，回复里第 1 条落库排第 5）。
   *
   * 只增不减：协作那一片卸掉（折起来、换到历史）时卡不画了，已经报过的先后照旧算数。
   */
  cardOrder: ReadonlyMap<string, number>;
  noteCardOrder: (itemIds: readonly string[]) => void;
  /**
   * 此刻正在说哪一条对话（作者 2026-09-12：「一章可有多条，手动开新的」；2026-09-16 ⑤ 起
   * 对话不再属于任何章，这枚钉子也就**不带章**了）。
   *
   * 住在这一层的理由写在 `agent/activeThread.ts` 头上。读的人直接取
   * `threadPin?.threadId ?? null`。**换章不动它**——接着哪一条在发问那一刻判
   * （`agent/continuation.ts`）。
   *
   * ~~`null` = 一次都还没钉（刚开页，正在去目录里认）。~~ **2026-09-17（⑤-3d）起
   * `null` 有了确切含义：眼下没有一条已经建起来的对话。** 作者：「这一个空对话就不应该
   * 出现。它的创建应该推迟到出现用户发问之后。」所以开页、点「＋ 新对话」都**不钉**；
   * 钉上的那一刻就是作者的第一句真的发出去的那一刻。屏幕上那条还没建的新对话跑在
   * `CollabTab` 手里一枚**不进会话**的临时 id 上（见那边）。
   */
  threadPin: ThreadPin | null;
  /**
   * **还没建起来**的那条新对话（⑤-3d）。`null` = 连 id 都还没铸出来（挂载那一帧）。
   *
   * 和 `threadPin` 是**两件事**，不是同一件事的两半：钉子说「哪一条已经建起来」，这一枚说
   * 「作者眼下这条还没建的新对话叫什么」。协作那一格跑的是 `threadPin ?? draftThread`——合起来
   * 只在那一行（`CollabTab`），别处不许再合第二次。
   *
   * **为什么住在会话上而不是协作那一格自己手里。** 它得活过换页：作者在故事计划页的一条新对话里
   * 点「使用新版重做」，`askAgainAt` 会 `setSurface("write")`，而换页是把整页卸掉换上另
   * 一页（`Workbench` 那个三元）——`pendingAsk` 带着「这句话是对着哪条对话拟的」过去，收话那一头
   * 要还认得它。放在 `CollabTab` 的 state 里就是换页那一下重铸一枚新 id，那句话从此对不上任何人，
   * 一条请求都不会出去（`VariantAWrite.test.tsx`「在计划页上点『使用新版重做』，那句话跨
   * 过一次换页进了对话」抓到的就是这个）。
   */
  draftThread: ThreadPin | null;
  /**
   * 「把『协作』那一段摊开」的请求次数，只增不减。`VariantAWrite` 的 `useCollabReveal`
   * 拿它当 `SidebarReveal` 的 token——`UnifiedSidebar` 那本 `answered` 账一个 token 只认
   * 一次，所以单调计数正好。见 `requestCollabReveal`。
   */
  collabRevealToken: number;
  /**
   * 作者在正文上停着的那一处，`null` = 正文那边没有焦点（换页之前也可能压根没进过
   * 创作页）。形状和这条路为什么必须过会话，见 `ManuscriptSelection`。
   *
   * **写它的只有正文那一层**（`PlainTextManuscript` 的 `onSelectionChange`，经
   * `WriteSurface`）。读它的是「协作」和「正在参考」两格——它们三个页面都挂，而正文
   * 只在创作页上，所以这一格是单向的：创作页写，三页读。
   */
  selection: ManuscriptSelection | null;
  paragraph: number | null;
  planPane: PlanPane;
  /**
   * Which line the plan page is filtered to, or null when the work has none.
   *
   * This used to be "" for 没有选中, on the grounds that the plan page renders
   * an empty line correctly anyway. That held while nothing wrote: `""` is not
   * an id a package can hold — the backend's `_validate_id` rejects it — so
   * the moment 插入节点 started sending a real request, `""` reached the wire
   * and came back 404. Reading 没有选中 and writing without an id are two
   * different things, and `""` spelled them the same. Null spells them apart:
   * the render boundary takes `?? ""`, the write boundary checks for null.
   *
   * 2026-10-04 起 null **只**表示「包里一条线都没有」，不再兼着「有线、没指着」：故事计划页
   * 拿它决定画不画中间的节点层次。收口在 `SessionState` 里交出去之前那一道（`lineId` 的派生）。
   */
  lineId: string | null;
  nodeId: string | null;
  worldPane: WorldPane;
  settingView: SettingView;
  setSettingView: (view: SettingView) => void;
  relationId: string | null;
  setRelationId: (id: string | null) => void;
  /**
   * 世界观左栏「分类」那一段里点开的那个分类（中间那一块画它的编辑）。`null` = 没点过，中间画这一段的第一个分类。
   * 只在 `settingView === "category"` 时有意义。
   */
  cardCategoryId: string | null;
  setCardCategoryId: (id: string | null) => void;
  conceptId: string | null;
  materialId: string | null;
  /**
   * Which moment the world page is reading at. Follows 此刻 until the author
   * dials the rail somewhere else — the page has its own viewing time, but its
   * default is wherever the manuscript is.
   */
  worldTimeId: string | null;
  timeOverride: string | null;
  /**
   * What the author changed about the 上下文清单, by entry id — and nothing
   * else. See `ContextOverride`: the list itself is rebuilt from the caret on
   * every render, so untouched entries keep following the manuscript forward.
   */
  contextOverrides: Record<string, ContextOverride>;
  /** 📌 — entries added by hand, in the order they were added. */
  contextAdditions: ContextAddition[];
  /**
   * ~~作品级那个「历史版本」面板（`history/HistoryPanel.tsx`）开着没有~~——作者 11-15 批的单子把历史做成图标栏里的一页：这一格就是
   * `page === "history"`（派生，不另存）。留着这个名字是因为还原回执那一头（`afterRestore`）问的就是「历史还在不在作者眼前」。
   *
   * 原来的理由（搬到 session 上）照旧成立：作品菜单、正文按钮条、各处「此…历史」隔着整棵组件树，开的必须是同一个。
   */
  versionsOpen: boolean;
  searchOpen: boolean;
  drafts: Record<string, string>;
  /**
   * 整章落地（`landChapterRows`）那一刻作者正好又在这一章上打过字的那几章：屏幕上留着的是作者那一份，
   * 包里是落地那一份，两份不一样。创作页抬头据此说一句话（`WriteSurface`）。重新载入这本书之前一直在。
   */
  heldDrafts: Record<string, true>;
  /**
   * 保存时撞上「这一格在你编辑期间已被其他地方修改」（409 `base_changed`，BASECHECK）、扣着等作者选的那几格。横条（`ConflictNotices`）和正文 / 章纲 /
   * 卷纲 / 描述原地那一行照它画。没选之前那一格接着打字也不存。
   */
  conflicts: Conflict[];
  /** 〔保留我的修改〕：拿库里现在那一份当底稿，把屏幕上作者那一份再存一次。 */
  keepMine: (key: string) => void;
  /** 〔改用最新内容〕：丢掉作者没存的那一份，那一格换成库里那一份。 */
  takeLatest: (key: string) => void;
  /**
   * 后端写书时删掉的章 / 节拍上作者还没存进包里的字（采纳搬到后端 10.2，见 `HeldRemoved`）：创作页抬头说一句、字摆在下面能选中复制走，作者点「知道了」
   * 才收（`dismissHeldRemoved`）。重新载入这本书之前一直在。
   */
  heldRemoved: readonly HeldRemoved[];
  dismissHeldRemoved: (id: string) => void;
  /**
   * 打字那一笔回「找不到」被扔掉时作者打的字（EXP-BATCH7 单 25 · R5，`writeQueue.ts` 的 `onGone`）：计划节点、设定卡、关系、时间点……那几格指着的东西
   * 已经不在书里了（AI / 全自动在后端删掉了作者正在打字的那一项，或者别处删了）。挂在外壳上（每一页都看得见：打字的地方在故事计划、世界观，不在创作页），
   * 字能选中、能复制走，作者点「知道了」才收（`dismissHeldGone`）。同一格又扔一次换成新的那一份。重新载入这本书之前一直在。
   */
  heldGone: readonly GoneWrite[];
  dismissHeldGone: (key: string) => void;
  /**
   * 正在被拆 / 合（或撤回拆 / 合）的那几章，章 id → 抬头那一行提示（「正在拆这一章…」）。请求从冲刷完到落地（或失败）
   * 这段时间这几章**冻结**：正文、章纲、节拍的改动一律不响应（CONTROL 2026-09-17 裁决）。创作页据此把正文设成只读、
   * 在抬头说一句。
   */
  frozenChapters: Record<string, string>;
  /**
   * 作品被整个换过几次（`reloadWork`：全局历史还原、本章历史换回、导入之后重读，那一下 `resetConfirmed` 作废了在途与排着的
   * 写入）。提议卡的采纳 / 撤回拿它分「这一笔没写进去，是因为世界换了」：按下那一刻记一个数，落定是 `false` 时它变了，就这样
   * 说（fe-frozen2 C）——那一刻失败横条已经跟着旧世界收掉了，卡上不说就没有一处说。
   */
  workGeneration: number;
  /**
   * 各页画的那一份书。**看历史修改时**（已采纳的卡 ↗，`recallChange` 带着 `then.work`，fix1）是在内存里把那一条撤掉之后那一份（`liveRevert.ts`）：主界面照
   * 「它采纳之前」的样子摆，那一条当作待处理画在上面（作者 10-29「其它卡片同理」）。别的时候就是 `bookWork`。改书那几条路不读它（看的时候锁着）。
   */
  planWork: Work;
  /** 真的那一份书，看历史修改时也不换：协作栏的提议卡、判定那几处读它（卡上说的是现在的书，不是撤掉之后的样子）。 */
  bookWork: Work;
  /**
   * 此刻 — which story time applies where the author is writing. Derived from
   * the caret, not stored: the world page reads it so that opening a card
   * lands on the version the manuscript is actually using.
   */
  nowTimeId: string | null;
  planFocusId: string | null;
  /**
   * Beats as they stand right now, per chapter. Range, colour and
   * tail-following used to live in three Records beside this one only because
   * `Beat` could not hold them; it can, so they are on the beat.
   */
  beatsByChapter: Record<string, Beat[]>;
  /**
   * 界面上换页（顶部导航、页面里的跨页跳转）。~~**换到另一页算作者接手本轮 live**（作者 10-13）：本轮不再把他拽回提议那一页，见会话里
   * `authorTurn`~~——10-15 起 live 不拽人（作者：「live mode不自动跳转，只要用户不点击，永远停留在第一条」），`authorTurn` 拿掉了。
   */
  setSurface: (surface: Surface) => void;
  /** 换到某一页（图标栏那几颗、跳过来的入口）：内容页同 `setSurface`；「历史」「设置」只换 `page`，`surface` 留着进来之前那一页。 */
  setPage: (page: Page) => void;
  /** 此刻在哪：一份导航快照（标签页每个标签存一份，作者 11-15 批，单子 order-tabs；卡上 ↗ 记「回到哪」也是它）。 */
  captureNav: (options?: { scroll?: boolean }) => NavPoint;
  /**
   * 照一份导航快照把那几格原样摆回去（切标签、↗ 回去）。`tab`：是切标签——设置页只换回那一页、不再发一次落点（那一页落在哪一类记在标签自己的记忆里，
   * 发了的话每切回来一次就落回快照里那一类）。
   */
  applyNav: (point: NavPoint, options?: { tab?: boolean }) => void;
  /** 图标栏点一页回去：同 `setPage`，回创作页时正文滚回离开时的位置（还是那一章的话；作者 11-15「九页各记各的状态」）。 */
  resumePage: (page: Page) => void;
  setChapterId: (id: string) => void;
  /** 回复里的段落链接点过来（见 `jumpToParagraphs`）：正文那一格照它滚、闪。 */
  manuscriptJump: { chapterId: string; from: number; to: number; requestId: number } | null;
  /** 回复里的「第N章第a—b段」点一下：切到创作页、那一章，滚到第 a 段，第 a 到 b 段闪一下。只读。 */
  jumpToParagraphs: (chapterId: string, from: number, to: number) => void;
  setBeatId: (id: string | null) => void;
  /** `find`：落到这一章里的哪几个字（全书搜索点正文命中，FINDWRITE 第 2 节；见 `WritingTarget.find`）。 */
  openWritingAt: (point: NarrativePoint & { find?: string }) => void;
  clearWritingTarget: () => void;
  /**
   * 创作页那棵卷与章树右侧的箭头：把作者带到故事计划的「卷与章」那一格，滚到这一行，
   * 光标落进它的编辑框。编辑只有那一处，这里只负责把人送过去。
   */
  openOutlineAt: (target: Omit<OutlineTarget, "requestId">) => void;
  /**
   * 浮窗卡上的「在主界面打开 ↗」（设计 §4、§12：浮窗以只显示为主，想改去完整页面）。落在哪由模板表说（`cardTemplates.ts` 的
   * `reveal`）：大多数走 live 跳转那一条 `landAt`（换页、落格、选中），章纲 / 卷纲走 `openOutlineAt`（滚到那一行、光标进那一格）。
   * 卡已经不在了什么都不做。
   *
   * 跳去故事计划 / 世界观页时浮窗照样在（~~跟着创作页卸掉，回创作页再出来~~——作者 09-29 要浮窗跨页，那一层挪到了三页外面）。
   */
  revealCard: (card: CardRef) => void;
  /**
   * 打开一张笔记（协作气泡里 @ 笔记那个链接，作者 11-21，单子 order-mention-link）。笔记只在浮窗里、卡片模板没有 `reveal`（补了浮窗笔记卡上会多一颗
   * 「跳转 ↗」），所以单开这一个口子：走 live 落点那一条去法的笔记那一支（`landAt` 的 `notes`，`revealInFloat`）——浮窗摆到眼前，那一张开着就切过去、
   * 没开就在最上面那个窗口新开一页。笔记不在了什么都不做。
   */
  openNote: (noteId: string) => void;
  /** 跳到了、滚过了。消费者吃掉这一号之后调它，跟 `clearWritingTarget` 同一个意思。 */
  clearOutlineTarget: () => void;
  /** 改一段卷纲 / 章纲。空串就是「还没写」。 */
  /** `failure`：不传 = 作者打字（存不上留在屏幕上、等重试，D-3）；采纳 / 撤回那一路传 `"rollback"`（同从前）。 */
  setOutlineText: (scope: "volume" | "chapter", id: string, text: string, failure?: FailureMode) => WriteRefusal | undefined;
  /**
   * 纲目那一栏失焦即提交，理由同 `flushMaterialWrites` / `flushCardWrites`：离开
   * 一个框是一次落库，不是一句「等定时器」的许诺。第三个名字，同一条链。
   */
  flushOutlineWrites: () => void;
  /**
   * 点变更清单里的一条：没亮就亮起来，已经亮着的再点一下就是退出。
   *
   * 从哪一页点都是这一条路——不在当前那一章就先跳过去，不在创作页就把作者带过去
   * （「跨页面落点」），照 `openWritingAt` 那个次序做完再置状态。
   *
   * **收的是 L2 算好的整份落点**（`liveTargetOf`，L4 起）。~~上一版收的是
   * `{itemId, chapterId, text}`~~——那三格是正文那两类专用的，章、节拍那十二类凑不出
   * 「整章改完的样子」，硬凑就是在这条路上再造一份「这一类落在哪儿」的说法。
   */
  toggleChangePreview: (target: LiveTarget) => void;
  /**
   * 点一张**已处理**的卡的 ↗：进 live、跳到它那一处，画它**当时的改动**（`liveThen.ts` 算好的那一份），只能看（作者 10-29：「之前不是说，已经放弃的
   * 卡片也应该能显示当时的diff么」「同时应该进live mode，这样退出之后又回到正常正文或者之前的界面」）。正看着的就是这一条时再点一下是熄掉。
   * ~~已处理的点了不进 live、只在侧栏里滚到它~~（作者 09-23 那半句，10-29 推翻）。
   *
   * 和 `toggleChangePreview` 一样，**点下去那一刻记下作者原来在哪**（哪一页、哪一章、正文滚到哪），熄掉、退出 live 以后回到那里。
   */
  recallChange: (recall: { itemId: string; outcome: LiveOutcome; then: LiveThen & { work?: Work } }) => void;
  /**
   * 正看着的那一条已处理的卡（`recallChange`）：它的结论、位置是不是当时的（`LiveThen.moved`）。胶囊照它换成「只能看」那一档。没在看是 `null`。
   */
  liveRecalled: { itemId: string; outcome: LiveOutcome; moved: boolean } | null;
  /**
   * 创作页正文那一格登记「此刻滚到哪」的读法（卸掉时交 `null`）：卡上 ↗ 记下作者原来在哪时要读一次（`toggleChangePreview` / `recallChange`）。
   */
  registerManuscriptScroll: (read: (() => number) | null) => void;
  /**
   * 退出 live、熄掉之后，正文那一格要滚回去的那一处（↗ 之前在这一章滚到的位置）。`requestId` 每回一次加一，正文那一格吃一次。没有是 `null`。
   */
  manuscriptRestore: { chapterId: string; top: number; requestId: number } | null;
  /**
   * 正画着的那一条 L2 目标：章树、节拍行、大纲页拿它算自己那一组该画的影子
   * （`liveShadow.ts`）。`null` = 没在看任何一条。
   */
  liveTarget: LiveTarget | null;
  /**
   * **屏幕上同时画着的那几层**，按队列的次序（= 卡片从上往下那一份），**正看着的那一条
   * 排在最后**：本轮已经走过的那几处画得很浅，它画正常。
   *
   * 影子那一族（`liveShadow.ts` 的四个助手）收的是它，不是 `liveTarget`——要画的从来
   * 不止一层。`liveTarget` 留着给别的用途（锁不锁、正文预览是哪一条）。
   */
  liveLayers: readonly LiveLayer[];
  /**
   * 作者**离开**预览：侧栏横幅上那颗「退出预览」。和胶囊上的「退出」是同一件事
   * （作者 2026-09-23：「当每次离开 preview，重新进入时，会计算新的待处理队列」）——下一次
   * 进来重新算队列，这一次里处理过的就不在了。
   *
   * ~~采纳走到终点、这一条从清单上消失，都走它~~：那是面板自己收摊，不是作者离开，改走
   * `releasePreview`。混在一起的话，在侧栏里应用一条，预览就整个关了、下次进来总数少一格。
   */
  clearChangePreview: () => void;
  /**
   * 面板自己收摊：采纳走到终点、亮着的那一条不再待处理。
   *
   * **live 预览开着时它什么都不做**：这一次预览里处理过的那一条留在原位（作者 2026-09-23：
   * 「完成的卡片不自动从队列中去除」），怎么画由 `noteProposalSettled` 那一路交代。普通模式下
   * （单条预览）照旧熄掉：那份「改完之后的样子」已经是正文本身了。
   */
  releasePreview: () => void;
  // ~~`openLiveAt`：已处理的那张卡上「在主界面看」，进入预览、落在它身上~~——作者 2026-09-23：已处理的卡不再进 live mode。
  /**
   * 一条提议把自己的批阅入口登记上来（`LiveDeckSlot`）。回收回登记的那一下。
   *
   * `fallback` = 这一份是兜底的（预览开着时那个不画东西的面板，`LiveDeckHost`）：同一条卡上
   * 也登记着的话用卡上那一份，卡没画出来才轮到它。
   */
  registerLiveDeck: (handle: LiveDeckHandle, fallback?: boolean) => () => void;
  /** 胶囊上批阅光标停着的那一条要用的入口。没人登记它（或者没光标）是 `null`。 */
  liveDeck: LiveDeckHandle | null;
  /**
   * 某一条此刻登记着的批阅入口（live 面板多选那几下，作者 09-26）。每一只都是按下去那一刻再去登记表里取（同 `liveDeck`）。
   * 没人登记它是 `null`。
   */
  liveDeckFor: (itemId: string) => LiveDeckHandle | null;
  /**
   * live 预览光标此刻停着的那一条（胶囊上「第 i 处」那一条）；没在预览是 `null`。
   *
   * 和 `liveTarget` 不是一回事：定位不住的、已放弃的那几条光标照样会停上去（占一个位置、不画），`liveTarget`
   * 那时是 `null`。「回复」里合起来的那一行要据此自己展开（`CollabRound` 的 `ProposalGrouping.activeItemId`）
   * ——光标停在折着的那一行里某一条上，不管它画不画得出来，作者都得在侧栏里找得到那张卡。
   */
  liveCursorItemId: string | null;
  /**
   * 点提议卡上的「使用新版重做」：拟好的那句话交上来，作者被带到创作页的
   * 「协作」那一段，话在那里发出去。
   *
   * 上一版这里写的是「清单三个页面都挂，落点却只有创作页上那一个」。清单那一格
   * 2026-09-09 撤了，提议卡进了「协作」，而「协作」反过来上了三页——**于是这颗按钮
   * 今天在故事计划页和世界观页上也点得到**，跨页那一段不但没作废，走的人还多了两页。
   * 而换页是真的换：`Workbench` 那个三元卸掉一页挂上另一页，话存在任何一页自己的组件
   * 里都活不过这一下，只能先落在这里。
   */
  askAgainAt: (target: Omit<PendingAskTarget, "requestId">, opts?: { readonly knownVersionIds?: readonly string[] }) => void;
  /**
   * 版本卡组（作者 10-28 继续抽卡几版并行；单子 order-fe-reroll-version-deck）：每一家此刻翻到哪一版（版本 1 的 id → 那一版的 id）。没翻过的不在
   * 里面，卡组看最新那一版。卡上翻、胶囊上换版本，写的都是这一份；正在 live 里的那一处跟着它画（`showVersion`）。只在这一次打开里记着。
   */
  versionShown: Readonly<Record<string, string>>;
  /** 卡组翻到 `itemId` 那一版。live 开着、那一处正画着这一家、那一版还待处理，就换成画它（同胶囊上换版本，`picked`，侧栏不跟着滚）。 */
  showVersion: (rootId: string, itemId: string) => void;
  /** 卡组报：这一家有哪几版（胶囊上换版本时，要知道换的是哪一家）。 */
  noteVersionFamily: (rootId: string, memberIds: readonly string[]) => void;
  /** 卡组上正在生成的那几页（`VersionDrawing`），按在哪一版上点的继续抽卡认。 */
  versionDrawings: Readonly<Record<string, VersionDrawing>>;
  /** 那一页收掉（抽出来了，或者作者「放弃这一页」）。 */
  dropVersionDrawing: (derivedFromItemId: string) => void;
  /** 「再抽一次」：照那一页记着的那一句再发一次。 */
  redrawVersion: (derivedFromItemId: string) => void;
  /** 发出去了。收话那一头发完同步调它，跟 `clearWritingTarget` 同一个意思。 */
  clearPendingAsk: () => void;
  /**
   * 一条提议卡头上显示的那个标题（`ChangeListPanel` 的 `cardSubject`，面板报落点 / 结论时一起报上来的 `LiveFace.title`）。继续抽卡那一路的
   * 气泡引用块「卡片：<标题>」用它（作者 10-11）。面板还没报过这一条是 `null`。
   */
  proposalTitle: (itemId: string) => string | null;
  /**
   * 等一句「继续抽卡」（~~「在此基础上修改」~~；`derivedFromItemId` 是这一条）那一轮的结局（`AskOutcome`）。live 面板多选「继续抽卡」逐条发、前一轮回完
   * 再发下一轮（作者 09-26）。**要在拟话之前挂上**：拟话那一拍之后的下一拍就可能发出去。
   */
  waitForAsk: (derivedFromItemId: string) => Promise<AskOutcome>;
  /** 收话那一头（`CollabThread`）报：`requestId` 那一句的那一轮结束了（或者根本没发出去）。见 `waitForAsk`。 */
  notePendingAskDone: (requestId: number, outcome: AskOutcome) => void;
  /**
   * 收话那一头报：`requestId` 那一句的那一轮没说完、作者点了「重试」，同一号又发了一次（EXP-BATCH3 单 13 · U6）。卡组那一页回到「正在生成」，结局照旧
   * 由 `notePendingAskDone` 报。
   */
  notePendingAskRetry: (requestId: number) => void;
  /**
   * 这一条脉络刚跑完一轮：把它发出去的那一份清单记下来，盖掉上一份。见 `sentContext`。
   *
   * `chapterId` 是那一轮落在哪一章；**`null` 是整本书**（书里还没有章时协作钉在整本书上，2026-10-01）——基准只认
   * 「同为本章」或者「同为整本书」的上一轮。
   */
  noteContextSent: (
    threadId: string,
    chapterId: string | null,
    entries: Record<string, string>,
  ) => void;
  /**
   * 正文那一层报上来：作者现在停在哪一段 / 哪个光标位置，`null` = 没有焦点。
   *
   * 只有创作页的正文调它。别处（包括三页都挂的「协作」「正在参考」）只读不写。
   */
  setSelection: (next: ManuscriptSelection | null) => void;
  /**
   * 协作那一侧刚发生了一件「可能生出新条目」的事（某次工具调用有了返回、一轮结束）。
   *
   * 报的是**发生了一件事**，不是「去重读清单」——喊话的那一头不知道有谁在听，也不该
   * 知道。谁在听、听到了做什么，是听的那一头自己的事。
   */
  noteCollabActivity: () => void;
  /**
   * 这几条提议**删掉了**（作者删了一轮 / 一整条对话，作者 10-07）：从 live 的目录、队列、「待处理 N 条」里拿掉。正在预览、队列里有它们的，
   * 收掉这一次预览——胶囊不能停在一条已经不存在的提议上；重新进入时按剩下的那几条排。别的面板该重读的另由 `noteCollabActivity` 喊。
   */
  forgetProposals: (itemIds: readonly string[]) => void;
  /**
   * 一条提议**到了**（`CollabThread` 在段流上看见一个新的 `proposedItemId`）。
   *
   * 只记到达，不入队：变更集这一刻可能还没落库。合上 `noteProposalLocated` 才入队，
   * 理由写在会话里 `liveArrivedRef` 那一段上。
   */
  noteProposalArrived: (itemId: string) => void;
  /** 同一份判定只登记一次，整批登记完才重算队列。 */
  reportProposalList: (snapshot: object, report: () => void) => void;
  /**
   * 一条提议**读到了，落点也算出来了**（`ChangeListPanel` 逐条报）。
   *
   * `target` 为 `null` = 定位不住：照样报上来，状态机那一支会把它记在 `unlocatable`
   * 上而**不入队**（卡上照旧说它自己的话）。
   *
   * `derivedFromItemId` = 这一条是「在此基础上继续修改」哪一条改出来的（后端记的那一格）。
   * 指得中队列里已有的那一处时，它并进那一处当**新的一版**，不另占一格（L7）。
   */
  noteProposalLocated: (
    itemId: string,
    target: LiveTarget | null,
    derivedFromItemId: string | null,
    /** 这一条在卡片从上往下那一份次序里排第几（面板的 `ordered` 下标）。 */
    rank: number,
    /**
     * 报的这一份清单是**哪一次读**读回来的（面板那一侧全局递增的读序号，发请求那一刻取）。
     * 比已经记着的那一份旧就当旧消息扔掉——每张卡底下各挂一个面板、各读各的清单，旧清单会
     * 照旧再报一遍。见 `noteProposalLocated` 实现里那一段。
     */
    readAt: number,
    /**
     * 用不上（卡上写「失败」）：记在目录里，但**不进 live 队列**——进入预览时不排它，流过来也不追加（作者 2026-09-23）。已经在这一次
     * 队列里、之后才变成失败的，照旧留在原位（它算待处理，重算也不拿掉它，CONTROL 2026-10-12），换成定位不住的画法。不传 = 不是。
     */
    failed?: boolean,
    /** 这一条是哪一类、卡上标题是什么（live 面板那一行上摆的，作者 2026-09-23 P4）。不传就沿用上一次报的。 */
    face?: LiveFace,
    /**
     * 这一条是**哪一轮**提的：它那个变更集的 id，就是那一轮在后端的 id（`change_set.id = round_id`）。live 重算队列时拿它认「更早几轮里
     * 处理过的」（作者 2026-10-12，`liveMode.ts` 的 `recount`）。不传就沿用上一次报的；一次都没报过 = 不知道，不按轮拿掉。
     */
    round?: string,
  ) => void;
  /**
   * 一条提议**已经有结论了**（应用 / 放弃，或者被同组另一条顶掉）——`ChangeListPanel`
   * 逐条报（L11）。
   *
   * 和 `noteProposalLocated` 是一对：那一个只报还待处理的，处理掉的那一条从此没人再
   * 提起。缺了这一只，这一次预览里它就一直画着待处理的红绿、还锁着作品，胶囊上也说不出
   * 「已应用」「已放弃」（作者 2026-09-23：处理过的留在原位、换个画法——10-12 起只有最近一轮的留，更早几轮的、作废的由重算拿掉）。
   * ~~「下一处」会一头撞回它（`neighbour` 只跳过收了口的）~~——09-23 起前进后退本来就经过它。
   */
  noteProposalSettled: (
    itemId: string,
    /** 它现在是哪一档。 */
    outcome: LiveOutcome,
    /** 已应用、对得上的那一条怎么画淡一档；别的 `null`。 */
    applied: LiveApplied | null,
    rank: number,
    /** 同 `noteProposalLocated` 的 `readAt`。 */
    readAt: number,
    /** 同 `noteProposalLocated` 的 `face`。 */
    face?: LiveFace,
    /** 同 `noteProposalLocated` 的 `round`。 */
    round?: string,
  ) => void;
  /**
   * 这条对话**最新那一轮**在后端叫什么（`CollabThread` 报：库里读回来的那一轮是它自己的 id；本次会话里跑的那一轮，提过提议的是提议那一组
   * 的 id，还没提的给它屏幕上的 id——那个 id 和哪一组都对不上，正好就是「最近一轮里还没有处理过的」）。新的一轮一开始它就换了。
   *
   * live 拿它重算队列：最近一轮里处理过的留、更早几轮处理过的拿掉（作者 2026-10-12）。`null`、没报过（那一格没挂、历史还没读回来）
   * = 不知道，不按轮拿掉。
   */
  noteLatestRound: (threadId: string, roundId: string | null) => void;
  /*
   * ~~`noteRoundStart`：新的一轮 AI 回答开始了（L11 补），live 拿它放开「作者接管了本轮」那道闸（`liveMode.ts` 的 `round`）~~——10-15 起没有自动跳，
   * 那道闸、那个事件一起拿掉了。
   */
  /**
   * **这一轮 AI 回答整个结束了**：流完、作者停掉、出错都算（`CollabThread` 的 `onRoundEnd`）。live 拿它重算一遍队列（作者 2026-10-12：「每一轮对话
   * 结束、生成了新的条目……就重新计算」）。~~收掉「轮播中」、跳回这一次队列里第一条待处理的等审批（作者 2026-10-11，`liveMode.ts` 的 `roundEnd`）~~
   * ——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条」。
   */
  noteRoundEnd: () => void;
  /** 作者刚对一条提议做了决定（决定已经记上）。见 `changeDecisionCount`。 */
  noteChangeDecision: () => void;
  /**
   * 引用条的 ×（`"dismiss"`）或者点引用条（`"reveal"`）。`"dismiss"` 当场把会话上这一份选区
   * 清掉——引用条三页都挂，而正文只在创作页上；创作页再照现成那条路把正文里的原生选区也清掉。
   */
  requestSelection: (kind: "dismiss" | "reveal") => void;
  /**
   * 从此说的是这一条（盖掉原来那一枚）。两条路走它：目录里点了一行、接续规则判成「另起一条」
   * （那一条当场就把话发出去了，所以它一钉上就是建起来的）。
   *
   * **给 `null` = 眼下没有建起来的对话**——作者点了「＋ 新对话」，进到一个还没建的新对话界面
   * （⑤-3d）。这不是「清掉一个可有可无的缓存」：`threadPin` 有没有值**就是**「这条对话建没建
   * 起来」，见它自己那一段。
   *
   * ~~作者点了「＋ 新对话」……从此说的是这一条~~：那时候点一下当场 mint 一条钉上，于是目录里
   * 凭空多一行「当前无协作记录 · 0 轮」——正是作者 2026-09-17 要去掉的那一行。
   */
  pinThread: (pin: ThreadPin | null) => void;
  /**
   * **还没钉才钉**，钉了就不动。
   *
   * ~~打开一章时从目录里认出来的那一条：认的这一趟在路上的时候作者要是已经点了「接着这条说」，
   * 晚到的这一份不许把它盖掉。~~ 那条自动认的路 ⑤-3c 删了。**⑤-3d 起唯一的调用点是「作者的第一
   * 句真的发出去了」那一刻**（`CollabTab` 的 `onComposerSend`）：那一下才是「这条对话建起来了」。
   * 用「不盖」这一支而不是 `pinThread`：真发出去的那一句走的是同一个口子，而它在一条**已经建起来**
   * 的对话里也会叫——那时候不许把钉子重写一遍。
   */
  pinThreadIfUnpinned: (pin: ThreadPin) => void;
  /** 从此那条**还没建**的新对话是这一枚（盖掉原来那一枚）。见 `draftThread`。 */
  setDraftThread: (pin: ThreadPin) => void;
  /** 一枚都还没有才铸。开页那一下走它——StrictMode 下那个 effect 跑两遍，第二遍不许换一枚。 */
  setDraftThreadIfAbsent: (pin: ThreadPin) => void;
  /**
   * 请「协作」那一段摊开一次。两条路走它：
   *
   * - 作者 2026-09-12：「发了就自动摊开『协作』」——从底栏发出去那一下，「协作」折着就
   *   摊开，回答当场看得见（`CollabTab` 的 `onComposerSend`）；
   * - `askAgainAt`：拟好的话要送进对话，回答同样该看得见。
   */
  requestCollabReveal: () => void;
  setParagraph: (index: number | null) => void;
  setPlanPane: (pane: PlanPane) => void;
  setLineId: (id: string) => void;
  setNodeId: (id: string | null) => void;
  setWorldPane: (pane: WorldPane) => void;
  setConceptId: (id: string) => void;
  setMaterialId: (id: string) => void;
  setWorldTimeId: (id: string | null) => void;
  setTimeOverride: (id: string | null) => void;

  /** ☑ — tick or untick one entry, against whatever the default says. */
  setContextIncluded: (id: string, included: boolean) => void;
  /** The author's one line under an entry. Empty clears the override. */
  setContextNote: (id: string, note: string) => void;
  /** Which moments a card is taken at. */
  setContextMoments: (id: string, moments: (string | null)[]) => void;
  /** ⟲ — put one automatic entry's version choice back to the default. */
  clearContextMoments: (id: string) => void;
  /** ＋ 添加其他… — `seed` carries the picker's result and any prefilled note. */
  addContextEntry: (entry: ContextAddition, seed?: ContextOverride) => void;
  /** ✕ — drop a hand-added entry and everything written on it. */
  removeContextEntry: (id: string) => void;
  /** 重置 — back to the purely automatic list. */
  resetContext: () => void;

  /** 打开 / 离开「历史」那一页（`true` = `setPage("history")`；`false` 只在眼前就是历史页时回到 `surface`）。 */
  setVersionsOpen: (open: boolean) => void;
  /**
   * 设置页眼前落在哪一类；不在设置页是 `null`。~~设置框该开在哪一栏；**设置框不算一个页面**（prd）：落到这一格不换 `surface`~~——作者 11-15 批：
   * 「设置也做成全局页面吧」。live 跳到「写作守则」那一栏（L7）照旧走这里：换到设置页、落到那一类；离开那一处（落到别的页、退出 live）回到原来那一页。
   */
  settingsCategory: SettingsCategoryId | null;
  /** 设置页要落到哪一类 / 哪一节（见 `SettingsRequest`）；没人要求过是 `null`。 */
  settingsRequest: SettingsRequest | null;
  openSettingsAt: (category: SettingsCategoryId, landing?: SettingsLanding) => void;
  /** 离开设置页（眼前就是设置页时回到 `surface`）。 */
  closeSettings: () => void;
  setSearchOpen: (open: boolean) => void;
  setPlanFocus: (id: string | null) => void;
  /**
   * 空包开工引导的三件事（AC2 / AC3 / AC5）。空标题、和现在一样的标题不发；两个 `create` 返回新
   * 建对象的 id，**并且当场把选中切过去**——建完不切，屏幕上和没建一样。
   */
  setWorkTitle: (title: string) => void;
  /**
   * 锁定（作者 10-21）：点一下锁。`locked` 是点之前它显示成锁着没有（自己的或继承来的）；谁加谁减后端算，回包整份换 `planWork.locks`。
   * 在途时被点的那一个照 `lockPending` 显示（键 `lockKey`，值是点完的样子）。
   */
  toggleLock: (ref: LockRef, locked: boolean) => void;
  lockPending: Readonly<Record<string, boolean>>;
  /**
   * 这本书现在是哪一档（三个模式，作者 10-26，`api/aiMode.ts`）：只读锁定 / 允许修改·复核 / 允许修改·连贯，存在书里（`GET` / `PUT /ai-mode`），
   * 整本书、所有对话一个档。全自动模式不在这里（它是「跑一次」，协作栏那一格自己拿着）。
   */
  aiMode: AiModeState;
  /** 换档：乐观先改，`PUT /ai-mode` 没写成就放回去（写入失败那一套照常报）。同一档再点一次什么都不发。 */
  setAiMode: (mode: AiMode) => void;
  /**
   * 本次会话里换过的档（`PUT /ai-mode` 写成了才记，`at` 是后端回的那一刻）。对话里「从 A 换到 B」那一行：库里读回来的对话自己带 `modeChanges`，
   * 本次会话里刚换的还不在那一份里（后端只带这条对话第一轮到最后一轮之间的），协作栏把两份并起来按时间插。
   */
  modeChanges: readonly ModeChange[];
  /**
   * 只读锁定此刻管不管用：书里存的是只读锁定、而且全自动模式没在跑（全自动跑的那几轮后端照「连贯修改」放行，替身照样能按「应用」）。开着时待处理
   * 提议的「应用」都灰（`workTextOf` 带给判定层，`lockOfItem`），交接单的「批准」也灰。各条锁照旧。~~全局锁定（只读模式）开关~~（作者 10-21）
   * 10-26 起是三个模式里的那一档；判定层那几处叫法没改（意思没变：AI 只读）。
   */
  globalLock: boolean;
  createStoryLine: (title: string) => string;
  /**
   * 删一条故事线，连它底下的计划节点与这些节点身上的对应正文一起。四步照
   * `deleteChapter`：先 flush、再 `await` 预检、拿到数才问作者、点头才发 `DELETE`。
   *
   * `impact` 只带真实级联的两级（`planNodes` / `textRefs`）；节拍与协作脉络没有
   * 通到故事线的级联路径，所以删线模型里根本没有这两项。`ask` 照旧由界面给。
   */
  deleteStoryLine: (
    lineId: string,
    ask: (impact: StoryLineDeleteImpact | null) => boolean,
    option?: TombstoneWrite,
  ) => Promise<boolean | WriteRefusal>;
  /**
   * 建一章，落在**调用方指定的那一卷**的末尾；`volumeId: null` 是「未分卷」那一组。落点的
   * 来由和它的代价写在实现头上。
   */
  createChapter: (title: string, volumeId: string | null) => string;
  /**
   * 采纳「新添一章」建的那一章。**和 `createChapter` 是两条路**，四处不同（id 由外面给、
   * 落点是确切的槽、正文与章纲跟着发、建完不切过去）——理由写在实现头上。
   *
   * 不回 id：那一个本来就是调用方给的。
   */
  addChapter: (spec: ChapterSeed) => void;
  /**
   * 建一卷，排在所有卷的最后（作者 2026-09-12：「点击后弹出窗口新建卷名」）。卷名去掉首尾
   * 空白后为空就**什么都不做**、回 `null`——弹窗那一头已经挡了，这一道是底线。
   */
  createVolume: (title: string) => string | null;
  /**
   * 提议卡 fe-newkinds 那七个写入口：采纳 / 撤回「故事线新增 / 修改 / 移动」「卷新增 / 修改 / 移动 / 删除」（「故事线删除」
   * 走现成的 `deleteStoryLine`）。id 与槽号由调用方给，建完不切过去；理由写在各自的实现头上。
   */
  /** `description` / `fields`（C2 B 步）：采纳「新建故事线」时提议里写好的作用描述、套好的节点模板（字段连 id 原样）；不给是空的。 */
  addStoryLine: (spec: {
    id: string;
    position: number;
    title: string;
    color: string;
    description?: string;
    fields?: FieldDef[];
  }) => void;
  renameStoryLine: (lineId: string, title: string) => WriteRefusal | undefined;
  /**
   * 故事线的作用描述（C2 B 步）：这条线管什么。作者在线的设置里打字走合并器（同分类描述）；采纳「改作用描述」也走这一条。线不在了交回
   * 为什么、不发。
   */
  /** `failure`：不传 = 作者打字（存不上留在屏幕上、等重试，D-3）；采纳 / 撤回那一路传 `"rollback"`（同从前）。 */
  setStoryLineDescription: (lineId: string, description: string, failure?: FailureMode) => WriteRefusal | undefined;
  /**
   * 故事线的节点模板（C2 B 步）：整份换（共用编辑组件存的就是整份），同分类的字段表那一套（`setCardCategoryFields`）。同一个字段改名、
   * 改选项文字，节点上的值不动（按 id 存）。
   *
   * **删掉有值的字段 / 选项要先问作者**：先 `checkStoryLineFields` 问后端会清掉几个节点上的值（这个数不在前端算），有就弹确认框，作者点了
   * 「一起清掉」才带 `dropValues: true` 发；不带又有值要清，后端回 409，这一笔不落。确认了：本地节点上的值照同一条规矩跟着清
   * （`droppedNodeValues`，全书的节点都算——字段 id 全书唯一）。字段表不合规矩（`templateProblem`）、改了类型，在这一侧就挡下。
   */
  /*
   * `askDrop`（EXP-BATCH4 P2，采纳 AI「改故事线的设置」、作者在按的那一路）：不带 `dropValues` 发，后端 409 会清掉节点上的值就拿回包的数问它，确认了再带上
   * 重发、取消就回滚不挂横条。~~采纳那一路照提议卡上那一句自己带 `dropValues`~~：那一句是提议那一刻的数，作者之后填的值谁都没问就清掉了。
   */
  setStoryLineFields: (
    lineId: string,
    fields: FieldDef[],
    options?: { dropValues?: boolean; askDrop?: (impact: StoryLineFieldsImpact) => Promise<boolean> },
  ) => WriteRefusal | undefined;
  checkStoryLineFields: (lineId: string, fields: FieldDef[]) => Promise<Fetched<StoryLineFieldsImpact>>;
  reorderStoryLines: (orderedIds: readonly string[]) => void;
  addVolume: (spec: { id: string; position: number; title: string; outline: string }) => void;
  renameVolume: (volumeId: string, title: string) => WriteRefusal | undefined;
  reorderVolumes: (orderedIds: readonly string[]) => void;
  deleteVolume: (volumeId: string) => WriteRefusal | undefined;
  /**
   * 删一卷，卷里的章交给相邻那一卷、全书章序不变（创作页侧栏卷那一行的 ×，作者 2026-09-30）。和上面 `deleteVolume` 是两条路：
   * 那一条只删空卷（采纳 / 撤回提议），这一条带章一起。`ask` 回 `false` 是取消，一个请求都不发；回的布尔是这一笔排进写入链了没有。
   */
  dissolveVolume: (
    volumeId: string,
    ask: (plan: VolumeDissolvePlan) => boolean,
    option?: TombstoneWrite,
  ) => boolean | WriteRefusal;
  /**
   * 改一章的名字。空标题（`trim` 之后什么都不剩）**在这里就挡掉**：一个请求都不发，
   * 名字也不动。后端 `update_chapter` 里有同一道，两道都要——服务端那道是底线，这
   * 一道是不让作者眼睁睁看着抬头先变成空白、再被一次失败弹回来。
   */
  /** `failure`：不传 = 作者打字（存不上留在屏幕上、等重试，D-3）；采纳 / 撤回那一路传 `"rollback"`（同从前）。 */
  renameChapter: (chapterId: string, title: string, failure?: FailureMode) => WriteRefusal | undefined;
  /**
   * 改几章的状态（CHAPTERSTATE：草稿 / 定稿 / 已发布）：章树右键（多选着几章一起改）、正文抬头那一处。几章一起是一笔（`PUT /chapters/status`），
   * 各给各的一档（撤销时各回各的）。只是一个标记：不碰正文、不推 `version`。有一章不在了就一笔不发、说那一句。
   */
  setChapterStatuses: (statuses: ReadonlyMap<string, ChapterStatus>) => WriteRefusal | undefined;
  /** 这一页从磁盘整本读回来过几次（`reloadWork` 成功一次加一）：今天写了多少字那一格（`todayWords.ts`）照它重新问后端的起点。 */
  bookEpoch: number;
  /**
   * 挪一章（采纳 / 撤回「挪章」提议）：落进 `volumeId` 那一组，那一组的完整新顺序是
   * `orderedSiblingIds`（含它自己），原样走 `PUT /chapters/{id}/location`。顺序由调用方从
   * 「排在谁后面」现拼——会话这一层不认识那个词。
   */
  relocateChapter: (
    chapterId: string,
    volumeId: string | null,
    orderedSiblingIds: readonly string[],
  ) => WriteRefusal | undefined;
  /**
   * 删一章。四步，顺序不许换：先把等在防抖里的正文 / 章纲发出去，再 `await` 一次
   * 预检拿那四个数，拿到才问作者，作者点头才发 `DELETE`。
   *
   * `ask` 由界面给——**确认框上那几句话是给作者读的，不该由 session 拟**。收到的
   * 是预检那四个数，`null` 表示这一次没能算出来（读失败）：**不许当成 0**，照样
   * 摆确认，在框里明说算不出来，让作者自己决定（同 `ExistenceHost` 那道门）。
   * 回 `false` 就是取消——取消之后**一个 `DELETE` 都不许发**。
   *
   * 回的布尔是**这一笔排进写入链了没有**：作者按取消、或者这一章本地已经不在，是 `false`。
   * 采纳一条「删章」提议要它——`applyToWork` 回 `false` 那一条路（条目留待处理、不记采纳），
   * 同登场区间那道门（提议卡 S6）。
   *
   * `option` 的墓碑同 `deleteTimeNode`：只有采纳那条路要。
   */
  deleteChapter: (
    chapterId: string,
    ask: (impact: ChapterDeleteImpact | null) => boolean,
    option?: TombstoneWrite,
  ) => Promise<boolean | WriteRefusal>;
  /**
   * 作者自己多选删一批（BATCHDELETE 第 4 步，PLAN 4.2；章树、设定卡、资料、大纲节点、时间轴几页共用）。顺序同 `deleteChapter`、不许换：
   * 1. 先冲写入链（调用方先 `settleBeforeLeaving` 等落定，冲不掉就别调；这里再冲一下）；
   * 2. `await` 一次 `POST /deletions/impact`（后端去重，一处对应正文钉在两章上只数一次）；读不回来交 `null`，框里明说没能算出来、**不当成 0**；
   * 3. 拿到数才问作者（`ask`，一个框）；取消回 `false`，一个请求都不再发；
   * 4. 点头才发 `POST /deletions`（一个事务）。批里已经不在的（影响面的 `missing`）不再交——框里说过了。
   *
   * 成了：整份重读（同撤回删除；后端回包说「删完照旧整本重读一次」），正打开的那一章被删就落到它后面第一章还在的、没有落到前面（`chapterAfterDelete`，同单删一章），
   * 这一拍的节拍在删掉的章里就清掉。回包里有批号，底下那一行记一笔整批撤回（`deleteBatchWithUndo`）。没成回那一次的失败，书一个字没动；409 `changed`
   * （有一样别处刚删了）顺手重读一次，屏幕跟上。
   */
  deleteMany: (
    items: readonly DeletionItem[],
    ask: (impact: BatchDeletionImpact | null) => Promise<boolean>,
  ) => Promise<Fetched<BatchDeletion> | false>;
  /**
   * 末位那个 `id` 是给**采纳 agent 提议**这一条路用的：提议在后端生成的那一刻就把
   * 新节点的 ULID 铸好了，同一轮里后面几条提议（「把刚才那个节点的正文改成…」）
   * 指名道姓就是它。这一侧另铸一个，第二条提议会落到一个不存在的节点上——而且是安静
   * 地落空，没有任何一处会报错。不给就照旧自己铸一个，作者手点新建走的是这一支。
   */
  insertPlanNode: (
    lineId: string,
    parentId: string | null,
    position: number,
    id?: string,
    /** 新节点的标题。不给是「新节点」（旧的横向卡片那一套）；大纲新建的是空标题，光标进去直接打字（`OutlineWorkbench`）。 */
    title?: string,
    /** 新节点的字段值（C2 B 步）：采纳「新增计划节点」时提议里的值，随建节点那一笔一起发；空的格子不存。不给是一格都没填。 */
    fieldValues?: Record<string, FieldValue>,
  ) => string;
  // ~~`ensureChildAndDrill`~~：横向卡片底下「建子节点并下钻」那颗钮用的，卡片 2026-10-06 换成大纲取消了（大纲里建子节点是 Tab）。
  reorderPlanNode: (nodeId: string, targetSlot: number) => WriteRefusal | undefined;
  /**
   * 挪一个节点连同整棵子树：换上级、换线、换位置一次做完（`POST /plan-nodes/{id}/move`）。大纲的缩进、提级、拖动走它；同一组兄弟里
   * 换先后走 `reorderPlanNode`。挪不了（目标不成立）一笔不写，交回为什么。
   */
  movePlanNode: (
    nodeId: string,
    target: { lineId: string; parentId: string | null; afterId: string | null },
  ) => WriteRefusal | undefined;
  /**
   * 撤回一次删节点（大纲上 ⌘Z）：照墓碑原样复原（`POST /tombstones/{id}/restore`），`removed` 是删的那一刻手上那几行（整棵子树连
   * 对应正文），复原成功后原样放回。复原不了原样（409 `already_modified`：删掉之后那一块又被动过；`already_restored`：这一份已经复原
   * 过了）不算写失败、一行不写，`onOutcome("modified", 后端那句人话)`；别的失败照写入链的规矩出横幅。
   */
  restorePlanNode: (
    /** 墓碑 id，或者在请求真发出去那一刻才取它的函数（删除那一笔排在前面、还没落定时，墓碑 id 要等它落定才有；取到 `null` 就是没拿到墓碑）。 */
    tombstone: string | (() => string | null),
    removed: readonly PlanNode[],
    onOutcome?: (outcome: "restored" | "modified", detail?: string) => void,
  ) => void;
  deletePlanNode: (nodeId: string, option?: TombstoneWrite) => WriteRefusal | undefined;
  /** `failure`：不传 = 标题 / 摘要当打字（D-3），换时间点回滚；采纳那一路传 `"rollback"`。 */
  updateNode: (nodeId: string, patch: Partial<Pick<PlanNode, "title" | "body" | "timePointId">>, failure?: FailureMode) => void;
  /**
   * 改一个节点的几格字段值（C2 B 步，不随时间）：只改给了的那几格，空值 = 清掉那一格，别的格子原样（`mergeNodeValues`，同后端）。按节点
   * 所在那条线的节点模板校验：字段不在模板里、选项外的值，在这一侧就挡下、交回为什么，不发。多选按选项表次序排好再发。作者在节点详情里
   * 改、采纳 / 撤回「改字段值」都走这一条；连着改几格走合并器（同标题、摘要）。
   */
  setNodeFieldValues: (nodeId: string, changes: Record<string, FieldValue>) => WriteRefusal | undefined;
  /**
   * 给一个节点加一段对应正文，排在最后。`option`：采纳「加对应正文」那一笔递提议里铸好的 id 和对应时间（同 `insertPlanNode`
   * 收 `id` 的理由：同一轮里后一条提议指名道姓改的就是这个 id），作者自己加不递，照旧现铸、不挂对应时间。
   */
  addTextRef: (nodeId: string, span: NarrativeSpan, option?: { id?: string; timePointId?: string | null }) => string;
  updateTextRef: (nodeId: string, refId: string, patch: Partial<Pick<TextRef, "from" | "to" | "timePointId">>) => void;
  /** 删一段对应正文。节点或那一段已经不在、一笔没写时交回为什么（fe-frozen，同 `deletePlanNode`）；`option` 采纳时要墓碑。 */
  removeTextRef: (nodeId: string, refId: string, option?: TombstoneWrite) => WriteRefusal | undefined;
  /**
   * 作者敲进去的那一章正文。
   *
   * `edits` 是**可选的第三样**：知道这次改动落在哪几处时就把它交上来（今天只有章内
   * 查找的替换会），节拍范围按累计位移精确挪；不交就退回求公共前后缀那条路，也就是
   * 「一次连续改动」——敲字确实是那样，散点替换不是。两条路的分工写在
   * `manuscript.ts` 的 `shiftBeatRangesAcrossEdits` 抬头上。
   *
   * `located`（EXP-BATCH16 单 36 · R14）：这几处是**确知的改动位置**——作者在编辑器里打字、回车、粘贴（编辑器按光标交出来）、工具条「粘贴」、采纳 /
   * 撤回 AI 的正文提议。走 `manuscript.ts` 的 `shiftBeatRangesAtEdits`：节拍交界上的插入照「末尾接着写归前一个、段首回车归后一个」归，回车出来的
   * 空行也记得是从哪个节拍里出来的（`heldClaimsRef`）。不给就是查找替换那一路（`shiftBeatRangesAcrossEdits`，一个字没动）。
   */
  setDraftText: (
    chapterId: string,
    text: string,
    edits?: readonly TextEdit[],
    located?: "located",
  ) => WriteRefusal | undefined;
  setBeatRanges: (updates: readonly BeatRangeUpdate[]) => void;
  addBeat: (chapterId: string, title: string) => string | null;
  /** `failure`：不传 = 作者打字（存不上留在屏幕上、等重试，D-3）；采纳 / 撤回那一路传 `"rollback"`（同从前）。 */
  renameBeat: (chapterId: string, beatId: string, title: string, failure?: FailureMode) => void;
  setBeatColor: (beatId: string, color: string) => void;
  setBeatTailFollowing: (beatId: string, following: boolean) => void;
  /**
   * 采纳「新添节拍」建的那个节拍。**和 `addBeat` 是两条路**，理由写在实现头上。
   *
   * 不回 id：那一个本来就是调用方给的（同 `addChapter`）。
   */
  insertBeat: (spec: BeatSeed) => WriteRefusal | undefined;
  /**
   * **单个节拍**的范围，走 `PATCH /beats/{id}`（采纳「改节拍范围」与撤回它）。和
   * `setBeatRanges` 不是同一件事，理由写在实现头上。
   */
  setBeatRange: (beatId: string, range: BeatTextRange | null) => WriteRefusal | undefined;
  /**
   * 删一个节拍。撤回「新添节拍」不带墓碑；采纳「删节拍」带（`option` 同 `deleteTimeNode`）。
   */
  deleteBeat: (beatId: string, option?: TombstoneWrite) => WriteRefusal | undefined;
  /**
   * 一章里节拍的完整新顺序（采纳 / 撤回「挪节拍」提议），原样走
   * `PUT /chapters/{id}/beats/order`。`beatIds` 必须恰好是本章全部节拍——由调用方从当前作品现拼。
   */
  reorderBeats: (chapterId: string, beatIds: readonly string[]) => WriteRefusal | undefined;
  /**
   * 包被整个换掉之后（全局历史版本的「还原」），把新包读回来接上。
   *
   * `true` 表示新包已经在屏幕上、写入链手里的已确认状态也已经换成它的了；`false`
   * 表示没读回来，**这个会话一个字都没动**。措辞由调用方给：链上那句失败横条讲的
   * 是写入，这一次失败的是读。
   */
  reloadWork: () => Promise<boolean>;
  /**
   * 这本书在另一个页面里开着，这一页只能看（EXP-BATCH2 单 4 · H5，`bookLease.ts`）：写入链一笔不发、正文只读、顶上说为什么。另一页关了、重读一遍书
   * 回来以后才变回 `false`（~~另一页关了就变回、重读在后面跟着~~：重读回来会把那期间打的字整份换掉）。
   */
  bookElsewhere: boolean;
  /**
   * 再打开这本书时，上次没存上、在浏览器里留了底的那几章（EXP-BATCH2 单 4 · M1，`draftBackup.ts`）。`recover` 把能贴的那几章贴回去（照打字那条路存）、
   * `dismiss` 不要了；两样都清掉留底。没有就是空的。
   */
  draftRecovery: { offers: readonly BackupOffer[]; recover: () => void; dismiss: () => void };
  /**
   * 末位那个 `id` 的理由与 `insertPlanNode` 一字不差。这一个多收一个 `null`：时刻
   * 那条提议的 id 是可空的（`ChangeApply.timePointAdd`），`null` 就是「没铸，你自己
   * 铸」——让接线层直接写 `apply.id`，不必在半路拐一个 `?? undefined`。
   */
  insertTimeNode: (
    kind: TimeNode["kind"],
    parentId: string | null,
    position: number,
    id?: string | null,
  ) => string;
  /** `failure`：不传 = 作者打字（存不上留在屏幕上、等重试，D-3）；采纳 / 撤回那一路传 `"rollback"`（同从前）。 */
  updateTimeNode: (id: string, patch: Partial<Pick<TimeNode, "title" | "description">>, failure?: FailureMode) => void;
  /**
   * 挪一个时间点 / 分组。`how`（EXP-BATCH3 单 10 · T6）：
   * - `confirmInverted`：作者在确认框上确认过的那几张卡（`GET …/location-impact` 问出来会颠倒的那几张），带进 `PUT` 的 `confirmInverted`；
   *   本地照后端的做法把它们的起止对调（合同 `timeMove.afterConfirm`，作者 11-05 定 ③），和挪的那一笔同进同退。不给 = 一张都没确认。
   * - `askAgain`：`PUT` 回 409 `card_existence_inverts`（问完到挪之间别处改了）时再问作者一次，点名的是回包里那几张；确认了就带上它们再发一次，
   *   取消就不挪。不给（替 AI 按的那只手）= 不再问：照样回滚、不挂横条，`settleWrites` 交回 `false`。
   * 要不要先问、问完怎么摆框不在这里（`TimeMoveHost`）。
   */
  relocateTimeNode: (
    id: string,
    targetParentId: string | null,
    targetPosition: number,
    how?: TimeMoveHow,
  ) => WriteRefusal | undefined;
  /**
   * 挪到这里时 `PUT …/location` 要发的那一份（目标那一层 + 那一层挪完以后的完整先后），**和 `relocateTimeNode` 是同一段算的**：确认框之前问
   * `location-impact` 用它，问的和挪的就是同一份先后。挪不过去回为什么（同 `relocateTimeNode` 那几句）。
   */
  timeMovePlace: (
    id: string,
    targetParentId: string | null,
    targetPosition: number,
  ) => { parentId: string | null; orderedSiblingIds: readonly string[] } | WriteRefusal;
  dissolveFolder: (id: string, option?: TombstoneWrite) => void;
  /**
   * 解散的反操作（H 单：撤回「时间分组解散」）：在原处把分组建回来、里面那几个按原先后放回去（`regroupTimeFolder`，后端 regroup 一个事务）。
   * 前提不满足（id 已经有了、那几个挪过了）回为什么，一个请求都不发——判定那一层已经先拦过，这是底线。
   */
  regroupTimeFolder: (spec: {
    folderId: string;
    parentId: string | null;
    position: number;
    title: string;
    description: string;
    childIds: string[];
  }) => WriteRefusal | undefined;
  deleteTimeNode: (id: string, option?: TombstoneWrite) => WriteRefusal | undefined;

  /**
   * Concepts and relations share one set of writes. `project()` exists once in
   * the model for the same reason: two copies of a mechanism become two
   * mechanisms.
   */
  /**
   * `seed` 给了的几格照用（采纳一条「新建设定卡」那条路带 `id`，作者「用这个分类新建」带 `type`），没给的用缺省：「新设定」、
   * **未分类**（空串，作者 10-06：分类可以空着；~~「概念」~~那个缺省会被后端当成一个分类自动加进清单）。正文空、分类有模板时正文
   * = 模板（spec「模板怎么套」：新建卡）。
   *
   * `template: false`：采纳 AI 提议的那条路不套——后端记提议那一刻已经按这条规矩套好了，提议里的正文就是要写进去的那一份（live 预览里
   * 作者看到的也是它）；这里再套一次，作者在提议之后才写的模板会悄悄改掉提议的正文、采纳记录也对不上。
   */
  insertConcept: (
    seed?: Partial<Pick<Concept, "id" | "title" | "type" | "description">> & { fieldValues?: Record<string, FieldValue> },
    options?: { template?: boolean },
  ) => string;
  updateConcept: (id: string, patch: Partial<Pick<Concept, "title" | "type">>) => void;
  /**
   * `option`（E 单）：要墓碑就带墓碑删（`?tombstone=1`），对账过了交回墓碑 id（同 `deleteRelation`）。~~采纳一条「概念删除」给它~~——那一类搬到了
   * 后端（采纳搬到后端第 1 批），后端删的时候自己要墓碑。作者自己在卡片那一列点 × **要**（EXP-BATCH4 单 20 · B7：⌘Z 照这一笔墓碑复原，
   * `restoreConcept`；~~照旧不要墓碑~~）；撤回「概念新增」不给。
   */
  deleteConcept: (id: string, option?: TombstoneWrite) => void;
  /**
   * 撤回作者自己在设定页删的那一张概念卡（⌘Z / 「撤回」，EXP-BATCH4 单 20 · B7）：照墓碑原样复原（`POST /tombstones/{id}/restore`，连带删掉的关系卡
   * 一起回来），`removed` 是删的那一刻手上那张卡和连带的那几张关系卡（各在清单里第几张），复原成功后原样放回。复原不了原样（409 `already_modified`：
   * 删掉之后 id 被别的卡占了、另一头的卡没了……；`already_restored`）不算写失败、一张不放，`onOutcome("modified", 后端那句人话)`；别的失败照写入链
   * 的规矩出横幅。同 `restorePlanNode`。
   */
  restoreConcept: (
    /** 墓碑 id，或者在请求真发出去那一刻才取它的函数（删除那一笔排在前面、还没落定时，墓碑 id 要等它落定才有；取到 `null` 就是没拿到墓碑）。 */
    tombstone: string | (() => string | null),
    removed: RemovedConcept,
    onOutcome?: (outcome: "restored" | "modified", detail?: string) => void,
  ) => void;
  /**
   * 末位那个 `id` 的理由与 `insertPlanNode` 一字不差。新建的关系未分类、线上没有字（作者 10-06 起 `type` 是分类、`value` 是线上的字）。
   *
   * `seed`（C2 B 步）：采纳一条带字段值的「新增关系」时，分类、线上的字、方向和最初那一份字段值随建关系那一笔一起发——后端按**这一笔里的
   * 分类**校验字段值，先建一条未分类的再改分类就收不下那几格。作者在关系那一段点「新建关系」那条路不给，照旧建一条空的。空值不存（同后端）。
   */
  insertRelation: (
    aId: string,
    bId: string,
    id?: string,
    seed?: Partial<Pick<Relation, "type" | "value" | "directed">> & { fieldValues?: Record<string, FieldValue> },
  ) => string;
  /**
   * `aId` / `bId`（E 单）：采纳一条「关系两端修改」、或方向那一条起点换到另一端时两端对调——后端 `PATCH /relations` 早就收这两格（核两端在且不同）。
   * 作者界面今天没有改两端的入口，只有这条路发。
   */
  updateRelation: (id: string, patch: Partial<Pick<Relation, "type" | "value" | "directed" | "aId" | "bId">>) => void;
  deleteRelation: (id: string, option?: TombstoneWrite) => void;
  /**
   * 换一张卡的分类（作者 10-06：分类清单与正文模板，`spec-card-categories.md`「模板怎么套」）：写进新分类名；卡当前「最初那一份」正文
   * 为空、或逐字等于**旧分类的模板**，正文换成**新分类的模板**（新分类没有模板时正文不动）。别的情况正文不动——作者写过的字不吞。
   * 交回这一下动了什么（`before` 是换之前的分类和正文，界面拿它撤回），没动（名字一样）交 `null`。
   */
  changeCardCategory: (kind: CardKind, id: string, name: string) => CardCategoryChange | null;
  /**
   * 撤回上面那一下（「正文换成了『xx』的模板」那句提示上的「撤回」、⌘Z）：分类回到换之前那个；正文还是换上的模板原样才换回原来那一份
   * （作者接着在模板上改过字，正文就不动——那是作者自己的字）。卡已经不在、分类已经又换过了，什么都不做、交 `false`。
   */
  revertCardCategoryChange: (change: CardCategoryChange) => boolean;
  /**
   * 卡上分类那一格底下挂着的那一句记着的那一下（`HeldCategoryChange`）。**记在会话上，不记在那颗控件里**：live 画着改这张卡分类的提议时，那颗控件
   * 不挂（`VariantA.tsx` 的 `CardCategorySlot`，作者 10-15「对应原始控件在diff界面中直接不显示」），记在控件里那一句跟着没了、退出 live 也不回来
   * （fe 留下的尾巴，D 一起收）。挂不挂照旧由控件判（这张卡还是换完那一刻的样子才挂）。
   */
  heldCategoryChange: HeldCategoryChange | null;
  holdCategoryChange: (change: HeldCategoryChange | null) => void;
  /**
   * 分类清单的四样写入（spec「接口」）。清单本身不在前端维护：每一下落定之后整份从后端读回来（`GET /work` 的 `cardCategories`）。
   * 名字空、同一类里已经有同名的，在这一侧就挡下（交回为什么），不发。
   * - 改名：用这个分类的卡一起改名（同一类，后端一个事务；这一侧乐观地先改）；
   * - 删除：用它的卡变成未分类；
   * - 模板：打字走合并器（同卡片正文）；
   * - 挪：同一类里上下挪一格（`moveCardCategory`，分类那一栏手柄上的 ↑ / ↓），或者整份换一个先后（`orderCardCategories`，拖手柄松手）——
   *   都是 `PUT /card-categories/order` 发这一类整份次序，一下一条。
   */
  /**
   * `seed`（D，作者 10-14 分类工具）：照提议建——采纳「分类新增」、撤回「分类删除」。给了 `id` 就照它建（后端 `POST` 收 `id`），并且先乐观地放进
   * 清单（同一笔采纳接着要按它排先后，记采纳记录也要读到它）；描述、字段表随建分类那一笔一起发；`order` 见 `CardCategorySeed`。
   */
  createCardCategory: (kind: CardKind, name: string, template?: string, seed?: CardCategorySeed) => WriteRefusal | undefined;
  renameCardCategory: (id: string, name: string) => WriteRefusal | undefined;
  /** 交回 `WriteRefusal`（D）：那个分类已经不在了，一笔不写——采纳「改正文模板」要知道这一条没写（~~回 `void`~~，同 `setStoryLineDescription`）。 */
  /** `failure`：不传 = 作者打字（存不上留在屏幕上、等重试，D-3）；采纳 / 撤回那一路传 `"rollback"`（同从前）。 */
  setCardCategoryTemplate: (id: string, template: string, failure?: FailureMode) => WriteRefusal | undefined;
  /** 分类描述（C2）：这一类卡记什么、怎么写。打字走合并器（同模板）。交回 `WriteRefusal` 的理由同上。 */
  /** `failure`：不传 = 作者打字（存不上留在屏幕上、等重试，D-3）；采纳 / 撤回那一路传 `"rollback"`（同从前）。 */
  setCardCategoryDescription: (id: string, description: string, failure?: FailureMode) => WriteRefusal | undefined;
  /**
   * 分类的字段表（C2）：整份换（共用编辑组件存的就是整份）。同一个字段改名、改选项文字，卡上的值不动（按 id 存）。
   *
   * **删掉有值的字段 / 选项要先问作者**：先 `checkCardCategoryFields` 问后端会清掉几张卡上的值（这个数不在前端算），有就弹确认框，
   * 作者点了「一起清掉」才带 `dropValues: true` 发；不带又有值要清，后端回 409，这一笔不落。确认了：本地卡上的值照同一条规矩跟着清
   * （`droppedFieldValues`）。字段表不合规矩（`templateProblem`）在这一侧就挡下，交回为什么、不发。
   */
  /*
   * `askDrop`（EXP-BATCH4 P2，采纳 AI「改分类的设置」、作者在按的那一路）：不带 `dropValues` 发，后端 409 会清掉卡上的值就拿回包的数问它，确认了再带上
   * 重发、取消就回滚不挂横条（同 `setStoryLineFields`）。
   */
  setCardCategoryFields: (
    id: string,
    fields: FieldDef[],
    options?: { dropValues?: boolean; askDrop?: (impact: CardCategoryFieldsImpact) => Promise<boolean> },
  ) => WriteRefusal | undefined;
  checkCardCategoryFields: (id: string, fields: FieldDef[]) => Promise<Fetched<CardCategoryFieldsImpact>>;
  /** 交回 `WriteRefusal`（D）：那个分类已经不在了，一笔不写（采纳「分类删除」要知道）。 */
  deleteCardCategory: (id: string, option?: TombstoneWrite) => WriteRefusal | undefined;
  moveCardCategory: (id: string, direction: -1 | 1) => void;
  /**
   * 这一类分类换成 `ids` 这个先后（必须恰好是这一类的全部分类）。给的不是这一类的全部，什么都不发；和现在一样也不发——除非 `always`（D：采纳一条
   * 「分类移动」照发，提议说的就是「排到那儿」，一笔不发这一条就记不成已采纳）。
   */
  orderCardCategories: (kind: CardKind, ids: readonly string[], options?: { always?: boolean }) => void;
  /**
   * 别名（~~/ 称谓~~，10-06 删了）这一格 —— **走合并器**，和卡片正文（`writeCardText`）同一条路，不走
   * `updateConcept`。
   *
   * ~~设计稿 §4.3 说「两者本来就走 `cards.patch`（合并器）」~~ —— 那句当时是错的：那时全仓一处
   * `cards.patch` 调用都没有，`updateConcept` / `updateRelation` 走的是 `cards.write`（立即
   * 发，~~卡名是一个字一次 PATCH~~——NOWRITE 返工 3 起卡名那一半也走合并器了，见 `updateConcept`；换分类、关系卡那几格照旧立即发）。所以这里没有按设计稿把那两个方法放宽，而是照真正的先例
   * （`writeCardText`）另开两个。
   *
   * **一个字段只许有一条写路。** 两条路并存时：作者打了一半别名（那一笔压在合并器里），
   * 再点一下「删除」这一行（立即发），后到的那笔拿的是**删之前**那份数组，会把刚删掉的
   * 一行又写回去。增行、删行、挑人、打字因此全部从这里走。
   *
   * 两个方法都**本地照收、上线前再挡**（§4.3「前端先挡两样」）：
   * - 别名：整份数组本地原样留着（空行还在屏幕上，作者正清空它重打），发出去的那一份把
   *   去空白后为空的滤掉——后端收到空别名是 `CardConstraintError`（`cards.py` 实测）。
   * - ~~称谓：任何一行 `form` 为空就**整笔不发**（后端同样拒），那一行由界面标红说明。~~（10-06 删了）
   */
  /** `failure`：不传 = 作者打字（存不上留在屏幕上、等重试，D-3）；采纳 / 撤回那一路传 `"rollback"`（同从前）。 */
  writeCardAliases: (kind: CardKind, id: string, aliases: string[], failure?: FailureMode) => void;
  // ~~`writeCardAddressForms`（称谓）~~：作者 10-06「彻底删除称谓字段」。
  /**
   * 删除三类的撤回：经写入链发复原接口（D55），落定后把复原回来的东西放回作品。`onOutcome("restored")` 在放回之后说；
   * 判定之后作品又被动过（后端 409 `already_modified`）是 `onOutcome("modified")`，不算保存失败。其余失败照写入链
   * 的规矩挂横条，调用方看 `saveStatus`。
   */
  restoreRemoved: (itemId: string, onOutcome: (outcome: "restored" | "modified") => void) => void;
  // ~~splitChapter / splitBeat / mergeChapters / mergeBeats / restoreStructure~~：第 6 批收官（order-adopt-b6）后提议拆/合与撤回一律走后端 adoptRemote/undoRemote；作者手工拆合仍走下方 splitChapterHere / mergeChapterWith / moveTailToNextChapter / undoAuthorStructure。
  /**
   * 作者自己拆 / 合的最后那一下（EXP-BATCH10 单 29），撤回一步就撤它；没有是 `null`。撤成了、撤不回了（书在那之后被动过）、作者点「知道了」都收掉；
   * 再拆 / 合一次换成那一次。
   */
  authorStructureStep: AuthorStructureStep | null;
  /**
   * 作者把一章拆成两章（拆点是作者点的那条线、两段之间，`chapterSplit.ts` 的 `splitCandidates`）：先等全应用的写入落定（没存上就不拆，交回为什么），核屏幕上的正文还是点线时
   * 那一份（`expectText`），再走 `splitChapter` 那一条（新章 id 这里铸）。拆成了记成 `authorStructureStep`，交回那一下的回包。
   */
  splitChapterHere: (chapterId: string, offset: number, newTitle: string, expectText: string) => Promise<AuthorStructureResult>;
  /**
   * 作者把一章和同一卷里的上一章 / 下一章合并（作者 11-12 重做；~~只和下一章合，`mergeWithNextChapter`~~）：一律留前面那一章，后面那一章的字接在后面
   * （`chapterSplit.ts` 的 `mergeTargets`）。同 `splitChapterHere`：先等写入落定，记成 `authorStructureStep`。
   */
  mergeChapterWith: (chapterId: string, side: MergeSide) => Promise<AuthorStructureResult>;
  /**
   * 作者 11-12「拆分内容并入下一章」：拆点（段落边界）后面那一截挪到下一章（全书顺序）开头。同 `splitChapterHere`：先等写入落定、核屏幕上的正文还是点线时那一份，
   * 记成 `authorStructureStep`（kind `chapterSplitIntoNext`）。
   */
  moveTailToNextChapter: (chapterId: string, offset: number, expectText: string) => Promise<AuthorStructureResult>;
  /** 撤回 `authorStructureStep`（`/chapters/structure-undo`）。`outcome: "modified"` = 书在那之后被动过，后端一笔没写。 */
  undoAuthorStructure: () => Promise<AuthorUndoOutcome>;
  dismissAuthorStructureStep: () => void;

  /**
   * 资料 — the first slice that actually reached disk (parent design 3.4
   * stage 1). Same shape as every mutation above, plus a write: change local
   * state now, send, and put the package's own version back if it did not
   * land. `insertMaterial` still returns its id in the same tick, for the
   * reason `ids.ts` gives.
   */
  /**
   * 不带参数就是资料页那颗「新建」：自己铸 id、写死「新资料」、落在末尾——**行为一个字
   * 没变**。带参数是采纳「新参考资料」那条路（§2 表第 14 行）：id、四格内容、落点全由调用方
   * 给。加参数而不是另写一条，同 `insertWritingRule` 那一条的理由——两条路只差「谁说了算」，
   * 另写一条要把 `queue.flush()`、乐观改、`materialSlot.write`、回滚对账整套照抄一遍。
   */
  insertMaterial: (spec?: MaterialSeed) => string;
  /** `failure`：不传 = 只改标题 / 用途 / 正文时当打字（D-3），别的字段回滚；采纳那一路传 `"rollback"`。 */
  updateMaterial: (id: string, patch: MaterialPatch, failure?: FailureMode) => void;
  deleteMaterial: (id: string, option?: TombstoneWrite) => void;
  /** 全书参考资料排成这个先后（H 单：采纳 / 撤回「参考资料移动」）。同 `reorderVolumes`：乐观改本地、走资料那一槽。 */
  reorderMaterials: (orderedIds: readonly string[]) => void;
  /**
   * Sends the text edits waiting behind their debounce right now. The 资料
   * pane calls it when a field loses focus, so leaving a field is a commit
   * rather than a promise that a timer will get to it.
   *
   * 和 `flushCardWrites` 现在是同一条路径——合并器只有一个，因为链只有一条。
   * 两个名字留着的理由与链上 `flush` / `retry` 分成两个名字是同一条：调用点想说
   * 的是「资料这一栏我写完了」，不是「把全应用等着的都发出去」。
   */
  flushMaterialWrites: () => void;
  /**
   * 笔记（N2，作者 09-29：「再加一个额外的笔记卡，用户可以写任意想写的内容，就是类似草稿本，参考 Apple Notes，目前只显示在浮窗里」
   * 「笔记感觉和现在的其它类型的存储一个设计就行」）。三样都照资料那一片：乐观改本地、走写入队列（按 id 合并、防抖、失败回滚）。
   *
   * - `insertNote`：一张空笔记，前端铸 id、同一拍交回（浮窗要当场在当前标签页打开它），排在最前。
   * - `updateNote`：改正文。这一张挪到最前（`updatedAt` 记成此刻）——**不等回包**，目录里当场就排到最上面（同 Apple Notes）。
   * - `deleteNote`：直接删（同资料，没有墓碑）。
   *
   * `insertNote` 的 `seed`（G 单，采纳 / 撤回 AI 提的笔记）：id 是后端提议那一刻铸的（不另铸，理由同 `insertMaterial`），正文照给的写。
   * 带了两个时间（撤回一条「删笔记」）就照这两个时间建、按最后修改时间落回原来那一格；不带就是此刻、排在最前。
   */
  insertNote: (folderId?: string | null, seed?: NoteSeed) => string;
  /** `updatedAt`（G 单）：只有撤回 AI 提议的「改正文」给——连最后修改时间一起写回去，按它落回列表里原来那一格（不挪到最前）。 */
  /** `failure`：不传 = 作者打字（存不上留在屏幕上、等重试，D-3）；采纳 / 撤回那一路传 `"rollback"`（同从前）。 */
  updateNote: (id: string, body: string, updatedAt?: string, failure?: FailureMode) => void;
  deleteNote: (id: string, option?: TombstoneWrite) => void;
  /**
   * 笔记文件夹（作者 09-29：「笔记支持文件夹……可以多层次嵌套，可以拖动文件进行组织」）。照笔记那一片：乐观改本地、走写入队列、失败回滚；
   * 本地那一串一直是 `GET /work` 的排法（先上层后下层、同一层按名字，`orderNoteFolders`），不等重读。
   *
   * - `insertNote(folderId)`：建在这个文件夹里（不给 / `null` = 最外层，N2 那一颗）。
   * - `moveNote`：挪进一个文件夹（`null` = 最外层）。**挪不算改了它**：`updatedAt` 不动、在清单里的先后不动（同后端）。
   * - `insertNoteFolder`：前端铸 id、同一拍交回（那一行当场进改名），名字默认「新建文件夹」。
   * - `renameNoteFolder`：只改名字；名字没变不发。
   * - `moveNoteFolder`：挪到另一个底下（`null` = 最外层）。挪进它自己或它下面的文件夹：**什么都不做**（`canMoveNoteFolder`，不发请求）。
   * - `deleteNoteFolder`：连里面的一起删（子文件夹、每一层的笔记），本地当场拿掉那一棵子树；回包的两份账拿回来对。
   */
  moveNote: (id: string, folderId: string | null) => void;
  /** `id`（G 单）：采纳 / 撤回 AI 提的新文件夹，用后端提议那一刻铸的那个；不给照旧前端铸。 */
  insertNoteFolder: (parentId: string | null, title?: string, id?: string) => string;
  renameNoteFolder: (id: string, title: string) => void;
  moveNoteFolder: (id: string, parentId: string | null) => void;
  deleteNoteFolder: (id: string, option?: TombstoneWrite) => void;
  /**
   * 写作守则 —— 全书一份的规矩（C1，`design.md §5`）。三样都走写入队列，形状照资料那一片。
   *
   * `insertWritingRule` 收正文而不是先造一个空行：服务端不收空正文（422），所以守则页是
   * 「先打字、再添加」。它同样在同一拍里把 id 交回去。
   *
   * 第二个参数是给**采纳「加进写作守则」那张提议卡**用的（`design-proposal-cards.md §2`）：
   * id 要用后端提议那一刻铸好的那个、来源要指回那条变更条目。两格都不给就是守则页那条路
   * ——自己铸 id、没有来源，**行为一个字没变**。
   *
   * 加参数而不是另写一条会话写法：那一条要把 `queue.flush()`、乐观改、`writingRuleSlot.write`、
   * 回滚对账整套照抄一遍，两份从此各自漂。
   */
  insertWritingRule: (text: string, origin?: WritingRuleOrigin) => string;
  /** `failure`：不传 = 只改正文时当打字（D-3），启用勾、适用范围这些回滚；采纳 / 撤回那一路传 `"rollback"`。 */
  updateWritingRule: (id: string, patch: WritingRulePatch, failure?: FailureMode) => void;
  deleteWritingRule: (id: string, option?: TombstoneWrite) => void;
  /** 守则那一栏失焦即提交，理由同 `flushMaterialWrites`：离开一格是一次提交。 */
  flushWritingRuleWrites: () => void;
  /**
   * What the author needs to be told when a write did not land: the local
   * state has already been put back, so without this the text would simply
   * revert under their hands.
   */
  writeError: string | null;
  dismissWriteError: () => void;
  /**
   * 作者自己在界面上动手、会话当场拒了（`WriteRefusal`：这一章冻着、那一拍已经不在了……，一笔都没往链上放）：把那一句报进同一条横条
   * （`writeError`），同写入失败那一套，没得重试。作者 10-25 章树里删节拍那一颗 × 用它。
   */
  reportRefusal: (message: string) => void;
  /**
   * 横条上那颗「重试保存」按下去调的东西，**没得重试的时候是 `null`**。
   *
   * 交出来的是一颗按钮或者没有，不是一个 `canRetry: boolean`：布尔顺手忽略掉
   * 就画出一颗死按钮了，而 `null` 在类型上就得先绕过去。链那边的判据见
   * `WriteQueueHandlers.onFailure` 的 `retryable`——**不是**「这次失败是哪一
   * 档」，是「合并器里这会儿还有没有东西」。
   *
   * 从前这里什么都没有：失败之后作者唯一能做的事是把那句话关掉，关掉之后顶栏
   * 还挂着「未保存」，却连一条回得去的路都没有。
   */
  retryWrite: (() => void) | null;
  /**
   * 顶栏那颗点读的就是它——写入链自己算出来的那一个状态，不是每一片各报各的。
   *
   * 四个值映射到顶栏三档：`idle` 与 `saved` 都是「已保存」（刚载入、一次都没写
   * 过的包，屏幕上每一个字都是从包里读出来的，说它「未保存」是撒谎），`saving`
   * 是「保存中」，`error` 是「未保存」。**没有「冲突」这一档**——本项目不做保存
   * 冲突保护（父设计 3.2，用户 2026-08-23 已定），造一档没有来源的状态出来，等于
   * 让顶栏说一件应用无从知道的事。
   */
  saveStatus: WriteStatus;
  /** Writes 初始 when `timeId` is null, otherwise that moment's own version. */
  /** `failure`：不传 = 作者打字（存不上留在屏幕上、等重试，D-3）；采纳 / 撤回那一路传 `"rollback"`（同从前）。 */
  writeCardText: (kind: CardKind, id: string, timeId: string | null, text: string, failure?: FailureMode) => void;
  /**
   * 卡上的字段值（C2）：从 `timeId` 那一刻起改这几格（`null` = 最初那一份，同 `writeCardText`）。值按卡**现在的分类**的字段表存 id；
   * 任意值是打字，所以走合并器——同一张卡同一刻反复改，合成一次 `PUT /cards/{kind}/{id}/field-values`。某一刻写空值 = 从这一刻起
   * 清掉（留一行）；最初那一份写空值 = 没填。
   */
  writeCardFieldValues: (kind: CardKind, id: string, timeId: string | null, values: Record<string, FieldValue>) => void;
  /** 撤掉某一刻自己的那几格，回到接着用前面的值（同 `clearCardVersion` 之于描述）。 */
  clearCardFieldValues: (kind: CardKind, id: string, timeId: string, fieldIds: readonly string[]) => void;
  /**
   * Sends the card text waiting behind its debounce right now — the same
   * commit-on-blur `flushMaterialWrites` performs for 资料, and for the same
   * reason: leaving a field should be a commit, not a promise that a timer
   * will get to it.
   */
  flushCardWrites: () => void;
  /**
   * 把**全应用**还等在防抖里的写入现在就发出去。
   *
   * 第四个名字，同一条路径，理由还是 `flushMaterialWrites` 那一条：调用点想说的是
   * 一件不同的事。上面三个说的都是「我这一栏写完了」；这一个说的是**「这条链必须
   * 见底，因为下一步整个世界要换掉」**——切作品包之前那一次排空（`PackagePanel`）。
   *
   * 那一次排空是真有分量的：合并器里压着的那几个字，属于**现在这一部**。等 300 毫
   * 秒的计时器自己想起来，中间世界已经换过一次，那一笔就会照着旧世界的 id 落进新包
   * 里去。所以那条路上「等它真的空了」和「先把它推出去」是两件事，两件都要做。
   */
  flushAllWrites: () => void;
  /**
   * 把全应用等着的写入推出去，**并且等它们落定**（`api/writeQueue.ts` 的 `settle`）。兑现 `true` 就是屏幕
   * 上的东西都进了包；没东西可等时同步交回 `null`。
   *
   * 第五个名字，给「要知道那几笔落没落盘」的地方用：发起协作之前（`VariantAWrite` → `CollabThread` 的
   * `onFlushWrites`，145-FE）——工具读的是作品包，包里还不是屏幕上的样子就不该问；提议卡的采纳、撤回（`VariantAWrite`
   * → `ChangeListPanel` 的 `settleWork`，fe-writeq）——落了盘才记 `adopted` / 记账。上面那几个照旧只发
   * 不等：它们想说的是「我这一栏写完了」。
   */
  settleWrites: () => Promise<boolean> | null;
  /**
   * 卡上「应用」名单里的那几类（采纳搬到后端，`adoptRemote.ts`）：`openRemoteRun` 开一趟，逐条 `adoptRemote`（落定 → 冻住碰到的那几章 →
   * `POST /change-items/adopt`），`closeRemoteRun` 收（后端写成过就接一次书，再放开冻住的章）。见 `RemoteRun`。`batchId`：这一趟是一起采纳的哪一批
   * （BATCHDELETE 第 3 步，「撤回这一批」认它），单点「应用」不带。
   */
  openRemoteRun: (batchId?: string | null) => RemoteRun;
  adoptRemote: (
    run: RemoteRun,
    itemId: string,
    seen: AdoptSeen,
    chapters: readonly string[],
    batch: readonly string[] | null,
  ) => Promise<RemoteAdoptEnd>;
  closeRemoteRun: (run: RemoteRun) => Promise<boolean>;
  /**
   * 撤回名单里的一条（`POST /change-items/{id}/undo`，后端一趟做完），成了就接书；发出去了没回话（`sent: false` 带 `failure`）也接一次（后端可能已经撤回了）。
   * `chapters` 是要冻住的那几章。确认框调用方先问。
   */
  undoRemote: (itemId: string, chapters: readonly string[], confirmInverted?: readonly string[]) => Promise<RemoteUndoEnd>;
  /**
   * 「撤回这一批」（BATCHDELETE 第 3 步，`POST /change-items/batches/{batchId}/undo`，后端倒着逐条撤、整批一个点）：先落定，撤回了至少一条就接书；发出去了没回话也接一次
   * （同 `undoRemote`）。不冻章：前端不知道这一批碰了哪几章（一批可能上百章），往返途中作者打的字照接书那一道（`landRemoteWork` 的 `since`）留着。确认框调用方先问。
   */
  undoRemoteBatch: (batchId: string) => Promise<RemoteBatchUndoEnd>;
  /**
   * AI 那一路（`decide_proposals` 的结果里有 `outcome: "adopted"`，全自动替身的回包里有后端已经做了的那几条）：后端已经把书写了，把新的那一份接进来
   * （`landRemoteWork`，4.2 第 3 步）。往返途中作者又打过字的那几格按上一次「全落定」那一刻算（发这一句话之前那一道 `settleWrites`）。
   */
  landAiAdoptions: (itemIds: readonly string[]) => void;
  /**
   * **停下以后接一次书**（EXP-BATCH5 单 23 · R3，单子 order-fe-auto-stop）：作者点了停止，后端那一步 / 那一轮可能已经写了书、回包却没到这一头
   * （全自动替身那一次被掐断、聊天停在 `decide_proposals` 写书那一下、重新挂上的对话里停下的那一轮）。`adopted` 是后端说已经写进书的那几条。
   * 见 `StoppedLanding`。交回书接上了没有（没接是没读回来，或者 `always` 是假、这几条用不着接）。
   */
  landAfterStop: (adopted: readonly string[], how: StoppedLanding) => Promise<boolean>;
  /**
   * 后端已经说了「采纳成了」、清单还没读到的那几条（AI 的 `decide_proposals` 结果、全自动替身回包里的 `result`）：接书**之前**先记进来，提议卡和 live 那一格
   * 当场照已采纳画（面板的 `adoptedAhead`）。~~接完书等清单重读~~：接书和重读之间那张卡还读成待处理、对着新书找不到它删掉的东西，闪一下「失败」（11-02 量过：
   * AI 20–135 ms、替身 31–169 ms；main 上没有——那时这两路是替它按卡上「应用」，有 `busyItem` 挡着）。只叠在还读成待处理的那几条上，读回来是别的就照读回来的；
   * 撤回（`undoRemote`）时拿掉。
   */
  adoptedAhead: ReadonlySet<string>;
  /**
   * 「退出作品」：合上这一部，回到作品选择主页（作者 2026-09-12：「可以选择退出回到主页的作品
   * 选择界面。若未保存完成的作品退出时会loading等待保存完成后退出到主界面」）。
   *
   * **只是前端换一屏**：不调后端、不清 `lastPackage`（133-BE 在 `POST /packages/select` 成功时
   * 记下的那个）——所以退出之后刷新页面，打开的还是这一部，这正是「启动时默认加载上次选择」。
   *
   * 调它之前写入链必须已经见底；**等**这件事由调用方做（`VariantA` 的 `TopBar`，判断在
   * `packages/library.ts` 的 `exitGate`）。测试里直接把 `work` 交进来的会话没有主页可回，这一格
   * 是 `null`，菜单里那一项也就不画。
   *
   * `migrationOutcome`：数据迁移导入之后回来的（作者 10-11）。后端已经关掉了这一部、data 整个换过；选书页把「数据迁移」框
   * 接着开着、说这一句结果（导入了几本、备份在哪）。
   */
  exitWork: ((migrationOutcome?: string) => void) | null;
  /** Drops one moment's version so the card inherits the earlier one again. */
  clearCardVersion: (kind: CardKind, id: string, timeId: string, option?: TombstoneWrite) => void;
  setCardExistence: (
    kind: CardKind,
    id: string,
    patch: Partial<Pick<Tensed, "existsFrom" | "existsUntil">>,
  ) => void;

  timeNodeId: string | null;
  setTimeNodeId: (id: string | null) => void;
};

const SessionContext = createContext<Session | null>(null);

/**
 * 设定卡与关系卡在写入链上共用一个槽，所以已确认值是这两张表一起的一份。
 * 理由见 `SessionState` 里注册那一处。
 */
type CardState = { concepts: Concept[]; relations: Relation[] };

/**
 * 卡片进已确认值时要连 `snapshots` 一起拷。
 *
 * 已确认值是「包里最后确认的样子」，回滚要把本地状态放回它——两边共享同一个
 * `snapshots` 对象的话，一次本地编辑会顺手改掉那份「磁盘上的样子」，回滚就回
 * 到了它本来要撤销的那个值上。
 */
/**
 * 五类删除（时刻、计划节点、关系，提议卡 S6 起加上章与节拍）可要墓碑——撤回用（BU-F，D54）。带上 `tombstone: true`，这一笔写落定、对账过了之后
 * 把后端记下的墓碑 id 交给 `onTombstone`（回包里没有就是 `null`）。不传就和从前一模一样。
 */
export type TombstoneWrite = { tombstone?: boolean; onTombstone?: (tombstoneId: string | null) => void };

/** 写入那一笔落定了：要了墓碑就把回包里那一格交给 `onTombstone`（单 31 第一步那几种只回 revision 的删除用；没成不交）。 */
function handTombstone(option: TombstoneWrite, answered: { ok: boolean; tombstoneId?: string | null }): void {
  if (answered.ok && option.tombstone === true) option.onTombstone?.(answered.tombstoneId ?? null);
}

/** 作者在设定页删掉的那一张概念卡（EXP-BATCH4 单 20 · B7）：删的那一刻手上那张卡、连带删掉的那几张关系卡，各在清单里第几张（复原后放回原处）。 */
export type RemovedConcept = {
  concept: Concept;
  at: number;
  relations: readonly { card: Relation; at: number }[];
};

/**
 * 写入口看见某个条件、**一笔都没往写入链上放**就回来了——为什么（fe-frozen，CONTROL 2026-09-25）。
 *
 * 从前这些地方是一个光杆 `return;`。作者自己打字、拖动时那样没事（屏幕上本来就没变），可提议卡的采纳 / 撤回拿「写入链落定」
 * 当「写成了」的凭据（`ChangeListPanel` 的 `settleWork`）：链上只要还挂着别的一笔——拆 / 合那一笔（它正是这一章冻着的原因）、
 * 作者别处还没存的字——那一笔落地就兑现 `true`，于是**一个字没写也记成已采纳**。所以这些入口把「没写」和为什么交回去，接线层
 * （`VariantAWrite` 的 `applyToWork`）原样往上交，面板不发 PATCH / `…/revert`、在卡上说这一句。
 *
 * - `why`：给作者看的那半句，说**此刻**是什么情形（「这一章正在拆分」「这个节拍已经不在了」）。后半句由面板按采纳 / 撤回补。
 * - `wait`：等一会儿就会好（冻结：拆 / 合存好就解冻）——面板说「等它存好再应用」；`false` 是等也没用。
 *
 * 作者自己在界面上操作时调用方照旧不看这个返回值（签名从 `void` 放宽成它，没有调用点要改）。
 */
/** 「拆分内容并入下一章」那一份（两章那一种）：键集合里既没有章那一种的 `siblings`，也没有节拍那一种的 `chapterId`。 */
const isPairShaped = (structure: Structure | ChapterPairStructure): structure is ChapterPairStructure =>
  !("siblings" in structure) && !("chapterId" in structure);

/** 作者自己拆 / 合的那一下（`Session.authorStructureStep`）：哪一种、后端回的那一份 `before` / `after`（撤回原样带回去）。 */
export type AuthorStructureStep =
  | { kind: "chapterSplit" | "chapterMerge"; change: ChapterStructureChange }
  /** 拆分内容并入下一章（作者 11-12，be 82a1bbd）：回包是两章那一份，撤销带 kind `chapterSplitIntoNext`。 */
  | { kind: "chapterSplitIntoNext"; change: ChapterSplitIntoNextChange };
/** `splitChapterHere` / `moveTailToNextChapter` / `mergeChapterWith` 交回的：成了是那一下的回包；没做是为什么（给作者看）。 */
export type AuthorStructureResult = { ok: true; change: ChapterStructureChange | ChapterSplitIntoNextChange } | { ok: false; why: string };
/** `undoAuthorStructure` 交回的。 */
export type AuthorUndoOutcome = { ok: true; outcome: "restored" | "modified"; step: AuthorStructureStep } | { ok: false; why: string };

export type WriteRefusal = {
  readonly why: string;
  readonly wait: boolean;
  /**
   * 替 AI 按「应用」的那只手没按下去、要作者自己来的那一种（合同 `contracts/no-overwrite.json` 的 `miss.code`）：挪时间点会让卡的在场区间颠倒，
   * 那只手不替作者确认（合同 `contracts/structure-ops.json` 的 `timeMove.aiHand`）。报给后端那一次工具调用时带上它。别的拒绝不带。
   */
  readonly code?: "needs_author";
};

/** 见 `Session.relocateTimeNode` 的 `how`。 */
export type TimeMoveHow = {
  readonly confirmInverted: readonly string[];
  readonly askAgain?: (cards: readonly InvertedCard[]) => Promise<boolean>;
  /**
   * 挪成以后当场对调了哪几张卡（`{kind, id}`，按书里的先后，概念卡在前）：采纳一条「挪时间点」时记进采纳记录（合同 `timeMove.application`），撤回时
   * 照它认。只在挪成的那一下叫一次；一张都没对调就交回 `[]`。
   */
  readonly onSwapped?: (cards: readonly SwappedCard[]) => void;
};
const NO_CONFIRM: TimeMoveHow = { confirmInverted: [] };
const refuse = (why: string, wait = false): WriteRefusal => ({ why, wait });

/** 谁让后端写的这一趟（`landRemoteWork`）：作者在卡上按的，还是 AI 照作者的话做的（`decide_proposals`、全自动替身）。 */
export type RemoteBy = "author" | "ai";

/**
 * 后端写书时删掉了一样东西，而作者在它上面还有没存进包里的字（采纳搬到后端 10.2）：那几个字留在屏幕上，作者能选中、复制走（`Session.heldRemoved`）。
 *
 * - 章：`text` 是删的那一刻屏幕上那一份正文（草稿盖在已存的上面），`saved` 是包里存着的那一份（撤回删章找回来的就是它），屏幕上标出两份不一样的那一截；
 *   章纲也没存上的，`outline` 是屏幕上那一份，存上了是 `null`。
 * - 节拍：删掉的节拍上作者改了还没存的名字。节拍删了正文不跟着删（`delete_beat` 不动正文），留的只有它自己这一格。
 */
export type HeldRemoved =
  | {
      of: "chapter";
      id: string;
      /** 删之前那一章的号和名（「第3章 青绫纸」），屏幕上那一句说它。 */
      label: string;
      text: string;
      saved: string;
      outline: string | null;
      by: RemoteBy;
    }
  | { of: "beat"; id: string; chapterLabel: string; title: string; saved: string; by: RemoteBy };

/**
 * `landAfterStop` 怎么接（单子 order-fe-auto-stop）：
 * - `always`：一律接。全自动停下（stop 回了没回都接：回包已经发出去、前端掐断时还没收到的那一步不在 `adopted` 里，合同 `stop.adopted`）、
 *   等不到后端答话的兜底那一下。假：同 `landAiAdoptions`，`adopted` 里有名单里的类（或者认不出是哪一类）才接——名单外的类书是这一头写的、已经在屏幕上。
 * - `ahead`：`adopted` 先记成已采纳（`adoptedAhead`）再接。重新挂上时读回来的那几条是假：那几条可能早就撤回、又是待处理了，叠成已采纳就是撒谎。
 * 接完叫一声「做了决定」（`changeDecisionCount`）：挂着的卡跟着重读清单——停下的那一步不经过工具结果，不叫的话卡一直是叠出来的那一份。
 */
export type StoppedLanding = { readonly always: boolean; readonly ahead: boolean };

/**
 * 卡上「应用」名单里的那几类走的一趟（`openRemoteRun` → 逐条 `adoptRemote` → `closeRemoteRun`）：一起采纳 / 多选 ✓ / ✓✓ 逐条调后端，整本只在
 * 这一趟走完以后读一次（设计 5.3）；冻住的那几章到接完书才放开。
 */
export type RemoteRun = {
  /** 这一趟开始那一刻各章被动过几次：接书时比，往返途中作者又打过字的那几格不清（同 `landChapterRows`）。 */
  readonly since: { text: Record<string, number>; outline: Record<string, number> };
  readonly frozen: Set<string>;
  /** 这一趟里后端写成了几条：一条都没有、也没有回包丢了的（`lost`）就不读书。 */
  adopted: number;
  /**
   * 发出去了、回包没回来（连不上、换网、不是 2xx）的有没有（单子 order-fe-auto-stop 第 3 条）：后端可能已经写了书。收的时候照样接一次书——~~只看
   * `adopted`~~：那一章删了、屏幕上还在，接着写保存回 404，等满宽限期挂失败横条。
   */
  lost: boolean;
  /**
   * 这一趟是哪一批一起采纳的（BATCHDELETE 第 3 步，作者 11-22「整批一起回来就够」）：一趟「一起采纳」（多选「全部应用」、✓✓、多选 ✓、「连同它依赖的那几条
   * 一起采纳」）两条以上时前端起一个批号，逐条 `POST /change-items/adopt` 每一次都带它（`batchId`），后端记进 `adopt_batch_member`，卡上「撤回这一批」认它。
   * 单点「应用」是 `null`（不记批）。
   */
  readonly batchId: string | null;
};

/** `adoptRemote` 交回的：后端那一趟的回包；没发出去是 `WriteRefusal`（有改动没存上、那一章正冻着）；发了没回话是失败那一句。 */
export type RemoteAdoptEnd =
  | { sent: true; response: AdoptResponse }
  | { sent: false; refusal: WriteRefusal }
  | { sent: false; failure: string };

/** `undoRemote` 交回的：同 `RemoteAdoptEnd`，回包是撤回那一份。 */
export type RemoteUndoEnd =
  | { sent: true; response: UndoResponse }
  | { sent: false; refusal: WriteRefusal }
  | { sent: false; failure: string };

/** `undoRemoteBatch` 交回的：同 `RemoteUndoEnd`，回包是「撤回这一批」那一份。 */
export type RemoteBatchUndoEnd =
  | { sent: true; response: BatchUndoResponse }
  | { sent: false; refusal: WriteRefusal }
  | { sent: false; failure: string };

/** 按下「应用」之前没存上的改动：同发一句话之前那一道（`onFlushWrites`）。 */
export const UNSETTLED_BEFORE_REMOTE = "刚才的改动还没有保存，存好再应用";
/** 在路上的那一笔回 404 时，等「刚被采纳删掉」那一次接书最多等多久（工具结果和那一笔的回包几乎同时到，先到的不一定是哪一个）。 */
export const LANDING_GRACE_MS = 3000;

/** 接书时读回来的那一份比写入链见过的旧，马上再读几次（BASECHECK F3，`landRemoteWork`）。 */
export const LANDING_READS = 3;
/**
 * 接书没接上（读不回来，或者读回来的一直比写入链旧）以后隔多久再接（BASECHECK F5）：书在后端已经改了，不接上的话那几格的已确认值一直是旧的，作者
 * 下一笔保存就弹「内容已过时」。~~交回 `false` 就算了~~：两个调用点都不看它。几次都没接上照旧算了（屏幕上要等下一次接书或刷新），同改之前。
 */
export const LANDING_RETRY_DELAYS = [1_000, 2_000, 4_000, 8_000] as const;

const copyTensed = <T extends Tensed>(card: T): T => {
  const copy: T = { ...card, snapshots: { ...card.snapshots } };
  // 卡上的字段值（C2）是两层的对象，同快照一个理由：浅拷一层，本地编辑会改到「已确认」那一份。
  const values = (card as Partial<Fielded>).fieldValues;
  if (values !== undefined) {
    (copy as T & Fielded).fieldValues = Object.fromEntries(Object.entries(values).map(([field, history]) => [field, { ...history }]));
  }
  return copy;
};

/**
 * 同一条理由，换成计划节点：`textRefs` 与它两端的 `from` / `to` 都是对象，浅拷
 * 一层的话，本地状态与已确认值会共享它们——一次本地编辑就会改掉「磁盘上那份」。
 */
const copyTextRef = (ref: TextRef): TextRef => ({
  ...ref,
  from: { ...ref.from },
  to: { ...ref.to },
});

const copyPlanNode = (node: PlanNode): PlanNode => ({
  ...node,
  textRefs: node.textRefs.map(copyTextRef),
  // 多选的值是数组：同 `textRefs`，本地那份被改到时不能顺着引用改到「磁盘上那份」。
  fieldValues: mergeNodeValues({}, node.fieldValues ?? {}),
});

/**
 * 一章的拷贝。`beats` 是对象数组，照 `copyPlanNode` 的理由连它们一起拷——本地那份
 * 章表被改到时不能顺着引用改到「磁盘上那份」。
 */
/** 卷只有平的四格，浅拷就够。和 `copyChapter` 并排，好让写入链那一槽的已确认值不和屏幕上那份共用对象。 */
const copyVolume = (volume: Volume): Volume => ({ ...volume });

/**
 * 全书一组、按 `position` 排的那两张平表（故事线、卷）里插一行：落在 `row.position` 那一格，后面的顺延，全组重编号。
 * **照后端 `_insert_at` 的规矩摆**（`POST /story-lines`、`POST /volumes` 都是它）——本地这一份和「现在重开一次这个包会读到
 * 什么」得是同一张。已经有同一个 id 的先拿掉（写入链回滚之后再插一次不会多出一行）。
 */
function placeInOrder<T extends { id: string; position: number }>(held: readonly T[], row: T): T[] {
  const ordered = [...held].filter((one) => one.id !== row.id).sort((a, b) => a.position - b.position);
  ordered.splice(Math.max(0, Math.min(row.position, ordered.length)), 0, row);
  return ordered.map((one, position) => ({ ...one, position }));
}

/**
 * 同一张平表照一份**完整**的新顺序重排、重编号（`PUT /story-lines/order`、`PUT /volumes/order` 发出去的就是这一份）。
 * 顺序里没点名的行（不该有：服务端要求每一行恰好出现一次）照原先后接在末尾，不丢。
 */
function reorderById<T extends { id: string; position: number }>(held: readonly T[], order: readonly string[]): T[] {
  const byId = new Map(held.map((one) => [one.id, one]));
  const named = order.flatMap((id) => {
    const one = byId.get(id);
    return one === undefined ? [] : [one];
  });
  const rest = [...held].filter((one) => !order.includes(one.id)).sort((a, b) => a.position - b.position);
  return [...named, ...rest].map((one, position) => ({ ...one, position }));
}

const copyChapter = (chapter: Chapter): Chapter => ({
  ...chapter,
  beats: chapter.beats.map((beat) => ({ ...beat })),
});

/**
 * 第一条故事线的颜色。取的是节拍那组预设的第一个（`VariantAWrite.tsx` 里那八格
 * 调色板，任务 `design.md §4.3`）——**不新造一套调色板**：作者在这个包里见到的第
 * 一种颜色，该和他随后在节拍上能选到的是同一组里的。
 *
 * 这里复制的是一个字面量，不是引用那个数组。为了取第一项把写死在 JSX 里的预设抽
 * 成模块级导出，是这一波不该顺手做的重构；留这一句把两处钉在一起。
 */
const firstStoryLineColor = "#5b8def";

/**
 * 同一父级下的全部兄弟，按 `position` 排好。重排请求收的就是这一份——**整组，
 * 完整，一个不少**（`backend/plan.py` 的 `_set_order`）。
 */
const siblingOrder = (
  nodes: readonly PlanNode[],
  lineId: string,
  parentId: string | null,
): string[] =>
  nodes
    .filter((node) => node.lineId === lineId && node.parentId === parentId)
    .sort((a, b) => a.position - b.position)
    .map((node) => node.id);

/**
 * 同一父级下的全部时刻，按 `position` 排好。移动请求收的就是这一份——**整组，
 * 完整，一个不少**（`backend/timeline.py` 的 `relocate_time_node`）。
 *
 * 和 `siblingOrder` 分成两个而不是一个泛型：计划节点的兄弟组由「故事线 + 父级」
 * 两个键定，时间节点只由父级定。合成一个就要给时间轴造一个它没有的 `lineId`。
 */
const timeSiblingOrder = (
  nodes: readonly TimeNode[],
  parentId: string | null,
): string[] =>
  nodes
    .filter((node) => node.parentId === parentId)
    .sort((a, b) => a.position - b.position)
    .map((node) => node.id);

/*
 * ~~`LIVE_ROUND_END_WAIT_MS = 3000`：一轮结束了、这一轮流过来的提议还有没读到的，最多再等这么久才送「生成完」那一下~~——10-15 起生成完不跳，
 * 不用等（见 `Session.noteRoundEnd`）。
 */

/**
 * 级联清空的那张账上每一组在作者嘴里叫什么。
 *
 * `satisfies Record<keyof ClearedRefs, string>` 是这份表的用处所在：后端给
 * `Cleared` 加一组、改个名或去掉一组，这里当场编译红，而不是让那一组悄悄退出对账
 * ——一份少数了一组的账，和没有账是一回事。
 */
const CLEARED_LABELS = {
  planNodes: "计划节点的对应时间",
  textRefs: "对应正文的对应时间",
  chapters: "章的钉住",
  cards: "卡片的快照与存在区间",
} as const satisfies Record<keyof ClearedRefs, string>;

const idList = (ids: readonly string[]): string =>
  ids.length === 0 ? "（无）" : [...ids].sort().join("、");

const sameIds = (a: readonly string[], b: readonly string[]): boolean => {
  const left = [...a].sort();
  const right = [...b].sort();
  return left.length === right.length && left.every((id, at) => id === right[at]);
};

/**
 * 删一个时刻之后，前端算的影响面与服务端级联清掉的那一份对不对得上。
 *
 * 对得上回 `null`；对不上回一句说清**哪一组、两边各是什么**的话——那是「前端算错
 * 了」和「服务端级联漏了」的分界，只说「对不上」的横条分不出这两件事。
 */
function cascadeMismatch(
  expectedDeleted: readonly string[],
  expectedCleared: ClearedRefs,
  gotDeleted: readonly string[],
  gotCleared: ClearedRefs,
): string | null {
  const differ: string[] = [];
  if (!sameIds(expectedDeleted, gotDeleted)) {
    differ.push(
      `删掉的时间点：服务端是 ${idList(gotDeleted)}，这边清掉的是 ${idList(expectedDeleted)}`,
    );
  }
  for (const group of Object.keys(CLEARED_LABELS) as (keyof ClearedRefs)[]) {
    if (sameIds(expectedCleared[group], gotCleared[group])) continue;
    differ.push(
      `${CLEARED_LABELS[group]}：服务端清空的是 ${idList(gotCleared[group])}，这边清空的是 ${idList(expectedCleared[group])}`,
    );
  }
  return differ.length === 0 ? null : differ.join("；");
}

/**
 * 删一章那张账上的两组，各自在作者嘴里叫什么。
 *
 * **和 `CLEARED_LABELS` 分开写，不是把那一张表拓宽。** 那一张记的是「行还在、身
 * 上一个字段被清空了」——所以它的话都是「……会被清空」；这一张记的是**跟着一起
 * 没了的行**：对应正文被删掉，节拍靠 `ON DELETE CASCADE` 跟着走。合成一张表，措
 * 辞就得挑一个含糊到两边都不算错的说法，而横条上那句话正是作者判断「服务端多删
 * 了」还是「这边少算了」的全部依据。
 */
const CHAPTER_CLEARED_LABELS = {
  textRefs: "对应正文",
  beats: "节拍",
} as const satisfies Record<keyof ChapterClearedRefs, string>;

/**
 * 删一章之后，前端算的影响面与服务端真删掉的那一份对不对得上。
 *
 * 规矩同 `cascadeMismatch`：对得上回 `null`，对不上回一句说清**哪一组、两边各是
 * 什么**的话，**两个方向都看**——服务端删得比这边多是一种，这边清得比服务端多是
 * 另一种（包里那几行其实还在），少的那半同样是数据在撒谎，只是撒在磁盘上。
 * **不一致就报错，不许改成「以服务端为准」**：那等于把一次对不上的账当成对上了。
 */
function chapterCascadeMismatch(
  expectedDeleted: readonly string[],
  expectedCleared: ChapterClearedRefs,
  gotDeleted: readonly string[],
  gotCleared: ChapterClearedRefs,
): string | null {
  const differ: string[] = [];
  if (!sameIds(expectedDeleted, gotDeleted)) {
    differ.push(
      `删掉的章：服务端是 ${idList(gotDeleted)}，这边清掉的是 ${idList(expectedDeleted)}`,
    );
  }
  for (const group of Object.keys(
    CHAPTER_CLEARED_LABELS,
  ) as (keyof ChapterClearedRefs)[]) {
    if (sameIds(expectedCleared[group], gotCleared[group])) continue;
    differ.push(
      `${CHAPTER_CLEARED_LABELS[group]}：服务端删掉的是 ${idList(gotCleared[group])}，这边清掉的是 ${idList(expectedCleared[group])}`,
    );
  }
  return differ.length === 0 ? null : differ.join("；");
}

/** 作者眼里这是哪一片——失败横条的第一个词。 */
const cardScope = (kind: CardKind) =>
  kind === "concept" ? "设定卡" : "关系卡";

/** Drops a key rather than setting it to undefined — an override map with a
 * key in it is「改过」, whatever the value. */
function withoutKey<T>(held: Record<string, T>, id: string): Record<string, T> {
  const { [id]: _dropped, ...rest } = held;
  return rest;
}

/**
 * `manuscript.ts` still speaks in raw offsets. A beat with no range has none;
 * the zeroes are never read, because every beat handed over also has an entry
 * in the ranges record beside it, and that entry wins.
 */
function beatOffsets(
  beats: readonly Beat[],
): { id: string; start: number; end: number }[] {
  return beats.map((beat) => ({
    id: beat.id,
    start: beat.range?.start ?? 0,
    end: beat.range?.end ?? 0,
  }));
}

function rangesOf(
  beats: readonly Beat[],
): Record<string, BeatTextRange | null> {
  return Object.fromEntries(beats.map((beat) => [beat.id, beat.range]));
}

/**
 * 「这一章的正文，包里最后确认的那一版」——正文与整组范围一起，因为正文 job
 * 一次写的就是这两样。
 */
type ConfirmedManuscript = {
  text: string;
  ranges: Record<string, BeatTextRange | null>;
};

/**
 * 「作者改过的那几段卷纲章纲」，按 id。缺席就是没改过、以包里那份为准；空串是改成
 * 空的，与「没改过」是两件事，所以判在不在用的是 `in`，不是真假值。
 */
type OutlineDrafts = {
  volumes: Record<string, string>;
  chapters: Record<string, string>;
};

function sameRange(a: BeatTextRange | null, b: BeatTextRange | null): boolean {
  if (a === null || b === null) return a === b;
  return a.start === b.start && a.end === b.end;
}

/** 两组节拍范围一模一样（同一组节拍、每一条起止都一样）。`heldClaimsRef` 拿它认「范围没被别处动过」。 */
function sameRanges(
  a: Readonly<Record<string, BeatTextRange | null>>,
  b: Readonly<Record<string, BeatTextRange | null>>,
): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => key in b && sameRange(a[key] ?? null, b[key] ?? null));
}

/**
 * 屏幕上这一章和包里那一版是不是同一个东西。
 *
 * 回滚之后拿它决定要不要把这一章重新排一次 job，所以**它宁可说不一样**：多排
 * 一次是一次幂等的重写，漏排一次是作者的字留在屏幕上再也不会落库。`held` 为
 * `undefined`（载入之后新出现的章）就当作不一样。
 */
function sameManuscript(
  onScreen: ConfirmedManuscript,
  held: ConfirmedManuscript | undefined,
): boolean {
  if (held === undefined) return false;
  if (onScreen.text !== held.text) return false;
  const ids = Object.keys(onScreen.ranges);
  if (ids.length !== Object.keys(held.ranges).length) return false;
  return ids.every(
    (id) => id in held.ranges && sameRange(onScreen.ranges[id], held.ranges[id]),
  );
}

/**
 * 作者点卡上 ↗ 那一刻在哪（`returnRef`）：live 落一处会动的那几格（`landAt`）原样记下来，回去时原样摆回去。时刻那两格记的是原值（`undefined` =
 * 跟着「此刻」走），不是算出来的那一刻。正文滚到哪只在创作页、正文那一格挂着时有（`manuscript`）。
 */
/** 一份导航快照（`captureNav` / `applyNav`）：标签页每个标签存一份（作者 11-15 批，单子 order-tabs），卡上 ↗ 记的「回到哪」也是它。 */
export type NavPoint = ReturnPoint;

type ReturnPoint = {
  surface: Surface;
  /** 那一刻眼前是哪一页（在「历史」「设置」页上按的 ↗，回去回到那一页）。 */
  page: Page;
  chapterId: string | null;
  paragraph: number | null;
  beatId: string | null;
  planPane: PlanPane;
  lineId: string | null;
  nodeId: string | null;
  planFocusId: string | null;
  timelineNodeOverride: string | null | undefined;
  worldPane: WorldPane;
  settingView: SettingView;
  conceptId: string | null;
  relationId: string | null;
  cardCategoryId: string | null;
  worldTimeOverride: string | null | undefined;
  materialId: string | null;
  settingsCategory: SettingsCategoryId | null;
  manuscript: { chapterId: string; top: number } | null;
};

type SessionProviderProps = {
  children: ReactNode;
  /**
   * 开书停在哪一种页面。**只给测试用，产品不传**（`App.tsx` 那一处不带，缺省 `"write"`：开书永远停在正文第一章）。标签页（`tabs/TabsProvider.tsx`）没有记录的书
   * 照开书那一刻会话停的地方摆左组——产品里那就是正文，和作者 11-15 原话一致：「新打开一本书时，默认左栏是正文，右栏是协作主页」；测试拿它从故事计划 / 世界观开书。
   */
  initialSurface?: Surface;
  /**
   * Seeds the plan tree with something other than the loaded work. The sample
   * book is coherent and should stay that way, so states it deliberately does
   * not contain — chiefly contradictory time marks — are set up here instead.
   */
  initialNodes?: readonly PlanNode[];
  /**
   * Renders against this work instead of reading one. Tests hand in the sample
   * book here so they stay synchronous; the app never passes it.
   */
  work?: Work & { cardCategories?: CardCategory[] };
  /**
   * 这本书是哪一档（三个模式，作者 10-26，存在书里、`GET /ai-mode`）。和 `work` 同一种用法：测试直接给；app 由 `LoadedSessionProvider`
   * 和 `/work` 一起读回来给。缺省「允许修改·复核」（`DEFAULT_AI_MODE`）。~~`globalLock?: boolean`~~（`GET /global-lock`，10-26 换成三个模式）。
   */
  aiMode?: AiModeState;
};

/**
 * The work is read once at startup. 资料 writes back (parent design 3.4 stage
 * 1); every other mutation below is still pure in-memory state, because the
 * remaining slices of stage 1 are not scheduled yet.
 *
 * 设定卡与关系卡 are the deliberate half-step in that sentence: they now *read*
 * from the package like everything else, and they still do not write. Edit a
 * description and refresh and the package's own version comes back — see the
 * test that pins exactly that. The write path is one line's work
 * (`wire-the-writes`) precisely so optimistic update and rollback exist once:
 * a second copy of them would put the failure branch — code that only ever
 * runs when a write does not land — somewhere nobody exercises.
 */
const NO_OVERVIEW: LiveOverview = { rows: [] };

/**
 * 面板报上来的那份目录（`liveCardsRef`）→ 一家一行（`LiveOverview`）。一家几版（`versionRoots`：版本 id → 那一家第一版）并成一行，状态按一家算（`LiveOverviewRow.status`）。
 */
function overviewOf(
  cards: ReadonlyMap<string, { shot: unknown; outcome: LiveOutcome | null; failed: boolean; face: LiveFace | null }>,
  versionRoots: ReadonlyMap<string, string>,
): LiveOverview {
  const families = new Map<string, { itemId: string; face: LiveFace | null; statuses: CardStatus[]; versions: number }>();
  for (const [itemId, card] of cards) {
    const root = versionRoots.get(itemId) ?? itemId;
    const status: CardStatus = card.outcome !== null ? card.outcome : card.failed || card.shot === null ? "failed" : "pending";
    const held = families.get(root);
    if (held === undefined) families.set(root, { itemId, face: card.face, statuses: [status], versions: 1 });
    else {
      held.statuses.push(status);
      held.versions += 1;
      if (held.face === null) held.face = card.face;
    }
  }
  const rows = [...families.values()].map((family): LiveOverviewRow => ({
    itemId: family.itemId,
    face: family.face,
    versions: family.versions,
    status: family.statuses.includes("adopted") ? "adopted" : family.statuses.includes("pending") ? "pending" : family.statuses[0],
  }));
  return { rows };
}

const NO_ORDINALS: ReadonlyMap<string, number> = new Map();

function sameOrdinals(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}

function sameOverview(a: LiveOverview, b: LiveOverview): boolean {
  return (
    a.rows.length === b.rows.length &&
    a.rows.every((row, index) => {
      const other = b.rows[index];
      return (
        row.itemId === other.itemId &&
        row.status === other.status &&
        row.versions === other.versions &&
        row.face?.kind === other.face?.kind &&
        row.face?.title === other.face?.title
      );
    })
  );
}

export function SessionProvider({ work, ...rest }: SessionProviderProps) {
  if (work !== undefined) return <SessionState {...rest} work={work} />;
  return <LoadedSessionProvider {...rest} />;
}

/**
 * `candidates` and `thread` have no tables: the panels behind them are still
 * mock-ups, so the backend returns [] for them — as it does for `revisions`,
 * `context` and `analysis`, which this function no longer fills in (see the
 * measurement below) — and the sample seed stands in, which is where they came
 * from before any of this.
 *
 * **Kept, deliberately — the resemblance to `withDeferredCards` was on the
 * surface only.** That one stood in for a backend not yet written behind a 设定
 * surface that was: the moment the cards table landed, deleting it was the
 * whole of the work, because the real data walked in behind it. Nothing walks
 * in behind this one. There is no table to wait for, by design
 * (`storage.py:_load_unowned_sections`, design 1.4) — the interfaces
 * themselves are unbuilt, and no one has decided what they hold.
 * ~~Deleting this today would blank five panels that currently demonstrate
 * correctly and would bring no real data one day closer; it would only trade a
 * named exception for five empty rectangles.~~ So the two came apart exactly
 * where their reasons differ, and this one goes the day the panels behind it
 * are designed, not the day its neighbour did.
 *
 * **划掉的那句对五格里的三格是假的：那三格背后没有面板会变空。** 2026-09-10 把
 * 渲染路径重量了一遍（`*.test.*`、`api/schema.ts`、`fixture.ts` 之外），三格各
 * 有各的出处，都不是推的：
 *
 * - `revisions` —— 画它的那具壳子（「修订历史」/`HistorySheet`）**已经删了**。
 *   作者 2026-09-10 裁决把真东西搬进壳子的几何里，那一行现在只剩一颗「本章历
 *   史」，连的是活的 `GET /chapters/{id}/history`；全过程写在
 *   `variants/VariantAWrite.tsx:3690` 那段注释里。所以这一格不是「面板还没设
 *   计」，是**面板已经建好并且换成了真数据**——这两件事在这个函数的理由里是相
 *   反的方向。
 * - `context` —— 原型那张扁平的 正在参考 单子，`contextList.ts` 取代了它。
 *   `types.ts:329-331` 自己写着 no longer read by any surface；那里说的「both
 *   go when those files are next opened」，这一格就是现在。（`model.ts` 的
 *   `contextTone` 认的是 `ContextItem["kind"]` 这个**类型**，不是 `work.context`
 *   这个字段，所以它照旧编译。）
 * - `analysis` —— 一个消费者都没有，连一句注释都没有。
 *
 * ~~剩下的两格是真在屏幕上画东西的：`candidates` 在 `VariantAWrite.tsx:1135` 与
 * `:3483`，`thread` 在 `:2116`。它们留下的理由和从前一样——面板还是原型，没人定
 * 过它们装什么——所以这个函数还在，只是它要等的面板从五块收成了两块。~~
 *
 * 2026-09-12 又少了一格：`candidates` 唯一的画法是正文里那张「焦点协作」卡（它的「纯正文
 * 候选」、「采纳」），作者这一天把那张卡连同正文里的 ✦ 小标记一起撤了（职能交给底栏输入框
 * 上方的引用条）。按这个函数自己的规矩——面板没了就不再替它填——`candidates` 这一格不再从
 * 种子里补，回到后端给的那一份（空数组）。剩下的只有 `thread`。
 *
 * 两个假阳性记在这儿，省得下一个人再量一遍：`VariantA.tsx` 那一串 `context` 是
 * 那个卡片组件自己的布尔 prop，`agent/CollabThread.tsx` 那几处 `runtime.thread`
 * 是协作运行时的对话流——两样都和 `work` 上这两个字段没关系。
 *
 * With `withDeferredCards` gone this is now the *only* reason `fixture.ts` is
 * still imported on the run path (child 5), and the recorded criterion narrows
 * with it: 「除这一个已备案的临时函数外，运行路径不再 import fixture」. Copying
 * the seed values into a second module to make a grep come out clean would buy
 * a second truth and a second thing to remember to delete; leaving the import
 * where it is means it disappears the day this function does.
 */
function withMockedPanels(loaded: Work): Work {
  return {
    ...loaded,
    thread: sampleWork.thread,
  };
}

type WorkLoad =
  | { status: "loading" }
  | { status: "ready"; work: Work; aiMode: AiModeState }
  | { status: "failed"; failure: WorkLoadFailure }
  /**
   * 作者从作品菜单里「退出作品」回来的。**不重新读 `/work`**：后端手上那一部还开着
   * （`lastPackage` 不清），一读就又进去了。
   */
  | { status: "home"; migrationOutcome?: string };

function LoadedSessionProvider({
  children,
  ...rest
}: Omit<SessionProviderProps, "work">) {
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<WorkLoad>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    setLoad({ status: "loading" });
    // 这本书是哪一档和作品一起读（`fetchAiMode`，~~`fetchGlobalLock`~~）：开书那一刻就知道，只读锁定时提议上的「应用」不会有按得下去的那一拍。
    void Promise.all([fetchWork(controller.signal), fetchAiMode(controller.signal)]).then(([result, aiMode]) => {
      if (!live) return;
      setLoad(
        result.ok
          ? { status: "ready", work: withMockedPanels(result.work), aiMode }
          : { status: "failed", failure: result.failure },
      );
    });
    return () => {
      live = false;
      controller.abort();
    };
  }, [attempt]);

  const exitToHome = useCallback(
    (migrationOutcome?: string) => setLoad({ status: "home", migrationOutcome }),
    [],
  );

  if (load.status === "loading") return <WorkLoading />;
  /*
    作品选择主页（`packages/WorkHome.tsx`）。两条路落到同一页：启动时后端一部都没开着
    （`GET /work` 回 409 `no_package_selected`，`api/client.ts` 按 `error` 码分出来的），或者作者
    退出来（`exitToHome`）。**前一条不交给报错页**：一部都没开着是作者该去挑一部，不是出了故障。
    主页上打开一部之后照「重试」那条路再读一次 `/work`——那时后端开着的就是作者刚点的那一部。
  */
  if (
    load.status === "home" ||
    (load.status === "failed" && load.failure.kind === "no_package_selected")
  ) {
    return (
      <WorkHome
        onOpened={() => setAttempt((count) => count + 1)}
        migrationOutcome={load.status === "home" ? load.migrationOutcome : undefined}
      />
    );
  }
  if (load.status === "failed") {
    return (
      <WorkUnavailable
        failure={load.failure}
        onRetry={() => setAttempt((count) => count + 1)}
      />
    );
  }
  return (
    <SessionState {...rest} work={load.work} aiMode={load.aiMode} onExitWork={exitToHome}>
      {children}
    </SessionState>
  );
}

/**
 * Where the session starts, read off the work it was handed.
 *
 * These were fixture ids once — "c3", "l1", "n3" — which is a guess about the
 * contents of a package the app had not opened yet. A package with no
 * chapters is not a broken one, it is the first one an author makes, and
 * there every guess is wrong. So each id here is either something the work
 * actually holds or null, and null is 没有选中 rather than a lookup that
 * failed.
 */
function initialSelection(work: Work): {
  chapterId: string | null;
  lineId: string | null;
  nodeId: string | null;
  conceptId: string | null;
  materialId: string | null;
  relationId: string | null;
} {
  // Chapters arrive in reading order and lines in their own, so the first of
  // each is the one the author would open by hand.
  const lineId = work.lines[0]?.id ?? null;
  const firstRoot = work.nodes
    .filter((node) => node.lineId === lineId && node.parentId === null)
    .sort((a, b) => a.position - b.position)[0];
  return {
    chapterId: work.chapters[0]?.id ?? null,
    lineId,
    nodeId: firstRoot?.id ?? null,
    conceptId: work.concepts[0]?.id ?? null,
    materialId: work.materials[0]?.id ?? null,
    relationId: work.relations[0]?.id ?? null,
  };
}

function SessionState({
  children,
  initialSurface = "write",
  initialNodes,
  work: loadedWork,
  aiMode: loadedAiMode = DEFAULT_AI_MODE,
  onExitWork,
}: Omit<SessionProviderProps, "work"> & { work: Work & { cardCategories?: CardCategory[] }; onExitWork?: (migrationOutcome?: string) => void }) {
  /**
   * 载入的那个包，**存在 state 里而不是直接用 prop**。
   *
   * 因为它会被整个换掉：全局历史版本的「还原」（`the-agent-proposes`）替换的是
   * `work.sqlite3` 本身，之后 `reloadWork()` 把新包读回来接在这里。prop 只是它
   * 的第一版。
   */
  const [work, setWorkState] = useState(loadedWork);
  /** 留底那几只手（EXP-BATCH2 单 4 · M1）：定义在下面 `reloadWork` 之后，写入链 `send`、`setDraftText` 这些更早写的地方经 ref 调到。 */
  const noteChapterSavedRef = useRef<(chapterId: string, text: string) => void>(() => undefined);
  const scheduleBackupRef = useRef<() => void>(() => undefined);
  const setDraftTextRef = useRef<((chapterId: string, text: string) => unknown) | null>(null);
  /** 换了一整本之后（`reloadWork`）留底那一套照新的那一本重来（定义在留底那一段，`resetBackups`）。 */
  const resetBackupsRef = useRef<(next: { readonly packageName: string; readonly chapters: readonly { readonly id: string; readonly text: string }[] }) => void>(
    () => undefined,
  );
  /**
   * 当下这个包，给**登记时那一次就定死了的闭包**读。
   *
   * 槽的 `read` / `restore` 只在第一次渲染时建一次（`reservedSlotsRef`），所以它们
   * 捕获的是**那一刻**的 `work`。平时无所谓——包不会变。`reloadWork()` 让它会变：
   * 还原之后那些闭包会继续拿还原前的章去比对，而「哪几章对不上」正是它们要算的
   * 东西。渲染体里的函数不受这一条影响（每次渲染重建），只有登记时那几个要走 ref。
   */
  const workRef = useRef(work);
  workRef.current = work;
  /*
   * ~~`surfaceRef` / `planPaneRef` / `worldPaneRef`：作者眼前是哪一页，每换一次当场记下，`authorTurn` 拿它比（`7744d77`，作者 10-13）~~——10-15
   * `authorTurn` 拿掉了（作者：「live mode不自动跳转，只要用户不点击，永远停留在第一条」），三个 ref 没人读，setter 回到原样。
   */
  const [surface, setSurfaceState] = useState<Surface>(initialSurface);
  /**
   * 「历史」「设置」那两页（作者 11-15 批，单子 order-history-settings-pages）：开着就是作者眼前那一页，`surface` 留着进来之前那个内容页（协作栏的上下文、
   * live 都认它）。换到内容页（`setSurface`）一律收掉。
   */
  // 「调试」（单子 order-debug-mode）同历史、设置：一页，`surface` 留着进来之前那个内容页。
  const [detour, setDetour] = useState<"history" | "settings" | "debug" | null>(null);
  const page: Page = detour ?? surface;
  /**
   * 离开创作页那一刻正文那一格滚到哪（作者 11-15：「我在正文里是xx章……我点正文按钮回去仍然是之前的位置之前的状态」）。在换页的那一下记（正文那一格
   * 还挂着，`manuscriptScrollRef` 读得到）；点图标栏「正文」回来时（`resumePage`）照它滚回去（同 ↗ 回去那一条 `manuscriptRestore`，正文挂上来那一刻吃）。
   * 别的路回到创作页（跳到某一段、live 落点）各有各的落点，不吃这一份。
   */
  const leftWriteRef = useRef<{ chapterId: string; top: number } | null>(null);
  const pageNowRef = useRef<Page>(page);
  pageNowRef.current = page;
  const noteLeaving = (next: Page) => {
    if (pageNowRef.current !== "write" || next === "write") return;
    const read = manuscriptScrollRef.current;
    const at = chapterIdNowRef.current;
    if (read !== null && at !== null) leftWriteRef.current = { chapterId: at, top: read() };
  };
  const setSurface = useCallback((next: Surface) => {
    noteLeaving(next);
    setSurfaceState(next);
    setDetour(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 读的都是 ref
  }, []);
  const [initial] = useState(() => initialSelection(work));
  const [chapterId, setChapterId] = useState<string | null>(initial.chapterId);
  const chapterIdNowRef = useRef(chapterId);
  chapterIdNowRef.current = chapterId;
  /**
   * 回复里的段落链接点过来（作者 10-21 转来的使用意见第 7 条，`agent/paragraphLinks.tsx`）：跳到哪一章的第几到第几段（段号同 `read_chapter`，1 起）。
   * `requestId` 每点一次加一：同一处连点两次也滚两次、闪两次。正文那一格照它滚、闪（`PlainTextManuscript` 的 `jump`）。
   */
  const [manuscriptJump, setManuscriptJump] = useState<{ chapterId: string; from: number; to: number; requestId: number } | null>(null);
  const [beatId, setBeatId] = useState<string | null>(null);
  const [writingTarget, setWritingTarget] = useState<WritingTarget | null>(null);
  const writingTargetSequenceRef = useRef(0);
  const [outlineTarget, setOutlineTarget] = useState<OutlineTarget | null>(null);
  const outlineTargetSequenceRef = useRef(0);
  /**
   * live mode 的那一队。**正文上正画着哪一条，真相只有这一份**。
   *
   * 上一版这里是 `useState<ChangePreviewTarget | null>`——「正在预览的那一条」自己一份
   * 状态。L3 把它并进来了：预览和 live 说的是同一件事（屏幕上正画着哪一条提议的红绿、
   * 期间作品改不动），两份状态迟早各自漂，而漂出来的样子正是 `liveMode.ts` 抬头写的
   * 那两种——画着 diff 却能打字，或者什么都没画却改不了字。
   *
   * 下面那个 `changePreview` 于是不再是状态，是**从这一份算出来的只读投影**，给已经
   * 在读它的那几处（正文那一块、右栏抬头那条横幅、页边那张卡）照旧用。
   *
   * 起手就开着：作者补定「live mode 默认开」（prd），10-15 起「永远不可禁用」。**这一层不持久化**，退出只管这次打开；~~跟人走的那个全局开关
   * 在设置页和协作栏，是 L9 的事~~（10-15 拿掉了）。
   */
  /*
    ~~起手读那一份全局设置（L9）。**读不回来按 `true` 走**（`currentLiveModeEnabled`）~~——设置里不再有这一项（作者 10-15）。
  */
  const [live, setLive] = useState<LiveState<LiveShot>>(() => liveInit<LiveShot>());
  /** 见 `Session.liveOutlineOverview`。预览一关就清：下一次进来，章纲那一条照旧先用单编看。 */
  const [liveOutlineOverview, setLiveOutlineOverview] = useState(false);
  useEffect(() => {
    if (!live.active) setLiveOutlineOverview(false);
  }, [live.active]);
  /** 同一 tick 里连着两下（比如换章那一下紧跟着点开另一条）都要落在最新那一份上。 */
  const liveRef = useRef(live);
  /** live 自己选中的那一拍（见 `runLive` 里收摊那一段）。作者自己选的不记在这里。 */
  const liveBeatRef = useRef<string | null>(null);
  /**
   * 作者点卡上 ↗ 那一刻**原来在哪**（作者 10-29：「同时应该进live mode，这样退出之后又回到正常正文或者之前的界面」）：熄掉（再点一下 ↗）、退出 live
   * 以后回到这里（`goBack`）。一次 live 里连着点几张卡的 ↗，记的是头一次之前那一处；回去了、或者作者自己从那一章换走了（`dismiss` 那个 effect），
   * 就清掉。别的退出（换对话……）也清，不回去。
   */
  const returnRef = useRef<ReturnPoint | null>(null);
  /** 每一拍都刷新的那一份导航（`captureNav` 读它；`manuscript` 在取快照那一刻另量）。 */
  const navNowRef = useRef<Omit<ReturnPoint, "manuscript"> | null>(null) as { current: Omit<ReturnPoint, "manuscript"> };
  /** 创作页正文那一格「此刻滚到哪」的读法（`registerManuscriptScroll`）。正文那一格没挂着（别的页、正画着预览）是 `null`。 */
  const manuscriptScrollRef = useRef<(() => number) | null>(null);
  const [manuscriptRestore, setManuscriptRestore] = useState<{ chapterId: string; top: number; requestId: number } | null>(null);
  /** 正看着的那一条已处理的卡，位置是不是当时的（`LiveThen.moved`）。按 itemId 认，`live.historic` 换了就不算。 */
  const [recalledMoved, setRecalledMoved] = useState<{ itemId: string; moved: boolean } | null>(null);
  /** 正看着的那一条已采纳的卡在内存里撤掉之后那一份书（`then.work`，fix1）。按 itemId 认，`live.historic` 换了就不算（`shownWork`）。 */
  const [recalledWork, setRecalledWork] = useState<{ itemId: string; work: Work } | null>(null);
  /*
    ~~`liveWakeRef`：「到点叫我一次」那个效果（`wake`）挂的计时器，把最短停留算出来的那一刻送回状态机~~——作者 2026-10-11 撤了最短停留
    （「只要下一条出来了就可以切换」），`wake` 跟着没了，这里不再挂计时器。
  */
  /**
   * 一条提议**到了**（`CollabThread` 上抛，按产生顺序）和**读到且定位得住**
   * （`ChangeListPanel` 上抛）是两件事，合上了才入队。
   *
   * 两边各存一份，理由是它们各自回答半个问题，缺一个都不该入队：
   *
   * - 只有到达：变更集可能还没落库，这一刻 `liveTargetOf` 拿不到条目——入了就是跳到
   *   一页什么都没有的屏幕。
   * - 只有定位：作者打开一根**旧**脉络，面板把历史条目全读回来并逐条定位——那些不是
   *   「刚到的」，照它们跳等于一开页面就被历史提议拽着走。
   *
   * `arrived` 保序（`Set` 按插入序遍历），`located` 是 id → 落点（`null` = 定位不住，
   * 仍要送进状态机，它那一支会记在 `unlocatable` 上、**不入队**）。
   * `fired` 记哪几条已经送过，免得面板每次重读都重送一遍。
   */
  const liveArrivedRef = useRef<Set<string>>(new Set());
  const lastReportedList = useRef<object | null>(null);
  const reportingList = useRef(false);
  /**
   * **这条对话里面板报上来的每一张卡**：待处理的带落点（`null` = 定位不住），有结论的带
   * 结论和「已应用」那一份画法。进入预览那一刻就从这里算队列（待处理的全部，按名次）；之后每次重算（`recountLive`）也从这里取
   * 「每一条的结论、属于哪一轮」（作者 2026-10-12）。
   *
   * ~~只记待处理的，有结论的一报上来就删掉~~：那时处理过的离队。作者 2026-09-23 之后它们
   * 留在这一次预览的原位上，得知道它们现在怎么画；10-12 起最近一轮的留、别的由重算拿掉，拿掉的撤销之后要放回来，也得从这里取。
   *
   * `sig` 是判定层那一份画法的指纹，用来认「这一条的提议本身变没变」（变了才算「这一处
   * 变了」、闪一下）；底稿变了而画法没变的，走 `retarget` 悄悄换掉。
   */
  const liveCardsRef = useRef<
    Map<
      string,
      {
        shot: LiveShot | null;
        sig: string;
        derivedFrom: string | null;
        rank: number;
        outcome: LiveOutcome | null;
        /** 记下这一份的那一次读（面板的读序号）。比它旧的报告一律不认。 */
        readAt: number;
        /** 用不上（卡上写「失败」，`changeList.ts` 的 `failedProposals`）：不进 live 队列（作者 2026-09-23）。 */
        failed: boolean;
        /** live 面板那一行上摆的（哪一类、标题）。 */
        face: LiveFace | null;
        /** 哪一轮提的（变更集的 id = 轮 id）；`null` = 面板没报过。重算拿它认「更早几轮」（`recountLive`）。 */
        round: string | null;
      }
    >
  >(new Map());
  const liveFiredRef = useRef<Set<string>>(new Set());
  /*
   * ~~`roundArrivalsRef` / `roundEndWaitRef` / `cancelRoundEndWait`：这一轮流过来的提议都读到了才送「生成完」（`roundEnd`）——生成完跳回第一条
   * 待处理的那一下要等它们进队~~：10-15 起生成完不跳（作者：「live mode不自动跳转」），一轮结束只重算一遍队列，不用等。
   */
  const changePreviewSequenceRef = useRef(0);
  const [liveReveal, setLiveReveal] = useState<{ itemId: string; requestId: number } | null>(null);
  /**
   * 带作者去一条落点那一处：换页、落格、选中那一章 / 那个节点 / 那张卡。live 亮一条时的「跳过去」（`reveal` 效果）走它；
   * ✓ 写成之后切到那一条的正式页面（`showLiveFormal`，作者 2026-09-26）也走它——同一个落点只有一种去法。
   */
  const landAt = (place: LivePlace) => {
    /*
      **框跟着 live 走**（CONTROL 10-15）：上一处落在「项目设置」框里（写作守则那几类），这一处不在框里，就把框收掉、照常换页；这一处还在框里
      （下一条也是守则），框留着，换到那一行画（下面 `settings` 那一支）。只收 live 自己要求开的那一份（`settingsCategory`）；作者自己从
      顶栏点开的那一份是壳组件的局部状态，不在这里。
    */
    if (place.page !== "settings") setSettingsCategory(null);
    /*
      故事计划页那棵树（L5）。次序同创作页那一支：**先把压在合并器里的字发出去**，
      再落格子，最后才换页。

      `nodeId` 为 `null` = 这一条不动作者当前选中的那一个（新添那一类，对象还不在书
      里）——同 `place.chapterId` 那一段。选中一个节点时**连着把上一层也落准**：中间
      那一条链画的是 `planFocusId` 那一层的孩子，不落的话作者被带到计划页、左栏的影子
      画着，中间那条链却还停在别的一层上。

      时间轴那一格（`planPane: "timeline"`）走同一支的另一半（L6）：`timeNodeId` 为
      `null` 是「不动作者当前选中的那一个」（新添一个时刻，对象还不在书里），同
      `nodeId` 那一句。
    */
    if (place.page === "plan") {
      queue.flush();
      if (place.planPane === "timeline") {
        if (place.timeNodeId !== null) setTimeNodeId(place.timeNodeId);
        setPlanPane("timeline");
        setSurface("plan");
        return;
      }
      if (place.planPane === "volumes") {
        // 大纲那一格（提议卡 fe-newkinds）：卷那几类画在快速道上；章纲 / 卷纲要开的那一篇单编由那一格自己读 `liveTarget`
        // 决定开不开（作者这一次 live 里缩小过就不再拽回去）。
        setPlanPane("volumes");
        setSurface("plan");
        return;
      }
      // `lineId` 为 `null` = 不动作者当前选中的那条线（新添一条线，对象还不在书里），同 `nodeId` 那一句。
      if (place.lineId !== null) setLineId(place.lineId);
      if (place.nodeId !== null) {
        setPlanFocusId(nodeById(planWork, place.nodeId)?.parentId ?? null);
        setNodeId(place.nodeId);
      }
      setPlanPane("tree");
      setSurface("plan");
      return;
    }
    /*
      世界观页（L7）。落格的次序照前两页那一套。

      **时刻那一格落的是提议说的那一刻，不是作者现在停的那一刻**（`LivePlace` 上那
      一段，判定 Q5）：一张卡的描述改的是「t3 那一版」，跳过去还停在此刻，作者对着的
      就是另一版的字，而屏幕上写着这是那条提议。`undefined` 是「这一条不指定时刻，
      别动作者停的地方」，和 `null`（初始那一份）是两回事，所以用 `in` 判。

      设置框里的守则（`page === "settings"`）还差一个「打开设置并落到某一栏」的会话
      入口，下一步补；这里先照旧不跳。
    */
    if (place.page === "world") {
      queue.flush();
      setWorldPane(place.worldPane);
      if (place.worldPane === "setting") {
        setSettingView(place.settingView);
        if (place.conceptId !== null) setConceptId(place.conceptId);
        if (place.relationId !== null) setRelationId(place.relationId);
        // 设定卡的分类那几类（D）：分类那一段中间打开那个分类（新建那一条是提议里铸好的 id，中间照提议画一份绿的）。没带、`null` 不动。
        if (place.cardCategoryId !== undefined && place.cardCategoryId !== null) setCardCategoryId(place.cardCategoryId);
        if ("worldTimeId" in place && place.worldTimeId !== undefined) {
          setWorldTimeId(place.worldTimeId);
        }
      } else if (place.materialId !== null) {
        setMaterialId(place.materialId);
      }
      setSurface("world");
      return;
    }
    /*
      设置框里的写作守则（L7）。**不换 `surface`**：设置框不算一个页面（prd）——它
      portal 到 body、盖在当前那一页上面，跳过去 = 打开它并落到这一栏；框关掉之后
      作者还停在原来那一页。
    */
    if (place.page === "settings") {
      queue.flush();
      setSettingsCategory(place.category);
      return;
    }
    /*
      书名（F 单）。**不换 `surface`**：书名在顶栏，任何页面都在，原地画 diff（`WorkTitleField`）。只把压着的写入先发出去，同上面几支。
    */
    if (place.page === "title") {
      queue.flush();
      return;
    }
    /*
      笔记（G 单）。**不换 `surface`**，同设置框那一支：笔记只在浮窗里，跳过去 = 浮窗摆到眼前、目录侧栏打开（摊开到那一层由侧栏自己按
      影子做）；改正文那一类另在标签页里打开那张笔记，正文那一框画 diff（`revealInFloat`）。
    */
    if (place.page === "notes") {
      queue.flush();
      const note = place.noteId === null ? undefined : notesRef.current.find((one) => one.id === place.noteId);
      updateFloatLayout((layout) =>
        revealInFloat(
          layout,
          { width: window.innerWidth, height: window.innerHeight },
          note === undefined ? null : { kind: "note", id: note.id },
          note === undefined ? "" : noteTitle(note.body),
        ),
      );
      return;
    }
    if (place.page !== "write") return;
    /*
      次序照 `openWritingAt` 那一套，理由一字未改：先把压在合并器里作者刚敲的那几个
      字发出去（正文那块马上要被整块换掉），再跳章，最后才把作者带到创作页上——
      这一句就是「跨页面落点」，提议改完的样子在正文上，作者得被带到有正文的那一页。
    */
    queue.flush();
    // `chapterId` 为 null = 这一条不动作者当前选中的那一章（新添一章那几类，
    // 对象还不在书里）——见 `LivePlace`。
    if (place.chapterId !== null && place.chapterId !== chapterId) {
      goToChapter(place.chapterId);
      setParagraph(null);
      // 换了章：上一章那一拍在这一章里不成立，收掉。
      setBeatId(null);
      liveBeatRef.current = null;
    }
    /*
      节拍那几类要把那一拍选中，树上那一行和正文色带才指着同一处。

      **不指名的那几类什么都不做**，不是 `setBeatId(null)`：作者自己在树上选着一拍
      的时候点开一条改章名，那一下会把他的选择顺手清掉——和这个功能无关的一件事。
      live 自己选的那一个记在 `liveBeatRef` 里，收摊时按它收（见上面）。
    */
    if (place.beatId !== null) {
      setBeatId(place.beatId);
      liveBeatRef.current = place.beatId;
    }
    setSurface("write");
  };

  /**
   * 「去故事计划里改这一卷 / 这一章的纲目」（`openOutlineAt`；浮窗卡上的「在主界面打开」落到章纲 / 卷纲也走它）。
   *
   * 顺序照 `openWritingAt`：先把落地的那一格摆好，再置一次性的请求，最后换页。
   * 那一格是新挂上来的，`outlineTarget` 已经在，它挂上来就能吃掉这一号。
   */
  const openOutline = (target: Omit<OutlineTarget, "requestId">) => {
    setPlanPane("volumes");
    setOutlineTarget({
      ...target,
      requestId: ++outlineTargetSequenceRef.current,
    });
    setSurface("plan");
  };

  /** 队列里某一条亮着时的落点；画不出来（`target` 是 `null`）或者不在队里是 `null`。 */
  const liveSlotPlace = (itemId: string): LivePlace | null =>
    liveRef.current.queue.find((one) => one.itemId === itemId)?.target?.target.place ?? null;
  /**
   * 作者在 live 里批阅了一条（胶囊、面板上的 ✓ ✕、胶囊 ✓✓、面板多选批量；2026-10-11 起还有对话里那张卡上的「应用」「放弃」，
   * `liveCardDecided`）：**记下来之后**跳到下一条待处理的（作者 2026-09-27：
   * 「胶囊上审批当前条目后会自动跳转到下一个需要审批的条目」）——光标之后第一条待处理的，后面没有了绕回第一条待处理的
   * （`liveNextPending`）。**一条都不剩了才停下**：✓ 那一路停在最后写成那一条的正式页面（`showLiveFormal`，不画 diff、正文落点罩淡黄），
   * ✕ 那一路停在它身上；胶囊这时是「全部处理完」那一套。
   *
   * ~~✓ 写成之后切到它的正式页面~~（作者 2026-09-26：「live mode中点击✓后，应该将当前页切换到最近审批确认的这个条目的正式页面」）：
   * CONTROL 问了这和「自动跳下一条」撞不撞，作者 09-27 选直接跳下一条待审批——正式页面只在没有下一条的时候才停。
   *
   * 记下来 = 面板报上来它有了那个结论（`noteProposalSettled`）；没写成、停下的那一条永远报不上来，也就不跳——卡上照旧说为什么。
   * 只记最近按的那一条：先按 A、没写成，再按 B，写成的是 B 就照 B 走；A 后来从别处被采纳也不再跟着走。
   *
   * **按下去之后作者自己走开了就不跳、也不切**：记下按的那一刻光标停在哪一条（`cursorAt`），落定的时候光标已经不在那儿（按了 ›、点了
   * 面板上别的一行）就作罢——落定要一两次往返，作者不等它、接着往下看，那一下不该把他拽走（全量 verify 负载下撞上过：按完 ✓ 紧跟
   * 着按 ›，写成的回报晚到一拍，光标被拽回第 1 处，a276a21）。
   *
   * 批量（✓✓、多选、卡上「连同它依赖的那几条一起采纳」）**中途停下**不走这一段，见 `afterTogether`：跳到停下的那一条。
   */
  type AfterDecision = {
    itemId: string;
    outcome: "adopted" | "rejected";
    place: LivePlace | null;
    cursorAt: string | null;
  };
  const liveAfterRef = useRef<AfterDecision | null>(null);
  const liveCursorNow = () => liveCursor(liveRef.current)?.itemId ?? null;
  const afterDecision = (
    itemId: string,
    outcome: "adopted" | "rejected",
    {
      place = liveSlotPlace(itemId),
      cursorAt = liveCursorNow(),
    }: { place?: LivePlace | null; cursorAt?: string | null } = {},
  ) => {
    const want: AfterDecision = { itemId, outcome, place, cursorAt };
    const slot = liveRef.current.queue.find((one) => one.itemId === itemId);
    // 批量那一路报「走完了」时，最后那一条多半已经报过采纳了：当场走。
    if (slot?.outcome === outcome) {
      landAfterDecision(want);
      return;
    }
    liveAfterRef.current = want;
  };
  /** 落定了：照 `afterDecision` 那一段走一步。 */
  const landAfterDecision = (want: AfterDecision) => {
    liveAfterRef.current = null;
    if (liveCursorNow() !== want.cursorAt) return;
    const state = liveRef.current;
    /*
      光标停着的那一条还待处理（多选批量没选上它）：它自己就是下一条要审批的，不动。只有它也有了结论才往下跳。
    */
    const here = liveCursor(state);
    if (here !== null && liveSlotStatus(here) === "pending") return;
    const next = liveNextPending(state);
    if (next !== null) {
      runLiveFollowing({ kind: "stepped", delta: next - state.showing, now: Date.now() });
      return;
    }
    if (want.outcome === "adopted") showLiveFormal(want.itemId, want.place);
  };
  /**
   * 一趟「一起采纳」走完 / 停下之后光标去哪：胶囊 ✓✓、live 面板多选 ✓（`wrapLiveDeck` 的 `adoptTogether`）和对话里那张卡上的「连同它依赖的那几条
   * 一起采纳」（`liveCardTogether`）共用这一份。走完照 `afterDecision` 走一步（最后写成的那一条）；**中途停下**跳到停下的那一条——它没写成、
   * 还待处理，就是下一条要审批的（CONTROL 09-28 定）。`cursorAt` 是按下去那一刻光标停在哪：走完 / 停下时作者已经走开了就不跳、不切。
   * `places` 在开跑之前记下：写成之后有的族（结构类）画不出「已应用」，那时队列里那一格就没有落点了。
   */
  const afterTogether = (
    itemIds: readonly string[],
    places: ReadonlyMap<string, LivePlace | null>,
    cursorAt: string | null,
    end: TogetherEnd,
  ) => {
    if (end.stop !== null) {
      liveAfterRef.current = null;
      const state = liveRef.current;
      const stopped = itemIds[end.stop.index];
      const at = state.queue.findIndex((one) => one.itemId === stopped);
      if (liveCursorNow() === cursorAt && at >= 0 && at !== state.showing) {
        runLiveFollowing({ kind: "stepped", delta: at - state.showing, now: Date.now() });
      }
      return;
    }
    const last = end.written[end.written.length - 1];
    if (last !== undefined) afterDecision(last, "adopted", { place: places.get(last) ?? null, cursorAt });
  };
  /**
   * 对话里那张卡上按了「应用」「放弃」（见 `Session.liveCardDecided`）。**规矩一条不另写**（CONTROL 2026-10-11）：预览开着、这一处在这一次的
   * 队列里，就是 `afterDecision`——记下来才跳、没写成不跳、按下去之后作者走开了不跳、一条都不剩时 ✓ 停在正式页面 ✕ 停在光标那一条上；
   * 光标停着的那一条还待处理时不动（作者在卡上处理的不是光标那一条，光标那一条还是下一条要审的——`landAfterDecision` 里那一句）。
   *
   * ~~侧栏卡上的「应用」「放弃」不走这里，不跳~~（`wrapLiveDeck` 那一段原来写着的）——作者 2026-10-11：「现在只有点击live mode上面的✅按钮
   * 才会自动跳转到下一个，而点击对话中的那个卡片上的应用或者拒绝不会自动跳转，行为不一致」。
   *
   * 卡上这几颗按下去**不顺带算一次「点卡」**（`picked`，光标挪到它身上）：每一颗都拦着冒泡（`proposalFaces.tsx` 的 `stopRow`；~~放弃那个
   * 理由框里那一颗是 `RejectNote` 自己的 `stop`~~，理由框作者 2026-10-11 撤了），卡身上那个「在正文上看这一条」收不到这一下。
   * `live-card-decide.test.tsx` 断着这一条。
   */
  const liveCardDecided = (itemId: string, outcome: "adopted" | "rejected") => {
    const state = liveRef.current;
    if (!state.active || !state.queue.some((one) => one.itemId === itemId)) return;
    afterDecision(itemId, outcome);
  };
  /** 对话里那张卡上的「连同它依赖的那几条一起采纳」（见 `Session.liveCardTogether`）：这几条有一条在这一次的队列里才接，走完 / 停下照 `afterTogether`。 */
  const liveCardTogether = (itemIds: readonly string[]) => {
    const state = liveRef.current;
    if (!state.active || !itemIds.some((itemId) => state.queue.some((one) => one.itemId === itemId))) return null;
    const places = new Map(itemIds.map((itemId) => [itemId, liveSlotPlace(itemId)]));
    const cursorAt = liveCursorNow();
    return (end: TogetherEnd) => afterTogether(itemIds, places, cursorAt, end);
  };
  // ~~`roundStillLocating` / `endRoundNow` / `settleRoundEnd`：送「生成完」那一下（`roundEnd`）~~——10-15 拿掉了，见 `noteRoundEnd`。
  /**
   * 切到那一条的正式页面：光标挪到它身上（不在的话，同 `liveJump`）、带作者去它那一处（`landAt`，落点同它亮着时那一处），这一处
   * 不画 diff、不锁（`formalNow`）；正文那一族再把改完之后的那一截选中、滚进视野（`formalLanding`）。
   *
   * 落点先认队列里那一格此刻的（写成之后换成了「已应用」那一份，正文那一族才有改完之后的位置），画不出来的族（结构类）用按 ✓
   * 那一刻记下的。
   */
  const showLiveFormal = (itemId: string, fallback: LivePlace | null) => {
    liveAfterRef.current = null;
    const state = liveRef.current;
    const index = state.queue.findIndex((one) => one.itemId === itemId);
    if (!state.active || index < 0) return;
    const target = state.queue[index].target?.target ?? null;
    const place = target?.place ?? fallback;
    if (place === null) return;
    setLiveFormal({ itemId, place });
    if (state.showing !== index) runLiveFollowing({ kind: "stepped", delta: index - state.showing, now: Date.now() });
    landAt(place);
    const paint = target?.paint;
    if (paint !== undefined && paint.of === "manuscript") {
      setFormalLanding({
        chapterId: paint.span.chapterId,
        start: paint.span.start,
        end: paint.span.start + paint.text.length,
        requestId: ++formalLandingSequenceRef.current,
      });
    }
  };

  /**
   * 往 live 那台状态机里送一件事，再把它交代的动作做掉。
   *
   * **动作只有跳过去这一件。** 收起 overlay、解锁正文不在这里——它们是从状态渲染出来
   * 的，写成动作就会有第二份真相（`liveMode.ts` 的 `LiveEffect` 抬头）。
   *
   * ~~`wake`（到点叫我）L10 起接上了：把 `advance` 算出来的那一刻挂一个计时器，到点送一个 `tick` 回来~~——最短停留作者 2026-10-11
   * 撤了，`wake` / `tick` 跟着没了。`highlight`（同一条又来一次，原地闪一下）还没有画法，留到下一块，不在这里留空壳。
   *
   * **跳到哪儿由 L2 的 `place` 说了算**（L4 起）：上一版这里读的是 `shot.chapterId`，
   * 正文那两类专用；章、节拍那十二类接进来之后，「这一类落在哪一页、要不要选中某个
   * 节拍」只能有一份说法，而那一份在 `liveTarget.ts` 里。
   */
  const runLive = (event: LiveEvent<LiveShot>) => {
    const step = liveReduce(liveRef.current, event);
    liveRef.current = step.state;
    setLive(step.state);
    /*
      退出（胶囊上那一颗；~~或设置里关掉~~，10-15 没有这个开关了）清这一次预览的账：到达、送过的两份清掉（~~计时器
      下面拆~~，2026-10-11 起没有计时器了）。**定位那一份留着**：它是「这条对话此刻还有哪些待处理」的唯一一份清单，下一次
      点卡时要靠它把总数补齐（`restorePending`）。它自己的出口是换对话（整份清）和某一条有了
      结论（`noteProposalSettled` 删那一条）。
    */
    if (event.kind === "exit") {
      liveArrivedRef.current = new Set();
      liveFiredRef.current = new Set();
      // 退出 live：↗ 之前那一处要回去的，退出那几条路（`liveExit` / `clearChangePreview`）先取走了；走到这里还在的（换对话……）不回去。
      returnRef.current = null;
    }
    /*
      **live 自己选中的那一拍，收摊的时候收回去。**

      节拍那几类的落点会选中那一拍（下面 `setBeatId(place.beatId)`）。作者点一下熄掉
      之后，这一拍要是还选着，创作页当场进「节拍模式」——满屏的调范围界面，而作者刚
      做的动作是「不看了」。真浏览器里撞上过：熄掉之后再点侧栏另一条，点不着，被节拍
      模式那一层挡住。

      **只收 live 自己选的那一个**（记在 `liveBeatRef` 里，且现在选着的还是它）：作者
      自己在树上点的那一拍不归这里管，那是他的选择。
    */
    if (liveShowing(step.state) === null && liveBeatRef.current !== null) {
      if (beatId === liveBeatRef.current) setBeatId(null);
      liveBeatRef.current = null;
    }
    for (const effect of step.effects) {
      // ~~`wake`：到点送一个 `tick` 回去~~——最短停留 2026-10-11 撤了，状态机不再约醒来。
      if (effect.kind !== "reveal") continue;
      changePreviewSequenceRef.current += 1;
      setLiveReveal({ itemId: effect.itemId, requestId: changePreviewSequenceRef.current });
      landAt(effect.target.target.place);
    }
  };

  /**
   * 同 `runLive`，光标因此停到了另一条上就请协作历史跟过去（`Session.liveFollow`，作者 2026-10-11）。**只有作者要协作历史跟着的那几路
   * 走这一个**（清单在 `liveFollow` 上）；别的照旧 `runLive`——点卡进来、生成中新到的第一条亮起来（~~生成中自动轮播~~）都不滚。
   *
   * 认的是「光标停着的那一条换没换」（`liveCursor` 的 itemId），不是「这一下有没有 `reveal` 效果」：切到同一处的另一版、走到一处画不出来
   * 的（已拒绝的、结构类已应用的）都是光标换了一条，协作历史都该跟过去；按到头没处可去就不动。
   */
  const [liveFollow, setLiveFollow] = useState<{ itemId: string; requestId: number } | null>(null);
  const liveFollowSequenceRef = useRef(0);
  const runLiveFollowing = (event: LiveEvent<LiveShot>) => {
    const before = liveCursorNow();
    runLive(event);
    const after = liveCursorNow();
    if (after !== null && after !== before) {
      setLiveFollow({ itemId: after, requestId: ++liveFollowSequenceRef.current });
    }
  };

  /*
   * ~~`authorTurn` / `turnOf`：**作者自己换页**（CONTROL 10-13 问「生成中自己换页要不要也算接手」，作者答「算」）——换完之后作者眼前不再是这一页、
   * 这一格了，就送 `navigated`（本轮置 `manual`）~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条」。live 不再把人拽回
   * 提议那一页，这一下没有东西可拦，换页的那几个口子不再问它。
   */

  /**
   * 一条落点 → 状态机吃的那一份（`LiveShot`）。
   *
   * 正文那一族要连当时的整章正文一起切下来（判定层算 `span` 用的就是这一份，草稿
   * 优先）；别的族不画在正文上，没有这一份可切。**只有这一处切**：作者点卡那条路和
   * AI 自己推过来那条路吃的是同一份形状，各切一遍就是两份说法。
   */
  const shotOf = (target: LiveTarget): LiveShot => {
    const paint = target.paint;
    // 合章（EXP-BATCH4 P3）也画在正文上：留下那一章，底是它现在的正文，「后」是合出来那一份（`paint.merged`）。
    const chapterId =
      paint.of === "manuscript"
        ? paint.span.chapterId
        : paint.of === "structure" && paint.merged !== undefined
          ? paint.merged.chapterId
          : null;
    const chapter =
      chapterId === null ? undefined : chaptersRef.current.find((item) => item.id === chapterId);
    return {
      target,
      chapterText:
        chapterId === null ? null : (draftsRef.current[chapterId] ?? chapter?.text ?? ""),
    };
  };

  /**
   * 到达 × 定位对上了的那几条，送进状态机。
   *
   * ~~按到达顺序送，排队顺序因此不依赖面板那一侧的读取顺序。~~ **这句话 2026-09-20 作废**：
   * 送进去的次序根本决定不了队列的次序，因为一条**晚定位**的会晚一步才送（`liveFiredRef`
   * 一条只放行一次，那一条重新放行时前面几条早进去了）。复现过：卡片 `i1 i2 i3`，
   * live 走成 `i2 i3 i1`——作者报的「顺序不一致」就是它。
   *
   * 今天队列的次序由**面板给的名次**（`rank`）说了算，状态机按它插（`insertByRank`）。
   * 到达或定位时只有当前这一条可能刚就绪，无需每次重新扫描所有已到达的卡。
   */
  const fireReadyProposal = (itemId: string) => {
    const card = liveCardsRef.current.get(itemId);
    /*
      还没读到，或者已经有结论了（流过来之后马上就被处理掉的那一条），或者用不上（失败），或者主界面上定位不住：不送。
      定位不住的**不记「送过」**（`return` 在 `add` 前面）：「有 N 处一样」的那一条作者在卡上指了一处、落点有了，面板再报一遍它就接进来。
    */
    if (card === undefined || card.outcome !== null || card.failed || card.shot === null) return;
    if (liveFiredRef.current.has(itemId)) return;
    liveFiredRef.current.add(itemId);
    /*
      **预览没开、AI 提了新的：顺势进入预览，此刻算队列**（CONTROL 2026-09-23）。队列里是这条
      对话此刻全部的待处理——这一条自己也在里面，紧接着的 `proposed` 把它认作这一次的到达，
      自动跳过去。整批进来的旧卡不会自己亮（`streamed: false`）。
    */
    const state = liveRef.current;
    if (state.active && !state.open) enterPreview("ai");
    runLive({
      kind: "proposed",
      itemId,
      target: card.shot,
      derivedFrom: card.derivedFrom,
      rank: card.rank,
      now: Date.now(),
    });
  };

  /** 目录里的一张卡，照状态机要的形状。 */
  const seedOf = (itemId: string): LiveSeed<LiveShot> | null => {
    const card = liveCardsRef.current.get(itemId);
    /*
      失败的那几条不进这一次的队列（作者 2026-09-23：「状态改为失败（而不是待处理）」）。**定位不住的也不进**（作者 2026-09-24 P6）：
      ~~它也占一格，光标走到那儿胶囊上说「在侧栏里看」~~——作者看不懂那句，删了。主界面上画不出来的那一格作者在胶囊上什么也看不到，
      只剩一句解释；不排它，这一句也就不用说了。卡上那一档照 P1（找不到 / 认不出的写「失败」；「有 N 处一样」、拆 / 合对不上的仍是待处理，
      在卡上处理）。
    */
    if (card === undefined || card.failed || card.shot === null) return null;
    return {
      itemId,
      target: card.shot,
      derivedFrom: card.derivedFrom,
      rank: card.rank,
      outcome: card.outcome,
    };
  };

  /**
   * 此刻进入预览会排进队列的那几条：目录里的待处理（失败的、定位不住的 `seedOf` 已经挡掉）。进入预览和 live 面板上那句「待处理 N 条」
   * 读的是这一份（作者 2026-09-23 P4），按下「进入 live mode」之后胶囊上的总数就是面板上说的那个数。
   */
  const previewSeeds = () =>
    [...liveCardsRef.current.keys()].flatMap((itemId) => {
      const seeded = seedOf(itemId);
      return seeded !== null && seeded.outcome === null ? [seeded] : [];
    });
  /**
   * 「待处理 N 条」那个数。目录（`liveCardsRef`）是一份 ref，改它不重画，所以面板每报一次、换对话清一次，这里重数一遍，变了才写。
   */
  const [livePending, setLivePending] = useState(0);
  const [liveOverview, setLiveOverview] = useState<LiveOverview>(NO_OVERVIEW);
  const [liveEnteredBy, setLiveEnteredBy] = useState<"author" | "ai" | null>(null);
  const [liveOrdinals, setLiveOrdinals] = useState<ReadonlyMap<string, number>>(NO_ORDINALS);
  const noteRoundOrdinals = useCallback((ordinals: ReadonlyMap<string, number>) => {
    setLiveOrdinals((held) => (sameOrdinals(held, ordinals) ? held : ordinals));
  }, []);
  const recountLivePending = () => {
    // 按家数（单子 order-fe-reroll-version-deck 第 6 条：一家几版算一行）：同一家的几版只算一条。卡组没报过的那一条自己算一家。
    const count = new Set(previewSeeds().map((seed) => versionRootOfRef.current.get(seed.itemId) ?? seed.itemId)).size;
    setLivePending((seen) => (seen === count ? seen : count));
    const next = overviewOf(liveCardsRef.current, versionRootOfRef.current);
    setLiveOverview((held) => (sameOverview(held, next) ? held : next));
  };

  /**
   * **进入预览：此刻算队列**（作者 2026-09-23：「当每次离开 preview，重新进入时，会计算新的
   * 待处理队列，已经决策的卡片就会消失在队列中了」）。
   *
   * 队列 = 这条对话里面板报上来的全部**待处理**（所有轮次，按卡片次序；`liveCardsRef` 换对话
   * 整份清空，所以不会混进别的对话）。~~外加 `also` 那一张——作者点的是一张已经处理过的卡时，它按本来的次序插进去~~：
   * 作者 2026-09-23「点击已采纳/已放弃的卡片时可以跳转到该卡片，但是不再进入 live mode」，那条路（`openLiveAt`）撤了。（作者 10-29 推翻了那半句：
   * 已处理的卡 ↗ 进 live 看当时的改动——走 `recallChange`，压在光标上面画，**不进队列**，见 `liveMode.ts` 的 `historic`。）
   *
   * ~~`manual`：作者点卡进来的是 `true`（本轮不自动跳，他在自己翻）；AI 提了新的、顺势进来的是 `false`~~——10-15 起没有自动跳，参数拿掉了。
   */
  const enterPreview = (by: "author" | "ai") => {
    // 谁开起来的跟 `entered` 同一拍写（同一批重画）：弹出栏看到「开始预览」那一拍就知道是不是作者点的（`liveEnteredBy`）。
    setLiveEnteredBy(by);
    runLive({ kind: "entered", items: previewSeeds(), now: Date.now() });
    /*
      卡组上翻过的那几家（单子 order-fe-reroll-version-deck 第 6 条：正文里画的是卡组当前翻到的那一版）：进来时那一处照作者翻到的那一版画，不是最新那一版。
      那一版已经有了结论的不画（live 只画待处理的）。
    */
    for (const itemId of Object.values(versionShownRef.current)) {
      const slot = liveRef.current.queue.find((one) => one.versions.includes(itemId));
      const located = liveCardsRef.current.get(itemId);
      if (slot === undefined || slot.itemId === itemId || located === undefined || located.shot === null || located.outcome !== null) continue;
      runLive({ kind: "picked", itemId, target: located.shot, rank: located.rank, now: Date.now() });
    }
  };

  /*
    ~~那一份全局设置换了（作者在两处开关任一处动了手，或者起手那一趟读回来了）——跟着它走（L9）：关掉那一下（`preference`）清空队列，打开时
    重新算、落在第一处上~~——作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用」。设置里那一项、两处开关、
    这个订阅一起拿掉了：老设置文件里带着 `liveModeEnabled: false` 也照样开着（后端不再读它）。
  */
  const [threadPin, setThreadPin] = useState<ThreadPin | null>(null);

  /**
   * ✓ 写成之后正显示「正式页面」的那一条，和那一处在哪（见 `Session.liveFormalPlace`）。光标停在它身上才算数（`formalNow`），
   * 走开就清（下面那个 effect）。
   */
  const [liveFormal, setLiveFormal] = useState<{ itemId: string; place: LivePlace } | null>(null);
  /**
   * 此刻是不是正显示着正式页面：光标还停在那一条上、它还是已采纳、live 还开着。撤销了（回到待处理）就回到普通的预览——
   * 「撤销 = 回到采纳之前」，diff 照待处理的样子画。
   *
   * **另一种：没有光标，而那一条已经不在队里了**（CONTROL 2026-10-12 第 6 条改）。作者在更早一轮的最后一条待处理的上按 ✓：切到它的
   * 正式页面之后，紧跟着的重算把它拿掉（更早一轮处理过的），一条待处理的都不剩，光标不落（`liveMode.ts` 的 `recount`）——屏幕就停在
   * 这一页，章纲 / 卷纲那一篇照旧开着、正文那一截照旧罩着淡黄。作者再挪光标（前进后退、点清单、新的一轮流过来）、退出，或者撤销
   * 让它回到队里，就照常收掉。
   */
  const formalNow =
    liveFormal !== null &&
    live.active &&
    // 正看着一条已处理的卡当时的改动（`historic`）：画的是它，不是正式页面。
    live.historic === null &&
    (liveCursor(live) === null
      ? !live.queue.some((slot) => slot.versions.includes(liveFormal.itemId))
      : liveCursor(live)?.itemId === liveFormal.itemId && liveCursor(live)?.outcome === "adopted");
  const [formalLanding, setFormalLanding] = useState<FormalLanding | null>(null);
  useEffect(() => {
    if (liveFormal === null || formalNow) return;
    setLiveFormal(null);
    // 那一截的选中请求跟着收：正文重挂（换页再回来）时不再回放一次。
    setFormalLanding(null);
  }, [liveFormal, formalNow]);
  const formalLandingSequenceRef = useRef(0);
  /** 正画着的那一条。下面几处只读它，不各自记一份。**正式页面上什么都不画**：那时它是 `null`。 */
  const liveShown = formalNow ? null : liveShowing(live);
  /**
   * 「正在正文上看的那一条」——**从 live 队列算出来的，不是另一份状态**。
   *
   * 形状原样留着（`ChangePreviewTarget`），因为读它的那几处（正文那一块、右栏抬头那条
   * 横幅、页边那张卡）问的还是同一个问题。
   *
   * **只有正文那一族有这一份**：章、节拍那十二类画在树上、不画在正文上，`paint` 不是
   * `manuscript` 这里就是 `null`，正文那一块照旧可编辑（~~该锁它的是 `liveLocked`，不是
   * 这一格~~——打字会让它作废的那几类由 `typingLock` 锁正文，作者 11-01；别的类照旧能写）。
   *
   * 整章改完的样子在这里**现算**：快照里那一章的正文，把 `paint.span` 那一截换成
   * `paint.text`。不另存一份的理由写在 `LiveShot` 上——两份文本就是两份会各自漂的真相。
   */
  const changePreview = useMemo<ChangePreviewTarget | null>(() => {
    if (liveShown === null) return null;
    const { target, chapterText } = liveShown.target;
    const paint = target.paint;
    /*
      合章（EXP-BATCH4 P3）：留下那一章的正文换成合出来那一份（`preview.after.chapters[0].text`，同 `merge_chapters` 写进书里的那一份），底是它现在的正文
      ——别的几章的字连同补的那个换行画成新加的，交界看得出来是两段。~~章与章之间没有「正文里的一个偏移」、正文上什么都不画~~（作者 11-03「按建议派」）。
    */
    if (paint.of === "structure" && paint.merged !== undefined && chapterText !== null) {
      return {
        itemId: target.itemId,
        chapterId: paint.merged.chapterId,
        text: paint.merged.text,
        base: chapterText,
        faint: liveShown.outcome === "adopted",
        requestId: changePreviewSequenceRef.current,
      };
    }
    if (paint.of !== "manuscript" || chapterText === null) return null;
    return {
      itemId: target.itemId,
      chapterId: paint.span.chapterId,
      text: chapterText.slice(0, paint.span.start) + paint.text + chapterText.slice(paint.span.end),
      // 底和拼的那一份是同一份字（见 `ChangePreviewTarget.base`）。
      base: chapterText,
      faint: liveShown.outcome === "adopted",
      requestId: changePreviewSequenceRef.current,
    };
  }, [liveShown]);
  /**
   * 正画着的那一条 L2 目标——章树、节拍行、大纲页那几处拿它算自己要画的影子
   * （`liveShadow.ts`）。`null` = 没在看任何一条。
   *
   * 给的是整份 `LiveTarget` 而不是先在这里算好影子：影子要按「画的是哪一组」算，而
   * 那件事只有渲染那一头知道（章树一卷一组、节拍行一章一组、大纲页又是另一棵）。
   */
  const liveTarget = liveShown === null ? null : liveShown.target.target;
  /**
   * 见 `Session.typingLock`。正式页面上也不锁，不用另问 `formalNow`：那时要么光标那一条已经采纳了、要么没有光标（`formalNow` 那两支），
   * `liveTypingLock` 本来就回 `null`（~~`if (formalNow) return null`~~，刀打下去不红，删了）。
   */
  const typingLock = useMemo<TypingLock | null>(() => {
    const lock = liveTypingLock(live, (shot) => shot.target.typingVoids);
    return lock === null
      ? null
      : { kind: lock.target.target.kind, chapterIds: lock.chapterIds, outlineChapterIds: lock.target.target.outlineVoids ?? [] };
  }, [live]);
  /**
   * **屏幕上同时画着的那几层**：本轮已经走过的那几处（浅）+ 正看着的这一处（正常）。
   *
   * 作者 2026-09-20：「应该保持前 T-1 个 step 和最新的 T step 同时显示，前面的 T-1 个
   * step 可以是颜色非常浅的 diff，最后一个 step 是正常的 diff 显示。」
   *
   * **次序就是队列的次序**——也就是卡片从上往下那一份（`LiveQueued.rank`）。这一层不另排：
   * 浅影的排布和卡片的排布必须是同一份，理由和队列那一段一字不差。
   *
   * **当前这一条就摆在它自己那一格上，不挪到末尾。** 头一版把它挪到末尾，为的是让它的
   * 记号盖住浅影（「后写的赢」）——那一版当场红在「按上一处退回去看」上：作者往回翻一处，
   * 层的次序就成了 `i2 i1`，而卡片是 `i1 i2`。**谁盖住谁**改由 `liveShadow.ts` 那一头按
   * `faint` 判（浅的不许盖住正常的），和次序无关。
   *
   * 给的仍是整份 `LiveTarget`，不在这里算影子：影子要按「画的是哪一组」算，而那件事只有
   * 渲染那一头知道（章树一卷一组、节拍行一章一组、大纲页又是另一棵）。
   */
  const liveLayers = useMemo<readonly LiveLayer[]>(() => {
    // 正看着一条已处理的卡当时的改动（`historic`，作者 10-29）：只画它这一层，本轮走过的浅影不画——它不在这一次要批阅的那一队里。已采纳的画淡一档，同队里那一份。
    if (live.historic !== null) return [{ target: live.historic.target.target, faint: live.historic.outcome === "adopted" }];
    // 正式页面：不带预览 diff 的样子，前面几处的浅影也不画（作者要看的是「改完之后真的那一处」）。
    if (formalNow) return [];
    const shown = liveShowing(live);
    const trail = new Set<unknown>(liveTrail(live));
    return live.queue.flatMap((one) => {
      if (one.target === null) return [];
      /*
        正看着的这一处：待处理的画正常；**已应用的画淡一档**（作者 2026-09-23：「在第 i 个的
        位置显示背景更淡的 diff，表示已被应用」）——画的是它自己记下的前后两版。
      */
      if (one === shown) return [{ target: one.target.target, faint: liveFaint(live) }];
      return trail.has(one) ? [{ target: one.target.target, faint: true }] : [];
    });
  }, [live, formalNow]);
  const liveNav = useMemo(() => {
    const position = livePosition(live);
    return position === null
      ? null
      : { ...position, unseen: liveUnseenCount(live), note: liveNote(live), done: liveAllHandled(live), status: liveCursorStatus(live) };
  }, [live]);
  /*
    live 面板那张紧凑列表（作者 2026-09-23 P4）。**和胶囊同一个条件**（`liveActive` 且有 `liveNav`）才有；一格一行，状态走
    `liveSlotStatus`（胶囊上那一句也读它），当前那一格就是胶囊停着的那一格（`showing`）。标题、类别从目录里取（面板报上来的）。
  */
  const liveProgress = useMemo<readonly LiveProgressRow[] | null>(() => {
    if (!live.active || livePosition(live) === null) return null;
    return live.queue.map((slot, index) => ({
      itemId: slot.itemId,
      status: liveSlotStatus(slot),
      face: liveCardsRef.current.get(slot.itemId)?.face ?? null,
      current: index === live.showing,
      versions: slot.versions.length,
      // 落在哪一章在下面 `liveProgressShown` 里补（要查 `planWork`）。
      section: null,
    }));
  }, [live]);
  /**
   * 面板登记上来的批阅入口（`LiveDeckSlot`），按条目 id。胶囊取光标停着的那一条。
   *
   * 卡每渲染一次就登记一次（手里的闭包跟着面板的状态走），所以**只在「能做的事」变了的时候**
   * 让会话重画（`liveDeckShapeRef` 记着上一次的样子）；卸下那一下推迟一拍再看——同一次提交里
   * 紧跟着就会重新登记，当场重画就是一个转不停的圈。
   *
   * **登记那一下也推迟一拍再看**（2026-09-24）。~~登记当场 settle~~：一次提交里 React 先把所有面板的旧登记卸掉、再按树序
   * 一个个登记，兜底那一份（`LiveDeckHost`）排在卡前面——它登记的那一刻，同一条卡上那一份已经卸了、还没回来，当场 settle
   * 看到的是「只剩兜底」，记成一次变化；卡紧跟着回来又是一次。那时候这两次只是让会话白重画两遍；胶囊跟上登记之后（`liveDeck`
   * 进了 `value` 的依赖表）每重画一遍，各处面板重登记一遍、又报两次，就是转不停的圈。推迟到这一次提交整个做完再看，看到的
   * 就是登完的样子。
   */
  /*
    **同一条可以有两份登记，卡上那一份优先**（CONTROL 2026-09-23 返修 R1）。

    ~~一条一份，谁最后登记算谁的~~：登记挂在卡上，卡没画出来（那一轮切到了「过程」页签，回复连同
    卡一起卸掉）胶囊停在它身上就一颗按钮都没有。所以预览开着时另挂一个不画东西的面板，把这条对话
    的每一条都登记一遍当兜底（`fallback`，见 `LiveDeckHost`）。卡在的时候仍用卡那一份：作者按了
    胶囊上的「应用」，转圈、落盘之后那句话都该出在他看得见的那张卡上，而不是出在一个不画的面板里。
  */
  const liveDecksRef = useRef(new Map<string, { handle: LiveDeckHandle; fallback: boolean }[]>());
  const liveDeckShapeRef = useRef(new Map<string, string>());
  /** 哪几条正在落定（采纳 / 放弃）：做这件事的那个面板报上来的（`noteLiveSettling`）。见 `noteLocated` 里那一段。 */
  const liveSettlingRef = useRef(new Map<string, "adopt" | "reject">());
  /** 见 `Session.liveApplying`。 */
  const [liveApplying, setLiveApplying] = useState<{ done: number; total: number } | null>(null);
  /** 见 `Session.liveBatchNote`。 */
  const [liveBatchNote, setLiveBatchNote] = useState<string | null>(null);
  const [liveDeckVersion, setLiveDeckVersion] = useState(0);
  const liveDeckOf = (itemId: string) => {
    const entries = liveDecksRef.current.get(itemId) ?? [];
    return entries.find((entry) => !entry.fallback) ?? entries[0] ?? null;
  };
  const settleLiveDeck = useCallback((itemId: string) => {
    const entries = liveDecksRef.current.get(itemId) ?? [];
    const chosen = entries.find((entry) => !entry.fallback) ?? entries[0] ?? null;
    const shape =
      chosen === null
        ? null
        : [
            chosen.fallback,
            chosen.handle.busy,
            chosen.handle.working,
            chosen.handle.adopt !== null,
            chosen.handle.unsaved,
            chosen.handle.targetLocked,
            chosen.handle.lockedTitle,
            chosen.handle.reject !== null,
            chosen.handle.revise !== null,
            chosen.handle.undo !== null,
          ].join("|");
    if ((liveDeckShapeRef.current.get(itemId) ?? null) === shape) return;
    if (shape === null) liveDeckShapeRef.current.delete(itemId);
    else liveDeckShapeRef.current.set(itemId, shape);
    setLiveDeckVersion((seen) => seen + 1);
  }, []);
  const registerLiveDeck = useCallback(
    (handle: LiveDeckHandle, fallback = false) => {
      const entry = { handle, fallback };
      liveDecksRef.current.set(handle.itemId, [
        ...(liveDecksRef.current.get(handle.itemId) ?? []),
        entry,
      ]);
      queueMicrotask(() => settleLiveDeck(handle.itemId));
      return () => {
        const rest = (liveDecksRef.current.get(handle.itemId) ?? []).filter((one) => one !== entry);
        if (rest.length === 0) liveDecksRef.current.delete(handle.itemId);
        else liveDecksRef.current.set(handle.itemId, rest);
        queueMicrotask(() => settleLiveDeck(handle.itemId));
      };
    },
    [settleLiveDeck],
  );
  const liveCursorId = liveCursor(live)?.itemId ?? null;
  /*
    **按下去那一刻再去登记表里取**，不是拿会话上一次画的时候那一份。卡卸掉（那一轮切到「过程」）
    到会话重画之间有一拍，这一拍里胶囊手上还是那张已经卸掉的卡登记的入口；按下去，采纳在一个不在了的
    面板里开了头——写进了作品，记账那一步却永远等不到（它的 state 已经没人收）。jsdom 里点得进这一拍
    （返修 R1 的测试就是这么撞上的）；真浏览器里人手点不进，但一个不该存在的窗口不靠手慢来守。

    **胶囊上摆哪几颗，跟着登记表走**：光标换了、或者登记表里「能做的事」变了（`liveDeckVersion`）就重算，并且它是下面 `value`
    那张依赖表里的一项。~~`void liveDeckVersion`，只让会话重画时顺手重算这一句~~——会话是重画了，可 `value` 的依赖表里没有它，
    各处拿到的还是上一份 `value`：胶囊停着的那一条的登记**晚于进入预览那一拍**到（卡折在合成卡里、进入之后那一行才自己展开；
    或者那一轮切到了「过程」，只有进入之后才挂上的兜底登记），胶囊就一直是进入那一拍的空手，直到别的什么变了（前进后退一处）才
    跟上。作者 2026-09-24：「第一次进入livemode的时候，第一条的胶囊上经常没有决策按钮」。
  */
  /** 登记表里某一条那一份，包成「按下去那一刻再去登记表里取」的样子（理由见上面）。胶囊和 live 面板多选共用。 */
  const wrapLiveDeck = (shown: LiveDeckHandle): LiveDeckHandle => ({
    itemId: shown.itemId,
    busy: shown.busy,
    working: shown.working,
    unsaved: shown.unsaved,
    targetLocked: shown.targetLocked,
    lockedTitle: shown.lockedTitle,
    // 原文已变那一条「应用」就是卡上那颗「覆盖应用」时卡上那一句：提议列表那一行的「应用」悬停说它（`ProposalBar` 的 `RowActions`）。~~不抄这一格~~——那一句永远不出
    // （第 4 批报告第九节，单子 order-fix-1127-be 第 1 条）。
    needsAuthor: shown.needsAuthor,
    /*
      胶囊 / 面板上的 ✓ ✕：记下之后跳到下一条待处理的，一条都不剩才停下（作者 2026-09-27，`afterDecision`）。~~写成之后切到它的正式页面
      （作者 2026-09-26，`wantLiveFormal`）~~——那一下现在只在没有下一条时发生。~~侧栏卡上的「应用」「放弃」不走这里，不跳。~~——作者
      2026-10-11 要它们一致（「点击对话中的那个卡片上的应用或者拒绝不会自动跳转，行为不一致」）：卡上那几颗不经过这里（卡不从登记表取），
      走 `liveCardDecided`，落到同一个 `afterDecision`。
    */
    adopt:
      shown.adopt === null
        ? null
        : () => {
            afterDecision(shown.itemId, "adopted");
            liveDeckOf(shown.itemId)?.handle.adopt?.();
          },
    reject:
      shown.reject === null
        ? null
        : () => {
            afterDecision(shown.itemId, "rejected");
            liveDeckOf(shown.itemId)?.handle.reject?.();
          },
    revise: shown.revise === null ? null : (text) => liveDeckOf(shown.itemId)?.handle.revise?.(text),
    undo: shown.undo === null ? null : () => liveDeckOf(shown.itemId)?.handle.undo?.(),
    /*
      多选批量 ✓、胶囊 ✓✓：走完之后跳到下一条待处理的，一条都不剩才停在**最后一条写成的**那一条的正式页面（作者 2026-09-27，
      `afterDecision`）。**中途停下**时跳到**停下的那一条**：它没写成、还待处理，就是下一条要审批的——显示它的预览，停下那一句（面板上
      / 胶囊下面）照旧摆着（CONTROL 09-28 定）。~~中途停下时不跳，照旧切到最后写成的那一条的正式页面~~（~~走完 / 停下都切过去~~，作者：
      「最近审批确认的这个条目」）——那样作者看着的是已经写好的那一条，要审的那一条还得自己去找。
      落点在开跑之前记下：写成之后有的族（结构类）画不出「已应用」，那时队列里那一格就没有落点了。
    */
    adoptTogether:
      shown.adoptTogether === null
        ? null
        : (itemIds, onEnd) => {
            const places = new Map(itemIds.map((itemId) => [itemId, liveSlotPlace(itemId)]));
            // 按下去那一刻光标停在哪：批量走完 / 停下时作者已经走开了就不跳、不切（见 `afterDecision`）。
            const cursorAt = liveCursor(liveRef.current)?.itemId ?? null;
            // 此刻登记着的那一只（同 ✓ ✕）；没有就什么都不做——「正在应用」那一行不能起了头又没人收。
            const run = liveDeckOf(shown.itemId)?.handle.adoptTogether ?? null;
            if (run === null) return;
            // 胶囊下面「正在应用 0 / n」起跑；上一趟留下的那一句收掉（作者 2026-09-28）。
            setLiveBatchNote(null);
            setLiveApplying({ done: 0, total: itemIds.length });
            const onStep = (written: number) => setLiveApplying({ done: written, total: itemIds.length });
            run(itemIds, (end) => {
              setLiveApplying(null);
              afterTogether(itemIds, places, cursorAt, end);
              onEnd(end);
            }, onStep);
          },
  });
  const liveDeck = useMemo<LiveDeckHandle | null>(() => {
    const shown = liveCursorId === null ? null : (liveDeckOf(liveCursorId)?.handle ?? null);
    return shown === null ? null : wrapLiveDeck(shown);
    // `liveDeckOf` 只读 ref（登记表），每次渲染一份新的；登记表变没变由 `liveDeckVersion` 说。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveCursorId, liveDeckVersion]);
  /** 见 `Session.aiAdopting`：还没走完的那几次全自动替身拍板（放弃 `rejectForAi`）。 */
  const [aiAdoptingCount, setAiAdoptingCount] = useState(0);
  /** 替身拍板一次一次排着做：同一个面板同一时刻只做一件。 */
  const aiQueueRef = useRef<Promise<void>>(Promise.resolve());
  /** 见 `Session.decideForAuto`。排在同一条队上；做的时候兜底面板挂着（`aiAdopting`），卡没画出来的那几条也有人登记。 */
  const decideForAuto = useCallback((decisions: readonly AutoDecision[], cancelled: () => boolean): Promise<AutoTally> => {
    if (decisions.length === 0) return Promise.resolve(NO_TALLY);
    setAiAdoptingCount((count) => count + 1);
    // 替身拍的里头有后端已经采纳了的（名单里的类）：先记成已采纳（`adoptedAhead`），再把新的书接进来，再照剩下的那几条去按（按的那几条判的是后端写过之后那一份）。
    // 接完书叫一声「做了决定」：挂着的几张卡跟着重读清单（替身那一步不经过工具结果，`activity` 不涨——不叫，卡一直是叠出来的那一份，没有采纳记录、撤不回）。
    const ahead = decisions.flatMap((one) => (one.result?.adopted === true ? [one.itemId] : []));
    noteAdoptedAhead(ahead);
    const landed = ahead.length > 0
      ? landRemoteWorkRef.current("ai", settledMarksRef.current).then(() => setChangeDecisionCount((seen) => seen + 1))
      : Promise.resolve();
    const settled = aiQueueRef.current.then(() => landed).then(() =>
      settleAutoDecisions(
        decisions,
        {
          deckOf: (itemId) => liveDeckOf(itemId)?.handle ?? null,
          sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
          now: () => Date.now(),
        },
        cancelled,
      ),
    );
    aiQueueRef.current = settled
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => setAiAdoptingCount((count) => count - 1));
    return settled.catch(() => ({ ...NO_TALLY, other: decisions.length }));
    // 同上：`liveDeckOf` 只读 ref。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** 正看着的这一处有几版、画的是第几版（L7）。只有一版时是 `null`，胶囊上不摆那一格。 */
  const liveVersionNav = useMemo(() => liveVersions(live), [live]);
  const [pendingAsk, setPendingAsk] = useState<PendingAskTarget | null>(null);
  /** 每一句拟好的话是替哪一条提议拟的（`requestId` → `derivedFromItemId`）。`notePendingAskDone` 拿它找是谁在等。 */
  const askForRef = useRef(new Map<number, string | null>());
  /** 等着某一条「继续抽卡」（~~重新抽卡~~）那一轮结局的人（`waitForAsk`），按条目 id，先来先兑现。 */
  const askWaitersRef = useRef(new Map<string, ((outcome: AskOutcome) => void)[]>());
  /** 版本卡组：每一家翻到哪一版（`versionShown`）、哪一版是哪一家的（卡组报上来，`noteVersionFamily`）、正在生成的那几页（`versionDrawings`）。 */
  const [versionShown, setVersionShown] = useState<Readonly<Record<string, string>>>({});
  /** 同一份的同步那一份：进入预览那一下（`enterPreview`）读它，不等下一次渲染。 */
  const versionShownRef = useRef(versionShown);
  versionShownRef.current = versionShown;
  const versionRootOfRef = useRef(new Map<string, string>());
  const [versionDrawings, setVersionDrawings] = useState<Readonly<Record<string, VersionDrawing>>>({});
  const [sentContext, setSentContext] = useState<
    Record<string, { chapterId: string | null; entries: Record<string, string> }>
  >({});
  const pendingAskSequenceRef = useRef(0);
  const [collabActivity, setCollabActivity] = useState(0);
  const [changeDecisionCount, setChangeDecisionCount] = useState(0);
  const [cardOrder, setCardOrder] = useState<ReadonlyMap<string, number>>(() => new Map());
  /** 一轮的卡报上来：先后没变就不换那一份（换了会让每个清单面板重排、重报一遍）。 */
  const noteCardOrder = useCallback((itemIds: readonly string[]) => {
    setCardOrder((held) => {
      if (itemIds.every((id, at) => held.get(id) === at)) return held;
      const next = new Map(held);
      itemIds.forEach((id, at) => next.set(id, at));
      return next;
    });
  }, []);
  const [collabRevealToken, setCollabRevealToken] = useState(0);
  const liveThreadRef = useRef<string | null>(null);
  /**
   * 每条对话最新那一轮在后端叫什么（`noteLatestRound`，`CollabThread` 报）。按对话记、不在换对话时清：新对话第一句时这一份比「钉上」
   * 先到（见下面换对话那一段的草稿那一支），按对话查就不怕谁先谁后。
   */
  const liveLatestRoundRef = useRef(new Map<string, string | null>());
  /**
   * **重算这一次的队列**（作者 2026-10-12，`liveMode.ts` 的 `recount`）：把目录里每一条此刻的结论、属于哪一轮，连同这条对话最新那一轮，
   * 一起交给状态机。什么时候送：面板报上来一条（结论变了、撤销回到待处理、读到新的）、最新那一轮换了（新的一轮开始、它的第一条提议
   * 落了库）、一轮回答结束。没变的话状态机原样返回，不重画。
   *
   * 失败的那几条落点按 `null` 给（同 `seedOf`）：它们回到待处理也不放回队列。
   */
  const recountLive = () => {
    const items = [...liveCardsRef.current].map(([itemId, card]) => ({
      itemId,
      target: card.failed ? null : card.shot,
      derivedFrom: card.derivedFrom,
      rank: card.rank,
      outcome: card.outcome,
      round: card.round,
    }));
    const thread = liveThreadRef.current;
    const latestRound = thread === null ? null : (liveLatestRoundRef.current.get(thread) ?? null);
    runLive({ kind: "recount", items, latestRound, now: Date.now() });
  };
  // 面板在 passive effect 上报定位；父级若也用 passive，会在子级报告之后误清新缓存。
  useLayoutEffect(() => {
    const id = threadPin?.threadId ?? null;
    if (id === liveThreadRef.current) return;
    /*
      **钉上的就是正在说的那一枚草稿：同一条对话刚建起来，不是换了一条**，什么都不清。~~新对话发第一句时 `onRoundStart` 先到（这一轮记成
      「在生成」），紧跟着 `onComposerSend` 才把草稿钉上（`pinThreadIfUnpinned`）——照换对话那样整套重置的话，这一轮的「在生成」被
      `exit` 清掉：新对话第一轮胶囊上不说「轮播中」、生成完也不跳回第一条（作者 2026-10-11 那一句；jsdom 整链复现过，
      `VariantAWrite.test.tsx`「生成完跳回第一条待处理的（整条链）」）~~——作者 2026-10-15：「live mode不自动跳转」，`onRoundStart` 和「在生成」
      随轮播拆了，那个理由没了；照旧不清：同一条对话刚建起来，不是换了一条，没有要清的账。草稿那一份钉上之后照旧在（`setDraftThread` 不清它）。
    */
    if (liveThreadRef.current === null && id !== null && id === draftThread?.threadId) {
      liveThreadRef.current = id;
      return;
    }
    liveThreadRef.current = id;
    liveCardsRef.current.clear();
    lastReportedList.current = null;
    recountLivePending();
    liveArrivedRef.current.clear();
    liveFiredRef.current.clear();
    /*
      换了一条对话：上一条的预览收掉，这一条从空队列开始——**不把它的历史待处理自动补进来**
      （首次打开 / 换对话不自动跳，CONTROL 2026-09-23 第 5 条）。作者点这一条里的任意一张卡，
      才整批进导航。预览重新开起来（~~偏好开着就~~：10-15 起一直开着），这条对话里新到的第一条照旧亮起来（光标空着，`lightFirst`）。
    */
    runLive({ kind: "exit", now: Date.now() });
    runLive({ kind: "enable", now: Date.now() });
    // 只按对话身份重置；runLive 读取 refs。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadPin?.threadId]);
  // 这几个要身份稳定：~~`CollabTab` 开页 mint 那一条的 effect 把 `pinThreadIfUnpinned` 写在依赖里~~
  // ——开页那个 effect ⑤-3d 没了（开页不钉任何一条）。身份稳定照旧留着：这两个都从协作那一格的回调里
  // 调，哪天有人把它写进某个依赖数组，稳定身份是那时候不出事的前提。
  const pinThread = useCallback((pin: ThreadPin | null) => setThreadPin(pin), []);
  // 「一次都还没钉才钉」。~~比 `chapterId`：这一章还没钉才钉~~——钉子 2026-09-16 起不带章了。
  // ⑤-3d：调它的是「第一句真的发出去了」那一刻。已经钉了就不盖——在一条已经建起来的对话里发话，
  // 走的是同一个口子。
  const pinThreadIfUnpinned = useCallback(
    (pin: ThreadPin) => setThreadPin((held) => held ?? pin),
    [],
  );
  // 还没建起来的那条新对话（⑤-3d）。住在这一层的理由写在 `draftThread` 那一段上：它得活过换页。
  const [draftThread, setDraftThreadState] = useState<ThreadPin | null>(null);
  const setDraftThread = useCallback((pin: ThreadPin) => setDraftThreadState(pin), []);
  const setDraftThreadIfAbsent = useCallback(
    (pin: ThreadPin) => setDraftThreadState((held) => held ?? pin),
    [],
  );
  const requestCollabReveal = useCallback(
    () => setCollabRevealToken((seen) => seen + 1),
    [],
  );
  const [selection, setSelection] = useState<ManuscriptSelection | null>(null);
  const [selectionRequest, setSelectionRequest] = useState<
    { kind: "dismiss" | "reveal"; requestId: number } | null
  >(null);
  const selectionRequestSequenceRef = useRef(0);
  const requestSelection = useCallback((kind: "dismiss" | "reveal") => {
    if (kind === "dismiss") setSelection(null);
    setSelectionRequest({ kind, requestId: ++selectionRequestSequenceRef.current });
  }, []);
  const [paragraph, setParagraph] = useState<number | null>(1);
  const [planPane, setPlanPane] = useState<PlanPane>("tree");
  /** 作者指过的那条线。交出去之前要过一遍「它还在不在」，见下面 `lineId`。 */
  const [pickedLineId, setLineId] = useState<string | null>(initial.lineId);
  const [nodeId, setNodeId] = useState<string | null>(initial.nodeId);
  /**
   * 新建的节点 → 建它之前选中的那一个。`insertPlanNode` 写，planNodes 那一槽的 `restore` 读：
   * 那一笔没存住、回滚把新节点撤掉时，选中顺着它回到原处。
   */
  const selectionBeforeInsertRef = useRef(new Map<string, string | null>());
  const [worldPane, setWorldPane] = useState<WorldPane>("setting");
  const [settingView, setSettingView] = useState<SettingView>("concept");
  const [relationId, setRelationId] = useState<string | null>(initial.relationId);
  const [cardCategoryId, setCardCategoryId] = useState<string | null>(null);
  // 卡上分类那一格底下挂着的那一句（`Session.heldCategoryChange`）。
  const [heldCategoryChange, holdCategoryChange] = useState<HeldCategoryChange | null>(null);
  const [conceptId, setConceptId] = useState<string | null>(initial.conceptId);
  const [materialId, setMaterialId] = useState<string | null>(initial.materialId);
  /*
    交出去的「选一张卡 / 一条关系 / 一份资料」（清单里点一张、↗ 落到那一张……）。身份稳（`useCallback`），同原来交出去的那个 state setter。~~先报一声「这一下是要开那一页」
    （`tabs/lastGesture.ts`：那一页已经开着就贴着点的那一处弹小列表，作者 11-19 D 第 2 条）~~——作者 11-21 拆了那张小列表（单子 order-copies-active「补 2」）：开着就由标签页
    那一层直接摆到最前，不用报。
  */
  const openConcept = useCallback((id: string) => {
    setConceptId(id);
  }, []);
  const openMaterial = useCallback((id: string) => {
    setMaterialId(id);
  }, []);
  const openRelation = useCallback((id: string | null) => {
    setRelationId(id);
  }, []);
  // `undefined` — still following 此刻 — is not the same as `null`, which is a
  // moment the author can genuinely be looking at (初始). Hence the third state
  // rather than seeding this with 此刻 once at mount and letting it go stale.
  const [worldTimeOverride, setWorldTimeOverride] = useState<
    string | null | undefined
  >(undefined);
  const [timeOverride, setTimeOverride] = useState<string | null>(null);
  const [contextOverrides, setContextOverrides] = useState<
    Record<string, ContextOverride>
  >({});
  const [contextAdditions, setContextAdditions] = useState<ContextAddition[]>(
    [],
  );
  /** ~~`useState(false)`~~：历史是一页（作者 11-15），开着就是眼前那一页。 */
  const versionsOpen = detour === "history";
  const setVersionsOpen = useCallback((open: boolean) => {
    setDetour((held) => (open ? "history" : held === "history" ? null : held));
  }, []);
  /**
   * 设置页要落到哪一类（`SettingsRequest`）。~~`settingsCategory` 一格：设置框开在哪一栏~~——设置是一页（作者 11-15）：`setSettingsCategory(类)` = 换到
   * 设置页、落到那一类（来一个新号，设置页落一次）；`setSettingsCategory(null)` = 眼前是设置页就回到原来那一页。live 那几处（落到写作守则、落到别处、
   * 退出 live）照旧调它，意思跟着换。
   */
  const [settingsRequest, setSettingsRequest] = useState<SettingsRequest | null>(null);
  const settingsCategory = detour === "settings" ? (settingsRequest?.category ?? "model") : null;
  const setSettingsCategory = useCallback((category: SettingsCategoryId | null, landing: SettingsLanding | null = null) => {
    if (category === null) {
      setDetour((held) => (held === "settings" ? null : held));
      return;
    }
    setDetour("settings");
    setSettingsRequest((held) => ({ category, landing, requestId: (held?.requestId ?? 0) + 1 }));
  }, []);
  const setPage = useCallback(
    (next: Page) => {
      if (next === "history" || next === "settings" || next === "debug") {
        noteLeaving(next);
        setDetour(next);
      } else setSurface(next);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `noteLeaving` 读的都是 ref
    [setSurface],
  );
  /** 图标栏点一页回去（`resumePage`）：同 `setPage`；回创作页、还是离开时那一章，正文滚回离开时的位置。 */
  const resumePage = useCallback(
    (next: Page) => {
      setPage(next);
      const left = leftWriteRef.current;
      if (next !== "write" || left === null || left.chapterId !== chapterIdNowRef.current) return;
      setManuscriptRestore((held) => ({ chapterId: left.chapterId, top: left.top, requestId: (held?.requestId ?? 0) + 1 }));
    },
    [setPage],
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [nodes, setNodesState] = useState<PlanNode[]>(() =>
    (initialNodes ?? work.nodes).map(copyPlanNode),
  );
  const nodesRef = useRef(nodes);
  const [timeNodes, setTimeNodesState] = useState<TimeNode[]>(() =>
    work.timeNodes.map((node) => ({ ...node })),
  );
  const timeNodesRef = useRef(timeNodes);
  const [concepts, setConceptsState] = useState<Concept[]>(() =>
    work.concepts.map((card) => ({ ...card, snapshots: { ...card.snapshots } })),
  );
  const conceptsRef = useRef(concepts);
  const [relations, setRelationsState] = useState<Relation[]>(() =>
    work.relations.map((card) => ({ ...card, snapshots: { ...card.snapshots } })),
  );
  const relationsRef = useRef(relations);
  /**
   * 设定卡的分类清单（作者 10-06，`spec-card-categories.md`）。**前端不自己维护**：后端在建卡、换分类、删卡的同一个事务里自动加 / 删，
   * 这一份只是读回来的那一份（`refreshCardCategories`）。改名、删、挪、改模板时先乐观地改一下（屏幕跟手），落定后照样整份读回来。
   */
  const [cardCategories, setCardCategoriesState] = useState<CardCategory[]>(() =>
    (work.cardCategories ?? []).map((one) => ({ ...one })),
  );
  const cardCategoriesRef = useRef(cardCategories);
  const setCardCategories = (next: CardCategory[]) => {
    cardCategoriesRef.current = next;
    setCardCategoriesState(next);
  };
  /**
   * 分类那几格（名字、模板、说明）书里存着的是什么（BASECHECK 的底稿从这里取）：分类不在写入链的槽里，那几笔写入的 `confirm` 不推进它（`held => held`），
   * 所以单记一份——从后端读回来、而且认了那一份时（`categoriesRead`）整份换；某一笔存上了（`BaseCheck.saved`）、撞上 409 时（`adopt`）改那一格。
   */
  const confirmedCategoriesRef = useRef(
    new Map((work.cardCategories ?? []).map((one) => [one.id, { name: one.name, template: one.template, description: one.description }])),
  );
  const categoriesRead = (list: readonly CardCategory[]) => {
    confirmedCategoriesRef.current = new Map(
      list.map((one) => [one.id, { name: one.name, template: one.template, description: one.description }]),
    );
  };
  /** 一个分类的几格带底稿（BASECHECK）。已确认值在 `confirmedCategoriesRef`，不在卡片那一槽里：槽原样交回。 */
  const categoryBase = <M,>(id: string, keys: (merged: M) => readonly string[], label: string): BaseCheck<CardState, M> => ({
    cell: `cardCategory:${id}`,
    label,
    base: (_held, merged) => {
      const row = confirmedCategoriesRef.current.get(id) as Record<string, unknown> | undefined;
      return row === undefined ? {} : Object.fromEntries(keys(merged).map((key) => [key, row[key]]));
    },
    adopt: (held, current) => {
      const row = confirmedCategoriesRef.current.get(id);
      if (row !== undefined) confirmedCategoriesRef.current.set(id, { ...row, ...(current as Partial<typeof row>) });
      return held;
    },
    show: (current) =>
      setCardCategoriesAhead(cardCategoriesRef.current.map((one) => (one.id === id ? { ...one, ...(current as Partial<CardCategory>) } : one))),
    saved: (merged) => {
      const row = confirmedCategoriesRef.current.get(id);
      const sent = merged as Partial<CardCategory> | undefined;
      if (row === undefined || sent === undefined) return;
      confirmedCategoriesRef.current.set(id, {
        name: sent.name ?? row.name,
        template: sent.template ?? row.template,
        description: sent.description ?? row.description,
      });
    },
  });
  /**
   * 整份分类清单从后端读回来。一串写入挨着落定时只要最后那一次的结果：每一次读都记一个号，回来时号不是最新的就扔掉（先发的那一次
   * 可能后回来）。读的是 `GET /card-categories`（只回这一份清单；~~读整本 `GET /work` 只取一格~~，真书 160 万字）——不走 `fetchWork`：
   * 那一个会顺手记下包的代次，这里只是看一眼清单，不该替写入链认一个新包。读不到就不动（屏幕上留着乐观改过的那一份，下一次写入落定再读）。
   */
  const categoryReadRef = useRef(0);
  /**
   * 分类那几样写入（`categoryWrite`）还有几笔没落定：入链 +1，落定（成了、失败、抛了、epoch 对不上没发，写入链的 `settled`）-1。
   *
   * 不为 0 时读回来的一律不认——它答的时候后面那几笔还没落库，读到的是它们之前那一份，认了屏幕就翻回去。号挡不住这一种：10-10 门槛里
   * `category-drag.spec` 又多发一笔，是上一次 PUT 的回包晚到、晚过作者下一次 ↑（乐观改已经作废过号了），它落定时**才发**的那一次读回来
   * 拿的是新号，赶在这一次 PUT 落库之前读到挪之前那一份。不认不会丢东西：还没落定的那几笔各自落定时都会再读一次，最后那一笔读的时候
   * 这里是 0，读到的是全落定之后那一份。
   */
  const categoryUnsettledRef = useRef(0);
  const refreshCardCategories = () => {
    const ticket = (categoryReadRef.current += 1);
    void fetchCardCategories().then((loaded) => {
      if (loaded === null || ticket !== categoryReadRef.current || categoryUnsettledRef.current > 0) return;
      categoriesRead(loaded);
      setCardCategories(loaded.map((one) => ({ ...one })));
    });
  };
  /*
    乐观地改清单（改名、改模板、删、挪）：**先作废还在路上的那一次读回来**——它是这一下之前问的，回来时会把这一下盖回去（同下面换一整本
    那一处）。10-07 门槛里 `category-drag.spec` 满负载偶发红：键盘 ↑ 挪了一格、这一次的 PUT 还没回来，上一次 PUT 之后那一下读回来先到，
    屏幕上的先后翻回挪之前，作者这时再按 ↑ 算的是翻回去的那一份，多发了一笔。这一下自己的读回来在它的写入落定之后才发，拿新号，照常认。
  */
  const setCardCategoriesAhead = (next: CardCategory[]) => {
    categoryReadRef.current += 1;
    setCardCategories(next);
  };
  const [materials, setMaterialsState] = useState<Material[]>(() =>
    work.materials.map((item) => ({ ...item })),
  );
  const materialsRef = useRef(materials);
  /**
   * 显式锁（作者 10-21「锁定」）：同 `GET /work` 的 `locks`，只放作者点上的那几把，有效锁照它现算（`locks.ts`）。只整份换：点一下之后
   * 后端回的是这一下之后的全部显式锁（层次多选那一套是后端算的，`toggleLock`）。
   */
  const [locks, setLocksState] = useState<LockRef[]>(() => work.locks.map((ref) => ({ ...ref })));
  const locksRef = useRef(locks);
  /**
   * 点了、还没落定的那几把：键是 `lockKey`，值是点完那一个该显示成锁上还是没锁。**只管被点的那一个**——它底下、旁边的跟着怎么变是
   * 后端的规矩，等回包整份换上 `locks` 才重画（`lockView.ts`）。落定（成了、失败回滚、没发出去）都清掉。
   */
  const [lockPending, setLockPending] = useState<Readonly<Record<string, boolean>>>({});
  /**
   * 这本书是哪一档（三个模式，作者 10-26，`api/aiMode.ts`）：整本书一个，存在书里（`PUT /ai-mode`）。和 `locks` 是两样：只读锁定时各条锁一条不动，
   * 它是另一道「或」（`ChangeListPanel` 的 `lockOfItem`，判定层那一格叫 `globalLock`）。~~全局锁定（只读模式）开关~~（作者 10-21，`PUT /global-lock`）
   * 10-26 起是三个模式里的那一档。
   */
  const [aiMode, setAiModeState] = useState<AiModeState>(loadedAiMode);
  const aiModeRef = useRef(aiMode);
  /** 本次会话里换过的档（见 `Session.modeChanges`）。 */
  const [modeChanges, setModeChanges] = useState<readonly ModeChange[]>([]);
  /**
   * 只读锁定此刻管不管用（判定层那一格，`Session.globalLock`）：全自动模式跑的那几轮，后端照「连贯修改」放行（be 单子第 3 条），替身按「应用」
   * 不能被这一道挡下来（那会记成「只读锁定中，N 条没动」——跑的时候已经不是只读了）。作者自己在跑的时候本来就点不了。
   */
  const autoRunning = useAutoRunning();
  const globalLock = aiMode.mode === "readonly" && !autoRunning;
  /** 笔记（N2）：同 `materials`，一份本地状态，最近改过的在最前。 */
  const [notes, setNotesState] = useState<Note[]>(() => work.notes.map((item) => ({ ...item })));
  const notesRef = useRef(notes);
  /** 笔记文件夹：同 `notes`，一份本地状态，排法同 `GET /work`（先上层后下层、同一层按名字）。 */
  const [noteFolders, setNoteFoldersState] = useState<NoteFolder[]>(() =>
    orderNoteFolders(work.noteFolders.map((folder) => ({ ...folder }))),
  );
  const noteFoldersRef = useRef(noteFolders);
  /**
   * 写作守则（C1）。**一份本地状态，不是直接读 `work.writingRules`**：守则页改得动它们，
   * 而「屏幕上已经变了、包里还没有」正是这一份状态存在的全部理由（同 `materials`）。
   *
   * 这一格接上之前，`planWork.writingRules` 一直是**载入那一刻**那一份——开场清单里守则那
   * 一节因此不会跟着作者刚改的动（`design-rules-aliases-steps.md §1.2` 核过）。
   */
  const [writingRules, setWritingRulesState] = useState<WritingRule[]>(() =>
    work.writingRules.map((rule) => ({ ...rule })),
  );
  const writingRulesRef = useRef(writingRules);
  /**
   * 作品名、故事线、卷章三片的本地状态。**这一波之前它们只从 `work` 上读**：没有
   * 任何界面改得动它们，所以「包里那份」就是屏幕上那份，一份状态足够。空包开工引
   * 导把起名、建线、建章接上写入（AC2 / AC3 / AC5 / AC6），于是它们和 `nodes` 一
   * 样有了「屏幕上已经变了、包里还没有」的中间态——各自要一份本地状态、一个 ref、
   * 一个槽。
   */
  const [workTitle, setWorkTitleState] = useState(work.title);
  const workTitleRef = useRef(workTitle);
  const [storyLines, setStoryLinesState] = useState<StoryLine[]>(() =>
    work.lines.map((line) => ({ ...line })),
  );
  const storyLinesRef = useRef(storyLines);
  /**
   * 交出去的那一个 `lineId`。**`null` 只有一个意思：包里一条故事线都没有。**
   *
   * 作者指过的那一条（`pickedLineId`）还在就是它；不在、或者是 `null`，就是第一条——起头
   * `initialSelection` 也是这么挑的。故事计划页「一条线都没有就不画节点层次」（作者 2026-10-04：「没有
   * 添加故事线的时候，不要显示中间的故事线层次，会让人困惑」）认的就是这个 `null`；它要是还会表示「有线、
   * 只是没指着」，中间那一栏就会对着左边一排线说「还没有故事线」。
   *
   * 有三条路会让作者那一份变成「有线却是 `null`」或「指着一条不在了的线」，在这一处收口，不在三处各补：
   * - `addStoryLine`（采纳 AI 的「故事线新增」、撤回「故事线删除」）建完不切过去——空包上采纳一条，那一份还是 `null`；
   * - `reloadWork`（全局历史还原、导入之后重读）整本换掉，不重挑线；
   * - `storyLines` 那一槽写失败回滚（空包上建第一条线没存住）：线没了，那一份还指着它。
   *
   * 指着的线在的时候一个字不改：作者自己点的那一条永远赢。
   */
  const lineId =
    pickedLineId !== null && storyLines.some((line) => line.id === pickedLineId)
      ? pickedLineId
      : (storyLines[0]?.id ?? null);
  const [chapters, setChaptersState] = useState<Chapter[]>(() => {
    rememberStatuses(work.chapters);
    return work.chapters.map(copyChapter);
  });
  const chaptersRef = useRef(chapters);
  /**
   * 卷。**这一单之前它只从 `work` 上读**：没有任何界面建得出卷（上面那段说的「三片」里没有它）。
   * 作者 2026-09-12 在「卷与章」上加了「+ 新增卷」，于是卷也有了「屏幕上已经变了、包里还没
   * 有」的中间态，和章一样要一份本地状态、一个 ref、一个槽（`volumes`）。卷纲不在这里改——
   * 那一层是 `outlines` 盖在上面的覆盖层。
   */
  const [volumes, setVolumesState] = useState<Volume[]>(() => work.volumes.map(copyVolume));
  const volumesRef = useRef(volumes);
  /**
   * Bumped by the service on every write. Kept in state so `planWork` stops
   * quoting the revision the page was loaded at; nothing waits on it and
   * nothing is blocked by it (parent design 3.2).
   */
  const [revision, setRevision] = useState(work.revision);
  /** 写入链里「什么都没写」的那种收场要报一个 revision（撤回复原回 409 时，见 `restoreRemoved`）：报当下这一个。 */
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const [writeError, setWriteError] = useState<string | null>(null);
  /**
   * 上面那句话配不配一颗「重试保存」。**链算的，这里只是接着**——和
   * `saveStatus` 同一条理由：只有链知道合并器里还剩什么。
   */
  const [writeRetryable, setWriteRetryable] = useState(false);
  /**
   * 顶栏那颗点。**它只从链那里来**：链是唯一知道「还有几笔在飞、上一笔收没收场」
   * 的东西，任何一片自己再算一份都会在某个时刻和它说不一样的话。
   */
  const [saveStatus, setSaveStatus] = useState<WriteStatus>("idle");
  // Overrides only for chapters the author has re-pinned; anything absent
  // falls through to the fixture value.
  const [chapterTimePoints, setChapterTimePoints] = useState<
    Record<string, string | null>
  >({});
  const chapterTimePointsRef = useRef(chapterTimePoints);
  /**
   * 卷纲与章纲，**只存作者改过的那些**——缺席的落回载入时的值，写法同上面的
   * `chapterTimePoints`。卷与章合在一个对象里，是因为它们是同一片：一次纲目写失败
   * 要放回的就是这两张表，顶栏那条横幅上它们也是同一个 `scope`（「卷章纲目」）。
   *
   * **章纲没有进 `chapters` 那份表。** 那份表整份走 `chapters` 槽的 `restore`，
   * 而那一槽只管结构（新建一章）；把纲目混进去，一次建章失败的回滚就会把作者刚打
   * 的纲目一并抹回载入那一刻——它自己的注释早写着「哪天有谁开始就地改这份章表，
   * 这一槽就得收窄」，这里选的是另一条路：不去改那份表。
   *
   * **也没有进 `chapterTexts` 那一槽。** 那一槽的已确认值是「正文 + 整组节拍范围」，
   * 回滚时要照它重排正文 job；掺一段纲目进去，重排会去动不相干的东西。
   */
  const [outlines, setOutlines] = useState<OutlineDrafts>({
    volumes: {},
    chapters: {},
  });
  const outlinesRef = useRef(outlines);
  const [planFocusId, setPlanFocusId] = useState<string | null>(null);
  // The timeline page's own viewing time. Which row is selected *is* that
  // viewing time — a page holding both would be showing two moments at once —
  // so it carries the same three states as the world page: `undefined` follows
  // 此刻, `null` is nothing selected, a string is the row the author chose.
  const [timelineNodeOverride, setTimelineNodeOverride] = useState<
    string | null | undefined
  >(undefined);
  const draftsRef = useRef<Record<string, string>>({});
  /**
   * 每一章在本地被动过几次：正文（`setDraftText`）与章纲（`setOutlineText`）各一本。**只增不减，只拿来比前后**。
   *
   * 读它的只有整章落地（`landChapterRows`）：请求发出去之前记一份，回包落地那一刻再比一次——变了，就是作者在往返
   * 期间又在这一章上打过字，那一笔不许被落地清掉（CONTROL 2026-09-17 裁决的底线）。比字符串不够：打了又删回原样，
   * 字符串一样，而那一笔改动照样还压在合并器里、会在落地之后发出去。
   */
  const textEditsRef = useRef<Record<string, number>>({});
  const outlineEditsRef = useRef<Record<string, number>>({});
  const [heldDrafts, setHeldDrafts] = useState<Record<string, true>>({});
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  /** 见 `Session.heldRemoved`。 */
  const [heldRemoved, setHeldRemoved] = useState<readonly HeldRemoved[]>([]);
  /** 见 `Session.heldGone`。 */
  const [heldGone, setHeldGone] = useState<readonly GoneWrite[]>([]);
  /** 关页那一问（`beforeunload`，挂一次、读 ref）读的那一份：那一块还在就问（作者 11-06 定 B）。 */
  const heldGoneRef = useRef(heldGone);
  heldGoneRef.current = heldGone;
  /** 见 `Session.adoptedAhead`。 */
  const [adoptedAhead, setAdoptedAhead] = useState<ReadonlySet<string>>(() => new Set());
  /** 记进 `adoptedAhead`。只碰 setter，`decideForAuto`（依赖表是空的）拿到哪一次渲染的这一份都一样。 */
  const noteAdoptedAhead = (itemIds: readonly string[]) => {
    if (itemIds.length === 0) return;
    setAdoptedAhead((held) => (itemIds.every((itemId) => held.has(itemId)) ? held : new Set([...held, ...itemIds])));
  };
  /**
   * 后端这一场里删掉的章、节拍（`landRemoteWork` 认出来的，采纳搬到后端 10.2）。指着它们的那几笔保存不再发出去、在路上的那一笔回 404 照成功收场
   * （`unlessRemoved`）。只增不减：删掉的 id 不会回来——撤回删章复原回来的那一章，复原那一趟落地时从这里拿掉（`landRemote` 见到它又在了）。
   */
  const removedRemotelyRef = useRef<ReadonlySet<string>>(new Set());
  /** 正在接的那一次（`landRemoteWork`），一次接完再接下一次；`unlessRemoved` 碰上 404 时等它。没有在接的是 `null`。 */
  const landingRef = useRef<Promise<void> | null>(null);
  const landingChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const landingRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 上一次「全落定」那一刻各章被动过几次（`settleWrites`）。 */
  const settledMarksRef = useRef<{ text: Record<string, number>; outline: Record<string, number> }>({ text: {}, outline: {} });
  /** 见 `Session.frozenChapters`。读它的判断走 ref（同一 tick 里可能刚冻上）。 */
  const [frozenChapters, setFrozenChapters] = useState<Record<string, string>>({});
  /** 见 `Session.workGeneration`。 */
  const [workGeneration, setWorkGeneration] = useState(0);
  const frozenRef = useRef<Record<string, string>>({});
  /**
   * Beats arrive already placed. The backend stores paragraph-aligned ranges
   * and the sample seed runs that conversion where it is written, so the read
   * path must not align again (parent design 1.3) — doing so would apply a
   * fixture-era pass to data that has already had it.
   */
  const [beatsByChapter, setBeatsByChapter] = useState<Record<string, Beat[]>>(
    () =>
      Object.fromEntries(
        work.chapters.map((chapter) => [
          chapter.id,
          chapter.beats.map((beat) => ({ ...beat })),
        ]),
      ),
  );
  const beatsByChapterRef = useRef(beatsByChapter);
  /**
   * 位置确知的那几路上一次挪完节拍范围之后（`setDraftText` 带 `located`），每一章**没吸到整段之前**那一份（`shiftBeatRangesAtEdits` 的 `claims`），
   * 连同那一刻的正文和吸好的范围。下一笔位置确知的改动只在「正文和范围都还是这一份」时接着用它——回车出来的那一行空着，吸附把范围缩回去了，
   * 下一笔在那一行上打的字要还认得是从哪个节拍里回车出来的（单 36 · R14）。别处改过正文（撤销、全部替换、采纳落地……）或范围（拖边界、拆合
   * 落地、后端重读……）就对不上，自然作废，照现在的范围算。
   */
  const heldClaimsRef = useRef<
    Record<string, { text: string; ranges: Record<string, BeatTextRange | null>; claims: Record<string, BeatRangeClaim> }>
  >({});

  nodesRef.current = nodes;
  workTitleRef.current = workTitle;
  storyLinesRef.current = storyLines;
  chaptersRef.current = chapters;
  volumesRef.current = volumes;
  timeNodesRef.current = timeNodes;
  beatsByChapterRef.current = beatsByChapter;
  materialsRef.current = materials;
  notesRef.current = notes;
  noteFoldersRef.current = noteFolders;
  writingRulesRef.current = writingRules;
  chapterTimePointsRef.current = chapterTimePoints;
  outlinesRef.current = outlines;

  const setBeats = (targetChapterId: string, next: Beat[]) => {
    beatsByChapterRef.current = {
      ...beatsByChapterRef.current,
      [targetChapterId]: next,
    };
    setBeatsByChapter(beatsByChapterRef.current);
  };

  /** Beat ids are unique across the work, so a change keyed by id alone can
   *  still find the chapter that holds it.
   *
   *  Reports whether it found one: the callers pair this with a write, and a
   *  write for a beat the session does not hold would be a `PATCH` the package
   *  answers 404 to — a failure banner about a change that never happened. */
  const patchBeat = (
    targetBeatId: string,
    patch: (beat: Beat) => Beat,
  ): boolean => {
    const found = Object.entries(beatsByChapterRef.current).find(([, beats]) =>
      beats.some((beat) => beat.id === targetBeatId),
    );
    if (found === undefined) return false;
    const [holderId, beats] = found;
    setBeats(
      holderId,
      beats.map((beat) => (beat.id === targetBeatId ? patch(beat) : beat)),
    );
    return true;
  };

  /*
    卷、章这两格各自 memo（EXP-BATCH4 单 20 · B3）：~~在 `planWork` 里当场 map~~——那样改一个计划节点（`nodes` 变了）卷、章也跟着换一份新数组，
    读它们的那几处认成「章变了」：故事线大纲每一行的对应正文小签照章画（`rowCtx` 认 `work.chapters`），作者在大纲上每打一个字 1,500 行全重画
    （真浏览器采样）。值一模一样，只是不再无故换一份。
  */
  const plannedVolumes = useMemo(
    () =>
      volumes.map((volume) => ({
        ...volume,
        outline:
          volume.id in outlines.volumes
            ? outlines.volumes[volume.id]
            : volume.outline,
      })),
    [volumes, outlines.volumes],
  );
  /*
    **一章一章地留**（EXP-BATCH2 单 5 · M4）：拼出来的那一章，四样来源（存下的那一章、它的节拍、对应时间点、章纲草稿）一样都没换就还是上一次那个对象。
    ~~整份重新 map~~——作者在有节拍的那一章里打字，节拍范围跟着挪（`beatsByChapter` 换一份），310 章就全换成新对象，章树每一行认成「这一章变了」全画一遍
    （真浏览器：「长章带节拍」每个字比别的章多十几 ms）。值一模一样，只是没变的那几章不再无故换一个。
  */
  const plannedChapterCache = useRef(
    new Map<string, { source: Chapter; beats: Beat[] | undefined; timePoint: string | null | undefined; outline: string | undefined; planned: Chapter }>(),
  );
  const plannedChapters = useMemo(() => {
    const held = plannedChapterCache.current;
    const next = new Map<string, { source: Chapter; beats: Beat[] | undefined; timePoint: string | null | undefined; outline: string | undefined; planned: Chapter }>();
    const planned = chapters.map((chapter) => {
      const beats = beatsByChapter[chapter.id];
      const timePoint = chapter.id in chapterTimePoints ? chapterTimePoints[chapter.id] : undefined;
      const outline = chapter.id in outlines.chapters ? outlines.chapters[chapter.id] : undefined;
      const was = held.get(chapter.id);
      const one =
        was !== undefined && was.source === chapter && was.beats === beats && was.timePoint === timePoint && was.outline === outline
          ? was.planned
          : {
              ...chapter,
              beats: beats ?? chapter.beats,
              timePointId: chapter.id in chapterTimePoints ? chapterTimePoints[chapter.id] : chapter.timePointId,
              outline: chapter.id in outlines.chapters ? outlines.chapters[chapter.id] : chapter.outline,
            };
      next.set(chapter.id, { source: chapter, beats, timePoint, outline, planned: one });
      return one;
    });
    plannedChapterCache.current = next;
    return planned;
  }, [chapters, beatsByChapter, chapterTimePoints, outlines.chapters]);
  const planWork = useMemo<Work>(
    () => ({
      ...work,
      title: workTitle,
      revision,
      nodes,
      lines: storyLines,
      timeNodes,
      concepts,
      relations,
      cardCategories,
      materials,
      notes,
      noteFolders,
      writingRules,
      locks,
      volumes: plannedVolumes,
      chapters: plannedChapters,
    }),
    [
      work,
      nodes,
      workTitle,
      storyLines,
      plannedChapters,
      plannedVolumes,
      timeNodes,
      concepts,
      relations,
      cardCategories,
      materials,
      notes,
      noteFolders,
      writingRules,
      locks,
      revision,
    ],
  );
  /**
   * 各页画的那一份（`Session.planWork`）：看历史修改、看的是一条已采纳的、它在内存里撤掉之后那一份在手上（`recalledWork`，fix1），就是那一份；别的时候就是真的这一份。
   * 认的是 live 那一格正看着的那一条（`historic`）：熄掉、退出、光标走开就不再换。
   */
  const shownWork =
    live.historic !== null && recalledWork !== null && recalledWork.itemId === live.historic.itemId ? recalledWork.work : planWork;
  /**
   * `liveProgress` 每一格补上它落在哪一章（拖动条分段用）。另起一格而不写进上面那一份：章名要查 `planWork`，而它声明在那一份
   * 后面。
   */
  const liveProgressShown = useMemo<readonly LiveProgressRow[] | null>(() => {
    if (liveProgress === null) return null;
    return liveProgress.map((row, index) => {
      const shot = live.queue[index]?.target ?? null;
      return { ...row, section: shot === null ? null : sectionOf(shot.target.place, planWork) };
    });
  }, [liveProgress, live, planWork]);

  /**
   * 此刻 is read off where the caret is. A work with no chapters has nowhere
   * for a caret to be, so there is no position to ask about and the answer is
   * 初始 — asking with a chapter id the work does not hold would be putting a
   * question that has no subject.
   */
  const nowTimeId = useMemo(
    () =>
      chapterId === null
        ? null
        : currentStoryTime(
            planWork,
            { chapterId, beatId },
            timeOverride === null ? undefined : timeOverride || null,
          ).id,
    [planWork, chapterId, beatId, timeOverride],
  );

  /**
   * **书里从没有章、到有了第一章的那一下，光标落到第一章上**（2026-10-01）。
   *
   * `chapterId` 只在开书那一刻从作品里取一次（`initialSelection`），空书上它是 `null`；侧栏「建第一章」那条路自己会
   * `goToChapter`，可**采纳一条「新添一章」提议**不切过去（`addChapter` 第 4 条：作者可能正在别处写）——空书上
   * 「别处」并不存在，`chapterId` 却还停在 `null`，`useChapter` 照旧回「没有章」：书里明明有了一章，创作页还说「这个
   * 作品还没有任何卷章」，协作也还钉在整本书上。撤回、历史版本还原把章带回来也是同一个样子。
   *
   * 只在 `chapterId === null` 时动：有章的书里光标在哪一章，这里一个字都不碰。取的是全书叙述顺序里的第一章
   * （`buildNarrativeOrder`，侧栏那棵树就是这个顺序），同开书时 `initialSelection` 取第一章是一个意思。
   */
  useEffect(() => {
    if (chapterId !== null || planWork.chapters.length === 0) return;
    const { chapterOrder } = buildNarrativeOrder(planWork);
    const first = [...chapterOrder.entries()].sort((a, b) => a[1] - b[1])[0]?.[0];
    if (first !== undefined) setChapterId(first);
  }, [chapterId, planWork]);

  const worldTimeId =
    worldTimeOverride === undefined ? nowTimeId : worldTimeOverride;
  /**
   * Dialing the rail back onto 此刻 drops the override rather than pinning that
   * id: otherwise the world page would silently fall behind the next time the
   * caret moves, while the top bar still claimed it was in step.
   */
  const setWorldTimeId = (id: string | null) =>
    setWorldTimeOverride(id === nowTimeId ? undefined : id);

  const timeNodeId =
    timelineNodeOverride === undefined ? nowTimeId : timelineNodeOverride;
  /** Selecting 此刻's own row resumes following it, for the same reason. */
  const setTimeNodeId = (id: string | null) =>
    setTimelineNodeOverride(id === nowTimeId ? undefined : id);

  const setPlanNodes = (next: PlanNode[]) => {
    nodesRef.current = next;
    setNodesState(next);
  };

  const setTimeNodes = (next: TimeNode[]) => {
    timeNodesRef.current = next;
    setTimeNodesState(next);
  };

  const setTitle = (next: string) => {
    workTitleRef.current = next;
    setWorkTitleState(next);
  };

  const setStoryLines = (next: StoryLine[]) => {
    storyLinesRef.current = next;
    setStoryLinesState(next);
  };

  const setChapters = (next: Chapter[]) => {
    chaptersRef.current = next;
    // 章节状态（CHAPTERSTATE）：记下在的那几章现在是哪一档，按原 id 插回来的章从这里取（`chapterStatus.ts` 的 `rememberedStatus`）。
    rememberStatuses(next);
    setChaptersState(next);
  };

  const setVolumes = (next: Volume[]) => {
    volumesRef.current = next;
    setVolumesState(next);
  };

  /** 失败横条里这个时刻叫什么。 */
  const timeNodeLabel = (id: string): string =>
    timeNodesRef.current.find((node) => node.id === id)?.title ?? "";

  const insertTimeNode = (
    kind: TimeNode["kind"],
    parentId: string | null,
    position: number,
    givenId?: string | null,
  ) => {
    // 给了就用给的那个，校验留给服务端——同 `insertPlanNode`：`timeline.py` 的写入
    // 模型只收 ULID，形状不对是一次 422，会走队列自己的报错路，不在这里悄悄换一个。
    const id = givenId ?? ulid();
    const nextNode: TimeNode = {
      id,
      parentId,
      position,
      kind,
      title: kind === "folder" ? "新文件夹" : "新时间点",
      description: "",
    };
    const placed = insertTimeNodeAt(timeNodesRef.current, nextNode, position);
    setTimeNodes(placed);
    /**
     * 发出去的是**落定之后**的 position，同 `insertPlanNode`：`insertTimeNodeAt`
     * 把越界的插入点夹到兄弟组两端，服务端 `create_time_node`
     * （`backend/timeline.py:142`）对上界也是夹、对负数却是拒。原样转发，一次界外
     * 插入就会在屏幕上成功、在包里 422。读回来而不是再夹一次：夹的规则只该有一份。
     */
    const stored = placed.find((node) => node.id === id) ?? nextNode;
    timeSlot.write({
      // 逐个字段点名，不摊开手上那个 `TimeNode`：写入模型是 `extra="forbid"`，
      // 日后给领域对象加一个字段不会顺手把它捎进请求里。
      send: () =>
        createTimeNode({
          id: stored.id,
          parentId: stored.parentId,
          position: stored.position,
          kind: stored.kind,
          title: stored.title,
          description: stored.description,
        }),
      confirm: (held) => insertTimeNodeAt(held, { ...stored }, stored.position),
      describe: { scope: "时间轴", subject: stored.title, action: "create" },
    });
    // **同步返回 id**，同 `insertPlanNode`：新建一个时刻当场就要能选中、改名。
    return id;
  };

  /**
   * 一张按 id 认行的表上那一行的几格带底稿（BASECHECK，`api/writeQueue.ts` 的 `BaseCheck`）：底稿从已确认值里那一行取（`keys` 是这一笔写的那几格），
   * 撞上 409 时库里现在那一份落回已确认值那一行，〔改用最新内容〕屏幕上那一行换上它。那一行已确认值里还没有（这一场新建、还没落定）就不带底稿——
   * 后端照旧收，只是这一笔不比。
   */
  const rowBase = <Row extends { id: string }, M>(spec: {
    cell: string;
    label: string;
    id: string;
    keys: (merged: M) => readonly string[];
    screen: { read: () => Row[]; write: (rows: Row[]) => void };
    read?: (row: Row, key: string, merged: M) => unknown;
    put?: (row: Row, key: string, value: unknown) => Row;
  }): BaseCheck<Row[], M> => {
    const read = spec.read ?? ((row: Row, key: string, _merged: M) => (row as Record<string, unknown>)[key]);
    const put = spec.put ?? ((row: Row, key: string, value: unknown) => ({ ...row, [key]: value }) as Row);
    const apply = (rows: Row[], current: BaseCells): Row[] =>
      rows.map((row) => (row.id === spec.id ? Object.entries(current).reduce((one, [key, value]) => put(one, key, value), row) : row));
    return {
      cell: spec.cell,
      label: spec.label,
      base: (confirmed, merged) => {
        const row = confirmed.find((one) => one.id === spec.id);
        return row === undefined ? {} : Object.fromEntries(spec.keys(merged).map((key) => [key, read(row, key, merged)]));
      },
      adopt: (confirmed, current) => apply(confirmed, current),
      show: (current) => spec.screen.write(apply(spec.screen.read(), current)),
    };
  };
  /** 这一笔补丁里哪几格要带底稿：补丁本身有的、又在这个接口收底稿的那几格里的（合同 `contracts/base-check.json` 的 `endpoints[*].base`）。 */
  const sentKeys =
    (allowed: readonly string[]) =>
    (merged: unknown): string[] =>
      merged !== null && typeof merged === "object" ? Object.keys(merged).filter((key) => allowed.includes(key)) : [];
  /** 一个节拍上的几格带底稿（BASECHECK）：节拍那一槽是按章分的，按节拍 id 翻遍整张表找那一个（同 `patchBeat`）。 */
  const beatBase = <M,>(beatId: string, keys: (merged: M) => readonly string[]): BaseCheck<Record<string, Beat[]>, M> => {
    const apply = (beat: Beat, current: BaseCells): Beat => ({ ...beat, ...(current as Partial<Beat>) });
    return {
      cell: `beat:${beatId}`,
      label: `节拍「${beatLabel(beatId)}」`,
      base: (held, merged) => {
        const beat = Object.values(held).flat().find((one) => one.id === beatId) as unknown as Record<string, unknown> | undefined;
        return beat === undefined ? {} : Object.fromEntries(keys(merged).map((key) => [key, beat[key]]));
      },
      adopt: (held, current) =>
        Object.fromEntries(Object.entries(held).map(([holder, beats]) => [holder, beats.map((beat) => (beat.id === beatId ? apply(beat, current) : beat))])),
      show: (current) => {
        patchBeat(beatId, (beat) => apply(beat, current));
      },
    };
  };

  const updateTimeNode = (
    id: string,
    patch: Partial<Pick<TimeNode, "title" | "description">>,
    failure?: FailureMode,
  ) => {
    // 横条上要说的是作者认得的那个名字，所以在改名落到本地状态**之前**取。
    const name = timeNodeLabel(id);
    setTimeNodes(
      timeNodesRef.current.map((node) =>
        node.id === id ? { ...node, ...patch } : node,
      ),
    );
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）、改属性的那几样传 / 算成 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? "keep";
    timeSlot.patch<Partial<Pick<TimeNode, "title" | "description">>>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      // 标题短、描述是长文本，两者都是打字，所以走合并器：同一个时刻上的连续
      // 编辑合成一次 PATCH，静止 300ms 或失焦时发出去。
      key: mode === "keep" ? id : `${id}:once`,
      merge: (previous) => ({ ...previous, ...patch }),
      /**
       * **body 里只有 title 与 description。** 移动只走 `location`
       * （`relocateTimeNode`）——一个还能改 `parentId` 的 PATCH 会让「移动」以
       * 「换了爹但没给兄弟顺序」的样子落库，那正是整组端点存在的理由。
       */
      send: (merged, base) => patchTimeNode(id, base === undefined ? merged : { ...merged, base }),
      confirm: (held, merged) =>
        held.map((node) => (node.id === id ? { ...node, ...merged } : node)),
      describe: { scope: "时间轴", subject: name, action: "update" },
      baseCheck: rowBase<TimeNode, typeof patch>({
        cell: `timeNode:${id}`,
        label: `时间轴上的「${name}」`,
        id,
        keys: sentKeys(["title", "description"]),
        screen: { read: () => timeNodesRef.current, write: setTimeNodes },
      }),
    });
  };

  /**
   * 挪到这里会是什么样（`relocateTimeNode` 和 `timeMovePlace` 共用这一段）：挪完的整份时间轴、`PUT` 要的那一组先后、原来那一组补齐以后的先后。
   */
  const planTimeMove = (
    id: string,
    targetParentId: string | null,
    targetPosition: number,
  ):
    | {
        node: TimeNode;
        moved: TimeNode[];
        orderedSiblingIds: string[];
        oldParentId: string | null;
        vacatedIds: string[];
      }
    | WriteRefusal => {
    const held = timeNodesRef.current;
    const node = held.find((item) => item.id === id);
    if (node === undefined) return refuse("这个时间点已经不在了");
    const moved = moveTimeNode(held, id, targetParentId, targetPosition);
    /**
     * `moveTimeNode` 对「父级不是文件夹」「挪进自己的子树」是**原样返回**，服务端
     * `relocate_time_node` 对同样两件事是 422。拿结果判而不是把那两条规则再写一
     * 遍：规则只该有一份，而这里问的是「它到底挪过去了没有」。
     *
     * 同父级内的纯重排永远挪得动（父级已经是合法父级，也不可能是自己的子树），
     * 所以这一判不会把一次正当的重排当成被拒。
     */
    const placed = moved.find((item) => item.id === id);
    if (placed === undefined || placed.parentId !== targetParentId) {
      // 挪没挪过去还是拿结果判（规则只在 `moveTimeNode` 一处）；这里只替作者说出是哪一种。
      const parent = targetParentId === null ? undefined : held.find((item) => item.id === targetParentId);
      if (parent === undefined) return refuse("要挪进的那个文件夹已经不在了");
      if (parent.kind !== "folder") return refuse("要挪进的那一格不是文件夹");
      return refuse("要挪进的那个文件夹现在在它自己底下，挪不进去");
    }
    /**
     * **目标父级 + 该父级下的完整新顺序**一起给。移动跨 parent，所以它不是纯重排：
     * 服务端 `relocate_time_node`（`backend/timeline.py:198`）要求这一组恰好是目标
     * 父级下的每个兄弟各出现一次，然后整组重排——只发「挪到第 N 位」既过不了那道
     * 校验，也把中间状态放进了接口。
     */
    const orderedSiblingIds = timeSiblingOrder(moved, targetParentId);
    // 服务端换了 parent 时也会把**原来那一组**顺次补齐（`_write_order(old_parent,
    // old_order)`），已确认值照着补一遍，否则原地那一组的 position 会和包里分家。
    const oldParentId = node.parentId;
    const vacatedIds =
      oldParentId === targetParentId ? [] : timeSiblingOrder(moved, oldParentId);
    return { node, moved, orderedSiblingIds, oldParentId, vacatedIds };
  };

  const timeMovePlace: Session["timeMovePlace"] = (id, targetParentId, targetPosition) => {
    const plan = planTimeMove(id, targetParentId, targetPosition);
    if ("why" in plan) return plan;
    return { parentId: targetParentId, orderedSiblingIds: plan.orderedSiblingIds };
  };

  const relocateTimeNode = (
    id: string,
    targetParentId: string | null,
    targetPosition: number,
    how: TimeMoveHow = NO_CONFIRM,
  ) => {
    const plan = planTimeMove(id, targetParentId, targetPosition);
    if ("why" in plan) return plan;
    const { node, moved, orderedSiblingIds, oldParentId, vacatedIds } = plan;
    /*
      确认过的那几张卡起止对调（作者 11-05 定 ③，后端 `_settle_inverted` 在同一个写事务里做）：本地照同一个判据挑——确认过的、而且这一挪真让它颠倒了的
      （`invertsAfterMove`，挪之前那一份先后对挪完那一份）。挑的口径和后端一样，后端回包只有 `{revision}`，不对调这一边就和书分家了。
    */
    const ranksBefore = pointRanksOf(timeNodesRef.current);
    const ranksAfter = pointRanksOf(moved);
    const swapping = (confirmed: ReadonlySet<string>) => (card: Concept | Relation): boolean =>
      confirmed.has(card.id) && invertsAfterMove(card, ranksBefore, ranksAfter);
    let confirming = new Set(how.confirmInverted);
    /** 本地那几张卡对调过了的（再问一次加进来的另算，不重复对调）。 */
    const swappedHere = new Set<string>();
    const swapLocally = (confirmed: ReadonlySet<string>) => {
      const picks = swapping(confirmed);
      const fresh = (card: Concept | Relation) => picks(card) && !swappedHere.has(card.id);
      const concepts = conceptsRef.current.filter(fresh).map((card) => card.id);
      const relations = relationsRef.current.filter(fresh).map((card) => card.id);
      for (const cardId of concepts) patchCard("concept", cardId, swapRange);
      for (const cardId of relations) patchCard("relation", cardId, swapRange);
      for (const cardId of [...concepts, ...relations]) swappedHere.add(cardId);
    };
    setTimeNodes(moved);
    if (confirming.size > 0) swapLocally(confirming);
    const put = () =>
      relocateTimeNodeWrite(id, {
        parentId: targetParentId,
        orderedSiblingIds,
        ...(confirming.size > 0 ? { confirmInverted: [...confirming] } : {}),
      });
    /**
     * **一次写入动到两个槽**（时间轴、设定卡：确认过的那几张对调），所以走 `queue.write`，失败时两槽一起回滚——挪没成、卡还对调着，
     * 那几张卡就真的颠倒了。没确认任何一张时卡那一槽什么都不动，和原来那一笔 `timeSlot.write` 一样。
     */
    queue.write({
      /*
        挪到原处就不发（NOWRITE 返工 2，`QueueWriteJob.unchanged`）：轮到它时照时间轴那一槽的已确认值算，这一挪放上去哪一个时间点的父级、位置都不变，而且没有要对调的卡。
        判在轮到它那一刻：前一笔挪走还在路上、这一笔挪回来，那时已确认值已经是挪走以后那一份，照发。
      */
      unchanged: () => {
        if (confirming.size > 0) return false;
        const at = new Map<string, { parentId: string | null; position: number }>();
        orderedSiblingIds.forEach((nodeId, position) => at.set(nodeId, { parentId: targetParentId, position }));
        vacatedIds.forEach((nodeId, position) => at.set(nodeId, { parentId: oldParentId, position }));
        return peekConfirmed(timeSlot).every((item) => {
          const place = at.get(item.id);
          return place === undefined || (item.parentId === place.parentId && item.position === place.position);
        });
      },
      send: async () => {
        let result = await put();
        /*
          问完到挪之间别处改了（另一个标签页、AI 在后端写了书）：后端点名的那几张卡和问出来的不一样。再问作者一次（同一个框），确认了就带上它们再发一次；
          这一趟写挂在链上等作者回话——框是整屏的，作者这时候打不了别的字。取消 / 没有人可问（替 AI 按的那只手）：照样回滚，不挂横条（`answered`）。
        */
        while (!result.ok && "inverted" in result && how.askAgain !== undefined) {
          const named = result.inverted;
          if (!(await how.askAgain(named))) return result;
          confirming = new Set([...confirming, ...named.map((card) => card.id)]);
          swapLocally(confirming);
          result = await put();
        }
        return result;
      },
      // 已确认值照着**发出去的那一份**重编号，不再自己算一次「挪到哪」——两份算法
      // 迟早会分叉，而分叉是看不见的（同 `reorderPlanNode`）。
      confirm: () => {
        const at = new Map<string, { parentId: string | null; position: number }>();
        orderedSiblingIds.forEach((nodeId, position) =>
          at.set(nodeId, { parentId: targetParentId, position }),
        );
        vacatedIds.forEach((nodeId, position) =>
          at.set(nodeId, { parentId: oldParentId, position }),
        );
        timeSlot.amend((confirmed) =>
          confirmed.map((item) => {
            const place = at.get(item.id);
            return place === undefined ? item : { ...item, ...place };
          }),
        );
        if (confirming.size === 0) {
          how.onSwapped?.([]);
          return;
        }
        const picks = swapping(confirming);
        let swapped: SwappedCard[] = [];
        cards.amend((held) => {
          swapped = [
            ...held.concepts.filter(picks).map((card) => ({ kind: "concept" as const, id: card.id })),
            ...held.relations.filter(picks).map((card) => ({ kind: "relation" as const, id: card.id })),
          ];
          return {
            concepts: held.concepts.map((card) => (picks(card) ? swapRange(card) : card)),
            relations: held.relations.map((card) => (picks(card) ? swapRange(card) : card)),
          };
        });
        how.onSwapped?.(swapped);
      },
      answered: (failure) => failure.kind === TIME_MOVE_INVERTS,
      describe: { scope: "时间轴", subject: node.title, action: "move" },
    });
    return undefined;
  };

  const regroupTimeFolder: Session["regroupTimeFolder"] = (spec) => {
    const held = timeNodesRef.current;
    const regrouped = regroupTimeNodes(held, spec);
    // 同 `dissolveFolder`：前提不满足时纯函数原样交回（分组没建出来），那就什么都别发。
    if (!regrouped.some((item) => item.id === spec.folderId)) return refuse("原来分组里那几个后来挪过了，放不回原来的分组");
    queue.flush();
    setTimeNodes(regrouped);
    timeSlot.write({
      send: () =>
        regroupTimeNode(spec.folderId, {
          parentId: spec.parentId,
          position: spec.position,
          title: spec.title,
          description: spec.description,
          childIds: spec.childIds,
        }),
      confirm: (confirmed) => regroupTimeNodes(confirmed, spec),
      describe: { scope: "时间轴", subject: spec.title, action: "update" },
    });
    return undefined;
  };

  const dissolveFolder = (id: string, option: TombstoneWrite = {}) => {
    const held = timeNodesRef.current;
    const folder = held.find((item) => item.id === id);
    if (folder === undefined) return;
    const dissolved = dissolveTimeFolder(held, id);
    // 同 `relocateTimeNode`：`dissolveTimeFolder` 对「不是文件夹」原样返回，服务端
    // 对同一件事是 422。文件夹还在结果里就是没散开，那就什么都别发。
    if (dissolved.some((item) => item.id === id)) return;
    setTimeNodes(dissolved);
    timeSlot.write({
      /**
       * **解散与删除是两个路由，不是带 flag 的一个**（`08-14` PRD:154）。解散只
       * 去掉这一层分组、把里面的时刻原位提上来，**快照与引用一律不碰**——所以它
       * 回的只有 revision，没有 `deleted`、没有 `cleared`，也没有什么要对账的。
       */
      send: async () => {
        const answered = await dissolveTimeNode(id, { tombstone: option.tombstone });
        handTombstone(option, answered);
        return answered;
      },
      confirm: (confirmed) => dissolveTimeFolder(confirmed, id),
      /**
       * `action` 是 `update` 而不是 `delete`：横条那句话说给作者听，而作者按的
       * 那一下叫「解散」。说成「没能从包里删掉」会让人以为里面那几个时刻本来
       * 要一起没——恰恰是这条路由与 `DELETE` 的分别所在。
       */
      describe: { scope: "时间轴", subject: folder.title, action: "update" },
    });
  };

  const setConcepts = (next: Concept[]) => {
    conceptsRef.current = next;
    setConceptsState(next);
  };

  const setRelations = (next: Relation[]) => {
    relationsRef.current = next;
    setRelationsState(next);
  };

  /** 这一类里叫这个名字的分类的正文模板；没有这个分类、或没写模板，是空串。 */
  const templateOf = (kind: CardKind, name: string): string =>
    name === "" ? "" : cardCategoriesRef.current.find((one) => one.kind === kind && one.name === name)?.template ?? "";

  /** 这一笔写入落定（成了）之后读回分类清单：建卡、换分类、删卡会让后端自动加 / 删分类。`touches` 为假（没碰分类）就不读。 */
  const withCategoryRead = async (sent: Promise<WriteResult>, touches: boolean): Promise<WriteResult> => {
    const result = await sent;
    if (result.ok && touches) refreshCardCategories();
    return result;
  };

  const changeCardCategory = (kind: CardKind, id: string, name: string): CardCategoryChange | null => {
    const card =
      kind === "concept"
        ? conceptsRef.current.find((one) => one.id === id)
        : relationsRef.current.find((one) => one.id === id);
    if (card === undefined) return null;
    const next = name.trim();
    if (next === card.type) return null;
    const before = { type: card.type, description: card.description };
    const fresh = templateOf(kind, next);
    // 正文为空、或逐字还是旧分类的模板 → 换成新分类的模板；新分类没有模板就不动。作者改过的正文不动。
    const replace = fresh !== "" && (card.description === "" || card.description === templateOf(kind, card.type));
    if (kind === "concept") updateConcept(id, { type: next });
    else updateRelation(id, { type: next });
    if (replace) writeCardText(kind, id, null, fresh);
    return {
      kind,
      id,
      before,
      after: { type: next, description: replace ? fresh : card.description },
      templated: replace ? next : null,
    };
  };

  const revertCardCategoryChange = (change: CardCategoryChange): boolean => {
    const card =
      change.kind === "concept"
        ? conceptsRef.current.find((one) => one.id === change.id)
        : relationsRef.current.find((one) => one.id === change.id);
    if (card === undefined || card.type !== change.after.type) return false;
    if (change.kind === "concept") updateConcept(change.id, { type: change.before.type });
    else updateRelation(change.id, { type: change.before.type });
    if (card.description === change.after.description && change.after.description !== change.before.description) {
      writeCardText(change.kind, change.id, null, change.before.description);
    }
    return true;
  };

  const categoryKindWord = (kind: CardKind) => (kind === "concept" ? "概念" : "关系");
  const categoryNamed = (kind: CardKind, name: string, exceptId?: string) =>
    cardCategoriesRef.current.find((one) => one.kind === kind && one.name === name && one.id !== exceptId);

  /**
   * 分类那几样写入走设定卡那一槽（改名、删除顺手改卡上的分类名，那几张卡的回滚跟着写入链走）。分类清单不在槽里：不管成没成，
   * 落定之后整份读回来（失败了，屏幕上乐观改过的那一份由读回来的盖掉）。读在 `settled` 里发：四种收场都走那一处（失败回滚时排在后面的
   * 那几笔压根不发，`send` 里那一句就轮不到它们），先把「还有几笔没落定」减掉再读（`categoryUnsettledRef`）。
   */
  const categoryWrite = (
    send: (base?: BaseCells) => Promise<WriteResult>,
    confirm: (held: CardState) => CardState,
    subject: string,
    action: WriteAction,
    /** 这一种失败调用方自己向作者交代过（`SlotWriteJob.answered`，作者在「一起清掉」那个框上点了取消）：照样回滚，不挂横条。 */
    answered?: (failure: WriteFailure) => boolean,
    /** 带底稿（BASECHECK，改名那一笔）。 */
    baseCheck?: BaseCheck<CardState, undefined>,
  ) => {
    categoryUnsettledRef.current += 1;
    cards.write({
      send,
      confirm,
      ...(baseCheck === undefined ? {} : { baseCheck }),
      describe: { scope: "设定卡分类", subject, action },
      settled: () => {
        categoryUnsettledRef.current -= 1;
        refreshCardCategories();
      },
      ...(answered === undefined ? {} : { answered }),
    });
  };

  const createCardCategory = (kind: CardKind, name: string, template = "", seed: CardCategorySeed = {}): WriteRefusal | undefined => {
    const trimmed = name.trim();
    if (trimmed === "") return refuse("分类名不能是空的。");
    if (categoryNamed(kind, trimmed) !== undefined) return refuse(`已经有叫「${trimmed}」的${categoryKindWord(kind)}分类了。`);
    const { id, description = "", fields = [], order } = seed;
    if (id !== undefined && cardCategoriesRef.current.some((one) => one.id === id)) return refuse("这个分类已经在了。");
    /*
      照提议建（D）：名字**原样发**，不去首尾空白——采纳记录记的是提议里那个名字，撤回时拿它和分类现在的名字比（同 `renameStoryLine`）。
      给了 id 就先乐观地放进清单、排在这一类最后（同后端 `create_category`）：同一笔采纳接着要按它排先后（`orderCardCategories` 只认清单里有的），
      记采纳记录、同一轮里接着指名道姓改它的提议也要读得到它。没给 id 的（作者在左栏「＋ 新建分类」）照旧等读回来。
    */
    const sent = id === undefined ? trimmed : name;
    if (id !== undefined) {
      const position = cardCategoriesRef.current.filter((one) => one.kind === kind).reduce((top, one) => Math.max(top, one.position + 1), 0);
      setCardCategoriesAhead([
        ...cardCategoriesRef.current,
        { id, kind, name: sent, template, position, description, fields: normalizeTemplate(fields) },
      ]);
    }
    categoryWrite(
      async () => {
        const result = await createCardCategoryWrite({
          kind,
          name: sent,
          template,
          ...(id === undefined ? {} : { id, description, fields }),
        });
        return result.ok ? { ok: true, revision: result.revision } : result;
      },
      (held) => held,
      trimmed,
      "create",
    );
    if (order !== undefined) orderCardCategories(kind, order);
    return undefined;
  };

  /** 同一类里叫 `from` 的卡全部改成 `to`（改名、删除都是这一下；删除时 `to` 是空串）。 */
  const retype = (list: CardState, kind: CardKind, from: string, to: string): CardState =>
    kind === "concept"
      ? { ...list, concepts: list.concepts.map((card) => (card.type === from ? { ...card, type: to } : card)) }
      : { ...list, relations: list.relations.map((card) => (card.type === from ? { ...card, type: to } : card)) };

  const renameCardCategory = (id: string, name: string): WriteRefusal | undefined => {
    const category = cardCategoriesRef.current.find((one) => one.id === id);
    if (category === undefined) return refuse("这个分类已经不在了。");
    const trimmed = name.trim();
    if (trimmed === "") return refuse("分类名不能是空的。");
    if (trimmed === category.name) return undefined;
    if (categoryNamed(category.kind, trimmed, id) !== undefined) {
      return refuse(`已经有叫「${trimmed}」的${categoryKindWord(category.kind)}分类了。`);
    }
    queue.flush();
    const kind = category.kind;
    const from = category.name;
    setCardCategoriesAhead(cardCategoriesRef.current.map((one) => (one.id === id ? { ...one, name: trimmed } : one)));
    const now = retype({ concepts: conceptsRef.current, relations: relationsRef.current }, kind, from, trimmed);
    setConcepts(now.concepts);
    setRelations(now.relations);
    categoryWrite(
      (base) => patchCardCategory(id, base === undefined ? { name: trimmed } : { name: trimmed, base }),
      (held) => retype(held, kind, from, trimmed),
      from,
      "update",
      undefined,
      {
        ...categoryBase<undefined>(id, () => ["name"], `${categoryKindWord(kind)}分类「${from}」`),
        saved: () => {
          const row = confirmedCategoriesRef.current.get(id);
          if (row !== undefined) confirmedCategoriesRef.current.set(id, { ...row, name: trimmed });
        },
      },
    );
    return undefined;
  };

  const setCardCategoryTemplate = (id: string, template: string, failure?: FailureMode): WriteRefusal | undefined => {
    const category = cardCategoriesRef.current.find((one) => one.id === id);
    if (category === undefined) return refuse("这个分类已经不在了");
    setCardCategoriesAhead(cardCategoriesRef.current.map((one) => (one.id === id ? { ...one, template } : one)));
    // 模板是打字：同卡片正文走合并器，静止 300ms 或失焦时发一次。
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）传 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? "keep";
    cards.patch<{ template: string }>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      key: mode === "keep" ? `card-category:${id}:template` : `${`card-category:${id}:template`}:once`,
      merge: () => ({ template }),
      send: async (merged, base) => {
        const result = await patchCardCategory(id, base === undefined ? merged : { ...merged, base });
        refreshCardCategories();
        return result;
      },
      confirm: (held) => held,
      // 和存好的那一份一样就不发（NOWRITE 返工 2）：已确认值不在卡片那一槽里（`confirm` 原样交回），在 `confirmedCategoriesRef`（存上了、撞上 409 时都跟着换）。
      noChange: (_held, merged) => confirmedCategoriesRef.current.get(id)?.template === merged.template,
      baseCheck: categoryBase<{ template: string }>(id, () => ["template"], `${categoryKindWord(category.kind)}分类「${category.name}」的模板`),
      describe: { scope: "设定卡分类", subject: category.name, action: "update" },
    });
    return undefined;
  };

  const setCardCategoryDescription = (id: string, description: string, failure?: FailureMode): WriteRefusal | undefined => {
    const category = cardCategoriesRef.current.find((one) => one.id === id);
    if (category === undefined) return refuse("这个分类已经不在了");
    setCardCategoriesAhead(cardCategoriesRef.current.map((one) => (one.id === id ? { ...one, description } : one)));
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）传 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? "keep";
    cards.patch<{ description: string }>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      key: mode === "keep" ? `card-category:${id}:description` : `${`card-category:${id}:description`}:once`,
      merge: () => ({ description }),
      send: async (merged, base) => {
        const result = await patchCardCategory(id, base === undefined ? merged : { ...merged, base });
        refreshCardCategories();
        return result;
      },
      confirm: (held) => held,
      // 和存好的那一份一样就不发（NOWRITE 返工 2）：已确认值不在卡片那一槽里（`confirm` 原样交回），在 `confirmedCategoriesRef`（存上了、撞上 409 时都跟着换）。
      noChange: (_held, merged) => confirmedCategoriesRef.current.get(id)?.description === merged.description,
      baseCheck: categoryBase<{ description: string }>(id, () => ["description"], `${categoryKindWord(category.kind)}分类「${category.name}」的说明`),
      describe: { scope: "设定卡分类", subject: category.name, action: "update" },
    });
    return undefined;
  };

  /** 这一类里叫 `name` 的分类的字段表（换分类搬值、写值校验都照它）。 */
  const fieldsOf = (kind: CardKind, name: string): FieldDef[] => fieldsOfCategory(cardCategoriesRef.current, kind, name);

  /** 一类卡里用这个分类的那几张，值照 `droppedFieldValues` 清（删字段 / 删选项确认之后；纯函数，`confirm` 里也用它）。 */
  const withDroppedValues = (list: CardState, kind: CardKind, before: FieldDef[], after: FieldDef[]): CardState => {
    // 值按字段 id 存，字段 id 全书只属于这一个分类：用别的分类、但还留着这个分类的值的卡（换过分类）也一起清，同后端。
    const drop = <C extends Concept | Relation>(card: C): C => ({ ...card, fieldValues: droppedFieldValues(card.fieldValues, before, after) });
    return kind === "concept"
      ? { ...list, concepts: list.concepts.map(drop) }
      : { ...list, relations: list.relations.map(drop) };
  };

  const checkCardCategoryFields = (id: string, fields: FieldDef[]) => fetchCardCategoryFieldsImpact(id, normalizeTemplate(fields));

  const setCardCategoryFields = (
    id: string,
    fields: FieldDef[],
    options?: { dropValues?: boolean; askDrop?: (impact: CardCategoryFieldsImpact) => Promise<boolean> },
  ): WriteRefusal | undefined => {
    const category = cardCategoriesRef.current.find((one) => one.id === id);
    if (category === undefined) return refuse("这个分类已经不在了。");
    const problem = templateProblem(fields);
    if (problem !== null) return refuse(problem);
    const next = normalizeTemplate(fields);
    const before = category.fields;
    // 不许改类型（同一个 id 换类型）：编辑组件本来就不给改，这里再挡一道（后端也是 422）。
    if (next.some((field) => before.some((old) => old.id === field.id && old.type !== field.type))) {
      return refuse("字段的类型不能直接改：删掉这个字段再加一个新的。");
    }
    // 字段表和屏幕上这一份一样：不发（NOWRITE 返工 2，同 `setStoryLineFields`）。分类那几格的已确认值不在卡片那一槽里，写入链那一道判不了，在这里和屏幕比。
    if (sameValue(next, before)) return undefined;
    const askDrop = options?.askDrop;
    /** 这一笔带不带「一起清掉」：调用方确认过了一开始就带；`askDrop` 那一路后端 409、作者在框上点了「一起清掉」以后才带。 */
    let dropping = options?.dropValues === true;
    const dropLocally = () => {
      const now = withDroppedValues({ concepts: conceptsRef.current, relations: relationsRef.current }, category.kind, before, next);
      setConcepts(now.concepts);
      setRelations(now.relations);
    };
    queue.flush();
    setCardCategoriesAhead(cardCategoriesRef.current.map((one) => (one.id === id ? { ...one, fields: next } : one)));
    if (dropping) dropLocally();
    categoryWrite(
      async () => {
        let result = await patchCardCategoryFields(id, dropping ? { fields: next, dropValues: true } : { fields: next });
        /*
          采纳 AI「改分类的设置」那一路（EXP-BATCH4 P2，合同 `contracts/field-drop.json` 的 `adoption`）：~~照提议卡上那一句自己带 `dropValues: true`~~——
          那一句是提议那一刻算的，作者之后填的值照样被清掉、谁都没问。现在不带发，后端说会清掉值（409 `field_values_would_drop`，书一个字没动）就照回包的数
          问作者（同作者自己在分类编辑里删有值的字段那一个框）：确认了本地卡上的值照同一条规矩清、带上再发一次；取消就照样回滚、不挂横条（`answered`），
          一格不清。这一趟写挂在链上等作者回话——框是整屏的，作者这时候打不了别的字（同挪时间点 `askAgain`）。
        */
        if (!result.ok && "impact" in result && askDrop !== undefined) {
          if (!(await askDrop(result.impact))) return result;
          dropping = true;
          dropLocally();
          result = await patchCardCategoryFields(id, { fields: next, dropValues: true });
        }
        return result;
      },
      (held) => (dropping ? withDroppedValues(held, category.kind, before, next) : held),
      category.name,
      "update",
      askDrop === undefined ? undefined : (failure) => failure.kind === FIELD_VALUES_WOULD_DROP,
    );
    return undefined;
  };

  const deleteCardCategory = (id: string, option: TombstoneWrite = {}): WriteRefusal | undefined => {
    const category = cardCategoriesRef.current.find((one) => one.id === id);
    if (category === undefined) return refuse("这个分类已经不在了");
    queue.flush();
    const { kind, name } = category;
    setCardCategoriesAhead(cardCategoriesRef.current.filter((one) => one.id !== id));
    const now = retype({ concepts: conceptsRef.current, relations: relationsRef.current }, kind, name, "");
    setConcepts(now.concepts);
    setRelations(now.relations);
    categoryWrite(
      async () => {
        const result = await deleteCardCategoryWrite(id, { tombstone: option.tombstone });
        handTombstone(option, result);
        return result.ok ? { ok: true, revision: result.revision } : result;
      },
      (held) => retype(held, kind, name, ""),
      name,
      "delete",
    );
    return undefined;
  };

  const categoryGroup = (kind: CardKind) =>
    cardCategoriesRef.current.filter((one) => one.kind === kind).sort((a, b) => a.position - b.position);

  const orderCardCategories = (kind: CardKind, ids: readonly string[], options?: { always?: boolean }) => {
    const group = categoryGroup(kind);
    const now = group.map((one) => one.id);
    if (ids.length !== now.length || new Set(ids).size !== ids.length || ids.some((id) => !now.includes(id))) return;
    if (options?.always !== true && ids.every((id, at) => id === now[at])) return;
    const position = new Map(ids.map((id, at) => [id, at]));
    setCardCategoriesAhead(
      cardCategoriesRef.current.map((one) => (position.has(one.id) ? { ...one, position: position.get(one.id)! } : one)),
    );
    // 挪了哪一个：头一个换了位置的（说「挪动『人物』失败」时用它的名字）。
    const moved = group.find((one, at) => ids[at] !== one.id) ?? group[0];
    categoryWrite(
      () => putCardCategoryOrder({ kind, ids: [...ids] }),
      (held) => held,
      moved.name,
      "move",
    );
  };

  const moveCardCategory = (id: string, direction: -1 | 1) => {
    const category = cardCategoriesRef.current.find((one) => one.id === id);
    if (category === undefined) return;
    const ordered = categoryGroup(category.kind).map((one) => one.id);
    const from = ordered.indexOf(id);
    const to = from + direction;
    if (to < 0 || to >= ordered.length) return;
    [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
    orderCardCategories(category.kind, ordered);
  };

  const blankTensed = (): Tensed => ({
    description: "",
    snapshots: {},
    existsFrom: null,
    existsUntil: null,
  });

  /**
   * 那条**全应用唯一**的写入链（规格 `write-path-contract.md`）。
   *
   * 卡片是第一个接上来的，等于替四片先验一遍机制；资料那一片原本另有一套私有
   * 实现（串行链 / epoch / 已确认快照 / 防抖各一份），`wire-the-writes` 波 1 把
   * 它收编到这里，验收凭证是 `materials.test.tsx` 一行不改仍全绿。
   *
   * **这个文件里不该再有第二套写入机制。** 想给自己那一片另建一条链、一套防抖
   * 或一份已确认快照的时候，先看规格第 6 节第 6 条：扩这条链，不要 fork 它。
   */
  /*
    同一本书开两页（EXP-BATCH2 单 4 · H5，作者 11-03 定 D-2）：先开的那一页拿着这本书；后开的那一页只能看（`bookLease.ts`）。只能看的那一页，写入链一笔不发
    （`canSend`），正文只读，顶上说为什么（`BookElsewhereNotice`）。
  */
  const lease = useBookLease(work.packageName);
  const leaseRef = useRef(lease);
  leaseRef.current = lease;
  /**
   * 另一页关了、这一页刚拿到这本书、那一遍重读还没回来（见下面「另一个页面关了」那一段）：照旧只能看、一笔不发。ref 在拿到的那一下当场置上（同一拍里后面那几个
   * effect 读得到），state 给屏幕。
   */
  const [catchingUp, setCatchingUp] = useState(false);
  const catchingUpRef = useRef(false);
  /** 这一页只能看（`Session.bookElsewhere`）。立着时 `fetch` 外包那一道（`bookReadOnly.ts`）兜底：写请求除放行名单一笔不发；接手、重读回来后落下。 */
  const readOnlyHere = lease === "elsewhere" || catchingUp;
  // 还没问到（`checking`）时立「先等一下」：页面挂上那一拍顺手发的写请求等问到了再判（`bookReadOnly.ts` 的 `pending`）。layout effect：比子组件挂上时
  // 那几个 `useEffect` 先跑。
  const leaseKnown = lease !== "checking";
  useLayoutEffect(() => {
    setBookReadOnly(leaseKnown ? readOnlyHere : null);
  }, [leaseKnown, readOnlyHere]);
  useLayoutEffect(() => () => setBookReadOnly(false), []);
  /**
   * 写入链这一场里见过的最大 revision（每一笔存上了后端回的那一个，BASECHECK F3）。接书读回来的那一份 revision 比它小，就是在这几笔落库之前读的：
   * 换上去会把这几格的已确认值、连同屏幕上那一份翻回旧的（`landRemoteWork`）。整本重读（还原、导入）会让 revision 往回走，那时跟着读回来的那一份重置。
   */
  const writtenRevisionRef = useRef(0);
  const queue = useWriteQueue({
    onRevision: (next) => {
      writtenRevisionRef.current = Math.max(writtenRevisionRef.current, next);
      setRevision(next);
    },
    onStatus: setSaveStatus,
    onFailure: (message, retryable) => {
      setWriteError(message);
      setWriteRetryable(retryable);
    },
    canSend: () => leaseRef.current !== "elsewhere" && !catchingUpRef.current,
    // 打字那一笔指着的东西不在书里了（单 25 · R5）：字摆到外壳上那一块（`Session.heldGone`）。
    onGone: (gone) => setHeldGone((current) => [...current.filter((one) => one.key !== gone.key), gone]),
    // 后端多半已经写了、这边认成了失败（对账对不上、回包读不懂；BASECHECK F5）：回滚完接一次书。
    onMaybeWritten: () => {
      void landRemoteWorkRef.current("author");
    },
    // 扣着等作者选的那几格（BASECHECK）：横条、原地那一行照它画。
    onConflicts: setConflicts,
  });

  /**
   * 概念与关系合成一个槽，而不是各占一个。
   *
   * 规格第 7 节两种都允许，选合一是因为删一个概念会连带失效引用它的关系——
   * 那一次写入的已确认值横跨两张表。分成两槽的话，这次级联要么推进两槽（等于
   * 两槽从来不是独立的），要么漏掉一槽（等于已确认值和磁盘对不上）。
   */
  const cardSlotRef = useRef<Slot<CardState> | null>(null);
  if (cardSlotRef.current === null) {
    cardSlotRef.current = queue.register<CardState>({
      read: () => ({
        concepts: conceptsRef.current,
        relations: relationsRef.current,
      }),
      restore: (confirmed) => {
        setConcepts(confirmed.concepts.map(copyTensed));
        setRelations(confirmed.relations.map(copyTensed));
      },
      initial: {
        concepts: work.concepts.map(copyTensed),
        relations: work.relations.map(copyTensed),
      },
    });
  }
  const cards = cardSlotRef.current;

  /** 失败横条里这张卡叫什么。关系没有标题，用两端的名字拼一个。 */
  const cardLabel = (kind: CardKind, id: string): string => {
    if (kind === "concept") {
      return conceptsRef.current.find((card) => card.id === id)?.title ?? "";
    }
    const relation = relationsRef.current.find((card) => card.id === id);
    if (relation === undefined) return "";
    const titleOf = (cardId: string) =>
      conceptsRef.current.find((card) => card.id === cardId)?.title ?? "？";
    // 线上的字（`value`，作者 10-06 起和分类分开）；没写就只说两端。
    return relation.value === ""
      ? `${titleOf(relation.aId)} · ${titleOf(relation.bId)}`
      : `${titleOf(relation.aId)} · ${relation.value} · ${titleOf(relation.bId)}`;
  };

  /**
   * 把一次时态改动同样落到已确认值上。
   *
   * 和上面 `patchCard` 是同一个形状，但**不能合并成一个**：那一个改的是本地
   * 状态（会 setState），这一个是 `confirm` 的一部分，必须是纯函数——在
   * `confirm` 里 setState 会让「已确认」跑到磁盘前面去（规格第 3 节）。
   */
  /**
   * 一张卡上的几格带底稿（BASECHECK）：底稿从卡片那一槽的已确认值里那张卡取（`read`），撞上 409 时库里现在那一份落回那张卡（`put`），〔改用最新内容〕
   * 屏幕上那张卡换上它。
   */
  const cardBase = <M,>(spec: {
    kind: CardKind;
    id: string;
    cell: string;
    label: string;
    keys: (merged: M) => readonly string[];
    read?: (card: Concept | Relation, key: string) => unknown;
    put?: (card: Concept | Relation, key: string, value: unknown) => Concept | Relation;
  }): BaseCheck<CardState, M> => {
    const read = spec.read ?? ((card: Concept | Relation, key: string) => (card as unknown as Record<string, unknown>)[key]);
    const put = spec.put ?? ((card: Concept | Relation, key: string, value: unknown) => ({ ...card, [key]: value }) as Concept | Relation);
    const apply = (card: Concept | Relation, current: BaseCells) =>
      Object.entries(current).reduce((one, [key, value]) => put(one, key, value), card);
    const find = (held: CardState) =>
      (spec.kind === "concept" ? held.concepts : held.relations).find((card) => card.id === spec.id) as Concept | Relation | undefined;
    return {
      cell: spec.cell,
      label: spec.label,
      base: (held, merged) => {
        const card = find(held);
        return card === undefined ? {} : Object.fromEntries(spec.keys(merged).map((key) => [key, read(card, key)]));
      },
      adopt: (held, current) => confirmedWithCard(held, spec.kind, spec.id, (card) => apply(card as Concept | Relation, current) as Tensed),
      show: (current) => patchCard(spec.kind, spec.id, (card) => apply(card, current)),
    };
  };
  const cardWord = (kind: CardKind, id: string) => `${cardScope(kind)}「${cardLabel(kind, id)}」`;

  const confirmedWithCard = (
    held: CardState,
    kind: CardKind,
    id: string,
    change: (card: Tensed) => Tensed,
  ): CardState =>
    kind === "concept"
      ? {
          ...held,
          concepts: held.concepts.map((card) =>
            card.id === id ? { ...card, ...change(card) } : card,
          ),
        }
      : {
          ...held,
          relations: held.relations.map((card) =>
            card.id === id ? { ...card, ...change(card) } : card,
          ),
        };

  /*
   * `seed` 是**采纳一条「新建设定卡」**那条路递进来的那一份（`card.add`，第 16 类）：
   * id 与标题 / 分类 / 描述都是后端提议那一刻定下的，这一层**不重铸 id**——另铸一个，
   * 后端采纳绑定当场 422（它比 `application["cardId"] != payload["id"]`）；就算绕过去了，
   * 撤回也按记录里那个 id 去删，删的是一张根本不存在的卡。理由与 `insertPlanNode` /
   * `insertRelation` 末位那个 `id` 一字不差。
   *
   * 不给 `seed` 就是作者自己在设定页点「新建」那一条路：现铸 id、摆缺省的「新设定 /
   * 概念」，一个字都没变。
   *
   * **在场区间那两头不在 `seed` 里**：`POST /concepts` 收的只有 `id / title / type /
   * description`（`api/schema.ts` 的 `ConceptCreate`），区间要另发一笔
   * `PATCH /cards/concept/{id}/existence`。那一笔由调用方接着发（`VariantAWrite` 的
   * `cardAdd` 那一支），不塞进这里：塞进来就成了「建卡」这个动作有时发一笔、有时发两笔。
   */
  const insertConcept = (
    seed?: Partial<Pick<Concept, "id" | "title" | "type" | "description">> & { fieldValues?: Record<string, FieldValue> },
    options?: { template?: boolean },
  ) => {
    const id = seed?.id ?? ulid();
    // 作者 10-06：分类可以空着（未分类）。~~缺省「概念」~~：后端会把它当一个分类自动加进清单，作者没要过这个分类。
    const type = seed?.type ?? "";
    const given = seed?.description ?? "";
    // 最初那一份字段值（C2，采纳一条带字段的「新建设定卡」那条路递进来；作者点「新建」那条路没有）。空值不存（同后端）。
    const initialValues = Object.fromEntries(
      Object.entries(seed?.fieldValues ?? {}).filter(([, value]) => !isEmptyValue(value)),
    );
    const card: Concept = {
      aliases: [],
      fieldValues: Object.fromEntries(Object.entries(initialValues).map(([field, value]) => [field, { "": value }])),
      ...blankTensed(),
      id,
      title: seed?.title ?? "新设定",
      type,
      // 新建卡：分类有模板、正文空，正文 = 模板（spec「模板怎么套」）。
      description: given === "" && options?.template !== false ? templateOf("concept", type) : given,
    };
    setConcepts([...conceptsRef.current, card]);
    cards.write({
      send: () =>
        withCategoryRead(
          createConcept({
            id,
            title: card.title,
            type: card.type,
            description: card.description,
            ...(Object.keys(initialValues).length > 0 ? { fieldValues: initialValues } : {}),
          }),
          card.type !== "",
        ),
      confirm: (held) => ({ ...held, concepts: [...held.concepts, card] }),
      describe: { scope: "设定卡", subject: card.title, action: "create" },
    });
    return id;
  };

  /**
   * 换分类时卡上的字段值怎么搬（C2，后端 `cards.carry_field_values` 同一条规矩，`carriedFieldValues`）：同名同类型的搬过去，其余留着。
   * 分类的字段表在**这一下**取（换之前的旧分类、换之后的新分类），乐观那一份和 `confirm` 那一份用同一对。
   */
  const retypeCarry = (kind: CardKind, from: string, to: string) => {
    const before = fieldsOf(kind, from);
    const after = fieldsOf(kind, to);
    return <C extends Concept | Relation>(card: C): C =>
      before.length === 0 || after.length === 0 ? card : { ...card, fieldValues: carriedFieldValues(card.fieldValues, before, after) };
  };

  const updateConcept = (
    id: string,
    patch: Partial<Pick<Concept, "title" | "type">>,
  ) => {
    const was = conceptsRef.current.find((card) => card.id === id);
    const carry =
      was !== undefined && patch.type !== undefined && patch.type !== was.type
        ? retypeCarry("concept", was.type, patch.type)
        : <C extends Concept>(card: C) => card;
    setConcepts(
      conceptsRef.current.map((card) =>
        card.id === id ? carry({ ...card, ...patch }) : card,
      ),
    );
    /*
      卡名是打字：走合并器，停手再发（NOWRITE 返工 3，同别名 `writeCardAliases`、卷名 / 节拍名）。~~每打一下立刻发一笔~~：全书唯一一个这样的打字格子，打一个字再删掉
      是两笔真改（先存成「北衙啊」再改回「北衙」）、各打一次写书的点。存不上字留在屏幕上、等重试（D-3）。名字清空那一刻同从前：停手时存的是空串（后端照收），
      清空再接着打并成一笔、不报错。底稿那一格（`:title`）和换分类那一格分开，改名、换分类不互相顶掉。
    */
    if (patch.title !== undefined) {
      const title = patch.title;
      cards.patch<{ title: string }>({
        failureMode: "keep",
        key: `concept:${id}:title`,
        merge: () => ({ title }),
        send: (merged, base) => patchConcept(id, base === undefined ? merged : { ...merged, base: { title: String(base.title ?? "") } }),
        baseCheck: cardBase<{ title: string }>({ kind: "concept", id, cell: `card:concept:${id}:title`, label: `${cardWord("concept", id)}的名字`, keys: () => ["title"] }),
        confirm: (held, merged) => confirmedWithCard(held, "concept", id, (card) => ({ ...card, ...merged })),
        describe: { scope: "设定卡", subject: cardLabel("concept", id), action: "update" },
      });
    }
    if (patch.type === undefined) return;
    // 换分类那一半立刻发（同从前）。先把压着的那一笔改名推出去：两笔的先后才是作者动作的先后。
    queue.flush();
    const typed = { type: patch.type };
    cards.write({
      // 改一格 / 换位置：套上去和书里一样（选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      // 换了分类：后端可能顺手加了新分类、删了旧分类（自动跟着卡走），落定后读回清单。
      send: (base) => withCategoryRead(patchConcept(id, base === undefined ? typed : { ...typed, base }), true),
      baseCheck: cardBase<undefined>({
        kind: "concept",
        id,
        cell: `card:concept:${id}`,
        label: cardWord("concept", id),
        keys: () => ["type"],
      }),
      confirm: (held) => ({
        ...held,
        concepts: held.concepts.map((card) =>
          card.id === id ? carry({ ...card, ...typed }) : card,
        ),
      }),
      describe: {
        scope: "设定卡",
        subject: cardLabel("concept", id),
        action: "update",
      },
    });
  };

  const deleteConcept = (id: string, option: TombstoneWrite = {}) => {
    // 这张卡身上可能还压着没发出去的正文编辑。不先发就会变成「先删后写」，
    // 那一笔回来是 404——顺序不对，不是内容不对（规格 2.4）。
    queue.flush();
    const name = cardLabel("concept", id);
    const doomed = relationsRef.current
      .filter((card) => card.aId === id || card.bId === id)
      .map((card) => card.id);
    /*
      删卡（连同它的关系）可能让某个分类没了最后一张卡：后端在同一个事务里自动删，落定后读回清单。**在乐观删掉之前看**——删完再看，
      这张卡已经不在 `conceptsRef` 里了，永远答「没碰分类」，清单里就一直挂着那个空分类（夹具那一条测过）。
    */
    const touchesCategories =
      conceptsRef.current.some((card) => card.id === id && card.type !== "") ||
      relationsRef.current.some((card) => doomed.includes(card.id) && card.type !== "");

    setConcepts(conceptsRef.current.filter((card) => card.id !== id));
    // A relation with only one end left is not a relation. The confirm the
    // author sees says how many will go, so this is not a silent cascade.
    setRelations(
      relationsRef.current.filter(
        (card) => card.aId !== id && card.bId !== id,
      ),
    );
    if (conceptId === id) {
      setConceptId(conceptsRef.current.find((card) => card.id !== id)?.id ?? null);
    }
    if (
      relationId &&
      relationsRef.current.some(
        (card) => card.id === relationId && (card.aId === id || card.bId === id),
      )
    ) {
      setRelationId(null);
    }

    const expected = [id, ...doomed];
    cards.write({
      /**
       * 级联删除按规格 5B：前端乐观清一遍，服务端在**一个事务**里清干净，
       * 成功后拿响应里的 `deleted` **对账**——不一致就报错，不要悄悄吞掉。
       *
       * 对账不是把 `deleted` 应用上去。应用它等于承认前端那一遍白清了；比
       * 起来才能发现两边对「谁该跟着走」的理解已经分家。
       */
      send: async () => {
        const result = await deleteConceptWrite(id, { tombstone: option.tombstone });
        if (result.ok && touchesCategories) refreshCardCategories();
        if (!result.ok) return result;
        const got = [...result.deleted].sort();
        const want = [...expected].sort();
        if (got.length !== want.length || got.some((x, i) => x !== want[i])) {
          return {
            ok: false,
            failure: {
              kind: "cascade_mismatch",
              detail: `服务端删掉的是 ${got.join("、")}，这边清掉的是 ${want.join("、")}。`,
            },
          };
        }
        // 对账过了才交回墓碑 id（同 `deleteRelation`）：对不上的那一笔整笔回滚，交出去的墓碑指着一次没落定的删除。
        if (option.tombstone === true) option.onTombstone?.(result.tombstoneId ?? null);
        return { ok: true, revision: result.revision };
      },
      confirm: (held) => ({
        concepts: held.concepts.filter((card) => card.id !== id),
        relations: held.relations.filter(
          (card) => card.aId !== id && card.bId !== id,
        ),
      }),
      describe: { scope: "设定卡", subject: name, action: "delete" },
    });
  };

  /**
   * 撤回作者自己删的那一张概念卡（见类型那一处）。**不先乐观地放**：复原只在后端照墓碑做得到（删之后 id 被占了、另一头的卡没了就复原不了），
   * 回包到了才放，失败时也就没有东西要回滚——同 `restorePlanNode`。放回去的是删的那一刻手上那几张（`removed`），各插回原来那个位置。
   *
   * 409 不是保存失败：删之后作品又被动过，后端一行没写。链上照「成功、什么都没变」收场（不回滚、不挂失败横条），交给调用方说一句。
   */
  const restoreConcept = (
    tombstone: string | (() => string | null),
    removed: RemovedConcept,
    onOutcome?: (outcome: "restored" | "modified", detail?: string) => void,
  ) => {
    queue.flush();
    let restored = false;
    const relationIds = new Set(removed.relations.map((one) => one.card.id));
    const putBack = (held: { concepts: readonly Concept[]; relations: readonly Relation[] }) => {
      const concepts = held.concepts.filter((card) => card.id !== removed.concept.id);
      concepts.splice(Math.min(removed.at, concepts.length), 0, copyTensed(removed.concept));
      const relations = held.relations.filter((card) => !relationIds.has(card.id));
      for (const one of [...removed.relations].sort((a, b) => a.at - b.at)) {
        relations.splice(Math.min(one.at, relations.length), 0, copyTensed(one.card));
      }
      return { concepts, relations };
    };
    cards.write({
      send: async () => {
        // 写入链是一条一条发的：删除那一笔排在前面，轮到这里时它已经落定、墓碑 id 已经交回来了（`onTombstone`）。
        const tombstoneId = typeof tombstone === "string" ? tombstone : tombstone();
        if (tombstoneId === null) {
          return { ok: false, failure: { kind: "no_tombstone", detail: "这次删除没有留下记录，无法撤回。" } };
        }
        const answered = await restoreTombstone(tombstoneId);
        if (!answered.ok) {
          if (answered.failure.kind !== "already_modified" && answered.failure.kind !== "already_restored") return answered;
          onOutcome?.("modified", answered.failure.detail);
          return { ok: true, revision: revisionRef.current };
        }
        restored = true;
        // 删卡时跟着没了的那个分类（那一类最后一张卡），后端随卡一起放回去了：读回清单（同 `restoreRemoved`）。
        refreshCardCategories();
        return answered;
      },
      confirm: (held) => {
        if (!restored) return held;
        const next = putBack({ concepts: conceptsRef.current, relations: relationsRef.current });
        setConcepts(next.concepts);
        setRelations(next.relations);
        onOutcome?.("restored");
        return putBack(held);
      },
      describe: { scope: "设定卡", subject: removed.concept.title, action: "create" },
    });
  };

  const insertRelation = (
    aId: string,
    bId: string,
    givenId?: string,
    seed?: Partial<Pick<Relation, "type" | "value" | "directed">> & { fieldValues?: Record<string, FieldValue> },
  ) => {
    const id = givenId ?? ulid();
    // 最初那一份字段值（C2 B 步，采纳一条带字段的「新增关系」那条路递进来）。空值不存（同 `insertConcept`、后端）。
    const initialValues = Object.fromEntries(
      Object.entries(seed?.fieldValues ?? {}).filter(([, value]) => !isEmptyValue(value)),
    );
    // 作者 10-06：`type` 是分类（未分类 = 空串），`value` 是线上的字。~~缺省「关联」~~：那是旧的「线上的字兼分类」。
    const card: Relation = {
      aliases: [],
      fieldValues: Object.fromEntries(Object.entries(initialValues).map(([field, value]) => [field, { "": value }])),
      ...blankTensed(),
      id,
      aId,
      bId,
      type: seed?.type ?? "",
      value: seed?.value ?? "",
      directed: seed?.directed ?? false,
    };
    setRelations([...relationsRef.current, card]);
    cards.write({
      send: () =>
        // 带着分类建：后端可能顺手把这个分类加进清单（自动跟着卡走），落定后读回清单（同 `insertConcept`）。
        withCategoryRead(
          createRelation({
            id,
            aId,
            bId,
            type: card.type,
            // **总带**，空也带（生成类型里必填）。~~空的不带~~：那是夹具阶段老后端不认这一格时的权宜。
            value: card.value,
            directed: card.directed,
            description: card.description,
            ...(Object.keys(initialValues).length > 0 ? { fieldValues: initialValues } : {}),
          }),
          card.type !== "",
        ),
      confirm: (held) => ({ ...held, relations: [...held.relations, card] }),
      describe: {
        scope: "关系卡",
        subject: cardLabel("relation", id),
        action: "create",
      },
    });
    return id;
  };

  const updateRelation = (
    id: string,
    patch: Partial<Pick<Relation, "type" | "value" | "directed" | "aId" | "bId">>,
  ) => {
    const was = relationsRef.current.find((card) => card.id === id);
    const carry =
      was !== undefined && patch.type !== undefined && patch.type !== was.type
        ? retypeCarry("relation", was.type, patch.type)
        : <C extends Relation>(card: C) => card;
    setRelations(
      relationsRef.current.map((card) =>
        card.id === id ? carry({ ...card, ...patch }) : card,
      ),
    );
    cards.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: (base) => withCategoryRead(patchRelation(id, base === undefined ? patch : { ...patch, base }), patch.type !== undefined),
      baseCheck: cardBase<undefined>({
        kind: "relation",
        id,
        cell: `card:relation:${id}`,
        label: cardWord("relation", id),
        keys: () => sentKeys(["type", "value", "directed", "aId", "bId"])(patch),
      }),
      confirm: (held) => ({
        ...held,
        relations: held.relations.map((card) =>
          card.id === id ? carry({ ...card, ...patch }) : card,
        ),
      }),
      describe: {
        scope: "关系卡",
        subject: cardLabel("relation", id),
        action: "update",
      },
    });
  };

  const deleteRelation = (id: string, option: TombstoneWrite = {}) => {
    // 同 `deleteConcept`：先把压在这张卡上的正文编辑发出去，再删。
    queue.flush();
    const name = cardLabel("relation", id);
    const touchesCategories = relationsRef.current.some((card) => card.id === id && card.type !== "");
    setRelations(relationsRef.current.filter((card) => card.id !== id));
    if (relationId === id) setRelationId(null);
    cards.write({
      /**
       * 关系没有级联，`deleted` 里就它自己一条——但照样要对账。放过这一条
       * 就等于「有级联的对账、没级联的不对账」，而两者的响应是同一个形状。
       */
      send: async () => {
        const result = await deleteRelationWrite(id, { tombstone: option.tombstone });
        if (result.ok && touchesCategories) refreshCardCategories();
        if (!result.ok) return result;
        if (result.deleted.length !== 1 || result.deleted[0] !== id) {
          return {
            ok: false,
            failure: {
              kind: "cascade_mismatch",
              detail: `服务端删掉的是 ${result.deleted.join("、")}，这边清掉的是 ${id}。`,
            },
          };
        }
        if (option.tombstone === true) option.onTombstone?.(result.tombstoneId ?? null);
        return { ok: true, revision: result.revision };
      },
      confirm: (held) => ({
        ...held,
        relations: held.relations.filter((card) => card.id !== id),
      }),
      describe: { scope: "关系卡", subject: name, action: "delete" },
    });
  };

  const setMaterials = (next: Material[]) => {
    materialsRef.current = next;
    setMaterialsState(next);
  };

  const setLocks = (next: LockRef[]) => {
    locksRef.current = next;
    setLocksState(next);
  };

  const setAiModeLocal = (next: AiModeState) => {
    aiModeRef.current = next;
    setAiModeState(next);
  };

  const setNotes = (next: Note[]) => {
    notesRef.current = next;
    setNotesState(next);
  };

  const setNoteFolders = (next: NoteFolder[]) => {
    noteFoldersRef.current = next;
    setNoteFoldersState(next);
  };

  const setWritingRules = (next: WritingRule[]) => {
    writingRulesRef.current = next;
    setWritingRulesState(next);
  };

  /**
   * `position` is `UNIQUE` on the server and it renumbers survivors after a
   * delete, so the list here has to renumber too — otherwise the next insert
   * picks a position the package already holds and the write is rejected for
   * a reason that has nothing to do with what the author did.
   */
  const renumbered = (list: readonly Material[]): Material[] =>
    list.map((item, index) =>
      item.position === index ? item : { ...item, position: index },
    );

  /**
   * 资料这一片的槽。
   *
   * 这里原本另有一整套私有的写入机制——串行链、epoch、已确认快照、防抖合并器
   * 各一份。它们现在都在 `api/writeQueue.ts` 里，四片共用一条，所以那些理由跟着
   * 机制一起搬了过去（串行见那里的 `chain`，epoch 见 `epoch`，合并器见
   * `WRITE_DELAY` 与 `pending`，已确认值见 `SlotState.confirmed`）。这一段只剩
   * 「资料长什么样、怎么放回去、载入时是什么」——一片该知道的就这三件。
   */
  const materialSlotRef = useRef<Slot<Material[]> | null>(null);
  if (materialSlotRef.current === null) {
    materialSlotRef.current = queue.register<Material[]>({
      read: () => materialsRef.current,
      /**
       * 回滚放回去的必须是新对象。两边共用同一批 `Material` 的话，一次本地编辑
       * 会顺手改掉那份「磁盘上的样子」，回滚就回到了它本来要撤销的那个值上——
       * 与卡片那边 `copyTensed` 防的是同一件事。
       */
      restore: (confirmed) =>
        setMaterials(confirmed.map((item) => ({ ...item }))),
      initial: work.materials.map((item) => ({ ...item })),
    });
  }
  const materialSlot = materialSlotRef.current;

  /** 锁那一片的槽（作者 10-21「锁定」）：本地只在回包之后整份换，回滚放回已确认的那一份（新对象）。 */
  const lockSlotRef = useRef<Slot<LockRef[]> | null>(null);
  if (lockSlotRef.current === null) {
    lockSlotRef.current = queue.register<LockRef[]>({
      read: () => locksRef.current,
      restore: (confirmed) => setLocks(confirmed.map((ref) => ({ ...ref }))),
      initial: work.locks.map((ref) => ({ ...ref })),
    });
  }
  const lockSlot = lockSlotRef.current;

  /** 这本书是哪一档那一格的槽：乐观先改，失败放回已确认的那一个（同原来只读锁定那一格）。 */
  const aiModeSlotRef = useRef<Slot<AiModeState> | null>(null);
  if (aiModeSlotRef.current === null) {
    aiModeSlotRef.current = queue.register<AiModeState>({
      read: () => aiModeRef.current,
      restore: (confirmed) => setAiModeLocal(confirmed),
      initial: loadedAiMode,
    });
  }
  const aiModeSlot = aiModeSlotRef.current;

  /** 笔记那一片的槽（N2）：同资料那一片，回滚放回去的是新对象。 */
  const noteSlotRef = useRef<Slot<Note[]> | null>(null);
  if (noteSlotRef.current === null) {
    noteSlotRef.current = queue.register<Note[]>({
      read: () => notesRef.current,
      restore: (confirmed) => setNotes(confirmed.map((item) => ({ ...item }))),
      initial: work.notes.map((item) => ({ ...item })),
    });
  }
  const noteSlot = noteSlotRef.current;

  /** 笔记文件夹那一片的槽：同笔记那一片，回滚放回去的是新对象。 */
  const noteFolderSlotRef = useRef<Slot<NoteFolder[]> | null>(null);
  if (noteFolderSlotRef.current === null) {
    noteFolderSlotRef.current = queue.register<NoteFolder[]>({
      read: () => noteFoldersRef.current,
      restore: (confirmed) => setNoteFolders(confirmed.map((folder) => ({ ...folder }))),
      initial: orderNoteFolders(work.noteFolders.map((folder) => ({ ...folder }))),
    });
  }
  const noteFolderSlot = noteFolderSlotRef.current;

  /**
   * 写作守则那一片。形状照资料那一槽原样——它也是一张平表，回滚放回去的同样必须是新对象
   * （两边共用同一批 `WritingRule` 的话，一次本地编辑会顺手改掉那份「磁盘上的样子」）。
   */
  const writingRuleSlotRef = useRef<Slot<WritingRule[]> | null>(null);
  if (writingRuleSlotRef.current === null) {
    writingRuleSlotRef.current = queue.register<WritingRule[]>({
      read: () => writingRulesRef.current,
      restore: (confirmed) =>
        setWritingRules(confirmed.map((rule) => ({ ...rule }))),
      initial: work.writingRules.map((rule) => ({ ...rule })),
    });
  }
  const writingRuleSlot = writingRuleSlotRef.current;

  /**
   * 四片的槽。**到这里全部接上了链**：正文与节拍（波 2）、计划树（波 3）、时间轴
   * 与章的钉住（波 4），加上上面卡片与资料各自那一个。
   *
   * 登记的是这一片的形状：它长什么样、怎么把它放回去、载入时是什么。
   *
   * **一个槽在它自己的变更函数接上之前必须 `live: false`，这一条不是保守，是必需
   * 的。** 一个槽的已确认值靠它自己的写入推进；没接上链的片，已确认值会一直停在
   * 载入那一刻。让它们参与回滚的话，一次毫不相干的写入失败（资料没存住就够了）会
   * 把作者在那一片上的改动整片打回载入时的样子——**637 条测试没有一条抓得到这件
   * 事**，是拿探针试出来的。理由的全文在 `writeQueue.ts` 的 `SlotSpec.live`。
   *
   * 那个防线留着：没接的片拿到的是 `ReservedSlot`——**没有 `write`、没有 `patch`、
   * 没有 `commit`**，接上第一个变更函数的那一波不把 `live` 改掉就编译不过。**下一
   * 个往这里加片的人照办**，别因为「现在全是活的」就以为这条已经过去了。
   *
   * 收在 ref 里和 `cardSlotRef` 是同一个理由：登记只能发生一次，而这个组件每次
   * 渲染都会重跑。
   */
  /**
   * 屏幕上这一章的正文与整组范围，合成正文 job 写的那个形状。
   *
   * 屏幕上的正文是 `drafts[id] ?? chapter.text`——两个来源一个意思，所以这里给的
   * 是**合并之后**的样子，比较时不必去想这一章有没有被改过。
   */
  const manuscriptOnScreen = (chapter: Chapter): ConfirmedManuscript => ({
    text: draftsRef.current[chapter.id] ?? chapter.text,
    ranges: rangesOf(beatsByChapterRef.current[chapter.id] ?? chapter.beats),
  });

  /**
   * 回滚进行到一半时，正文那一槽的已确认值。
   *
   * 正文那一槽的 `restore` 把它放进来，节拍那一槽的 `restore` 拿它对账并把对不上
   * 的章重新排一次。两步分开是因为**对账要用放回之后的节拍**：正文那一槽先跑，
   * 那时节拍还是回滚前的样子，拿它比会把「刚被撤销的那个节拍」当成没落库的改动，
   * 每一次失败的新建都会多出一对没必要的写。回滚之外它恒为 `null`。
   */
  const rolledBackManuscriptRef = useRef<Record<
    string,
    ConfirmedManuscript
  > | null>(null);

  const reservedSlotsRef = useRef<{
    chapterTexts: Slot<Record<string, ConfirmedManuscript>>;
    beats: Slot<Record<string, Beat[]>>;
    planNodes: Slot<PlanNode[]>;
    timeNodes: Slot<TimeNode[]>;
    chapterTimePoints: Slot<Record<string, string | null>>;
    workTitle: Slot<string>;
    storyLines: Slot<StoryLine[]>;
    chapters: Slot<Chapter[]>;
    volumes: Slot<Volume[]>;
    outlines: Slot<OutlineDrafts>;
  } | null>(null);
  if (reservedSlotsRef.current === null) {
    reservedSlotsRef.current = {
      /**
       * 一章的正文**连同它整组节拍范围**——正文 job 一次写的就是这两样，所以
       * 已确认值也一起存。只存正文的话，「范围已经落库了没有」就没有来源，
       * 而下面那段重排全靠它。
       *
       * **`restore` 什么都不放回，这不是漏写。** 这一槽的已确认值只由正文 job
       * 推进，而正文 job 一律 `failureMode: "keep"`、从不触发自己的回滚——所以
       * 走到这里的每一次回滚都是**别人**的失败（换个颜色没存住就够了）。把作者
       * 亲手打进去的字放回去，正是决策 A2 要防的那件事，只是从另一个门进来。
       *
       * 但光不放回还不够：`writeQueue` 的 `rollBack` 会把还压在合并器里、**还没
       * 轮到发送**的正文 job 一起删掉（那时 `keepFailed` 还是 false，保护还没
       * 生效）。屏幕上留着字、包里没有、而且再没有任何东西会发它——顶栏说
       * 「未保存」是对的，可〔重试保存〕手上是空的。所以这里把「屏幕上和已确认
       * 值对不上的章」记下来，等节拍那一槽放回完就重新排一次。
       *
       * 「对不上」拿的是链自己给的已确认值，不是本地另存的一份快照。
       */
      chapterTexts: queue.register<Record<string, ConfirmedManuscript>>({
        read: () =>
          Object.fromEntries(
            chaptersRef.current.map((chapter) => [
              chapter.id,
              manuscriptOnScreen(chapter),
            ]),
          ),
        restore: (confirmed) => {
          rolledBackManuscriptRef.current = confirmed;
        },
        initial: Object.fromEntries(
          work.chapters.map((chapter) => [
            chapter.id,
            { text: chapter.text, ranges: rangesOf(chapter.beats) },
          ]),
        ),
      }),
      /**
       * **登记顺序在这里是有意义的：正文排在节拍前面。**
       *
       * 回滚时 `writeQueue` 按登记顺序调 `restore`。正文那一槽只**记下**哪几章
       * 对不上（它手里才有已确认值），真正重排 job 的是下面这一槽——因为算整组
       * 范围要用**放回之后**的节拍。两步顺序反过来，重排出来的整组会带上一个刚
       * 被撤销的节拍，一发就是 422「must contain exactly the chapter beats」，
       * 而且它是 keep，会一直卡在那里。
       *
       * 这一槽本身存的是节拍的**结构**——有哪些节拍、叫什么、什么颜色、谁跟着
       * 末尾长。
       *
       * **范围不在回滚的范围里，这一条是刻意的。** 范围是从作者打进去的字算出来
       * 的：正文写入失败不回滚（决策 A2，用户 2026-08-26 批准），范围跟着正文走，
       * 正文留下而范围被打回去，屏幕上两者当场对不上——那正是这条决定要防的事
       * （任务 `design.md` 3.2 最后一段的原话）。
       *
       * 所以这里放回去的是「已确认的那一份结构 + 屏幕上现在的范围」。
       */
      beats: queue.register<Record<string, Beat[]>>({
        read: () => beatsByChapterRef.current,
        restore: (confirmed) => {
          const onScreen = beatsByChapterRef.current;
          beatsByChapterRef.current = Object.fromEntries(
            Object.entries(confirmed).map(([id, beats]) => [
              id,
              beats.map((beat) => {
                /**
                 * **按「屏幕上还有没有这个节拍」判断，不按范围的值判断。**
                 * `null` 是一个合法的业务值——作者刚把这个节拍的范围清空了——
                 * 写成 `onScreen…?.range ?? beat.range` 就会把「已经成功清空」
                 * 当成「没找到」，把磁盘上已经是 null 的范围在屏幕上变回旧值，
                 * 下一次整组写还会把旧值重新写回磁盘。
                 */
                const held = onScreen[id]?.find((item) => item.id === beat.id);
                return { ...beat, range: held === undefined ? beat.range : held.range };
              }),
            ]),
          );
          setBeatsByChapter(beatsByChapterRef.current);
          /**
           * 结构放回去了、范围留着，这一章现在长什么样已经定了——拿正文那一槽的
           * 已确认值对一次账，对不上的章重新排一次 job。见 `chapterTexts.restore`。
           */
          const held = rolledBackManuscriptRef.current;
          rolledBackManuscriptRef.current = null;
          if (held === null) return;
          chaptersRef.current.forEach((chapter) => {
            const onScreen = manuscriptOnScreen(chapter);
            const heldChapter = held[chapter.id];
            if (sameManuscript(onScreen, heldChapter)) return;
            /*
              包里从没有过这一章的正文、屏幕上也是空的：没有要重发的（EXP-BATCH2 单 4 · M2 的 e2e 撞出来的）。~~照样排一笔~~——建章失败那一次回滚，
              这一槽放回时章那一槽还没放回，刚被退掉的那一章还在 `chaptersRef` 里；给它排的那一笔正文发出去是 404，横条一直挂着「正文「第N章 未命名」
              还没有保存」，而那一章已经不在了。
            */
            if (heldChapter === undefined && onScreen.text === "" && Object.keys(onScreen.ranges).length === 0) return;
            // 只有正文真的对不上才把正文也重发一遍：纯拖范围的那次回滚，重排出来
            // 的 job 就该只有一个整组范围。
            writeManuscript(chapter.id, onScreen.text !== heldChapter?.text);
          });
        },
        initial: Object.fromEntries(
          work.chapters.map((chapter) => [
            chapter.id,
            chapter.beats.map((beat) => ({ ...beat })),
          ]),
        ),
      }),
      /**
       * 波 3 把这一槽从 `ReservedSlot` 翻成了活的：八个变更函数都接上了写入，
       * 已确认值靠它们自己推进。
       *
       * 波 3 记下的那处缺口——`deleteTimeNode` 会顺手清掉计划节点与对应正文身上
       * 指向被删时刻的 `timePointId`，而那一遍没有写入跟着——**波 4 补上了**：删
       * 时刻那一次是 `queue.write` 的多槽形式，成功后连这一槽一起 `commit`。
       */
      planNodes: queue.register<PlanNode[]>({
        read: () => nodesRef.current,
        // 节点自带 `textRefs`，里面的 `from` / `to` 是对象——照 `copyTensed` 的
        // 理由连它们一起拷，否则一次本地编辑会改到「磁盘上那份」。
        restore: (confirmed) => {
          setPlanNodes(confirmed.map(copyPlanNode));
          /**
           * 回滚撤掉了刚建的节点：选中要是正停在它上面，就回到建它之前那一个（原来什么都
           * 没选，就回到什么都没选）。不放回去，选中会停在一个已经不存在的 id 上——144-FE
           * 量过（`08-25-wire-the-writes:71`「节点消失、选中回到原处」）。连着建了几个都没
           * 存住时顺着记录一路往回走。
           */
          const kept = new Set(confirmed.map((node) => node.id));
          const before = selectionBeforeInsertRef.current;
          setNodeId((current) => {
            let next = current;
            while (next !== null && !kept.has(next) && before.has(next)) {
              next = before.get(next) ?? null;
            }
            return next;
          });
        },
        initial: (initialNodes ?? work.nodes).map(copyPlanNode),
      }),
      /**
       * 波 4 把这一槽与下面 `chapterTimePoints` 一起翻成了活的，四片到此全部接线。
       */
      timeNodes: queue.register<TimeNode[]>({
        read: () => timeNodesRef.current,
        restore: (confirmed) => setTimeNodes(confirmed.map((node) => ({ ...node }))),
        initial: work.timeNodes.map((node) => ({ ...node })),
      }),
      /**
       * 「这一章此刻是什么时候」。本地只存作者重新钉过的那些章（见
       * `chapterTimePoints` 的声明），槽里同样放合并之后的样子，理由同 `chapterTexts`。
       */
      chapterTimePoints: queue.register<Record<string, string | null>>({
        read: () =>
          Object.fromEntries(
            chaptersRef.current.map((chapter) => [
              chapter.id,
              chapter.id in chapterTimePointsRef.current
                ? chapterTimePointsRef.current[chapter.id]
                : chapter.timePointId,
            ]),
          ),
        restore: (confirmed) => {
          chapterTimePointsRef.current = { ...confirmed };
          setChapterTimePoints(chapterTimePointsRef.current);
        },
        initial: Object.fromEntries(
          work.chapters.map((chapter) => [chapter.id, chapter.timePointId]),
        ),
      }),
      /**
       * 作品名。**一个字符串就是一整槽**：`PATCH /work` 只有 `title` 一个字段，
       * 这一片的全部内容就是包里那个名字，没有第二样东西要跟它一起回滚。
       */
      workTitle: queue.register<string>({
        read: () => workTitleRef.current,
        restore: (confirmed) => setTitle(confirmed),
        initial: work.title,
      }),
      storyLines: queue.register<StoryLine[]>({
        read: () => storyLinesRef.current,
        restore: (confirmed) =>
          setStoryLines(confirmed.map((line) => ({ ...line }))),
        initial: work.lines.map((line) => ({ ...line })),
      }),
      /**
       * 卷章。**这一槽只管结构**——新建一章。正文与整组节拍各有自己的槽
       * （`chapterTexts` / `beats`），一章的 `text`、`beats`、`wordCount`、
       * `version` 在本地**从不改动**：屏幕上的正文是 `drafts` 盖在 `chapter.text`
       * 之上、节拍是 `beatsByChapter` 盖在 `chapter.beats` 之上，盖的那一层都不在
       * 这里。所以把整个 `Chapter` 放回去，放回的是几个自始至终没动过的字段，压不
       * 到作者正在打的字。
       *
       * **哪天有谁开始就地改这份章表里的正文，这一槽就得收窄到结构字段**，否则一
       * 次不相干的回滚会把作者的字抹回载入那一刻。
       */
      chapters: queue.register<Chapter[]>({
        read: () => chaptersRef.current,
        restore: (confirmed) => setChapters(confirmed.map(copyChapter)),
        initial: work.chapters.map(copyChapter),
      }),
      /**
       * 卷，自成一槽（2026-09-12「+ 新增卷」起才有写入）。**只管卷这一张表本身**：卷纲在
       * `outlines`，卷底下有哪些章在 `chapters`。所以回滚一次建卷，放回去的只是少了那一卷的
       * 卷表，章和卷纲一个字都不碰。
       */
      volumes: queue.register<Volume[]>({
        read: () => volumesRef.current,
        restore: (confirmed) => setVolumes(confirmed.map(copyVolume)),
        initial: work.volumes.map(copyVolume),
      }),
      /**
       * 卷章纲目，自成一槽。见 `outlines` 的声明——它既不能借 `chapters`（那一槽
       * 只管结构），也不能借 `chapterTexts`（那一槽的已确认值要拿去重排正文 job）。
       *
       * `initial` 是两张空表：这一层是「作者改过的那些」的覆盖层，什么都没改过时
       * 它本来就是空的，落回去的就是载入时那份包里的字。
       */
      outlines: queue.register<OutlineDrafts>({
        read: () => outlinesRef.current,
        restore: (confirmed) => {
          outlinesRef.current = {
            volumes: { ...confirmed.volumes },
            chapters: { ...confirmed.chapters },
          };
          setOutlines(outlinesRef.current);
        },
        initial: { volumes: {}, chapters: {} },
      }),
    };
  }
  const chapterTextSlot = reservedSlotsRef.current.chapterTexts;
  const beatSlot = reservedSlotsRef.current.beats;

  const planSlot = reservedSlotsRef.current.planNodes;
  const timeSlot = reservedSlotsRef.current.timeNodes;
  const chapterTimePointSlot = reservedSlotsRef.current.chapterTimePoints;
  const workTitleSlot = reservedSlotsRef.current.workTitle;
  const storyLineSlot = reservedSlotsRef.current.storyLines;
  const chapterSlot = reservedSlotsRef.current.chapters;
  const volumeSlot = reservedSlotsRef.current.volumes;
  const outlineSlot = reservedSlotsRef.current.outlines;

  /** 失败横条里这一段纲目叫什么。 */
  const outlineLabel = (scope: "volume" | "chapter", id: string): string => {
    const found =
      scope === "volume"
        ? volumesRef.current.find((item) => item.id === id)
        : chaptersRef.current.find((item) => item.id === id);
    return found?.title ?? id;
  };

  /** 失败横条里这个节点叫什么。 */
  const nodeLabel = (id: string): string =>
    nodesRef.current.find((node) => node.id === id)?.title ?? "";

  const insertPlanNode = (
    targetLineId: string,
    parentId: string | null,
    position: number,
    givenId?: string,
    title = "新节点",
    fieldValues: Record<string, FieldValue> = {},
  ): string => {
    // 给了就用给的那个（理由见契约上那一段）。校验留给服务端：`plan.py` 的写入模型
    // 只收 ULID，形状不对是一次 422，会走队列自己的报错路，不在这里悄悄换一个。
    const id = givenId ?? ulid();
    const nextNode: PlanNode = {
      id,
      lineId: targetLineId,
      parentId,
      position,
      title,
      body: "",
      textRefs: [],
      timePointId: null,
      // 空的格子不存（同后端 `create_plan_node`）。
      fieldValues: mergeNodeValues({}, fieldValues),
    };
    const placed = insertNodeAt(nodesRef.current, nextNode, position);
    setPlanNodes(placed);
    // 记下建它之前选中的是谁：这一笔没存住、回滚把它撤掉时，选中回到那里（见 planNodes 那一槽的 `restore`）。
    selectionBeforeInsertRef.current.set(id, nodeId);
    setNodeId(id);
    /**
     * 发出去的是**落定之后**的 position，不是调用方给的那个数。
     *
     * `insertNodeAt` 把越界的插入点夹到兄弟组两端，而服务端 `_insert_at`
     * （`backend/plan.py:118`）对同一个范围是**拒绝**而不是夹。原样转发，一次界
     * 外插入就会在屏幕上成功、在包里 422——两边对同一个动作给出不同答案，正是
     * 乐观更新最难查的一类。读回来而不是在这里再夹一次：夹的规则只该有一份。
     */
    const stored = placed.find((node) => node.id === id) ?? nextNode;
    planSlot.write({
      /**
       * **body 里没有 `textRefs`。** 写入模型是 `extra="forbid"`，多一个键就是
       * 422；而新节点本来也不带对应正文——每一处是它自己的一行，走自己的路由。
       * 所以这里逐个字段点名，而不是把手上那个 `PlanNode` 摊开：日后给领域对象
       * 加一个字段，不会顺手把它捎进请求里。
       */
      send: () =>
        createPlanNode({
          id: stored.id,
          lineId: stored.lineId,
          parentId: stored.parentId,
          position: stored.position,
          title: stored.title,
          body: stored.body,
          timePointId: stored.timePointId,
          fieldValues: stored.fieldValues,
        }),
      confirm: (held) => insertNodeAt(held, copyPlanNode(stored), stored.position),
      describe: { scope: "计划树", subject: stored.title, action: "create" },
    });
    /**
     * **同步返回 id。** 大纲回车建完当场把光标放进去打字（~~`ensureChildAndDrill` 建完子节点当场选中并下钻~~，横向卡片 2026-10-06
     * 取消了），改成等服务端发号手感就垮了。id 由前端发号（ULID，与服务端 `_validate_id` 认的
     * 是同一套字母表），`send` 里不等任何东西。
     */
    return id;
  };

  /**
   * 起作品名（AC2）。
   *
   * 空包载入时叫「还没起名」——那是个占位，不是名字。所以这里是 `write` 不是
   * `patch`：`PATCH /work` 只有 `title` 一个字段，一次起名就是一整次写，没有第二
   * 个字段要跟它合并，也没有「一边打字一边发」的防抖账要算（作者在输入框里按下
   * 确认才走到这儿）。
   *
   * 空名不发。后端收 `""` 会存下来，而屏幕上一个没有名字的作品和一个还没起名的
   * 作品长得一样——同 `addBeat`，空标题在会话这一层就挡掉。
   */
  /**
   * 点一下锁（作者 10-21「锁定」）。**前端不算谁加谁减**：没锁的加并清掉子孙的、自己的删、继承来的删祖先锁并沿路给兄弟补锁——那一套
   * 是后端在一个事务里算的（`POST /locks/toggle`），回这一下之后的全部显式锁，这里整份换上再重画。
   *
   * 乐观的只有被点的那一个：`locked` 是点之前它显示的样子（有效锁，自己的或继承来的），在途时它显示成反过来那样（`lockPending`）；
   * 回包到了整份换 `locks`，失败就什么都没换过、只清掉那一格（`locks` 回滚到已确认的那一份）。
   */
  const toggleLock = (ref: LockRef, locked: boolean) => {
    const key = lockKey(ref);
    const body = { kind: ref.kind, id: ref.id, versionKey: ref.versionKey || null };
    setLockPending((held) => ({ ...held, [key]: !locked }));
    let landed: LockRef[] = [];
    lockSlot.write({
      send: async () => {
        const answered = await postLockToggle(body);
        if (!answered.ok) return answered;
        landed = answered.locks.map((one) => ({ ...one }));
        setLocks(landed.map((one) => ({ ...one })));
        return { ok: true, revision: answered.revision };
      },
      confirm: () => landed.map((one) => ({ ...one })),
      describe: { scope: "锁定", action: "update" },
      settled: () =>
        setLockPending((held) => {
          if (!(key in held)) return held;
          const next = { ...held };
          delete next[key];
          return next;
        }),
    });
  };

  /**
   * 换档（三个模式，作者 10-26）。乐观先改，`PUT /ai-mode` 没写成就放回去（写入失败那一套照常报）。只写这一格：各条锁、作品一个字不动。
   * 换到「允许修改」的两种时 `editMode` 跟着改（后端也这么记，直接点「允许修改」沿用它）。写成了记一笔换档（`modeChanges`，`at` 用后端回的那一刻）。
   * ~~开 / 关全局锁定~~（作者 10-21，`PUT /global-lock`）。
   */
  const setAiMode = (mode: AiMode) => {
    const was = aiModeRef.current;
    if (was.mode === mode) return;
    setAiModeLocal({ mode, editMode: mode === "readonly" ? was.editMode : mode, updatedAt: was.updatedAt });
    let answered: AiModeState | null = null;
    aiModeSlot.write({
      send: async () => {
        const result = await putAiMode(mode);
        if (!result.ok) return result;
        answered = result.state;
        // 写成了才记；`at` 是后端那一刻（`updatedAt`），和库里那几行同一个钟。后端说没变（`updatedAt` 没有）就不记。
        const at = result.state.updatedAt;
        if (at !== null) setModeChanges((changes) => [...changes, { at, from: was.mode, to: result.state.mode }]);
        // 换档不改作品：回包里没有 revision，交回当下那一个（同 6161 那一笔）。队列一笔一笔排着发，不会盖掉别人的。
        return { ok: true, revision: revisionRef.current };
      },
      confirm: (held) => answered ?? held,
      describe: { scope: "AI 模式", action: "update" },
    });
  };

  const setWorkTitle = (rawTitle: string) => {
    const title = rawTitle.trim();
    if (title === "") return;
    // 名字没变不发（NOWRITE，作者 12-25）：点开书名什么都不改、按回车或点去别处，原来照样发一笔 `PATCH /work`——后端那一下是改书，打「当天第一次改动前」
    // 的点、记今日起点，章字数旁就多出「今日 0」。比的是屏幕上这一份（`workTitleRef`，还没落定的那一笔也算），同 `renameNoteFolder`「名字没变不发」。
    if (title === workTitleRef.current) return;
    setTitle(title);
    workTitleSlot.write({
      send: (base) => patchWork(base === undefined ? { title } : { title, base: { title: String(base.title ?? "") } }),
      baseCheck: {
        cell: "workTitle",
        label: "作品名",
        base: (held) => ({ title: held }),
        adopt: (_held, current) => String(current.title ?? ""),
        show: (current) => setTitle(String(current.title ?? "")),
      },
      confirm: () => title,
      describe: { scope: "作品", subject: title, action: "update" },
    });
  };

  /**
   * 建一条故事线（AC3）。
   *
   * **建完当场把 `lineId` 指过去。** 空包上作者按这一下就是为了开始排计划，建完
   * 停在「没有选中」，和没建是同一个屏幕；而 `insertPlanNode` 的写入边界正是靠
   * `lineId` 有没有值决定发不发请求（见 `VariantA.tsx` 的 `insert`）——不指过去，
   * 插入位就还是那个什么都不发的样子。
   *
   * 这段因果链一度**只写在这里、没有走通**：计划页当时另有一份自己的活动线，
   * 这一句指过去了它也不跟。AC9 钉的就是这条链的另一头。
   */
  const createStoryLine = (title: string): string => {
    const id = ulid();
    const line: StoryLine = {
      id,
      // 追加在末尾。线是一个平列表，没有兄弟组的夹取问题，所以 position 就是当下
      // 的条数——不需要像 `insertPlanNode` 那样读回落定之后的值。
      position: storyLinesRef.current.length,
      title,
      color: firstStoryLineColor,
      // 作者在左栏新建的线：作用描述、节点模板都是空的，之后在线的设置里写（C2 B 步）。
      description: "",
      fields: [],
    };
    setStoryLines([...storyLinesRef.current, { ...line }]);
    setLineId(id);
    storyLineSlot.write({
      // 六个字段全是必填（后端 `StoryLineCreate`），逐个点名而不是把 `line` 摊
      // 开：日后给领域对象加字段不会顺手捎进请求里。同 `insertPlanNode`。
      send: () =>
        sendCreateStoryLine({
          id: line.id,
          position: line.position,
          title: line.title,
          color: line.color,
          description: line.description,
          fields: line.fields,
        }),
      confirm: (held) => [...held, { ...line }],
      describe: { scope: "故事线", subject: line.title, action: "create" },
    });
    return id;
  };

  /**
   * 删一条故事线，连它底下的计划节点、和这些节点身上的每一处对应正文一起。
   *
   * 四步和 `deleteChapter` 是同一套，顺序同样是全部要点：先 `queue.flush()`（这条
   * 线底下的节点上可能还压着没发出去的标题或正文，先删后写那一笔回来是 404，规格
   * 2.4）、再 `await` 一次预检、拿到数才问作者、作者点头才动手。取消时**一个字节都
   * 不写**。
   *
   * **对账那一份要在清空之前算，而且要把对应正文算进去**：后端 `delete_story_line`
   * 回的 `deleted` 是「线 + 整批节点 + 整批对应正文」，只拿线自己去比，「服务端多删
   * 了几处 / 少删了几处」永远看不出来——那种对账不可能变红
   * （`docs/spec/guides/can-this-check-fail.md`）。
   *
   * **选中落在哪，三个 setter 一起动。** 切线这件事在界面上一直是
   * `setLineId` + `setPlanFocus(null)` + `setNodeId(根层第一个)` 成对调的（见
   * `VariantA.tsx` 那排线胶囊），只改其中一个就会留下一个指向已经不存在的线的
   * `planFocusId`，而它恰好会把 `activeLineId` 拽回被删掉的那条线上——那是一次看不
   * 见的复活。落点照删章那一条：接在它后面的那条线，它是最后一条就退回前一条，一条
   * 都不剩才是 `null`。
   */
  const deleteStoryLine = async (
    targetLineId: string,
    ask: (impact: StoryLineDeleteImpact | null) => boolean,
    option: TombstoneWrite = {},
  ): Promise<boolean | WriteRefusal> => {
    const doomed = storyLinesRef.current.find(
      (line) => line.id === targetLineId,
    );
    if (doomed === undefined) return refuse("这条故事线已经不在了");
    queue.flush();

    const load = await fetchStoryLineDeleteImpact(targetLineId);
    if (!ask(load.ok ? load.value : null)) return false;

    const heldLines = storyLinesRef.current;
    const heldNodes = nodesRef.current;
    const doomedNodes = heldNodes.filter(
      (node) => node.lineId === targetLineId,
    );
    const expected = [
      targetLineId,
      ...doomedNodes.map((node) => node.id),
      ...doomedNodes.flatMap((node) => node.textRefs.map((ref) => ref.id)),
    ];

    /**
     * `position` 是线在这张平列表里的序号，删完之后后端会把活下来的重编一遍
     * （`_set_order`），这一端跟着编，好让手上这张表和「现在重开一次这个包会读到
     * 什么」是同一张。
     *
     * **这一处和删章那一处不是同一个理由，别照抄那句话。** 删章要重编是因为
     * `createChapter` 拿邻居的 `position + 1` 当新位置，留着空档下一次新建就撞进一个
     * 被占掉的序号；建线不读这个数——`createStoryLine` 送的是「当下有几条线」
     * （`storyLinesRef.current.length`），编不编都不会撞。所以这几行**没有一个今天
     * 能变红的判据**：全仓读 `line.position` 的只有 `createStoryLine` 自己刚算出来的
     * 那一个。留着是写给下一个开始读它的人的，不是写给今天的测试的。
     */
    const survivors = heldLines.filter((line) => line.id !== targetLineId);
    const nextLines = survivors.map((line, position) => ({ ...line, position }));
    const nextNodes = heldNodes.filter((node) => node.lineId !== targetLineId);
    setStoryLines(nextLines);
    setPlanNodes(nextNodes);

    const at = heldLines.findIndex((line) => line.id === targetLineId);
    const fallback = survivors[at] ?? survivors[at - 1];
    if (lineId === targetLineId) {
      setLineId(fallback?.id ?? null);
      setPlanFocusId(null);
      setNodeId(
        fallback === undefined
          ? null
          : (nextNodes
              .filter(
                (node) =>
                  node.lineId === fallback.id && node.parentId === null,
              )
              .sort((a, b) => a.position - b.position)[0]?.id ?? null),
      );
    } else {
      // 光标不在这条线上，但焦点或选中仍可能落在它底下的某个节点上——那两个指针指
      // 向的行刚刚没了，留着就是 `activeLineId` 会自己跳回来。
      const gone = new Set(doomedNodes.map((node) => node.id));
      if (planFocusId !== null && gone.has(planFocusId)) setPlanFocusId(null);
      if (nodeId !== null && gone.has(nodeId)) setNodeId(null);
    }

    /** **一次写入动到两个槽**（故事线、计划节点），所以走 `queue.write`（规格 2.5）。 */
    queue.write({
      send: async () => {
        const answered = await deleteStoryLineWrite(targetLineId, { tombstone: option.tombstone });
        if (!answered.ok) return answered;
        const got = [...answered.deleted].sort();
        const want = [...expected].sort();
        if (got.length !== want.length || got.some((x, i) => x !== want[i])) {
          return {
            ok: false,
            failure: {
              kind: "cascade_mismatch",
              detail: `服务端删掉的是 ${got.join("、")}，这边清掉的是 ${want.join("、")}。`,
            },
          };
        }
        // 对账过了才交墓碑（同 `deleteChapter`）。
        handTombstone(option, answered);
        return { ok: true, revision: answered.revision };
      },
      // 在已确认值上做同样的删（BASECHECK F2，理由同 `deleteChapter`：屏幕上那一份是等 `delete-impact` 回来以后才读的）。
      confirm: () => {
        storyLineSlot.amend((confirmed) =>
          confirmed.filter((line) => line.id !== targetLineId).map((line, position) => ({ ...line, position })),
        );
        planSlot.amend((confirmed) => confirmed.filter((node) => node.lineId !== targetLineId).map(copyPlanNode));
      },
      describe: { scope: "故事线", subject: doomed.title, action: "delete" },
    });
    return true;
  };

  /**
   * 建一章（AC5）。
   *
   * **建完当场把 `chapterId` 指过去**，理由同上：作者按〔＋新建章〕是要开始写这
   * 一章，建完不切过去，和一个没有 `onClick` 的装饰按钮在屏幕上是同一个样子。
   *
   * 名字过一道 `normalizeChapterTitle`：号归系统管（作者 2026-09-10），章名里不许
   * 写号。~~今天唯一的调用点传的是写死的「新的一章」（`VariantAWrite.tsx` 的〔＋新建
   * 章〕）~~ 今天的调用点（每一组末尾那一行「＋ 添加章」、空书引导那颗「建第一章」，都在
   * `VariantAWrite.tsx`，走同一条 `createUnnamedChapterIn`）传的都是写死的「未命名」（`UNNAMED_CHAPTER`；
   * ~~「新的一章」~~ 2026-10-05 起不再用），剥不掉任何东西；但这是 session 接口上对外的一个口子，剥这一下
   * 是给下一个调用点准备的，不是给今天这几个。
   *
   * 剥完是空串就**原样传下去**，不在这里兜底成「未命名」：`createChapter` 得还一个
   * id 回去，没有「什么都不做」这个选项，而编一个名字是替作者做主。抬头那边空名有
   * 兜底（`chapterName === "" ? "未命名"`），真要挡得由调用方在按下去之前挡。
   */
  const createChapter = (rawTitle: string, volumeId: string | null): string => {
    const title = normalizeChapterTitle(rawTitle);
    const id = ulid();
    /**
     * 落点：~~**全书最后一格**。~~ **调用方指定的那一卷的末尾**（`volumeId`；`null` 是
     * 「未分卷」那一组）。
     *
     * ~~建在当前章所在的那一卷里、位置接在当前章后面；没有当前章、或当前章本来就
     * 在卷外，才落到卷外那一组的末尾（`design.md:79-80`，判据 AC10）。~~
     *
     * ~~**作者 2026-09-09 实测把这条规则推翻了**~~（09-09 那一条自己也在 09-12 被入口
     * 改版带着换掉了，见下面），原话：「点击新建章时应该在最后添加
     * 新一章。且目前新建章节后，编号出现冲突：正文标题处不会分配章节号，缺少第X章；
     * 左侧栏直接重现冲突编号。」
     *
     * 撞号是落点在中间直接带出来的：新建的一章标题里没有作者写的「第X章」，
     * `chapterHeading` 于是退到「它在书里排第几」；把它插进中间，**它后面每一章的
     * 叙述序号都往后挪了一格，而它们标题里写着的号一个都没挪**——站在第一章上新建，
     * 新章退出来的号是 2，第二章标题里写着的也是 2，侧栏两行都印 2。落在最后就没有
     * 这回事：它排在所有已有章之后，谁的序号都不会被它挪动。
     *
     * ~~「最后一格」取的是 `volumeBuckets` 的最后一桶——侧栏那棵树画的就是它，而它和
     * `buildNarrativeOrder` 是同一个顺序（卷按 `volumes` 排、卷内按 `chapters` 数组
     * 排、认不到卷的章排在所有卷之后），所以「树上最后那一行」和「叙述序号最大的那
     * 一章」是同一格，不必在这里再排一次。~~ 2026-09-12 起不再挑「最后一桶」，见下面。
     *
     * ~~空包一桶都没有，于是落 `volumeId: null`，也就是侧栏那个「未分卷」桶（岔路
     * B-甲）：为了建第一章先逼作者建一个卷，是在开工的门槛上再加一层。~~
     *
     * **作者 2026-09-12 改了入口**：「现在原本的+改成「+ 新增卷」，点击后弹出窗口新建卷名。
     * 在卷上最右侧添加+号，点击+号后在该卷结尾新增章节。」所以落点跟着入口走：点的是哪一卷
     * 上的〔＋〕，就落在哪一卷的末尾——调用方递 `volumeId`，这里不再自己挑「最后一桶」。
     * 「未分卷」那一组照作者同一天的另一句：「一个卷都没有时，章建进「未分卷」；有了卷以后
     * 只建进卷里。」——书里没有卷时空书引导那颗「建第一章」和「未分卷」那一行的〔＋〕递
     * `null`；有了卷，界面上就不再有递 `null` 的入口。岔路 B-甲（第一章不必先建卷）因此照旧
     * 成立。
     *
     * **代价，量过的**：章号只看「它在书里排第几」（`chapterHeading` 读 `buildNarrativeOrder`：
     * 卷按 `volumes` 排、卷内按章表数组排、认不到卷的排在所有卷之后）。在卷一末尾建一章，
     * **排在它后面的每一章**——卷二及以后每一卷、以及「未分卷」里的每一章——号都往后挪一格。
     * 09-09 那条担心的是「撞号」：两行印同一个号，成因是标题里写着的号没跟着位置挪。
     * 2026-09-10 起章名里不许写号（`normalizeChapterTitle`：新建 / 改名 / 导入三个口子都剥，
     * 旧数据由后端 schema migration 5 洗掉），号只剩位置这一个来源，所以现在是**挪号、不撞
     * 号**。守卫是 `volume-entry.test.tsx` 那条「在卷一末尾建一章：卷二每一章的号往后挪一
     * 格，没有两行同号」。
     */
    /**
     * 递一个**必定越界**的数进去，意思就是「那一卷的末尾」。
     *
     * `position` 是卷内序号、每卷从 0 重新数（`types.ts` 的 `Chapter.position`），
     * 而全书章数一定不小于任何一卷的章数。`insertChapterAt` 会把越界的插入点夹到卷
     * 的两端，发出去的是**夹过之后读回来**的那个数（见下面的 `stored`）。这里不自己
     * 数一遍那一卷有几章：夹的规则只该有一份，两处各数一次，迟早有一处先学会别的
     * 算法。
     */
    const position = chaptersRef.current.length;
    const chapter: Chapter = {
      id,
      volumeId,
      position,
      title,
      // 字数是服务端从正文算的、`version` 是服务端每次存正文时推的（`types.ts`），
      // 一章刚建出来两样都还没有；正文和节拍各走各的路由，所以这里都是空的。
      wordCount: 0,
      version: 0,
      timePointId: null,
      // 新建的一章是草稿（CHAPTERSTATE）。
      status: "draft",
      // 空串就是「还没写」章纲（`types.ts` 的 `Chapter.outline`），新建的一章当然还没写。
      outline: "",
      beats: [],
      text: "",
    };
    const placed = insertChapterAt(
      chaptersRef.current,
      copyChapter(chapter),
      position,
    );
    setChapters(placed);
    // 走 `goToChapter` 而不是裸 `setChapterId`：新建也是一次「离开当前这一章」，
    // 等在防抖里的正文要先发出去（规格 2.4）。
    goToChapter(id);
    /**
     * 发出去的是**落定之后**的 position，不是上面算的那个数——同 `insertPlanNode`：
     * `insertChapterAt` 把越界的插入点夹到卷的两端，服务端 `_insert_at`
     * （`design.md §4.1` 钉的口径）对同一个范围是拒绝而不是夹。读回来而不是在
     * 这里再夹一次：夹的规则只该有一份。
     */
    const stored = placed.find((item) => item.id === id) ?? chapter;
    chapterSlot.write({
      // 写入模型是 `extra="forbid"`，把手上这个 `Chapter` 摊开就是 422——契约只有
      // 四个字段（任务 `design.md §4.1`）。
      send: () =>
        sendCreateChapter({
          id,
          volumeId: stored.volumeId,
          position: stored.position,
          title,
        }),
      confirm: (held) => insertChapterAt(held, copyChapter(stored), stored.position),
      describe: { scope: "卷章", subject: title, action: "create" },
    });
    return id;
  };

  /**
   * 采纳一条「新添一章」提议时建的那一章（`design-proposal-cards.md` §2 表第 3 行）。
   *
   * **另写一条，而不是给 `createChapter` 加参数**——和 `insertWritingRule`（加了个可选第二
   * 参）相反，因为这里差的不是两格，是四件事：
   *
   * 1. **id 由调用方给**（后端提议那一刻铸好的，`design.md §10`），不自己铸；
   * 2. **落点是一个确切的槽**（接线层从 `afterId` 换来的），不是「那一卷的末尾」；
   * 3. 正文与章纲**跟着一起发**（`ChapterCreate` 的 `text` / `outline`），而侧栏建章那条路
   *    一格都不发——发了就是把 `POST /chapters` 的请求体改了；
   * 4. **建完不切过去**（§9.1 第 1 条：采纳之后光标不跳到新那一章——作者可能正在别处写）。
   *
   * 第 4 条还顺带钉住一处顺序：`createChapter` 是先 `goToChapter` 再排那一笔 `POST`，而
   * `goToChapter` 会把等在防抖里的正文先发出去。把两条揉进一个函数，那次 flush 的位置就会
   * 跟着参数漂——而侧栏建章那条路的行为**一个字不许变**（它那几条测试一字未改）。
   *
   * 先 `queue.flush()` 同 `insertMaterial`：`position` 在服务端是 `UNIQUE`，它拿包里已存的
   * 那些校验——先把等着的发出去，这一次才是对着同一份状态算的（规格 2.4）。
   */
  const addChapter = (spec: ChapterSeed): void => {
    queue.flush();
    const chapter: Chapter = {
      id: spec.id,
      volumeId: spec.volumeId,
      position: spec.position,
      title: spec.title,
      // 字数是服务端从正文算的、`version` 是服务端每次存正文时推的（`types.ts`），
      // 一章刚建出来两样都还没有。
      wordCount: 0,
      version: 0,
      // 新添的一章是草稿（CHAPTERSTATE）。
      status: "draft",
      // 新添的一章不钉时刻——撤回判定也要求它是 `null`（§5.2）。
      timePointId: null,
      outline: spec.outline,
      beats: [],
      text: spec.text,
    };
    const placed = insertChapterAt(
      chaptersRef.current,
      copyChapter(chapter),
      spec.position,
    );
    setChapters(placed);
    /**
     * 发出去的是**落定之后**的 position，同 `createChapter`：`insertChapterAt` 把越界的插入
     * 点夹到卷的两端，而服务端 `_insert_at` 对同一个范围是拒绝而不是夹。读回来、不在这里再
     * 夹一次——夹的规则只该有一份。
     */
    const stored = placed.find((item) => item.id === spec.id) ?? chapter;
    chapterSlot.write({
      send: () =>
        sendCreateChapter({
          id: spec.id,
          volumeId: stored.volumeId,
          position: stored.position,
          title: spec.title,
          // **这两格是这条路独有的。** 后端把它们写成了 `X | None = None`
          // （`design.md §6.1.8` 第 17 条），所以是可选键，侧栏建章那条路一格都不发。
          text: spec.text,
          outline: spec.outline,
        }),
      confirm: (held) => insertChapterAt(held, copyChapter(stored), stored.position),
      describe: { scope: "卷章", subject: spec.title, action: "create" },
    });
  };

  /**
   * 建一卷（作者 2026-09-12：「现在原本的+改成「+ 新增卷」，点击后弹出窗口新建卷名。」）。
   *
   * **排在所有卷的最后**：`position` 发的就是眼下的卷数。后端 `POST /volumes` 对越界是钳到
   * 末尾（和建章那条拒绝越界不一样），但这一侧不靠那一下——发出去的本来就是末尾那一格的号。
   *
   * 卷名只去首尾空白，**不剥「第X卷」**：卷名今天没有规范化规则，作者没裁（章名那条是
   * 2026-09-10 专门裁的）。去完为空就什么都不做、回 `null`——服务端对空标题回 422，这一道
   * 挡在它前面，不让作者看着一卷冒出来又被弹回去。
   *
   * 走写入链上卷那一槽，形状照 `createChapter`：先乐观放进本地、再排一笔 `POST`、确认时往
   * 已确认值上补同一卷。修订历史由后端全局的 `history_write_guard` 记（和建章同形状），这一
   * 侧不另记。
   */
  const createVolume = (rawTitle: string): string | null => {
    const title = rawTitle.trim();
    if (title === "") return null;
    const id = ulid();
    const volume: Volume = { id, position: volumesRef.current.length, title, outline: "" };
    setVolumes([...volumesRef.current, copyVolume(volume)]);
    volumeSlot.write({
      send: () => sendCreateVolume({ id, position: volume.position, title }),
      confirm: (held) => [...held, copyVolume(volume)],
      describe: { scope: "卷章", subject: title, action: "create" },
    });
    return id;
  };

  /**
   * 采纳「故事线新增」、撤回「故事线删除」建的那一条线（提议卡 fe-newkinds）。**和 `createStoryLine` 是两条路**，三处不同：
   * id 由外面给（后端提议那一刻铸好的，或撤回记录里那一个——另铸一个，采纳绑定当场 422，撤回也删不到它）、落点是确切的槽、
   * 建完**不切过去**（作者可能正在别处写，同 `addChapter`）。
   *
   * `position` 是槽号，后端 `create_story_line` 按它插入、其后顺延（`_insert_at`），本地照同一个规矩摆（`placeInOrder`）。
   * 「排在谁后面」换成槽号是接线层的事——会话这一层不认识那个词（同 `addChapter`）。
   */
  const addStoryLine = (spec: {
    id: string;
    position: number;
    title: string;
    color: string;
    description?: string;
    fields?: FieldDef[];
  }): void => {
    const line: StoryLine = {
      id: spec.id,
      position: spec.position,
      title: spec.title,
      color: spec.color,
      // 提议里写好的作用描述、套好的节点模板（C2 B 步），字段 id 原样：同一轮里挂在这条线上的节点的值按这些 id 存。
      description: spec.description ?? "",
      fields: normalizeTemplate(spec.fields ?? []),
    };
    setStoryLines(placeInOrder(storyLinesRef.current, line));
    storyLineSlot.write({
      // 六个字段全是必填（后端 `StoryLineCreate`），逐个点名，理由同 `createStoryLine`。
      send: () =>
        sendCreateStoryLine({
          id: line.id,
          position: line.position,
          title: line.title,
          color: line.color,
          description: line.description,
          fields: line.fields,
        }),
      confirm: (held) => placeInOrder(held, { ...line }),
      describe: { scope: "故事线", subject: line.title, action: "create" },
    });
  };

  /**
   * 给一条故事线改名（采纳 / 撤回「故事线修改」）。**名字原样发**，不去首尾空白：采纳绑定比的是
   * `application.after.title == payload.title`（后端 `_check_ordered_owner_application`），这一端动一个字，库里存下的就不是
   * 采纳记录里那一份。空名挡掉（后端提议那一刻已经拒过，这一道是底线）。
   */
  const renameStoryLine = (targetLineId: string, title: string): WriteRefusal | undefined => {
    if (title.trim() === "") return refuse("线名改不成空的");
    if (!storyLinesRef.current.some((line) => line.id === targetLineId)) return refuse("这条故事线已经不在了");
    setStoryLines(storyLinesRef.current.map((line) => (line.id === targetLineId ? { ...line, title } : line)));
    storyLineSlot.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: (base) => updateStoryLineWrite(targetLineId, base === undefined ? { title } : { title, base: { title: String(base.title ?? "") } }),
      baseCheck: rowBase<StoryLine, undefined>({
        cell: `storyLine:${targetLineId}`,
        label: `故事线「${storyLinesRef.current.find((line) => line.id === targetLineId)?.title ?? title}」`,
        id: targetLineId,
        keys: () => ["title"],
        screen: { read: () => storyLinesRef.current, write: setStoryLines },
      }),
      confirm: (held) => held.map((line) => (line.id === targetLineId ? { ...line, title } : line)),
      describe: { scope: "故事线", subject: title, action: "update" },
    });
  };

  /**
   * 故事线的作用描述（C2 B 步）。打字走合并器（同分类描述 `setCardCategoryDescription`）：静止 300ms 或失焦时发一次，同一条线上连着打的
   * 合成一次 PATCH。**原样发**，不去首尾空白：采纳「改作用描述」的记录比的是 `after.description == payload.description`（提议那一侧已经
   * 去过了）。
   */
  const setStoryLineDescription = (targetLineId: string, description: string, failure?: FailureMode): WriteRefusal | undefined => {
    const line = storyLinesRef.current.find((one) => one.id === targetLineId);
    if (line === undefined) return refuse("这条故事线已经不在了");
    setStoryLines(storyLinesRef.current.map((one) => (one.id === targetLineId ? { ...one, description } : one)));
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）传 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? "keep";
    storyLineSlot.patch<{ description: string }>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      key: mode === "keep" ? `story-line:${targetLineId}:description` : `${`story-line:${targetLineId}:description`}:once`,
      merge: () => ({ description }),
      send: (merged, base) => updateStoryLineWrite(targetLineId, base === undefined ? merged : { ...merged, base: { description: String(base.description ?? "") } }),
      baseCheck: rowBase<StoryLine, { description: string }>({
        cell: `storyLine:${targetLineId}:description`,
        label: `故事线「${line.title}」的作用描述`,
        id: targetLineId,
        keys: () => ["description"],
        screen: { read: () => storyLinesRef.current, write: setStoryLines },
      }),
      confirm: (held, merged) => held.map((one) => (one.id === targetLineId ? { ...one, ...merged } : one)),
      describe: { scope: "故事线", subject: line.title, action: "update" },
    });
    return undefined;
  };

  const checkStoryLineFields = (targetLineId: string, fields: FieldDef[]) =>
    fetchStoryLineFieldsImpact(targetLineId, normalizeTemplate(fields));

  /** 全书节点的值照 `droppedNodeValues` 清（删字段 / 删选项确认之后；纯函数，`confirm` 里也用它）。 */
  const withDroppedNodeValues = (list: readonly PlanNode[], before: FieldDef[], after: FieldDef[]): PlanNode[] =>
    // 值按字段 id 存，字段 id 全书只属于这一条线：挪到别的线上、还留着这条线的值的节点也一起清，同后端。
    list.map((node) => {
      const kept = droppedNodeValues(node.fieldValues, before, after);
      return Object.keys(kept).length === Object.keys(node.fieldValues).length &&
        Object.entries(kept).every(([key, value]) => node.fieldValues[key] === value)
        ? node
        : { ...node, fieldValues: kept };
    });

  const setStoryLineFields = (
    targetLineId: string,
    fields: FieldDef[],
    options?: { dropValues?: boolean; askDrop?: (impact: StoryLineFieldsImpact) => Promise<boolean> },
  ): WriteRefusal | undefined => {
    const line = storyLinesRef.current.find((one) => one.id === targetLineId);
    if (line === undefined) return refuse("这条故事线已经不在了");
    const problem = templateProblem(fields);
    if (problem !== null) return refuse(problem);
    const next = normalizeTemplate(fields);
    const before = line.fields;
    // 不许改类型（同一个 id 换类型）：编辑组件本来就不给改，这里再挡一道（后端也是 422）。
    if (next.some((field) => before.some((old) => old.id === field.id && old.type !== field.type))) {
      return refuse("字段的类型不能直接改：删掉这个字段再加一个新的。");
    }
    const dropValues = options?.dropValues === true;
    // 字段表和屏幕上这一份一样（打开字段编辑什么都没改就点了确定）：不发（NOWRITE 返工 2）。按下这一刻和屏幕上比——前一笔还在路上时屏幕已经是那一笔的样子，挪回去照样不一样、照发。
    if (sameValue(next, before)) return undefined;
    queue.flush();
    const nextLines = storyLinesRef.current.map((one) => (one.id === targetLineId ? { ...one, fields: next } : one));
    setStoryLines(nextLines);
    const send = () =>
      updateStoryLineWrite(targetLineId, dropValues ? { fields: next, dropValues: true } : { fields: next });
    const describe = { scope: "故事线", subject: line.title, action: "update" } as const;
    const askDrop = options?.askDrop;
    if (!dropValues && askDrop !== undefined) {
      /*
        采纳 AI「改故事线的设置」那一路（EXP-BATCH4 P2，同 `setCardCategoryFields` 那一段）：不带 `dropValues` 发，后端 409 会清掉节点上的值就照回包的数
        问作者；确认了本地节点上的值照同一条规矩清、带上再发一次，取消就照样回滚、不挂横条。会动到两个槽（模板、节点上的值），同下面那一路走 `queue.write`。
      */
      let dropping = false;
      queue.write({
        send: async () => {
          let result = await patchStoryLineFieldsWrite(targetLineId, { fields: next });
          if (!result.ok && "impact" in result) {
            if (!(await askDrop(result.impact))) return result;
            dropping = true;
            setPlanNodes(withDroppedNodeValues(nodesRef.current, before, next));
            result = await patchStoryLineFieldsWrite(targetLineId, { fields: next, dropValues: true });
          }
          return result;
        },
        confirm: () => {
          storyLineSlot.amend((held) => held.map((one) => (one.id === targetLineId ? { ...one, fields: next } : one)));
          if (dropping) planSlot.amend((held) => withDroppedNodeValues(held, before, next).map(copyPlanNode));
        },
        answered: (failure) => failure.kind === FIELD_VALUES_WOULD_DROP,
        describe,
      });
      return undefined;
    }
    if (!dropValues) {
      storyLineSlot.write({
        send,
        confirm: (held) => held.map((one) => (one.id === targetLineId ? { ...one, fields: next } : one)),
        describe,
      });
      return undefined;
    }
    /** **一次写入动到两个槽**（故事线的模板、全书节点上被清掉的值），同 `deleteStoryLine` 走 `queue.write`。 */
    setPlanNodes(withDroppedNodeValues(nodesRef.current, before, next));
    queue.write({
      send,
      // 拿着已确认值改那几格（`amend`）：本地状态里别的线、别的节点可能压着还没发出去的字，整份拼进去就替它们打了「已经进包」的包票。
      confirm: () => {
        storyLineSlot.amend((held) => held.map((one) => (one.id === targetLineId ? { ...one, fields: next } : one)));
        planSlot.amend((held) => withDroppedNodeValues(held, before, next).map(copyPlanNode));
      },
      describe,
    });
    return undefined;
  };

  /**
   * 全书故事线换一份完整的新顺序（采纳 / 撤回「故事线移动」）。顺序由接线层从「排在谁后面」现拼（同 `relocateChapter`）。
   * 先 `queue.flush()`：服务端拿**已存的**那一组校验「每一条恰好一次」，合并器里压着的先发出去，两边才对着同一份。
   */
  const reorderStoryLines = (orderedIds: readonly string[]): void => {
    const order = [...orderedIds];
    const moved = storyLinesRef.current.find((line, index) => order[index] !== line.id);
    queue.flush();
    setStoryLines(reorderById(storyLinesRef.current, order));
    storyLineSlot.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: () => reorderStoryLinesWrite({ lineIds: order }),
      confirm: (held) => reorderById(held, order),
      describe: { scope: "故事线", subject: moved?.title ?? "故事线顺序", action: "move" },
    });
  };

  /**
   * 采纳「卷新增」、撤回「卷删除」建的那一卷。**和 `createVolume` 是两条路**，理由同 `addStoryLine`：id 由外面给、落点是确切的槽、
   * 不切过去。
   *
   * **分两笔写**（be 接口说明 §2）：`POST /volumes` 的请求体键集合被 `contract.ts` 的 `_VolumeCreateBodyKeys` 钉死成三格、不带
   * 卷纲，所以卷纲不空再走一笔 `PUT /volumes/{id}/outline`（`setOutlineText`，同一条链、排在建卷之后发）。
   */
  const addVolume = (spec: { id: string; position: number; title: string; outline: string }): void => {
    const volume: Volume = { id: spec.id, position: spec.position, title: spec.title, outline: "" };
    setVolumes(placeInOrder(volumesRef.current, copyVolume(volume)));
    volumeSlot.write({
      send: () => sendCreateVolume({ id: volume.id, position: volume.position, title: volume.title }),
      confirm: (held) => placeInOrder(held, copyVolume(volume)),
      describe: { scope: "卷章", subject: volume.title, action: "create" },
    });
    if (spec.outline !== "") setOutlineText("volume", volume.id, spec.outline);
  };

  /** 给一卷改名（采纳 / 撤回「卷修改」）。名字原样发，理由同 `renameStoryLine`。 */
  const renameVolume = (targetVolumeId: string, title: string): WriteRefusal | undefined => {
    if (title.trim() === "") return refuse("卷名改不成空的");
    if (!volumesRef.current.some((volume) => volume.id === targetVolumeId)) return refuse("这一卷已经不在了");
    setVolumes(volumesRef.current.map((volume) => (volume.id === targetVolumeId ? { ...volume, title } : volume)));
    volumeSlot.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: (base) => updateVolumeWrite(targetVolumeId, base === undefined ? { title } : { title, base: { title: String(base.title ?? "") } }),
      baseCheck: rowBase<Volume, undefined>({
        cell: `volumeTitle:${targetVolumeId}`,
        label: `「${volumesRef.current.find((volume) => volume.id === targetVolumeId)?.title ?? title}」的卷名`,
        id: targetVolumeId,
        keys: () => ["title"],
        screen: { read: () => volumesRef.current, write: setVolumes },
      }),
      confirm: (held) => held.map((volume) => (volume.id === targetVolumeId ? { ...volume, title } : volume)),
      describe: { scope: "卷章", subject: title, action: "update" },
    });
  };

  /** 全书卷换一份完整的新顺序（采纳 / 撤回「卷移动」）。同 `reorderStoryLines`。 */
  const reorderVolumes = (orderedIds: readonly string[]): void => {
    const order = [...orderedIds];
    const moved = volumesRef.current.find((volume, index) => order[index] !== volume.id);
    queue.flush();
    setVolumes(reorderById(volumesRef.current, order));
    volumeSlot.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: () => reorderVolumesWrite({ volumeIds: order }),
      confirm: (held) => reorderById(held, order),
      describe: { scope: "卷章", subject: moved?.title ?? "卷的顺序", action: "move" },
    });
  };

  /**
   * 删一卷（采纳「卷删除」、撤回「卷新增」）。**只删空卷**：卷里还有章，服务端回 422（`delete_volume`），这里先挡——判定那一层
   * 已经不给这两种情形采纳 / 撤回，这一道是底线，一个请求都不发。先 `queue.flush()`，同 `reorderVolumes`。
   */
  const deleteVolume = (targetVolumeId: string): WriteRefusal | undefined => {
    const doomed = volumesRef.current.find((volume) => volume.id === targetVolumeId);
    if (doomed === undefined) return refuse("这一卷已经不在了");
    const held = chaptersRef.current.filter((chapter) => chapter.volumeId === targetVolumeId).length;
    if (held > 0) return refuse(`这一卷里现在有 ${held} 章，卷只能空着的时候删`);
    queue.flush();
    const without = (held: readonly Volume[]) =>
      reorderById(
        held.filter((volume) => volume.id !== targetVolumeId),
        [...held].sort((a, b) => a.position - b.position).map((volume) => volume.id).filter((id) => id !== targetVolumeId),
      );
    setVolumes(without(volumesRef.current));
    volumeSlot.write({
      send: () => deleteVolumeWrite(targetVolumeId),
      confirm: (held) => without(held),
      describe: { scope: "卷章", subject: doomed.title, action: "delete" },
    });
  };

  /**
   * 删一卷，卷里的章交给相邻那一卷（创作页侧栏卷那一行的 ×，作者 2026-09-30：「默认卷中的内容保持章节数字不变，也就是说如果
   * 前面有卷就自动合并到前面卷，否则合并到后面的卷中」）。
   *
   * **和 `deleteVolume` 是两条路**：那一条是采纳「卷删除」、撤回「卷新增」，只删空卷、发出去不带 `merge`（服务端也只收空卷）；
   * 这一条发 `DELETE /volumes/{id}?merge=1`。章并到哪、排在哪照 `dissolveVolumeIn`（和服务端 `_merge_away_chapters` 同一张用例表）。
   *
   * 顺序同 `deleteChapter`，只是少了那一次预检往返（要摆给作者的三样——卷名、并进哪一卷、几章——这一端手上都有）：
   *
   * 1. 并出去、并进来那两组里有章级拆 / 合在路上：不删，交回为什么（落地会照回包重排那一组，同 `relocateChapter`）。
   * 2. 问作者（`ask`，确认框的话由界面拟）。取消就回 `false`，一个字节都不写。
   * 3. 点头才 `queue.flush()`、乐观摆好、发请求。flush 在先：服务端拿**已存的**那几组挪，合并器里压着的东西先发出去，两边才对着
   *    同一份（同 `relocateChapter`）。一次写入动到卷、章两个槽，走 `queue.write`，失败一起回滚（同 `deleteChapter`）。
   *
   * 不切光标、不动当前章：章一章都没删，号也一个都没变，作者手上那一章照旧是那一章。
   */
  const dissolveVolume = (
    targetVolumeId: string,
    ask: (plan: VolumeDissolvePlan) => boolean,
    option: TombstoneWrite = {},
  ): boolean | WriteRefusal => {
    const doomed = volumesRef.current.find((volume) => volume.id === targetVolumeId);
    const plan = dissolveVolumeIn(volumesRef.current, chaptersRef.current, targetVolumeId);
    if (doomed === undefined || plan === null) return refuse("这一卷已经不在了");
    const moving = chaptersRef.current.filter((chapter) => chapter.volumeId === targetVolumeId);
    // 空卷一章都不挪，两组都不重编号，拆 / 合在不在路上都不相干。
    const splitting = moving.length === 0 ? undefined : groupShapedRefusal([targetVolumeId, plan.into]);
    if (splitting !== undefined) return splitting;
    const into = volumesRef.current.find((volume) => volume.id === plan.into) ?? null;
    if (!ask({ volume: doomed, into, chapters: moving.length })) return false;
    queue.flush();
    setVolumes(plan.volumes);
    setChapters(plan.chapters);
    queue.write({
      send: async () => {
        const answered = await deleteVolumeWrite(targetVolumeId, { merge: true, tombstone: option.tombstone });
        handTombstone(option, answered);
        return answered;
      },
      /*
        在已确认值上做同样的并卷（BASECHECK F2）：照 `dissolveVolumeIn` 在已确认的卷、章上再算一遍。~~整份 commit 屏幕上那一份~~：先推出去的那几笔
        （改章名、卷名）要是没存上，屏幕上那一份里的字也被当成「已经进包」。算不出来（已确认值里那一卷已经不在）就不动。
      */
      confirm: () => {
        const confirmedVolumes = peekConfirmed(volumeSlot);
        const confirmedChapters = peekConfirmed(chapterSlot);
        const replanned = dissolveVolumeIn(confirmedVolumes, confirmedChapters, targetVolumeId);
        if (replanned === null) return;
        volumeSlot.commit(replanned.volumes.map(copyVolume));
        chapterSlot.commit(replanned.chapters.map(copyChapter));
      },
      describe: { scope: "卷章", subject: doomed.title, action: "delete" },
    });
    return true;
  };

  /**
   * 给一章改名。
   *
   * **章名里的「第X章」在这里剥掉**（`normalizeChapterTitle`）。作者 2026-09-10 的
   * 裁决是号归系统管、章名不许写号，而剥这一下必须在**前端**也做一遍：改名是乐观
   * 更新，下面先把本地 state 改了才走合并器发 `PATCH`；只靠后端剥，作者会先看见自
   * 己敲的「第三章 青绫纸」，过一会儿才被服务端的回包改回「青绫纸」，屏幕上闪一下。
   *
   * 空标题**在这里就挡掉**：一个请求都不发，名字也不动。「空」还是**两种来法**——
   * 什么都没敲，和只敲了一个光杆号剥完什么都不剩——两种都照旧不写。
   *
   * 变宽的不是来法的数目，是**第二种来法的入口形状**：`8cee6a8` 之后单位从只认
   * 「章」加宽到 `章回节话篇部集` 七种，所以「第三章」「第三回」「第三节」「第三
   * 话」「第三篇」「第三部」「第三集」都剥成空，一种写法变成七种，走的还是下面那
   * 同一支。单位后面另有一道**词内边界**（否定预查），所以「第三节课」「第一部分」
   * 这类是完整章名，原样存下去、照常发 `PATCH`，不会被静默吃掉。七种挡住、边界那
   * 一条放行，`session.test.tsx` 里正反两头都钉着。
   *
   * **已经落盘的旧数据不归这里管。** 库里那些光杆号由后端 schema migration 5 洗
   * （`storage.py` 的 `_renormalize_chapter_titles(preserve_bare_number=False)`，
   * 迁移 4 当年是留着号的），洗完写的是**空名**。所以屏幕上的空名有两条来路：旧包
   * 迁移出来的，和作者现在敲出来的——后者就是这一道挡下的，前者到不了这里，由
   * `UNNAMED_CHAPTER` 在显示层兜着。
   *
   * ~~后端 `update_chapter` 里有同一道（`title.strip() == ""` 抛 `PackageError`），
   * 两道都要：服务端那道是底线~~ ——**「服务端那道是底线」对第二种来法不成立。**
   * 两边都读过：后端对这两种空是**两种不同的回应**（`manuscript.py:331-335`）。
   *
   * - 什么都没敲：`title.strip() == ""` → 抛 `PackageError` → 422。这一种确实有服
   *   务端兜着，前端这一道只是不让作者眼睁睁看着抬头先变空、再被一次失败弹回来。
   * - 敲的是一个光杆号（「第三章」，或者另外六种单位里的任何一种）：`strip()` 之
   *   后非空，过得了上面那一关，走的是**另一支**
   *   ——`normalize_chapter_title` 剥完是空就**不写库、不推 revision、回 200**。这
   *   是有意的，`backend/tests/test_manuscript.py` 的
   *   `test_patch_chapter_title_keeps_original_when_normalization_is_blank` 钉着。
   *
   * 所以第二种来法上后端**不会报错**：这一道 `if (title === "") return;` 一旦没
   * 了，本地 state 先被乐观改成空名、`PATCH` 发出去拿回一个 200、屏幕上那一章的名
   * 字就空着，而库里还是旧名，**没有任何一处会说这件事**。这道闸不是「让作者少看一
   * 次闪烁」，它是那一路上**唯一**的一道。
   *
   * **不碰 `version`。** 那个数是服务端每次存**正文**时推的（`types.ts`），改名走
   * 的是 `PATCH /chapters/{id}`，后端那一条只推包一级的 `revision`、一个字都没写
   * 到 `chapter.version`（`manuscript.py` 的 `update_chapter`）。本地跟着推一格，
   * 下一次存正文就会拿着一个服务端没见过的号去撞乐观锁。
   */
  const renameChapter = (targetChapterId: string, rawTitle: string, failure?: FailureMode): WriteRefusal | undefined => {
    const title = normalizeChapterTitle(rawTitle);
    if (title === "") return refuse("章名改不回「没有名字」");
    const current = chaptersRef.current;
    if (!current.some((chapter) => chapter.id === targetChapterId)) return refuse("这一章已经不在了");
    // 章级拆 / 合在路上：落地会把章名盖回回包里那个（`chapterShapedRefusal`），途中改的名字屏幕上退回、那一笔照发。
    const splitting = chapterShapedRefusal(targetChapterId);
    if (splitting !== undefined) return splitting;
    setChapters(
      current.map((chapter) =>
        chapter.id === targetChapterId ? { ...chapter, title } : chapter,
      ),
    );
    // 改名是打字，所以走合并器：一个字一次 `PATCH` 是三十次写入，不是一次（同
    // `renameBeat`）。
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）、改属性的那几样传 / 算成 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? "keep";
    chapterSlot.patch<{ title: string }>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      key: mode === "keep" ? targetChapterId : `${targetChapterId}:once`,
      merge: () => ({ title }),
      send: (merged, base) => patchChapterWrite(targetChapterId, base === undefined ? merged : { ...merged, base: { title: String(base.title ?? "") } }),
      baseCheck: rowBase<Chapter, { title: string }>({
        cell: `chapterTitle:${targetChapterId}`,
        label: `「${current.find((chapter) => chapter.id === targetChapterId)?.title ?? title}」的章名`,
        id: targetChapterId,
        keys: () => ["title"],
        screen: { read: () => chaptersRef.current, write: setChapters },
      }),
      confirm: (held, merged) =>
        held.map((chapter) =>
          chapter.id === targetChapterId ? { ...chapter, ...merged } : chapter,
        ),
      describe: { scope: "卷章", subject: title, action: "update" },
    });
  };

  /** 见 `Session.setChapterStatuses`。乐观改、失败整笔回滚（`chapterSlot`，同挪章）；进历史那一句「卷章 · 改」。 */
  const setChapterStatuses = (statuses: ReadonlyMap<string, ChapterStatus>): WriteRefusal | undefined => {
    if (statuses.size === 0) return undefined;
    const current = chaptersRef.current;
    const ids = [...statuses.keys()];
    if (ids.some((target) => !current.some((chapter) => chapter.id === target))) return refuse("这一章已经不在了");
    // 章级拆 / 合在路上：落地会照回包把那几章整行盖回去，途中改的那一档屏幕上会退回（同改章名那一道）。
    for (const target of ids) {
      const splitting = chapterShapedRefusal(target);
      if (splitting !== undefined) return splitting;
    }
    const apply = (held: readonly Chapter[]): Chapter[] =>
      held.map((chapter) => {
        const next = statuses.get(chapter.id);
        return next === undefined || next === chapter.status ? chapter : { ...chapter, status: next };
      });
    setChapters(apply(current));
    const first = current.find((chapter) => chapter.id === ids[0]);
    chapterSlot.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: () => setChapterStatusesWrite({ statuses: ids.map((chapterId) => ({ chapterId, status: statuses.get(chapterId) ?? "draft" })) }),
      confirm: (held) => apply(held),
      describe: { scope: "卷章", subject: ids.length === 1 ? first?.title ?? "" : `${ids.length} 章`, action: "update" },
    });
    return undefined;
  };

  /**
   * 挪一章：采纳一条「挪章」提议、以及撤回它（`design-proposal-cards.md` §2 表第 2 行，提议卡 S5）。
   *
   * **收的是整组的新顺序，不是槽号**，发出去的就是这一份：服务端 `relocate_chapter` 要求
   * `orderedSiblingIds` 恰好是目标组每一章各出现一次。顺序由接线层从「排在谁后面」拼好——会话这
   * 一层不认识那个词（同 `addChapter` 收槽号的分工）。
   *
   * 本地那份章表和写入链的已确认值**用同一个函数、同一份顺序**摆（`relocateChapterIn`）：各算一遍，
   * 一次失败回滚之后屏幕上那一组和链手上那一份就会差一格，而那种差看不见（同 `relocateTimeNode`
   * 「照着发出去的那一份重编号」）。
   *
   * 先 `queue.flush()` 同 `addChapter`：服务端拿**已存的**那几组校验「是不是完整的一组」，合并器里
   * 压着的东西先发出去，两边才对着同一份。**不切光标**：作者可能正在别处写（§9.1 第 1 条的同一个
   * 道理）。
   */
  const relocateChapter = (
    targetChapterId: string,
    volumeId: string | null,
    orderedSiblingIds: readonly string[],
  ): WriteRefusal | undefined => {
    const chapter = chaptersRef.current.find((item) => item.id === targetChapterId);
    if (chapter === undefined) return refuse("这一章已经不在了");
    // 挪出去、挪进来那两卷里有章级拆 / 合在路上：落地照回包的 `siblings` 重排那一卷，途中挪的位置退回；这一笔带的整组也缺
    // 拆出来的新章（`chapterShapedRefusal`）。
    const splitting = chapterShapedRefusal(targetChapterId, [chapter.volumeId, volumeId]);
    if (splitting !== undefined) return splitting;
    queue.flush();
    const order = [...orderedSiblingIds];
    setChapters(relocateChapterIn(chaptersRef.current, targetChapterId, volumeId, order));
    chapterSlot.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: () =>
        relocateChapterWrite(targetChapterId, { volumeId, orderedSiblingIds: order }),
      confirm: (held) => relocateChapterIn(held, targetChapterId, volumeId, order),
      describe: { scope: "卷章", subject: chapter.title, action: "move" },
    });
  };

  /** 见 `Session.deleteMany`。 */
  const deleteMany = async (
    items: readonly DeletionItem[],
    ask: (impact: BatchDeletionImpact | null) => Promise<boolean>,
  ): Promise<Fetched<BatchDeletion> | false> => {
    queue.flush();
    const load = await fetchDeletionImpact(items);
    const impact = load.ok ? load.value : null;
    if (!(await ask(impact))) return false;
    const keyOf = (item: { kind: string; id: string }) => `${item.kind}:${item.id}`;
    const gone = new Set((impact?.missing ?? []).map(keyOf));
    const sending = items.filter((item) => !gone.has(keyOf(item)));
    // 框里说过「其中 N 项已经不在了」，勾的全不在了：一个都不用删，屏幕跟上（后端也不收空的一批）。
    if (sending.length === 0) {
      void reloadWork();
      return { ok: false, failure: { kind: "changed", detail: "要删除的内容都已经不在了。" } };
    }
    // 章序、正打开的那一章、这一拍的节拍属于哪一章：都在删之前那一份上记（删完重读，删掉的就查不到了）。
    const order = chaptersRef.current.map((one) => one.id);
    const beatHome = beatId === null ? null : (Object.entries(beatsByChapterRef.current).find(([, beats]) => beats.some((beat) => beat.id === beatId))?.[0] ?? null);
    const conceptOrder = conceptsRef.current.map((one) => one.id);
    const materialOrder = materialsRef.current.map((one) => one.id);
    const answered = await deleteBatch(sending);
    if (!answered.ok) {
      if (answered.failure.kind === "changed") void reloadWork();
      return answered;
    }
    const doomed = new Set(answered.value.deleted.chapter ?? []);
    const landing = chapterAfterDelete(order, chapterId, doomed);
    // 连带删掉的也在里头：概念卡那一类的 `deleted` 连着两端的关系卡（后端 `_delete_card_conn`）。
    const goneIds = new Set(Object.values(answered.value.deleted).flat());
    await reloadWork();
    if (landing !== chapterId) setChapterId(landing);
    if (beatHome !== null && doomed.has(beatHome)) setBeatId(null);
    // 开着的卡、资料被删：同单个删（`deleteConcept` / `deleteRelation` / `deleteMaterial`）——概念卡、资料落到还在的第一张，关系卡清空。
    if (conceptId !== null && goneIds.has(conceptId)) setConceptId(conceptOrder.find((id) => !goneIds.has(id)) ?? null);
    if (relationId !== null && goneIds.has(relationId)) setRelationId(null);
    if (materialId !== null && goneIds.has(materialId)) setMaterialId(materialOrder.find((id) => !goneIds.has(id)) ?? null);
    return answered;
  };

  /**
   * 删一章，连它的正文、节拍与对应正文一起。
   *
   * **四步的顺序是这一段的全部要点：**
   *
   * 1. `queue.flush()`。这一章上可能还压着没发出去的正文或章纲编辑（章纲走的是
   *    300 毫秒的防抖）。不先发就成了「先删后写」，那一笔回来是 404——顺序不对，
   *    不是内容不对（规格 2.4，同 `deleteTimeNode` / `removeTextRef`）。这里用的是
   *    **裸 `setChapterId`、不是 `goToChapter`**，就是为了让这一句 flush 成为唯一
   *    的那一道闸门：`goToChapter` 自己也会 flush，两道等价闸门拆掉一道照样绿。
   * 2. `await` 一次预检。四个数里 `threads`（协作脉络）前端算不出来——脉络不在
   *    `work` 里（`fetchChapterDeleteImpact` 写着为什么），所以这一条和删时刻那一条
   *    相反，必须真的往返一次。
   * 3. 拿到数才问作者。读不回来传 `null` 下去，由界面明说这次没能算出来。
   * 4. 作者点头才动手：乐观清掉、发 `DELETE`、拿回来的两组账对一次。
   *
   * 作者点「取消」时**这里一个字节都不写**——第 4 步整段不跑，回 `false`。
   */
  const deleteChapter = async (
    targetChapterId: string,
    ask: (impact: ChapterDeleteImpact | null) => boolean,
    option: TombstoneWrite = {},
  ): Promise<boolean | WriteRefusal> => {
    const doomed = chaptersRef.current.find(
      (chapter) => chapter.id === targetChapterId,
    );
    // 章不在了不是「作者取消」：~~同回 `false`~~，撤回那条路拿 `false` 当不了「没写」（它不看这个值，fe-frozen 清点表）。
    if (doomed === undefined) return refuse("这一章已经不在了");
    queue.flush();

    const load = await fetchChapterDeleteImpact(targetChapterId);
    if (!ask(load.ok ? load.value : null)) return false;

    /**
     * 对账用的两份账**都在清空之前算**，理由同 `deleteTimeNode`：清完再数，数出来
     * 的永远是空的，那种对账不可能变红
     * （`docs/spec/guides/can-this-check-fail.md`）。
     *
     * `deleted` 只有这一章自己：卷不动，同卷里活下来的那几章只是重新编号，没有被
     * 删。`cleared` 是跟着一起没了的两组行——后端显式删掉指向这一章的 `text_ref`，
     * `beat` 靠 `ON DELETE CASCADE` 跟着走。
     */
    const held = chaptersRef.current;
    const doomedBeats =
      beatsByChapterRef.current[targetChapterId] ?? doomed.beats;
    const touchesChapter = (ref: TextRef): boolean =>
      ref.from.chapterId === targetChapterId ||
      ref.to.chapterId === targetChapterId;
    const expectedDeleted = [targetChapterId];
    const expectedCleared: ChapterClearedRefs = {
      textRefs: nodesRef.current.flatMap((node) =>
        node.textRefs.filter(touchesChapter).map((ref) => ref.id),
      ),
      beats: doomedBeats.map((beat) => beat.id),
    };

    /**
     * `position` 是卷内序号、服务端上是 `UNIQUE`，删完之后后端会把这一卷活下来的
     * 那几章重新编号（`_set_order`）。这一端不跟着编，下一次新建就会送一个包里已
     * 经被占掉的位置，写入被拒的理由和作者刚做的事毫无关系——同资料那一片
     * （`setMaterials` 的 `renumbered`）。**只编这一卷**：别的卷一个字没动。
     */
    const survivors = held.filter((chapter) => chapter.id !== targetChapterId);
    let seat = 0;
    const nextChapters = survivors.map((chapter) =>
      chapter.volumeId === doomed.volumeId
        ? { ...chapter, position: seat++ }
        : chapter,
    );
    setChapters(nextChapters);

    // 这一章的那一组节拍整条摘掉。**留着是有代价的**：`patchBeat` 按 beat id 翻遍
    // 整张表，留下的那一组会让一次改标题落到已经不存在的节拍上，发出去是 404。
    const { [targetChapterId]: _goneBeats, ...restBeats } =
      beatsByChapterRef.current;
    beatsByChapterRef.current = restBeats;
    setBeatsByChapter(restBeats);

    const nextNodes = nodesRef.current.map((node) => ({
      ...node,
      textRefs: node.textRefs.filter((ref) => !touchesChapter(ref)),
    }));
    setPlanNodes(nextNodes);

    /**
     * 正在读的正好是这一章时，`chapterId` 不许留在一个已经不存在的 id 上——同
     * `TimelineWorkbench` 删完时刻走的 `setTimeNodeId(null)`。落到**接在它后面的
     * 那一章**：作者删完一章，眼睛本来就在往下走；它是最后一章就退回前一章，一章
     * 都不剩才是 `null`（空包本来就是这个值）。
     *
     * `beatId` 一起清掉，但只在它属于这一章时：那同样是一个指向已经不存在的东西
     * 的指针，只是没有 `chapterId` 那么显眼。
     */
    if (chapterId === targetChapterId) {
      const at = held.findIndex((chapter) => chapter.id === targetChapterId);
      setChapterId((survivors[at] ?? survivors[at - 1])?.id ?? null);
      if (beatId !== null && doomedBeats.some((beat) => beat.id === beatId)) {
        setBeatId(null);
      }
    }

    /**
     * **一次写入动到三个槽**（卷章、节拍、计划节点），所以走 `queue.write` 而不是
     * 某一槽自己的 `write`（规格 2.5）。失败时三个槽一起回滚。
     *
     * `chapterTimePoints` 与 `outlines` 那两层里这一章的那一条留着不动~~：前者的
     * `read()` 按活着的章现算，后者是覆盖层，两处都没有哪一行会去读一个已经不在
     * 章表里的 id。**这是一处零影响的残留，不是一处待补的清理**——顺手加一遍清除，
     * 加的是一条谁也咬不动的代码。~~（`drafts` 里这一章的正文草稿同样留着。）
     *
     * **「零影响」只在这一章永远不回来时成立，提议卡 S6 之后它会回来**：撤回一条「删章」把它原样复原，
     * 这几层又有人读了——草稿盖在回包那份正文上面，章纲、钉同理（CONTROL 2026-09-17 在游离树核过：
     * 回包与本地那份不一样时，屏幕上是删之前本地那一份）。清在复原落地那一步（`landChapterRows`），
     * 不清在这里：删的这一笔要是失败回滚，章回到屏幕上，那几层得还在；而且落地那一步要的是「换成回包
     * 那一份」，不是「删掉」——拆章、合章那几条路上这一章从来没删过，一样要换。
     */
    /**
     * 失败横条上这一句是「卷章 · X 删除失败」，X 孤零零一个词，旁边没有号可借；而
     * `subjectOf`（`api/writeQueue.ts`）碰上空 subject 会把它整个省掉，只剩「卷章
     * 删除失败」——作者连删的是哪一章都不知道。所以走 `chapterLabel`。
     *
     * 用 `held` 而不是 `chaptersRef.current`：上面 `setChapters` 已经把这一章乐观
     * 摘掉了，现算只会得到「已失效的章」。号要在摘掉之前那一份名单上算。
     */
    const doomedLabel = chapterLabel(
      { ...workRef.current, chapters: held },
      targetChapterId,
    );
    queue.write({
      send: async () => {
        const answered = await deleteChapterWrite(targetChapterId, {
          tombstone: option.tombstone,
        });
        if (!answered.ok) return answered;
        const mismatch = chapterCascadeMismatch(
          expectedDeleted,
          expectedCleared,
          answered.deleted,
          answered.cleared,
        );
        if (mismatch !== null) {
          return {
            ok: false,
            failure: { kind: "cascade_mismatch", detail: mismatch },
          };
        }
        // 对账过了才交墓碑，同 `deleteTimeNode`：对不上的那一笔要回滚，交出去的墓碑就成了一条假记录。
        if (option.tombstone === true) option.onTombstone?.(answered.tombstoneId ?? null);
        return { ok: true, revision: answered.revision };
      },
      /*
        在已确认值上做同样的删（BASECHECK F2）。~~整份 commit 屏幕上算出来的那一份~~：那一份是等 `delete-impact` 回来以后才读的 ref，作者在等的那一会儿
        改的节点标题 / 正文、章名还在合并器里，跟着被当成「已经进包」——那一笔发出去时底稿等于它自己、和库里对不上，正常打字也弹「内容已过时」。
      */
      confirm: () => {
        chapterSlot.amend((confirmed) => {
          let at = 0;
          return confirmed
            .filter((chapter) => chapter.id !== targetChapterId)
            .map((chapter) => (chapter.volumeId === doomed.volumeId ? { ...copyChapter(chapter), position: at++ } : copyChapter(chapter)));
        });
        beatSlot.amend((confirmed) => {
          const { [targetChapterId]: _gone, ...rest } = confirmed;
          return rest;
        });
        planSlot.amend((confirmed) =>
          confirmed.map((node) => copyPlanNode({ ...node, textRefs: node.textRefs.filter((ref) => !touchesChapter(ref)) })),
        );
      },
      describe: { scope: "卷章", subject: doomedLabel, action: "delete" },
    });
    return true;
  };


  const reorderPlanNode = (targetNodeId: string, targetSlot: number): WriteRefusal | undefined => {
    const target = nodesRef.current.find((node) => node.id === targetNodeId);
    if (!target) return refuse("这条计划节点已经不在了");
    const moved = moveSiblingNode(nodesRef.current, targetNodeId, targetSlot);
    setPlanNodes(moved);
    /**
     * **整组兄弟的完整顺序，不是「挪到第 N 位」。**
     *
     * 服务端 `_set_order`（`backend/plan.py:88`）要求这一组恰好是同父级下的每个
     * 兄弟各出现一次，然后整组重排。只发被挪动的那一个既过不了那道校验，也把
     * 「中间状态」放进了接口——一次重放就会漂。
     */
    const nodeIds = siblingOrder(moved, target.lineId, target.parentId);
    planSlot.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: () =>
        reorderPlanNodes(target.lineId, {
          parentId: target.parentId,
          nodeIds,
        }),
      // 服务端拿这一份顺序重编号，已确认值就照着编一遍，不再自己算一次「挪到
      // 哪」——两份算法迟早会分叉，而分叉是看不见的。
      confirm: (held) => {
        const order = new Map(
          nodeIds.map((nodeId, position) => [nodeId, position] as const),
        );
        return held.map((node) => {
          const position = order.get(node.id);
          return position === undefined || position === node.position
            ? node
            : { ...node, position };
        });
      },
      describe: {
        scope: "计划树",
        subject: target.title,
        action: "reorder",
      },
    });
  };

  /**
   * 挪节点（大纲的缩进、提级、拖动）。乐观地先挪（`relocatePlanNode`，和后端同一个说法），再排一笔 `move`；失败照槽的规矩整份回滚、
   * 挂横条。目标不成立（挪进自己的子孙、父节点不在那条线上……）就一笔不写，交回为什么——大纲那一侧本来就挡在前面，这里是最后一道。
   *
   * 子树上可能还压着没发出去的标题 / 摘要，先冲刷再挪，同 `deletePlanNode`：顺序是「先写字、后挪」，回来的才是作者看见的那一份。
   */
  const movePlanNode = (
    targetNodeId: string,
    target: { lineId: string; parentId: string | null; afterId: string | null },
  ): WriteRefusal | undefined => {
    const node = nodesRef.current.find((item) => item.id === targetNodeId);
    if (node === undefined) return refuse("这条计划节点已经不在了");
    const moved = relocatePlanNode(nodesRef.current, targetNodeId, target);
    if (moved === null) return refuse("挪不到那里");
    queue.flush();
    setPlanNodes(moved);
    planSlot.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: () => movePlanNodeWrite(targetNodeId, { lineId: target.lineId, parentId: target.parentId, afterId: target.afterId }),
      // 已确认值照同一个说法挪一遍；挪不了（已确认那一份里目标已经不成立）就照原样——那种时候服务端也会拒，这一笔本来就要回滚。
      confirm: (held) => relocatePlanNode(held, targetNodeId, target) ?? held,
      describe: { scope: "计划树", subject: node.title, action: "reorder" },
    });
    return undefined;
  };

  /**
   * 撤回一次删节点。**不先乐观地放**：复原只在后端照墓碑做得到（删之后那一块被动过就复原不了），回包到了才放，失败时也就没有东西
   * 要回滚——同 `restoreRemoved`。放回去的是删的那一刻手上那几行（`removed`，调用方在删之前记下来的整棵子树连对应正文），根节点按
   * 它原来的位置插回那一组兄弟里。
   *
   * 409 不是保存失败：删之后作品又被动过，后端一行没写。链上照「成功、什么都没变」收场（不回滚、不挂失败横条），交给调用方说一句。
   */
  const restorePlanNode = (
    tombstone: string | (() => string | null),
    removed: readonly PlanNode[],
    onOutcome?: (outcome: "restored" | "modified", detail?: string) => void,
  ) => {
    const ids = new Set(removed.map((node) => node.id));
    const root = removed.find((node) => node.parentId === null || !ids.has(node.parentId));
    if (root === undefined) return;
    queue.flush();
    let restored = false;
    const putBack = (nodes: readonly PlanNode[]): PlanNode[] => {
      const without = nodes.filter((node) => !ids.has(node.id));
      const placed = insertNodeAt(without, copyPlanNode(root), root.position);
      return [...placed, ...removed.filter((node) => node.id !== root.id).map(copyPlanNode)];
    };
    planSlot.write({
      send: async () => {
        // 写入链是一条一条发的：删除那一笔排在前面，轮到这里时它已经落定、墓碑 id 已经交回来了（`onTombstone`）。
        const tombstoneId = typeof tombstone === "string" ? tombstone : tombstone();
        if (tombstoneId === null) {
          return { ok: false, failure: { kind: "no_tombstone", detail: "这次删除没有留下记录，无法撤回。" } };
        }
        const answered = await restoreTombstone(tombstoneId);
        if (!answered.ok) {
          if (answered.failure.kind !== "already_modified" && answered.failure.kind !== "already_restored") return answered;
          onOutcome?.("modified", answered.failure.detail);
          return { ok: true, revision: revisionRef.current };
        }
        restored = true;
        return answered;
      },
      confirm: (held) => {
        if (!restored) return held;
        setPlanNodes(putBack(nodesRef.current));
        onOutcome?.("restored");
        return putBack(held);
      },
      describe: { scope: "计划树", subject: root.title, action: "create" },
    });
  };

  const deletePlanNode = (targetNodeId: string, option: TombstoneWrite = {}): WriteRefusal | undefined => {
    const target = nodesRef.current.find((node) => node.id === targetNodeId);
    if (!target) return refuse("这条计划节点已经不在了");
    // 这棵子树上可能还压着没发出去的标题 / 正文编辑。不先发就成了「先删后写」，
    // 那一笔回来是 404——顺序不对，不是内容不对（规格 2.4，同 `deleteMaterial`）。
    queue.flush();
    const name = target.title;
    const siblings = nodesRef.current
      .filter(
        (node) =>
          node.lineId === target.lineId && node.parentId === target.parentId,
      )
      .sort((a, b) => a.position - b.position);
    const targetIndex = siblings.findIndex((node) => node.id === targetNodeId);
    const fallback = siblings[targetIndex + 1] ?? siblings[targetIndex - 1];
    const result = removeNodeSubtree(nodesRef.current, targetNodeId);
    /**
     * 对账用的那一份**要在清空之前算**，而且**要把对应正文算进去**。
     *
     * 服务端 `delete_plan_node`（`backend/plan.py:255`）回的 `deleted` 是整棵子树
     * 的节点 id **加上**这些节点身上每一处对应正文的 id。只拿节点比，「服务端多
     * 删了几处对应正文」或「少删了几处」就永远看不出来——那种对账不可能变红。
     */
    const expected = [
      ...result.removedIds,
      ...nodesRef.current
        .filter((node) => result.removedIds.has(node.id))
        .flatMap((node) => node.textRefs.map((ref) => ref.id)),
    ];
    setPlanNodes(result.nodes);
    setNodeId((current) =>
      current !== null && result.removedIds.has(current)
        ? (fallback?.id ?? target.parentId)
        : current,
    );
    setPlanFocusId((current) => {
      if (current === null) return null;
      if (result.removedIds.has(current)) return target.parentId;
      if (result.nodes.some((node) => node.parentId === current)) return current;
      return result.nodes.find((node) => node.id === current)?.parentId ?? null;
    });
    planSlot.write({
      /**
       * 级联删除按规格 5B：前端乐观清一遍，服务端在**一个事务**里清干净，成功后
       * 拿响应里的 `deleted` **对账**——不一致就报错，不要悄悄吞掉。
       *
       * 对账不是把 `deleted` 应用上去。应用它等于承认前端那一遍白清了；比起来
       * 才能发现两边对「这棵子树到哪为止」的理解已经分家。
       */
      send: async () => {
        const answered = await deletePlanNodeWrite(targetNodeId, { tombstone: option.tombstone });
        if (!answered.ok) return answered;
        const got = [...answered.deleted].sort();
        const want = [...expected].sort();
        if (got.length !== want.length || got.some((x, i) => x !== want[i])) {
          return {
            ok: false,
            failure: {
              kind: "cascade_mismatch",
              detail: `服务端删掉的是 ${got.join("、")}，这边清掉的是 ${want.join("、")}。`,
            },
          };
        }
        if (option.tombstone === true) option.onTombstone?.(answered.tombstoneId ?? null);
        return { ok: true, revision: answered.revision };
      },
      confirm: (held) => removeNodeSubtree(held, targetNodeId).nodes,
      describe: { scope: "计划树", subject: name, action: "delete" },
    });
  };

  const setNodeFieldValues = (
    targetNodeId: string,
    changes: Record<string, FieldValue>,
  ): WriteRefusal | undefined => {
    const node = nodesRef.current.find((one) => one.id === targetNodeId);
    if (node === undefined) return refuse("这个计划节点已经不在了");
    const fields = storyLinesRef.current.find((line) => line.id === node.lineId)?.fields ?? [];
    const checked: Record<string, FieldValue> = {};
    for (const [fieldId, value] of Object.entries(changes)) {
      const field = fields.find((one) => one.id === fieldId);
      if (field === undefined) return refuse("这一格不在这条故事线的节点模板里了。");
      const problem = valueProblem(field, value);
      if (problem !== null) return refuse(problem);
      checked[fieldId] = normalizeValue(field, value);
    }
    if (Object.keys(checked).length === 0) return undefined;
    setPlanNodes(
      nodesRef.current.map((one) =>
        one.id === targetNodeId ? { ...one, fieldValues: mergeNodeValues(one.fieldValues, checked) } : one,
      ),
    );
    planSlot.patch<{ fieldValues: Record<string, FieldValue> }>({
      // 同一个节点上连着改几格合成一次 PATCH：后一下盖前一下的同一格，不同格子都带上（后端只改给了的几格）。键和标题 / 摘要那一份分开：
      // 两份各自合并，谁也不吞谁。
      key: `${targetNodeId}:fieldValues`,
      merge: (previous) => ({ fieldValues: { ...previous?.fieldValues, ...checked } }),
      send: (merged, base) => patchPlanNode(targetNodeId, base === undefined ? merged : { ...merged, base }),
      // 底稿（BASECHECK）：这一笔写的那几格字段改之前的值，没有那一格给 null（后端空值也算没有）。
      baseCheck: rowBase<PlanNode, { fieldValues: Record<string, FieldValue> }>({
        cell: `planNode:${targetNodeId}:fieldValues`,
        label: `计划节点「${nodeLabel(targetNodeId)}」的字段`,
        id: targetNodeId,
        keys: () => ["fieldValues"],
        screen: { read: () => nodesRef.current, write: setPlanNodes },
        read: (node, _key, merged) =>
          Object.fromEntries(Object.keys(merged.fieldValues).map((fieldId) => [fieldId, node.fieldValues[fieldId] ?? null])),
        put: (node, _key, value) => ({ ...node, fieldValues: mergeNodeValues(node.fieldValues, (value ?? {}) as Record<string, FieldValue>) }),
      }),
      confirm: (held, merged) =>
        held.map((one) =>
          one.id === targetNodeId ? { ...one, fieldValues: mergeNodeValues(one.fieldValues, merged.fieldValues) } : one,
        ),
      describe: { scope: "计划树", subject: nodeLabel(targetNodeId), action: "update" },
    });
    return undefined;
  };

  const updateNode = (
    targetNodeId: string,
    patch: Partial<Pick<PlanNode, "title" | "body" | "timePointId">>,
    failure?: FailureMode,
  ) => {
    setPlanNodes(
      nodesRef.current.map((node) =>
        node.id === targetNodeId ? { ...node, ...patch } : node,
      ),
    );
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）、改属性的那几样传 / 算成 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? ("timePointId" in patch ? "rollback" : "keep");
    planSlot.patch<Partial<Pick<PlanNode, "title" | "body" | "timePointId">>>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      // 标题与正文是打字，所以走合并器：同一个节点上的连续编辑合成一次 PATCH，
      // 静止 300ms 或失焦时发出去。
      key: mode === "keep" ? targetNodeId : `${targetNodeId}:once`,
      merge: (previous) => ({ ...previous, ...patch }),
      send: (merged, base) => patchPlanNode(targetNodeId, base === undefined ? merged : { ...merged, base }),
      confirm: (held, merged) =>
        held.map((node) =>
          node.id === targetNodeId ? { ...node, ...merged } : node,
        ),
      describe: {
        scope: "计划树",
        subject: nodeLabel(targetNodeId),
        action: "update",
      },
      baseCheck: rowBase<PlanNode, Partial<Pick<PlanNode, "title" | "body" | "timePointId">>>({
        cell: `planNode:${targetNodeId}`,
        label: `计划节点「${nodeLabel(targetNodeId)}」`,
        id: targetNodeId,
        keys: sentKeys(["title", "body", "timePointId"]),
        screen: { read: () => nodesRef.current, write: setPlanNodes },
      }),
      /**
       * ~~**不传 `failureMode`。**~~（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3：打字的格子存不上一律留在屏幕上、等重试，传 `"keep"`；下面这一段是当时的理由，留着看为什么改） 标题与正文确实是作者打进去的字，但它们是一个结构
       * 对象的属性，不是那份「本地状态本身就是劳动」的东西——规格 5.1 的名单上只
       * 有 `setDraftText` 与 `setBeatRanges` 两处，计划树一处都没有。
       */
    });
  };

  /**
   * 改一段卷纲 / 章纲。
   *
   * 走合并器，和 `updateNode` 一样：纲目是打字，同一段上的连续编辑合成一次 PUT，
   * 静止 300 毫秒或失焦时发出去，所以顶栏那句「未保存 / 重试保存」照样管得着它。
   *
   * **写完不许推 `chapter.version`。** 后端的 `save_outline` 故意不碰那一列
   * （`writes.ts` 的 `saveChapterOutline` 写着为什么），本地跟着推就成了本地和包里
   * 各说各话。这里根本不去动 `chapters` 那份表，所以推不着——这是设计，不是巧合。
   *
   * ~~**不传 `failureMode`。**~~（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3：打字的格子存不上一律留在屏幕上、等重试，传 `"keep"`；下面这一段是当时的理由，留着看为什么改） 理由同 `updateNode`：规格 5.1 的名单上只有
   * `setDraftText` 与 `setBeatRanges` 两处。
   */
  const setOutlineText = (
    scope: "volume" | "chapter",
    targetId: string,
    text: string,
    failure?: FailureMode,
  ) => {
    const slotKey = scope === "volume" ? "volumes" : "chapters";
    if (scope === "chapter") {
      const frozen = frozenRefusal(targetId);
      if (frozen !== undefined) return frozen;
    }
    if (scope === "chapter") {
      outlineEditsRef.current = {
        ...outlineEditsRef.current,
        [targetId]: (outlineEditsRef.current[targetId] ?? 0) + 1,
      };
    }
    outlinesRef.current = {
      ...outlinesRef.current,
      [slotKey]: { ...outlinesRef.current[slotKey], [targetId]: text },
    };
    setOutlines(outlinesRef.current);
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）、改属性的那几样传 / 算成 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? "keep";
    outlineSlot.patch<string>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      key: mode === "keep" ? `${scope}:${targetId}` : `${`${scope}:${targetId}`}:once`,
      merge: () => text,
      /*
        和书里那一份一样就不发（NOWRITE）：书里那一份同底稿的取法——纲目那一槽有这一格就是它，没有就是章 / 卷那一行上的（空的章纲在纲目那一槽里压根没有那一格，
        照 `confirm` 套出来多一格、照值比永远是「改了」，打一个字再删掉就发一笔 `{text: ""}`）。这一项不在了（取不到那一行）照发。
      */
      noChange: (held, merged) => {
        if (targetId in held[slotKey]) return held[slotKey][targetId] === merged;
        const rows: readonly { id: string; outline?: string }[] = scope === "volume" ? peekConfirmed(volumeSlot) : peekConfirmed(chapterSlot);
        const row = rows.find((one) => one.id === targetId);
        return row !== undefined && (row.outline ?? "") === merged;
      },
      send: (merged, base) => {
        const body = base === undefined ? { text: merged } : { text: merged, base: { text: String(base.text ?? "") } };
        return scope === "volume" ? saveVolumeOutline(targetId, body) : unlessRemoved(targetId, () => saveChapterOutline(targetId, body));
      },
      /*
        底稿（BASECHECK）：纲目那一槽是「存进去了、盖在章 / 卷那一行上的」那一层，这一格没有就是那一行上的（章 / 卷那一槽的已确认值）。〔改用最新内容〕
        屏幕上这一格换成库里那一份（覆盖层写上它）。
      */
      baseCheck: {
        cell: `${scope}Outline:${targetId}`,
        label:
          scope === "volume"
            ? `「${outlineLabel(scope, targetId)}」的卷纲`
            : `「${chapterLabel({ ...workRef.current, chapters: chaptersRef.current }, targetId)}」的章纲`,
        base: (held) => {
          if (targetId in held[slotKey]) return { text: held[slotKey][targetId] };
          const rows: readonly { id: string; outline?: string }[] = scope === "volume" ? peekConfirmed(volumeSlot) : peekConfirmed(chapterSlot);
          const row = rows.find((one) => one.id === targetId);
          return row === undefined ? {} : { text: row.outline ?? "" };
        },
        adopt: (held, current) => ({ ...held, [slotKey]: { ...held[slotKey], [targetId]: String(current.text ?? "") } }),
        show: (current) => {
          outlinesRef.current = {
            ...outlinesRef.current,
            [slotKey]: { ...outlinesRef.current[slotKey], [targetId]: String(current.text ?? "") },
          };
          setOutlines(outlinesRef.current);
        },
      },
      confirm: (held, merged) =>
        scope === "chapter" && removedNow(targetId)
          ? held
          : {
              ...held,
              [slotKey]: { ...held[slotKey], [targetId]: merged },
            },
      describe: {
        scope: "卷章纲目",
        subject: outlineLabel(scope, targetId),
        action: "update",
      },
    });
  };

  const addTextRef = (
    targetNodeId: string,
    span: NarrativeSpan,
    option: { id?: string; timePointId?: string | null } = {},
  ): string => {
    const id = option.id ?? ulid();
    const holder = nodesRef.current.find((node) => node.id === targetNodeId);
    // 「第 N / M 处」按这个数数，新的一处排在最后。服务端 `_insert_at` 对
    // `text_ref` 用同一个范围，所以「现在有几处」就是合法的插入点。
    const ref: TextRef = {
      ...span,
      id,
      position: holder?.textRefs.length ?? 0,
      timePointId: option.timePointId ?? null,
    };
    setPlanNodes(
      nodesRef.current.map((node) =>
        node.id === targetNodeId
          ? { ...node, textRefs: [...node.textRefs, ref] }
          : node,
      ),
    );
    // 节点不在手上时本地那一趟本来就什么都没改，也就没有什么可写的。
    if (holder === undefined) return id;
    planSlot.write({
      send: () =>
        createTextRef(targetNodeId, {
          id: ref.id,
          position: ref.position,
          from: ref.from,
          to: ref.to,
          timePointId: ref.timePointId,
        }),
      confirm: (held) =>
        held.map((node) =>
          node.id === targetNodeId
            ? { ...node, textRefs: [...node.textRefs, copyTextRef(ref)] }
            : node,
        ),
      describe: {
        scope: "对应正文",
        subject: holder.title,
        action: "create",
      },
    });
    // 同步返回，理由同 `insertPlanNode`：右栏建完当场跳到新的一处。
    return id;
  };

  const updateTextRef = (
    targetNodeId: string,
    refId: string,
    patch: Partial<Pick<TextRef, "from" | "to" | "timePointId">>,
  ) => {
    setPlanNodes(
      nodesRef.current.map((node) =>
        node.id === targetNodeId
          ? {
              ...node,
              textRefs: node.textRefs.map((ref) =>
                ref.id === refId ? { ...ref, ...patch } : ref,
              ),
            }
          : node,
      ),
    );
    planSlot.patch<Partial<Pick<TextRef, "from" | "to" | "timePointId">>>({
      // 拖两端是连续动作，和改标题同一个理由走合并器。
      key: refId,
      merge: (previous) => ({ ...previous, ...patch }),
      send: (merged, base) => patchTextRef(refId, base === undefined ? merged : { ...merged, base }),
      // 底稿（BASECHECK）：那一处对应正文改之前的起止 / 时间点（在节点那一行的 `textRefs` 里）。
      baseCheck: rowBase<PlanNode, Partial<Pick<TextRef, "from" | "to" | "timePointId">>>({
        cell: `textRef:${refId}`,
        label: `计划节点「${nodeLabel(targetNodeId)}」的对应正文`,
        id: targetNodeId,
        keys: sentKeys(["from", "to", "timePointId"]),
        screen: { read: () => nodesRef.current, write: setPlanNodes },
        read: (node, key) => {
          const ref = node.textRefs.find((one) => one.id === refId) as unknown as Record<string, unknown> | undefined;
          return ref?.[key];
        },
        put: (node, key, value) => ({
          ...node,
          textRefs: node.textRefs.map((ref) => (ref.id === refId ? copyTextRef({ ...ref, [key]: value } as TextRef) : ref)),
        }),
      }),
      confirm: (held, merged) =>
        held.map((node) =>
          node.id === targetNodeId
            ? {
                ...node,
                textRefs: node.textRefs.map((ref) =>
                  ref.id === refId ? copyTextRef({ ...ref, ...merged }) : ref,
                ),
              }
            : node,
        ),
      describe: {
        scope: "对应正文",
        subject: nodeLabel(targetNodeId),
        action: "update",
      },
    });
  };

  const removeTextRef = (targetNodeId: string, refId: string, option: TombstoneWrite = {}): WriteRefusal | undefined => {
    const holder = nodesRef.current.find((node) => node.id === targetNodeId);
    // 一笔不写就说为什么（fe-frozen）：采纳链拿到的是「没写」，不是链上别人的落定。作者自己点删除时这两种都不会发生。
    if (holder === undefined) return refuse("这条计划节点已经不在了");
    if (!holder.textRefs.some((ref) => ref.id === refId)) return refuse("这一处对应正文已经不在了");
    // 这一处上可能还压着没发出去的编辑，同 `deletePlanNode`：先发再删。
    queue.flush();
    setPlanNodes(
      nodesRef.current.map((node) =>
        node.id === targetNodeId
          ? { ...node, textRefs: node.textRefs.filter((ref) => ref.id !== refId) }
          : node,
      ),
    );
    planSlot.write({
      /**
       * 对应正文没有级联，`deleted` 里就它自己一条——但照样要对账。放过这一条
       * 就等于「有级联的对账、没级联的不对账」，而两者的响应是同一个形状。
       */
      send: async () => {
        const answered = await deleteTextRefWrite(refId, { tombstone: option.tombstone });
        if (!answered.ok) return answered;
        if (answered.deleted.length !== 1 || answered.deleted[0] !== refId) {
          return {
            ok: false,
            failure: {
              kind: "cascade_mismatch",
              detail: `服务端删掉的是 ${answered.deleted.join("、")}，这边清掉的是 ${refId}。`,
            },
          };
        }
        // 要了墓碑才交回去：这一笔落定、对账过了，墓碑 id 才算数（同 `deletePlanNode`）。
        if (option.tombstone === true) option.onTombstone?.(answered.tombstoneId ?? null);
        return { ok: true, revision: answered.revision };
      },
      confirm: (held) =>
        held.map((node) =>
          node.id === targetNodeId
            ? {
                ...node,
                textRefs: node.textRefs.filter((ref) => ref.id !== refId),
              }
            : node,
        ),
      describe: {
        scope: "对应正文",
        subject: holder.title,
        action: "delete",
      },
    });
  };

  /** 失败横条里这个节拍叫什么。 */
  const beatLabel = (id: string): string => {
    for (const beats of Object.values(beatsByChapterRef.current)) {
      const found = beats.find((beat) => beat.id === id);
      if (found !== undefined) return found.title;
    }
    return "";
  };

  /**
   * 一章的正文与它整组节拍范围，合成**一个** job。
   *
   * 两件事必须一起说清：
   *
   * **(1) 顺序是硬的，而且不能交给合并器。** 服务端拿**已存的**正文长度校验范围
   * （`backend/manuscript.py` 的 `_validate_range`），所以正文必须先落库。合并器
   * 按 key 插入顺序出队，而作者的操作顺序不等于依赖顺序——「先拖节拍再打字」出队
   * 顺序就和依赖顺序反了。所以顺序写在 `send` 内部：正文没存住就不动范围
   * （规格 5B）。一个 job 一个失败面，要么两步都落库，要么这一次什么都不算数、
   * 留在合并器里等重发。
   *
   * **(2) 范围一律整组发。** 服务端拿其余兄弟**当前已存的**值校验一条新范围，逐条
   * `PATCH` 会经过中间状态，而哪个顺序对取决于往左拖还是往右拖——没有一个固定顺序
   * 两边都对。整组端点让中间状态根本进不了接口（规格 5A，用户 2026-08-26 批准）。
   * 端点还要求这一组**恰好是这一章的全部节拍**，所以这里发的是整章，不是动过的那几个。
   *
   * `textChanged` 记的是「这一批合并进来的编辑里有没有正文改动」。它待在合并器
   * 里、跟着合并一起累积，所以既不是第二份已确认状态，也不会因为一次 keep 失败
   * 而丢：纯拖范围时正文一个字没变，重发一遍整章正文只是白写一次盘。
   */
  type ManuscriptChange = {
    textChanged: boolean;
  } & ConfirmedManuscript;

  /** 领域里的整组范围换成这个端点收的形状。 */
  const rangesBody = (
    ranges: Record<string, BeatTextRange | null>,
  ): BeatRangesBody => ({
    ranges: Object.entries(ranges).map(([beatId, range]) => ({ beatId, range })),
  });

  const writeManuscript = (targetChapterId: string, textChanged: boolean) => {
    // 走 ref：这个函数会被节拍那一槽的 `restore` 调到，而那是个登记时就定死的
    // 闭包，它手上的 `writeManuscript` 永远是第一次渲染的那一个。
    const chapter = chaptersRef.current.find(
      (item) => item.id === targetChapterId,
    );
    if (chapter === undefined) return;
    const subject = chapterLabel({ ...workRef.current, chapters: chaptersRef.current }, targetChapterId);
    chapterTextSlot.patch<ManuscriptChange>({
      key: targetChapterId,
      merge: (previous) => ({
        // 合并进来的任何一次正文改动都让这一批带上正文。
        textChanged: (previous?.textChanged ?? false) || textChanged,
        // 每次合并都重新照一遍当下的状态，而不是在 `previous` 上打补丁：一次
        // keep 失败会把这一项原样放回合并器等重发，而节拍数在那期间可能已经变了
        // （比如新建成功了）。重照一遍，下一次编辑就把那份过期的整组换掉。
        ...manuscriptOnScreen(chapter),
      }),
      // 这一章刚被后端删掉（采纳搬到后端 10.2）：不再发，在路上的那一笔回 404 照成功收场（`unlessRemoved`）。
      send: (merged, base) =>
        unlessRemoved(targetChapterId, async () => {
          const ranges = rangesBody(merged.ranges);
          // 底稿（BASECHECK）只跟正文走：只拖范围那一笔（`putBeatRanges`）不带。
          const held = base === undefined ? {} : { base: { text: String(base.text ?? "") } };
          if (ranges.ranges.length === 0) {
            const saved = await saveChapterText(targetChapterId, { text: merged.text, ...held });
            // 存成了：这一章存好的那一份换成它，留底跟着重算（M1）。
            if (saved.ok) noteChapterSavedRef.current(targetChapterId, merged.text);
            return saved;
          }
          if (!merged.textChanged)
            return putBeatRanges(targetChapterId, ranges);
          /*
            正文和节拍范围一起变：**一笔**（BEATUNDO，CONTROL 11-11 定 A；合同 `contracts/text-with-ranges.json`）。后端在同一个事务里写正文和整组范围，
            中间谁读都读不到「新正文 + 旧范围」。~~先 `saveChapterText`、回来了再 `putBeatRanges`~~：两笔中间那几十毫秒后端是新正文配旧范围（范围可能落在
            正文外，e2e beat-edge:194 满负载下正好读在中间，trace 在 `worker-out/beatundo/net.txt`），AI 开一轮读书、导出碰上就读错；第二笔失败时一直留着。
            只拖节拍边界（正文没变）照旧单发 `putBeatRanges`（上一支）。
          */
          const stored = await saveChapterText(targetChapterId, {
            text: merged.text,
            beatRanges: ranges.ranges,
            ...held,
          });
          if (stored.ok) {
            noteChapterSavedRef.current(targetChapterId, merged.text);
            return stored;
          }
          if (stored.failure.kind !== INVALID_BEAT_RANGES) return stored;
          /*
            范围按新正文核不过（422 `invalid_beat_ranges`，整笔没写）。两种来路：这一章的节拍在后端换了一组（AI 刚删 / 加了一个节拍，这一笔还带着旧的那一组，
            `session.landRemote.test.tsx`「整组那几笔」），或者这一侧算范围算错了。**作者的字照样要落**——退回改之前那两笔的走法：先只存正文，再单发范围
            （同一个核法，核不过回 `invalid_package`，照 keep 留着重发；接完书重发的那一笔已经是新的那一组，存上了横条就收掉——和改之前第二笔被拒时一模一样）。
            不在这里另编一句横条：那三种说法（`writeQueue.ts` 的 `stateClauseOf`）是作者看着做事的，说法不变最稳。
          */
          const textOnly = await saveChapterText(targetChapterId, { text: merged.text, ...held });
          // 正文没存住就不动范围：范围是拿已存的正文长度校验的，先发范围会被判越界。
          if (!textOnly.ok) return textOnly;
          noteChapterSavedRef.current(targetChapterId, merged.text);
          return putBeatRanges(targetChapterId, ranges);
        }),
      /**
       * 推进的是这一章「正文 + 整组范围」那一份，而且**只推进真发出去的那半**：
       * 纯拖范围时正文没发，已确认的正文就不该跟着动。
       */
      confirm: (held, merged) => {
        /**
         * **这一格可能压根不存在。** 已确认值是载入时从 `work.chapters` 铺出来
         * 的，而 `createChapter` 只写卷章那一槽——这一场会话里新建的章在这里没有
         * 位置。同文件的 `sameManuscript` 早就容忍了 `held === undefined`（「载入
         * 之后新出现的章」），这里补的是同一个口径漏掉的那一格，不是另立一套语义。
         *
         * 缺省值要和「一章刚建出来」对得上：`createChapter` 给的正是 `text: ""`、
         * 没有节拍。读它的 `.text` 会就地抛，而这个 `confirm` 跑在写入链
         * `submit` 的 `then` 里、那里只有 `try/finally`——一抛，整条链永久
         * rejected，作者后面敲的每一个字都排在一个不会兑现的承诺后面，请求再也
         * 发不出去，顶栏却停在「保存中」。守卫见 `manuscript.test.tsx`
         * 「新建的章连打两轮字」。
         */
        if (removedNow(targetChapterId)) return held;
        const previous = held[targetChapterId];
        return {
          ...held,
          [targetChapterId]: {
            text: merged.textChanged ? merged.text : (previous?.text ?? ""),
            ranges:
              Object.keys(merged.ranges).length === 0
                ? (previous?.ranges ?? {})
                : merged.ranges,
          },
        };
      },
      /**
       * 失败横条上这一句是「正文 · X 保存失败」，X 孤零零一个词，旁边没有号可借。
       * 而 `subjectOf`（`api/writeQueue.ts`）碰上空 subject 会把它整个省掉，只剩
       * 「正文保存失败」——作者连丢的是哪一章都不知道。所以走 `chapterLabel`。
       *
       * 包是拿 ref 现拼的，不用渲染体里的 `planWork`：理由和上面取 `chapter` 那句
       * 一样，这个函数会被登记时就定死的 `restore` 闭包调到，那里的 `planWork`
       * 永远停在第一次渲染。
       */
      describe: {
        scope: "正文",
        subject,
        action: "update",
      },
      /**
       * **允许 `"keep"` 的两处之一**（另一处是同走这个 job 的 `setBeatRanges`）。
       * 判据是「本地状态本身就是作者亲手打进去的那份劳动」：回滚会把作者刚敲的
       * 一段字从屏幕上抹掉，那正是这条写入线要防的损失。用户 2026-08-26 批准。
       *
       * 同一片的 `addBeat` / `renameBeat` / `setBeatColor` /
       * `setBeatTailFollowing` **一律默认回滚**——它们是结构性变更，不是打进去的字。
       */
      failureMode: "keep",
      /*
        底稿（BASECHECK）：这一章正文那一槽的已确认值（这一场新建的章那一格不存在，算 ""——刚建出来就是空的）。〔改用最新内容〕屏幕上换成库里那一份，
        再接一次书：后端改正文时可能跟着挪了节拍范围，范围那一槽要跟上。
      */
      baseCheck: {
        cell: `chapterText:${targetChapterId}`,
        label: `「${subject}」的正文`,
        base: (held) => ({ text: held[targetChapterId]?.text ?? "" }),
        adopt: (held, current) => ({
          ...held,
          [targetChapterId]: { text: String(current.text ?? ""), ranges: held[targetChapterId]?.ranges ?? {} },
        }),
        show: (current) => {
          draftsRef.current = { ...draftsRef.current, [targetChapterId]: String(current.text ?? "") };
          setDrafts(draftsRef.current);
          void landRemoteWorkRef.current("author");
        },
      },
    });
  };

  /**
   * 换一章之前，把等在防抖里的正文立刻发出去。
   *
   * 离开一章是一次提交，不是「等计时器想起来」——作者写完一章、切走、把应用关掉，
   * 中间只隔着一次点击，那 300 毫秒足够把最后一句话留在内存里。这与资料失焦时
   * `flushMaterialWrites` 做的是同一件事（规格 2.4：切换到另一个对象 / 另一章时
   * 必须 flush）。
   *
   * 失焦那一档由下面那个监听器管，不在这里。
   */
  const goToChapter = (id: string) => {
    queue.flush();
    setChapterId(id);
  };

  /**
   * 卡上 ↗ 按下去那一刻记下作者原来在哪（`returnRef`）。这一次 live 里已经记着一处（连着点了几张卡的 ↗）就不再记：回去回的是头一次之前那一处。
   */
  const noteReturn = () => {
    if (returnRef.current !== null) return;
    returnRef.current = captureNav();
  };

  /**
   * 此刻在哪（一份导航快照：哪一页、哪一章哪一拍、故事计划 / 世界观哪一格选着谁、两个「此刻」的覆盖、正文滚到哪）。~~只给卡上 ↗ 记「回到哪」用~~——
   * 作者 11-15 批的标签页（单子 order-tabs 第 1 节「每个标签记着自己的样子」）：每个标签存一份，切回来照它摆（`applyNav`）。读的是每一拍都刷新的
   * `navNowRef`，不吃 `value` 那个 useMemo 的依赖表。
   */
  const captureNav = (options: { scroll?: boolean } = {}): ReturnPoint => {
    const read = options.scroll === false ? null : manuscriptScrollRef.current;
    const now = navNowRef.current;
    return {
      ...now,
      manuscript: now.surface === "write" && now.chapterId !== null && read !== null ? { chapterId: now.chapterId, top: read() } : null,
    };
  };

  /** 取走记着的那一处（取了就清）。 */
  const takeReturn = () => {
    const back = returnRef.current;
    returnRef.current = null;
    return back;
  };

  /**
   * 回到 ↗ 之前那一处：live 落点动过的那几格原样摆回去（次序同 `landAt`：先把压着的字发出去，再落格子、换章，最后换页），正文那一格滚回原来的位置
   * （`manuscriptRestore`，正文挂上来那一刻吃）。`null` 什么都不做。
   */
  const goBack = (back: ReturnPoint | null) => {
    if (back === null) return;
    applyNav(back);
  };

  /**
   * 照一份导航快照（`captureNav`）把那几格原样摆回去：先把压着的字发出去，再落格子、换章，最后换页；正文那一格滚回快照里的位置（`manuscriptRestore`，
   * 正文挂上来那一刻吃）。~~只是 ↗ 回去那一条（`goBack`）~~——标签页切换也走这里（作者 11-15，单子 order-tabs）。
   */
  const applyNav = (back: ReturnPoint, options?: { tab?: boolean }) => {
    queue.flush();
    // ~~`setSettingsCategory(back.settingsCategory)`~~：设置是一页，回到哪一页在最后（`back.page`）。
    setPlanPane(back.planPane);
    setLineId(back.lineId);
    setNodeId(back.nodeId);
    setPlanFocusId(back.planFocusId);
    setTimelineNodeOverride(back.timelineNodeOverride);
    setWorldPane(back.worldPane);
    setSettingView(back.settingView);
    setConceptId(back.conceptId);
    setRelationId(back.relationId);
    setCardCategoryId(back.cardCategoryId);
    setWorldTimeOverride(back.worldTimeOverride);
    setMaterialId(back.materialId);
    // 比的是此刻那一章（`chapterIdNowRef`）：标签页那一路从别的回调里调它，闭包里的 `chapterId` 可能是旧的。
    if (back.chapterId !== null && back.chapterId !== chapterIdNowRef.current) goToChapter(back.chapterId);
    setParagraph(back.paragraph);
    setBeatId(back.beatId);
    if (back.manuscript !== null) {
      const { chapterId: at, top } = back.manuscript;
      setManuscriptRestore((held) => ({ chapterId: at, top, requestId: (held?.requestId ?? 0) + 1 }));
    }
    setSurface(back.surface);
    // 按 ↗ 那一刻在「历史」「设置」页上：回到那一页（`setSurface` 收掉了，这里摆回来；同一次批里排在它后面）。
    if (back.page === "history") setDetour("history");
    // 调试页（单子 order-debug-mode）：同历史，摆回来就是那一页；选的哪条对话、哪一轮记在那个标签的页记忆里，不在会话上。
    if (back.page === "debug") setDetour("debug");
    // 切标签（`options.tab`）只换回设置页：落点（`settingsRequest`）一发，那一页认新号、落回快照里那一类，作者在这个标签里点过的那一类就没了
    // （e2e history-settings-pages「九页之间来回切」）。↗ 回去照旧落一次。
    if (back.page === "settings") {
      if (options?.tab === true) setDetour("settings");
      else setSettingsCategory(back.settingsCategory ?? "model");
    }
  };

  /**
   * 回复里的「第N章第a—b段」点一下（作者 10-21 转来的使用意见第 7 条）：不在创作页就切过去，切到那一章，正文滚到第 a 段、第 a 到 b 段闪一下
   * （`manuscriptJump`）。**只读**：不改书、不碰选区和焦点（切章照章树点一下那一条路 `goToChapter`）。
   */
  const jumpToParagraphs = (targetChapterId: string, from: number, to: number) => {
    setSurface("write");
    if (targetChapterId !== chapterId) goToChapter(targetChapterId);
    setManuscriptJump((held) => ({ chapterId: targetChapterId, from, to, requestId: (held?.requestId ?? 0) + 1 }));
  };

  /**
   * 预览换章就熄掉。
   *
   * 点开一条别的章的提议会先跳过去，那一下是**先跳章、后置预览**，两件事在同一个
   * 事件里做完，这个 effect 看到的是已经对上的一对。真正会走到这里的是另一种：
   * 作者自己从结构树里点走了。那时候预览挂的是另一章的正文，留着就是把 A 章的
   * diff 摆在 B 章的标题底下。
   *
   * **这一条从创作页挪到了这里**，因为预览已经不归创作页存了：它跨得过一次换页，
   * 而创作页一切走就卸掉，effect 跟着卸掉，作者在别的页面上换章就没人管了。
   *
   * 「当前这一章」按解析得到的那一章算，不是光比 `chapterId`：正在预览的那一章被
   * 删掉时 `chapterId` 可能还指着它，而屏幕上已经没有那一章了。
   */
  useEffect(() => {
    if (changePreview === null) return;
    if (
      changePreview.chapterId === chapterId &&
      work.chapters.some((item) => item.id === chapterId)
    ) {
      return;
    }
    /*
      走的是 `dismiss` 不是 `exit`：作者只是从这一处走开了，live mode 没关，队列里
      还没看过的那几条照旧排着（`liveMode.ts` 的 `dismiss` 抬头）。
    */
    runLive({ kind: "dismiss" });
    // 作者自己换走了：现在这一处是他选的，之后退出 live 不再把他拽回 ↗ 之前那一处（`returnRef`）。
    returnRef.current = null;
  }, [changePreview, chapterId, work.chapters]);

  /**
   * **离开一个字段就是一次提交**（规格 2.4 的第一种时刻）。
   *
   * 这一条装在 `document` 上，不是装在某个输入框上，理由有两条：
   *
   * 1. **正文编辑器没有可挂的口子。** `PlainTextManuscript` 那个 contentEditable
   *    只有 `onInput`，props 里也没有 commit / blur 回调，而本波不动那个文件。
   * 2. **就算有，一个口子也不够。** 「离开编辑器」有很多种走法——点顶栏、点右
   *    栏、切标签页、按 Tab。要的是「焦点离开了这个字段」这件事本身，而它只有
   *    一个来源。
   *
   * 判据是「这是不是一个能打字的地方」，不是「这是不是正文框」：作者在任何字段
   * 里敲完字挪开，都该当场落库。资料那边失焦时也调 `flushMaterialWrites`，两者
   * 从此是同一件事说两遍——重复调一次 `flush()` 是空操作。
   *
   * **捕获阶段，因为 `blur` 不冒泡。** 冒泡的那一个是 `focusout`，装它也行；选
   * `blur` 是因为真浏览器两个都发，而 `fireEvent.blur` 这类测试助手只发一个，
   * 装 `focusout` 会让「有没有接上失焦」这件事在测试里问不出来。
   */
  useEffect(() => {
    const commitOnLeavingAField = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const typable =
        target.isContentEditable ||
        target.hasAttribute("contenteditable") ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLInputElement;
      if (typable) queue.flush();
    };
    document.addEventListener("blur", commitOnLeavingAField, true);
    return () =>
      document.removeEventListener("blur", commitOnLeavingAField, true);
  }, [queue]);

  /** 一个节拍身上的属性改动：结构性的，所以一律默认回滚。 */
  const writeBeatPatch = (
    beatId: string,
    body: BeatPatchBody,
    change: (beat: Beat) => Beat,
  ) => {
    beatSlot.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: (base) => patchBeatWrite(beatId, base === undefined ? body : { ...body, base }),
      // 范围不收底稿（整组那几笔归第 5 批，CONTROL 11-25）：只带名字 / 颜色 / 末尾跟着。
      baseCheck: beatBase<undefined>(beatId, () => sentKeys(["title", "color", "tailFollowing"])(body)),
      confirm: (held) =>
        Object.fromEntries(
          Object.entries(held).map(([holderId, beats]) => [
            holderId,
            beats.map((beat) => (beat.id === beatId ? change(beat) : beat)),
          ]),
        ),
      describe: { scope: "节拍", subject: beatLabel(beatId), action: "update" },
    });
  };

  const materialLabel = (id: string): string =>
    materialsRef.current.find((item) => item.id === id)?.title ?? "";

  const insertMaterial = (spec?: MaterialSeed) => {
    // 这份资料身上可能还压着没发出去的编辑。新建带的是「现在有几份」算出来的
    // position，而服务端拿包里已存的那些校验它的唯一性——先把等着的发出去，
    // 这一次才是对着同一份状态算的（规格 2.4）。
    queue.flush();
    const id = spec?.id ?? ulid();
    const material: Material =
      spec === undefined
        ? {
            id,
            position: materialsRef.current.length,
            title: "新参考资料",
            useWhen: "",
            body: "",
          }
        : {
            id,
            position: spec.position,
            title: spec.title,
            useWhen: spec.useWhen,
            body: spec.body,
          };
    /**
     * 放进那一组的哪一格。**资料页那条路仍旧是「追加在末尾」，一个字没变**；采纳那条路
     * 要落在一个确切的槽上，所以插完要把后面几张重编一遍（`position` 在服务端是 `UNIQUE`，
     * 理由见 `renumbered`）。
     *
     * 两处（本地 state 与写入链的已确认值）用**同一个函数**：各写一遍的话，一次失败回滚
     * 之后屏幕上那一列和链手上那一份就会差一格，而那种差看不见。
     */
    const place = (held: readonly Material[]): Material[] => {
      if (spec === undefined) return [...held, material];
      const rest = [...held];
      rest.splice(Math.max(0, Math.min(spec.position, rest.length)), 0, material);
      return renumbered(rest);
    };
    setMaterials(place(materialsRef.current));
    materialSlot.write({
      send: () => createMaterial(material),
      confirm: (held) => place(held),
      describe: { scope: "参考资料", subject: material.title, action: "create" },
    });
    return id;
  };

  /** 资料里作者打字的那几格（D-3）：只改这几格的一笔存不上留在屏幕上；别的字段（改属性）照旧回滚。 */
  const MATERIAL_TYPING_FIELDS = new Set(["title", "body", "useWhen"]);
  const updateMaterial = (id: string, patch: MaterialPatch, failure?: FailureMode) => {
    setMaterials(
      materialsRef.current.map((item) =>
        item.id === id ? { ...item, ...patch } : item,
      ),
    );
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）、改属性的那几样传 / 算成 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? (Object.keys(patch).every((field) => MATERIAL_TYPING_FIELDS.has(field)) ? "keep" : "rollback");
    materialSlot.patch<MaterialPatch>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      key: mode === "keep" ? id : `${id}:once`,
      merge: (previous) => ({ ...previous, ...patch }),
      send: (merged, base) => patchMaterial(id, base === undefined ? merged : { ...merged, base }),
      baseCheck: rowBase<Material, MaterialPatch>({
        cell: `material:${id}`,
        label: `资料「${materialLabel(id)}」`,
        id,
        keys: sentKeys(["title", "useWhen", "body"]),
        screen: { read: () => materialsRef.current, write: setMaterials },
      }),
      confirm: (held, merged) =>
        held.map((item) => (item.id === id ? { ...item, ...merged } : item)),
      describe: { scope: "参考资料", subject: materialLabel(id), action: "update" },
    });
  };

  const reorderMaterials = (orderedIds: readonly string[]): void => {
    const order = [...orderedIds];
    const byId = (held: readonly Material[]): Material[] =>
      renumbered([...held].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)));
    const moved = materialsRef.current.find((item, index) => order[index] !== item.id);
    // 同 `reorderVolumes`：先把压着的写入发出去，这一次对着同一份状态。
    queue.flush();
    setMaterials(byId(materialsRef.current));
    materialSlot.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: () => reorderMaterialsWrite({ materialIds: order }),
      confirm: (held) => byId(held),
      describe: { scope: "参考资料", subject: moved?.title ?? "参考资料的顺序", action: "move" },
    });
  };

  const deleteMaterial = (id: string, option: TombstoneWrite = {}) => {
    // 同 `insertMaterial`：先把压在这份资料上的编辑发出去，再删。不然那一笔回来
    // 是 404——顺序不对，不是内容不对。
    queue.flush();
    const name = materialLabel(id);
    const remaining = renumbered(
      materialsRef.current.filter((item) => item.id !== id),
    );
    setMaterials(remaining);
    if (materialId === id) setMaterialId(remaining[0]?.id ?? null);
    materialSlot.write({
      send: async () => {
        const answered = await deleteMaterialWrite(id, { tombstone: option.tombstone });
        handTombstone(option, answered);
        return answered;
      },
      confirm: (held) => renumbered(held.filter((item) => item.id !== id)),
      describe: { scope: "参考资料", subject: name, action: "delete" },
    });
  };

  /** 写入失败横条上说是哪一张：标题同那张卡（正文第一行，空笔记「新笔记」）。 */
  const noteLabel = (id: string): string => noteTitle(notesRef.current.find((item) => item.id === id)?.body ?? "");

  /** 这一张挪到最前、`updatedAt` 记成此刻（本地那一份和写入链的已确认值用同一个函数，理由同 `insertMaterial` 的 `place`）。 */
  const noteToFront = (held: readonly Note[], id: string, body: string, at: string): Note[] => {
    const found = held.find((item) => item.id === id);
    if (found === undefined) return [...held];
    return [{ ...found, body, updatedAt: at }, ...held.filter((item) => item.id !== id)];
  };

  const insertNote = (folderId: string | null = null, seed?: NoteSeed): string => {
    // 同 `insertMaterial`：id 是前端铸的，先把压着的写入发出去，这一次是对着同一份状态。
    queue.flush();
    const at = new Date().toISOString();
    const keepTimes = seed?.createdAt !== undefined && seed.updatedAt !== undefined;
    // 建在哪个文件夹里：不给就是最外层（「笔记」组头那一颗）；文件夹行悬停出来的那颗「＋」给的是那个文件夹。
    const note: Note = {
      id: seed?.id ?? ulid(),
      body: seed?.body ?? "",
      createdAt: seed?.createdAt ?? at,
      updatedAt: seed?.updatedAt ?? at,
      folderId,
    };
    // 此刻建的排最前；带着原来两个时间放回去的，落在最后修改时间排到的那一格（同 `GET /work` 的倒序）。
    const place = (held: readonly Note[]): Note[] => {
      const rest = held.filter((item) => item.id !== note.id);
      if (!keepTimes) return [note, ...rest];
      const slot = rest.findIndex((item) => item.updatedAt < note.updatedAt);
      return slot < 0 ? [...rest, note] : [...rest.slice(0, slot), note, ...rest.slice(slot)];
    };
    setNotes(place(notesRef.current));
    noteSlot.write({
      send: () => createNote(note, keepTimes),
      confirm: (held) => place(held),
      describe: { scope: "笔记", subject: note.body === "" ? "新笔记" : noteTitle(note.body), action: "create" },
    });
    return note.id;
  };

  const updateNote = (id: string, body: string, updatedAt?: string, failure?: FailureMode) => {
    if (updatedAt !== undefined) {
      restoreNoteBody(id, body, updatedAt);
      return;
    }
    const at = new Date().toISOString();
    setNotes(noteToFront(notesRef.current, id, body, at));
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）传 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? "keep";
    noteSlot.patch<{ body: string }>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      key: mode === "keep" ? id : `${id}:once`,
      merge: () => ({ body }),
      send: (merged, base) => patchNote(id, base === undefined ? merged : { ...merged, base: { body: String(base.body ?? "") } }),
      // 底稿（BASECHECK）只带正文：`updatedAt` 是本地自己打的时间，和库里的对不上。
      baseCheck: rowBase<Note, { body: string }>({
        cell: `note:${id}`,
        label: `笔记「${noteLabel(id)}」`,
        id,
        keys: () => ["body"],
        screen: { read: () => notesRef.current, write: setNotes },
      }),
      confirm: (held, merged) => noteToFront(held, id, merged.body, at),
      // 正文和存好的那一份一样就不发（NOWRITE）：`confirm` 顺手换了最后修改时间、排到最前，照值比永远不一样，这里只比正文。
      noChange: (held, merged) => held.find((note) => note.id === id)?.body === merged.body,
      describe: { scope: "笔记", subject: noteLabel(id), action: "update" },
    });
  };

  /**
   * 撤回 AI 提议的「改正文」（G 单）：照原文写回去，**连最后修改时间**——落回列表里按那个时间排到的那一格（同 `insertNote` 带着两个时间放回
   * 一张删掉的笔记）。走同一个合并键（这一张笔记），压着的那几个字和它合成一笔：后写的赢，时间跟着这一笔。
   */
  const restoreNoteBody = (id: string, body: string, updatedAt: string) => {
    const place = (held: readonly Note[]): Note[] => {
      const found = held.find((item) => item.id === id);
      if (found === undefined) return [...held];
      const rest = held.filter((item) => item.id !== id);
      const slot = rest.findIndex((item) => item.updatedAt < updatedAt);
      const note = { ...found, body, updatedAt };
      return slot < 0 ? [...rest, note] : [...rest.slice(0, slot), note, ...rest.slice(slot)];
    };
    setNotes(place(notesRef.current));
    noteSlot.patch<{ body: string; updatedAt: string }>({
      // 撤回 AI 提议那一路，不是打字：照旧回滚（~~D-3 那一批也传 keep~~：采纳 / 撤回存不上要退回去，卡上才说得了「没有写进作品」）。
      key: id,
      merge: () => ({ body, updatedAt }),
      send: (merged, base) => patchNote(id, base === undefined ? merged : { ...merged, base: { body: String(base.body ?? "") } }),
      // 底稿（BASECHECK）只带正文：`updatedAt` 是本地自己打的时间，和库里的对不上。
      baseCheck: rowBase<Note, { body: string }>({
        cell: `note:${id}`,
        label: `笔记「${noteLabel(id)}」`,
        id,
        keys: () => ["body"],
        screen: { read: () => notesRef.current, write: setNotes },
      }),
      confirm: (held) => place(held),
      describe: { scope: "笔记", subject: noteLabel(id), action: "update" },
    });
  };

  const deleteNote = (id: string, option: TombstoneWrite = {}) => {
    // 同 `deleteMaterial`：先把压在这一张上的编辑发出去，再删。
    queue.flush();
    const name = noteLabel(id);
    setNotes(notesRef.current.filter((item) => item.id !== id));
    noteSlot.write({
      send: async () => {
        const answered = await deleteNoteWrite(id, { tombstone: option.tombstone });
        handTombstone(option, answered);
        return answered;
      },
      confirm: (held) => held.filter((item) => item.id !== id),
      describe: { scope: "笔记", subject: name, action: "delete" },
    });
  };

  /**
   * 挪一张笔记（拖进文件夹 / 拖回最外层）。**挪不算改了它**：`updatedAt` 不动，清单里的先后也不动——它在新文件夹里照最后修改时间落位，
   * 不跳到最前（同后端 `PUT /notes/{id}/location` 不碰 `updated_at`；同 Apple Notes）。挪之前先把压着的编辑发出去（同 `deleteNote`）：
   * 这一笔要是失败回滚，回滚放回去的已确认值里要有那几个字。
   */
  const moveNote = (id: string, folderId: string | null) => {
    const found = notesRef.current.find((item) => item.id === id);
    if (found === undefined || found.folderId === folderId) return;
    if (folderId !== null && !noteFoldersRef.current.some((folder) => folder.id === folderId)) return;
    queue.flush();
    const move = (held: readonly Note[]): Note[] => held.map((item) => (item.id === id ? { ...item, folderId } : item));
    setNotes(move(notesRef.current));
    noteSlot.write({
      send: () => relocateNote(id, folderId),
      confirm: (held) => move(held),
      describe: { scope: "笔记", subject: noteLabel(id), action: "move" },
    });
  };

  /** 写入失败横条上说是哪一个文件夹（空名字「未命名文件夹」）。 */
  const noteFolderLabel = (id: string): string => {
    const found = noteFoldersRef.current.find((folder) => folder.id === id);
    return found === undefined ? "" : noteFolderTitle(found);
  };

  const insertNoteFolder = (parentId: string | null, title: string = NEW_NOTE_FOLDER_TITLE, id?: string): string => {
    // 同 `insertNote`：id 是前端铸的，同一拍交回——那一行当场就要进改名。
    queue.flush();
    const folder: NoteFolder = { id: id ?? ulid(), parentId, title };
    // 本地那一份和写入链的已确认值用同一个函数（理由同 `insertMaterial` 的 `place`），排法同 `GET /work`。
    const place = (held: readonly NoteFolder[]): NoteFolder[] =>
      orderNoteFolders([...held.filter((item) => item.id !== folder.id), folder]);
    setNoteFolders(place(noteFoldersRef.current));
    noteFolderSlot.write({
      send: () => createNoteFolder(folder),
      confirm: (held) => place(held),
      describe: { scope: "笔记文件夹", subject: noteFolderTitle(folder), action: "create" },
    });
    return folder.id;
  };

  const renameNoteFolder = (id: string, title: string) => {
    const found = noteFoldersRef.current.find((folder) => folder.id === id);
    if (found === undefined || found.title === title) return;
    queue.flush();
    // 改了名在同一层里换位置（同一层按名字排），不等重读。
    const rename = (held: readonly NoteFolder[]): NoteFolder[] =>
      orderNoteFolders(held.map((folder) => (folder.id === id ? { ...folder, title } : folder)));
    setNoteFolders(rename(noteFoldersRef.current));
    noteFolderSlot.write({
      send: (base) => patchNoteFolder(id, base === undefined ? { title } : { title, base: { title: String(base.title ?? "") } }),
      baseCheck: rowBase<NoteFolder, undefined>({
        cell: `noteFolder:${id}`,
        label: `笔记文件夹「${noteFolderTitle(found)}」`,
        id,
        keys: () => ["title"],
        screen: { read: () => noteFoldersRef.current, write: (rows) => setNoteFolders(orderNoteFolders(rows)) },
      }),
      confirm: (held) => rename(held),
      describe: { scope: "笔记文件夹", subject: noteFolderTitle(found), action: "update" },
    });
  };

  const moveNoteFolder = (id: string, parentId: string | null) => {
    const found = noteFoldersRef.current.find((folder) => folder.id === id);
    if (found === undefined || found.parentId === parentId) return;
    // 挪进它自己或它下面的文件夹：什么都不做（后端也会 422）。拖动那一层也问这一个函数，拖到那种地方根本不亮。
    if (!canMoveNoteFolder(noteFoldersRef.current, id, parentId)) return;
    queue.flush();
    const move = (held: readonly NoteFolder[]): NoteFolder[] =>
      orderNoteFolders(held.map((folder) => (folder.id === id ? { ...folder, parentId } : folder)));
    setNoteFolders(move(noteFoldersRef.current));
    noteFolderSlot.write({
      send: () => relocateNoteFolder(id, parentId),
      confirm: (held) => move(held),
      describe: { scope: "笔记文件夹", subject: noteFolderTitle(found), action: "move" },
    });
  };

  /**
   * 删一个文件夹，连里面的一起：本地当场拿掉那一棵子树（它下面每一层的文件夹、每一层的笔记）——开着那些笔记的标签页下一拍就是占位
   * （F1）。**一次写入动到两片**（文件夹、笔记），走 `queue.write`：失败时两片一起回滚。
   *
   * 回包里的两份账（`deleted` / `deletedNotes`）拿回来对这边拿掉的那一份，**对不上就报错**（同删时间点的 `cascadeMismatch`：服务端多删了
   * 和这边少算了是两件事，横条要说得出是哪一种）。已确认值用 `amend` 从它自己那一份里减掉这一棵，不拿本地状态整份去盖——本地别处可能
   * 压着还没进包的改动。
   */
  const deleteNoteFolder = (id: string, option: TombstoneWrite = {}) => {
    if (!noteFoldersRef.current.some((folder) => folder.id === id)) return;
    // 先把压着的编辑发出去（里面某张笔记正打着字）：不然那一笔排在删除后面，回来是 404。
    queue.flush();
    const name = noteFolderLabel(id);
    const doomedFolders = noteFolderSubtree(noteFoldersRef.current, id);
    const doomedNotes = new Set(
      notesRef.current
        .filter((note) => note.folderId !== null && doomedFolders.has(note.folderId))
        .map((note) => note.id),
    );
    setNoteFolders(noteFoldersRef.current.filter((folder) => !doomedFolders.has(folder.id)));
    setNotes(notesRef.current.filter((note) => !doomedNotes.has(note.id)));
    queue.write({
      send: async () => {
        const answered = await deleteNoteFolderWrite(id, { tombstone: option.tombstone });
        if (!answered.ok) return answered;
        const differ: string[] = [];
        if (!sameIds([...doomedFolders], answered.deleted)) {
          differ.push(`删掉的文件夹：服务端是 ${idList(answered.deleted)}，这边拿掉的是 ${idList([...doomedFolders])}`);
        }
        if (!sameIds([...doomedNotes], answered.deletedNotes)) {
          differ.push(`跟着删掉的笔记：服务端是 ${idList(answered.deletedNotes)}，这边拿掉的是 ${idList([...doomedNotes])}`);
        }
        if (differ.length > 0) {
          return { ok: false, failure: { kind: "cascade_mismatch", detail: differ.join("；") } };
        }
        handTombstone(option, answered);
        return { ok: true, revision: answered.revision };
      },
      confirm: () => {
        noteFolderSlot.amend((held) => held.filter((folder) => !doomedFolders.has(folder.id)));
        noteSlot.amend((held) => held.filter((note) => !doomedNotes.has(note.id)));
      },
      describe: { scope: "笔记文件夹", subject: name, action: "delete" },
    });
  };

  const writingRuleLabel = (id: string): string =>
    writingRulesRef.current.find((rule) => rule.id === id)?.text ?? "";

  /**
   * 新增一条守则。**正文由调用方给、而且必须非空**：服务端 `strip()` 之后为空是 422
   * （`backend/tests/test_writing_rules.py`），所以守则页是「先打字、再添加」，不是先摆一
   * 个空行出来——一个发不出去的空行留在屏幕上，作者会以为它在包里。
   *
   * 先 `queue.flush()` 同 `insertMaterial`，理由更直白一点：id 是前端铸的，而服务端对同一个
   * id 的第二次 POST 回 409 `rule_exists`。
   */
  const insertWritingRule = (text: string, origin: WritingRuleOrigin = {}): string => {
    queue.flush();
    // 采纳那条路带 id 进来（后端提议时铸好的，前端不重铸，`design.md §10`）；守则页不带，
    // 自己铸一个——和从前一模一样。
    const id = origin.id ?? ulid();
    /*
      `createdAt` / `updatedAt` 是本地先记的一个时刻，**不是**服务端那一份：服务端自己写
      created_at，下次载入回来的是它那一份。这两格在这里只用来排序（守则页按 createdAt 排），
      差几毫秒不改变任何顺序——新增的这条本来就排在最后。
    */
    const at = new Date().toISOString();
    const rule: WritingRule = {
      id,
      text,
      enabled: origin.restore?.enabled ?? true,
      createdAt: origin.restore?.createdAt ?? at,
      updatedAt: origin.restore?.updatedAt ?? at,
      // 作者在守则页手写的这一条没有来源；有来源的只有「加进写作守则」那张提议卡采纳出来的。
      sourceChangeItemId: origin.sourceChangeItemId ?? null,
      // 新建的一律是全部（守则页上建好再勾）；采纳、撤回带进来的照它。
      scope: origin.scope ?? [],
    };
    setWritingRules([...writingRulesRef.current, rule]);
    writingRuleSlot.write({
      send: () => createWritingRule(rule, origin.restore !== undefined),
      confirm: (held) => [...held, rule],
      describe: { scope: "写作守则", subject: text, action: "create" },
    });
    return id;
  };

  /** 改正文、启停都走这一条：同 `updateMaterial`，打字走合并器（一个字一次 PATCH 是三十次写入）。 */
  const updateWritingRule = (id: string, patch: WritingRulePatch, failure?: FailureMode) => {
    setWritingRules(
      writingRulesRef.current.map((rule) =>
        rule.id === id ? { ...rule, ...patch } : rule,
      ),
    );
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）、改属性的那几样传 / 算成 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? (Object.keys(patch).every((field) => field === "text") ? "keep" : "rollback");
    writingRuleSlot.patch<WritingRulePatch>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      key: mode === "keep" ? id : `${id}:once`,
      merge: (previous) => ({ ...previous, ...patch }),
      send: (merged, base) => patchWritingRule(id, base === undefined ? merged : { ...merged, base }),
      // 底稿（BASECHECK）不带 `updatedAt`（只存不比，撤回时写回旧时间用的）。
      baseCheck: rowBase<WritingRule, WritingRulePatch>({
        cell: `writingRule:${id}`,
        label: `写作守则「${writingRuleLabel(id)}」`,
        id,
        keys: sentKeys(["text", "enabled", "scope"]),
        screen: { read: () => writingRulesRef.current, write: setWritingRules },
      }),
      confirm: (held, merged) =>
        held.map((rule) => (rule.id === id ? { ...rule, ...merged } : rule)),
      describe: {
        scope: "写作守则",
        subject: writingRuleLabel(id),
        action: "update",
      },
    });
  };

  const deleteWritingRule = (id: string, option: TombstoneWrite = {}) => {
    // 同 `deleteMaterial`：压在这一条上的编辑先发出去，不然那一笔回来是 404——顺序不对，
    // 不是内容不对。
    queue.flush();
    const name = writingRuleLabel(id);
    setWritingRules(writingRulesRef.current.filter((rule) => rule.id !== id));
    writingRuleSlot.write({
      send: async () => {
        const answered = await deleteWritingRuleWrite(id, { tombstone: option.tombstone });
        handTombstone(option, answered);
        return answered;
      },
      confirm: (held) => held.filter((rule) => rule.id !== id),
      describe: { scope: "写作守则", subject: name, action: "delete" },
    });
  };

  /** One walk over whichever list holds this kind of card. */
  const patchCard = (
    kind: CardKind,
    id: string,
    change: (card: Concept | Relation) => Concept | Relation,
  ) => {
    if (kind === "concept") {
      setConcepts(
        conceptsRef.current.map((card) =>
          card.id === id ? (change(card) as Concept) : card,
        ),
      );
      return;
    }
    setRelations(
      relationsRef.current.map((card) =>
        card.id === id ? (change(card) as Relation) : card,
      ),
    );
  };

  /**
   * 卡片正文是打字，所以走合并器：同一张卡的同一个时刻反复敲，合成一次
   * `PUT`，静止 300ms 或失焦（`flushCardWrites`）时发出去。
   *
   * key 里必须带上时刻——同一张卡的「初始」和某一刻的版本是两份文本，共用一个
   * key 会让后写的那份把前一份挤掉，而它们本该各发各的。
   */
  const writeCardText = (
    kind: CardKind,
    id: string,
    timeId: string | null,
    text: string,
    failure?: FailureMode,
  ) => {
    patchCard(kind, id, (card) =>
      timeId === null
        ? { ...card, description: text }
        : { ...card, snapshots: { ...card.snapshots, [timeId]: text } },
    );
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）、改属性的那几样传 / 算成 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? "keep";
    cards.patch<{ timePointId: string | null; text: string }>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      key: mode === "keep" ? `${kind}:${id}:${timeId ?? ""}` : `${`${kind}:${id}:${timeId ?? ""}`}:once`,
      // 整段文本是一次全量 PUT，后一次直接盖掉前一次——没有要累加的东西。
      merge: () => ({ timePointId: timeId, text }),
      send: (merged, base) => putCardText(kind, id, base === undefined ? merged : { ...merged, base: { text: (base.text ?? null) as string | null } }),
      /*
        底稿（BASECHECK）：最初那一份是卡上的 `description`；某一刻是那一刻自己那一版，那一刻原来没有自己那一版就是 `null`（和存了一份空的分开，后端同一个
        分法）。
      */
      baseCheck: cardBase<{ timePointId: string | null; text: string }>({
        kind,
        id,
        cell: `cardText:${kind}:${id}:${timeId ?? ""}`,
        label: timeId === null ? `${cardWord(kind, id)}的描述` : `${cardWord(kind, id)}在「${timeNodeLabel(timeId)}」那一刻的描述`,
        keys: () => ["text"],
        read: (card) => (timeId === null ? card.description : (card.snapshots[timeId] ?? null)),
        put: (card, _key, value) => {
          if (timeId === null) return { ...card, description: typeof value === "string" ? value : "" };
          const snapshots = { ...card.snapshots };
          if (typeof value === "string") snapshots[timeId] = value;
          else delete snapshots[timeId];
          return { ...card, snapshots };
        },
      }),
      confirm: (held, merged) =>
        confirmedWithCard(held, kind, id, (card) =>
          merged.timePointId === null
            ? { ...card, description: merged.text }
            : {
                ...card,
                snapshots: {
                  ...card.snapshots,
                  [merged.timePointId]: merged.text,
                },
              },
        ),
      /*
        和书里那一份一样就不发（NOWRITE 返工 3）：那一刻有自己那一版就比它；**那一刻原来没有自己那一版**就比那一刻生效的那一份（接着用前面那一版，`versionAt`）——
        照 `confirm` 套出来多一份版本、照值比永远是「改了」，打一个字再删掉就凭空多存一份和前面一模一样的版本（e2e look-only 关系卡那一组量出来的）。
      */
      noChange: (held, merged) => {
        const card = (kind === "concept" ? held.concepts : held.relations).find((one) => one.id === id);
        if (card === undefined) return false;
        if (merged.timePointId === null) return card.description === merged.text;
        if (merged.timePointId in card.snapshots) return card.snapshots[merged.timePointId] === merged.text;
        return versionAt({ ...workRef.current, timeNodes: timeNodesRef.current }, card, merged.timePointId).text === merged.text;
      },
      describe: {
        scope: cardScope(kind),
        subject: cardLabel(kind, id),
        action: "update",
        // 写在某一刻的那一份（EXP-BATCH8 单 26 · R6）：那一刻叫什么**现在**记下。那个时间点要是被 AI 删了，那一笔回 `TIME_POINT_GONE`，横条和摆出来
        // 的那一块字说「「青绫抵司」这个时间点已经不在书里了」——到那时接过书的话，本地时间轴里已经查不到它叫什么了。
        ...(timeId === null ? {} : { moment: { name: timeNodeLabel(timeId), cell: "描述" } }),
      },
    });
  };

  /** 一张卡的字段值改一刻（本地状态、已确认值共用的纯变换）：`unset` 删那一刻自己的那几格；最初那一份写空值就是删。 */
  const withFieldValues = <C extends Concept | Relation>(
    card: C,
    timeId: string | null,
    values: Record<string, FieldValue>,
    unset: readonly string[] = [],
  ): C => {
    const key = timeId ?? "";
    const next: Record<string, Record<string, FieldValue>> = { ...card.fieldValues };
    const put = (field: string, value: FieldValue | undefined) => {
      const history = { ...(next[field] ?? {}) };
      if (value === undefined || (key === "" && isEmptyValue(value))) delete history[key];
      else history[key] = value;
      if (Object.keys(history).length === 0) delete next[field];
      else next[field] = history;
    };
    for (const field of unset) put(field, undefined);
    for (const [field, value] of Object.entries(values)) put(field, value);
    return { ...card, fieldValues: next };
  };

  const patchCardValues = (held: CardState, kind: CardKind, id: string, change: <C extends Concept | Relation>(card: C) => C): CardState =>
    kind === "concept"
      ? { ...held, concepts: held.concepts.map((card) => (card.id === id ? change(card) : card)) }
      : { ...held, relations: held.relations.map((card) => (card.id === id ? change(card) : card)) };

  /**
   * 卡上某一刻几格字段值的底稿（BASECHECK）：照请求的形状——`values` 是那一刻原来有自己那一格的（值可以是空的），`unset` 是那一刻原来没有自己那一格的
   * （后端 `_verify_field_values_base` 同一个分法；最初那一刻存空值就是没有，`withFieldValues` 本来就删掉它）。
   */
  const fieldValuesBase = <M,>(kind: CardKind, id: string, timeId: string | null, fieldIds: (merged: M) => readonly string[]): BaseCheck<CardState, M> => {
    const key = timeId ?? "";
    const find = (held: CardState) => (kind === "concept" ? held.concepts : held.relations).find((card) => card.id === id) as Concept | Relation | undefined;
    const apply = <C extends Concept | Relation>(card: C, current: BaseCells): C => {
      const values = (current.values ?? {}) as Record<string, FieldValue>;
      const unset = Array.isArray(current.unset) ? (current.unset as string[]) : [];
      return withFieldValues(card, timeId, values, unset);
    };
    return {
      cell: `cardValues:${kind}:${id}:${key}`,
      label: `${cardWord(kind, id)}的字段`,
      base: (held, merged) => {
        const card = find(held);
        if (card === undefined) return {};
        const values: Record<string, FieldValue> = {};
        const unset: string[] = [];
        for (const fieldId of fieldIds(merged)) {
          const history = card.fieldValues[fieldId] ?? {};
          if (key in history) values[fieldId] = history[key];
          else unset.push(fieldId);
        }
        return { values, unset };
      },
      adopt: (held, current) => patchCardValues(held, kind, id, (one) => apply(one, current)),
      show: (current) => {
        const now = patchCardValues({ concepts: conceptsRef.current, relations: relationsRef.current }, kind, id, (one) => apply(one, current));
        if (kind === "concept") setConcepts(now.concepts);
        else setRelations(now.relations);
      },
    };
  };

  const writeCardFieldValues = (kind: CardKind, id: string, timeId: string | null, values: Record<string, FieldValue>) => {
    const card = (kind === "concept" ? conceptsRef.current : relationsRef.current).find((one) => one.id === id);
    if (card === undefined) return;
    const fields = fieldsOf(kind, card.type);
    // 多选按选项表次序（同后端）；不在这张卡分类里的字段不发（后端会 422 整笔拒掉）。
    const normalized = Object.fromEntries(
      Object.entries(values).flatMap(([fieldId, value]) => {
        const field = fields.find((one) => one.id === fieldId);
        return field === undefined || valueProblem(field, value) !== null ? [] : [[fieldId, normalizeValue(field, value)] as const];
      }),
    );
    if (Object.keys(normalized).length === 0) return;
    const now = patchCardValues({ concepts: conceptsRef.current, relations: relationsRef.current }, kind, id, (one) => withFieldValues(one, timeId, normalized));
    if (kind === "concept") setConcepts(now.concepts);
    else setRelations(now.relations);
    cards.patch<{ timePointId: string | null; values: Record<string, FieldValue> }>({
      key: `${kind}:${id}:fields:${timeId ?? ""}`,
      // 同一刻接着改别的格子：攒成一笔（前面那几格还要发）；同一格后写的盖掉先写的。
      merge: (previous) => ({ timePointId: timeId, values: { ...(previous?.values ?? {}), ...normalized } }),
      send: (merged, base) => putCardFieldValues(kind, id, base === undefined ? merged : { ...merged, base: base as { values: Record<string, FieldValue>; unset: string[] } }),
      baseCheck: fieldValuesBase<{ timePointId: string | null; values: Record<string, FieldValue> }>(kind, id, timeId, (merged) => Object.keys(merged.values)),
      confirm: (held, merged) =>
        patchCardValues(held, kind, id, (one) => withFieldValues(one, merged.timePointId, merged.values)),
      describe: { scope: cardScope(kind), subject: cardLabel(kind, id), action: "update" },
    });
  };

  const clearCardFieldValues = (kind: CardKind, id: string, timeId: string, fieldIds: readonly string[]) => {
    if (fieldIds.length === 0) return;
    // 同 `clearCardVersion`：要撤的那一刻可能还压在合并器里，不先发就会「先撤后写」，那几格自己活回来。
    queue.flush();
    const unset = [...fieldIds];
    const now = patchCardValues({ concepts: conceptsRef.current, relations: relationsRef.current }, kind, id, (one) => withFieldValues(one, timeId, {}, unset));
    if (kind === "concept") setConcepts(now.concepts);
    else setRelations(now.relations);
    cards.write({
      send: (base) =>
        putCardFieldValues(kind, id, {
          timePointId: timeId,
          values: {},
          unset,
          ...(base === undefined ? {} : { base: base as { values: Record<string, FieldValue>; unset: string[] } }),
        }),
      baseCheck: fieldValuesBase<undefined>(kind, id, timeId, () => unset),
      confirm: (held) => patchCardValues(held, kind, id, (one) => withFieldValues(one, timeId, {}, unset)),
      describe: { scope: cardScope(kind), subject: cardLabel(kind, id), action: "update" },
    });
  };

  /**
   * 别名。整份数组一次覆盖，形状照 `writeCardText`。
   *
   * **本地留空行、上线滤空行**：作者把一行清空是在重打，行不能当场消失（消失了光标也就没
   * 了）；而空别名后端不收（`cards.py`：`aliases must be non-empty strings`）。所以本地收
   * 下原样，`send` 之前滤一遍——这正是设计稿 §4.3「去首尾空白后为空 → 那一行当作删除，不发」。
   *
   * 顺带记一笔实测：后端还会**静默去重**（`dict.fromkeys` + strip），重复的别名不会报错，
   * 只是存进去少一条。前端不另挡，屏幕上那份下次载入会跟着变。
   */
  const writeCardAliases = (kind: CardKind, id: string, aliases: string[], failure?: FailureMode) => {
    patchCard(kind, id, (card) => ({ ...card, aliases }));
    // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）传 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
    const mode: FailureMode = failure ?? "keep";
    cards.patch<{ aliases: string[] }>({
      // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
      failureMode: mode,
      key: mode === "keep" ? `${kind}:${id}:aliases` : `${`${kind}:${id}:aliases`}:once`,
      merge: () => ({ aliases: aliases.filter((alias) => alias.trim() !== "") }),
      send: (merged, base) => {
        const body = base === undefined ? merged : { ...merged, base: { aliases: base.aliases as string[] } };
        return kind === "concept" ? patchConcept(id, body) : patchRelation(id, body);
      },
      baseCheck: cardBase<{ aliases: string[] }>({ kind, id, cell: `card:${kind}:${id}:aliases`, label: `${cardWord(kind, id)}的别名`, keys: () => ["aliases"] }),
      confirm: (held, merged) =>
        confirmedWithCard(held, kind, id, (card) => ({ ...card, ...merged })),
      describe: {
        scope: cardScope(kind),
        subject: cardLabel(kind, id),
        action: "update",
      },
    });
  };

  // ~~`writeCardAddressForms`（称谓，只有概念卡有）~~：作者 10-06「彻底删除称谓字段」，连同后端那一列一起删了。

  /** 失焦时把等在防抖里的卡片正文立刻发出去（规格 2.4）。 */
  const flushCardWrites = () => queue.flush();

  const clearCardVersion = (kind: CardKind, id: string, timeId: string, option: TombstoneWrite = {}) => {
    // 删的正是可能还压在合并器里的那一刻。不先发就会「先删后写」，那一版会
    // 自己活回来。
    queue.flush();
    const name = cardLabel(kind, id);
    patchCard(kind, id, (card) => {
      const snapshots = { ...card.snapshots };
      delete snapshots[timeId];
      return { ...card, snapshots };
    });
    cards.write({
      send: async () => {
        const answered = await deleteCardSnapshot(kind, id, timeId, { tombstone: option.tombstone });
        handTombstone(option, answered);
        return answered;
      },
      confirm: (held) =>
        confirmedWithCard(held, kind, id, (card) => {
          const snapshots = { ...card.snapshots };
          delete snapshots[timeId];
          return { ...card, snapshots };
        }),
      describe: { scope: cardScope(kind), subject: name, action: "delete" },
    });
  };

  const setCardExistence = (
    kind: CardKind,
    id: string,
    patch: Partial<Pick<Tensed, "existsFrom" | "existsUntil">>,
  ) => {
    // 收窄存在区间会让区间外的版本失效。先把待发的那一版发出去，两笔的先后
    // 才是作者动作的先后。
    queue.flush();
    patchCard(kind, id, (card) => ({ ...card, ...patch }));
    cards.write({
      // 改一格 / 换位置：套上去和书里一样（拖到原处、选回原来那一个）就不发（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）。
      unlessUnchanged: true,
      send: (base) => patchCardExistence(kind, id, base === undefined ? patch : { ...patch, base }),
      baseCheck: cardBase<undefined>({
        kind,
        id,
        cell: `card:${kind}:${id}:existence`,
        label: `${cardWord(kind, id)}的登场 / 退场`,
        keys: () => sentKeys(["existsFrom", "existsUntil"])(patch),
      }),
      confirm: (held) =>
        confirmedWithCard(held, kind, id, (card) => ({ ...card, ...patch })),
      describe: {
        scope: cardScope(kind),
        subject: cardLabel(kind, id),
        action: "update",
      },
    });
  };

  /**
   * 前端这一边数出来的「被清空了引用的那些行」，形状与服务端 `delete_time_node`
   * 回的 `cleared` 一模一样，好让两份账能直接比。
   *
   * **从删除之前的状态数**——调用点负责这一点，见 `deleteTimeNode`。
   */
  const clearedAccount = (doomed: ReadonlySet<string>): ClearedRefs => {
    // 规则只有一份，在 `model.ts` 的 `timeDeleteAccount`：删除之前的确认框数的也是它。
    // 这里只负责把「此刻」拼出来——章的钉住以作者重新钉过的那一份为准，同 `currentWork`。
    const account = timeDeleteAccount(
      {
        nodes: nodesRef.current,
        chapters: chaptersRef.current.map((chapter) => ({
          ...chapter,
          timePointId:
            chapter.id in chapterTimePointsRef.current
              ? chapterTimePointsRef.current[chapter.id]
              : chapter.timePointId,
        })),
        concepts: conceptsRef.current,
        relations: relationsRef.current,
      },
      doomed,
    );
    return {
      planNodes: account.planNodes,
      textRefs: account.textRefs,
      chapters: account.chapters,
      // 服务端把两张卡表并成一列，键是 `kind:id`（`backend/cards.py:364`）。
      cards: account.cards,
    };
  };

  /**
   * Deleting a moment takes the whole subtree under it, and clears every
   * reference that named one of the moments in it: the snapshots cards keyed
   * on them, the 登场时间 / 退场时间 ends that pointed at them, and the
   * `timePointId` on plan nodes, on their text refs, and on chapters.
   *
   * A card's 初始 description survives all of this. It belongs to no moment,
   * which is the whole reason it is the fallback `versionAt()` lands on.
   *
   * Cleared rather than left dangling: these cards are editable, so a snapshot
   * under a key nothing can resolve would be a version the author can neither
   * see, open, nor delete — and one that would come back to life if the id
   * were ever handed out again.
   */
  const deleteTimeNode = (id: string, option: TombstoneWrite = {}): WriteRefusal | undefined => {
    const held = timeNodesRef.current;
    if (!held.some((node) => node.id === id)) return refuse("这个时间点已经不在了");
    /**
     * 这棵子树上可能还压着没发出去的标题 / 描述编辑。不先发就成了「先删后写」，
     * 那一笔回来是 404——顺序不对，不是内容不对（规格 2.4，同 `deletePlanNode`）。
     */
    queue.flush();
    const name = timeNodeLabel(id);
    const doomed = timeSubtreeIds(held, id);

    /**
     * 对账用的两份账**都在清空之前算**，而且都从清空前的状态算：清完再数，数出来
     * 的永远是空的，那种对账不可能变红
     * （`docs/spec/guides/can-this-check-fail.md`）。
     */
    const expectedDeleted = [...doomed];
    const expectedCleared = clearedAccount(doomed);

    const nextTimeNodes = removeTimeSubtree(held, id);
    setTimeNodes(nextTimeNodes);
    const clearNode = (node: PlanNode): PlanNode => ({
      ...node,
      timePointId:
        node.timePointId && doomed.has(node.timePointId)
          ? null
          : node.timePointId,
      textRefs: node.textRefs.map((ref) => ({
        ...ref,
        timePointId:
          ref.timePointId && doomed.has(ref.timePointId)
            ? null
            : ref.timePointId,
      })),
    });
    const nextNodes = nodesRef.current.map(clearNode);
    setPlanNodes(nextNodes);
    /**
     * 本地只存作者重新钉过的那些章，槽里存的是**合并之后**的整张表（见槽的
     * `read`）。所以这里两份都要算：一份放回本地那个覆盖表，一份给槽做已确认值。
     */
    const nextPins = { ...chapterTimePointsRef.current };
    chaptersRef.current.forEach((chapter) => {
      const pinned =
        chapter.id in nextPins ? nextPins[chapter.id] : chapter.timePointId;
      if (pinned !== null && doomed.has(pinned)) nextPins[chapter.id] = null;
    });
    chapterTimePointsRef.current = nextPins;
    setChapterTimePoints(nextPins);
    const forget = <T extends Tensed & Fielded>(card: T): T => {
      const snapshots = Object.fromEntries(
        Object.entries(card.snapshots).filter(([at]) => !doomed.has(at)),
      );
      /*
        卡在这几刻写的字段值（C2）后端一起删（`cards.py` 的 `_clear_card_field_values`），这边同样清掉（EXP-BATCH4 B1）。~~只清快照~~：对账那一份
        （`clearedAccount`）数到了这张卡、本地却还留着那几格，屏幕上读到一格盘上已经没有的值。一个字段删到一格不剩就整个拿掉（同 `GET /work`：
        没有行就没有这个键）。
      */
      const fieldValues = Object.fromEntries(
        Object.entries(card.fieldValues ?? {})
          .map(([field, history]) => [field, Object.fromEntries(Object.entries(history).filter(([at]) => !doomed.has(at)))] as const)
          .filter(([, history]) => Object.keys(history).length > 0),
      );
      return {
        ...card,
        snapshots,
        fieldValues,
        existsFrom:
          card.existsFrom && doomed.has(card.existsFrom) ? null : card.existsFrom,
        existsUntil:
          card.existsUntil && doomed.has(card.existsUntil)
            ? null
            : card.existsUntil,
      };
    };
    const nextConcepts = conceptsRef.current.map(forget);
    const nextRelations = relationsRef.current.map(forget);
    setConcepts(nextConcepts);
    setRelations(nextRelations);

    /**
     * **一次写入动到四个槽**，所以走 `queue.write` 而不是某一槽自己的 `write`
     * （规格 2.5）。失败时四个槽一起回滚，上面那六样——时间节点子树、计划节点的
     * 对应时间、对应正文的对应时间、章的钉住、卡片快照、存在区间——整体回到删除
     * 前。**这正是当初要一条公共链、而不是每片一条的原因**（规格第 1 节）。
     */
    queue.write({
      send: async () => {
        const answered = await deleteTimeNodeWrite(id, { tombstone: option.tombstone });
        if (!answered.ok) return answered;
        /**
         * 两份账各对一次，**不一致就报错，不要吞掉**。
         *
         * `deleted` 是被删掉的那些时刻，`cleared` 是**没被删、只被清空了一个字段**
         * 的那些行。前端已经把同样这六样乐观清过一遍了，所以拿响应里的 `cleared`
         * 「再清一次」应当是一次幂等空操作——而「它是不是空操作」等价于「两边数出
         * 来的是不是同一份」，因为前端清掉的恰好是它自己数出来的那一份。
         *
         * 所以这里比的是两份账，不是真去清第二遍：真清一遍只看得出「服务端清得比
         * 前端多」，比一比连**反方向**（前端清多了，包里那一行其实还留着引用）一起
         * 看得出。少的那半同样是数据在撒谎，只是撒在磁盘上。
         */
        const mismatch = cascadeMismatch(
          expectedDeleted,
          expectedCleared,
          answered.deleted,
          answered.cleared,
        );
        if (mismatch !== null) {
          return {
            ok: false,
            failure: { kind: "cascade_mismatch", detail: mismatch },
          };
        }
        if (option.tombstone === true) option.onTombstone?.(answered.tombstoneId ?? null);
        return { ok: true, revision: answered.revision };
      },
      /*
        在已确认值上做同样的清（BASECHECK F2）。~~整份 commit 屏幕上那一份~~：先推出去的那几笔（卡片描述、节点正文……）要是没存上，屏幕上那一份
        里的字也被当成「已经进包」，下一笔发出去时底稿等于它自己、和库里对不上。
      */
      confirm: () => {
        timeSlot.amend((confirmed) => removeTimeSubtree(confirmed, id).map((node) => ({ ...node })));
        planSlot.amend((confirmed) => confirmed.map((node) => copyPlanNode(clearNode(node))));
        chapterTimePointSlot.amend((confirmed) =>
          Object.fromEntries(
            Object.entries(confirmed).map(([chapterId, pinned]) => [chapterId, pinned !== null && doomed.has(pinned) ? null : pinned]),
          ),
        );
        cards.amend((confirmed) => ({
          concepts: confirmed.concepts.map(forget).map(copyTensed),
          relations: confirmed.relations.map(forget).map(copyTensed),
        }));
      },
      describe: { scope: "时间轴", subject: name, action: "delete" },
    });

    if (timeOverride && doomed.has(timeOverride)) setTimeOverride(null);
    // Back to following 此刻, not to 初始: the moment the author was reading at
    // is gone, and 此刻 is the one answer that is still true.
    if (worldTimeOverride && doomed.has(worldTimeOverride))
      setWorldTimeOverride(undefined);
    if (timelineNodeOverride && doomed.has(timelineNodeOverride))
      setTimelineNodeOverride(undefined);
  };

  /** 请求发出去那一刻，各章在本地被动过几次（`textEditsRef` / `outlineEditsRef`）。整章落地拿它比前后。 */
  type EditMarks = { text: Record<string, number>; outline: Record<string, number> };
  const editMarks = (): EditMarks => ({
    text: { ...textEditsRef.current },
    outline: { ...outlineEditsRef.current },
  });

  /**
   * **一章被服务端整个换掉之后，把回包那一份落到本地。** 撤回删章复原回来的章（提议卡 S6 修）用它；拆章 / 拆节拍的
   * 采纳与撤回（S7）、合并（S8）都走它（CONTROL 2026-09-17 裁决）。
   *
   * 调它之前，调用方已经把回包里的章行放进 `chapters`、节拍放进 `beatsByChapter`——这里只管**盖在它们上面的那三层**：
   *
   * | 层 | 不清会怎样 |
   * | --- | --- |
   * | 正文草稿 `drafts` | 屏幕上的正文是 `drafts[id] ?? chapter.text`，删章前打过字这一格就在，盖住回包那份正文；作者再敲一个字，旧正文整份存回包里 |
   * | 章纲覆盖 `outlines.chapters` | 同上，`planWork` 先读覆盖值 |
   * | 钉的覆盖 `chapterTimePoints` | 同上 |
   *
   * 三层清掉之外，**写入链里这一章的已存值也换成回包那一份**（`amend`，只动这几章那一格）：不换的话，下一次不相干的
   * 写失败回滚，章纲与钉照已存值放回——放回的是删章之前那一份；正文那一槽会把屏幕和已存值对不上的这一章重发一遍。
   *
   * **底线：请求发出去之后作者又在这一章上打的字，不许被这一步清掉**（`since` 是请求发出去那一刻记的一份）。
   * 两条路里挑的是「保留并在这一章上说一句」，不是「交给现有的冲突路径」——这个项目没有保存冲突那一档
   * （`WriteStatus` 头上：父设计 3.2，用户 2026-08-23 定），写入链对同一章后发的那一笔只会照发。所以：
   *
   * - 正文：往返期间打过字，`drafts` 这一格留着，这一章记进 `heldDrafts`，创作页抬头说屏幕上是作者那一份、没有存进包里；
   * - 章纲：往返期间改过，覆盖值留着——合并器里那一笔会在落地之后照发，写进去的正是作者刚改的那一份，本来就对；
   * - 钉：没有「作者往返期间改钉」这条路（本地改钉只有删时刻与撤回两处，都是写入链上排着的整笔），一律清。
   *
   * 已存值一律换成回包那一份：那是包里此刻真的有的东西，和屏幕上留不留作者那一份是两件事。
   */
  const landChapterRows = (
    rows: readonly { id: string; text: string; outline: string; timePointId: string | null }[],
    since: EditMarks,
  ) => {
    if (rows.length === 0) return;
    const nextDrafts = { ...draftsRef.current };
    const nextOutlineChapters = { ...outlinesRef.current.chapters };
    const nextPins = { ...chapterTimePointsRef.current };
    const held: string[] = [];
    for (const row of rows) {
      if ((textEditsRef.current[row.id] ?? 0) !== (since.text[row.id] ?? 0)) held.push(row.id);
      else delete nextDrafts[row.id];
      if ((outlineEditsRef.current[row.id] ?? 0) === (since.outline[row.id] ?? 0)) {
        delete nextOutlineChapters[row.id];
      }
      delete nextPins[row.id];
    }
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);
    outlinesRef.current = { ...outlinesRef.current, chapters: nextOutlineChapters };
    setOutlines(outlinesRef.current);
    chapterTimePointsRef.current = nextPins;
    setChapterTimePoints(nextPins);
    if (held.length > 0) {
      setHeldDrafts((current) => ({
        ...current,
        ...Object.fromEntries(held.map((id) => [id, true as const])),
      }));
    }

    chapterTextSlot.amend((confirmed) => ({
      ...confirmed,
      ...Object.fromEntries(
        rows.map((row) => [
          row.id,
          { text: row.text, ranges: rangesOf(beatsByChapterRef.current[row.id] ?? []) },
        ]),
      ),
    }));
    outlineSlot.amend((confirmed) => {
      const chapters = { ...confirmed.chapters };
      for (const row of rows) delete chapters[row.id];
      return { ...confirmed, chapters };
    });
    chapterTimePointSlot.amend((confirmed) => ({
      ...confirmed,
      ...Object.fromEntries(rows.map((row) => [row.id, row.timePointId])),
    }));
  };

  /**
   * **冻结 / 解冻参与拆 / 合的那几章**（CONTROL 2026-09-17 裁决）。从冲刷完到落地（或失败）这段时间，这几章的正文、章纲、
   * 节拍改动一律不响应（`setDraftText` / `setOutlineText` / 节拍那几条开头都问 `isFrozen` / `beatFrozen`）。
   *
   * 为什么非冻不可：正文写入 `saveChapterText` 不带版本，是整章覆盖。拆章请求在路上时作者在这一章打一个字，本地那份
   * 是「整章旧正文 + 新字」；落地之后合并器里那一笔（或作者再敲一个字）就把整章旧正文存回拆完的前半截——后半截在新章
   * 里又有一份。`landChapterRows` 的「往返期间打过字就留着草稿」挡不住这一下（它留的正是那份整章旧正文），所以这几条
   * 路上干脆让往返期间打不进字，那一支走不到。
   *
   * 解冻挂在写入链的 `settled` 上：成了、失败回滚了、排到时 epoch 对不上没发，都要放开。
   */
  const isFrozen = (targetChapterId: string): boolean => frozenRef.current[targetChapterId] !== undefined;
  /**
   * 冻着的那几章各自在做什么，给作者的那半句（`WriteRefusal.why`，fe-frozen）。和 `frozenChapters` 分开记：那一份是创作页抬头
   * 那一行（「正在拆这一章…」，省略号结尾、说的是进行中），这一份要接「，等它存好再应用。」。
   */
  const frozenWhyRef = useRef<Record<string, { why: string; chapterShaped: boolean }>>({});
  /** 这一章冻着就回「没写」（等它存好就好）；没冻回 `undefined`。 */
  const frozenRefusal = (targetChapterId: string): WriteRefusal | undefined => {
    if (!isFrozen(targetChapterId)) return undefined;
    return refuse(frozenWhyRef.current[targetChapterId]?.why ?? "这一章正在拆分 / 合并", true);
  };
  /** 几章里头一个冻着的那一章的「没写」（拆 / 合入口用：参与的任何一章冻着就不开第二笔）。 */
  const firstFrozenRefusal = (ids: readonly string[]): WriteRefusal | undefined => {
    for (const id of ids) {
      const frozen = frozenRefusal(id);
      if (frozen !== undefined) return frozen;
    }
    return undefined;
  };
  /**
   * **章级**的拆 / 合（及撤回）在路上时，这一章的名字和它那一卷的先后会被落地整个盖掉（`landChapters`：按 id 覆盖章名、
   * 所在卷，这一卷的顺序照回包的 `siblings` 排）——途中改的章名、挪的位置，屏幕上退回旧的，那一笔却照样发出去（fe-frozen2 B）。
   * 节拍那两种落地不动章表，不在这里。
   *
   * - 这一章自己在章级那一笔里：回它自己那一句（「这一章正在拆分」）；
   * - `volumeIds` 里哪一卷有一章在章级那一笔里（挪章：挪出去、挪进来的那两卷，落地都会重排）：「「雨夜」那一章正在拆分」。
   */
  const chapterShapedRefusal = (
    targetChapterId: string,
    volumeIds: readonly (string | null)[] = [],
    ignore?: ReadonlySet<string>,
  ): WriteRefusal | undefined => {
    if (!ignore?.has(targetChapterId)) {
      const own = frozenWhyRef.current[targetChapterId];
      if (own?.chapterShaped === true) return refuse(own.why, true);
    }
    return groupShapedRefusal(volumeIds, ignore);
  };
  /**
   * 上面那一条的后一半单拿出来：这几组（卷 id，`null` = 未分卷）里有没有哪一章在章级拆 / 合那一笔里。删卷（`dissolveVolume`）
   * 不针对哪一章，要问的只有并出去、并进来那两组——两组都会被重编号，落地照回包重排其中一组就和这一笔打架。
   */
  const groupShapedRefusal = (volumeIds: readonly (string | null)[], ignore?: ReadonlySet<string>): WriteRefusal | undefined => {
    for (const chapter of chaptersRef.current) {
      if (ignore?.has(chapter.id)) continue;
      const held = frozenWhyRef.current[chapter.id];
      if (held?.chapterShaped !== true || !volumeIds.includes(chapter.volumeId)) continue;
      return refuse(held.why.replace(/^这一章/, `「${chapter.title === "" ? UNNAMED_CHAPTER : chapter.title}」那一章`), true);
    }
    return undefined;
  };
  /** 同上，按节拍找它所在的那一章。 */
  const beatFrozenRefusal = (targetBeatId: string): WriteRefusal | undefined => {
    const holder = Object.entries(beatsByChapterRef.current).find(
      ([holderId, beats]) => isFrozen(holderId) && beats.some((beat) => beat.id === targetBeatId),
    );
    return holder === undefined ? undefined : frozenRefusal(holder[0]);
  };
  const beatFrozen = (targetBeatId: string): boolean => beatFrozenRefusal(targetBeatId) !== undefined;
  /**
   * **一章同时只许一笔拆 / 合在路上**（fe-frozen2 B）。冻结表是「章 id → 一句话」，不计次数：两笔重叠时先落定的那一笔
   * `thawChapters` 就把章放开了，后一笔还在路上——那段时间正文收得进来，草稿是整章旧正文加新字，后一笔落地之后它照整章存
   * 回去（修之前实跑：拆节拍在路上时再拆章，拆节拍落地后采纳一条正文改动，拆出来的前半截被整章盖掉，「火起。」两章各一份）。
   *
   * 治法选**入口不开第二笔**（`splitChapter` / `splitBeat` / `mergeChapters` / `mergeBeats` / `restoreStructure` 看见参与的
   * 任何一章冻着就交回「没写」），~~按次数记、全部落定才解冻~~：第二笔是照第一笔落地**之前**的结构判出来、算出来的（拆点、
   * 整组先后、`before`），计次只是让两笔都落下去，落下去的第二笔本身就是对着旧结构算的。等第一笔存好再点，判定层照那时的结构
   * 重判。
   *
   * `chapterShaped`：这一笔落地会不会盖章表（章级拆 / 合与它们的撤回会；节拍那两种不会）——改章名、挪章只在它为真时才拦
   * （`chapterShapedRefusal`）。
   */
  const freezeChapters = (ids: readonly string[], note: string, why: string, chapterShaped: boolean) => {
    frozenRef.current = { ...frozenRef.current, ...Object.fromEntries(ids.map((id) => [id, note])) };
    frozenWhyRef.current = {
      ...frozenWhyRef.current,
      ...Object.fromEntries(ids.map((id) => [id, { why, chapterShaped }])),
    };
    setFrozenChapters(frozenRef.current);
  };
  const thawChapters = (ids: readonly string[]) => {
    const next = { ...frozenRef.current };
    const nextWhy = { ...frozenWhyRef.current };
    for (const id of ids) {
      delete next[id];
      delete nextWhy[id];
    }
    frozenRef.current = next;
    frozenWhyRef.current = nextWhy;
    setFrozenChapters(next);
  };

  /**
   * 拆 / 合（及其撤回）回包里的结构落进本地（`design.md §6.1.5`「前端把结构落进本地 state」）。`prior` 是这一次**之前**
   * 那一份（采纳时是回包的 `before`，撤回时是采纳记录的 `after`）：`prior` 有、`next` 没有的章删掉。
   *
   * 章、节拍、引用三张表：**本地状态和写入链已存值用同一组函数落**（`manuscriptStructure.ts` 的 `landChapters` /
   * `landBeatGroups` / `landTextRefs`，已存值走 `amend` 只改这几格）——各算一遍，一次回滚之后两边就差一格。落完，章的
   * 正文、章纲、钉那三层覆盖交给 `landChapterRows`（同撤回删章那一路）。
   *
   * 节拍那一种不动正文，只把这一章已存值里那组范围换成落地之后的（不换的话，下一次不相干的回滚会把这一章的范围
   * 当成没存过、重发一遍）。
   */
  const landStructure = (prior: Structure | null, next: Structure, since: EditMarks) => {
    const nextBeats = landBeatGroups(beatsByChapterRef.current, prior, next);
    beatsByChapterRef.current = nextBeats;
    setBeatsByChapter(nextBeats);
    beatSlot.amend((held) => landBeatGroups(held, prior, next));
    setPlanNodes(landTextRefs(nodesRef.current, next));
    planSlot.amend((held) => landTextRefs(held, next));

    if (isChapterShaped(next)) {
      const dropped = chaptersDropped(prior, next);
      setChapters(landChapters(chaptersRef.current, prior, next));
      chapterSlot.amend((held) => landChapters(held, prior, next));
      landChapterRows(next.chapters, since);
      // 正在读的那一章被删掉了（撤回拆章删的是新章；合并删的是被并掉的那几章，`next.chapters[0]` 就是留下的那一章）：
      // 落到留下来的那一章上，同 `deleteChapter` 不许留一个空指针。
      const survivor = next.chapters[0]?.id ?? null;
      setChapterId((current) => (current !== null && dropped.has(current) ? survivor : current));
    } else {
      const landedRanges = rangesOf(nextBeats[next.chapterId] ?? []);
      chapterTextSlot.amend((held) =>
        held[next.chapterId] === undefined
          ? held
          : { ...held, [next.chapterId]: { ...held[next.chapterId], ranges: landedRanges } },
      );
    }
    // 选中停在一个已经不在的节拍上（撤回拆节拍删的是新节拍）就放开。
    const liveBeats = new Set(Object.values(nextBeats).flatMap((beats) => beats.map((beat) => beat.id)));
    setBeatId((current) => (current !== null && !liveBeats.has(current) ? null : current));
  };

  /**
   * 拆一章 / 拆一个节拍的采纳（提议卡 S7）。**顺序是这一段的要点**：
   *
   * 1. `queue.flush()`：**先冲掉这一章的正文保存**（`design.md §6.1.8` 第 15 条）——不然作者刚打的字排在拆分后面落库，
   *    拆分切的是旧正文，那几个字又整章存回前半截。这一句是唯一那一道：会话里别处没有替它冲的。
   * 2. 冻结参与的那一章（`freezeChapters`），从这一刻到落地不收正文、章纲、节拍的改动。
   * 3. 发拆分。**不乐观地改本地**：拆完是什么样只有后端知道（新章的正文是它按 UTF-16 切的），回包到了才落。
   * 4. 落地 `after`（`landStructure`，`prior` 是回包的 `before`），交回整份回包给采纳记录。
   *
   * 失败照链的规矩回滚（本地什么都没改，回滚是空操作）、挂横条；不管成败，落定就解冻。
   */
  const splitChapter = (
    targetChapterId: string,
    body: ChapterSplitBody,
    onLanded: (change: ChapterStructureChange) => void,
  ): boolean | WriteRefusal => {
    const chapter = chaptersRef.current.find((item) => item.id === targetChapterId);
    // ~~`return false`~~：`false` 在面板上是「作者取消了」，卡上一句话都不说（fe-frozen2 B 顺带）。
    if (chapter === undefined) return refuse("这一章已经不在了");
    // 这一章已经在另一笔拆 / 合里：不开第二笔（fe-frozen2 B，理由写在 `freezeChapters` 上）。
    const frozen = frozenRefusal(targetChapterId);
    if (frozen !== undefined) return frozen;
    queue.flush();
    const since = editMarks();
    freezeChapters([targetChapterId], "正在拆这一章…", "这一章正在拆分", true);
    let change: ChapterStructureChange | null = null;
    queue.write({
      send: async () => {
        const answered = await splitChapterWrite(targetChapterId, body);
        if (!answered.ok) return answered;
        change = answered.value;
        return { ok: true, revision: answered.value.revision };
      },
      confirm: () => {
        if (change === null) return;
        landStructure(change.before, change.after, since);
        onLanded(change);
      },
      settled: () => thawChapters([targetChapterId]),
      describe: { scope: "卷章", subject: chapter.title, action: "update" },
    });
    return true;
  };

  /**
   * 作者手工合章内部复用（`mergeChapterWith`）。顺序同 `splitChapter`：先冲正文保存 → 冻结 → 发 → 回包 `after` 落地、交回整份回包。
   * 提议卡合章与拆合节拍、提议撤回已随第 6 批（order-adopt-b6）全部走后端 `adoptRemote` / `undoRemote`。
   */
  const mergeChapters = (
    body: ChapterMergeBody,
    onLanded: (change: ChapterStructureChange) => void,
  ): boolean | WriteRefusal => {
    const participants = [...body.chapterIds];
    if (participants.some((id) => !chaptersRef.current.some((item) => item.id === id))) {
      return refuse("要合并的那几章里有一章已经不在了");
    }
    const frozen = firstFrozenRefusal(participants);
    if (frozen !== undefined) return frozen;
    const kept = chaptersRef.current.find((item) => item.id === body.keepChapterId);
    queue.flush();
    const since = editMarks();
    freezeChapters(participants, "正在合并这几章…", "这一章正在合并", true);
    let change: ChapterStructureChange | null = null;
    queue.write({
      send: async () => {
        const answered = await mergeChaptersWrite(body);
        if (!answered.ok) return answered;
        change = answered.value;
        return { ok: true, revision: answered.value.revision };
      },
      confirm: () => {
        if (change === null) return;
        landStructure(change.before, change.after, since);
        onLanded(change);
      },
      settled: () => thawChapters(participants),
      describe: { scope: "卷章", subject: kept?.title ?? body.keepChapterId, action: "update" },
    });
    return true;
  };

  /**
   * 撤销作者自己拆 / 合的那一下（`undoChapterStructure`：`/chapters/structure-undo`，EXP-BATCH10 单 29）：冻结参与的章 → 发 → 409 `already_modified`
   * 不算保存失败 → 落地 `restored`，`prior` 是那一下的 `after`。
   */
  const restoreStructureVia = (
    after: Structure,
    run: () => Promise<Fetched<ChapterStructureUndoResponse>>,
    onOutcome: (outcome: "restored" | "modified") => void,
    describe: WriteDescription,
  ): WriteRefusal | undefined => {
    const participants = isChapterShaped(after) ? after.chapters.map((row) => row.id) : [after.chapterId];
    const frozen = firstFrozenRefusal(participants);
    if (frozen !== undefined) return frozen;
    queue.flush();
    const since = editMarks();
    freezeChapters(participants, "正在撤回…", "这一章正在撤回上一次拆分 / 合并", isChapterShaped(after));
    let restored: Structure | null = null;
    queue.write({
      send: async () => {
        const answered = await run();
        if (!answered.ok) {
          if (answered.failure.kind !== "already_modified") return answered;
          onOutcome("modified");
          return { ok: true, revision: revisionRef.current };
        }
        const back = answered.value.restored;
        if (isPairShaped(back) || isChapterShaped(back) !== isChapterShaped(after)) {
          return {
            ok: false,
            failure: { kind: "invalid_response", detail: "复原结构的回包和采纳记录不是同一种结构。" },
          };
        }
        restored = back;
        return { ok: true, revision: answered.value.revision };
      },
      confirm: () => {
        if (restored === null) return;
        landStructure(after, restored, since);
        onOutcome("restored");
      },
      settled: () => thawChapters(participants),
      describe,
    });
  };

  /**
   * 「拆分内容并入下一章」那一份（`ChapterPairStructure`，作者 11-12）落进本地：两章的正文、节拍整组、碰到的引用；不增删章（同 `landStructure`
   * 章那一支，只是换成两章那几个落地函数）。本地状态和写入链已存值用同一组函数落。
   */
  const landPairStructure = (next: ChapterPairStructure, since: EditMarks) => {
    const nextBeats = landPairBeatGroups(beatsByChapterRef.current, next);
    beatsByChapterRef.current = nextBeats;
    setBeatsByChapter(nextBeats);
    beatSlot.amend((held) => landPairBeatGroups(held, next));
    setPlanNodes(landTextRefs(nodesRef.current, next));
    planSlot.amend((held) => landTextRefs(held, next));
    setChapters(landPairChapters(chaptersRef.current, next));
    chapterSlot.amend((held) => landPairChapters(held, next));
    landChapterRows(next.chapters, since);
    const liveBeats = new Set(Object.values(nextBeats).flatMap((beats) => beats.map((beat) => beat.id)));
    setBeatId((current) => (current !== null && !liveBeats.has(current) ? null : current));
  };

  /** 撤销「拆分内容并入下一章」：同 `restoreStructureVia`，参与的是两章，回包那一份是两章那一种（不是就不落）。 */
  const restorePairVia = (
    after: ChapterPairStructure,
    run: () => Promise<Fetched<ChapterStructureUndoResponse>>,
    onOutcome: (outcome: "restored" | "modified") => void,
    describe: WriteDescription,
  ): WriteRefusal | undefined => {
    const participants = after.chapters.map((row) => row.id);
    const frozen = firstFrozenRefusal(participants);
    if (frozen !== undefined) return frozen;
    queue.flush();
    const since = editMarks();
    freezeChapters(participants, "正在撤销…", "这一章正在撤销上一次拆分", true);
    let restored: ChapterPairStructure | null = null;
    queue.write({
      send: async () => {
        const answered = await run();
        if (!answered.ok) {
          if (answered.failure.kind !== "already_modified") return answered;
          onOutcome("modified");
          return { ok: true, revision: revisionRef.current };
        }
        const back = answered.value.restored;
        if (!isPairShaped(back)) {
          return { ok: false, failure: { kind: "invalid_response", detail: "撤销的回包和那一下不是同一种结构。" } };
        }
        restored = back;
        return { ok: true, revision: answered.value.revision };
      },
      confirm: () => {
        if (restored === null) return;
        landPairStructure(restored, since);
        onOutcome("restored");
      },
      settled: () => thawChapters(participants),
      describe,
    });
  };

  /*
    作者自己拆章、合章（EXP-BATCH10 单 29，作者 11-10「允许作者自己合拆章」）：走采纳「拆章」「合章」提议那两条现成的路（`splitChapter` /
    `mergeChapters`：冲写入链 → 冻结 → 发 → 回包落地），前面多一道**先等写入落定**、后面记下这一下（`authorStructureStep`），撤回一步就撤它。
  */
  const [authorStructureStep, setAuthorStructureStepState] = useState<AuthorStructureStep | null>(null);
  const authorStructureStepRef = useRef<AuthorStructureStep | null>(null);
  const setAuthorStructureStep = (step: AuthorStructureStep | null) => {
    authorStructureStepRef.current = step;
    setAuthorStructureStepState(step);
  };

  /**
   * 拆 / 合之前先把全应用等着的写入推出去、**等它们落定**（`queue.settle`）：拆点是照屏幕上那一份正文算的，包里得先是这一份。~~只 `flush`（`splitChapter`
   * 头上那一下）~~：冲出去的那一笔要是没存上（连不上、忙），它回到合并器里等重发，拆分照样发出去、切的是包里那份旧正文，之后重发的那一笔把整章正文
   * （含拆走的那一半）存回前一章。没存上就不拆，说一句。
   */
  const settleBeforeStructure = async (what: string): Promise<string | null> => {
    const settled = queue.settle();
    if (settled !== null && !(await settled)) {
      return `还有改动没存上（顶栏那颗点不是绿的），先不${what}：等它存好，或者按横条上的「重试保存」，再${what}。`;
    }
    return null;
  };

  /** 屏幕上这一章此刻的正文（草稿优先，同 `useChapter` 的 `text`）。 */
  const chapterTextOnScreen = (chapterId: string): string | undefined =>
    draftsRef.current[chapterId] ?? chaptersRef.current.find((one) => one.id === chapterId)?.text;

  const splitChapterHere = async (chapterId: string, offset: number, newTitle: string, expectText: string): Promise<AuthorStructureResult> => {
    const unsaved = await settleBeforeStructure("拆");
    if (unsaved !== null) return { ok: false, why: unsaved };
    // 冲完才发：拆点照屏幕上那一份正文算（作者点的那条线），落定以后包里就是它。这一刻屏幕上要还是点线时那一份。
    if (chapterTextOnScreen(chapterId) !== expectText) return { ok: false, why: "正文刚刚变过，拆点对不上了：重新点一下要拆开的地方再拆。" };
    const got: { change: ChapterStructureChange | null } = { change: null };
    // 每次都铸一个 `newBeatId`（be 82a1bbd）：拆点落在节拍中间时后端用它拆出「{名}（续）」，不落在中间就不用它。
    const sent = splitChapter(chapterId, { newChapterId: ulid(), offset, newTitle, newBeatId: ulid() }, (change) => {
      got.change = change;
    });
    if (sent !== true) return { ok: false, why: sent === false ? "这一章已经不在了。" : sent.why };
    const landed = queue.settle();
    if (landed !== null) await landed;
    if (got.change === null) return { ok: false, why: "没拆成，横条上说了为什么。" };
    setAuthorStructureStep({ kind: "chapterSplit", change: got.change });
    return { ok: true, change: got.change };
  };

  /** 作者把一章和上一章 / 下一章合并（作者 11-12 重做，同一卷里挨着的那一章，`chapterSplit.ts` 的 `mergeTargets`）：一律留前面那一章（名字、时间点用它的）。 */
  const mergeChapterWith = async (chapterId: string, side: MergeSide): Promise<AuthorStructureResult> => {
    const target = mergeTargets(chaptersInBookOrder(planWork), chapterId)[side];
    if (!target.ok) return { ok: false, why: target.why };
    const unsaved = await settleBeforeStructure("合并");
    if (unsaved !== null) return { ok: false, why: unsaved };
    const [first, second] = side === "previous" ? [target.other.id, chapterId] : [chapterId, target.other.id];
    const got: { change: ChapterStructureChange | null } = { change: null };
    const sent = mergeChapters({ chapterIds: [first, second], keepChapterId: first }, (change) => {
      got.change = change;
    });
    if (sent !== true) return { ok: false, why: sent === false ? "要合并的那两章里有一章已经不在了。" : sent.why };
    const landed = queue.settle();
    if (landed !== null) await landed;
    if (got.change === null) return { ok: false, why: "没合成，横条上说了为什么。" };
    setAuthorStructureStep({ kind: "chapterMerge", change: got.change });
    return { ok: true, change: got.change };
  };

  /**
   * 拆分内容并入下一章（作者 11-12，be 82a1bbd `POST /chapters/{id}/split-into-next`）：同 `splitChapterHere` 那一套——先等写入落定、核屏幕上的正文还是
   * 点线时那一份，再冻结这一章和全书顺序的下一章、发、回包落地（两章那一份，`landPairStructure`），记成 `authorStructureStep`。全书最后一章不发
   * （`chapterSplit.ts` 的 `nextInBook`，后端也会回 409 `no_next_chapter`）。
   */
  const moveTailToNextChapter = async (chapterId: string, offset: number, expectText: string): Promise<AuthorStructureResult> => {
    const target = nextInBook(chaptersInBookOrder(planWork), chapterId);
    if (!target.ok) return { ok: false, why: target.why };
    const unsaved = await settleBeforeStructure("拆分");
    if (unsaved !== null) return { ok: false, why: unsaved };
    if (chapterTextOnScreen(chapterId) !== expectText) return { ok: false, why: "正文刚刚变过，拆分的位置对不上了：重新点一下要拆开的地方再拆。" };
    const participants = [chapterId, target.next.id];
    const frozen = firstFrozenRefusal(participants);
    if (frozen !== undefined) return { ok: false, why: frozen.why };
    const source = chaptersRef.current.find((one) => one.id === chapterId);
    if (source === undefined) return { ok: false, why: "这一章已经不在了。" };
    queue.flush();
    const since = editMarks();
    freezeChapters(participants, "正在拆分这一章…", "这一章正在拆分", true);
    const got: { change: ChapterSplitIntoNextChange | null } = { change: null };
    queue.write({
      send: async () => {
        // 每次都铸一个 `newBeatId`：拆点落在节拍中间时后端用它拆出「{名}（续）」跟着挪过去。
        const answered = await splitChapterIntoNextWrite(chapterId, { offset, newBeatId: ulid() });
        if (!answered.ok) return answered;
        got.change = answered.value;
        return { ok: true, revision: answered.value.revision };
      },
      confirm: () => {
        if (got.change === null) return;
        landPairStructure(got.change.after, since);
      },
      settled: () => thawChapters(participants),
      describe: { scope: "卷章", subject: source.title, action: "update" },
    });
    const landed = queue.settle();
    if (landed !== null) await landed;
    if (got.change === null) return { ok: false, why: "没拆成，横条上说了为什么。" };
    setAuthorStructureStep({ kind: "chapterSplitIntoNext", change: got.change });
    return { ok: true, change: got.change };
  };

  /**
   * 撤回作者自己拆 / 合的最后那一下（`authorStructureStep`）：`/chapters/structure-undo` 带那一下回包的 `before` / `after`。撤成了、书在那之后被动过
   * （409 `already_modified`，后端一笔不写）都把这一步收掉——前一种撤完了，后一种撤不回原样了，不硬撤。别的失败（连不上……）照写入链的规矩挂横条，这一步留着。
   */
  const undoAuthorStructure = async (): Promise<AuthorUndoOutcome> => {
    const step = authorStructureStepRef.current;
    if (step === null) return { ok: false, why: "没有可以撤销的拆分 / 合并。" };
    const got: { outcome: "restored" | "modified" | null } = { outcome: null };
    const onOutcome = (outcome: "restored" | "modified") => {
      got.outcome = outcome;
    };
    const describe: WriteDescription = {
      scope: "卷章",
      subject: step.kind === "chapterSplit" ? "撤销拆分" : step.kind === "chapterSplitIntoNext" ? "撤销移动" : "撤销合并",
      action: "update",
    };
    const refused =
      step.kind === "chapterSplitIntoNext"
        ? restorePairVia(
            step.change.after,
            () => undoChapterStructure({ kind: "chapterSplitIntoNext", before: step.change.before, after: step.change.after }),
            onOutcome,
            describe,
          )
        : restoreStructureVia(
            step.change.after,
            () => undoChapterStructure({ kind: step.kind, before: step.change.before, after: step.change.after }),
            onOutcome,
            describe,
          );
    if (refused !== undefined) return { ok: false, why: refused.why };
    const landed = queue.settle();
    if (landed !== null) await landed;
    if (got.outcome === null) return { ok: false, why: "没撤回成，横条上说了为什么。" };
    if (authorStructureStepRef.current === step) setAuthorStructureStep(null);
    return { ok: true, outcome: got.outcome, step };
  };

  /**
   * 复原回来的整批放回作品，并推进各槽的已确认值（`restoreRemoved` 的 `confirm`）。
   * 章、节拍、引用那三段（删章 / 删节拍，提议卡 S6）各自的落法写在它们那一段上。
   *
   * **兄弟重排由前端做**（CONTROL 2026-09-15）：回包只列复原的行，不列兄弟的新位置；而删除对账时那一组已经被压实
   * （`removeTimeSubtree` / `removeNodeSubtree`），只把根插回去，它会和后一个兄弟同号。所以照后端
   * `_restore_sibling_order`（`backend/tombstone.py`）重排：现在那一组按先后，在根原来的 `position` 处插回根，再从 0
   * 连续编号。时刻一层按上级，计划节点一层按「线 + 上级」。子树里别的那几层是整层一起回来的，位置照回包。
   */
  /** 复原回来的那一批放到「一份作品」上（屏幕上那一份、已确认值那一份各套一遍，见 `applyRestored`）。纯函数：不读 ref、不 setState。 */
  type RestoreBase = {
    timeNodes: TimeNode[];
    nodes: PlanNode[];
    chapters: Chapter[];
    beats: Record<string, Beat[]>;
    /** 章的钉：屏幕上那一份是覆盖层（只有作者重新钉过的章），已确认值那一份是整张表；放回只改给了的那几章，两种形状都对。 */
    pins: Record<string, string | null>;
    concepts: Concept[];
    relations: Relation[];
  };
  const restoredOnto = (base: RestoreBase, rows: RestoredRows): RestoreBase => {
    const timeIds = new Set(rows.timeNodes.map((node) => node.id));
    let nextTimeNodes: TimeNode[] = [
      ...base.timeNodes.filter((node) => !timeIds.has(node.id)),
      ...rows.timeNodes.map((node) => ({ ...node })),
    ];
    for (const root of rows.timeNodes.filter((node) => node.parentId === null || !timeIds.has(node.parentId))) {
      const ordered = timeSiblings(nextTimeNodes, root.parentId).filter((node) => node.id !== root.id);
      ordered.splice(Math.min(root.position, ordered.length), 0, { ...root });
      nextTimeNodes = withTimeOrderApplied(nextTimeNodes, root.parentId, ordered);
    }

    const planIds = new Set(rows.planNodes.map((node) => node.id));
    let nextNodes: PlanNode[] = [
      ...base.nodes.filter((node) => !planIds.has(node.id)),
      ...rows.planNodes.map((node) => copyPlanNode(node as PlanNode)),
    ];
    for (const root of rows.planNodes.filter((node) => node.parentId === null || !planIds.has(node.parentId))) {
      const ordered = planSiblings(nextNodes, root.lineId, root.parentId).filter((node) => node.id !== root.id);
      ordered.splice(Math.min(root.position, ordered.length), 0, root as PlanNode);
      nextNodes = withSiblingOrder(nextNodes, root.lineId, root.parentId, ordered);
    }

    /*
     * 删章 / 删节拍的撤回（提议卡 S6）：章、节拍、引用三段。
     *
     * **章**按 id 放回原卷原位置。本地那一组删章时已经压实过（`deleteChapter`），而撤回判定要求那一组
     * 现在的顺序 == 墓碑里的 `siblingsAfter`，所以在回包那个号上插回、后面顺延（`insertChapterAt`），
     * 排出来的就是后端 `_restore_sibling_order` 那一组；数组先后跟着插——全书先后与侧栏按数组先后画
     * （`insertChapterAt` 头上）。
     */
    const chapterIds = new Set(rows.chapters.map((chapter) => chapter.id));
    let nextChapters: Chapter[] = base.chapters.filter((chapter) => !chapterIds.has(chapter.id));
    for (const row of [...rows.chapters].sort((a, b) => a.position - b.position)) {
      nextChapters = insertChapterAt(nextChapters, copyChapter(row as Chapter), row.position);
    }

    /*
     * **节拍**按章整组放回：复原回来的那一章，节拍整组就在回包那一章的 `beats` 里（后端同一批也列进
     * `beats`，那几条跳过，不插第二遍）；单独复原的那个节拍（删节拍）按号插回它那一章，本章重编——同
     * 章的节拍删的时候已经压实过，道理同上面的章。
     */
    const nextBeats: Record<string, Beat[]> = { ...base.beats };
    for (const row of rows.chapters) {
      nextBeats[row.id] = row.beats.map((beat) => ({ ...beat }));
    }
    for (const { chapterId: holderId, ...beat } of [...rows.beats].sort((a, b) => a.position - b.position)) {
      if (chapterIds.has(holderId)) continue;
      const group = (nextBeats[holderId] ?? [])
        .filter((one) => one.id !== beat.id)
        .sort((a, b) => a.position - b.position);
      group.splice(Math.min(beat.position, group.length), 0, { ...beat });
      nextBeats[holderId] = group.map((one, index) => (one.position === index ? one : { ...one, position: index }));
    }

    /*
     * **引用**按 id 挂回原计划节点，**`position` 原样、不重编**。一个节点底下那几处的号本来就可以不连续
     * （`removeTextRef` 删一处不重编），重编就把没被删过的那几处也改了号——和包里对不上，「第 N 处」也跟着
     * 变。数组按号排，同那一组别处的读法。
     */
    for (const { nodeId, ...ref } of rows.textRefs) {
      nextNodes = nextNodes.map((node) =>
        node.id !== nodeId
          ? node
          : {
              ...node,
              textRefs: [
                ...node.textRefs.filter((one) => one.id !== ref.id),
                { ...ref, from: { ...ref.from }, to: { ...ref.to } },
              ].sort((a, b) => a.position - b.position),
            },
      );
    }

    // 删时刻时被清空的对应时间：计划节点、对应正文、章的钉。
    const nextPins = { ...base.pins };
    for (const link of rows.timeLinks) {
      if (link.kind === "planNode") {
        nextNodes = nextNodes.map((node) => (node.id === link.id ? { ...node, timePointId: link.timePointId } : node));
      } else if (link.kind === "textRef") {
        nextNodes = nextNodes.map((node) =>
          node.textRefs.some((ref) => ref.id === link.id)
            ? {
                ...node,
                textRefs: node.textRefs.map((ref) =>
                  ref.id === link.id ? { ...ref, timePointId: link.timePointId } : ref,
                ),
              }
            : node,
        );
      } else {
        nextPins[link.id] = link.timePointId;
      }
    }

    /*
      卡片：复原的概念卡、关系、各卡在那几刻的版本、被清空的那一端登场 / 退场（只写回给了的那一端）。
      **概念卡先放回**（E 单，撤回「概念删除」）：连带删掉的关系卡两端指着它，后面几段（快照、字段值）按卡 id 往上打补丁，卡得先在。整张卡照回包
      （同复原的关系卡，带着自己的描述、各刻版本、字段值、别名），接在那一列末尾——概念卡没有存下来的顺序（`insertConcept` 也是追加）。
    */
    const conceptIds = new Set(rows.concepts.map((card) => card.id));
    const relationIds = new Set(rows.relations.map((card) => card.id));
    let nextConcepts: Concept[] = [
      ...base.concepts.filter((card) => !conceptIds.has(card.id)),
      ...rows.concepts.map((card) => copyTensed(card as Concept)),
    ];
    let nextRelations: Relation[] = [
      ...base.relations.filter((card) => !relationIds.has(card.id)),
      ...rows.relations.map((card) => copyTensed(card as Relation)),
    ];
    const mapCards = <T extends Tensed & { id: string }>(
      list: T[],
      cardId: string,
      change: (card: T) => T,
    ): T[] => list.map((card) => (card.id === cardId ? change(card) : card));
    for (const snapshot of rows.snapshots) {
      if (snapshot.timePointId === null) continue;
      const at = snapshot.timePointId;
      const withVersion = <T extends Tensed>(card: T): T => ({
        ...card,
        snapshots: { ...card.snapshots, [at]: snapshot.text },
      });
      if (snapshot.cardKind === "concept") nextConcepts = mapCards(nextConcepts, snapshot.cardId, withVersion);
      else nextRelations = mapCards(nextRelations, snapshot.cardId, withVersion);
    }
    for (const entry of rows.existence) {
      const { existsFrom, existsUntil } = entry.fields;
      const withEnds = <T extends Tensed>(card: T): T => ({
        ...card,
        ...(existsFrom !== undefined ? { existsFrom } : {}),
        ...(existsUntil !== undefined ? { existsUntil } : {}),
      });
      if (entry.cardKind === "concept") nextConcepts = mapCards(nextConcepts, entry.id, withEnds);
      else nextRelations = mapCards(nextRelations, entry.id, withEnds);
    }
    // 卡上在那几刻写的字段值（C2）：删时间点时一起删了，复原一起放回（删关系复原的那张卡自己带着 `fieldValues`，不走这里）。
    for (const entry of rows.fieldValues ?? []) {
      const withValue = <T extends Fielded>(card: T): T => ({
        ...card,
        fieldValues: { ...card.fieldValues, [entry.fieldId]: { ...(card.fieldValues[entry.fieldId] ?? {}), [entry.timePointId]: entry.value ?? null } },
      });
      if (entry.cardKind === "concept") nextConcepts = mapCards(nextConcepts, entry.cardId, withValue);
      else nextRelations = mapCards(nextRelations, entry.cardId, withValue);
    }

    return {
      timeNodes: nextTimeNodes,
      nodes: nextNodes,
      chapters: nextChapters,
      beats: nextBeats,
      pins: nextPins,
      concepts: nextConcepts,
      relations: nextRelations,
    };
  };

  /** 读一槽的已确认值，不改它（`amend` 原样交回）。 */
  const peekConfirmed = <T,>(slot: Slot<T>): T => {
    let held: T | undefined;
    slot.amend((confirmed) => {
      held = confirmed;
      return confirmed;
    });
    return held as T;
  };

  const applyRestored = (rows: RestoredRows, since: EditMarks) => {
    const screen = restoredOnto(
      {
        timeNodes: timeNodesRef.current,
        nodes: nodesRef.current,
        chapters: chaptersRef.current,
        beats: beatsByChapterRef.current,
        pins: { ...chapterTimePointsRef.current },
        concepts: conceptsRef.current,
        relations: relationsRef.current,
      },
      rows,
    );
    setTimeNodes(screen.timeNodes);
    setPlanNodes(screen.nodes);
    setChapters(screen.chapters);
    beatsByChapterRef.current = screen.beats;
    setBeatsByChapter(screen.beats);
    chapterTimePointsRef.current = screen.pins;
    setChapterTimePoints(screen.pins);
    setConcepts(screen.concepts);
    setRelations(screen.relations);
    /*
      已确认值：在已确认值上做同样的放回（BASECHECK F2）。~~整份 commit 屏幕上那一份~~：合并器里还没发出去的字（作者在往返途中打的、别的格排着的）
      跟着被当成「已经进包」，那一笔发出去时底稿等于它自己、和库里对不上，作者正常打字也弹「内容已过时」；它要是失败了，回滚也照着它放。
    */
    const heldCards = peekConfirmed(cards);
    const confirmed = restoredOnto(
      {
        timeNodes: peekConfirmed(timeSlot),
        nodes: peekConfirmed(planSlot),
        chapters: peekConfirmed(chapterSlot),
        beats: peekConfirmed(beatSlot),
        pins: { ...peekConfirmed(chapterTimePointSlot) },
        concepts: heldCards.concepts,
        relations: heldCards.relations,
      },
      rows,
    );
    timeSlot.commit(confirmed.timeNodes.map((node) => ({ ...node })));
    planSlot.commit(confirmed.nodes.map(copyPlanNode));
    chapterSlot.commit(confirmed.chapters.map(copyChapter));
    beatSlot.commit(
      Object.fromEntries(
        Object.entries(confirmed.beats).map(([id, beats]) => [id, beats.map((beat) => ({ ...beat }))]),
      ),
    );
    chapterTimePointSlot.commit(confirmed.pins);
    cards.commit({
      concepts: confirmed.concepts.map(copyTensed),
      relations: confirmed.relations.map(copyTensed),
    });
    // 复原回来的那几章整章落地：盖在上面的草稿、章纲覆盖、钉的覆盖清掉，已存值换成回包那一份（提议卡 S6 修）。
    // 排在最后：节拍已经放进 `beatsByChapterRef`（已存正文那一格的范围要读它），钉那一槽上面 commit 过一次。
    landChapterRows(rows.chapters, since);
  };

  /**
   * 删除三类的撤回（BU-F，D55）：经写入链发复原接口，落定后把复原回来的东西放回作品（`applyRestored`）。
   *
   * - **不先乐观地放**：复原回来什么只有后端知道（墓碑是它记的），回包到了才放；于是失败时也没有东西要回滚。
   * - **409 `already_modified` 不是保存失败**：判定之后作品又被动过，后端一行没写。链上照「成功、什么都没变」收场
   *   （不回滚、不挂失败横条，revision 报当下这一个），`onOutcome("modified")` 交给面板说「已经修改，无法撤回」。
   *   其余失败照链的规矩回滚并挂横条，面板据 `saveStatus` 说「撤回没写进去」。
   */
  const restoreRemoved = (itemId: string, onOutcome: (outcome: "restored" | "modified") => void) => {
    queue.flush();
    // 冲刷之后、请求排进去之前记一份：落地那一刻比它，就知道作者在往返期间有没有又打过字（`landChapterRows`）。
    const since = editMarks();
    let restored: RestoredRows | null = null;
    queue.write({
      send: async () => {
        const answered = await restoreRemovedChange(itemId);
        if (!answered.ok) {
          if (answered.failure.kind !== "already_modified") return answered;
          onOutcome("modified");
          return { ok: true, revision: revisionRef.current };
        }
        restored = answered.value.restored;
        // 复原出来的卡带着分类：清单里没有的后端加回去了（自动跟着卡走），读回清单。
        refreshCardCategories();
        return { ok: true, revision: answered.value.revision };
      },
      confirm: () => {
        if (restored === null) return;
        applyRestored(restored, since);
        onOutcome("restored");
      },
      describe: { scope: "变更清单", subject: "撤回", action: "update" },
    });
  };

  /**
   * 把包整个从磁盘读回来，接在当前这个会话上。
   *
   * **为什么必须有这个出口。** 全局历史版本的「还原」（`the-agent-proposes`）
   * 替换的是 `work.sqlite3` 整个文件。还原之后，写入链手里的已确认状态属于**还原
   * 前的世界**——而回滚做的事就是「把本地状态放回已确认值」，于是下一次写入失败
   * 会把还原前的内容原样写回屏幕，静默覆盖作者刚还原出来的东西。四片全部接上链
   * 之后，这个洞的爆炸半径是整部作品。
   *
   * 顺序是定死的：**读回来 → 换掉包 → `resetConfirmed()` → 各槽 commit 新值**。
   * `resetConfirmed` 只拆旧世界的引线（作废在途、清合并器、清 keepFailed、收起
   * 失败的痕迹），新世界的已确认值只有这里知道，所以由这里给。
   *
   * **读不回来就什么都不动。** 旧包仍然是此刻唯一说得清的那一份，把已确认状态
   * 清成一个还没读到的包，等于拿一份谁都没见过的状态去回滚。措辞不在这里拼——
   * 回一个布尔，让触发还原的那个界面用它自己的话说（规格 4.1：任何一片都不许自
   * 己拼失败句子）。
   *
   * 现状的重载走的是 `LoadedSessionProvider` 里的 `setAttempt`，那条路是**载入
   * 失败壳的重试**：它把整棵树卸掉重挂，所以不需要谁去清已确认值。它留着，因为
   * 那时候会话还不存在，而这里的还原发生在会话正开着的时候。
   */
  const [bookEpoch, setBookEpoch] = useState(0);
  const reloadWork = async (): Promise<boolean> => {
    // 这本书是哪一档一起读（同载入那一处）：换了一整本，档也是那一本的。
    const [result, nextAiMode] = await Promise.all([fetchWork(), fetchAiMode()]);
    if (!result.ok) {
      /*
        读不回来（BASECHECK F5）：书在后端多半已经改了（还原、拿回、撤回删除、替换都是写完了才叫这里），这一页的已确认值还是改之前的，作者下一笔保存
        就弹「内容已过时」。~~交回 `false` 就算了~~：撤回删除那几处调用点都不看它。过一会儿接一次书（`landRemoteWork` 那一套：保留作者没存的字、
        读不回来再隔一会儿）。整本还原那一路自己会整页重读，这一页卸掉时排着的那一次跟着作废。
      */
      landRemoteLater("author", editMarks(), 0);
      return false;
    }
    // 还没有表的那两个面板照旧由种子填（~~五个~~ → 两个，见 `withMockedPanels`：
    // `revisions` / `context` / `analysis` 三格背后已经没有面板了）——重载一次不该
    // 让剩下这两个变成空矩形。
    const next = { ...withMockedPanels(result.work), cardCategories: result.work.cardCategories };
    setWorkState(next);
    // 换了一整本（还原、拿回、全书替换……）：今天写了多少字的起点后端可能挪过，重新问一次（`todayWords.ts`）。
    setBookEpoch((held) => held + 1);
    setRevision(next.revision);
    // 换了一整本：revision 可能往回走（还原、导入），写入链见过的那个数跟着这一本重来（F3）。
    writtenRevisionRef.current = next.revision;

    /**
     * 本地状态整份换成新包的样子。
     *
     * **待发的草稿一并丢掉**：`drafts` 里压着的是还原前那个包的字，留着它，屏幕
     * 上盖在新包正文之上的仍然是旧世界——而作者按的那一下叫「还原」。
     */
    setPlanNodes(next.nodes.map(copyPlanNode));
    setTitle(next.title);
    setStoryLines(next.lines.map((line) => ({ ...line })));
    setChapters(next.chapters.map(copyChapter));
    setVolumes(next.volumes.map(copyVolume));
    setTimeNodes(next.timeNodes.map((node) => ({ ...node })));
    setConcepts(next.concepts.map(copyTensed));
    setRelations(next.relations.map(copyTensed));
    categoryReadRef.current += 1; // 换了一整本：还在路上的那一次清单读回来也作废
    categoriesRead(next.cardCategories);
    setCardCategories(next.cardCategories.map((one) => ({ ...one })));
    setMaterials(next.materials.map((item) => ({ ...item })));
    setNotes(next.notes.map((item) => ({ ...item })));
    setNoteFolders(orderNoteFolders(next.noteFolders.map((folder) => ({ ...folder }))));
    setWritingRules(next.writingRules.map((rule) => ({ ...rule })));
    setLocks(next.locks.map((ref) => ({ ...ref })));
    setLockPending({});
    setAiModeLocal(nextAiMode);
    draftsRef.current = {};
    setDrafts({});
    // 留底那一套照新的那一本重来（存好的那一份、留底的键、找回提示；M1）。
    resetBackupsRef.current(next);
    // 「屏幕上留着作者那一份」那几章：草稿刚整份丢掉了，屏幕上就是新包那一份，那句话不再成立。
    setHeldDrafts({});
    beatsByChapterRef.current = Object.fromEntries(
      next.chapters.map((chapter) => [
        chapter.id,
        chapter.beats.map((beat) => ({ ...beat })),
      ]),
    );
    setBeatsByChapter(beatsByChapterRef.current);
    // 覆盖表清空——作者重新钉过的那些章属于旧包，新包自己带着它的钉住。
    chapterTimePointsRef.current = {};
    setChapterTimePoints({});
    /*
      章纲 / 卷纲那一层同样属于旧包（BASECHECK F1）：读回来的章、卷那几行带着包里现在的纲目，这一层空着就是它们（同 `landRemote`）。~~不清~~：这一场改过
      章纲的那几章，还原、拿回、全书替换、导入以后屏幕上还是旧章纲，再打一个字就把还原回来的那一份盖掉；已确认值那一层也停在旧的，一笔不相干的失败
      回滚又把旧章纲放回屏幕。
    */
    outlinesRef.current = { volumes: {}, chapters: {} };
    setOutlines(outlinesRef.current);

    queue.resetConfirmed();
    setWorkGeneration((held) => held + 1);
    /*
      AI 那一路删掉、记进「刚被后端删掉」的章 / 节拍（`removedRemotelyRef`，10.2），这一回读回来的书里又有了（历史还原、拿回、撤回删除都是整本重读）：
      从那一份表里拿掉，指着它的保存照常发（同 `landRemote` 的 `back`）。~~整本重读不碰它~~：在放回来的那一章上打字，正文那一笔被当成「刚被删掉的章」，
      一笔不发、照成功收场，顶栏说「已保存」，书里一个字没有（BASECHECK 附带发现 2，探针 worker-out/base-check/runs/probe-removed.json）。
    */
    const present = new Set([...next.chapters.map((chapter) => chapter.id), ...next.chapters.flatMap((chapter) => chapter.beats.map((beat) => beat.id))]);
    removedRemotelyRef.current = new Set([...removedRemotelyRef.current].filter((id) => !present.has(id)));

    /**
     * 十个槽一个不落。**漏掉哪一个，那一片的已确认值就还停在还原前**，下一次不
     * 相干的写入失败会把它整片打回旧世界——和「登记了但没接线」是同一个洞，只是
     * 从另一个门进来（`docs/spec/guides/can-this-check-fail.md` 第 4 例）。
     */
    chapterTextSlot.commit(
      Object.fromEntries(
        next.chapters.map((chapter) => [
          chapter.id,
          { text: chapter.text, ranges: rangesOf(chapter.beats) },
        ]),
      ),
    );
    beatSlot.commit(
      Object.fromEntries(
        next.chapters.map((chapter) => [
          chapter.id,
          chapter.beats.map((beat) => ({ ...beat })),
        ]),
      ),
    );
    planSlot.commit(next.nodes.map(copyPlanNode));
    workTitleSlot.commit(next.title);
    storyLineSlot.commit(next.lines.map((line) => ({ ...line })));
    chapterSlot.commit(next.chapters.map(copyChapter));
    volumeSlot.commit(next.volumes.map(copyVolume));
    outlineSlot.commit({ volumes: {}, chapters: {} });
    timeSlot.commit(next.timeNodes.map((node) => ({ ...node })));
    chapterTimePointSlot.commit(
      Object.fromEntries(
        next.chapters.map((chapter) => [chapter.id, chapter.timePointId]),
      ),
    );
    cards.commit({
      concepts: next.concepts.map(copyTensed),
      relations: next.relations.map(copyTensed),
    });
    materialSlot.commit(next.materials.map((item) => ({ ...item })));
    noteSlot.commit(next.notes.map((item) => ({ ...item })));
    noteFolderSlot.commit(orderNoteFolders(next.noteFolders.map((folder) => ({ ...folder }))));
    writingRuleSlot.commit(next.writingRules.map((rule) => ({ ...rule })));
    lockSlot.commit(next.locks.map((ref) => ({ ...ref })));
    aiModeSlot.commit(nextAiMode);
    return true;
  };

  /*
    另一个页面关了、这一页拿到了这本书（H5）：先把书重读一遍再放开写——这一页手上那一份是打开时读的，另一页那期间写的字它没有；不重读就接着写，会拿旧的
    那一份把另一页写的盖掉。重读回来之前照旧只能看（`catchingUp`）：~~拿到就放开写、重读在后面跟着~~——那一遍重读回来会把这期间打的字、建的章整份换掉
    （章已经建进了包，屏幕上却没有）。读不回来也放开（同从前：手上那一份是唯一说得清的）。
  */
  const leaseBeforeRef = useRef(lease);
  useEffect(() => {
    const before = leaseBeforeRef.current;
    leaseBeforeRef.current = lease;
    if (before !== "elsewhere" || lease !== "mine") return;
    catchingUpRef.current = true;
    setCatchingUp(true);
    void reloadWork().finally(() => {
      catchingUpRef.current = false;
      setCatchingUp(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只看锁换没换手；`reloadWork` 每次渲染都是新的
  }, [lease]);

  /*
    没存上的正文在浏览器里留底（EXP-BATCH2 单 4 · M1，`draftBackup.ts`）。`savedTextRef` 是每一章此刻存好了的那一份（载入时的、之后每一次存成了的）；屏幕上那一份
    和它不一样的那几章就是没存上的，留底 `{text, base: 存好的那一份}`。打字以后隔一小会儿（`BACKUP_DELAY`）写一次，关页那一下（`pagehide`）再写一次；存成了就清掉。
    只能看的那一页不写（它打不了字），也不提示找回。
  */
  const BACKUP_DELAY = 400;
  const savedTextRef = useRef<Record<string, string> | null>(null);
  if (savedTextRef.current === null) {
    savedTextRef.current = Object.fromEntries(work.chapters.map((chapter) => [chapter.id, chapter.text]));
  }
  /**
   * 留底记在哪一本书名下。~~直接读 `work.packageName`~~：关页那一问挂一次（下面那个 effect），闭包里的是挂上时那一本——同一页里换过书，留底会
   * 写到原来那本书名下、写进去的却是新那本的字（书 + 章对不上）。换了一整本由 `resetBackups` 改它。
   */
  const bookKeyRef = useRef(work.packageName);
  const backupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 打开这本书时读到的、作者还没说找回还是不要的那几章（写留底时原样带着，不让这一页的写把它们冲掉）。 */
  const heldBackupsRef = useRef<BookBackups>({});
  const backupNow = () => {
    if (backupTimerRef.current !== null) {
      clearTimeout(backupTimerRef.current);
      backupTimerRef.current = null;
    }
    // 刚接过来、重读还没回来：这一页还没读过留着的底（`heldBackupsRef` 是空的），这时写会拿空的那一份把另一页留下的底盖掉。
    if (leaseRef.current === "elsewhere" || catchingUpRef.current) return;
    const at = new Date().toISOString();
    const current: Record<string, { text: string; base: string; at: string }> = {};
    for (const [chapterId, text] of Object.entries(draftsRef.current)) {
      const saved = savedTextRef.current?.[chapterId] ?? chaptersRef.current.find((one) => one.id === chapterId)?.text;
      if (saved === undefined || text === saved) continue;
      current[chapterId] = { text, base: saved, at };
    }
    writeBackups(bookKeyRef.current, { ...heldBackupsRef.current, ...current });
  };
  const backupNowRef = useRef(backupNow);
  backupNowRef.current = backupNow;
  const scheduleBackup = () => {
    if (backupTimerRef.current !== null) return;
    backupTimerRef.current = setTimeout(backupNow, BACKUP_DELAY);
  };
  /** 这一章刚存成了这一份（写入链 `send` 回 ok 那一下）：记下来，留底跟着重算。 */
  const noteChapterSaved = (chapterId: string, text: string) => {
    savedTextRef.current = { ...savedTextRef.current, [chapterId]: text };
    scheduleBackup();
  };
  noteChapterSavedRef.current = noteChapterSaved;
  scheduleBackupRef.current = scheduleBackup;

  /** 再打开这本书时「找回没存上的字」那一处（`DraftRecoveryNotice`）：拿到这本书以后算一次。 */
  const [backupOfferList, setBackupOfferList] = useState<readonly BackupOffer[]>([]);
  const offeredRef = useRef(false);
  const offerBackups = (chapters: readonly { readonly id: string; readonly text: string }[]) => {
    const held = readBackups(bookKeyRef.current);
    const offers = backupOffers(held, (chapterId) => chapters.find((one) => one.id === chapterId)?.text);
    // 章不在了、其实存上了的：顺手清掉，不提。
    heldBackupsRef.current = Object.fromEntries(offers.map((offer) => [offer.chapterId, offer.backup]));
    writeBackups(bookKeyRef.current, heldBackupsRef.current);
    setBackupOfferList(offers);
  };
  useEffect(() => {
    /*
      刚从另一页接过来（`catchingUp`）：不在这里算，等重读回来由 `resetBackups` 照新读到的那一本算。~~拿到就照手上的章算~~：手上那几章是这一页打开时读的，
      另一页后来建的章不在里面，那几章的底被当成「章不在了」当场清掉。读不回来的话，`catchingUp` 放开那一下这里照手上的算。
    */
    if (lease !== "mine" || catchingUpRef.current || offeredRef.current) return;
    offeredRef.current = true;
    offerBackups(chaptersRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在拿到这本书的那一下算一次
  }, [lease, catchingUp]);
  /**
   * 换了一整本（还原、导入、换书之后的 `reloadWork`）：存好的那一份照新的那一本重铺，留底记到新那一本名下，找回提示照新那一本重算（这一页拿着它就当场算，
   * 还没拿到就等拿到那一下）。~~整页只算一次~~：换到另一本书，那一本留着的字就再没人提。
   */
  resetBackupsRef.current = (next) => {
    if (backupTimerRef.current !== null) {
      clearTimeout(backupTimerRef.current);
      backupTimerRef.current = null;
    }
    savedTextRef.current = Object.fromEntries(next.chapters.map((chapter) => [chapter.id, chapter.text]));
    bookKeyRef.current = next.packageName;
    heldBackupsRef.current = {};
    setBackupOfferList([]);
    offeredRef.current = leaseRef.current === "mine";
    if (offeredRef.current) offerBackups(next.chapters);
  };
  const settleOffers = (chapterIds: readonly string[]) => {
    heldBackupsRef.current = Object.fromEntries(Object.entries(heldBackupsRef.current).filter(([id]) => !chapterIds.includes(id)));
    dropBackups(bookKeyRef.current, chapterIds);
    setBackupOfferList((list) => list.filter((offer) => !chapterIds.includes(offer.chapterId)));
  };
  /** 找回：存好的那一份还是留底时那一份的几章，把留底的字贴回去（照作者打字那条路存）；后来在别处改过的不贴。 */
  const recoverBackups = () => {
    const recoverable = backupOfferList.filter((offer) => offer.kind === "recoverable");
    settleOffers(recoverable.map((offer) => offer.chapterId));
    for (const offer of recoverable) setDraftTextRef.current?.(offer.chapterId, offer.backup.text);
  };
  const dismissBackups = () => settleOffers(backupOfferList.map((offer) => offer.chapterId));

  /*
    关页 / 刷新之前（M1）：还有没进包的（写入链 `unsaved`）就让浏览器问一声；关页那一下把留底写一次（`pagehide`，留底是同步的 localStorage）。
    ~~只靠 pagehide 补发~~：30k 字那一笔超过 keepalive 的 64 KB，补发不出去——留底才兜得住。只能看的那一页不问。iOS Safari 不认 `beforeunload`（MDN 83.67%）：
    那里没有这一问，留底照样在，下次打开照样能找回。
  */
  useEffect(() => {
    /*
      外壳上那一块「没存进去的字」还在（`heldGone`：打字那一笔指着的东西不在书里了，扔掉、字摆出来，EXP-BATCH7 单 25 · R5）也问一声——那几个字只在这一页
      的内存里，关了就没了；作者点了那一块的「知道了」就不问（作者 11-06 定 B）。~~只看写入链 `unsaved`~~：扔掉的那一笔不算没存上（存不进去了），
      写入链那一侧是假的，那一块里的字照样会跟着页一起没。
    */
    /*
      条件只有一份（`unsavedWork.ts` 的 `hasUnsavedWork`）：版本对不上时那一下自动刷新（`staleVersion.ts`，单子 order-stale-page-cache「补」）也用它——
      有没存上的字就不自动刷。会话挂上时登记在那里（`registerUnsavedProbe`），那一边在会话外面读不到这几个 ref。
    */
    const unsaved = () =>
      hasUnsavedWork({
        readOnly: leaseRef.current === "elsewhere",
        catchingUp: catchingUpRef.current,
        queueUnsaved: queue.unsaved(),
        heldGone: heldGoneRef.current.length,
      });
    const ask = (event: BeforeUnloadEvent) => {
      if (!unsaved()) return;
      backupNowRef.current();
      event.preventDefault();
      event.returnValue = "";
    };
    // 关页那一下不管存没存完都重算一次（~~只在还有没存上的时候写~~）：存成了以后要隔一小会儿才把留底清掉，那一会儿里关页，留着的是一份过时的底，
    // 下次打开会冒一句假的「后来在别处改过了」。
    const leaving = () => backupNowRef.current();
    window.addEventListener("beforeunload", ask);
    window.addEventListener("pagehide", leaving);
    const unregister = registerUnsavedProbe(unsaved);
    return () => {
      window.removeEventListener("beforeunload", ask);
      window.removeEventListener("pagehide", leaving);
      unregister();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 挂一次；读的都是 ref
  }, []);

  /**
   * **后端写了书以后，把新的那一份接进来**（采纳搬到后端，设计 `docs/ai-decide/design-adopt-on-backend.md` 4.1 第 4 步、4.2 第 3 步）。卡上「应用」
   * 名单里的那几类（`closeRemoteRun`）、AI 的 `decide_proposals`、全自动替身三条路写完都走这里。
   *
   * 拿 `GET /work` 读整本，每一片（写入槽）都做三件事：已确认值换成读回来的那一份；屏幕上那一份按「包里原来 / 包里现在 / 屏幕上」三方合并
   * （`remoteLanding.ts`）——后端动过、作者没动过的格换成后端那一份，作者没碰过的格一格不动，作者还排着的改动留着；盖在章上的那三层覆盖（正文草稿、
   * 章纲、钉的时刻）只在后端动过那一章那一格时清，**往返途中作者又打过字的那几格除外**（`since`，同 `landChapterRows`），这几章记进 `heldDrafts`。
   * ~~`reloadWork`~~：那是还原、导入用的，整份丢草稿，这里一格都不许丢。
   *
   * **10.2：后端删掉的章 / 节拍上作者还有没存的字**（正文、章纲在防抖里、那一笔在路上，节拍名还没发出去）：那几个字记进 `heldRemoved`，屏幕上留着、
   * 能选中复制走；指着它们的保存不再发出去，在路上的那一笔回 404 照成功收场（`unlessRemoved`）。
   *
   * 读不回来就什么都不动，交回 `false`（书在后端已经写了：清单那一侧照旧重读，屏幕上要等下一次接书或刷新）。一次接完再接下一次：两次读回来的先后
   * 要是反了，后接的那一份比先接的旧，三方合并会把新写的那几格翻回去。
   */
  const landRemoteWork = (by: RemoteBy, since: EditMarks = editMarks(), retry = 0): Promise<boolean> => {
    if (landingRetryRef.current !== null) {
      clearTimeout(landingRetryRef.current);
      landingRetryRef.current = null;
    }
    const run = landingChainRef.current.then(async () => {
      /*
        读回来的那一份比写入链已经见过的旧（BASECHECK F3）：这一份是在某一笔落库之前读的，那一笔的回包又先到、提交那一步先跑了；换上去会把那一格的
        已确认值翻回旧的（作者下一笔保存就弹「内容已过时」），屏幕上那一格也跟着三方合并翻回旧的（作者没动过那一格，就换成「后端那一份」）。
        马上再读，最多 3 次；还旧（作者一直在打字、每一份大书读回来之前都被一笔写插了队）就当这一次没读回来，交给 `landRemoteLater` 隔一会儿再接。
      */
      for (let attempt = 0; attempt < LANDING_READS; attempt += 1) {
        const result = await fetchWork();
        if (!result.ok) return false;
        if (result.work.revision < writtenRevisionRef.current) continue;
        landRemote(result.work, by, since);
        return true;
      }
      return false;
    });
    void run.then(
      (landed) => {
        if (!landed) landRemoteLater(by, since, retry);
      },
      () => landRemoteLater(by, since, retry),
    );
    landingChainRef.current = run.catch(() => false);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    landingRef.current = settled;
    void settled.then(() => {
      if (landingRef.current === settled) landingRef.current = null;
    });
    return run;
  };

  /** 给只挂载时取一次的那几只手（`decideForAuto`，`useCallback` 的依赖是空的）：叫到的那一刻取最新那一次渲染的。 */
  const landRemoteWorkRef = useRef(landRemoteWork);
  landRemoteWorkRef.current = landRemoteWork;

  /** 没接上，隔一会儿再接（F5，`LANDING_RETRY_DELAYS`）；只留最近那一次。中间又有一次接书（采纳、撤回、AI 那一路）就作废，由它接。 */
  const landRemoteLater = (by: RemoteBy, since: EditMarks, retry: number) => {
    if (retry >= LANDING_RETRY_DELAYS.length) return;
    if (landingRetryRef.current !== null) clearTimeout(landingRetryRef.current);
    landingRetryRef.current = setTimeout(() => {
      landingRetryRef.current = null;
      void landRemoteWorkRef.current(by, since, retry + 1);
    }, LANDING_RETRY_DELAYS[retry]);
  };
  useEffect(
    () => () => {
      if (landingRetryRef.current !== null) clearTimeout(landingRetryRef.current);
    },
    [],
  );

  /** 一片的已确认值换成读回来的那一份，交回换之前那一份（三方合并的「包里原来」）。 */
  /*
    换的时候替作者还排着没发的那几笔钉住底稿（BASECHECK，`Slot.rebase`）：后端刚写的那一格作者手上又有一笔没发出去，那一笔照旧带换之前那一份当底稿，
    到后端撞上 409、交给作者选。~~`amend` 直接换~~：那一笔带着后端刚写的那一份当底稿发出去，正好照收，把后端刚写的盖掉（采纳设计 4.2 第 4 步）。
  */
  const swapConfirmed = <T,>(slot: Slot<T>, remote: T): T => slot.rebase(remote);

  const landRemote = (next: Work, by: RemoteBy, since: EditMarks) => {
    // 换之前把作者还排着没发的那几笔的底稿记一遍，下面整批换完再比（BASECHECK F4，`queue.snapshotBases`）：章纲的底稿跨两槽，单看一槽看不出变没变。
    const pinBases = queue.snapshotBases();
    // 一、已确认值换成读回来的那一份。槽里一份、屏幕那一侧合并用另一份（各拷各的，本地改一格不许改到「包里那份」）。
    const remoteBeats = (): Record<string, Beat[]> =>
      Object.fromEntries(next.chapters.map((chapter) => [chapter.id, chapter.beats.map((beat) => ({ ...beat }))]));
    const baseChapters = swapConfirmed(chapterSlot, next.chapters.map(copyChapter));
    const baseBeats = swapConfirmed(beatSlot, remoteBeats());
    const remoteTexts = Object.fromEntries(
      next.chapters.map((chapter) => [chapter.id, { text: chapter.text, ranges: rangesOf(chapter.beats) }]),
    );
    const baseTexts = swapConfirmed(chapterTextSlot, remoteTexts);
    const remotePins = Object.fromEntries(next.chapters.map((chapter) => [chapter.id, chapter.timePointId]));
    const basePins = swapConfirmed(chapterTimePointSlot, { ...remotePins });
    // 纲目那一槽是「存进去了、盖在章 / 卷那一行上的」那一层：读回来的章、卷那几行带着包里现在的纲目，这一层空着就是它们。
    const baseOutlines = swapConfirmed(outlineSlot, { volumes: {}, chapters: {} });
    const baseNodes = swapConfirmed(planSlot, next.nodes.map(copyPlanNode));
    const baseTime = swapConfirmed(timeSlot, next.timeNodes.map((node) => ({ ...node })));
    const baseCards = swapConfirmed(cards, {
      concepts: next.concepts.map(copyTensed),
      relations: next.relations.map(copyTensed),
    });
    const baseVolumes = swapConfirmed(volumeSlot, next.volumes.map(copyVolume));
    const baseLines = swapConfirmed(storyLineSlot, next.lines.map((line) => ({ ...line })));
    const baseTitle = swapConfirmed(workTitleSlot, next.title);
    const baseMaterials = swapConfirmed(materialSlot, next.materials.map((item) => ({ ...item })));
    const baseNotes = swapConfirmed(noteSlot, next.notes.map((item) => ({ ...item })));
    const baseFolders = swapConfirmed(noteFolderSlot, orderNoteFolders(next.noteFolders.map((folder) => ({ ...folder }))));
    const baseRules = swapConfirmed(writingRuleSlot, next.writingRules.map((rule) => ({ ...rule })));
    const baseLocks = swapConfirmed(lockSlot, next.locks.map((ref) => ({ ...ref })));
    pinBases();

    // 二、后端删掉的章 / 节拍上作者没存的字（10.2）：先从屏幕上那一份取走，下面合并就把它们删了。
    const removedChapters = new Set(removedKeys(baseChapters, next.chapters, (chapter) => chapter.id));
    const flatBeats = (byChapter: Record<string, Beat[]>) =>
      Object.entries(byChapter).flatMap(([holder, beats]) => beats.map((beat) => ({ holder, beat })));
    const remoteBeatIds = new Set(next.chapters.flatMap((chapter) => chapter.beats.map((beat) => beat.id)));
    const removedBeats = flatBeats(baseBeats).filter(({ beat }) => !remoteBeatIds.has(beat.id));
    const labelWork = { ...workRef.current, chapters: chaptersRef.current };
    const held: HeldRemoved[] = [];
    for (const id of removedChapters) {
      const was = baseChapters.find((chapter) => chapter.id === id);
      const onScreen = chaptersRef.current.find((chapter) => chapter.id === id);
      if (was === undefined) continue;
      const saved = baseTexts[id]?.text ?? was.text;
      const text = draftsRef.current[id] ?? onScreen?.text ?? saved;
      const savedOutline = id in baseOutlines.chapters ? baseOutlines.chapters[id] : was.outline;
      const outline = id in outlinesRef.current.chapters ? outlinesRef.current.chapters[id] : savedOutline;
      if (text === saved && outline === savedOutline) continue;
      held.push({
        of: "chapter",
        id,
        label: chapterLabel(labelWork, id),
        text,
        saved,
        outline: outline === savedOutline ? null : outline,
        by,
      });
    }
    for (const { holder, beat } of removedBeats) {
      const onScreen = (beatsByChapterRef.current[holder] ?? []).find((one) => one.id === beat.id);
      if (onScreen === undefined || onScreen.title === beat.title) continue;
      held.push({ of: "beat", id: beat.id, chapterLabel: chapterLabel(labelWork, holder), title: onScreen.title, saved: beat.title, by });
    }
    const removedIds = [...removedChapters, ...removedBeats.map(({ beat }) => beat.id)];
    // 撤回删章 / 删节拍复原回来的：从「刚被删掉」里拿掉，指着它的保存照常发。
    const back = new Set([...next.chapters.map((chapter) => chapter.id), ...remoteBeatIds]);
    removedRemotelyRef.current = new Set([...[...removedRemotelyRef.current].filter((id) => !back.has(id)), ...removedIds]);

    // 三、屏幕上那一份三方合并。
    const chaptersBefore = chaptersRef.current;
    const nextChapters = rebaseRows(chaptersRef.current, baseChapters, next.chapters.map(copyChapter));
    setChapters(nextChapters);
    beatsByChapterRef.current = rebaseRecord(beatsByChapterRef.current, baseBeats, remoteBeats());
    setBeatsByChapter(beatsByChapterRef.current);
    setPlanNodes(rebaseRows(nodesRef.current, baseNodes, next.nodes.map(copyPlanNode)));
    setTimeNodes(rebaseRows(timeNodesRef.current, baseTime, next.timeNodes.map((node) => ({ ...node }))));
    setConcepts(rebaseRows(conceptsRef.current, baseCards.concepts, next.concepts.map(copyTensed)));
    setRelations(rebaseRows(relationsRef.current, baseCards.relations, next.relations.map(copyTensed)));
    setVolumes(rebaseRows(volumesRef.current, baseVolumes, next.volumes.map(copyVolume)));
    setStoryLines(rebaseRows(storyLinesRef.current, baseLines, next.lines.map((line) => ({ ...line }))));
    setTitle(rebase(workTitleRef.current, baseTitle, next.title));
    setMaterials(rebaseRows(materialsRef.current, baseMaterials, next.materials.map((item) => ({ ...item }))));
    setNotes(rebaseRows(notesRef.current, baseNotes, next.notes.map((item) => ({ ...item }))));
    setNoteFolders(
      orderNoteFolders(rebaseRows(noteFoldersRef.current, baseFolders, next.noteFolders.map((folder) => ({ ...folder })))),
    );
    setWritingRules(rebaseRows(writingRulesRef.current, baseRules, next.writingRules.map((rule) => ({ ...rule }))));
    setLocks(rebaseRows(locksRef.current, baseLocks, next.locks.map((ref) => ({ ...ref })), lockKey));
    // 分类清单后端在删卡、建卡的同一个事务里自动加 / 删：还有分类那几样写入没落定时不认（同 `refreshCardCategories`），落定那一笔自己会再读。
    if (categoryUnsettledRef.current === 0) {
      categoryReadRef.current += 1;
      categoriesRead(next.cardCategories);
    setCardCategories(next.cardCategories.map((one) => ({ ...one })));
    }
    setRevision(next.revision);

    /*
      四、盖在章上的三层：后端动过的那一格才清；屏幕上那一份还有没存进去的字（≠ 包里原来那一份：合并器里排着的、在路上的、存失败等重发的）留着。删掉的章
      整格去掉（字在 `heldRemoved`）。
      BASECHECK：留着的那几格，作者那一笔带的是包里原来那一份当底稿（`swapConfirmed` 钉住的），到后端撞上 409，横条和正文上头那一行让作者选
      （〔保留我的修改〕/〔改用最新内容〕）。~~往返途中打过字就留着、记进 `heldDrafts`、再打字就存进去~~：再打字存进去的就把后端刚写的整章盖掉；而往返途中
      打的字要是已经存上了（包里原来那一份就是它），后端是照着它写的，屏幕上该换成后端那一份。
    */
    const editedText = (id: string) => (textEditsRef.current[id] ?? 0) !== (since.text[id] ?? 0);
    const nextDrafts = { ...draftsRef.current };
    for (const id of Object.keys(nextDrafts)) {
      if (removedChapters.has(id)) {
        delete nextDrafts[id];
        continue;
      }
      const now = remoteTexts[id]?.text;
      if (now === undefined || baseTexts[id]?.text === now) continue;
      if (nextDrafts[id] === (baseTexts[id]?.text ?? baseChapters.find((chapter) => chapter.id === id)?.text)) delete nextDrafts[id];
    }
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);
    const remoteChapterOf = new Map(next.chapters.map((chapter) => [chapter.id, chapter]));
    const remoteVolumeOf = new Map(next.volumes.map((volume) => [volume.id, volume]));
    const nextOutlineChapters = { ...outlinesRef.current.chapters };
    for (const id of Object.keys(nextOutlineChapters)) {
      const now = remoteChapterOf.get(id);
      if (now === undefined) {
        delete nextOutlineChapters[id];
        continue;
      }
      // 屏幕上那一份就是包里原来那一份（没存的改动一格都没有）才换，同卷纲（BASECHECK：~~往返途中没改过才换~~，理由同上面正文那一层）。
      const was = id in baseOutlines.chapters ? baseOutlines.chapters[id] : baseChapters.find((chapter) => chapter.id === id)?.outline;
      if (was !== now.outline && nextOutlineChapters[id] === was) delete nextOutlineChapters[id];
    }
    const nextOutlineVolumes = { ...outlinesRef.current.volumes };
    for (const id of Object.keys(nextOutlineVolumes)) {
      const now = remoteVolumeOf.get(id);
      if (now === undefined) {
        delete nextOutlineVolumes[id];
        continue;
      }
      // 卷纲没有「往返途中改过几次」那本账：屏幕上那一份就是包里原来那一份（没存的改动一格都没有）才换。
      const was = id in baseOutlines.volumes ? baseOutlines.volumes[id] : baseVolumes.find((volume) => volume.id === id)?.outline;
      if (was !== now.outline && nextOutlineVolumes[id] === was) delete nextOutlineVolumes[id];
    }
    outlinesRef.current = { volumes: nextOutlineVolumes, chapters: nextOutlineChapters };
    setOutlines(outlinesRef.current);
    // 钉的时刻：没有「作者往返途中改钉」这条路（`landChapterRows` 头上），后端动过的、删掉的一律清。
    const nextPins = { ...chapterTimePointsRef.current };
    for (const id of Object.keys(nextPins)) {
      if (!(id in remotePins) || basePins[id] !== remotePins[id]) delete nextPins[id];
    }
    chapterTimePointsRef.current = nextPins;
    setChapterTimePoints(nextPins);

    /*
      整章那一组范围（`PUT /chapters/{id}/beat-ranges`，正文那一笔的后半）要的是这一章**此刻的全部节拍**，后端拿过时的一组一律 422、书不动（be 探针表）。
      后端删了 / 放回了这一章的节拍，合并器里压着的那一笔、在路上回 422 之后放回合并器的那一笔，手上都还是旧的那一组：作者再敲一个字之前，「重试保存」
      照旧发旧的那一组、一直 422。所以这几章屏幕上还有没存进去的（正文或范围和读回来的不一样、或者往返途中又动过）就替它重照一遍：合并器里有那一项就换成
      新的那一组；在路上的那一笔回 422 时合并器里已经是这一版（`keepPending` 不拿旧的盖更新的），跟着发的就是新的。屏幕和包里一样、途中也没动过的不发。
    */
    const beatIdsOf = (byChapter: Record<string, Beat[]>, id: string) => (byChapter[id] ?? []).map((beat) => beat.id).sort().join(",");
    const remoteBeatMap = remoteBeats();
    for (const chapter of chaptersRef.current) {
      const id = chapter.id;
      if (!(id in remoteTexts) || beatIdsOf(baseBeats, id) === beatIdsOf(remoteBeatMap, id)) continue;
      const onScreen = manuscriptOnScreen(chapter);
      if (sameManuscript(onScreen, remoteTexts[id]) && !editedText(id)) continue;
      writeManuscript(id, onScreen.text !== remoteTexts[id].text);
    }

    // 五、选中停在一样已经不在的东西上就放开（同各处自己删的时候）：章落到接在它后面的那一章，同 `deleteChapter`。
    // 走函数式那一种：这一下是异步落下来的，闭包里的选中可能已经旧了（作者途中换过章）。
    setChapterId((current) => {
      if (current === null || !removedChapters.has(current)) return current;
      const at = chaptersBefore.findIndex((chapter) => chapter.id === current);
      const alive = (chapter: Chapter) => !removedChapters.has(chapter.id);
      const landing = chaptersBefore.slice(at + 1).find(alive) ?? [...chaptersBefore.slice(0, Math.max(0, at))].reverse().find(alive);
      return landing?.id ?? null;
    });
    const liveBeatIds = new Set(Object.values(beatsByChapterRef.current).flatMap((beats) => beats.map((beat) => beat.id)));
    setBeatId((current) => (current !== null && !liveBeatIds.has(current) ? null : current));
    const liveNodes = new Set(nodesRef.current.map((node) => node.id));
    setNodeId((current) => (current !== null && !liveNodes.has(current) ? null : current));
    setPlanFocusId((current) => (current !== null && !liveNodes.has(current) ? null : current));
    const liveConcepts = new Set(conceptsRef.current.map((card) => card.id));
    setConceptId((current) => (current !== null && !liveConcepts.has(current) ? null : current));
    const liveRelations = new Set(relationsRef.current.map((card) => card.id));
    setRelationId((current) => (current !== null && !liveRelations.has(current) ? null : current));
    // 读的那一刻删掉了（同 `deleteTimeNode`）：回到跟着此刻。
    const liveTimes = new Set(timeNodesRef.current.map((node) => node.id));
    const gone = (at: string | null | undefined) => typeof at === "string" && !liveTimes.has(at);
    setTimeOverride((current) => (gone(current) ? null : current));
    setWorldTimeOverride((current) => (gone(current) ? undefined : current));
    setTimelineNodeOverride((current) => (gone(current) ? undefined : current));

    if (held.length > 0) {
      const ids = new Set(held.map((one) => one.id));
      setHeldRemoved((current) => [...current.filter((one) => !ids.has(one.id)), ...held]);
    }
  };

  /**
   * 指着一样刚被后端删掉的东西（章、节拍，`removedRemotelyRef`）的那一笔保存（10.2）：还没发的不发，交回「什么都没写」的成功；在路上的那一笔回 404，
   * 认得出是这件事就照成功收场——不挂通用的失败横条，也不当成一次没存上的写入去重试（正文那一笔是 `keep`，回 404 会一直留在合并器里等重发）。作者
   * 的字在 `heldRemoved` 里。
   *
   * 那一笔的 404 可能先于「删掉了」那一次接书到（工具结果和它的回包几乎同时到）：回 404 时先等正在接的那一次、或者 `LANDING_GRACE_MS` 里开始的那一次，
   * 接完再认；到时还认不出来就照原样交回去（真的是别处删掉的，照旧那一条失败横条）。
   */
  const unlessRemoved = async (id: string, send: () => Promise<WriteResult>): Promise<WriteResult> => {
    if (removedRemotelyRef.current.has(id)) return { ok: true, revision: revisionRef.current };
    const answered = await send();
    if (answered.ok || answered.failure.kind !== "not_found") return answered;
    const deadline = Date.now() + LANDING_GRACE_MS;
    while (!removedRemotelyRef.current.has(id) && Date.now() < deadline) {
      await (landingRef.current ?? new Promise<void>((resolve) => setTimeout(resolve, 100)));
    }
    return removedRemotelyRef.current.has(id) ? { ok: true, revision: revisionRef.current } : answered;
  };
  /** 同上，给 `confirm`：这一笔指着的那一样刚被删掉，已确认值一格不动（不给一章已经不在的章记一份「存进去了」的正文）。 */
  const removedNow = (id: string): boolean => removedRemotelyRef.current.has(id);

  /** 见 `RemoteRun`。 */
  const openRemoteRun = (batchId: string | null = null): RemoteRun => ({ since: editMarks(), frozen: new Set(), adopted: 0, lost: false, batchId });

  /**
   * 卡上「应用」名单里的一条（设计 4.1 第 1–3 步）：**先落定**（有改动没存上就不发，同发一句话之前那一道）→ **冻住这一条碰到的那几章**（`chapters`，
   * 由 `adoptRemote.ts` 的 `chaptersTouchedBy` 那张小表给）→ `POST /change-items/adopt`（带 `seen`、`batch`）。书不在这里接：`closeRemoteRun`
   * 在这一趟走完以后接一次（5.3）。交回后端的回包，调用方照每一条的 `outcome` / `why` 说。
   */
  const adoptRemote = async (
    run: RemoteRun,
    itemId: string,
    seen: AdoptSeen,
    chapters: readonly string[],
    batch: readonly string[] | null,
  ): Promise<RemoteAdoptEnd> => {
    // 只能看的那一页不替谁采纳（单子 order-fix-readonly-import）：AI 那一轮的采纳也走这只手，这里一笔不发；接书照接（`landRemoteWork`）。
    if (leaseRef.current === "elsewhere" || catchingUpRef.current) return { sent: false, refusal: refuse(BOOK_ELSEWHERE_DETAIL) };
    /*
      改章名（第 3 批搬到了后端，单子 order-adopt-b3）：这一章在**章级**拆 / 合那一笔里时不开（fe-frozen2 B：落地按回包整个盖掉这一章的名字，途中改的名字
      屏幕上退回旧的），卡上照旧说「这一章正在拆分，等它存好再应用。」。~~老路在 `renameChapter` 里拦（`chapterShapedRefusal`）~~。节拍那两种拆 / 合
      不动章表，不拦（同老路）。改章名不在 `chaptersTouchedBy` 那张冻结表里（没有防抖、不会被整格覆盖），所以单拿出来问。
    */
    const proposal = proposalOf(itemId);
    const renaming = proposal?.kind === "chapter.rename" ? (proposal.payload as Record<string, unknown> | null)?.chapterId : undefined;
    if (typeof renaming === "string") {
      // 同下面 `firstFrozenRefusal`：跳过本趟 `run.frozen` 自己冻住的章（一起采纳里前一条后端删章 / 改正文刚冻住它，不是外部拆 / 合）。
      const shaped = chapterShapedRefusal(renaming, [], run.frozen);
      if (shaped !== undefined) return { sent: false, refusal: shaped };
    }
    /*
      挪章（第 5 批搬到了后端，单子 order-adopt-b5）：同上面改章名（fe-frozen2 B）——这一章自己或挪出去 / 挪进来的两卷里有章级拆 / 合在路上时不开，
      卡上照旧说「「雨夜」那一章正在拆分，等它存好再应用。」。~~老路在 `relocateChapter` 里拦（`chapterShapedRefusal`）~~。
      跳过本趟 `run.frozen` 自己冻住的章（否则同卷「删章 + 挪章」一起采纳时第 1 条刚冻住的被删章会误拦第 2 条挪章）。
    */
    if (proposal?.kind === "chapter.move") {
      const payload = proposal.payload as Record<string, unknown> | null;
      const moving = typeof payload?.chapterId === "string" ? payload.chapterId : undefined;
      if (moving !== undefined) {
        const current = chaptersRef.current.find((one) => one.id === moving);
        const dest = payload?.volumeId === null || typeof payload?.volumeId === "string" ? (payload.volumeId as string | null) : undefined;
        const vols: (string | null)[] = [];
        if (current !== undefined) vols.push(current.volumeId);
        if (dest !== undefined) vols.push(dest);
        const shaped = chapterShapedRefusal(moving, vols, run.frozen);
        if (shaped !== undefined) return { sent: false, refusal: shaped };
      }
    }
    /*
      拆章 / 合章（第 6 批，order-adopt-b6）：参与章或所在卷里已有别的章级拆 / 合在路上时不开（跳过本趟 `run.frozen` 自己冻住的章），
      避免同卷两笔章级结构改动并发重排兄弟顺序。
    */
    if (proposal?.kind === "chapter.split" || proposal?.kind === "chapter.merge") {
      const vols: (string | null)[] = [];
      for (const cid of chapters) {
        const current = chaptersRef.current.find((one) => one.id === cid);
        if (current !== undefined && !vols.includes(current.volumeId)) vols.push(current.volumeId);
      }
      const shaped = groupShapedRefusal(vols, run.frozen);
      if (shaped !== undefined) return { sent: false, refusal: shaped };
    }
    const frozen = firstFrozenRefusal(chapters.filter((id) => !run.frozen.has(id)));
    if (frozen !== undefined) return { sent: false, refusal: frozen };
    const settling = queue.settle();
    if (settling !== null && !(await settling)) return { sent: false, refusal: refuse(UNSETTLED_BEFORE_REMOTE, true) };
    const fresh = chapters.filter((id) => !run.frozen.has(id));
    // 落定之后、发之前那一拍作者在别处起了拆 / 合：照样不发。
    const late = firstFrozenRefusal(fresh);
    if (late !== undefined) return { sent: false, refusal: late };
    if (fresh.length > 0) {
      // 第 6 批（order-adopt-b6）冻结区分：章级拆/合 `chapterShaped=true`（拦同卷改章名/挪章），节拍级 `chapterShaped=false`（不误拦改章名/挪章），并保留清晰提示语。
      const [note, why, chapterShaped]: [string, string, boolean] =
        proposal?.kind === "chapter.split"
          ? ["正在拆这一章…", "这一章正在拆分", true]
          : proposal?.kind === "chapter.merge"
            ? ["正在合并这几章…", "这一章正在合并", true]
            : proposal?.kind === "beat.split"
              ? ["正在拆这个节拍…", "这一章里正在拆节拍", false]
              : proposal?.kind === "beat.merge"
                ? ["正在合并这几个节拍…", "这一章里正在合并节拍", false]
                : proposal?.kind?.startsWith("beat.")
                  ? ["正在应用…", "这一章正在应用一条提议", false]
                  : ["正在应用…", "这一章正在应用一条提议", true];
      freezeChapters(fresh, note, why, chapterShaped);
      fresh.forEach((id) => run.frozen.add(id));
    }
    const answered = await adoptOnBackend([itemId], { [itemId]: seen }, batch, run.batchId);
    if (!answered.ok) {
      // 发出去了、没回话（`sent: false` 而且不是被拒）：后端可能已经写了，`closeRemoteRun` 照样接一次书（`RemoteRun.lost`）。
      run.lost = true;
      return { sent: false, failure: answered.failure.detail };
    }
    if (answered.value.results.some((one) => one.outcome === "adopted")) run.adopted += 1;
    return { sent: true, response: answered.value };
  };

  /**
   * 这一趟走完（`RemoteRun`）：后端写成过、或者有一条回包丢了（`lost`），就接一次书（`landRemoteWork`），然后放开冻住的那几章。交回书接上了没有（没写成过、
   * 也没丢过回包算接上了）。
   */
  const closeRemoteRun = async (run: RemoteRun): Promise<boolean> => {
    try {
      return run.adopted === 0 && !run.lost ? true : await landRemoteWork("author", run.since);
    } finally {
      thawChapters([...run.frozen]);
      run.frozen.clear();
    }
  };

  /**
   * 撤回名单里的一条（第七节）：落定 → 冻住 `chapters`（撤回删节拍：节拍放回那一章；删章放回来的那一章本来不在屏幕上，不冻）→ `POST …/undo`（判、
   * 打「撤回变更前」的点、写回、回到待处理，一趟在后端做完）→ 撤回成了就接书 → 解冻。确认框（`UNDO_CONFIRM`）在调用方先问。
   */
  const undoRemote = async (
    itemId: string,
    chapters: readonly string[],
    confirmInverted?: readonly string[],
  ): Promise<RemoteUndoEnd> => {
    if (leaseRef.current === "elsewhere" || catchingUpRef.current) return { sent: false, refusal: refuse(BOOK_ELSEWHERE_DETAIL) };
    // 撤回成了它就读成待处理：不再叠成已采纳（`adoptedAhead`）。撤不成，读回来本来就是已采纳。
    setAdoptedAhead((held) => {
      if (!held.has(itemId)) return held;
      const next = new Set(held);
      next.delete(itemId);
      return next;
    });
    const frozen = firstFrozenRefusal(chapters);
    if (frozen !== undefined) return { sent: false, refusal: frozen };
    /*
      撤回改章名 / 挪章（第 3 / 5 批搬到了后端，CONTROL 11-27 提醒）：同上面 `adoptRemote`（fe-frozen2 B）——这一章自己，或者挪章撤回跨卷时的
      现所在卷 + 撤回目标卷里有章级拆 / 合在路上时不开（同老路 `relocateChapter` 传 `[chapter.volumeId, volumeId]`）。
    */
    const undoProposal = proposalOf(itemId);
    if (undoProposal?.kind === "chapter.rename") {
      const renaming = (undoProposal.payload as Record<string, unknown> | null)?.chapterId;
      if (typeof renaming === "string") {
        const shaped = chapterShapedRefusal(renaming);
        if (shaped !== undefined) return { sent: false, refusal: shaped };
      }
    } else if (undoProposal?.kind === "chapter.move") {
      const app = undoProposal.application as Record<string, unknown> | null | undefined;
      const payload = undoProposal.payload as Record<string, unknown> | null | undefined;
      const moving = typeof app?.chapterId === "string" ? app.chapterId : typeof payload?.chapterId === "string" ? payload.chapterId : undefined;
      if (moving !== undefined) {
        const current = chaptersRef.current.find((one) => one.id === moving);
        const before = app?.before as Record<string, unknown> | null | undefined;
        const backVol = before?.volumeId === null || typeof before?.volumeId === "string" ? (before.volumeId as string | null) : undefined;
        const vols: (string | null)[] = [];
        if (current !== undefined) vols.push(current.volumeId);
        if (backVol !== undefined) vols.push(backVol);
        const shaped = chapterShapedRefusal(moving, vols);
        if (shaped !== undefined) return { sent: false, refusal: shaped };
      }
    } else if (undoProposal?.kind === "chapter.split" || undoProposal?.kind === "chapter.merge") {
      const vols: (string | null)[] = [];
      for (const cid of chapters) {
        const current = chaptersRef.current.find((one) => one.id === cid);
        if (current !== undefined && !vols.includes(current.volumeId)) vols.push(current.volumeId);
      }
      const shaped = groupShapedRefusal(vols);
      if (shaped !== undefined) return { sent: false, refusal: shaped };
    }
    const settling = queue.settle();
    if (settling !== null && !(await settling)) return { sent: false, refusal: refuse(UNSETTLED_BEFORE_REMOTE, true) };
    const since = editMarks();
    const undoIsStructure =
      undoProposal?.kind === "chapter.split" ||
      undoProposal?.kind === "chapter.merge" ||
      undoProposal?.kind === "beat.split" ||
      undoProposal?.kind === "beat.merge";
    const undoChapterShaped = !(undoProposal?.kind?.startsWith("beat.") ?? false);
    freezeChapters(
      chapters,
      "正在撤回…",
      undoIsStructure ? "这一章正在撤回上一次拆分 / 合并" : "这一章正在撤回一条提议",
      undoChapterShaped,
    );
    try {
      const answered = await undoOnBackend(itemId, confirmInverted);
      if (!answered.ok) {
        /*
          发出去了、没回话（连不上、换网、不是 2xx）：后端可能已经撤回了。~~直接交回那一句~~——放回来的那一章 / 那一拍屏幕上要等下一次接书或刷新（单 23
          报告「留下的」第 2 条）。同「应用」回包丢了那一套（`RemoteRun.lost`）：照样接一次书，书和后端对得上（后端没动过的，三方合并认得出、是空跑）；
          卡那一层重读清单、照后端那一份说（`ChangeListPanel` 的 `undo`）。
        */
        await landRemoteWork("author", since);
        return { sent: false, failure: answered.failure.detail };
      }
      if (answered.value.outcome === "reverted") await landRemoteWork("author", since);
      return { sent: true, response: answered.value };
    } finally {
      thawChapters([...chapters]);
    }
  };

  /** 见 `Session.undoRemoteBatch`。 */
  const undoRemoteBatch = async (batchId: string): Promise<RemoteBatchUndoEnd> => {
    if (leaseRef.current === "elsewhere" || catchingUpRef.current) return { sent: false, refusal: refuse(BOOK_ELSEWHERE_DETAIL) };
    const settling = queue.settle();
    if (settling !== null && !(await settling)) return { sent: false, refusal: refuse(UNSETTLED_BEFORE_REMOTE, true) };
    const since = editMarks();
    const answered = await undoBatchOnBackend(batchId);
    if (!answered.ok) {
      // 发出去了、没回话：后端可能已经撤回了几条，照样接一次书（同 `undoRemote`）。
      await landRemoteWork("author", since);
      return { sent: false, failure: answered.failure.detail };
    }
    const undone = new Set(answered.value.undone);
    // 撤回了的读成待处理：不再叠成已采纳（`adoptedAhead`）。
    setAdoptedAhead((held) => {
      if (![...held].some((one) => undone.has(one))) return held;
      return new Set([...held].filter((one) => !undone.has(one)));
    });
    if (undone.size > 0) await landRemoteWork("author", since);
    return { sent: true, response: answered.value };
  };

  /** 见 `Session.dismissHeldRemoved`。 */
  const dismissHeldRemoved = (id: string) => setHeldRemoved((current) => current.filter((one) => one.id !== id));
  /** 见 `Session.dismissHeldGone`。 */
  const dismissHeldGone = (key: string) => setHeldGone((current) => current.filter((one) => one.key !== key));

  /**
   * 见 `Session.settleWrites`。顺手记下这一刻各章被动过几次：落定成了，这一刻之前的字就都在包里了——AI 那一路接书时拿它当「往返途中」的起点
   * （`landAiAdoptions`：发这一句话之前就是这一道）。
   */
  const settleWrites = (): Promise<boolean> | null => {
    const marks = editMarks();
    const settling = queue.settle();
    if (settling === null) {
      settledMarksRef.current = marks;
      return null;
    }
    return settling.then((ok) => {
      if (ok) settledMarksRef.current = marks;
      return ok;
    });
  };
  /** 见 `Session.landAiAdoptions`。全部 69 类收官（order-adopt-b6）后 AI 采纳一律在后端落盘，直接记成已采纳并接书。 */
  const landAiAdoptions = (itemIds: readonly string[]) => {
    if (itemIds.length === 0) return;
    // 先记成已采纳、再接书（`adoptedAhead`）：接书和清单重读之间那张卡不再读成待处理、对着新书判成「失败」。
    noteAdoptedAhead(itemIds);
    void landRemoteWork("ai", settledMarksRef.current);
  };

  /** 见 `Session.landAfterStop` / `StoppedLanding`。叫到的那一刻取最新那一次渲染的接书那只手（停下以后的那一下可能隔着几十秒才到）。 */
  const landAfterStop = (adopted: readonly string[], how: StoppedLanding): Promise<boolean> => {
    const needed = how.always || adopted.length > 0;
    if (!needed) return Promise.resolve(false);
    if (how.ahead) noteAdoptedAhead(adopted);
    return landRemoteWorkRef.current("ai", settledMarksRef.current).then((landed) => {
      setChangeDecisionCount((seen) => seen + 1);
      return landed;
    });
  };

  /*
    外面那一路采纳写了书（MCP 第一步 1b，单子第 1 条；设计 4.2 `book` 那一行，`remoteEvents.ts`）：外面的 AI 工具经 MCP 采纳、撤回，后台推一条 `book`（带写完
    那一刻的 revision），页面当场接书——同 AI 在网页那一路采纳以后那一下（`landAfterStop`：`landRemoteWork("ai", settledMarksRef)`，作者这期间打的字照旧护着、
    读回来比写入链见过的旧就再读）。**冻结不了**：这一次是外面发起的，页面事先不知道；作者正在打字的那一笔带着旧底稿去存，后台回 409，横条那两颗钮
    （BASECHECK）。比手上新的才接（页面自己写不发事件，不会自己接自己）；头一次连上、断线重连上、后台说漏得太多、页面切回前台：比一次 revision，变了就接。
    换过书的旧事件（代次对不上）不理。这一块自成一段，不碰写入链本身（CONTROL 11-26）。
  */
  const landAfterStopRef = useRef(landAfterStop);
  landAfterStopRef.current = landAfterStop;
  useEffect(() => {
    const behind = (generation: number, revision: number) => {
      const mine = packageGeneration();
      return (mine === null || generation === mine) && revision > revisionRef.current;
    };
    const land = () => void landAfterStopRef.current([], { always: true, ahead: false });
    return subscribeRemoteEvents((signal) => {
      if (signal.type === "event") {
        const { event } = signal;
        if (event.kind === "book" && behind(event.generation, event.revision ?? Number.POSITIVE_INFINITY)) land();
        return;
      }
      const ready = signal.type === "ready" ? signal.ready : signal.ready;
      if (ready !== undefined) {
        if (behind(ready.generation, ready.revision)) land();
        return;
      }
      void fetchWorkRevision().then((now) => {
        if (now !== null && behind(now.generation, now.revision)) land();
      });
    });
  }, []);

  /**
   * 一条目标上挂着的那条链（`LiveTarget.chain`，C1 1.2 / fe-tp-chain：挂在待定的新线 / 新节点上、排在待定的新时间点后面的那一条，链上
   * 前面那几条各一份目标）长什么样：哪几条、各自画什么。`noteLocated` 拿它比「链变没变」。
   *
   * 链是**底稿**那一类：前面那条一落下、书里有了它，面板重算出来的链就短一截（`planChains` 只认书里还没有的），这一条自己的画法却没变。
   * ~~只比 `sig` 和正文底稿~~：链不在 `paint` 里，计划、时间点那两族又没有正文底稿，前面那条应用之后队里这一条一直拿进队那一刻的旧链画
   * ——已经落下的线 / 节点 / 时间点当成待定再画一遍绿影，挂在真线底下又一份（作者 10-11：「从建线开始重新再显示一遍新增+现在已有的，
   * 导致重复两次」）。所以链变了照「底变了」悄悄换上（`retarget`），**不算**「这一处变了」，不闪。
   */
  const chainSigOf = (target: LiveTarget | null): string =>
    (target?.chain ?? []).map((step) => `${step.itemId}|${JSON.stringify(step.paint)}`).join("\n");

  /**
   * 面板报上来的一条待处理（`noteProposalLocated` 的本体）。外面那一层包着「目录变了就重数『待处理 N 条』」（live 面板，作者 2026-09-23
   * P4）：这里各支各自早早 `return`，重数不能散在每一支里。
   */
  const noteLocated = (
    itemId: string,
    target: LiveTarget | null,
    derivedFromItemId: string | null,
    rank: number,
    readAt: number,
    failed: boolean,
    face: LiveFace | undefined,
    round: string | undefined,
  ) => {
    /*
      面板每次重读都会把整批原样报一遍，所以这里比的是**那一份变没变**，不是「报过没有」。
      两样分开比：

      - **提议本身**（`sig`，判定层那一份画法）：变了是「这一处变了」——流过来的那一条合到
        原来那一处上、正亮着就闪一下；
      - **底稿**（`shot.chapterText`）：画法没变、底变了，是作品在它底下变了（同一章里另一条
        刚被应用，而它的位置没挪）。这时悄悄换成新底（`retarget`），**不算**「这一处变了」。
        ~~只比 `sig`，一样就原样返回~~——那样它一直拿应用之前的旧快照拼，屏幕上把刚应用
        的那一截画成「要撤回」（CONTROL 2026-09-23 D）。
      - **链**（`target.chain`，见 `chainSigOf`）：也是底稿那一类，同上悄悄换上。
    */
    const had = liveCardsRef.current.get(itemId);
    /*
      **比已经记着的那一份旧的清单，报什么都不认。** 每张卡底下各挂一个面板、各读各的清单：
      一张卡在侧栏上被采纳，只有它自己那个面板先重读；别的面板手里还是旧清单，作品一变
      （那一条的改动写进了正文）就照旧清单再报一遍「它待处理」——这一份要是照收，刚处理的
      那一条就在目录里复活了，下一次进入预览它又回到队列里。

      ~~记过结论的，再报「待处理」一律当旧消息~~——那一版的前提是「后端的状态只会从待处理
      走向有结论，今天没有一条路会退回待处理」。**作者 2026-09-23：「撤销后可以再应用」**：
      撤回 = 回到采纳之前，后端把它（连同被它顶掉的同组 / 上下版）放回 `pending`。从此
      「有结论之后又报待处理」有两种：旧清单的旧消息，和真的回到了待处理。分这两种只能看
      **清单是哪一次读的**（`readAt`，发请求那一刻取的全局序号），不能看报的是什么。
    */
    if (had !== undefined && readAt < had.readAt) return;
    /*
      **正在落定的那一条报「定位不住」不认**：采纳时正文先写进去、状态后记，这一拍各个面板对着新正文重判它，判成「找不到」（它要改的
      那句已经被它自己换掉了）。照收的话 live 那一队把它当成预览中途变得用不上的那一条：胶囊变灰、说「失败」、按钮全没——正好是作者
      按下 ✓ 等它落定、该看见转圈的那一段（作者 2026-09-28：「点击审批按钮应用时，应该有加载动画」）。
      「正在落定」是做这件事的那个面板自己报上来的（`noteLiveSettling`，开始 / 结束各一次）；每张卡、兜底那一份各有一个面板、各自报
      整份清单，只在做事的那个面板里跳过挡不住别的面板，所以挡在这里。~~看登记表里那一条的入口（`working`）~~：登记每渲染一次卸了
      再挂，别的面板报「定位不住」的那一拍常常正落在卸和挂之间，登记表里只剩兜底那一份，读不到。它落定之后照「已采纳」报
      （`noteProposalSettled`）；没落成的，那个面板报「结束」，下一次重读照常报。
    */
    if ((failed || target === null) && liveSettlingRef.current.has(itemId)) return;
    const reopened = had !== undefined && had.outcome !== null;
    const sig =
      target === null ? "-" : `${target.kind}|${JSON.stringify(target.paint)}`;
    const shot = target === null ? null : shotOf(target);
    liveCardsRef.current.set(itemId, {
      shot,
      sig,
      derivedFrom: derivedFromItemId,
      rank,
      outcome: null,
      readAt,
      failed,
      face: face ?? had?.face ?? null,
      round: round ?? had?.round ?? null,
    });
    const state = liveRef.current;
    const queued = state.queue.some((one) => one.versions.includes(itemId));
    /*
      失败的、定位不住的都不接进这一次的队列（不在队列里就到此为止）；**已经在里面的**走下面那几支，照原位换画法——预览中途变得定位
      不住的那一条（作品在它底下变了）留在原位、落点换成 `null`，胶囊上说「失败」（`liveNote`，作者 2026-09-24 P6）。
    */
    if ((failed || shot === null) && !queued) return;
    if (queued && reopened) {
      /*
        **撤回之后它回到待处理，留在原位**（作者 2026-09-23：「撤销后可以再应用」）：光标不动、
        不往下跳，只把结论清掉、按待处理的样子重新画（`decided` 带 `null`）。那一处画的是
        另一版时不动它——这一版回到待处理不该改掉那一处正画着的那一版。
      */
      const slot = state.queue.find((one) => one.versions.includes(itemId));
      if (slot?.itemId === itemId) {
        runLive({ kind: "decided", itemId, outcome: null, target: shot, now: Date.now() });
      }
      return;
    }
    if (queued) {
      if (had === undefined || had.sig !== sig) {
        if (liveArrivedRef.current.has(itemId)) {
          runLive({
            kind: "proposed",
            itemId,
            target: shot,
            derivedFrom: derivedFromItemId,
            rank,
            now: Date.now(),
          });
        } else {
          runLive({ kind: "retarget", itemId, target: shot });
        }
        return;
      }
      if (
        had.shot?.chapterText !== shot?.chapterText ||
        chainSigOf(had.shot?.target ?? null) !== chainSigOf(shot?.target ?? null)
      ) {
        runLive({ kind: "retarget", itemId, target: shot });
      }
      return;
    }
    if (had !== undefined && had.outcome === null && had.sig === sig) return;
    if (liveArrivedRef.current.has(itemId)) {
      liveFiredRef.current.delete(itemId);
      fireReadyProposal(itemId);
      return;
    }
    /*
      **撤销之后回到待处理、而它已经被重算拿掉了**（更早一轮的、或者作废了的，作者 2026-10-12）：交给外面紧跟着的那一次重算放回去
      （`recountLive`）。不在这里照「晚到的一条」插：它同一处的另一版可能还在队里（采纳了第 2 版、第 1 版作废拿掉，撤销第 2 版两版都回来），
      重算认得出同一处、并进那一格的花名册；这里插就是另占一格，胶囊上同一处数成两处。
    */
    if (reopened) return;
    /*
      **预览开着时晚一步读回来的待处理，接进这一次的队列**：面板分批读、重读都会晚到，不接
      的话作者进来那一刻面板只读回了一半，总数就少了后一半。预览没开就只记在目录里——首次
      打开一条对话不被历史提议拽着走（CONTROL 2026-09-23 第 5 条）。
    */
    if (state.open) {
      const seeded = seedOf(itemId);
      if (seeded !== null) runLive({ kind: "restored", items: [seeded], now: Date.now() });
    }
  };

  /** 面板报上来的一条有了结论的（`noteProposalSettled` 的本体），同上。 */
  const noteSettled = (
    itemId: string,
    outcome: LiveOutcome,
    applied: LiveApplied | null,
    rank: number,
    readAt: number,
    face: LiveFace | undefined,
    round: string | undefined,
  ) => {
    /*
      **有结论的那一条留在目录里**，记着它现在是哪一档、怎么画、是哪一轮的。~~（作者 2026-09-23：「完成的卡片不自动从队列中去除」）~~
      ——10-12 起队列里留不留由重算定（`recountLive`，它要的就是目录里这一份）。~~结论一落就从目录里删掉，重开时不复活~~——「不复活」
      今天由「进入预览只收待处理的」守着（`enterPreview`），不靠删。

      在这一次的队列里就先原位换画法（已应用、对得上的画淡一档，别的不画、胶囊上说一句），拿不拿掉归紧跟着的那一次重算。
    */
    const had = liveCardsRef.current.get(itemId);
    // 旧清单报的结论同样不认：撤回之后它已经回到待处理，还拿着「已采纳」那一份的面板不许把它按回去。
    if (had !== undefined && readAt < had.readAt) return;
    const shot: LiveShot | null =
      applied === null ? null : { target: applied.target, chapterText: applied.chapterText };
    const sig = applied === null ? "-" : JSON.stringify(applied.target.paint);
    if (
      had !== undefined &&
      had.outcome === outcome &&
      had.sig === sig &&
      (had.shot?.chapterText ?? null) === (shot?.chapterText ?? null)
    ) {
      had.readAt = readAt;
      if (face !== undefined) had.face = face;
      if (round !== undefined) had.round = round;
      return;
    }
    liveCardsRef.current.set(itemId, {
      shot,
      sig,
      derivedFrom: had?.derivedFrom ?? null,
      rank,
      outcome,
      readAt,
      // 有了结论就不再是「用不上的待处理」。
      failed: false,
      face: face ?? had?.face ?? null,
      round: round ?? had?.round ?? null,
    });
    liveArrivedRef.current.delete(itemId);
    if (liveRef.current.queue.some((one) => one.versions.includes(itemId))) {
      runLive({ kind: "decided", itemId, outcome, target: shot, now: Date.now() });
    }
  };

  navNowRef.current = {
    surface,
    page,
    chapterId,
    paragraph,
    beatId,
    planPane,
    lineId: pickedLineId,
    nodeId,
    planFocusId,
    timelineNodeOverride,
    worldPane,
    settingView,
    conceptId,
    relationId,
    cardCategoryId,
    worldTimeOverride,
    materialId,
    settingsCategory,
  };
  const value = useMemo<Session>(
    () => ({
      surface,
      page,
      setPage,
      resumePage,
      captureNav,
      applyNav,
      settingsRequest,
      chapterId,
      beatId,
      writingTarget,
      changePreview,
      pendingAsk,
      sentContext,
      noteContextSent: (threadId, chapterId, entries) =>
        setSentContext((was) => ({ ...was, [threadId]: { chapterId, entries } })),
      collabActivity,
      changeDecisionCount,
      cardOrder,
      noteCardOrder,
      threadPin,
      collabRevealToken,
      selectionRequest,
      selection,
      setSelection,
      paragraph,
      planPane,
      lineId,
      nodeId,
      worldPane,
      settingView,
      setSettingView,
      relationId,
      setRelationId: openRelation,
      cardCategoryId,
      setCardCategoryId,
      conceptId,
      materialId,
      worldTimeId,
      timeOverride,
      contextOverrides,
      contextAdditions,
      versionsOpen,
      searchOpen,
      drafts,
      heldDrafts,
      conflicts,
      keepMine: queue.keepMine,
      takeLatest: queue.takeLatest,
      heldRemoved,
      dismissHeldRemoved,
      heldGone,
      dismissHeldGone,
      frozenChapters,
      workGeneration,
      outlineTarget,
      // 看历史修改时（已采纳的卡 ↗，fix1）各页照内存里撤掉之后那一份画；真的那一份是 `bookWork`。
      planWork: shownWork,
      bookWork: planWork,
      nowTimeId,
      planFocusId,
      beatsByChapter,
      // 界面上换页（顶部导航、页面里的跨页跳转）。~~作者自己换页算接手本轮（`authorTurn`）~~：10-15 起 live 不拽人，不用问。
      setSurface,
      /*
        章树点一章、段落链接、跳到正文那一处、「去故事计划里改纲目」、浮窗卡「在主界面打开 ↗」。~~先报一声「这一下是要开那一页」（`tabs/lastGesture.ts`：那一页已经开着就弹
        小列表，作者 11-19 D 第 2 条）~~——作者 11-21 拆了那张小列表（单子 order-copies-active「补 2」）：开着就由标签页那一层直接摆到最前。
      */
      setChapterId: (id) => {
        goToChapter(id);
      },
      manuscriptJump,
      jumpToParagraphs: (targetChapterId, from, to) => {
        jumpToParagraphs(targetChapterId, from, to);
      },
      setBeatId,
      openWritingAt: (point) => {
        goToChapter(point.chapterId);
        setBeatId(null);
        setParagraph(null);
        setWritingTarget({
          ...point,
          requestId: ++writingTargetSequenceRef.current,
        });
        setSurface("write");
      },
      clearWritingTarget: () => setWritingTarget(null),
      /**
       * 顺序照 `openWritingAt`：先把落地的那一格摆好，再置一次性的请求，最后换页。
       * 那一格是新挂上来的，`outlineTarget` 已经在，它挂上来就能吃掉这一号。
       */
      openOutlineAt: (target) => {
        openOutline(target);
      },
      clearOutlineTarget: () => setOutlineTarget(null),
      revealCard: (card) => {
        const where = cardReveal(planWork, card);
        if (where === null) return;
        // 浮窗卡上的「在主界面打开 ↗」：借的是 live 落点那一条去法（`landAt`）。~~在 `landAt` 之前问 `authorTurn`~~（10-15 拿掉了）。
        if (where.to === "outline") openOutline({ scope: where.scope, id: where.id });
        else landAt(where.place);
      },
      openNote: (noteId) => {
        if (!notesRef.current.some((note) => note.id === noteId)) return;
        landAt({ page: "notes", noteId, folderId: null });
      },
      setOutlineText,
      flushOutlineWrites: queue.flush,
      /**
       * 点变更清单里的一条 → 它改完的样子加载到正文上。
       *
       * **这几步的顺序不许换：**
       *
       * 1. 已经亮着的那一条再点一下就是退出——亮着的那一行本身就是最顺手的开关。
       * 2. `queue.flush()`：作者刚敲的那几个字还压在 300 毫秒的防抖里
       *    （`writeManuscript`）。屏幕上不会丢——`setDraftText` 是同步改内存的——但
       *    那一笔还没发出去，而下一步可能就要离开这一章了。离开一章是一次提交，不是
       *    「等计时器想起来」。同章那条路也照发：作者接下来要盯着预览看，没有理由让
       *    最后一句话在计时器里多待一会儿。
       * 3. 不在当前章就先跳过去。换章要连带把段落和节拍清掉，不然新章的正文配着旧章
       *    的光标位置。（`goToChapter` 自己也会 flush 一次，那是它的事；第 2 步管的是
       *    不换章的那一条路。）**同章不清**：`beatId` 一个字不动，退出预览之后节拍
       *    模式原样回来，作者的选择不该被另一个功能顺手清掉。
       * 4. 最后才置预览状态：前几步都可能触发重渲染，预览得压在最上面。
       * 5. 切到创作页。**这一句就是「跨页面落点」**：这一条改完的样子在正文上，作者
       *    得被带到有正文的那一页去。上一版写的是「清单三个页面都挂得住，从计划页或
       *    世界观页点开的那一条要被带过去」；右栏那一格 2026-09-09 撤了之后，这里有一阵
       *    写着「入口只剩创作页那张提议卡，今天每次都是空操作」——**那句话当天就作废
       *    了**：提议卡长在「协作」里，「协作」这一天上了三页，从故事计划页 / 世界观页
       *    点这一条是真的要换页。原来那条裁决说的事一字未改，只是「清单三个页面都挂」
       *    换成了「提议卡三个页面都长」。
       */
      toggleChangePreview: (target) => {
        /*
          再点一下亮着的那一条就是熄掉。**只认 itemId**：上一版还要 `chapterId` 也相等，
          因为那时手上只有正文那两类、每一条都带着一章；L4 起十二类结构提议里有好几类
          根本不带章（改名不必选中某一章、新添一章那一章还不存在），再比章号就是拿一个
          不存在的值去比，熄不掉。
        */
        if (liveShowing(liveRef.current)?.itemId === target.itemId) {
          // ~~作者自己熄的：生成中算他接手本轮（`card: true`，作者 2026-10-14）~~——10-15 起没有轮播可停。
          runLive({ kind: "dismiss" });
          // 熄掉 = 回到 ↗ 之前那一处（作者 10-29：「这样退出之后又回到正常正文或者之前的界面」）。
          goBack(takeReturn());
          return;
        }
        noteReturn();
        /*
          第 2、3、5 步（冲刷、跳章、切到创作页）现在由 `reveal` 那个效果做——同一条路
          L10 那边 AI 自己推过来的提议也要走，两处各做一遍就是两份「跳到哪」。次序在
          `runLive` 里原样照抄。
        */
        /*
          名次从 `liveCardsRef` 里取——面板报落点那一遍已经带上来了。
          **取不到就先摆队尾**（`LIVE_RANK_UNKNOWN`）。~~作者点的是清单上的一条，面板必然报过它；真取不到说明它压根不在那一份次序里~~：
          开页、换对话之后马上点，卡画出来了、面板还没报（那份目录刚清空），这时就取不到。面板报上来以后由重算补上名次、挪回原位
          （`liveMode.ts` 的 `fillRanks`）。
        */
        /*
          **live 开着时，点一张卡就等于进入预览**（作者 2026-09-22：「当点击卡片时应该再次自动
          进入 live mode 模式」）：预览没开（退出过、或者首次打开还没算过队列）就先算这一次的
          队列——这条对话全部的待处理——再落在所点那一条上，i/N 里的 N 是全部。

          ~~只在「退出过」之后才补齐~~（Codex 的写法，`!active || reopened`）：首次打开一条
          对话时预览本来就开着，那一支走不进去，作者点第二张卡看到的就是 1/1——作者 09-22
          连着报了三次的「每点一个卡片才把这个卡片加到显示列表中」。

          预览已经开着就不重新进入：~~这一次的队列不变（「在当前次的队列中显示的卡片不变」）~~——作者 2026-10-12 起队列随时重算
          （`recountLive`），点一张卡不另算一次。
        */
        const state = liveRef.current;
        if (!state.active || !state.open) enterPreview("author");
        runLive({
          kind: "picked",
          itemId: target.itemId,
          target: shotOf(target),
          rank: liveCardsRef.current.get(target.itemId)?.rank ?? LIVE_RANK_UNKNOWN,
          now: Date.now(),
        });
      },
      /*
        横幅上那颗「退出预览」= **离开**：和胶囊上的「退出」同一件事，下一次进来重新算队列。
        ~~它只收光标（`dismiss`）~~——那时离开和「这一处不看了」不分。
      */
      clearChangePreview: () => {
        // 退出 live 回到 ↗ 之前那一处（作者 10-29）。先取走：`exit` 那一下会把没取走的清掉。
        const back = takeReturn();
        runLive({ kind: "exit", now: Date.now() });
        goBack(back);
      },
      recallChange: ({ itemId, outcome, then }) => {
        // 正看着的就是它：再点一下熄掉，回到 ↗ 之前那一处（同 `toggleChangePreview` 头一支）。
        if (liveRef.current.historic?.itemId === itemId) {
          runLive({ kind: "dismiss" });
          goBack(takeReturn());
          return;
        }
        noteReturn();
        // 同点一张待处理的卡：live 没开（退出过、或者还没算过这一次的队列）就先开起来、算好队列，熄掉以后胶囊照常是这条对话的待处理。
        const state = liveRef.current;
        if (!state.active || !state.open) enterPreview("author");
        setRecalledMoved({ itemId, moved: then.moved });
        setRecalledWork(then.work === undefined ? null : { itemId, work: then.work });
        runLive({
          kind: "recalled",
          itemId,
          target: { target: then.target, chapterText: then.chapterText },
          outcome,
          now: Date.now(),
        });
      },
      liveRecalled:
        live.historic === null
          ? null
          : {
              itemId: live.historic.itemId,
              outcome: live.historic.outcome,
              moved: recalledMoved?.itemId === live.historic.itemId && recalledMoved.moved,
            },
      registerManuscriptScroll: (read) => {
        manuscriptScrollRef.current = read;
      },
      manuscriptRestore,
      releasePreview: () => {
        // live 预览开着：处理过的怎么画、留不留由 `noteProposalSettled` 和紧跟着的重算交代（作者 2026-10-12）；这里不动。
        if (liveRef.current.open) return;
        runLive({ kind: "dismiss" });
      },
      registerLiveDeck,
      liveDeck,
      liveDeckFor: (itemId) => {
        const shown = liveDeckOf(itemId)?.handle ?? null;
        return shown === null ? null : wrapLiveDeck(shown);
      },
      liveCursorItemId: live.active ? liveCursorId : null,
      liveTarget,
      liveLayers,
      liveActive: live.active,
      liveOutlineOverview,
      noteLiveOutlineOverview: () => setLiveOutlineOverview(true),
      liveLocked: liveIsLocked(live) && !formalNow,
      writeLocked: (liveIsLocked(live) && !formalNow) || readOnlyHere,
      typingLock,
      liveFormalPlace: formalNow && liveFormal !== null ? liveFormal.place : null,
      formalLanding,
      liveNav,
      liveFollow,
      liveReveal,
      liveCardDecided,
      liveCardTogether,
      decideForAuto,
      aiAdopting: aiAdoptingCount > 0,
      liveStep: (delta) => runLiveFollowing({ kind: "stepped", delta, now: Date.now() }),
      liveJump: (index) => {
        const state = liveRef.current;
        if (index === state.showing || index < 0 || index >= state.queue.length) return;
        runLiveFollowing({ kind: "stepped", delta: index - state.showing, now: Date.now() });
      },
      livePending,
      liveOverview,
      liveEnteredBy,
      liveOrdinals,
      noteRoundOrdinals,
      liveEnter: (itemId) => {
        const state = liveRef.current;
        if (!state.active || !state.open) enterPreview("author");
        // 落在第一处上：从光标现在的位置走到第 0 格（刚进来是 -1，走一步），~~同设置里重新打开那一处~~（那一处 10-15 随开关拿掉了）。
        // 给了一条（弹出栏那一行的「预览」）：落在它那一格（一家几版并在一格里）。
        const entered = liveRef.current;
        if (entered.queue.length > 0) {
          const at = itemId === undefined ? -1 : entered.queue.findIndex((slot) => slot.itemId === itemId || slot.versions.includes(itemId));
          runLiveFollowing({ kind: "stepped", delta: Math.max(at, 0) - entered.showing, now: Date.now() });
        }
      },
      liveProgress: liveProgressShown,
      liveVersions: liveVersionNav,
      /*
        落点从 `liveCardsRef` 里取——那是面板逐条报上来的同一份，`picked` 要的
        `target` 就是它。**不在这里重算一遍**：重算就是第二份 `shotOf`，同一条提议
        在「点卡」和「切版本」两条路上会算出两份落点。

        取不到就什么都不做（那一版还没被面板报上来）：宁可这一下没反应，也不要送一个
        `null` 进去——`picked` 的 `null` 那一支是「定位不住」，会把这一版记进
        `unlocatable`，而它只是还没读回来。
      */
      liveVersionPick: (itemId) => {
        // 胶囊上换版本，卡组跟着翻（单子第 6 条：和卡上同一份状态）。
        const root = versionRootOfRef.current.get(itemId);
        if (root !== undefined) setVersionShown((was) => (was[root] === itemId ? was : { ...was, [root]: itemId }));
        const located = liveCardsRef.current.get(itemId);
        if (located === undefined || located.shot === null || located.outcome !== null) return;
        // 同「点侧栏那张卡」那一步（`picked`），但这一下协作历史要跟过去（作者 2026-10-11「在胶囊上切换版本时」）——点卡那一路不跟。
        runLiveFollowing({
          kind: "picked",
          itemId,
          target: located.shot,
          rank: located.rank,
          now: Date.now(),
        });
      },
      /**
       * 胶囊上那颗「退出」。**只结束这一次预览**，不写设置——~~退出 = 关掉全局开关，
       * 所以还要落盘一条 `liveModeEnabled: false`~~（2026-09-14 定稿；作者 09-22 推翻：「点击
       * 胶囊中退出 live mode 指的是退出预览模式，设置中不要取消勾选开启 live mode」）。
       *
       * 之后点任意一张卡重新进入（`toggleChangePreview`），不靠这里留什么记号。
       */
      liveExit: () => {
        setLiveBatchNote(null);
        setLiveApplying(null);
        // 退出 live：live 打开的「项目设置」框跟着收掉（框是为那一处开的；CONTROL 10-15 交 fe 定，报告写了）。作者自己开的那一份不动。
        setSettingsCategory(null);
        // 回到 ↗ 之前那一处（作者 10-29：「这样退出之后又回到正常正文或者之前的界面」；那一处要是开着设置框，照原样开回来）。先取走：`exit` 会把没取走的清掉。
        const back = takeReturn();
        runLive({ kind: "exit", now: Date.now() });
        goBack(back);
      },
      liveApplying,
      liveBatchNote,
      setLiveBatchNote,
      noteLiveSettling: (itemId, kind) => {
        if (kind === null) liveSettlingRef.current.delete(itemId);
        else liveSettlingRef.current.set(itemId, kind);
      },
      /**
       * 「使用新版重做」拟好的那句话，交到创作页的「协作」那一段去。
       *
       * **这条路和 `toggleChangePreview` 是一对**，而这一对上一版都写着「今天是空操作」：
       * 当时的理由是「清单三个页面都挂，而它的两个出口落点都只在创作页上」，撤掉清单
       * 之后有一阵改成了「按钮只剩创作页那一张卡，`setSurface` 每次都落在自己这一页」。
       * **后面这句是错的，2026-09-09 当天就作废了**：提议卡长在「协作」里，而「协作」
       * 这一天上了三页——作者在故事计划页 / 世界观页点这颗按钮，`setSurface("write")`
       * 是一次真的换页。两条路的落点都仍然只在创作页（一个是正文，一个是对话），所以
       * 这一句不但不是空操作，还是这条路唯一把人送到出口的那一下。
       *
       * 次序照 `openWritingAt`：先置一次性的请求，最后换页。这个次序在这里是承重的——
       * `Workbench` 那个三元换页时把整页卸掉重挂，创作页那一栏是新的，先置好话，等它挂
       * 上来自己去读。
       *
       * **这一层不判「话该不该发」**：脉络对不对得上由收话那一头认（`CollabThread`
       * 比 `pendingAsk.threadId` 和自己的 `threadId`），对不上就留着不发，等作者切回
       * 那一章。这里只负责把话和它是对着哪根脉络拟的一起交过去。
       */
      askAgainAt: (target, opts) => {
        const requestId = ++pendingAskSequenceRef.current;
        askForRef.current.set(requestId, target.derivedFromItemId);
        setPendingAsk({ ...target, requestId });
        // 继续抽卡：卡组马上多一页「正在生成」（单子第 4 条）。别的路拟的话（使用新版重做、方向）没有这一页。
        const from = target.derivedFromItemId;
        if (from !== null) {
          setVersionDrawings((was) => ({
            ...was,
            [from]: {
              requestId,
              from,
              said: saidOf(target.text),
              state: "running",
              why: null,
              knownIds: opts?.knownVersionIds ?? was[from]?.knownIds ?? [from],
              target,
            },
          }));
        }
        // 拟好的话要送进对话，「协作」折着就摊开（从前这一下由 `useCollabReveal` 从
        // `pendingAsk.requestId` 派生；2026-09-12 底栏发送也要摊开，两条路并成一个计数）。
        setCollabRevealToken((seen) => seen + 1);
        setSurface("write");
      },
      clearPendingAsk: () => setPendingAsk(null),
      versionShown,
      showVersion: (rootId, itemId) => {
        setVersionShown((was) => (was[rootId] === itemId ? was : { ...was, [rootId]: itemId }));
        // live 正画着这一家（那一处的几版里有它）、它还待处理：换成画它。同胶囊上换版本那一下（`picked`），只是侧栏不跟着滚——作者就在卡上。
        const slot = liveRef.current.queue.find((one) => one.versions.includes(itemId));
        const located = liveCardsRef.current.get(itemId);
        if (slot === undefined || slot.itemId === itemId || located === undefined || located.shot === null || located.outcome !== null) return;
        runLive({ kind: "picked", itemId, target: located.shot, rank: located.rank, now: Date.now() });
      },
      noteVersionFamily: (rootId, memberIds) => {
        let changed = false;
        for (const memberId of memberIds) {
          if (versionRootOfRef.current.get(memberId) === rootId) continue;
          versionRootOfRef.current.set(memberId, rootId);
          changed = true;
        }
        // 「待处理 N 条」按家数（单子第 6 条）：认得出新的一家，重数一遍。
        if (changed) recountLivePending();
      },
      versionDrawings,
      dropVersionDrawing: (derivedFromItemId) =>
        setVersionDrawings((was) => {
          if (!(derivedFromItemId in was)) return was;
          const { [derivedFromItemId]: _gone, ...rest } = was;
          return rest;
        }),
      redrawVersion: (derivedFromItemId) => {
        const drawing = versionDrawings[derivedFromItemId];
        if (drawing === undefined) return;
        value.askAgainAt(drawing.target, { knownVersionIds: drawing.knownIds });
      },
      // 读的是 ref 当下那一份（面板每次重读都会报一遍），不进 memo 的依赖。
      proposalTitle: (itemId) => liveCardsRef.current.get(itemId)?.face?.title ?? null,
      waitForAsk: (derivedFromItemId) =>
        new Promise<AskOutcome>((resolve) => {
          askWaitersRef.current.set(derivedFromItemId, [
            ...(askWaitersRef.current.get(derivedFromItemId) ?? []),
            resolve,
          ]);
        }),
      notePendingAskRetry: (requestId) => {
        setVersionDrawings((was) => {
          const hit = Object.values(was).find((drawing) => drawing.requestId === requestId);
          if (hit === undefined) return was;
          // 结局报回来时还认得是哪一条（`notePendingAskDone` 那一下删了这一号）。
          askForRef.current.set(requestId, hit.from);
          return { ...was, [hit.from]: { ...hit, state: "running", why: null } };
        });
      },
      notePendingAskDone: (requestId, outcome) => {
        setVersionDrawings((was) => {
          const hit = Object.values(was).find((drawing) => drawing.requestId === requestId);
          if (hit === undefined) return was;
          return { ...was, [hit.from]: { ...hit, state: outcome.ok ? "done" : "failed", why: outcome.ok ? null : outcome.why } };
        });
        const itemId = askForRef.current.get(requestId) ?? null;
        askForRef.current.delete(requestId);
        if (itemId === null) return;
        const [first, ...rest] = askWaitersRef.current.get(itemId) ?? [];
        if (rest.length === 0) askWaitersRef.current.delete(itemId);
        else askWaitersRef.current.set(itemId, rest);
        first?.(outcome);
      },
      noteCollabActivity: () => setCollabActivity((seen) => seen + 1),
      forgetProposals: (itemIds) => {
        if (itemIds.length === 0) return;
        const gone = new Set(itemIds);
        const queued = liveRef.current.queue.some((one) => one.versions.some((version) => gone.has(version)));
        for (const itemId of gone) {
          liveCardsRef.current.delete(itemId);
          lastReportedList.current = null;
          liveArrivedRef.current.delete(itemId);
          liveFiredRef.current.delete(itemId);
          liveSettlingRef.current.delete(itemId);
        }
        // 正在预览、队列里有这几条：收掉这一次预览（重新进入时按剩下的那几条排）。不收的话胶囊还停在一条已经不存在的提议上。
        if (queued) {
          setLiveBatchNote(null);
          setLiveApplying(null);
          runLive({ kind: "exit", now: Date.now() });
        }
        recountLivePending();
      },
      noteProposalArrived: (itemId) => {
        if (liveArrivedRef.current.has(itemId)) return;
        liveArrivedRef.current.add(itemId);
        fireReadyProposal(itemId);
      },
      reportProposalList: (snapshot, report) => {
        if (lastReportedList.current === snapshot) return;
        reportingList.current = true;
        try {
          report();
          lastReportedList.current = snapshot;
        } finally {
          reportingList.current = false;
          recountLivePending();
          recountLive();
        }
      },
      noteProposalLocated: (itemId, target, derivedFromItemId, rank, readAt, failed = false, face, round) => {
        // 下面几支各自早早 `return`；不管走哪一支，目录变了就重数一遍「待处理 N 条」（live 面板）、重算一遍队列（作者 2026-10-12）。
        try {
          noteLocated(itemId, target, derivedFromItemId, rank, readAt, failed, face, round);
        } finally {
          if (!reportingList.current) {
            recountLivePending();
            recountLive();
          }
        }
      },
      noteProposalSettled: (itemId, outcome, applied, rank, readAt, face, round) => {
        try {
          noteSettled(itemId, outcome, applied, rank, readAt, face, round);
        } finally {
          if (!reportingList.current) recountLivePending();
        }
        // 作者在 live 里批阅的那一条落定了（队列里那一格记成了那个结论）：跳下一条待处理的，一条都不剩才停下（`afterDecision`）。
        const want = liveAfterRef.current;
        if (
          want !== null &&
          want.itemId === itemId &&
          liveRef.current.queue.find((one) => one.itemId === itemId)?.outcome === want.outcome
        ) {
          landAfterDecision(want);
        }
        /*
          **跳完再重算**（作者 2026-10-12）。先重算的话，它是更早一轮的那一条时当场被拿掉、光标落到后面那一格——`landAfterDecision` 看见
          光标换了，当成「作者按完走开了」不跳；跳完再算，光标已经停在下一条待处理的上，拿掉的那一格不碍事。
        */
        if (!reportingList.current) recountLive();
      },
      noteLatestRound: (threadId, roundId) => {
        if (liveLatestRoundRef.current.get(threadId) === roundId) return;
        liveLatestRoundRef.current.set(threadId, roundId);
        // 换了「最近一轮」：上一轮处理过的这时拿掉（CONTROL 2026-10-12：「新的一轮开始」）。不是正看着的这条对话就只记下。
        if (threadId === liveThreadRef.current) recountLive();
      },
      // ~~noteRoundStart~~：10-15 拿掉了（见 `Session.noteRoundEnd` 上面那一段）。
      // 一轮结束：重算一遍队列（作者 2026-10-12）。~~等这一轮流过来的都读到再送 `roundEnd`、跳回第一条待处理的~~——作者 10-15：「live mode不自动跳转」。
      noteRoundEnd: recountLive,
      noteChangeDecision: () => setChangeDecisionCount((seen) => seen + 1),
      requestSelection,
      pinThread,
      pinThreadIfUnpinned,
      draftThread,
      setDraftThread,
      setDraftThreadIfAbsent,
      requestCollabReveal,
      setParagraph,
      // 分页签、页面里的跨页跳转。~~换到另一格算作者自己换页（`authorTurn`）~~（10-15 拿掉了）。
      setPlanPane,
      setLineId,
      setNodeId,
      setWorldPane,
      setConceptId: openConcept,
      setMaterialId: openMaterial,
      setWorldTimeId,
      setTimeOverride,
      setContextIncluded: (id, included) =>
        setContextOverrides((held) => ({
          ...held,
          [id]: { ...held[id], included },
        })),
      setContextNote: (id, note) =>
        setContextOverrides((held) => ({
          ...held,
          [id]: { ...held[id], note },
        })),
      setContextMoments: (id, moments) =>
        setContextOverrides((held) => ({
          ...held,
          [id]: { ...held[id], moments },
        })),
      clearContextMoments: (id) =>
        setContextOverrides((held) => {
          const { moments: _dropped, ...rest } = held[id] ?? {};
          return Object.keys(rest).length === 0
            ? withoutKey(held, id)
            : { ...held, [id]: rest };
        }),
      addContextEntry: (entry, seed) => {
        setContextAdditions((held) =>
          held.some((item) => item.id === entry.id) ? held : [...held, entry],
        );
        if (seed !== undefined)
          setContextOverrides((held) => ({
            ...held,
            [entry.id]: { ...held[entry.id], ...seed },
          }));
      },
      removeContextEntry: (id) => {
        setContextAdditions((held) => held.filter((item) => item.id !== id));
        setContextOverrides((held) => withoutKey(held, id));
      },
      resetContext: () => {
        setContextOverrides({});
        setContextAdditions([]);
      },
      setVersionsOpen,
      settingsCategory,
      openSettingsAt: (category: SettingsCategoryId, landing?: SettingsLanding) => setSettingsCategory(category, landing ?? null),
      closeSettings: () => setSettingsCategory(null),
      setSearchOpen,
      setPlanFocus: setPlanFocusId,
      setWorkTitle,
      toggleLock,
      lockPending,
      aiMode,
      setAiMode,
      modeChanges,
      globalLock,
      createStoryLine,
      deleteStoryLine,
      createChapter,
      addChapter,
      createVolume,
      addStoryLine,
      renameStoryLine,
      setStoryLineDescription,
      setStoryLineFields,
      checkStoryLineFields,
      reorderStoryLines,
      addVolume,
      renameVolume,
      reorderVolumes,
      deleteVolume,
      dissolveVolume,
      renameChapter,
      setChapterStatuses,
      bookEpoch,
      relocateChapter,
      deleteChapter,
      deleteMany,
      insertPlanNode,
      reorderPlanNode,
      movePlanNode,
      restorePlanNode,
      deletePlanNode,
      updateNode,
      setNodeFieldValues,
      addTextRef,
      updateTextRef,
      removeTextRef,
      reloadWork,
      bookElsewhere: readOnlyHere,
      draftRecovery: { offers: backupOfferList, recover: recoverBackups, dismiss: dismissBackups },
      insertTimeNode,
      updateTimeNode,
      relocateTimeNode,
      timeMovePlace,
      dissolveFolder,
      regroupTimeFolder,
      deleteTimeNode,
      insertConcept,
      updateConcept,
      deleteConcept,
      restoreConcept,
      insertRelation,
      updateRelation,
      deleteRelation,
      writeCardAliases,
      changeCardCategory,
      revertCardCategoryChange,
      heldCategoryChange,
      holdCategoryChange,
      createCardCategory,
      renameCardCategory,
      setCardCategoryTemplate,
      setCardCategoryDescription,
      setCardCategoryFields,
      checkCardCategoryFields,
      deleteCardCategory,
      moveCardCategory,
      orderCardCategories,
      restoreRemoved,
      authorStructureStep,
      splitChapterHere,
      mergeChapterWith,
      moveTailToNextChapter,
      undoAuthorStructure,
      dismissAuthorStructureStep: () => setAuthorStructureStep(null),
      insertMaterial,
      updateMaterial,
      deleteMaterial,
      reorderMaterials,
      flushMaterialWrites: queue.flush,
      insertNote,
      updateNote,
      deleteNote,
      moveNote,
      insertNoteFolder,
      renameNoteFolder,
      moveNoteFolder,
      deleteNoteFolder,
      insertWritingRule,
      updateWritingRule,
      deleteWritingRule,
      flushWritingRuleWrites: queue.flush,
      writeError,
      dismissWriteError: () => setWriteError(null),
      reportRefusal: (message) => {
        setWriteError(message);
        setWriteRetryable(false);
      },
      /**
       * 用 `queue.retry` 而不是 `queue.flush`——两个名字走的是同一条路径
       * （`api/writeQueue.ts` 的 `flush` / `retry`），但这个调用点想说的是
       * 「刚才那次没成，再来一次」，不是「我写完了」。
       */
      retryWrite: writeRetryable ? () => queue.retry() : null,
      saveStatus,
      writeCardText,
      writeCardFieldValues,
      clearCardFieldValues,
      flushCardWrites,
      flushAllWrites: queue.flush,
      settleWrites,
      openRemoteRun,
      adoptRemote,
      closeRemoteRun,
      undoRemote,
      undoRemoteBatch,
      landAiAdoptions,
      landAfterStop,
      adoptedAhead,
      exitWork: onExitWork ?? null,
      clearCardVersion,
      setCardExistence,
      timeNodeId,
      setTimeNodeId,
      setDraftText: (targetChapterId, text, edits, located) => {
        // 拆 / 合在路上：这一章冻结，打进来的字不收（见 `freezeChapters`）。采纳那条路要知道这一笔没写（`WriteRefusal`）。
        const frozen = frozenRefusal(targetChapterId);
        if (frozen !== undefined) return frozen;
        const chapter = chaptersRef.current.find(
          (item) => item.id === targetChapterId,
        );
        const previousText =
          draftsRef.current[targetChapterId] ?? chapter?.text ?? "";
        textEditsRef.current = {
          ...textEditsRef.current,
          [targetChapterId]: (textEditsRef.current[targetChapterId] ?? 0) + 1,
        };
        draftsRef.current = {
          ...draftsRef.current,
          [targetChapterId]: text,
        };
        setDrafts(draftsRef.current);
        // 没存上的字在浏览器里留底（M1）：隔一小会儿写一次。
        scheduleBackupRef.current();
        const beats = beatsByChapterRef.current[targetChapterId] ?? [];
        const held = heldClaimsRef.current[targetChapterId];
        delete heldClaimsRef.current[targetChapterId];
        if (chapter !== undefined && beats.length > 0) {
          const current = rangesOf(beats);
          /*
            位置确知（单 36 · R14）：上一次留下的「没吸之前」那一份只在正文和范围都没被别处动过时接着用（`heldClaimsRef`）。
          */
          const atEdits =
            edits !== undefined && located === "located"
              ? shiftBeatRangesAtEdits(
                  text,
                  edits,
                  beatOffsets(beats),
                  current,
                  held !== undefined && held.text === previousText && sameRanges(held.ranges, current) ? held.claims : null,
                )
              : null;
          const remapped =
            atEdits !== null
              ? atEdits.ranges
              : edits === undefined
              ? remapBeatRangesAfterTextChange(
                  previousText,
                  text,
                  beatOffsets(beats),
                  current,
                )
              : shiftBeatRangesAcrossEdits(
                  text,
                  edits,
                  beatOffsets(beats),
                  current,
                );
          /** 一个节拍在这次重算之后的范围。`remapped` 里有就以它为准，哪怕是 `null`。 */
          const rangeAfterRemap = (beat: Beat): BeatTextRange | null =>
            beat.id in remapped
              ? (remapped[beat.id] ?? null)
              : (current[beat.id] ?? null);
          /**
           * **跟着文末长的是打着这面旗的那个节拍，而且它得先有一个起点。**
           *
           * 两处都改过，各修一个真 bug：
           *
           * 1. **不再假定它是位置上最后一个。** 一个还没安放的节拍可以排在它后面
           *    ——`addBeat` 遇到分不到正文的新节拍时不交这一棒（见那里）。照位置
           *    找，旗子就找丢了，作者接着写的字谁都不认领。
           * 2. **`range` 为 `null` 就不跟随。** `null` 是真实状态不是缺省值
           *    （`types.ts` 的 `Beat.range`：「作者起了名字但还没写的节拍无处可
           *    指」）。原来写的是 `remapped[lastBeat.id]?.start ?? 上一个节拍的
           *    结尾`——`null` 的 `?.start` 是 `undefined`，`??` 就退到上一个节拍的
           *    结尾，于是正文一超过那个点，**一个作者从没安放过的节拍会因为别人
           *    打字自己长出位置**，标记凭空蹦出来。用户 2026-08-29 报的就是这个。
           */
          const follower = beats.filter((beat) => beat.tailFollowing).at(-1);
          const followedFrom =
            follower === undefined ? null : rangeAfterRemap(follower);
          if (follower !== undefined && followedFrom !== null) {
            const previousBeat = beats[beats.indexOf(follower) - 1];
            if (previousBeat !== undefined && text.startsWith(previousText)) {
              const previousRange = current[previousBeat.id];
              if (previousRange !== null && previousRange !== undefined) {
                remapped[previousBeat.id] = {
                  start: Math.min(previousRange.start, text.length),
                  end: Math.min(previousRange.end, text.length),
                };
              }
            }
            const start = followedFrom.start;
            remapped[follower.id] =
              text.length > start ? { start, end: text.length } : null;
          } else {
            // 没有节拍在跟随文末，位置上最后那个也不许越过正文的末尾。
            const lastBeat = beats.at(-1);
            if (lastBeat !== undefined && text.startsWith(previousText)) {
              const lastRange = current[lastBeat.id];
              if (lastRange !== null && lastRange !== undefined) {
                remapped[lastBeat.id] = {
                  start: Math.min(lastRange.start, text.length),
                  end: Math.min(lastRange.end, text.length),
                };
              }
            }
          }
          const merged = { ...current, ...remapped };
          // 只改了正文、没有移动任何节拍时，保留原章树与时间推算结果。正文保存和下一笔的范围依据照常更新。
          if (!sameRanges(current, merged)) {
            setBeats(
              targetChapterId,
              beats.map((beat) => ({ ...beat, range: merged[beat.id] ?? null })),
            );
          }
          if (atEdits !== null) {
            const landed = Object.fromEntries(beats.map((beat) => [beat.id, merged[beat.id] ?? null]));
            // 跟随文末那一个（或者被它挪过的那几个）落下的范围不是这次位移吸出来的：那几个不留「没吸之前」，照落下的算。
            const claims = Object.fromEntries(
              Object.entries(atEdits.claims).filter(([id]) => sameRange(atEdits.ranges[id] ?? null, landed[id] ?? null)),
            );
            heldClaimsRef.current[targetChapterId] = { text, ranges: landed, claims };
          }
        }
        // 正文与它带着挪动的那组范围是同一个 job：打字让末尾跟随的节拍一路长长，
        // 两者分开发就会有一瞬间「范围超出已存正文」——服务端会当场判越界。
        writeManuscript(targetChapterId, true);
        /*
          章不在本地那一份里（比如删掉之后、撤回的复原还在路上）：草稿照记——复原落地时 `landChapterRows` 要留住这几个字
          （`session.test.tsx`「删章 · 撤回：往返期间在这一章上敲的字还在」）——可 `writeManuscript` 在「章不在」那一句就
          回来了，这一刻一笔没发。作者打字不看这个返回值；采纳那条路要知道（fe-frozen 清点表）。
        */
        return chapter === undefined ? refuse("这一章已经不在了") : undefined;
      },
      setBeatRanges: (updates) => {
        if (updates.length === 0) return;
        if (updates.some((update) => beatFrozen(update.beatId))) return;
        const wanted = new Map<string, BeatTextRange | null>(
          updates.map((update) => [
            update.beatId,
            update.range !== null && update.range.end > update.range.start
              ? update.range
              : null,
          ]),
        );
        const next = { ...beatsByChapterRef.current };
        const touched: string[] = [];
        Object.entries(next).forEach(([holderId, beats]) => {
          if (!beats.some((beat) => wanted.has(beat.id))) return;
          touched.push(holderId);
          next[holderId] = beats.map((beat) =>
            wanted.has(beat.id)
              ? { ...beat, range: wanted.get(beat.id) ?? null }
              : beat,
          );
        });
        if (touched.length === 0) return;
        beatsByChapterRef.current = next;
        setBeatsByChapter(next);
        /**
         * **草稿帧与落定帧走的是同一个入口。** `VariantAWrite.tsx` 的
         * `onBeatRangesDraft` 与 `onBeatRangesCommit` 调的都是这一个函数，签名里
         * 没有任何东西能把「拖到一半」和「松手了」分开——那是刻意的，两者对
         * `Session` 来说本来就是同一件事：范围变成了这个样子。
         *
         * 分开它们靠的是合并器：同 key 的草稿帧互相覆盖，静止 300ms 后只有最后
         * 那一份变成请求。**去掉防抖，一次拖拽就会变成几十次 `PUT`。**
         */
        touched.forEach((holderId) => writeManuscript(holderId, false));
      },
      addBeat: (targetChapterId, rawTitle) => {
        if (isFrozen(targetChapterId)) return null;
        const title = rawTitle.trim();
        if (title === "") return null;
        const chapter = chaptersRef.current.find(
          (item) => item.id === targetChapterId,
        );
        if (chapter === undefined) return null;
        /**
         * **第一件事：把等在防抖里的正文发出去。**
         *
         * 下面算出来的 `range.end` 是**当前草稿**的长度，而服务端拿包里**已存的**
         * 正文长度校验它（`backend/manuscript.py` 的 `_validate_range`）。草稿还
         * 压在合并器里没发出去的话，这一次新建就会被判「beat range is outside
         * chapter text」——顺序不对，不是内容不对。
         *
         * 链是串行的，所以这一句 `flush()` 之后 `createBeat` 排在正文后面发，
         * 与 `insertMaterial` 先 flush 再新建是同一个手法（规格 2.4）。
         */
        queue.flush();
        const currentBeats = beatsByChapterRef.current[targetChapterId] ?? [];
        const previousLast = currentBeats.at(-1);
        const currentText = draftsRef.current[targetChapterId] ?? chapter.text;
        const anchor = previousLast?.range?.end ?? currentText.length;
        const id = ulid();
        /**
         * 上一个节拍之后还剩着没人认领的正文，新节拍就落在那一段上；一个字都不
         * 剩（上一个节拍正跟着文末长，最常见的情形）就是 `null`——**作者起了名字
         * 但还没写的节拍无处可指**（`types.ts` 的 `Beat.range`）。
         */
        const range =
          currentText.length > anchor
            ? { start: anchor, end: currentText.length }
            : null;
        /**
         * **没安放的节拍接不了「跟着文末长」这一棒。**
         *
         * 跟随预设了它已经有一个起点：一个 `range` 为 `null` 的节拍没有起点可长。
         * 原来这里一律给 `true`，于是光标已在文末（`range` 正是 `null`）时新建一个
         * 节拍，作者接着打字，它就会拿上一个节拍的结尾当起点凭空长出范围——用户
         * 2026-08-29 截图里那个「名册」就是这么蹦出来的。
         *
         * 接不了棒时**这一棒不交**：上一个节拍继续跟着文末长。否则新建一次就把
         * 「跟随」整个关掉了——旧的不再跟，新的又不能跟，作者接着写的字谁都不认。
         */
        const takesOverTail = range !== null;
        const nextBeat: Beat = {
          id,
          position: currentBeats.length,
          title,
          range,
          color: defaultBeatColor(currentBeats.length),
          tailFollowing: takesOverTail,
        };
        /** 交棒：上一个末尾跟随的节拍不再跟随，新的那个接过去。 */
        const handedOver =
          takesOverTail && previousLast !== undefined && previousLast.tailFollowing
            ? previousLast
            : null;
        setBeats(targetChapterId, [
          ...currentBeats.map((beat) =>
            beat.id === handedOver?.id
              ? { ...beat, tailFollowing: false }
              : beat,
          ),
          nextBeat,
        ]);
        /**
         * **建节拍与交棒是两次提交，一次一个失败面。**
         *
         * 一开始这里是一个 job：`send` 里先 `POST`，成功了再 `PATCH` 上一个节拍。
         * 那样写的注释说「要么两步都落库，要么什么都不算数」——**而它做不到**。
         * 两个 HTTP 请求没有共同的服务端事务：`POST` 已经 200、`PATCH` 才失败时，
         * 队列按整个 job 失败把本地回滚，包里那一行却留着。屏幕上没有、包里有，
         * 重新载入它就冒出来——「看起来失败了其实存了」比反过来更难查。
         *
         * 拆成两次之后每一次成功各自推进已确认值，两种失败都对得上磁盘：
         *
         *  - `POST` 失败：epoch 一涨，排在后面的交棒**根本不会发**，回滚把新节拍
         *    撤掉。屏幕与包里都没有它。
         *  - `POST` 成功、交棒失败：已确认值里已经有新节拍了，回滚只把交棒那一下
         *    退回去。屏幕与包里都是「新节拍在，旧节拍还跟着末尾」。
         *
         * 串行链保证 `POST` 一定排在交棒前面，所以拆开不会把顺序拆散。这不违反
         * 规格 5B——5B 管的是**有依赖**的请求（范围要拿已存的正文校验），而这两
         * 个请求各写各的节拍，谁都不拿对方的结果当输入。
         */
        beatSlot.write({
          send: () =>
            createBeat(targetChapterId, {
              id,
              position: nextBeat.position,
              title: nextBeat.title,
              range: nextBeat.range,
              color: nextBeat.color,
              tailFollowing: nextBeat.tailFollowing,
            }),
          confirm: (held) => ({
            ...held,
            [targetChapterId]: [...(held[targetChapterId] ?? []), { ...nextBeat }],
          }),
          describe: { scope: "节拍", subject: title, action: "create" },
        });
        if (handedOver !== null)
          writeBeatPatch(handedOver.id, { tailFollowing: false }, (beat) => ({
            ...beat,
            tailFollowing: false,
          }));
        return id;
      },
      renameBeat: (targetChapterId, targetBeatId, rawTitle, failure) => {
        if (isFrozen(targetChapterId)) return;
        const title = rawTitle.trim();
        if (title === "") return;
        const currentBeats = beatsByChapterRef.current[targetChapterId] ?? [];
        if (!currentBeats.some((beat) => beat.id === targetBeatId)) return;
        setBeats(
          targetChapterId,
          currentBeats.map((beat) =>
            beat.id === targetBeatId ? { ...beat, title } : beat,
          ),
        );
        // 改名是打字，所以走合并器：一个字一次 `PATCH` 是三十次写入，不是一次。
        // 作者打字：存不上留在屏幕上、等重试（D-3）。采纳 / 撤回那一路（`ChangeApply`）传 `"rollback"`，同从前；另占一个 key，不和这一格还压着的字并成一笔。
        const mode: FailureMode = failure ?? "keep";
        beatSlot.patch<{ title: string }>({
          // 打字的格子：存不上字留在屏幕上、等重试（EXP-BATCH2 单 4 · M2，作者 11-03 定 D-3；~~整格回滚~~）。
          failureMode: mode,
          key: mode === "keep" ? targetBeatId : `${targetBeatId}:once`,
          merge: () => ({ title }),
          // 这个节拍刚被后端删掉（10.2）：改的名字不再发，留在 `heldRemoved` 里。
          send: (merged, base) =>
            unlessRemoved(targetBeatId, () => patchBeatWrite(targetBeatId, base === undefined ? merged : { ...merged, base: { title: String(base.title ?? "") } })),
          baseCheck: beatBase<{ title: string }>(targetBeatId, () => ["title"]),
          confirm: (held, merged) =>
            removedNow(targetBeatId)
              ? held
              : {
                  ...held,
                  [targetChapterId]: (held[targetChapterId] ?? []).map((beat) =>
                    beat.id === targetBeatId ? { ...beat, ...merged } : beat,
                  ),
                },
          describe: { scope: "节拍", subject: title, action: "update" },
        });
      },
      setBeatColor: (targetBeatId, color) => {
        if (beatFrozen(targetBeatId)) return;
        if (!patchBeat(targetBeatId, (beat) => ({ ...beat, color }))) return;
        // 换色是点一下就定了的，没有「打到一半」，所以立刻发。
        writeBeatPatch(targetBeatId, { color }, (beat) => ({ ...beat, color }));
      },
      setBeatTailFollowing: (targetBeatId, following) => {
        if (beatFrozen(targetBeatId)) return;
        const change = (beat: Beat) => ({ ...beat, tailFollowing: following });
        if (!patchBeat(targetBeatId, change)) return;
        writeBeatPatch(targetBeatId, { tailFollowing: following }, change);
      },
      /**
       * 采纳一条「新添节拍」提议时建的那个节拍（`design-proposal-cards.md` §2 表第 7 行）。
       *
       * **另写一条，不给 `addBeat` 加参数**——同 `addChapter` 另写一条的理由，这里差的是五件事：
       *
       * 1. **id 由调用方给**（后端提议那一刻铸好的，`design.md §10`），不自己铸；
       * 2. **落点是一个确切的槽**（接线层从 `afterId` 换来的），不是追加在末尾——插进去之后，
       *    后面几个要顺延（服务端 `create_beat` 也是「插入并顺延」）；
       * 3. **范围由调用方给**，不从「上一个节拍之后剩下的正文」推；
       * 4. **颜色、跟着正文长由调用方给**，不按位置取默认色、不按「有没有范围」定；
       * 5. **不交棒**：本章原来那个跟着正文长的节拍照旧跟着（CONTROL 2026-09-17：只写 payload
       *    说的那个值）。一章里两个都打着这面旗不出错——按这面旗做事的只有上面 `setDraftText`
       *    那一段，取的是位置上最后一个。
       *
       * 揉进 `addBeat` 就是五处按参数分岔，而作者自己在章上加节拍那条路一格都不许变（它那几条
       * 测试一字未改）。
       *
       * 先 `queue.flush()` 同 `addBeat`：服务端拿**已存的**正文长度校验范围、拿已存的节拍校验
       * 重叠，而判定那一层看的是屏幕上那一份（含草稿）——先把压在合并器里的正文发出去，两边才
       * 对着同一份。
       */
      insertBeat: (spec) => {
        const frozen = frozenRefusal(spec.chapterId);
        if (frozen !== undefined) return frozen;
        queue.flush();
        const beat: Beat = {
          id: spec.id,
          position: spec.position,
          title: spec.title,
          range: spec.range,
          color: spec.color,
          tailFollowing: spec.tailFollowing,
        };
        /**
         * 放进那一组的第几格，插完把后面几个重编一遍。本地 state 与写入链的已确认值用**同一个
         * 函数**，理由同 `insertMaterial` 的 `place`：各写一遍，一次失败回滚之后屏幕上那一组和
         * 链手上那一份就会差一格，而那种差看不见。
         */
        const place = (held: readonly Beat[]): Beat[] => {
          const rest = [...held];
          rest.splice(Math.max(0, Math.min(spec.position, rest.length)), 0, { ...beat });
          return rest.map((one, index) =>
            one.position === index ? one : { ...one, position: index },
          );
        };
        const placed = place(beatsByChapterRef.current[spec.chapterId] ?? []);
        setBeats(spec.chapterId, placed);
        // 发出去的是**落定之后**的 position，同 `addChapter`：夹的规则只在 `place` 里有一份。
        const stored = placed.find((one) => one.id === spec.id) ?? beat;
        beatSlot.write({
          send: () =>
            createBeat(spec.chapterId, {
              id: spec.id,
              position: stored.position,
              title: spec.title,
              range: spec.range,
              color: spec.color,
              tailFollowing: spec.tailFollowing,
            }),
          confirm: (held) => ({
            ...held,
            [spec.chapterId]: place(held[spec.chapterId] ?? []),
          }),
          describe: { scope: "节拍", subject: spec.title, action: "create" },
        });
      },
      /**
       * **单个节拍**的范围：采纳「改节拍范围」、以及撤回它。走 `PATCH /beats/{id}`。
       *
       * **不走 `setBeatRanges`**（`design.md §6.1.8` 第 1 条）：那一条写的是整章那一组，要带齐本章
       * 全部节拍的范围——一次读改写会把别处对别的节拍的改动一起盖掉，撤回也跟着变成整章的写；
       * 它还走合并器的草稿帧（拖拽用的），一条提议不是「拖到一半」。
       *
       * 先 `queue.flush()`，两个理由：服务端 `update_beat` 拿**已存的**正文与节拍校验（同
       * `insertBeat`）；而且合并器里可能压着这一章那份「正文 + 整组范围」——合并器是**排进去
       * 那一刻**照的（`writeQueue.ts` 的 `slotPatch`），不先发，它就排在这一笔后面，把刚写下去
       * 的范围盖回旧的。
       *
       * 失败时：节拍那一槽回滚**不放回范围**（见 `beats` 那一槽的 `restore`），它拿正文那一槽的
       * 已确认值对一次账、把对不上的章重排一次整组范围——和作者拖范围没存住是同一条路，不另开。
       */
      setBeatRange: (targetBeatId, range) => {
        const frozen = beatFrozenRefusal(targetBeatId);
        if (frozen !== undefined) return frozen;
        queue.flush();
        const change = (beat: Beat) => ({ ...beat, range });
        if (!patchBeat(targetBeatId, change)) return refuse("这个节拍已经不在了");
        writeBeatPatch(targetBeatId, { range }, change);
        return undefined;
      },
      /**
       * 删一个节拍。两个调用点：撤回一条「新添节拍」（§5.2，不带墓碑）、采纳一条「删节拍」
       * （§2 表第 8 行，带墓碑——对账过了、写落定之后交回墓碑 id，同 `deleteTimeNode`）。
       *
       * 先 `queue.flush()` 同 `deleteMaterial`：这个节拍身上可能还压着没发出去的改名，排在删除
       * 后面发就是 404。这一章那份「正文 + 整组范围」同理——照的时候它还在，排在删除后面发，
       * 整组里就多一个服务端已经没有的节拍。**墓碑也要它**：服务端记的是删那一刻已存的那一行，
       * 压着的范围没发出去，墓碑里记的就是旧范围，撤回放回去的也是旧的。
       */
      deleteBeat: (targetBeatId, option = {}) => {
        const frozen = beatFrozenRefusal(targetBeatId);
        if (frozen !== undefined) return frozen;
        const found = Object.entries(beatsByChapterRef.current).find(([, beats]) =>
          beats.some((beat) => beat.id === targetBeatId),
        );
        if (found === undefined) return refuse("这个节拍已经不在了");
        const [holderId, beats] = found;
        queue.flush();
        const name = beatLabel(targetBeatId);
        // 同章后面几个压实，服务端 `delete_beat` 也是删完重编。
        const without = (held: readonly Beat[]): Beat[] =>
          held
            .filter((beat) => beat.id !== targetBeatId)
            .map((beat, index) => (beat.position === index ? beat : { ...beat, position: index }));
        setBeats(holderId, without(beats));
        // 选中停在它上面就放开，同删章那一段：不许留一个指向已经不存在的东西的指针。
        if (beatId === targetBeatId) setBeatId(null);
        beatSlot.write({
          send: async () => {
            const answered = await deleteBeatWrite(targetBeatId, { tombstone: option.tombstone });
            if (answered.ok && option.tombstone === true) {
              option.onTombstone?.(answered.tombstoneId ?? null);
            }
            return answered;
          },
          confirm: (held) => ({ ...held, [holderId]: without(held[holderId] ?? []) }),
          describe: { scope: "节拍", subject: name, action: "delete" },
        });
      },
      /**
       * 一章里节拍的完整新顺序：采纳一条「挪节拍」提议、以及撤回它（§2 表第 9 行，提议卡 S5）。
       *
       * **收的是整章的顺序，发出去的就是这一份**：服务端 `reorder_beats` 要求恰好是本章全部节拍。
       * 顺序由接线层从当前作品现拼（现有顺序去掉它、插在 `afterId` 后）——从提议里抄的话，提议之后
       * 作者添过、删过的节拍就不在里面，那一笔 422。
       *
       * 本地与已确认值照**同一份顺序**重编号、并按新号排好数组（节拍栏按数组先后画）；不在这份顺序里
       * 的节拍号不动——那种请求服务端会拒，回滚走链自己那一条路，这里不替它猜。
       *
       * 先 `queue.flush()` 同 `insertBeat`：合并器里可能压着这一章那份「正文 + 整组范围」，服务端拿
       * 已存的节拍校验这一组是不是全的。不动选中：挪动不删任何节拍。
       */
      reorderBeats: (targetChapterId, beatIds) => {
        const frozen = frozenRefusal(targetChapterId);
        if (frozen !== undefined) return frozen;
        const order = [...beatIds];
        const rank = new Map(order.map((id, position) => [id, position] as const));
        const reorder = (held: readonly Beat[]): Beat[] =>
          held
            .map((beat) => {
              const position = rank.get(beat.id);
              return position === undefined || position === beat.position
                ? beat
                : { ...beat, position };
            })
            .sort((a, b) => a.position - b.position);
        queue.flush();
        setBeats(targetChapterId, reorder(beatsByChapterRef.current[targetChapterId] ?? []));
        beatSlot.write({
          // 排成和书里一样的顺序（拖到原处）就不发（NOWRITE 返工 2）。
          unlessUnchanged: true,
          send: () => reorderBeatsWrite(targetChapterId, { beatIds: order }),
          confirm: (held) => ({
            ...held,
            [targetChapterId]: reorder(held[targetChapterId] ?? []),
          }),
          describe: {
            scope: "节拍",
            subject: outlineLabel("chapter", targetChapterId),
            action: "reorder",
          },
        });
      },
    }),
    [
      surface,
      page,
      setPage,
      resumePage,
      settingsRequest,
      chapterId,
      beatId,
      writingTarget,
      changePreview,
      live,
      liveLayers,
      // 预览拆章 / 合章 / 节拍范围这几类时锁正文（作者 11-01）：漏掉它，正文那一屏锁不上 / 解不开要等下一次别的变动。
      typingLock,
      liveOutlineOverview,
      liveNav,
      liveVersionNav,
      // 版本卡组（单子 order-fe-reroll-version-deck）：漏掉哪个，卡组就停在上一帧——翻不过去、「正在生成」那一页不出来。
      versionShown,
      versionDrawings,
      // 协作历史跟着 live 光标走（作者 2026-10-11）：漏掉它，协作格那一层看不见这一次请求。
      liveFollow,
      // 主界面落到改动上（作者 10-12）：漏掉它，各页看不见这一次「换到这一条」。
      liveReveal,
      // 胶囊上那几颗批阅按钮：登记晚于进入预览那一拍到时，靠它让各处拿到新的一份（见 `liveDeck` 上那一段）。
      liveDeck,
      /*
        登记表本身（`liveDeckFor`）：**不在预览时**弹出栏每一行的「应用」「拒绝」也从登记表取（第二期 5.2 补「一打开就能按」），那时没有光标、`liveDeck` 一直是 `null`，
        登记到了 `value` 也不换——那几行停在登记之前画的那一版、一直灰着（e2e proposal-popup-actions：五条合成一行、对话里一张卡都不画，没有别的变化逼它重画）。
      */
      liveDeckVersion,
      // live 面板（P4）：不在预览时那个数、预览中那张列表。漏掉哪个，面板就停在上一帧。
      livePending,
      liveOverview,
      // 弹出栏开不开看它（第二期 2c）：漏掉它，AI 顺势进来以后作者再点「进入」，弹出栏读到的还是「AI 开的」。
      liveEnteredBy,
      // 输入框上面那一条「第 N 轮：」读它（5.2 补 2）：漏掉它，新一轮提的那几条一直写不出轮号。
      liveOrdinals,
      liveProgressShown,
      liveFormal,
      // 卡上 ↗ 记下「原来在哪」读的那几格原值、正看着的那条已处理的卡、正文要滚回去的那一处（作者 10-29）：漏掉哪个，记下的、画的就停在上一帧。
      pickedLineId,
      timelineNodeOverride,
      worldTimeOverride,
      recalledMoved,
      manuscriptRestore,
      formalNow,
      formalLanding,
      pendingAsk,
      collabActivity,
      changeDecisionCount,
      cardOrder,
      noteCardOrder,
      liveApplying,
      liveBatchNote,
      // AI 的采纳还没走完：兜底面板照它挂（`LiveDeckHost`）。漏掉它，挂上 / 卸掉都晚一次别的变动。
      aiAdoptingCount,
      // 锁定：点了还没落定的那一个照它画；漏掉它，点了那颗锁要等下一次别的变动才变样子。
      lockPending,
      // 段落链接：漏掉它，点了回复里的链接正文不跳。
      manuscriptJump,
      // 三个模式：漏掉它，下拉换了档不变样子、只读锁定时提议上的「应用」不跟着灰；换档那一行不出来。
      aiMode,
      modeChanges,
      globalLock,
      threadPin,
      collabRevealToken,
      selectionRequest,
      sentContext,
      draftThread,
      setDraftThread,
      setDraftThreadIfAbsent,
      pinThread,
      pinThreadIfUnpinned,
      requestCollabReveal,
      selection,
      paragraph,
      planPane,
      lineId,
      nodeId,
      worldPane,
      settingView,
      relationId,
      cardCategoryId,
      // 卡上分类那一格底下那一句（D 收的尾巴）：漏掉它，换完分类那一句要等别的一格变了才出来。
      heldCategoryChange,
      conceptId,
      materialId,
      worldTimeId,
      timeOverride,
      contextOverrides,
      contextAdditions,
      versionsOpen,
      searchOpen,
      drafts,
      heldDrafts,
      // 扣着等作者选的那几格（BASECHECK）：漏掉它，横条和原地那一行要等下一次别的变动才出来。
      conflicts,
      // 后端删掉的那几样上没存的字（10.2）：漏掉它，抬头那一句要等下一次别的变动才出来。
      heldRemoved,
      // 打字那一笔回「找不到」扔掉时的字（单 25 · R5）：漏掉它，外壳上那一块要等下一次别的变动才出来。
      heldGone,
      frozenChapters,
      // 后端说采纳成了、清单还没读到的那几条：漏掉它，卡要等下一次别的变动才照已采纳画，中间照旧闪「失败」。
      adoptedAhead,
      workGeneration,
      planWork,
      shownWork,
      nowTimeId,
      planFocusId,
      timeNodeId,
      beatsByChapter,
      writeError,
      // 漏掉它，横条上按钮的有无会停在上一帧：作者看见的是上一次失败的结论。
      writeRetryable,
      saveStatus,
      onExitWork,
      /*
        这两格从前漏在这张表外面（F2 发现的）：只动它们、别的一格都不变的那一下，会话照旧交出上一份——作者在创作页上点浮窗卡的
        「在主界面打开」落到写作守则，只置 `settingsCategory`、不换页，设置框就不弹；已经在「大纲」那一格时再开一篇纲目，
        `outlineTarget` 停在上一篇。
      */
      outlineTarget,
      settingsCategory,
      // 同一本书开两页（H5）、找回没存上的字（M1）：换了要重算。
      lease,
      catchingUp,
      backupOfferList,
      // 作者自己拆 / 合的最后一下（EXP-BATCH10 单 29）：撤回那一行跟着它出来、收掉。
      authorStructureStep,
    ],
  );
  // 找回那一下照作者打字那条路存（`setDraftText`）；它在 value 里，留底那一段定义在前面，经 ref 调到。
  setDraftTextRef.current = value.setDraftText;

  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

export function useSession(): Session {
  const value = useContext(SessionContext);
  if (!value) throw new Error("session missing");
  return value;
}

/**
 * 在不在 live 里（`liveActive`）。**不强求外面有会话**：协作栏那几张卡（`proposalFaces.tsx` 的 `CardPeek`）有单独挂的时候，没有会话就当不在 live 里。
 * diff 三种看法只在 live 里生效（`variants/DiffViewPicker.tsx` 的 `useShownDiffView`）。
 */
export function useLiveActive(): boolean {
  return useContext(SessionContext)?.liveActive ?? false;
}

/** 外面有会话就是它，没有是 `null`（单独挂的组件：提议卡、正文预览在测试里常常不带会话）。在 diff 上直接改提议那几处用它：没有会话就当不能改。 */
export function useOptionalSession(): Session | null {
  return useContext(SessionContext);
}

/**
 * 一组标签页里那一页读到的会话（作者 11-15 批，单子 order-tabs 第 1 节）。会话里「在哪一页、哪一章、哪一格选着谁」只有一份，跟着**刚操作的那一组**
 * 的当前标签走（`tabs/TabsProvider.tsx` 两头同步）；另一组照样画着它自己那个标签——这一层把那一串导航换成那个标签的快照（`nav`），别的（书、草稿、
 * live……）照旧是同一份。`nav` 为 `null` 就原样往下递（刚操作的那一组）：同一个 Provider 一直在，一组从「另一组」变成「刚操作的」不重挂。
 * `patch`：每个标签自己的那几样（正文那一格登记滚动、挂上时滚回哪），两组同时开着正文时不互相顶掉。
 */
export function SessionNavOverride({ nav, patch, children }: { nav: NavPoint | null; patch?: Partial<Session>; children: ReactNode }) {
  const session = useContext(SessionContext);
  const value = useMemo(() => {
    if (session === null) return null;
    const base = nav === null ? session : overlayNav(session, nav);
    return patch === undefined ? base : { ...base, ...patch };
  }, [session, nav, patch]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

function overlayNav(session: Session, nav: NavPoint): Session {
  return {
    ...session,
    surface: nav.surface,
    page: nav.page,
    chapterId: nav.chapterId,
    paragraph: nav.paragraph,
    beatId: nav.beatId,
    planPane: nav.planPane,
    lineId: nav.lineId,
    nodeId: nav.nodeId,
    planFocusId: nav.planFocusId,
    timeNodeId: nav.timelineNodeOverride === undefined ? session.nowTimeId : nav.timelineNodeOverride,
    worldPane: nav.worldPane,
    settingView: nav.settingView,
    conceptId: nav.conceptId,
    relationId: nav.relationId,
    cardCategoryId: nav.cardCategoryId,
    worldTimeId: nav.worldTimeOverride === undefined ? session.nowTimeId : nav.worldTimeOverride,
    materialId: nav.materialId,
    settingsCategory: nav.settingsCategory,
  };
}

/**
 * 作品锁着时那一句怎么说：在看历史修改（已处理的卡 ↗，`liveRecalled`），还是在预览提议（`liveMode.ts` 的 `liveLockLead` / `liveLockedStep`）。**不强求外面有会话**：
 * 数据迁移、作品包、历史版本那几个框在测试里常常单独挂，没有会话就照预览提议说。
 */
export function useLiveLock(): { recalled: boolean; lead: string; step: (what: string) => string; elsewhere: boolean } {
  const session = useContext(SessionContext);
  const recalled = (session?.liveRecalled ?? null) !== null;
  // live 没锁、是这一页只能看锁着（`writeLocked` 那另一半）：照只能看说（单子 order-fix-readonly-import）。live 锁着时照旧说 live——两样都锁着时
  // 先说眼前这一样，退出审阅以后再说另一样，句句是真话。
  if (session !== null && !session.liveLocked && session.bookElsewhere) {
    return { recalled: false, lead: ELSEWHERE_LEAD, step: elsewhereStep, elsewhere: true };
  }
  return { recalled, lead: liveLockLead(recalled), step: (what: string) => liveLockedStep(what, recalled), elsewhere: false };
}

/**
 * 这一页只能看（`Session.bookElsewhere`：这本书在另一个页面里开着，或者刚接手那一遍重读还没回来）。没有会话（单独挂的框、测试）当能写。
 * 不归 live 管的那几处写入口（协作栏、提议卡、交接单、锁定开关……）读它灰掉 / 只读；那一句用 `bookReadOnly.ts` 的 `elsewhereStep`。
 */
export function useBookElsewhere(): boolean {
  return useContext(SessionContext)?.bookElsewhere === true;
}

/** 锁着时那一步旁边那一句（`useLiveLock` 的 `step`），摆在 JSX 里用。 */
export function LiveLockedStep({ what }: { what: string }) {
  return <>{useLiveLock().step(what)}</>;
}

/**
 * The chapter the author is on, or the absence of one.
 *
 * `chapter: null` is a package with no chapters at all — the first one an
 * author makes — and it is a state to render, not a failure. The other three
 * fields go null with it rather than being computed against a stand-in
 * chapter: 「这一章此刻是什么时候」 has no answer when there is no chapter, and
 * inventing one would put a wrong time on screen instead of nothing.
 *
 * They travel together deliberately. `chapter === null` narrows all four, so a
 * caller writes one guard and everything after it is a real chapter — which is
 * the whole point of making 没有选中 legal rather than sprinkling `?.` down
 * every read.
 */
export type ChapterView =
  | {
      session: Session;
      chapter: null;
      text: null;
      derived: null;
      time: null;
    }
  | {
      session: Session;
      chapter: Chapter;
      text: string;
      derived: StoryTime;
      time: StoryTime;
    };

export function useChapter(): ChapterView {
  const session = useSession();
  // As loaded, before the session's own beat state is laid over it. It was
  // called `fixtureChapter` when the work came from `fixture.ts`; it comes off
  // disk now, and a name that says otherwise sends the next reader looking for
  // a fixture on the run path.
  //
  // `chapterOf` falls back to the first chapter, and in a work with none that
  // fallback is `undefined` however its return type reads. The session's own
  // chapter id is derived from the work, so null here is the honest question —
  // and it is asked before the lookup rather than caught after it.
  const loadedChapter: Chapter | undefined =
    session.chapterId === null
      ? undefined
      : chapterOf(session.planWork, session.chapterId);
  if (loadedChapter === undefined) {
    return { session, chapter: null, text: null, derived: null, time: null };
  }
  const chapter = {
    ...loadedChapter,
    beats: session.beatsByChapter[loadedChapter.id] ?? loadedChapter.beats,
  };
  // Position, not just chapter: a beat-level mark is how a flashback inside an
  // otherwise present-tense chapter resolves to its own earlier time.
  const at = { chapterId: chapter.id, beatId: session.beatId };
  const derived = currentStoryTime(session.planWork, at);
  // The session sentinel (null = no override, "" = 初始) is converted here so
  // it never reaches the model, where null legitimately means 初始.
  const time =
    session.timeOverride === null
      ? derived
      : currentStoryTime(session.planWork, at, session.timeOverride || null);
  return {
    session,
    chapter,
    text: session.drafts[chapter.id] ?? chapter.text,
    derived,
    time,
  };
}

// ---------------------------------------------------------------------------
// The 上下文清单, with the author's edits laid over it
// ---------------------------------------------------------------------------

/**
 * The default list plus the author's sparse edits — never a stored list.
 *
 * `buildContextList` is re-run from the caret and 此刻 on every render; this
 * merges in only the entries the author actually touched, by id. That is what
 * makes 「作者往后写，某张卡自己亮起来」 true: an entry nobody edited has no
 * override to hold it still, so it simply comes and goes with the position. A
 * stored snapshot would freeze the whole list into the world it was taken from.
 *
 * Hand-added entries are pinned and go last, after the automatic ones, because
 * the automatic half moves under the author's feet and the half he chose must
 * not. An id that is both added by hand and turned up automatically is listed
 * once, as the pinned one: he asked for it to stay.
 *
 * **第三个来源：浮窗里开着的卡**（`floats`，F5，`floatContext.ts` 交来的条目 id + 段）。它**不是**手动加的那一本账：不算「已手动
 * 改动」（`manualChangeCount` 只数 `overrides` 和 `additions`）、「重置」不清它（重置只清那两本账）、关掉标签页 / 换卡 / 关窗口它
 * 自己就没了。一样东西仍旧只一行，按条目 id：
 *
 * - 自动那一半已经有这一条 → 不多一行，那一行打上「浮窗」（`float`）。自动那一行默认没勾（预算外那一章）→ **默认勾上**：作者特意
 *   开出来看的，应当送。前面几章自动只带结尾几段 → **换成全文**（作者 09-29：「发给AI的是正文」）。
 * - 手动加过这一条 → 就是手动那一行，📌 和「浮窗」都有。
 * - 两边都没有 → 浮窗自己建一行（同手动加那几支的构造器，`manualEntry` 的 `"float"`），排在手动那几行后面：没有 📌、没有 ×。
 *
 * 勾选照旧按条目 id 记在 `overrides` 里，作者的勾选盖过「浮窗开着就勾上」这个默认。
 *
 * **第四个来源：故事计划「故事线」那一格里选中的节点**（`selected`，作者 10-06 大纲转正式版：「选中节点 → 正在参考是它」）。同浮窗
 * 那一路不进两本账：不算「已手动改动」、「重置」不清它、换选 / 离开那一格它自己就没了。自动、手动、浮窗那几行已经有它 → 不多一行；
 * 都没有 → 自己建一行，排在最后，行上那句「为什么在这儿」是「故事线里选中」。只认那一格：别的页面上 `nodeId` 也会被设（搜索、跳转、
 * 光标所在那一段），那不是作者指着它（由调用方挑，`VariantAWrite.tsx` 的 `useContextList`）。
 */
export function applyContextOverrides(
  base: ContextList,
  work: Work,
  nowId: string | null,
  overrides: Record<string, ContextOverride>,
  additions: readonly ContextAddition[],
  floats: readonly ContextAddition[] = [],
  selected: readonly ContextAddition[] = [],
): ContextList {
  const pinned = new Set(additions.map((entry) => entry.id));
  const floating = new Set(floats.map((entry) => entry.id));

  const sections = base.sections.map((section) => {
    const fromBase = new Set(section.entries.map((entry) => entry.id));
    const automatic = section.entries
      .filter((entry) => !pinned.has(entry.id))
      .map((entry) =>
        overlay(
          work,
          nowId,
          floating.has(entry.id) ? floatOverAutomatic(work, entry) : entry,
          overrides[entry.id],
        ),
      );
    const manual = additions
      .filter((entry) => entry.section === section.id)
      .flatMap((entry) => {
        const built = manualEntry(work, nowId, entry, overrides[entry.id]);
        return built === null ? [] : [built];
      });
    const floated = floats
      .filter(
        (entry) =>
          entry.section === section.id && !fromBase.has(entry.id) && !pinned.has(entry.id),
      )
      .flatMap((entry) => {
        const built = manualEntry(work, nowId, entry, overrides[entry.id], "float");
        return built === null ? [] : [built];
      });
    const chosen = selected
      .filter(
        (entry) =>
          entry.section === section.id &&
          !fromBase.has(entry.id) &&
          !pinned.has(entry.id) &&
          !floating.has(entry.id),
      )
      .flatMap((entry) => {
        const built = manualEntry(work, nowId, entry, overrides[entry.id], "selected");
        return built === null ? [] : [built];
      });

    // 「浮窗」最后才落：`overlay` 换了版本的卡是整条重建的，先落的话会被它冲掉。
    const entries = [...automatic, ...manual, ...floated, ...chosen].map((entry) =>
      floating.has(entry.id) && entry.float !== true ? { ...entry, float: true } : entry,
    );
    return {
      ...section,
      entries,
      hint: hintFor(section, entries),
      more: Math.max(
        0,
        section.more -
          [...manual, ...floated, ...chosen].filter((entry) => !fromBase.has(entry.id)).length,
      ),
    };
  });

  return { ...base, sections };
}

/** 浮窗那一路建的行、以及被浮窗改成全文的那一章，行上那句「为什么在这儿」。 */
const FLOAT_REASON = "浮窗里开着";
/** 存正文时一起带的节拍范围按新正文核不过（合同 `contracts/text-with-ranges.json`，422）：正文、范围都没写。`writeManuscript` 照它退回只存正文。 */
const INVALID_BEAT_RANGES = "invalid_beat_ranges";

/** 故事线里选中的那个节点自己建的那一行（`applyContextOverrides` 的第四个来源），行上那句「为什么在这儿」。 */
export const SELECTED_REASON = "故事线里选中";

/**
 * 自动那一半已经有、浮窗也开着的那一条：**默认勾上**（预算外那一章自动是没勾的），前面几章那种「只带结尾几段」**换成整章**。
 *
 * 当前章本来就是整章（`contextList.ts` 的 `textSection`），原样。别的几种自动那一条本来就是全文（节点正文、纲目、资料正文、设定卡
 * 此刻那一版），只改默认勾选。作者自己勾过的照旧盖过这里（`overlay` 在这之后）。
 */
function floatOverAutomatic(work: Work, entry: ContextEntry): ContextEntry {
  const ticked = { ...entry, included: true };
  const detail = entry.detail;
  if (detail.kind !== "chapter" || detail.current) return ticked;
  const chapter = work.chapters.find((item) => item.id === detail.chapterId);
  if (chapter === undefined) return ticked;
  const words = chapterWords(chapter);
  return {
    ...ticked,
    badge: `${words} 字`,
    reason: FLOAT_REASON,
    detail: { ...detail, words, text: chapter.text },
  };
}

/**
 * 「已手动改动 N 处」的那个 N：**这一份清单上**被作者动过的行数。
 *
 * ~~从前数的是两本账的总条数（`overrides` 的键数 + `additions` 的条数）。~~ 两本账按条目 id
 * 记、换章不清——换了章，两章都在的那一行改过的样子要跟过去（`VariantAWrite.test.tsx` 的
 * 「keeps a tick the same way」钉着）。于是在第三章改了一行只有第三章才有的东西，切到第一章，
 * 那一行根本不在清单上，顶上还说「已手动改动 1 处」。作者 2026-09-14：「换章后不更新，停在旧章
 * 的数」。
 *
 * 所以从**算完的清单**里数：一行有覆盖、或是手动加进来的，算一处。账本身不动——切回第三章，
 * 那一处照旧在、照旧数得到。纯函数，前端自己的事，后端不经手。
 */
export function manualChangeCount(
  list: ContextList,
  overrides: Record<string, ContextOverride>,
  additions: readonly ContextAddition[],
): number {
  const added = new Set(additions.map((entry) => entry.id));
  return list.sections.reduce(
    (count, section) =>
      count +
      section.entries.filter(
        (entry) => overrides[entry.id] !== undefined || added.has(entry.id),
      ).length,
    0,
  );
}

/**
 * One automatic entry, as the author left it.
 *
 * A changed version choice goes back through `buildCardEntry` rather than being
 * patched here: 「先前（X）…… 此刻（Y）……」 is written in exactly one place, and
 * a second copy of that wording is the very problem this task exists to fix.
 */
function overlay(
  work: Work,
  nowId: string | null,
  entry: ContextEntry,
  override: ContextOverride | undefined,
): ContextEntry {
  if (override === undefined) return entry;
  const included = override.included ?? entry.included;
  const note = override.note ?? entry.note;
  if (override.moments === undefined || entry.detail.kind !== "card")
    return { ...entry, included, note };

  return (
    buildCardEntry(work, entry.detail.cardId, override.moments, nowId, {
      included,
      note,
      pinned: entry.pinned,
      reason: entry.reason,
    }) ?? { ...entry, included, note }
  );
}

/**
 * An entry the author added by hand, rebuilt from the model.
 *
 * Only the id was stored, so the entry follows later edits to the chapter, node
 * or card it points at — the same property the automatic half has.
 *
 * **浮窗那一路也走这里**（`origin: "float"`，F5）：同一种东西只一个构造器，手动加的和浮窗带来的长得一样，只差没有 📌（`pinned`）、
 * 行上那句「为什么在这儿」是「浮窗里开着」。节拍 / 故事线 / 时间点 / 笔记这四种（`contextList.ts` 的 `build*Entry`）按 id 前缀认——
 * 它们的 id 不是「段:目标 id」那一种形状，得在按段分支之前截下。~~这四种手动加不进来，只有浮窗会交来~~：09-30 起「＋ 添加」也挑得到
 * （`VariantAWrite.tsx` 的 `AddPicker`，条目 id 和段问模板的 `cardContext`，同浮窗那一路），走的还是下面这四行。
 */
function manualEntry(
  work: Work,
  nowId: string | null,
  addition: ContextAddition,
  override: ContextOverride | undefined,
  origin: "manual" | "float" | "selected" = "manual",
): ContextEntry | null {
  const target = addition.id.slice(addition.id.indexOf(":") + 1);
  const included = override?.included ?? true;
  const note = override?.note ?? "";
  const pinned = origin === "manual";
  const why = pinned ? "手动加入" : origin === "float" ? FLOAT_REASON : SELECTED_REASON;
  const common = {
    section: addition.section,
    available: true,
    pinned,
    included,
    note,
    reason: why,
  } as const;

  const extra = { included, note, pinned, reason: why };
  if (addition.id.startsWith("beat:")) {
    const [chapterId, beatId] = target.split(":");
    return beatId === undefined ? null : buildBeatEntry(work, chapterId, beatId, extra);
  }
  if (addition.id.startsWith("line:")) return buildLineEntry(work, target, extra);
  if (addition.id.startsWith("time:")) return buildTimeEntry(work, target, extra);
  if (addition.id.startsWith("note:")) return buildNoteEntry(work, target, extra);

  switch (addition.section) {
    case "setting": {
      const found = tensedCardById(work, target);
      if (found === undefined) return null;
      return buildCardEntry(work, target, override?.moments ?? [], nowId, {
        included,
        note,
        pinned,
        reason: defaultMoments(work, found.card, nowId).changingNow
          ? "此刻正在改变"
          : why,
      });
    }
    case "plan": {
      /**
       * 「计划」这一段里坐着两种东西：计划节点，和卷纲 / 章纲。所以先认前缀。
       *
       * 不认的话 `plan:outline:chapter:c1` 会被切成 target `outline:chapter:c1`
       * 拿去 `nodeById` 查，查不着返回 null，**整条被静静丢掉**——作者按了「＋ 添加
       * 大纲」、选了一章、清单上什么也没多出来，而且哪里都不报错。
       */
      const outline = /^outline:(volume|chapter):(.+)$/.exec(target);
      if (outline !== null) {
        return buildOutlineEntry(
          work,
          outline[1] as "volume" | "chapter",
          outline[2],
          { included, note, pinned, reason: why },
        );
      }
      const node = nodeById(work, target);
      if (node === undefined) return null;
      const label = `${planNodeNumberLabel(work, node.id)} ${node.title}`.trim();
      return {
        ...common,
        id: addition.id,
        title: label,
        sendTitle: label,
        badge: "",
        detail: { kind: "plan", nodeId: node.id, body: node.body },
      };
    }
    case "text": {
      const chapter = work.chapters.find((item) => item.id === target);
      if (chapter === undefined) return null;
      // 就是 `contextList.ts` 的 `chapterWords` 那一把尺，直接调它，不在这里再抄一份（151-FE：
      // 从前这里抄的是「先读 `wordCount`」那一版，打了字数不跟着动，理由写在那边）。
      const words = chapterWords(chapter);
      // 号连着一起写（`chapterLabel`）。同一张清单上不许有两种写法：`contextList.ts`
      // 那边的选区、章纲、`chapterEntry` 的 title 与 sendTitle 都已经这么改了，手动
      // 加入某一章这一条是漏网的第五处。给模型看的要是光秃秃的「入司」，而同一份清单
      // 上别的条目写的是「第1章 入司」，它认不出这两个是同一章。
      const label = chapterLabel(work, chapter.id);
      return {
        ...common,
        id: addition.id,
        title: label,
        sendTitle: label,
        badge: `${words} 字`,
        detail: {
          kind: "chapter",
          chapterId: chapter.id,
          words,
          text: chapter.text,
          current: false,
          beatTitle: null,
          // 手动加进来的是整章：发出去的段号从 1 起（`numberedText`，单子 order-be-paragraph-markers）。
          firstParagraph: 1,
        },
      };
    }
    case "material": {
      const material = work.materials.find((item) => item.id === target);
      if (material === undefined) return null;
      return {
        ...common,
        id: addition.id,
        title: material.title,
        sendTitle: material.title,
        badge: "",
        /*
         * 盖掉 `common` 的「手动加入」，换成跟自动带出来的那一半一字不差的同一句
         * （`contextList.ts` 的 `materialSection`）。
         *
         * 资料行上那句小字回答的是「这张卡在这里派什么用场」。手工加进来的一张，用场
         * 跟它被自动带出来时是同一个——`applyContextOverrides` 会把钉住的 id 从自动
         * 那一半滤掉，所以同一张卡换成手工的之后，作者看见的应该还是那句话，而不是它
         * 忽然改口说「手动加入」。
         *
         * 「这是我自己加的」屏幕上另有两处在说：行首的 📌，和行尾的 ✕ 移除
         * （`VariantAWrite.tsx` 的 `ContextRow`），都由 `pinned` 带出来，不靠这个字段。
         *
         * **只动 material 这一支。** `setting` 有它自己那份三元式（`此刻正在改变` /
         * `手动加入`），`plan` / `text` / 卷纲章纲那几支照旧吃 `common`。
         */
        reason: material.useWhen ? `用于${material.useWhen}` : "",
        detail: {
          kind: "material",
          materialId: material.id,
          useWhen: material.useWhen,
          body: material.body,
        },
      };
    }
    case "note":
      // 这一段只收笔记，`note:` 开头的在上面按前缀截下了；别的形状的 id 记在这一段是账记歪了，不出一行（同目标找不到）。
      return null;
  }
}

/**
 * The count beside a heading, recomputed — unticking a chapter must move it.
 *
 * 三支：
 *
 * 1. `selection` 不报数；
 * 2. `text` 报的是字数（那一段的预算就是按字算的）；
 * 3. **块给了量词就用块的**（`hintUnit`，今天是「人」「拍」），其余照旧「N 项」。
 *
 * 第 3 支是 2026-09-19 补的。在那之前这里对除 `selection`/`text` 外**一律**重算成
 * 「N 项」，把块自己给的那句话（「4 人」「3 / 7 拍已写」）整个吃掉——那两行字从来没到过
 * 屏幕上。但块**不能直接给那个数**：块是构建时算的，作者勾掉一个人之后它不会动，而
 * 抬头上那个数要跟着动正是这个函数存在的理由（上面那句 `unticking a chapter must move
 * it`）。所以块只给量词，数在这里按**还勾着、且还在**的条目现数。
 */
function hintFor(section: ContextSection, entries: ContextEntry[]): string {
  if (section.id === "selection") return "";
  if (section.id !== "text") {
    if (section.hintUnit === undefined) return `${entries.length} 项`;
    const ticked = entries.filter((entry) => entry.included && entry.available).length;
    return `${ticked} ${section.hintUnit}`;
  }
  // 浮窗开着的节拍也住在这一段（F5）：它那一截正文同样算进这一段的字数。
  const words = entries.reduce(
    (sum, entry) =>
      entry.included &&
      entry.available &&
      (entry.detail.kind === "chapter" || entry.detail.kind === "beat")
        ? sum + entry.detail.words
        : sum,
    0,
  );
  return `约 ${words} 字`;
}
