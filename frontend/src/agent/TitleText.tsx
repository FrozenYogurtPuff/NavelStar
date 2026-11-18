import { useEffect, useState, useSyncExternalStore, type HTMLAttributes } from "react";
import type { TitleChange } from "./threadTitles";

/**
 * 协作对话的标题那几个字（对话页抬头、标签栏上那个协作标签、协作主页那一条、协作对话管理那一行）。**AI 真换了标题的那一下**（`change` 同一条对话、次数往上走了）
 * 先糊后打字（作者 11-18「标题修改的时候标题栏可以加个高斯模糊，改的时候也是打字效果修改标题」，单子 order-ai-thread-title 末尾「补」②）：
 *
 * 1. 旧的那几个字糊掉、淡下去（`TITLE_BLUR_MS`，`index.css` 的 `title-blur-out`）；
 * 2. 新标题一个字一个字打出来，打完是清楚的字。一个字 `TITLE_CHAR_MS`，标题长了打得快些：打字那一段一共不过 `TITLE_TYPE_MAX_MS`。
 *
 * - 只糊这几个字所在的那一块（这一个 span）：旁边的按钮（「‹ 列表」「＋ 新对话」、标签上的 ×）不糊，照样点得了。
 * - 不是「换了」（读到的、刷新、切标签、从主页点进来、换了一条对话）：直接是那几个字，不动。
 * - 系统设了减少动态效果（`prefers-reduced-motion: reduce`）：直接换。
 * - 读屏：动的时候那几个字 `aria-hidden`，旁边一个只给读屏的 span 写最终标题——不逐字念。
 * - 动到一半又换了（全自动连跑）：直接落到最新的那个，不再动；这一块卸了（关掉、切走）就没了，再挂上就是最新的字。
 */

/** 旧标题糊掉那一段多久（毫秒；`index.css` 的 `title-blur-out` 同这个数）。 */
export const TITLE_BLUR_MS = 160;
/** 打一个字多久（毫秒）。 */
export const TITLE_CHAR_MS = 45;
/** 打字那一段最多多久（毫秒）：标题长了一个字打得快些。 */
export const TITLE_TYPE_MAX_MS = 560;

/** 打一个字隔多久：`TITLE_CHAR_MS`，长标题按 `TITLE_TYPE_MAX_MS` 摊。 */
export function typingStepMs(chars: number): number {
  return chars <= 0 ? TITLE_CHAR_MS : Math.min(TITLE_CHAR_MS, TITLE_TYPE_MAX_MS / chars);
}

const REDUCE = "(prefers-reduced-motion: reduce)";

function subscribeReduce(listener: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(REDUCE);
  query.addEventListener?.("change", listener);
  return () => query.removeEventListener?.("change", listener);
}

const readReduce = (): boolean => typeof window.matchMedia === "function" && window.matchMedia(REDUCE).matches;

/** 系统设了减少动态效果没有（跟着系统那一格变）。 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduce, readReduce, () => false);
}

type Anim = { readonly from: string; readonly to: string; readonly phase: "blur" | "type"; readonly typed: number };

const sameChange = (a: TitleChange | null, b: TitleChange | null): boolean => (a === null ? b === null : b !== null && a.id === b.id && a.n === b.n);

/** `change` 是同一条对话往上走了一次（换了一条对话、从没有到有都不算）。 */
const isChangeOf = (before: TitleChange | null, now: TitleChange | null): boolean =>
  before !== null && now !== null && before.id === now.id && now.n > before.n;

export type TitleTextProps = Omit<HTMLAttributes<HTMLSpanElement>, "children"> & {
  /** 现在该写的字（标题，没有标题时是那一处自己的退路：第一句、「对话」……）。 */
  text: string;
  /** 这条对话的标题换到第几次了（`useThreadTitle`）；没有对话是 `null`。 */
  change: TitleChange | null;
  [data: `data-${string}`]: string | undefined;
};

export function TitleText({ text, change, ...rest }: TitleTextProps) {
  const reduced = useReducedMotion();
  const [seen, setSeen] = useState<{ text: string; change: TitleChange | null }>({ text, change });
  const [anim, setAnim] = useState<Anim | null>(null);
  /*
    在渲染里判（同一拍换 state，React 当场重画这一格）：换了的那一拍就是糊着的旧字，不先闪一下新字。正在动又换了 → 直接落到最新的（`anim` 清掉）。
  */
  if (seen.text !== text || !sameChange(seen.change, change)) {
    const animate = anim === null && !reduced && seen.text !== text && isChangeOf(seen.change, change);
    setSeen({ text, change });
    setAnim(animate ? { from: seen.text, to: text, phase: "blur", typed: 0 } : null);
  }

  useEffect(() => {
    if (anim === null) return;
    // 动到一半系统那一格改成减少动态效果：直接落下。
    if (reduced) {
      setAnim(null);
      return;
    }
    if (anim.phase === "blur") {
      const timer = window.setTimeout(() => setAnim((was) => (was === null ? null : { ...was, phase: "type", typed: 0 })), TITLE_BLUR_MS);
      return () => window.clearTimeout(timer);
    }
    const total = Array.from(anim.to).length;
    if (anim.typed >= total) {
      setAnim(null);
      return;
    }
    const timer = window.setTimeout(() => setAnim((was) => (was === null ? null : { ...was, typed: was.typed + 1 })), typingStepMs(total));
    return () => window.clearTimeout(timer);
  }, [anim, reduced]);

  if (anim === null) return <span {...rest}>{text}</span>;
  const shown = anim.phase === "blur" ? anim.from : Array.from(anim.to).slice(0, anim.typed).join("");
  return (
    <span {...rest} data-title-anim={anim.phase}>
      <span
        aria-hidden="true"
        data-title-shown=""
        data-title-typed={anim.phase === "type" ? String(anim.typed) : undefined}
        className={`inline-block max-w-full overflow-hidden text-ellipsis whitespace-nowrap align-top ${anim.phase === "blur" ? "title-blur-out" : ""}`}
      >
        {shown}
      </span>
      <span className="sr-only">{text}</span>
    </span>
  );
}
