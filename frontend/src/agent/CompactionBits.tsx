import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fetchThreadSummary, type ActiveSummary, type ThreadSummaryView, type TightWindow } from "../api/compaction";
import { LAYER } from "../layers";
import { formatTokens } from "../settings/ContextWindowSection";
import { focusables, trapTarget } from "../settings/focusTrap";
import { Glyph } from "../ui";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";
import { useAnsweringThreads } from "./answering";
import { compressThread, shouldHintCompaction, undoThreadCompress, useThreadCompaction } from "./compactionStore";
import { usageCells } from "./roundUsage";

/**
 * 长对话第二步（EXP-BATCH13 单 33 ④ 提示、⑤ 压缩，作者 11-10 批；合同 `contracts/long-chat-2.json`）屏幕上那几样：
 *
 * - 过提示线、而且现在真有能压的轮次（`compressibleRounds > 0`，单子 order-compaction-fix）：对话底下一条「这条对话已经很长了，建议 （图标）压缩 或
 *   ＋ 新对话」（作者原话），两颗都是按钮；正在回答、正在压时「压缩」灰着。
 * - 窗口小到只剩说明（`tightWindow`：固定那一截占了窗口八成以上）：不提示压缩，改说一句窗口太小 +「前往设置」（落到设置里「上下文窗口设置」那一节）。
 * - 抬头那颗「压缩」（`CompressButton`，`CollabPane` 摆）。
 * - 压到的位置一条分隔线「第 1–40 轮已压缩 · 查看摘要 · 撤回压缩」，底下一行压那一下用了多少（同每轮气泡底下那一行，`usageCells`）。屏幕上照旧显示全部轮次。
 * - 摘要只读能看（`SummaryDialog`）：程序整理的一块、AI 归纳的一块。
 * - 正在压：「压缩」写「正在压缩…」灰着，对话底下一句「正在压缩前面的轮次…」。
 * - 最近一次压完不是「换上了」（没什么可压、没明显变短、生成失败……）：说后端给的那一句（`last.detail`）——作者点过「压缩」之后那一次，或者提示条挂着的时候。
 * - 太长失败：那句话 +「压缩」「＋ 新对话」（`TooLongNote`；等压完重发一次那一段在 `CollabThread`）。
 *
 * 文案照 preamble「界面文案用常见软件的说法」；作者的原句照原样落。
 */

/** 作者原话那一句的前半（后面两颗按钮：「压缩」「＋ 新对话」，中间一个「或」）。 */
export const LONG_THREAD_HINT = "这条对话已经很长了，建议";
export const COMPRESS_LABEL = "压缩";
export const COMPRESSING_LABEL = "正在压缩…";
export const NEW_THREAD_LABEL = "＋ 新对话";
export const COMPACTING_NOTE = "正在压缩前面的轮次…";
export const VIEW_SUMMARY_LABEL = "查看摘要";
export const UNDO_COMPRESS_LABEL = "撤回压缩";
export const SUMMARY_TITLE = "压缩摘要";
export const PROGRAM_BLOCK_TITLE = "程序整理";
export const AI_BLOCK_TITLE = "AI 归纳";
export const SUMMARY_LOADING = "加载中…";
/** 窗口太小那一句后面那颗（打开设置，落到「上下文窗口设置」那一节）。 */
export const TIGHT_WINDOW_SETTINGS_LABEL = "前往设置";
/** 太长失败、后台在压：压完会把那一句重发一次（只一次）。 */
export const TOO_LONG_WAITING = "正在压缩前面的轮次，完成后自动重新发送。";

/** 「第 1–40 轮」；只压了一轮是「第 1 轮」。 */
function roundSpan(active: Pick<ActiveSummary, "firstRound" | "lastRound">): string {
  return active.firstRound === active.lastRound ? `第 ${active.firstRound} 轮` : `第 ${active.firstRound}–${active.lastRound} 轮`;
}

/** 「第 1–40 轮已压缩」；只压了一轮是「第 1 轮已压缩」。 */
export function compactedLabel(active: Pick<ActiveSummary, "firstRound" | "lastRound">): string {
  return `${roundSpan(active)}已压缩`;
}

/** 摘要框标题下那一行（单 33 第二步返修 d，作者批的原句）：「以下内容会代替第 1–N 轮发送给 AI」，轮号同分隔线。 */
export function summaryReplacesLine(active: Pick<ActiveSummary, "firstRound" | "lastRound">): string {
  return `以下内容会代替${roundSpan(active)}发送给 AI`;
}

/** 太长 → 自动压缩 → 重发成了以后，失败的那一次收起来，原地留这一行小字（返修 c，作者批的原句）：「已自动压缩第 1–N 轮并重新发送」。 */
export function autoResentLine(active: Pick<ActiveSummary, "firstRound" | "lastRound">): string {
  return `已自动压缩${roundSpan(active)}并重新发送`;
}

/**
 * 窗口太小那一句（单子 order-compaction-fix fe 第 2 条，文案照常见软件、截图给作者定）：「这个模型的上下文窗口为 32k（请求超长后自动调低），每次请求固定要带约
 * 38k 的说明，留给对话的空间很少。」——括号那半句只在窗口是请求超长后自动调低的（`limitSource` 是 `learned`）时有。窗口照设置里那一格的写法（`formatTokens`），
 * 固定那一截取整到 k（前面有「约」）。
 */
export function tightWindowLine(tight: TightWindow): string {
  const learned = tight.limitSource === "learned" ? "（请求超长后自动调低）" : "";
  const fixed = tight.fixed >= 1000 ? `${Math.round(tight.fixed / 1000)}k` : formatTokens(tight.fixed);
  return `这个模型的上下文窗口为 ${formatTokens(tight.limit)}${learned}，每次请求固定要带约 ${fixed} 的说明，留给对话的空间很少。`;
}

/**
 * 压缩没成的那一句（`last.detail`，后端给的人话；前缀由这一侧按 outcome 加）。
 * - `nothing`（没有能压的轮次，单子 order-compaction-fix「补」CONTROL 11-14）：那不是失败，就说后端那一句「暂无可压缩的轮次：之前的对话内容还不多。」，
 *   不带前缀、用平常说明的颜色（`notDoneTone`）。~~「压缩未完成：暂无可压缩的轮次：…」~~。
 * - 其余（failed / mismatch / not_shorter / interrupted）：「压缩未完成：{原因}」，深一点的颜色。
 */
export function compressNotDoneLine(outcome: string, detail: string): string {
  return outcome === "nothing" ? detail : `压缩未完成：${detail}`;
}

/** 那一句的字色：`nothing` 是平常说明那一档灰（同「正在压缩前面的轮次…」），别的是提示条那一档深色。 */
export function notDoneTone(outcome: string): string {
  return outcome === "nothing" ? "text-(color:--c-a0958a)" : "text-(color:--c-8b5716)";
}

const LINK = "text-(color:--c-8b5716) underline-offset-2 transition hover:underline disabled:cursor-default disabled:text-(color:--c-c4bab0) disabled:no-underline";

/**
 * 「压缩」那一颗：抬头一颗（`tone="header"`，同「＋ 新对话」那一种），对话底下提示条、太长失败那一句里各一颗（`tone="inline"`）。正在回答、正在压、
 * 正在发「压缩」/「撤回压缩」、这一条还没说过话（`threadId === null`）时灰着。
 */
export function CompressButton({ threadId, answering, tone }: { threadId: string | null; answering: boolean; tone: "header" | "inline" }) {
  const { length, pending } = useThreadCompaction(threadId);
  const running = length?.compaction.running === true;
  // 同一条对话开了两份、另一个标签正在答这一条（作者 11-20 定「能开两份，在答时另一边等着」）：这一份也灰着（`answering` 只说这一份自己在答）。
  const answeringAnywhere = useAnsweringThreads();
  // 这一页只能看（单子 order-fix-readonly-import）：压缩写进这条对话，按不下去、悬停说那一句。
  const elsewhere = useBookElsewhere();
  const blocked = elsewhere || threadId === null || answering || (threadId !== null && answeringAnywhere.has(threadId)) || running || pending !== null;
  const className =
    tone === "header"
      ? "flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-(color:--c-8b5716) transition hover:bg-(color:--c-efe7db) disabled:cursor-default disabled:text-(color:--c-c4bab0) disabled:hover:bg-transparent"
      : "inline-flex items-center gap-1 rounded-md border border-(color:--c-e0c9a6) bg-white px-2 py-0.5 text-[12px] text-(color:--c-8b5716) transition hover:bg-(color:--c-fff8ee) disabled:cursor-default disabled:border-(color:--c-e6ddd2) disabled:text-(color:--c-c4bab0) disabled:hover:bg-white";
  return (
    <button
      type="button"
      data-compress={tone}
      disabled={blocked}
      title={elsewhere ? elsewhereStep("压缩") : undefined}
      onClick={() => {
        if (threadId !== null) void compressThread(threadId);
      }}
      className={className}
    >
      <Glyph name="compress" className="text-[13px]" />
      {running || pending === "compress" ? COMPRESSING_LABEL : COMPRESS_LABEL}
    </button>
  );
}

function NewThreadButton({ newThread }: { newThread: { blocked: boolean; onNew: () => void } | undefined }) {
  return (
    <button
      type="button"
      data-long-thread-new=""
      disabled={newThread === undefined || newThread.blocked}
      onClick={newThread?.onNew}
      className="inline-flex items-center rounded-md border border-(color:--c-e0c9a6) bg-white px-2 py-0.5 text-[12px] text-(color:--c-8b5716) transition hover:bg-(color:--c-fff8ee) disabled:cursor-default disabled:border-(color:--c-e6ddd2) disabled:text-(color:--c-c4bab0) disabled:hover:bg-white"
    >
      {NEW_THREAD_LABEL}
    </button>
  );
}

/**
 * 对话底下那一块：该提示压缩时那一条（作者原话 + 两颗按钮）、窗口太小那一句（+「前往设置」）、正在压那一句、压缩没成那一句、点「压缩」/「撤回压缩」没发出去
 * 那一句。都没有就不画。`onOpenContextSettings`：「前往设置」那一下（`CollabThread` 开设置框、落到「上下文窗口设置」）；没给就不画那一颗。
 */
export function LongThreadNotes({
  threadId,
  answering,
  newThread,
  onOpenContextSettings,
}: {
  threadId: string | null;
  answering: boolean;
  newThread: { blocked: boolean; onNew: () => void } | undefined;
  onOpenContextSettings?: () => void;
}) {
  const { length, error, clickedAt } = useThreadCompaction(threadId);
  if (threadId === null || length === null) return error === null ? null : <p className="text-[12px] leading-5 text-(color:--c-8b5716)">{error}</p>;
  const running = length.compaction.running;
  const over = shouldHintCompaction(length);
  const tight = length.tightWindow;
  const last = length.compaction.last;
  // 按时刻比，不按字串比：后端的 `at` 和本机记的那一刻写法（时区、毫秒）不一定一样。
  const clickedThisTime = clickedAt !== null && last !== null && Date.parse(last.at) >= Date.parse(clickedAt) - 1000;
  const notDone =
    !running && last !== null && last.outcome !== "replaced" && last.detail !== null && (over || clickedThisTime)
      ? { outcome: last.outcome, detail: last.detail }
      : null;
  if (!over && tight === null && !running && notDone === null && error === null) return null;
  return (
    <div data-long-thread="" className="space-y-1.5">
      {over && (
        <div data-long-thread-hint="" className="flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-xl border border-(color:--c-e0c9a6) bg-(color:--c-fbf3e6) px-3 py-2 text-[12px] leading-5 text-(color:--c-8b5716)">
          <span>{LONG_THREAD_HINT}</span>
          <CompressButton threadId={threadId} answering={answering} tone="inline" />
          <span>或</span>
          <NewThreadButton newThread={newThread} />
        </div>
      )}
      {tight !== null && (
        <div data-tight-window={tight.limitSource} className="flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-xl border border-(color:--c-e0c9a6) bg-(color:--c-fbf3e6) px-3 py-2 text-[12px] leading-5 text-(color:--c-8b5716)">
          <span>{tightWindowLine(tight)}</span>
          {onOpenContextSettings !== undefined && (
            <button
              type="button"
              data-tight-window-settings=""
              onClick={onOpenContextSettings}
              className="inline-flex items-center rounded-md border border-(color:--c-e0c9a6) bg-white px-2 py-0.5 text-[12px] text-(color:--c-8b5716) transition hover:bg-(color:--c-fff8ee)"
            >
              {TIGHT_WINDOW_SETTINGS_LABEL}
            </button>
          )}
        </div>
      )}
      {running && (
        <p role="status" data-long-thread-running="" className="text-[12px] leading-5 text-(color:--c-8d8277)">
          {COMPACTING_NOTE}
        </p>
      )}
      {notDone !== null && (
        <p role="status" data-long-thread-not-done={notDone.outcome} className={`text-[12px] leading-5 ${notDoneTone(notDone.outcome)}`}>
          {compressNotDoneLine(notDone.outcome, notDone.detail)}
        </p>
      )}
      {error !== null && (
        <p role="status" data-long-thread-error="" className="text-[12px] leading-5 text-(color:--c-8b5716)">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * 压到的位置那一条分隔线（`active.lastRoundId` 那一轮后面，`RoundList` 摆）：「第 1–40 轮已压缩 · 查看摘要 · 撤回压缩」，底下一行压那一下用了多少
 * （同每轮气泡底下那一行：↑ · ↓ · 缓存；服务商没报的格子不画，都没报整行不画）。
 */
export function CompactedDivider({ threadId, active }: { threadId: string; active: ActiveSummary }) {
  const { pending } = useThreadCompaction(threadId);
  const elsewhere = useBookElsewhere();
  const [viewing, setViewing] = useState(false);
  const cells = usageCells({
    requests: 1,
    inputTokens: active.inputTokens,
    outputTokens: active.outputTokens,
    cacheReadTokens: active.cacheReadTokens,
    cacheWriteTokens: null,
    elapsedMs: null,
    firstTokenMs: null,
    tps: null,
  });
  return (
    <div data-compacted-divider="" data-compacted-through={active.lastRound} className="py-1">
      <div className="flex items-center gap-2 text-[12px] leading-5 text-(color:--c-8d8277)">
        <span aria-hidden className="h-px flex-1 bg-(color:--c-e0d6ca)" />
        <span data-compacted-label="">{compactedLabel(active)}</span>
        <span aria-hidden>·</span>
        <button type="button" data-compacted-view="" className={LINK} onClick={() => setViewing(true)}>
          {VIEW_SUMMARY_LABEL}
        </button>
        <span aria-hidden>·</span>
        <button
          type="button"
          data-compacted-undo=""
          className={LINK}
          disabled={pending !== null || elsewhere}
          title={elsewhere ? elsewhereStep("撤回压缩") : undefined}
          onClick={() => void undoThreadCompress(threadId)}
        >
          {UNDO_COMPRESS_LABEL}
        </button>
        <span aria-hidden className="h-px flex-1 bg-(color:--c-e0d6ca)" />
      </div>
      {cells.length > 0 && (
        <p data-compacted-usage="" className="mt-0.5 flex flex-wrap justify-center gap-x-1.5 text-[11px] leading-4 text-(color:--c-8d8277) tabular-nums">
          {cells.map((cell, index) => (
            <span key={cell.key} className="flex gap-x-1.5">
              {index > 0 && <span aria-hidden>·</span>}
              <span data-usage-cell={cell.key} title={cell.title}>
                {cell.text}
              </span>
            </span>
          ))}
        </p>
      )}
      {viewing && <SummaryDialog threadId={threadId} onClose={() => setViewing(false)} />}
    </div>
  );
}

type SummaryLoad = { kind: "loading" } | { kind: "ok"; summary: ThreadSummaryView } | { kind: "failed"; detail: string };

/**
 * 摘要只读能看：程序整理的那一块（作者原话逐字、读过什么、提议、方向 / 交接单 / 全自动）、AI 归纳的那一块。长相照仓库里那几个框（遮罩 + 白卡），
 * Esc、点遮罩、「关闭」都关；Tab 圈在框里；关掉焦点还给打开之前在的地方。
 */
function SummaryDialog({ threadId, onClose }: { threadId: string; onClose: () => void }) {
  const [load, setLoad] = useState<SummaryLoad>({ kind: "loading" });
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let alive = true;
    void fetchThreadSummary(threadId).then((answered) => {
      if (!alive) return;
      setLoad(answered.ok ? { kind: "ok", summary: answered.value } : { kind: "failed", detail: answered.failure.detail });
    });
    return () => {
      alive = false;
    };
  }, [threadId]);

  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (dialog === null) return;
      const target = trapTarget(focusables(dialog), document.activeElement, event.shiftKey);
      if (target === null) return;
      event.preventDefault();
      target.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <div data-summary-dialog="" className={`fixed inset-0 ${LAYER.modal} grid place-items-center bg-(color:--c-172c2a)/35 p-6 backdrop-blur-[2px]`} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={SUMMARY_TITLE}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[80vh] w-[560px] max-w-full flex-col rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl"
      >
        {/*
          标题下一行说这份摘要拿去替哪几轮（返修 d）。~~标题右边「第 a–b 轮已压缩」~~：和这一行说的是同一个轮号，留一处。
        */}
        <div className="border-b border-(color:--c-e6ddd2) px-6 py-4">
          <div className="font-serif text-[15px] font-semibold text-(color:--c-273331)">{SUMMARY_TITLE}</div>
          {load.kind === "ok" && (
            <p data-summary-replaces="" className="mt-1 text-[12px] leading-5 text-(color:--c-8d8277)">
              {summaryReplacesLine(load.summary)}
            </p>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 text-[13px] leading-6 text-(color:--c-3f3934)">
          {load.kind === "loading" && <p className="text-(color:--c-a0958a)">{SUMMARY_LOADING}</p>}
          {load.kind === "failed" && <p className="text-(color:--c-8b5716)">加载失败：{load.detail}</p>}
          {load.kind === "ok" && (
            <div className="space-y-4">
              <section data-summary-block="program">
                <h3 className="mb-1 text-[12px] font-medium text-(color:--c-8d8277)">{PROGRAM_BLOCK_TITLE}</h3>
                <div className="whitespace-pre-wrap break-words">{load.summary.programBlock}</div>
              </section>
              {load.summary.aiBlock.trim() !== "" && (
                <section data-summary-block="ai">
                  <h3 className="mb-1 text-[12px] font-medium text-(color:--c-8d8277)">{AI_BLOCK_TITLE}</h3>
                  <div className="whitespace-pre-wrap break-words">{load.summary.aiBlock}</div>
                </section>
              )}
            </div>
          )}
        </div>
        <div className="flex justify-end border-t border-(color:--c-e6ddd2) px-6 py-3">
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
          >
            关闭
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * 太长失败那一句底下（`CollabThread` 摆在最后一轮下面）：后台在压、压完自动重发一次时说一句；重发过还是太长（或者这次没压成）时给「压缩」「＋ 新对话」两颗。
 * 那句话本身在那一轮的「无响应」里（`RUN_ERROR_SENTENCES.thread_too_long`）。
 */
export function TooLongNote({
  phase,
  threadId,
  answering,
  newThread,
}: {
  phase: "waiting" | "gave_up";
  threadId: string | null;
  answering: boolean;
  newThread: { blocked: boolean; onNew: () => void } | undefined;
}) {
  if (phase === "waiting") {
    return (
      <p role="status" data-thread-too-long="waiting" className="text-[12px] leading-5 text-(color:--c-a0958a)">
        {TOO_LONG_WAITING}
      </p>
    );
  }
  return (
    <div data-thread-too-long="gave_up" className="flex flex-wrap items-center gap-1.5">
      <CompressButton threadId={threadId} answering={answering} tone="inline" />
      <NewThreadButton newThread={newThread} />
    </div>
  );
}
