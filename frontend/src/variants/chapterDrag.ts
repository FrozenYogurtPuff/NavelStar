import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

/**
 * 在创作页左栏那棵结构树里**按住一章拖**，换顺序、换卷（作者 2026-09-30：「在侧边栏cursor移动到章节左侧的 · 附近时会变成可移动
 * 光标，此时按住章节拖动可以更换顺序（有虚影+插入线提示位置），松手后插入；也可以拖动到其它卷中」）。
 *
 * 这一层只管指针：从哪按下、拖到了哪、松手落在哪一组的哪一章前面。落下去之后那一组的新顺序由调用方算（`chapterOrderAfterDrop`），
 * 写走 `session.relocateChapter`（`PUT /chapters/{id}/location`，采纳「挪章」提议走的也是它）。
 *
 * ## 树上认的几个记号（`VariantAWrite` 的 `StructureTree` 画的）
 *
 * - `data-tree-group`：一组（一卷，或「未分卷」），`data-group-volume` 是卷 id（空串 = 未分卷）；
 * - `data-tree-head`：那一组的抬头那一行（卷名 / 「未分卷」）——指着它就是「放进这一卷末尾」；
 * - `data-chapter-block`：一章那一整块（那一行 + 当前章展开的节拍），值是章 id；`data-chapter-row` 是块里那一行本身；
 * - `data-tree-tail`：那一组末尾「＋ 添加章」那一行——也算「这一组末尾」。
 *
 * 落点按指针的**坐标**算（量这几样的矩形），不看指针下面是哪个元素：拖动时指针被捕获在按下的那一小块上，别的行收不到悬停。
 *
 * ## 手感
 *
 * - 按下去要挪出 `DRAG_THRESHOLD` 才算开始拖；没挪到就松手，是那颗按钮原来那一下（切章 / 收节拍），一个字节都不变。
 * - 按下就 `preventDefault`：浏览器不从这里起划选（拖的路上不会选中正文的字），也不把焦点从正文挪走（正文里的光标还在原处）。
 *   同 `ResizeHandle`，拖动时 `<body>` 上写 `user-select: none` 和抓手光标、捕获指针，松手、Esc、卸载都撤干净。
 * - 指针贴着树的上下沿（`EDGE` 以内）树自己滚：作者那本书三百章，拖到别的卷去得能滚过去。
 * - 指针出了这棵树（左右越界）落点就是「不挪」：松手什么都不写。两组之间那点空隙里落点不变，免得插入线在两组之间来回跳。
 * - Esc：放弃这一次拖动，一笔不写。这一下吞掉，不再往下传（Esc 在这一页上还管着别的事，拖动那一刻它只该管拖动）。
 */

/** 按下之后挪出这么远才算开始拖（px）。 */
export const DRAG_THRESHOLD = 4;
/** 指针离树的上下沿这么近时树自己滚（px）。 */
const EDGE = 32;
/** 贴边自动滚每一帧最多滚多少（px）。 */
const EDGE_SPEED = 14;

export type ChapterDropTarget = {
  /** 落进哪一组：卷 id；`null` = 「未分卷」。 */
  readonly volumeId: string | null;
  /** 排在哪一章前面；`null` = 那一组末尾。 */
  readonly beforeId: string | null;
  /** 插入线画在树的内容里多高（px，从内容顶上量，含已经滚过去的那一截）。 */
  readonly lineTop: number;
  /** 指着的是一组的抬头那一行（「放进这一卷末尾」）：那一组的 key（`data-tree-group`），那一行亮一下；指着章那几行时是 `null`。 */
  readonly header: string | null;
};

export type ChapterDrag = {
  readonly chapterId: string;
  /** 这一刻松手会落在哪儿；`null` = 指针不在这棵树上，松手就是不挪。 */
  readonly target: ChapterDropTarget | null;
};

/**
 * 指针在 `(x, y)` 时松手会落在哪儿。`null`：出了这棵树；`undefined`：在两组之间的空隙、或一组里不是章也不是抬头的地方（live 的
 * 绿影行），落点不变。
 */
export function dropTargetAt(tree: HTMLElement, x: number, y: number): ChapterDropTarget | null | undefined {
  const box = tree.getBoundingClientRect();
  if (x < box.left || x > box.right) return null;
  const inside = (rect: DOMRect) => y >= rect.top && y < rect.bottom;
  const offset = (edge: number) => edge - box.top + tree.scrollTop;
  for (const group of tree.querySelectorAll<HTMLElement>("[data-tree-group]")) {
    if (!inside(group.getBoundingClientRect())) continue;
    const volumeId = group.dataset.groupVolume === undefined || group.dataset.groupVolume === "" ? null : group.dataset.groupVolume;
    const head = group.querySelector<HTMLElement>("[data-tree-head]");
    const blocks = [...group.querySelectorAll<HTMLElement>("[data-chapter-block]")];
    const last = blocks.at(-1) ?? head;
    const end = (header: string | null): ChapterDropTarget => ({
      volumeId,
      beforeId: null,
      header,
      lineTop: offset((last ?? group).getBoundingClientRect().bottom),
    });
    if (head !== null && inside(head.getBoundingClientRect())) return end(group.dataset.treeGroup ?? null);
    for (const [index, block] of blocks.entries()) {
      const rect = block.getBoundingClientRect();
      if (!inside(rect)) continue;
      // 上半截：排在这一章前面；下半截（连同它展开的节拍那一片）：排在它后面，也就是下一章前面。
      const row = block.querySelector<HTMLElement>("[data-chapter-row]")?.getBoundingClientRect() ?? rect;
      if (y < (row.top + row.bottom) / 2) {
        return { volumeId, beforeId: block.dataset.chapterBlock ?? null, header: null, lineTop: offset(rect.top) };
      }
      const next = blocks[index + 1];
      if (next === undefined) return end(null);
      return {
        volumeId,
        beforeId: next.dataset.chapterBlock ?? null,
        header: null,
        lineTop: offset(next.getBoundingClientRect().top),
      };
    }
    const tail = group.querySelector<HTMLElement>("[data-tree-tail]");
    if (tail !== null && inside(tail.getBoundingClientRect())) return end(null);
    return undefined;
  }
  return undefined;
}

const sameTarget = (a: ChapterDropTarget | null, b: ChapterDropTarget | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.volumeId === b.volumeId &&
    a.beforeId === b.beforeId &&
    a.header === b.header &&
    a.lineTop === b.lineTop);

export function useChapterDrag({
  treeRef,
  canDrag,
  onDrop,
}: {
  treeRef: RefObject<HTMLDivElement | null>;
  /** 这一章此刻拖不拖得动（live 画着影子、这一章冻着就不行）。按下那一刻问一次。 */
  canDrag: (chapterId: string) => boolean;
  /** 松手、落点在树上：交给调用方去算新顺序、去写。 */
  onDrop: (chapterId: string, target: ChapterDropTarget) => void;
}) {
  const [drag, setDrag] = useState<ChapterDrag | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const ghost = useRef<HTMLElement | null>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  /** 这一次拖完之后紧跟着来的那一下 `click`（指针被捕获在按下那一块上，它落在那颗按钮上）不许当成「点了这一章」。 */
  const dropped = useRef(false);
  /** 正在拖的那一次怎么收场（撤监听、撤 `<body>` 上那两笔、停自动滚）。卸载时也要调，不然整个应用从此选不中字。 */
  const teardown = useRef<(() => void) | null>(null);
  useEffect(() => () => teardown.current?.(), []);

  const placeGhost = () => {
    const node = ghost.current;
    if (node !== null) node.style.transform = `translate(${pointer.current.x + 14}px, ${pointer.current.y - 14}px)`;
  };
  /** 跟着指针走的那一行半透明的章：挂上那一刻摆到指针旁边，之后每一下 `pointermove` 直接改它的位置，不经 React 重画。 */
  const ghostRef = useCallback((node: HTMLElement | null) => {
    ghost.current = node;
    placeGhost();
  }, []);

  const begin = (chapterId: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || teardown.current !== null || !canDrag(chapterId)) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const start = { x: event.clientX, y: event.clientY };
    pointer.current = start;
    let started = false;
    let target: ChapterDropTarget | null = null;
    let frame: number | null = null;

    const aim = () => {
      const tree = treeRef.current;
      if (tree === null) return;
      const hit = dropTargetAt(tree, pointer.current.x, pointer.current.y);
      if (hit === undefined || sameTarget(hit, target)) return;
      target = hit;
      setDrag({ chapterId, target });
    };
    const edgeScroll = () => {
      frame = null;
      const tree = treeRef.current;
      if (tree === null || !started) return;
      const box = tree.getBoundingClientRect();
      const { x, y } = pointer.current;
      if (x < box.left || x > box.right) return;
      const depth = y < box.top + EDGE ? y - (box.top + EDGE) : y > box.bottom - EDGE ? y - (box.bottom - EDGE) : 0;
      if (depth === 0) return;
      const before = tree.scrollTop;
      tree.scrollTop += Math.sign(depth) * Math.min(EDGE_SPEED, Math.max(2, Math.abs(depth) / 2));
      if (tree.scrollTop === before) return;
      aim();
      frame = requestAnimationFrame(edgeScroll);
    };
    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== pointerId) return;
      pointer.current = { x: moved.clientX, y: moved.clientY };
      if (!started) {
        if (Math.hypot(moved.clientX - start.x, moved.clientY - start.y) < DRAG_THRESHOLD) return;
        started = true;
        if (typeof handle.setPointerCapture === "function") handle.setPointerCapture(pointerId);
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        setDrag({ chapterId, target: null });
      }
      placeGhost();
      aim();
      if (frame === null) frame = requestAnimationFrame(edgeScroll);
    };
    const end = (drop: boolean) => {
      teardown.current?.();
      if (!started) return;
      // 紧跟着的那一下 `click` 同步派发在这一轮里；下一轮放开。
      dropped.current = true;
      window.setTimeout(() => {
        dropped.current = false;
      }, 0);
      setDrag(null);
      if (drop && target !== null) onDropRef.current(chapterId, target);
    };
    const up = (released: PointerEvent) => {
      if (released.pointerId === pointerId) end(true);
    };
    const cancel = (cancelled: PointerEvent) => {
      if (cancelled.pointerId === pointerId) end(false);
    };
    const key = (pressed: KeyboardEvent) => {
      if (pressed.key !== "Escape") return;
      pressed.preventDefault();
      pressed.stopPropagation();
      end(false);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("keydown", key, true);
    teardown.current = () => {
      teardown.current = null;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("keydown", key, true);
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      if (typeof handle.hasPointerCapture === "function" && handle.hasPointerCapture(pointerId)) {
        handle.releasePointerCapture(pointerId);
      }
      if (started) {
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
      }
    };
  };

  return {
    /** 正在拖的是哪一章、落点在哪；没在拖是 `null`（按下了但还没挪出门槛也是 `null`）。 */
    drag,
    /** 章那一行最左边那一小块（「·」/ ▼）的 `onPointerDown`。 */
    begin,
    ghostRef,
    /** 这一下 `click` 是不是刚拖完松手带出来的（是就别当成点了这一章）。 */
    justDropped: () => dropped.current,
  };
}
