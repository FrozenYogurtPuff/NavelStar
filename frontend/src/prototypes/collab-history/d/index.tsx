import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Plus } from "../../../ui";
import { BUCKETS } from "../a/index";
import {
  ChapterIndexList,
  FilterChips,
  GroupHeader,
  IndexRow,
  inFilter,
  NEW_THREAD,
  ReadOnlyBar,
  ThreadHeader,
  ThreadMeta,
  type Filter,
} from "../c/index";
import type { Decisions } from "../c/card";
import { PrototypeFrame } from "../frame";
import {
  chapterName,
  OUTCOME_LABEL,
  PROTO_CURRENT_CHAPTER_ID,
  PROTO_LONG_THREAD_ID,
  PROTO_THREADS,
  roundOutcome,
  threadById,
  timeBucket,
  useProposalStates,
  type ProtoThread,
} from "../fixture";
import { JumpRail, type RailRound } from "./rail";
import { CombinedRound } from "./round";

/**
 * 方向 D · 合体（作者 2026-09-14 看完 A/B/C 后定，BRIEF「D · 合体」）。
 *
 * 平时停在当前这一条：一轮一张卡，旧的在上、新的在下（对话的读法），打开时停在最底下。左上角
 * 「‹ 卷宗」进历史：C 的卷宗索引，顶上多一个「按章 / 按时间」切换；三个筛选两种视图下都在。按章
 * 打开时，列表滚到「当前章」那一组的组头贴在顶端，前面的章还在上方，往回翻得到。点历史里的一条是
 * 只读的，底下「接着这条说」。
 *
 * 对话区右边一条快速跳转导航条（BRIEF「D · 快速跳转导航条」，见 `rail.tsx`）。默认打开的是那条约 18
 * 轮的长脉络（`PROTO_LONG_THREAD_ID`），导航条在它上面才有意思。
 */
export default function DirectionD() {
  return (
    <PrototypeFrame direction="d">
      <CombinedPane />
    </PrototypeFrame>
  );
}

type View = { kind: "index" } | { kind: "thread"; id: string };
type GroupBy = "chapter" | "time";

function CombinedPane() {
  const [currentId, setCurrentId] = useState(PROTO_LONG_THREAD_ID);
  const [view, setView] = useState<View>({ kind: "thread", id: PROTO_LONG_THREAD_ID });
  const [filter, setFilter] = useState<Filter | null>(null);
  // 历史用哪种排法，进出历史都记着：作者切到按时间，回来再进还是按时间。
  const [groupBy, setGroupBy] = useState<GroupBy>("chapter");
  const decisions = useProposalStates();

  const startNew = () => {
    setCurrentId(NEW_THREAD);
    setView({ kind: "thread", id: NEW_THREAD });
  };

  return (
    <div className="absolute inset-0 flex flex-col">
      {view.kind === "index" ? (
        <HistoryView
          currentId={currentId}
          filter={filter}
          groupBy={groupBy}
          decisions={decisions}
          onFilter={setFilter}
          onGroupBy={setGroupBy}
          onOpen={(id) => setView({ kind: "thread", id })}
          onNew={startNew}
        />
      ) : (
        <ThreadPane
          key={view.id}
          threadId={view.id}
          currentId={currentId}
          decisions={decisions}
          onBack={() => setView({ kind: "index" })}
          onContinue={() => setCurrentId(view.id)}
          onReturn={() => setView({ kind: "thread", id: currentId })}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 一条：A 的读法，C 的卡，右边一条快速跳转
// ---------------------------------------------------------------------------

/** 小卡上那一行结果。 */
function resultLine(
  proposals: number,
  pending: number,
  stateLabel: string,
  failed: boolean,
): string {
  if (failed) return "无响应";
  if (proposals === 0) return "只讨论";
  return `提议 ${proposals} 处 · ${pending > 0 ? `${pending} 待处理` : stateLabel}`;
}

/** 跳过去之后卡片顶端离可视区顶端留多少：贴死了卡片的阴影被切掉一截，看着像没对齐。 */
const LANDING_MARGIN = 10;
/** 闪一下多久。 */
const FLASH_MS = 900;

function ThreadPane({
  threadId,
  currentId,
  decisions,
  onBack,
  onContinue,
  onReturn,
}: {
  threadId: string;
  currentId: string;
  decisions: Decisions;
  onBack: () => void;
  onContinue: () => void;
  onReturn: () => void;
}) {
  const thread = threadId === NEW_THREAD ? null : threadById(threadId);
  const readOnly = threadId !== currentId;
  const bodyRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(-1);
  const [flash, setFlash] = useState<number | null>(null);
  const [processRequest, setProcessRequest] = useState<{ index: number; token: number } | null>(null);
  /** 下面那个 effect 里的量法，跳转落地之后也要亲自量一次（见 `jump`）。 */
  const measureRef = useRef<(() => void) | null>(null);
  /**
   * 最近一次跳转要落到的地方。最后几轮下面内容不够一屏，卡片滚不到顶，视口顶端占着的是更早的一轮——
   * 可作者点的是这一根，「当前」得是它（BRIEF：「也就是点横线跳过去落下的那一轮」）。落稳之后作者自己
   * 一滚走，就回到按视口顶端量。
   */
  const landingRef = useRef<{ index: number; scrollTop: number; landed: boolean } | null>(null);
  const rounds = thread?.rounds ?? [];

  // 对话的读法：打开一条就停在最底下（最新的那一轮），同 A。
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body !== null) body.scrollTop = body.scrollHeight;
  }, [threadId]);

  /*
   * 「当前」是哪一轮：卡片占着视口顶端的那一轮（导航条只高亮这一根，作者 2026-09-14）。跟着真实的
   * `scroll` 事件量，内容长高长矮（切页签、展开全文）由 `ResizeObserver` 补一次。直接量，不攒到下一帧：
   * 窗口不在前台时 `requestAnimationFrame` 不来，攒着就一直不更新（平滑滚动在那种时候停住，是同一个
   * 原因）。一次量十几个矩形，不贵。
   */
  useEffect(() => {
    const body = bodyRef.current;
    const list = listRef.current;
    if (body === null) return;
    landingRef.current = null;
    const measure = () => {
      const top = body.getBoundingClientRect().top;
      let first = -1;
      for (const element of body.querySelectorAll<HTMLElement>("[data-round-index]")) {
        // 按先后排着：第一张底边还在视口顶端以下的，就是占着顶端的那一张。
        if (element.getBoundingClientRect().bottom > top + 1) {
          first = Number(element.dataset.roundIndex);
          break;
        }
      }
      const landing = landingRef.current;
      if (landing !== null) {
        if (Math.abs(body.scrollTop - landing.scrollTop) <= 2) {
          landing.landed = true;
          first = landing.index;
        } else if (landing.landed) {
          landingRef.current = null;
        }
      }
      setCurrent(first);
    };
    measureRef.current = measure;
    measure();
    body.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    if (list !== null) observer.observe(list);
    return () => {
      body.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [threadId]);

  /*
   * 跳到第 `index` 轮：卡片顶端对齐可视区顶端（留一点边），平滑地滚过去，落下之后闪一下底色。
   *
   * 平滑滚动靠逐帧推进，窗口不在前台时那几帧不来、滚动停在半路（C 那边实测过）——所以过一会儿看一眼，
   * 没到就直接写到位。排在最后的几轮下面内容不够一屏，滚不到让它贴顶，就停在最底下，不另垫空白：
   * 对话区底下空出一大块，比落点差一点更怪。
   */
  const jump = (index: number, options: { process: boolean }) => {
    const body = bodyRef.current;
    if (body === null) return;
    const element = body.querySelector<HTMLElement>(`[data-round-index="${index}"]`);
    if (element === null) return;
    if (options.process) setProcessRequest({ index, token: Date.now() });
    const target = Math.max(
      0,
      element.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - LANDING_MARGIN,
    );
    const landing = {
      index,
      scrollTop: Math.min(target, body.scrollHeight - body.clientHeight),
      landed: false,
    };
    landingRef.current = landing;
    body.scrollTo({ top: target, behavior: "smooth" });
    // 落地之后亲自量一次「当前」：`scroll` 事件跟着页面的渲染节拍走，窗口不在前台时它不来，横线就
    // 一直停在跳之前那一轮上。落点按真落下的位置记：切到「过程」页签会让内容变高变矮，先前算的够不着。
    window.setTimeout(() => {
      const reachable = Math.min(target, body.scrollHeight - body.clientHeight);
      if (Math.abs(body.scrollTop - reachable) > 2) body.scrollTop = target;
      if (landingRef.current === landing) {
        landingRef.current = { index, scrollTop: body.scrollTop, landed: true };
      }
      measureRef.current?.();
    }, 450);
    setFlash(index);
    window.setTimeout(() => setFlash((held) => (held === index ? null : held)), FLASH_MS);
  };

  const railRounds: RailRound[] = rounds.map((entry, index) => {
    const outcome = roundOutcome(entry.round, decisions.stateOf);
    const pending = outcome.proposals.filter((item) => decisions.stateOf(item) === "pending").length;
    return {
      ordinal: index + 1,
      createdAt: entry.createdAt,
      question: entry.round.question,
      result: resultLine(outcome.proposals.length, pending, OUTCOME_LABEL[outcome.state], entry.failure !== null),
      steps: entry.round.segments.filter((segment) => segment.kind !== "text").length,
      pending: pending > 0,
      failed: entry.failure !== null,
    };
  });

  return (
    <>
      <ThreadHeader thread={thread} readOnly={readOnly} onBack={onBack} />
      <div className="relative flex min-h-0 flex-1">
        <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-3">
          {rounds.length === 0 ? (
            <p className="pt-16 text-center text-[13px] text-[#a0958a]">当前无协作记录</p>
          ) : (
            <div ref={listRef} className="space-y-3">
              {rounds.map((entry, index) => (
                <div key={entry.round.id} data-round-index={index}>
                  <CombinedRound
                    entry={entry}
                    ordinal={index + 1}
                    decisions={decisions}
                    readOnly={readOnly}
                    flashing={flash === index}
                    processToken={processRequest?.index === index ? processRequest.token : null}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
        {/* 少于 2 轮不显示轨道（第 2 条）。 */}
        {railRounds.length >= 2 && (
          <JumpRail rounds={railRounds} current={current} onJump={jump} />
        )}
      </div>
      {readOnly && <ReadOnlyBar onReturn={onReturn} onContinue={onContinue} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// 历史：C 的卷宗 + 按章 / 按时间
// ---------------------------------------------------------------------------

function HistoryView({
  currentId,
  filter,
  groupBy,
  decisions,
  onFilter,
  onGroupBy,
  onOpen,
  onNew,
}: {
  currentId: string;
  filter: Filter | null;
  groupBy: GroupBy;
  decisions: Decisions;
  onFilter: (filter: Filter | null) => void;
  onGroupBy: (groupBy: GroupBy) => void;
  onOpen: (threadId: string) => void;
  onNew: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  const visible = PROTO_THREADS.filter(
    (thread) => filter === null || inFilter(thread, filter, decisions.stateOf),
  );
  const showNewRow = currentId === NEW_THREAD && filter === null;
  const currentChapterId = threadById(currentId)?.chapterId ?? PROTO_CURRENT_CHAPTER_ID;

  /*
   * 按章打开时，把「当前章」那一组的组头滚到列表可视区的顶端（作者：「默认 scroll 到当前章为起始的
   * 位置」）。
   *
   * 当前章往往排在书的后面，它下面的内容不够一屏的话，列表根本滚不到让它贴顶——所以底下垫一块空白，
   * 高度刚好补够「从这一组到列表末尾」和一屏之间的差。前面的章还在上方，往回翻得到。垫块只在按章时
   * 有；按时间是从最近往下读，不需要。
   *
   * 进历史、切到按章、换筛选时各做一次；作者自己往上翻之后不会被拽回来。
   *
   * 内容在哪儿结束**量垫块自己的位置**，不拿 `scrollHeight` 算：内容不满一屏时 `scrollHeight` 就等于
   * 列表自己的高度，拿它减出来的「这一组往下还有多少」偏大，垫块就垫不够——第一版正是这样，差半个
   * 像素滚不动，当前章停在屏幕中间。
   */
  useLayoutEffect(() => {
    const list = listRef.current;
    const spacer = spacerRef.current;
    if (list === null || spacer === null) return;
    spacer.style.height = "0px";
    if (groupBy !== "chapter") return;
    const group = list.querySelector<HTMLElement>(`[data-chapter-group="${currentChapterId}"]`);
    if (group === null) return;
    // 都换算成「离列表内容顶端多远」。
    const origin = list.getBoundingClientRect().top - list.scrollTop;
    const top = group.getBoundingClientRect().top - origin;
    const contentEnd = spacer.getBoundingClientRect().top - origin;
    const paddingBottom = Number.parseFloat(getComputedStyle(list).paddingBottom) || 0;
    // 要能滚到 `top`，内容总高得至少是 `top + 可视高`。
    spacer.style.height = `${Math.max(0, Math.ceil(top + list.clientHeight - contentEnd - paddingBottom))}px`;
    list.scrollTop = top;
  }, [groupBy, filter, currentChapterId]);

  return (
    <>
      <header className="shrink-0 border-b border-[#e6ddd2] px-3 pb-2.5 pt-3">
        <div className="flex items-center gap-2">
          <h2 className="font-serif text-[16px] font-semibold text-[#2f3a37]">卷宗</h2>
          <nav aria-label="排列方式" className="flex items-center gap-0.5 rounded-lg bg-[#f0ece6] p-0.5">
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
          </nav>
          <button
            type="button"
            onClick={onNew}
            className="ml-auto flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-[#8b5716] transition hover:bg-[#efe7db]"
          >
            <Plus className="text-[15px]" />
            新对话
          </button>
        </div>
        <FilterChips filter={filter} decisions={decisions} onFilter={onFilter} />
      </header>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto pb-6">
        {groupBy === "chapter" ? (
          <ChapterIndexList
            threads={visible}
            currentId={currentId}
            decisions={decisions}
            showNewRow={showNewRow}
            onOpen={onOpen}
          />
        ) : (
          <TimeIndexList
            threads={visible}
            currentId={currentId}
            decisions={decisions}
            showNewRow={showNewRow}
            onOpen={onOpen}
          />
        )}
        <div ref={spacerRef} aria-hidden="true" />
      </div>
    </>
  );
}

/**
 * 按时间：A 的分组（今天 / 昨天 / 更早），行和组头用 C 的。不按章分组了，所以每行标题上面补一小行
 * 「在哪一章」。
 */
function TimeIndexList({
  threads,
  currentId,
  decisions,
  showNewRow,
  onOpen,
}: {
  threads: readonly ProtoThread[];
  currentId: string;
  decisions: Decisions;
  showNewRow: boolean;
  onOpen: (threadId: string) => void;
}) {
  const groups = BUCKETS.map((bucket) => ({
    bucket,
    threads: threads.filter((thread) => timeBucket(thread.summary.updatedAt) === bucket),
  })).filter((group) => group.threads.length > 0 || (showNewRow && group.bucket === "今天"));
  if (groups.length === 0) {
    return <p className="pt-12 text-center text-[12px] text-[#a0958a]">这一类还没有</p>;
  }
  return (
    <>
      {groups.map((group) => (
        <section key={group.bucket}>
          <GroupHeader title={group.bucket} count={group.threads.length} />
          <div className="px-1.5 py-1">
            {showNewRow && group.bucket === "今天" && (
              <IndexRow
                title="新对话"
                kicker={chapterName(PROTO_CURRENT_CHAPTER_ID)}
                empty
                current
                meta={<span>刚刚</span>}
                onClick={() => onOpen(NEW_THREAD)}
              />
            )}
            {group.threads.map((thread) => (
              <IndexRow
                key={thread.summary.threadId}
                kicker={chapterName(thread.chapterId)}
                title={thread.summary.firstMessage ?? "当前无协作记录"}
                empty={thread.summary.firstMessage === null}
                current={thread.summary.threadId === currentId}
                meta={<ThreadMeta thread={thread} decisions={decisions} />}
                onClick={() => onOpen(thread.summary.threadId)}
              />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
