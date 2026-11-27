import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  fetchManagedThread,
  fetchManagedThreads,
  fetchRefusedCalls,
  moveThread,
  restoreRound,
  type ManagedRound,
  type ManagedThread,
  type ManagedThreadSummary,
  type ThreadStatus,
  type McpRefusedCall,
} from "../api/collabManage";
import { subscribeRemoteEvents } from "../remoteEvents";
import { toolDisplayName } from "./toolNames";
import { LAYER } from "../layers";
import { focusables, trapTarget } from "../settings/focusTrap";
import { Glyph } from "../ui";
import { readChangeList } from "./changeListReads";
import { relativeTime } from "./collabOutcome";
import { noteThreadTitles, useThreadTitle } from "./threadTitles";
import { TitleText } from "./TitleText";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";

/**
 * 「协作对话管理」（EXP-BATCH15 单 35，作者 11-10 批；盖住 R13）。
 *
 * 删对话不再真删：协作栏上那颗「删除」把一轮 / 一整条挪进「已删除」，这里找得回来。这本书所有的协作对话都在这里——显示中（协作栏列表里那些）、
 * 已归档（不在协作栏列表里，内容一样不少；在这里点开能接着说，接着说就自动取消归档）、已删除（整条，或单删的一轮）。按状态筛、搜索（后端按标题和第一句搜）。
 *
 * 点进一条：它所有的轮次都在，删掉的那几轮标「已删除」、能「撤回删除」；每一轮的提议卡都在（`renderItem`：同协作栏那一张卡，连已删除那几轮一起读，
 * `ChangeListPanel` 的 `manage`），已采纳的能「撤回」，撤不了的「撤回」灰着、写「已无法撤回」+ 原因。
 *
 * **哪里都没有「彻底删除」**（作者 11-10 去掉的），也不过期。
 *
 * 外面怎么开它：协作栏对话目录抬头上那颗「管理」（`CollabHistory` 的 `onManage`）；按 thread id 直接开到那一条（`threadId`，单 31 时间线点对话名用）。
 */

export const COLLAB_MANAGE_TITLE = "协作对话管理";

/**
 * 按 thread id 直接开到那一条（单 35「衔接」：单 31 时间线上点对话名打开这里的那条，已删除、已归档的也能开）。单 31 还没做：留这个口子，它那一侧
 * 调 `requestCollabManage(threadId)` 就行——挂着协作格的那一层（`CollabTab`）听着（`useCollabManageRequests`）。`null` 开到列表。
 */
const OPEN_EVENT = "navelstar:collab-manage";

export function requestCollabManage(threadId: string | null): void {
  window.dispatchEvent(new CustomEvent<{ threadId: string | null }>(OPEN_EVENT, { detail: { threadId } }));
}

export function useCollabManageRequests(open: (threadId: string | null) => void): void {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId: string | null }>).detail;
      openRef.current(detail?.threadId ?? null);
    };
    window.addEventListener(OPEN_EVENT, onRequest);
    return () => window.removeEventListener(OPEN_EVENT, onRequest);
  }, []);
}

const STATUS_LABEL: Readonly<Record<ThreadStatus, string>> = { shown: "显示中", archived: "已归档", deleted: "已删除" };
const FILTERS: readonly { readonly status: ThreadStatus | null; readonly label: string }[] = [
  { status: null, label: "全部" },
  { status: "shown", label: STATUS_LABEL.shown },
  { status: "archived", label: STATUS_LABEL.archived },
  { status: "deleted", label: STATUS_LABEL.deleted },
];

/** 弹窗里的几句（单 37 补：照常见软件的说法，作者 11-11「单37采纳」照原句落）。 */
const LOADING = "加载中…";
const NEW_THREAD = "新对话";
const RESTORED = "已撤回删除";

const BUTTON = "rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-3f4844) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-c9c2b8)";
const STATUS_CHIP: Readonly<Record<ThreadStatus, string>> = {
  shown: "bg-(color:--c-eef2ee) text-(color:--c-4f6b5c)",
  archived: "bg-(color:--c-f2ede6) text-(color:--c-8a7a66)",
  deleted: "bg-(color:--c-f6e9e6) text-(color:--c-9a5b4f)",
};

export type CollabManageProps = {
  /** 开着时直接落在这一条上（时间线点对话名、或者作者在列表里点开过）；`null` 是列表。 */
  threadId: string | null;
  onClose: () => void;
  /** 一条提议卡（同协作栏那一张，连已删除那几轮一起读、撤不回的灰着写原因）。 */
  renderItem: (threadId: string, itemId: string) => ReactNode;
  /** 「在协作栏打开」：显示中、已归档的都能开，开了关这个窗；已归档的接着说一句，后端自己取消归档。已删除的先「恢复」。 */
  onOpenInSidebar: (threadId: string) => void;
  /** 「在协作栏打开」此刻按不下去的理由（正在回答、全自动在跑——同协作栏目录里点别的行，`CollabHistory` 的 `enterBlocked`）；`null` 按得下去。 */
  openBlocked: string | null;
  /** 这里换过一条对话的状态、撤回过删除（交回是哪一条）：协作栏那一份（目录、页边卡、待处理数、正开着的就是它的话那一条）重读一遍。 */
  onChanged: (threadId: string) => void;
};

export function CollabManage({ threadId, onClose, renderItem, onOpenInSidebar, openBlocked, onChanged }: CollabManageProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [openId, setOpenId] = useState<string | null>(threadId);
  useEffect(() => setOpenId(threadId), [threadId]);

  // 打开时焦点落进来，关了还给开窗的那颗按钮（同 `IndexViewer` / `SettingsModal`）。
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    if (dialog !== null) (focusables(dialog)[0] ?? dialog).focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      event.stopPropagation();
      const dialog = dialogRef.current;
      if (dialog === null) return;
      const target = trapTarget(focusables(dialog), document.activeElement, event.shiftKey);
      if (target === null) return;
      event.preventDefault();
      target.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  return createPortal(
    <div className={`fixed inset-0 ${LAYER.modal} flex items-center justify-center bg-(color:--c-172c2a)/35 p-6`} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={COLLAB_MANAGE_TITLE}
        tabIndex={-1}
        data-collab-manage=""
        className="flex h-full max-h-[760px] w-full max-w-[760px] flex-col overflow-hidden rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-(color:--c-e1d8ce) px-6 py-4">
          <span className="font-serif text-[17px] font-semibold text-(color:--c-273331)">{COLLAB_MANAGE_TITLE}</span>
          <button
            type="button"
            aria-label={`关闭${COLLAB_MANAGE_TITLE}`}
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-(color:--c-8d8277) transition hover:bg-(color:--c-f5f1eb)"
          >
            <Glyph name="close" />
          </button>
        </div>
        {openId === null ? (
          <ThreadList onOpen={setOpenId} />
        ) : (
          <ThreadDetail
            threadId={openId}
            onBack={() => setOpenId(null)}
            renderItem={renderItem}
            onOpenInSidebar={(id) => {
              onOpenInSidebar(id);
              onClose();
            }}
            openBlocked={openBlocked}
            onChanged={onChanged}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}

type Load<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "failed"; detail: string };

/** 列表：按状态筛、搜索（后端按标题和第一句搜，作者 11-18 起也搜标题）。最近说过的在前（后端排的）。 */
function ThreadList({ onOpen }: { onOpen: (threadId: string) => void }) {
  const [status, setStatus] = useState<ThreadStatus | null>(null);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [list, setList] = useState<Load<ManagedThreadSummary[]>>({ state: "loading" });
  // 搜那一格停手一会儿再问（不是每敲一个字问一趟）。
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(typed.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [typed]);
  useEffect(() => {
    let alive = true;
    setList({ state: "loading" });
    void fetchManagedThreads({ status, q: query }).then((answer) => {
      // 每一条现在的标题记进这一页那一份（作者 11-18）：读到的不算换，不动。
      if (answer.ok) noteThreadTitles(answer.value);
      if (!alive) return;
      setList(answer.ok ? { state: "ready", value: answer.value } : { state: "failed", detail: answer.failure.detail });
    });
    return () => {
      alive = false;
    };
  }, [status, query]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2 border-b border-(color:--c-ebe3d9) px-6 py-3">
        <div role="group" aria-label="按状态筛" className="flex flex-wrap gap-1.5">
          {FILTERS.map((one) => (
            <button
              key={one.label}
              type="button"
              aria-pressed={status === one.status}
              onClick={() => setStatus(one.status)}
              className={`rounded-full border px-2.5 py-0.5 text-[12px] transition ${
                status === one.status ? "border-(color:--c-172c2a) bg-(color:--c-172c2a) text-(color:--c-f6e7b0)" : "border-(color:--c-d8cfc4) bg-white text-(color:--c-5c554e) hover:bg-(color:--c-f7f3ec)"
              }`}
            >
              {one.label}
            </button>
          ))}
        </div>
        <input
          type="search"
          aria-label="搜索对话"
          placeholder="搜索对话"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          className="w-full rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[13px] text-(color:--c-3f3934) outline-none placeholder:text-(color:--c-b5aca2)"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2" data-collab-manage-list="">
        {list.state === "loading" && <p className="px-3 py-2 text-[13px] text-(color:--c-8d8277)">{LOADING}</p>}
        {list.state === "failed" && <p role="status" className="px-3 py-2 text-[13px] text-(color:--c-5c554e)">加载失败：{list.detail}</p>}
        {list.state === "ready" && list.value.length === 0 && (
          <p className="px-3 py-2 text-[13px] text-(color:--c-8d8277)">
            {query !== "" ? `没有找到包含「${query}」的对话` : status === null ? "暂无协作对话" : `暂无${STATUS_LABEL[status]}的对话`}
          </p>
        )}
        {list.state === "ready" && list.value.map((one) => <ThreadRow key={one.threadId} thread={one} onOpen={onOpen} />)}
        <RefusedCalls />
      </div>
    </div>
  );
}

/**
 * 外部 AI 工具被退回、又挂不到任何一条对话上的那几次调用（MCP 第一步 1b，单子第 3 条；`mcp_refused` 那本账，设计第三节 3.2）：外面的工具没先开一轮就调了别的工具、
 * 或者带着一轮早就收了尾的编号。挂在对话上的那几次退回在那条对话的回合卡里（「没成：……」）；这几次没有对话可挂，单列在列表最底下，「看得见它有没有乱来」。
 * 一条都没有就不画。外面又被退回一次，后台推一条 `refused`，这里当场重读。读不到不说（这一块是附带的，不挡列表）。
 */
function RefusedCalls() {
  const [calls, setCalls] = useState<readonly McpRefusedCall[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void fetchRefusedCalls().then((answer) => {
        if (alive && answer.ok) setCalls(answer.value);
      });
    load();
    const stop = subscribeRemoteEvents((signal) => {
      if (signal.type === "resync" || (signal.type === "event" && signal.event.kind === "refused")) load();
    });
    return () => {
      alive = false;
      stop();
    };
  }, []);
  if (calls.length === 0) return null;
  return (
    <section data-mcp-refused="" aria-label="外部 AI 工具被退回的调用" className="mx-3 mt-4 border-t border-(color:--c-ebe3d9) pt-3">
      <h3 className="text-[12px] font-medium text-(color:--c-5c554e)">外部 AI 工具被退回的调用</h3>
      <p className="mt-0.5 text-[12px] leading-5 text-(color:--c-8d8277)">没有先开始一轮就调用了工具，或者用了已经结束的一轮。这几次没有挂在任何对话上，书没有改动。</p>
      <ul className="mt-2 space-y-1.5">
        {calls.map((one, index) => (
          <li key={`${one.at}-${index}`} data-mcp-refused-row="" className="text-[12px] leading-5 text-(color:--c-5c554e)">
            <span className="text-(color:--c-8d8277)">
              {relativeTime(one.at, new Date())} · {one.clientName ?? "外部 AI 工具"} ·{" "}
            </span>
            {toolDisplayName(one.toolName)}：{one.why}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * 外层列表里的一行（EXP-BATCH19 单 37，作者 11-11：「最外层应是对话列表，包括标题是什么……小字是什么……然后侧边显示有多少轮次」）。
 *
 * - 左边第一行**标题**：AI 起的标题（作者 11-18）；没有标题时第一轮作者的话（`firstMessage`），一行截断；一轮都没有写「新对话」。
 * - 左边第二行**小字**：最新一轮作者的话（`lastMessage`，后端只算没单删的那几轮），一行截断；和标题一样时不显示（~~只有一轮时也不显示~~，作者 11-18）。
 * - 右边一栏：「N 轮」；有单删的轮次，底下小字「已删除 N 轮」；时间。
 * - 状态标签只给「已归档」「已删除」，「显示中」不标。
 */
function ThreadRow({ thread, onOpen }: { thread: ManagedThreadSummary; onOpen: (threadId: string) => void }) {
  /*
    作者 11-18（单子 order-ai-thread-title fe 第 3 条）：标题写 AI 起的标题，没有照旧第一句；第二行同协作主页——最新一轮作者的话，只有 1 轮的也写，和标题一字不差时不写。
    ~~只有一轮、或者和第一句一样时不显示~~。这一页开着时标题换了（这一页里那一份，`threadTitles.ts`）当场跟着换。
  */
  const { title: aiTitle, change } = useThreadTitle(thread.threadId, thread);
  const title = aiTitle ?? thread.firstMessage ?? NEW_THREAD;
  const subtitle = thread.lastMessage !== null && thread.lastMessage !== title ? thread.lastMessage : null;
  return (
    <button
      type="button"
      data-manage-thread={thread.threadId}
      data-manage-status={thread.status}
      onClick={() => onOpen(thread.threadId)}
      className="flex w-full items-start gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-(color:--c-f5f1eb)"
    >
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <TitleText data-manage-title="" text={title} change={change} className="min-w-0 truncate text-[13px] leading-5 text-(color:--c-3f4844)" />
          {thread.status !== "shown" && (
            <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] leading-4 ${STATUS_CHIP[thread.status]}`}>{STATUS_LABEL[thread.status]}</span>
          )}
        </span>
        {subtitle !== null && (
          <span data-manage-subtitle="" className="block truncate text-[12px] leading-5 text-(color:--c-8d8277)">
            {subtitle}
          </span>
        )}
      </span>
      <span data-manage-side="" className="flex shrink-0 flex-col items-end text-right text-[12px] leading-5 text-(color:--c-8d8277)">
        <span data-manage-rounds="" className="text-(color:--c-5c554e)">
          {thread.roundCount} 轮
        </span>
        {thread.deletedRoundCount > 0 && <span data-manage-deleted-rounds="">已删除 {thread.deletedRoundCount} 轮</span>}
        <span>{relativeTime(thread.updatedAt, new Date())}</span>
      </span>
    </button>
  );
}

/** 一条对话：它所有的轮次（删掉的标「已删除」），每一轮下面是它提的卡。 */
function ThreadDetail({
  threadId,
  onBack,
  renderItem,
  onOpenInSidebar,
  openBlocked,
  onChanged,
}: {
  threadId: string;
  onBack: () => void;
  renderItem: (threadId: string, itemId: string) => ReactNode;
  onOpenInSidebar: (threadId: string) => void;
  openBlocked: string | null;
  onChanged: (threadId: string) => void;
}) {
  const [thread, setThread] = useState<Load<ManagedThread>>({ state: "loading" });
  /** 每一轮提了哪几条（连已删除那几轮一起读，同卡那一份：`readChangeList(…, includeDeleted)`），按提的先后。 */
  const [itemsByRound, setItemsByRound] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const [busy, setBusy] = useState(false);
  // 这一页只能看（单子 order-fix-readonly-import）：归档、取消归档、撤回删除都写进书里的协作记录，按不下去；「在协作栏打开」照常（看）。
  const elsewhere = useBookElsewhere();
  const writeOff = busy || elsewhere;
  const writeTitle = elsewhere ? elsewhereStep("归档或撤回删除") : undefined;
  const [note, setNote] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const reload = useCallback(() => setReloadToken((value) => value + 1), []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [read, list] = await Promise.all([fetchManagedThread(threadId), readChangeList(threadId, { after: "now", tag: reloadToken }, true)]);
      if (!alive) return;
      setThread(read.ok ? { state: "ready", value: read.value } : { state: "failed", detail: read.failure.detail });
      if (list.ok) {
        const byRound = new Map<string, string[]>();
        for (const set of list.sets) {
          const items = [...(list.items[set.id] ?? [])].sort((a, b) => a.position - b.position);
          byRound.set(set.roundId, [...(byRound.get(set.roundId) ?? []), ...items.map((one) => one.id)]);
        }
        setItemsByRound(byRound);
      }
    })();
    return () => {
      alive = false;
    };
  }, [threadId, reloadToken]);

  const act = async (run: () => ReturnType<typeof moveThread>, done: string) => {
    setBusy(true);
    setNote(null);
    const answer = await run();
    setBusy(false);
    if (!answer.ok) {
      setNote(answer.failure.detail);
      return;
    }
    setNote(done);
    onChanged(threadId);
    reload();
  };

  const value = thread.state === "ready" ? thread.value : null;
  const first = useMemo(() => value?.rounds[0]?.userMessage ?? null, [value]);
  // 抬头写 AI 起的标题（作者 11-18），没有照旧第一句。
  const { title: aiTitle, change } = useThreadTitle(threadId, value ?? undefined);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2 border-b border-(color:--c-ebe3d9) px-6 py-3">
        <button type="button" onClick={onBack} className="flex items-center gap-1 text-[12px] text-(color:--c-75695f) transition hover:text-(color:--c-3f4844)">
          <Glyph name="back" />
          全部对话
        </button>
        {value !== null && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-md px-1.5 py-0.5 text-[11px] ${STATUS_CHIP[value.status]}`} data-manage-thread-status={value.status}>
                {STATUS_LABEL[value.status]}
              </span>
              <TitleText
                data-manage-detail-title=""
                text={aiTitle ?? first ?? NEW_THREAD}
                change={change}
                className="min-w-0 flex-1 truncate text-[14px] font-medium text-(color:--c-3f4844)"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {value.status !== "deleted" && (
                <button
                  type="button"
                  className={BUTTON}
                  disabled={busy || openBlocked !== null}
                  title={openBlocked ?? undefined}
                  onClick={() => onOpenInSidebar(threadId)}
                >
                  在协作栏打开
                </button>
              )}
              {value.status === "shown" && (
                <button type="button" className={BUTTON} data-manage-action="archive" disabled={writeOff} title={writeTitle} onClick={() => void act(() => moveThread(threadId, "archive"), "已归档")}>
                  归档
                </button>
              )}
              {value.status === "archived" && (
                <button type="button" className={BUTTON} data-manage-action="unarchive" disabled={writeOff} title={writeTitle} onClick={() => void act(() => moveThread(threadId, "unarchive"), "已取消归档")}>
                  取消归档
                </button>
              )}
              {value.status === "deleted" && (
                // 整条删掉的那一颗：~~「恢复」~~ 和单删一轮的同叫「撤回删除」（单 37，作者 11-11）。后端路由照旧是 `restore`。
                <button type="button" className={BUTTON} data-manage-action="restore" disabled={writeOff} title={writeTitle} onClick={() => void act(() => moveThread(threadId, "restore"), RESTORED)}>
                  撤回删除
                </button>
              )}
            </div>
            <p className="text-[12px] leading-5 text-(color:--c-8d8277)">
              {value.status === "archived"
                ? "已归档的对话不在协作栏中显示；在协作栏打开并继续对话会自动取消归档。"
                : value.status === "deleted"
                  ? "已删除的对话不在协作栏中显示，也不会发送给 AI。撤回删除后恢复显示（单独删除的轮次仍保持删除）。"
                  : "显示在协作栏的对话列表中。"}
            </p>
            {note !== null && (
              <p role="status" className="text-[12px] leading-5 text-(color:--c-5c554e)">
                {note}
              </p>
            )}
          </>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-3" data-collab-manage-rounds="">
        {thread.state === "loading" && <p className="text-[13px] text-(color:--c-8d8277)">{LOADING}</p>}
        {thread.state === "failed" && <p role="status" className="text-[13px] text-(color:--c-5c554e)">加载失败：{thread.detail}</p>}
        {value !== null &&
          value.rounds.map((round, index) => (
            <RoundBlock
              key={round.id}
              round={round}
              number={index + 1}
              threadDeleted={value.status === "deleted"}
              busy={writeOff}
              itemIds={itemsByRound.get(round.id) ?? []}
              renderItem={(itemId) => renderItem(threadId, itemId)}
              onRestore={() => void act(() => restoreRound(threadId, round.id), RESTORED)}
            />
          ))}
      </div>
    </div>
  );
}

function RoundBlock({
  round,
  number,
  threadDeleted,
  busy,
  itemIds,
  renderItem,
  onRestore,
}: {
  round: ManagedRound;
  number: number;
  threadDeleted: boolean;
  busy: boolean;
  itemIds: readonly string[];
  renderItem: (itemId: string) => ReactNode;
  onRestore: () => void;
}) {
  const elsewhereTitle = useBookElsewhere() ? elsewhereStep("撤回删除") : null;
  /** 单删的这一轮（整条已删除的那几轮也是 `deleted`，可它们跟着整条回来，不另给「撤回删除」——`deletedAt` 是单删那一刻，整条删的是 `null`）。 */
  const deletedAlone = round.deleted && round.deletedAt !== null;
  return (
    <article data-manage-round={round.id} data-manage-round-deleted={round.deleted ? "true" : "false"} className={`mb-4 rounded-xl border px-4 py-3 ${round.deleted ? "border-(color:--c-ead8d2) bg-(color:--c-fbf6f4)" : "border-(color:--c-e6ddd2) bg-white"}`}>
      <header className="flex flex-wrap items-center gap-2 text-[12px] text-(color:--c-8d8277)">
        <span>第 {number} 轮</span>
        <span>{relativeTime(round.createdAt, new Date())}</span>
        {round.deleted && <span className="rounded-md bg-(color:--c-f6e9e6) px-1.5 py-0.5 text-[11px] text-(color:--c-9a5b4f)">已删除</span>}
        {deletedAlone && (
          <button type="button" className={`${BUTTON} ml-auto`} disabled={busy} title={elsewhereTitle ?? undefined} onClick={onRestore}>
            撤回删除
          </button>
        )}
        {round.deleted && !deletedAlone && threadDeleted && <span className="ml-auto">撤回整条删除时一并恢复</span>}
      </header>
      <p className="mt-2 whitespace-pre-wrap text-[13px] leading-6 text-(color:--c-3f4844)">{round.userMessage}</p>
      <p className="mt-2 line-clamp-6 whitespace-pre-wrap text-[13px] leading-6 text-(color:--c-5c554e)">
        {round.assistantTextUnavailable ? "（此轮回答未保存）" : round.assistantText}
      </p>
      {itemIds.length > 0 && (
        <div className="mt-3 flex flex-col gap-2" data-manage-round-items="">
          {/* 同协作栏每一轮底下那一层（`CollabRound`）：卡外面那一格带着条目 id，找卡、读屏、截图都认它。 */}
          {itemIds.map((itemId) => (
            <div key={itemId} data-proposed-item-id={itemId}>
              {renderItem(itemId)}
            </div>
          ))}
        </div>
      )}
    </article>
  );
}
