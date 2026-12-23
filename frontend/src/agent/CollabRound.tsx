import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Chevron, Glyph } from "../ui";
import { cardGlyph } from "../cardTemplates";
import { mentionSegments, type RoundMention } from "../mentionLinks";
import { imeComposing } from "../ime";
import { colorVar } from "../colorVar";
import { withoutIds } from "../contextList";
import { relativeTime } from "./collabOutcome";
import { autoBubbleHead } from "./autoMode";
import { useAskBlocked } from "./roundRunning";
import { MODE_LABEL } from "../api/aiMode";
import {
  directionSentence,
  directionsOf,
  OFFER_DIRECTIONS,
  OWN_DIRECTION,
  OWN_DIRECTION_PLACEHOLDER,
  ownExcerpt,
  type PickDirection,
} from "./directions";
import type { ChangeItemView } from "../api/writes";
import { FAILED_ROUND_TITLE, type ChatFailure } from "./errors";
import { FailureDetail } from "./FailureDetail";
import { focusLabel } from "./focus";
import { forcedSkillsLine, type ForcedSkill } from "./forcedSkills";
import { scrollPaneOf, useFoldAnchor } from "./foldAnchor";
import { Markdown, markdownPlainText } from "./markdown";
import {
  PERSONA_PENDING,
  PERSONA_USAGE_LABEL,
  personaFallbackNote,
  personaHead,
  personaOriginalText,
  personaView,
  showsPersonaText,
  VIEW_GLYPH,
  VIEW_TITLE,
  type PersonaView,
  type PersonaUsage,
  type RoundPersona,
} from "./persona";
import { CopyButton, CycleIcon, QUIET_TEXT_BUTTON } from "../CopyButton";
import { directionsQuote, quoteText, type DirectionMark, type QuoteTarget, type RoundQuote } from "./quote";
import type { Round, RoundAutoRetry, RoundSegment, ToolTrace } from "./rounds";
import { autoRetriedLine, autoRetryingLine } from "./autoRetry";
import { DRAFT_HANDOFF, draftDescription, handoffDescription, handoffFailure, WRITE_PROSE } from "./handoff";
import {
  CHAT_SHARE_LABEL,
  liveUsageAt,
  liveWriterCells,
  modelLabel,
  usageCells,
  writerCells,
  writerLabel,
  writerTitle,
  type LiveWriter,
  type RoundLive,
  type RoundWriter,
  type UsageCell,
} from "./roundUsage";
import { stepDescription } from "./stepDescription";
import { toolDisplayName } from "./toolNames";
import {
  basisSources,
  FORCED_SKILLS_STEP_ID,
  withForcedSkills,
  toolSummary,
  type BasisSource,
  type LookupBeatTitle,
  type LookupCardLabel,
  type LookupChapterName,
  type LookupPlanNodeDescendantCount,
  type LookupTimePointTitle,
} from "./toolSummary";

/**
 * 一轮 —— 协作栏换成原型 D 之后的样子（`design.md` §3）。
 *
 * 活对话（`CollabThread`）和只读历史（`CollabHistory`）画的都是这一个组件：一轮长什么样，两处本来就该是
 * 同一张卡，各画一遍迟早会长歪。它不认识 runtime、不发任何请求，也不知道自己挂在哪一处——会动作品或会发话
 * 的只有外面递进来的两样：`renderProposedItem`（提议卡）和 `onRetry`（重试），历史那一处两样都不传。
 *
 * 从上往下：
 *
 * - 抬头「第 N 轮 · 时间」；卡与卡之间的空隙就是轮与轮的分隔（C 的分隔）。
 * - 作者那句话：靠右的气泡，**原样**，不过 markdown——那是他打进去的字，不是我们的输出。
 * - 「参考了」：这一轮真读到手的东西（`basisSources`），一行都没有就整排不出（D11、D12）。
 * - 「回复 | 过程 · N 步」两个页签，默认在回复；这一轮没有过程（纯讨论）就不出页签。
 *
 * ~~整张卡也能收起（39-D）~~——作者 2026-09-14 确认去掉（D10）：在一堆轮里找某一轮，交给导航条。
 */

/** 摘要句要的那五个查表，收成一个对象往下递。各自的规矩（没有缺省值、显示的是现在的名字）见 `CollabThreadProps`。 */
export type RoundLookups = {
  readonly lookupChapterName: LookupChapterName;
  readonly lookupTimePointTitle: LookupTimePointTitle;
  readonly lookupCardLabel: LookupCardLabel;
  readonly lookupBeatTitle: LookupBeatTitle;
  readonly lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount;
  /**
   * 那个编号是不是这条对话里还待处理的提议新铸的那一样（单子 fe-pending-names，`withPendingLookups`）：是就回「它的标题（还没应用）」。
   * 每一步底下那一行（`stepDescription`）换编号时先问它。**可缺**：只读历史那一处不给，照旧「…」。
   */
  readonly lookupPendingName?: (id: string) => string | undefined;
};

/**
 * 气泡里 @ 链接那两样（作者 11-21，单子 order-mention-link）：`open` 点了打开那一样（设定卡、关系卡、章、故事计划节点、参考资料走 `session.revealCard`，
 * 开着就切过去、没开才新开；笔记走 `session.openNote`），`gone` 那一样已经不在了（灰字、点不动）。
 */
export type MentionLinks = {
  readonly open: (mention: RoundMention) => void;
  readonly gone: (mention: RoundMention) => boolean;
};

export type CollabRoundProps = {
  round: Round;
  /** 第几轮，从 1 数：库里读回来的和本次的合在一起数（D31）。导航条上是同一个号。 */
  ordinal: number;
  /**
   * 抬头上印不印「这一轮钉在哪」：第一轮、以及焦点和上一轮不同的那一轮才印（`rounds.ts` 的 `showsFocusAt`）。要看
   * 上一轮，所以由画轮次列表的那一层给；不传就不印。
   */
  showFocus?: boolean;
  /**
   * 已经确认还活着的时间点 id；「初始」是 `null`。摘要句拿它把模型写的 `at: "now"` 换成这一刻。
   *
   * 必填，没有缺省——理由和那五个查表一样：给个 `null` 缺省，忘了接线就再也不会被发现。
   */
  nowTimeId: string | null;
  lookups: RoundLookups;
  /**
   * 一次 `propose_*` 记下的那一条长什么样。不传 = 不画（历史那一处不传）。见 `CollabThreadProps.renderProposedItem`：
   * 这一格只知道「这里该有一张、它的 id 是这个」。
   */
  renderProposedItem?: RenderProposedItem;
  /**
   * 同一轮里同一类的几条提议合成一行（见 `ProposalGrouping`）。不传 = 不合（历史那一处不传；
   * `renderProposedItem` 也没传的话本来就没有卡可合）。
   */
  proposalGrouping?: ProposalGrouping;
  /**
   * 作者在「给方向」那一块上点定了（T8）。不传 = 不画那几个选项（历史那一处不传，同
   * `renderProposedItem`）。
   *
   * 交出去的是选了哪个和要说的话两样（`PickDirection`）：点方向是 id（进 `forwardedProps.chosenDirectionId` 给模型认）
   * 和「按『标题』这个方向写」（`directionSentence`，作者看得见的那句话）；「其他：我自己说」是 `custom`（进
   * `forwardedProps.customDirection`）和作者写的那段原样。
   */
  onPickDirection?: PickDirection;
  /** 这一轮没回上来。只有活对话的最后一轮可能有（D15）。 */
  failure?: ChatFailure | null;
  /** 「重试」按下去调的东西。不传 = 不画「重试」（历史那一处）。 */
  onRetry?: () => void;
  /** 导航条跳到这一轮时闪一下底色，让眼睛找到落点。 */
  flashing?: boolean;
  /**
   * 导航条要这一轮切到「过程」的一次性令牌：每点一次换一个新数，同一轮连点两次也切得动。`null` = 没要过。
   */
  processRequest?: number | null;
  /**
   * 这一轮的卡**从上往下按什么先后画**（`cardOrderOf`：回复里工具调用的先后，合成那一行在它第一条的位置整串摆出）。live 队列照它排
   * （作者 2026-09-27：「live mode队列为什么不按照输出的顺序显示？」）——清单条目的 `position` 是后端落库的先后，并发执行时和
   * 回复里的先后对不上。变了才报。
   */
  onCardOrder?: (itemIds: readonly string[]) => void;
  /**
   * 删掉这一轮（作者 10-07：「thread里可以删除某一轮，也是删除x在右上角hover可见」）：卡右上角一个 ×，指到这一张卡、或 Tab 落到卡里
   * 任何一处时才出现，读屏名「删除这一轮」。按下去只是交上去——问一句、发请求、删完怎么收由画轮次列表的那一层管。
   * 不传就不画；**这一轮还在跑也不画**（作者：「正在跑的那一轮（还在生成）不能删」，后端同样 409）。
   */
  onDelete?: () => void;
  /**
   * 点气泡顶上那一条引用块（作者 10-11）：跳回它引用的那张卡 / 那一块方向。由画轮次列表的那一层判那一处还在不在（`quoteHome`）。
   * **不传 = 点不动**：指向的东西已经不在了（那一轮被删了），引用块照显示，不是按钮、不报错。
   */
  onQuote?: () => void;
  /**
   * 作者那句话里 @ 链接点了做什么、指的东西还在不在（作者 11-21，单子 order-mention-link；`MentionLinks`）。画轮次那一层给一份**身份稳定的**（读会话
   * 用 ref——这一格要是跟着作品每次换，正文里每打一个字全部轮跟着重画）。不给 = 链接照画、点不动。
   */
  mentionLinks?: MentionLinks;
  /**
   * 别的轮的引用块点中了**这一轮里的**那张卡 / 那一块方向：切到「回复」、滚过去、闪一下（同「过程」里点提议那一步，`revealProposedItem`）。
   * `token` 每点一次换一个，同一处连点两次也滚得动。只是跳过去看：不进 live，不改状态。
   */
  revealRequest?: { readonly quote: QuoteTarget; readonly token: number } | null;
  /**
   * 这条对话里每一块方向（按工具调用 id）最近那一次选的是哪一个（`quote.ts` 的 `directionMarks`）。方向块照它标「已按这个方向」/
   * 「你选了：其他——……」，刷新之后也在（作者 10-11）。不传 = 没有存下的记号。
   */
  directionMarks?: ReadonlyMap<string, DirectionMark>;
  /**
   * 这一轮是自动模式替作者发的（作者 10-21，`autoMode.ts`）：第几步、那一步替身拍板了什么（「采纳了 2 条、放弃了 1 条」「1 条锁着，没动」，
   * 一条都没拍是 `null`）。气泡换颜色、抬头「AI 自动 · 第 N 步」。不传 / `null` = 作者自己发的。
   */
  auto?: { readonly step: number; readonly line: string | null } | null;
  /**
   * 写交接单（`draft_handoff`，作者 10-26 再改）那一次的位置上画什么：那张交接单卡，或者「后来改过」那一行（由画轮次列表的那一层定，它手上有活的那一份交接单、
   * 知道哪一次调用是最新的）。交出去的是交接单 id、这一轮的 id、这一次调用的 id（库里读回来的轮次调用 id 只在一轮里唯一）。不传 = 不画（历史那一处不传）。
   */
  renderHandoff?: RenderHandoff;
};

export type RenderHandoff = (handoffId: string, roundId: string, toolId: string) => ReactNode;

/**
 * 「回复」里**同一轮、同一类**的几条提议合成一行（作者 2026-09-21：「一轮37条感觉可以合并一下，加上一些
 * toggle，比如新~~资料卡~~参考资料（作者 09-24 改的名）：A；B；C，然后有一些最基本的内容，比如依据。这个toggle展开后是现在的样子，按照
 * 类别来重新arrange一下呈现方式。」）。
 *
 * 这一层只管**哪几条合、合成的那一行摆在哪、展开没展开**；那一行上写什么（类名、名字、依据、状态）
 * 由外面画（`renderSummary`），因为那要活的清单和作品，这一格一样都没有（同 `renderProposedItem`）。
 */
export type ProposalGrouping = {
  /**
   * 一类的类名，也是归堆的键；`null` = 这一类不合。收 `kind` 和 `base`：设定卡那几类按目标是概念还是关系分两个类名（作者
   * 2026-09-23），类名不同就是不同的堆。~~只收 kind、没有类名的那 14 类不合~~——30 类都有类名了。
   *
   * `payload`（E 单）：「改设定卡几格」那一类按改的是哪几格分名字（改名、改别名、改两端……各是一个堆，`changeList.ts` 的 `categoryNameOf`）。
   * 取快照里那一份：它的**键**从记下那一刻起不会变（作者「改一改」改的是值）。
   */
  readonly categoryOf: (
    kind: string,
    base: Readonly<Record<string, unknown>>,
    payload?: Readonly<Record<string, unknown>>,
  ) => string | null;
  /**
   * 合成卡那一格上摆的东西。`itemIds` 按 AI 提的次序。`headerOnly`：展开着，只要表头（类名 + 圈数）——每条一行的汇总和状态句
   * 展开的卡自己就说明了（作者 2026-09-24：「在展开时，上方综述卡片只显示卡片表头，不显示现在的归纳条目和X条已采纳·X条已拒绝」）。
   */
  readonly renderSummary: (itemIds: readonly string[], headerOnly: boolean) => ReactNode;
  /**
   * live 预览光标此刻停着的那一条（没在预览是 `null`）。落在某一行里，那一行自己展开——不然作者在主界面
   * 上看着它，侧栏里却找不到那张卡。
   */
  readonly activeItemId: string | null;
  /**
   * 同一处连着改了几次（作者 2026-09-23：「同一处改了好几次合成一行……可以。」）。
   *
   * - `runsOf`：这一轮提的那几条（提议那一刻的快照，`ToolTrace.proposedItem`，按 AI 提的次序）里，哪几串改的是同一处
   *   ——每串按提议次序、至少两条。和同类那一行一样**按段流算**，只多要一份作品（`changeList.ts` 的 `sameSpotRuns`，就是
   *   叠加那一份），这一格没有，所以由外面算。
   * - `renderSummary`：那一行折着时摆的「最初 → 最后」；`headerOnly` 同上（展开着只留表头和「这一处被连着改了 N 次」）。
   *
   * 展开之后每一步还是 `renderProposedItem` 那一张卡，只多递一个参数：它在哪一串里（见 `RenderProposedItem`）。
   */
  readonly sameSpot: {
    readonly runsOf: (proposals: readonly ChangeItemView[]) => readonly (readonly string[])[];
    readonly renderSummary: (itemIds: readonly string[], headerOnly: boolean) => ReactNode;
  };
};

/**
 * 画一次 `propose_*` 记下的那一条。`sameSpot` 只在「同一处」那一行展开之后给：这一条在哪一串里（按提议次序）——卡要
 * 据此画**这一步自己**的「前→后」，接在别人后面的那一步还要给「连同它依赖的那几条一起采纳」。别处不给。
 */
export type RenderProposedItem = (itemId: string, sameSpot?: readonly string[]) => ReactNode;

/** 合起来的一行：类名（键）和它底下那几条，按 AI 提的次序。 */
export type ProposalGroup = { readonly category: string; readonly itemIds: readonly string[] };

/**
 * 一轮的段流里，哪几条提议合成一行。
 *
 * - **只在这一轮之内合**：段流本来就是一轮的。
 * - **一类只有一条不合**：把一条藏进要点开的 toggle 里，作者多点一下才看得见原来就看得见的东西。
 * - **不重排**：一行挂在这一类**第一条**出现的位置（`rows` 按它的 id 索引），其余几条不再单独出现
 *   （`folded`）；没合的照旧在原位。作者说的「按照类别来重新 arrange」读成「按类别合起来摆」，不把整轮
 *   按类别重排（CONTROL 2026-09-23 第 4 条）。
 *
 * 导出只为让纯函数自己有一条测试；判据在真挂载点上（`variants/proposal-groups.test.tsx`）。
 */
export function groupProposals(
  segments: readonly RoundSegment[],
  categoryOf: ProposalGrouping["categoryOf"],
  sameSpotRuns: readonly (readonly string[])[] = [],
): {
  rows: ReadonlyMap<string, ProposalGroup>;
  /** 「同一处」那几行，按这一串第一条的 id 索引；值是这一串，按这一轮里出现的次序。 */
  runs: ReadonlyMap<string, readonly string[]>;
  folded: ReadonlySet<string>;
} {
  const proposed = proposedIdsOf(segments);
  /*
    **同一处那一层先认**：一条既落进同一处、又落进同类时，同一处赢（整格清单那一路的旧规矩，CONTROL 2026-09-23）——它合出来
    的是一个连续的「前→后」，拆进同类那一行，作者就得在几张卡之间自己拼这一处最后长什么样。认了的那几条不再进同类的堆。
  */
  const runs = new Map<string, readonly string[]>();
  const inRun = new Set<string>();
  for (const run of sameSpotRuns) {
    const members = proposed.filter((one) => run.includes(one) && !inRun.has(one));
    if (members.length < 2) continue;
    runs.set(members[0], members);
    for (const one of members) inRun.add(one);
  }
  const byCategory = new Map<string, string[]>();
  for (const segment of segments) {
    if (segment.kind !== "tool" || segment.tool.proposedItemId === null) continue;
    if (inRun.has(segment.tool.proposedItemId)) continue;
    const kind = segment.tool.proposedKind;
    const category =
      kind === null
        ? null
        : categoryOf(
            kind,
            segment.tool.proposedItem?.base ?? {},
            (segment.tool.proposedItem?.payload ?? {}) as Readonly<Record<string, unknown>>,
          );
    if (category === null) continue;
    const ids = byCategory.get(category) ?? [];
    // 同一个 id 的段出现两次（重放），只算一次：同一张卡不该在一行里摆两遍。
    if (!ids.includes(segment.tool.proposedItemId)) ids.push(segment.tool.proposedItemId);
    byCategory.set(category, ids);
  }
  const rows = new Map<string, ProposalGroup>();
  const folded = new Set<string>();
  for (const [category, itemIds] of byCategory) {
    if (itemIds.length < 2) continue;
    rows.set(itemIds[0], { category, itemIds });
    for (const one of itemIds.slice(1)) folded.add(one);
  }
  for (const members of runs.values()) for (const one of members.slice(1)) folded.add(one);
  return { rows, runs, folded };
}

/**
 * 这一轮的提议卡在「回复」里**从上往下的先后**——`Reply` 怎么摆，这里就怎么数：
 *
 * - 按段流走（回复里工具调用的先后）；
 * - 合成的那一行（同类、同一处）挂在它第一条的位置上，展开之后那几张按这一串的次序摆，所以在这里整串排出；后面那几条的位置上
 *   什么都不留（`folded`），跳过；
 * - 同一个 id 的段出现两次（重放）只算一次。
 *
 * live 队列按它排（`onCardOrder` → 会话的 `cardOrder` → 清单面板的 `ordered`），胶囊的 i/N、拖动条、live 面板那一列、多选批量都读那
 * 一条队列——卡片列表和队列是同一个先后，不是各排一次碰巧一样。
 */
export function cardOrderOf(segments: readonly RoundSegment[], groups: ReturnType<typeof groupProposals>): string[] {
  const order: string[] = [];
  const push = (id: string) => {
    if (!order.includes(id)) order.push(id);
  };
  for (const segment of segments) {
    if (segment.kind !== "tool" || segment.tool.proposedItemId === null) continue;
    const id = segment.tool.proposedItemId;
    if (groups.folded.has(id)) continue;
    const members = groups.runs.get(id) ?? groups.rows.get(id)?.itemIds ?? [id];
    members.forEach(push);
  }
  return order;
}

/** 这一轮提了哪几条，按段流的次序；同一个 id 的段出现两次（重放）只算一次。 */
function proposedIdsOf(segments: readonly RoundSegment[]): string[] {
  const ids: string[] = [];
  for (const segment of segments) {
    if (segment.kind !== "tool" || segment.tool.proposedItemId === null) continue;
    if (!ids.includes(segment.tool.proposedItemId)) ids.push(segment.tool.proposedItemId);
  }
  return ids;
}

/** 这一轮提的那几条的快照，按段流的次序、同一个 id 只算一次。没有快照的那一段（形状不对）不算。 */
function proposedItemsOf(segments: readonly RoundSegment[]): ChangeItemView[] {
  const items: ChangeItemView[] = [];
  for (const segment of segments) {
    if (segment.kind !== "tool" || segment.tool.proposedItem === null) continue;
    if (items.some((one) => one.id === segment.tool.proposedItem?.id)) continue;
    items.push(segment.tool.proposedItem);
  }
  return items;
}

/**
 * 「同一处」那几串**认过就不散**，只会长大。
 *
 * `runsOf` 叠的是快照，对着的却是**现在的作品**：采纳了这一串的第一步，作品里那一句就换了，第一步自己叠不上去了，这一处
 * 只剩后面几步、甚至一步，那一行就散了——散的那一刻，
 * 作者展开着看的几张卡跳回各自的位置（或者被收进同类那一行、折起来），而正在跑的「连同它依赖的那几条一起采纳」挂在其中
 * 一张卡上，卡一卸，链就断在半截（作品写了第一条、第二条没写）。所以这一轮画着的时候，认过的那一串留着；新读回来的
 * 一串把认过的整串包进去（这一轮还在往外提）才换成新的。
 *
 * 只在这一轮的 `Reply` 挂着的时候记：切到「过程」再切回来是重新认一遍。
 */
function useStickyRuns(
  fresh: readonly (readonly string[])[],
  proposed: readonly string[],
): readonly (readonly string[])[] {
  const seen = useRef<readonly (readonly string[])[]>([]);
  let kept = seen.current.filter((run) => run.every((one) => proposed.includes(one)));
  for (const run of fresh) {
    const overlapping = kept.filter((old) => old.some((one) => run.includes(one)));
    if (!overlapping.every((old) => old.every((one) => run.includes(one)))) continue;
    kept = [...kept.filter((old) => !overlapping.includes(old)), run];
  }
  seen.current = kept;
  return kept;
}

/** 「过程」页签里的一步：相邻的几段思考算一步（D14），工具一次一步。 */
export type ProcessStep =
  | { readonly kind: "thinking"; readonly texts: readonly string[] }
  | { readonly kind: "tool"; readonly tool: ToolTrace }
  /** 这一轮带上的材料（本轮上下文清单原文）。只由 `roundSteps` 放在前面（D61）。 */
  | { readonly kind: "context"; readonly text: string }
  /** 作者在「上下文」里点名这一轮直接带上的技能（作者 10-10）。只由 `roundSteps` 放在第 1 步。 */
  | { readonly kind: "skills"; readonly skills: readonly ForcedSkill[] };

/**
 * 段流 → 「过程」里的步骤，按发生序。
 *
 * **相邻才并**：模型连着吐出来的几小段思考本来就是一次想，拆成几步只是几次同样的阅读；中间隔着一件别的事
 * （一次工具、一句正文）的那一段是另一次想，并进去就把「调工具之前想的」和「调完之后想的」抹成了一件事
 * （判据 2-bis）。所以看的是**段流里紧挨着的上一段**，不是步骤表里的上一步——正文不进「过程」，可它照样隔断。
 *
 * 导航条小卡上的「过程 · N 步」也数这个，所以导出。
 */
export function processSteps(segments: readonly RoundSegment[]): ProcessStep[] {
  const steps: ProcessStep[] = [];
  let previous: RoundSegment["kind"] | null = null;
  for (const segment of segments) {
    if (segment.kind === "thinking") {
      const last = steps[steps.length - 1];
      if (previous === "thinking" && last !== undefined && last.kind === "thinking") {
        steps[steps.length - 1] = { kind: "thinking", texts: [...last.texts, segment.text] };
      } else {
        steps.push({ kind: "thinking", texts: [segment.text] });
      }
    } else if (segment.kind === "tool") {
      steps.push({ kind: "tool", tool: segment.tool });
    }
    previous = segment.kind;
  }
  return steps;
}

/**
 * 一轮在「过程」里的全部步骤（B8-2，D61、D62）：这一轮带上的材料（本轮上下文清单）排第 1 步，后面是 `processSteps`。
 *
 * 「本轮明细」删掉之后（作者 2026-09-15 第 2 条），清单原文唯一的去处就是这一步；所以纯讨论的一轮只要带了清单，也有
 * 「过程 · 1 步」。页签、导航条小卡上的「过程 · N 步」都数这个，不数 `processSteps`——两处数的得是同一个数。
 * 旧记录没有清单（`contextText` 为 `null`）就没有这一步。
 */
export function roundSteps(round: Round): ProcessStep[] {
  const steps = processSteps(round.segments);
  const withContext: ProcessStep[] =
    round.contextText === null || round.contextText.trim() === "" ? steps : [{ kind: "context", text: round.contextText }, ...steps];
  // 作者点名直接带上的技能排在最前（作者 10-10）：这一轮是照它们做的，先说。
  const skills = round.forcedSkills ?? [];
  return skills.length === 0 ? withContext : [{ kind: "skills", skills }, ...withContext];
}

type RoundTab = "reply" | "process";

/**
 * 对话里的一轮。**照 props memo**（EXP-BATCH3 单 14 · U3）：~~一个普通的函数组件~~——长对话（exp：153 轮、每轮 5.4k 字 markdown）里每流进一段回答、每打一个字，
 * 几百轮全画一遍。外面（`CollabThread`）递的东西照它们画出来的东西换（每一轮自己的那一轮对象、查名字那一份、交接单那一格……），流进来的那一段只换正在流的那一轮。
 * 里面那个函数叫 `CollabRoundBody`：同名的话函数体里的名字指它自己（见 `OutlineWorkbench` 的 `OutlineRowView` 那一段）。
 */
export const CollabRound = memo(function CollabRoundBody({
  round,
  ordinal,
  nowTimeId,
  lookups,
  renderProposedItem,
  proposalGrouping,
  onPickDirection,
  failure = null,
  onRetry,
  flashing = false,
  processRequest = null,
  showFocus = false,
  onCardOrder,
  onDelete,
  onQuote,
  mentionLinks,
  revealRequest = null,
  directionMarks,
  auto = null,
  renderHandoff,
}: CollabRoundProps) {
  const [tab, setTab] = useState<RoundTab>("reply");
  /*
    同类、同一处合成哪几行——**提到这一层算**（~~在 `Reply` 里算~~）：卡片的先后要报上去给 live 队列（`onCardOrder`），而「回复」页签
    没开着（作者切到了「过程」）时 `Reply` 不挂，那一轮就报不上来。算法原样，`Reply` 拿这一份画。
  */
  const grouping = proposalGrouping !== undefined && renderProposedItem !== undefined ? proposalGrouping : null;
  const proposed = proposedIdsOf(round.segments);
  const runs = useStickyRuns(
    grouping === null ? [] : grouping.sameSpot.runsOf(proposedItemsOf(round.segments)),
    proposed,
  );
  const groups = grouping === null ? NO_GROUPS : groupProposals(round.segments, grouping.categoryOf, runs);
  /** 这一轮的卡从上往下的先后。不画卡（没传 `renderProposedItem`）就没有这一份。 */
  const cardOrder = renderProposedItem === undefined ? [] : cardOrderOf(round.segments, groups);
  const cardOrderKey = cardOrder.join("\n");
  const onCardOrderRef = useRef(onCardOrder);
  onCardOrderRef.current = onCardOrder;
  useEffect(() => {
    if (cardOrder.length > 0) onCardOrderRef.current?.(cardOrder);
    // 按内容比（`cardOrderKey`），不按数组身份：每次渲染都是一个新数组。
  }, [cardOrderKey]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 「参考了」点中的那一步（工具调用 id）。切到「过程」、滚到它、高亮它。 */
  const [focusedTool, setFocusedTool] = useState<string | null>(null);
  /**
   * 「过程」里点中的那条提议（作者 2026-09-18）：切到「回复」、滚到那张卡、闪一下。`token` 每点一次换一个，同一条连点两次也滚得动。
   * 作者自己点页签就撤掉——不然从「过程」点回「回复」，又被拽回一张早先点过的卡。
   *
   * 别的轮的引用块点中这一轮里的那张卡 / 那一块方向（`revealRequest`，作者 10-11）也走这一格：`kind` 分是卡还是方向块。
   */
  const [proposalRequest, setProposalRequest] = useState<
    { kind: QuoteTarget["kind"]; itemId: string; token: number } | null
  >(null);
  useEffect(() => {
    if (revealRequest === null) return;
    setTab("reply");
    setProposalRequest({ kind: revealRequest.quote.kind, itemId: revealRequest.quote.targetId, token: revealRequest.token });
  }, [revealRequest]);
  const shellRef = useRef<HTMLElement>(null);

  const steps = roundSteps(round);
  const hasProcess = steps.length > 0;
  // 作者点名带上的技能排在最前（作者 10-14：读取技能也进「参考了」；点名带上的同样是这一轮照着做的），和读到的那几样一起去重。
  const sources = withForcedSkills(
    round.forcedSkills ?? [],
    basisSources(
      round.tools,
      lookups.lookupChapterName,
      lookups.lookupTimePointTitle,
      lookups.lookupCardLabel,
      lookups.lookupBeatTitle,
      lookups.lookupPlanNodeDescendantCount,
      nowTimeId,
    ),
  );
  const time = round.createdAt === null ? null : relativeTime(round.createdAt, new Date());
  /**
   * 这一轮钉在哪：「整本书」、那一章现在的名字、或者「已删除的章」。只在第一轮和换了焦点的那一轮印（`showFocus`，由
   * 画轮次列表的那一层按 `showsFocusAt` 给）；认不出是 `null`，不印。
   */
  const where = !showFocus || round.focus === null ? null : focusLabel(round.focus, lookups.lookupChapterName);
  /**
   * 抬头那一行右边那一格的字（`modelLabel`）：要回来的 / 库里读回来的那一份；还没要回来的、正在跑的，用进行中那一份（作者 10-16：这一轮一开始
   * 就知道选的哪一个，回包说的模型名、真发出去的那一档跟着每一步补上）。都没有不画。
   */
  const modelInfo = round.model ?? round.live?.model ?? null;
  const modelText = modelInfo === null ? null : modelLabel(modelInfo);

  useEffect(() => {
    if (processRequest !== null && hasProcess) setTab("process");
  }, [processRequest, hasProcess]);

  // 步骤的 id 只在一轮里唯一（库里读回来的轮次是按段的位置编的），所以只在这张卡里找。
  useEffect(() => {
    if (tab !== "process" || focusedTool === null) return;
    const shell = shellRef.current;
    if (shell === null) return;
    const step = [...shell.querySelectorAll<HTMLElement>("[data-step]")].find(
      (element) => element.dataset.step === focusedTool,
    );
    if (step === undefined) return;
    scrollIntoPane(step);
    /*
      切到「过程」的这一拍，思考步还没量完、没截成 5 行（它们在自己的 layout effect 里量，量完再渲染一遍）：这一步上面的
      思考一截短，它就跟着往上窜，停在视口外面（真浏览器上量到差 90 多 px）。下一帧排版定了再校一次。不用定时器（D19）；
      点「参考了」的那一下窗口一定在前台，下一帧一定来。
    */
    if (typeof requestAnimationFrame !== "function") return;
    const frame = requestAnimationFrame(() => scrollIntoPane(step));
    return () => cancelAnimationFrame(frame);
  }, [tab, focusedTool]);

  // 提议卡的 id 在整个侧栏里唯一，但这里只在这张卡里找：点的是这一轮的步骤，落点就该是这一轮「回复」里的那张。引用块点过来的也一样：
  // 滚对话里那一处，侧栏别处（live 那一块）不动。
  useEffect(() => {
    if (tab !== "reply" || proposalRequest === null) return;
    const shell = shellRef.current;
    if (shell === null) return;
    const reveal = proposalRequest.kind === "direction" ? revealDirections : revealProposedItem;
    return reveal(shell, proposalRequest.itemId) ?? undefined;
  }, [tab, proposalRequest]);

  const showProcess = hasProcess && tab === "process";
  const roundMode = round.mode ?? null;
  const modeTag =
    roundMode === null || roundMode === "auto" || auto !== null ? null : { mode: roundMode, text: MODE_LABEL[roundMode] };

  /*
    智能体人设「设定 / 原始」（作者 11-12，单子 order-persona-3 / 3b）：作者在这个气泡上点过哪一版（`manualView`）；没点过照这一轮的样子自动定（`personaView`：
    开跑时勾了「未改写完成前显示原文」，主请求期间先是原文，改写一开始切到人设那一版）。**只记在这一个气泡上**：别的轮、别的对话不跟着切，刷新后回到人设那一版。
    ~~`showOriginal`：「查看原回复」那颗文字按钮~~。「回复」那一栏和「复制」读同一份。
  */
  const [manualView, setManualView] = useState<PersonaView | null>(null);
  const view = personaView(round.persona, manualView);
  // 「复制」用的纯文字按这一轮记（EXP-BATCH3 单 14 · U3）：这一轮对象没换就不再走一遍 markdown（~~每画一次每一轮重算~~）。
  // 用了人设：复制的是画出来的那一份（改写的字，或者切到的原回复）。
  const replyText = useMemo(() => (round.running ? null : replyCopyText(round, view === "original")), [round, view]);

  return (
    <article
      ref={shellRef}
      data-round-index={ordinal - 1}
      style={{
        backgroundColor: flashing ? "var(--c-fbf0d9)" : undefined,
        transition: "background-color 700ms ease",
      }}
      className="group relative rounded-xl border border-(color:--c-e6ddd1) bg-white px-3.5 pb-3 pt-2.5 shadow-[0_1px_2px_var(--c-r60-40-20-0_04)]"
    >
      {onDelete !== undefined && !round.running && (
        <button
          type="button"
          aria-label="删除这一轮"
          title="删除这一轮"
          data-delete-round=""
          onClick={onDelete}
          className={DELETE_X_CLASS}
        >
          ×
        </button>
      )}
      {/*
        时间读不出来（旧记录、本次会话里还没配上发送时刻）就只写第几轮，不印一个猜的时间。

        中间那一格是**这一轮钉在哪**（CONTROL 2026-10-01）：一条对话可以跨焦点——空书里开的那一条，前几轮钉在整本书上，
        建了第一章之后接着说的那几轮钉在那一章上。~~每一轮印自己那一个~~——**只在第一轮、以及焦点和上一轮不同的那一轮印**
        （CONTROL 同日返修），和上一轮一样的照旧只有号与时间。认不出（旧记录没写焦点）就不印，同时间那条规矩。
      */}
      {/*
        右边是这一轮用的模型（作者 10-16：「模型信息移动到 第 7 轮 · 2 分钟前 右侧」；~~气泡右上角、和页签同一行~~，作者 2026-10-15 那一版）。
        右边留出删除 × 的位置（`pr-5`），指上去 × 冒出来时不压住模型名。
      */}
      {/*
        排法（作者 10-27：「侧边栏较窄的时候，第 1 轮 · 第1章 第十四级台阶与公款报销 · 刚刚 会超过容器，模型名 gemini-4-argon 会挤压到极大的高度」；
        单子 order-fe-round-head-narrow，CONTROL 定）：两段，一层 `flex-wrap`，最多两行。
        - 第一段「第 N 轮 · 钉在哪 · 时间」（`data-round-lead`）：一段不折。轮次、时间不缩不截；**只有钉在哪（章名）能缩**，缩了截成省略号，`title` 看全名。
          这一段比整行还宽时它独占第一行、缩章名。~~整段 `shrink-0` / `whitespace-nowrap`~~（10-01 起就是这样）：章名一长这一段就冲出气泡，右边的模型名
          只剩一个字宽、一个字一行往下排（`overflow-wrap: anywhere`），把抬头撑得老高。
        - 第二段「· 档位 · · · 模型名」（`data-round-tail`）：放得下就跟在第一段后面（宽的时候一行，和原来一样）；放不下**整段**折到第二行。档位不折不缩；
          模型名永远一行（`whitespace-nowrap`），靠右，第二行也放不下就截、省略号、`title` 看全名。
        - 两段之间没有间隔类：第二段打头那个「 · 」自己带着空格（`whitespace-pre`，flex 里的首尾空格不保留就会贴上）。没有档位只有模型名时，模型名左边
          留 12px（`pl-3`），不贴着时间。
        右边留出删除 × 的位置（`pr-5`），指上去 × 冒出来时不压住模型名。
      */}
      <div
        data-round-head=""
        className={`flex flex-wrap items-center gap-y-0.5 text-[11px] leading-4 text-(color:--c-978c82)${onDelete !== undefined ? " pr-5" : ""}`}
      >
        <span data-round-lead="" className="flex min-w-0 items-center">
          <span data-round-ordinal="" className="shrink-0 whitespace-nowrap">
            第 {ordinal} 轮
          </span>
          {where !== null && (
            <>
              <span aria-hidden="true" className="shrink-0 whitespace-pre">
                {" · "}
              </span>
              <span data-round-focus="" title={where} className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
                {where}
              </span>
            </>
          )}
          {time !== null && (
            <span data-round-time="" className="shrink-0 whitespace-pre">
              {` · ${time}`}
            </span>
          )}
          {/* 这一轮用了 AI 人设（单子 order-fe-persona）：抬头带「人设：{名称}」。没用人设的轮这一格不画（DOM 同从前）。 */}
          {round.persona != null && (
            <span data-round-persona="" className="shrink-0 whitespace-pre">
              {` · ${personaHead(round.persona.name)}`}
            </span>
          )}
        </span>
        {(modeTag !== null || modelText !== null) && (
          // `grow`（只放大，基础宽照内容算）：~~`flex-1`~~ 是 `flex: 1 1 0%`，基础宽 0，折不折行按 0 算、永远「放得下」，这一段就从不折到第二行，硬挤在
          // 第一行冲出去（fe 10-27 e2e 316 / 520 宽量出来的）。
          <span data-round-tail="" className="flex min-w-0 grow items-center">
            {/*
              这一轮当时是哪一档（三个模式，作者 10-26；单子 order-fe-ai-modes 第 4 条）：同这一行一样大、一样淡，不上色。全自动模式那几轮照旧
              「AI 自动 · 第 N 步」（气泡上那一行），不另标；旧轮（`null`）什么都不标。
            */}
            {modeTag !== null && (
              <span className="shrink-0 whitespace-pre">
                {" · "}
                <span data-round-mode={modeTag.mode}>{modeTag.text}</span>
              </span>
            )}
            {modelText !== null && <ModelTag text={modelText} />}
          </span>
        )}
      </div>
      <UserBubble text={round.question} quote={round.quote ?? null} onQuote={onQuote} auto={auto} mentions={round.mentions ?? NO_MENTIONS} links={mentionLinks} />
      <Sources
        sources={sources}
        onPick={(toolId) => {
          if (!hasProcess) return;
          setProposalRequest(null);
          setTab("process");
          setFocusedTool(toolId);
        }}
      />
      {/*
        ~~右上角是这一轮用的模型，和页签同一行、靠右~~（作者 2026-10-15）——作者 10-16 挪到抬头那一行右边（见上）。
      */}
      {hasProcess && (
        <div className="mt-3 flex items-end border-b border-(color:--c-efe8de)">
          <RoundTabs
            tab={tab}
            steps={steps.length}
            onTab={(next) => {
              setProposalRequest(null);
              setTab(next);
            }}
          />
        </div>
      )}
      <div className="mt-2.5">
        {/*
          ~~「本轮明细」挪到了「过程」页签底部（D13）~~——作者 2026-09-15 第 2 条把那一块删了（D61）：这一轮带上的材料是
          「过程」第 1 步，每次读取读到的内容写在那一步底下。
        */}
        {showProcess ? (
          <ProcessList
            steps={steps}
            focusedToolId={focusedTool}
            nowTimeId={nowTimeId}
            lookups={lookups}
            // 卡不画（没传 `renderProposedItem`）就没有落点，那一步也就不做成能点的。
            onRevealProposal={
              renderProposedItem === undefined
                ? undefined
                : (itemId) => {
                    setTab("reply");
                    setProposalRequest((was) => ({ kind: "card", itemId, token: (was?.token ?? 0) + 1 }));
                  }
            }
          />
        ) : (
          <Reply
            round={round}
            renderProposedItem={renderProposedItem}
            grouping={grouping}
            groups={groups}
            onPickDirection={onPickDirection}
            directionMarks={directionMarks}
            renderHandoff={renderHandoff}
            failure={failure}
            onRetry={onRetry}
            view={view}
          />
        )}
      </div>
      {/*
        最下面那一行：跑完、要回来了的照那一份（库里读回来的也是）；还在跑、或者跑完了还没要回来的，画进行中那一份（作者 10-16：一直更新）。
      */}
      {/*
        这一轮交出去写过正文（`writer`，正文模型第 2 步）：分两份写，「对话」一行、「正文 · 模型名」一行（作者 10-26：要一眼看得出用了两个模型）。没交出去写过
        （`null`）照旧一行，一个字都不变。
      */}
      {/*
        右边是 AI 这一轮说的话那颗「复制」（作者 10-28：「所有的AI回答右下角……都要添加一个复制全部的icon」；单子 order-fe-copy-everywhere 第 4 条）：和用量那一行
        同一排、靠右。复制的是画出来的字（`replyCopyText`），不含提议卡、交接单、方向、过程。这一轮一句话都没说（只提了改动）、还在说、读不出来的不画。
      */}
      <div data-round-foot="" className="flex items-end gap-x-1">
        <div className="min-w-0 flex-1">
          {round.usage != null && !round.running ? (
            round.writer != null || round.persona?.usage != null ? (
              <SplitUsage chat={usageCells(round.usage)} writer={round.writer ?? null} persona={round.persona?.usage ?? null} />
            ) : (
              <UsageLine cells={usageCells(round.usage)} />
            )
          ) : round.live != null ? (
            <LiveUsageLine live={round.live} running={round.running} />
          ) : null}
        </div>
        {/*
          「设定 / 原始」（作者 11-12 加在右下角「复制」旁边，11-13 改名、改意思，单子 order-persona-3b；~~「原 / 设」~~）：按钮上的字是**现在显示的那一版**——
          显示人设回复时「设定」、显示原始回复时「原始」；提示文字说点了会怎样。和「复制」同高、字不换行、宽度跟着字走（`QUIET_TEXT_BUTTON`）。
          字后面跟一颗循环图标（`CycleIcon`，作者 11-13 补「表示这整个是clickable的」）：字和图标是同一颗按钮，点哪儿都一样；图标 `aria-hidden`，两种状态同一颗。
          改写还在流的时候也在（没勾「未改写完成前显示原文」时作者点一下就看得到正在流的原文）；改写没成那一轮没有（原回复就是正式答案，`view` 是 `null`）。
        */}
        {view !== null && (
          <button
            type="button"
            data-persona-view={view}
            aria-label={VIEW_TITLE[view]}
            title={VIEW_TITLE[view]}
            onClick={() => setManualView(view === "persona" ? "original" : "persona")}
            className={`${QUIET_TEXT_BUTTON} -mb-1.5 mt-1 text-[12px] font-medium ${replyText === null ? "-mr-1.5" : ""}`}
          >
            {VIEW_GLYPH[view]}
            <CycleIcon />
          </button>
        )}
        {replyText !== null && (
          <CopyButton text={() => replyText} label="复制 AI 的回答" className="-mb-1.5 -mr-1.5 mt-1" />
        )}
      </div>
    </article>
  );
});

/**
 * AI 回答底下那颗「复制」复制的字（单子 order-fe-copy-everywhere 第 4 条）：「回复」里 AI 说的那几段话，画出来的样子（`markdownPlainText`：标记吃掉、
 * 段落之间空一行），段与段之间也空一行；提议卡、交接单、方向那一块、「过程」都不算。一句话都没说（只提了改动）、读不出来：`null`，不画那一颗。
 */
export function replyCopyText(round: Pick<Round, "segments" | "answerUnavailable" | "persona">, showOriginal = false): string | null {
  if (round.answerUnavailable) return null;
  const persona = round.persona ?? null;
  if (showsPersonaText(persona) && !showOriginal) {
    const text = markdownPlainText(persona.text).trim();
    return text === "" ? null : text;
  }
  const said = round.segments
    .flatMap((segment) => (segment.kind === "text" ? [markdownPlainText(segment.text).trim()] : []))
    .filter((text) => text !== "");
  if (said.length === 0 && persona !== null) {
    // 本次会话里用了人设的轮次：原回复的字不在 segments 里（开着人设时没以 TEXT_MESSAGE 推过来），在后端给的 originalText 里。
    const original = markdownPlainText(personaOriginalText(persona)).trim();
    return original === "" ? null : original;
  }
  return said.length === 0 ? null : said.join("\n\n");
}

/**
 * 抬头那一行右边那一格：这一轮用的模型（`modelLabel`）。小一号、淡色；名字长（「选的 X · 实际 Y · 选 xhigh · 实发 high」）就折行、靠右，不截——
 * 退档那半句截掉了作者就又看不出来了。**一个词也要能断**（`overflow-wrap: anywhere`）：模型名常是一长串不带空格的
 * （`function::scripted_response`、`claude-opus-4-8-20260101`），不断就把协作栏撑出横向滚动条（门槛 @ b94e8ac 侧栏 260 宽时红过）。
 */
function ModelTag({ text }: { text: string }) {
  /*
    永远一行（作者 10-27：「模型名 gemini-4-argon 会挤压到极大的高度」）：~~`[overflow-wrap:anywhere]`，一个词也能断~~（10-15 `cb9e8ad`，那时怕一长串
    不带空格的名字撑出气泡）——旁边那一段一不让，它就只剩一个字宽、一个字一行。现在不折：放不下由抬头整段挪到第二行，第二行也放不下就截、省略号，
    指上去看全名。靠右（`ml-auto`），左边留 12px 不贴着前面那一段。
  */
  return (
    <span
      data-round-model=""
      title={text}
      className="ml-auto min-w-0 overflow-hidden text-ellipsis whitespace-nowrap pl-3 text-right text-[11px] leading-4 text-(color:--c-978c82)"
    >
      {text}
    </span>
  );
}

/**
 * 最下面那一行（作者 2026-10-15：「气泡最下侧显示使用的↑ ↓ token 数量、缓存、耗时、TPS等信息」）：↑ 输入 · ↓ 输出 · 缓存（读 / 写）· 耗时 ·
 * TPS。不知道的格子不画（`usageCells`）；指上去看全数、首字。这一轮还在跑时不画（数还没定）；老轮次是后端从存档推的 token（作者 10-16），
 * 没有耗时、TPS 那两格；推不出来就没有这一行。
 */
function UsageLine({
  cells,
  live = false,
  who = null,
}: {
  cells: readonly UsageCell[];
  live?: boolean;
  /** 分几份写时打头那几个字（`SplitUsage`）：「对话」/「正文 · 模型名」/「人设回复」。不给就没有（没交接、没用人设的那一轮，和改之前一模一样）。 */
  who?: { readonly key: "chat" | "writer" | "persona"; readonly text: string; readonly title?: string } | null;
}) {
  return (
    <p
      data-round-usage={who === null || who.key === "chat" ? "" : undefined}
      data-round-writer-usage={who?.key === "writer" ? "" : undefined}
      data-round-persona-usage={who?.key === "persona" ? "" : undefined}
      data-round-usage-live={live ? "" : undefined}
      className={`${who?.key === "writer" ? "mt-0.5" : "mt-2"} flex flex-wrap gap-x-1.5 text-[11px] leading-4 text-(color:--c-978c82) tabular-nums`}
    >
      {who !== null && (
        <span data-usage-who={who.key} title={who.title} className="text-(color:--c-8d8277)">
          {who.text}
        </span>
      )}
      {cells.map((cell, index) => (
        <span key={cell.key} className="flex gap-x-1.5">
          {(index > 0 || who !== null) && <span aria-hidden>·</span>}
          <span data-usage-cell={cell.key} title={cell.title}>
            {cell.text}
          </span>
        </span>
      ))}
    </p>
  );
}

/**
 * 这一轮交出去写过正文时最下面那两行（正文模型第 2 步，单子第 4 条：「写明这一轮用了两个模型、各用了多少（对话 ↑ ↓ 缓存 / 正文 ↑ ↓ 缓存）」）：上一行「对话 ·
 * ↑ · ↓ · 缓存 · 耗时 · TPS」，下一行「正文 · 模型名 · ↑ · ↓ · 缓存 · 耗时」（交了不止一次再写「交了 N 次」）。**分开写，不加在一起**：对话那一份照旧只算
 * 对话模型自己的（be 单子第 4 条）。没选正文模型时下一行写「正文（用对话模型）」，同一个模型用了两回也照样分两份（作者 10-26 改）。
 */
function SplitUsage({ chat, writer, persona = null }: { chat: readonly UsageCell[]; writer: RoundWriter | null; persona?: PersonaUsage | null }) {
  return (
    <div data-round-usage-split="">
      <UsageLine cells={chat} who={{ key: "chat", text: CHAT_SHARE_LABEL }} />
      {writer !== null && <UsageLine cells={writerCells(writer)} who={{ key: "writer", text: writerLabel(writer), title: writerTitle(writer) }} />}
      {/* AI 人设改写那一次（单子 order-fe-persona，合同 `stored.usage`）：单记的一份，和对话那一份分开、不加在一起。 */}
      {persona !== null && (
        <UsageLine cells={personaUsageCells(persona)} who={{ key: "persona", text: PERSONA_USAGE_LABEL, title: persona.model ?? undefined }} />
      )}
    </div>
  );
}

/** 人设改写那一份照对话那一行的格子画（↑ · ↓ · 缓存 · 耗时）；没有首字、TPS。 */
function personaUsageCells(usage: PersonaUsage): UsageCell[] {
  return usageCells({
    requests: 1,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    elapsedMs: usage.elapsedMs,
    firstTokenMs: null,
    tps: null,
  });
}

/**
 * 进行中那一行（作者 10-16：「加载的时候……能不能一直更新呢」）：后端在流里插的最新那一份（`RoundLive`），耗时每秒往前走一次（收到那一份之后
 * 又过了多久，`liveUsageAt`）；↓ 里有按字估的那一截就在 ↓ 和 TPS 前面写「约」。停掉、出错（不在跑了）就定在那一刻，耗时不再走；
 * 要回来那一份之后换成它（上面那一支）。
 */
function LiveUsageLine({ live, running }: { live: RoundLive; running: boolean }) {
  // 收到这一份的那一刻（本机钟）；新来一份就从它重新起算。
  const [arrived, setArrived] = useState(() => ({ seq: live.seq, at: Date.now() }));
  const [now, setNow] = useState(() => Date.now());
  if (arrived.seq !== live.seq) setArrived({ seq: live.seq, at: Date.now() });
  useEffect(() => {
    if (!running) {
      setNow(Date.now());
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const chat = usageCells(liveUsageAt(live.usage, now - arrived.at), { estimated: live.usage.outputEstimated });
  if (live.writer === null) return <UsageLine cells={chat} live />;
  /*
    交出去写正文那一份（正文模型第 2 步，单子第 3 条）：**和对话那一份分开**，不并进 ↑ ↓。在写时「正文 · 模型名 · 在写 · 已写 N 字 · ↓ 约 …」，写完了是「写完 · N 字」，
    要回来那一份之后换成上面分两份那一支。
  */
  return (
    <div data-round-usage-split="">
      <UsageLine cells={chat} live who={{ key: "chat", text: CHAT_SHARE_LABEL }} />
      <LiveWriterLine writer={live.writer} />
    </div>
  );
}

/** 进行中那一份里正文那一行。不带 `data-round-usage-live`：那个记号认的是对话那一行（`round-usage.spec.ts` 照它读 ↑ ↓），正文这一行另认 `data-round-writer-live`。 */
function LiveWriterLine({ writer }: { writer: LiveWriter }) {
  return (
    <div data-round-writer-live={writer.writing ? "writing" : "done"}>
      <UsageLine cells={liveWriterCells(writer)} who={{ key: "writer", text: writerLabel(writer), title: writerTitle(writer) }} />
    </div>
  );
}

/**
 * 卡 / 行右上角那颗删除 ×（这一轮、目录里那一条对话，作者 10-07：「删除x在右上角，hover可见」）。平时 `opacity-0`，指到那一张卡 / 那一行
 * （`group-hover`）、键盘落到那一张卡里任何一处（`group-focus-within`，Tab 到那一行时 × 也出现）、或者键盘落到它自己身上时才实。
 * 两处一个样子，写一份。
 */
export const DELETE_X_CLASS =
  "absolute right-1.5 top-1.5 z-10 grid h-6 w-6 place-items-center rounded-md text-[15px] leading-none text-(color:--c-978c82) opacity-0 transition hover:bg-(color:--c-f2e0da) hover:text-(color:--c-a66060) focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100";

// ---------------------------------------------------------------------------
// 作者的话
// ---------------------------------------------------------------------------

/**
 * 作者那句话。上面可以有一条引用块（作者 10-11）：左边一道竖线 +「卡片：星见 巡」/「方向：……」，淡一档、一行截断（照对话里 markdown
 * 引用的样子，`markdown.tsx` 的 `blockquote`），下面才是作者写的那句——不写字的继续抽卡，就是那句默认的话。
 *
 * 引用块点得动（`onQuote`）时是一颗按钮，点了跳回上文那一处；指向的东西已经不在了就只是一行字，点不动。
 */
function UserBubble({
  text,
  quote,
  onQuote,
  auto,
  mentions,
  links,
}: {
  text: string;
  quote: RoundQuote | null;
  onQuote: (() => void) | undefined;
  /** 自动模式替作者发的这一句（见 `CollabRoundProps.auto`）。`null` = 作者自己说的。 */
  auto: { readonly step: number; readonly line: string | null } | null;
  /** 这句话里 @ 点名的几样（`Round.mentions`）：那几截画成带图标的链接。 */
  mentions: readonly RoundMention[];
  links: MentionLinks | undefined;
}) {
  if (auto !== null) {
    /*
      「AI 自动」的气泡（作者 10-21）：和作者自己的那种分得开——底色、字色走 `index.css` 里自动模式那几个色（`--color-auto-*`），抬头一行
      「AI 自动 · 第 N 步」，底下一行那一步替身拍了什么。位置、圆角同作者的气泡：它说的仍是「作者这一侧」的话，只是替作者说的。
    */
    return (
      <div className="mt-1.5 flex flex-col items-end">
        <div
          data-auto-bubble={auto.step}
          className="min-w-0 max-w-[88%] rounded-2xl rounded-br-md border border-auto-edge bg-auto-bubble px-3 py-2 text-[13px] leading-5 text-auto-ink"
        >
          <div data-auto-head="" className="mb-0.5 text-[11px] font-medium leading-4 text-auto-mark">
            {autoBubbleHead(auto.step)}
          </div>
          {quote !== null && <QuoteLine quote={quote} onQuote={onQuote} />}
          <div className="whitespace-pre-wrap break-words">
            <MentionText text={text} mentions={mentions} links={links} />
          </div>
          {auto.line !== null && (
            <div data-auto-tally="" className="mt-1 border-t border-auto-edge pt-1 text-[12px] leading-5 text-auto-mark">
              {auto.line}
            </div>
          )}
        </div>
        <BubbleCopy text={text} />
      </div>
    );
  }
  return (
    <div className="mt-1.5 flex flex-col items-end">
      <div data-user-bubble="" className="min-w-0 max-w-[88%] rounded-2xl rounded-br-md bg-(color:--c-ebe2d4) px-3 py-2 text-[13px] leading-5 text-(color:--c-3a332d)">
        {quote !== null && <QuoteLine quote={quote} onQuote={onQuote} />}
        <div className="whitespace-pre-wrap break-words">
          <MentionText text={text} mentions={mentions} links={links} />
        </div>
      </div>
      <BubbleCopy text={text} />
    </div>
  );
}

const NO_MENTIONS: readonly RoundMention[] = [];

/**
 * 作者那句话，@ 点名的那几截画成链接（作者 11-21：「协作原位置也要有文本对应，是链接形式的。最好链接前面还有个条目对应分类的icon」，单子 order-mention-link）：
 * 分类图标（`cardGlyph`，同浮窗卡顶栏、浮窗侧栏搜索结果那一套）+ 名字，**不画「@」**；链接色、下划线同输入框里那一份。复制那颗照旧复制原字（含「@名字」）。
 * 对不上的那一截当普通字（`mentionSegments`）。没有链接就是原字。
 */
function MentionText({ text, mentions, links }: { text: string; mentions: readonly RoundMention[]; links: MentionLinks | undefined }) {
  if (mentions.length === 0) return <>{text}</>;
  return (
    <>
      {mentionSegments(text, mentions).map((segment, index) =>
        segment.kind === "text" ? (
          <Fragment key={index}>{segment.text}</Fragment>
        ) : (
          <MentionLink key={index} mention={segment.mention} links={links} />
        ),
      )}
    </>
  );
}

/** 一个链接。指的东西不在了（删了）：灰字、点不动，悬停说「已经不在了」（同引用块指的东西不在了那一种）。 */
function MentionLink({ mention, links }: { mention: RoundMention; links: MentionLinks | undefined }) {
  const gone = links === undefined || links.gone(mention);
  const mark = `${mention.kind}:${mention.targetId}`;
  const body = (
    <>
      <Glyph name={cardGlyph(mention.kind)} className="mr-px align-[-1px] text-[11px]" />
      {mention.label}
    </>
  );
  if (gone) {
    return (
      <span data-mention-link={mark} data-mention-gone="" title={`「${mention.label}」已经不在了`} className="text-(color:--c-b3a89c)">
        {body}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-mention-link={mark}
      title={`打开「${mention.label}」`}
      onClick={() => links.open(mention)}
      className="inline cursor-pointer text-left text-(color:--c-8b5716) underline decoration-(color:--c-cdbfac) underline-offset-[3px] hover:text-(color:--c-9a5a00) hover:decoration-current"
    >
      {body}
    </button>
  );
}

/**
 * 气泡右下角那颗「复制」（作者 10-28：「所有的用户气泡右下角……都要添加一个复制全部的icon」；单子 order-fe-copy-everywhere 第 3 条）：气泡外侧、下方靠右。
 * 复制作者那句话（`round.question` 原样），不含上面那条引用块。往上、往右各收一点，不把这一轮撑高太多。
 */
function BubbleCopy({ text }: { text: string }) {
  return <CopyButton text={() => text} label="复制这句话" className="-mb-1 -mr-1 mt-0.5" />;
}

const QUOTE_LINE_CLASS =
  "mb-1 block w-full truncate border-l-2 border-(color:--c-cdbfac) pl-2 text-left text-[12px] leading-5 text-(color:--c-8b8177)";

function QuoteLine({ quote, onQuote }: { quote: RoundQuote; onQuote: (() => void) | undefined }) {
  const line = quoteText(quote);
  if (onQuote === undefined) {
    return (
      <div data-round-quote="" data-quote-kind={quote.kind} title={line} className={QUOTE_LINE_CLASS}>
        {line}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-round-quote=""
      data-quote-kind={quote.kind}
      title={`${line}（回到上文那一处）`}
      onClick={onQuote}
      className={`${QUOTE_LINE_CLASS} transition hover:border-(color:--c-b5a48e) hover:text-(color:--c-5a5149)`}
    >
      {line}
    </button>
  );
}

// ---------------------------------------------------------------------------
// 参考了
// ---------------------------------------------------------------------------

/** 标签一排先露几个，其余收成「+N」。 */
const SOURCES_SHOWN = 4;

/**
 * 「参考了」那一排。~~「根据：」一列~~——D11 换了名字和长相，口径不变：没读到的那次不算、提议不算、同一样
 * 东西读两遍只算一次（`basisSources`）。**缺省就看得见**，不是点开才有的：一句「这一章和前面对不上」要作者
 * 再点一下才知道照着哪几段说的，那句话在被点开之前就只是个断言（作者 2026-09-11）。
 *
 * **一行都没有就整排不出**，不画一个空的「参考了」：空抬头是在说「这一轮有出处，只是没列出来」，而事实是这一轮
 * 什么都没读到。
 */
function Sources({
  sources,
  onPick,
}: {
  sources: readonly BasisSource[];
  onPick: (toolId: string) => void;
}) {
  const [all, setAll] = useState(false);
  if (sources.length === 0) return null;
  const shown = all ? sources : sources.slice(0, SOURCES_SHOWN);
  const hidden = sources.length - shown.length;
  return (
    <div className="mt-2.5">
      <div className="mb-1 text-[11px] text-(color:--c-a79b8d)">参考了</div>
      <div className="flex flex-wrap gap-1">
        {shown.map((source) => (
          <button
            // `key` 用行本身：`basisSources` 已经按行去过重。
            key={source.line}
            type="button"
            onClick={() => onPick(source.toolId)}
            title="看这一步"
            className="flex max-w-full items-baseline gap-1 rounded-md border border-(color:--c-e8dfd3) bg-(color:--c-faf7f2) px-1.5 py-0.5 text-left text-[11px] leading-4 text-(color:--c-5c554e) transition hover:border-(color:--c-d6c3a6) hover:bg-(color:--c-fbf3e6)"
          >
            <span className="min-w-0 truncate">{source.main}</span>
            {source.kind !== null && <span className="shrink-0 text-(color:--c-b3a89c)">{source.kind}</span>}
          </button>
        ))}
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setAll(true)}
            className="rounded-md px-1.5 py-0.5 text-[11px] text-(color:--c-a0958a) hover:text-(color:--c-75695f)"
          >
            +{hidden}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 页签
// ---------------------------------------------------------------------------

function RoundTabs({
  tab,
  steps,
  onTab,
}: {
  tab: RoundTab;
  steps: number;
  onTab: (tab: RoundTab) => void;
}) {
  return (
    // ~~`mt-3 border-b`~~：那一道底线挪到外面那一行（右边还摆着模型名，`CollabRound`），页签照旧压在线上（`-mb-px`）。
    <div role="tablist" className="flex shrink-0 gap-4 text-[12px]">
      <TabButton active={tab === "reply"} onClick={() => onTab("reply")}>
        回复
      </TabButton>
      <TabButton active={tab === "process"} onClick={() => onTab("process")}>
        {`过程 · ${steps} 步`}
      </TabButton>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`-mb-px border-b-2 pb-1.5 transition ${
        active
          ? "border-(color:--c-8b5716) font-medium text-(color:--c-3f4844)"
          : "border-transparent text-(color:--c-978c82) hover:text-(color:--c-75695f)"
      }`}
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// 回复：正文 + 嵌在里面的提议卡 + 失败
// ---------------------------------------------------------------------------

/**
 * 「回复」页签：`text` 段按原序画成 markdown；工具段若记下了一条提议，就在它出现的那个位置画那张卡。思考和
 * 读工具不在这里（它们在「过程」里）。
 *
 * **按 `segments` 原序**，不在这里排序：`RunAggregator` 已经按事件到达序排好，原序就是发生序。
 */
function Reply({
  round,
  renderProposedItem,
  grouping,
  groups,
  onPickDirection,
  directionMarks,
  renderHandoff,
  failure,
  onRetry,
  view,
}: {
  round: Round;
  renderProposedItem: RenderProposedItem | undefined;
  /** 合成那一层的参数；不合（没传 `proposalGrouping` 或不画卡）是 `null`。 */
  grouping: ProposalGrouping | null;
  /** 合成哪几行。`CollabRound` 那一层算好递下来（它还要拿同一份去数卡片的先后，见 `cardOrderOf`）。 */
  groups: ReturnType<typeof groupProposals>;
  onPickDirection: PickDirection | undefined;
  directionMarks: ReadonlyMap<string, DirectionMark> | undefined;
  renderHandoff: RenderHandoff | undefined;
  failure: ChatFailure | null;
  onRetry: (() => void) | undefined;
  /** 智能体人设此刻画哪一版（`personaView`，状态在 `CollabRound`，「复制」读同一份）；`null` = 没有可切的，照原样画。 */
  view: PersonaView | null;
}) {
  /*
    AI 人设（单子 order-fe-persona）：改写成了 / 还在流，「回复」那一栏画改写后的字，原回复里的文字段不画（提议卡、方向、交接单照原位置画）；
    作者按「查看原回复」切回原样（文字段和卡交错，同没用人设）。退回原回复的两种画原样、底下说一句。没用人设（`round.persona` 空）这一段什么都不多。

    本次会话里用了人设的轮次，原回复的字不在 `segments` 里（开着人设时主请求的回复字没以 TEXT_MESSAGE 推过来）：画原回复时用后端给的 originalText
    摆一段（`personaOriginalText`），卡照旧在下面原来的先后。读回来的轮次 `segments` 里就是原回复，照原样交错画。
  */
  const persona: RoundPersona | null = round.persona ?? null;
  const personaShown = view === "persona" && showsPersonaText(persona);
  /** 这一轮真记下了提议没有（底下那句兜底看它）。 */
  const proposedAny = round.segments.some((segment) => segment.kind === "tool" && segment.tool.proposedItemId !== null);
  const personaNote = personaFallbackNote(persona);
  const segmentsSay = round.segments.some((segment) => segment.kind === "text" && segment.text.trim() !== "");
  const originalBlock = persona !== null && !personaShown && !segmentsSay ? personaOriginalText(persona) : "";
  /*
    原始回复那一版（按钮「原始」）的字用次一级的颜色（作者 11-12：原文那一版要比人设那一版稍暗、偏灰，看得出不是该显示的那一份回答）：协作栏里现成那一档灰
    （同「这一轮只提了改动」那一句）。改写没成那一轮（`view` 是 `null`）原回复就是正式答案，照正常颜色。这个应用没有深色主题。
  */
  const replyInk = view === "original" ? "text-(color:--c-8b8177)" : "text-(color:--c-3f3934)";
  return (
    <div>
      {/* 自动重试过的那几次（作者 11-11「重试的话，上一次也提示」）：这一轮的回答之前发生的，摆在最上面。 */}
      <AutoRetryLines retries={round.autoRetries ?? []} running={round.running} failed={failure !== null || round.failed === true} />
      {/*
        读不出来的那一轮**必须明说**。服务端此时给的回答是空串，直接画出来就是一片空白——而空白在作者眼里等于
        「agent 那一轮什么都没说」，与「他说了，但这一版读不出来」意思完全相反。
      */}
      {round.answerUnavailable && (
        <p className="rounded-lg bg-(color:--c-f7f4ef) px-2 py-1.5 text-[13px] leading-5 text-(color:--c-8b5716)">
          这一轮的回答读不出来 —— 记录是更新的版本写下的。这一轮带上的材料与工具调用仍在「过程」里。
        </p>
      )}
      {/*
        **这一轮一句人话都没有的时候，别画成一片空白。**

        作者 2026-09-20：「回复点开现在怎么没有正文，只有 proposal 了？」——去他那本书的
        记录里捞出来了（只读）：那一轮 `messages_json` 是 `[]`，而 `tool_call` 有 42 条
        （28 次 `propose_card`、7 次 `propose_material`、2 次 `propose_plan_node`）。
        也就是**模型那一轮只调了工具，没有留下任何正文**，前端于是没有 `text` 段可画。

        这一句是兜底，不是修：真正要改的是提示词那一侧（提完议之后得说一句人话），
        那件事不在前端。**和「正文没画出来」是两件事**，所以判据也分成两条——
        混成一条的话，哪天正文真的画丢了，这句兜底会把它盖过去，屏幕上看着「有话说」。

        `answerUnavailable` 那一支说的是另一件事（记录是更新的 schema 写的，这一版解不动），
        它自己有一句话，在上面。
      */}
      {/*
        **问的是「有没有一段真的写着字」，不是「有没有一段 text」**（CONTROL 2026-09-20
        核出来的一处洞，`9cc6109` 那一版只问了后者）。

        `rounds.ts` 的 `segmentsOf` 对空文本段是**照收不滤**的（`segments.push({kind:
        "text", text: part.text})`），所以一个 `text: ""` 的段会同时做成两件事：兜底那一句
        因为「有 text 段」而不出现，下面那一圈又把它画成 `<Markdown text="" />`——什么都
        画不出来。两下一凑，屏幕还是作者抱怨的那一片空白，而且这一次连那句解释都没有。

        判据放在这里、不去 `segmentsOf` 里滤空：那一层说的是「模型那一轮吐了哪几段」，
        空段也是它吐的一段（是**实**，不是噪声，别的读者可能要数它）。这一层问的是另一
        件事——「作者眼前有没有一句人话」。
      */}
      {/*
        **还要真有工具段**（EXP-BATCH3 单 13 · U7）：~~一句人话都没有就说「只提了改动」~~——流还没开始就按了停止的那一轮一段都没有，说它「只提了改动」是假话
        （它只是「已停止」，底下那一句）。
      */}
      {personaShown && (
        <div data-persona-reply="" className="mt-1 text-[13px] leading-6 text-(color:--c-3f3934)">
          {persona.status === "pending" && persona.text === "" ? (
            <p data-persona-pending="" className="text-(color:--c-978c82)">
              {PERSONA_PENDING}
            </p>
          ) : (
            <Markdown text={persona.text} />
          )}
        </div>
      )}
      {originalBlock !== "" && (
        <div data-persona-original="" className={`mt-1 text-[13px] leading-6 ${replyInk}`}>
          <Markdown text={originalBlock} />
        </div>
      )}
      {/*
        一句人话都没有的那一轮底下那一句兜底（WRAPUP 修 1，CONTROL 12-23 第二次试跑）：**真记下了提议**（有一段带 `proposedItemId`）才说「只提了改动」；
        只读了几样、一条都没提，说「没有说明」——~~有工具段就说「只提了改动」~~：读完就断了线的那一轮一条改动都没有，底下又是「请求失败」，两句打架。
        失败了（这一次的 `failure`、读回来的 `failed`）又没提议：什么都不说，只留底下那块「请求失败」。
      */}
      {!personaShown &&
        originalBlock === "" &&
        !round.answerUnavailable &&
        round.segments.some((segment) => segment.kind === "tool") &&
        !round.segments.some(
          (segment) => segment.kind === "text" && segment.text.trim() !== "",
        ) &&
        (proposedAny || (failure === null && round.failed !== true)) && (
          <p
            data-reply-silent=""
            className="mt-1 rounded-lg bg-(color:--c-f7f4ef) px-2 py-1.5 text-[13px] leading-5 text-(color:--c-8b8177)"
          >
            {proposedAny ? "这一轮只提了改动，没有说明。" : "这一轮没有说明。"}
          </p>
        )}
      {round.segments.map((segment, index) =>
        segment.kind === "text" ? (
          // 位置本身就是唯一的，`key` 用下标。画着人设回复时原回复的文字段不画。
          personaShown ? null : (
            <div key={index} data-reply-text={view === "original" ? "original" : undefined} className={`mt-1 text-[13px] leading-6 ${replyInk}`}>
              <Markdown text={segment.text} />
            </div>
          )
        ) : segment.kind === "tool" && segment.tool.name === OFFER_DIRECTIONS ? (
          /*
            「先给方向，再写全文」（T8）。**挂在它被调用的那个位置**，和提议卡同一个
            道理：作者读到那一句「这几个方向你挑一个」时，选项就在下面。

            这一支排在提议卡前面：方向那一次调用不往清单里记东西（`proposedItemId` 是
            `null`），所以两支不会互相抢，写在前面只是让「它不是提议」这件事在代码上
            也是一眼可见的。
          */
          <Directions
            key={segment.tool.id}
            args={segment.tool.args}
            callId={segment.tool.callId ?? null}
            mark={segment.tool.callId == null ? undefined : directionMarks?.get(segment.tool.callId)}
            onPick={onPickDirection}
          />
        ) : segment.kind === "tool" && segment.tool.name === DRAFT_HANDOFF && segment.tool.handoffId != null && renderHandoff !== undefined ? (
          /*
            交接单卡（作者 10-26 再改）：挂在 AI 写这张交接单的位置，同「方向」那一块——作者读到「交接单写好了，你看一眼」时卡就在下面。它不往清单里记东西
            （`proposedItemId` 是 `null`），不和提议卡抢。
          */
          <div key={segment.tool.id} data-handoff-slot={segment.tool.handoffId}>
            {renderHandoff(segment.tool.handoffId, round.id, segment.tool.id)}
          </div>
        ) : segment.kind === "tool" &&
          segment.tool.proposedItemId !== null &&
          renderProposedItem !== undefined ? (
          groups.folded.has(segment.tool.proposedItemId) ? null : groups.runs.has(
              segment.tool.proposedItemId,
            ) && grouping !== null ? (
            /*
              同一处连着改的那几条合成的一行，同下面同类那一行一个摆法：挂在第一条的位置上，后面几条不留位置。展开里每一步
              是同一张卡，只多告诉它「你在这一串里」（`RenderProposedItem`）。
            */
            <FoldedRow
              key={segment.tool.id}
              itemIds={groups.runs.get(segment.tool.proposedItemId) as readonly string[]}
              kind="sameSpot"
              renderSummary={(headerOnly) =>
                grouping.sameSpot.renderSummary(
                  groups.runs.get(segment.tool.proposedItemId as string) as readonly string[],
                  headerOnly,
                )
              }
              activeItemId={grouping.activeItemId}
              renderProposedItem={renderProposedItem}
            />
          ) : groups.rows.has(segment.tool.proposedItemId) && grouping !== null ? (
            /*
              同一轮同一类的几条合成的那一行，挂在这一类第一条的位置上；后面那几条的位置上什么都不留
              （`folded`），**连那几次调用本身也不另留一排**——合了卡还剩一串工具调用，等于没合。
            */
            <FoldedRow
              key={segment.tool.id}
              itemIds={(groups.rows.get(segment.tool.proposedItemId) as ProposalGroup).itemIds}
              kind={{ category: (groups.rows.get(segment.tool.proposedItemId) as ProposalGroup).category }}
              renderSummary={(headerOnly) =>
                grouping.renderSummary(
                  (groups.rows.get(segment.tool.proposedItemId as string) as ProposalGroup).itemIds,
                  headerOnly,
                )
              }
              activeItemId={grouping.activeItemId}
              renderProposedItem={renderProposedItem}
            />
          ) : (
            <ProposedCard
              key={segment.tool.id}
              itemId={segment.tool.proposedItemId}
              renderProposedItem={renderProposedItem}
            />
          )
        ) : null,
      )}
      {/* 人设回复退回原回复的两种（改写没生成出来、改动了引用的原文）：原回复照样画在上面，这一句说为什么。 */}
      {personaNote !== null && (
        <p data-persona-note="" className="mt-1 text-[12px] leading-5 text-(color:--c-978c82)">
          {personaNote}
        </p>
      )}
      {/* ~~改写成了：小字按钮「查看原回复 / 查看人设回复」在改写后的字和原回复之间来回切~~——作者 11-12 换成气泡右下角那一颗（11-13 起叫「设定 / 原始」，`CollabRound` 底下那一行）。 */}
      {/* 人设改写还在流：主请求已经跑完，「正在生成回复…」那一句在上面，不再说「正在读作品…」。 */}
      {round.running && persona?.status !== "pending" && <p className="mt-1 text-[12px] leading-5 text-(color:--c-978c82)">正在读作品…</p>}
      {/*
        作者点了「停止回复」停下的这一轮（作者 2026-10-15）：说到一半的那段话照旧摆在上面，底下一句「已停止」——不写的话，一段没说完的话看着
        像 AI 自己就说到这儿。已经记进清单的提议照旧在、照旧能应用。
      */}
      {round.stopped === true && !round.running && (
        <p data-round-stopped="" className="mt-1 text-[12px] leading-5 text-(color:--c-978c82)">
          已停止
        </p>
      )}
      {failure !== null && <FailedReply failure={failure} onRetry={onRetry} />}
    </div>
  );
}

/**
 * 这一轮里自动重试过的那几次（`autoRetry.ts`，合同 `contracts/auto-retry.json`）：
 * - 重试之后还没流来东西、这一轮还在跑：「请求失败（服务商暂时不可用），正在自动重试…」（一行稍醒目的字）；
 * - 重试之后流来了东西（成了）：小字「第一次请求失败（…），已自动重试」，一直留着；
 * - 重试之后什么都没来、这一轮又失败了：不画——失败的那一句前面已经带了「已自动重试 1 次。」（`errors.ts`），再说一遍是重复。
 * - 那一条来晚了（排在字后面）、这一轮没失败就说完了：照重试成了画小字。**留着**（CONTROL 11-11 让 fe 定）：
 *   - 来晚是 c1 时后端的毛病（`RunContext.emit` 在模型请求之后才送出），be RETRY2 38c66be 修在源头：提示走旁路，等之前就推到客户端。
 *   - 这一支说的话照样是真的：这一轮说完了、没失败，那次重试就是成了。
 *   - 它盖不住将来退回：退回时等的那几秒里没有「正在自动重试…」，e2e `auto-retry.spec.ts` 第一条在等的那一段里就要看到那一行，照样红（c1 就是这样红的）。它只管
 *     说完以后那一行小字还在不在。
 * 悬停给后端那一整句（`contracts/run-errors.json`）。
 */
function AutoRetryLines({ retries, running, failed }: { retries: readonly RoundAutoRetry[]; running: boolean; failed: boolean }) {
  if (retries.length === 0) return null;
  return (
    <>
      {retries.map((one, index) => {
        if (one.answered || (!running && !failed)) {
          return (
            <p key={index} data-auto-retry="done" title={one.retry.message} className="mb-1 text-[11px] leading-4 text-(color:--c-b3a89c)">
              {autoRetriedLine(one.retry)}
            </p>
          );
        }
        if (!running) return null;
        return (
          <p key={index} role="status" data-auto-retry="retrying" title={one.retry.message} className="mb-1 text-[12px] leading-5 text-(color:--c-8b5716)">
            {autoRetryingLine(one.retry)}
          </p>
        );
      })}
    </>
  );
}

const NO_GROUPS: ReturnType<typeof groupProposals> = { rows: new Map(), runs: new Map(), folded: new Set() };

/**
 * 一张提议卡在「回复」里的样子。**没合的那一张、合起来那一行展开之后的每一张，摆的都是这一个**——同一个
 * 组件、同一份 props（作者：「这个toggle展开后是现在的样子」；这件事只有两处摆的是同一个东西时才保得住）。
 *
 * 作者 2026-09-09 实测第 12 条：「当工具使用了 propose* 后，直接在下方渲染卡片」。卡挂在回复里它提出的那个
 * 位置，不点任何东西就看得见；一轮里提了几次就画几张。
 *
 * `data-proposed-item-id`：按提议 id 找这张卡的锚点（`revealProposedItem`）。`rounded-xl` 同卡本身的圆角——闪的
 * 那一圈光晕画在这一层上。
 */
function ProposedCard({
  itemId,
  sameSpot,
  renderProposedItem,
}: {
  itemId: string;
  /** 「同一处」那一行展开之后才有：这一条在哪一串里。见 `RenderProposedItem`。 */
  sameSpot?: readonly string[];
  renderProposedItem: RenderProposedItem;
}) {
  return (
    <div data-proposed-item-id={itemId} className="my-2.5 rounded-xl">
      {sameSpot === undefined ? renderProposedItem(itemId) : renderProposedItem(itemId, sameSpot)}
    </div>
  );
}

/**
 * 反向定位（主界面点 diff 回侧栏、「过程」里点那一步、两版互指……）要找的那张卡**折在某一行里**时，
 * `revealProposedItem` 朝那一行发这个事件：那一行自己展开、画出那张卡、再滚过去闪一下。
 */
const PROPOSAL_GROUP_REVEAL = "proposal-group-reveal";

/**
 * 合起来的那一行（`groupProposals`）：同一轮同一类的几条（`kind` 带类名），或者同一处连着改的那几条（`"sameSpot"`）。
 * 两种是**同一个组件**，只差折着时摆什么（`summary`，外面画）。~~和展开那颗按钮怎么说~~——作者 2026-09-23 晚两种都是同一张「合成卡」：
 * 卡面（类名 + 圈数、一条一行、状态句）由 `summary` 画，叠影和右上角那颗 chevron 在这里。
 *
 * **默认折着**：这一行就是作者要的那块屏幕——先看见「这一轮新加了哪几份参考资料」「这一处最后改成了什么」，而不是
 * 十几张卡摊在面前。
 *
 * 三种情形自己展开，否则作者找不到那张卡（CONTROL 2026-09-23 第 3 条）：
 *
 * - live 预览的光标落在这一行里的某一条（`activeItemId`）；
 * - 反向定位找的是这一行里的某一条（`PROPOSAL_GROUP_REVEAL`）；
 * - 作者自己点右上角那颗；
 * - 作者点卡面上的某一行（走 `revealProposedItem`，同第二种）。
 *
 * 不做整类一键采纳：展开里照旧逐条（第 5 条）。同一处那一行也一样——「连同它依赖的那几条一起采纳」挂在展开里那张卡上，
 * 不挂在这一行上。
 */
function FoldedRow({
  itemIds,
  kind,
  renderSummary,
  activeItemId,
  renderProposedItem,
}: {
  itemIds: readonly string[];
  kind: { category: string } | "sameSpot";
  /** 表头那一格的内容，外面画。`headerOnly` = 展开着（只要表头）。 */
  renderSummary: (headerOnly: boolean) => ReactNode;
  activeItemId: string | null;
  renderProposedItem: RenderProposedItem;
}) {
  const [open, setOpen] = useState(false);
  /**
   * 展开是为了让谁露出来：画出来之后滚过去、闪一下，然后清掉。放在 ref 里不放 state：清掉它不该再触发一次
   * 渲染——那一次渲染会把 `revealProposedItem` 挂上的「下一帧再校一次」当成上一拍的清理撤掉。
   */
  const revealing = useRef<string | null>(null);
  // 收起那一下回到这一行开头（D59）；也是反向定位在这一行里找卡的那一片。
  const { ref: shellRef, willCollapse } = useFoldAnchor<HTMLDivElement>(open);
  const count = itemIds.length;
  const members = itemIds.join(" ");
  const sameSpot = kind === "sameSpot";

  useEffect(() => {
    if (activeItemId !== null && itemIds.includes(activeItemId)) setOpen(true);
    // 只在光标换到另一条时问一次：作者自己收起来之后，光标没动就不再把它撑开。
  }, [activeItemId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const shell = shellRef.current;
    if (shell === null) return;
    const onReveal = (event: Event) => {
      const itemId = (event as CustomEvent<string>).detail;
      if (!itemIds.includes(itemId)) return;
      revealing.current = itemId;
      setOpen(true);
    };
    shell.addEventListener(PROPOSAL_GROUP_REVEAL, onReveal);
    return () => shell.removeEventListener(PROPOSAL_GROUP_REVEAL, onReveal);
  }, [members]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const itemId = revealing.current;
    if (!open || itemId === null) return;
    revealing.current = null;
    const shell = shellRef.current;
    if (shell !== null) revealProposedItem(shell, itemId);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      ref={shellRef}
      data-fold-block=""
      // 同类那一行带类名（`data-proposal-group`），同一处那一行另一个记号——两种行数的是两件事。
      data-proposal-group={sameSpot ? undefined : kind.category}
      data-proposal-same-spot={sameSpot ? "" : undefined}
      data-proposal-group-members={members}
      className="my-2.5"
    >
      {/*
        **叠影从右上角露出来**（作者 2026-09-24：「合并状态的时候右上角可加一些堆叠效果和阴影，提示这是很多张卡片的堆叠」）。
        ~~往下错开、从卡片底边露出两层卡边~~（2026-09-23 那一版）。

        - 只在折着时画：展开之后摆的是真卡片，这一格就是一张普通的外框，不再暗示一叠、也不带阴影。
        - 后面两层往右上错开：第一层右移、上移 4px，第二层 8px；一层比一层浅（底色、描边都退一档），也窄、矮一点（左边、底边往里收），
          露出来的只有右上那一角。两层都 `pointer-events-none`，排在主卡前面（主卡 `relative`、后画，压在它们上面）——右上角那颗
          chevron 和每一行照旧点得到。
        - **错开的那 8px 在这一格里面让出来**（折着时 `pt-2 pr-2`）：侧栏拖到最窄（260px）也不会被叠影撑出横向滚动条。
        - 阴影有层次：主卡最实，后面两层一层比一层淡；颜色照仓里既有的暖棕 `rgba(73,58,43,…)`。项目没有暗色模式，不另配一套。

        **展开之后是一个整体**（作者 2026-09-24：「资料新增目前视觉上和下方展开物分不清界限，无法看出是一体的，可以改为全宽。并且在
        展开时，上方综述卡片只显示卡片表头」）：这一格变成一个外框（`data-collection-frame`），表头是它顶上贴满左右的一条、底下一道
        分隔线，展开的那几张卡在同一个外框里、表头下面依次排开。~~表头是一张独立的小卡、展开的卡摆在它外面~~——作者分不出下面那几张
        是不是它的。表头只剩类名 + 圈数（同一处那一张多一句「这一处被连着改了 N 次」）和收起那颗，汇总和状态句不画（`renderSummary`
        的 `headerOnly`）。

        折着、展开**是同一个元素换样子**，不是两棵树：表头那一格（`renderSummary` 画的那个面板）在两种状态下待在树的同一个位置，
        开合不把它卸了重挂（重挂一次就是清单再读一趟）。
      */}
      <div
        data-collection-frame=""
        className={
          open
            ? "relative rounded-xl border border-(color:--c-e8e1d9) bg-(color:--c-fdfbf7)"
            : "relative pr-2 pt-2"
        }
      >
        <div className="relative">
          {!open && (
            <>
              <div
                aria-hidden="true"
                data-collection-stack="back"
                className="pointer-events-none absolute -right-2 -top-2 bottom-3 left-4 rounded-xl border border-(color:--c-eee7de) bg-(color:--c-f5f1ea) shadow-[0_1px_3px_var(--c-r73-58-43-0_05)]"
              />
              <div
                aria-hidden="true"
                data-collection-stack="front"
                className="pointer-events-none absolute -right-1 -top-1 bottom-1.5 left-2 rounded-xl border border-(color:--c-e8e1d9) bg-(color:--c-f1ece4) shadow-[0_1px_3px_var(--c-r73-58-43-0_08)]"
              />
            </>
          )}
          <div
            data-collection-card=""
            className={
              open
                ? "relative rounded-t-xl border-b border-(color:--c-e8e1d9) bg-(color:--c-faf7f1) px-4 py-3"
                : "relative rounded-xl border border-(color:--c-e8e1d9) bg-(color:--c-faf7f1) px-4 py-3 shadow-[0_1px_2px_var(--c-r73-58-43-0_08),0_4px_12px_-4px_var(--c-r73-58-43-0_16)]"
            }
          >
            {renderSummary(open)}
            {/*
              展开那颗挪到右上角，一个 chevron（作者 2026-09-23：「展开按钮改到右上角，点击可以展开」）。~~卡底下一行「展开这 N 条 / 展开这
              N 次单独修改」~~：字挪进 `aria-label`，两种行说法统一（「同一处」那一行照同一个合成卡样子）。
            */}
            <button
              type="button"
              data-collection-toggle=""
              aria-expanded={open}
              aria-label={open ? "收起" : `展开这 ${count} 条`}
              title={open ? "收起" : `展开这 ${count} 条`}
              onClick={() => {
                if (open) willCollapse();
                setOpen(!open);
              }}
              className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-md text-(color:--c-a79b8d) transition hover:bg-(color:--c-efe8de) hover:text-(color:--c-5a5149)"
            >
              <Chevron open={open} />
            </button>
          </div>
        </div>
        {open && (
          <div data-proposal-group-cards="" className="px-3">
            {itemIds.map((itemId) => (
              <ProposedCard
                key={itemId}
                itemId={itemId}
                sameSpot={sameSpot ? itemIds : undefined}
                renderProposedItem={renderProposedItem}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 这一轮没回上来（D15）：「无响应」、服务端给的那句话、能做的事，旁边一颗「重试」。只有不停用这一格的那种失败
 * 走到这里；停用的那种（没配模型、这本书那个本机没启用）照旧是对话区上方的告示，不挂在哪一轮上。
 */
function FailedReply({ failure, onRetry }: { failure: ChatFailure; onRetry: (() => void) | undefined }) {
  return (
    <div data-round-failure="" className="mt-2 rounded-xl border border-(color:--c-ecd2cc) bg-(color:--c-fbf1ee) px-3 py-2 text-[12px] leading-5">
      {/* 单 copy-pass B 段：一轮失败那一块的标题叫「请求失败」（~~无响应~~）。 */}
      <div className="font-medium text-(color:--c-9c4c4c)">{FAILED_ROUND_TITLE}</div>
      <div className="text-(color:--c-8a5a52)">{failure.message}</div>
      {failure.remedy !== null && <div className="text-(color:--c-a0958a)">{failure.remedy}</div>}
      <FailureDetail detail={failure.detail} />
      {onRetry !== undefined && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-1.5 rounded-md border border-(color:--c-e3c4bd) bg-white px-2.5 py-0.5 text-[12px] text-(color:--c-8a5a52) transition hover:bg-(color:--c-fff8f6)"
        >
          重试
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 过程
// ---------------------------------------------------------------------------

/**
 * 按发生序的步骤清单：第 1 步是这一轮带上的材料（有清单时，D61），思考一步「想了想」，工具一次一行（记号 + 人话摘要，底下
 * 一行读到的内容）。每一步标 `data-fold-block`：它里面的收起回到这一步的开头（D59）。工具那一行带 `data-step`（工具调用
 * 的 id）；「参考了」点中的那一行高亮，并标 `aria-current="step"`。
 *
 * **每一步两列**：序号一列，右边一列（`data-step-body`）里先是「记号 + 标题」那一行（`StepHead`），底下是预览 / 描述。预览
 * 挂在右边那一列本身上，不挂在标题那一格里——所以不管哪种步骤，预览的左边缘都和**记号**对齐（作者 2026-09-18：「读取的文字
 * preview 可以与想一想的文字 preview 对齐，也就是和 icon 位置对齐」）。~~工具步骤的预览缩在标题那一格、「想了想」没有记号、
 * 预览从记号那一列开始~~：两种预览差一个记号宽，作者说「有割裂感」。
 *
 * `onRevealProposal`：记入了提议的那一步点一下，跳回「回复」里那张卡。不传 = 那一步不能点。
 */
function ProcessList({
  steps,
  focusedToolId,
  nowTimeId,
  lookups,
  onRevealProposal,
}: {
  steps: readonly ProcessStep[];
  focusedToolId: string | null;
  nowTimeId: string | null;
  lookups: RoundLookups;
  onRevealProposal: ((itemId: string) => void) | undefined;
}) {
  return (
    <ol className="space-y-1 border-l border-(color:--c-e4dbd0) pb-1 pl-2">
      {steps.map((step, index) => {
        /*
          作者点名带上的技能那一步也认一个锚（`FORCED_SKILLS_STEP_ID`）：「参考了」里那几格技能指的就是它（作者 10-14），点了同别的标签一样
          切到「过程」、滚到它、高亮它。
        */
        const toolId = step.kind === "tool" ? step.tool.id : step.kind === "skills" ? FORCED_SKILLS_STEP_ID : undefined;
        const focused = toolId !== undefined && toolId === focusedToolId;
        return (
          <li
            key={index}
            data-step={toolId}
            data-step-kind={step.kind}
            data-fold-block=""
            aria-current={focused ? "step" : undefined}
            className={`flex items-start gap-2 rounded-md px-1 py-0.5 transition ${
              focused ? "bg-(color:--c-fbf1dc) ring-1 ring-(color:--c-e8cf9f)" : ""
            }`}
          >
            <span className="mt-[2px] w-4 shrink-0 text-right text-[11px] tabular-nums text-(color:--c-978c82)">
              {index + 1}
            </span>
            <div data-step-body="" className="min-w-0 flex-1 text-[12px] leading-5">
              {step.kind === "thinking" ? (
                <ThinkingStep texts={step.texts} />
              ) : step.kind === "context" ? (
                <ContextStep text={step.text} />
              ) : step.kind === "skills" ? (
                <SkillsStep skills={step.skills} />
              ) : (
                <ToolStep
                  tool={step.tool}
                  nowTimeId={nowTimeId}
                  lookups={lookups}
                  onRevealProposal={onRevealProposal}
                />
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** 思考正文收着的时候最多露几行。 */
const THINKING_LINES = 5;

/**
 * 超过 5 行就截住的一段。作者 2026-09-14：「思考内容显示 5 行。5 行内的直接不提供展开收缩选项。5 行以上的可以点击
 * 展开、再点击收缩。」作者 2026-09-15 第 2 条说每一步底下的描述「过长的描述参考想了想，一样可以折叠和展开（默认折叠）」
 * ——所以思考正文和描述共用这一个件（D61）。
 *
 * **「5 行」是屏幕上实际排出来的行数**，不是原文里的换行数：同一段在不同宽度下行数不同，有没有展开入口也跟着变。
 * 所以量的是正文排出来的高度（`scrollHeight`，收着的时候也是全文的高）对比 5 倍行高，宽度一变就重判。
 *
 * 超过 5 行：截在第 5 行，末尾一道渐隐（遮罩，不是盖一层底色——这一步有时在白卡里、有时在纸色上）；点正文本身
 * 展开 / 收回，键盘聚焦后 Enter / 空格也行；底下一个很轻的「展开 / 收起」只是提示。不超过 5 行：原样全显示，
 * 没有任何入口。收起的那一下回到这一步的开头（D59）。
 *
 * `marked`：描述那一段标 `data-step-description`，测试从屏幕上读「带上的材料」原文靠它。
 */
/**
 * 收着时最多露 `THINKING_LINES` 行，超了就截断 + 渐隐，给一颗「展开 / 收起」。
 *
 * **导出是 2026-09-20 的事**：提议卡里的长字段也要折成五行（作者：「还有卡片中内容较长的
 * field 可以只显示五行」），而那件事和这里要的是同一件——同一个行数、同一个出口、同一套
 * 「藏着的时候量到的不算」。另写一份的话，两处的「五行」迟早不是同一个五行，而那个坑
 * （见下面 `measure` 里那段注释）要再踩一次。
 */
export function FoldText({
  measureKey,
  className,
  marked = false,
  children,
}: {
  measureKey: string;
  className: string;
  marked?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [lineHeight, setLineHeight] = useState(20);
  const bodyRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body === null) return;
    const measure = () => {
      // 藏着的时候量到的不算（B8-5 真浏览器抓到的）：看目录、只读那一条时正在说的那一条是 `hidden`（display: none），
      // 量出来的高是 0，拿它判「不超过 5 行」就把截断撤了。回来那一帧全文先摊开、下一帧再截回去，浏览器的滚动锚点借着
      // 这一缩把读的位置挪走（副本上一回差 224px，正是第 1 轮「想了想」摊开与收着的高度差）。截断照离开前的样子留着。
      if (body.closest("[hidden]") !== null) return;
      const line = Number.parseFloat(getComputedStyle(body).lineHeight) || 20;
      setLineHeight(line);
      setOverflows(body.scrollHeight > line * THINKING_LINES + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [measureKey]);

  const clamped = overflows && !open;
  // 读到底点收起，这一步的顶端早在视口上方：回到它开头（D59，作者 2026-09-15 第 1 条）。
  const { ref: foldRef, willCollapse } = useFoldAnchor<HTMLDivElement>(open);
  const toggle = () => {
    if (open) willCollapse();
    setOpen(!open);
  };

  return (
    // `data-step-preview`：一步底下的那一块（思考正文或描述）。「预览挂在右边那一列本身上」那条判据按它取。
    <div ref={foldRef} data-step-preview="">
      <div
        ref={bodyRef}
        data-step-description={marked ? "" : undefined}
        role={overflows ? "button" : undefined}
        tabIndex={overflows ? 0 : undefined}
        aria-expanded={overflows ? open : undefined}
        onClick={overflows ? toggle : undefined}
        onKeyDown={
          overflows
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  toggle();
                }
              }
            : undefined
        }
        className={`break-words ${className} ${overflows ? "cursor-pointer hover:text-(color:--c-8c8176)" : ""}`}
        style={
          clamped
            ? {
                maxHeight: lineHeight * THINKING_LINES,
                overflow: "hidden",
                WebkitMaskImage: "linear-gradient(to bottom, black 62%, transparent)",
                maskImage: "linear-gradient(to bottom, black 62%, transparent)",
              }
            : undefined
        }
      >
        {children}
      </div>
      {overflows && (
        <button
          type="button"
          tabIndex={-1}
          onClick={toggle}
          className="text-[11px] text-(color:--c-978c82) hover:text-(color:--c-8c8176)"
        >
          {open ? "收起" : "展开"}
        </button>
      )}
    </div>
  );
}

/** 步骤记号的尺寸与颜色：同一列里每一种步骤都是这一份。 */
const STEP_GLYPH_CLASS = "mt-[3px] w-3.5 shrink-0 justify-center text-[12px] text-(color:--c-b08a55)";

/**
 * 一步的抬头：记号 + 标题。标题那一格让出记号的宽，底下的预览不在这里（见 `ProcessList` 头上「每一步两列」）。
 *
 * `onActivate`：这一行能点（提议那一步）。整行做成一颗按钮——记号也在按钮里，点得到的面大一点；原生按钮，Tab 到得了、
 * Enter / 空格就是点。`label` 是读屏听到的名字。
 */
function StepHead({
  glyph,
  onActivate,
  label,
  children,
}: {
  glyph: string;
  onActivate?: () => void;
  label?: string;
  children: ReactNode;
}) {
  const mark = <Glyph name={glyph} className={STEP_GLYPH_CLASS} />;
  if (onActivate === undefined) {
    return (
      <div data-step-head="" className="flex items-start gap-2">
        {mark}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    );
  }
  return (
    <button
      type="button"
      data-step-head=""
      aria-label={label}
      onClick={onActivate}
      className="group flex w-full cursor-pointer items-start gap-2 rounded-sm text-left"
    >
      {mark}
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

/**
 * 一步思考（作者 2026-09-14）：「「想了想」三个字单起一行，思考内容从下面开始。」正文 5 行截住，见 `FoldText`。
 * 抬头带一个思考气泡记号（作者 2026-09-18：「想了想可以加个 thought bubble 的 icon」），「想了想」三个字和「读取」等标题
 * 同一列；正文和别的步骤的预览同一列（和记号对齐）。
 *
 * 思考正文也走 markdown：模型在思考里列点、打粗体和在回答里一样多，那边渲染这边不渲染，同一段文字换个位置就换了
 * 个长相。
 */
function ThinkingStep({ texts }: { texts: readonly string[] }) {
  return (
    <>
      <StepHead glyph="thought">
        <div className="text-(color:--c-8c8176)">想了想</div>
      </StepHead>
      <FoldText measureKey={texts.join("\n\n")} className="text-(color:--c-978c82)">
        <div className="space-y-1">
          {texts.map((text, index) => (
            <Markdown key={index} text={text} />
          ))}
        </div>
      </FoldText>
    </>
  );
}

/**
 * 第 1 步：这一轮带上的材料（B8-2，D61）。描述就是那一轮真的送出去的清单原文（`round.contextText`），一个字不改——
 * 「作者确认的就是送出的」字面成立（`margin-panel.test.tsx`「送出去的清单和屏幕上那一段，一个字不差」读的就是这一段）。
 * ~~「带上了 N 项材料」~~：原文里一条可能占好几行，数不准，不印一个猜的数。
 */
/** 作者点名这一轮直接带上的技能：「带上技能「卷纲规划」、「审稿」」，底下一句正文是怎么到 AI 手上的。 */
function SkillsStep({ skills }: { skills: readonly ForcedSkill[] }) {
  return (
    <>
      <StepHead glyph="book">
        <div data-step-forced-skills="" className="text-(color:--c-75695f)">
          {forcedSkillsLine(skills)}
        </div>
      </StepHead>
      <p className="text-(color:--c-a0958a)">作者点名的，正文随这一轮附上</p>
    </>
  );
}

function ContextStep({ text }: { text: string }) {
  /*
    ~~「一个字不改」~~ 2026-09-20 改成「**摘掉 id 之后一个字不改**」（作者：「为什么现在
    显示的章中有乱码，这是id么，可以在上下文界面中隐藏这个」）。

    摘的只有屏幕这一份：`round.contextText` 存的、送出去的那一份**一个字没动**，id 照旧
    在每一块第一行开头——AI 调工具认 id 不认名字，拿章名去调会在重名时改错章
    （`contextList.ts` 的 `withoutIds` 头上写着为什么不能不发）。

    于是「作者确认的就是送出的」这句话的成立方式也跟着变了：不再是逐字相等，而是
    **屏幕上看到的那句人话，在送出去的那一段里仍然找得到**，只是它前面多了个 id。
    判据跟着改在 `margin-panel.test.tsx` 那一条上。
  */
  const shown = withoutIds(text);
  return (
    <>
      <StepHead glyph="filter">
        <div className="text-(color:--c-75695f)">带上了这一轮的材料</div>
      </StepHead>
      <FoldText measureKey={shown} className="whitespace-pre-wrap text-(color:--c-978c82)" marked>
        {shown}
      </FoldText>
    </>
  );
}

/**
 * 挑出自己那个记号的工具，一个名字一条。
 *
 * ~~原来这里是个 `switch`。~~ **2026-09-19 摊成一张表**，为的是判据能遍历它：`switch` 从外面
 * 读不出它认了哪几个名字，于是后端改名之后这里悄悄退回默认记号，**一条测试都不会红**
 * （T7 合并工具名时 `search_text` 就会这样丢掉 ⌕）。摊成表之后
 * `agent/tool-contract-coverage.test.ts` 那道守卫能问「这张表上的名字还在合同里吗」。
 *
 * **这是一张 opt-in 的表**：没挑记号的工具落到默认的 `note`，那是正常的，不算漏。
 */
export const GLYPH_BY_TOOL: Readonly<Record<string, string>> = {
  search_manuscript: "search",
  // 章节目录用大纲那一枚（☰，同卡首行「大纲」那个 badge）：它列的就是卷 → 章那一份纲目。
  list_chapters: "outline",
  read_chapter: "file",
  read_timeline: "clock",
  read_context_list: "filter",
  read_plan_node: "plan",
  // 正文模型那两个（作者 10-26）：写交接单用笔（✎），交给正文模型写用「AI 写」那一枚（笔加星，协作框底栏「AI 辅助」同一枚）。
  draft_handoff: "write",
  write_prose: "aiWrite",
};

/** 一次调用在步骤清单里用哪个记号。只是认得快一点，摘要仍在旁边。 */
function glyphFor(name: string): string {
  if (name.startsWith("propose_")) return "spark";
  return Object.hasOwn(GLYPH_BY_TOOL, name) ? GLYPH_BY_TOOL[name] : "note";
}

function parseToolArgs(args: string): unknown {
  try {
    return JSON.parse(args);
  } catch {
    return null;
  }
}

/**
 * 一次工具调用：人话摘要一行（`toolSummary`）。摘要认不出来时**只显示工具名**（`toolDisplayName`），不编一句通用话
 * ——编出来的比留空更糟，它看起来像知道（判据 6）。查表用的仍是**原始英文名**：`toolSummary` 认的是后端那套函数名。
 */
function ToolStep({
  tool,
  nowTimeId,
  lookups,
  onRevealProposal,
}: {
  tool: ToolTrace;
  nowTimeId: string | null;
  lookups: RoundLookups;
  onRevealProposal: ((itemId: string) => void) | undefined;
}) {
  const summary = toolSummary(
    tool.name,
    parseToolArgs(tool.args),
    lookups.lookupChapterName,
    lookups.lookupTimePointTitle,
    lookups.lookupCardLabel,
    lookups.lookupBeatTitle,
    lookups.lookupPlanNodeDescendantCount,
    nowTimeId,
    tool.proposedItem,
  );
  // 这一次读到了什么（D61，作者 2026-09-15 第 2 条）：摘要那一行底下再开一行。英文原名只留在提示里（`title`），不上屏。
  // 交给正文模型写那一步读的是参数加回包（交接单、笔记、谁写的、写了多少，`handoff.ts`），别的工具只看回包。
  // 写交接单那一步同理：读的是参数（交接单那几格）加回包里的第几版。
  const handoff = tool.name === WRITE_PROSE;
  const description = handoff
    ? handoffDescription(tool.args, tool.result, lookups.lookupChapterName, lookups.lookupPendingName)
    : tool.name === DRAFT_HANDOFF
      ? draftDescription(tool.args, tool.result, lookups.lookupChapterName, lookups.lookupPendingName)
      : stepDescription(tool.name, tool.result, lookups.lookupPendingName);
  const handoffFailed = handoff && handoffFailure(tool.result) !== null;
  const line = summary ?? toolDisplayName(tool.name);
  // 外部对话里被后台退回的那一次（MCP 第一步 1b，设计 4.3「被后台退回的调用照样一行，写退回的那句话」）：那一行照样写它想做什么，后面标「没成」，
  // 底下写后台退回的那一句（代替这一次的回包说明）。
  const refused = tool.refused ?? null;
  /*
    记入了提议的那一步点一下，跳回「回复」里那张卡（作者 2026-09-18：「提议改的部分点击可以联动回复，跳转回到回复中的提议 card」）。
    反方向（「参考了」→「过程」里那一步）早就有。
  */
  const itemId = tool.proposedItemId;
  const reveal = itemId !== null && onRevealProposal !== undefined ? () => onRevealProposal(itemId) : undefined;
  return (
    <>
      <StepHead glyph={glyphFor(tool.name)} onActivate={reveal} label={`看回复里的这条提议：${line}`}>
        <span
          title={tool.name}
          data-step-handoff={handoff ? (handoffFailed ? "failed" : "written") : undefined}
          data-step-refused={refused === null ? undefined : ""}
          className={`block break-words text-(color:--c-75695f) ${
            reveal === undefined ? "" : "underline-offset-2 transition group-hover:text-(color:--c-8b5716) group-hover:underline"
          }`}
        >
          {line}
          {tool.missed && <span className="text-(color:--c-b3a89c)"> · 没找到</span>}
          {handoffFailed && <span className="text-(color:--c-9a5a00)"> · 没写成</span>}
          {refused !== null && <span className="text-(color:--c-9a5a00)"> · 没成</span>}
          {tool.proposedItemId !== null && <span className="text-(color:--c-978c82)"> · 记入清单</span>}
        </span>
      </StepHead>
      {refused !== null ? (
        <FoldText measureKey={refused} className="whitespace-pre-wrap text-(color:--c-978c82)" marked>
          {`后台退回：${refused}`}
        </FoldText>
      ) : (
        description !== null && (
          <FoldText measureKey={description} className="whitespace-pre-wrap text-(color:--c-978c82)" marked>
            {description}
          </FoldText>
        )
      )}
    </>
  );
}

/**
 * 那一轮给出的几个方向（T8-b），后面**固定**跟一项「其他：我自己说」（作者 2026-09-28：「用户可以输入自己想要的。这个参数不需要工具
 * 调用时提供，而是自带的」）。
 *
 * ## 「其他：我自己说」
 *
 * 不来自工具参数、永远排在最后：AI 给几个方向，这里就是几个加一。点开是一个框（「想怎么改？直接写给它」），写了字才发得出去；
 * ⌘/Ctrl+Enter 发送、Esc 收起（同 `ReviseBox`）。发出去的是**作者写的那段原样**，`direction` 是 `custom`——后端据此知道他没选那几个
 * 方向、这段话就是他的要求（`DirectionPick`）。
 *
 * ## 作者点过之后是什么样（口径，CONTROL 让我定）
 *
 * **标出选中的那一个，其余仍然点得动**——「其他」和方向一样。三条理由：
 *
 * 1. **点了必须有反馈**——这是派工点名的那一条：点下去屏幕上什么都不变，作者会以为
 *    没点上，于是再点一次，那就是两轮。点方向的那一项标「已按这个方向」；「其他」那一项换成「你选了：其他——<那段话的前一截>」。
 * 2. **不禁用**：作者点错一个方向的代价，禁用之后是「只能重开一轮把话再说一遍」；而
 *    改选的代价只是再发一句话，AI 那一轮照新方向写。宁可让他改得动。选了「其他」之后照样能点方向，点了方向之后照样能开「其他」。
 * 3. **整块不收起来**：那几句话是他做判断的依据，选完就抽走，他没法回头对照。
 *
 * ~~选过（方向或其他）整块锁住；只在对话最后一轮、这一轮最后一次给的方向点得动（`directionsOpen`）~~——CONTROL 09-28 撤回：派单时
 * 把现有规矩写错了。每一轮的方向块都点得动、允许改选，是 T8-b 的设计取舍，作者这次没要求锁。
 *
 * ~~**这个选中记号只活在这次打开里**（组件自己的 state）：那一次工具调用的记录里没有「作者选了哪个」这一格（设计 §3：不写库、不加字段），
 * 所以刷新之后没有记号。~~——作者 10-11 那一单（气泡上的引用块）起，选方向发出去的那一轮存了「引用的是哪一块、选的是哪一个」
 * （`round_quote`），**刷新之后照存的标出来**（`mark`，`quote.ts` 的 `directionMarks`）。改选照旧允许，记号跟最近那一轮走。这一次打开里
 * 刚点的（组件自己的 state）先算：点下去当场有反馈，不等那一轮真发出去。
 *
 * 点下去交出去的还有一条引用（`directionsQuote`）：气泡顶上「方向：……」，点了跳回这一块（`data-directions-call`）。这一块的工具调用 id
 * 不知道（`callId` 是 `null`）就不带引用，照旧发。
 */
function Directions({
  args,
  callId,
  mark,
  onPick,
}: {
  args: string;
  /** 这一次 `offer_directions` 的工具调用 id（`ToolTrace.callId`）。 */
  callId: string | null;
  /** 存下的那几轮里，这一块最近那一次选的是哪一个。 */
  mark: DirectionMark | undefined;
  onPick: PickDirection | undefined;
}) {
  const [chosen, setPicked] = useState<DirectionMark | null>(null);
  const picked = chosen ?? mark ?? null;
  /** 「其他」那个框开着没有、里面写着什么。 */
  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState("");
  /**
   * 这几颗作者此刻点不了的时候说的那一句（`roundRunning.ts`）：自动模式在跑（作者 10-21「运行期间用户不能干预」，替身点方向走的是协作栏那一格自己的路），
   * 或者有一轮还在回答（EXP-BATCH3 单 13 · U1：~~只看自动模式~~——回答中点方向，两轮并行、停止只停新的那一个）。点得了是 `null`。
   */
  const blocked = useAskBlocked("选方向");
  const directions = directionsOf(args);
  // 认不出来（参数坏了、一条合格的都没有）就整块不画——不画半个选项，理由写在
  // `directionsOf` 上。「其他」也跟着不画：AI 没给出能选的方向，这一块就不是「挑一个」。不传 `onPick` 的那一处（历史）同样
  // 不画：摆一排点了没反应的按钮，比不摆更糟。
  if (directions.length === 0 || onPick === undefined) return null;

  const quote = callId === null ? null : directionsQuote(callId, directions);
  const empty = draft.trim() === "";
  const sendOwn = () => {
    if (empty || blocked !== null) return;
    setPicked({ kind: "custom", text: draft });
    setWriting(false);
    // 框清空：再点开「其他」是要另说一句（改选），不是把刚发过的那句再发一遍。
    setDraft("");
    // 原样：作者写的就是这一轮的消息，不裁、不包一句「按……写」。
    onPick({ kind: "custom" }, draft, quote);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法选字时的键是给输入法的（`ime.ts`）。~~只认 `isComposing`~~：Safari 那一下只剩 keyCode 229。
    if (imeComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      // 胶囊那一侧 Esc 还关着别的东西（同 `ReviseBox`），这一下只管这个框。
      event.stopPropagation();
      setWriting(false);
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      sendOwn();
    }
  };
  const ownPicked = picked?.kind === "custom" ? picked : null;

  return (
    <div data-directions="" data-directions-call={callId ?? undefined} className="my-2.5 space-y-1.5">
      <p className="text-[12px] leading-5 text-(color:--c-a0958a)">挑一个方向，我照它写全文：</p>
      {directions.map((one) => {
        const on = picked?.kind === "offered" && picked.id === one.id;
        return (
          <button
            key={one.id}
            type="button"
            data-direction={one.id}
            aria-pressed={on}
            disabled={blocked !== null}
            title={blocked ?? undefined}
            onClick={() => {
              setPicked({ kind: "offered", id: one.id });
              setWriting(false);
              onPick({ kind: "offered", id: one.id }, directionSentence(one.title), quote);
            }}
            className={`block w-full rounded-xl border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
              on
                ? "border-(color:--c-d8b775) bg-(color:--c-fdf7ec)"
                : "border-(color:--c-e8e1d9) bg-white hover:border-(color:--c-d8cfc4) hover:bg-(color:--c-faf7f1)"
            }`}
          >
            <span className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 text-[13px] font-medium text-(color:--c-3f4844)">
                {one.title}
              </span>
              {on && (
                <span className="shrink-0 rounded-full bg-(color:--c-f6ead6) px-2 py-0.5 text-[11px] text-(color:--c-8b5716)">
                  已按这个方向
                </span>
              )}
            </span>
            {one.note !== "" && (
              <span className="mt-0.5 block text-[12px] leading-5 text-(color:--c-81766d)">{one.note}</span>
            )}
          </button>
        );
      })}
      {/*
        固定的最后一项，点开 / 收起那个框。没选它时是「其他：我自己说」；选了它之后是「你选了：其他——……」，同选了方向那一项的样子——
        照样点得开，再写一句就是改选。
      */}
      <button
        type="button"
        data-direction-own=""
        aria-pressed={ownPicked !== null}
        aria-expanded={writing}
        disabled={blocked !== null}
        title={blocked ?? undefined}
        onClick={() => setWriting((open) => !open)}
        className={`block w-full rounded-xl border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
          ownPicked !== null
            ? "border-(color:--c-d8b775) bg-(color:--c-fdf7ec)"
            : "border-dashed border-(color:--c-e0d7cc) bg-white hover:border-(color:--c-d8cfc4) hover:bg-(color:--c-faf7f1)"
        }`}
      >
        <span className="block min-w-0 text-[13px] font-medium text-(color:--c-3f4844)">
          {ownPicked === null ? OWN_DIRECTION : `你选了：其他——${ownExcerpt(ownPicked.text)}`}
        </span>
      </button>
      {writing && (
        <div data-direction-own-box="">
          <textarea
            aria-label={OWN_DIRECTION}
            placeholder={OWN_DIRECTION_PLACEHOLDER}
            className="w-full rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1.5 text-[13px] leading-6 text-(color:--c-5a5149)"
            rows={2}
            // 作者点开它，下一个动作就是写：光标先放进去。
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="mt-1.5 flex gap-2">
            <button
              type="button"
              className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:opacity-40"
              data-direction-own-send=""
              disabled={empty || blocked !== null}
              title={blocked ?? undefined}
              onClick={sendOwn}
            >
              发送
            </button>
            <button
              type="button"
              className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
              onClick={() => setWriting(false)}
            >
              收起
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 按工具调用 id 找到那一块方向（`Directions` 上的 `data-directions-call`）、滚过去、闪一圈光晕——气泡上「方向：……」那条引用块点过来用
 * （作者 10-11）。滚、盯、闪和提议卡那一处同一套（`holdInPane` + `flashRing`），不另写。找不到 → `null`，什么都不动。
 */
export function revealDirections(root: ParentNode, callId: string): (() => void) | null {
  const block = [...root.querySelectorAll<HTMLElement>("[data-directions-call]")].find(
    (element) => element.dataset.directionsCall === callId,
  );
  if (block === undefined) return null;
  const release = holdInPane(block);
  flashRing(block);
  return release;
}

/** `root` 里这一条对应的提议卡：若它已被收进多版本卡组，优先定位到宿主轮里的 `[data-version-deck]`（其外层 `[data-proposed-item-id]` 或卡组本身），不落回旧轮次跳转条。按属性值比、不拼选择器。 */
function proposedCardOf(root: ParentNode, itemId: string): HTMLElement | undefined {
  const deck = [...root.querySelectorAll<HTMLElement>("[data-version-deck]")].find(
    (element) =>
      element.dataset.versionDeck === itemId ||
      (element.dataset.versionMembers ?? "").split(" ").includes(itemId),
  );
  if (deck !== undefined) return deck.closest<HTMLElement>("[data-proposed-item-id]") ?? deck;
  return [...root.querySelectorAll<HTMLElement>("[data-proposed-item-id]")].find((element) => element.dataset.proposedItemId === itemId);
}

/** 这一条折在里面的那一行（`groupProposals` 合起来的同类 / 同一处那一行）。 */
function proposalGroupRowOf(root: ParentNode, itemId: string): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>("[data-proposal-group-members]")].find((element) =>
    (element.dataset.proposalGroupMembers ?? "").split(" ").includes(itemId),
  );
}

/**
 * 回复里看得到这一条吗：有它的卡，或者它折在合起来的那一行里——`revealProposedItem` 认的就是这两样。交接单卡上「查看正文」（~~看写好的那一条~~）先问这一句：看得到
 * 就照旧滚过去闪一下，看不到（「加入提议列表」记下的那一条；~~再记一次~~）就照清单里点它的那一路打开（单子 order-be-keep-unrecorded-prose-fix1）。
 */
export function proposedItemShown(root: ParentNode, itemId: string): boolean {
  return proposedCardOf(root, itemId) !== undefined || proposalGroupRowOf(root, itemId) !== undefined;
}

/**
 * 按提议 id 找到那张提议卡（`Reply` 里带 `data-proposed-item-id` 的那一层）、滚过去、闪一圈光晕。
 *
 * 「过程」里点提议那一步用它；以后 live mode「点主界面的改动 → 侧栏定位到那张卡」也用它——所以找卡、滚、闪收在这一处，不写死在
 * 某一次点击里。`root` 是在哪一片里找：一轮自己的卡传这一轮，整条侧栏传侧栏。
 *
 * - **按 id 认，不按标题、不按第几张**：标题会重名，第几张随一轮里提了几次而变。同一条在 `root` 里出现两次（同一个 id 的段）取
 *   文档序第一张。按属性值比，不拼选择器：id 里带引号之类的字符，拼出来的选择器当场抛错。
 * - 滚动走 `scrollIntoPane`（同「参考了」那一处），**然后盯到排版定下来**（`holdInPane`）。~~下一帧排版定了再校一次~~：
 *   卡上面的东西、卡自己不一定下一帧就定——理由写在 `holdInPane` 上。
 *
 * 返回：找不到 → `null`（什么都不动）；找到 → 放手的函数（撤掉还在盯的那一条），挂到 effect 的清理上。
 *
 * 卡也找不到、合起来的那一行也找不到（`proposedItemShown` 是 `false`）的那一种——作者在交接单卡上点「加入提议列表」（~~再记一次~~）记下的那一条，不是哪一次工具调用
 * 记的，回复里没有它的卡——交接单卡上「查看正文」不调这里，照清单里点它的那一路打开（单子 order-be-keep-unrecorded-prose-fix1）。这里照旧什么都
 * 不动：主界面点 diff 回侧栏那几处也走这里，那时多半已经在预览那一条，再「打开」一次就是把它关掉。
 */
export function revealProposedItem(root: ParentNode, itemId: string): (() => void) | null {
  const card = proposedCardOf(root, itemId);
  if (card === undefined) {
    /*
      **那张卡折在合起来的某一行里**（`FoldedRow`：同类那一行、同一处那一行）：卡还没画出来，这里找不到。叫那一行自己展开，
      它画出卡之后自己滚过去、闪一下（它才知道卡什么时候画出来）。~~找不到就什么都不动~~——那样作者在
      主界面上点了一处 diff，侧栏一动不动，那张卡藏在一行折着的里面。
    */
    proposalGroupRowOf(root, itemId)?.dispatchEvent(new CustomEvent(PROPOSAL_GROUP_REVEAL, { detail: itemId }));
    return null;
  }
  const release = holdInPane(card);
  flashRing(card);
  return release;
}

/**
 * 「还在读、读回来会变高」的那一块带这个记号（`ChangeListPanel` 里那几句「……正在从变更清单里读出来…」）。`holdInPane` 认它：
 * 要对准的那张卡上面（连它自己）还有这样一块，排版就还没定。
 */
const LAYOUT_PENDING = "data-layout-pending";

/** 每个滚动区此刻在盯哪一张。再定位一张就换人：两条一起盯，谁后跑谁赢，屏幕会来回跳。 */
const holds = new WeakMap<HTMLElement, () => void>();

/** 作者自己动手的那几样（同 `CollabPane` 的「追落点」、导航条认的那几样）：盯着的时候他一动，就放手。 */
const HANDS_ON = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * 滚过去，**并且盯到排版定下来为止**。
 *
 * ~~滚一下、下一帧再校一次~~——那是在赌「下一帧卡已经排好了」，机器一忙就赌输（CONTROL 2026-09-30，e2e
 * `proposal-groups.spec.ts`「一轮三张新资料卡合成一行」满负载下 20 次红 7–10 次，作者真用时一样撞得上）。探针量到的那一拍：
 * 点合成卡上的一行，那一叠展开，这一拍画出来的是三张**空壳**——每张卡是一个自己去读清单的 `ChangeListPanel`（`VariantAWrite`
 * 的 `ChangeListTab`），读回来之前只有一行「这一条正在从变更清单里读出来…」。滚是照空壳算的（第三张的空壳放在可视顶端下方
 * 80px）；那几个 GET 回来，前两张各长一截、第三张自己也长，整片高了 571px，第三张被推到可视顶端下方 450px，而滚动区只有
 * 367px 高。本机不忙时 GET 常常赶在「下一帧」之前回来，所以看着是好的；赶不上的那几次，之后没有任何人再滚它。
 *
 * 所以：盯着滚动区、它里面那一片、卡自己的尺寸（`ResizeObserver`，排完版、画出来之前回调），每变一次就重新对准；卡上面（连它
 * 自己）不再有「还在读」的那一块（`LAYOUT_PENDING`）时，对准最后一次就放手。`ResizeObserver` 开始盯那一下自己就会回调一次，
 * 那一次顶的就是原来「下一帧再校一次」的位置。
 *
 * - **作者自己动手就立刻放手**：盯着的时候他往别处滚，不能被拽回来。
 * - 卡被卸掉（那一叠又收起来了）也放手。
 * - 不用定时器估「多久算稳」（D19）：等的是一件看得见的事——那几张卡读回来了。
 *
 * jsdom 没有 `ResizeObserver`、也不排版：照旧「下一帧再校一次」。
 */
function holdInPane(element: HTMLElement): () => void {
  const pane = scrollPaneOf(element);
  if (pane === null) return () => {};
  holds.get(pane)?.();
  scrollIntoPane(element, pane);
  if (typeof ResizeObserver === "undefined") {
    if (typeof requestAnimationFrame !== "function") return () => {};
    const frame = requestAnimationFrame(() => scrollIntoPane(element, pane));
    return () => cancelAnimationFrame(frame);
  }
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    observer.disconnect();
    for (const type of HANDS_ON) pane.removeEventListener(type, release);
    if (holds.get(pane) === release) holds.delete(pane);
  };
  const observer = new ResizeObserver(() => {
    if (!element.isConnected) {
      release();
      return;
    }
    scrollIntoPane(element, pane, true);
    if (!pendingAbove(pane, element)) release();
  });
  observer.observe(pane);
  for (const child of pane.children) observer.observe(child);
  observer.observe(element);
  for (const type of HANDS_ON) pane.addEventListener(type, release, { passive: true });
  holds.set(pane, release);
  return release;
}

/** 卡上面（连它自己）还有没有「还在读」的那一块。下面的不算：它们长高不挪这张卡。 */
function pendingAbove(pane: HTMLElement, element: HTMLElement): boolean {
  return [...pane.querySelectorAll(`[${LAYOUT_PENDING}]`)].some(
    (pending) =>
      element.contains(pending) || (pending.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
}

/**
 * 落地之后闪一下，让眼睛找到那张卡。同导航条的 `flash`（`JumpRail.tsx`）走 Web Animations、不走定时器，放完什么都不留；
 * 不同的是闪**一圈光晕**（`box-shadow`）而不是底色：提议卡自己铺着不透明的底色，外面这一层的底色闪了也被盖住，看不见。
 * 颜色取「参考了」点中那一步的描边色，停一小会儿再淡掉。
 */
function flashRing(element: HTMLElement) {
  if (typeof element.animate !== "function") return;
  // 关键帧读不了 var()：动画开始那一刻读调色板的值（`colorVar`，主题第 1 段）。淡掉那一帧 ~~`rgba(232, 207, 159, 0)`~~ 用 `transparent`：颜色插值按预乘
  // alpha 算，淡到全透明这一路和同色 alpha 0 一样。
  const ring = colorVar("e8cf9f", "#e8cf9f");
  element.animate(
    [
      { boxShadow: `0 0 0 3px ${ring}`, offset: 0 },
      { boxShadow: `0 0 0 3px ${ring}`, offset: 0.3 },
      { boxShadow: "0 0 0 3px transparent", offset: 1 },
    ],
    { duration: 1200, easing: "ease-out" },
  );
}

/** 跳到一张卡：卡顶照常离可视区顶多少；为了让整张卡放进来，最少留多少（`scrollIntoPane`）。 */
const REVEAL_TOP = 80;
const REVEAL_TIGHT = 8;

/**
 * 滚的是离它最近的那个纵向滚动的祖先（侧栏那一个滚动容器，`UnifiedSidebar`），不用 `scrollIntoView`——它会把每一层
 * 可滚的祖先都滚一遍。直接写 `scrollTop`，不用平滑滚动：平滑滚动靠逐帧推进，窗口不在前台时那几帧不来，实测停在
 * 原地（原型上量到的）。
 *
 * `onlyIfOff`：已经在那儿（差不到 1px，滚到底够不着的也算）就不写——`holdInPane` 每量一次都来一遍，没挪的时候别一直写。
 *
 * 卡顶照旧落在可视区顶下 80px（上面留一截，看得见它是哪一轮的）；**这样摆底边会出界、而整张卡放得下时，上面少留一点，让整张卡都在视野里**
 * （上面最少留 8px）。~~一律顶下 80px~~：提议卡的按钮带上图标、「原文已变」单占一行以后（作者 11-05），套在一轮里的窄卡按钮折成两三行，
 * 卡高了，跳过去以后最下面那一行按钮被切在可视区外面（e2e `reroll-follow.spec.ts`「胶囊 ✓ 之后跳到下一条」量的就是整张卡在不在里面）。
 * 卡比可视区还高的，照旧顶下 80px。
 */
function scrollIntoPane(element: HTMLElement, pane = scrollPaneOf(element), onlyIfOff = false) {
  if (pane === null) return;
  const box = element.getBoundingClientRect();
  const top = box.top - pane.getBoundingClientRect().top + pane.scrollTop;
  let want = top - REVEAL_TOP;
  if (box.height + 2 * REVEAL_TIGHT <= pane.clientHeight) {
    const bottomIn = top + box.height + REVEAL_TIGHT - pane.clientHeight;
    if (bottomIn > want) want = Math.min(bottomIn, top - REVEAL_TIGHT);
  }
  const target = Math.max(0, want);
  if (onlyIfOff && Math.abs(Math.min(target, pane.scrollHeight - pane.clientHeight) - pane.scrollTop) < 1) return;
  pane.scrollTop = target;
}
