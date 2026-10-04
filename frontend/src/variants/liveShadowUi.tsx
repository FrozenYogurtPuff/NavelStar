import type { ReactNode } from "react";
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
import { markNewlines } from "../diffMarks";
import type { LiveFaint, LiveFieldDiff, LiveGhost, LiveRowMark } from "../liveShadow";
import { useSession } from "../session";
import { useRevealItem } from "./CollabDock";

/**
 * 「点这一处 diff，回侧栏看那张卡」（L7x）。
 *
 * **点中的是哪一条不从 DOM 上猜**：屏幕上画着的这一片红绿，全都属于 live 手上正亮着的
 * 那一条（`session.liveTarget`）——影子那一层本来就是照它算出来的。去 DOM 上找一个
 * `data-…-id` 再反查，是把同一件事记第二遍。
 *
 * 没有正亮着的那一条时回 `null`：这一片红绿本来就不在屏幕上。
 */
export function useRevealLiveItem(): (() => void) | null {
  const session = useSession();
  const reveal = useRevealItem();
  const itemId = session.liveTarget?.itemId ?? null;
  if (itemId === null) return null;
  return () => reveal(itemId);
}

/**
 * 罩在一处 diff 上的那层「点得动」。
 *
 * 用 `<button>` 而不是给外面那一行加 `onClick`：那些行自己有事要做（选中这一章、
 * 打开那张卡），抢了它们的点击就是拿走作者原来的操作。这一层只包**影子自己**——
 * 绿影那一行、行尾那句短话、正文上那一段候选色带，它们今天点下去什么都不会发生。
 */
export function LiveHit({
  children,
  className,
  ghost,
}: {
  children: ReactNode;
  className?: string;
  /**
   * 绿影那一行的名字，原样挂在**最外面那一层**上（`data-live-ghost`）。
   *
   * 挂在里面那一层不行：有测试按「绿影前面那一行是谁」认落点（`previousElementSibling`），
   * 套一层之后它问的就是按钮里面的东西了——真跑出来红过一次。
   */
  ghost?: string;
}) {
  const reveal = useRevealLiveItem();
  /*
    没有正亮着的那一条时退成一个不吃指针的壳。

    **这一支今天不可达，标为未覆盖**（CONTROL 2026-09-18 拆掉它没红）。七处调用点全都
    由 `session.liveTarget` 派生的条件守着：`LiveName` / `LiveFields` 要 `mark`（影子
    是照那一条算的）、两处绿影要 `ghosts` 非空、`TensedEditor` 那两处要 `liveText` /
    `liveFields` 有东西——没有正亮的那一条时，这一层根本不渲染。

    留着是因为它保住了 DOM 的形状（`data-live-ghost` 那一格还在，有测试按「绿影前面
    那一行是谁」认落点）；将来有谁在没守住的地方用了它，坏法是「点不动」而不是崩。
  */
  if (reveal === null) {
    return (
      <div data-live-ghost={ghost} className={className}>
        {children}
      </div>
    );
  }
  /*
    用 `role="button"` 的 `<span>`，不用真的 `<button>`：这一层常常落在**一颗按钮里面**
    （章行、节拍行、节点卡本身就是按钮），嵌一个真 `<button>` 是非法 DOM。
    `stopPropagation` 挡住外面那一层自己的点击——作者点的是这一处 diff，不是「选中这一章」。
  */
  return (
    <span
      role="button"
      tabIndex={0}
      data-live-ghost={ghost}
      aria-label="在协作栏里看这一条提议"
      onClick={(event) => {
        event.stopPropagation();
        reveal();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.stopPropagation();
        event.preventDefault();
        reveal();
      }}
      className={`cursor-pointer text-left ${className ?? ""}`}
    >
      {children}
    </span>
  );
}

/**
 * 罩在真实那一行上的样子。
 *
 * **真实那一行照旧画着、照旧在它原来的位置上**（prd：真实数据不随显示改变），这里
 * 只往外层加几个类。红影那一档特意不用 `opacity`：淡下去像「这一行没启用」，而它说的
 * 是「这一行要被拿掉」。
 */
export function liveMarkClass(mark: (LiveRowMark & LiveFaint) | undefined): string {
  if (mark === undefined) return "";
  const tone = mark.faint ? FAINT_TONE : FULL_TONE;
  switch (mark.of) {
    case "removed":
      return tone.removed;
    case "focus":
      return tone.focus;
    case "changed":
      return tone.changed;
  }
}

/** 正看着的那一处：原样，一个字没改。 */
const FULL_TONE = {
  removed: "bg-[#f6e0e0] ring-1 ring-[#e3bcbc]",
  focus: "bg-[#fdf7ec] ring-1 ring-[#d8b775]",
  changed: "bg-[#fdf7ec] ring-1 ring-[#e6d3ae]",
} as const;

/**
 * 本轮已经走过的那几处：**很浅**（作者 2026-09-20：「前面的 T-1 个 step 可以是颜色
 * 非常浅的 diff」）。
 *
 * **浅只落在底色和描边上，一个字都不碰。** 这一条是承重的，不是审美：作者那本书一章
 * 一万多字、一轮可能几十条提议，叠到十几层时整页都是浅底——**字要是也跟着淡，他就读不了
 * 稿子了**（CONTROL 2026-09-20 点名要当心的正是这件事）。所以这里用的是底色的 alpha
 * （`/30`、`/40`），不是 `opacity-*`：`opacity` 会把这一行连字一起淡掉。
 *
 * 同理不动逐字 diff 那几段的颜色（`markClass`）：那是「改了哪几个字」，浅到看不见就等于
 * 没画。浅与不浅靠底色分，一眼就分得开。
 */
const FAINT_TONE = {
  removed: "bg-[#f6e0e0]/30 ring-1 ring-[#e3bcbc]/40",
  focus: "bg-[#fdf7ec]/40 ring-1 ring-[#d8b775]/40",
  changed: "bg-[#fdf7ec]/40 ring-1 ring-[#e6d3ae]/40",
} as const;

/**
 * 行尾那一句短话：那个色块说的是什么。
 *
 * 只有颜色的话，作者看不出「红」是要删掉、还是被并进了别处。话要短——章树只有 232px
 * 宽，一句长话会把章名挤没。
 *
 * **改名那一档回 `undefined`**：名字上那串红绿自己就是那句话，再写一句「提议改这一行」
 * 是同一件事说两遍。
 */
export function liveMarkLabel(mark: (LiveRowMark & LiveFaint) | undefined): string | undefined {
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
export function LiveName({ mark, title }: { mark: (LiveRowMark & LiveFaint) | undefined; title: string }) {
  /*
    **没有影子的时候一层壳都不加。** 包一个 `<span>` 看着没差别，DOM 里却多了一层：
    `volumes.test.tsx` 数的就是章名那一格有几个孩子（写了章纲两格、没写一格），多一层
    当场把那一条判红。屏幕上不显形的改动照样是改动。
  */
  if (mark === undefined) return <>{title}</>;
  if (mark.of !== "changed") {
    return (
      <LiveHit className={mark.of === "removed" ? "line-through decoration-[#b98686]" : undefined}>
        {title}
      </LiveHit>
    );
  }
  /*
    只画**名字那一格**（`title`）。按顺序取第一格不行：改范围那一类给的是 `range`，
    取第一格会把范围的引文画到节拍名的位置上。没有这一格（改的是别的格）就照原样画名字，
    ~~那几格由 `LiveFields` 另起一行画~~——那几格只画在**它们平时显示的地方**（`rowFields` 头上那条规矩）。
  */
  return (
    <LiveCell mark={mark} field="title">
      {title}
    </LiveCell>
  );
}

/**
 * 一行上**这一行平时本来就显示**的那几格里，改了的那几格（作者 2026-10-05：「左侧参考资料列表应该只显示标题与何时参考的
 * diff。正文部分要显示正文的diff」）。
 *
 * **规矩（所有列表 / 侧栏那一行都照这一条）**：行上只画它平时显示的那几格的 diff；别的格改了，这一行只靠底色和「改动」
 * 标记（`liveMarkClass` / `liveMarkLabel`）说「这一条被动了」，不把别的格的内容搬到这一行来——那几格画在它们平时显示的
 * 地方（详情、正文框、放大全屏）。~~`LiveFields` 把这一条所有改了的非名字格都画进这一行~~：参考资料那一行因此挂出了一整段
 * 正文的红绿（作者截图上左栏那一大段）。
 *
 * `shows` 写这一行显示哪几格（判定层 `Fields` 的键）。**每一处调用点自己写**：一行显示什么只有画它的那一处知道，在这里
 * 按 kind 猜就是第二份说法。名字那一格（`title`）由 `LiveName` 画在名字的位置上，这里不收它——收了同一格会画两遍。
 */
export function rowFields(
  mark: (LiveRowMark & LiveFaint) | undefined,
  shows: readonly string[],
): readonly LiveFieldDiff[] {
  if (mark === undefined || mark.of !== "changed") return NO_ROW_FIELDS;
  return mark.fields.filter((one) => one.key !== "title" && shows.includes(one.key));
}

const NO_ROW_FIELDS: readonly LiveFieldDiff[] = [];

/**
 * 行上**一格**：这一格改了就原位画它的逐字 diff，没改照原样（`children` 就是这一格平时画的东西）。还是那一格的位置和样子
 * ——外面那一层的类（`line-clamp-1`、字号、颜色）由调用点照旧给。
 *
 * 名字那一格走 `LiveName`（它还要管红影的删除线），别的格走这里。
 */
export function LiveCell({
  mark,
  field,
  children,
}: {
  mark: (LiveRowMark & LiveFaint) | undefined;
  /** 判定层 `Fields` 的键：`title`、`useWhen`、`description`…… */
  field: string;
  children: ReactNode;
}) {
  if (mark === undefined || mark.of !== "changed") return <>{children}</>;
  const changed = mark.fields.find((one) => one.key === field);
  if (changed === undefined) return <>{children}</>;
  return (
    <LiveHit>
      <LiveCharDiff before={changed.before} after={changed.after} />
    </LiveHit>
  );
}

/** 一格字的逐字 diff。 */
export function LiveCharDiff({ before, after }: { before: string; after: string }) {
  return (
    <>
      {diffChars(before, after).map((part, at) => (
        // 逐字 diff 的片段没有自己的 id，位置就是它的身份（同 `changeText.tsx`）。
        // `data-diff`：增 / 删那几段认得出来（测试、e2e 按它数，不按颜色类名猜）；没动的那几段不带。
        <span key={at} data-diff={part.kind === "same" ? undefined : part.kind} className={markClass(part.kind)}>
          {markNewlines(part.text, part.kind)}
        </span>
      ))}
    </>
  );
}

/**
 * 那几格**不是名字**的字段：一行一格，标签在前。
 *
 * 和 `LiveName` 分开，因为名字那一格画在行上原来放名字的地方，剩下的只能另起一行。
 * 名字那一格在这里跳过，不然同一格会画两遍。
 *
 * **只画 `shows` 里那几格**（`rowFields`，规矩写在它头上）。~~所有改了的非名字格都画~~——那样别的格的内容会被搬进这一行。
 * 一行要是有自己固定显示那一格的位置（参考资料那一行的「何时参考」），就别用这个另起一行，用 `LiveCell` 原位换。
 */
export function LiveFields({
  mark,
  shows,
}: {
  mark: (LiveRowMark & LiveFaint) | undefined;
  /**
   * 这一行平时显示哪几格（判定层 `Fields` 的键，名字那一格除外）。
   *
   * 暂时可以不给（= 从前那样，所有改了的非名字格都画）：参考资料那一行先改（作者等着的那一处），别的几处在自查那几笔里逐一
   * 定下来，全部定完这一格改成必填。
   */
  shows?: readonly string[];
}) {
  const rest =
    shows === undefined
      ? mark === undefined || mark.of !== "changed"
        ? NO_ROW_FIELDS
        : mark.fields.filter((one) => one.key !== "title")
      : rowFields(mark, shows);
  if (rest.length === 0) return null;
  return (
    <LiveHit className="block w-full">
      {rest.map((field) => (
        // 最多两行：232px 的侧栏里一段引文能拖出很长，而卡上那一份是完整的。
        <span key={field.key} data-live-field={field.key} className="line-clamp-2 block whitespace-pre-wrap text-[12px] leading-5 text-[#9a8f84]">
          {field.label}
          <span className="ml-1">
            <LiveCharDiff before={field.before} after={field.after} />
          </span>
        </span>
      ))}
    </LiveHit>
  );
}

/**
 * 新位置那一行绿影。
 *
 * **它不是一行真的记录**：不可点、不进 tab 顺序、没有任何写入口。作者要改它得先采纳
 * 那一条提议（prd：应用之后才算数）。`indent` 让章行和节拍行各自对齐自己那一栏。
 */
export function LiveGhostRow({
  ghost,
  indent,
}: {
  ghost: LiveGhost & LiveFaint;
  indent: string;
}) {
  /*
    浅的那几层跟着浅，口径与 `liveMarkClass` 一字不差：**只动底色和描边，不动字**。
    叠到十几层时整页都是浅底，字要是也跟着淡，作者就读不了稿子了。
  */
  const tone = ghost.faint
    ? "border-[#a8cdb4]/40 bg-[#dff0e2]/35"
    : "border-[#a8cdb4] bg-[#dff0e2]";
  return (
    <LiveHit
      ghost={ghost.title}
      className={`mb-1 block w-full rounded-lg border border-dashed ${tone} py-1 text-[13px] text-[#2f6b41] ${indent}`}
    >
      <div>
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
    </LiveHit>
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
    <LiveHit
      ghost={ghost.title}
      className="flex min-h-[214px] w-[220px] min-w-[220px] flex-none flex-col rounded-[20px] border border-dashed border-[#a8cdb4] bg-[#dff0e2] p-4 text-[#2f6b41]"
    >
      <span className="flex min-w-0 flex-1 flex-col">
      <span className="text-[11px] font-semibold tracking-[0.08em]">
        {ghost.moved ? "挪到这里" : "提议新增"}
      </span>
      <span className="mt-1 line-clamp-2 text-[16px] font-medium leading-5">{ghost.title}</span>
        {ghost.note !== "" && (
          <span className="mt-1 line-clamp-3 text-[12px] leading-4 opacity-70">{ghost.note}</span>
        )}
      </span>
    </LiveHit>
  );
}

/**
 * 新位置那一颗绿影胶囊：故事计划页线那一栏、大纲页快速道上那一排胶囊的形状（提议卡 fe-newkinds）。
 *
 * 和 `LiveGhostRow` / `LiveGhostCard` 是**同一件事的第三个形状**——胶囊要排在真实的胶囊中间、和它们一样高，摆成一整行就把
 * 那一排撑散了。红绿两色、「挪到这里 / 提议新增」那句话、以及「不可点、不进 tab 顺序、没有任何写入口」三样一字不差：同一条
 * 提议在几处该长得像同一件事。新添的线带着提议里那一格颜色（`LiveGhost.color`），和真实的胶囊一样在名字前面摆一个点。
 */
export function LiveGhostCapsule({ ghost }: { ghost: LiveGhost & LiveFaint }) {
  const tone = ghost.faint ? "border-[#a8cdb4]/40 bg-[#dff0e2]/35" : "border-[#a8cdb4] bg-[#dff0e2]";
  return (
    <LiveHit
      ghost={ghost.title}
      className={`inline-flex items-center gap-1.5 rounded-full border border-dashed ${tone} px-3 py-1.5 text-[12px] text-[#2f6b41]`}
    >
      {ghost.color !== undefined && (
        <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: ghost.color }} />
      )}
      {ghost.title}
      <span className="rounded bg-white/70 px-1 text-[11px]">{ghost.moved ? "挪到这里" : "提议新增"}</span>
    </LiveHit>
  );
}
