import { diffChars, markClass } from "../diff";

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
}: {
  before: string;
  after: string;
}) {
  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto bg-[#fffdf9]">
      <div className="mx-auto min-h-full max-w-[760px] px-14 pb-52 pt-7">
        <article
          aria-label="正文预览"
          className="relative z-[2] min-h-[620px] whitespace-pre-wrap break-words px-1 py-5 font-serif text-[20px] leading-[2.15] tracking-[0.01em] text-[#302d2a]"
        >
          {diffChars(before, after).map((part, index) => (
            <span key={index} className={markClass(part.kind)}>
              {part.text}
            </span>
          ))}
        </article>
      </div>
    </div>
  );
}
