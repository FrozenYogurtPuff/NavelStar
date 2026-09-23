import { useEffect, useRef } from "react";
import { diffChars, markClass } from "../diff";

/**
 * 滚过去之后，改动那一处离正文顶上留多少。
 *
 * 和正文里「查找点名的那一处」同一个数（`PlainTextManuscript` 那两处 `- 72`）：
 * 两处滚的是同一块字，落点高低差一截，作者会以为跳到了不同的地方。
 */
const LANDING_TOP = 72;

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
 * 字号行距是从正文那块**照抄**的（`PlainTextManuscript` 的编辑区），不是侧边栏
 * 那套更小更淡的。差一档就穿帮：作者点开预览的瞬间整章缩水变浅，「加载到正文上」
 * 立刻变成「又一个面板」。颜色则仍旧走 `markClass`，全仓只有 `diff.ts` 一处写它。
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
    const mark = firstMarkRef.current;
    if (scroll === null || mark === null) return;
    handledRef.current = revealToken;
    const top = mark.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    scroll.scrollTop = Math.max(0, scroll.scrollTop + top - LANDING_TOP);
  }, [revealToken, before, after]);

  const parts = diffChars(before, after);
  /** 第一块带颜色的字是第几块。整章一处没改（`before === after`）时是 -1，那时也没得滚。 */
  const firstMark = parts.findIndex((part) => part.kind !== "same");

  return (
    <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto bg-[#fffdf9]">
      <div className="mx-auto min-h-full max-w-[760px] px-14 pb-52 pt-7">
        <article
          aria-label="正文预览"
          className="relative z-[2] min-h-[620px] whitespace-pre-wrap break-words px-1 py-5 font-serif text-[20px] leading-[2.15] tracking-[0.01em] text-[#302d2a]"
        >
          {parts.map((part, index) => (
            <span
              key={index}
              ref={index === firstMark ? firstMarkRef : undefined}
              data-faint={faint && part.kind !== "same" ? "" : undefined}
              className={markClass(part.kind, faint)}
            >
              {part.text}
            </span>
          ))}
        </article>
      </div>
    </div>
  );
}
