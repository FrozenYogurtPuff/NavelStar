import { Fragment, useLayoutEffect, useState, type RefObject } from "react";
import { cardGlyph } from "../cardTemplates";
import { mentionSegments, type RoundMention } from "../mentionLinks";
import { Glyph } from "../ui";

/**
 * 输入框底下那一层镜像（作者 11-21：「协作原位置也要有文本对应，是链接形式的。最好链接前面还有个条目对应分类的icon」；单子 order-mention-link 第 3 步，
 * PLAN `worker-out/mention-link/plan.md` 第 1 节做法 ②）。
 *
 * 框还是那个 `<textarea>`：输入法、粘贴、光标、选区都是浏览器原生的。框里有链接时它的字设成透明（光标照旧看得见），这一层垫在它底下、照**同一份字、
 * 同一份排版**（字号、行高、`pre-wrap`、断行、位置和宽度按框的内容区带小数量（`place`）、跟着框的 `scrollTop` 平移）把全部的字画出来：链接那几截画成链接色 + 下划线，
 * 「@」那一格字透明、图标盖在它的位置上（`cardGlyph`，同选单、气泡）。选中的那一截照全局 `::selection` 换深色字，框自己那几个字显出来、和底下逐像素叠着。
 * 探针（headless Chromium + 产品自带的 Noto Sans SC）：三个滚动位置，镜像和框自己画的字除了「@」那一格都是 0 处不同（PLAN 1.3）；产品里（e2e mention-link）
 * 摆对半个像素以后（`place`）连「@」那一格也是 0 处不同。
 *
 * - 框里没有链接就不挂（框里的字照旧自己画）：只有带链接的那几句走这一层。
 * - 输入法拼字那一截：框的字透明、输入法那道下划线也跟着透明，这一层照拼字的位置画一道虚线（`compose`）。
 * - 不接点击（`pointer-events-none`）、读屏不读（`aria-hidden`）：编辑全在框上。
 */
export function MentionMirror({
  box,
  text,
  mentions,
  compose,
  dim,
}: {
  box: RefObject<HTMLTextAreaElement | null>;
  text: string;
  mentions: readonly RoundMention[];
  /** 正在拼的那一截（`compositionstart` 记起点、`compositionupdate` 记长度）；没在拼是 `null`。 */
  compose: { readonly start: number; readonly length: number } | null;
  /** 框停用着（自动模式跑着）：同框一起变淡。 */
  dim: boolean;
}) {
  const [frame, setFrame] = useState<{ top: number; left: number; width: number; height: number; scroll: number } | null>(null);
  useLayoutEffect(() => {
    const node = box.current;
    if (node === null) return;
    const measure = () =>
      setFrame((held) => {
        const next = place(node);
        return held !== null &&
          held.top === next.top &&
          held.left === next.left &&
          held.width === next.width &&
          held.height === next.height &&
          held.scroll === next.scroll
          ? held
          : next;
      });
    measure();
    node.addEventListener("scroll", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(node);
    // 框上面那一块（标签、引用条）变高变矮时框整个往下 / 往上挪、自己大小不变：白框跟着变大小，看它也就看到了框挪没挪。
    if (node.offsetParent instanceof HTMLElement) observer?.observe(node.offsetParent);
    return () => {
      node.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
    // 字换了框可能长高、滚了：重量一遍（同框自己长高那一段跟着 `text`）。
  }, [box, text]);
  if (frame === null) return null;
  return (
    <div
      aria-hidden="true"
      data-mention-mirror=""
      className={`pointer-events-none absolute overflow-hidden${dim ? " opacity-50" : ""}`}
      style={{ top: frame.top, left: frame.left, width: frame.width, height: frame.height }}
    >
      <div
        className="whitespace-pre-wrap break-words text-[13px] leading-5 text-(color:--c-3f4844)"
        style={frame.scroll === 0 ? undefined : { transform: `translateY(${-frame.scroll}px)` }}
      >
        {mirrorPieces(text, mentions, compose).map((piece, index) =>
          piece.kind === "text" ? (
            piece.composing ? (
              <span key={index} data-mirror-composing="" className="underline decoration-dotted underline-offset-[3px]">
                {piece.text}
              </span>
            ) : (
              // 普通字不包一层：多一个元素边界，字形拼接（抗锯齿）可能和框里那一份差一点。
              <Fragment key={index}>{piece.text}</Fragment>
            )
          ) : (
            <span
              key={index}
              data-mirror-link={`${piece.mention.kind}:${piece.mention.targetId}`}
              className="text-(color:--c-8b5716) underline decoration-(color:--c-cdbfac) underline-offset-[3px]"
            >
              <span className="relative text-transparent">
                @
                <span className="absolute inset-0 flex items-center justify-center text-(color:--c-8b5716)">
                  <Glyph name={cardGlyph(piece.mention.kind)} className="text-[11px]" />
                </span>
              </span>
              {piece.mention.label}
            </span>
          ),
        )}
        {/* 末尾是换行时 pre-wrap 不给最后那一空行高度：垫一个零宽字，同框里的样子。 */}
        {"​"}
      </div>
    </div>
  );
}

/**
 * 镜像摆在哪、多大：和框的内容区叠齐，**带小数**。~~`offsetTop` / `offsetLeft` / `clientWidth`~~ 是取整过的：协作栏那颗白框上面那一块高度带半个像素
 * （e2e mention-link：框的定位父元素在 568.5），框落在整数 739 上、`offsetTop` 报 170（实为 169.5），镜像就摆到 739.5，整段字往下错一个像素，
 * 光标、选区和看到的字对不齐。所以按框和它定位父元素的 `getBoundingClientRect` 相减（再扣父元素的边框、加它滚过的），宽高也按真宽扣掉边框 / 滚动条。
 * jsdom 没有 `offsetParent`（也不排版），那里照旧读那几个取整的数。
 */
function place(node: HTMLTextAreaElement): { top: number; left: number; width: number; height: number; scroll: number } {
  const parent = node.offsetParent;
  if (!(parent instanceof HTMLElement)) {
    return { top: node.offsetTop, left: node.offsetLeft, width: node.clientWidth, height: node.clientHeight, scroll: node.scrollTop };
  }
  const own = node.getBoundingClientRect();
  const frame = parent.getBoundingClientRect();
  return {
    top: own.top - frame.top - parent.clientTop + parent.scrollTop,
    left: own.left - frame.left - parent.clientLeft + parent.scrollLeft,
    width: own.width - (node.offsetWidth - node.clientWidth),
    height: own.height - (node.offsetHeight - node.clientHeight),
    scroll: node.scrollTop,
  };
}

type MirrorPiece =
  | { readonly kind: "text"; readonly text: string; readonly composing: boolean }
  | { readonly kind: "mention"; readonly mention: RoundMention };

/** 镜像那几截：普通字（拼字那一截单拎出来画虚线）和链接。 */
export function mirrorPieces(
  text: string,
  mentions: readonly RoundMention[],
  compose: { readonly start: number; readonly length: number } | null,
): MirrorPiece[] {
  const out: MirrorPiece[] = [];
  let at = 0;
  const pushText = (from: number, to: number) => {
    if (to <= from) return;
    if (compose === null || compose.length === 0 || to <= compose.start || from >= compose.start + compose.length) {
      out.push({ kind: "text", text: text.slice(from, to), composing: false });
      return;
    }
    const head = Math.max(from, compose.start);
    const tail = Math.min(to, compose.start + compose.length);
    if (head > from) out.push({ kind: "text", text: text.slice(from, head), composing: false });
    out.push({ kind: "text", text: text.slice(head, tail), composing: true });
    if (to > tail) out.push({ kind: "text", text: text.slice(tail, to), composing: false });
  };
  for (const segment of mentionSegments(text, mentions)) {
    if (segment.kind === "text") {
      pushText(at, at + segment.text.length);
      at += segment.text.length;
    } else {
      out.push({ kind: "mention", mention: segment.mention });
      at = segment.mention.end;
    }
  }
  return out;
}
