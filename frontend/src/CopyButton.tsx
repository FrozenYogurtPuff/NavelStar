import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { copyText } from "./copy";

/**
 * 「复制全部」那一颗（作者 10-28：「所有的卡片，所有交接单，所有的用户气泡右下角，所有的AI回答右下角，所有正文工具栏，都要添加一个复制全部的icon 类似这样，
 * 允许用户快速复制内容」；单子 order-fe-copy-everywhere）。**各处都是这一颗**：提议卡卡头、交接单表头、作者气泡、AI 回答底下、正文工具栏、历史版本里每一处改动。
 *
 * - 图标照作者那张截图：两个叠着的圆角方块，线条，粗细同交接单抬头那颗放大图标（`FullscreenIcon`，1.5）——两颗挨着摆。
 * - 28×28 可点区（`QUIET_ICON_BUTTON`）：平时淡色、一直看得见（不靠悬停），悬停 / 焦点加深、带浅底。
 * - 名字（`aria-label` / `title`）是「复制」加复制的是什么（「复制这条提议」「复制本章全文」）。
 * - 点了复制成纯文本（`copyText`）：成了图标换成 ✓、名字换成「已复制」，约 1.5 秒回去；不成换成 ✕、「复制失败」，同样回去。不弹框。
 * - 要复制的字点的那一刻才取（`text`）：正文工具栏那一颗要的是此刻屏幕上的全文（含没存下去的字），不是挂上那一刻的。
 * - 点它不冒泡：它多半长在一块点了会展开 / 收起的东西上（提议卡、交接单卡），复制不是展开。
 */

/** 淡色按钮那一档的颜色：平时淡、悬停 / 焦点加深带浅底。图标那一档和字那一档共用。 */
const QUIET_INK =
  "rounded-md text-(color:--c-a0958a) transition hover:bg-(color:--c-f1e7d6) hover:text-(color:--c-3f3934) focus-visible:bg-(color:--c-f1e7d6) focus-visible:text-(color:--c-3f3934) focus-visible:outline-none";

/** 这一类淡色图标按钮的样子（交接单抬头那颗放大图标、提议卡卡头的 ↗ 同一档）。不含外边距：各处按自己那一行对齐。 */
export const QUIET_ICON_BUTTON = `inline-grid h-7 w-7 shrink-0 place-items-center ${QUIET_INK}`;

/**
 * 同一档、上面是几个字的那一种（AI 回答底下「设定 / 原始」，单子 order-persona-3b）：和图标那一档同高（28px）、字不换行、宽度跟着字走（最窄也是 28px）。
 * 字后面可以跟一颗线条图标（`CycleIcon`），中间留 4px；悬停 / 焦点那一块浅底是整颗按钮的，字和图标一起盖住。
 */
export const QUIET_TEXT_BUTTON = `inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap px-1.5 ${QUIET_INK}`;

/** ✓ / ✕ 停多久再换回复制图标。 */
export const COPY_FEEDBACK_MS = 1500;

export const COPIED_LABEL = "已复制";
export const COPY_FAILED_LABEL = "复制失败";

type CopyState = "idle" | "copied" | "failed";

export function CopyButton({
  text,
  label,
  className = "",
  look = QUIET_ICON_BUTTON,
}: {
  text: () => string;
  label: string;
  className?: string;
  /** 按钮那一档的样子：缺省 28×28 淡色那一档；正文工具栏里换成那一排的 36×36（`TOOLBAR_ACTION_CLASS`），同一排一样宽。 */
  look?: string;
}) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const copy = async (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const copied = await copyText(text());
    if (!alive.current) return;
    setState(copied ? "copied" : "failed");
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setState("idle");
    }, COPY_FEEDBACK_MS);
  };

  const name = state === "copied" ? COPIED_LABEL : state === "failed" ? COPY_FAILED_LABEL : label;
  const ink = state === "copied" ? "!text-(color:--c-2f7d55)" : state === "failed" ? "!text-(color:--c-a66060)" : "";
  return (
    <button
      type="button"
      data-copy-button=""
      data-copy-state={state}
      aria-label={name}
      title={name}
      className={`${look} ${ink} ${className}`}
      onClick={(event) => void copy(event)}
    >
      <CopyIcon state={state} />
    </button>
  );
}

/** 两个叠着的圆角方块（后面那一块只露左上那一截）；成了是 ✓，不成是 ✕。16×16，线宽 1.5（同 `FullscreenIcon`）。 */
function CopyIcon({ state }: { state: CopyState }) {
  return (
    <LineIcon name={state === "copied" ? "copied" : state === "failed" ? "copy-failed" : "copy"}>
      {state === "copied" ? (
        <path d="M3.2 8.6l3.1 3.1 6.5-7.4" />
      ) : state === "failed" ? (
        <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
      ) : (
        <>
          <rect x="5.5" y="5.5" width="9" height="9" rx="1.6" />
          <path d="M3.1 10.5A1.6 1.6 0 0 1 1.5 8.9V3.1A1.6 1.6 0 0 1 3.1 1.5h5.8a1.6 1.6 0 0 1 1.6 1.6" />
        </>
      )}
    </LineIcon>
  );
}

/**
 * 粘贴：一块剪贴板（板子 + 顶上夹子），照复制那一颗的画法画——同一个 16×16、线宽 1.5、圆角 1.6，两颗在正文工具栏里挨着摆，是一套（作者 10-29：「复制和粘贴
 * 位置改到最后，icon也用新的」；~~字符 ⧈~~）。板子顶边在夹子中腰断开，夹子压在上面。
 */
export function PasteIcon() {
  return (
    <LineIcon name="paste">
      <path d="M10.5 2.75h1.4a1.6 1.6 0 0 1 1.6 1.6v8.55a1.6 1.6 0 0 1-1.6 1.6H4.1a1.6 1.6 0 0 1-1.6-1.6V4.35a1.6 1.6 0 0 1 1.6-1.6h1.4" />
      <rect x="5.5" y="1.5" width="5" height="2.5" rx="0.8" />
    </LineIcon>
  );
}

/**
 * 循环（切换），扁的那一种（作者 11-13「原始和设定两个字后面再加个循环（切换）icon 一体吧，就是有两个箭头的那种，表示这整个是clickable的」，
 * 补 2「有没有扁一点的切换icon」+ 参考图 `orders/ref/persona3b-flat-switch-icon.png`，补 3「太扁了啊，稍微高一点」；单子 order-persona-3b）。
 * ~~两道弯箭头围成一圈~~：换成扁的；~~横线间距 4.5、高是宽的 55%~~（f23e993，太扁）：拉高到 3/4。
 * - 上下两道横线（y=4.75 / 11.25，间距 6.5）：上面那道箭头朝右，下面那道箭头朝左；上面那道的左端、下面那道的右端各自圆弯向另一道
 *   （半径 3、约 80°），不接上、和对面箭头的斜笔之间留口。
 * - 宽比高大但不方：不含线宽横 13.5、竖 10（高约为宽的 3/4），含线宽横 15、竖 11.5。两道以中心点对称。
 * - 照复制那一颗的画法画：同一个 16×16、线宽 1.5、同颜色，线条不填充；箭头是两笔折线（上下各 1.75）。
 * AI 回答底下「设定 / 原始」那颗按钮里、字后面那一颗；两种状态同一颗，不转、不翻。
 */
export function CycleIcon() {
  return (
    <LineIcon name="cycle">
      <path d="M1.55 7.23A3 3 0 0 1 4.5 4.75H14.75" />
      <path d="M13 3L14.75 4.75 13 6.5" />
      <path d="M14.45 8.77A3 3 0 0 1 11.5 11.25H1.25" />
      <path d="M3 9.5L1.25 11.25 3 13" />
    </LineIcon>
  );
}

/** 这一套线条图标的那一层框：16×16、线条、线宽 1.5、圆头圆角，`data-icon` 记是哪一个。 */
function LineIcon({ name, children }: { name: string; children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      data-icon={name}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
    >
      {children}
    </svg>
  );
}
