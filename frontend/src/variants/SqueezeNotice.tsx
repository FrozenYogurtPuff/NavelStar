import { useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";

/**
 * 挤窄糊上的那一格，正中叠一张不糊的小牌子，说为什么糊、怎么恢复（作者 10-06：「在因为大小缩小而虚化玻璃的界面上标明当前区域显示
 * 不下，请放大以恢复显示」）。糊本身在 `centerSqueeze.ts`（`inert` + `blur`，内容照旧挂着），这里只管那张牌子。
 *
 * - **一处管全部**：牌子不由各页自己摆，这一层看着页面上所有带 `data-squeezed` 的那几块（`squeezeProps` 给的），一块一张。正文 /
 *   故事计划 / 世界观那一块、换过位置后在中间的协作栏，今天挂了 `squeezeProps` 的地方全都有；以后谁再挂，牌子自己就来，不用记得补。
 * - **牌子在被糊的那一块外面**：portal 到 `<body>`、`fixed` 叠在那一块的位置上。放进那一块里面会跟着一起糊、一起 `inert`。那一块
 *   是看得见的那一格本身（`centerSqueeze.ts` 的规矩），所以它的框就是看得见的那一截，正中就是那一截的正中。
 * - **不挡拖线**：整层 `pointer-events-none`——作者正要把那一格拖宽回来，分隔线就在牌子旁边。
 * - **跟糊同一帧出现、同一帧消失**：糊是 `ResizeObserver` 回调里 `flushSync` 当场提交的；`data-squeezed` 一变，`MutationObserver`
 *   在同一个微任务检查点里回调，这里再 `flushSync` 一次——都在这一帧画之前。位置在挂上那一下（布局效果里）量，之后那一块挪了 / 变宽窄了
 *   每帧跟着量。
 * - **读屏念一次**：牌子是 `role="status"`，糊上那一下挂上、念一次；之后只是挪位置，字不变，不会每帧念。
 * - **`data-squeeze-quiet` 的那一块不摆**：它旁边另有一块一起糊着、牌子摆在那一块上（大纲换到右边时顶上那条抬头，细细一条，摆不下也
 *   用不着第二张）。
 * - ~~只给最外面那一块（糊着的里面还有一块糊着只摆外面那张）~~：今天没有套着糊的——中间那一格和右边那一块、总览和那一块，都是「换没换
 *   位置」二选一（`fit.squeezed && panesSwapped` / `&& !panesSwapped`），变异拆掉那一道一条测试都不红。走不到的分支不留；真有一天套着
 *   糊，里面那一块也会有一张（各自叠在各自那一块上，不会糊、不会挡拖线）。
 */
/*
  牌子上就这一句，一字不改（作者 10-06 改定：「这一块太窄，显示不下；拖宽这一栏或把窗口放大，就会恢复 -> 拓宽本栏宽度以完整显示」）。
  ~~主句「这一块太窄，显示不下」+ 副句「拖宽这一栏或把窗口放大，就会恢复」~~：作者改成一句，不再分主副。
*/
export const SQUEEZE_NOTICE = "拓宽本栏宽度以完整显示";

/** 此刻该摆牌子的那几块：带 `data-squeezed`、不安静。按页面上的先后。 */
function veiledNow(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-squeezed]:not([data-squeeze-quiet])")];
}

const sameList = (a: readonly HTMLElement[], b: readonly HTMLElement[]) =>
  a.length === b.length && a.every((one, at) => one === b[at]);

/** 这一次变动跟「哪一块糊着」有没有关系：`data-squeezed` 本身变了，或者带着它的那一块整个挂上 / 卸下。 */
function touchesVeils(records: readonly MutationRecord[]): boolean {
  const carries = (node: Node) =>
    node instanceof HTMLElement && (node.hasAttribute("data-squeezed") || node.querySelector("[data-squeezed]") !== null);
  return records.some(
    (record) =>
      record.type === "attributes" ||
      [...record.addedNodes].some(carries) ||
      [...record.removedNodes].some(carries),
  );
}

export function SqueezeNotices() {
  const [targets, setTargets] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const sync = () => {
      const next = veiledNow();
      setTargets((current) => (sameList(current, next) ? current : next));
    };
    const observer = new MutationObserver((records) => {
      if (touchesVeils(records)) flushSync(sync);
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-squeezed", "data-squeeze-quiet"],
    });
    sync();
    return () => observer.disconnect();
  }, []);
  return (
    <>
      {targets.map((target) => (
        <SqueezeNotice key={keyOf(target)} target={target} />
      ))}
    </>
  );
}

const keys = new WeakMap<HTMLElement, number>();
let nextKey = 0;
function keyOf(target: HTMLElement): number {
  let key = keys.get(target);
  if (key === undefined) {
    key = (nextKey += 1);
    keys.set(target, key);
  }
  return key;
}

type Box = { left: number; top: number; width: number; height: number };

function boxOf(target: HTMLElement): Box {
  const rect = target.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

const sameBox = (a: Box | null, b: Box) =>
  a !== null && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

/** 一块糊着的那一格上那一张。 */
function SqueezeNotice({ target }: { target: HTMLElement }) {
  const [box, setBox] = useState<Box | null>(null);
  const boxRef = useRef<Box | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      if (!target.isConnected) return;
      const next = boxOf(target);
      if (sameBox(boxRef.current, next)) return;
      boxRef.current = next;
      setBox(next);
    };
    measure();
    /*
      之后每帧量一次：那一块被拖窄 / 拖宽、跟着换位置挪了，牌子跟着。只在糊着的时候跑（牌子挂着才有这一圈），一帧量一个矩形，便宜。
    */
    let frame = window.requestAnimationFrame(function follow() {
      measure();
      frame = window.requestAnimationFrame(follow);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [target]);
  if (box === null || !target.isConnected) return null;
  return createPortal(
    <div
      data-squeeze-notice=""
      className="pointer-events-none fixed z-30 grid place-items-center p-2"
      style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
    >
      <div
        role="status"
        aria-live="polite"
        // 中间那一格最窄时只剩 200 来宽：内边距收紧到这一句在 200 里放得下一行；再窄折行时 `text-balance` 两行折得一样长，不在第二行
        // 只剩一个「示」。
        className="max-w-[min(18rem,100%)] text-balance rounded-xl border border-(color:--c-e2d8cc) bg-(color:--c-fffdf9)/95 px-3 py-2.5 text-center text-[13.5px] font-medium leading-5 text-(color:--c-4f4842) shadow-[0_8px_24px_var(--c-r73-58-43-0_14)]"
      >
        {SQUEEZE_NOTICE}
      </div>
    </div>,
    document.body,
  );
}
