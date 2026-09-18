/**
 * 影子长什么样：原位置红影、新位置绿影、逐字 diff、「就是这一行」。
 *
 * 算在 `liveShadow.ts`（纯函数），**画在这里**。两件事分开，是因为画的地方不止一处：
 * 创作页章树、章树里那一截节拍行、大纲页的章行，问的是同一份影子，长的也该是同一个
 * 样子。各画各的话，同一条「挪一章」在章树上是红底、在大纲页上是删除线，而两边都不
 * 报错——作者只会以为这是两件事。
 *
 * 红绿两色直接用 `diff.ts` 的 `markClass`：正文上那份逐字 diff 用的就是它，主界面上
 * 「红删绿增」只该有一份配色（作者原话：「红色删除绿色追加」）。
 */

import { diffChars, markClass } from "../diff";
import type { LiveFieldDiff, LiveGhost, LiveRowMark } from "../liveShadow";

/**
 * 罩在真实那一行上的样子。
 *
 * **真实那一行照旧画着、照旧在它原来的位置上**（prd：真实数据不随显示改变），这里
 * 只往外层加几个类。红影那一档特意不用 `opacity`：淡下去像「这一行没启用」，而它说的
 * 是「这一行要被拿掉」。
 */
export function liveMarkClass(mark: LiveRowMark | undefined): string {
  if (mark === undefined) return "";
  switch (mark.of) {
    case "removed":
      return "bg-[#f6e0e0] ring-1 ring-[#e3bcbc]";
    case "focus":
      return "bg-[#fdf7ec] ring-1 ring-[#d8b775]";
    case "changed":
      return "bg-[#fdf7ec] ring-1 ring-[#e6d3ae]";
  }
}

/**
 * 行尾那一句短话：那个色块说的是什么。
 *
 * 只有颜色的话，作者看不出「红」是要删掉、还是被并进了别处。话要短——章树只有 232px
 * 宽，一句长话会把章名挤没。
 *
 * **改名那一档回 `undefined`**：名字上那串红绿自己就是那句话，再写一句「提议改这一行」
 * 是同一件事说两遍。
 */
export function liveMarkLabel(mark: LiveRowMark | undefined): string | undefined {
  if (mark === undefined) return undefined;
  switch (mark.of) {
    case "removed":
      return mark.into === null ? "要删掉" : `并进「${mark.into}」`;
    case "focus":
      return "动这一行";
    case "changed":
      return undefined;
  }
}

/**
 * 一行的名字。`changed` 那一档画逐字 diff，别的照原样。
 *
 * 逐字用 `diffChars`，和正文上那一份同一个函数——改名是一行字，长不到要上下对照那一
 * 步（`diffLayout` 那条判据是给整段正文的）。
 */
export function LiveName({ mark, title }: { mark: LiveRowMark | undefined; title: string }) {
  /*
    **没有影子的时候一层壳都不加。** 包一个 `<span>` 看着没差别，DOM 里却多了一层：
    `volumes.test.tsx` 数的就是章名那一格有几个孩子（写了章纲两格、没写一格），多一层
    当场把那一条判红。屏幕上不显形的改动照样是改动。
  */
  if (mark === undefined) return <>{title}</>;
  if (mark.of !== "changed") {
    return (
      <span className={mark.of === "removed" ? "line-through decoration-[#b98686]" : undefined}>
        {title}
      </span>
    );
  }
  // 名字那一格由判定层挑（`chapter.rename` 只有它）；没有就退回真实那一行的名字。
  const named = mark.fields[0];
  if (named === undefined) return <span>{title}</span>;
  return <LiveCharDiff before={named.before} after={named.after} />;
}

/** 一格字的逐字 diff。 */
export function LiveCharDiff({ before, after }: { before: string; after: string }) {
  return (
    <>
      {diffChars(before, after).map((part, at) => (
        // 逐字 diff 的片段没有自己的 id，位置就是它的身份（同 `changeText.tsx`）。
        <span key={at} className={markClass(part.kind)}>
          {part.text}
        </span>
      ))}
    </>
  );
}

/**
 * 那几格不是名字的字段（今天只有节拍的「范围」）：一行一格，标签在前。
 *
 * 和 `LiveName` 分开，因为名字那一格画在行上原来放名字的地方，剩下的只能另起一行。
 */
export function LiveFields({ fields }: { fields: readonly LiveFieldDiff[] }) {
  return (
    <>
      {fields.map((field) => (
        <span key={field.label} className="ml-1 text-[12px] text-[#9a8f84]">
          {field.label}
          <span className="mx-1">
            <LiveCharDiff before={field.before} after={field.after} />
          </span>
        </span>
      ))}
    </>
  );
}

/**
 * 新位置那一行绿影。
 *
 * **它不是一行真的记录**：不可点、不进 tab 顺序、没有任何写入口。作者要改它得先采纳
 * 那一条提议（prd：应用之后才算数）。`indent` 让章行和节拍行各自对齐自己那一栏。
 */
export function LiveGhostRow({ ghost, indent }: { ghost: LiveGhost; indent: string }) {
  return (
    <div
      data-live-ghost={ghost.title}
      className={`mb-1 flex items-center gap-2 rounded-lg border border-dashed border-[#a8cdb4] bg-[#dff0e2] py-1 text-[13px] text-[#2f6b41] ${indent}`}
    >
      <span className="min-w-0 flex-1 truncate">{ghost.title}</span>
      {ghost.note !== "" && <span className="shrink-0 text-[12px] opacity-70">{ghost.note}</span>}
      <span className="shrink-0 rounded bg-white/70 px-1.5 text-[11px]">提议新增</span>
    </div>
  );
}
