import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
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
  restoreTombstone,
} from "../api/writes";
import { UNDO_CONFIRM } from "../agent/ChangeListPanel";
import { askBlockedNow, useAskBlocked } from "../agent/roundRunning";
import { DeletionDetail, DeletionRow } from "./DeletionTimeline";
import {
  NO_DELETIONS,
  TIMELINE_SEARCH_PLACEHOLDER,
  deletionMatches,
  deletionTitle,
  fetchDeletions,
  mergeTimeline,
  RESTORE_FAILED,
  restoredLine,
  sectionCountLine,
  type TimelineDeletion,
} from "./timeline";
import { useLiveLock, useOptionalSession } from "../session";
import { blockedBefore, settleBeforeLeaving } from "../packages/library";
import { LeaveBlockedNotice } from "../packages/LeaveNotice";
import { focusables, trapTarget } from "../settings/focusTrap";
import { Glyph } from "../ui";
import {
  TAKE_BACK_CHAPTER,
  chapterRestoreConfirmView,
  chapterTakeBackOutcomeMessage,
  chapterTakeBackView,
} from "./chapterVersions";
import { ChangeSection } from "./ChangeSection";
import { TakeBackDialog } from "./TakeBackDialog";
import { ItemHistoryView } from "./ItemHistoryView";
import {
  CHANGE_FILTERS,
  COMPARE_FILTERED_EMPTY,
  NO_COMPARE_FILTER,
  filtering,
  type CompareFilter,
  type HistoryKind as HistoryKindName,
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

/** 可视区窄于这个宽度就单栏（设计第 2 节）。量的是窗口，不是面板：面板自己的宽是从窗口算出来的。 */
const SINGLE_COLUMN_BELOW = 760;

/** 筛选那一行的「全部」「删除」「手动保存」：不收缩、不折行、不省略（作者 11-14）。 */
const FIXED_FILTER_TAB = "shrink-0 whitespace-nowrap";
/**
 * 「本章 · 章名」那一颗：占剩下的宽度（`grow`，最多到字的全宽 `max-w-max`），省略号在尾巴上（`truncate`）——省的只是章名。`basis` 是摆得下
 * 「本章 · …」的宽（12px 字五个字宽 + 左右内边距）：剩下的不到这么宽就整颗换到第二行，「本章」两个字始终看得见。
 */
const CHAPTER_FILTER_TAB = "min-w-0 max-w-max grow basis-[calc(5em+1.5rem)] truncate";

function useSingleColumn(): boolean {
  const [single, setSingle] = useState(() => window.innerWidth < SINGLE_COLUMN_BELOW);
  useEffect(() => {
    const onResize = () => setSingle(window.innerWidth < SINGLE_COLUMN_BELOW);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return single;
}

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
      version: HistoryRow;
      chapter: ChapterRef;
      /** 那一份里这一章的正文（`chapterTakeBackView` 判过 `ready` 才拿得到）。 */
      text: string;
      /** 屏幕上这一章此刻的样子，草稿优先——确认框要说「现在的多少字会被覆盖」。 */
      currentText: string;
    };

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
    paper: "bg-[#55483f]/[0.08] text-[#55483f]/70",
    accent: "bg-[#f4b942]/20 text-[#9a5a00]",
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
    <span title="手动保存的版本一直保留" className="inline-flex shrink-0 text-[12px] text-[#b07a2e]">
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
 * 行首和名字对齐（左边让出时间那一格）。
 */
function SummaryText({ line }: { line: SummaryLine | null }) {
  if (line === null) return null;
  return (
    <span
      data-row-summary
      className={`mt-0.5 block truncate pl-12 text-[12px] tabular-nums ${
        line.faint ? "text-[#c4bab0]" : "text-[#a1968b]"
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
        selected ? "bg-white ring-1 ring-[#e6d8c2]" : "cursor-pointer hover:bg-white/70"
      }`}
    >
      <span className="flex items-center gap-2">
        {/* 真实时钟，只写时分；日期在段抬头上。版本轴那边用的是时间点名，两者靠词形分开。 */}
        <span data-row-clock className="w-10 shrink-0 text-[12px] tabular-nums text-[#a1968b]">
          {rowClock(version.createdAt)}
        </span>
        <span data-row-title className="min-w-0 truncate text-[13px] text-[#3f3934]">
          {versionTitle(version)}
        </span>
        <Marks version={version} />
      </span>
      {/* 摘要还没回来（刚存下、当场插进来的那一行）就先不画——编一句「没有差别」是假话。 */}
      <SummaryText line={version.summary === null ? null : summaryLine(version.summary)} />
    </div>
  );
}

/** 读取中：几条灰条，不是一句「正在读…」（单子第 7 条）。读屏那一句藏在列表的 `aria-busy` 和这一行隐形字里。 */
function Skeleton() {
  const widths = ["w-40", "w-28", "w-48", "w-32", "w-44"];
  return (
    <div aria-hidden="true" data-history-skeleton className="px-4 pt-3">
      <div className="mb-3 h-3 w-12 rounded bg-[#ece5dc] motion-safe:animate-pulse" />
      {widths.map((width, index) => (
        <div key={index} className="flex items-center gap-3 py-2.5">
          <div className="h-3 w-9 shrink-0 rounded bg-[#ece5dc] motion-safe:animate-pulse" />
          <div className={`h-3 ${width} rounded bg-[#ece5dc] motion-safe:animate-pulse`} />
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
      <label htmlFor="history-save-label" className="block text-[12px] text-[#8d8277]">
        版本名称
      </label>
      <input
        id="history-save-label"
        ref={input}
        value={label}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1.5 w-full rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[13px] text-[#3f3934] outline-none transition focus:border-[#c59a62]"
      />
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-3 py-1.5 text-[12px] text-[#8d8277] transition hover:bg-[#f5f1eb]"
        >
          取消
        </button>
        <button
          type="submit"
          disabled={!canSave(label) || busy}
          className="rounded-lg bg-[#172c2a] px-3.5 py-1.5 text-[12px] text-[#f6e7b0] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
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
      className="shrink-0 rounded-lg bg-[#172c2a] px-4 py-2 text-[13px] text-[#f6e7b0] transition hover:bg-[#22403c] disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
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
      className="absolute inset-0 z-30 grid place-items-center bg-[#172c2a]/35 p-6"
    >
      <div className="w-[420px] max-w-full rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl">
        {children}
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancel}
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
          >
            取消
          </button>
          {action !== null && (
            <button
              type="button"
              disabled={action.disabled}
              onClick={action.onClick}
              className={`rounded-lg px-4 py-2 text-[13px] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec] ${
                action.danger === true ? "bg-[#9c4c4c] text-white" : "bg-[#172c2a] text-[#f6e7b0]"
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
      {view.state === "loading" && <p className="text-[13px] text-[#6b6058]">正在检查此版本…</p>}
      {(view.state === "gone" || view.state === "unavailable") && (
        <p className="text-[13px] leading-6 text-[#6b6058]">{view.message}</p>
      )}
      {view.state === "ready" && (
        <>
          <p className="text-[14px] leading-6 text-[#3f3934]">{view.prompt}</p>
          {view.warning === null ? (
            <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">{RESTORE_REASSURANCE}</p>
          ) : (
            <p className="mt-2 rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-6 text-[#9a5a00]">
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
    <p data-live-locked-reason="" className={`text-[12px] leading-5 text-[#a1968b] ${className}`}>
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
  busy,
  liveLocked,
  filterChapter,
  chapterText,
  generation,
  onRename,
  onAskDelete,
  onAskRestore,
  onAskTakeBack,
  compare,
  onCompare,
  onTakeBackItem,
  onItemHistory,
}: {
  row: HistoryRow;
  busy: boolean;
  /** live mode 正画着 diff：底部「只拿回这一章」「还原到这一份」灰着，底下说为什么。 */
  liveLocked: boolean;
  /** 筛选在「本章」时是哪一章（底部「只拿回这一章」默认跟它）；别的筛选是 `null`。 */
  filterChapter: ChapterRef | null;
  chapterText: (chapterId: string) => string | null;
  /** 面板每做成一次改动（存、还原、拿回、改名、删除）加一：清单、那一份里这一章的正文都重读。 */
  generation: number;
  onRename: (label: string) => Promise<boolean>;
  onAskDelete: () => void;
  onAskRestore: () => void;
  onAskTakeBack: (chapter: ChapterRef, text: string, currentText: string) => void;
  /** 比对清单的筛选（单 31 第二步 ③：在这一份里按名字搜、只看哪一种变化、哪一类）。 */
  compare: CompareFilter;
  onCompare: (next: CompareFilter) => void;
  /** 清单里点开的那一条「只拿回这一样」（这一份里的样子）；现在不在书里的那一章底部那颗也走它。 */
  onTakeBackItem: (target: { kind: HistoryKindName; id: string }) => void;
  /** 清单里点开的那一条「这一样的历史」。 */
  onItemHistory: (change: HistoryChange) => void;
}) {
  const manual = isManual(row);
  const [comparing, setComparing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [openedChapter, setOpenedChapter] = useState<ChapterRef | null>(null);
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

  // 底部「只拿回这一章」跟哪一章：点开的那一章优先（作者正看着它），没有就是「本章」筛选的那一章。
  const takeBackChapter = openedChapter ?? filterChapter;

  const summary = row.summary;
  const section = comparing ? (
    summary !== null && summary.status === "missing" ? (
      <p className="mt-6 text-[13px] text-[#a1968b]">此版本的文件已不存在，无法比较还原后的变化。</p>
    ) : (
      <ChangeSection
        key={`restore:${generation}`}
        from={CURRENT_BOOK}
        to={row.id}
        direction="restore"
        title={SECTION_TITLE.restore}
        emptySentence={filtering(compare) ? COMPARE_FILTERED_EMPTY : NO_CHANGES_TO_RESTORE}
        onChapterOpened={setOpenedChapter}
        filter={compare}
        onTakeBack={onTakeBackItem}
        onItemHistory={onItemHistory}
      />
    )
  ) : summary === null ? (
    <p className="mt-6 text-[13px] text-[#a1968b]">刚保存，正在比较此版本的修改…</p>
  ) : summary.status !== "ok" ? (
    <section aria-label={SECTION_TITLE.since} className="mt-6">
      <h4 className="text-[12px] font-semibold text-[#766b60]">{SECTION_TITLE.since}</h4>
      <p className="mt-3 text-[13px] text-[#a1968b]">{sectionStatusSentence(summary.status)}</p>
    </section>
  ) : (
    <ChangeSection
      key={`since:${generation}`}
      from={summary.baseId ?? ""}
      to={row.id}
      direction="since"
      title={SECTION_TITLE.since}
      emptySentence={filtering(compare) ? COMPARE_FILTERED_EMPTY : NO_CHANGES}
      onChapterOpened={setOpenedChapter}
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
                  className="w-full rounded-lg border border-[#c59a62] bg-white px-2.5 py-1 font-serif text-[20px] font-semibold text-[#273331] outline-none"
                />
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {manual ? (
                  <h3 className="min-w-0 break-words font-serif text-[20px] font-semibold text-[#273331]">
                    <button
                      ref={renameButton}
                      type="button"
                      title="点击重命名"
                      aria-label={`重命名：${versionTitle(row)}`}
                      onClick={() => setDraft(versionTitle(row))}
                      className="rounded-md text-left decoration-[#d8cfc4] decoration-dotted underline-offset-4 transition hover:underline"
                    >
                      {versionTitle(row)}
                    </button>
                  </h3>
                ) : (
                  <h3 className="min-w-0 break-words font-serif text-[20px] font-semibold text-[#273331]">
                    {versionTitle(row)}
                  </h3>
                )}
                <Marks version={row} />
              </div>
            )}
            <p className="mt-1 text-[13px] tabular-nums text-[#8d8277]">{fullClock(row.createdAt)}</p>
          </div>
          <button
            type="button"
            aria-pressed={comparing}
            onClick={() => {
              setComparing(!comparing);
              setOpenedChapter(null);
            }}
            className={`mt-1 shrink-0 rounded-full border px-3 py-1 text-[12px] transition ${
              comparing
                ? "border-transparent bg-[#172c2a] text-[#f6e7b0]"
                : "border-[#e3d9cc] bg-white text-[#75695f] hover:border-[#d1c2ae]"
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
            className="w-[160px] rounded-lg border border-[#e1d8ce] bg-white px-2.5 py-1 text-[12px] text-[#3f3934] outline-none focus:border-[#b9a98f]"
          />
          <div role="group" aria-label="只看" className="inline-flex rounded-lg bg-[#ece5dc] p-0.5">
            {CHANGE_FILTERS.map((one) => {
              const on = one.key === "all" ? compare.change.length === 0 : compare.change.includes(one.key);
              return (
                <button
                  key={one.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onCompare({ ...compare, change: one.key === "all" ? [] : [one.key] })}
                  className={`rounded-md px-2.5 py-0.5 text-[12px] transition ${on ? "bg-white text-[#3f3934] shadow-sm" : "text-[#766b60] hover:text-[#3f3934]"}`}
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
            className="rounded-lg border border-[#e1d8ce] bg-white px-2 py-1 text-[12px] text-[#5c554e]"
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
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[#ece5dc] px-8 py-4">
        {manual && (
          <button
            type="button"
            onClick={onAskDelete}
            className="rounded-lg px-3 py-2 text-[13px] text-[#9c4c4c] transition hover:bg-[#f6e0e0]/60"
          >
            删除此版本
          </button>
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {takeBackChapter !== null && (
            <TakeBack
              key={`${takeBackChapter.id}:${generation}`}
              row={row}
              chapter={takeBackChapter}
              chapterText={chapterText}
              disabled={busy || liveLocked}
              onAsk={onAskTakeBack}
              onPutBack={() => onTakeBackItem({ kind: "chapter", id: takeBackChapter.id })}
            />
          )}
          <button
            type="button"
            disabled={liveLocked}
            onClick={onAskRestore}
            className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:opacity-60"
          >
            还原到此版本
          </button>
        </div>
        {liveLocked && (
          <LiveLockedReason what={takeBackChapter === null ? "还原" : "还原、恢复当前章"} className="w-full text-right" />
        )}
      </div>
    </>
  );
}

/**
 * 底部那颗「只拿回这一章」（原「本章历史」那一颗搬过来的）。先问那一份里这一章是什么样（`GET /chapters/{id}/history/{v}`）：
 * 拿得到正文才出按钮；那一份里没有这一章、读不出来、刚被清理掉——按钮不出，说一句为什么（`chapterTakeBackView`）。
 * 这一章现在已经不在书里了（单 31 第二步 ②）：按钮照出，走「只拿回这一样」那个框（`onPutBack`，照那一份里的样子放回原来的位置、牵连的列出来勾）。
 * ~~「这一章现在不在书里了，拿不回来。」、不出按钮~~：那时只有写正文这一条路，写回去必然 404。
 */
function TakeBack({
  row,
  chapter,
  chapterText,
  disabled,
  onAsk,
  onPutBack,
}: {
  row: HistoryRow;
  chapter: ChapterRef;
  chapterText: (chapterId: string) => string | null;
  disabled: boolean;
  onAsk: (chapter: ChapterRef, text: string, currentText: string) => void;
  /** 这一章现在不在书里了：拿回走「只拿回这一样」那个框（放回原来的位置）。 */
  onPutBack: () => void;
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
    <span data-take-back-note className="max-w-[320px] text-[12px] leading-5 text-[#a1968b]">
      {chapter.label}：{text}
    </span>
  );
  if (view.state === "loading") return null;
  if (view.state !== "ready") return note(view.message);
  if (currentText === null) {
    return (
      <span className="flex items-center gap-2">
        <span className="max-w-[220px] truncate text-[12px] text-[#a1968b]">{chapter.label}（已从作品中删除）</span>
        <button
          type="button"
          data-put-back-chapter=""
          disabled={disabled}
          onClick={onPutBack}
          className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {TAKE_BACK_CHAPTER}
        </button>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2">
      <span className="max-w-[220px] truncate text-[12px] text-[#a1968b]">{chapter.label}</span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onAsk(chapter, view.text, currentText)}
        className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {TAKE_BACK_CHAPTER}
      </button>
    </span>
  );
}

export function HistoryPanel({
  onClose,
  onRestored,
  chapter = null,
  chapterText = () => null,
  onChapterRestored = () => {},
  liveLocked = false,
  initialItem = null,
}: {
  onClose: () => void;
  /** 从那一样自己身上打开（「这张卡的历史」，单 31 第二步 ③）：右边直接摆它的历史。换了一样（`at` 变了）跟着换。 */
  initialItem?: { readonly kind: HistoryKindName; readonly id: string; readonly at: number } | null;
  /**
   * 还原成功之后。**调用点必须把整个应用的状态换掉**——理由见 `VariantA` 里
   * `afterWorkReplaced` 那段注释，那是这条不变量今天唯一的落点。
   *
   * `message` 是已经组装好的那句回执（「已还原到「X」，还原前的样子存在「还原前 · 01:22」。」）。2026-09-30 起**面板
   * 还原之后不关**，这句话就画在面板里；调用点只在两种时候要自己把它送到作者眼前：读不回来、只能整页重载的那条兜底路
   * （重载会把面板连同这句话一起带走，见 `restoreNotice.ts`），以及还原在路上时作者已经把面板关了。
   */
  onRestored: (restored: HistoryRestoreResponse, message: string) => void;
  /** 当前那一章（「本章」筛选、默认拿回的那一章）；书里一章都没有是 `null`，那时不画「本章」。 */
  chapter?: ChapterRef | null;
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
  /** 筛选（单 31 第一步：全部 / 删除 / 手动保存，另有「本章」）。「删除」那一档存档一份不列。 */
  const [filter, setFilter] = useState<PanelFilter>("all");
  /** 时间线上的删除条目（`GET /history/timeline?show=deleted`，`timeline.ts`）；没读回来是 `null`。 */
  const [deletions, setDeletions] = useState<Fetched<TimelineDeletion[]> | null>(null);
  /** 按名字搜（存档的名字、删除的名字和连带删掉的名字）。 */
  const [query, setQuery] = useState("");
  /** 选中的那一条删除（墓碑 id）；选中存档 / 「当前」时是 `null`。 */
  const [pickedDeletion, setPickedDeletion] = useState<string | null>(null);
  // 时间线上那一条删除的「撤回删除」：回答中 / 全自动在跑时按不下去那一句里的动作（单 copy-pass B 段，~~拿回~~）。
  const askBlocked = useAskBlocked("撤回删除");
  /** 比对清单的筛选（单 31 第二步 ③）：在这一份里按名字搜、只看哪一种变化、哪一类。换一份照旧带着。 */
  const [compareShape, setCompareShape] = useState<CompareFilter>(NO_COMPARE_FILTER);
  /** 「只拿回这一样」那个框开着拿的是哪一份里的哪一样。 */
  const [takingBack, setTakingBack] = useState<{ versionId: string; kind: HistoryKindName; id: string } | null>(null);
  /** 右边那一栏在看哪一样的历史（单 31 第二步 ③）；`null` = 照常看选中的那一份。 */
  const [itemView, setItemView] = useState<{ kind: HistoryKindName; id: string } | null>(
    initialItem === null ? null : { kind: initialItem.kind, id: initialItem.id },
  );
  // 面板开着时又从别的卡点了「这张卡的历史」：换成那一样。
  const [seenItemAt, setSeenItemAt] = useState(initialItem?.at ?? 0);
  if (initialItem !== null && initialItem.at !== seenItemAt) {
    setSeenItemAt(initialItem.at);
    setItemView({ kind: initialItem.kind, id: initialItem.id });
    setPickedDeletion(null);
  }
  /** 选中的那一份的 id；`null` 是「当前」那一行。打开时选中「当前」。 */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 单栏时在看详情（`true`）还是列表。两栏时不用它：两边都在。 */
  const [detailOpen, setDetailOpen] = useState(false);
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
  const single = useSingleColumn();

  const dialogRef = useRef<HTMLDivElement>(null);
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

  const reloadDeletions = useCallback(async () => {
    setDeletions(await fetchDeletions());
  }, []);

  useEffect(() => {
    void reload();
    void reloadCurrent();
    void reloadDeletions();
  }, [reload, reloadCurrent, reloadDeletions]);

  // 打开时焦点进列表（↑ / ↓ 当场就能走），关掉时还给打开它的那颗按钮。同 `SettingsModal`。
  useEffect(() => {
    const opener = document.activeElement;
    listRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  const view = historyListView(load, now, filter === "deleted" ? "all" : filter, chapter?.id ?? null);
  const needle = query.trim();
  /** 列出来的存档（筛过、搜过）。「删除」那一档一份不列。 */
  const rows =
    filter === "deleted" || view.state !== "ready"
      ? []
      : view.sections.flatMap((section) => section.rows).filter((row) => needle === "" || versionTitle(row).includes(needle));
  const deletionList = deletions !== null && deletions.ok ? deletions.value : [];
  /** 列出来的删除条目：「全部」「删除」两档里有，「手动保存」「本章」里没有；搜的词照样筛。删除条目不过期，一条都不按日子筛。 */
  const shownDeletions = filter === "all" || filter === "deleted" ? deletionList.filter((entry) => deletionMatches(entry, needle)) : [];
  const timeline = mergeTimeline(rows, shownDeletions, now);
  const pickedEntry = pickedDeletion === null ? null : (deletionList.find((entry) => entry.tombstoneId === pickedDeletion) ?? null);
  /** 选中的那一份此刻不在列表里（筛掉了、被自动清理掉了、还没读回来）：当作「当前」。 */
  const selected = rows.find((row) => row.id === selectedId) ?? null;
  const showList = !single || !detailOpen;
  const showDetail = !single || detailOpen;
  const allRows = load !== null && load.ok ? load.value : [];
  const latestTitle = (() => {
    if (current === null || !current.ok || current.value.latestId === null) return null;
    const latest = allRows.find((row) => row.id === current.value.latestId);
    return latest === undefined ? null : versionTitle(latest);
  })();
  const identical = current !== null && current.ok && current.value.identical;

  useEffect(() => {
    if (!showList) return;
    if (refocusList.current) {
      refocusList.current = false;
      listRef.current?.focus();
    }
    if (!revealSelected.current) return;
    revealSelected.current = false;
    const option = document.getElementById(optionDomId(selected?.id ?? null));
    // jsdom 没有 `scrollIntoView`。
    option?.scrollIntoView?.({ block: "nearest" });
  }, [selected, showList]);

  /** 做成了一次改动：列表、「当前」都重读，详情里那几节跟着 `generation` 重读。 */
  const refreshAfterChange = async () => {
    setGeneration((held) => held + 1);
    await Promise.all([reload(), reloadCurrent(), reloadDeletions()]);
  };

  const pick = (id: string | null) => {
    setPickedDeletion(null);
    setItemView(null);
    setSelectedId(id);
    // 单栏时点一行就是进它的详情；两栏时详情本来就在右边。
    if (single) setDetailOpen(true);
  };

  const backToList = () => {
    setDetailOpen(false);
    revealSelected.current = true;
    refocusList.current = true;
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
    // 选中的那一条删除在「手动保存」「本章」里不列：回到「当前」。
    if (next !== "all" && next !== "deleted") setPickedDeletion(null);
    // 选中的那一份在新的这一档里不在了，就回到「当前」——详情里不画一份列表里找不到的。
    if (selected === null) return;
    if (next === "deleted") {
      setSelectedId(null);
      return;
    }
    const kept = historyListView(load, now, next, chapter?.id ?? null);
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
    } else {
      // 先拿回作者勾上的那几条依赖（按列出来的先后），一条没成就停，说那一句；都成了再拿回这一条。拿回过一条就整份重读。
      let failed: WriteFailure | null = null;
      let restoredAny = false;
      for (const id of [...dependencies, entry.tombstoneId]) {
        const answered = await restoreTombstone(id);
        if (!answered.ok) {
          failed = answered.failure;
          break;
        }
        restoredAny = true;
      }
      if (restoredAny) await session.reloadWork();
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

  const takeBack = async (version: HistoryRow, target: ChapterRef) => {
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
      // 一层一层收：确认框 → 起名框 → 单栏的详情 → 面板。还原 / 存 / 删 / 拿回在路上时不收：那句回执还没说出来。
      event.preventDefault();
      if (busy) return;
      if (confirming !== null) setConfirming(null);
      else if (naming !== null) closeNaming();
      else if (single && detailOpen) backToList();
      else onClose();
      return;
    }
    if (event.key === "Tab") {
      const root = confirmRef.current ?? dialogRef.current;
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
    // 单栏看详情时列表不在屏幕上；两栏时焦点在详情里（长长的对照要滚），↑ / ↓ 也留给它。
    if (!showList || target?.closest("[data-history-pane='detail']") != null) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    // 回车在单栏时进详情。焦点在一颗按钮上时回车是按那颗按钮，不归这里。
    if (event.key === "Enter" && single && target?.closest("button") == null) {
      event.preventDefault();
      setDetailOpen(true);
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

  const filters: [PanelFilter, string][] = [
    ["all", "全部"],
    // 只看删除（单 31 第一步，CONTROL 11-10 改：「最近删除」并进时间线）。
    ["deleted", "删除"],
    ["manual", "手动保存"],
    ...(chapter === null ? [] : ([["chapter", `本章 · ${chapter.label}`]] as [PanelFilter, string][])),
  ];

  const currentLine = currentSummaryLine(current, latestTitle);

  const currentDetail = (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-7">
        <div className="flex items-center gap-2">
          <h3 className="font-serif text-[20px] font-semibold text-[#273331]">当前</h3>
          <Chip tone="accent">未保存</Chip>
        </div>
        <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">作品当前内容，尚未保存为版本。</p>
        {current === null ? (
          <p className="mt-6 text-[13px] text-[#a1968b]">正在与最近的版本比较…</p>
        ) : !current.ok ? (
          <p className="mt-6 rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-6 text-[#9a5a00]">
            {failedLine("与最近的版本比较失败：", reasonOf(current.failure))}仍可正常保存。
          </p>
        ) : current.value.latestId === null ? (
          <p className="mt-6 text-[13px] text-[#a1968b]">还没有保存任何版本，无可比较。</p>
        ) : current.value.identical ? (
          <p className="mt-6 text-[13px] text-[#a1968b]">
            {latestTitle === null ? "与最近的版本相同" : `与「${latestTitle}」相同`}，没有需要保存的修改。
          </p>
        ) : current.value.summary.status !== "ok" ? (
          <p className="mt-6 text-[13px] text-[#a1968b]">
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
      <div className="shrink-0 border-t border-[#ece5dc] px-8 py-4">
        {naming?.origin === "detail" && (
          <div className="mb-3 max-w-[360px] rounded-xl border border-[#e1d8ce] bg-white/60 p-4">
            {saveForm("detail")}
          </div>
        )}
        <div className="flex items-center gap-3">
          <SaveButton
            origin="detail"
            open={naming?.origin === "detail"}
            disabled={identical}
            hint="与最近的版本相同，无需保存"
            buttonRef={detailSaveRef}
            onClick={() => openNaming("detail")}
          />
          {identical && (
            <span className="text-[12px] text-[#a1968b]">与最近的版本相同，无需保存。</span>
          )}
        </div>
      </div>
    </>
  );

  return (
    <div
      className="fixed inset-0 z-40 grid place-items-center bg-[#172c2a]/35 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={HISTORY_TITLE}
        data-layout={single ? "single" : "split"}
        className="relative flex h-[min(760px,calc(100vh-48px))] w-[min(1040px,calc(100vw-48px))] flex-col overflow-hidden rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="relative z-20 flex shrink-0 items-center gap-3 border-b border-[#e1d8ce] px-6 py-4">
          {single && detailOpen && (
            <button
              type="button"
              aria-label="回到列表"
              onClick={backToList}
              className="-ml-2 rounded-lg px-2 py-1 text-[15px] text-[#8d8277] transition hover:bg-[#f5f1eb]"
            >
              <Glyph name="back" />
            </button>
          )}
          <h2 className="min-w-0 flex-1 truncate font-serif text-[17px] font-semibold text-[#273331]">
            {HISTORY_TITLE}
          </h2>
          <div className="relative">
            <SaveButton
              origin="header"
              open={naming?.origin === "header"}
              buttonRef={headerSaveRef}
              onClick={() => openNaming("header")}
            />
            {naming?.origin === "header" && (
              <div className="absolute right-0 top-full mt-2 w-[320px] max-w-[calc(100vw-72px)] rounded-xl border border-[#d8cfc4] bg-[#fffdf9] p-4 shadow-xl">
                {saveForm("header")}
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label={`关闭${HISTORY_TITLE}`}
            onClick={onClose}
            className="-mr-2 rounded-lg px-2 py-1 text-[#8d8277] transition hover:bg-[#f5f1eb]"
          >
            <Glyph name="close" />
          </button>
        </header>

        {notice !== null && (
          <p
            role="status"
            className="shrink-0 border-b border-[#ece5dc] bg-[#f0ece6] px-6 py-2 text-[13px] leading-6 text-[#5c554e]"
          >
            {notice}
          </p>
        )}
        {blockedVerb !== null && session !== null && session.saveStatus === "error" && (
          <LeaveBlockedNotice
            className="mx-6 my-2 shrink-0"
            message={blockedBefore(blockedVerb)}
            retryWrite={session.retryWrite}
            onDismiss={() => setBlockedVerb(null)}
          />
        )}

        <div className="flex min-h-0 flex-1">
          {showList && (
            <div
              data-history-pane="list"
              className={`flex min-h-0 flex-col bg-[#f7f4ef] ${
                single ? "w-full" : "w-[360px] shrink-0 border-r border-[#e1d8ce]"
              }`}
            >
              <div className="shrink-0 px-4 py-3">
                {/*
                  筛选那一行（作者 11-14「上面四个选项卡显示不全」，单子 order-history-tabs-item-filter）：~~四颗都 `min-w-0 truncate`~~——章名一长四颗一起被压，
                  前三颗成了「全… / 删… / 手动…」。现在「全部」「删除」「手动保存」不收缩、不省略（`FIXED_FILTER_TAB`）；「本章 · 章名」那一颗占剩下的宽度、
                  只省略章名的尾巴（`CHAPTER_FILTER_TAB`：省略号在尾巴上，「本章 · 」在头上），鼠标停上去看全名。剩下的连「本章 · …」都摆不下（窗口很窄）时
                  那一颗换到第二行（`flex-wrap`，那一颗的 `basis` 就是「摆得下『本章 · …』」那么宽）。宽度在真浏览器里量（e2e `history-filter-item.spec.ts`）。
                */}
                <div
                  role="group"
                  aria-label="筛选"
                  className="inline-flex max-w-full flex-wrap rounded-lg bg-[#ece5dc] p-0.5"
                >
                  {filters.map(([id, text]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={filter === id}
                      data-history-filter={id}
                      title={id === "chapter" ? text : undefined}
                      onClick={() => changeFilter(id)}
                      className={`${id === "chapter" ? CHAPTER_FILTER_TAB : FIXED_FILTER_TAB} rounded-md px-3 py-1 text-[12px] transition ${
                        filter === id
                          ? "bg-white text-[#3f3934] shadow-sm"
                          : "text-[#766b60] hover:text-[#3f3934]"
                      }`}
                    >
                      {text}
                    </button>
                  ))}
                </div>
                <input
                  type="search"
                  data-history-search=""
                  aria-label={TIMELINE_SEARCH_PLACEHOLDER}
                  placeholder={TIMELINE_SEARCH_PLACEHOLDER}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="mt-2 block w-full rounded-lg border border-[#e1d8ce] bg-white px-3 py-1.5 text-[13px] text-[#3f3934] outline-none focus:border-[#b9a98f]"
                />
              </div>
              <div data-history-scroll className="min-h-0 flex-1 overflow-y-auto pb-2">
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
                      selected === null ? "bg-white ring-1 ring-[#e6d8c2]" : "cursor-pointer hover:bg-white/70"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span aria-hidden="true" className="flex w-10 shrink-0 items-center">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#c59a62]" />
                      </span>
                      <span data-row-title className="min-w-0 truncate text-[13px] font-medium text-[#3f3934]">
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
                          className="sticky top-0 z-10 mb-1 flex items-baseline gap-2 border-y border-[#ece5dc] bg-[#f7f4ef] px-4 py-1.5"
                        >
                          <span className="min-w-0 truncate text-[12px] font-semibold text-[#766b60]">
                            {section.heading}
                          </span>
                          <span className="ml-auto shrink-0 text-[11px] tabular-nums text-[#b3a89c]">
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
                              onPick={() => {
                                setItemView(null);
                                setPickedDeletion(item.entry.tombstoneId);
                                if (single) setDetailOpen(true);
                              }}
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
                  <div className="mx-4 mt-2 rounded-lg bg-[#fdf1e6] px-3 py-3">
                    <p className="text-[13px] leading-6 text-[#9a5a00]">{view.message}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setLoad(null);
                        void reload();
                        void reloadCurrent();
                      }}
                      className="mt-2 rounded-lg border border-[#e6d8c2] bg-white px-3 py-1.5 text-[12px] text-[#8b5716] transition hover:bg-[#fffdf9]"
                    >
                      重试
                    </button>
                  </div>
                )}
                {timeline.length === 0 && (view.state === "empty" || view.state === "ready") && (
                  <p data-history-empty="" className="px-4 py-6 text-center text-[13px] leading-6 text-[#a1968b]">
                    {needle !== "" ? `没有找到「${needle}」。` : filter === "deleted" ? NO_DELETIONS : view.state === "empty" ? view.message : NO_DELETIONS}
                  </p>
                )}
                {deletions !== null && !deletions.ok && (filter === "all" || filter === "deleted") && (
                  <p className="mx-4 mt-2 rounded-lg bg-[#fdf1e6] px-3 py-2 text-[12px] leading-5 text-[#9a5a00]">
                    {failedLine("读取删除记录失败：", reasonOf(deletions.failure))}
                  </p>
                )}
                {(view.state === "ready" || view.state === "empty") && (
                  <p data-retention-note className="px-4 pt-4 text-[11px] leading-5 text-[#a0958a]">
                    {RETENTION_NOTE}
                  </p>
                )}
              </div>
            </div>
          )}

          {showDetail && (
            <div data-history-pane="detail" className="flex min-w-0 flex-1 flex-col">
              {itemView !== null ? (
                <ItemHistoryView
                  key={`${itemView.kind}:${itemView.id}`}
                  kind={itemView.kind}
                  itemId={itemView.id}
                  now={now}
                  generation={generation}
                  onBack={() => setItemView(null)}
                  onTakeBack={(versionId) => setTakingBack({ versionId, kind: itemView.kind, id: itemView.id })}
                />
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
                  busy={busy}
                  liveLocked={liveLocked}
                  filterChapter={filter === "chapter" ? chapter : null}
                  chapterText={chapterText}
                  generation={generation}
                  onRename={(label) => rename(selected, label)}
                  onAskDelete={() => setConfirming({ kind: "delete", version: selected })}
                  onAskRestore={() => void askRestore(selected)}
                  onAskTakeBack={(target, text, currentText) => {
                    if (liveLocked) return;
                    setConfirming({ kind: "takeBack", version: selected, chapter: target, text, currentText });
                  }}
                  compare={compareShape}
                  onCompare={setCompareShape}
                  onTakeBackItem={(target) => setTakingBack({ versionId: selected.id, kind: target.kind, id: target.id })}
                  onItemHistory={(change: HistoryChange) => setItemView({ kind: change.kind, id: change.id })}
                />
              )}
            </div>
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
            <p className="text-[14px] leading-6 text-[#3f3934]">
              要删除版本「{versionTitle(confirming.version)}」吗？
            </p>
            <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">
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
              <p className="text-[12px] text-[#a1968b]">{confirming.chapter.label}</p>
              <p className="mt-1 text-[14px] leading-6 text-[#3f3934]">{takeBackView.prompt}</p>
              {/* 覆盖多少字：这一句是作者真正要判断的那一句，所以给它自己的一块底色。 */}
              <p className="mt-2 rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-6 text-[#9a5a00]">
                {takeBackView.cost}
              </p>
              <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">{takeBackView.reassurance}</p>
              {liveLocked && <LiveLockedReason what="恢复当前章" className="mt-2" />}
            </Dialog>
          );
        })()}
      </div>
    </div>
  );
}
