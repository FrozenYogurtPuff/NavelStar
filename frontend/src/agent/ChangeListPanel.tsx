import { useThemeChoice } from "../appearance";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import type { WriteStatus } from "../api/writeQueue";
import {
  createHistoryVersion,
  getTombstone,
  rejectVersions,
  resetChangeItemPayload,
  revertChangeItem,
  setChangeItemStatus,
  type ChangeItemView,
  type ChangeSetView,
  type ChangeStatus,
} from "../api/writes";
import {
  conceptRemoveFace,
  existenceEnds,
  applicationOf,
  applyAtOccurrence,
  assess,
  assessUndo,
  awaitsDecision,
  proposalsInCardOrder,
  beatMoveNote,
  cardDescriptionKey,
  type ChangeApply,
  type ChangeVerdict,
  type Fields,
  foldChanges,
  type FoldSpot,
  type FoldStep,
  parseApplication,
  afterEarlierCards,
  createdIdOf,
  insertOf,
  paragraphTargetLabel,
  proposedText,
  ACT_WORD,
  cardNameParts,
  categoryNameOf,
  FAMILY_WORD,
  failedProposals,
  kindBadges,
  type ProposalFamily,
  settledShow,
  type SwappedCard,
  timeRemoveFace,
  type TombstoneRead,
  type UndoApply,
  type UndoWork,
  withPendingNames,
  type WorkText,
} from "../changeList";
import type { RemoteAdoptEnd, RemoteBatchUndoEnd, RemoteRun, RemoteUndoEnd, WriteRefusal } from "../session";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";
import type { AdoptSeen } from "../api/writes";
import { fetchUndoCheck, type UndoCheck } from "../api/collabManage";
import { adoptsOnBackend, chaptersTouchedBy, seenAtOccurrence, seenOf } from "../adoptRemote";
import { draftIssueLine, draftIssuesOf } from "../draftIssues";
import type { Structure } from "../manuscriptStructure";
import {
  isUnlocatable,
  liveAppliedTargetOf,
  liveChainTargetOf,
  liveTargetOf,
  type LiveApplied,
  type LiveFace,
  type LiveTarget,
} from "../liveTarget";
import { liveRevertTargetOf, liveThenTargetOf, type LiveThen } from "../liveThen";
import type { Work } from "../types";
import {
  decideCard,
  REROLL_DEFAULT,
  type AdoptBy,
  type AdoptEnd,
  type CardDecision,
  type CardHands,
  type LiveDeckHandle,
  type TogetherEnd,
} from "./cardDecisions";
import { readChangeList, wroteChangeList, type Freshness } from "./changeListReads";
import { AUTO_RUNNING_TITLE, useAutoRunning } from "./autoMode";
import { useAskBlocked } from "./roundRunning";
import { STILL_SAVING_TITLE, aiPayloadOf, dropProposalEdit, holdUntilListed, rememberProposals, useUnsavedProposalEdits } from "./proposalEdits";
import { HISTORY_WORD, inkTint, LINE_TINT, LINE_TINT_HOVER, STATUS_INK, STATUS_WORD, statusInk, type CardStatus } from "../statusWords";
import { planChains, type PlanChain } from "../planChain";
import { CardFaces, CardPeek, type CardView, Faces, facesFromDetail, markdownFacesOf, NO_VALUE, stopRow } from "./proposalFaces";
import { useFoldAnchor } from "./foldAnchor";
import { Chevron, Glyph } from "../ui";
import { ulid } from "../ids";
import { CopyButton, QUIET_ICON_BUTTON } from "../CopyButton";
import { proposalCopyText } from "./proposalCopy";
import { GLOBAL_LOCK_PROPOSAL_TITLE, LOCKED_PROPOSAL_TITLE } from "../lockView";
import { chainTogetherOf, headline, lockOfItem, needsAuthorOf, plainAdoptOf } from "./needsAuthor";
import { pointStillFits, rememberPoint, workFingerprint } from "./pointMemory";
import { familyOf, outcomeNoteShown, rootOf } from "./versionFamilies";
import { VersionDeck, VersionStub, type DeckPageInfo, type VersionDeckState } from "./VersionDeck";

/**
 * 变更清单 —— agent 提议改什么，作者逐条决定。
 *
 * 这一格只负责**说出来**和**收动作**；「这一条现在算什么情形」全部由
 * `changeList.ts` 的纯函数算好（`assess`），它脱离组件可测。判定逻辑不许在这里
 * 再算一遍：两份判定就是两个会各自漂的判定。
 *
 * 数据从两条 GET 来（`listChangeSets` / `listChangeItems`），不进写入链——
 * 清单写的是 `collab.sqlite3`，不是作品。条目状态那条 PATCH 同理（规格 §6.1）。
 * 规格 §6.7 禁的是**组件直接写作品**，那条路必须走 session；清单这一侧本来就没有
 * 乐观链可走，走链等于凭空造出一次「保存中」，而作者的正文一个字都没动。
 */
/**
 * 「点开这一条，在主界面上看」这条路。
 *
 * 面板**不持有**这份状态：屏幕归各个界面，点开一条是把那一块整个换掉 / 罩上影子，
 * 状态就得在会话那一层。
 *
 * ~~面板往上递的是 `ChangeApply` 本身~~——L4 起递的是 **L2 算好的整份落点**
 * （`liveTargetOf`）。上一版只递得动正文那两类（`ChapterApply` 是 `ChangeApply` 里
 * `to === "chapter"` 那一支），章、节拍那十二类根本凑不出「整章改完的样子」；而
 * 「这一条落在哪一页、拿什么画」已经有一份说法了，在 `liveTarget.ts` 里，这条路上
 * 再凑第二份，就会出现卡上说改这一处、主界面画到另一处而两边都不报错。
 *
 * **面板自己算这一份**（它手上就有判定层要的 `work`），不是收上层递下来的：这一行
 * 要不要做成可点的、点不动时那句理由说什么，都得在画这张卡的时候就知道。同一个纯
 * 函数、同一份 `work` 算两遍是同一个答案，不是第二份真相。
 */
export type ChangePreview = {
  /** 现在亮着的那一条。`null` = 没有人在预览。 */
  itemId: string | null;
  /** 点一条：没亮就亮起来，已经亮着的再点一下就是退出。 */
  toggle: (target: LiveTarget) => void;
  /** 熄掉。采纳走到终点、这一条从清单上消失，都走它。 */
  clear: () => void;
  /**
   * 点一张**已处理**的卡的 ↗：进 live、跳过去看它当时的改动（`liveThenTargetOf` 算好的那一份），只能看；正看着的就是它时再点一下熄掉（作者 10-29，
   * `session.recallChange`）。不给 = 已处理的卡不画 ↗。
   */
  recall?: (recall: { itemId: string; outcome: Exclude<ChangeStatus, "pending">; then: LiveThen & { work?: Work } }) => void;
  /**
   * 已采纳、照记录画不出来的那几类（fix1，作者 10-29「其它卡片同理」）要在内存里撤一次（`liveRevertTargetOf`）：撤的是这一份书（`book`，会话上真的那一份，
   * 不是看历史修改时换上的那一份），撤完照 `textOf`（接线层那一份 `workTextOf`）判。不给 = 这几类不画 ↗。
   */
  revert?: { book: Work; textOf: (work: Work) => WorkText };
  /** 亮着的那一条是已处理的卡 ↗ 进来看当时的改动的（`session.liveRecalled`）：它本来就不是待处理的，「收了口就熄」那道 effect 不熄它。 */
  recalled?: boolean;
};

/**
 * 写进作品之后才知道、由接线层在它出现那一刻交回来的东西（BU-F）。**面板给了哪一格，就是要哪一样**；没给的那一格
 * 接线层不去要。
 *
 * - `created`：新增类实际建出来的 id（提议里没铸、由接线层铸的那一个）。写之前就知道，同步交。
 * - ~~`tombstone`：删除类要墓碑（`?tombstone=1`，D54）；写落定、对账过了之后交回墓碑 id。只有采纳给这一格~~：要墓碑的只有那七类带墓碑的
 *   删除，采纳搬到了后端（第 1 批），后端删的时候自己要墓碑、自己拼记录（设计 5.2）。
 * - `restored`：复原删除（`restoreRemoved`）落定之后是放回去了，还是后端判「已经修改」（409 `already_modified`）。
 */
export type ApplyEcho = {
  created?: (id: string) => void;
  restored?: (outcome: "restored" | "modified") => void;
  /**
   * 拆 / 合那几类落地之后的回包（`{before, after}`，后端从库里回读的两份结构）。采纳记录原样抄它（`applicationOf` 的
   * `receipt.structure`），不自己拼。
   */
  structure?: (change: { before: Structure; after: Structure }) => void;
  /**
   * 挪时间点那一类落地之后当场对调了在场区间的那几张卡（EXP-BATCH3 单 10 · T6，`TimeMoveHost` 交回来的）：采纳记录记下它（`applicationOf` 的
   * `receipt.swapped`，合同 `timeMove.application`），撤回时照它认「对调回去」的那几张、不再弹框。
   */
  swapped?: (cards: readonly SwappedCard[]) => void;
};

/**
 * 名单里的类卡上「应用」「撤回」走后端那一趟（设计 `docs/ai-decide/design-adopt-on-backend.md` 4.1、5.3–5.5、第七节）：会话的 `openRemoteRun` /
 * `adoptRemote` / `closeRemoteRun` / `undoRemote`（落定、冻结、调后端、接书都在那里），外加调后端之前要问作者的那一道（`gate`：删章影响框，5.4；删时间点 /
 * 连内容删文件夹那个框，EXP-BATCH4 P1——按取消就什么都不发，不发 adopt、不打点）。
 */
/** 调后端前问作者那一道的返回（第 5 批，单子 order-adopt-b5，CONTROL 11-27 定 ②）：`false` = 取消；`true` = 放行；对象 = 放行并把确认字段并进 `seen`。 */
export type RemoteGateResult = boolean | Pick<AdoptSeen, "confirmInverted" | "dropValues">;

export type RemoteHands = {
  /** 开一趟。`batchId`：一起采纳两条以上时那一批的批号（见 `RemoteRun.batchId`）；单点「应用」不给。 */
  open: (batchId?: string | null) => RemoteRun;
  adopt: (
    run: RemoteRun,
    itemId: string,
    seen: AdoptSeen,
    chapters: readonly string[],
    batch: readonly string[] | null,
  ) => Promise<RemoteAdoptEnd>;
  close: (run: RemoteRun) => Promise<boolean>;
  undo: (itemId: string, chapters: readonly string[], confirmInverted?: readonly string[]) => Promise<RemoteUndoEnd>;
  /** 「撤回这一批」（BATCHDELETE 第 3 步，会话的 `undoRemoteBatch`）：后端倒着逐条撤、整批一个点，撞上撤不回的停在那一条（`stoppedAt`）。 */
  undoBatch: (batchId: string) => Promise<RemoteBatchUndoEnd>;
  gate: (apply: ChangeApply) => Promise<RemoteGateResult>;
  /**
   * 一趟「一起采纳」里要过 `gate` 的有两条以上时（多选「全部应用」108 条删章……）：开跑之前一次问完，只弹一个框（BATCHDELETE 第 0 步，
   * `batchDeleteAsk.ts`）。`asked` 是要问的那几条（删章、删时间点），`others` 是这一趟里另外几条。按取消回 `false`：这一趟一条都不采纳。
   */
  gateMany: (asked: readonly ChangeApply[], others: number) => Promise<boolean>;
};

/** `gate` 里要问作者的那两类（删章、删时间点 / 连内容删文件夹）。一趟里这两类有两条以上就开跑之前一次问完（`RemoteHands.gateMany`）。 */
const ASKS_BEFORE_ADOPT: ReadonlySet<ChangeApply["to"]> = new Set(["chapterRemove", "timePointRemove"]);

export type ChangeListPanelProps = {
  /** 当前钉住的那根脉络。换一根就是另一份清单。 */
  threadId: string;
  /**
   * 清单能碰到的那几样东西的**当前**文本。由外面传进来而不是在这一层查作品树——
   * 和 `CollabThread` 的 `lookupChapterName` 同一条理由：这一格不该知道作品树长什么样。
   */
  work: WorkText;
  /**
   * 时间轴那一头：作者现在停在哪一刻、那一刻各张卡另有哪份描述、以及任一时刻叫什么。
   *
   * 这份东西**不进判定层**：判定层不知道作者停在哪一刻，也不该知道（裁决 Q5）。
   * 它只用来在采纳前把落差说出来——**「这一条往哪一刻写」（`base.at`，判定层的事）
   * 和「作者现在看的是哪一刻」（这里，面板的事）是两件事**，说落差就是把这两件事
   * 摆在一起看。
   */
  timePoint: {
    /** 作者现在停着的那一刻。没停在任何时刻（屏幕上是初始那份）就是 `null`。 */
    now: { id: string; title: string } | null;
    /**
     * 「现在这一刻」各张卡另有的那份描述（`Concept.snapshots[时间点id]`），
     * 键用 `cardDescriptionKey` 拼。只收这一刻**自己那一份**：没有这个键就是
     * 「这一刻沿用初始的」，沿用的时候屏幕上和初始是同一份，没有落差可说。
     */
    cardOverrides: Record<string, string>;
    /** 任一时刻叫什么。查不到（比如已经删掉了）回 `null`，**不回 id 本身**。 */
    titleOf: (timeId: string) => string | null;
  };
  /**
   * 把一条改动写进作品。**只说写什么，不说怎么写**——怎么写是 `session.*` 的事
   * （`setDraftText` / `updateNode` / `writeCardText`），组件不许绕过它直接调
   * `writes.ts`（规格 §6.7）。
   *
   * 回 `false` = **这一笔没有写进去**，采纳到此为止。目前只有一种情形会回它：
   * 收窄登场区间那道门上作者按了取消（`ExistenceHost`）。回 `true` 不代表已经
   * 落盘——落没落盘看的是 `settleWork` 交回来的那一下，见 `adopt`。
   *
   * BU-F 起撤回那一笔也走它（`UndoApply`：多出「删掉那一刻的快照」「复原删除」两支），并多收一个 `echo`：写进去之后
   * 才知道的东西由接线层交回来，见 `ApplyEcho`。
   *
   * 回 `WriteRefusal` = 会话那一层看见某个条件、**一笔都没往链上放**（这一章正在拆 / 合、那一条已经不在了……，fe-frozen）：
   * 和 `false` 一样到此为止——不等落定、不发 PATCH / `…/revert`——另在卡上说为什么（`refusedSentence`）。**不许把它当
   * `true`**：链上挂着别的一笔时，`settleWork` 等的是那一笔，它落地就兑现 `true`，一个字没写也记成已采纳。
   */
  applyToWork: (apply: UndoApply, echo: ApplyEcho, by?: AdoptBy) => Promise<boolean | WriteRefusal>;
  /**
   * 撤回判定要看的整张作品（`changeList.ts` 的 `UndoWork`）：整组兄弟的先后、有没有孩子、钉在时刻上的东西——`work`
   * 是逐个对象查一眼的那一份，回答不了这些。采纳也拿它算采纳记录：按下那一刻一份、写落定之后一份（§4.4.2）。
   *
   * 和 `work` 一样由外面传进来：这一格不该知道作品树长什么样。
   */
  undoWork: UndoWork;
  /**
   * 有作者还没在「保留我的修改 / 改用最新内容」里选的保存冲突（BASECHECK，`session.conflicts` 不是空的）。撤回对着 `undoWork`（屏幕上那一份）判，
   * 这时屏幕上不是书里那一份：判成撤不回的不下结论（`look` 交 `null`，同墓碑还没读回来——摆「已经修改」是瞎说），选了以后照实说（单子 order-fix-1127-be 第 2 条）。
   */
  undecided?: boolean;
  /**
   * 让上面那一笔立刻发出去，**并且等它落定**（`session.settleWrites` → `writeQueue.settle`）。兑现 `true` = 这一刻链上
   * 挂着的那几笔全部进了包、期间一次失败都没有；`false` = 有失败；链上、合并器里什么都没有时同步交回 `null`——在这里
   * 算**没写**，见 `awaitWrite`。
   *
   * 采纳、撤回拿它当「写成了」的凭据——**这个方向是单向的：`adopted ⟹ 真落盘`，只会保守，不会撒谎。**
   *
   * ~~`flushWork: () => void` 只发不等，落没落盘看 `saveStatus` 先见 `saving` 再见落定~~：写那一趟要是在 React 下一次
   * 渲染之前就回来了，两次状态并成一次渲染，永远见不到 `saving`，采纳 / 撤回停在半空、卡一直 busy（fe-writeq，
   * CONTROL 2026-09-24；`change-apply.test.tsx`「写入回包早于下一帧渲染」那一组）。
   */
  settleWork: () => Promise<boolean> | null;
  /**
   * 名单里的类（采纳搬到后端，`adoptRemote.ts` 的 `ADOPT_ON_BACKEND`）走后端那一趟的几只手，见 `RemoteHands`。不给就一律照旧走前端那条路
   * （早先写下的夹具；不在名单里的类给了也照旧）。
   */
  remote?: RemoteHands;
  /**
   * 后端已经说采纳成了、清单还没读到的那几条（`session.adoptedAhead`：AI 的 `decide_proposals`、全自动替身）。读回来还是待处理的照已采纳画（`aheadOver`），
   * 卡、live 那一格、合成那一行读的都是叠好的这一份——不然接书和重读之间它对着新书判成「失败」。读回来不是待处理就照读回来的。不给就是一条都没有。
   */
  adoptedAhead?: ReadonlySet<string>;
  /**
   * 作品被整个换过几次（`session.workGeneration`，fe-frozen2 C）。`settleWork` 交回 `false` 时拿它分：按下那一刻记的数和此刻
   * 不一样，就是等的途中世界换了（还原、换回、导入之后重读）——在途的作废、排着的不发，失败横条跟着旧世界收掉了，卡上说
   * 「作品刚被整个换过一次」。不给就当它从没换过。
   */
  workGeneration?: number;
  /**
   * 写入链现在这一档。**只在按下那一刻读一次**：链上已经挂着一次没收场的失败，这一笔落没落盘就不可知了（`STRANDED`）。
   * 「写完了没有」不看它，看 `settleWork`。
   */
  saveStatus: WriteStatus;
  /** 「点开这一条，在正文上看」那条路。见 `ChangePreview`。 */
  preview: ChangePreview;
  /**
   * 「这一条读到了，落点是这个」——每一条**还待处理**的提议报一次（L10）。
   *
   * live 那一队要的是「可读 + 可定位」这一半（`session.noteProposalLocated`）；另一半
   * 「第 N 条到了」由 `CollabThread` 报。**两半合上了才入队**，理由写在会话里
   * `liveArrivedRef` 那一段上。
   *
   * `target` 为 `null` = 定位不住，照样报——状态机那一支会记在 `unlocatable` 上而不
   * 入队，卡上照旧说它自己的话。
   *
   * 走 `liveTargetOf` 而不是照 `apply` 自己凑一份：这一层本来就是这么给每张卡算落点的
   * （下面 `live`），凑第二份的下场是卡上说改这一处、主界面画到另一处。
   */
  /**
   * 协作栏里卡片从上往下的先后（会话的 `cardOrder`）。`ordered` 照它排集内的先后（`proposalsInCardOrder`）；不给 = 空表，集内按
   * `position`。
   */
  cardOrder?: ReadonlyMap<string, number>;
  onLocated?: (
    itemId: string,
    target: LiveTarget | null,
    derivedFromItemId: string | null,
    /**
     * 这一条在**卡片从上往下那一份次序**里排第几（`ordered` 的下标）。
     *
     * live 那一队按它排，不按「哪一条先变得可用」——两者不是一回事：一条先报「定位不住」、
     * 面板重读后再报「定得住」的，按后者算会掉到队尾（2026-09-20 复现过：卡片
     * `i1 i2 i3`，live 走成 `i2 i3 i1`）。
     *
     * **给名次而不是让那一侧自己排**：自己排就是第二份顺序，两处迟早分岔，而分岔了没人
     * 看得见。这一侧本来就owns那一份次序（卡片就是按它画的），带过去最省事也最结实。
     */
    rank: number,
    /** 这份清单是哪一次读回来的（`nextRead`）。会话拿它认旧消息。 */
    readAt: number,
    /** 这一条用不上（卡上写「失败」，`failedProposals`）：会话不把它排进 live 队列。 */
    failed?: boolean,
    /** 哪一类、卡上标题是什么：live 面板那张紧凑列表一行摆一个（作者 2026-09-23 P4）。和卡上那个标题同一个（`cardSubject`）。 */
    face?: LiveFace,
    /**
     * 哪一轮提的：这一条所在变更集的 id（就是那一轮的 id，`change_set.id = round_id`）。live 重算队列时拿它认「更早几轮里处理过的」
     * （作者 2026-10-12）。
     */
    round?: string,
  ) => void;
  /**
   * 「这一条已经有结论了」——作者应用 / 放弃过了，或者它被同组另一条顶掉了（L11 补）。
   *
   * **和 `onLocated` 是一对，缺了这一只 live 就只知道进不知道出**：`onLocated` 只报还
   * 待处理的那几条，处理掉的那一条从此再也不被提起，而它还留在 live 那一队里「没处理」。
   * 后果不是不解锁（那由别处兜着，见下），是**「下一处」会一头撞回它**——`neighbour`
   * 只跳过已经收口的那几条，于是作者按几次都走不到下一条。
   *
   * 屏幕当场解锁靠的是另一条路（`preview.clear()`：亮着的这一条不再 `pending` 就熄掉），
   * 那一条只收光标、不动队列。两件事都要做，缺一件都留一个坑。
   */
  /**
   * 这个面板**开始 / 结束**落定某一条（采纳：写进作品到记成已采纳；放弃：记成已拒绝）时各报一次：`kind` 为 `null` 是结束（落定了、没
   * 落成、面板卸了）。会话拿它认「这一条正在落定」——那一拍各个面板对着新正文重判它、报「定位不住」，不能照收（见会话里
   * `noteLocated` 那一段）。只有做这件事的那个面板报，别的面板不提这一条。
   */
  onSettling?: (itemId: string, kind: "adopt" | "reject" | null) => void;
  onSettled?: (
    itemId: string,
    /** 它现在是哪一档（`pending` 之外那五档）。 */
    status: Exclude<ChangeStatus, "pending">,
    /**
     * 已应用、而且对得上的那一条在主界面上怎么画「已应用」（淡一档）；别的是 `null`。
     * 走 `liveAppliedTargetOf`，画的是它自己记下的前后两版，不是跟当前正文重新比。
     */
    applied: LiveApplied | null,
    /** 同 `onLocated` 的 `rank`：卡片从上往下那一份次序。 */
    rank: number,
    /** 同 `onLocated` 的 `readAt`。 */
    readAt: number,
    /** 同 `onLocated` 的 `face`。 */
    face?: LiveFace,
    /** 同 `onLocated` 的 `round`。 */
    round?: string,
  ) => void;
  /**
   * 把一张卡登记给 live 胶囊（胶囊上批阅光标停着的那一条）。回收回登记的那一下。
   * 不给 = 胶囊上没有批阅按钮。
   */
  liveDeck?: (handle: LiveDeckHandle) => () => void;
  /**
   * 作者在**卡上**按了「应用」（「覆盖应用」「就用这一处」同）或「放弃」（~~理由框里那一颗~~，作者 10-11 起点一下就放弃）——按下去那一下、动手之前报一次（作者 2026-10-11：
   * 「点击对话中的那个卡片上的应用或者拒绝不会自动跳转，行为不一致」）。live 拿它照胶囊 ✓ ✕ 那样记下之后跳下一条待处理的（`session.tsx`
   * 的 `liveCardDecided`）。**只有卡上那几颗报**：胶囊 / live 面板走登记上去的入口（`liveDeck`），会话在那一头自己记。不给 = 没人在听。
   */
  onCardDecided?: (itemId: string, outcome: "adopted" | "rejected") => void;
  /**
   * 卡上「连同它依赖的那几条一起采纳」按下去那一下：交回一只「走完 / 停下时叫我」（规矩同胶囊 ✓✓，`session.tsx` 的 `liveCardTogether`）；
   * `null` = 不用叫。停下那一句照旧挂在这张卡上。
   */
  onCardTogether?: (itemIds: readonly string[]) => ((end: TogetherEnd) => void) | null;
  /**
   * 「协作对话管理」里那一份（EXP-BATCH15 单 35，作者 11-10）：
   *
   * - 连已删除那几轮（单删的、整条删的）提的清单一起读（`includeDeleted`，`changeListReads.ts` 另记一份）——删掉那几轮里已采纳的，在这里也能「撤回」，
   *   撤回照这一层原来那条路走（`undo` 那五步；名单里的类照旧走后端）；
   * - 已采纳的那几条问一遍后端撤不撤得回（`GET /change-items/{id}/undo-check`）。撤不回的「撤回」**灰着、写「已无法撤回」+ 原因**（后端那一句人话
   *   `plain`；不归后端撤的那几类照这一层自己的判定 `undoWhy`）——~~判不过就不摆按钮、只说「已经修改，无法撤回」~~（协作栏上照旧是那样）。
   *
   * 协作栏那几处不给。
   */
  manage?: boolean;
  // ~~`onRevealSettled`：已处理的卡上「在主界面看」~~——作者 2026-09-23：已处理的卡不再进 live mode。
  /**
   * 协作那一侧的活动计数（`session.collabActivity`）。**这个数一涨就重读一遍清单。**
   *
   * 作者原话：「变更清单应该是热刷新的，不要刷新按钮」。热刷新走的是事件，不是定时
   * ——定时刷新会在作者读到一半时把列表换掉，那条理由没有变（见下面 `reload` 的抬头
   * 和 §5.2 拒绝「定时存快照」）。`collabActivity` 报的是「agent 那边刚有一次工具回来
   * 了 / 刚跑完一轮」，也就是**真的可能刚生出新条目**的那几刻。
   *
   * 重读认「涨了」：挂载那一刻的数当成「已经见过」，于是重挂不重读（重挂那条路自己会读一遍）。~~不认具体的值~~——清单改成
   * 同一条对话共用一趟读之后（`changeListReads.ts`），这个数也是「要多新」的尺子：挂着的每张卡拿到的必须是**同一个数**
   * （`ChangeListTab` 给的都是「协作活动 + 做了决定」），一趟读记着它发出去时见过的最大值，够新的才共用。
   */
  activity: number;
  /**
   * 作者刚做了一个决定，**而且记上了**（状态那条 PATCH 回来是好的）：应用落定、放弃；一起采纳走的每一步各算一次
   * （每一步走的都是同一条采纳通路）。BU-F 起撤回成功也算。不传 = 没人在听。
   *
   * 导航条的琥珀点靠它重读（B4，D25）：没记上就不喊——喊了，导航条重读回来的还是 `pending`，白读一趟。
   *
   * **接了它，就得让 `activity` 跟着涨 1**（`ChangeListTab`：`changeDecisionCount`）。做决定的这张卡写完自己先发一趟读，把它
   * 算作已经看见了 +1 之后那一次（`afterWrite`），其余几张卡听到 +1 搭这一趟；接了却不涨，那个 +1 会被下一次真的动静（比如
   * agent 刚提了一条）认领，搭上一趟看不见那一条的旧读。
   */
  onDecision?: () => void;
  /**
   * 只画这一条。不传 = 画整份清单（「变更清单」那一格的老样子，一个字没变）。
   *
   * 作者 2026-09-09 实测提的第 12 条：「当工具使用了 propose* 后，直接在下方渲染卡片
   * 显示变更清单」。页边协作里那张卡走的就是这条口子——**卡片本身还是同一个
   * `Item`**，同一套判定、同一套按钮、同一条预览路。另画一套 diff 的话，同一条提议
   * 在两个地方会长成两个样，而作者没有任何办法知道该信哪一个。
   *
   * **读的还是整份清单，只是画一条。** 不按 id 去单独取一条：单取要么加一个后端
   * 端点，要么在这一层再写一套「这一条属于哪个 set」的推断，而清单本来就是按脉络
   * 读的、两个 GET 的事。代价说清：一轮里提了三笔，页边就有三份这样的面板，各读
   * 各的两个 GET。本波认了——它们读的是同一份东西，读回来内容一致，多的是请求数
   * 不是不一致的风险。
   *
   * 「一个变更集只打一个历史点」那道门（`ensurePoint`）在多份面板之间仍然成立：
   * 三道凭据里有两道不挑面板——**服务端回来的条目状态**（这个 set 里有没有
   * `adopted`），以及 `sessionStorage` 里那笔「打这个点的时候正文长什么样」的记忆
   * （同一个标签页里几份面板共用同一个 `sessionStorage`）。
   *
   * ~~`pointed` 那个 ref 只是再少发几次。~~ **这句话低估了它，2026-09-11 量出来的：**
   * 把 `pointed.current.has(...)` 那半行删掉，`ChangeListPanel.test.tsx` 里
   * `adopts the whole chain one item at a time, through the very same path` 当场红——
   * 「一起采纳」第二条动手的时候，第一条的 PATCH 还没转回条目状态，而第一条已经把
   * 正文改了、指纹跟着变了，前后两道凭据同时落空，一条链十条就是十个点。它挑面板
   * （只记本次挂载），但在链里它是**承重**的那一道。
   *
   * 已知那个洞（采纳没走到 `adopted` 就重挂）现在由记忆那道凭据兜着：正文一个字没动
   * 就沿用同一个点，正文动过才再打一个（作者 2026-09-11 裁决「记住，但正文变了就再
   * 存」）。剩下的口子方向仍在安全的一侧（多存一份，不是少存一份）。
   *
   * 一条读不回来 / 找不到的时候**要说出来**，见下面那两句话。
   *
   * **可选，因为画法有四种，一次给一种**（这一条 / `deckOnly` / `summaryOf` / `sameSpotOf`）；一种都不给，面板当场报错。
   * ~~不传就是整格清单~~：右栏「变更清单」那一段 2026-09-09 撤了（作者：「协作清单都撤掉」），整格那一路从此只剩测试在走，
   * CONTROL 2026-09-23 D 把它删了（理由写在面板末尾那一段）。产品唯一的调用方 `ChangeListTab` 在类型上必给一种。
   */
  onlyItemId?: string;
  /**
   * 一张卡都不画，只把这份清单上**每一条**的批阅入口登记给 live 胶囊（`liveDeck`）。
   *
   * 预览开着时的兜底（CONTROL 2026-09-23 返修 R1）：登记本来挂在卡上，卡没画出来胶囊就一颗按钮
   * 都没有——一轮切到「过程」页签时，那一轮的回复连同卡一起卸掉。和 `onlyItemId` 不同时给。
   */
  deckOnly?: boolean;
  /**
   * 一张卡都不画，只画「回复」里合起来那一行**折着时**摆的东西（`GroupSummary`）：这几条的类名与名字、依据、
   * 状态句。按这里给的次序（AI 提的次序）。和 `onlyItemId` / `deckOnly` 不同时给。
   */
  summaryOf?: readonly string[];
  /**
   * 和 `onlyItemId` 一起给：这一条是「回复」里「同一处」那一行展开之后的一步，这是它那一串（按提议次序）。卡据此画
   * **这一步自己**的「前→后」（`ItemPlace`）；接在别人后面、单独判成「目标已经找不到」的那一步，还给「连同它依赖的那几条
   * 一起采纳」。这一串此刻叠不成一处了（前面那一步已经处理掉了），就照一张普通的卡画。
   */
  sameSpot?: readonly string[];
  /**
   * 一张卡都不画，只画「回复」里「同一处」那一行**折着时**摆的东西（`SameSpotSummary`）：这一处、改了几次、最初 → 最后、
   * 状态句。按提议次序。和上面几种不同时给。
   */
  sameSpotOf?: readonly string[];
  /**
   * 和 `summaryOf` / `sameSpotOf` 一起给：那一行展开着，只画表头——类名 + 圈数（同一处那一张多一句「这一处被连着改了 N 次」）。
   * 每条一行的汇总、「最初 → 最后」、状态句都不画：展开的卡自己就说明了（作者 2026-09-24：「在展开时，上方综述卡片只显示卡片表头，
   * 不显示现在的归纳条目和X条已采纳·X条已拒绝」）。
   */
  summaryHeaderOnly?: boolean;
  /**
   * 「继续抽卡」（~~「在此基础上继续修改」~~，作者 2026-10-11）：作者在这一条卡上写的那句话（没写就是 `REROLL_DEFAULT`），送进对话（L7）。
   *
   * **这一层不发消息**：发送口是 `runtime.thread.append`，per-thread，
   * 只在 `CollabThread` 里边（裁决 Q3）。这里只交出「基于哪一条」和「作者写了什么」。
   * `itemId` 一路带到请求体的 `forwardedProps.derivedFromItemId`，后端据此把这一轮出的
   * 每一条提议都记上「由哪一版改出」。
   *
   * **「使用新版重做」走的也是这一条**（作者 09-18：「基于上一条提议修改，可以
   * 添加理由」——两处是同一件事，不做成两套）：那一句自带原文的话当由头接在作者写的话
   * 前面，一起发出去，同样带上 `itemId`。所以重出的那一版和被重出的那一条是同一处的两版，
   * 卡上互相跳得过去。
   *
   * 不传 = 这一格不摆那两个入口（历史那一处、测试里只看卡片长相的那几处）。
   */
  onRefine?: (itemId: string, text: string, knownVersionIds: readonly string[]) => void;
  /**
   * 版本卡组那一层（作者 10-28 继续抽卡几版并行；单子 order-fe-reroll-version-deck）：翻到哪一版、正在生成的那几页，会话里那一份（`VersionDeckState`）。
   * 只画一条的面板（`onlyItemId`）拿它把一家几版画成一张卡组；不给就照旧一条一张卡。
   */
  versions?: VersionDeckState;
  /**
   * 「看上一版 / 看新一版」：滚到侧栏里另一版那张卡并闪一下。
   *
   * 不传 = 两版互指那一行不画。**不退成一个什么都不做的按钮**：那样作者点了没反应，
   * 比没有这一行更糟。
   */
  onRevealItem?: (itemId: string) => void;
  /*
   * ~~`onCardTouched`：卡上五只手（应用 / 放弃 / 一起采纳 / 重新抽卡 / 撤回）、开框、reveal 动手之前先报一声，生成中这一轮算作者接手、停轮播（be 的
   * `270f75b`，作者 2026-10-14：「点击具体卡片时，停止 live mode 轮播」）~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在
   * 第一条。」没有轮播可停，这一声没人听了：入参和包在卡上那几只手外面的那一层原样撤回（`git apply -R`），各只手回到 `270f75b` 之前的样子。
   */
};

/**
 * 「同一处」里接在别人后面、自己单独判「找不到」的那一步，按钮旁那一句（§4.7）。**判定本身一个字都没改**：`assess` 照样回答
 * `missing`，采纳照样对着作者当前的作品算；这里换的只是说给作者听的那一句。
 *
 * ~~「这一条是接着上面那一条改出来的：它要改的那句话，要等上面那一条先被采纳才会出现。」~~——作者 2026-09-23 嫌卡上的判定句
 * 「太啰嗦抽象」，只留一句极短的。
 */
function stackedNote(index: number): string {
  return index === 1 ? "接在上一步后面" : `接在前 ${index} 步后面`;
}

/** 卡第二行：这一条动的那个东西的名字（标题名；没有就退到类名）。~~「类名：标题名」~~——类名由首行后两个 badge 说。 */
function cardSubject(item: ChangeItemView, work: WorkText): string {
  const parts = cardNameParts(item, work);
  return parts?.subject ?? parts?.name ?? item.kind;
}

/**
 * 「连同它依赖的那几条一起采纳」这一下：只给「同一处」那一行展开里、**接在别人后面**、而且自己单独判成「目标已经找不到」
 * 的那一步（§4.7）——它要改的那句话是前面几步写出来的。判定不是 `missing` 就不给：那说明它自己也站得住，照 `headline`
 * 那条路走。卡上那颗按钮和胶囊上的「应用」读的都是这一句（`Item`、`deckFacts`），两处给不给永远一致。
 */
function togetherOf(
  item: ChangeItemView,
  place: ItemPlace | undefined,
  verdict: ChangeVerdict,
): Extract<CardDecision, { kind: "adoptTogether" }> | null {
  if (place === undefined || place.index === 0 || verdict.outcome !== "missing") return null;
  return { kind: "adoptTogether", itemIds: [...place.needs, item.id] };
}

/** 「一起采纳」停下时那句话。`at` / `total` 从 1 数，是这一串里的第几步。 */
function togetherStopped(at: number, total: number, why: string): string {
  const rest =
    at === total ? "" : at + 1 === total ? `第 ${total} 步没有写。` : `第 ${at + 1}–${total} 步没有写。`;
  return `一起采纳停在第 ${at} 步：${why}。${rest}`;
}

/**
 * 「使用新版重做」发出去的那句话。
 *
 * 带上现在的那一段：agent 手上那份 `base` 已经旧了，只说一句「重提」，它多半会
 * 照着旧原文再提一遍一模一样的东西，作者就得在同一处再拒一次。
 */
function askAgainMessage(current: string): string {
  return `这一段我已经改过了，你那条提议按的是旧原文。现在是：\n\n${current}\n\n请照现在这一段重新提一次。`;
}

/*
 * ~~`Marks`（逐字着色）、`Summary` / `changeSummary`（「删 N 字 · 增 M 字 · 「…」」那一句）~~——B3 换成原型 D 的
 * 画法（`changeText.tsx` 的 `TextChange`）：文本族一律整段「前→后」，缺省按段、按句排（作者 10-07：只碎的那几句先红后绿；~~整条按判据
 * 自动选逐字还是上下对照，D6、D9~~），「逐字 / 对照」手动点了是整条。
 * 「能加载到正文上就在侧栏退成一句摘要」那条推翻（D4）：作者 2026-09-14 批的 D 在侧栏卡上就要看得见改了什么；
 * 长的那种另给「在正文里看」（D5）。逐字那一档的颜色仍然走 `markClass`，和版本对照同一处。
 */


/**
 * 结构族「使用新版重做」发出去的那句话。
 *
 * 和 `askAgainMessage` 同一个道理——只说一句「重提」，agent 会照它手上那份旧 `base`
 * 再提一模一样的东西。只是这一族要带的不是一段正文，是那几个字段现在的值。
 */
/**
 * 拆 / 合那几类「使用新版重做」那句话：不带字段值——变的可能是正文、节拍、引用、同卷的章里任何一处，挑一格
 * 摆出来反而误导 agent 只看那一格；它自己去读现在的结构。
 */
const ASK_AGAIN_STRUCTURE =
  "这一条我已经改过了：你那条提议之后，涉及的章节正文或结构变了，照旧的结构拆 / 合会弄错地方。请照现在的样子重新提一次。";

function askAgainFields(before: Fields): string {
  const lines = Object.values(before).map((field) => `${field.label}：${field.value ?? NO_VALUE}`);
  return `这一条我已经改过了，你那条提议按的是旧的。现在是：\n\n${lines.join("\n")}\n\n请照现在的样子重新提一次。`;
}

/** 一处命中的上下文。作者要能一眼认出哪一处是他要的那一处，所以前后都留着。 */
function Occurrence({
  before,
  hit,
  after,
}: {
  before: string;
  hit: string;
  after: string;
}) {
  return (
    <p className="font-serif text-[14px] leading-7 text-(color:--c-8b8177)">
      {before}
      <span className="rounded bg-(color:--c-f0ead9) px-0.5 text-(color:--c-5a5149)">{hit}</span>
      {after}
    </p>
  );
}

const BUTTON =
  "rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:opacity-40";

/**
 * 卡上那一行按钮：比 `BUTTON` 收一档（作者 2026-09-23：「侧边卡片的预览面积进一步缩小」），应用 / 放弃 / 继续抽卡
 * 在一张侧栏卡的宽度里排得成一行。~~应用 / 放弃 / 改一改 / 在此基础上修改~~（作者 2026-10-11 后两颗合成「继续抽卡」）。
 */
/** 弱一档的字按钮（卡组里的「舍弃全部」：不抢「应用本版」）。 */
const WEAK_CARD_BUTTON = "rounded px-1 py-1 text-[12px] text-(color:--c-a0958a) transition hover:text-(color:--c-5c554e) disabled:cursor-not-allowed disabled:text-(color:--c-c9c2b8)";

const CARD_BUTTON =
  "rounded-md border border-(color:--c-d8cfc4) bg-white px-2 py-0.5 text-[12px] leading-5 text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:opacity-40";

/**
 * 带图标的那几颗（作者 11-05：「覆盖应用是红色背景对勾icon，使用新版重做是绿色背景对勾icon，所有的继续抽卡都加上重试icon，放弃加上垃圾箱icon」）。
 * 图标在字前面（`Glyph`，`aria-hidden`），按钮的名字还是那几个字。排法同「✓ 开始撰写」（`handoffParts.tsx` 的 `GO`）：`inline-flex`、间距 4px。
 * 「应用」那一颗作者没提，照旧是 `CARD_BUTTON`。
 */
const CARD_ICON_BUTTON = `inline-flex items-center gap-1 ${CARD_BUTTON}`;

/**
 * 「覆盖应用」「使用新版重做」的底色：卡上逐字对比那一对（删除红、新增绿：`diff.ts` 的 `diffTint`；底、边、悬停同 live 影子和 diff 开关那几处，
 * `liveShadowUi.tsx`、`DiffViewPicker.tsx`），不另造颜色。字和图标在底上：红那一颗用同一族深一档的 `#8a4b4b`（`WorldSettingRail` 删设定那一块用的
 * 就是这一组）——删除红原来那个字色 `#9c4c4c` 在悬停底上只有 4.17:1；现在 `#8a4b4b` 在底上 5.22:1、悬停底上 4.65:1。绿那一颗 `#2f6b41` 在底上
 * 5.36:1、悬停底上 4.82:1。键盘焦点一圈同色描边；灰掉（自动模式在跑、正在落定、锁着）同别的几颗淡到 40%，再去掉颜色，一眼是灰的。
 * 界面外框只有一套亮色（`index.css` 抬头；「夜间」只换正文那一列），没有深色那一套要配。
 */
const CARD_TONED_BUTTON =
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[12px] leading-5 transition focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-40 disabled:grayscale";
const OVERWRITE_BUTTON = `${CARD_TONED_BUTTON} border-(color:--c-e3bcbc) bg-(color:--c-f6e0e0) text-(color:--c-8a4b4b) hover:bg-(color:--c-efd2d2) focus-visible:outline-(color:--c-8a4b4b) disabled:hover:bg-(color:--c-f6e0e0)`;
const REDO_NEW_BUTTON = `${CARD_TONED_BUTTON} border-(color:--c-a8cdb4) bg-(color:--c-dff0e2) text-(color:--c-2f6b41) hover:bg-(color:--c-cfe6d4) focus-visible:outline-(color:--c-2f6b41) disabled:hover:bg-(color:--c-dff0e2)`;


/**
 * 一条卡底下那句「这里有事要交代」的长相。落差、`STRANDED`、`NO_POINT`、`UNSAVED` 都用它。
 *
 * 和它并排的还有一句中性的小字（「将追加到本章末尾」，`text-[#81766d]`）——那是
 * 交代去向，不是提醒。分成两种颜色就是为了让作者一眼看出哪一句需要他做点什么。
 *
 * **红是红，但不是 `markClass("removed")` 那个红。** 那一个是「删掉的字」这一小段
 * 的底色＋前景＋删除线，配的是 `#f6e0e0` 的底；这三处是正常底色上的 12px 提示句，
 * 没有底色也没有删除线，只是**前景色恰好同一串十六进制**。哪天为了在 `#f6e0e0`
 * 上看得清而把删除色调深，这三句不该跟着走。两个语义，各留各的一份。
 */
const WARN_NOTE = "mt-2 text-[12px] leading-5 text-(color:--c-9c4c4c)";

/**
 * 读不出来那一档里的「再读一次」。
 *
 * **正常态一颗按钮都没有。** 作者原话：「变更清单应该是热刷新的，不要刷新按钮」。
 * 从前那颗常驻的「刷新」是在补一个洞——那时候没有谁在 agent 刚提完之后推给这一格
 * （见 `activity` 那条 prop），作者盯着这一格时新条目没有任何一条路能上屏。洞现在
 * 由 `activity` 补上了，按钮跟着走。
 *
 * **失败那一档留下来**，因为它在那里问的是另一件事：清单一次都没读回来的时候，屏幕
 * 上除了一句「清单没读出来」什么都没有，`activity` 也帮不上忙——agent 那边可能根本
 * 没在跑。少了这一条，作者手上一条路都没有，只能整页刷新。`reload` 读成了会把那句
 * 提示清掉。
 */
function RetryRow({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="mt-2">
      <button type="button" className={`inline-flex items-center gap-1 ${BUTTON}`} onClick={onRetry}>
        <Glyph name="reroll" />
        再读一次
      </button>
    </div>
  );
}

/*
  ~~`SETTLED`：已经收了口的那几档说什么（已采纳 / 已放弃 / 已作废 / 已过期 / 已撤回）~~——并进了卡首行第一个 badge 的 `STATUS_WORD`
  （待处理和别的几档同一个位置、同一种样式；已放弃改叫已拒绝，作者 2026-09-23）。
*/

/**
 * 撤回的几句话（design D3 修订那一串，§4.2.3、§4.2.5）。**措辞只在这里组装。**
 *
 * 打「撤回变更前」那个点没成功，说的也是 `UNDO_UNWRITTEN`：那时作品一个字没动、清单也没动，「没写进去，可以再点一次」
 * 句句属实，不另造一句作者没见过的话。
 */
const UNDO_MODIFIED = "已经修改，无法撤回";
/**
 * 「协作对话管理」里撤不了的那一条，「已无法撤回：」后面那半句的兜底（单 35：「撤回」灰着、写「已无法撤回」加一句为什么）。这一层判不过的那几支
 * （`assessUndo` 里不带 `why` 的 `MODIFIED`）说的都是同一件事：采纳写进去的那一处后来又改过了，或者那一处（那一章、那张卡……）已经不在了。
 */
const UNDO_BLOCKED_WHY = "采纳之后这一处又改过了，或者已经不在了";
/**
 * 合并那两类「撤回」旁边那一句（`design-proposal-cards.md §9.1` 第 3 条，CONTROL 定、作者可改）：改名、挪章撤回的是一件
 * 小事，合并撤回的是一整片结构，不说一句作者按下去才知道范围有多大。**只跟着按钮出现**——「已经修改，无法撤回」那一档
 * 没有按钮，说「撤回会……」就是在说一件做不了的事。
 */
const UNDO_SCOPE: Readonly<Record<string, string>> = {
  "chapter.merge": "撤回会把这几章拆回原样",
  "beat.merge": "撤回会把这几个节拍拆回原样",
};
/** 「撤回」那一下先问的这一句；历史时间线上 AI 删的那一条「拿回」就是这一个动作，问同一句（单 31 第一步）。 */
export const UNDO_CONFIRM = "撤回这一条？作品会改回采纳之前的样子。";
const UNDO_UNWRITTEN = "撤回没写进去，可以再点一次";
/*
  ~~「作品已经改回去了，但清单上没记成已撤回」~~：撤回之后卡回到待处理（作者 2026-09-23），「已撤回」
  这一档作者从此看不到，拿它说事就是一句对不上屏幕的话。卡上此刻写的是「已采纳」，照实说。
*/
const UNDO_UNRECORDED = "作品已经改回去了，但清单上还记着已采纳";

/**
 * 一条已采纳的条目上，撤回走到一半停下时留的那句话。
 *
 * - `modified`：判定不过、或复原接口回 409——「已经修改，无法撤回」，没有按钮；
 * - `unwritten`：点没打成、或写没落盘——作品没动，按钮还在，再点一次；
 * - `unrecorded`：作品已经改回去了、记账没成（D52）——**不再给按钮**，再点就是把作品再改一遍。
 */
type UndoNote = "modified" | "unwritten" | "unrecorded" | { refused: string };

/*
  ~~`ItemEdit`：「改一改」，作者就地改写一条提议——一条 `PATCH …/payload`，不产生新版本，后端只把 `editedByAuthor` 立起来~~。
  作者 2026-10-11：「卡片上的『改一改』和『在此基础上修改』合并为『重新抽卡』」——这条路从卡上撤了（CONTROL 定：撤的是卡上那颗按钮和
  那个改写框；后端 `PATCH …/payload` 不动，`setChangeItemPayload` / `withProposedText` 留着；已经改过的卡照旧带「作者已改」）。
  连带撤掉的还有「一个字没改就别发 PATCH」那道 `samePayload`（只为这个框守）。原文在 git 历史里。
*/

/**
 * 「继续抽卡」那个框（作者 2026-10-11；原来是「在此基础上继续修改」，L7，作者 09-17）：把一句话交给 AI 再出一版，**一定产生新的一条**，
 * 新旧两版并排摆着，采纳一版另一版自动作废。那句话**可以不写**：不写就发 `REROLL_DEFAULT`。
 *
 * ~~和 `ItemEdit`（「改一改」）长得像，做的是相反的两件事，别合成一个：合成一个的话，作者按下去之前不知道自己会得到哪一种结果~~
 * ——作者 2026-10-11 要合：「卡片上的『改一改』和『在此基础上修改』合并为『重新抽卡』，点击时输入可选文本框」。合的办法是撤掉「改一改」
 * 那一条（作者自己动手改），只留这一条（让 AI 再出一版），所以按下去得到的永远是新的一版，上面那个担心不再成立。
 */
type ItemRefine = {
  /** 框开在哪一条上。`null` = 没开。同时只许开一个。 */
  itemId: string | null;
  /** 框里写着什么。受控值，父层持有——同 `ItemEdit`，`Item` 挂不住 hook。 */
  text: string;
  /**
   * 这一次开框的由头：`""` = 作者自己点的「继续抽卡」；非空 = 「使用新版重做」那一句（自带现在的原文），发的时候接在作者写的话
   * 前面。
   *
   * 两处共用一个框，不做成两套——作者 09-18 说的是同一件事（「基于上一条提议修改，可以
   * 添加理由」）。框上的话跟着由头变，见 `Refine`。
   */
  lead: string;
  begin: (item: ChangeItemView, lead?: string) => void;
  change: (text: string) => void;
  cancel: () => void;
  /**
   * 把一句话（和由头）当成「继续抽卡」发出去。**卡上框里那颗「继续抽卡」和胶囊上的「继续抽卡」都走它**（经 `decideCard`），
   * 不各拼一份——没写字时替作者补那一句（`REROLL_DEFAULT`）也只在这里补。
   */
  submit: (item: ChangeItemView, text: string, lead: string) => void;
};

/** 作者对一条条目能做的事。执行归面板顶上那一层，这里只是把按钮摆出来。 */
type ItemActions = {
  /**
   * 这一页只能看（`useBookElsewhere`，单子 order-fix-readonly-import）时，会写的那几颗悬停那一句；能写是 `null`。卡上的应用、放弃、继续抽卡、重做、
   * 撤回、恢复 AI 原稿都按不下去（同自动模式在跑那一套：`busy` / `autoTitle`）。
   */
  elsewhere: string | null;
  adopt: (item: ChangeItemView, apply: ChangeApply, occurrence?: number) => void;
  /*
    ~~`adoptTogether` 在这里单列一只~~：「连同它依赖的那几条一起采纳」卡上那颗按钮和胶囊上的「应用」要走同一个口子
    （CONTROL 2026-09-23 C），搬进 `hands`、经 `decideCard` 分派（`{ kind: "adoptTogether" }`）。
  */
  /**
   * 「一起采纳」上一次停在哪儿：挂在点下去的那张卡上（`card`），一句话说清停在第几步、为什么。重新点一次、或者一路走完就清掉。
   *
   * 链是在点下去那张卡的面板里跑的，前面几步的卡各有各的面板——停在第 1 步的那几句（`NO_POINT`、`STRANDED`）记在这一份
   * 面板上，可这一份只画点下去的那一张。所以停下的理由要跟着这一句说出来。
   */
  togetherStop: { card: string; text: string } | null;
  /** 这份清单里判成「失败」的那几条（`failedProposals`）。卡上写「失败」、灰暗、不摆应用 / 放弃。 */
  failed: ReadonlySet<string>;
  /**
   * 「协作对话管理」里（`manage`）这一条是不是已删除那几轮提的（单删的一轮、整条删掉的对话；`ChangeSetView.deleted`，单 35）。是的话待处理的卡**只读**：
   * 不摆「应用」「放弃」「继续抽卡」，「就用这一处」灰着，卡上一行「撤回删除后可以处理」（DELETEDRO，CONTROL 11-11）——从作者删掉的对话里往书里写、
   * 往已删除的对话里再开一轮（后端 409 `thread_deleted`），都不是作者删它时想要的。已采纳的照旧能「撤回」（单 35 原样）。协作栏那几处恒 false。
   */
  inDeletedRound: (item: ChangeItemView) => boolean;
  /**
   * 挂在这条对话里待定的新故事线 / 新节点上的那几条新节点（C1 1.2，`planChain.ts`）：链叠得起来的，「应用」就是连同链上那几条一起
   * 采纳；依赖的那条放弃了的，采纳不了、卡上说为什么。
   */
  chains: ReadonlyMap<string, PlanChain>;
  /**
   * 放弃这一条。点一下就放弃，不带理由（作者 2026-10-11）。~~`note`：作者顺手写的那句为什么（P2）~~。`onEnd`（可选）：落定那一下回一次成没成
   * （替自动模式放弃的那一下等它，`rejectForAi`）。
   */
  discard: (item: ChangeItemView, onEnd?: (end: AdoptEnd) => void) => void;
  /** 正在等结果的那一条。等着的时候不许再点第二下。 */
  busyId: string | null;
  /**
   * 按下去到落定之间的那一条、正在做的那一件（采纳 / 放弃）。胶囊、live 面板上那一颗按钮照它转圈（`LiveDeckHandle.working`）。
   * 采纳读 `adopting`（按下去到 `finish`）；放弃读 `discarding`（放弃那一趟 PATCH 加重读）。
   */
  settling: { itemId: string; kind: "adopt" | "reject" } | null;
  /** 写进作品了、状态却没记上的那几条。见 `STRANDED`。 */
  stranded: readonly string[];
  /** 因为历史点没存下来而**根本没动手**的那几条。见 `NO_POINT`。 */
  noPoint: readonly string[];
  /** 写入落定了、没落盘的那几条。见 `UNSAVED`。 */
  unsaved: readonly string[];
  /** 会话那一层一笔没写的那几条 → 卡上那一句（`refusedSentence`）。 */
  refused: Readonly<Record<string, string>>;
  // ~~`edit: ItemEdit`~~：「改一改」从卡上撤了（作者 2026-10-11，见 `ItemRefine` 上头）。
  /**
   * 作者在 diff 上直接改了、还没存上的那几条（作者 10-15 第 4 条，`proposalEdits.ts`）：「应用」按不下去——采纳写书用的是条目现在那一份，没存上的字
   * 不在里面。存上了（卡重读回来）就又能按。
   */
  unsavedEdits: ReadonlySet<string>;
  /** 恢复 AI 原稿（`POST …/payload/reset`，作者 10-15 第 4 条）。卡上那颗「恢复 AI 原稿」。 */
  resetToAi: (item: ChangeItemView) => void;
  /**
   * 「继续抽卡」（作者 2026-10-11；原「在此基础上继续修改」，L7）。`null` = 上层没接这条路，卡上不摆这个入口。
   */
  refine: ItemRefine | null;
  /*
    ~~`lineage`：这一条的上一版 / 新一版是哪一条（L7），只认 `derivedFromItemId`~~——作者 10-28 起一家几版收进一张卡组（`VersionDeck`），认哪一家
    只认后端那两格（`versionRootId` / `versionNumber`）。
  */
  /** 滚到侧栏里另一版那张卡并闪一下。`null` = 上层没给这条路，互指那一行就不画。 */
  reveal: ((itemId: string) => void) | null;
  /**
   * 一条「已作废」的，是被哪一条顶掉的：同组、或者同一条血缘上**此刻采纳着**的那一条（后端采纳时就是按这两样顶的，
   * `change_set.update_status`）。**只认此刻真在这份清单里的**；找不到是 `null`，卡上就不摆「看那一版」。
   */
  supersededBy: (item: ChangeItemView) => string | null;
  /*
    ~~`rejecting` / `beginReject` / `cancelReject`：「放弃」先开一个可选的理由框（作者 2026-09-23 P2，`RejectNote`）~~——作者 2026-10-11：
    「放弃取消可选理由，点击放弃后直接放弃，不再要求填写理由」。点「放弃」就是放弃。
  */
  /** 真正去做那几件事的手，按主意分派走 `decideCard`（卡和胶囊共用那一个口子）。胶囊那一份登记（`LiveDeckSlot`）用它。 */
  hands: CardHands;
  /**
   * **卡上那几颗按钮**用的手：同 `hands`，只是应用 / 放弃 / 一起采纳在动手之前先报给 live（`onCardDecided` / `onCardTogether`），好照胶囊
   * ✓ ✕ 那样跳下一条待处理的（作者 2026-10-11：「行为不一致」）。胶囊那一路不走它：会话在登记表那一头自己记（`wrapLiveDeck`），两头都报就
   * 是同一下记两遍。
   */
  cardHands: CardHands;
  /**
   * 把这一张卡登记给 live 胶囊（胶囊上批阅光标停着的那一条）。回收回登记的那一下。
   * `null` = 上层没接胶囊。
   */
  liveDeck: ((handle: LiveDeckHandle) => () => void) | null;
  // ~~`revealSettled`：已处理的卡上「在主界面看」，进入 live 预览~~——作者 2026-09-23 不再让已处理的卡进 live，点它走 `reveal`。
  /** 「在正文上看这一条」。挂在这里，`Item` 就不必比别人多收一个 prop。 */
  preview: ChangePreview;
  /**
   * 已采纳那一条在内存里撤掉、照撤掉之后那一份画（`liveRevertTargetOf`，fix1）：面板这一层拿着墓碑（删除类撤回时要的那几份）和撤回判定（后来又改过 →
   * `moved`），交给卡。上层没给 `preview.revert`，或者撤不出来，是 `null`。
   */
  recallRevert: (item: ChangeItemView) => (LiveThen & { work: Work }) | null;
  /** 已采纳那一档的撤回（BU-F）；`run` 也收已拒绝的那一条（作者 2026-10-11，`rejectionUndoable`）。 */
  undo: {
    /**
     * 这一条现在是哪种长相（§4.2.5）。判定是 `assessUndo` 现算的，这里不再算第二遍。
     * `null` = 还不知道：删除类的墓碑还没读回来，先什么都不摆——摆「已经修改」是瞎说，摆按钮是替它打包票。
     */
    look: (item: ChangeItemView) => "revertible" | "modified" | null;
    /** 撤回走到一半停下时留的那句话。 */
    note: (itemId: string) => UndoNote | null;
    /**
     * 撤不回的**理由**（`assessUndo` 给的那一句，提议卡 fe-newkinds）：撤回会连带删掉后来挂上去的东西、或者那一组成员变了。
     * `null` = 没有专门的理由，卡上照旧说「已经修改，无法撤回」。
     */
    why: (item: ChangeItemView) => string | null;
    run: (item: ChangeItemView) => void;
    /**
     * 「协作对话管理」里（`manage`）撤不回的那一条为什么撤不回——非 `null` 时卡上「撤回」灰着、写「已无法撤回：…」。协作栏那几处恒为 `null`。
     */
    blocked: (item: ChangeItemView) => string | null;
    /** 这一条在哪一批（BATCHDELETE 第 3 步）：已采纳、走后端的那几类、一趟一起采纳两条以上的才有；还没问回来、不在哪一批是 `null`。 */
    batch: (item: ChangeItemView) => BatchMembership | null;
    /** 「撤回这一批」：整批倒着撤，撞上撤不回的停在那一条，卡上说停在哪、为什么、前面的撤回了（`batchUndoStopped`）。 */
    runBatch: (item: ChangeItemView) => void;
  };
};

/**
 * 作品写进去了、清单状态没记上——这句话必须说出来（裁决 Q9，`design.md §4.4` 的
 * 安全退化落到界面上）。
 *
 * 两个库，一条写入链。链上挂着一次没收场的失败时，这一条的作品写入照发，但
 * 「它到底落没落盘」已经不可知了，`adopted` 就不能记——记了就是撒谎。
 * 而只字不提也不行：作者会以为这一条根本没动过。
 *
 * **不加跨库事务，不加本地补偿状态。**（§4.4 原文：「否则以后一定有人来加一个
 * 跨库事务」。）作者按提示再点一次，那才是真正把两边对齐的路。
 */
const STRANDED =
  "这一条已经写进作品了，但清单状态没记上；再点一次采纳会撞上「原文已变」。";

/**
 * 历史点没存下来 —— 这一条**一个字都没动**（§六之二 裁决 2）。
 *
 * 历史点是为「回得去」而存在的（`08-25-history-versions/prd.md:17` 那四个自动
 * 事件的第一条就是「应用变更集之前」）。存不下还照样动手，等于把那扇门关上了
 * 还告诉作者门开着。
 *
 * 措辞里**点名是历史点**，不含混成一句「保存失败」：这两件事的下一步不一样——
 * 写入失败要看横条、可能自己重发；历史点失败是这一条压根没开始。
 * 这一句不归 §4.1 管：§4.1 管的是写入链的失败措辞（`WriteErrorNotice` 那一句），
 * 而历史点不进写入链，横条上根本不会有它。
 */
const NO_POINT =
  "采纳前要先存一个「应用变更前」的历史点，这一步没成功，所以这一条没有写进作品、也没有记成已采纳。可以再点一次。";

/**
 * 采纳那一笔写入落定了、但没落盘（`settleWork` 交回 `false`），或者根本没往链上放东西（交回 `null`，见 `awaitWrite`）。卡回到
 * 待处理，「应用」还在（CONTROL 2026-09-24：「卡上说清失败，不能永远 busy」）。
 *
 * **只说这一条落在哪儿，不说为什么**：为什么没存上、能不能重试，是失败横条那一句（§4.1，措辞只在 `writeQueue` 那一处
 * 组装）。和「一起采纳」停在某一步时那半句是同一句话（`adoptTogether`）。
 */
const UNSAVED = "这一条没有写进作品、也没有记成已采纳。";

/**
 * 会话那一层一笔没写（`WriteRefusal`，fe-frozen）时卡上那一句。前半句是会话给的「此刻是什么情形」，后半句这里按采纳 / 撤回补：
 * 等一会儿就好的（冻结）说「等它存好再应用 / 撤回」（CONTROL 2026-09-25 给的大意），等也没用的照 `UNSAVED` 那样说清没写。
 * 卡回到可以再点的样子——等它存好再点，照判定层那时的结果走。
 */
/**
 * `applyToWork` 自己抛了（fe-frozen2 D）。接线层那几个算槽号 / 整组先后的函数（`slotFor`、`chapterOrderFor`……）落点找不到就抛
 * ——判定层本该先挡住，可撤回那条路判定之后要等「撤回变更前」那个点打完，读的是那时最新的作品：落点在这段空档里没了，就抛。
 * 从前它抛在 `void (async …)()` 里，`finish` / `stop` 一次都不叫：卡一直 busy，「一起采纳」在等 `landed`，永远等不到。
 * 这几处抛都在往链上放任何一笔之前（算槽号是参数），所以当「没写」收场；说不出更具体的原因，就只说是这一步出了意外。
 */
const ADOPT_THREW: WriteRefusal = { why: "写进作品那一步出了意外", wait: false };
const UNDO_THREW: WriteRefusal = { why: "写回作品那一步出了意外", wait: false };

/**
 * 按下「应用」到真正写之间作品被改过，重判下来这一条不能照原样写了（fe-stale）。
 */
const STALE: WriteRefusal = { why: "按下「应用」之后这一处又被改过了", wait: false };
const STALE_SENTENCE = "按下「应用」之后这一处又被改过了，这一条没有写进作品、也没有记成已采纳。看一眼再应用。";
/**
 * 撤回那一侧同一件事（fe-stale-undo）：判定做在打「撤回变更前」那个点之前，那一次往返里作品被改过，写回之前重判判成撤不回了。
 * 仍是「已采纳」，卡此刻摆的是「已经修改，无法撤回」。
 */
const UNDO_STALE_SENTENCE = "按下「撤回」之后这一处又被改过了，撤回没有写进去。看一眼再撤。";

/**
 * **写之前对着最新的作品重判一次**（fe-stale，CONTROL 2026-09-25）。采纳按下去之后要先打「应用变更前」那个历史点（一次往返），
 * 这段空档里作品可能被别处改过（另一张卡、作者自己）。~~用按下那一刻判出来的 `apply`~~——正文那几类的 `apply` 带的是按那一刻
 * 正文算好的**整章**，写进去就把空档里改的字盖掉；挪动那几类槽号、整组先后照那一刻的作品算，落错位置、或者整组缺一章被后端拒
 * （修之前实跑，见 `change-apply.test.tsx`「fe-stale」那一组）。
 *
 * 交回这一刻该写的 `apply`；`null` = 不能照原样写了，停下说一句（`STALE_SENTENCE`），卡回到它此刻的样子：
 *
 * - 此刻判成 `ready`：用此刻判出来的那一份（整章正文按此刻的正文重算）。
 * - 此刻判成能采纳的 `drifted`：**只在按下那一刻也是 `drifted` 时照写**——作者对着「原文已变」按的是「覆盖应用」，此刻还是原文已变，
 *   他知道。按下那一刻是 `ready`、空档里才变的，他没看见这一变，停下让他看一眼（卡上此刻摆的就是「原文已变」和「覆盖应用」）。
 * - ~~此刻判成 `ambiguous`：按下那一刻也是、而且那一章正文从那一刻到现在一个字没变，照作者指的那一处写~~：只有正文替换判得出它，第 4 批搬到了
 *   后端（单子 order-adopt-b4；后端照 `seen` 里的第几处 + 那一章正文的指纹核，`seenAtOccurrence`），这条老路走不到了。
 * - 其余（目标没了、认不出、拆 / 合那种不给采纳的 `drifted`）：停。
 */
function applyNow(item: ChangeItemView, clicked: WorkText, now: WorkText): ChangeApply | null {
  const fresh = assess(item, now);
  if (fresh.outcome === "ready") return fresh.apply;
  const then = assess(item, clicked);
  if (fresh.outcome === "drifted") return then.outcome === "drifted" ? fresh.apply : null;
  return null;
}

/** 等写入落定的途中作品被整个换掉了（fe-frozen2 C）：那一笔作废。前半句同 `WriteRefusal.why`，后半句照 `refusedSentence`。 */
const WORLD_REPLACED: WriteRefusal = { why: "作品刚被整个换过一次（还原或导入）", wait: false };

export function refusedSentence(refusal: WriteRefusal, verb: "应用" | "撤回"): string {
  if (refusal.wait) return `${refusal.why}，等它存好再${verb}。`;
  return verb === "应用" ? `${refusal.why}，这一条没有写进作品、也没有记成已采纳。` : `${refusal.why}，撤回没有写进去。`;
}

/**
 * 撤回名单里那一条时要冻住的那几章：
 * - 撤回删节拍（`beat.remove`）：节拍放回它原来那一章（墓碑里记着；读不到退回 `base.chapterId`）；
 * - 撤回新增章（`chapter.add`）：删掉那一章，往返途中那一章打不进字；
 * - 撤回新增节拍（`beat.add`）：从那一章删掉这一拍，往返途中那一章打不进字；
 * - 别的几类不碰任何一章的正文、章纲、节拍（删章放回来的那一章此刻本来不在屏幕上），一章都不冻。
 */
function undoChapters(item: ChangeItemView, tombstone: TombstoneRead | null): string[] {
  if (item.kind === "beat.remove") {
    const beat = tombstone?.payload.beat;
    const fromTomb = typeof beat === "object" && beat !== null ? (beat as Record<string, unknown>).chapterId : undefined;
    const chapterId = typeof fromTomb === "string" ? fromTomb : (item.base as Record<string, unknown>).chapterId;
    return typeof chapterId === "string" ? [chapterId] : [];
  }
  if (item.kind === "chapter.add" || item.kind === "beat.add") {
    const app = item.application as Record<string, unknown> | null | undefined;
    const payload = item.payload as Record<string, unknown> | null | undefined;
    const chapterId = typeof app?.chapterId === "string" ? app.chapterId : payload?.chapterId;
    return typeof chapterId === "string" ? [chapterId] : [];
  }
  /*
    第 3 批（单子 order-adopt-b3）：撤回章纲、撤回改节拍一格，写回的那一格有防抖、会被整格覆盖，同采纳那一侧（`chaptersTouchedBy`）冻那一章。
    章纲那一章在记录里（`chapterId`）；节拍那一章在提议那一刻记下的 `base.chapterId`（`propose_beat_fields`）。卷纲不在任何一章上，不冻（同采纳）。
  */
  if (item.kind === "chapter.outline") {
    const app = item.application as Record<string, unknown> | null | undefined;
    return typeof app?.chapterId === "string" ? [app.chapterId] : [];
  }
  if (item.kind === "beat.fields" || item.kind === "beat.range") {
    const base = item.base as Record<string, unknown> | null | undefined;
    return typeof base?.chapterId === "string" ? [base.chapterId] : [];
  }
  if (item.kind === "beat.move") {
    const app = item.application as Record<string, unknown> | null | undefined;
    const payload = item.payload as Record<string, unknown> | null | undefined;
    const chapterId = typeof app?.chapterId === "string" ? app.chapterId : payload?.chapterId;
    return typeof chapterId === "string" ? [chapterId] : [];
  }
  return [];
}

/** 撤回名单里那一条、后端回锁着 / 只读锁定中时卡上那一句：同 `LOCKED_PROPOSAL_TITLE` / `GLOBAL_LOCK_PROPOSAL_TITLE`，说的是撤回。 */
const UNDO_LOCKED = {
  locked: "已锁定，解锁后才能撤回",
  readonly: "只读锁定中，换到「允许修改」才能撤回",
} as const;

/** 名单里的那一条走完后端那一趟：成了；没成是卡上那一句（`card`）和「一起采纳」停下那半句（`why`）。 */
/** `lost`：发出去了、回包没回来（不是被拒、不是后端说没成）——后端可能已经写成了，卡上那一句要等重读清单再定（`adoptRemotely`）。 */
type RemoteEnd = { ok: true } | { ok: false; card: string; why: string; lost?: true };

/** 后端的那一句去掉句末的句号：接在后面的那半句（「，这一条没有写进作品……」）自己带标点。 */
const bareWhy = (why: string | null | undefined, fallback: string): string => (why ?? fallback).replace(/[。.]$/, "");

/** 一条已采纳的在哪一批（一趟一起采纳两条以上的那一批，BATCHDELETE 第 3 步）：批号、一共几条。 */
export type BatchMembership = { batchId: string; size: number };

/** `undo-check` 回包里那两格（`batchId` / `batchSize`）：一批两条以上才算（单条采纳不记批，后端回 null / 0）。 */
function membershipOf(check: UndoCheck | null): BatchMembership | null {
  if (check === null) return null;
  const { batchId, batchSize } = check as { batchId?: unknown; batchSize?: unknown };
  return typeof batchId === "string" && batchId !== "" && typeof batchSize === "number" && batchSize > 1 ? { batchId, size: batchSize } : null;
}

/**
 * 协作栏的卡认自己在哪一批（`GET /change-items/{id}/undo-check` 的 `batchId` / `batchSize`）：**一次采纳问一次**——批号跟着那一次采纳走、不会变，按
 * 「条目 id + 采纳时刻」记（撤回再采纳是另一次，`adoptedAt` 换了再问）。一卡一个面板（`onlyItemId`），同一条对话里几张卡、重挂、清单每重读一次都不再问；
 * ~~跟着读回来的那一趟（`readAt`）每次重问~~（「协作对话管理」那一份照旧，它要的是撤不撤得回，会变）。读不回来不记，下一次再问。
 */
const BATCH_MEMO = new Map<string, Promise<BatchMembership | null>>();
/**
 * 一趟一起采纳带着批号走完（或者停下）那一下加一（`batchesSettled`）：挂着的卡跟着再问一次。~~一次采纳只问一次、一直记着~~——一趟里头一条采纳完、清单重读时
 * 它那张卡就问了，那时这一批只有 1 条（后端回 batchSize 1，读成不在哪一批），记住了就永远没有「撤回这一批」（e2e 108 条实测）。
 */
let batchEpoch = 0;
const batchEpochListeners = new Set<() => void>();
function batchesSettled(): void {
  BATCH_MEMO.clear();
  batchEpoch += 1;
  for (const listener of batchEpochListeners) listener();
}
const subscribeBatchEpoch = (listener: () => void) => {
  batchEpochListeners.add(listener);
  return () => {
    batchEpochListeners.delete(listener);
  };
};
const useBatchEpoch = (): number => useSyncExternalStore(subscribeBatchEpoch, () => batchEpoch, () => 0);
function batchMembership(item: ChangeItemView): Promise<BatchMembership | null> {
  const key = `${item.id}@${item.adoptedAt ?? ""}`;
  const held = BATCH_MEMO.get(key);
  if (held !== undefined) return held;
  const asking = fetchUndoCheck(item.id).then((check) => {
    if (check === null) BATCH_MEMO.delete(key);
    return membershipOf(check);
  });
  BATCH_MEMO.set(key, asking);
  return asking;
}
/**
 * 「撤回这一批」停下那一句挂在哪几张卡上（按条目 id）：**停下的那一张**（`stoppedAt`，还是已采纳，「停在那儿」），和点下去的那一张（它要是还是已采纳——比停下那一张
 * 先采纳、没轮到）。~~只挂在点下去的那一张上~~：点的多半是后采纳的那一张，它撤回了、回到待处理，已采纳那一截不画了，那一句跟着没了（e2e 实测）。一卡一个面板，
 * 跨面板共用这一份；下一次「撤回这一批」开跑时清掉。
 */
const BATCH_STOPS = new Map<string, string>();
const batchStopListeners = new Set<() => void>();
function noteBatchStop(itemIds: readonly string[], text: string | null): void {
  if (text === null) BATCH_STOPS.clear();
  else for (const itemId of itemIds) BATCH_STOPS.set(itemId, text);
  for (const listener of batchStopListeners) listener();
}
const subscribeBatchStops = (listener: () => void) => {
  batchStopListeners.add(listener);
  return () => {
    batchStopListeners.delete(listener);
  };
};
function useBatchStop(itemId: string): string | null {
  return useSyncExternalStore(subscribeBatchStops, () => BATCH_STOPS.get(itemId) ?? null, () => null);
}

/** 测试用：每条用例从空的记法起。 */
export function forgetBatchMemberships(): void {
  BATCH_MEMO.clear();
  BATCH_STOPS.clear();
}

/** 「撤回这一批」的确认（同单条那一句 `UNDO_CONFIRM`）。 */
export const batchUndoConfirm = (size: number): string => `撤回这一批（${size} 条）？作品会改回这一批采纳之前的样子。`;

/**
 * 「撤回这一批」撞上撤不回的那一条停下时卡上那一句（CONTROL 认的口径：停在哪一条、为什么、前面的已经撤回了）。后端倒着撤（后采纳的先撤），所以停下的那一条在这一批里
 * 是第 `size − undone − skipped` 条（按采纳的先后）；比它后采纳的都撤回了（或者之前就各自撤回过），它和比它先采纳的那几条没有动。
 */
export function batchUndoStopped(size: number, undone: number, skipped: number, why: string): string {
  const at = size - undone - skipped;
  const before = skipped > 0 ? `比它后采纳的 ${undone} 条已经撤回（另有 ${skipped} 条之前就撤回过）` : `比它后采纳的 ${undone} 条已经撤回`;
  const untouched = at > 1 ? `它和比它先采纳的 ${at - 1} 条这一次没有动` : "它这一次没有动";
  return `撤回这一批停在第 ${at} 条（共 ${size} 条）：${why}。${before}；${untouched}。`;
}

/**
 * 后端那一趟（或没发出去）落成哪一句（采纳搬到后端）。后端回的 `why` 是给作者看的那一句（`AdoptRefusal` 那几种各一句），照它说：
 * - `record_failed`：书已经写了、记「已采纳」那一步没成（设计 3.4，照实说、不补偿）——不接「没有写进作品」那半句，那是假话；
 * - 别的没成：后端一个字没写，接「这一条没有写进作品、也没有记成已采纳」（同老路 `refusedSentence`）；
 * - 没发出去：会话那一层看见有改动没存上 / 那一章正冻着（`WriteRefusal`），或者请求没回话（那一句原样带上）。
 */
function remoteAdoptEnd(itemId: string, sent: RemoteAdoptEnd): RemoteEnd {
  if (!sent.sent) {
    if ("refusal" in sent) {
      const { refusal } = sent;
      return { ok: false, card: refusedSentence(refusal, "应用"), why: refusal.wait ? `${refusal.why}，等它存好再应用` : refusal.why };
    }
    const why = bareWhy(sent.failure, "后端没有回话");
    return { ok: false, card: refusedSentence({ why, wait: false }, "应用"), why, lost: true };
  }
  const result = sent.response.results.find((one) => one.itemId === itemId);
  if (result === undefined) {
    const why = "后端没有回这一条的结局";
    return { ok: false, card: refusedSentence({ why, wait: false }, "应用"), why };
  }
  if (result.outcome === "adopted") return { ok: true };
  /*
    锁着 / 只读锁定中：后端那一句是写给模型的（带「别再对它提议」），卡上照前端自己那两句说（同老路 `lockOfItem` 那一道，CONTROL 11-02 转 be 交活第八节）。
  */
  if (result.code === "locked" || result.code === "readonly") {
    const title = result.code === "locked" ? LOCKED_PROPOSAL_TITLE : GLOBAL_LOCK_PROPOSAL_TITLE;
    return { ok: false, card: `${title}。`, why: title };
  }
  const why = bareWhy(result.why, "后端没有写这一条");
  if (result.code === "record_failed") return { ok: false, card: `${why}。`, why };
  /*
    后端那一句自己已经说了没写（`adopt.STALE`「……这一条没有写进作品、也没有记成已采纳。看一眼再应用。」、`NO_POINT`「……这一条没有写进作品」）：照它原样说。~~一律接
    「这一条没有写进作品、也没有记成已采纳」~~——卡上成了「……看一眼再应用，这一条没有写进作品、也没有记成已采纳。」（第 4 批正文两类在 vitest 里现形：作者指了一处、
    后端那一份被别处改过，回 `stale`）。
  */
  if (result.code === "stale" || result.code === "no_point") return { ok: false, card: `${why}。`, why };
  return { ok: false, card: refusedSentence({ why, wait: false }, "应用"), why };
}

/**
 * 这一条改的是哪一张卡。认不出就是 `null`。
 *
 * 这道门与 `changeList.ts:286-287` 问的不是同一件事——那里问「该不该判」，这里问
 * 「去哪张卡上查这一刻的覆盖」。查错了卡就是把别人的落差安到这一条头上。
 */
function cardSpotOf(item: ChangeItemView): { key: string; at: string | null } | null {
  if (item.kind !== "card.description") return null;
  // **只看 `base`，不看 `target`。** 同 `changeList.ts` 的 `assessCardDescription`：
  // `base.kind` 是后端按 id 反查出来的真身，`target.kind` 是 AI 自报的；`at` 只有
  // `base` 里有。两处读不同的地方，屏幕上这句提醒说的就不是判定层算的那一条。
  const base = item.base as Record<string, unknown>;
  const kind = base["kind"];
  const id = base["id"];
  const at = base["at"];
  if (kind !== "concept" && kind !== "relation") return null;
  if (typeof id !== "string" || id === "") return null;
  return { key: cardDescriptionKey(kind, id), at: typeof at === "string" ? at : null };
}

/**
 * 采纳前必须把「写的那一刻」和「你看的那一刻」的落差说出来（裁决 Q5）。
 *
 * 卡的描述有好几份：`concept.description` / `relation.description` 是**初始**那一列
 * （`backend/storage.py:135`、`:145`），`card_snapshot` 是**逐时间点的覆盖**（`:150-156`）。
 * 提议往哪一份写由 `base.at` 说了算；屏幕上现在显示的是哪一份，由作者停在哪一刻
 * 说了算。这两个对不上，采纳完屏幕上那句话不会变——不说，他会以为这一条根本没生效，
 * 然后再改一遍。
 *
 * 三种情形分三句话，**当且仅当真有落差时才说**。无条件挂着就成了一句谁都不看的
 * 常驻噪音，真正有落差的那一次也就跟着被略过了：
 *
 * - `at` 是 `null`（改初始那份）：只在**这张卡**在作者这一刻另有覆盖时说。这是波 B
 *   之前唯一存在的那一种，措辞一个字未改。
 * - `at` 就是作者停着的那一刻：**没有落差，一句话都不说。**
 * - `at` 是另一刻：改的和看的是两份不同的描述，两边各叫什么都得说出来。
 */
function gapAtOrigin(nowTitle: string): string {
  return `这条改的是卡片的初始描述；你现在停在「${nowTitle}」，那一刻这张卡另有一份描述，屏幕上不会立刻变。`;
}

function gapAtOtherMoment(atTitle: string | null, now: { title: string } | null): string {
  // 时刻查不到 = 它已经从时间轴上删掉了。**不印那个 id**——印出来是一行看着正常、
  // 但指不到东西的字；说清楚它没了，作者才知道该怎么办。
  const written = atTitle === null ? "一个已经不在时间轴上的时间点" : `「${atTitle}」那一刻`;
  const viewing = now === null ? "初始描述" : `「${now.title}」那一刻的描述`;
  return `这条改的是${written}的描述；你现在看的是${viewing}，屏幕上不会立刻变。`;
}

/** 这一条要不要挂那句落差提醒，挂哪一句。不是卡片、或者没落差，就是 `null`。 */
function cardGapNote(
  spot: { key: string; at: string | null } | null,
  timePoint: ChangeListPanelProps["timePoint"],
): string | null {
  if (spot === null) return null;
  if (spot.at === null) {
    if (timePoint.now === null) return null;
    if (timePoint.cardOverrides[spot.key] === undefined) return null;
    return gapAtOrigin(timePoint.now.title);
  }
  if (spot.at === timePoint.now?.id) return null;
  return gapAtOtherMoment(timePoint.titleOf(spot.at), timePoint.now);
}

/**
 * 这一条在合并那一处里是第几步。只有在展开里才有。
 *
 * **它只影响这一条怎么被说出来，不影响这一条算什么。** 判定仍然是
 * `assess(item, work)`，采纳仍然写 `verdict.apply`——合并的是显示，不是决定。
 */
type ItemPlace = {
  /** 第几步，0 起。 */
  index: number;
  /** 这一步自己的「前→后」。`before` 是**上一步之后的中间态**（§4.4）。 */
  step: FoldStep;
  /** 轮到这一条之前得先采纳的那几条，按提议顺序。 */
  needs: readonly string[];
};

/**
 * 一条**待处理**条目的卡（含判成「失败」的那几条）。判定已经算好，这里只是把它说出来、把出路摆出来。
 *
 * 作者 2026-09-23 改的样子（`CardFrame`）：理由写在卡外面、像回复里的一句话；卡首行三个 badge（审核状态 / 提议类型 / 修改类型）；
 * 第二行是这一条动的那个东西的名字；第三块是修改的那个字段，只两行，右下「展开」就地看完整的前→后；按钮排成紧凑的一行。
 * ~~判定句（「这一段可以照原样替换」「目标已经找不到」「主界面上画不出来 · ……」）~~——作者：「这些描述太啰嗦抽象，直接删除」。
 *
 * - **失败**（`failedProposals`：找不到 / 认不出，又不是「同一处」里在等前一步的那一步）：和已处理的卡同一套灰暗配色，状态写「失败」，
 *   不摆应用 / 放弃；卡头 ↗ 只在侧栏里滚到它（同已处理的卡；~~点卡身~~，见 `CardFrame`），不进 live。
 * - 「已变」那一档摆**三条**出路（父设计 §4.3）：覆盖应用 / 放弃 / 使用新版重做，按钮旁一句极短的「原文已变」。
 * - 合并那一处展开之后，里面每一条走的还是这一个组件、这一套按钮（§4.6：**决定的粒度一条都不变**）。`place` 只多给它两样东西：
 *   这一步自己的「前→后」，和「它接在谁后面」。
 */
function Item({
  item,
  work,
  timePoint,
  actions,
  place,
  deck,
}: {
  item: ChangeItemView;
  work: WorkText;
  timePoint: ChangeListPanelProps["timePoint"];
  actions: ItemActions;
  place?: ItemPlace;
  /**
   * 这张卡是版本卡组里的一页（`VersionDeck`）：按钮说「应用本版」「舍弃本版」（作者 10-28：~~应用这一版 / 放弃这一版~~），这一家还有两版以上待处理时
   * 末尾一颗弱一档的「舍弃全部」。不在卡组里的卡照旧「应用」「放弃」。
   */
  deck?: DeckPageInfo;
}) {
  /**
   * 自动模式在跑（作者 10-21「运行期间用户不能干预」）：这张卡上作者点得到的几颗——应用那几颗、放弃、继续抽卡、使用新版重做——都灰掉，悬停
   * `AUTO_RUNNING_TITLE`（~~「自动模式进行中，关掉「自动模式」就停」~~，10-26 起没有那颗开关）。替身拍板走的是登记表里那只手（`LiveDeckSlot`），不经过这几颗，不受影响。排在下面那个分支前面：
   * hook 不能跟着状态换路。
   */
  const autoRunning = useAutoRunning();
  /*
    会往对话里再发一轮的那两颗（「继续抽卡」「使用新版重做」，EXP-BATCH3 单 13 · U1）：有一轮还在回答时也灰掉，悬停「这一轮还没说完」那一句（`roundRunning.ts`）。
    全自动模式在跑时照旧说 `AUTO_RUNNING_TITLE`。同上，排在下面那个分支前面。
  */
  const rerollBlocked = useAskBlocked("继续抽卡");
  const redoBlocked = useAskBlocked("重做");
  // 「还等着拿主意」读的是 `awaitsDecision`；已处理的走另一个组件（同一个卡框）。
  if (!awaitsDecision(item.status)) {
    return <SettledItem item={item} work={work} actions={actions} deck={deck} />;
  }

  // **判定永远对着作者当前的作品算**，展开里那几条也一样（§二 命门）。`place` 从头到尾
  // 没有参与这一句，也没有参与下面任何一个 `actions.adopt(item, verdict.apply)`。
  const verdict = assess(item, work);
  /** 已删除那几轮里的待处理卡：只读（`inDeletedRound`，DELETEDRO）。 */
  const inDeleted = actions.inDeletedRound(item);
  const chain = actions.chains.get(item.id);
  /** 接在「同一处」前一步后面、自己单独判「找不到」的那一步：它在等，不是失败（§4.7）。挂在待定的线 / 上级上的新节点同理（C1 1.2）。 */
  const together = togetherOf(item, place, verdict) ?? chainTogetherOf(item, chain, verdict);
  /** 依赖的那条放弃了：采纳不了，说为什么；放弃照旧在（口径第 5 条：状态不自动改，作者自己放弃）。 */
  const blocked = chain?.of === "blocked" ? chain.why : null;
  const failed = together === null && actions.failed.has(item.id);
  /** 判「找不到」、没判成失败、又不在「同一处」那一行里（没有 `place`）：叠加认得它在等同一处的前一步。 */
  const waiting =
    !failed &&
    together === null &&
    blocked === null &&
    (verdict.outcome === "missing" || verdict.outcome === "unrecognised");
  /**
   * 卡上「改成什么」那一块：挂在待定的线 / 上级上的那一条按链叠出来的那一份作品说（所属脉络写新线的名字、不是一串 id）；依赖的那条放弃
   * 了的，按认名字那一份说（`PlanChain` 的 `blocked.work`）。**只管怎么说**——给不给应用、怎么采纳，上面那几句照旧对着作者的作品算。
   */
  const shown =
    place === undefined && ((chain?.of === "needs" && together !== null) || chain?.of === "blocked")
      ? assess(item, chain.work)
      : verdict;
  const anchor =
    typeof (item.target as Record<string, unknown>)["anchor"] === "string"
      ? ((item.target as Record<string, unknown>)["anchor"] as string)
      : "";
  // 面板手上有一件没完，或者自动模式在跑：这几颗都按不下去（`autoRunning` 那一段）。
  const busy = actions.busyId !== null || autoRunning || actions.elsewhere !== null;
  /** 跑着时这几颗悬停那一句；没在跑是 `undefined`，各颗照原来那一句。只能看时说只能看那一句（`ItemActions.elsewhere`）。 */
  const autoTitle = actions.elsewhere ?? (autoRunning ? AUTO_RUNNING_TITLE : undefined);
  /** 作者在 diff 上改的字还没存上：「应用」先按不下去（`ItemActions.unsavedEdits`）。 */
  const editing = actions.unsavedEdits.has(item.id);
  /**
   * 锁定（作者 10-21）：它动到的东西锁着（`lockOfItem`）——采纳那几颗（应用、覆盖应用、就用这一处、连同它依赖的那几条一起采纳）灰掉、悬停说
   * 「已锁定，解锁后才能应用」，标题旁一颗小锁；「放弃」「继续抽卡」照常。作者解了锁，下一次渲染就按得下去。
   */
  const lockTitle = lockOfItem(item, work, chain);
  const locking = lockTitle !== null;
  const adoptTitle = autoTitle ?? lockTitle ?? (editing ? STILL_SAVING_TITLE : undefined);
  const gap = cardGapNote(cardSpotOf(item), timePoint);
  /** 挪一拍有范围的节拍：采纳完它在列表上不会挪（按正文位置排），事先说一句（调度员 09-27）。 */
  const pinned = beatMoveNote(item.kind, item.payload as Record<string, unknown>, work);
  /** 段号那一路的落点话（T4）。老条目没有段号，这里是 `null`。 */
  const paragraphLabel = paragraphTargetLabel(item);
  /**
   * 这一条主界面上认得吗、认得的话落在哪儿——**整份问 L2**（`liveTargetOf`）。
   *
   * `place !== undefined` 那一档不给：展开里每一条摆的是**这一步自己**的中间态，而预览画的是整章改完的样子，点开它正文上会出现
   * 一份跳过了前面几步的结果。失败的那几条也不给：它们用不上，不进 live（作者 2026-09-23）。
   */
  const live = place === undefined && !failed ? liveTargetOf(item, work) : null;
  const onScreen = live !== null && !isUnlocatable(live) ? live : null;
  const previewing = onScreen !== null && actions.preview.itemId === item.id;
  const reveal = actions.reveal;

  /**
   * 改在场区间那一类自己拼前后（作者 10-15：「预览卡片中无显示」，`existenceEnds`）：通用那一路拿现在的书当「前」、两头一样就一格不画，
   * 提了一笔没改出东西的那一条卡上只剩抬头。**找不到（`missing`）的也走这一支**：指的那一刻已经不在书里时，通用那一路把时刻的编号原样
   * 印在卡上（`renderValue` 查不到就退回 id），这一支说「书里没有的一个时间点」（作者 10-15：「删除一切莫名其妙出现的编号」）。认不出的照旧
   * 不画。
   */
  const existence = place === undefined && verdict.outcome !== "unrecognised" ? existenceEnds(item, work, false) : null;
  /**
   * 删概念卡那一类（E 单）同样自己那一支（`conceptRemoveFace`）：连带删几张关系卡、正文里还有几处出场要各成一句、挂钩子，不是「前 → 后」。卡已经不在
   * 了（`missing`）也走这一支：名字照提议那一刻记下的写。
   */
  const removing = place === undefined && verdict.outcome !== "unrecognised" ? conceptRemoveFace(item, work) : null;
  /**
   * 删时间点 / 连内容删文件夹那一类（EXP-BATCH4 P1）同样自己那一支（`timeRemoveFace`）：一起删掉哪几个时间点、会受影响的那几样，按现在的书现算，
   * 话和数同作者自己删时那个确认框。那一刻已经不在了（`missing`）就是 `null`，照通用那一路。
   */
  const timeRemoving =
    place === undefined && (verdict.outcome === "ready" || verdict.outcome === "drifted") ? timeRemoveFace(item, work) : null;
  /** 修改的那个字段：收着时两行（`CardPeek`），展开是完整的前→后（`CardFaces`）。 */
  const view: CardView | null =
    place !== undefined && verdict.outcome !== "ambiguous"
      ? { of: "faces", faces: place.step }
      : existence !== null
        ? { of: "faces", faces: { of: "existence", ends: existence } }
      : removing !== null
        ? { of: "faces", faces: { of: "conceptRemove", face: removing } }
      : timeRemoving !== null
        ? { of: "faces", faces: { of: "timeRemove", face: timeRemoving } }
      : shown.outcome === "ready" || shown.outcome === "drifted"
        ? {
            of: "faces",
            faces: facesFromDetail(shown.detail),
            // 「在正文里看」只在长改动上出（D5）；能加载到正文上的那一档才有。
            preview:
              onScreen === null ? null : { previewing, toggle: () => actions.preview.toggle(onScreen) },
          }
        : verdict.outcome === "missing"
          ? { of: "missing", detail: verdict.detail }
          : verdict.outcome === "ambiguous"
            ? { of: "missing", detail: { of: "text", proposed: verdict.proposed } }
            : null;

  const titleText = cardSubject(item, work);
  /**
   * 标题那一行：只是字。~~能预览的时候它就是那个可聚焦的点击目标（一颗按钮，`aria-pressed` 说在不在预览）~~——作者 10-28 起点卡身是展开 / 收起，
   * 进预览挪到卡头的 ↗（`CardFrame` 的 `jump`），键盘走到的是那一颗。
   */
  const lockMark = lockTitle !== null ? <LockedMark title={lockTitle} /> : null;
  const title = (
    <p data-card-title="">
      {titleText}
      {lockMark}
    </p>
  );

  if (failed) {
    return (
      <CardFrame
        item={item}
        status="failed"
        quiet
        title={<p data-card-title="">{titleText}</p>}
        subject={titleText}
        view={view}
        layoutKey={item.id}
        // ~~卡头 ↗ 在侧栏里滚到它（`reveal`）~~：作者 10-29 起 ↗ 一律跳到主界面看 diff，失败的那一条主界面上没地方落，不画（单子 order-fe-card-jump-diff）。
        notes={
          <>
            {/*
              刚按下「应用」、写之前目标没了（fe-frozen 清点表那几行竞态）：卡按此刻的作品重判成了失败，那一下为什么没写
              照样说一句——作者按的是这一张，答复就在这一张上。
            */}
            {actions.refused[item.id] !== undefined && <p className={WARN_NOTE}>{actions.refused[item.id]}</p>}
            {/*
              「一起采纳」停下那一句挂在按下去的那一张上。它等的那一步在空档里被改掉了，这一张跟着判成失败（fe-stale-undo ⓪）：
              ~~只在待处理那种卡上摆~~——链停了，话却看不见。
            */}
            {actions.togetherStop !== null && actions.togetherStop.card === item.id && (
              <p className={WARN_NOTE}>{actions.togetherStop.text}</p>
            )}
          </>
        }
      />
    );
  }

  const details = (
    <>
      {/*
        落点：展开之后才摆（作者 2026-09-23：卡上只留理由、状态、修改的字段）。段号那一路说「替换第 5–7 段」「在第 3 段后插入」（T4）；
        老写法的 `text.insert` 照旧说「将追加到本章末尾」。
      */}
      {paragraphLabel !== null && (verdict.outcome === "ready" || verdict.outcome === "drifted") && (
        <p className="mt-2 text-[12px] leading-5 text-(color:--c-81766d)">{paragraphLabel}</p>
      )}
      {paragraphLabel === null &&
        item.kind === "text.insert" &&
        (verdict.outcome === "ready" || verdict.outcome === "drifted") && (
          <p className="mt-2 text-[12px] leading-5 text-(color:--c-81766d)">将追加到本章末尾</p>
        )}
    </>
  );

  const notes = (
    <>
      {/*
        落差（改的是另一刻的那份描述，采纳完屏幕上不会立刻变）**一直摆着**，不收进「展开」：不说，作者会以为这一条没生效、再改一遍。
      */}
      {gap !== null && <p className={WARN_NOTE}>{gap}</p>}
      {/* 同上一句，也一直摆着：不说，作者采纳完看它没挪，会以为没生效。不是警告，用灰字（同段号那一句）。 */}
      {pinned !== null && (
        <p data-card-note="beat-move-pinned" className="mt-2 text-[12px] leading-5 text-(color:--c-81766d)">
          {pinned}
        </p>
      )}
      <DraftIssues item={item} />
      {actions.stranded.includes(item.id) && <p className={WARN_NOTE}>{STRANDED}</p>}
      {actions.noPoint.includes(item.id) && <p className={WARN_NOTE}>{NO_POINT}</p>}
      {actions.unsaved.includes(item.id) && <p className={WARN_NOTE}>{UNSAVED}</p>}
      {actions.refused[item.id] !== undefined && <p className={WARN_NOTE}>{actions.refused[item.id]}</p>}
      {actions.togetherStop !== null && actions.togetherStop.card === item.id && (
        <p className={WARN_NOTE}>{actions.togetherStop.text}</p>
      )}
      {verdict.outcome === "ambiguous" && (
        // 目标不止一处：列出各处让作者指（**不猜**）。这是一次决定，不收进「展开」里。
        <ul className="mt-2 space-y-1.5">
          {verdict.occurrences.map((occurrence) => {
            /*
              这一处各自量锁（EXP-BATCH4 P4）：落在作者锁着的节拍 / 章里的那一处，这一颗灰掉、悬停说同锚点唯一时锁着那一句；别的那几处照样能用。
              ~~每一处都照整张卡（末段 + 章末）量~~：锁着的节拍里那一处照样「就用这一处」写进去。
            */
            const hereLocked = lockOfItem(item, work, chain, occurrence.index);
            return (
            <li key={occurrence.index} data-occurrence={occurrence.index}>
              <Occurrence before={occurrence.before} hit={anchor} after={occurrence.after} />
              <button
                type="button"
                className={`inline-flex items-center gap-1 ${BUTTON} mt-1`}
                disabled={busy || locking || hereLocked !== null || inDeleted}
                title={inDeleted ? DELETED_READONLY_NOTE : (autoTitle ?? lockTitle ?? hereLocked ?? undefined)}
                onClick={stopRow(() => {
                  // 落点是作者指的这一处，不是算出来的——这条路存在的全部意义就是不替他猜。
                  const picked = applyAtOccurrence(item, work, occurrence.index);
                  if (picked !== null) decideCard(actions.cardHands, item, { kind: "adopt", apply: picked, occurrence: occurrence.index });
                })}
              >
                {/* 采纳那一类同一颗对勾（作者 11-05：「检查这个类似的按钮，没有加icon的，比如应用，也添加对应的icon」）。 */}
                <Glyph name="statusAdopted" />
                就用这一处
              </button>
            </li>
            );
          })}
        </ul>
      )}
    </>
  );

  const footer = (
    <>
      <AuthorEditRow item={item} work={work} actions={actions} />
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {verdict.outcome === "ready" && (
          <>
            <button
              type="button"
              data-card-button="adopt"
              className={CARD_ICON_BUTTON}
              disabled={busy || editing || locking}
              title={adoptTitle}
              onClick={stopRow(() => decideCard(actions.cardHands, item, { kind: "adopt", apply: verdict.apply }))}
            >
              {/* 对勾同「覆盖应用」那一颗，底色照旧是白的（作者 11-05：只给「覆盖应用」「使用新版重做」定了颜色）。 */}
              <Glyph name="statusAdopted" />
              {deck === undefined ? "应用" : "应用本版"}
            </button>
            {/*
              ~~「改一改」：从 agent 的原话开始就地改（拿不到原话的结构族不摆）~~——作者 2026-10-11 并进「继续抽卡」，见 `ItemRefine` 上头。
            */}
          </>
        )}
        {verdict.outcome === "drifted" && verdict.why !== undefined && (
          /*
            不给采纳、带着一句理由的那一种（删线时线下有节点、删卷时卷里有章，提议卡 fe-newkinds）：**说那一句人话**，不说「原文已变」
            ——作者要知道的是「为什么不能用、先做什么」，不是后端 422 的原文。也不摆「覆盖应用」（没有可应用的）和「使用新版重做」
            （线下的节点、卷里的章还在，重做还是这一句）；「放弃」照旧在。整行占满（`basis-full`），句子长。
          */
          <span data-card-hint="" className="basis-full text-[12px] leading-5 text-(color:--c-9c4c4c)">
            {verdict.why}
          </span>
        )}
        {/*
          接在前面那一块后面的段号提议（`together` 是段号链那一支）：它没漂，是在等前面那一块。不摆「原文已变」、「覆盖应用」（没有 apply）、
          「使用新版重做」（作者什么都没改，那句「这一段我已经改过了」是错话）——只有下面「接在上一步后面」那一档（单子
          order-be-chained-paragraph-ui）。前面那一块拒绝了的（`blocked`）同理：下面那一句红字说清为什么采纳不了，这里不再说「原文已变」。
        */}
        {verdict.outcome === "drifted" && verdict.why === undefined && together === null && blocked === null && (
          <>
            {/*
              「原文已变」只留这么一句极短的（CONTROL 2026-09-23）：它还能用，只是要作者看一眼。**单占一行**（`basis-full`），按钮另起一行
              （作者 11-05：「按钮单起一行，不要和原文已变共行」；~~同一行里排在按钮前面~~：短的卡上「覆盖应用」挤在它后面）。
            */}
            <span data-card-hint="" data-card-drift-hint="" className="basis-full text-[11px] text-(color:--c-9c7a4c)">
              原文已变
            </span>
            {/*
              记着原文的段号提议（EXP-BATCH2 单 2 · H1，`ChangeVerdict` 的 `note`）：哪几段在提议之后变了、按「覆盖应用」会换掉现在的哪几段。整行占满，
              句子长；颜色同「原文已变」那几个字。
            */}
            {verdict.note !== undefined && (
              <span data-card-drift-note="" className="basis-full text-[12px] leading-5 text-(color:--c-9c7a4c)">
                {verdict.note}
              </span>
            )}
            {/*
              `apply` 为 `null` 就不摆「覆盖应用」：拆章 / 拆节拍判出原文已变不给采纳（`design.md §6.1.8` 第 2 条）。
            */}
            {verdict.apply !== null && (
              <button
                type="button"
                data-card-button="overwrite"
                className={OVERWRITE_BUTTON}
                disabled={busy || editing || locking}
                title={adoptTitle}
                onClick={stopRow(() => {
                  if (verdict.apply !== null) {
                    decideCard(actions.cardHands, item, { kind: "adopt", apply: verdict.apply });
                  }
                })}
              >
                <Glyph name="statusAdopted" />
                覆盖应用
              </button>
            )}
            {/*
              和「继续抽卡」共用同一个框（作者 09-18；~~「在此基础上继续修改」~~，作者 10-11 改名）；那句自带原文的话当**由头**传进去，
              不塞进框里让作者看。名字是作者 11-05 定的（看了 H1 那两张卡）；上面那颗「覆盖应用」同。
            */}
            <button
              type="button"
              data-card-button="redo-new"
              className={REDO_NEW_BUTTON}
              disabled={busy || actions.refine === null || redoBlocked !== null}
              title={redoBlocked ?? autoTitle}
              onClick={stopRow(() =>
                actions.refine?.begin(
                  item,
                  verdict.detail.of === "text"
                    ? askAgainMessage(verdict.detail.current)
                    : verdict.detail.of === "structure"
                      ? ASK_AGAIN_STRUCTURE
                      : askAgainFields(verdict.detail.before),
                ),
              )}
            >
              <Glyph name="statusAdopted" />
              使用新版重做
            </button>
          </>
        )}
        {together !== null && (
          // §4.7。这不是一次批量写入：`adoptTogether` 按提议顺序逐条走**同一条**采纳通路，中途一条不成就停下。走 `decideCard`：
          // 胶囊停在这张卡上时，「应用」就是这一下（`deckFacts`）。
          <>
            <span data-card-hint="" className="text-[11px] text-(color:--c-9c7a4c)">
              {/* 「同一处」那一串说接在前几步后面；挂在待定的线 / 上级上的那一条说它挂在谁身上（C1 1.2）。 */}
              {chain?.of === "needs" && place === undefined ? chain.hint : stackedNote(together.itemIds.length - 1)}
            </span>
            <button
              type="button"
              className={CARD_ICON_BUTTON}
              disabled={busy || locking}
              title={autoTitle ?? lockTitle ?? undefined}
              onClick={stopRow(() => decideCard(actions.cardHands, item, together))}
            >
              {/* ✓✓ 同 live 胶囊上「连同前面的一起同意」那一颗（`checkAll`）：一下采纳好几条。 */}
              <Glyph name="checkAll" />
              连同它依赖的那几条一起采纳
            </button>
          </>
        )}
        {waiting && (
          <span data-card-hint="" className="text-[11px] text-(color:--c-9c7a4c)">
            等同一处的前一步
          </span>
        )}
        {blocked !== null && (
          /*
            依赖的那条放弃了（C1 1.2 口径第 5 条）：同「删线时线下有节点」那一句的样子——说为什么采纳不了，不摆应用；「放弃」照旧在，
            状态不自动改，作者自己放弃。整行占满，句子可能连着说好几层（「挂在「C」底下，「C」排在已放弃的「B」后面」）。
          */
          <span data-card-hint="" data-chain-blocked="" className="basis-full text-[12px] leading-5 text-(color:--c-9c4c4c)">
            {blocked}
          </span>
        )}
        {verdict.outcome === "ambiguous" && (
          <span data-card-hint="" className="text-[11px] text-(color:--c-9c7a4c)">
            有 {verdict.occurrences.length} 处一样，指一处
          </span>
        )}
        {/*
          **点「放弃」就放弃**（作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃，不再要求填写理由」）。~~点「放弃」先开理由框
          （作者 2026-09-23 P2）~~。之后跳不跳下一条照胶囊上那颗「放弃」那一路（`cardHands` → `onCardDecided`）。图标是垃圾箱（作者 11-05），同胶囊上那一颗。
        */}
        <button
          type="button"
          data-card-button="reject"
          className={CARD_ICON_BUTTON}
          disabled={busy}
          title={autoTitle}
          onClick={stopRow(() => decideCard(actions.cardHands, item, { kind: "reject" }))}
        >
          {/* 卡组里这一颗叫「舍弃本版」，同一颗、同一个动作，图标同「放弃」（作者 11-05）。 */}
          <Glyph name="trash" />
          {deck === undefined ? "放弃" : "舍弃本版"}
        </button>
        {/*
          「重新抽卡」（作者 2026-10-11：「卡片上的『改一改』和『在此基础上修改』合并为『重新抽卡』，点击时输入可选文本框」）。框没开的时候
          只摆一颗按钮；框开着时这颗不画，下面那一段接手。~~「在此基础上修改」（L7）~~、~~「改一改」~~。原来两颗哪一颗在这一颗就在：
          「改一改」只在拿得到 agent 原话、判成 `ready` 时摆，「在此基础上修改」只要上层接了这条路就摆——后者本来就盖住前者。
        */}
        {actions.refine !== null && actions.refine.itemId !== item.id && (
          <button
            type="button"
            data-card-button="reroll"
            className={CARD_ICON_BUTTON}
            disabled={busy || rerollBlocked !== null}
            title={rerollBlocked ?? autoTitle}
            onClick={stopRow(() => actions.refine?.begin(item))}
          >
            <Glyph name="reroll" />
            继续抽卡
          </button>
        )}
        {/* 这一家还有两版以上待处理：末尾一颗弱一档的「舍弃全部」（作者 10-28：~~都不要~~），后端 `reject-versions`。 */}
        {deck !== undefined && deck.pendingCount >= 2 && (
          <button type="button" data-reject-versions="" className={`inline-flex items-center gap-1 ${WEAK_CARD_BUTTON} ml-auto`} disabled={busy} title={autoTitle} onClick={stopRow(deck.rejectAll)}>
            {/* 垃圾箱同「放弃」「舍弃本版」（作者 11-05）。 */}
            <Glyph name="trash" />
            舍弃全部
          </button>
        )}
      </div>
      {actions.refine !== null && actions.refine.itemId === item.id && (
        <Refine item={item} refine={actions.refine} hands={actions.hands} />
      )}
    </>
  );

  // ~~`editing` 那一支：「改一改」开着时整张卡换成一个改写框（「存下改动」/「取消」）~~——作者 2026-10-11 撤了「改一改」。

  return (
    <CardFrame
      item={item}
      status="pending"
      title={title}
      subject={titleText}
      badgesExtra={<AuthorEdited item={item} />}
      view={view}
      layoutKey={item.id}
      highlighted={previewing}
      // 进预览、跳过去（~~点卡身~~，作者 10-28：「卡片原来点击会定位的行为，改为卡片右上角添加一个跳转按钮，类似 ↗」）。再点一下退出预览，同原来。
      jump={onScreen === null ? undefined : { run: () => actions.preview.toggle(onScreen), title: PREVIEW_TITLE, pressed: previewing }}
      details={details}
      notes={notes}
      // 已删除那几轮里：不摆那一行按钮（应用 / 放弃 / 继续抽卡），换成一行小字（DELETEDRO）。
      footer={
        inDeleted ? (
          <p data-card-note="deleted-readonly" className="mt-2 text-[12px] leading-5 text-(color:--c-81766d)">
            {DELETED_READONLY_NOTE}
          </p>
        ) : (
          footer
        )
      }
    />
  );
}

/** 已删除那几轮里的待处理卡上那一行（DELETEDRO，CONTROL 11-11 给的那一句）。 */
export const DELETED_READONLY_NOTE = "撤回删除后可以处理";

/**
 * 作者「改一改」过的那一条要留个记号：屏幕上这句话已经不是 agent 原样提的了。摆在首行 badge 后面。「改一改」作者 2026-10-11 从卡上撤了，
 * 已经改过的那几条照旧带着这个记号（CONTROL 定）。
 */
function AuthorEdited({ item }: { item: ChangeItemView }) {
  if (!item.editedByAuthor) return null;
  return (
    <span data-author-edited="" className="rounded bg-(color:--c-ece5da) px-1.5 py-0.5 text-[11px] font-normal text-(color:--c-81766d)">
      作者已改
    </span>
  );
}

/**
 * 作者在 diff 上直接改过的那一条（作者 10-15 第 4 条：「当前提议卡片除了保留原本 ai 提议的原始内容备份外，用户可以直接在上面修改提议文本」）：卡上
 * 一行「看 AI 原稿」（点开对照一下：书里现在的字对 AI 原来那一份，同卡上的画法）和「恢复 AI 原稿」（`POST …/payload/reset`）。卡上的 diff 本身照旧
 * 画改过的那一份（条目现在的 payload）。10-11「改一改」改过、没存 AI 原稿的老条目说不出原稿（`aiPayloadOf` 是 `null`），不摆这一行。
 */
function AuthorEditRow({ item, work, actions }: { item: ChangeItemView; work: WorkText; actions: ItemActions }) {
  const [open, setOpen] = useState(false);
  const ai = aiPayloadOf(item);
  if (!item.editedByAuthor || ai === null) return null;
  const aiVerdict = open ? assess({ ...item, payload: ai }, work) : null;
  const faces =
    aiVerdict !== null && (aiVerdict.outcome === "ready" || aiVerdict.outcome === "drifted") ? facesFromDetail(aiVerdict.detail) : null;
  return (
    <div data-author-edit-row="" className="mt-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] leading-5">
        <button
          type="button"
          aria-expanded={open}
          onClick={stopRow(() => setOpen(!open))}
          className="inline-flex items-center gap-1 text-(color:--c-81766d) underline decoration-(color:--c-d8cfc4) underline-offset-2 hover:text-(color:--c-5a5149)"
        >
          <Chevron open={open} className="!h-[1em] !w-[1em]" />
          {open ? "收起 AI 原稿" : "看 AI 原稿"}
        </button>
        <button
          type="button"
          disabled={actions.busyId !== null || actions.elsewhere !== null}
          title={actions.elsewhere ?? undefined}
          onClick={stopRow(() => actions.resetToAi(item))}
          className="inline-flex items-center gap-1 text-(color:--c-81766d) underline decoration-(color:--c-d8cfc4) underline-offset-2 hover:text-(color:--c-5a5149) disabled:opacity-40"
        >
          <Glyph name="undo" />
          恢复 AI 原稿
        </button>
      </div>
      {open && (
        <div data-ai-original="" className="mt-1.5 rounded-lg border border-dashed border-(color:--c-e2d7c8) bg-white/60 px-2.5 py-2">
          <div className="mb-1 text-[11px] text-(color:--c-a0958a)">AI 原稿</div>
          {faces !== null ? (
            <CardFaces view={{ of: "faces", faces }} layoutKey={`${item.id}:ai`} faint={false} markdown={markdownFacesOf(item.kind)} />
          ) : (
            <p className="text-[12px] leading-5 text-(color:--c-81766d)">AI 原稿对着书里现在的字已经定位不住了。</p>
          )}
        </div>
      )}
    </div>
  );
}

/** 「同一处」里的一条：条目自己、它那一步的「前→后」、以及排在它前面的那几条。 */
type MergedPart = {
  item: ChangeItemView;
  step: FoldStep;
  /** 轮到它之前得先采纳的那几条，按提议顺序。第一条是空的。 */
  needs: readonly string[];
};

/** 叠出来的一处「同一处」。`spot` 是叠加算出来的整段「前→后」。 */
type MergedRowData = {
  spot: FoldSpot;
  parts: MergedPart[];
};

/**
 * 卡首行第一个 badge：审核状态。**待处理和别的几档同一个位置、同一种样式**（作者 2026-09-23：「目前待你处理的badge位置和已采纳、
 * 已放弃的badge布局位置不一样，待你处理参考后二者的布局改」）。~~待你处理~~ → 待处理，~~已放弃~~ → 已拒绝；用不上的那几条是
 * 「失败」（`failedProposals`，显示层的判定，后端仍是 `pending`）。
 */
// 状态词表（`CardStatus` / `STATUS_WORD`）搬到了 `statusWords.ts`：胶囊（`liveMode.ts`）也读同一张（作者 2026-09-24 P6）。

/**
 * 状态 badge 的底色与字色：待处理暖黄（和导航条上的琥珀点、历史里的红点说的是同一件事）；别的都在灰阶里，已采纳带一点点绿灰，
 * 失败带一点点红灰（CONTROL 2026-09-23：「别用鲜艳色」）。
 */
const STATUS_TONE: Readonly<Record<CardStatus, string>> = {
  pending: "bg-(color:--c-f6ead6) text-(color:--c-8b5716)",
  failed: "bg-(color:--c-ece4e2) text-(color:--c-86615c)",
  adopted: "bg-(color:--c-e6ebe5) text-(color:--c-5d6d5e)",
  rejected: "bg-(color:--c-e9e6e2) text-(color:--c-7d766f)",
  superseded: "bg-(color:--c-e9e6e2) text-(color:--c-7d766f)",
  stale: "bg-(color:--c-e9e6e2) text-(color:--c-7d766f)",
  reverted: "bg-(color:--c-e9e6e2) text-(color:--c-7d766f)",
};

/** 提议类型 badge 打头的图标（`ui.tsx` 的 `Glyph`）：同一样东西在各处是同一个记号。 */
export const FAMILY_GLYPH: Readonly<Record<ProposalFamily, string>> = {
  text: "write",
  outline: "outline",
  beat: "beat",
  plan: "plan",
  storyline: "storyline",
  card: "card",
  // 设定卡的分类（D）：把卡收成一类一类的那一层，用文件夹那个记号。
  category: "folder",
  material: "book",
  time: "clock",
  rule: "rule",
  // 对应正文：把计划节点和书稿连上的那一段。
  ref: "link",
  // 笔记（G 单）：同浮窗目录里笔记那一行的记号。
  note: "note",
};

const PILL = "inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium";

/**
 * 卡首行那三个 badge，**顺序钉死**：审核状态 / 提议类型（带图标）/ 修改类型（作者 2026-09-23：「卡片首行应当是三个badge」）。
 * 后两个读 `changeList.ts` 的 `kindBadges`（和类名表放在一处）。
 */
function CardBadges({
  status,
  kind,
  faint,
  children,
}: {
  status: CardStatus;
  kind: string;
  faint: boolean;
  children?: ReactNode;
}) {
  const badges = kindBadges(kind);
  const quietText = faint ? "text-(color:--c-8d8277)" : "text-(color:--c-6f665e)";
  return (
    <div data-card-badges="" className="flex flex-wrap items-center gap-1.5">
      <span
        data-status-badge={status}
        data-settled-tag={status === "pending" ? undefined : ""}
        className={`${PILL} ${STATUS_TONE[status]}`}
      >
        {STATUS_WORD[status]}
      </span>
      {badges !== null && (
        <span data-family-badge={badges.family} className={`${PILL} gap-1 border border-(color:--c-e2dbd2) bg-white/60 ${quietText}`}>
          <Glyph name={FAMILY_GLYPH[badges.family]} className="text-[11px]" />
          {FAMILY_WORD[badges.family]}
        </span>
      )}
      {badges !== null && (
        <span data-act-badge={badges.act} className={`${PILL} border border-(color:--c-e2dbd2) ${quietText}`}>
          {ACT_WORD[badges.act]}
        </span>
      )}
      {children}
    </div>
  );
}

/** 压暗时的字色：比待处理那张卡的抬头低一档。 */
const DIM_TITLE = "text-(color:--c-8c8680)";

/**
 * 一张提议卡的框：待处理、失败、已处理三种**同一个框**（作者 2026-09-23 那一版）。
 *
 * - **理由在卡外面**，卡的正上方，和回复里的话同一个字号颜色，不带「依据」字样（作者：「理由可以写到卡片外面，类似正文……才是卡片」）。
 * - 卡首行三个 badge（`CardBadges`），第二行是这一条动的那个东西的名字（单独一行、粗一点；**不再写「资料新增：」那几个字**，由后两个
 *   badge 说）。
 * - 修改的那个字段**只两行**（`CardPeek`），右下「展开」就地看完整的前→后（`CardFaces`）——已处理的卡不再能进 live 看，这是它们看全文的
 *   唯一地方。`details` 也只在展开之后摆。
 * - `quiet`：已处理、失败那两种，卡底中性灰、字灰、红绿淡一档；**鼠标悬停或键盘焦点落进卡里时恢复正常对比度**，方便细读（同 09-23
 *   已处理卡那一版的规矩）。
 * - **点卡身 = 展开 / 收起这张卡**（作者 10-28：「点击卡片的逻辑改为展开/收起。卡片原来点击会定位的行为，改为卡片右上角添加一个跳转按钮，类似 ↗」；
 *   单子 order-fe-copy-everywhere）：同右下那颗「展开」一件事，同交接单卡那一套——按钮、链接、框里点的、拖着选了字的那一下不切。~~待处理的点卡身进预览、
 *   已处理的点卡身在侧栏里滚到它~~：那两件挪到卡头右上角的 ↗（`jump`），样子同章树上「去故事计划」那一颗（`Glyph` 的 `arrow`），一直看得见、淡色、悬停加深，
 *   悬停「在正文里看这一处」/「看当时的改动」（~~「滚到这条」~~，作者 10-29 起已处理的 ↗ 也进 live 看 diff，失败的不画）。两种都是开关（`aria-pressed`，
 *   再点一下退出、回到点之前那一处）。
 * - **卡头右上角从左到右「复制」「↗」**：「复制」复制这张卡改完以后的内容（`proposalCopyText`，作者 10-28：「A改为B……目前版本为C……复制得到的是B」）。
 *   对话里、版本卡组里每一页、待处理已处理失败的卡都是这一个框，所以都有。
 */
/**
 * 卡头 ↗ 悬停那一句：待处理的进预览、跳过去；已处理的进 live 看历史修改（作者 10-29；~~「看当时的改动」~~，作者 10-29：「太拗口了：正在查看历史修改 即可」）。~~已处理、失败的在侧栏里滚到它（`REVEAL_TITLE`「滚到这条」）~~
 * ——作者 10-29：「为什么正文修改卡片我点右上角的↗ 给我原地跳转卡片，而不是展示正文diff页面？其它卡片同理」。失败的不画 ↗。
 */
const PREVIEW_TITLE = "在正文里看这一处";
const RECALL_TITLE = `查看${HISTORY_WORD}`;

/** 卡身上点了不切展开的地方：按钮、链接、框、能打字的那几处（同交接单卡的 `NOT_THE_BODY`）。 */
const NOT_THE_CARD_BODY = 'button, a, input, textarea, select, label, [contenteditable="true"], [contenteditable=""]';

function CardFrame({
  item,
  status,
  quiet = false,
  title,
  subject,
  badgesExtra,
  view,
  layoutKey,
  details,
  notes,
  footer,
  jump,
  highlighted = false,
}: {
  item: ChangeItemView;
  status: CardStatus;
  quiet?: boolean;
  title: ReactNode;
  /** 标题那几个字（`cardSubject`）：「复制」那几行的第一行。 */
  subject: string;
  badgesExtra?: ReactNode;
  view: CardView | null;
  layoutKey: string;
  details?: ReactNode;
  notes?: ReactNode;
  footer?: ReactNode;
  /** 卡头 ↗ 做的那一件（`run`）、悬停那一句、是不是开着（只有进预览那一种是开关）。不给就不画那一颗。 */
  jump?: { readonly run: () => void; readonly title: string; readonly pressed?: boolean };
  highlighted?: boolean;
}) {
  const [lit, setLit] = useState(false);
  const [open, setOpen] = useState(false);
  const faint = quiet && !lit;
  const why = item.rationale.trim();
  const expandable = view !== null || (details !== undefined && details !== null);
  /** 点卡身：展开 / 收起。按钮、链接、框里点的不算；拖着选了字的那一下不算（作者要选字复制）。 */
  const toggleFromBody = (event: MouseEvent<HTMLLIElement>) => {
    if (!(event.target instanceof Element) || event.target.closest(NOT_THE_CARD_BODY) !== null) return;
    if ((window.getSelection()?.toString() ?? "") !== "") return;
    setOpen(!open);
  };
  return (
    <li
      data-fold-block=""
      // 这一张是哪一类：标题行只写名字之后（作者 2026-09-23），一轮三十类里标题重名的卡靠它分（e2e 按「类 + 标题」找卡）。
      data-card-kind={item.kind}
      data-card-status={status}
      data-settled={awaitsDecision(item.status) ? undefined : item.status}
      data-dim={faint ? "" : undefined}
      data-expanded={expandable && open ? "" : undefined}
      className={expandable ? "cursor-pointer" : undefined}
      onClick={expandable ? toggleFromBody : undefined}
      onMouseEnter={quiet ? () => setLit(true) : undefined}
      onMouseLeave={quiet ? () => setLit(false) : undefined}
      onFocus={quiet ? () => setLit(true) : undefined}
      onBlur={
        quiet
          ? (event) => {
              // 焦点还在卡里（从一颗按钮挪到另一颗）不算离开。
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setLit(false);
            }
          : undefined
      }
    >
      {why !== "" && (
        <p data-card-rationale="" className="mb-1.5 text-[13px] leading-6 text-(color:--c-3f3934)">
          {why}
        </p>
      )}
      <div
        data-card=""
        className={`overflow-clip rounded-xl border px-3.5 py-2.5 transition-colors duration-150 motion-reduce:transition-none ${
          quiet
            ? "border-(color:--c-e7e3dd) bg-(color:--c-f1efeb)"
            : highlighted
              ? "border-(color:--c-d8b775) bg-(color:--c-fdf7ec)"
              : "border-(color:--c-e8e1d9) bg-(color:--c-faf7f1)"
        }`}
      >
        <div className="flex items-start gap-1">
          <div className="min-w-0 flex-1">
            <CardBadges status={status} kind={item.kind} faint={faint}>
              {badgesExtra}
            </CardBadges>
          </div>
          {/* 卡头右上角：「复制」「↗」。往外、往上各贴一点，28px 的可点区不把首行撑高。 */}
          <div data-card-tools="" className="-my-1.5 -mr-2 flex shrink-0 items-center">
            <CopyButton text={() => proposalCopyText(item, view, subject)} label="复制这条提议" />
            {jump !== undefined && (
              <button
                type="button"
                data-card-jump=""
                aria-label={jump.title}
                title={jump.title}
                aria-pressed={jump.pressed}
                className={QUIET_ICON_BUTTON}
                onClick={stopRow(jump.run)}
              >
                <Glyph name="arrow" className="text-[14px]" />
              </button>
            )}
          </div>
        </div>
        <div className={`mt-1.5 text-[13px] font-medium leading-5 ${faint ? DIM_TITLE : "text-(color:--c-3f4844)"}`}>{title}</div>
        {view !== null &&
          (open ? (
            <div className="mt-2">
              <CardFaces view={view} layoutKey={layoutKey} faint={faint} markdown={markdownFacesOf(item.kind)} />
            </div>
          ) : (
            <div className="mt-1">
              <CardPeek view={view} faint={faint} />
            </div>
          ))}
        {open && details}
        {expandable && (
          <div className="flex justify-end">
            <button
              type="button"
              data-card-expand=""
              aria-expanded={open}
              onClick={stopRow(() => setOpen(!open))}
              className={`inline-flex items-center gap-0.5 text-[11px] underline decoration-(color:--c-d8cfc4) underline-offset-2 ${
                faint ? "text-(color:--c-8d8277)" : "text-(color:--c-81766d) hover:text-(color:--c-5a5149)"
              }`}
            >
              <Chevron open={open} className="!h-[1em] !w-[1em]" />
              {open ? "收起" : "展开"}
            </button>
          </div>
        )}
        {notes}
        {footer}
      </div>
    </li>
  );
}

/**
 * 一张**已处理**的卡（已采纳 / 已拒绝 / 已作废 / 已过期 / 老库里的已撤回）。
 *
 * 作者 2026-09-23：「已采纳或放弃的卡片在侧边栏现在过于简略，应该也有正常的内容显示，可以颜色是dim的或者是灰色的」——和待处理的卡**同一个
 * 卡框**（`CardFrame`，`quiet`），画的是**它自己那一版**，不拿现在的作品重判（`settledShow`）：已采纳的画记下的前后两版，已拒绝的画它
 * 当初提的那一版。
 *
 * - 首行三个 badge；被同组另一版顶掉的，badge 后面一颗「看那一版」。
 * - **按钮**：撤得回的「撤回」（撤回之后它回到待处理，这张卡换回待处理的样子）。别的批阅按钮不摆。~~只有已采纳的撤得回~~——已拒绝的
 *   也撤得回（CONTROL 2026-10-11 定，作者问「那撤销按钮是干什么的」；见 `rejectionUndoable`）。
 * - ~~**点它不进 live**（作者 2026-09-23：「点击已采纳/已放弃的卡片时可以跳转到该卡片，但是不再进入 live mode」）：卡头 ↗（~~点卡身~~，作者 10-28 起
 *   点卡身是展开 / 收起，见 `CardFrame`）只在侧栏里滚到它、闪一下（`reveal`，同两版互指、主界面点 diff 回侧栏那一条路）。~~live 开着时「在主界面看」，
 *   点卡身也是这一下~~。~~——作者 10-29 推翻（「为什么正文修改卡片我点右上角的↗ 给我原地跳转卡片，而不是展示正文diff页面？」「同时应该进live mode，
 *   这样退出之后又回到正常正文或者之前的界面」）：卡头 ↗ 进 live、跳到它那一处看**当时的改动**（`liveThenTargetOf`），只能看，再点一下 / 退出 live 回到点之前
 *   那一处。「看那一版」照旧在侧栏里滚到那一版（`reveal`）。
 */
function SettledItem({
  item,
  work,
  actions,
  deck,
}: {
  item: ChangeItemView;
  work: WorkText;
  actions: ItemActions;
  /** 版本卡组里的一页：已拒绝的那一版撤回叫「放回待处理」（单子 order-fe-reroll-version-deck 第 3 条）。 */
  deck?: DeckPageInfo;
}) {
  // 走到这里的都不是 `pending`（`Item` 按 `awaitsDecision` 分的岔）。
  const status = item.status as Exclude<ChangeStatus, "pending">;
  // 「已采纳」的撤回照撤回判定（D2）。「作品已经改回去了、清单没记上」那一档不再问判定：按钮一摆出来，再点就是把作品再改一遍。
  const note = item.status === "adopted" ? actions.undo.note(item.id) : null;
  const look = item.status === "adopted" && note !== "unrecorded" ? actions.undo.look(item) : null;
  /** 已拒绝的那一条撤得回（作者 2026-10-11）：不碰作品，没有判定可问，只看此刻有没有另一版采纳着它（`rejectionUndoable`）。 */
  const unreject = rejectionUndoable(item, actions);
  /** 「协作对话管理」里撤不回的那一条：「撤回」灰着、写「已无法撤回：…」（`manage`，单 35）。 */
  const blocked = look === null ? null : actions.undo.blocked(item);
  /** 一趟一起采纳两条以上里的一条：卡上多一颗「撤回这一批」（BATCHDELETE 第 3 步）。 */
  const batch = actions.undo.batch(item);
  /** 「撤回这一批」停在这一张（或者点的是这一张、它没轮到）：那一句挂在这里。 */
  const batchStop = useBatchStop(item.id);
  const reveal = actions.reveal;
  const replacedBy = item.status === "superseded" ? actions.supersededBy(item) : null;
  const show = settledShow(item, work);
  /**
   * 卡头 ↗：主界面上看它**当时的改动**（作者 10-29：「之前不是说，已经放弃的卡片也应该能显示当时的diff么」「所以点击↗ 的时候应该跳转到当时的diff」）
   * ——卡上画的这一份，不拿今天的书重算（`liveThenTargetOf`）。画不出来的（那一章 / 那张卡整个没了，已采纳的结构那几族）不画 ↗：卡上展开就是全部。
   */
  const recall = actions.preview.recall;
  /*
    照记录 / 快照画得出来的先照那一份画（`liveThenTargetOf`）；已采纳、那一份画不出来的（结构那几族、参考资料、写作守则、笔记……），在内存里撤掉、照撤掉之后
    那一份当待处理画（`recallRevert`，作者 10-29「其它卡片同理」，fix1）。
  */
  const then = recall === undefined ? null : (liveThenTargetOf(item, work) ?? actions.recallRevert(item));
  const recalling = then !== null && actions.preview.itemId === item.id;
  /**
   * 改在场区间那一类：画它当初提的那一笔（「前」是提议那一刻记下的 `base`，`existenceEnds`）。~~走 `settledShow`~~：已采纳那一条拿现在的
   * 书重判，现在的书已经就是改后那样，一格都不剩（作者 10-15：「预览卡片中无显示」，真书里那一条就是已采纳的）。
   */
  const existence = existenceEnds(item, work, true);
  /** 删概念卡那一类（E 单）：同待处理那张卡画卡面那一支（`conceptRemoveFace`）——已采纳之后卡已经不在了，照记下的写。 */
  const removing = conceptRemoveFace(item, work);
  const view: CardView | null =
    existence !== null
      ? { of: "faces", faces: { of: "existence", ends: existence } }
      : removing !== null
        ? { of: "faces", faces: { of: "conceptRemove", face: removing } }
      : show === null
        ? null
        : show.of === "detail"
          ? { of: "faces", faces: facesFromDetail(show.detail) }
          : { of: "missing", detail: show.detail };
  /** 段号那一路的落点话（T4），同待处理那张卡（展开之后才摆）。 */
  const paragraphLabel = paragraphTargetLabel(item);
  // 旧书里存着的「重新抽卡后自动拒绝」照现在的叫法说（`outcomeNoteShown`），库里不改。
  const outcomeNote = typeof item.outcomeNote === "string" && item.outcomeNote !== "" ? outcomeNoteShown(item.outcomeNote) : null;
  return (
    <CardFrame
      item={item}
      status={status}
      quiet
      title={<p data-card-title="">{cardSubject(item, work)}</p>}
      subject={cardSubject(item, work)}
      badgesExtra={
        replacedBy !== null && reveal !== null ? (
          <button
            type="button"
            data-lineage="replaced-by"
            className="inline-flex items-center gap-1 text-[12px] text-(color:--c-8b7355) underline decoration-(color:--c-d8cfc4) underline-offset-2 hover:text-(color:--c-5a5149)"
            onClick={stopRow(() => reveal(replacedBy))}
          >
            <Glyph name="jump" />
            看那一版
          </button>
        ) : undefined
      }
      view={view}
      layoutKey={item.id}
      highlighted={recalling}
      /*
        卡头 ↗（~~点卡身~~，作者 10-28）：进 live、跳到它那一处看当时的改动，只能看；再点一下熄掉，回到点之前那一处（作者 10-29：「同时应该进live mode，
        这样退出之后又回到正常正文或者之前的界面」）。~~在侧栏里滚到它、闪一下，**不进 live**（作者 2026-09-23）~~——作者 10-29 推翻。
      */
      jump={
        then === null || recall === undefined
          ? undefined
          : { run: () => recall({ itemId: item.id, outcome: status, then }), title: RECALL_TITLE, pressed: recalling }
      }
      details={
        paragraphLabel !== null ? (
          <p className="mt-2 text-[12px] leading-5 text-(color:--c-8f867d)">{paragraphLabel}</p>
        ) : undefined
      }
      notes={
        <>
          {/*
            作者当初写的那句为什么（P2）。**要在卡上看得见**：他回头翻这条对话时，得知道自己当初说了什么。没写就不摆这一行。
          */}
          {outcomeNote !== null && (
            <p data-outcome-note="" className="mt-1 text-[12px] leading-5 text-(color:--c-8f867d)">
              {item.status === "rejected" ? "放弃理由：" : "你写的："}
              {outcomeNote}
            </p>
          )}
          {/* 作者按下去那一刻它已经有了结论（`noteDecided`）：重读之后这张卡是那个结论，那一下没记上的话还在这里。 */}
          {actions.refused[item.id] !== undefined && <p className={WARN_NOTE}>{actions.refused[item.id]}</p>}
        </>
      }
      footer={
        <>
          {blocked !== null && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
              {/* 灰着、点不动（`disabled`）：撤不回的还摆一颗，作者才看得出「这里本来能撤，现在撤不了」，旁边那一句说为什么（单 35）。 */}
              <button type="button" data-card-button="undo" className={CARD_ICON_BUTTON} disabled aria-disabled="true" title={`已无法撤回：${blocked}`}>
                <Glyph name="undo" />
                撤回
              </button>
              <p data-undo-blocked="" className="text-[12px] text-(color:--c-8f867d)">
                已无法撤回：{blocked}
              </p>
            </div>
          )}
          {blocked === null && (look === "revertible" || look === "modified" || unreject) && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
              {(look === "revertible" || unreject) && (
                <button
                  type="button"
                  data-card-button="undo"
                  className={CARD_ICON_BUTTON}
                  disabled={actions.busyId !== null || actions.elsewhere !== null}
                  title={actions.elsewhere ?? undefined}
                  onClick={stopRow(() => decideCard(actions.hands, item, { kind: "undo" }))}
                >
                  {/* 撤回同 live 胶囊上「撤销」那一颗（`undo`，作者 11-05）。 */}
                  <Glyph name="undo" />
                  {deck !== undefined && item.status === "rejected" ? "放回待处理" : "撤回"}
                </button>
              )}
              {/*
                ~~「在主界面看」：不在预览里时点它，进入预览，队列是待处理加上这一张，落在它身上~~——作者 2026-09-23：「点击已采纳/已放弃
                的卡片时可以跳转到该卡片，但是不再进入 live mode」。已处理的卡看全文就在卡上「展开」。（作者 10-29 起卡头 ↗ 进 live 看它当时的改动，
                只能看，见上面 `jump`；这里照旧不摆按钮。）
              */}
              {look === "revertible" && UNDO_SCOPE[item.kind] !== undefined && (
                <p className="text-[12px] text-(color:--c-8f867d)">{UNDO_SCOPE[item.kind]}</p>
              )}
              {look === "modified" && (
                <p className="text-[12px] text-(color:--c-8f867d)">{actions.undo.why(item) ?? UNDO_MODIFIED}</p>
              )}
            </div>
          )}
          {/*
            「撤回这一批」（BATCHDELETE 第 3 步，作者 11-22「整批一起回来就够」）：这一条是一趟一起采纳两条以上里的一条（多选「全部应用」、✓✓、多选 ✓……）就摆，每张卡都有；
            点了整批倒着撤，停下那一句挂在这张卡上。这一条自己撤不回（灰着的「撤回」）也摆：比它后采纳的那几条照样撤得回，撤到它停下、说清楚。
          */}
          {batch !== null && item.status === "adopted" && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
              <button
                type="button"
                data-card-button="undo-batch"
                className={CARD_ICON_BUTTON}
                disabled={actions.busyId !== null || actions.elsewhere !== null}
                title={actions.elsewhere ?? `这一条是和另外 ${batch.size - 1} 条一起采纳的，整批撤回`}
                onClick={stopRow(() => actions.undo.runBatch(item))}
              >
                <Glyph name="undo" />
                撤回这一批
              </button>
              <p data-undo-batch-size="" className="text-[12px] text-(color:--c-8f867d)">
                这一批共 {batch.size} 条
              </p>
            </div>
          )}
          {batchStop !== null && item.status === "adopted" && (
            <p data-batch-undo-stopped="" className={WARN_NOTE}>
              {batchStop}
            </p>
          )}
          {note === "unwritten" && <p className={WARN_NOTE}>{UNDO_UNWRITTEN}</p>}
          {note === "unrecorded" && <p className={WARN_NOTE}>{UNDO_UNRECORDED}</p>}
          {typeof note === "object" && note !== null && <p className={WARN_NOTE}>{note.refused}</p>}
        </>
      }
    />
  );
}

/**
 * 这一条提议自带的草稿检查（P4）：此刻还没登场 / 已经退场的人物（~~、称谓用错~~：作者 10-06 去掉了那一项，后端不再报）。
 *
 * ## 这一块为什么在卡上，而不是另一次调用
 *
 * 后端提这一条的时候顺手跑了一遍检查，结果就存在这一条自己的 `payload.draftIssues` 里
 * （合同 `contracts/text-proposal-draft-issues.json`）。所以卡上只是**把已经在手里的
 * 东西念出来**：不发请求、不自己判「谁此刻在不在场」。那些判定是按时间投影算的，这边
 * 再算一遍就是第二份会漂的说法。
 *
 * ## 各查各的
 *
 * 读的是 `item.payload`——**这一条自己的**。同一组的两个候选（含「在此基础上继续修改」
 * 改出来的新一版）各是一条独立记录、各查各的草稿，合同里明写了。共用一份的话，作者照着
 * 第 1 版的提醒去看第 2 版的字，那几段根本对不上。
 *
 * ## 作者改过的那一条不摆
 *
 * **口径（CONTROL 定）**：`editedByAuthor` 立起来之后这一块整个不画。检查跑的是 AI 那份
 * 草稿，作者已经把字重写过了——那句「此刻尚未登场」可能连人名都被他删了，而「第 3 段」
 * 指的是一份不存在的文字里的第 3 段。少说一句，好过说一句已经不成立的话；他再要一次检查，
 * 走的是让 AI 重出一版。
 *
 * 一条问题都没有时整块不画（合同：没问题是空数组）。**不摆「没有发现问题」那种空壳**：
 * 卡上每多一行都在抢作者的眼睛，而「没说话」本来就是「没问题」。
 */
function DraftIssues({ item }: { item: ChangeItemView }) {
  if (item.editedByAuthor) return null;
  const payload = item.payload as Record<string, unknown>;
  const issues = draftIssuesOf(payload);
  if (issues.length === 0) return null;
  // 段号按**这一条自己的**新文字数。`proposedText` 是 payload 里那一段原话的唯一读法
  // （正文两类就是 `text`）；读不出来就退成空串，那时每一条都落在第 1 段。
  const text = proposedText(item.kind, payload) ?? "";
  return (
    /*
      `data-draft-issues`：**判据要认得出「这一块在不在」**。只数「第 N 段：」那几行的话，
      一个空的 `<ul>`（没有一条问题却照样画出来）和「整块不画」在测试里长得一模一样——
      而屏幕上前者是一截白白多出来的间距。试过：拆掉上面那句 `issues.length === 0`
      全绿，补了这个锚点才红。
    */
    <ul data-draft-issues="" className="mt-2 space-y-0.5">
      {issues.map((issue, at) => (
        // 同一条问题可能在同一段里出现两次（同一个名字出现两回），id 不唯一，位置就是身份。
        <li key={at} className="text-[12px] leading-5 text-(color:--c-9c6b16)">
          {draftIssueLine(issue, text)}
        </li>
      ))}
    </ul>
  );
}

/**
 * 胶囊上这一条能「应用」成什么、能不能「撤销」——**和卡上那几颗按钮同一份判定**。
 *
 * - 待处理：判定是 `ready` / `drifted`（且给了 `apply`）就能应用，同卡上「应用」「覆盖应用」。
 *   ~~合成那一行展开里的每一步（`place !== undefined`）一律不给~~（返修 R1 查到的）：那一格照抄的是
 *   主界面预览的规矩——展开里摆的是**这一步自己**的中间态，拿整章改完的 `apply.text` 去画会对不上
 *   卡上那句「前→后」，所以那几步不给「在正文里看」。**采纳不是这个规矩**：判定永远对着作者当前的作品
 *   算（`place` 不参与），展开里那张卡上的「应用」照样按 `ready` 摆；胶囊少一颗，就是同一条在两处
 *   能做的事不一样。
 * - 接在别人后面、自己判成 `missing` 的那一步：「应用」就是卡上那颗「连同它依赖的那几条一起采纳」（CONTROL 2026-09-23 C：
 *   「胶囊上停在这种卡时，『应用』就是这一下」），同一句 `togetherOf`、同一个 `decideCard`。~~这一步这里本来就是 `null`~~。
 *   **今天胶囊停不到这种卡上**：live 那一队只收主界面上定位得住的条目（`liveMode.ts`「定位不住的不进队列」），而这一步要改
 *   的那句话还不在正文里。接上是为了哪天它进了队，两处能做的事照旧一样。
 * - 已采纳：撤回判定说「撤得回」才给，同卡上那颗「撤回」；「作品已经改回去了、清单没记上」那一档不给。
 * - 已拒绝：同卡上那颗「撤回」（`rejectionUndoable`，作者 2026-10-11）。
 *
 * 导出只给 `needsAuthor.test.ts` 比对用（它和全自动替身那一格判的是不是同一份，H1 跟进单）。
 */
export function deckFacts(
  item: ChangeItemView,
  work: WorkText,
  actions: ItemActions,
  place: ItemPlace | undefined,
): {
  adopt: CardDecision | null;
  undoable: boolean;
  unsaved: boolean;
  targetLocked: boolean;
  lockedTitle: string | null;
  needsAuthor: string | null;
} {
  if (!awaitsDecision(item.status)) {
    const note = item.status === "adopted" ? actions.undo.note(item.id) : null;
    const look = item.status === "adopted" && note !== "unrecorded" ? actions.undo.look(item) : null;
    return {
      adopt: null,
      undoable: (look === "revertible" && actions.undo.blocked(item) === null) || rejectionUndoable(item, actions),
      unsaved: false,
      targetLocked: false,
      lockedTitle: null,
      needsAuthor: null,
    };
  }
  // 已删除那几轮里的待处理卡只读（DELETEDRO）：胶囊那一侧也不给「应用」。
  if (actions.inDeletedRound(item)) return { adopt: null, undoable: false, unsaved: false, targetLocked: false, lockedTitle: null, needsAuthor: null };
  const verdict = assess(item, work);
  const chain = actions.chains.get(item.id);
  /*
    接在前面那一块后面的（`together`，同卡上那一句）**排在 `apply` 前面**：记着原文的段号提议（`paragraph_texts`，EXP-BATCH2 单 2 · H1）对着书判出
    「原文已变」时也带 `apply`（落在找回的那几段上），可它其实是在等前面那一块——~~先看 `apply`~~ 就成了单独把它按到书上。前面那一块拒绝了的
    （`blocked`）同理不给：卡上那一句红字说清为什么采纳不了，没有「覆盖应用」。
  */
  const together = togetherOf(item, place, verdict) ?? chainTogetherOf(item, chain, verdict);
  // 照它自己的 `apply` 写一笔的那一种（等着前面那几块的、前面那一块拒绝了的正文提议不是），同 `needsAuthorOf` 读的那一份（`plainAdoptOf`）。
  const plain = plainAdoptOf(item, chain, verdict);
  const adopt: CardDecision | null = together ?? (plain === null ? null : { kind: "adopt", apply: plain });
  /*
    这一下「应用」就是卡上那颗「覆盖应用」（判成原文已变、还给了 `apply`）：替 AI 按的那只手不按它（`aiDecisions.ts`，EXP-BATCH2 单 2 · H1 (c)），
    报回去 `needs_author`。值是卡上那一句（合同 `miss.body`：why 照旧必填，填卡上那一句）。作者自己在卡上、胶囊上按，照旧。

    判的是和全自动替身问下一步时带的那一格同一个函数（`needsAuthorOf`，H1 跟进单 order-fe-standin-needs-author），**这里只取原文已变那一种**（CONTROL 11-07）：
    挪时间点会颠倒（单 10）、会清掉作者填的值（单 11）那只手照旧按下去，由写的那一步那两道挡（`TimeMoveHost`、`aiDropRefusal`），卡上照旧挂
    「……，这一条没有写进作品、也没有记成已采纳。」——作者看过的样子不动。~~三种都在按之前就报~~：那两种卡上就不挂那一句了。原文已变没有写的那一步那一道
    （「覆盖应用」就是照它写），只能在按之前挡。
  */
  const needsAuthor =
    adopt?.kind === "adopt" && verdict.outcome === "drifted" ? needsAuthorOf(item, work, chain, verdict) : null;
  /*
    作者改的字还没存上：胶囊上的「应用」同卡上那颗一起按不下去（见 `ItemActions.unsavedEdits`）——此刻没有可应用的（`adopt: null`），存上了就有的
    那一种记一笔 `unsaved`，胶囊照它摆一颗灰的、说为什么。~~直接 `adopt: null`、胶囊上不摆~~（CONTROL 10-16：一边打字一边忽隐忽现）。
  */
  /*
    锁定（作者 10-21）：它动到的东西锁着——此刻没有可应用的（`adopt: null`，替 AI 按「应用」的那只手就落空、报 `CANNOT_ADOPT`），胶囊照 `targetLocked`
    摆一颗灰的、说为什么，同卡上那颗。排在「字还没存上」前面：存上了也应用不了，说锁那一句。
  */
  const lockTitle = lockOfItem(item, work, chain);
  if (lockTitle !== null) return { adopt: null, undoable: false, unsaved: false, targetLocked: adopt !== null, lockedTitle: lockTitle, needsAuthor: null };
  if (actions.unsavedEdits.has(item.id)) return { adopt: null, undoable: false, unsaved: adopt !== null, targetLocked: false, lockedTitle: null, needsAuthor: null };
  return { adopt, undoable: false, unsaved: false, targetLocked: false, lockedTitle: null, needsAuthor };
}

/** 卡标题旁那颗小锁（作者 10-21「锁定」）：它动到的东西锁着、或者全局锁定开着，「应用」按不下去；悬停说的同「应用」上那一句。 */
function LockedMark({ title }: { title: string }) {
  return (
    <span data-card-locked="" title={title} className="ml-1 inline-flex align-[-1px] text-[11px] text-(color:--c-81766d)">
      <Glyph name="lock" />
      <span className="sr-only">已锁定</span>
    </span>
  );
}

/**
 * 一条**已拒绝**的撤不撤得回（CONTROL 2026-10-11 定，作者问「那撤销按钮是干什么的」）：放弃改成点一下就生效（不再开理由框）、之后 AI
 * 还要能替作者拒绝，误点和读错的代价都变大了，所以补一条回头路。撤回 = 回到拒绝之前：回到待处理，同已采纳撤回之后一样能再应用 / 放弃；
 * 作品不动（拒绝从没碰过它）。
 *
 * **此刻同组、或者同一条血缘上有另一版采纳着它，就不给**（`supersededBy` 认得出那一版）：没拒绝过的话它早被那一版顶成「已作废」了，
 * 撤回拒绝该回到的是那个样子，不是和采纳着的那一版并排的第二条待处理——后端照这个口径落成 `superseded`，这里干脆不摆这颗按钮，
 * 免得作者点了「撤回」看见它变成「已作废」。被替代 / 过期的不在这一条里（照旧没有撤回）。
 */
function rejectionUndoable(item: ChangeItemView, actions: ItemActions): boolean {
  return item.status === "rejected" && actions.supersededBy(item) === null;
}

/**
 * 这一份面板替胶囊登记哪几条。**登记不挂在卡上**（返修 R1）：~~`Item` 画出来才登记~~——合成那一行
 * 默认折着、一轮切到「过程」页签，卡都没画出来，胶囊停在它身上就一颗按钮都没有。
 *
 * 只画一条的面板（`onlyItemId`，页边提议卡）只登记它那一条：每张卡一个面板，各登记全部就是 N×N 份判定。
 * `deckOnly` 登记清单上的每一条，不管哪一行折着。~~整格清单~~那一路删了。
 */
function DeckSlots({
  items,
  work,
  actions,
  placeOf,
}: {
  items: readonly ChangeItemView[];
  work: WorkText;
  actions: ItemActions;
  /** 这一条在「同一处」里是第几步（同 `Item` 的 `place`）；不在任何一处里是 `undefined`。 */
  placeOf: (itemId: string) => ItemPlace | undefined;
}) {
  if (actions.liveDeck === null) return null;
  return (
    <>
      {items.map((item) => (
        <LiveDeckSlot
          key={item.id}
          item={item}
          actions={actions}
          {...deckFacts(item, work, actions, placeOf(item.id))}
        />
      ))}
    </>
  );
}

/**
 * 把一条登记给 live 胶囊：光标停在它身上时，胶囊上那几颗批阅按钮就是它的（作者
 * 2026-09-23：「顶栏胶囊也会携带应用、拒绝、基于 xx 修改这种侧边的选项」）。
 *
 * 每一只都是一句「调 `decideCard`」，和卡上的按钮同一个口子。自己不画任何东西。
 */
function LiveDeckSlot({
  item,
  actions,
  adopt,
  undoable,
  unsaved,
  targetLocked,
  lockedTitle,
  needsAuthor,
}: {
  item: ChangeItemView;
  actions: ItemActions;
  /** 胶囊上「应用」是哪一种主意（照原样应用，或者连同它依赖的那几条一起采纳）；`null` = 应用不了。 */
  adopt: CardDecision | null;
  undoable: boolean;
  /** 见 `LiveDeckHandle.unsaved`。 */
  unsaved: boolean;
  /** 见 `LiveDeckHandle.targetLocked`。 */
  targetLocked: boolean;
  /** 见 `LiveDeckHandle.lockedTitle`。 */
  lockedTitle: string | null;
  /** 见 `LiveDeckHandle.needsAuthor`。 */
  needsAuthor: string | null;
}) {
  const register = actions.liveDeck;
  /*
    失败的那一条（找不到 / 认不出）卡上一颗按钮都没有（作者 2026-09-23 P1），胶囊停在它身上也一样：预览中途变得用不上的那一条胶囊上
    写「失败」（P6），旁边再摆「放弃」「继续抽卡」就是两处说法不一。
  */
  const pending = item.status === "pending" && !actions.failed.has(item.id);
  const handle: LiveDeckHandle = {
    itemId: item.id,
    kind: item.kind,
    working: actions.settling?.itemId === item.id ? actions.settling.kind : null,
    adoptTogether: (itemIds, onEnd, onStep) =>
      decideCard(actions.hands, item, { kind: "adoptTogether", itemIds, onEnd, onStep }),
    busy: actions.busyId !== null,
    /*
      带 `onEnd` 的是 AI 照作者的话采纳（`decide_proposals`，作者 10-11）：要知道成没成、没成为什么。走「一起采纳」那一条路，只有这一条
      （或者连同它依赖的那几条）——逐条走的还是同一个 `adopt`，同一套落定、重判、记账，卡上那几句照旧由它挂在卡上；走完 / 停下交回 `onEnd`。
      `actions.hands` 是没包的那只手：live 那一声（`onCardTogether`，跳下一条）不叫，作者没按，光标不该被拽走。
    */
    adopt:
      adopt === null
        ? null
        : (onEnd) => {
            if (onEnd === undefined) return decideCard(actions.hands, item, adopt);
            const itemIds = adopt.kind === "adoptTogether" ? adopt.itemIds : [item.id];
            decideCard(actions.hands, item, {
              kind: "adoptTogether",
              itemIds,
              onEnd: (end) =>
                onEnd(
                  end.stop === null
                    ? { ok: true }
                    : end.stop.code === undefined
                      ? { ok: false, why: end.stop.why }
                      : { ok: false, why: end.stop.why, code: end.stop.code },
                ),
              // 带 `onEnd` 的就是替 AI 按的那只手（见上）：写进作品那一步要问作者的，它不问（挪时间点会颠倒，EXP-BATCH3 单 10 · T6）。
              by: "ai",
            });
          },
    unsaved,
    targetLocked,
    lockedTitle,
    needsAuthor,
    reject: pending ? (onEnd) => decideCard(actions.hands, item, { kind: "reject", onEnd }) : null,
    revise:
      pending && actions.hands.revise !== null
        ? (text) => decideCard(actions.hands, item, { kind: "revise", text, lead: "" })
        : null,
    undo: undoable ? () => decideCard(actions.hands, item, { kind: "undo" }) : null,
  };
  // 每次渲染都换一份新的（手里的闭包跟着面板的状态走）；登记那一头按「能做的事变没变」
  // 决定要不要让胶囊重画，不会因为这里每次都登记就转圈。
  const handleRef = useRef(handle);
  handleRef.current = handle;
  useEffect(() => {
    if (register === null) return;
    return register(handleRef.current);
  });
  return null;
}

/*
  ~~`LineageLinks`：两版互指那一行（L7，作者 2026-09-17）——「由上一版改出 · 看上一版」「已有新一版 · 看新一版」~~。作者 10-28：「新版本与旧版本是并行的，
  而不是替代关系，改名叫版本1、版本2，取消新/旧的说法」「新版本直接显示在提议卡片的右侧，呈横向<>切换风格」——一家几版收进一张卡组（`VersionDeck`）。
*/

/**
 * 「继续抽卡」那个框（作者 2026-10-11；原「在此基础上继续修改」，L7；作者 10-28：~~重新抽卡~~ → 继续抽卡，抽出来的是同一处的下一个版本，和前几版并列）。
 *
 * 框里写的是**给 AI 的一句话**（作者举的例子：「这段再收一点」），不是改这一条的内容。**可以不写**：不写直接按「继续抽卡」，
 * 替作者发 `REROLL_DEFAULT`（补那一句在 `submit` 里，胶囊上那一路也经它）。~~「送出去」~~ → 「继续抽卡」：同一个词说同一件事，
 * 按钮名和打开它的那一颗一样。
 */
function Refine({
  item,
  refine,
  hands,
}: {
  item: ChangeItemView;
  refine: ItemRefine;
  hands: CardHands;
}) {
  const redo = refine.lead !== "";
  /* 框开着的时候对话里又跑起了一轮（作者在底下输入框里发了一句）：发出去那一颗同卡上那两颗一起灰（EXP-BATCH3 单 13 · U1）。框里的字留着。 */
  const blocked = useAskBlocked("继续抽卡");
  return (
    <div className="mt-2">
      {/* 抬头（CONTROL 2026-10-11 定）：框是干什么的，一眼看得出；读屏名同一个词（下面那个输入框）。 */}
      <p className="mb-1 text-[12px] font-medium leading-5 text-(color:--c-5a5149)">继续抽卡</p>
      {redo && (
        // 作者得知道这一下会替他说什么，否则「继续抽卡」是一颗黑箱按钮。那一整段原文不摆，
        // 摆的是它要干的事。
        <p className="mb-1 text-[12px] leading-5 text-(color:--c-81766d)">
          会让 agent 按现在的原文重出一版。想补一句为什么，写在下面（可以不写）。
        </p>
      )}
      <textarea
        aria-label="继续抽卡"
        placeholder="想让它怎么改？可以不写，直接再抽一版"
        className="w-full rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1.5 text-[13px] leading-6 text-(color:--c-5a5149)"
        rows={2}
        value={refine.text}
        // 在框里点一下是去放光标的，不是去点这一条。不拦住，作者每挪一次光标正文就翻一次预览。
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => refine.change(event.target.value)}
      />
      <div className="mt-1.5 flex gap-2">
        {/*
          ~~**没写字就按不下去**（`disabled={empty}`）：「继续修改」不带话等于让 AI 猜作者要什么~~——作者 2026-10-11：「点击时输入可选文本框」。
          不写字照样按得下去，发的是 `REROLL_DEFAULT`（「换一种写法，重新出一版。」，CONTROL 定）：它自己就是一句完整的请求。
        */}
        <button
          type="button"
          data-refine-send=""
          className={`inline-flex items-center gap-1 ${BUTTON}`}
          disabled={blocked !== null}
          title={blocked ?? undefined}
          onClick={stopRow(() =>
            decideCard(hands, item, { kind: "revise", text: refine.text, lead: refine.lead }),
          )}
        >
          <Glyph name="reroll" />
          继续抽卡
        </button>
        <button type="button" className={`inline-flex items-center gap-1 ${BUTTON}`} onClick={stopRow(refine.cancel)}>
          {/* 画的 ✕（同状态小标「已拒绝」那一笔）。~~字符 `close`（×）~~：字符会进按钮的字里。 */}
          <Glyph name="statusRejected" />
          取消
        </button>
      </div>
    </div>
  );
}

/**
 * 把给的这几条叠成「同一处」（§4.1 / §4.2），按**这一处第一条**的 id 索引。
 *
 * **只管显示。** 这里没有任何一条路能通到 `ChangeApply`：`foldChanges` 回的
 * `FoldSpot` 里只有文本，采纳照旧走 `assess(item, work).apply`。想拿叠加的结果去写
 * 作品，类型上就走不通——那正是「合并的是显示，不是决定」（§二）在代码里的样子。
 *
 * 只有**两条以上**才成一处。一条也叠得出一个 `spot`，但那就是它自己。
 *
 * ~~整格清单拿它排每一行、`folded` 记哪几条不再单独出现~~：整格那一路删了（见 `ChangeListPanel` 末尾），摆在哪一行由
 * 「回复」那一层说（`CollabRound` 的 `groupProposals`）；这里只剩「同一处」那一行折着时的「最初 → 最后」（`SameSpotSummary`）
 * 和展开里每一步是第几步（`placeIn`）。
 */
function foldRows(items: ChangeItemView[], work: WorkText): Map<string, MergedRowData> {
  const spots = foldChanges(items, work).spots;
  const byId = new Map(items.map((one) => [one.id, one]));
  const rows = new Map<string, MergedRowData>();

  for (const spot of spots) {
    if (spot.steps.length < 2) continue;
    const parts: MergedPart[] = [];
    const needs: string[] = [];
    for (const step of spot.steps) {
      const one = byId.get(step.itemId);
      // 叠加只认它收到的那几条，所以这一支不该发生；真发生了也不猜——整处不合并，
      // 每一条各自还是一张卡，作者一条都不会少看。
      if (one === undefined) {
        parts.length = 0;
        break;
      }
      parts.push({ item: one, step, needs: [...needs] });
      needs.push(step.itemId);
    }
    if (parts.length < 2) continue;
    rows.set(parts[0].item.id, { spot, parts });
  }

  return rows;
}

/**
 * 「同一处」那一行展开之后，这一条是第几步、它那一步的「前→后」、轮到它之前得先采纳哪几条。
 *
 * 在给定的那一串上现叠一遍（`foldRows`），不信递下来的次序：前面那一步已经采纳 / 放弃了，这一串就叠不成一处，回
 * `undefined`——这一条照一张普通的卡画，判定照旧对着作者当前的作品算。
 */
function placeIn(members: ChangeItemView[], itemId: string, work: WorkText): ItemPlace | undefined {
  for (const row of foldRows(members, work).values()) {
    const index = row.parts.findIndex((part) => part.item.id === itemId);
    if (index >= 0) return { index, step: row.parts[index].step, needs: row.parts[index].needs };
  }
  return undefined;
}

/**
 * 「回复」里「同一处」那一行**折着时**摆的东西：和同类那一行同一个合成卡样子（作者 2026-09-23 P2：「同一处合并那一行同样套这个
 * collection 样式」）——抬头类名 + 圈数（`CollectionHead`）、「这一处被连着改了 N 次」、合起来的「最初 → 最后」、一条一行
 * （`CollectionLines`）、一句状态。~~抬头写第一条的「类名：标题名」~~。
 *
 * 「最初 → 最后」是叠加算出来的整段（`foldRows` 的 `spot`），**只管显示**：它没有 `apply`，采纳照旧在展开里逐条走。收着只两行（`CardPeek`，
 * 同单张卡），右下「展开」就地看完整的——**它不退成摘要**：点不开预览，展开里摆的又是一步一步的中间态，这里要是只剩两行，作者就再没有
 * 地方能看到这一处最后长什么样了。这一串此刻叠不成一处了（前面那一步已经处理掉），就不摆这一块——那一行不散（`CollabRound` 的
 * `useStickyRuns`），展开里那几张卡各说各的。
 */
function SameSpotSummary({
  items,
  work,
  failed,
  reveal,
  headerOnly,
}: {
  items: ChangeItemView[];
  work: WorkText;
  failed: ReadonlySet<string>;
  reveal: ((itemId: string) => void) | null;
  /** 展开着：只留表头和「这一处被连着改了 N 次」（见 `ChangeListPanel` 的 `summaryHeaderOnly`）。 */
  headerOnly: boolean;
}) {
  const [full, setFull] = useState(false);
  const row = [...foldRows(items, work).values()].find(
    (one) => one.parts.length === items.length,
  );
  const first = items[0];
  const name = first === undefined ? null : (cardNameParts(first, work)?.name ?? null);
  return (
    <div data-same-spot-summary="">
      <CollectionHead name={name} count={items.length} />
      <p className="text-[12px] leading-5 text-(color:--c-81766d)">这一处被连着改了 {items.length} 次</p>
      {!headerOnly && row !== undefined && (
        <div data-same-spot-result="" className="mt-1.5">
          {full ? (
            <Faces view={row.spot} layoutKey={`same-spot:${row.parts[0].item.id}`} />
          ) : (
            <CardPeek view={{ of: "faces", faces: row.spot }} />
          )}
          <div className="flex justify-end">
            <button
              type="button"
              data-card-expand=""
              aria-expanded={full}
              onClick={() => setFull(!full)}
              className="inline-flex items-center gap-0.5 text-[11px] text-(color:--c-81766d) underline decoration-(color:--c-d8cfc4) underline-offset-2 hover:text-(color:--c-5a5149)"
            >
              <Chevron open={full} className="!h-[1em] !w-[1em]" />
              {full ? "收起" : "展开"}
            </button>
          </div>
        </div>
      )}
      {!headerOnly && <CollectionBody items={items} work={work} failed={failed} reveal={reveal} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 按类别合起来的那一行上写什么（作者 2026-09-21：「一轮37条感觉可以合并一下，加上一些
// toggle，比如新~~资料卡~~参考资料（作者 09-24 改的名）：A；B；C，然后有一些最基本的内容，比如依据。这个toggle展开后是
// 现在的样子，按照类别来重新arrange一下呈现方式。」）
//
// ~~合在整格清单里（`CategoryRow` / `categoryRows`，5993520）~~：整格清单 09-09 就撤了
// （f3a114f），产品里这个面板只以「只画一条」挂在每次提议下面，那一行作者一次都看不到。
// 合起来这件事搬到了对话「回复」里（`CollabRound` 的 `groupProposals` / `FoldedRow`），
// 这里只剩那一行折着时摆的东西（`summaryOf`，`GroupSummary`）。
//
// 作者 2026-09-23 晚（P2）把那一行改成一张「合成卡」：「标题取消显示任何item标题，直接就是资料新增，右侧一个圈6，同时这个卡片背后有
// stack感UI……展开按钮改到右上角……点击汇总卡片中的某个item也能展开并跳转到该item所在的卡片位置」「这个部分每一条可以有个小的分割，
// 能看出来是好几条」。叠影和右上角那颗在 `FoldedRow`（它管开合），这里管卡面上写什么。
//
// ~~`fitNames` / `categoryHeadline` / `NAME_BUDGET` / `CategoryRowData`（抬头「资料新增：A；B；C……还有 N 条」、按字数截、
// 「摆出来的 + 还有的 = 这一类一共几条」那个口径）~~：抬头不再列任何名字，也就没有「还有几条没摆下」要数；名字全在下面一条一行里。
// ---------------------------------------------------------------------------

/**
 * 合成卡的抬头：只写类名，右边一个圆圈数字（作者 2026-09-23：「直接就是资料新增，右侧一个圈6」）。
 *
 * 圈是 CSS 画的（`rounded-full` + 描边），**不用 Unicode 圈字**：⑳ 往后就没有了，一轮三十几条的那一行画不出来；字体里也不一定有。
 * 右边空出一格给 `FoldedRow` 摆在右上角的那颗 chevron。
 */
function CollectionHead({ name, count }: { name: string | null; count: number }) {
  return (
    <div data-collection-head="" className="flex items-center gap-2 pr-8">
      {name !== null && (
        <span data-collection-name="" className="text-[13px] font-medium leading-6 text-(color:--c-3f4844)">
          {name}
        </span>
      )}
      <span
        data-collection-count=""
        className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-(color:--c-d6cbbd) bg-white px-1.5 text-[11px] font-medium leading-none tabular-nums text-(color:--c-6b6158)"
      >
        {count}
      </span>
    </div>
  );
}

/*
  ~~`STATUS_DOT`：每行右端那颗小点的颜色，一张 `bg-[#…]` 类名表~~——挪到 `statusWords.ts` 的 `STATUS_INK`，写成色值：那一行的淡底要拿同一个
  色值加透明度（作者 2026-09-28），类名拼不出来。live 面板那张紧凑列表的状态点照旧读同一张（`LiveProgressCard`）。
*/

/**
 * 合成卡里一条一行：「标题 — 理由」截一行，条与条之间一道细线，右端一个小状态（点 + 词）。
 *
 * **每一行按它那颗墨点的颜色上一层淡底**（作者 2026-09-28：「收缩为合并堆叠卡片的时候，proposal item也要变背景色，以更好让用户观察。
 * 颜色和现在墨点颜色一致，但是加一定透明度，淡色的背景即可」）：`inkTint(状态, LINE_TINT)`，悬停深一档（`LINE_TINT_HOVER`）。只在这里
 * （折着的合成卡）上，展开之后摆的是真卡片，不上。
 *
 * **点一行 = 展开这一叠、滚到那一条的卡、闪一下**（作者：「点击汇总卡片中的某个item也能展开并跳转到该item所在的卡片位置」）。走 `reveal`
 * （`onRevealItem` → `revealProposedItem`：卡折着就朝那一行发 `PROPOSAL_GROUP_REVEAL`，那一行自己展开、画出卡、再滚过去）——和主界面上
 * 点 diff 回侧栏、两版互指是同一条路，不另写。**只跳，不进 live**（CONTROL 10-29 定：合成那一行点开跳到那条卡照旧，单子 order-fe-card-jump-diff
 * 第 3 条；~~已处理的那几条是作者 09-23 说的「不再进入 live mode」~~，那半句 10-29 推翻了，理由换成这一条）：进 live 看 diff 是卡头 ↗ 那一下的事
 * （待处理的进预览，已处理的看当时的改动；~~点卡身那一下~~，作者 10-28）。
 *
 * ~~最多摆 5 行、多出来的写「还有 N 条」~~：点一行才跳得到那张卡，没摆出来的那几条就跳不过去了——一条一行，全摆。
 * ~~整行一个名字时每行只写依据~~（CONTROL 2026-09-23）：那时名字在抬头里（「第3章 青绫纸 ×3」）；抬头只剩类名之后，名字只在这一行里。
 */
function CollectionLines({
  items,
  work,
  failed,
  reveal,
}: {
  items: ChangeItemView[];
  work: WorkText;
  failed: ReadonlySet<string>;
  reveal: ((itemId: string) => void) | null;
}) {
  // 墨点色在 JS 里按主题换（`statusWords.ts` 的 `themedInk`）：换主题时这里跟着重画。
  useThemeChoice();
  return (
    <ul data-collection-lines="" className="mt-2 divide-y divide-(color:--c-ebe3d8) border-t border-(color:--c-ebe3d8)">
      {items.map((item) => {
        const status = cardStatusOf(item, failed);
        const why = item.rationale.trim();
        return (
          <li key={item.id}>
            <button
              type="button"
              data-collection-line={item.id}
              disabled={reveal === null}
              onClick={reveal === null ? undefined : () => reveal(item.id)}
              style={
                {
                  "--line-tint": inkTint(status, LINE_TINT),
                  "--line-tint-hover": inkTint(status, LINE_TINT_HOVER),
                } as CSSProperties
              }
              // 淡底往两边各多出 8px（`-mx-2` + 加宽），字和表头照旧对齐；行与行之间留 2px，那道细线不贴着底色。
              className="group -mx-2 my-0.5 flex w-[calc(100%+16px)] items-center gap-2 rounded-md bg-[var(--line-tint)] px-2 py-1.5 text-left transition-colors enabled:hover:bg-[var(--line-tint-hover)] disabled:cursor-default"
            >
              {/*
                字色比卡面上那一版各深一档（~~`#81766d` / `#9a8f84`~~）：垫了淡底之后对比度往下掉，理由那段灰字从 4.1 掉到 3.4–3.7、状态词从
                3.0 掉到 2.4–2.6；换成 `#6f655c` / `#7d7268` 之后在五档淡底上是 4.4–4.8 / 3.6–3.9，比原来还清楚一点。
              */}
              <span
                data-proposal-group-line=""
                className="min-w-0 flex-1 truncate text-[12px] leading-5 text-(color:--c-6f655c) group-enabled:group-hover:text-(color:--c-5a5149)"
              >
                <span className="text-(color:--c-5a5149)">{cardSubject(item, work)}</span>
                {why !== "" && <span> — {why}</span>}
              </span>
              <span
                data-line-status={status}
                className="flex shrink-0 items-center gap-1 text-[11px] leading-5 text-(color:--c-7d7268)"
              >
                <span
                  aria-hidden="true"
                  data-status-ink=""
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: statusInk(status) }}
                />
                {STATUS_WORD[status]}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 状态句里各档**按这个次序**摆：待处理的排头——作者不展开就要知道里面还有没有要他拿主意的；然后已采纳、已拒绝、失败（CONTROL
 * 2026-09-23 那四个词）。说法和卡首行那个 badge 是同一张表（`STATUS_WORD`）。~~「已放弃」「已被顶掉」~~。
 */
const STATUS_ORDER: readonly CardStatus[] = ["pending", "adopted", "rejected", "failed", "superseded", "stale", "reverted"];

/**
 * 「3 条待处理 · 1 条已采纳 · 1 条失败」。一条都没有的那一档不说。收的是卡上显示的状态：失败的那几条后端仍是 `pending`，这里**不算
 * 待处理**（作者 2026-09-23）。
 */
export function groupStatusSentence(statuses: readonly CardStatus[]): string {
  return STATUS_ORDER.flatMap((status) => {
    const count = statuses.filter((one) => one === status).length;
    return count === 0 ? [] : [`${count} 条${STATUS_WORD[status]}`];
  }).join(" · ");
}

/** 这一条卡上显示的状态：后端的状态，待处理里用不上的那几条是「失败」。 */
function cardStatusOf(item: ChangeItemView, failed: ReadonlySet<string>): CardStatus {
  return item.status === "pending" && failed.has(item.id) ? "failed" : item.status;
}

/**
 * 「回复」里合起来那一行**折着时**摆的东西（作者 2026-09-23 P2）：
 *
 * - 抬头只写类名 + 圈数（`CollectionHead`）；
 * - 下面一条一行「标题 — 理由」，条与条之间一道细线，右端一个小状态；点一行跳到那张卡（`CollectionLines`）；
 * - 一句状态（`groupStatusSentence`），不展开也知道里面还有没有要拿主意的。~~「展开这 N 条」那一行~~：右上角那颗 chevron 接手
 *   （`FoldedRow`）。
 *
 * 读的是**活的清单**：名字可能被作者改过（`editedByAuthor`），状态更是一直在变。
 */
function GroupSummary({
  items,
  work,
  failed,
  reveal,
  headerOnly,
}: {
  items: ChangeItemView[];
  work: WorkText;
  failed: ReadonlySet<string>;
  reveal: ((itemId: string) => void) | null;
  /** 展开着：只留表头（见 `ChangeListPanel` 的 `summaryHeaderOnly`）。 */
  headerOnly: boolean;
}) {
  const name = items.map((item) => cardNameParts(item, work)).find((one) => one !== null)?.name ?? null;
  return (
    <div data-proposal-group-summary="">
      <CollectionHead name={name} count={items.length} />
      {!headerOnly && <CollectionBody items={items} work={work} failed={failed} reveal={reveal} />}
    </div>
  );
}

/**
 * 合成卡折着时表头下面那一块：一条一行（`CollectionLines`）+ 一句状态。展开着不画（`headerOnly`）——展开的卡自己就说明了。
 */
function CollectionBody({
  items,
  work,
  failed,
  reveal,
}: {
  items: ChangeItemView[];
  work: WorkText;
  failed: ReadonlySet<string>;
  reveal: ((itemId: string) => void) | null;
}) {
  return (
    <>
      <CollectionLines items={items} work={work} failed={failed} reveal={reveal} />
      <p data-proposal-group-status="" className="mt-1.5 text-[12px] leading-5 text-(color:--c-8b5716)">
        {groupStatusSentence(items.map((item) => cardStatusOf(item, failed)))}
      </p>
    </>
  );
}

/**
 * 正在等一次写入落地的那一条。`wrote` = `settleWork` 交回来的那一下：`null` 还在等，`true` 落盘了，`false` 没落盘。
 * ~~`started` = 这一笔已经进链了（先见 `saving` 才算数）~~：不再看保存状态的中间帧，见 `settleWork`。
 *
 * 两种：采纳（落定之后记 `adopted` 并带上采纳记录——`before` 是按下那一刻的作品，`apply` 是写的那一笔）；撤回（落定
 * 之后记账——后端把它放回 `pending`，作者 2026-09-23「撤销后可以再应用」；`restoring` = 这一笔是复原删除，落定之后还要看后端判的是放回去了还是「已经修改」）。
 *
 * **落定之后那一步为什么还要借一次渲染**（`wrote` 写进 state、由 effect 接手，而不是 `await` 完就地往下走）：采纳记录的
 * 「后」是写完之后的作品（`undoWork`），而写落定的那一刻 React 可能还没把它渲染出来——回包抢在渲染前面，正是这一单要治
 * 的那种先后。`wrote` 这一笔排在上层改作品的那几笔 `setState` 后面，接手的那一次渲染里它们一定都在。
 */
type Awaiting =
  | { mode: "adopt"; itemId: string; wrote: boolean | null; apply: ChangeApply; before: UndoWork; generation: number }
  | { mode: "undo"; itemId: string; wrote: boolean | null; restoring: boolean; generation: number };

/** 接线层经 `ApplyEcho` 交回来的那几样。每一笔开头清空。 */
type Echoed = {
  created: string | null;
  restored: "restored" | "modified" | null;
  structure: { before: Structure; after: Structure } | null;
  swapped: readonly SwappedCard[] | null;
};

const NO_ECHO: Echoed = { created: null, restored: null, structure: null, swapped: null };

/*
  ~~读清单的全局序号（`readSequence` / `nextRead`）住在这里~~：搬到了 `changeListReads.ts`——清单改成同一条对话共用一趟读，
  号跟着那一趟走，共用的几张卡拿同一个号。
*/

/*
  ~~`samePayload`：「改一改」存回去之前比一下改没改，一个字没动就不发 PATCH（不然那一条永久戴上「作者已改」）~~——「改一改」作者
  2026-10-11 从卡上撤了，这道守卫只为它守，跟着撤。
*/

/** 一种画法都没给（见 `ChangeListPanel` 开头）。导出给测试对这一句。 */
export const NO_MODE = "ChangeListPanel 要一种画法：onlyItemId / deckOnly / summaryOf / sameSpotOf";

const NO_CARD_ORDER: ReadonlyMap<string, number> = new Map();
const NONE_AHEAD: ReadonlySet<string> = new Set();

/**
 * 读回来的清单叠上 `adoptedAhead`：还读成待处理、后端已经说采纳成了的那几条换成已采纳（只换状态：采纳记录要等重读，撤回判定那两处见 `ahead`）。
 * 一条都没叠就原样交回同一份，不让依赖它的那几段白跑。`ahead` 是这一次叠了哪几条。
 */
function aheadOver(
  read: Record<string, ChangeItemView[]>,
  adoptedAhead: ReadonlySet<string> | undefined,
): { itemsBySet: Record<string, ChangeItemView[]>; ahead: ReadonlySet<string> } {
  if (adoptedAhead === undefined || adoptedAhead.size === 0) return { itemsBySet: read, ahead: NONE_AHEAD };
  const ahead = new Set<string>();
  const itemsBySet: Record<string, ChangeItemView[]> = {};
  for (const [setId, items] of Object.entries(read)) {
    itemsBySet[setId] = items.map((one) => {
      if (one.status !== "pending" || !adoptedAhead.has(one.id)) return one;
      ahead.add(one.id);
      return { ...one, status: "adopted" };
    });
  }
  return ahead.size === 0 ? { itemsBySet: read, ahead: NONE_AHEAD } : { itemsBySet, ahead };
}

export function ChangeListPanel({
  threadId,
  work: bookWork,
  undoWork,
  undecided = false,
  timePoint,
  applyToWork,
  settleWork,
  remote,
  adoptedAhead,
  workGeneration = 0,
  saveStatus,
  onRefine,
  versions,
  onRevealItem,
  preview,
  cardOrder = NO_CARD_ORDER,
  onLocated,
  activity,
  onlyItemId,
  sameSpot,
  deckOnly,
  summaryOf,
  sameSpotOf,
  summaryHeaderOnly = false,
  onDecision,
  onSettled,
  onSettling,
  liveDeck,
  onCardDecided,
  onCardTogether,
  manage = false,
}: ChangeListPanelProps) {
  /*
    四种画法一次给一种（这一条 / `deckOnly` / `summaryOf` / `sameSpotOf`）。一种都不给就当场报错，在挂上的那一刻、读清单之前：
    ~~不给就是整格清单~~那一路删了（见末尾那一段），留一条静悄悄什么都不画的路，比报错更难发现。
  */
  if (onlyItemId === undefined && deckOnly !== true && summaryOf === undefined && sameSpotOf === undefined) {
    throw new Error(NO_MODE);
  }
  /** 这一页只能看（单子 order-fix-readonly-import）：卡上会写的那几颗都灰着（`ItemActions.elsewhere`）。 */
  const elsewhereHere = useBookElsewhere();
  const [sets, setSets] = useState<ChangeSetView[] | null>(null);
  /** 读回来的那一份。下面各处读的是叠上 `adoptedAhead` 的那一份（`itemsBySet`）。 */
  const [readItemsBySet, setItemsBySet] = useState<Record<string, ChangeItemView[]>>({});
  const { itemsBySet, ahead } = useMemo(() => aheadOver(readItemsBySet, adoptedAhead), [readItemsBySet, adoptedAhead]);
  /** 读回来过几次（换一份清单算一次）：卡组拿它认「抽完了、读回来了，还没有新的一版」（`VersionDeck` 的 `loads`）。 */
  const loadCount = useRef(0);
  const loads = useMemo(() => {
    loadCount.current += 1;
    return loadCount.current;
    // 只跟着读回来的那一份变（叠上 `adoptedAhead` 不是读回来了一次）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readItemsBySet]);
  /**
   * 卡上写名字用的那一份作品：书（`bookWork`）外加「这条对话里还待处理的提议新铸的那几样叫什么」（单子 fe-pending-names）——一条提议指着
   * 同一轮刚提、还没应用的新节点 / 新章……时，卡上写它的标题（还没应用），不说「书里没有的…」。判定一概不看那一格，整个面板都用这一份。
   */
  const work = useMemo(() => withPendingNames(bookWork, Object.values(itemsBySet).flat()), [bookWork, itemsBySet]);
  /*
    读回来一批就登记（作者 10-15 第 4 条，`proposalEdits.ts`）：主界面上画 diff 的那几格只拿得到 live 落点，要在上面改字得按条目 id 找到这一条（payload、
    AI 原稿、是不是待处理）。
  */
  useEffect(() => {
    rememberProposals(threadId, Object.values(itemsBySet).flat());
  }, [threadId, itemsBySet]);
  /** 主界面上改了、还没存上的那几条：「应用」按不下去（`ItemActions.unsavedEdits`）。 */
  const unsavedEdits = useUnsavedProposalEdits();
  /** 手上这份清单是哪一次读回来的（`nextRead`）。和 `itemsBySet` 一起写。 */
  const [readAt, setReadAt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [awaiting, setAwaiting] = useState<Awaiting | null>(null);
  const [stranded, setStranded] = useState<string[]>([]);
  const [noPoint, setNoPoint] = useState<string[]>([]);
  const [unsaved, setUnsaved] = useState<string[]>([]);
  const [refused, setRefused] = useState<Record<string, string>>({});
  // ~~`editing`：「改一改」那个框开在哪一条上~~（作者 2026-10-11 撤了）。
  /**
   * 「继续抽卡」那个框开在哪一条上、里面写着什么。`null` = 没开。
   *
   * `lead` 是这一次开框的**由头**：`""` 是作者自己点「继续抽卡」；非空是
   * 「使用新版重做」那一处——那句话（带着现在的原文）要接在作者写的话前面
   * 一起发出去。**两处共用这一个框**，不做成两套（作者 09-18 的话是同一件事：基于上一条
   * 提议改，可以添加理由）。
   */
  const [refining, setRefining] = useState<
    { itemId: string; text: string; lead: string } | null
  >(null);
  // ~~`rejecting`：「放弃」那个写理由的框开在哪一条上~~（作者 2026-10-11：点「放弃」直接放弃）。
  /**
   * 正在采纳的那一条：按下去那一刻起（打点、写进正文、等落定、记状态、重读），到 `finish` 为止。见 `ItemActions.settling`。
   *
   * 不能等 `awaiting`：它要等写进正文之后才有，而写进正文那一刻正文就换了——这一条对着新正文判「找不到」，别的卡跟着报「定位不住」，
   * 胶囊闪成失败、按钮全没（fe-apply-loading 在判据里撞见的）。
   */
  const [adopting, setAdopting] = useState<string | null>(null);
  /** 正在放弃的那一条（那一趟 PATCH 加重读还没回来）。见 `ItemActions.settling`。 */
  const [discarding, setDiscarding] = useState<string | null>(null);
  /** 撤回走到一半停下时各条留的那句话。见 `UndoNote`。 */
  const [undoNotes, setUndoNotes] = useState<Record<string, UndoNote>>({});
  /** 正在撤回的那一条（五步里的任何一步，含等写入落地那一段）。 */
  const [undoingId, setUndoingId] = useState<string | null>(null);
  /**
   * 删除类已采纳条目的墓碑，按墓碑 id。`null` = 读不回来（已经被复原用掉、或根本没有）——撤不回。
   * 不在表里 = 还没读，那一条先什么都不摆（`ItemActions.undo.look`）。
   */
  const [tombstones, setTombstones] = useState<Record<string, TombstoneRead | null>>({});
  /** 这一笔写进去之后接线层交回来的东西（`ApplyEcho`）。同一时刻只有一笔在等（`busyId`），一格就够。 */
  const echoed = useRef<Echoed>({ ...NO_ECHO });
  /** 这一页里采纳成了的新增各建了哪一行（EXP-BATCH4 P5，`earlierCreated`）：条目 id → 那一行的 id。 */
  const createdHere = useRef(new Map<string, string>());
  /** 本次挂载里已经打过点的那几把键（变更集 id；撤回是 `undo:<条目 id>`）。见 `ensurePoint` 抬头里的凭据一。 */
  const pointed = useRef<Set<string>>(new Set());
  /**
   * 「一起采纳」那条链正等着的那一条走完了没有（§4.7）。`null` = 没有人在等。
   *
   * 采纳整条（写落定、记状态、重读）没有一个 promise 可等——`settleWork` 只管到写落定那一步，所以这里补一个：`adopt`
   * 走到任何一个终点都叫一次 `finish`，等着的那一步才知道该往下走还是就此停下。
   */
  const landed = useRef<((ok: boolean, why?: string, code?: "needs_author") => void) | null>(null);
  /**
   * 这一趟「一起采纳」开跑之前已经一次问过的那几条（`RemoteHands.gateMany`，BATCHDELETE 第 0 步）。轮到它时 `adoptRemotely` 认出来就不再弹框、当场拿掉；
   * 这一趟走完 / 停下整份清掉。只记是哪一条：删章 / 删时间点删的是哪一个写死在条目上（`target`），轮到它时重判出来还是那一个。
   */
  const askedAhead = useRef(new Set<string>());
  /** 「一起采纳」停在哪儿（`ItemActions.togetherStop`）。 */
  const [togetherStop, setTogetherStop] = useState<{ card: string; text: string } | null>(null);
  /** `why`：没走成时「一起采纳」停下那句话里的理由（会话那一层一笔没写时有，见 `adopt`）；没给就是那句通用的。 */
  const finish = (ok: boolean, why?: string, code?: "needs_author") => {
    // 采纳走到任何一个终点，预览都该熄掉——成了，那份「改完之后的样子」已经是正文
    // 本身，再摆一份逐字着色就是拿它和它自己比；没成，屏幕上留着一份**没有发生**的
    // 正文，那比什么都不显示更糟。挂在 `finish` 上是因为它恰好就是「所有终点」的
    // 那一个汇合处（三条早退 + 写入落定之后那一次）。
    preview.clear();
    setAdopting(null);
    const resolve = landed.current;
    landed.current = null;
    if (resolve !== null) resolve(ok, why, code);
  };
  /**
   * 这一条已经有结论了（后端 409 `not_pending`：「已经有结论了（已采纳）」，CONTROL 11-02 转 be 那一笔起凡是改待处理条目的写都拿采纳锁、只认待处理）：
   * 卡上照后端那一句、接着说这一次怎么了；清单照常重读，卡跟着换成那个结论。不挂「清单没读出来」那一档。
   */
  const noteDecided = (itemId: string, detail: string, what: string) =>
    setRefused((prev) => ({ ...prev, [itemId]: `${bareWhy(detail, "已经有结论了")}，${what}。` }));
  /**
   * 渲染时抄一份最新的。链是一条跨了好几次往返的异步流程，闭包里那份 `work` 在它
   * 走到第二条的时候早就旧了——而**第二条的判定必须对着第一条写完之后的作品算**，
   * 那正是这一整条链存在的理由。
   *
   * 靠得住的原因：`finish` 发生在两次网络往返之后（状态 PATCH + 重读），而
   * `applyToWork` 在那之前就已经 resolve 了（它现在会 `await` 一道门，但 resolve
   * 的那一刻作品要么已经改完、要么作者取消了整条链）。上层把作品改完、重渲染，
   * 这个 ref 也就跟着换新了。`itemsBySet` 那一份可能还差一次重读——不要紧，链只拿它认**下一条**，
   * 而下一条本来就还是 `pending`。
   */
  const latest = useRef({
    work,
    undoWork,
    itemsBySet,
    // 卡的先后（`ordered`，下面才算出来；layout effect 每次渲染换成那一份）。
    ordered: [] as readonly ChangeItemView[],
    saveStatus,
    workGeneration,
    applyToWork,
    settleWork,
    adopt: (_i: ChangeItemView, _a: ChangeApply | null, _b?: readonly string[], _r?: RemoteRun, _by?: AdoptBy, _o?: number, _t?: AdoptSeen) => {},
  });

  /**
   * 读这条对话的清单。**同一条对话挂着的几张卡共用一趟**（`changeListReads.ts`，CONTROL 2026-09-23：一轮 37 张卡，点一下「应用」
   * 从前就是 37 趟），`want` 说要多新：听到第几次动静（`activity`），或者刚写过、要一趟此刻之后的。
   */
  // 「协作对话管理」里连已删除那几轮一起读（`manage`，单 35）：另记一份，不和协作栏那一份互相搭。
  const load = useCallback((want: Freshness) => readChangeList(threadId, want, manage), [threadId, manage]);
  /** 此刻渲染着的 `activity`（异步那几条路走到一半时，闭包里那份可能已经旧了）。 */
  const activityNow = useRef(activity);
  activityNow.current = activity;
  /**
   * 本机刚写完这条对话的清单之后那一趟读要多新。
   *
   * `decided`：这一笔是一次决定、而且接线层接了 `onDecision`——接线层答应过「做了决定，`activity` 涨 1」（见那个 prop），于是
   * 这一趟算作已经看见了 +1 之后那一次动静：它本来就是在这一笔写完之后才发的。其余几张卡听到 +1 重读，搭的就是这一趟——
   * 一次决定一趟读，不是挂着几张卡就几趟。
   */
  const afterWrite = (decided: boolean): Freshness => {
    wroteChangeList(threadId);
    return { after: "now", tag: activityNow.current + (decided && onDecision !== undefined ? 1 : 0) };
  };

  useEffect(() => {
    // 换脉络就是换一份清单：旧的那次读回来时不许再写进 state。
    let live = true;
    setSets(null);
    setItemsBySet({});
    setFailure(null);
    setAwaiting(null);
    setAdopting(null);
    setStranded([]);
    setNoPoint([]);
    setUnsaved([]);
    setRefused({});
    setRefining(null);
    setUndoNotes({});
    setUndoingId(null);
    setTombstones({});
    pointed.current = new Set();
    void (async () => {
      // 挂上来就读一遍（重挂照旧重读）；同一刻挂上来的几张卡搭同一趟。
      const result = await load({ since: activityNow.current, mount: true });
      if (!live) return;
      if (!result.ok) {
        setFailure(result.detail);
        return;
      }
      setSets(result.sets);
      setItemsBySet(result.items);
      setReadAt(result.readAt);
      setFailure(result.detail);
    })();
    return () => {
      live = false;
    };
  }, [load]);

  /**
   * 回包丢了以后这一条在后端是什么样（「应用」「撤回」发出去了、没回话）：重读清单（此刻之后的那一趟，不搭别人早先发出去的），交回读回来的这一条；读不回来、
   * 清单上没有它是 `undefined`。不叫「做了决定」——读回来才知道有没有，调用方定。
   */
  const readBack = async (item: ChangeItemView): Promise<ChangeItemView | undefined> => {
    const fresh = await load(afterWrite(false));
    if (!fresh.ok) {
      setFailure(fresh.detail);
      return undefined;
    }
    setSets(fresh.sets);
    setItemsBySet(fresh.items);
    setReadAt(fresh.readAt);
    setFailure(fresh.detail);
    return (fresh.items[item.setId] ?? []).find((one) => one.id === item.id);
  };

  /** 重读。后端会连带把同组其它条目改成 `superseded`，一次 PATCH 的回音不是全部真相。 */
  const reload = async (want: Freshness) => {
    const result = await load(want);
    if (!result.ok) {
      setFailure(result.detail);
      return;
    }
    setSets(result.sets);
    setItemsBySet(result.items);
    setReadAt(result.readAt);
    setFailure(result.detail);
  };

  /**
   * 热刷新：协作那一侧一有动静就重读一遍（见 `activity`）。
   *
   * **不是 `setInterval`。** 定时刷新会在作者读到一半时把列表换掉——那条理由和
   * `design.md §5.2` 拒绝「定时存快照」是同一条，一个字都没变。这里换的是**事件**：
   * `activity` 只在「某次工具调用有了返回」「一轮结束」这两刻涨，也就是真的可能刚有
   * 新条目落库的时候。agent 不动，这一格就一次都不重读。
   *
   * `seen` 的初值是挂载那一刻的 `activity`，所以重挂本身不重读——上面那个 effect
   * 已经读过一遍了，再读一遍是白发两轮请求。
   *
   * 依赖里只有 `activity`：`reload` 每次 render 都是新的函数，列进来等于每渲染一次
   * 重读一次。
   */
  const seenActivity = useRef(activity);
  useEffect(() => {
    if (activity === seenActivity.current) return;
    seenActivity.current = activity;
    void reload({ since: activity });
  }, [activity]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 删除类已采纳条目先读墓碑，再判撤不撤得回（§4.2.5）：删掉的东西不在作品里，「原来那一组兄弟、那几处引用」只有墓碑
   * 里有。每张墓碑读一次；撤回第 1 步会再读一次最新的（`undo`）。
   *
   * 读不回来记 `null`，那一条就是「已经修改，无法撤回」——墓碑被复原用掉了、或根本没有，都复原不了。
   *
   * 依赖里只有 `itemsBySet`：`tombstones` 进依赖表，读回来一张就再跑一遍，白算一趟。
   */
  /**
   * 每读回来一批，就把**还待处理**的那几条逐条报上去：id + 落点（L10）。
   *
   * 只报 `pending`：已经采纳 / 放弃的那几条没有 diff 可画，跳过去屏幕上什么都没有。
   *
   * 回调走 ref，不进依赖表：会话那个对象每次渲染都是新的，进了依赖表这一段每渲染
   * 一次就重跑一趟（送不送得出去由会话那边按「那一份变没变」判，所以不会乱亮，但白跑）。
   */
  /**
   * 全部条目，**按作者该读的顺序**：先按变更集（后端按 `created_at` 给），集内按**协作栏里卡片从上往下的先后**（`cardOrder`，
   * 拿不到退回 `position`，见 `proposalsInCardOrder`）。~~集内按 `position`~~——作者 2026-09-27：「live mode队列为什么不按照输出的顺序
   * 显示？」
   *
   * **这是全仓唯一那一份「提议的次序」**，两处共用：下面那一列卡片按它从上往下画，
   * live 那一队也按它排（作者 2026-09-20：「live mode 显示的顺序应该和 proposal 卡片
   * 从上往下看的顺序一致」）。所以它摆在这里——报落点那一段要用它，而那一段在下面。
   *
   * **不是两处各排一次**：各排一次的话两边碰巧一样，哪天分了岔也看不出来，而这正是
   * 2026-09-20 出过的事（报落点那一遍当时走的是 `Object.values(itemsBySet).flat()`，
   * 没排序；今天集不多才没发作）。
   *
   * 叠加同样要它——「同一处」是一条条叠出来的副产品，顺序换了，中间态也就跟着换了（§4.2）。
   */
  const ordered = useMemo(
    () => proposalsInCardOrder(sets ?? [], itemsBySet, cardOrder),
    [sets, itemsBySet, cardOrder],
  );
  /**
   * 这份清单里判成「失败」的那几条（`failedProposals`：待处理、找不到 / 认不出、又不是「同一处」里在等前一步的那一步）。卡上写「失败」、
   * 灰暗、不摆应用 / 放弃；报给 live 时当「定位不住」，不进队列；合成那一行的状态句里单算（作者 2026-09-23）。
   */
  const busyItem = adopting ?? (awaiting === null ? undoingId : awaiting.itemId);
  /** 正在落定的那一条、那一件（见 `ItemActions.settling`）。 */
  const settling: { itemId: string; kind: "adopt" | "reject" } | null =
    adopting !== null
      ? { itemId: adopting, kind: "adopt" }
      : discarding !== null
        ? { itemId: discarding, kind: "reject" }
        : null;
  const onSettlingRef = useRef(onSettling);
  onSettlingRef.current = onSettling;
  const settlingKey = settling === null ? null : `${settling.kind}:${settling.itemId}`;
  useEffect(() => {
    if (settling === null) return;
    onSettlingRef.current?.(settling.itemId, settling.kind);
    return () => onSettlingRef.current?.(settling.itemId, null);
  }, [settlingKey]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 挂在待定的新故事线 / 新节点上的那几条新节点（C1 1.2）。卡、胶囊、live 那一队读的都是这一份。 */
  const chains = useMemo(() => planChains(ordered, work), [ordered, work]);
  const failedIds = useMemo(() => {
    const failed = failedProposals(ordered, work);
    /*
      **正在落的那一条不算**：采纳写进正文之后、状态记上之前，它对着新正文判「找不到」（它要改的那句已经被它自己换掉了）——那一刻卡
      闪成「失败」、按钮全没，作者看见的是自己刚点的那一条坏了。
    */
    if (busyItem !== null) failed.delete(busyItem);
    return failed;
  }, [ordered, work, busyItem]);

  const onLocatedRef = useRef(onLocated);
  onLocatedRef.current = onLocated;
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  useEffect(() => {
    const report = onLocatedRef.current;
    const settled = onSettledRef.current;
    if (report === undefined && settled === undefined) return;
    /*
      **走的是 `ordered`，也就是卡片从上往下那一份次序**，而不是
      ~~`Object.values(itemsBySet).flat()`~~（2026-09-20 改）。

      那一版没排序：集的先后看的是对象键的次序、集内看的是接口回来的次序，而卡片那一列
      按 `ordered` 画。**同一份数据两种次序**，今天集不多才没发作。

      名次（`rank`）跟着报上去，live 那一队按它排队——一份顺序两处共用，不是两边各排一次
      碰巧一样。理由写在 `ordered` 那一段上。
    */
    // 类名、那一句理由跟着报上去（第二期 2c：输入框上面那一条弹出来那一栏每一行摆「名字、改哪里、一句说明」）。
    const faceOf = (one: ChangeItemView): LiveFace => ({
      kind: one.kind,
      title: cardSubject(one, work),
      name: categoryNameOf(one.kind, one.base, one.payload),
      note: one.rationale,
    });
    ordered.forEach((one, rank) => {
      if (one.status !== "pending") {
        /*
          有结论的那几条逐条报上去（L11）。**每次重读都照报一遍**，不记「报过没有」：
          状态机那一支是幂等的（已经收口的再报一次原地返回），而记一本账就得有人负责
          换脉络时清空它。
        */
        settled?.(one.id, one.status, liveAppliedTargetOf(one, work), rank, readAt, faceOf(one), one.setId);
        return;
      }
      if (report === undefined) return;
      const chain = chains.get(one.id);
      /*
        挂在待定的线 / 上级上的那一条（C1 1.2）：目标照链叠出来的那一份算，链上那几条一起带上（`liveChainTargetOf`），大纲上才有地方挂它
        的绿影。依赖的那条放弃了的，采纳不了，同失败那几条不进 live 队列（不画绿影）。
      */
      const located =
        chain?.of === "needs"
          ? liveChainTargetOf(one, chain, (itemId) => ordered.find((entry) => entry.id === itemId), work)
          : liveTargetOf(one, work);
      const unusable = failedIds.has(one.id) || chain?.of === "blocked";
      /*
        「由哪一版改出」原样往上递（L7）：live 那一队据此把新一版并进原来那一处，
        两版占一格，胶囊上才切得了「第 1 / 2 版」。

        **这一格取自后端那一条记录**（`derivedFromItemId`），不在这一层按「同一类、
        同一目标」自己认亲：那样认出来的是「碰巧改同一处的两条」，而不是作者真的
        点了「在此基础上继续修改」的那两条。字段没有（旧条目、旧库）就是 `null`。
      */
      report(
        one.id,
        isUnlocatable(located) || unusable ? null : located,
        one.derivedFromItemId ?? null,
        rank,
        readAt,
        // 失败的那几条用不上，不进 live 队列（作者 2026-09-23）：会话记着它，进入预览时不排它、流过来也不追加。
        unusable,
        faceOf(one),
        one.setId,
      );
    });
    // `readAt` 和 `itemsBySet` 同一次提交里一起写，`ordered` 跟着变；列进来只为不漏。
  }, [ordered, work, readAt]);

  useEffect(() => {
    const wanted = new Set<string>();
    Object.values(itemsBySet)
      .flat()
      .forEach((one) => {
        if (one.status !== "adopted") return;
        const application = parseApplication(one.application);
        if (application !== null && "tombstoneId" in application && !(application.tombstoneId in tombstones)) {
          wanted.add(application.tombstoneId);
        }
      });
    if (wanted.size === 0) return;
    let live = true;
    void (async () => {
      const read = await Promise.all(
        [...wanted].map(async (tombstoneId) => [tombstoneId, await getTombstone(tombstoneId)] as const),
      );
      if (!live) return;
      setTombstones((prev) => {
        const next = { ...prev };
        read.forEach(([tombstoneId, result]) => {
          next[tombstoneId] = result.ok ? result.value : null;
        });
        return next;
      });
    })();
    return () => {
      live = false;
    };
  }, [itemsBySet]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 采纳之前先打一个「应用变更前」的历史点。**一个变更集只打一个，不是一条一个。**
   *
   * 原文是「应用变更**集**之前」（`08-25-history-versions/prd.md:17`）。逐条打点
   * 会让作者确认十条就多出十个几乎同时刻的点，正是父 `design.md §5.2` 那张表把
   * 「每次写入」判成不存的理由（「列表被淹没」）。
   *
   * **「这个 set 是不是第一次」用服务端的事实判，不是组件里的一个布尔。**
   * 裁决 3 首选的办法（查 `GET /history`）不可实现——历史记录里没有 setId，`label`
   * 又由后端写死，隔壁那本书的点长得一模一样。所以凭据取自条目状态：**这个 set 的
   * 条目里已经有 `adopted` 的，就说明点已经打过了。**
   *
   * **只认 `adopted`，不认 `superseded`。** 原先两个都认，那是错的：
   * `change_set.py` 的 `_group` 按 `{thread_id, kind, target}` 算 group，**不含
   * set_id / round_id**（docstring 自己写着 cross-change-set），而变更集是按轮建的。
   * 「使用新版重做」再提一版，必然落进同一个 group、另一个 set；采纳其中
   * 一轮那条，`update_status` 会把另一轮 set 里的同组条目连带置成 `superseded`
   * ——**而那个 set 从来没有打过点**。认它就是：作者的正文被改了，他要回去的那一刻
   * 不存在。
   *
   * 去掉它不会漏掉同集的情形：采纳一条，后端先把**这一条自己**置成 `adopted`，
   * 置 `superseded` 的只是同组**别的**条目。所以凡是在这个 set 里真的发生过采纳，
   * 这个 set 里就一定留着一条 `adopted`。`superseded` 认得到而 `adopted` 认不到的，
   * 只有跨集那一份——恰恰是错的那一份。
   *
   * `rejected` 也不算（放弃一条不碰作品，也就不会有点）；同理 `stale`。这里不能
   * 简化成 `!== "pending"`。
   *
   * **今天认三道凭据，任何一道成立就算「打过了」。**
   *
   * 一、`pointed`——本次挂载里打过点的那几个 set。它挑面板、重挂即失忆，但「一起
   * 采纳」那条链全靠它承重：见上面 `onlyItemId` 那一段里 2026-09-11 量出来的那件事。
   *
   * 二、**服务端回来的条目状态**（面板重挂会重新 `GET /change-sets/{id}/items`）。
   * 第一次采纳留下的那条 `adopted` 还在，第二次采纳照样判出「打过了」。裁决 3 禁的是
   * 「只靠一个布尔」，这一道是那条禁令的正身。（~~`pointed` 那一层只是再少发几次，
   * 去掉它结果仍然正确~~ —— 这句原来写在这里，是错的，更正见上面那一段。）
   *
   * 三、**记忆 + 正文指纹**（`pointMemory.ts`）。作者 2026-09-11 裁决「记住，但正文
   * 变了就再存」。口径是**两半一起**：`sessionStorage` 里记着这个 set 打过点，**而且**
   * 记下的那份正文指纹和现在屏幕上的正文对得上。只对上前一半不算——作者要是在两次
   * 尝试之间自己改过正文，那个旧的点就不再是「改之前的样子」了。取不到记忆（无痕
   * 窗口、站点数据被关掉）一律当作「没有记忆」，也就是照旧再打一个点。
   *
   * **记忆按 `item.setId` 记，不是按 `item.id` 记。** 这一整段的口径从头到尾是「一个
   * 变更集一个点」（抬头第一句），所以键的粒度也只能是变更集：换成条目，一个 set 里
   * 采纳第一条失败、重挂之后采纳**第二条**，第三道凭据就答不出来，作者会白白多一个
   * 点——而前两道在那一格里都不在场（条目没到 `adopted`，ref 跟着重挂走了）。守这件事
   * 的是 `ChangeListPanel.test.tsx` 里那条
   * `reuses the point for another item in the same set…`：把这两处一起换成 `item.id`，
   * 只有它会红。
   *
   * 指纹在这里**现算**，不进 render / `useMemo`：它一次采纳点击只跑一次，挂到渲染路
   * 上就成了作者每敲一个字把整本书过一遍；而且只有前两道都落空才算——链里第二条起
   * 第一道就答了「打过了」，不该让每一步都白算一遍。
   *
   * **这一道有一条明知的残余，把话说小**：指纹只盖 `work.chapters` 和
   * `work.nodeBodies` 两张表。卡片正文（`cardTextAt`）、时刻、在场区间、计划节点、
   * 关系在 `WorkText` 里**是函数，不是表**，枚举不出来，所以指纹**不覆盖它们**——
   * 作者只改了一张卡的描述、章正文一个字没动，这里会判成「没变」，于是沿用那个旧点。
   * 它护的是章正文和节点正文，不是整本书。
   *
   * 已知的洞（第三道兜完之后剩下的那点）：第三道只在同一个标签页这一次里作数，
   * `sessionStorage` 取用会抛的时候它整个不在场。那时凡是采纳没走到 `adopted`
   * （写入失败、或写入成功但 status PATCH 失败），条目都停在 `pending`，重挂一次再
   * 采纳仍然会**再打一个点**。兜底只能往这个方向兜：宁可多存一份也不能没有。
   *
   * **登场区间那道门把这个洞开大了一点，明说在这里。** 点是在 `applyToWork` 之前
   * 打的，而那道门是在 `applyToWork` 里面才问作者的——作者在门上按取消，作品一个
   * 字没动，历史里却已经多了一个 `before-apply` 点。倒过来（先问后打点）要把门的
   * 判定提到这一层来，那就成了两处各写一遍收窄区间的后果，正是这一单要消灭的东西。
   * 方向仍在安全的一侧：多一份存档，不是少一份。
   *
   * `false` = 到此为止：不写入、不发 PATCH，条目留 `pending`（裁决 2）。
   *
   * `batch`：这一次要应用的是哪几条（单点「应用」就是它自己；「一起采纳」、多选 ✓、✓✓ 是这一趟里从它起还没走的那几条），
   * 打点时交给后端，名字拼成「应用变更前 · 第3章 正文」「……等 3 条」（CONTROL 2026-09-30）。只在真打点时用得上——前面的
   * 凭据答了「打过了」，这一条就沿用那个点和那个点的名字。
   */
  const ensurePoint = async (item: ChangeItemView, batch: readonly string[]): Promise<boolean> => {
    const already =
      pointed.current.has(item.setId) ||
      (itemsBySet[item.setId] ?? []).some((one) => one.status === "adopted");
    if (already) return true;
    if (await pointOnce(item.setId, "before-apply", work, batch)) return true;
    setNoPoint((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]));
    return false;
  };

  /**
   * 凭据三（记忆 + 正文指纹）与打点本身。采纳与撤回共用这一段（§4.2.3 第 3 步：「走采纳前 `ensurePoint` 那条路」），
   * 两边不同的只有**键**与 **source**：
   *
   * - 采纳：键是变更集 id，`before-apply`（「应用变更前」）；前面还有凭据一、二，见 `ensurePoint`。
   * - 撤回：键是 `undo:<条目 id>`，**按条目、不按变更集**（D47）——同一个变更集里撤回第二条，那是另一次改动，要另一个
   *   点；`before-revert`（「撤回变更前」，CONTROL 2026-09-15 定的 (a)）。
   *
   * body 是 `{ source, itemIds }`——不带 label，文案归后端（这两种 source 的 label 都由服务端定，带了是 422）；`itemIds` 是这一次
   * 动的是哪几条（只给 id），后端拿去协作记录里查，名字里接上那几条的说法（CONTROL 2026-09-30）。
   */
  const pointOnce = async (
    key: string,
    source: "before-apply" | "before-revert",
    seen: WorkText,
    itemIds: readonly string[],
  ): Promise<boolean> => {
    // 指纹现算，而且只算到这里——前面的凭据答得出来就不该白算一遍。
    const fingerprint = workFingerprint(seen);
    if (pointStillFits(key, fingerprint)) return true;
    const saved = await createHistoryVersion(null, source, itemIds);
    if (!saved.ok) return false;
    pointed.current.add(key);
    // 记的是**打这个点的时候**正文长什么样，不是等会儿写完的样子。
    rememberPoint(key, fingerprint);
    return true;
  };

  /**
   * 名单里的类按「应用」（设计 4.1、5.3、5.4）：
   *
   * 1. **问作者**（`remote.gate`：删章影响框，四个数现算）——挪到调后端之前，按取消就什么都不发：不发 adopt、不打点、条目留待处理。
   * 2. `remote.adopt`：会话那一层先落定（有改动没存上就不发），冻住这一条碰到的那几章（`chaptersTouchedBy`），再 `POST /change-items/adopt`，带
   *    按下那一刻卡上是哪一种（`seen`，后端照它重判，~~`applyNow`~~）、这一趟剩下的那几条（`batch`，给「应用变更前」那个点起名）。判、打点、写书、
   *    记账都在后端一趟做完：~~`ensurePoint`、`applyToWork`、`applicationOf`、`PATCH …/status`~~ 这一路一样都不走。
   * 3. 书接进来（`remote.close` → `landRemoteWork`）：单点「应用」当场接；「一起采纳」、多选 ✓、✓✓ 带着同一趟（`run`），整本只在这一趟走完以后读一次
   *    （`adoptTogether` 收）。
   * 4. 重读清单、叫一声，同老路。
   *
   * 后端这一趟打的（或沿用的）点记进 `pointed`：同一个变更集里接着走前端老路的那一条（名单外的类）不再另打一个。
   */
  const adoptRemotely = (
    hands: RemoteHands,
    item: ChangeItemView,
    apply: ChangeApply | null,
    batch: readonly string[],
    run: RemoteRun | undefined,
    /** 「目标不止一处」那张卡上作者指的第几处（「就用这一处」）：交给后端带上第几处和那一章正文的指纹（`seenAtOccurrence`，第 4 批）。 */
    occurrence?: number,
    /** 调用方替这一下定好的「按下那一刻」（`adoptTogether` 一趟里第 2 条起，见那里）：给了就不再照页面上这一份现判。 */
    told?: AdoptSeen,
  ) => {
    setAdopting(item.id);
    setUnsaved((prev) => (prev.includes(item.id) ? prev.filter((one) => one !== item.id) : prev));
    setRefused((prev) => {
      if (prev[item.id] === undefined) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    // 按下去那一刻卡上那一种：渲染这一次的判定（同老路 `applyNow` 拿的 `work`）。指了第几处的「不止一处」带上那一章正文的指纹（`seenAtOccurrence`）。
    const pressed = assess(item, work);
    const pressedWork = work;
    // 这一趟开跑之前一次问过了（`gateMany`）：不再弹框。问过的只放行这一次。
    const asked = askedAhead.current.delete(item.id);
    void (async () => {
      let seen: AdoptSeen =
        told ??
        (occurrence === undefined ? null : await seenAtOccurrence(item, pressed, pressedWork, occurrence)) ??
        seenOf(pressed) ?? { outcome: "ready" as const };
      if (apply !== null && !asked) {
        const gated = await hands.gate(apply);
        if (gated === false) {
          finish(false);
          return;
        }
        if (gated !== true) seen = { ...seen, ...gated };
      }
      const own = run === undefined;
      const active = run ?? hands.open();
      let end: RemoteEnd;
      try {
        // 依赖链上后续条目的 `apply` 可能因前面刚在后端新建的行尚未接书而为 `null`：`beat.add` / `beat.move` 仍照 payload 冻住目标章；
        // `beat.range` 照 base 冻住目标章；正文两类（第 4 批，按段号接在前一块后面那一种）照 target 冻住那一章。
        const target = (item.target ?? {}) as Record<string, unknown>;
        const payload = (item.payload ?? {}) as Record<string, unknown>;
        const base = (item.base ?? {}) as Record<string, unknown>;
        const chapters =
          apply !== null
            ? chaptersTouchedBy(apply, latest.current.work)
            : (item.kind === "beat.add" || item.kind === "beat.move") && typeof payload.chapterId === "string"
              ? [payload.chapterId]
              : item.kind === "beat.range" && typeof base.chapterId === "string"
                ? [base.chapterId]
                : (item.kind === "text.replace" || item.kind === "text.insert") && typeof target.chapter_id === "string"
                  ? [target.chapter_id]
                  : [];
        const sent = await hands.adopt(active, item.id, seen, chapters, batch);
        end = remoteAdoptEnd(item.id, sent);
      } finally {
        if (own) await hands.close(active);
      }
      if (!end.ok) {
        /*
          回包丢了（单 23 报告「留下的」第 3 条）：书照样接过了（`closeRemoteRun` 看 `RemoteRun.lost`；一趟里的那几条在那一趟收的时候接），~~卡上照旧挂「没应用成」、
          清单不重读~~——后端可能已经采纳成了，作者再按一次撞「已经有结论了」。重读清单，照后端那一份说：采纳成了就当这一下成了（卡上是已采纳），没成照旧那一句。
        */
        if (end.lost === true && (await readBack(item))?.status === "adopted") {
          pointed.current.add(item.setId);
          onDecision?.();
          finish(true);
          return;
        }
        const { card } = end;
        setRefused((prev) => ({ ...prev, [item.id]: card }));
        finish(false, end.why);
        return;
      }
      pointed.current.add(item.setId);
      const reading = reload(afterWrite(true));
      onDecision?.();
      await reading;
      finish(true);
    })();
  };

  /**
   * 排在这张卡前面那几张卡（卡的先后，`ordered`）建出来的那几行（EXP-BATCH4 P5）：采纳记录里记的那一行（`createdIdOf`）；刚在这里采纳、清单还没
   * 重读回来的照这里记下的（`createdHere`）。
   */
  const earlierCreated = (item: ChangeItemView): ReadonlySet<string> => {
    const out = new Set<string>();
    for (const one of latest.current.ordered) {
      if (one.id === item.id) break;
      const id = createdHere.current.get(one.id) ?? (one.status === "adopted" ? createdIdOf(parseApplication(one.application)) : null);
      if (id !== null && id !== undefined) out.add(id);
    }
    return out;
  };

  /**
   * 采纳。**先写作品，落盘了才记 `adopted`**——清单不许撒谎。
   *
   * 写入链是乐观的，`applyToWork` 回来不等于落了盘；等的是 `settleWork` 交回来的那一下（写入链自己的落定信号），
   * 落定之后由下面那个 effect 接手。~~等 `saveStatus` 先见 `saving` 再见落定~~：回包抢在渲染前面时永远见不到
   * `saving`，见 `settleWork`。
   *
   * 按下去那一刻链上就已经是 `error` 的，走的是另一条路：作品那一笔照发，但状态
   * 不记。**不能等它「自愈」**——`writeQueue` 的 `handleSuccess` 会在下一笔成功时
   * 把 `failed` 清掉，这一刻之后的落定就会报「全成了」，骑着它记 `adopted` 等于拿别人的成功给
   * 这一笔担保。见 `STRANDED`。
   */
  const adopt = (
    item: ChangeItemView,
    apply: ChangeApply | null,
    batch: readonly string[] = [item.id],
    run?: RemoteRun,
    /** 谁按的（`CardDecision` 的 `adoptTogether.by`）：替 AI 按的那只手，写进作品那一步要问作者的不问（`applyToWork` 第三格）。 */
    by: AdoptBy = "author",
    /** 锚点不止一处、作者指的第几处（「就用这一处」，EXP-BATCH4 P4）：兜底那一道锁照那一处量。 */
    occurrence?: number,
    /** 名单里的类：调用方替这一下定好的「按下那一刻」（`adoptRemotely` 的 `told`）。 */
    told?: AdoptSeen,
  ) => {
    /*
      作者在 diff 上改的字还没存上（`proposalEdits.ts`）：不采纳。卡上、胶囊上那颗「应用」这时本来就按不下去（`unsavedEdits`），这一道是兜底——
      照条目现在那一份写进书，写的就不是作者看到的那一份。
    */
    if (unsavedEdits.has(item.id)) {
      setRefused((prev) => ({ ...prev, [item.id]: "改的字还没存好，存好再应用。" }));
      landed.current?.(false, "改的字还没存好");
      landed.current = null;
      return;
    }
    /*
      锁定（作者 10-21）：它动到的东西锁着，不采纳，书一个字不动、条目照旧待处理。卡上、胶囊上那颗「应用」这时本来就按不下去（`lockOfItem`），替 AI
      按的那只手也拿不到入口（`deckFacts` 给 `adopt: null`）；这一道是兜底——「一次同意」「连同……一起采纳」逐条走到它、锁是刚点上的那一拍，
      都停在这里。对着最新那一份作品问（锁可能是按下去之后才点上的）。
    */
    // 「就用这一处」那一路（EXP-BATCH4 P4）：量的是作者指的那一处，~~照整张卡（末段 + 章末）量~~。
    /*
      一趟一起采纳在后端写成过以后（`run.adopted > 0`），名单里的类不在这里问：页面上的书要等这一趟收完才接（设计 5.3），按段号接在前一块后面的那一块对着
      旧书换算会落到别处、撞上不相干的锁（e2e `chain-lock`：只锁了 b6，第二块对着没接的书落进 b6，停在第 2 步「已锁定」）。后端那一趟自己对着真书问锁
      （`adopt._locked`），卡上照前端那两句说（`remoteAdoptEnd` 的 locked / readonly）。
    */
    const staleBook = run !== undefined && run.adopted > 0 && remote !== undefined && adoptsOnBackend(item.kind);
    const lockTitle = staleBook ? null : lockOfItem(item, latest.current.work, undefined, occurrence);
    if (lockTitle !== null) {
      setRefused((prev) => ({ ...prev, [item.id]: `${lockTitle}。` }));
      landed.current?.(false, lockTitle);
      landed.current = null;
      return;
    }
    // 名单里的类：一趟在后端做完（判、打点、写书、记账），这里只问作者、落定、冻结、接书（`adoptRemotely`）。下面那一套是前端那条老路。
    if (remote !== undefined && adoptsOnBackend(item.kind)) {
      adoptRemotely(remote, item, apply, batch, run, occurrence, told);
      return;
    }
    if (apply === null) {
      landed.current?.(false);
      landed.current = null;
      return;
    }
    setAdopting(item.id);
    setUnsaved((prev) => (prev.includes(item.id) ? prev.filter((one) => one !== item.id) : prev));
    setRefused((prev) => {
      if (prev[item.id] === undefined) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    void (async () => {
      // 三个终点各叫一次 `finish`：链要么接着走，要么当场停下，不许挂在半空。
      if (!(await ensurePoint(item, batch))) {
        finish(false);
        return;
      }
      // 写之前对着最新的作品重判（fe-stale，见 `applyNow`）：~~按下那一刻的 `apply`~~。
      const writing = applyNow(item, work, latest.current.work);
      if (writing === null) {
        setRefused((prev) => ({ ...prev, [item.id]: STALE_SENTENCE }));
        finish(false, STALE.why);
        return;
      }
      // 采纳记录的「前」：重判这一刻的作品（~~按下那一刻的 `undoWork`~~——空档里的改动不是这一条写的）。「后」等写落定之后再取。
      const before = latest.current.undoWork;
      echoed.current = { ...NO_ECHO };
      const echo: ApplyEcho = {
        created: (id) => {
          echoed.current.created = id;
        },
        structure: (change) => {
          echoed.current.structure = change;
        },
        swapped: (cards) => {
          echoed.current.swapped = cards;
        },
      };
      // 写进作品这一步现在可能要问作者一句（收窄登场区间那道门）。作者按取消，
      // 作品一个字没动，采纳就该当场停下：不 flush、不记 `adopted`、条目留
      // `pending`。**点已经打过了**——见 `ensurePoint` 抬头里那个说明白的洞。
      // 写之前那一刻作品被换过几次（fe-frozen2 C）：落定是 `false` 时比一比，分得出是不是等的途中世界换了。
      const generation = latest.current.workGeneration;
      let applied: boolean | WriteRefusal;
      try {
        /*
          同一个锚点后面挂着几条新增：**写进书**的那一笔跳过前面几张卡建出来的那几行（EXP-BATCH4 P5，`afterEarlierCards`），落下来的次序和预览一样。
          **采纳记录照旧记提议里的锚点**（下面 `awaiting.apply` 是 `writing`）：后端核记录要 `afterId` 和提议那一格一样（`change_set.py` 的
          `chapterAdd` / `planNodeAdd` / `beatAdd` 那几支），撤回删新增按 id 删、不看它落在哪。
        */
        const placed = afterEarlierCards(writing, earlierCreated(item), latest.current.work);
        // 最新那一次渲染的接线层（槽号、整组先后照此刻的作品算），同撤回那条路。~~按下那一刻那次渲染的闭包~~。
        applied = await latest.current.applyToWork(placed, echo, by);
      } catch {
        applied = ADOPT_THREW;
      }
      if (applied === false) {
        finish(false);
        return;
      }
      // 会话那一层一笔没写（fe-frozen）：同上当场停下，**不等落定**——链上挂着的是别人的那一笔，它落地说明不了这一条；卡上说为什么。
      if (applied !== true) {
        setRefused((prev) => ({ ...prev, [item.id]: refusedSentence(applied, "应用") }));
        finish(false, applied.wait ? `${applied.why}，等它存好再应用` : applied.why, applied.code);
        return;
      }
      const settling = settleWork();
      if (saveStatus === "error") {
        setStranded((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]));
        finish(false);
        return;
      }
      setAwaiting({ mode: "adopt", itemId: item.id, wrote: null, apply: writing, before, generation });
      awaitWrite(item.id, settling);
    })();
  };

  /**
   * 等 `settleWork` 交回来的那一下，写进 `awaiting`，交给下面那个 effect。采纳、撤回共用。
   *
   * **`null` 算没写。** `applyToWork` 刚回来、这一笔的写入还挂在链上——`applyToWork` 里要等的只有写之前那几步（登场区间
   * 那道门、删章之前那次预检），每一支都是最后才把写放上链、当场回 `true`。所以这一刻链上、合并器里什么都没有，只能是
   * 这一笔**什么都没往链上放**：比如改章名时那一章已经不在了，`renameChapter` 找不到它直接 return。当成落盘了就是在
   * 作品一个字没动的时候记 `adopted`；从前（看 `saving` 那一版）是永远等不到 `saving`、卡一直 busy。
   *
   * ~~**它兜不住的一种**：`setDraftText` 碰到正在拆 / 合、被冻住的那一章也是直接 return……于是正文一个字没写也记
   * `adopted`。没在这一单改，报给了调度端。~~——fe-frozen 治了：`null` 只兜得住「链上正好什么都没有」，链上挂着别人的一笔
   * （拆 / 合那一笔、作者别处没存的字）时它兜不住，所以那些入口不再光杆 return，而是交回 `WriteRefusal`，`adopt` / `undo`
   * 在等落定之前就停（见 `applyToWork` 那一格）。这里的 `null` 留着当最后一道。
   *
   * 只认自己这一条：落定之前脉络换了（`awaiting` 被清成 `null`）、或者已经轮到别的一条，这一下作废——那张卡上已经没有在等的
   * 东西了。
   */
  const awaitWrite = (itemId: string, settling: Promise<boolean> | null) => {
    void (async () => {
      const wrote = settling === null ? false : await settling;
      setAwaiting((prev) => (prev !== null && prev.itemId === itemId && prev.wrote === null ? { ...prev, wrote } : prev));
    })();
  };

  useEffect(() => {
    if (awaiting === null || awaiting.wrote === null) return;
    setAwaiting(null);
    if (awaiting.mode === "undo") {
      void settleUndo(awaiting.itemId, awaiting.restoring, awaiting.wrote, awaiting.generation);
      return;
    }
    if (!awaiting.wrote) {
      // 写失败：不发 PATCH，条目留在 `pending`。为什么没存上是横条那一句（规格 §4.1：措辞只在一处组装）；卡上只说这一条
      // 落在哪儿（`UNSAVED`）。
      const itemId = awaiting.itemId;
      // 等的途中世界换了（fe-frozen2 C）：横条已经跟着旧世界收掉，卡上说是这件事。
      if (awaiting.generation !== workGeneration) {
        setRefused((prev) => ({ ...prev, [itemId]: refusedSentence(WORLD_REPLACED, "应用") }));
        finish(false, WORLD_REPLACED.why);
        return;
      }
      setUnsaved((prev) => (prev.includes(itemId) ? prev : [...prev, itemId]));
      finish(false);
      return;
    }
    // 采纳记录（§4.4.2）：按下那一刻的作品、写完之后的作品（这一次渲染的 `undoWork`——乐观链上作品在写的那一刻
    // 就改了）、接线层交回来的 id。记不下来（`null`）也照样记 `adopted`，只是不带记录：撤回时它和旧条目一样是
    // 「已经修改，无法撤回」，不编一份记录出来。
    const application = applicationOf(awaiting.apply, awaiting.before, undoWork, {
      createdId: echoed.current.created,
      structure: echoed.current.structure,
      swapped: echoed.current.swapped,
    });
    // 这一条建出来的那一行（EXP-BATCH4 P5）：清单重读回来之前，后面那几张卡采纳时照它跳过去（`earlierCreated`）。
    const created = insertOf(awaiting.apply)?.id ?? null;
    if (created !== null) createdHere.current.set(awaiting.itemId, created);
    void (async () => {
      const patched = await setChangeItemStatus(awaiting.itemId, "adopted", { application: application ?? undefined });
      // 写进作品之后、记账之前这一条已经有了结论（AI 那一路先拍了板，后端回 409 `not_pending`）：作品是这一头改的，清单上记的是别的结论——照实说，同 `STRANDED`。
      if (!patched.ok && patched.failure.kind === "not_pending") {
        noteDecided(awaiting.itemId, patched.failure.detail, "作品已经照这一条改了，清单上没记成已采纳");
      } else if (!patched.ok) setFailure(patched.failure.detail);
      // 先把自己这一趟发出去、再报「做了决定」：其余几张卡听到那一下重读时，这一趟正在路上，它们搭它（`afterWrite`）。
      const reading = reload(afterWrite(patched.ok));
      if (patched.ok) onDecision?.();
      await reading;
      // 状态没记上也算没走成：作品是改了，可这一条还挂在 `pending`，链再往下走
      // 只会把这一处越描越花。停在这里，作者手上的东西是可解释的。
      finish(patched.ok);
    })();
  }, [awaiting]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 放弃这一条。**点一下就放弃，`outcomeNote` 那一格不发**（作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃」）。
   *
   * ~~顺带记下作者写的那句为什么（P2）：空串就不发那一格~~——理由框撤了，这里一句话都不收。不发而不是发空串：后端「不带那一格时原来
   * 那句不会被清掉」，空串是一次真的写入（撤回一次拒绝时后端会把那句清掉，见 `revert_status`）。
   */
  /**
   * 「舍弃全部」（作者 10-28：~~都不要~~；单子 order-fe-reroll-version-deck 第 3 条）：这一家还待处理的几版一起拒（后端 `reject-versions`，一个事务，
   * 理由「舍弃全部」）。同「舍弃本版」那一路：转圈、记下、重读、叫一声。
   */
  const rejectAll = (item: ChangeItemView) => {
    setDiscarding(item.id);
    void (async () => {
      try {
        const answered = await rejectVersions(item.id);
        if (!answered.ok) setFailure(answered.failure.detail);
        const reading = reload(afterWrite(answered.ok));
        if (answered.ok) onDecision?.();
        await reading;
      } finally {
        setDiscarding((held) => (held === item.id ? null : held));
      }
    })();
  };

  const discard = (item: ChangeItemView, onEnd?: (end: AdoptEnd) => void) => {
    // 按下去到落定（记下、重读回来）之间，胶囊 / live 面板上那一颗「放弃」转圈（`settling`）。
    setDiscarding(item.id);
    void (async () => {
      let end: AdoptEnd = { ok: false, why: "放弃没有落定" };
      try {
        const patched = await setChangeItemStatus(item.id, "rejected");
        // 已经有结论了（AI / 替身 / 另一张卡先拍了板，后端回 409 `not_pending`）：照卡上说一句、重读，不当清单读不出来（~~`setFailure`~~ 整格换成「清单没读出来」）。
        if (!patched.ok && patched.failure.kind === "not_pending") noteDecided(item.id, patched.failure.detail, "这一次「放弃」没有记上");
        else if (!patched.ok) setFailure(patched.failure.detail);
        end = patched.ok ? { ok: true } : { ok: false, why: patched.failure.detail };
        const reading = reload(afterWrite(patched.ok));
        if (patched.ok) onDecision?.();
        await reading;
      } finally {
        setDiscarding((held) => (held === item.id ? null : held));
        // 替自动模式放弃的那一下（`rejectForAi`）等的就是这一声：记下、重读回来之后才报，下一步问替身时清单里已经没有它。
        onEnd?.(end);
      }
    })();
  };

  /*
    ~~`edit`：就地改写（「改一改」）。一条 `PATCH …/payload`，回来的那一条就地换掉本地这一条、不重读~~——作者 2026-10-11 把「改一改」
    从卡上撤了（并进「继续抽卡」，见 `ItemRefine` 上头）。10-15 第 4 条起改字回到主界面上、直接在 diff 上改（`proposalEdits.ts`），存的还是
    那一条 PATCH；卡上只留「作者改过」、看 AI 原稿、恢复 AI 原稿。
  */

  /**
   * 恢复 AI 原稿（`POST …/payload/reset`）：先扔掉主界面上还没存的那一份（那一下以后台为准），恢复完重读、叫一声（挂着的几张卡、live 的落点跟着
   * 换回 AI 那一份）。没成就挂一句在卡上。
   *
   * 那一趟在路上、回来了清单还没读到 AI 那一份之前，「应用」不放开（`holdUntilListed`，CONTROL 10-20 返修）：这时点下去，采纳拿的清单那一条还是改过的那一份。
   */
  const resetToAi = (item: ChangeItemView) => {
    dropProposalEdit(item.id);
    const listed = holdUntilListed(item);
    void (async () => {
      const result = await resetChangeItemPayload(item.id);
      listed(result.ok ? result.value : null);
      if (!result.ok) {
        setRefused((prev) => ({ ...prev, [item.id]: `恢复 AI 原稿没成：${result.failure.detail}` }));
        return;
      }
      setRefused((prev) => {
        if (prev[item.id] === undefined) return prev;
        const { [item.id]: _gone, ...rest } = prev;
        return rest;
      });
      const reading = reload(afterWrite(true));
      onDecision?.();
      await reading;
    })();
  };

  /*
    **在提交阶段同步抄（`useLayoutEffect`），不等被动 effect。** ~~`useEffect`~~：按钮（「连同它依赖的那几条一起采纳」、胶囊上那一只）
    和它读的这一份清单是**同一次提交**画出来的，而被动 effect 要等提交之后调度器另排的那一拍才跑——点击落在这两拍中间，`adoptTogether`
    读到的是上一次（挂上来那一刻是空的）清单，链当场停在「这一条已经不在变更清单上了」，一笔都不写。

    全量 verify 里那条「一起采纳……两条都落盘」三次偶发红（`expected [] to deeply equal ['a', 'b']`）就是它：测试看见按钮就点
    （`waitFor` 靠 MutationObserver，是微任务），负载下 React 那一拍被动 effect 被挤到后面。`adopt-together.test.tsx` 的「一起采纳 ·
    按钮一出现就点（同一拍）」守它：卡 b 那颗按钮一插进 DOM 就在同一拍点，换回 `useEffect` 当场红，红的就是那一句。

    layout effect 在提交里、浏览器能派发下一个事件之前就跑完，所以屏幕上看得见这颗按钮的任何时刻，这一份都已经是它那一次渲染的。
  */
  useLayoutEffect(() => {
    latest.current = { work, undoWork, itemsBySet, ordered, saveStatus, workGeneration, applyToWork, settleWork, adopt };
  });

  const noteUndo = (itemId: string, note: UndoNote | null) =>
    setUndoNotes((prev) => {
      const next = { ...prev };
      if (note === null) delete next[itemId];
      else next[itemId] = note;
      return next;
    });

  /**
   * 撤回一条已采纳的提议（§4.2.3 那五步）。每一步不成就停在那一步，停下时说清楚作品和清单各是什么样子。
   *
   * 1. **重读并判定**，不写任何东西：清单重读一遍（仍是 `adopted`、带着采纳记录），删除类重读墓碑，再对着作者现在
   *    的作品判（`assessUndo`，读的是 `latest`——前面那几次往返期间作者可能又动过）。不成立 →「已经修改，无法撤回」。
   * 2. **确认**（D57）。取消 → 什么都不发生。
   * 3. **打「撤回变更前」的点**：`pointOnce`，键按条目。打不成 → 停，一个字不写。
   * 4. **反向写回**（删除类是复原）：`applyToWork`；然后和采纳一样等 `settleWork` 交回落定（~~等 `saveStatus` 先见
   *    `saving` 再见落定~~，见 `settleWork`）。登场区间那道门被取消 → 到此为止，仍是「已采纳」。
   * 5. **记账** `revert`：见 `settleUndo`。
   *
   * 按下去那一刻链上已经挂着一次没收场的失败：和采纳同一条路（`adopt` 抬头、`STRANDED`）——那一笔照发，但落没落盘
   * 不可知，不记账；说「作品已经改回去了，但清单上还记着已采纳」，也不再给「撤回」。
   *
   * **已拒绝的那一条**（作者 2026-10-11，`rejectionUndoable`）不走这五步：拒绝没碰过作品，没有判定、没有点、没有写回，只剩第 5 步记账
   * （`unreject`）。
   */
  const undo = (item: ChangeItemView) => {
    if (item.status === "rejected") {
      unreject(item);
      return;
    }
    void (async () => {
      setUndoingId(item.id);
      noteUndo(item.id, null);
      const stop = (note: UndoNote | null) => {
        if (note !== null) noteUndo(item.id, note);
        setUndoingId(null);
      };

      // 撤回判定要此刻的清单：不搭别人早先发出去的那一趟。
      const fresh = await load({ after: "now", tag: activityNow.current });
      if (!fresh.ok) {
        setFailure(fresh.detail);
        stop(null);
        return;
      }
      setSets(fresh.sets);
      setItemsBySet(fresh.items);
      setReadAt(fresh.readAt);
      setFailure(fresh.detail);
      const now = (fresh.items[item.setId] ?? []).find((one) => one.id === item.id);
      // 读回来的清单上没有它：那一格自己会说（「不在了」或「清单没读出来」），这里不再添一句。
      if (now === undefined) {
        stop(null);
        return;
      }
      const application = parseApplication(now.application);
      let tombstone: TombstoneRead | null = null;
      if (application !== null && "tombstoneId" in application) {
        const read = await getTombstone(application.tombstoneId);
        const seen = read.ok ? read.value : null;
        tombstone = seen;
        setTombstones((prev) => ({ ...prev, [application.tombstoneId]: seen }));
      }
      const verdict = assessUndo(now, latest.current.undoWork, tombstone);
      if (verdict.outcome !== "revertible") {
        stop("modified");
        return;
      }

      if (!window.confirm(UNDO_CONFIRM)) {
        stop(null);
        return;
      }

      /*
        名单里的类（采纳搬到后端，第七节）：判、打「撤回变更前」的点、写回、回到待处理，后端一趟做完（`POST …/undo`）；上面那一判只管卡上摆不摆「撤回」、
        先挡一道。~~`pointOnce`、写回之前重判、`applyToWork`、`…/revert`~~ 这一路都不走。撤不回照后端那一种说：采纳之后那一处被改过（`modified`）是
        「已经修改，无法撤回」，书写回去了、记账没成（`record_failed`）同老路「作品已经改回去了，但清单上还记着已采纳」。
      */
      if (remote !== undefined && adoptsOnBackend(now.kind)) {
        // 撤回改在场区间（第 3 批）/ 挪时间点（第 5 批）：写回去也可能收窄区间或让卡的在场区间颠倒，作者点「撤回」时照旧先问那道门
        // （`remote.gate` 只问不写；挪时间点若会颠倒的恰好是当初对调的那几张不弹框）；按取消什么都不发。
        let confirmInverted: readonly string[] | undefined;
        if (verdict.apply.to === "cardExistence" || verdict.apply.to === "timePointMove") {
          const gated = await remote.gate(verdict.apply);
          if (gated === false) {
            stop(null);
            return;
          }
          if (typeof gated === "object" && Array.isArray(gated.confirmInverted)) confirmInverted = gated.confirmInverted;
        }
        const sent = await remote.undo(item.id, undoChapters(now, tombstone), confirmInverted);
        if (!sent.sent) {
          /*
            回包丢了（单 23 报告「留下的」第 2 条）：书会话那一层已经接过（`undoRemote`），后端可能已经撤回了。重读清单，照后端那一份说：回到了待处理就是撤回成了，
            ~~卡上照旧挂「没撤回成」~~。
          */
          if ("failure" in sent && (await readBack(item))?.status === "pending") {
            onDecision?.();
            stop(null);
            return;
          }
          const refusal = "refusal" in sent ? sent.refusal : { why: bareWhy(sent.failure, "后端没有回话"), wait: false };
          stop({ refused: refusedSentence(refusal, "撤回") });
          return;
        }
        const { response } = sent;
        const reverted = response.outcome === "reverted";
        const reading = reload(afterWrite(reverted));
        if (reverted) onDecision?.();
        await reading;
        if (reverted) stop(null);
        else if (response.code === "modified") stop("modified");
        else if (response.code === "record_failed") stop("unrecorded");
        // 锁着 / 只读锁定中：照前端自己那两句的说法（后端那一句是写给模型的），同采纳那一侧。
        else if (response.code === "locked" || response.code === "readonly") stop({ refused: `${UNDO_LOCKED[response.code]}。` });
        else stop({ refused: refusedSentence({ why: bareWhy(response.why, "后端没有撤回这一条"), wait: false }, "撤回") });
        return;
      }

      if (!(await pointOnce(`undo:${item.id}`, "before-revert", latest.current.work, [item.id]))) {
        stop("unwritten");
        return;
      }

      /*
        **写回之前对着最新的作品再判一次**（fe-stale-undo，同采纳那一侧的 `applyNow`）。上面那一判做在打点之前，~~写回用它给的
        apply~~：正文撤回那一份是按判定那一刻的正文算好的整章，打点那一趟里作者在这一章敲的字会被盖掉；改名、改纲整格写回，
        作者刚改的那一格被撤没；挪动那几类落点变了就落到接线层抛（「出了意外」那一句，见 `UNDO_THREW`）。此刻能撤就用此刻判出来的
        写回去（正文按此刻的正文重算）；撤不回就停，仍是「已采纳」，卡上说是这件事。条目与墓碑还是上面读回来的那一份——它们在
        这段空档里不会变（撤回是这一张卡上唯一在走的一件事）。
      */
      const rejudged = assessUndo(now, latest.current.undoWork, tombstone);
      if (rejudged.outcome !== "revertible") {
        stop({ refused: UNDO_STALE_SENTENCE });
        return;
      }
      const writing = rejudged.apply;

      // 复原删除与复原结构（拆 / 合的撤回）落定之后都要看后端判的是放回去了、还是「已经修改」。
      const restoring = writing.to === "restoreRemoved" || writing.to === "restoreStructure";
      echoed.current = { ...NO_ECHO };
      const echo: ApplyEcho = restoring
        ? {
            restored: (outcome) => {
              echoed.current.restored = outcome;
            },
          }
        : {};
      const chainFailed = latest.current.saveStatus === "error";
      const generation = latest.current.workGeneration;
      let applied: boolean | WriteRefusal;
      try {
        applied = await latest.current.applyToWork(writing, echo);
      } catch {
        applied = UNDO_THREW;
      }
      if (applied === false) {
        stop(null);
        return;
      }
      // 会话那一层一笔没写（fe-frozen）：不等落定、不发 `…/revert`，仍是「已采纳」，卡上说为什么；按钮还在，等它存好再点。
      if (applied !== true) {
        stop({ refused: refusedSentence(applied, "撤回") });
        return;
      }
      const settling = latest.current.settleWork();
      if (chainFailed) {
        stop("unrecorded");
        return;
      }
      setAwaiting({ mode: "undo", itemId: item.id, wrote: null, restoring, generation });
      awaitWrite(item.id, settling);
    })();
  };

  /**
   * 撤回一次拒绝（作者 2026-10-11）：`…/revert` 记账、重读，同 `discard` 那一路的样子——不碰作品，所以不打点、不确认（再放弃一次就回去了，
   * 不是一件要拦的事）。按下去到重读回来之间这一张卡占着 `busyId`（`undoingId`），不许连点。回到待处理之后 live 那一队照撤回已采纳那样
   * 原位换回待处理（会话里 `reopened` 那一支，任何结论回到待处理都走它）。
   */
  const unreject = (item: ChangeItemView) => {
    setUndoingId(item.id);
    void (async () => {
      try {
        const reverted = await revertChangeItem(item.id);
        if (!reverted.ok) setFailure(reverted.failure.detail);
        const reading = reload(afterWrite(reverted.ok));
        if (reverted.ok) onDecision?.();
        await reading;
      } finally {
        setUndoingId((held) => (held === item.id ? null : held));
      }
    })();
  };

  /**
   * 撤回第 4 步落定之后（上面那个 effect 叫它）与第 5 步。
   *
   * - 没落盘：点已经打了，是真快照不是空版本；「撤回没写进去，可以再点一次」，再点凭指纹沿用同一个点（`pointOnce`）。
   * - 复原接口回 409 `already_modified`（判定之后作品又变了）：后端一处没动，仍是「已采纳」，「已经修改，无法撤回」。
   *   落定了却没听到它回话不该发生；真发生了也不记账——没把握放回去了，就不把它记回待处理。
   * - 记账没成（409 或别的）：作品已经改回去了，清单上还是「已采纳」——说出来（D52）。
   */
  const settleUndo = async (itemId: string, restoring: boolean, landed: boolean, generation: number) => {
    if (!landed) {
      // 等的途中世界换了（fe-frozen2 C）：同采纳那一侧，说是这件事。
      noteUndo(itemId, generation !== workGeneration ? { refused: refusedSentence(WORLD_REPLACED, "撤回") } : "unwritten");
      setUndoingId(null);
      return;
    }
    if (restoring && echoed.current.restored !== "restored") {
      noteUndo(itemId, echoed.current.restored === "modified" ? "modified" : "unwritten");
      setUndoingId(null);
      return;
    }
    const recorded = await revertChangeItem(itemId);
    if (!recorded.ok) noteUndo(itemId, "unrecorded");
    const reading = reload(afterWrite(recorded.ok));
    if (recorded.ok) onDecision?.();
    await reading;
    setUndoingId(null);
  };

  const undoLook = (item: ChangeItemView): "revertible" | "modified" | null => {
    if (undoNotes[item.id] === "modified") return "modified";
    // 叠出来的已采纳（`adoptedAhead`）还没有采纳记录：照「还不知道」交（同墓碑还没读回来），不判成「已经修改，无法撤回」。重读回来就有了。
    if (ahead.has(item.id)) return null;
    const application = parseApplication(item.application);
    let tombstone: TombstoneRead | null = null;
    if (application !== null && "tombstoneId" in application) {
      const read = tombstones[application.tombstoneId];
      if (read === undefined) return null;
      tombstone = read;
    }
    const outcome = assessUndo(item, undoWork, tombstone).outcome;
    /*
      作者还没在保存冲突里选（`undecided`）：判成撤不回的照「还不知道」交，卡上不摆那一行。~~照屏幕上那一份说「已经修改，无法撤回」~~——AI 采纳撞上作者打字，屏幕上是
      作者那一份（没有 AI 那一句），卡上先说撤不了；作者点「改用最新内容」以后其实又撤得回（第 4 批报告第九节）。不按格子对：采纳记录二十来种，对哪一格是另一份
      会走样的抄本；冲突没选完之前别的卡那一句也先不说，选了马上回来。判成撤得回的照摆（按下去后端那一趟自己再判，撤不了照它那一句说）。
    */
    return outcome === "modified" && undecided ? null : outcome;
  };

  /** 撤不回时那一句专门的理由（`assessUndo` 给的 `why`）。和 `undoLook` 问的是同一个判定，只是要那一句话。 */
  const undoWhy = (item: ChangeItemView): string | null => {
    if (ahead.has(item.id)) return null;
    const application = parseApplication(item.application);
    const tombstone =
      application !== null && "tombstoneId" in application ? (tombstones[application.tombstoneId] ?? null) : null;
    const verdict = assessUndo(item, undoWork, tombstone);
    return verdict.outcome === "modified" ? (verdict.why ?? null) : null;
  };

  /**
   * 「协作对话管理」里已采纳的那几条撤不撤得回（`manage`，单 35；后端 `GET /change-items/{id}/undo-check`，只问不写）。按读回来的那一趟问（`readAt` 换了
   * 再问一遍：撤回、恢复、作者改过书之后结局可能变了）。读不回来记 `null`，照这一层自己的判定。
   */
  const [undoChecks, setUndoChecks] = useState<Record<string, { readAt: number; check: UndoCheck | null }>>({});
  const undoChecksRef = useRef(undoChecks);
  undoChecksRef.current = undoChecks;
  useEffect(() => {
    if (!manage) return;
    const adopted = Object.values(itemsBySet)
      .flat()
      .filter((one) => one.status === "adopted" && (onlyItemId === undefined || one.id === onlyItemId));
    const stale = adopted.filter((one) => undoChecksRef.current[one.id]?.readAt !== readAt);
    if (stale.length === 0) return;
    let alive = true;
    void Promise.all(stale.map(async (one) => [one.id, await fetchUndoCheck(one.id)] as const)).then((pairs) => {
      if (!alive) return;
      setUndoChecks((held) => ({ ...held, ...Object.fromEntries(pairs.map(([itemId, check]) => [itemId, { readAt, check }])) }));
    });
    return () => {
      alive = false;
    };
  }, [manage, itemsBySet, readAt, onlyItemId]);
  /**
   * 撤不回的那一条为什么撤不回（`manage` 里才有，协作栏恒 `null`）：这一层判不过（`undoLook` 是 `modified`）——后端也说撤不回就用它那一句人话
   * （`plain`），否则这一层自己的理由（`undoWhy`），都没有就是 `UNDO_BLOCKED_WHY`；这一层判得过、后端说撤不回（锁着、那一卷没了……）——后端那一句。
   * ~~都没有就是「已经修改，无法撤回」~~：卡上拼出来是「已无法撤回：已经修改，无法撤回」，「为什么」那半句又说了一遍「撤不回」。
   */
  /** 已删除那几轮（单删的、整条删的）提的那几组（`manage` 里才有；协作栏读的本来就只有活着的，恒空）。DELETEDRO。 */
  const deletedSetIds = new Set(manage ? (sets ?? []).filter((set) => set.deleted === true).map((set) => set.id) : []);
  const undoBlocked = (item: ChangeItemView): string | null => {
    if (!manage || item.status !== "adopted") return null;
    const check = undoChecks[item.id]?.check ?? null;
    if (undoLook(item) === "modified") return (check?.canUndo === false ? check.plain : null) ?? undoWhy(item) ?? UNDO_BLOCKED_WHY;
    if (check?.canUndo === false) return check.plain ?? check.why ?? UNDO_BLOCKED_WHY;
    return null;
  };

  /*
    已采纳、走后端那几类的卡在哪一批（BATCHDELETE 第 3 步，「撤回这一批」）：「协作对话管理」里照上面那一份 `undoChecks`（本来就问，带着 `batchId` / `batchSize`）；
    协作栏一次采纳问一次（`batchMembership`，按条目 id + 采纳时刻记，清单每重读一次不再问）。
  */
  const [memberships, setMemberships] = useState<Record<string, BatchMembership | null>>({});
  const epoch = useBatchEpoch();
  useEffect(() => {
    if (manage || remote === undefined) return;
    const adopted = Object.values(itemsBySet)
      .flat()
      .filter((one) => one.status === "adopted" && adoptsOnBackend(one.kind) && (onlyItemId === undefined || one.id === onlyItemId));
    if (adopted.length === 0) return;
    let alive = true;
    void Promise.all(adopted.map(async (one) => [`${one.id}@${one.adoptedAt ?? ""}`, await batchMembership(one)] as const)).then((pairs) => {
      if (!alive) return;
      setMemberships((held) => (pairs.every(([key, got]) => held[key] === got) ? held : { ...held, ...Object.fromEntries(pairs) }));
    });
    return () => {
      alive = false;
    };
  }, [manage, remote, itemsBySet, onlyItemId, epoch]);
  const batchOf = (item: ChangeItemView): BatchMembership | null => {
    if (item.status !== "adopted" || remote === undefined || !adoptsOnBackend(item.kind)) return null;
    if (manage) return membershipOf(undoChecks[item.id]?.check ?? null);
    return memberships[`${item.id}@${item.adoptedAt ?? ""}`] ?? null;
  };

  /**
   * 「撤回这一批」（BATCHDELETE 第 3 步，作者 11-22 选「整批一起回来就够」）：先问一句（`batchUndoConfirm`），会话那一层落定、调后端（`undoRemoteBatch`：倒着逐条撤、
   * 整批一个「撤回变更前」的点）、接书；重读清单、叫一声。撞上撤不回的那一条停在那儿，卡上说停在第几条、为什么、比它后采纳的已经撤回（`batchUndoStopped`）——
   * 不整批回滚（后端那一半的建议，CONTROL 认）。每张卡自己的「撤回」照旧。
   */
  const undoBatch = (item: ChangeItemView) => {
    const batch = batchOf(item);
    if (batch === null || remote === undefined) return;
    if (!window.confirm(batchUndoConfirm(batch.size))) return;
    void (async () => {
      setUndoingId(item.id);
      noteUndo(item.id, null);
      noteBatchStop([], null);
      const sent = await remote.undoBatch(batch.batchId);
      if (!sent.sent) {
        // 发出去了、没回话：后端可能已经撤回了几条（书会话那一层接过了）。重读清单照后端那一份画，卡上说这一下没回话。
        const refusal = "refusal" in sent ? sent.refusal : { why: bareWhy(sent.failure, "后端没有回话"), wait: false };
        await reload(afterWrite(!("refusal" in sent)));
        noteUndo(item.id, { refused: refusedSentence(refusal, "撤回") });
        setUndoingId(null);
        return;
      }
      const { response } = sent;
      const changed = response.undone.length > 0;
      const reading = reload(afterWrite(changed));
      if (changed) onDecision?.();
      await reading;
      if (response.stoppedAt !== null) {
        const why =
          response.code === "locked" || response.code === "readonly"
            ? UNDO_LOCKED[response.code]
            : bareWhy(response.plain ?? response.why, "这一条已经无法撤回");
        noteBatchStop([response.stoppedAt, item.id], batchUndoStopped(batch.size, response.undone.length, response.skipped.length, why));
      }
      setUndoingId(null);
    })();
  };

  /**
   * 预览只能亮在**还是 `pending` 的那一条**上。不在清单上了要熄，还在清单上但已经
   * 收了口（放弃 / 被同组顶掉 / 过期 / 采纳）也要熄。
   *
   * **为什么不是「消失了才熄」。** 收了口的条目**不会**从清单上消失——`SETTLED`
   * 那张表（上面）就是凭据：`rejected` 显示「已放弃」、`superseded` 显示「已被同组
   * 另一条顶掉」，都继续挂着。所以「消失了才熄」永远够不着它们：作者点了「放弃」，
   * 那一条原地变成「已放弃」，而正文上那份 diff 还亮着，侧边栏里再没有一行能关掉它。
   * 一次盖住四种收口，比只在 `discard` 里补一次熄灯少一处也全一处；`superseded` 那
   * 条尤其够不着——作者预览着 A、采纳了同组的 B，A 是被后端顶掉的，前端这边一次点击
   * 都没发生。
   *
   * 「只熄那一条」是天然的：这道 effect 认的是 `preview.itemId`，别人怎么动都碰不到
   * 作者正亮着的那一份。
   *
   * 这几条路没有一条经过 `finish`：`discard` 走的是自己那条 PATCH + 重读，换脉络走
   * 的是上面那个重挂 effect。少了这一层，正文上会留着一份**已经不作数的提议**改出来
   * 的样子，而侧边栏里再没有任何一行能让作者把它关掉。
   *
   * **「还没读回来」不算「它不在了」。** 重挂的头一格里 `itemsBySet` 是空的，那是因为
   * 还没去看，不是因为那一条没了；不分清这两件事，作者只要收一下这一格的标题条、或者
   * 切去别的页面看一眼，正文上那份预览就自己灭了——而他点的是另一个东西。选中的那一条
   * 现在存在 session 上（`ChangePreviewTarget`），比这一格活得久，这个岔口才露出来。
   * 拿 `sets` 当「这一次挂载已经读回来过」的凭据：它和 `itemsBySet` 是同一次提交里一起
   * 写下的（`load` 之后那三句），空清单也会把它从 `null` 变成 `[]`。
   *
   * 只认 `sets`/`itemsBySet`：`preview` 是上面那一层每次渲染新造的对象，进依赖表就是
   * 每渲染一次跑一次。
   */
  useEffect(() => {
    const itemId = preview.itemId;
    if (itemId === null) return;
    if (sets === null) return;
    const lit = Object.values(itemsBySet)
      .flat()
      .find((one) => one.id === itemId);
    // 已处理的卡 ↗ 亮的那一条（看当时的改动，作者 10-29）本来就收了口：不熄。它的结论再变（撤回了），live 那一层自己收（`liveMode.ts` 的 `decided`）。
    if (preview.recalled === true && lit !== undefined) return;
    if (lit === undefined || lit.status !== "pending") preview.clear();
  }, [sets, itemsBySet, preview.itemId, preview.recalled]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 兜底登记（`deckOnly`）时每一条在「同一处」里是第几步：按变更集（一轮一个）各叠一遍，和「回复」里那一行认的是同一件事。
   * 胶囊上「应用」是什么要看它（`deckFacts`）——折着时卡没画出来，登记的是这一份；展开之后是卡上那一份，两份得一样。
   */
  const deckPlaces = useMemo(() => {
    const places = new Map<string, ItemPlace>();
    if (deckOnly !== true) return places;
    for (const items of Object.values(itemsBySet)) {
      const inOrder = [...items].sort((left, right) => left.position - right.position);
      for (const row of foldRows(inOrder, work).values()) {
        row.parts.forEach((part, index) => {
          places.set(part.item.id, { index, step: part.step, needs: part.needs });
        });
      }
    }
    return places;
  }, [deckOnly, itemsBySet, work]);

  /**
   * 「连同它依赖的那几条一起采纳」（§4.7）。
   *
   * 按提议顺序逐条走**同一条**采纳通路（`adopt`），中途一条不成就停下。不是一次
   * 批量写入：写作品只能走 `session.*`（规格 §6.7），而且只有逐条走才停得下来。
   *
   * **每一条的判定都是现算的**，用的是那一刻作者作品的样子——不是叠加算出来的那份
   * 中间态。叠加只负责告诉作者「这几条是一串的」，写下去的是什么由 `assess` 说了算
   * （§二）。
   *
   * `drifted` 也照走，这一条要说清楚：采纳了 A1 之后，A2 **必然**读成 `drifted`
   * ——A2 的 `base.text` 是 A1 之前那一版，锚点在那一版里根本不存在，`assess` 的
   * 「可比」那一步过不去，就落到 `drifted`。这里要是只认 `ready`，这条链的结果永远
   * 是「采纳了 A1，然后停下」：比不做还糟，作者点了一个说「一起采纳」的按钮，得到
   * 的是半截。真正的分叉（同一处有多个候选、原文被作者改过）在叠加那一层就已经被
   * 挡在外面了（`foldChanges` 跳过 `variants` 和 `drifted`），压根进不了这条链。
   */
  const adoptTogether = (
    itemIds: readonly string[],
    onEnd?: (end: TogetherEnd) => void,
    onStep?: (written: number) => void,
    /**
     * 卡上那颗按下去时 live 要的那一声（`onCardTogether`）：走完 / 停下都叫一次，**停下那一句照旧挂在卡上**——和 `onEnd` 不一样，那一只
     * 是把停下那一句接过去自己说。
     */
    watch?: ((end: TogetherEnd) => void) | null,
    /** 谁在按（`CardDecision` 的 `adoptTogether.by`），逐条交给 `adopt`。 */
    by: AdoptBy = "author",
  ) => {
    // 点下去的是最后那一条（它自己）；停下那句话挂在它的卡上。
    const card = itemIds[itemIds.length - 1];
    if (card === undefined) return;
    /*
      这一趟的批号（BATCHDELETE 第 3 步）：两条以上才起，逐条调后端每一次都带同一个（`RemoteRun.batchId`），后端记成一批，卡上「撤回这一批」认它。一趟里轮到老路那一条
      之前先把书接上、之后再开一趟（`land`）：两趟带的是同一个批号。只有一条（卡上「连同……」碰巧只剩自己）不起，同单点「应用」。
    */
    const batchId = itemIds.length >= 2 ? ulid() : null;
    setTogetherStop(null);
    /** 这一趟真写成的那几条（按次序）。停下时交回去：写成的不回滚，调的人要说得出前面写了几条。 */
    const written: string[] = [];
    /*
      live 面板的多选「✓」带着 `onEnd` 来（作者 2026-09-26）：停下那句话由面板说（它知道「选中的第几条」），不挂在最后那一条的卡上
      ——那一条多半只是选中的最后一条，不是「点下去的那一条」。
    */
    const stop = (index: number, why: string, code?: "needs_author") => {
      const halted = code === undefined ? { index, why } : { index, why, code };
      if (onEnd !== undefined) onEnd({ written, stop: halted });
      else setTogetherStop({ card, text: togetherStopped(index + 1, itemIds.length, why) });
      watch?.({ written, stop: halted });
    };
    void (async () => {
      /*
        要问作者的（删章、删时间点）这一趟里有两条以上：开跑之前一次问完，只弹一个框（BATCHDELETE 第 0 步，单子「PLAN 回复」）。~~一条一个框~~：
        「全部应用」108 条删章，作者要点 108 个框。只看这一刻判得成 `ready` / `drifted` 的那几条，判不了的轮到时照旧停下或单独问。
        按取消：一条都不采纳——不发采纳、不打点，卡照旧待处理，停在第 1 条「已取消」。替 AI 按的那只手照旧（一个框都不弹是设计如此）。
      */
      if (by === "author" && remote !== undefined) {
        const asking = askAheadOf(itemIds);
        if (asking.length >= 2) {
          const ok = await remote.gateMany(
            asking.map((one) => one.apply),
            itemIds.length - asking.length,
          );
          if (!ok) {
            stop(0, "已取消");
            return;
          }
          for (const one of asking) askedAhead.current.add(one.itemId);
        }
      }
      try {
        await walk();
      } finally {
        for (const itemId of itemIds) askedAhead.current.delete(itemId);
        // 这一批走完（或者停下）了：挂着的卡再问一次自己在哪一批、一共几条（`batchesSettled`）。
        if (batchId !== null) batchesSettled();
      }
    })();
    async function walk(): Promise<void> {
      /*
        名单里的类（采纳搬到后端）带着同一趟走：前端仍一条一条调（「正在应用 3 / 7」要逐条报），整本书只在这一趟走完、停下、或者轮到一条走前端老路的
        那一刻读一次（设计 5.3：后端判下一条不要页面上的新书；最大那本书读一次要好几兆）。名单内外混着走时各走各的路：轮到老路那一条之前先把书接上，
        它判、写的是后端写过之后那一份。
      */
      let run: RemoteRun | null = null;
      const land = async () => {
        if (run === null || remote === undefined) return;
        const held = run;
        run = null;
        await remote.close(held);
      };
      const halt = async (index: number, why: string, code?: "needs_author") => {
        await land();
        stop(index, why, code);
      };
      for (const [index, itemId] of itemIds.entries()) {
        const one = Object.values(latest.current.itemsBySet)
          .flat()
          .find((entry) => entry.id === itemId);
        // 认不出、或者已经不是 pending（作者自己刚点过、或者被顶掉了）：停。
        if (one === undefined) return halt(index, "这一条已经不在变更清单上了");
        if (one.status !== "pending") return halt(index, "这一条已经处理过了");
        const onBackend = remote !== undefined && adoptsOnBackend(one.kind);
        // 第 5 批要调后端前问作者确认的那三类（挪时间点 / 两类设置）：前面刚在后端落过条目时先把书接回来再问（带同一个 batchId），
        // 这样挪时间点的槽号和确认框问的是最新那一棵树。
        if (
          !onBackend ||
          (run !== null &&
            run.adopted > 0 &&
            (one.kind === "time.point.move" || one.kind === "story_line.settings" || one.kind === "card_category.settings"))
        ) {
          await land();
        }
        const verdict = assess(one, latest.current.work);
        /*
          这一趟已经在后端落过至少一条、整本书还没接回来（设计 5.3：等整趟收完再读一次整本）：依赖前面新建出来的行的后续条目
          （新故事线 → 新节点、时间点链、卷 → 章 → 节拍、卡 → 关系等）对着页面上未接书的旧 `work` 会判成 `missing`。交给后端对着
          真库重判——确实找不到时后端照旧回 `target_missing` 停下。
          ~~只认 `missing`~~：页面上判出来的哪一种都可能是照写之前那一份算的——正文两类（第 4 批）第二块按段号接在第一块后面，页面上那一章还没有第一块，
          判成「原文已变」、给不出 `apply`，链停在第 2 步说「原文已变」（e2e `paragraph-chain`、`chain-lock` 现形）。这一趟写成过一条以后，后面几条一律交后端对着
          真库判（`told` 说作者认 drifted），判不过后端照它那一句停。
        */
        const chainedOnBackend = onBackend && run !== null && verdict.outcome !== "ready";
        if (!chainedOnBackend && verdict.outcome !== "ready" && verdict.outcome !== "drifted") {
          return halt(index, headline(verdict));
        }
        // 不给采纳的那种 `drifted`（拆分两类、同名分类）：停，同认不出。
        const apply = verdict.outcome === "ready" || verdict.outcome === "drifted" ? verdict.apply : null;
        if (!chainedOnBackend && apply === null) return halt(index, headline(verdict));
        if (onBackend && run === null && remote !== undefined) run = remote.open(batchId);
        const carried = onBackend ? (run ?? undefined) : undefined;
        /*
          这一趟已经在后端写成过（`adopted > 0`）：页面上的书要等这一趟收完才接（设计 5.3），这一条在页面上判出来的那一种是按写之前那一份算的。同一段里前一条
          刚改过，后端此刻判成 `drifted`，页面上却是 `ready`——~~照页面交 `ready`~~，后端回 `stale`，一批停在自己刚写的那一条上（第 4 批正文两类，同一段两处
          改动：live ✓✓、多选 ✓、一起采纳）。照上面那段「`drifted` 也照走」（老路逐条对着写过之后的作品判，`drifted` 照写）：告诉后端这一条作者认 `drifted`。
          后端此刻判成 `ready` 照写，`missing` / `ambiguous` 之类照旧停、说后端那一句；AI 和替身那一路 `drifted` 照旧 `needs_author`（后端只认作者）。
          第 1 条、和轮到老路那一条把书接上（`land`）之后的第 1 条，页面上这一份就是此刻的，照它判。
        */
        const told: AdoptSeen | undefined = carried !== undefined && carried.adopted > 0 ? { outcome: "drifted" } : undefined;
        const outcome = await new Promise<{ ok: boolean; why?: string; code?: "needs_author" }>((resolve) => {
          landed.current = (ok, why, code) => resolve({ ok, why, code });
          // 这一步起还没走的那几条：这一步要是打了「应用变更前」那个点（这个变更集头一回），名字说的是这一趟接下来要写的全部。
          latest.current.adopt(one, apply, itemIds.slice(index), carried, by, undefined, told);
        });
        if (!outcome.ok) return halt(index, outcome.why ?? "这一步没有写进作品、也没有记成已采纳", outcome.code);
        written.push(itemId);
        /*
          写成一条报一次：胶囊下面「正在应用 3 / 7」照它走（作者 2026-09-28）。最后一条不在这里报：写成那一下和「走完」是同一拍，那一行直接收掉
          （`live-apply-loading.spec.ts`）。~~每一条都报~~——名单里的类那一趟走完还要接一次整本书（`land`），最后一条报了，接书那一会儿胶囊下面停着
          「正在应用 3 / 3」（第 4 批正文搬到后端以后 e2e 现形）；老路最后一条报完同一拍就 `onEnd`，屏幕上本来见不到它。
        */
        if (index < itemIds.length - 1) onStep?.(written.length);
      }
      await land();
      onEnd?.({ written, stop: null });
      watch?.({ written, stop: null });
    }
  };

  /** 这一趟里开跑之前就要问作者的那几条（`ASKS_BEFORE_ADOPT`）：名单里的类、待处理、这一刻判得成 `ready` / `drifted`、写的是删章 / 删时间点。 */
  const askAheadOf = (itemIds: readonly string[]): { itemId: string; apply: ChangeApply }[] =>
    itemIds.flatMap((itemId) => {
      const one = Object.values(latest.current.itemsBySet)
        .flat()
        .find((entry) => entry.id === itemId);
      if (one === undefined || one.status !== "pending" || !adoptsOnBackend(one.kind)) return [];
      const verdict = assess(one, latest.current.work);
      if (verdict.outcome !== "ready" && verdict.outcome !== "drifted") return [];
      const apply = verdict.apply;
      return apply !== null && ASKS_BEFORE_ADOPT.has(apply.to) ? [{ itemId, apply }] : [];
    });

  /**
   * 「继续抽卡」（作者 2026-10-11；原「在此基础上继续修改」，L7）。
   *
   * **送完就把框关掉、字清掉**：这句话已经出去了，留在框里作者会以为还没发——要等 AI 那一轮回来才有东西看，框不关的话屏幕上没有
   * 任何一处说它发出去了。
   *
   * **没写字就替作者说那一句**（`REROLL_DEFAULT`，CONTROL 2026-10-11 定）：作者 10-11 要「输入可选文本框」，一个字不写直接重抽。
   * ~~**空话不发**：`trim()` 之后没字就什么都不做（「继续修改」没带话等于让 AI 猜他要什么），连同按钮上的 `disabled={empty}` 两道~~
   * ——两道都撤了。补那一句只在这里：卡上框里那一颗、胶囊上那一颗都经这里发（胶囊多选批量自己拼「（批量继续抽卡 i/n）」前缀，前缀
   * 后面的那一句它自己补，见 `LiveProgressCard`）。
   */
  const refine: ItemRefine | null =
    onRefine === undefined
      ? null
      : {
          itemId: refining === null ? null : refining.itemId,
          text: refining === null ? "" : refining.text,
          lead: refining === null ? "" : refining.lead,
          begin: (item, lead = "") => setRefining({ itemId: item.id, text: "", lead }),
          change: (text) =>
            setRefining((prev) => (prev === null ? prev : { ...prev, text })),
          cancel: () => setRefining(null),
          submit: (item, raw, lead) => {
            const text = raw.trim();
            /*
              **由头和作者写的话合成一句发出去。** 「使用新版重做」那一句自带
              现在的原文（`askAgainMessage`），作者再补一句「太直白了」——两句要在同一轮里
              一起到 agent 手上，分两轮发就是两次提问，第二次它已经照第一次改完了。

              由头非空时**作者不写也能发**：那一句自己就是一个完整的请求（从前那颗按钮
              本来就是一按就发）。~~作者自己开的框（由头是空的）照旧要写字才发得出去~~——作者 2026-10-11 起
              不写也发：两样都空时替他说 `REROLL_DEFAULT`。
            */
            const said = text === "" && lead === "" ? REROLL_DEFAULT : text;
            // 框开在这一条上就关掉（胶囊那一侧发的时候，侧栏这一格可能根本没开）。
            setRefining((held) => (held !== null && held.itemId === item.id ? null : held));
            // 点的那一刻这一家已经有哪几版：卡组拿它认「抽出来的新那一版」是哪一条（`VersionDrawing.knownIds`）。
            const known = familyOf(Object.values(itemsBySet).flat(), item).map((one) => one.id);
            onRefine(item.id, [lead, said].filter((part) => part !== "").join("\n"), known.length === 0 ? [item.id] : known);
            /*
              裁决 Q3 把「再要一版之后」列进了要重读的时机（从前挂在 `askAgain` 上，那条路
              现在并进了这里）。

              **它几乎一定是空跑一趟，这一点要说明白**：新一版是 agent 再调一次写工具才会
              有的东西，一轮要等模型往返，这次重读发生在那之前。真正接得住它的是 `activity`
              ——那条工具调用一有返回，热刷新就把新条目带上来。跟在这里是照裁决的时机表办。
            */
            void reload({ after: "now", tag: activityNow.current });
          },
        };

  /*
    ~~`lineage`：这一条的上一版 / 新一版（L7），卡上「看上一版 / 看新一版」~~——作者 10-28：「新版本与旧版本是并行的……取消新/旧的说法」，一家几版
    收进一张卡组（`VersionDeck`），翻页就是在几版之间走。
  */

  /**
   * 见 `ItemActions.supersededBy`：同组、或同一家（`versionRootId` 一样；~~`derivedFromItemId` 两头连着的那一片~~，be 514bda6 起后端给了哪一家）
   * 里此刻采纳着的那一条。
   */
  const supersededBy = (item: ChangeItemView): string | null => {
    const holder = Object.values(itemsBySet)
      .flat()
      .find(
        (entry) =>
          entry.id !== item.id &&
          entry.status === "adopted" &&
          (entry.variantGroup === item.variantGroup || rootOf(entry) === rootOf(item)),
      );
    return holder?.id ?? null;
  };

  /** 卡上、胶囊上那一只「应用」：第三格是作者指的第几处（「就用这一处」，EXP-BATCH4 P4），~~直接交 `adopt`~~——它第三格是 `batch`。 */
  const adoptOne = (item: ChangeItemView, apply: ChangeApply, occurrence?: number) =>
    adopt(item, apply, [item.id], undefined, "author", occurrence);
  const hands: CardHands = {
    adopt: adoptOne,
    discard,
    revise: refine === null ? null : refine.submit,
    undo,
    // 第四格是谁在按（`CardHands.adoptTogether`），不是 live 那一声（`watch`）：这一双是没包的那只手，那一声不叫。
    adoptTogether: (itemIds, onEnd, onStep, by) => adoptTogether(itemIds, onEnd, onStep, null, by),
  };
  const actions: ItemActions = {
    elsewhere: elsewhereHere ? elsewhereStep("处理提议") : null,
    adopt: adoptOne,
    togetherStop,
    failed: failedIds,
    chains,
    discard,
    busyId: busyItem,
    settling,
    stranded,
    noPoint,
    unsaved,
    refused,
    unsavedEdits,
    resetToAi,
    refine,
    hands,
    cardHands: {
      ...hands,
      adopt: (item, apply, occurrence) => {
        onCardDecided?.(item.id, "adopted");
        adopt(item, apply, [item.id], undefined, "author", occurrence);
      },
      discard: (item, onEnd) => {
        onCardDecided?.(item.id, "rejected");
        discard(item, onEnd);
      },
      adoptTogether: (itemIds, onEnd, onStep, by) =>
        adoptTogether(itemIds, onEnd, onStep, onCardTogether?.(itemIds) ?? null, by),
    },
    liveDeck: liveDeck ?? null,
    reveal: onRevealItem ?? null,
    recallRevert: (item) => {
      const source = preview.revert;
      if (source === undefined || item.status !== "adopted") return null;
      return liveRevertTargetOf(item, source.book, tombstones, source.textOf, undoLook(item) === "modified");
    },
    supersededBy,
    preview,
    undo: {
      look: undoLook,
      note: (itemId) => undoNotes[itemId] ?? null,
      why: undoWhy,
      run: undo,
      blocked: undoBlocked,
      batch: batchOf,
      runBatch: undoBatch,
    },
    inDeletedRound: (item) => deletedSetIds.has(item.setId),
  };

  if (failure !== null) {
    return (
      <div className="rounded-xl border border-(color:--c-e1d8ce) bg-(color:--c-f7f4ef) px-3 py-2.5">
        <p className="text-[13px] font-medium text-(color:--c-3f4844)">清单没读出来</p>
        <p className="mt-1 text-[12px] leading-5 text-(color:--c-81766d)">{failure}</p>
        <RetryRow onRetry={() => void reload({ after: "now", tag: activityNow.current })} />
      </div>
    );
  }

  /*
    「只画这一条」那一路（`onlyItemId`）。三种下场各说各的话，**一种都不许长成
    「什么都没有」**：作者刚看见模型提了一笔，卡片位置空着，他会以为提议丢了。

    - 还没读回来：说在读。这时候还不知道这一条在不在，说「不在了」是撒谎。
    - 读回来了、清单上没有这一条：说它不在了。真实的来路至少有一条——条目被撤掉
      了（`discard` 走的是 DELETE，条目是真没了）。
    - 找到了：就是同一个 `Item`，同一套判定、同一套按钮。

    读失败那一档不在这里：它走上面 `failure` 那一支，屏幕上是「清单没读出来」加一个
    重试——那句话对这一路一样成立，而且它比「不在了」更准确。

    ~~**合并显示（`merged`）在这一路上不参与。**~~ 「同一处」搬到「回复」之后（CONTROL 2026-09-23 B），哪几条是一串由画那一轮的
    那一层说，递下来的是 `sameSpot`（这一条在哪一串里）：这一张照旧只画它自己，只是画**这一步自己**的「前→后」。
  */
  /*
    「正在读」那几句都带 `data-layout-pending`：读回来之后这一块会变高，往它下面那张卡滚的人（`CollabRound` 的 `holdInPane`：
    点合成卡上的一行、主界面上点一处 diff）要等它，照这一句的高度算出来的落点，读回来就被推出侧栏了（CONTROL 2026-09-30）。
  */
  if (summaryOf !== undefined) {
    if (sets === null) {
      return (
        <p data-layout-pending="" className="text-[12px] leading-5 text-(color:--c-81766d)">
          这几条正在从变更清单里读出来…
        </p>
      );
    }
    const listed = Object.values(itemsBySet).flat();
    // 按给的次序（AI 提的次序）；清单上已经没有的那一条不摆——展开之后它那张卡自己会说「不在了」。
    const members = summaryOf.flatMap((itemId) => listed.filter((one) => one.id === itemId));
    return (
      <GroupSummary
        items={members}
        work={work}
        failed={failedIds}
        reveal={onRevealItem ?? null}
        headerOnly={summaryHeaderOnly}
      />
    );
  }

  if (sameSpotOf !== undefined) {
    if (sets === null) {
      return (
        <p data-layout-pending="" className="text-[12px] leading-5 text-(color:--c-81766d)">
          这几条正在从变更清单里读出来…
        </p>
      );
    }
    const listed = Object.values(itemsBySet).flat();
    const members = sameSpotOf.flatMap((itemId) => listed.filter((one) => one.id === itemId));
    return (
      <SameSpotSummary
        items={members}
        work={work}
        failed={failedIds}
        reveal={onRevealItem ?? null}
        headerOnly={summaryHeaderOnly}
      />
    );
  }

  if (onlyItemId !== undefined) {
    if (sets === null) {
      return (
        <p data-layout-pending="" className="px-1 py-2 text-[12px] leading-5 text-(color:--c-81766d)">
          这一条正在从变更清单里读出来…
        </p>
      );
    }
    const one = Object.values(itemsBySet)
      .flat()
      .find((entry) => entry.id === onlyItemId);
    if (one === undefined) {
      return (
        <p className="px-1 py-2 text-[12px] leading-5 text-(color:--c-81766d)">
          这一条提议已经不在变更清单上了。
        </p>
      );
    }
    const listed = Object.values(itemsBySet).flat();
    const place =
      sameSpot === undefined
        ? undefined
        : placeIn(
            sameSpot.flatMap((itemId) => listed.filter((entry) => entry.id === itemId)),
            one.id,
            work,
          );
    /*
      一家几版（单子 order-fe-reroll-version-deck）：版本 1 那张卡原来的位置画整张卡组，后来几版在各自那一轮里只剩一行（`VersionStub`）。版本 1 不在清单
      上了（删了那一轮）就是在场的最早那一版当头。胶囊那一头的登记由卡组这一份报全家（每一版都可能是正文里正画着的那一版）。
    */
    const family = versions === undefined ? [one] : familyOf(listed, one);
    const head = family[0] ?? one;
    if (versions !== undefined && head.id !== one.id) return <VersionStub item={one} head={head} />;
    const drawing = versions !== undefined && family.some((member) => member.id in versions.drawings);
    if (versions !== undefined && (family.length > 1 || drawing)) {
      return (
        <>
          <DeckSlots items={family} work={work} actions={actions} placeOf={(itemId) => (itemId === one.id ? place : undefined)} />
          <VersionDeck
            family={family}
            state={versions}
            loads={loads}
            onRejectAll={rejectAll}
            renderPage={(page, info) => (
              <Item item={page} work={work} timePoint={timePoint} actions={actions} place={page.id === one.id ? place : undefined} deck={info} />
            )}
          />
        </>
      );
    }
    return (
      <ul className="space-y-2">
        <DeckSlots items={[one]} work={work} actions={actions} placeOf={() => place} />
        <Item item={one} work={work} timePoint={timePoint} actions={actions} place={place} />
      </ul>
    );
  }

  // 第一次还没读回来。这时候连「还没有提议」都不能说——那句话得等服务端确认过。
  if (sets === null) return null;

  if (deckOnly === true) {
    return <DeckSlots items={ordered} work={work} actions={actions} placeOf={(itemId) => deckPlaces.get(itemId)} />;
  }

  /*
    ~~整格清单那一路：按变更集一组一组摆出整份清单（`SetRows`），同一处合成一行（`MergedRow`），一条都没有时说「这根脉络上
    还没有提议」~~——CONTROL 2026-09-23 D 删掉。右栏「变更清单」2026-09-09 撤了之后这一路就没有产品挂载点（唯一的调用方
    `ChangeListTab` 在类型上必给一种画法），只剩测试在走；它上面的功能（同一处合并、连同它依赖的那几条一起采纳）搬到了「回复」
    里（`CollabRound` 的 `FoldedRow` + 上面的 `sameSpot` / `sameSpotOf`）。
  */
  throw new Error(NO_MODE);
}
