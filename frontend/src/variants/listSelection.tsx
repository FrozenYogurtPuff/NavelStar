import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { BatchDeletionImpact } from "../api/writes";
import { batchLabel, type DeletionItem } from "../deleteMany";
import { deleteBatchWithUndo } from "../history/deleteUndo";
import { actionFailedLine } from "../history/versions";
import { blockedBefore, settleBeforeLeaving } from "../packages/library";
import { useSession } from "../session";
import { Glyph } from "../ui";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { TogglePill } from "./LiveProgressCard";

/**
 * 五页多选删除的共用件（BATCHDELETE 第 4 步，PLAN 8.1；单子 `orders/order-batch-delete-4.md`「怎么进多选」）。各页只交「这一行是什么、能不能勾」：
 * - `useListSelection(order)`：勾了哪几行、Shift 区间、全选 / 全不选、关掉 / Esc 清空；
 * - `SelectToggle`：列表抬头那一颗「多选」（同提议列表那一颗 `TogglePill`）；
 * - `SelectBar`：多选开着时那一行——「全选」、红字「删除 N 项」（没勾灰着、悬停「先勾上要删除的几项」）、删不成那一句；
 * - `SelectBox`：行前那一个勾选框（Shift + 点勾一个区间；一组的勾「一半」时画成半勾）；
 * - `useBatchDelete()`：点「删除 N 项」那一下——先等写入链落定、一次影响面、一个框、一次批量删除、底下那一行记一笔整批撤回（PLAN 4.2 / 5.1）。
 *
 * **为什么要先开「多选」、不直接 Shift / ⌘ 点行**（PLAN 8.1）：行本身是按钮，点了打开那一样、还能拖；改成点行就勾，作者以为在打开、其实在勾，框弹出来才发现。
 * 提议列表、live 面板都是「多选」开关，五页一个做法。
 *
 * 关掉多选、按 Esc、换页：勾选清空。换章（章树换标签、卸了再挂）不清（`useListSelection` 的 `scope`）。
 */

/** 一行（或一组）的勾：全勾上、勾了一部分（一卷里勾了几章）、没勾。 */
export type PickState = "all" | "some" | "none";

export type ListSelection = {
  on: boolean;
  /** 勾上的那几行（只算还在 `order` 里的：别处删掉了的、筛掉了的不算）。 */
  picked: ReadonlySet<string>;
  count: number;
  /** `order` 里每一行都勾上了（`order` 空时是 `false`）。 */
  allOn: boolean;
  /** 开 / 关多选；关掉清空勾选。 */
  setOn: (on: boolean) => void;
  /**
   * 点了一个勾：`ids` 是这一格管的那几行（一章是它自己，一卷是这一卷里全部章），`checked` 是点完以后的样子。按着 Shift：从上一次点的那一格到这一格之间
   * （照 `order` 的先后）整段都设成 `checked`；上一次点的那一格已经不在了就只管这一格。
   */
  pick: (ids: readonly string[], checked: boolean, shift: boolean) => void;
  /** 「全选」：没全勾上就把 `order` 全勾上，全勾上了再点是全不选（作者 09-26 定的，同提议列表那一颗）。 */
  toggleAll: () => void;
  stateOf: (ids: readonly string[]) => PickState;
};

/** 多选的状态：开没开、勾了哪几行、上一次点的那一格（Shift 区间的起点）。 */
type Held = { readonly on: boolean; readonly picked: ReadonlySet<string>; readonly anchor: string | null };
const OFF: Held = { on: false, picked: new Set(), anchor: null };

/*
  按页共用的那一份（`scope`，比如 "write"）：**一章一个标签**（作者 11-15 批的标签页），点章树上另一章是换到另一个标签、章树跟着卸了再挂（单子 order-tabs，
  `tabs/TabsProvider.tsx`）——勾选记在这棵树自己身上的话，作者勾了几章、点开其中一章看一眼，勾全没了（4a e2e 探针：点一章那一下就清空）。所以记在这里，
  一页一份、跟哪个标签无关；~~`useRemembered`（标签的记忆）~~：那一份一个标签一份，换到已经开着的那一章的标签时接不过去，切回原来那个标签又冒出旧的那一份。
  换页（这一页的列表一个都不挂了）清空：卸的时候数一下还挂着几个，等这一拍走完（换章那一下是同一次提交里卸了再挂）还是 0 就清——同「关掉多选、Esc」。
*/
const shared = new Map<string, Held>();
const sharedListeners = new Map<string, Set<() => void>>();
const sharedMounted = new Map<string, number>();
function writeShared(scope: string, next: Held): void {
  shared.set(scope, next);
  for (const listener of sharedListeners.get(scope) ?? []) listener();
}

/** 这一份多选状态：`scope` 为 `null` 时是这一个组件自己的（单挂的测试、一页只有一份列表又不会被换标签卸掉的）。 */
function useHeld(scope: string | null): [Held, (update: (held: Held) => Held) => void] {
  const [own, setOwn] = useState<Held>(OFF);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (scope === null) return () => {};
      const set = sharedListeners.get(scope) ?? new Set();
      sharedListeners.set(scope, set);
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    [scope],
  );
  const read = useCallback(() => (scope === null ? OFF : (shared.get(scope) ?? OFF)), [scope]);
  const fromShared = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    if (scope === null) return;
    sharedMounted.set(scope, (sharedMounted.get(scope) ?? 0) + 1);
    return () => {
      sharedMounted.set(scope, (sharedMounted.get(scope) ?? 1) - 1);
      window.setTimeout(() => {
        if ((sharedMounted.get(scope) ?? 0) === 0) writeShared(scope, OFF);
      }, 0);
    };
  }, [scope]);
  const update = useCallback(
    (change: (held: Held) => Held) => {
      if (scope === null) setOwn(change);
      else writeShared(scope, change(shared.get(scope) ?? OFF));
    },
    [scope],
  );
  return [scope === null ? own : fromShared, update];
}

/** 测试之间：按页共用的那几份全清掉。 */
export function resetSharedSelections(): void {
  for (const scope of [...shared.keys()]) writeShared(scope, OFF);
}

/**
 * `order` 是这一页此刻能勾的那几行、照屏幕上的先后（筛选框筛过的话就是筛出来的那几行：「全选」只管它们）。调用方 memo 住它，别每一拍新给一份。
 * `scope`：按页共用一份（见 `shared` 上面那一段）；会被换标签卸掉再挂的列表（章树）要给。
 */
export function useListSelection(order: readonly string[], scope: string | null = null): ListSelection {
  const [state, update] = useHeld(scope);
  const on = state.on;
  const held = state.picked;
  const at = useMemo(() => new Map(order.map((id, index) => [id, index])), [order]);
  const picked = useMemo(() => {
    const live = new Set<string>();
    for (const id of held) if (at.has(id)) live.add(id);
    return live;
  }, [held, at]);
  const count = picked.size;
  const allOn = order.length > 0 && count === order.length;

  const setOn = useCallback((next: boolean) => update((current) => (next ? { ...current, on: true } : OFF)), [update]);

  const pick = useCallback(
    (ids: readonly string[], checked: boolean, shift: boolean) => {
      const spots = ids.map((id) => at.get(id)).filter((spot): spot is number => spot !== undefined);
      if (spots.length === 0) return;
      update((current) => {
        const anchor = current.anchor === null ? undefined : at.get(current.anchor);
        const span =
          shift && anchor !== undefined
            ? order.slice(Math.min(anchor, ...spots), Math.max(anchor, ...spots) + 1)
            : spots.map((spot) => order[spot]);
        const next = new Set(current.picked);
        for (const id of span) {
          if (checked) next.add(id);
          else next.delete(id);
        }
        return { ...current, picked: next, anchor: order[Math.min(...spots)] };
      });
    },
    [at, order, update],
  );

  const toggleAll = useCallback(() => {
    update((current) => {
      const next = new Set(current.picked);
      const everything = order.length > 0 && order.every((id) => current.picked.has(id));
      for (const id of order) {
        if (everything) next.delete(id);
        else next.add(id);
      }
      return { ...current, picked: next };
    });
  }, [order, update]);

  const stateOf = useCallback(
    (ids: readonly string[]): PickState => {
      const hit = ids.filter((id) => picked.has(id)).length;
      return hit === 0 ? "none" : hit === ids.length ? "all" : "some";
    },
    [picked],
  );

  /*
    Esc 关掉多选、勾选清空。挂在 window 冒泡那一层、排在别的 Esc 后面：已经有人接了（`defaultPrevented`）、页面上开着模态框（确认框、设置……）、
    焦点在打字的框里、输入法正选字时都让给它们——那一下 Esc 是关它们的。
  */
  useEffect(() => {
    if (!on) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type !== "checkbox"))) return;
      setOn(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [on, setOn]);

  return { on, picked, count, allOn, setOn, pick, toggleAll, stateOf };
}

/**
 * 列表抬头那一颗「多选」。`blocked` 是按不下去的理由（画着 AI 影子时：「删除」那一步旁边那一句，`useLiveLock().step("删除")`）：灰着、悬停说为什么。
 * 已经开着时照样能关（关掉只是清空勾选）。
 */
export function SelectToggle({ selection, blocked }: { selection: ListSelection; blocked: string | null }) {
  const disabled = blocked !== null && !selection.on;
  return (
    <span data-select-toggle="" title={disabled ? blocked : undefined} className="inline-flex shrink-0">
      <TogglePill label="多选" glyph="checkbox" on={selection.on} disabled={disabled} onClick={() => selection.setOn(!selection.on)} />
    </span>
  );
}

/**
 * 多选开着时那一行：左边「全选」，右边红字「删除 N 项」。没勾灰着、悬停「先勾上要删除的几项」（不藏起来：勾第一项时这一行不跳，同 `BatchButtons`）；
 * `blocked`（画着影子）时也灰着、悬停说为什么；正在删（`busy`）按不下去。`note` 是删不成那一句（被拦、没存上、后端拒了），在这一行底下。
 * 多选没开时不画。
 */
export function SelectBar({
  selection,
  blocked,
  busy,
  note,
  onDelete,
  className = "",
}: {
  selection: ListSelection;
  blocked: string | null;
  busy: boolean;
  note: string | null;
  onDelete: () => void;
  className?: string;
}) {
  if (!selection.on) return null;
  const none = selection.count === 0;
  const why = blocked ?? (none ? "先勾上要删除的几项" : undefined);
  return (
    <div data-select-bar="" className={className}>
      <div className="flex items-center gap-1">
        <TogglePill label="全选" glyph="checkboxAll" on={selection.allOn} disabled={busy} onClick={selection.toggleAll} />
        <span className="min-w-0 flex-1" />
        <span title={why} className="inline-flex shrink-0">
          <button
            type="button"
            data-select-delete=""
            disabled={none || blocked !== null || busy}
            onClick={onDelete}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-(color:--c-e6cccc) bg-white px-2 text-[11px] font-medium leading-4 text-(color:--c-9b4f45) transition hover:bg-(color:--c-f8ebe8) disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Glyph name="trash" />
            {none ? "删除" : `删除 ${selection.count} 项`}
          </button>
        </span>
      </div>
      {note !== null && (
        <p data-select-note="" role="status" className="mt-1 text-[12px] leading-5 text-(color:--c-9b4f45)">
          {note}
        </p>
      )}
    </div>
  );
}

/**
 * 行前那一个勾。点它不点到这一行（`stopPropagation`：行是按钮、能拖）。Shift 从点它那一下的指针事件读（键盘空格勾的那一下没有 Shift）。
 * `some`（一卷里勾了几章）画成半勾，点下去是全勾上。
 */
export function SelectBox({
  label,
  state,
  disabled = false,
  onPick,
  className = "",
}: {
  /** 读屏名「选中「第3章 青绫纸」」。 */
  label: string;
  state: PickState;
  disabled?: boolean;
  onPick: (checked: boolean, shift: boolean) => void;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current !== null) ref.current.indeterminate = state === "some";
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      data-select-box=""
      aria-label={label}
      disabled={disabled}
      checked={state === "all"}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => {
        const native = event.nativeEvent as Event & { shiftKey?: boolean };
        onPick(state !== "all", native.shiftKey === true);
      }}
      className={`h-3.5 w-3.5 shrink-0 cursor-pointer accent-(color:--c-b98a4c) disabled:cursor-not-allowed ${className}`}
    />
  );
}

/**
 * 点「删除 N 项」那一下（PLAN 4.2，四步顺序不许换）：
 * 1. 先冲写入链、等落定（`settleBeforeLeaving`）：删完要整份重读，没存上的那一笔会被盖掉——冲不掉就拦，那一句同撤回删除（`blockedBefore("删除")`）；
 * 2–4. `session.deleteMany`：一次影响面 → 一个框（`dialog`，`ConfirmDeleteDialog` 照摆换行）→ 一次 `POST /deletions`。
 *
 * 成了：底下那一行记一笔（「已删除 108 章 · 撤回删除」，`deleteBatchWithUndo`），多选关掉。取消：一个都不删、勾选留着（作者可能只是想少勾几项）。没成：
 * 那一句摆在 `SelectBar` 底下（「删除失败：……」），勾选留着。
 */
export function useBatchDelete(
  selection: ListSelection,
  /**
   * 删成了那一笔记在哪（PLAN 5.1「批量删的那一笔各进各页自己那一套」）：缺省底下那一行（`deleteBatchWithUndo`）；设定卡页记进它自己那一行（`data-card-undo`）。
   * 同 `deleteBatchWithUndo`：`run` 回批号、回 `null` 是没删（不记）；这只手回「记没记」。
   */
  record: (label: string, run: () => Promise<string | null>) => Promise<boolean> = deleteBatchWithUndo,
): {
  run: (items: readonly DeletionItem[], describe: (impact: BatchDeletionImpact | null) => { title: string; message: string }) => Promise<void>;
  busy: boolean;
  note: string | null;
  dialog: ReactNode;
} {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ title: string; message: string; settle: (ok: boolean) => void } | null>(null);
  const busyRef = useRef(false);
  // 多选关掉（或这一页卸掉）时那一句跟着收。
  useEffect(() => {
    if (!selection.on) setNote(null);
  }, [selection.on]);

  const run = async (items: readonly DeletionItem[], describe: (impact: BatchDeletionImpact | null) => { title: string; message: string }) => {
    if (busyRef.current || items.length === 0) return;
    busyRef.current = true;
    setBusy(true);
    setNote(null);
    try {
      const leave = await settleBeforeLeaving({
        flushAllWrites: session.flushAllWrites,
        settleWrites: session.settleWrites,
        retryable: () => session.retryWrite !== null,
      });
      if (leave === "stop") {
        setNote(blockedBefore("删除"));
        return;
      }
      // 删不成那一句：在 `record` 那只手里拿到，出来再摆（那只手回 `null` 只说「没记」，不说为什么）。
      const out: { failed: string | null } = { failed: null };
      const done = await record(batchLabel(items), async () => {
        const answered = await session.deleteMany(items, (impact) => {
          const { title, message } = describe(impact);
          return new Promise<boolean>((settle) => setAsking({ title, message, settle }));
        });
        if (answered === false) return null;
        if (!answered.ok) {
          out.failed = actionFailedLine("删除失败：", answered.failure);
          return null;
        }
        return answered.value.batchId;
      });
      if (out.failed !== null) setNote(out.failed);
      if (done) selection.setOn(false);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const answer = (ok: boolean) => {
    if (asking === null) return;
    setAsking(null);
    asking.settle(ok);
  };
  const dialog =
    asking === null ? null : (
      <ConfirmDeleteDialog title={asking.title} message={asking.message} lines onCancel={() => answer(false)} onConfirm={() => answer(true)} />
    );
  return { run, busy, note, dialog };
}
