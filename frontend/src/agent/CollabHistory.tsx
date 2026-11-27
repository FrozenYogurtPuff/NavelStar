import { useThemeChoice } from "../appearance";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import {
  listAllChangeItems,
  listAllChangeSets,
  type ChangeItemView,
  type ChangeSetView,
} from "../api/writes";
import { awaitingByThread } from "./awaiting";
import {
  groupByTime,
  inThreadFilter,
  relativeTime,
  roundOutcome,
  SETTLED_OUTCOME_LABEL,
  statusesByThread,
  type RoundOutcomeState,
  type ThreadFilter,
} from "./collabOutcome";
import { STATUS_INK, STATUS_WORD, themedInk } from "../statusWords";
import { Glyph, Spinner } from "../ui";
import { useAnsweringThreads } from "./answering";
import { Notice } from "./CollabThread";
import { focusLabel } from "./focus";
import type { LookupChapterName } from "./toolSummary";
import { deleteThread, loadThreadList, type ThreadList, type ThreadSummary } from "./transport";
import { noteThreadTitles, useThreadTitle } from "./threadTitles";
import { TitleText } from "./TitleText";
import { sourceLabel } from "./externalThread";
import { useExternalRoundLive } from "./externalLive";
import { countItems, deleteThreadMessage, deleteThreadMessageUncounted } from "./collabDelete";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";
import { DELETE_X_CLASS } from "./CollabRound";
import { ConfirmDeleteDialog } from "../variants/ConfirmDeleteDialog";

/**
 * 协作历史 —— 整本书的协作脉络在一处摊开。
 *
 * 作者原话：「这个历史是整个作品内部全局可见的，所有章节的协作脉络都能看到，
 * 类似 Chatbot 的历史记录。」
 *
 * ~~裁决是**两件事**：点开一条，就在协作这一格**原地只读**摊开；想接着说，另有一个明确
 * 动作把作者**切到那一章**去，切过去才是可写的活脉络。2026-09-12 那个明确动作从「切换到
 * 该章继续对话」改成「**接着这条说**」。~~
 *
 * **2026-09-16 整条作废**：只读这一层的存在前提是「一条对话锁在一章上、别章的只能看」
 * ——⑤-2 删掉服务端那把锁之后这个前提没了，作者当天先定「不跳章」，再答「去掉吧」。
 * 于是：**目录里点一行 = 进这条对话**（钉上它、回到正在说的那一条、停在最底下），进去
 * 之后能说话、提议卡能采纳能撤回，和正在说的那一条完全一样；`ReadOnlyThread`、
 * `ReadOnlyProposal`、底栏那三颗（「历史记录 · 只读」「返回当前」「接着这条说」）一并删。
 *
 * 2026-09-14 作者看完原型 D 定的样子（B5，`design.md` §6；D20–D24、D28、D29）：
 *
 * - **目录**是原型 C 的卷宗：顶上三个筛选（待你处理 / 已采纳 / 只讨论）。~~和「按章 / 按时间」切换~~——作者
 *   2026-09-16 第二轮验收第 5 条取消了协作对话与章的归属关系（B9-3），排法只剩一种：**按时间**（今天 / 昨天 /
 *   更早，服务端就按最近说话倒着给）。~~按章：章按书里的先后、组头贴着滚、打开时当前章那一组贴顶、已删除的章
 *   和认不出钉在哪的各成一组~~ 整套删掉。每行上面那一小行**章名照旧写**：那是「这条对话聊过哪一章」，不是归属；
 *   没有章的那些不写。
 * - ~~**点进那一条**（D20）：目录换成那一条的只读视图——顶上「‹ 返回历史 · 章名 · 只读」，中间一轮一轮和活对话同一张卡
 *   （`CollabRound`），右边同一条导航条，底下「返回当前」「接着这条说」。~~ **2026-09-16 作废**：点一行直接进那条对话
 *   （`onEnter`），协作这一格回到正在说的那一条。
 * - 筛选的 state 在 `CollabTab`（看正在说的那一条时这一格整个卸掉，它得活过去；~~排法~~ B9-3 之后没有排法了）。B8-3 起点进哪一条、目录滚
 *   到哪儿也由外面管（D60、D66）：「目录 / 一条」是协作那一格（`CollabPane`）的视图，不再是这一格自己的开合。
 *
 * ---
 *
 * **这一片自己不发消息。**
 *
 * ~~为什么只读是另一个组件，而不是给 `CollabThread` 加一个 `readOnly`~~——只读这一层
 * 2026-09-16 整个没了，那段话跟着没了。留下的是它那条**收窄后仍然成立**的一半：目录
 * 这一片是一张列表，发消息的口子只该有一个（`CollabThread` 的 `PinnedThread`）。所以
 * 这个文件不 import `Composer`、不建 runtime、不 probe。要让它能自己发，得先在这里写出
 * 发送来——那是一次显眼的改动，不是一次漏看。
 *
 * ~~提议卡画的是 `ReadOnlyProposal`，也不 import 撤回~~：点进去之后就是那条对话本身，
 * 采纳 / 放弃 / 撤回该有的都有，那条路本来就该通。
 *
 * 守卫见 `collab-history.test.tsx`「`CollabHistory.tsx` 不自己发消息」（收窄后的 import 边界）。
 */

/*
  ~~`HistoryGroupBy`（"chapter" | "time"）~~——B9-3：只按时间排，没有第二种，也就没有这个类型和那个开关了。
*/

/**
 * 正在说的那一条——**已经建起来的那一条**。
 *
 * 作者 2026-09-17（⑤-3d）：「这一个空对话就不应该出现。它的创建应该推迟到出现用户发问之后。」
 * 所以 `null`（刚重开页面、刚点过「＋ 新对话」）在目录里的样子是：**一行都不多**。屏幕上那条
 * 还没建的新对话照样在（有输入框、有「上下文」卡），只是目录不认它——它还不存在。
 */
export type CurrentThread = {
  readonly threadId: string;
  /** 它说过几轮。只用在「它还没落库、补一行」那一处。 */
  readonly roundCount: number;
  /**
   * 它的第一句；`null` = 还没有第一句。
   *
   * **它还没落库时补的那一行照抄这一份**，这一片一个字都不编。目录里那行「当前无协作记录 · 0 轮」
   * 正是作者 2026-09-17 要去掉的东西，而去掉它的办法是**上游别建**（一条还没建的对话在这里是
   * `null`，连一行都不多），不是在这里把空的那一份藏起来——藏起来等于给同一件事上第二道闸，
   * 上游那道一松就没人红了。
   */
  readonly firstMessage: string | null;
};

export type CollabHistoryProps = {
  /**
   * 全书待处理里判成「失败」的那几条（`changeList.ts` 的 `failedProposals`，要作品才判得出）。红点不替它们亮（作者 2026-09-23：
   * 失败的不算待处理）。不传 = 一条都不算失败。
   */
  failedOf?: (items: readonly ChangeItemView[]) => ReadonlySet<string>;
  /**
   * 眼下那条活脉络。目录里的同一条会被标成「当前」，点它是回到活的那一格——同一条脉络当场
   * 有两份摊在眼前，作者分不清哪份是真的。（这一句是调度端定的，不是作者说的。）
   *
   * ~~`currentThreadId: string | null`~~ ⑤-3d 起连**它还没落库时那一行写什么**一起给：
   * 不然这一片只能自己编一个「0 轮 · 没有第一句」出来，而那正是作者点名要去掉的空行。
   */
  current: CurrentThread | null;
  /**
   * 对话此刻停用着（没配模型、这本书那个没启用、协作历史读不动）。一条记录都没有时那句话听它：停用时下面没有输入框，
   * 不能再叫作者「在下面写下想问的」（CONTROL 2026-09-17）。怎么用得了由这一格顶上那张告示说。
   */
  chatDisabled: boolean;
  /**
   * 协作这一格此刻钉在整本书上（书里还没有章）。一条记录都没有时那句话听它：没有「这一章」可言（2026-10-01）。
   * 不传 = 钉在某一章上。
   */
  wholeBook?: boolean;
  /*
    ~~`currentChapterId`（按章排时标「当前章」、打开时贴顶）~~、~~`chapterOrder`（书里各章的先后）~~、
    ~~`groupBy` / `onGroupBy`~~ 都随按章那一套一起删（B9-3）。**没有留成没人读的参数**：留着它们既骗后来的人，
    也会在改接续规则那一单里挡路。
  */
  /** 三个筛选里按下的那一个；`null` = 都没按。 */
  filter: ThreadFilter | null;
  onFilter: (filter: ThreadFilter | null) => void;
  /*
    ~~`nowTimeId`、`lookupTimePointTitle` / `lookupCardLabel` / `lookupBeatTitle` /
    `lookupPlanNodeDescendantCount`~~——这五个只服务只读那一片里的 `CollabRound` 与工具摘要，
    随只读一起删（2026-09-16）。目录只用得着章名。
  */
  lookupChapterName: LookupChapterName;
  /**
   * 目录里点了一行（不是标「当前」那一行）：**进这条对话**。调用方负责钉上它、回到正在说的
   * 那一条、停在最底下。
   *
   * ~~`onContinue(chapterId, threadId)`：切到那一章再钉~~——作者 2026-09-16「不跳。对话已经
   * 不属于任何章，跳过去会把光标从你正在写的地方拉走。」所以这里只交出 thread id，一个字都
   * 不提章。
   */
  onEnter: (threadId: string) => void;
  /** 点「当前」那一行、或目录读不回来时那一片底下的「返回当前」：回到正在说的那一条。 */
  onBackToLive: () => void;
  /** 目录抬头上那颗「＋ 新对话」（原型 D；D68）。 */
  newThread: { blocked: boolean; onNew: () => void };
  /**
   * 目录抬头上那颗「管理」：打开「协作对话管理」（EXP-BATCH15 单 35，作者 11-10「入口在协作栏对话列表上方」）——全部对话（显示中 / 已归档 / 已删除）、
   * 撤回删除、归档。不给就不摆。
   */
  onManage?: () => void;
  /** 目录上一次滚到哪儿；`null` = 本页还没进过目录（D60：再进目录回到这里）。 */
  directoryMemory: DirectoryMemory | null;
  onDirectoryMemory: (memory: DirectoryMemory) => void;
  /**
   * 正在跑一轮的那一条（`null` = 没有）：那一行不摆删除 ×（作者 10-07：「正在跑的那一轮（还在生成）不能删」；删整条要连它一起删，
   * 后端同样 409）。
   */
  runningThreadId?: string | null;
  /**
   * 此刻点不进别的对话时说的那一句（EXP-BATCH3 单 13 · U2）：有一轮还在回答、全自动模式在跑。`null`（缺省）= 点得进。列表照样能翻、能看、能筛；标「当前」
   * 的那一行照样点得回去（它就是正在说的那一条）。~~目录里的行一直点得进~~：换一条就是换 `CollabThread` 的 `key`，runtime 连同正在跑的那一轮一起卸掉——
   * 后端存成「已停止」、批准那一轮正文模型写到一半被停、全自动模式悄悄结束。同「＋ 新对话」的 `newThreadBlocked`。
   */
  enterBlocked?: string | null;
  /**
   * 作者删掉了一整条对话（作者 10-07：「在最外部thread list中可以删除 thread」）：那条对话提的几条提议跟着没了（`itemIds`）。上层把
   * 它们从 live 队列、清单里拿掉；删的是正开着的那一条的话，换一条新的空对话。目录自己原地重读。
   */
  onThreadDeleted?: (threadId: string, itemIds: readonly string[]) => void;
};

/** 目录记下的位置：滚到哪儿，以及当时是按哪一组条件（排法、筛选、当前章）排的。条件变了就不算数，重新贴顶。 */
export type DirectoryMemory = { readonly top: number; readonly key: string };

/**
 * 一条对话在目录里那一行上面的小字：它**聊过**哪一章。
 *
 * ~~`switchTo`（能切过去时是章 id）、`blocked`（切不过去的原因）~~：随「接着这条说」一起删
 * （2026-09-16）。点一行现在永远进得去，没有「切不过去」这回事。
 */
type RowIdentity = {
  /** 作者看得见的那个名字。**任何情况下都不是空的**。 */
  title: string;
};

/**
 * 章删掉之后，那一行上面的小字。
 *
 * ~~**导出给「接着哪条对话」那个框用**（`agent/ContinuationDialog.tsx` 经 `CollabTab`）~~：那个框单 32 拿掉了。原来的理由照旧成立——
 * 两处各写一份「已删除的章」，改一次名就有一处会留在原地。~~定义在这里~~——每一轮的抬头（`CollabRound`）也要说它，挪进了 `focus.ts`，这里原样转出去。
 */
export { DELETED_CHAPTER } from "./focus";

/**
 * 这条脉络（第一轮）钉在哪、那一章还在不在：「整本书」、章名、或者「已删除的章」（`focusLabel`）。
 *
 * **章被删掉的那条脉络照样列出来**，写明「已删除的章」。悄悄滤掉的话，作者只会
 * 看见自己谈过的一段对话凭空少了一条，而少的那条恰恰是他最可能来找的——他记得
 * 谈过，只是那一章后来删了。
 */
function identify(entry: ThreadSummary, lookupChapterName: LookupChapterName): RowIdentity {
  // 认不出的那些行根本不写这一小行（见下面 `row(...)` 那一处），所以这里走不到；留一个
  // 老实的值，不编一句「认不出钉在哪」——B9-3 之后「不属于任何章」是常态，不是认不出。
  if (entry.focus === null) return { title: "" };
  // ~~「这一章已经不在作品里了，没有可以切过去的地方。记录还在，能读不能接着说。」~~——那句话
  // 说的是「接着这条说」按不下去，那颗按钮 2026-09-16 删了：删掉的章那一条现在照样点得进去。
  return { title: focusLabel(entry.focus, lookupChapterName) };
}

/**
 * 没有过任何一句话时，首句那一格写什么。别拿 `!` 把 `null` 断言掉。
 *
 * ~~「还没有说过话」~~——D29：和空对话那一句同一件事一个说法，写「当前无协作记录」。
 */
const NO_FIRST_MESSAGE = "当前无协作记录";

/** 目录里一条记录都没有时那句话。对话能用时。 */
const EMPTY_DIRECTORY = "这本书还没有过协作记录。在下面写下想问的，第一条就从这一章开始。";
/** 同一句，钉在整本书上的时候（书里还没有章）：没有「这一章」可言，后半句换掉。 */
const EMPTY_DIRECTORY_WHOLE_BOOK = "这本书还没有过协作记录。在下面写下想问的，第一条就从这里开始。";
/** 同一句，对话停用着的时候（CONTROL 2026-09-17）：下面没有输入框，后半句不说。 */
const EMPTY_DIRECTORY_DISABLED = "这本书还没有过协作记录。";

const NO_AWAITING: ReadonlyMap<string, number> = new Map();

/** 全书的变更集与条目。红点、筛选、每轮那颗状态图标、只读卡读的都是这一份。 */
type Proposals = { readonly sets: readonly ChangeSetView[]; readonly items: readonly ChangeItemView[] };

/**
 * 右上角那颗小红点 + 数字（作者 2026-09-12：「如果有提议没处理，对话折叠和展开时右上角都有
 * 小红点+数字未处理条数就完了」）。
 *
 * **`0` 就整颗不画**，不画一个「0」：作者要的是「有没处理的才提醒」，每一行都挂一个 0 等于
 * 每一行都在喊。看得见的只有那个数，后半句只给读屏。
 */
function AwaitingBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-(color:--c-c24d3c) px-1 text-[11px] font-medium tabular-nums leading-none text-white">
      {count}
      <span className="sr-only"> 条提议没处理</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// 每轮一颗状态图标（~~每轮小方块~~，作者 2026-10-19）
// ---------------------------------------------------------------------------

export type MarkState = Exclude<RoundOutcomeState, "none">;

/**
 * 每一颗图标的颜色（~~小方块的实色~~，作者 2026-10-19 换成图标，颜色照旧是这一档），和导航条、提议卡上说同一件事的颜色同一族（原型 C 的 `DOT`）。
 *
 * **和提议卡那颗墨点同名的四档读同一张表**（`STATUS_INK`）：作者 2026-09-28 把墨点改了色（待处理亮绿、已采纳灰绿、已拒绝深灰、已撤回
 * 灰红），这一行的图标说的是同一件事，另记一份的话待处理在卡上是绿、在这里还是橙。~~`bg-[#d08a2c]` / `bg-[#5d9a6c]` /
 * `bg-[#c4b8aa]`~~。只有这一行才有的三档（部分采纳、有没采纳的、说不清）照旧。
 */
const MARK_INK: Readonly<Record<MarkState, string>> = {
  pending: STATUS_INK.pending,
  adopted: STATUS_INK.adopted,
  reverted: STATUS_INK.reverted,
  partial: "#b59a3c",
  rejected: STATUS_INK.rejected,
  notAdopted: "#c4b8aa",
  unknown: "#e6ded3",
};

/**
 * 每一档画哪一颗（CONTROL 2026-10-19 定的对照，画法在 `ui.tsx` 的 `drawnGlyphs`）：和提议列表每一行最右边那一颗同一套
 * （`variants/LiveProgressCard.tsx` 的 `STATUS_GLYPH`）——待处理空心圈（还没处理，不画结论）、已采纳 ✓、已拒绝 ✕、已撤回 ↶（同撤销那一颗）；
 * 只有一轮才有的两档：部分采纳一个「半对」（`statusPartial`：✓ 上划一道，一部分对；作者 2026-10-20，~~半实心圈~~）、未采纳（被顶掉 /
 * 过期混着）⊘（同提议列表的已作废 / 已过期）。
 * 还没读回来的那一档不画结论，见 `RoundMarks`。
 *
 * 名字照抄、不 import `STATUS_GLYPH`：那张表住在 `LiveProgressCard.tsx`，带着 session、胶囊那一整串，目录这一片不该为了四个名字把它们拉进来。
 */
const MARK_GLYPH: Readonly<Record<Exclude<MarkState, "unknown">, string>> = {
  pending: "statusPending",
  adopted: "statusAdopted",
  rejected: "statusRejected",
  reverted: "undo",
  partial: "statusPartial",
  notAdopted: "statusVoid",
};

/**
 * 鼠标停在那一颗上看到的字。不另写一份：收了口的五档照导航条小卡那一行（`SETTLED_OUTCOME_LABEL`），待处理照提议卡首行那个 badge
 * （`STATUS_WORD`）。「还没读回来」只有这一行有。
 */
const MARK_TITLE: Readonly<Record<MarkState, string>> = {
  pending: STATUS_WORD.pending,
  adopted: SETTLED_OUTCOME_LABEL.adopted,
  rejected: SETTLED_OUTCOME_LABEL.rejected,
  reverted: SETTLED_OUTCOME_LABEL.reverted,
  partial: SETTLED_OUTCOME_LABEL.partial,
  notAdopted: SETTLED_OUTCOME_LABEL.notAdopted,
  unknown: "还没读回来",
};

/**
 * 目录里一行「N 轮」后面那一排：提过东西的那几轮，一轮一颗。
 *
 * ~~一轮一个 7px 小方块（`h-[7px] w-[7px] rounded-[2px]`，底色是那一档的 `MARK_INK`）~~——作者 2026-10-19：「这个东西也改成更通俗易懂的
 * icon，就是之前说的那个什么对错之类的。」只靠颜色分，作者看不懂。换成提议列表那一套图标（`MARK_GLYPH`），形状自己分得出，颜色照旧；
 * 每颗带 `title`（`MARK_TITLE`），鼠标停上去看得到是哪一档。
 *
 * - 大小、粗细同提议列表那一列（`text-[11px]`，图标 `1em` 见方）；颗与颗之间空 4px。
 * - 还没读回来的那一档（`unknown`）不画结论：一颗淡色小圆点，比图标小一档。这一层其实走不到它——`proposalRoundMarks` 的条目和状态是
 *   同一份清单给的，每一条都有状态；留着是因为 `MarkState` 里有这一档，画出来就得是「没结论」的样子，不能借某个结论的图标。
 * - 一行装不下：装得下几颗画几颗，**剩下的整颗折到看不见的第二行**（固定一行高、`overflow-hidden`），不切半颗——半对（部分采纳）那一道
 *   划在 ✓ 的右半，切掉右边一截先没的就是它，剩下的看着就是 ✓（已采纳）；~~切掉右半的空心圈和半实心圈只差一点~~（10-20 换了图）。
 *   「N 轮」和相对时间不缩（`shrink-0`），挤的只是这一排。
 * - 外面一层 `aria-hidden`：读屏不念这一排（这一行按钮的名字是第一句、「当前」、红点、「N 轮」和时间），`title` 只给鼠标。
 */
export function RoundMarks({ marks }: { marks: readonly MarkState[] }) {
  // 墨点色在 JS 里按主题换（`statusWords.ts` 的 `themedInk`）：换主题时这里跟着重画。
  useThemeChoice();
  return (
    <span aria-hidden="true" data-round-marks className="flex h-[11px] min-w-0 flex-wrap items-center gap-x-1 overflow-hidden">
      {marks.map((state, index) => (
        <span
          key={index}
          data-mark={state}
          title={MARK_TITLE[state]}
          className="flex h-[11px] w-[11px] shrink-0 items-center justify-center text-[11px]"
          style={{ color: themedInk(MARK_INK[state]) }}
        >
          {state === "unknown" ? (
            <span data-mark-dot="" className="h-1 w-1 rounded-full bg-current" />
          ) : (
            <Glyph name={MARK_GLYPH[state]} />
          )}
        </span>
      ))}
    </span>
  );
}

/**
 * 每条对话里**提过东西的那几轮**，各自的结果，按那一轮记下变更集的先后排。
 *
 * **降级，说在明处**（B5 报告）：prd 写的是「每轮一个状态小方块」，可目录（`GET /agent/threads`）只给轮数、不给
 * 每一轮的 id，轮的 id 又是随机的（`uuid4`），排不出先后。提过东西的那几轮认得出——变更集带着 `roundId` 和它记下的
 * 时刻；只讨论的那几轮在这一层根本看不见，硬画出来就得替它们编一个位置。所以只画认得出的那几轮，「N 轮」照写总数。
 * 要补齐得让目录多带每一轮的 id 与时刻（后端改动，不在这一单里），或者每条对话都去读一遍整条记录（打开一次历史读
 * 整本书的协作记录）。
 */
function proposalRoundMarks(proposals: Proposals): Map<string, MarkState[]> {
  const statusOf = new Map(proposals.items.map((item) => [item.id, item.status]));
  const idsOfSet = new Map<string, string[]>();
  for (const item of proposals.items) {
    const ids = idsOfSet.get(item.setId);
    if (ids === undefined) idsOfSet.set(item.setId, [item.id]);
    else ids.push(item.id);
  }
  // 对话 → 那一轮 → 最早那个变更集的时刻 + 条目。按对话分开记：轮 id 只该在一条对话里去重。
  const byThread = new Map<string, Map<string, { createdAt: string; ids: string[] }>>();
  for (const set of proposals.sets) {
    const ids = idsOfSet.get(set.id) ?? [];
    let rounds = byThread.get(set.threadId);
    if (rounds === undefined) {
      rounds = new Map();
      byThread.set(set.threadId, rounds);
    }
    const round = rounds.get(set.roundId);
    if (round === undefined) rounds.set(set.roundId, { createdAt: set.createdAt, ids: [...ids] });
    else {
      round.ids.push(...ids);
      if (set.createdAt < round.createdAt) round.createdAt = set.createdAt;
    }
  }
  const marks = new Map<string, MarkState[]>();
  for (const [threadId, rounds] of byThread) {
    const states = [...rounds.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
      .map((round) => roundOutcome(round.ids, (itemId) => statusOf.get(itemId)).state)
      .filter((state): state is MarkState => state !== "none");
    if (states.length > 0) marks.set(threadId, states);
  }
  return marks;
}

// ---------------------------------------------------------------------------
// 滚动区
// ---------------------------------------------------------------------------

/**
 * 目录、只读那一条各自一个滚动区（B8-3，D66），抬头与只读底栏在它外面、不随内容滚。读回来之前 / 读不回来时那几句话
 * 也放在这同一个位置上，不另起一种摆法。
 */
function Body({ children }: { children: ReactNode }) {
  return <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">{children}</div>;
}

/**
 * 目录还画不出来（在读、读砸了）时的那一片。B8-3 起回到正在说的那一条靠目录里「当前」那一行（§13.2）；目录不在，那一行
 * 也不在，作者就困在这里——所以另给一颗「返回当前」。
 *
 * **这一颗留着**（2026-09-16 删掉的是只读那一条底栏上的那一颗）：它守的是「目录读不回来时作者出不去」那条死路，和只读
 * 这一层无关。守卫见 `collab-history.test.tsx`「目录没能读回来：那一片底下有『返回当前』」。
 */
function NotYet({ children, onBackToLive }: { children: ReactNode; onBackToLive: () => void }) {
  return (
    <Body>
      {children}
      <button
        type="button"
        onClick={onBackToLive}
        className="mt-3 rounded-lg px-2.5 py-1.5 text-[12px] text-(color:--c-8b5716) ring-1 ring-(color:--c-e6d8c2) transition hover:bg-white"
      >
        返回当前
      </button>
    </Body>
  );
}

// ---------------------------------------------------------------------------
// 历史
// ---------------------------------------------------------------------------

export function CollabHistory({
  failedOf,
  current,
  chatDisabled,
  wholeBook = false,
  filter,
  onFilter,
  lookupChapterName,
  onEnter,
  onBackToLive,
  newThread,
  onManage,
  directoryMemory,
  onDirectoryMemory,
  runningThreadId = null,
  enterBlocked = null,
  onThreadDeleted,
}: CollabHistoryProps) {
  const [list, setList] = useState<ThreadList | null>(null);
  /**
   * 删掉一条之后**原地重读**目录和全书提议（不重挂这一片：重挂会先画一拍「正在读协作历史…」、滚到哪儿也跟着丢）。号一变，下面两个
   * 读就再跑一遍；读回来之前屏幕上照旧是删之前那一份，删掉的那一行先在本地拿掉（`removed`）。
   */
  const [reload, setReload] = useState(0);
  /*
    正在回答的那几条（`answering.ts`，连关掉了标签在后台答的那一份）答完一条：原地重读一遍目录和全书提议——那一轮这时才进库，那一行变回平常样子（轮数、最新一句、提议都对上）。
    ~~只在挂上时读一遍~~：主页一直摊着时作者看着它答完，不重读那一行就一直写着补上去的那一份。
  */
  const answering = useAnsweringThreads();
  const answeringKey = [...answering.keys()].sort().join("|");
  const seenAnswering = useRef(answeringKey);
  useEffect(() => {
    const before = seenAnswering.current.split("|").filter((id) => id !== "");
    seenAnswering.current = answeringKey;
    const still = new Set(answeringKey.split("|"));
    if (before.some((id) => !still.has(id))) setReload((count) => count + 1);
  }, [answeringKey]);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [confirming, setConfirming] = useState<{ threadId: string; message: string; itemIds: string[] } | null>(null);
  const [deleteNote, setDeleteNote] = useState<string | null>(null);
  /** `null` 还在读；`"failed"` 读砸了。 */
  const [proposals, setProposals] = useState<Proposals | "failed" | null>(null);
  // `now` 取一次就定住：相对时间读的那个「现在」在一次浏览里不该自己变。
  const now = useMemo(() => new Date(), []);

  /**
   * 全书的变更集与条目：红点、三个筛选、每轮那颗图标、只读卡的状态读的都是这一份。怎么数红点写在 `agent/awaiting.ts`
   * 头上。
   *
   * **每次摊开历史都重读一遍**：这一片摊开时才挂上、收起就卸掉，于是在当前那条对话里采纳 /
   * 放弃了一条，再摊开历史，那一行的数就跟着变。当前那一行照样挂——正在说的这条对话的提议
   * 虽然已经在页边摆着，可历史里这一行要是不挂，作者会以为它和别的行不一样、是全处理完了。
   *
   * 读不回来就一颗红点都不挂：不说「0」，也不猜；三个筛选按不下去（说一句为什么）；目录本身照常显示。
   */
  useEffect(() => {
    let alive = true;
    void Promise.all([listAllChangeSets(), listAllChangeItems()]).then(([sets, items]) => {
      if (!alive) return;
      setProposals(sets.ok && items.ok ? { sets: sets.value, items: items.value } : "failed");
    });
    return () => {
      alive = false;
    };
  }, [reload]);

  useEffect(() => {
    let alive = true;
    void loadThreadList().then((result) => {
      // 列表里每一条现在的标题记进这一页那一份（作者 11-18）：读到的不算换，不动；有一条正在问这一轮之后的标题就不记它（`threadTitles.ts` 头上）。
      if (result.kind === "ok") noteThreadTitles(result.threads);
      if (alive) setList(result);
    });
    return () => {
      alive = false;
    };
  }, [reload]);

  const loaded = proposals === null || proposals === "failed" ? null : proposals;
  const awaiting = useMemo(
    () =>
      loaded === null
        ? NO_AWAITING
        : awaitingByThread(loaded.sets, loaded.items, failedOf?.(loaded.items) ?? new Set()),
    // `failedOf` 每次渲染都是新的（它闭着作品）：进依赖表就是每渲染一次重数一遍，红点的数跟着作品变本来就该这样。
    [loaded, failedOf],
  );
  /*
    ~~`itemsById`（全书条目按 id，只读卡拿它认自己现在是什么状态）~~——只读那一片删掉之后
    没有人再按 id 取单条了（目录那几行读的是 `loaded` 算出来的红点与每轮那颗图标），2026-09-16 一并删。
  */

  // 两份都落定了才画目录：筛选、每轮那颗图标、红点都读后一份，先画一版再跳一版，按下的筛选会先放出全部再收回去。
  if (list === null || proposals === null) {
    return (
      <NotYet onBackToLive={onBackToLive}>
        <p className="text-[12px] leading-5 text-(color:--c-a0958a)">正在读协作历史…</p>
      </NotYet>
    );
  }
  if (list.kind === "unsupported") {
    // 「读不回来」不能画成「一条都没有」：作者看到的会是「我以前的对话全没了」。
    return (
      <NotYet onBackToLive={onBackToLive}>
        <Notice title="协作历史没能读回来">
          记录还在作品包里。重开这一页再试一次。
        </Notice>
      </NotYet>
    );
  }
  // ~~一条都没有就只画一句话~~——B8-3 起回到正在说的那一条靠目录里「当前」那一行（§13.2），只画一句话就回不去了。一条
  // 都没有照样画目录：「当前」那一行照补，那句话挂在列表顶上（`Directory` 里 `threads.length === 0` 那一处）。

  /*
    ~~点进了某一条就换成 `ReadOnlyThread`（只读）~~——作者 2026-09-16「去掉吧」。目录里点一行
    现在由 `onEnter` 往上交，上层钉上它、回到正在说的那一条；这一片自己不再有第二种样子。
  */

  /**
   * 删一整条（作者 10-07）：先问一句（`collabDelete.ts`）。EXP-BATCH15 单 35 起删了挪进「已删除」、在「协作对话管理」里找得回，话就是「删除这条对话？
   * 可以在「协作对话管理」里找回。」——~~说清会一起没的：几轮、几条提议、几条还没处理、有没有已经采纳进书里的；全书提议没读回来就不报数~~。数照旧在这里
   * 数、照旧递下去（不动调用点），那一句不读它。
   */
  const askDelete = (entry: ThreadSummary) => {
    setDeleteNote(null);
    const sets = loaded === null ? null : new Set(loaded.sets.filter((one) => one.threadId === entry.threadId).map((one) => one.id));
    const items = loaded === null || sets === null ? [] : loaded.items.filter((one) => sets.has(one.setId));
    setConfirming({
      threadId: entry.threadId,
      message:
        loaded === null
          ? deleteThreadMessageUncounted(entry.roundCount)
          : deleteThreadMessage(countItems(items, entry.roundCount)),
      itemIds: items.map((one) => one.id),
    });
  };
  const confirmDelete = async () => {
    const target = confirming;
    setConfirming(null);
    if (target === null) return;
    const outcome = await deleteThread(target.threadId);
    if (outcome.kind === "running" || outcome.kind === "failed") {
      setDeleteNote(outcome.message);
      return;
    }
    // 删成了（或者别处已经删了）：这一行先拿掉，再原地重读一遍目录和全书提议。
    setRemoved((held) => new Set([...held, target.threadId]));
    setReload((seen) => seen + 1);
    onThreadDeleted?.(target.threadId, target.itemIds);
  };
  const shownThreads = removed.size === 0 ? list.threads : list.threads.filter((one) => !removed.has(one.threadId));

  return (
    <>
    {confirming !== null && (
      <ConfirmDeleteDialog
        title="删除这条对话"
        message={confirming.message}
        onCancel={() => setConfirming(null)}
        onConfirm={() => void confirmDelete()}
      />
    )}
    <Directory
      threads={shownThreads}
      deletable={(entry) => entry.threadId !== runningThreadId}
      onDelete={askDelete}
      deleteNote={deleteNote}
      proposals={loaded}
      awaiting={awaiting}
      current={current}
      chatDisabled={chatDisabled}
      wholeBook={wholeBook}
      filter={filter}
      onFilter={onFilter}
      lookupChapterName={lookupChapterName}
      now={now}
      memory={directoryMemory}
      onMemory={onDirectoryMemory}
      onEnter={onEnter}
      enterBlocked={enterBlocked}
      onBackToLive={onBackToLive}
      newThread={newThread}
      onManage={onManage}
    />
    </>
  );
}

// ---------------------------------------------------------------------------
// 目录
// ---------------------------------------------------------------------------

const FILTERS: readonly { id: ThreadFilter; label: string; fill: string }[] = [
  { id: "pending", label: "待你处理", fill: "bg-(color:--c-8b5716) text-white" },
  { id: "adopted", label: "已采纳", fill: "bg-(color:--c-3f7a50) text-white" },
  { id: "discuss", label: "只讨论", fill: "bg-(color:--c-6f655c) text-white" },
];

function Directory({
  threads,
  proposals,
  awaiting,
  current,
  chatDisabled,
  wholeBook,
  filter,
  onFilter,
  lookupChapterName,
  now,
  memory,
  onMemory,
  onEnter,
  enterBlocked,
  onBackToLive,
  newThread,
  onManage,
  deletable,
  onDelete,
  deleteNote,
}: {
  threads: readonly ThreadSummary[];
  /** 这一行摆不摆删除 ×（正在跑一轮的那一条不摆）。还没落库的「当前」那一行一律不摆：后端还没有它，删不了。 */
  deletable: (entry: ThreadSummary) => boolean;
  onDelete: (entry: ThreadSummary) => void;
  /** 上一次删没删成（还在跑、连不上……）说的那句话；`null` = 没有。 */
  deleteNote: string | null;
  /** `null` = 没读回来：筛选按不下去，每轮那颗图标不画。 */
  proposals: Proposals | null;
  awaiting: ReadonlyMap<string, number>;
  current: CurrentThread | null;
  chatDisabled: boolean;
  wholeBook: boolean;
  filter: ThreadFilter | null;
  onFilter: (filter: ThreadFilter | null) => void;
  lookupChapterName: LookupChapterName;
  now: Date;
  /** 上一次离开目录时滚到哪儿（D60）；`null` = 本页还没进过。 */
  memory: DirectoryMemory | null;
  onMemory: (memory: DirectoryMemory) => void;
  /** 点一行进那条对话（不是「当前」那一条）。 */
  onEnter: (threadId: string) => void;
  /** 见 `CollabHistoryProps.enterBlocked`。 */
  enterBlocked: string | null;
  onBackToLive: () => void;
  newThread: { blocked: boolean; onNew: () => void };
  onManage?: () => void;
}) {
  // 这一页只能看（单子 order-fix-readonly-import）：删对话的 × 灰着、悬停说那一句。
  const deleteBlocked = useBookElsewhere() ? elsewhereStep("删除对话") : null;
  const scrollRef = useRef<HTMLDivElement>(null);
  /*
    ~~`rootRef`（贴顶那段拿它找当前章那一组）~~、~~`spacerRef`（当前章下面不够一屏时垫够）~~——B9-3 之后
    没有「当前章那一组」可贴，两个 ref 连同那块垫高一起删。
  */
  // 记下的位置不进下面那个 effect 的依赖：作者每滚一下它都变，跟着重跑就是把他往回拽。
  const memoryRef = useRef(memory);
  memoryRef.current = memory;
  const statuses = useMemo(
    () => (proposals === null ? null : statusesByThread(proposals.sets, proposals.items)),
    [proposals],
  );
  const marks = useMemo(
    () => (proposals === null ? new Map<string, MarkState[]>() : proposalRoundMarks(proposals)),
    [proposals],
  );
  const statusesOf = (threadId: string) => statuses?.get(threadId) ?? [];
  // 读砸了就不筛：拿一份空的状态去筛，「只讨论」会把每一条都收进来——那是在说假话。
  const active = statuses === null ? null : filter;
  /**
   * 正在说的那一条刚说上话、服务端的目录还没有它：照原型 D 补一行「当前」（`showNewRow`）——目录回到正在说的
   * 那一条靠的就是点「当前」那一行（§13.2），少了这一行就回不去了。按着筛选时不补，同原型 D。
   *
   * ~~一句都还没说（刚按过「＋ 新对话」、刚打开一章）的那一条也补，写成「当前无协作记录 · 0 轮」~~ ——
   * **作者 2026-09-17 点名去掉**：「这一个空对话就不应该出现。」⑤-3d 之后这一支**走不到**，而挡住它的
   * 是上游：一句都还没说的那条对话**还没建**（`current` 是 `null`）。
   *
   * **这里不另设一道「没有第一句就不补」。** 两道等价的闸门意味着把上游那道拆掉时这一片照样是对的，于是
   * 「开页又钉一条空的」这种回潮没有任何一条测试会红。补的这一行**照抄这一条现在的样子**（轮数、第一句），
   * 它是空的就画成空的——那正是回潮时该让人看见的样子。
   *
   * 那「钉上了、第一句还在飞」那一拍呢：走得到那一拍的两条路（输入框发出第一句、接续规则另起一条）都在
   * **同一拍里**把视图切回正在说的那一条（`CollabTab` 的 `onComposerSend` / `startNewThreadWith`），目录
   * 这一片当场卸掉，那一行没有机会画出来。守卫见「空对话 · 在列表上发第一句」。
   */
  const pendingRow =
    current !== null &&
    filter === null &&
    !threads.some((entry) => entry.threadId === current.threadId)
      ? {
          // `focus: null`：这一条还没落库，而 B9-3 之后对话本来就不属于哪一章——从前这里填的是光标所在那一章。
          threadId: current.threadId,
          focus: null,
          updatedAt: now.toISOString(),
          roundCount: current.roundCount,
          firstMessage: current.firstMessage,
        }
      : null;
  /*
    **正在回答、目录里还没有的那几条**（第一轮还没答完、还没进库；关掉了标签在后台接着答的，作者 11-16 定（丙））：照「当前」那一行补一行，写「正在回答」，排在最前（最近说过话的
    在前）。按着筛选时不补，同「当前」那一行。答完了目录重读（`CollabHistory` 那一层），它照服务端那一份画。
  */
  const answering = useAnsweringThreads();
  const answeringRows: ThreadSummary[] =
    filter !== null
      ? []
      : [...answering]
          .filter(([threadId]) => !threads.some((entry) => entry.threadId === threadId) && threadId !== pendingRow?.threadId)
          .map(([threadId, run]) => ({ threadId, focus: null, updatedAt: now.toISOString(), roundCount: run.roundCount, firstMessage: run.firstMessage }));
  const listed = [...answeringRows, ...threads, ...(pendingRow === null ? [] : [pendingRow])];
  const visible =
    active === null ? listed : threads.filter((entry) => inThreadFilter(active, statusesOf(entry.threadId)));
  /** 这一次是按哪一组条件排的：~~排法、当前章~~ B9-3 之后只剩筛选。变了才回到顶上，没变就回到上次的位置。 */
  const anchorKey = filter ?? "";

  /*
   * ~~按章时，把「当前章」那一组的组头滚到目录可视区的顶端（作者：「默认 scroll 到当前章为起始的位置」），当前章
   * 下面不够一屏就垫一块空白补够~~——B9-3：对话不再属于哪一章，目录只按时间排，没有「当前章那一组」可贴，整套
   * 贴顶和垫块一起删。按时间是从最近往下读的，停在顶上本来就是对的。
   *
   * 留下的是 D60 那一半：**再进目录回到上次的位置**（§13.2 那张表）——从正在说的那一条点「‹ 历史」、从只读那一条点
   * 「‹ 历史」都是；筛选变了才回到顶上。本页第一次进目录，停在顶上。
   *
   * B8-3 起目录自己一个滚动区（D66），抬头不随列表滚（D65）。
   */
  useLayoutEffect(() => {
    const pane = scrollRef.current;
    if (pane === null) return;
    const remembered = memoryRef.current;
    pane.scrollTop = remembered !== null && remembered.key === anchorKey ? remembered.top : 0;
    // 数据落定之后才挂这一格（见 `CollabHistory`），所以不跟着数据重跑——重跑就是把作者往回翻的那一下拽回去。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorKey]);

  /** 这一行是不是正在说的那一条。没有建起来的对话时（`current` 是 `null`）一行都不是。 */
  const isCurrent = (entry: ThreadSummary) => current !== null && entry.threadId === current.threadId;

  const open = (entry: ThreadSummary) => () => {
    // 标「当前」那一行就是正在说的那一条，直接把作者送回去（不用再钉一次）。
    if (isCurrent(entry)) {
      onBackToLive();
      return;
    }
    onEnter(entry.threadId);
  };

  const row = (entry: ThreadSummary, where?: string) => (
    <IndexRow
      key={entry.threadId}
      entry={entry}
      where={where}
      awaiting={awaiting.get(entry.threadId) ?? 0}
      marks={marks.get(entry.threadId) ?? []}
      when={relativeTime(entry.updatedAt, now)}
      answering={answering.has(entry.threadId)}
      blocked={isCurrent(entry) ? null : enterBlocked}
      onClick={open(entry)}
      // 正在回答的那一条不给删（删了那一轮还在后台写；答完再删）。
      onDelete={entry !== pendingRow && !answering.has(entry.threadId) && deletable(entry) ? () => onDelete(entry) : undefined}
      deleteBlocked={deleteBlocked}
    />
  );

  /*
   * 只按时间分组（B9-3）。次序照服务端给的那一份（`list_thread_summaries` 按 `updated_at DESC, rowid DESC`
   * 排好了），**这一层不再排第二遍**：两套口径迟早会分叉。
   */
  const groups = groupByTime(visible, now).map((group) => (
    <section key={group.bucket} role="group" aria-label={group.bucket} data-history-group="time">
      <GroupHeader title={group.bucket} count={group.threads.length} />
      <div className="flex flex-col gap-1.5 py-1.5">
        {group.threads.map((entry) =>
          /*
            钉在哪（第二行右边「第1章 入司 · 8 轮」，作者 11-15；~~第一行上面一小行~~）是「这条对话聊过哪一章」，不是归属，所以留着；空书里开的那一条写「全书」
            （2026-10-01；~~「整本书」~~，作者 11-15「「整本书」->「全书」」）。
            **认不出的那些不写**：从前它们会顶着「认不出钉在哪」，而 B9-3 之后「不属于任何章」是常态，不是认不出——那句话
            现在只会让作者以为出了错。还没落库的「当前」那一行也走这一支。
          */
          row(entry, entry.focus === null ? undefined : identify(entry, lookupChapterName).title),
        )}
      </div>
    </section>
  ));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/*
        抬头不随列表滚（D65，原型 D 的 `HistoryView`）。协作主页一行（作者 11-15，单子 order-tabs 5.1「「历史」标题直接删掉，上来就是标签筛选、管理、新对话在同一行。
        管理可以挨着新对话在右边，加个 icon」）：左边三个筛选，右边「管理」（带图标）挨着「＋ 新对话」。~~「历史」标题一行 + 下面一行筛选~~。窄了筛选自己折行，右边两颗不动。
      */}
      <header className="shrink-0 border-b border-(color:--c-e6ddd2) px-3 pb-2 pt-2.5">
        <div className="flex items-start gap-1.5">
          <div role="group" aria-label="筛选" className="flex min-w-0 flex-wrap gap-1.5">
            {FILTERS.map((item) => {
              const count =
                statuses === null
                  ? null
                  : threads.filter((entry) => inThreadFilter(item.id, statusesOf(entry.threadId))).length;
              const pressed = active === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={pressed}
                  disabled={statuses === null}
                  // 再按一次当前那个就是取消。
                  onClick={() => onFilter(pressed ? null : item.id)}
                  className={`rounded-full border px-2.5 py-0.5 text-[12px] transition disabled:cursor-default disabled:opacity-50 ${
                    pressed
                      ? `border-transparent ${item.fill}`
                      : "border-(color:--c-e3d9cc) bg-white text-(color:--c-75695f) hover:border-(color:--c-d1c2ae)"
                  }`}
                >
                  {item.label}
                  {/* 是 0 就不画数字，只留字（作者 11-14：「空对话时『待你处理 0 / 已采纳 0 / 只讨论 0』：0 时可以不显示数字」）；按钮照旧按得下。 */}
                  {count !== null && count > 0 && (
                    <span className={pressed ? "ml-1 opacity-80" : "ml-1 text-(color:--c-b3a89c)"}>{count}</span>
                  )}
                </button>
              );
            })}
          </div>
          {/*
            ~~这里原来有一组「按章 / 按时间」切换（`role="group" aria-label="排列方式"`）~~——B9-3 删掉，
            排法只剩按时间。守卫在 `collab-history.test.tsx`「目录只按时间排」那一条：它反过来断言这个开关不在。
          */}
          {/* 「协作对话管理」（单 35）：全部对话（显示中 / 已归档 / 已删除）都在那里，删掉的能撤回删除。摆在「＋ 新对话」左边，带一颗图标（作者 11-15）。 */}
          {onManage !== undefined && (
            <button
              type="button"
              // 读屏名「打开…」：~~「协作对话管理」~~ 以「协作」开头，读起来像侧栏上那条能折的「协作」标题条（`multi-thread.test.tsx` 守着那一条不许有）。
              aria-label="打开协作对话管理"
              title="协作对话管理：全部对话（显示中 / 已归档 / 已删除），删掉的在这里找回"
              onClick={onManage}
              className="ml-auto flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-(color:--c-75695f) transition hover:bg-(color:--c-efe7db)"
            >
              <Glyph name="settings" className="text-[12px]" />
              管理
            </button>
          )}
          <button
            type="button"
            disabled={newThread.blocked}
            onClick={newThread.onNew}
            className={`${onManage === undefined ? "ml-auto " : ""}shrink-0 rounded-lg px-2 py-1 text-[12px] font-medium text-(color:--c-8b5716) transition hover:bg-(color:--c-efe7db) disabled:cursor-default disabled:text-(color:--c-c4bab0) disabled:hover:bg-transparent`}
          >
            ＋ 新对话
          </button>
        </div>
        {statuses === null && (
          <p className="mt-1 text-[11px] leading-4 text-(color:--c-a0958a)">提议的状态没读回来，三个筛选暂时用不了。</p>
        )}
        {deleteNote !== null && (
          <p role="alert" data-delete-note="" className="mt-1.5 rounded-lg bg-(color:--c-f6ece6) px-2.5 py-1.5 text-[12px] leading-5 text-(color:--c-8a4b3c)">
            没有删：{deleteNote}
          </p>
        )}
      </header>
      <div
        ref={scrollRef}
        data-collab-scroll="index"
        onScroll={(event) => onMemory({ top: event.currentTarget.scrollTop, key: anchorKey })}
        // ~~底边垫 `--collab-pane-dock-space`（底栏压在协作栏上时）~~：输入框在协作栏最底下占自己那一截（作者 11-14 · A），不用再垫。
        className="min-h-0 flex-1 overflow-y-auto px-3"
      >
        <div>
          {threads.length === 0 && answeringRows.length === 0 && (
            <p className="pb-1 pt-3 text-[12px] leading-5 text-(color:--c-8d8277)">
              {/*
                停用时只说前一半（CONTROL 2026-09-17）：下面没有输入框，「在下面写下想问的」指的是一片空白。怎么才用得了
                由这一格顶上那张告示和「前往设置」说，这里不另编一个作者做不了的动作。
              */}
              {chatDisabled ? EMPTY_DIRECTORY_DISABLED : wholeBook ? EMPTY_DIRECTORY_WHOLE_BOOK : EMPTY_DIRECTORY}
            </p>
          )}
          {groups.length > 0 ? (
            groups
          ) : threads.length > 0 ? (
            <p className="py-6 text-center text-[12px] text-(color:--c-a0958a)">这一类还没有</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** 列表里一组的抬头（一个时间段）。滚动时贴在目录滚动区的顶上。 */
function GroupHeader({ title, count }: { title: string; count: number }) {
  // ~~`tag`~~：只为按章那一套的「当前章」标记而存在，随它一起删（B9-3）。
  return (
    <div className="sticky top-0 z-10 flex items-baseline gap-2 border-b border-(color:--c-ece5dc) bg-(color:--c-f7f4ef) px-1 py-1.5">
      <span className="min-w-0 truncate text-[12px] font-semibold text-(color:--c-766b60)">{title}</span>
      <span className="ml-auto shrink-0 text-[11px] text-(color:--c-b3a89c)">{count} 条</span>
    </div>
  );
}

/**
 * 协作主页里的一条（作者 11-15，单子 order-tabs 5.1「每条两行：第一行第一轮问的那句（一行截短）+ 右边时间；第二行小灰字「最新：最新一轮问的那句」（截短）+
 * 右边「钉在哪 · N 轮」」）。一张白底圆角卡（原型截图 3）。第一行时间左边照旧挂没处理的红点；第二行「钉在哪 · N 轮」左边照旧是提过东西的那几轮各一颗状态图标
 * （`RoundMarks`，作者 2026-10-19）——这两样原型上没画，留着、截图给作者定。
 * ~~第一句两行截短、上面一小行章名、「当前」（白底 + 描边）~~：作者 11-15「退出对话到历史列表的时候，就不应该有「当前」了」。
 * 作者 11-18（单子 order-ai-thread-title）：第一行改写 AI 起的标题（没有照旧第一句），第二行去掉「最新：」、只有 1 轮的也写（见函数里头）。
 */
function IndexRow({
  entry,
  where,
  awaiting,
  marks,
  when,
  answering,
  blocked,
  onClick,
  onDelete,
  deleteBlocked = null,
}: {
  entry: ThreadSummary;
  /** 钉在哪（`identify`）；认不出的不写。 */
  where?: string;
  awaiting: number;
  marks: readonly MarkState[];
  when: string | null;
  /** 这一条此刻正在回答（看得见的、看不见的、关掉了标签在后台答的都算，`answering.ts`）：时间那一格换成「正在回答」+ 转圈，答完变回时间。 */
  answering: boolean;
  /** 此刻点不进去时悬停说的那一句（`enterBlocked`）；点得进是 `null`。 */
  blocked: string | null;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  /**
   * 删这一整条（作者 10-07：「在最外部thread list中可以删除 thread，删除x在右上角，hover可见」）。× 是这一行的**兄弟**，不是孩子
   * （按钮套按钮 DOM 里不成立，同世界观页清单那一行）；不传就不摆。
   */
  onDelete?: () => void;
  /** 删不了时悬停那一句（这一页只能看）：× 照摆、灰着。 */
  deleteBlocked?: string | null;
}) {
  /*
    第一行（作者 11-18，单子 order-ai-thread-title fe 第 1 条）：AI 起的标题；没有（第一轮的还没回来、老对话从没起过）照旧第一轮作者的话。这一页里标题换了
    （`threadTitles.ts`，问回来的那一下）这一行当场跟着换，AI 真换了的那一下先糊后打字（`TitleText`）。
  */
  const { title, change } = useThreadTitle(entry.threadId, entry);
  const head = title ?? entry.firstMessage;
  const empty = head === null;
  /*
    第二行：最新一轮作者的话，**不带「最新：」**、只有 1 轮的也写（作者 11-18「最下面最新一轮仍然保留，但是前面不再带第XX轮：的前缀」；~~只有 `roundCount > 1` 才写~~）。
    和第一行一字不差时不写（还没有标题、只说过一轮：两行是同一句）。老后端没有这一格（`undefined`）不写。
  */
  const latest = entry.lastMessage !== undefined && entry.lastMessage !== null && entry.lastMessage !== head ? entry.lastMessage : null;
  const rounds = `${entry.roundCount} 轮`;
  /*
    外部对话（MCP 第一步 1b，设计 4.3 那张草图「[来自 Claude Code] 把第3章收一收…  14:03 · 进行中」）：第一行最前面一枚来源小签；后台推过来这条对话有一轮
    开着（`externalLive.ts`），时间那一格换成「进行中」。没处理的提议数照旧是右边那颗红点（`AwaitingBadge`），外面提了新的、推过来目录重读，那颗数跟着变。
  */
  const source = entry.source ?? null;
  const live = useExternalRoundLive(source === null ? null : entry.threadId) === true;
  return (
    <div className="group relative" data-thread-row={entry.threadId}>
    <button
      type="button"
      onClick={onClick}
      disabled={blocked !== null}
      title={blocked ?? undefined}
      // 右边留出 × 的位置：时间、「N 轮」不被它压住。点不进去时淡一档、不跟着悬停变边（同「＋ 新对话」按不下去那样）。
      className="block w-full rounded-lg border border-(color:--c-e6ddd2) bg-white py-2 pl-3 pr-8 text-left transition hover:border-(color:--c-d1c2ae) disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-(color:--c-e6ddd2)"
    >
      <span className="flex items-center gap-2">
        {source !== null && (
          <span
            data-thread-source=""
            className="shrink-0 rounded border border-(color:--c-e6ddd2) bg-(color:--c-faf6ef) px-1.5 text-[11px] leading-4 text-(color:--c-8b6a3c)"
          >
            {sourceLabel(source)}
          </span>
        )}
        <TitleText
          data-thread-first=""
          text={head ?? NO_FIRST_MESSAGE}
          change={change}
          className={`min-w-0 flex-1 truncate text-[13px] leading-5 ${empty ? "text-(color:--c-b3a89c)" : "text-(color:--c-3f3934)"}`}
        />
        <AwaitingBadge count={awaiting} />
        {answering ? (
          <span data-thread-answering="" className="inline-flex shrink-0 items-center gap-1 text-[11px] text-(color:--c-8b6a3c)">
            <Spinner />
            正在回答
          </span>
        ) : live ? (
          <span data-thread-external-live="" className="inline-flex shrink-0 items-center gap-1 text-[11px] text-(color:--c-8b6a3c)">
            <Spinner />
            进行中
          </span>
        ) : (
          when !== null && <span className="shrink-0 text-[11px] text-(color:--c-a0958a)">{when}</span>
        )}
      </span>
      <span className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-4 text-(color:--c-a0958a)">
        <span data-thread-latest="" className="min-w-0 flex-1 truncate">
          {latest}
        </span>
        {marks.length > 0 && <RoundMarks marks={marks} />}
        <span className="shrink-0">
          {where !== undefined && where !== "" && (
            <>
              <span data-thread-where="">{where}</span> ·{" "}
            </>
          )}
          {rounds}
        </span>
      </span>
    </button>
    {onDelete !== undefined && (
      <button
        type="button"
        aria-label="删除这条对话"
        title={deleteBlocked ?? "删除这条对话"}
        data-delete-thread=""
        disabled={deleteBlocked !== null}
        onClick={onDelete}
        className={DELETE_X_CLASS}
      >
        ×
      </button>
    )}
    </div>
  );
}
