import { useState, type ReactNode } from "react";
import { work } from "../../../fixture";
import { Plus } from "../../../ui";
import { PrototypeFrame } from "../frame";
import {
  chapterName,
  OUTCOME_LABEL,
  PROTO_CURRENT_CHAPTER_ID,
  PROTO_CURRENT_THREAD_ID,
  PROTO_THREADS,
  relativeTime,
  threadById,
  useProposalStates,
  type ProtoThread,
} from "../fixture";
import { DossierCard, DOT, Pill, toneOf, type Decisions, type Tone } from "./card";

/**
 * 方向 C · 卷宗（参照 Perplexity 的来源引用、Notion AI / Linear 的活动摘要）。
 *
 * 两层：**卷宗**（全书的协作按章归档，章是分组头，下挂这一章的各条；顶上三个筛选：待你处理 /
 * 已采纳 / 只讨论）和**一条**（这一条的每一轮收成一张结果卡，最新的在上）。平时停在当前这一条；
 * 左上角「‹ 卷宗」回到索引。点别的一条是只读的，底下一条「接着这条说」。
 *
 * **索引的零件单独导出**（筛选、按章的列表、分组头、每一行、一条的抬头、只读条）：方向 D（合体）
 * 的历史就是这份索引再加一个「按章 / 按时间」切换，是 import 过去拼的，不是另抄一份。
 */
export default function DirectionC() {
  return (
    <PrototypeFrame direction="c">
      <DossierPane />
    </PrototypeFrame>
  );
}

/** 「＋ 新对话」开出来、还没说话的那一条。原型里只活在本地。 */
export const NEW_THREAD = "__new__";

export type Filter = "pending" | "adopted" | "discuss";

const FILTERS: readonly { id: Filter; label: string; tone: Tone }[] = [
  { id: "pending", label: "待你处理", tone: "pending" },
  { id: "adopted", label: "已采纳", tone: "adopted" },
  { id: "discuss", label: "只讨论", tone: "none" },
];

/**
 * 一条脉络算不算落在某个筛选里：它有**任何一轮**是那个样子。已采纳把部分采纳也算进去（里面有采纳的
 * 那几条）；只讨论不算失败的那一轮。
 */
export function inFilter(thread: ProtoThread, filter: Filter, stateOf: Decisions["stateOf"]): boolean {
  return thread.rounds.some((entry) => {
    const tone = toneOf(entry, stateOf);
    if (filter === "pending") return tone === "pending";
    if (filter === "adopted") return tone === "adopted" || tone === "partial";
    return tone === "none";
  });
}

/** 一条脉络在索引上报哪一个结果：有待处理的先报待处理，其次是最近一轮的样子。 */
function headlineOf(thread: ProtoThread, stateOf: Decisions["stateOf"]): Tone | null {
  const tones = thread.rounds.map((entry) => toneOf(entry, stateOf));
  if (tones.length === 0) return null;
  if (tones.includes("pending")) return "pending";
  const decided = tones.filter((tone) => tone !== "failed" && tone !== "none");
  return decided.length > 0 ? decided[decided.length - 1] : tones[tones.length - 1];
}

const TONE_LABEL: Readonly<Record<Tone, string>> = { ...OUTCOME_LABEL, failed: "无响应" };

/** 筛选钮按下去的实底，和 `TONE` 的配色同一族，只是更实一点。 */
const TONE_FILL: Readonly<Record<Tone, string>> = {
  pending: "bg-[#8b5716] text-white",
  adopted: "bg-[#3f7a50] text-white",
  rejected: "bg-[#8f8378] text-white",
  partial: "bg-[#8a7431] text-white",
  none: "bg-[#6f655c] text-white",
  failed: "bg-[#9c4c4c] text-white",
};

type View = { kind: "index" } | { kind: "thread"; id: string };

function DossierPane() {
  const [currentId, setCurrentId] = useState(PROTO_CURRENT_THREAD_ID);
  const [view, setView] = useState<View>({ kind: "thread", id: PROTO_CURRENT_THREAD_ID });
  const [filter, setFilter] = useState<Filter | null>(null);
  const decisions = useProposalStates();

  const startNew = () => {
    setCurrentId(NEW_THREAD);
    setView({ kind: "thread", id: NEW_THREAD });
  };

  return (
    <div className="absolute inset-0 flex flex-col">
      {view.kind === "index" ? (
        <IndexView
          currentId={currentId}
          filter={filter}
          decisions={decisions}
          onFilter={setFilter}
          onOpen={(id) => setView({ kind: "thread", id })}
          onNew={startNew}
        />
      ) : (
        <ThreadView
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
// 卷宗的零件
// ---------------------------------------------------------------------------

/** 顶上那三个筛选。再按一次当前那个就是取消。 */
export function FilterChips({
  filter,
  decisions,
  onFilter,
}: {
  filter: Filter | null;
  decisions: Decisions;
  onFilter: (filter: Filter | null) => void;
}) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="筛选">
      {FILTERS.map((item) => {
        const count = PROTO_THREADS.filter((thread) =>
          inFilter(thread, item.id, decisions.stateOf),
        ).length;
        const active = filter === item.id;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={active}
            onClick={() => onFilter(active ? null : item.id)}
            className={`rounded-full border px-2.5 py-0.5 text-[12px] transition ${
              active
                ? `border-transparent ${TONE_FILL[item.tone]}`
                : "border-[#e3d9cc] bg-white text-[#75695f] hover:border-[#d1c2ae]"
            }`}
          >
            {item.label}
            <span className={active ? "ml-1 opacity-80" : "ml-1 text-[#b3a89c]"}>{count}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 列表里一组的抬头（一章，或者一个时间段）。滚动时贴在列表顶上。 */
export function GroupHeader({
  title,
  tag,
  count,
}: {
  title: string;
  tag?: string;
  count: number;
}) {
  return (
    <div className="sticky top-0 z-10 flex items-baseline gap-2 border-b border-[#ece5dc] bg-[#f7f4ef]/95 px-3 py-1.5 backdrop-blur-sm">
      <span className="min-w-0 truncate text-[12px] font-semibold text-[#766b60]">{title}</span>
      {tag !== undefined && <span className="shrink-0 text-[11px] text-[#b07a2e]">{tag}</span>}
      <span className="ml-auto shrink-0 text-[11px] text-[#b3a89c]">{count} 条</span>
    </div>
  );
}

export function ThreadMeta({ thread, decisions }: { thread: ProtoThread; decisions: Decisions }) {
  const tones = thread.rounds.map((entry) => toneOf(entry, decisions.stateOf));
  const headline = headlineOf(thread, decisions.stateOf);
  return (
    <>
      {tones.length > 0 && (
        <span aria-hidden="true" className="flex items-center gap-[3px]">
          {tones.map((tone, index) => (
            <span key={index} className={`h-[7px] w-[7px] rounded-[2px] ${DOT[tone]}`} />
          ))}
        </span>
      )}
      <span>{tones.length} 轮</span>
      {headline !== null && <Pill tone={headline}>{TONE_LABEL[headline]}</Pill>}
      <span className="ml-auto shrink-0">{relativeTime(thread.summary.updatedAt)}</span>
    </>
  );
}

/** 索引里的一行。`kicker` 是标题上面那一小行（按时间排的时候写这条在哪一章）。 */
export function IndexRow({
  title,
  kicker,
  empty,
  current,
  meta,
  onClick,
}: {
  title: string;
  kicker?: string;
  empty: boolean;
  current: boolean;
  meta: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current ? "true" : undefined}
      className={`w-full rounded-lg px-2.5 py-2 text-left transition ${
        current ? "bg-white ring-1 ring-[#e6d8c2]" : "hover:bg-white/70"
      }`}
    >
      {kicker !== undefined && <div className="mb-0.5 truncate text-[11px] text-[#a0958a]">{kicker}</div>}
      <div className="flex items-start gap-2">
        <span
          className={`min-w-0 flex-1 break-words text-[13px] leading-5 ${
            empty ? "text-[#b3a89c]" : "text-[#3f3934]"
          } line-clamp-2`}
        >
          {title}
        </span>
        {current && <span className="mt-0.5 shrink-0 text-[11px] text-[#b07a2e]">当前</span>}
      </div>
      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#a0958a]">{meta}</div>
    </button>
  );
}

/**
 * 按章归档的列表：章按书里的先后排，不按最近——卷宗是翻着找的，不是刷着看的。每一组带
 * `data-chapter-group`（章 id），D 靠它把「当前章」那一组滚到列表顶上。
 *
 * `showNewRow`：当前是一条还没说话的新对话时，在当前章那一组的最上面挂一行「新对话」。
 */
export function ChapterIndexList({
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
  const groups = work.chapters
    .map((chapter) => ({
      id: chapter.id,
      threads: threads.filter((thread) => thread.chapterId === chapter.id),
    }))
    .filter(
      (group) => group.threads.length > 0 || (showNewRow && group.id === PROTO_CURRENT_CHAPTER_ID),
    );
  if (groups.length === 0) {
    return <p className="pt-12 text-center text-[12px] text-[#a0958a]">这一类还没有</p>;
  }
  return (
    <>
      {groups.map((group) => (
        <section key={group.id} data-chapter-group={group.id}>
          <GroupHeader
            title={chapterName(group.id)}
            tag={group.id === PROTO_CURRENT_CHAPTER_ID ? "当前章" : undefined}
            count={group.threads.length}
          />
          <div className="px-1.5 py-1">
            {showNewRow && group.id === PROTO_CURRENT_CHAPTER_ID && (
              <IndexRow title="新对话" empty current meta={<span>刚刚</span>} onClick={() => onOpen(NEW_THREAD)} />
            )}
            {group.threads.map((thread) => (
              <IndexRow
                key={thread.summary.threadId}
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

/** 一条的抬头：左边回卷宗，中间这条在哪一章、说的是什么，只读时右边一个「只读」。 */
export function ThreadHeader({
  thread,
  readOnly,
  onBack,
}: {
  thread: ProtoThread | null;
  readOnly: boolean;
  onBack: () => void;
}) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-[#e6ddd2] px-1.5">
      <button
        type="button"
        onClick={onBack}
        className="flex shrink-0 items-center gap-0.5 rounded-lg px-2 py-1.5 text-[12px] text-[#75695f] transition hover:bg-[#ede6dc]"
      >
        <span aria-hidden="true" className="text-[14px] leading-none">‹</span>
        卷宗
      </button>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[11px] text-[#a0958a]">
          {chapterName(thread?.chapterId ?? PROTO_CURRENT_CHAPTER_ID)}
        </div>
        <div className="truncate text-[13px] font-medium text-[#3f4844]">
          {thread?.summary.firstMessage ?? "新对话"}
        </div>
      </div>
      {readOnly && (
        <span className="shrink-0 rounded-full bg-[#ece5da] px-2 py-0.5 text-[11px] text-[#8c8176]">只读</span>
      )}
    </header>
  );
}

/** 看的是历史里的一条时，底下那一条：回到当前，或者接着这条说。 */
export function ReadOnlyBar({ onReturn, onContinue }: { onReturn: () => void; onContinue: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-[#e6ddd2] bg-[#f1ebe2] px-3 py-2">
      <span className="min-w-0 flex-1 truncate text-[12px] text-[#8c8176]">历史记录 · 只读</span>
      <button
        type="button"
        onClick={onReturn}
        className="shrink-0 text-[12px] text-[#75695f] underline-offset-2 hover:underline"
      >
        回到当前
      </button>
      <button
        type="button"
        onClick={onContinue}
        className="shrink-0 rounded-lg bg-[#8b5716] px-3 py-1 text-[12px] font-medium text-white transition hover:bg-[#744711]"
      >
        接着这条说
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 卷宗：按章归档
// ---------------------------------------------------------------------------

function IndexView({
  currentId,
  filter,
  decisions,
  onFilter,
  onOpen,
  onNew,
}: {
  currentId: string;
  filter: Filter | null;
  decisions: Decisions;
  onFilter: (filter: Filter | null) => void;
  onOpen: (threadId: string) => void;
  onNew: () => void;
}) {
  const visible = PROTO_THREADS.filter(
    (thread) => filter === null || inFilter(thread, filter, decisions.stateOf),
  );
  return (
    <>
      <header className="shrink-0 border-b border-[#e6ddd2] px-3 pb-2.5 pt-3">
        <div className="flex items-center gap-2">
          <h2 className="font-serif text-[16px] font-semibold text-[#2f3a37]">卷宗</h2>
          <span className="text-[12px] text-[#a0958a]">全书 {PROTO_THREADS.length} 条</span>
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
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        <ChapterIndexList
          threads={visible}
          currentId={currentId}
          decisions={decisions}
          showNewRow={currentId === NEW_THREAD && filter === null}
          onOpen={onOpen}
        />
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// 一条
// ---------------------------------------------------------------------------

function ThreadView({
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
  // 最新的一轮在最上面：卷宗先给结果。第几轮照发生先后编号。
  const rounds = (thread?.rounds ?? []).map((entry, index) => ({ entry, ordinal: index + 1 })).reverse();
  return (
    <>
      <ThreadHeader thread={thread} readOnly={readOnly} onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-3">
        {rounds.length === 0 ? (
          <p className="pt-16 text-center text-[13px] text-[#a0958a]">当前无协作记录</p>
        ) : (
          <div className="space-y-3">
            {rounds.map(({ entry, ordinal }) => (
              <DossierCard
                key={entry.round.id}
                entry={entry}
                ordinal={ordinal}
                decisions={decisions}
                readOnly={readOnly}
              />
            ))}
          </div>
        )}
      </div>
      {readOnly && <ReadOnlyBar onReturn={onReturn} onContinue={onContinue} />}
    </>
  );
}
