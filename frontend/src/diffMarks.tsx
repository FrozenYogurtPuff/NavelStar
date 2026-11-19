import { Fragment, type ReactNode } from "react";
import { DIFF_SIDE, diffParagraphs, diffText, laidParts, markClass, type DiffPart, type LaidPart, type StackedSide } from "./diff";

/**
 * diff 里的换行（作者 2026-10-05：「diff情况下也应该正常显示换行，不要所有的内容都塌缩在一行里，可读性极差。」）。
 *
 * 画逐字 diff 的每一处都走这一个，**样子只有一份**：
 *
 * - **没动的换行照原样换行**：这一格自己不管排版，靠外面那一层 `whitespace-pre-wrap`（调用点给）。原文分段的地方 diff 里照样分段。
 * - **加上的换行**：那个位置一枚绿的小「↵」，后面**真的换行**——改完之后那里就是另起一行。
 * - **删掉的换行**：那个位置一枚红的小「↵」，**不换行**——改完之后那两段接成了一段，摆成一行就是改完的样子。没有这一枚，删掉一处
 *   换行在屏幕上什么都看不出来：`\n` 没有字形，划掉了也看不见。
 *
 * 颜色跟着它所在那一段走（外面那一层 `markClass` 的红 / 绿）。记号是 `inline-block`：删掉那一侧整段带删除线，删除线穿不进
 * `inline-block` 里，记号本身不被划掉；`select-none`，复制一段 diff 时不把它带走。
 *
 * `keepBreak`：上下对照（「原文」「修改后」各摆一整段）那一种，原文那一侧的换行在原文里确实是一处换行——记号照打，换行也照换。
 *
 * `data-newline-lead`：换行在**这一截开头**（前面还没有字）、后面还跟着字的那几枚。两种：
 *
 * - 删掉的：AI 提议删最后一段时删的是「上一段末尾那一处接缝 + 这一段」（DELBLANK），这一截就是「↵↵这一段的字」。显示旧版时每一枚各换一行。
 * - 加上的：段间空一行的章里 AI 插一段，插进去的那一截也是「↵↵这一段的字」（AINOBLANK，照这一章的样子排空行）。加上的换行本来就真换一行；
 *   后面那一处换行（`\n`）包进一个同样挂 `data-newline-lead` 的 `span`（`data-newline-break`），样式表才摸得到它（光秃秃的 `\n` 是文字，藏不掉）。
 *   字照旧是那几个字（`textContent` 不变）；能直接改的那一块（`skip`）不包，那一块的读字、落光标照旧。
 *
 * 记号照打，只是做个记号：卡上收着的两行（`CardPeek`）不让这几枚各占一行、把那一段的字挤出两行（`diffView.css`，OLDPREVIEW）。
 * 字后面的、整截只有换行的都不挂。
 */
export function markNewlines(
  text: string,
  kind: DiffPart["kind"],
  {
    keepBreak = false,
    skip = false,
  }: {
    keepBreak?: boolean;
    /** 画在一块能直接改的 diff 里（`variants/diffEditing.tsx`）：记号不算字、光标落不进去（`data-edit-skip`）。 */
    skip?: boolean;
  } = {},
): ReactNode {
  // 没动的、或者这一截里没有换行：原样一串字，DOM 形状和从前一模一样（有测试按孩子数认）。
  if (kind === "same" || !text.includes("\n")) return text;
  const lines = text.split("\n");
  // 头一行有字的是第几行：在它之前的那几枚就是这一截开头的换行；整截只有换行（-1）就一枚都不算。
  const firstText = lines.findIndex((line) => line !== "");
  const out: ReactNode[] = [];
  lines.forEach((line, at) => {
    if (line !== "") out.push(line);
    if (at === lines.length - 1) return;
    const lead = at < firstText;
    out.push(
      <span
        key={`nl-${at}`}
        data-newline={kind}
        // 这一枚后面已经真的换了行（`keepBreak`）：显示旧版时不再替它补一处换行（`diffView.css`）。
        data-newline-kept={keepBreak && kind === "removed" ? "" : undefined}
        data-newline-lead={lead ? "" : undefined}
        data-edit-skip={skip ? "" : undefined}
        contentEditable={skip ? false : undefined}
        title={kind === "added" ? "加了一处换行" : "删了一处换行"}
        className={NEWLINE_MARK_CLASS}
      >
        ↵
      </span>,
    );
    if (kind === "added" && lead && !skip) {
      out.push(
        <span key={`br-${at}`} data-newline-break="" data-newline-lead="">
          {"\n"}
        </span>,
      );
    } else if (kind === "added" || keepBreak) out.push("\n");
  });
  return out;
}

/** 那枚「↵」的样子：比字小一号、不带删除线、不进复制。 */
export const NEWLINE_MARK_CLASS = "mx-px inline-block select-none font-sans text-[0.8em] leading-none opacity-80";

/**
 * 段距占位按「屏幕上铺开的那一串」算（`PreviewManuscript`）：删掉的换行在屏幕上不换行，算段落时也不能算它。把它换成一个不是换行
 * 的字，长度不变——下标还对得上每一段的字。上下对照的「原文」那一块例外：它摆的是原文，原文的换行照换（`keepBreak`），照样算。
 */
export function shownText(parts: readonly (DiffPart | LaidPart)[]): string {
  return parts
    .map((part) =>
      part.kind === "removed" && !("side" in part && part.side === "before") ? part.text.replaceAll("\n", "↵") : part.text,
    )
    .join("");
}

// ---------------------------------------------------------------------------
// 按段：上下对照那一段
// ---------------------------------------------------------------------------

/**
 * 先红后绿那一截的两块各自挂的东西：读屏念得出「原文」「改后」（`role="group"` + 名字），`data-stacked` 给测试和 e2e 认，
 * `data-stacked-scope` 说是整段那一种（上下两段）还是段里那几句（就地在文字流里，作者 10-07）。逐字那几截什么都不挂。
 */
export function stackedSideProps(part: Pick<LaidPart, "side" | "block">): {
  role?: "group";
  "aria-label"?: string;
  "data-stacked"?: StackedSide;
  "data-stacked-scope"?: "paragraph" | "sentence";
} {
  if (part.side === null) return {};
  return {
    role: "group",
    "aria-label": part.side === "before" ? "原文" : "改后",
    "data-stacked": part.side,
    "data-stacked-scope": part.block ? "paragraph" : "sentence",
  };
}

/**
 * 整段对照时「原文」和「改后」两块之间那一道间距（段里那几句先红后绿不加：原句紧跟改后那一句）：块级、不含一个字、读屏不念。块级是为了不往 `pre-wrap` 那一串里塞换行——塞一个 `\n` 就要
 * 跟着算段距占位、算下标；一个块级的空 `<span>` 自己就把下一块推到新的一行上，首行缩进照样落在「改后」那一块的头一行上。
 *
 * `height` 由画的那一头给：正文预览给段距（`var(--paragraph-gap)`，`manuscriptLook` 的那一档），窄框给 `BOX_STACK_GAP`。
 */
export function StackGap({ height, skip = false }: { height: string; skip?: boolean }) {
  // 只在对照里才有两块要隔开（`DIFF_SIDE.pair`）：显示新版 / 旧版时只剩一块，这一道不画。`skip`：画在能直接改的 diff 里，不算字、光标落不进去。
  return (
    <span
      data-stacked-gap=""
      aria-hidden="true"
      data-edit-skip={skip ? "" : undefined}
      contentEditable={skip ? false : undefined}
      className={`${DIFF_SIDE.pair} block`}
      style={{ height }}
    />
  );
}

/** 窄框（详情那一框、设定卡描述、大纲总览的纲）里「原文」「改后」之间的间距：同协作栏改动卡上下对照的 `space-y-1.5`。 */
export const BOX_STACK_GAP = "0.375rem";

/**
 * 按段、按句排出来的一块（`laidParts` 里的一片）：整段对照的「改后」那一块前面先画一道间距（`gap`），再是这一块——读屏的名字、
 * `data-stacked` / `data-diff`、颜色（`markClass`）、换行记号。长字段的窄框（`ParagraphDiff`）和协作栏改动卡缺省那一档（`changeText.tsx`）
 * 都画这一个；正文预览（`PreviewManuscript`）要在段与段之间插段距占位、给第一处改动挂滚动的钩子，自己画，排法是同一串 `laidParts`。
 */
export function LaidSpan({ part, gap, faint = false }: { part: LaidPart; gap: string; faint?: boolean }) {
  return (
    <>
      {part.side === "after" && part.block && <StackGap height={gap} />}
      <span
        {...stackedSideProps(part)}
        data-diff={part.kind === "same" ? undefined : part.kind}
        className={markClass(part.kind, faint)}
      >
        {markNewlines(part.text, part.kind, { keepBreak: part.side === "before" })}
      </span>
    </>
  );
}

/**
 * 一格长字段的 diff，按段、按句排（`diffText` → `diffParagraphs` → `laidParts`）：改得碎的那一句（挨着的几句并成一块）原文（红、删除线）
 * 紧跟改后（绿）、就地在段里；整段每一句都碎时整段原文在上、改后在下；别的逐字。外面那一层给 `whitespace-pre-wrap`（`markNewlines`
 * 头上那条规矩）。
 */
export function ParagraphDiff({ before, after, faint = false }: { before: string; after: string; faint?: boolean }) {
  return (
    <>
      {laidParts(diffParagraphs(diffText(before, after))).map((part, at) => (
        // 逐字 diff 的片段没有自己的 id，位置就是它的身份（同 `changeText.tsx`）。
        <Fragment key={at}>
          <LaidSpan part={part} gap={BOX_STACK_GAP} faint={faint} />
        </Fragment>
      ))}
    </>
  );
}
