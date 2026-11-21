import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAnsweringThreads } from "../agent/answering";
import { API_BASE } from "../api/client";
import { fetchDebugRound, fetchDebugRounds, fetchDebugThreads, type DebugInfo, type DebugRound, type DebugRoundRow, type DebugThreads } from "../api/debug";
import type { WriteFailure } from "../api/writes";
import { CopyButton } from "../CopyButton";
import { useRemembered, useRestorePageScroll } from "../pageMemory";
import { pageVersion } from "../staleVersion";
import type { StripItem, StripList } from "../tabs/ListStrip";
import { collabTarget } from "../tabs/tabModel";
import { useOptionalTabs } from "../tabs/TabsProvider";
import { Glyph } from "../ui";
import { LeftRail, useRailInStrip } from "../variants/LeftRail";
import { LIST_ROW_OFF, LIST_ROW_ON, ListHead, ListNote, ListSection } from "../variants/ListSkeleton";
import { DebugSections } from "./DebugSections";
import { formatCount, pickRound, pickThread, recordedNote, roundName, rowMarks, shortTime, threadOption, truncate, type RowMark } from "./format";

/**
 * 调试页（单子 order-debug-mode 第 2 节，作者 11-15：「调试界面会显示现在的技术信息，包括执行过的轮次，AI上下文包括的所有内容，按照系统提示词、上下文部分、轮次等进行分割」）。
 * 开发者模式开着时图标栏「调试」开它（开着就切过去、没开才新开，作者 11-21，单子 order-copies-active「补」；~~11-20 起点了新开一份~~）；住在标签里，~~整个只有一份（同设置）~~：
 * 标签栏 [+] 能再开一份，自己选看哪条对话。
 *
 * - 列表栏：最上面选对话（缺省：看得见的那个协作标签开着的那一条，没有就最近一条；`pickThread`），下面是这条对话的轮次「第 N 轮 · 时间 · 作者那句话」，停了 / 出错 /
 *   已压进摘要 / 记录之前的标出来。缺省选最新那一轮。
 * - 中间：最上面一行「技术信息」（程序版本、后端地址、这本书、协作记录几条对话几轮），下面是选中那一轮分成七段（`DebugSections`）。
 * - 选的哪条、哪一轮、哪几段展开着记在这个标签的页记忆里（切走切回来照旧）。这条对话正在回答：答完自己再读一遍。
 * - **不显示任何密钥**：后端回包里就没有（存之前、回之前各换一次）；这一页不读设置、不读档案。
 */

type Loaded<T> = { state: "loading" } | { state: "failed"; detail: string } | { state: "ready"; value: T };

const failureText = (failure: WriteFailure): string => (failure.detail.trim() !== "" ? failure.detail : "读不出来。");
/** 轮次还没读回来时那一份（同一个空表：竖条那一份清单不用每画一次就重算）。 */
const NO_ROWS: readonly DebugRoundRow[] = [];

export function DebugPage() {
  const tabs = useOptionalTabs();
  const visibleTab = tabs?.liveCollab?.tab ?? null;
  const visibleTarget = visibleTab === null ? null : collabTarget(visibleTab);
  const visibleThread = visibleTarget?.kind === "thread" ? visibleTarget.threadId : null;
  const [pickedThread, setPickedThread] = useRemembered<string | null>("debug:thread", null);
  const [pickedRound, setPickedRound] = useRemembered<string | null>("debug:round", null);
  const [refresh, setRefresh] = useState(0);
  useRestorePageScroll("debug");

  const [threads, setThreads] = useState<Loaded<DebugThreads>>({ state: "loading" });
  useEffect(() => {
    let live = true;
    void fetchDebugThreads().then((answered) => {
      if (!live) return;
      setThreads(answered.ok ? { state: "ready", value: answered.value } : { state: "failed", detail: failureText(answered.failure) });
    });
    return () => {
      live = false;
    };
  }, [refresh]);
  const threadList = threads.state === "ready" ? threads.value.threads : [];
  const threadId = pickThread(threadList, pickedThread, visibleThread);

  const [rounds, setRounds] = useState<{ threadId: string; loaded: Loaded<readonly DebugRoundRow[]> } | null>(null);
  useEffect(() => {
    if (threadId === null) return;
    let live = true;
    void fetchDebugRounds(threadId).then((answered) => {
      if (!live) return;
      setRounds({ threadId, loaded: answered.ok ? { state: "ready", value: answered.value.rounds } : { state: "failed", detail: failureText(answered.failure) } });
    });
    return () => {
      live = false;
    };
  }, [threadId, refresh]);
  const roundsHere = rounds !== null && rounds.threadId === threadId ? rounds.loaded : ({ state: "loading" } as const);
  const rows = roundsHere.state === "ready" ? roundsHere.value : NO_ROWS;
  const roundId = pickRound(rows, pickedRound);

  const [round, setRound] = useState<{ roundId: string; loaded: Loaded<DebugRound> } | null>(null);
  useEffect(() => {
    if (roundId === null) return;
    let live = true;
    void fetchDebugRound(roundId).then((answered) => {
      if (!live) return;
      setRound({ roundId, loaded: answered.ok ? { state: "ready", value: answered.value } : { state: "failed", detail: failureText(answered.failure) } });
    });
    return () => {
      live = false;
    };
  }, [roundId, refresh]);
  const roundHere = round !== null && round.roundId === roundId ? round.loaded : ({ state: "loading" } as const);

  // 这条对话正在回答：答完（从「正在回答」里拿掉）自己再读一遍，新那一轮出现在列表里。
  const answering = useAnsweringThreads();
  const busy = threadId !== null && answering.has(threadId);
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) setRefresh((value) => value + 1);
    wasBusy.current = busy;
  }, [busy]);

  /*
    中间那块没选到哪一轮时那一句。「轮次在读」只在选到了一条对话时才算：书里一条对话都没有时 `threadId` 是空的、轮次那一格从来不读，`roundsHere` 永远是初值
    「在读」——~~`threads.state === "loading" || roundsHere.state === "loading"`~~ 让空书中间一直写「正在读取…」（fe report-railfit 截图 03，CONTROL 11-17 单子
    order-themes 第 0 节）。左栏那句（怎么才会有第一轮）照旧。
  */
  const middleNote =
    threads.state === "loading" || (threadId !== null && roundsHere.state === "loading")
      ? "正在读取…"
      : threads.state === "ready" && threadList.length === 0
        ? "还没有对话。"
        : "选一轮看它发给 AI 的全部内容。";

  const pickThreadNow = (next: string) => {
    setPickedThread(next);
    setPickedRound(null);
  };

  /*
    侧栏收着时那一条竖条（作者 11-21，单子 order-sidebar-strip，PLAN 第 1.10 节）：下拉框选着的那一条对话的每一轮一条，图标同图标栏「调试」、字是轮号；
    悬停「第 N 轮 · 时间 · 作者那一句前 30 字」。读取中 / 读不出来 / 没有对话时一条都没有（只有「展开侧栏」）。点了同点那一行。
  */
  const inStrip = useRailInStrip();
  const stripPick = useCallback((key: string) => setPickedRound(key), [setPickedRound]);
  const strip = useMemo<StripList | undefined>(() => {
    if (!inStrip) return undefined;
    const items: StripItem[] = rows.map((row) => ({
      key: row.roundId,
      glyph: "railDebug",
      mark: row.number === null ? "删" : String(row.number),
      title: `${roundName(row.number)} · ${shortTime(row.createdAt)} · ${row.userMessage.trim() === "" ? "（没有字）" : truncate(row.userMessage.trim(), 30)}`,
      current: row.roundId === roundId,
    }));
    return { label: "调试", items, pick: stripPick };
  }, [inStrip, rows, roundId, stripPick]);

  return (
    <>
      <LeftRail aria-label="调试" strip={strip} className="flex min-h-0 flex-col">
        <ListHead
          title="调试"
          action={
            <button
              type="button"
              data-debug-refresh=""
              onClick={() => setRefresh((value) => value + 1)}
              className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) px-[9px] text-[12px] text-(color:--c-6b6058) shadow-sm transition-colors hover:bg-white"
            >
              <Glyph name="history" className="text-[12px]" />
              刷新
            </button>
          }
        />
        {threads.state === "ready" && threadList.length > 0 && threadId !== null && (
          <label className="mx-[10px] mb-[6px] flex h-8 shrink-0 items-center rounded-[9px] border border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) pl-[10px] pr-1 text-[12.5px] text-(color:--c-4d4540) focus-within:border-(color:--c-c59a62)">
            <span className="mr-2 shrink-0 text-(color:--c-a1968b)">对话</span>
            <select
              aria-label="选择对话"
              data-debug-thread=""
              value={threadId}
              onChange={(event) => pickThreadNow(event.target.value)}
              className="min-w-0 flex-1 cursor-pointer truncate bg-transparent text-(color:--c-4d4540) outline-none"
            >
              {threadList.map((thread) => (
                <option key={thread.threadId} value={thread.threadId}>
                  {threadOption(thread)}
                </option>
              ))}
            </select>
          </label>
        )}
        {threads.state === "loading" && <ListNote>正在读取…</ListNote>}
        {threads.state === "failed" && <ListNote>对话列表读不出来：{threads.detail}</ListNote>}
        {threads.state === "ready" && threadList.length === 0 && <ListNote>这本书还没有协作对话。在协作里说一句话，这里就有第一轮。</ListNote>}
        {threadId !== null && (
          <>
            <ListSection title="轮次" count={roundsHere.state === "ready" ? rows.length : undefined} />
            {busy && <ListNote>这条对话正在回答，答完会自动刷新。</ListNote>}
            <nav aria-label="轮次" data-page-scroll="debug:list" className="flex min-h-0 flex-1 flex-col gap-[2px] overflow-y-auto pb-3">
              {roundsHere.state === "loading" && <ListNote>正在读取…</ListNote>}
              {roundsHere.state === "failed" && <ListNote>轮次读不出来：{roundsHere.detail}</ListNote>}
              {roundsHere.state === "ready" && rows.length === 0 && <ListNote>这条对话还没有一轮。</ListNote>}
              {rows.map((row) => (
                <RoundRow key={row.roundId} row={row} on={row.roundId === roundId} onPick={() => setPickedRound(row.roundId)} />
              ))}
            </nav>
          </>
        )}
      </LeftRail>
      <div data-debug-page="" data-page-scroll="debug:main" className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-(color:--c-fffdf9)">
        <TechInfo info={threads.state === "ready" ? threads.value.info : null} />
        <div className="mx-auto max-w-[900px] px-8 pb-12 pt-6">
          {threadId === null || roundId === null ? (
            <p className="py-10 text-center text-[13px] text-(color:--c-a1968b)">{middleNote}</p>
          ) : roundHere.state === "loading" ? (
            <p className="py-10 text-center text-[13px] text-(color:--c-a1968b)">正在读取…</p>
          ) : roundHere.state === "failed" ? (
            <p role="alert" className="py-10 text-center text-[13px] text-(color:--c-9a5a00)">
              这一轮读不出来：{roundHere.detail}
            </p>
          ) : (
            <RoundView round={roundHere.value} book={threads.state === "ready" ? threads.value.info.book : ""} />
          )}
        </div>
      </div>
    </>
  );
}

const MARK_TONE: Record<RowMark["key"], string> = {
  stopped: "bg-(color:--c-fdf1e6) text-(color:--c-9a5a00)",
  failed: "bg-(color:--c-fdf1e6) text-(color:--c-a66060)",
  compressed: "bg-(color:--c-55483f)/[0.08] text-(color:--c-6b6058)",
  before: "bg-(color:--c-55483f)/[0.08] text-(color:--c-6b6058)",
  not_sent: "bg-(color:--c-55483f)/[0.08] text-(color:--c-6b6058)",
  unrecorded: "bg-(color:--c-55483f)/[0.08] text-(color:--c-6b6058)",
  deleted: "bg-(color:--c-55483f)/[0.08] text-(color:--c-a1968b)",
};

export function Mark({ mark }: { mark: RowMark }) {
  return (
    <span data-debug-mark={mark.key} className={`inline-flex shrink-0 items-center rounded-[5px] px-[5px] text-[11px] leading-[17px] ${MARK_TONE[mark.key]}`}>
      {mark.text}
    </span>
  );
}

/** 列表栏的一轮：上一行「第 N 轮 · 时间」+ 小签，下一行作者那句话（截短）。 */
function RoundRow({ row, on, onPick }: { row: DebugRoundRow; on: boolean; onPick: () => void }) {
  const marks = rowMarks(row);
  return (
    <button
      type="button"
      data-debug-round={row.roundId}
      aria-current={on ? "true" : undefined}
      onClick={onPick}
      className={`relative mx-[10px] flex shrink-0 flex-col gap-[3px] rounded-lg border px-2 py-[6px] text-left ${on ? LIST_ROW_ON : LIST_ROW_OFF}`}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px]">
        <span className={`shrink-0 ${on ? "font-semibold text-(color:--c-38332e)" : "text-(color:--c-4d4540)"}`}>{roundName(row.number)}</span>
        <span className="shrink-0 text-[11.5px] text-(color:--c-a1968b)">{shortTime(row.createdAt)}</span>
        {marks.map((mark) => (
          <Mark key={mark.key} mark={mark} />
        ))}
      </span>
      <span className="min-w-0 truncate text-[13px] text-(color:--c-4d4540)">{row.userMessage.trim() === "" ? "（没有字）" : truncate(row.userMessage, 60)}</span>
    </button>
  );
}

/**
 * 页面最上面那一行「技术信息」（单子第 2 节）：程序版本（服务那一边 `GET /agent/debug/threads` 的 `info.version`，页面这一边打包时记下的那一版；便携版是「日期-提交号」，
 * 开发时是 dev）、后端地址（这一页的请求发到哪）、这本书、这本书的协作记录一共几条对话几轮（其中几轮记下了发出去的内容）。
 */
function TechInfo({ info }: { info: DebugInfo | null }) {
  const backend = new URL(API_BASE, window.location.href).href.replace(/\/$/, "");
  // 这一页自己的版本（打包时设，`staleVersion.ts`）：开发、e2e 没设，写 dev（同服务那一边开发时回的）。
  const page = pageVersion() ?? "dev";
  const version = info === null ? page : info.version === page ? info.version : `服务 ${info.version} · 页面 ${page}`;
  const items: { key: string; label: string; value: string }[] = [
    { key: "version", label: "程序版本", value: version },
    { key: "backend", label: "后端地址", value: backend },
    ...(info === null
      ? []
      : [
          { key: "book", label: "这本书", value: info.book },
          {
            key: "records",
            label: "协作记录",
            value: `${formatCount(info.threadCount)} 条对话 · ${formatCount(info.roundCount)} 轮（${formatCount(info.recordedRoundCount)} 轮记下了发出去的内容）`,
          },
        ]),
  ];
  return (
    <section aria-label="技术信息" data-debug-tech="" className="flex items-start gap-3 border-b border-(color:--c-ece5db) bg-(color:--c-f7f3ee) px-8 py-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-5 gap-y-1 text-[12px] leading-5">
        <b className="shrink-0 font-semibold text-(color:--c-6b6058)">技术信息</b>
        {items.map((item) => (
          <span key={item.key} data-debug-tech-item={item.key} className="min-w-0 break-all text-(color:--c-4d4540)">
            <span className="text-(color:--c-a1968b)">{item.label}</span> {item.value}
          </span>
        ))}
      </div>
      <CopyButton label="复制技术信息" text={() => items.map((item) => `${item.label}：${item.value}`).join("\n")} />
    </section>
  );
}

/** 选中那一轮：抬头（第 N 轮 · 时间 · 记录情况）+ 七段。 */
function RoundView({ round, book }: { round: DebugRound; book: string }) {
  const note = recordedNote(round.recorded, round.recordNote);
  const marks = rowMarks({ ended: round.overview.ended, compressed: false, recorded: round.recorded, deleted: round.deleted });
  return (
    <article aria-label={roundName(round.number)} data-debug-round-view={round.roundId}>
      <header className="mb-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="font-serif text-[24px] font-semibold text-(color:--c-38332e)">{roundName(round.number)}</h1>
          <span className="text-[12.5px] text-(color:--c-a1968b)">{shortTime(round.overview.createdAt)}</span>
          {marks.map((mark) => (
            <Mark key={mark.key} mark={mark} />
          ))}
        </div>
        {note !== null && (
          <p data-debug-record-note="" className="mt-2 rounded-lg bg-(color:--c-f5f1eb) px-3 py-2 text-[12.5px] leading-5 text-(color:--c-6b6058)">
            {note}
          </p>
        )}
      </header>
      <DebugSections round={round} book={book} />
    </article>
  );
}
