import { useLayoutEffect, useRef, useState } from "react";
import { Glyph, Plus } from "../../../ui";
import { PrototypeFrame } from "../frame";
import {
  chapterName,
  PROTO_CURRENT_CHAPTER_ID,
  PROTO_CURRENT_THREAD_ID,
  PROTO_THREADS,
  relativeTime,
  roundOutcome,
  threadById,
  timeBucket,
  useProposalStates,
  type ProtoThread,
  type TimeBucket,
} from "../fixture";
import { RoundView, type Decisions } from "./round";

/**
 * 方向 A · 对话流（参照 ChatGPT / Claude.ai）。
 *
 * 协作栏里平时就是**当前这条对话**，从上往下是一问一答；左上角「≡」拉出历史抽屉，盖住整个协作栏：
 * 顶上搜索，底下按今天 / 昨天 / 更早分组，每行是首句 + 所在章 + 相对时间，当前那条有标记，有没处理的
 * 提议的那条带一个小点。点历史里的一条，原地打开、只读；底下一条「接着这条说」，按了才切过去。
 */
export default function DirectionA() {
  return (
    <PrototypeFrame direction="a">
      <ChatPane />
    </PrototypeFrame>
  );
}

/** 「＋ 新对话」开出来、还没说话的那一条。原型里只活在本地。 */
const NEW_THREAD = "__new__";

function ChatPane() {
  const [currentId, setCurrentId] = useState(PROTO_CURRENT_THREAD_ID);
  const [viewingId, setViewingId] = useState(PROTO_CURRENT_THREAD_ID);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const decisions = useProposalStates();
  const thread = viewingId === NEW_THREAD ? null : threadById(viewingId);
  const readOnly = viewingId !== currentId;
  const bodyRef = useRef<HTMLDivElement>(null);

  // 像聊天那样，打开一条就停在最底下（最新的那一轮）。
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body !== null) body.scrollTop = body.scrollHeight;
  }, [viewingId]);

  const startNew = () => {
    setCurrentId(NEW_THREAD);
    setViewingId(NEW_THREAD);
    setDrawerOpen(false);
  };

  const title = thread?.summary.firstMessage ?? "新对话";
  const chapter = chapterName(thread?.chapterId ?? PROTO_CURRENT_CHAPTER_ID);

  return (
    <div className="absolute inset-0 flex flex-col">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-[#e6ddd2] px-1.5">
        <button
          type="button"
          aria-label="历史对话"
          onClick={() => setDrawerOpen(true)}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[15px] text-[#75695f] transition hover:bg-[#ede6dc]"
        >
          <Glyph name="filter" />
        </button>
        <div className="min-w-0 flex-1 px-1">
          <div className="truncate text-[13px] font-medium text-[#3f4844]">{title}</div>
          <div className="truncate text-[11px] text-[#a0958a]">
            {chapter}
            {readOnly && " · 只读"}
          </div>
        </div>
        <button
          type="button"
          aria-label="新对话"
          onClick={startNew}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[18px] text-[#75695f] transition hover:bg-[#ede6dc]"
        >
          <Plus />
        </button>
      </header>

      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-4">
        {thread === null || thread.rounds.length === 0 ? (
          <p className="pt-16 text-center text-[13px] text-[#a0958a]">当前无协作记录</p>
        ) : (
          <div className="space-y-6">
            {thread.rounds.map((entry) => (
              <RoundView
                key={entry.round.id}
                entry={entry}
                decisions={decisions}
                readOnly={readOnly}
              />
            ))}
          </div>
        )}
      </div>

      {readOnly && (
        <div className="flex shrink-0 items-center gap-2 border-t border-[#e6ddd2] bg-[#f1ebe2] px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-[12px] text-[#8c8176]">历史记录 · 只读</span>
          <button
            type="button"
            onClick={() => setViewingId(currentId)}
            className="shrink-0 text-[12px] text-[#75695f] underline-offset-2 hover:underline"
          >
            回到当前
          </button>
          <button
            type="button"
            onClick={() => setCurrentId(viewingId)}
            className="shrink-0 rounded-lg bg-[#8b5716] px-3 py-1 text-[12px] font-medium text-white transition hover:bg-[#744711]"
          >
            接着这条说
          </button>
        </div>
      )}

      {drawerOpen && (
        <HistoryDrawer
          currentId={currentId}
          viewingId={viewingId}
          decisions={decisions}
          onPick={(id) => {
            setViewingId(id);
            setDrawerOpen(false);
          }}
          onNew={startNew}
          onClose={() => setDrawerOpen(false)}
        />
      )}
    </div>
  );
}

/** 按时间分组的三段，从近到远。D 的「按时间」照这个分，import 过去用。 */
export const BUCKETS: readonly TimeBucket[] = ["今天", "昨天", "更早"];

function matches(thread: ProtoThread, query: string): boolean {
  if (query === "") return true;
  return (
    (thread.summary.firstMessage ?? "").includes(query) ||
    chapterName(thread.chapterId).includes(query) ||
    thread.rounds.some(
      (entry) => entry.round.question.includes(query) || entry.round.answer.includes(query),
    )
  );
}

function HistoryDrawer({
  currentId,
  viewingId,
  decisions,
  onPick,
  onNew,
  onClose,
}: {
  currentId: string;
  viewingId: string;
  decisions: Decisions;
  onPick: (threadId: string) => void;
  onNew: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const rows = PROTO_THREADS.filter((thread) => matches(thread, query.trim()));
  const groups = BUCKETS.map((bucket) => ({
    bucket,
    rows: rows.filter((thread) => timeBucket(thread.summary.updatedAt) === bucket),
  })).filter((group) => group.rows.length > 0);

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-[#f7f4ef]">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-[#e6ddd2] px-2 py-2">
        <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-white px-2.5 py-1.5 ring-1 ring-[#e3dbd2] focus-within:ring-[#cdb48f]">
          <Glyph name="search" className="text-[15px] text-[#a0958a]" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索对话"
            aria-label="搜索对话"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-[#3f3934] outline-none placeholder:text-[#b3a89c]"
          />
        </label>
        <button
          type="button"
          aria-label="关闭历史"
          onClick={onClose}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[16px] text-[#75695f] transition hover:bg-[#ede6dc]"
        >
          <Glyph name="close" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 pt-2">
        <button
          type="button"
          onClick={onNew}
          className="mb-2 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-[#8b5716] transition hover:bg-[#efe7db]"
        >
          <Plus className="text-[16px]" />
          新对话
        </button>
        {currentId === NEW_THREAD && (
          <HistoryRow
            title="新对话"
            meta={`${chapterName(PROTO_CURRENT_CHAPTER_ID)} · 刚刚`}
            current
            viewing={viewingId === NEW_THREAD}
            pending={false}
            onClick={() => onPick(NEW_THREAD)}
          />
        )}
        {groups.length === 0 && (
          <p className="px-2.5 pt-6 text-center text-[12px] text-[#a0958a]">没有找到</p>
        )}
        {groups.map((group) => (
          <div key={group.bucket} className="mt-2">
            <div className="px-2.5 pb-1 text-[11px] font-medium tracking-[0.08em] text-[#a79b8d]">
              {group.bucket}
            </div>
            {group.rows.map((thread) => (
              <HistoryRow
                key={thread.summary.threadId}
                title={thread.summary.firstMessage ?? "当前无协作记录"}
                empty={thread.summary.firstMessage === null}
                meta={`${chapterName(thread.chapterId)} · ${relativeTime(thread.summary.updatedAt)}`}
                current={thread.summary.threadId === currentId}
                viewing={thread.summary.threadId === viewingId}
                pending={thread.rounds.some(
                  (entry) => roundOutcome(entry.round, decisions.stateOf).state === "pending",
                )}
                onClick={() => onPick(thread.summary.threadId)}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function HistoryRow({
  title,
  meta,
  current,
  viewing,
  pending,
  empty = false,
  onClick,
}: {
  title: string;
  meta: string;
  current: boolean;
  viewing: boolean;
  pending: boolean;
  empty?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current ? "true" : undefined}
      className={`relative flex w-full items-start gap-2 rounded-lg py-2 pl-3 pr-2.5 text-left transition ${
        viewing ? "bg-white shadow-sm ring-1 ring-[#e6ddd1]" : "hover:bg-[#efe8de]"
      }`}
    >
      {current && (
        <span aria-hidden="true" className="absolute bottom-2 left-0.5 top-2 w-[3px] rounded-full bg-[#c08a3a]" />
      )}
      <span className="min-w-0 flex-1">
        <span
          className={`block truncate text-[13px] ${
            empty ? "text-[#b3a89c]" : "text-[#3f3934]"
          } ${current ? "font-medium" : ""}`}
        >
          {title}
        </span>
        <span className="mt-0.5 block truncate text-[11px] text-[#a0958a]">{meta}</span>
      </span>
      <span className="mt-0.5 flex shrink-0 items-center gap-1.5">
        {pending && (
          <span title="有待你处理的改动" className="h-1.5 w-1.5 rounded-full bg-[#d08a2c]" />
        )}
        {current && <span className="text-[11px] text-[#b07a2e]">当前</span>}
      </span>
    </button>
  );
}
