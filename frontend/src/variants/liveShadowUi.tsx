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

import {
  DIFF_SIDE,
  diffChars,
  diffParagraphs,
  diffText,
  markClass,
  PEEK_FOLD_AFTER,
  PEEK_FOLD_AFTER_ONE_LINE,
  peekParts,
  previewPieces,
} from "../diff";
import { markNewlines, ParagraphDiff } from "../diffMarks";
import { liveValueOf, type LiveFaint, type LiveGhost, type LiveLayer, type LiveRowMark } from "../liveShadow";
import { useOptionalSession, useSession } from "../session";
import { useRevealItem } from "./CollabDock";
import { useShownDiffView } from "./DiffViewPicker";
import { EditableLiveDiff } from "./EditableLiveDiff";
import { useTextCellEdit } from "./proposalCellEdit";

/**
 * 正在查看历史修改（已处理的卡 ↗，`Session.liveRecalled`）：各页影子上那几个小标签换一种说法（CONTROL 10-30）——这时画的是已经采纳 / 没采纳的那一笔，
 * 「提议新增」「要删掉」「将挪到 …」是反话。只换小标签；颜色、划线、位置照旧。预览待处理照旧说原来那几句。
 *
 * **不强求外面有会话**（同 `useLiveLock`）：节拍那一排（`OutlineBeats`）这类原来不碰会话的件也读它，没有会话就当没在看历史修改。
 */
export function useLiveRecalled(): boolean {
  return (useOptionalSession()?.liveRecalled ?? null) !== null;
}

/**
 * 新添的那一块（绿影）上那枚小标签。看历史修改时「新增」（~~「当时新增」~~：CONTROL 10-30 不用「提议」「要」「将」，也不加「当时」——作者嫌
 * 「当时的改动」拗口）；预览待处理照旧「提议新增」。各页的绿影都从这里取，两种说法只写这一处。
 */
export function liveAddedWord(recalled: boolean): string {
  return recalled ? "新增" : "提议新增";
}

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
  faint = false,
}: {
  children: ReactNode;
  className?: string;
  /**
   * 这一块画的是**浅的那几层**（本轮走过的那几处，或者正看着的那一条已经应用了）：挂 `data-live-faint`。逐字 diff 本身不分浅深
   * （`LiveCharDiff` 一律画正常的红绿），落到改动上（`landing.ts` 的 `firstLiveMark`）只能靠这一格认出哪一块是正看着的那一条画的——
   * 同一张卡上前一条改过的那一格还画着，落点按 DOM 顺序会先碰到它。
   */
  faint?: boolean;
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
    由 `session.liveTarget` 派生的条件守着：`LiveName` / `LiveCell` 要 `mark`（影子
    是照那一条算的）、两处绿影要 `ghosts` 非空、`TensedEditor` 那两处要 `liveText` /
    `liveFields` 有东西——没有正亮的那一条时，这一层根本不渲染。

    留着是因为它保住了 DOM 的形状（`data-live-ghost` 那一格还在，有测试按「绿影前面
    那一行是谁」认落点）；将来有谁在没守住的地方用了它，坏法是「点不动」而不是崩。
  */
  if (reveal === null) {
    return (
      <div data-live-ghost={ghost} data-live-faint={faint ? "" : undefined} className={className}>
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
      data-live-faint={faint ? "" : undefined}
      // ~~「在协作栏里看这一条提议」~~（作者 10-29 文案自查，CONTROL 定）
      aria-label="在协作栏里看提议"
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

/**
 * 正看着的那一处：原样，一个字没改。
 *
 * 罩红那一档带 `DIFF_SIDE.removed`：显示新版时要删的那一行不画，显示旧版时底色变淡（`diffView.css`）。改动 / 「就是这一行」那两档不是哪一侧
 * 独有的（那一行两版里都在），不挂。
 */
const FULL_TONE = {
  removed: `${DIFF_SIDE.removed} bg-(color:--c-f6e0e0) ring-1 ring-(color:--c-e3bcbc)`,
  focus: "bg-(color:--c-fdf7ec) ring-1 ring-(color:--c-d8b775)",
  changed: "bg-(color:--c-fdf7ec) ring-1 ring-(color:--c-e6d3ae)",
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
  removed: `${DIFF_SIDE.removed} bg-(color:--c-f6e0e0)/30 ring-1 ring-(color:--c-e3bcbc)/40`,
  focus: "bg-(color:--c-fdf7ec)/40 ring-1 ring-(color:--c-d8b775)/40",
  changed: "bg-(color:--c-fdf7ec)/40 ring-1 ring-(color:--c-e6d3ae)/40",
} as const;

/**
 * 新添的那一组（大纲页快速道那棵树里新添 / 挪来的一卷）分组标题的底色：绿，形状同 `liveMarkClass` 那三档（底色 + 一圈细描边），
 * **不是**绿影那种虚线胶囊——树里再画一颗胶囊，就和上面那一排的胶囊长成两条一模一样的（作者 10-05：「侧边栏现在会显示两条
 * 一模一样的新增」）。浅的那一层同 `FAINT_TONE`：只动底色和描边。
 */
export function liveAddedClass(faint: boolean): string {
  return faint ? `${DIFF_SIDE.added} bg-(color:--c-dff0e2)/35 ring-1 ring-(color:--c-a8cdb4)/40` : `${DIFF_SIDE.added} bg-(color:--c-dff0e2) ring-1 ring-(color:--c-a8cdb4)`;
}

/**
 * 绿影那一种底（虚线框 + 绿底）：一行绿影（`LiveGhostRow`、大纲那一行）、一颗绿影胶囊、新添的那一块（分类、对应正文那一枚……）都是这一份。浅的那一层同
 * `FAINT_TONE`：只动底色和描边。带 `DIFF_SIDE.added`：显示旧版时不画，显示新版时底色变淡。~~每一处各抄一份这两串~~（六处，10-15 收成这一个）。
 */
export function liveGhostTone(faint: boolean): string {
  return faint ? `${DIFF_SIDE.added} border-(color:--c-a8cdb4)/40 bg-(color:--c-dff0e2)/35` : `${DIFF_SIDE.added} border-(color:--c-a8cdb4) bg-(color:--c-dff0e2)`;
}

/**
 * 行尾那一句短话：那个色块说的是什么。
 *
 * 只有颜色的话，作者看不出「红」是要删掉、还是被并进了别处。话要短——章树只有 232px
 * 宽，一句长话会把章名挤没。
 *
 * **改名那一档回 `undefined`**：名字上那串红绿自己就是那句话，再写一句「提议改这一行」
 * 是同一件事说两遍。
 *
 * `recalled`：正在查看历史修改（`useLiveRecalled`）。那时删掉的那一行早就删了，「要删掉」是反话，说「删掉」（CONTROL 10-30）。**必填**：每一处
 * 调用都得说清自己在不在看历史修改，漏一处编译就过不去。
 */
export function liveMarkLabel(mark: (LiveRowMark & LiveFaint) | undefined, recalled: boolean): string | undefined {
  if (mark === undefined) return undefined;
  switch (mark.of) {
    case "removed":
      if (mark.moved) return "挪走";
      if (mark.dissolved === true) return "解散";
      if (mark.into !== null) return `并进「${mark.into}」`;
      return recalled ? "删掉" : "要删掉";
    case "focus":
      return "动这一行";
    case "changed":
      return undefined;
  }
}

/**
 * 一行的名字。`changed` 那一档画逐字 diff，别的照原样。
 *
 * 逐字用 `diffChars`（`LiveCharDiff` 的 `oneLine`）——改名是一行字，长不到要上下对照那一
 * 步（`diffLayout` 那条判据是给长字段一段一段判的，正文那一份走 `diffText` + `diffParagraphs`）。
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
      // 要删掉的那一行的名字划掉：它是旧版那一侧（`DIFF_SIDE.before`，显示新版不画、显示旧版去掉删除线）。「就是这一行」那一档两版都在。
      <LiveHit className={mark.of === "removed" ? `${DIFF_SIDE.before} line-through decoration-(color:--c-b98686)` : undefined}>
        {title}
      </LiveHit>
    );
  }
  /*
    只画**名字那一格**（`title`）。按顺序取第一格不行：改范围那一类给的是 `range`，
    取第一格会把范围的引文画到节拍名的位置上。没有这一格（改的是别的格）就照原样画名字，
    ~~那几格由 `LiveFields` 另起一行画~~——那几格只画在**它们平时显示的地方**（`LiveCell` 头上那条规矩）。
  */
  return (
    <LiveCell mark={mark} field="title">
      {title}
    </LiveCell>
  );
}

/**
 * 「改动」那一句：这一行被原地改了（`changed`），而改的那几格**一格都不画在这一行上**——别的格的 diff 不搬进来，行上就靠底色和这一句
 * 说「这一条被动了」（CONTROL 10-05：「设定卡列表那一行补上『被动了』的底色……和资料那一行一致」）。改的格里有这一行显示的（名字、
 * 何时参考……），那几个红绿自己就是那句话，不再多写一句（同 `liveMarkLabel` 改名那一档）。
 *
 * `shows` 写这一行显示哪几格（判定层 `Fields` 的键）。整格 value 那一类（`liveValueMarkOf`）没有格，总是「改动」。
 */
export function liveChangedLabel(mark: (LiveRowMark & LiveFaint) | undefined, shows: readonly string[]): string | undefined {
  if (mark === undefined || mark.of !== "changed") return undefined;
  return mark.fields.some((one) => shows.includes(one.key)) ? undefined : "改动";
}

/**
 * 列表那一行**一两行的预览**那一格（章树那一行的章纲预览、计划节点那一行的摘要预览——~~链上那张卡~~ 2026-10-06 取消了）：live 正看着的这一条要是把这一格
 * 那一整段换了一份（整格 value：改章纲、改节点正文），就画它的逐字 diff，没在改就照原样（`children`）。CONTROL 10-05：「作者给的样板
 * 就是『资料那一行的何时参考（一行预览）要画 diff』，同一个道理。」
 *
 * - **从改动那一行起**（`previewPieces`）：预览只露一两行，从头摆的话改动落在后面就一个颜色都看不到；收起来的那一截画成一个「…」。
 * - **行数限制照旧**：外面那一层的 `line-clamp` / `truncate` 不动；**换行算数**：只在 diff 这一层给 `pre-wrap`，没在改的时候预览
 *   一个像素都不变。
 * - 按 `subject` 认这一条（`liveValueOf`）：侧栏那一条说的是别的章 / 节点时这一格不画。
 * - `oneLine`：外面那一层只露一行（计划页左栏节点那一行）——窗口收得更窄（`PEEK_FOLD_AFTER_ONE_LINE`），不然改动整个落到第二行、被剪掉。
 * - **按段、按句判**（作者 10-06、10-07）：改得碎的那一句（挨着的几句并成一块；整段都碎就是整段）只摆改后、加上的字标绿（`peekParts`，
 *   同协作栏卡上收着的两行）——一两行里先摆一整截红，改后那一截就被行数限制剪没了。别的照旧逐字。
 */
export function LiveValuePreview({ subject, oneLine = false, children }: { subject: string; oneLine?: boolean; children: ReactNode }) {
  const session = useSession();
  // 显示旧版时，改得碎的那几句留原句、不留改后（`peekParts` 的 `side`）：只摆改后再藏掉绿的，剩下的读不成哪一版。
  const side = useShownDiffView() === "old" ? "before" : "after";
  return (
    <LiveValuePreviewOf layers={session.liveLayers} side={side} subject={subject} oneLine={oneLine}>
      {children}
    </LiveValuePreviewOf>
  );
}

/** 一屏几百行那几处（章树、故事线大纲）递给每一行的那几样：live 那几层、改得碎的句子留哪一版（`LiveValuePreviewOf`）。 */
export type LivePreviewSide = "before" | "after";

/**
 * 同 `LiveValuePreview`，**live 那几层、留哪一版由调用处递**（EXP-BATCH2 单 5 · M4，EXP-BATCH4 单 20 · B3）：一屏几百行（章树每一章、故事线大纲每一个
 * 节点）每一行都有这一格，~~每一格自己订阅会话~~——作者每打一个字会话换一份，几百格跟着全画一遍（真浏览器采样）。调用处在外面那一层读一次
 * （`useSession().liveLayers`、`useShownDiffView()`），经它自己那一层的上下文递下来。
 */
export function LiveValuePreviewOf({
  layers,
  side,
  subject,
  oneLine = false,
  children,
}: {
  layers: readonly LiveLayer[];
  side: LivePreviewSide;
  subject: string;
  oneLine?: boolean;
  children: ReactNode;
}) {
  const live = liveValueOf(layers, subject);
  if (live === null) return <>{children}</>;
  let folded = false;
  return (
    <LiveHit>
      <span data-live-preview="" className="whitespace-pre-wrap">
        {previewPieces(
          peekParts(diffParagraphs(diffText(live.before, live.after)), side),
          oneLine ? PEEK_FOLD_AFTER_ONE_LINE : PEEK_FOLD_AFTER,
        ).map((piece, at) => {
          if (piece.kind === "folded") {
            // 连着两块收起来的（换行前那一截、句首前那一截）只画一个「…」。
            if (folded) return null;
            folded = true;
            return (
              <span key={at} className="text-(color:--c-b3a99e)">
                …
              </span>
            );
          }
          folded = false;
          return (
            <span key={at} data-diff={piece.kind === "same" ? undefined : piece.kind} className={markClass(piece.kind)}>
              {markNewlines(piece.text, piece.kind)}
            </span>
          );
        })}
      </span>
    </LiveHit>
  );
}

/**
 * 行上**一格**：这一格改了就原位画它的逐字 diff，没改照原样（`children` 就是这一格平时画的东西）。还是那一格的位置和样子
 * ——外面那一层的类（`line-clamp-1`、字号、颜色）由调用点照旧给。名字那一格走 `LiveName`（它还要管红影的删除线），别的格走这里。
 *
 * **规矩（作者 2026-10-05，所有列表 / 侧栏那一行都照这一条）**：「左侧参考资料列表应该只显示标题与何时参考的diff。正文部分要
 * 显示正文的diff。」——行上只画**它平时显示的那几格**的 diff；别的格改了，这一行只靠底色和「改动」标记（`liveMarkClass` /
 * `liveChangedLabel`）说「这一条被动了」，不把别的格的内容搬到这一行来；那几格画在它们平时显示的地方（详情那一框、正文框、放大全屏）。
 * 行上一两行的**预览**那一格（章纲预览、节点正文预览）算这一行显示的格，那一整段换了一份就画（`LiveValuePreview`）。
 *
 * **只画每条记录的主显示处**——列表那一行和详情 / 正文那一框（CONTROL 10-05 定）。同一个名字在别处的回声（创作页卷抬头上的卷名和
 * 卷纲预览、线那一段的段抬头、正文抬头上那一小行卷名、面包屑、选择框）不追：那是同一个名字在第二处、第三处的又一次显示，追下去没有
 * 尽头，而作者要看的那一处已经画了。
 *
 * 所以行上画 diff 只有这两个件，**放在哪一格就画哪一格**：一行显示什么只有画它的那一处知道，结构上就搬不进别的格。~~`LiveFields`
 * 另起一行，把这一条所有改了的非名字格都画进这一行~~（10-05 撤了）：参考资料那一行因此挂出一整段正文的红绿（作者截图上左栏那一
 * 大段），时间点那一行挂出描述、节拍那一行挂出范围的引文——都是别处显示的格。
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
      <LiveCharDiff before={changed.before} after={changed.after} oneLine />
    </LiveHit>
  );
}

/**
 * 一格字的 diff。
 *
 * - **长字段**（缺省：详情那一框的正文 / 摘要、设定卡描述、时间点描述……）**按段、按句排**（`ParagraphDiff`，作者 10-06、10-07）：改得碎的
 *   那一句（挨着的几句并成一块）原句（红、删除线）紧跟改后（绿）、就地在段里；整段每一句都碎时整段原文在上、改后在下；别的逐字。
 * - **`oneLine`**：一行的格（名字、何时参考、登场退场、行上那几格）只画逐字。一行字长不到要上下对照那一步（`LiveName` 头上），而行上
 *   那几格外面是 `line-clamp-1` / `truncate`，拆成上下两行，改后那一行就被剪掉了。
 */
export function LiveCharDiff({
  before,
  after,
  oneLine = false,
  editable = false,
}: {
  before: string;
  after: string;
  oneLine?: boolean;
  /**
   * 这一格是作者读、改「改完之后」的那一处（详情那一框、设定卡描述、资料正文、守则、笔记、书名……，作者 10-15 第 4 条）：认得出是 live 正看着的那一条
   * 提议的哪一格（`useTextCellEdit`）就能直接在上面改；认不出照旧只读。列表那一行上的（`LiveCell`、`LiveName`）不给——那几行本身是按钮。
   */
  editable?: boolean;
}) {
  if (editable) return <EditableCharDiff before={before} after={after} oneLine={oneLine} />;
  if (!oneLine) return <ParagraphDiff before={before} after={after} />;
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

/** `LiveCharDiff` 带 `editable` 的那一支：认得出就是能改的那一份（`EditableLiveDiff`），认不出照旧只读。 */
function EditableCharDiff({ before, after, oneLine }: { before: string; after: string; oneLine: boolean }) {
  const edit = useTextCellEdit(after);
  if (edit === null) return <LiveCharDiff before={before} after={after} oneLine={oneLine} />;
  // 换一格（换了一条提议、同一条的另一格）就换一份手上的字：`key`。
  return <EditableLiveDiff key={edit.key} before={before} after={after} oneLine={oneLine} edit={edit} />;
}

/*
  ~~`LiveFields`：那几格不是名字的字段，另起一行、一行一格、标签在前~~——10-05 撤了，理由写在 `LiveCell` 头上（行上只画它平时
  显示的那几格）。最后三处用它的（时间点那一行的描述、节拍那一行的范围、计划节点两处）各自画在它们平时显示的地方。
*/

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
  const tone = liveGhostTone(ghost.faint);
  const recalled = useLiveRecalled();
  return (
    <LiveHit
      ghost={ghost.title}
      faint={ghost.faint}
      className={`mb-1 block w-full rounded-lg border border-dashed ${tone} py-1 text-[13px] text-(color:--c-2f6b41) ${indent}`}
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
          {ghost.moved ? "挪到这里" : liveAddedWord(recalled)}
        </span>
      </div>
        {ghost.note !== "" && <div className="truncate text-[12px] opacity-70">{ghost.note}</div>}
      </div>
    </LiveHit>
  );
}

/*
  ~~`LiveGhostCard`：新位置那一张绿影卡，故事计划页中间那一条链上的形状~~——那条链（横向「当前层」卡片）2026-10-06 随故事线换成大纲
  取消了（作者），大纲上的绿影是一行（`outline/OutlineWorkbench.tsx` 的 `OutlineGhost`，同 `LiveGhostRow` 那一套颜色和那句话）。
*/

/**
 * 新位置那一颗绿影胶囊：故事计划页线那一栏、大纲页快速道上那一排胶囊的形状（提议卡 fe-newkinds）。
 *
 * 和 `LiveGhostRow`（~~`LiveGhostCard`~~）是**同一件事的另一个形状**——胶囊要排在真实的胶囊中间、和它们一样高，摆成一整行就把
 * 那一排撑散了。红绿两色、「挪到这里 / 提议新增」那句话、以及「不可点、不进 tab 顺序、没有任何写入口」三样一字不差：同一条
 * 提议在几处该长得像同一件事。新添的线带着提议里那一格颜色（`LiveGhost.color`），和真实的胶囊一样在名字前面摆一个点。
 */
export function LiveGhostCapsule({ ghost, onOpen }: { ghost: LiveGhost & LiveFaint; onOpen?: () => void }) {
  const tone = liveGhostTone(ghost.faint);
  const recalled = useLiveRecalled();
  const className = `inline-flex items-center gap-1.5 rounded-full border border-dashed ${tone} px-3 py-1.5 text-[12px] text-(color:--c-2f6b41)`;
  const body = (
    <>
      {ghost.color !== undefined && (
        <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: ghost.color }} />
      )}
      {ghost.title}
      <span className="rounded bg-white/70 px-1 text-[11px]">{ghost.moved ? "挪到这里" : liveAddedWord(recalled)}</span>
    </>
  );
  /*
    `onOpen`：点这一颗**打开它自己**（大纲页快速道上新添的那一卷：只读单编，同点真卷打开卷纲，作者 10-05）。给了就是一颗真按钮——
    胶囊那一排不落在别的按钮里面，不必像 `LiveHit` 那样退成 `role="button"` 的 span。不给照旧是「回侧栏看那张卡」那一层。
  */
  if (onOpen !== undefined) {
    return (
      <button
        type="button"
        data-live-ghost={ghost.title}
        // 浅的那几层：落到改动上时不认它（`landing.ts` 的 `firstLiveMark`，同 `LiveHit` 的 `faint`）。
        data-live-faint={ghost.faint ? "" : undefined}
        onClick={onOpen}
        className={`${className} cursor-pointer text-left`}
      >
        {body}
      </button>
    );
  }
  return (
    <LiveHit ghost={ghost.title} faint={ghost.faint} className={className}>
      {body}
    </LiveHit>
  );
}
