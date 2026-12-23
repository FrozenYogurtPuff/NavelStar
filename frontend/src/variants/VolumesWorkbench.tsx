import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRemembered, useRestorePageScroll } from "../pageMemory";
import { ParagraphDiff } from "../diffMarks";
import { CHARACTER_COUNT_RULE, manuscriptCharacterCount } from "../manuscript";
import { chapterHeading, chapterLabel, UNNAMED_CHAPTER, volumeBuckets } from "../model";
import type { Chapter, Volume, Work } from "../types";
import { setAppearance, useOutlineAllBeats, usePanesSwapped } from "../appearance";
import { useLiveLock, useSession } from "../session";
import { batchDeleteMessage } from "../batchDeleteAsk";
import { SelectBar, SelectBox, SelectToggle, useBatchDelete, useListSelection } from "./listSelection";
import { swapPlaceStyle, swapThroughStyle } from "./paneSwap";
import { LeftRail, RAIL_SCROLL_END, useRailInStrip } from "./LeftRail";
import { firstChar, type StripItem, type StripList } from "../tabs/ListStrip";
import { firstLiveMark, useLandOnReveal } from "../landing";
import { PANE_FIT_CLASS } from "./paneFit";
import { SQUEEZE_CLASS, squeezeProps } from "./centerSqueeze";
import { Chevron } from "../ui";
import {
  bucketsWithGhosts,
  ghostsAfter,
  liveAddOf,
  liveShadowOf,
  type LiveFaint,
  type LiveGhost,
  type LiveLayer,
} from "../liveShadow";
import {
  DocumentEditorMode,
  FullscreenIcon,
  type DocumentEditorController,
} from "./DocumentEditorMode";
import { DIFF_SIDE } from "../diff";
import { liveAddedClass, liveAddedWord, liveGhostTone, LiveGhostRow, LiveName, liveMarkClass, liveMarkLabel, useLiveRecalled } from "./liveShadowUi";
import { NO_VOLUMES_OR_CHAPTERS_YET } from "./Onboarding";
import { NewVolumeDialog } from "./NewVolumeDialog";
import { chapterTextCount } from "../contextList";
import { LIST_ROW, LIST_ROW_MARK, LIST_ROW_META, LIST_ROW_NAME, LIST_ROW_OFF, LIST_ROW_ON, ListAction, ListHead, ListNote, ListSearch, ListSegments } from "./ListSkeleton";
import { PreviewManuscript } from "./PreviewManuscript";
import { OutlineBeats } from "./OutlineBeats";
import { ConflictInline } from "./ConflictNotices";
import { ChapterNameField } from "./NameField";
import { RowMenu, useRowMenu } from "./RowMenu";
import { useStructureEdits, volumeMenuItems } from "./structureEdits";

/**
 * 总览里那一行的章纲 / 卷纲换成 diff（提议卡 fe-newkinds）：live 正看着这一篇纲的修改、作者又缩小回了总览（这一次 live 里不再拽回
 * 单编），那一行照样画红删绿增——和单编里那一份（`PreviewManuscript`）同一套颜色（`diff.ts` 的 `markClass`）、同一个分法：按段、按句排，
 * 改得碎的那一句先红后绿、整段都碎才整段上下对照（`ParagraphDiff`，作者 10-06、10-07）。
 *
 * **整块换掉那个框，不是盖一层**，理由同 `PreviewManuscript` 抬头；也就打不进字——预览里敲的字没有地方接得住，派单要的是
 * 「章纲编辑锁住」。
 */
function OutlineDiff({ before, after, className }: { before: string; after: string; className: string }) {
  return (
    <div data-live-outline="" className={`whitespace-pre-wrap ${className}`}>
      <ParagraphDiff before={before} after={after} />
    </div>
  );
}

/**
 * 单编模式开着的是哪一篇：`chapter:<章 id>` 或 `volume:<卷 id>`。
 *
 * 两种 id 各有各的来源，拼上前缀才不会撞——章 id 和卷 id 哪天恰好同名，裸 id 会让
 * 「这一篇还在不在」答错。
 */
export type OutlineDocument =
  | { scope: "chapter"; chapter: Chapter }
  | { scope: "volume"; volume: Volume }
  /**
   * live 正画着的**新添**的一卷 / 一章（作者 10-05：空书上新添一卷带着长卷纲，「在live mode里显示有问题，没有正确预览」）。那一篇
   * 还不在书里，单编里只能看：编辑区整块换成全绿的 diff（`PreviewManuscript`，前文是空串），没有框可打字。`title` / `outline` 是
   * 提议里那一份（`liveAddOf`）。
   */
  | { scope: "volume-new" | "chapter-new"; id: string; title: string; outline: string };

export function outlineDocumentKey(scope: OutlineDocument["scope"], id: string): string {
  return `${scope}:${id}`;
}

/**
 * 键 → 那一篇。`layers` 是 live 正画着的那几层（`session.liveLayers`）：只有新添那两种键要它——**那一篇在不在只由屏幕上画没画着它
 * 说了算**，退出 live、放弃了、采纳了，影子一收它就不在了，单编那一层（`useDocumentEditorMode` 的 `documentExists`）自己退回总览。
 */
export function outlineDocumentOf(
  work: Pick<Work, "chapters" | "volumes">,
  key: string | null,
  layers: readonly LiveLayer[] = [],
): OutlineDocument | undefined {
  if (key === null) return undefined;
  const at = key.indexOf(":");
  const scope = key.slice(0, at);
  const id = key.slice(at + 1);
  if (scope === "chapter") {
    const chapter = work.chapters.find((one) => one.id === id);
    return chapter === undefined ? undefined : { scope, chapter };
  }
  if (scope === "volume") {
    const volume = work.volumes.find((one) => one.id === id);
    return volume === undefined ? undefined : { scope, volume };
  }
  if (scope === "volume-new" || scope === "chapter-new") {
    const added = liveAddOf(layers, scope === "volume-new" ? "volumes" : "chapters", id);
    return added === null ? undefined : { scope, id, ...added };
  }
  return undefined;
}

/**
 * 总览里一块新添的卷 / 一张新添的章卡（`LiveGhost` 的 `add`）：名字 + 纲的全文，纲全是绿字（前文是空串的 diff，换行照留）。
 *
 * **和快速道上那颗胶囊 / 那一行是同一条影子**（`liveShadow.ts`），只是这里多画了纲：列表只画它显示的字段（名字），纲画在总览这一块
 * 和单编里（live mode 的规矩）。底色、描边、浅不浅照 `LiveGhostRow`。`data-live-ghost` 挂在最外面那一层，同那一行。
 *
 * 右上那颗全屏是这一篇的单编（只能看）。live 不替作者开它：新添的一卷 / 一章要看的头一件是**落在哪儿**（排在谁后面），总览一屏就
 * 看全了位置和纲；改纲那两类是改一篇已经在的字，才默认开单编（作者 09-23）。
 */
function LiveNewOutlineBlock({
  ghost,
  added,
  scope,
  onExpand,
}: {
  ghost: LiveGhost & LiveFaint;
  added: { id: string; outline: string };
  scope: "volume" | "chapter";
  onExpand: () => void;
}) {
  const tone = liveGhostTone(ghost.faint);
  const recalled = useLiveRecalled();
  const noun = scope === "volume" ? "卷纲" : "章纲";
  /*
    新卷那一块和真卷一样是 `<section>`，新章那一张和真章卡一样是 `<div>`：认「这一张章卡在哪一卷里」的（`closest("section")`）问到的
    是外面那一卷，不是它自己。
  */
  const Block = scope === "volume" ? "section" : "div";
  return (
    <Block
      data-live-ghost={ghost.title}
      data-live-faint={ghost.faint ? "" : undefined}
      data-live-new={`${scope}:${added.id}`}
      className={
        scope === "volume"
          ? `mb-5 rounded-2xl border border-dashed ${tone} p-3 @min-[400px]:p-4`
          : `rounded-xl border border-dashed ${tone} px-3 py-2.5`
      }
    >
      <div className="flex items-center gap-2">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-(color:--c-2f6b41)" />
        <span
          className={`min-w-0 flex-1 truncate text-(color:--c-2f6b41) ${scope === "volume" ? "text-[14px] font-medium" : "text-[13px]"}`}
        >
          {ghost.title}
        </span>
        <span className="shrink-0 rounded bg-white/70 px-1.5 text-[11px] text-(color:--c-2f6b41)">{liveAddedWord(recalled)}</span>
        <button
          type="button"
          aria-label={`展开${ghost.title}${noun}全屏预览`}
          title={`展开${ghost.title}${noun}全屏预览`}
          onClick={onExpand}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-(color:--c-2f6b41) transition hover:bg-white/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(color:--c-b87819)"
        >
          <FullscreenIcon mode="expand" />
        </button>
      </div>
      {added.outline !== "" && (
        <OutlineDiff
          before=""
          after={added.outline}
          className={
            scope === "volume"
              ? "mt-3 min-h-24 w-full rounded-lg border border-(color:--c-e4ddd5) bg-(color:--c-faf8f4) p-3 text-[14px] leading-6 text-(color:--c-5f554c)"
              : "mt-2 min-h-20 w-full rounded-lg border border-(color:--c-e4ddd5) bg-white p-2.5 text-[13px] leading-6 text-(color:--c-5f554c)"
          }
        />
      )}
    </Block>
  );
}

/**
 * 单编里那一篇正被 live 看着（章纲 / 卷纲修改，提议卡 fe-newkinds）：编辑区整块换成 diff（`DocumentEditorMode` 留给「预览一条
 * 提议」的 `body`）。diff 用的是正文那一套（`PreviewManuscript`），同一份字号、同一份红绿。
 *
 * **锁住编辑靠的就是这一换**：编辑器整个不在了，没有框可打字。~~同时传 `readOnly: true`~~——`body` 一给，`readOnly` 只落在那个
 * 已经被换掉的编辑器上，一格都不起作用（变异把它改成 `false`，全绿）；留着只会让人以为有两道闸。
 */
function outlinePreview(preview: { before: string; after: string } | null, revealToken: number | undefined): { body?: ReactNode } {
  if (preview === null) return {};
  // 换到这一条那一下落到第一处改动上（作者 10-12，`landing.ts`）：`revealToken` 是 `Session.liveReveal` 的号，同正文预览。
  return { body: <PreviewManuscript before={preview.before} after={preview.after} revealToken={revealToken} /> };
}

/**
 * 快速道下面那棵按卷分的树里，一卷绿影的**分组标题**（作者 10-05：「侧边栏现在会显示两条一模一样的新增」）。
 *
 * ~~`LiveGhostRow`~~：上面那一排已经有一颗绿胶囊，树里再画一条胶囊样的绿影，两条一模一样。照真卷的样子来（CONTROL 定的改法）：
 * 真卷在上面是一颗胶囊，在树里是一个分组标题（圆点 + 粗体卷名 + 章数，下面是章 / 「还没有章。」）。新添的这一卷也这样，只是绿底
 * （`liveAddedClass`，底色 + 细描边，不是虚线胶囊）、带「提议新增」。
 *
 * - **新添的**（`ghost.add`）：章数和下面那几行是同一轮落进这一卷的新章（`chapters`）；一章都没有就是「还没有章。」。点卷名打开
 *   只读单编（`onOpen`，同点真卷打开卷纲）。判定层今天把「落进一卷还不存在的卷的新章」判成找不到，所以这一卷底下实际总是空的。
 * - **挪来的**（`volume.move`，同一个毛病）：只有标题那一行，写「挪到这里」——章照旧画在原位那一组底下（罩红的那一组），这里不再
 *   列一遍；章数也不写，那一组的章数在原位那一行上。
 */
function RailGhostGroup({
  ghost,
  chapters,
  onOpen,
}: {
  ghost: LiveGhost & LiveFaint;
  chapters: readonly (LiveGhost & LiveFaint)[];
  onOpen: (() => void) | null;
}) {
  const recalled = useLiveRecalled();
  return (
    // 新添 / 挪来的一卷整组是新版那一侧（`DIFF_SIDE.after`）：显示旧版时连同「还没有章。」那一句一起不画。标题那一行自己带绿底（`liveAddedClass`）。
    <section className={`${DIFF_SIDE.after} mb-7`} data-live-ghost-group={ghost.title}>
      <div
        data-live-ghost={ghost.title}
        // 浅的那几层：落到改动上时不认它（`landing.ts` 的 `firstLiveMark`）。
        data-live-faint={ghost.faint ? "" : undefined}
        className={`mb-2.5 flex items-center gap-2 rounded-md px-1 text-[13px] font-semibold text-(color:--c-2f6b41) ${liveAddedClass(ghost.faint)}`}
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-(color:--c-d79a35)" />
        {onOpen === null ? (
          <span className="min-w-0 flex-1 truncate">{ghost.title}</span>
        ) : (
          <button
            type="button"
            onClick={onOpen}
            className="min-w-0 flex-1 truncate rounded-md text-left transition hover:text-(color:--c-1f4f2e)"
          >
            {ghost.title}
          </button>
        )}
        <span className="shrink-0 rounded bg-white/70 px-1 text-[11px] font-normal text-(color:--c-2f6b41)">
          {ghost.moved ? "挪到这里" : liveAddedWord(recalled)}
        </span>
        {!ghost.moved && <span className="shrink-0 text-[11px] font-normal text-(color:--c-6f9a7c)">{chapters.length}</span>}
      </div>
      {!ghost.moved &&
        chapters.map((chapter, at) => <LiveGhostRow key={`${chapter.title}-${at}`} ghost={chapter} indent="px-2" />)}
      {!ghost.moved && chapters.length === 0 && <p className="px-2 text-[12px] text-(color:--c-a0958a)">还没有章。</p>}
    </section>
  );
}

/**
 * 故事计划的第四格：卷与章的纲目，作者在这里写。
 *
 * **这一格叫「大纲」。** 作者 2026-09-07 给顶栏那排版图标签定名时写的是「大纲
 * （原卷与章）」，所以抬头跟着改成同一个字——顶栏点进来写着「大纲」，进来这一格
 * 的抬头还写「卷与章」，作者会当成两个地方。`PlanPane` 的 id 仍是 `volumes`。
 *
 * **编辑只有这一处。** 创作页那棵卷与章树只给一行小字预览和一个跳过来的箭头——
 * 同一段字在两个地方都能改，作者就得先想清楚自己在哪一边，而两边的失败横条、
 * 两边的合并时机迟早会各说各的。
 *
 * 为什么是第四格而不是节点树里的一层：节点树那一格的轴是「线 + 计划节点」，卷与
 * 章是另一根轴（成品的装订顺序）。两根轴挤进一格，箭头就没有一个确定的落点。
 */
type OutlineFilter = "all" | "with" | "without";
const OUTLINE_FILTERS: readonly { id: OutlineFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "with", label: "有章纲" },
  { id: "without", label: "没章纲" },
];

export function VolumesSurface({
  documentMode,
  paneRef: fitRef,
  paneSqueezed = false,
}: {
  documentMode: DocumentEditorController;
  /**
   * 右边那一块（总览 / 单编）是「这一块」（`paneFit.ts`）：量它多宽（故事计划页那一层的 `useSqueezeGuard`）、里面的东西按它的宽度排。
   * 「卷与章」那条左栏不算。
   */
  paneRef?: (node: HTMLElement | null) => void;
  /** 换过位置、右边那一格窄过「再窄就没法用」的数：那一块和它顶上的「大纲」抬头一起糊上（没换位置时糊的是外面整个中间那一格）。 */
  paneSqueezed?: boolean;
}) {
  const session = useSession();
  /*
    卷头右键「重命名」「上移」「下移」（单子 UIPOLISH 1）：同创作页章树那一行（`useStructureEdits`、`volumeMenuItems` 一份）。重命名在卷头原地改，回车 / ✓ 存、
    Esc / 点别处退回（`ChapterNameField`）。
  */
  const edits = useStructureEdits();
  const volumeMenu = useRowMenu();
  const [volumeMenuId, setVolumeMenuId] = useState<string | null>(null);
  const [renamingVolumeId, setRenamingVolumeId] = useState<string | null>(null);
  const [volumeDraft, setVolumeDraft] = useState("");
  const volumeNameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (renamingVolumeId === null) return;
    volumeNameRef.current?.focus({ preventScroll: true });
    volumeNameRef.current?.select();
  }, [renamingVolumeId]);
  const startVolumeRename = (id: string) => {
    setVolumeDraft(session.planWork.volumes.find((one) => one.id === id)?.title ?? "");
    setRenamingVolumeId(id);
  };
  const menuVolume = volumeMenuId === null ? undefined : session.planWork.volumes.find((one) => one.id === volumeMenuId);
  /**
   * 协作栏和主体换没换位置（`paneSwap.ts`）：换了「卷与章」那条左栏留在最左边，「大纲 · N 字」那条抬头和下面那一块（总览 / 单编）
   * 去右边那一格，协作栏夹在中间、从顶到底。只订阅这一位。
   */
  const panesSwapped = usePanesSwapped();
  /** 右边那一块（总览的滚动区、单编那一块）换过时认的那一格。 */
  const centerPlace = swapPlaceStyle("center", panesSwapped);
  /** 单编模式开着的那一篇；`null` 是总览。 */
  const documentKey = documentMode.documentId;
  const work = session.planWork;
  // 新添那两种键要看 live 正画着什么（`outlineDocumentOf` 上面那段）。
  const openDocument = outlineDocumentOf(work, documentKey, session.liveLayers);

  /**
   * 每一章正文的字数，按章记住上一次数的那一份。
   *
   * 这一格每打一个字都重渲染一遍（章纲、卷纲都在这里写），而作者那本书 161 万字：每次
   * 渲染把全书重数一遍，是每个按键 3ms 起跳（node 里量的，开发模式再乘 2–8）。正文在
   * 这一格里根本改不了，打章纲时每一章的正文都是同一个字符串，比一下就知道不用再数。
   * 每张章卡片右边那个数读的是这一份（~~抬头那个「全书 N 字」~~：那一条 10-06 去掉了）。
   */
  const countsRef = useRef(new Map<string, { body: string; count: number }>());
  const chapterCount = (chapter: Chapter): number => {
    const body = session.drafts[chapter.id] ?? chapter.text;
    const held = countsRef.current.get(chapter.id);
    if (held !== undefined && held.body === body) return held.count;
    const count = manuscriptCharacterCount(body, 0, body.length);
    countsRef.current.set(chapter.id, { body, count });
    return count;
  };
  // ~~全书字数（`manuscriptCount`）~~：只画在顶上那一条抬头上，那一条 10-06 去掉了。
  /**
   * 当前章：创作页正开着的那一章（`session.chapterId`）。大纲里只在它底下列节拍（`OutlineBeats`），别的章不列。
   */
  const currentChapterId = session.chapterId;
  /** 这一章此刻的正文：草稿优先（节拍字数同创作页左栏那一把尺）。 */
  const textOf = (chapter: Chapter) => session.drafts[chapter.id] ?? chapter.text;
  /**
   * 点一拍：跳到创作页、滚到它、选中它。跳和滚走现成的 `openWritingAt`（时序图点一拍走的同一条：切章、把正文滚到那一拍、换页），
   * 它会先把选中的那一拍清掉，所以紧跟着选中这一拍——创作页里选中一拍就是进它的节拍模式，同在创作页左栏点它。
   */
  const pickBeat = (chapterId: string, beatId: string) => {
    session.openWritingAt({ chapterId, beatId });
    session.setBeatId(beatId);
  };
  /**
   * 当前章那一组节拍的影子（创作页左栏那一组同一份算法，`liveShadow.ts`）：一章一组，「排在谁后面」只在它自己那一章里说得通。
   */
  const beatShadowOf = (chapterId: string) => liveShadowOf(liveLayers, { in: "beats", chapterId }, nameOf);
  /*
    哪一章列节拍（作者 10-07：「显示节拍改名为显示全部节拍。勾选时，侧边栏和中间区域应显示所有章的节拍；取消勾选时，仅显示当前章节的
    节拍」）。一个开关管整页三处（左边章树、章卡、章纲单编那一条），记在外观设置里（`appearance.ts` 的 `outlineAllBeats`，跟着人走）：
    - 勾上：有节拍的章都列（当前章照旧列着，一拍都没有时说「这一章还没有节拍」）。~~每一章都列~~：别的章一拍都没有时不摆那一句——
      样例书八章里五章没有节拍，章树、章卡里就多出五行「这一章还没有节拍」，作者要看的是节拍（10-07 自查截图后定的，CONTROL 可推翻）；
    - 不勾：只列当前章（创作页开着的那一章，带「正在写」的那一章）；
    - **live 正画着哪一章节拍的影子，那一章不勾也临时列出来**——不然那条提议在这一页上一个字都看不到；live 一收回到作者的选择，勾选框
      本身一格不动（同大纲镜头「临时摊开、不改作者的设置」）。
    ~~10-06 那一版「显示节拍」：勾上列当前章、不勾一章都不列（`outlineBeats`）~~。勾上时直接答「列」，不去算影子：全部章都列的书别为每一章
    多算一份。
  */
  const allBeats = useOutlineAllBeats();
  /*
    「这一章正画着影子」问的是**这一章自己**：绿影落在这一章（`ghosts`，按组算的），或者这一章自己的哪一拍上有记号。~~`rows` 不空~~——
    `rows` 按 id 记、不按组筛（列表各自拿自己那几行的 id 去认），删第 3 章一拍时每一章问出来的 `rows` 都不空；只问当前章那会儿看不出来，
    改成每一章都问，一下子所有章都列出来了。
  */
  const showBeatsOf = (chapter: Chapter) => {
    if (chapter.id === currentChapterId || (allBeats && chapter.beats.length > 0)) return true;
    const shadow = beatShadowOf(chapter.id);
    return shadow.ghosts.length > 0 || chapter.beats.some((beat) => shadow.rows[beat.id] !== undefined);
  };
  /**
   * 「正在写」：当前章那一行、那张章卡的标题旁一个浅色小字（CONTROL 10-06：浅色、不加底；单编抬头不加——只有当前章的单编才有「本章
   * 节拍」那一行）。大纲里本来看不出哪一章是创作页开着的那一章，不勾「显示全部节拍」时节拍只在它底下列，得说一声。
   */
  const writingNow = (chapterId: string) =>
    chapterId === currentChapterId ? (
      <span data-writing-now="" className="shrink-0 text-[11px] font-normal text-(color:--c-8d8277)">
        正在写
      </span>
    ) : null;
  const outlineTarget = session.outlineTarget;
  /** 正画着的那一条（L2 的落点）。大纲页**不自动跳**，只就地画（prd「范围细则」）。 */
  const liveTarget = session.liveTarget;
  /**
   * 正在查看历史修改（已处理的卡 ↗）：这一页画的是内存里撤完那一份书（`session.planWork`，fix1），章纲、卷纲那几格只读——正看着的那一篇换成了 diff，
   * 别的那几格照旧是框，在上面打字存回去的是撤完那一份上的章纲（删掉的那一卷还在这一页上，写给一卷书里没有的卷）。CONTROL 10-29：撤完那一份不许写回书。
   */
  const viewingHistory = session.liveRecalled !== null;
  /**
   * 预览拆章 / 合章时，它动到的那几章的章纲先不能改（EXP-BATCH4 P7，`Session.typingLock.outlineChapterIds`）：拆 / 合章比的整份结构里有章纲，在这里
   * 改一个字那张卡就变「原文已变」、连「应用」都没有。~~只锁正文~~。别的章照常改；节拍那几类预览时不锁章纲（它们不比章纲）。
   */
  const outlineLocked = (chapterId: string): boolean => session.typingLock?.outlineChapterIds.includes(chapterId) === true;
  const outlineLockNote = session.typingLock === null ? "" : OUTLINE_LOCK_NOTE(session.typingLock.kind);
  /** 影子那一族收的是分层，不是单独一条。见 `session.liveLayers`。 */
  const liveLayers = session.liveLayers;
  /** 这一行现在叫什么。挪动那几类的绿影画的是同一条记录，名字跟着真实那一份走。 */
  const nameOf = (id: string): string | undefined =>
    work.chapters.find((one) => one.id === id)?.title ??
    work.chapters.flatMap((one) => one.beats).find((one) => one.id === id)?.title;
  /**
   * 按卷分组，**「未分卷」那一组一章都没有、却正画着要落进它的影子时照样摆出来**——和创作页章树同一份（`bucketsWithGhosts`）。
   * ~~`volumeBuckets(work)`~~：空书上新添一章，这一格一组都没有，影子没有地方挂（作者 10-05：「在live mode里显示有问题」）。
   */
  const buckets = bucketsWithGhosts(work, liveLayers, nameOf);
  /**
   * 快速道上卷的影子（提议卡 fe-newkinds：卷那四类）。同一份算法（`liveShadow.ts`）：原位的卷罩红 / 改名逐字，新位置插一行绿影。
   * 画在左边那条快速道上（胶囊那一排和下面按卷分的那几段抬头），那是派单说的落点。
   */
  const volumeShadow = liveShadowOf(liveLayers, { in: "volumes" }, (id) =>
    work.volumes.find((one) => one.id === id)?.title,
  );
  /*
    换到卷那几类的一条时（停在总览：`outline` 为 `null`），左边快速道落到它的第一处改动上（作者 10-12：「diff mode里预览部分，直接移动到
    出现diff的部分」，`landing.ts`）——通常是上面那一排里那颗胶囊。~~快速道一处 `scrollTop` 都不为 live 写~~：作者停在快速道下面一截时，
    胶囊那一排和那一卷的抬头都滚在上面，换过来看到的是一条没变的快速道。落点认正看着的这一条（`firstLiveMark`，跳过 `data-live-faint`），
    只滚快速道自己那一层。章纲 / 卷纲那两类开的是单编（`outline` 不为 `null`），正文预览自己落（`outlinePreview` 递令牌）。
  */
  const laneRef = useRef<HTMLDivElement | null>(null);
  /** 列表栏「筛选章节」那一格里的字（作者 11-14 批的左侧导航，原型上有）：按「第3章 青绫纸」这样的名字筛。 */
  const [chapterQuery, setChapterQuery] = useRemembered("plan-volumes:chapter-query", "");
  /** 列表栏「全部 / 有章纲 / 没章纲」那一段（原型上有）。章纲去掉首尾空白还有字才算有。 */
  const [outlineFilter, setOutlineFilter] = useRemembered<OutlineFilter>("plan-volumes:outline-filter", "all");
  // 切走再切回来原样还在（作者 11-15「九页各记各的状态」，`pageMemory.tsx`）：上面两格、下面收起的那几卷、滚到哪（`data-page-scroll`）。
  useRestorePageScroll("plan-volumes");
  /** 列表栏上「＋ 新增卷」那个小窗开着没有。 */
  const [creatingVolume, setCreatingVolume] = useState(false);
  const keepChapter = (chapter: Chapter) => {
    const wanted = chapterQuery.trim();
    if (wanted !== "" && !chapterLabel(work, chapter.id).includes(wanted)) return false;
    if (outlineFilter === "all") return true;
    return (outlineFilter === "with") === (chapter.outline.trim() !== "");
  };
  /*
    多选删章（BATCHDELETE 第 4 步 4c，作者 11-21「大纲……都要支持批量删除」、「要，大纲左边也能勾选删」；PLAN 8.2 大纲那一行「同正文」；共用件 `listSelection.tsx`，不改）：
    - 能勾的是左边列表里筛出来的那几章，照列表的先后（「全选」、Shift 区间只管筛出来的）；卷那一行的勾 = 勾这一卷里（筛出来的）全部章，卷本身不删（卷第一版不进批量）。
    - 「删除 N 项」：先等写入链落定 → 一次影响面 → 一个框（同正文那一个，`batchDeleteMessage`）→ 一次批量删除 → 底下那一行一笔整批撤回（同正文，`useBatchDelete`）。
    - 章纲旁边那颗单个删除照作者 09-09 不放回来（单子「大纲左边也能勾选删」是这一处多选，不是那一颗）。
    - 画着影子时「多选」「删除 N 项」都灰着；锁着的章照样勾得上、删得掉（锁只管 AI 的提议）。
  */
  const pickKey = buckets.map((bucket) => bucket.chapters.filter(keepChapter).map((one) => one.id).join(",")).join(",");
  const pickOrder = useMemo(() => pickKey.split(",").filter((id) => id !== ""), [pickKey]);
  // 按「大纲」这一页共用一份：换标签卸了再挂勾选不丢（同正文章树那一份的理由）。
  const selection = useListSelection(pickOrder, "plan-volumes");
  const batchDelete = useBatchDelete(selection);
  const pickLiveLock = useLiveLock();
  const deleteBlocked = session.writeLocked ? pickLiveLock.step("删除") : null;
  const deletePicked = () => {
    if (session.writeLocked) return;
    const chapters = pickOrder.filter((id) => selection.picked.has(id));
    void batchDelete.run(
      chapters.map((id) => ({ kind: "chapter" as const, id })),
      (impact) => ({
        title: "删除章",
        // 整份影响面（后端去重的数，BATCHDELETE 第 3 步；同正文章树那一个，fe f5e08df）。
        message: batchDeleteMessage(session.planWork, { chapters, timeNodes: [], others: 0 }, impact),
      }),
    );
  };
  const livePlace = liveTarget?.place ?? null;
  useLandOnReveal(
    laneRef,
    livePlace !== null && livePlace.page === "plan" && livePlace.planPane === "volumes" && livePlace.outline === null,
    firstLiveMark,
  );
  /**
   * 总览里排在某一卷后面（`null` = 第一卷前面）的新添那几卷：卷名 + 卷纲全文绿字（`LiveNewOutlineBlock`）。挪来的那一卷（`volume.move`）
   * 不在这里画——它就是原位那一卷，总览里照旧在原处；它的新位置画在快速道上。
   */
  const newVolumesAfter = (afterId: string | null): ReactNode[] =>
    ghostsAfter(volumeShadow, afterId).flatMap((ghost, at) => {
      const added = ghost.add;
      if (added === undefined) return [];
      return [
        <LiveNewOutlineBlock
          key={`new-volume-${afterId ?? "front"}-${at}`}
          ghost={ghost}
          added={added}
          scope="volume"
          onExpand={() => documentMode.openDocument(outlineDocumentKey("volume-new", added.id))}
        />,
      ];
    });
  /**
   * 总览里一卷里的一行章影子：新添的一章画成一张绿卡（章名 + 章纲全文绿字，同真实那张章卡的样子）；挪来的照旧一行（`LiveGhostRow`）。
   */
  /**
   * 打开新添那一卷的只读单编（`volume-new:<id>`）：总览里开，单编里换过去，同快速道上点真卷（`pickVolume`）。
   */
  const openNewVolume = (id: string) => {
    const key = outlineDocumentKey("volume-new", id);
    if (documentKey === null) documentMode.openDocument(key);
    else documentMode.switchDocument(key);
  };
  /** 快速道那棵树里的一卷绿影：分组标题（`RailGhostGroup`），不是又一颗胶囊。 */
  const railGhost = (ghost: LiveGhost & LiveFaint, key: string) => {
    const added = ghost.add;
    return (
      <RailGhostGroup
        key={key}
        ghost={ghost}
        chapters={added === undefined ? [] : liveShadowOf(liveLayers, { in: "chapters", volumeId: added.id }, nameOf).ghosts}
        onOpen={added === undefined ? null : () => openNewVolume(added.id)}
      />
    );
  };
  // ~~`railCapsule`（快速道上面那一排里的一颗绿胶囊）~~：那一排并进了分组标题（作者 11-14 批的左侧导航），新添那一卷只画 `railGhost`。
  const chapterGhost = (ghost: LiveGhost & LiveFaint, at: number) => {
    const added = ghost.add;
    if (added === undefined) return <LiveGhostRow key={`${ghost.title}-${at}`} ghost={ghost} indent="px-3" />;
    return (
      <LiveNewOutlineBlock
        key={`new-chapter-${added.id}-${at}`}
        ghost={ghost}
        added={added}
        scope="chapter"
        onExpand={() => documentMode.openDocument(outlineDocumentKey("chapter-new", added.id))}
      />
    );
  };
  /**
   * live 正看着的那一条章纲 / 卷纲修改：哪一篇、改前改后（`LivePaint` 的 `value` 那一支）。单编里整块换成 diff，总览里那一行也换，
   * 两处都打不进字（章纲编辑锁住）。`null` = 这一条不是纲。
   */
  const liveOutline = (() => {
    if (liveTarget === null) return null;
    const place = liveTarget.place;
    if (place.page !== "plan" || place.planPane !== "volumes" || place.outline === null) return null;
    if (liveTarget.paint.of !== "value") return null;
    return { ...place.outline, before: liveTarget.paint.before, after: liveTarget.paint.after };
  })();
  const liveOutlineOf = (scope: "chapter" | "volume", id: string) =>
    liveOutline !== null && liveOutline.scope === scope && liveOutline.id === id ? liveOutline : null;

  /**
   * 那些编辑框，按 `scope:id` 索引 —— 跳过来的那一次要滚到哪一行、把光标放进谁，
   * 只能问 DOM。
   */
  const boxesRef = useRef(new Map<string, HTMLTextAreaElement>());
  const holdBox = (key: string) => (box: HTMLTextAreaElement | null) => {
    if (box === null) boxesRef.current.delete(key);
    else boxesRef.current.set(key, box);
  };

  /**
   * 折起来的那几卷，按 `bucket.key` 记（就是卷 id，「未分卷」那一组是它的组名）。
   *
   * **记的是折起来的那几个、不是展开的那几个**：这一格默认全展开，作者不动它就该
   * 是原来的样子；记展开的那一份，新建一卷会默认折着，而作者刚建完卷正是要往里写。
   */
  const [collapsed, setCollapsed] = useRemembered<ReadonlySet<string>>("plan-volumes:collapsed", () => new Set());
  const toggle = (key: string) =>
    setCollapsed((held) => {
      const next = new Set(held);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  /**
   * 展开某一卷。**已经展开时原样把上一份还回去**——`useState` 的 setter 拿到同一个
   * 引用不重渲染，而左边那条快速道点的十有八九是一卷已经摊开的卷：每点一次都换一个
   * 新 Set，等于每点一次都白重画一遍这一整格。
   */
  const expand = (key: string) =>
    setCollapsed((held) => {
      if (!held.has(key)) return held;
      const next = new Set(held);
      next.delete(key);
      return next;
    });

  /**
   * 左边那条快速道点下去要滚到哪一行。
   *
   * 那几行本身在右边，按 `volume:<卷 key>` / `chapter:<章 id>` 挂在这里——和
   * `boxesRef` 分开两本：那一本挂的是编辑框（跳过来要把光标放进去），这一本挂的是
   * 整块卡片（滚过去看的是卡片，不是框；而折着的那一卷压根没有框）。
   */
  const rowsRef = useRef(new Map<string, HTMLElement>());
  const holdRow = (key: string) => (row: HTMLElement | null) => {
    if (row === null) rowsRef.current.delete(key);
    else rowsRef.current.set(key, row);
  };

  /**
   * 右边那一栏——**这一格里唯一一个该被滚的东西**。
   *
   * 作者 2026-09-09 实测（原话）：「点击故事大纲-大纲-左侧栏上方的卷胶囊按钮后，整个
   * 页面会向上错误推动，下方显示不全，并且无法还原，存在严重UI bug」。
   *
   * ~~`row.scrollIntoView({ block: "start" })`~~ 就是那个 bug。`scrollIntoView` 按规范
   * 滚的不是「那一个」容器，是目标**每一个**可滚的祖先，`overflow: hidden` 的也在内
   * ——而这条链上压着两层 hidden（本文件那个 `flex min-h-0 flex-1 overflow-hidden`、
   * 和 `App.tsx` 最外面那个 `relative h-full overflow-hidden`）。浏览器实测：点一下
   * 胶囊，右栏滚到 757.5（对的），最外面那层 hidden 同时被滚到 481（错的）。它
   * `scrollHeight 1777 / clientHeight 1002`，真的能滚 775px，**但它没有滚动条，作者
   * 没有任何手势能把它滚回去**——这正是作者说的「无法还原」。
   *
   * 改成照 `PlainTextManuscript` 那处的写法：拿到想滚的那**一个**容器，自己算
   * `scrollTop`。别的祖先一个字节都不会动。
   *
   * B6 起 `App.tsx` 最外面那层改成了 `overflow-clip`，不再能被滚；本文件那一层 hidden 还在，
   * 所以这里只滚一个容器的写法照旧。
   */
  const listRef = documentMode.listScrollRef;

  /**
   * 顶上留的那点空隙。
   *
   * 从前它是行上的 `scroll-mt-5`（`scroll-margin-top: 20px`）——**那是只对
   * `scrollIntoView` 生效的属性**，自己写 `scrollTop` 之后它一行代码都管不着。两条路
   * （删掉 / 写进算式）我选了都做：class 删掉，免得留一条谁也不知道还管不管用的样
   * 式；那 20px 挪到这里，作者眼睛看到的间距一点没变。
   */
  const ROW_TOP_GAP = 20;
  const scrollRowIntoPane = (row: HTMLElement, place: "start" | "center") => {
    const pane = listRef.current;
    // jsdom 没有排版，`getBoundingClientRect` 全是 0、`scrollTop` 恒为 0；这一句在
    // 那儿写下去的永远是 0，测试只能钉「写的是这一个容器」，钉不了「滚到了哪」。
    if (pane === null) return;
    const rect = row.getBoundingClientRect();
    const paneRect = pane.getBoundingClientRect();
    const top = rect.top - paneRect.top + pane.scrollTop;
    pane.scrollTop = Math.max(
      0,
      place === "start"
        ? top - ROW_TOP_GAP
        : top - (paneRect.height - rect.height) / 2,
    );
  };
  /**
   * **点一下是一个动作，不是一份状态**——同一行连点两次也得再滚一次（作者滚开之后
   * 点回来，正是这个用法）。
   *
   * **所以这里存的是个对象，不是那个 key 本身。** 每点一次 `setRailTarget` 拿到的
   * 都是一个新对象，`Object.is` 认不出来，React 一定重渲染、下面那个 effect 一定再
   * 跑一次。收成 `useState<string | null>` 看着更干净，第二次点同一行就是同一个字符
   * 串，React 当场 bail out，那一下毫无反应。
   *
   * 只在这一格里活着，不进 session：跳到哪一行是这一格自己的事，换个 pane 回来重新
   * 开始才是对的。
   */
  const [railTarget, setRailTarget] = useState<{ key: string } | null>(null);
  const goToRow = (key: string, volumeKey: string) => {
    // 先展开：折着的那一卷底下一行都没画，滚过去只能滚到卷头。
    expand(volumeKey);
    setRailTarget({ key });
  };
  /**
   * 展开和滚动是同一次点击里的两笔 state，React 合成一次重渲染，所以这一段跑的时
   * 候那一行**已经在 DOM 里了**——依赖数组写 `[railTarget]` 就够，不必像下面那个
   * 跳转 effect 那样每次渲染都跑。两处的写法不一样，是因为两处等的东西不一样：那
   * 一处等的是别人（另一个页面）扔过来的一号，可能落在包还没载完的时候。
   */
  useEffect(() => {
    if (railTarget === null) return;
    const row = rowsRef.current.get(railTarget.key);
    if (row === undefined) return;
    scrollRowIntoPane(row, "start");
  }, [railTarget]);

  /**
   * **吃掉一次跳转。**
   *
   * `handledOutlineTargetRef` 记住吃过哪一号，这是这一段一次性的**唯一**闸门：
   * `outlineTarget` 会一直挂在 session 上，而这个 effect 每次重渲染都会跑（
   * `session` 每渲染一次就是一个新对象）。少了这一行，作者点进别的哪一行、在别处
   * 打一个字触发一次重渲染，光标就被拽回原来那一行——那一次跳转是一个动作，不是
   * 一份长期状态。
   *
   * 找不到那一行就**什么都不记**：那一行可能还没挂上来（包还在载），下一次渲染再
   * 吃。记下来就等于把这一号吞了，作者按了箭头，什么也没发生。
   */
  const handledOutlineTargetRef = useRef<number | null>(null);
  /**
   * **没有依赖数组是故意的。** 这一段每次渲染之后都要跑一遍，因为它等的那个框可能
   * 还没挂上来——包还在载、那一卷还在展开——而 `outlineTarget` 那个对象在这期间
   * 一动不动。写成 `[outlineTarget]` 就等于「只在跳转发生的那一帧试一次」，试不中
   * 就再也不试，作者按了箭头什么也没发生。
   *
   * 每次都跑，`handledOutlineTargetRef` 就是这一段唯一的闸门：少了它，作者在别的
   * 框里打一个字触发一次渲染，光标立刻被拽回原来那一行。
   */
  useEffect(() => {
    if (outlineTarget === null) return;
    if (handledOutlineTargetRef.current === outlineTarget.requestId) return;
    const box = boxesRef.current.get(
      `${outlineTarget.scope}:${outlineTarget.id}`,
    );
    /**
     * **这里一度写着「折着的那一卷替作者先展开」，撤掉了。**
     *
     * 想防的那件事是真的：折起来的时候这一格连章纲的框都不画，effect 再等一万次渲染
     * 也等不到它，作者从创作页按了 ↗ 屏幕上什么也不会发生。但今天它到不了——
     * `collapsed` 是这个组件自己的 state，而这一格是 `planPane === "volumes"` 时才
     * 挂的：唯一置 `outlineTarget` 的地方（`openOutlineAt`）来自创作页那颗 ↗，那一
     * 刻这一格根本没挂着，它是带着一份全展开的 `collapsed` **新挂上来**的。折起来的
     * 状态到不了下一次跳转。写在这里就是一道谁也咬不动的闸门，看着像有人守着。
     *
     * 什么时候要把它加回来：`collapsed` 一旦挪出这个组件（进 session、进
     * localStorage、或者这一格改成常挂着只藏起来），上面那件事当场变成真的。
     */
    if (box === undefined) return;
    handledOutlineTargetRef.current = outlineTarget.requestId;
    // 落点在同一个右栏里，所以同一个毛病：从前这里是
    // ~~`box.scrollIntoView({ block: "center" })`~~，它一样会把外面那两层 hidden 一起
    // 推上去。作者今天只报了卷胶囊，但这颗 ↗ 推的是同一下，一起改。
    scrollRowIntoPane(box, "center");
    box.focus();
  });

  /**
   * 离开这一格，那一次跳转就过期了。
   *
   * **只在真的卸载时清。** `clearOutlineTarget` 每渲染一次就是一个新函数，写成
   * `useEffect(() => clearOutlineTarget, [clearOutlineTarget])` 会让它每渲染一次
   * 就清一次——那样 `outlineTarget` 在跳转之后的第一次重渲染里就变成 null，上面那
   * 个 handled-ref 就成了一道谁也不咬的闸门（两道等价闸门，拆掉一道照样绿）。
   *
   * 清在这里管的是另一件事：这一格会随着换 pane 卸掉，卸掉时
   * `handledOutlineTargetRef` 跟着没了，再挂回来会把同一号再吃一遍，作者又被拽到
   * 那一行去。
   */
  const clearRef = useRef(session.clearOutlineTarget);
  clearRef.current = session.clearOutlineTarget;
  useEffect(() => () => clearRef.current(), []);

  /*
    单编模式（作者 2026-09-23：「全屏=单章/卷编辑模式，缩小后是总览编辑模式」）只换掉右边
    这一块：左边那条快速道、页面外的统一侧边栏与底部协作栏都在原位。
  */
  let documentPane: ReactNode = null;
  if (documentKey !== null && openDocument === undefined) {
    // 共享控制会在这一帧之后安全退出；期间不把别章误画成目标章。
    documentPane = <div className="min-h-0 min-w-0 flex-1 bg-(color:--c-f8f5f0)" />;
  } else if (openDocument?.scope === "chapter") {
    const chapter = openDocument.chapter;
    /*
      章号同章树、正文抬头一把尺（`chapterHeading`：按卷的次序数下来，EXP-BATCH4 单 20 · B6）。~~`work.chapters.findIndex + 1`~~：那是章在
      列表里存的次序——新建一卷再在里面加一章、或者挪了卷，这里会写「第 1 章」而章树上是第 7 章。
    */
    const chapterNumber = chapterHeading(work, chapter.id).number;
    const outlineCount = manuscriptCharacterCount(
      chapter.outline,
      0,
      chapter.outline.length,
    );
    documentPane = (
      <DocumentEditorMode
        regionLabel={`第${chapterNumber}章章纲文档`}
        eyebrow={`第 ${chapterNumber} 章 · 章纲`}
        title={chapter.title || "未命名章"}
        countLabel={`章纲 ${outlineCount} 字`}
        closeLabel={`退出第${chapterNumber}章全屏编辑`}
        onClose={documentMode.closeDocument}
        chapterKey={`chapter-outline:${chapter.id}`}
        chapterTitle={chapterLabel(work, chapter.id)}
        text={chapter.outline}
        editorLabel={`第${chapterNumber}章章纲`}
        placeholder="这一章要发生什么……"
        readOnly={viewingHistory || outlineLocked(chapter.id) || session.bookElsewhere}
        onTextChange={(text) => {
          if (viewingHistory || outlineLocked(chapter.id) || session.bookElsewhere) return;
          session.setOutlineText("chapter", chapter.id, text);
          documentMode.markDocumentChanged();
        }}
        onBlur={documentMode.flushDocumentWrites}
        {...outlinePreview(liveOutlineOf("chapter", chapter.id), session.liveReveal?.requestId)}
        {...(showBeatsOf(chapter) || outlineLocked(chapter.id)
          ? {
              aside: (
                <>
                  {outlineLocked(chapter.id) && (
                    <p data-outline-lock="" className="text-[12px] leading-5 text-(color:--c-8b6a3e)">
                      {outlineLockNote}
                    </p>
                  )}
                  {showBeatsOf(chapter) && (
                    <OutlineBeats
                      chapter={chapter}
                      text={textOf(chapter)}
                      variant="strip"
                      shadow={beatShadowOf(chapter.id)}
                      onPick={(beatId) => pickBeat(chapter.id, beatId)}
                    />
                  )}
                </>
              ),
            }
          : {})}
      />
    );
  } else if (openDocument?.scope === "volume-new" || openDocument?.scope === "chapter-new") {
    /*
      live 正画着的新添那一卷 / 一章（还不在书里）：只能看。编辑区整块换成全绿的 diff（`outlinePreview`，前文是空串），没有框可打字；
      `onTextChange` 接不到任何东西（那个编辑器已经被换掉了），给一个空函数只为满足这个组件的形状。
    */
    const fresh = openDocument;
    const noun = fresh.scope === "volume-new" ? "卷纲" : "章纲";
    const outlineCount = manuscriptCharacterCount(fresh.outline, 0, fresh.outline.length);
    documentPane = (
      <DocumentEditorMode
        regionLabel={`${fresh.title}${noun}文档`}
        eyebrow={`${noun} · ${liveAddedWord(session.liveRecalled !== null)}`}
        title={fresh.title || (fresh.scope === "volume-new" ? "未命名卷" : "未命名章")}
        countLabel={`${noun} ${outlineCount} 字`}
        closeLabel={`退出${fresh.title}${noun}全屏预览`}
        onClose={documentMode.closeDocument}
        chapterKey={`${fresh.scope}-outline:${fresh.id}`}
        chapterTitle={fresh.title}
        text={fresh.outline}
        editorLabel={`${fresh.title}${noun}`}
        placeholder=""
        onTextChange={() => {}}
        onBlur={() => {}}
        {...outlinePreview({ before: "", after: fresh.outline }, session.liveReveal?.requestId)}
      />
    );
  } else if (openDocument?.scope === "volume") {
    const volume = openDocument.volume;
    const outlineCount = manuscriptCharacterCount(
      volume.outline,
      0,
      volume.outline.length,
    );
    documentPane = (
      <DocumentEditorMode
        regionLabel={`${volume.title}卷纲文档`}
        eyebrow="卷纲"
        title={volume.title || "未命名卷"}
        countLabel={`卷纲 ${outlineCount} 字`}
        closeLabel={`退出${volume.title}卷纲全屏编辑`}
        onClose={documentMode.closeDocument}
        chapterKey={`volume-outline:${volume.id}`}
        chapterTitle={volume.title || "未命名卷"}
        text={volume.outline}
        editorLabel={`${volume.title}卷纲`}
        placeholder="这一卷从哪里起、收在哪里……"
        readOnly={viewingHistory || session.bookElsewhere}
        onTextChange={(text) => {
          if (viewingHistory || session.bookElsewhere) return;
          session.setOutlineText("volume", volume.id, text);
          documentMode.markDocumentChanged();
        }}
        onBlur={documentMode.flushDocumentWrites}
        {...outlinePreview(liveOutlineOf("volume", volume.id), session.liveReveal?.requestId)}
      />
    );
  }

  /** 快速道上哪一行是单编模式正开着的那一篇。总览里没有「选中」，一行都不算。 */
  const isOpen = (scope: "chapter" | "volume", id: string) =>
    documentKey === outlineDocumentKey(scope, id);
  /**
   * 快速道点一卷：总览里滚过去；单编模式里换到那一卷的卷纲接着编。
   * 「未分卷」没有卷纲可编，单编模式里这一行不响应（按钮 `disabled`）。
   */
  const pickVolume = (bucketKey: string, volume: Volume | null) => {
    if (documentKey === null) {
      goToRow(`volume:${bucketKey}`, bucketKey);
      return;
    }
    if (volume === null) return;
    documentMode.switchDocument(outlineDocumentKey("volume", volume.id));
  };
  /**
   * 快速道点一章：总览里滚过去；单编模式里换到那一章。**那一卷顺手展开**——缩小回总览时
   * 焦点要回到这一章的展开按钮上，折着的卷里那颗按钮不在 DOM 里。
   */
  const pickChapter = (bucketKey: string, chapterId: string) => {
    if (documentKey === null) {
      goToRow(`chapter:${chapterId}`, bucketKey);
      return;
    }
    expand(bucketKey);
    documentMode.switchDocument(outlineDocumentKey("chapter", chapterId));
  };
  /*
    侧栏收着时那一条竖条（作者 11-21，单子 order-sidebar-strip 第 2 步，`tabs/ListStrip.tsx`）：一章一颗——大纲那颗图标 + 章号，悬停「第3章 青绫纸」，单编正开着的那一章高亮
    （总览里没有「选中」，一颗都不亮，同上面 `isOpen`），卷和卷之间一道细线。卷那一行不进（CONTROL 11-21 认了：收着时竖条里开不了卷纲），节拍不进。
    「有章纲 / 没章纲」照着筛，「筛选章节」那一格的字不照（PLAN 第 0 节第 2 条：框不进竖条，照着筛的话收起前留着字、竖条少几章又看不出是谁筛的）。
    点一章同点那一行（`pickChapter`）。只在收着、这一页是列表栏的主人时算；依赖只放书的结构、筛的那一档、单编开着哪一篇。
  */
  const inStrip = useRailInStrip();
  const stripPickRef = useRef<(id: string) => void>(() => {});
  stripPickRef.current = (id: string) => {
    const bucket = volumeBuckets(work).find((one) => one.chapters.some((chapter) => chapter.id === id));
    if (bucket !== undefined) pickChapter(bucket.key, id);
  };
  const stripPick = useCallback((id: string) => stripPickRef.current(id), []);
  const stripList = useMemo<StripList | undefined>(() => {
    if (!inStrip) return undefined;
    const items: StripItem[] = [];
    for (const bucket of volumeBuckets(work)) {
      let first = true;
      for (const chapter of bucket.chapters) {
        if (outlineFilter !== "all" && (outlineFilter === "with") !== (chapter.outline.trim() !== "")) continue;
        const { number, name } = chapterHeading(work, chapter.id);
        items.push({
          key: chapter.id,
          glyph: "railOutline",
          mark: number !== "" ? number : firstChar(name),
          title: chapterLabel(work, chapter.id),
          current: documentKey === outlineDocumentKey("chapter", chapter.id),
          breakBefore: first,
        });
        first = false;
      }
    }
    return { label: "卷与章", items, pick: stripPick };
    // 只认章、卷那两份（同正文页章树那一份）：整本书那个对象在别的格子换时不跟着换。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inStrip, work.chapters, work.volumes, outlineFilter, documentKey, stripPick]);

  return (
    <>
    {volumeMenu.menu !== null && menuVolume !== undefined && (
      <RowMenu
        label={`「${menuVolume.title}」的菜单`}
        at={volumeMenu.menu}
        onClose={volumeMenu.close}
        items={volumeMenuItems(edits, menuVolume.id, () => startVolumeRename(menuVolume.id))}
      />
    )}
    <div data-testid="volumes-surface" style={swapThroughStyle(panesSwapped)} className="flex min-h-0 flex-1 flex-col bg-(color:--c-f8f5f0)">
      {/*
        ~~顶上那一条抬头：「大纲」小标题 + 右边全书「N 字」~~——作者 10-06 在这一页上圈了它：「去掉这一栏」。整条去掉；左边快速道和
        右边那一块直接顶到页面上面那排视图切换底下（同故事线、时间轴、时序图那几页）。换过位置时它落在右边那一格的顶上（`head` 那一格）、
        跟着那一格一起糊，那一格也随它拿掉了（`paneSwap.ts`）；右边那一块照旧自己糊。全书字数别处还看得到：书架上每本书那一行
        「N 章 · N 字」。
        （更早一次：~~抬头里那一行说明「卷纲与章纲写在这里……」~~ 2026-09-20 作者让删掉，当时留着小标题和这一条。）
      */}

      <div style={swapThroughStyle(panesSwapped)} className="flex min-h-0 flex-1 overflow-hidden">
      {/*
        左边这条快速道，是作者 2026-09-09 点名要的：「添加左侧栏可以快速切换卷和
        章，左侧栏参考故事线的设计」。骨架就是照抄计划页那条线的侧栏（`VariantA`
        的 `aside`）：上面一排胶囊，下面按组摊开的一棵树，同一片底色、同一个
        `Kicker`。**照抄不是偷懒，是这两条侧栏在同一个应用里做的是同一件事**——换
        一种画法，作者得把「左边这条竖着的东西怎么用」学两遍。

        **这一排里没有深色的那一件。** 线那一排的深色说的是「当前在排哪条线」，这
        一格没有这回事：所有卷同时摊在右边，作者只是往下滚。深色留给真的有选中的
        地方。胶囊的浓淡改说另一件事——那一卷是不是折着的，见下面。

        包里一个卷一个章都没有的时候整条不画：一条空的快速道，比没有更让人以为是
        坏了。**但 live 正画着卷的影子时照样画**（作者 10-05：空书上新添一卷「没有正确预览」）——~~`buckets.length > 0 &&`~~
        把那颗绿影胶囊连同这一整条一起藏了。影子一收（退出、放弃、采纳），空书照旧一整条都没有。
      */}
      {/*
        宽度 ~~`w-[232px]`~~：10-12 起和创作页章树共用一个宽、挂同一条拖动边（`LeftRail`，作者：「故事计划的系列页面中，左侧栏不像创作页
        中的左侧栏那样能够调整宽度……」）。最窄 180 就放得下（卷胶囊折行、章名在栏里，10-12 真浏览器量过），不夹。栏自己不滚（拖动边
        骑在它右沿上），里面那一层滚；底边垫到浮窗按钮上面（`RAIL_SCROLL_END`）。
      */}
      {/*
        左栏（作者 11-14 批的左侧导航，单子 order-left-rail：七页同一个骨架，`ListSkeleton.tsx`）：页名「大纲」+「＋ 新增卷」、筛选章节、
        「全部 / 有章纲 / 没章纲」分段、「显示全部节拍」、按卷分组的章。
        - ~~顶上那排卷的小胶囊（快速道，点了滚到那一卷）~~：单子「原来顶上那排卷的小标签改成分组」——分组标题点下去做的就是那颗胶囊做的事
          （同一个 `pickVolume`），新添那一卷的绿影照旧是一个分组标题（`railGhost`）。
        - 章那一行：号、名字、右边字数（同正文页章树那一格，`chapterTextCount`）；创作页开着的那一章右边是「正在写」。按钮的名字照旧是
          「第3章 青绫纸」（`aria-label`，按章名认这一行的地方都认它）。
        - 「＋ 新增卷」「筛选章节」「有章纲 / 没章纲」是 exp 原型上有、这一页原来没有的（作者「照它做，样子以截图为准」）：新增卷开的是
          正文页那一个窗（`NewVolumeDialog`）。
        - ~~书里一卷一章都没有时整条不画~~：列表栏常驻了，空着时这一栏照样有页名和「＋ 新增卷」，下面一句话。
      */}
      <LeftRail aria-label="卷与章" strip={stripList} style={swapPlaceStyle("rail", panesSwapped)} className="flex min-h-0 flex-col">
        <ListHead
          title="大纲"
          action={
            // 「多选」在「＋ 新增卷」左边（同正文章树那一排）。
            <span className="flex shrink-0 items-center gap-1.5">
              <SelectToggle selection={selection} blocked={deleteBlocked} />
              <ListAction onClick={() => { if (!session.writeLocked) setCreatingVolume(true); }}>新增卷</ListAction>
            </span>
          }
        />
        <ListSearch aria-label="筛选章节" placeholder="筛选章节" value={chapterQuery} onChange={(event) => setChapterQuery(event.target.value)} />
        <SelectBar
          selection={selection}
          blocked={deleteBlocked}
          busy={batchDelete.busy}
          note={batchDelete.note}
          onDelete={deletePicked}
          className="mx-[10px] mb-2"
        />
        {batchDelete.dialog}
        <ListSegments label="按章纲筛" options={OUTLINE_FILTERS} value={outlineFilter} onChange={setOutlineFilter} />
        {/*
          「显示全部节拍」（作者 10-06 加的勾选框，10-07 改名、改成勾上列全部章，见 `showBeatsOf`）：单独一行。~~摆在卷胶囊那一排下面~~（作者 10-07
          「显示节拍移动到胶囊下面」）——胶囊那一排并进了分组标题，它摆在分段下面、第一卷的分组标题上面，同一个位置关系。
        */}
        <label className="mx-[18px] mb-1 flex w-fit cursor-pointer items-center gap-1.5 text-[12px] text-(color:--c-81766d)">
          <input
            type="checkbox"
            checked={allBeats}
            onChange={(event) => setAppearance({ outlineAllBeats: event.target.checked })}
            className="accent-(color:--c-b87819)"
          />
          显示全部节拍
        </label>
        <div ref={laneRef} data-page-scroll="plan-volumes:lane" className={`min-h-0 flex-1 overflow-y-auto ${RAIL_SCROLL_END.lane}`}>
          {/* 空书一句短的：中间那一块说全句（`NO_VOLUMES_OR_CHAPTERS_YET`，第一章从哪儿建），这里不重复那一长句。 */}
          {buckets.length === 0 && volumeShadow.ghosts.length === 0 && <ListNote>还没有卷和章。</ListNote>}
          {/* 树里那一卷绿影是一个分组标题（`RailGhostGroup`）。 */}
          {ghostsAfter(volumeShadow, null).map((ghost, at) => railGhost(ghost, `volume-row-ghost-front-${at}`))}
          {buckets.map((bucket) => {
            const mark = bucket.volume === null ? undefined : volumeShadow.rows[bucket.volume.id];
            const shown = bucket.chapters.filter(keepChapter);
            const volumeOpen = bucket.volume !== null && isOpen("volume", bucket.volume.id);
            return (
            <Fragment key={bucket.key}>
            <section className="mb-2">
              <div
                data-live-mark={mark?.of}
                data-live-faint={mark?.faint ? "" : undefined}
                className={`mb-1 mt-3 flex h-[22px] items-center gap-1.5 rounded-md pl-[18px] pr-3 text-[11.5px] text-(color:--c-81766d) ${liveMarkClass(mark)}`}
              >
                {/* 多选开着时卷那一行的勾：勾这一卷里筛出来的全部章（卷本身不删）；勾了其中几章是半勾。一章都没有的卷勾不了。 */}
                {selection.on && (
                  <SelectBox
                    label={`选中「${bucket.title}」里的全部章`}
                    state={selection.stateOf(shown.map((one) => one.id))}
                    disabled={shown.length === 0}
                    onPick={(checked, shift) => selection.pick(shown.map((one) => one.id), checked, shift)}
                  />
                )}
                <button
                  type="button"
                  aria-current={volumeOpen ? "true" : undefined}
                  disabled={documentKey !== null && bucket.volume === null}
                  onClick={() => pickVolume(bucket.key, bucket.volume)}
                  className={`min-w-0 truncate rounded-md text-left font-semibold text-(color:--c-6b6058) transition hover:text-(color:--c-8b5716) disabled:cursor-default disabled:hover:text-inherit ${volumeOpen ? "bg-(color:--c-fffdf9) px-1.5 shadow-sm" : ""}`}
                >
                  <LiveName mark={mark} title={bucket.title} />
                </button>
                {liveMarkLabel(mark, session.liveRecalled !== null) !== undefined && (
                  <span className="shrink-0 rounded bg-white/70 px-1 text-[11px] font-normal text-(color:--c-7d7268)">
                    {liveMarkLabel(mark, session.liveRecalled !== null)}
                  </span>
                )}
                <span className="shrink-0 text-(color:--c-8d8277)">{bucket.chapters.length} 章</span>
              </div>
              <div className="flex flex-col gap-[2px]">
              {shown.map((chapter) => {
                const open = isOpen("chapter", chapter.id);
                const count = chapterTextCount(chapter.id, textOf(chapter));
                const now = writingNow(chapter.id);
                return (
                <Fragment key={chapter.id}>
                {/* 「正在写」摆在按钮外面、和它并排：放进按钮就成了这颗按钮名字的一部分，按章名认这一行的地方全认不出来；读屏照样念得到它。 */}
                <div className={`${LIST_ROW} ${open ? LIST_ROW_ON : LIST_ROW_OFF}`}>
                  {/* 多选开着时行前那个勾：勾的是这一章；按着 Shift 点勾上一段。点它不打开这一章。 */}
                  {selection.on && (
                    <SelectBox
                      label={`选中「${chapterLabel(work, chapter.id)}」`}
                      state={selection.stateOf([chapter.id])}
                      onPick={(checked, shift) => selection.pick([chapter.id], checked, shift)}
                    />
                  )}
                  <button
                    type="button"
                    aria-current={open ? "true" : undefined}
                    aria-label={chapterLabel(work, chapter.id)}
                    onClick={() => pickChapter(bucket.key, chapter.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 self-stretch text-left"
                  >
                    <span className={`${LIST_ROW_MARK} tabular-nums`}>{chapterHeading(work, chapter.id).number}</span>
                    {/* 空名的章照旧有字（`chapterLabel` 那一路的「未命名」），不是一颗点不出内容的空按钮。 */}
                    <span className={`${LIST_ROW_NAME} ${open ? "font-semibold" : ""}`}>{chapter.title.trim() === "" ? UNNAMED_CHAPTER : chapter.title}</span>
                    {now === null && count > 0 && <span className={LIST_ROW_META} title={CHARACTER_COUNT_RULE}>{count}</span>}
                  </button>
                  {now}
                </div>
                {showBeatsOf(chapter) && (
                  <OutlineBeats
                    chapter={chapter}
                    text={textOf(chapter)}
                    variant="rail"
                    shadow={beatShadowOf(chapter.id)}
                    onPick={(beatId) => pickBeat(chapter.id, beatId)}
                  />
                )}
                </Fragment>
                );
              })}
              </div>
              {bucket.chapters.length === 0 && <ListNote>还没有章。</ListNote>}
              {bucket.chapters.length > 0 && shown.length === 0 && <ListNote>没有对得上的章。</ListNote>}
            </section>
            {bucket.volume !== null &&
              ghostsAfter(volumeShadow, bucket.volume.id).map((ghost, at) =>
                railGhost(ghost, `volume-row-ghost-${bucket.key}-${at}`),
              )}
            </Fragment>
            );
          })}
        </div>
        {creatingVolume && (
          <NewVolumeDialog
            onCancel={() => setCreatingVolume(false)}
            onConfirm={(title) => {
              // 画着影子的时候建不了卷（同正文页那一颗，判据 `session.liveLocked`）。
              if (session.writeLocked) return;
              session.createVolume(title);
              setCreatingVolume(false);
            }}
          />
        )}
      </LeftRail>

      {/*
        右边那一块（总览的滚动区 / 单编）是「这一块」（`paneFit.ts`）：换过位置时它认右边那一格（`centerPlace`），里面的东西按它的宽度排
        （窄了内边距收一收），窄过「再窄就没法用」的数糊上。
      */}
      <div
        ref={fitRef}
        data-pane-fit="大纲"
        style={centerPlace}
        {...squeezeProps(paneSqueezed)}
        className={`${PANE_FIT_CLASS} bg-(color:--c-f8f5f0) ${SQUEEZE_CLASS}`}
      >
      {documentPane ?? (
      <div
        ref={listRef}
        data-testid="volumes-list-scroll"
        data-page-scroll="plan-volumes:main"
        className="min-h-0 flex-1 overflow-y-auto px-3 pt-4 pb-5 @min-[400px]:px-6 @min-[400px]:pt-5"
      >
        {/* 「还没有卷章」只在什么都不画的时候说：live 正画着一卷新添的，这一格画的是它（下面），不是这一句。 */}
        {buckets.length === 0 && newVolumesAfter(null).length === 0 && (
          <p className="rounded-2xl border border-dashed border-(color:--c-d8cfc4) bg-white/55 px-4 py-6 text-[13px] leading-6 text-(color:--c-a0958a)">
            {/* 时序图「全书章序」空着时说的是同一句，所以是一份常量（`Onboarding.tsx`）。 */}
            {NO_VOLUMES_OR_CHAPTERS_YET}
          </p>
        )}

        {/* 排在第一卷前面的新添那几卷（`afterId` 为 null）——空书上新添的第一卷就在这里。 */}
        {newVolumesAfter(null)}

        {buckets.map((bucket) => {
          // 摘出来一次，下面那一支才不用靠 `!` 说服 TS：`bucket.volume` 在闭包里
          // 是可选属性，收窄不过闭包边界。
          const volume = bucket.volume;
          const folded = collapsed.has(bucket.key);
          /*
            这一卷该画的影子。**和创作页章树共用同一份算法**（`liveShadow.ts`）：
            prd「范围细则」说大纲页是章那几类的第二个落点——不自动跳过去，但作者
            本来就停在这一页时，那几行要画同一份影子。各画各的，同一条提议在两页
            上会长成两个样子。
          */
          const shadow = liveShadowOf(
            liveLayers,
            { in: "chapters", volumeId: volume?.id ?? null },
            nameOf,
          );
          return (
          <Fragment key={bucket.key}>
          <section
            ref={holdRow(`volume:${bucket.key}`)}
            className="mb-5 rounded-2xl border border-(color:--c-e5ddd4) bg-(color:--c-fffdf9) p-3 shadow-[0_5px_18px_var(--c-r73-58-43-0_05)] @min-[400px]:p-4"
          >
            {/*
              卷头整行就是折叠开关（作者 2026-09-09：「大纲界面的卷可以折叠」）。
              **「N 章」留在按钮里、不折进去**：折起来之后这一行是这一卷屏幕上剩下
              的全部，而「这里面有几章」正是折起来的人唯一还想知道的事。
            */}
            <div
              data-volume-heading={bucket.key}
              className="group/volume flex items-center gap-2"
              onContextMenu={(event) => {
                // 「未分卷」那一组不是一个卷，照浏览器自己的菜单。
                if (volume === null) return;
                setVolumeMenuId(volume.id);
                volumeMenu.open(event);
              }}
            >
            {volume !== null && renamingVolumeId === volume.id ? (
              <ChapterNameField
                lead={
                  <>
                    <Chevron open={!folded} className="text-(color:--c-978c82)" />
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-(color:--c-d79a35)" />
                  </>
                }
                label="卷名"
                inputRef={volumeNameRef}
                value={volumeDraft}
                onChange={setVolumeDraft}
                onConfirm={() => {
                  if (edits.blocked("重命名") !== null) return;
                  setRenamingVolumeId(null);
                  edits.renameVolume(volume.id, volumeDraft.trim());
                }}
                onCancel={() => setRenamingVolumeId(null)}
                className="flex min-w-0 flex-1 items-center gap-2 self-stretch pr-0.5"
                inputClassName="min-w-0 flex-1 border-0 bg-transparent p-0 text-[14px] font-medium text-(color:--c-4f4842) outline-none"
              />
            ) : (
            <button
              type="button"
              aria-expanded={!folded}
              onClick={() => toggle(bucket.key)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <Chevron open={!folded} className="text-(color:--c-978c82)" />
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-(color:--c-d79a35)" />
              <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-(color:--c-4f4842)">
                {bucket.title}
              </span>
              <span className="shrink-0 text-[12px] text-(color:--c-978c82)">
                {bucket.chapters.length} 章
              </span>
            </button>
            )}
            {/* 卷纲的单编入口（作者 2026-09-23：卷纲也要全屏——「要。」）。摆在折叠开关外面：
                按钮套按钮在 DOM 里不成立，而折着的卷照样能直接进它的卷纲。「未分卷」没有卷纲。 */}
            {volume !== null && (
              <button
                ref={documentMode.holdExpandButton(
                  outlineDocumentKey("volume", volume.id),
                )}
                type="button"
                aria-label={`展开${volume.title}卷纲全屏编辑`}
                title={`展开${volume.title}卷纲全屏编辑`}
                onClick={() =>
                  documentMode.openDocument(
                    outlineDocumentKey("volume", volume.id),
                  )
                }
                className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-(color:--c-756b62) opacity-0 transition hover:bg-white focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(color:--c-b87819) group-focus-within/volume:opacity-100 group-hover/volume:opacity-100"
              >
                <FullscreenIcon mode="expand" />
              </button>
            )}
            </div>

            {/* 「未分卷」是一个虚构的分组、不是一个卷，它没有卷纲可写。 */}
            {!folded && volume !== null && liveOutlineOf("volume", volume.id) !== null && (
              <OutlineDiff
                before={liveOutlineOf("volume", volume.id)?.before ?? ""}
                after={liveOutlineOf("volume", volume.id)?.after ?? ""}
                className="mt-3 min-h-24 w-full rounded-lg border border-(color:--c-e4ddd5) bg-(color:--c-faf8f4) p-3 text-[14px] leading-6 text-(color:--c-5f554c)"
              />
            )}
            {!folded && volume !== null && <ConflictInline cell={`volumeOutline:${volume.id}`} className="mt-3" />}
            {!folded && volume !== null && liveOutlineOf("volume", volume.id) === null && (
              <textarea
                ref={holdBox(`volume:${volume.id}`)}
                aria-label={`卷纲 · ${volume.title}`}
                value={volume.outline}
                readOnly={viewingHistory || session.bookElsewhere}
                onChange={(event) => {
                  if (viewingHistory || session.bookElsewhere) return;
                  session.setOutlineText("volume", volume.id, event.target.value);
                }}
                onBlur={session.flushOutlineWrites}
                placeholder="这一卷从哪里起、收在哪里……"
                className="mt-3 h-24 w-full resize-none rounded-lg border border-(color:--c-e4ddd5) bg-(color:--c-faf8f4) p-3 text-[14px] leading-6 text-(color:--c-5f554c) outline-none focus:border-(color:--c-c69745)"
              />
            )}

            {/* 折起来的时候**章纲那一摞整片不画**，不是画出来再用 CSS 藏起来：
                藏起来的框照样在 DOM 里，Tab 走得进去、跳转 effect 也照样找得到
                它，作者会被送进一个屏幕上看不见的框里打字。 */}
            {!folded && (
            <div className="mt-3 space-y-3">
              {/* 排在这一卷最前面的绿影（`afterId` 为 null）。 */}
              {ghostsAfter(shadow, null).map(chapterGhost)}
              {bucket.chapters.map((chapter) => {
                const count = chapterCount(chapter);
                const mark = shadow.rows[chapter.id];
                return (
                  <div key={chapter.id} data-outline-row={chapter.id}>
                  <div
                    ref={holdRow(`chapter:${chapter.id}`)}
                    data-live-mark={mark?.of}
                    data-live-faint={mark?.faint ? "" : undefined}
                    className={`rounded-xl border border-(color:--c-eee6dd) px-3 py-2.5 ${
                      mark === undefined ? "bg-(color:--c-faf8f4)" : liveMarkClass(mark)
                    }`}
                  >
                    <div
                      data-chapter-heading={chapter.id}
                      className="group/chapter flex items-center gap-2"
                    >
                      <div className="min-w-0 truncate text-[13px] text-(color:--c-645b53)">
                        {/* 章卡片的抬头，同一行右边只有字数，没有号；号拼在这里。 */}
                        <LiveName mark={mark} title={chapterLabel(work, chapter.id)} />
                      </div>
                      {writingNow(chapter.id)}
                      <span className="flex-1" />
                      {liveMarkLabel(mark, session.liveRecalled !== null) !== undefined && (
                        <span className="shrink-0 rounded bg-white/70 px-1 text-[11px] text-(color:--c-7d7268)">
                          {liveMarkLabel(mark, session.liveRecalled !== null)}
                        </span>
                      )}
                      {/*
                        **一个字数只留一把尺。** 从前这里读的是 `chapter.wordCount`
                        ——服务端算好的 `len(text)`，空格、空行、换行全算。侧栏和正文
                        抬头 2026-09-09 已经统一读 `manuscriptCharacterCount`（不计
                        空白），两边摆在一起就会差出几十个字，而屏幕上没有任何东西说
                        得清哪个才是「这一章有多少字」。所以这一格跟着走同一把尺，读
                        的也是同一份文本：正在改的那一章看 `drafts`，其余看已存的正文。

                        ~~`|| "—"`~~ 一并去掉：一个字都没有的章，这一格整个不画。空
                        章的「没有字数」本来就不是一条要报出来的信息，画一根短横只是
                        让作者去猜它是「零」还是「没读到」。
                      */}
                      {count > 0 && (
                        <span title={CHARACTER_COUNT_RULE} className="shrink-0 text-[12px] text-(color:--c-978c82)">
                          {count}
                        </span>
                      )}
                      <button
                        ref={documentMode.holdExpandButton(
                          outlineDocumentKey("chapter", chapter.id),
                        )}
                        type="button"
                        aria-label={`展开第${chapterHeading(work, chapter.id).number}章全屏编辑`}
                        title={`展开第${chapterHeading(work, chapter.id).number}章全屏编辑`}
                        onClick={() =>
                          documentMode.openDocument(
                            outlineDocumentKey("chapter", chapter.id),
                          )
                        }
                        className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-(color:--c-756b62) opacity-0 transition hover:bg-white focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(color:--c-b87819) group-focus-within/chapter:opacity-100 group-hover/chapter:opacity-100"
                      >
                        <FullscreenIcon mode="expand" />
                      </button>
                      {/*
                        **删章不在这里了。** 原本只此一处，理由和「编辑只有这一处」
                        是同一条：这一格就是一章的详情面板，而「删时间点」也是摆在选
                        中那一个时刻的详情面板里；当时不肯放去创作页那棵树，是因为
                        232px 的侧栏里那一行已经有一个跳转箭头，把「删章」摆在离它一
                        个像素的地方就是在制造误点。

                        作者 2026-09-09 裁掉了这一条，原话是「大纲界面的章纲旁边去掉
                        删除按钮。删除按钮转移到创作页左侧栏章名 ↗ 的下方……即章节标
                        题右上角 ↗ 右下角 x」——而他挑的这个摆法恰好把上面那句反对
                        意见答掉了：↗ 在右上、× 在右下，隔着一整行的高度，奔着箭头去
                        的手滑落不到删章上。搬去了 `VariantAWrite` 的 `OutlineJump`，
                        连同摆确认那一段（`confirmDeleteChapter`）一起。
                        〔＋ 新建章〕本来就在创作页，那是另一件事。
                      */}
                    </div>
                    {/* `aria-label` 读屏念出来是一句孤零零的话，旁边没有号可借；
                        章名为空时 `chapter.title` 会让它念成「章纲 · 」然后没了。 */}
                    {liveOutlineOf("chapter", chapter.id) !== null ? (
                      <OutlineDiff
                        before={liveOutlineOf("chapter", chapter.id)?.before ?? ""}
                        after={liveOutlineOf("chapter", chapter.id)?.after ?? ""}
                        className="mt-2 min-h-20 w-full rounded-lg border border-(color:--c-e4ddd5) bg-white p-2.5 text-[13px] leading-6 text-(color:--c-5f554c)"
                      />
                    ) : (
                    <>
                    <ConflictInline cell={`chapterOutline:${chapter.id}`} className="mt-2" />
                    <textarea
                      ref={holdBox(`chapter:${chapter.id}`)}
                      aria-label={`章纲 · ${chapterLabel(work, chapter.id)}`}
                      value={chapter.outline}
                      readOnly={viewingHistory || outlineLocked(chapter.id) || session.bookElsewhere}
                      onChange={(event) =>
                        !viewingHistory &&
                        !outlineLocked(chapter.id) &&
                        !session.bookElsewhere &&
                        session.setOutlineText(
                          "chapter",
                          chapter.id,
                          event.target.value,
                        )
                      }
                      onBlur={session.flushOutlineWrites}
                      placeholder="这一章要发生什么……"
                      className="mt-2 h-20 w-full resize-none rounded-lg border border-(color:--c-e4ddd5) bg-white p-2.5 text-[13px] leading-6 text-(color:--c-5f554c) outline-none focus:border-(color:--c-c69745)"
                    />
                    </>
                    )}
                    {/* 预览拆 / 合章、这一章是它动到的那几章之一：章纲只读，说为什么（EXP-BATCH4 P7）。 */}
                    {outlineLocked(chapter.id) && (
                      <p data-outline-lock="" className="mt-1 text-[12px] leading-5 text-(color:--c-8b6a3e)">
                        {outlineLockNote}
                      </p>
                    )}
                    {showBeatsOf(chapter) && (
                      <OutlineBeats
                        chapter={chapter}
                        text={textOf(chapter)}
                        variant="card"
                        shadow={beatShadowOf(chapter.id)}
                        onPick={(beatId) => pickBeat(chapter.id, beatId)}
                      />
                    )}
                  </div>
                  {/* 排在这一章后面的绿影。 */}
                  {ghostsAfter(shadow, chapter.id).map(chapterGhost)}
                  </div>
                );
              })}
              {bucket.chapters.length === 0 && (
                <p className="text-[12px] text-(color:--c-a0958a)">这一卷里还没有章。</p>
              )}
            </div>
            )}
          </section>
          {/* 排在这一卷后面的新添那几卷。「未分卷」那一组不是一个卷，没有谁排在它后面。 */}
          {volume !== null && newVolumesAfter(volume.id)}
          </Fragment>
          );
        })}
      </div>
      )}
      </div>
      </div>
    </div>
    </>
  );
}

/**
 * 预览拆章 / 合章时章纲只读，那几章章纲框旁边那一句（EXP-BATCH4 P7；同正文上方那一句的说法，`VariantAWrite.tsx` 的 `typingLockNote`）。
 */
export const OUTLINE_LOCK_NOTE = (kind: string): string =>
  `这一条${kind === "chapter.merge" ? "要合并这几章" : "要拆这一章"}，改章纲会让它作废，预览时章纲先不能改。点「退出审阅」就能接着改。`;
