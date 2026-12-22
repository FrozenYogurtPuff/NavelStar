import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import {
  createHistoryVersion,
  CURRENT_BOOK,
  deleteHistoryVersion,
  fetchChapterHistoryVersion,
  fetchHistoryCurrent,
  fetchRestoreImpact,
  listHistoryVersions,
  renameHistoryVersion,
  restoreHistoryVersion,
  takeBackChapter,
  type ChapterHistoryDetail,
  type Fetched,
  type HistoryCurrent,
  type HistoryRestoreImpact,
  type HistoryChange,
  type HistoryRestoreResponse,
  type WriteFailure,
  restoreDeletionBatch,
  restoreTombstone,
} from "../api/writes";
import { batchUndoFailedLine, noteRestoredElsewhere } from "./deleteUndo";
import { UNDO_CONFIRM } from "../agent/ChangeListPanel";
import { askBlockedNow, useAskBlocked } from "../agent/roundRunning";
import { DeletionDetail, DeletionRow } from "./DeletionTimeline";
import { useDeletionFeed, type DeletionFeed } from "./deletionFeed";
import {
  NO_DELETIONS,
  TIMELINE_SEARCH_PLACEHOLDER,
  deletionTitle,
  mergeTimeline,
  RESTORE_FAILED,
  batchRestoredLine,
  isBatchDeletion,
  restoredLine,
  sectionCountLine,
  type TimelineDeletion,
} from "./timeline";
import { useLiveLock, useOptionalSession } from "../session";
import { blockedBefore, settleBeforeLeaving } from "../packages/library";
import { LeaveBlockedNotice } from "../packages/LeaveNotice";
import { focusables, trapTarget } from "../settings/focusTrap";
import { Glyph } from "../ui";
import { chapterLabel } from "../model";
import { usePageMemoryPeek, usePageMemoryWrite, useRemembered, useRestorePageScroll } from "../pageMemory";
import { firstChar, type StripItem, type StripList } from "../tabs/ListStrip";
import { LeftRail, useRailInStrip } from "../variants/LeftRail";
import { ListHead, ListSearch, ListSegments } from "../variants/ListSkeleton";
import { useHistoryRequest } from "./itemHistoryRequest";
import { buildItemGroups, itemKey, ItemRestoreButton, ItemTimeline, ItemTree, openWordOf } from "./ItemHistoryPage";
import {
  TAKE_BACK_CHAPTER,
  chapterRestoreConfirmView,
  chapterTakeBackOutcomeMessage,
  chapterTakeBackView,
} from "./chapterVersions";
import { ChangeSection } from "./ChangeSection";
import { TakeBackDialog } from "./TakeBackDialog";
import {
  CHANGE_FILTERS,
  COMPARE_FILTERED_EMPTY,
  NO_COMPARE_FILTER,
  filtering,
  TAKE_BACK_ITEM,
  type CompareFilter,
  type HistoryKind as HistoryKindName,
  type ItemVersion,
} from "./itemTakeBack";
import {
  currentSummaryLine,
  KIND_WORD,
  NO_CHANGES,
  NO_CHANGES_TO_RESTORE,
  SECTION_TITLE,
  sectionStatusSentence,
  summaryLine,
  type SummaryLine,
} from "./historyChanges";
import {
  actionFailedLine,
  canSave,
  clockLabel,
  defaultSaveLabel,
  failedLine,
  fullClock,
  historyListView,
  HISTORY_TITLE,
  isManual,
  reasonOf,
  RETENTION_NOTE,
  restoreConfirmView,
  restoreOutcomeMessage,
  RESTORE_REASSURANCE,
  rowClock,
  saveOutcomeMessage,
  sourceTag,
  versionTitle,
  type HistoryFilter,
  type HistoryRow,
} from "./versions";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";

/**
 * 作品级的「历史版本」面板（2026-09-30 重做）。
 *
 * 作者 09-30 原话和整份设计在 `docs/history-redesign.md`。H2a 那一步：宽模态、左列表右详情（可视区窄于 760px 时单栏，
 * 点一行进详情、左上「←」回列表）；列表**不按来源分组、不折叠**，按日期分段、段抬头吸顶，第一行永远是「当前」；顶上一颗
 * 「手动保存」，就地起名；详情里「还原到这一份」，还原之后面板不关。H2b 这一步（后端 H1 的摘要 / 对照）：每一行名字下面
 * 一行「改了什么」、「当前」那一行比最近一份多了什么、详情里按类分块的清单和逐字对照、「和当前比」、「本章」筛选和「只拿
 * 回这一章」（原「本章历史」那具抽屉的本事，抽屉拆了）、手动那几份改名 / 删除。
 *
 * **判断不在这里。** 哪些排在上面、一段叫什么、一行显示什么时间、签上写什么、确认框该说什么、失败该说什么在
 * `versions.ts`；每一份改了什么怎么说在 `historyChanges.ts`；那一份里有没有这一章、拿回来说什么在 `chapterVersions.ts`。
 * 这个文件只负责取数、把结果交给那些函数、把它们的答案画出来，再加上面板自己的交互状态（选中哪一行、单栏时在看列表还是
 * 详情、起名框开没开、哪一个确认框开着）。
 *
 * 防混（design 第 6 节）：这是**作品级**的一个入口（顶栏作品菜单、正文按钮条 ▤），**不出现在世界观页面内**；行上和时间那一格
 * 用真实时钟；「还原」这个动词只在这里出现（一章正文那一颗叫「只拿回这一章」）；不单独用「版本」二字
 * （`HistoryPanel.test.tsx` 扫每一屏）。
 */

/** 筛选那一行每一颗：不收缩、不省略（作者 11-14「上面四个选项卡显示不全」；「本章」那一档 11-15 拿掉以后三颗都是这样）。 */
const FIXED_FILTER_TAB = "shrink-0 whitespace-nowrap";

/** 一章：「本章」筛选的那一章、详情里点开的那一章。`label` 是「第3章 青绫纸」（`model.ts` 的 `chapterLabel` 那一种）。 */
export type ChapterRef = { id: string; label: string };

/** 开着的那一个确认框。一次只有一个；Esc 先收它，Tab 圈在它里面。 */
type Confirming =
  | {
      kind: "restore";
      version: HistoryRow;
      /** `null` 表示预检还没回来。 */
      impact: Fetched<HistoryRestoreImpact> | null;
    }
  | { kind: "delete"; version: HistoryRow }
  | {
      kind: "takeBack";
      /** 拿回哪一份（全书那一行，或单项那一格——两边只要这几样）。 */
      version: VersionRef;
      chapter: ChapterRef;
      /** 那一份里这一章的正文（`chapterTakeBackView` 判过 `ready` 才拿得到）。 */
      text: string;
      /** 屏幕上这一章此刻的样子，草稿优先——确认框要说「现在的多少字会被覆盖」。 */
      currentText: string;
    };

/**
 * 「只恢复当前项」拿章时那一份（作者 11-15 批的单子：「只拿回这一章」并进单项 · 章的「只恢复当前项」）：全书列表那一行（`HistoryRow`）和单项那一格
 * （`ItemVersion`，`id` 是 `versionId`）都给得出这几样，确认框、回执只用它们。
 */
type VersionRef = { id: string; createdAt: string; source: HistoryRow["source"]; label: string };

/** 起名框开在哪一颗「手动保存」下面：顶栏那颗，或者选中「当前」时详情底部那颗。一次只开一个。 */
type Naming = { origin: "header" | "detail"; label: string };

/** 面板上那几档筛选：存档那几档（`HistoryFilter`）外加「删除」（单 31 第一步）。 */
type PanelFilter = HistoryFilter | "deleted";

/** 列表里一行的 DOM id（`aria-activedescendant` 指它）。「当前」那一行不是存下来的一份，没有 id，用一个固定的。 */
const optionDomId = (id: string | null) => `history-row-${id ?? "current"}`;

/**
 * 淡色小签。颜色照 `ui.tsx` 的 `Tag` 那两档（`paper` 是来源、`accent` 是「未保存」），只是缩到行里放得下的尺寸——
 * **不新造色**。
 */
function Chip({ children, tone = "paper" }: { children: ReactNode; tone?: "paper" | "accent" }) {
  const tones = {
    paper: "bg-(color:--c-55483f)/[0.08] text-(color:--c-55483f)/70",
    accent: "bg-(color:--c-f4b942)/20 text-(color:--c-9a5a00)",
  };
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-1.5 text-[11px] leading-[18px] ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

/** 手动保存的那几行名字后面的别针：这一份一直留着（不参加自动清理）。 */
function Pin() {
  return (
    <span title="手动保存的版本一直保留" className="inline-flex shrink-0 text-[12px] text-(color:--c-b07a2e)">
      <Glyph name="pin" />
      <span className="sr-only">一直保留</span>
    </span>
  );
}

/** 一份存下来的，名字后面那一串：来源小签（名字就是那个词时不画）+ 手动的那枚别针。 */
function Marks({ version }: { version: HistoryRow }) {
  const tag = sourceTag(version);
  return (
    <>
      {tag !== null && <Chip>{tag}</Chip>}
      {isManual(version) && <Pin />}
    </>
  );
}

/**
 * 名字下面那一行摘要：灰色、一行、超出省略（`truncate`）；数字 `tabular-nums`。「和上一份没有差别」那几种再淡一档。
 * 默认主题对比度单（CONTRAST，11-25）：淡的那一档到 3:1 最浅是 8d8277，平时那一档跟着深一格到 81766d，「再淡一档」还在。
 * 行首和名字对齐（左边让出时间那一格）。
 */
function SummaryText({ line }: { line: SummaryLine | null }) {
  if (line === null) return null;
  return (
    <span
      data-row-summary
      className={`mt-0.5 block truncate pl-12 text-[12px] tabular-nums ${
        line.faint ? "text-(color:--c-8d8277)" : "text-(color:--c-81766d)"
      }`}
    >
      {line.text}
    </span>
  );
}

function Row({
  version,
  selected,
  onPick,
}: {
  version: HistoryRow;
  selected: boolean;
  onPick: () => void;
}) {
  return (
    <div
      role="option"
      id={optionDomId(version.id)}
      aria-selected={selected}
      data-version-id={version.id}
      onClick={onPick}
      // `scroll-mt`：键盘走到一行时 `scrollIntoView` 把它送进可视区，吸顶的日期抬头会盖住顶上那一截，留出抬头的高度。
      className={`mx-2 block scroll-mt-9 rounded-lg px-2.5 py-2 transition ${
        selected ? "bg-white ring-1 ring-(color:--c-e6d8c2)" : "cursor-pointer hover:bg-white/70"
      }`}
    >
      <span className="flex items-center gap-2">
        {/* 真实时钟，只写时分；日期在段抬头上。版本轴那边用的是时间点名，两者靠词形分开。 */}
        <span data-row-clock className="w-10 shrink-0 text-[12px] tabular-nums text-(color:--c-8d8277)">
          {rowClock(version.createdAt)}
        </span>
        <span data-row-title className="min-w-0 truncate text-[13px] text-(color:--c-3f3934)">
          {versionTitle(version)}
        </span>
        <Marks version={version} />
      </span>
      {/* 摘要还没回来（刚存下、当场插进来的那一行）就先不画——编一句「没有差别」是假话。 */}
      <SummaryText line={version.summary === null ? null : summaryLine(version.summary)} />
    </div>
  );
}

/**
 * 列表最下面「加载更早的记录」（EXP-BATCH45 第 2 条）：列着的那一串删除条目还有更早的（`nextBefore`）才有。点了接着往下取一页，读着时按不下去、写「正在加载…」；
 * 没读成，上面说一句为什么，这一颗还在，再点就是重试。文案照常见软件（preamble）。
 */
function LoadOlder({ feed, onLoad }: { feed: DeletionFeed; onLoad: () => void }) {
  return (
    <div data-history-load-older="" className="px-4 pt-3">
      {feed.failure !== null && (
        <p role="status" className="mb-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[12px] leading-5 text-(color:--c-9a5a00)">
          {failedLine("加载更早的记录失败：", reasonOf(feed.failure))}
        </p>
      )}
      <button type="button" disabled={feed.loading} aria-busy={feed.loading || undefined} onClick={onLoad} className={`w-full ${COMPACT_TAKE_BACK}`}>
        {feed.loading ? "正在加载…" : "加载更早的记录"}
      </button>
    </div>
  );
}

/** 读取中：几条灰条，不是一句「正在读…」（单子第 7 条）。读屏那一句藏在列表的 `aria-busy` 和这一行隐形字里。 */
function Skeleton() {
  const widths = ["w-40", "w-28", "w-48", "w-32", "w-44"];
  return (
    <div aria-hidden="true" data-history-skeleton className="px-4 pt-3">
      <div className="mb-3 h-3 w-12 rounded bg-(color:--c-ece5dc) motion-safe:animate-pulse" />
      {widths.map((width, index) => (
        <div key={index} className="flex items-center gap-3 py-2.5">
          <div className="h-3 w-9 shrink-0 rounded bg-(color:--c-ece5dc) motion-safe:animate-pulse" />
          <div className={`h-3 ${width} rounded bg-(color:--c-ece5dc) motion-safe:animate-pulse`} />
        </div>
      ))}
    </div>
  );
}

/**
 * 起名框：按下「手动保存」就地展开，默认名字已经填好、全选着——直接回车就存，想改名就直接打字把它盖掉。Esc 收起、一个请求
 * 都不发（Esc 由面板那一层统一接，见 `onKeyDown`）。空名字存不了（`canSave`，后端也拒收）。
 */
function SaveForm({
  label,
  busy,
  onChange,
  onSubmit,
  onCancel,
}: {
  label: string;
  busy: boolean;
  onChange: (label: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <form
      data-save-form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <label htmlFor="history-save-label" className="block text-[12px] text-(color:--c-8d8277)">
        版本名称
      </label>
      <input
        id="history-save-label"
        ref={input}
        value={label}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1.5 w-full rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-2 text-[13px] text-(color:--c-3f3934) outline-none transition focus:border-(color:--c-c59a62)"
      />
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-3 py-1.5 text-[12px] text-(color:--c-8d8277) transition hover:bg-(color:--c-f5f1eb)"
        >
          取消
        </button>
        <button
          type="submit"
          disabled={!canSave(label) || busy}
          className="rounded-lg bg-(color:--c-172c2a) px-3.5 py-1.5 text-[12px] text-(color:--c-f6e7b0) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
        >
          {busy ? "正在保存…" : "保存"}
        </button>
      </div>
    </form>
  );
}

/** 「手动保存」那颗主按钮。顶栏一颗、选中「当前」时详情底部一颗，长相和旧面板的「存一份」同一种（深底）。 */
function SaveButton({
  origin,
  open,
  disabled = false,
  hint,
  buttonRef,
  onClick,
}: {
  /** `header`：列表栏页头那一颗（列表栏骨架的主按钮那一身，作者 11-15 批的历史页）；`detail`：选中「当前」时详情底部那一颗。 */
  origin: Naming["origin"];
  open: boolean;
  disabled?: boolean;
  /** 灰掉时悬停说为什么。 */
  hint?: string;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-save-origin={origin}
      aria-expanded={open}
      disabled={disabled}
      title={disabled ? hint : undefined}
      onClick={onClick}
      className={
        origin === "header"
          ? "inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-(color:--c-e6d3ae) bg-(color:--c-fbf3e6) px-[9px] text-[12px] text-(color:--c-8b5716) shadow-sm transition-colors hover:bg-(color:--c-fdf7ec) disabled:cursor-not-allowed disabled:opacity-50"
          : "shrink-0 rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition hover:bg-(color:--c-22403c) disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
      }
    >
      手动保存
    </button>
  );
}

/**
 * 确认框的壳：盖住整张面板的一层、居中一张卡、底部「取消」+ 一颗动作钮。**焦点默认落在「取消」**——回车不会一下子把整部
 * 作品换掉、删掉一份、盖掉一章；Tab 圈在它里面（`onKeyDown`）。三种确认（还原、删除这一份、只拿回这一章）共用这一个。
 */
function Dialog({
  label,
  dialogRef,
  children,
  action,
  onCancel,
}: {
  label: string;
  dialogRef: RefObject<HTMLDivElement | null>;
  children: ReactNode;
  /** `null`：这一屏只有「取消」（预检说不能还原、还在读的那几种）。 */
  action: { text: string; disabled: boolean; danger?: boolean; onClick: () => void } | null;
  onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className="absolute inset-0 z-30 grid place-items-center bg-(color:--c-172c2a)/35 p-6"
    >
      <div className="w-[420px] max-w-full rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) p-6 shadow-2xl">
        {children}
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancel}
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
          >
            取消
          </button>
          {action !== null && (
            <button
              type="button"
              disabled={action.disabled}
              onClick={action.onClick}
              className={`rounded-lg px-4 py-2 text-[13px] transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec) ${
                action.danger === true ? "bg-(color:--c-9c4c4c) text-white" : "bg-(color:--c-172c2a) text-(color:--c-f6e7b0)"
              }`}
            >
              {action.text}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function RestoreDialog({
  impact,
  now,
  restoring,
  liveLocked,
  dialogRef,
  onCancel,
  onConfirm,
}: {
  impact: Fetched<HistoryRestoreImpact> | null;
  now: Date;
  restoring: boolean;
  /** 问着的时候 live 亮起来了：「还原」跟着灰下去，说为什么。 */
  liveLocked: boolean;
  dialogRef: RefObject<HTMLDivElement | null>;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const view = restoreConfirmView(impact, now);
  return (
    <Dialog
      label="还原确认"
      dialogRef={dialogRef}
      onCancel={onCancel}
      action={
        view.state === "ready"
          ? {
              text: restoring ? "正在还原…" : "还原",
              disabled: !view.canRestore || restoring || liveLocked,
              onClick: onConfirm,
            }
          : null
      }
    >
      {view.state === "loading" && <p className="text-[13px] text-(color:--c-6b6058)">正在检查此版本…</p>}
      {(view.state === "gone" || view.state === "unavailable") && (
        <p className="text-[13px] leading-6 text-(color:--c-6b6058)">{view.message}</p>
      )}
      {view.state === "ready" && (
        <>
          <p className="text-[14px] leading-6 text-(color:--c-3f3934)">{view.prompt}</p>
          {view.warning === null ? (
            <p className="mt-2 text-[13px] leading-6 text-(color:--c-8d8277)">{RESTORE_REASSURANCE}</p>
          ) : (
            <p className="mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-6 text-(color:--c-9a5a00)">
              {view.warning}
            </p>
          )}
          {liveLocked && <LiveLockedReason what="还原" className="mt-2" />}
        </>
      )}
    </Dialog>
  );
}

/**
 * live mode 正画着 diff 时，还原、拿回这一章按不下去，旁边那一句（`liveLockedStep`）。翻列表、看改了什么、和当前比、手动保存、
 * 改名、删一份都照常：它们不换掉作品。
 */
function LiveLockedReason({ what, className = "" }: { what: string; className?: string }) {
  const lock = useLiveLock();
  return (
    <p data-live-locked-reason="" className={`text-[12px] leading-5 text-(color:--c-a1968b) ${className}`}>
      {lock.step(what)}
    </p>
  );
}

/**
 * 一份存下的东西的详情（H2b 那一半都在这里）：抬头（名字——手动的点它就地改名、完整时间、来源小签、「和当前比」）、
 * 「改了什么」那一节、底部（手动的「删除这一份」、「只拿回这一章」、「还原到这一份」）。
 *
 * 用 `key={row.id}` 挂：换一行就是一张新的详情，「和当前比」、点开的那几条、改名框都不带过去。
 */
function VersionDetail({
  row,
  liveLocked,
  generation,
  onRename,
  onAskDelete,
  onAskRestore,
  compare,
  onCompare,
  onTakeBackItem,
  onItemHistory,
}: {
  row: HistoryRow;
  /** live mode 正画着 diff：底部「还原到这一份」灰着，底下说为什么（~~「只拿回这一章」~~那一颗挪到单项 · 章那一格）。 */
  liveLocked: boolean;
  /** 面板每做成一次改动（存、还原、拿回、改名、删除）加一：清单、那一份里这一章的正文都重读。 */
  generation: number;
  onRename: (label: string) => Promise<boolean>;
  onAskDelete: () => void;
  onAskRestore: () => void;
  /** 比对清单的筛选（单 31 第二步 ③：在这一份里按名字搜、只看哪一种变化、哪一类）。 */
  compare: CompareFilter;
  onCompare: (next: CompareFilter) => void;
  /** 清单里点开的那一条「只拿回这一样」（这一份里的样子）。 */
  onTakeBackItem: (target: { kind: HistoryKindName; id: string }) => void;
  /** 清单里点开的那一条「此项历史 ›」：切到单项、选中那一样（作者 11-15 批的单子）。 */
  onItemHistory: (change: HistoryChange) => void;
}) {
  // 这一页只能看（单子 order-fix-readonly-import）：判锁的那几颗按钮灰着、悬停说那一句。
  const elsewhere = useBookElsewhere();
  const manual = isManual(row);
  const [comparing, setComparing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (draft === null) return;
    renameInput.current?.focus();
    renameInput.current?.select();
    // 只在打开的那一下聚焦，打字时不抢。
  }, [draft === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const commitRename = async () => {
    if (draft === null) return;
    // 空的不存（后端也拒收全空白的名字），收起就是。
    if (!canSave(draft)) {
      setDraft(null);
      return;
    }
    if (draft.trim() === versionTitle(row)) {
      setDraft(null);
      return;
    }
    if (await onRename(draft.trim())) setDraft(null);
  };


  const summary = row.summary;
  const section = comparing ? (
    summary !== null && summary.status === "missing" ? (
      <p className="mt-6 text-[13px] text-(color:--c-978c82)">此版本的文件已不存在，无法比较还原后的变化。</p>
    ) : (
      <ChangeSection
        key={`restore:${generation}`}
        from={CURRENT_BOOK}
        to={row.id}
        direction="restore"
        title={SECTION_TITLE.restore}
        emptySentence={filtering(compare) ? COMPARE_FILTERED_EMPTY : NO_CHANGES_TO_RESTORE}
        filter={compare}
        onTakeBack={onTakeBackItem}
        onItemHistory={onItemHistory}
      />
    )
  ) : summary === null ? (
    <p className="mt-6 text-[13px] text-(color:--c-978c82)">刚保存，正在比较此版本的修改…</p>
  ) : summary.status !== "ok" ? (
    <section aria-label={SECTION_TITLE.since} className="mt-6">
      <h4 className="text-[12px] font-semibold text-(color:--c-766b60)">{SECTION_TITLE.since}</h4>
      <p className="mt-3 text-[13px] text-(color:--c-a1968b)">{sectionStatusSentence(summary.status)}</p>
    </section>
  ) : (
    <ChangeSection
      key={`since:${generation}`}
      from={summary.baseId ?? ""}
      to={row.id}
      direction="since"
      title={SECTION_TITLE.since}
      emptySentence={filtering(compare) ? COMPARE_FILTERED_EMPTY : NO_CHANGES}
      filter={compare}
      onTakeBack={onTakeBackItem}
      onItemHistory={onItemHistory}
    />
  );

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-7">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {draft !== null ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void commitRename();
                }}
              >
                <input
                  ref={renameInput}
                  aria-label="版本的新名称"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    // Esc 只收改名框：拦在这里，面板那一层（`document` 上）的 Esc 不再往下关东西。
                    event.preventDefault();
                    event.stopPropagation();
                    setDraft(null);
                    renameButton.current?.focus();
                  }}
                  onBlur={() => void commitRename()}
                  className="w-full rounded-lg border border-(color:--c-c59a62) bg-white px-2.5 py-1 font-serif text-[20px] font-semibold text-(color:--c-273331) outline-none"
                />
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {manual ? (
                  <h3 className="min-w-0 break-words font-serif text-[20px] font-semibold text-(color:--c-273331)">
                    <button disabled={elsewhere}
                      ref={renameButton}
                      type="button"
                      title={elsewhere ? elsewhereStep("改这一份") : "点击重命名"}
                      aria-label={`重命名：${versionTitle(row)}`}
                      onClick={() => setDraft(versionTitle(row))}
                      className="rounded-md text-left decoration-(color:--c-d8cfc4) decoration-dotted underline-offset-4 transition hover:underline"
                    >
                      {versionTitle(row)}
                    </button>
                  </h3>
                ) : (
                  <h3 className="min-w-0 break-words font-serif text-[20px] font-semibold text-(color:--c-273331)">
                    {versionTitle(row)}
                  </h3>
                )}
                <Marks version={row} />
              </div>
            )}
            <p className="mt-1 text-[13px] tabular-nums text-(color:--c-8d8277)">{fullClock(row.createdAt)}</p>
          </div>
          <button
            type="button"
            aria-pressed={comparing}
            onClick={() => setComparing(!comparing)}
            className={`mt-1 shrink-0 rounded-full border px-3 py-1 text-[12px] transition ${
              comparing
                ? "border-transparent bg-(color:--c-172c2a) text-(color:--c-f6e7b0)"
                : "border-(color:--c-e3d9cc) bg-white text-(color:--c-75695f) hover:border-(color:--c-d1c2ae)"
            }`}
          >
            和当前比
          </button>
        </div>
        {/*
          比对清单筛选（单 31 第二步 ③）：在这一份里按名字搜、只看哪一种变化、哪一类。~~按名字搜跟面板上头那一格~~：那一格筛的是时间线，搜一个
          卡名会把正看着的这一份从列表里筛掉、右边跳回「当前」。
        */}
        <div data-compare-filter="" className="mt-6 flex flex-wrap items-center gap-2">
          <input
            type="search"
            data-compare-search=""
            aria-label="在此版本中搜索"
            placeholder="在此版本中搜索"
            value={compare.q}
            onChange={(event) => onCompare({ ...compare, q: event.target.value })}
            className="w-[160px] rounded-lg border border-(color:--c-e1d8ce) bg-white px-2.5 py-1 text-[12px] text-(color:--c-3f3934) outline-none focus:border-(color:--c-b9a98f)"
          />
          <div role="group" aria-label="只看" className="inline-flex rounded-lg bg-(color:--c-ece5dc) p-0.5">
            {CHANGE_FILTERS.map((one) => {
              const on = one.key === "all" ? compare.change.length === 0 : compare.change.includes(one.key);
              return (
                <button
                  key={one.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onCompare({ ...compare, change: one.key === "all" ? [] : [one.key] })}
                  className={`rounded-md px-2.5 py-0.5 text-[12px] transition ${on ? "bg-white text-(color:--c-3f3934) shadow-sm" : "text-(color:--c-766b60) hover:text-(color:--c-3f3934)"}`}
                >
                  {one.label}
                </button>
              );
            })}
          </div>
          <select
            aria-label="只看哪一类"
            value={compare.kinds[0] ?? ""}
            onChange={(event) => onCompare({ ...compare, kinds: event.target.value === "" ? [] : [event.target.value as HistoryKindName] })}
            className="rounded-lg border border-(color:--c-e1d8ce) bg-white px-2 py-1 text-[12px] text-(color:--c-5c554e)"
          >
            <option value="">所有类</option>
            {(Object.keys(KIND_WORD) as HistoryKindName[]).map((kind) => (
              <option key={kind} value={kind}>
                {KIND_WORD[kind]}
              </option>
            ))}
          </select>
        </div>
        {section}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-(color:--c-ece5dc) px-8 py-4">
        {manual && (
          <button disabled={elsewhere} title={elsewhere ? elsewhereStep("改这一份") : undefined}
            type="button"
            onClick={onAskDelete}
            className="rounded-lg px-3 py-2 text-[13px] text-(color:--c-9c4c4c) transition hover:bg-(color:--c-f6e0e0)/60"
          >
            删除此版本
          </button>
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {/* ~~「只拿回这一章」（`TakeBack`）~~——作者 11-15 批：并进历史页单项 · 章那一格的「只恢复当前项」，这里不再有。 */}
          <button
            type="button"
            disabled={liveLocked}
            onClick={onAskRestore}
            className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:opacity-60"
          >
            还原到此版本
          </button>
        </div>
        {liveLocked && (
          <LiveLockedReason what="还原" className="w-full text-right" />
        )}
      </div>
    </>
  );
}

const FULL_TAKE_BACK =
  "rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:opacity-60";
/** 单项那一格里的那一颗，同 `ItemRestoreButton` 一身。 */
const COMPACT_TAKE_BACK =
  "rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1 text-[12.5px] text-(color:--c-4d4540) transition hover:bg-(color:--c-f5f1eb) disabled:cursor-not-allowed disabled:opacity-60";

/**
 * ~~底部那颗「只拿回这一章」（原「本章历史」那一颗搬过来的）~~——作者 11-15 批的单子：「只拿回这一章」并进历史页单项 · 章那一格的「只恢复当前项」，屏幕上只剩
 * 那一颗；全书详情底部这一颗拿掉了。下面说的本事一样没少，搬到单项那一格（`HistoryPage` 的 `restoreButton`）。先问那一份里这一章是什么样（`GET /chapters/{id}/history/{v}`）：
 * 拿得到正文才出按钮；那一份里没有这一章、读不出来、刚被清理掉——按钮不出，说一句为什么（`chapterTakeBackView`）。
 * 这一章现在已经不在书里了（单 31 第二步 ②）：按钮照出，走「只拿回这一样」那个框（`onPutBack`，照那一份里的样子放回原来的位置、牵连的列出来勾）。
 * ~~「这一章现在不在书里了，拿不回来。」、不出按钮~~：那时只有写正文这一条路，写回去必然 404。
 */
export function TakeBack({
  row,
  chapter,
  chapterText,
  disabled,
  onAsk,
  onPutBack,
  label = TAKE_BACK_CHAPTER,
  compact = false,
}: {
  /** 拿哪一份（只要 id）。 */
  row: { id: string };
  chapter: ChapterRef;
  chapterText: (chapterId: string) => string | null;
  disabled: boolean;
  onAsk: (chapter: ChapterRef, text: string, currentText: string) => void;
  /** 这一章现在不在书里了：拿回走「只拿回这一样」那个框（放回原来的位置）。 */
  onPutBack: () => void;
  /** 按钮上的字。历史页单项 · 章那一格写「只恢复当前项」（作者 11-15 批：「只拿回这一章」并进那一颗，屏幕上只剩一颗按钮）。 */
  label?: string;
  /** 单项那一格里：不另写章名（抬头上就是这一章）。 */
  compact?: boolean;
}) {
  const [load, setLoad] = useState<Fetched<ChapterHistoryDetail> | null>(null);
  useEffect(() => {
    let live = true;
    void fetchChapterHistoryVersion(chapter.id, row.id).then((answer) => {
      if (live) setLoad(answer);
    });
    return () => {
      live = false;
    };
  }, [chapter.id, row.id]);

  const view = chapterTakeBackView(load);
  const currentText = chapterText(chapter.id);
  const note = (text: string) => (
    <span data-take-back-note className="max-w-[320px] text-[12px] leading-5 text-(color:--c-a1968b)">
      {compact ? text : `${chapter.label}：${text}`}
    </span>
  );
  if (view.state === "loading") return null;
  if (view.state !== "ready") return note(view.message);
  if (currentText === null) {
    return (
      <span className="flex items-center gap-2">
        {!compact && <span className="max-w-[220px] truncate text-[12px] text-(color:--c-a1968b)">{chapter.label}（已从作品中删除）</span>}
        <button
          type="button"
          data-put-back-chapter=""
          disabled={disabled}
          onClick={onPutBack}
          className={compact ? COMPACT_TAKE_BACK : FULL_TAKE_BACK}
        >
          {label}
        </button>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2">
      {!compact && <span className="max-w-[220px] truncate text-[12px] text-(color:--c-a1968b)">{chapter.label}</span>}
      <button
        type="button"
        data-take-back-chapter=""
        disabled={disabled}
        onClick={() => onAsk(chapter, view.text, currentText)}
        className={compact ? COMPACT_TAKE_BACK : FULL_TAKE_BACK}
      >
        {label}
      </button>
    </span>
  );
}

/** 历史 · 单项标签指着的那一样（`"kind:id"`，`tabs/TabsProvider.tsx` 照 `useHistoryRequest` 那一笔拼的）。 */
function itemOfTarget(target: string): { kind: HistoryKindName; id: string } | null {
  const at = target.indexOf(":");
  if (at <= 0) return null;
  return { kind: target.slice(0, at) as HistoryKindName, id: target.slice(at + 1) };
}

/** 竖条里单项那一半每一组的图标（同图标栏那几页；「其他」用 `file`，PLAN 第 1.8 节）。 */
const ITEM_STRIP_GLYPH: Readonly<Record<string, string>> = {
  writing: "railWrite",
  plan: "railLines",
  timeline: "railTimeline",
  cards: "railCards",
  materials: "railBook",
  others: "file",
};

export function HistoryPage({
  onRestored,
  chapterText = () => null,
  onChapterRestored = () => {},
  liveLocked = false,
  mainStyle,
  tabTarget,
}: {
  /**
   * 这一页在哪个历史标签里（作者 11-15 批的标签页：「历史」全书那一份、「历史 · 名字」单项每项一份，`tabs/tabPlaces.ts`）：`null` 是全书那一份，`"kind:id"` 是
   * 单项那一份——挂上时（记忆是空的：新开的、重开书摆回来的）照它摆全书 / 单项和选中的那一样；别处跳过来的那一笔（`useHistoryRequest`）只落在它开的那个标签里。
   * 不在标签页里（单挂这一页的测试）是 `undefined`，照原来：一页一份、哪一笔都落。
   */
  tabTarget?: string | null;
  /** 中间那一块的行内样式（交换位置时 `order` 换到右边，`paneSwap.ts`；由 `HistoryWorkbench` 递进来）。 */
  mainStyle?: CSSProperties;
  /**
   * 还原成功之后。**调用点必须把整个应用的状态换掉**——理由见 `VariantA` 里
   * `afterWorkReplaced` 那段注释，那是这条不变量今天唯一的落点。
   *
   * `message` 是已经组装好的那句回执（「已还原到「X」，还原前的样子存在「还原前 · 01:22」。」）。2026-09-30 起**面板
   * 还原之后不关**，这句话就画在面板里；调用点只在两种时候要自己把它送到作者眼前：读不回来、只能整页重载的那条兜底路
   * （重载会把面板连同这句话一起带走，见 `restoreNotice.ts`），以及还原在路上时作者已经把面板关了。
   */
  onRestored: (restored: HistoryRestoreResponse, message: string) => void;
  /** 屏幕上某一章此刻的正文，**草稿优先**；这一章不在书里了是 `null`。确认框要数「现在的多少字会被覆盖」。 */
  chapterText?: (chapterId: string) => string | null;
  /**
   * 「只拿回这一章」成功之后（也包括回 200 却读不懂回包的那一种：说不准拿回了没有）。**调用点必须把本地那一份换掉**（`session.reloadWork()`）：
   * 这里发的是一次 `POST /history/{v}/chapters/{id}/take-back`（~~`PUT /chapters/{id}/text`~~，EXP-BATCH4 B2），服务端的正文和节拍都变了，而屏幕上那一份、
   * 草稿、写入队列的已确认值都还停在换之前——不换，作者下一个字会把刚拿回来的东西再覆盖掉。面板不关，回执（`message`）就在面板里；调用点只在读不回来、
   * 整页重载的兜底路上用它。
   */
  onChapterRestored?: (message: string) => void;
  /**
   * live mode 正画着 diff（`session.liveLocked`）。能翻、能看；**还原、只拿回这一章按不下去**，旁边说为什么：两样都换掉作品里的字，
   * live 手上那一条指向何处说不准（L8 那条理由）。框开着时 live 可能变，每次渲染跟着它走，按下那一刻再问一次（`askRestore` /
   * `restore` / `takeBack`）。
   */
  liveLocked?: boolean;
}) {
  const [load, setLoad] = useState<Fetched<HistoryRow[]> | null>(null);
  const [current, setCurrent] = useState<Fetched<HistoryCurrent> | null>(null);
  /*
    作者 11-15 批的单子：历史是图标栏里的一页（~~弹窗~~）。九页各记各的状态（`pageMemory.tsx`）：下面这几格切走再切回来原样还在——全书 / 单项、筛选、
    搜的词、选中的那一份 / 那一条删除、比对清单的筛选、单项选中的那一样、单项里搜的词、收起的组、点开的那几格。
  */
  /** 「全书 | 单项」（作者 11-15「最好这页面里面能选全书的，也能选单项的」）。 */
  const tabItem = tabTarget === undefined || tabTarget === null ? null : itemOfTarget(tabTarget);
  const [mode, setMode] = useRemembered<"book" | "item">("history:mode", tabItem !== null ? "item" : "book");
  /** 筛选（单 31 第一步：全部 / 手动保存 / 删除；~~另有「本章」~~——作者 11-15：看一章去单项里点那一章）。「删除」那一档存档一份不列。 */
  const [filter, setFilter] = useRemembered<PanelFilter>("history:filter", "all");
  /** 按名字搜（存档的名字、删除的名字和连带删掉的名字）。 */
  const [query, setQuery] = useRemembered("history:query", "");
  /** 「全部」「删除」两档列删除条目，「手动保存」那一档不列。 */
  const listsDeletions = filter === "all" || filter === "deleted";
  /**
   * 时间线上的删除条目（`GET /history/timeline?show=deleted`，`deletionFeed.ts`）：一页一页接着读，最下面「加载更早的记录」；框里有字时带 `q` 去后端搜
   * （EXP-BATCH45 第 2 条，~~只读一次 500 条、只在这 500 条里筛~~）。不列删除条目的那一档不去后端搜。
   */
  const deletionFeed = useDeletionFeed(listsDeletions ? query.trim() : "");
  /** 选中的那一条删除（墓碑 id）；选中存档 / 「当前」时是 `null`。 */
  const [pickedDeletion, setPickedDeletion] = useRemembered<string | null>("history:deletion", null);
  // 时间线上那一条删除的「撤回删除」：回答中 / 全自动在跑时按不下去那一句里的动作（单 copy-pass B 段，~~拿回~~）。
  const askBlocked = useAskBlocked("撤回删除");
  /** 比对清单的筛选（单 31 第二步 ③）：在这一份里按名字搜、只看哪一种变化、哪一类。换一份照旧带着。 */
  const [compareShape, setCompareShape] = useRemembered<CompareFilter>("history:compare", NO_COMPARE_FILTER);
  /** 「只拿回这一样」那个框开着拿的是哪一份里的哪一样。 */
  const [takingBack, setTakingBack] = useState<{ versionId: string; kind: HistoryKindName; id: string } | null>(null);
  /*
    ~~右边那一栏在看哪一样的历史（`itemView`，单 31 第二步 ③：比对里点开「这一样的历史」、从那一样自己身上打开）~~——作者 11-15：「单项」那一半（`ItemTree` /
    `ItemTimeline`）；详情里每一条改动后面那颗「此项历史 ›」切到单项、选中那一样。
  */
  /** 单项那一半选中的那一样；`null` = 还没选过。 */
  const [item, setItem] = useRemembered<{ kind: HistoryKindName; id: string } | null>("history:item", tabItem);
  const [itemQuery, setItemQuery] = useRemembered("history:item-query", "");
  /** 单项列表栏收着的那几组（缺省只摊开正文，同截图 08）。 */
  const [itemCollapsed, setItemCollapsed] = useRemembered<readonly string[]>("history:item-collapsed", ["plan", "timeline", "cards", "materials", "others"]);
  /** 单项每一样点开了哪几格（`ItemTimeline` 的 `expanded`，按那一样记）。 */
  const [itemExpanded, setItemExpanded] = useRemembered<Readonly<Record<string, readonly string[]>>>("history:item-expanded", {});
  /** 选中的那一份的 id；`null` 是「当前」那一行。第一次打开时选中「当前」。 */
  const [selectedId, setSelectedId] = useRemembered<string | null>("history:selected", null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [busy, setBusy] = useState(false);
  /*
    整书还原之前先等存完（EXP-BATCH4 B8，作者 11-03「先拦住」，同切换书那一道 `settleBeforeLeaving` / 那一句 `blockedBefore`）：~~照样还原~~——还原以后
    屏幕和写入链换成还原出来的那一份，那几笔没存上的字跟着没了，「还原前」那一份里也没有它们。
  */
  const session = useOptionalSession();
  /** 被拦下的是哪一样（整书还原 / 只拿回这一章，EXP-BATCH4 B2 同一道）；没拦是 `null`。 */
  const [blockedVerb, setBlockedVerb] = useState<"还原" | "恢复" | "撤回删除" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  /** 每做成一次改动加一：详情里那几节（清单、那一份里的这一章）照它重读。 */
  const [generation, setGeneration] = useState(0);
  /*
    ~~`single`：窄窗口里列表、详情二选一（`SINGLE_COLUMN_BELOW`）~~——历史是一页以后列表在常驻的列表栏里、详情在中间，两边一直都在。
  */
  const work = useOptionalSession()?.planWork ?? null;
  const peek = usePageMemoryPeek();
  const remember = usePageMemoryWrite();
  useRestorePageScroll("history");
  /*
    别处跳过来（此卡历史、此节点历史、此时间点历史、本章历史、还原回执；`itemHistoryRequest.ts`）：换到那一半、选中那一样 / 那一份；那一半别的东西照旧
    （单子：「历史页「全书」那边选中的那一份不因为跳进单项而丢」）。认 `at`：一笔只摆一次（挂上时也看——从别处跳过来时这一页正好是刚挂上的）。
  */
  const request = useHistoryRequest();
  useEffect(() => {
    if (request === null || peek("history:request") === request.at) return;
    // 标签页里：只落在这一笔开的那个标签（单项那一样 / 全书那一份）。~~挂上的历史页都落一次~~：图标栏点「历史」新开的全书那一份挂上时会落到上一笔
    // 「本章历史」上，变成单项（e2e history-settings-pages 那个例子里看到过）。
    if (tabTarget !== undefined && (request.mode === "item" ? tabTarget !== `${request.kind}:${request.id}` : tabTarget !== null)) return;
    remember("history:request", request.at);
    if (request.mode === "item") {
      setMode("item");
      setItem({ kind: request.kind, id: request.id });
      return;
    }
    setMode("book");
    if (request.versionId !== null) {
      setPickedDeletion(null);
      setSelectedId(request.versionId);
      revealSelected.current = true;
    }
  }, [request, peek, remember, setMode, setItem, setPickedDeletion, setSelectedId, tabTarget]);

  const confirmRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const headerSaveRef = useRef<HTMLButtonElement>(null);
  const detailSaveRef = useRef<HTMLButtonElement>(null);
  /** 下一次选中变了之后要不要把那一行滚进可视区：只有键盘走、存好一份、删掉一份、单栏回到列表时要。 */
  const revealSelected = useRef(false);
  /** 单栏从详情回到列表：列表是重新挂上的，挂上之后把焦点放回它身上，↑ / ↓ 接着走。 */
  const refocusList = useRef(false);

  /**
   * 「今天 / 昨天」是相对这一刻算的，而这一刻在面板开着的时候不该动：让它每次渲染
   * 都取一次系统时钟，同一条会在午夜前后自己改口，而作者什么都没做。
   */
  const now = useMemo(() => new Date(), []);

  const reload = useCallback(async () => {
    setLoad(await listHistoryVersions());
  }, []);

  const reloadCurrent = useCallback(async () => {
    setCurrent(await fetchHistoryCurrent());
  }, []);

  /** 删除条目重读（读到不少于已经加载的条数）。挂上时那一次第一页 `useDeletionFeed` 自己读。 */
  const reloadDeletions = deletionFeed.reload;

  useEffect(() => {
    void reload();
    void reloadCurrent();
  }, [reload, reloadCurrent]);

  // ~~打开时焦点进列表，关掉时还给打开它的那颗按钮（同 `SettingsModal`）~~——历史是一页，不抢焦点、也没有「关掉」那一下；点一下列表就能 ↑ / ↓ 走。

  const view = historyListView(load, now, filter === "deleted" ? "all" : filter, null);
  const needle = query.trim();
  /** 列出来的存档（筛过、搜过）。「删除」那一档一份不列。 */
  const rows =
    filter === "deleted" || view.state !== "ready"
      ? []
      : view.sections.flatMap((section) => section.rows).filter((row) => needle === "" || versionTitle(row).includes(needle));
  /** 列出来的删除条目：「全部」「删除」两档里有，「手动保存」里没有；搜的词照样筛（有字时是后端搜回来的）。删除条目不过期，一条都不按日子筛。 */
  const shownDeletions = listsDeletions ? deletionFeed.shown : [];
  const timeline = mergeTimeline(rows, shownDeletions, now);
  /** 列着的那一串删除条目（搜着、新的还没回来时是 `null`）：「加载更早的记录」和「读取删除记录失败」都说的是它。 */
  const deletionsListed = listsDeletions ? deletionFeed.listed : null;
  const pickedEntry = pickedDeletion === null ? null : (deletionFeed.known.find((entry) => entry.tombstoneId === pickedDeletion) ?? null);
  /** 选中的那一份此刻不在列表里（筛掉了、被自动清理掉了、还没读回来）：当作「当前」。 */
  const selected = rows.find((row) => row.id === selectedId) ?? null;
  const allRows = load !== null && load.ok ? load.value : [];
  const latestTitle = (() => {
    if (current === null || !current.ok || current.value.latestId === null) return null;
    const latest = allRows.find((row) => row.id === current.value.latestId);
    return latest === undefined ? null : versionTitle(latest);
  })();
  const identical = current !== null && current.ok && current.value.identical;

  useEffect(() => {
    if (mode !== "book") return;
    if (refocusList.current) {
      refocusList.current = false;
      listRef.current?.focus();
    }
    if (!revealSelected.current) return;
    revealSelected.current = false;
    const option = document.getElementById(optionDomId(selected?.id ?? null));
    // jsdom 没有 `scrollIntoView`。
    option?.scrollIntoView?.({ block: "nearest" });
  }, [selected, mode]);

  /** 做成了一次改动：列表、「当前」都重读，详情里那几节跟着 `generation` 重读。 */
  const refreshAfterChange = async () => {
    setGeneration((held) => held + 1);
    await Promise.all([reload(), reloadCurrent(), reloadDeletions()]);
  };

  const pick = (id: string | null) => {
    setPickedDeletion(null);
    setSelectedId(id);
  };

  /** 「此项历史 ›」：切到单项、选中那一样（~~右边那一栏换成那一样的历史~~）。 */
  const showItem = (target: { kind: HistoryKindName; id: string }) => {
    setItem(target);
    setMode("item");
  };

  /** 「在全书里看这一份 ›」：切到全书、选中那一份（筛着「删除」那一档时它不在列表里，回到「全部」）。 */
  const showInBook = (versionId: string) => {
    setPickedDeletion(null);
    if (filter === "deleted") setFilter("all");
    setSelectedId(versionId);
    revealSelected.current = true;
    setMode("book");
  };

  const move = (delta: number) => {
    const order = [null, ...rows.map((row) => row.id)];
    const at = Math.max(0, order.indexOf(selected?.id ?? null));
    const next = order[Math.min(order.length - 1, Math.max(0, at + delta))];
    revealSelected.current = true;
    setSelectedId(next ?? null);
  };

  const changeFilter = (next: PanelFilter) => {
    setFilter(next);
    // 选中的那一条删除在「手动保存」里不列：回到「当前」。
    if (next !== "all" && next !== "deleted") setPickedDeletion(null);
    // 选中的那一份在新的这一档里不在了，就回到「当前」——详情里不画一份列表里找不到的。
    if (selected === null) return;
    if (next === "deleted") {
      setSelectedId(null);
      return;
    }
    const kept = historyListView(load, now, next, null);
    const stays =
      kept.state === "ready" &&
      kept.sections.some((section) => section.rows.some((row) => row.id === selected.id));
    if (!stays) setSelectedId(null);
  };

  const openNaming = (origin: Naming["origin"]) => {
    if (naming?.origin === origin) {
      setNaming(null);
      return;
    }
    // 名字里的时间取按下这一刻，不取面板打开那一刻（`defaultSaveLabel` 上写了为什么）。
    setNaming({ origin, label: defaultSaveLabel(new Date()) });
  };

  const closeNaming = () => {
    const origin = naming?.origin;
    setNaming(null);
    (origin === "detail" ? detailSaveRef : headerSaveRef).current?.focus();
  };

  const save = async () => {
    if (naming === null || !canSave(naming.label) || busy) return;
    setBusy(true);
    const result = await createHistoryVersion(naming.label.trim());
    setNotice(saveOutcomeMessage(result));
    if (result.ok) {
      const created: HistoryRow = { ...result.value, summary: null };
      setNaming(null);
      // 新的那一份当场出现在「当前」下面、被选中；随后那一次重读把它的摘要带回来、和后端对齐（存一份会顺手清理旧的）。
      setLoad((held) =>
        held !== null && held.ok ? { ok: true, value: [created, ...held.value] } : held,
      );
      revealSelected.current = true;
      setSelectedId(created.id);
      listRef.current?.focus();
      await refreshAfterChange();
    }
    // 失败时起名框留着、名字也留着：改一改或者再按一次就是。
    setBusy(false);
  };

  const askRestore = async (version: HistoryRow) => {
    if (liveLocked) return;
    setConfirming({ kind: "restore", version, impact: null });
    // 确认框里的作品名与时间只能来自预检：列表行上的 `packageTitle` 是存快照当时
    // 记下的，串包之后是旧值、会骗人（交接第 1 条）。
    const impact = await fetchRestoreImpact(version.id);
    setConfirming((held) =>
      held !== null && held.kind === "restore" && held.version.id === version.id
        ? { ...held, impact }
        : held,
    );
  };

  const restore = async (version: HistoryRow) => {
    if (busy || liveLocked) return;
    setBusy(true);
    if (session !== null) {
      const leave = await settleBeforeLeaving({
        flushAllWrites: session.flushAllWrites,
        settleWrites: session.settleWrites,
        retryable: () => session.retryWrite !== null,
      });
      if (leave === "stop") {
        setBlockedVerb("还原");
        setConfirming(null);
        setBusy(false);
        return;
      }
    }
    const result = await restoreHistoryVersion(version.id);
    if (!result.ok) {
      // 回 200 却读不懂回包（BASECHECK F5）：后端多半已经还原了，照样整份重读，不然这一页的已确认值还是还原前那一份，下一笔保存就弹「内容已过时」。
      if (result.failure.kind === "invalid_response") await session?.reloadWork();
      setNotice(restoreOutcomeMessage(result, version, null, now));
      setConfirming(null);
      setBusy(false);
      // 失败里有一种是「这一份刚被自动清理掉了」，列表因此已经过期。
      await reload();
      return;
    }
    /*
      面板不关（作者 09-30）：列表当场重读，「当前」下面多出那一份「还原前」，回执点名它在列表里叫什么——所以要先读回来、
      按 `beforeRestoreId` 找到那一行，再拼那句话。这一次读隔在「还原成功」和调用点换状态之间，多出来的是本机一次
      `GET /history`；调用点那段注释里记着的那个窗口（`fetchWork()` 那一下）本来就在，这里没有改它的形状。
    */
    const list = await listHistoryVersions();
    setLoad(list);
    const before = list.ok
      ? (list.value.find((row) => row.id === result.value.beforeRestoreId) ?? null)
      : null;
    const message = restoreOutcomeMessage(result, version, before, now);
    setNotice(message);
    // 「还原前」那一份是自动的：按着「手动保存」「本章」那两档时它不一定在列表里，回执说的那一行就找不到了。
    setFilter("all");
    setConfirming(null);
    setBusy(false);
    // 同一句话，一个组装点：这里拼一次，面板里显示一次，交出去一次（调用点只在面板不在了的时候才用它）。
    onRestored(result.value, message);
    setGeneration((held) => held + 1);
    await reloadCurrent();
  };

  /**
   * 时间线上一条删除「拿回」（单 31 第一步）。作者的操作，同整本还原、只拿回这一章：画着 AI 影子 / 一轮还在回答 / 全自动在跑时按不下去；先冲写入链，
   * 冲不掉就拦（`blockedBefore("拿回删除")`）；拿回以后整份重读。
   * - 作者删的：`POST /tombstones/{id}/restore`，拿不回照后端那一句说（409 的 detail）。
   * - 作者自己多选删的一批（`batchId`，BATCHDELETE 4b，CONTROL 11-24）：整批拿回（`POST /deletions/{batchId}/restore`）——单拿其中一块后端回 409 `in_batch`，一样都拿不回。
   *   拿不回整批一个字不写，那一句带上是哪一样（同底下那一行撤一批，`batchUndoFailedLine`）。
   * - 拿回成了：底下那一行、设定卡页那一行挂着的同一笔放下（`noteRestoredElsewhere`），不然那里再点撞上「已撤回」。
   * - AI 提议、作者采纳的：就是提议卡上「撤回」那一个动作（`session.undoRemote`，先问同一句 `UNDO_CONFIRM`），两边状态一样。
   */
  const restoreDeletion = async (entry: TimelineDeletion, dependencies: readonly string[] = []) => {
    if (busy || liveLocked || session === null) return;
    const blocked = askBlockedNow("撤回删除");
    if (blocked !== null) {
      setNotice(blocked);
      return;
    }
    const proposal = entry.by === "proposal" ? entry.proposal : null;
    if (entry.by === "proposal" && (proposal === null || !window.confirm(UNDO_CONFIRM))) return;
    setBusy(true);
    const leave = await settleBeforeLeaving({
      flushAllWrites: session.flushAllWrites,
      settleWrites: session.settleWrites,
      retryable: () => session.retryWrite !== null,
    });
    if (leave === "stop") {
      setBlockedVerb("撤回删除");
      setBusy(false);
      return;
    }
    const title = deletionTitle(entry);
    if (proposal !== null) {
      const end = await session.undoRemote(proposal.itemId, []);
      if (!end.sent) setNotice(failedLine(RESTORE_FAILED, "refusal" in end ? end.refusal.why : end.failure));
      else if (end.response.outcome !== "reverted") setNotice(failedLine(RESTORE_FAILED, end.response.why ?? "无法撤回这一条。"));
      else setNotice(restoredLine(title));
    } else if (isBatchDeletion(entry)) {
      const back = await restoreDeletionBatch(entry.batchId);
      if (back.ok) {
        await session.reloadWork();
        noteRestoredElsewhere(entry.batchId);
      }
      setNotice(back.ok ? batchRestoredLine(entry.title) : batchUndoFailedLine(back));
    } else {
      // 先拿回作者勾上的那几条依赖（按列出来的先后），一条没成就停，说那一句；都成了再拿回这一条。拿回过一条就整份重读。
      let failed: WriteFailure | null = null;
      const restored: string[] = [];
      for (const id of [...dependencies, entry.tombstoneId]) {
        const answered = await restoreTombstone(id);
        if (!answered.ok) {
          failed = answered.failure;
          break;
        }
        restored.push(id);
      }
      if (restored.length > 0) await session.reloadWork();
      for (const id of restored) noteRestoredElsewhere(id);
      setNotice(failed === null ? restoredLine(title) : actionFailedLine(RESTORE_FAILED, failed));
    }
    await refreshAfterChange();
    setBusy(false);
  };

  const rename = async (version: HistoryRow, label: string): Promise<boolean> => {
    const result = await renameHistoryVersion(version.id, label);
    if (!result.ok) {
      setNotice(failedLine("重命名失败：", reasonOf(result.failure)));
      return false;
    }
    setLoad((held) =>
      held !== null && held.ok
        ? {
            ok: true,
            value: held.value.map((row) => (row.id === version.id ? { ...row, label: result.value.label } : row)),
          }
        : held,
    );
    await reload();
    return true;
  };

  const remove = async (version: HistoryRow) => {
    if (busy) return;
    setBusy(true);
    // 删完选中挪到它下面那一份（屏幕上的先后），下面没有了挪到上面那一份，都没有回到「当前」。
    const at = rows.findIndex((row) => row.id === version.id);
    const next = rows[at + 1] ?? rows[at - 1] ?? null;
    const result = await deleteHistoryVersion(version.id);
    setConfirming(null);
    if (!result.ok) {
      setNotice(failedLine("删除版本失败：", reasonOf(result.failure)));
      setBusy(false);
      await reload();
      return;
    }
    setNotice(`已删除版本「${versionTitle(version)}」。`);
    revealSelected.current = true;
    setSelectedId(next === null ? null : next.id);
    setLoad((held) =>
      held !== null && held.ok
        ? { ok: true, value: held.value.filter((row) => row.id !== version.id) }
        : held,
    );
    await refreshAfterChange();
    setBusy(false);
  };

  /** 这个节拍现在叫什么（拿回之前那一份书里的；拿回不改名字）。屏幕上那一份里找不到是 `null`，回执就只说个数。 */
  const beatTitle = (beatId: string): string | null => {
    for (const chapter of session?.bookWork.chapters ?? []) {
      for (const beat of chapter.beats) if (beat.id === beatId) return beat.title;
    }
    return null;
  };

  const takeBack = async (version: VersionRef, target: ChapterRef) => {
    if (busy || liveLocked) return;
    setBusy(true);
    /*
      后端一趟（EXP-BATCH4 B2，`takeBackChapter`；理由在 `chapterVersions.ts` 的文件头）：先读那一份里的这一章、再存「还原前」、再一个写事务里写正文
      和节拍。~~两步：前端先 `POST /history` 存「还原前」，存下了再 `PUT /chapters/{id}/text`~~——那一路不经节拍，拿回以后节拍停在新稿的位置上。

      **发之前先冲写入链**（同整本还原那一道）：这一条不经写入链，这一章（或者别处）还有没落盘的字 / 节拍改动的话，排在后面的那一笔会在拿回之后
      发出去、把拿回来的盖掉。冲不掉（有一笔存失败挂着）就拦住，话同 B8 拦导入 / 还原那一句（`blockedBefore("拿回")`）。
    */
    if (session !== null) {
      const leave = await settleBeforeLeaving({
        flushAllWrites: session.flushAllWrites,
        settleWrites: session.settleWrites,
        retryable: () => session.retryWrite !== null,
      });
      if (leave === "stop") {
        setBlockedVerb("恢复");
        setConfirming(null);
        setBusy(false);
        return;
      }
    }
    const result = await takeBackChapter(version.id, target.id);
    // 回 200 却读不懂回包：后端可能已经拿回了，照成功那样整份重读，屏幕上才是书里的样子（回执那句也这么说）。
    const maybeWritten = result.ok || result.failure.kind === "invalid_response";
    // 名字在重读之前取：拿回以后节拍的名字不变，但重读会把这一份书整个换掉。
    const unplaced = result.ok ? result.value.unplacedBeatIds.map(beatTitle) : [];
    let before: HistoryRow | null = null;
    if (result.ok) {
      // 拿回之前存的那一份「还原前」：列表当场重读，回执点名它在列表里叫什么（同整本还原）。
      const list = await listHistoryVersions();
      setLoad(list);
      before = list.ok ? (list.value.find((row) => row.id === result.value.beforeRestoreId) ?? null) : null;
    } else {
      // 失败里有一种是「那一份刚被自动清理掉了」（404），列表因此已经过期（同整本还原）。
      await reload();
    }
    const message = chapterTakeBackOutcomeMessage(result, version, before, unplaced, now);
    setNotice(message);
    // 「还原前」那一份是自动的：按着「手动保存」「本章」时它不一定在列表里，回执点名的那一行就找不到了（同整本还原）。
    if (result.ok) setFilter("all");
    setConfirming(null);
    setBusy(false);
    if (maybeWritten) onChapterRestored(message);
    if (maybeWritten) {
      setGeneration((held) => held + 1);
      await reloadCurrent();
    }
  };

  /*
    键盘。**挂在 `document` 上**，理由同 `SettingsModal`：点一下详情里的空白，焦点就落回 `body`，挂在面板上的监听器那一刻
    收不到任何按键。监听器只注册一次，每次提交时把最新的处理函数换进去（它读的是这一次渲染的状态；为什么是提交时、不是提交
    之后，见下面那个 layout effect）。改名框自己接 Esc
    （拦在它那一层，不往这里传）。
  */
  const onKeyDown = useRef<(event: KeyboardEvent) => void>(() => {});
  const handleKey = (event: KeyboardEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (event.key === "Escape") {
      // 一层一层收：确认框 → 起名框。~~→ 单栏的详情 → 面板~~：历史是一页（作者 11-15），没有要关的面板。还原 / 存 / 删 / 拿回在路上时不收：那句回执还没说出来。
      if (confirming === null && naming === null) return;
      event.preventDefault();
      if (busy) return;
      if (confirming !== null) setConfirming(null);
      else closeNaming();
      return;
    }
    if (event.key === "Tab") {
      // 只在确认框开着时把 Tab 圈在框里（它是盖在页面上的那一层）；~~整个面板一圈~~——历史是一页，Tab 照页面走。
      const root = confirmRef.current;
      if (root === null) return;
      const next = trapTarget(focusables(root), document.activeElement, event.shiftKey);
      if (next === null) return;
      event.preventDefault();
      next.focus();
      return;
    }
    if (confirming !== null) return;
    // 在输入框里：↑ / ↓ 是挪光标、回车是存（表单自己接），都不归列表。
    if (target !== null && (target.isContentEditable || target.closest("input, textarea") !== null)) return;
    // 只在焦点在全书那一串列表里时归它（~~焦点在详情里之外都归列表~~：历史是一页，焦点在协作栏、单项那一半时 ↑ / ↓ 是那边的）。
    if (mode !== "book" || target === null || listRef.current === null || !listRef.current.contains(target)) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
  };
  // 换处理函数用 layout effect，不用 `useEffect`：被动 effect 排在提交之后的下一个宏任务上，这中间按下的键用的是上一次
  // 渲染的处理函数——列表刚回来的那一拍它手里还是空的，↓ 就丢了。layout effect 在提交里同步跑，提交完手里就是新的。
  // （`HistoryPanel.test.tsx` › 键盘 › 列表刚画出来的那一拍就按 ↓…）
  useLayoutEffect(() => {
    onKeyDown.current = handleKey;
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  const saveForm = (origin: Naming["origin"]) =>
    naming?.origin === origin ? (
      <SaveForm
        label={naming.label}
        busy={busy}
        onChange={(label) => setNaming({ origin, label })}
        onSubmit={() => void save()}
        onCancel={closeNaming}
      />
    ) : null;

  /*
    全部 / 手动保存 / 删除（exp 截图 07 的先后）。~~「本章 · 章名」那一档~~——作者 11-15 拿掉（「全部和本章有什么区别」）：看一章去单项里点那一章。
    「删除」只看删除（单 31 第一步，CONTROL 11-10 改：「最近删除」并进时间线）。
  */
  const filters: [PanelFilter, string][] = [
    ["all", "全部"],
    ["manual", "手动保存"],
    ["deleted", "删除"],
  ];

  /**
   * 单项那一格的「只恢复当前项」。章还在书里：走原来「只拿回这一章」那一条（`TakeBack` → 确认框数现在多少字会被覆盖 → 冲写入链 → `POST …/chapters/{id}/take-back`
   * → 回执点名「还原前」和没落位的节拍 → 整份重读；live 闸、问答在跑的闸照旧）；章已经删掉了：走「只拿回这一样」放回原位（同原来那颗）。别的类走
   * 「只拿回这一样」那个框（`TakeBackDialog`）。对照见 HISTPAGE 报告：通用那一条（`/history/{v}/take-back`）对章还会把章名、卷、先后、时间点一起换回，
   * 原来「只拿回这一章」不换，这里照原来。
   */
  const restoreButton = (version: ItemVersion) => {
    if (item === null) return null;
    const disabled = busy || liveLocked;
    if (item.kind === "chapter") {
      const inWork = work !== null && work.chapters.some((one) => one.id === item.id);
      const target: ChapterRef = { id: item.id, label: inWork && work !== null ? chapterLabel(work, item.id) : "这一章" };
      return (
        <TakeBack
          key={`${version.versionId}:${generation}`}
          row={{ id: version.versionId }}
          chapter={target}
          chapterText={chapterText}
          disabled={disabled}
          label={TAKE_BACK_ITEM}
          compact
          onAsk={(chapterRef, text, currentText) => {
            if (liveLocked) return;
            setConfirming({
              kind: "takeBack",
              version: { id: version.versionId, createdAt: version.createdAt, source: version.source as HistoryRow["source"], label: version.label },
              chapter: chapterRef,
              text,
              currentText,
            });
          }}
          onPutBack={() => setTakingBack({ versionId: version.versionId, kind: "chapter", id: item.id })}
        />
      );
    }
    return <ItemRestoreButton disabled={disabled} onClick={() => setTakingBack({ versionId: version.versionId, kind: item.kind, id: item.id })} />;
  };

  /** 「打开这一章 ↗ / 打开这张卡 ↗」：切到那一页、选中它。 */
  const openItem = (target: { kind: HistoryKindName; id: string }) => {
    if (session === null) return;
    const { kind, id } = target;
    if (kind === "chapter" || kind === "chapterOutline") {
      session.setSurface("write");
      session.setChapterId(id);
      return;
    }
    if (kind === "beat") {
      const owner = session.planWork.chapters.find((one) => one.beats.some((beat) => beat.id === id));
      if (owner === undefined) return;
      session.setSurface("write");
      session.setChapterId(owner.id);
      session.setBeatId(id);
      return;
    }
    if (kind === "concept" || kind === "relation") {
      session.setSurface("world");
      session.setWorldPane("setting");
      if (kind === "concept") {
        session.setSettingView("concept");
        session.setConceptId(id);
      } else {
        session.setSettingView("relation");
        session.setRelationId(id);
      }
      return;
    }
    if (kind === "planNode") {
      session.setSurface("plan");
      session.setPlanPane("tree");
      session.setNodeId(id);
      return;
    }
    if (kind === "timeNode") {
      session.setSurface("plan");
      session.setPlanPane("timeline");
      session.setTimeNodeId(id);
      return;
    }
    if (kind === "material") {
      session.setSurface("world");
      session.setWorldPane("material");
      session.setMaterialId(id);
    }
  };

  const currentLine = currentSummaryLine(current, latestTitle);

  /*
    侧栏收着时那一条竖条（作者 11-21，单子 order-sidebar-strip，PLAN 第 1.8 节）。画哪一半照「全书 / 单项」：
    - 全书：「当前」一条（琥珀点、字「当」，同那一行永远在最上面），每一天前面一道细线，版本一条（图标同图标栏「历史」、字写时分：版本名的头一个字一天几十条全是
      「自」，CONTROL 11-21 照 PLAN 第 7 节定），删除一条（图标 `trash`、时分）；悬停「今天 14:05 · 自动保存」。「全部 / 手动保存 / 删除」照着筛，搜索框不照。
    - 单项：六组，组和组之间一道细线（组折着照样画），卷、故事线、章、节点、时间点、卡、资料、其他各一条（同组的图标；章写章号，别的写名字头一个字）；
      章纲、节拍不进（只在开着的那一章底下才有）。搜索框不照。
    点了同点那一行（走 ref 里最新的那一份）。
  */
  const inStrip = useRailInStrip();
  const stripPickNow = (key: string) => {
    const at = key.indexOf(":");
    const head = key.slice(0, at);
    const rest = key.slice(at + 1);
    if (head === "book") pick(null);
    else if (head === "version") pick(rest);
    else if (head === "deletion") setPickedDeletion(rest);
    else {
      // 单项：`itemKey` 那一种键（类在冒号前，id 里可能还有冒号）。
      setItem({ kind: head as HistoryKindName, id: rest });
    }
  };
  const stripPickRef = useRef(stripPickNow);
  stripPickRef.current = stripPickNow;
  const stripPick = useCallback((key: string) => stripPickRef.current(key), []);
  const bookCurrent = pickedEntry !== null ? `deletion:${pickedEntry.tombstoneId}` : selected === null ? "book:current" : `version:${selected.id}`;
  const itemCurrent = item === null ? null : itemKey(item);
  const strip = useMemo<StripList | undefined>(() => {
    if (!inStrip) return undefined;
    const items: StripItem[] = [];
    if (mode === "book") {
      items.push({ key: "book:current", dot: "var(--c-c59a62)", mark: "当", title: "当前", current: bookCurrent === "book:current" });
      const listed = historyListView(load, now, filter === "deleted" ? "all" : filter, null);
      const versions = filter === "deleted" || listed.state !== "ready" ? [] : listed.sections.flatMap((section) => section.rows);
      // 竖条读不搜的那一串（框里留着字收起，竖条照样全量）；「加载更早的记录」以后跟着多出来。
      const gone = listsDeletions ? (deletionFeed.browse.entries ?? []) : [];
      for (const section of mergeTimeline(versions, gone, now)) {
        section.items.forEach((entry, at) => {
          if (entry.type === "version") {
            const key = `version:${entry.row.id}`;
            const clock = rowClock(entry.row.createdAt);
            items.push({ key, glyph: "railHistory", mark: clock, title: `${section.heading} ${clock} · ${versionTitle(entry.row)}`, current: bookCurrent === key, breakBefore: at === 0 });
          } else {
            const key = `deletion:${entry.entry.tombstoneId}`;
            const clock = rowClock(entry.entry.at);
            items.push({ key, glyph: "trash", mark: clock, title: `${section.heading} ${clock} · 已删除 · ${deletionTitle(entry.entry)}`, current: bookCurrent === key, breakBefore: at === 0 });
          }
        });
      }
    } else if (work !== null) {
      for (const group of buildItemGroups(work, null, "")) {
        const glyph = ITEM_STRIP_GLYPH[group.key] ?? "file";
        let first = true;
        for (const row of group.rows) {
          if (row.child === true) continue;
          const key = itemKey(row);
          const chapter = row.kind === "chapter";
          items.push({
            key,
            glyph,
            mark: chapter && row.mark !== undefined ? row.mark : firstChar(row.name),
            title: chapter ? `第${row.mark ?? ""}章 ${row.name}` : row.meta !== undefined ? `${row.name} · ${row.meta}` : row.name,
            current: key === itemCurrent,
            breakBefore: first,
          });
          first = false;
        }
      }
    }
    return { label: "历史", items, pick: stripPick };
  }, [inStrip, mode, bookCurrent, load, now, filter, listsDeletions, deletionFeed.browse, work, itemCurrent, stripPick]);

  const currentDetail = (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-7">
        <div className="flex items-center gap-2">
          <h3 className="font-serif text-[20px] font-semibold text-(color:--c-273331)">当前</h3>
          <Chip tone="accent">未保存</Chip>
        </div>
        <p className="mt-2 text-[13px] leading-6 text-(color:--c-8d8277)">作品当前内容，尚未保存为版本。</p>
        {current === null ? (
          <p className="mt-6 text-[13px] text-(color:--c-978c82)">正在与最近的版本比较…</p>
        ) : !current.ok ? (
          <p className="mt-6 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-6 text-(color:--c-9a5a00)">
            {failedLine("与最近的版本比较失败：", reasonOf(current.failure))}仍可正常保存。
          </p>
        ) : current.value.latestId === null ? (
          <p className="mt-6 text-[13px] text-(color:--c-8d8278)">还没有保存任何版本，无可比较。</p>
        ) : current.value.identical ? (
          <p className="mt-6 text-[13px] text-(color:--c-978c82)">
            {latestTitle === null ? "与最近的版本相同" : `与「${latestTitle}」相同`}，没有需要保存的修改。
          </p>
        ) : current.value.summary.status !== "ok" ? (
          <p className="mt-6 text-[13px] text-(color:--c-978c82)">
            {sectionStatusSentence(current.value.summary.status)}
          </p>
        ) : (
          <ChangeSection
            key={`current:${generation}`}
            from={current.value.latestId}
            to={CURRENT_BOOK}
            direction="since"
            title="自最近的版本以来的修改"
            emptySentence="与最近的版本没有差别。"
          />
        )}
      </div>
      <div className="shrink-0 border-t border-(color:--c-ece5dc) px-8 py-4">
        {naming?.origin === "detail" && (
          <div className="mb-3 max-w-[360px] rounded-xl border border-(color:--c-e1d8ce) bg-white/60 p-4">
            {saveForm("detail")}
          </div>
        )}
        <div className="flex items-center gap-3">
          <SaveButton
            origin="detail"
            open={naming?.origin === "detail"}
            disabled={identical || session?.bookElsewhere === true}
            hint={session?.bookElsewhere === true ? elsewhereStep("手动保存") : "与最近的版本相同，无需保存"}
            buttonRef={detailSaveRef}
            onClick={() => openNaming("detail")}
          />
          {identical && (
            <span className="text-[12px] text-(color:--c-978c82)">与最近的版本相同，无需保存。</span>
          )}
        </div>
      </div>
    </>
  );

  return (
    <>
      {/*
        列表栏那一截（作者 11-15 批：历史是图标栏里的一页，同 RAIL 的骨架）：书名行下面「历史」+ 主按钮「手动保存」（存整本书）；「全书 | 单项」；下面按那一半列。
        ~~弹窗：遮罩、Esc 关、焦点陷阱、单栏 / 两栏~~——拿掉了；列表、详情、对照、确认框这些本事都在（确认框照旧是弹出确认）。
      */}
      <LeftRail aria-label="历史" data-history-pane="list" strip={strip} className="flex min-h-0 flex-col">
        <ListHead
          title="历史"
          action={
            <div className="relative">
              <SaveButton
                origin="header"
                open={naming?.origin === "header"}
                disabled={session?.bookElsewhere === true}
                hint={elsewhereStep("手动保存")}
                buttonRef={headerSaveRef}
                onClick={() => openNaming("header")}
              />
              {naming?.origin === "header" && (
                <div className="absolute left-0 top-full z-20 mt-2 w-[300px] max-w-[calc(100vw-120px)] rounded-xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) p-4 shadow-xl">
                  {saveForm("header")}
                </div>
              )}
            </div>
          }
        />
        <ListSegments
          kind="tabs"
          label="全书或单项"
          options={[
            { id: "book", label: "全书" },
            { id: "item", label: "单项" },
          ]}
          value={mode}
          onChange={setMode}
        />
        {mode === "book" ? (
          <>
            <div className="shrink-0 px-[10px]">
              {/*
                筛选那一行（作者 11-14「上面四个选项卡显示不全」——~~四颗、「本章 · 章名」那一颗占剩下的宽度~~：「本章」那一档作者 11-15 拿掉了，三颗都不收缩、
                不省略），样子同列表栏骨架的分段（`ListSegments`；选中的那段白底浮起）。
              */}
              <div role="group" aria-label="筛选" data-list-segments="" className="mb-2 flex gap-[2px] rounded-[9px] bg-(color:--c-ece5db) p-[2px]">
                {filters.map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={filter === id}
                    data-history-filter={id}
                    onClick={() => changeFilter(id)}
                    className={`${FIXED_FILTER_TAB} h-[26px] flex-1 rounded-[7px] text-[12px] transition-colors ${
                      filter === id ? "bg-(color:--c-fffdf9) font-medium text-(color:--c-38332e) shadow-sm" : "text-(color:--c-81766d) hover:text-(color:--c-38332e)"
                    }`}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
            <ListSearch
              type="search"
              data-history-search=""
              aria-label={TIMELINE_SEARCH_PLACEHOLDER}
              placeholder={TIMELINE_SEARCH_PLACEHOLDER}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          <div data-history-scroll data-page-scroll="history:book" className="min-h-0 flex-1 overflow-y-auto pb-2">
            <div
              ref={listRef}
              role="listbox"
              aria-label={`${HISTORY_TITLE}列表`}
              aria-activedescendant={optionDomId(selected?.id ?? null)}
              aria-busy={view.state === "loading"}
              tabIndex={0}
              className="outline-none"
            >
              {/*
                「当前」：一份逻辑上的，不是存下来的（作者 09-30：「当前的版本应该插入到历史版本列表中（尽管可能并不是一个
                已保存的版本），只是一个逻辑版本」）。永远第一行，在所有日期段上面；每一档筛选都在。名字下面那一行是它
                比最近一份多了什么（`GET /history/current`）。
              */}
              <div
                role="option"
                id={optionDomId(null)}
                aria-selected={selected === null}
                data-version-id="current"
                onClick={() => pick(null)}
                className={`mx-2 mb-1 block rounded-lg px-2.5 py-2 transition ${
                  selected === null ? "bg-white ring-1 ring-(color:--c-e6d8c2)" : "cursor-pointer hover:bg-white/70"
                }`}
              >
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className="flex w-10 shrink-0 items-center">
                    <span className="h-1.5 w-1.5 rounded-full bg-(color:--c-c59a62)" />
                  </span>
                  <span data-row-title className="min-w-0 truncate text-[13px] font-medium text-(color:--c-3f3934)">
                    当前
                  </span>
                  <Chip tone="accent">未保存</Chip>
                </span>
                <SummaryText line={currentLine} />
              </div>
              {timeline.map((section) => (
                  <div
                    key={section.key}
                    role="group"
                    aria-labelledby={`history-day-${section.key}`}
                    data-day={section.key}
                  >
                    {/* 日期抬头吸顶：滚动时贴在列表顶上，永远摊开，不折。 */}
                    <div
                      id={`history-day-${section.key}`}
                      data-day-heading
                      className="sticky top-0 z-10 mb-1 flex items-baseline gap-2 border-y border-(color:--c-ece5dc) bg-(color:--c-f7f4ef) px-4 py-1.5"
                    >
                      <span className="min-w-0 truncate text-[12px] font-semibold text-(color:--c-766b60)">
                        {section.heading}
                      </span>
                      <span className="ml-auto shrink-0 text-[11px] tabular-nums text-(color:--c-8d8277)">
                        {sectionCountLine(section.items)}
                      </span>
                    </div>
                    {section.items.map((item) =>
                      item.type === "version" ? (
                        <Row
                          key={item.row.id}
                          version={item.row}
                          selected={pickedEntry === null && selected?.id === item.row.id}
                          onPick={() => pick(item.row.id)}
                        />
                      ) : (
                        <DeletionRow
                          key={`deletion:${item.entry.tombstoneId}`}
                          entry={item.entry}
                          selected={pickedEntry?.tombstoneId === item.entry.tombstoneId}
                          onPick={() => setPickedDeletion(item.entry.tombstoneId)}
                        />
                      ),
                    )}
                  </div>
                ))}
            </div>
            {view.state === "loading" && (
              <>
                <span className="sr-only">正在读{HISTORY_TITLE}…</span>
                <Skeleton />
              </>
            )}
            {view.state === "unavailable" && (
              <div className="mx-4 mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-3">
                <p className="text-[13px] leading-6 text-(color:--c-9a5a00)">{view.message}</p>
                <button
                  type="button"
                  onClick={() => {
                    setLoad(null);
                    void reload();
                    void reloadCurrent();
                  }}
                  className="mt-2 rounded-lg border border-(color:--c-e6d8c2) bg-white px-3 py-1.5 text-[12px] text-(color:--c-8b5716) transition hover:bg-(color:--c-fffdf9)"
                >
                  重试
                </button>
              </div>
            )}
            {timeline.length === 0 && (view.state === "empty" || view.state === "ready") && (
              // 字色到 3:1（BACKUP2：打开书不再多打一份，只开过的书历史是空的，这一句常见了；~~--c-a1968b~~ 2.61:1，default-contrast 量出来的）。
              <p data-history-empty="" className="px-4 py-6 text-center text-[13px] leading-6 text-(color:--c-8d8278)">
                {/* 搜着、后端那一串还没回来：先不说「没有找到」——更早的那几条可能就在路上（EXP-BATCH45 第 2 条）。 */}
                {needle !== "" && listsDeletions && (deletionsListed === null || (deletionsListed.entries === null && deletionsListed.failure === null))
                  ? "正在搜索…"
                  : needle !== ""
                    ? `没有找到「${needle}」。`
                    : filter === "deleted"
                      ? NO_DELETIONS
                      : view.state === "empty"
                        ? view.message
                        : NO_DELETIONS}
              </p>
            )}
            {deletionsListed !== null && deletionsListed.entries === null && deletionsListed.failure !== null && (
              <p className="mx-4 mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[12px] leading-5 text-(color:--c-9a5a00)">
                {failedLine("读取删除记录失败：", reasonOf(deletionsListed.failure))}
              </p>
            )}
            {deletionsListed !== null && deletionsListed.entries !== null && deletionsListed.nextBefore !== null && (
              <LoadOlder feed={deletionsListed} onLoad={deletionFeed.loadMore} />
            )}
            {(view.state === "ready" || view.state === "empty") && (
              <p data-retention-note className="px-4 pt-4 text-[11px] leading-5 text-(color:--c-8d8277)">
                {RETENTION_NOTE}
              </p>
            )}
          </div>
          </>
        ) : work !== null ? (
          <ItemTree
            work={work}
            selected={item}
            onPick={setItem}
            query={itemQuery}
            onQuery={setItemQuery}
            collapsed={itemCollapsed}
            onToggle={(key) => setItemCollapsed((held) => (held.includes(key) ? held.filter((one) => one !== key) : [...held, key]))}
          />
        ) : null}
      </LeftRail>

      <div data-history-page="" style={mainStyle} className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-(color:--c-fffdf9)">
        {notice !== null && (
          <p role="status" className="shrink-0 border-b border-(color:--c-ece5dc) bg-(color:--c-f0ece6) px-8 py-2 text-[13px] leading-6 text-(color:--c-5c554e)">
            {notice}
          </p>
        )}
        {blockedVerb !== null && session !== null && session.saveStatus === "error" && (
          <LeaveBlockedNotice
            className="mx-8 my-2 shrink-0"
            message={blockedBefore(blockedVerb)}
            retryWrite={session.retryWrite}
            onDismiss={() => setBlockedVerb(null)}
          />
        )}
        <div data-history-pane="detail" className="flex min-h-0 flex-1 flex-col">
          {mode === "item" ? (
            item === null ? (
              <p data-item-none="" className="px-10 pt-9 text-[13px] text-(color:--c-978c82)">
                在左边选一样，看它的历史。
              </p>
            ) : (
              <>
              {/* live 正画着 diff：卡片上「只恢复当前项」灰着，这里说为什么（同全书详情底下「还原」那一句；CONTROL 10-14：按不下去的那一步旁边说为什么）。 */}
              {liveLocked && <LiveLockedReason what="恢复" className="mx-10 mt-4 shrink-0" />}
              <ItemTimeline
                key={`${item.kind}:${item.id}`}
                kind={item.kind}
                itemId={item.id}
                now={now}
                generation={generation}
                expanded={itemExpanded[`${item.kind}:${item.id}`] ?? null}
                onExpanded={(next) => setItemExpanded((held) => ({ ...held, [`${item.kind}:${item.id}`]: next }))}
                restoreButton={restoreButton}
                onShowInBook={showInBook}
                onOpen={openWordOf(item.kind) === null ? null : () => openItem(item)}
                kicker={item.kind === "chapter" && work !== null && work.chapters.some((one) => one.id === item.id) ? (chapterLabel(work, item.id).split(" ")[0] ?? undefined) : undefined}
              />
              </>
            )
          ) : pickedEntry !== null ? (
            <DeletionDetail
              key={pickedEntry.tombstoneId}
              entry={pickedEntry}
              now={now}
              busy={busy}
              blocked={liveLocked ? <LiveLockedReason what="撤回删除" /> : askBlocked}
              onRestore={(dependencies) => void restoreDeletion(pickedEntry, dependencies)}
            />
          ) : selected === null ? (
            currentDetail
          ) : (
            <VersionDetail
              key={selected.id}
              row={selected}
              liveLocked={liveLocked}
              generation={generation}
              onRename={(label) => rename(selected, label)}
              onAskDelete={() => setConfirming({ kind: "delete", version: selected })}
              onAskRestore={() => void askRestore(selected)}
              compare={compareShape}
              onCompare={setCompareShape}
              onTakeBackItem={(target) => setTakingBack({ versionId: selected.id, kind: target.kind, id: target.id })}
              onItemHistory={(change: HistoryChange) => showItem({ kind: change.kind, id: change.id })}
            />
          )}
        </div>

      {takingBack !== null && (
        <TakeBackDialog
          key={`${takingBack.versionId}:${takingBack.kind}:${takingBack.id}`}
          versionId={takingBack.versionId}
          kind={takingBack.kind}
          itemId={takingBack.id}
          onClose={() => setTakingBack(null)}
          onDone={(message) => {
            setTakingBack(null);
            setNotice(message);
            // 拿回先存了「还原前」：列表、「当前」、清单都重读；回执说的那一份在「全部」里。
            setFilter("all");
            void refreshAfterChange();
          }}
        />
      )}
      {confirming !== null && confirming.kind === "restore" && (
        <RestoreDialog
          impact={confirming.impact}
          now={now}
          restoring={busy}
          liveLocked={liveLocked}
          dialogRef={confirmRef}
          onCancel={() => setConfirming(null)}
          onConfirm={() => void restore(confirming.version)}
        />
      )}
      {confirming !== null && confirming.kind === "delete" && (
        <Dialog
          label="删除确认"
          dialogRef={confirmRef}
          onCancel={() => setConfirming(null)}
          action={{
            text: busy ? "正在删除…" : "删除",
            disabled: busy,
            danger: true,
            onClick: () => void remove(confirming.version),
          }}
        >
          <p className="text-[14px] leading-6 text-(color:--c-3f3934)">
            要删除版本「{versionTitle(confirming.version)}」吗？
          </p>
          <p className="mt-2 text-[13px] leading-6 text-(color:--c-8d8277)">
            删除后无法恢复。作品内容不受影响。
          </p>
        </Dialog>
      )}
      {confirming !== null && confirming.kind === "takeBack" && (() => {
        const clock = clockLabel(confirming.version.createdAt, now);
        const takeBackView = chapterRestoreConfirmView(confirming.text, confirming.currentText, clock);
        return (
          <Dialog
            label="恢复当前章确认"
            dialogRef={confirmRef}
            onCancel={() => setConfirming(null)}
            action={{
              text: busy ? "正在恢复…" : TAKE_BACK_CHAPTER,
              disabled: busy || liveLocked,
              onClick: () => void takeBack(confirming.version, confirming.chapter),
            }}
          >
            <p className="text-[12px] text-(color:--c-a1968b)">{confirming.chapter.label}</p>
            <p className="mt-1 text-[14px] leading-6 text-(color:--c-3f3934)">{takeBackView.prompt}</p>
            {/* 覆盖多少字：这一句是作者真正要判断的那一句，所以给它自己的一块底色。 */}
            <p className="mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-6 text-(color:--c-9a5a00)">
              {takeBackView.cost}
            </p>
            <p className="mt-2 text-[13px] leading-6 text-(color:--c-8d8277)">{takeBackView.reassurance}</p>
            {liveLocked && <LiveLockedReason what="恢复当前章" className="mt-2" />}
          </Dialog>
        );
      })()}
      </div>
    </>
  );
}
