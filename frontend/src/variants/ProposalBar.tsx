import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { FAMILY_GLYPH } from "../agent/ChangeListPanel";
import { STILL_SAVING_TITLE } from "../agent/proposalEdits";
import { kindBadges } from "../changeList";
import { useSession, type LiveOverviewRow } from "../session";
import { STATUS_INK, STATUS_WORD, type CardStatus } from "../statusWords";
import { Chevron, Glyph, Spinner } from "../ui";
import { useDiffViewOnPage } from "./DiffViewPicker";
import { LiveBar } from "./LiveHead";
import { adoptInOrder, batchStopNote, lockedTitleAmong } from "./liveBatch";
import { useLiveDeckUi } from "./liveDeckUi";
import { Progress, STATUS_GLYPH } from "./LiveProgressCard";

/**
 * 输入框上面那一条（作者 11-15，单子 order-tabs 5.2「提议 + 待处理合成一条，钉在输入框上面」）：「提议 N 条 · M 条待处理 · 最新：……」+ ⌃。这条对话一条提议都没有、
 * 也不在预览时不画。点了往上弹出一栏（照作者给的参考图：输入框上面往上弹出的一个圆角浮层，一行一项、自己有滚动条；~~浮在对话上面~~占地方、对话让出那么高，
 * 见下面 `return` 那一段）：
 *
 * - **最上面一格是原来的 live 胶囊条**（`LiveBar`，~~协作栏最上面那一行 `data-collab-head`~~）——‹ n/N ›、悬停计数出拖动条、版本、✓ ✓✓ ✕ 继续抽卡 / 撤销、
 *   diff 看法、放不下折进「···」、退出，看一张已处理的卡时那一档「只能看」，一样不少；胶囊下面那一格（继续抽卡的框、正在应用、停下那一句）排在它下面。只在预览时有。
 * - **下面一条一项**：预览时是原来「提议列表」那张卡的下半截（`Progress`：各档的数、多选 / 全选、一格一行、点一行跳过去），每一行右边加「预览 / 应用 / 不要」，
 *   处理过的写「已采纳 · 撤回」这类；不在预览时是这条对话全部的提议（会话里那份目录，`liveOverview`），「预览」= 进预览、停在这一条。顶上「全部应用」。
 * - 限高：协作那一格的一半，多了在自己里面滚。点外面、Esc 收起——**预览时点外面不收**：作者正在正文上看改动、点 diff，胶囊上那几颗得一直够得着。
 *
 * **作者自己进的预览这一栏自己打开**（点「进入」、点卡上 ↗、点一行「预览」都算）：胶囊上那几颗在预览时要一直够得着（fe 定的，截图给作者看）。~~进了预览就打开~~
 * ——live 一直开着（作者 10-15），AI 在预览没开时提了新的会顺势进预览（`liveMode.ts` 的 `entered`）；那一下也打开的话，弹出栏盖住协作栏下半截，刚回来的那一段话、
 * 失败那一格的「重试」都压在底下（e2e collab-running U6，第二期全量 @980cf00）。AI 顺势进来时这一栏收着，这一条右边是「预览中 n/N」+ 退出（作者收起它时也是这样），
 * 点一下展开。「进入 live mode」那一颗在这一条上（不在预览、有待处理时），~~协作栏最上面那一条「待处理 N 条 + 进入」~~；「目前无待处理」那一条删掉（作者
 * 11-15「删除协作对话主页的「目前无待处理」条」）。
 *
 * diff 看法挂到页面上那一下（`useDiffViewOnPage`）也在这里：这一条常驻（`CollabDock` 输入框那一截里），弹出栏收起时胶囊卸掉，那一下不能跟着没。
 */
export function ProposalBar() {
  const session = useSession();
  useDiffViewOnPage();
  const rows = session.liveOverview.rows;
  const nav = session.liveNav;
  const recalled = session.liveActive ? session.liveRecalled : null;
  const previewing = session.liveActive && (nav !== null || recalled !== null);
  const [open, setOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const [maxHeight, setMaxHeight] = useState<number | null>(null);

  // 作者自己进的预览自己打开（见文件头；`liveEnteredBy` 和进预览那一下同一拍写）；AI 顺势进来的不开。退出预览不收——作者可能还要接着处理。
  const enteredBy = session.liveEnteredBy;
  const wasPreviewing = useRef(previewing);
  useEffect(() => {
    if (previewing && !wasPreviewing.current && enteredBy === "author") setOpen(true);
    wasPreviewing.current = previewing;
  }, [previewing, enteredBy]);

  // 限高：协作那一格的一半（单子「限高（例这一组高度的一半）」）。窗口变高变矮跟着量。
  useLayoutEffect(() => {
    if (!open) return;
    const pane = shellRef.current?.closest<HTMLElement>('[data-collab-host="pane"]') ?? null;
    if (pane === null) return;
    const measure = () => setMaxHeight((held) => {
      const next = Math.max(160, Math.round(pane.clientHeight / 2));
      return held === next ? held : next;
    });
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(pane);
    return () => observer?.disconnect();
  }, [open]);

  // 点外面收起（预览时不收，见文件头）。
  useEffect(() => {
    if (!open || previewing) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target === null || shellRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, previewing]);

  if (rows.length === 0 && !previewing) return null;

  const pending = session.livePending;
  const latest = [...rows].reverse().find((row) => row.face !== null)?.face ?? null;
  /** Esc 收起：在框里打字时（继续抽卡那个框）不收，那一下归那个框。 */
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    const target = event.target;
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) return;
    setOpen(false);
  };

  return (
    /*
      弹出栏**占地方**（排在这一条上面、输入框那一截往上长，对话那一片让出这么高），~~浮在对话上面（`absolute bottom-full`）~~：浮着的话盖住对话下半截，
      预览时点外面又不收——最后那一轮的卡（「应用」、卡上改字）、失败那一格的「重试」都够不着，滚也滚不出来（对话滚到底，底还压在它下面；e2e
      inline-edit-proposal / collab-running U6，第二期全量 @980cf00）。占地方以后被挤到下面的那几行滚得到。样子照旧：圆角、往上的影子。
      这一截可缩（`min-h-0 shrink`，同输入框那一截）：窗口矮时弹出栏先缩、在自己里面滚，这一条不缩。
    */
    <div ref={shellRef} data-proposal-bar="" className="mb-1.5 flex min-h-0 shrink flex-col" onKeyDown={onKeyDown}>
      {open && (
        <div
          data-proposal-popup=""
          role="region"
          aria-label="提议"
          style={maxHeight === null ? undefined : { maxHeight }}
          className="mb-1.5 flex min-h-0 shrink flex-col overflow-hidden rounded-xl border border-[#e4d9cb] bg-[#fbf8f3] shadow-[0_-6px_24px_rgba(73,58,43,0.16)]"
        >
          {previewing && (
            <div data-collab-head="" className="shrink-0 border-b border-[#ece5db]">
              <LiveBar inline />
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ProposalList previewing={previewing} />
          </div>
        </div>
      )}
      <div className="flex shrink-0 items-center gap-1 rounded-lg border border-[#e4d9cb] bg-[#fbf8f3] py-0.5 pl-2.5 pr-1 text-[12px] leading-5">
        <button
          type="button"
          data-proposal-toggle=""
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-1 py-0.5 text-left text-[#5a5149]"
        >
          <span className="shrink-0">提议 {rows.length} 条</span>
          {pending > 0 && (
            <>
              <span aria-hidden="true" className="text-[#c4bab0]">·</span>
              <span data-proposal-pending="" className="shrink-0 font-medium text-[#8b5716]">
                {pending} 条待处理
              </span>
            </>
          )}
          {latest !== null && (
            <>
              <span aria-hidden="true" className="text-[#c4bab0]">·</span>
              <span data-proposal-latest="" className="min-w-0 truncate text-[#81766d]">
                最新：{latest.title}
              </span>
            </>
          )}
        </button>
        {/* 不在预览、有待处理：进预览那一颗（原来协作栏最上面那一条的「进入」，名字不变）。 */}
        {!previewing && pending > 0 && (
          <button
            type="button"
            aria-label="进入 live mode"
            title="进入 live mode"
            onClick={() => session.liveEnter()}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-[13px] text-[#8b6a3c] transition-colors hover:bg-[#f3e6cf] hover:text-[#5b3f17]"
          >
            <Glyph name="enter" />
          </button>
        )}
        {/* 预览中、这一栏收着：说一句在预览、第几处，退出那一颗也在（胶囊条在收着的那一栏里，够不着）。 */}
        {previewing && !open && (
          <>
            <span data-proposal-previewing="" className="shrink-0 whitespace-nowrap text-[12px] font-medium tabular-nums text-[#7a5a2e]">
              {recalled !== null ? "预览中" : nav !== null && nav.at > 0 ? `预览中 ${nav.at}/${nav.total}` : "预览中"}
            </span>
            <button
              type="button"
              aria-label="退出 live mode"
              title="退出 live mode"
              onClick={session.liveExit}
              className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-[13px] text-[#8d8278] transition-colors hover:bg-[#efe8de] hover:text-[#5a5149]"
            >
              <Glyph name="exit" />
            </button>
          </>
        )}
        <button
          type="button"
          aria-label={open ? "收起提议" : "展开提议"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-[#81766d] transition-colors hover:bg-[#efe8de]"
        >
          {/* ⌃：收着时朝上（往上弹出），开着时朝下。 */}
          <Chevron open={!open} className="text-[12px]" />
        </button>
      </div>
    </div>
  );
}

/** 弹出栏下半截：预览中照原来「提议列表」那一串（`Progress`），不在预览照这条对话全部的提议（`liveOverview`）。每一行右边「预览 / 应用 / 不要」，顶上「全部应用」。 */
function ProposalList({ previewing }: { previewing: boolean }) {
  const session = useSession();
  const ui = useLiveDeckUi();
  /** 不在预览时「全部应用」停下那一句（预览中那一句由胶囊下面那一格说，`liveBatchNote`）。 */
  const [note, setNote] = useState<string | null>(null);
  const queue = session.liveProgress;
  const at = session.liveNav?.at ?? 0;

  const applyAll = (ids: readonly string[], placeOf: (itemId: string) => number) => {
    setNote(null);
    session.setLiveBatchNote(null);
    const started = adoptInOrder(session.liveDeckFor, ids, ({ written, stop }) => {
      if (stop === null) return;
      const text = batchStopNote({
        lead: "全部应用停在",
        verb: "采纳",
        index: stop.index,
        total: ids.length,
        place: placeOf(ids[stop.index]),
        why: stop.why,
        done: written.length,
      });
      if (previewing) session.setLiveBatchNote(text);
      else setNote(text);
    });
    if (!started) (previewing ? session.setLiveBatchNote : setNote)("全部应用没开始：这几条此刻采纳不了。");
  };

  if (previewing && queue !== null) {
    const ids = queue.filter((row) => row.status === "pending").map((row) => row.itemId);
    return (
      <section data-live-panel="" aria-label="提议列表">
        <Progress
          rows={queue}
          selecting={ui.selecting}
          selectable={ui.selectable}
          openIds={ui.openIds}
          picked={ui.picked}
          allOn={ui.allOn}
          running={ui.running}
          onPick={ui.setPicked}
          onSelecting={ui.toggleSelecting}
          // 光标停着第 `at` 处（从 1 数），光标是 `at - 1`；点第 `index` 行就走这么多步（同原来那张卡）。
          onJump={(index) => session.liveStep(index - (at - 1))}
          head={<ApplyAll ids={ids} onApply={() => applyAll(ids, (itemId) => queue.findIndex((row) => row.itemId === itemId) + 1)} />}
          actions={(row, index) => (
            <RowActions itemId={row.itemId} status={row.status} title={row.face?.title ?? ""} onPreview={() => session.liveStep(index - (at - 1))} />
          )}
        />
      </section>
    );
  }

  const rows = session.liveOverview.rows;
  const ids = rows.filter((row) => row.status === "pending").map((row) => row.itemId);
  return (
    <div data-proposal-list="" className="px-3 pb-3 pt-2">
      <div className="flex items-start gap-1">
        <p className="min-w-0 flex-1 text-[12px] leading-5 text-[#81766d]">{counts(rows)}</p>
        <ApplyAll ids={ids} onApply={() => applyAll(ids, (itemId) => rows.findIndex((row) => row.itemId === itemId) + 1)} />
      </div>
      {note !== null && (
        <p data-proposal-note="" role="status" className="mt-1 text-[12px] leading-5 text-[#8b5716]">
          {note}
        </p>
      )}
      <ol className="mt-2 space-y-0.5">
        {rows.map((row) => (
          <OverviewRow key={row.itemId} row={row} onPreview={() => session.liveEnter(row.itemId)} />
        ))}
      </ol>
    </div>
  );
}

/** 各档的数（同原来「提议列表」那一行：四档总是摆，另外几档有才摆）。 */
function counts(rows: readonly LiveOverviewRow[]): string {
  const count = (status: CardStatus) => rows.filter((row) => row.status === status).length;
  const always: CardStatus[] = ["pending", "adopted", "rejected", "failed"];
  const sometimes: CardStatus[] = ["superseded", "stale", "reverted"];
  return [...always, ...sometimes.filter((status) => count(status) > 0)].map((status) => `${STATUS_WORD[status]} ${count(status)}`).join(" · ");
}

/** 不在预览时的一行：类别图标、名字 + 改哪里（小灰字）、一句说明；右边「预览 / 应用 / 不要」或「已采纳 · 撤回」。 */
function OverviewRow({ row, onPreview }: { row: LiveOverviewRow; onPreview: () => void }) {
  const badges = row.face === null ? null : kindBadges(row.face.kind);
  const title = row.face?.title ?? "";
  return (
    <li data-proposal-row={row.itemId} className="flex items-center gap-1 rounded-md px-1 py-1 hover:bg-[#f1ebe2]">
      <span className="flex h-5 w-4 shrink-0 items-center justify-center self-start text-[#8b7355]">
        {badges !== null && <Glyph name={FAMILY_GLYPH[badges.family]} className="text-[11px]" />}
      </span>
      <span className="min-w-0 flex-1 text-[12px] leading-5">
        <span className="flex min-w-0 items-baseline gap-1.5">
          {row.face?.name !== undefined && row.face.name !== null && <span className="shrink-0 font-medium text-[#3f3934]">{row.face.name}</span>}
          <span className="min-w-0 truncate text-[11px] text-[#a0958a]">
            {title}
            {row.versions > 1 && ` · ${row.versions} 版`}
          </span>
        </span>
        {row.face?.note !== undefined && row.face.note !== "" && <span className="block truncate text-[11px] leading-4 text-[#81766d]">{row.face.note}</span>}
      </span>
      <span
        role="img"
        aria-label={STATUS_WORD[row.status]}
        title={STATUS_WORD[row.status]}
        className="flex h-4 w-4 shrink-0 items-center justify-center text-[11px]"
        style={{ color: STATUS_INK[row.status] }}
      >
        <Glyph name={STATUS_GLYPH[row.status]} />
      </span>
      <RowActions itemId={row.itemId} status={row.status} title={title} onPreview={onPreview} />
    </li>
  );
}

const ACTION = "rounded px-1.5 py-0.5 text-[11px] leading-4 transition disabled:cursor-default disabled:opacity-40";

/**
 * 一行右边那几颗（单子「右边「预览 / 应用 / 不要」，已处理的写「已应用 · 撤回」这类」）。应用 / 不要 / 撤回走那一条登记上来的批阅入口（`liveDeckFor`，同胶囊上那几颗、
 * 卡上那几颗是同一份）；卡还没读回来（没登记）时灰着。读屏名带上是哪一条（一栏里有好几颗「应用」）。
 */
function RowActions({ itemId, status, title, onPreview }: { itemId: string; status: CardStatus; title: string; onPreview: () => void }) {
  const session = useSession();
  const deck = session.liveDeckFor(itemId);
  const busy = deck !== null && (deck.busy || deck.working !== null);
  const name = (verb: string) => `${verb}「${title}」`;
  if (status === "pending") {
    const applyTitle = deck === null ? "这一条的卡还没读回来" : (deck.lockedTitle ?? (deck.unsaved ? STILL_SAVING_TITLE : (deck.needsAuthor ?? undefined)));
    return (
      <span data-proposal-actions="" className="flex shrink-0 items-center gap-0.5">
        <button type="button" aria-label={name("预览")} onClick={onPreview} className={`${ACTION} text-[#6b6157] hover:bg-[#ece4d8]`}>
          预览
        </button>
        <button
          type="button"
          aria-label={name("应用")}
          title={applyTitle}
          disabled={deck?.adopt === null || deck?.adopt === undefined || busy}
          onClick={() => deck?.adopt?.()}
          className={`${ACTION} font-medium text-[#8b5716] hover:bg-[#f3e6cf]`}
        >
          {deck?.working === "adopt" ? <Spinner /> : "应用"}
        </button>
        <button
          type="button"
          aria-label={name("不要")}
          disabled={deck?.reject === null || deck?.reject === undefined || busy}
          onClick={() => deck?.reject?.()}
          className={`${ACTION} text-[#81766d] hover:bg-[#ece4d8]`}
        >
          {deck?.working === "reject" ? <Spinner /> : "不要"}
        </button>
      </span>
    );
  }
  /*
    处理过的：~~写「已采纳」这类字~~——状态由这一行那颗图标说（悬停、读屏名里是那一档的字），同原来「提议列表」那一串的规矩：卡上本来就有那一档的小签，这里再写一份字，
    按字找的地方（读屏跳读、测试）就找到两处。只留「撤回」（单子「已处理的写「已应用 · 撤回」这类」）。
  */
  return (
    <span data-proposal-actions="" className="flex shrink-0 items-center gap-1 text-[11px] leading-4 text-[#a0958a]">
      {deck?.undo !== null && deck?.undo !== undefined && (status === "adopted" || status === "rejected") && (
        <button type="button" aria-label={name("撤回")} disabled={busy} onClick={() => deck.undo?.()} className={`${ACTION} text-[#6b6157] hover:bg-[#ece4d8]`}>
          撤回
        </button>
      )}
    </span>
  );
}

/** 「全部应用」：这一串里全部待处理的，按先后逐条采纳（同 ✓✓ 那一条路 `adoptInOrder`）。有一条锁着、正在应用时灰着。 */
function ApplyAll({ ids, onApply }: { ids: readonly string[]; onApply: () => void }) {
  const session = useSession();
  const locked = lockedTitleAmong(session.liveDeckFor, ids);
  const applying = session.liveApplying !== null;
  return (
    <button
      type="button"
      data-proposal-apply-all=""
      disabled={ids.length === 0 || locked !== null || applying}
      title={locked ?? (ids.length === 0 ? "没有待处理的了" : `按先后应用这 ${ids.length} 条`)}
      onClick={onApply}
      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#e0d6ca] bg-white px-1.5 py-0.5 text-[11px] leading-4 text-[#8b5716] transition hover:bg-[#f7f3ec] disabled:opacity-40"
    >
      {applying && <Spinner />}
      全部应用
    </button>
  );
}
