import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDataColor } from "../theme/dataColor";
import { useRemembered, useRestorePageScroll } from "../pageMemory";
import { deleteBatchWithUndo, deleteWithUndo } from "../history/deleteUndo";
import { batchDeleteMessage } from "../batchDeleteAsk";
import type { BatchDeletionImpact } from "../api/writes";
import { SelectBar, SelectBox, SelectToggle, useBatchDelete, useListSelection } from "./listSelection";
import { FOLDER_HISTORY, TIME_POINT_HISTORY, requestItemHistory } from "../history/itemHistoryRequest";
import {
  cardChangesAt,
  planNodeNumberLabel,
  planNodesAtTime,
  timeNodeById,
  timeOrder,
  timePointUsage,
  timeTitle,
  type CardChange,
  type TimePointUsage,
} from "../model";
import { timeSubtreeIds } from "../model";
import { timeDeleteConfirmText, timeDeleteImpact } from "../timeDelete";
import { ghostsAfter, liveFieldsOf, liveShadowOf, type LiveFaint, type LiveGhost, type LiveShadow } from "../liveShadow";
import { liveChangedLabel, LiveCharDiff, LiveGhostRow, LiveHit, LiveName, liveMarkClass, liveMarkLabel } from "./liveShadowUi";
import { usePanesSwapped } from "../appearance";
import { useLiveLock, useSession, type Session } from "../session";
import { useTimeMoveGate } from "./TimeMoveHost";
import { openCardAt } from "./openCardAt";
import type { TimeNode, Work } from "../types";
import { swapCellStyle, swapThroughStyle } from "./paneSwap";
import { LeftRail, RAIL_SCROLL_END, useRailInListColumn, useRailInStrip } from "./LeftRail";
import { firstChar, type StripItem, type StripList } from "../tabs/ListStrip";
import { ListAction, ListHead, ListSearch, ListSegments } from "./ListSkeleton";
import { firstLiveMark, useLandOnReveal } from "../landing";
import { PANE_FIT_CLASS } from "./paneFit";
import { SQUEEZE_CLASS, squeezeProps } from "./centerSqueeze";
import { Caret, Glyph, Kicker, Tag, TinyButton } from "../ui";
import { LOCK_FLOAT_RIGHT, LockToggle } from "./LockToggle";
import { NO_TIME_POINTS_YET, TIMELINE_EMPTY_DETAIL } from "./Onboarding";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";

type Filter = "all" | "nodes" | "snapshots" | "unused";

const lineColor = (currentWork: Work, lineId: string) =>
  currentWork.lines.find((line) => line.id === lineId)?.color ?? "#8b8177";

/**
 * A gap between two rows of a flattened tree is ambiguous — it could mean
 * "after this row", "first child of it", or "after its parent". So a drop is
 * always expressed against a row rather than against a gap: beside one (as its
 * sibling, above or below it) or inside a folder.
 *
 * `after` exists so that a moment's row can be a target over its whole height,
 * split at the midpoint. Without it the only place to aim between two moments
 * was the 6px sliver of gap left exposed between them, and everything else was
 * dead: the drag simply sprang back.
 */
type DropTarget =
  | { kind: "before"; id: string }
  | { kind: "after"; id: string }
  | { kind: "into"; id: string }
  | { kind: "end" };

/**
 * Makes the drag ghost exactly the row being dragged.
 *
 * Left to itself the browser decides what to snapshot, and in a dense list it
 * took in several neighbouring rows — the author saw a smear of five rows
 * trailing the pointer. A detached clone is used rather than the live row
 * because the row is about to be dimmed to show it is in flight, and the
 * snapshot must not catch that.
 *
 * The clone is removed on the next tick: the browser only needs it long enough
 * to take the picture, and it must never be visible or focusable.
 */
function pinGhostToRow(event: React.DragEvent) {
  if (typeof event.dataTransfer.setDragImage !== "function") return;
  const row = event.currentTarget;
  const box = row.getBoundingClientRect();
  const ghost = row.cloneNode(true) as HTMLElement;
  ghost.style.position = "fixed";
  ghost.style.top = "-9999px";
  ghost.style.left = "-9999px";
  ghost.style.width = `${box.width}px`;
  ghost.style.opacity = "1";
  ghost.style.backgroundColor = "var(--c-fffdf9)";
  ghost.setAttribute("aria-hidden", "true");
  document.body.appendChild(ghost);
  event.dataTransfer.setDragImage(
    ghost,
    event.clientX - box.left,
    event.clientY - box.top,
  );
  window.setTimeout(() => ghost.remove(), 0);
}

/**
 * Which half of a row the pointer is in. Exported so it can be tested at all:
 * jsdom has no `DragEvent`, so Testing Library falls back to a plain `Event`
 * and drops `clientY` — a component test cannot reach this decision.
 */
export function rowHalf(
  clientY: number,
  top: number,
  height: number,
): "before" | "after" {
  return clientY < top + height / 2 ? "before" : "after";
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "nodes", label: "有节点" },
  { id: "snapshots", label: "有快照" },
  { id: "unused", label: "无引用" },
];

/**
 * 一行绿影，连同排在它后面的那几行绿影（同一轮里接着排的新时间点，单子 fe-tp-chain）。~~只在真行后面问绿影~~：t1 排在待定的 T 后面，
 * 它的「前一个」是 T 那一行绿影、不是哪一行真行，按真行问永远问不到它，链上第二个起就不画（同大纲的 `GhostBranch`，C1 1.2）。
 */
function TimeGhostRun({
  ghost,
  shadow,
  indent,
  depth = 0,
}: {
  ghost: LiveGhost & LiveFaint;
  /** 它那一层的影子：排在它后面的也在这一层。 */
  shadow: LiveShadow;
  indent: string;
  depth?: number;
}) {
  const next = ghost.newId === undefined || depth > 32 ? [] : ghostsAfter(shadow, ghost.newId);
  return (
    <>
      <LiveGhostRow ghost={ghost} indent={indent} />
      {next.map((one, at) => (
        <TimeGhostRun key={`next-${at}`} ghost={one} shadow={shadow} indent={indent} depth={depth + 1} />
      ))}
    </>
  );
}

/**
 * 删一个时间点、连内容删一个文件夹：先问（`timeDeleteConfirmText`，同一把尺 `timeDeleteAccount` 数的；采纳 AI 提的删也是这一个框）、带墓碑删、记一笔
 * （删完底下「撤回删除」/ ⌘Z，单 31 第一步）。详情抬头那一颗和列表那一行的 ×（BATCHDELETE 第 1 步）都走这里，一个框、一条路。回 `true` = 删了。
 * 画着 AI 影子时（`liveLocked`）由调用处先拦：锁着的时候连问都不该问一句。
 */
function askAndDeleteTime(session: Session, work: Work, id: string): boolean {
  const impact = timeDeleteImpact(work, id);
  if (impact === undefined) return false;
  if (!window.confirm(timeDeleteConfirmText(impact))) return false;
  deleteWithUndo(impact.title, (option) => session.deleteTimeNode(id, option) === undefined);
  return true;
}

function matchesFilter(work: Work, node: TimeNode, filter: Filter): boolean {
  if (node.kind === "folder") return true;
  const usage = timePointUsage(work, node.id);
  const referenced = usage.nodes + usage.textRefs + usage.chapters;
  switch (filter) {
    case "nodes":
      return referenced > 0;
    case "snapshots":
      return usage.snapshots > 0;
    case "unused":
      // 「无引用」下面就是「全部删除」：一张卡的登场 / 退场时间也是引用，删了它那一端会被清空；卡在这一刻写的字段值也是（EXP-BATCH4 B1，
      // ~~只带字段值的时刻算没有引用~~：「全部删除」一次清掉一批作者写在那几刻的值）。
      return referenced === 0 && usage.snapshots === 0 && usage.values === 0 && usage.bounds === 0;
    default:
      return true;
  }
}

/**
 * 时间轴清单最窄画多宽（`LeftRail` 的 `floor`）：共用的左栏宽比它窄时，这一页画它，存的数不改。
 *
 * 300 是顶上筛选那一排「全部 / 有节点 / 有快照 / 无引用 ……⟳ 此刻」一行放得下的宽（10-12 真浏览器量的：292 时四颗按钮里的字各折成两行，
 * 296 一行放下；多留 4px 给别的机器上宽一点的字体）。再窄：180 时按钮折成一个字一行、「⟳ 此刻」露出栏外，深一层的行名被右边的
 * 「2节点·3快照·2登场/退场」挤成 0 宽。~~320~~ 是原来写死的宽。
 *
 * ~~300~~ → 220（作者 11-14 批的左侧导航）：「⟳ 此刻」挪到了页名那一行，四颗筛选做成一条分段（`ListSegments`，四段平分、11.5px），三个字一段
 * 约 43、四段加缝加边约 200，220 一行放得下。七页共用的缺省宽是 240，所以平时切到这一页列表栏不跳宽（作者要的「两侧不动」）；作者自己拖到
 * 220 以下，这一页才夹回 220。
 */
const TIMELINE_RAIL_FLOOR = 220;

function TimelineList({
  currentWork,
  collapsed,
  onToggle,
  onReveal,
}: {
  currentWork: Work;
  collapsed: Set<string>;
  onToggle: (id: string) => void;
  /** Opens whatever folders stand between the list's root and this row. */
  onReveal: (id: string) => void;
}) {
  // 这一页只能看（单子 order-fix-readonly-import）：判锁的那几颗按钮灰着、悬停说那一句。
  const elsewhere = useBookElsewhere();
  const session = useSession();
  // 挪时间点那道门（EXP-BATCH3 单 10 · T6）：会让卡的在场区间颠倒的，先问作者。
  const moveGate = useTimeMoveGate();
  // 切走再切回来原样还在（作者 11-15「九页各记各的状态」，`pageMemory.tsx`）：筛选、那一段、收起的文件夹、滚到哪（`data-page-scroll`）。
  const [query, setQuery] = useRemembered("plan-timeline:query", "");
  const [filter, setFilter] = useRemembered<Filter>("plan-timeline:filter", "all");
  useRestorePageScroll("plan-timeline");
  /**
   * The row ⟳此刻 asked for. It cannot scroll in the click handler: the row may
   * still be inside a folded folder or filtered out at that moment, and only
   * after the re-render those two changes cause is there an element to scroll
   * to.
   */
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  /**
   * Which row the pointer is on, by id rather than by CSS `:hover`.
   *
   * A drop reorders the list without the pointer having moved, and the browser
   * then resyncs its idea of what is under the pointer — firing that resync
   * against the rows as they stand *before* React re-renders them. Whatever was
   * at the drop point a moment ago lights up and stays lit. Using `:hover` or
   * `onMouseEnter` makes no difference; both are downstream of that resync.
   *
   * So the highlight is taken only from a move the author actually made: the
   * resync arrives at the very coordinates already on record, and is ignored.
   * Nothing is highlighted between a drop and the next real movement, which is
   * honest — until the pointer moves, the layout under it has changed and we
   * have not been told where it landed.
   */
  const [hovered, setHovered] = useState<string | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const order = timeOrder(currentWork);

  /**
   * 把那一行滚到列表中间。**只滚 `listRef` 那一个容器，`scrollTop` 自己算。**
   *
   * ~~`row.scrollIntoView({ block: "center" })`~~ 是从前的写法，它是作者
   * 2026-09-09 实测报的那个「整个页面会向上错误推动……无法还原」的一支：
   * `scrollIntoView` 按规范滚的不是「那一个」容器，是目标**每一个**可滚的祖先，
   * `overflow: hidden` 的也在内。这一页上压着 `App.tsx` 最外面那层
   * `relative h-full overflow-hidden`，它在时间轴这一页实测 `scrollHeight 1726 /
   * clientHeight 1002`——真的能滚 724px，**但它没有滚动条**。浏览器实测：点一下
   * 「滚动到此刻」，列表滚对了，那一层同时被推走 71.5px，作者没有任何手势能把它推
   * 回去。
   *
   * ~~那一层这一轮不动（它是三页共用的，谁该能滚是另一件事）~~——B6 把它改成了
   * `overflow-clip`，不再能被滚。这里照旧拿到想滚的**那一个**容器自己算，别的祖先一个字节
   * 都不会动：外面那一层滚不动了，不等于这一页上再没有别的 hidden 层。写法照
   * `VolumesWorkbench` 的 `scrollRowIntoPane`。
   */
  const scrollRowIntoList = (row: HTMLElement) => {
    const list = listRef.current;
    // jsdom 没有排版，`getBoundingClientRect` 全是 0、`scrollTop` 恒为 0；这一句在
    // 那儿写下去的永远是 0，测试只能钉「写的是这一个容器」，钉不了「滚到了哪」。
    if (list === null) return;
    const rect = row.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    const top = rect.top - listRect.top + list.scrollTop;
    list.scrollTop = Math.max(0, top - (listRect.height - rect.height) / 2);
  };

  useEffect(() => {
    if (!scrollTo) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-row-id="${scrollTo}"]`,
    );
    if (row) scrollRowIntoList(row);
    setScrollTo(null);
  }, [scrollTo]);

  const trackHover = (event: React.MouseEvent) => {
    const held = pointer.current;
    if (held && held.x === event.clientX && held.y === event.clientY) return;
    pointer.current = { x: event.clientX, y: event.clientY };
    const row = (event.target as HTMLElement).closest?.<HTMLElement>(
      "[data-row-id]",
    );
    setHovered(row?.dataset.rowId ?? null);
  };

  /**
   * 画着影子的时候这一片一个字都写不出去（L6）。
   *
   * **判据只有 `session.liveLocked` 一个**，同创作页那棵树和计划页——不在这里另立一份。
   * 闸放在每一个写入口的处理器里，不是靠外面罩一层 `pointer-events-none`。
   */
  const timelineLocked = session.writeLocked;
  /**
   * 列表那一行的 ×（BATCHDELETE 第 1 步；作者 11-15「统一成× 🔒↗ 吧」：行尾从左到右删除、锁）：时间点是「删除」、文件夹是「连内容删除」（CONTROL 11-21
   * 定：× 在全软件一个意思，解散分组不是删除，留在详情里）。走详情抬头那一颗同一条路（`askAndDeleteTime`）：同一个框、同一套撤回。删掉的那一棵里有正选中的，
   * 选中清空（同详情里删）；删的是别的，选中不动。锁着的（作者的锁）照样能删：锁只管 AI 的提议（`LockToggle.tsx` 头上）。
   */
  const removeRow = (node: TimeNode) => {
    if (timelineLocked) return;
    const picked = session.timeNodeId;
    if (!askAndDeleteTime(session, currentWork, node.id)) return;
    if (picked !== null && timeSubtreeIds(currentWork.timeNodes, node.id).has(picked)) session.setTimeNodeId(null);
  };
  /**
   * 那颗 ×：16px、同设定卡那一行（`WorldSettingRail`）。平时看不见、也点不到（不然盖在引用数那一截上，点那一行会点到它），指到这一行、键盘停上去才出来；
   * 贴着锁的左边（锁 20 宽：没锁时浮在最右、锁着时占流里最后一格；`right-5` 正好挨着，~~`right-[22px]`~~ 中间漏 2px 底下的字），带一层纸色盖住底下的引用数，同锁。画着 AI 影子时不画。
   */
  const removeButton = (node: TimeNode) => {
    if (timelineLocked) return null;
    const label = `${node.kind === "folder" ? "连内容删除" : "删除"}「${node.title}」`;
    return (
      <button
        type="button"
        data-time-remove={node.id}
        aria-label={label}
        title={label}
        onClick={() => removeRow(node)}
        className="pointer-events-none absolute right-5 top-1/2 grid h-4 w-4 -translate-y-1/2 place-items-center rounded bg-(color:--c-fbf9f6) text-[13px] leading-none text-(color:--c-978c82) opacity-0 transition hover:bg-white hover:text-(color:--c-a66060) focus-visible:pointer-events-auto focus-visible:bg-white focus-visible:opacity-100 group-hover/time:pointer-events-auto group-hover/time:opacity-100"
      >
        <Glyph name="close" />
      </button>
    );
  };
  /** 这一行现在叫什么。绿影上挪来的那一行照书里这一份走，不从提议里另抄。 */
  const timeNameOf = (id: string): string | undefined =>
    currentWork.timeNodes.find((one) => one.id === id)?.title;
  /**
   * 某一层兄弟上的影子。**按层现算**：时间轴是多层的，一份影子往下传会把「收进这个
   * 文件夹」的绿影画到顶层去。
   */
  const shadowAt = (parentId: string | null) =>
    liveShadowOf(session.liveLayers, { in: "timePoints", parentId }, timeNameOf);
  /*
    换到时间轴那几类的一条时，清单落到它的第一处改动上（作者 10-12：「diff mode里预览部分，直接移动到出现diff的部分」，`landing.ts`）：
    新添 / 挪来的那一行绿影、原位罩红的那一行、改名的那一行。~~清单只在「⟳ 此刻」时滚~~——作者停在清单下面一截时，改动那一行滚在上面
    （删一个时刻那一行罩红、写「要删掉」，在第一屏外面就等于没画）。落点认正看着的这一条（`firstLiveMark`，跳过 `data-live-faint`），只滚
    清单这一层。详情那一栏（改名、改描述画在那儿）另落一次，见 `TimelineDetail`。
  */
  const livePlace = session.liveTarget?.place ?? null;
  useLandOnReveal(listRef, livePlace !== null && livePlace.page === "plan" && livePlace.planPane === "timeline", firstLiveMark);

  const forbidden = dragging
    ? timeSubtreeIds(currentWork.timeNodes, dragging)
    : new Set<string>();

  const endDrag = () => {
    setDragging(null);
    setDropTarget(null);
    setHovered(null);
  };

  const applyDrop = (target: DropTarget) => {
    const id = dragging;
    endDrag();
    if (!id) return;
    // 三个放下点（行间那道缝、行本身、文件夹）都走这一条路，所以闸只要这一道。
    if (timelineLocked) return;
    /*
      挪之前先问会不会让卡的在场区间颠倒（`TimeMoveHost`）：会的话弹框点名那几张，作者取消就不挪——时间轴本来就还没动，原样就是「回原样」；确认了才带着
      那几张去挪。~~直接 `session.relocateTimeNode`~~：挪完那张卡任何时刻都不出场（exp 第三批 T6）。
    */
    const move = (parentId: string | null, position: number) => {
      void moveGate({ id, parentId, position }, "author");
    };
    if (target.kind === "end") {
      move(null, currentWork.timeNodes.filter((node) => node.parentId === null).length);
      return;
    }
    if (target.kind === "into") {
      if (forbidden.has(target.id)) return;
      move(target.id, currentWork.timeNodes.filter((node) => node.parentId === target.id).length);
      return;
    }
    const anchor = currentWork.timeNodes.find((node) => node.id === target.id);
    if (!anchor || forbidden.has(anchor.id)) return;
    move(anchor.parentId, target.kind === "after" ? anchor.position + 1 : anchor.position);
  };

  const besideRow = (event: React.DragEvent, id: string): DropTarget => {
    const box = event.currentTarget.getBoundingClientRect();
    return { kind: rowHalf(event.clientY, box.top, box.height), id };
  };

  const dragProps = (node: TimeNode) => ({
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", node.id);
      pinGhostToRow(event);
      setHovered(null);
      setDragging(node.id);
    },
    onDragEnd: (event: React.DragEvent) => {
      // Where the pointer actually ended up. The browser's own resync will
      // arrive here too, and matching coordinates is how it gets ignored.
      pointer.current = { x: event.clientX, y: event.clientY };
      endDrag();
    },
  });

  const slot = (target: DropTarget, key: string) => {
    const active =
      dropTarget !== null &&
      dropTarget.kind === target.kind &&
      (target.kind === "end" ||
        (dropTarget.kind !== "end" && dropTarget.id === target.id));
    return (
      <div
        key={key}
        onDragOver={(event) => {
          if (!dragging) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDropTarget(target);
        }}
        onDrop={(event) => {
          event.preventDefault();
          applyDrop(target);
        }}
        className={`-my-0.5 h-2 rounded-full transition ${
          active && dragging ? "bg-(color:--c-c69745)" : ""
        }`}
      />
    );
  };

  const text = query.trim();
  const hits = (node: TimeNode) =>
    text === "" ||
    node.title.includes(text) ||
    node.description.includes(text);

  const filtering = text !== "" || filter !== "all";
  /**
   * 包里一个时间节点（时间点、文件夹）都没有。和「全被筛掉了」是两件事，屏幕上说的话不一样（见列表里那两句）。
   *
   * 这时候筛选框、那一排筛选（全部 / 有节点 / 有快照 / 无引用）和〔⟳ 此刻〕都不画：没有东西可筛、此刻也落不到任何一个
   * 时间点上，留着就是一层按下去什么都不变的架子（作者 10-04 说故事线视图的那一层「会让人困惑」，10-05 同意这里照办）。
   * 建出第一个之后它们当场回来。底下〔新建时间点〕〔新建文件夹〕一直在——那是出路。
   */
  const none = currentWork.timeNodes.length === 0;

  // A folder survives filtering when anything under it survives, otherwise the
  // tree would break apart into orphaned rows. With nothing filtered it always
  // survives — an empty folder the author just made as a placeholder has to
  // stay visible or there is nothing to drag into.
  const kept = new Set<string>();
  [...order.flat].reverse().forEach(({ node }) => {
    if (node.kind === "point") {
      if (hits(node) && matchesFilter(currentWork, node, filter)) {
        kept.add(node.id);
      }
      return;
    }
    if (!filtering) {
      kept.add(node.id);
      return;
    }
    const range = order.subtree.get(node.id);
    const hasKeptChild =
      range !== undefined &&
      order.flat
        .slice(range[0] + 1, range[1] + 1)
        .some((row) => kept.has(row.node.id));
    // `hits` is vacuously true with an empty query, so a folder only earns its
    // place on its own name when the author actually typed something.
    if (hasKeptChild || (text !== "" && hits(node))) kept.add(node.id);
  });

  const hiddenByCollapse = (index: number) =>
    order.flat.some(({ node }, other) => {
      if (other >= index || node.kind !== "folder" || !collapsed.has(node.id)) {
        return false;
      }
      const range = order.subtree.get(node.id);
      return range !== undefined && index > range[0] && index <= range[1];
    });

  const rows = order.flat
    .map((row, index) => ({ ...row, index }))
    .filter((row) => kept.has(row.node.id) && !hiddenByCollapse(row.index));

  const unusedIds = order.points
    .filter((point) => matchesFilter(currentWork, point, "unused"))
    .map((point) => point.id);

  /*
    多选删除（BATCHDELETE 第 4 步 4d，CONTROL 定「时间轴也接、『全部删除』改走批量变一笔撤回」；PLAN 8.2 补的时间轴那一条；共用件 `listSelection.tsx`，不改）：
    - 能勾的是这一栏画着的那几行（时间点、文件夹），照屏幕先后（Shift 区间照它；收着的文件夹里面那几个不单列——勾文件夹就是连内容删）。筛着的时候「全选」只管筛出来的：
      时间点照筛；文件夹只有它自己的名字对上了才算，~~为了连上对得上的子孙才摆出来的文件夹~~不算（勾它会连没对上的内容一起删）。
    - 「删除 N 项」：一次影响面 → 一个框（同「全部应用」那一个，`batchDeleteMessage` 的时间点那一段）→ 一次批量删除 → 底下那一行一笔整批撤回（同单个删时间点，
      时间轴的删除一直记在底下那一行）。删掉的那几棵里有正选中的，选中清空（同单个删）。
    - 「无引用 · 全部删除」也走这一条：~~浏览器确认框 + 一个一个带墓碑删、各记一笔~~（撤回一下只拿回最后那一个），改成一个框、一次批量删除、一笔撤回。
    - 画着影子时「多选」「删除 N 项」灰着；锁着的照样勾得上、删得掉（锁只管 AI 的提议）。
  */
  const pickable = (node: TimeNode): boolean => node.kind === "point" || !filtering || (text !== "" && hits(node));
  const pickKey = rows
    .filter((row) => pickable(row.node))
    .map((row) => row.node.id)
    .join(",");
  const pickOrder = useMemo(() => pickKey.split(",").filter((id) => id !== ""), [pickKey]);
  const selection = useListSelection(pickOrder, "plan-timeline");
  /** 删成了：照缺省记进底下那一行（`deleteBatchWithUndo`）；删掉的那几棵里有正选中的，选中清空。 */
  const recordTimeBatch = (ids: readonly string[]) => async (label: string, run: () => Promise<string | null>) => {
    const doomed = new Set<string>();
    for (const id of ids) for (const one of timeSubtreeIds(currentWork.timeNodes, id)) doomed.add(one);
    const done = await deleteBatchWithUndo(label, run);
    if (done && session.timeNodeId !== null && doomed.has(session.timeNodeId)) session.setTimeNodeId(null);
    return done;
  };
  const picked = pickOrder.filter((id) => selection.picked.has(id));
  const batchDelete = useBatchDelete(selection, recordTimeBatch(picked));
  // 「全部删除」那一下另一份（它不跟着「多选」开关：多选关着也按得下去，删不成那一句挂在它自己那一行底下）。
  const sweepSelection = useListSelection(unusedIds);
  const sweep = useBatchDelete(sweepSelection, recordTimeBatch(unusedIds));
  const pickLiveLock = useLiveLock();
  const deleteBlocked = timelineLocked ? pickLiveLock.step("删除") : null;
  /** 那一个框：同「全部应用」那一个，时间点那一段六句照后端影响面印（几棵子树同一个时刻只数一次，BATCHDELETE 第 3 步），读不回来明说没能算出来。 */
  const describeTime = (ids: readonly string[]) => (impact: BatchDeletionImpact | null) => ({
    title: "删除时间点",
    message: batchDeleteMessage(currentWork, { chapters: [], timeNodes: ids, others: 0 }, impact),
  });
  const deletePicked = () => {
    if (timelineLocked || picked.length === 0) return;
    void batchDelete.run(
      picked.map((id) => ({ kind: "timePoint" as const, id })),
      describeTime(picked),
    );
  };
  const pickBox = (node: TimeNode) =>
    selection.on && (
      <SelectBox
        label={`选中「${node.title}」`}
        state={selection.stateOf([node.id])}
        disabled={!pickable(node)}
        onPick={(checked, shift) => selection.pick([node.id], checked, shift)}
        className="mr-0.5"
      />
    );

  const nowId = session.nowTimeId;
  /**
   * 此刻 in a list that can run to hundreds of rows. Selecting it is not
   * enough — the row may be inside a folded folder or filtered away, and a
   * selection nobody can see is the same as no answer.
   */
  /** 「＋ 新建时间点」：建在最外一层的最后、选中它（~~清单底下那一排的那一颗~~，作者 11-14 批的左侧导航挪进页名那一行）。 */
  const newTimePoint = () => {
    if (timelineLocked) return;
    const id = session.insertTimeNode(
      "point",
      null,
      currentWork.timeNodes.filter((node) => node.parentId === null)
        .length,
    );
    session.setTimeNodeId(id);
  };

  const goToNow = () => {
    if (!nowId) return;
    // Only cleared when the row is actually being hidden: the button's job is
    // to reach 此刻, not to undo a filter the author is deliberately using.
    if (!kept.has(nowId)) {
      setQuery("");
      setFilter("all");
    }
    onReveal(nowId);
    session.setTimeNodeId(nowId);
    setScrollTo(nowId);
  };

  /*
    侧栏收着时那一条竖条（作者 11-21，单子 order-sidebar-strip，PLAN 第 1.4 节）：文件夹、时间点各一条（图标 `folder` / 同图标栏「时间轴」，字是名字头一个字），
    不缩进，悬停是带路径的全名（「卷宗 / 入司夜」）。文件夹收着，它里面的也不进（同展开时）。最外一层每个文件夹前一道细线，它里面的走完、后面又是最外一层的
    时间点时再一道。「全部 / 有节点 / 有快照 / 无引用」照着筛，筛选框不照（收起前框里留着字，竖条也不少几条）。点了同点那一行（文件夹是收 / 开并选中）。
  */
  const inStrip = useRailInStrip();
  const stripPickNow = (key: string) => {
    const node = currentWork.timeNodes.find((one) => one.id === key);
    if (node === undefined) return;
    if (node.kind === "folder") onToggle(key);
    session.setTimeNodeId(key);
  };
  const stripPickRef = useRef(stripPickNow);
  stripPickRef.current = stripPickNow;
  const stripPick = useCallback((key: string) => stripPickRef.current(key), []);
  const pickedNode = session.timeNodeId;
  const strip = useMemo<StripList | undefined>(() => {
    if (!inStrip) return undefined;
    const tree = timeOrder(currentWork);
    // 只照分段筛（同上面 `kept` 那一段，筛选框的字当空串）。
    const shown = new Set<string>();
    [...tree.flat].reverse().forEach(({ node }) => {
      if (node.kind === "point") {
        if (matchesFilter(currentWork, node, filter)) shown.add(node.id);
        return;
      }
      const range = tree.subtree.get(node.id);
      if (filter === "all" || (range !== undefined && tree.flat.slice(range[0] + 1, range[1] + 1).some((row) => shown.has(row.node.id)))) shown.add(node.id);
    });
    const byId = new Map(currentWork.timeNodes.map((node) => [node.id, node] as const));
    const pathOf = (node: TimeNode): string => {
      const names = [node.title];
      for (let up = node.parentId === null ? undefined : byId.get(node.parentId); up !== undefined && names.length < 64; up = up.parentId === null ? undefined : byId.get(up.parentId)) names.unshift(up.title);
      return names.join(" / ");
    };
    const items: StripItem[] = [];
    let hiddenUntil = -1;
    let inFolder = false;
    tree.flat.forEach(({ node, depth }, index) => {
      if (index <= hiddenUntil) return;
      if (node.kind === "folder" && collapsed.has(node.id)) hiddenUntil = Math.max(hiddenUntil, tree.subtree.get(node.id)?.[1] ?? index);
      if (!shown.has(node.id)) return;
      const opensGroup = depth === 0 && (node.kind === "folder" || inFolder);
      if (depth === 0) inFolder = node.kind === "folder";
      items.push({
        key: node.id,
        glyph: node.kind === "folder" ? "folder" : "railTimeline",
        mark: firstChar(node.title),
        title: pathOf(node),
        current: node.id === pickedNode,
        breakBefore: opensGroup,
      });
    });
    return { label: "时间轴", items, pick: stripPick };
  }, [inStrip, currentWork, filter, collapsed, pickedNode, stripPick]);

  return (
    // ~~320 宽写死在外面那一格的网格列上~~：10-12 起和创作页章树共用一个宽、挂同一条拖动边（`LeftRail`），这一栏自己说多宽。
    <LeftRail floor={TIMELINE_RAIL_FLOOR} strip={strip} className="flex min-h-0 flex-col">
      {/*
        作者 11-14 批的左侧导航（单子 order-left-rail：「时间点树从中间区域挪进左栏」，七页同一个骨架 `ListSkeleton.tsx`）：这一栏住进列表栏，
        上面换成页名「时间轴」+「⟳ 此刻」+ 主按钮「＋ 新建时间点」、筛选框、「全部 / 有节点 / 有快照 / 无引用」分段；筛选、此刻、新建时间点、
        新建文件夹、拖动、锁、删光没引用的那一条都跟过来。~~「＋ 新建时间点」在清单底下那一排~~：进了页名那一行的主按钮（同一个插法）。
      */}
      <ListHead
        title="时间轴"
        action={
          <span className="flex shrink-0 items-center gap-1">
            {!none && (
              <button
                type="button"
                aria-label="滚动到此刻"
                disabled={nowId === null}
                title={
                  nowId === null
                    ? "此刻还没有落在任何时间点上"
                    : `此刻：${timeTitle(currentWork, nowId)}`
                }
                onClick={goToNow}
                className={`shrink-0 whitespace-nowrap rounded-md px-1.5 py-1 text-[12px] transition ${
                  nowId === null
                    ? "cursor-default text-(color:--c-c2b6a9)"
                    : "text-(color:--c-9a5a00) hover:bg-(color:--c-fffdf9)"
                }`}
              >
                {/* ~~`⟳` 字符~~：画的（`refresh`，UIPOLISH 2）。 */}
                <span className="inline-flex items-center gap-1">
                  <Glyph name="refresh" className="text-[13px]" />
                  此刻
                </span>
              </button>
            )}
            <ListAction onClick={newTimePoint}>新建时间点</ListAction>
          </span>
        }
      />
      {!none && (
        <>
          {/*
            「多选」（BATCHDELETE 第 4 步 4d）在筛选框右边。~~页名那一行、「⟳ 此刻」左边（同正文章树那一排）~~：这一页页名那一行已经有「⟳ 此刻」「＋ 新建时间点」两颗，
            再挤一颗，默认宽（240）下页名「时间轴」被挤得只剩半个字（截图实测）。一个时间节点都没有时筛选框不画，它跟着不画（没东西可勾）。
          */}
          <div className="flex shrink-0 items-center pr-[10px]">
            <ListSearch aria-label="筛选时间点" placeholder="筛选时间点" value={query} onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1" />
            <span className="mb-[10px] shrink-0">
              <SelectToggle selection={selection} blocked={deleteBlocked} />
            </span>
          </div>
          <ListSegments label="按引用筛时间点" options={FILTERS} value={filter} onChange={setFilter} />
          <SelectBar
            selection={selection}
            blocked={deleteBlocked}
            busy={batchDelete.busy}
            note={batchDelete.note}
            onDelete={deletePicked}
            className="mx-[10px] mb-2"
          />
        </>
      )}
      {batchDelete.dialog}
      {sweep.dialog}

      {filter === "unused" && unusedIds.length > 0 && (
        <div className="mx-4 mb-2 flex shrink-0 items-center justify-between rounded-lg bg-(color:--c-f6f0e4) px-3 py-2 text-[12px] text-(color:--c-7a6a52)">
          <span>{unusedIds.length} 个时间点没有任何引用</span>
          <button title={elsewhere ? elsewhereStep("改时间轴") : undefined}
            type="button"
            disabled={(sweep.busy) || elsewhere}
            onClick={() => {
              // 闸在**确认框之前**：锁着的时候连问都不该问一句。
              if (timelineLocked) return;
              /*
                一个框、一次批量删除、底下那一行一笔（BATCHDELETE 第 4 步 4d，CONTROL 定）。~~浏览器确认框「删除这 N 个没有任何引用的时间点？」+ 一个一个带墓碑删、各记一笔~~
                （单 31 第一步）：撤回一下只拿回最后那一个，再按再拿回前一个。
              */
              void sweep.run(
                unusedIds.map((id) => ({ kind: "timePoint" as const, id })),
                describeTime(unusedIds),
              );
            }}
            className="rounded px-2 py-1 text-(color:--c-a66060) hover:bg-white disabled:opacity-50"
          >
            全部删除
          </button>
        </div>
      )}
      {filter === "unused" && sweep.note !== null && (
        <p data-sweep-note="" role="status" className="mx-4 mb-2 text-[12px] leading-5 text-(color:--c-9b4f45)">
          {sweep.note}
        </p>
      )}

      <div
        ref={listRef}
        data-page-scroll="plan-timeline:list"
        // 底边垫到浮窗按钮上面（`RAIL_SCROLL_END`）：清单贴着窗口左边时按钮让到底下那一排上面，正好在这一片的最下面。
        className={`min-h-0 flex-1 overflow-y-auto px-2 ${RAIL_SCROLL_END.timeline}`}
        onMouseMove={trackHover}
        onMouseLeave={() => setHovered(null)}
      >
        {/*
          ~~`rows.length === 0` 一个分支、一句「没有符合的时间点。」~~ —— 作者 10-05 同意拆开：那一句说的是「有，被筛掉了」，
          空包上一个都没有时说它，作者会去找哪个筛选没关。折叠只藏文件夹里面的，顶层那一排总在，所以空列表只有这两种来由。
        */}
        {rows.length === 0 && (
          <p className="px-3 py-6 text-[13px] leading-5 text-(color:--c-a0958a)">
            {none ? NO_TIME_POINTS_YET : "没有符合的时间点。"}
          </p>
        )}
        {/* 顶层最前那几行绿影：它前面没有真行，只有这里问得到。 */}
        {ghostsAfter(shadowAt(null), null).map((ghost, at) => (
          <TimeGhostRun key={`ghost-top-${at}`} ghost={ghost} shadow={shadowAt(null)} indent="mx-2" />
        ))}
        {rows.map(({ node, depth }) => {
          const selected = session.timeNodeId === node.id;
          const mark = shadowAt(node.parentId).rows[node.id];
          // 只改了描述（不在这一行上）：底色之外补一句「改动」（`liveChangedLabel`）。
          const markLabel = liveMarkLabel(mark, session.liveRecalled !== null) ?? liveChangedLabel(mark, ["title"]);
          /** 排在这一行后面的绿影（同一层的下一个位置）。 */
          const after = ghostsAfter(shadowAt(node.parentId), node.id);
          if (node.kind === "folder") {
            const open = !collapsed.has(node.id);
            const isTarget =
              dropTarget?.kind === "into" && dropTarget.id === node.id;
            const canAccept = dragging !== null && !forbidden.has(node.id);
            const holdsNothing = !currentWork.timeNodes.some(
              (item) => item.parentId === node.id,
            );
            const intoProps = {
              onDragOver: (event: React.DragEvent) => {
                if (!canAccept) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropTarget({ kind: "into", id: node.id });
              },
              onDrop: (event: React.DragEvent) => {
                event.preventDefault();
                applyDrop({ kind: "into", id: node.id });
              },
            };
            return (
              <Fragment key={node.id}>
                {slot({ kind: "before", id: node.id }, `slot-${node.id}`)}
                {/*
                  锁定（作者 10-21）：外面再包一层，锁和这一行（`data-row-id` 那一格）并排、不进那一格——那一格里只有那颗行按钮（拖、点、量都认它）。
                  没锁时不占地方、指到这一行才叠出来（`group/time`、`LOCK_FLOAT_RIGHT`）。
                */}
                <div className="group/time relative mb-0.5 flex items-center gap-0.5">
                {pickBox(node)}
                <div
                  data-row-id={node.id}
                  style={{ paddingLeft: depth * 14 }}
                  className={`min-w-0 flex-1 ${dragging === node.id ? "opacity-40" : ""}`}
                  {...intoProps}
                >
                  <button
                    type="button"
                    {...dragProps(node)}
                    onClick={() => {
                      onToggle(node.id);
                      session.setTimeNodeId(node.id);
                    }}
                    /*
                      记号挂在画底色的这一层上（~~只给底色类名~~：落点、探针都认不出这一行画了东西——删一个时刻那一行罩红、写着「要删掉」，
                      摸底时一块记号都没量到）。浅的那几层挂 `data-live-faint`，落点不认它（`landing.ts` 的 `firstLiveMark`）。
                    */
                    data-live-mark={mark?.of}
                    data-live-faint={mark?.faint ? "" : undefined}
                    /*
                      **有 live 记号就只给记号那一套**（`mark !== undefined ? liveMarkClass(mark) : …`，同设定卡、资料那两行）。
                      ~~`${liveMarkClass(mark)} ${selected ? "bg-white …" : …}`~~：两份底色叠在一个元素上，谁赢看生成的样式表里谁在后面——
                      `bg-white`、`bg-[#fff4dc]` 都排在记号那几色后面，落点就是选中这一行，真浏览器里量出来是白的、只剩一圈边（10-05）。
                      拖放目标那一档排在记号后面：live 时这一栏落不下去（`applyDrop` 看 `timelineLocked`），亮一下反而骗人。字色照选中与否给。
                    */
                    // 分组那一行照骨架的分组标题（作者 11-14 批的左侧导航）：灰字、小一号、加粗；选中 / 悬停 / 拖放目标照旧各有一档。
                    className={`flex h-[26px] w-full items-center gap-1.5 rounded-lg border px-2 text-left text-[11.5px] font-semibold transition ${
                      mark !== undefined
                        ? `border-transparent ${liveMarkClass(mark)} ${selected ? "text-(color:--c-38332e)" : "text-(color:--c-6b6058)"}`
                        : isTarget && canAccept
                          ? "border-transparent bg-(color:--c-fff4dc) ring-1 ring-(color:--c-c69745)"
                          : selected
                            ? "border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) text-(color:--c-38332e) shadow-sm"
                            : hovered === node.id
                              ? "border-transparent bg-(color:--c-fffdf9)/60 text-(color:--c-6b6058)"
                              : "border-transparent text-(color:--c-6b6058)"
                    }`}
                  >
                    <Caret open={open} className="text-(color:--c-8d8277)" />
                    {/* 名字那一格挂 `data-time-name`（同时间点那一行，e2e 量它看不看得全，EXP-BATCH4 单 19 · 五）。 */}
                    <span data-time-name="" className="min-w-0 flex-1 truncate">
                      <LiveName mark={mark} title={node.title} />
                    </span>
                    {markLabel !== undefined && (
                      <span className="shrink-0 rounded bg-white/70 px-1.5 text-[11px] font-normal text-(color:--c-7c6f63)">
                        {markLabel}
                      </span>
                    )}
                  </button>
                  {/*
                    ~~`<LiveFields mark={mark} />`~~：行上只画它平时显示的那几格（作者 10-05，规矩在 `LiveCell` 头上）。这一行显示名字（名字的
                    diff 由 `LiveName` 画在原位）；描述平时显示在右边详情那一框里，改描述的前后画在那儿（`TimelineDetail`）。
                  */}
                </div>
                {removeButton(node)}
                {/* 锁一个分组 = 锁它底下所有时间点（后端同一个 `time_point`，分组也收）。 */}
                <LockToggle target={{ kind: "time_point", id: node.id }} folder openClass={LOCK_FLOAT_RIGHT} reveal="group-hover/time:opacity-60" />
                </div>
                {/* 这个文件夹**底下那一层**的最前。收起来的时候不画：那一层在屏幕上
                    整个不在，一行绿影摆在收起的文件夹下面读不出它属于谁。 */}
                {open &&
                  ghostsAfter(shadowAt(node.id), null).map((ghost, at) => (
                    <TimeGhostRun
                      key={`ghost-in-${at}`}
                      ghost={ghost}
                      shadow={shadowAt(node.id)}
                      indent="mx-2 ml-8"
                    />
                  ))}
                {/* An empty folder has no interior on screen, so the only thing
                    to aim at is its own row — and the 8px strip just below that
                    belongs to the *next* row, at whatever depth that sits. Drop
                    a few pixels low and the moment lands beside the folder
                    rather than in it, which at a glance reads as the drag
                    having done nothing. A folder with contents does not have
                    the problem: that strip means "before the first child",
                    which is inside it either way. */}
                {open && holdsNothing && (
                  <div
                    data-testid="empty-folder-well"
                    style={{ paddingLeft: depth * 14 + 30 }}
                    className="mb-0.5"
                    {...intoProps}
                  >
                    <div
                      className={`rounded-lg border border-dashed px-2 py-1.5 text-[12px] transition ${
                        isTarget && canAccept
                          ? "border-(color:--c-c69745) bg-(color:--c-fff4dc) text-(color:--c-8b5716)"
                          : "border-(color:--c-e2d9cf) text-(color:--c-8d8277)"
                      }`}
                    >
                      {dragging ? "放到这里，收进这个文件夹" : "空文件夹"}
                    </div>
                  </div>
                )}
                {after.map((ghost, at) => (
                  <TimeGhostRun key={`ghost-${node.id}-${at}`} ghost={ghost} shadow={shadowAt(node.parentId)} indent="mx-2" />
                ))}
              </Fragment>
            );
          }
          const usage = timePointUsage(currentWork, node.id);
          const beside =
            dropTarget !== null &&
            (dropTarget.kind === "before" || dropTarget.kind === "after") &&
            dropTarget.id === node.id &&
            dragging !== null &&
            !forbidden.has(node.id)
              ? dropTarget.kind
              : null;
          return (
            <Fragment key={node.id}>
              {slot({ kind: "before", id: node.id }, `slot-${node.id}`)}
              {/* The whole row takes the drop, split at its midpoint. It used
                  to take none at all, so the only way between two moments was
                  the sliver of gap above — and anywhere else the drag sprang
                  back with nothing to say for itself. */}
              {/* 锁定（作者 10-21）：同文件夹那一行，外面一层并排摆锁，`data-row-id` 那一格里照旧只有行按钮。 */}
              <div className="group/time relative mb-0.5 flex items-center gap-0.5">
              {pickBox(node)}
              <div
                data-row-id={node.id}
                style={{ paddingLeft: depth * 14 + 16 }}
                // An inset shadow rather than a border: the indicator must not
                // change the row's height, or the list nudges under the pointer
                // mid-drag and you end up aiming at a row that moved.
                className={`min-w-0 flex-1 ${dragging === node.id ? "opacity-40" : ""} ${
                  beside === "before"
                    ? "shadow-[inset_0_2px_0_0_var(--c-c69745)]"
                    : beside === "after"
                      ? "shadow-[inset_0_-2px_0_0_var(--c-c69745)]"
                      : ""
                }`}
                onDragOver={(event) => {
                  if (dragging === null || forbidden.has(node.id)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setDropTarget(besideRow(event, node.id));
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  applyDrop(besideRow(event, node.id));
                }}
              >
              <button
                type="button"
                {...dragProps(node)}
                onClick={() => session.setTimeNodeId(node.id)}
                // 记号、浅层同上面文件夹那一行。
                data-live-mark={mark?.of}
                data-live-faint={mark?.faint ? "" : undefined}
                // 有 live 记号就只给记号那一套，同上面文件夹那一行（~~记号和选中那一套叠写~~：选中的 `bg-white` 在样式表里排在后面，盖掉底色）。
                // 时间点那一行照骨架的列表行（作者 11-14 批的左侧导航）：30 高、选中白底细边框、悬停半透明白底。
                className={`flex h-[30px] w-full items-center gap-2 rounded-lg border px-2 text-left transition ${
                  mark !== undefined
                    ? `border-transparent ${liveMarkClass(mark)}`
                    : selected
                      ? "border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) shadow-sm"
                      : hovered === node.id
                        ? "border-transparent bg-(color:--c-fffdf9)/60"
                        : "border-transparent"
                }`}
              >
                {/*
                  **名字优先，统计先让**（EXP-BATCH4 单 19 · 五）：名字按自己的宽度排（`shrink`，不 `flex-1`），右边那串统计只拿名字剩下的宽，
                  ~~收得比它快一千倍、收不下就省略号~~ 整串放得下才显示、放不下整串不显示（UIPOLISH 4，`WholeOrNothing`；悬停看全）。~~名字 `flex-1`、标签和统计都 `shrink-0`~~：标上「要删掉」、统计又长（「2节点·3快照·2登场/退场」）时，
                  宽度全从名字里扣，「入司夜」只剩「入…」、「青绫抵司」只剩「青·」（单 18 文件夹那张截图七行）。统计让到一个字都不剩，名字才开始截。
                */}
                <span data-time-name="" className={`min-w-0 shrink truncate text-[13.5px] ${selected ? "font-semibold text-(color:--c-38332e)" : "text-(color:--c-4d4540)"}`}>
                  <LiveName mark={mark} title={node.title} />
                </span>
                {markLabel !== undefined && (
                  <span className="shrink-0 rounded bg-white/70 px-1.5 text-[11px] text-(color:--c-7c6f63)">
                    {markLabel}
                  </span>
                )}
                {/* 指到这一行时隐掉（行尾「× 🔒」叠在这一截上，同章树那一行的字数、故事线左栏的「N 个节点」）：~~半截字露在 × 左边~~。 */}
                <WholeOrNothing text={countsOf(usage)} className="text-[11.5px] text-(color:--c-8d8277) transition group-hover/time:opacity-0" />
              </button>
              {/* ~~`<LiveFields mark={mark} />`~~：同文件夹那一行——这一行显示名字和引用数，描述画在详情那一框里。 */}
              </div>
              {removeButton(node)}
              <LockToggle target={{ kind: "time_point", id: node.id }} openClass={LOCK_FLOAT_RIGHT} reveal="group-hover/time:opacity-60" />
              </div>
              {after.map((ghost, at) => (
                <TimeGhostRun key={`ghost-${node.id}-${at}`} ghost={ghost} shadow={shadowAt(node.parentId)} indent="mx-2" />
              ))}
            </Fragment>
          );
        })}
        {slot({ kind: "end" }, "slot-end")}
      </div>

      {/*
        清单底下那一行：「＋ 新建文件夹」。~~这一排还有「＋ 新建时间点」~~：进了页名那一行的主按钮（作者 11-14 批的左侧导航）。~~浮窗那颗按钮没拖过时
        让到它上面（`data-float-rail-foot`）~~：浮窗挪进了图标栏，这一排不用再给谁让；记号留着（`FloatWindows.tsx` 不挂图标栏时照旧认它）。
      */}
      <div data-float-rail-foot="" className="flex shrink-0 items-center border-t border-(color:--c-ece5db) px-[10px] py-2">
        <button disabled={elsewhere} title={elsewhere ? elsewhereStep("改时间轴") : undefined}
          type="button"
          onClick={() => {
            if (timelineLocked) return;
            const id = session.insertTimeNode(
              "folder",
              null,
              currentWork.timeNodes.filter((node) => node.parentId === null)
                .length,
            );
            session.setTimeNodeId(id);
          }}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-(color:--c-81766d) transition hover:bg-(color:--c-fffdf9) hover:text-(color:--c-4d4540)"
        >
          <Glyph name="plus" />新建文件夹
        </button>
      </div>
    </LeftRail>
  );
}

/**
 * 行尾那串统计**整串放得下才显示，放不下整串不显示**（通读清单 12-22 第 17 条，单子 UIPOLISH 4）。~~`min-w-0 shrink-[1000] truncate`~~：
 * 名字优先、统计先让（EXP-BATCH4 单 19 · 五，照旧），让到最后剩「1·」「0…」半截字。
 *
 * 做法不量宽度：外面这一格吃名字剩下的宽（`flex-1 basis-0`，一点不跟名字抢），里面一根 0 宽的桩在前、整串（`whitespace-nowrap`，不缩）在后，
 * **允许折行、只露第一行**（固定行高 + `overflow-hidden`）。整串放不下第一行就整串折到第二行、被裁掉；左栏拖宽拖窄由排版当场重排，不用听尺寸。
 * 悬停看全：`title` 挂在外面这一格上（放不下时这一格还在、照旧占着名字剩下的那一截）。
 */
function WholeOrNothing({ text, className }: { text: string; className: string }) {
  return (
    <span title={text} data-whole-or-nothing="" className={`flex h-[18px] min-w-0 flex-1 basis-0 flex-wrap justify-end overflow-hidden leading-[18px] ${className}`}>
      <span aria-hidden="true" className="h-[18px] w-0" />
      <span data-time-counts="" className="shrink-0 whitespace-nowrap">
        {text}
      </span>
    </span>
  );
}

/** 这一刻把一格字段值写成空的（从这一刻起不填）时，「＋」那一行写什么。 */
const FIELD_CLEARED = "（清空）";

/**
 * 时间点那一行右边那串统计：「2节点·3快照」，只带字段值（EXP-BATCH4 B1，数的是格数）、登场 / 退场落在这一刻的接着写（「无引用」不收它们，行上得看得出为什么）。
 */
function countsOf(usage: TimePointUsage): string {
  return `${usage.nodes + usage.textRefs}节点·${usage.snapshots}快照${usage.values > 0 ? `·${usage.values}字段值` : ""}${usage.bounds > 0 ? `·${usage.bounds}登场/退场` : ""}`;
}

/**
 * One of the three things that can happen to a card at a moment. They are the
 * same list with a different question asked of it, so they are one component
 * rather than three blocks that drift apart.
 */
function CardGroup({
  title,
  empty,
  cards,
  diff,
  onOpen,
}: {
  title: string;
  empty: string;
  cards: CardChange[];
  /** 改变 is the only one with something to contrast against. */
  diff: boolean;
  onOpen: (card: CardChange) => void;
}) {
  return (
    <div role="group" aria-label={title} className="mt-5">
      <div className="mb-2 flex items-center justify-between text-[13px]">
        <span className="font-medium text-(color:--c-4f4842)">{title}</span>
        <span className="text-(color:--c-978c82)">{cards.length}</span>
      </div>
      {cards.length === 0 && (
        <p className="text-[13px] text-(color:--c-978c82)">{empty}</p>
      )}
      {cards.map((card) => (
        <button
          type="button"
          key={`${card.kind}-${card.id}`}
          onClick={() => onOpen(card)}
          className="mb-1.5 block w-full rounded-lg bg-(color:--c-faf8f4) px-2.5 py-2 text-left ring-1 ring-(color:--c-eee6dd) hover:ring-(color:--c-d7c4a8)"
        >
          <span className="flex items-center gap-2 text-[13px] text-(color:--c-5f554c)">
            {/* 卡名不截：这一栏被挤窄时（`paneFit.ts`）折到下一行，不剩半截加省略号。 */}
            <span className="min-w-0 flex-1 break-words font-medium">
              {card.label}
            </span>
            <Tag tone="paper">
              {card.kind === "concept" ? "设定" : "关系"}
            </Tag>
            <Glyph name="arrow" className="text-(color:--c-9a5a00)" />
          </span>
          {diff ? (
            <span className="mt-1 block font-mono text-[12px] leading-4">
              {/* 只在这一刻写了字段值的卡（`text: false`，EXP-BATCH4 B1）描述前后一字不差，不画这两行。 */}
              {card.text !== false && (
                <>
                  <span className="line-clamp-1 text-(color:--c-a37a7a)">
                    {card.before === null ? "新增" : `− ${card.before}`}
                  </span>
                  <span className="line-clamp-1 text-(color:--c-5f8a6a)">
                    ＋ {card.after}
                  </span>
                </>
              )}
              {/* 这一刻写的字段值（B1）：一格两行「− 境界：练气 / ＋ 境界：筑基」；上一刻没填的只有「＋」那一行。 */}
              {card.fields?.map((field) => (
                <span key={field.fieldId} data-field-change={field.name} className="block">
                  {field.before !== "" && (
                    <span className="line-clamp-1 text-(color:--c-a37a7a)">
                      − {field.name}：{field.before}
                    </span>
                  )}
                  <span className="line-clamp-1 text-(color:--c-5f8a6a)">
                    ＋ {field.name}：{field.after === "" ? FIELD_CLEARED : field.after}
                  </span>
                </span>
              ))}
            </span>
          ) : (
            <span className="mt-1 line-clamp-1 text-[12px] leading-4 text-(color:--c-978c82)">
              {card.after}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

function TimelineDetail({
  currentWork,
  node,
}: {
  currentWork: Work;
  node: TimeNode;
}) {
  // 这一页只能看（单子 order-fix-readonly-import）：删除、解散分组灰着、悬停说那一句。
  const elsewhere = useBookElsewhere();
  const session = useSession();
  // 线色是作者给的数据色：深色主题下只调明暗（`theme/dataColor.ts`），只在画的地方换。
  const shownData = useDataColor();
  /**
   * 画着影子的时候这一栏也写不出去（L6）。判据同 `TimelineList` 的 `timelineLocked`
   * ——`session.liveLocked`，全仓一个；这一栏是另一个组件，拿不到那个局部量，所以在
   * 这里自己问同一句话，不是第二份说法。
   *
   * `readOnly` 只是让作者一眼看出来，**真的闸是每个处理器开头那一句**。
   */
  const locked = session.writeLocked;
  /**
   * live 正看着的那一条要是改这个时间节点（`time.point.rename`：名字、描述），各格的前后。画在**详情的名字框、描述框里**（作者 10-05：
   * 每一格的 diff 画在它平时显示的地方）。~~描述那一格从前被搬进左边那一行~~（`LiveFields`），详情这一框还是原样。有 diff 的那一框
   * 整块换成只读的红删绿增（照资料卡 / 大纲页），打不进字。按 `subject` 认这个节点（`liveFieldsOf`）。
   */
  const live = liveFieldsOf(session.liveLayers, node.id);
  const liveTitle = live.find((one) => one.key === "title") ?? null;
  const liveDescription = live.find((one) => one.key === "description") ?? null;
  /*
    换到改这个时间节点的那一条时，这一栏落到名字框 / 描述框上（作者 10-12：「diff mode里预览部分，直接移动到出现diff的部分」，
    `landing.ts`）。~~这一栏不落~~：作者停在这一栏下面一截（「此刻发生的计划节点」「此刻改变的设定」那几段）时，名字框滚在上面，换过来
    看到的是一栏没变的详情。只在这一栏正显示落点那一个节点时落；落点认正看着的这一条（浅的那几层挂 `data-live-faint`）。
  */
  const detailRef = useRef<HTMLElement | null>(null);
  const livePlace = session.liveTarget?.place ?? null;
  useLandOnReveal(
    detailRef,
    livePlace !== null && livePlace.page === "plan" && livePlace.planPane === "timeline" && livePlace.timeNodeId === node.id,
    firstLiveMark,
  );
  const isFolder = node.kind === "folder";
  const atThisTime = isFolder ? [] : planNodesAtTime(currentWork, node.id);
  // 那三组（新出现 / 改变 / 退场，一张卡只进一组）挪进了 `model.ts` 的 `cardChangesAt`：正文的本章总览（单子 order-chapter-overview）也从那里拿，同一份。
  const { appearing, changing, ending } = isFolder ? { appearing: [], changing: [], ending: [] } : cardChangesAt(currentWork, node.id);

  /** 落到那张卡、那一刻（`openCardAt`：正文的本章总览点一行也走它，同一条去法；~~写在这里~~的那段说明跟着挪过去了）。 */
  const openCard = (card: CardChange) => openCardAt(session, card, node.id);

  /**
   * 删之前那一个框，时间点和文件夹同一个（`timeDeleteConfirmText`，同一把尺 `timeDeleteAccount` 数的；采纳 AI 提的删也是这一个框，
   * `VariantAWrite.tsx` 的 `remote.gate`）。~~时间点一句一句在这里拼~~、~~文件夹只问「这会清空它们的引用与快照」~~（一个数都没有）。
   */
  const confirmDelete = () => {
    // 闸在**确认框之前**：锁着的时候连问都不该问一句。
    if (locked) return;
    // 同列表那一行的 ×（`askAndDeleteTime`）：一个框、一条路。
    if (askAndDeleteTime(session, currentWork, node.id)) session.setTimeNodeId(null);
  };

  return (
    // 这一栏按它拿到的宽度排（`paneFit.ts`，容器在外面那一层）：窄了两层内边距收一收，抬头那一行（种类 + 删除 / 解散）放不下就折行。
    <section ref={detailRef} data-page-scroll={`plan-timeline:detail:${node.id}`} className="min-h-0 flex-1 overflow-y-auto bg-(color:--c-f3eee8) px-3 pt-4 pb-5 @min-[400px]:px-5 @min-[400px]:pt-5">
      <div className="rounded-2xl border border-(color:--c-ddd4ca) bg-(color:--c-fffdf9) p-4 shadow-sm @min-[400px]:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <Kicker className="text-(color:--c-978c82)">
            {isFolder ? "文件夹 · 一段时间" : "时间点 · 时间轴上的一个点"}
          </Kicker>
          <div className="flex flex-wrap gap-1">
            {/* 这一个在各份历史存档里的样子（单 31 第二步 ③）：打开历史面板、右边直接摆它的历史，从那里「只拿回这一版」。 */}
            <TinyButton
              data-item-history-entry={`timeNode:${node.id}`}
              onClick={() => requestItemHistory("timeNode", node.id)}
              className="text-(color:--c-8b5716) hover:bg-(color:--c-f7f3ec)"
            >
              {isFolder ? FOLDER_HISTORY : TIME_POINT_HISTORY}
            </TinyButton>
            {isFolder ? (
              <>
                <TinyButton
                  disabled={elsewhere}
                  title={elsewhere ? elsewhereStep("解散分组") : undefined}
                  onClick={() => {
                    if (locked) return;
                    deleteWithUndo(node.title, (option) => {
                      session.dissolveFolder(node.id, option);
                      return true;
                    });
                    session.setTimeNodeId(null);
                  }}
                  className="border border-(color:--c-ded4c9) bg-white text-(color:--c-6d6258)"
                >
                  解散分组
                </TinyButton>
                <TinyButton
                  disabled={elsewhere}
                  title={elsewhere ? elsewhereStep("删除") : undefined}
                  onClick={confirmDelete}
                  className="border border-(color:--c-e9caca) text-(color:--c-a66060)"
                >
                  连内容删除
                </TinyButton>
              </>
            ) : (
              <TinyButton
                disabled={elsewhere}
                title={elsewhere ? elsewhereStep("删除") : undefined}
                onClick={confirmDelete}
                className="border border-(color:--c-e9caca) text-(color:--c-a66060)"
              >
                删除
              </TinyButton>
            )}
          </div>
        </div>

        {liveTitle !== null ? (
          <LiveHit className="block w-full" faint={liveTitle.faint}>
            <div
              data-live-time-title=""
              className="mt-3 w-full whitespace-pre-wrap break-words rounded-lg border border-(color:--c-e4ddd5) bg-white px-3 py-2 font-serif text-[20px] text-(color:--c-2d3733)"
            >
              <LiveCharDiff before={liveTitle.before} after={liveTitle.after} oneLine editable />
            </div>
          </LiveHit>
        ) : (
        <input
          aria-label={isFolder ? "文件夹名称" : "时间点名称"}
          readOnly={locked}
          value={node.title}
          onChange={(event) => {
            if (locked) return;
            session.updateTimeNode(node.id, { title: event.target.value });
          }}
          className="mt-3 w-full rounded-lg border border-(color:--c-e4ddd5) bg-white px-3 py-2 font-serif text-[20px] text-(color:--c-2d3733) outline-none focus:border-(color:--c-c69745)"
        />
        )}
        {liveDescription !== null ? (
          <LiveHit className="block w-full" faint={liveDescription.faint}>
            <div
              data-live-time-description=""
              className="mt-2 h-20 w-full overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-(color:--c-e4ddd5) bg-(color:--c-faf8f4) p-3 text-[14px] leading-5 text-(color:--c-5f554c)"
            >
              <LiveCharDiff before={liveDescription.before} after={liveDescription.after} editable />
            </div>
          </LiveHit>
        ) : (
        <textarea
          aria-label="描述"
          readOnly={locked}
          value={node.description}
          onChange={(event) => {
            if (locked) return;
            session.updateTimeNode(node.id, { description: event.target.value });
          }}
          placeholder={isFolder ? "这段时间是什么" : "此刻世界是什么样"}
          className="mt-2 h-20 w-full resize-none rounded-lg border border-(color:--c-e4ddd5) bg-(color:--c-faf8f4) p-3 text-[14px] leading-5 text-(color:--c-5f554c) outline-none focus:border-(color:--c-c69745)"
        />
        )}

        {isFolder && (
          <p className="mt-3 text-[12px] leading-4 text-(color:--c-a0958a)">
            文件夹是一段时间，不是一个时间点，因此不会出现在任何对应时间的选择里。解散只去掉分组，里面的时间点原地保留。
          </p>
        )}

        {!isFolder && (
          <>
            <div className="mt-5">
              <div className="mb-2 flex items-center justify-between text-[13px]">
                <span className="font-medium text-(color:--c-4f4842)">
                  此刻发生的计划节点
                </span>
                <span className="text-(color:--c-978c82)">{atThisTime.length}</span>
              </div>
              {atThisTime.length === 0 && (
                <p className="text-[13px] text-(color:--c-978c82)">没有计划节点标在这一刻。</p>
              )}
              {atThisTime.map((planNode) => (
                <button
                  type="button"
                  key={planNode.id}
                  onClick={() => {
                    session.setLineId(planNode.lineId);
                    session.setPlanFocus(planNode.parentId);
                    session.setNodeId(planNode.id);
                    session.setPlanPane("tree");
                  }}
                  className="mb-1.5 block w-full rounded-lg bg-(color:--c-faf8f4) px-2.5 py-2 text-left ring-1 ring-(color:--c-eee6dd) hover:ring-(color:--c-d7c4a8)"
                >
                  <span className="flex items-center gap-2 text-[13px] text-(color:--c-5f554c)">
                    <span
                      className="shrink-0 rounded px-1.5 py-0.5 text-[12px]"
                      style={{
                        backgroundColor: `${shownData(lineColor(currentWork, planNode.lineId))}1a`,
                        color: shownData(lineColor(currentWork, planNode.lineId)),
                      }}
                    >
                      {planNodeNumberLabel(currentWork, planNode.id)}
                    </span>
                    {/* 同上面的卡名：窄了折行，不截。 */}
                    <span className="min-w-0 flex-1 break-words font-medium">
                      {planNode.title}
                    </span>
                    <Glyph name="arrow" className="text-(color:--c-9a5a00)" />
                  </span>
                  {planNode.body && (
                    <span className="mt-1 line-clamp-1 text-[12px] leading-4 text-(color:--c-978c82)">
                      {planNode.body}
                    </span>
                  )}
                </button>
              ))}
            </div>

            <CardGroup
              title="此刻新出现的设定与关系"
              empty="这一刻没有设定登场。"
              cards={appearing}
              diff={false}
              onOpen={openCard}
            />

            <CardGroup
              title="此刻改变的设定与关系"
              empty="这一刻没有设定改写。"
              cards={changing}
              diff
              onOpen={openCard}
            />

            <CardGroup
              title="此刻退场的设定与关系"
              empty="这一刻没有设定退场。"
              cards={ending}
              diff={false}
              onOpen={openCard}
            />
          </>
        )}
      </div>
    </section>
  );
}

export function TimelineSurface({
  paneRef,
  paneSqueezed = false,
}: {
  /**
   * 详情那一块是「这一块」（`paneFit.ts`）：量它多宽（故事计划页那一层的 `useSqueezeGuard`）、里面的东西按它的宽度排。时间点清单那一列
   * 不算——换没换位置它都是 320、一个像素不动。
   */
  paneRef?: (node: HTMLElement | null) => void;
  /** 换过位置、右边那一格窄过「再窄就没法用」的数：这一块糊上、`inert`（没换位置时糊的是外面整个中间那一格，不在这里）。 */
  paneSqueezed?: boolean;
} = {}) {
  const railInColumn = useRailInListColumn();
  const session = useSession();
  /** 协作栏和主体换没换位置（`paneSwap.ts`）：换了清单留在最左边，详情去右边那一格。只订阅这一位。 */
  const panesSwapped = usePanesSwapped();
  const currentWork = session.planWork;
  const [collapsed, setCollapsed] = useRemembered<Set<string>>("plan-timeline:collapsed", () => new Set());
  const selected = session.timeNodeId
    ? timeNodeById(currentWork, session.timeNodeId)
    : undefined;

  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /**
   * Opens every folder between the root and this row.
   *
   * A plain parent walk, not the folded frontier the chronology axis and the
   * version rail each flatten — nothing here is being collapsed into a
   * stand-in, so this is not a third copy of that.
   */
  const reveal = (id: string) => {
    const parents = new Set<string>();
    const byId = new Map(currentWork.timeNodes.map((node) => [node.id, node]));
    let current = byId.get(id)?.parentId ?? null;
    while (current && !parents.has(current)) {
      parents.add(current);
      current = byId.get(current)?.parentId ?? null;
    }
    setCollapsed((held) => new Set([...held].filter((one) => !parents.has(one))));
  };

  return (
    // The list is intrinsically narrow — short labels and a count — while the
    // detail carries wrapping prose. Letting the list take the slack stretched
    // every row across the window, so the pair is centred at a readable width
    // with the slack outside it.
    //
    // 协作栏和主体换过位置时（`paneSwap.ts`），外面这两层是 `contents`：清单留在最左边（~~320 宽~~ 共用的左栏宽，`LeftRail`），详情是
    // 右边那一格，协作栏夹在中间；居中那一手（`mx-auto max-w-[980px]`）不在了——两边是协作栏和窗口边，没有可以让的空白。
    //
    // 清单那一列 ~~`320px`~~ 是 `auto`：跟着清单自己的宽（10-12 起作者拖得动，换页跟着创作页章树走）。
    <div style={swapThroughStyle(panesSwapped)} className="min-h-0 flex-1 overflow-hidden bg-(color:--c-efeae4)">
      {/* 清单住进了列表栏（作者 11-14 批的左侧导航）：这里只剩详情那一列（`useRailInListColumn`，理由在那里）。 */}
      <div style={swapThroughStyle(panesSwapped)} className={`mx-auto grid h-full max-w-[980px] ${railInColumn ? "grid-cols-[minmax(0,1fr)]" : "grid-cols-[auto_minmax(0,1fr)]"} border-x border-(color:--c-e2d9cf)`}>
        <div data-swap-cell="rail" style={swapCellStyle("rail", panesSwapped)}>
          <TimelineList
            currentWork={currentWork}
            collapsed={collapsed}
            onToggle={toggle}
            onReveal={reveal}
          />
        </div>
        <div data-swap-cell="center" style={swapCellStyle("center", panesSwapped)}>
          <div ref={paneRef} data-pane-fit="时间轴" {...squeezeProps(paneSqueezed)} className={`${PANE_FIT_CLASS} ${SQUEEZE_CLASS}`}>
          {selected ? (
            <TimelineDetail currentWork={currentWork} node={selected} />
          ) : (
            <section className="min-h-0 flex-1 overflow-y-auto bg-(color:--c-f3eee8) px-5 pt-5 pb-5">
              {/* 一个都没有时没有可选的：不说「选一个」，说第一个从哪儿来（`TIMELINE_EMPTY_DETAIL`）。 */}
              <p className="text-[13px] leading-5 text-(color:--c-a0958a)">
                {currentWork.timeNodes.length === 0
                  ? TIMELINE_EMPTY_DETAIL
                  : "选一个时间点或文件夹，这里显示它的内容与此刻发生的事。"}
              </p>
            </section>
          )}
          </div>
        </div>
      </div>
    </div>
  );
}
