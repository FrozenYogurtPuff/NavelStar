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
import type { LiveGhost, LiveRowMark } from "../liveShadow";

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
      if (mark.moved) return "挪走";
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
  /*
    只画**名字那一格**（`title`）。按顺序取第一格不行：改范围那一类给的是 `range`，
    取第一格会把范围的引文画到节拍名的位置上。没有这一格（改的是别的格）就照原样画名字，
    那几格由 `LiveFields` 另起一行画。
  */
  const named = mark.fields.find((one) => one.key === "title");
  if (named === undefined) return <>{title}</>;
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
 * 那几格**不是名字**的字段（今天只有节拍的「范围」）：一行一格，标签在前。
 *
 * 和 `LiveName` 分开，因为名字那一格画在行上原来放名字的地方，剩下的只能另起一行。
 * 名字那一格在这里跳过，不然同一格会画两遍。
 */
export function LiveFields({ mark }: { mark: LiveRowMark | undefined }) {
  if (mark === undefined || mark.of !== "changed") return null;
  const rest = mark.fields.filter((one) => one.key !== "title");
  if (rest.length === 0) return null;
  return (
    <>
      {rest.map((field) => (
        // 最多两行：232px 的侧栏里一段引文能拖出很长，而卡上那一份是完整的。
        <span key={field.key} className="line-clamp-2 block text-[12px] leading-5 text-[#9a8f84]">
          {field.label}
          <span className="ml-1">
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
      className={`mb-1 rounded-lg border border-dashed border-[#a8cdb4] bg-[#dff0e2] py-1 text-[13px] text-[#2f6b41] ${indent}`}
    >
      {/*
        **名字和那半截小字各占一行**，不是挤在同一行。1440 的截图上量过：章树只有
        232px，一行里塞「名字 + （254 字）· 2 个节拍 + 提议新增」，名字被 truncate 削成
        了「T.」——绿影上唯一要紧的那一样反而没了。真实的章行本来也是两行（名字 + 章纲
        预览），跟着它摆。
      */}
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{ghost.title}</span>
        <span className="shrink-0 rounded bg-white/70 px-1.5 text-[11px]">
          {ghost.moved ? "挪到这里" : "提议新增"}
        </span>
      </div>
      {ghost.note !== "" && <div className="truncate text-[12px] opacity-70">{ghost.note}</div>}
    </div>
  );
}

/**
 * 新位置那一张绿影卡：故事计划页中间那一条链上的形状。
 *
 * 和 `LiveGhostRow` 是**同一件事的两个形状**——树上那一条是一行，链上这一条要排在
 * 真实的卡中间、和它们一样高，摆成一行就把整条链撑歪了。红绿两色、「挪到这里 /
 * 提议新增」那句话、以及「不可点、不进 tab 顺序、没有任何写入口」三样一字不差：
 * 同一条提议在两处该长得像同一件事。
 */
export function LiveGhostCard({ ghost }: { ghost: LiveGhost }) {
  return (
    <article
      data-live-ghost={ghost.title}
      className="flex min-h-[214px] w-[220px] min-w-[220px] flex-none flex-col rounded-[20px] border border-dashed border-[#a8cdb4] bg-[#dff0e2] p-4 text-[#2f6b41]"
    >
      <span className="text-[11px] font-semibold tracking-[0.08em]">
        {ghost.moved ? "挪到这里" : "提议新增"}
      </span>
      <span className="mt-1 line-clamp-2 text-[16px] font-medium leading-5">{ghost.title}</span>
      {ghost.note !== "" && (
        <span className="mt-1 line-clamp-3 text-[12px] leading-4 opacity-70">{ghost.note}</span>
      )}
    </article>
  );
}
