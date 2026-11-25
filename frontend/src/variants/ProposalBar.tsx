import { useThemeChoice } from "../appearance";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { FAMILY_GLYPH } from "../agent/ChangeListPanel";
import { STILL_SAVING_TITLE } from "../agent/proposalEdits";
import { kindBadges } from "../changeList";
import { useSession, type LiveOverviewRow } from "../session";
import { STATUS_INK, STATUS_WORD, statusInk, type CardStatus } from "../statusWords";
import { Chevron, Glyph, Spinner } from "../ui";
import { BarJoinContext } from "./barJoin";
import { useDiffViewOnPage } from "./DiffViewPicker";
import { LiveBar } from "./LiveHead";
import { useLiveDeckUi } from "./liveDeckUi";
import { Progress, STATUS_GLYPH, StatusSections, TogglePill } from "./LiveProgressCard";

/**
 * 输入框上面那一条（作者 11-15，单子 order-tabs 5.2「提议 + 待处理合成一条，钉在输入框上面」）：「提议 N 条 · M 条待处理 · 最新：……」+ ⌃。这条对话一条提议都没有、
 * 也不在预览时不画。点了往上弹出一栏（照作者给的参考图：输入框上面往上弹出的一个圆角浮层，一行一项、自己有滚动条；~~浮在对话上面~~占地方、对话让出那么高，
 * 见下面 `return` 那一段）：
 *
 * - **最上面一格是原来的 live 胶囊条**（`LiveBar`，~~协作栏最上面那一行 `data-collab-head`~~）——‹ n/N ›、悬停计数出拖动条、版本、✓ ✓✓ ✕ 继续抽卡 / 撤销、
 *   diff 看法、放不下折进「···」、退出，看一张已处理的卡时那一档「只能看」，一样不少；胶囊下面那一格（继续抽卡的框、正在应用、停下那一句）排在它下面。只在预览时有。
 * - **下面一条一项**：预览时是原来「提议列表」那张卡的下半截（`Progress`：各档的数、多选 / 全选、一格一行、点一行跳过去），不在预览时是这条对话全部的提议
 *   （会话里那份目录，`liveOverview`），「预览」= 进预览、停在这一条。两种同一套（作者 11-16，5.2 补）：每一行右边「预览 / 应用 / 拒绝」（~~不要~~），处理过的
 *   「已应用 · 撤回」「已拒绝 · 撤回」；顶上「多选」，勾上的那几条「全部应用」「全部拒绝」（~~顶上「全部应用」全部待处理的~~）。一打开就按得下去（`listOpen`）。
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
  /*
    开没开报给批阅那一层（`listOpen`，第二期 5.2 补）：开着时这条对话每一条都登记批阅入口（`LiveDeckHost`），一打开每一行的「应用」「拒绝」就按得下去。
    这一条不画（一条提议都没有、也不在预览）时算收着。
  */
  const setListOpen = useLiveDeckUi().setListOpen;
  const listShown = open && (rows.length > 0 || previewing);
  useEffect(() => {
    setListOpen(listShown);
  }, [listShown, setListOpen]);
  useEffect(() => () => setListOpen(false), [setListOpen]);
  const [maxHeight, setMaxHeight] = useState<number | null>(null);
  // 画没画出来报给输入框那一截（③D：画着时输入框白框上边接上这一条，`barJoin.ts`）。
  const join = useContext(BarJoinContext);
  const shown = rows.length > 0 || previewing;
  useLayoutEffect(() => {
    join(shown);
  }, [shown, join]);
  useLayoutEffect(() => () => join(false), [join]);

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

  /*
    点外面收起（预览时不收，见文件头）。**点完那一下（`click`）才收**，~~按下（`pointerdown`）就收~~：弹出栏占地方，一收对话那一片整个往下挪——按下时还在卡上那颗「撤回」
    「应用」上，松开时鼠标底下已经换成了别的，那一下点击落空（e2e card-categories / plan-node-proposals 退出预览以后点卡上「撤回」，探针 probe-p3：按下在「撤回」上、
    松开和 click 在一个 div 上，decideCard 一次都没叫到）。作者在弹出栏开着时点对话里卡上任何一颗，第一下都会这样白点。click 落定以后再收，点的那一颗照常生效。
  */
  useEffect(() => {
    if (!open || previewing) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target === null || shellRef.current?.contains(target)) return;
      /*
        点在盖住整页的确认框里（`ConfirmDeleteDialog`，挂在 body 上）不算点外面：「全部应用」一次删好几章那一问（BATCHDELETE 第 0 步）就是从这一栏问出来的，
        点「删除」「取消」把这一栏收了，「正在应用 3 / 108」、停下那一句（「已取消」）都看不见了。~~浏览器的 `window.confirm`~~ 不落 DOM 点击，从前碰不到这一下。
      */
      if (target instanceof Element && target.closest("[data-confirm-delete]") !== null) return;
      setOpen(false);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [open, previewing]);

  if (rows.length === 0 && !previewing) return null;

  const pending = session.livePending;
  /*
    「第 N 轮：<最新那条提议的一句说明>」（作者 11-16，第二期 5.2 补 2，exp EXP-BATCH38）：~~「最新：<卡上那个标题>」~~。最新那条 = 弹出栏里排在最后的那一行（同那一栏的次序，
    处理过的照算）；说明和那一行第二行同一处取（`face.note`，AI 那一句理由），没有理由时退回卡上那个标题；轮号和对话里每一轮头上「第 N 轮」同一个数（`liveOrdinals`，
    那条提议是哪一轮提的——最新一轮只讨论、没提议时照旧是它自己那一轮），还没报上来时只写说明。
  */
  const latestRow = [...rows].reverse().find((row) => row.face !== null) ?? null;
  const latest =
    latestRow === null || latestRow.face === null
      ? null
      : { round: session.liveOrdinals.get(latestRow.itemId) ?? null, text: latestRow.face.note !== undefined && latestRow.face.note !== "" ? latestRow.face.note : latestRow.face.title };
  /** Esc 收起：在框里打字时（继续抽卡那个框）不收，那一下归那个框。 */
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    const target = event.target;
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) return;
    /*
      胶囊格底下摊开着「···」那一组、或者开着继续抽卡那个框：这一下 Esc 归它们（`LiveBar` 自己收），~~连弹出栏一起收~~——弹出栏一收胶囊格跟着没了，
      作者只是想把那一组收起来（e2e live-capsule-bar「压到 200、120」：收「···」那一下把整栏收了，下一步找不到胶囊格）。
    */
    if (shellRef.current?.querySelector("[data-live-more], [data-live-deck-dialog]") != null) return;
    setOpen(false);
  };

  return (
    /*
      **提议条和审阅那一块是一个区域**（作者 11-16「提议x条和live mode合并到一个区域内，不要分割线」，order-tabs2-fixups ③D）：~~弹出栏一块圆角浮层、底下隔 6px 再一条圆角的「提议 N 条」、
      再隔 6px 是输入框~~——现在一个框：展开时上面是审阅那一格（`LiveBar`，~~底下一道分隔线~~）和一行一项，最底下一行「提议 N 条 · M 条待处理 · 第 N 轮：… · 审阅中 n/N · 退出」，
      中间没有分割线；这个框下边贴着输入框（`data-collab-dock` 上 `data-bar-joined`，输入框那个白框上边改成直角、去掉上边框，同原型「提议 3 条」那一行和输入框是一体的）。
      展开时占地方（排在这一条上面、输入框那一截往上长，对话那一片让出这么高），~~浮在对话上面（`absolute bottom-full`）~~：浮着的话盖住对话下半截，预览时点外面又不收——
      最后那一轮的卡、失败那一格的「重试」都够不着（e2e inline-edit-proposal / collab-running U6，第二期全量 @980cf00）。展开时往上的影子。
      这一截可缩（`min-h-0 shrink`，同输入框那一截）：窗口矮时展开那一块先缩、在自己里面滚，底下那一行不缩。
    */
    <div
      ref={shellRef}
      data-proposal-bar=""
      className={`flex min-h-0 shrink flex-col overflow-hidden rounded-t-[16px] border border-b-0 border-(color:--c-e4ddd3) bg-(color:--c-fbf8f3) ${open ? "shadow-[0_-6px_24px_var(--c-r73-58-43-0_12)]" : ""}`}
      onKeyDown={onKeyDown}
    >
      {open && (
        <div
          data-proposal-popup=""
          role="region"
          aria-label="提议"
          style={maxHeight === null ? undefined : { maxHeight }}
          className="flex min-h-0 shrink flex-col"
        >
          {previewing && (
            <div data-collab-head="" className="shrink-0">
              <LiveBar inline />
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ProposalList previewing={previewing} />
          </div>
        </div>
      )}
      <div data-proposal-strip="" className="flex shrink-0 items-center gap-1 py-1 pl-3 pr-1.5 text-[12px] leading-5">
        <button
          type="button"
          data-proposal-toggle=""
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-1 py-0.5 text-left text-(color:--c-5a5149)"
        >
          <span className="shrink-0">提议 {rows.length} 条</span>
          {pending > 0 && (
            <>
              <span aria-hidden="true" className="text-(color:--c-8d8277)">·</span>
              <span data-proposal-pending="" className="shrink-0 font-medium text-(color:--c-8b5716)">
                {pending} 条待处理
              </span>
            </>
          )}
          {latest !== null && (
            <>
              <span aria-hidden="true" className="text-(color:--c-8d8277)">·</span>
              <span
                data-proposal-latest=""
                // 截短了的那一截悬停看得到全句。
                title={`${latest.round !== null ? `第 ${latest.round} 轮：` : ""}${latest.text}`}
                className="min-w-0 truncate text-(color:--c-81766d)"
              >
                {latest.round !== null && `第 ${latest.round} 轮：`}
                {latest.text}
              </span>
            </>
          )}
        </button>
        {/* 不在预览、有待处理：进预览那一颗（原来协作栏最上面那一条的「进入」，名字不变）。 */}
        {!previewing && pending > 0 && (
          <button
            type="button"
            aria-label="进入审阅提议"
            title="进入审阅提议"
            onClick={() => session.liveEnter()}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-[13px] text-(color:--c-8b6a3c) transition-colors hover:bg-(color:--c-f3e6cf) hover:text-(color:--c-5b3f17)"
          >
            <Glyph name="enter" />
          </button>
        )}
        {/* 预览中、这一栏收着：说一句在预览、第几处，退出那一颗也在（胶囊条在收着的那一栏里，够不着）。 */}
        {previewing && !open && (
          <>
            <span data-proposal-previewing="" className="shrink-0 whitespace-nowrap text-[12px] font-medium tabular-nums text-(color:--c-7a5a2e)">
              {recalled !== null ? "审阅中" : nav !== null && nav.at > 0 ? `审阅中 ${nav.at}/${nav.total}` : "审阅中"}
            </span>
            <button
              type="button"
              aria-label="退出审阅"
              title="退出审阅"
              onClick={session.liveExit}
              className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-[13px] text-(color:--c-8d8278) transition-colors hover:bg-(color:--c-efe8de) hover:text-(color:--c-5a5149)"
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
          className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-(color:--c-81766d) transition-colors hover:bg-(color:--c-efe8de)"
        >
          {/* ⌃：收着时朝上（往上弹出），开着时朝下。 */}
          <Chevron open={!open} className="text-[12px]" />
        </button>
      </div>
    </div>
  );
}

/**
 * 弹出栏下半截：预览中照原来「提议列表」那一串（`Progress`），不在预览照这条对话全部的提议（`liveOverview`）。两种顶上同一套：各档的数、「多选」（开着时「全选」，
 * 勾上的那几条「全部应用」「全部拒绝」）；每一行右边「预览 / 应用 / 拒绝」，处理过的「已应用 · 撤回」这类（第二期 5.2 补，exp EXP-BATCH36）。
 * ~~顶上「全部应用」（全部待处理的）~~：作者 11-16「顶上应该是多选，选中后有全部应用 / 全部拒绝」——只作用于勾上的。
 */
function ProposalList({ previewing }: { previewing: boolean }) {
  const session = useSession();
  const ui = useLiveDeckUi();
  const queue = session.liveProgress;
  const at = session.liveNav?.at ?? 0;

  if (previewing && queue !== null) {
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
          head={<BatchButtons />}
          actions={(row, index) => (
            <RowActions itemId={row.itemId} status={row.status} title={row.face?.title ?? ""} onPreview={() => session.liveStep(index - (at - 1))} />
          )}
        />
      </section>
    );
  }

  const rows = session.liveOverview.rows;
  return (
    <div data-proposal-list="" className="px-3 pb-3 pt-2">
      <div className="flex items-start gap-1">
        <p className="min-w-0 flex-1 text-[12px] leading-5 text-(color:--c-81766d)">{counts(rows)}</p>
        {ui.selecting && (
          <TogglePill
            label="全选"
            glyph="checkboxAll"
            on={ui.allOn}
            disabled={ui.selectable.length === 0 || ui.running}
            // 亮着再点 = 全不选（同预览时那一颗）。
            onClick={() => ui.setPicked(ui.allOn ? new Set() : new Set(ui.selectable))}
          />
        )}
        <TogglePill label="多选" glyph="checkbox" on={ui.selecting} disabled={ui.running} onClick={ui.toggleSelecting} />
        <BatchButtons />
      </div>
      {/* 「全部应用」走完 / 停下那一句（预览中那一句由胶囊下面那一格说）。 */}
      {ui.batchNote !== null && (
        <p data-proposal-note="" role="status" className="mt-1 text-[12px] leading-5 text-(color:--c-8b5716)">
          {ui.batchNote}
        </p>
      )}
      {/* 按状态分段（作者 11-21，单子 order-proposal-sections，`StatusSections`；~~一串排下来~~）。不在预览时没有光标停着的那一行。 */}
      <div className="mt-2">
        <StatusSections
          rows={rows}
          focus={null}
          renderRow={(row) => (
            <OverviewRow
              key={row.itemId}
              row={row}
              pick={
                ui.selecting
                  ? {
                      on: ui.openIds.has(row.itemId) && ui.picked.has(row.itemId),
                      // 决策过的不能选（同预览时那一串）。
                      disabled: !ui.openIds.has(row.itemId) || ui.running,
                      onChange: (checked) =>
                        ui.setPicked((held) => {
                          const next = new Set(held);
                          if (checked) next.add(row.itemId);
                          else next.delete(row.itemId);
                          return next;
                        }),
                    }
                  : null
              }
              onPreview={() => session.liveEnter(row.itemId)}
            />
          )}
        />
      </div>
    </div>
  );
}

/**
 * 多选开着时顶上那两颗：「全部应用」（勾上的那几条按提议次序逐条采纳，同原来 ✓✓ 那一条路 `adoptInOrder`）、「全部拒绝」（勾上的逐条拒绝）。只作用于勾上的；
 * 一条没勾时灰着、悬停说先勾（不藏起来：勾第一条时这一行不跳），有一条锁着「全部应用」灰掉、悬停说为什么。多选没开时不画。
 */
function BatchButtons() {
  const ui = useLiveDeckUi();
  const batch = ui.batch;
  if (!ui.selecting || batch === null) return null;
  const none = batch.count === 0;
  const idle = none ? "先勾上要处理的几条" : undefined;
  return (
    <span data-proposal-batch="" className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        data-proposal-apply-all=""
        disabled={none || batch.busy || batch.lockedTitle !== null}
        title={idle ?? batch.lockedTitle ?? `按先后应用勾上的 ${batch.count} 条`}
        onClick={batch.onAdopt}
        className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-(color:--c-e0cfb4) bg-(color:--c-fff8ec) px-2 text-[11px] font-medium leading-4 text-(color:--c-8b5716) transition hover:bg-(color:--c-f7ead2) disabled:cursor-not-allowed disabled:opacity-50"
      >
        {batch.busy && <Spinner />}
        全部应用
      </button>
      <button
        type="button"
        data-proposal-reject-all=""
        disabled={none || batch.busy}
        title={idle ?? `拒绝勾上的 ${batch.count} 条`}
        onClick={batch.onReject}
        className="inline-flex h-6 shrink-0 items-center rounded-md border border-(color:--c-e4d9cb) bg-white px-2 text-[11px] leading-4 text-(color:--c-6b6157) transition hover:bg-(color:--c-f3eee8) disabled:cursor-not-allowed disabled:opacity-50"
      >
        全部拒绝
      </button>
    </span>
  );
}

/** 各档的数（同原来「提议列表」那一行：四档总是摆，另外几档有才摆）。 */
function counts(rows: readonly LiveOverviewRow[]): string {
  const count = (status: CardStatus) => rows.filter((row) => row.status === status).length;
  const always: CardStatus[] = ["pending", "adopted", "rejected", "failed"];
  const sometimes: CardStatus[] = ["superseded", "stale", "reverted"];
  return [...always, ...sometimes.filter((status) => count(status) > 0)].map((status) => `${STATUS_WORD[status]} ${count(status)}`).join(" · ");
}

/** 不在预览时的一行：（多选时一个勾）类别图标、名字 + 改哪里（小灰字）、一句说明；右边「预览 / 应用 / 拒绝」或「已应用 · 撤回」。 */
function OverviewRow({
  row,
  pick,
  onPreview,
}: {
  row: LiveOverviewRow;
  /** 多选开着时那一个勾（没开是 `null`）。 */
  pick: { on: boolean; disabled: boolean; onChange: (checked: boolean) => void } | null;
  onPreview: () => void;
}) {
  // 墨点色在 JS 里按主题换（`statusWords.ts` 的 `themedInk`）：换主题时这里跟着重画。
  useThemeChoice();
  const badges = row.face === null ? null : kindBadges(row.face.kind);
  const title = row.face?.title ?? "";
  return (
    <li data-proposal-row={row.itemId} data-section-row={row.itemId} className="flex items-center gap-1 rounded-md px-1 py-1 hover:bg-(color:--c-f1ebe2)">
      {pick !== null && (
        <input
          type="checkbox"
          data-proposal-pick={row.itemId}
          aria-label={`选中「${title}」`}
          disabled={pick.disabled}
          checked={pick.on}
          onChange={(event) => pick.onChange(event.target.checked)}
          className="h-3.5 w-3.5 shrink-0 accent-(color:--c-b98a4c)"
        />
      )}
      <span className="flex h-5 w-4 shrink-0 items-center justify-center self-start text-(color:--c-8b7355)">
        {badges !== null && <Glyph name={FAMILY_GLYPH[badges.family]} className="text-[11px]" />}
      </span>
      <span className="min-w-0 flex-1 text-[12px] leading-5">
        <span className="flex min-w-0 items-baseline gap-1.5">
          {row.face?.name !== undefined && row.face.name !== null && <span className="shrink-0 font-medium text-(color:--c-3f3934)">{row.face.name}</span>}
          <span className="min-w-0 truncate text-[11px] text-(color:--c-8d8277)">
            {title}
            {row.versions > 1 && ` · ${row.versions} 版`}
          </span>
        </span>
        {row.face?.note !== undefined && row.face.note !== "" && <span className="block truncate text-[11px] leading-4 text-(color:--c-81766d)">{row.face.note}</span>}
      </span>
      <span
        role="img"
        aria-label={STATUS_WORD[row.status]}
        title={STATUS_WORD[row.status]}
        data-status-ink=""
        className="flex h-4 w-4 shrink-0 items-center justify-center text-[11px]"
        style={{ color: statusInk(row.status) }}
      >
        <Glyph name={STATUS_GLYPH[row.status]} />
      </span>
      <RowActions itemId={row.itemId} status={row.status} title={title} onPreview={onPreview} />
    </li>
  );
}

const ACTION = "rounded px-1.5 py-0.5 text-[11px] leading-4 transition disabled:cursor-default disabled:opacity-40";

/*
  ~~`DONE_WORD`：处理过的那一行采纳过的写「已应用」~~——作者 11-16「这一行也写「已采纳」」（order-tabs2-fixups ②B）：同一栏顶上「已采纳 N」、对话里的卡、主页筛选全软件都是「已采纳」，
  这一行照那张词表（`STATUS_WORD`），不另起一个词。按钮「应用」不改。
*/

/**
 * 一行右边那几颗（作者 11-16，第二期 5.2 补：「右面有预览 / 应用 / 拒绝」，~~「不要」~~；处理过的写「已采纳 · 撤回」「已拒绝 · 撤回」）。应用 / 拒绝 / 撤回走那一条登记上来的
 * 批阅入口（`liveDeckFor`，同胶囊上那几颗、卡上那几颗是同一份）。**一打开就按得下去**：弹出栏开着时这条对话每一条都登记（`LiveDeckHost` 读 `listOpen`），
 * ~~卡还没读回来（对话里那张卡没画出来）时灰着、要先点「预览」~~（exp EXP-BATCH36 在 6e1cfe5 上查到五行全灰）。刚打开那一下登记还在路上，灰着、悬停说在读。
 * 读屏名带上是哪一条（一栏里有好几颗「应用」）。
 */
function RowActions({ itemId, status, title, onPreview }: { itemId: string; status: CardStatus; title: string; onPreview: () => void }) {
  const session = useSession();
  const deck = session.liveDeckFor(itemId);
  const busy = deck !== null && (deck.busy || deck.working !== null);
  const name = (verb: string) => `${verb}「${title}」`;
  if (status === "pending") {
    const applyTitle = deck === null ? "正在读这一条" : (deck.lockedTitle ?? (deck.unsaved ? STILL_SAVING_TITLE : (deck.needsAuthor ?? undefined)));
    return (
      <span data-proposal-actions="" className="flex shrink-0 items-center gap-0.5">
        <button type="button" aria-label={name("预览")} onClick={onPreview} className={`${ACTION} text-(color:--c-6b6157) hover:bg-(color:--c-ece4d8)`}>
          预览
        </button>
        <button
          type="button"
          aria-label={name("应用")}
          title={applyTitle}
          disabled={deck?.adopt === null || deck?.adopt === undefined || busy}
          onClick={() => deck?.adopt?.()}
          className={`${ACTION} font-medium text-(color:--c-8b5716) hover:bg-(color:--c-f3e6cf)`}
        >
          {deck?.working === "adopt" ? <Spinner /> : "应用"}
        </button>
        <button
          type="button"
          aria-label={name("拒绝")}
          title={deck === null ? "正在读这一条" : undefined}
          disabled={deck?.reject === null || deck?.reject === undefined || busy}
          onClick={() => deck?.reject?.()}
          className={`${ACTION} text-(color:--c-81766d) hover:bg-(color:--c-ece4d8)`}
        >
          {deck?.working === "reject" ? <Spinner /> : "拒绝"}
        </button>
      </span>
    );
  }
  /*
    处理过的：「已采纳 · 撤回」「已拒绝 · 撤回」（作者 11-16，第二期 5.2 补；~~「已应用 · 撤回」~~，作者 11-16 改「已采纳」）——~~只留「撤回」、状态只由那颗图标说~~（那时怕按字找的地方找到两处：
    卡上那一档的小签也写「已拒绝」；测试按字找时圈在这一栏里，`[data-proposal-done]`）。撤不回的（失败、被新一版顶掉的……）只写那个词。
  */
  const word = STATUS_WORD[status];
  const undo = deck?.undo ?? null;
  return (
    <span data-proposal-actions="" className="flex shrink-0 items-center gap-1 text-[11px] leading-4 text-(color:--c-8d8277)">
      <span data-proposal-done={status}>{word}</span>
      {undo !== null && (status === "adopted" || status === "rejected") && (
        <>
          <span aria-hidden="true">·</span>
          <button type="button" aria-label={name("撤回")} disabled={busy} onClick={() => undo()} className={`${ACTION} text-(color:--c-6b6157) hover:bg-(color:--c-ece4d8)`}>
            撤回
          </button>
        </>
      )}
    </span>
  );
}
