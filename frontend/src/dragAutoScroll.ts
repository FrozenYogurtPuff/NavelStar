/**
 * 拖节拍（起止把手、正文上拖范围）拖到正文滚动区的上 / 下沿，正文跟着滚（作者 10-06：「节拍编辑模式中，向上、向下拖动超出边界的
 * 时候，需要跟着滚动」）。
 *
 * - **挨着边多近开始滚**：滚动区上 / 下沿往里 `AUTOSCROLL_EDGE` 以内，或者干脆拖出了滚动区。
 * - **越靠边越快、越出界越快，有上限**：压在边线那一刻每秒 `AUTOSCROLL_BASE_SPEED`，再往外按比例加，到 `AUTOSCROLL_MAX_SPEED`
 *   封顶。按**时间**算（像素 / 秒），不按帧算：120Hz 的屏不该比 60Hz 的滚得快一倍。
 * - **鼠标不动也要接着滚**：一个 `requestAnimationFrame` 循环从按下转到松手，每一帧自己看指针压没压在边上——~~只在
 *   pointermove 里滚一下~~，指针停在边上不动就一下都不滚了。
 * - **滚了就重算落点**：内容在不动的指针底下挪走了，把手要跟着落到指针现在压着的那一段（`onEdgeFrame`）；不重算的话把手和
 *   指针脱节，松手时落在的是滚之前那一段。
 * - **停**：调用方在松手 / 取消 / 失去指针捕获时调回来的那个函数。
 *
 * **两处共用这一份**（10-06 起）：拖节拍（`PlainTextManuscript`），和故事线大纲里拖节点（`outline/OutlineWorkbench` 的拖动）。
 * ~~文件原来叫 `beatDragAutoScroll.ts`~~——大纲转正式版时改成中性的名字，免得下一处要用的人以为它只管节拍、再写一份。
 */

/** 挨着滚动区上 / 下沿多近（px）开始自动滚。 */
export const AUTOSCROLL_EDGE = 48;
/** 指针正好压在滚动区边线上时每秒滚多少像素；往外每多一个 `AUTOSCROLL_EDGE` 再加这么多。 */
export const AUTOSCROLL_BASE_SPEED = 600;
/** 每秒最多滚多少像素。 */
export const AUTOSCROLL_MAX_SPEED = 2400;
/** 两帧之间最多按多久算：切走标签页再回来，rAF 隔了几秒才转一帧，不能一口气滚出去几屏。 */
const MAX_FRAME_MS = 50;

/**
 * 指针在 `pointerY`（client 坐标）、滚动区上下沿在 `top` / `bottom` 时，每秒该滚多少像素：负数往上、正数往下、0 不滚。
 * 从进了那一条 `AUTOSCROLL_EDGE` 宽的带子起按深度线性加速：带子里侧边线上 0，滚动区边线上 `AUTOSCROLL_BASE_SPEED`，出界越远越快。
 */
export function autoScrollSpeed(pointerY: number, top: number, bottom: number): number {
  const intoTop = top + AUTOSCROLL_EDGE - pointerY;
  const intoBottom = pointerY - (bottom - AUTOSCROLL_EDGE);
  // 滚动区矮到两条带子叠在一起时，看离哪一边更近。
  if (intoTop > 0 && intoTop >= intoBottom) {
    return -Math.min(AUTOSCROLL_MAX_SPEED, (intoTop / AUTOSCROLL_EDGE) * AUTOSCROLL_BASE_SPEED);
  }
  if (intoBottom > 0) {
    return Math.min(AUTOSCROLL_MAX_SPEED, (intoBottom / AUTOSCROLL_EDGE) * AUTOSCROLL_BASE_SPEED);
  }
  return 0;
}

/**
 * 开始一轮拖动的自动滚动，回一个「停」。
 *
 * `container` 是滚的那一层；`viewport` 回它此刻**看得见**的上下沿（client 坐标）——不一定是它自己的矩形：创作页底下浮着协作栏，
 * 正文下半截被它盖着，作者眼里正文的下沿是协作栏的上沿（`PlainTextManuscript` 扣掉 `--collab-dock-space`）。
 * `pointer` 回指针最后一次在哪（拖动那一侧在按下、每个 pointermove 里记下来）；`onEdgeFrame` 在指针压在边上的每一帧、滚过之后
 * 调一次——拿同一个指针位置按新的滚动位置重算落点。拖到了头（滚不动了）也照样调：指针拖出滚动区外时，落点要落在看得见的最边
 * 上那一段。
 */
export function startAutoScroll({
  container,
  viewport,
  pointer,
  onEdgeFrame,
}: {
  container: HTMLElement;
  viewport: () => { top: number; bottom: number };
  pointer: () => { x: number; y: number } | null;
  onEdgeFrame: () => void;
}): () => void {
  let frame: number | null = null;
  let previous: number | null = null;
  // 不满一像素的零头攒着，下一帧接着算：慢速时每帧只该挪零点几像素，直接取整就一直是 0。
  let carry = 0;
  const tick = (now: number) => {
    const elapsed = previous === null ? 1000 / 60 : Math.min(MAX_FRAME_MS, Math.max(0, now - previous));
    previous = now;
    const at = pointer();
    const box = viewport();
    const speed = at === null ? 0 : autoScrollSpeed(at.y, box.top, box.bottom);
    if (speed === 0) {
      carry = 0;
    } else {
      carry += (speed * elapsed) / 1000;
      const step = Math.trunc(carry);
      carry -= step;
      if (step !== 0) container.scrollTop += step;
      onEdgeFrame();
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };
}
