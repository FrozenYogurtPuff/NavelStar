import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFoldAnchor } from "./foldAnchor";
import { BOX_STACK_GAP, LaidSpan, markNewlines } from "../diffMarks";
import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from "react";
import {
  CLAMP_SHOW_LINES,
  DIFF_SIDE,
  cardLayout,
  diffChars,
  diffParagraphs,
  diffShape,
  diffText,
  foldUnchanged,
  isLongChange,
  laidParts,
  longChangeSummary,
  markClass,
  type DiffLayout,
  type DiffPart,
  type DiffPiece,
  type LaidPart,
} from "../diff";

/**
 * 文本族提议的「前→后」—— 协作栏换成原型 D 之后的画法（B3，`design.md` §4.1）。
 *
 * 只管**画**：判定、按钮、写入口径都在 `ChangeListPanel` 的 `Item` 里，一个字没动（D1）。结构族照旧是
 * `FieldRows` 的逐字段一行（D6），不走这里。
 *
 * - **逐字还是上下对照**：~~默认按判据对整条改动自动选（`diffLayout`，BRIEF「D · 改动卡太碎就改成上下对照」）~~ 作者 10-07 起默认
 *   （自动）按段、按句排，和改动预览同一份（`diffParagraphs` / `laidParts`）：只一句碎就只那一句先红后绿、就地在段里，挨着的几句并成
 *   一块，别的逐字；改过的每一段都整段碎才照旧整条上下对照（`cardLayout`）。右上角一个很轻的「逐字 / 对照」切换，**手动点了就是整条**：
 *   「逐字」整条逐字交错、「对照」整条原文在上改后在下；作者切过的那张卡记在本页上（D7），刷新才清。
 * - **长改动**（`isLongChange`：改动超过 200 字，或全部摊开排出来超过 12 行）：顶上一行摘要，原文、修改后各露前
 *   4 行、末尾渐隐，逐字模式里没改的长段收成「…未改 N 字…」，底下「在正文里看」（只在够得到正文的那几条上，
 *   D5）和「展开全文 / 收回」（D8）。不是长改动就整张摊开，什么都不加。
 * - 裁切一律 `overflow: clip`，不用 `hidden`（D37）：`hidden` 的盒子会被聚焦、`scrollIntoView` 滚走里面的字。
 *
 * **这一块里的每一颗按钮都拦住冒泡**：整张卡是「点这一条就在正文上看」的点击区（`Item` 的 `<li>`），切一下
 * 「对照」、点开一段「…未改 N 字…」都不该顺手把正文换掉。道理同 `ChangeListPanel` 的 `stopRow`。
 */

/** 「在正文里看」那条路：亮着没有、点一下。够不到正文的那几条传 `null`（D5）。 */
export type TextPreview = { readonly previewing: boolean; readonly toggle: () => void };

/**
 * 作者手动切过「逐字 / 对照」的那几张卡。记在这一页上，不在卡自己的状态里：卡会被卸掉重挂（协作栏切页签、
 * 导航条跳转、清单热刷新），状态跟着没了，作者切过的就又被判据翻回去（D7）。刷新页面才清。
 */
const chosenLayout = new Map<string, DiffLayout>();

/** 正文的字样，同改之前侧栏那一段（`font-serif text-[15px] leading-7`）。 */
const PARAGRAPH = "whitespace-pre-wrap break-words font-serif text-[15px] leading-7 text-(color:--c-5a5149)";
/**
 * 已处理那张卡压暗时的字色（作者 2026-09-23：「可以颜色是dim的或者是灰色的表示已经应用或拒绝」）。字样一格不变，
 * 只把字降到灰；红绿走 `markClass` 的淡那一档（和 live 胶囊「已应用」淡画同一组色值）。
 */
const PARAGRAPH_FAINT = "whitespace-pre-wrap break-words font-serif text-[15px] leading-7 text-(color:--c-9a938c)";
/** 读不出行高时按这个算：`leading-7` 就是 28px。 */
const FALLBACK_LINE_HEIGHT = 28;
const FADE = "linear-gradient(to bottom, black 55%, transparent)";
/**
 * 上下对照里只轻标差异、不画删除线（BRIEF：交错看不懂正是因为删除线和新字挤在一起）。带上是哪一侧（`DIFF_SIDE`）：显示新版 / 旧版时底色跟着
 * 变淡（`diffView.css`）——「原文」「修改后」那两整块另挂 `before` / `after`，藏的是整块。
 */
const STACK_REMOVED = `${DIFF_SIDE.removed} rounded bg-(color:--c-f6e0e0)`;
const STACK_ADDED = `${DIFF_SIDE.added} rounded bg-(color:--c-dff0e2)`;
/** 同上两格的淡那一档：底色压到四成，同 `markClass` 的 `faint`。 */
const STACK_REMOVED_FAINT = `${DIFF_SIDE.removed} rounded bg-(color:--c-f6e0e0)/40`;
const STACK_ADDED_FAINT = `${DIFF_SIDE.added} rounded bg-(color:--c-dff0e2)/40`;

function lineHeightOf(element: Element): number {
  return Number.parseFloat(getComputedStyle(element).lineHeight) || FALLBACK_LINE_HEIGHT;
}

function stop(run: () => void) {
  return (event: ReactMouseEvent) => {
    event.stopPropagation();
    run();
  };
}

/**
 * 这张卡的正文**全部摊开**排出来一共几行——判长改动用的。
 *
 * 量的是一份临时拼出来、量完就拿掉的副本：卡上那份收起来、折起来之后就矮了，拿它量会在「长 → 收起 → 不长 →
 * 摊开 → 长」之间来回跳。副本不常驻在页面上：常驻的话屏幕阅读器和按字找元素的测试都会读到第二份同样的字。
 * 宽度一变（`ResizeObserver`）就重量。
 */
function useMeasuredLines(bodyRef: RefObject<HTMLDivElement | null>, paragraphs: readonly string[]): number {
  const [lines, setLines] = useState(0);
  // 键就是这几段本身：段落里什么字都可能有，拿哪个字当分隔符都会切错，所以整组序列化。
  const key = JSON.stringify(paragraphs);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body === null) return;
    const texts = JSON.parse(key) as string[];
    const measure = () => {
      // 藏着的时候量到的不算（同 `CollabRound` 的 `FoldText`，B8-5）：看目录、只读那一条时正在说的那一条是 `hidden`，
      // 量出来是 0 行，拿它判「不长」就把长改动摊成全文；回来那一帧先摊开、下一帧再收回去，读的位置被滚动锚点挪走。
      if (body.closest("[hidden]") !== null) return;
      const meter = document.createElement("div");
      meter.setAttribute("aria-hidden", "true");
      meter.style.cssText = "position:absolute;left:0;right:0;top:0;visibility:hidden;pointer-events:none";
      for (const text of texts) {
        const paragraph = document.createElement("p");
        paragraph.className = PARAGRAPH;
        paragraph.textContent = text;
        meter.appendChild(paragraph);
      }
      body.appendChild(meter);
      let total = 0;
      for (const paragraph of meter.children) {
        total += Math.round((paragraph as HTMLElement).offsetHeight / lineHeightOf(paragraph));
      }
      meter.remove();
      setLines(total);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [bodyRef, key]);
  return lines;
}

/**
 * 一段正文，收着的时候最多露 `lines` 行、末尾渐隐；`lines` 是 `null`，或正文本来就不到那么多行，就原样、不渐隐。
 * 量的是排出来的高度，宽度一变、内容一变就重判。收着的那一格带 `data-clamp`，测试认它。
 */
function Clamped({
  lines,
  children,
  faint = false,
}: {
  lines: number | null;
  children: ReactNode;
  faint?: boolean;
}) {
  const innerRef = useRef<HTMLParagraphElement>(null);
  /** 收着时的高度（px）；`null` = 不用收。 */
  const [maxHeight, setMaxHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (inner === null || lines === null) {
      setMaxHeight(null);
      return;
    }
    const measure = () => {
      // 藏着的时候量到的不算：理由同上面 `useMeasuredLines`。
      if (inner.closest("[hidden]") !== null) return;
      const max = lineHeightOf(inner) * lines;
      setMaxHeight(inner.offsetHeight > max + 1 ? max : null);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [lines]);

  return (
    <div
      data-clamp={maxHeight === null ? undefined : "true"}
      style={
        maxHeight === null
          ? undefined
          : { maxHeight, overflow: "clip", WebkitMaskImage: FADE, maskImage: FADE }
      }
    >
      <p ref={innerRef} className={faint ? PARAGRAPH_FAINT : PARAGRAPH}>
        {children}
      </p>
    </div>
  );
}

/**
 * 逐字交错。颜色走 `diff.ts` 的 `markClass`——**和版本对照是同一处**，不是照它抄一份：同一个应用里「加了什么、
 * 删了什么」只该有一种长相（`ChangeListPanel.test.tsx`「着色复用现成那一套」钉着）。限高时没改的长段收成
 * 「…未改 N 字…」（`foldUnchanged`），点一下原地放回去。
 */
function InlineDiff({
  pieces,
  clampLines,
  faint,
}: {
  pieces: readonly DiffPiece[];
  clampLines: number | null;
  faint: boolean;
}) {
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
  return (
    <Clamped lines={clampLines} faint={faint}>
      {pieces.map((piece, index) =>
        piece.kind === "folded" && !opened.has(index) ? (
          <button
            key={index}
            type="button"
            onClick={stop(() => setOpened(new Set(opened).add(index)))}
            aria-label={`展开没改的 ${piece.chars} 字`}
            className="mx-0.5 rounded bg-(color:--c-f1ebe2) px-1 font-sans text-[12px] text-(color:--c-8c8176) transition hover:bg-(color:--c-ece5dc)"
          >
            …未改 {piece.chars} 字…
          </button>
        ) : (
          <span key={index} className={piece.kind === "folded" ? "" : markClass(piece.kind, faint)}>
            {piece.kind === "folded" ? piece.text : markNewlines(piece.text, piece.kind)}
          </span>
        ),
      )}
    </Clamped>
  );
}

/**
 * 缺省（自动）那一档：按段、按句排出来的那一串（`laidParts`），一片一片画成 `LaidSpan`（同改动预览的窄框）——只碎的那几句原句（红、
 * 删除线）紧跟改后（绿），整段碎的那一段原文、改后上下两块。限高时没改的长段同逐字那一档收成「…未改 N 字…」（先红后绿那两块原样带着）。
 */
function SentenceDiff({
  pieces,
  clampLines,
  faint,
}: {
  pieces: readonly (LaidPart | DiffPiece)[];
  clampLines: number | null;
  faint: boolean;
}) {
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
  return (
    <Clamped lines={clampLines} faint={faint}>
      {pieces.map((piece, index) =>
        piece.kind === "folded" ? (
          opened.has(index) ? (
            <span key={index}>{piece.text}</span>
          ) : (
            <button
              key={index}
              type="button"
              onClick={stop(() => setOpened(new Set(opened).add(index)))}
              aria-label={`展开没改的 ${piece.chars} 字`}
              className="mx-0.5 rounded bg-(color:--c-f1ebe2) px-1 font-sans text-[12px] text-(color:--c-8c8176) transition hover:bg-(color:--c-ece5dc)"
            >
              …未改 {piece.chars} 字…
            </button>
          )
        ) : (
          // 收起来时留下的那几截没改的是新切的片段，不带 `side`：就是逐字的那一种。
          <LaidSpan key={index} part={"side" in piece ? piece : { ...piece, side: null, block: false }} gap={BOX_STACK_GAP} faint={faint} />
        ),
      )}
    </Clamped>
  );
}

/** 上下对照：小字「原文」一段、小字「修改后」一段，上下排，字号行距和逐字一样。 */
function StackedDiff({
  parts,
  clampLines,
  faint,
}: {
  parts: readonly DiffPart[];
  clampLines: number | null;
  faint: boolean;
}) {
  const removed = faint ? STACK_REMOVED_FAINT : STACK_REMOVED;
  const added = faint ? STACK_ADDED_FAINT : STACK_ADDED;
  const side = (keep: "removed" | "added") =>
    parts
      .filter((part) => part.kind === "same" || part.kind === keep)
      .map((part, index) => (
        <span key={index} className={part.kind === "removed" ? removed : part.kind === "added" ? added : ""}>
          {/* 上下对照：每一侧各是一整段，原文那一侧的换行在原文里就是一处换行——记号照打，换行照换（`keepBreak`）。 */}
          {markNewlines(part.text, part.kind, { keepBreak: true })}
        </span>
      ));
  return (
    <div className="space-y-1.5">
      {/* 「原文」整块是旧版那一侧、「修改后」整块是新版那一侧：显示新版 / 旧版时连同那一行小字一起不画（`DIFF_SIDE`）。 */}
      <div data-stacked-block="before" className={DIFF_SIDE.before}>
        <div className="text-[11px] text-(color:--c-a0958a)">原文</div>
        <Clamped lines={clampLines} faint={faint}>
          {side("removed")}
        </Clamped>
      </div>
      <div data-stacked-block="after" className={DIFF_SIDE.after}>
        <div className="text-[11px] text-(color:--c-a0958a)">修改后</div>
        <Clamped lines={clampLines} faint={faint}>
          {side("added")}
        </Clamped>
      </div>
    </div>
  );
}

export function TextChange({
  before,
  after,
  layoutKey,
  preview = null,
  faint = false,
}: {
  before: string;
  after: string;
  /** 手动切过「逐字 / 对照」记在哪个键上：一条提议就是它的 id。 */
  layoutKey: string;
  preview?: TextPreview | null;
  /** 已处理那张卡压暗着：字降到灰、红绿走淡那一档（`markClass` 的 `faint`）。 */
  faint?: boolean;
}) {
  // 手动那两档画的是整条：「逐字」整条逐字交错、「对照」整条原文在上改后在下。
  const parts = useMemo(() => diffChars(before, after), [before, after]);
  const shape = useMemo(() => diffShape(parts), [parts]);
  // 缺省（自动）那一档按段、按句排，和改动预览同一份。
  const paragraphs = useMemo(() => diffParagraphs(diffText(before, after)), [before, after]);
  const laid = useMemo(() => laidParts(paragraphs), [paragraphs]);
  /** 自动那一档在「显示方式」上亮哪一格：整个都是上下对照亮「对照」（也就画「对照」那一档），否则亮「逐字」。 */
  const automatic = cardLayout(paragraphs);
  const [manual, setManual] = useState<DiffLayout | null>(() => chosenLayout.get(layoutKey) ?? null);
  const layout = manual ?? automatic;
  /** 画哪一种：手动选过的照选的（整条）；没选过、整个是上下对照的画「对照」；别的按段按句排。 */
  const view: DiffLayout | "sentences" = manual ?? (automatic === "stacked" ? "stacked" : "sentences");
  const choose = (next: DiffLayout) => {
    chosenLayout.set(layoutKey, next);
    setManual(next);
  };

  const [full, setFull] = useState(false);
  // 「收回」回到整张卡的开头（D59）：卡在外面标了 `data-fold-block`，这里只管报一声。
  const { ref: foldRef, willCollapse } = useFoldAnchor<HTMLDivElement>(full);
  const bodyRef = useRef<HTMLDivElement>(null);
  // 当前是逐字就量逐字那一段，是对照就量原文 + 修改后两段，按段按句排的就量排出来的那一串（先红后绿那几句两边都在）。
  const lines = useMeasuredLines(
    bodyRef,
    view === "stacked"
      ? [before, after]
      : [(view === "inline" ? parts : laid).map((part) => part.text).join("")],
  );
  const long = isLongChange({ changed: shape.changed, lines });
  const clampLines = long && !full ? CLAMP_SHOW_LINES : null;
  const pieces: readonly DiffPiece[] = useMemo(
    () => (long && !full ? foldUnchanged(parts) : parts),
    [parts, long, full],
  );
  const laidPieces = useMemo(() => (long && !full ? foldUnchanged(laid) : laid), [laid, long, full]);
  /*
    提议和原文一模一样也是能发生的（agent 重出一版、作者自己先改成了那样）。整段照样摆着，可一个颜色都没有，
    作者分不出「没改」和「改了但没画出来」——所以说出来。
  */
  const unchanged = shape.changed === 0;

  return (
    <div ref={foldRef}>
      <div className="mb-1 flex items-center gap-2">
        <span className="min-w-0 flex-1 text-[11px] text-(color:--c-a0958a)">
          {long ? longChangeSummary(before, after, shape.changed) : null}
        </span>
        {!unchanged && (
          <span role="group" aria-label="显示方式" className="flex shrink-0 items-center gap-1 text-[11px]">
            {(["inline", "stacked"] as const).map((one) => (
              <button
                key={one}
                type="button"
                aria-pressed={layout === one}
                onClick={stop(() => choose(one))}
                className={
                  layout === one ? "font-medium text-(color:--c-5c4a33)" : "text-(color:--c-b3a89c) transition hover:text-(color:--c-75695f)"
                }
              >
                {one === "inline" ? "逐字" : "对照"}
              </button>
            ))}
          </span>
        )}
      </div>
      {unchanged && <p className="mb-1 text-[12px] leading-5 text-(color:--c-81766d)">没有实际改动</p>}
      <div ref={bodyRef} className="relative">
        {view === "stacked" ? (
          <StackedDiff parts={parts} clampLines={clampLines} faint={faint} />
        ) : view === "inline" ? (
          <InlineDiff pieces={pieces} clampLines={clampLines} faint={faint} />
        ) : (
          <SentenceDiff pieces={laidPieces} clampLines={clampLines} faint={faint} />
        )}
      </div>
      {long && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          {preview !== null && (
            <button
              type="button"
              aria-pressed={preview.previewing}
              onClick={stop(preview.toggle)}
              className="rounded-md border border-(color:--c-e2d7c8) bg-white px-2 py-0.5 text-[12px] font-medium text-(color:--c-8b5716) transition hover:bg-(color:--c-f1ebe2)"
            >
              在正文里看
            </button>
          )}
          <button
            type="button"
            aria-expanded={full}
            onClick={stop(() => {
              if (full) willCollapse();
              setFull(!full);
            })}
            className="text-[12px] text-(color:--c-a0958a) underline underline-offset-2 hover:text-(color:--c-75695f)"
          >
            {full ? "收回" : "展开全文"}
          </button>
        </div>
      )}
    </div>
  );
}
