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
  groupByChapter,
  groupByTime,
  inThreadFilter,
  railResultLine,
  relativeTime,
  roundOutcome,
  statusesByThread,
  type RoundOutcomeState,
  type ThreadFilter,
} from "./collabOutcome";
import { CollabRound, roundSteps, type RoundLookups } from "./CollabRound";
import { Notice } from "./CollabThread";
import { JumpRail, useRoundJumps, type RailRound } from "./JumpRail";
import { ReadOnlyProposal } from "./ReadOnlyProposal";
import type { Round, StoredThread } from "./rounds";
import { toolDisplayName } from "./toolNames";
import {
  toolSummary,
  type LookupBeatTitle,
  type LookupCardLabel,
  type LookupChapterName,
  type LookupPlanNodeDescendantCount,
  type LookupTimePointTitle,
} from "./toolSummary";
import {
  loadStoredThread,
  loadThreadList,
  type ThreadList,
  type ThreadSummary,
} from "./transport";

/**
 * 协作历史 —— 整本书的协作脉络在一处摊开。
 *
 * 作者原话：「这个历史是整个作品内部全局可见的，所有章节的协作脉络都能看到，
 * 类似 Chatbot 的历史记录。」裁决是**两件事**：点开一条，就在协作这一格**原地
 * 只读**摊开；想接着说，另有一个明确动作把作者**切到那一章**去，切过去才是可写
 * 的活脉络。
 *
 * 2026-09-12 作者又定了一句（「一章可有多条，手动开新的」）：同一章可以有好几行；那个
 * 明确动作从「切换到该章继续对话」改成「**接着这条说**」——切到那一章，**并且接着的
 * 就是这一条**，不是那一章最新那条。
 *
 * 2026-09-14 作者看完原型 D 定的样子（B5，`design.md` §6；D20–D24、D28、D29）：
 *
 * - **目录**是原型 C 的卷宗：顶上「按章 / 按时间」切换和三个筛选（待你处理 / 已采纳 / 只讨论），两种排法下都在。
 *   按章：章按书里的先后，组头贴着滚；打开时当前章那一组的组头贴在可视区顶端，前面的章还在上面、往回翻得到；钉在
 *   已删除的章上的、认不出钉在哪的各成一组排在最后。按时间：今天 / 昨天 / 更早，每行上面一小行写在哪一章。
 * - **点进那一条**（D20）：目录换成那一条的只读视图——顶上「‹ 返回历史 · 章名 · 只读」，中间一轮一轮和活对话同一张卡
 *   （`CollabRound`），右边同一条导航条，底下「返回当前」「接着这条说」。~~在目录那一行底下原地摊开~~——摊开的那一格
 *   放不下导航条。
 * - 排法与筛选的 state 在 `CollabTab`（看正在说的那一条时这一格整个卸掉，那两样得活过去）。B8-3 起点进哪一条、目录滚
 *   到哪儿也由外面管（D60、D66）：「目录 / 一条」是协作那一格（`CollabPane`）的视图，不再是这一格自己的开合。
 *
 * ---
 *
 * **为什么只读是另一个组件，而不是给 `CollabThread` 加一个 `readOnly`。**
 *
 * 开关式的只读，安全靠的是「每一处会写的地方都记得看这个开关」。`CollabThread`
 * 里会写的不止输入框那一个：它挂着 `useAgUiRuntime` 的 runtime、开着
 * `probeModel`、还收 `pendingAsk`——那一条根本不经过输入框，是别处拟好直接
 * `send` 的。一个 `readOnly` 要同时挡住这四处，漏掉任何一处都是「界面上看不见输
 * 入框，但这条历史照样被写了一轮进去」，而且只在别人加第五处的那一天才发作。
 *
 * 这里换成**结构上就没有发送这回事**：这个文件不 import `Composer`，不建
 * runtime，不 probe，不认 `pendingAsk`。要让它能发送，得先在这里写出发送来——
 * 那是一次显眼的改动，不是一次漏看。复用的只有 `CollabRound`：一轮长什么样，历史
 * 里和活脉络里本来就该是同一张卡。
 *
 * 提议卡同理（D21）：只读这一片画的是 `ReadOnlyProposal`，不是 `ChangeListPanel` 加开关；这里也不 import 撤回。
 *
 * 守卫见 `collab-history.test.tsx`「只读那一片里没有任何可提交的输入」「只读那两份文件的 import」。
 */

/** 按章还是按时间排。 */
export type HistoryGroupBy = "chapter" | "time";

export type CollabHistoryProps = {
  /**
   * 眼下那条活脉络的 id。目录里的同一条会被标成「当前」，点它是收起历史回到活
   * 的那一格，**不**走只读——同一条脉络当场有两份摊在眼前，作者分不清哪份是真的。
   *
   * 这一条是调度端定的，不是作者说的。
   */
  currentThreadId: string | null;
  /** 光标所在的那一章。按章排时这一组标「当前章」，打开历史时它的组头贴在可视区顶端。 */
  currentChapterId: string | null;
  /** 书里各章的先后（章 id）。按章排就照它排；不在里面的章算「已删除的章」。 */
  chapterOrder: readonly string[];
  groupBy: HistoryGroupBy;
  onGroupBy: (groupBy: HistoryGroupBy) => void;
  /** 三个筛选里按下的那一个；`null` = 都没按。 */
  filter: ThreadFilter | null;
  onFilter: (filter: ThreadFilter | null) => void;
  /**
   * 已经确认还活着的时间点 id；「初始」是 `null`。一路传到 `CollabRound`，摘要句拿它
   * 把模型写的 `at: "now"` 换成一个作者读得懂的时刻（见 `toolSummary`）。
   *
   * **这里传的是「现在的此刻」，不是那一轮发生时的此刻**——库里存的是模型原样吐出
   * 的 `"now"` 那串字，那一刻是什么没有人记下来。所以一条很旧的脉络里，这句话说的
   * 是「今天的此刻」。已知的偏差，认了：另外两条路更差——原样印 `now` 是句天书，
   * 一律当没有此刻则会把每一条历史都说成「初始」。
   */
  nowTimeId: string | null;
  lookupChapterName: LookupChapterName;
  lookupTimePointTitle: LookupTimePointTitle;
  lookupCardLabel: LookupCardLabel;
  lookupBeatTitle: LookupBeatTitle;
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount;
  /**
   * 「接着这条说」：切到那一章，并且让**这一条**成为正在说的那条。调用方负责走现有的
   * 换章路径、钉上这一条、收起这一片。
   */
  onContinue: (chapterId: string, threadId: string) => void;
  /** 点「当前」那一条、或只读那一条底下的「返回当前」：回到正在说的那一条。 */
  onBackToLive: () => void;
  /** 点进了哪一条（只读）；`null` = 在目录上（B8-3，D60）。 */
  openId: string | null;
  /** 目录里点了一条（不是「当前」那一条）。 */
  onOpen: (threadId: string) => void;
  /** 只读那一条左上角「‹ 历史」：回到目录。 */
  onBack: () => void;
  /** 目录抬头上那颗「＋ 新对话」（原型 D；D68）。 */
  newThread: { blocked: boolean; onNew: () => void };
  /** 目录上一次滚到哪儿；`null` = 本页还没进过目录（D60：再进目录回到这里）。 */
  directoryMemory: DirectoryMemory | null;
  onDirectoryMemory: (memory: DirectoryMemory) => void;
};

/** 目录记下的位置：滚到哪儿，以及当时是按哪一组条件（排法、筛选、当前章）排的。条件变了就不算数，重新贴顶。 */
export type DirectoryMemory = { readonly top: number; readonly key: string };

/** 一条脉络在目录里怎么称呼，以及能不能切过去。 */
type RowIdentity = {
  /** 作者看得见的那个名字。**任何情况下都不是空的**。 */
  title: string;
  /** 能切过去时是章 id；不能切时是 `null`。 */
  switchTo: string | null;
  /** 切不过去的原因。能切时是 `null`。 */
  blocked: string | null;
};

const DELETED_CHAPTER = "已删除的章";
const UNKNOWN_FOCUS = "认不出钉在哪";

/**
 * 这条脉络钉在哪一章、还在不在。
 *
 * **章被删掉的那条脉络照样列出来**，写明「已删除的章」。悄悄滤掉的话，作者只会
 * 看见自己谈过的一段对话凭空少了一条，而少的那条恰恰是他最可能来找的——他记得
 * 谈过，只是那一章后来删了。
 */
function identify(entry: ThreadSummary, lookupChapterName: LookupChapterName): RowIdentity {
  if (entry.chapterId === null) {
    return {
      title: UNKNOWN_FOCUS,
      switchTo: null,
      blocked: "这条脉络钉的不是某一章，没有可以切过去的地方。",
    };
  }
  const name = lookupChapterName(entry.chapterId);
  if (name === null) {
    return {
      title: DELETED_CHAPTER,
      switchTo: null,
      blocked: "这一章已经不在作品里了，没有可以切过去的地方。记录还在，能读不能接着说。",
    };
  }
  return { title: name, switchTo: entry.chapterId, blocked: null };
}

/**
 * 没有过任何一句话时，首句那一格写什么。别拿 `!` 把 `null` 断言掉。
 *
 * ~~「还没有说过话」~~——D29：和空对话那一句同一件事一个说法，写「当前无协作记录」。
 */
const NO_FIRST_MESSAGE = "当前无协作记录";

const NO_AWAITING: ReadonlyMap<string, number> = new Map();

/** 全书的变更集与条目。红点、筛选、每轮小方块、只读卡读的都是这一份。 */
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
    <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[#c24d3c] px-1 text-[11px] font-medium tabular-nums leading-none text-white">
      {count}
      <span className="sr-only"> 条提议没处理</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// 每轮小方块
// ---------------------------------------------------------------------------

type MarkState = Exclude<RoundOutcomeState, "none">;

/** 小方块的实色，和导航条、提议卡上说同一件事的颜色同一族（原型 C 的 `DOT`）。 */
const MARK_COLOR: Readonly<Record<MarkState, string>> = {
  pending: "bg-[#d08a2c]",
  adopted: "bg-[#5d9a6c]",
  reverted: "bg-[#c4b8aa]",
  partial: "bg-[#b59a3c]",
  rejected: "bg-[#c4b8aa]",
  notAdopted: "bg-[#c4b8aa]",
  unknown: "bg-[#e6ded3]",
};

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
 * 也不在，作者就困在这里——所以另给一颗「返回当前」，同只读那一条底栏上那一颗。
 */
function NotYet({ children, onBackToLive }: { children: ReactNode; onBackToLive: () => void }) {
  return (
    <Body>
      {children}
      <button
        type="button"
        onClick={onBackToLive}
        className="mt-3 rounded-lg px-2.5 py-1.5 text-[12px] text-[#8b5716] ring-1 ring-[#e6d8c2] transition hover:bg-white"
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
  currentThreadId,
  currentChapterId,
  chapterOrder,
  groupBy,
  onGroupBy,
  filter,
  onFilter,
  nowTimeId,
  lookupChapterName,
  lookupTimePointTitle,
  lookupCardLabel,
  lookupBeatTitle,
  lookupPlanNodeDescendantCount,
  onContinue,
  onBackToLive,
  openId,
  onOpen,
  onBack,
  newThread,
  directoryMemory,
  onDirectoryMemory,
}: CollabHistoryProps) {
  const [list, setList] = useState<ThreadList | null>(null);
  /** `null` 还在读；`"failed"` 读砸了。 */
  const [proposals, setProposals] = useState<Proposals | "failed" | null>(null);
  // `now` 取一次就定住：相对时间读的那个「现在」在一次浏览里不该自己变。
  const now = useMemo(() => new Date(), []);

  /**
   * 全书的变更集与条目：红点、三个筛选、每轮小方块、只读卡的状态读的都是这一份。怎么数红点写在 `agent/awaiting.ts`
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
  }, []);

  useEffect(() => {
    let alive = true;
    void loadThreadList().then((result) => {
      if (alive) setList(result);
    });
    return () => {
      alive = false;
    };
  }, []);

  const loaded = proposals === null || proposals === "failed" ? null : proposals;
  const awaiting = useMemo(
    () => (loaded === null ? NO_AWAITING : awaitingByThread(loaded.sets, loaded.items)),
    [loaded],
  );
  const itemsById = useMemo(
    () => (loaded === null ? null : new Map(loaded.items.map((item) => [item.id, item]))),
    [loaded],
  );

  // 两份都落定了才画目录：筛选、小方块、红点都读后一份，先画一版再跳一版，按下的筛选会先放出全部再收回去。
  if (list === null || proposals === null) {
    return (
      <NotYet onBackToLive={onBackToLive}>
        <p className="text-[12px] leading-5 text-[#a0958a]">正在读协作历史…</p>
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

  // 「当前」那一条走不到这里：目录那一行点下去就是 `onBackToLive`，不会记成 `openId`（只守那一道，不在这里再挡一次——
  // 两道等价的闸门，拆掉哪一道测试都不红）。
  const opened = openId === null ? null : (list.threads.find((entry) => entry.threadId === openId) ?? null);
  if (opened !== null) {
    return (
      <ReadOnlyThread
        key={opened.threadId}
        threadId={opened.threadId}
        firstMessage={opened.firstMessage}
        identity={identify(opened, lookupChapterName)}
        awaitingCount={awaiting.get(opened.threadId) ?? 0}
        items={itemsById}
        nowTimeId={nowTimeId}
        lookups={{
          lookupChapterName,
          lookupTimePointTitle,
          lookupCardLabel,
          lookupBeatTitle,
          lookupPlanNodeDescendantCount,
        }}
        onBack={onBack}
        onBackToLive={onBackToLive}
        onContinue={onContinue}
      />
    );
  }

  return (
    <Directory
      threads={list.threads}
      proposals={loaded}
      awaiting={awaiting}
      currentThreadId={currentThreadId}
      currentChapterId={currentChapterId}
      chapterOrder={chapterOrder}
      groupBy={groupBy}
      onGroupBy={onGroupBy}
      filter={filter}
      onFilter={onFilter}
      lookupChapterName={lookupChapterName}
      now={now}
      memory={directoryMemory}
      onMemory={onDirectoryMemory}
      onOpen={onOpen}
      onBackToLive={onBackToLive}
      newThread={newThread}
    />
  );
}

// ---------------------------------------------------------------------------
// 目录
// ---------------------------------------------------------------------------

const FILTERS: readonly { id: ThreadFilter; label: string; fill: string }[] = [
  { id: "pending", label: "待你处理", fill: "bg-[#8b5716] text-white" },
  { id: "adopted", label: "已采纳", fill: "bg-[#3f7a50] text-white" },
  { id: "discuss", label: "只讨论", fill: "bg-[#6f655c] text-white" },
];

function Directory({
  threads,
  proposals,
  awaiting,
  currentThreadId,
  currentChapterId,
  chapterOrder,
  groupBy,
  onGroupBy,
  filter,
  onFilter,
  lookupChapterName,
  now,
  memory,
  onMemory,
  onOpen,
  onBackToLive,
  newThread,
}: {
  threads: readonly ThreadSummary[];
  /** `null` = 没读回来：筛选按不下去，小方块不画。 */
  proposals: Proposals | null;
  awaiting: ReadonlyMap<string, number>;
  currentThreadId: string | null;
  currentChapterId: string | null;
  chapterOrder: readonly string[];
  groupBy: HistoryGroupBy;
  onGroupBy: (groupBy: HistoryGroupBy) => void;
  filter: ThreadFilter | null;
  onFilter: (filter: ThreadFilter | null) => void;
  lookupChapterName: LookupChapterName;
  now: Date;
  /** 上一次离开目录时滚到哪儿（D60）；`null` = 本页还没进过。 */
  memory: DirectoryMemory | null;
  onMemory: (memory: DirectoryMemory) => void;
  /** 点进一条（不是「当前」那一条）。 */
  onOpen: (threadId: string) => void;
  onBackToLive: () => void;
  newThread: { blocked: boolean; onNew: () => void };
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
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
  /*
   * 正在说的那一条一句都还没说（刚按过「＋ 新对话」、刚打开一章）：服务端的目录里没有它。照原型 D 补一行「当前」
   * （`showNewRow`）——目录回到正在说的那一条靠的就是点「当前」那一行（§13.2），少了这一行就回不去了。按着筛选时不补，
   * 同原型 D。
   */
  const listed =
    currentThreadId === null || filter !== null || threads.some((entry) => entry.threadId === currentThreadId)
      ? threads
      : [
          ...threads,
          { threadId: currentThreadId, chapterId: currentChapterId, updatedAt: now.toISOString(), roundCount: 0, firstMessage: null },
        ];
  const visible =
    active === null ? listed : threads.filter((entry) => inThreadFilter(active, statusesOf(entry.threadId)));
  /** 这一次是按哪一组条件排的：排法、筛选、当前章。变了才重新贴顶，没变就回到上次的位置。 */
  const anchorKey = `${groupBy} ${filter ?? ""} ${currentChapterId ?? ""}`;

  /*
   * 按章时，把「当前章」那一组的组头滚到目录可视区的顶端（作者：「默认 scroll 到当前章为起始的位置」）；前面的章还在
   * 上面，往回翻得到。按时间（从最近往下读）、或者当前章这一组不在（这一章没有对话、被筛掉了）：停在顶上。
   *
   * B8-3 起目录自己一个滚动区（D66），抬头不随列表滚（D65）。**再进目录回到上次的位置**（D60，§13.2 那张表）：从正在说的
   * 那一条点「‹ 历史」、从只读那一条点「‹ 历史」都是；排法、筛选、当前章变了才重新贴顶。本页第一次进目录，照旧贴顶。
   *
   * 当前章往往排在书的后面，它下面的内容不够一屏的话，目录根本滚不到让它贴顶——所以底下垫一块空白，高度刚好补够。
   * 内容在哪儿结束**量滚动区里每一块的下沿**，不拿 `scrollHeight` 算：内容不满一屏时 `scrollHeight` 就等于可视高度，
   * 减出来的「还差多少」偏小，垫块就垫不够（原型 D 的第一版正是这样，当前章停在屏幕中间）。
   */
  useLayoutEffect(() => {
    const root = rootRef.current;
    const spacer = spacerRef.current;
    const pane = scrollRef.current;
    if (root === null || spacer === null || pane === null) return;
    spacer.style.height = "0px";
    const remembered = memoryRef.current;
    const saved = remembered !== null && remembered.key === anchorKey ? remembered.top : null;
    // 都换算成「离滚动区内容顶端多远」。
    const origin = pane.getBoundingClientRect().top - pane.scrollTop;
    const group =
      groupBy === "chapter" && currentChapterId !== null
        ? ([...root.querySelectorAll<HTMLElement>("[data-chapter-group]")].find(
            (element) => element.dataset.chapterGroup === currentChapterId,
          ) ?? null)
        : null;
    if (group !== null) {
      const top = group.getBoundingClientRect().top - origin;
      const contentEnd = Math.max(
        ...[...pane.children].map((child) => child.getBoundingClientRect().bottom - origin),
      );
      // 要能滚到 `top`，内容总高得至少是 `top + 可视高`。
      spacer.style.height = `${Math.max(0, Math.ceil(top + pane.clientHeight - contentEnd))}px`;
      pane.scrollTop = saved ?? top;
      return;
    }
    pane.scrollTop = saved ?? 0;
    // 数据落定之后才挂这一格（见 `CollabHistory`），所以不跟着数据重跑——重跑就是把作者往回翻的那一下拽回去。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorKey]);

  const open = (entry: ThreadSummary) => () => {
    // 「当前」那一条不进只读，直接把作者送回正在说的那一条。
    if (currentThreadId !== null && entry.threadId === currentThreadId) {
      onBackToLive();
      return;
    }
    onOpen(entry.threadId);
  };

  const row = (entry: ThreadSummary, kicker?: string) => (
    <IndexRow
      key={entry.threadId}
      entry={entry}
      kicker={kicker}
      current={currentThreadId !== null && entry.threadId === currentThreadId}
      awaiting={awaiting.get(entry.threadId) ?? 0}
      marks={marks.get(entry.threadId) ?? []}
      when={relativeTime(entry.updatedAt, now)}
      onClick={open(entry)}
    />
  );

  const groups =
    groupBy === "chapter"
      ? groupByChapter(visible, chapterOrder).map((group) => {
          const title =
            group.kind === "chapter"
              ? (lookupChapterName(group.chapterId) ?? DELETED_CHAPTER)
              : group.kind === "deleted"
                ? DELETED_CHAPTER
                : UNKNOWN_FOCUS;
          return (
            <section
              key={group.kind === "chapter" ? group.chapterId : group.kind}
              role="group"
              aria-label={title}
              data-chapter-group={group.kind === "chapter" ? group.chapterId : undefined}
              data-history-group={group.kind}
            >
              <GroupHeader
                title={title}
                tag={group.kind === "chapter" && group.chapterId === currentChapterId ? "当前章" : undefined}
                count={group.threads.length}
              />
              <div className="py-1">{group.threads.map((entry) => row(entry))}</div>
            </section>
          );
        })
      : groupByTime(visible, now).map((group) => (
          <section key={group.bucket} role="group" aria-label={group.bucket} data-history-group="time">
            <GroupHeader title={group.bucket} count={group.threads.length} />
            <div className="py-1">
              {group.threads.map((entry) => row(entry, identify(entry, lookupChapterName).title))}
            </div>
          </section>
        ));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 抬头不随列表滚（D65，原型 D 的 `HistoryView`）：排法、「＋ 新对话」、三个筛选一直在顶上。 */}
      <header className="shrink-0 border-b border-[#e6ddd2] px-3 pb-2.5 pt-2.5">
        <div className="flex items-center gap-2">
          <h2 className="text-[14px] font-semibold text-[#3f4844]">历史</h2>
          <div role="group" aria-label="排列方式" className="inline-flex items-center gap-0.5 rounded-lg bg-[#f0ece6] p-0.5">
            {(["chapter", "time"] as const).map((one) => (
              <button
                key={one}
                type="button"
                aria-pressed={groupBy === one}
                onClick={() => onGroupBy(one)}
                className={`grid h-6 min-w-7 place-items-center rounded-md px-2 text-[12px] font-medium transition ${
                  groupBy === one ? "bg-white text-[#172c2a] shadow-sm" : "text-[#887e74] hover:text-[#384540]"
                }`}
              >
                {one === "chapter" ? "按章" : "按时间"}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={newThread.blocked}
            onClick={newThread.onNew}
            className="ml-auto shrink-0 rounded-lg px-2 py-1 text-[12px] text-[#8b5716] transition hover:bg-[#efe7db] disabled:cursor-default disabled:text-[#c4bab0] disabled:hover:bg-transparent"
          >
            ＋ 新对话
          </button>
        </div>
        <div role="group" aria-label="筛选" className="mt-2 flex flex-wrap gap-1.5">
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
                    : "border-[#e3d9cc] bg-white text-[#75695f] hover:border-[#d1c2ae]"
                }`}
              >
                {item.label}
                {count !== null && <span className={pressed ? "ml-1 opacity-80" : "ml-1 text-[#b3a89c]"}>{count}</span>}
              </button>
            );
          })}
        </div>
        {statuses === null && (
          <p className="mt-1 text-[11px] leading-4 text-[#a0958a]">提议的状态没读回来，三个筛选暂时用不了。</p>
        )}
      </header>
      <div
        ref={scrollRef}
        data-collab-scroll="index"
        onScroll={(event) => onMemory({ top: event.currentTarget.scrollTop, key: anchorKey })}
        className="min-h-0 flex-1 overflow-y-auto px-3"
      >
        <div ref={rootRef}>
          {threads.length === 0 && (
            <p className="pb-1 pt-3 text-[12px] leading-5 text-[#a0958a]">
              这本书还没有过协作记录。在下面写下想问的，第一条就从这一章开始。
            </p>
          )}
          {groups.length > 0 ? (
            groups
          ) : threads.length > 0 ? (
            <p className="py-6 text-center text-[12px] text-[#a0958a]">这一类还没有</p>
          ) : null}
        </div>
        <div ref={spacerRef} aria-hidden="true" />
      </div>
    </div>
  );
}

/** 列表里一组的抬头（一章，或者一个时间段）。滚动时贴在目录滚动区的顶上。 */
function GroupHeader({ title, tag, count }: { title: string; tag?: string; count: number }) {
  return (
    <div className="sticky top-0 z-10 flex items-baseline gap-2 border-b border-[#ece5dc] bg-[#f7f4ef] px-1 py-1.5">
      <span className="min-w-0 truncate text-[12px] font-semibold text-[#766b60]">{title}</span>
      {tag !== undefined && <span className="shrink-0 text-[11px] text-[#b07a2e]">{tag}</span>}
      <span className="ml-auto shrink-0 text-[11px] text-[#b3a89c]">{count} 条</span>
    </div>
  );
}

/**
 * 目录里的一行：（按时间时）在哪一章、作者这条对话的第一句话、「当前」、红点；一行小字「N 轮」+ 提过东西的那几轮
 * 各一个小方块 + 相对时间。
 */
function IndexRow({
  entry,
  kicker,
  current,
  awaiting,
  marks,
  when,
  onClick,
}: {
  entry: ThreadSummary;
  kicker?: string;
  current: boolean;
  awaiting: number;
  marks: readonly MarkState[];
  when: string | null;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  const empty = entry.firstMessage === null;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current ? "true" : undefined}
      className={`block w-full rounded-lg px-2.5 py-2 text-left transition ${
        current ? "bg-white ring-1 ring-[#e6d8c2]" : "hover:bg-white/70"
      }`}
    >
      {kicker !== undefined && <span className="mb-0.5 block truncate text-[11px] text-[#a0958a]">{kicker}</span>}
      <span className="flex items-start gap-2">
        <span
          className={`line-clamp-2 min-w-0 flex-1 break-words text-[13px] leading-5 ${
            empty ? "text-[#b3a89c]" : "text-[#3f3934]"
          }`}
        >
          {entry.firstMessage ?? NO_FIRST_MESSAGE}
        </span>
        {current && <span className="mt-0.5 shrink-0 text-[11px] text-[#b07a2e]">当前</span>}
        <AwaitingBadge count={awaiting} />
      </span>
      <span className="mt-1 flex items-center gap-1.5 text-[11px] text-[#a0958a]">
        <span>{entry.roundCount} 轮</span>
        {marks.length > 0 && (
          <span aria-hidden="true" data-round-marks className="flex items-center gap-[3px]">
            {marks.map((state, index) => (
              <span key={index} data-mark={state} className={`h-[7px] w-[7px] rounded-[2px] ${MARK_COLOR[state]}`} />
            ))}
          </span>
        )}
        {when !== null && <span className="ml-auto shrink-0">{when}</span>}
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// 只读那一条
// ---------------------------------------------------------------------------

function parseArgs(args: string): unknown {
  try {
    return JSON.parse(args);
  } catch {
    return null;
  }
}

/**
 * 点进来的那一条，**只读**。
 *
 * 自己去读 `GET /agent/threads/{id}`，走的是活脉络那条一模一样的路
 * （`loadStoredThread` → `parseStoredThread`）——历史与活脉络对同一份记录的理解
 * 必须是同一套，另写一份解析只是等着两边慢慢分岔。
 *
 * 这里没有 runtime、没有 probe、没有 `Composer`，提议卡是 `ReadOnlyProposal`。见文件抬头。导航条是活对话那一条
 * （`JumpRail` + `useRoundJumps`，BRIEF「D · 快速跳转导航条」第 6 条）；失败不记进库里，所以这里没有偏红的那一根。
 */
function ReadOnlyThread({
  threadId,
  firstMessage,
  identity,
  awaitingCount,
  items,
  nowTimeId,
  lookups,
  onBack,
  onBackToLive,
  onContinue,
}: {
  threadId: string;
  /** 这一条的第一句（抬头大字）；一句都没有是 `null`。 */
  firstMessage: string | null;
  identity: RowIdentity;
  /** 这一条还有几张没处理的提议卡；`0` 就不挂。 */
  awaitingCount: number;
  /** 全书清单按 id；`null` = 没读回来（卡上说一句，导航条的结果行不猜状态）。 */
  items: ReadonlyMap<string, ChangeItemView> | null;
  nowTimeId: string | null;
  lookups: RoundLookups;
  onBack: () => void;
  onBackToLive: () => void;
  onContinue: (chapterId: string, threadId: string) => void;
}) {
  const [stored, setStored] = useState<StoredThread | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const landed = useRef(false);
  /** 小卡上点「过程 · N 步」：跳过去并切到「过程」。同 `CollabThread` 那一处。 */
  const [processRequest, setProcessRequest] = useState<{ index: number; token: number } | null>(null);

  useEffect(() => {
    let alive = true;
    void loadStoredThread(threadId).then((result) => {
      if (alive) setStored(result);
    });
    return () => {
      alive = false;
    };
  }, [threadId]);

  const rounds: readonly Round[] = stored?.kind === "ok" ? stored.rounds : [];

  // 原型 D：打开一条就停在最底下（最新的那一轮，`body.scrollTop = body.scrollHeight`）。轮次读回来之后落一次；之后是
  // 作者自己的事（B8-3，§13.2 那张表）。~~从目录深处点进来时把这一片的抬头拉到顶上~~：抬头不随内容滚了，不用拉。
  useLayoutEffect(() => {
    if (landed.current || rounds.length === 0) return;
    const pane = scrollRef.current;
    if (pane === null) return;
    landed.current = true;
    pane.scrollTop = pane.scrollHeight;
  }, [rounds.length]);

  const switchTo = identity.switchTo;
  const railShown = rounds.length >= 2;
  const proposedIds = rounds.map((round) =>
    round.tools.flatMap((tool) => (tool.proposedItemId === null ? [] : [tool.proposedItemId])),
  );
  const railRounds: RailRound[] = rounds.map((round, index) => {
    const outcome = roundOutcome(proposedIds[index], (itemId) => items?.get(itemId)?.status);
    return {
      ordinal: index + 1,
      createdAt: round.createdAt,
      question: round.question,
      result: railResultLine(outcome, false),
      steps: roundSteps(round).length,
      pending: outcome.pending > 0,
      failed: false,
    };
  });
  const jumps = useRoundJumps(listRef, railShown);
  /** 每一条提议卡抬头那一行：提出它的那一次调用的人话摘要，认不出来就是工具名（同「过程」里那一步）。 */
  const summaries = new Map<string, string>();
  for (const round of rounds) {
    for (const tool of round.tools) {
      if (tool.proposedItemId === null) continue;
      summaries.set(
        tool.proposedItemId,
        toolSummary(
          tool.name,
          parseArgs(tool.args),
          lookups.lookupChapterName,
          lookups.lookupTimePointTitle,
          lookups.lookupCardLabel,
          lookups.lookupBeatTitle,
          lookups.lookupPlanNodeDescendantCount,
          nowTimeId,
        ) ?? toolDisplayName(tool.name),
      );
    }
  }

  return (
    <section aria-label="只读的协作记录" className="flex min-h-0 flex-1 flex-col">
      {/* 抬头不随内容滚（原型 D 的 `ThreadHeader`）：「‹ 历史」回到目录，章名、第一句、「只读」。 */}
      <header className="flex shrink-0 items-center gap-1.5 border-b border-[#e6ddd2] px-2 py-1.5">
        <button
          type="button"
          onClick={onBack}
          className="flex shrink-0 items-center gap-0.5 rounded-lg px-2 py-1.5 text-[12px] text-[#75695f] transition hover:bg-[#ede6dc]"
        >
          <span aria-hidden="true" className="text-[14px] leading-none">
            ‹
          </span>
          历史
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[11px] text-[#a0958a]">{identity.title}</div>
          <div className="truncate text-[13px] font-medium text-[#3f4844]">{firstMessage ?? NO_FIRST_MESSAGE}</div>
        </div>
        <span className="shrink-0 rounded-full bg-[#ece5da] px-2 py-0.5 text-[11px] text-[#8c8176]">只读</span>
        {/* 点进来那一格的右上角也挂一颗——作者：「对话折叠和展开时右上角都有」。 */}
        <AwaitingBadge count={awaitingCount} />
      </header>
      <div ref={scrollRef} data-collab-scroll="thread" className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-4 pt-3">
        {stored === null && <p className="text-[12px] leading-5 text-[#a0958a]">正在读这条脉络…</p>}
        {stored?.kind === "unreadable" && <Notice title="协作记录读不动">{stored.message}</Notice>}
        {stored?.kind === "unsupported" && (
          <Notice title="这条脉络没能读回来">记录还在作品包里。回到目录再点开一次。</Notice>
        )}
        {(stored?.kind === "absent" || (stored?.kind === "ok" && rounds.length === 0)) && (
          <p className="text-[13px] leading-5 text-[#a0958a]">{NO_FIRST_MESSAGE}</p>
        )}
        {rounds.length > 0 && (
          <div className="flex items-start gap-1">
            <div ref={listRef} className="min-w-0 flex-1 space-y-3">
              {rounds.map((round, index) => (
                // 不传 `onRetry`：只读那一片没有「重试」。提议卡画的是只读那一张，没有按钮。
                <CollabRound
                  key={round.id}
                  round={round}
                  ordinal={index + 1}
                  nowTimeId={nowTimeId}
                  lookups={lookups}
                  renderProposedItem={(itemId) => (
                    <ReadOnlyProposal
                      item={items?.get(itemId) ?? null}
                      summary={summaries.get(itemId) ?? "提议"}
                    />
                  )}
                  processRequest={processRequest?.index === index ? processRequest.token : null}
                />
              ))}
            </div>
            {railShown && (
              // 同正在说的那一条（`CollabThread`）：单独一栏、sticky 在这一片自己的滚动区里（D66）；在它上面按指针、按键
              // 不算「自己在滚」。
              <div data-jump-rail className="sticky top-0 shrink-0 self-start" style={{ height: jumps.railHeight }}>
                <JumpRail
                  rounds={railRounds}
                  current={jumps.current}
                  onJump={(index, { process }) => {
                    if (process) setProcessRequest((was) => ({ index, token: (was?.token ?? 0) + 1 }));
                    jumps.jump(index);
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>
      {/* 底栏不随内容滚（原型 D 的 `ReadOnlyBar`）：回到正在说的那一条，或者接着这条说。 */}
      <div className="shrink-0 border-t border-[#e6ddd2] bg-[#f1ebe2] px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[12px] text-[#8c8176]">历史记录 · 只读</span>
          <button
            type="button"
            onClick={onBackToLive}
            className="shrink-0 text-[12px] text-[#75695f] underline-offset-2 transition hover:underline"
          >
            返回当前
          </button>
          {switchTo === null ? (
            <button
              type="button"
              disabled
              className="shrink-0 rounded-lg border border-[#e5ded5] bg-[#f7f4ef] px-3 py-1 text-[12px] text-[#b3aaa1]"
            >
              接着这条说
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onContinue(switchTo, threadId)}
              className="shrink-0 rounded-lg bg-[#8b5716] px-3 py-1 text-[12px] font-medium text-white transition hover:bg-[#744711]"
            >
              接着这条说
            </button>
          )}
        </div>
        {switchTo === null && <p className="mt-1 text-[12px] leading-5 text-[#a0958a]">{identity.blocked}</p>}
      </div>
    </section>
  );
}
