import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  createHistoryVersion,
  fetchRestoreImpact,
  listHistoryVersions,
  restoreHistoryVersion,
  type Fetched,
  type HistoryRestoreImpact,
  type HistoryRestoreResponse,
  type HistoryVersion,
} from "../api/writes";
import { focusables, trapTarget } from "../settings/focusTrap";
import { Glyph } from "../ui";
import {
  canSave,
  defaultSaveLabel,
  fullClock,
  historyListView,
  HISTORY_TITLE,
  isManual,
  RETENTION_NOTE,
  restoreConfirmView,
  restoreOutcomeMessage,
  RESTORE_REASSURANCE,
  rowClock,
  saveOutcomeMessage,
  sourceTag,
  versionTitle,
  type HistoryFilter,
} from "./versions";

/**
 * 作品级的「历史版本」面板（2026-09-30 重做，H2a：外形和不靠新接口的那些本事）。
 *
 * 作者 09-30 原话和整份设计在 `docs/history-redesign.md`。这一版的样子：宽模态、左列表右详情（可视区窄于 760px 时单栏，
 * 点一行进详情、左上「←」回列表）；列表**不按来源分组、不折叠**，按日期分段、段抬头吸顶，第一行永远是「当前」；顶上一颗
 * 「手动保存」，就地起名；详情里「还原到这一份」，还原之后面板不关。「改了什么」、「和当前比」、「本章」筛选、改名 / 删除
 * 等后端 H1（H2b）。
 *
 * **判断不在这里。** 哪些排在上面、一段叫什么、一行显示什么时间、签上写什么、确认框该说什么、失败该说什么，全在
 * `versions.ts`，那边一条 React 都不含。这个文件只负责取数、把结果交给那些函数、把它们的答案画出来，再加上面板自己的
 * 交互状态（选中哪一行、单栏时在看列表还是详情、起名框开没开）。
 *
 * 防混（design 第 6 节）：这是**作品级**的一个入口（顶栏作品菜单、正文按钮条 ▤），**不出现在世界观页面内**；里面每一条用
 * 真实时钟，一个时间点名都没有；「还原」这个动词只在这里出现；不单独用「版本」二字（`HistoryPanel.test.tsx` 扫每一屏）。
 */

/** 可视区窄于这个宽度就单栏（设计第 2 节）。量的是窗口，不是面板：面板自己的宽是从窗口算出来的。 */
const SINGLE_COLUMN_BELOW = 760;

function useSingleColumn(): boolean {
  const [single, setSingle] = useState(() => window.innerWidth < SINGLE_COLUMN_BELOW);
  useEffect(() => {
    const onResize = () => setSingle(window.innerWidth < SINGLE_COLUMN_BELOW);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return single;
}

type Confirming = {
  version: HistoryVersion;
  /** `null` 表示预检还没回来。 */
  impact: Fetched<HistoryRestoreImpact> | null;
};

/** 起名框开在哪一颗「手动保存」下面：顶栏那颗，或者选中「当前」时详情里那颗。一次只开一个。 */
type Naming = { origin: "header" | "detail"; label: string };

/** 列表里一行的 DOM id（`aria-activedescendant` 指它）。「当前」那一行不是存下来的一份，没有 id，用一个固定的。 */
const optionDomId = (id: string | null) => `history-row-${id ?? "current"}`;

/**
 * 淡色小签。颜色照 `ui.tsx` 的 `Tag` 那两档（`paper` 是来源、`accent` 是「未保存」），只是缩到行里放得下的尺寸——
 * **不新造色**（单子第 10 条）。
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
    <span title="手动保存的一直留着" className="inline-flex shrink-0 text-[12px] text-[#b07a2e]">
      <Glyph name="pin" />
      <span className="sr-only">一直留着</span>
    </span>
  );
}

/** 一份存下来的，名字后面那一串：来源小签（名字就是那个词时不画）+ 手动的那枚别针。 */
function Marks({ version }: { version: HistoryVersion }) {
  const tag = sourceTag(version);
  return (
    <>
      {tag !== null && <Chip>{tag}</Chip>}
      {isManual(version) && <Pin />}
    </>
  );
}

function Row({
  version,
  selected,
  onPick,
}: {
  version: HistoryVersion;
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
      className={`mx-2 flex scroll-mt-9 items-center gap-2 rounded-lg px-2.5 py-2 transition ${
        selected ? "bg-white ring-1 ring-[#e6d8c2]" : "cursor-pointer hover:bg-white/70"
      }`}
    >
      {/* 真实时钟，只写时分；日期在段抬头上。版本轴那边用的是时间点名，两者靠词形分开。 */}
      <span className="w-10 shrink-0 text-[12px] tabular-nums text-[#a1968b]">
        {rowClock(version.createdAt)}
      </span>
      <span data-row-title className="min-w-0 truncate text-[13px] text-[#3f3934]">
        {versionTitle(version)}
      </span>
      <Marks version={version} />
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
        这一份叫什么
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
          {busy ? "正在存…" : "存下来"}
        </button>
      </div>
    </form>
  );
}

/** 「手动保存」那颗主按钮。顶栏一颗、选中「当前」时详情里一颗，长相和旧面板的「存一份」同一种（深底）。 */
function SaveButton({
  origin,
  open,
  buttonRef,
  onClick,
}: {
  origin: Naming["origin"];
  open: boolean;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-save-origin={origin}
      aria-expanded={open}
      onClick={onClick}
      className="shrink-0 rounded-lg bg-[#172c2a] px-4 py-2 text-[13px] text-[#f6e7b0] transition hover:bg-[#22403c]"
    >
      手动保存
    </button>
  );
}

function ConfirmDialog({
  confirming,
  now,
  restoring,
  dialogRef,
  onCancel,
  onConfirm,
}: {
  confirming: Confirming;
  now: Date;
  restoring: boolean;
  dialogRef: RefObject<HTMLDivElement | null>;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const view = restoreConfirmView(confirming.impact, now);
  const cancel = useRef<HTMLButtonElement>(null);
  // 焦点进确认框：Tab 圈在它里面（`onKeyDown`），落在「取消」上——回车不会一下子把整部作品换掉。
  useEffect(() => cancel.current?.focus(), []);
  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="还原确认"
      className="absolute inset-0 z-30 grid place-items-center bg-[#172c2a]/35 p-6"
    >
      <div className="w-[420px] max-w-full rounded-2xl border border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl">
        {view.state === "loading" && (
          <p className="text-[13px] text-[#6b6058]">正在核对这一份…</p>
        )}
        {(view.state === "gone" || view.state === "unavailable") && (
          <p className="text-[13px] leading-6 text-[#6b6058]">{view.message}</p>
        )}
        {view.state === "ready" && (
          <>
            <p className="text-[14px] leading-6 text-[#3f3934]">{view.prompt}</p>
            {view.warning === null ? (
              <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">
                {RESTORE_REASSURANCE}
              </p>
            ) : (
              <p className="mt-2 rounded-lg bg-[#fdf1e6] px-3 py-2 text-[13px] leading-6 text-[#9a5a00]">
                {view.warning}
              </p>
            )}
          </>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancel}
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
          >
            取消
          </button>
          {view.state === "ready" && (
            <button
              type="button"
              disabled={!view.canRestore || restoring}
              onClick={onConfirm}
              className="rounded-lg bg-[#172c2a] px-4 py-2 text-[13px] text-[#f6e7b0] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
            >
              {restoring ? "正在还原…" : "还原"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function HistoryPanel({
  onClose,
  onRestored,
}: {
  onClose: () => void;
  /**
   * 还原成功之后。**调用点必须把整个应用的状态换掉**——理由见 `VariantA` 里
   * `afterWorkReplaced` 那段注释，那是这条不变量今天唯一的落点。
   *
   * `message` 是已经组装好的那句回执（「已还原到「X」，还原前的样子存在「还原前 · 01:22」。」）。2026-09-30 起**面板
   * 还原之后不关**，这句话就画在面板里；调用点只在两种时候要自己把它送到作者眼前：读不回来、只能整页重载的那条兜底路
   * （重载会把面板连同这句话一起带走，见 `restoreNotice.ts`），以及还原在路上时作者已经把面板关了。
   */
  onRestored: (restored: HistoryRestoreResponse, message: string) => void;
}) {
  const [load, setLoad] = useState<Fetched<HistoryVersion[]> | null>(null);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  /** 选中的那一份的 id；`null` 是「当前」那一行。打开时选中「当前」。 */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 单栏时在看详情（`true`）还是列表。两栏时不用它：两边都在。 */
  const [detailOpen, setDetailOpen] = useState(false);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const single = useSingleColumn();

  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const headerSaveRef = useRef<HTMLButtonElement>(null);
  const detailSaveRef = useRef<HTMLButtonElement>(null);
  /** 下一次选中变了之后要不要把那一行滚进可视区：只有键盘走、存好一份、单栏回到列表时要，点一下的那一行本来就在眼前。 */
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

  useEffect(() => {
    void reload();
  }, [reload]);

  // 打开时焦点进列表（↑ / ↓ 当场就能走），关掉时还给打开它的那颗按钮。同 `SettingsModal`。
  useEffect(() => {
    const opener = document.activeElement;
    listRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  const view = historyListView(load, now, filter);
  const rows = view.state === "ready" ? view.sections.flatMap((section) => section.rows) : [];
  /** 选中的那一份此刻不在列表里（筛掉了、被自动清理掉了、还没读回来）：当作「当前」。 */
  const selected = rows.find((row) => row.id === selectedId) ?? null;
  const showList = !single || !detailOpen;
  const showDetail = !single || detailOpen;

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

  const pick = (id: string | null) => {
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

  const changeFilter = (next: HistoryFilter) => {
    setFilter(next);
    // 选中的那一份在新的这一档里不在了，就回到「当前」——详情里不画一份列表里找不到的。
    if (next === "manual" && selected !== null && !isManual(selected)) setSelectedId(null);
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
      const created = result.value;
      setNaming(null);
      // 新的那一份当场出现在「当前」下面、被选中；随后那一次重读只是把它和后端对齐（存一份会顺手清理旧的，保留策略）。
      setLoad((held) =>
        held !== null && held.ok ? { ok: true, value: [created, ...held.value] } : held,
      );
      revealSelected.current = true;
      setSelectedId(created.id);
      listRef.current?.focus();
      await reload();
    }
    // 失败时起名框留着、名字也留着：改一改或者再按一次就是。
    setBusy(false);
  };

  const openConfirm = async (version: HistoryVersion) => {
    setConfirming({ version, impact: null });
    // 确认框里的作品名与时间只能来自预检：列表行上的 `packageTitle` 是存快照当时
    // 记下的，串包之后是旧值、会骗人（交接第 1 条）。
    const impact = await fetchRestoreImpact(version.id);
    setConfirming((held) =>
      held !== null && held.version.id === version.id ? { ...held, impact } : held,
    );
  };

  const restore = async (version: HistoryVersion) => {
    if (busy) return;
    setBusy(true);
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
    // 「还原前」那一份是自动的：按着「手动保存」那一档时它不在列表里，回执说的那一行就找不到了。
    setFilter("all");
    setConfirming(null);
    setBusy(false);
    // 同一句话，一个组装点：这里拼一次，面板里显示一次，交出去一次（调用点只在面板不在了的时候才用它）。
    onRestored(result.value, message);
  };

  /*
    键盘。**挂在 `document` 上**，理由同 `SettingsModal`：点一下详情里的空白，焦点就落回 `body`，挂在面板上的监听器那一刻
    收不到任何按键。监听器只注册一次，每次提交之后把最新的处理函数换进去（它读的是这一次渲染的状态）。
  */
  const onKeyDown = useRef<(event: KeyboardEvent) => void>(() => {});
  const handleKey = (event: KeyboardEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (event.key === "Escape") {
      // 一层一层收：确认框 → 起名框 → 单栏的详情 → 面板。还原 / 存在路上时不收：那句回执还没说出来。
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
    // 单栏看详情时列表不在屏幕上；两栏时焦点在详情里（将来那里会有长长的对照要滚），↑ / ↓ 也留给它。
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
  useEffect(() => {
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

        <div className="flex min-h-0 flex-1">
          {showList && (
            <div
              data-history-pane="list"
              className={`flex min-h-0 flex-col bg-[#f7f4ef] ${
                single ? "w-full" : "w-[360px] shrink-0 border-r border-[#e1d8ce]"
              }`}
            >
              <div className="shrink-0 px-4 py-3">
                <div role="group" aria-label="筛选" className="inline-flex rounded-lg bg-[#ece5dc] p-0.5">
                  {(
                    [
                      ["all", "全部"],
                      ["manual", "手动保存"],
                    ] as const
                  ).map(([id, text]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={filter === id}
                      onClick={() => changeFilter(id)}
                      className={`rounded-md px-3 py-1 text-[12px] transition ${
                        filter === id
                          ? "bg-white text-[#3f3934] shadow-sm"
                          : "text-[#766b60] hover:text-[#3f3934]"
                      }`}
                    >
                      {text}
                    </button>
                  ))}
                </div>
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
                    已保存的版本），只是一个逻辑版本」）。永远第一行，在所有日期段上面；两档筛选都在。
                  */}
                  <div
                    role="option"
                    id={optionDomId(null)}
                    aria-selected={selected === null}
                    data-version-id="current"
                    onClick={() => pick(null)}
                    className={`mx-2 mb-1 flex items-center gap-2 rounded-lg px-2.5 py-2 transition ${
                      selected === null ? "bg-white ring-1 ring-[#e6d8c2]" : "cursor-pointer hover:bg-white/70"
                    }`}
                  >
                    <span aria-hidden="true" className="flex w-10 shrink-0 items-center">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#c59a62]" />
                    </span>
                    <span data-row-title className="min-w-0 truncate text-[13px] font-medium text-[#3f3934]">
                      当前
                    </span>
                    <Chip tone="accent">未保存</Chip>
                  </div>
                  {view.state === "ready" &&
                    view.sections.map((section) => (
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
                            {section.rows.length} 份
                          </span>
                        </div>
                        {section.rows.map((version) => (
                          <Row
                            key={version.id}
                            version={version}
                            selected={selected?.id === version.id}
                            onPick={() => pick(version.id)}
                          />
                        ))}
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
                      }}
                      className="mt-2 rounded-lg border border-[#e6d8c2] bg-white px-3 py-1.5 text-[12px] text-[#8b5716] transition hover:bg-[#fffdf9]"
                    >
                      再试一次
                    </button>
                  </div>
                )}
                {view.state === "empty" && (
                  <p className="px-4 py-6 text-center text-[13px] leading-6 text-[#a1968b]">
                    {view.message}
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
              {selected === null ? (
                <div className="min-h-0 flex-1 overflow-y-auto px-8 py-7">
                  <div className="flex items-center gap-2">
                    <h3 className="font-serif text-[20px] font-semibold text-[#273331]">当前</h3>
                    <Chip tone="accent">未保存</Chip>
                  </div>
                  <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">
                    作品现在的样子，还没存成一份。
                  </p>
                  <div className="mt-5 max-w-[360px]">
                    <SaveButton
                      origin="detail"
                      open={naming?.origin === "detail"}
                      buttonRef={detailSaveRef}
                      onClick={() => openNaming("detail")}
                    />
                    {naming?.origin === "detail" && (
                      <div className="mt-3 rounded-xl border border-[#e1d8ce] bg-white/60 p-4">
                        {saveForm("detail")}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="min-h-0 flex-1 overflow-y-auto px-8 py-7">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="min-w-0 break-words font-serif text-[20px] font-semibold text-[#273331]">
                        {versionTitle(selected)}
                      </h3>
                      <Marks version={selected} />
                    </div>
                    <p className="mt-1 text-[13px] tabular-nums text-[#8d8277]">
                      {fullClock(selected.createdAt)}
                    </p>
                    {/* 「这一份相比上一份改了什么」那一块等后端的改动摘要（H2b，设计第 4 节）。 */}
                  </div>
                  <div className="flex shrink-0 justify-end border-t border-[#ece5dc] px-8 py-4">
                    <button
                      type="button"
                      onClick={() => void openConfirm(selected)}
                      className="rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
                    >
                      还原到这一份
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {confirming !== null && (
          <ConfirmDialog
            confirming={confirming}
            now={now}
            restoring={busy}
            dialogRef={confirmRef}
            onCancel={() => setConfirming(null)}
            onConfirm={() => void restore(confirming.version)}
          />
        )}
      </div>
    </div>
  );
}
