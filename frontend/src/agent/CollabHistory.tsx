import { useEffect, useMemo, useState } from "react";
import { clockLabel } from "../history/versions";
import { listAllChangeItems, listAllChangeSets } from "../api/writes";
import { awaitingByThread } from "./awaiting";
import { CollabRound } from "./CollabRound";
import { Notice } from "./CollabThread";
import type { Round, StoredThread } from "./rounds";
import {
  loadStoredThread,
  loadThreadList,
  type ThreadList,
  type ThreadSummary,
} from "./transport";
import type {
  LookupBeatTitle,
  LookupCardLabel,
  LookupChapterName,
  LookupPlanNodeDescendantCount,
  LookupTimePointTitle,
} from "./toolSummary";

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
 * 守卫见 `collab-history.test.tsx`「只读那一片里没有任何可提交的输入」。
 */

export type CollabHistoryProps = {
  /**
   * 眼下那条活脉络的 id。目录里的同一条会被标成「当前」，点它是收起历史回到活
   * 的那一格，**不**走只读——同一条脉络当场有两份摊在眼前，作者分不清哪份是真的。
   *
   * 这一条是调度端定的，不是作者说的。
   */
  currentThreadId: string | null;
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
  /** 点「当前」那一条：收起历史，回到活的那一格。 */
  onBackToLive: () => void;
};

/** 一条脉络在目录里怎么称呼，以及能不能切过去。 */
type RowIdentity = {
  /** 作者看得见的那个名字。**任何情况下都不是空的**。 */
  title: string;
  /** 能切过去时是章 id；不能切时是 `null`。 */
  switchTo: string | null;
  /** 切不过去的原因。能切时是 `null`。 */
  blocked: string | null;
};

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
      title: "认不出钉在哪",
      switchTo: null,
      blocked: "这条脉络钉的不是某一章，没有可以切过去的地方。",
    };
  }
  const name = lookupChapterName(entry.chapterId);
  if (name === null) {
    return {
      title: "已删除的章",
      switchTo: null,
      blocked: "这一章已经不在作品里了，没有可以切过去的地方。记录还在，能读不能接着说。",
    };
  }
  return { title: name, switchTo: entry.chapterId, blocked: null };
}

/** 没有过任何一句话时，首句那一格写什么。别拿 `!` 把 `null` 断言掉。 */
const NO_FIRST_MESSAGE = "还没有说过话";

const NO_AWAITING: ReadonlyMap<string, number> = new Map();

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

export function CollabHistory({
  currentThreadId,
  nowTimeId,
  lookupChapterName,
  lookupTimePointTitle,
  lookupCardLabel,
  lookupBeatTitle,
  lookupPlanNodeDescendantCount,
  onContinue,
  onBackToLive,
}: CollabHistoryProps) {
  const [list, setList] = useState<ThreadList | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // `now` 取一次就定住：`clockLabel` 读的那个「今天」在一次浏览里不该自己变。
  const now = useMemo(() => new Date(), []);
  /**
   * 每一条对话还有几张没处理的提议卡。怎么数写在 `agent/awaiting.ts` 头上。
   *
   * **每次摊开历史都重读一遍**：这一片摊开时才挂上、收起就卸掉，于是在当前那条对话里采纳 /
   * 放弃了一条，再摊开历史，那一行的数就跟着变。当前那一行照样挂——正在说的这条对话的提议
   * 虽然已经在页边摆着，可历史里这一行要是不挂，作者会以为它和别的行不一样、是全处理完了。
   *
   * 读不回来就一颗红点都不挂：不说「0」，也不猜；目录本身照常显示。
   */
  const [awaiting, setAwaiting] = useState<ReadonlyMap<string, number>>(NO_AWAITING);
  useEffect(() => {
    let alive = true;
    void Promise.all([listAllChangeSets(), listAllChangeItems()]).then(([sets, items]) => {
      if (!alive || !sets.ok || !items.ok) return;
      setAwaiting(awaitingByThread(sets.value, items.value));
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

  if (list === null) {
    return <p className="text-[12px] leading-5 text-[#a0958a]">正在读协作历史…</p>;
  }
  if (list.kind === "unsupported") {
    // 「读不回来」不能画成「一条都没有」：作者看到的会是「我以前的对话全没了」。
    return (
      <Notice title="协作历史没能读回来">
        记录还在作品包里。重开这一页再试一次。
      </Notice>
    );
  }
  if (list.threads.length === 0) {
    return (
      <p className="text-[12px] leading-5 text-[#a0958a]">
        这本书还没有过协作记录。在下面写下想问的，第一条就从这一章开始。
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {list.threads.map((entry) => {
        const identity = identify(entry, lookupChapterName);
        const current = currentThreadId !== null && entry.threadId === currentThreadId;
        const open = openId === entry.threadId;
        return (
          <div
            key={entry.threadId}
            className="rounded-xl border border-[#e1d8ce] bg-white"
          >
            <button
              type="button"
              // 「当前」那一条不摊开只读，直接把作者送回活的那一格，所以它身上
              // 没有开合状态可言。
              aria-expanded={current ? undefined : open}
              onClick={() => {
                if (current) {
                  onBackToLive();
                  return;
                }
                setOpenId(open ? null : entry.threadId);
              }}
              className="w-full px-3 py-2.5 text-left transition hover:bg-[#faf7f2]"
            >
              <span className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[#3f4844]">
                  {identity.title}
                </span>
                {current && (
                  <span className="shrink-0 rounded-full bg-[#efe9e0] px-2 py-0.5 text-[11px] text-[#75695f]">
                    当前
                  </span>
                )}
                <AwaitingBadge count={awaiting.get(entry.threadId) ?? 0} />
              </span>
              <span className="mt-1 block truncate text-[12px] leading-5 text-[#81766d]">
                {entry.firstMessage ?? NO_FIRST_MESSAGE}
              </span>
              <span className="mt-0.5 block text-[11px] text-[#a0958a]">
                {entry.roundCount} 轮 · {clockLabel(entry.updatedAt, now)}
              </span>
            </button>
            {open && !current && (
              <ReadOnlyThread
                threadId={entry.threadId}
                awaitingCount={awaiting.get(entry.threadId) ?? 0}
                identity={identity}
                nowTimeId={nowTimeId}
                lookupChapterName={lookupChapterName}
                lookupTimePointTitle={lookupTimePointTitle}
                lookupCardLabel={lookupCardLabel}
                lookupBeatTitle={lookupBeatTitle}
                lookupPlanNodeDescendantCount={lookupPlanNodeDescendantCount}
                onContinue={onContinue}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * 摊开的那一条，**只读**。
 *
 * 自己去读 `GET /agent/threads/{id}`，走的是活脉络那条一模一样的路
 * （`loadStoredThread` → `parseStoredThread`）——历史与活脉络对同一份记录的理解
 * 必须是同一套，另写一份解析只是等着两边慢慢分岔。
 *
 * 这里没有 runtime、没有 probe、没有 `Composer`。见文件抬头。
 */
function ReadOnlyThread({
  threadId,
  identity,
  nowTimeId,
  lookupChapterName,
  lookupTimePointTitle,
  lookupCardLabel,
  lookupBeatTitle,
  lookupPlanNodeDescendantCount,
  onContinue,
  awaitingCount,
}: {
  threadId: string;
  /** 这一条还有几张没处理的提议卡；`0` 就不挂。 */
  awaitingCount: number;
  identity: RowIdentity;
  nowTimeId: string | null;
  lookupChapterName: LookupChapterName;
  lookupTimePointTitle: LookupTimePointTitle;
  lookupCardLabel: LookupCardLabel;
  lookupBeatTitle: LookupBeatTitle;
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount;
  onContinue: (chapterId: string, threadId: string) => void;
}) {
  const [stored, setStored] = useState<StoredThread | null>(null);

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
  const switchTo = identity.switchTo;

  return (
    <section
      aria-label="只读的协作记录"
      className="space-y-3 border-t border-[#efe9e0] px-3 py-3"
    >
      {/* 展开那一格的右上角也挂一颗——作者：「对话折叠和展开时右上角都有」。 */}
      {awaitingCount > 0 && (
        <div className="flex justify-end">
          <AwaitingBadge count={awaitingCount} />
        </div>
      )}
      {stored === null && (
        <p className="text-[12px] leading-5 text-[#a0958a]">正在读这条脉络…</p>
      )}
      {stored?.kind === "unreadable" && (
        <Notice title="协作记录读不动">{stored.message}</Notice>
      )}
      {stored?.kind === "unsupported" && (
        <Notice title="这条脉络没能读回来">
          记录还在作品包里。收起来再点开一次。
        </Notice>
      )}
      {(stored?.kind === "absent" || (stored?.kind === "ok" && rounds.length === 0)) && (
        <p className="text-[12px] leading-5 text-[#a0958a]">这条脉络还没有说过话。</p>
      )}
      {rounds.map((round, index) => (
        // 不传 `renderProposedItem`、不传 `onRetry`：只读那一片没有提议卡，也没有「重试」。
        <CollabRound
          key={round.id}
          round={round}
          ordinal={index + 1}
          nowTimeId={nowTimeId}
          lookups={{
            lookupChapterName,
            lookupTimePointTitle,
            lookupCardLabel,
            lookupBeatTitle,
            lookupPlanNodeDescendantCount,
          }}
        />
      ))}
      {switchTo === null ? (
        <>
          <button
            type="button"
            disabled
            className="rounded-lg border border-[#e5ded5] bg-[#f7f4ef] px-3 py-1.5 text-[12px] text-[#b3aaa1]"
          >
            接着这条说
          </button>
          <p className="text-[12px] leading-5 text-[#a0958a]">{identity.blocked}</p>
        </>
      ) : (
        <button
          type="button"
          onClick={() => onContinue(switchTo, threadId)}
          className="rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
        >
          接着这条说
        </button>
      )}
    </section>
  );
}
