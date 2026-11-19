import type { LockState } from "./lockTouches";
import type { ChangeItemView, InvertedCard } from "./api/writes";
import { looksLikeId } from "./idLike";
import { isScopeList, scopeLabel, type RuleScope } from "./ruleScopes";
import { NOT_APPLIED, pendingNamesOf } from "./pendingNames";
import { BEAT_RANGE_UNSET, quoteBeatRange } from "./beatRangeQuote";
import { manuscriptCharacterCount, manuscriptParagraphRanges, type ManuscriptParagraphRange } from "./manuscript";
import type { TextEdit } from "./findReplace";
import {
  beatStructureNow,
  chapterStructureNow,
  isBeatStructure,
  isChapterStructure,
  isChapterShaped,
  sameStructure,
  type BeatRow,
  type BeatStructure,
  type ChapterStructure,
  type ManuscriptNow,
  type Structure,
} from "./manuscriptStructure";
import {
  droppedFieldValues,
  droppedNodeValues,
  emptyValue,
  isEmptyValue,
  FIELD_TEMPLATE_PRESETS,
  FIELD_TYPE_WORDS,
  fieldsOfCategory,
  fold,
  sameValue,
  valueDisplay,
  valueProblem,
} from "./fieldTemplates";
import {
  beatsInTextOrder,
  chapterSiblings,
  fieldValueAt,
  INITIAL_VALUE_KEY,
  normalizeChapterTitle,
  planAfterIdOf,
  planSiblings,
  noteTitle,
  timeSiblings,
  UNNAMED_CHAPTER,
} from "./model";
// 和 `planChain.ts` 互相引用：那边只在调用时用 `assess`，这边只在调用时用 `planChains`，模块求值那一刻谁都不碰谁。
import { planChains } from "./planChain";
import { timeDeleteEffects, timeDeleteMembers, type TimeDeleteEffect, type TimeDeleteImpact } from "./timeDelete";
import type {
  CardCategory,
  Chapter,
  Concept,
  FieldDef,
  FieldValue,
  Material,
  NarrativeSpan,
  Note,
  NoteFolder,
  PlanNode,
  Relation,
  StoryLine,
  TextRef,
  TimeNode,
  Volume,
  Work,
  WritingRule,
} from "./types";

/**
 * 变更清单的**判定层**：拿条目暂存下来的 `base` 和作者手上的当前作品比一比，
 * 说出这一条现在处于父设计 §4.3 的哪一种情形，以及采纳它要往哪里写什么。
 *
 * 这一层是纯函数：不 import react、不 import session、不 fetch、不着色。
 * 「作者是决定者」在代码里的样子就是这张表——它只负责把情形说准，一个动作都不替
 * 作者做。所以它能脱离组件直接测，`changeList.test.ts` 喂的是字面量。
 *
 * ## `base` 的语义（最容易做错的一处）
 *
 * `proposal_base`（`backend/change_set.py:222-241`）对 `text.*` 存的是**整章正文**，
 * 不是锚定片段；锚定原文在 `target.anchor` 里。所以**不许**把「原文已变」实现成
 * 「base 整章 !== 当前整章」——作者在同一章别处改个标点，整章字符串就不同了，那会对着
 * 一次毫不相干的编辑喊冲突。
 *
 * 正确口径是**按自然段比**（第 0 条裁决 (C)）：锚点在当前正文里精确命中一次之后，
 * 拿它**所在的那一段**在 base 与当前之间对比。段落是散文自己的单位，不需要一个 K
 * 字符的魔数窗口，读代码的人也能一眼说出它在比什么。
 *
 * 这不是父设计 §4.3 禁止的「自动择近」。禁的是**锚点找不到时去邻域里搜一个像的、
 * 并给出一个落点**——那是猜位置。这里落点永远是那唯一一处精确匹配，段落比对只改
 * 标签、不改写到哪儿；比错了最坏是多问作者一句或少提醒一句，永远不会写错地方。
 */

/**
 * 判定要看的当前作品，三张平表。
 *
 * 章的正文必须是**屏幕上那一份**（`drafts[id] ?? chapter.text`），不是
 * `planWork.chapters[].text`——作者刚敲进去还没落盘的那几个字也算「当前」，
 * 拿落盘的那份去比，会把作者自己刚写的东西判成「没变过」。
 */
export type WorkText = {
  /** chapterId → 屏幕上的正文 */
  chapters: Record<string, string>;
  /** nodeId → 节点正文 */
  nodeBodies: Record<string, string>;
  /**
   * 「这张卡在 `at` 那一刻在场的那一份描述」。`at` 为 `null` 问的是初始那份。
   * 这张卡查不到就回 `undefined`。
   *
   * **为什么是一个函数，不是把键扩成 `concept:k1@t3` 的一张平表**：卡 × 时刻是个
   * 乘积，接线层没法预先把它铺平，铺了也要在每次时间轴变动时整张重建。更要紧的是
   * 一个字段一个含义——`cardTextAt(kind, id, null)` 和 `cardTextAt(kind, id, "t3")`
   * 是同一个问题的两次提问，不该是两条代码路径。
   *
   * 接线层用 `model.ts` 的 `versionAt` 实现它。**这一层不许自己再写一遍「往前找
   * 最近一张在场的快照」**：后端 `projection.py` 的 `version_at` 和它是同一套算法，
   * 三处各写一遍就是三处各错一遍。
   */
  cardTextAt: (kind: CardKind, id: string, at: string | null) => string | undefined;
  /**
   * 「时间轴上这一条现在是什么样」。查不到就回 `undefined`（设计文档 §8.8）。
   *
   * **不按 `kind` 挑掉文件夹。** `parentId` 指的永远是一个文件夹（只有文件夹能有
   * 孩子），挑掉之后「上级」那一行就永远显示不出名字，屏幕上只剩一个作者不认识的
   * id。这一层要的是「这条记录现在什么样」，不是「它能不能当对应时间」。
   *
   * **`afterId` 这一层不许自己算**：接线层用 `model.ts` 的 `afterIdOf` 填它。
   * 「同一层里前一个兄弟」那点算术全仓只有一份（`afterIdInGroup`），各族只负责把
   * **自己那一组兄弟**喂进去；判定层一个都不许自己再算一遍。理由和 `cardTextAt`
   * 上面那段一字不差。
   */
  timePoint: (id: string) => TimePointNow | undefined;
  /** 「这张卡的在场区间现在是什么」。查不到就回 `undefined`。 */
  cardExistence: (kind: CardKind, id: string) => CardExistenceNow | undefined;
  /**
   * 「计划树上这一条节点现在是什么样」。查不到就回 `undefined`。
   *
   * 和 `timePoint` 是**两张表，不是一张**：两边的 `parent_id` / `after_id` 键名一样，
   * 存的东西不一样（见 `IdFamily`）。所以这一层没有、也不许有「先查时刻，查不到再查
   * 计划节点」那条路——两族恰好撞上同一个 id 时，那种写法会把一个计划节点显示成一条
   * 时刻的标题，而它安静、不报错、看着还挺像对的。
   *
   * `afterId` 同样不许这一层自己算，理由见上面 `timePoint` 那一段。
   */
  planNode: (id: string) => PlanNodeNow | undefined;
  /** 「这条关系现在是什么样」。查不到就回 `undefined`。 */
  relation: (id: string) => RelationNow | undefined;
  /**
   * 「这根脉络叫什么」。查不到就回 `undefined`。
   *
   * 2026-09-20 补的那一张（作者：「**id 和所属脉络都是乱码**，可能是章的 id，但是给我的
   * 信息为 0」）。`bc3e270` 治了「id」那一半（卡上不摆这条记录自己的 id），**「所属脉络」
   * 那一半他到今天还看得见一串 id**——因为这一层当时没有脉络的名字可查。
   *
   * **是自己一张表，不许并进 `planNode`**：脉络和节点是两族，两族恰好撞上同一个 id 时，
   * 「先查这张、查不到再查那张」会把一根脉络显示成一个节点的标题——不报错、不留痕，
   * 屏幕上那一行看着完全正常（理由与 `IdFamily` 抬头那一段一字不差）。
   */
  storyLine: (id: string) => StoryLineNow | undefined;
  /**
   * 「这张概念卡叫什么」。查不到就回 `undefined`。
   *
   * 同上一张、同一次补上：关系那一族的 `a_id` / `b_id` 存的是**概念卡** id，而这一层
   * 原来手上只有 `cardTextAt`（给的是**描述**，不是标题），所以那两行一直摆着裸 id。
   *
   * **和 `relation` 是两张表**：一张查概念卡、一张查关系卡，各查各的，理由同上。
   */
  concept: (id: string) => ConceptNow | undefined;
  /**
   * 稿子那一族的五张查表（AI 写作工具 `design-proposal-cards.md` §3.2）。一律
   * 「查不到回 `undefined`」，照上面 `timePoint` / `planNode` 的写法。
   *
   * **和上面几张一样是五张表，不是一张**：章、节拍、参考资料、守则、卷各有各的 id 空间，
   * 「先查章，查不到再查节拍」那种写法会把一条节拍显示成一章的标题——不报错、不留痕。
   *
   * `volume` 是 S3 补上的。S1 那会儿这一族没有哪一类要摆「所在卷」那一行，所以
   * `RECORD_ID_LOOKUP` 头上记着「留到第一个真的要摆它的那一步」——`chapter.add` 的卡上
   * 要写「新添一章 · 〈卷名〉」，就是这一步。
   */
  chapter: (id: string) => ChapterNow | undefined;
  beat: (id: string) => BeatNow | undefined;
  material: (id: string) => MaterialNow | undefined;
  writingRule: (id: string) => WritingRuleNow | undefined;
  /**
   * 现在的书名（F 单，`work.title`）。**可缺**：别处早先写下的 `WorkText` 夹具没有它；缺了「书名修改」那一类判「目标已经找不到」，
   * 不是当成空书名去比。接线层（`workTextOf`）总给。
   */
  workTitle?: string;
  volume: (id: string) => VolumeNow | undefined;
  /**
   * 笔记、笔记文件夹（G 单）。查不到回 `undefined`。**可缺**：这两格是 G 单补的，别处早先写下的 `WorkText` 夹具没有它们；缺了就是一条
   * 笔记、一个文件夹都没有（笔记那几类一律判「目标已经找不到」），不是悄悄当成「都在」放行。接线层（`workTextOf`）总给。
   */
  note?: (id: string) => NoteNow | undefined;
  noteFolder?: (id: string) => NoteFolderNow | undefined;
  /**
   * 书里查不到的那个 id，是不是**这条对话里还待处理的提议**新铸出来的那一样（单子 fe-pending-names）：是就回「它提议里写的标题（还没应用）」，
   * 不是回 `undefined`。卡上那几格查书查不到时先问它，问不到才说「书里没有的…」——作者 10-15 贴的那一句里，排在后面的那一条就是同一轮
   * 刚提、还没应用的新节点，「书里没有」读着像指错了。只管**怎么写名字**，判定一概不看它。
   *
   * **可缺**：提议清单那一层（`ChangeListPanel`）按这条对话的清单挂上（`withPendingNames`）；别处、早先写下的夹具没有它，就是一条都没有。
   */
  pendingName?: (id: string) => string | undefined;
  /**
   * 这本书此刻的锁（作者 10-21「锁定」，`lockTouches.ts` 的 `lockStateOf`；书里一把锁都没有是 `null`）。待处理的提议动到锁着的东西：卡上、胶囊上
   * 「应用」「一次同意」灰掉，替 AI 按「应用」的那只手落空，采纳那一道口子也挡（`ChangeListPanel`）。认「动到哪几样」照后端同一张表（`itemLock`）。
   *
   * **可缺**：别处早先写下的夹具没有它，就是一把锁都没有。接线层（`workTextOf`）总给。
   */
  lockState?: LockState | null;
  /**
   * 全局锁定（只读模式）开着没有（作者 10-21，整本书一个开关，`session.globalLock`）。开着时每一条待处理的「应用」都灰（`ChangeListPanel` 的
   * `lockOfItem`，同锁那一套）。**可缺**：别处早先写下的夹具没有它，就是关着。接线层（`workTextOf`）总给。
   */
  globalLock?: boolean;
  /**
   * 拆 / 合那几类要的**整份书稿**：现算「这一章现在是什么结构」（`manuscriptStructure.ts` 的
   * `chapterStructureNow` / `beatStructureNow`），拿去和提议里的 `base` 逐字比。章的正文同样是屏幕上那一份。
   *
   * 这一格是**表，不是查表函数**，和上面几张不同：一份结构要的是整卷的先后、整章的节拍、全书的引用，逐个对象
   * 查一眼拼不出来（同 `UndoWork` 头上那段）。接线层从 `planWork` 与屏幕上的正文拼它，不新取数据。
   */
  manuscript: ManuscriptNow;
  /**
   * 设定卡的分类清单（C2，`planWork.cardCategories`）。「改字段值」（`card.field_values`）和带字段值的「新建设定卡」要问：卡现在的分类
   * 有哪几格字段、各叫什么、选项文字是什么——字段表只挂在分类上（`CardCategory.fields`），卡上存的是分类的**名字**（`ConceptNow.type`）。
   *
   * **可缺，缺了就是一个分类都没有**：这一格是 C2 补的，别处早先写下的 `WorkText` 夹具没有它。没有分类就没有字段，带字段值的那几条一律
   * 落不下去（判「目标已经找不到」）——不是悄悄当成「字段都在」放行。接线层（`workTextOf`）总给。
   */
  cardCategories?: readonly CardCategory[];
  /**
   * 「这张卡在 `at` 那一刻每一格字段解析出来的值」（C2）。只含**写过**的那几格（哪一刻写过都算），每格各自按那一刻取最近一次；没写过的
   * 不在里面。`at` 为 `null` 问的是最初那一份。卡查不到回 `undefined`。
   *
   * 是函数不是表，理由同 `cardTextAt`：卡 × 时刻铺不平。**「往前找最近一次」这一层不许自己再写一遍**：接线层用 `model.ts` 的
   * `fieldValueAt`（和描述快照同一个 `latestVersionKey`，后端 `projection.field_value_at` 同一套）。可缺的理由同 `cardCategories`。
   */
  cardFieldValuesAt?: (kind: CardKind, id: string, at: string | null) => Readonly<Record<string, FieldValue>> | undefined;
  /**
   * 「这一类里分类是这个名字的卡现在有几张」（D，作者 10-14 分类工具）。删分类只对一张卡都没用的分类开放（提议那一刻后端拒了有卡的，
   * 采纳那一刻这里再问一次：后来又挂上了卡就不给采纳）；改名那张卡上说「几张卡跟着改名」。卡上存的是分类的名字（`ConceptNow.type`），
   * 这一层手上没有整张卡表，接线层（`workTextOf`）数好了交过来。**可缺，缺了按 0 张算**：这一格是 D 补的，早先写下的夹具没有它。
   */
  categoryCardCount?: (kind: CardKind, name: string) => number;
  /**
   * 「两端有这张概念卡的关系卡现在有哪几张」（E 单，删概念卡）：外键会连带删掉的就是它们。两处问它：判定那一层拿它和提议那一刻记下的那几张比
   * （不一样就算已变，`assessCardRemove`），live 里那几行跟着罩红（`liveTarget.ts` 的 `cascadeOf`）。这一层没有整张关系卡表，接线层
   * （`workTextOf`）数好了交过来。**可缺，缺了就是一张都没有**（不是当成「和提议那一刻一样」放行）：这一格是 E 单补的，早先写下的夹具没有它。
   * 卡面上「连带删掉几张、各是哪几张」照提议那一刻记下的写（`conceptRemoveFace`），不问它。
   */
  conceptRelations?: (conceptId: string) => readonly string[];
  /**
   * 「把这个分类的字段表 / 这条线的节点模板换成 `fields`，按现在的书会清掉多少值」（EXP-BATCH4 P2，合同 `contracts/field-drop.json` 的 `settingsImpact`）：
   * 「改分类的设置」「改故事线的设置」卡上那一句「采纳后 会清掉 N … 上的值」照它说。回的是 `POST …/fields-impact` 原样的回包（同提议时记进 `base.impact`
   * 的那一种形状，采纳那一刻后端判 409 用的同一个函数算的），还没问回来是 `undefined`、问不到是 `null`——这两种都先不说那一句。这一层问不了后端，
   * 接线层（`workTextOf`，`settingsDropImpact.ts`）问好了交过来。~~读 `base.impact`~~：那是提议那一刻冻住的，作者之后又填的值卡上不提。
   * **可缺，缺了才照 `base.impact` 说**：这一格是 P2 补的，早先写下的夹具没有它；接线层一定给。
   */
  settingsDropImpact?: (kind: "card_category.settings" | "story_line.settings", id: string, fields: readonly FieldDef[]) => unknown;
  /**
   * 一组兄弟现在的先后（id，从前到后）：采纳「插在 X 后面」那几类时，同一个锚点后面前面几张卡建出来的那几行要跳过去（`afterEarlierCards`，
   * EXP-BATCH4 P5）。这一层没有兄弟顺序（`model.ts` 的 `afterIdOf` 那一段），接线层（`workTextOf`）照屏幕上那一份书排好交过来。查不到那一组回
   * `undefined`。**可缺**：早先写下的夹具没有它，缺了就照锚点紧后面（P5 之前那样）。
   */
  siblingIds?: (group: InsertGroup) => readonly string[] | undefined;
  /**
   * 「删掉这个时间点 / 连内容删掉这个文件夹，会带走什么」（EXP-BATCH4 单 18 · P1）：按现在的书现算，同作者自己在时间轴里删时那个确认框（`timeDelete.ts`
   * 的 `timeDeleteImpact`，一把尺 `timeDeleteAccount`）。「删时间点」那张卡上的几行（`timeRemoveFace`）、时间轴影子里文件夹里那几行跟着罩红
   * （`liveTarget.ts` 的 `cascadeOf`）照它说。这一层没有整张时间轴、计划节点、卡片表，接线层（`workTextOf`）算好了交过来。查不到回 `undefined`。
   * **可缺，缺了卡上只写「整条 → 删除」**（P1 之前那样）：早先写下的夹具没有它；接线层一定给。
   */
  timeDelete?: (id: string) => TimeDeleteImpact | undefined;
  /**
   * 「把时间点 `id` 挪到 `parentId` 底下、排在 `afterId` 后面，会让哪几张卡的在场区间颠倒」（EXP-BATCH3 单 10 那一种，H1 跟进单
   * order-fe-standin-needs-author）：全自动替身拍板之前先说给它听这一条要作者自己定（`agent/needsAuthor.ts`）。按现在的书现算（`timeMove.ts` 的
   * `invertedAfterMove`，判据同后端），接线层（`workTextOf`）给；落点算不出来回 `null`。**可缺**：缺了就不说（真去挪的那一下照旧问后端、那只手照它挡）。
   */
  timeMoveInverts?: (id: string, parentId: string | null, afterId: string | null) => readonly InvertedCard[] | null;
};

/** 「插在谁后面」那几类的一组兄弟（同一组里的才排在一起）：`siblingIds` 按它找、`insertOf` 认出一条新增落在哪一组。 */
export type InsertGroup =
  | { of: "chapters"; volumeId: string | null }
  | { of: "timeNodes"; parentId: string | null }
  | { of: "planNodes"; lineId: string; parentId: string | null }
  | { of: "materials" }
  | { of: "beats"; chapterId: string }
  | { of: "storyLines" }
  | { of: "volumes" }
  | { of: "cardCategories"; cardKind: CardKind };

/**
 * 一章现在的样子。
 *
 * **不含正文**：正文在上面 `chapters` 那张平表里（屏幕上那一份，含没落盘的草稿），
 * 这一张说的是「章这条记录」——标题、卷、同组顺序，以及撤回「新添一章」要问的那两件事。
 *
 * `afterId` 这一层同样不许自己算：接线层用 `model.ts` 的 `chapterAfterIdOf` 填它，
 * 理由和 `timePoint` 上面那一段一字不差。
 */
export type ChapterNow = {
  id: string;
  title: string;
  /**
   * 卡上怎么叫这一章：「第3章 青绫纸」（`model.ts` 的 `chapterLabel`，和「过程」里同一个说法）。没给就用 `title`——
   * 这一格只管显示，判定一律不读它。
   */
  label?: string;
  /** `null` 是卷外那一组，是真值，不是「没查到」。 */
  volumeId: string | null;
  /** 同卷那一组里排在它前面的那一章；`null` 是排在这一组的最前。见 `chapterAfterIdOf`。 */
  afterId: string | null;
  /** 同卷那一组的完整顺序，含它自己。 */
  siblings: string[];
  /** 这一章底下还有没有节拍。撤回「新添一章」要求级联为空（§5.2）。 */
  hasBeats: boolean;
  /**
   * 本章全部节拍的完整顺序（按 `position`）。S4 补的：`beat.add` 判「范围和现有节拍重不重叠」
   * 要把本章每一条都查一遍，而一条要新添的节拍还不在书里，没有 `BeatNow.siblings` 可借。
   * 每一条长什么样仍旧去 `beat(id)` 查——这里只答「本章有哪几条」，理由同「是五张表，不是一张」。
   */
  beats: string[];
  /** 有没有引用的任何一端落在这一章。同上。 */
  hasTextRefs: boolean;
  /**
   * 这一章现在的章纲（提议卡 fe-newkinds 的 `chapter.outline` 要比它）。**屏幕上那一份**——作者刚在大纲页敲进去、还压在合并器
   * 里的也算，同 `chapters` 那张正文表的口径。空串就是「还没写」（`Chapter.outline`）。
   */
  outline: string;
};

/**
 * 一条节拍现在的样子。键照 `design.md §6.1.0` 那张 `BeatRow`，**范围是两个数不是一个
 * 对象**：payload 里就是 `rangeStart` / `rangeEnd` 两格，两边同名才比得上。
 *
 * 两头同为 `null` 是「还没定范围」——那是真值（作者取了名字还没写），不是「没查到」。
 */
export type BeatNow = {
  id: string;
  chapterId: string;
  title: string;
  rangeStart: number | null;
  rangeEnd: number | null;
  color: string;
  tailFollowing: boolean;
  /** 本章那一组里排在它前面的那一条；`null` 是排在最前。 */
  afterId: string | null;
  /** 本章全部节拍的完整顺序，含它自己。`beat.move` 的请求体要的就是这一串。 */
  siblings: string[];
};

/**
 * 一条笔记现在的样子（G 单，作者 10-15「建议做的全做」）。没有标题（正文第一行就是），没有位置：列表按最后修改时间排（`updatedAt`），
 * 所以撤回删笔记要连两个时间一起放回去，它才回到原来的位置。
 */
export type NoteNow = { body: string; folderId: string | null; createdAt: string; updatedAt: string };

/** 一个笔记文件夹现在的样子：名字、挂在哪个文件夹底下（`null` = 最外层）。同一层按名字排，没有手排的位置。 */
export type NoteFolderNow = {
  title: string;
  parentId: string | null;
  /** 里面直接放着几条笔记、几个子文件夹（删文件夹只对空的开放，CONTROL 定）。 */
  notes: number;
  folders: number;
};

/** 一份参考资料现在的样子。 */
export type MaterialNow = {
  id: string;
  title: string;
  useWhen: string;
  body: string;
  /** 参考资料只有一组，没有分组一说；`null` 是排在最前。 */
  afterId: string | null;
};

/**
 * 一卷现在的样子。~~**只有名字**~~：这一族原来拿它做两件事——把「所在卷」那一格的 id 翻成卷名，以及回答「这一卷还在不在」
 * （`chapter.add` 判 `missing`）；提议卡 fe-newkinds 接上卷那四类和卷纲之后，多要卷纲、全书卷的先后和卷里有几章。
 *
 * 卷内那一组章的先后**不在这里**：那是 `ChapterNow.siblings` 的事。两张表各答各的，
 * 理由同上面「是五张表，不是一张」那一段。
 */
export type VolumeNow = {
  id: string;
  title: string;
  /** 卷纲，屏幕上那一份（同 `ChapterNow.outline`）。`volume.outline` 比它。 */
  outline: string;
  /** 全书卷那一组里排在它前面的那一卷；`null` 是排在最前。换算只有 `model.ts` 一份（`afterIdByPosition`）。 */
  afterId: string | null;
  /** 全书卷的完整顺序，含它自己。`volume.move` 的请求体要的就是这一串。 */
  siblings: string[];
  /** 这一卷里现在有几章。删卷只删空卷（后端 `delete_volume`），`volume.remove` 与撤回「卷新增」都要问它。 */
  chapterCount: number;
};

/**
 * 一根脉络现在的样子。~~**只有名字**~~：原来拿它做的唯一一件事，是把「所属脉络」那一格的 id 翻成作者认得的字；提议卡
 * fe-newkinds 接上故事线那四类之后，多要颜色、全书线的先后和线下有几个节点。
 */
export type StoryLineNow = {
  id: string;
  title: string;
  color: string;
  /** 全书线那一组里排在它前面的那一条；`null` 是排在最前。 */
  afterId: string | null;
  /** 全书线的完整顺序，含它自己。`story_line.move` 的请求体要的就是这一串。 */
  siblings: string[];
  /**
   * 这条线下现在挂着几个计划节点。**删线会连节点一起删**（后端 `delete_story_line`），所以 `story_line.remove` 线下有节点
   * 就不给采纳、撤回「故事线新增」线下挂了节点就撤不回（be 接口说明 §2）。
   */
  nodeCount: number;
  /**
   * 作用描述（C2 B 步）。「改故事线的设置」（`story_line.settings`）比它。**可缺，缺了就是空串**：这一格是 B 步补的，别处早先写下的
   * 夹具没有它。接线层（`workTextOf`）总给。
   */
  description?: string;
  /**
   * 节点模板（C2 B 步，`StoryLine.fields`）。改节点字段值（`plan.node.fields` 的 `values`）、带字段值的新添节点按它认那几格在不在、
   * 值合不合；「改故事线的设置」比它。**可缺，缺了就是没有模板**（同 `WorkText.cardCategories` 的口径：没有模板，带字段值的那几条一律
   * 落不下去，不是当成「字段都在」放行）。
   */
  fields?: readonly FieldDef[];
};

/**
 * 一张概念卡现在的样子：名字（关系那两端要的就是「它叫什么」）和分类（作者 10-06，可空 = 未分类；「改分类」那一类 `card.fields`
 * 拿它比漂移）。描述不在这里——那是 `cardTextAt` 的事，两样是两个问题。
 *
 * `aliases`（E 单，作者 10-15「建议做的全做」）：别名，「改别名」那一条（`card.fields` 的 `aliases`）拿它比漂移、卡上摆前后。**可缺，缺了
 * 就是没有别名**：这一格是 E 单补的，别处早先写下的夹具没有它。接线层（`workTextOf`）总给。
 */
export type ConceptNow = { id: string; title: string; type: string; aliases?: readonly string[] };

/** 一条写作守则现在的样子。`enabled` 撤回「加进守则」时要问（§5.2）。 */
export type WritingRuleNow = { id: string; text: string; enabled: boolean; scope: RuleScope[] };

/** 时间轴上一条现在的样子。 */
export type TimePointNow = {
  id: string;
  /**
   * 时间点还是分组。**只有分组能挂下级**（后端 `timeline._validate_parent`），落点那一道门（`landingExists`）要问它
   * （单子 fe-deferred-batch 第 4 条）。~~不带 kind~~：一条 `parent_id` 指到时间点的老提议判成能应用，作者一点就 422。
   */
  kind: "point" | "folder";
  title: string;
  description: string;
  /** 它挂在谁底下；`null` 是顶层。 */
  parentId: string | null;
  /** 同一层里排在它前面的那个兄弟；`null` 是「排在这一层的最前」。见 `afterIdOf`。 */
  afterId: string | null;
  /**
   * 直接挂在它底下的有几个（H 单：解散分组那张卡说「里面 N 个接到它原来的位置」）。**可缺**：早先写下的夹具没有它，缺了就退回提议那一刻
   * 记下的那一份（`base.childIds`）。接线层（`workTextOf`）总给。
   */
  childCount?: number;
};

/**
 * 计划树上一条节点现在的样子。
 *
 * `lineId` 不是可有可无的一格：计划树的「同一层」是**脉络 + 上级**两件事一起说的，
 * 比时间轴多一维。少了它，一个指着别根脉络的 `after_id` 会被判成落得下去。
 */
export type PlanNodeNow = {
  id: string;
  lineId: string;
  title: string;
  body: string;
  /** 它挂在谁底下；`null` 是这根脉络的顶层。 */
  parentId: string | null;
  /** 同一层里排在它前面的那个兄弟；`null` 是「排在这一层的最前」。见 `afterIdOf`。 */
  afterId: string | null;
  /**
   * 它现在的对应正文，按第几处排（对应正文那三类判定要问：那一段还在不在、现在是什么样）。接线层从 `planWork` 原样递，
   * 这一层不排序、不改。
   */
  textRefs: readonly TextRef[];
  /** 它自己的对应时间（时间轴上一个时间点的 id；`null` = 没指定）。「改时间」那一类（`plan.node.fields`，作者 10-07）比它。 */
  timePointId: string | null;
  /**
   * 字段值（C2 B 步，`PlanNode.fieldValues`，不随时间；没填的格子没有键）。「改字段值」（`plan.node.fields` 的 `values`）比它。
   * **可缺，缺了就是一格都没填**（理由同 `StoryLineNow.fields`）。
   */
  fieldValues?: Readonly<Record<string, FieldValue>>;
};

/** 一条关系现在的样子。**两端存的是概念卡的 id**，不是时刻、也不是计划节点。 */
export type RelationNow = {
  id: string;
  aId: string;
  bId: string;
  /** 分类（作者 10-06 起；可空 = 未分类）。 */
  type: string;
  /** 线上的字（作者 10-06 起；~~原来是 `type`~~）。 */
  value: string;
  directed: boolean;
  description: string;
  /** 别名（E 单）。可缺的理由同 `ConceptNow.aliases`。 */
  aliases?: readonly string[];
};

/**
 * 一张卡的在场区间现在的样子。两端都是时刻 id。
 *
 * **`null` 是真值，不是「没查到」**：`existsFrom: null` 是「从头就在」，
 * `existsUntil: null` 是「一直在」。查不到那张卡是 `cardExistence` 回 `undefined`。
 */
export type CardExistenceNow = { existsFrom: string | null; existsUntil: string | null };

/** 锚点在当前正文里的一处命中，`before` / `after` 是给作者认位置的上下文。 */
export type Occurrence = {
  index: number;
  start: number;
  before: string;
  after: string;
};

/** 采纳这一条要往哪里写什么。执行归面板，这里只把它算出来。 */
export type ChangeApply =
  /**
   * `edits`：这一笔改在这一章的哪儿（旧正文的坐标，`text` 就是旧正文照它改完的样子；EXP-BATCH17「单 36 补」）。提议知道插在哪一段后面、换掉了哪几段，
   * 撤回知道采纳时写进去的那一截在哪——交上去节拍范围照位置挪（`manuscript.ts` 的 `shiftBeatRangesAtEdits`），不再只比两份整章。不给就照旧比整章。
   */
  | { to: "chapter"; chapterId: string; text: string; edits?: readonly TextEdit[] }
  | { to: "node"; nodeId: string; body: string }
  /**
   * `at` 是**这一笔往哪一刻写**：`null` 写初始那一份，否则写那一刻自己的那一份
   * （那一刻还没有自己的版本就在那一刻立一份新的）。它跟着 agent 提议时说的
   * `base.at` 走，**不跟着「作者现在停在哪一刻」走**。
   */
  | { to: "card"; cardKind: CardKind; id: string; at: string | null; description: string }
  /**
   * 结构族的五条。**这里存的是 `afterId`，不是 `position`**：判定层没有兄弟顺序，
   * 也不许有（`model.ts` 的 `afterIdOf` / `positionAfter` 那一段）。换成槽号是接线层
   * 采纳那一刻的事——那时候它手里才有当前的 `timeNodes`。
   */
  | {
      to: "timePointAdd";
      /**
       * 提议里就铸好的那个 ULID（后端 `propose_time_point_add` 的 payload），
       * **没铸就是 `null`**——接线层拿到 `null` 才自己铸一个。给了就得照着它建，
       * 理由和 `planNodeAdd` 那个 `id` 一字不差：同一轮里 agent 接着提「把刚才那一刻
       * 的描述改成…」，指名道姓就是提议里的那个 id；这一层另铸一个，后面那条提议会
       * 落到一个不存在的时刻上，而且是安静地落空。
       *
       * **它可空、`planNodeAdd.id` 必填，是故意的，不是漏了。** 两侧共读的
       * `contracts/structural-change-cases.json` 里五条 `add/*` 的 payload 一个 `id`
       * 都没有，叠出来的记录里也没有——「payload 里没有 id」在那张表上仍然是一条
       * **成形**的 `time.point.add`。这一侧单方面把它判成 `unrecognised`，是和那张表
       * 分家，代价是作者屏幕上已经摆着的提议凭空消失。`plan.node.add` 没有这个包袱：
       * 它这一单才出生，从来没有过不带 id 的形状，所以那一边收得紧。
       */
      id: string | null;
      parentId: string | null;
      afterId: string | null;
      title: string;
      description: string;
    }
  /** `patch` 直接就是 `session.updateTimeNode` 的第二个实参：没给的键不写。 */
  | { to: "timePointEdit"; id: string; patch: { title?: string; description?: string } }
  | {
      to: "timePointMove";
      id: string;
      parentId: string | null;
      afterId: string | null;
      /**
       * 撤回那一次挪时才有（`assessUndo` 照采纳记录的 `swapped` 给，EXP-BATCH3 单 10 · T6，CONTROL 11-05）：采纳那一下当场对调了哪几张卡。挪回去时
       * 问出来会颠倒的正好是这几张，就照它带 `confirmInverted`、不再弹框（对调回去就是原来的区间）；不一样、或者老记录没有这一格，照常弹框。
       */
      swapped?: readonly SwappedCard[];
    }
  | { to: "timePointRemove"; id: string }
  /** 同上，`patch` 就是 `session.setCardExistence` 的第三个实参。`null` 是「这一头不设限」。 */
  | {
      to: "cardExistence";
      cardKind: CardKind;
      id: string;
      patch: { existsFrom?: string | null; existsUntil?: string | null };
    }
  /**
   * 计划树那三条。**这里存的同样是 `afterId`，不是 `position`**，理由和上面时刻那一段
   * 一字不差；换成槽号是接线层采纳那一刻的事。
   *
   * `id` 是**提议里就铸好的那个 ULID**（后端 `propose_plan_node_add` 的 payload），
   * 接线层照着它建，不另铸一个：同一轮里 agent 常常接着提「把刚才那个节点的正文改成
   * …」，那一条指的就是这个 id。接线层换一个，第二条提议就落到一个不存在的节点上，
   * 而且是安静地落空。
   */
  | {
      to: "planNodeAdd";
      id: string;
      lineId: string;
      parentId: string | null;
      afterId: string | null;
      title: string;
      body: string;
      /**
       * 新节点的字段值（C2 B 步：`propose_plan_node` 的 add 带了 `fields`，payload 多一格 `values`，字段 id → 值，只有填了的格子）。提议里
       * 没有这一格就不在这里。采纳时随建节点那一笔一起发（`session.insertPlanNode` 第 6 个参数）；**不进采纳记录**（合同 `planNodeAdd`
       * 的键集合没有它），撤回删节点连它一起删。
       */
      values?: Record<string, FieldValue>;
    }
  | { to: "planNodeRemove"; id: string }
  /**
   * 挪一个节点连同整棵子树（作者 10-07：缩进、提级、挪到别的上级或别的线）。~~同级挪动：`parentId` 不在里面——这一族的移动只改「排在
   * 谁后面」~~：新形状三格都带，跨层、跨线一笔（`POST /plan-nodes/{id}/move`）。**老提议**（payload 只有 `after_id`）照旧是同一条线、
   * 同一个上级底下换先后——判定那一层把它现在那条线、那个上级填进来，接线层不再分两种。
   */
  | { to: "planNodeMove"; id: string; lineId: string; parentId: string | null; afterId: string | null }
  /**
   * 原地改一个计划节点的标题 / 对应时间（`plan.node.fields`，第 45 类，同 `card.fields` 的路子）。`patch` 原样是提议的 payload（只含
   * 要改的那一格），撤回时是采纳记录的 `before`（同一组键）。`timePointId: null` 是「清掉」。
   */
  | { to: "planNodeFields"; id: string; patch: PlanNodeFieldsPatch }
  /** 关系新增。`id` 是提议里铸好的那个，理由和 `planNodeAdd` 一字不差。 */
  | {
      to: "relationAdd";
      id: string;
      aId: string;
      bId: string;
      /** 分类，可空（作者 10-06：未分类）。 */
      type: string;
      /** 线上的字，可空。迁移之前记下的老提议 payload 里没有这一格：照迁移的规矩读（`type` 就是线上的字，见 `assessRelationAdd`）。 */
      value: string;
      directed: boolean;
      description: string;
      /**
       * 最初那一份的字段值（C2 B 步：`propose_relation` 的 add 带了 `fields`，payload 多一格 `values`，同 `cardAdd` 那一格）。提议里没有
       * 就不在这里；采纳时随建关系那一笔一起发（`POST /relations` 的 `fieldValues`），不进采纳记录。
       */
      values?: Record<string, FieldValue>;
    }
  | { to: "relationRemove"; id: string }
  /**
   * 删一张概念卡（`card.remove`，E 单，作者 10-15「建议做的全做」）：外键连带删掉的那几张关系卡一起记进墓碑，撤回照它整套放回。~~采纳带墓碑
   * （`?tombstone=1`）、走接线层~~：这一类搬到了后端（采纳搬到后端第 1 批，`adoptRemote.ts`），判定照旧交出这一种写法，写在后端。**和
   * `UndoApply.cardRemove` 不是一条路**：那一条是撤回「概念新增」，不要墓碑。不另弹确认框，同「关系删除」的采纳——卡面上已经写清连带删几张、
   * 正文里还有几处出场。
   */
  | { to: "conceptRemove"; id: string }
  /**
   * 原地改一张设定卡的几格（`card.fields`）：分类、关系的值，换分类带出来的模板正文在同一条里（`patch.description`，写「最初那一份」）；
   * E 单起还有改名、别名、关系两端、方向（见 `CardFieldsPatch`）。
   * `patch` 原样是提议的 payload（只含要改的键），撤回时是采纳记录的 `before`（同一组键）。接线层照原样写：**不再套一遍模板**——
   * 后端记提议时已经按规矩套好了，提议里的正文就是要写进去的那一份。
   */
  | { to: "cardFields"; cardKind: CardKind; id: string; patch: CardFieldsPatch }
  /**
   * 从某一刻起改一张设定卡的几格字段值（`card.field_values`，第 46 类，C2）。`at` 是**往哪一刻写**：`null` 写最初那一份，否则写那一刻
   * 自己的那几格——跟着提议说的那一刻走，不跟作者停在哪一刻（同 `card` 那一支）。`values` 原样是提议的 payload（字段 id → 值，存 id；
   * 空值 = 从这一刻起清掉），后端采纳绑定比的就是 `application.after == payload.values`，这一层不补、不规整。
   */
  | { to: "cardFieldValues"; cardKind: CardKind; id: string; at: string | null; values: Record<string, FieldValue> }
  /**
   * 稿子那一族。**`chapterId` 取自 `payload`，不是 `target`**：后端的采纳绑定拿
   * application 的字段和 payload 的**同名**字段逐个比（`change_set.py` 的
   * `update_status`），两处读的必须是同一格。
   *
   * 写的是 `session.renameChapter`，它自己会再规整一次标题；payload 里那个已经是
   * 规整过的（后端 `propose_chapter_rename` 提议时就过了 `normalize_chapter_title`），
   * 所以那一次是空操作——这正是合同要的「写进去的字和 payload 一字不差」。
   */
  | { to: "chapterRename"; chapterId: string; title: string }
  /**
   * 改一份参考资料。`patch` **原样是 `payload.after`**，只含真的要改的那几个键——后端采纳
   * 绑定比的就是 `application["after"] == payload["after"]`（`change_set.py` 的
   * `update_status`），补全成两个键那一笔当场 422。就算绕过去了，补全在屏幕上也会长成
   * 「一条只改使用提示的提议，把作者写的正文也重写了一遍」。
   */
  | { to: "materialEdit"; materialId: string; patch: MaterialEditPatch }
  /**
   * 参考资料挪 / 删（H 单）。挪：排到 `afterId` 后面（`null` = 最前），整串先后在执行层现算（同 `volumeMove`）。删：直接删（参考资料没有
   * 墓碑），撤回照采纳记录建回来（`UndoApply` 的 `materialRestore`）。~~删参考资料只在撤回里出现~~——那时十五类里没有 `material.remove`，
   * H 单起有了，这一支搬到这里（判据照旧是「这一类是不是一条提议」）。
   */
  | { to: "materialMove"; materialId: string; afterId: string | null }
  | { to: "materialRemove"; materialId: string }
  /*
    笔记、笔记文件夹那 8 类（G 单，作者 10-15「建议做的全做」）。id 一律是后端提议那一刻铸好的（新建那两类），这一层不重铸——理由同
    `materialAdd`：另铸一个，后端采纳绑定当场 422；撤回也按记录里那个 id 去删。写进去走作者界面同一套（`session` 的笔记那几个写法）。
    撤回删笔记另有一支（`UndoApply` 的 `noteRestore`）：要连两个时间一起放回去。
  */
  | { to: "noteAdd"; noteId: string; folderId: string | null; body: string }
  /** `updatedAt`：只有撤回带——照原文写回去，连最后修改时间（笔记按它排，记成现在它就跳到最前面，不是原样）。 */
  | { to: "noteEdit"; noteId: string; body: string; updatedAt?: string }
  | { to: "noteMove"; noteId: string; folderId: string | null }
  | { to: "noteRemove"; noteId: string }
  | { to: "noteFolderAdd"; folderId: string; title: string; parentId: string | null }
  | { to: "noteFolderRename"; folderId: string; title: string }
  | { to: "noteFolderMove"; folderId: string; parentId: string | null }
  | { to: "noteFolderRemove"; folderId: string }
  /**
   * 加一条写作守则。
   *
   * **三格都是承重的**：`ruleId` 是后端提议那一刻铸好的，不许前端重铸（`design.md §10`）
   * ——铸一个新的，后端绑定比 `application["ruleId"] != payload["ruleId"]` 当场 422；
   * 就算绕过去了，撤回也按记录里那个 id 去删，删的是一条根本不存在的守则。
   * `sourceItemId` 是这条**变更条目**的 id，落进 `WritingRuleCreate.sourceChangeItemId`
   * ——它是「AI 提的这一条」和「作者自己在守则页写的那一条」唯一的分别。
   */
  | { to: "writingRuleAdd"; ruleId: string; text: string; scope: RuleScope[]; sourceItemId: string }
  /**
   * 改一条守则的一格（F 单，`writing.rule.edit`）：正文或启用。走作者在守则页用的那一个写法（`session.updateWritingRule`）；撤回同一条路
   * 写回采纳那一刻的那一格，**连「改的时刻」一起**（`updatedAt`，只有撤回给）：`PATCH` 不给它就刷成撤回那一刻，作品回不到原样（同 G 单
   * 撤回改笔记正文那一路，all-kinds 逐字段比出来的）。
   */
  | { to: "writingRuleEdit"; ruleId: string; patch: WritingRuleEditPatch; updatedAt?: string }
  /** 删一条守则（F 单，`writing.rule.remove`）；撤回「加进写作守则」也是它（原来只在撤回里出现，见 `UndoApply` 那一段删线）。 */
  | { to: "writingRuleRemove"; ruleId: string }
  /** 改书名（F 单，`work.title`）：走顶栏书名那一个写法（`session.setWorkTitle`）；撤回同一条路写回采纳那一刻的书名。 */
  | { to: "workTitle"; title: string }
  /**
   * 新添一章。**六格逐个承重**：后端采纳绑定拿 application 的这六格和 payload 的**同名**
   * 字段逐个比（`change_set.py` 的 `update_status`），差一格当场 422。
   *
   * **存的是 `afterId`，不是 `position`**，同上面时刻与计划树那两段：判定层没有兄弟顺序，
   * 也不许有。换成槽号是接线层采纳那一刻的事，走 `model.ts` 的 `chapterPositionAfter`
   * ——**按卷分组**，因为 `Chapter.position` 是卷内序号、每卷从 0 重新数。
   *
   * `chapterId` 是后端提议那一刻铸好的，接线层照着它建、**不重铸**（`design.md §10`）：
   * 另铸一个，绑定当场 422；就算绕过去了，撤回也按记录里那个 id 去删，删的是一条根本
   * 不存在的章。
   */
  | {
      to: "chapterAdd";
      chapterId: string;
      volumeId: string | null;
      afterId: string | null;
      title: string;
      text: string;
      outline: string;
    }
  /**
   * 删一章。两条路走到它：采纳一条「删章」（第 4 类，提议卡 S6），和撤回一条「新添一章」
   * （§5.2：撤回一条新增就是删掉它）。
   *
   * 摆在 `ChangeApply` 上而不是 `UndoApply` 上，和 `writingRuleRemove` 正好相反：删章
   * **是**十六类里的一类。~~两条路的分别由接线层看 `echo.tombstone` 决定~~：采纳那一条搬到了后端（采纳搬到后端第 1 批：
   * 删章影响框在调后端之前问，墓碑后端要），接线层只剩撤回一条新增这一条，不要墓碑、不弹框。删守则不是任何一类提议，
   * 所以它只能待在 `UndoApply` 上。
   */
  | { to: "chapterRemove"; id: string }
  /**
   * 新参考资料。五格同样逐个承重（绑定比 `materialId` / `title` / `body` / `useWhen` /
   * `afterId`），`materialId` 是后端铸好的，理由与 `chapterAdd` 一字不差。
   *
   * `afterId` → 槽号的换算走 `model.ts` 的 `positionAfterByPosition`：参考资料全书一组、
   * 按 `position` 排，没有分组这一维。
   */
  | {
      to: "materialAdd";
      materialId: string;
      afterId: string | null;
      title: string;
      body: string;
      useWhen: string;
    }
  /**
   * 新建一张设定卡（第 16 类 `card.add`，be `6c0cc38` 提的那一头）。
   *
   * **这一类的 payload 是 snake_case，和另外十五类都不一样**：它由 `propose_card` 的
   * `add` 那一支直接 `append_item` 写下，没经过 `propose_*` 那套换名
   * （`agent.py` 的 `propose_card_tool`：`{id, title, type, description, exists_from,
   * exists_until}`）。所以这一条的 `assess` 读的是 `payload.id` / `payload.type` /
   * `payload.exists_from`——**不是** `cardId` / `cardType` / `existsFrom`。后端采纳绑定
   * 比的也正是这几格（`change_set.py`：`application["cardId"] != payload.get("id")`、
   * `application["cardType"] != payload.get("type")`、`title` 逐格比），两处读的必须是
   * 同一格。照另外十五类那样写驼峰，读出来全是 `undefined`，整条判成「我暂时不认识」。
   *
   * `cardKind` 恒 `"concept"`：`propose_card` 建的只有概念卡（`target` 就是
   * `{kind: "concept", id}`），后端 `_validate_application` 对这一类单查一道
   * `application["cardKind"] != "concept"`。这一端照 `target` 读、并且只认这一个值
   * ——写死成常量的话，一条 `target.kind` 是 `relation` 的畸形提议会被悄悄当成概念卡。
   *
   * **`afterId` 恒 `null`，而且这不是偷懒**：设定卡没有作者可见的顺序——`Concept` 上
   * 没有 `position`（`api/schema.ts`），`POST /concepts` 也不收，payload 里压根没有这
   * 一格。合同的键集合里留着它（`contracts/change-applications.json` 的 `kinds.cardAdd`，
   * 后端 `APPLICATION_FIELDS` 同），所以记录里照记；后端那一头**不拿它和 payload 比**
   * （`cardAdd` 那一支只比 `cardId` / `cardType` / `title` / `cardKind`）。它也因此
   * **不上卡面**：屏幕上摆一行永远是「（无）」的「排在谁后面」，是在说一件不存在的事。
   */
  | {
      to: "cardAdd";
      cardKind: CardKind;
      cardId: string;
      cardType: string;
      title: string;
      description: string;
      existsFrom: string | null;
      existsUntil: string | null;
      afterId: string | null;
      /**
       * 最初那一份的字段值（C2：`propose_card` 的 add 带了 `fields`，payload 多一格 `values`，字段 id → 值）。提议里没有这一格就不在这里
       * ——一张不带字段值的新卡和从前一模一样。采纳时随建卡那一笔一起发（`POST /concepts` 的 `fieldValues`）；**不进采纳记录**（合同
       * `cardAdd` 的键集合没有它），撤回删卡连它一起删。
       */
      values?: Record<string, FieldValue>;
    }
  /**
   * 新添节拍。**八格逐个承重**（绑定比 `beatId` / `chapterId` / `afterId` / `title` /
   * `rangeStart` / `rangeEnd` / `color` / `tailFollowing`），`beatId` 是后端铸好的，理由与
   * `chapterAdd` 一字不差。
   *
   * **范围是两个数，不是一个对象**：payload 里就是 `rangeStart` / `rangeEnd` 两格，这一层
   * 照 payload 原样交出去。写入口 `BeatBody` 收的是 `range: {start, end} | null`，那一道
   * 转换是接线层的事（同 `afterId` → 槽号，也在那一层做一次）——转换漏掉，请求体里就没有
   * `range` 这一格，服务端照缺省建一个「还没定范围」的节拍，而且不报错。
   *
   * `afterId` 在这一类里是**节拍 id**，槽号按**本章那一组**换（`positionAfterByPosition`）。
   */
  | {
      to: "beatAdd";
      beatId: string;
      chapterId: string;
      afterId: string | null;
      title: string;
      rangeStart: number | null;
      rangeEnd: number | null;
      color: string;
      tailFollowing: boolean;
    }
  /**
   * 改一个节拍的范围。两头同为 `null` 是「清掉范围」。范围仍是两个数，理由同 `beatAdd`。
   *
   * 走的是**单个节拍**那一条写（`PATCH /beats/{id}`），不是整章那一组（`design.md §6.1.8`
   * 第 1 条）。撤回写回旧范围也走这一支。
   */
  | { to: "beatRange"; beatId: string; rangeStart: number | null; rangeEnd: number | null }
  /**
   * 改节拍的一格（H 单，`beat.fields`）：名字、颜色、「跟着正文长」三格里的一格（一条提议只改一格）。写进去走作者在节拍上用的那三个写法
   * （`renameBeat` / `setBeatColor` / `setBeatTailFollowing`），只写 `patch` 里那一格。撤回写回采纳记录的 `before`，走的也是这一支。
   */
  | { to: "beatFields"; beatId: string; patch: BeatFieldsPatch }
  /**
   * 时间轴分组（H 单）。新建：id 是后端提议那一刻铸的（理由同 `timePointAdd`），`afterId` → 槽号在执行层换；建好再写名字和说明（同
   * `timePointAdd` 那两笔）。解散：只拿掉分组，里面的接到它原来的位置（`session.dissolveFolder`，同作者在时间轴上点「解散」）。撤回
   * 解散走 `UndoApply` 的 `timeFolderRegroup`。
   */
  | { to: "timeFolderAdd"; folderId: string; parentId: string | null; afterId: string | null; title: string; description: string }
  | { to: "timeFolderDissolve"; folderId: string }
  /**
   * 删一个节拍。两条路走到它：采纳一条「删节拍」（第 8 类，S6，带墓碑）、撤回一条「新添节拍」
   * （§5.2，不带）。删节拍没有影响确认框：它不连带删任何东西（`delete_beat` 不动引用）。
   *
   * 摆在 `ChangeApply` 上的理由与 `chapterRemove` 一字不差，判据是「这一类是不是一条提议」。
   */
  | { to: "beatRemove"; id: string }
  /**
   * 挪一章。三格就是 payload 那三格，`volumeId` 为 `null` 是卷外那一组、`afterId` 为 `null`
   * 是那一组的最前。撤回写回原处也走这一支（`afterId` 取记录里 `before.siblings` 上它前面那一章）。
   *
   * **存的是 `afterId`，不是整组顺序**，同上面时刻与计划树的挪动：判定层没有兄弟顺序，也不许
   * 有。写入口 `PUT /chapters/{id}/location` 要的是**目标组完整的新顺序**，那一份由接线层从当前
   * 作品现拼（现有那一组去掉它、插在 `afterId` 后）——只发挪动的那一章，服务端当场 422。
   */
  | { to: "chapterMove"; chapterId: string; volumeId: string | null; afterId: string | null }
  /**
   * 挪一个节拍，只在本章里挪（`beat.move` 不换章）。`afterId` 为 `null` 是本章最前。
   *
   * 写入口 `PUT /chapters/{id}/beats/order` 要的是**本章全部节拍**的新顺序，同样由接线层从
   * 当前作品现拼，不从提议里抄——提议之后作者添过、删过的节拍不在提议里。
   */
  | { to: "beatMove"; beatId: string; chapterId: string; afterId: string | null }
  /**
   * 拆一章 / 拆一个节拍（提议卡 S7）。**四格就是 payload 的意图四格**，后端采纳绑定逐个比（`update_status`），
   * 新 id 是提议那一刻铸好的、不重铸。写入口 `POST /chapters/{id}/split` / `POST /beats/{id}/split` 收的是后三格。
   *
   * 预览里那两份结构不在这里：采纳记录的 `before` / `after` 抄的是**回包**（`ApplyReceipt.structure`），不是提议。
   */
  | { to: "chapterSplit"; chapterId: string; newChapterId: string; offset: number; newTitle: string }
  | { to: "beatSplit"; beatId: string; newBeatId: string; offset: number; newTitle: string }
  /**
   * 合并几章 / 几个节拍（提议卡 S8）。**两格就是 payload 的意图两格**：参与的 id 按组里的先后排好（后端绑定比「有序全等」），
   * 留下的那一个。写入口 `POST /chapters/merge` / `POST /beats/merge` 收的就是这两格。预览那两份结构同拆分，不在这里。
   */
  | { to: "chapterMerge"; chapterIds: string[]; keepChapterId: string }
  | { to: "beatMerge"; beatIds: string[]; keepBeatId: string }
  /*
   * 提议卡 fe-newkinds 的十类（be 接口说明 §1、§2）。键名照各自的 payload：**故事线一族蛇形**（同 `plan.node.*`），**卷一族
   * 驼峰**（同 `chapter.*`），章纲 / 卷纲蛇形——但这里是这一端的写法，一律驼峰；读 payload 的那一步在各条 `assess` 里。
   *
   * 挪动、新增存的都是 `afterId`，不是槽号 / 整组顺序：判定层没有兄弟顺序，也不许有（同 `chapterMove` 那一段）。换成槽号、
   * 拼整组顺序是接线层采纳那一刻的事。
   */
  /** 改一章的章纲 / 一卷的卷纲。`outline` 就是 payload 那一格（作者可能改过），写的是整段。 */
  | { to: "chapterOutline"; chapterId: string; outline: string }
  | { to: "volumeOutline"; volumeId: string; outline: string }
  /**
   * 新添一条故事线。`id` 是后端提议那一刻铸好的，接线层照着建、不重铸（同 `chapterAdd`）；`afterId` 为 `null` 是排在最前。
   *
   * `description` / `fields`（C2 B 步）：作用描述、节点模板（字段连 id 原样，同一轮里挂在这条线上的节点的值按这些 id 存）。10-10 之后
   * 新记的提议总带，老提议没有——没有就不在这里，建出来的线没有描述、没有模板，同从前。
   */
  | {
      to: "storyLineAdd";
      id: string;
      afterId: string | null;
      title: string;
      color: string;
      description?: string;
      fields?: FieldDef[];
    }
  /**
   * 改一条故事线的设置（`story_line.settings`，第 47 类，C2 B 步）：作用描述、节点模板（整份字段表，带 id）。一条只改其中一样（提议里
   * 记的就是一样），两样的键都可缺，缺的意思是「这一样不动」。原样是 payload：后端采纳绑定比 `application.after == payload`。
   *
   * 换模板会清掉节点上的值（删掉的字段、删掉的选项）时，~~接线层带 `dropValues` 发——提议卡上说清了会清掉几处，作者点采纳就是确认~~（EXP-BATCH4 P2）：
   * 接线层不带发，后端 409 会清掉值就照回包的数问作者（同作者自己在设置里删有值的字段那一个框），替 AI 按的那只手回 `needs_author`。
   */
  | { to: "storyLineSettings"; id: string; description?: string; fields?: FieldDef[] }
  | { to: "storyLineRename"; id: string; title: string }
  | { to: "storyLineMove"; id: string; afterId: string | null }
  /**
   * 删一条故事线。两条路走到它：采纳一条「故事线删除」、撤回一条「故事线新增」。**只在线下没有计划节点时才给**（判定那一层
   * 管）：`DELETE /story-lines/{id}` 会连节点一起删，那不是这一条提议说的事。
   */
  | { to: "storyLineRemove"; id: string }
  /** 新添一卷。卷纲不空时接线层另发一笔卷纲（`POST /volumes` 不带它，be 接口说明 §2）。 */
  | { to: "volumeAdd"; volumeId: string; afterId: string | null; title: string; outline: string }
  | { to: "volumeRename"; volumeId: string; title: string }
  | { to: "volumeMove"; volumeId: string; afterId: string | null }
  /** 删一卷（采纳「卷删除」、撤回「卷新增」）。只删空卷，理由同 `storyLineRemove`。 */
  | { to: "volumeRemove"; volumeId: string }
  /*
   * 设定卡的分类那五类（`card_category.*`，D，作者 10-14）。分类的 id 都是提议里那一个（新建那一类是后端提议那一刻铸好的，接线层照着建、
   * 不重铸，同 `storyLineAdd`）；挪动、新建存的是 `afterId`，换成整份先后是接线层采纳那一刻的事（同 `storyLineMove`）。
   */
  /**
   * 新建一个分类：名字、描述、正文模板、字段表（字段连 id 原样，同一轮里挂上这个分类的卡的值按这些 id 存）都是提议里那一份。`afterId` 是
   * 同一类里排在哪个分类后面（`null` = 最前）。
   */
  | {
      to: "cardCategoryAdd";
      id: string;
      cardKind: CardKind;
      afterId: string | null;
      name: string;
      description: string;
      template: string;
      fields: FieldDef[];
    }
  /** 改名：用这个分类的卡一起改名（后端同一个事务）。撤回改回旧名走的也是它。 */
  | { to: "cardCategoryRename"; id: string; name: string }
  | { to: "cardCategoryMove"; id: string; afterId: string | null }
  /** 删一个分类（采纳「分类删除」、撤回「分类新增」）。**只在一张卡都没用它时才给**（判定那一层管）：删了用它的卡会变成未分类。 */
  | { to: "cardCategoryRemove"; id: string }
  /**
   * 改分类的描述 / 正文模板 / 字段表，一条只改一样（提议里记的就是一样），缺的意思是「这一样不动」。原样是 payload：后端采纳绑定比
   * `application.after == payload`。换字段表会清掉卡上的值（删掉的字段、删掉的选项）时，~~接线层带 `dropValues` 发——卡上说清了会清掉几张卡上
   * 的值，作者点采纳就是确认~~（EXP-BATCH4 P2，同 `storyLineSettings`）：接线层不带发，后端 409 就问作者，替 AI 按的那只手回 `needs_author`。
   */
  | { to: "cardCategorySettings"; id: string; description?: string; template?: string; fields?: FieldDef[] }
  /*
   * 对应正文那三类（作者 10-05：AI 要能给计划节点加、改、删对应正文）。写的是会话的 `addTextRef` / `updateTextRef` /
   * `removeTextRef`——作者自己在节点详情里编辑走的那一条（单子口径 4）。起止两端收成一格 `span`（同作品里的 `TextRef`）：
   * 这一族的判别键就叫 `to`，两端不能平铺成 `from` / `to`。
   */
  /** 加一段，排在这个节点最后。`refId` 是提议那一刻铸好的，接线层照着建、不重铸（同 `planNodeAdd`）。 */
  | { to: "planNodeRefAdd"; nodeId: string; refId: string; span: NarrativeSpan; timePointId: string | null }
  /** 改一段：起止和对应时间整段换成这一份（提议的 payload 就是整段）。撤回一条「改对应正文」写回原样走的也是它。 */
  | { to: "planNodeRefUpdate"; nodeId: string; refId: string; span: NarrativeSpan; timePointId: string | null }
  /** 删一段。两条路走到它：采纳一条「删对应正文」（要墓碑，撤回照它放回原位）、撤回一条「加对应正文」（不要）。 */
  | { to: "planNodeRefRemove"; nodeId: string; refId: string };

/**
 * 一份参考资料上这一族改得动的那两格（`agent_tools.py` 的 `propose_material_edit` 拿
 * `fields` 收窄，后端 `_validate_application` 要求两侧的键都 ⊆ `{body, useWhen}`）。
 *
 * **两个键都可缺**：一条提议只改其中一格是常态，缺的那一格的意思是「这一格不写」，
 * 不是「把这一格清空」。
 */
/** 节拍那三格里要改的那一格（H 单，`beat.fields`）。**一条提议恰好一格**：后端提议那一刻一个 action 只写一格。 */
export type BeatFieldsPatch = { title?: string; color?: string; tailFollowing?: boolean };

const BEAT_FIELD_KEYS = ["title", "color", "tailFollowing"] as const;

/** 一条写作守则改得动的那两格里的一格（F 单，`writing.rule.edit`）：正文、启用。**一条提议恰好一格**（同 `beat.fields`）。 */
export type WritingRuleEditPatch = { text?: string; enabled?: boolean; scope?: RuleScope[] };

/** `title`：H 单（作者 10-15「建议做的全做」）起 AI 也能改参考资料的标题。 */
export type MaterialEditPatch = { title?: string; body?: string; useWhen?: string };

/** 上面那两个键，全文件一处说了算。 */
const MATERIAL_EDIT_KEYS = ["title", "body", "useWhen"] as const;

/**
 * 「原地改设定卡的几格」（`card.fields`，作者 10-06）改得动的~~三格~~几格，键照提议 payload 和采纳记录（后端 `CARD_FIELD_KEYS`）：
 * `cardType` 是分类（同「新建设定卡」早就用的键）、`value` 是关系线上的字（概念卡没有这一格）、`description` 是卡「最初那一份」正文——
 * 只跟着换分类来（套模板带出来的那一份，同一条提议里），不单独出现。**都可缺**，缺的意思是「这一格不写」，同 `MaterialEditPatch`。
 *
 * E 单（作者 10-15「建议做的全做」）多了五格，键同作品里那几格（后端 `CARD_FIELD_KEYS` 同一笔加）：
 * - `title`：概念卡改名（关系卡没有名字）。**旧名不进别名**——作者界面改名时也不放；
 * - `aliases`：整份别名（字符串数组，`[]` 是清空），两种卡都有；
 * - `aId` / `bId`：关系卡两端是哪两张概念卡，**总一起带**；
 * - `directed`：关系卡有没有方向（真假）。起点换到现在的另一端时连两端一起带（`{directed, aId, bId}`，两端对调）。
 */
export type CardFieldsPatch = {
  cardType?: string;
  value?: string;
  description?: string;
  title?: string;
  aliases?: string[];
  aId?: string;
  bId?: string;
  directed?: boolean;
};

/** 上面那~~三~~八个键，全文件一处说了算。 */
const CARD_FIELDS_KEYS = ["cardType", "value", "description", "title", "aliases", "aId", "bId", "directed"] as const;

/** 只有关系卡有的那几格、只有概念卡有的那一格（后端 `CARD_FIELD_KEYS_RELATION_ONLY` / `_CONCEPT_ONLY`，采纳记录、提议 payload 都照这个认）。 */
const RELATION_ONLY_CARD_FIELDS: readonly (keyof CardFieldsPatch)[] = ["value", "aId", "bId", "directed"];
const CONCEPT_ONLY_CARD_FIELDS: readonly (keyof CardFieldsPatch)[] = ["title"];

/**
 * 「原地改计划节点的几格」（`plan.node.fields`，作者 10-07）改得动的两格，键照提议 payload 和采纳记录（spec：`{title, timePointId}` 的
 * 子集）。**都可缺**，缺的意思是「这一格不写」；`timePointId: null` 不是缺，是「把对应时间清掉」。一条提议只改一格（`set_title` 一条、
 * `set_time` 一条），两格同在的形状这一层也收（spec 只说「至少一格」）。
 */
export type PlanNodeFieldsPatch = {
  title?: string;
  timePointId?: string | null;
  /**
   * 几格字段值（C2 B 步，`propose_plan_node` 的 `set_fields`）：`{字段 id: 值}`，只改给了的那几格，空值（`""` / `null` / `[]`）= 清掉
   * 那一格。采纳记录两侧也是这一格，`before` 和 `after` 同一组字段 id（没填的那一格记那一类的空值，`emptyValue`）。
   */
  values?: Record<string, FieldValue>;
};

/**
 * 计划树上一个位置：哪条线、哪个上级底下（`null` = 那条线的顶层）、排在哪个兄弟后面（`null` = 排第一个）。新形状的 `plan.node.move`
 * 落点、`planNodeMove` 采纳记录两侧那一格都是它。
 */
export type PlanSpot = { lineId: string; parentId: string | null; afterId: string | null };

/**
 * 折掉空白：连续空白并成一个空格，首尾去掉。**和后端 `" ".join(text.split())` 同一口径**
 * （`propose_writing_rule` 折出 `target.text`，`update_status` 的守则绑定也这么折）。
 *
 * 只在**撤回判定**里用得着。采纳那一笔发的是 `payload.text` 原文，后端拿它跟自己那份
 * payload 比，两边是同一个字符串，折不折都相等。撤回问的是另一回事：作者后来在守则页上
 * 改了几个空格，那不算「改过」（§2.1 第 15 条）——按原文 `===` 判，他敲了个回车就撤不回了。
 */
function foldSpaces(text: string): string {
  return text.split(/\s+/).filter((one) => one !== "").join(" ");
}

export type CardKind = "concept" | "relation";

/**
 * 结构族一行字段在某一侧的样子。
 *
 * **`value` 是给人看的值**，不是库里那个值：时刻 id 在这里已经翻成了时刻标题，
 * 作者不认识 `t7`。`value` 为 `null` 是「这一侧没有」（还不存在／没有上级／不设限），
 * 由面板决定那句话怎么说。
 */
export type FieldView = { label: string; value: string | null };

/** 一组字段行。键是设计文档 §7.1 那张表里的字段名，别自创。 */
export type Fields = Record<string, FieldView>;

/** 文本族的「前→后」：给作者看的那一小块，不是整章。 */
export type TextDetail = { of: "text"; current: string; proposed: string };

/** 结构族的「前→后」：几行字段。**只摆真的变了的那几行。** */
export type StructuralDetail = { of: "structural"; before: Fields; after: Fields };

/**
 * 一条提议给作者看的那块东西。
 *
 * 分两族是因为**没有一种共同的形状能同时说清两件事**：文本族是两段字，结构族是几
 * 个字段各自的前后。把结构改动先渲染成一句话再拿去 diff（设计文档 §8.1 那条最坏的
 * 路）会让「把 t3 挪到 t5 后面」和「把 t3 改名成 t5」在屏幕上长得几乎一样。
 */
export type ChangeDetail = TextDetail | StructuralDetail | StructureDetail;

/**
 * 拆 / 合那几类卡上一栏里的一行（`design-proposal-cards.md` §4）。`name` 是章名 / 节拍名；`note` 是这一行后半截——章是
 * 「（字数）· N 个节拍」，节拍是范围的引文；`changed` 是「这一行在这一次里变了」，面板给它轻标底色。
 *
 * `mergedInto` 只在合并那两类「现在」那一栏、**被并掉的那几行**上有：留下的那一章 / 那个节拍叫什么，面板在行尾说一句
 * 「并进〈它〉」——这几行在「改完之后」那一栏没有了，不说一句作者看不出它们去了哪儿（§4「在『现在』那一栏标一下」）。
 */
export type StructureLine = { id: string; name: string; note: string; changed: boolean; mergedInto?: string };

/**
 * 拆 / 合那几类的「前→后」：**一张卡摆完整前后结构**（作者定稿，`design.md §9.1`）。上下两栏「现在」「改完之后」，
 * 每栏一列——章那一种是这一卷的**整组**章，节拍那一种是这一章的**全部**节拍。直接画提议里的 `preview`，不自己算。
 *
 * `unit` 是窗外那一行「前面还有 N 章 / N 个节拍」的量词；`refsMoved` 是跟着挪的对应正文处数（0 就不摆那一行小字）。
 */
export type StructureDetail = {
  of: "structure";
  unit: StructureUnit;
  before: StructureLine[];
  after: StructureLine[];
  refsMoved: number;
  /**
   * 两栏下面补的那几句小字（合章，EXP-BATCH4 P3）：章纲怎么接、会去掉哪个时间点。只有带 `preview.droppedTimePoints` 的合章提议有（那一格和新的
   * 合法同时出现）；老提议、别的类没有，卡照旧。
   */
  notes?: readonly string[];
  /**
   * 合出来的那一章的正文（合章，`preview.after.chapters[0].text`，同 `merge_chapters` 写进书里的那一份）：live 预览在留下那一章的正文上照它画，
   * 补的那个换行看得出来是两段。同 `notes`，只有新提议有——老提议的 `after` 是老算法（两章粘成一段），照它画就是画一份采纳时不会写下去的字。
   */
  merged?: { chapterId: string; text: string };
};

export type StructureUnit = "章" | "个节拍";

/**
 * 「目标找不到」时还能给作者看的东西。
 *
 * 文本族给的是**提议原文**——作者可以自己挑地方放。结构族没有这种东西可给：一条
 * 「把 t7 改名」的提议，在 t7 已经不在之后，剩下的只有「它本来想改成什么样」。所以
 * 这一档也是分族的，**不给结构族编一句话**。
 */
export type MissingDetail =
  | { of: "text"; proposed: string }
  | { of: "structural"; after: Fields }
  /** 拆 / 合那几类：那一章 / 那个节拍已经不在，只摆「改完之后」那一栏（同上面结构族那一档的理由）。 */
  | { of: "structure"; unit: StructureUnit; after: StructureLine[]; refsMoved: number };

/**
 * 父设计 §4.3 的四种情形，加一条「我暂时不认识」。
 *
 * `detail` 是**给作者看的那一小块**，不是整章：`text.replace` 给的是锚点所在那一段
 * 的现在与之后，面板拿它做并排 diff。措辞和 diff 都只说到这一段，不许出现「本章
 * 未改动」这类章级断言——`ready` 从来不是对整章的担保。
 *
 * **`ambiguous` 没有 `detail`。** 它只从 `text.replace` 的重复计数里来（结构族一条
 * 都不产生它），而那一档摆的根本不是「前→后」，是**让作者指哪一处**——一次决定，
 * 不是一段 diff。给它凑一个 `detail` 就是把两件不同的事塞进一个形状。
 */
export type ChangeVerdict =
  | { outcome: "ready"; detail: ChangeDetail; apply: ChangeApply }
  /**
   * 目标已经找不到：把还说得出的东西给出来，作者自行安放。**不自动找相近的。**
   *
   * `why`：说得出具体原因的那几种才有，一句人话（同 `drifted` 的 `why`）——今天只有时间点落在一个时间点底下（单子
   * fe-deferred-batch 第 4 条，`parentNotFolder`）。没有它的照旧说「目标已经找不到」（`headline`）。
   */
  | { outcome: "missing"; detail: MissingDetail; why?: string }
  /** 目标不止一处：列出各处让作者挑。**不猜。** */
  | { outcome: "ambiguous"; occurrences: Occurrence[]; proposed: string }
  /**
   * 原文已变 / 已经变过：并排 diff，三条路。`changedField` 是「变的是哪一项」。
   *
   * **`apply` 为 `null` = 这一档不给采纳**（面板不摆「覆盖应用」）。今天是拆 / 合四类这样（`design.md §6.1.8`
   * 第 2 条；S7 接拆章 / 拆节拍时只有那两类，S8 合章 / 合节拍接上之后是四类）：后端的拆分入口不比结构，照提议那一刻的
   * `offset` 切下去，切在哪儿都不报错；合并入口同样现取现算、不比 base，还相邻就照现在的正文拼起来；而采纳绑定只比意图
   * 字段、写完才比——拦得住的地方只有这一道判定。别的类照旧给：它们「覆盖应用」撞上的是服务端的校验，或者本来就是
   * 作者看过之后的决定。
   */
  | {
      outcome: "drifted";
      detail: ChangeDetail;
      changedField: string | null;
      apply: ChangeApply | null;
      /**
       * **不给采纳的理由，一句人话**（提议卡 fe-newkinds）。只和 `apply: null` 一起出现：删线时线下现在挂着计划节点、删卷时卷里
       * 现在还有章——提议那一刻是空的，后来挂上了。卡上说的就是这一句（`headline`），不是后端 422 的原文；live 定位不住时
       * 也说它（`liveTarget.ts`）。没有它的 `apply: null` 仍是拆 / 合那四类，照旧说「原文已变」。
       */
      why?: string;
      /**
       * 「原文已变」后面跟的那一句（记着原文的段号提议，`paragraphDriftNote`，EXP-BATCH2 单 2 · H1）：哪几段在提议之后变了、按「覆盖应用」会换掉
       * 现在的哪几段。和 `apply` 一起出现（卡上照旧摆「覆盖应用」）。别的类没有这一格。
       */
      note?: string;
    }
  | { outcome: "unrecognised"; kind: string };

/** 文本族的 `ready` / `drifted` 都要这一块，包一层省得四处各拼各的。 */
function textDetail(current: string, proposed: string): TextDetail {
  return { of: "text", current, proposed };
}

/** 文本族的 `missing`。 */
function textMissing(proposed: string): ChangeVerdict {
  return { outcome: "missing", detail: { of: "text", proposed } };
}

/** 命中处前后各留这么多字当上下文。 */
const CONTEXT = 20;

function str(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" ? value : null;
}

function exists(base: Record<string, unknown>): boolean {
  return base["exists"] === true;
}

/**
 * 锚点在正文里的全部命中处。
 *
 * **`needle` 为空串的情形到不了这里**：`text.insert` 在 `CHANGE_KINDS` 里自成一行，
 * 走的不是这条路；空串的「出现次数」是退化的（每个位置都算命中），让它掉进计数分支
 * 等于把所有 insert 判成「不止一处」。以后谁想把 insert 并进 replace 那行，先看这一段。
 */
export function countOccurrences(haystack: string, needle: string): Occurrence[] {
  const found: Occurrence[] = [];
  if (needle === "") return found;
  let from = 0;
  for (;;) {
    const start = haystack.indexOf(needle, from);
    if (start === -1) return found;
    found.push({
      index: found.length,
      start,
      before: haystack.slice(Math.max(0, start - CONTEXT), start),
      after: haystack.slice(start + needle.length, start + needle.length + CONTEXT),
    });
    from = start + needle.length;
  }
}

/**
 * `[start, end)` 覆盖到的那一段（或那几段）。按换行切段；锚点跨段就连它覆盖到的
 * 全部段落一起取——那本来就是它所在的那一块。
 */
export function paragraphAround(text: string, start: number, end: number): string {
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const next = text.indexOf("\n", end);
  return text.slice(from, next === -1 ? text.length : next);
}

function spliceAt(text: string, start: number, length: number, insert: string): string {
  return text.slice(0, start) + insert + text.slice(start + length);
}

/**
 * 按段号定位那一路（T4，设计见 `.trellis/tasks/09-18-ai-tools-rework/design-t4-paragraph-addressing.md`）。
 *
 * 老写法是**抄一段原文当锚点**：AI 要把要改的那一段一字不差地抄进参数里，抄错一个标点
 * 就变成「原文已变」。新写法改成说段号——「替换第 5–7 段」「在第 3 段后插入」「删除第
 * 9 段」。`kind` 不新增（仍是 `text.replace` / `text.insert`），多一类就要在 29 类那张
 * 表、live 的落点表、e2e 逐类清单上各加一遍。
 *
 * **段号从 1 起**，`after_paragraph: 0` 是「插在全章最前」。分段规则用现成那一份
 * （`manuscriptParagraphRanges`，一个回车一段）——和作者在屏幕上数的段是同一刀。
 */
export type ParagraphSpan =
  | { of: "after"; index: number }
  | { of: "replace"; from: number; to: number }
  | { of: "delete"; from: number; to: number };

function int(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

/**
 * 这一条走的是段号那一路吗——是就交出要动的那几段，不是就回 `null`（照旧走 `anchor`）。
 *
 * **三种写法认的是各自那几个键**，不是「有没有 `head`」：老条目身上一个段号字段都没有，
 * 它们必须原样走老路（存量提议不迁移，设计 §4）。
 */
export function paragraphTarget(target: Record<string, unknown>): ParagraphSpan | null {
  const found = paragraphTargets(target);
  /*
    **三种写法只许来一种**（合同：一个工具三种动作，一次一种）。同时来了两种就是一条
    坏参数，这一侧**不替它猜**——回 `null`，那一条落到「我暂时不认识」那一档，作者手动
    处理。挑第一种的话，屏幕上会安静地按其中一种改字，而 AI 说的是另一种。
  */
  return found.length === 1 ? found[0] : null;
}

/**
 * `target` 上**出现过的每一种**段号写法，按固定顺序（插入 / 替换 / 删除）。
 *
 * 正常只会有一种；两种以上是坏参数。判定那一侧据此拒绝（见 `paragraphTarget`），而
 * 「过程」里那条工具摘要照实把收到的都说出来——那一行的职责是「AI 到底调了什么」，
 * 替它藏起来一半，作者就看不出这一笔是坏的。
 */
export function paragraphTargets(target: Record<string, unknown>): ParagraphSpan[] {
  const found: ParagraphSpan[] = [];
  const after = int(target, "after_paragraph");
  if (after !== null) found.push({ of: "after", index: after });
  const replaceFrom = int(target, "replace_from");
  const replaceTo = int(target, "replace_to");
  if (replaceFrom !== null && replaceTo !== null) {
    found.push({ of: "replace", from: replaceFrom, to: replaceTo });
  }
  const deleteFrom = int(target, "delete_from");
  const deleteTo = int(target, "delete_to");
  if (deleteFrom !== null && deleteTo !== null) {
    found.push({ of: "delete", from: deleteFrom, to: deleteTo });
  }
  return found;
}

/**
 * 段号落到某一份正文上的结果。`[start, end)` 是要被顶掉的那一截。
 *
 * `drift`：记着那几段原文（`paragraph_texts`）、而现在第 N–M 段和它对不上时那一句——哪几段在提议之后变了、按「覆盖应用」会换掉现在的哪几段
 * （`paragraphDriftNote`）。这时 `[start, end)` 是「覆盖应用」落的那几段（`relocateParagraphs`），live 画的也是它。对得上、或者没记原文的老条目没有这一格。
 */
export type ParagraphLanding =
  | { at: "found"; start: number; end: number; drift?: string }
  /** 段号超出这一章现有的段数（或倒着写）。**不截断到最后一段**，见下。 */
  | { at: "out-of-range" }
  /** 那几段的开头和提议里带的校验头对不上——作者在这中间改过正文。 */
  | { at: "head-mismatch" };

/**
 * 按段号切出 `[start, end)`，并**当场核一遍校验头**。
 *
 * ## 为什么采纳这一刻还要再核一次
 *
 * 后端在记进清单**之前**已经核过一次（设计 §3）。那一次不能替代这一次：提议记下来之后
 * 作者可能又改了正文，而他点采纳可能是半小时以后的事。两处都核，是这一路和老写法
 * （`landTextReplace` 在采纳当下数命中）同一个道理。
 *
 * ## 越界不截断
 *
 * 段号超出段数时**落「原文已变」那一档交给作者**，不悄悄截到最后一段：截了之后改的是
 * 另一段字，而屏幕上看着像成功了。倒着写（`from > to`）同样算越界。
 *
 * ## 校验头怎么比
 *
 * 比的是**那一段开头的前几个字**（长度由后端定，这一侧不假设）：按码点取 `head` 那么
 * 多个字再比，不比整段——`head` 本来就只是开头几个字。`head` 缺了也算对不上（除了
 * `after_paragraph: 0` 那一支，全章最前没有「那一段」可比）：核不了就不许说 `ready`。
 */
export function landParagraphs(
  current: string,
  span: ParagraphSpan,
  head: string | null,
  /** 「替换 / 删除第 N–M 段」记下的那几段原文（`paragraphTexts`）；有就逐段比，不再只看 `head`。插入、锚点、老条目是 `null`。 */
  texts: readonly string[] | null = null,
): ParagraphLanding {
  const ranges = manuscriptParagraphRanges(current);
  if (span.of !== "after" && texts !== null) {
    if (span.from > span.to) return { at: "out-of-range" };
    return landByTexts(current, ranges, span, texts);
  }
  const at = (oneBased: number) =>
    oneBased >= 1 && oneBased <= ranges.length ? ranges[oneBased - 1] : null;

  if (span.of === "after") {
    if (span.index === 0) {
      // 插在全章最前：没有「那一段」可核，`head` 按设计是空串。
      return { at: "found", start: 0, end: 0 };
    }
    const row = at(span.index);
    if (row === null) return { at: "out-of-range" };
    if (!headFits(current.slice(row.from, row.to), head)) return { at: "head-mismatch" };
    return { at: "found", start: row.to, end: row.to };
  }

  if (span.from > span.to) return { at: "out-of-range" };
  const first = at(span.from);
  const last = at(span.to);
  if (first === null || last === null) return { at: "out-of-range" };
  if (!headFits(current.slice(first.from, first.to), head)) return { at: "head-mismatch" };
  if (span.of === "delete") return { at: "found", ...deletedSpan(current, ranges, first, last) };
  return { at: "found", start: first.from, end: last.to };
}

/**
 * 删第 N–M 段（`first` 是第 N 段、`last` 是第 M 段）删掉的那一截：**连着一处接缝一起删**（DELBLANK，作者 11-19「看这一章原来的样子」）。
 *
 * 1. 后面还有段：删到第 M+1 段开头（第 M 段和第 M+1 段之间的换行、空行都删掉）。留下的是第 N−1 段和第 N 段之间原来那一处接缝，正好是这一章的样子。
 * 2. 第 M 段是最后一段、前面还有段：从第 N−1 段末尾删起（它和第 N 段之间那一处接缝删掉），第 M 段后面原来有什么（章尾的换行）照留。
 * 3. 整章都删光：连着后面一个换行（同从前）。
 *
 * ~~只连着后面那一个换行一起删~~：段与段之间空一行的章，删中间一段留下两个空行、删第一段章首留一个空行、删最后一段章尾留空行（AINOBLANK 报告 6.1）。
 *
 * 接缝**算进区间**，不在采纳那一侧另外吃：`[start, end)` 是 live 画影子、采纳改字、采纳记录、撤回**共用的那一对数**，两处各吃一次就会差一个换行
 * （真出过：live 画的少一个）。后端叠待定提议那一份（`agent_tools._land_paragraphs`）是它的镜像，对拍 `contracts/paragraph-overlay-golden.json`。
 */
function deletedSpan(
  current: string,
  ranges: readonly ManuscriptParagraphRange[],
  first: ManuscriptParagraphRange,
  last: ManuscriptParagraphRange,
): { start: number; end: number } {
  const next = ranges[last.index + 1];
  if (next !== undefined) return { start: first.from, end: next.from };
  const previous = ranges[first.index - 1];
  if (previous !== undefined) return { start: previous.to, end: last.to };
  return { start: first.from, end: current[last.to] === "\n" ? last.to + 1 : last.to };
}

/**
 * 段号那一路**顶上去的那串字**——全仓只有这一份。
 *
 * 判定那一侧（采纳之后章里是什么）和落点那一侧（live 在影子上画什么）都要它。各算一份
 * 的话两边会差一个换行，而那个差别在屏幕上看不见：live 画着「换上去的字。」，采纳之后
 * 章里是「\n换上去的字。」——真出过这一档（T4-c 当天）。
 *
 * 换行补在**哪一边**是有讲究的：
 *
 * - 「在第 N 段后插入」的落点是第 N 段的**末尾**（还没到那个换行），所以补在**前面**。
 *   补在后面的话，字会接在第 N 段屁股上，再加一个换行——出来的是「第二段的字。换上去的
 *   字。」加一个空段。
 * - 「插在全章最前」的落点是 0，前面没有东西可接，补在**后面**。
 * - 删除那一档顶上去的是空串（要删掉的那一处接缝已经算进 `[start, end)` 里了，`deletedSpan`）。
 */
export function paragraphReplacement(span: ParagraphSpan, proposed: string): string {
  if (span.of === "delete") return "";
  if (span.of !== "after") return proposed;
  return span.index === 0 ? `${proposed}\n` : `\n${proposed}`;
}

/** 那一段是不是以 `head` 开头（按码点取前几个字比）。`head` 缺了或空着都算不上。 */
function headFits(paragraph: string, head: string | null): boolean {
  if (head === null || head === "") return false;
  const wanted = [...head];
  return [...paragraph].slice(0, wanted.length).join("") === head;
}

/**
 * 「替换 / 删除第 N–M 段」的 `target` 上记着的那几段原文的键（合同 `contracts/no-overwrite.json` 的 `paragraphTexts.key`，EXP-BATCH2 单 2 · H1）。
 * ~~只拿 `head`（第 N 段开头十二个字）认~~：作者在提议之后改了第 N+1 段、或者在 N–M 中间加了一段，`head` 照样对得上，采纳就把他后来写的字换掉
 * （exp 11-03 用真 `assess` 复现）。
 */
export const PARAGRAPH_TEXTS_KEY = "paragraph_texts";

/**
 * `target` 上那几段原文：第 from 到第 to 段每一段一个（合同 `paragraphTexts.shape`）。没有这一格（插入、锚点、这一格出现之前记下的老条目）、
 * 形状不对（不是字符串数组、段数和 to−from+1 对不上）都回 `null`——照旧只拿 `head` 认，不崩。
 */
export function paragraphTexts(target: Record<string, unknown>, span: ParagraphSpan): string[] | null {
  if (span.of === "after") return null;
  const value = target[PARAGRAPH_TEXTS_KEY];
  if (!Array.isArray(value) || value.length !== span.to - span.from + 1) return null;
  return value.every((one) => typeof one === "string") ? (value as string[]) : null;
}

/**
 * 记着原文的那一路（合同 `paragraphTexts.judge`，作者 11-03 定 D-1）：现在的第 N–M 段和原文逐段比，**一段不差**才是照原样落；有一段不一样就是
 * 「原文已变」，照旧给落点（卡上「覆盖应用」）——落在 `relocateParagraphs` 找回的那几段上，找不回照段号，段号也越界就没有落点。
 */
function landByTexts(
  current: string,
  ranges: readonly ManuscriptParagraphRange[],
  span: Extract<ParagraphSpan, { of: "replace" | "delete" }>,
  texts: readonly string[],
): ParagraphLanding {
  const said = ranges.map((row) => current.slice(row.from, row.to));
  const inRange = span.from >= 1 && span.to <= said.length;
  const landing = (from: number, to: number, drift?: string): ParagraphLanding => {
    const first = ranges[from - 1];
    const last = ranges[to - 1];
    // 删除那一档连着一处接缝一起算进区间（`deletedSpan`，同 `landParagraphs`）。
    const { start, end } = span.of === "delete" ? deletedSpan(current, ranges, first, last) : { start: first.from, end: last.to };
    return drift === undefined ? { at: "found", start, end } : { at: "found", start, end, drift };
  };
  if (inRange && texts.every((text, offset) => said[span.from - 1 + offset] === text)) return landing(span.from, span.to);
  const moved = relocateParagraphs(said, texts);
  const at = moved ?? (inRange ? { from: span.from, to: span.to } : null);
  if (at === null) return { at: "out-of-range" };
  return landing(at.from, at.to, paragraphDriftNote(span, texts, said.slice(at.from - 1, at.to), at));
}

/**
 * 原来那几段现在在哪（从 1 数，两头都含）：找不回是 `null`，照段号落。
 *
 * 1. 那几段原样连着出现、只此一处：前面多了 / 少了段，这几段没动——就是那里。出现不止一处不猜，照段号。
 * 2. 首段、末段都只出现一处，末段不在首段前面：从首段到末段（中间改过的、多出来的段都在里面，卡上那一句点出来）。
 * 3. 只找得回首段：从它起数同样多段；只找得回末段：往前数同样多段。数出了这一章就算找不回。
 */
export function relocateParagraphs(said: readonly string[], texts: readonly string[]): { from: number; to: number } | null {
  const count = texts.length;
  const whole: number[] = [];
  for (let at = 0; at + count <= said.length; at += 1) {
    if (texts.every((text, offset) => said[at + offset] === text)) whole.push(at);
  }
  if (whole.length === 1) return { from: whole[0] + 1, to: whole[0] + count };
  if (whole.length > 1) return null;
  const only = (text: string): number | null => {
    const hits = said.flatMap((one, at) => (one === text ? [at] : []));
    return hits.length === 1 ? hits[0] : null;
  };
  const first = only(texts[0]);
  const last = only(texts[count - 1]);
  if (first !== null && last !== null) return last >= first ? { from: first + 1, to: last + 1 } : null;
  if (first !== null) return first + count <= said.length ? { from: first + 1, to: first + count } : null;
  if (last !== null) return last - count + 1 >= 0 ? { from: last - count + 2, to: last + 1 } : null;
  return null;
}

/** 两串段落逐段对齐（最长公共子序列）：每一步是两边相同的一段、只在原文里的一段、只在现在里的一段。 */
type ParagraphStep = { of: "same"; was: number; now: number } | { of: "gone"; was: number } | { of: "new"; now: number };

function alignParagraphs(was: readonly string[], now: readonly string[]): ParagraphStep[] {
  const table = Array.from({ length: was.length + 1 }, () => new Array<number>(now.length + 1).fill(0));
  for (let i = was.length - 1; i >= 0; i -= 1) {
    for (let j = now.length - 1; j >= 0; j -= 1) {
      table[i][j] = was[i] === now[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const steps: ParagraphStep[] = [];
  let i = 0;
  let j = 0;
  while (i < was.length || j < now.length) {
    if (i < was.length && j < now.length && was[i] === now[j]) {
      steps.push({ of: "same", was: i, now: j });
      i += 1;
      j += 1;
    } else if (j < now.length && (i === was.length || table[i][j + 1] >= table[i + 1][j])) {
      steps.push({ of: "new", now: j });
      j += 1;
    } else {
      steps.push({ of: "gone", was: i });
      i += 1;
    }
  }
  return steps;
}

/**
 * 「原文已变」那一档卡上那一句（作者 11-03 定 D-1：卡上写明第几段在提议之后改过）。前半句说变了什么，段号是**提议里的段号**（同卡上「替换第
 * 2–3 段」）：「第 3 段在提议之后改过」「第 2、3 段之间多了一段」「第 3 段在提议之后删掉了」；原文一个字没动、只是挪了位置的说「这几段没改过，
 * 现在在第 4–5 段」。后半句说按「覆盖应用」会换掉（删掉）**现在的**哪几段，作者后来改的字、多出来的段落在里面的要点出来。
 *
 * 一段对一段地比：同一个空当里原文少了几段、现在多了几段，按先后配成「改过」，配不上的算多了 / 删掉了。
 */
export function paragraphDriftNote(
  span: Extract<ParagraphSpan, { of: "replace" | "delete" }>,
  texts: readonly string[],
  now: readonly string[],
  at: { from: number; to: number },
): string {
  const steps = alignParagraphs(texts, now);
  const changed: number[] = [];
  const gone: number[] = [];
  const added: { after: number | null; before: number | null; count: number }[] = [];
  let lastSame: number | null = null;
  let run: ParagraphStep[] = [];
  const flush = (next: number | null) => {
    const was = run.flatMap((step) => (step.of === "gone" ? [step.was] : []));
    const fresh = run.filter((step) => step.of === "new").length;
    const paired = Math.min(was.length, fresh);
    changed.push(...was.slice(0, paired));
    gone.push(...was.slice(paired));
    if (fresh > paired) {
      // 多出来的那几段夹在哪两段原文之间：前一段是这一段里最后一个配上的原文（没有就是上一处相同的那一段），后一段是下一处相同的那一段。
      const after = paired > 0 ? was[paired - 1] : lastSame;
      added.push({ after, before: next, count: fresh - paired });
    }
    run = [];
  };
  for (const step of steps) {
    if (step.of === "same") {
      flush(step.was);
      lastSame = step.was;
    } else {
      run.push(step);
    }
  }
  flush(null);

  const number = (index: number) => span.from + index;
  const list = (indexes: readonly number[]) => indexes.map(number).join("、");
  const paragraphs = (count: number) => (count === 1 ? "一段" : `${count} 段`);
  const what: string[] = [];
  if (changed.length > 0) what.push(`第 ${list(changed)} 段在提议之后改过`);
  for (const one of added) {
    if (one.after !== null && one.before !== null) what.push(`第 ${number(one.after)}、${number(one.before)} 段之间多了${paragraphs(one.count)}`);
    else if (one.before !== null) what.push(`第 ${number(one.before)} 段前面多了${paragraphs(one.count)}`);
    else if (one.after !== null) what.push(`第 ${number(one.after)} 段后面多了${paragraphs(one.count)}`);
    else what.push(`多了${paragraphs(one.count)}`);
  }
  if (gone.length > 0) what.push(`第 ${list(gone)} 段在提议之后删掉了`);
  const where = at.from === at.to ? `第 ${at.from} 段` : `第 ${at.from}–${at.to} 段`;
  if (what.length === 0) what.push(`这几段没改过，现在在${where}`);

  const verb = span.of === "delete" ? "删掉" : "换掉";
  const along: string[] = [];
  if (changed.length > 0) along.push("改过的字");
  const extra = added.reduce((sum, one) => sum + one.count, 0);
  if (extra > 0) along.push(`多出来的那${extra === 1 ? "一段" : ` ${extra} 段`}`);
  const tail = along.length === 0 ? "" : `，${along.join("和")}也会一起${verb}`;
  return `${what.join("；")}。按「覆盖应用」会${verb}现在的${where}${tail}。`;
}

/**
 * 卡上那一句落点话：「替换第 5–7 段」「在第 3 段后插入」「删除第 9 段」。
 *
 * 不是段号那一路就回 `null`（老条目照旧只说「将追加到本章末尾」那一句）。**一段和一段
 * 以上说的话不一样**：「替换第 5 段」比「替换第 5–5 段」读得顺。
 */
export function paragraphTargetLabel(item: ChangeItemView): string | null {
  const span = paragraphTarget(item.target as Record<string, unknown>);
  return span === null ? null : paragraphSpanLabel(span);
}

/**
 * 同一句话的底座。**措辞只在这里组装一次**：卡上那一行（`ChangeListPanel`）和「过程」
 * 里那条工具摘要（`agent/toolSummary.ts`）说的是同一件事，两处各写一句的话，作者会在
 * 同一轮里看见「替换第 5–7 段」和「改第 5 到 7 段」两种说法，还以为是两笔。
 */
export function paragraphSpanLabel(span: ParagraphSpan): string {
  if (span.of === "after") {
    return span.index === 0 ? "插在全章最前" : `在第 ${span.index} 段后插入`;
  }
  const where = span.from === span.to ? `第 ${span.from} 段` : `第 ${span.from}–${span.to} 段`;
  return span.of === "replace" ? `替换${where}` : `删除${where}`;
}

/**
 * 一条 `text.replace` 落到某一份正文上的结果。三岔就是命中数：0 / 1 / ≥2。
 *
 * `hits: "one"` 时 `text` 是**换完之后的整章**，不是那一段——切段是判定层为了
 * 给作者看才做的事，落地本身不关心段落。
 */
export type TextReplaceLanding =
  | { hits: "one"; hit: Occurrence; text: string }
  | { hits: "none" }
  | { hits: "many"; occurrences: Occurrence[] };

/**
 * **「一条 replace 怎么落地」全仓只有这一份实现。**
 *
 * 抽出来是因为它有两个调用方：判定层的 `assessTextReplace`（把三岔翻成
 * `missing` / `ambiguous` / `ready|drifted`），和叠加视图那一层（把三岔翻成
 * 「叠上去」/「记一条 skip」）。两边共用同一份，是为了不在这个文件里养出第二份
 * ——夹具只钉得住被调用的那一份，另一份会安静地漂到和它不一样。
 *
 * `anchor` 为空串**到不了这里**，理由同 `countOccurrences` 上面那段：空串的命中数
 * 是退化的。两个调用方都要在这之前把空锚点截掉。
 *
 * 这里**不做任何取舍**：0 处不去邻域里找相近的，≥2 处不取第一处。落点只有唯一
 * 一处精确匹配时才存在；其余两种情形把事实原样交出去，由调用方决定怎么说。
 */
function landTextReplace(current: string, anchor: string, proposed: string): TextReplaceLanding {
  const hits = countOccurrences(current, anchor);
  if (hits.length === 0) return { hits: "none" };
  if (hits.length > 1) return { hits: "many", occurrences: hits };
  const hit = hits[0];
  return { hits: "one", hit, text: spliceAt(current, hit.start, anchor.length, proposed) };
}

/**
 * 正文那两类落在当前正文的哪一段——`[start, end)` 是要被顶掉的那一截，`text` 是顶上去的字。
 *
 * `at` 的四支就是 `assessTextReplace` 那张表的四种情形，只是**分得更细**：判定层把「章不在」
 * 和「锚点一处都没命中」一起翻成 `missing`（卡上说的话一样），而 live mode 要跳过去、跳不了
 * 还得对作者说一句人话，那两种情形该说的不是同一句。
 *
 * ## 为什么它在这个文件里
 *
 * `target.chapter_id` / `target.anchor` 这两格怎么读、空锚点怎么截、命中 0 / 1 / ≥2 怎么分岔，
 * `assessTextReplace` 已经说过一遍了。live 那一层再读一次 `target`，就是全仓第二份「一条正文
 * 提议指着哪儿」的说法——两份判定各自漂，是这个项目吃过的亏。所以那边只许调这个函数，
 * 自己一格 `target` 都不碰。
 *
 * **它不改任何判定**：`assess` 一行没动，这里只是把 `landTextReplace` 本来就算出来、而
 * `ChangeVerdict` 没往外递的那个命中位置补递出去。
 *
 * 回 `null` = 这条提议不是正文那两类，**同时也是调用方唯一该用的「是不是正文类」判据**
 * ——那边因此一个 kind 的名字都不用出现。
 */
export type TextPlacement =
  | { at: "found"; chapterId: string; start: number; end: number; text: string }
  /** 那一章已经不在了。 */
  | { at: "no-chapter"; chapterId: string }
  /** 章还在，这段原文在里面一处都找不到了。**不去邻域里找相近的**，同 `landTextReplace`。 */
  | { at: "no-anchor"; chapterId: string }
  /** 这段原文在本章里有好几处。**不取第一处**，同上。 */
  | { at: "many"; chapterId: string; occurrences: Occurrence[] }
  /**
   * 段号那一路（T4）：那一段现在的开头和提议里带的校验头对不上——作者在这中间改过它。
   *
   * **和 `no-anchor` 分开**，虽然两者都是「定位不住」：下游要对作者说的不是同一句话，
   * 而这里不说清的话，那一句只能退回一句笼统的「对不上了」。`paragraph` 是提议指的
   * 那一段（从 1 数），给那句话用。
   */
  | { at: "head-mismatch"; chapterId: string; paragraph: number }
  /** 段号那一路：段号超出这一章现有的段数（或倒着写）。`count` 是这一章实际有几段。 */
  | { at: "out-of-range"; chapterId: string; count: number }
  | { at: "unrecognised" };

/**
 * 正文那两类的名字，全文件第二处（另一处是 `PROPOSED_KEY`）。
 *
 * **和 `CHANGE_KINDS` 里 `locate: locateChapter` 那两行是同一对**：哪天多出第三种落在整章上的
 * 正文提议，那张表和这一处要一起改。不写成 `kind.startsWith("text.")`，理由与 `CHANGE_KINDS`
 * 头上那段一字不差——一个还没实现的 `text.move` 会在没人碰过这里的情况下被当成 replace 处理。
 */
const MANUSCRIPT_KINDS: ReadonlySet<string> = new Set(["text.replace", "text.insert"]);

export function textPlacement(item: ChangeItemView, work: WorkText): TextPlacement | null {
  if (!MANUSCRIPT_KINDS.has(item.kind)) return null;
  const target = item.target as Record<string, unknown>;
  const payload = item.payload as Record<string, unknown>;
  const base = item.base as Record<string, unknown>;

  const chapterId = str(target, "chapter_id");
  const proposed = str(payload, "text");
  if (chapterId === null || proposed === null) return { at: "unrecognised" };

  const current = work.chapters[chapterId];
  if (!exists(base) || current === undefined) return { at: "no-chapter", chapterId };

  /*
    **段号那一路排在最前**（T4）：有段号就按段号切，没有才走 `anchor` 那条老路。

    两路都在这一个函数里，是因为「一条正文提议指着哪儿」全仓只许有一份说法——live 那一层
    只调它、自己一格 `target` 都不碰（见这个类型上面那一段）。段号那一路要是另写一份，
    live 画的位置和采纳改的位置就会分家。
  */
  const span = paragraphTarget(target);
  if (span !== null) {
    const landed = landParagraphs(current, span, str(target, "head"), paragraphTexts(target, span));
    if (landed.at === "out-of-range") {
      return {
        at: "out-of-range",
        chapterId,
        count: manuscriptParagraphRanges(current).length,
      };
    }
    if (landed.at === "head-mismatch") {
      return {
        at: "head-mismatch",
        chapterId,
        paragraph: span.of === "after" ? span.index : span.from,
      };
    }
    return {
      at: "found",
      chapterId,
      start: landed.start,
      end: landed.end,
      // 同一份（见 `paragraphReplacement`）：live 画的和采纳改的必须是同一串字。
      text: paragraphReplacement(span, proposed),
    };
  }

  const anchor = str(target, "anchor");
  // `text.insert` 没有锚，落点固定在章末（`assessTextInsert` 那一段）。它在
  // `CHANGE_KINDS` 里自成一行，这里同样自成一支——空锚点掉进下面的计数是退化的。
  if (item.kind === "text.insert") {
    return { at: "found", chapterId, start: current.length, end: current.length, text: proposed };
  }
  if (anchor === null || anchor === "") return { at: "unrecognised" };

  const landing = landTextReplace(current, anchor, proposed);
  if (landing.hits === "none") return { at: "no-anchor", chapterId };
  if (landing.hits === "many") {
    return { at: "many", chapterId, occurrences: landing.occurrences };
  }
  return {
    at: "found",
    chapterId,
    start: landing.hit.start,
    end: landing.hit.start + anchor.length,
    text: proposed,
  };
}

/**
 * `text.replace` —— 第 0 条裁决 (C) 的那张表**只在这里**。
 *
 * | 情形 | verdict |
 * | --- | --- |
 * | 章在提议时或现在不存在 | `missing` |
 * | 锚点在当前正文命中 0 次 | `missing`（不自动择近） |
 * | 命中 ≥2 次 | `ambiguous` |
 * | 命中 1 次，且锚点所在那一段在 base 与当前一致 | `ready` |
 * | 命中 1 次但那一段不一致；或锚点在 `base.text` 里不是恰好 1 次 | `drifted` |
 *
 * 最后半句是保守侧：锚点在 base 里对不上（0 次或 ≥2 次），说明 base 和 anchor 讲的
 * 不是同一件事，段落信号算不出来。算不出来的时候只许往「让作者看一眼」倒，不许倒向
 * `ready`。
 */
function assessTextReplace(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const chapterId = str(target, "chapter_id");
  const anchor = str(target, "anchor");
  const proposed = str(payload, "text");
  if (chapterId === null || anchor === null || anchor === "" || proposed === null) {
    return { outcome: "unrecognised", kind: "text.replace" };
  }

  const current = work.chapters[chapterId];
  if (!exists(base) || current === undefined) return textMissing(proposed);

  // 三岔在 `landTextReplace` 里，这里只把它翻成作者看得懂的三种情形。
  const landing = landTextReplace(current, anchor, proposed);
  if (landing.hits === "none") return textMissing(proposed);
  if (landing.hits === "many") {
    return { outcome: "ambiguous", occurrences: landing.occurrences, proposed };
  }

  const { hit, text: replaced } = landing;
  const end = hit.start + anchor.length;
  const nowParagraph = paragraphAround(current, hit.start, end);
  const afterParagraph = paragraphAround(replaced, hit.start, hit.start + proposed.length);
  const apply: ChangeApply = { to: "chapter", chapterId, text: replaced, edits: [{ start: hit.start, end, text: proposed }] };

  const wasText = str(base, "text");
  const wasHits = wasText === null ? [] : countOccurrences(wasText, anchor);
  const comparable = wasText !== null && wasHits.length === 1;
  const wasParagraph = comparable
    ? paragraphAround(wasText, wasHits[0].start, wasHits[0].start + anchor.length)
    : null;

  if (wasParagraph === nowParagraph) {
    return { outcome: "ready", detail: textDetail(nowParagraph, afterParagraph), apply };
  }
  return {
    outcome: "drifted",
    detail: textDetail(nowParagraph, afterParagraph),
    changedField: null,
    apply,
  };
}

/**
 * 正文那两类的判定入口（T4）：**有段号走段号，没有原样走老路**。
 *
 * 写成一层包装、而不是往那两个老函数里各插一段，是为了让「老条目行为一个字不变」成为
 * **结构上的保证**而不是靠小心：`assessTextReplace` / `assessTextInsert` 的函数体一个字
 * 没动，段号那一路根本进不去它们。
 *
 * **两个 kind 都包**：段号写在 `target` 上，`kind` 不新增（设计 §5）——「在第 3 段后
 * 插入」来的时候 kind 是 `text.insert`，「替换 / 删除第 N–M 段」来的时候是
 * `text.replace`。按 kind 分的话，后端把删除挂在 replace 上（它确实是），这一侧就会拿
 * 一个空锚点去老路上数命中。
 */
function assessText(
  byAnchor: (
    target: Record<string, unknown>,
    payload: Record<string, unknown>,
    base: Record<string, unknown>,
    work: WorkText,
  ) => ChangeVerdict,
) {
  return (
    target: Record<string, unknown>,
    payload: Record<string, unknown>,
    base: Record<string, unknown>,
    work: WorkText,
  ): ChangeVerdict => {
    const span = paragraphTarget(target);
    if (span === null) return byAnchor(target, payload, base, work);

    const chapterId = str(target, "chapter_id");
    const proposed = str(payload, "text");
    if (chapterId === null || proposed === null) {
      return { outcome: "unrecognised", kind: "text.replace" };
    }
    const current = work.chapters[chapterId];
    if (!exists(base) || current === undefined) return textMissing(proposed);
    return assessParagraphSpan(chapterId, span, target, proposed, current);
  };
}

/**
 * 段号那一路的判定（T4）。
 *
 * ## 三种下场
 *
 * - 切得出来、校验头也对上 → `ready`，`apply` 是换完之后的整章；
 * - 校验头对不上、或者段号越界 → **`drifted`**（卡上那句「原文已变」），作者手动处理。
 * - 记着那几段原文（`paragraph_texts`，EXP-BATCH2 单 2 · H1）的：第 N–M 段逐段对上才是 `ready`（不再只看校验头）；对不上是 `drifted`、**带
 *   `apply`**（作者 11-03 定 D-1：卡上照旧「覆盖应用」），落点和卡上那一句见 `landByTexts`。找不回、段号也越界的照旧没有 `apply`。
 *
 * **不许有第四种**：尤其不许在越界时截断到最后一段、或者在校验头对不上时照旧应用。
 * 那两种都会改掉另一段字，而屏幕上看着像成功了——这一路最要紧的就是这一句。
 *
 * 「删除第 N–M 段」顶上去的是空串。连着一处接缝一起删（`deletedSpan`）：只把那几段的字删掉、换行留着，
 * 章里就会留下一个空段，而作者说的是「删掉这几段」；删完剩下的接缝还是这一章原来的样子。
 */
function assessParagraphSpan(
  chapterId: string,
  span: ParagraphSpan,
  target: Record<string, unknown>,
  proposed: string,
  current: string,
): ChangeVerdict {
  const landed = landParagraphs(current, span, str(target, "head"), paragraphTexts(target, span));
  if (landed.at !== "found") {
    // 这一档没有 `apply`——切不出落点就没有「改完之后的样子」可给。卡上照旧是
    // 「原文已变」，而那一档本来就允许 `apply` 为 `null`（拆 / 合两类一直是这样）。
    const now = landed.at === "out-of-range" ? "" : paragraphAt(current, span);
    return {
      outcome: "drifted",
      detail: textDetail(now, proposed),
      changedField: null,
      apply: null,
    };
  }

  const { start, end } = landed;
  // 顶上去的字与区间**都来自上面那一次落点**，不在这里另算一份（理由写在
  // `paragraphReplacement` 上：各算一份会差一个换行，而那个差别在屏幕上看不见）。
  const text = paragraphReplacement(span, proposed);
  const replaced = current.slice(0, start) + text + current.slice(end);
  // 落点就是改动位置：插在第 N 段后面是第 N 段末尾那一点（换行补在前面，`paragraphReplacement`），换 / 删是那几段那一截（单 36 补）。
  const apply: ChangeApply = { to: "chapter", chapterId, text: replaced, edits: [{ start, end, text }] };
  /*
    记着原文、现在对不上（`landed.drift`）：「原文已变」，照旧给 `apply`（卡上「覆盖应用」，作者 11-03 定 D-1：~~对不上不给应用~~），落在
    `relocateParagraphs` 找回的那几段上；卡上那一句（`note`）说哪几段变了、按下去换掉哪几段。替 AI 按的那只手不按它（`aiDecisions.ts`）。
  */
  if (landed.drift !== undefined) {
    return {
      outcome: "drifted",
      detail: textDetail(current.slice(start, end), text),
      changedField: null,
      apply,
      note: landed.drift,
    };
  }
  return { outcome: "ready", detail: textDetail(current.slice(start, end), text), apply };
}

/** 那一条指着的那几段现在长什么样（切不出来就是空串）。给「原文已变」那一档说话用。 */
function paragraphAt(current: string, span: ParagraphSpan): string {
  const ranges = manuscriptParagraphRanges(current);
  const one = (oneBased: number) =>
    oneBased >= 1 && oneBased <= ranges.length ? ranges[oneBased - 1] : null;
  const row = span.of === "after" ? one(span.index) : one(span.from);
  return row === null ? "" : current.slice(row.from, row.to);
}

/**
 * `text.insert` —— 锚是空串，落点是**本章末尾**（`target` 里没有第二个位置字段，
 * 这是唯一不需要猜的落点）。
 *
 * 不计数、不切段：没有锚，就没有「别处」与「这一段」之分，整章就是它的语境。
 * 所以这里拿整章比 `base.text` 是对的，不会误伤——作者改过这一章，追加进去的语境
 * 就真的变了，该让他看一眼。
 */
function assessTextInsert(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const chapterId = str(target, "chapter_id");
  const proposed = str(payload, "text");
  if (chapterId === null || proposed === null) {
    return { outcome: "unrecognised", kind: "text.insert" };
  }

  const current = work.chapters[chapterId];
  if (!exists(base) || current === undefined) return textMissing(proposed);

  const apply: ChangeApply = { to: "chapter", chapterId, text: current + proposed, edits: [{ start: current.length, end: current.length, text: proposed }] };
  if (str(base, "text") === current) {
    return { outcome: "ready", detail: textDetail(current, current + proposed), apply };
  }
  return {
    outcome: "drifted",
    detail: textDetail(current, current + proposed),
    changedField: null,
    apply,
  };
}

/** `plan.node.body` —— payload 的键是 `description`，base 的键是 `body`。别读串。 */
function assessNodeBody(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const nodeId = str(target, "id");
  const proposed = str(payload, "description");
  if (nodeId === null || nodeId === "" || proposed === null) {
    return { outcome: "unrecognised", kind: "plan.node.body" };
  }

  const current = work.nodeBodies[nodeId];
  if (!exists(base) || current === undefined) return textMissing(proposed);

  const apply: ChangeApply = { to: "node", nodeId, body: proposed };
  if (str(base, "body") === current) {
    return { outcome: "ready", detail: textDetail(current, proposed), apply };
  }
  return {
    outcome: "drifted",
    detail: textDetail(current, proposed),
    changedField: "正文",
    apply,
  };
}

/**
 * `card.description` —— 写的是卡片在某一刻的那份描述。
 *
 * ## 认哪张卡：只信 `base`，不信 `target`
 *
 * `kind` 和 `id` 都从 `item.base` 取，**不从 `target` 取**。规矩和摘要那一头
 * （`VariantAWrite` 的 `lookupCardLabel`）是同一条：**按 id 反查，由查到的东西自报
 * 是什么**。`base.kind` 就是后端拿 `id` 在概念卡和关系卡里反查出来的那个真身
 * （`backend/change_set.py` 的 `proposal_base`），`target.kind` 是 AI 自己报的。
 *
 * 信错一边的后果具体到屏幕上：AI 把一张关系卡报成 `kind: "concept"`，这一层拿
 * `concept:rel1` 去查表查不到，一条**后端也认了的正常提议**就成了「我暂时不认识」。
 *
 * `base` 里没有可用的 `kind`（不是 `"concept"` 也不是 `"relation"`）时仍然走
 * 「我暂时不认识」。**拦这一道的理由是信任边界，不是「后端会赌」**：后端那侧
 * `supplied_kind != actual_kind` 会直接 `raise InvalidTarget`，本来就不会放行。
 * 前端仍然自己拦一道，是因为 `base` 是从另一个进程递过来、而且**在库里存过一段
 * 时间**的数据——那份校验哪天松了、或者这条条目是校验立起来之前存下的，都不会来
 * 通知这里。
 *
 * ## 改哪一刻：`base.at`
 *
 * `at` 为 `null` 是初始那份，否则是那一刻在场的那份（`base.description` 存的也正是
 * 那一份）。**比较对象和写入对象必须是同一份**，所以 `cardTextAt` 问的那一刻、
 * `apply.at` 写的那一刻，都是这同一个 `at`。
 *
 * 作者此刻停在哪一刻，这一层**不知道也不该知道**（裁决 Q5）。`at` 和作者当前时刻
 * 对不上时屏幕上那一段不会立刻变——**那个落差由面板说出来**。
 *
 * `base.kind`（`"concept"` / `"relation"`）与 `item.kind`（`"card.description"`）
 * 同名不同义，读的时候当心。
 */
function assessCardDescription(
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const cardKind = str(base, "kind");
  const cardId = str(base, "id");
  const proposed = str(payload, "description");
  if (
    (cardKind !== "concept" && cardKind !== "relation") ||
    cardId === null ||
    cardId === "" ||
    proposed === null
  ) {
    return { outcome: "unrecognised", kind: "card.description" };
  }

  // 没有这个键 = `null` = 改的是初始那一份。
  const at = str(base, "at");
  const current = work.cardTextAt(cardKind, cardId, at);
  if (!exists(base) || current === undefined) return textMissing(proposed);

  const apply: ChangeApply = { to: "card", cardKind, id: cardId, at, description: proposed };
  if (str(base, "description") === current) {
    return { outcome: "ready", detail: textDetail(current, proposed), apply };
  }
  return {
    outcome: "drifted",
    detail: textDetail(current, proposed),
    changedField: "描述",
    apply,
  };
}

/**
 * 「哪张卡」的键。折叠那一层和面板的 `cardOverrides` 用同一个函数，两边不各拼各的。
 *
 * **它不含 `at`。** 折叠的键要区分时刻，在这个串后面再接一段（见 `locate`）；
 * `cardOverrides` 问的永远是「作者现在停着的那一刻」，时刻是整张表共用的，不进键。
 */
export function cardDescriptionKey(kind: CardKind, id: string): string {
  return `${kind}:${id}`;
}

/* ==========================================================================
 * 结构族：改的不是一段字，是一条记录
 * ========================================================================== */

/**
 * 时间轴那五种提议改的是**一条记录的几个字段**，不是一段正文（设计文档 §8.1 / §8.2）。
 *
 * 这一族和文本族共用的只有「一条提议现在是什么情形」这个问题本身，答案的形状不共用：
 * 把「把 t3 挪到 t5 后面」先渲染成一句话再拿去 diff，屏幕上它和「把 t3 改名成 t5」
 * 长得几乎一样——两件毫不相干的事看起来是同一件，那是最坏的一条路。
 *
 * 字段名一律照设计文档 §7.1 那张表（`title` / `parent_id` / `exists_from` / …），
 * 和 `base` 里的键**同名**：`merge` 的两个实参因此是同一种东西，前后端共读的那份夹具
 * `contracts/structural-change-cases.json` 才写得出来。
 */

/** 字段名 → 给作者看的标签。**键照 §7.1 那张表和落地的合同用例，别自创。** */
const FIELD_LABELS = new Map<string, string>([
  ["title", "标题"],
  ["description", "描述"],
  ["parent_id", "上级"],
  ["after_id", "排在谁后面"],
  ["exists_from", "起于"],
  ["exists_until", "止于"],
  ["removed", "整条"],
  ["line_id", "所属脉络"],
  ["body", "正文"],
  // 关系那两端共用一个标签：屏幕上是「两端」两行，一行一头。它们**不是**同一个字段，
  // 所以键仍然是两个——合成一行会让「把甲换成乙」和「把乙换成甲」长得一模一样。
  ["a_id", "两端"],
  ["b_id", "两端"],
  // 作者 10-06：关系的 `type` 是分类（卡上的小标签），线上的字另起一格 `value`。~~`["type", "关系"]`~~。
  ["type", "分类"],
  ["value", "值"],
  ["directed", "有向"],
]);

/**
 * 结构族里那几个存 id 的字段，**各指着哪一族东西**。
 *
 * 键名在两族之间是撞的：`parent_id` / `after_id` 在时刻那几种里存的是时刻 id，在计划
 * 树那三种里存的是计划节点 id。所以「这个 id 是什么」不能靠键名一个人回答，得由 kind
 * 在 `CHANGE_KINDS` 里那一行说了算。
 *
 * **尤其不许写成「先查时刻，查不到再查计划节点」。** 两族恰好撞上同一个 id 时，那种
 * 写法会把一个计划节点显示成一条时刻的标题：不报错、不留痕，屏幕上那一行看着完全正常，
 * 而它说的是另一样东西。
 *
 * ~~`"relation"` 这一族一个字段都不翻：这一层手上没有概念卡的名字。~~ **2026-09-20 补上了**
 * （`WorkText.concept`）：`a_id` / `b_id` 翻成那两张卡现在的标题。原来那条理由（`cardTextAt`
 * 给的是描述不是标题）成立，办法是**再加一张表**，不是拿另一族的表去凑一个像模像样的答案。
 */
type IdFamily = "time" | "plan" | "relation";

/** 时刻那一族里存**时刻 id** 的字段。渲染时翻成时刻标题——作者不认识 `t7`。 */
const TIME_ID_FIELDS = new Set(["parent_id", "after_id", "exists_from", "exists_until"]);

/**
 * 计划树那一族里存**计划节点 id** 的字段。
 *
 * `line_id` **仍然不在里面**，而且这一条 2026-09-20 之后更要紧了：它存的是脉络 id，
 * 归下面那张 `LINE_ID_FIELDS` 管。拿节点表去查它，查不到时「查不到就原样显示」会把这件事
 * 盖住；真撞上同一个 id 时更糟——一根脉络会显示成一个节点的标题，不报错、不留痕。
 */
const PLAN_ID_FIELDS = new Set(["parent_id", "after_id"]);

/**
 * 计划树那一族里存**脉络 id** 的字段。**和上面那张分开，不合并**——合并就等于让一张表
 * 回答两族的 id，正是 `IdFamily` 抬头点名不许的那种写法。
 */
const LINE_ID_FIELDS = new Set(["line_id"]);

/** 关系那一族里存**概念卡 id** 的字段：屏幕上「两端」那两行。 */
const CARD_ID_FIELDS = new Set(["a_id", "b_id"]);

/** 一族记录拿哪个字段当「它叫什么」。删除那一行的「前」显示的就是它。 */
const NAME_FIELD: Record<IdFamily, string> = {
  time: "title",
  plan: "title",
  // 关系没有标题，线上的字（`value`）是它记录里最像名字的那一格。~~`type`~~：作者 10-06 起 `type` 是分类，那个字挪进了 `value`。
  relation: "value",
};

function labelOf(key: string): string {
  return FIELD_LABELS.get(key) ?? key;
}

/**
 * 一个字段的值渲染成给人看的样子。
 *
 * **id 翻成名字，翻哪一张表由 `family` 说了算**（见 `IdFamily`）。翻不出来（那条已经
 * 不在了）就把 id 原样摆出来，**不回 `null`**：`null` 在这一层是「这一头没有」（顶层 /
 * 排在最前 / 不设限），拿它当「查不到」用，屏幕上那两件事就分不开了。
 *
 * 布尔要单说一句（`directed`）：不说的话它会掉进最后那个 `null`，于是「有向」那一行
 * 两侧都是空的——一次真的改动在屏幕上长成了没有改动。
 */
function renderValue(
  key: string,
  value: unknown,
  work: WorkText,
  family: IdFamily,
): string | null {
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value !== "string") return null;
  /*
    查不到名字（多半是这条对话里新提、还没进书的那一条，或者已经删掉的）：~~原样摆 id~~——作者 2026-10-15：「删除一切莫名其妙出现的编号、
    主键等uuid系乱码」。原值长得像编号（`looksLikeId`）就说「书里没有的〈它〉」，不像（样书里的短 id、AI 照写的词）照旧原样。
  */
  // 书里查不到、却是这条对话里还待处理的提议新铸的那一样：写它的标题（`pendingName`，单子 fe-pending-names），问不到才是上面那一句。
  const unresolved = (noun: string) => work.pendingName?.(value) ?? (looksLikeId(value) ? `书里没有的${noun}` : value);
  if (family === "time") {
    return TIME_ID_FIELDS.has(key) ? work.timePoint(value)?.title ?? unresolved("一个时间点") : value;
  }
  if (family === "plan") {
    /*
      **两张表，各查各的**：节点那几格查 `planNode`，「所属脉络」查 `storyLine`。
      写成「先查节点、查不到再查脉络」的话，两族恰好撞上同一个 id 时，屏幕上那一行会
      把一根脉络说成一个节点——理由写在 `IdFamily` 抬头。
    */
    if (PLAN_ID_FIELDS.has(key)) return work.planNode(value)?.title ?? unresolved("一个计划节点");
    if (LINE_ID_FIELDS.has(key)) return work.storyLine(value)?.title ?? unresolved("一条故事线");
    return value;
  }
  if (family === "relation") {
    // 「两端」那两行：翻成那两张概念卡现在的标题（2026-09-20 补，见 `IdFamily`）。
    return CARD_ID_FIELDS.has(key) ? work.concept(value)?.title ?? unresolved("一张设定卡") : value;
  }
  return value;
}

/**
 * 一条（或几条叠起来的）结构提议摆给作者看的那几行。
 *
 * `overlay` 只含**真的要写下去**的字段，所以这里出来的每一行都是真的变了的
 * （§3.3「只摆真的变了的字段」）。比的是记录里的**原值**，不是渲染出来的标题：
 * 两个文件夹重名的时候，比标题会把一次真的移动判成「没变」。
 *
 * `removed` 是 §8.4 规则 3 的前半句：**一条删除吞掉同一处前面的一切**，只剩
 * 「整条 → 删除」这一行。不然屏幕上会同时出现「标题：甲 → 乙」和「整条：删除」，
 * 那是在说一件自相矛盾的事。
 */
function facesOf(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
  work: WorkText,
  family: IdFamily,
): StructuralDetail {
  if (overlay["removed"] === true) {
    const label = labelOf("removed");
    // 「前」那一格摆的是这条记录**叫什么**，各族拿的字段不同（`NAME_FIELD`）。
    const name = NAME_FIELD[family];
    return {
      of: "structural",
      before: { removed: { label, value: renderValue(name, base[name], work, family) } },
      after: { removed: { label, value: "删除" } },
    };
  }
  const before: Fields = {};
  const after: Fields = {};
  /*
    **整条记录是新建的时候，「前」那一侧一行都不摆。**

    作者 2026-09-20：「新增的内容不需要~(无)~，看着很丑。所有修改应该都可以写成 diff
    形式。」摆一排划着删除线的「（无）」，是在说「原来有个叫（无）的值，被改掉了」
    ——那不是发生过的事。

    **和「这一个字段原来是空的」分得开，这一点要紧**：一次**移动**里 `after_id` 从
    `null`（排在最前）变成某一条，那是真的改动，「（无）→ 名册被点」这句话是对的、
    必须留着。所以判据在这里、在「有没有 base」这一层，不在渲染那一层按值是不是
    `null` 猜——那样两件事就混成一件了。
  */
  const isNewRecord = Object.keys(base).length === 0;
  for (const [key, value] of Object.entries(overlay)) {
    /*
      **这条记录自己的 id 不摆在屏幕上**（作者 2026-09-20：「id 和所属脉络都是乱码，
      可能是章的 id，但是给我的信息为0，我希望显示的是原本的章信息。id部分不重要，
      可以删去不显示。」）。

      它对作者的信息量是零：新建一条记录时那一行永远是「（无）→ 一串刚生出来的 ULID」，
      而那串 id 是程序自己发的，作者既没法认也没法改。别的 id 字段（上级、排在谁后面）
      指的是**别的东西**，那几个该翻成名字、不该删——这里删掉的只有「它自己是谁」。

      **送给 AI 的那一份不受影响**：这个函数造的是给人看的那几行（`ChangeDetail`），
      提议的载荷走的是另一条路。
    */
    if (key === "id") continue;
    const was = base[key] ?? null;
    if (was === value) continue;
    const label = labelOf(key);
    if (!isNewRecord) {
      before[key] = { label, value: renderValue(key, was, work, family) };
    }
    after[key] = { label, value: renderValue(key, value, work, family) };
  }
  return { of: "structural", before, after };
}

/**
 * `merged` 相对 `before` 真的改了的那几个字段。
 *
 * 折叠层的「逐字段后来居上」（§8.4 规则 2）就是把这些覆盖层依次叠起来：
 * `{ ...changed, ...overlay }`。之所以一句话就说完，靠的是 `merge` 那一族是**纯覆盖**
 * ——除了原样带走 `before`，每个实现只往上盖它自己那几个字段。
 */
function overlayOf(
  before: Record<string, unknown>,
  merged: Record<string, unknown>,
): Record<string, unknown> {
  const overlay: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(merged)) {
    if (before[key] !== value) overlay[key] = value;
  }
  return overlay;
}

/** 一条时刻现在的样子，键照 §7.1 那张表——和 `base` 同名，`merge` 才叠得上去。 */
function timePointRecord(now: TimePointNow): Record<string, unknown> {
  return {
    title: now.title,
    description: now.description,
    parent_id: now.parentId,
    after_id: now.afterId,
  };
}

/** 一条计划节点现在的样子，键照合同用例里那几个——和 `base`、和 `merge` 的实参同名。 */
function planNodeRecord(now: PlanNodeNow): Record<string, unknown> {
  return {
    line_id: now.lineId,
    parent_id: now.parentId,
    after_id: now.afterId,
    title: now.title,
    body: now.body,
  };
}

/** 一条关系现在的样子，键同上。**没有 `title` 这一格**，关系不叫名字，叫 `type`。 */
function relationRecord(now: RelationNow): Record<string, unknown> {
  return {
    a_id: now.aId,
    b_id: now.bId,
    type: now.type,
    value: now.value,
    directed: now.directed,
    description: now.description,
  };
}

/**
 * 一个「时刻 id 或者 null」的字段。
 *
 * 回 `undefined` 是「这个键的值既不是 id 也不是 null」——那是形状不对，不是「没有」。
 * 三种情形必须分得开：`"t3"`（指着一条时刻）、`null`（顶层 / 排在最前 / 不设限）、
 * 键根本不在（这一条没提这个字段）。
 */
function idOrNull(source: Record<string, unknown>, key: string): string | null | undefined {
  const value = source[key];
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

/**
 * 在场区间的一头指到的时刻还在不在。
 *
 * 三种情形只有一种要查：没给这一头（`undefined`）是「这一条没提它」，`null` 是
 * 「不设限」——两种都永远成立；只有指名道姓的那一种要看那条时刻是否还在树上。
 */
function endpointExists(end: string | null | undefined, work: WorkText): boolean {
  return end === undefined || end === null || work.timePoint(end) !== undefined;
}

/**
 * 「插到这个位置」这个落点还在不在。`time.point.add` 与 `time.point.move` 共用这一个。
 *
 * `parentId` 为 `null` 是顶层，`afterId` 为 `null` 是排在这一层的最前——两种都是真值，
 * 永远成立。指名道姓的那两种要查：文件夹得还在，而且 `after_id` 那条得**真的在那一层**
 * ——它在别的层里，「排在它后面」根本不是这一层的一个位置。这两种也正是 `model.ts` 的
 * `positionAfter` 算不出槽号的情形。
 *
 * 上级还得**是分组**（单子 fe-deferred-batch 第 4 条）：~~只问在不在~~，老清单里 `parent_id` 指到时间点的那种判成能应用，
 * 作者一点就 422（后端 `timeline._validate_parent`）。为什么落不下去由 `parentNotFolder` 说。
 */
function landingExists(
  parentId: string | null,
  afterId: string | null,
  work: WorkText,
): boolean {
  if (parentId !== null && work.timePoint(parentId)?.kind !== "folder") return false;
  if (afterId === null) return true;
  const after = work.timePoint(afterId);
  return after !== undefined && after.parentId === parentId;
}

/**
 * 上级在、却是一个时间点：落不下去的那一句，说法同后端 `TimeLandings._why_broken`。别的落不下去（上级不在、前一个不在那一层）
 * 照旧不说话（`undefined`），卡上还是「目标已经找不到」那一档。
 */
function parentNotFolder(parentId: string | null, work: WorkText): string | undefined {
  if (parentId === null) return undefined;
  const parent = work.timePoint(parentId);
  return parent !== undefined && parent.kind !== "folder" ? `放进的「${parent.title}」是时间点，不是分组` : undefined;
}

/**
 * 计划树上「插到这个位置」这个落点还在不在。`plan.node.add` 与 `plan.node.move` 共用。
 *
 * **不许复用上面那个 `landingExists`。** 那一个查的是 `work.timePoint`，而且它心里的
 * 「同一层」只有 `parentId` 一维；计划树的一层是**同一根脉络 + 同一个上级**两件事一起
 * 说的。拿时间轴那一个来查，一个指着别根脉络（或者别的上级）里的 `after_id` 会被判成
 * 落得下去，采纳时 `positionAfter` 算不出槽号——屏幕上是一次点了没反应。
 *
 * 三种情形和时间轴那一个同构：`parentId` 为 `null` 是这根脉络的顶层，`afterId` 为
 * `null` 是排在这一层的最前，两种都是真值。
 */
function planLandingExists(
  lineId: string,
  parentId: string | null,
  afterId: string | null,
  work: WorkText,
): boolean {
  // 顶层最前（parent/after 都是 null）也必须先确认脉络存在。
  // 旧的 plan.node.add 记录可能把 chapter id 当成 line_id；若这里直接放行，
  // assess 会给出 planNodeAdd，卡片就会变成可点击但跳不到任何真实计划树。
  if (work.storyLine(lineId) === undefined) return false;
  if (parentId !== null && work.planNode(parentId) === undefined) return false;
  if (afterId === null) return true;
  const after = work.planNode(afterId);
  return after !== undefined && after.lineId === lineId && after.parentId === parentId;
}

/**
 * 关系的一端指到的那张概念卡还在不在。
 *
 * 这一层没有专门的概念查表，`cardTextAt` 查不到就是那张卡不在树上——后端
 * `change_set.py` 在提议那一刻也拿两端的存在性当门（`InvalidTarget`），这里是同一道门
 * 在采纳那一刻再问一遍：卡是提议之后被作者删掉的，这一条就无处可落。
 */
function conceptExists(id: string, work: WorkText): boolean {
  return work.cardTextAt("concept", id, null) !== undefined;
}

/**
 * 合并的结果：叠好的那份记录，或者「这一条落不下去」。
 *
 * 包一层是为了和记录本身分得开：`merged` 是一份任意键的 `Record`，一条真的带
 * `skip` 字段的记录不该被读成一次跳过。
 */
export type MergeSkipReason = "unrecognised" | "removed";
export type MergeResult = { merged: Record<string, unknown> } | { skip: MergeSkipReason };

/**
 * 五个 `merge` 都是**纯覆盖**：原样带走 `before`，只往上盖自己那几个字段。
 *
 * 这条性质就是 §8.4 规则 2「逐字段后来居上」能一句话说完的原因——折叠层把这些覆盖层
 * 依次叠起来即可，不需要谁记得「上一笔改的是哪几个字段」。任何一个实现开始读 `before`
 * 的值来决定写什么，这条性质就没了。
 *
 * 它们都拿不到 `work`：和文本族的 `land` 同一条界线（`contracts/structural-change-cases.json`
 * 是两侧共读的正文，后端那一份也只有这三样）。所以「落点还在不在」「有没有漂」这类要
 * 看当前作品的判断一律不在这一层，在 `assess` 里。
 */
function mergeTimePointRename(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  const title = str(payload, "title");
  const description = str(payload, "description");
  // 两个字段都没给：这一条什么也没说，不是「改成空的」。
  if (title === null && description === null) return { skip: "unrecognised" };
  // 空标题不是一次改名（和 `time.point.add` 同一条口径）：树上一条没有标题的时刻
  // 作者根本认不出来。**`description` 为空是真的一件事**——那是「把描述清掉」。
  if (title === "") return { skip: "unrecognised" };
  const merged = { ...before };
  if (title !== null) merged["title"] = title;
  if (description !== null) merged["description"] = description;
  return { merged };
}

function mergeTimePointMove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  const parentId = idOrNull(payload, "parent_id");
  const afterId = idOrNull(payload, "after_id");
  // 两个都得给：只说挪到哪个文件夹底下、不说排在哪儿，落点是猜的。
  if (parentId === undefined || afterId === undefined) return { skip: "unrecognised" };
  return { merged: { ...before, parent_id: parentId, after_id: afterId } };
}

/**
 * 删除写成一个字段 `removed: true`，而不是回一份空记录。
 *
 * 这样它才叠得进同一条覆盖链：后面还有别的改动时，「前面已经删过了」是记录上读得到的
 * 一件事（见 `mergeChange` 里那道闸），而不是要折叠层另记一份状态。
 */
function mergeTimePointRemove(
  _target: Record<string, unknown>,
  _payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  return { merged: { ...before, removed: true } };
}

function mergeCardExistence(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  // `null` 是真值（「从头就在」/「一直在」），所以「给了这个键」要用 `in` 判，不拿值判。
  const hasFrom = "exists_from" in payload;
  const hasUntil = "exists_until" in payload;
  const from = idOrNull(payload, "exists_from");
  const until = idOrNull(payload, "exists_until");
  if (!hasFrom && !hasUntil) return { skip: "unrecognised" };
  if ((hasFrom && from === undefined) || (hasUntil && until === undefined)) {
    return { skip: "unrecognised" };
  }
  const merged = { ...before };
  if (hasFrom) merged["exists_from"] = from ?? null;
  if (hasUntil) merged["exists_until"] = until ?? null;
  return { merged };
}

/**
 * `time.point.add` 是唯一从 `target` 里读位置的：它的 `target` 指的是**一个位置**，
 * 不是一条已经存在的记录（§7.1）。
 *
 * 描述**只在给了的时候才写**：没给就一行都不出，而不是写一个空字符串——「没提这件事」
 * 和「把描述改成空」在屏幕上是两回事。
 */
function mergeTimePointAdd(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  const title = str(payload, "title");
  const parentId = idOrNull(target, "parent_id");
  const afterId = idOrNull(target, "after_id");
  if (title === null || title === "" || parentId === undefined || afterId === undefined) {
    return { skip: "unrecognised" };
  }
  const merged: Record<string, unknown> = {
    ...before,
    title,
    parent_id: parentId,
    after_id: afterId,
  };
  const description = str(payload, "description");
  if (description !== null) merged["description"] = description;
  return { merged };
}

/**
 * `directed` 收成布尔这一步，**只有这一份**：`merge` 要它写进记录，`assess` 要它填
 * `ChangeApply`。两处各写一遍，哪天口径一动就会剩下一处没跟上，而屏幕上说「有向」、
 * 采纳下去写成无向，中间不报任何错。
 *
 * 口径照后端 `structural_change.py` 的 `bool(payload.get("directed", False))`：缺省
 * 是 `false`，给了什么都按真值收。**不写成 `=== true`**——那样一个 `directed: 1` 会
 * 在这一侧收成 `false`、在后端收成 `True`，两边对同一条提议给出不同的答案。
 */
function directedOf(payload: Record<string, unknown>): boolean {
  return Boolean(payload["directed"]);
}

/**
 * `plan.node.add` —— 往计划树上插一条新节点。
 *
 * `id` 是**后端在提议那一刻就铸好的那个 ULID**，不是这一侧现造的：同一轮里 agent 常常
 * 接着提「把刚才那个节点的正文改成…」，那一条指名道姓就是这个 id。
 *
 * `body` 用**键在不在**判，不是 `?? ""`（和 `mergeCardExistence` 同一条口径）：后端是
 * `payload.get("body", "")`，缺这个键才补空串。写成 `?? ""` 的话，一条 `body: null`
 * 会在这一侧变成空串、在后端留着 `None`，两份合出来的记录从此不是同一份。
 */
function mergePlanNodeAdd(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  const id = str(payload, "id");
  const title = str(payload, "title");
  if (id === null || title === null || title === "") return { skip: "unrecognised" };
  const lineId = str(target, "line_id");
  const parentId = idOrNull(target, "parent_id");
  if (lineId === null || parentId === undefined) return { skip: "unrecognised" };
  return {
    merged: {
      ...before,
      id,
      line_id: lineId,
      parent_id: parentId,
      // 后端这一格是 `target.get("after_id")`，不校验；缺键与 `null` 都是「排在最前」。
      after_id: target["after_id"] ?? null,
      title,
      body: "body" in payload ? payload["body"] : "",
    },
  };
}

/** `plan.node.remove` —— 删一条计划节点。写的是一面旗，**不是把字段清空**。 */
function mergePlanNodeRemove(
  target: Record<string, unknown>,
  _payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  if (str(target, "id") === null) return { skip: "unrecognised" };
  return { merged: { ...before, removed: true } };
}

/**
 * `plan.node.move` 的 payload 说的是挪到哪儿（spec「提议形状」）：
 *
 * - **新形状**三格总带（`line_id` / `parent_id` / `after_id`，后两格可以是 `null`）——缩进、提级、跨层、跨线都记成它，落点在记提议那一刻
 *   就算好了；
 * - **老形状**（迁移前记的）只有 `after_id`：同一条线、同一个上级底下换先后。
 *
 * **靠「payload 里有没有 `line_id` 这个键」分**（spec 原话），不靠值：一条新形状的提议 `line_id` 写坏了（不是字、空串）是形状不对，
 * 不许退回老形状去读——那样它会被当成「原地换先后」悄悄采纳下去。新形状三格缺一格同样是形状不对。形状不对回 `null`。
 */
type PlanMoveIntent =
  | ({ shape: "spot" } & PlanSpot)
  | { shape: "legacy"; afterId: string | null };

function planMoveIntent(payload: Record<string, unknown>): PlanMoveIntent | null {
  if (!("line_id" in payload)) {
    const afterId = idOrNull(payload, "after_id");
    return afterId === undefined ? null : { shape: "legacy", afterId };
  }
  const lineId = str(payload, "line_id");
  const parentId = idOrNull(payload, "parent_id");
  const afterId = idOrNull(payload, "after_id");
  if (lineId === null || lineId === "" || parentId === undefined || afterId === undefined) return null;
  return { shape: "spot", lineId, parentId, afterId };
}

/**
 * `plan.node.move` —— 挪一个节点（作者 10-07：缩进、提级、挪到别的上级或别的线；~~同层挪动，只改「排在谁后面」~~）。
 *
 * **读的是 `payload`，`target` 那一格只回答「挪哪一条」。** 合同用例 `plan-node/move-keeps-after-id` 就是照着这一点摆的：它的
 * `target.after_id` 是一个故意写错的值。两格同名，抄错一格不会有任何东西报错，只是那一条挪到了别的地方。签名上因此拿不到 `target`
 * 的值——只留一个存在性检查在 `assess` 那一层。
 *
 * 新形状三格一起盖上去；老形状照旧只盖 `after_id`（老合同用例一字不差）。可空那几格用**键在不在**判（`planMoveIntent`）：`null` 是
 * 「顶层」「排第一个」，是真的要写的值。
 */
function mergePlanNodeMove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  const intent = planMoveIntent(payload);
  if (intent === null) return { skip: "unrecognised" };
  if (intent.shape === "legacy") return { merged: { ...before, after_id: intent.afterId } };
  return { merged: { ...before, line_id: intent.lineId, parent_id: intent.parentId, after_id: intent.afterId } };
}

/**
 * `relation.add` —— 新建一条关系。两端在 `target` 上（那是「挂在哪两张卡之间」），
 * 关系本身的几格在 `payload` 上。
 *
 * 两端相同直接不认：一条自己连自己的关系在图上没有任何意义，后端也在同一处挡掉。
 */
function mergeRelationAdd(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  const id = str(payload, "id");
  /*
    分类可以空着、线上的字另起一格（作者 10-06）。~~`type === ""` 不认~~。**这里不照迁移换算老提议**（没有 `value` 的那种）：合并是
    结构族那份前后端共用的合同（`contracts/structural-change-cases.json`），老形状原样合、原样交出去；换算是判定那一层的事
    （`assessRelationAdd`）。
  */
  const type = str(payload, "type");
  const value = "value" in payload ? str(payload, "value") : "";
  const description = str(payload, "description");
  if (id === null || type === null || value === null || description === null) {
    return { skip: "unrecognised" };
  }
  const aId = str(target, "a_id");
  const bId = str(target, "b_id");
  if (aId === null || bId === null || aId === bId) return { skip: "unrecognised" };
  return {
    merged: {
      ...before,
      id,
      a_id: aId,
      b_id: bId,
      type,
      // 只在提议里带了 `value` 时才有这一格：结构族合并那份合同（`contracts/structural-change-cases.json`，前后端各跑一遍）里的老用例
      // 没有它，合出来的记录照旧一字不差。
      ...("value" in payload ? { value } : {}),
      directed: directedOf(payload),
      description,
    },
  };
}

/** `relation.remove` —— 删一条关系。和 `plan.node.remove` 一样，写旗不清字段。 */
function mergeRelationRemove(
  target: Record<string, unknown>,
  _payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  if (str(target, "id") === null) return { skip: "unrecognised" };
  return { merged: { ...before, removed: true } };
}

/**
 * 结构族「目标已经找不到」这一档。
 *
 * 给的是**这一条本来想改成什么样**——把 `merge` 叠到一份空记录上，得到的就是它要写的
 * 那几个字段。**不为那条已经不在的记录造一份空的现值**（§8.8 末段）：它不在了，
 * 「它现在是什么样」就没有答案，编一个出来是在屏幕上摆一条不存在的记录。
 */
function structuralMissing(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  work: WorkText,
  /** 落不下去的那一句人话；只有说得出具体原因的那几种给（`ChangeVerdict` 的 `missing.why`）。 */
  why?: string,
): ChangeVerdict {
  // 和下面 `structuralVerdict` 同一道门：`mergeChange` 对表里没有的 kind 已经是
  // `skip`，所以 `family === null` 走到的是同一支，不多一种行为，只是把「哪一族」
  // 从表里取出来递下去。
  const family = structuralFamily(kind);
  const outcome = mergeChange(kind, target, payload, {});
  if (family === null || "skip" in outcome) return { outcome: "unrecognised", kind };
  return {
    outcome: "missing",
    detail: { of: "structural", after: facesOf({}, outcome.merged, work, family).after },
    ...(why === undefined ? {} : { why }),
  };
}

/**
 * 结构族「记录还在」这一档的收尾：把提议叠到现值上，两边逐字段摆出来。
 *
 * `drift` 是**每一条自己**算出来的那句话（比哪几个字段只有它知道），`null` 是没漂。
 * 叠出「后」的那一步走的是 `mergeChange`，和折叠层、和后端读的是同一份夹具——
 * 判定和合并因此不可能各算各的。
 */
function structuralVerdict(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  current: Record<string, unknown>,
  work: WorkText,
  drift: string | null,
  apply: ChangeApply,
): ChangeVerdict {
  const family = structuralFamily(kind);
  const outcome = mergeChange(kind, target, payload, current);
  if (family === null || "skip" in outcome) return { outcome: "unrecognised", kind };
  const detail = facesOf(current, overlayOf(current, outcome.merged), work, family);
  if (drift === null) return { outcome: "ready", detail, apply };
  return { outcome: "drifted", detail, changedField: drift, apply };
}

/**
 * `time.point.rename` —— 改一条时刻的标题 / 描述。`payload` 与 `base` 的键同名。
 *
 * **漂移只比这一条要写的那几个字段**（§8.3）：作者自己改了描述，不该让一条只改标题
 * 的提议喊冲突——和文本族「比你要覆盖的那一段」是同一条口径。
 */
function assessTimePointRename(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(target, "id");
  const title = str(payload, "title");
  const description = str(payload, "description");
  if (id === null || id === "" || (title === null && description === null) || title === "") {
    return { outcome: "unrecognised", kind: "time.point.rename" };
  }

  const now = work.timePoint(id);
  if (!exists(base) || now === undefined) {
    return structuralMissing("time.point.rename", target, payload, work);
  }

  const patch: { title?: string; description?: string } = {};
  if (title !== null) patch.title = title;
  if (description !== null) patch.description = description;

  const drift =
    title !== null && str(base, "title") !== now.title
      ? labelOf("title")
      : description !== null && str(base, "description") !== now.description
        ? labelOf("description")
        : null;

  return structuralVerdict(
    "time.point.rename",
    target,
    payload,
    timePointRecord(now),
    work,
    drift,
    { to: "timePointEdit", id, patch },
  );
}

/**
 * `time.point.move` —— 把一条时刻挪到别处。
 *
 * `payload` 的两个字段**都得给**：只说挪到哪个文件夹底下、不说排在哪儿，落点就是猜的。
 */
function assessTimePointMove(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(target, "id");
  const parentId = idOrNull(payload, "parent_id");
  const afterId = idOrNull(payload, "after_id");
  if (id === null || id === "" || parentId === undefined || afterId === undefined) {
    return { outcome: "unrecognised", kind: "time.point.move" };
  }

  const now = work.timePoint(id);
  if (!exists(base) || now === undefined || !landingExists(parentId, afterId, work)) {
    return structuralMissing("time.point.move", target, payload, work, parentNotFolder(parentId, work));
  }

  // 漂移是**逐字段比 `base` 与现值**，一个字段一句。删掉任意一句，那半边就不咬了。
  const drift =
    str(base, "parent_id") !== now.parentId
      ? labelOf("parent_id")
      : str(base, "after_id") !== now.afterId
        ? labelOf("after_id")
        : null;

  return structuralVerdict(
    "time.point.move",
    target,
    payload,
    timePointRecord(now),
    work,
    drift,
    { to: "timePointMove", id, parentId, afterId },
  );
}

/**
 * `time.point.remove` —— 删掉一条时刻（或者连内容删掉一个文件夹：同一类，`target.id` 指着文件夹就是）。`payload` 是空的：要说的话全在 kind 里。
 *
 * 漂移比的是标题：这条提议提出之后作者给它改过名，那多半已经不是 agent 当时说的那一条
 * 了，删之前该让他看一眼。~~这一单面板上不出现任何影响面数字（那是 C-2b）~~——EXP-BATCH4 单 18 · P1：卡上按现在的书列全会带走什么
 * （`timeRemoveFace`，同作者自己删时那个确认框），采纳前问作者（`remote.gate`）。判定照旧只管能不能、漂没漂。
 */
function assessTimePointRemove(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(target, "id");
  if (id === null || id === "") {
    return { outcome: "unrecognised", kind: "time.point.remove" };
  }

  const now = work.timePoint(id);
  if (!exists(base) || now === undefined) {
    return structuralMissing("time.point.remove", target, payload, work);
  }

  const drift = str(base, "title") !== now.title ? labelOf("title") : null;

  return structuralVerdict(
    "time.point.remove",
    target,
    payload,
    timePointRecord(now),
    work,
    drift,
    { to: "timePointRemove", id },
  );
}

/**
 * 「删时间点」那张卡上要说的几件事（卡面那一支，`proposalFaces.tsx` 的 `TimeRemoveRows`；EXP-BATCH4 单 18 · P1，作者 11-03「按建议派」）：
 *
 * - 删的是哪一个：时间点还是文件夹（`kind`），名字（`shown`）划掉 → 删除；
 * - 文件夹里一起删掉的那几个时间点（还有下级文件夹）逐个点名（`members`，`timeDeleteMembers`）；
 * - 会受影响的那几样（`effects`），只摆不是 0 的——话和数同作者自己在时间轴里删时那个确认框（`timeDeleteEffects`），框里 0 的那几句也照摆。
 *
 * 按**现在的书**现算（`WorkText.timeDelete`）：卡挂着的时候作者又钉了几章到那一刻，卡上跟着变，采纳那一刻的框说的也是同一组数。
 * 那一刻 / 那个文件夹已经不在（`missing`、已采纳）、接线层没给那一格（老夹具）回 `null`，卡上照通用那一路（「整条 → 删除」）。
 * ~~「时间点删除 · 卷一 · 青绫 / 整条：卷一 · 青绫 → 删除」~~：文件夹也叫时间点、连带删掉的 7 个时刻 / 3 张卡的快照 / 6 个计划节点……一个字没提。
 */
export type TimeRemoveFace = {
  kind: "point" | "folder";
  shown: string;
  members: string | null;
  effects: readonly TimeDeleteEffect[];
};

export function timeRemoveFace(item: ChangeItemView, work: WorkText): TimeRemoveFace | null {
  if (item.kind !== "time.point.remove") return null;
  const id = str(item.target as Record<string, unknown>, "id");
  if (id === null || id === "") return null;
  const impact = work.timeDelete?.(id);
  if (impact === undefined) return null;
  return {
    kind: impact.kind,
    shown: impact.title,
    members: timeDeleteMembers(impact),
    effects: timeDeleteEffects(impact).filter((effect) => effect.count > 0),
  };
}

/** 卡上「时间点」/「文件夹」那一格（同时间轴详情抬头那两种说法）。卡面（`TimeRemoveRows`）、复制（`proposalCopy.ts`）共用。 */
export const TIME_REMOVE_LABEL: Readonly<Record<TimeRemoveFace["kind"], string>> = { point: "时间点", folder: "文件夹" };

/** 「删时间点」那一类指着文件夹时卡上的类名（同「时间分组新增」「时间分组解散」）。~~也叫「时间点删除」~~（EXP-BATCH4 P1）。 */
export const TIME_FOLDER_REMOVE_NAME = "时间分组删除";

/**
 * 「删时间点」那一条删的是不是文件夹：卡的类名（`cardNameParts`）、「过程」那一步（`toolSummary.ts`）共用。
 *
 * 提议记下的 `base` 里有 `isGroup`（be 909fd9d 起，合同 `contracts/proposal-payloads.json` 的 `bases`）就照它——采纳以后文件夹没了也还是
 * 「时间分组删除」。~~只能问现在的书，采纳以后退回「时间点删除」~~（单 18 报的那一处）。之前记下的老条目没有这一格：照旧问 `now`（现在的书；
 * 手上没有书的那一层给 `() => false`，同老样子叫「时间点删除」）。
 */
export function timeRemoveIsGroup(base: unknown, now: () => boolean): boolean {
  const said = base !== null && typeof base === "object" ? (base as Record<string, unknown>).isGroup : undefined;
  return typeof said === "boolean" ? said : now();
}

/**
 * `card.existence` —— 改一张卡的在场区间。
 *
 * **认哪张卡只看 `base`，不看 `target`**，理由与 `assessCardDescription` 那一段一字
 * 不差（`base.kind` 是后端按 id 反查出来的真身，`target.kind` 是 AI 自报的）。所以
 * 这里的签名也拿不到 `target`。
 *
 * `null` 是真值：`exists_from: null` 是「从头就在」，`exists_until: null` 是「一直在」。
 * 所以「给了这个键」和「这个键的值是 `null`」必须分得开——用 `in` 判，不拿值判。
 */
function assessCardExistence(
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const cardKind = str(base, "kind");
  const cardId = str(base, "id");
  const hasFrom = "exists_from" in payload;
  const hasUntil = "exists_until" in payload;
  const from = idOrNull(payload, "exists_from");
  const until = idOrNull(payload, "exists_until");
  if (
    (cardKind !== "concept" && cardKind !== "relation") ||
    cardId === null ||
    cardId === "" ||
    (!hasFrom && !hasUntil) ||
    (hasFrom && from === undefined) ||
    (hasUntil && until === undefined)
  ) {
    return { outcome: "unrecognised", kind: "card.existence" };
  }

  // 区间的两头指的是时刻。指到一条已经不在的时刻上，这一条就无处可落。
  const now = work.cardExistence(cardKind, cardId);
  const landed = endpointExists(from, work) && endpointExists(until, work);
  if (!exists(base) || now === undefined || !landed) {
    return structuralMissing("card.existence", {}, payload, work);
  }

  const patch: { existsFrom?: string | null; existsUntil?: string | null } = {};
  if (hasFrom) patch.existsFrom = from ?? null;
  if (hasUntil) patch.existsUntil = until ?? null;

  const drift =
    hasFrom && (idOrNull(base, "exists_from") ?? null) !== now.existsFrom
      ? labelOf("exists_from")
      : hasUntil && (idOrNull(base, "exists_until") ?? null) !== now.existsUntil
        ? labelOf("exists_until")
        : null;

  return structuralVerdict(
    "card.existence",
    // `merge` 那一支也不读 `target`；递一个空的进去，这一层就连「顺手读回 AI 自报的
    // 那个 kind」这条路都没有。
    {},
    payload,
    { exists_from: now.existsFrom, exists_until: now.existsUntil },
    work,
    drift,
    { to: "cardExistence", cardKind, id: cardId, patch },
  );
}

/**
 * 「改在场区间」那张提议卡上画什么（作者 10-15：「现在修改设定卡的在场退场时间时，预览卡片中无显示，需要添加对应显示」）。
 *
 * ~~走通用那一路（`structuralVerdict` → `facesOf` → `FieldRows`）~~：那一路拿**现在的书**当「前」、两头一样的格子跳过不画——
 *
 * - 已采纳的那一条：现在的书已经就是改后那样，两头一样，**一格都不剩，卡上只剩抬头和理由**（真书里那一条就是这样：
 *   `{"exists_until": null}`、已采纳）；
 * - 待处理的那一条要是没改出东西（AI 把本来就「一直在」的卡又提成「一直在」），同样一格都不剩。
 *
 * 所以这一类自己拼：**提议里给了的那一头**各一行（只改一头的，另一头不写），「前」取——
 *
 * - 待处理：现在的书（采纳时改的就是它；漂移照旧由判定那一层说）；书里查不到这张卡就退回提议那一刻记下的 `base`；
 * - 已处理（已采纳 / 已拒绝 / 被顶掉 / 失效）：提议那一刻记下的 `base`——画的是它当初提的那一笔，不拿现在的书重判（同 `settledShow`）。
 *
 * 字照全书别处的说法（`cardTemplates.ts`、历史记录）：「登场」「退场」，`null` 那一头写「一开始就在」「一直在」；时刻写名字，查不到的
 * 不印编号（`looksLikeId`），说成「书里没有的一个时间点」。两头一样的那一行照样画、标「（不变）」，不让卡面空着。
 *
 * 不是这一类、或者 payload 里两头都没给 / 给了认不出的值：`null`，调用方照旧走通用那一路。
 */
export type ExistenceEnd = {
  readonly side: "from" | "until";
  readonly label: string;
  readonly before: string;
  readonly after: string;
  readonly changed: boolean;
};

const EXISTENCE_SIDES = [
  { side: "from", key: "exists_from", now: "existsFrom", label: "登场", unbound: "一开始就在" },
  { side: "until", key: "exists_until", now: "existsUntil", label: "退场", unbound: "一直在" },
] as const;

export function existenceEnds(item: ChangeItemView, work: WorkText, settled: boolean): ExistenceEnd[] | null {
  if (item.kind !== "card.existence") return null;
  const payload = (item.payload ?? {}) as Record<string, unknown>;
  const base = (item.base ?? {}) as Record<string, unknown>;
  const cardKind = str(base, "kind");
  const cardId = str(base, "id");
  const now =
    settled || (cardKind !== "concept" && cardKind !== "relation") || cardId === null || cardId === ""
      ? undefined
      : work.cardExistence(cardKind, cardId);
  const shown = (id: string | null, unbound: string): string => {
    if (id === null) return unbound;
    const title = work.timePoint(id)?.title;
    if (title !== undefined && title !== "") return title;
    // 这条对话里刚提、还没应用的新时间点：写它的标题（单子 fe-pending-names）。
    return work.pendingName?.(id) ?? (looksLikeId(id) ? "书里没有的一个时间点" : id);
  };
  const ends: ExistenceEnd[] = [];
  for (const one of EXISTENCE_SIDES) {
    if (!(one.key in payload)) continue;
    const after = idOrNull(payload, one.key);
    if (after === undefined) return null;
    const was = now !== undefined ? now[one.now] : idOrNull(base, one.key);
    // 提议那一刻没记下这一头（老条目）、书里也查不到：只说改成什么，「前」那一格当没有。
    const before = was === undefined ? null : was;
    ends.push({
      side: one.side,
      label: one.label,
      before: was === undefined ? "" : shown(before, one.unbound),
      after: shown(after, one.unbound),
      changed: was === undefined || before !== after,
    });
  }
  return ends.length === 0 ? null : ends;
}

/**
 * `time.point.add` —— 在某个位置插一条新时刻。
 *
 * §7.1 里唯一一条 `target` 指的是**一个位置**、不是一个实体的。所以它的判据就是
 * **落点还在不在**：在 → `ready`（「前」那一侧每一行都是空的，因为它本来就还不存在），
 * 不在 → `missing`。
 *
 * **不为了凑对称造一条空记录**（§8.8 末段）：现值那一侧递进去的是 `{}`，不是一条编出来
 * 的「新时刻现在的样子」。
 *
 * 它也没有漂移可言：`base.siblings` 记的是提议那会儿那一层有谁，**这一层不读它**——
 * 「旁边多了一条时刻」不是「作者动过你要改的那样东西」，拿它判漂移，作者每加一条时刻
 * 就会让一批还没采纳的提议集体喊冲突。
 */
function assessTimePointAdd(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const title = str(payload, "title");
  const parentId = idOrNull(target, "parent_id");
  const afterId = idOrNull(target, "after_id");
  if (title === null || title === "" || parentId === undefined || afterId === undefined) {
    return { outcome: "unrecognised", kind: "time.point.add" };
  }

  if (!landingExists(parentId, afterId, work)) {
    return structuralMissing("time.point.add", target, payload, work, parentNotFolder(parentId, work));
  }

  // 空串按「没铸」算，和缺键走同一支：一个空 id 建不出时刻，但它同样不该把这一条
  // 升级成 `unrecognised`——理由见 `ChangeApply.timePointAdd` 的 `id` 那一段。
  const id = str(payload, "id");
  return structuralVerdict("time.point.add", target, payload, {}, work, null, {
    to: "timePointAdd",
    id: id === null || id === "" ? null : id,
    parentId,
    afterId,
    title,
    description: str(payload, "description") ?? "",
  });
}

/**
 * `plan.node.add` —— 往计划树的某个位置插一条新节点。
 *
 * 和 `time.point.add` 同构：`target` 指的是**一个位置**，判据就是落点还在不在。
 * 落点走的是 `planLandingExists`，**不是** `landingExists`——理由见那个函数上面那段。
 *
 * 漂移同样没有：`base.siblings` 记的是提议那会儿那一层有谁，**这一层不读它**。
 * 「旁边多了一条节点」不是「作者动过你要改的那样东西」，拿它判漂移，作者每加一条
 * 计划节点就会让一批还没采纳的提议集体喊冲突。
 *
 * `body` 这一格在 `apply` 里是 `?? ""`，而 `merge` 里是键在不在——两处**故意不同**：
 * `merge` 摆的是这条记录会长成什么样（要和后端逐字一致），`apply` 递给
 * `session.updateNode` 的必须是一段字，一条节点的正文没有「不存在」这一态。
 */
function assessPlanNodeAdd(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(payload, "id");
  const title = str(payload, "title");
  const lineId = str(target, "line_id");
  const parentId = idOrNull(target, "parent_id");
  const afterId = idOrNull(target, "after_id");
  if (
    id === null ||
    id === "" ||
    title === null ||
    title === "" ||
    lineId === null ||
    lineId === "" ||
    parentId === undefined ||
    afterId === undefined
  ) {
    return { outcome: "unrecognised", kind: "plan.node.add" };
  }

  /*
    字段值（C2 B 步）：payload 里**可以没有** `values`（不带字段的新节点，和从前一模一样）；有就得是「字段 id → 值」、至少一格，形状不对整条
    认不出（同 `card.add` 那一格）。要写的那几格得都在**它要落进的那条线**的节点模板里、值也合那一格——`POST /plan-nodes` 按线的模板
    校验，对不上整个节点建不出来（422）；选项外的值同样落不下去（`nodeValuesLand`）。挂在待定新线上的那一种，线是链叠出来的那一份
    （`planChain.ts`），模板是那条 `story_line.add` 提议里的。卡上在原来那几行后面一格一行（照模板先后）。
  */
  const hasValues = Object.prototype.hasOwnProperty.call(payload, "values");
  const values = hasValues ? fieldValuesSide(payload["values"]) : {};
  if (values === null) return { outcome: "unrecognised", kind: "plan.node.add" };
  const template = lineFieldsOf(lineId, work);
  const valueFaces = templateFaces(values, template);

  if (!planLandingExists(lineId, parentId, afterId, work) || !nodeValuesLand(values, template)) {
    return withAfterFaces(structuralMissing("plan.node.add", target, payload, work), valueFaces);
  }

  return withAfterFaces(
    structuralVerdict("plan.node.add", target, payload, {}, work, null, {
      to: "planNodeAdd",
      id,
      lineId,
      parentId,
      afterId,
      title,
      body: str(payload, "body") ?? "",
      // 原样往下递（采纳那一笔随建节点一起发，空值不存由会话那一层定）；没有这一格就不带。
      ...(hasValues ? { values } : {}),
    }),
    valueFaces,
  );
}

/**
 * `plan.node.remove` —— 删掉一条计划节点。`payload` 是空的：要说的话全在 kind 里。
 *
 * 漂移比标题，和 `time.point.remove` 一字不差的理由：提议提出之后作者给它改过名，
 * 那多半已经不是 agent 当时说的那一条了，删之前该让他看一眼。
 */
function assessPlanNodeRemove(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(target, "id");
  if (id === null || id === "") {
    return { outcome: "unrecognised", kind: "plan.node.remove" };
  }

  const now = work.planNode(id);
  if (!exists(base) || now === undefined) {
    return structuralMissing("plan.node.remove", target, payload, work);
  }

  const drift = str(base, "title") !== now.title ? labelOf("title") : null;

  return structuralVerdict(
    "plan.node.remove",
    target,
    payload,
    planNodeRecord(now),
    work,
    drift,
    { to: "planNodeRemove", id },
  );
}

/**
 * 挪一个节点时，落点那一处现在还在不在（`plan.node.move` 的判定、新形状采纳记录的撤回都问它）。
 *
 * **不复用 `planLandingExists`**（那一个是给「新添一条」的）：挪动还要多问两件——上级得**在那条线上**（新添那一条不问，是它原来的口径），
 * 以及「排在它自己后面」不是一个位置（后端 `move_plan_node` 同一句拒）。线不在、上级不在或不在那条线上、`after` 那个兄弟不在那一组
 * 里，都是「落点没了」。
 */
function planMoveLandingExists(id: string, spot: PlanSpot, work: WorkText): boolean {
  if (work.storyLine(spot.lineId) === undefined) return false;
  if (spot.parentId !== null) {
    const parent = work.planNode(spot.parentId);
    if (parent === undefined || parent.lineId !== spot.lineId) return false;
  }
  if (spot.afterId === null) return true;
  if (spot.afterId === id) return false;
  const after = work.planNode(spot.afterId);
  return after !== undefined && after.lineId === spot.lineId && after.parentId === spot.parentId;
}

/**
 * `parentId` 是不是 `id` 自己、或者挂在 `id` 底下（往上一层层问上级）。是的话「挪到 `parentId` 底下」就是挪进它自己的子树。
 * 走过的记一笔：树坏成一个圈也不会转不出来。
 */
function underNode(parentId: string, id: string, parentOf: (id: string) => string | null | undefined): boolean {
  const seen = new Set<string>();
  for (let at: string | null | undefined = parentId; at !== null && at !== undefined; at = parentOf(at)) {
    if (at === id) return true;
    if (seen.has(at)) return false;
    seen.add(at);
  }
  return false;
}

/** 新形状的落点现在挂在它自己底下时，卡上那一句（不给采纳）。 */
export const PLAN_MOVE_INTO_OWN_SUBTREE =
  "要挪去的那个上级现在挂在这个节点自己底下了，挪过去会进它自己的子树，所以不能采纳";

/**
 * `plan.node.move` —— 挪一个节点连同整棵子树（作者 10-07：缩进、提级、挪到别的上级或别的线）。
 *
 * - **新形状**（payload 三格，`planMoveIntent`）：落点就是 payload 那三格。
 * - **老形状**（迁移前记的，只有 `after_id`）照旧：同一条线、同一个上级底下换先后。落点那一层就是这条节点自己**现在**的脉络与上级，
 *   从 `work.planNode(id)` 上读，不从 `target` 上读（`target` 那一格是 agent 自报的，而且合同用例里它是错的）。
 *
 * 判（spec「判定 / 采纳 / 撤回」）：
 * - 节点不在、落点没了（线、上级、`after` 那个兄弟现在不在了 / 不在那一组）→ `missing`；
 * - 现在挪过去会进它自己的子树（提议之后作者把那个上级挪进了它底下）→ `drifted`、**不给采纳**（`apply: null` + `why`，同删线那一类）：
 *   卡上要说的是这一句，不是「找不到」——落点那几样都还在；
 * - 节点现在不在 `base` 记的那个位置（线、上级、前一个兄弟任一不同）→ `drifted`（「已经变过 · 那一格」），照给采纳——同别的挪动那几类。
 */
function assessPlanNodeMove(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "plan.node.move";
  const id = str(target, "id");
  const intent = planMoveIntent(payload);
  if (id === null || id === "" || intent === null) return { outcome: "unrecognised", kind };

  const now = work.planNode(id);
  if (!exists(base) || now === undefined) return structuralMissing(kind, target, payload, work);
  const spot: PlanSpot =
    intent.shape === "spot"
      ? { lineId: intent.lineId, parentId: intent.parentId, afterId: intent.afterId }
      : { lineId: now.lineId, parentId: now.parentId, afterId: intent.afterId };
  if (!planMoveLandingExists(id, spot, work)) return structuralMissing(kind, target, payload, work);

  /*
    逐字段比 `base` 与现值，一个字段一句。删掉任意一句，那半边就不咬了。线那一格**只在 `base` 记了它时才比**：老提议的 `base` 没有
    `line_id`（迁移前那时候挪不出这条线），拿 `null` 去比会把每一条老提议都判成「已经变过」。
  */
  const drift =
    "line_id" in base && str(base, "line_id") !== now.lineId
      ? labelOf("line_id")
      : str(base, "parent_id") !== now.parentId
        ? labelOf("parent_id")
        : str(base, "after_id") !== now.afterId
          ? labelOf("after_id")
          : null;

  const verdict = structuralVerdict(kind, target, payload, planNodeRecord(now), work, drift, {
    to: "planNodeMove",
    id,
    ...spot,
  });
  if (spot.parentId !== null && (verdict.outcome === "ready" || verdict.outcome === "drifted")) {
    if (underNode(spot.parentId, id, (one) => work.planNode(one)?.parentId)) {
      return { outcome: "drifted", detail: verdict.detail, changedField: null, apply: null, why: PLAN_MOVE_INTO_OWN_SUBTREE };
    }
  }
  return verdict;
}

/**
 * `relation.add` —— 在两张概念卡之间新建一条关系。
 *
 * `target` 指的是**两端**，不是一条记录，所以现值那一侧递进去的是 `{}`——它还不存在。
 * 判据是两端还在不在：后端在提议那一刻拿两端的存在性当门（`InvalidTarget`），这里是
 * 同一道门在采纳那一刻再问一遍，卡是提议之后被作者删掉的，这一条就无处可落。
 *
 * 没有漂移可言：一条还不存在的关系，作者没有办法「动过它」。
 */
function assessRelationAdd(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(payload, "id");
  /*
    作者 10-06：`type` 是分类，**可以是空串**（未分类）；线上的字是 `value`。~~`type === ""` 不认~~。

    **payload 里没有 `value` 那一格 = 迁移之前记下的老提议**：那时的 `type` 就是线上的字。照迁移的规矩读——`type` 当值、分类空
    （同 `assessRelationRemove` 的 `base`、后端叠加视图 `relation_add_fields` 同一条）。~~缺了当空串~~：那样采纳时把线上的字建成了
    分类、线上一个字都没有。新记的总带 `value`（空也带）。
  */
  const legacy = !("value" in payload);
  const type = legacy ? (str(payload, "type") === null ? null : "") : str(payload, "type");
  const value = legacy ? str(payload, "type") : str(payload, "value");
  const description = str(payload, "description");
  const aId = str(target, "a_id");
  const bId = str(target, "b_id");
  if (
    id === null ||
    id === "" ||
    type === null ||
    value === null ||
    description === null ||
    aId === null ||
    bId === null ||
    aId === bId
  ) {
    return { outcome: "unrecognised", kind: "relation.add" };
  }

  /*
    字段值（C2 B 步，`propose_relation` 的 add 带 `fields`）：同 `card.add` 那一格——可以没有；有就得成形、至少一格；那几格得在**这条关系
    要落进的分类**里、值合那一格（`POST /relations` 按分类校验），对不上是落不下去。卡上在原来那几行后面一格一行。
  */
  const hasValues = Object.prototype.hasOwnProperty.call(payload, "values");
  const values = hasValues ? fieldValuesSide(payload["values"]) : {};
  if (values === null) return { outcome: "unrecognised", kind: "relation.add" };
  const template = fieldsOfCategory(work.cardCategories ?? [], "relation", type);
  const valueIds = inTemplateOrder(Object.keys(values), template);
  const valueFaces = fieldFaces(values, valueIds, (fieldId) => fieldDefIn(work.cardCategories, "relation", fieldId));

  // 卡上摆的也照迁移读过的那一份（分类、值两行），和采纳时写进去的是同一份。
  const shown = legacy ? { ...payload, type, value } : payload;
  if (!conceptExists(aId, work) || !conceptExists(bId, work) || !nodeValuesLand(values, template)) {
    return withAfterFaces(structuralMissing("relation.add", target, shown, work), valueFaces);
  }

  return withAfterFaces(
    structuralVerdict("relation.add", target, shown, {}, work, null, {
      to: "relationAdd",
      id,
      aId,
      bId,
      type,
      value,
      directed: directedOf(payload),
      description,
      // 原样往下递，没有这一格就不带（同 `card.add`）。
      ...(hasValues ? { values } : {}),
    }),
    valueFaces,
  );
}

// ~~`optValue`：键缺了当空串~~——缺了是迁移之前的老提议，照迁移的规矩读（见上）。

/**
 * `relation.remove` —— 删掉一条关系。
 *
 * 漂移比的是 `type`：关系没有标题，`type` 是这条卡上唯一一个作者会去改、且改了之后
 * 「这还是不是 agent 说的那一条」会变的字段（`description` 改了不改变它是哪一条）。
 */
function assessRelationRemove(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(target, "id");
  if (id === null || id === "") {
    return { outcome: "unrecognised", kind: "relation.remove" };
  }

  const now = work.relation(id);
  if (!exists(base) || now === undefined) {
    return structuralMissing("relation.remove", target, payload, work);
  }

  /*
    分类（`type`）、线上的字（`value`）哪一样变了都算已变——两样都是「这还是不是 agent 说的那一条」会变的字段（作者 10-06 把它们分开之前
    是同一格）。

    **`base` 里没有 `value` 那一格 = 迁移之前记下的老提议**：那时的 `type` 就是线上的字（spec「数据」：迁移把旧 `type` 搬进 `value`、
    `type` 置空）。照迁移的规矩读——拿它比现在的 `value`，不比分类；照新形状读的话，每一条老提议都会判成「已变」（e2e 全类那一条真红过：
    夹具阶段老后端记的 `base.type` 是「怀疑」，读进来的卡分类是空串）。真书协作库里迁移前记下、还没处理的提议就是这个形状——新记的
    总带 `value`（后端 `relation.remove` 的 base，空也带）。
  */
  const legacy = !("value" in base);
  const drift = legacy
    ? str(base, "type") !== now.value
      ? labelOf("value")
      : null
    : str(base, "type") !== now.type
      ? labelOf("type")
      : str(base, "value") !== now.value
        ? labelOf("value")
        : null;

  return structuralVerdict(
    "relation.remove",
    target,
    payload,
    relationRecord(now),
    work,
    drift,
    { to: "relationRemove", id },
  );
}

/* ==========================================================================
 * 注册表：「这条提议是哪一类」全仓只在这一处分岔
 * ========================================================================== */

/**
 * `locate` 的回答：这一条落在作品的哪一格上、那一格现在是什么。`FoldWhere` 见下。
 *
 * 两族各有各的「那一格现在是什么」：文本族是**一段字**，结构族是**一条记录**。
 * `key` 两族同义——同一个 `key` 的若干条会被折叠层合成面板上的一处。
 */
export type TextSpot = { of: "text"; key: string; where: FoldWhere; current: string };

/**
 * `group` 定的是这一处**肯不肯和别人合**（§8.4 规则 4）。
 *
 * `"shared"`：同一个 `key` 的都归一处——同一条时刻的改名与挪动在面板上是一处。
 * `"own"`：`time.point.add` 用的那一档，折叠层会把条目 id 缀进键里，于是它永远自成一处。
 * 两条 `add` 是两条**不同的新时刻**，把它们叠在一起会合出一条谁也没提议过的记录。
 */
export type StructuralSpot = {
  of: "structural";
  key: string;
  group: "shared" | "own";
  where: FoldWhere;
  /** 那条记录的现值，键照 §7.1 那张表——和 `base`、和 `merge` 的两个实参同名。 */
  record: Record<string, unknown>;
};

/**
 * `locate` 出口上的结构族格子：比 `StructuralSpot` 多一格 `family`。
 *
 * 那一格**不是各个 `locate` 自己填的**，是驱动照 `CHANGE_KINDS` 那一行盖上去的
 * （见 `locate`）。「这个 id 指着哪一族东西」的答案全仓只有表里那一列；让 `locate`
 * 各自再抄一遍，就会有两份，而两份迟早不一样。
 */
type LocatedStructuralSpot = StructuralSpot & { family: IdFamily };

type ChangeSpot = TextSpot | LocatedStructuralSpot;

/**
 * 一个 change kind 在这一层要提供的三件事。
 *
 * 三个入口（`assess` / `transform` / `foldChanges`）各问其中一件，而**没有一个入口
 * 自己认识 kind 的名字**——名字只出现在下面那张表的键上，一个 kind 一行。
 *
 * 从前这三件事是三处各自分岔（一个 `switch` 加两串 `if`）。四种的时候还看得过来，
 * 但**没有任何东西保证三处认得的是同一批**：漏掉一处，那一种 kind 会在清单里判得
 * 好好的、在合并视图里安静地消失。收成一张表之后，「加一种 kind」是加一行，
 * 「这一种少写了一件事」是编译错误。
 *
 * `shape` 是族别（§8.2），也是这条编译期保证在两族之下继续成立的办法：
 * 一行写了 `shape: "text"` 就必须给 `land`、且**不许**给 `merge`，反之亦然。
 * 把某一行的 `shape` 改掉而不改它那两格，是编译错误，不是运行期悄悄少做一件事。
 */
type TextKindSpec = {
  shape: "text";
  /** 判定层：这一条对着作者当前的作品是什么情形。 */
  assess: (
    target: Record<string, unknown>,
    payload: Record<string, unknown>,
    base: Record<string, unknown>,
    work: WorkText,
  ) => ChangeVerdict;
  /**
   * 单步叠加：把 `payload` 叠到**这一份内容**上。
   *
   * **它拿不到 `work`，也拿不到 `base`，这是故意的。** 规格正文是
   * `contracts/change-transform-cases.json`，后端 `change_transform.py` 读的是同一
   * 份，那边的 `transform` 拿的也只有这三样。所以 `card.description` 这一支在这一层
   * 读 `target.kind`、而 `assess` 与 `locate` 读 `base.kind`，**不是不一致，是分层**：
   * 这一层根本没有 `base` 可读。
   */
  land: (
    target: Record<string, unknown>,
    payload: Record<string, unknown>,
    current: string,
  ) => ChangeLanding;
  /** 这一条要改作品里哪一格、那一格现在是什么。解析 id 的活全在这一件里。 */
  locate: (
    target: Record<string, unknown>,
    base: Record<string, unknown>,
    work: WorkText,
  ) => TextSpot | null;
  /**
   * 提议那一刻那一格是什么（`base` 里那份快照；四类各存在不同的键下）。`null` = 快照里没有。
   *
   * 已处理的卡要画**它当初提的那一版**（`settledShow`）：拿这一份当底去判，而不是拿现在的作品——采纳之后
   * 作品里已经是改后的样子，照现在判会画成「没变化」或「找不到」。
   */
  baseText: (base: Record<string, unknown>) => string | null;
};

/**
 * 结构族那一行的三格。第二格是 `merge` 而不是 `land`：改的是一条记录的几个字段，
 * 不是一段字里的一截（§8.1 那三堵墙）。
 */
type StructuralKindSpec = {
  shape: "structural";
  /**
   * 这一行的 id 字段指着哪一族东西（见 `IdFamily`）。
   *
   * 之所以摆在表里、而不是让渲染层看键名猜：`parent_id` / `after_id` 这两个键名在
   * 时刻族和计划树族之间是**撞的**，键名一个人回答不了。表里一行一格，新加一种 kind
   * 时 TypeScript 会逼着填——漏填不是「渲染得糙一点」，是把一族的 id 拿另一族的表去
   * 翻译，然后安静地显示成另一样东西的名字。
   */
  family: IdFamily;
  assess: (
    target: Record<string, unknown>,
    payload: Record<string, unknown>,
    base: Record<string, unknown>,
    work: WorkText,
  ) => ChangeVerdict;
  /**
   * 单步叠加：把 `payload` 叠到**这一份记录**上。
   *
   * 和文本族的 `land` 同一条界线——**拿不到 `work`，也拿不到 `base`**。正文是
   * `contracts/structural-change-cases.json`，后端 `structural_change.py` 读的是同一份，
   * 那边也只有这三样。
   */
  merge: (
    target: Record<string, unknown>,
    payload: Record<string, unknown>,
    before: Record<string, unknown>,
  ) => MergeResult;
  locate: (
    target: Record<string, unknown>,
    base: Record<string, unknown>,
    work: WorkText,
  ) => StructuralSpot | null;
};

/**
 * 第三族那一行的两格：只有 `assess` 和 `locate`，**没有 `merge`，也没有 `family`**。
 *
 * ## 为什么不是 `family: "manuscript"`（合同 §6.1.8 第 14 条原来那半句）
 *
 * `family` 是 `StructuralKindSpec` 上的一格，所以「新开 `family: "manuscript"`」等于把
 * 这些行登记成 `shape: "structural"`。而结构族每加一行，`changeList.test.ts` 那道
 * 「covers every 结构族 row in the registry」就要求 `contracts/structural-change-cases.json`
 * 里有它的用例。于是第 14 条自己的前半句（**这一族不进那张表**）和后半句（**登记成结构
 * 族**）互相打架：登记了就要补用例，补了就进了那张表，而那张表是前后端共读的
 * （后端 `structural_change.py` 也读），等于把这一族拖进另一套机器。
 *
 * 第三种 `shape` 把第 14 条的**意图**三条全部达成，而且三条现成的路自然就对：
 *
 * - `mergeChange` 本来就写着 `spec.shape !== "structural"` → `{skip: "unrecognised"}`
 *   ——正是第 14 条要的那个结果，一个字不用改。
 * - 那道结构族守卫只遍历 `shape === "structural"`，这一族不受它管，不必补合同用例。
 * - `locate` 的驱动分岔写的是 `if (spec.shape !== "structural")`，这一族的 `locate`
 *   一律回 `null`，折叠层记一条 skip，不抛。
 *
 * **代价，说清楚**：这一族不能复用 `facesOf` / `renderValue` / `IdFamily` / `NAME_FIELD`
 * 那套渲染——那几样都拿 `structuralFamily(kind)` 分岔，对这一族回 `null`。所以这一族的
 * `assess` 自己拼 `Fields`（见 `recordFaces`），拼好之后仍然回 `StructuralDetail`，
 * **面板那一头一个字都不用改**：`FieldRows` 认的是 `Fields`，不认 kind。
 */
type RecordKindSpec = {
  shape: "record";
  /*
    ~~`name`（类名）/ `subject`（对象名）两格~~：作者 2026-09-23 给了 30 类统一的命名规则，类名与标题名收进
    `KIND_NAMES` 一张表（这一族原来那两格连同另外 14 类一起搬过去），见那一张表的抬头。
  */
  /**
   * **比另两族多收一个 `itemId`**（这条变更条目自己的 id）。`writing.rule.add` 采纳时要把
   * 它发进 `WritingRuleCreate.sourceChangeItemId`，而 `target` / `payload` / `base` 里都没有
   * 它——那三样说的是「改什么」，条目 id 说的是「谁提的这一条」。
   *
   * 只加在这一族的签名上：另两族的 `assess` 声明四个参数，加在共用的地方就得把那十四行
   * 全改一遍去收一个它们永远不看的参数。驱动那一头按 `shape` 分岔（见 `assess`）。
   */
  assess: (
    target: Record<string, unknown>,
    payload: Record<string, unknown>,
    base: Record<string, unknown>,
    work: WorkText,
    itemId: string,
  ) => ChangeVerdict;
  /**
   * **一律回 `null`**，所以签名上就写死 `null`：这一族不进合并视图，给它一个回得出
   * 格子的 `locate`，折叠层就会替它开一个容器，而那个容器永远等不到 `merge` 往里叠。
   */
  locate: (
    target: Record<string, unknown>,
    base: Record<string, unknown>,
    work: WorkText,
  ) => null;
};

type ChangeKindSpec = TextKindSpec | StructuralKindSpec | RecordKindSpec;

/* ==========================================================================
 * 稿子那一族：章、节拍、参考资料、守则（`design-proposal-cards.md` §3）
 * ========================================================================== */

/**
 * 字段名 → 给作者看的标签。**键照 payload 的驼峰名**（§3.3）。
 *
 * 和上面结构族那张 `FIELD_LABELS` 是**两张表，不是一张**：那一族的 payload 是下划线
 * （`parent_id` / `after_id`），这一族一律驼峰（`design.md §6.1.0`「键的写法」）。并成
 * 一张的话，两族哪天有一个键同名不同义，就只剩一处说了算。
 */
const RECORD_FIELD_LABELS = new Map<string, string>([
  ["chapterId", "章"],
  ["volumeId", "所在卷"],
  ["afterId", "排在谁后面"],
  ["title", "名字"],
  ["text", "正文"],
  ["outline", "章纲"],
  ["beatId", "节拍"],
  // `rangeStart` / `rangeEnd` 在屏幕上合成一行「范围」，所以键是合出来的那一个。
  ["range", "范围"],
  ["color", "颜色"],
  ["tailFollowing", "跟着正文长"],
  ["materialId", "参考资料"],
  ["body", "正文"],
  ["useWhen", "使用提示"],
  ["ruleId", "守则"],
  /*
   * 设定卡那三格（`card.add`）。字面照**真卡片上那几个 `aria-label`** 抄：
   * 「设定类型」/「描述」（`VariantA.tsx` 的 `ConceptCard`、`TensedEditor`），去掉
   * 「设定」两字——卡上那一行标题已经写着「新建设定卡 · 〈名字〉」了，每一行再带一遍
   * 是同一个词说两次。
   *
   * `title` 不在这里：它在下面那张按 kind 分的表上，这一族的 `title` 在章那边叫「名字」。
   */
  // 作者 10-06 起叫「分类」（卡上那一格 `aria-label`）。~~「类型」~~。
  ["cardType", "分类"],
  ["description", "描述"],
  // 在场区间那两头，字面照真卡片上那两颗按钮（`TensedEditor` 的 `aria-label`）。
  ["existsFrom", "登场时间"],
  ["existsUntil", "退场时间"],
]);

/**
 * 同一个键在两类里指着两样东西的那几处，按 kind 各说各的。
 *
 * `writing.rule.add` 的 `text` 是**守则全文**，`chapter.add` 的 `text` 是**章正文**
 * ——键名一个人回答不了「这一行该叫什么」，和 `IdFamily` 那一段同一个毛病。这一类没提
 * 这个键、或者表里根本没有这一类，就退回上面那张共用的。
 */
const RECORD_FIELD_LABELS_BY_KIND = new Map<string, Map<string, string>>([
  [
    "writing.rule.add",
    new Map([
      ["text", "守则"],
      ["scope", "适用范围"],
    ]),
  ],
  // 写作守则改一格 / 删、改书名（F 单）：同守则页上那几格的字（「启用」那颗勾的字照 `RULES_ENABLED_LABEL`）、顶栏书名。适用范围（作者 10-21
  // 使用意见第 8 条）同守则页上那一排小签的说法。
  [
    "writing.rule.edit",
    new Map([
      ["text", "守则"],
      ["enabled", "启用"],
      ["scope", "适用范围"],
    ]),
  ],
  ["writing.rule.remove", new Map([["ruleId", "守则"]])],
  ["work.title", new Map([["title", "书名"]])],
  /*
   * 参考资料那一格，作者在资料页上看到的就是「标题」；章那边同一个 `title` 键叫「名字」
   * （§2 表第 3 行与第 14 行各自写死的那四行）。**键名一个人回答不了这一行该叫什么**，
   * 同上面 `text` 那一条。
   */
  ["material.add", new Map([["title", "标题"]])],
  // 笔记那 8 类（G 单）：卡上一格一行的叫法。笔记没有标题，正文就是全部；文件夹只有名字。
  ["note.add", new Map([["body", "正文"], ["folderId", "放进"]])],
  ["note.edit", new Map([["body", "正文"]])],
  ["note.move", new Map([["folderId", "所在文件夹"]])],
  ["note.remove", new Map([["noteId", "笔记"], ["body", "正文"], ["folderId", "所在文件夹"]])],
  ["note.folder.add", new Map([["title", "名字"], ["parentId", "放在"]])],
  ["note.folder.rename", new Map([["title", "名字"]])],
  ["note.folder.move", new Map([["parentId", "上级文件夹"]])],
  ["note.folder.remove", new Map([["folderId", "文件夹"], ["title", "名字"], ["parentId", "上级文件夹"]])],
  // 节拍那一格叫「节拍名」（§2 表第 7 行写死的五行），同上：键名一个人回答不了。
  ["beat.add", new Map([["title", "节拍名"]])],
  // 设定卡那一格，作者在卡上看到的是「设定标题」（`VariantA.tsx` 的 `aria-label`）
  // ——同参考资料那一条，叫「标题」不叫「名字」。
  ["card.add", new Map([["title", "标题"]])],
  /*
   * 改设定卡的几格（作者 10-06）：关系线上的字叫「值」（卡上那一格的小字）；`cardType`、`description` 同共用表。E 单那几格：名字那一格叫
   * 「标题」（同 `card.add`，卡上是「设定标题」）；两端那两格合成一行「两端」，方向一行「方向」（键是采纳记录那几格，漂移那一句也认它们，
   * 见 `cardFieldsFaces`）。
   */
  [
    "card.fields",
    new Map([
      ["value", "值"],
      ["title", "标题"],
      ["aliases", "别名"],
      ["aId", "两端"],
      ["bId", "两端"],
      ["directed", "方向"],
    ]),
  ],
  // 删概念卡（E 单）：删的是哪一张卡，那一行叫「概念卡」。
  ["card.remove", new Map([["removed", "概念卡"]])],
  // 改计划节点的几格（作者 10-07）：卡上一行一格「标题：…」「时间：…」（spec「live」那一节）。共用表里 `title` 叫「名字」（章那边）。
  ["plan.node.fields", new Map([["title", "标题"], ["timePointId", "时间"]])],
  /*
   * 提议卡 fe-newkinds：卷那几类的名字叫「卷名」、纲叫「卷纲」（共用表里 `outline` 是「章纲」——键名一个人回答不了）；故事线的
   * 名字叫「线名」。删除那两类那一行的标签是「故事线」「卷」（`lineId` / `volumeId`，见 `assessOwnerRemove`）。
   */
  ["volume.add", new Map([["title", "卷名"], ["outline", "卷纲"]])],
  ["volume.rename", new Map([["title", "卷名"]])],
  ["volume.remove", new Map([["volumeId", "卷"]])],
  ["material.remove", new Map([["materialId", "参考资料"]])],
  ["time.folder.add", new Map([["parentId", "放在"]])],
  ["time.folder.dissolve", new Map([["folderId", "分组"]])],
  ["story_line.add", new Map([["title", "线名"]])],
  ["story_line.rename", new Map([["title", "线名"]])],
  ["story_line.remove", new Map([["lineId", "故事线"]])],
]);

/**
 * 卷外那一组在卡上写什么（`chapter.add` 的 `volumeId` 为 `null` 那一支）。
 *
 * **写「卷外」，不写「未分卷」。** 同一条提议在「过程」里的摘要已经是「提议新添一章 ·
 * 到卷外 · …」（`toolSummary.ts` 的 `propose_chapter_add`），两处用同一句话，作者不必学
 * 两套——依据与 §9.1 第 2 条（节拍范围两处同一种写法）一字不差。
 *
 * 「未分卷」是**侧栏那棵树的桶名**（`volumeBuckets`），那个桶还会把指着一个已经不在的卷
 * 的章一起收进去；这里说的是「`volumeId` 就是 `null`」。两者不是同一组，借那个词过来，
 * 屏幕上两处同名而所指不同。
 */
const UNVOLUMED = "卷外";

function recordLabelOf(kind: string, key: string): string {
  return (
    RECORD_FIELD_LABELS_BY_KIND.get(kind)?.get(key) ?? RECORD_FIELD_LABELS.get(key) ?? key
  );
}

/**
 * 这一族里存 id 的字段，**各拿哪张表去翻名字**（§3.3）。
 *
 * 和结构族那边靠 `family` 分岔不同：这一族的键名自己就说清了指着哪一族东西
 * （`chapterId` 只会是章，`beatId` 只会是节拍），所以表的键是**字段名**，不是 kind。
 *
 * `volumeId` 是 **S3 补上的**：S1 那会儿这一族没有哪一类摆得到「所在卷」那一行，就地写着
 * 「留给第一个真的要摆它的那一步」——`chapter.add` 的卡上要写「新添一章 · 〈卷名〉」，
 * 正是这一步（`WorkText.volume` 同一笔补）。
 *
 * **`afterId` 仍然不在这张表里，不是漏的**：它在 `chapter.*` 里存的是章 id、在 `beat.*`
 * 里存的是节拍 id、在 `material.*` 里存的是参考资料 id——**键名一个人回答不了**，正是
 * `IdFamily` 那一段说的毛病。所以它按 kind 分岔，在下面那张表里。
 */
type RecordIdLookup = (id: string, work: WorkText) => string | undefined;

const RECORD_ID_LOOKUP = new Map<string, RecordIdLookup>([
  ["chapterId", (id, work) => work.chapter(id)?.title],
  ["beatId", (id, work) => work.beat(id)?.title],
  ["materialId", (id, work) => work.material(id)?.title],
  ["volumeId", (id, work) => work.volume(id)?.title],
  /*
   * 在场区间那两头（`card.add`）：存的**永远是时刻 id**，键名自己就回答得了，所以进这张
   * 共用表、不进下面那张按 kind 分的（同 `chapterId` / `beatId`，不同于 `afterId`）。
   *
   * 换不到就原样摆 id，同这一族别处——那条时刻可能已经删了，`null` 在这一层是「这一头
   * 不设限」（打一开始就在 / 一直到最后），两件事在屏幕上得分得开。
   */
  ["existsFrom", (id, work) => work.timePoint(id)?.title],
  ["existsUntil", (id, work) => work.timePoint(id)?.title],
]);

/**
 * 同一个键名在两类里指着**两族东西**的那几格，按 kind 各说各的（同
 * `RECORD_FIELD_LABELS_BY_KIND`）。
 *
 * 今天只有 `afterId`：`chapter.add` 的落点是一章，`material.add` 的落点是一份参考资料，
 * `beat.add` 的落点是一个节拍。
 * 这一类没提这个键、或者表里根本没有这一类，就退回上面那张按字段名的共用表；两张都答不出
 * 才原样摆 id（见 `renderRecordValue`）。
 */
/**
 * 笔记文件夹的 id 在卡上写成什么：查得到写名字；查不到（还没采纳的新文件夹、已经删掉的）**不印 id**（作者 10-15：「删除一切莫名其妙出现的
 * 编号」），说成「书里没有的一个文件夹」。文件夹的 id 一律是 ULID，查不到就没有别的可写。
 */
const noteFolderName: RecordIdLookup = (id, work) => {
  const found = work.noteFolder?.(id);
  return found === undefined ? "书里没有的一个文件夹" : found.title === "" ? "未命名文件夹" : found.title;
};

const NOTE_FOLDER_KEYS = new Map<string, RecordIdLookup>([
  ["folderId", noteFolderName],
  ["parentId", noteFolderName],
]);

const RECORD_ID_LOOKUP_BY_KIND = new Map<string, Map<string, RecordIdLookup>>([
  // 新建时间轴分组（H 单）：上级、前一个都是时间轴上的一样。
  [
    "time.folder.add",
    new Map<string, RecordIdLookup>([
      ["parentId", (id, work) => work.timePoint(id)?.title],
      ["afterId", (id, work) => work.timePoint(id)?.title],
    ]),
  ],
  ...(["note.add", "note.move", "note.remove", "note.folder.add", "note.folder.move", "note.folder.remove"] as const).map(
    (kind) => [kind, NOTE_FOLDER_KEYS] as [string, Map<string, RecordIdLookup>],
  ),
  [
    "chapter.add",
    new Map<string, RecordIdLookup>([
      ["afterId", (id, work) => work.chapter(id)?.title],
    ]),
  ],
  [
    "material.add",
    new Map<string, RecordIdLookup>([
      ["afterId", (id, work) => work.material(id)?.title],
    ]),
  ],
  [
    "beat.add",
    new Map<string, RecordIdLookup>([
      ["afterId", (id, work) => work.beat(id)?.title],
    ]),
  ],
  // 两类挪动（S5）：落点同样各是各的族。
  [
    "chapter.move",
    new Map<string, RecordIdLookup>([
      ["afterId", (id, work) => work.chapter(id)?.title],
    ]),
  ],
  [
    "beat.move",
    new Map<string, RecordIdLookup>([
      ["afterId", (id, work) => work.beat(id)?.title],
    ]),
  ],
  /*
   * 改计划节点的对应时间（`plan.node.fields`，作者 10-07）：存的是时间点 id，翻成那个时间点的名字。**按 kind 挂，不进共用表**：对应正文
   * 那几类的 `timePointId` 有它们自己的一套（`refFields`，带「（继承）」那一说），这一张只管这一类。
   */
  [
    "plan.node.fields",
    new Map<string, RecordIdLookup>([
      ["timePointId", (id, work) => work.timePoint(id)?.title],
    ]),
  ],
]);

/**
 * 一个字段的值渲染成给人看的样子。
 *
 * 翻不出来（那一条已经不在了）就把 id **原样摆出来，不回 `null`**——理由与
 * `renderValue` 一字不差：`null` 在这一层是「这一头没有」（排在最前 / 还没定范围），
 * 拿它当「查不到」用，屏幕上那两件事就分不开了。
 *
 * 布尔要单说一句（`tailFollowing`），不然它会掉进最后那个 `null`，于是「跟着正文长」
 * 那一行两侧都是空的——一次真的改动在屏幕上长成了没有改动。
 */
function renderRecordValue(
  kind: string,
  key: string,
  value: unknown,
  work: WorkText,
): string | null {
  if (typeof value === "boolean") return value ? "是" : "否";
  // 守则的适用范围（作者 10-21 使用意见第 8 条）：「正文、设定」，空的是「全部」——同守则页上那一排小签。
  if (key === "scope" && kind.startsWith("writing.rule.") && isScopeList(value)) return scopeLabel(value);
  // 笔记 / 文件夹放在最外层（`null`）：说「最外层」，~~（无）~~——那不是「没有」，是一个真的位置（同界面上笔记那一段的最上一层）。
  if (value === null && kind.startsWith("note.") && (key === "folderId" || key === "parentId")) return "最外层";
  // 新建时间轴分组（H 单）：放在最上层 / 排在最前（`null`），同时间轴上那两种说法。
  if (value === null && kind === "time.folder.add") return key === "parentId" ? "最上层" : key === "afterId" ? AT_FRONT : null;
  if (typeof value !== "string") return null;
  // 分类空着就是未分类（作者 10-06 第 4 条），卡上同一个说法——空串摆出来是一格空白，读不出「改成了没有分类」。
  if (key === "cardType" && value === "") return "未分类";
  // 按 kind 分岔的那几格先问（`afterId`），没有再退回按字段名的共用表。
  const lookup =
    RECORD_ID_LOOKUP_BY_KIND.get(kind)?.get(key) ?? RECORD_ID_LOOKUP.get(key);
  if (lookup === undefined) return value;
  /*
    查不到：先问这条对话里还待处理的提议（新铸的那一样，`pendingName`）；也不是，原值像编号就说「书里没有的〈它〉」（同结构族那一支
    `renderValue`，作者 10-15「删除一切莫名其妙出现的编号」），~~原样摆 id~~。不像编号的（样书里的短 id）照旧原样。
  */
  return (
    lookup(value, work) ??
    work.pendingName?.(value) ??
    (looksLikeId(value) ? `书里没有的${recordIdNoun(kind, key)}` : value)
  );
}

/**
 * 给一份作品挂上「这条对话里还待处理的提议新铸的那几样叫什么」（`WorkText.pendingName`，单子 fe-pending-names）。一条都没有就原样交回
 * （身份不变，下游的 memo 不白算）。
 */
export function withPendingNames(work: WorkText, items: readonly ChangeItemView[]): WorkText {
  const names = pendingNamesOf(items);
  if (names.size === 0) return work;
  return {
    ...work,
    pendingName: (id) => {
      const found = names.get(id);
      return found === undefined ? undefined : `${found.title}${NOT_APPLIED}`;
    },
  };
}

/** 稿子那一族存 id 的那几格，查不到时说成「书里没有的〈它〉」的那个〈它〉（照 `RECORD_ID_LOOKUP` / `RECORD_ID_LOOKUP_BY_KIND` 那两张表）。 */
function recordIdNoun(kind: string, key: string): string {
  // 新建时间轴分组（H 单）：放在哪个分组底下、排在哪个时间点 / 分组后面（同一层里两种都有，说「时间点」，同时间点新增那一族的说法）。
  if (kind === "time.folder.add") {
    if (key === "parentId") return "一个分组";
    if (key === "afterId") return "一个时间点";
  }
  if (key === "afterId") {
    if (kind.startsWith("chapter.")) return "一章";
    if (kind.startsWith("beat.")) return "一个节拍";
    if (kind.startsWith("material.")) return "一份参考资料";
  }
  switch (key) {
    case "chapterId":
      return "一章";
    case "beatId":
      return "一个节拍";
    case "materialId":
      return "一份参考资料";
    case "volumeId":
      return "一卷";
    case "existsFrom":
    case "existsUntil":
    case "timePointId":
      return "一个时间点";
    default:
      return "一样东西";
  }
}

/**
 * 这一族的「前→后」：**只摆真的变了的那几行**（§3.3，同 `facesOf` 的口径）。
 *
 * 比的是记录里的**原值**，不是渲染出来的名字：两章重名的时候，比名字会把一次真的改动
 * 判成「没变」。
 *
 * 拼好之后回的仍然是 `StructuralDetail`——面板那一头认的是 `Fields`，不认 kind，所以
 * 这一族一个字都不用它改（§3.1 末段）。
 */
function recordFaces(
  kind: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  work: WorkText,
): StructuralDetail {
  const beforeFields: Fields = {};
  const afterFields: Fields = {};
  /*
   * **整条记录是新建的时候，「前」那一侧一行都不摆**——和 `facesOf` 那一处同一条规矩、
   * 同一个判据（`bc3e270`：作者 2026-09-20「新增的内容不需要~(无)~，看着很丑。所有修改
   * 应该都可以写成 diff 形式」）。
   *
   * **那一笔只治了结构族，这一族当时漏了**：`facesOf` 加了 `isNewRecord`，`recordFaces`
   * 没加，于是「新添一章 / 新参考资料 / 新添节拍 / 加进写作守则」四类在屏幕上照旧是一排
   * 划着删除线的「（无）→」。`card.add` 接上时才翻出来——按那一笔自己的规矩，这四类和
   * 第五类是同一件事，所以一起治，不是只给新来的那一类开小灶。
   *
   * 判据**在「有没有 base」这一层，不在渲染那一层按值是不是 `null` 猜**，理由与 `facesOf`
   * 抬头那段一字不差：一次挪动里 `afterId` 从 `null`（排在最前）变成某一条是真的改动，
   * 「（无）→ 名册被点」那一句必须留着。这一族的 `before` 是各条 `assess` 自己拼的，
   * 新添那几类传的就是 `{}`（`assessChapterAdd` / `assessMaterialAdd` / `assessBeatAdd` /
   * `assessWritingRuleAdd` / `assessCardAdd`），改动那几类传的是逐格拼好的现值。
   *
   * `recordMissing` 走的也是这里，但它只取 `.after`，不受影响。
   */
  const isNewRecord = Object.keys(before).length === 0;
  for (const [key, value] of Object.entries(after)) {
    /*
     * **「前一侧压根没有这个键」和「前一侧有、而且恰好等于后一侧」是两件事。**
     *
     * 后者才是「只摆真的变了的那几行」要滤掉的（改章名、改参考资料：两侧的键集合一样宽）。
     * 前者是**新添**那几类——`before` 整个是 `{}`，那几行一律照摆。
     *
     * 拿 `before[key] ?? null` 一兜，两件事就撞成同一个值：`chapter.add` 的
     * 「排在谁后面」恰恰是 `null`（「排在这一组的最前」，那是真值），于是那一行被当成
     * 「没变」整行滤掉——屏幕上作者看不到这一章落在哪儿，而且不报错、不留痕。
     */
    const has = Object.prototype.hasOwnProperty.call(before, key);
    const was = has ? before[key] : null;
    if (has && was === value) continue;
    const label = recordLabelOf(kind, key);
    if (!isNewRecord) {
      beforeFields[key] = { label, value: renderRecordValue(kind, key, was, work) };
    }
    afterFields[key] = { label, value: renderRecordValue(kind, key, value, work) };
  }
  return { of: "structural", before: beforeFields, after: afterFields };
}

/**
 * 这一族「目标已经找不到」那一档：那条记录不在了，「它现在是什么样」就没有答案，
 * 只摆这一条**本来想改成什么样**，不编一份空的现值出来凑对称（同 `structuralMissing`）。
 */
function recordMissing(
  kind: string,
  after: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  return {
    outcome: "missing",
    detail: { of: "structural", after: recordFaces(kind, {}, after, work).after },
  };
}

/**
 * 漂的不是这一条要写的**哪一格**，是它**落脚的地方**：节拍的范围落不进现在的正文了、或者
 * 压到了现有的节拍上（S4 的 `beat.add` / `beat.range`）。
 *
 * 卡上那句话是「原文已变」——`headline` 在 `changedField` 为 `null` 时说的就是这一句，文本族
 * 那几条「这一段变过了」用的也是它。拿一个字段名去填（「已经变过 · 范围」），作者会去比那一格
 * 的前后，而那一格可能一个字没动，动的是正文。
 */
const GROUND_MOVED = { changedField: null } as const;

/**
 * 这一族的漂移，三档：`null` 是没漂；字符串是「已经变过 · 那一格」；`GROUND_MOVED` 是
 * 「原文已变」（见上）。
 */
type RecordDrift = string | null | typeof GROUND_MOVED;

/** 判定交出去的最后一步：`detail` 已经拼好，按漂没漂分成 `ready` / `drifted`。 */
function recordOutcome(
  detail: StructuralDetail,
  drift: RecordDrift,
  apply: ChangeApply,
): ChangeVerdict {
  if (drift === null) return { outcome: "ready", detail, apply };
  const changedField = typeof drift === "string" ? drift : null;
  return { outcome: "drifted", detail, changedField, apply };
}

/**
 * 这一族「记录还在」那一档的收尾。`drift` 是**每一条自己**算出来的那句话（比哪几个
 * 字段只有它知道），`null` 是没漂。
 */
function recordVerdict(
  kind: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  work: WorkText,
  drift: RecordDrift,
  apply: ChangeApply,
): ChangeVerdict {
  return recordOutcome(recordFaces(kind, before, after, work), drift, apply);
}

/**
 * `chapter.rename` —— 改一章的名字（`design.md §6.1.1` 第 1 类）。
 *
 * payload `{chapterId, title}`（title 提议那一刻已过 `normalize_chapter_title`），
 * base `{title}`（提议那一刻的章名）。
 *
 * **这一族的 `base` 里没有 `exists` 那一格**，所以不走 `exists(base)`：那是协作栏旧结构
 * 族的写法（`propose_*` 给它们的 base 带 `exists: true`），照抄过来会让每一条改章名都判
 * 成「目标已经找不到」，而且是安静地。
 *
 * **id 读的是 `payload.chapterId`，不是 `target`**：后端采纳绑定拿 application 的字段和
 * payload 的**同名**字段逐个比（`change_set.py` 的 `update_status`），两处读的必须是同一格。
 *
 * 判（第 1 类 ⑥）：章不在 → `missing`；现名 ≠ `base.title` → `drifted`。
 */
function assessChapterRename(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "chapter.rename";
  const chapterId = str(payload, "chapterId");
  const title = str(payload, "title");
  // 空标题不是一次改名——后端提议那一刻就拒了（`InvalidTarget`）；走到这里说明形状不对。
  if (chapterId === null || chapterId === "" || title === null || title === "") {
    return { outcome: "unrecognised", kind };
  }

  const was = str(base, "title");
  const now = work.chapter(chapterId);
  if (was === null || now === undefined) {
    return recordMissing(kind, { title }, work);
  }

  const drift = was === now.title ? null : recordLabelOf(kind, "title");
  return recordVerdict(kind, { title: now.title }, { title }, work, drift, {
    to: "chapterRename",
    chapterId,
    title,
  });
}

/**
 * 改章名卡上那一行标题的对象名：**这一章现在叫什么**。
 *
 * 查不到就退回 `base.title`（提议那一刻的章名）——章已经删了的时候，卡上仍旧写得出
 * 「改章名 · 青绫纸」。两样都没有才摆 id。
 */
function chapterRenameSubject(
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const id = str(payload, "chapterId");
  if (id === null || id === "") return null;
  return work.chapter(id)?.title ?? str(base, "title") ?? id;
}

/**
 * `payload` / `base` 上那一侧的参考资料改动（`{body?, useWhen?}`）。
 *
 * 形状照后端 `_validate_application` 收：键 ⊆ `{body, useWhen}`、值都是字符串。多一个键
 * 或者有一格不是字符串，回 `null`——那是一份后端根本存不下的记录，读成好的只会让采纳那
 * 一步在服务端炸，而屏幕上这一条已经摆成「可以照原样应用」了。
 */
function materialSide(
  source: Record<string, unknown>,
  key: string,
): MaterialEditPatch | null {
  const value = source[key];
  if (!isRecord(value)) return null;
  const out: MaterialEditPatch = {};
  for (const [name, one] of Object.entries(value)) {
    if (typeof one !== "string") return null;
    if (name === "body") out.body = one;
    else if (name === "useWhen") out.useWhen = one;
    else if (name === "title") out.title = one;
    else return null;
  }
  return out;
}

/**
 * `material.edit` —— 改一份参考资料的正文 / 使用提示（`design.md §6.1.1` 第 13 类）。
 *
 * payload `{materialId, before: {body, useWhen}（提议那一刻的现值，两格都有）,
 * after: {只含要改的键}}`，base `{materialId, before}`。
 *
 * **`after` 原样往下传，不补全另一个键**：后端绑定比的是
 * `application["after"] == payload["after"]`（`change_set.py` 的 `update_status`）。
 *
 * 判（第 13 类 ⑥）：卡不在 → `missing`；**只比要改的那几个键**（现值 vs `payload.before`
 * 的对应键）→ `drifted`。只比那几个键是这一类的命门：作者动过**另一格**不妨碍这一笔落下去，
 * 拿两格一起比会把一条还好好的提议判成「已经变过」（同 `assessTimePointRename`
 * 「只比这一条要写的那几个字段」的口径）。
 */
function assessMaterialEdit(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "material.edit";
  const materialId = str(payload, "materialId");
  const after = materialSide(payload, "after");
  // 一条什么都不改的提议不是一次改参考资料——后端提议那一刻就拒了（`InvalidTarget`
  // 「至少要改正文或使用提示」）；走到这里说明形状不对。
  // 空标题也不是一份参考资料（H 单起能改标题；后端提议那一刻同样拒了）。
  if (materialId === null || materialId === "" || after === null || Object.keys(after).length === 0 || after.title?.trim() === "") {
    return { outcome: "unrecognised", kind };
  }

  // 漂移比的是 `base.before`（提议那一刻的现值），不是 `payload.before`：两者今天由后端
  // 写成同一份，但**判定该问的是「我提的时候它是什么样」**，那句话的出处是 `base`。
  const was = materialSide(base, "before");
  const now = work.material(materialId);
  if (was === null || now === undefined) {
    return recordMissing(kind, after, work);
  }

  const current: MaterialEditPatch = { title: now.title, body: now.body, useWhen: now.useWhen };
  const keys = Object.keys(after) as (keyof MaterialEditPatch)[];
  const moved = keys.find((one) => current[one] !== was[one]);
  const before: Record<string, unknown> = {};
  for (const one of keys) before[one] = current[one];

  return recordVerdict(
    kind,
    before,
    after,
    work,
    moved === undefined ? null : recordLabelOf(kind, moved),
    { to: "materialEdit", materialId, patch: after },
  );
}

/** 「参考资料修改」那张卡上那一行标题的对象名：这份参考资料现在叫什么。查不到就摆 id（`base` 里没有标题）。 */
function materialEditSubject(
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const id = str(payload, "materialId");
  if (id === null || id === "") return null;
  // ~~查不到就摆 id~~：作者 10-15「删除一切莫名其妙出现的编号」（`materialName`）。
  return materialName(id, work);
}

/**
 * `card.fields` —— 原地改一张设定卡的几格（作者 10-06：换分类、改关系线上的字；第 44 类。E 单 10-15 起：概念卡改名、两种卡改别名、关系卡
 * 改两端 / 方向）。
 *
 * target `{kind, id}`，payload ⊆ `CARD_FIELDS_KEYS`（一条只改一样：分类、值、名字、别名、两端、方向；换分类按套模板规矩带出来的正文是同一条的
 * `description`），base `{exists, kind, id, cardType, description, aliases}`，概念另有 `title`，关系另有 `value` / `aId` / `bId` / `directed`。
 *
 * **认哪张卡只看 `base`**（后端按 id 反查出来的真身），同 `card.description` / `card.existence`。判：卡不在、要换成的那一端不在书里 →
 * `missing`；**只比要改的那几格**（现值 vs `base` 里的对应格）→ `drifted`，同 `material.edit`：作者动过另一格不妨碍这一笔落下去。
 */
function assessCardFields(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "card.fields";
  const cardKind = str(base, "kind");
  const cardId = str(base, "id");
  const patch = cardFieldsSide(payload);
  if (
    (cardKind !== "concept" && cardKind !== "relation") ||
    cardId === null ||
    cardId === "" ||
    patch === null ||
    !cardFieldsFit(patch, cardKind) ||
    // 正文只跟着换分类来，单独一格正文不是这一类（那是 `card.description`）。~~一条只改分类或只改值~~：E 单起还有名字、别名、两端、方向。
    !CARD_FIELDS_MAIN.some((one) => patch[one] !== undefined) ||
    // 空名不是一次改名、两端是同一张卡不是一条关系：后端提议那一刻就拒了，走到这里是形状不对。
    (patch.title !== undefined && patch.title.trim() === "") ||
    (patch.aId !== undefined && patch.aId === patch.bId)
  ) {
    return { outcome: "unrecognised", kind };
  }

  const now = cardFieldsNow(cardKind, cardId, work);
  // 换两端：要换成的那两张概念卡得在书里——`PATCH /relations` 核两端在且不同，不在当场 422，是落不下去，不是「已经变过」。
  const endsLand =
    patch.aId === undefined || (work.concept(patch.aId) !== undefined && work.concept(patch.bId ?? "") !== undefined);
  if (!exists(base) || now === undefined || !endsLand) {
    return { outcome: "missing", detail: { of: "structural", after: cardFieldsFaces(null, patch, relationEndsOf(cardKind, cardId, work), work).after } };
  }

  const keys = Object.keys(patch) as (keyof CardFieldsPatch)[];
  const moved = keys.find((one) => !sameCell(now[one], base[one]));
  const before: CardFieldsPatch = pickCardFields(now, keys);
  const detail = cardFieldsFaces(before, patch, relationEndsOf(cardKind, cardId, work), work);
  return recordOutcome(detail, moved === undefined ? null : recordLabelOf(kind, moved), {
    to: "cardFields",
    cardKind,
    id: cardId,
    patch,
  });
}

/** 这一类「改的是什么」的那几格（`description` 不算：它只跟着换分类来）。至少得有一格。 */
const CARD_FIELDS_MAIN: readonly (keyof CardFieldsPatch)[] = ["cardType", "value", "title", "aliases", "aId", "directed"];

/**
 * 一格的值是不是那一格的形状（后端 `card_field_value_ok` 同一句）：别名是字的数组，方向是真假，别的都是字。
 */
function cardFieldValueOk(key: string, value: unknown): boolean {
  if (key === "aliases") return isStringList(value);
  if (key === "directed") return typeof value === "boolean";
  return typeof value === "string";
}

/**
 * payload / 采纳记录一侧的那几格：键 ⊆ `CARD_FIELDS_KEYS`、值都是那一格的形状（`cardFieldValueOk`），至少一格；不是这个形状回 `null`。
 * 数组照收一份新的：这一份要原样进采纳记录，和 payload 共用同一个数组的话，谁改一下另一边跟着变。
 */
function cardFieldsSide(source: unknown): CardFieldsPatch | null {
  if (!isRecord(source)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, one] of Object.entries(source)) {
    if (!(CARD_FIELDS_KEYS as readonly string[]).includes(key) || !cardFieldValueOk(key, one)) return null;
    out[key] = Array.isArray(one) ? [...one] : one;
  }
  return Object.keys(out).length === 0 ? null : (out as CardFieldsPatch);
}

/**
 * 这几格放得上这种卡吗（后端 `_validate_application` 同一道）：概念卡没有值 / 两端 / 方向，关系卡没有名字；两端要么都在、要么都不在。
 */
function cardFieldsFit(patch: CardFieldsPatch, cardKind: CardKind): boolean {
  const banned = cardKind === "concept" ? RELATION_ONLY_CARD_FIELDS : CONCEPT_ONLY_CARD_FIELDS;
  if (banned.some((one) => patch[one] !== undefined)) return false;
  return (patch.aId === undefined) === (patch.bId === undefined);
}

/** 两格一样吗：别名那一格比整份（先后也算），别的格 `===`。 */
function sameCell(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return isStringList(a) && isStringList(b) && sameList(a, b);
  return a === b;
}

/** 只取这几格（同 `pick`，类型是 `CardFieldsPatch`）。别名那一格照收一份新的，理由同 `cardFieldsSide`。 */
function pickCardFields(source: Required<CardFieldsPatch>, keys: readonly (keyof CardFieldsPatch)[]): CardFieldsPatch {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const value = source[key];
    out[key] = Array.isArray(value) ? [...value] : value;
  }
  return out as CardFieldsPatch;
}

/** 一条关系现在的两端和方向（卡上「两端」「方向」那两行没改的那一侧借它）。不是关系卡、或者查不到是 `undefined`。 */
type RelationEnds = { aId: string; bId: string; directed: boolean };

function relationEndsOf(cardKind: CardKind, id: string, work: WorkText): RelationEnds | undefined {
  if (cardKind !== "relation") return undefined;
  const now = work.relation(id);
  return now === undefined ? undefined : { aId: now.aId, bId: now.bId, directed: now.directed };
}

/**
 * 一张概念卡在卡上叫什么：查得到写名字（空名写「未命名设定卡」）；查不到先问这条对话里还待处理的提议（`pendingName`），再不然**不印 id**
 * （作者 10-15「删除一切莫名其妙出现的编号」）：长得像编号的说「书里没有的一张设定卡」，不像的（样书里的短 id）照旧原样。
 */
function conceptLabel(id: string, work: WorkText): string {
  const title = work.concept(id)?.title;
  if (title !== undefined) return title === "" ? UNNAMED_CONCEPT : title;
  return work.pendingName?.(id) ?? (looksLikeId(id) ? "书里没有的一张设定卡" : id);
}

const UNNAMED_CONCEPT = "未命名设定卡";

/** 别名那一行的值：顿号连成一串；一个都没有写「没有别名」——空着摆出来是一格空白，读不出「清空了」。 */
export const NO_ALIASES = "没有别名";
const aliasWords = (aliases: readonly string[] | undefined): string =>
  aliases === undefined || aliases.length === 0 ? NO_ALIASES : aliases.join("、");

/** 关系两端那一行：「甲 — 乙」，有向用「甲 → 乙」（同 `relationName`），写卡名。 */
function endsWords(ends: { aId: string; bId: string }, directed: boolean, work: WorkText): string {
  return `${conceptLabel(ends.aId, work)} ${directed ? "→" : "—"} ${conceptLabel(ends.bId, work)}`;
}

/** 方向那一行：「无方向」；有向写谁指向谁「甲 → 乙」。两端查不到（关系已经不在了）只说「有方向」。 */
export const UNDIRECTED = "无方向";
function directionWords(directed: boolean, ends: { aId: string; bId: string } | undefined, work: WorkText): string {
  if (!directed) return UNDIRECTED;
  return ends === undefined ? "有方向" : `${conceptLabel(ends.aId, work)} → ${conceptLabel(ends.bId, work)}`;
}

/**
 * 「改设定卡几格」（`card.fields`）卡上那几行。**判定、采纳记录（已采纳那张卡）、目标找不到三处共用这一份**：
 *
 * - 分类、值、描述、名字照字面一格一行（`recordFaces`；名字那一行叫「标题」，「旧名」划掉 → 「新名」）；
 * - 「别名」：前后两份各写成一串（顿号连），空的写「没有别名」（`aliasWords`）；
 * - 「两端」：「甲 — 乙」→「甲 — 丙」，写卡名，不印 id（`endsWords`）；
 * - 「方向」：「无方向」→「甲 → 乙」、「甲 → 乙」→「乙 → 甲」（`directionWords`）。方向那一条起点换到另一端时 payload 连两端一起带，卡上
 *   **只摆「方向」这一行**——两端还是那两张卡，只是谁指向谁换了，再摆一行「两端」说的是同一件事。
 *
 * `before` 为 `null` 是「目标已经找不到」那一档：只摆后一侧（同 `recordMissing`）。`ends` 是那条关系现在的两端和方向（`relationEndsOf`）：
 * 没改的那一侧（只改方向时的两端、只改两端时的箭头）借它；查不到就只说得出「有方向」。
 */
function cardFieldsFaces(
  before: CardFieldsPatch | null,
  after: CardFieldsPatch,
  ends: RelationEnds | undefined,
  work: WorkText,
): StructuralDetail {
  const plain = (side: CardFieldsPatch): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const key of ["cardType", "value", "description", "title"] as const) {
      if (side[key] !== undefined) out[key] = side[key];
    }
    return out;
  };
  const faces = recordFaces("card.fields", before === null ? {} : plain(before), plain(after), work);
  const rows = { before: { ...faces.before }, after: { ...faces.after } };
  const add = (key: string, label: string, was: string, will: string) => {
    if (before !== null) rows.before[key] = { label, value: was };
    rows.after[key] = { label, value: will };
  };
  if (after.aliases !== undefined) {
    add("aliases", recordLabelOf("card.fields", "aliases"), aliasWords(before?.aliases), aliasWords(after.aliases));
  }
  const pairOf = (side: CardFieldsPatch | null): { aId: string; bId: string } | undefined =>
    side?.aId !== undefined && side.bId !== undefined ? { aId: side.aId, bId: side.bId } : ends;
  if (after.directed !== undefined) {
    add(
      "direction",
      recordLabelOf("card.fields", "directed"),
      directionWords(before?.directed ?? false, pairOf(before), work),
      directionWords(after.directed, pairOf(after), work),
    );
  } else if (after.aId !== undefined && after.bId !== undefined) {
    const directed = ends?.directed ?? false;
    const was = pairOf(before);
    add(
      "ends",
      recordLabelOf("card.fields", "aId"),
      was === undefined ? "" : endsWords(was, directed, work),
      endsWords({ aId: after.aId, bId: after.bId }, directed, work),
    );
  }
  return { of: "structural", before: rows.before, after: rows.after };
}

/**
 * `plan.node.fields` —— 原地改一个计划节点的标题 / 对应时间（作者 10-07：AI 提议调整故事线大纲；第 45 类，同 `card.fields` 的路子）。
 *
 * target `{id}`，payload ⊆ `{title, timePointId}`、至少一格（`set_title` 一条、`set_time` 一条；`timePointId: null` = 清掉），base
 * `{exists, title, timePointId}`（记提议那一刻的）。
 *
 * 判：节点不在、或者要改成的那个时间点现在不在了 → `missing`（落不下去）；**只比要改的那一格**（现值 vs `base` 里的对应格）→ `drifted`
 * （「已经变过 · 标题 / 时间」），照给采纳——同 `card.fields`：作者动过另一格不妨碍这一笔落下去。空标题不是一次改名（后端提议那一刻
 * 就拒了），走到这里是形状不对。
 */
function assessPlanNodeFields(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "plan.node.fields";
  const id = str(target, "id");
  const patch = planNodeFieldsSide(payload);
  if (id === null || id === "" || patch === null || (patch.title !== undefined && patch.title.trim() === "")) {
    return { outcome: "unrecognised", kind };
  }

  /*
    字段值（C2 B 步，`set_fields`）那一格另算，标题 / 时间那两格照旧：`values` 是几格字段值，卡上一格一行（键 `field:<字段 id>`，同设定卡
    那几格），不是一行「values：…」。
  */
  const { values, ...cells } = patch;
  const now = work.planNode(id);
  const template = lineFieldsOf(now?.lineId, work);
  const defOf = (fieldId: string) => template.find((field) => field.id === fieldId);
  const ids = values === undefined ? [] : inTemplateOrder(Object.keys(values), template);
  /*
    落不下去：要改成的那个时间点不在了；字段值有一格不在这个节点**所在那条线**的节点模板里了（换了模板、挪到了别的线上），或者值不合
    那一格（选项被删了、选项外的值——`PATCH /plan-nodes` 按线的模板校验，当场 422；会话那一层也直接不发）。
  */
  const landed =
    (cells.timePointId === undefined || cells.timePointId === null || work.timePoint(cells.timePointId) !== undefined) &&
    (values === undefined || nodeValuesLand(values, template));
  if (!exists(base) || now === undefined || !landed) {
    const after = recordFaces(kind, {}, cells, work).after;
    return { outcome: "missing", detail: { of: "structural", after: { ...after, ...(values === undefined ? {} : fieldFaces(values, ids, defOf)) } } };
  }

  const current: Required<Omit<PlanNodeFieldsPatch, "values">> = { title: now.title, timePointId: now.timePointId };
  const keys = Object.keys(cells) as (keyof typeof current)[];
  const movedCell = keys.find((one) => current[one] !== (base[one] ?? null));
  const before: Record<string, unknown> = {};
  for (const one of keys) before[one] = current[one];
  const faces = recordFaces(kind, before, cells, work);
  if (values === undefined) {
    return recordOutcome(faces, movedCell === undefined ? null : recordLabelOf(kind, movedCell), { to: "planNodeFields", id, patch });
  }

  /*
    字段值那几格，同 `card.field_values`：**只比要改的那几格**（现在的值 vs `base.values` 里那一格，提议那一刻节点上整份的值），作者动过
    别的格不碍事；空值之间不分（`sameValue`）。卡上只摆真的会变的那几格，几格都已经是要写的值了就全摆。
  */
  const nowValues = now.fieldValues ?? {};
  const was = isRecord(base["values"]) ? base["values"] : {};
  const movedValue = ids.find((fieldId) => {
    const then = was[fieldId];
    return !sameValue(nowValues[fieldId], isFieldValue(then) ? then : null);
  });
  const changing = ids.filter((fieldId) => !sameValue(nowValues[fieldId], values[fieldId]));
  const shown = changing.length > 0 ? changing : ids;
  const drift =
    movedCell !== undefined
      ? recordLabelOf(kind, movedCell)
      : movedValue === undefined
        ? null
        : defOf(movedValue)?.name ?? movedValue;
  return recordOutcome(
    {
      of: "structural",
      before: { ...faces.before, ...fieldFaces(nowValues, shown, defOf) },
      after: { ...faces.after, ...fieldFaces(values, shown, defOf) },
    },
    drift,
    { to: "planNodeFields", id, patch },
  );
}

/**
 * payload / 采纳记录一侧的那几格：键 ⊆ `{title, timePointId}`、`title` 是字、`timePointId` 是字或 `null`，至少一格；不是这个形状回 `null`
 * （同 `cardFieldsSide`：后端存不下的记录读成好的，采纳那一步才在服务端炸）。
 */
function planNodeFieldsSide(source: unknown): PlanNodeFieldsPatch | null {
  if (!isRecord(source)) return null;
  const out: PlanNodeFieldsPatch = {};
  for (const [key, one] of Object.entries(source)) {
    if (key === "title" && typeof one === "string") out.title = one;
    else if (key === "timePointId" && (one === null || typeof one === "string")) out.timePointId = one;
    else if (key === "values") {
      // 字段值（C2 B 步）：「字段 id → 值」、至少一格（`fieldValuesSide`，同 `card.field_values`）。
      const values = fieldValuesSide(one);
      if (values === null) return null;
      out.values = values;
    } else return null;
  }
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * 这张卡现在那~~三~~几格（概念卡的 `value` / 两端 / 方向、关系卡的名字恒空，用不上——`cardFieldsFit` 不让它们出现在那种卡的提议里）。
 * 正文是「最初那一份」（`cardTextAt(…, null)`）。查不到回 `undefined`。
 */
function cardFieldsNow(cardKind: CardKind, id: string, work: WorkText): Required<CardFieldsPatch> | undefined {
  const description = work.cardTextAt(cardKind, id, null);
  if (description === undefined) return undefined;
  if (cardKind === "relation") {
    const now = work.relation(id);
    return now === undefined
      ? undefined
      : {
          cardType: now.type,
          value: now.value,
          description,
          title: "",
          aliases: [...(now.aliases ?? [])],
          aId: now.aId,
          bId: now.bId,
          directed: now.directed,
        };
  }
  const now = work.concept(id);
  return now === undefined
    ? undefined
    : {
        cardType: now.type,
        value: "",
        description,
        title: now.title,
        aliases: [...(now.aliases ?? [])],
        aId: "",
        bId: "",
        directed: false,
      };
}

/* ==========================================================================
 * 删概念卡（`card.remove`，E 单，作者 10-15「建议做的全做」）
 * ========================================================================== */

/** 分类空着就是未分类（同卡上那颗胶囊空着时的叫法、`renderRecordValue` 的 `cardType`）。 */
const UNCATEGORIZED_WORD = "未分类";

/**
 * `card.remove` —— 删一张概念卡（`propose_card` 的 `remove`）。
 *
 * target `{kind: "concept", id}`，payload `{}`，base `{exists, id, title, type, relations: [{id, aId, bId, aTitle, bTitle, value, type}],
 * mentions}`——提议那一刻这张卡叫什么、什么分类，外键会连带删掉哪几张关系卡（两端那一刻的名字、线上的字），正文里出场几处（后端
 * `concept_remove_base`，算法同 `read_card` 的出场）。
 *
 * 判：卡不在 → `missing`；名字和 base 不一样 → `drifted`（「已经变过 · 概念卡」），照给采纳——同 `relation.remove` 比分类 / 值：名字是「这还是
 * 不是 AI 说的那一张」会变的那一格，描述改了不改变它是哪一张。
 *
 * **连带删掉的关系卡也比**（be 裁决，10-15）：书里现在两端有它的关系卡（`WorkText.conceptRelations`）和 `base.relations` 那几张的 id 不是同一组
 * ——提议之后作者给它多挂了一张、或者删掉了一张——同样算已变（「已经变过 · 连带删掉的关系卡」），照给采纳。卡面上「连带删掉 K 张关系卡」是作者
 * 点「应用」的依据，数对不上就不能当成原样去应用（同 `relation.remove` 分类 / 值一变就算已变的口径）。
 *
 * **走稿子那一族（`record`），不走结构族**（`relation.remove` 是结构族）：结构族每一行都得在前后端共读的 `structural-change-cases.json` 里有
 * 用例，而这一类不进合并视图（同 `card.add`：一张要删的卡不和别的改动叠），进那张表只为凑形状。卡上那几行自己拼（`removed` 一行）；连带删
 * 哪几张关系卡、正文里还有几处出场画在卡面那一支（`conceptRemoveFace`），那几句要挂钩子、不是「前 → 后」。
 */
function assessCardRemove(
  target: Record<string, unknown>,
  _payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "card.remove";
  const id = str(target, "id");
  const targetKind = target["kind"];
  if (id === null || id === "" || (targetKind !== undefined && targetKind !== "concept")) {
    return { outcome: "unrecognised", kind };
  }
  const label = recordLabelOf(kind, "removed");
  const now = work.concept(id);
  if (!exists(base) || now === undefined) {
    return { outcome: "missing", detail: { of: "structural", after: { removed: { label, value: REMOVED } } } };
  }
  const was = str(base, "title");
  const detail: StructuralDetail = {
    of: "structural",
    before: { removed: { label, value: conceptRemoveName(now.title, now.type) } },
    after: { removed: { label, value: REMOVED } },
  };
  // 连带删掉的那几张（见抬头）：两组 id 比集合，先后不算。
  const ties = new Set(work.conceptRelations?.(id) ?? []);
  const listed = new Set(rowsOf(base["relations"]).map((row) => str(row, "id")));
  const cascadeMoved = ties.size !== listed.size || [...listed].some((one) => one === null || !ties.has(one));
  const drift = was !== now.title ? label : cascadeMoved ? CASCADE_MOVED : null;
  return recordOutcome(detail, drift, { to: "conceptRemove", id });
}

/** 删概念卡那一条「已经变过」时说变的是哪一项：连带删掉的关系卡和提议那一刻不是同几张了。 */
export const CASCADE_MOVED = "连带删掉的关系卡";

/** 删的那一张在卡上怎么写：「沈砚（人物）」。空名写「未命名设定卡」，分类空着写「未分类」。 */
function conceptRemoveName(title: string, type: string): string {
  return `${title === "" ? UNNAMED_CONCEPT : title}（${type === "" ? UNCATEGORIZED_WORD : type}）`;
}

/**
 * 删概念卡那张提议卡上要说的几件事（卡面那一支，`proposalFaces.tsx` 的 `ConceptRemoveRows`）：删的是哪一张（名字、分类）、**连带删掉的那几张
 * 关系卡**（逐张「甲 — 乙：值」，用 base 里提议那一刻两端的名字和线上的字——卡删了以后那几张关系卡查不到，卡面照这个写）、**正文里还有几处
 * 出场**（删卡不改正文）。待处理、已处理两种卡都画这一份（同 `existenceEnds`：已采纳之后卡已经不在了，照现在的书判一格都不剩）。
 *
 * 名字、分类先取书里现在那一张（作者提议之后改过名，卡上写的是现在要删的那一张），卡不在了退回 base。不是这一类、认不出 target：`null`。
 *
 * **待处理那张卡上，连带删掉哪几张照现在的书算**（EXP-BATCH4 P6，CONTROL 定）：按下去外键真会连删的是书里现在两端有它的那几张
 * （`WorkText.conceptRelations`，同 live 罩红、同后端）；~~照提议那一刻的 `base.relations` 写~~——提议之后作者给它多挂了两张，卡上照旧「连带删掉 1 张」，
 * 「仍然应用」删的是现在的 3 张。和提议那一刻不是同一组时多说一句提议时是几张（`proposedRelations`）。卡已经不在了（已采纳、`missing`）照 base 写：
 * 那几张关系卡也跟着没了，查不到。
 */
export type ConceptRemoveFace = {
  readonly name: string;
  /** 「沈砚（人物）」那一整串（`conceptRemoveName`）。 */
  readonly shown: string;
  readonly relations: readonly { readonly id: string; readonly line: string }[];
  /** 名单照现在的书算、而且和提议那一刻那一组不一样时：提议那一刻是几张（`CASCADE_WAS`）。别的时候没有这一格。 */
  readonly proposedRelations?: number;
  readonly mentions: number;
};

export function conceptRemoveFace(item: ChangeItemView, work: WorkText): ConceptRemoveFace | null {
  if (item.kind !== "card.remove") return null;
  const target = (item.target ?? {}) as Record<string, unknown>;
  const base = (item.base ?? {}) as Record<string, unknown>;
  const id = str(target, "id");
  if (id === null || id === "") return null;
  const now = work.concept(id);
  const title = now?.title ?? str(base, "title") ?? conceptLabel(id, work);
  const type = now?.type ?? str(base, "type") ?? "";
  const end = (row: Record<string, unknown>, titleKey: string, idKey: string): string => {
    const held = str(row, titleKey);
    if (held !== null) return held === "" ? UNNAMED_CONCEPT : held;
    const other = str(row, idKey);
    return other === null ? UNNAMED_CONCEPT : conceptLabel(other, work);
  };
  const proposed = rowsOf(base["relations"]).map((row, index) => {
    const value = str(row, "value") ?? "";
    return {
      id: str(row, "id") ?? String(index),
      line: `${end(row, "aTitle", "aId")} — ${end(row, "bTitle", "bId")}${value === "" ? "" : `：${value}`}`,
    };
  });
  const mentions = typeof base["mentions"] === "number" && base["mentions"] > 0 ? base["mentions"] : 0;
  const face = { name: title === "" ? UNNAMED_CONCEPT : title, shown: conceptRemoveName(title, type), mentions };
  // 待处理、卡还在、接线层给得出现在那几张：照现在的书（见抬头）。别的照 base。
  const ties = item.status === "pending" && now !== undefined ? work.conceptRelations?.(id) : undefined;
  if (ties === undefined) return { ...face, relations: proposed };
  const relations = ties.map((tie) => {
    const relation = work.relation(tie);
    // 查不到那一张（接线层的关系卡表和连带那一格是同一份书，正常走不到）：base 里记过就照 base 写，不印 id。
    if (relation === undefined) return proposed.find((one) => one.id === tie) ?? { id: tie, line: conceptLabel(tie, work) };
    return {
      id: tie,
      line: `${conceptLabel(relation.aId, work)} — ${conceptLabel(relation.bId, work)}${relation.value === "" ? "" : `：${relation.value}`}`,
    };
  });
  const listed = new Set(proposed.map((one) => one.id));
  const same = listed.size === ties.length && ties.every((tie) => listed.has(tie));
  return same ? { ...face, relations } : { ...face, relations, proposedRelations: proposed.length };
}

/** 卡面上「连带删掉」那一句（`data-cascade-relations`）、「正文里还有」那一句（`data-mentions`）。0 张 / 0 处那一行不写。 */
export const CASCADE_RELATIONS = (count: number): string => `连带删掉 ${count} 张关系卡`;
export const MENTIONS_LEFT = (count: number): string => `正文里还有 ${count} 处出场（删卡不改正文）`;
/** 名单照现在的书算、和提议那一刻不是同一组时，「连带删掉 N 张关系卡」后面那一句（EXP-BATCH4 P6，`data-cascade-was`）。 */
export const CASCADE_WAS = (count: number): string => `（提议时是 ${count} 张，之后变过）`;

/* ==========================================================================
 * 设定卡的字段值（C2，作者 10-10）：`card.field_values`、带字段值的 `card.add`
 * ========================================================================== */

/**
 * 卡上一格字段在「前→后」那几行里的键：**和 live 那一头认的是同一个**（`variants/CardFieldValues.tsx` 的 `fieldLiveKey`：卡片、浮窗、
 * 列表行按这个键把「旧的划掉、新的绿」画到那一格上）。判定层不 import 那个组件（它带着 React），所以前缀在这里另写一份，两份由
 * `changeList.test.ts` 拿两个函数逐字比着钉住——哪边改了另一边没跟，那条红。
 *
 * 不拿字段 id 直接当键：`Fields` 的键和别的格（`cardType`、`title`、`description`……）同在一张表里，一个字段 id 碰巧叫 `title` 的话
 * 两格就撞成一格。
 */
export const CARD_FIELD_KEY_PREFIX = "field:";
export const cardFieldKey = (fieldId: string): string => `${CARD_FIELD_KEY_PREFIX}${fieldId}`;

/** 一格字段值的形状（后端 `_is_field_value` 同一句）：字（任意值 / 单选的选项 id）、`null`（单选没选）、字的数组（多选）。 */
const isFieldValue = (value: unknown): value is FieldValue =>
  value === null || typeof value === "string" || (Array.isArray(value) && value.every((one) => typeof one === "string"));

/**
 * payload / 采纳记录里那一份「字段 id → 值」：键不空、值都是一格字段值的形状、**至少一格**；不是这个形状回 `null`（同 `cardFieldsSide`：
 * 后端存不下的读成好的，采纳那一步才在服务端炸）。
 */
function fieldValuesSide(source: unknown): Record<string, FieldValue> | null {
  if (!isRecord(source)) return null;
  const out: Record<string, FieldValue> = {};
  for (const [fieldId, one] of Object.entries(source)) {
    if (fieldId === "" || !isFieldValue(one)) return null;
    out[fieldId] = one;
  }
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * 一个字段 id 在这一类的分类清单里是哪一格（字段 id 全局唯一，后端建字段时就拦着不许重）。查不到回 `undefined`。
 *
 * **不只查卡现在那个分类**：换过分类的卡，旧分类那几格的值留着（换回来还在）；采纳记录、目标找不到那一档要说的也可能是那几格，叫得出
 * 名字就叫名字。「这一格在不在卡现在的分类里」是另一问，见 `cardFieldDefs`。
 */
function fieldDefIn(categories: readonly CardCategory[] | undefined, cardKind: CardKind, fieldId: string): FieldDef | undefined {
  for (const category of categories ?? []) {
    if (category.kind !== cardKind) continue;
    const found = category.fields.find((field) => field.id === fieldId);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** 这张卡**现在的分类**里的字段表（`fieldsOfCategory`，卡片那一侧同一个）；卡查不到回 `undefined`。 */
function cardFieldDefs(cardKind: CardKind, id: string, work: WorkText): FieldDef[] | undefined {
  const type = cardKind === "concept" ? work.concept(id)?.type : work.relation(id)?.type;
  return type === undefined ? undefined : fieldsOfCategory(work.cardCategories ?? [], cardKind, type);
}

/**
 * 字段值那几行：一格一行，键 `cardFieldKey(字段 id)`，标签是字段名，值是给人看的字（`valueDisplay`：单选是选项文字、多选顿号连）。
 * 没填（空值）是 `null`——卡上那一格摆「（无）」，live 那一头当空串画（只画新的绿）。
 *
 * 字段查不到（分类设置里删掉了）：标签摆字段 id、值原样摆，**不编名字**（同 `renderRecordValue`「翻不出来就原样摆 id」）。
 * 先后就是 `keys` 的先后——调用方先按模板排好（`inTemplateOrder`）：卡片上那几格就是这个先后，两处读的是同一张卡。
 */
function fieldFaces(
  values: Readonly<Record<string, FieldValue>>,
  keys: readonly string[],
  defOf: (fieldId: string) => FieldDef | undefined,
): Fields {
  const faces: Fields = {};
  for (const fieldId of keys) {
    const value = values[fieldId] ?? null;
    const def = defOf(fieldId);
    const shown = def === undefined ? (Array.isArray(value) ? value.join("、") : value ?? "") : valueDisplay(def, value);
    faces[cardFieldKey(fieldId)] = { label: def?.name ?? fieldId, value: shown === "" ? null : shown };
  }
  return faces;
}

/** 这几个字段 id 按模板里的先后排（`fields` 是卡现在分类的字段表），不在模板里的保持原来的先后、排在最后。 */
function inTemplateOrder(fieldIds: readonly string[], fields: readonly FieldDef[]): string[] {
  const rank = new Map(fields.map((field, index) => [field.id, index]));
  return [...fieldIds].sort((a, b) => (rank.get(a) ?? fields.length) - (rank.get(b) ?? fields.length));
}

/**
 * `card.field_values` —— 从某一刻起改一张设定卡（概念卡或关系卡）的几格字段值（第 46 类，C2；`propose_card` 的 `set_fields`）。
 *
 * target `{kind, id}`，payload `{at（时间点 id；null = 最初那一份）, values: {字段 id: 值}}`（存 id；空值 = 从这一刻起清掉），
 * base `{exists, kind, id, at, values: {字段 id: 那一刻解析出来的值，没写过是 null}, own: {字段 id: 那一刻有没有自己的一行}}`。
 *
 * - **认哪张卡只看 `base`**（后端按 id 反查出来的真身），同 `card.description` / `card.fields`。
 * - **落不下去 → `missing`**（同 `plan.node.fields`「要改成的那个时间点不在了」那一档）：卡不在了；`at` 那个时间点不在时间轴上了；有一格
 *   **不在卡现在的分类里**（作者换了分类、或在分类设置里删了那一格——后端 `PUT field-values` 按卡现在的分类收值，当场 422）；要写的值
 *   不合那一格了（单选 / 多选的选项被删了）。
 * - **只比要改的那几格**（`at` 那一刻现在解析出来的值 vs `base.values`），同 `card.fields`：作者动过别的格不妨碍这一笔落下去；有一格那一刻
 *   已经变过 → `drifted`（「已经变过 · 那一格的名字」），照给采纳。比的是**解析出来的值**，不是那一刻自己那一行：作者在更早那一刻改了、
 *   这一刻是接着用的，作者在这一刻看到的同样变了。空值之间不分（没写过的 `null` 和写空的 `""` 是同一件事，`sameValue`）。
 *
 * 卡上一格一行，只摆真的会变的那几格（同 `recordFaces`）；那几格那一刻都已经是要写的值了，就全摆——一张空卡读不出它想改什么。
 */
function assessCardFieldValues(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "card.field_values";
  const cardKind = str(base, "kind");
  const cardId = str(base, "id");
  // `at` 可空（最初那一份）但键得在，不许拿 `str()` 读——理由写在 `optStr` 上。
  const at = optStr(payload, "at");
  const values = fieldValuesSide(payload["values"]);
  if ((cardKind !== "concept" && cardKind !== "relation") || cardId === null || cardId === "" || at === null || values === null) {
    return { outcome: "unrecognised", kind };
  }

  const defOf = (fieldId: string) => fieldDefIn(work.cardCategories, cardKind, fieldId);
  const fields = cardFieldDefs(cardKind, cardId, work);
  const ids = inTemplateOrder(Object.keys(values), fields ?? []);
  const now = work.cardFieldValuesAt?.(cardKind, cardId, at.value);
  const landed =
    exists(base) &&
    fields !== undefined &&
    now !== undefined &&
    (at.value === null || work.timePoint(at.value) !== undefined) &&
    ids.every((fieldId) => {
      const def = fields.find((field) => field.id === fieldId);
      return def !== undefined && valueProblem(def, values[fieldId]) === null;
    });
  if (!landed) return { outcome: "missing", detail: { of: "structural", after: fieldFaces(values, ids, defOf) } };

  const current: Record<string, FieldValue> = {};
  for (const fieldId of ids) current[fieldId] = now[fieldId] ?? null;
  const was = isRecord(base["values"]) ? base["values"] : {};
  const moved = ids.find((fieldId) => {
    const then = was[fieldId];
    return !sameValue(current[fieldId], isFieldValue(then) ? then : null);
  });
  const changing = ids.filter((fieldId) => !sameValue(current[fieldId], values[fieldId]));
  const shown = changing.length > 0 ? changing : ids;
  return recordOutcome(
    { of: "structural", before: fieldFaces(current, shown, defOf), after: fieldFaces(values, shown, defOf) },
    moved === undefined ? null : defOf(moved)?.name ?? moved,
    { to: "cardFieldValues", cardKind, id: cardId, at: at.value, values },
  );
}

/* ==========================================================================
 * 故事线的作用描述 / 节点模板、计划节点的字段值（C2 B 步，作者 10-10）：`story_line.settings`、`plan.node.fields` 的 `values`、
 * 带字段值的 `plan.node.add` / `relation.add`、带描述和模板的 `story_line.add`
 * ========================================================================== */

/** 一条线的作用描述 / 节点模板（`story_line.settings` 的 payload、采纳记录 `storyLineSettings` 两侧）。两样都可缺，缺的意思是「这一样不动」。 */
export type LineSettings = { description?: string; fields?: FieldDef[] };

/** 「改故事线的设置」卡上那几行的标签。线那一族的名字叫「线名」（`RECORD_FIELD_LABELS_BY_KIND`），这几行同样按线自己的说法叫。 */
const LINE_DESCRIPTION_LABEL = "作用描述";
const LINE_TEMPLATE_LABEL = "节点模板";
const LINE_TEMPLATE_FIELDS_LABEL = "字段";
/** 不是任何一个预设的那一份模板叫什么（作者能在线的设置里随便改，改完和预设再无关系）。 */
export const CUSTOM_TEMPLATE = "自定义模板";

/**
 * 一份字段表（带 id，C2）：同后端 `field_templates.normalize_template` 的规矩——字段 `{id, name, type, options}`，id 不空不重，名字空白折叠后
 * 不空不重，类型三选一，任意值没有选项，选项 `{id, label}` 不空不重。不是这个形状回 `null`（同 `fieldValuesSide`：后端存不下的读成好的，
 * 采纳那一步才在服务端炸）。空表是一份合法的模板（「去掉模板」）。
 *
 * **id 不查是不是 ULID**（后端查）：这一层只认形状，测试夹具里的字段 id 是读得懂的短名字。
 */
function templateSide(value: unknown): FieldDef[] | null {
  if (!Array.isArray(value)) return null;
  const fields: FieldDef[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const one of value) {
    if (!isRecord(one) || Object.keys(one).some((key) => !["id", "name", "type", "options"].includes(key))) return null;
    const { id, name, type, options } = one;
    if (!isString(id) || id === "" || ids.has(id)) return null;
    if (!isString(name) || fold(name) === "" || names.has(fold(name))) return null;
    if (type !== "text" && type !== "single" && type !== "multi") return null;
    const rawOptions = options === undefined ? [] : options;
    if (!Array.isArray(rawOptions) || (type === "text" && rawOptions.length > 0)) return null;
    const kept: FieldDef["options"] = [];
    const optionIds = new Set<string>();
    const labels = new Set<string>();
    for (const option of rawOptions) {
      if (!isRecord(option) || !isString(option.id) || option.id === "" || !isString(option.label)) return null;
      if (fold(option.label) === "" || optionIds.has(option.id) || labels.has(fold(option.label))) return null;
      optionIds.add(option.id);
      labels.add(fold(option.label));
      kept.push({ id: option.id, label: option.label });
    }
    ids.add(id);
    names.add(fold(name));
    fields.push({ id, name, type, options: kept });
  }
  return fields;
}

/** 一个字段抄一份（选项那一层也抄：记录里那一份不许和作品里那一份共用对象）。 */
function copyField(field: FieldDef): FieldDef {
  return { id: field.id, name: field.name, type: field.type, options: field.options.map((option) => ({ id: option.id, label: option.label })) };
}

/** 两份模板逐字段、逐选项一样（id、名字、类型、选项 id 和文字、先后）。 */
function sameTemplate(a: readonly FieldDef[], b: readonly FieldDef[]): boolean {
  return (
    a.length === b.length &&
    a.every((field, at) => {
      const other = b[at];
      return (
        field.id === other.id &&
        field.name === other.name &&
        field.type === other.type &&
        field.options.length === other.options.length &&
        field.options.every((option, index) => option.id === other.options[index].id && option.label === other.options[index].label)
      );
    })
  );
}

/**
 * 一份模板叫什么（卡上「节点模板」那一行、新线绿影上那一句）：空表回 `null`（没有模板）；和某个预设**逐字一样**（字段名、类型、选项文字、
 * 先后，不看 id——套用预设就是照预设铸一份新 id 的）就是那个预设的名字（「情绪折线」）；别的都是「自定义模板」。
 */
export function templateTitle(fields: readonly FieldDef[]): string | null {
  if (fields.length === 0) return null;
  const preset = FIELD_TEMPLATE_PRESETS.find(
    (one) =>
      one.fields.length === fields.length &&
      one.fields.every(
        (field, at) =>
          fields[at].name === field.name &&
          fields[at].type === field.type &&
          fields[at].options.length === field.options.length &&
          field.options.every((label, index) => fields[at].options[index].label === label),
      ),
  );
  return preset?.name ?? CUSTOM_TEMPLATE;
}

/**
 * 一份模板的字段一行写完：「方向（单选：↗ 上行、↘ 下行、→ 平）；期待卡（任意值）」。作者要看清这几格各能填什么（选项外的值落不下去），
 * 选项文字照抄。空表回 `null`。
 */
export function templateFieldsWords(fields: readonly FieldDef[]): string | null {
  if (fields.length === 0) return null;
  return fields
    .map((field) =>
      field.type === "text"
        ? `${field.name}（${FIELD_TYPE_WORDS.text}）`
        : `${field.name}（${FIELD_TYPE_WORDS[field.type]}：${field.options.map((option) => option.label).join("、")}）`,
    )
    .join("；");
}

/**
 * 一条线的设置在卡上的几行：给了哪一样摆哪一样——作用描述一行（空串是「没有」，`null`）；节点模板两行（叫什么、有哪几格）。键是
 * `description` / `template` / `templateFields`，live 那一头（线的抬头上那几行）按同一组键认。
 */
function lineSettingsFaces(settings: LineSettings): Fields {
  const faces: Fields = {};
  if (settings.description !== undefined) {
    faces.description = { label: LINE_DESCRIPTION_LABEL, value: settings.description === "" ? null : settings.description };
  }
  if (settings.fields !== undefined) {
    faces.template = { label: LINE_TEMPLATE_LABEL, value: templateTitle(settings.fields) };
    faces.templateFields = { label: LINE_TEMPLATE_FIELDS_LABEL, value: templateFieldsWords(settings.fields) };
  }
  return faces;
}

/** payload / 采纳记录一侧的那几样：键 ⊆ `{description, fields}`、描述是字、模板合 `templateSide`，至少一样；不是这个形状回 `null`。 */
function lineSettingsSide(source: unknown): LineSettings | null {
  if (!isRecord(source)) return null;
  const out: LineSettings = {};
  for (const [key, one] of Object.entries(source)) {
    if (key === "description" && typeof one === "string") {
      out.description = one;
      continue;
    }
    if (key !== "fields") return null;
    const fields = templateSide(one);
    if (fields === null) return null;
    out.fields = fields;
  }
  return Object.keys(out).length === 0 ? null : out;
}

/** 采纳记录的 `droppedValues`：节点 id → 不空的「字段 id → 值」。不是这个形状回 `null`；`{}` 是合法的（没清掉什么）。 */
function droppedValuesSide(value: unknown): Record<string, Record<string, FieldValue>> | null {
  if (!isRecord(value)) return null;
  const out: Record<string, Record<string, FieldValue>> = {};
  for (const [nodeId, cells] of Object.entries(value)) {
    const read = fieldValuesSide(cells);
    if (nodeId === "" || read === null) return null;
    out[nodeId] = read;
  }
  return out;
}

/** 一条线现在的节点模板（`StoryLineNow.fields`）；线查不到、没有模板都是空表。 */
function lineFieldsOf(lineId: string | null | undefined, work: WorkText): readonly FieldDef[] {
  if (lineId === null || lineId === undefined) return [];
  return work.storyLine(lineId)?.fields ?? [];
}

/** 一组节点值按模板校验：每一格都在模板里、值合那一格（`valueProblem`，后端 `normalize_value` 同一条规矩，选项外的值不放行）。 */
function nodeValuesLand(values: Readonly<Record<string, FieldValue>>, fields: readonly FieldDef[]): boolean {
  return Object.keys(values).every((fieldId) => {
    const def = fields.find((field) => field.id === fieldId);
    return def !== undefined && valueProblem(def, values[fieldId]) === null;
  });
}

/** 字段值那几行（同设定卡那几格，`fieldFaces`，键 `field:<字段 id>`），按这一份模板排先后、翻名字和选项文字。 */
function templateFaces(values: Readonly<Record<string, FieldValue>>, fields: readonly FieldDef[]): Fields {
  const ids = inTemplateOrder(Object.keys(values), fields);
  return fieldFaces(values, ids, (fieldId) => fields.find((field) => field.id === fieldId));
}

/** 判定交出去之前，在「改完之后」那一侧接上几行（新添节点、新建关系带的字段值）。别的档、别的族原样。 */
function withAfterFaces(verdict: ChangeVerdict, faces: Fields): ChangeVerdict {
  if (Object.keys(faces).length === 0) return verdict;
  if ((verdict.outcome === "ready" || verdict.outcome === "drifted") && verdict.detail.of === "structural") {
    return { ...verdict, detail: { ...verdict.detail, after: { ...verdict.detail.after, ...faces } } };
  }
  if (verdict.outcome === "missing" && verdict.detail.of === "structural") {
    return { ...verdict, detail: { ...verdict.detail, after: { ...verdict.detail.after, ...faces } } };
  }
  return verdict;
}

/**
 * 字段表从 `oldFields` 换成 `newFields`，这几个节点上**会被清掉 / 被改掉**的那几格原来的值：`{节点 id: {字段 id: 原来的值}}`（删掉的字段
 * 那一格、删掉的选项那一格——多选去掉一项也算这一格变了，记原来那一整格）。没有就是 `{}`。规矩就是 `droppedNodeValues`（同后端
 * `field_templates.dropped`），这里只是前后一比。
 *
 * 采纳「改故事线的设置」时拿它记采纳记录的 `droppedValues`、决定带不带 `dropValues`（`VariantAWrite`）——两处问的是同一件事，只有这一份。
 */
export function nodeValuesDropped(
  nodes: readonly { id: string; fieldValues?: Readonly<Record<string, FieldValue>> }[],
  oldFields: readonly FieldDef[],
  newFields: readonly FieldDef[],
): Record<string, Record<string, FieldValue>> {
  const out: Record<string, Record<string, FieldValue>> = {};
  for (const node of nodes) {
    const values = { ...(node.fieldValues ?? {}) };
    const kept = droppedNodeValues(values, oldFields, newFields);
    const cells: Record<string, FieldValue> = {};
    for (const [fieldId, value] of Object.entries(values)) {
      if (!Object.prototype.hasOwnProperty.call(kept, fieldId) || !sameValue(kept[fieldId], value)) {
        cells[fieldId] = Array.isArray(value) ? [...value] : value;
      }
    }
    if (Object.keys(cells).length > 0) out[node.id] = cells;
  }
  return out;
}

/** 提议那一刻算好的「换模板会清掉几处」（`base.impact`，后端 `field_templates.values_impact`）。 */
type LineValuesImpact = {
  nodes: number;
  fields: { name: string; nodes: number }[];
  options: { fieldName: string; label: string; nodes: number }[];
};

function impactOf(value: unknown): LineValuesImpact | null {
  if (!isRecord(value) || typeof value.nodes !== "number") return null;
  const count = (one: Record<string, unknown>) => (typeof one.nodes === "number" ? one.nodes : 0);
  const fields = (Array.isArray(value.fields) ? value.fields : []).filter(isRecord).map((one) => ({
    name: str(one, "name") ?? "",
    nodes: count(one),
  }));
  const options = (Array.isArray(value.options) ? value.options : []).filter(isRecord).map((one) => ({
    fieldName: str(one, "fieldName") ?? "",
    label: str(one, "label") ?? "",
    nodes: count(one),
  }));
  return { nodes: value.nodes, fields, options };
}

/** 「采纳后会清掉 N 个节点上的值：「方向」3 个节点、「作用」的选项「爽点」1 个节点」——同后端 `impact_words` 的拼法。 */
export const LINE_TEMPLATE_DROPS = (impact: LineValuesImpact): string => {
  const parts = [
    ...impact.fields.map((one) => `「${one.name}」${one.nodes} 个节点`),
    ...impact.options.map((one) => `「${one.fieldName}」的选项「${one.label}」${one.nodes} 个节点`),
  ];
  return `会清掉 ${impact.nodes} 个节点上的值${parts.length === 0 ? "" : `：${parts.join("、")}`}`;
};

/**
 * 那一句挂在「改完之后」那一侧的最后一行（`采纳后`），只有换模板、真的会清掉值的时候才有。`value` 是按现在的书现算的那一份（`dropImpactOf`），
 * ~~提议那一刻的 `base.impact`~~（EXP-BATCH4 P2）。
 */
function impactFaces(value: unknown): Fields {
  const impact = impactOf(value);
  if (impact === null || impact.nodes <= 0) return {};
  return { impact: { label: "采纳后", value: LINE_TEMPLATE_DROPS(impact) } };
}

/**
 * 「采纳后 会清掉 …」那一句照哪一份数说（EXP-BATCH4 P2，合同 `settingsImpact`）：按现在的书现算的那一份（`WorkText.settingsDropImpact`，接线层问
 * `POST …/fields-impact`）；接线层没给这一格（早先写下的夹具）才照提议那一刻的 `base.impact`。
 */
function dropImpactOf(
  work: WorkText,
  kind: "card_category.settings" | "story_line.settings",
  id: string,
  fields: readonly FieldDef[],
  base: Record<string, unknown>,
): unknown {
  return work.settingsDropImpact === undefined ? base["impact"] : work.settingsDropImpact(kind, id, fields);
}

/**
 * `story_line.settings` —— 改一条故事线的作用描述 / 节点模板（第 47 类，C2 B 步；`propose_story_line` 的 `set_description` /
 * `set_template`）。
 *
 * target `{id}`，payload `{description?, fields?}`（一条只改其中一样；`fields` 是铸好 id 的整份字段表），base
 * `{exists, title, description, fields, impact?}`（`impact` 是换模板会清掉几个节点上的值，提议那一刻算的）。
 *
 * - **落不下去 → `missing`**：线不在了、提议那一刻就不在；新模板里有一格和现在模板里同 id 却换了类型（后端 422，作者那一侧也不许改类型）。
 * - **只比要改的那一样**（现值 vs `base` 里那一样）→ `drifted`（「已经变过 · 作用描述 / 节点模板」），照给采纳，同 `card.fields`。
 * - 卡上：作用描述旧 → 新；节点模板「旧模板名 → 新模板名」、字段那一行旧 → 新（只摆真的会变的那几行）；换模板会清掉值时最后一行
 *   「采纳后 会清掉 N 个节点上的值：……」——按现在的书现算（`WorkText.settingsDropImpact`，EXP-BATCH4 P2）。~~作者点采纳就是确认，接线层据此带
 *   `dropValues`~~：那一句曾是提议那一刻的数，作者之后填的值谁都没问就清掉了；采纳时后端 409 会清掉值，接线层照回包问作者。
 */
function assessStoryLineSettings(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "story_line.settings";
  const id = str(target, "id");
  const settings = lineSettingsSide(payload);
  if (id === null || id === "" || settings === null) return { outcome: "unrecognised", kind };

  const after = lineSettingsFaces(settings);
  const impact = settings.fields === undefined ? {} : impactFaces(dropImpactOf(work, kind, id, settings.fields, base));
  const line = work.storyLine(id);
  const current = { description: line?.description ?? "", fields: line?.fields ?? [] };
  const retyped = (settings.fields ?? []).some((field) =>
    current.fields.some((one) => one.id === field.id && one.type !== field.type),
  );
  if (!exists(base) || line === undefined || retyped) {
    return { outcome: "missing", detail: { of: "structural", after: { ...after, ...impact } } };
  }

  const now: LineSettings = {};
  if (settings.description !== undefined) now.description = current.description;
  if (settings.fields !== undefined) now.fields = [...current.fields];
  const before = lineSettingsFaces(now);
  // 只摆真的会变的那几行；那几样现在都已经是要写的样子了就全摆（同 `card.field_values`：一张空卡读不出它想改什么）。
  const changing = Object.keys(after).filter((key) => before[key]?.value !== after[key].value);
  const keys = changing.length > 0 ? changing : Object.keys(after);
  const pickFrom = (faces: Fields): Fields => Object.fromEntries(keys.map((key) => [key, faces[key]]));

  const drift =
    settings.description !== undefined && current.description !== (str(base, "description") ?? "")
      ? LINE_DESCRIPTION_LABEL
      : settings.fields !== undefined && !sameTemplate(current.fields, templateSide(base["fields"]) ?? [])
        ? LINE_TEMPLATE_LABEL
        : null;
  return recordOutcome(
    { of: "structural", before: pickFrom(before), after: { ...pickFrom(after), ...impact } },
    drift,
    { to: "storyLineSettings", id, ...settings },
  );
}

/**
 * `writing.rule.add` —— 把一条规矩记进写作守则（`design.md §5`，C1）。
 *
 * payload `{ruleId（后端铸好的）, text（**未折空白的原文**）}`，base `{exists:false, ruleId}`。
 * 卡上摆 `payload.text`、写入口发 `payload.text`；target 里那份是折过的，给分组用，不上屏。
 *
 * **判定一律是 `ready`（形状对的话），这是照现有「新增」几类的口径，不是漏了**：
 * `time.point.add` / `plan.node.add` / `relation.add` 三支都只查**落点在不在**（上级、
 * 前一个兄弟、两端的卡），一支都不查「这一条是不是已经在了」。守则**没有落点可查**
 * ——它不挂在任何东西底下，全书一份平列——所以这一族这一类只剩形状一道。
 *
 * 「id 已经在守则里」（采纳过又被重放）那一种，故意不在这里拦：
 *
 * - 后端那一头有真的闸：同一个 id 第二次 `POST /writing-rules` 回 409 `rule_exists`
 *   （`writing_rules.py` 的 `create_writing_rule`）。判定这一层再拦一道是第二份判定，
 *   两份判定会各自漂。
 * - 而且拦了要说的那句话是错的：`missing` 在卡上写的是「目标已经找不到」，可这一条的
 *   目标从来不是「那条已有的守则」——它要新添一条。把「已经添过了」说成「找不到」，
 *   作者看到的是一句解释不了他屏幕的话。
 */
function assessWritingRuleAdd(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
  itemId: string,
): ChangeVerdict {
  const kind = "writing.rule.add";
  const ruleId = str(payload, "ruleId");
  const text = str(payload, "text");
  // 适用范围（作者 10-21 使用意见第 8 条）：不带是全部（加这一格之前的提议都不带）；带了就得是库里存的那种样子，不是就认不出。
  const scope = payload.scope === undefined ? [] : isScopeList(payload.scope) ? [...payload.scope] : null;
  // 空正文不是一条守则——后端提议那一刻就拒了，写入口也 422（`_text`）。
  if (ruleId === null || ruleId === "" || text === null || text.trim() === "" || scope === null) {
    return { outcome: "unrecognised", kind };
  }

  // 「前」那一侧空着（`{}`）：这是一条**新添**，没有旧值可摆。`recordFaces` 认得这一点
  // （`isNewRecord`），前一侧一行都不摆——和新增那几类在屏幕上是同一种样子。范围只在有的时候摆一行（全部的卡和从前一样）。
  return recordVerdict(kind, {}, scope.length === 0 ? { text } : { text, scope }, work, null, {
    to: "writingRuleAdd",
    ruleId,
    text,
    scope,
    sourceItemId: itemId,
  });
}

/**
 * 可空的那几格（`volumeId` / `afterId`）：**`null` 是真值**（卷外那一组 / 排在这一组的
 * 最前），不是「没给」。键缺了、或者既不是字符串也不是 `null`，才叫形状不对。
 *
 * **所以这几格不许拿 `str()` 去读**：那一个把「是 `null`」和「压根没这个键」一起答成
 * `null`，于是一条 payload 里根本没有 `volumeId` 的畸形提议会被当成「卷外那一组」照常
 * 采纳下去——安静地落到另一组里。
 */
function optStr(
  source: Record<string, unknown>,
  key: string,
): { value: string | null } | null {
  const one = source[key];
  if (one === null) return { value: null };
  return typeof one === "string" ? { value: one } : null;
}

/**
 * `chapter.add` —— 新添一章（`design.md §6.1.1` 第 3 类）。
 *
 * payload `{chapterId（后端铸好的）, volumeId（`null` = 卷外那一组）, afterId（`null` =
 * 这一组的最前）, title（已过 `normalize_chapter_title`）, text, outline}`，base `{}`。
 *
 * 判（第 3 类 ⑥）：卷不在 → `missing`；`afterId` 非空而**不在这一卷那一组里**（包括它在
 * 别的卷里）→ `missing`。
 *
 * **「这一组」严格按 `volumeId` 分**，和 `model.ts` 的 `chapterSiblings`、后端那条
 * `volume_id IS ?` 同一口径。拿「这一章在不在」去代替那一问，一条落点在别卷的提议会判成
 * `ready`，而采纳那一刻槽号是按**本卷**算的——新章于是落到本卷的另一个位置上，不报错。
 *
 * **「`chapterId` 已经在了」故意不在这里拦**，虽然 `design.md` 第 3 类 ⑥ 把它列了出来：
 * 拦了要说的那句话是错的。`missing` 在卡上写的是「目标已经找不到」，而这一条的目标从来
 * 不是「那一章」——它要新添一章。把「已经添过了」说成「找不到」，作者看到的是一句解释不了
 * 他屏幕的话。真的闸在后端（同一个 id 第二次 `POST /chapters` 回 409），判定这一层再拦
 * 一道是第二份判定，两份会各自漂。口径与 `assessWritingRuleAdd` 那一段一字不差。
 */
function assessChapterAdd(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "chapter.add";
  const chapterId = str(payload, "chapterId");
  const title = str(payload, "title");
  const text = str(payload, "text");
  const outline = str(payload, "outline");
  const volume = optStr(payload, "volumeId");
  const after = optStr(payload, "afterId");
  /*
   * 空标题不是一次新添——后端提议那一刻就拒了（`InvalidTarget`「章标题无效」），采纳记录
   * 那一头 `_validate_application` 也单查一道 `title.strip()`。走到这里说明形状不对。
   *
   * 正文与章纲**可以是空串**（一章刚建出来本来就是空的），但那两个键得在：缺了说明这不是
   * 一条这一类的 payload。
   */
  if (
    chapterId === null ||
    chapterId === "" ||
    title === null ||
    title.trim() === "" ||
    text === null ||
    outline === null ||
    volume === null ||
    after === null
  ) {
    return { outcome: "unrecognised", kind };
  }

  // 摆出来的四行，顺序就是屏幕上的顺序：名字、正文、章纲、排在谁后面（§2 表第 3 行）。
  // 「所在卷」不在这里——它是卡上那一行标题的后半截（见 `chapterAddSubject`）。
  const fields = { title, text, outline, afterId: after.value };
  if (volume.value !== null && work.volume(volume.value) === undefined) {
    return recordMissing(kind, fields, work);
  }
  if (after.value !== null) {
    const landing = work.chapter(after.value);
    // 「在不在这一卷那一组」＝ 那一章在，**而且**它的卷就是这一条要落进去的卷。
    if (landing === undefined || landing.volumeId !== volume.value) {
      return recordMissing(kind, fields, work);
    }
  }

  // 「前」那一侧空着（`{}`）：这是一条新添，没有旧值可摆，同 `assessWritingRuleAdd`。
  return recordVerdict(kind, {}, fields, work, null, {
    to: "chapterAdd",
    chapterId,
    volumeId: volume.value,
    afterId: after.value,
    title,
    text,
    outline,
  });
}

/**
 * 新添一章卡上那一行标题的对象名：**这一章要落进哪一卷**（§2 表第 3 行「新添一章 ·〈卷〉」）。
 *
 * 卷外那一组写 `UNVOLUMED`（「卷外」），理由写在那个常量头上。卷已经删了就**原样摆 id**
 * ——`base` 是 `{}`，没有卷名可退回；`null` 在这一层的意思是「这一类没有对象名」，拿它当
 * 「查不到」用，屏幕上那两件事就分不开了（同 `renderRecordValue`）。
 */
function chapterAddSubject(
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const volume = optStr(payload, "volumeId");
  if (volume === null) return null;
  if (volume.value === null) return UNVOLUMED;
  return work.volume(volume.value)?.title ?? volume.value;
}

/**
 * `material.add` —— 新添一份参考资料（`design.md` E3，§2 表第 14 行）。
 *
 * payload `{materialId（后端铸好的）, title, body, useWhen, afterId（`null` = 排在最前）}`，
 * base `{exists: false, materialId}`。
 *
 * 判：`afterId` 非空而查不到那张卡 → `missing`。**参考资料全书一组**，没有「在不在同一组」
 * 这一问——和上面 `chapter.add` 要多查一道卷，差别正在这里。
 *
 * 「`materialId` 已经在了」同样不在这里拦，理由与 `assessChapterAdd` 那一段一字不差。
 */
function assessMaterialAdd(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "material.add";
  const materialId = str(payload, "materialId");
  const title = str(payload, "title");
  const body = str(payload, "body");
  const useWhen = str(payload, "useWhen");
  const after = optStr(payload, "afterId");
  // 空标题不是一份参考资料：后端提议那一刻就拒了（`InvalidTarget`「参考资料标题不能为空」），
  // `_validate_application` 对这一类也单查一道 `title.strip()`。正文与使用提示可以是空串。
  if (
    materialId === null ||
    materialId === "" ||
    title === null ||
    title.trim() === "" ||
    body === null ||
    useWhen === null ||
    after === null
  ) {
    return { outcome: "unrecognised", kind };
  }

  // 四行的顺序就是屏幕上的：标题、正文、使用提示、排在谁后面（§2 表第 14 行）。
  const fields = { title, body, useWhen, afterId: after.value };
  if (after.value !== null && work.material(after.value) === undefined) {
    return recordMissing(kind, fields, work);
  }

  return recordVerdict(kind, {}, fields, work, null, {
    to: "materialAdd",
    materialId,
    afterId: after.value,
    title,
    body,
    useWhen,
  });
}

/**
 * 「参考资料新增」那张卡上那一行标题的对象名：**payload 里的那个标题**。
 *
 * 不查 `work.material`：这张卡还不存在，查不到「现名」——和改参考资料那一条（`subject` 取现名）
 * 正好相反，因为那一条动的是一张已经在书里的卡。
 */
function materialAddSubject(
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  _work: WorkText,
): string | null {
  const title = str(payload, "title");
  return title === null || title.trim() === "" ? null : title;
}

/* ==========================================================================
 * 笔记、笔记文件夹那 8 类（G 单，作者 10-15「建议做的全做」）
 *
 * 后端 `propose_note` 记下的形状（`backend/agent_tools.py`，同一份设计）：
 *
 * | kind | payload | base |
 * |---|---|---|
 * | `note.add` | `{noteId, body, folderId}` | `{exists: false, noteId}` |
 * | `note.edit` | `{noteId, before: {body}, after: {body}}` | `{noteId, before: {body}}` |
 * | `note.move` | `{noteId, folderId}` | `{exists, noteId, folderId}` |
 * | `note.remove` | `{}` | `{exists, noteId, body, folderId, createdAt, updatedAt}` |
 * | `note.folder.add` | `{folderId, title, parentId}` | `{exists: false, folderId}` |
 * | `note.folder.rename` | `{folderId, before: {title}, after: {title}}` | `{folderId, before: {title}}` |
 * | `note.folder.move` | `{folderId, parentId}` | `{exists, folderId, parentId}` |
 * | `note.folder.remove` | `{}` | `{exists, folderId, title, parentId}` |
 *
 * 判的规矩照同族：东西不在了 → `missing`；作者在提议之后动过要改的那一格 → `drifted`（照样能采纳，卡上说一句）；改正文画逐字对照
 * （同改描述），别的一格一行。文件夹写名字，查不到不印 id（`noteFolderName`）。
 * ========================================================================== */

/** `folderId` / `parentId` 那一格：`null` 是最外层，字符串是一个文件夹；别的形状读不懂。 */
function folderRef(source: Record<string, unknown>, key: string): { value: string | null } | null {
  return optStr(source, key);
}

/** 目标文件夹在不在：最外层（`null`）永远在。 */
function folderThere(work: WorkText, folderId: string | null): boolean {
  return folderId === null || work.noteFolder?.(folderId) !== undefined;
}

function assessNoteAdd(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "note.add";
  const noteId = str(payload, "noteId");
  const body = str(payload, "body");
  const folder = folderRef(payload, "folderId");
  // 空正文不是一条笔记：后端提议那一刻就拒了；走到这里说明形状不对。
  if (noteId === null || noteId === "" || body === null || body.trim() === "" || folder === null) {
    return { outcome: "unrecognised", kind };
  }
  const fields = { body, folderId: folder.value };
  if (!folderThere(work, folder.value)) return recordMissing(kind, fields, work);
  return recordVerdict(kind, {}, fields, work, null, { to: "noteAdd", noteId, folderId: folder.value, body });
}

/**
 * 改一条笔记的正文：整段换。画法同改描述——逐字 / 对照（`TextChange`），不是「旧正文 → 新正文」两大段并排。漂移比的是 `base.before.body`
 * （提议那一刻的正文），不是 `payload.before`：判定该问的是「我提的时候它是什么样」。
 */
function assessNoteEdit(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "note.edit";
  const noteId = str(payload, "noteId");
  const after = isRecord(payload["after"]) ? str(payload["after"], "body") : null;
  if (noteId === null || noteId === "" || after === null || after.trim() === "") return { outcome: "unrecognised", kind };
  const was = isRecord(base["before"]) ? str(base["before"], "body") : null;
  const now = work.note?.(noteId);
  if (was === null || now === undefined) return textMissing(after);
  const detail = textDetail(now.body, after);
  const apply: ChangeApply = { to: "noteEdit", noteId, body: after };
  if (now.body !== was) return { outcome: "drifted", detail, changedField: recordLabelOf(kind, "body"), apply };
  return { outcome: "ready", detail, apply };
}

function assessNoteMove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "note.move";
  const noteId = str(payload, "noteId");
  const to = folderRef(payload, "folderId");
  if (noteId === null || noteId === "" || to === null) return { outcome: "unrecognised", kind };
  const now = work.note?.(noteId);
  if (now === undefined || !folderThere(work, to.value)) return recordMissing(kind, { folderId: to.value }, work);
  const was = folderRef(base, "folderId");
  const moved = was !== null && was.value !== now.folderId ? recordLabelOf(kind, "folderId") : null;
  return recordVerdict(kind, { folderId: now.folderId }, { folderId: to.value }, work, moved, {
    to: "noteMove",
    noteId,
    folderId: to.value,
  });
}

/** 删一条笔记：卡上「笔记 〈标题〉 → 删除」。作者在提议之后又改过它的正文：照样能删，卡上说一句（删的是改过的那一版）。 */
function assessNoteRemove(
  target: Record<string, unknown>,
  _payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "note.remove";
  const noteId = str(target, "noteId");
  if (noteId === null || noteId === "") return { outcome: "unrecognised", kind };
  const label = recordLabelOf(kind, "noteId");
  const after: Fields = { noteId: { label, value: REMOVED } };
  const now = work.note?.(noteId);
  if (now === undefined) return { outcome: "missing", detail: { of: "structural", after } };
  const detail: StructuralDetail = { of: "structural", before: { noteId: { label, value: noteTitle(now.body) } }, after };
  const was = str(base, "body");
  return recordOutcome(detail, was !== null && was !== now.body ? recordLabelOf(kind, "body") : null, { to: "noteRemove", noteId });
}

function assessNoteFolderAdd(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "note.folder.add";
  const folderId = str(payload, "folderId");
  const title = str(payload, "title");
  const parent = folderRef(payload, "parentId");
  if (folderId === null || folderId === "" || title === null || title.trim() === "" || parent === null) {
    return { outcome: "unrecognised", kind };
  }
  const fields = { title, parentId: parent.value };
  if (!folderThere(work, parent.value)) return recordMissing(kind, fields, work);
  return recordVerdict(kind, {}, fields, work, null, { to: "noteFolderAdd", folderId, title, parentId: parent.value });
}

function assessNoteFolderRename(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "note.folder.rename";
  const folderId = str(payload, "folderId");
  const after = isRecord(payload["after"]) ? str(payload["after"], "title") : null;
  if (folderId === null || folderId === "" || after === null || after.trim() === "") return { outcome: "unrecognised", kind };
  const now = work.noteFolder?.(folderId);
  if (now === undefined) return recordMissing(kind, { title: after }, work);
  const was = isRecord(base["before"]) ? str(base["before"], "title") : null;
  const moved = was !== null && was !== now.title ? recordLabelOf(kind, "title") : null;
  return recordVerdict(kind, { title: now.title }, { title: after }, work, moved, { to: "noteFolderRename", folderId, title: after });
}

function assessNoteFolderMove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "note.folder.move";
  const folderId = str(payload, "folderId");
  const to = folderRef(payload, "parentId");
  if (folderId === null || folderId === "" || to === null) return { outcome: "unrecognised", kind };
  const now = work.noteFolder?.(folderId);
  if (now === undefined || !folderThere(work, to.value)) return recordMissing(kind, { parentId: to.value }, work);
  const was = folderRef(base, "parentId");
  const moved = was !== null && was.value !== now.parentId ? recordLabelOf(kind, "parentId") : null;
  return recordVerdict(kind, { parentId: now.parentId }, { parentId: to.value }, work, moved, {
    to: "noteFolderMove",
    folderId,
    parentId: to.value,
  });
}

/** 「1 条笔记、2 个子文件夹」：哪一样是 0 就不说那一样。 */
const folderHolds = (notes: number, folders: number): string =>
  [notes > 0 ? `${notes} 条笔记` : "", folders > 0 ? `${folders} 个子文件夹` : ""].filter(Boolean).join("、");

export const NOTE_FOLDER_NOT_EMPTY = (notes: number, folders: number): string =>
  `这个文件夹里现在有 ${folderHolds(notes, folders)}，只能删空文件夹；先把里面的挪走或删掉，再来采纳`;

/** 删一个文件夹：只对空文件夹开放（CONTROL 定，同删线只对空线开放）。作者在提议之后往里放了东西：不给采纳，说清里面有什么（同 `assessOwnerRemove`）。 */
function assessNoteFolderRemove(
  target: Record<string, unknown>,
  _payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "note.folder.remove";
  const folderId = str(target, "folderId");
  if (folderId === null || folderId === "") return { outcome: "unrecognised", kind };
  const label = recordLabelOf(kind, "folderId");
  const after: Fields = { folderId: { label, value: REMOVED } };
  const now = work.noteFolder?.(folderId);
  if (now === undefined) return { outcome: "missing", detail: { of: "structural", after } };
  const name = now.title === "" ? (str(base, "title") ?? "未命名文件夹") : now.title;
  const detail: StructuralDetail = { of: "structural", before: { folderId: { label, value: name } }, after };
  if (now.notes > 0 || now.folders > 0) {
    return { outcome: "drifted", detail, changedField: null, apply: null, why: NOTE_FOLDER_NOT_EMPTY(now.notes, now.folders) };
  }
  return recordOutcome(detail, null, { to: "noteFolderRemove", folderId });
}

/** 笔记那 4 类卡上那一行标题的对象名：笔记现在的标题（正文第一行）；新建的、查不到的照提议 / 提议那一刻记下的正文。 */
function noteSubject(target: Record<string, unknown>, payload: Record<string, unknown>, base: Record<string, unknown>, work: WorkText): string | null {
  const id = str(target, "noteId") ?? str(payload, "noteId");
  const now = id === null ? undefined : work.note?.(id);
  if (now !== undefined) return noteTitle(now.body);
  const body = str(payload, "body") ?? str(base, "body");
  return body === null ? null : noteTitle(body);
}

/** 文件夹那 4 类卡上那一行标题的对象名：文件夹现在的名字；新建的、查不到的照提议 / 提议那一刻记下的名字。 */
function noteFolderSubject(target: Record<string, unknown>, payload: Record<string, unknown>, base: Record<string, unknown>, work: WorkText): string | null {
  const id = str(target, "folderId") ?? str(payload, "folderId");
  const now = id === null ? undefined : work.noteFolder?.(id);
  if (now !== undefined) return now.title === "" ? "未命名文件夹" : now.title;
  const named = str(payload, "title") ?? str(base, "title") ?? (isRecord(base["before"]) ? str(base["before"], "title") : null);
  return named === null || named.trim() === "" ? null : named;
}

/**
 * `card.add` —— 新建一张设定卡（第 16 类；作者 2026-09-20：「AI 为什么现在不能新建设定卡？？？
 * 那肯定要新建设定卡啊。」）。
 *
 * target `{kind: "concept", id}`，base `{}`，payload **snake_case**
 * `{id（后端铸好的）, title, type, description, exists_from, exists_until}`
 * ——这一族只有它是 snake_case，为什么、以及为什么读错就整条判成「我暂时不认识」，
 * 写在 `ChangeApply` 的 `cardAdd` 那一支抬头。
 *
 * **卡片种类读 `target.kind`，不读 `base`**，和 `assessCardDescription` / `assessCardExistence`
 * 那两条正好相反：它们读 `base.kind`，因为那是后端按 id **反查**出来的真身，比 AI 自报的
 * `target.kind` 可信。这一条没有真身可反查——卡还不存在，`base` 就是 `{}`。所以只剩
 * `target`，而这一层**只认 `"concept"`**：`propose_card` 建的只有概念卡，后端
 * `_validate_application` 对这一类也单查一道。不写死成常量，是为了让一条 `target.kind`
 * 是 `relation` 的畸形提议判成「我暂时不认识」，而不是被悄悄当成概念卡建下去。
 *
 * 判：在场区间的哪一头指名道姓地指着一条**已经不在的时刻** → `missing`（同
 * `assessCardExistence`：这一头无处可落）。`null` 是「这一头不设限」，是真值，永远成立。
 *
 * **「`id` 已经在了」故意不在这里拦**，口径与 `assessChapterAdd` / `assessMaterialAdd`
 * 那两段一字不差：拦了要说的那句话（「目标已经找不到」）是错的，真的闸在后端。
 */
function assessCardAdd(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "card.add";
  const cardKind = str(target, "kind");
  const cardId = str(payload, "id");
  const title = str(payload, "title");
  const cardType = str(payload, "type");
  const description = str(payload, "description");
  const from = optStr(payload, "exists_from");
  const until = optStr(payload, "exists_until");
  /*
   * 空标题、空分类都不是一张卡：后端提议那一刻就拒了（`propose_card_tool` 的
   * `InvalidTarget`「新建设定卡必须提供 title / card_type」），采纳记录那一头
   * `_validate_application` 也各单查一道 `strip()`。走到这里说明形状不对。
   *
   * **描述可以是空串**（一张卡刚建出来本来就是空的，`POST /concepts` 的 `description`
   * 缺省就是 `""`），但那个键得在：缺了说明这不是一条这一类的 payload。在场区间那两头
   * 同理，走 `optStr`——`null` 是真值（不设限），不许拿 `str()` 去读，理由写在 `optStr` 上。
   */
  if (
    cardKind !== "concept" ||
    cardId === null ||
    cardId === "" ||
    title === null ||
    title.trim() === "" ||
    // 分类可以空着（作者 10-06 第 4 条：空串 = 未分类）；只有空白不是空着，是形状不对。~~`cardType.trim() === ""` 一律不认~~。
    cardType === null ||
    (cardType !== "" && cardType.trim() === "") ||
    description === null ||
    from === null ||
    until === null
  ) {
    return { outcome: "unrecognised", kind };
  }

  /*
   * 摆出来的五行，顺序就是**真卡片上从上往下的顺序**：类型（那颗胶囊）、标题、登场时间、
   * 退场时间、描述（`VariantA.tsx` 的 `ConceptCard` 与 `TensedEditor` 那几个 `aria-label`）。
   * 不按判定层交出来的顺序摆——作者在两处读的是同一张卡，顺序换了他得重新找一遍。
   *
   * **`afterId` 不在这里**：设定卡没有作者可见的顺序，理由写在 `ChangeApply` 那一支抬头。
   */
  const fields = {
    cardType,
    title,
    existsFrom: from.value,
    existsUntil: until.value,
    description,
  };
  /*
   * 字段值（C2）：payload 里**可以没有** `values` 这一格（不带字段的新卡，和从前一模一样）；有就得是「字段 id → 值」、至少一格，形状
   * 不对是整条认不出（同上面那几格）。卡上照模板先后在描述后面一格一行（同卡片上那几格摆在正文底下）。
   *
   * 要写的那几格得都在**它要落进的那个分类**里、值也合那一格——`POST /concepts` 按分类校验字段值，对不上整张卡建不出来（422）。提议
   * 之后作者在分类设置里删了那一格、删了那个选项，就是落不下去（`missing`），同在场区间那一头指着一条已经不在的时刻。
   */
  const hasValues = Object.prototype.hasOwnProperty.call(payload, "values");
  const values = hasValues ? fieldValuesSide(payload["values"]) : {};
  if (values === null) return { outcome: "unrecognised", kind };
  const template = fieldsOfCategory(work.cardCategories ?? [], "concept", cardType);
  const valueIds = inTemplateOrder(Object.keys(values), template);
  const valueFaces = fieldFaces(values, valueIds, (fieldId) => fieldDefIn(work.cardCategories, "concept", fieldId));
  const valuesLand = valueIds.every((fieldId) => {
    const def = template.find((field) => field.id === fieldId);
    return def !== undefined && valueProblem(def, values[fieldId]) === null;
  });
  if (!endpointExists(from.value, work) || !endpointExists(until.value, work) || !valuesLand) {
    return { outcome: "missing", detail: { of: "structural", after: { ...recordFaces(kind, {}, fields, work).after, ...valueFaces } } };
  }

  // 「前」那一侧空着（`{}`）：这是一条新建，没有旧值可摆，同 `assessChapterAdd`。
  const faces = recordFaces(kind, {}, fields, work);
  return recordOutcome({ ...faces, after: { ...faces.after, ...valueFaces } }, null, {
    to: "cardAdd",
    cardKind,
    cardId,
    cardType,
    title,
    description,
    existsFrom: from.value,
    existsUntil: until.value,
    // 恒 `null`，理由写在 `ChangeApply` 那一支抬头：这一类的 payload 里根本没有这一格。
    afterId: null,
    // 原样往下递（不滤空值：滤不滤由建卡那一笔定，`insertConcept` 不存空值，同后端）；没有这一格就不带。
    ...(hasValues ? { values } : {}),
  });
}

/**
 * 新设定卡卡上那一行标题的对象名：**payload 里的那个标题**。
 *
 * 不查作品里的卡——这张卡还不存在，查不到「现名」。同 `materialAddSubject`，
 * 和改设定卡描述那一条（按 id 反查现名）正好相反。
 */
function cardAddSubject(
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  _work: WorkText,
): string | null {
  const title = str(payload, "title");
  return title === null || title.trim() === "" ? null : title;
}

/**
 * 一个节拍的范围，照 payload / 采纳记录的写法：**两个数**（`design.md §6.1.0` 的 `BeatRow`）。
 */
type RangeCells = { rangeStart: number | null; rangeEnd: number | null };

/**
 * 从 `source` 上读那两格。两头同为 `null` 是「还没定范围」——真值；两头都是整数、而且
 * `start < end` 是一段范围。**别的一律回 `null`，那是形状不对**：一头 `null` 一头是数、
 * 键缺了、不是整数、起止倒过来——后端 `_validate_application` 对这两格收的就是这两种，
 * 读成好的只会让采纳那一步在服务端炸，而屏幕上这一条已经摆成「可以照原样应用」了。
 */
function rangeCells(source: Record<string, unknown>): RangeCells | null {
  const start = source["rangeStart"];
  const end = source["rangeEnd"];
  if (start === null && end === null) return { rangeStart: null, rangeEnd: null };
  if (typeof start !== "number" || typeof end !== "number") return null;
  return Number.isInteger(start) && Number.isInteger(end) && start < end
    ? { rangeStart: start, rangeEnd: end }
    : null;
}

/**
 * 这一段范围落不落在这份正文里。偏移是 UTF-16（JS 字符串的下标本来就是），和后端
 * `_validate_range` 按 `utf16_len` 数的是同一个口径。正文查不到就是落不下。
 */
function rangeFits(text: string | undefined, start: number, end: number): boolean {
  return text !== undefined && start >= 0 && start < end && end <= text.length;
}

/**
 * 这一段范围压没压到 `ids` 里哪一个节拍（`skip` 是它自己，改范围时不和自己比）。
 * 「压到」的口径照后端 `_validate_no_overlap`：半开区间，首尾相接不算。还没定范围的节拍
 * 压不到任何东西。
 */
function overlapsBeats(
  work: WorkText,
  ids: readonly string[],
  skip: string | null,
  start: number,
  end: number,
): boolean {
  return ids.some((id) => {
    if (id === skip) return false;
    const other = work.beat(id);
    return (
      other !== undefined &&
      other.rangeStart !== null &&
      other.rangeEnd !== null &&
      start < other.rangeEnd &&
      other.rangeStart < end
    );
  });
}

/**
 * 「范围」那一行上屏的样子（§3.3，§9.1 第 2 条）：**不印数字**，拿范围去当前正文里切出那一段，
 * 交给 `quoteBeatRange` 引——`从「首 8 字」到「尾 8 字」`，不超过 16 个字整段引；还没定范围写
 * `BEAT_RANGE_UNSET`。~~只引起点「从「前 8 字」起」~~（CONTROL 2026-09-17 改：一条只改末端的
 * 提议两侧逐字一样，作者看不出动了什么）。
 *
 * **引法不在这里写**：「过程」里那两句摘要用的是同一个函数（`beatRangeQuote.ts` 头上写着为什么）。
 *
 * **切的是屏幕上那一份正文**（`WorkText.chapters`，含没落盘的草稿），和判「落不落得下」读的
 * 是同一份——卡上引的字和判定看的字不是同一份，作者会对着一句引文去找一段根本不是它的正文。
 *
 * 范围落不进现在的正文时（正文被删短了），切出来是什么就摆什么，可能是空的「「」」：
 * 那一条这时判的是「原文已变」，卡上这句话照实说「那个位置上现在没有字」，不另编一句。
 */
function rangeFace(text: string | undefined, cells: RangeCells): string {
  if (cells.rangeStart === null || cells.rangeEnd === null) return BEAT_RANGE_UNSET;
  return quoteBeatRange((text ?? "").slice(cells.rangeStart, cells.rangeEnd));
}

/**
 * `beat.add` —— 新添一个节拍（`design.md §6.1.1` 第 7 类，§2 表第 7 行）。
 *
 * payload `{beatId（后端铸好的）, chapterId, afterId（`null` = 本章最前）, title, rangeStart,
 * rangeEnd（两头同为 `null` = 还没定范围）, color, tailFollowing}`，target `{chapterId, afterId}`，
 * base `{}`。提议那一刻后端已经查过范围：段首到段尾、在正文里恰好一处、不和现有节拍重叠。
 *
 * 判（第 7 类 ⑥，§2.1 第 7 条）：
 *
 * - 章不在 → `missing`；`afterId` 非空而**不在本章那一组**里（包括它在别的章里）→ `missing`
 *   ——和 `chapter.add` 按卷分组同一个道理：槽号是按本章那一组换的，拿「这个节拍在不在」
 *   代替，一条落点在别章的提议会判成 `ready`，新节拍于是落到本章的另一个位置上，不报错。
 * - 范围非空时，它得**还落在本章当前正文里**（屏幕上那一份，含草稿）、**不和本章现有节拍
 *   重叠**，否则 `drifted`，卡上是「原文已变」（`GROUND_MOVED`）。提议那一刻后端查过的这两件
 *   事，到作者按下去的时候都可能已经不成立了：正文删短了、作者自己在那一段上安了个节拍。
 *   不拦，采纳那一笔在服务端撞 422，而这一条在屏幕上说的是「可以照原样应用」。
 *
 * 「`beatId` 已经在了」**不在这里拦**，理由与 `assessChapterAdd` 那一段一字不差（真的闸是
 * 后端 `create_beat` 的 409）。
 *
 * **「跟着正文长」只摆 payload 说的那个值，采纳也只写那个值**：不替作者交棒（本章原来那个
 * 跟随的节拍照旧跟随）。一章里两个节拍都打着这面旗不出错——按这面旗做事的只有 `session.tsx`
 * 打字那一段（`setDraftText`），取的是位置上最后一个（`.at(-1)`）。
 */
function assessBeatAdd(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "beat.add";
  const beatId = str(payload, "beatId");
  const chapterId = str(payload, "chapterId");
  const title = str(payload, "title");
  const color = str(payload, "color");
  const after = optStr(payload, "afterId");
  const range = rangeCells(payload);
  const tailFollowing = payload["tailFollowing"];
  // 空标题不是一个节拍：后端提议那一刻就拒了（`InvalidTarget`「节拍标题不能为空」），
  // `_validate_application` 对这一类也单查一道 `title.strip()`。
  if (
    beatId === null ||
    beatId === "" ||
    chapterId === null ||
    chapterId === "" ||
    title === null ||
    title.trim() === "" ||
    color === null ||
    after === null ||
    range === null ||
    typeof tailFollowing !== "boolean"
  ) {
    return { outcome: "unrecognised", kind };
  }

  const text = work.chapters[chapterId];
  // 五行的顺序就是屏幕上的：节拍名、范围、排在谁后面、颜色、跟着正文长（§2 表第 7 行）。
  // 「在哪一章」不在这里——它是卡上那一行标题的后半截（见 `beatAddSubject`）。
  //
  // 「排在谁后面」摆的是**采纳之后它在列表上排在谁后面**（`beatAddShownAfter`），~~不是提议里那个 `afterId`~~：章下节拍按正文
  // 位置显示（作者 09-27），有范围的新拍落在哪儿由范围说了算，模型给的 `afterId` 和它对不上时，照摆 `afterId` 就是卡上说一处、
  // 树上预览画一处、采纳完又出现在第三处（调度员 09-27 定：按正文起点摆）。采纳写下去的照旧是提议里的 `afterId`（见下面 `apply`）。
  const fields = {
    title,
    range: rangeFace(text, range),
    afterId: beatAddShownAfter(work, chapterId, after.value, range.rangeStart, range.rangeEnd),
    color,
    tailFollowing,
  };
  const chapter = work.chapter(chapterId);
  if (chapter === undefined) return recordMissing(kind, fields, work);
  if (after.value !== null && work.beat(after.value)?.chapterId !== chapterId) {
    return recordMissing(kind, fields, work);
  }

  const lands =
    range.rangeStart === null ||
    range.rangeEnd === null ||
    (rangeFits(text, range.rangeStart, range.rangeEnd) &&
      !overlapsBeats(work, chapter.beats, null, range.rangeStart, range.rangeEnd));

  // 「前」那一侧空着（`{}`）：这是一条新添，没有旧值可摆，同 `assessChapterAdd`。
  return recordVerdict(kind, {}, fields, work, lands ? null : GROUND_MOVED, {
    to: "beatAdd",
    beatId,
    chapterId,
    afterId: after.value,
    title,
    rangeStart: range.rangeStart,
    rangeEnd: range.rangeEnd,
    color,
    tailFollowing,
  });
}

/**
 * 新添的这一拍**采纳之后在列表上排在谁后面**（`null` = 这一章最前）。卡上「排在谁后面」那一格、live 预览里树上那一行绿影
 * （`liveTarget.ts` 的 `slotsOf`）都问它，两处不各算一份。
 *
 * 章下节拍按正文里的起点排（`beatsInTextOrder`，作者 2026-09-27）：**把新拍和这一章现有的节拍放在一起过一遍同一个函数**，排出来
 * 它前面是谁就是谁——
 *
 * - 有范围的：落在起点比它早的最后一拍后面，和模型给的 `afterId` 无关（调度员 09-27 定：前端按正文起点摆，后端不改 `afterId`）；
 * - 没定范围的：排在这一章所有有范围的后面、彼此照 `position`。它的 `position` 是采纳时照 `afterId` 插进去的那一格（`afterId`
 *   那一拍后面、下一拍前面），所以这里给它 `afterId` 那一拍的号 + 0.5。
 *
 * 章不在（判定层当 `missing`）就原样交回 `afterId`。
 */
export function beatAddShownAfter(
  work: WorkText,
  chapterId: string,
  afterId: string | null,
  rangeStart: number | null,
  rangeEnd: number | null,
): string | null {
  const chapter = work.chapter(chapterId);
  if (chapter === undefined) return afterId;
  const spanOf = (start: number | null, end: number | null) => (start === null || end === null ? null : { start, end });
  // `ChapterNow.beats` 是照 `position` 排好的一串 id，下标就是次序。
  const rows = chapter.beats.flatMap((id, position) => {
    const beat = work.beat(id);
    return beat === undefined ? [] : [{ id, position, range: spanOf(beat.rangeStart, beat.rangeEnd) }];
  });
  const born = {
    id: null,
    position: (afterId === null ? -1 : chapter.beats.indexOf(afterId)) + 0.5,
    range: spanOf(rangeStart, rangeEnd),
  };
  const shown = beatsInTextOrder([...rows, born]);
  const at = shown.indexOf(born);
  return at <= 0 ? null : shown[at - 1].id;
}

/**
 * 新添节拍卡上那一行标题的对象名：**「在〈章名〉」**（§2 表第 7 行「新添节拍 · 在〈章〉」）。
 * 章已经删了就原样摆 id——`base` 是 `{}`，没有章名可退回（同 `chapterAddSubject`）。
 */
function beatAddSubject(
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const chapterId = str(payload, "chapterId");
  if (chapterId === null || chapterId === "") return null;
  return `在${work.chapter(chapterId)?.title ?? chapterId}`;
}

/**
 * `beat.range` —— 改一个节拍的范围（`design.md §6.1.1` 第 10 类，§2 表第 10 行）。
 *
 * payload `{beatId, rangeStart, rangeEnd}`（两头同为 `null` = 清掉范围），base
 * `{chapterId, rangeStart, rangeEnd}`（提议那一刻的旧范围），target `{beatId}`。
 *
 * 判（第 10 类 ⑥）：
 *
 * - 节拍不在 → `missing`；
 * - 现范围 ≠ base（**两头都比**）→ `drifted`，「已经变过 · 范围」；
 * - 新范围非空时，不再落在本章当前正文里、或者压到了本章别的节拍 → `drifted`，「原文已变」。
 *   守的主要是「正文被删短了」那一种：节拍自己的范围会跟着打字挪（`session.tsx` 的
 *   `setDraftText`），可提议里那两个数是提议那一刻算死的，不会跟着挪。
 *
 * **「范围」那一行前后两侧一律照摆，不走 `recordFaces` 那道「没变就滤掉」**：那道网比的是
 * 摆出来的字，而两段不同的范围引出来仍可能逐字相同（两段的开头与结尾恰好同字）——交给它，这一行
 * 会被当成「没变」整行滤掉，卡上一行字都没有。~~两侧摆的是「从「前 8 字」起」，只改末端的提议
 * 两句话必然逐字相同~~：CONTROL 2026-09-17 把引法改成首尾都引（`quoteBeatRange`）之后，那种
 * 提议两侧已经不一样了，照摆的理由换成上面这一条。
 */
function assessBeatRange(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "beat.range";
  const beatId = str(payload, "beatId");
  const next = rangeCells(payload);
  const was = rangeCells(base);
  if (beatId === null || beatId === "" || next === null || was === null) {
    return { outcome: "unrecognised", kind };
  }

  const label = recordLabelOf(kind, "range");
  const now = work.beat(beatId);
  if (now === undefined) {
    // 节拍不在了，「它在哪一章」只剩提议那一刻记下的那一章（`base.chapterId`）可问——
    // 引文从那一章现在的正文里切。
    const home = str(base, "chapterId");
    const text = home === null ? undefined : work.chapters[home];
    return {
      outcome: "missing",
      detail: { of: "structural", after: { range: { label, value: rangeFace(text, next) } } },
    };
  }

  const text = work.chapters[now.chapterId];
  const current: RangeCells = { rangeStart: now.rangeStart, rangeEnd: now.rangeEnd };
  const detail: StructuralDetail = {
    of: "structural",
    before: { range: { label, value: rangeFace(text, current) } },
    after: { range: { label, value: rangeFace(text, next) } },
  };

  const lands =
    next.rangeStart === null ||
    next.rangeEnd === null ||
    (rangeFits(text, next.rangeStart, next.rangeEnd) &&
      !overlapsBeats(work, now.siblings, beatId, next.rangeStart, next.rangeEnd));
  const drift: RecordDrift =
    current.rangeStart !== was.rangeStart || current.rangeEnd !== was.rangeEnd
      ? label
      : lands
        ? null
        : GROUND_MOVED;

  return recordOutcome(detail, drift, {
    to: "beatRange",
    beatId,
    rangeStart: next.rangeStart,
    rangeEnd: next.rangeEnd,
  });
}

/** 改节拍范围卡上那一行标题的对象名：这个节拍现在叫什么。查不到就摆 id（`base` 里没有节拍名）。 */
function beatRangeSubject(
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const beatId = str(payload, "beatId");
  if (beatId === null || beatId === "") return null;
  return work.beat(beatId)?.title ?? beatId;
}

/**
 * 「所在卷」那一格上屏的样子：卷外那一组写 `UNVOLUMED`（理由在那个常量头上），卷已经不在了
 * 原样摆 id。**不走 `renderRecordValue`**：那一个把 `null` 摆成「（无）」，而这一格的 `null`
 * 是卷外那一组——一个真的去处，不是「没有」。
 */
function volumeFace(volumeId: string | null, work: WorkText): string {
  return volumeId === null ? UNVOLUMED : work.volume(volumeId)?.title ?? volumeId;
}

/**
 * `chapter.move` —— 挪一章（`design.md §6.1.1` 第 2 类，§2 表第 2 行，§2.1 第 2 条）。
 *
 * payload `{chapterId, volumeId（`null` = 卷外那一组）, afterId（`null` = 那一组最前）}`，
 * target `{chapterId}`，base `{volumeId: 原卷, siblings: 原组完整顺序}`。
 *
 * 判（§2.1 第 2 条）：**不比 base**——别的兄弟挪过不妨碍这一笔落下，落点说的是「排在谁后面」，
 * 不是「第几个」。只判落不落得下：章不在、卷不在（非空时）、`afterId` 非空而**不在目标那一组里**
 * （包括它在别的卷里）或者就是它自己 → `missing`。「这一组」严格按 `volumeId` 分，理由与
 * `assessChapterAdd` 那一段一字不差：拿「那一章在不在」代替，落点在别卷的提议会判成 `ready`，
 * 而采纳那一刻拼的是目标卷那一组的顺序，它于是落到另一个位置上。
 *
 * 卡：「所在卷」「排在谁后面」两行，**两行一律照摆**，不走 `recordFaces` 的「没变就滤掉」：
 * 同卷里挪，「所在卷」两侧一样，这一行说的正是「没出这一卷」；挪到另一卷的最前，「排在谁后面」
 * 两侧都是「（无）」，可那是两组各自的最前。滤掉哪一行，卡上都少说一半这一笔挪到了哪儿。
 * 「前」一侧是**现在**的卷与前一章（`ChapterNow`），不是 base。
 */
function assessChapterMove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "chapter.move";
  const chapterId = str(payload, "chapterId");
  // 可空的两格走 `optStr`：键缺了不许当成「卷外 / 最前」照常采纳下去（见 `optStr` 头上）。
  const volume = optStr(payload, "volumeId");
  const after = optStr(payload, "afterId");
  if (chapterId === null || chapterId === "" || volume === null || after === null) {
    return { outcome: "unrecognised", kind };
  }

  const side = (volumeId: string | null, afterId: string | null): Fields => ({
    volumeId: { label: recordLabelOf(kind, "volumeId"), value: volumeFace(volumeId, work) },
    afterId: {
      label: recordLabelOf(kind, "afterId"),
      value: renderRecordValue(kind, "afterId", afterId, work),
    },
  });
  const now = work.chapter(chapterId);
  const volumeGone = volume.value !== null && work.volume(volume.value) === undefined;
  // 「在目标那一组里」＝ 那一章在，**而且**它的卷就是这一条要落进去的卷；是它自己也落不下。
  const landingGone =
    after.value !== null &&
    (after.value === chapterId || work.chapter(after.value)?.volumeId !== volume.value);
  if (now === undefined || volumeGone || landingGone) {
    return { outcome: "missing", detail: { of: "structural", after: side(volume.value, after.value) } };
  }

  return recordOutcome(
    { of: "structural", before: side(now.volumeId, now.afterId), after: side(volume.value, after.value) },
    null,
    { to: "chapterMove", chapterId, volumeId: volume.value, afterId: after.value },
  );
}

/** 挪章卡上那一行标题的对象名：这一章现在叫什么。查不到就摆 id（`base` 里没有章名）。 */
function chapterMoveSubject(
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const chapterId = str(payload, "chapterId");
  if (chapterId === null || chapterId === "") return null;
  return work.chapter(chapterId)?.title ?? chapterId;
}

/**
 * `beat.move` —— 在本章里挪一个节拍（`design.md §6.1.1` 第 9 类，§2 表第 9 行）。
 *
 * payload `{beatId, chapterId, afterId（`null` = 本章最前）}`，target `{beatId}`，
 * base `{chapterId, siblings: 本章原顺序}`。
 *
 * 判：同 `chapter.move` **不比 base**。章不在、节拍不在或已经不在这一章、`afterId` 非空而不在
 * 本章（包括在别章）或者就是它自己 → `missing`。
 *
 * 卡：「排在谁后面」一行，前一侧是它现在前面那一个（`BeatNow.afterId`）。照摆不滤，理由同上：
 * 挪到最前时两侧可能都是「（无）」——那一条提议本来就不该出现（后端提议那一刻拒了「挪完顺序没
 * 变」），出现了就是作者后来自己挪过，卡上照实摆。
 */
function assessBeatMove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "beat.move";
  const beatId = str(payload, "beatId");
  const chapterId = str(payload, "chapterId");
  const after = optStr(payload, "afterId");
  if (beatId === null || beatId === "" || chapterId === null || chapterId === "" || after === null) {
    return { outcome: "unrecognised", kind };
  }

  const side = (afterId: string | null): Fields => ({
    afterId: {
      label: recordLabelOf(kind, "afterId"),
      value: renderRecordValue(kind, "afterId", afterId, work),
    },
  });
  const now = work.beat(beatId);
  const landingGone =
    after.value !== null &&
    (after.value === beatId || work.beat(after.value)?.chapterId !== chapterId);
  if (
    work.chapter(chapterId) === undefined ||
    now === undefined ||
    now.chapterId !== chapterId ||
    landingGone
  ) {
    return { outcome: "missing", detail: { of: "structural", after: side(after.value) } };
  }

  return recordOutcome(
    { of: "structural", before: side(now.afterId), after: side(after.value) },
    null,
    { to: "beatMove", beatId, chapterId, afterId: after.value },
  );
}

/**
 * 挪一个节拍（`beat.move`，只改 `position`）在屏幕上看不看得出来。
 *
 * 章下节拍按正文里的起点排（`model.ts` 的 `beatsInTextOrder`，作者 09-27「永远按照正文中的顺序显示」）：**有范围的那一拍摆在哪儿
 * 由范围说了算**，`position` 改了它也不挪；只有还没定范围的那几拍（排在有范围的后面、彼此照 `position`）挪了看得出来。
 *
 * 卡上那句话（`beatMoveNote`）和 live 预览画不画挪动影子（`liveTarget.ts` 的 `pinned`）都问这一个，**别在两处各判一遍**：两处说法
 * 一不一样，作者就会在卡上读到「不会动」、树上却看见它挪了。
 */
export function beatMoveShows(beat: Pick<BeatNow, "rangeStart">): boolean {
  return beat.rangeStart === null;
}

/** 有范围的那一拍的挪节拍卡上那一句（调度员 09-27 给的原句）。 */
export const BEAT_MOVE_PINNED = "这一拍按正文位置排，挪动不会改变它显示的位置；要调先后请改范围";

/**
 * 挪节拍卡上要不要挂那一句、挂哪一句：那一拍有范围 → `BEAT_MOVE_PINNED`。别的类、查不到那一拍、那一拍没定范围 → `null`。
 *
 * 和 `cardGapNote` 同一个道理：采纳完屏幕上不会变的，事先说一句；**当且仅当真的不会变才说**。
 */
export function beatMoveNote(kind: string, payload: Record<string, unknown>, work: WorkText): string | null {
  if (kind !== "beat.move") return null;
  const beatId = str(payload, "beatId");
  if (beatId === null || beatId === "") return null;
  const beat = work.beat(beatId);
  return beat === undefined || beatMoveShows(beat) ? null : BEAT_MOVE_PINNED;
}

/** 挪节拍卡上那一行标题的对象名：这个节拍现在叫什么。查不到就摆 id。 */
function beatMoveSubject(
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const beatId = str(payload, "beatId");
  if (beatId === null || beatId === "") return null;
  return work.beat(beatId)?.title ?? beatId;
}

/**
 * 两类删除卡上那一行的前后（§2 表第 4、8 行）：「整章 → 删除」「整条 → 删除」。标签借这一族那张表
 * （`chapterId` →「章」、`beatId` →「节拍」），所以屏幕上是「章　~~整章~~ → 删除」。
 */
export const REMOVED = "删除";

/**
 * 删除那两类共用的判定：payload 里那个 id 在不在。**不比 base**——合同第 4、8 类 ⑥ 只有「不在 →
 * missing」一条；base 里的名字只拿来写卡上那一行标题（章删了之后查不到现名）。
 */
function assessRecordRemove(
  kind: string,
  key: "chapterId" | "beatId",
  whole: string,
  payload: Record<string, unknown>,
  found: (id: string) => boolean,
  apply: (id: string) => ChangeApply,
): ChangeVerdict {
  const id = str(payload, key);
  if (id === null || id === "") return { outcome: "unrecognised", kind };
  const label = recordLabelOf(kind, key);
  const after: Fields = { [key]: { label, value: REMOVED } };
  if (!found(id)) return { outcome: "missing", detail: { of: "structural", after } };
  // 不走 `recordFaces`：前后两侧不是「这一格原来是什么」，是「整个东西 → 没了」，照摆就是。
  return recordOutcome(
    { of: "structural", before: { [key]: { label, value: whole } }, after },
    null,
    apply(id),
  );
}

/**
 * `chapter.remove` —— 删一章（`design.md §6.1.1` 第 4 类，§2 表第 4 行）。
 *
 * payload `{chapterId}`，target `{chapterId}`，base `{title, volumeId}`（S0-a 改回合同，`8056e26`）。
 * 判：章不在 → `missing`。
 *
 * **连带删掉多少不摆在卡上，只在采纳那一刻的删章影响确认框里说**（和作者自己在章上点删除同一个框、同一句话，
 * `VariantAWrite.tsx` 的 `confirmDeleteChapter`）。三条理由：
 *
 * 1. 四个数里「协作脉络」前端数不出来，只能问 `GET /chapters/{id}/delete-impact`（`fetchChapterDeleteImpact`
 *    头上写着为什么）。卡上要摆齐四个数，就是每张卡、每次渲染各发一次——一列卡里没有哪一格能把它们并成
 *    一次，后端也没有批量那条路。只摆前端数得出的三个，卡上和框里就是两句不一样长的话。
 * 2. 卡会在清单里挂很久，数会跟着作品变；框是在删的那一刻现算的，说的正是按下去会带走什么。
 * 3. 那道框本来就是删章「唯一一次说得清后果的地方」（§9 的推荐理由），采纳这条路照样经过它。
 */
function assessChapterRemove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  return assessRecordRemove(
    "chapter.remove",
    "chapterId",
    "整章",
    payload,
    (id) => work.chapter(id) !== undefined,
    (id) => ({ to: "chapterRemove", id }),
  );
}

/**
 * `beat.remove` —— 删一个节拍（`design.md §6.1.1` 第 8 类，§2 表第 8 行）。
 *
 * payload `{beatId}`，target `{beatId}`，base `{chapterId, title}`。判：节拍不在 → `missing`。
 * 没有影响确认框：`delete_beat` 不连带删任何东西（引用照旧不动，合同第 8 类 ⑥）。
 */
function assessBeatRemove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  return assessRecordRemove(
    "beat.remove",
    "beatId",
    "整条",
    payload,
    (id) => work.beat(id) !== undefined,
    (id) => ({ to: "beatRemove", id }),
  );
}

/**
 * 两类删除卡上那一行标题的对象名：**取 `base.title`，不从作品里查**——章 / 节拍删掉之后查不到现名，
 * 卡上还得写得出删的是哪一个（合同第 4 类 ③ 的原话）。`base` 里没有名字（S0-a 之前提的旧条目）就摆 id。
 */
function removeSubject(key: "chapterId" | "beatId") {
  return (payload: Record<string, unknown>, base: Record<string, unknown>): string | null => {
    const id = str(payload, key);
    if (id === null || id === "") return null;
    const title = str(base, "title");
    return title === null || title === "" ? id : title;
  };
}

/* ==========================================================================
 * 拆 / 合那几类的卡：一张卡摆完整前后结构（`design-proposal-cards.md` §4，提议卡 S7）
 * ========================================================================== */

/** 收着的卡上每一栏露几行（§4）。 */
export const STRUCTURE_ROWS = 8;

const chapterNameOf = (title: string): string => (title === "" ? UNNAMED_CHAPTER : title);

/** 章那一行的后半截：「（字数）· N 个节拍」。字数和抬头、侧栏同一把尺（`manuscriptCharacterCount`）。 */
const chapterNote = (text: string, beats: number): string =>
  `（${manuscriptCharacterCount(text, 0, text.length)} 字）· ${beats} 个节拍`;

const beatRowsOf = (structure: ChapterStructure, chapterId: string): BeatRow[] =>
  structure.beats.filter((row) => row.chapterId === chapterId);

/** 比「这一章变没变」时不看号：拆出一章，后面那几章号都挪了一格，那不是它们变了。 */
function withoutPosition<T extends { position: number }>(row: T): Omit<T, "position"> {
  const { position: _position, ...rest } = row;
  return rest;
}

/** 这一章在两侧是不是一样：两侧都有、行（除了号）逐字相等、它那一组节拍（除了号）逐字相等。 */
function sameChapterBothSides(id: string, side: ChapterStructure, other: ChapterStructure): boolean {
  const row = side.chapters.find((one) => one.id === id);
  const was = other.chapters.find((one) => one.id === id);
  return (
    row !== undefined &&
    was !== undefined &&
    sameStructure(withoutPosition(row), withoutPosition(was)) &&
    sameStructure(beatRowsOf(side, id).map(withoutPosition), beatRowsOf(other, id).map(withoutPosition))
  );
}

/**
 * 章那一种的一栏：**这一卷整组章**，按 `siblings`（§4「每栏一列章」，v7-1 守的就是「整组，不是只画变了的那一章」）。
 *
 * 参与的章从结构里读（正文、节拍都在里面）；没参与的那几章结构里只有 id，名字、字数、节拍数从现在的作品查——它们
 * 这一次一个字都不动，现在的样子就是它们两侧的样子。查不到（已经删了）就摆 id，后半截空着。
 */
function chapterStructureLines(side: ChapterStructure, other: ChapterStructure, work: WorkText): StructureLine[] {
  return side.siblings.map((id) => {
    const row = side.chapters.find((one) => one.id === id);
    if (row !== undefined) {
      return {
        id,
        name: chapterNameOf(row.title),
        note: chapterNote(row.text, beatRowsOf(side, id).length),
        changed: !sameChapterBothSides(id, side, other),
      };
    }
    const now = work.chapter(id);
    const text = work.chapters[id];
    return {
      id,
      name: now === undefined ? id : chapterNameOf(now.title),
      note: now === undefined || text === undefined ? "" : chapterNote(text, now.beats.length),
      changed: false,
    };
  });
}

/**
 * 节拍那一种的一栏：**这一章全部节拍**，按号。后半截是范围的引文，**用 S5 那一步的 `rangeFace` → `quoteBeatRange`**，
 * 不另写一份；引的是屏幕上那份正文（拆节拍不动正文，两栏引的是同一份）。「范围跟着变的那几行」轻标：两侧范围不一样、
 * 或者只在这一侧有。
 */
function beatStructureLines(side: BeatStructure, other: BeatStructure, work: WorkText): StructureLine[] {
  const text = work.chapters[side.chapterId];
  return [...side.beats]
    .sort((a, b) => a.position - b.position)
    .map((row) => {
      const was = other.beats.find((one) => one.id === row.id);
      return {
        id: row.id,
        name: row.title,
        note: rangeFace(text, row),
        changed: was === undefined || was.rangeStart !== row.rangeStart || was.rangeEnd !== row.rangeEnd,
      };
    });
}

/** 跟着挪的对应正文处数：两侧按 id 对，行不一样（或只在一侧）的算一处。引用不逐条摆（§4）。 */
function refsMovedBetween(before: Structure, after: Structure): number {
  const ids = new Set([...before.textRefs, ...after.textRefs].map((row) => row.id));
  return [...ids].filter(
    (id) =>
      !sameStructure(
        before.textRefs.find((row) => row.id === id),
        after.textRefs.find((row) => row.id === id),
      ),
  ).length;
}

/**
 * 收着的卡露哪几行（§4 那一句作者可改，CONTROL 2026-09-17 改）：**露出来的那几行必须包含变了的那几行**，以它们为中心
 * 开窗；变了的比一窗还多，就从第一处变的开始。窗外那几行由面板说「前面还有 N 章 / 后面还有 N 章」，「展开全文」照旧
 * 看全部。一行都没变（不该发生）就从头露。
 *
 * 照设计稿字面「露前 8 行」的话，被拆的那一章排在第 12 章，收着的卡上根本看不到它。
 */
export function structureWindow(
  lines: readonly StructureLine[],
  size: number = STRUCTURE_ROWS,
): { start: number; end: number } {
  if (lines.length <= size) return { start: 0, end: lines.length };
  const first = lines.findIndex((line) => line.changed);
  if (first === -1) return { start: 0, end: size };
  let last = first;
  lines.forEach((line, index) => {
    if (line.changed) last = index;
  });
  const span = last - first + 1;
  if (span >= size) return { start: first, end: first + size };
  const start = Math.max(0, Math.min(first - Math.floor((size - span) / 2), lines.length - size));
  return { start, end: start + size };
}

/**
 * 拆分两类共用的意图四格：被拆的那一个、新 id（提议那一刻后端铸好的）、`offset`（UTF-16，≥ 1——后端
 * `_validate_application` 同一道）、新名字。一格不对就是这一类读不懂。
 */
function splitIntent(
  payload: Record<string, unknown>,
  idKey: "chapterId" | "beatId",
  newKey: "newChapterId" | "newBeatId",
): { id: string; newId: string; offset: number; newTitle: string } | null {
  const id = str(payload, idKey);
  const newId = str(payload, newKey);
  const newTitle = str(payload, "newTitle");
  const offset = payload["offset"];
  if (id === null || id === "" || newId === null || newId === "" || newTitle === null) return null;
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 1) return null;
  return { id, newId, offset, newTitle };
}

/** `payload.preview` 的两份结构。 */
function previewOf(payload: Record<string, unknown>): { before: unknown; after: unknown } | null {
  const preview = payload["preview"];
  return isRecord(preview) ? { before: preview["before"], after: preview["after"] } : null;
}

/**
 * 拆 / 合四类判定的尾巴（`design.md §6.1.1` 第 5、6、11、12 类 ⑥）：本地现算的结构 == `base` 才 `ready`；不等（或现算
 * 不出来）是 `drifted`、**不给采纳**（`apply: null`，`§6.1.8` 第 2 条：后端拆分入口不比结构，照提议那一刻的 `offset`
 * 切下去不报错；合并入口也是现取现算、不比 base——拦得住的只有这一道）。卡上那句话是「原文已变」（`changedField:
 * null`）——变的可能是正文、节拍、引用、同卷的章，说哪一格都会让作者去比错地方。
 *
 * 「新 id 已经存在 → 目标已经找不到」**不做**，照 S3 / S4 的裁决（`design.md` 第 3 类 ⑥ 划线那一段）：那句话说的
 * 不是这一条的目标，真的闸在后端（409 `duplicate_id`）。
 */
function structureVerdict(
  now: Structure | null,
  base: Structure,
  detail: StructureDetail,
  apply: ChangeApply,
): ChangeVerdict {
  if (now === null || !sameStructure(now, base)) {
    return { outcome: "drifted", detail, changedField: null, apply: null };
  }
  return { outcome: "ready", detail, apply };
}

/**
 * `chapter.split` —— 拆一章（`design.md §6.1.1` 第 5 类，§2 表第 5 行）。
 *
 * payload `{chapterId, newChapterId, offset, newTitle, preview: {before, after}}`，target `{chapterId}`，
 * **base = `preview.before`**（参与的章：before `[chapterId]`、after `[chapterId, newChapterId]`）。
 *
 * 判：章不在 → `missing`（只摆「改完之后」那一栏）；这一章现在的 `ChapterStructure`（从本地作品照后端
 * `capture_chapter_structure` 现算，正文用屏幕上那一份）≠ base → `drifted`，不给采纳（`structureVerdict`）。
 *
 * 卡（§4）：「现在」「改完之后」两栏，每栏这一卷整组章，变了的那几章轻标；受影响的引用只说处数。
 */
function assessChapterSplit(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const intent = splitIntent(payload, "chapterId", "newChapterId");
  const preview = previewOf(payload);
  if (
    intent === null ||
    preview === null ||
    !isChapterStructure(preview.before) ||
    !isChapterStructure(preview.after) ||
    !isChapterStructure(base)
  ) {
    return { outcome: "unrecognised", kind: "chapter.split" };
  }
  const { before, after } = preview;
  const detail: StructureDetail = {
    of: "structure",
    unit: "章",
    before: chapterStructureLines(before, after, work),
    after: chapterStructureLines(after, before, work),
    refsMoved: refsMovedBetween(before, after),
  };
  if (work.chapter(intent.id) === undefined) {
    return {
      outcome: "missing",
      detail: { of: "structure", unit: detail.unit, after: detail.after, refsMoved: detail.refsMoved },
    };
  }
  return structureVerdict(chapterStructureNow(work.manuscript, [intent.id]), base, detail, {
    to: "chapterSplit",
    chapterId: intent.id,
    newChapterId: intent.newId,
    offset: intent.offset,
    newTitle: intent.newTitle,
  });
}

/**
 * `beat.split` —— 拆一个节拍（`design.md §6.1.1` 第 11 类，§2 表第 11 行）。
 *
 * payload `{beatId, newBeatId, offset, newTitle, preview: {before, after}}`，target `{beatId}`，base = `preview.before`
 * （参与的节拍：before `[beatId]`、after `[beatId, newBeatId]`）。
 *
 * 判：节拍不在 → `missing`；它现在所在那一章的 `BeatStructure`（参与 `[beatId]`）≠ base → `drifted`，不给采纳。
 * 节拍换了章，现算出来的 `chapterId` 就和 base 不一样，同样是 `drifted`。
 */
function assessBeatSplit(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const intent = splitIntent(payload, "beatId", "newBeatId");
  const preview = previewOf(payload);
  if (
    intent === null ||
    preview === null ||
    !isBeatStructure(preview.before) ||
    !isBeatStructure(preview.after) ||
    !isBeatStructure(base)
  ) {
    return { outcome: "unrecognised", kind: "beat.split" };
  }
  const { before, after } = preview;
  const detail: StructureDetail = {
    of: "structure",
    unit: "个节拍",
    before: beatStructureLines(before, after, work),
    after: beatStructureLines(after, before, work),
    refsMoved: refsMovedBetween(before, after),
  };
  const beat = work.beat(intent.id);
  if (beat === undefined) {
    return {
      outcome: "missing",
      detail: { of: "structure", unit: detail.unit, after: detail.after, refsMoved: detail.refsMoved },
    };
  }
  return structureVerdict(beatStructureNow(work.manuscript, beat.chapterId, [intent.id]), base, detail, {
    to: "beatSplit",
    beatId: intent.id,
    newBeatId: intent.newId,
    offset: intent.offset,
    newTitle: intent.newTitle,
  });
}

/**
 * 卡上那一行标题的对象名：「拆章 · 〈章名〉」「拆节拍 · 〈节拍名〉」。现名优先，查不到（已经不在）退回 base 那份结构里的
 * 名字，再退回 id——同 `chapterRenameSubject`。
 */
function chapterSplitSubject(
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const id = str(payload, "chapterId");
  if (id === null || id === "") return null;
  // 还在书里就用「第3章 青绫纸」那个说法（`ChapterNow.label`），和正文、挪章那几类同一个；不在了退回 base 里的名字。
  const now = work.chapter(id);
  if (now !== undefined) return now.label ?? chapterNameOf(now.title);
  const was = isChapterStructure(base) ? base.chapters.find((row) => row.id === id)?.title : undefined;
  return was === undefined ? id : chapterNameOf(was);
}

function beatSplitSubject(
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const id = str(payload, "beatId");
  if (id === null || id === "") return null;
  const was = isBeatStructure(base) ? base.beats.find((row) => row.id === id)?.title : undefined;
  return work.beat(id)?.title ?? was ?? id;
}

/**
 * 合并两类共用的意图两格：参与的 id（≥ 2 个、不重复、非空，按组里的先后）、留下的那一个（在里面）。后端
 * `_validate_application` 同这几道；一格不对就是这一类读不懂。
 */
function mergeIntent(
  payload: Record<string, unknown>,
  idsKey: "chapterIds" | "beatIds",
  keepKey: "keepChapterId" | "keepBeatId",
): { ids: string[]; keepId: string } | null {
  const list = payload[idsKey];
  const keepId = str(payload, keepKey);
  if (!Array.isArray(list) || list.length < 2) return null;
  if (!list.every((one): one is string => typeof one === "string" && one !== "")) return null;
  if (new Set(list).size !== list.length || keepId === null || !list.includes(keepId)) return null;
  return { ids: [...list], keepId };
}

/** 「现在」那一栏里被并掉的那几行，行尾说一句并进了谁（`StructureLine.mergedInto`）。 */
const markMerged = (lines: StructureLine[], removed: ReadonlySet<string>, into: string): StructureLine[] =>
  lines.map((line) => (removed.has(line.id) ? { ...line, mergedInto: into } : line));

/**
 * `chapter.merge` —— 合并几章（`design.md §6.1.1` 第 6 类，§2 表第 6 行）。
 *
 * payload `{chapterIds, keepChapterId, preview: {before, after}}`，target `{chapterIds}`，**base = `preview.before`**
 * （参与的章：before `chapterIds`、after `[keepChapterId]`）。
 *
 * 判：任一章不在 → `missing`；这几章现在的 `ChapterStructure`（照后端 `capture_chapter_structure(chapterIds)` 现算）
 * ≠ base、或者现算不出来（已经不同卷）→ `drifted`，**不给采纳**（`structureVerdict`）。不相邻了不用另判：`siblings`
 * 跟着变，结构就不等。后端 `merge_chapters` 和拆分一样现取现算、不比 base，还相邻就照**现在**的正文拼——前端这一道是
 * 唯一的闸（§6.1.8 第 2 条）。
 *
 * 卡（§4）：同拆章，两栏整组章。被并掉的那几章「改完之后」那一栏没有（`after.siblings` 里本来就没有它们），「现在」
 * 那一栏行尾一句「并进〈留下那一章〉」。
 */
function assessChapterMerge(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const intent = mergeIntent(payload, "chapterIds", "keepChapterId");
  const preview = previewOf(payload);
  if (
    intent === null ||
    preview === null ||
    !isChapterStructure(preview.before) ||
    !isChapterStructure(preview.after) ||
    !isChapterStructure(base)
  ) {
    return { outcome: "unrecognised", kind: "chapter.merge" };
  }
  const { before, after } = preview;
  const kept = after.chapters.find((row) => row.id === intent.keepId);
  const removed = new Set(intent.ids.filter((id) => id !== intent.keepId));
  const dropped = droppedTimePointsOf(payload);
  const detail: StructureDetail = {
    of: "structure",
    unit: "章",
    before: markMerged(
      chapterStructureLines(before, after, work),
      removed,
      chapterNameOf(kept?.title ?? ""),
    ),
    after: chapterStructureLines(after, before, work),
    refsMoved: refsMovedBetween(before, after),
    ...(dropped === null
      ? {}
      : {
          notes: chapterMergeNotes(intent, before, kept?.outline ?? null, dropped, work),
          ...(kept === undefined ? {} : { merged: { chapterId: kept.id, text: kept.text } }),
        }),
  };
  if (intent.ids.some((id) => work.chapter(id) === undefined)) {
    return {
      outcome: "missing",
      detail: { of: "structure", unit: detail.unit, after: detail.after, refsMoved: detail.refsMoved },
    };
  }
  return structureVerdict(chapterStructureNow(work.manuscript, intent.ids), base, detail, {
    to: "chapterMerge",
    chapterIds: intent.ids,
    keepChapterId: intent.keepId,
  });
}

/**
 * 合章预览里会去掉的钉住的时间点（`preview.droppedTimePoints`，合同 `contracts/structure-ops.json` 的 `chapterMerge.preview`）：不保留的那几章钉着、
 * 和保留那一章不一样的那几个，按章的先后。**这一格出现之前记下的老提议没有它**：回 `null`（卡照旧，不许崩）；形状不对也当没有。
 */
function droppedTimePointsOf(payload: Record<string, unknown>): { chapterId: string; timePointId: string }[] | null {
  const preview = payload["preview"];
  const list = isRecord(preview) ? preview["droppedTimePoints"] : undefined;
  if (!Array.isArray(list)) return null;
  const rows = list.map((one) =>
    isRecord(one) && typeof one["chapterId"] === "string" && typeof one["timePointId"] === "string"
      ? { chapterId: one["chapterId"], timePointId: one["timePointId"] }
      : null,
  );
  return rows.every((row) => row !== null) ? rows : null;
}

/** 合章卡上「会去掉的时间点」那一句（EXP-BATCH4 P3：两章钉的时间点不一样时卡上写明会去掉哪一个）。屏幕上管它叫「章节钉住的时间点」。 */
export const DROPPED_TIME_POINTS = (named: readonly { chapter: string; point: string }[]): string =>
  `会去掉${named.map((one) => `「${one.chapter}」钉住的时间点「${one.point}」`).join("、")}`;

/**
 * 合章卡上「章纲接在一起」那一句（EXP-BATCH4 P3）：保留那一章的章纲在前，被并的按章的先后接在后面（合同 `chapterMerge.outline`）。`names` 是章纲
 * 不空的那几章（按接的先后）。只有一章有章纲、又不是保留的那一章时，那一份接过来。
 */
export const OUTLINE_JOINED = (names: readonly string[]): string =>
  names.length === 1
    ? `「${names[0]}」的章纲接过来`
    : `章纲接在一起：${names.map((name) => `「${name}」`).join("、")}的按这个先后接成一份`;

/**
 * 合章卡上补的那几句（`StructureDetail.notes`）：章纲怎么接（被并的那几章有章纲才说）、会去掉哪个时间点（有才说）。名字用屏幕上的：章名照「现在」那一栏，
 * 时间点照时间轴上那一行（查不到退回 id，同 `chapterMergeSubject`）。
 */
function chapterMergeNotes(
  intent: { ids: string[]; keepId: string },
  before: ChapterStructure,
  keptOutline: string | null,
  dropped: readonly { chapterId: string; timePointId: string }[],
  work: WorkText,
): string[] {
  const rowOf = (id: string) => before.chapters.find((row) => row.id === id);
  const nameOf = (id: string) => {
    const row = rowOf(id);
    return row === undefined ? (work.chapter(id)?.title ?? id) : chapterNameOf(row.title);
  };
  const outlined = (id: string) => (rowOf(id)?.outline ?? "").trim() !== "";
  const others = intent.ids.filter((id) => id !== intent.keepId && outlined(id));
  const notes: string[] = [];
  // 会去掉的时间点排在前面：收着的卡只露两行（`structurePeek` 接在章名后面），这一句是作者要的「卡上写明会去掉哪一个」。
  if (dropped.length > 0) {
    notes.push(
      DROPPED_TIME_POINTS(
        dropped.map((one) => ({ chapter: nameOf(one.chapterId), point: work.timePoint(one.timePointId)?.title ?? one.timePointId })),
      ),
    );
  }
  // 被并的那几章一份章纲都没有：保留那一章的章纲原样，不说。合出来那一份和保留那一章原来那一份一样（`keptOutline`）也不说。
  if (others.length > 0 && keptOutline !== (rowOf(intent.keepId)?.outline ?? null)) {
    const order = outlined(intent.keepId) ? [intent.keepId, ...others] : others;
    notes.push(OUTLINE_JOINED(order.map(nameOf)));
  }
  return notes;
}

/**
 * `beat.merge` —— 合并几个节拍（`design.md §6.1.1` 第 12 类，§2 表第 12 行）。
 *
 * payload `{beatIds, keepBeatId, preview: {before, after}}`，target `{beatIds}`，base = `preview.before`（参与的节拍：
 * before `beatIds`、after `[keepBeatId]`）。
 *
 * 判：所在章**照后端取法**——`beatIds[0]` 现在在哪一章（`merge_beats` 就这么取）；它不在、或任一节拍不在 → `missing`；
 * 那一章现在的 `BeatStructure`（参与 `beatIds`）≠ base、或现算不出来（有一个换了章）→ `drifted`，不给采纳。
 */
function assessBeatMerge(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const intent = mergeIntent(payload, "beatIds", "keepBeatId");
  const preview = previewOf(payload);
  if (
    intent === null ||
    preview === null ||
    !isBeatStructure(preview.before) ||
    !isBeatStructure(preview.after) ||
    !isBeatStructure(base)
  ) {
    return { outcome: "unrecognised", kind: "beat.merge" };
  }
  const { before, after } = preview;
  const kept = after.beats.find((row) => row.id === intent.keepId);
  const removed = new Set(intent.ids.filter((id) => id !== intent.keepId));
  const detail: StructureDetail = {
    of: "structure",
    unit: "个节拍",
    before: markMerged(beatStructureLines(before, after, work), removed, kept?.title ?? intent.keepId),
    after: beatStructureLines(after, before, work),
    refsMoved: refsMovedBetween(before, after),
  };
  const first = work.beat(intent.ids[0]);
  if (first === undefined || intent.ids.some((id) => work.beat(id) === undefined)) {
    return {
      outcome: "missing",
      detail: { of: "structure", unit: detail.unit, after: detail.after, refsMoved: detail.refsMoved },
    };
  }
  return structureVerdict(beatStructureNow(work.manuscript, first.chapterId, intent.ids), base, detail, {
    to: "beatMerge",
    beatIds: intent.ids,
    keepBeatId: intent.keepId,
  });
}

/**
 * 卡上那一行标题的对象名：参与者按 `chapterIds` / `beatIds` 的先后，各取现名、查不到退回 base 那份结构里的名字、再退回 id
 * （同 `chapterSplitSubject` 的取法），用「、」连起来——「合并章 · 第三章、第四章」。
 */
function chapterMergeSubject(
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const list = payload["chapterIds"];
  if (!isStringList(list) || list.length === 0) return null;
  return list
    .map((id) => {
      const now = work.chapter(id);
      if (now !== undefined) return now.label ?? chapterNameOf(now.title);
      const was = isChapterStructure(base) ? base.chapters.find((row) => row.id === id)?.title : undefined;
      return was === undefined ? id : chapterNameOf(was);
    })
    .join("、");
}

function beatMergeSubject(
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): string | null {
  const list = payload["beatIds"];
  if (!isStringList(list) || list.length === 0) return null;
  return list
    .map((id) => {
      const was = isBeatStructure(base) ? base.beats.find((row) => row.id === id)?.title : undefined;
      return work.beat(id)?.title ?? was ?? id;
    })
    .join("、");
}

/* ==========================================================================
 * 章纲 / 卷纲、故事线、卷（提议卡 fe-newkinds；be 接口说明 §1–§3）
 * ========================================================================== */

/**
 * 改纲那两类（`chapter.outline` / `volume.outline`）。
 *
 * target `{chapter_id}` / `{volume_id}`（蛇形，照原单），payload `{outline}`（作者可改），base `{exists, chapter_id | volume_id,
 * outline}`（提议那一刻的纲）。
 *
 * 判：那一章 / 那一卷不在 → `missing`；现在的纲 ≠ `base.outline` → `drifted`（「已经变过 · 章纲」），照给采纳——那是作者看过
 * 之后的决定，同 `chapter.rename`。
 *
 * **detail 是文本那一形**（`current` / `proposed` 两段字），不是字段行：卡上两行要的是改后的纲上逐字的淡红淡绿（CONTROL 定），
 * 纲是一段话，不是一格值。所以这两类的「前→后」走 `TextChange`，和正文那一族同一套画法。
 */
function assessOutline(
  scope: "chapter" | "volume",
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = scope === "chapter" ? "chapter.outline" : "volume.outline";
  const id = str(target, scope === "chapter" ? "chapter_id" : "volume_id");
  const proposed = str(payload, "outline");
  const was = str(base, "outline");
  if (id === null || id === "" || proposed === null || was === null) return { outcome: "unrecognised", kind };
  const now = scope === "chapter" ? work.chapter(id)?.outline : work.volume(id)?.outline;
  if (now === undefined) return textMissing(proposed);
  const detail = textDetail(now, proposed);
  const apply: ChangeApply =
    scope === "chapter"
      ? { to: "chapterOutline", chapterId: id, outline: proposed }
      : { to: "volumeOutline", volumeId: id, outline: proposed };
  if (now === was) return { outcome: "ready", detail, apply };
  return { outcome: "drifted", detail, changedField: scope === "chapter" ? "章纲" : "卷纲", apply };
}

/** 一卷叫什么；查不到退回给的名字，再退回 id。 */
function volumeName(id: string | null, work: WorkText, fallback: string | null = null): string {
  if (id === null) return fallback ?? "";
  return work.volume(id)?.title ?? fallback ?? id;
}

/** 一条故事线叫什么；查不到退回给的名字，再退回 id。 */
function storyLineName(id: string | null, work: WorkText, fallback: string | null = null): string {
  if (id === null) return fallback ?? "";
  return work.storyLine(id)?.title ?? fallback ?? id;
}

/**
 * 线 / 卷排在哪儿，卡上那一行的说法：「排到　主线 后面」「排到　最前面」（CONTROL 定的卡片口径「移动：排到 X 后面」，和「过程」
 * 里那一步 `toolSummary.ts` 的「排到「X」后面 / 排到最前」同一种说法）。
 *
 * **不沿用章那边「排在谁后面：（无）」**：那一格的 `null` 在屏幕上摆成「（无）」，作者要自己想到「（无）」就是「最前」；这四类是
 * 新接的，照 CONTROL 的口径直接说出来。章、节拍那几类没动（改它们是另一件事）。
 */
const PLACE_LABEL = "排到";
const AT_FRONT = "最前面";
function ownerPlace(afterId: string | null, name: (id: string) => string): FieldView {
  return { label: PLACE_LABEL, value: afterId === null ? AT_FRONT : `${name(afterId)} 后面` };
}

/**
 * 新添一条线 / 一卷那两类的收尾：落点非空而查不到 → `missing`（只摆「改完之后」）；否则 `ready`，「前」那一侧空着（这是一条
 * 新添，同 `assessChapterAdd`）。**「id 已经在了」不在这里拦**，理由同 `assessChapterAdd` 那一段：真的闸在后端（同一个 id 第二次
 * POST 回 409）。
 *
 * 字段行在这里拼、不走 `recordFaces`：落点那一行要说「排到 X 后面」（`ownerPlace`），`recordFaces` 只会把 id 翻成名字。
 */
function ownerAddVerdict(
  after: Fields,
  afterId: string | null,
  landed: (id: string) => boolean,
  apply: ChangeApply,
): ChangeVerdict {
  if (afterId !== null && !landed(afterId)) return { outcome: "missing", detail: { of: "structural", after } };
  return { outcome: "ready", detail: { of: "structural", before: {}, after }, apply };
}

/**
 * `story_line.add` —— 新添一条故事线。target `{after_id}`（`null` = 排在最前），payload `{id（后端铸好的）, title, color}`，
 * base `{siblings}`。判：落点非空而那条线不在 → `missing`。**不比 base**：别的线挪过不妨碍这一条落下，落点说的是「排在谁后面」。
 */
function assessStoryLineAdd(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "story_line.add";
  const id = str(payload, "id");
  const title = str(payload, "title");
  const color = str(payload, "color");
  const after = optStr(target, "after_id");
  if (id === null || id === "" || title === null || title.trim() === "" || color === null || after === null) {
    return { outcome: "unrecognised", kind };
  }
  /*
    作用描述、节点模板（C2 B 步）：10-10 之后新记的提议总带这两格（空也带），老提议没有。有就得成形（描述是字、模板合 `templateSide`），
    不成形整条认不出。卡上：描述不空摆一行、模板不空摆两行（叫什么、有哪几格），接在原来那几行后面；空的不摆（一行空着的「作用描述」
    读起来像是要把它清空，同卷纲那一格）。
  */
  const hasDescription = Object.prototype.hasOwnProperty.call(payload, "description");
  const hasFields = Object.prototype.hasOwnProperty.call(payload, "fields");
  const description = hasDescription ? str(payload, "description") : "";
  const fields = hasFields ? templateSide(payload["fields"]) : [];
  if (description === null || fields === null) return { outcome: "unrecognised", kind };
  return ownerAddVerdict(
    {
      title: { label: recordLabelOf(kind, "title"), value: title },
      color: { label: recordLabelOf(kind, "color"), value: color },
      afterId: ownerPlace(after.value, (lineId) => storyLineName(lineId, work)),
      ...lineSettingsFaces({
        ...(description === "" ? {} : { description }),
        ...(fields.length === 0 ? {} : { fields }),
      }),
    },
    after.value,
    (lineId) => work.storyLine(lineId) !== undefined,
    {
      to: "storyLineAdd",
      id,
      afterId: after.value,
      title,
      color,
      ...(hasDescription ? { description } : {}),
      ...(hasFields ? { fields } : {}),
    },
  );
}

/**
 * `volume.add` —— 新添一卷。payload `{volumeId（后端铸好的）, afterId, title, outline}`，target `{afterId}`，base `{siblings}`。
 * 判同 `story_line.add`。卷纲是空串就不摆那一行：一行空着的「卷纲」读起来像是要把卷纲清空。
 */
function assessVolumeAdd(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "volume.add";
  const volumeId = str(payload, "volumeId");
  const title = str(payload, "title");
  const outline = str(payload, "outline");
  const after = optStr(payload, "afterId");
  if (volumeId === null || volumeId === "" || title === null || title.trim() === "" || outline === null || after === null) {
    return { outcome: "unrecognised", kind };
  }
  const place = ownerPlace(after.value, (id) => volumeName(id, work));
  const fields: Fields =
    outline === ""
      ? { title: { label: recordLabelOf(kind, "title"), value: title }, afterId: place }
      : {
          title: { label: recordLabelOf(kind, "title"), value: title },
          outline: { label: recordLabelOf(kind, "outline"), value: outline },
          afterId: place,
        };
  return ownerAddVerdict(
    fields,
    after.value,
    (id) => work.volume(id) !== undefined,
    { to: "volumeAdd", volumeId, afterId: after.value, title, outline },
  );
}

/**
 * 改名那两类（`story_line.rename` / `volume.rename`），同 `chapter.rename`：那一条不在 → `missing`；现名 ≠ `base.title` →
 * `drifted`（「已经变过 · 线名 / 卷名」），照给采纳。
 */
function assessOwnerRename(
  kind: "story_line.rename" | "volume.rename",
  id: string | null,
  title: string | null,
  base: Record<string, unknown>,
  now: string | undefined,
  work: WorkText,
  apply: (id: string, title: string) => ChangeApply,
): ChangeVerdict {
  if (id === null || id === "" || title === null || title.trim() === "") return { outcome: "unrecognised", kind };
  const was = str(base, "title");
  if (was === null || now === undefined) return recordMissing(kind, { title }, work);
  const drift = was === now ? null : recordLabelOf(kind, "title");
  return recordVerdict(kind, { title: now }, { title }, work, drift, apply(id, title));
}

function assessStoryLineRename(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(target, "id");
  return assessOwnerRename(
    "story_line.rename",
    id,
    str(payload, "title"),
    base,
    id === null ? undefined : work.storyLine(id)?.title,
    work,
    (lineId, title) => ({ to: "storyLineRename", id: lineId, title }),
  );
}

function assessVolumeRename(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(payload, "volumeId");
  return assessOwnerRename(
    "volume.rename",
    id,
    str(payload, "title"),
    base,
    id === null ? undefined : work.volume(id)?.title,
    work,
    (volumeId, title) => ({ to: "volumeRename", volumeId, title }),
  );
}

/**
 * 挪动那两类（`story_line.move` / `volume.move`），同 `chapter.move` **不比 base**：只判落不落得下——那一条不在、落点非空而
 * 不在（或者就是它自己）→ `missing`。卡：「排到」一行（`ownerPlace`：「主线 后面」→「最前面」），前一侧是它现在排在哪儿，照摆
 * 不滤（理由同 `assessBeatMove`）。
 */
function assessOwnerMove(
  kind: "story_line.move" | "volume.move" | "card_category.move" | "material.move",
  id: string | null,
  after: { value: string | null } | null,
  now: { afterId: string | null } | undefined,
  landed: (id: string) => boolean,
  name: (id: string) => string,
  apply: (id: string, afterId: string | null) => ChangeApply,
): ChangeVerdict {
  if (id === null || id === "" || after === null) return { outcome: "unrecognised", kind };
  const side = (afterId: string | null): Fields => ({ afterId: ownerPlace(afterId, name) });
  const landingGone = after.value !== null && (after.value === id || !landed(after.value));
  if (now === undefined || landingGone) {
    return { outcome: "missing", detail: { of: "structural", after: side(after.value) } };
  }
  return recordOutcome(
    { of: "structural", before: side(now.afterId), after: side(after.value) },
    null,
    apply(id, after.value),
  );
}

function assessStoryLineMove(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(target, "id");
  return assessOwnerMove(
    "story_line.move",
    id,
    optStr(payload, "after_id"),
    id === null ? undefined : work.storyLine(id),
    (lineId) => work.storyLine(lineId) !== undefined,
    (lineId) => storyLineName(lineId, work),
    (lineId, afterId) => ({ to: "storyLineMove", id: lineId, afterId }),
  );
}

function assessVolumeMove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(payload, "volumeId");
  return assessOwnerMove(
    "volume.move",
    id,
    optStr(payload, "afterId"),
    id === null ? undefined : work.volume(id),
    (volumeId) => work.volume(volumeId) !== undefined,
    (volumeId) => volumeName(volumeId, work),
    (volumeId, afterId) => ({ to: "volumeMove", volumeId, afterId }),
  );
}

/**
 * 删一条线 / 一卷那两类。那一条不在 → `missing`。**里头现在有东西 → `drifted`、不给采纳**（`apply: null` + `why`）：删线会连
 * 线下的计划节点一起删、删卷后端只删空卷（be 接口说明 §2「采纳前线下有节点就判不能采纳」）。提议那一刻是空的（后端提议时就
 * 拒了不空的），是后来挂上的。卡上说的是 `why` 那一句人话，不是 422 的原文。
 *
 * 卡：一行「故事线 / 卷　~~〈名字〉~~ → 删除」（CONTROL：删除摆名字），同章节删除那一行的样子。
 */
function assessOwnerRemove(
  kind: "story_line.remove" | "volume.remove" | "material.remove",
  key: "lineId" | "volumeId" | "materialId",
  id: string | null,
  name: string,
  held: number | undefined,
  why: (count: number) => string,
  apply: (id: string) => ChangeApply,
): ChangeVerdict {
  if (id === null || id === "") return { outcome: "unrecognised", kind };
  const label = recordLabelOf(kind, key);
  const after: Fields = { [key]: { label, value: REMOVED } };
  if (held === undefined) return { outcome: "missing", detail: { of: "structural", after } };
  const detail: StructuralDetail = { of: "structural", before: { [key]: { label, value: name } }, after };
  if (held > 0) return { outcome: "drifted", detail, changedField: null, apply: null, why: why(held) };
  return recordOutcome(detail, null, apply(id));
}

/** 删线不给采纳时卡上那一句。 */
export const LINE_HAS_NODES = (count: number): string =>
  `这条故事线下现在挂着 ${count} 个计划节点，删线会把它们一起删掉；先把节点挪到别的线上或删掉，再来采纳`;
/** 删卷不给采纳时卡上那一句。 */
export const VOLUME_HAS_CHAPTERS = (count: number): string =>
  `这一卷里现在还有 ${count} 章，卷只能空着的时候删；先把章移到别的卷，再来采纳`;

function assessStoryLineRemove(
  target: Record<string, unknown>,
  _payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(target, "id");
  const now = id === null ? undefined : work.storyLine(id);
  return assessOwnerRemove(
    "story_line.remove",
    "lineId",
    id,
    now?.title ?? str(base, "title") ?? id ?? "",
    now?.nodeCount,
    LINE_HAS_NODES,
    (lineId) => ({ to: "storyLineRemove", id: lineId }),
  );
}

function assessVolumeRemove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(payload, "volumeId");
  const now = id === null ? undefined : work.volume(id);
  return assessOwnerRemove(
    "volume.remove",
    "volumeId",
    id,
    now?.title ?? str(base, "title") ?? id ?? "",
    now?.chapterCount,
    VOLUME_HAS_CHAPTERS,
    (volumeId) => ({ to: "volumeRemove", volumeId }),
  );
}

/* ==========================================================================
 * 设定卡的分类（`card_category.*`，D，作者 10-14：「现在工具能增删改查分类卡的分类包括模板吗，不能的话加对应工具」）
 *
 * 五类，照故事线那五类做（`story_line.*`，同一套判法、同一套卡面）：新建、改名、挪、删、改设置（描述 / 正文模板 / 字段表，一条只改一样）。
 * 卡上那几行的字照世界观左栏分类编辑那几格（`WorldSettingRail.tsx` 的 `CategoryEditor`：分类名、描述、正文模板、字段）。
 * ========================================================================== */

const CATEGORY_NAME_LABEL = "分类名";
const CATEGORY_KIND_LABEL = "种类";
const CATEGORY_DESCRIPTION_LABEL = "描述";
const CATEGORY_TEMPLATE_LABEL = "正文模板";
const CATEGORY_FIELD_LABEL = "字段";
/** 删分类那一行的标签（同删线那一行的「故事线」）。 */
const CATEGORY_LABEL = "分类";
/** 「概念分类」「关系分类」：同左栏分类编辑抬头那一行（`CategoryEditor` 的「概念分类」）。 */
const CATEGORY_KIND_WORD: Readonly<Record<CardKind, string>> = { concept: "概念分类", relation: "关系分类" };
/** 字段表那几行的键：`categoryField:<字段 id>`。不借 `field:`（`CARD_FIELD_KEY_PREFIX`）——那一个是卡上字段**值**那几格，live 那一头按它认。 */
export const CATEGORY_FIELD_KEY_PREFIX = "categoryField:";

/** 一类分类按清单的先后（`position`）。`cardCategories` 缺了就是一个都没有（同 `WorkText.cardCategories` 的口径）。 */
export function categoryGroup(categories: readonly CardCategory[] | undefined, kind: CardKind): CardCategory[] {
  return (categories ?? []).filter((one) => one.kind === kind).sort((a, b) => a.position - b.position);
}

function categoryById(categories: readonly CardCategory[] | undefined, id: string): CardCategory | undefined {
  return (categories ?? []).find((one) => one.id === id);
}

/**
 * 一个分类在卡上叫什么：现在的名字；查不到退回给的名字（提议那一刻记下的 `base.name`），再问这条对话里还待处理的新建分类（`pendingName`，
 * 「甲（还没应用）」，CONTROL 10-15），再退回 id——像编号的不印（作者 10-15：「删除一切莫名其妙出现的编号」），说「书里没有的一个分类」。
 */
function categoryName(id: string | null, work: WorkText, fallback: string | null = null): string {
  if (id === null) return fallback ?? "";
  return categoryById(work.cardCategories, id)?.name ?? fallback ?? work.pendingName?.(id) ?? (looksLikeId(id) ? "书里没有的一个分类" : id);
}

function cardsUsingCategory(work: WorkText, kind: CardKind, name: string): number {
  return work.categoryCardCount?.(kind, name) ?? 0;
}

/** 一个字段一句：「境界（单选：练气、金丹）」（同节点模板那一行的写法，`templateFieldsWords`）。 */
function fieldWords(field: FieldDef): string {
  return templateFieldsWords([field]) ?? field.name;
}

/** 一个分类上有什么（新建、删除那两类卡上那几行）：描述、正文模板、字段，空的不摆（一行空着的「描述」读起来像是要把它清空，同卷纲那一格）。 */
function categoryContentFaces(spec: { description: string; template: string; fields: readonly FieldDef[] }): Fields {
  const faces: Fields = {};
  if (spec.description !== "") faces.description = { label: CATEGORY_DESCRIPTION_LABEL, value: spec.description };
  if (spec.template !== "") faces.template = { label: CATEGORY_TEMPLATE_LABEL, value: spec.template };
  const words = templateFieldsWords(spec.fields);
  if (words !== null) faces.fields = { label: CATEGORY_FIELD_LABEL, value: words };
  return faces;
}

/**
 * 字段表从 `was` 换成 `will`，卡上那几行：**只摆真的变了的那几个字段**，一个字段一行（键 `categoryField:<id>`）——加的只摆新的（绿），
 * 删的「~~境界（单选：…）~~ → 删除」，改了名字 / 选项的「~~旧的~~ → 新的」。同 id 就是同一个字段（改名、改选项文字不丢值，值按 id 存）。
 * 先后：新表里的先后，删掉的接在后面。一行都没有（只换了先后，或者本来就是这一份）回两份空的，由调用的那一处决定摆什么。
 */
function categoryFieldsFaces(was: readonly FieldDef[], will: readonly FieldDef[]): { before: Fields; after: Fields } {
  const before: Fields = {};
  const after: Fields = {};
  for (const field of will) {
    const key = `${CATEGORY_FIELD_KEY_PREFIX}${field.id}`;
    const old = was.find((one) => one.id === field.id);
    if (old !== undefined && sameTemplate([old], [field])) continue;
    if (old !== undefined) before[key] = { label: CATEGORY_FIELD_LABEL, value: fieldWords(old) };
    after[key] = { label: CATEGORY_FIELD_LABEL, value: fieldWords(field) };
  }
  for (const field of was) {
    if (will.some((one) => one.id === field.id)) continue;
    const key = `${CATEGORY_FIELD_KEY_PREFIX}${field.id}`;
    before[key] = { label: CATEGORY_FIELD_LABEL, value: fieldWords(field) };
    after[key] = { label: CATEGORY_FIELD_LABEL, value: REMOVED };
  }
  return { before, after };
}

/** 一行都没变时（见上）：整份字段表一行（「字段：境界（…）；阵营（…）」），两侧各一份。一张空卡读不出它想改什么（同 `card.field_values`）。 */
function categoryFieldsShown(was: readonly FieldDef[], will: readonly FieldDef[]): { before: Fields; after: Fields } {
  const faces = categoryFieldsFaces(was, will);
  if (Object.keys(faces.after).length > 0) return faces;
  return {
    before: { fields: { label: CATEGORY_FIELD_LABEL, value: templateFieldsWords(was) } },
    after: { fields: { label: CATEGORY_FIELD_LABEL, value: templateFieldsWords(will) } },
  };
}

/** 提议那一刻算好的「换字段表会清掉几张卡上的值」（`base.impact`，后端 `card_categories.fields_impact`，连各时间点的历史一起算）。 */
type CategoryValuesImpact = {
  cards: number;
  fields: { name: string; cards: number }[];
  options: { fieldName: string; label: string; cards: number }[];
};

function categoryImpactOf(value: unknown): CategoryValuesImpact | null {
  if (!isRecord(value) || typeof value.cards !== "number") return null;
  const count = (one: Record<string, unknown>) => (typeof one.cards === "number" ? one.cards : 0);
  const fields = (Array.isArray(value.fields) ? value.fields : []).filter(isRecord).map((one) => ({
    name: str(one, "name") ?? "",
    cards: count(one),
  }));
  const options = (Array.isArray(value.options) ? value.options : []).filter(isRecord).map((one) => ({
    fieldName: str(one, "fieldName") ?? "",
    label: str(one, "label") ?? "",
    cards: count(one),
  }));
  return { cards: value.cards, fields, options };
}

/** 「会清掉 3 张卡上的值：「境界」2 张卡、「阵营」的选项「反派」1 张卡」——同删字段那个确认框的说法（`fieldDropMessage`）、同故事线那一句的拼法。 */
export const CATEGORY_FIELDS_DROPS = (impact: CategoryValuesImpact): string => {
  const parts = [
    ...impact.fields.map((one) => `「${one.name}」${one.cards} 张卡`),
    ...impact.options.map((one) => `「${one.fieldName}」的选项「${one.label}」${one.cards} 张卡`),
  ];
  return `会清掉 ${impact.cards} 张卡上的值${parts.length === 0 ? "" : `：${parts.join("、")}`}`;
};

/** 那一句挂在「改完之后」那一侧的最后一行（`采纳后`，同 `impactFaces`），只有换字段表、真的会清掉值的时候才有。`value` 同 `impactFaces`（现算的那一份）。 */
function categoryImpactFaces(value: unknown): Fields {
  const impact = categoryImpactOf(value);
  if (impact === null || impact.cards <= 0) return {};
  return { impact: { label: "采纳后", value: CATEGORY_FIELDS_DROPS(impact) } };
}

/** 一个分类的设置（`card_category.settings` 的 payload、采纳记录 `cardCategorySettings` 两侧）：描述 / 正文模板 / 字段表里的**恰好一样**。 */
export type CategorySettings = { description?: string; template?: string; fields?: FieldDef[] };

/** payload / 采纳记录一侧：恰好一个键，描述、正文模板是字，字段表合 `templateSide`；不是这个形状回 `null`（同 `lineSettingsSide`）。 */
function categorySettingsSide(source: unknown): CategorySettings | null {
  if (!isRecord(source)) return null;
  const keys = Object.keys(source);
  if (keys.length !== 1) return null;
  const key = keys[0];
  const one = source[key];
  if (key === "description" && typeof one === "string") return { description: one };
  if (key === "template" && typeof one === "string") return { template: one };
  if (key !== "fields") return null;
  const fields = templateSide(one);
  return fields === null ? null : { fields };
}

/** 新建 / 改名撞上同一类里已有的名字时卡上那一句：同一类里分类名不能重（后端 409 `category_exists`）。 */
export const CATEGORY_NAME_TAKEN = (kind: CardKind, name: string): string =>
  `${CATEGORY_KIND_WORD[kind]}里已经有叫「${name}」的了，同一类里分类名不能重；先把那一个改个名，再来采纳`;
/** 删分类不给采纳时卡上那一句。 */
export const CATEGORY_HAS_CARDS = (count: number): string =>
  `这个分类现在还有 ${count} 张卡在用，删掉它这几张卡会变成未分类；先把卡换到别的分类，再来采纳`;

/**
 * `card_category.add` —— 新建一个分类。target `{card_kind, after_id}`（`after_id` 为 `null` = 这一类的最前），payload `{id（后端铸好的）,
 * name, description, template, fields}`（五格总带，空也带），base `{siblings}`。
 *
 * 判：落点非空而这一类里没有那个分类 → `missing`；**这一类里已经有同名的分类 → 不给采纳**（`drifted` + `apply: null` + `why`）：同一类里分类名
 * 不能重（后端建的那一刻 409）。常见的来路是建卡、换分类时后端自动加的（作者先采纳了同一轮里那条「新建设定卡 · 分类：人物」）。**不比 base**：
 * 别的分类挪过不妨碍这一条落下（同 `story_line.add`）。卡上：分类名、种类、排到哪儿，描述 / 正文模板 / 字段不空的各一行，「前」那一侧空着。
 */
function assessCardCategoryAdd(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "card_category.add";
  const cardKind = str(target, "card_kind");
  const after = optStr(target, "after_id");
  const id = str(payload, "id");
  const name = str(payload, "name");
  const description = str(payload, "description");
  const template = str(payload, "template");
  const fields = templateSide(payload["fields"]);
  if (
    !isCardKind(cardKind) ||
    after === null ||
    id === null ||
    id === "" ||
    name === null ||
    name.trim() === "" ||
    description === null ||
    template === null ||
    fields === null
  ) {
    return { outcome: "unrecognised", kind };
  }
  const group = categoryGroup(work.cardCategories, cardKind);
  const faces: Fields = {
    name: { label: CATEGORY_NAME_LABEL, value: name },
    cardKind: { label: CATEGORY_KIND_LABEL, value: CATEGORY_KIND_WORD[cardKind] },
    afterId: ownerPlace(after.value, (one) => categoryName(one, work)),
    ...categoryContentFaces({ description, template, fields }),
  };
  if (after.value !== null && !group.some((one) => one.id === after.value)) {
    return { outcome: "missing", detail: { of: "structural", after: faces } };
  }
  const detail: StructuralDetail = { of: "structural", before: {}, after: faces };
  if (group.some((one) => one.name === name)) {
    return { outcome: "drifted", detail, changedField: null, apply: null, why: CATEGORY_NAME_TAKEN(cardKind, name) };
  }
  return {
    outcome: "ready",
    detail,
    apply: { to: "cardCategoryAdd", id, cardKind, afterId: after.value, name, description, template, fields },
  };
}

/**
 * `card_category.rename` —— 改一个分类的名字。target `{id, card_kind}`，payload `{name}`，base `{exists, name（旧名）, cards}`。
 *
 * 判同 `story_line.rename`：分类不在 → `missing`；现名 ≠ `base.name` → `drifted`（「已经变过 · 分类名」），照给采纳。**新名和同一类里另一个分类
 * 撞了 → 不给采纳**（后端 409，同新建那一类）。卡上：「分类名 ~~人物~~ → 角色」，有卡用它时再一行「跟着改名 3 张卡」（后端在同一个事务里把
 * 这一类里用旧名的卡一起改名，作者在左栏改名时那个确认框说的也是这件事）。
 */
function assessCardCategoryRename(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "card_category.rename";
  const id = str(target, "id");
  const name = str(payload, "name");
  if (id === null || id === "" || name === null || name.trim() === "") return { outcome: "unrecognised", kind };
  const was = str(base, "name");
  const now = categoryById(work.cardCategories, id);
  const after: Fields = { name: { label: CATEGORY_NAME_LABEL, value: name } };
  if (!exists(base) || was === null || now === undefined) {
    return { outcome: "missing", detail: { of: "structural", after } };
  }
  const cards = cardsUsingCategory(work, now.kind, now.name);
  const detail: StructuralDetail = {
    of: "structural",
    before: { name: { label: CATEGORY_NAME_LABEL, value: now.name } },
    after: cards > 0 ? { ...after, cards: { label: "跟着改名", value: `${cards} 张卡` } } : after,
  };
  if (categoryGroup(work.cardCategories, now.kind).some((one) => one.id !== id && one.name === name)) {
    return { outcome: "drifted", detail, changedField: null, apply: null, why: CATEGORY_NAME_TAKEN(now.kind, name) };
  }
  return recordOutcome(detail, was === now.name ? null : CATEGORY_NAME_LABEL, { to: "cardCategoryRename", id, name });
}

/**
 * `card_category.move` —— 同一类里挪一个分类。target `{id, card_kind}`，payload `{after_id}`（`null` = 排到最前），base `{siblings}`。判同
 * `story_line.move`（`assessOwnerMove`）：**不比 base**，只判落不落得下——分类不在、落点非空而不在这一类里（或者就是它自己）→ `missing`。
 */
function assessCardCategoryMove(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(target, "id");
  const now = id === null ? undefined : categoryById(work.cardCategories, id);
  const group = now === undefined ? [] : ids(categoryGroup(work.cardCategories, now.kind));
  return assessOwnerMove(
    "card_category.move",
    id,
    optStr(payload, "after_id"),
    now === undefined ? undefined : { afterId: previousOf(group, now.id) },
    (one) => group.includes(one),
    (one) => categoryName(one, work),
    (categoryId, afterId) => ({ to: "cardCategoryMove", id: categoryId, afterId }),
  );
}

/**
 * `card_category.remove` —— 删一个分类。target `{id, card_kind}`，payload `{}`，base `{exists, name, description, template, fields, position}`。
 *
 * 判同 `story_line.remove`：分类不在 → `missing`；**现在有卡在用它 → 不给采纳**（`drifted` + `apply: null` + `why`）：删了这几张卡会变成未分类，
 * 那不是这一条提议说的事（提议那一刻后端只给一张卡都没用的分类提删除，是后来又挂上的）。卡上：「分类 ~~人物~~ → 删除」，上面写着的描述 / 正文
 * 模板 / 字段各一行跟着划掉（作者看得见删掉的是什么，撤回会照原样建回来）。
 */
function assessCardCategoryRemove(
  target: Record<string, unknown>,
  _payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "card_category.remove";
  const id = str(target, "id");
  if (id === null || id === "") return { outcome: "unrecognised", kind };
  const now = categoryById(work.cardCategories, id);
  const shown = now ?? {
    name: str(base, "name") ?? categoryName(id, work),
    description: str(base, "description") ?? "",
    template: str(base, "template") ?? "",
    fields: templateSide(base["fields"]) ?? [],
  };
  const content = categoryContentFaces(shown);
  const after: Fields = { category: { label: CATEGORY_LABEL, value: REMOVED } };
  for (const [key, view] of Object.entries(content)) after[key] = { label: view.label, value: REMOVED };
  if (now === undefined) return { outcome: "missing", detail: { of: "structural", after } };
  const detail: StructuralDetail = { of: "structural", before: { category: { label: CATEGORY_LABEL, value: now.name }, ...content }, after };
  const held = cardsUsingCategory(work, now.kind, now.name);
  if (held > 0) return { outcome: "drifted", detail, changedField: null, apply: null, why: CATEGORY_HAS_CARDS(held) };
  return recordOutcome(detail, null, { to: "cardCategoryRemove", id });
}

/**
 * `card_category.settings` —— 改一个分类的描述 / 正文模板 / 字段表（`propose_card_category` 的 `set_description` / `set_template` /
 * `set_fields`），一条只改一样。target `{id, card_kind}`，payload 恰好一格，base `{exists, name, description, template, fields, impact?}`
 * （`impact` 只在改字段表时有，是采纳会清掉几张卡上的值，提议那一刻算的）。
 *
 * - **描述、正文模板**是一段字，detail 走文本那一形（`textDetail`，同 `chapter.outline`）：卡上逐字的淡红淡绿，正文模板常常是好几段。
 * - **字段表**一个字段一行（`categoryFieldsFaces`）：加了 / 删了 / 改了哪几个字段和选项；会清掉值时最后一行「采纳后 会清掉 N 张卡上的值：……」
 *   ——按现在的书现算（同 `assessStoryLineSettings`）；~~作者点采纳就是确认，接线层据此带 `dropValues`~~（EXP-BATCH4 P2）：采纳时后端 409 就问作者。
 * - **落不下去 → `missing`**：分类不在了、提议那一刻就不在；新字段表里有一格和现在同 id 却换了类型（后端 422，作者那一侧也不许改类型）。
 * - **只比要改的那一样**（现值 vs `base` 里那一样）→ `drifted`（「已经变过 · 描述 / 正文模板 / 字段」），照给采纳，同 `story_line.settings`。
 */
function assessCardCategorySettings(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "card_category.settings";
  const id = str(target, "id");
  const settings = categorySettingsSide(payload);
  if (id === null || id === "" || settings === null) return { outcome: "unrecognised", kind };
  const found = categoryById(work.cardCategories, id);
  const category = exists(base) ? found : undefined;
  const gone = category === undefined;
  const textKey = settings.description !== undefined ? "description" : settings.template !== undefined ? "template" : null;
  if (textKey !== null) {
    const proposed = settings[textKey] ?? "";
    if (category === undefined) return textMissing(proposed);
    const now = category[textKey];
    const detail = textDetail(now, proposed);
    const apply: ChangeApply =
      textKey === "description"
        ? { to: "cardCategorySettings", id, description: proposed }
        : { to: "cardCategorySettings", id, template: proposed };
    if (now === (str(base, textKey) ?? "")) return { outcome: "ready", detail, apply };
    return {
      outcome: "drifted",
      detail,
      changedField: textKey === "description" ? CATEGORY_DESCRIPTION_LABEL : CATEGORY_TEMPLATE_LABEL,
      apply,
    };
  }
  const fields = settings.fields ?? [];
  const impact = categoryImpactFaces(dropImpactOf(work, kind, id, fields, base));
  const then = templateSide(base["fields"]) ?? [];
  const current = category?.fields ?? [];
  const retyped = fields.some((field) => current.some((one) => one.id === field.id && one.type !== field.type));
  if (gone || retyped) {
    return { outcome: "missing", detail: { of: "structural", after: { ...categoryFieldsShown(gone ? then : current, fields).after, ...impact } } };
  }
  const faces = categoryFieldsShown(current, fields);
  return recordOutcome(
    { of: "structural", before: faces.before, after: { ...faces.after, ...impact } },
    sameTemplate(current, then) ? null : CATEGORY_FIELD_LABEL,
    { to: "cardCategorySettings", id, fields },
  );
}

/* ==========================================================================
 * 改节拍的一格（H 单，`beat.fields`）：名字 / 颜色 / 跟着正文长
 * ========================================================================== */

/** `before` / `after` 那一侧：恰好一格、类型对（名字、颜色是字，「跟着正文长」是真假）。别的形状读不懂。 */
function beatFieldsSide(source: Record<string, unknown>, key: string): BeatFieldsPatch | null {
  const side = source[key];
  if (!isRecord(side)) return null;
  const keys = Object.keys(side);
  if (keys.length !== 1) return null;
  const [name] = keys;
  const value = side[name];
  if ((name === "title" || name === "color") && typeof value === "string") return { [name]: value };
  if (name === "tailFollowing" && typeof value === "boolean") return { tailFollowing: value };
  return null;
}

/**
 * `beat.fields`：payload `{beatId, before: {一格}, after: {一格}}`，base `{chapterId, before: {同一格}}`。卡上一格一行（同节拍新增那几格的叫法：
 * 名字 / 颜色 / 跟着正文长）。漂移只比这一格（作者改过别的格不碍事，同 `material.edit`），比的是提议那一刻（`base.before`）。
 */
function assessBeatFields(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "beat.fields";
  const beatId = str(payload, "beatId");
  const after = beatFieldsSide(payload, "after");
  if (beatId === null || beatId === "" || after === null || after.title?.trim() === "") return { outcome: "unrecognised", kind };
  const key = Object.keys(after)[0] as keyof BeatFieldsPatch;
  const now = work.beat(beatId);
  const was = beatFieldsSide(base, "before");
  if (now === undefined || was === null) return recordMissing(kind, after, work);
  const current = { title: now.title, color: now.color, tailFollowing: now.tailFollowing }[key];
  return recordVerdict(
    kind,
    { [key]: current },
    after,
    work,
    current !== was[key] ? recordLabelOf(kind, key) : null,
    { to: "beatFields", beatId, patch: after },
  );
}

/** 「节拍修改」那张卡的标题名：改名是「旧名 → 新名」（旧名取提议那一刻的），别的格是那一拍现在的名字。 */
function beatFieldsSubject(payload: Record<string, unknown>, base: Record<string, unknown>, work: WorkText): string {
  const id = str(payload, "beatId");
  const now = id === null ? undefined : work.beat(id)?.title;
  const was = isRecord(base["before"]) ? str(base["before"], "title") : null;
  const will = isRecord(payload["after"]) ? str(payload["after"], "title") : null;
  const name = now ?? (id !== null && looksLikeId(id) ? "书里没有的一个节拍" : (id ?? ""));
  return will === null ? name : renamed(was ?? name, will);
}

/* ==========================================================================
 * 时间轴分组：新建 / 解散（H 单）。走稿子那一族（一格一行），不进结构族的合并视图
 * ========================================================================== */

/**
 * `time.folder.add`：payload `{folderId, parentId, afterId, title, description}`（`parentId` / `afterId` 为 `null` 是最上层 / 排在最前），
 * base `{exists: false, folderId, siblings}`。判：上级不是分组（或不在了）、前一个不在那一层 → `missing`；否则 `ready`（新添，「前」空着）。
 */
function assessTimeFolderAdd(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "time.folder.add";
  const folderId = str(payload, "folderId");
  const title = str(payload, "title");
  const parent = optStr(payload, "parentId");
  const after = optStr(payload, "afterId");
  if (folderId === null || folderId === "" || title === null || title.trim() === "" || parent === null || after === null) {
    return { outcome: "unrecognised", kind };
  }
  const fields = { title, parentId: parent.value, afterId: after.value };
  const parentOk = parent.value === null || work.timePoint(parent.value)?.kind === "folder";
  const afterOk = after.value === null || work.timePoint(after.value)?.parentId === parent.value;
  if (!parentOk || !afterOk) return recordMissing(kind, fields, work);
  return recordVerdict(kind, {}, fields, work, null, {
    to: "timeFolderAdd",
    folderId,
    parentId: parent.value,
    afterId: after.value,
    title,
    description: str(payload, "description") ?? "",
  });
}

/** 解散之后里面那几个去哪儿：卡上那一句。 */
export const TIME_FOLDER_DISSOLVED = (count: number): string =>
  count > 0 ? `解散（里面 ${count} 个接到它原来的位置）` : "解散（里面是空的）";

/**
 * `time.folder.dissolve`：payload `{folderId}`，base `{exists, title, description, parentId, position, childIds, children}`。卡上「分组 〈名字〉
 * → 解散（里面 N 个接到它原来的位置）」。判：那个分组不在了 / 不是分组 → `missing`。
 */
function assessTimeFolderDissolve(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "time.folder.dissolve";
  const folderId = str(payload, "folderId");
  if (folderId === null || folderId === "") return { outcome: "unrecognised", kind };
  const label = recordLabelOf(kind, "folderId");
  const now = work.timePoint(folderId);
  const recorded = Array.isArray(base["childIds"]) ? base["childIds"].length : 0;
  if (now === undefined || now.kind !== "folder") {
    return { outcome: "missing", detail: { of: "structural", after: { folderId: { label, value: TIME_FOLDER_DISSOLVED(recorded) } } } };
  }
  return recordOutcome(
    {
      of: "structural",
      before: { folderId: { label, value: now.title } },
      after: { folderId: { label, value: TIME_FOLDER_DISSOLVED(now.childCount ?? recorded) } },
    },
    null,
    { to: "timeFolderDissolve", folderId },
  );
}

/* ==========================================================================
 * 参考资料挪 / 删（H 单，作者 10-15「建议做的全做」）：照卷那两类（全书一组、按位置排）
 * ========================================================================== */

/** 一份参考资料叫什么；查不到、原值又像编号就说「书里没有的一份参考资料」，不印编号（作者 10-15）。 */
function materialName(id: string, work: WorkText): string {
  return work.material(id)?.title ?? (looksLikeId(id) ? "书里没有的一份参考资料" : id);
}

/** `material.move`：payload `{materialId, afterId}`（`null` = 排到最前），base `{exists, siblings}`。判法同 `volume.move`（不比 base，只判落不落得下）。 */
function assessMaterialMove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(payload, "materialId");
  return assessOwnerMove(
    "material.move",
    id,
    optStr(payload, "afterId"),
    id === null ? undefined : work.material(id),
    (materialId) => work.material(materialId) !== undefined,
    (materialId) => materialName(materialId, work),
    (materialId, afterId) => ({ to: "materialMove", materialId, afterId }),
  );
}

/**
 * `material.remove`：payload `{materialId}`，base `{exists, title, body, useWhen, position}`（撤回照它建回来）。参考资料底下没有挂着的东西，
 * 删它不连带别的（同删卷那一支，只是「里面有几样」恒为 0）。
 */
function assessMaterialRemove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const id = str(payload, "materialId");
  const now = id === null ? undefined : work.material(id);
  return assessOwnerRemove(
    "material.remove",
    "materialId",
    id,
    now?.title ?? str(base, "title") ?? "",
    now === undefined ? undefined : 0,
    () => "",
    (materialId) => ({ to: "materialRemove", materialId }),
  );
}

/* ==========================================================================
 * 写作守则改一格 / 删、改书名（F 单，作者 10-15「建议做的全做」）：都走稿子那一族（一格一行）
 * ========================================================================== */

/** 守则那三格里的一格；不是恰好一格、类型不对（正文不是字或者空白、启用不是布尔、范围不是库里存的那种样子）回 `null`。 */
function writingRuleEditSide(source: Record<string, unknown>, key: string): WritingRuleEditPatch | null {
  const side = source[key];
  if (!isRecord(side)) return null;
  const keys = Object.keys(side);
  if (keys.length !== 1) return null;
  if (keys[0] === "text") return typeof side.text === "string" && side.text.trim() !== "" ? { text: side.text } : null;
  if (keys[0] === "enabled") return typeof side.enabled === "boolean" ? { enabled: side.enabled } : null;
  // 适用范围（作者 10-21 使用意见第 8 条，`set_scope`）：整份，空 = 全部。
  if (keys[0] === "scope") return isScopeList(side.scope) ? { scope: [...side.scope] } : null;
  return null;
}

/** 两份适用范围是不是同一份（逐项比；库里存的都是按四档先后的样子）。不是数组的当不一样。 */
function sameScope(a: unknown, b: readonly RuleScope[]): boolean {
  return Array.isArray(a) && a.length === b.length && a.every((one, index) => one === b[index]);
}

/** 守则在卡上的名字：正文前十几个字（同「写作守则新增」那张卡的抬头）。「过程」那几句也用它（`VariantAWrite` 的 `lookupCardLabel`）。 */
export function ruleHead(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > RULE_TITLE_CHARS ? `${trimmed.slice(0, RULE_TITLE_CHARS)}…` : trimmed;
}

/** 一条守则叫什么：现在的正文头；查不到用提议那一刻记下的（`base.text`）；再不行像编号的不印，说「书里没有的一条守则」。 */
function ruleName(id: string | null, base: Record<string, unknown>, work: WorkText): string {
  const text = (id === null ? undefined : work.writingRule(id)?.text) ?? str(base, "text");
  if (text !== null) return ruleHead(text);
  return id !== null && looksLikeId(id) ? "书里没有的一条守则" : (id ?? "");
}

/** 删守则那一行摆的字：整条正文（守则就一句话，删了什么得看得见）；停用着的另说一声。 */
export const RULE_DISABLED_NOTE = "（停用中）";
function ruleWords(rule: { text: string; enabled: boolean }): string {
  return rule.enabled ? rule.text : `${rule.text}${RULE_DISABLED_NOTE}`;
}

/**
 * `writing.rule.edit`：payload `{ruleId, before: {一格}, after: {同一格}}`，那一格是 `text`（正文）/ `enabled`（启用）之一；base
 * `{exists: true, text, enabled}`（提议那一刻）。卡上一格一行：「守则」逐字、「启用」是 → 否。漂移只比这一格（作者改过另一格不碍事，同
 * `beat.fields`），比的是提议那一刻；正文折空白后比（同撤回「加进写作守则」那一支，作者重新断行不算改了它）。
 */
function assessWritingRuleEdit(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "writing.rule.edit";
  const ruleId = str(payload, "ruleId");
  const after = writingRuleEditSide(payload, "after");
  if (ruleId === null || ruleId === "" || after === null) return { outcome: "unrecognised", kind };
  const key = Object.keys(after)[0] as keyof WritingRuleEditPatch;
  const now = work.writingRule(ruleId);
  if (now === undefined) return recordMissing(kind, after, work);
  const current = now[key];
  const was = base[key];
  const moved =
    was !== undefined &&
    (key === "text" && typeof was === "string"
      ? foldSpaces(was) !== foldSpaces(now.text)
      : key === "scope"
        ? !sameScope(was, now.scope)
        : was !== current);
  return recordVerdict(kind, { [key]: current }, after, work, moved ? recordLabelOf(kind, key) : null, {
    to: "writingRuleEdit",
    ruleId,
    patch: after,
  });
}

/**
 * `writing.rule.remove`：payload `{ruleId}`，base `{exists: true, text, enabled, createdAt, updatedAt, sourceChangeItemId}`。卡上「守则
 * 〈整条正文〉 → 删除」（删的显示删了什么）。守则不在了 → `missing`。
 */
function assessWritingRuleRemove(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "writing.rule.remove";
  const ruleId = str(payload, "ruleId");
  if (ruleId === null || ruleId === "") return { outcome: "unrecognised", kind };
  const label = recordLabelOf(kind, "ruleId");
  const now = work.writingRule(ruleId);
  if (now === undefined) return { outcome: "missing", detail: { of: "structural", after: { ruleId: { label, value: REMOVED } } } };
  return recordOutcome(
    { of: "structural", before: { ruleId: { label, value: ruleWords(now) } }, after: { ruleId: { label, value: REMOVED } } },
    null,
    { to: "writingRuleRemove", ruleId },
  );
}

/**
 * `work.title`：payload `{title}`（新书名，后端 strip 过），base `{exists: true, title}`（提议那一刻的书名）。卡上「书名 旧 → 新」（单子：
 * 卡面写「书名：旧 → 新」）。作者后来改过书名 → 已经变过。接线层没给现在的书名就判找不到，不拿空串去比。
 */
function assessWorkTitle(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "work.title";
  const title = str(payload, "title");
  if (title === null || title.trim() === "") return { outcome: "unrecognised", kind };
  const now = work.workTitle;
  if (now === undefined) return recordMissing(kind, { title }, work);
  const was = str(base, "title");
  return recordVerdict(kind, { title: now }, { title }, work, was !== null && was !== now ? recordLabelOf(kind, "title") : null, {
    to: "workTitle",
    title,
  });
}

/* ==========================================================================
 * 对应正文那三类（`plan.node.ref.*`，作者 10-05）：计划节点落在书稿哪里
 * ========================================================================== */

/** 提议里一段对应正文那五格（蛇形，同 `plan.node.*`），读成这一端的样子。形状不对回 `null`。 */
function refCellsOf(source: Record<string, unknown>): { span: NarrativeSpan; timePointId: string | null } | null {
  const fromChapterId = str(source, "from_chapter_id");
  const toChapterId = str(source, "to_chapter_id");
  const fromBeat = optStr(source, "from_beat_id");
  const toBeat = optStr(source, "to_beat_id");
  const timePoint = optStr(source, "time_point_id");
  if (fromChapterId === null || fromChapterId === "" || toChapterId === null || toChapterId === "") return null;
  if (fromBeat === null || toBeat === null || timePoint === null) return null;
  return {
    span: { from: { chapterId: fromChapterId, beatId: fromBeat.value }, to: { chapterId: toChapterId, beatId: toBeat.value } },
    timePointId: timePoint.value,
  };
}

/** 两段对应正文起止一样吗（逐格比 id，不比名字：两章同名时比名字会把一次真的改动判成没变）。 */
function sameSpan(a: NarrativeSpan, b: NarrativeSpan): boolean {
  return (
    a.from.chapterId === b.from.chapterId &&
    (a.from.beatId ?? null) === (b.from.beatId ?? null) &&
    a.to.chapterId === b.to.chapterId &&
    (a.to.beatId ?? null) === (b.to.beatId ?? null)
  );
}

/**
 * 卡上那一段怎么说：「第3章 青绫纸 · 未拆的信 – 第4章 南市」，同 `model.ts` 的 `spanLabel`（计划页详情里对应正文那一行就是
 * 它拼的，两处说法一样）。章、节拍查的是**现在的名字**（同 `read_plan_node` 那一套）；查不到就原样摆 id，理由同 `renderValue`。
 */
export function refSpanFace(span: NarrativeSpan, work: WorkText): string {
  const label = (point: NarrativeSpan["from"]): string => {
    const chapter = work.chapter(point.chapterId);
    const heading = chapter?.label ?? chapter?.title ?? point.chapterId;
    if (!point.beatId) return heading;
    return `${heading} · ${work.beat(point.beatId)?.title ?? point.beatId}`;
  };
  const single = span.from.chapterId === span.to.chapterId && (span.from.beatId ?? null) === (span.to.beatId ?? null);
  return single ? label(span.from) : `${label(span.from)} – ${label(span.to)}`;
}

const REF_SPAN_LABEL = "对应正文";
const REF_TIME_LABEL = "对应时间";

/** 卡上那两行（一段对应正文、它的对应时间）。没挂对应时间的那一段不摆第二行。 */
function refFields(span: NarrativeSpan, timePointId: string | null, work: WorkText): Fields {
  const fields: Fields = { span: { label: REF_SPAN_LABEL, value: refSpanFace(span, work) } };
  if (timePointId !== null) {
    fields.timePointId = { label: REF_TIME_LABEL, value: work.timePoint(timePointId)?.title ?? timePointId };
  }
  return fields;
}

/** 这一段的起止和对应时间现在还落得下吗：两端的章在、节拍在而且还是那一章的、对应时间那一刻在。 */
function refLandingExists(span: NarrativeSpan, timePointId: string | null, work: WorkText): boolean {
  const pointFits = (point: NarrativeSpan["from"]): boolean =>
    work.chapter(point.chapterId) !== undefined &&
    (!point.beatId || work.beat(point.beatId)?.chapterId === point.chapterId);
  return pointFits(span.from) && pointFits(span.to) && (timePointId === null || work.timePoint(timePointId) !== undefined);
}

/**
 * `plan.node.ref.add` —— 给一个计划节点加一段对应正文，排在最后。target `{node_id}`，payload `{id, 五格}`，base
 * `{exists, node_id, title, ref_ids}`（`change_set.py` 的 `proposal_base`）。
 *
 * 判：节点不在、起止或对应时间落不下了 → `missing`；否则 `ready`，卡上只摆新的那一段（新建的记录，前一侧一行都不摆）。
 */
function assessPlanNodeRefAdd(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "plan.node.ref.add";
  const nodeId = str(target, "node_id");
  const refId = str(payload, "id");
  const cells = refCellsOf(payload);
  if (nodeId === null || nodeId === "" || refId === null || refId === "" || cells === null) {
    return { outcome: "unrecognised", kind };
  }
  const after = refFields(cells.span, cells.timePointId, work);
  if (work.planNode(nodeId) === undefined || !refLandingExists(cells.span, cells.timePointId, work)) {
    return { outcome: "missing", detail: { of: "structural", after } };
  }
  return recordOutcome(
    { of: "structural", before: {}, after },
    null,
    { to: "planNodeRefAdd", nodeId, refId, span: cells.span, timePointId: cells.timePointId },
  );
}

/**
 * `plan.node.ref.update` —— 把一段对应正文整段换成提议那一份。target `{node_id, ref_id}`，payload 五格，base 是提议那一刻
 * 那一段（`position` 和五格）。
 *
 * 判：节点或那一段不在、新的起止落不下 → `missing`；那一段现在和提议那一刻不一样了（作者自己拖过两端、换过对应时间）→
 * `drifted`（「已经变过 · 对应正文 / 对应时间」），照给采纳；否则 `ready`。卡上「前 → 后」**只摆真的变了的那几行**
 * （同 `recordFaces` 的口径）：只换了对应时间，就只有对应时间那一行。
 */
function assessPlanNodeRefUpdate(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "plan.node.ref.update";
  const nodeId = str(target, "node_id");
  const refId = str(target, "ref_id");
  const cells = refCellsOf(payload);
  if (nodeId === null || nodeId === "" || refId === null || refId === "" || cells === null) {
    return { outcome: "unrecognised", kind };
  }
  const now = work.planNode(nodeId)?.textRefs.find((ref) => ref.id === refId);
  if (now === undefined || !refLandingExists(cells.span, cells.timePointId, work)) {
    return { outcome: "missing", detail: { of: "structural", after: refFields(cells.span, cells.timePointId, work) } };
  }
  const before: Fields = {};
  const after: Fields = {};
  if (!sameSpan(now, cells.span)) {
    before.span = { label: REF_SPAN_LABEL, value: refSpanFace(now, work) };
    after.span = { label: REF_SPAN_LABEL, value: refSpanFace(cells.span, work) };
  }
  if (now.timePointId !== cells.timePointId) {
    const timeFace = (id: string | null) => (id === null ? null : work.timePoint(id)?.title ?? id);
    before.timePointId = { label: REF_TIME_LABEL, value: timeFace(now.timePointId) };
    after.timePointId = { label: REF_TIME_LABEL, value: timeFace(cells.timePointId) };
  }
  const was = refCellsOf(base);
  const drift =
    was === null
      ? null
      : !sameSpan(now, was.span)
        ? REF_SPAN_LABEL
        : now.timePointId !== was.timePointId
          ? REF_TIME_LABEL
          : null;
  return recordOutcome(
    { of: "structural", before, after },
    drift,
    { to: "planNodeRefUpdate", nodeId, refId, span: cells.span, timePointId: cells.timePointId },
  );
}

/**
 * `plan.node.ref.remove` —— 删一段对应正文。target `{node_id, ref_id}`，payload `{}`，base 同改那一类。
 *
 * 判：节点或那一段不在 → `missing`；那一段现在和提议那一刻不一样了 → `drifted`（删的还是这一段，照给采纳，卡上摆的是它
 * **现在**的样子）。卡：一行「对应正文　~~那一段~~ → 删除」，同删线、删卷那一行的样子。
 */
function assessPlanNodeRefRemove(
  target: Record<string, unknown>,
  _payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const kind = "plan.node.ref.remove";
  const nodeId = str(target, "node_id");
  const refId = str(target, "ref_id");
  if (nodeId === null || nodeId === "" || refId === null || refId === "") return { outcome: "unrecognised", kind };
  const after: Fields = { span: { label: REF_SPAN_LABEL, value: REMOVED } };
  const now = work.planNode(nodeId)?.textRefs.find((ref) => ref.id === refId);
  if (now === undefined) return { outcome: "missing", detail: { of: "structural", after } };
  const was = refCellsOf(base);
  const drift =
    was !== null && (!sameSpan(now, was.span) || now.timePointId !== was.timePointId) ? REF_SPAN_LABEL : null;
  return recordOutcome(
    { of: "structural", before: { span: { label: REF_SPAN_LABEL, value: refSpanFace(now, work) } }, after },
    drift,
    { to: "planNodeRefRemove", nodeId, refId },
  );
}

/**
 * **全仓唯一一处「这条提议是哪一类」的分岔。**
 *
 * 一个 kind 一行，行里三件事；三族实现分别定义在这一节上面（`assess*`）和下面的
 * 叠加视图那一节（`land*Step` / `locate*`）。它们分属两层、各自留在自己那一节里，
 * 这张表是它们唯一的会合处。
 *
 * `text.replace` 与 `text.insert` 的 `locate` 是同一段逻辑，两行各自指向同一个函数
 * ——**不许为了省一行把它们并成一条前缀匹配**。「以 `text.` 开头的都算章内改动」这种
 * 写法，会让一个还没实现的 `text.move` 在没人碰过这张表的情况下被悄悄当成 replace
 * 处理。表里有的才算数，表里没有的一律「我暂时不认识」。
 *
 * 用 `Map` 而不是对象字面量，是因为键来自后端递过来的 `item.kind`：对象上一条
 * `kind` 叫 `"constructor"` 或 `"toString"` 的畸形条目会查到 `Object.prototype` 上的
 * 东西，于是它不再是「我暂时不认识」，而是一次读属性时的崩溃——整个面板白屏。
 */
const CHANGE_KINDS = new Map<string, ChangeKindSpec>([
  [
    "text.replace",
    {
      shape: "text",
      assess: assessText(assessTextReplace),
      land: landTextReplaceStep,
      locate: locateChapter,
      baseText: (base) => str(base, "text"),
    },
  ],
  [
    "text.insert",
    {
      shape: "text",
      assess: assessText(assessTextInsert),
      land: landTextInsertStep,
      locate: locateChapter,
      baseText: (base) => str(base, "text"),
    },
  ],
  [
    "plan.node.body",
    {
      shape: "text",
      assess: assessNodeBody,
      land: landNodeBodyStep,
      locate: locateNodeBody,
      baseText: (base) => str(base, "body"),
    },
  ],
  [
    "card.description",
    {
      shape: "text",
      // 这两处 `target` 不传进去是**故意的**：认哪张卡、改哪一刻，全部只看 `base`
      // （理由见 `assessCardDescription` 和 `locateCardDescription`）。签名上就拿不到，
      // 才不会有人顺手把 AI 自报的那个 `kind` 读回去。`land` 那一支相反——见上面。
      assess: (_target, payload, base, work) => assessCardDescription(payload, base, work),
      land: landCardDescriptionStep,
      locate: (_target, base, work) => locateCardDescription(base, work),
      baseText: (base) => str(base, "description"),
    },
  ],
  [
    "time.point.rename",
    {
      shape: "structural",
      family: "time",
      assess: assessTimePointRename,
      merge: mergeTimePointRename,
      locate: locateTimePoint,
    },
  ],
  [
    "time.point.move",
    {
      shape: "structural",
      family: "time",
      assess: assessTimePointMove,
      merge: mergeTimePointMove,
      locate: locateTimePoint,
    },
  ],
  [
    "time.point.remove",
    {
      shape: "structural",
      family: "time",
      assess: assessTimePointRemove,
      merge: mergeTimePointRemove,
      locate: locateTimePoint,
    },
  ],
  [
    "card.existence",
    {
      shape: "structural",
      // 在场区间的两头存的是**时刻 id**（`exists_from` / `exists_until`），所以这一行
      // 也归时刻族——「哪一族」说的是 id 指着什么，不是这条 kind 改的是哪种卡。
      family: "time",
      // 和 `card.description` 那一行同一个道理：认哪张卡只看 `base`，签名上就拿不到
      // AI 自报的 `target.kind`。
      assess: (_target, payload, base, work) => assessCardExistence(payload, base, work),
      merge: mergeCardExistence,
      locate: (_target, base, work) => locateCardExistence(base, work),
    },
  ],
  [
    "time.point.add",
    {
      shape: "structural",
      family: "time",
      assess: assessTimePointAdd,
      merge: mergeTimePointAdd,
      locate: locateTimePointAdd,
    },
  ],
  [
    "plan.node.add",
    {
      shape: "structural",
      family: "plan",
      assess: assessPlanNodeAdd,
      merge: mergePlanNodeAdd,
      locate: locatePlanNodeAdd,
    },
  ],
  [
    "plan.node.remove",
    {
      shape: "structural",
      family: "plan",
      assess: assessPlanNodeRemove,
      merge: mergePlanNodeRemove,
      locate: locatePlanNode,
    },
  ],
  [
    "plan.node.move",
    {
      shape: "structural",
      family: "plan",
      assess: assessPlanNodeMove,
      merge: mergePlanNodeMove,
      // 和上面一行**共用同一个 `locate`**：删和移落在同一条记录上，那是同一格
      // （§8.4 规则 1）。两行各自指向它，不合并成一条前缀匹配——理由见这张表上面那段。
      locate: locatePlanNode,
    },
  ],
  [
    "relation.add",
    {
      shape: "structural",
      family: "relation",
      assess: assessRelationAdd,
      merge: mergeRelationAdd,
      locate: locateRelationAdd,
    },
  ],
  [
    "relation.remove",
    {
      shape: "structural",
      family: "relation",
      assess: assessRelationRemove,
      merge: mergeRelationRemove,
      locate: locateRelation,
    },
  ],
  [
    "chapter.rename",
    {
      shape: "record",
      assess: assessChapterRename,
      locate: locateNothing,
    },
  ],
  [
    "material.edit",
    {
      shape: "record",
      assess: assessMaterialEdit,
      locate: locateNothing,
    },
  ],
  [
    "card.fields",
    {
      shape: "record",
      assess: assessCardFields,
      locate: locateNothing,
    },
  ],
  /*
   * 第 61 类（E 单，作者 10-15）：删一张概念卡，外键连带删掉它两端的关系卡。走这一族（不进合并视图），理由写在 `assessCardRemove` 上。同一张卡
   * 的两版互为替代（`change-kind-lineages.json`）。
   */
  [
    "card.remove",
    {
      shape: "record",
      assess: assessCardRemove,
      locate: locateNothing,
    },
  ],
  /*
   * 第 46 类（C2，作者 10-10）：从某一刻起改一张设定卡的几格字段值。同 `card.fields` 走这一族（只比要改的那几格、卡上一格一行），不进
   * 合并视图。同一张卡、同一刻、改的同一组格子的几条才是互相替代的候选——分组在后端（`variantGroup` 按「卡 + 时刻 + 哪几格」）。
   */
  [
    "card.field_values",
    {
      shape: "record",
      assess: assessCardFieldValues,
      locate: locateNothing,
    },
  ],
  [
    "writing.rule.add",
    {
      shape: "record",
      assess: assessWritingRuleAdd,
      locate: locateNothing,
    },
  ],
  // 写作守则改一格 / 删、改书名（F 单）。
  [
    "writing.rule.edit",
    {
      shape: "record",
      assess: assessWritingRuleEdit,
      locate: locateNothing,
    },
  ],
  [
    "writing.rule.remove",
    {
      shape: "record",
      assess: assessWritingRuleRemove,
      locate: locateNothing,
    },
  ],
  [
    "work.title",
    {
      shape: "record",
      assess: assessWorkTitle,
      locate: locateNothing,
    },
  ],
  [
    "chapter.add",
    {
      shape: "record",
      // 类名照「过程」里那个中文工具名去掉「提议」两字（`toolNames.ts`「提议新添一章」）。
      assess: assessChapterAdd,
      locate: locateNothing,
    },
  ],
  [
    "material.add",
    {
      shape: "record",
      assess: assessMaterialAdd,
      locate: locateNothing,
    },
  ],
  // 参考资料挪 / 删（H 单）：同卷那两类，不进合并视图。
  [
    "material.move",
    {
      shape: "record",
      assess: assessMaterialMove,
      locate: locateNothing,
    },
  ],
  [
    "material.remove",
    {
      shape: "record",
      assess: assessMaterialRemove,
      locate: locateNothing,
    },
  ],
  /*
    笔记那 8 类（G 单）：正文里没有落点，live 落到浮窗里笔记那一组（`liveTarget.ts`）。**一类一行逐字写**，不用一张表 `map` 出来：后端两条
    测试（`test_e2e_fixture.py`、`test_variant_lineages.py`）按字面数这张注册表里的类。
  */
  [
    "note.add",
    {
      shape: "record",
      assess: assessNoteAdd,
      locate: locateNothing,
    },
  ],
  [
    "note.edit",
    {
      shape: "record",
      assess: assessNoteEdit,
      locate: locateNothing,
    },
  ],
  [
    "note.move",
    {
      shape: "record",
      assess: assessNoteMove,
      locate: locateNothing,
    },
  ],
  [
    "note.remove",
    {
      shape: "record",
      assess: assessNoteRemove,
      locate: locateNothing,
    },
  ],
  [
    "note.folder.add",
    {
      shape: "record",
      assess: assessNoteFolderAdd,
      locate: locateNothing,
    },
  ],
  [
    "note.folder.rename",
    {
      shape: "record",
      assess: assessNoteFolderRename,
      locate: locateNothing,
    },
  ],
  [
    "note.folder.move",
    {
      shape: "record",
      assess: assessNoteFolderMove,
      locate: locateNothing,
    },
  ],
  [
    "note.folder.remove",
    {
      shape: "record",
      assess: assessNoteFolderRemove,
      locate: locateNothing,
    },
  ],
  [
    "card.add",
    {
      shape: "record",
      assess: assessCardAdd,
      /*
        `locateNothing`，同这一族另外两条「新添」：`locate` 找的是**正文里的那一段**
        （文本族靠它把提议钉到章正文的某几个字上）。一张还不存在的设定卡在正文里没有
        位置可钉——它在卡片页，不在稿子里。折叠层据此记一条 skip，不抛。
      */
      locate: locateNothing,
    },
  ],
  [
    "beat.add",
    {
      shape: "record",
      assess: assessBeatAdd,
      locate: locateNothing,
    },
  ],
  [
    "beat.range",
    {
      shape: "record",
      assess: assessBeatRange,
      locate: locateNothing,
    },
  ],
  // 时间轴分组新建 / 解散（H 单）。
  [
    "time.folder.add",
    {
      shape: "record",
      assess: assessTimeFolderAdd,
      locate: locateNothing,
    },
  ],
  [
    "time.folder.dissolve",
    {
      shape: "record",
      assess: assessTimeFolderDissolve,
      locate: locateNothing,
    },
  ],
  // 改节拍的一格（H 单）。
  [
    "beat.fields",
    {
      shape: "record",
      assess: assessBeatFields,
      locate: locateNothing,
    },
  ],
  [
    "chapter.move",
    {
      shape: "record",
      assess: assessChapterMove,
      locate: locateNothing,
    },
  ],
  [
    "beat.move",
    {
      shape: "record",
      assess: assessBeatMove,
      locate: locateNothing,
    },
  ],
  [
    "chapter.remove",
    {
      shape: "record",
      assess: assessChapterRemove,
      locate: locateNothing,
    },
  ],
  [
    "beat.remove",
    {
      shape: "record",
      assess: assessBeatRemove,
      locate: locateNothing,
    },
  ],  [
    "chapter.split",
    {
      shape: "record",
      assess: assessChapterSplit,
      locate: locateNothing,
    },
  ],
  [
    "beat.split",
    {
      shape: "record",
      assess: assessBeatSplit,
      locate: locateNothing,
    },
  ],
  [
    "chapter.merge",
    {
      shape: "record",
      assess: assessChapterMerge,
      locate: locateNothing,
    },
  ],
  [
    "beat.merge",
    {
      shape: "record",
      assess: assessBeatMerge,
      locate: locateNothing,
    },
  ],
  /*
   * 提议卡 fe-newkinds 的十类，一律稿子那一族（`record`）：它们不进合并视图（同 `chapter.*`），`locate` 一律 `locateNothing`。
   * 章纲 / 卷纲虽然是一段字，也不进文本族——文本族的 `locate` 找的是**正文里的那一段**，纲不在正文里。
   */
  [
    "chapter.outline",
    {
      shape: "record",
      assess: (target, payload, base, work) => assessOutline("chapter", target, payload, base, work),
      locate: locateNothing,
    },
  ],
  [
    "volume.outline",
    {
      shape: "record",
      assess: (target, payload, base, work) => assessOutline("volume", target, payload, base, work),
      locate: locateNothing,
    },
  ],
  [
    "story_line.add",
    {
      shape: "record",
      assess: assessStoryLineAdd,
      locate: locateNothing,
    },
  ],
  [
    "story_line.rename",
    {
      shape: "record",
      assess: assessStoryLineRename,
      locate: locateNothing,
    },
  ],
  [
    "story_line.move",
    {
      shape: "record",
      assess: assessStoryLineMove,
      locate: locateNothing,
    },
  ],
  [
    "story_line.remove",
    {
      shape: "record",
      assess: assessStoryLineRemove,
      locate: locateNothing,
    },
  ],
  /*
   * 第 47 类（C2 B 步，作者 10-10）：改一条故事线的作用描述 / 节点模板。同故事线那四类走这一族（不进合并视图）。同一条线上改描述的几个
   * 候选互相替代、改模板的几个互相替代——分组在后端（`variantGroup` 按「线 + 改的哪一样」）。
   */
  [
    "story_line.settings",
    {
      shape: "record",
      assess: assessStoryLineSettings,
      locate: locateNothing,
    },
  ],
  /*
   * 第 48–52 类（D，作者 10-14）：设定卡的分类，同故事线那五类走这一族（不进合并视图）。同一个分类上改描述的几个候选互相替代、改模板的
   * 互相替代、改字段的互相替代——分组在后端（`append_item`：新建按「卡种类 + 名字」，改名 / 挪 / 删按 target，设置按「分类 + 改的哪一样」）。
   */
  [
    "card_category.add",
    {
      shape: "record",
      assess: assessCardCategoryAdd,
      locate: locateNothing,
    },
  ],
  [
    "card_category.rename",
    {
      shape: "record",
      assess: assessCardCategoryRename,
      locate: locateNothing,
    },
  ],
  [
    "card_category.move",
    {
      shape: "record",
      assess: assessCardCategoryMove,
      locate: locateNothing,
    },
  ],
  [
    "card_category.remove",
    {
      shape: "record",
      assess: assessCardCategoryRemove,
      locate: locateNothing,
    },
  ],
  [
    "card_category.settings",
    {
      shape: "record",
      assess: assessCardCategorySettings,
      locate: locateNothing,
    },
  ],
  [
    "volume.add",
    {
      shape: "record",
      assess: assessVolumeAdd,
      locate: locateNothing,
    },
  ],
  [
    "volume.rename",
    {
      shape: "record",
      assess: assessVolumeRename,
      locate: locateNothing,
    },
  ],
  [
    "volume.move",
    {
      shape: "record",
      assess: assessVolumeMove,
      locate: locateNothing,
    },
  ],
  [
    "volume.remove",
    {
      shape: "record",
      assess: assessVolumeRemove,
      locate: locateNothing,
    },
  ],
  // 对应正文那三类（作者 10-05）。
  [
    "plan.node.ref.add",
    {
      shape: "record",
      assess: assessPlanNodeRefAdd,
      locate: locateNothing,
    },
  ],
  [
    "plan.node.ref.update",
    {
      shape: "record",
      assess: assessPlanNodeRefUpdate,
      locate: locateNothing,
    },
  ],
  [
    "plan.node.ref.remove",
    {
      shape: "record",
      assess: assessPlanNodeRefRemove,
      locate: locateNothing,
    },
  ],
  /*
   * 第 45 类（作者 10-07）：原地改计划节点的标题 / 对应时间。同 `card.fields` 走这一族（只比要改的那一格、卡上一行一格），不进合并视图。
   * 同一个节点的「改标题」「改时间」是两条、不互相替代——分组是后端那一头（`variantGroup` 按「节点 + 改的是哪一格」）。
   */
  [
    "plan.node.fields",
    {
      shape: "record",
      assess: assessPlanNodeFields,
      locate: locateNothing,
    },
  ],
]);

/**
 * 一个 kind 是哪一族，表说了算。折叠层拿它分岔，**因此那一层也不认识任何 kind 的名字**。
 * 表里没有 → `undefined`，那是「我暂时不认识」，不是某一族的缺省。
 */
export function shapeOf(kind: string): ChangeKindSpec["shape"] | undefined {
  return CHANGE_KINDS.get(kind)?.shape;
}

/**
 * 30 类提议的**类名**与**标题名**。卡的抬头「类名：标题名」、「回复」里合起来那一行、「过程」里那一步，全从这一张取。
 *
 * 作者 2026-09-23：「改xx -> xx修改，计划节点正文 -> 计划节点描述，如：计划节点描述修改；新添xx -> xx新增；挪xx -> xx移动；
 * 删xx -> xx删除；设定卡不应该是包含概念和关系么？所以就是 概念新增、概念描述修改，关系新增等；这些类名后应该跟上标题名，
 * 比如 概念新增：王小明；设定卡对时间点做修改、添加的我没写，你可以拟一下」。拟法是 CONTROL 09-23 那张表：「设定卡」那几类
 * 按目标是概念还是关系分成两个名字；「对时间点做修改、添加」读成某一刻的描述（标题名后加「 · 时间点名」）和在场区间。
 *
 * **只此一张**（CONTROL 定）：作者可能还会改，改这里一处全改。~~稿子那一族的 `name` / `subject` 两格、另外 14 类没有类名~~
 * ——那两格搬到这里来了，14 类也补上了。
 *
 * 标题名翻不出名字时摆 id，不回 `null`：`null` 在这里的意思是「这一类本来就没有标题名」，拿它当「查不到」用，两件事就分不开了。
 */
type CardSides = { readonly concept: string; readonly relation: string };
type ProposalFacts = {
  readonly target: Record<string, unknown>;
  readonly payload: Record<string, unknown>;
  readonly base: Record<string, unknown>;
};
type KindNaming = {
  /** 类名。设定卡那几类按目标（`base.kind`，后端反查出来的真身，同判定那一层）分两个名字。 */
  readonly name: string | CardSides;
  /**
   * 同一类里**按改的是哪几格**另给类名（E 单：`card.fields` 改名叫「概念改名」、改别名叫「概念别名修改 / 关系别名修改」……）。回 `undefined`
   * 就是 `name` 那一个。只看 payload 有哪几个键，不看值：提议记下那一刻起它不会变（同 `base`，「回复」里合成一行归堆也拿它当键）。
   */
  readonly nameBy?: (payload: Record<string, unknown>) => string | CardSides | undefined;
  /** 标题名：类名后面那一截，这一条在动哪一个东西。 */
  readonly title: (facts: ProposalFacts, work: WorkText) => string | null;
};

/** 一章在卡上叫什么：「第3章 青绫纸」（`ChapterNow.label`，和「过程」里同一个说法）；查不到退回 `base` 里的名字或 id。 */
function chapterName(id: string | null, work: WorkText, fallback: string | null = null): string {
  if (id === null) return fallback ?? "";
  const now = work.chapter(id);
  if (now !== undefined) return now.label ?? (now.title === "" ? UNNAMED_CHAPTER : now.title);
  return fallback ?? id;
}

/** 一张概念卡叫什么。 */
function conceptName(id: string | null, work: WorkText): string {
  if (id === null) return "";
  return work.concept(id)?.title ?? id;
}

/** 一条关系叫什么：「甲 → 乙」，无向用「甲 — 乙」。 */
function relationName(aId: string | null, bId: string | null, directed: boolean, work: WorkText): string {
  return `${conceptName(aId, work)} ${directed ? "→" : "—"} ${conceptName(bId, work)}`;
}

/** 设定卡那几类（描述 / 在场区间）：`base.kind` 是概念还是关系，id 在 `base.id`。 */
function cardName(base: Record<string, unknown>, work: WorkText): string {
  const id = str(base, "id");
  if (str(base, "kind") !== "relation") return conceptName(id, work);
  const now = id === null ? undefined : work.relation(id);
  return now === undefined ? (id ?? "") : relationName(now.aId, now.bId, now.directed, work);
}

function timePointName(id: string | null, work: WorkText, fallback: string | null): string {
  if (id === null) return fallback ?? "";
  return work.timePoint(id)?.title ?? fallback ?? id;
}

function planNodeName(id: string | null, work: WorkText, fallback: string | null): string {
  if (id === null) return fallback ?? "";
  return work.planNode(id)?.title ?? fallback ?? id;
}

/** 「旧名 → 新名」；新名没给（只改了说明）就只摆旧名。 */
function renamed(before: string, after: string | null): string {
  return after === null || after === before ? before : `${before} → ${after}`;
}

/** 守则的前十几个字。 */
const RULE_TITLE_CHARS = 14;

const KIND_NAMES = new Map<string, KindNaming>([
  ["text.replace", { name: "正文修改", title: ({ target }, work) => chapterName(str(target, "chapter_id"), work) }],
  ["text.insert", { name: "正文新增", title: ({ target }, work) => chapterName(str(target, "chapter_id"), work) }],
  [
    "plan.node.body",
    {
      name: "计划节点描述修改",
      title: ({ target, base }, work) =>
        planNodeName(str(target, "id") ?? str(target, "node_id"), work, str(base, "title")),
    },
  ],
  [
    "card.description",
    {
      name: { concept: "概念描述修改", relation: "关系描述修改" },
      // 改的是某一刻的那份描述：后面加「 · 时间点名」（作者：「设定卡对时间点做修改……你可以拟一下」）。
      title: ({ base }, work) => {
        const at = str(base, "at");
        const name = cardName(base, work);
        // 那一刻已经不在时间轴上：不摆它的 id（卡上判定那句另有说法），只摆卡名。
        const moment = at === null ? undefined : work.timePoint(at)?.title;
        return moment === undefined ? name : `${name} · ${moment}`;
      },
    },
  ],
  [
    "card.existence",
    {
      name: { concept: "概念在场区间修改", relation: "关系在场区间修改" },
      // 不写区间：区间在卡上（CONTROL 定）。
      title: ({ base }, work) => cardName(base, work),
    },
  ],
  [
    "card.fields",
    {
      // 作者 10-06：概念卡只改得了分类；关系卡分类、值两样（改的是哪一格写在卡上那几行里）。
      name: { concept: "概念分类修改", relation: "关系修改" },
      /*
        E 单（10-15）：同一类，按改的是哪几格给名字（契约：改名 → 概念改名；别名 → 概念 / 关系别名修改；两端 → 关系两端修改；方向 → 关系方向修改）。
        方向那一条起点换到另一端时连两端一起带，仍叫「关系方向修改」——它说的是谁指向谁，不是换了哪两张卡。分类、值那两个名字照旧。
      */
      nameBy: (payload) => {
        if ("directed" in payload) return "关系方向修改";
        if ("aId" in payload || "bId" in payload) return "关系两端修改";
        if ("aliases" in payload) return { concept: "概念别名修改", relation: "关系别名修改" };
        if ("title" in payload) return "概念改名";
        return undefined;
      },
      // 改名同别的改名几类：「旧名 → 新名」，旧名取提议那一刻的（`base.title`）。别的照旧是卡名（关系是两端）。
      title: ({ payload, base }, work) =>
        typeof payload["title"] === "string"
          ? renamed(str(base, "title") ?? cardName(base, work), payload["title"])
          : cardName(base, work),
    },
  ],
  [
    "card.remove",
    {
      name: "概念删除",
      // 取提议那一刻的名字（`base.title`），不从作品里查：删掉之后查不到，采纳前后抬头不该跟着跳（同章节删除）。base 里没有才查书。
      title: ({ target, base }, work) => {
        const was = str(base, "title");
        if (was !== null && was !== "") return was;
        const id = str(target, "id");
        return id === null ? null : conceptLabel(id, work);
      },
    },
  ],
  [
    "card.field_values",
    {
      // C2：改的是哪几格写在卡上那几行里（字段名）；类名只说是概念卡还是关系卡的字段。
      name: { concept: "概念字段修改", relation: "关系字段修改" },
      /*
        从某一刻起改：后面加「 · 从〈时间点名〉起」（同 `card.description` 加时间点名那一截；字段值是**从那一刻起**一直用到下一次改，说「起」
        作者才知道后面那几刻也跟着变）。最初那一份只摆卡名；那一刻已经不在时间轴上也只摆卡名（判定那句另有说法）。`at` 取 payload——写的
        就是那一刻。
      */
      title: ({ payload, base }, work) => {
        const at = str(payload, "at");
        const name = cardName(base, work);
        const moment = at === null ? undefined : work.timePoint(at)?.title;
        return moment === undefined ? name : `${name} · 从${moment}起`;
      },
    },
  ],
  ["time.point.add", { name: "时间点新增", title: ({ payload }) => str(payload, "title") ?? "" }],
  // 时间轴分组（H 单）：新建写它自己的名字；解散写提议那一刻记下的名字（解散之后查不到，抬头不跟着跳）。
  ["time.folder.add", { name: "时间分组新增", title: ({ payload }) => str(payload, "title") ?? "" }],
  ["time.folder.dissolve", { name: "时间分组解散", title: ({ payload, base }, work) => str(base, "title") ?? work.timePoint(str(payload, "folderId") ?? "")?.title ?? "" }],
  [
    "time.point.rename",
    {
      name: "时间点修改",
      // 旧名同上：取提议那一刻的。
      title: ({ target, payload, base }, work) =>
        renamed(str(base, "title") ?? timePointName(str(target, "id"), work, null), str(payload, "title")),
    },
  ],
  [
    "time.point.move",
    { name: "时间点移动", title: ({ target, base }, work) => timePointName(str(target, "id"), work, str(base, "title")) },
  ],
  [
    "time.point.remove",
    { name: "时间点删除", title: ({ target, base }, work) => timePointName(str(target, "id"), work, str(base, "title")) },
  ],
  ["plan.node.add", { name: "计划节点新增", title: ({ payload }) => str(payload, "title") ?? "" }],
  [
    "plan.node.move",
    { name: "计划节点移动", title: ({ target, base }, work) => planNodeName(str(target, "id"), work, str(base, "title")) },
  ],
  [
    "plan.node.remove",
    { name: "计划节点删除", title: ({ target, base }, work) => planNodeName(str(target, "id"), work, str(base, "title")) },
  ],
  [
    "relation.add",
    {
      name: "关系新增",
      title: ({ target, payload }, work) =>
        relationName(str(target, "a_id"), str(target, "b_id"), payload["directed"] === true, work),
    },
  ],
  [
    "relation.remove",
    {
      name: "关系删除",
      title: ({ target, base }, work) => {
        const id = str(target, "id");
        const now = id === null ? undefined : work.relation(id);
        if (now !== undefined) return relationName(now.aId, now.bId, now.directed, work);
        return relationName(str(base, "a_id"), str(base, "b_id"), base["directed"] === true, work);
      },
    },
  ],
  [
    "chapter.rename",
    {
      name: "章名修改",
      // 旧名取提议那一刻的（`base.title`）：采纳之后作品里已经是新名，拿现名当「旧」就成了「新 → 新」。
      title: ({ payload, base }, work) =>
        renamed(str(base, "title") ?? chapterRenameSubject(payload, base, work) ?? "", str(payload, "title")),
    },
  ],
  [
    "material.edit",
    {
      name: "参考资料修改",
      // 改了标题（H 单）：「旧名 → 新名」，旧名取提议那一刻的（`base.before.title`），采纳之后抬头不跟着跳（同改章名）。
      title: ({ payload, base }, work) => {
        const was = isRecord(base["before"]) ? str(base["before"], "title") : null;
        const will = isRecord(payload["after"]) ? str(payload["after"], "title") : null;
        return will === null ? materialEditSubject(payload, base, work) : renamed(was ?? materialEditSubject(payload, base, work) ?? "", will);
      },
    },
  ],
  ["material.add", { name: "参考资料新增", title: ({ payload, base }, work) => materialAddSubject(payload, base, work) }],
  // 挪：那一份现在的名字；删：提议那一刻记下的名字（`base.title`，删掉之后查不到，抬头不跟着跳，同卷删除）。
  ["material.move", { name: "参考资料移动", title: ({ payload }, work) => materialEditSubject(payload, {}, work) }],
  ["material.remove", { name: "参考资料删除", title: ({ payload, base }, work) => str(base, "title") ?? materialEditSubject(payload, base, work) }],
  /*
   * 笔记那 8 类（G 单）。笔记的名字就是正文第一行（`noteTitle`）。改正文、删笔记、删文件夹、改文件夹名取**提议那一刻**的
   * （`base`）：采纳之后正文第一行可能就变了、删掉的查不到，抬头不该跟着跳（同章节删除）。挪的那两类取现在的名字。
   */
  ["note.add", { name: "笔记新增", title: ({ payload }) => noteTitle(str(payload, "body") ?? "") }],
  [
    "note.edit",
    { name: "笔记修改", title: ({ target, payload, base }, work) => (isRecord(base["before"]) ? noteTitle(str(base["before"], "body") ?? "") : noteSubject(target, payload, base, work) ?? "") },
  ],
  ["note.move", { name: "笔记移动", title: ({ target, payload, base }, work) => noteSubject(target, payload, base, work) ?? "" }],
  ["note.remove", { name: "笔记删除", title: ({ target, payload, base }, work) => noteSubject({}, {}, base, work) ?? noteSubject(target, payload, base, work) ?? "" }],
  ["note.folder.add", { name: "笔记文件夹新增", title: ({ payload }) => str(payload, "title") ?? "" }],
  [
    "note.folder.rename",
    {
      name: "笔记文件夹改名",
      title: ({ target, payload, base }, work) =>
        renamed(
          (isRecord(base["before"]) ? str(base["before"], "title") : null) ?? noteFolderSubject(target, payload, base, work) ?? "",
          isRecord(payload["after"]) ? str(payload["after"], "title") : null,
        ),
    },
  ],
  ["note.folder.move", { name: "笔记文件夹移动", title: ({ target, payload, base }, work) => noteFolderSubject(target, payload, base, work) ?? "" }],
  ["note.folder.remove", { name: "笔记文件夹删除", title: ({ target, payload, base }, work) => str(base, "title") ?? noteFolderSubject(target, payload, base, work) ?? "" }],
  [
    "writing.rule.add",
    {
      name: "写作守则新增",
      title: ({ payload }) => {
        const text = (str(payload, "text") ?? "").trim();
        return text.length > RULE_TITLE_CHARS ? `${text.slice(0, RULE_TITLE_CHARS)}…` : text;
      },
    },
  ],
  // 写作守则改一格 / 删、改书名（F 单）。删的那一条取提议那一刻的正文（采纳之后书里没有了，抬头不该跟着跳，同章节删除）。
  ["writing.rule.edit", { name: "写作守则修改", title: ({ payload, base }, work) => ruleName(str(payload, "ruleId"), base, work) }],
  [
    "writing.rule.remove",
    {
      name: "写作守则删除",
      title: ({ payload, base }, work) => {
        const was = str(base, "text");
        return was !== null ? ruleHead(was) : ruleName(str(payload, "ruleId"), base, work);
      },
    },
  ],
  ["work.title", { name: "书名修改", title: ({ payload, base }, work) => renamed(str(base, "title") ?? work.workTitle ?? "", str(payload, "title")) }],
  // 只落在概念那一栏：`propose_card` 的 add 那一支写死 `target.kind = "concept"`，后端采纳也只收概念（`change_set.py`）。
  ["card.add", { name: "概念新增", title: ({ payload, base }, work) => cardAddSubject(payload, base, work) }],
  ["chapter.add", { name: "章节新增", title: ({ payload }) => str(payload, "title") ?? "" }],
  ["chapter.move", { name: "章节移动", title: ({ payload }, work) => chapterName(str(payload, "chapterId"), work) }],
  [
    "chapter.remove",
    {
      name: "章节删除",
      // 取提议那一刻的章名（`base.title`），不从作品里查：删掉之后查不到，采纳前后抬头不该跟着跳（同节拍删除）。
      title: ({ payload, base }) => removeSubject("chapterId")(payload, base),
    },
  ],
  ["chapter.split", { name: "章节拆分", title: ({ payload, base }, work) => chapterSplitSubject(payload, base, work) }],
  ["chapter.merge", { name: "章节合并", title: ({ payload, base }, work) => chapterMergeSubject(payload, base, work) }],
  ["beat.add", { name: "节拍新增", title: ({ payload }) => str(payload, "title") ?? "" }],
  ["beat.move", { name: "节拍移动", title: ({ payload, base }, work) => beatMoveSubject(payload, base, work) }],
  ["beat.remove", { name: "节拍删除", title: ({ payload, base }) => removeSubject("beatId")(payload, base) }],
  ["beat.range", { name: "节拍范围修改", title: ({ payload, base }, work) => beatRangeSubject(payload, base, work) }],
  ["beat.fields", { name: "节拍修改", title: ({ payload, base }, work) => beatFieldsSubject(payload, base, work) }],
  ["beat.split", { name: "节拍拆分", title: ({ payload, base }, work) => beatSplitSubject(payload, base, work) }],
  ["beat.merge", { name: "节拍合并", title: ({ payload, base }, work) => beatMergeSubject(payload, base, work) }],
  // 提议卡 fe-newkinds（be 接口说明 §3 那张表）。改名照 `chapter.rename`：「旧名 → 新名」，旧名取提议那一刻的（`base.title`）。
  ["chapter.outline", { name: "章纲修改", title: ({ target }, work) => chapterName(str(target, "chapter_id"), work) }],
  ["volume.outline", { name: "卷纲修改", title: ({ target }, work) => volumeName(str(target, "volume_id"), work) }],
  ["story_line.add", { name: "故事线新增", title: ({ payload }) => str(payload, "title") ?? "" }],
  [
    "story_line.rename",
    {
      name: "故事线修改",
      title: ({ target, payload, base }, work) =>
        renamed(str(base, "title") ?? storyLineName(str(target, "id"), work), str(payload, "title")),
    },
  ],
  ["story_line.move", { name: "故事线移动", title: ({ target }, work) => storyLineName(str(target, "id"), work) }],
  // 删除取提议那一刻的名字（`base.title`），不从作品里查：删掉之后查不到，采纳前后抬头不该跟着跳（同章节删除）。
  ["story_line.remove", { name: "故事线删除", title: ({ target, base }) => str(base, "title") ?? str(target, "id") ?? "" }],
  /*
   * 改故事线的作用描述 / 节点模板（C2 B 步）：标题名是那条线现在的名字（同挪线）；线已经不在了退回提议那一刻的名字（`base.title`），再退回 id。
   * 改的是描述还是模板写在卡上那几行里。
   */
  [
    "story_line.settings",
    {
      name: "故事线设置修改",
      title: ({ target, base }, work) => storyLineName(str(target, "id"), work, str(base, "title")),
    },
  ],
  /*
   * 设定卡的分类（D，作者 10-14）。类名照作者 09-23 那条规矩（「新添xx -> xx新增；挪xx -> xx移动；删xx -> xx删除；改xx -> xx修改」），同故事线
   * 那五类；标题名是那个分类的名字（「分类新增：人物」）。改名「旧名 → 新名」，旧名取提议那一刻的（`base.name`）；删除取提议那一刻的名字，
   * 删掉之后查不到、采纳前后抬头不该跟着跳（同故事线删除）；挪 / 改设置是那个分类现在的名字，查不到退回提议那一刻的。
   */
  ["card_category.add", { name: "分类新增", title: ({ payload }) => str(payload, "name") ?? "" }],
  [
    "card_category.rename",
    {
      name: "分类修改",
      title: ({ target, payload, base }, work) =>
        renamed(str(base, "name") ?? categoryName(str(target, "id"), work), str(payload, "name")),
    },
  ],
  ["card_category.move", { name: "分类移动", title: ({ target }, work) => categoryName(str(target, "id"), work) }],
  [
    "card_category.remove",
    { name: "分类删除", title: ({ target, base }, work) => str(base, "name") ?? categoryName(str(target, "id"), work) },
  ],
  [
    "card_category.settings",
    {
      name: "分类设置修改",
      title: ({ target, base }, work) => categoryName(str(target, "id"), work, str(base, "name")),
    },
  ],
  ["volume.add", { name: "卷新增", title: ({ payload }) => str(payload, "title") ?? "" }],
  [
    "volume.rename",
    {
      name: "卷修改",
      title: ({ payload, base }, work) =>
        renamed(str(base, "title") ?? volumeName(str(payload, "volumeId"), work), str(payload, "title")),
    },
  ],
  ["volume.move", { name: "卷移动", title: ({ payload }, work) => volumeName(str(payload, "volumeId"), work) }],
  ["volume.remove", { name: "卷删除", title: ({ payload, base }) => str(base, "title") ?? str(payload, "volumeId") ?? "" }],
  // 对应正文那三类：标题名是**那个计划节点**的名字（动的是它落在书稿哪里），节点删了就用提议那一刻的名字（`base.title`）。
  [
    "plan.node.ref.add",
    { name: "对应正文新增", title: ({ target, base }, work) => planNodeName(str(target, "node_id"), work, str(base, "title")) },
  ],
  [
    "plan.node.ref.update",
    { name: "对应正文修改", title: ({ target, base }, work) => planNodeName(str(target, "node_id"), work, str(base, "title")) },
  ],
  [
    "plan.node.ref.remove",
    { name: "对应正文删除", title: ({ target, base }, work) => planNodeName(str(target, "node_id"), work, str(base, "title")) },
  ],
  /*
   * 改计划节点的标题 / 时间（作者 10-07，spec：「计划节点修改」）。标题名同别的改名几类：「旧名 → 新名」，旧名取提议那一刻的（`base.title`）；
   * 只改时间的那一条就只摆节点的名字（时间在卡上那一行）。
   */
  [
    "plan.node.fields",
    {
      name: "计划节点修改",
      title: ({ target, payload, base }, work) =>
        renamed(str(base, "title") ?? planNodeName(str(target, "id"), work, null), str(payload, "title")),
    },
  ],
]);

/**
 * 提议卡首行那两个 badge：**提议类型**（动的是哪一族东西）和**修改类型**（怎么动）（作者 2026-09-23：「状态badge改成多标签式的，
 * 除了现在的审核状态……还有提议类型（计划节点、参考资料、设定卡、大纲等），修改类型（新增、删除、修改等）。卡片首行应当是三个
 * badge」）。
 *
 * **和上面那张类名表放在一处、按同一组 kind 对齐**（`kind-badges` 那条测试钉着两张表的键一样）：类名表照留——合成卡抬头、「过程」
 * 页、胶囊还在用它；单张卡上不再写类名，由这两个 badge 说。
 */
export type ProposalFamily =
  | "text"
  | "outline"
  | "beat"
  | "plan"
  | "storyline"
  | "card"
  | "category"
  | "material"
  | "time"
  | "rule"
  | "ref"
  // 笔记（G 单）：笔记、笔记文件夹那 8 类。
  | "note";
/** `dissolve`：解散一个时间轴分组（H 单）——只拿掉分组，里面的接到它原来的位置；不是删，也不是合。 */
export type ChangeAct = "add" | "edit" | "remove" | "move" | "split" | "merge" | "dissolve";

/**
 * 提议类型在屏幕上的字。章的结构类、章纲 / 卷纲、卷算「大纲」；节拍六类单成「节拍」（作者 2026-09-27：「节拍proposal的badge也改成
 * 节拍，不要还叫大纲」）。~~章、节拍都算「大纲」（CONTROL 2026-09-23）~~。
 */
export const FAMILY_WORD: Readonly<Record<ProposalFamily, string>> = {
  text: "正文",
  outline: "大纲",
  beat: "节拍",
  plan: "计划节点",
  // 提议卡 fe-newkinds：故事线四类单成一类（be 接口说明 §3）；卷四类和章纲 / 卷纲归「大纲」。
  storyline: "故事线",
  card: "设定卡",
  /*
   * 设定卡的分类五类（D，作者 10-14）单成一类，不借「设定卡」：badge 读成「设定卡 · 新增」，作者会以为是建了一张新卡，而这一条动的是左栏
   * 「分类」那一段里的一个分类（同对应正文不借「计划节点」的理由）。
   */
  category: "分类",
  material: "参考资料",
  time: "时间线",
  rule: "写作守则",
  note: "笔记",
  /*
   * 对应正文那三类单成一类，不借「计划节点」：badge 读成「计划节点 · 新增」，作者会以为是建了一个新节点，而这一条动的是一个
   * **已有**节点落在书稿哪里。
   */
  ref: "对应正文",
};

/** 修改类型在屏幕上的字。节拍范围、改名、改描述、改在场区间都算「修改」。 */
export const ACT_WORD: Readonly<Record<ChangeAct, string>> = {
  add: "新增",
  edit: "修改",
  remove: "删除",
  move: "移动",
  split: "拆分",
  merge: "合并",
  dissolve: "解散",
};

const KIND_BADGES = new Map<string, { readonly family: ProposalFamily; readonly act: ChangeAct }>([
  ["text.replace", { family: "text", act: "edit" }],
  ["text.insert", { family: "text", act: "add" }],
  ["plan.node.body", { family: "plan", act: "edit" }],
  ["card.description", { family: "card", act: "edit" }],
  ["card.existence", { family: "card", act: "edit" }],
  ["card.fields", { family: "card", act: "edit" }],
  // 删概念卡（E 单）：设定卡 · 删除，同「关系删除」。
  ["card.remove", { family: "card", act: "remove" }],
  ["card.field_values", { family: "card", act: "edit" }],
  ["time.point.add", { family: "time", act: "add" }],
  ["time.point.rename", { family: "time", act: "edit" }],
  ["time.point.move", { family: "time", act: "move" }],
  ["time.point.remove", { family: "time", act: "remove" }],
  ["plan.node.add", { family: "plan", act: "add" }],
  ["plan.node.move", { family: "plan", act: "move" }],
  ["plan.node.remove", { family: "plan", act: "remove" }],
  ["relation.add", { family: "card", act: "add" }],
  ["relation.remove", { family: "card", act: "remove" }],
  ["chapter.rename", { family: "outline", act: "edit" }],
  ["material.edit", { family: "material", act: "edit" }],
  ["material.add", { family: "material", act: "add" }],
  ["material.move", { family: "material", act: "move" }],
  ["material.remove", { family: "material", act: "remove" }],
  ["writing.rule.add", { family: "rule", act: "add" }],
  ["writing.rule.edit", { family: "rule", act: "edit" }],
  ["writing.rule.remove", { family: "rule", act: "remove" }],
  // 书名不另起一族：和卷名、章名一样算「大纲」。
  ["work.title", { family: "outline", act: "edit" }],
  ["card.add", { family: "card", act: "add" }],
  ["chapter.add", { family: "outline", act: "add" }],
  ["chapter.move", { family: "outline", act: "move" }],
  ["chapter.remove", { family: "outline", act: "remove" }],
  ["chapter.split", { family: "outline", act: "split" }],
  ["chapter.merge", { family: "outline", act: "merge" }],
  ["beat.add", { family: "beat", act: "add" }],
  ["beat.move", { family: "beat", act: "move" }],
  ["beat.remove", { family: "beat", act: "remove" }],
  ["beat.range", { family: "beat", act: "edit" }],
  ["beat.fields", { family: "beat", act: "edit" }],
  ["time.folder.add", { family: "time", act: "add" }],
  ["time.folder.dissolve", { family: "time", act: "dissolve" }],
  ["beat.split", { family: "beat", act: "split" }],
  ["beat.merge", { family: "beat", act: "merge" }],
  ["chapter.outline", { family: "outline", act: "edit" }],
  ["volume.outline", { family: "outline", act: "edit" }],
  ["story_line.add", { family: "storyline", act: "add" }],
  ["story_line.rename", { family: "storyline", act: "edit" }],
  ["story_line.move", { family: "storyline", act: "move" }],
  ["story_line.remove", { family: "storyline", act: "remove" }],
  ["story_line.settings", { family: "storyline", act: "edit" }],
  ["card_category.add", { family: "category", act: "add" }],
  ["card_category.rename", { family: "category", act: "edit" }],
  ["card_category.move", { family: "category", act: "move" }],
  ["card_category.remove", { family: "category", act: "remove" }],
  ["card_category.settings", { family: "category", act: "edit" }],
  ["volume.add", { family: "outline", act: "add" }],
  ["volume.rename", { family: "outline", act: "edit" }],
  ["volume.move", { family: "outline", act: "move" }],
  ["volume.remove", { family: "outline", act: "remove" }],
  ["plan.node.ref.add", { family: "ref", act: "add" }],
  ["plan.node.ref.update", { family: "ref", act: "edit" }],
  ["plan.node.ref.remove", { family: "ref", act: "remove" }],
  ["plan.node.fields", { family: "plan", act: "edit" }],
  ["note.add", { family: "note", act: "add" }],
  ["note.edit", { family: "note", act: "edit" }],
  ["note.move", { family: "note", act: "move" }],
  ["note.remove", { family: "note", act: "remove" }],
  ["note.folder.add", { family: "note", act: "add" }],
  ["note.folder.rename", { family: "note", act: "edit" }],
  ["note.folder.move", { family: "note", act: "move" }],
  ["note.folder.remove", { family: "note", act: "remove" }],
]);

/** 这一类的两个 badge。表里没有的回 `null`（卡上就不摆那两个）。 */
export function kindBadges(kind: string): { family: ProposalFamily; act: ChangeAct } | null {
  return KIND_BADGES.get(kind) ?? null;
}

/** 两张表各有哪几类（测试对齐用：类名表和 badge 表必须是同一组 kind）。 */
export const NAMED_KINDS: readonly string[] = [...KIND_NAMES.keys()];
export const BADGED_KINDS: readonly string[] = [...KIND_BADGES.keys()];

/**
 * 这一类叫什么。`cardKind` 只对设定卡那几类有用（`"concept"` / `"relation"`），别的类不看它；设定卡那几类没给就按概念算。
 * 表里没有的回 `null`。
 *
 * 「过程」里那一步（`toolSummary.ts`）手上只有工具参数，用这一个；手上有条目的用 `categoryNameOf`。
 */
export function kindName(kind: string, cardKind?: string | null, payload?: Readonly<Record<string, unknown>>): string | null {
  const naming = KIND_NAMES.get(kind);
  if (naming === undefined) return null;
  // 按改的是哪几格另给的名字（`nameBy`，E 单）。没给 payload（「过程」那一步的老调用）就是那一类的总名。
  const name = (payload === undefined ? undefined : naming.nameBy?.(payload)) ?? naming.name;
  if (typeof name === "string") return name;
  return cardKind === "relation" ? name.relation : name.concept;
}

/**
 * 一条提议的类名，也是「回复」里合成一行归堆的键（类名不同就是不同的堆：概念描述修改和关系描述修改分开）。只要 `kind` 和
 * `base`——那一层手上只有工具返回里的快照（`ToolTrace.proposedKind` / `proposedItem.base`），这两格从记下那一刻起不会变。
 *
 * `payload`（E 单）：`card.fields` 按改的是哪几格分名字（`KindNaming.nameBy`）——改名和改别名是两个堆，合成一行的抬头才不会把一条改名说成
 * 「概念分类修改」。快照里 payload 的**键**同样从记下那一刻起不会变（作者「改一改」改的是值）。
 */
export function categoryNameOf(
  kind: string,
  base: Readonly<Record<string, unknown>>,
  payload?: Readonly<Record<string, unknown>>,
): string | null {
  return kindName(kind, str(base as Record<string, unknown>, "kind"), payload);
}

/**
 * 卡的抬头的**两半**：`{name: 类名, subject: 标题名}`；表里没有的 kind 回 `null`（卡上照旧只摆判定句）。
 *
 * 为什么要两半而不是一整串：合成一行那一层（`名字：A；B；C`）要的正是这两半——类名做抬头和归堆的键，标题名并排摆。
 */
export function cardNameParts(
  item: ChangeItemView,
  work: WorkText,
): { name: string; subject: string | null } | null {
  const naming = KIND_NAMES.get(item.kind);
  if (naming === undefined) return null;
  const base = item.base as Record<string, unknown>;
  /*
    「删时间点」指着的是文件夹：卡上叫「时间分组删除」（EXP-BATCH4 P1）。照提议记下的 `base.isGroup`（`timeRemoveIsGroup`），老条目没有那一格才问
    现在的书。~~`base` 里没有它是不是文件夹，只能问现在的书，文件夹已经不在了（已采纳）也退回总名~~（be 909fd9d 起记了）。`categoryNameOf` 照旧是
    这一类的总名。
  */
  const folder =
    item.kind === "time.point.remove" &&
    timeRemoveIsGroup(
      item.base,
      () => work.timePoint(str(item.target as Record<string, unknown>, "id") ?? "")?.kind === "folder",
    );
  const name = folder
    ? TIME_FOLDER_REMOVE_NAME
    : (categoryNameOf(item.kind, base, (item.payload ?? {}) as Record<string, unknown>) as string);
  const facts: ProposalFacts = {
    target: item.target as Record<string, unknown>,
    payload: item.payload as Record<string, unknown>,
    base,
  };
  const subject = naming.title(facts, work);
  return { name, subject: subject === null || subject === "" ? null : subject };
}

/**
 * 卡的抬头：「类名：标题名」（作者 2026-09-23：「这些类名后应该跟上标题名，比如 概念新增：王小明」）。没有标题名就只摆类名。
 * ~~「〈类名〉 · 〈对象名〉」，只有稿子那一族有~~——30 类都有了；判定那句（`headline`）挪到抬头下面一行，不丢。
 */
export function cardTitle(item: ChangeItemView, work: WorkText): string | null {
  const parts = cardNameParts(item, work);
  if (parts === null) return null;
  return parts.subject === null ? parts.name : `${parts.name}：${parts.subject}`;
}

/**
 * 一个结构族 kind 的 id 字段指着哪一族东西，表说了算（见 `IdFamily`）。
 * 表里没有、或者那一行不是结构族 → `null`。
 */
function structuralFamily(kind: string): IdFamily | null {
  const spec = CHANGE_KINDS.get(kind);
  if (spec === undefined || spec.shape !== "structural") return null;
  return spec.family;
}

/**
 * 表里现在有哪些 kind、各是哪一族。
 *
 * 导出它是为了让「两张表对不上」这件事有人核：`PROPOSED_KEY` 与
 * `contracts/structural-change-cases.json` 都是**按 kind 逐行**和这张表配对的，
 * 而 kind 的名字只写在这张表的键上。测试拿它逐行核，不再自己抄一份名单。
 */
export function changeKinds(): { kind: string; shape: ChangeKindSpec["shape"] }[] {
  return [...CHANGE_KINDS].map(([kind, spec]) => ({ kind, shape: spec.shape }));
}

/**
 * 结构族的合并入口，对应文本族的 `transform`。`contracts/structural-change-cases.json`
 * 钉的就是这个函数的行为，后端 `structural_change.py` 读同一份。
 *
 * 表里没有、或者那一行是文本族 → `unrecognised`。**文本族的 kind 走到这里也是
 * `unrecognised`**，反过来也一样（见 `landChange`）：两族的机器不互相兜底，
 * 一条提议只可能被它自己那一族处理。
 */
export function mergeChange(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  before: Record<string, unknown>,
): MergeResult {
  const spec = CHANGE_KINDS.get(kind);
  if (spec === undefined || spec.shape !== "structural") return { skip: "unrecognised" };
  // §8.4 规则 3：这一组前面已经有一条删除，排在它后面的一律落不下去。
  // 少了这一句，屏幕上就会合出「删了它，然后给它改名」这种自相矛盾的结果。
  if (before["removed"] === true) return { skip: "removed" };
  return spec.merge(target, payload, before);
}

/**
 * 唯一的导出入口。分流查的是 `CHANGE_KINDS`，**这个函数体里不出现任何 kind 的名字**。
 *
 * `text.insert` 在表里**自成一行**，所以它仍然是在计数之前就被截走的：它根本没有锚，
 * 掉进 `text.replace` 那一行去数出现次数，只会得出一个退化的答案。
 *
 * 表里没有的 `kind` 走 `unrecognised`：不 `throw`（一条认不出的条目不该让整个面板白屏），
 * 也不默默当文本处理（波 4 的结构类工具是延后不是取消，把它们猜成正文改动会写错东西；
 * 波 C 那五种在进表之前也是同一条道理）。
 */
export function assess(item: ChangeItemView, work: WorkText): ChangeVerdict {
  const spec = CHANGE_KINDS.get(item.kind);
  if (spec === undefined) return { outcome: "unrecognised", kind: item.kind };
  const target = item.target as Record<string, unknown>;
  const payload = item.payload as Record<string, unknown>;
  const base = item.base as Record<string, unknown>;
  /*
   * 第三族多收一个**条目 id**：`writing.rule.add` 采纳时要把它发进
   * `WritingRuleCreate.sourceChangeItemId`，而 `target` / `payload` / `base` 里都没有它
   * ——那三样说的是「改什么」，条目 id 说的是「这是谁提的那一条」。
   *
   * 分岔看的是 `shape`，**不是 kind 的名字**：这个函数体里仍然一个 kind 都不出现，同
   * `mergeChange` 与 `locate` 的驱动。也不能无脑把第五个实参加在共用的调用上——另两族的
   * `assess` 只声明四个参数，对着联合类型按五个参数调，编译期就不过。
   */
  if (spec.shape === "record") return spec.assess(target, payload, base, work, item.id);
  return spec.assess(target, payload, base, work);
}

/**
 * 已处理的卡画什么（作者 2026-09-23：「已采纳或放弃的卡片在侧边栏现在过于简略，应该也有正常的内容显示，可以
 * 颜色是dim的或者是灰色的表示已经应用或拒绝」）。
 *
 * **不拿现在的作品重新判**：采纳之后作品里已经是改后的样子，照现在判会画成「没变化」「找不到」或「已经变过」——
 * 那是在说一件没发生过的事。按这个次序取：
 *
 * 1. **已采纳、有采纳记录、而且记录里记着前后两版**的（正文 / 节点正文 / 卡面描述、改章名、改参考资料）：画**它自己
 *    记下的前后两版**（`recordedDetail`）。
 * 2. 文本那四类：拿**提议那一刻的快照**当底（`base`，`TextKindSpec.baseText`）走同一个 `assess`——已放弃的画的就是它
 *    当初提的那一版，没有采纳记录的老条目也一样。
 * 3. 别的已采纳的：记录里没有「前」可画（新添、挪动、删除……），照现在的作品判只会把写进去的样子当成「现在」。只画
 *    **它提的那一侧**（「改完之后」），不编一个「前」。
 * 4. 别的没采纳的（放弃、被顶掉、过期、老库里的「已撤回」）：作品没被它动过，照现在的作品判就是它当初那一版。
 *
 * `null` = 这一条认不出来，卡上什么都不画（同待处理那一支的「我暂时不认识」）。
 */
export type SettledShow =
  | { of: "detail"; detail: ChangeDetail }
  | { of: "missing"; detail: MissingDetail }
  | null;

export function settledShow(item: ChangeItemView, work: WorkText): SettledShow {
  if (item.status === "adopted") {
    const application = parseApplication(item.application);
    const recorded = application === null ? null : recordedDetail(application, work, (item.base ?? {}) as Record<string, unknown>);
    if (recorded !== null) return { of: "detail", detail: recorded };
  }
  const spec = CHANGE_KINDS.get(item.kind);
  const verdict = assess(item, atProposal(item, work));
  if (item.status === "adopted" && spec?.shape !== "text") return proposedSide(verdict);
  switch (verdict.outcome) {
    case "ready":
    case "drifted":
      return { of: "detail", detail: verdict.detail };
    case "missing":
      return { of: "missing", detail: verdict.detail };
    case "ambiguous":
      return { of: "missing", detail: { of: "text", proposed: verdict.proposed } };
    case "unrecognised":
      return null;
  }
}

/**
 * 采纳记录里记着前后两版的那几种，照记录画。别的回 `null`（记录里没有可画的「前」）。
 *
 * `base`（E 单）：删概念卡那一条的记录里只有卡 id 和墓碑 id，卡删了以后书里查不到它叫什么——名字、分类照提议那一刻记下的（`base.title` /
 * `base.type`）写。别的类不看它。
 */
function recordedDetail(application: Application, work: WorkText, base: Record<string, unknown> = {}): ChangeDetail | null {
  switch (application.kind) {
    case "chapter":
      return textDetail(
        application.contextBefore + application.before + application.contextAfter,
        application.contextBefore + application.after + application.contextAfter,
      );
    case "node":
      return textDetail(application.before, application.after);
    case "card":
      return textDetail(application.before ?? "", application.after);
    case "chapterRename":
      return recordFaces("chapter.rename", application.before, application.after, work);
    case "materialEdit":
      return recordFaces("material.edit", application.before, application.after, work);
    // E 单起记录里还有名字、别名、两端、方向：同判定那一层一份画法（`cardFieldsFaces`），没改的那一侧（只改方向时的两端）借那条关系现在的样子。
    case "cardFields":
      return cardFieldsFaces(
        application.before,
        application.after,
        relationEndsOf(application.cardKind, application.cardId, work),
        work,
      );
    /*
      删概念卡（E 单）：删的是哪一张——卡已经不在书里了，名字、分类照提议那一刻记下的写（`base`）；连带删掉的关系卡、正文出场画在卡面那一支
      （`conceptRemoveFace`）。
    */
    case "conceptRemove": {
      const label = recordLabelOf("card.remove", "removed");
      return {
        of: "structural",
        before: { removed: { label, value: conceptRemoveName(str(base, "title") ?? "", str(base, "type") ?? "") } },
        after: { removed: { label, value: REMOVED } },
      };
    }
    // 改字段值（C2）：记录里那几格的前后，名字、选项文字照现在的分类清单翻（选项改了文字，值存的是 id，照样翻得出来）。
    case "cardFieldValues": {
      const defOf = (fieldId: string) => fieldDefIn(work.cardCategories, application.cardKind, fieldId);
      const ids = Object.keys(application.after);
      return {
        of: "structural",
        before: fieldFaces(application.before, ids, defOf),
        after: fieldFaces(application.after, ids, defOf),
      };
    }
    case "planNodeFields": {
      // 字段值那一格（C2 B 步）一格一行，名字、选项文字照节点现在那条线的模板翻（同 `cardFieldValues`）；标题 / 时间照旧。
      const { values: afterValues, ...afterCells } = application.after;
      const { values: beforeValues, ...beforeCells } = application.before;
      const cells = recordFaces("plan.node.fields", beforeCells, afterCells, work);
      if (afterValues === undefined) return cells;
      const template = lineFieldsOf(work.planNode(application.planNodeId)?.lineId, work);
      return {
        of: "structural",
        before: { ...cells.before, ...templateFaces(beforeValues ?? {}, template) },
        after: { ...cells.after, ...templateFaces(afterValues, template) },
      };
    }
    // 改故事线的设置（C2 B 步）：记录里那几样的前后，同判定那一层的几行（只摆变了的）；采纳时真清掉了值，说一句清掉了几个节点上的。
    case "storyLineSettings": {
      const before = lineSettingsFaces(application.before);
      const after = lineSettingsFaces(application.after);
      const changing = Object.keys(after).filter((key) => before[key]?.value !== after[key].value);
      const keys = changing.length > 0 ? changing : Object.keys(after);
      const dropped = Object.keys(application.droppedValues).length;
      return {
        of: "structural",
        before: Object.fromEntries(keys.map((key) => [key, before[key]])),
        after: {
          ...Object.fromEntries(keys.map((key) => [key, after[key]])),
          ...(dropped === 0 ? {} : { impact: { label: "采纳时", value: `清掉了 ${dropped} 个节点上的值` } }),
        },
      };
    }
    /*
      挪节点（新形状，作者 10-07）记着前后两个位置：照它画「所属脉络 / 上级 / 排在谁后面」那几行（只摆变了的，同判定那一层的 `facesOf`）。
      不照现在的作品重判——采纳之后它已经在新位置上，重判出来是「没变」。老形状记的是兄弟次序，画不出这几行，照旧退回去。
    */
    case "planNodeMove": {
      if (!isPlanSpotMove(application)) return null;
      const spot = (one: PlanSpot) => ({ line_id: one.lineId, parent_id: one.parentId, after_id: one.afterId });
      const was = spot(application.before);
      return facesOf(was, overlayOf(was, spot(application.after)), work, "plan");
    }
    // 提议卡 fe-newkinds：改纲那两类记着前后两段字，画成逐字；改名那两类同 `chapterRename`。
    case "chapterOutline":
    case "volumeOutline":
      return textDetail(application.before, application.after);
    case "storyLineRename":
      return recordFaces("story_line.rename", application.before, application.after, work);
    case "volumeRename":
      return recordFaces("volume.rename", application.before, application.after, work);
    /*
      笔记那 8 类（G 单）：照记录画，不拿现在的作品重判——采纳之后笔记已经是新正文、在新文件夹里，删掉的查不到，重判出来是「没变」或
      「目标已经找不到」。
    */
    case "noteAdd":
      return recordFaces("note.add", {}, { body: application.body, folderId: application.folderId }, work);
    case "noteEdit":
      return textDetail(application.before.body, application.after.body);
    case "noteMove":
      return recordFaces("note.move", application.before, application.after, work);
    case "noteRemove":
      return {
        of: "structural",
        before: { noteId: { label: recordLabelOf("note.remove", "noteId"), value: noteTitle(application.body) } },
        after: { noteId: { label: recordLabelOf("note.remove", "noteId"), value: REMOVED } },
      };
    case "noteFolderAdd":
      return recordFaces("note.folder.add", {}, { title: application.title, parentId: application.parentId }, work);
    case "noteFolderRename":
      return recordFaces("note.folder.rename", application.before, application.after, work);
    case "noteFolderMove":
      return recordFaces("note.folder.move", application.before, application.after, work);
    case "noteFolderRemove":
      return {
        of: "structural",
        before: { folderId: { label: recordLabelOf("note.folder.remove", "folderId"), value: application.title } },
        after: { folderId: { label: recordLabelOf("note.folder.remove", "folderId"), value: REMOVED } },
      };
    // 设定卡的分类（D）：改名记着前后两个名字；改设置记着那一样的前后——描述、正文模板画成逐字（同判定那一层），字段表一个字段一行，采纳时
    // 真清掉了值，说一句清掉了几张卡上的。
    case "cardCategoryRename":
      return {
        of: "structural",
        before: { name: { label: CATEGORY_NAME_LABEL, value: application.before.name } },
        after: { name: { label: CATEGORY_NAME_LABEL, value: application.after.name } },
      };
    case "cardCategorySettings": {
      const { before, after } = application;
      if (after.description !== undefined) return textDetail(before.description ?? "", after.description);
      if (after.template !== undefined) return textDetail(before.template ?? "", after.template);
      const faces = categoryFieldsShown(before.fields ?? [], after.fields ?? []);
      const cards = new Set(application.droppedValues.map((one) => `${one.cardKind}:${one.cardId}`)).size;
      return {
        of: "structural",
        before: faces.before,
        after: { ...faces.after, ...(cards === 0 ? {} : { impact: { label: "采纳时", value: `清掉了 ${cards} 张卡上的值` } }) },
      };
    }
    case "beatFields":
      return recordFaces("beat.fields", application.before, application.after, work);
    // 写作守则改一格 / 删、改书名（F 单）：照记录画，删掉的那一条书里查不到，不拿现在的作品重判。
    case "writingRuleEdit":
      return recordFaces("writing.rule.edit", application.before, application.after, work);
    case "writingRuleRemove":
      return {
        of: "structural",
        before: { ruleId: { label: recordLabelOf("writing.rule.remove", "ruleId"), value: ruleWords(application) } },
        after: { ruleId: { label: recordLabelOf("writing.rule.remove", "ruleId"), value: REMOVED } },
      };
    case "workTitle":
      return recordFaces("work.title", { title: application.before }, { title: application.after }, work);
    case "timeFolderAdd":
      return recordFaces("time.folder.add", {}, { title: application.title, parentId: application.parentId, afterId: application.afterId }, work);
    case "timeFolderDissolve":
      return {
        of: "structural",
        before: { folderId: { label: recordLabelOf("time.folder.dissolve", "folderId"), value: application.title } },
        after: { folderId: { label: recordLabelOf("time.folder.dissolve", "folderId"), value: TIME_FOLDER_DISSOLVED(application.childIds.length) } },
      };
    // 删参考资料（H 单）：照记录画「参考资料 〈名字〉 → 删除」，删掉之后书里查不到，不拿现在的作品重判。
    case "materialRemove":
      return {
        of: "structural",
        before: { materialId: { label: recordLabelOf("material.remove", "materialId"), value: application.title } },
        after: { materialId: { label: recordLabelOf("material.remove", "materialId"), value: REMOVED } },
      };
    default:
      return null;
  }
}

/**
 * 文本那四类：把那一格换回提议那一刻的快照。别的类、或者快照 / 那一格都不在了，原样返回。
 *
 * 导出给已处理的卡 ↗「查看历史修改」（`liveThen.ts`，作者 10-29）：主界面上画的「当时」和卡上 `settledShow` 第 2 条是同一份底。
 */
export function atProposal(item: ChangeItemView, work: WorkText): WorkText {
  const spec = CHANGE_KINDS.get(item.kind);
  if (spec === undefined || spec.shape !== "text") return work;
  const base = item.base as Record<string, unknown>;
  const was = spec.baseText(base);
  if (was === null) return work;
  const spot = spec.locate(item.target as Record<string, unknown>, base, work);
  if (spot === null) return work;
  const where = spot.where;
  switch (where.to) {
    case "chapter":
      return { ...work, chapters: { ...work.chapters, [where.chapterId]: was } };
    case "node":
      return { ...work, nodeBodies: { ...work.nodeBodies, [where.nodeId]: was } };
    case "card":
      return {
        ...work,
        cardTextAt: (cardKind, id, at) =>
          cardKind === where.cardKind && id === where.id && (at ?? null) === where.at
            ? was
            : work.cardTextAt(cardKind, id, at),
      };
    default:
      return work;
  }
}

/** 只要「改完之后」那一侧：`missing` 那一档的形状就是这个（它本来就只摆这一侧）。 */
function proposedSide(verdict: ChangeVerdict): SettledShow {
  switch (verdict.outcome) {
    case "ready":
    case "drifted": {
      const detail = verdict.detail;
      if (detail.of === "text") return { of: "missing", detail: { of: "text", proposed: detail.proposed } };
      if (detail.of === "structural") return { of: "missing", detail: { of: "structural", after: detail.after } };
      return {
        of: "missing",
        detail: { of: "structure", unit: detail.unit, after: detail.after, refsMoved: detail.refsMoved },
      };
    }
    case "missing":
      return { of: "missing", detail: verdict.detail };
    case "ambiguous":
      return { of: "missing", detail: { of: "text", proposed: verdict.proposed } };
    case "unrecognised":
      return null;
  }
}

/**
 * 提议文本存在 `payload` 的哪个键下。
 *
 * 四条判定各读各的键：`text.replace` / `text.insert` 读 `text`，
 * `plan.node.body` / `card.description` 读 `description`。改写要装
 * 回**同一个键**，所以这张表和那四行必须一起改——写错键，存回后端的是一份判定读不到
 * 的 payload，这一条从此就成了「我暂时不认识」。
 *
 * **结构族不进这张表，这是想清楚之后的决定，不是漏了。** 这张表假设一条提议的
 * payload 里有且只有一个「新样子」字段，作者改写就是改那一个字符串；结构族的 payload
 * 是几个字段一起说的一件事（`time.point.move` 的 `parent_id` + `after_id`），没有
 * 「那一个字符串」可以给作者改。给它硬编一个键，`withProposedText` 会把一条移动提议
 * 写成半条。所以 `proposedText` 对结构 kind 返回 `null`，面板据此不摆「改一改」那条路。
 *
 * 「表少了一行」和「表多了一行」都不许默默存在：`changeKinds()` 把两族的名字都摊出来，
 * 测试逐行核对——文本族每一行必须在这张表里，结构族每一行必须不在。
 */
const PROPOSED_KEY: Record<string, string> = {
  "text.replace": "text",
  "text.insert": "text",
  "plan.node.body": "description",
  "card.description": "description",
};

/**
 * agent 提的**原话**——payload 里那一段，不是判定算出来的 `proposed`。
 *
 * 两者差得很远：`assessTextReplace` 的 `proposed` 是「换完之后整段长什么样」，
 * 而 payload 里存的只是要顶上去的那一小截。作者改写要从原话开始改，改完也只能写回
 * 原话那个位置——拿整段去当 payload，下次判定会把整段当成要替换进去的内容。
 */
export function proposedText(
  kind: string,
  payload: Record<string, unknown>,
): string | null {
  const key = PROPOSED_KEY[kind];
  if (key === undefined) return null;
  return str(payload, key);
}

/**
 * 作者就地改写之后的那份 `payload`。
 *
 * **只替换提议文本那一个键**，其余字段原样带走：payload 里可能还有这一层不认识的
 * 东西，重拼一个新对象等于替后端把它们删了。认不出的 `kind` 返回 `null`——不知道
 * 该写哪个键就不写，别猜一个。
 */
export function withProposedText(
  kind: string,
  payload: Record<string, unknown>,
  text: string,
): Record<string, unknown> | null {
  const key = PROPOSED_KEY[kind];
  if (key === undefined) return null;
  return { ...payload, [key]: text };
}

/**
 * 「目标不止一处」时作者挑了第 n 处。
 *
 * 落点由**作者**给，不是算出来的——这条路存在的全部意义就是不替他猜。
 */
/* ==========================================================================
 * 同一个锚点后面挂着几条新增：采纳跟着预览走（EXP-BATCH4 P5）
 * ========================================================================== */

/**
 * 一条「插在 X 后面」的新增：落在哪一组、排在谁后面（`null` = 那一组最前）、建出来的那一行是谁（老的 `time.point.add` 没铸 id 是 `null`）。
 * 别的类回 `null`。
 */
/**
 * 跨层对拍（`contracts/adopt-cases.json`，前端、后端各拿同一份逐条比）比的那一份 `apply`：章节正文那一种摘掉 `edits`（EXP-BATCH17「单 36 补」）。
 * `edits` 是前端这一侧给节拍范围用的改动位置（`ChangeApply` 上那一格），不是「往哪儿写什么」——合同说的是后者，后端那一份也不拼它；这一单只动前端，
 * 合同一个字不改。
 */
export function withoutEdits<T extends UndoApply>(apply: T | null): T | null {
  if (apply === null || apply.to !== "chapter" || !("edits" in apply)) return apply;
  const { edits: _edits, ...rest } = apply;
  return rest as T;
}

export function insertOf(apply: ChangeApply): { group: InsertGroup; afterId: string | null; id: string | null } | null {
  switch (apply.to) {
    case "timePointAdd":
      return { group: { of: "timeNodes", parentId: apply.parentId }, afterId: apply.afterId, id: apply.id };
    case "timeFolderAdd":
      return { group: { of: "timeNodes", parentId: apply.parentId }, afterId: apply.afterId, id: apply.folderId };
    case "planNodeAdd":
      return { group: { of: "planNodes", lineId: apply.lineId, parentId: apply.parentId }, afterId: apply.afterId, id: apply.id };
    case "chapterAdd":
      return { group: { of: "chapters", volumeId: apply.volumeId }, afterId: apply.afterId, id: apply.chapterId };
    case "materialAdd":
      return { group: { of: "materials" }, afterId: apply.afterId, id: apply.materialId };
    case "beatAdd":
      return { group: { of: "beats", chapterId: apply.chapterId }, afterId: apply.afterId, id: apply.beatId };
    case "storyLineAdd":
      return { group: { of: "storyLines" }, afterId: apply.afterId, id: apply.id };
    case "volumeAdd":
      return { group: { of: "volumes" }, afterId: apply.afterId, id: apply.volumeId };
    case "cardCategoryAdd":
      return { group: { of: "cardCategories", cardKind: apply.cardKind }, afterId: apply.afterId, id: apply.id };
    default:
      return null;
  }
}

/** 一条采纳记录建出来的那一行（上面那几类的记录）；别的记录、记不下来的回 `null`。 */
export function createdIdOf(application: Application | null): string | null {
  if (application === null) return null;
  switch (application.kind) {
    case "timePointAdd":
      return application.timeNodeId;
    case "timeFolderAdd":
      return application.folderId;
    case "planNodeAdd":
      return application.planNodeId;
    case "chapterAdd":
      return application.chapterId;
    case "materialAdd":
      return application.materialId;
    case "beatAdd":
      return application.beatId;
    case "storyLineAdd":
      return application.lineId;
    case "volumeAdd":
      return application.volumeId;
    case "cardCategoryAdd":
      return application.categoryId;
    default:
      return null;
  }
}

/**
 * **采纳跟着预览走**（EXP-BATCH4 P5，CONTROL 定）：同一个锚点后面挂着几条新增时，预览按卡的先后画（入司 → 甲 → 乙：AI 一前一后提甲、乙，意思就是
 * 甲在前）。~~每一条都插在锚点紧后面~~：按卡的先后采纳（含 ✓✓、多选），乙落在锚点和甲之间，成了入司 → 乙 → 甲。
 *
 * 落点规矩：从锚点往后，**紧挨着的、由排在这张卡前面的那几张卡建出来的那几行**跳过去，插在它们后面；排在后面的卡建的、作者自己的行不跳（照锚点紧后面）。
 * 所以不管作者先点哪一张都是入司 → 甲 → 乙：先点甲再点乙，乙跳过甲；先点乙再点甲，甲紧挨着锚点、乙不跳。作者把甲挪走了，甲就不再紧挨着，不跳。
 *
 * `earlier`：排在这张卡前面的那几张卡建出来的行（`createdIdOf`）。查不到那一组的先后（老夹具）、锚点不在那一组里：原样交回。
 */
export function afterEarlierCards(apply: ChangeApply, earlier: ReadonlySet<string>, work: WorkText): ChangeApply {
  const insert = insertOf(apply);
  if (insert === null || earlier.size === 0) return apply;
  const siblings = work.siblingIds?.(insert.group);
  if (siblings === undefined) return apply;
  let at = insert.afterId === null ? -1 : siblings.indexOf(insert.afterId);
  if (insert.afterId !== null && at === -1) return apply;
  while (at + 1 < siblings.length && earlier.has(siblings[at + 1]) && siblings[at + 1] !== insert.id) at += 1;
  const afterId = at === -1 ? null : siblings[at];
  return afterId === insert.afterId ? apply : ({ ...apply, afterId } as ChangeApply);
}

export function applyAtOccurrence(
  item: ChangeItemView,
  work: WorkText,
  index: number,
): ChangeApply | null {
  if (item.kind !== "text.replace") return null;
  const target = item.target as Record<string, unknown>;
  const payload = item.payload as Record<string, unknown>;
  const chapterId = str(target, "chapter_id");
  const anchor = str(target, "anchor");
  const proposed = str(payload, "text");
  if (chapterId === null || anchor === null || anchor === "" || proposed === null) {
    return null;
  }
  const current = work.chapters[chapterId];
  if (current === undefined) return null;
  const hits = countOccurrences(current, anchor);
  const hit = hits[index];
  if (hit === undefined) return null;
  return {
    to: "chapter",
    chapterId,
    text: spliceAt(current, hit.start, anchor.length, proposed),
    edits: [{ start: hit.start, end: hit.start + anchor.length, text: proposed }],
  };
}

/* ==========================================================================
 * 叠加视图（波 B′ §4.1 / §4.2）
 * ========================================================================== */

/**
 * **合并的是显示，不是决定。**
 *
 * 下面这一节算的是「几条提议连着叠上去，那一处最后长什么样」。它算出来的东西
 * **只喂给面板显示**：作者按下采纳，写进作品的仍然是 `assess(item, work)` 算出来的
 * `apply`——对着作者**当前**的作品算，一条一条来。
 *
 * 为什么要把这句写死在这里：假如采纳 A2 时写进去的是叠加后的那段文本，那么作者只
 * 点了 A2，A1 的改动会跟着一起进作品——一处他没点过头的改动，悄悄落了地。这一节
 * 因此**不导出任何 `ChangeApply`**，也不碰 `assess`/`applyAtOccurrence` 的任何返回值：
 * 想从叠加结果里拿到「写什么」这条路，在类型上就走不通。
 */

/** 一条提议叠不上去的三种说法，和后端 `change_transform.py` 的 `TransformSkip` 同名同义。 */
export type TransformSkipReason = "missing" | "ambiguous" | "unrecognised";

/** 单步叠加的结果：叠上去的新正文，或者一条说得出口的 skip。 */
export type TransformResult = string | { skip: TransformSkipReason };

/**
 * 一条提议落到某份内容上的**落点**，比 `TransformResult` 多说了「改在哪一段区间」。
 *
 * `start` / `removed` 是落到**旧**内容上的区间 `[start, start + removed)`，
 * `inserted` 是它在**新**内容里换成了多长。叠加视图靠这三个数把「同一处」算出来
 * （§4.2），而 `transform` 只要那份新正文，所以它是这一个函数的两个出口。
 */
type ChangeLanding =
  | { landed: true; text: string; start: number; removed: number; inserted: number }
  | { landed: false; reason: "missing" | "unrecognised" }
  | { landed: false; reason: "ambiguous"; hits: number };

type Landed = Extract<ChangeLanding, { landed: true }>;

/**
 * 单步叠加这一族的形状规则**只写在这几个函数里**，一个 kind 一个。
 *
 * 它们是 `backend/change_transform.py` 的 `transform` 的这一侧，规格正文是
 * `contracts/change-transform-cases.json`——那份用例表在 `changeList.test.ts` 里
 * **逐条**跑过来，所以两边漂了会红在用例上，不是靠人肉对读。
 *
 * 这一族拿到的只有 `target` / `payload` / `current`：**没有 `work`，也没有 `base`**，
 * 因为后端那侧的 `transform` 拿到的也只有这三样。谁在这里读 `base`，谁就把这条前后端
 * 共读的规格改成了只有前端能满足的东西。
 */

/**
 * `text.replace` **不校验 `chapter_id`**（后端那侧也不校验：`transform` 根本不读它）。
 * 「改哪一章」是调用方的事，这里只管「这一句怎么换」。
 *
 * 空锚点是 `unrecognised`，不是「找不到」：空串的出现次数是退化的，它根本不是一条
 * 说得清落点的 replace。
 */
function landTextReplaceStep(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  current: string,
): ChangeLanding {
  const anchor = str(target, "anchor");
  const proposed = str(payload, "text");
  if (anchor === null || proposed === null || anchor === "") {
    return { landed: false, reason: "unrecognised" };
  }
  const landing = landTextReplace(current, anchor, proposed);
  if (landing.hits === "none") return { landed: false, reason: "missing" };
  if (landing.hits === "many") {
    return { landed: false, reason: "ambiguous", hits: landing.occurrences.length };
  }
  return {
    landed: true,
    text: landing.text,
    start: landing.hit.start,
    removed: anchor.length,
    inserted: proposed.length,
  };
}

/**
 * `text.insert` **要**校验 `chapter_id`，因为它没有锚点，除了章号没别的东西说得清落点。
 * 这一条和上面那条的差别不是「顺手多校验一样」，是这一条没有锚可依。
 */
function landTextInsertStep(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  current: string,
): ChangeLanding {
  const proposed = str(payload, "text");
  if (proposed === null || str(target, "chapter_id") === null) {
    return { landed: false, reason: "unrecognised" };
  }
  return {
    landed: true,
    text: current + proposed,
    start: current.length,
    removed: 0,
    inserted: proposed.length,
  };
}

/**
 * 整份覆盖：区间就是整份内容，于是「后一条盖掉前一条」不需要任何特判——
 * 两条整份覆盖必然区间重叠，§4.2 那套叠加规则自己会把它们并成一处。
 */
function landWholeField(proposed: string, current: string): Landed {
  return {
    landed: true,
    text: proposed,
    start: 0,
    removed: current.length,
    inserted: proposed.length,
  };
}

/**
 * `plan.node.body` **不读任何 id**。夹具写的是 `node_id`，产线上是 `id`，两边都不该
 * 在这里被判死——解析是哪个节点是 `locateNodeBody` 的事。
 */
function landNodeBodyStep(
  _target: Record<string, unknown>,
  payload: Record<string, unknown>,
  current: string,
): ChangeLanding {
  const proposed = str(payload, "description");
  if (proposed === null) return { landed: false, reason: "unrecognised" };
  return landWholeField(proposed, current);
}

/**
 * **这一层读 `target.kind` 是对的，不许改成读 `base.kind`。**
 *
 * 这一族根本拿不到 `base`（理由见上），而 `contracts/change-transform-cases.json` 里
 * `card-description/*` 的用例正是拿 `target: {"kind": "concept", "id": "k1"}` 这种形状喂
 * 进来的，另有一条 `card-description/unknown-card-kind` 专钉「`kind` 既不是 concept 也
 * 不是 relation 就 `unrecognised`」。那份夹具后端也在读，改这一支等于单方面改规格。
 *
 * 它和 `assessCardDescription` / `locateCardDescription` 读 `base.kind` **不是不一致**：
 * 那两层能拿到 `base`——后端按 id 反查出来的真身——所以那两层信 `base`；这一层只有 AI
 * 自报的 `target`，就按前后端说好的形状校验 `target`。两层各信各的，是分层。
 */
function landCardDescriptionStep(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  current: string,
): ChangeLanding {
  const proposed = str(payload, "description");
  if (proposed === null) return { landed: false, reason: "unrecognised" };
  const cardKind = str(target, "kind");
  if (cardKind !== "concept" && cardKind !== "relation") {
    return { landed: false, reason: "unrecognised" };
  }
  return landWholeField(proposed, current);
}

/**
 * 单步叠加的驱动：查 `CHANGE_KINDS`，把活交给那一行的 `land`。
 * **这个函数体里不出现任何 kind 的名字。** 表里没有的一律 `unrecognised`——不 throw。
 *
 * **结构族的 kind 走到这里也是 `unrecognised`**（和 `mergeChange` 拒收文本族对称）：
 * 「把一条时刻的移动叠进一段正文」没有意义，这一层能给的只有「我不办这件事」。
 * `contracts/change-transform-cases.json` 里 `unknown-kind/is-never-guessed-as-text`
 * 那条用例仍然绿，而且理由比从前更强了：它当初是「表里没有这个名字」，现在是
 * **「表里有它，但它不归这一层管」**。
 */
function landChange(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  current: string,
): ChangeLanding {
  const spec = CHANGE_KINDS.get(kind);
  if (spec === undefined || spec.shape !== "text") {
    return { landed: false, reason: "unrecognised" };
  }
  return spec.land(target, payload, current);
}

/**
 * 把一条提议叠到一份内容上，得到新内容——或者一条 skip。
 *
 * 规格正文是 `contracts/change-transform-cases.json`，和后端读的是同一个文件。
 * **`skip` 不是异常，是要说出口的事实**：这里一条都不 throw，也一处都不「取第一处」。
 */
export function transform(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  current: string,
): TransformResult {
  const landing = landChange(kind, target, payload, current);
  return landing.landed ? landing.text : { skip: landing.reason };
}

/** 一处叠加落在作品的哪一格上。 */
export type FoldWhere =
  | { to: "chapter"; chapterId: string }
  | { to: "node"; nodeId: string }
  /** `at` 见 `ChangeApply`：同一张卡的两个时刻是**两处**，不是一处。 */
  | { to: "card"; cardKind: CardKind; id: string; at: string | null }
  /** 一条时刻本身。改名与挪动落在**同一格**上——那是同一条记录（§8.4 规则 1）。 */
  | { to: "timePoint"; id: string }
  | { to: "cardExistence"; cardKind: CardKind; id: string }
  /** 新时刻落在一个**位置**上，不是一条记录；两条 `add` 永远是两格（§8.4 规则 4）。 */
  | { to: "timePointAdd"; parentId: string | null; afterId: string | null }
  /** 计划树上一条节点本身。删与移落在**同一格**上——那是同一条记录（§8.4 规则 1）。 */
  | { to: "planNode"; id: string }
  /**
   * 新节点落在一个**位置**上。这一格比时刻那一格多一个 `lineId`：计划树的「同一层」
   * 是**脉络 + 上级**两件事一起说的，少了它，两根脉络顶层的两条新节点会合成一格。
   */
  | { to: "planNodeAdd"; lineId: string; parentId: string | null; afterId: string | null }
  /** 一条关系本身。这一单里只有「删」落在这一格上。 */
  | { to: "relation"; id: string }
  /** 新关系落在**两端**上，不是一条记录。 */
  | { to: "relationAdd"; aId: string; bId: string };

/**
 * 这一处里的一步。
 *
 * `before` 是**上一步叠完之后的中间态**，不是作者当前作品里的原文（§4.4）。
 * A2 是接着 A1 改出来的那一句提的；展开里如果给 A2 显示原始的 T，那一屏就是在
 * 说谎——作者会以为 A2 是对着他现在看得见的字提的。
 *
 * 结构族同理，只是「中间态」是一条记录的中间态：同一条时刻先改名再挪动，
 * 第二步的「前」是改名之后的那份记录。两族各带自己的 `of`，读的人不用回头看是哪一格。
 */
export type TextFoldStep = { of: "text"; itemId: string; before: string; after: string };
export type StructuralFoldStep = {
  of: "structural";
  itemId: string;
  before: Fields;
  after: Fields;
};
export type FoldStep = TextFoldStep | StructuralFoldStep;

/** 一处：合起来的「前→后」，加上它是由哪几步、按什么顺序叠出来的。 */
export type TextFoldSpot = {
  of: "text";
  where: FoldWhere;
  before: string;
  after: string;
  steps: TextFoldStep[];
};
export type StructuralFoldSpot = {
  of: "structural";
  where: FoldWhere;
  before: Fields;
  after: Fields;
  steps: StructuralFoldStep[];
};
export type FoldSpot = TextFoldSpot | StructuralFoldSpot;

/**
 * `"removed"` 是结构族独有的一种没叠进去：**这一组前面有一条删除**（§8.4 规则 3）。
 *
 * 它加在这里而不是加进 `TransformSkipReason`：那三个名字与后端 `change_transform.py`
 * 同名同义，是两侧共读的正文里的词，这一单不动它们。
 */
export type FoldSkipReason = "variants" | "drifted" | TransformSkipReason | MergeSkipReason;

/** 没能叠进去的一条，和一句说得出口的理由。**没叠进去不等于作者不能采纳它。** */
export type FoldSkip = { itemId: string; reason: FoldSkipReason; detail: string };

export type Fold = { spots: FoldSpot[]; skipped: FoldSkip[] };

/**
 * 叠加过程中的一处，在**当前叠加态**和**原文**里各占的区间。
 *
 * 两套下标都要留着：`start`/`end` 是下一条提议落进来时用来判「是不是同一处」的，
 * `originStart`/`originEnd` 是最后回原文取那句「前」用的。只留一套就得在两边之间
 * 反复换算，换算错了就是「前」显示错行。
 */
type Region = {
  originStart: number;
  originEnd: number;
  start: number;
  end: number;
  steps: OrderedStep[];
};

/** 内部用：`order` 是提议顺序，合并两处时靠它把步骤排回作者提的那个次序。 */
type OrderedStep = TextFoldStep & { order: number };

type TextContainer = {
  of: "text";
  where: FoldWhere;
  origin: string;
  text: string;
  regions: Region[];
};

/**
 * 结构族的容器。`origin` 是这条记录**当前**的样子，`changed` 是已经叠上去的覆盖层。
 *
 * 「逐字段后来居上」在这里就是一句 `{ ...changed, ...overlay }`（§8.4 规则 2）：
 * 后一笔改到的字段盖掉前一笔，没改到的原样留着。文本族那边靠区间，这边靠字段名——
 * 两种「同一处」的判据不同是因为两种东西不同，不是两套写法。
 */
type StructuralContainer = {
  of: "structural";
  where: FoldWhere;
  /** 这一格里的 id 该拿哪张表去翻名字（见 `IdFamily`）。从 `locate` 那一格抄下来。 */
  family: IdFamily;
  origin: Record<string, unknown>;
  changed: Record<string, unknown>;
  steps: StructuralFoldStep[];
};

type Container = TextContainer | StructuralContainer;

/**
 * 「这一条要改哪一格」这一族：一个 kind 一个，回答的是作品里哪一格、那一格现在是什么。
 *
 * 解析 id 的活全在这一族里，`land*Step` 那一族一个 id 都不读——两边合起来正好是后端
 * `_merged_work` 的分工（它也是先把 chapter/node/card 找出来，再问 `transform`）。
 */

/** 章内改动：`text.replace` 与 `text.insert` **共用这一个**，落点都是一整章。 */
function locateChapter(
  target: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): TextSpot | null {
  const chapterId = str(target, "chapter_id");
  if (chapterId === null) return null;
  const current = work.chapters[chapterId];
  if (current === undefined) return null;
  return { of: "text", key: `chapter:${chapterId}`, where: { to: "chapter", chapterId }, current };
}

/**
 * `plan.node.body` 两个键都认：夹具写 `node_id`，产线上 `propose_*` 发的是 `id`。
 * 后端那侧是 `target.get("id", target.get("node_id"))`，认的也是两个。**别删任何一个。**
 */
function locateNodeBody(
  target: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): TextSpot | null {
  const nodeId = str(target, "id") ?? str(target, "node_id");
  if (nodeId === null) return null;
  const current = work.nodeBodies[nodeId];
  if (current === undefined) return null;
  return { of: "text", key: `node:${nodeId}`, where: { to: "node", nodeId }, current };
}

/**
 * `card.description` 认哪张卡**只看 `base`**，理由与 `assessCardDescription` 那一段
 * **一字不差**：`base.kind` 是后端按 id 反查出来的真身，`target.kind` 是 AI 自报的。
 * 所以签名里根本没有 `target`——拿不到，就不会有人顺手读回去。
 *
 * 两层各信各的：这一层与 `landCardDescriptionStep` 读的不是同一个字段，是设计不是不
 * 一致（那一层没有 `base` 可读）。同一条提议会在清单里判成正常、在折叠里判成找不到。
 */
function locateCardDescription(
  base: Record<string, unknown>,
  work: WorkText,
): TextSpot | null {
  const cardKind = str(base, "kind");
  if (cardKind !== "concept" && cardKind !== "relation") return null;
  const id = str(base, "id");
  if (id === null) return null;
  const at = str(base, "at");
  const current = work.cardTextAt(cardKind, id, at);
  if (current === undefined) return null;
  // **`at` 必须进键。** 不进键的话「A1 改 k1 的初始描述」和「A2 改 k1 在 t3 那一刻
  // 的描述」会并成同一处，面板上显示成一个「前→后」——那是两处互不相干的改动，
  // 并起来是在说谎。`@` 后面接空串就是初始那一份。
  const key = `card:${cardDescriptionKey(cardKind, id)}@${at ?? ""}`;
  return { of: "text", key, where: { to: "card", cardKind, id, at }, current };
}

/**
 * 三种时刻改动**共用这一个**：改名、挪动、删除落的是同一条记录，所以是同一格
 * （§8.4 规则 1）。分组键里只有记录的 id，**没有 kind**——把 kind 缀进去，
 * 同一条时刻的改名与挪动就会在面板上裂成两处，作者看到的是「这条时刻有两件事」，
 * 而实际上只有一条时刻被动了。
 *
 * 它读 `target.id` 而不是 `base`：§7.1 那张表里，时刻三种的 `base` 记的是**它当时
 * 长什么样**（`title`/`parent_id`/…），根本没有 id 这一格。这和 `card.description`
 * 读 `base` 不冲突——那一层要防的是 AI 自报的 `kind` 认错卡的种类，而一条时刻 id
 * 就是一条时刻 id，没有第二种解读。
 */
function locateTimePoint(
  target: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): StructuralSpot | null {
  const id = str(target, "id");
  if (id === null || id === "") return null;
  const now = work.timePoint(id);
  if (now === undefined) return null;
  return {
    of: "structural",
    key: `time:${id}`,
    group: "shared",
    where: { to: "timePoint", id },
    record: timePointRecord(now),
  };
}

/** 在场区间：认哪张卡只看 `base`，与 `locateCardDescription` 同一条理由。 */
function locateCardExistence(
  base: Record<string, unknown>,
  work: WorkText,
): StructuralSpot | null {
  const cardKind = str(base, "kind");
  if (cardKind !== "concept" && cardKind !== "relation") return null;
  const id = str(base, "id");
  if (id === null) return null;
  const now = work.cardExistence(cardKind, id);
  if (now === undefined) return null;
  return {
    of: "structural",
    key: `exists:${cardDescriptionKey(cardKind, id)}`,
    group: "shared",
    where: { to: "cardExistence", cardKind, id },
    record: { exists_from: now.existsFrom, exists_until: now.existsUntil },
  };
}

/**
 * 新时刻落在一个**位置**上。`group: "own"` 是 §8.4 规则 4：两条 `add` 就算落点一样
 * 也是**两条不同的新时刻**，叠在一起会合出一条谁也没提议过的记录（甲的标题配乙的描述）。
 *
 * `record` 是空的，这是有意的（§8.8 末段）：它还不存在，「它现在是什么样」没有答案。
 * 于是面板上「前」那一侧每一行都是空的——不是编一条空记录出来凑对称。
 */
function locateTimePointAdd(
  target: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): StructuralSpot | null {
  const parentId = idOrNull(target, "parent_id");
  const afterId = idOrNull(target, "after_id");
  if (parentId === undefined || afterId === undefined) return null;
  if (!landingExists(parentId, afterId, work)) return null;
  return {
    of: "structural",
    key: `add:${parentId ?? ""}@${afterId ?? ""}`,
    group: "own",
    where: { to: "timePointAdd", parentId, afterId },
    record: {},
  };
}

/**
 * 计划树上一条节点：`plan.node.remove` 与 `plan.node.move` **共用这一个**。
 * 和 `locateTimePoint` 同一条理由——`base` 里记的是「它当时长什么样」，没有 id 那一格。
 */
function locatePlanNode(
  target: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): StructuralSpot | null {
  const id = str(target, "id");
  if (id === null || id === "") return null;
  const now = work.planNode(id);
  if (now === undefined) return null;
  return {
    of: "structural",
    key: `plan:${id}`,
    group: "shared",
    where: { to: "planNode", id },
    record: planNodeRecord(now),
  };
}

/**
 * 新计划节点落在一个**位置**上。`group: "own"` 与 `locateTimePointAdd` 同一条理由：
 * 两条 `add` 就算落点一样也是两条不同的新节点，叠在一起会合出一条谁也没提议过的记录。
 *
 * 键里带 `lineId`：两根脉络的顶层（`parent_id` 都是 `null`）在别的写法里会撞成同一个
 * 键，于是两条毫不相干的新节点被判成同一格。
 */
function locatePlanNodeAdd(
  target: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): StructuralSpot | null {
  const lineId = str(target, "line_id");
  const parentId = idOrNull(target, "parent_id");
  const afterId = idOrNull(target, "after_id");
  if (lineId === null || lineId === "" || parentId === undefined || afterId === undefined) {
    return null;
  }
  if (!planLandingExists(lineId, parentId, afterId, work)) return null;
  return {
    of: "structural",
    key: `planAdd:${lineId}/${parentId ?? ""}@${afterId ?? ""}`,
    group: "own",
    where: { to: "planNodeAdd", lineId, parentId, afterId },
    record: {},
  };
}

/** 一条关系本身。这一单里只有 `relation.remove` 走这一个。 */
function locateRelation(
  target: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): StructuralSpot | null {
  const id = str(target, "id");
  if (id === null || id === "") return null;
  const now = work.relation(id);
  if (now === undefined) return null;
  return {
    of: "structural",
    key: `rel:${id}`,
    group: "shared",
    where: { to: "relation", id },
    record: relationRecord(now),
  };
}

/**
 * 新关系落在**两端**上。`group: "own"` 同上：同两端之间提两条关系（「师徒」和「仇敌」）
 * 是两条，叠在一起会合出一条类型来自甲、描述来自乙的记录。
 */
function locateRelationAdd(
  target: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): StructuralSpot | null {
  const aId = str(target, "a_id");
  const bId = str(target, "b_id");
  if (aId === null || aId === "" || bId === null || bId === "" || aId === bId) return null;
  if (!conceptExists(aId, work) || !conceptExists(bId, work)) return null;
  return {
    of: "structural",
    key: `relAdd:${aId}~${bId}`,
    group: "own",
    where: { to: "relationAdd", aId, bId },
    record: {},
  };
}

/**
 * 第三族的 `locate`：**这一族不进合并视图，所以它没有格子**（见 `RecordKindSpec`）。
 *
 * 写成一个具名函数而不是在表里各写一个 `() => null`：一行一个闭包的话，「这一族为什么
 * 没有格子」那句话就得在十五行上各写一遍，而十五份注释迟早有一份先松口。
 */
function locateNothing(): null {
  return null;
}

/**
 * 找格子的驱动：查 `CHANGE_KINDS`，把活交给那一行的 `locate`。
 * **这个函数体里不出现任何 kind 的名字。** 表里没有的一律 `null`——折叠层会把它记成
 * 一条 skip，不是抛异常。
 */
function locate(
  kind: string,
  target: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeSpot | null {
  const spec = CHANGE_KINDS.get(kind);
  if (spec === undefined) return null;
  if (spec.shape !== "structural") return spec.locate(target, base, work);
  // `family` 在这一处盖上去，不由各个 `locate` 自己填——理由见 `LocatedStructuralSpot`。
  const spot = spec.locate(target, base, work);
  return spot === null ? null : { ...spot, family: spec.family };
}

/**
 * 当前叠加态里的一个位置，回到原文是第几个字。
 *
 * 只对**落在所有区间之外（或正好贴着区间边界）**的位置有意义。落在某个区间**里面**
 * 的位置回不到原文——那个位置上的字是前面某一条提议写出来的，原文里根本没有它。
 * 这不是漏洞：真出现这种位置时，那个区间必然会跟这次改动并成同一处，于是取的是
 * 那个区间自己记着的 `originStart`/`originEnd`，压根不会问到这个函数。
 */
function toOrigin(regions: Region[], pos: number): number {
  let grown = 0;
  for (const region of regions) {
    if (region.end <= pos) {
      grown += region.end - region.start - (region.originEnd - region.originStart);
    }
  }
  return pos - grown;
}

/**
 * 把一步叠进容器，顺带回答 §4.2 的「是不是同一处」。
 *
 * **「同一处」是叠加的副产品，不是另算的一件事**：不比相似度、不设距离阈值、
 * 不看 `variantGroup`。判据只有一条——这一步改的区间，和已经在那儿的某一处
 * **重叠或相邻**。相邻也算，是因为 A2 常常是紧接着 A1 改出来的那句话往下写的，
 * 中间一个作者原来的字都没有；把它算成第二处，屏幕上就会出现两行讲同一句话。
 */
function stackOn(container: TextContainer, landing: Landed, itemId: string, order: number): void {
  const { start, removed, inserted } = landing;
  const delta = inserted - removed;
  const until = start + removed;

  // 这两句必须在动 `regions` 之前算完：`toOrigin` 读的是**这一次改动之前**的区间表。
  let lo = start;
  let hi = until;
  let originLo = toOrigin(container.regions, start);
  let originHi = toOrigin(container.regions, until);

  const kept: Region[] = [];
  const steps: OrderedStep[] = [];
  for (const region of container.regions) {
    if (start <= region.end && region.start <= until) {
      if (region.start < lo) {
        lo = region.start;
        originLo = region.originStart;
      }
      if (region.end > hi) {
        hi = region.end;
        originHi = region.originEnd;
      }
      steps.push(...region.steps);
      continue;
    }
    // 没并进来的：排在这次改动后面的整体挪 `delta`，排在前面的不受影响。
    kept.push(
      region.start > until ? { ...region, start: region.start + delta, end: region.end + delta } : region,
    );
  }

  steps.push({
    of: "text",
    itemId,
    order,
    before: container.text.slice(lo, hi),
    after: landing.text.slice(lo, hi + delta),
  });
  kept.push({ originStart: originLo, originEnd: originHi, start: lo, end: hi + delta, steps });
  kept.sort((left, right) => left.start - right.start);

  container.text = landing.text;
  container.regions = kept;
}

/** 结构族那两种没叠进去，各有一句说得出口的话。 */
function mergeSkipDetail(reason: MergeSkipReason): string {
  if (reason === "removed") {
    return "这一组前面有一条删除，排在它后面的改动落不下去";
  }
  return "这一条的形状我暂时不认识";
}

function skipDetail(landing: Exclude<ChangeLanding, Landed>): string {
  if (landing.reason === "ambiguous") {
    return `这一句在当前内容里有 ${landing.hits} 处一样的，不替作者挑`;
  }
  if (landing.reason === "missing") {
    return "要改的那一句，叠到这里的时候已经找不到了";
  }
  return "这一条的形状我暂时不认识";
}

/**
 * 把一串提议按**作者看到的顺序**叠起来，算出「屏幕上有几处、每一处前后长什么样」。
 *
 * 输出回答三个问题（§4.1）：每一处的前和后；这一处由哪几条按什么顺序叠成，每一条
 * 自己的前→后；哪些条没叠进去、为什么。
 *
 * 不叠的四种，全都**只影响显示，不影响作者能不能采纳**（§4.5 / §4.6）：
 *
 * - 非 `pending`：已经 `adopted` 的那几条**已经在 `work` 里**了，再叠一遍是把同一处
 *   改动算两次；其余三种状态是作者已经处理完的，面板上本来就只剩一行结论。
 * - 同一个 `variantGroup` 里有 ≥2 条待定：那是 agent 给的**候选**，替作者选哪个都是
 *   越权。整组都不叠，一条一条摆回去让作者挑。
 * - `assess` 说 `drifted`：作者自己动过这一段。真分叉要原样回给作者，
 *   漂移那三条路一条都不许被合并视图吃掉。
 * - 叠不上去（找不到 / 不止一处 / 不认识）：说出理由，不猜、不 throw。
 *
 * 注意 `assess` 说 `missing` 的那些条**照叠**：A2 的锚点是 A1 改出来的那句话，对着
 * 作者当前的作品当然找不到——那正是 §4.7 要在面板上解释清楚的情形，不是叠不上去。
 */
export function foldChanges(items: ChangeItemView[], work: WorkText): Fold {
  // 两族各一张容器表：一格要么装一段字、要么装一条记录，没有第三种。`appeared` 存的是
  // 容器本身而不是键，于是「第一次出现的先摆」这件事在两族之间也是一个顺序。
  const textContainers = new Map<string, TextContainer>();
  const structuralContainers = new Map<string, StructuralContainer>();
  const appeared: Container[] = [];
  const skipped: FoldSkip[] = [];
  let order = 0;

  const pending = items.filter((item) => item.status === "pending");
  const candidates = new Map<string, number>();
  for (const item of pending) {
    const group = String(item.variantGroup);
    candidates.set(group, (candidates.get(group) ?? 0) + 1);
  }

  for (const item of pending) {
    const target = item.target as Record<string, unknown>;
    const payload = item.payload as Record<string, unknown>;
    const base = item.base as Record<string, unknown>;

    const siblings = candidates.get(String(item.variantGroup)) ?? 1;
    if (siblings > 1) {
      skipped.push({
        itemId: item.id,
        reason: "variants",
        detail: `这一处有 ${siblings} 个候选，没法替作者选`,
      });
      continue;
    }

    if (assess(item, work).outcome === "drifted") {
      skipped.push({
        itemId: item.id,
        reason: "drifted",
        detail: "这一段原文已经变过，怎么合要作者自己看一眼",
      });
      continue;
    }

    // 分族：查的是表里那一行的 `shape`，**这里不出现任何 kind 的名字**。
    // 表里没有 → 「我暂时不认识」，和从前 `landChange` 走到底的那一条同一句话。
    const family = shapeOf(item.kind);
    if (family === undefined) {
      skipped.push({
        itemId: item.id,
        reason: "unrecognised",
        detail: skipDetail({ landed: false, reason: "unrecognised" }),
      });
      continue;
    }

    if (family === "text") {
      // 形状先判、容器后找：「这条提议认不认得」由 `kind`/`target`/`payload` 说了算，
      // 跟那一章在不在作品里没关系。后端 `_merged_work` 是反过来的（先找容器，找不到
      // 就报 `missing`），差别只在一种 `propose_*` 发不出来的畸形 target 上，且两边都是
      // 不叠——回执里记了这一处。
      const shape = landChange(item.kind, target, payload, "");
      if (!shape.landed && shape.reason === "unrecognised") {
        skipped.push({ itemId: item.id, reason: "unrecognised", detail: skipDetail(shape) });
        continue;
      }
    }

    const spot = locate(item.kind, target, base, work);
    if (spot === null) {
      skipped.push({
        itemId: item.id,
        reason: "missing",
        detail: "这一条要改的那一处，在当前作品里找不到",
      });
      continue;
    }

    if (spot.of === "text") {
      let container = textContainers.get(spot.key);
      if (container === undefined) {
        container = {
          of: "text",
          where: spot.where,
          origin: spot.current,
          text: spot.current,
          regions: [],
        };
        textContainers.set(spot.key, container);
        appeared.push(container);
      }

      const landing = landChange(item.kind, target, payload, container.text);
      if (!landing.landed) {
        skipped.push({ itemId: item.id, reason: landing.reason, detail: skipDetail(landing) });
        continue;
      }
      stackOn(container, landing, item.id, order);
      order += 1;
      continue;
    }

    // §8.4 规则 4：`group: "own"` 的那一档把条目 id 缀进键里，于是它永不与任何东西同组。
    const key = spot.group === "own" ? `${spot.key}#${item.id}` : spot.key;
    let container = structuralContainers.get(key);
    if (container === undefined) {
      container = {
        of: "structural",
        where: spot.where,
        family: spot.family,
        origin: spot.record,
        changed: {},
        steps: [],
      };
      structuralContainers.set(key, container);
      appeared.push(container);
    }

    // 「前」是**这一格叠到目前为止的样子**，不是作者作品里的原值——和文本族的
    // `container.text` 是同一件事，只是这边按字段叠。
    const before = { ...container.origin, ...container.changed };
    const outcome = mergeChange(item.kind, target, payload, before);
    if ("skip" in outcome) {
      skipped.push({
        itemId: item.id,
        reason: outcome.skip,
        detail: mergeSkipDetail(outcome.skip),
      });
      continue;
    }

    const overlay = overlayOf(before, outcome.merged);
    const faces = facesOf(before, overlay, work, spot.family);
    container.steps.push({
      of: "structural",
      itemId: item.id,
      before: faces.before,
      after: faces.after,
    });
    container.changed = { ...container.changed, ...overlay };
    order += 1;
  }

  const spots: FoldSpot[] = [];
  for (const container of appeared) {
    if (container.of === "text") {
      for (const region of container.regions) {
        spots.push({
          of: "text",
          where: container.where,
          before: container.origin.slice(region.originStart, region.originEnd),
          after: container.text.slice(region.start, region.end),
          steps: [...region.steps]
            .sort((left, right) => left.order - right.order)
            .map(({ itemId, before, after }) => ({ of: "text" as const, itemId, before, after })),
        });
      }
      continue;
    }
    // 一条都没叠进去的容器不出现在面板上：它是「locate 认得这一格、但那一条落不下去」
    // 留下的空壳，摆出来会是一处没有任何变化的「前→后」。文本族天然如此（`regions`
    // 是空的），这一句是把结构族对齐到同一条。
    if (container.steps.length === 0) continue;
    const faces = facesOf(container.origin, container.changed, work, container.family);
    spots.push({
      of: "structural",
      where: container.where,
      before: faces.before,
      after: faces.after,
      steps: container.steps,
    });
  }
  return { spots, skipped };
}

/**
 * 「同一处连着改了好几次」的那几串（作者 2026-09-23：「同一处改了好几次合成一行……可以。」）：每一串是同一处上叠起来的
 * 几条的 id，按提议次序，至少两条。
 *
 * **就是 `foldChanges` 叠出两步以上的那几处**——「是不是同一处」只有叠加那一份说法，这里不另判一遍。所以它跟着叠加的
 * 规矩走：只叠待处理的，候选（同组几版）、原文已变的不叠。
 */
export function sameSpotRuns(items: ChangeItemView[], work: WorkText): string[][] {
  return foldChanges(items, work)
    .spots.filter((spot) => spot.steps.length > 1)
    .map((spot) => spot.steps.map((step) => step.itemId));
}

/**
 * 全部条目，**按作者该读的顺序**：先按变更集（后端按 `created_at` 给，一轮一个集），集内按**协作栏里卡片从上往下的先后**
 * （`cardOrder`：`CollabRound` 的 `cardOrderOf`，回复里工具调用的先后、合成那一行整串摆在它第一条的位置）。
 *
 * **集内缺一条就整集退回 `position`**：老数据、回复没存下来的中断轮拿不到调用次序；只排一半、另一半按 `position` 插进去，排出来的
 * 既不是回复里的先后、也不是落库的先后。先后相同的（不该有）再比 `position`，好让次序每次都一样。
 *
 * ~~集内只按 `position`~~：那是后端落库的先后。一轮里并发执行的几次提议抢锁落库，和回复里的先后对不上——作者 2026-09-27：
 * 「明明现在节拍的proposal第一条是铺垫：教室里的战力争论。为什么这条反而会变成live mode队列中的第三条？」（真书上那一轮 38 条
 * 节拍，回复里第 1 条落库排第 5）。
 *
 * 清单面板的 `ordered` 就是它——卡片 id 的名次、live 那一队、「同一处」的叠加次序都从那一份来（见那一段）。
 */
export function proposalsInCardOrder<T extends { id: string; position: number }>(
  sets: readonly { id: string }[],
  itemsBySet: Readonly<Record<string, readonly T[]>>,
  cardOrder: ReadonlyMap<string, number>,
): T[] {
  return sets.flatMap((set) => {
    const items = itemsBySet[set.id] ?? [];
    const known = items.every((one) => cardOrder.has(one.id));
    return [...items].sort((left, right) =>
      known
        ? (cardOrder.get(left.id) as number) - (cardOrder.get(right.id) as number) || left.position - right.position
        : left.position - right.position,
    );
  });
}

/**
 * 待处理里**用不上**的那几条：判定是「目标已经找不到」「这一条我暂时不认识」（`missing` / `unrecognised`）。
 *
 * 作者 2026-09-23：「这种无法被利用的情况，应该直接让卡片变色，如和采纳、放弃一个颜色，然后状态改为失败（而不是待处理）」。
 * **显示层的判定，后端状态不动**（仍是 `pending`）。它们不算待处理：卡上写「失败」、灰暗、不摆应用 / 放弃，不进 live 队列，
 * 不进各处的待处理计数（合成卡状态句、历史红点、live 面板）。
 *
 * 不算失败的：
 * - 原文已变（`drifted`）：还能「覆盖应用 / 使用新版重做」。
 * - 目标不止一处（`ambiguous`）：作者指一处就能用（「就用这一处」）。~~CONTROL 的读法把它也算进失败~~——那会把一条作者一下就能
 *   用上的路关掉，和「无法被利用」对不上，这一处照作者的原话读。
 * - 「同一处」里接在前一步后面的那一步：它单独判「找不到」，是在**等**前一步（「连同它依赖的那几条一起采纳」）。按变更集（一轮
 *   一个）叠一遍认出来，同「回复」里那一行。
 * - 挂在这条对话里待定的新故事线 / 新节点底下、排在待定的新节点后面的新节点（C1 1.2，`planChain.ts`）：链叠得起来，它在**等**链上
 *   那几条（「连同它依赖的那几条一起采纳」）；依赖的那条放弃了，它采纳不了、卡上说为什么，但**作者还要拿主意**（放弃它），不是失败。
 */
export function failedProposals(items: readonly ChangeItemView[], work: WorkText): Set<string> {
  const bySet = new Map<string, ChangeItemView[]>();
  for (const item of items) {
    if (item.status !== "pending") continue;
    bySet.set(item.setId, [...(bySet.get(item.setId) ?? []), item]);
  }
  const waiting = new Set<string>();
  for (const members of bySet.values()) {
    const inOrder = [...members].sort((left, right) => left.position - right.position);
    for (const spot of foldChanges(inOrder, work).spots) {
      for (const step of spot.steps.slice(1)) waiting.add(step.itemId);
    }
  }
  for (const id of planChains(items, work).keys()) waiting.add(id);
  const failed = new Set<string>();
  for (const members of bySet.values()) {
    for (const item of members) {
      if (waiting.has(item.id)) continue;
      const outcome = assess(item, work).outcome;
      if (outcome === "missing" || outcome === "unrecognised") failed.add(item.id);
    }
  }
  return failed;
}

/**
 * 这一条还等着作者拿主意吗。
 *
 * 页边那一张提议卡**画成能点的那几颗按钮、还是只剩一行结论**，就是这一句
 * （`ChangeListPanel` 的 `Item`）。历史里那几颗小红点数的也是它（`agent/awaiting.ts`）：
 * 作者 2026-09-12 要的是「未处理条数」，红点上的数必须等于他点进那条对话之后会看到几张
 * 还能点的卡，所以两处读同一句，不各写一份——这个仓库在字数上吃过「七把尺」的亏。
 *
 * 收的是 `status` 而不是整条条目，好让它当类型守卫用：卡那一头在「不再等着」那一支里
 * 要拿 `status` 去查结论那一行的措辞（`SETTLED`），那一支里它不可能是 `pending`。
 */
export function awaitsDecision(status: ChangeItemView["status"]): status is "pending" {
  return status === "pending";
}

// ---------------------------------------------------------------------------
// 撤回（BU-F，`design.md` §4.2；后端合同 §4.4）
// ---------------------------------------------------------------------------

/**
 * 撤回判定读的「作者现在的作品」。
 *
 * 和 `WorkText` 分开：`assess` 只问「这一条落不落得下去」，逐个对象查一眼就够；撤回要问的是「采纳之后这一处 / 这一组
 * 有没有被动过」——整组兄弟的先后、有没有孩子、有没有东西钉在一个时刻上、卡片在那一刻有没有自己的版本——这些都得
 * 看整张表（§4.2.4 末段：「前端判定所需的『现在』都在 session 上」）。接线层从 `planWork` 与各章屏幕上的正文拼它。
 */
export type UndoWork = {
  /** chapterId → 屏幕上的正文（`drafts[id] ?? chapter.text`，同 `WorkText.chapters`）。 */
  chapterTexts: Record<string, string>;
  /**
   * 章与它现在钉的时刻。`planWork.chapters` 已经合并了作者重新钉过的那一份（`session.tsx` 的 `planWork`）。
   *
   * 稿子那一族（`design-proposal-cards.md` §3.2）把这一格从 `"id" | "timePointId"` 放宽到带
   * `title` / `volumeId` / `position` / `beats`：撤回要问的是「采纳之后这一处动没动」——改名要比现名，
   * 挪章要比整组先后，撤回「新添一章」要问它底下有没有节拍。**数据本来就在**，`planWork.chapters`
   * 就是整份 `Chapter[]`，这一格只是别再把它收窄掉。
   */
  chapters: readonly Pick<
    Chapter,
    "id" | "timePointId" | "title" | "volumeId" | "position" | "beats" | "outline"
  >[];
  timeNodes: readonly TimeNode[];
  /** 故事线。提议卡 fe-newkinds 起要整条（名字、颜色、先后）：撤回线那四类要比这几格。 */
  lines: readonly StoryLine[];
  nodes: readonly PlanNode[];
  concepts: readonly Concept[];
  relations: readonly Relation[];
  /**
   * 卷。~~只用来判「这一章的卷还在不在」，所以只要 id。~~ 提议卡 fe-newkinds 起要整条：撤回卷那四类和卷纲修改要比名字、卷纲、
   * 先后。卷纲是屏幕上那一份（`planWork` 已经合并了合并器里压着的那一笔）。
   */
  volumes: readonly Volume[];
  materials: readonly Material[];
  writingRules: readonly WritingRule[];
  /** 现在的书名（F 单，撤回「书名修改」要比）。**可缺，缺了那一类一律撤不回**（`MODIFIED`），同下面笔记那两格。接线层总给。 */
  title?: string;
  /**
   * 设定卡的分类清单（C2）。撤回一条「改字段值」要问：那几格还在不在卡现在的分类里（后端按卡现在的分类收字段值，不在就写不回去）、
   * 叫什么（撤不回时那句话里说哪几格）、是什么类型（最初那一份原来没有那一格，撤回要写那一类的空值）。
   *
   * **可缺，缺了就是一个分类都没有**（同 `WorkText.cardCategories`）：别处早先写下的夹具没有它；没有分类，改字段值那一类一律撤不回，
   * 不是当成「字段都在」放行。接线层总给。
   */
  cardCategories?: readonly CardCategory[];
  /**
   * 笔记、笔记文件夹（G 单）。**可缺，缺了笔记那 8 类一律撤不回**（`MODIFIED`）——不是当成「一条都没有」：那样一条删掉的笔记会被判
   * 成「还空着、能放回去」，撤回当场 409。别处早先写下的夹具没有它们；接线层总给。
   */
  notes?: readonly Note[];
  noteFolders?: readonly NoteFolder[];
};

type TimeEditFields = { title?: string; description?: string };
/** 采纳记录里一段对应正文那五格（驼峰，同后端 `TEXT_REF_CELLS`）。 */
export type RefCells = {
  fromChapterId: string;
  fromBeatId: string | null;
  toChapterId: string;
  toBeatId: string | null;
  timePointId: string | null;
};
const REF_CELL_KEYS = ["fromChapterId", "fromBeatId", "toChapterId", "toBeatId", "timePointId"] as const;

/** 一段对应正文 → 采纳记录那五格。 */
function refCells(span: NarrativeSpan, timePointId: string | null): RefCells {
  return {
    fromChapterId: span.from.chapterId,
    fromBeatId: span.from.beatId ?? null,
    toChapterId: span.to.chapterId,
    toBeatId: span.to.beatId ?? null,
    timePointId,
  };
}

/** 采纳记录那五格 → 一段对应正文的起止。 */
function spanOfCells(cells: RefCells): NarrativeSpan {
  return {
    from: { chapterId: cells.fromChapterId, beatId: cells.fromBeatId },
    to: { chapterId: cells.toChapterId, beatId: cells.toBeatId },
  };
}

/** 两份五格逐格一样吗。 */
function sameRefCells(a: RefCells, b: RefCells): boolean {
  return REF_CELL_KEYS.every((key) => a[key] === b[key]);
}
type ExistenceFields = { existsFrom?: string | null; existsUntil?: string | null };

/**
 * 采纳记录（`ChangeItemView.application`，§4.4.2）。`kind` 与 `ChangeApply.to` 同名；id 都是字符串，`null` 是根 / 初始 /
 * 不设限。后端只校验形状、存、原样带回，**判定全在前端**（D40）。
 */
export type Application =
  | {
      kind: "chapter";
      chapterId: string;
      before: string;
      after: string;
      contextBefore: string;
      contextAfter: string;
    }
  | { kind: "node"; nodeId: string; before: string; after: string }
  | {
      kind: "card";
      cardKind: CardKind;
      cardId: string;
      at: string | null;
      hadOwnVersion: boolean;
      before: string | null;
      after: string;
    }
  | { kind: "timePointEdit"; timeNodeId: string; before: TimeEditFields; after: TimeEditFields }
  | {
      kind: "cardExistence";
      cardKind: CardKind;
      cardId: string;
      before: ExistenceFields;
      after: ExistenceFields;
    }
  | {
      kind: "timePointAdd";
      timeNodeId: string;
      parentId: string | null;
      afterId: string | null;
      title: string;
      description: string;
    }
  | {
      kind: "planNodeAdd";
      planNodeId: string;
      lineId: string;
      parentId: string | null;
      afterId: string | null;
      title: string;
      body: string;
    }
  | {
      kind: "relationAdd";
      relationId: string;
      aId: string;
      bId: string;
      /** 分类（作者 10-06，可空）。 */
      type: string;
      /**
       * 线上的字（作者 10-06）。新记的必有（后端 `APPLICATION_FIELDS` 要这一格）；**迁移之前记下的老记录没有**，那时的 `type` 就是
       * 线上的字——撤回判定照迁移的规矩读（见 `assessUndo` 的 `relationAdd`）。
       */
      value?: string;
      directed: boolean;
      description: string;
    }
  | {
      kind: "timePointMove";
      timeNodeId: string;
      before: { parentId: string | null; siblings: string[] };
      after: { parentId: string | null; siblings: string[] };
      /**
       * 采纳那一下作者确认过、当场对调了登场 / 退场的那几张卡（合同 `contracts/structure-ops.json` 的 `timeMove.application`，`change-applications.json` 的
       * `optionalFields`）：每张恰好 `{kind, id}`，同一张不重复。没对调就不带；这一格出现之前记下的老记录也没有它。
       */
      swapped?: SwappedCard[];
    }
  | PlanNodeMoveRecord
  /**
   * **老形状**的挪节点记录（作者 10-07 之前记的：只在同一层里换先后）——顶层有 `parentId`、两侧是那一组兄弟的完整先后。照旧认得、照旧
   * 能撤回；新记的一律是上面那一种（`PlanNodeMoveRecord`）。两种靠 `before` 里有没有 `lineId` 分（spec），见 `isPlanSpotMove`。
   */
  | {
      kind: "planNodeMove";
      planNodeId: string;
      parentId: string | null;
      before: { siblings: string[] };
      after: { siblings: string[] };
    }
  /**
   * 改计划节点的几格（`plan.node.fields`，作者 10-07）。同 `cardFields`：`before` / `after` **同一组键**，就是这一笔真的写了的那几格
   * （`title` / `timePointId` 的子集，不空）；`before` 是按下采纳那一刻节点上的值。撤回 = 原样写回 `before`。
   */
  | { kind: "planNodeFields"; planNodeId: string; before: PlanNodeFieldsPatch; after: PlanNodeFieldsPatch }
  /**
   * 删除那五类，同形：删的是谁 + 墓碑 id。章与节拍两类是提议卡 S6 接的（合同 `design.md §6.1.1` 第 4、8 类
   * ④「和协作栏删除三类同形」）。删概念卡（`conceptRemove`，E 单）同形，墓碑里连着外键连带删掉的那几张关系卡。
   */
  | {
      kind:
        | "timePointRemove"
        | "planNodeRemove"
        | "relationRemove"
        | "conceptRemove"
        | "chapterRemove"
        | "beatRemove"
        | "planNodeRefRemove";
      targetId: string;
      tombstoneId: string;
    }
  /**
   * 对应正文那两类（删那一类走上面的墓碑形，撤回照墓碑原样、原 id 放回原位——建行的路由只收 ULID，照记录重新建放不回
   * 样例包、导入来的那几段）。五格同后端 `TEXT_REF_CELLS`，键集合核的是 `contracts/change-applications.json`。
   */
  | ({ kind: "planNodeRefAdd"; nodeId: string; refId: string } & RefCells)
  | { kind: "planNodeRefUpdate"; nodeId: string; refId: string; before: RefCells; after: RefCells }
  /**
   * 稿子那一族。键集合**逐字照后端 `change_set.py` 的 `APPLICATION_FIELDS`**，这一端
   * 一个名字都不自创；核它的那份合同是 `contracts/change-applications.json`，测试读它。
   *
   * `before` / `after` 各是一格 `{title}`，**恰好这一个键**——后端 `_validate_application`
   * 用的是 `_exact_keys({"title"})`，多一个键、少一个键都是 422。
   */
  | { kind: "chapterRename"; chapterId: string; before: { title: string }; after: { title: string } }
  /**
   * 改参考资料。`before` / `after` 的**键集合一样**，就是这一条真的要改的那几个键
   * ——`before` 是按下采纳那一刻作品上这几格的值（不是 `payload.before`，那是提议那一刻的）。
   *
   * 后端 `_validate_application` 对这两侧要的是**键 ⊆ `{body, useWhen}`**（不是「恰好」），
   * 所以这一端读回来走 `isPatch` 而不是 `isExact`——两处差一个「缺」字，收严了会把一份后端
   * 存得下的记录读成读不懂。
   */
  | {
      kind: "materialEdit";
      materialId: string;
      before: MaterialEditPatch;
      after: MaterialEditPatch;
    }
  /**
   * 改设定卡的几格（`card.fields`，作者 10-06）。同 `materialEdit`：`before` / `after` **同一组键**，就是这一笔真的写了的那几格
   * （`CARD_FIELDS_KEYS` 的子集；~~`cardType` / `value` / `description` 的子集~~，E 单起多了名字、别名、两端、方向。概念卡没有 `value` /
   * 两端 / 方向，关系卡没有名字，两端总一起带）；`before` 是按下采纳那一刻卡上的值，`after` 原样是提议的 payload（后端采纳绑定
   * `after == payload`，E 单起还核 `cardId` / `cardKind` == 提议 target）。撤回 = 原样写回 `before`。
   */
  | {
      kind: "cardFields";
      cardKind: CardKind;
      cardId: string;
      before: CardFieldsPatch;
      after: CardFieldsPatch;
    }
  /**
   * 改设定卡的字段值（`card.field_values`，C2）。`before` / `after` / `hadOwnValues` **同一组键**（字段 id），不空；`after` 原样是
   * payload 的 `values`、`at` 是 payload 的 `at`（后端采纳绑定逐个比）。
   *
   * `hadOwnValues[f]` 是按下采纳那一刻、那一格在 `at` 那一刻**有没有自己的一行**；`before[f]` 有就是那一行的值，没有就是那一刻解析
   * 出来的值（接着用前面的那一份；哪一刻都没写过是 `null`）。撤回照它分两种：有自己的一行就写回 `before`，没有就把这一笔立的那一行
   * 撤掉、回到接着用前面的（同 `card` 的 `hadOwnVersion`，D44）。
   */
  | {
      kind: "cardFieldValues";
      cardKind: CardKind;
      cardId: string;
      at: string | null;
      hadOwnValues: Record<string, boolean>;
      before: Record<string, FieldValue>;
      after: Record<string, FieldValue>;
    }
  /**
   * 加进写作守则。**没有 `before`**：这是一条新添，采纳之前那一条守则不存在，没有旧值
   * 可记（同 `timePointAdd` / `planNodeAdd` / `relationAdd` 那三支）。`text` 记的是**未折
   * 空白的原文**，撤回时折过再比（见 `foldSpaces`）。
   */
  | { kind: "writingRuleAdd"; ruleId: string; text: string; scope?: RuleScope[] }
  /**
   * 新添一章。**没有 `before`**：这是一条新添，采纳之前那一章不存在，没有旧值可记（同
   * `timePointAdd` / `planNodeAdd` / `relationAdd` 那三支）。六格逐字照后端
   * `APPLICATION_FIELDS`，`volumeId` / `afterId` 两格可空。
   *
   * `text` / `outline` 记的是**写进去的那一份**：撤回时拿它们和屏幕上的正文、章纲比，
   * 作者接手改过一个字这一条就撤不回（D56）。
   */
  | {
      kind: "chapterAdd";
      chapterId: string;
      volumeId: string | null;
      afterId: string | null;
      title: string;
      text: string;
      outline: string;
    }
  /*
    笔记那 8 类（G 单）。逐格照后端 `contracts/change-applications.json`。新建、删除两种没有 `before`：新建记写进去的那一份
    （撤回时拿它比，作者接手改过一个字就撤不回），删除记删掉的那一整条（撤回照它原样建回来，笔记连两个时间）。
  */
  | { kind: "noteAdd"; noteId: string; folderId: string | null; body: string }
  /** `updatedAt`：按下采纳那一刻这条笔记的最后修改时间（撤回连它一起写回去，同 `noteRemove` 那两个时间）。 */
  | { kind: "noteEdit"; noteId: string; before: { body: string }; after: { body: string }; updatedAt: string }
  | { kind: "noteMove"; noteId: string; before: { folderId: string | null }; after: { folderId: string | null } }
  | { kind: "noteRemove"; noteId: string; body: string; folderId: string | null; createdAt: string; updatedAt: string }
  | { kind: "noteFolderAdd"; folderId: string; title: string; parentId: string | null }
  | { kind: "noteFolderRename"; folderId: string; before: { title: string }; after: { title: string } }
  | { kind: "noteFolderMove"; folderId: string; before: { parentId: string | null }; after: { parentId: string | null } }
  | { kind: "noteFolderRemove"; folderId: string; title: string; parentId: string | null }
  /** 挪参考资料（H 单）：同 `volumeMove`，记写完前后两份全书的先后。 */
  | { kind: "materialMove"; materialId: string; before: { siblings: string[] }; after: { siblings: string[] } }
  /** 删参考资料（H 单）：同 `volumeRemove`，记删掉的那一份四格和它排第几（撤回照它原样建回来）。 */
  | { kind: "materialRemove"; materialId: string; title: string; body: string; useWhen: string; position: number }
  /** 新参考资料。同样没有 `before`；五格逐字照后端那张表，`afterId` 可空。 */
  | {
      kind: "materialAdd";
      materialId: string;
      afterId: string | null;
      title: string;
      body: string;
      useWhen: string;
    }
  /**
   * 新建设定卡。同样没有 `before`；八格逐字照后端那张表，`existsFrom` / `existsUntil` /
   * `afterId` 三格可空。
   *
   * `title` / `cardType` / `description` 记的是**写进去的那一份**：撤回时拿它们和屏幕上
   * 那张卡比，作者接手改过一个字这一条就撤不回（D56，同 `chapterAdd` 的 `text`）。
   */
  | {
      kind: "cardAdd";
      cardKind: CardKind;
      cardId: string;
      cardType: string;
      title: string;
      description: string;
      existsFrom: string | null;
      existsUntil: string | null;
      afterId: string | null;
    }
  /**
   * 新添节拍。同样没有 `before`；八格逐字照后端那张表，`afterId` 可空，范围两格同为
   * `null` 或同为整数且 `start < end`。
   */
  | {
      kind: "beatAdd";
      beatId: string;
      chapterId: string;
      afterId: string | null;
      title: string;
      rangeStart: number | null;
      rangeEnd: number | null;
      color: string;
      tailFollowing: boolean;
    }
  /**
   * 改节拍范围。`before` / `after` 各**恰好** `{rangeStart, rangeEnd}` 两个键（后端
   * `_validate_application` 用的是 `_exact_keys`）。
   *
   * **没有 `chapterId`**（`design.md §6.1.8` 第 1 条）：撤回时按 `beatId` 从当前作品查它在
   * 哪一章。节拍换章只会经拆章 / 合章，那两种同时会改范围，严格比本来就过不了。
   */
  | { kind: "beatRange"; beatId: string; before: RangeCells; after: RangeCells }
  /** 新建时间轴分组（H 单）：照 `timePointAdd`，记写进去的那一份（撤回时比名字、问里面空不空）。 */
  | { kind: "timeFolderAdd"; folderId: string; parentId: string | null; afterId: string | null; title: string; description: string }
  /**
   * 解散时间轴分组（H 单）：记那个分组原来的样子（名字、说明、挂在哪、排第几）和里面按先后的那几个——撤回照它在原处建回来、把那几个
   * 放回去（后端 `POST /time-nodes/{id}/regroup`，一个事务）。
   */
  | {
      kind: "timeFolderDissolve";
      folderId: string;
      title: string;
      description: string;
      parentId: string | null;
      position: number;
      childIds: string[];
    }
  /** 改节拍的一格（H 单）：前后两侧恰好同一格（`BEAT_FIELD_KEYS` 里的一个）；「前」是按下采纳那一刻的。 */
  | { kind: "beatFields"; beatId: string; before: BeatFieldsPatch; after: BeatFieldsPatch }
  /** 改守则的一格（F 单）：前后两侧恰好同一格（正文 / 启用）；「前」是按下采纳那一刻的，`updatedAt` 也是（撤回连它写回）。 */
  | { kind: "writingRuleEdit"; ruleId: string; before: WritingRuleEditPatch; after: WritingRuleEditPatch; updatedAt: string }
  /** 删守则（F 单）：删之前它的六格，撤回照这六格建回来。 */
  | {
      kind: "writingRuleRemove";
      ruleId: string;
      text: string;
      enabled: boolean;
      createdAt: string;
      updatedAt: string;
      sourceChangeItemId: string | null;
      /** 适用范围（第 14 版起记；之前采纳的老记录没有这一格，撤回建回来是全部）。 */
      scope?: RuleScope[];
    }
  /** 改书名（F 单）：按下采纳那一刻的书名、写进去的书名。 */
  | { kind: "workTitle"; before: string; after: string }
  /**
   * 挪章。`before` / `after` 各**恰好** `{volumeId, siblings}`（后端 `_volume_siblings`）：
   * `siblings` 是那一组**完整**的顺序、不重复、含这一章。`before` 是按下采纳那一刻它所在的那一组，
   * `after` 是写完之后目标那一组。
   */
  | {
      kind: "chapterMove";
      chapterId: string;
      before: ChapterGroup;
      after: ChapterGroup;
    }
  /** 挪节拍。`before` / `after` 各**恰好** `{siblings}`：本章完整的顺序、不重复、含这个节拍。 */
  | {
      kind: "beatMove";
      beatId: string;
      chapterId: string;
      before: { siblings: string[] };
      after: { siblings: string[] };
    }
  /**
   * 拆一章（提议卡 S7）。意图四格抄 payload（后端绑定逐个比）；`before` / `after` **原样抄拆章回包**——后端在同一个
   * 事务里从库里回读的两份结构，这一端不自己拼（`design.md §6.1.4`）。撤回拿本地现状和 `after` 逐字比。
   */
  | {
      kind: "chapterSplit";
      chapterId: string;
      newChapterId: string;
      offset: number;
      newTitle: string;
      before: ChapterStructure;
      after: ChapterStructure;
    }
  /** 拆一个节拍。同上，两侧是 `BeatStructure`。 */
  | {
      kind: "beatSplit";
      beatId: string;
      newBeatId: string;
      offset: number;
      newTitle: string;
      before: BeatStructure;
      after: BeatStructure;
    }
  /**
   * 合并几章（提议卡 S8）。意图两格抄 payload（后端绑定：`chapterIds` 有序全等、`keepChapterId` 相等）；`before` /
   * `after` 原样抄合并回包。撤回拿本地现状和 `after` 逐字比，外加「被并掉的章本地都不存在」。
   */
  | {
      kind: "chapterMerge";
      chapterIds: string[];
      keepChapterId: string;
      before: ChapterStructure;
      after: ChapterStructure;
    }
  /** 合并几个节拍。同上，两侧是 `BeatStructure`。 */
  | {
      kind: "beatMerge";
      beatIds: string[];
      keepBeatId: string;
      before: BeatStructure;
      after: BeatStructure;
    }
  /*
   * 提议卡 fe-newkinds 的十类（be 接口说明 §2 那张表）。键集合**逐字照后端 `APPLICATION_FIELDS`**，核它的是
   * `contracts/change-applications.json`。
   *
   * 改纲两类：`before` / `after` 各是一整段字（后端 `_is_str`）。`before` 是按下采纳那一刻的纲，`after` 是 payload 那一份。
   */
  | { kind: "chapterOutline"; chapterId: string; before: string; after: string }
  | { kind: "volumeOutline"; volumeId: string; before: string; after: string }
  /** 新添一条线：没有 `before`（同 `chapterAdd`）。`afterId` 是 target 里那一格，后端拿它和 `target.after_id` 比。 */
  | { kind: "storyLineAdd"; lineId: string; afterId: string | null; title: string; color: string }
  /** 改名两类：两侧各**恰好**一个 `title`（后端 `_exact_keys`），同 `chapterRename`。 */
  | { kind: "storyLineRename"; lineId: string; before: { title: string }; after: { title: string } }
  /** 挪动两类：两侧各**恰好** `{siblings}`，全书那一组完整的顺序、不重复、含它自己（后端 `_beat_siblings`）。 */
  | { kind: "storyLineMove"; lineId: string; before: { siblings: string[] }; after: { siblings: string[] } }
  /**
   * 删一条线：删之前它的名字、颜色和它排第几（`position` ≥ 0 的整数），撤回照这几格重建。C2 B 步起还记作用描述和节点模板（撤回照原样
   * 建回来连这两样）；**之前记的老形状没有这两格**（合同 `legacyFields`），照旧认、照旧能撤，建回来没有描述和模板。
   */
  | {
      kind: "storyLineRemove";
      lineId: string;
      title: string;
      color: string;
      position: number;
      description?: string;
      fields?: FieldDef[];
    }
  /**
   * 改故事线的设置（`story_line.settings`，C2 B 步）。`before` / `after` 同一组键（`description` / `fields` 里那一样）：`after` 逐字是
   * payload，`before` 是按下采纳那一刻线上的那一样。`droppedValues` 是换模板时被清掉 / 被改掉的那几格原来的值
   * `{节点 id: {字段 id: 原来的值}}`（删掉的字段那一格、删掉的选项那一格），只改描述时是 `{}`——撤回时那几格还是采纳留下的样子就写回去：
   * 改模板不悄悄丢值。
   */
  | {
      kind: "storyLineSettings";
      lineId: string;
      before: LineSettings;
      after: LineSettings;
      droppedValues: Record<string, Record<string, FieldValue>>;
    }
  | { kind: "volumeAdd"; volumeId: string; afterId: string | null; title: string; outline: string }
  | { kind: "volumeRename"; volumeId: string; before: { title: string }; after: { title: string } }
  | { kind: "volumeMove"; volumeId: string; before: { siblings: string[] }; after: { siblings: string[] } }
  | { kind: "volumeRemove"; volumeId: string; title: string; outline: string; position: number }
  /*
   * 设定卡的分类那五类（D，作者 10-14；合同 `contracts/change-applications.json`）。键集合逐字照后端 `APPLICATION_FIELDS`。
   *
   * 新建：没有 `before`（同 `storyLineAdd`）。`categoryId` 是提议里铸好的那一个，`cardKind` / `afterId` 是 target 那两格，后端拿它们和提议比。
   */
  | { kind: "cardCategoryAdd"; categoryId: string; cardKind: CardKind; afterId: string | null; name: string }
  /** 改名：两侧各**恰好**一个 `name`（同 `storyLineRename` 的 `title`）。 */
  | { kind: "cardCategoryRename"; categoryId: string; before: { name: string }; after: { name: string } }
  /** 挪：两侧各**恰好** `{siblings}`，这一类分类完整的先后、不重复、含它自己（同 `storyLineMove`，后端 `_beat_siblings`）。 */
  | { kind: "cardCategoryMove"; categoryId: string; before: { siblings: string[] }; after: { siblings: string[] } }
  /** 删：删之前它是哪一类、叫什么、上面写着什么、排第几（`position` ≥ 0 的整数），撤回照这几格原 id 建回来（同 `storyLineRemove`）。 */
  | {
      kind: "cardCategoryRemove";
      categoryId: string;
      cardKind: CardKind;
      name: string;
      description: string;
      template: string;
      fields: FieldDef[];
      position: number;
    }
  /**
   * 改设置：`before` / `after` 同一组键（描述 / 正文模板 / 字段表里那一样），`after` 逐字是 payload，`before` 是按下采纳那一刻分类上的那一样。
   * `droppedValues` 是换字段表时被清掉 / 被改掉的那几格**原来的值**，一格一项（卡、哪一刻、哪个字段，见 `CardValueDrop`）；没清掉什么是 `[]`
   * ——撤回时那几格还是采纳留下的样子就写回去：改字段表不悄悄丢值（同 `storyLineSettings`）。
   */
  | {
      kind: "cardCategorySettings";
      categoryId: string;
      before: CategorySettings;
      after: CategorySettings;
      droppedValues: CardValueDrop[];
    };

/**
 * 换分类的字段表时清掉 / 改掉的一格（`cardCategorySettings.droppedValues` 的一项，合同照这个形状）：哪一张卡（种类 + id）、哪一刻（`timePointId`，
 * `null` = 最初那一份）、哪个字段、**原来的整份值**。删掉的字段：它在每张卡、每一刻上的非空值都算；删掉的选项：单选值就是它、或者多选值里有它
 * 的那几格（多选记原来那一整份，撤回照原样写回）。
 */
export type CardValueDrop = {
  cardKind: CardKind;
  cardId: string;
  fieldId: string;
  timePointId: string | null;
  value: FieldValue;
};

/** 挪章记录两侧那一格：哪一卷（`null` = 卷外那一组）+ 那一组完整的顺序。 */
type ChapterGroup = { volumeId: string | null; siblings: string[] };

/**
 * 挪节点的采纳记录（作者 10-07 起的形状，spec「采纳记录」）：`before` 是按下采纳那一刻它在哪，`after` 是挪到了哪——各是一个位置
 * （`PlanSpot`：线、上级、前一个兄弟），跨层、跨线都说得清。撤回：它还在 `after` 那里、`before` 那个位置还落得下，就挪回去。
 */
export type PlanNodeMoveRecord = { kind: "planNodeMove"; planNodeId: string; before: PlanSpot; after: PlanSpot };

/** `PlanSpot` 那三个键，全文件一处说了算。 */
const PLAN_SPOT_KEYS = ["lineId", "parentId", "afterId"] as const;

/** 一格恰好是 `PlanSpot`：三个键都在、`lineId` 是字、另两格是字或 `null`。 */
function isPlanSpot(value: unknown): value is PlanSpot {
  return (
    isRecord(value) &&
    isExact(value, PLAN_SPOT_KEYS, () => true) &&
    isString(value.lineId) &&
    isStringOrNull(value.parentId) &&
    isStringOrNull(value.afterId)
  );
}

/** 一条挪节点记录是不是新形状（spec：看 `before` 里有没有 `lineId`）。老形状走它原来那一套。 */
export function isPlanSpotMove(application: Application & { kind: "planNodeMove" }): application is PlanNodeMoveRecord {
  return "lineId" in application.before;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isStringOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === "string");
const isCardKind = (value: unknown): value is CardKind => value === "concept" || value === "relation";

/** 一个只许出现这几个键、每个值都过 `ok` 的补丁。键可以缺，不能多。 */
function isPatch(value: unknown, keys: readonly string[], ok: (one: unknown) => boolean): boolean {
  return isRecord(value) && Object.entries(value).every(([key, one]) => keys.includes(key) && ok(one));
}

/**
 * 一格**恰好**只有这几个键、每个值都过 `ok` 的记录。**和 `isPatch` 差一个「缺」字**：
 * 那一个允许键缺（补丁的语义是「没给的键不写」），这一个不允许。
 *
 * 稿子那一族的 `before` / `after` 走这一个：后端 `_validate_application` 用的是
 * `_exact_keys`，少一个键和多一个键一样是 422。拿 `isPatch` 去收，前端会把一份后端根本
 * 存不下的记录读成好的，采纳那一步才在服务端炸。
 */
function isExact(value: unknown, keys: readonly string[], ok: (one: unknown) => boolean): boolean {
  return (
    isRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => key in value && ok(value[key]))
  );
}

/** `beatRange` 记录两侧那一格的键，恰好这两个。 */
const RANGE_KEYS = ["rangeStart", "rangeEnd"] as const;

/**
 * 挪动那两类记录里的一组顺序：字符串、**不重复**、**含 `id`**——后端 `_volume_siblings` /
 * `_beat_siblings` 查的就是这三件。少查「含它」，一份把它丢了的记录会被读成好的，撤回时拿
 * `previousOf` 去找它前面那一个，找到的是「排在最前」。
 */
function isSiblingList(value: unknown, id: string): boolean {
  return isStringList(value) && new Set(value).size === value.length && value.includes(id);
}

/** 拆分记录里的 `offset`：≥ 1 的整数（后端 `_is_int(offset) and offset >= 1`）。 */
const isSplitOffset = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

/**
 * 把条目上带回来的采纳记录读成 `Application`。形状不对、`kind` 不认识、没有记录（这一版之前采纳的旧条目）都是 `null`
 * ——`assessUndo` 据此判「已经修改，无法撤回」（作者选，推翻 D51），不猜。
 */
export function parseApplication(value: unknown): Application | null {
  if (!isRecord(value)) return null;
  const v = value;
  switch (v.kind) {
    case "chapter":
      return isString(v.chapterId) &&
        isString(v.before) &&
        isString(v.after) &&
        isString(v.contextBefore) &&
        isString(v.contextAfter)
        ? (v as Application)
        : null;
    case "node":
      return isString(v.nodeId) && isString(v.before) && isString(v.after) ? (v as Application) : null;
    case "card":
      return isCardKind(v.cardKind) &&
        isString(v.cardId) &&
        isStringOrNull(v.at) &&
        typeof v.hadOwnVersion === "boolean" &&
        isStringOrNull(v.before) &&
        isString(v.after)
        ? (v as Application)
        : null;
    case "timePointEdit":
      return isString(v.timeNodeId) &&
        isPatch(v.before, ["title", "description"], isString) &&
        isPatch(v.after, ["title", "description"], isString)
        ? (v as Application)
        : null;
    case "cardExistence":
      return isCardKind(v.cardKind) &&
        isString(v.cardId) &&
        isPatch(v.before, ["existsFrom", "existsUntil"], isStringOrNull) &&
        isPatch(v.after, ["existsFrom", "existsUntil"], isStringOrNull)
        ? (v as Application)
        : null;
    case "timePointAdd":
      return isString(v.timeNodeId) &&
        isStringOrNull(v.parentId) &&
        isStringOrNull(v.afterId) &&
        isString(v.title) &&
        isString(v.description)
        ? (v as Application)
        : null;
    case "planNodeAdd":
      return isString(v.planNodeId) &&
        isString(v.lineId) &&
        isStringOrNull(v.parentId) &&
        isStringOrNull(v.afterId) &&
        isString(v.title) &&
        isString(v.body)
        ? (v as Application)
        : null;
    case "relationAdd":
      // `value` 可缺：迁移之前记下的老记录没有这一格（见 `Application.relationAdd`）；在就得是字。
      return isString(v.relationId) &&
        isString(v.aId) &&
        isString(v.bId) &&
        isString(v.type) &&
        (v.value === undefined || isString(v.value)) &&
        typeof v.directed === "boolean" &&
        isString(v.description)
        ? (v as Application)
        : null;
    case "timePointMove":
      return isString(v.timeNodeId) &&
        isRecord(v.before) &&
        isStringOrNull(v.before.parentId) &&
        isStringList(v.before.siblings) &&
        isRecord(v.after) &&
        isStringOrNull(v.after.parentId) &&
        isStringList(v.after.siblings) &&
        (v.swapped === undefined || isSwappedList(v.swapped))
        ? (v as Application)
        : null;
    case "planNodeMove":
      // 新形状（作者 10-07）：`before` 里有 `lineId` 就是它——恰好四个键，两侧各恰好是一个位置（spec「采纳记录」）。
      if (isRecord(v.before) && "lineId" in v.before) {
        return isString(v.planNodeId) && isPlanSpot(v.before) && isPlanSpot(v.after) && Object.keys(v).length === 4
          ? (v as Application)
          : null;
      }
      // 老形状照旧认得（顶层 `parentId`、两侧兄弟次序）。
      return isString(v.planNodeId) &&
        isStringOrNull(v.parentId) &&
        isRecord(v.before) &&
        isStringList(v.before.siblings) &&
        isRecord(v.after) &&
        isStringList(v.after.siblings)
        ? (v as Application)
        : null;
    case "planNodeFields": {
      // 同 `cardFields`：两侧同一组键、不空、⊆ 三格。字段值那一格（C2 B 步）两侧同一组字段 id（后端 `set(before.values) == set(after.values)`）。
      const before = planNodeFieldsSide(v.before);
      const after = planNodeFieldsSide(v.after);
      return isString(v.planNodeId) &&
        before !== null &&
        after !== null &&
        sameList(Object.keys(before).sort(), Object.keys(after).sort()) &&
        sameList(Object.keys(before.values ?? {}).sort(), Object.keys(after.values ?? {}).sort())
        ? (v as Application)
        : null;
    }
    case "timePointRemove":
    case "planNodeRemove":
    case "relationRemove":
    case "conceptRemove":
    case "chapterRemove":
    case "beatRemove":
    case "planNodeRefRemove":
      return isString(v.targetId) && isString(v.tombstoneId) ? (v as Application) : null;
    case "planNodeRefAdd":
      return isString(v.nodeId) && isString(v.refId) && isRefCells(v) && Object.keys(v).length === REF_CELL_KEYS.length + 3
        ? (v as Application)
        : null;
    case "planNodeRefUpdate":
      // 两侧各**恰好**五格（后端 `_exact_keys`），同 `chapterRename` 用 `isExact` 的理由。
      return isString(v.nodeId) &&
        isString(v.refId) &&
        isExact(v.before, REF_CELL_KEYS, () => true) &&
        isRefCells(v.before) &&
        isExact(v.after, REF_CELL_KEYS, () => true) &&
        isRefCells(v.after)
        ? (v as Application)
        : null;
    case "chapterRename":
      // `before` / `after` 各**恰好**一个 `title`——见 `isExact` 头上那段。
      return isString(v.chapterId) &&
        isExact(v.before, ["title"], isString) &&
        isExact(v.after, ["title"], isString)
        ? (v as Application)
        : null;
    case "materialEdit":
      // 这一支走 `isPatch` 而不是 `isExact`：后端要的是**键 ⊆ `{body, useWhen}`**，
      // 只改一格是常态。收严了，一份后端存得下的记录在这一端读成 `null`，卡上就成了
      // 「已经修改，无法撤回」——撤回那颗按钮凭空消失，而作品一个字没变。
      return isString(v.materialId) &&
        isPatch(v.before, MATERIAL_EDIT_KEYS, isString) &&
        isPatch(v.after, MATERIAL_EDIT_KEYS, isString)
        ? (v as Application)
        : null;
    case "cardFields": {
      /*
        同后端 `_validate_application`：两侧同一组键、不空、⊆ `CARD_FIELDS_KEYS`、每一格是那一格的形状（别名是字的数组、方向是真假、别的是字），
        概念卡没有值 / 两端 / 方向、关系卡没有名字，两端要么都在要么都不在（`cardFieldsFit`）。~~⊆ 三格、都是字，概念卡没有 `value`~~：E 单。
      */
      const before = cardFieldsSide(v.before);
      const after = cardFieldsSide(v.after);
      return isCardKind(v.cardKind) &&
        isString(v.cardId) &&
        before !== null &&
        after !== null &&
        sameList(Object.keys(before).sort(), Object.keys(after).sort()) &&
        cardFieldsFit(before, v.cardKind)
        ? (v as Application)
        : null;
    }
    case "cardFieldValues": {
      // 同后端 `_validate_application`：三格同一组键、`after` 不空、`hadOwnValues` 都是真假、两侧都是一格字段值的形状。
      const after = fieldValuesSide(v.after);
      const before = isRecord(v.before) && Object.values(v.before).every(isFieldValue) ? v.before : null;
      const had = isRecord(v.hadOwnValues) && Object.values(v.hadOwnValues).every((one) => typeof one === "boolean") ? v.hadOwnValues : null;
      const keys = after === null ? null : Object.keys(after).sort();
      return isCardKind(v.cardKind) &&
        isString(v.cardId) &&
        isStringOrNull(v.at) &&
        keys !== null &&
        before !== null &&
        had !== null &&
        sameList(Object.keys(before).sort(), keys) &&
        sameList(Object.keys(had).sort(), keys)
        ? (v as Application)
        : null;
    }
    case "writingRuleAdd":
      // 空正文后端存不下（`_validate_application` 对这一类单查 `text.strip()`），
      // 这一端同一道判据。
      // 适用范围（第 14 版起记）：带了就得是库里存的那种样子；老记录没有这一格（合同 `legacyFields`），照旧认。
      return isString(v.ruleId) && isString(v.text) && v.text.trim() !== "" && (v.scope === undefined || isScopeList(v.scope))
        ? (v as Application)
        : null;
    case "writingRuleEdit": {
      const before = writingRuleEditSide(v, "before");
      const after = writingRuleEditSide(v, "after");
      return isString(v.ruleId) && isString(v.updatedAt) && before !== null && after !== null && Object.keys(before)[0] === Object.keys(after)[0]
        ? (v as Application)
        : null;
    }
    case "writingRuleRemove":
      return isString(v.ruleId) &&
        isString(v.text) &&
        v.text.trim() !== "" &&
        typeof v.enabled === "boolean" &&
        isString(v.createdAt) &&
        isString(v.updatedAt) &&
        isStringOrNull(v.sourceChangeItemId) &&
        (v.scope === undefined || isScopeList(v.scope))
        ? (v as Application)
        : null;
    case "workTitle":
      return isString(v.before) && isString(v.after) && v.after.trim() !== "" ? (v as Application) : null;
    case "chapterAdd":
      // `volumeId` / `afterId` **可空**（卷外那一组 / 排在这一组的最前），其余四格是字符串。
      // 空标题后端存不下（`_validate_application` 对这一类单查 `title.strip()`），
      // 这一端同一道判据——同 `writingRuleAdd` 那一支。
      return isString(v.chapterId) &&
        isStringOrNull(v.volumeId) &&
        isStringOrNull(v.afterId) &&
        isString(v.title) &&
        v.title.trim() !== "" &&
        isString(v.text) &&
        isString(v.outline)
        ? (v as Application)
        : null;
    // 笔记那 8 类（G 单）：键集合恰好是后端那张表（`isExact` / 顶层逐格），空正文、空名字后端存不下，这一端同一道判据。
    case "noteAdd":
      return isExact(v, ["kind", "noteId", "folderId", "body"], () => true) &&
        isString(v.noteId) &&
        isStringOrNull(v.folderId) &&
        isString(v.body) &&
        v.body.trim() !== ""
        ? (v as Application)
        : null;
    case "noteEdit":
      return isString(v.noteId) &&
        isExact(v.before, ["body"], isString) &&
        isExact(v.after, ["body"], isString) &&
        isString(v.updatedAt) &&
        v.updatedAt !== ""
        ? (v as Application)
        : null;
    case "noteMove":
      return isString(v.noteId) && isExact(v.before, ["folderId"], isStringOrNull) && isExact(v.after, ["folderId"], isStringOrNull)
        ? (v as Application)
        : null;
    case "noteRemove":
      return isString(v.noteId) && isString(v.body) && isStringOrNull(v.folderId) && isString(v.createdAt) && isString(v.updatedAt)
        ? (v as Application)
        : null;
    case "noteFolderAdd":
      return isString(v.folderId) && isString(v.title) && v.title.trim() !== "" && isStringOrNull(v.parentId)
        ? (v as Application)
        : null;
    case "noteFolderRename":
      return isString(v.folderId) && isExact(v.before, ["title"], isString) && isExact(v.after, ["title"], isString)
        ? (v as Application)
        : null;
    case "noteFolderMove":
      return isString(v.folderId) && isExact(v.before, ["parentId"], isStringOrNull) && isExact(v.after, ["parentId"], isStringOrNull)
        ? (v as Application)
        : null;
    case "noteFolderRemove":
      return isString(v.folderId) && isString(v.title) && isStringOrNull(v.parentId) ? (v as Application) : null;
    case "materialAdd":
      return isString(v.materialId) &&
        isStringOrNull(v.afterId) &&
        isString(v.title) &&
        v.title.trim() !== "" &&
        isString(v.body) &&
        isString(v.useWhen)
        ? (v as Application)
        : null;
    case "cardAdd":
      /*
        `cardKind` **只认 `"concept"`**，不是 `isCardKind`：`propose_card` 建的只有概念卡，
        后端 `_validate_application` 对这一类单查的也正是 `application["cardKind"] != "concept"`
        ——这一端放宽到两种，一条 `relation` 的记录在这里读得进来、发到服务端当场 422。
        空标题、空分类同 `chapterAdd` 那一支（后端各单查一道 `strip()`）；
        `existsFrom` / `existsUntil` / `afterId` 三格可空。
      */
      return v.cardKind === "concept" &&
        isString(v.cardId) &&
        isString(v.title) &&
        v.title.trim() !== "" &&
        // 分类可以空着（作者 10-06）；只有空白照旧不认。~~`v.cardType.trim() !== ""`~~。
        isString(v.cardType) &&
        (v.cardType === "" || v.cardType.trim() !== "") &&
        isString(v.description) &&
        isStringOrNull(v.existsFrom) &&
        isStringOrNull(v.existsUntil) &&
        isStringOrNull(v.afterId)
        ? (v as Application)
        : null;
    case "beatAdd":
      // 范围两格走 `rangeCells`：同为 `null`，或同为整数且 `start < end`——后端那一类收的
      // 就是这两种。空标题同 `chapterAdd` 那一支。
      return isString(v.beatId) &&
        isString(v.chapterId) &&
        isStringOrNull(v.afterId) &&
        isString(v.title) &&
        v.title.trim() !== "" &&
        rangeCells(v) !== null &&
        isString(v.color) &&
        typeof v.tailFollowing === "boolean"
        ? (v as Application)
        : null;
    case "beatRange":
      // 两侧各**恰好**两个键（`isExact`），而且那两格合起来是一段合法的范围（`rangeCells`）。
      // 只过前一道的话，`{rangeStart: 5, rangeEnd: null}` 会被读成好的。
      return isString(v.beatId) &&
        isExact(v.before, RANGE_KEYS, (one) => one === null || typeof one === "number") &&
        isExact(v.after, RANGE_KEYS, (one) => one === null || typeof one === "number") &&
        rangeCells(v.before as Record<string, unknown>) !== null &&
        rangeCells(v.after as Record<string, unknown>) !== null
        ? (v as Application)
        : null;
    case "chapterMove": {
      // 两侧各**恰好** `{volumeId, siblings}`（`isExact` 先把键卡死，值再逐格查）。
      const chapterId = v.chapterId;
      const group = (side: unknown): boolean =>
        isString(chapterId) &&
        isExact(side, ["volumeId", "siblings"], () => true) &&
        isStringOrNull((side as Record<string, unknown>).volumeId) &&
        isSiblingList((side as Record<string, unknown>).siblings, chapterId);
      return group(v.before) && group(v.after) ? (v as Application) : null;
    }
    case "beatMove": {
      const beatId = v.beatId;
      const order = (side: unknown): boolean =>
        isString(beatId) &&
        isExact(side, ["siblings"], () => true) &&
        isSiblingList((side as Record<string, unknown>).siblings, beatId);
      return isString(v.chapterId) && order(v.before) && order(v.after) ? (v as Application) : null;
    }
    case "chapterSplit": {
      // 照后端 `_validate_application` 那一支：`offset` 是 ≥ 1 的整数，两侧逐键是 `ChapterStructure`，参与的章
      // before 恰好 `[chapterId]`、after 恰好 `[chapterId, newChapterId]`。
      const { chapterId, newChapterId } = v;
      return isString(chapterId) &&
        isString(newChapterId) &&
        isString(v.newTitle) &&
        isSplitOffset(v.offset) &&
        isChapterStructure(v.before) &&
        isChapterStructure(v.after) &&
        sameList(ids(v.before.chapters), [chapterId]) &&
        sameList(ids(v.after.chapters), [chapterId, newChapterId])
        ? (v as Application)
        : null;
    }
    case "beatSplit": {
      // 同上一支：两侧是 `BeatStructure`；被拆的那一个两侧都在，新的那一个只在 after 里。
      const { beatId, newBeatId } = v;
      return isString(beatId) &&
        isString(newBeatId) &&
        isString(v.newTitle) &&
        isSplitOffset(v.offset) &&
        isBeatStructure(v.before) &&
        isBeatStructure(v.after) &&
        ids(v.before.beats).includes(beatId) &&
        !ids(v.before.beats).includes(newBeatId) &&
        ids(v.after.beats).includes(beatId) &&
        ids(v.after.beats).includes(newBeatId)
        ? (v as Application)
        : null;
    }
    case "chapterMerge": {
      // 照后端 `_validate_application` 那一支：`chapterIds` ≥ 2 个、不重复，留下的那一章在里面；两侧逐键是
      // `ChapterStructure`，参与的章 before 恰好 == `chapterIds`（有序）、after 恰好 `[keepChapterId]`。
      const { chapterIds, keepChapterId } = v;
      return isStringList(chapterIds) &&
        isMergeIds(chapterIds, keepChapterId) &&
        isChapterStructure(v.before) &&
        isChapterStructure(v.after) &&
        sameList(ids(v.before.chapters), chapterIds) &&
        sameList(ids(v.after.chapters), [keepChapterId])
        ? (v as Application)
        : null;
    }
    case "beatMerge": {
      // 同上一支：两侧是 `BeatStructure`；参与的节拍 before 里都在，after 里只剩留下的那一个。
      const { beatIds, keepBeatId, before, after } = v;
      if (!isStringList(beatIds) || !isMergeIds(beatIds, keepBeatId)) return null;
      if (!isBeatStructure(before) || !isBeatStructure(after)) return null;
      const beforeIds = ids(before.beats);
      const afterIds = ids(after.beats);
      return beatIds.every((id) => beforeIds.includes(id)) &&
        afterIds.includes(keepBeatId) &&
        beatIds.every((id) => id === keepBeatId || !afterIds.includes(id))
        ? (v as Application)
        : null;
    }
    // 提议卡 fe-newkinds 的十类。判据逐条照后端 `_validate_application` 那几支。
    case "chapterOutline":
      return isString(v.chapterId) && isString(v.before) && isString(v.after) ? (v as Application) : null;
    case "volumeOutline":
      return isString(v.volumeId) && isString(v.before) && isString(v.after) ? (v as Application) : null;
    case "storyLineAdd":
      // 颜色是 `#rrggbb`（后端 `re.fullmatch`），名字去空白后不空。
      return isString(v.lineId) &&
        isStringOrNull(v.afterId) &&
        isString(v.title) &&
        v.title.trim() !== "" &&
        isString(v.color) &&
        /^#[0-9a-fA-F]{6}$/.test(v.color)
        ? (v as Application)
        : null;
    case "storyLineRename":
    case "volumeRename": {
      const owner = v.kind === "storyLineRename" ? v.lineId : v.volumeId;
      return isString(owner) &&
        isExact(v.before, ["title"], isString) &&
        isExact(v.after, ["title"], isString) &&
        (v.after as { title: string }).title.trim() !== ""
        ? (v as Application)
        : null;
    }
    case "storyLineMove":
    case "volumeMove":
    case "materialMove": {
      const owner = v.kind === "storyLineMove" ? v.lineId : v.kind === "volumeMove" ? v.volumeId : v.materialId;
      const order = (side: unknown): boolean =>
        isString(owner) &&
        isExact(side, ["siblings"], () => true) &&
        isSiblingList((side as Record<string, unknown>).siblings, owner);
      return order(v.before) && order(v.after) ? (v as Application) : null;
    }
    case "timeFolderAdd":
      return isString(v.folderId) && isStringOrNull(v.parentId) && isStringOrNull(v.afterId) && isString(v.title) && v.title.trim() !== "" && isString(v.description)
        ? (v as Application)
        : null;
    case "timeFolderDissolve":
      return isString(v.folderId) &&
        isString(v.title) &&
        isString(v.description) &&
        isStringOrNull(v.parentId) &&
        isSlot(v.position) &&
        isStringList(v.childIds) &&
        new Set(v.childIds).size === v.childIds.length
        ? (v as Application)
        : null;
    case "beatFields": {
      const before = beatFieldsSide(v, "before");
      const after = beatFieldsSide(v, "after");
      return isString(v.beatId) && before !== null && after !== null && Object.keys(before)[0] === Object.keys(after)[0]
        ? (v as Application)
        : null;
    }
    case "materialRemove":
      return isString(v.materialId) && isString(v.title) && isString(v.body) && isString(v.useWhen) && isSlot(v.position)
        ? (v as Application)
        : null;
    case "storyLineRemove": {
      // 老形状（C2 B 步之前记的）两格都没有；新形状两格都在、描述是字、模板合 `templateSide`（后端 `_is_template`）。只有一格的哪一种都不是。
      const legacy = !("description" in v) && !("fields" in v);
      const settled = legacy || (isString(v.description) && templateSide(v.fields) !== null);
      return isString(v.lineId) && isString(v.title) && isString(v.color) && isSlot(v.position) && settled
        ? (v as Application)
        : null;
    }
    case "storyLineSettings": {
      // 同后端 `_validate_application`：两侧同一组键、不空、⊆ 两样；`droppedValues` 是「节点 id → 不空的一组字段值」；只有换模板才会清掉值。
      const before = lineSettingsSide(v.before);
      const after = lineSettingsSide(v.after);
      const dropped = droppedValuesSide(v.droppedValues);
      return isString(v.lineId) &&
        before !== null &&
        after !== null &&
        sameList(Object.keys(before).sort(), Object.keys(after).sort()) &&
        dropped !== null &&
        (after.fields !== undefined || Object.keys(dropped).length === 0)
        ? (v as Application)
        : null;
    }
    case "volumeAdd":
      return isString(v.volumeId) &&
        isStringOrNull(v.afterId) &&
        isString(v.title) &&
        v.title.trim() !== "" &&
        isString(v.outline)
        ? (v as Application)
        : null;
    case "volumeRemove":
      return isString(v.volumeId) && isString(v.title) && isString(v.outline) && isSlot(v.position)
        ? (v as Application)
        : null;
    // 设定卡的分类那五类（D）。判据逐条照后端 `_validate_application` 那几支，同故事线那五类。
    case "cardCategoryAdd":
      return isString(v.categoryId) &&
        v.categoryId !== "" &&
        isCardKind(v.cardKind) &&
        isStringOrNull(v.afterId) &&
        isString(v.name) &&
        v.name.trim() !== ""
        ? (v as Application)
        : null;
    case "cardCategoryRename":
      return isString(v.categoryId) &&
        isExact(v.before, ["name"], isString) &&
        isExact(v.after, ["name"], isString) &&
        (v.after as { name: string }).name.trim() !== ""
        ? (v as Application)
        : null;
    case "cardCategoryMove": {
      const owner = v.categoryId;
      const order = (side: unknown): boolean =>
        isString(owner) &&
        isExact(side, ["siblings"], () => true) &&
        isSiblingList((side as Record<string, unknown>).siblings, owner);
      return order(v.before) && order(v.after) ? (v as Application) : null;
    }
    case "cardCategoryRemove":
      return isString(v.categoryId) &&
        isCardKind(v.cardKind) &&
        isString(v.name) &&
        isString(v.description) &&
        isString(v.template) &&
        templateSide(v.fields) !== null &&
        isSlot(v.position)
        ? (v as Application)
        : null;
    case "cardCategorySettings": {
      // 两侧同一个键、恰好一样（`categorySettingsSide`）；`droppedValues` 每一项成形；只有换字段表才会清掉值。
      const before = categorySettingsSide(v.before);
      const after = categorySettingsSide(v.after);
      const dropped = cardDropsSide(v.droppedValues);
      return isString(v.categoryId) &&
        before !== null &&
        after !== null &&
        sameList(Object.keys(before), Object.keys(after)) &&
        dropped !== null &&
        (after.fields !== undefined || dropped.length === 0)
        ? (v as Application)
        : null;
    }
    default:
      return null;
  }
}

/** 采纳记录的 `droppedValues`（`cardCategorySettings`）：一列「卡、哪一刻、哪个字段、原来的值」，键恰好那五个。不是这个形状回 `null`；`[]` 是合法的。 */
function cardDropsSide(value: unknown): CardValueDrop[] | null {
  if (!Array.isArray(value)) return null;
  const out: CardValueDrop[] = [];
  for (const one of value) {
    if (!isRecord(one) || !isExact(one, ["cardKind", "cardId", "fieldId", "timePointId", "value"], () => true)) return null;
    const { cardKind, cardId, fieldId, timePointId } = one;
    if (!isCardKind(cardKind) || !isString(cardId) || cardId === "" || !isString(fieldId) || fieldId === "") return null;
    if (!isStringOrNull(timePointId) || !isFieldValue(one.value)) return null;
    out.push({ cardKind, cardId, fieldId, timePointId, value: one.value });
  }
  return out;
}

/** 一段对应正文那五格的值：两端的章是字符串，节拍、对应时间是字符串或 `null`（后端 `_text_ref_cells`）。 */
function isRefCells(value: unknown): boolean {
  return (
    isRecord(value) &&
    isString(value.fromChapterId) &&
    isString(value.toChapterId) &&
    isStringOrNull(value.fromBeatId) &&
    isStringOrNull(value.toBeatId) &&
    isStringOrNull(value.timePointId)
  );
}

/** 删线 / 删卷记录里的 `position`：≥ 0 的整数（后端 `_is_int(position) and position >= 0`）。 */
const isSlot = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

/** 合并记录里那两格：≥ 2 个不重复的 id，留下的那一个在里面（后端 `_validate_application` 同这几道）。 */
function isMergeIds(list: unknown, keepId: unknown): keepId is string {
  return (
    isStringList(list) && list.length >= 2 && new Set(list).size === list.length && isString(keepId) && list.includes(keepId)
  );
}

/**
 * 采纳写进作品之后，接线层交回来的东西：新增类实际建出来的 id（提议里没铸、由接线层铸的那一个），拿不到就是 `null`；拆 / 合的回包。
 * ~~删除类后端记下的墓碑 id（带 `?tombstone=1` 的删除落定后才有，D54）~~：那几类搬到了后端，见 `tombstoneId` 那一行。
 */
export type ApplyReceipt = {
  createdId: string | null;
  // ~~`tombstoneId`：删除类后端记下的墓碑 id~~——七类带墓碑的删除搬到了后端（采纳搬到后端第 1 批），记录在后端拼。
  /**
   * 拆 / 合那几类的回包（`{before, after}`，后端从库里回读的两份结构）。**采纳记录原样抄它**，不自己拼
   * （`design.md §6.1.4`）。可缺：别的类从来没有它。
   */
  structure?: { before: Structure; after: Structure } | null;
  /** 挪时间点那一类当场对调了哪几张卡（接线层那道门交回来的，`ApplyEcho.swapped`）。可缺：别的类、没对调的从来没有它。 */
  swapped?: readonly SwappedCard[] | null;
};

/** 挪时间点时当场对调了在场区间的一张卡（合同 `timeMove.application.card`：恰好 `{kind, id}`，不带名字）。 */
export type SwappedCard = { kind: "concept" | "relation"; id: string };

function isSwappedList(value: unknown): value is SwappedCard[] {
  if (!Array.isArray(value)) return false;
  const keys = value.map((one) =>
    isRecord(one) && Object.keys(one).length === 2 && (one.kind === "concept" || one.kind === "relation") && typeof one.id === "string"
      ? `${one.kind}:${one.id}`
      : null,
  );
  return keys.every((key) => key !== null) && new Set(keys).size === keys.length;
}

/** D42：改正文记「前文 + 新文 + 后文」，前后各最多这么多字。 */
export const UNDO_CONTEXT = 8;

const ids = (rows: readonly { id: string }[]): string[] => rows.map((row) => row.id);

/**
 * 撤回「新建设定卡」时卡上的字段值还是不是建卡那一份（C2）——删卡会连字段值一起删，所以同快照、别名那几样：作者在这张卡上另写过就不撤（D56）。
 *
 * - 某一刻写过字段值：那是按时刻分版的另一份（同快照），一律算另写过。
 * - 最初那一份：逐格等于**提议里的那几格**（`payload.values`；没有这一格的老提议就是一格都没有）。采纳记录里没有字段值（合同 `cardAdd`
 *   的键集合不含它），比的是提议——建卡那一笔发的就是它。空值不存（`insertConcept` 同后端），所以「没有那一行」等于提议里的空值。
 */
function newCardValuesUntouched(card: Concept | Relation, payload: unknown): boolean {
  const proposed = (isRecord(payload) ? fieldValuesSide(payload["values"]) : null) ?? {};
  const history = card.fieldValues ?? {};
  if (Object.values(history).some((rows) => Object.keys(rows).some((at) => at !== INITIAL_VALUE_KEY))) return false;
  const ids = new Set([...Object.keys(history), ...Object.keys(proposed)]);
  return [...ids].every((fieldId) => sameValue(history[fieldId]?.[INITIAL_VALUE_KEY], proposed[fieldId]));
}

/**
 * 撤回「新添计划节点」时节点上的字段值还是不是建节点那一份（C2 B 步，同 `newCardValuesUntouched`，节点的值不随时间）：逐格等于提议里那几格
 * （`payload.values`，老提议没有就是一格都没有）；空值不存，所以「没有那一格」等于提议里的空值。
 */
function newValuesUntouched(values: Readonly<Record<string, FieldValue>>, payload: unknown): boolean {
  const proposed = (isRecord(payload) ? fieldValuesSide(payload["values"]) : null) ?? {};
  const ids = new Set([...Object.keys(values), ...Object.keys(proposed)]);
  return [...ids].every((fieldId) => sameValue(values[fieldId], proposed[fieldId]));
}

function cardIn(work: UndoWork, kind: CardKind, id: string): Concept | Relation | undefined {
  return (kind === "concept" ? work.concepts : work.relations).find((card) => card.id === id);
}

/**
 * 一张卡上 `card.fields` 改得动的那几格现在是什么（采纳记录的 `before`、撤回判定的「现在」，同判定那一层的 `cardFieldsNow`）。卡上的分类叫
 * `type`、记录里叫 `cardType`；那种卡没有的格给空值（`cardFieldsFit` 不让它们进记录）。
 */
function cardFieldsOfCard(card: Concept | Relation): Required<CardFieldsPatch> {
  const relation = "aId" in card ? card : null;
  return {
    cardType: card.type,
    value: relation?.value ?? "",
    description: card.description,
    title: relation === null ? (card as Concept).title : "",
    // 早先写下的夹具里有不带这一格的卡（类型上必有）：缺了当没有别名，不当场抛。
    aliases: [...(card.aliases ?? [])],
    aId: relation?.aId ?? "",
    bId: relation?.bId ?? "",
    directed: relation?.directed ?? false,
  };
}

/**
 * 一格字段在某一刻解析出来的值——**就是 `model.ts` 的 `fieldValueAt`**，这一层不另写「往前找最近一次」。撤回那一层手上没有整份 `Work`，
 * 而那一算只看时间轴那一张（先后、卡那一刻在不在场：`timeOrder` / `standingAt` 都只读 `timeNodes`），所以只递这一张进去。
 */
function fieldAtMoment(
  timeNodes: readonly TimeNode[],
  card: Concept | Relation,
  fieldId: string,
  at: string | null,
): ReturnType<typeof fieldValueAt> {
  return fieldValueAt({ timeNodes } as Pick<Work, "timeNodes"> as Work, card, fieldId, at);
}

function pick<T extends object>(source: T, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  keys.forEach((key) => {
    out[key] = (source as Record<string, unknown>)[key];
  });
  return out;
}

/**
 * 采纳这一条的记录（§4.4.2），在**写入落定、记 `adopted` 的那一刻**算：`before` 是按下采纳时的作品，`after` 是写完之后的
 * 作品（挪动那两类要写完之后那一组兄弟的先后）。
 *
 * 记不下来就回 `null`：目标在按下采纳时就不在了、新增类拿不到建出来的 id（~~、删除类没拿到墓碑 id~~：搬到了后端）。那一条照样记
 * `adopted`，只是没有记录——撤回时和旧条目一样写「已经修改，无法撤回」，不编一份记录出来。
 */
export function applicationOf(
  apply: ChangeApply,
  before: UndoWork,
  after: UndoWork,
  receipt: ApplyReceipt,
): Application | null {
  switch (apply.to) {
    case "chapter": {
      const was = before.chapterTexts[apply.chapterId];
      if (was === undefined) return null;
      const now = apply.text;
      let head = 0;
      while (head < was.length && head < now.length && was[head] === now[head]) head += 1;
      let tail = 0;
      while (
        tail < was.length - head &&
        tail < now.length - head &&
        was[was.length - 1 - tail] === now[now.length - 1 - tail]
      ) {
        tail += 1;
      }
      return {
        kind: "chapter",
        chapterId: apply.chapterId,
        before: was.slice(head, was.length - tail),
        after: now.slice(head, now.length - tail),
        contextBefore: now.slice(Math.max(0, head - UNDO_CONTEXT), head),
        contextAfter: now.slice(now.length - tail, now.length - tail + UNDO_CONTEXT),
      };
    }
    case "node": {
      const node = before.nodes.find((one) => one.id === apply.nodeId);
      return node === undefined ? null : { kind: "node", nodeId: apply.nodeId, before: node.body, after: apply.body };
    }
    case "card": {
      const card = cardIn(before, apply.cardKind, apply.id);
      if (card === undefined) return null;
      const own = apply.at === null ? card.description : card.snapshots[apply.at];
      return {
        kind: "card",
        cardKind: apply.cardKind,
        cardId: apply.id,
        at: apply.at,
        // 初始那一份永远在；某一刻的那一份，这一刻原来有没有自己的版本（D44：原来没有，撤回就删掉那份快照）。
        hadOwnVersion: own !== undefined,
        before: own ?? null,
        after: apply.description,
      };
    }
    case "timePointEdit": {
      const node = before.timeNodes.find((one) => one.id === apply.id);
      if (node === undefined) return null;
      const keys = Object.keys(apply.patch);
      return {
        kind: "timePointEdit",
        timeNodeId: apply.id,
        before: pick(node, keys) as TimeEditFields,
        after: { ...apply.patch },
      };
    }
    case "cardExistence": {
      const card = cardIn(before, apply.cardKind, apply.id);
      if (card === undefined) return null;
      const keys = Object.keys(apply.patch);
      return {
        kind: "cardExistence",
        cardKind: apply.cardKind,
        cardId: apply.id,
        before: pick(card, keys) as ExistenceFields,
        after: { ...apply.patch },
      };
    }
    case "timePointAdd": {
      const id = receipt.createdId ?? apply.id;
      if (id === null) return null;
      return {
        kind: "timePointAdd",
        timeNodeId: id,
        parentId: apply.parentId,
        afterId: apply.afterId,
        title: apply.title,
        description: apply.description,
      };
    }
    case "planNodeAdd":
      return {
        kind: "planNodeAdd",
        planNodeId: receipt.createdId ?? apply.id,
        lineId: apply.lineId,
        parentId: apply.parentId,
        afterId: apply.afterId,
        title: apply.title,
        body: apply.body,
      };
    case "relationAdd":
      return {
        kind: "relationAdd",
        relationId: receipt.createdId ?? apply.id,
        aId: apply.aId,
        bId: apply.bId,
        type: apply.type,
        // 总带（后端 `APPLICATION_FIELDS` 要这一格，空也带），撤回时跟着比。
        value: apply.value,
        directed: apply.directed,
        description: apply.description,
      };
    case "timePointMove": {
      const node = before.timeNodes.find((one) => one.id === apply.id);
      if (node === undefined) return null;
      // 当场对调了的才带 `swapped`（合同：没对调的可以不带）：老形状那几条测试、没碰到颠倒的那几次挪，记录一个键都不多。
      const swapped = receipt.swapped ?? [];
      return {
        kind: "timePointMove",
        timeNodeId: apply.id,
        before: { parentId: node.parentId, siblings: ids(timeSiblings(before.timeNodes, node.parentId)) },
        after: { parentId: apply.parentId, siblings: ids(timeSiblings(after.timeNodes, apply.parentId)) },
        ...(swapped.length === 0 ? {} : { swapped: swapped.map((card) => ({ kind: card.kind, id: card.id })) }),
      };
    }
    case "planNodeMove": {
      /*
        新形状（作者 10-07，spec「采纳记录」）：两侧各一个位置。老提议采纳下去也记这一种——它说的「同一层里换先后」在新形状里就是线、
        上级不变的那一种，撤回照新的规矩判。~~`{parentId, before: {siblings}, after: {siblings}}`~~ 只剩读老记录那一头。

        `before` 是按下采纳那一刻它在哪（前一个兄弟的换算只有 `model.ts` 那一份）；`after` 是这一笔写的落点（`apply` 那三格，新形状
        就是 payload 那三格）。
      */
      const node = before.nodes.find((one) => one.id === apply.id);
      if (node === undefined) return null;
      return {
        kind: "planNodeMove",
        planNodeId: apply.id,
        before: { lineId: node.lineId, parentId: node.parentId, afterId: planAfterIdOf(before.nodes, node.id) },
        after: { lineId: apply.lineId, parentId: apply.parentId, afterId: apply.afterId },
      };
    }
    case "planNodeFields": {
      // 同 `cardFields`：`before` 只取这一笔真的要写的那几格，值从按下采纳那一刻的作品上取。
      const node = before.nodes.find((one) => one.id === apply.id);
      if (node === undefined) return null;
      const { values, ...cells } = apply.patch;
      const now: Required<Omit<PlanNodeFieldsPatch, "values">> = { title: node.title, timePointId: node.timePointId };
      const was = pick(now, Object.keys(cells)) as PlanNodeFieldsPatch;
      if (values !== undefined) {
        /*
          字段值（C2 B 步）：`before` 同一组字段 id，记按下采纳那一刻节点上那一格的值；那一格没填，记那一类的空值（`emptyValue`：任意值
          `""`、单选 `null`、多选 `[]`——撤回写回它就是清掉那一格）。类型照节点所在那条线的模板（判定那一层放行的前提就是那几格都在模板里）。
        */
        const template = before.lines.find((line) => line.id === node.lineId)?.fields ?? [];
        const valuesBefore: Record<string, FieldValue> = {};
        for (const fieldId of Object.keys(values)) {
          const held = (node.fieldValues ?? {})[fieldId];
          const def = template.find((field) => field.id === fieldId);
          valuesBefore[fieldId] = held !== undefined ? held : def === undefined ? null : emptyValue(def.type);
        }
        was.values = valuesBefore;
      }
      return {
        kind: "planNodeFields",
        planNodeId: apply.id,
        before: was,
        // 原样是 payload（后端绑定比 `after == payload`）。
        after: { ...apply.patch },
      };
    }
    case "chapterRename": {
      // 「前」是**按下采纳那一刻**的章名，从 `before` 那份作品上取——**不是 `base.title`**：
      // 那是提议那一刻的名字，中间作者可能又改过。撤回要写回去的是前者。
      const chapter = before.chapters.find((one) => one.id === apply.chapterId);
      if (chapter === undefined) return null;
      return {
        kind: "chapterRename",
        chapterId: apply.chapterId,
        before: { title: chapter.title },
        after: { title: apply.title },
      };
    }
    case "materialEdit": {
      // 同 `timePointEdit` / `cardExistence`：`before` 只取**这一笔真的要写的那几个键**，
      // 值从按下采纳那一刻的作品上取。键集合跟着 `after` 走，两侧一样宽——撤回就是把这
      // 几格原样写回去，多记一格等于撤回时顺手改了一格没人动过的东西。
      const card = before.materials.find((one) => one.id === apply.materialId);
      if (card === undefined) return null;
      return {
        kind: "materialEdit",
        materialId: apply.materialId,
        before: pick(card, Object.keys(apply.patch)) as MaterialEditPatch,
        after: { ...apply.patch },
      };
    }
    case "cardFields": {
      // 同 `materialEdit`：`before` 只取这一笔真的要写的那几格，值从按下采纳那一刻的作品上取（`type` 在卡上叫 `type`、记录里叫 `cardType`）。
      const card = cardIn(before, apply.cardKind, apply.id);
      if (card === undefined) return null;
      return {
        kind: "cardFields",
        cardKind: apply.cardKind,
        cardId: apply.id,
        before: pickCardFields(cardFieldsOfCard(card), Object.keys(apply.patch) as (keyof CardFieldsPatch)[]),
        // 原样是 payload（后端绑定比 `after == payload`）；别名那一格照收一份新的（`cardFieldsSide` 头上）。
        after: pickCardFields(apply.patch as Required<CardFieldsPatch>, Object.keys(apply.patch) as (keyof CardFieldsPatch)[]),
      };
    }
    case "cardFieldValues": {
      /*
        同 `card` 那一支（D44）：每一格记**按下采纳那一刻**、在 `at` 那一刻有没有自己的一行。有，`before` 记那一行；没有，`before` 记那一刻
        解析出来的值（接着用前面那一份，`fieldValueAt`，同判定那一层同一个算法）——撤回时要撤的是这一笔立的那一行，不是去写这个值，
        记下来是为了卡上「采纳之前是什么」说得出。`after` 原样是 payload（后端绑定比 `after == payload.values`）。
      */
      const card = cardIn(before, apply.cardKind, apply.id);
      if (card === undefined) return null;
      const key = apply.at ?? INITIAL_VALUE_KEY;
      const hadOwnValues: Record<string, boolean> = {};
      const was: Record<string, FieldValue> = {};
      for (const fieldId of Object.keys(apply.values)) {
        const history = card.fieldValues?.[fieldId] ?? {};
        const own = Object.prototype.hasOwnProperty.call(history, key);
        hadOwnValues[fieldId] = own;
        if (own) {
          was[fieldId] = history[key];
          continue;
        }
        const found = fieldAtMoment(before.timeNodes, card, fieldId, apply.at);
        was[fieldId] = found.written ? found.value : null;
      }
      return {
        kind: "cardFieldValues",
        cardKind: apply.cardKind,
        cardId: apply.id,
        at: apply.at,
        hadOwnValues,
        before: was,
        after: { ...apply.values },
      };
    }
    case "writingRuleAdd":
      // **不走 `receipt.createdId`**：id 是后端提议那一刻就铸好的，随 payload 一路传下来
      // （`design.md §10`）。新增那三类要 `createdId` 是因为它们的 id 由接线层现铸，
      // 这一类不是——拿 `createdId` 去兜底，反而会在接线层没交回 id 时悄悄记成 `null`。
      return { kind: "writingRuleAdd", ruleId: apply.ruleId, text: apply.text, scope: [...apply.scope] };
    // 写作守则改一格 / 删、改书名（F 单）：「前」是按下采纳那一刻的（`before`），删的那一条记它删之前的六格。
    case "writingRuleEdit": {
      const rule = before.writingRules.find((one) => one.id === apply.ruleId);
      if (rule === undefined) return null;
      const key = Object.keys(apply.patch)[0] as keyof WritingRuleEditPatch;
      return { kind: "writingRuleEdit", ruleId: rule.id, before: { [key]: rule[key] }, after: { ...apply.patch }, updatedAt: rule.updatedAt };
    }
    case "writingRuleRemove": {
      const rule = before.writingRules.find((one) => one.id === apply.ruleId);
      if (rule === undefined) return null;
      return {
        kind: "writingRuleRemove",
        ruleId: rule.id,
        text: rule.text,
        enabled: rule.enabled,
        createdAt: rule.createdAt,
        updatedAt: rule.updatedAt,
        sourceChangeItemId: rule.sourceChangeItemId,
        scope: [...rule.scope],
      };
    }
    case "workTitle":
      return before.title === undefined ? null : { kind: "workTitle", before: before.title, after: apply.title };
    case "chapterAdd":
      // id 同 `writingRuleAdd`：后端提议那一刻铸好的，**不走 `receipt.createdId`**。
      // 六格原样从 `apply` 抄——它们就是 payload 那六格，后端绑定逐个比的也是这六格。
      return {
        kind: "chapterAdd",
        chapterId: apply.chapterId,
        volumeId: apply.volumeId,
        afterId: apply.afterId,
        title: apply.title,
        text: apply.text,
        outline: apply.outline,
      };
    // 笔记那 8 类（G 单）。新建两类照 `apply` 抄（id 是后端提议那一刻铸的）；别的从按下采纳那一刻的作品上取「前」。
    case "noteAdd":
      return { kind: "noteAdd", noteId: apply.noteId, folderId: apply.folderId, body: apply.body };
    case "noteEdit": {
      const note = before.notes?.find((one) => one.id === apply.noteId);
      if (note === undefined) return null;
      return { kind: "noteEdit", noteId: note.id, before: { body: note.body }, after: { body: apply.body }, updatedAt: note.updatedAt };
    }
    case "noteMove": {
      const note = before.notes?.find((one) => one.id === apply.noteId);
      if (note === undefined) return null;
      return { kind: "noteMove", noteId: note.id, before: { folderId: note.folderId }, after: { folderId: apply.folderId } };
    }
    case "noteRemove": {
      // 两个时间一起记：撤回要原样放回去，列表按最后修改时间排，少了它就跑到最上面去。
      const note = before.notes?.find((one) => one.id === apply.noteId);
      if (note === undefined) return null;
      return {
        kind: "noteRemove",
        noteId: note.id,
        body: note.body,
        folderId: note.folderId,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
      };
    }
    case "noteFolderAdd":
      return { kind: "noteFolderAdd", folderId: apply.folderId, title: apply.title, parentId: apply.parentId };
    case "noteFolderRename": {
      const folder = before.noteFolders?.find((one) => one.id === apply.folderId);
      if (folder === undefined) return null;
      return { kind: "noteFolderRename", folderId: folder.id, before: { title: folder.title }, after: { title: apply.title } };
    }
    case "noteFolderMove": {
      const folder = before.noteFolders?.find((one) => one.id === apply.folderId);
      if (folder === undefined) return null;
      return {
        kind: "noteFolderMove",
        folderId: folder.id,
        before: { parentId: folder.parentId },
        after: { parentId: apply.parentId },
      };
    }
    case "noteFolderRemove": {
      const folder = before.noteFolders?.find((one) => one.id === apply.folderId);
      if (folder === undefined) return null;
      return { kind: "noteFolderRemove", folderId: folder.id, title: folder.title, parentId: folder.parentId };
    }
    case "materialAdd":
      return {
        kind: "materialAdd",
        materialId: apply.materialId,
        afterId: apply.afterId,
        title: apply.title,
        body: apply.body,
        useWhen: apply.useWhen,
      };
    case "cardAdd":
      // id 同 `chapterAdd`：后端提议那一刻铸好的，**不走 `receipt.createdId`**。
      // 八格原样从 `apply` 抄——它们就是记录里那八格，后端那一头逐个比的是其中四格
      // （`cardId` / `cardType` / `title` / `cardKind`）。
      return {
        kind: "cardAdd",
        cardKind: apply.cardKind,
        cardId: apply.cardId,
        cardType: apply.cardType,
        title: apply.title,
        description: apply.description,
        existsFrom: apply.existsFrom,
        existsUntil: apply.existsUntil,
        afterId: apply.afterId,
      };
    case "beatAdd":
      // id 同 `chapterAdd`：后端提议那一刻铸好的，不走 `receipt.createdId`。八格原样从
      // `apply` 抄——它们就是 payload 那八格，后端绑定逐个比的也是这八格。
      return {
        kind: "beatAdd",
        beatId: apply.beatId,
        chapterId: apply.chapterId,
        afterId: apply.afterId,
        title: apply.title,
        rangeStart: apply.rangeStart,
        rangeEnd: apply.rangeEnd,
        color: apply.color,
        tailFollowing: apply.tailFollowing,
      };
    case "beatRange": {
      // 「前」是**按下采纳那一刻**的范围，从 `before` 那份作品上取——**不是 `base`**，理由同
      // `chapterRename`：那是提议那一刻的，中间作者可能又拖过。「后」就是 payload 那两格
      // （后端绑定比的正是 `application.after` == payload）。
      const beat = before.chapters
        .flatMap((chapter) => chapter.beats)
        .find((one) => one.id === apply.beatId);
      if (beat === undefined) return null;
      return {
        kind: "beatRange",
        beatId: apply.beatId,
        before: { rangeStart: beat.range?.start ?? null, rangeEnd: beat.range?.end ?? null },
        after: { rangeStart: apply.rangeStart, rangeEnd: apply.rangeEnd },
      };
    }
    case "chapterMove": {
      /*
       * 「前」是**按下采纳那一刻**它所在的那一组（从 `before` 那份作品上取，不是 `base`——那是提议
       * 那一刻的，中间别的章可能又挪过）；「后」是写完之后目标那一组。两侧都是**完整**的顺序，撤回
       * 要拿整串去比（§5.1）。
       *
       * 写完之后目标组里没有它，说明这一笔根本没落下去：记不下来，回 `null`，不编一份——后端
       * `_volume_siblings` 也要求 `siblings` 含这一章。
       */
      const chapter = before.chapters.find((one) => one.id === apply.chapterId);
      if (chapter === undefined) return null;
      const landed = ids(chapterSiblings(after.chapters, apply.volumeId));
      if (!landed.includes(apply.chapterId)) return null;
      return {
        kind: "chapterMove",
        chapterId: apply.chapterId,
        before: {
          volumeId: chapter.volumeId,
          siblings: ids(chapterSiblings(before.chapters, chapter.volumeId)),
        },
        after: { volumeId: apply.volumeId, siblings: landed },
      };
    }
    case "beatMove": {
      // 同 `chapterMove`：「前」是按下那一刻本章的完整顺序，「后」是写完之后的。节拍按
      // `position` 排——`Chapter.beats` 的数组先后不作数。
      const order = (work: UndoWork): string[] | null => {
        const chapter = work.chapters.find((one) => one.id === apply.chapterId);
        return chapter === undefined
          ? null
          : ids([...chapter.beats].sort((a, b) => a.position - b.position));
      };
      const was = order(before);
      const now = order(after);
      if (was === null || now === null || !was.includes(apply.beatId) || !now.includes(apply.beatId)) {
        return null;
      }
      return {
        kind: "beatMove",
        beatId: apply.beatId,
        chapterId: apply.chapterId,
        before: { siblings: was },
        after: { siblings: now },
      };
    }
    /*
     * ~~删除那几类同一段（`{kind, targetId, tombstoneId}`，墓碑 id 没拿到就记不下来）~~：七类带墓碑的删除搬到了后端（采纳搬到后端第 1 批，
     * `adoptRemote.ts`），记录由后端在删的那一刻拼，前端不再拼。拼法冻在 `contracts/adopt-cases.json` 的 `records` 里（拿删之前这几支跑出来的），
     * 后端照它逐字对拍。`applicationOf` 只在采纳那一步调（撤回不记采纳记录），所以这几支删得干净；撤回「新增」时复用的删除那一半在
     * `applyToWork`（`VariantAWrite.tsx`），不在这里。还走到这里就是接线错了：记不下来。
     */
    case "chapterRemove":
    case "beatRemove":
    case "timePointRemove":
    case "planNodeRemove":
    case "relationRemove":
    case "conceptRemove":
    case "planNodeRefRemove":
      return null;
    /*
     * 对应正文那两类。加：五格抄 apply（就是 payload 那五格），id 是提议铸好的那一个。改：`before` 是按下采纳那一刻这一段的
     * 样子，那一段那时就不在了就记不下来。~~删：同上面五类，墓碑 id 没拿到就记不下来~~（搬到了后端，见上）。
     */
    case "planNodeRefAdd":
      return { kind: "planNodeRefAdd", nodeId: apply.nodeId, refId: apply.refId, ...refCells(apply.span, apply.timePointId) };
    case "planNodeRefUpdate": {
      const ref = before.nodes.find((one) => one.id === apply.nodeId)?.textRefs.find((one) => one.id === apply.refId);
      if (ref === undefined) return null;
      return {
        kind: "planNodeRefUpdate",
        nodeId: apply.nodeId,
        refId: apply.refId,
        before: refCells(ref, ref.timePointId),
        after: refCells(apply.span, apply.timePointId),
      };
    }
    /*
     * 拆分两类：意图四格抄 apply（就是 payload 那四格），`before` / `after` 原样抄回包。回包没拿到、或者不是这一类的
     * 那种结构，就记不下来——同删除类没拿到墓碑 id：编一份记录出来，撤回时比的就是一份不存在的结构。
     */
    case "chapterSplit": {
      const change = receipt.structure ?? null;
      if (change === null || !isChapterShaped(change.before) || !isChapterShaped(change.after)) return null;
      return {
        kind: "chapterSplit",
        chapterId: apply.chapterId,
        newChapterId: apply.newChapterId,
        offset: apply.offset,
        newTitle: apply.newTitle,
        before: change.before,
        after: change.after,
      };
    }
    case "beatSplit": {
      const change = receipt.structure ?? null;
      if (change === null || isChapterShaped(change.before) || isChapterShaped(change.after)) return null;
      return {
        kind: "beatSplit",
        beatId: apply.beatId,
        newBeatId: apply.newBeatId,
        offset: apply.offset,
        newTitle: apply.newTitle,
        before: change.before,
        after: change.after,
      };
    }
    // 合并两类：同拆分两类，意图两格抄 apply，两份结构原样抄回包；回包没拿到或是另一种结构就记不下来。
    case "chapterMerge": {
      const change = receipt.structure ?? null;
      if (change === null || !isChapterShaped(change.before) || !isChapterShaped(change.after)) return null;
      return {
        kind: "chapterMerge",
        chapterIds: [...apply.chapterIds],
        keepChapterId: apply.keepChapterId,
        before: change.before,
        after: change.after,
      };
    }
    case "beatMerge": {
      const change = receipt.structure ?? null;
      if (change === null || isChapterShaped(change.before) || isChapterShaped(change.after)) return null;
      return {
        kind: "beatMerge",
        beatIds: [...apply.beatIds],
        keepBeatId: apply.keepBeatId,
        before: change.before,
        after: change.after,
      };
    }
    /*
     * 提议卡 fe-newkinds 的十类。「前」一律取**按下采纳那一刻**的作品（`before`），不是 `base`——同 `chapterRename`：那是提议
     * 那一刻的，中间作者可能又动过。「后」是 payload 那一份（后端绑定比的正是它），挪动那两类是写完之后那一组的先后。
     */
    case "chapterOutline": {
      const chapter = before.chapters.find((one) => one.id === apply.chapterId);
      if (chapter === undefined) return null;
      return { kind: "chapterOutline", chapterId: apply.chapterId, before: chapter.outline, after: apply.outline };
    }
    case "volumeOutline": {
      const volume = before.volumes.find((one) => one.id === apply.volumeId);
      if (volume === undefined) return null;
      return { kind: "volumeOutline", volumeId: apply.volumeId, before: volume.outline, after: apply.outline };
    }
    // id 同 `chapterAdd`：后端提议那一刻铸好的，不走 `receipt.createdId`。四格原样从 `apply` 抄。
    case "storyLineAdd":
      return { kind: "storyLineAdd", lineId: apply.id, afterId: apply.afterId, title: apply.title, color: apply.color };
    case "storyLineRename": {
      const line = before.lines.find((one) => one.id === apply.id);
      if (line === undefined) return null;
      return { kind: "storyLineRename", lineId: apply.id, before: { title: line.title }, after: { title: apply.title } };
    }
    case "storyLineMove": {
      // 同 `chapterMove`：写完之后那一组里没有它，说明这一笔没落下去，记不下来。
      const was = ids(byPosition(before.lines));
      const now = ids(byPosition(after.lines));
      if (!was.includes(apply.id) || !now.includes(apply.id)) return null;
      return { kind: "storyLineMove", lineId: apply.id, before: { siblings: was }, after: { siblings: now } };
    }
    case "storyLineRemove": {
      const order = byPosition(before.lines);
      const at = order.findIndex((one) => one.id === apply.id);
      if (at < 0) return null;
      const line = order[at];
      // C2 B 步起的新形状：连作用描述、节点模板一起记，撤回照原样建回来（合同 `storyLineRemove` 的键集合）。
      return {
        kind: "storyLineRemove",
        lineId: line.id,
        title: line.title,
        color: line.color,
        position: at,
        description: line.description ?? "",
        fields: (line.fields ?? []).map(copyField),
      };
    }
    case "storyLineSettings": {
      /*
        `before` 是按下采纳那一刻线上的那一样（同一组键），`after` 原样是 payload。换模板：`droppedValues` 用按下采纳那一刻**全书**节点上的值
        现算（`nodeValuesDropped`，同会话那一层跟着清的那一份——字段 id 全书只属于这一条线，挪到别的线上的节点留着的值也一起算）。
      */
      const line = before.lines.find((one) => one.id === apply.id);
      if (line === undefined) return null;
      const was: LineSettings = {};
      const will: LineSettings = {};
      if (apply.description !== undefined) {
        was.description = line.description ?? "";
        will.description = apply.description;
      }
      if (apply.fields !== undefined) {
        was.fields = (line.fields ?? []).map(copyField);
        will.fields = apply.fields.map(copyField);
      }
      return {
        kind: "storyLineSettings",
        lineId: apply.id,
        before: was,
        after: will,
        droppedValues: apply.fields === undefined ? {} : nodeValuesDropped(before.nodes, line.fields ?? [], apply.fields),
      };
    }
    case "volumeAdd":
      return {
        kind: "volumeAdd",
        volumeId: apply.volumeId,
        afterId: apply.afterId,
        title: apply.title,
        outline: apply.outline,
      };
    case "volumeRename": {
      const volume = before.volumes.find((one) => one.id === apply.volumeId);
      if (volume === undefined) return null;
      return {
        kind: "volumeRename",
        volumeId: apply.volumeId,
        before: { title: volume.title },
        after: { title: apply.title },
      };
    }
    case "volumeMove": {
      const was = ids(byPosition(before.volumes));
      const now = ids(byPosition(after.volumes));
      if (!was.includes(apply.volumeId) || !now.includes(apply.volumeId)) return null;
      return { kind: "volumeMove", volumeId: apply.volumeId, before: { siblings: was }, after: { siblings: now } };
    }
    // 时间轴分组（H 单）。新建照 `apply` 抄（id 是提议铸的）；解散从按下采纳那一刻的作品上取它原来的样子和里面那几个。
    case "timeFolderAdd":
      return {
        kind: "timeFolderAdd",
        folderId: apply.folderId,
        parentId: apply.parentId,
        afterId: apply.afterId,
        title: apply.title,
        description: apply.description,
      };
    case "timeFolderDissolve": {
      const folder = before.timeNodes.find((one) => one.id === apply.folderId);
      if (folder === undefined || folder.kind !== "folder") return null;
      const siblings = byPosition(before.timeNodes.filter((one) => one.parentId === folder.parentId));
      return {
        kind: "timeFolderDissolve",
        folderId: folder.id,
        title: folder.title,
        description: folder.description,
        parentId: folder.parentId,
        position: siblings.findIndex((one) => one.id === folder.id),
        childIds: ids(byPosition(before.timeNodes.filter((one) => one.parentId === folder.id))),
      };
    }
    // 改节拍的一格（H 单）：「前」取按下采纳那一刻的那一格（同 `beatRange`）。
    case "beatFields": {
      const beat = before.chapters.flatMap((chapter) => chapter.beats).find((one) => one.id === apply.beatId);
      const key = Object.keys(apply.patch)[0] as keyof BeatFieldsPatch | undefined;
      if (beat === undefined || key === undefined) return null;
      return { kind: "beatFields", beatId: beat.id, before: { [key]: beat[key] }, after: { ...apply.patch } };
    }
    // 参考资料挪 / 删（H 单），同卷那两支。
    case "materialMove": {
      const was = ids(byPosition(before.materials));
      const now = ids(byPosition(after.materials));
      if (!was.includes(apply.materialId) || !now.includes(apply.materialId)) return null;
      return { kind: "materialMove", materialId: apply.materialId, before: { siblings: was }, after: { siblings: now } };
    }
    case "materialRemove": {
      const order = byPosition(before.materials);
      const at = order.findIndex((one) => one.id === apply.materialId);
      if (at < 0) return null;
      const material = order[at];
      return { kind: "materialRemove", materialId: material.id, title: material.title, body: material.body, useWhen: material.useWhen, position: at };
    }
    case "volumeRemove": {
      const order = byPosition(before.volumes);
      const at = order.findIndex((one) => one.id === apply.volumeId);
      if (at < 0) return null;
      const volume = order[at];
      return { kind: "volumeRemove", volumeId: volume.id, title: volume.title, outline: volume.outline, position: at };
    }
    /*
     * 设定卡的分类那五类（D）。「前」同样取按下采纳那一刻的作品（`before.cardCategories`），「后」是 payload 那一份；挪动是写完之后那一类的先后。
     * id 是提议里那一个（新建那一类同 `storyLineAdd`：后端提议那一刻铸好的，不走 `receipt.createdId`）。
     */
    case "cardCategoryAdd":
      return { kind: "cardCategoryAdd", categoryId: apply.id, cardKind: apply.cardKind, afterId: apply.afterId, name: apply.name };
    case "cardCategoryRename": {
      const category = categoryById(before.cardCategories, apply.id);
      if (category === undefined) return null;
      return { kind: "cardCategoryRename", categoryId: apply.id, before: { name: category.name }, after: { name: apply.name } };
    }
    case "cardCategoryMove": {
      // 同 `storyLineMove`：写完之后那一类里没有它，说明这一笔没落下去，记不下来。
      const category = categoryById(before.cardCategories, apply.id);
      if (category === undefined) return null;
      const was = ids(categoryGroup(before.cardCategories, category.kind));
      const now = ids(categoryGroup(after.cardCategories, category.kind));
      if (!now.includes(apply.id)) return null;
      return { kind: "cardCategoryMove", categoryId: apply.id, before: { siblings: was }, after: { siblings: now } };
    }
    case "cardCategoryRemove": {
      const category = categoryById(before.cardCategories, apply.id);
      if (category === undefined) return null;
      return {
        kind: "cardCategoryRemove",
        categoryId: category.id,
        cardKind: category.kind,
        name: category.name,
        description: category.description,
        template: category.template,
        fields: category.fields.map(copyField),
        position: categoryGroup(before.cardCategories, category.kind).findIndex((one) => one.id === category.id),
      };
    }
    case "cardCategorySettings": {
      /*
        `before` 是按下采纳那一刻分类上的那一样（同一组键），`after` 原样是 payload。换字段表：`droppedValues` 用按下采纳那一刻这一类**全部**卡上
        各时间点的值现算（`cardValuesDropped`，同会话那一层跟着清的那一份——字段 id 全书只属于这个分类，换到别的分类上的卡留着的值也一起算）。
      */
      const category = categoryById(before.cardCategories, apply.id);
      if (category === undefined) return null;
      const was: CategorySettings = {};
      const will: CategorySettings = {};
      if (apply.description !== undefined) {
        was.description = category.description;
        will.description = apply.description;
      }
      if (apply.template !== undefined) {
        was.template = category.template;
        will.template = apply.template;
      }
      if (apply.fields !== undefined) {
        was.fields = category.fields.map(copyField);
        will.fields = apply.fields.map(copyField);
      }
      const cards = category.kind === "concept" ? before.concepts : before.relations;
      return {
        kind: "cardCategorySettings",
        categoryId: apply.id,
        before: was,
        after: will,
        droppedValues: apply.fields === undefined ? [] : cardValuesDropped(cards, category.kind, category.fields, apply.fields),
      };
    }
  }
}

/**
 * 分类的字段表从 `oldFields` 换成 `newFields`，这一类卡上**会被清掉 / 被改掉**的那几格原来的值，一格一项（`CardValueDrop`）。规矩同后端
 * `card_categories._drop_values` / 前端 `droppedFieldValues`：删掉的字段，它在每张卡、每一刻上的非空值都算；删掉的选项，单选值是它、或者多选值
 * 里有它的那几格，记原来那一整份。没有就是 `[]`。
 *
 * 采纳「改分类的设置」时拿它记采纳记录的 `droppedValues`、决定带不带 `dropValues`（`VariantAWrite`）；撤回时拿它问「从 `after` 换回 `before`
 * 会不会清掉作者后来填的值」——三处问的是同一件事，只有这一份（同 `nodeValuesDropped`）。
 */
export function cardValuesDropped(
  cards: readonly Pick<Concept | Relation, "id" | "fieldValues">[],
  cardKind: CardKind,
  oldFields: readonly FieldDef[],
  newFields: readonly FieldDef[],
): CardValueDrop[] {
  const kept = new Map(newFields.map((field) => [field.id, field]));
  const out: CardValueDrop[] = [];
  for (const card of cards) {
    for (const field of oldFields) {
      const history = (card.fieldValues ?? {})[field.id];
      if (history === undefined) continue;
      const next = kept.get(field.id);
      const gone =
        next === undefined
          ? null
          : new Set(field.options.map((option) => option.id).filter((id) => !next.options.some((option) => option.id === id)));
      if (gone !== null && gone.size === 0) continue;
      for (const [at, value] of Object.entries(history)) {
        const hit =
          gone === null
            ? !isEmptyValue(value)
            : (typeof value === "string" && gone.has(value)) || (Array.isArray(value) && value.some((one) => gone.has(one)));
        if (!hit) continue;
        out.push({
          cardKind,
          cardId: card.id,
          fieldId: field.id,
          timePointId: at === INITIAL_VALUE_KEY ? null : at,
          value: Array.isArray(value) ? [...value] : value,
        });
      }
    }
  }
  return out;
}

/** 全书一组、按 `position` 排的那两张平表（线、卷）的先后。数组本身的先后不作数（同节拍按 `position` 排）。 */
function byPosition<T extends { position: number }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.position - b.position);
}

/**
 * 撤回要往作品里写的那一笔。多出来的两支只在撤回里出现：
 *
 * - `cardSnapshotRemove`：卡片描述写的那一刻原来没有自己的版本，撤回就删掉那一份快照（D44），而不是把初始那一份写进去。
 * - `restoreRemoved`：删除三类交给后端复原接口在一个事务里复原（D55），前端经 `session.restoreRemoved` 发、对账。
 */
export type UndoApply =
  | ChangeApply
  | { to: "cardSnapshotRemove"; cardKind: CardKind; id: string; at: string }
  | { to: "restoreRemoved"; itemId: string }
  /**
   * 拆 / 合那几类的撤回（§5.4）：交给后端 `restore-structure` 在一个事务里按 `before` 写回。`after` 是采纳记录里那一份
   * ——落地时「`after` 有、回包 `restored` 没有」的章删掉（`design.md §6.1.5`），会话那一层要它。
   */
  | { to: "restoreStructure"; itemId: string; after: Structure }
  /*
    ~~撤回一条「加进写作守则」= 删掉它（§5.2）。**只在撤回里出现**，所以在这里而不是在 `ChangeApply` 上：删守则不是任何一类提议——AI
    提不出「把这条守则删了」，十五类里没有 `writing.rule.remove`。~~ F 单起有了 `writing.rule.remove`，那一支搬到 `ChangeApply`（撤回
    「加进写作守则」照旧用它）。判据还是那一句：「这一类是不是一条提议」。
  */
  /**
   * 撤回一条「写作守则删除」（F 单）= 照采纳记录建回来：同 id、同正文、同启用、同两个时刻、同来源，一样不少。守则按建的那一刻排
   * （`storage.py` 的 `created_at, id`），时刻放回去，位置就回去了。只在撤回里出现。
   */
  | {
      to: "writingRuleRestore";
      ruleId: string;
      text: string;
      enabled: boolean;
      createdAt: string;
      updatedAt: string;
      sourceChangeItemId: string | null;
      /** 适用范围：照记录建回来；老记录没有这一格，是全部。 */
      scope: RuleScope[];
    }
  /*
    ~~撤回一条「新参考资料」= 删掉它，`materialRemove` 只在撤回里出现、摆在这里~~：H 单起有了 `material.remove`，那一支搬到 `ChangeApply`
    （撤回「新参考资料」照旧用它）。判据还是那一句：「这一类是不是一条提议」，不是「它是不是一次删除」。
  */
  /**
   * 撤回一条「参考资料删除」（H 单）= 照采纳记录建回来：同 id、同标题、同正文、同提示、同位置（槽号是删之前它排第几）。只在撤回里出现。
   */
  | { to: "materialRestore"; materialId: string; position: number; title: string; body: string; useWhen: string }
  /**
   * 撤回一条「时间分组解散」（H 单）= 照采纳记录在原处把分组建回来（同 id、名字、说明，挂在 `parentId` 底下第 `position` 格），再把
   * `childIds` 按这个先后放回它里面——后端 `POST /time-nodes/{id}/regroup` 一个事务做完。只在撤回里出现。
   */
  | {
      to: "timeFolderRegroup";
      folderId: string;
      parentId: string | null;
      position: number;
      title: string;
      description: string;
      childIds: string[];
    }
  /**
   * 撤回一条「新建设定卡」= 删掉它（§5.2），**不带墓碑**、不弹确认框（判定那一层要求级联为空才给这一支）。
   *
   * ~~**和 `materialRemove` 同一条道理，摆在这里不摆在 `ChangeApply` 上**：十六类里没有
   * `card.remove`——AI 提不出「把这张设定卡删了」（`propose_card` 只有 `add` /
   * `set_description` / `set_existence` 三支）。~~ E 单（作者 10-15）起 AI 提得出了：`card.remove` 是第 61 类，采纳走的是
   * `ChangeApply.conceptRemove`（带墓碑、撤回照墓碑整套放回）。这一支照旧只在撤回「概念新增」里出现、照旧摆在这里——两条路后果不一样
   * （一条要墓碑、一条不要），并成一支就得在接线层再按「是不是撤回」分一次岔。判据仍是「这一类是不是一条提议」，不是「它是不是一次删除」。
   */
  | { to: "cardRemove"; cardId: string }
  /**
   * 撤回一条「改字段值」（`card.field_values`，C2）：`at` 那一刻，`write` 那几格写回去、`unset` 那几格撤掉自己那一行（回到接着用前面的）。
   *
   * 两半各对着采纳记录的 `hadOwnValues`：原来有自己的一行 → 写回 `before`；原来没有 → 撤掉这一笔立的那一行。最初那一份没有「撤掉」
   * 一说（没有更早的可接着用），原来没有就是没填——写那一类的空值（`emptyValue`，最初那一份写空值就是删那一行），所以 `at` 为 `null`
   * 时 `unset` 恒空、全在 `write` 里。**只在撤回里出现**（同 `cardSnapshotRemove`）：采纳那一笔不会撤掉谁的一行。
   */
  | {
      to: "cardFieldValuesRestore";
      cardKind: CardKind;
      id: string;
      at: string | null;
      write: Record<string, FieldValue>;
      unset: string[];
    }
  /**
   * 撤回一条「故事线删除」/「卷删除」= 照采纳记录重建（be 接口说明 §2）。**只在撤回里出现**：十类里的新增走的是
   * `storyLineAdd` / `volumeAdd`（给的是 `afterId`），这一支给的是记录里的槽号——删之前它排第几，就插回第几。
   */
  | {
      to: "storyLineRestore";
      id: string;
      position: number;
      title: string;
      color: string;
      /** C2 B 步起的记录带着作用描述、节点模板，照原样建回来；老记录没有这两格，建回来就没有（同从前）。 */
      description?: string;
      fields?: FieldDef[];
    }
  | { to: "volumeRestore"; volumeId: string; position: number; title: string; outline: string }
  /**
   * 撤回一条「笔记删除」（G 单）：照记录原样建回来，**连两个时间**——列表按最后修改时间排，少了它就跑到最上面，不是原来那一格。
   * 只在撤回里出现：AI 提的新建笔记（`noteAdd`）时间就是现在。
   */
  | { to: "noteRestore"; noteId: string; body: string; folderId: string | null; createdAt: string; updatedAt: string }
  /**
   * 撤回一条「改故事线的设置」（C2 B 步）：线上那一样写回 `before`（描述 / 模板），再把换模板时清掉的那几格写回去（`restore`：
   * `{节点 id: {字段 id: 原来的值}}`，只含节点还在、还在这条线上、那一格还是采纳留下的样子的那几格）。**只在撤回里出现**：采纳那一笔
   * 走 `storyLineSettings`（`ChangeApply`）。模板要先写回、那几格后写——节点的值按线的模板校验，模板里还没有那一格就写不进去。
   */
  | {
      to: "storyLineSettingsRestore";
      id: string;
      description?: string;
      fields?: FieldDef[];
      restore: Record<string, Record<string, FieldValue>>;
    }
  /**
   * 撤回一条「分类删除」= 照采纳记录原 id 建回来、放回原来那一格（D，同 `storyLineRestore`）。**只在撤回里出现**：采纳「分类新增」走的是
   * `cardCategoryAdd`（给的是 `afterId`），这一支给的是记录里的槽号。
   */
  | {
      to: "cardCategoryRestore";
      id: string;
      cardKind: CardKind;
      position: number;
      name: string;
      description: string;
      template: string;
      fields: FieldDef[];
    }
  /**
   * 撤回一条「改分类的设置」（D）：分类上那一样写回 `before`（描述 / 正文模板 / 字段表），再把换字段表时清掉的那几格写回去（`restore`：按「卡 +
   * 哪一刻」一组，只含卡还在、还在这个分类里、那一格还是采纳留下的样子的那几格）。**只在撤回里出现**。字段表要先写回、值后写——值按卡现在的
   * 分类的字段表校验（`PUT /cards/{kind}/{id}/field-values`），字段表里还没有那一格就写不进去（同 `storyLineSettingsRestore`）。
   */
  | {
      to: "cardCategorySettingsRestore";
      id: string;
      description?: string;
      template?: string;
      fields?: FieldDef[];
      restore: CardValuesRestore[];
    };

/** 撤回「改分类的设置」要写回的一组值：一张卡在某一刻（`null` = 最初那一份）的几格，字段 id → 原来的值。 */
export type CardValuesRestore = {
  cardKind: CardKind;
  cardId: string;
  timePointId: string | null;
  values: Record<string, FieldValue>;
};

/** `GET /tombstones/{id}` 带回来的那一份（`api/writes.ts` 的 `getTombstone`）。内容由后端定义、后端解读，这里只读。 */
export type TombstoneRead = { kind: string; targetId: string; payload: Record<string, unknown> };

export type UndoVerdict =
  | { outcome: "revertible"; apply: UndoApply }
  /**
   * `why`：撤不回的**理由，一句人话**（提议卡 fe-newkinds）——撤回会连带删掉作者后来挂上去的东西、或者那一组的成员变了排不
   * 回去。卡上摆它，不摆笼统的「已经修改，无法撤回」。没有它就是那一句（D56：采纳之后那一处动过一点就撤不回）。
   */
  | { outcome: "modified"; why?: string };

const MODIFIED: UndoVerdict = { outcome: "modified" };
const modified = (why: string): UndoVerdict => ({ outcome: "modified", why });

/** 撤回「故事线新增」撤不回时那一句：删这条线会把后来挂上的节点一起删掉。 */
export const LINE_ADD_HAS_NODES = (count: number): string =>
  `这条故事线下已经挂了 ${count} 个计划节点，撤回要删掉这条线、会把它们一起删掉，所以不能撤回`;
/** 撤回「卷新增」撤不回时那一句：卷里有章就删不掉。 */
export const VOLUME_ADD_HAS_CHAPTERS = (count: number): string =>
  `这一卷里已经有 ${count} 章了，撤回要删掉这一卷；先把章移到别的卷，才能撤回`;
/**
 * 撤回「改关系两端」（E 单）撤不回时那一句：原来那两张概念卡有一张已经删了，两端改不回去。不说是哪一张——它已经不在书里，叫不出名字，
 * 也不印 id（作者 10-15）。
 */
export const ENDS_GONE = "原来那两端里有一张概念卡已经不在了，两端改不回去，所以不能撤回";
/** 撤回挪动那两类时，那一组的成员和采纳那时不一样了：排不回原来的顺序。 */
/** 撤回「改章名」、而采纳之前这一章没有名字时，卡上那一句。 */
export const CHAPTER_WAS_UNNAMED = "这一章采纳之前没有名字，章名改不回「没有名字」，所以不能撤回";
/** 撤回「书名修改」、而采纳之前书还没起名时那一句（F 单）：书名写不回空的（顶栏那一格不收空书名，同上面章名那一句）。 */
export const WORK_WAS_UNNAMED = "这本书采纳之前还没有名字，书名改不回「没有名字」，所以不能撤回";
/** 撤回「时间分组新增」撤不回时那一句（H 单）：里面已经放了东西，删分组会连它们一起删。 */
export const TIME_FOLDER_ADD_NOT_EMPTY = (count: number): string =>
  `这个分组里已经有 ${count} 个了，撤回要删掉这个分组、会把它们一起删掉，所以不能撤回`;
/** 撤回「时间分组解散」撤不回时那一句（H 单）：原来里面那几个挪过了，放不回原来的层级。 */
export const TIME_FOLDER_REGROUP_MOVED = "原来分组里那几个后来挪过了，放不回原来的分组，所以不能撤回";
export const ORDER_MEMBERS_CHANGED = (what: "故事线" | "卷" | "分类" | "参考资料"): string =>
  `${what}的数目和采纳那时不一样了，排不回原来的顺序，所以不能撤回`;
/**
 * 撤回「改字段值」撤不回时那两句（C2）。**点名是哪几格**：一条提议常常改好几格，只说「已经修改」作者得自己一格一格去对。一格变过就
 * 整条不撤（D56，同 `card.fields`），所以那几格一格都没动——说的是「为什么一格都没撤」。
 */
export const FIELD_VALUES_TOUCHED = (names: readonly string[]): string =>
  `${names.map((name) => `「${name}」`).join("、")}采纳之后又改过，所以不能撤回`;
export const FIELD_VALUES_HOMELESS = (names: readonly string[]): string =>
  `${names.map((name) => `「${name}」`).join("、")}已经不在这张卡现在的分类里了（换了分类，或在分类设置里删掉了那一格、那个选项），写不回去，所以不能撤回`;
const revertible = (apply: UndoApply): UndoVerdict => ({ outcome: "revertible", apply });

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((one, index) => one === b[index]);
}

/** 排在 `id` 前面的那一个；它排第一就是 `null`（「排在最前」）。 */
function previousOf(list: readonly string[], id: string): string | null {
  const index = list.indexOf(id);
  return index <= 0 ? null : list[index - 1];
}

/**
 * `needle` 在 `haystack` 里出现在哪些位置，**重叠的也算**。D42 要的是「整串全章恰好一处」：两次出现只要有一次重叠，
 * 就已经说不清是哪一处，`countOccurrences`（不重叠地找）会把它数成一处。
 */
function positionsOf(haystack: string, needle: string): number[] {
  const found: number[] = [];
  if (needle === "") return found;
  for (let from = haystack.indexOf(needle); from !== -1; from = haystack.indexOf(needle, from + 1)) {
    found.push(from);
  }
  return found;
}

const rowsOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/** 墓碑里一行的某一格：字符串或 `null`；别的一律当成读不懂，交给调用方判「已经修改，无法撤回」。 */
function cell(row: Record<string, unknown>, key: string): string | null | undefined {
  const value = row[key];
  return value === null || typeof value === "string" ? value : undefined;
}

function undoTimePointRemove(now: UndoWork, payload: Record<string, unknown>): boolean {
  const nodes = rowsOf(payload.nodes);
  const nodeIds = nodes.map((row) => cell(row, "id"));
  if (nodeIds.length === 0 || nodeIds.some((id) => typeof id !== "string")) return false;
  // 子树里的 id 现在都不存在。
  if (nodeIds.some((id) => now.timeNodes.some((node) => node.id === id))) return false;
  const parentId = payload.rootParentId;
  if (!isStringOrNull(parentId)) return false;
  if (parentId !== null && !now.timeNodes.some((node) => node.id === parentId)) return false;
  // 原父级下那一组兄弟现在的先后 = 墓碑里记的删掉之后那一组。
  if (!isStringList(payload.siblingsAfter)) return false;
  if (!sameList(ids(timeSiblings(now.timeNodes, parentId)), payload.siblingsAfter)) return false;
  // 每一处被清空的引用：目标还在，且那个字段现在仍是空的。
  if (!isRecord(payload.references)) return false;
  const refs = payload.references;
  const planPinsEmpty = rowsOf(refs.planNodes).every((row) => {
    const node = now.nodes.find((one) => one.id === cell(row, "id"));
    return node !== undefined && node.timePointId === null;
  });
  const textRefs = now.nodes.flatMap((node) => node.textRefs);
  const textPinsEmpty = rowsOf(refs.textRefs).every((row) => {
    const ref = textRefs.find((one) => one.id === cell(row, "id"));
    return ref !== undefined && ref.timePointId === null;
  });
  const chapterPinsEmpty = rowsOf(refs.chapters).every((row) => {
    const chapter = now.chapters.find((one) => one.id === cell(row, "id"));
    return chapter !== undefined && chapter.timePointId === null;
  });
  const snapshotsFree = rowsOf(refs.snapshots).every((row) => {
    const kind = cell(row, "card_kind");
    const cardId = cell(row, "card_id");
    const at = cell(row, "time_point_id");
    if (!isCardKind(kind) || typeof cardId !== "string" || typeof at !== "string") return false;
    const card = cardIn(now, kind, cardId);
    return card !== undefined && card.snapshots[at] === undefined;
  });
  const existenceEmpty = rowsOf(refs.existence).every((row) => {
    const kind = row.cardKind;
    const cardId = cell(row, "id");
    if (!isCardKind(kind) || typeof cardId !== "string" || !Array.isArray(row.fields)) return false;
    const card = cardIn(now, kind, cardId);
    if (card === undefined) return false;
    // 墓碑按字段记被清空的那一端（`[列名, 原值]`）；只看那一端现在是不是仍空。
    return row.fields.every((entry: unknown) => {
      if (!Array.isArray(entry)) return false;
      if (entry[0] === "exists_from") return card.existsFrom === null;
      if (entry[0] === "exists_until") return card.existsUntil === null;
      return false;
    });
  });
  return planPinsEmpty && textPinsEmpty && chapterPinsEmpty && snapshotsFree && existenceEmpty;
}

function undoPlanNodeRemove(now: UndoWork, payload: Record<string, unknown>): boolean {
  const nodes = rowsOf(payload.nodes);
  const nodeIds = nodes.map((row) => cell(row, "id"));
  if (nodeIds.length === 0 || nodeIds.some((id) => typeof id !== "string")) return false;
  if (nodeIds.some((id) => now.nodes.some((node) => node.id === id))) return false;
  const root =
    nodes.find((row) => row.id === payload.rootId) ??
    nodes.find((row) => !nodeIds.includes(cell(row, "parent_id") ?? null));
  if (root === undefined) return false;
  const lineId = cell(root, "line_id");
  const parentId = cell(root, "parent_id");
  if (typeof lineId !== "string" || parentId === undefined) return false;
  if (!now.lines.some((line) => line.id === lineId)) return false;
  if (parentId !== null && !now.nodes.some((node) => node.id === parentId)) return false;
  if (!isStringList(payload.siblingsAfter)) return false;
  if (!sameList(ids(planSiblings(now.nodes, lineId, parentId)), payload.siblingsAfter)) return false;
  const chapterIds = new Set(now.chapters.map((chapter) => chapter.id));
  return rowsOf(payload.textRefs).every((row) => {
    const from = cell(row, "from_chapter_id");
    const to = cell(row, "to_chapter_id");
    return typeof from === "string" && typeof to === "string" && chapterIds.has(from) && chapterIds.has(to);
  });
}

/**
 * `returning`：复原删概念卡（`conceptRemove`，E 单）时，连带的关系卡指着那张卡的那一端跟着一起放回来，不算「端点没了」（同后端
 * `validate_relation` 的 `returning_concept`）。
 */
function undoRelationRemove(now: UndoWork, payload: Record<string, unknown>, returning: string | null = null): boolean {
  if (!isRecord(payload.relation)) return false;
  const row = payload.relation;
  const id = cell(row, "id");
  const aId = cell(row, "a_id");
  const bId = cell(row, "b_id");
  if (typeof id !== "string" || typeof aId !== "string" || typeof bId !== "string") return false;
  if (now.relations.some((relation) => relation.id === id)) return false;
  if (![aId, bId].every((end) => end === returning || now.concepts.some((concept) => concept.id === end))) return false;
  const pointExists = (at: string | null | undefined) =>
    at === null || (typeof at === "string" && now.timeNodes.some((node) => node.id === at));
  if (!pointExists(cell(row, "exists_from")) || !pointExists(cell(row, "exists_until"))) return false;
  return rowsOf(payload.snapshots).every((snapshot) => {
    const at = cell(snapshot, "time_point_id");
    return typeof at === "string" && pointExists(at);
  });
}

/** 墓碑里的一列行：是数组、而且每一个都是对象。一个读不懂就整列读不懂——`rowsOf` 会把它悄悄滤掉，这两类不许。 */
const rowList = (value: unknown): Record<string, unknown>[] | null =>
  Array.isArray(value) && value.every(isRecord) ? value : null;

/**
 * 撤回「删概念卡」前，前端先判一遍（E 单）。**一条一条对着后端 `tombstone.py` 的 `validate_concept`**：
 *
 * - 卡的 id 现在不在书里（`concept still exists`）；
 * - 它的登场 / 退场那两刻（不设限的除外）、各刻的描述版本、各刻写过的字段值都还在时间轴上（`… time point is missing`）；
 * - 连带删掉的每一张关系卡：id 现在不在、另一端那张概念卡还在、它自己的那几刻还在——同 `undoRelationRemove`，指着这张卡的那一端跟着一起
 *   回来，不查（`returning`）。
 *
 * 墓碑的键是后端那几张表的蛇形那一面（`capture_concept`：`concept` 那一行原样、`snapshots` / `fieldValues` 两列、`relations` 每一项同
 * 「关系删除」的墓碑）。读不懂一格就回 `false`（「已经修改，无法撤回」），不猜；连带的那一列读不懂同样整条不撤——`rowsOf` 那种悄悄滤掉，
 * 撤回会少放回一张关系卡。
 */
function undoConceptRemove(now: UndoWork, payload: Record<string, unknown>): boolean {
  if (!isRecord(payload.concept)) return false;
  const row = payload.concept;
  const id = cell(row, "id");
  if (typeof id !== "string") return false;
  if (now.concepts.some((concept) => concept.id === id)) return false;
  const pointExists = (at: string | null | undefined) =>
    at === null || (typeof at === "string" && now.timeNodes.some((node) => node.id === at));
  if (!pointExists(cell(row, "exists_from")) || !pointExists(cell(row, "exists_until"))) return false;
  const snapshots = rowList(payload.snapshots);
  const values = payload.fieldValues === undefined ? [] : rowList(payload.fieldValues);
  const relations = rowList(payload.relations);
  if (snapshots === null || values === null || relations === null) return false;
  if (!snapshots.every((snapshot) => typeof cell(snapshot, "time_point_id") === "string" && pointExists(cell(snapshot, "time_point_id")))) {
    return false;
  }
  // 字段值那一列：最初那一份（空串）不挂在时间轴上，不查；别的那一刻得还在（后端同一句：`row["time_point_id"]` 为空就不查）。
  const valuesLand = values.every((value) => {
    const at = cell(value, "time_point_id");
    return at === null || at === "" || pointExists(at);
  });
  if (!valuesLand) return false;
  return relations.every((one) => undoRelationRemove(now, one, id));
}

/** 全书现在有的节拍 id（节拍 id 全书唯一，后端 `_check_ids_absent` 查的是整张 `beat` 表）。 */
const liveBeatIds = (now: UndoWork): Set<string> =>
  new Set(now.chapters.flatMap((chapter) => chapter.beats.map((beat) => beat.id)));

/**
 * 撤回「删章」前，前端先判一遍（§5.3）。**一条一条对着后端 `tombstone.py` 的 `validate_chapter`**，
 * 括号里是那一条的原因字样；后端那道在事务里再判一次，是准的。
 *
 * 墓碑的键是后端 `chapter_row` / `beat_row` / `text_ref_row` 的驼峰那一面（`capture_chapter`）。
 * 读不懂一格就回 `false`（「已经修改，无法撤回」），不猜。
 *
 * **前端判不了、交给服务端 409 的**：只有包里有、这个会话里没有的东西——别的窗口 / 进程在这期间写进包里
 * 的章、节拍、引用、卷与时刻。会话里看得见的，下面每一条都判了。
 */
function undoChapterRemove(now: UndoWork, payload: Record<string, unknown>): boolean {
  if (!isRecord(payload.chapter)) return false;
  const chapter = payload.chapter;
  const id = cell(chapter, "id");
  const volumeId = cell(chapter, "volumeId");
  const timePointId = cell(chapter, "timePointId");
  const beats = rowList(payload.beats);
  const refs = rowList(payload.textRefs);
  if (typeof id !== "string" || volumeId === undefined || timePointId === undefined) return false;
  if (beats === null || refs === null || !isStringList(payload.siblingsAfter)) return false;

  // 章 id 现在不存在（`chapter ids are no longer absent`）。
  if (now.chapters.some((one) => one.id === id)) return false;
  // 墓碑里每个节拍 id 现在都不存在（`beat ids are no longer absent`）。
  const beatsAlive = liveBeatIds(now);
  if (!beats.every((row) => typeof row.id === "string" && !beatsAlive.has(row.id))) return false;
  // 卷为空，或那一卷在（`chapter volume is missing`）。
  if (volumeId !== null && !now.volumes.some((one) => one.id === volumeId)) return false;
  // 那一组现在的顺序 == `siblingsAfter`（`sibling order changed`）。
  if (!sameList(ids(chapterSiblings(now.chapters, volumeId)), payload.siblingsAfter)) return false;
  // 钉的时刻为空，或那个时刻在（`chapter time point is missing`）。
  const pointExists = (at: string | null) => at === null || now.timeNodes.some((node) => node.id === at);
  if (!pointExists(timePointId)) return false;

  const refsAlive = new Set(now.nodes.flatMap((node) => node.textRefs.map((ref) => ref.id)));
  return refs.every((ref) => {
    const refId = cell(ref, "id");
    const nodeId = cell(ref, "nodeId");
    const refPoint = cell(ref, "timePointId");
    const position = ref.position;
    if (typeof refId !== "string" || typeof nodeId !== "string" || refPoint === undefined) return false;
    if (typeof position !== "number") return false;
    // 引用 id 现在不存在（`text_ref ids are no longer absent`）。
    if (refsAlive.has(refId)) return false;
    // 所属计划节点在（`text reference plan node is missing`）。
    const node = now.nodes.find((one) => one.id === nodeId);
    if (node === undefined) return false;
    // `(nodeId, position)` 现在空着（`text reference position is occupied`）。
    if (node.textRefs.some((one) => one.position === position)) return false;
    // 引用的时刻为空，或在（`text reference time point is missing`）。
    if (!pointExists(refPoint)) return false;
    // 不在这一章的那一端：章在（`text reference chapter is missing`），节拍（若有）在那一章
    // （`text reference beat is missing`）。在这一章的那一端跟着这一章一起回来，不查。
    return (["from", "to"] as const).every((end) => {
      const endChapter = cell(ref, `${end}ChapterId`);
      const endBeat = cell(ref, `${end}BeatId`);
      if (typeof endChapter !== "string" || endBeat === undefined) return false;
      if (endChapter === id) return true;
      const holder = now.chapters.find((one) => one.id === endChapter);
      return holder !== undefined && (endBeat === null || holder.beats.some((beat) => beat.id === endBeat));
    });
  });
}

/**
 * 撤回「删节拍」前，前端先判一遍。**一条一条对着后端 `validate_beat`**，括号里是原因字样。
 *
 * 范围比的是**屏幕上那一份**正文（含没落盘的草稿），后端比的是包里已存的那一份：复原那一笔先
 * `queue.flush()`（`session.restoreRemoved`），发到服务端的时候两份是同一份；flush 没落下去的那种，
 * 交给服务端 409。
 */
function undoBeatRemove(now: UndoWork, payload: Record<string, unknown>): boolean {
  if (!isRecord(payload.beat) || !isStringList(payload.siblingsAfter)) return false;
  const beat = payload.beat;
  const id = cell(beat, "id");
  const chapterId = cell(beat, "chapterId");
  if (typeof id !== "string" || typeof chapterId !== "string") return false;

  // 节拍 id 现在不存在（`beat ids are no longer absent`）。
  if (liveBeatIds(now).has(id)) return false;
  // 所属章在（`beat chapter is missing`）。
  const chapter = now.chapters.find((one) => one.id === chapterId);
  if (chapter === undefined) return false;
  // 这一章现在的节拍顺序 == `siblingsAfter`（`sibling order changed`）。节拍按 `position` 排。
  const order = ids([...chapter.beats].sort((a, b) => a.position - b.position));
  if (!sameList(order, payload.siblingsAfter)) return false;
  // 范围为空，或落在这一章当前正文里（`beat range is outside chapter text`）、不和现有节拍重叠
  // （`beat range overlaps existing beat`，半开区间，首尾相接不算）。
  const { rangeStart: start, rangeEnd: end } = beat;
  if (start === null && end === null) return true;
  if (typeof start !== "number" || typeof end !== "number") return false;
  if (!rangeFits(now.chapterTexts[chapterId], start, end)) return false;
  return !chapter.beats.some(
    (other) => other.range !== null && start < other.range.end && other.range.start < end,
  );
}

/**
 * 撤回「删对应正文」前，前端先判一遍。**一条一条对着后端 `tombstone.py` 的 `validate_text_ref`**，括号里是原因字样。
 */
function undoTextRefRemove(now: UndoWork, payload: Record<string, unknown>): boolean {
  if (!isRecord(payload.textRef) || !isStringList(payload.siblingsAfter)) return false;
  const ref = payload.textRef;
  const id = cell(ref, "id");
  const nodeId = cell(ref, "nodeId");
  const timePointId = cell(ref, "timePointId");
  if (typeof id !== "string" || typeof nodeId !== "string" || timePointId === undefined) return false;
  // 那一段的 id 现在哪儿都没有（`text_ref ids are no longer absent`）。
  if (now.nodes.some((node) => node.textRefs.some((one) => one.id === id))) return false;
  // 节点在（`text reference plan node is missing`）。
  const node = now.nodes.find((one) => one.id === nodeId);
  if (node === undefined) return false;
  // 两端的章在、节拍还是那一章的（`text reference chapter is missing` / `text reference beat is missing`）。
  for (const [chapterKey, beatKey] of [
    ["fromChapterId", "fromBeatId"],
    ["toChapterId", "toBeatId"],
  ] as const) {
    const chapterId = cell(ref, chapterKey);
    const beatId = cell(ref, beatKey);
    const chapter = now.chapters.find((one) => one.id === chapterId);
    if (chapter === undefined) return false;
    if (beatId !== null && !chapter.beats.some((beat) => beat.id === beatId)) return false;
  }
  // 对应时间那一刻在、是时间点（`text reference time point is missing`）。
  if (timePointId !== null && !now.timeNodes.some((one) => one.id === timePointId && one.kind === "point")) return false;
  // 这个节点其余几段现在的先后 == `siblingsAfter`（`sibling order changed`）。按第几处排。
  return sameList(ids([...node.textRefs].sort((a, b) => a.position - b.position)), payload.siblingsAfter);
}

/**
 * 这一条已采纳的提议现在撤不撤得回（§4.2.4 那张表），撤得回就给出要写的那一笔。**不写任何东西。**
 *
 * 一律「严格没变」才撤（D56）：采纳之后那一处 / 那一组动过一点就回 `modified`，界面写「已经修改，无法撤回」，不做部分
 * 复原。不是 `adopted`、没有采纳记录（旧条目）、记录读不懂、删除类没拿到墓碑，都一样回 `modified`。
 *
 * 删除三类在前端判一遍（读墓碑），后端复原接口在自己的事务里再判一遍——两道，后端那道是准的（§4.2.4 末段）。
 */
export function assessUndo(
  item: ChangeItemView,
  now: UndoWork,
  tombstone: TombstoneRead | null = null,
): UndoVerdict {
  if (item.status !== "adopted") return MODIFIED;
  const application = parseApplication(item.application);
  if (application === null) return MODIFIED;
  switch (application.kind) {
    case "chapter": {
      const text = now.chapterTexts[application.chapterId];
      if (text === undefined) return MODIFIED;
      // D42：找「前文 + 新文 + 后文」整串，全章恰好一处。只找新文会在同章另一处有同样一句时写错地方。
      const needle = application.contextBefore + application.after + application.contextAfter;
      if (needle === "") {
        return text === ""
          ? revertible({ to: "chapter", chapterId: application.chapterId, text: application.before, edits: [{ start: 0, end: 0, text: application.before }] })
          : MODIFIED;
      }
      const found = positionsOf(text, needle);
      if (found.length !== 1) return MODIFIED;
      const start = found[0] + application.contextBefore.length;
      return revertible({
        to: "chapter",
        chapterId: application.chapterId,
        text: text.slice(0, start) + application.before + text.slice(start + application.after.length),
        // 撤回改在哪儿是确知的：采纳时写进去的那一截换回原来那一截（单 36 补）。
        edits: [{ start, end: start + application.after.length, text: application.before }],
      });
    }
    case "node": {
      const node = now.nodes.find((one) => one.id === application.nodeId);
      return node !== undefined && node.body === application.after
        ? revertible({ to: "node", nodeId: application.nodeId, body: application.before })
        : MODIFIED;
    }
    case "card": {
      const card = cardIn(now, application.cardKind, application.cardId);
      if (card === undefined) return MODIFIED;
      const current = application.at === null ? card.description : card.snapshots[application.at];
      if (current !== application.after) return MODIFIED;
      if (!application.hadOwnVersion && application.at !== null) {
        return revertible({
          to: "cardSnapshotRemove",
          cardKind: application.cardKind,
          id: application.cardId,
          at: application.at,
        });
      }
      return revertible({
        to: "card",
        cardKind: application.cardKind,
        id: application.cardId,
        at: application.at,
        description: application.before ?? "",
      });
    }
    case "timePointEdit": {
      const node = now.timeNodes.find((one) => one.id === application.timeNodeId);
      if (node === undefined) return MODIFIED;
      const unchanged = Object.entries(application.after).every(
        ([key, value]) => (node as Record<string, unknown>)[key] === value,
      );
      return unchanged
        ? revertible({ to: "timePointEdit", id: application.timeNodeId, patch: application.before })
        : MODIFIED;
    }
    case "cardExistence": {
      const card = cardIn(now, application.cardKind, application.cardId);
      if (card === undefined) return MODIFIED;
      const unchanged = Object.entries(application.after).every(
        ([key, value]) => (card as Record<string, unknown>)[key] === value,
      );
      return unchanged
        ? revertible({
            to: "cardExistence",
            cardKind: application.cardKind,
            id: application.cardId,
            patch: application.before,
          })
        : MODIFIED;
    }
    case "timePointAdd": {
      const id = application.timeNodeId;
      const node = now.timeNodes.find((one) => one.id === id);
      if (
        node === undefined ||
        node.title !== application.title ||
        node.description !== application.description ||
        node.parentId !== application.parentId
      ) {
        return MODIFIED;
      }
      // 删掉它时级联必须为空（D58）：没有子时刻，也没有任何东西挂在它上面。
      const attached =
        now.timeNodes.some((one) => one.parentId === id) ||
        now.nodes.some((one) => one.timePointId === id || one.textRefs.some((ref) => ref.timePointId === id)) ||
        now.chapters.some((one) => one.timePointId === id) ||
        [...now.concepts, ...now.relations].some(
          (card) => card.snapshots[id] !== undefined || card.existsFrom === id || card.existsUntil === id,
        );
      return attached ? MODIFIED : revertible({ to: "timePointRemove", id });
    }
    case "planNodeAdd": {
      const id = application.planNodeId;
      const node = now.nodes.find((one) => one.id === id);
      if (
        node === undefined ||
        node.title !== application.title ||
        node.body !== application.body ||
        node.lineId !== application.lineId ||
        node.parentId !== application.parentId ||
        node.timePointId !== null ||
        // 字段值（C2 B 步）：删节点连值一起删，所以同快照那一条——作者在这个节点上另填 / 改过值就不撤（D56）。比的是提议里那几格。
        !newValuesUntouched(node.fieldValues ?? {}, item.payload)
      ) {
        return MODIFIED;
      }
      const attached = now.nodes.some((one) => one.parentId === id) || node.textRefs.length > 0;
      return attached ? MODIFIED : revertible({ to: "planNodeRemove", id });
    }
    case "relationAdd": {
      const relation = now.relations.find((one) => one.id === application.relationId);
      // 迁移之前记下的老记录（没有 `value`）：那时的 `type` 是线上的字，迁移把它搬进了 `value`、分类置空——照迁移的规矩比。
      const recorded =
        application.value === undefined
          ? { type: "", value: application.type }
          : { type: application.type, value: application.value };
      if (
        relation === undefined ||
        relation.aId !== application.aId ||
        relation.bId !== application.bId ||
        relation.type !== recorded.type ||
        relation.value !== recorded.value ||
        relation.directed !== application.directed ||
        relation.description !== application.description ||
        Object.keys(relation.snapshots).length > 0 ||
        relation.existsFrom !== null ||
        relation.existsUntil !== null ||
        // 字段值（C2 B 步）：删关系连值一起删，同「新建设定卡」那一条（`newCardValuesUntouched`）。
        !newCardValuesUntouched(relation, item.payload)
      ) {
        return MODIFIED;
      }
      return revertible({ to: "relationRemove", id: application.relationId });
    }
    case "timePointMove": {
      const id = application.timeNodeId;
      if (!now.timeNodes.some((one) => one.id === id)) return MODIFIED;
      const { before, after } = application;
      if (before.parentId !== null && !now.timeNodes.some((one) => one.id === before.parentId)) return MODIFIED;
      // 新组现在的先后 = 挪之后那组；换了上级的话，原组现在的先后 = 挪之前那组去掉它。
      if (!sameList(ids(timeSiblings(now.timeNodes, after.parentId)), after.siblings)) return MODIFIED;
      if (
        before.parentId !== after.parentId &&
        !sameList(
          ids(timeSiblings(now.timeNodes, before.parentId)),
          before.siblings.filter((one) => one !== id),
        )
      ) {
        return MODIFIED;
      }
      return revertible({
        to: "timePointMove",
        id,
        parentId: before.parentId,
        afterId: previousOf(before.siblings, id),
        // 采纳那一下当场对调了哪几张卡：挪回去时照它认「对调回去」那几张，不再弹框（老记录没有这一格，照常弹）。
        ...(application.swapped === undefined ? {} : { swapped: application.swapped }),
      });
    }
    case "planNodeMove": {
      const id = application.planNodeId;
      const node = now.nodes.find((one) => one.id === id);
      if (!isPlanSpotMove(application)) {
        // 老形状（作者 10-07 之前记的）照旧：同一层、那一组兄弟还是挪完那一份，才挪回原来那个次序。
        if (node === undefined || node.parentId !== application.parentId) return MODIFIED;
        if (!sameList(ids(planSiblings(now.nodes, node.lineId, node.parentId)), application.after.siblings)) {
          return MODIFIED;
        }
        return revertible({
          to: "planNodeMove",
          id,
          lineId: node.lineId,
          parentId: node.parentId,
          afterId: previousOf(application.before.siblings, id),
        });
      }
      /*
        新形状（spec「撤回」）：节点**还在 `after` 那个位置**（线、上级、前一个兄弟都对得上——作者又挪过、或者在它前面插过一个，都算动过，
        D56 一律「严格没变」才撤），而且 `before` 那个位置还落得下（线在、上级在那条线上且不在它自己的子树里、前一个兄弟还在那一组）→
        挪回 `before`；否则「已经修改，无法撤回」。
      */
      const { before, after } = application;
      if (
        node === undefined ||
        node.lineId !== after.lineId ||
        node.parentId !== after.parentId ||
        planAfterIdOf(now.nodes, id) !== after.afterId
      ) {
        return MODIFIED;
      }
      if (!now.lines.some((line) => line.id === before.lineId)) return MODIFIED;
      if (before.parentId !== null) {
        const parent = now.nodes.find((one) => one.id === before.parentId);
        if (parent === undefined || parent.lineId !== before.lineId) return MODIFIED;
        if (underNode(before.parentId, id, (one) => now.nodes.find((item) => item.id === one)?.parentId)) return MODIFIED;
      }
      if (before.afterId !== null) {
        const previous = now.nodes.find((one) => one.id === before.afterId);
        if (
          previous === undefined ||
          previous.id === id ||
          previous.lineId !== before.lineId ||
          previous.parentId !== before.parentId
        ) {
          return MODIFIED;
        }
      }
      return revertible({ to: "planNodeMove", id, ...before });
    }
    case "planNodeFields": {
      /*
        同 `cardFields`：节点在，且这一笔写进去的每一格现在还是写进去时那个值；有一格被改过就整条撤不回（D56）。要写回的那个时间点
        现在不在时间轴上了也撤不回——写一个不存在的时间点，后端当场拒。
      */
      const node = now.nodes.find((one) => one.id === application.planNodeId);
      if (node === undefined) return MODIFIED;
      const { values: wrote, ...cells } = application.after;
      const current: Required<Omit<PlanNodeFieldsPatch, "values">> = { title: node.title, timePointId: node.timePointId };
      const unchanged = (Object.entries(cells) as [keyof typeof current, string | null][]).every(
        ([key, value]) => current[key] === value,
      );
      const back = application.before.timePointId;
      if (!unchanged || (back !== undefined && back !== null && !now.timeNodes.some((one) => one.id === back))) return MODIFIED;
      if (wrote !== undefined) {
        /*
          字段值那几格（C2 B 步），同 `card.field_values`（D56）：每一格**现在还是写进去的那个值**才撤（空值之间不分）；有一格被改过就整条
          不撤、一格都不动，点名是哪几格。还要写得回去：那几格还在节点**现在那条线**的模板里、要写回的值也还合那一格（会话那一层按线的
          模板收值，不合当场交回、后端 422）。
        */
        const template = now.lines.find((line) => line.id === node.lineId)?.fields ?? [];
        const ids = inTemplateOrder(Object.keys(wrote), template);
        // 字段名在哪条线的模板里都查不到（模板里删掉了）：不摆字段 id（作者认不出一串 ULID），说「已删掉的字段」。
        const nameOf = (fieldId: string) =>
          now.lines.flatMap((line) => line.fields ?? []).find((field) => field.id === fieldId)?.name ?? DELETED_FIELD;
        const touched = ids.filter((fieldId) => !sameValue((node.fieldValues ?? {})[fieldId], wrote[fieldId]));
        if (touched.length > 0) return modified(FIELD_VALUES_TOUCHED(touched.map(nameOf)));
        const restore = application.before.values ?? {};
        const homeless = ids.filter((fieldId) => {
          const def = template.find((field) => field.id === fieldId);
          return def === undefined || valueProblem(def, restore[fieldId] ?? emptyValue(def.type)) !== null;
        });
        if (homeless.length > 0) return modified(NODE_FIELD_VALUES_HOMELESS(homeless.map(nameOf)));
      }
      return revertible({ to: "planNodeFields", id: application.planNodeId, patch: application.before });
    }
    case "chapterRename": {
      // 判（第 1 类 ⑦）：章在，且**现名就是采纳那一刻写进去的那个**。作者后来自己又改过
      // 一个字，这一条就撤不回——一律「严格没变」才撤（D56），不做部分复原。
      const chapter = now.chapters.find((one) => one.id === application.chapterId);
      if (chapter === undefined || chapter.title !== application.after.title) return MODIFIED;
      // 采纳之前这一章没有名字（旧包迁移出来的空名）：写回去是空名，会话那一层不收、后端也不收（`renameChapter`
      // 头上那一段），按下去永远写不进去——判定这一层就说，不摆一颗按了必失败的「撤回」（fe-frozen 清点表）。
      if (normalizeChapterTitle(application.before.title) === "") return modified(CHAPTER_WAS_UNNAMED);
      return revertible({
        to: "chapterRename",
        chapterId: application.chapterId,
        title: application.before.title,
      });
    }
    case "materialEdit": {
      // 判（第 13 类 ⑦）：卡在，且**这一笔写进去的每一格现在还是写进去时那个值**。
      // 只比这几格，不比另一格——撤回要放回去的就是这几格，作者动过另一格不妨碍。
      // 这几格里有一格被改过就整条撤不回：一律「严格没变」才撤（D56），不做部分复原。
      const card = now.materials.find((one) => one.id === application.materialId);
      if (card === undefined) return MODIFIED;
      const unchanged = Object.entries(application.after).every(
        ([key, value]) => (card as Record<string, unknown>)[key] === value,
      );
      return unchanged
        ? revertible({
            to: "materialEdit",
            materialId: application.materialId,
            patch: application.before,
          })
        : MODIFIED;
    }
    case "cardFields": {
      // 同 `materialEdit`：卡在，且这一笔写进去的每一格现在还是写进去时那个值；有一格被改过就整条撤不回（D56）。别名那一格比整份（`sameCell`）。
      const card = cardIn(now, application.cardKind, application.cardId);
      if (card === undefined) return MODIFIED;
      const current = cardFieldsOfCard(card);
      const unchanged = (Object.keys(application.after) as (keyof CardFieldsPatch)[]).every((key) =>
        sameCell(current[key], application.after[key]),
      );
      if (!unchanged) return MODIFIED;
      // 撤回两端（E 单）：原来那两张概念卡得还在——`PATCH /relations` 核两端在，写回一张已经删掉的卡当场 422。
      const was = application.before;
      if (was.aId !== undefined && was.bId !== undefined && ![was.aId, was.bId].every((end) => now.concepts.some((one) => one.id === end))) {
        return modified(ENDS_GONE);
      }
      return revertible({
        to: "cardFields",
        cardKind: application.cardKind,
        id: application.cardId,
        patch: pickCardFields(was as Required<CardFieldsPatch>, Object.keys(was) as (keyof CardFieldsPatch)[]),
      });
    }
    case "cardFieldValues": {
      /*
        同 `card.fields`（D56）：卡在，且这一笔写的每一格在 `at` 那一刻**自己的那一行**还是写进去的那个值；有一格被改过（改了值、撤掉了
        那一行、在那一刻又清掉了）就整条撤不回，一格都不动，卡上点名是哪几格。比的是那一刻自己那一行，不是解析出来的值：作者在更早那一刻
        改了值不碍这一刻这一行——撤回动的只有这一行。最初那一份写空值就是删那一行，所以那里「没有那一行」等于写进去的空值。

        还要写得回去：那几格还在卡**现在的分类**里、要写回的值也还合那一格（后端按卡现在的分类收值，不合当场 422；会话那一层直接不发）。
      */
      const card = cardIn(now, application.cardKind, application.cardId);
      if (card === undefined) return MODIFIED;
      const key = application.at ?? INITIAL_VALUE_KEY;
      const fields = fieldsOfCategory(now.cardCategories ?? [], application.cardKind, card.type);
      // 点名照卡上那几格的先后（模板里的先后），同判定那一层摆的那几行。
      const ids = inTemplateOrder(Object.keys(application.after), fields);
      const nameOf = (fieldId: string) => fieldDefIn(now.cardCategories, application.cardKind, fieldId)?.name ?? fieldId;
      const touched = ids.filter((fieldId) => {
        const history = card.fieldValues?.[fieldId] ?? {};
        const own = Object.prototype.hasOwnProperty.call(history, key) ? history[key] : undefined;
        if (key !== INITIAL_VALUE_KEY && own === undefined) return true;
        return !sameValue(own, application.after[fieldId]);
      });
      if (touched.length > 0) return modified(FIELD_VALUES_TOUCHED(touched.map(nameOf)));

      const write: Record<string, FieldValue> = {};
      const unset: string[] = [];
      const homeless: string[] = [];
      for (const fieldId of ids) {
        const def = fields.find((field) => field.id === fieldId);
        if (def === undefined) {
          homeless.push(fieldId);
        } else if (application.hadOwnValues[fieldId]) {
          if (valueProblem(def, application.before[fieldId]) === null) write[fieldId] = application.before[fieldId];
          else homeless.push(fieldId);
        } else if (application.at === null) {
          write[fieldId] = emptyValue(def.type);
        } else {
          unset.push(fieldId);
        }
      }
      if (homeless.length > 0) return modified(FIELD_VALUES_HOMELESS(homeless.map(nameOf)));
      return revertible({
        to: "cardFieldValuesRestore",
        cardKind: application.cardKind,
        id: application.cardId,
        at: application.at,
        write,
        unset,
      });
    }
    // 改守则的一格（F 单）：那一格现在还是写进去的那一份才撤（正文折空白后比，同下面「加进写作守则」那一支），撤 = 写回采纳那一刻的。
    case "writingRuleEdit": {
      const rule = now.writingRules.find((one) => one.id === application.ruleId);
      if (rule === undefined) return MODIFIED;
      const same =
        application.after.text !== undefined
          ? foldSpaces(rule.text) === foldSpaces(application.after.text)
          : application.after.scope !== undefined
            ? sameScope(rule.scope, application.after.scope)
            : rule.enabled === application.after.enabled;
      return same
        ? revertible({ to: "writingRuleEdit", ruleId: rule.id, patch: { ...application.before }, updatedAt: application.updatedAt })
        : MODIFIED;
    }
    // 删守则（F 单）：那个 id 现在空着才撤，照记录六格原样建回来。
    case "writingRuleRemove":
      if (now.writingRules.some((one) => one.id === application.ruleId)) return MODIFIED;
      return revertible({
        to: "writingRuleRestore",
        ruleId: application.ruleId,
        text: application.text,
        enabled: application.enabled,
        createdAt: application.createdAt,
        updatedAt: application.updatedAt,
        sourceChangeItemId: application.sourceChangeItemId,
        scope: application.scope === undefined ? [] : [...application.scope],
      });
    // 改书名（F 单）：书名现在还是写进去的那一个才撤，撤 = 写回采纳那一刻的。
    case "workTitle":
      if (now.title === undefined || now.title !== application.after) return MODIFIED;
      return application.before.trim() === "" ? modified(WORK_WAS_UNNAMED) : revertible({ to: "workTitle", title: application.before });
    case "writingRuleAdd": {
      // 判（§5.2）：守则在、正文**折空白后**相等、而且仍启用。
      //
      // 折空白后比，不是原文 `===`：作者把一条守则重新断了行、或者在末尾多敲了个空格，
      // 那条规矩一个字没变，撤回该照样撤得回（§2.1 第 15 条）。而且服务端自己 `strip()`
      // 过一道——采纳时发的原文首尾有空白的话，读回来的那一份跟记录里的本来就不是同一个
      // 字符串，按原文比等于**一采纳就再也撤不回**。
      //
      // 停用了就不撤：那是作者在这条守则上做过的一次决定，删掉它等于把那次决定也抹了。
      const rule = now.writingRules.find((one) => one.id === application.ruleId);
      if (rule === undefined || !rule.enabled) return MODIFIED;
      return foldSpaces(rule.text) === foldSpaces(application.text)
        ? revertible({ to: "writingRuleRemove", ruleId: application.ruleId })
        : MODIFIED;
    }
    case "chapterAdd": {
      /*
       * 判（§5.2、`design.md` 第 3 类 ⑦）：章在；标题 / 正文 / 章纲 / 卷都还是采纳那一刻
       * 写进去的那一份；没钉时刻；**没有节拍**；**没有引用的任何一端落在这一章**。
       *
       * **位置不比**（第 3 类 ⑦ 最后一句「只删这一章，兄弟会压实」）：作者在它前面插了一章
       * 不妨碍把它删掉。这一点和下面 `materialAdd` 要比 `afterId` 不一样，那一条的理由写在
       * 它自己那一支上——**两张表的规格就是这么写的，不是这里漏了一句。**
       *
       * 正文取的是 `chapterTexts`——**屏幕上那一份**（含还没落盘的草稿）。拿落盘的那一份去
       * 比，作者刚敲进去的几个字会被当成「没变过」，于是一章带着新字被撤回删掉。
       */
      const id = application.chapterId;
      const chapter = now.chapters.find((one) => one.id === id);
      if (
        chapter === undefined ||
        chapter.title !== application.title ||
        chapter.volumeId !== application.volumeId ||
        chapter.outline !== application.outline ||
        chapter.timePointId !== null ||
        now.chapterTexts[id] !== application.text
      ) {
        return MODIFIED;
      }
      /*
       * 删掉它时级联必须为空（D58，同 `timePointAdd` / `planNodeAdd`）：这一章底下没有节拍，
       * 也没有任何一条引用的两端落在它上面。
       *
       * **两端都要看。** 只看 `from` 那一头的话，一条指**进**这一章的引用会被漏掉，章删下去
       * 就剩一条指向空处的引用——`delete_chapter` 那一侧是显式删 `text_ref` 的，但判定这一层
       * 要的是「级联为空才撤」，不是「反正后端会清」。
       */
      const attached =
        chapter.beats.length > 0 ||
        now.nodes.some((one) =>
          one.textRefs.some(
            (ref) => ref.from.chapterId === id || ref.to.chapterId === id,
          ),
        );
      return attached ? MODIFIED : revertible({ to: "chapterRemove", id });
    }
    case "materialAdd": {
      /*
       * 判（§5.2，§2 表第 14 行）：卡在；标题 / 正文 / 使用提示**三格**都还是记录里那一份。
       *
       * **「排在谁后面」不比**，和「新添一章」的「位置不比」对齐（CONTROL 2026-09-17 裁决；
       * 两处原来写的都是「四格全等」，划线留痕在 §2 表第 14 行与 §5.2）。理由：别人在它前后
       * 插一张卡就会改掉它的 `afterId`，而**删掉它不会误伤任何东西**——参考资料没有级联可查，
       * 位置也不是这一笔写下去的内容。比位置只会让一条本来好好的撤回莫名其妙撤不回。
       *
       * 记录里 `afterId` 那一格**照旧记**（合同的键集合含它，后端采纳绑定也比它），只是撤回
       * 不拿它当判据：记下来是为了说清这一笔当时落在哪儿，不是为了回头逐字对。
       */
      const id = application.materialId;
      const card = now.materials.find((one) => one.id === id);
      if (
        card === undefined ||
        card.title !== application.title ||
        card.body !== application.body ||
        card.useWhen !== application.useWhen
      ) {
        return MODIFIED;
      }
      return revertible({ to: "materialRemove", materialId: id });
    }
    case "cardAdd": {
      /*
       * 判（§5.2）：卡在；**标题 / 类型 / 描述 / 在场区间两头**都还是记录里那一份；
       * 作者没在这张卡上另写过东西（快照 / 别名一律为空；~~称谓~~ 10-06 删了）；**没有任何一条关系卡
       * 的一端落在它身上**。
       *
       * **快照、别名（~~、称谓~~）也要问，这不是多查**：`session.deleteConcept` 把这张卡整个
       * 删掉，那两样跟着一起没。它们不在 `description` 那一格里（快照是按时刻分版的另一
       * 份，别名直接挂在卡上），只比 `description` 的话，作者在「入司夜」那一刻写
       * 的一段描述会被一次撤回安静地带走——D56 说的「改过一个字就撤不回」，说的正是这个。
       *
       * **关系那一道是级联，比上面几道更要紧**（D58，同删章那一道）：`deleteConcept` 会
       * **连带删掉**两端里有它的每一条关系卡，而且那是作者自己点删除时会看见确认框的
       * 一次级联。撤回这条路上没有那个框（撤回那一层已经问过一次了），所以这一层必须
       * 要求级联为空才给得出「撤回」那颗按钮——不查的话，撤回一条「新建设定卡」会顺手
       * 删掉作者后来建的几条关系，不报错、不留痕。
       *
       * **`afterId` 不比**：设定卡没有顺序这一维（理由写在 `ChangeApply` 的 `cardAdd`
       * 抬头），记录里那一格恒 `null`，没有可比的东西。
       */
      const id = application.cardId;
      const card = now.concepts.find((one) => one.id === id);
      if (
        card === undefined ||
        card.title !== application.title ||
        card.type !== application.cardType ||
        card.description !== application.description ||
        card.existsFrom !== application.existsFrom ||
        card.existsUntil !== application.existsUntil ||
        Object.keys(card.snapshots).length > 0 ||
        card.aliases.length > 0 ||
        !newCardValuesUntouched(card, item.payload)
        // ~~`|| card.addressForms.length > 0`~~：称谓那一格作者 10-06 删了。
      ) {
        return MODIFIED;
      }
      const attached = now.relations.some((one) => one.aId === id || one.bId === id);
      return attached ? MODIFIED : revertible({ to: "cardRemove", cardId: id });
    }
    case "beatAdd": {
      /*
       * 判（§5.2，`design.md` 第 7 类 ⑦）：节拍在、**还在原来那一章**；节拍名 / 范围两格 /
       * 颜色 / 跟着正文长都还是记录里那一份；**没有任何引用的一端是它**。
       *
       * **位置不比**，和 S3 那两条「新添」的裁决对齐：别人在它前面插一个节拍会改掉它的
       * `afterId`，而删掉它不会误伤任何东西——节拍删了，同章后面几个自己压实。合同那一句
       * 本来就只列了「标题、范围两格、颜色、tailFollowing」，§5.2 的「五格」数的是这五格。
       *
       * **范围也要比**，而且是屏幕上那一份：作者在它前面敲了字，范围跟着挪了，这一条就撤不回
       * ——一律「严格没变」才撤（D56）。它要是正跟着正文长（作者在文末接着写），范围一长就
       * 撤不回了：那面旗本来就是这个意思，不是这里漏了一句。
       */
      const id = application.beatId;
      const holder = now.chapters.find((chapter) => chapter.beats.some((one) => one.id === id));
      const beat = holder?.beats.find((one) => one.id === id);
      if (
        holder === undefined ||
        beat === undefined ||
        holder.id !== application.chapterId ||
        beat.title !== application.title ||
        (beat.range?.start ?? null) !== application.rangeStart ||
        (beat.range?.end ?? null) !== application.rangeEnd ||
        beat.color !== application.color ||
        beat.tailFollowing !== application.tailFollowing
      ) {
        return MODIFIED;
      }
      /*
       * 删掉它时级联必须为空（D58）：**没有任何一条引用的两端落在这个节拍上**。
       *
       * 这一道比删章那一道更要紧：`delete_beat` **不动引用**（合同第 7 类 ⑦），不查的话
       * 删下去就剩一条 `beatId` 指向空处的引用——没有东西会清它，也没有东西会报错。
       */
      const referenced = now.nodes.some((node) =>
        node.textRefs.some((ref) => ref.from.beatId === id || ref.to.beatId === id),
      );
      return referenced ? MODIFIED : revertible({ to: "beatRemove", id });
    }
    case "beatRange": {
      /*
       * 判（§5.1，`design.md` 第 10 类 ⑦）：节拍在；现范围 == `after`，**两头都比**——只比
       * 起点，一条「作者后来又把末端拖过」的会被当成没动过，撤回就把作者拖的那一下抹了；
       * `before` 非空时，它**仍落得下**（在本章屏幕上那份正文里、不压到本章别的节拍）。
       *
       * 所属章从当前作品按 `beatId` 查（记录里没有 `chapterId`）。
       */
      const id = application.beatId;
      const holder = now.chapters.find((chapter) => chapter.beats.some((one) => one.id === id));
      const beat = holder?.beats.find((one) => one.id === id);
      if (holder === undefined || beat === undefined) return MODIFIED;
      if (
        (beat.range?.start ?? null) !== application.after.rangeStart ||
        (beat.range?.end ?? null) !== application.after.rangeEnd
      ) {
        return MODIFIED;
      }
      const { rangeStart, rangeEnd } = application.before;
      if (rangeStart !== null && rangeEnd !== null) {
        const fits = rangeFits(now.chapterTexts[holder.id], rangeStart, rangeEnd);
        const overlaps = holder.beats.some(
          (other) =>
            other.id !== id &&
            other.range !== null &&
            rangeStart < other.range.end &&
            other.range.start < rangeEnd,
        );
        if (!fits || overlaps) return MODIFIED;
      }
      return revertible({ to: "beatRange", beatId: id, rangeStart, rangeEnd });
    }
    case "chapterMove": {
      /*
       * 判（§5.1，§2 表第 2 行）：章在、现在的卷就是 `after.volumeId`、**目标组现在的顺序逐个等于
       * `after.siblings`**；跨组时**原来那一组现在的顺序也逐个等于 `before.siblings` 去掉它**。
       * 一律「严格没变」才撤（D56）：采纳之后同组里别的章又挪过，写回 `before` 就把作者那一下抹了。
       *
       * 原来那一卷（非空时）得还在，同 `timePointMove` 查原上级：卷删了，原组那一串空着也比得上，
       * 写回去是往一个不存在的卷里放章。
       *
       * 写回走同一个入口：`afterId` 取 `before.siblings` 上它前面那一章。现状两组都严格等于记录，
       * 所以「拿掉它、插在那一章后面」拼出来的正好是 `before.siblings`。
       */
      const id = application.chapterId;
      const { before, after } = application;
      const chapter = now.chapters.find((one) => one.id === id);
      if (chapter === undefined || chapter.volumeId !== after.volumeId) return MODIFIED;
      if (before.volumeId !== null && !now.volumes.some((one) => one.id === before.volumeId)) {
        return MODIFIED;
      }
      if (!sameList(ids(chapterSiblings(now.chapters, after.volumeId)), after.siblings)) {
        return MODIFIED;
      }
      if (
        before.volumeId !== after.volumeId &&
        !sameList(
          ids(chapterSiblings(now.chapters, before.volumeId)),
          before.siblings.filter((one) => one !== id),
        )
      ) {
        return MODIFIED;
      }
      return revertible({
        to: "chapterMove",
        chapterId: id,
        volumeId: before.volumeId,
        afterId: previousOf(before.siblings, id),
      });
    }
    case "beatMove": {
      /*
       * 判（§5.1，§2 表第 9 行）：章在、**本章现在的顺序逐个等于 `after.siblings`**——整串比，不是只看
       * 它自己在第几个、前面是谁：采纳之后作者把别的两个节拍对调了，它的位置一格没动，写回 `before`
       * 就把那一下对调抹了。节拍被挪去了别章，本章那一串里没有它，同样比不上。
       *
       * 写回走同一个入口：`afterId` 取 `before.siblings` 上它前面那一个（理由同 `chapterMove`）。
       */
      const id = application.beatId;
      const chapter = now.chapters.find((one) => one.id === application.chapterId);
      if (chapter === undefined) return MODIFIED;
      const order = ids([...chapter.beats].sort((a, b) => a.position - b.position));
      if (!sameList(order, application.after.siblings)) return MODIFIED;
      return revertible({
        to: "beatMove",
        beatId: id,
        chapterId: application.chapterId,
        afterId: previousOf(application.before.siblings, id),
      });
    }
    /*
     * 对应正文那两类（删那一类在下面墓碑那一组里）。一律「严格没变」才撤（D56）：
     * - 加：那一段还在，五格逐个等于记录 → 删掉它（不要墓碑：这是撤回，不是一条提议）；
     * - 改：那一段还在，五格逐个等于 `after` → 整段写回 `before`。
     * 作者之后拖过两端、换过对应时间，就是「已经修改，无法撤回」。
     */
    case "planNodeRefAdd": {
      const ref = now.nodes.find((one) => one.id === application.nodeId)?.textRefs.find((one) => one.id === application.refId);
      return ref !== undefined && sameRefCells(refCells(ref, ref.timePointId), application)
        ? revertible({ to: "planNodeRefRemove", nodeId: application.nodeId, refId: application.refId })
        : MODIFIED;
    }
    case "planNodeRefUpdate": {
      const ref = now.nodes.find((one) => one.id === application.nodeId)?.textRefs.find((one) => one.id === application.refId);
      return ref !== undefined && sameRefCells(refCells(ref, ref.timePointId), application.after)
        ? revertible({
            to: "planNodeRefUpdate",
            nodeId: application.nodeId,
            refId: application.refId,
            span: spanOfCells(application.before),
            timePointId: application.before.timePointId,
          })
        : MODIFIED;
    }
    case "timePointRemove":
    case "planNodeRemove":
    case "relationRemove":
    case "conceptRemove":
    case "chapterRemove":
    case "beatRemove":
    case "planNodeRefRemove": {
      if (tombstone === null || tombstone.kind !== application.kind || tombstone.targetId !== application.targetId) {
        return MODIFIED;
      }
      const judge: (now: UndoWork, payload: Record<string, unknown>) => boolean = {
        timePointRemove: undoTimePointRemove,
        planNodeRemove: undoPlanNodeRemove,
        relationRemove: (held: UndoWork, payload: Record<string, unknown>) => undoRelationRemove(held, payload),
        // 删概念卡（E 单）：卡、连带的关系卡都还空着、那几刻都还在，才交给复原接口整套放回（后端 `validate_concept` 在事务里再判一遍）。
        conceptRemove: undoConceptRemove,
        chapterRemove: undoChapterRemove,
        beatRemove: undoBeatRemove,
        planNodeRefRemove: undoTextRefRemove,
      }[application.kind];
      return judge(now, tombstone.payload) ? revertible({ to: "restoreRemoved", itemId: item.id }) : MODIFIED;
    }
    /*
     * 拆分两类（§5.4）：拿本地现状和 `application.after` **逐字**比一遍决定亮不亮「撤回」，准的是后端那一道
     * （`restore-structure` 在事务里按同样的参与者再取一次、再比一次）。参与者照后端：章类是 `after.chapters` 的 id，
     * 节拍类是 `after.chapterId` 这一章里的 `[beatId, newBeatId]`。采纳之后新章加了个节拍、正文改了一个字、引用
     * 挪了一处，结构就不等——「已经修改，无法撤回」。
     */
    case "chapterSplit": {
      const current = chapterStructureNow(now, ids(application.after.chapters));
      return current !== null && sameStructure(current, application.after)
        ? revertible({ to: "restoreStructure", itemId: item.id, after: application.after })
        : MODIFIED;
    }
    case "beatSplit": {
      const current = beatStructureNow(now, application.after.chapterId, [
        application.beatId,
        application.newBeatId,
      ]);
      return current !== null && sameStructure(current, application.after)
        ? revertible({ to: "restoreStructure", itemId: item.id, after: application.after })
        : MODIFIED;
    }
    /*
     * 合并两类（§5.4，照后端 `restore_chapter_merge` / `restore_beat_merge` 的**两道**）：
     *
     * 1. 留下的那一个现在的结构 == `application.after`（章类取 `[keepChapterId]`，节拍类取 `after.chapterId` 这一章里的
     *    `[keepBeatId]`）——采纳之后保留章加了个节拍、正文改了一个字、引用挪了一处，就不等；
     * 2. **被并掉的那几个本地都不存在**（章全书找、节拍全书找）。撤回要把它们照原 id 插回去，本地又有了同 id 的一个，
     *    插回去就撞上；而它要是落在别的卷 / 别的章里，第 1 道的结构一个字都不变，拦不住。
     */
    case "chapterMerge": {
      const keptNow = chapterStructureNow(now, [application.keepChapterId]);
      const keptSame = keptNow !== null && sameStructure(keptNow, application.after);
      const kept = new Set(ids(application.after.chapters));
      const merged = ids(application.before.chapters).filter((id) => !kept.has(id));
      const mergedGone = merged.every((id) => !now.chapters.some((chapter) => chapter.id === id));
      return keptSame && mergedGone
        ? revertible({ to: "restoreStructure", itemId: item.id, after: application.after })
        : MODIFIED;
    }
    case "beatMerge": {
      const keptBeatsNow = beatStructureNow(now, application.after.chapterId, [application.keepBeatId]);
      const keptBeatsSame = keptBeatsNow !== null && sameStructure(keptBeatsNow, application.after);
      const mergedBeats = application.beatIds.filter((id) => id !== application.keepBeatId);
      const mergedBeatsGone = mergedBeats.every(
        (id) => !now.chapters.some((chapter) => chapter.beats.some((beat) => beat.id === id)),
      );
      return keptBeatsSame && mergedBeatsGone
        ? revertible({ to: "restoreStructure", itemId: item.id, after: application.after })
        : MODIFIED;
    }
    /*
     * 提议卡 fe-newkinds 的十类（be 接口说明 §2 撤回那一列）。一律「严格没变」才撤（D56）；撤回会连带删掉作者后来挂上去的
     * 东西、或者那一组成员变了的，说出为什么（`modified(why)`）。
     */
    case "chapterOutline": {
      const chapter = now.chapters.find((one) => one.id === application.chapterId);
      return chapter !== undefined && chapter.outline === application.after
        ? revertible({ to: "chapterOutline", chapterId: application.chapterId, outline: application.before })
        : MODIFIED;
    }
    case "volumeOutline": {
      const volume = now.volumes.find((one) => one.id === application.volumeId);
      return volume !== undefined && volume.outline === application.after
        ? revertible({ to: "volumeOutline", volumeId: application.volumeId, outline: application.before })
        : MODIFIED;
    }
    case "storyLineAdd": {
      const line = now.lines.find((one) => one.id === application.lineId);
      if (line === undefined || line.title !== application.title || line.color !== application.color) return MODIFIED;
      /*
        作用描述、节点模板（C2 B 步）：删线连这两样一起删，所以同名字、颜色——还是提议里那一份才撤（D56）。采纳记录里没有这两格（合同
        `storyLineAdd` 的键集合没有），比的是提议；老提议没有，就是空串、空表（作者后来给这条线写了描述、设了模板，也是改过）。
      */
      const proposed = isRecord(item.payload) ? item.payload : {};
      if (
        (line.description ?? "") !== (str(proposed, "description") ?? "") ||
        !sameTemplate(line.fields ?? [], templateSide(proposed["fields"]) ?? [])
      ) {
        return MODIFIED;
      }
      // `DELETE /story-lines/{id}` 会连线下的节点一起删：挂上了就撤不回（be 接口说明 §2）。
      const nodes = now.nodes.filter((node) => node.lineId === line.id).length;
      return nodes > 0 ? modified(LINE_ADD_HAS_NODES(nodes)) : revertible({ to: "storyLineRemove", id: line.id });
    }
    case "storyLineRename": {
      const line = now.lines.find((one) => one.id === application.lineId);
      return line !== undefined && line.title === application.after.title
        ? revertible({ to: "storyLineRename", id: line.id, title: application.before.title })
        : MODIFIED;
    }
    case "storyLineMove":
      return undoOrder(
        application.lineId,
        application.before.siblings,
        application.after.siblings,
        ids(byPosition(now.lines)),
        "故事线",
        (afterId) => ({ to: "storyLineMove", id: application.lineId, afterId }),
      );
    case "storyLineRemove": {
      // 重建要那个 id 还空着、那一格还插得进去（后端 `_insert_at`：0 ≤ position ≤ 现有几条）。
      if (now.lines.some((one) => one.id === application.lineId)) return MODIFIED;
      if (application.position > now.lines.length) return MODIFIED;
      return revertible({
        to: "storyLineRestore",
        id: application.lineId,
        position: application.position,
        title: application.title,
        color: application.color,
        // 新形状连作用描述、节点模板一起建回来（C2 B 步）；老形状没有这两格就不带。
        ...(application.description === undefined ? {} : { description: application.description }),
        ...(application.fields === undefined ? {} : { fields: application.fields.map(copyField) }),
      });
    }
    case "storyLineSettings":
      return undoLineSettings(application, now);
    case "noteAdd":
    case "noteEdit":
    case "noteMove":
    case "noteRemove":
    case "noteFolderAdd":
    case "noteFolderRename":
    case "noteFolderMove":
    case "noteFolderRemove":
      return undoNote(application, now);
    case "volumeAdd": {
      const volume = now.volumes.find((one) => one.id === application.volumeId);
      if (volume === undefined || volume.title !== application.title || volume.outline !== application.outline) {
        return MODIFIED;
      }
      // 后端只删空卷（`delete_volume`）：卷里有章了就撤不回（be 接口说明 §2）。
      const chapters = now.chapters.filter((chapter) => chapter.volumeId === volume.id).length;
      return chapters > 0
        ? modified(VOLUME_ADD_HAS_CHAPTERS(chapters))
        : revertible({ to: "volumeRemove", volumeId: volume.id });
    }
    case "volumeRename": {
      const volume = now.volumes.find((one) => one.id === application.volumeId);
      return volume !== undefined && volume.title === application.after.title
        ? revertible({ to: "volumeRename", volumeId: volume.id, title: application.before.title })
        : MODIFIED;
    }
    case "volumeMove":
      return undoOrder(
        application.volumeId,
        application.before.siblings,
        application.after.siblings,
        ids(byPosition(now.volumes)),
        "卷",
        (afterId) => ({ to: "volumeMove", volumeId: application.volumeId, afterId }),
      );
    case "volumeRemove": {
      if (now.volumes.some((one) => one.id === application.volumeId)) return MODIFIED;
      if (application.position > now.volumes.length) return MODIFIED;
      return revertible({
        to: "volumeRestore",
        volumeId: application.volumeId,
        position: application.position,
        title: application.title,
        outline: application.outline,
      });
    }
    /*
     * 设定卡的分类那五类（D）。一律「严格没变」才撤（D56），撤回会连带动到作者后来的东西、或者名字撞上的，说出为什么（同故事线那五类）。
     */
    case "cardCategoryAdd": {
      const category = categoryById(now.cardCategories, application.categoryId);
      if (category === undefined || category.name !== application.name) return MODIFIED;
      /*
        描述、正文模板、字段表：删分类连这几样一起删，所以同名字——还是提议里那一份才撤（D56）。采纳记录里没有这几格（合同 `cardCategoryAdd` 的
        键集合没有），比的是提议（同 `storyLineAdd`）：作者后来在左栏给它写了描述、改了模板或字段，就是改过。
      */
      const proposed = isRecord(item.payload) ? item.payload : {};
      if (
        category.description !== (str(proposed, "description") ?? "") ||
        category.template !== (str(proposed, "template") ?? "") ||
        !sameTemplate(category.fields, templateSide(proposed["fields"]) ?? [])
      ) {
        return MODIFIED;
      }
      // `DELETE /card-categories/{id}` 会把用它的卡改成未分类：有卡用它了就撤不回。
      const cards = (category.kind === "concept" ? now.concepts : now.relations).filter((card) => card.type === category.name).length;
      return cards > 0 ? modified(CATEGORY_ADD_HAS_CARDS(cards)) : revertible({ to: "cardCategoryRemove", id: category.id });
    }
    case "cardCategoryRename": {
      const category = categoryById(now.cardCategories, application.categoryId);
      if (category === undefined || category.name !== application.after.name) return MODIFIED;
      // 同一类里后来又有了一个叫旧名的（作者建的、建卡时自动加的）：改回去会撞名（后端 409）。
      if (categoryGroup(now.cardCategories, category.kind).some((one) => one.id !== category.id && one.name === application.before.name)) {
        return modified(CATEGORY_UNDO_NAME_TAKEN(category.kind, application.before.name));
      }
      return revertible({ to: "cardCategoryRename", id: category.id, name: application.before.name });
    }
    case "cardCategoryMove": {
      const category = categoryById(now.cardCategories, application.categoryId);
      if (category === undefined) return MODIFIED;
      return undoOrder(
        category.id,
        application.before.siblings,
        application.after.siblings,
        ids(categoryGroup(now.cardCategories, category.kind)),
        "分类",
        (afterId) => ({ to: "cardCategoryMove", id: category.id, afterId }),
      );
    }
    case "cardCategoryRemove": {
      // 重建要那个 id 还空着、同一类里没有同名的（后端 409）、那一格还插得进去（0 ≤ position ≤ 这一类现有几个）。
      if (categoryById(now.cardCategories, application.categoryId) !== undefined) return MODIFIED;
      const group = categoryGroup(now.cardCategories, application.cardKind);
      if (group.some((one) => one.name === application.name)) {
        return modified(CATEGORY_UNDO_NAME_TAKEN(application.cardKind, application.name));
      }
      if (application.position > group.length) return MODIFIED;
      return revertible({
        to: "cardCategoryRestore",
        id: application.categoryId,
        cardKind: application.cardKind,
        position: application.position,
        name: application.name,
        description: application.description,
        template: application.template,
        fields: application.fields.map(copyField),
      });
    }
    case "cardCategorySettings":
      return undoCategorySettings(application, now);
    // 新建时间轴分组（H 单）：还在、名字没改过、里面还空着才撤（撤 = 删掉它，同撤回新建时间点；删分组连里面的一起删，不能顺手删作者后来放进去的）。
    case "timeFolderAdd": {
      const folder = now.timeNodes.find((one) => one.id === application.folderId);
      if (folder === undefined || folder.title !== application.title) return MODIFIED;
      const inside = now.timeNodes.filter((one) => one.parentId === folder.id).length;
      return inside > 0 ? modified(TIME_FOLDER_ADD_NOT_EMPTY(inside)) : revertible({ to: "timePointRemove", id: folder.id });
    }
    /*
      解散时间轴分组（H 单）：照记录在原处把分组建回来、里面那几个按原先后放回去（`timeFolderRegroup` → 后端 regroup，一个事务）。前提：那个 id
      现在空着；那几个现在都在原来那一层、从原来那一格起连着、先后没变——作者后来挪过它们，层级就回不去了，说出来。
    */
    case "timeFolderDissolve": {
      if (now.timeNodes.some((one) => one.id === application.folderId)) return MODIFIED;
      const layer = ids(byPosition(now.timeNodes.filter((one) => one.parentId === application.parentId)));
      const run = layer.slice(application.position, application.position + application.childIds.length);
      if (!sameList(run, application.childIds)) return modified(TIME_FOLDER_REGROUP_MOVED);
      return revertible({
        to: "timeFolderRegroup",
        folderId: application.folderId,
        parentId: application.parentId,
        position: application.position,
        title: application.title,
        description: application.description,
        childIds: [...application.childIds],
      });
    }
    // 改节拍的一格（H 单）：那一格现在还是写进去的那一份才撤，撤 = 写回采纳那一刻的（D56）。
    case "beatFields": {
      const beat = now.chapters.flatMap((chapter) => chapter.beats).find((one) => one.id === application.beatId);
      const key = Object.keys(application.after)[0] as keyof BeatFieldsPatch;
      return beat !== undefined && beat[key] === application.after[key]
        ? revertible({ to: "beatFields", beatId: beat.id, patch: { ...application.before } })
        : MODIFIED;
    }
    // 参考资料挪 / 删（H 单），同卷那两支：挪回去要全书那一串和写完之后一样；删掉的照记录原样建回来（同 id、四格、同位置）。
    case "materialMove":
      return undoOrder(
        application.materialId,
        application.before.siblings,
        application.after.siblings,
        ids(byPosition(now.materials)),
        "参考资料",
        (afterId) => ({ to: "materialMove", materialId: application.materialId, afterId }),
      );
    case "materialRemove": {
      if (now.materials.some((one) => one.id === application.materialId)) return MODIFIED;
      if (application.position > now.materials.length) return MODIFIED;
      return revertible({
        to: "materialRestore",
        materialId: application.materialId,
        position: application.position,
        title: application.title,
        body: application.body,
        useWhen: application.useWhen,
      });
    }
  }
}

export const NOTE_FOLDER_GONE = "原来那个文件夹已经不在了，放不回去";
export const NOTE_FOLDER_ADD_NOT_EMPTY = (notes: number, folders: number): string =>
  `这个文件夹里现在有 ${folderHolds(notes, folders)}，撤回会把它们一起删掉；先把里面的挪走，再来撤回`;
export const NOTE_FOLDER_LOOP = "原来的上级文件夹现在挂在它底下，挪回去会套成一个圈";

type NoteApplication = Extract<
  Application,
  {
    kind:
      | "noteAdd"
      | "noteEdit"
      | "noteMove"
      | "noteRemove"
      | "noteFolderAdd"
      | "noteFolderRename"
      | "noteFolderMove"
      | "noteFolderRemove";
  }
>;

/**
 * 撤回笔记那 8 类（G 单）。规矩同线、卷那几类：采纳之后作者又动过那一处（正文不是写进去的那一份、文件夹不在原处）→ 撤不回（D56）；
 * 放回去要的那个文件夹（原来所在的 / 原来的上级）已经删掉了 → 说一句为什么撤不回，不往一个不存在的文件夹里放。
 *
 * - 删文件夹只删空的（后端删文件夹连里面的一起删，撤回不能顺手删掉作者后来放进去的东西）。
 * - 挪文件夹回原上级前查一遍：原上级现在是不是挂在它底下（作者后来挪的），是就套成圈了，后端会拒。
 */
function undoNote(application: NoteApplication, now: UndoWork): UndoVerdict {
  if (now.notes === undefined || now.noteFolders === undefined) return MODIFIED;
  const notes = now.notes;
  const folders = now.noteFolders;
  const folderThere = (id: string | null) => id === null || folders.some((one) => one.id === id);
  const note = (id: string) => notes.find((one) => one.id === id);
  const folder = (id: string) => folders.find((one) => one.id === id);
  switch (application.kind) {
    case "noteAdd": {
      const one = note(application.noteId);
      return one !== undefined && one.body === application.body
        ? revertible({ to: "noteRemove", noteId: one.id })
        : MODIFIED;
    }
    case "noteEdit": {
      const one = note(application.noteId);
      return one !== undefined && one.body === application.after.body
        ? revertible({ to: "noteEdit", noteId: one.id, body: application.before.body, updatedAt: application.updatedAt })
        : MODIFIED;
    }
    case "noteMove": {
      const one = note(application.noteId);
      if (one === undefined || one.folderId !== application.after.folderId) return MODIFIED;
      if (!folderThere(application.before.folderId)) return modified(NOTE_FOLDER_GONE);
      return revertible({ to: "noteMove", noteId: one.id, folderId: application.before.folderId });
    }
    case "noteRemove": {
      if (note(application.noteId) !== undefined) return MODIFIED;
      if (!folderThere(application.folderId)) return modified(NOTE_FOLDER_GONE);
      return revertible({
        to: "noteRestore",
        noteId: application.noteId,
        body: application.body,
        folderId: application.folderId,
        createdAt: application.createdAt,
        updatedAt: application.updatedAt,
      });
    }
    case "noteFolderAdd": {
      const one = folder(application.folderId);
      if (one === undefined || one.title !== application.title) return MODIFIED;
      const inNotes = notes.filter((n) => n.folderId === one.id).length;
      const inFolders = folders.filter((f) => f.parentId === one.id).length;
      if (inNotes > 0 || inFolders > 0) return modified(NOTE_FOLDER_ADD_NOT_EMPTY(inNotes, inFolders));
      return revertible({ to: "noteFolderRemove", folderId: one.id });
    }
    case "noteFolderRename": {
      const one = folder(application.folderId);
      return one !== undefined && one.title === application.after.title
        ? revertible({ to: "noteFolderRename", folderId: one.id, title: application.before.title })
        : MODIFIED;
    }
    case "noteFolderMove": {
      const one = folder(application.folderId);
      if (one === undefined || one.parentId !== application.after.parentId) return MODIFIED;
      const back = application.before.parentId;
      if (!folderThere(back)) return modified(NOTE_FOLDER_GONE);
      // 从原上级往上走，走到它自己就是套圈（作者后来把原上级挪进了它底下）。最多走文件夹那么多步：数据里万一已经有圈也停得下来。
      let at = back;
      for (let step = 0; at !== null && step <= folders.length; step += 1) {
        if (at === one.id) return modified(NOTE_FOLDER_LOOP);
        at = folder(at)?.parentId ?? null;
      }
      return revertible({ to: "noteFolderMove", folderId: one.id, parentId: back });
    }
    case "noteFolderRemove": {
      if (folder(application.folderId) !== undefined) return MODIFIED;
      if (!folderThere(application.parentId)) return modified(NOTE_FOLDER_GONE);
      return revertible({
        to: "noteFolderAdd",
        folderId: application.folderId,
        title: application.title,
        parentId: application.parentId,
      });
    }
  }
}

/** 撤回「分类新增」撤不回时那一句：删这个分类会把后来挂上的卡变成未分类。 */
export const CATEGORY_ADD_HAS_CARDS = (count: number): string =>
  `这个分类已经有 ${count} 张卡在用了，撤回要删掉这个分类、这几张卡会变成未分类，所以不能撤回`;
/** 撤回「分类修改」「分类删除」撤不回时那一句：同一类里后来又有了这个名字。 */
export const CATEGORY_UNDO_NAME_TAKEN = (kind: CardKind, name: string): string =>
  `${CATEGORY_KIND_WORD[kind]}里现在已经有叫「${name}」的了，同一类里分类名不能重，所以不能撤回`;
/** 撤回「改分类的字段表」撤不回时那一句：撤回会去掉采纳时新加的那几格，可卡上现在填着值。 */
export const CATEGORY_FIELDS_UNDO_DROPS = (names: readonly string[]): string =>
  `撤回会去掉${names.map((name) => `「${name}」`).join("、")}这几格，可卡上现在填着值，撤回会把这些值一起清掉，所以不能撤回`;

/**
 * 撤回一条「改分类的设置」（D56 那一套，同 `undoLineSettings`）：
 *
 * - 分类在，而且记录写下的那一样（描述 / 正文模板 / 字段表）**现在还是 `after`**——作者后来又改过就整条不撤，说清是哪一样。
 * - 字段表撤回 = 写回 `before` 那一份，会去掉 `after` 里新加的字段（和新加的选项）：那几格**现在**在哪张卡上有值，就整条不撤、说清哪几格——不悄悄
 *   丢值。判法就是「从 `after` 换回 `before` 会清掉什么」（`cardValuesDropped`，这一类全部卡、各时间点都算）。
 * - 撤得了：写回 `before`，再把 `droppedValues` 里那几格写回去——只写卡还在、**还在这个分类里**（写值按卡现在的分类校验）、那一格**现在还是采纳
 *   留下的样子**的那几格（删掉的字段 / 单选删掉的选项那一格没有了；多选是去掉那一项之后的样子）。作者后来自己填过的那一格不碰（那是作者的值）。
 */
function undoCategorySettings(application: Application & { kind: "cardCategorySettings" }, now: UndoWork): UndoVerdict {
  const category = categoryById(now.cardCategories, application.categoryId);
  if (category === undefined) return MODIFIED;
  const { before, after } = application;
  const touched = [
    ...(after.description !== undefined && category.description !== after.description ? [CATEGORY_DESCRIPTION_LABEL] : []),
    ...(after.template !== undefined && category.template !== after.template ? [CATEGORY_TEMPLATE_LABEL] : []),
    ...(after.fields !== undefined && !sameTemplate(category.fields, after.fields) ? [CATEGORY_FIELD_LABEL] : []),
  ];
  if (touched.length > 0) return modified(LINE_SETTINGS_TOUCHED(touched));

  const restore: CardValuesRestore[] = [];
  if (after.fields !== undefined && before.fields !== undefined) {
    const back = before.fields;
    const cards = category.kind === "concept" ? now.concepts : now.relations;
    const losing = cardValuesDropped(cards, category.kind, after.fields, back);
    if (losing.length > 0) {
      const lost = new Set(losing.map((one) => one.fieldId));
      return modified(CATEGORY_FIELDS_UNDO_DROPS(after.fields.filter((field) => lost.has(field.id)).map((field) => field.name)));
    }
    const groups = new Map<string, CardValuesRestore>();
    for (const drop of application.droppedValues) {
      const card = drop.cardKind === category.kind ? cards.find((one) => one.id === drop.cardId) : undefined;
      if (card === undefined || card.type !== category.name) continue;
      const def = back.find((field) => field.id === drop.fieldId);
      if (def === undefined || valueProblem(def, drop.value) !== null) continue;
      const at = drop.timePointId ?? INITIAL_VALUE_KEY;
      // 采纳留下的那一格长什么样：照同一条规矩（`droppedFieldValues`）把原来的值从 `before` 换到 `after`。没有那一行（删掉的字段、单选删掉的选项）是 `undefined`。
      const left = droppedFieldValues({ [drop.fieldId]: { [at]: drop.value } }, back, after.fields)[drop.fieldId]?.[at];
      const current = (card.fieldValues ?? {})[drop.fieldId]?.[at];
      if (left === undefined ? current !== undefined : current === undefined || !sameValue(current, left)) continue;
      const key = `${drop.cardKind}:${drop.cardId}:${at}`;
      const group = groups.get(key) ?? { cardKind: drop.cardKind, cardId: drop.cardId, timePointId: drop.timePointId, values: {} };
      group.values[drop.fieldId] = Array.isArray(drop.value) ? [...drop.value] : drop.value;
      groups.set(key, group);
    }
    restore.push(...groups.values());
  }
  return revertible({
    to: "cardCategorySettingsRestore",
    id: category.id,
    ...(before.description === undefined ? {} : { description: before.description }),
    ...(before.template === undefined ? {} : { template: before.template }),
    ...(before.fields === undefined ? {} : { fields: before.fields.map(copyField) }),
    restore,
  });
}

/**
 * 撤回挪动那两类（线、卷）：现在的先后 == 记录里写完之后那一份才撤（D56）；那一组的成员变了（有线 / 有卷新添、删掉了）就排不回
 * 原来那一份，说出来（be 接口说明 §2「线的集合变了就撤不回」）。
 *
 * 写回走同一支挪动，`afterId` 取记录里 `before.siblings` 上它前面那一个——挪动只改它自己一个的位置，其余的相对先后没变，所以
 * 插回那一格就是原来那一整串（同 `chapterMove` 的撤回）。
 */
function undoOrder(
  id: string,
  before: readonly string[],
  after: readonly string[],
  now: readonly string[],
  what: "故事线" | "卷" | "分类" | "参考资料",
  apply: (afterId: string | null) => UndoApply,
): UndoVerdict {
  const members = (list: readonly string[]) => [...list].sort().join(" ");
  if (members(now) !== members(after) || members(before) !== members(after)) return modified(ORDER_MEMBERS_CHANGED(what));
  if (!sameList(now, after)) return MODIFIED;
  return revertible(apply(previousOf(before, id)));
}

/** 撤回「改故事线的设置」撤不回时那两句（C2 B 步）。点名是哪一样 / 哪几格，同 `FIELD_VALUES_TOUCHED`。 */
export const LINE_SETTINGS_TOUCHED = (what: readonly string[]): string => `${what.join("、")}采纳之后又改过，所以不能撤回`;
export const LINE_TEMPLATE_UNDO_DROPS = (names: readonly string[]): string =>
  `撤回会去掉${names.map((name) => `「${name}」`).join("、")}这几格，可节点上现在填着值，撤回会把这些值一起清掉，所以不能撤回`;
/** 撤回那几句里，一格字段在哪条线的模板里都查不到了（删掉了）时叫什么。 */
export const DELETED_FIELD = "已删掉的字段";
/** 撤回「改计划节点的字段值」写不回去时那一句（C2 B 步）：那几格不在节点现在那条线的模板里了，或者要写回的选项被删了。 */
export const NODE_FIELD_VALUES_HOMELESS = (names: readonly string[]): string =>
  `${names.map((name) => `「${name}」`).join("、")}已经不在这个节点那条线的节点模板里了（换了模板、删了那个选项，或节点挪到了别的线上），写不回去，所以不能撤回`;

/**
 * 撤回一条「改故事线的设置」（D56 那一套，C2 B 步）：
 *
 * - 线在，而且记录写下的那一样（描述 / 模板）**现在还是 `after`**——作者后来又改过就整条不撤，说清是哪一样。
 * - 模板撤回 = 写回 `before` 那一份，会去掉 `after` 里新加的字段（和 `after` 里新加的选项）：那几格**现在**在哪个节点上有值，就整条不撤、
 *   说清哪几格——不悄悄丢值。判法就是「从 `after` 换回 `before` 会清掉什么」（`nodeValuesDropped`，全书节点都算，同会话那一层）。
 * - 撤得了：写回 `before`，再把 `droppedValues` 里那几格写回去——只写节点还在、还在这条线上、那一格**现在还是采纳留下的样子**的那几格
 *   （删掉的字段 / 单选删掉的选项那一格空着；多选是去掉那一项之后的样子）。作者后来自己填过的那一格不碰（那是作者的值）。
 */
function undoLineSettings(application: Application & { kind: "storyLineSettings" }, now: UndoWork): UndoVerdict {
  const line = now.lines.find((one) => one.id === application.lineId);
  if (line === undefined) return MODIFIED;
  const { before, after } = application;
  const current = { description: line.description ?? "", fields: line.fields ?? [] };
  const touched = [
    ...(after.description !== undefined && current.description !== after.description ? [LINE_DESCRIPTION_LABEL] : []),
    ...(after.fields !== undefined && !sameTemplate(current.fields, after.fields) ? [LINE_TEMPLATE_LABEL] : []),
  ];
  if (touched.length > 0) return modified(LINE_SETTINGS_TOUCHED(touched));

  const restore: Record<string, Record<string, FieldValue>> = {};
  if (after.fields !== undefined && before.fields !== undefined) {
    const back = before.fields;
    const losing = nodeValuesDropped(now.nodes, after.fields, back);
    const lost = new Set(Object.values(losing).flatMap((cells) => Object.keys(cells)));
    if (lost.size > 0) {
      const names = after.fields.filter((field) => lost.has(field.id)).map((field) => field.name);
      return modified(LINE_TEMPLATE_UNDO_DROPS(names));
    }
    for (const [nodeId, cells] of Object.entries(application.droppedValues)) {
      const node = now.nodes.find((one) => one.id === nodeId);
      if (node === undefined || node.lineId !== line.id) continue;
      const write: Record<string, FieldValue> = {};
      for (const [fieldId, original] of Object.entries(cells)) {
        const def = back.find((field) => field.id === fieldId);
        if (def === undefined || valueProblem(def, original) !== null) continue;
        // 采纳留下的那一格长什么样：照同一条规矩（`droppedNodeValues`）把原来的值从 `before` 换到 `after`。
        const left = droppedNodeValues({ [fieldId]: original }, back, after.fields)[fieldId];
        if (!sameValue((node.fieldValues ?? {})[fieldId], left)) continue;
        write[fieldId] = Array.isArray(original) ? [...original] : original;
      }
      if (Object.keys(write).length > 0) restore[nodeId] = write;
    }
  }
  return revertible({
    to: "storyLineSettingsRestore",
    id: line.id,
    ...(before.description === undefined ? {} : { description: before.description }),
    ...(before.fields === undefined ? {} : { fields: before.fields.map(copyField) }),
    restore,
  });
}
