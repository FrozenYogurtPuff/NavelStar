import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { useAppearance } from "../appearance";
import { diffHidden, diffParagraphs, diffText, laidParts, markClass } from "../diff";
import { markNewlines, shownText, StackGap, stackedSideProps } from "../diffMarks";
import { alignInScroll } from "../landing";
import { manuscriptLook, paragraphGapOffsets } from "../PlainTextManuscript";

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
 * **它不可编辑。** 作者在预览里敲的字没有任何地方接得住——退出预览就没了，
 * 采纳走的又是 `ChangeApply` 里那份文本。与其让它看起来能改，不如根本不给。
 *
 * **排版和正文读同一份**（`PlainTextManuscript` 的 `manuscriptLook`：「字」面板那六样——字体、字号、宽度、背景、首行缩进、段距），
 * 单个 `\n` 分段处也插同样的占位（`paragraphGapOffsets` / `paragraphGapStyle`）。差一档就穿帮：作者点开预览的瞬间整章换了字号、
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
export function PreviewManuscript({
  before,
  after,
  faint = false,
  revealToken,
}: {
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
  const scrollRef = useRef<HTMLDivElement>(null);
  const firstMarkRef = useRef<HTMLElement | null>(null);
  const handledRef = useRef<number | undefined>(undefined);
  const look = manuscriptLook(useAppearance());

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

  const parts = laidParts(diffParagraphs(diffText(before, after)));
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
  const gapAt = paragraphGapOffsets(shownText(parts));
  let next = 0;
  let offset = 0;
  const pieces = parts.map((part) => {
    const start = offset;
    offset += part.text.length;
    const inside: ReactNode[] = [];
    let from = 0;
    while (next < gapAt.length && gapAt[next] < offset) {
      const at = gapAt[next] - start;
      if (at > from) inside.push(markNewlines(part.text.slice(from, at), part.kind, { keepBreak: part.side === "before" }));
      inside.push(<span key={`gap-${gapAt[next]}`} data-paragraph-gap="" aria-hidden="true" style={look.gap} />);
      from = at;
      next += 1;
    }
    inside.push(markNewlines(part.text.slice(from), part.kind, { keepBreak: part.side === "before" }));
    return inside;
  });

  return (
    <div ref={scrollRef} style={look.surface} className="relative min-h-0 flex-1 overflow-y-auto">
      <div style={look.column} className="mx-auto min-h-full px-14 pb-52 pt-7">
        <article
          aria-label="正文预览"
          style={look.text}
          className="relative z-[2] min-h-[620px] whitespace-pre-wrap break-words px-1 py-5 tracking-[0.01em]"
        >
          {parts.map((part, index) => (
            <Fragment key={index}>
              {/*
                整段对照时「原文」与「改后」之间隔一道段距：和正文段与段之间同一份（`manuscriptLook` 的 `--paragraph-gap`）。段里那几句
                先红后绿不隔：原句紧跟改后那一句，就地在这一段的文字流里（作者 10-07）。
              */}
              {part.side === "after" && part.block && <StackGap height="var(--paragraph-gap)" />}
              <span
                ref={index === firstMark ? firstMarkRef : undefined}
                {...stackedSideProps(part)}
                data-faint={faint && part.kind !== "same" ? "" : undefined}
                data-diff={part.kind === "same" ? undefined : part.kind}
                className={markClass(part.kind, faint)}
              >
                {pieces[index]}
              </span>
            </Fragment>
          ))}
        </article>
      </div>
    </div>
  );
}
