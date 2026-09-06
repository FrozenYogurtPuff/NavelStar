export type Surface = "write" | "plan" | "world";
export type WorldPane = "setting" | "material";
/**
 * How the setting list is enumerated. A relation is the second kind of setting
 * card, not a third thing beside 资料 — so it lives one level down, under
 * 设定, rather than becoming a `WorldPane` of its own.
 */
export type SettingView = "concept" | "relation" | "now";
/**
 * 「卷与章」是第四格，不是节点树里的一层。节点树那一格的轴是「线 + 计划节点」，
 * 卷与章是另一根轴（成品的装订顺序），两根轴挤进一格就没有一个确定的落点可以跳。
 */
export type PlanPane = "tree" | "chronology" | "timeline" | "volumes";

/**
 * One node of the story timeline, which is a folder tree.
 *
 * Story order is the pre-order traversal of that tree — read top to bottom and
 * that is the order events happen in. There is deliberately **no** sequence
 * field: a second ordering alongside the tree is exactly what made the earlier
 * folder design collapse.
 *
 * Because a folder holds its own children, everything inside one is necessarily
 * adjacent once flattened. "A group must be contiguous" is therefore structural
 * — there is no way to express a group that skips over something — rather than
 * a rule that has to be validated.
 *
 * A `folder` is a stretch of time, not a moment, so it can never be chosen as a
 * 对应时间. (This folder/leaf split is right here and wrong on the plan tree: a
 * plan node like 「第二幕」 genuinely *is* an arrangement as well as a container,
 * whereas 「卷一」 is not a moment.)
 */
export type TimeNode = {
  id: string;
  parentId: string | null;
  /** Order among siblings. Unique and contiguous within one parent. */
  position: number;
  kind: "point" | "folder";
  title: string;
  description: string;
};

/** Half-open character range into the chapter text, aligned to paragraphs. */
export type BeatTextRange = {
  start: number;
  end: number;
};

export type Beat = {
  id: string;
  /** Order within the chapter. Unique and contiguous. */
  position: number;
  title: string;
  /**
   * Where this beat sits in the chapter text — null when it could not be
   * placed at all, which is a real state and not a missing value: a beat the
   * author has named but not yet written has nowhere to point.
   *
   * Stored already aligned to paragraph boundaries. The load path must not
   * re-align; only a text edit re-derives it, through
   * `remapBeatRangesAfterTextChange`.
   */
  range: BeatTextRange | null;
  color: string;
  /**
   * Whether this beat grows with the text as the author keeps typing. It
   * belongs to the last **placed** beat, not the last one by position.
   *
   * Following presupposes a start to grow from, so a beat whose `range` is
   * null cannot take it — and that is not a technicality. A flag on an
   * unplaced beat gets cashed in the moment anyone types: it has no start of
   * its own, so a start gets borrowed from the beat before it, and a beat the
   * author never placed acquires a position out of nowhere. The screen then
   * shows a mark for work that was never done.
   *
   * So this can sit on a beat with unplaced beats after it, and a new beat
   * with nowhere to sit does not take the baton — handing it over anyway would
   * leave nothing following at all, and the text written next would belong to
   * no beat.
   */
  tailFollowing: boolean;
};

export type BeatRangeUpdate = {
  beatId: string;
  range: BeatTextRange | null;
};

export type Chapter = {
  id: string;
  volumeId: string | null;
  /** Order within the volume. Restarts at 0 inside each one. */
  position: number;
  title: string;
  /** Server-computed from `text` and never stored — read-only to the client. */
  wordCount: number;
  /**
   * Bumped on every stored text write. Nothing sends it back yet: the first
   * version deliberately has no conflict protection, and this field exists so
   * that reinstating it later is not a migration.
   */
  version: number;
  timePointId: string | null;
  /**
   * 章纲 —— 作者对这一章的安排，不是这一章的正文。
   *
   * **空串就是「还没写」。** 不写成 `string | null`：那会把「没写」和「写了空的」
   * 分成两件事，而它们是同一件。后端那一列是 `outline TEXT NOT NULL DEFAULT ''`。
   *
   * 写它的路 `PUT /chapters/{id}/outline` **故意不碰 `version`**（`version` 是正文的
   * 版本），所以本地写完纲目也不许把 `version` 加一。
   */
  outline: string;
  beats: Beat[];
  text: string;
};

export type Volume = {
  id: string;
  position: number;
  title: string;
  /** 卷纲。空串就是「还没写」，同 `Chapter.outline`。 */
  outline: string;
};

/** A position in narrative order. `beatId: null` means whole-chapter granularity. */
export type NarrativePoint = {
  chapterId: string;
  beatId: string | null;
};

/** A one-shot navigation request from plan references into the manuscript. */
export type WritingTarget = NarrativePoint & {
  requestId: number;
};

/**
 * 一次性的「去故事计划里改这一卷 / 这一章的纲目」——创作页那棵卷与章树右侧的箭头按下去
 * 之后，计划页的「卷与章」那一格照它滚一次屏、把光标放进那一行的编辑框。
 *
 * `requestId` 在这里是**承重**的，形状照 `WritingTarget`：同一行连按两次是两次请求，
 * 消费者拿 `handled...Ref` 记住吃过哪一号，吃过就不再动。少了它，作者在那一格里手动
 * 滚到别处、或者点进另一行，任何一次重渲染都会把他拽回原来那一行——那一次跳转是一个
 * 动作，不是一份长期状态。
 */
export type OutlineTarget = {
  scope: "volume" | "chapter";
  id: string;
  requestId: number;
};

/**
 * 正在正文上看的那一条提议 —— 「点开变更清单里的一条，在正文上看它改完的样子」。
 *
 * **它在 session 上，不在创作页里。** 清单三格页签拆开之后三个页面都挂得住，而作者
 * 从计划页点开的那一条，要落在创作页的正文上；两边各存一份就是两份迟早长歪的状态。
 * 顺带的好处是它现在跨得过一次换页：切去世界观再回来，预览还在。
 *
 * 存 `text`（整章改完之后的样子）而不是存那条 `ChangeApply`：清单每次重挂都会重读
 * （裁决 Q3），重读回来那一条对象就换了一份新的，而作者眼前这份预览不该跟着抖。
 * `chapterId` 留着，是为了认出「作者换到别的章去了」——换了就没得看了。
 *
 * `requestId` 照 `WritingTarget` 的形状：每按一下算一次新的请求，同一条按两次是两个
 * 身份。**它今天还没有承重的消费者**——`WritingTarget` 那一个承重是因为
 * `PlainTextManuscript` 要照它滚一次屏（`handledWritingTargetRef`），而预览这条路上
 * 换章、切页都在 `toggleChangePreview` 里命令式做完了，创作页那边没有对应的一次性
 * 动作。留着是为了跨页面落点这条路和 `openWritingAt` 说同一种话。
 */
export type ChangePreviewTarget = {
  itemId: string;
  chapterId: string;
  text: string;
  requestId: number;
};

/**
 * 「让 agent 按新原文重出」拟好、还没送进对话的那句话。
 *
 * **它在 session 上，不在创作页的侧边栏里**，理由和 `ChangePreviewTarget` 是同一条：
 * 变更清单三个页面都挂，而说话的口子只有创作页那一段「协作」里有一个
 * （`runtime.thread.append` 是 per-thread 的，只在 `CollabThread.tsx` 里边）。作者在
 * 计划页点的那一下，那句话得跨过一次换页才有人收得下。
 *
 * `threadId` 一起带着，是因为这句话里嵌着「现在是：<那一段原文>」，它只对这一根脉络
 * 成立；半路换了章，收话那一头认出对不上就留着不发。
 *
 * `requestId` 在这里**承两处重**（这一点和 `ChangePreviewTarget` 不同，那一个今天还
 * 没有承重的消费者）：它是 `SidebarReveal` 的 token——收着的那一段要被摊开一次，而
 * 作者随后自己收起来不该被同一次指令再摊开；它也是 `CollabThread` 那本「这一号发过
 * 没有」的账（`PendingAsk.id`）。同一处再点一次重出，作者要的就是再来一版，所以两次
 * 得是两个身份，哪怕拟出来的字一模一样。
 */
export type PendingAskTarget = {
  threadId: string;
  text: string;
  requestId: number;
};

/** A stretch of narrative. `from` equal to `to` is a single point. */
export type NarrativeSpan = {
  from: NarrativePoint;
  to: NarrativePoint;
};

/**
 * 对应正文 — one place a plan node lands. A node may hold several of these and
 * they need not be adjacent: one trick used in five scattered chapters is one
 * node with five refs.
 *
 * `timePointId` is 对应时间 for this particular place; null inherits the node's.
 */
export type TextRef = NarrativeSpan & {
  id: string;
  /** Order within the node. Author-visible: 「第 N / M 处」 counts it. */
  position: number;
  timePointId: string | null;
};

/**
 * A node on a story line. There is no folder/leaf split: every node can carry
 * body text, can hold 对应正文, and can be broken down into a child line. A
 * node's children *are* its sub-line — sub-lines are not separate objects.
 */
export type PlanNode = {
  id: string;
  lineId: string;
  parentId: string | null;
  position: number;
  title: string;
  body: string;
  textRefs: TextRef[];
  /** Node-level 对应时间. Still meaningful when textRefs is empty — an unwritten
   * plan node must be placeable in story time. */
  timePointId: string | null;
};

/** A top-level, author-named line. Its nodes' children form the sub-lines. */
export type StoryLine = {
  id: string;
  position: number;
  title: string;
  color: string;
};

/**
 * Fields shared by every card whose description changes over story time.
 * Concepts and relations use the same mechanism so the author learns it once
 * and `project()` only exists in one place.
 */
export type Tensed = {
  /** 初始 — not bound to any time point, logically earlier than all of them. */
  description: string;
  /** timePointId -> the whole description as of that point. */
  snapshots: Record<string, string>;
  existsFrom: string | null;
  existsUntil: string | null;
};

export type Concept = Tensed & {
  id: string;
  title: string;
  type: string;
};

export type Relation = Tensed & {
  id: string;
  aId: string;
  bId: string;
  type: string;
  directed: boolean;
};

export type Material = {
  id: string;
  position: number;
  title: string;
  useWhen: string;
  body: string;
};

export type Revision = {
  id: string;
  at: string;
  source: string;
  summary: string;
  bookmark: string | null;
};

/**
 * The prototype's flat 正在参考 list. Superseded by `contextList.ts` and no
 * longer read by any surface; `work.context` is kept only so the fixture and
 * `model.ts`'s `contextTone` still compile. Both go when those files are next
 * opened.
 */
export type ContextItem = {
  id: string;
  kind: "focus" | "neighbor" | "retrieval" | "setting" | "material" | "plan";
  title: string;
  excerpt: string;
  included: boolean;
};

/**
 * One author edit to the 上下文清单, keyed by the entry's stable id.
 *
 * **Sparse — never a snapshot of the whole list.** The default list is
 * recomputed from where the caret is and what holds at 此刻, and only the keys
 * the author actually touched are laid over it. That is the single reason a
 * card can light up on its own as the author writes forward: store the list
 * whole and it freezes into the world it was taken from, and every entry the
 * author never looked at stops tracking the manuscript.
 *
 * An absent field means「跟默认走」, which is not the same as a field set to the
 * value the default happens to have right now.
 */
export type ContextOverride = {
  /** Ticked against the default. */
  included?: boolean;
  /** The author's one line, sent with the entry. */
  note?: string;
  /** Cards only: which moments this card is taken at. `null` is 初始. */
  moments?: (string | null)[];
};

/**
 * An entry the author added by hand. Nothing but the target is stored — the
 * entry itself is rebuilt from the model on every render, so a hand-added card
 * still tracks edits to the card.
 */
export type ContextAddition = {
  /** The same stable id the automatic entry would have had. */
  id: string;
  section: "plan" | "text" | "setting" | "material";
};

export type CandidateVersion = {
  id: string;
  label: string;
  text: string;
};

export type AnalysisPoint = {
  id: string;
  title: string;
  body: string;
  evidence: string;
};

export type ThreadEntry = {
  id: string;
  role: "author" | "assistant";
  kind: "note" | "candidate" | "analysis";
  text: string;
};

export type Work = {
  title: string;
  /**
   * The package directory's own name. Derived from the path, never stored —
   * renaming the folder must not be able to disagree with what is inside it.
   */
  packageName: string;
  /**
   * Bumped by structural writes. A weak "your view is stale" hint: it blocks
   * nothing and no write waits on it.
   */
  revision: number;
  volumes: Volume[];
  chapters: Chapter[];
  timeNodes: TimeNode[];
  lines: StoryLine[];
  nodes: PlanNode[];
  concepts: Concept[];
  relations: Relation[];
  materials: Material[];
  revisions: Revision[];
  context: ContextItem[];
  candidates: CandidateVersion[];
  analysis: AnalysisPoint[];
  thread: ThreadEntry[];
};
