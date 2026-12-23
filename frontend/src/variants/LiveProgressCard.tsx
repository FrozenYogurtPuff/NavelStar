import { getAppearance, PROPOSAL_SECTIONS, proposalSectionOpen, setAppearance, useProposalSections, useThemeChoice, type ProposalSection } from "../appearance";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FAMILY_GLYPH } from "../agent/ChangeListPanel";
import { kindBadges } from "../changeList";
import { useSession, type LiveProgressRow } from "../session";
import { STATUS_INK, STATUS_WORD, statusInk, type CardStatus } from "../statusWords";
import { Chevron, Glyph } from "../ui";
import { PROPOSAL_LIST_TITLE, ProposalListHead } from "./LiveHead";
import { useLiveDeckUi } from "./liveDeckUi";

/**
 * 「提议列表」那张卡（~~「live mode」~~，作者 2026-10-14 改名：「绿框部分的列表表头的 live mode 改名「提议列表」，仅保留该标题、右上角的收缩
 * 按钮，与下方列表。其它胶囊按钮全部迁移到红框位置。」）。最早是作者 2026-09-23 要的那一格：「现在在上下文下方添加一个live mode面板的
 * section，提供进入live mode后，当前进度、待处理数量等情况整理」。
 *
 * 挂在协作格抬头下面那一格里、「上下文」卡紧**上面**（作者 2026-09-26：「右侧上栏中 live mode 放在上面，上下文 放在 下面」；~~紧下面~~）
 * （`CollabPane` 的 `nextRound`，同样不随对话滚）。~~live mode 在设置里关着时整格不画——那时候没有预览可进~~：作者 2026-10-15「从现在开始，
 * live mode永远不可禁用，成为程序的默认启用项，不再支持禁用」，这张卡一直在。
 *
 * 从上到下：
 *
 * - **抬头那一行**（`ProposalListHead`）：预览中、不在预览都只有「提议列表」和收起箭头（作者 10-14 / 10-15）。~~不在预览是「提议列表」·
 *   「待处理 N 条」·「进入」（「进入」留在这里，CONTROL 10-14 定：胶囊只在预览中才有，进入之前没有地方放它）~~——10-15 补充单把「待处理 N 条」
 *   + 进入挪到顶上那一条（胶囊条的第 2 种样子）。~~预览中是 `live mode` · ‹ n/N › · ✓ ✓✓ ✕ 重新抽卡 · 退出 · 收起
 *   箭头~~（2026-10-05 原来浮在页面上的胶囊并进这一行，10-14 挪到页面顶上，`LiveHead.tsx` 的 `LiveCapsule`）。**收起只收下面那块。**
 * - ~~**抬头下面那一格**（收起也在）：「轮播中」、「继续抽卡」那个框、「正在应用 3 / 7」、停下那一句、多选批量走完那一句~~——都是胶囊上的
 *   按钮引出来的，跟着胶囊挪到顶上（贴着胶囊底下浮着；~~「轮播中」进了胶囊~~——作者 10-15 轮播拿掉了，这一句不再有）。
 * - **不在 live 里、展开时**：一句话说这里什么时候有东西（`data-live-panel-idle`）。~~「待处理 N 条」~~ 不在这里说：顶上那一条（第 2 种样子）
 *   说着，两处说同一个数迟早说岔。收起箭头两种状态都在（作者 10-14「仅保留该标题、右上角的收缩按钮」）。
 * - **下面那块**（预览中、展开时）：各档的数（「待处理 X · 已采纳 Y · 已拒绝 Z · 失败 W」）+ 多选 / 全选、队列一格一行（提议类型的
 *   图标 + 标题 + 状态点，光标停着的那一行亮着）。点一行 = 跳到那一处：走「上一处 / 下一处」那一步（`liveStep`），隔几处走几步，不另写
 *   一条跳转。~~「第 i / N 处」~~ 不再单写一行：胶囊上就是那个数。
 *
 * 数都从会话读——「n/N」是 `liveNav`，各档的数从 `liveProgress` 一格一格数（状态走 `liveSlotStatus`），这里不另算一份。
 *
 * **批阅只有一套**（作者 2026-09-26：「右侧边栏 live mode 的右上区域也可以添加 ✓ ✕ ✎ 按钮，还可以添加多选，点击多选按钮后可以在条目
 * 列表左侧出现选择框，可以多选后进行审核操作」「添加多选和全选，全选点亮后再点是取消全选（全不选）」）：就是胶囊上那一组。平时作用于
 * 光标那一条，多选开着时作用于选中的那几条。多选的状态（开没开、选了哪几条、一趟走没走完）~~记在整张卡上~~ 记在 `liveDeckUi.tsx`（胶囊和
 * 这张卡共同的上一层），胶囊和下面的选择框读同一份。
 */
/**
 * 「提议列表」那张卡画不画（作者 11-14，单子 order-collab-layout-abcf · B：「没有待处理提议时『提议列表』那张卡不显示（抬头『目前无待处理』已经说了）；
 * 有待处理时照旧」）。不画的时候正是顶上那一条是「目前无待处理」的时候（`LiveHead` 第 1 种：不在 live 里、`livePending` 是 0），同一个判法，
 * 两处不会一处说有一处说没有。`CollabTab` 也照它判「抬头下面那一格空不空」，所以写成一个 hook 两处共用。
 */
export function useProposalListShown(): boolean {
  const session = useSession();
  /*
    「在预览里」照 `LiveHead` 那一个判法：`liveActive` 且停在某一处（`liveNav`）或正看着一张已处理的卡（`liveRecalled`）。~~只看 `liveActive`~~：
    live mode 10-15 起永远开着（`liveInit` 的 `active` 一开始就是 `true`），只看它等于永远画。
  */
  const previewing = session.liveActive && (session.liveNav !== null || session.liveRecalled !== null);
  return previewing || session.livePending > 0;
}

export function LiveProgressCard() {
  const session = useSession();
  const ui = useLiveDeckUi();
  const [open, setOpen] = useState(true);
  const shown = useProposalListShown();
  const nav = session.liveNav;
  const rows = session.liveProgress;
  const previewing = session.liveActive && nav !== null && rows !== null;
  // ~~`if (!session.liveEnabled) return null;`：live mode 在设置里关着时整格不画~~——作者 2026-10-15：「从现在开始，live mode永远不可禁用」。

  const queue = rows ?? [];
  const at = nav?.at ?? 0;

  // ~~没有待处理时也照样占位，里面一句「这段对话里没有待处理的提议。」~~——作者 11-14 · B（`useProposalListShown`）。
  if (!shown) return null;

  return (
    <section
      data-live-panel=""
      aria-label={PROPOSAL_LIST_TITLE}
      // ~~`mt-2`~~：它排在上下文卡上面了（作者 09-26），两张卡之间的距离由外面那一层的 `gap-2` 管。
      className="rounded-xl border border-(color:--c-e4d9cb) bg-(color:--c-fbf8f3)"
    >
      <ProposalListHead
        open={open}
        onToggle={() => {
          // 收起时多选跟着退出：选择框在收起的那一块里，看不见选了哪几条，胶囊上那几颗就不该还作用于它们。
          if (open && ui.selecting) ui.exitSelecting();
          setOpen(!open);
        }}
      />
      {!previewing && open && (
        <p data-live-panel-idle="" className="border-t border-(color:--c-ece3d8) px-3 py-2 text-[12px] leading-5 text-(color:--c-81766d)">
          {session.livePending === 0
            ? // 在 live 里、一条待处理的都没有（处理完了还没退出）。不在 live 里又是 0 时整张卡不画（`useProposalListShown`）。
              "这段对话里没有待处理的提议。"
            : // ~~「还没进入 live mode：点右边栏正上方那一条里的「进入」，这里就列出要看的每一处。」~~（作者 10-29 文案自查，CONTROL 定）
              "还没进入审阅提议。点输入框上面那一条的「进入审阅提议」，这里列出要看的每一处。"}
        </p>
      )}
      {previewing && open && (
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
          // 光标停着第 `at` 处（从 1 数），光标是 `at - 1`；没停在哪一处时是 -1。点第 `index` 行就走这么多步。
          onJump={(index) => session.liveStep(index - (at - 1))}
        />
      )}
    </section>
  );
}

/**
 * 队列每一行最右边那一颗是哪个图标（CONTROL 2026-10-15 定的对照，画法在 `ui.tsx` 的 `drawnGlyphs`）：待处理一个空心圈（还没处理，不画结论）、
 * 已采纳 ✓、已拒绝 ✕、失败 !、已作废 / 已过期 ⊘、已撤回 ↶（同撤销那一颗）。
 */
export const STATUS_GLYPH: Readonly<Record<CardStatus, string>> = {
  pending: "statusPending",
  adopted: "statusAdopted",
  rejected: "statusRejected",
  failed: "statusFailed",
  superseded: "statusVoid",
  stale: "statusVoid",
  reverted: "undo",
};

/** 四个数（CONTROL 2026-09-23 P4 点名的那四档）总是摆；另外三档这一次里有才摆。 */
const ALWAYS: readonly CardStatus[] = ["pending", "adopted", "rejected", "failed"];
const SOMETIMES: readonly CardStatus[] = ["superseded", "stale", "reverted"];

/**
 * 下面那块：各档的数 + 多选 / 全选、队列。收起时整块不画。第二期 2c 起也是输入框上面那一条弹出来那一栏的下半截（`ProposalBar`）：`actions` 给了就在每一行
 * 右边摆那一行的「预览 / 应用 / 拒绝」（处理过的「已应用 · 撤回」），`head` 给了就摆在「多选」后面（多选开着时勾上的那几条「全部应用」「全部拒绝」，5.2 补）。
 */
export function Progress({
  rows,
  selecting,
  selectable,
  openIds,
  picked,
  allOn,
  running,
  onPick,
  onSelecting,
  onJump,
  actions,
  head,
}: {
  rows: readonly LiveProgressRow[];
  selecting: boolean;
  selectable: readonly string[];
  openIds: ReadonlySet<string>;
  picked: ReadonlySet<string>;
  allOn: boolean;
  running: boolean;
  onPick: (next: ReadonlySet<string> | ((held: ReadonlySet<string>) => ReadonlySet<string>)) => void;
  onSelecting: () => void;
  onJump: (index: number) => void;
  actions?: (row: LiveProgressRow, index: number) => ReactNode;
  head?: ReactNode;
}) {
  // 墨点色在 JS 里按主题换（`statusWords.ts` 的 `themedInk`）：换主题时这里跟着重画。
  useThemeChoice();
  const count = (status: CardStatus) => rows.filter((row) => row.status === status).length;
  const shown = [...ALWAYS, ...SOMETIMES.filter((status) => count(status) > 0)];
  return (
    <div className="border-t border-(color:--c-ece3d8) px-3 pb-3 pt-2">
      <div className="flex items-start gap-1">
        <p data-live-panel-counts="" className="min-w-0 flex-1 text-[12px] leading-5 text-(color:--c-81766d)">
          {/* 一档一个不拆开的词（「已拒绝 0」不折成两行）：这一行和「多选」挤在一起，窄到 260 时要折行，折在档与档之间。 */}
          {shown.map((status, index) => (
            <Fragment key={status}>
              {index > 0 && " · "}
              <span className="whitespace-nowrap">{`${STATUS_WORD[status]} ${count(status)}`}</span>
            </Fragment>
          ))}
        </p>
        {selecting && (
          <TogglePill
            label="全选"
            glyph="checkboxAll"
            on={allOn}
            disabled={selectable.length === 0 || running}
            // 亮着再点 = 全不选（作者 09-26：「全选点亮后再点是取消全选（全不选）」）。
            onClick={() => onPick(allOn ? new Set() : new Set(selectable))}
          />
        )}
        <TogglePill label="多选" glyph="checkbox" on={selecting} disabled={running} onClick={onSelecting} />
        {head}
      </div>
      {/*
        ~~`max-h-56 overflow-y-auto`~~：第二期 2c 起在弹出栏里，那一栏自己滚（限高协作那一格的一半），这里再滚一层就是两层滚动条。
        按状态分段（作者 11-21，单子 order-proposal-sections，`StatusSections`）：~~一串排下来~~；光标停着的那一行在收着的段里，那一段自己打开。
      */}
      <div data-live-queue="" className="mt-2">
        <StatusSections
          rows={rows}
          focus={rows.find((row) => row.current)?.itemId ?? null}
          renderRow={(row, index) => {
            const badges = row.face === null ? null : kindBadges(row.face.kind);
            return (
              <li key={row.itemId} data-section-row={row.itemId} className="flex items-center gap-1">
                {selecting && (
                  <input
                    type="checkbox"
                    data-live-queue-pick={row.itemId}
                    aria-label={`选中第 ${index + 1} 处`}
                    // 决策过的不能选（见卡上 `selectable`）。
                    disabled={!openIds.has(row.itemId) || running}
                    checked={openIds.has(row.itemId) && picked.has(row.itemId)}
                    onChange={(event) =>
                      onPick((held) => {
                        const next = new Set(held);
                        if (event.target.checked) next.add(row.itemId);
                        else next.delete(row.itemId);
                        return next;
                      })
                    }
                    className="h-3.5 w-3.5 shrink-0 accent-(color:--c-b98a4c)"
                  />
                )}
                <button
                  type="button"
                  data-live-queue-row={row.itemId}
                  // 这一行在队里排第几（从 0 数）：分段以后画出来的先后是一段一段的，按队里先后读的地方（e2e）认这个。
                  data-live-queue-index={index}
                  data-live-queue-family={badges?.family}
                  aria-current={row.current ? "step" : undefined}
                  /*
                    状态说在名字里，不写成一段字：侧栏里「已采纳」「待处理」这些词卡上本来就有（状态 badge），这里再摆一份字，按字找的
                    地方（读屏跳读、测试、e2e）就会找到两处。
                  */
                  aria-label={`${row.face?.title ?? ""}${row.versions > 1 ? ` · ${row.versions} 版` : ""} · ${STATUS_WORD[row.status]}`}
                  onClick={() => onJump(index)}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] leading-5 transition ${
                    row.current ? "bg-(color:--c-f3e6cf) text-(color:--c-3f3934)" : "text-(color:--c-5a5149) hover:bg-(color:--c-f1ebe2)"
                  }`}
                >
                  <span className="flex w-4 shrink-0 justify-center text-(color:--c-8b7355)">
                    {badges !== null && <Glyph name={FAMILY_GLYPH[badges.family]} className="text-[11px]" />}
                  </span>
                  {/*
                    第二期 2c（作者 11-15，单子 order-tabs 5.2「下面一条一项：名字、改哪里的小灰字、一句说明」）：类名在前、卡上那个标题跟在后面小一号淡一档，AI 那一句理由
                    第二行。面板没报类名 / 理由的（早先的夹具）照旧只写标题。
                  */}
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-baseline gap-1.5">
                      {row.face?.name !== undefined && row.face.name !== null && <span className="shrink-0 font-medium">{row.face.name}</span>}
                      <span className={`min-w-0 truncate ${row.face?.name ? "text-[11px] text-(color:--c-8d8277)" : ""}`}>
                        {row.face?.title ?? ""}
                        {/* 一家几版算一行（单子 order-fe-reroll-version-deck 第 6 条）：「第3章 青绫纸 · 3 版」。 */}
                        {row.versions > 1 && <span data-live-queue-versions="" className="text-(color:--c-8d8277)"> · {row.versions} 版</span>}
                      </span>
                    </span>
                    {row.face?.note !== undefined && row.face.note !== "" && (
                      <span className="block truncate text-[11px] leading-4 text-(color:--c-81766d)">{row.face.note}</span>
                    )}
                  </span>
                  {/*
                    ~~一颗墨点（`h-1.5 w-1.5 rounded-full`，底色是那一档的墨点色）~~——作者 2026-10-15：「待处理列表中，最右侧点不够醒目，可以已经
                    通过的显示✓ icon。拒绝的显示 错误 icon等。」（截图里已采纳那一颗灰绿、待处理那一颗亮绿，读起来正好反了。）换成图标，形状自己
                    分得出（`STATUS_GLYPH`），颜色照旧是那一档的墨点色；悬停、读屏说那一档的字。
                  */}
                  <span
                    role="img"
                    aria-label={STATUS_WORD[row.status]}
                    data-live-queue-status={row.status}
                    title={STATUS_WORD[row.status]}
                    data-status-ink=""
                    className="flex h-4 w-4 shrink-0 items-center justify-center text-[11px]"
                    style={{ color: statusInk(row.status) }}
                  >
                    <Glyph name={STATUS_GLYPH[row.status]} />
                  </span>
                </button>
                {actions?.(row, index)}
              </li>
            );
          }}
        />
      </div>
    </div>
  );
}

/** 一条提议归哪一段：「失败」算进待处理那一段（显示层那一档，后端还是 pending；行上照旧标「失败」，单子 order-proposal-sections），别的一种状态一段。 */
export function sectionOf(status: CardStatus): ProposalSection {
  return status === "failed" ? "pending" : status;
}

/**
 * 一段的抬头那一句：「已采纳 (12 条)」。待处理那一段里并着「失败」，两样分开数——「待处理 (6 条) · 失败 (10 条)」，同这一栏顶上那一行「待处理 6 · 失败 10」
 * 对得上（通读清单 12-22 第 19 条后的小项：从前写成「待处理 (16 条)」，上下两个数对不上）。没有失败的不写后半截。
 */
export function sectionHeadText(section: ProposalSection, statuses: readonly CardStatus[]): string {
  if (section !== "pending") return `${STATUS_WORD[section]} (${statuses.length} 条)`;
  const failed = statuses.filter((status) => status === "failed").length;
  const head = `${STATUS_WORD.pending} (${statuses.length - failed} 条)`;
  return failed === 0 ? head : `${head} · ${STATUS_WORD.failed} (${failed} 条)`;
}

/**
 * 提议列表按状态分段（作者 11-21：「待处理、已采纳的那个列表，可以在内部进行聚类section显示：> 已采纳 (xx 条) v 待处理 (xx 条) 这样显示更直观」，单子 order-proposal-sections）。
 * 输入框上面弹出那一栏里两种列表（预览中的 `Progress`、不在预览的全部提议）都用这一份。
 *
 * - **先后**（`PROPOSAL_SECTIONS`）：已采纳在最上、待处理在最下贴着输入框（照作者写的）；中间是已拒绝、已作废、已过期、已撤回——同这一栏顶上那一行数的先后
 *   （「待处理 · 已采纳 · 已拒绝 · 失败 · 已作废 · 已过期 · 已撤回」去掉挪到最下的待处理、并进待处理的失败），眼睛从那一行对到下面不用换次序。没有条目的段不画。
 * - **抬头**：「已采纳 (12 条)」（待处理那一段是「待处理 (6 条) · 失败 (10 条)」，见 `sectionHeadText`），前面一颗折叠箭头（`Chevron`，收着朝右 >、开着朝下 v）。是按钮（`aria-expanded`），Tab 得到、回车 / 空格开收。数跟着这一刻的行走，
 *   一条处理完挪到别的段，两段的数当场跟着变。
 * - **开收**：缺省待处理开着、别的收着；作者点过的跟着这台电脑记住（`appearance.ts` 的 `proposalSections`）。收着的段里的行不画——多选勾上了照样算
 *   （勾了哪几条记在 `liveDeckUi`，不看画没画）。
 * - **光标停着的那一行**（`focus`，胶囊 ‹ ›、点一行跳过去、AI 顺势进预览都停在某一行）在收着的段里：那一段自己打开（也记住，同作者点开），那一行滚进眼前。只在光标换到
 *   另一行时这样做：作者把光标那一段手动收起，不会马上又被打开。
 *
 * `renderRow` 画一行（`index` 是它在 `rows` 里排第几，跳过去按这个数走步），那一行最外层要带 `data-section-row={itemId}`（滚进眼前时按它找）。
 */
export function StatusSections<Row extends { itemId: string; status: CardStatus }>({
  rows,
  focus,
  renderRow,
}: {
  rows: readonly Row[];
  focus: string | null;
  renderRow: (row: Row, index: number) => ReactNode;
}) {
  const remembered = useProposalSections();
  const boxRef = useRef<HTMLDivElement>(null);
  const groups = PROPOSAL_SECTIONS.map((section) => ({
    section,
    entries: rows.flatMap((row, index) => (sectionOf(row.status) === section ? [{ row, index }] : [])),
  })).filter((group) => group.entries.length > 0);
  const focusRow = focus === null ? undefined : rows.find((row) => row.itemId === focus);
  const focusSection = focusRow === undefined ? null : sectionOf(focusRow.status);
  const focusOpen = focusSection !== null && proposalSectionOpen(remembered, focusSection);
  const setOpen = (section: ProposalSection, open: boolean) =>
    setAppearance({ proposalSections: { ...getAppearance().proposalSections, [section]: open } });
  // 光标换到收着的段里那一行：那一段打开（只看光标换没换，见上）。
  useEffect(() => {
    if (focusSection !== null && !proposalSectionOpen(getAppearance().proposalSections, focusSection)) setOpen(focusSection, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在光标换到另一行时开，作者手动收起的不跟着再开
  }, [focus]);
  // 那一行滚进眼前：只滚外面那一层会滚的（弹出栏自己那一格），不用 `scrollIntoView`（它连带滚外面几层，同 `TabsWorkbench` 那一段）。量不出来（没排版）不动。
  useLayoutEffect(() => {
    if (focus === null || !focusOpen) return;
    const row = boxRef.current?.querySelector<HTMLElement>(`[data-section-row="${CSS.escape(focus)}"]`) ?? null;
    let scroller = row?.parentElement ?? null;
    while (scroller !== null && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.clientHeight > 0)) scroller = scroller.parentElement;
    if (row === null || scroller === null) return;
    const box = row.getBoundingClientRect();
    const frame = scroller.getBoundingClientRect();
    if (box.top < frame.top) scroller.scrollTop -= frame.top - box.top;
    else if (box.bottom > frame.bottom) scroller.scrollTop += box.bottom - frame.bottom;
  }, [focus, focusOpen]);
  return (
    <div ref={boxRef} data-status-sections="" className="space-y-1">
      {groups.map(({ section, entries }) => {
        const open = proposalSectionOpen(remembered, section);
        return (
          <div key={section} data-proposal-section={section} data-open={open ? "" : undefined}>
            <button
              type="button"
              data-proposal-section-head={section}
              aria-expanded={open}
              onClick={() => setOpen(section, !open)}
              className="flex w-full items-center gap-1 rounded-md px-1 py-0.5 text-left text-[12px] font-medium leading-5 text-(color:--c-5a5149) outline-none transition hover:bg-(color:--c-f1ebe2) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(color:--c-c59a62)"
            >
              <Chevron className={`text-(color:--c-8d8277) ${open ? "" : "-rotate-90"}`} />
              <span>{sectionHeadText(section, entries.map(({ row }) => row.status))}</span>
            </button>
            {open && <ol className="mt-0.5 space-y-0.5">{entries.map(({ row, index }) => renderRow(row, index))}</ol>}
          </div>
        );
      })}
    </div>
  );
}

/** 「多选」「全选」：点亮 / 熄灭的开关（`aria-pressed`）。 */
export function TogglePill({
  label,
  glyph,
  on,
  disabled,
  onClick,
}: {
  label: string;
  /** 字前面那颗图标（`ui.tsx` 的 `Glyph`，`aria-hidden`；作者 11-05「类似的按钮……也添加对应的icon」）。名字照旧是 `label`。 */
  glyph: string;
  on: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] leading-4 transition disabled:opacity-40 ${
        on
          ? "border-(color:--c-c9a46e) bg-(color:--c-f3e6cf) text-(color:--c-6b4a1e)"
          : "border-(color:--c-e0d6ca) bg-white text-(color:--c-7a6f65) hover:bg-(color:--c-f7f3ec)"
      }`}
    >
      <Glyph name={glyph} />
      {label}
    </button>
  );
}
