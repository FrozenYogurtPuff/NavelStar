import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { InsertTarget, PickerRow } from "../pickers";
import { Caret, Glyph } from "../ui";
import { imeComposing } from "../ime";

/**
 * 选择器的**列表体**：搜索框、折叠、按标签过滤并保留祖先、一行行画出来（设计 `docs/float-cards-design.md` §3）。从 `TreePicker`
 * 里原样拆出来——那边剩下的是模态外壳（遮罩、框、标题栏、Esc），这边能内联进别处（浮窗侧栏的目录）。**行为一个字没改**：
 * `TreePicker` 的测试原样过。
 *
 * 状态住在 `useTreeListState` 里、由用它的那一层持有：模态外壳标题栏上那颗「＋」要进出插入模式、进去时清掉搜索词，Esc 要分两步
 * 退——这几件事都在外壳上，可它们改的是列表体的状态。
 */

export type TreeListState = {
  query: string;
  setQuery: (query: string) => void;
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
  /** 摊开 / 折起这几行（已经是那样的不动）。浮窗侧栏用：文件夹默认折着、摊开到当前那张笔记、拖着悬停摊开。 */
  expand: (ids: Iterable<string>) => void;
  collapse: (ids: Iterable<string>) => void;
  /** 画出来的那几行：没在搜时按折叠切掉；在搜时是命中的行连同它们的祖先。 */
  visible: PickerRow[];
  inserting: boolean;
  enterInsert: () => void;
  leaveInsert: () => void;
  /** Which gap the draft row is sitting in, by index into `visible`. */
  draftAt: number | null;
  setDraftAt: (index: number | null) => void;
  draftTitle: string;
  setDraftTitle: (title: string) => void;
};

/** 这一行是不是搜到了：名字里有这个词，或者它带着的别名（`keywords`）里有。 */
function matches(row: PickerRow, text: string): boolean {
  return row.label.includes(text) || (row.keywords?.some((word) => word.includes(text)) ?? false);
}

export function useTreeListState(
  rows: PickerRow[],
  options: { initiallyCollapsed?: () => Iterable<string> } = {},
): TreeListState {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(options.initiallyCollapsed?.() ?? []));
  const [draftAt, setDraftAt] = useState<number | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [inserting, setInserting] = useState(false);

  const leaveInsert = () => {
    setInserting(false);
    setDraftAt(null);
    setDraftTitle("");
  };

  const enterInsert = () => {
    // A filtered list is not the tree: two rows next to each
    // other on screen can have anything between them, so the gap
    // between them cannot be pointed at honestly.
    setQuery("");
    setInserting(true);
  };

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
      if (!matches(row, text)) return;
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

  const reshape = (ids: Iterable<string>, fold: boolean) => {
    const wanted = [...ids];
    setCollapsed((current) => {
      if (wanted.every((id) => current.has(id) === fold)) return current;
      const next = new Set(current);
      for (const id of wanted) {
        if (fold) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  return {
    query,
    setQuery,
    collapsed,
    toggle,
    expand: (ids) => reshape(ids, false),
    collapse: (ids) => reshape(ids, true),
    visible,
    inserting,
    enterInsert,
    leaveInsert,
    draftAt,
    setDraftAt,
    draftTitle,
    setDraftTitle,
  };
}

export type TreeListProps = {
  state: TreeListState;
  /** 搜索框的读屏名。模态选择器是「<标题>搜索」。 */
  searchLabel: string;
  placeholder: string;
  /** 模态选择器一打开光标就在搜索框里；内联的（浮窗侧栏）不抢——作者正在正文里打字。 */
  autoFocus?: boolean;
  /** 搜索框和列表之间那一格（模态选择器的 `leading`；侧栏放类型筛选）。 */
  leading?: ReactNode;
  /** 列表滚动区里、最后一行下面（侧栏放「正文命中」那一段）。 */
  after?: ReactNode;
  /** 侧栏那一版：留白小一圈、字小一号，放得进 200px。不给就是模态选择器原来的样子。 */
  compact?: boolean;
  multi: boolean;
  isSelected: (id: string) => boolean;
  blockedReason: (row: PickerRow) => string | null;
  /** 点一行。事件一起交出去：浮窗侧栏按 ⌘ / Ctrl 分「本页打开」和「后台新标签页」。 */
  onChoose: (id: string, event: ReactMouseEvent) => void;
  /** 中键点一行（`auxclick`）。只有侧栏给。 */
  onAuxChoose?: (id: string, event: ReactMouseEvent) => void;
  /**
   * 一行右边挂的东西（浮窗侧栏：「笔记」那一组组头上那颗「＋ 新建」，文件夹行悬停出来的「＋」「···」，笔记行悬停出来的「···」）。给了、且
   * 对这一行交回东西时，把它摆在那一行右边（那一行本身是一整颗按钮，里面不能再套按钮）：组头 / 抬头 / 文件夹那一行外面包一层；能选的那一行
   * 本来就包着一层（折叠记号 + 按钮），摆进那一层。两种都挂 `group/row`，悬停才出来的按钮认它。不给、或交回 `null`，那一行和原来一个
   * 字节不变（模态选择器都不给）。
   */
  rowAction?: (row: PickerRow) => ReactNode;
  /**
   * 这一行整个换成别的（浮窗侧栏：文件夹正在改名，那一行换成一格输入框——组头 / 文件夹那一行本身是一整颗按钮，按钮里放不了输入框）。
   * `paddingLeft` 是这一行照常画时左边缩进多少（按层级、按紧凑与否算好的），换上来的那一行照它缩，和上下行对得齐。交回 `null` 就照常画。
   * 不给就一行都不换（模态选择器都不给）。
   */
  replaceRow?: (row: PickerRow, paddingLeft: number) => ReactNode | null;
  /**
   * 拖动时这一行什么样（浮窗侧栏：拖笔记 / 文件夹整理）。`target`：松手就放进这里——那一行亮一圈（`data-drop-target`）；`source`：正被
   * 拖着的那一行——变淡（`data-drag-source`）。`null` 照常。不给就没有这回事（模态选择器都不给），DOM 一个字节不变。
   */
  dragMark?: (row: PickerRow) => "target" | "source" | null;
  /**
   * live 正画着的这一行什么样（浮窗侧栏：AI 提议的笔记 / 笔记文件夹那几类，G 单）：底色 / 描边（`className`）、名字换成逐字 diff（`label`，
   * 文件夹改名）、行尾那句短话（`tag`：「提议新增」「挪到这里」「要删掉」「挪走」「改动」），外加 `data-live-row`。交回 `null` 照常画；不给就
   * 没有这回事（模态选择器都不给），DOM 一个字节不变。
   */
  liveLook?: (row: PickerRow) => TreeLiveLook | null;
  /** 滚动的那一格交出去（浮窗侧栏：拖到边上自己滚、改名那一行滚进视野——都只滚这一格）。不给就只在里面自己用。 */
  scrollRef?: RefObject<HTMLDivElement | null>;
  /**
   * 清单那一格最矮多高（px）。浮窗侧栏给：窗口矮的时候（缺省大小的浮窗卡片区只有 90px），搜索框、筛选那几排小签都是不缩的，清单从前被
   * 挤成 0 高、一张卡都点不到（C3 浮窗那一单量到的）。给了最矮高度，装不下时外面那一层（侧栏整列）自己滚。不给 = 和原来一样可以缩到 0
   * （模态选择器都不给，框是定高的，用不着）。
   */
  minListHeight?: number;
  /**
   * 列表里**本来就一行都没有**时那一句（不是搜没了：搜没了照旧「没有符合的条目。」，由调用方判，`TreePicker` 只在行是空的时候往下传）。
   * 「添加内置技能」「添加外部技能」那两把：读回来之前「正在读技能…」、没读到时说为什么、一项能带的都没有时说为什么。不给就是「没有符合的条目。」。
   */
  empty?: string;
  insert?: {
    onInsert: (target: InsertTarget, title: string) => void;
    /** Shown in the empty draft field, e.g. 「新时间点」. */
    draftPlaceholder: string;
  };
};

/** `TreeList` 的 `liveLook` 交回的那一份。 */
export type TreeLiveLook = {
  /** `added`（新添 / 挪来的绿影那一行）、`removed`（要删 / 挪走的红影）、`changed`（原地改了）。挂在 `data-live-row` 上。 */
  readonly of: "added" | "removed" | "changed";
  readonly className: string;
  readonly label?: ReactNode;
  readonly tag?: string;
  /** 本轮已经走过的那几处（浅的那一层）：挂 `data-live-faint`。 */
  readonly faint: boolean;
};

/**
 * 搜索框 + （`leading`）+ 滚动的那一列。**交回一个 Fragment**：模态外壳把它直接摆进框里，框的孩子和拆开之前一模一样（标题栏、
 * 搜索栏、`leading`、列表、页脚）。
 */
export function TreeList({
  state,
  searchLabel,
  placeholder,
  autoFocus = false,
  leading,
  after,
  compact = false,
  multi,
  isSelected,
  blockedReason,
  onChoose,
  onAuxChoose,
  rowAction,
  replaceRow,
  dragMark,
  liveLook,
  scrollRef,
  minListHeight,
  empty,
  insert,
}: TreeListProps) {
  const { query, setQuery, collapsed, toggle, visible, inserting, leaveInsert, draftAt, setDraftAt, draftTitle, setDraftTitle } =
    state;
  const selectedRef = useRef<HTMLButtonElement>(null);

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
  const ownListRef = useRef<HTMLDivElement>(null);
  const listRef = scrollRef ?? ownListRef;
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

  // The row that scrolls itself into view on open. In multi-select the answer
  // is a set, so the first taken row stands for all of them.
  const anchorId = visible.find((row) => row.selectable && isSelected(row.id))?.id;

  const nowMark = (row: PickerRow) =>
    row.now ? (
      <span className="shrink-0 text-[12px] text-(color:--c-9a5a00)">← 此刻</span>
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
          className="flex items-center gap-2 rounded-lg bg-(color:--c-fff4dc) py-1.5 pr-3 ring-1 ring-(color:--c-e0c58a)"
        >
          <input
            autoFocus
            aria-label="新时间点名称"
            value={draftTitle}
            placeholder={insert.draftPlaceholder}
            onChange={(event) => setDraftTitle(event.target.value)}
            onKeyDown={(event) => {
              // 输入法选字时的回车 / Esc 是给输入法的，不是给这个框的（`ime.ts`）。
              if (imeComposing(event)) return;
              if (event.key === "Enter") commitDraft(at.target);
            }}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-(color:--c-3f3934) outline-none"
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
                ? "cursor-default text-(color:--c-d3cabf)"
                : "text-(color:--c-5d7f3a) hover:bg-white"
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
        className="group flex h-5 w-full items-center gap-1.5 rounded pr-3 transition hover:bg-(color:--c-fff8e8)"
      >
        <span
          aria-hidden="true"
          className="grid h-4 w-4 shrink-0 place-items-center rounded-full border border-(color:--c-c69745) bg-white text-[11px] leading-none text-(color:--c-9a5a00) opacity-0 transition group-hover:opacity-100"
        >
          ＋
        </span>
        <span className="h-px flex-1 rounded bg-transparent transition group-hover:bg-(color:--c-c69745)" />
      </button>
    );
  };

  // 侧栏那一版缩一圈：缩进 12、行高小一档、字 13 / 12。模态那一版的类名一个字不动。
  const indent = compact ? 12 : 16;
  const pad = compact ? 4 : 8;

  /**
   * 两段之间那条淡分割线（`PickerRow.division`）画在哪几行上面：**画出来的**相邻两个第 0 层行分属两段，画在后一个上面。按 `visible`
   * 算，不按全部的行——筛选、搜索把一段整个拿掉了，就没有「相邻的两段」，也就没有线（不留一条孤零零的线）。谁都不带 `division`
   * （模态选择器）就一条都没有。
   */
  const dividedAbove = new Set<string>();
  let lastTop: PickerRow | null = null;
  for (const row of visible) {
    if (row.depth !== 0) continue;
    if (lastTop !== null && lastTop.division !== row.division) dividedAbove.add(row.id);
    lastTop = row;
  }
  // 和侧栏里已有的分隔线（搜索框、筛选那一格底下）同一种浅色。
  const divider = (row: PickerRow) =>
    dividedAbove.has(row.id) ? (
      <div role="separator" data-row-divider={row.id} className="mx-1 my-1 border-t border-(color:--c-eee5da)" />
    ) : null;

  return (
    <>
      <div
        className={
          compact
            ? "flex shrink-0 items-center gap-1.5 border-b border-(color:--c-eee5da) px-2 py-1.5"
            : "flex shrink-0 items-center gap-2 border-b border-(color:--c-eee5da) px-5 py-2.5"
        }
      >
        <Glyph name="search" className="text-(color:--c-a0958a)" />
        <input
          autoFocus={autoFocus}
          aria-label={searchLabel}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (inserting) leaveInsert();
          }}
          placeholder={placeholder}
          className={`min-w-0 flex-1 bg-transparent ${compact ? "text-[13px]" : "text-[14px]"} text-(color:--c-3f3934) outline-none`}
        />
      </div>

      {leading}

      <div
        ref={listRef}
        style={minListHeight === undefined ? undefined : { minHeight: minListHeight }}
        className={compact ? "min-h-0 flex-1 overflow-y-auto px-1 py-1" : "min-h-0 flex-1 overflow-y-auto px-2 py-2"}
      >
        {visible.length === 0 && (
          <p className="px-3 py-8 text-center text-[13px] leading-5 text-(color:--c-a0958a)">
            {empty ?? "没有符合的条目。"}
          </p>
        )}

        {visible.map((row, index) => {
          const open = !collapsed.has(row.id);
          const selected = isSelected(row.id);
          const replaced = replaceRow?.(row, row.depth * indent + pad) ?? null;
          if (replaced !== null) {
            return (
              <Fragment key={row.id}>
                {divider(row)}
                {gap(index)}
                {replaced}
              </Fragment>
            );
          }
          const mark = dragMark?.(row) ?? null;
          const look = liveLook?.(row) ?? null;
          /** 行尾那句短话（live）。 */
          const lookTag =
            look?.tag === undefined ? null : (
              <span data-live-tag="" className="shrink-0 rounded bg-white/70 px-1 text-[11px] text-(color:--c-6f655c)">
                {look.tag}
              </span>
            );
          if (!row.selectable) {
            // 拖着悬停在上面时亮的那一圈要盖得过悬停底色：亮着就不挂 `hover:` 那一格（它的选择器更具体，挂着就是它赢）。
            const hover = mark === "target" ? "bg-(color:--c-fbecc8) ring-1 ring-(color:--c-d9a94f)" : "hover:bg-(color:--c-f5f1eb)";
            const fade = mark === "source" ? " opacity-45" : "";
            const header = row.folder ? (
              // 文件夹（笔记文件夹）：作者自己建的一样东西，画成带文件夹记号的普通一行，不是灰字抬头。没东西折的也留出折叠记号那一格，
              // 同一层的名字对得齐。
              <button
                type="button"
                data-row-id={row.id}
                data-row-folder=""
                data-drop-target={mark === "target" ? "" : undefined}
                data-drag-source={mark === "source" ? "" : undefined}
                data-live-row={look?.of}
                data-live-faint={look?.faint === true ? "" : undefined}
                onClick={() => row.expandable && toggle(row.id)}
                style={{ paddingLeft: row.depth * indent + pad }}
                className={`flex w-full min-w-0 items-center gap-1.5 rounded-lg ${compact ? "py-1 text-[13px]" : "py-1.5 text-[14px]"} pr-3 text-left text-(color:--c-4f4842) ${hover}${fade}${look === null ? "" : ` ${look.className}`}`}
              >
                {row.expandable ? (
                  <Caret open={open} className="text-(color:--c-a79b8d)" />
                ) : (
                  <span aria-hidden="true" className="w-3.5 shrink-0" />
                )}
                <Glyph name="folder" className="shrink-0 text-[13px] text-(color:--c-a0958a)" />
                <span className="min-w-0 flex-1 truncate">{look?.label ?? row.label}</span>
                {lookTag}
              </button>
            ) : (
              <button
                type="button"
                data-row-id={row.id}
                data-drop-target={mark === "target" ? "" : undefined}
                data-drag-source={mark === "source" ? "" : undefined}
                onClick={() => row.expandable && toggle(row.id)}
                style={{ paddingLeft: row.depth * indent + pad }}
                className={`flex w-full items-center gap-1.5 rounded-lg ${compact ? "py-1 text-[12px]" : "py-1.5 text-[13px]"} pr-3 text-left font-semibold text-(color:--c-8b8177) ${hover}${fade}`}
              >
                {row.expandable && (
                  <Caret open={open} className="text-(color:--c-a79b8d)" />
                )}
                <span className="min-w-0 flex-1 truncate">{row.label}</span>
                {nowMark(row)}
                <span className="shrink-0 text-[12px] font-normal text-(color:--c-b0a498)">
                  {row.hint}
                </span>
              </button>
            );
            const action = rowAction?.(row) ?? null;
            return (
              <Fragment key={row.id}>
                {divider(row)}
                {gap(index)}
                {action === null ? (
                  header
                ) : (
                  // `group/row`：文件夹那一行悬停才出来的那几颗按钮认这一格的悬停。
                  <div data-row-header-with-action={row.id} className="group/row flex min-w-0 items-center gap-0.5">
                    {header}
                    {action}
                  </div>
                )}
              </Fragment>
            );
          }
          const reason = blockedReason(row);
          const blocked = reason !== null;
          const action = rowAction?.(row) ?? null;
          return (
            <Fragment key={row.id}>
              {divider(row)}
              {gap(index)}
              <div
                data-row-with-action={action === null ? undefined : row.id}
                className={action === null ? "flex items-center" : "group/row flex min-w-0 items-center gap-0.5"}
              >
                {row.expandable ? (
                  <button
                    type="button"
                    aria-label={`展开 ${row.label}`}
                    onClick={() => toggle(row.id)}
                    style={{ marginLeft: row.depth * indent + pad }}
                    className="text-(color:--c-a79b8d) hover:text-(color:--c-3f3730)"
                  >
                    <Caret open={open} />
                  </button>
                ) : (
                  <span style={{ marginLeft: row.depth * indent + pad }} />
                )}
                <button
                  ref={row.id === anchorId ? selectedRef : undefined}
                  type="button"
                  data-row-id={row.id}
                  data-drag-source={mark === "source" ? "" : undefined}
                  data-live-row={look?.of}
                  data-live-faint={look?.faint === true ? "" : undefined}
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
                  onClick={(event) => onChoose(row.id, event)}
                  onAuxClick={onAuxChoose === undefined ? undefined : (event) => onAuxChoose(row.id, event)}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg ${compact ? "py-1" : "py-1.5"} pl-1.5 pr-3 text-left transition ${
                    selected
                      ? "bg-(color:--c-fff4dc) ring-1 ring-(color:--c-e0c58a)"
                      : blocked
                        ? ""
                        : "hover:bg-(color:--c-f5f1eb)"
                  } ${
                    // Faded rather than merely inert: without it the only sign
                    // the mode is on is the ＋ turning gold, and the gaps
                    // themselves stay invisible until one is hovered.
                    inserting ? "opacity-55" : ""
                  } ${blocked ? "cursor-not-allowed opacity-45" : ""}${mark === "source" ? " opacity-45" : ""}${look === null ? "" : ` ${look.className}`}`}
                >
                  {row.updated !== undefined && (
                    <span
                      aria-hidden="true"
                      className={`h-2.5 w-2.5 shrink-0 rounded-full border ${
                        row.updated
                          ? "border-(color:--c-8b5716) bg-(color:--c-b87819)"
                          : "border-(color:--c-c2b6a9) bg-transparent"
                      }`}
                    />
                  )}
                  {row.description === undefined ? (
                    <span
                      className={`min-w-0 flex-1 truncate ${compact ? "text-[13px]" : "text-[14px]"} ${
                        selected ? "font-medium text-(color:--c-8b5716)" : "text-(color:--c-4f4842)"
                      }`}
                    >
                      {look?.label ?? row.label}
                    </span>
                  ) : (
                    // 名字一行（放不下收省略号，同上），说明折在下面、整段都在（`PickerRow.description`：「添加内置技能」「添加外部技能」那两把）。
                    <span className="min-w-0 flex-1">
                      <span
                        className={`block truncate ${compact ? "text-[13px]" : "text-[14px]"} ${
                          selected ? "font-medium text-(color:--c-8b5716)" : "text-(color:--c-4f4842)"
                        }`}
                      >
                        {row.label}
                      </span>
                      <span data-row-description="" className="block text-[12px] leading-[18px] text-(color:--c-a0958a)">
                        {row.description}
                      </span>
                    </span>
                  )}
                  {nowMark(row)}
                  {lookTag}
                  {multi && selected && (
                    <span className="shrink-0 text-[12px] text-(color:--c-8b5716)">
                      ✓ 已选
                    </span>
                  )}
                  {blocked && (
                    <span
                      aria-hidden="true"
                      className="shrink-0 text-[12px] text-(color:--c-a99e92)"
                    >
                      {reason}
                    </span>
                  )}
                  <span className="shrink-0 text-[12px] text-(color:--c-b0a498)">
                    {row.hint}
                  </span>
                </button>
                {action}
              </div>
            </Fragment>
          );
        })}

        {gap(visible.length)}
        {after}
      </div>
    </>
  );
}
