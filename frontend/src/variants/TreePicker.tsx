import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { LAYER } from "../layers";
import type { InsertTarget, PickerRow } from "../pickers";
import { TreeList, useTreeListState } from "./TreeList";

/**
 * One modal for every structure picker. They differ only in where the tree
 * comes from, which rows may be chosen, and what sits at the end of a row —
 * search, folding, ancestor retention and dismissal are shared.
 *
 * 这一个文件现在只是**模态外壳**（遮罩、框、标题栏、Esc）；搜索、折叠、过滤、一行行画在 `TreeList.tsx`，浮窗侧栏的目录内联用的是同一份
 * （设计 `docs/float-cards-design.md` §3）。拆的时候行为一个字没改，这个文件的测试原样过。
 *
 * Selection comes in two shapes. Single: picking a row *is* the answer, so it
 * hands the id back and the caller closes. Multi: a row toggles, the dialog
 * stays open, and the caller commits from the footer. The two are a props
 * union rather than "single is a multi of length one" — the four single-select
 * callers keep `selectedId` / `onPick` and a mixed pair does not compile.
 *
 * A picker whose tree can be added to also takes `insert`, which puts a ＋ next
 * to Esc and, once pressed, turns the space between rows into the targets. The
 * point of pointing at a gap is that it is the only way to say *where*: the
 * button this replaces could only ever append after whatever was already
 * selected, which is why it was never used.
 */
type TreePickerProps = {
  title: string;
  rows: PickerRow[];
  onClose: () => void;
  placeholder: string;
  leading?: ReactNode;
  footer?: ReactNode;
  /**
   * Offered only when the rows carry a `place`. `onInsert` owns everything
   * that follows creation — what gets selected, whether the dialog closes —
   * because that answer differs between the two selection shapes.
   */
  insert?: {
    onInsert: (target: InsertTarget, title: string) => void;
    /** Shown in the empty draft field, e.g. 「新时间点」. */
    draftPlaceholder: string;
  };
  /**
   * Rows that are in the tree but cannot be taken *right now*, and the one
   * phrase that says why for all of them — 「已添加」.
   *
   * Dimmed and inert where they stand rather than filtered out: a row that
   * vanishes sends the author hunting for something they can see belongs
   * there, and the reason is the answer they came for. It is one shape rather
   * than a flag per caller because 「这一项存在，但此刻不能选」 is one idea; four
   * call sites each drawing their own would be four things to learn.
   *
   * When the reason belongs to the row rather than to the whole set, the row
   * carries it instead — see `PickerRow.unavailable`. Same dimming, same
   * sentence in the accessible name; only where the words come from differs.
   */
  unavailable?: {
    ids: ReadonlySet<string>;
    reason: string;
  };
  /** 一行都没有时那一句（`TreeList` 的 `empty`）。只在 `rows` 是空的时候用上；搜没了照旧「没有符合的条目。」。 */
  empty?: string;
} & (
  | {
      selectedId: string | null;
      onPick: (id: string) => void;
      selectedIds?: undefined;
      onToggle?: undefined;
    }
  | {
      selectedIds: ReadonlySet<string>;
      onToggle: (id: string) => void;
      selectedId?: undefined;
      onPick?: undefined;
    }
);

export function TreePicker(props: TreePickerProps) {
  const { title, rows, onClose, placeholder, leading, footer, insert, unavailable, empty } =
    props;
  // 搜索、折叠、插入草稿住在列表体的状态里（`TreeList.tsx`）；这一层是模态外壳：遮罩、框、标题栏（＋ / Esc）、Esc 分两步退。
  const state = useTreeListState(rows);
  const { inserting, enterInsert, leaveInsert } = state;

  const multi = props.selectedIds !== undefined;
  const isSelected = (id: string) =>
    props.selectedIds ? props.selectedIds.has(id) : props.selectedId === id;
  /**
   * Why a row cannot be taken, or null when it can. The row's own reason wins:
   * `unavailable` gives one phrase to a set of rows, which cannot say that
   * this moment is blocked because the card has not appeared and the next
   * because it has already ended. Both forms come from the caller and land in
   * the same dimming below — the picker never decides that something is
   * unavailable, and never supplies the words for it.
   */
  const blockedReason = (row: PickerRow) =>
    row.unavailable ?? (unavailable?.ids.has(row.id) ? unavailable.reason : null);
  const choose = (id: string) =>
    props.onToggle ? props.onToggle(id) : props.onPick(id);

  /**
   * 打开之前焦点在哪（在渲染时读：搜索框的 `autoFocus` 在 effect 之前就把焦点拿走了）。关掉时焦点要是掉到了 `<body>`（在框里的那一格随框
   * 一起没了），还给它——浮窗里点「移到…」之前光标在正文里，选完还在那儿；键盘从「···」一路走进来的，回到那颗「···」上。选完之后调用方
   * 自己把焦点放到了别处（`onPick` 里），不抢。
   */
  const opener = useRef<Element | null>(document.activeElement);
  useEffect(
    () => () => {
      const back = opener.current;
      const now = document.activeElement;
      if (now !== null && now !== document.body) return;
      if (back instanceof HTMLElement && back !== document.body && back.isConnected) back.focus({ preventScroll: true });
    },
    [],
  );

  const listRef = useRef<HTMLDivElement>(null);
  /**
   * ↑ ↓ 在行之间走（单子「移到…」：键盘要走得完整条）：搜索框里 ↓ 到第一行，第一行上 ↑ 回搜索框。走的是画出来的、点得动的那几行（组头
   * 也算——回车折 / 展）；灰掉的（不能选）跳过。回车 / 空格就是那颗按钮自己的点。**只滚列表那一格**：`focus()` 自己滚会顺着祖先一路滚
   * （框是 `overflow-hidden` 的，推走了推不回来——见 `TreeList` 里 `scrollIntoView` 那一段），所以 `preventScroll`，列表自己算。
   */
  const onArrow = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (event.nativeEvent.isComposing) return;
    const list = listRef.current;
    if (list === null) return;
    const rows = [...list.querySelectorAll<HTMLButtonElement>("button[data-row-id]:not(:disabled)")];
    const at = document.activeElement;
    const after = (row: Element) =>
      at === null || !event.currentTarget.contains(at) ? true : (at.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const next = event.key === "ArrowDown" ? rows.find(after) : rows.filter((row) => !after(row) && row !== at).at(-1);
    if (next === undefined) {
      if (event.key !== "ArrowUp" || !list.contains(at)) return;
      // 第一行上再 ↑：回搜索框。
      const search = event.currentTarget.querySelector<HTMLInputElement>("input");
      if (search === null) return;
      event.preventDefault();
      search.focus({ preventScroll: true });
      return;
    }
    event.preventDefault();
    next.focus({ preventScroll: true });
    const row = next.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (row.top < box.top) list.scrollTop -= box.top - row.top;
    else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Staged, so that abandoning a half-typed moment does not also throw away
      // the selection the author came here to make.
      if (inserting) leaveInsert();
      else onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, inserting]);

  return (
    <div
      className={`absolute inset-0 ${LAYER.confirm} grid place-items-start bg-(color:--c-172c2a)/35 pt-20 backdrop-blur-[2px]`}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label={title}
        className="mx-auto flex max-h-[70vh] w-[520px] flex-col overflow-hidden rounded-2xl border border-white/40 bg-(color:--c-fffdf9) shadow-2xl"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onArrow}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-(color:--c-e1d8ce) px-5 py-3">
          <div className="text-[14px] font-medium text-(color:--c-4c443c)">{title}</div>
          <div className="flex shrink-0 items-center gap-1.5">
            {insert && (
              <button
                type="button"
                aria-label={inserting ? "退出插入模式" : "插入时间点"}
                aria-pressed={inserting}
                onClick={() => {
                  if (inserting) return leaveInsert();
                  /*
                    **树里一行都没有时，按一下就建第一个**（作者 09-30 用标注工具点的：时间轴全空时点它「没反应」）。

                    从前这一下只是进插入模式，而空树里能指的缝只有「在最前面插入时间点」那一条——它平时是透明的（悬停才显出
                    ＋ 和那根线），列表那一格又写着「没有符合的条目。」：作者按下去，屏幕上只有这颗按钮自己变了色。空树里
                    本来就只有这一个去处（最外层、最前面），不必让作者再去找那条缝。

                    名字用草稿框里那三个字（`draftPlaceholder`，两处都是「新时间点」，也是 `insertTimeNode` 的默认名）；建完怎么
                    选中照旧归 `onInsert`：单选那一种当场选上、关窗，多选那一种勾上、窗口留着。有一行（哪怕只是一个文件夹）
                    就照旧进插入模式——那时缝不止一条，往哪儿放得作者指。
                  */
                  if (rows.length === 0) {
                    insert.onInsert({ parentId: null, position: 0 }, insert.draftPlaceholder);
                    return;
                  }
                  enterInsert();
                }}
                className={`rounded-md px-2 py-1 text-[13px] leading-4 transition ${
                  inserting
                    ? "bg-(color:--c-b87819) text-white"
                    : "bg-(color:--c-f0ece6) text-(color:--c-9e9388) hover:text-(color:--c-5a5149)"
                }`}
              >
                ＋
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-(color:--c-f0ece6) px-2 py-1 text-[12px] text-(color:--c-9e9388) hover:text-(color:--c-5a5149)"
            >
              Esc
            </button>
          </div>
        </div>

        <TreeList
          state={state}
          searchLabel={`${title}搜索`}
          placeholder={placeholder}
          autoFocus
          leading={leading}
          multi={multi}
          isSelected={isSelected}
          blockedReason={blockedReason}
          onChoose={(id) => choose(id)}
          scrollRef={listRef}
          empty={rows.length === 0 ? empty : undefined}
          insert={insert}
        />

        {footer && (
          <div className="shrink-0 border-t border-(color:--c-eee5da) px-3 py-2">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
