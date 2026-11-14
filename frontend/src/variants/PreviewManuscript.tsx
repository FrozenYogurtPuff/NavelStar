import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { useAppearance } from "../appearance";
import { diffHidden, diffParagraphs, diffText, laidParts, markClass, type LaidPart } from "../diff";
import { authorRanges, hunksOf, laidWithAuthorEdits, undoHunk } from "../diffEdit";
import { markNewlines, shownText, StackGap, stackedSideProps } from "../diffMarks";
import { alignInScroll } from "../landing";
import { manuscriptLook, paragraphGapOffsets, paragraphIndentOffsets } from "../PlainTextManuscript";
import { EDIT_LOCKED, EDIT_SKIP, hunkMarks, useEditableHost, useHunkBubble } from "./diffEditing";
import { EditFailure } from "./EditableLiveDiff";
import { useManuscriptEdit, useTextCellEdit, type ManuscriptEdit, type TextCellEdit } from "./proposalCellEdit";

/*
  滚过去之后改动那一处离正文顶上留多少：`landing.ts` 的 `LANDING_TOP`（72）。~~本文件自己一个 `const LANDING_TOP = 72`~~——10-13 起世界观
  那一页也要落到改动上（作者 10-12），两处共用 `landing.ts` 那一份数和那一份摆法（`alignInScroll`）。和正文里「查找点名的那一处」同一个数
  （`PlainTextManuscript` 那两处 `- 72`）：几处滚的是同一类字，落点高低差一截，作者会以为跳到了不同的地方。
*/

/**
 * 一条提议落到正文上会是什么样——整章改完之后的那一份，改动处带着颜色。
 *
 * **它是替换，不是盖在上面。** 正文那块是 `contentEditable`，中文输入法在
 * 组合期间会把候选串塞进 DOM；节拍色带又是拿 `Range.getClientRects()` 量出来
 * 再绝对定位画上去的。往那样一块东西上叠一层 diff，要么被候选串搅乱，要么让
 * 色带对着一份并不存在的文本量坐标。何况「增」的那些字**根本不在当前正文里**，
 * 渲染出来的是第三份字符串，不是当前这份的装饰。所以预览期间整块换成这个组件。
 *
 * ~~**它不可编辑。** 作者在预览里敲的字没有任何地方接得住——退出预览就没了，
 * 采纳走的又是 `ChangeApply` 里那份文本。与其让它看起来能改，不如根本不给。~~——作者 10-15 第 4 条起**能直接在上面改提议**：改的是这一条提议
 * 顶上去的那一截（`useManuscriptEdit`；章纲 / 卷纲 / 资料正文整格就是那一格，`useTextCellEdit`），存进提议（`PATCH …/payload`），采纳写的就是
 * 改过的那一份。改的不是正文：正文照旧只有采纳那一下才动。外面那几截锁着（不归这一条管），删掉的那几截不算字。显示旧版时照旧只读。
 *
 * **排版和正文读同一份**（`PlainTextManuscript` 的 `manuscriptLook`：「字」面板那六样——字体、字号、宽度、背景、首行缩进、段距），
 * 单个 `\n` 分段处也插同样的占位（`paragraphGapOffsets` / `paragraphGapStyle`），不认 `each-line` 的浏览器里每段开头也插同样的缩进占位
 * （`paragraphIndentOffsets` / `paragraphIndentStyle`）。差一档就穿帮：作者点开预览的瞬间整章换了字号、
 * 宽度、底色，「加载到正文上」立刻变成「又一个面板」（作者 2026-09-28：「diff 应该跟随显示设置的调整改变呈现」）。
 * ~~字号行距是从正文那块**照抄**的（`font-serif text-[20px] leading-[2.15]`、`max-w-[760px]`、写死的底色墨色）~~——照抄的是
 * 「字」面板出现之前的那一份，作者调过的哪一样都不跟。颜色则仍旧走 `markClass`，全仓只有 `diff.ts` 一处写它。
 *
 * **按段、按句排**（作者 2026-10-06：「diff预览中，如果当前段修改交错程度较高，则之前显示为先红删一段再绿加一段的形式。」；10-07：
 * 「只有一小块改得很碎 可以这一小块（如当前句）先红后绿。」）：先按段对齐、再在改过的段里逐字比（`diffText`），改过的段再按句判
 * （`diffParagraphs`）——改得碎的那一句（挨着的几句并成一块）原文（红、删除线）紧跟改后（绿）、就地在段里；整段每一句都碎时整段原文
 * 在上、改后在下、中间隔一道段距；别的照旧逐字。~~整章一份 `diffChars`~~：过 4000² 整章放弃，作者那本书大半的章一进预览就是整章红删、
 * 整章绿增。
 */
export function PreviewManuscript(props: {
  before: string;
  after: string;
  /** 画淡一档：这一条已经应用了，画的是它自己记下的前后两版（`markClass` 的 `faint`）。 */
  faint?: boolean;
  /**
   * 「跳到这一处」的令牌：变一次就滚一次，落到改动的第一处上。
   *
   * 不传 = 不滚（今天点侧栏那一条走的还是整章铺开，作者点的时候眼睛就在那一行上）。
   * 形状照 `writingTarget` / `ManuscriptReveal` 那一套：同一处连着点两下也得各滚一次，
   * 所以认的是令牌变没变，不是内容变没变。
   */
  revealToken?: number;
}) {
  // 能不能改、改哪一截：正文那两类认落点（`useManuscriptEdit`），整格的那几类（章纲、卷纲、资料正文）认这一格的字（`useTextCellEdit`）。
  const region = useManuscriptEdit(props.after);
  const cell = useTextCellEdit(props.after);
  const edit = props.faint === true ? null : (region ?? cell);
  // 换一条提议 / 一格就换一份手上的字（`key`），不把上一条没存完的字带到这一条上。
  return <PreviewBody key={edit?.key ?? "read"} {...props} edit={edit} />;
}

function PreviewBody({
  before,
  after,
  faint = false,
  revealToken,
  edit,
}: {
  before: string;
  after: string;
  faint?: boolean;
  revealToken?: number;
  edit: ManuscriptEdit | TextCellEdit | null;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const firstMarkRef = useRef<HTMLElement | null>(null);
  const handledRef = useRef<number | undefined>(undefined);
  const look = manuscriptLook(useAppearance());
  /** 锁着的那两头（正文那两类：这一条管的那一截之外）；整格的那几类两头都是 0。 */
  const head = edit !== null && "head" in edit ? edit.head : 0;
  const tail = edit !== null && "head" in edit ? edit.tail : 0;
  const prefix = after.slice(0, head);
  const suffix = after.slice(after.length - tail);
  const host = useEditableHost({
    value: after,
    enabled: edit !== null,
    // 只收这一截里的改动：两头锁着的字被删、被改（选中一大片敲下去）就不收，整块照原样重画。
    accept: (next) => next.length >= head + tail && next.startsWith(prefix) && next.endsWith(suffix),
    onChange: (next) => edit?.save(next.slice(head, next.length - tail)),
  });
  const text = edit === null ? after : host.text;
  const editing = edit !== null;
  /*
    滚到改动的第一处。

    **自己算 `scrollTop`，不用 `scrollIntoView`**：后者按规范会把目标每一个可滚的祖先
    都滚一遍，`overflow: hidden` 的也在内——作者 2026-09-09 实测撞上过（「整个页面会向上
    错误推动」）。全仓这条规矩只有一处说法，写在 `variants/scrollProbe.ts` 抬头上。

    落点问的是 `diff.ts` 切出来的第一块带颜色的字**自己**，不在这里另算一份位置：位置
    算两遍就会有两份说法，而屏幕上只画得出一份。jsdom 里所有 rect 都是 0，这一段在组件
    测试里滚不出距离来——能钉住的是「量的是哪一行、写的是哪个容器」（同 `PlainTextManuscript`
    那两处）。
  */
  useEffect(() => {
    if (revealToken === undefined || handledRef.current === revealToken) return;
    const scroll = scrollRef.current;
    const first = firstMarkRef.current;
    if (scroll === null || first === null) return;
    handledRef.current = revealToken;
    /*
      第一块被这一档藏着（diff 三种看法：显示新版时删掉的那一截不画），量它是一个空矩形：落到看得见的第一块上。一块看得见的都没有（只删不加、又选了
      显示新版）就照旧量那一块。
    */
    const mark = diffHidden(first)
      ? ([...scroll.querySelectorAll<HTMLElement>("[data-diff]")].find((one) => !diffHidden(one)) ?? first)
      : first;
    alignInScroll(scroll, mark);
  }, [revealToken, before, after]);

  const paragraphs = diffParagraphs(diffText(before, text));
  /*
    作者自己改出来的那几截原位标红绿（作者 10-15 当面确认）：不套用「交错时先红后绿分开摆」（`laidWithAuthorEdits`）。位置换成整章「改后」里的。
  */
  const laid: LaidPart[] =
    edit === null
      ? laidParts(paragraphs)
      : laidWithAuthorEdits(
          paragraphs,
          authorRanges(edit.ai, text.slice(head, text.length - tail)).map(([from, to]) => [from + head, to + head] as [number, number]),
        );
  /*
    能改的时候在锁着的两头把片切开：每一片要么整片是这一条管的那一截、要么整片锁着（`locked`，挂 `EDIT_LOCKED`）。~~一片里面再套一层锁着的 `<span>`~~：
    按片读字的地方（逐片的 `textContent`）会把套在里面那一段读两遍。
  */
  const parts = edit === null ? laid.map((part) => ({ ...part, locked: false })) : splitAtLocks(laid, head, text.length - tail);
  const { hunks, of: hunkOf } = hunksOf(parts);
  const bubble = useHunkBubble(
    edit === null
      ? null
      : (index) => {
          const hunk = hunks[index];
          if (hunk !== undefined) host.replace(undoHunk(before, text, hunk));
        },
  );
  /** 第一块带颜色的字是第几块（对照那一段就是它的「原文」）。整章一处没改（`before === after`）时是 -1，那时也没得滚。 */
  const firstMark = parts.findIndex((part) => part.kind !== "same");
  /*
    段落占位插在哪：按**屏幕上铺开的那一串**（删的、增的、没动的依次连起来）算，那才是这里 `pre-wrap` 真正排的字——同编辑器按它
    自己那一串算。占位插在那个 `\n` 前面，落在哪一块色里就插在那一块里面（它宽 0、不含字，不改颜色，也不改取出来的字）。
  */
  /*
    删掉的换行在屏幕上不换行（`markNewlines`：一枚红「↵」、不断行），段距占位也就不该插在它那儿——按 `shownText` 算（删掉的 `\n`
    换成一个不是换行的字，长度不变，下标照样对得上）。对照那一段的「原文」摆的是原文，它的换行照换、照算。「原文」与「改后」之间
    不是一个换行，是一块 `StackGap`，不在这一串里。
  */
  const shown = shownText(parts);
  const gapAt = paragraphGapOffsets(shown);
  /*
    不认 `each-line` 的浏览器（`manuscriptLook` 的 `indent` 不为 `null`）：每段开头插缩进的占位，同编辑器（`paragraphIndentOffsets`，按同一串算）。
    落在一块带颜色的字中间（加了好几段的那一块）时占位在那一块里面，缩进那一截跟着上了底色——认 `each-line` 时缩进那一截不上色；只差颜色，
    不拆块（拆了一块改动成两块，按块认改动的地方都要跟着改）。
  */
  const indentAt = look.indent === null ? [] : paragraphIndentOffsets(shown);
  let next = 0;
  let nextIndent = 0;
  let offset = 0;
  /** 这一片在「改后」里从第几个字起（删掉的那几片不占「改后」的字）。 */
  let afterAt = 0;
  const lockEnd = text.length - tail;
  /*
    这一条管的那一截删光了：光标得有地方落——在那一截原来的位置上挂一颗锚（`host.anchor`，一个不算字的零宽空格）。只在空了的时候挂：平时挂着，读这一块
    字的地方都会多读到一个看不见的字。
  */
  const regionEmpty = editing && lockEnd === head;
  let anchored = false;
  const pieces = parts.map((part) => {
    const start = offset;
    offset += part.text.length;
    const from0 = afterAt;
    if (part.kind !== "removed") afterAt += part.text.length;
    /* 一截字：能改的时候，加上的那几截里的换行记号不算字（`skip`）。删掉的那几片整片不算字，在外面那一层挂（`EDIT_SKIP`），里面不用再挂。 */
    const chunk = (from: number, to: number): ReactNode =>
      markNewlines(part.text.slice(from, to), part.kind, { keepBreak: part.side === "before", skip: editing && part.kind === "added" });
    // 落在这一片里的段落占位、缩进占位（这一片里第几个字前面）：切点。
    const gaps: number[] = [];
    while (next < gapAt.length && gapAt[next] < offset) {
      gaps.push(gapAt[next] - start);
      next += 1;
    }
    const indents: number[] = [];
    while (nextIndent < indentAt.length && indentAt[nextIndent] < offset) {
      indents.push(indentAt[nextIndent] - start);
      nextIndent += 1;
    }
    const cuts = new Set([...gaps, ...indents].filter((cut) => cut > 0));
    const inside: ReactNode[] = [];
    const gapNode = (at: number) => (
      <span key={`gap-${start + at}`} data-paragraph-gap="" aria-hidden="true" style={look.gap} {...(editing ? EDIT_SKIP : {})} />
    );
    const indentNode = (at: number) => (
      <span key={`indent-${start + at}`} data-paragraph-indent="" aria-hidden="true" style={look.indent ?? undefined} {...(editing ? EDIT_SKIP : {})} />
    );
    if (gaps.includes(0)) inside.push(gapNode(0));
    if (indents.includes(0)) inside.push(indentNode(0));
    if (regionEmpty && !anchored && part.kind !== "removed" && from0 === head) {
      inside.push(<Fragment key="anchor">{host.anchor}</Fragment>);
      anchored = true;
    }
    let from = 0;
    for (const cut of [...cuts].sort((x, y) => x - y)) {
      inside.push(<Fragment key={`c-${from}`}>{chunk(from, cut)}</Fragment>);
      if (gaps.includes(cut)) inside.push(gapNode(cut));
      if (indents.includes(cut)) inside.push(indentNode(cut));
      if (regionEmpty && !anchored && part.kind !== "removed" && from0 + cut === head) {
        inside.push(<Fragment key="anchor">{host.anchor}</Fragment>);
        anchored = true;
      }
      from = cut;
    }
    inside.push(<Fragment key={`c-${from}`}>{chunk(from, part.text.length)}</Fragment>);
    return inside;
  });

  return (
    <div ref={scrollRef} style={look.surface} className="relative min-h-0 flex-1 overflow-y-auto">
      <div style={look.column} className="mx-auto min-h-full px-14 pb-16 pt-7">
        <EditFailure state={edit?.state ?? null} />
        <article
          key={host.key}
          {...host.props}
          {...bubble.hostHandlers}
          aria-label="正文预览"
          data-edit-state={edit?.state?.of}
          style={look.text}
          className="relative z-[2] min-h-[620px] whitespace-pre-wrap break-words px-1 py-5 tracking-[0.01em] outline-none"
        >
          {parts.map((part, index) => (
            <Fragment key={index}>
              {/*
                整段对照时「原文」与「改后」之间隔一道段距：和正文段与段之间同一份（`manuscriptLook` 的 `--paragraph-gap`）。段里那几句
                先红后绿不隔：原句紧跟改后那一句，就地在这一段的文字流里（作者 10-07）。
              */}
              {part.side === "after" && part.block && <StackGap height="var(--paragraph-gap)" skip={editing} />}
              <span
                ref={index === firstMark ? firstMarkRef : undefined}
                {...stackedSideProps(part)}
                {...(editing && part.kind === "removed" ? EDIT_SKIP : {})}
                {...(part.locked ? EDIT_LOCKED : {})}
                data-faint={faint && part.kind !== "same" ? "" : undefined}
                data-diff={part.kind === "same" ? undefined : part.kind}
                {...(editing ? hunkMarks(hunkOf[index], bubble.hovered) : {})}
                className={markClass(part.kind, faint)}
              >
                {pieces[index]}
              </span>
            </Fragment>
          ))}
          {regionEmpty && !anchored && host.anchor}
        </article>
        {bubble.bubble}
      </div>
    </div>
  );
}

/**
 * 能改的时候在锁着的两头（「改后」里第 `head` 个字、第 `lockEnd` 个字）把片切开，每一片标上锁没锁：删掉的那几片不占「改后」的字，不切、不锁（它们整片
 * 不算字）。拼回去和原来一字不差。
 */
function splitAtLocks(parts: readonly LaidPart[], head: number, lockEnd: number): (LaidPart & { locked: boolean })[] {
  const out: (LaidPart & { locked: boolean })[] = [];
  let at = 0;
  for (const part of parts) {
    if (part.kind === "removed") {
      out.push({ ...part, locked: false });
      continue;
    }
    const end = at + part.text.length;
    /*
      先红后绿的「改后」那一块不切（切了就是两块都叫「改后」，读屏念两遍）：碰到这一条管的那一截就整块不锁，改到那一截外面去的照旧被「只收这一截」挡回去
      （`accept`）。整块都在外面才锁。
    */
    if (part.side !== null) {
      out.push({ ...part, locked: end <= head || at >= lockEnd });
      at = end;
      continue;
    }
    const edges = [head, lockEnd].filter((edge) => edge > at && edge < end).map((edge) => edge - at);
    let from = 0;
    for (const cut of [...edges, part.text.length]) {
      if (cut <= from) continue;
      const a0 = at + from;
      const a1 = at + cut;
      out.push({ ...part, text: part.text.slice(from, cut), locked: a1 <= head || a0 >= lockEnd });
      from = cut;
    }
    at = end;
  }
  return out;
}
