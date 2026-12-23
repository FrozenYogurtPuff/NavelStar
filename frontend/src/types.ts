/**
 * 只为 `LiveShot` 那一格。**只进类型，不进运行时**：`liveTarget.ts` 反过来也从这里取
 * 落点那几个 union（`Surface` / `PlanPane` / …），`import type` 两头都在编译期擦掉，
 * 不会绕成一个真的循环依赖。
 */
import type { DirectionPick } from "./agent/directions";
import type { QuoteTarget } from "./agent/quote";
import type { RoundMention } from "./mentionLinks";
import type { LiveTarget } from "./liveTarget";

export type Surface = "write" | "plan" | "world";
/**
 * 作者眼前是哪一页（作者 11-15 批，单子 order-history-settings-pages）：三个内容页之外，「历史」「设置」也是图标栏里的一页（~~历史面板、设置框是盖在页面上的弹窗~~）。
 * `Surface` 照旧只有三个内容页——协作栏的上下文、live 的落点、`pageRuleScopes` 认的都是「最近一个内容页」，在历史 / 设置页上照旧是进来之前那一页
 * （截图上协作栏的那几枚签照旧是「本章 …」）。主区画哪一页、图标栏亮哪一颗认 `Page`。
 * 「调试」（单子 order-debug-mode，作者 11-15；开发者模式打开才有）同历史、设置：一页，`surface` 留着进来之前那个内容页。
 */
export type Page = Surface | "history" | "settings" | "debug";
export type WorldPane = "setting" | "material";
/**
 * How the setting list is enumerated. A relation is the second kind of setting
 * card, not a third thing beside 资料 — so it lives one level down, under
 * 设定, rather than becoming a `WorldPane` of its own.
 */
export type SettingView = "concept" | "relation" | "category";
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
   *
   * **不进时态投影**：纲目是作者站在时间轴外面下的安排，换一个「此刻」它一个字都
   * 不该变——所以 `Chapter` 不是 `Tensed`，守卫在 `contextList.test.ts` 的
   * 「纲目 · 不进时态投影」。
   */
  outline: string;
  /**
   * 章节状态（CHAPTERSTATE，作者 12-22 清单第 23 条）：草稿 / 定稿 / 已发布，缺省草稿。**只是一个标记**：不锁正文、不拦任何修改；章树上只有
   * 不是草稿的才露一个小记号（`chapterStatus.ts`）。后端存在 `chapter_status` 表里（`storage._migration_15`），`GET /work` 每章都带。
   */
  status: ChapterStatus;
  beats: Beat[];
  text: string;
};

/** 章节状态那三档（同后端 `storage.CHAPTER_STATUSES`）。 */
export type ChapterStatus = "draft" | "final" | "published";

export type Volume = {
  id: string;
  position: number;
  title: string;
  /**
   * 卷纲。空串就是「还没写」，同 `Chapter.outline`。
   *
   * **同样不进时态投影**：卷纲也是时间轴外面的安排，换一个「此刻」它一个字都不该
   * 变——所以 `Volume` 也不是 `Tensed`，守卫同上。
   */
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
  /**
   * 落到正文里的哪几个字（全书搜索点一条正文命中，单子 FINDWRITE 第 2 节，作者 12-22 清单 14）：滚到这一章里第一处、那几个字亮一下、光标放在
   * 它后面。找不到（那一章刚改过）就照没给，落到章首。不给是原来那样：节拍的开头，或者章首。
   */
  find?: string;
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
 * 正在正文上看的那一条提议 —— 「点开一条变更，在正文上看它改完的样子」。
 *
 * **它在 session 上，不在创作页里。** 理由从上一版起一个字没换：「作者从计划页点开的
 * 那一条要落在创作页的正文上」。换的只是「计划页上那个口子是什么」——右栏「变更清单」
 * 那一格 2026-09-09 撤了（作者：「协作清单都撤掉」），点开预览的口子改成了「协作」里
 * `propose_*` 底下那张提议卡，而「协作」同一天上了三页，所以那个口子照旧三页都在，跨
 * 页那一条照旧要走。（有一阵这里写着「两头同页了」，那是把提议卡错当成了正文那一侧的
 * 东西；卡片在右栏「协作」里，见 `VariantAWrite` 的 ~~`collabSection`~~ `CollabBody`。）
 *
 * 另一半理由也仍然成立：预览是会话级的一个开关（右栏抬头那条横幅三页都挂着说它），
 * 作者切去世界观查一条设定再回来，预览还在；两边各存一份就是两份迟早长歪的状态。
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
  /**
   * 红删绿增**对着哪一份画**：`text` 就是拿它和 `paint` 拼出来的（`LiveShot.chapterText`）。
   *
   * ~~底直接拿屏幕上此刻的正文~~（`PreviewManuscript before={正文}`）：`text` 是用快照拼的，
   * 底却是现在的正文——同一章前面一条刚被应用、而这一条的位置没挪的时候，两边差出来的正是
   * 刚应用的那一截，屏幕上把它画成了「要撤回」（CONTROL 2026-09-23 D）。底和拼的那一份必须
   * 是同一份字。
   *
   * 已应用那一条画的是它自己的前后两版：底是把新文换回旧文的那一份（`liveAppliedTargetOf`）。
   */
  base: string;
  /** 画淡一档：这一条已经应用了，画的是它自己记下的前后两版（作者 2026-09-23）。 */
  faint: boolean;
  requestId: number;
};

/**
 * live 队列里一条提议**当时那一份**：跳到哪儿、拿什么画。
 *
 * 它是 `LiveState<T>` 那个 `T`（`liveMode.ts` 只管排队，目标对它是不透明的）。
 *
 * **落点和画什么一格都不在这里算**，整份原样收着 L2 的 `LiveTarget`（`liveTarget.ts`）。
 * ~~上一版这里是 `{itemId, chapterId, before, after}`，正文那两类专用的一份~~——L4 起
 * 章、节拍那十二类也走这条路，而它们落在章树和节拍行上，没有「整章改完的样子」可言。
 * 在这一层再按类别拆一次，就是第二份「这一类落在哪儿」的说法。
 *
 * `chapterText` 是**快照**，在作者点开那一刻切死：那一刻屏幕上这一章的正文（含草稿），
 * 也就是判定层算 `paint.span` 用的那一份。整章改完的样子由它和 `span` 现算（`session.tsx`
 * 的 `changePreview`），不另存一份——两份文本各读各的「现在」，屏幕上会闪出一份
 * `before` 已经变了、`after` 还是旧算法的红绿，那是一份从来不存在的稿子。清单每次重挂
 * 都会重读，采纳落盘的那一瞬正文也会变，所以非切死不可。
 *
 * 正文之外那几族是 `null`：它们不画在正文上，没有这一份可切。
 */
export type LiveShot = {
  target: LiveTarget;
  chapterText: string | null;
};

/**
 * 「使用新版重做」拟好、还没送进对话的那句话。
 *
 * **它在 session 上，不在创作页的侧边栏里**，理由和 `ChangePreviewTarget` 是同一条，
 * 而且和它一样，2026-09-09 那次只换了口子的位置、没换这条理由：拟话的按钮从右栏
 * 「变更清单」那一格挪进了「协作」里的提议卡，「协作」同一天上了三页，所以按钮照旧三
 * 页都点得到，而说话的口子（`runtime.thread.append` 是 per-thread 的，只在
 * `CollabThread.tsx` 里边）照旧只在创作页那一份「协作」里——`askAgainAt` 末尾那句
 * `setSurface("write")` 就是这一跨。换页是**卸掉一页挂上另一页**（`Workbench` 那个
 * 三元），话存在任何一页自己的组件里都活不过这一下。
 *
 * （有一阵这里写着「两头同页了，要跨的东西从换页变成了换段」。那是错的两遍：卡片不在
 * 正文那一侧，而「换段」那一种今天根本发生不了——按钮就长在「协作」自己里边，那一段
 * 收着的时候按钮跟着卸掉，点都点不到。详见 `VariantAWrite` 的 `useCollabReveal`。）
 *
 * `threadId` 一起带着，是因为这句话里嵌着「现在是：<那一段原文>」，它只对这一根脉络
 * 成立；半路换了章，收话那一头认出对不上就留着不发。
 *
 * `requestId` 有两个消费者，但今天只有一个承重：它是 `CollabThread` 那本「这一号发过
 * 没有」的账（`PendingAsk.id`）——同一处再点一次重出，作者要的就是再来一版，所以两次
 * 得是两个身份，哪怕拟出来的字一模一样。另一个是 `SidebarReveal` 的 token（收着的那一
 * 段要被摊开一次，而作者随后自己收起来不该被同一次指令再摊开）；那条路今天走不到，
 * 为什么、以及为什么还留着，写在 `VariantAWrite` 的 `useCollabReveal` 头上。
 */
/**
 * live 里按 ✓ 写成之后，正文那一族在正式页面上要选中、滚进视野的那一截（改完之后的新字在整章里的位置）。一次性请求，带号，
 * 形状照 `WritingTarget`：消费者记住吃过哪一号。
 */
export type FormalLanding = { chapterId: string; start: number; end: number; requestId: number };

/**
 * 一句拟好的话（`PendingAskTarget`）那一轮的结局：发出去、那一轮跑完是 `ok`；没发出去（写入没存上）或者那一轮失败是
 * `ok: false`，`why` 是给作者看的那半句。live 面板多选「✎」逐条发、前一轮回完才发下一轮，靠它知道「回完了没有、成没成」。
 */
export type AskOutcome = { ok: true } | { ok: false; why: string };

/**
 * 卡组上正在生成的那一页（作者 10-28 继续抽卡：「新版本直接显示在提议卡片的右侧」；单子 order-fe-reroll-version-deck 第 4 条）：在哪一版上点的继续抽卡、
 * 那一句话（`askAgainAt` 那一份，「再抽一次」照它再发）、抽到哪一步了。`done` 是那一轮回完了——出没出新的一版要看清单（卡组认：清单里多了一条
 * `derivedFromItemId` 是它、点的那一刻还没有的）。会话里记着，刷新就没了。
 */
export type VersionDrawing = {
  readonly requestId: number;
  /** 在哪一版上点的（`derivedFromItemId`）。 */
  readonly from: string;
  /** 作者在框里写的那一句（没写是替作者说的那一句），「你说」那一行照它。 */
  readonly said: string;
  readonly state: "running" | "done" | "failed";
  /** 没抽出来的那一句人话（那一轮失败、被停）。 */
  readonly why: string | null;
  /** 点的那一刻这一家已经有哪几版。 */
  readonly knownIds: readonly string[];
  readonly target: Omit<PendingAskTarget, "requestId">;
};

export type PendingAskTarget = {
  threadId: string;
  text: string;
  requestId: number;
  /**
   * 这句话是「在此基础上继续修改」哪一条提议（L7）。`null` = 别的路拟的话
   * （「使用新版重做」那一条）。
   *
   * **必填，不给默认值。** 两条路拟的话在这一层长得一模一样，可选的话漏传一次就是
   * 静默地退回「重出」的语义：这一轮照样发得出去、照样有回答，只是新出的那几条没有
   * 「由哪一版改出」，两版并排从此哑掉，而屏幕上看不出任何异样。
   */
  derivedFromItemId: string | null;
  /**
   * 作者这一句是照哪个方向说的（T8，`DirectionPick`）。`null` = 这一句不是照方向写的。~~`chosenDirectionId: string | null`~~
   * ——那时只有「点了 AI 给的哪一个」一种。
   *
   * 必填，理由同上面那一格：两条路拟的话在这一层长得一模一样，可选的话漏传一次就是
   * 静默地退回普通的一轮——AI 照旧自己挑方向，而屏幕上看不出差别。
   */
  direction: DirectionPick | null;
  /**
   * 这一句引用的是上文哪一块（作者 10-11，`agent/quote.ts`）：卡那一路（`onRefine`）是那张提议卡，方向那一路是那一块方向。`null` = 不引用
   * （开新一条对话时带过去的那句话）。必填，理由同上：漏传一次，气泡上就少了那一条引用块，而发出去的那一轮看着一切正常。
   */
  quote: QuoteTarget | null;
  /**
   * 这句话里 @ 点名的几样（作者 11-21，单子 order-mention-link，`mentionLinks.ts`）：只有一条路带——停在协作主页上、手上那条已经说过话时从输入框发的一句
   * 另开一条新对话（`startNewThreadWith`），话连同链接一起交过去。**可选**：别处拟的话（重做、继续修改、选方向……）里没有 @，不带就是没点名。
   */
  mentions?: readonly RoundMention[];
};

/**
 * 作者在正文上停着的那一处 —— 一段选中的字，或者一个光标位置。
 *
 * **它住在这里、由 session 存着，不再是创作页的一格局部 state**（作者
 * 2026-09-09：「现在三个页面上共享页边协作的内容」，追问「正在参考跟着一起过去
 * 吗」答「跟着一起过去」）。理由和 `PendingAskTarget` 是同一条，只是方向反过来：
 * 那一个是「话在创作页外拟好、要送进创作页里的脉络」，这一个是「材料在创作页里
 * 选中、要跟着作者走到另外两页去」。协作和正在参考三页都挂之后，选区是**唯一**
 * 一件会随着换页掉出去的东西——`useContextList` 剩下的输入全在 session 和
 * `useChapter()` 上，跟人在哪一页无关。留在创作页里的话，作者选中一段、切到故事
 * 计划页发问，送出去的材料清单里那一段就没了，而屏幕上没有一处会说这件事。
 *
 * `from` / `to` 是**当前这一章**的 UTF-16 下标，跨章不成立。今天换章不清它——
 * 换章之前也不清（创作页那一格 state 是 `WriteSurface` 的，`WriteSurface` 换章
 * 不重挂），上到这一层没有把这条变严重，只是让它多活过一次换页。真要治，治的地方
 * 是「换章时连着清掉」，不是这里；那是另一张单子，今天没有判据咬着。
 */
export type ManuscriptSelection = {
  /** UTF-16 offsets in the current plain-text chapter. */
  from: number;
  to: number;
  /** Empty when the focus is a caret rather than a non-empty range. */
  text: string;
  paragraphIndex: number;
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
  /**
   * 字段值（C2 B 步，作者 10-10）：字段 id → 值，**不随时间**（卡上的值才随时间）。字段在节点所在那条线的节点模板里
   * （`StoryLine.fields`）；没填的格子没有键。挪到别的线上，不在那条线模板里的格子留着、不显示（挪回来还在），同卡换分类。
   */
  fieldValues: Record<string, FieldValue>;
};

/** A top-level, author-named line. Its nodes' children form the sub-lines. */
export type StoryLine = {
  id: string;
  position: number;
  title: string;
  color: string;
  /** 作用描述（C2 B 步）：这条线管什么，如「期待账：记每个期待的埋和兑现」；空串 = 没写。 */
  description: string;
  /** 节点模板（C2 B 步）：线上每个计划节点按它填字段值，有先后。和设定卡分类的字段表是同一套（`FieldDef`）。 */
  fields: FieldDef[];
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

/**
 * 卡上的字段值（C2，作者 10-10）：字段 id → {时间点 id → 值}，空串键是「最初那一份」。和描述一样随故事时间变：按某一刻读，**每个
 * 字段各自**取那一刻之前（含）最近的一次（`model.ts` 的 `fieldValuesAt`，和 `versionAt` 走同一个 `latestVersionKey`）。字段表在卡的
 * 分类上（`CardCategory.fields`）；不在现在分类里的字段的值留着、不显示（换回原分类又出现）。
 *
 * 不放进 `Tensed`：`Tensed` 是「随时间变的一段描述 + 在场区间」那套机制本身（`project` / `versionAt` 只要它），字段值是卡上另外一格。
 */
export type Fielded = {
  fieldValues: Record<string, Record<string, FieldValue>>;
};

/** 自定义模板里字段的三种类型（C2）：任意值 / 单选 / 多选。 */
export type FieldType = "text" | "single" | "multi";

export type FieldOption = { id: string; label: string };

/**
 * 模板里的一个字段（设定卡分类和故事线共用，C2）。`id` 稳定：**值按字段 id 存**，改名不动值；选项也按 id 存，改选项文字不动值。
 * 任意值字段 `options` 恒为空表。规矩（名字 / 选项文字不空不重，比较时空白折叠）见 `fieldTemplates.ts`，后端 `field_templates.py` 同一套。
 */
export type FieldDef = { id: string; name: string; type: FieldType; options: FieldOption[] };

/** 一格的值：任意值是字符串（`""` = 没填）；单选是选项 id 或 `null`；多选是选项 id 的数组（按选项表次序，`[]` = 没填）。 */
export type FieldValue = string | string[] | null;

/*
  ~~`AddressForm`（称谓：说话人 / 被称呼人 / 称呼 / 备注）~~——作者 10-06：「彻底删除称谓字段」。概念卡上那一格（`addressForms`）连同
  它的界面、写入、历史对照一起删了。
*/

/**
 * 概念卡。`type` 是**分类**（卡上那颗小标签；作者 10-06 起有分类清单和正文模板，`CardCategory`），可以是空串 = 「未分类」。
 */
export type Concept = Tensed & Fielded & {
  aliases: string[];
  id: string;
  title: string;
  type: string;
};

/**
 * 关系卡。作者 10-06：「区分 badge 和线上字段」——`type` 是**分类**（卡上的小标签，如「人物关系」，可以是空串 = 未分类），`value` 是
 * **线上的那个字**（「怀疑」，写在箭头上，可以是空串）。~~`type` 既是线上的字又是分类~~：迁移把旧的 `type` 搬进了 `value`。
 */
export type Relation = Tensed & Fielded & {
  aliases: string[];
  id: string;
  aId: string;
  bId: string;
  type: string;
  value: string;
  directed: boolean;
};

/**
 * 设定卡的一个分类（作者 10-06）：概念、关系各一份清单，有先后、可以带一段正文模板。卡上存的是分类的**名字**（`Concept.type` /
 * `Relation.type`），这一份是清单本身——后端保证卡上用到的名字都在里面（建卡、换分类带新名字自动加；某个分类最后一张卡没了且模板为空，
 * 自动删）。前端不自己维护这一份：写完读回来的就是对的。~~夹具阶段单放在 `cardCategoryTypes.ts`~~（后端那时还不发这一格），be 合进来并回这里。
 */
export type CardCategory = {
  id: string;
  kind: "concept" | "relation";
  name: string;
  template: string;
  position: number;
  /** 分类描述（C2）：这一类卡记什么、怎么写；空串 = 没写。 */
  description: string;
  /** 这一类卡的字段表（C2），有先后。 */
  fields: FieldDef[];
};

export type Material = {
  id: string;
  position: number;
  title: string;
  useWhen: string;
  body: string;
};

/**
 * 一张笔记（作者 2026-09-29：「类似草稿本，参考 Apple Notes，目前只显示在浮窗里」）。没有标题：正文第一行非空的字就是；没有位置：
 * `GET /work` 已经按 `updatedAt` 倒序排好。时间是后端记的 UTC ISO 串。
 */
export type Note = {
  id: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  /** 放在哪个笔记文件夹里；`null` = 最外层。挪一张笔记不改 `updatedAt`（挪不算改了它）。 */
  folderId: string | null;
};

/**
 * 一个笔记文件夹（作者 2026-09-29：「笔记支持文件夹……可以多层次嵌套，可以拖动文件进行组织」）。能套文件夹；没有位置：
 * `GET /work` 已经排好——上层在前、下层紧跟在它后面，同一层按名字（规则在 `contracts/note-folder-order-cases.json`）。
 * 同一层「文件夹在前、笔记在后」是画的时候的事。删文件夹连里面的笔记和子文件夹一起删（同 Apple Notes）。
 */
export type NoteFolder = {
  id: string;
  /** 上一层文件夹；`null` = 最外层。 */
  parentId: string | null;
  title: string;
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
 *
 * 浮窗里开着的卡（F5）交来的也是这个形状（`floatContext.ts`），但**不进**
 * `session.contextAdditions`：那是清单的第三个来源，见 `applyContextOverrides`。
 */
export type ContextAddition = {
  /** The same stable id the automatic entry would have had. */
  id: string;
  /** `note`：笔记自己那一段（作者 09-30），自动那一半从不往里放东西，只收手动加的和浮窗开着的。 */
  section: "plan" | "text" | "setting" | "material" | "note";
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

/**
 * 写作守则的适用范围（作者 10-21 使用意见第 8 条，四档的键和名字见 `ruleScopes.ts`）：正文、大纲、故事计划、设定。
 * 一条守则可以勾几档；一档都不勾（空数组）就是「全部」。
 */
export type RuleScope = "text" | "outline" | "plan" | "setting";

export type WritingRule = {
  id: string;
  text: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  sourceChangeItemId: string | null;
  /** 适用范围，按四档的先后、不重复；空 = 全部（旧书升上来的每一条都是它）。 */
  scope: RuleScope[];
};

/**
 * 锁定（作者 10-21）能锁的几种（`backend/storage.py` 的 `LOCK_KINDS`，先后同 `GET /work` 里 `locks` 的排法）：卷、章、节拍、故事线、计划节点、
 * 时间点（分组也是它）、整张卡（设定卡或关系卡）、卡的某一版、参考资料。
 */
export type LockKind =
  | "volume"
  | "chapter"
  | "beat"
  | "story_line"
  | "plan_node"
  | "time_point"
  | "card"
  | "card_version"
  | "material";

/**
 * 一把显式锁（作者点上的那一把）。`versionKey` 只有 `card_version` 有：那一版的时间点 id，最初那一版是 `"origin"`；别的种类是 `null`。
 * 此刻锁没锁（有效锁）= 自己有，或者任一祖先有：`locks.ts` 的 `effectiveLocks`，和后端同一份对拍用例（`contracts/effective-locks-golden.json`）。
 */
export type LockRef = {
  kind: LockKind;
  id: string;
  versionKey: string | null;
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
  /** 分类清单（`GET /work` 的 `cardCategories`）：概念那几类在前、关系在后，各按 `position` 排。 */
  cardCategories: CardCategory[];
  materials: Material[];
  notes: Note[];
  noteFolders: NoteFolder[];
  writingRules: WritingRule[];
  /** 作者落的显式锁，只放显式的（`GET /work` 的 `locks`，后端 `backend/locks.py`）。 */
  locks: LockRef[];
  revisions: Revision[];
  context: ContextItem[];
  candidates: CandidateVersion[];
  analysis: AnalysisPoint[];
  thread: ThreadEntry[];
};
