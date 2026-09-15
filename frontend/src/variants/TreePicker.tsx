import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { InsertTarget, PickerRow } from "../pickers";
import { Caret, Glyph } from "../ui";

/**
 * One modal for every structure picker. They differ only in where the tree
 * comes from, which rows may be chosen, and what sits at the end of a row —
 * search, folding, ancestor retention and dismissal are shared.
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
  const { title, rows, onClose, placeholder, leading, footer, insert, unavailable } =
    props;
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  /** Which gap the draft row is sitting in, by index into `visible`. */
  const [draftAt, setDraftAt] = useState<number | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [inserting, setInserting] = useState(false);
  const selectedRef = useRef<HTMLButtonElement>(null);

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

  const leaveInsert = () => {
    setInserting(false);
    setDraftAt(null);
    setDraftTitle("");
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

  /**
   * 打开时把已选中那一行滚到列表中间。**只滚 `listRef` 那一个容器，`scrollTop` 自己
   * 算。**
   *
   * ~~`selectedRef.current.scrollIntoView({ block: "center" })`~~ 是从前的写法，它是
   * 作者 2026-09-09 实测报的那个「整个页面会向上错误推动……无法还原」的一支：
   * `scrollIntoView` 按规范滚的不是「那一个」容器，是目标**每一个**可滚的祖先，
   * `overflow: hidden` 的也在内。这个对话框是浮在页面上的一层（`absolute inset-0`
   * 的遮罩 + `overflow-hidden` 的框），底下压着 `App.tsx` 最外面那层
   * `relative h-full overflow-hidden`，实测 `scrollHeight 1645 / clientHeight 1002`
   * ——真的能滚 643px，**但它没有滚动条**。浏览器实测：一打开选择器，那一层就被推走
   * 189.5px，**关掉对话框之后它还停在那儿**，作者推不回去。（B6 起那一层是
   * `overflow-clip`，不再能被推走；对话框自己那个 `overflow-hidden` 的框还在，所以这里照旧
   * 只滚列表。）
   *
   * 要滚的那一个是列表本身，**不是这个对话框的框**：框上是 `overflow-hidden`，能滚
   * 但没有滚动条，滚它等于把标题栏和搜索框推出视野而且推不回来。
   */
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = selectedRef.current;
    const list = listRef.current;
    // jsdom 没有排版，`getBoundingClientRect` 全是 0、`scrollTop` 恒为 0；这一句在
    // 那儿写下去的永远是 0，测试只能钉「写的是这一个容器」，钉不了「滚到了哪」。
    if (row === null || list === null) return;
    const rect = row.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    const top = rect.top - listRect.top + list.scrollTop;
    list.scrollTop = Math.max(0, top - (listRect.height - rect.height) / 2);
  }, []);

  const text = query.trim();

  const visible = useMemo(() => {
    if (text === "") {
      // Folding only applies when nothing is being searched for; otherwise a
      // hit could sit inside a collapsed branch and never be seen.
      const out: PickerRow[] = [];
      let hideDeeperThan: number | null = null;
      rows.forEach((row) => {
        if (hideDeeperThan !== null) {
          if (row.depth > hideDeeperThan) return;
          hideDeeperThan = null;
        }
        out.push(row);
        if (collapsed.has(row.id)) hideDeeperThan = row.depth;
      });
      return out;
    }

    const kept = new Set<string>();
    rows.forEach((row, index) => {
      if (!row.label.includes(text)) return;
      kept.add(row.id);
      // An ancestor is the nearest earlier row at each shallower depth. Keeping
      // them is what tells the author *where* a hit lives; without it the tree
      // falls apart into orphan rows.
      let wanted = row.depth - 1;
      for (let back = index - 1; back >= 0 && wanted >= 0; back -= 1) {
        if (rows[back].depth === wanted) {
          kept.add(rows[back].id);
          wanted -= 1;
        }
      }
    });
    return rows.filter((row) => kept.has(row.id));
  }, [rows, text, collapsed]);

  const toggle = (id: string) => {
    // The draft is held by gap index, and folding *above* it renumbers the
    // gaps under it — keeping the draft would then silently move a moment to a
    // slot the author never pointed at. Folding below it changes no index, so
    // this drops more than it strictly must. That is the trade wanted: the two
    // mistakes are a retyped name against a moment quietly filed in the wrong
    // place, and folding is how a target gets found in the first place, which
    // happens before the aiming rather than during it.
    setDraftAt(null);
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // The row that scrolls itself into view on open. In multi-select the answer
  // is a set, so the first taken row stands for all of them.
  const anchorId = visible.find((row) => row.selectable && isSelected(row.id))?.id;

  const nowMark = (row: PickerRow) =>
    row.now ? (
      <span className="shrink-0 text-[12px] text-[#9a5a00]">← 此刻</span>
    ) : null;

  /**
   * What the space above `visible[index]` stands for. The row above decides:
   * an open stretch takes the new moment inside it, at the front — that is
   * where the gap is drawn, between the header and its first child, and any
   * other answer would make the pin point at a lie. Anything else means
   * 「right after this one, alongside it」. A folded stretch counts as anything
   * else, because the gap under it sits below everything it holds.
   *
   * Where the list steps back out, that resolves to the innermost slot. See
   * `InsertTarget`: the shallower readings put the moment at the same place in
   * story order and only differ in which folder holds it.
   */
  const gapAt = (index: number) => {
    if (index === 0) {
      // An empty tree still gets this one, which is how the first moment of a
      // work ever gets made.
      if (visible.length > 0 && !visible[0].place) return null;
      return {
        depth: 0,
        label: "在最前面插入时间点",
        target: { parentId: null, position: 0 } satisfies InsertTarget,
      };
    }
    const above = visible[index - 1];
    if (!above.place) return null;
    return !above.selectable && !collapsed.has(above.id)
      ? {
          depth: above.depth + 1,
          label: `在「${above.label}」开头插入时间点`,
          target: { parentId: above.id, position: 0 } satisfies InsertTarget,
        }
      : {
          depth: above.depth,
          label: `在「${above.label}」之后插入时间点`,
          target: {
            parentId: above.place.parentId,
            position: above.place.position + 1,
          } satisfies InsertTarget,
        };
  };

  const commitDraft = (target: InsertTarget) => {
    const title = draftTitle.trim();
    if (title === "" || !insert) return;
    insert.onInsert(target, title);
    leaveInsert();
  };

  const gap = (index: number) => {
    if (!insert || !inserting) return null;
    const at = gapAt(index);
    if (!at) return null;

    if (draftAt === index) {
      return (
        <div
          style={{ paddingLeft: at.depth * 16 + 8 }}
          className="flex items-center gap-2 rounded-lg bg-[#fff4dc] py-1.5 pr-3 ring-1 ring-[#e0c58a]"
        >
          <input
            autoFocus
            aria-label="新时间点名称"
            value={draftTitle}
            placeholder={insert.draftPlaceholder}
            onChange={(event) => setDraftTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") commitDraft(at.target);
            }}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-[#3f3934] outline-none"
          />
          {/* Where every other row keeps its hint — the author's eye is
              already trained on that column. */}
          <button
            type="button"
            aria-label="确认创建"
            disabled={draftTitle.trim() === ""}
            onClick={() => commitDraft(at.target)}
            className={`shrink-0 rounded-md px-1.5 py-0.5 text-[13px] transition ${
              draftTitle.trim() === ""
                ? "cursor-default text-[#d3cabf]"
                : "text-[#5d7f3a] hover:bg-white"
            }`}
          >
            <Glyph name="check" />
          </button>
        </div>
      );
    }

    return (
      <button
        type="button"
        aria-label={at.label}
        onClick={() => {
          setDraftAt(index);
          setDraftTitle("");
        }}
        style={{ paddingLeft: at.depth * 16 + 8 }}
        // A 20px band rather than a hairline: the target is the space between
        // two rows, and a target you have to aim at is the reason the button
        // this replaces went unused.
        className="group flex h-5 w-full items-center gap-1.5 rounded pr-3 transition hover:bg-[#fff8e8]"
      >
        <span
          aria-hidden="true"
          className="grid h-4 w-4 shrink-0 place-items-center rounded-full border border-[#c69745] bg-white text-[11px] leading-none text-[#9a5a00] opacity-0 transition group-hover:opacity-100"
        >
          ＋
        </span>
        <span className="h-px flex-1 rounded bg-transparent transition group-hover:bg-[#c69745]" />
      </button>
    );
  };

  return (
    <div
      className="absolute inset-0 z-50 grid place-items-start bg-[#172c2a]/35 pt-20 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label={title}
        className="mx-auto flex max-h-[70vh] w-[520px] flex-col overflow-hidden rounded-2xl border border-white/40 bg-[#fffdf9] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[#e1d8ce] px-5 py-3">
          <div className="text-[14px] font-medium text-[#4c443c]">{title}</div>
          <div className="flex shrink-0 items-center gap-1.5">
            {insert && (
              <button
                type="button"
                aria-label={inserting ? "退出插入模式" : "插入时间点"}
                aria-pressed={inserting}
                onClick={() => {
                  if (inserting) return leaveInsert();
                  // A filtered list is not the tree: two rows next to each
                  // other on screen can have anything between them, so the gap
                  // between them cannot be pointed at honestly.
                  setQuery("");
                  setInserting(true);
                }}
                className={`rounded-md px-2 py-1 text-[13px] leading-4 transition ${
                  inserting
                    ? "bg-[#b87819] text-white"
                    : "bg-[#f0ece6] text-[#9e9388] hover:text-[#5a5149]"
                }`}
              >
                ＋
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-[#f0ece6] px-2 py-1 text-[12px] text-[#9e9388] hover:text-[#5a5149]"
            >
              Esc
            </button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-b border-[#eee5da] px-5 py-2.5">
          <Glyph name="search" className="text-[#a0958a]" />
          <input
            autoFocus
            aria-label={`${title}搜索`}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (inserting) leaveInsert();
            }}
            placeholder={placeholder}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-[#3f3934] outline-none"
          />
        </div>

        {leading}

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {visible.length === 0 && (
            <p className="px-3 py-8 text-center text-[13px] leading-5 text-[#a0958a]">
              没有符合的条目。
            </p>
          )}

          {visible.map((row, index) => {
            const open = !collapsed.has(row.id);
            const selected = isSelected(row.id);
            if (!row.selectable) {
              return (
                <Fragment key={row.id}>
                  {gap(index)}
                  <button
                    type="button"
                    onClick={() => row.expandable && toggle(row.id)}
                    style={{ paddingLeft: row.depth * 16 + 8 }}
                    className="flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-3 text-left text-[13px] font-semibold text-[#8b8177] hover:bg-[#f5f1eb]"
                  >
                    {row.expandable && (
                      <Caret open={open} className="text-[#a79b8d]" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{row.label}</span>
                    {nowMark(row)}
                    <span className="shrink-0 text-[12px] font-normal text-[#b0a498]">
                      {row.hint}
                    </span>
                  </button>
                </Fragment>
              );
            }
            const reason = blockedReason(row);
            const blocked = reason !== null;
            return (
              <Fragment key={row.id}>
                {gap(index)}
                <div className="flex items-center">
                  {row.expandable ? (
                    <button
                      type="button"
                      aria-label={`展开 ${row.label}`}
                      onClick={() => toggle(row.id)}
                      style={{ marginLeft: row.depth * 16 + 8 }}
                      className="text-[#a79b8d] hover:text-[#3f3730]"
                    >
                      <Caret open={open} />
                    </button>
                  ) : (
                    <span style={{ marginLeft: row.depth * 16 + 8 }} />
                  )}
                  <button
                    ref={row.id === anchorId ? selectedRef : undefined}
                    type="button"
                    role={multi ? "checkbox" : undefined}
                    aria-checked={multi ? selected : undefined}
                    // 更新 rides in the name rather than beside it: the bullet is
                    // the only thing that distinguishes two identical rows, and a
                    // decorative dot cannot be read out or asserted on. The
                    // reason rides there too, for the same reason: `aria-label`
                    // shadows the text inside the button, so a reason left only
                    // on screen would never be heard.
                    aria-label={`选择 ${row.label}${row.updated ? " · 更新" : ""}${
                      reason ? ` · ${reason}` : ""
                    }`}
                    // Inert while a gap is being aimed at: a click that lands an
                    // inch high would otherwise pick a moment and, in the single
                    // shape, close the dialog on the way out.
                    disabled={inserting || blocked}
                    aria-disabled={blocked || undefined}
                    onClick={() => choose(row.id)}
                    className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pl-1.5 pr-3 text-left transition ${
                      selected
                        ? "bg-[#fff4dc] ring-1 ring-[#e0c58a]"
                        : blocked
                          ? ""
                          : "hover:bg-[#f5f1eb]"
                    } ${
                      // Faded rather than merely inert: without it the only sign
                      // the mode is on is the ＋ turning gold, and the gaps
                      // themselves stay invisible until one is hovered.
                      inserting ? "opacity-55" : ""
                    } ${blocked ? "cursor-not-allowed opacity-45" : ""}`}
                  >
                    {row.updated !== undefined && (
                      <span
                        aria-hidden="true"
                        className={`h-2.5 w-2.5 shrink-0 rounded-full border ${
                          row.updated
                            ? "border-[#8b5716] bg-[#b87819]"
                            : "border-[#c2b6a9] bg-transparent"
                        }`}
                      />
                    )}
                    <span
                      className={`min-w-0 flex-1 truncate text-[14px] ${
                        selected ? "font-medium text-[#8b5716]" : "text-[#4f4842]"
                      }`}
                    >
                      {row.label}
                    </span>
                    {nowMark(row)}
                    {multi && selected && (
                      <span className="shrink-0 text-[12px] text-[#8b5716]">
                        ✓ 已选
                      </span>
                    )}
                    {blocked && (
                      <span
                        aria-hidden="true"
                        className="shrink-0 text-[12px] text-[#a99e92]"
                      >
                        {reason}
                      </span>
                    )}
                    <span className="shrink-0 text-[12px] text-[#b0a498]">
                      {row.hint}
                    </span>
                  </button>
                </div>
              </Fragment>
            );
          })}

          {gap(visible.length)}
        </div>

        {footer && (
          <div className="shrink-0 border-t border-[#eee5da] px-3 py-2">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
