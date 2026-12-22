/**
 * `· 工具：{name}` 后面那半句 —— 逐个工具写死的句式。
 *
 * 句式表是作者定的文案，原表在 `prd.md` §3，**这里不复述也不改写**：改文案改
 * 那张表，不改这个文件里的字符串。设计上的两条边界在 `design.md` §5。
 *
 * 为什么不许有兜底文案（`design.md` §5、判据 6）：不认识的工具编一句通用话
 * （「调用了工具」之类）**比留空更糟，它看起来像知道**。留空是诚实的「我不认识
 * 这个工具」，兜底是假装认识。所以这个函数认不出来时返回 `null`，调用方拿到
 * `null` 就只显示工具名。
 *
 * 纯函数、不进组件、不依赖 React。`{章节名}` 也不在这里查——由调用方传
 * `lookupChapterName` 进来（`design.md` §4.3 记着这么做的代价：章节改名后回看
 * 历史轮次显示的是**现在**的名字）。`{时刻标题}` 同理，走 `lookupTimePointTitle`，
 * `{概念标题}` / `{关系标签}` / `{节点标题}` 走 `lookupCardLabel`，代价都是同一条。
 * 「（带 N 个子节点）」里那个数走 `lookupPlanNodeDescendantCount`，同上。
 *
 * `args` 是**解析之后**的东西：`ToolTrace.args`（`rounds.ts:34`）存的是原样
 * JSON 文本，调用方 `JSON.parse` 之后再递进来。解不开、或解出来不是 dict，
 * 照样走 `null` 那一支。
 */

import { WRITING_RULES_SKILL_ID } from "../api/skills";
import { BEAT_RANGE_UNSET, quoteBeatRange } from "../beatRangeQuote";
import { kindName, paragraphSpanLabel, TIME_FOLDER_REMOVE_NAME, timeRemoveIsGroup, type ParagraphSpan } from "../changeList";
import { noteTitle } from "../model";
import { isScopeList, scopeLabel } from "../ruleScopes";

/**
 * 「过程」里那一步的开头：这一条提议的**类名**，和卡上那一行抬头同一张表（`changeList.ts` 的 `KIND_NAMES`）。~~「提议新建设定卡」
 * 「提议改章名」……各写各的~~：作者 2026-09-23 给了 30 类统一的命名，同一件事在卡上和「过程」里得叫同一个名字（CONTROL 定），
 * 改名只改那一张表。`cardKind` 只对设定卡那几类有用。
 */
function named(kind: string, cardKind?: string | null, payload?: Readonly<Record<string, unknown>>): string {
  // `payload`（E 单）：「改设定卡几格」那一类按改的是哪几格分名字（概念改名、关系两端修改……），同卡上那一行抬头（`KindNaming.nameBy`）。
  return kindName(kind, cardKind, payload) ?? kind;
}
import { directionsIn } from "./directions";
import { WHOLE_BOOK } from "./focus";
import { TOOL_NAMES_IN_CHINESE } from "./toolNames";
import { looksLikeId } from "../idLike";
import { NOT_APPLIED, PENDING_MARK } from "../pendingNames";

/*
  ## 「过程」里不印编号（作者 2026-10-15）

  作者原话：「删除一切莫名其妙出现的编号、主键等uuid系乱码，这些内容出现在步骤中只会让用户困惑。」贴的两个例子都出自这个文件：
  「参考资料修改 · 小说设定（01M3TJZ35BN5F0TTRJJDD1MKZF） · …」「计划节点新增 · … · 排在「01M4XG9MBKXHPRZTNFA493F709」之后 · …」。

  规矩：这里拼出来的每一句（「过程」那一行、「参考了」那一格）一律不印编号。查得到名字就写名字；查不到的（多半是这条对话里新提、还没进
  书的那一条，或者已经删掉的）说成「书里没有的一个计划节点」这样作者认得的话；~~换不到就原样显示 id~~。原值本来就不是编号（AI 照写的
  标题、样书里的短 id）的照旧原样印——那是 AI 写的一个词，作者认得出来，也搜得到。

  守卫：`no-ids-in-steps.test.ts` 把合同里每个工具、每个 action 都用「查不到名字」的参数跑一遍，断出来的话里没有编号；合同里新加的工具、
  后端新加的 action 不进那张表，那一条就红。
*/


/**
 * 查不到名字的那一处说成什么，夹在两个看不见的记号中间：句子拼完以后在出口（`finish`）上把它外面那一对「」去掉——「排在「书里没有的
 * 一个计划节点」之后」读起来像一个标题，去掉引号是「排在书里没有的一个计划节点之后」。
 */
const UNKNOWN_MARK = "\u2063";
const unknownName = (noun: string): string => `${UNKNOWN_MARK}书里没有的${noun}${UNKNOWN_MARK}`;

/** 查到的名字（空串算没查到）；没查到时原值像编号就说成「书里没有的〈noun〉」，不像就原样。 */
function nameOr(raw: string, looked: string | null, noun: string): string {
  if (looked !== null && looked !== "") return looked;
  return looksLikeId(raw) ? unknownName(noun) : raw;
}

const UNKNOWN_QUOTED = new RegExp(`「${UNKNOWN_MARK}([^${UNKNOWN_MARK}]*)${UNKNOWN_MARK}」`, "g");
const PENDING_QUOTED = new RegExp(`「([^「」${PENDING_MARK}]*)${PENDING_MARK}」`, "g");

/**
 * 每一句出门前过一遍：查不到名字的那几处去掉外面的「」、去掉记号；这条对话里还待处理的提议新铸的那一样（查表交回的名字后面挂着
 * `PENDING_MARK`，单子 fe-pending-names）在「」后面跟一句「（还没应用）」，不在引号里的照样跟在名字后面。
 */
function finish(text: string | null): string | null {
  if (text === null) return null;
  return text
    .replace(UNKNOWN_QUOTED, "$1")
    .replaceAll(UNKNOWN_MARK, "")
    .replace(PENDING_QUOTED, `「$1」${NOT_APPLIED}`)
    .replaceAll(PENDING_MARK, NOT_APPLIED);
}

/** 拿 `chapter_id` 到已加载的作品树里换章节名；换不到给 `null`。 */
export type LookupChapterName = (chapterId: string) => string | null;

/**
 * 拿 `beat_id` 到已加载的作品树里换节拍标题；换不到给 `null`。
 *
 * 节拍是章的下一级（`types.ts` 的 `Beat`）。`read_context_list` 的焦点在合同里是
 * **摊平的一对** `chapter_id` / `beat_id`（`NarrativePoint`，`beatId: null` 就是
 * 章级焦点），所以这一个总是和 `lookupChapterName` 一起用。
 */
export type LookupBeatTitle = (beatId: string) => string | null;

/** 拿时刻 id 到已加载的时间轴里换标题；换不到给 `null`。 */
export type LookupTimePointTitle = (timePointId: string) => string | null;

/**
 * 拿一个卡片 / 计划节点 id 到已加载的作品树里反查。查不到给 `null`。
 *
 * `kind` 是**查到的东西实际是什么**，不是调用方猜的。提议里 AI 自己报的那个
 * `target.kind` 会错，而且后端已经不再信它（波 B：卡的 `concept`/`relation` 改成
 * 由 id 反查——id 已经唯一确定了这张卡，让 AI 再报一遍只是白送一个错误来源）。
 * 这一侧跟着它走：**查得到就以查到的为准，查不到才退回 AI 报的那个词。**
 *
 * 撞名（同一个 id 既是概念又是关系）在这里不报错、也不「不敢替你选」：那是后端
 * 提议路径上的事。这里只是印一行字，为了印一行字把整句话吞掉是赔本的。
 *
 * **参考资料是第四种**（`design.md` §4.3 只写了三种，那是 124-FE 之前的账）。加它进来
 * 不是为了让 `read_material` 好看一点，是为了让 `kind` 这一栏有**四支读工具各自的族**
 * 可分：在这之前「查到了」等于「印它的标题」，于是一次 `read_material` 报了概念卡的
 * id，屏幕上会印出那张概念卡的标题——而后端那一次其实什么都没找到。理由整段写在
 * 下面 `SETTING_CARD_KINDS` 那一段。
 */
/**
 * ~~四种~~：2026-10-05 多了笔记（`read_note`），接线同参考资料那一支（`VariantAWrite.tsx` 的 `planWork.notes`）。G 单（10-15）又多了笔记文件夹
 * （`propose_note` 那几句要写文件夹的名字，不印 id）。
 */
export type CardKind = "concept" | "relation" | "plan.node" | "material" | "note" | "noteFolder" | "writingRule";

export type LookupCardLabel = (id: string) => { kind: CardKind; label: string } | null;

/**
 * 读工具各自认哪一族。**这三张表是承重墙**，不是三个顺手的别名。
 *
 * 后端那几支查的是**三张不同的表**（`agent_tools.py`）：`read_card` 查 `_cards`
 * （概念 + 关系合在一张表里；T7 R3 之前是 `read_setting_card` / `read_card_versions` /
 * `read_appearances` / `read_aliases_terms` 四个入口，现在由 `include` 分），
 * `read_plan_node` 查 `nodes`，`read_material` 查 `materials`。它们**查不到的时候都不抛异常**——回的是
 * 一个 `found: False` 的 dict。不抛就一定被记进本轮，`CollabThread.tsx:776` 照着 args
 * 把那一行印出来。于是「后端那一次其实什么都没找到」这件事，在屏幕上唯一的痕迹就是
 * 这一行；它要是印着一张**别族**卡的现在的标题（`read_material` 报了概念卡 `k1`，
 * 印出「读取参考资料 · 沈砚」），作者读到的是一件没发生的事——比印一串 id 更糟，因为
 * 它看起来像查到了。
 *
 * 所以这一侧照着后端的分表走：反查回来的 `kind` 不在这一支的族里，就**当查不到**，
 * 退回原样显示 `title_or_id`（同 `chapterName` / `timePointTitle` 那条规矩）。
 *
 * 摘要行（`cardTitleSummary`）和「根据」行（`cardBasis`）**吃的是同一张表**，不是
 * 两侧各写一份同样的名单：写两份就是给两侧留了一条悄悄走散的路，而 123 立的那条
 * 「同一次调用两行说的是同一张卡」正是靠两侧只走同一条路维持的。
 *
 * 概念和关系合成一张 `SETTING_CARD_KINDS`，不是图省事——界面上这两样一直合称
 * 「设定卡」，后端也把它们放在同一张 `_cards` 里。拆成两张会让 `read_setting_card`
 * 报一张关系卡的 id 时退回 id，而后端那一次是**真的查到了**。
 */
const SETTING_CARD_KINDS: readonly CardKind[] = ["concept", "relation"];
const PLAN_NODE_KINDS: readonly CardKind[] = ["plan.node"];
const MATERIAL_KINDS: readonly CardKind[] = ["material"];
const NOTE_KINDS: readonly CardKind[] = ["note"];
const NOTE_FOLDER_KINDS: readonly CardKind[] = ["noteFolder"];
/** 写作守则（F 单）：`propose_writing_rule` 改字 / 停用启用 / 删那几句写守则的头几个字，不印 id。 */
const RULE_KINDS: readonly CardKind[] = ["writingRule"];

/**
 * 拿计划节点 id 换**整棵子树的后代数、不含自己**；节点已经不在树上就给 `null`。
 *
 * 只有 `propose_plan_node_remove` 用得着它。那半句「（带 N 个子节点）」存在的理由
 * 只有一个——警告这一删会连带整棵子树，而摘要行是作者点「采纳」之前看到的最后一行
 * 字。所以口径要和后端一致：对齐 `change_set.py` 里 `plan.node.remove` 的
 * `descendants`（BFS 铺开**全部层级**，不只直接子女）。接线那一侧用
 * `subtreeOf(work, node).length - 1`——`model.ts` 的 `subtreeOf` 含自己。
 *
 * 回 `null` 是「查不到这个节点」，回 `0` 是「查得到，是个叶子」。两者句子里的结果
 * 一样（都不印那块括号），但它们不是同一件事，所以不合并成一个 `0`：合并之后
 * 「树没加载出来」和「真的没有子节点」在这一层就分不开了。
 *
 * **它排在参数表最末尾，但下面那条「同型参数别插在中间」的顾虑在它身上不成立**：
 * 它回的是 `number | null`，和另外四个都不同型，传反了编译不过。排在最后只是因为
 * 它是后来的——原来那五个参数一个都不动，调用处不会因为插队而错位。
 */
export type LookupPlanNodeDescendantCount = (id: string) => number | null;

/**
 * 五个查表都是**必填**参数，没有缺省值。
 *
 * 给缺省值（`() => null` 之类）会让「上面某一层忘了接线」这件事悄无声息：句子照样
 * 出得来，只是从此永远印 id。少一个参数编译不过，比印了半年 id 才被发现便宜。
 *
 * `lookupBeatTitle` 排在**最后**，不挨着 `lookupChapterName`——虽然那两个语义上是
 * 一对。理由是类型：四个里有三个的类型一模一样（`(id: string) => string | null`），
 * 插在中间的话，调用处顺序传反了**编译器一声不吭**，句子照样出得来，只是章名和
 * 节拍名对调。加在末尾，原来那五个参数一个都不动，没有传反的余地。
 *
 * `lookupPlanNodeDescendantCount` 同样排在末尾，理由见它自己那一段——它和那三个
 * 不同型，传反了编译不过，末尾这个位置只是为了不让已有的调用处错位。
 *
 * `nowTimeId` 是第八个，也**必填**，理由和那五个查表是同一条：给个 `null` 缺省，
 * 「上面某一层忘了接线」就再也不会被发现——`at: "now"` 会安安静静落回「初始」，
 * 屏幕上那句话看着完全正常，只是它说的是**另一刻**。八个参数我也不喜欢；打包成
 * 一个对象要改一百多条调用的形状，那笔账更贵，而且改的是测试不是产品代码。
 */
/** `decide_proposals` 那一句：「照你的话拍板：采纳 1 条、拒绝 2 条」。见 `toolSummary` 里那一支。 */
function decideProposalsSummary(args: Record<string, unknown>): string | null {
  const decisions = Array.isArray(args.decisions) ? args.decisions.filter(isDict) : [];
  const adopt = decisions.filter((one) => one.decision === "adopt").length;
  const reject = decisions.filter((one) => one.decision === "reject").length;
  const parts = [adopt > 0 ? `采纳 ${adopt} 条` : null, reject > 0 ? `拒绝 ${reject} 条` : null].filter(
    (part): part is string => part !== null,
  );
  return parts.length === 0 ? null : `照你的话拍板：${parts.join("、")}`;
}

export function toolSummary(
  name: string,
  rawArgs: unknown,
  lookupChapterName: LookupChapterName,
  lookupTimePointTitle: LookupTimePointTitle,
  lookupCardLabel: LookupCardLabel,
  lookupBeatTitle: LookupBeatTitle,
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount,
  nowTimeId: string | null,
  proposed: ProposedSnapshot | null = null,
): string | null {
  // 一个出口：查不到名字的那几处在这里收拾（`finish`），各支不用各记一遍。
  return finish(
    summaryOf(
      name,
      rawArgs,
      lookupChapterName,
      lookupTimePointTitle,
      lookupCardLabel,
      lookupBeatTitle,
      lookupPlanNodeDescendantCount,
      nowTimeId,
      proposed,
    ),
  );
}

/**
 * 这一步记下的那条提议（`ToolTrace.proposedItem`，提议那一刻的快照）里「过程」那一行要读的几格。只有一处用：删时间点那一支照 `base.isGroup`
 * 说「时间分组删除」（`timeRemoveIsGroup`，同卡的类名）。没有提议（读的那几步、提议没记成）给 `null`。
 */
export type ProposedSnapshot = { readonly kind: string; readonly base: unknown };

/** `toolSummary` 的本体（参数一模一样）。 */
function summaryOf(
  name: string,
  rawArgs: unknown,
  lookupChapterName: LookupChapterName,
  lookupTimePointTitle: LookupTimePointTitle,
  lookupCardLabel: LookupCardLabel,
  lookupBeatTitle: LookupBeatTitle,
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount,
  nowTimeId: string | null,
  proposed: ProposedSnapshot | null,
): string | null {
  if (!isDict(rawArgs)) return null;

  // `now` 在**进 switch 之前**就换成真的时刻 id：一条规矩，一个地方。下面每一支
  // 看见的都已经是一个正经 id，`origin` / `forever` 那两支一行都不用改。
  const args = resolveNowAlias(rawArgs, nowTimeId);

  switch (name) {
    /*
      搜索那一族（T7 R3，`search_text` + `semantic_search` 合成一个）。~~按 `mode` 分两句~~：第 2f 步删了按意思那一档（作者 10-26），
      只剩关键词一句。
    */
    case "search_manuscript":
      return searchManuscriptSummary(args);
    case "list_chapters":
      return listChaptersSummary(args, lookupChapterName);
    // 没有参数：一次调用读的总是全书那一份，句子也就只有这一句（2026-09-24）。
    case "list_story_lines":
      return "读了全书的故事线";
    // 外面的 AI 工具经 MCP 才有的那几个（MCP 第一步 1b，设计第二节、第五节 5.2）：作者在外面每说一句它先开一轮、拿这一轮的开场（模式、守则、技能、
    // 待处理的提议），说完收尾留一句话；写交接单那一路批准以后拿写作要求、写完交回。作者那句原话在气泡上，留的话是这一轮的回答，这里只说做了什么。
    case "start_turn":
      return "开始这一轮，读了开场（模式、写作守则、待处理的提议）";
    case "end_turn":
      return "结束这一轮";
    case "start_writing":
      return "拿到写作要求，开始照交接单写";
    case "submit_prose":
      return "交回写好的正文，记成一条提议";
    // 没有参数（作者 10-06）：读的总是全书那一份分类清单。
    case "list_card_categories":
      return "读了设定卡的分类和模板";
    /*
      ~~章 id、时刻 id 原样印，`card_ids` 整份 `JSON.stringify` 出来~~（作者 10-15：「删除一切莫名其妙出现的编号」）：章、时刻、卡都换成
      名字（卡走 `cardLabel`，查不到的说成「书里没有的一张设定卡」，同一句话只说一次）。
    */
    case "check_draft": {
      const chapter = typeof args.chapter_id === "string" && args.chapter_id !== "" ? chapterName(args.chapter_id, lookupChapterName) : "当前章";
      // 查的是提议列表里那一条（`item_id`，AITRUST 第 6 条）：不给正文、后端自己取字，~~写成「无正文」~~；编号不印（作者 10-15）。
      const fromItem = typeof args.item_id === "string" && args.item_id !== "";
      const draft = typeof args.draft_text === "string" && args.draft_text !== "" ? args.draft_text.slice(0, 8) : fromItem ? "提议里的那一段" : "无正文";
      const at = typeof args.at === "string" && args.at !== "" ? timePointLabel(args.at, lookupTimePointTitle) : "此刻";
      const cardIds = Array.isArray(args.card_ids) ? args.card_ids.filter((one): one is string => typeof one === "string" && one !== "") : [];
      const cards =
        cardIds.length > 0 ? ` · 对照 ${[...new Set(cardIds.map((one) => cardLabel(one, lookupCardLabel, SETTING_CARD_KINDS)))].join("、")}` : "";
      return `检查了「${chapter}」的草稿（${draft} · ${at}${cards}）`;
    }
    // ~~`at` 原样印~~：时刻 id 换成名字（同上）。
    case "read_writing_rules":
      return `读了全书写作守则（${typeof args.at === "string" && args.at !== "" ? timePointLabel(args.at, lookupTimePointTitle) : "此刻"}）`;
    // 技能（`docs/skills-design.md` §2：「读过哪个技能，那一轮的『过程』里写出来」）。
    case "read_skill":
      return readSkillSummary(args);
    case "find_style_examples":
      return styleExamplesSummary(args, lookupCardLabel);
    /*
      「先给方向，再写全文」那一次调用（T8，设计见
      `docs/tasks/09-18-ai-tools-rework/design-t8-directions-first.md`）。

      **句子里要印出标题**，不是只报个数：作者在「过程」里回看这一步，「给了 3 个方向」
      三次调用长得一模一样，他分不出哪一次给的是哪几个。

      验型走 `directions.ts` 的 `directionsIn`——和渲染那一侧**同一份**。这里不另写一份
      「怎么算一条能用的方向」：两份迟早各漂各的，而屏幕上一边画着三个选项、「过程」里
      写着两个，谁都不会报错。

      一条能用的都没有（参数坏了）→ `null`，只显示工具名。**不编兜底文案**，同本文件
      抬头那条规矩：编一句通用话比留空更糟，它看起来像知道。
    */
    /*
      照作者的话采纳 / 拒绝之前的提议（作者 2026-10-11）。这一句只看参数：要采纳几条、拒绝几条。**成没成不在这里说**——参数里没有，
      采纳要等前端写进作品；逐条的结局（采纳了「谁」、没采纳「谁」为什么）在底下那一行，照工具回来的那一份写（`stepDescription`）。
      一条认得出的都没有（参数坏了）→ `null`，只显示工具名。
    */
    case "decide_proposals":
      return decideProposalsSummary(args);
    case "offer_directions": {
      const directions = directionsIn(args.directions);
      if (directions.length === 0) return null;
      return `给了 ${directions.length} 个方向 · ${directions.map((one) => one.title).join(" / ")}`;
    }
    case "read_chapter":
      return readChapterSummary(args, lookupChapterName);
    // 查名字（第 2a 步，作者 10-26）：查的是哪个名字，原样印（名字本来就是作者书里的字，不是 id）。
    case "lookup_name": {
      const name = lookupNameOf(args);
      return name === null ? null : `查了名字「${name}」`;
    }
    // 读章索引（第 1b 步，作者 10-26）：书序第几章到第几章。
    case "read_chapter_index": {
      const range = chapterIndexRange(args);
      return range === null ? null : `读了${range}的索引`;
    }
    // 全书地图（第 2b 步，作者 10-26）：没有参数，一句话。
    case "read_book_map":
      return "看了全书地图";
    // 未回收的事（第 2b 步）：到第几章为止（不给是账记到的那一章），要了最近回收的几件也说。章号坏了（参数坏了）→ `null`。
    case "read_open_threads": {
      const asked = openThreadsAsked(args);
      if (asked === null) return null;
      return `看了${asked.upTo === null ? "" : `到第 ${asked.upTo} 章为止`}还开着的事${asked.recent > 0 ? `，带最近回收的 ${asked.recent} 件` : ""}`;
    }
    // 同一处的每一版（作者 10-28，单子 order-be-ai-sees-versions）：参数只有一条提议的 id，印不出名字，一句话；看了哪几版在「过程」那一步底下。
    case "read_proposal_versions":
      return "看了同一处的几个版本";
    // 按轮号读这条对话前面的对话（单 33 第二步）：第几轮到第几轮；不给 to_round 只读那一轮。轮号坏了 → `null`。读到了什么在「过程」那一步底下。
    case "read_earlier_rounds": {
      const range = earlierRoundsRange(args);
      return range === null ? null : `查看了${range}的对话`;
    }
    /*
      读卡那一族（T7 R3，`read_setting_card` + `read_card_versions` + `read_appearances`
      + `read_aliases_terms` 四合一）。**`include` 要进句子**：四合一之后它是唯一能分辨
      「这一次读到了什么」的那一格，不印出来的话四种读法在屏幕上是同一行字。
    */
    case "read_card":
      return readCardSummary(args, lookupCardLabel);
    case "read_plan_node":
      return cardTitleSummary(args, lookupCardLabel, "读取计划节点 · ", PLAN_NODE_KINDS);
    case "read_material":
      return cardTitleSummary(args, lookupCardLabel, "读取参考资料 · ", MATERIAL_KINDS);
    /*
      读笔记（2026-10-05）。照「读取参考资料」那一句；不给参数是另一件事（列出全部笔记和文件夹），同 `read_timeline` 不给 `at` 是整条时间轴。
    */
    case "read_note":
      return args["title_or_id"] === null || args["title_or_id"] === undefined
        ? "读取笔记 · 列出全部"
        : cardTitleSummary(args, lookupCardLabel, "读取笔记 · ", NOTE_KINDS);
    case "read_timeline":
      return readTimelineSummary(args, lookupTimePointTitle);
    case "read_context_list":
      return readContextListSummary(
        args,
        lookupChapterName,
        lookupBeatTitle,
        lookupTimePointTitle,
      );
    /*
      章那一族（T7 R3）。加 / 改名 / 挪 / 删合成 `propose_chapter`，拆 / 合另成
      `propose_chapter_structure`——后面那两支要认唯一原文、要处理相邻和保留哪一章，塞在
      一起会多出一堆「这种情况下不许填这一格」（对照表里的原话）。

      四句话逐句照搬合并之前的原句，只把参数名换成新签名那一套（`chapter_id` → `id`）。
    */
    /*
      改已有章节的章纲 / 卷的卷纲（2026-09-24）。**按 `scope` 分两句**：改一章的纲和改一卷的纲是两件事，类名各是各的，
      走 `named`，和卡上那一行抬头同一张表。纲本身是内容，由变更清单完整显示，不进这一句。`scope` 认不出来就说不出话，
      不替模型猜它想改哪一种。
    */
    /*
      故事线、卷（2026-09-24）。**按 `action` 分四句**，同章那一族：新增说名字，改名说「原名 → 新名」，挪动说排到谁后面，删除说删的是哪一个。
      类名走 `named`。线 / 卷的名字借 `chapterName` 那一条查（查不到退回 id）；颜色、卷纲是内容，不进这一句。
    */
    case "propose_story_line":
    case "propose_volume": {
      const family = name === "propose_story_line" ? "story_line" : "volume";
      const noun = family === "story_line" ? "一条故事线" : "一卷";
      const title = typeof args.title === "string" && args.title !== "" ? args.title : null;
      const id = typeof args.id === "string" && args.id !== "" ? chapterName(args.id, lookupChapterName, noun) : null;
      switch (args.action) {
        case "add":
          // 新线带的节点模板、作用描述（C2 B 步，故事线那一支才有这两格；卷那一支的 args 里没有，`lineSettingsClause` 回空串）。
          return title === null ? null : `${named(`${family}.add`)} · 「${title}」${lineSettingsClause(args)}`;
        // 改已有线的作用描述 / 节点模板（C2 B 步，`story_line.settings`）。卷那一支没有这两种 action，落到下面的 `default`。
        case "set_description":
        case "set_template":
          return family === "story_line" && id !== null ? proposeLineSettingsSummary(args, id) : null;
        case "rename":
          return title === null || id === null ? null : `${named(`${family}.rename`)} · 「${id}」→「${title}」`;
        case "move": {
          if (id === null) return null;
          const after =
            typeof args.after_id === "string" && args.after_id !== "" ? `排到「${chapterName(args.after_id, lookupChapterName, noun)}」后面` : "排到最前";
          return `${named(`${family}.move`)} · 「${id}」${after}`;
        }
        case "remove":
          return id === null ? null : `${named(`${family}.remove`)} · 「${id}」`;
        default:
          return null;
      }
    }
    /*
      设定卡的分类（D，作者 10-14）。**按 `action` 分七句**，同故事线那一族：新建说是哪一类的、叫什么（带了什么一并说一句），改名「原名 →
      新名」，挪动说排到谁后面，删除说删的是哪一个，改设置说改的是哪一样。类名走 `named`。分类名借 `chapterName` 那一条查（接线那一侧查得到
      分类名，同卷名），查不到说「书里没有的一个分类」，不印编号。描述、正文模板只截前十几个字（全文在卡上）。
    */
    case "propose_card_category":
      return proposeCardCategorySummary(args, (id) => chapterName(id, lookupChapterName, "一个分类"));
    case "propose_outline": {
      const kind = args.scope === "chapter" ? "chapter.outline" : args.scope === "volume" ? "volume.outline" : null;
      if (kind === null || typeof args.id !== "string" || args.id === "") return null;
      return `${named(kind)} · 「${chapterName(args.id, lookupChapterName)}」`;
    }
    case "propose_chapter": {
      const id = requiredString(args, "id");
      const volumeOf = () =>
        args.volume_id === null || args.volume_id === undefined
          ? "卷外"
          : chapterName(String(args.volume_id), lookupChapterName, "一卷");
      const afterOf = () =>
        placementClause(args, "after_id", (x) => chapterName(x, lookupChapterName), "排在最前", (t) => `排在「${t}」之后`);
      switch (requiredString(args, "action")) {
        case "add": {
          const after = afterOf();
          return after === null ? null : `${named("chapter.add")} · 到${volumeOf()} · ${after}`;
        }
        case "rename":
          return id === null ? null : `${named("chapter.rename")} · ${chapterName(id, lookupChapterName)}`;
        case "move": {
          if (id === null) return null;
          const after = afterOf();
          return after === null
            ? null
            : `${named("chapter.move")} · ${chapterName(id, lookupChapterName)} · 到${volumeOf()} · ${after}`;
        }
        case "remove":
          return id === null ? null : `${named("chapter.remove")} · ${chapterName(id, lookupChapterName)}`;
        default:
          return null;
      }
    }
    case "propose_chapter_structure":
      return structureSummary(args, "章", (x) => chapterName(x, lookupChapterName));
    /*
      节拍那一族（T7 R3）。加 / 挪 / 改范围 / 删合成 `propose_beat`，拆 / 合另成
      `propose_beat_structure`，同章那一族。
    */
    case "propose_beat": {
      const id = requiredString(args, "id");
      const afterOf = () =>
        placementClause(args, "after_id", (x) => beatName(x, lookupBeatTitle), "排在最前", (t) => `排在「${t}」之后`);
      const rationaleOf = () =>
        typeof args.rationale === "string" ? ` · 理由「${args.rationale.slice(0, 12)}」` : "";
      switch (requiredString(args, "action")) {
        case "add": {
          const chapterId = requiredString(args, "chapter_id");
          if (chapterId === null) return null;
          const after = afterOf();
          if (after === null) return null;
          const range = typeof args.range_text === "string" ? quoteBeatRange(args.range_text) : BEAT_RANGE_UNSET;
          return `${named("beat.add")} · 在${chapterName(chapterId, lookupChapterName)} · ${after} · ${range}`;
        }
        case "move": {
          if (id === null) return null;
          const after = afterOf();
          return after === null
            ? null
            : `${named("beat.move")} · ${beatName(id, lookupBeatTitle)} · ${after}${rationaleOf()}`;
        }
        case "set_range": {
          if (id === null) return null;
          // 引法与提议卡上「范围」那一行是**同一个函数**（`beatRangeQuote.ts`）；这里说的是动作，所以前面是「改为」。
          const range = typeof args.range_text === "string" ? `改为${quoteBeatRange(args.range_text)}` : "清掉范围";
          return `${named("beat.range")} · ${beatName(id, lookupBeatTitle)} · ${range}${rationaleOf()}`;
        }
        case "remove":
          return id === null ? null : `${named("beat.remove")} · ${beatName(id, lookupBeatTitle)}`;
        /*
          改节拍的一格（H 单）：改名「旧名 →「新名」」，改色说改成哪个色号（作者在节拍上挑的也是色号），「跟着正文长」说算进 / 不算进。类名同
          卡上那一行（`beat.fields`「节拍修改」）。
        */
        case "rename": {
          const title = requiredString(args, "title");
          return id === null || title === null ? null : `${named("beat.fields")} · ${beatName(id, lookupBeatTitle)} →「${title}」${rationaleOf()}`;
        }
        case "set_color": {
          const color = requiredString(args, "color");
          return id === null || color === null ? null : `${named("beat.fields")} · ${beatName(id, lookupBeatTitle)} · 颜色改成 ${color}${rationaleOf()}`;
        }
        case "set_tail_following": {
          if (id === null || typeof args.tail_following !== "boolean") return null;
          const said = args.tail_following ? "接着写的正文算进这一拍" : "接着写的正文不再算进这一拍";
          return `${named("beat.fields")} · ${beatName(id, lookupBeatTitle)} · ${said}${rationaleOf()}`;
        }
        default:
          return null;
      }
    }
    case "propose_beat_structure":
      return structureSummary(args, "节拍", (x) => beatName(x, lookupBeatTitle));
    /*
      写作守则（F 单起按 `action` 分开说；不填 action = 新增，同后端兼容老调法）。改字、停用启用、删那几句的主语是那一条守则现在的头几个字
      （`lookupCardLabel` 的守则那一支），不印 id。
    */
    case "propose_writing_rule": {
      const action = typeof args.action === "string" && args.action !== "" ? args.action : "add";
      const text = typeof args.text === "string" ? args.text.trim() : "";
      const rule = typeof args.id === "string" && args.id !== "" ? cardLabel(args.id, lookupCardLabel, RULE_KINDS) : null;
      switch (action) {
        case "add": {
          // 适用范围（作者 10-21 使用意见第 8 条）：带了才印「只对正文」，全部的那一句和从前一样。
          const only = isScopeList(args.scope) && args.scope.length > 0 ? ` · 只对${scopeLabel(args.scope)}` : "";
          return text !== "" ? `${named("writing.rule.add")} · 「${text.slice(0, 12)}」${only}` : `${named("writing.rule.add")}${only}`;
        }
        case "edit":
          return rule === null ? null : `${named("writing.rule.edit")} · ${rule}${text === "" ? "" : ` → 「${text.slice(0, 12)}」`}`;
        case "set_enabled":
          return rule === null || typeof args.enabled !== "boolean"
            ? null
            : `${named("writing.rule.edit")} · ${rule} · ${args.enabled ? "启用" : "停用"}`;
        // 适用范围（作者 10-21 使用意见第 8 条）：改成哪几类，空是全部（同守则页上那一排小签的说法）。
        case "set_scope":
          return rule === null || !isScopeList(args.scope)
            ? null
            : `${named("writing.rule.edit")} · ${rule} · 适用范围改成「${scopeLabel(args.scope)}」`;
        case "remove":
          return rule === null ? null : `${named("writing.rule.remove")} · ${rule}`;
        default:
          return null;
      }
    }
    // 改书名（F 单）：新书名就在参数里。
    case "propose_work_title":
      return typeof args.title === "string" && args.title.trim() !== "" ? `${named("work.title")} · 改成「${args.title.trim()}」` : null;
    /*
      参考资料那一族（T7 R1，`propose_material_add` + `propose_material_edit` 合成一个）。
      **句子按 `action` 分开印**，两句都照合并之前原样搬过来：屏幕上「提议新添参考资料」和
      「提议改参考资料」是两件事，只按工具名印一句的话作者分不出这一笔加了一张还是改了一张。
    */
    case "propose_material": {
      const action = requiredString(args, "action");
      if (action === "add") {
        const title = typeof args.title === "string" ? args.title : "参考资料";
        const body = typeof args.body === "string" ? ` · 正文「${args.body.slice(0, 8)}」` : "";
        const useWhen = typeof args.use_when === "string" ? ` · 使用提示「${args.use_when.slice(0, 8)}」` : "";
        // ~~` · 接在 ${args.after_id} 后`~~（原样印 id）：换成那一份参考资料现在的名字（作者 10-15）。
        const after =
          typeof args.after_id === "string" && args.after_id !== "" ? ` · 接在「${cardLabel(args.after_id, lookupCardLabel, MATERIAL_KINDS)}」后` : "";
        const rationale = typeof args.rationale === "string" ? ` · 理由「${args.rationale.slice(0, 12)}」` : "";
        return `${named("material.add")} · 「${title}」${body}${useWhen}${after}${rationale}`;
      }
      if (action === "edit") {
        const label = typeof args.id === "string" ? cardLabel(args.id, lookupCardLabel, MATERIAL_KINDS) : "参考资料";
        // 标题（H 单）：改名写全，「标题改成「…」」排在最前。
        const fields = [
          typeof args.title === "string" && args.title !== "" ? `标题改成「${args.title}」` : "",
          typeof args.body === "string" ? `正文「${args.body.slice(0, 8)}」` : "",
          typeof args.use_when === "string" ? `使用提示「${args.use_when.slice(0, 8)}」` : "",
        ]
          .filter(Boolean)
          .join("、") || "内容";
        const rationale = typeof args.rationale === "string" ? ` · 理由「${args.rationale.slice(0, 12)}」` : "";
        // ~~`${label}（${id}）`~~：作者 10-15 贴的就是这一句（「参考资料修改 · 小说设定（01M3TJZ35BN5F0TTRJJDD1MKZF）」），名字后面不再跟编号。
        return `${named("material.edit")} · ${label} · ${fields}${rationale}`;
      }
      // 挪 / 删（H 单）：同卷那两句，名字照查得到的写、不印编号。
      if (action === "move") {
        if (typeof args.id !== "string" || args.id === "") return null;
        const label = cardLabel(args.id, lookupCardLabel, MATERIAL_KINDS);
        const after =
          typeof args.after_id === "string" && args.after_id !== "" ? `排到「${cardLabel(args.after_id, lookupCardLabel, MATERIAL_KINDS)}」后面` : "排到最前";
        return `${named("material.move")} · 「${label}」${after}`;
      }
      if (action === "remove") {
        if (typeof args.id !== "string" || args.id === "") return null;
        return `${named("material.remove")} · 「${cardLabel(args.id, lookupCardLabel, MATERIAL_KINDS)}」`;
      }
      // 认不出的 action：**不编一句通用话**（同本文件抬头那条规矩），只显示工具名。
      return null;
    }
    case "propose_note":
      return proposeNoteSummary(args, lookupCardLabel);
    case "propose_text_change":
      return proposeTextChangeSummary(args, lookupChapterName);
    // 交给正文模型写（正文模型第 2 步，作者 10-26）：写在哪（同提议改正文 / 加一章那两套参数）、大约多少字。交接单其余几格、笔记、写回来的结果在底下那一段（`handoff.ts`）。
    case "write_prose":
      return writeProseSummary(args, lookupChapterName);
    // 写交接单（作者 10-26 再改：先写交接单给作者看，批准了才交给正文模型写）：同上一句的写在哪、多少字；给了 `handoff_id` 是改那一张（「改交接单」）。
    case "draft_handoff":
      return draftHandoffSummary(args, lookupChapterName);
    /*
      时刻那一族（T7 R1，四个工具合成一个）。四支各说各的话，逐句照搬合并之前的原句；
      `rename` 那一支在新签名里叫 `edit`。
    */
    case "propose_time_point": {
      switch (requiredString(args, "action")) {
        case "add":
          return proposeTimePointAddSummary(args, lookupTimePointTitle);
        case "move":
          return proposeTimePointMoveSummary(args, lookupTimePointTitle);
        case "edit":
          return echoTimePointSummary(args, lookupTimePointTitle, `${named("time.point.rename")} · `);
        case "remove": {
          // 删的是文件夹：「时间分组删除」，同卡的类名（`timeRemoveIsGroup`：照提议记下的 `base.isGroup`）。这一层手上没有书，老条目没有那一格就照旧
          // 「时间点删除」。~~一律「时间点删除」~~（单 18 报的那一处，be 909fd9d 起 base 里记了）。
          const group = proposed?.kind === "time.point.remove" && timeRemoveIsGroup(proposed.base, () => false);
          return echoTimePointSummary(args, lookupTimePointTitle, `${group ? TIME_FOLDER_REMOVE_NAME : named("time.point.remove")} · `);
        }
        // 时间轴分组（H 单）：新建同建时间点那一句（名字、在哪、排在谁后面）；解散说是哪个分组。
        case "add_folder": {
          const title = requiredString(args, "title");
          if (title === null) return null;
          const label = (x: string): string => timePointLabel(x, lookupTimePointTitle);
          const under = placementClause(args, "parent_id", label, "在顶层", (t) => `在「${t}」下`);
          const after = placementClause(args, "after_id", label, "排在最前", (t) => `排在「${t}」之后`);
          return under === null || after === null ? null : `${named("time.folder.add")} · ${title} · ${under} · ${after}`;
        }
        case "dissolve":
          return echoTimePointSummary(args, lookupTimePointTitle, `${named("time.folder.dissolve")} · `);
        default:
          return null;
      }
    }
    /*
      卡面那一族（T7 R2）。`propose_card_existence` 和 `propose_description_change` 的
      **卡片那一支**合成一个。

      `set_description` 那一支的落点是 `id` + `at`（不像原来那样从一张开放的 `target` 表里
      猜是卡还是计划节点——那正是 T7 要治的毛病）。
    */
    case "propose_card": {
      /*
        **`add` 那一支在 `id` 那一问之前**，不是排版随意：新建的那一刻卡还没有 id
        （`propose_card_tool` 的 `add` 支明写着「不接受 id」，它自己铸一个 ULID），
        `args.id` 就是 `null`。摆在下面就会被那一句 `if (id === null) return null`
        整支吃掉——作者在协作栏读到的是一行光秃秃的「· 工具：propose_card」。

        主语是 `title`：它是这张新卡**唯一的身份**，同 `proposeTimePointAddSummary`
        那一支（新加的那一刻也还没有 id）。`card_type` 跟在后面——它不是「改成什么」
        那种内容，它和标题一起回答「这是一张什么卡」，而且作者在真卡片上先看见的就是
        那颗分类胶囊（`VariantA.tsx` 的「设定类型」）。
      */
      if (requiredString(args, "action") === "add") {
        const title = requiredString(args, "title");
        // 标题缺了整句退回工具名，不编半句：后端那一刻标题必填（缺了当场 `InvalidTarget`）。**分类可以不给**（作者 10-06 第 4 条：
        // 不填 / 空串 / 只有空白都是未分类），句子照样出，说「未分类」。~~两格都必填、印「类型「…」」~~。
        if (title === null) return null;
        return `${named("card.add")} · ${title} · ${categoryWords(args)}`;
      }
      const id = requiredString(args, "id");
      if (id === null) return null;
      const label = cardLabel(id, lookupCardLabel, SETTING_CARD_KINDS);
      switch (requiredString(args, "action")) {
        case "set_description": {
          const when = proposalTimePoint(args, lookupTimePointTitle);
          return when === null ? null : `${named("card.description", lookupCardLabel(id)?.kind)} · ${label} · 在「${when}」`;
        }
        case "set_existence":
          return proposeCardExistenceSummary(args, lookupCardLabel, lookupTimePointTitle);
        // 换分类（`card.fields`，作者 10-06）：概念卡、关系卡都走这一支，类名按卡的真身分（同 `set_description`）。
        case "set_type":
          return `${named("card.fields", lookupCardLabel(id)?.kind)} · ${label} · 改成${categoryWords(args)}`;
        // 改字段值（`card.field_values`，C2）：哪张卡、从哪一刻起、改的是哪几格。值是内容，不进这一行（卡上那几行有前后）。
        case "set_fields":
          return proposeCardFieldsSummary(args, id, label, lookupCardLabel, lookupTimePointTitle);
        /*
          E 单（作者 10-15「建议做的全做」）三支。改名：哪张卡、改成什么名字（名字短、是这张卡的身份，同新建那一支印标题）；改别名：哪张卡、改成哪几个
          （一串短词，同改分类那一支印分类；清空说「清空别名」）；删卡：只说哪一张——连带删几张关系卡、正文里还有几处出场在卡上（`conceptRemoveFace`）。
        */
        case "rename": {
          const title = requiredString(args, "title");
          return title === null ? null : `${named("card.fields", "concept", { title })} · ${label} · 改成「${title}」`;
        }
        case "set_aliases": {
          const words = aliasesClause(args);
          return words === null ? null : `${named("card.fields", lookupCardLabel(id)?.kind, { aliases: [] })} · ${label} · ${words}`;
        }
        case "remove":
          return `${named("card.remove")} · ${label}`;
        default:
          return null;
      }
    }
    /*
      计划节点那一族（T7 R2，三个工具 + `propose_description_change` 的**节点那一支**
      合成一个）。四句话逐句照搬合并之前的原句；描述那一支在新签名里叫 `edit_body`。
    */
    case "propose_plan_node": {
      switch (requiredString(args, "action")) {
        case "add":
          return proposePlanNodeAddSummary(args, lookupCardLabel);
        // 改节点的字段值（C2 B 步，`plan.node.fields` 的 `values`）：哪个节点、改哪几格（字段名）。值是内容，不进这一行。
        case "set_fields": {
          const id = requiredString(args, "id");
          const names = fieldNames(args);
          return id === null || names === null
            ? null
            : `${named("plan.node.fields")} · ${cardLabel(id, lookupCardLabel, PLAN_NODE_KINDS)} · 改字段：${names.join("、")}`;
        }
        case "edit_body": {
          const id = requiredString(args, "id");
          /*
            **不说时刻**：计划节点的描述不随时间分版（原来 `propose_description_change`
            那一支就是这么写的，理由在它抬头）。印一句「在「雨夜之后」」等于替它说了一件
            不会发生的事。
          */
          return id === null
            ? null
            : `${named("plan.node.body")} · ${cardLabel(id, lookupCardLabel, PLAN_NODE_KINDS)}`;
        }
        case "move":
          return proposePlanNodeMoveSummary(args, lookupCardLabel);
        // 调整大纲那五支（作者 10-07）。挪动那三支和 `move` 记的是同一种提议，类名一样；改标题 / 改时间是另一种。
        case "indent":
          return proposePlanNodeShiftSummary(args, lookupCardLabel, "缩进一层");
        case "outdent":
          return proposePlanNodeShiftSummary(args, lookupCardLabel, "提级一层");
        case "relocate":
          return proposePlanNodeRelocateSummary(args, lookupCardLabel);
        case "set_title":
          return proposePlanNodeTitleSummary(args, lookupCardLabel);
        case "set_time":
          return proposePlanNodeTimeSummary(args, lookupCardLabel, lookupTimePointTitle);
        case "remove":
          return proposePlanNodeRemoveSummary(args, lookupCardLabel, lookupPlanNodeDescendantCount);
        default:
          return null;
      }
    }
    /*
      对应正文（作者 10-05）。**按 `action` 分三句**，主语是那个计划节点（`node_id` 反查现在的名字）：加说加的是哪一段，改说
      改成哪一段（整段换，所以只说新的），删只说节点——删的是哪一段要看卡，那一段的 id 在这一行上作者认不出来。那一段的说法照
      `refSpanFace`：「章 · 节拍 – 章 · 节拍」，起止同一处只说一次。章名、节拍名查不到就原样摆 id。
    */
    case "propose_text_ref": {
      const nodeId = requiredString(args, "node_id");
      if (nodeId === null) return null;
      const node = cardLabel(nodeId, lookupCardLabel, PLAN_NODE_KINDS);
      const span = (): string | null => {
        const fromChapter = requiredString(args, "from_chapter_id");
        const toChapter = requiredString(args, "to_chapter_id");
        if (fromChapter === null || toChapter === null) return null;
        const beatOf = (key: string): string | null => (typeof args[key] === "string" && args[key] !== "" ? String(args[key]) : null);
        const point = (chapterId: string, beatId: string | null): string =>
          beatId === null
            ? chapterName(chapterId, lookupChapterName)
            : `${chapterName(chapterId, lookupChapterName)} · ${beatName(beatId, lookupBeatTitle)}`;
        const fromBeat = beatOf("from_beat_id");
        const toBeat = beatOf("to_beat_id");
        return fromChapter === toChapter && fromBeat === toBeat
          ? point(fromChapter, fromBeat)
          : `${point(fromChapter, fromBeat)} – ${point(toChapter, toBeat)}`;
      };
      switch (requiredString(args, "action")) {
        case "add": {
          const where = span();
          return where === null ? null : `${named("plan.node.ref.add")} · ${node} · ${where}`;
        }
        case "update": {
          const where = span();
          return where === null ? null : `${named("plan.node.ref.update")} · ${node} · 改成${where}`;
        }
        case "remove":
          return requiredString(args, "ref_id") === null ? null : `${named("plan.node.ref.remove")} · ${node}`;
        default:
          return null;
      }
    }
    /*
      关系那一族（T7 R1，两个工具合成一个）。两句**故意不同**的理由没变，写在
      `proposeRelationRemoveSummary` 抬头：建的那一刻卡还不存在，只能报两端；删的是一张
      在册的卡，用它现在的名字。
    */
    case "propose_relation": {
      switch (requiredString(args, "action")) {
        case "add":
          return proposeRelationAddSummary(args, lookupCardLabel);
        case "remove":
          return proposeRelationRemoveSummary(args, lookupCardLabel);
        // 改线上的字（`card.fields`，作者 10-06）。
        case "set_value":
          return proposeRelationValueSummary(args, lookupCardLabel);
        // E 单三支：改两端、改方向、改别名（`card.fields`）。主语都是这张在册的关系卡（现在的名字，同 `set_value`）。
        case "set_ends":
          return proposeRelationEndsSummary(args, lookupCardLabel);
        case "set_directed":
          return proposeRelationDirectedSummary(args, lookupCardLabel);
        case "set_aliases": {
          const id = requiredString(args, "id");
          const words = aliasesClause(args);
          return id === null || words === null
            ? null
            : `${named("card.fields", "relation", { aliases: [] })} · ${cardLabel(id, lookupCardLabel)} · ${words}`;
        }
        default:
          return null;
      }
    }
    default:
      // 未登记的工具。**这一支永远只返回 null**——见文件头。
      return null;
  }
}

/**
 * 「根据：」那一块里的一行——**这一轮真的读过的那一样东西叫什么**。
 *
 * 和 `toolSummary` 是两种语气，不是一句话的长短两版，别把它做成 `toolSummary`
 * 的截断：`toolSummary` 说的是**这一次做了什么**（`读取 第三章 入司 第 12–13 段`，
 * 一个动作），这里说的是**那一样东西是什么**（`第三章 入司 · 第 12 段`，一个出处）。
 * 出处后面会被作者拿去核对，所以它得像个索引，不像一句旁白。
 *
 * **只认八个读工具。十二个 `propose_*` 一律 `null`**——一条提议不是根据，它是
 * 这一轮的产物；把它列进「根据」等于说 agent 参考了自己刚写的东西。提议照旧流进
 * 变更清单那一格，那一块这里不碰。未登记的工具同 `toolSummary`：`null`，不编。
 *
 * 参数表和 `toolSummary` **一模一样、顺序也一样**，八个全必填。`lookupBeatTitle`
 * 和 `lookupPlanNodeDescendantCount` 这一侧今天一个字都用不上（节拍名只有
 * `read_context_list` 的句子要，而这一行不带焦点；子节点数只有 `propose_plan_node_remove`
 * 要，那一族这里全是 `null`），仍然收着：两个函数在调用处永远是挨着调的，形状一样
 * 就没有传岔的余地；给它们省掉，哪天「根据」那一行要说节拍了，调用处得改形状，
 * 而改形状正是最容易把三个同型查表传反的那一刻（同 `toolSummary` 那段）。
 */
export function basisLine(
  name: string,
  rawArgs: unknown,
  lookupChapterName: LookupChapterName,
  lookupTimePointTitle: LookupTimePointTitle,
  lookupCardLabel: LookupCardLabel,
  lookupBeatTitle: LookupBeatTitle,
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount,
  nowTimeId: string | null,
): string | null {
  return lineOf(
    basisPart(
      name,
      rawArgs,
      lookupChapterName,
      lookupTimePointTitle,
      lookupCardLabel,
      lookupBeatTitle,
      lookupPlanNodeDescendantCount,
      nowTimeId,
    ),
  );
}

/**
 * 「根据」那一行拆开的两半：`main` 是那一样东西叫什么，`kind` 是它是哪一类（`设定卡` / `计划节点` /
 * `资料` / `设定卡 · 历次改动`）。章、时间轴、搜索、清单这几支没有类别，`kind` 是 `null`。
 *
 * 拼回一行的规矩只有一处（`lineOf`）：`沈砚（设定卡）`。`basisLine` / `basisLines` 印的字和拆开之前一个字
 * 不差；拆开是为了协作栏的「参考了」标签（`basisSources`）能把类别画成名字后面一个小一号的字。
 */
type BasisPart = { readonly main: string; readonly kind: string | null };

const lineOf = (part: BasisPart | null): string | null =>
  part === null ? null : part.kind === null ? part.main : `${part.main}（${part.kind}）`;

const plain = (main: string | null): BasisPart | null => (main === null ? null : { main, kind: null });

/** `basisLine` 的本体，交回拆开的两半。参数与 `basisLine` 一模一样、顺序也一样，理由见那一段。出口同 `toolSummary`（`finish`）。 */
function basisPart(
  name: string,
  rawArgs: unknown,
  lookupChapterName: LookupChapterName,
  lookupTimePointTitle: LookupTimePointTitle,
  lookupCardLabel: LookupCardLabel,
  lookupBeatTitle: LookupBeatTitle,
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount,
  nowTimeId: string | null,
): BasisPart | null {
  const part = basisPartOf(
    name,
    rawArgs,
    lookupChapterName,
    lookupTimePointTitle,
    lookupCardLabel,
    lookupBeatTitle,
    lookupPlanNodeDescendantCount,
    nowTimeId,
  );
  return part === null ? null : { main: finish(part.main) ?? part.main, kind: part.kind };
}

function basisPartOf(
  name: string,
  rawArgs: unknown,
  lookupChapterName: LookupChapterName,
  lookupTimePointTitle: LookupTimePointTitle,
  lookupCardLabel: LookupCardLabel,
  _lookupBeatTitle: LookupBeatTitle,
  _lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount,
  nowTimeId: string | null,
): BasisPart | null {
  if (!isDict(rawArgs)) return null;

  // 同 `toolSummary`：`now` 在进 switch 之前就换成真的时刻 id，一条规矩一个地方。
  const args = resolveNowAlias(rawArgs, nowTimeId);

  switch (name) {
    case "read_chapter":
      return plain(chapterBasis(args, lookupChapterName));
    /*
      读章索引（第 1b 步，作者 10-26「给 AI 的东西作者心里有数」）：读的是索引层，不是哪一章的正文——所以不报成那几章，类别写「章索引」，
      点了照这一排的规矩跳到「过程」里那一步（`toolId`）。
    */
    case "read_chapter_index": {
      const range = chapterIndexRange(args);
      return range === null ? null : { main: range, kind: CHAPTER_INDEX_KIND };
    }
    // 查名字（第 2a 步）：「沈砚（名字）」——查的是名字索引里的那一个，点了跳到「过程」里那一步。
    case "lookup_name": {
      const name = lookupNameOf(args);
      return name === null ? null : { main: name, kind: LOOKUP_NAME_KIND };
    }
    // 第 2b 步：「全书（地图）」「第 5 章为止（未回收的事）」——读的是索引层，不是哪一章的正文；点了跳到「过程」里那一步。
    case "read_book_map":
      return { main: "全书", kind: BOOK_MAP_KIND };
    case "read_open_threads": {
      const asked = openThreadsAsked(args);
      if (asked === null) return null;
      return { main: asked.upTo === null ? "全书" : `第 ${asked.upTo} 章为止`, kind: OPEN_THREADS_KIND };
    }
    // 同一处的几个版本（单子 order-be-ai-sees-versions）：读的是这条对话里的提议，不是书里哪一样；点了跳到「过程」里那一步。
    case "read_proposal_versions":
      return { main: "同一处的几个版本", kind: PROPOSAL_VERSIONS_KIND };
    // 前面的对话（单 33 第二步）：「第 3–5 轮（对话）」——读的是这条对话自己前面的几轮，不是书里哪一样；点了跳到「过程」里那一步。
    case "read_earlier_rounds": {
      const range = earlierRoundsRange(args);
      return range === null ? null : { main: range, kind: EARLIER_ROUNDS_KIND };
    }
    /*
      读卡那一支（T7 R3 四合一）。「参考了」那一排列的是**这一轮读到手的东西**，而四种读法
      读的都是**同一张卡**——所以这里只报那张卡，类别照旧「设定卡」。

      ~~合并之前 `read_card_versions` 单报一句「设定卡 · 历次改动」。~~ 那一格现在由
      `include` 说，而「参考了」上的标签是给作者点回去用的（点它落到那张卡），带不带历次
      改动都落在同一处——把 `include` 印进这一排只会让同一张卡在那排里出现两个名字。
      读了哪几样由「过程」里那条摘要说（`readCardSummary`）。
    */
    case "read_card":
      return cardBasis(args, lookupCardLabel, "设定卡", SETTING_CARD_KINDS, "id");
    case "read_plan_node":
      return cardBasis(args, lookupCardLabel, "计划节点", PLAN_NODE_KINDS);
    case "read_material":
      return cardBasis(args, lookupCardLabel, "参考资料", MATERIAL_KINDS);
    // 读了哪一条笔记（2026-10-05）。只列出全部那一次不指向哪一条，不进这一排（`cardBasis` 拿不到参数就是 `null`）。
    case "read_note":
      return cardBasis(args, lookupCardLabel, "笔记", NOTE_KINDS);
    /*
      出场、别名这两支**读的也是一张卡**，所以「参考了」里就该出现那张卡——和
      `read_setting_card` 指的是同一样东西，类别词也照旧是「设定卡」，这里没有新造任何说法。

      补这两支是 2026-09-19 加守卫时发现的：它们从落地起就没进过这个 switch，而屏幕上只是
      少了一个标签，没有任何一条判据会红。合同那三道探针只跑 `toolSummary`，够不到这一层。
    */
    /*
      写作守则（作者 10-14：「读取技能的话，也要添加到 参考了 的那些小标记里」）。它读的和 `read_skill` 读「写作守则」那一项是同一份
      （`agent.py` 系统提示里那一句），标签同那一项：「写作守则（技能）」，两样都读了按行去重只剩一个（`collectBasis`）。~~进不了「参考了」：
      不指向作者能点开的东西~~——点标签照这一排的规矩跳到「过程」里那一步（`toolId`），不必落到书里。
    */
    case "read_writing_rules":
      return { main: WRITING_RULES_NAME, kind: SKILL_KIND };
    // `read_skill` 不在这里：标签的名字要回包里的 `name`（不是 AI 传进来的那一格），这一层只看参数，见 `collectBasis`。
    case "read_timeline":
      return plain(timelineBasis(args, lookupTimePointTitle));
    case "search_manuscript":
      return plain(searchBasis(args));
    /*
      章节目录（2026-09-24）。「参考了」那一排说这一轮看过哪一份目录：全书的，还是某一卷的。**不印页码**——翻了三页是三次调用，
      三个标签写着同一样东西会被下面的去重收成一个（`collectBasis`），这正是要的：作者读到的是「它看过全书目录」，第几页由「过程」
      里那条摘要说。
    */
    case "list_chapters":
      return plain(listChaptersBasis(args, lookupChapterName));
    case "list_story_lines":
      return { main: "故事线", kind: null };
    case "list_card_categories":
      return { main: "设定卡分类", kind: null };
    case "read_context_list":
      // 清单那一份**整份就是一样东西**，不按焦点拆：作者要核的是「这一轮送出去的
      // 是哪一份」，而那一份原文就摆在下面的抽屉里（`本轮上下文清单`），这一行只
      // 负责说它在场。焦点进这一行会和 `toolSummary` 那句重复，而且长得多。
      return { main: "本轮上下文清单", kind: null };
    default:
      // 十二个 `propose_*` 和所有未登记的工具都落在这里。**这一支永远只返回 null。**
      return null;
  }
}

/**
 * 「根据」那一行里的章：`第三章 入司` / `第三章 入司 · 第 12 段` / `第三章 入司 · 第 12–14 段`。
 *
 * 段号换算走 `paragraphRange`，**这里一个 `+ 1` 都没有**，理由见那一段。
 *
 * `first === last` 收成一个段号（`第 12 段`），不印 `第 12–12 段`：一段就是一段，
 * 写成区间是在说「这里有好几段」。这一支同时盖住两种 args——`[11, 12)`（作者在
 * 派工单里点名的那一支）和只给上界的 `[0, 1)`（那一支单子的表里没有，但它落在
 * 同一条规矩下，另立一支只会多一种说法）。
 */
function chapterBasis(args: Dict, lookupChapterName: LookupChapterName): string | null {
  const chapterId = requiredString(args, "chapter_id");
  if (chapterId === null) return null;
  const name = chapterName(chapterId, lookupChapterName);

  const range = paragraphRange(args);
  if (range === MALFORMED) return null;

  switch (range.kind) {
    case "whole":
      return name;
    case "head":
      return `${name} · ${paragraphClause(1, range.last)}`;
    case "tail":
      return `${name} · 第 ${range.first} 段起`;
    case "span":
      return `${name} · ${paragraphClause(range.first, range.last)}`;
  }
}

/** 见 `chapterBasis`：一段印一个号，多段才印区间。 */
function paragraphClause(first: number, last: number): string {
  return first === last ? `第 ${first} 段` : `第 ${first}–${last} 段`;
}

/**
 * 卡 / 计划节点 / 资料那四支共用的形状：`沈砚（设定卡）`、`入司这一段（计划节点）`、
 * `唐代官制（资料）`、`沈砚（设定卡 · 历次改动）`。
 *
 * **走 `cardLabel`，不原样回显 `title_or_id`。** 「根据」这一行是作者拿去核对的
 * 索引，印一串 ULID 等于没说；`cardLabel` 查得到就印现在的标题，查不到才退回原值
 * （同 `chapterName` / `timePointTitle` 那条规矩）。
 *
 * ~~⚠️ `toolSummary` 那四支今天**没有**走 `cardLabel`（`echoSummary` /
 * `readCardVersionsSummary` 把 `title_or_id` 原样回显），所以同一次调用在摘要行和
 * 这一行上可能一个印 id、一个印标题。那是那四支自己的账，不在这一单的范围里。~~
 * 那笔账已经还了：摘要行那四支现在也走 `cardLabel`（经 `cardTitleSummary`），
 * **同一次调用在摘要行和这一行上印的是同一个名字**。这一条不是靠两边各写一遍同样
 * 的代码维持的，是靠两边都只经过 `cardLabel`；钉住它的是
 * `toolSummary.test.ts` 里「同一次调用，摘要行和「根据」行说的是同一张卡」——
 * **只改其中一侧，那条就红。**
 *
 * ~~`read_material` 这一支**注定查不到**：`LookupCardLabel` 只认概念、关系、计划节点
 * 三种（见它自己那一段，照 `design.md` §4.3），不认参考资料。于是资料那一行退回原值。
 * 好在这个参数叫 `title_or_id`，模型多半直接写标题，退回原值通常仍然是个人话；
 * 真写了 id 就会露出一串 ULID。补不补第六张查表是另一件事，不在这一单里定。~~
 * 那张表已经补了：`LookupCardLabel` 认第四种 `"material"`，接线在
 * `VariantAWrite.tsx` 的 `planWork.materials` 那一支。于是资料这一行**真的能查到、
 * 也真的能查不到**，不再是一段没有变异抓得住的死码。
 *
 * `kinds` 是这一支认哪一族（见 `SETTING_CARD_KINDS` 那一段）。**四支各传各的，不许
 * 缺省**：缺省意味着「哪一族都认」，而那正是这一单要治的那个错位。
 *
 * 交回的是拆开的两半（名字、类别），拼成 `沈砚（设定卡）` 那一行是 `basisLine` 的事——协作栏的「参考了」标签
 * 要把类别画成名字后面一个小一号的字（`basisSources`），不该从拼好的那一行里再用正则拆回去。
 */
/**
 * 「参考了」里指着一张卡的那几支。
 *
 * `param` 要传进来，**不写死 `title_or_id`**：出场和别名那两个工具的那一格在合同里叫
 * `card_id_or_title`（后端两批做的，名字没统一）。写死的时候它们俩根本进不了这一行——
 * 2026-09-19 补守卫时才发现（见 `tool-contract-coverage.test.ts`）。
 */
function cardBasis(
  args: Dict,
  lookupCardLabel: LookupCardLabel,
  kindWord: string,
  kinds: readonly CardKind[],
  param = "title_or_id",
): BasisPart | null {
  const titleOrId = requiredString(args, param);
  if (titleOrId === null) return null;
  return { main: cardLabel(titleOrId, lookupCardLabel, kinds), kind: kindWord };
}

/**
 * `时间轴` / `时间轴 · 在「元和三年春」`。
 *
 * 没给 `at` 不是残缺的 args，是另一件事（整条时间轴），同 `readTimelineSummary`。
 * 给了就走 `timePointLabel`——`origin` 印「初始」，别的换标题，换不到退回 id。
 */
function timelineBasis(args: Dict, lookupTimePointTitle: LookupTimePointTitle): string | null {
  const at = args["at"];
  if (at === null || at === undefined) return "时间轴";

  const timePointId = requiredString(args, "at");
  if (timePointId === null) return null;
  return `时间轴 · 在「${timePointLabel(timePointId, lookupTimePointTitle)}」`;
}

/**
 * `搜索「喝酒」` / `搜索「喝酒」 · 限 3 章`。
 *
 * 搜索的「根据」是**这一次搜了什么**，不是搜出了什么：搜出来的那几段各自是不是
 * 根据，要看 agent 接着有没有真的去读它们——读了就有各自的 `read_chapter` 那一行。
 * 把命中条数写进这一行，等于替它认下了一批它可能一眼都没看的段落。
 *
 * `chapter_ids` 缺省和空数组折进同一支，抄的是 `searchTextSummary`：两种写法后端
 * 读回来是同一个范围，界面上说成两句话，作者会以为发生了两件事。
 */
/** 「参考了」里那条搜索。**T7 R3 起那一格叫 `query`**（合并之前叫 `keyword`）。 */
function searchBasis(args: Dict): string | null {
  const keyword = requiredString(args, "query");
  if (keyword === null) return null;

  const chapterIds = args["chapter_ids"];
  if (chapterIds === null || chapterIds === undefined) return `搜索「${keyword}」`;
  if (!Array.isArray(chapterIds)) return null;
  if (chapterIds.length === 0) return `搜索「${keyword}」`;
  return `搜索「${keyword}」 · 限 ${chapterIds.length} 章`;
}

/**
 * 一轮的工具调用 → 「根据：」那一块要印的几行。纯函数，顺序就是调用顺序。
 *
 * **作者 2026-09-11 裁决：读过的全都列，一样不落。** 他选中的那一屏是五行——两章
 * 正文、两张设定卡、一次搜索——「（这一轮它翻过的，一样不落）」。所以这一层**只有
 * 两把闸**：没读到的（第 1 步）不算读过，完全重复的（第 4 步）不说两遍。除此之外
 * 一律不筛，**尤其不许按「模型自己说它用了哪几处」来挑**——这一行行是软件记下来
 * 的，AI 编不了；按它的自述挑，这一块就退回成又一段 AI 生成的字。
 *
 * 代价是明说过、也被接受了的：有时会有五六行，其中两三行其实没派上用场。
 *
 * 五步，每一步都有它自己的用例（判据见派工单 §八）：
 *
 * 1. **`missed` 的那次不算根据。** 查不到的那一次读，agent 手上什么都没拿到；把它
 *    列进「根据」，等于告诉作者「我读了沈砚这张卡」，而事实是那张卡不存在。
 *    `rounds.ts` 的 `hiddenFromAuthor` 挡不住它——那一条只认 `error`，`found: false`
 *    在它眼里是一次正常返回（那是对的，工具列表里它该在场）。
 * 2. **`args` 解不开就跳过**，不编。同文件头那条：编一句比留空更糟。
 * 3. `basisLine` 说不出来（`propose_*`、未登记的工具、残缺的 args）就跳过。
 * 4. **完全相同的行去重，保留第一次出现的位置。** 一轮里 agent 常常把同一章读两
 *    遍（先整章、再回头读同一段），两行一模一样的字在屏幕上只是噪音，而它并没有
 *    多说一样东西。不同的行哪怕挨着也各留各的。
 * 5. **不排序。** 调用顺序就是 agent 的推理顺序，按字典序或按工具名重排一遍，作者
 *    就再也看不出它是先搜后读还是先读后搜。
 *
 * 参数收的是**结构上够用的最小类型**，不是 `ToolTrace`：这一层只需要三个字段，
 * 收具体类型会把 `agent/rounds.ts` 拴死在 `toolSummary.ts` 上。写成泛型约束而不是
 * `tools: readonly { name; args; missed }[]` 是**必须的，别顺手改简单**——理由和
 * `history/versions.ts` 的 `versionTitle` 一模一样（那一段 docstring 讲得更细）：
 * 后者会触发 TypeScript 对**新鲜对象字面量**的多余属性检查，调用处直接写一个带
 * 别的字段的字面量进来就是 `TS2353`，而那正是测试里最自然的写法。
 */
export function basisLines<
  T extends { readonly name: string; readonly args: string; readonly missed: boolean },
>(
  tools: readonly T[],
  lookupChapterName: LookupChapterName,
  lookupTimePointTitle: LookupTimePointTitle,
  lookupCardLabel: LookupCardLabel,
  lookupBeatTitle: LookupBeatTitle,
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount,
  nowTimeId: string | null,
): string[] {
  return collectBasis(
    tools,
    lookupChapterName,
    lookupTimePointTitle,
    lookupCardLabel,
    lookupBeatTitle,
    lookupPlanNodeDescendantCount,
    nowTimeId,
  ).map((entry) => entry.line);
}

/**
 * 协作栏「参考了」那一排标签的一项：`basisLines` 同一行，拆开成名字和类别，再指回它来自哪一次调用（点标签
 * 就是跳到「过程」里那一步，`toolId` 是那一步的锚）。
 */
export type BasisSource = {
  /** 拼好的那一行，和 `basisLines` 印的字一模一样。 */
  readonly line: string;
  readonly main: string;
  /** `设定卡` / `计划节点` / `资料` / `设定卡 · 历次改动`；章、时间轴、搜索、清单是 `null`。 */
  readonly kind: string | null;
  /** 这一项来自哪一次调用。重复的行只留第一次，`toolId` 也是第一次那一次的。 */
  readonly toolId: string;
};

/**
 * 同 `basisLines`，每一行拆开、带着来源。**两者走同一个 `collectBasis`**：五步闸门、去重、顺序只写一次，
 * 同一轮在「根据」口径下说的东西，两边永远是同一批。
 */
export function basisSources<
  T extends {
    readonly id: string;
    readonly name: string;
    readonly args: string;
    readonly missed: boolean;
  },
>(
  tools: readonly T[],
  lookupChapterName: LookupChapterName,
  lookupTimePointTitle: LookupTimePointTitle,
  lookupCardLabel: LookupCardLabel,
  lookupBeatTitle: LookupBeatTitle,
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount,
  nowTimeId: string | null,
): BasisSource[] {
  return collectBasis(
    tools,
    lookupChapterName,
    lookupTimePointTitle,
    lookupCardLabel,
    lookupBeatTitle,
    lookupPlanNodeDescendantCount,
    nowTimeId,
  ).map((entry) => ({
    line: entry.line,
    main: entry.part.main,
    kind: entry.part.kind,
    toolId: tools[entry.index].id,
  }));
}

/** 「参考了」里技能那一格的类别字（同「沈砚（设定卡）」里的「设定卡」）。 */
const SKILL_KIND = "技能";
/** 「参考了」里读章索引那一格的类别字（「第 1–30 章（章索引）」）。 */
const CHAPTER_INDEX_KIND = "章索引";
/** 「参考了」里查名字那一格的类别字（「沈砚（名字）」）。 */
const LOOKUP_NAME_KIND = "名字";

/** 「参考了」里全书地图、未回收的事那两格的类别字（第 2b 步）。 */
const BOOK_MAP_KIND = "地图";
const OPEN_THREADS_KIND = "未回收的事";
/** 「参考了」里同一处几个版本那一格的类别字（「同一处的几个版本（提议）」）。 */
const PROPOSAL_VERSIONS_KIND = "提议";
/** 「参考了」里前面几轮那一格的类别字（「第 3–5 轮（对话）」，单 33 第二步）。 */
const EARLIER_ROUNDS_KIND = "对话";

/**
 * `read_earlier_rounds` 读的是第几轮到第几轮：「第 3–5 轮」；不给 `to_round`、或者和 `from_round` 一样是「第 3 轮」。轮号不是正整数、
 * 读到的比读起的小（参数坏了）→ `null`。一次最多 5 轮是后端管的（多了它只回前 5 轮），这里照 AI 要的说。
 */
function earlierRoundsRange(args: Record<string, unknown>): string | null {
  const whole = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1;
  const from = args.from_round;
  const to = args.to_round;
  if (!whole(from)) return null;
  if (to === undefined || to === null || to === from) return `第 ${from} 轮`;
  if (!whole(to) || to < from) return null;
  return `第 ${from}–${to} 轮`;
}

/**
 * `read_open_threads` 问的是什么：到第几章为止（不给 → `null`，后端按账记到的那一章）、要不要最近回收的几件（不给、0 → 0）。
 * 章号不是正整数、件数不是非负整数（参数坏了）→ `null`。
 */
function openThreadsAsked(args: Record<string, unknown>): { upTo: number | null; recent: number } | null {
  const upTo = args.up_to_chapter ?? null;
  const recent = args.recent_resolved ?? 0;
  if (upTo !== null && !(typeof upTo === "number" && Number.isInteger(upTo) && upTo >= 1)) return null;
  if (!(typeof recent === "number" && Number.isInteger(recent) && recent >= 0)) return null;
  return { upTo, recent };
}

/** `lookup_name` 查的那个名字（去掉首尾空白）；空的、不是字串（参数坏了）→ `null`。 */
function lookupNameOf(args: Record<string, unknown>): string | null {
  return typeof args.name === "string" && args.name.trim() !== "" ? args.name.trim() : null;
}

/**
 * `read_chapter_index` 读的是哪一段：「第 3–8 章」，只给起点是「第 3 章起」（后端从起点往后读 30 章，`CHAPTER_INDEX_LIMIT`）。
 * 起点不给是第 1 章（同后端的缺省）。章号不是正整数（参数坏了）→ `null`。
 */
function chapterIndexRange(args: Record<string, unknown>): string | null {
  const whole = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1;
  const from = args.from_chapter === undefined || args.from_chapter === null ? 1 : args.from_chapter;
  const to = args.to_chapter;
  if (!whole(from)) return null;
  if (to === undefined || to === null) return `第 ${from} 章起`;
  if (!whole(to)) return null;
  return from === to ? `第 ${from} 章` : `第 ${from}–${to} 章`;
}
/** 写作守则那一项技能的名字（`backend/skills.py` 的 `WRITING_RULES_SKILL_NAME`）。 */
const WRITING_RULES_NAME = "写作守则";

function skillBasis(name: string | null | undefined): BasisPart | null {
  return typeof name === "string" && name.trim() !== "" ? { main: name, kind: SKILL_KIND } : null;
}

/**
 * 作者在「上下文」里点名这一轮直接带上的技能（作者 10-10，`forcedSkills`）也进「参考了」：这一轮是照它们做的，正文随这一轮附上。
 * 排在最前（「过程」里它们也是第 1 步，`roundSteps`），和读到的那几样一起按行去重（AI 又读了同一项，只留这一个）。点它落到「过程」
 * 里那一步（`FORCED_SKILLS_STEP_ID`）。名字是那一轮记下的名字（`collab.py` 存的 `name`），不是 id。
 */
export const FORCED_SKILLS_STEP_ID = "forced-skills";

export function withForcedSkills(
  skills: readonly { readonly id: string; readonly name: string }[],
  sources: readonly BasisSource[],
): BasisSource[] {
  const out: BasisSource[] = [];
  const seen = new Set<string>();
  const push = (source: BasisSource) => {
    if (seen.has(source.line)) return;
    seen.add(source.line);
    out.push(source);
  };
  for (const skill of skills) {
    const part = skillBasis(skill.name);
    const line = lineOf(part);
    if (part === null || line === null) continue;
    push({ line, main: part.main, kind: part.kind, toolId: FORCED_SKILLS_STEP_ID });
  }
  sources.forEach(push);
  return out;
}

/** `basisLines` 抬头那五步的本体。`index` 是那一行来自第几次调用。 */
function collectBasis<
  T extends {
    readonly name: string;
    readonly args: string;
    readonly missed: boolean;
    /** 读技能读到手的那一项的名字（`rounds.ts` 的 `ToolTrace.skillName`），别的工具没有这一格。 */
    readonly skillName?: string | null;
  },
>(
  tools: readonly T[],
  lookupChapterName: LookupChapterName,
  lookupTimePointTitle: LookupTimePointTitle,
  lookupCardLabel: LookupCardLabel,
  lookupBeatTitle: LookupBeatTitle,
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount,
  nowTimeId: string | null,
): { line: string; part: BasisPart; index: number }[] {
  const entries: { line: string; part: BasisPart; index: number }[] = [];
  const seen = new Set<string>();
  tools.forEach((tool, index) => {
    if (tool.missed) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(tool.args);
    } catch {
      return;
    }

    /*
      读技能那一支（作者 10-14）：标签主名是**回包里的技能名**（`skillName`，同一个技能 AI 可能写文件夹名、可能写名字），类别字写「技能」。
      同一个技能读几次、带不带 `path`，都只出一个标签——同 `read_card` 那一支「四种读法读的都是同一张卡，只报那张卡」，读了哪个文件由
      「过程」说。没读到的（`found: false`）在上面 `missed` 那一道就挡掉了，`skillName` 也是 `null`。
    */
    const part =
      tool.name === "read_skill"
        ? skillBasis(tool.skillName)
        : basisPart(
            tool.name,
            parsed,
            lookupChapterName,
            lookupTimePointTitle,
            lookupCardLabel,
            lookupBeatTitle,
            lookupPlanNodeDescendantCount,
            nowTimeId,
          );
    const line = lineOf(part);
    if (part === null || line === null) return;
    if (seen.has(line)) return;
    seen.add(line);
    entries.push({ line, part, index });
  });
  return entries;
}

/**
 * 拆 / 合那两支的句子（`propose_chapter_structure` / `propose_beat_structure`）。
 *
 * 章和节拍**共用这一份**：合并之后两族的签名一模一样（`action` / `ids` / `split_at_text` /
 * `new_title` / `keep_id`），句式也只差一个词（「章」还是「节拍」）。各写一份的话，哪天
 * 拆章那一句改了、拆节拍那一句没跟上，屏幕上同一件事有两种说法。
 *
 * 措辞逐字照搬合并之前那四个工具的原句。
 */
function structureSummary(
  args: Dict,
  word: string,
  nameOf: (id: string) => string,
): string | null {
  const ids = args["ids"];
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) return null;
  switch (requiredString(args, "action")) {
    case "split": {
      // 拆：只认一个目标，从哪儿起拆由 `split_at_text` 说。
      const at = requiredString(args, "split_at_text");
      if (ids.length === 0 || at === null) return null;
      return `${named(word === "章" ? "chapter.split" : "beat.split")} · ${nameOf(ids[0])} · 从「${at.slice(0, 8)}」起`;
    }
    case "merge": {
      const keep = requiredString(args, "keep_id");
      if (keep === null) return null;
      return `${named(word === "章" ? "chapter.merge" : "beat.merge")} · ${ids.map(nameOf).join("、")} · 保留${nameOf(keep)}`;
    }
    default:
      return null;
  }
}

/**
 * `list_chapters` 那一行（2026-09-24，作者：「现在工具调用章节列表好像会被截断？那后面的章节还能看到，还能请求么」）。
 *
 * 三格都进句子：看的是全书还是哪一卷（`volume_id` 走 `lookupChapterName`——产品里那一个也认卷 id，换不到原样显示 id），这一页是
 * 第几章到第几章（`offset` / `limit`，后端缺省 0 / 50，同 `backend/agent.py` 的 `CHAPTER_CATALOG_DEFAULT_LIMIT`）。页码是作者核
 * 「它是不是只看了第一页」的唯一依据，所以不省。说的是**要的**那一段，不是回来了几章：回来多少在「过程」底下那几行里（`READERS`）。
 */
const CHAPTER_CATALOG_DEFAULT_LIMIT = 50;

function listChaptersSummary(args: Dict, lookupChapterName: LookupChapterName): string | null {
  const scope = listChaptersScope(args, lookupChapterName);
  if (scope === null) return null;
  const offset = args["offset"] ?? 0;
  const limit = args["limit"] ?? CHAPTER_CATALOG_DEFAULT_LIMIT;
  if (typeof offset !== "number" || typeof limit !== "number" || offset < 0 || limit < 1) return null;
  return `${TOOL_NAMES_IN_CHINESE.list_chapters} · ${scope} · 第 ${offset + 1}–${offset + limit} 章`;
}

/** 看的是哪一份目录：`全书`，或者 `「卷名」`。`volume_id` 给了个不是字符串的东西就说不出话（`null`）。 */
function listChaptersScope(args: Dict, lookupChapterName: LookupChapterName): string | null {
  const volumeId = args["volume_id"];
  if (volumeId === null || volumeId === undefined) return "全书";
  if (typeof volumeId !== "string" || volumeId === "") return null;
  return `「${chapterName(volumeId, lookupChapterName)}」`;
}

function listChaptersBasis(args: Dict, lookupChapterName: LookupChapterName): string | null {
  const scope = listChaptersScope(args, lookupChapterName);
  return scope === null ? null : `${scope}章节目录`;
}

/**
 * 「读了技能「打斗场面」」；读的是技能文件夹里别的文件时「读了技能「打斗场面」里的 refs/招式.md」。
 *
 * `skill` 是 AI 给的那一格，id（文件夹名）或名字后端都认；系统提示里列的是名字，所以多半就是名字，
 * 原样印——同别处「换不到就原样」那条。只有写作守则那一项的 id（`managed:writing-rules`）换成它的
 * 名字：那串英文是程序起的，作者从没见过它。
 *
 * `path` 缺席 / `null` / 空串都是「读的是 `SKILL.md` 本身」（后端同一个口径），给了个不是字符串的
 * 东西就说不出话。
 */
function readSkillSummary(args: Dict): string | null {
  const skill = requiredString(args, "skill");
  if (skill === null) return null;
  const name = skill === WRITING_RULES_SKILL_ID ? "写作守则" : skill;
  const path = args["path"];
  if (path === null || path === undefined || path === "") return `读了技能「${name}」`;
  if (typeof path !== "string") return null;
  return `读了技能「${name}」里的 ${path}`;
}

/**
 * 找文风样子（第 2e 步，单子 order-fe-step2e-style-examples：~~按意思找「一句话描述的场面」~~，改成按人物找对白、按场面关键词找）：
 * 「找了「沈砚」的对白样子」「找了「沈砚」在「青绫纸」附近的对白样子」「找了「雨夜 对峙」的场面样子」。
 *
 * 人物是 `name`，没给才拿 `viewpoint_card_id` 换卡名（后端卡 id 优先认人，可句子里写作者给的那个叫法更好认；两个都给时卡 id 那一格不进句子，
 * 豁免见 `toolSummary.test.ts`）。`kind`：对白 / 叙述 / 段落（给了人物时 `any`）/ 场面（只给关键词时）；`auto` 照后端的缺省（有人物算对白）。
 * 老记录里的 `query`（按意思找那时候的参数）照旧印成老那一句。
 */
function styleExamplesSummary(args: Dict, lookupCardLabel: LookupCardLabel): string {
  const name = typeof args.name === "string" && args.name.trim() !== "" ? args.name.trim() : null;
  const card = typeof args.viewpoint_card_id === "string" && args.viewpoint_card_id !== "" ? args.viewpoint_card_id : null;
  const person = name ?? (card === null ? null : cardLabel(card, lookupCardLabel, SETTING_CARD_KINDS));
  const keywords = typeof args.keywords === "string" && args.keywords.trim() !== "" ? args.keywords.trim() : null;
  if (person === null && keywords === null) {
    return typeof args.query === "string" && args.query ? `找了「${args.query}」的文风样本` : "找了同类场面的样子";
  }
  const kind = args.kind;
  const what =
    kind === "narration" ? "叙述" : kind === "any" ? (person === null ? "场面" : "段落") : kind === "dialogue" || person !== null ? "对白" : "场面";
  if (person !== null && keywords !== null) return `找了「${person}」在「${keywords}」附近的${what}样子`;
  return `找了「${person ?? keywords}」的${what}样子`;
}

/**
 * 搜索那一句（T7 R3 合并之后）：「搜索「…」」，给了章就「在 N 章里搜索「…」」。
 *
 * ~~按 `mode` 分两句（`semantic` 那一支说「按意思找了「…」」，`chapter_ids` 不进那一句）~~：作者 10-26 定删掉嵌入模型（第 2f 步），`mode`
 * 只剩 `keyword` 一档。删之前那几轮老记录里的 `mode: "semantic"` 也印这一句——书里没有一本建过那个索引（CONTROL 10-26 核过），那几次后端都是
 * 退回关键词找的，底下那一行（`stepDescription` 的 `retiredModeLine`）照印后端当时写进记录的那句为什么。
 */
function searchManuscriptSummary(args: Dict): string | null {
  const query = requiredString(args, "query");
  if (query === null) return null;

  const chapterIds = args["chapter_ids"];
  if (chapterIds === null || chapterIds === undefined) return `搜索「${query}」`;
  if (!Array.isArray(chapterIds)) return null;
  if (chapterIds.length === 0) return `搜索「${query}」`;
  return `在 ${chapterIds.length} 章里搜索「${query}」`;
}

/**
 * `read_chapter` 这一次读的是哪一段到哪一段，**已经换算成 1 起闭区间**。
 *
 * 四支各是一件不同的事，不是同一句话的四种排版：
 *
 * - `whole` —— 两端都没给，整章。
 * - `head` —— 只给了上界 `[0, e)`：从头起 `last` 段。`last` 既是段数也是最后一段
 *   的 1 起段号（`[0, e)` 就是第 1 段到第 e 段），两个调用方各取所需，不是巧合
 *   也不是重载——0 起半开的左端是 0 的时候这两个数**本来就相等**。
 * - `tail` —— 只给了下界 `[s, s+100)`：从 `first` 段起，上界是后端的事，不进句子。
 * - `span` —— 两端都给了 `[s, e)`：`first` 到 `last`。
 *
 * 段号的换算**只在这一个函数里做**（`design.md` §5）。措辞留在各自的调用方
 * （`readChapterSummary` 印「读取 …」，`basisLine` 印「根据」那一行），换算在这里。
 *
 * 为什么这条是这个文件里最硬的一条：两处换算迟早差一，而差一在这里不是显示
 * 瑕疵——`第 5–105 段` 和 `第 6–105 段` 说的是**两组不同的段落**，印错就是把作者
 * 读过的那一批说成另一批。
 *
 * 判据：把下面那个 `start + 1` 改成 `start`，`readChapterSummary` 的老用例和
 * `basisLine` 的新用例**必须一起红**。只红一边，就说明有人又抄了一份换算。
 */
type ParagraphRange =
  | { kind: "whole" }
  | { kind: "head"; last: number }
  | { kind: "tail"; first: number }
  | { kind: "span"; first: number; last: number };

function paragraphRange(args: Dict): ParagraphRange | typeof MALFORMED {
  const start = paragraphIndex(args["paragraph_start"]);
  const end = paragraphIndex(args["paragraph_end"]);
  if (start === MALFORMED || end === MALFORMED) return MALFORMED;

  if (start === null) {
    // 两端都是 null：整章（后端的上限 100 段是它的事，句子里不提）
    if (end === null) return { kind: "whole" };
    // [0, e)
    return { kind: "head", last: end };
  }
  // **0 起半开 → 1 起闭区间，全仓就这一行。**
  const first = start + 1;
  // [s, s+100)
  if (end === null) return { kind: "tail", first };
  // [s, e)
  return { kind: "span", first, last: end };
}

/**
 * 段号那套 0 起半开 → 1 起闭区间的换算**不在这里**，在 `paragraphRange` 头上——
 * 那一段 docstring 连同它的判据一起搬过去了。这里只管措辞。
 */
function readChapterSummary(args: Dict, lookupChapterName: LookupChapterName): string | null {
  const chapterId = requiredString(args, "chapter_id");
  if (chapterId === null) return null;
  const name = chapterName(chapterId, lookupChapterName);

  const range = paragraphRange(args);
  if (range === MALFORMED) return null;

  switch (range.kind) {
    case "whole":
      return `读取 ${name}`;
    case "head":
      return `读取 ${name} 前 ${range.last} 段`;
    case "tail":
      return `读取 ${name} 第 ${range.first} 段起`;
    case "span":
      return `读取 ${name} 第 ${range.first}–${range.last} 段`;
  }
}

/**
 * 换不到就**原样显示 id**（`design.md` §4.3）：不留空、不写「未知章节」——
 * 「未知」是一句比 id 信息量更少的话，而 id 至少还能被搜索。
 *
 * 空串按「换不到」处理，理由同上：空串就是留空。
 */
function beatName(beatId: string, lookupBeatTitle: LookupBeatTitle): string {
  return nameOr(beatId, lookupBeatTitle(beatId), "一个节拍");
}

/**
 * `noun`：查不到、原值又像编号时说成「书里没有的〈它〉」（`nameOr`）。章、卷、故事线都借这一条查（同一张查表），所以名词由调用处给，
 * 缺省是章。
 */
function chapterName(chapterId: string, lookupChapterName: LookupChapterName, noun = "一章"): string {
  return nameOr(chapterId, lookupChapterName(chapterId), noun);
}

/**
 * 后端起点那个虚拟时刻的 id（`agent_tools.py` 里 `origin_point` 出的
 * `{"id": "origin", "title": "初始"}`）。
 *
 * **和真实时刻 id 撞不上，靠的是字母表不是运气**：真 id 是 ULID，字母表在
 * `ids.ts` —— Crockford base32，全大写，一个小写字母都没有。
 */
const ORIGIN_TIME_POINT_ID = "origin";

/**
 * 在场区间上界那一头的「没有边」。**它不是一个时刻 id**，是 69-BE 定给 AI 的一个
 * 词：`exists_until: "forever"` = 一直到最后。下界那一头的词是 `"origin"`，和上面
 * 那个常量是同一个字符串、同一个后端记号，所以直接复用它，不另起一个。
 *
 * 和真实时刻 id 撞不上，靠的是同一件事：真 id 是 ULID，全大写。
 *
 * 人手编辑那一路早就有这两个词（`variants/TensedEditor.tsx` 的
 * `unbound: "initial" | "forever"`），不是这里新造的。
 */
const FOREVER_TIME_POINT_ID = "forever";

/**
 * 「此刻」那个别名。**它不是时刻 id，是一个词**，和 `origin` / `forever` 一样是后端
 * 写在说明书上给 AI 用的：`agent_tools.py` 的 `resolve_at_alias` 认它。模型按说明书
 * 写 `at: "now"` 完全合法，所以面板必须认识它。
 *
 * 不认识会怎样：`timePointTitle` 换不到标题就原样显示 id（那条兜底本身没错，是 69-FE
 * 专门钉住的），于是作者屏幕上出现「读取时间点 · now」（2026-09-12 之前这一族叫「读取时刻」）。错的不是那条兜底，是 `now`
 * 压根不该走到它跟前。
 */
const NOW_TIME_POINT_ALIAS = "now";

/**
 * 参数里装着**一个时刻 id** 的那几个槽——只有这几个槽里的 `now` 要换。
 *
 * 按 `contracts/agent-tools.json` 数出来的：`at` 出现在 `read_timeline` /
 * `read_context_list` / `propose_description_change`，`exists_from` / `exists_until`
 * 出现在 `propose_card_existence`。**没有第六个口子。**
 *
 * `read_card_versions` 的 `at_ids` **故意不在这张表里**。不是漏了，也不是「这一族有
 * 五个口子、补齐第五个」——它的摘要句只印个数（`${head} · ${atIds.length} 个时间点`），
 * `at_ids` 里的值一个都不会印到屏幕上，所以 `now` 从来走不到作者跟前，换了没有任何
 * 人看得见。**后端在 `at_ids` 里是解析 `now` 的**（`agent.py` 那一处），两边这处不
 * 对称是故意的：后端要拿那几个 id 去查数据，面板只数了个数。
 */
const TIME_POINT_ARG_KEYS = ["at", "exists_from", "exists_until"];

/**
 * 把 `now` 换成此刻那一刻的 id。**照抄 `backend/agent_tools.py` 的
 * `resolve_at_alias`，一个字不差**：`"now"` → 此刻的时刻 id；**没有此刻的时候
 * `"now"` 等价于 `"origin"`**；其它值原样不动。
 *
 * 两边同一条规矩这件事本身是判据：后端拿 `now` 去改的是哪一刻，面板上就得说哪一刻。
 * 面板自己另立一条（比如「没有此刻就说不出来」），作者读到的就和真正发生的事不是
 * 一回事了。
 *
 * 不改原来那个对象，没有 `now` 的时候连复制都不做：`args` 是模型原样吐出来的那串
 * JSON 解出来的，别处还要按原样读。
 */
function resolveNowAlias(args: Dict, nowTimeId: string | null): Dict {
  let resolved: Dict | null = null;
  for (const key of TIME_POINT_ARG_KEYS) {
    if (args[key] !== NOW_TIME_POINT_ALIAS) continue;
    resolved = resolved ?? { ...args };
    resolved[key] = nowTimeId ?? ORIGIN_TIME_POINT_ID;
  }
  return resolved ?? args;
}

/**
 * `at` 缺省就是「列出整条时间轴」（`agent.py` 里 `read_timeline_tool` 的
 * `at: str | None = None`），所以没有 `at` 不是残缺的 args，是另一件事。
 *
 * 起点那一支写「初始」不写「origin」：作者在时间轴上看见的就是「初始」两个字，
 * 界面上冒出三个英文字母只会让他去猜那是什么。
 */
function readTimelineSummary(args: Dict, lookupTimePointTitle: LookupTimePointTitle): string | null {
  const at = args["at"];
  if (at === null || at === undefined) return "读取时间轴";

  // 在场、但不是字符串或是空串：和别处同一条规矩——说不出后半句就只显示工具名。
  const timePointId = requiredString(args, "at");
  if (timePointId === null) return null;

  if (timePointId === ORIGIN_TIME_POINT_ID) return "读取时间点 · 初始";
  return `读取时间点 · ${timePointTitle(timePointId, lookupTimePointTitle)}`;
}

/** 和 `chapterName` 同一条规矩、同一个理由：换不到就原样显示 id，空串算换不到。 */
function timePointTitle(timePointId: string, lookupTimePointTitle: LookupTimePointTitle): string {
  return nameOr(timePointId, lookupTimePointTitle(timePointId), "一个时间点");
}

/** 同上，第三份：换不到就原样显示原值（像编号的换成一句话，`nameOr`），空串算换不到。 */
function beatTitle(beatId: string, lookupBeatTitle: LookupBeatTitle): string {
  return nameOr(beatId, lookupBeatTitle(beatId), "一个节拍");
}

/**
 * 读卡那一句（T7 R3 四合一之后）。
 *
 * 前半截照旧是「读取设定卡 · {卡名}」；后半截**按 `include` 逐样追加**——那是四合一之后
 * 唯一能分辨「这一次读到了什么」的那一格。四种读法在合并之前各是一个工具、各说各的话，
 * 现在写成一串 `· 历次改动 · 出场 · 别名`，词照搬原来那几句里的说法（~~「别名和称谓」~~：称谓作者 10-06 删了）。
 *
 * `current` 不追加：它是缺省那一样（「读取设定卡 · 沈砚」本身说的就是它），印出来是废话。
 * 一样都认不出来（`include` 缺了、不是数组、里面全是不认得的词）就只剩前半截——那时这一
 * 笔读的仍然是这张卡，只是说不清读了哪几样，比编一个出来强。
 *
 * `version_at_ids` 只在带 `versions` 时才有意思，跟在「历次改动」后面说几个时间点，同
 * 合并之前 `read_card_versions` 那一句。
 */
function readCardSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;
  const head = `读取设定卡 · ${cardLabel(id, lookupCardLabel, SETTING_CARD_KINDS)}`;

  const listed = Array.isArray(args["include"]) ? args["include"] : [];
  const parts: string[] = [];
  if (listed.includes("versions")) {
    /*
      `version_at_ids` **在场但不是数组 → 整句回 `null`**（同合并之前 `read_card_versions`
      那一支）：「没指定」和「指定了但 args 没存住」在屏幕上必须是两句不同的话——退回
      「变过的每一刻」等于告诉作者 agent 翻了整张卡的历史，而它其实是去翻某几刻、参数坏了。
    */
    const atIds = args["version_at_ids"];
    if (atIds !== null && atIds !== undefined && !Array.isArray(atIds)) return null;
    const when = Array.isArray(atIds) && atIds.length > 0 ? `${atIds.length} 个时间点` : "变过的每一刻";
    parts.push(`历次改动 · ${when}`);
  }
  if (listed.includes("appearances")) parts.push("出场");
  if (listed.includes("aliases_terms")) parts.push("别名");
  return parts.length === 0 ? head : `${head} · ${parts.join(" · ")}`;
}

/**
 * `read_context_list` 的三个可缺省槽共用的形状。**和 `placementClause` 的差别只在
 * 缺省那一支**，别把那边的照搬过来：
 *
 * - 缺省或 `null` —— 返回**空字符串**，这一节整个不出现。那边缺省是「另一件事」
 *   （挂在顶层 / 排在最前），有话可说；这边缺省是「没有这一节」——焦点就是整章、
 *   没有选中字、没有指定此刻。硬编一句「整章」是替 args 说话。
 * - 是个非空字符串 —— 出 `clause` 那一节。
 * - 在场、但不是字符串或是空串 —— 返回 `null`，整句话跟着退回工具名。同别处。
 *
 * 空串和 `null` 都是假值，所以调用处每一处都写成 `=== null` / `!== ""`，
 * 不写 `if (clause)`——那会把「这一节不出」和「说不出话」混成一件事。
 */
function optionalClause(
  args: Dict,
  key: string,
  clause: (value: string) => string,
): string | null {
  const raw = args[key];
  if (raw === null || raw === undefined) return "";
  const value = requiredString(args, key);
  if (value === null) return null;
  return clause(value);
}

/**
 * 重算本轮上下文清单(焦点, 此刻)。四个参数全是定位，四个都在句子里说话。
 *
 * 焦点在合同里是**摊平的一对** `chapter_id` / `beat_id`（`types.ts` 的
 * `NarrativePoint`）。~~章是必填——没有章这句话没有主语~~ 章不填就是整本书（2026-10-01），主语是「整本书」；另外三个各自
 * 可缺省，缺了那一节整个不出现，见 `optionalClause`。
 *
 * 「「{节拍标题}」这一节拍」这个措辞不是这里新发明的，抄的是 `contextList.ts` 里
 * `selectionSection` 那一处：同一件东西在两处各写一遍，迟早长歪。
 *
 * **`at` 缺省这一支和 `proposalTimePoint` 不一样，别照搬。** 上一版给的两条理由
 * 今天都不成立，逐条记在这里，免得下一个人照旧理由改回去：
 *
 * - 它说那边缺省归「初始」是抄的后端，引的是把缺省和 `"origin"` 一起归初始的
 *   那一行。**那一行已经删了。** 今天 `agent_tools.py` 的
 *   `propose_description_change` 是两件事：`at is None` 当场抛 `InvalidTarget`
 *   （「请写明要改哪一刻……」），只有 `"origin"` 才归到初始
 *   （`at_id = None if at == "origin" else at`）。
 * - 它说这个工具的后端尚未落地。**`read_context_list` 早就落地了**，就在
 *   `agent_tools.py` 里；它 `at` 缺省时传给 `build_context_list` 的是 `None`，
 *   而在那一层 `None` 和 `"origin"` 是**同一件事**（都是初始）。
 *
 * **所以缺省这一支面板上到底印不印「初始」，正在等作者定。** 在他答复之前这里一行
 * 行为都不动：缺省仍然整段不出现。`"origin"` 在场是另一回事——那是后端定死的记号，
 * 走 `timePointLabel`。
 */
function readContextListSummary(
  args: Dict,
  lookupChapterName: LookupChapterName,
  lookupBeatTitle: LookupBeatTitle,
  lookupTimePointTitle: LookupTimePointTitle,
): string | null {
  /*
    章**不填就是整本书**（2026-10-01：书里还没有章时协作钉在整本书上，后端这一格跟着成了可缺省的）。~~章是必填，缺了只留
    工具名~~。缺省和「坏了」照旧分开说：空串、不是字符串照旧只留工具名；节拍离了章没有着落，章不填却给了节拍也只留工具名。
  */
  const chapter = optionalClause(args, "chapter_id", (id) => chapterName(id, lookupChapterName));
  if (chapter === null) return null;
  const parts = [chapter === "" ? WHOLE_BOOK : chapter];

  const beat = optionalClause(
    args,
    "beat_id",
    (id) => `「${beatTitle(id, lookupBeatTitle)}」这一节拍`,
  );
  if (beat === null) return null;
  if (beat !== "" && chapter === "") return null;
  if (beat !== "") parts.push(beat);

  // 选区和 `anchored_text` 同一套：压掉空白、截到 12 个字。选中的往往是整段。
  const selection = optionalClause(args, "selection", (text) => `「${clipAnchor(text)}」`);
  if (selection === null) return null;
  if (selection !== "") parts.push(selection);

  const at = optionalClause(
    args,
    "at",
    (id) => `在「${timePointLabel(id, lookupTimePointTitle)}」`,
  );
  if (at === null) return null;
  if (at !== "") parts.push(at);

  return `重算上下文清单 · ${parts.join(" · ")}`;
}

/**
 * 提议那两个工具的句子说的是**这一笔提在哪儿**（定位），不是**它提成什么**（内容）。
 *
 * 内容那一侧由变更清单那一格完整显示。作者一轮里会连着看见好几笔提议
 * （`Merged(T, A1, …, An)` 就是这么一回事），把新正文、把理由塞进摘要行，三笔提议
 * 就是三行长文，一行也读不下去。这条界线在 `toolSummary.test.ts` 的
 * `PARAM_NOT_IN_SENTENCE` 上写死：那四个参数**故意**不进句子。
 */
/**
 * 改正文那一笔落在哪几段——**按工具参数那一套名字**读（T7 R2）。
 *
 * `action` 四支：`insert_after` / `replace_range` / `delete_range` / `replace_exact`。
 * 前三支各对上一个段号区间，最后一支走锚点那条老路（这里回空数组）。
 *
 * 和 `changeList.ts` 的 `paragraphTargets` **故意分开**：那一份读的是落库的 `target`
 * （`replace_from` / `delete_from` …），T7 说好了不改；这一份读的是模型送进来的 args。
 * 两份共用的是**措辞**（`paragraphSpanLabel`），不是读法——措辞一份就够，读法本来就是
 * 两套字段。
 */
function textChangeSpans(args: Dict): ParagraphSpan[] {
  const int = (key: string): number | null => {
    const value = args[key];
    return typeof value === "number" && Number.isInteger(value) ? value : null;
  };
  switch (requiredString(args, "action")) {
    case "insert_after": {
      const index = int("after_paragraph");
      return index === null ? [] : [{ of: "after", index }];
    }
    case "replace_range": {
      const from = int("from_paragraph");
      const to = int("to_paragraph");
      return from === null || to === null ? [] : [{ of: "replace", from, to }];
    }
    case "delete_range": {
      const from = int("from_paragraph");
      const to = int("to_paragraph");
      return from === null || to === null ? [] : [{ of: "delete", from, to }];
    }
    default:
      // `replace_exact`（走锚点那条老路）和认不出的 action：这里不认段号。
      return [];
  }
}

function proposeTextChangeSummary(
  args: Dict,
  lookupChapterName: LookupChapterName,
): string | null {
  const chapterId = requiredString(args, "chapter_id");
  if (chapterId === null) return null;
  /*
    **段号那一路排在前面**（T4）：新写法说的是「替换第 5–7 段」，`exact_text` 是空的。
    先判它，不然这一支会卡在下面那个 `requiredString` 上，整条摘要变成 `null`——屏幕上
    那一步就只剩工具名。

    措辞借的是 `changeList.ts` 的 `paragraphSpanLabel`，和卡上那一行是**同一份**：两处
    各写一句，作者会在同一轮里看见两种说法，还以为是两笔。

    **T7 R2 起，这一段读的是工具参数那一套名字**（`action` + `after_paragraph` /
    `from_paragraph` / `to_paragraph`），不是落库那一套（`replace_from` / `delete_from` …）。
    两套不一样是**故意的**：implement.md §12 定了「只改工具参数，落库的 `target` 一个字段
    不改」，所以 `changeList.ts` 的 `paragraphTargets` 照旧读落库那一套，一个字没动。
    这里另读一份，是因为这一层拿到的是模型送进来的 args。
  */
  const spans = textChangeSpans(args);
  if (spans.length > 0) {
    /*
      校验头也印出来，位置同老写法里那个锚点：「第 5–7 段」说的是在哪儿，那几个字说的
      是「它以为那儿现在写着什么」——对不上的时候，这两样并排摆着一眼就看出来。
    */
    const quote = (key: string) => {
      const value = args[key];
      return typeof value === "string" && value !== "" ? [`「${clipAnchor(value)}」`] : [];
    };
    const parts = [...spans.map(paragraphSpanLabel), ...quote("head"), ...quote("exact_text")];
    return `${named(args.action === "insert_after" ? "text.insert" : "text.replace")} · ${chapterName(chapterId, lookupChapterName)} · ${parts.join(" · ")}`;
  }
  // 印锚点而不是只印章节名：只印章节名的话，同一章的三笔提议在屏幕上是三行一模
  // 一样的字。锚点是「这一笔提在哪儿」的唯一线索。
  const anchor = requiredString(args, "exact_text");
  if (anchor === null) return null;
  return `${named("text.replace")} · ${chapterName(chapterId, lookupChapterName)} · 「${clipAnchor(anchor)}」`;
}

/** 交给正文模型写（`write_prose`）那一步打头那几个字；工具中文名那张表（`toolNames.ts`）是同一个词。 */
export const WRITE_PROSE_HEAD = "交给正文模型写";

/** 写交接单（`draft_handoff`）那一步打头那几个字，同工具中文名；改已有的那一张是「改交接单」。 */
export const DRAFT_HANDOFF_HEAD = "写交接单";
export const REDRAFT_HANDOFF_HEAD = "改交接单";

/**
 * 交接单「写在哪」那一格（正文模型第 2 步，be 单子第 2 节：参数同提议改正文 / 加一章那两套）：
 *
 * - `insert_after` / `replace_range`：同 `proposeTextChangeSummary` 那一路（`textChangeSpans`、`paragraphSpanLabel`）——「第三章 · 在第 5 段后插入」，
 *   `withHead` 时再跟上校验头「「雨停了」」（底下那一段要，抬头那一行不要：抬头只说在哪儿）；
 * - `new_chapter`：同 `propose_chapter` 的 add——「新一章「拆信」 · 到第一卷 · 排在「名册」之后」，没给卷是「卷外」、没给前一章是「排在最前」。
 *
 * 认不出（缺章、段号不是整数、认不得的 `action`）回 `null`，不编半句。
 */
export function handoffPlace(args: Dict, lookupChapterName: LookupChapterName, withHead = false): string | null {
  if (requiredString(args, "action") === "new_chapter") {
    const title = requiredString(args, "title");
    if (title === null) return null;
    const volume =
      args.volume_id === null || args.volume_id === undefined ? "卷外" : chapterName(String(args.volume_id), lookupChapterName, "一卷");
    const after = placementClause(args, "after_id", (x) => chapterName(x, lookupChapterName), "排在最前", (t) => `排在「${t}」之后`);
    return after === null ? null : `新一章「${title}」 · 到${volume} · ${after}`;
  }
  const chapterId = requiredString(args, "chapter_id");
  if (chapterId === null) return null;
  // 只认插入、替换两种：交接是写新正文，删几段照旧走提议改正文（be 单子：改一句、删几段照旧用 `propose_text_change`）。
  const spans = textChangeSpans(args).filter((span) => span.of !== "delete");
  if (spans.length === 0) return null;
  const head = withHead && typeof args.head === "string" && args.head !== "" ? [`「${clipAnchor(args.head)}」`] : [];
  return [chapterName(chapterId, lookupChapterName), ...spans.map(paragraphSpanLabel), ...head].join(" · ");
}

/**
 * 交接单「要照应的前文」里的一处（`refs` 的一项，`{chapter_id, paragraph_start, paragraph_end}`，0 起半开，同 `read_chapter`）：「第一章 · 第 3–5 段」，
 * 和「参考了」里读章那一格同一把尺（`chapterBasis`）。形状不对回 `null`。
 */
export function handoffRef(ref: unknown, lookupChapterName: LookupChapterName): string | null {
  return isDict(ref) ? chapterBasis(ref, lookupChapterName) : null;
}

/** 点了跳到正文哪几段（`ParagraphLink` 那一路：章 id、1 起闭区间）。 */
export type HandoffJump = { readonly chapterId: string; readonly from: number; readonly to: number };

/**
 * 交接单对话框里「要照应的前文」那一处点了跳到哪（作者 10-28「重新设计一下交接单卡」；单子 order-fe-handoff-redesign：每一处是段号链接）。换算走
 * `paragraphRange`（0 起半开 → 1 起闭区间全仓就那一行）；只给了起段的跳到起段，整章（没有段号）和形状不对回 `null`（照旧是字）。
 */
export function handoffRefJump(ref: unknown): HandoffJump | null {
  if (!isDict(ref)) return null;
  const chapterId = requiredString(ref, "chapter_id");
  const range = paragraphRange(ref);
  if (chapterId === null || range === MALFORMED || range.kind === "whole") return null;
  if (range.kind === "head") return { chapterId, from: 1, to: range.last };
  return range.kind === "tail" ? { chapterId, from: range.first, to: range.first } : { chapterId, from: range.first, to: range.last };
}

/**
 * 交接单对话框抬头那一行「写在哪」里的章名（点了跳到正文那一处，同上）：`label` 是 `handoffPlace` 打头那一截（章名），落点是插在哪一段后面就跳到那一段
 * （插在最前跳到第 1 段）、替换哪几段就跳到那几段。新一章（还没有这一章）、认不出回 `null`。
 */
export function handoffPlaceJump(args: unknown, lookupChapterName: LookupChapterName): (HandoffJump & { readonly label: string }) | null {
  if (!isDict(args) || requiredString(args, "action") === "new_chapter") return null;
  const chapterId = requiredString(args, "chapter_id");
  const span = textChangeSpans(args).find((one) => one.of !== "delete");
  if (chapterId === null || span === undefined) return null;
  const label = chapterName(chapterId, lookupChapterName);
  if (span.of === "after") return { chapterId, label, from: Math.max(span.index, 1), to: Math.max(span.index, 1) };
  return { chapterId, label, from: span.from, to: span.to };
}

/** 交接单卡、对话框里「写在哪」那一格：说在哪的那一句，和段落开头那几个字（没有是 `null`）。 */
export type HandoffWhere = { readonly place: string; readonly opening: string | null };

/**
 * 交接单卡、对话框里「写在哪」那一格（作者 10-28 返修 fix2：「第3章 青绫纸•在第2段后插入•「信是用旧年的青绫纸封的。」……显示内容太多了」；单子
 * order-fe-handoff-redesign-fix2）：说人话、不拼接——「第3章 青绫纸 · 插在第 2 段之后」「第3章 青绫纸 · 插在这一章最前面」「第3章 青绫纸 · 换掉第 2–4 段」
 * 「新的一章《拆信》 · 到第一卷 · 排在「名册」之后」。段落开头那几个字（`head`，段号核对用的）另交一句「第 2 段开头：「…」」（`opening`；插在最前、新的一章
 * 没有），卡收起时不画。说法同后端交给正文模型那一句（`writer.py`：「插在第 N 段（开头「…」）后面」「换掉第 a–b 段」）。
 *
 * 回复里那一步的摘要（`writeProseSummary`）、「过程」里那一行照旧走 `handoffPlace`：同提议改正文那一套说法。认不出回 `null`。
 */
export function handoffWhere(args: Dict, lookupChapterName: LookupChapterName): HandoffWhere | null {
  if (requiredString(args, "action") === "new_chapter") {
    const title = requiredString(args, "title");
    if (title === null) return null;
    const volume =
      args.volume_id === null || args.volume_id === undefined ? "卷外" : chapterName(String(args.volume_id), lookupChapterName, "一卷");
    const after = placementClause(args, "after_id", (x) => chapterName(x, lookupChapterName), "排在最前", (t) => `排在「${t}」之后`);
    return after === null ? null : { place: `新的一章《${title}》 · 到${volume} · ${after}`, opening: null };
  }
  const chapterId = requiredString(args, "chapter_id");
  const span = textChangeSpans(args).find((one) => one.of !== "delete");
  if (chapterId === null || span === undefined) return null;
  const at =
    span.of === "after"
      ? span.index === 0
        ? "插在这一章最前面"
        : `插在第 ${span.index} 段之后`
      : span.from === span.to
        ? `换掉第 ${span.from} 段`
        : `换掉第 ${span.from}–${span.to} 段`;
  const first = span.of === "after" ? span.index : span.from;
  // `head` 照 read_chapter 那一条连行首的 `[N] ` 抄进来的（同后端 `without_marker`）：给作者看的这一句不带它。
  const head = typeof args.head === "string" ? args.head.replace(/^\[\d+\] /, "").trim() : "";
  return { place: `${chapterName(chapterId, lookupChapterName)} · ${at}`, opening: first > 0 && head !== "" ? `第 ${first} 段开头：「${head}」` : null };
}

/** 「交给正文模型写 · 第三章 · 在第 5 段后插入 · 约 3000 字」。写在哪认不出就退回工具名（`null`），字数没给就不写那一截。 */
function writeProseSummary(args: Dict, lookupChapterName: LookupChapterName, head = WRITE_PROSE_HEAD): string | null {
  const place = handoffPlace(args, lookupChapterName);
  if (place === null) return null;
  const length = typeof args.length === "number" && Number.isFinite(args.length) && args.length > 0 ? ` · 约 ${Math.round(args.length)} 字` : "";
  return `${head} · ${place}${length}`;
}

/** 「写交接单 · 第三章 · 在第 5 段后插入 · 约 3000 字」；改已有的那一张（给了 `handoff_id`）打头是「改交接单」。编号不印。 */
function draftHandoffSummary(args: Dict, lookupChapterName: LookupChapterName): string | null {
  const revising = typeof args.handoff_id === "string" && args.handoff_id !== "";
  return writeProseSummary(args, lookupChapterName, revising ? REDRAFT_HANDOFF_HEAD : DRAFT_HANDOFF_HEAD);
}

/** 锚点最多印几个字。 */
const ANCHOR_LIMIT = 12;

/**
 * 截断到 `ANCHOR_LIMIT` 个字，末尾补一个 `…`（U+2026，**一个字符**，不是三个点）。
 *
 * **按 `Array.from(s).length` 数，不按 `s.length`。** 中文在 UTF-16 里多数是一个
 * code unit，但表情和一部分生僻字是两个——按 `.length` 截会把一个字劈成两半，
 * 屏幕上出现半个乱码方块。
 *
 * 换行、制表符先压成一个空格再截：这一行是单行布局，塞进一个真换行会把整块排版
 * 撞坏。连续空白压成一个，理由同上。
 */
function clipAnchor(anchor: string): string {
  const flat = anchor.replace(/\s+/g, " ");
  const chars = Array.from(flat);
  return chars.length <= ANCHOR_LIMIT ? flat : `${chars.slice(0, ANCHOR_LIMIT).join("")}…`;
}




/**
 * `at` 是「改哪一刻的这张卡」。今天这一侧**缺省和 `"origin"` 都印「初始」**。
 *
 * 上一版说这条规矩抄的是后端，引的是把缺省和 `"origin"` 一起归初始的那一行。
 * **那一行已经删了。** 今天 `agent_tools.py` 的 `propose_description_change` 里，
 * `at is None` 当场抛 `InvalidTarget`（「请写明要改哪一刻……」），只有 `"origin"`
 * 才归到初始（`at_id = None if at == "origin" else at`）。所以缺省那一支现在是这
 * 一侧**自己**的选择，后端那一行不再给它撑腰。
 *
 * **这一支印什么正在等作者定**——在他答复之前一行行为都不动，仍然印「初始」。
 *
 * 这一点和 `read_timeline` **不一样**：那边缺省是「列出整条时间轴」，是另一句话。
 * 同一个参数名在两个工具上语义不同，别把那边的分支照搬过来。
 *
 * 在场但不是字符串、或是空串：和别处同一条规矩——说不出后半句就只显示工具名。
 */
function proposalTimePoint(args: Dict, lookupTimePointTitle: LookupTimePointTitle): string | null {
  const at = args["at"];
  if (at === null || at === undefined) return "初始";
  const timePointId = requiredString(args, "at");
  if (timePointId === null) return null;
  if (timePointId === ORIGIN_TIME_POINT_ID) return "初始";
  return timePointTitle(timePointId, lookupTimePointTitle);
}

/**
 * 结构族那五个提议工具的句子，走的还是那条同一界线：说的是**这一笔提在哪儿**
 * （定位），不是**它提成什么**（内容）。
 *
 * 这一族比 `propose_text_change` 更需要定位：作者一轮里可能连着看见「加时间点」
 * 「挪时间点」「改时间点」三笔，句子里要是只有工具名，面板上就是三行一模一样的字——
 * 那正是当初把两个 `propose_*` 从 `NO_SENTENCE_ON_PURPOSE` 上拿掉的理由。
 *
 * 新描述和理由是内容，不进这一行；它们由变更清单那一格完整显示。这条界线由
 * `toolSummary.test.ts` 的 `PARAM_NOT_IN_SENTENCE` 钉住。
 *
 * **`exists_from` / `exists_until` 原先也在这一句里，已经翻案，现在进句子了**——
 * 为什么翻，写在 `proposeCardExistenceSummary` 头上。
 */

/**
 * 一个时刻 id 在句子里印成什么。
 *
 * `"origin"` 印「初始」——作者在时间轴上看见的就是那两个字，界面上冒出三个英文
 * 字母只会让他去猜那是什么（同 `readTimelineSummary` / `proposalTimePoint`）。
 * 别的走查表，换不到就**原样显示 id**（同 `chapterName` / `timePointTitle`）。
 *
 * 时刻 id 可能落在 `id`、`parent_id`、`after_id` 三个槽的任何一个上，三个槽的
 * 规矩是同一条，所以只写这一份。
 */
function timePointLabel(timePointId: string, lookupTimePointTitle: LookupTimePointTitle): string {
  if (timePointId === ORIGIN_TIME_POINT_ID) return "初始";
  return timePointTitle(timePointId, lookupTimePointTitle);
}

/**
 * `parent_id` / `after_id` 这两个**可缺省**的槽共用的形状。时刻那一族和计划节点
 * 那一族共用这一份：四个分支是同一条规矩，抄成两份迟早各自漂。
 *
 * - 缺省或 `null` —— 那不是残缺的 args，是另一件事（挂在最外面 / 排在最前），
 *   出 `whenAbsent` 那句话。同 `read_timeline` 的 `at`。
 * - 是个非空字符串 —— 拿 `label` 换标题，出 `whenPresent` 那句话。
 * - 在场、但不是字符串或是空串 —— 返回 `null`，整句话跟着退回工具名。和别处
 *   同一条规矩：退回「在顶层」等于替它说了一件不会发生的事——那一笔其实是提在
 *   某个父时刻下、args 没存住。
 *
 * 两句话都非空，所以 `null` 只可能是最后那一种，不会和前两种混起来。
 *
 * **那两句话由调用方给，不在这里定，而且两族故意不一样。** 时刻缺省是「在顶层」
 * 「到顶层」，计划节点缺省是「在最外层」：计划节点没有 `parent_id` 的时候它不在
 * 整棵树的顶上，它挂在那条脉络下面的最外一层，「顶层」会让人以为它跑到脉络外面
 * 去了。这是作者裁的措辞，别顺手统一。
 *
 * `label` 同样由调用方给（时刻传 `timePointLabel`，计划节点传 `cardLabel`）：这一层
 * 认不出手里这个 id 属于哪一族，认得的话，两族撞上同一个 id 时它会拿另一族的表去
 * 查——不报错、不留痕，屏幕上那一行看着完全正常，而它说的是另一样东西
 * （同 `changeList.ts` 的 `IdFamily`）。
 */
function placementClause(
  args: Dict,
  key: string,
  label: (id: string) => string,
  whenAbsent: string,
  whenPresent: (title: string) => string,
): string | null {
  const raw = args[key];
  if (raw === null || raw === undefined) return whenAbsent;
  const id = requiredString(args, key);
  if (id === null) return null;
  return whenPresent(label(id));
}

/**
 * 新加的那一刻还没有 id，所以定位靠的是 `title` 加上它挂在哪儿——`title` 缺了
 * 这一句就没有主语，整句退回工具名。
 */
function proposeTimePointAddSummary(
  args: Dict,
  lookupTimePointTitle: LookupTimePointTitle,
): string | null {
  const title = requiredString(args, "title");
  if (title === null) return null;
  const label = (id: string): string => timePointLabel(id, lookupTimePointTitle);
  const under = placementClause(args, "parent_id", label, "在顶层", (t) => `在「${t}」下`);
  if (under === null) return null;
  const after = placementClause(args, "after_id", label, "排在最前", (t) => `排在「${t}」之后`);
  if (after === null) return null;
  return `${named("time.point.add")} · ${title} · ${under} · ${after}`;
}

/**
 * 挪的是已经存在的一刻，所以主语是**旧标题**（`id` 换来的），不是 `title`——这个
 * 工具压根没有 `title` 参数。目的地那两句用「到」不用「在」：这一笔说的是往哪儿去。
 */
function proposeTimePointMoveSummary(
  args: Dict,
  lookupTimePointTitle: LookupTimePointTitle,
): string | null {
  const timePointId = requiredString(args, "id");
  if (timePointId === null) return null;
  const label = (id: string): string => timePointLabel(id, lookupTimePointTitle);
  const under = placementClause(args, "parent_id", label, "到顶层", (t) => `到「${t}」下`);
  if (under === null) return null;
  const after = placementClause(args, "after_id", label, "排在最前", (t) => `排在「${t}」之后`);
  if (after === null) return null;
  return `${named("time.point.move")} · ${label(timePointId)} · ${under} · ${after}`;
}

/**
 * 改名和删除都只说**动的是哪一刻**：改成什么名字（`title` / `description`）是内容。
 *
 * 尤其是改名——印**新**名字会让面板和时间轴对不上：作者眼前的时间轴上还是旧名字
 * （提议还没落地），摘要行却已经在说新的了，他找不到那一刻在哪儿。
 */
function echoTimePointSummary(
  args: Dict,
  lookupTimePointTitle: LookupTimePointTitle,
  prefix: string,
): string | null {
  const timePointId = requiredString(args, "id");
  if (timePointId === null) return null;
  return `${prefix}${timePointLabel(timePointId, lookupTimePointTitle)}`;
}

/**
 * 卡片在场区间。**按 id 反查，不按 kind 分支**——这个工具是按 id 寻址的，
 * `LookupCardLabel` 那条规矩（查得到以查到的为准）在这里没有第二种情况可分。
 *
 * **区间的两头进这一行。这是一次翻案，原来它们不进。** 原来的理由写着「那是两个
 * 时刻 id，印出来就是一行 id」——那条理由已经不成立：这个文件里另外四处
 * （`readTimelineSummary`、`readContextListSummary`、`proposalTimePoint`、
 * `timePointLabel`）早就把时刻 id 经 `lookupTimePointTitle` 换成标题印出来了。
 * 作者据此裁定这两头要说出来，选中的那一屏是：
 *
 *     提议改卡片在场区间 · 沈砚 · 打一开始就在 · 到「南市火后」为止
 *     提议改卡片在场区间 · 老鸦 · 从「入司夜」起 · 一直到最后
 *
 * 同一次翻案还把 `toolSummary.test.ts` 里 `PARAM_NOT_IN_SENTENCE` 上那两条豁免
 * 拿掉了（`rationale` 留着，它还是内容）。**拿掉也是一个决定**，理由就是上面这段。
 *
 * 四条规矩：
 *
 * 1. **「打一开始就在」不是「初始」，所以不复用 `timePointLabel`。**「初始」是时间轴
 *    那一族的词（那边说的是「哪一刻」），这里说的是「有没有下界」，作者定的字面就是
 *    「打一开始就在」。复用会把他选中的那一屏改掉。
 * 2. 真时刻 id 走 `timePointTitle`，**换不到就原样显示 id**，同这个文件另外四处。
 * 3. 那一头没说（`null` / 缺省）→ 那一段整个不出现；**两头都没说就退回短句**，不是
 *    `null`——卡名那一半照样说得出话（同 `readTimelineSummary` 缺 `at` 退回「读取
 *    时间轴」）。后端这一种会当场退回、不记账，线上大概率见不到；但这是个纯函数，
 *    喂什么都得有个说法。
 * 4. 在场但**不是字符串、或是空串** → 整句退回 `null`，同 `proposalTimePoint`。这一条
 *    和上一条是两件事：`null` 是「没提这一头」，`7` / `[]` / `""` 是「说了句听不懂的」。
 *
 * **两个词用反了（`exists_from: "forever"`）这里故意不分支。** 69-BE 会在后端当场
 * 退回并点名该用哪个词，这条调用根本不会被记下来，前端见不到。真漏过来了它会落进
 * 规矩 2 印成「从「forever」起」——那是既有规矩的结果，不是缺口，别来「修」。
 */
function proposeCardExistenceSummary(
  args: Dict,
  lookupCardLabel: LookupCardLabel,
  lookupTimePointTitle: LookupTimePointTitle,
): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;

  const from = optionalClause(args, "exists_from", (value) =>
    value === ORIGIN_TIME_POINT_ID
      ? "打一开始就在"
      : `从「${timePointTitle(value, lookupTimePointTitle)}」起`,
  );
  if (from === null) return null;

  const until = optionalClause(args, "exists_until", (value) =>
    value === FOREVER_TIME_POINT_ID
      ? "一直到最后"
      : `到「${timePointTitle(value, lookupTimePointTitle)}」为止`,
  );
  if (until === null) return null;

  const parts = [cardLabel(id, lookupCardLabel)];
  if (from !== "") parts.push(from);
  if (until !== "") parts.push(until);
  return `${named("card.existence", lookupCardLabel(id)?.kind)} · ${parts.join(" · ")}`;
}

/**
 * 一个卡片 / 计划节点 id 在句子里印成什么。第四份「换不到就原样显示 id」，规矩和
 * `chapterName` / `timePointTitle` / `beatTitle` 一模一样，空串按「查不到」算——
 * 空串就是留空。
 *
 * **不给 `kinds` 就是只取标签、不看 `kind`**：按 id 寻址的那几个工具（改在场区间、
 * 删计划节点、移计划节点、删关系）句子里没有第二种情况可分——那个 id 是 AI 从它刚
 * 读过的树里抄出来的，不是它自己编的一个词。要分 `kind` 的只有
 * `proposeDescriptionChangeSummary`（前缀跟着查到的东西走），所以那一处没有用这个。
 *
 * ~~读那一族（`cardTitleSummary` / `cardBasis`）后来也接了进来，它们喂的是
 * `title_or_id` 而不是纯 id——**「不看 `kind`」这条对它们同样是有意的**：前缀已经由
 * 工具名定死了（`读取参考资料 · `），`kind` 在句子里没有第二个落脚点。代价写在
 * `cardTitleSummary` 那一段的 ⚠️ 里：`read_material` 报了一张概念卡的 id，这里会拿
 * 概念卡的标题回去。~~
 * 那笔账这一单还了，而且是反着还的：读那四支**必须**给 `kinds`。理由不在句子里，
 * 在后端——那四支查的是三张不同的表，别族的 id 在它们那儿是**查不到**（见
 * `SETTING_CARD_KINDS` 那一段）。「前缀已经由工具名定死了」这半句原先当成了不看
 * `kind` 的理由，其实它正好是反过来的：前缀写死成「读取参考资料 · 」，后面再拿一张
 * 概念卡的标题填进去，这一行就成了一句**言之凿凿的假话**。
 *
 * 族外和查不到走同一支（退回 `id`），不另外编一句「不是参考资料」：屏幕上这一行是说
 * 「这一次读的是什么」，不是一条报错；而原样退回的那个词至少还能被搜索。
 */
/**
 * 笔记那一族（G 单，`propose_note`）。**按 `action` 分八句**，类名走 `named`（同卡上那一行抬头）：新建说第一行（笔记的名字就是它），改正文 / 删
 * 说是哪一张，挪说「从哪到哪」只说要去的那一层（原来在哪那一层卡上写着），文件夹同理。笔记、文件夹一律写名字，**查不到也不印 id**（作者
 * 10-15「删除一切莫名其妙出现的编号」）：说「书里没有的一条笔记 / 一个文件夹」（`cardLabel`）。正文是内容，由变更清单完整显示，不进这一句。
 */
function proposeNoteSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const text = (key: string): string | null => (typeof args[key] === "string" && args[key] !== "" ? (args[key] as string) : null);
  // 名字照查得到的写；查不到、原值又像编号的说成「书里没有的一条笔记 / 一个文件夹」（`cardLabel` → `nameOr`，同本文件抬头那条规矩）。
  const labelOf = (key: string, kinds: readonly CardKind[]): string | null => {
    const id = text(key);
    return id === null ? null : cardLabel(id, lookupCardLabel, kinds);
  };
  const note = () => labelOf("id", NOTE_KINDS);
  const folder = () => labelOf("id", NOTE_FOLDER_KINDS);
  /** 放进 / 挪去哪一层：不给就是最外层。 */
  const into = (key: string) => labelOf(key, NOTE_FOLDER_KINDS) ?? "最外层";
  switch (args.action) {
    case "add": {
      const body = text("body");
      if (body === null) return null;
      const where = text("folder_id") === null ? "" : ` · 放进「${into("folder_id")}」`;
      return `${named("note.add")} · 「${noteTitle(body)}」${where}`;
    }
    case "edit": {
      const one = note();
      return one === null ? null : `${named("note.edit")} · 「${one}」`;
    }
    case "move": {
      const one = note();
      return one === null ? null : `${named("note.move")} · 「${one}」→「${into("folder_id")}」`;
    }
    case "remove": {
      const one = note();
      return one === null ? null : `${named("note.remove")} · 「${one}」`;
    }
    case "add_folder": {
      const title = text("title");
      if (title === null) return null;
      const where = text("parent_id") === null ? "" : ` · 放在「${into("parent_id")}」底下`;
      return `${named("note.folder.add")} · 「${title}」${where}`;
    }
    case "rename_folder": {
      const one = folder();
      const title = text("title");
      return one === null || title === null ? null : `${named("note.folder.rename")} · 「${one}」→「${title}」`;
    }
    case "move_folder": {
      const one = folder();
      return one === null ? null : `${named("note.folder.move")} · 「${one}」→「${into("parent_id")}」`;
    }
    case "remove_folder": {
      const one = folder();
      return one === null ? null : `${named("note.folder.remove")} · 「${one}」`;
    }
    default:
      return null;
  }
}

function cardLabel(
  id: string,
  lookupCardLabel: LookupCardLabel,
  kinds?: readonly CardKind[],
): string {
  const looked = lookupCardLabel(id);
  const label = looked === null || (kinds !== undefined && !kinds.includes(looked.kind)) ? null : looked.label;
  return nameOr(id, label, cardNoun(kinds));
}

/** 查不到的那一张说成「书里没有的〈它〉」时，〈它〉叫什么：照这一支认的族。 */
function cardNoun(kinds: readonly CardKind[] | undefined): string {
  if (kinds === PLAN_NODE_KINDS) return "一个计划节点";
  if (kinds === MATERIAL_KINDS) return "一份参考资料";
  if (kinds === NOTE_KINDS) return "一条笔记";
  if (kinds === NOTE_FOLDER_KINDS) return "一个文件夹";
  if (kinds === RULE_KINDS) return "一条守则";
  if (kinds === SETTING_CARD_KINDS) return "一张设定卡";
  return "一张卡";
}

/**
 * 新建的那个节点还没有 id，所以主语只能是 `title`——同 `propose_time_point_add`：
 * 缺了它这句话没有主语，整句退回工具名。
 *
 * **落点三截里说两截**：`parent_id`（在「谁」下）和 `after_id`（排在「谁」之后）进
 * 句子，`line_id`（在哪条线上）留在外面。
 *
 * 这一族原先三截全留在句子外，理由是「三截里有一截只印得出一串裸 id」——时刻的落点
 * 是「父 + 前一个」两截，计划树的落点是「脉络 + 上级 + 前一个」三截，而这一侧**没有
 * 脉络的查表**（`LookupCardLabel` 认概念、关系、计划节点，不认脉络；`changeList.ts`
 * 的 `PLAN_ID_FIELDS` 那条注释写的是同一件事）。**那条理由本身没有过期，过期的是从它
 * 推出的那个结论**：作者裁的是「查得到名字的那两截先说，剩下那一截宁可不说」——一行
 * 字里夹一串 ULID 比少说一截更糟，而三截全不说会让一轮里三笔「建计划节点」除了标题
 * 之外长得一模一样，作者分不出哪一笔落在哪儿。所以 `line_id` 仍然在句子外，另外两截
 * 跟着时刻那一族的写法进来了。
 *
 * 落点仍然由变更清单那一格完整显示（`changeList.ts` 的 `FIELD_LABELS` 里
 * `line_id` / `parent_id` / `after_id` 三行）：摘要行说半句，那一格说全。`line_id`
 * 这条界线由 `toolSummary.test.ts` 的 `PARAM_NOT_IN_SENTENCE` 钉住。
 */
function proposePlanNodeAddSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const title = requiredString(args, "title");
  if (title === null) return null;
  // 上级、前一个都是计划节点：指定这一族（CONTROL 10-15 定），查不到时说「书里没有的一个计划节点」，~~「一张卡」~~。
  const label = (id: string): string => cardLabel(id, lookupCardLabel, PLAN_NODE_KINDS);
  // 缺省那一句是「在最外层」，不是时刻那边的「在顶层」——**故意不同**，理由写在
  // `placementClause` 上：没有 `parent_id` 的计划节点不在整棵树的顶上。
  const under = placementClause(args, "parent_id", label, "在最外层", (t) => `在「${t}」下`);
  if (under === null) return null;
  const after = placementClause(args, "after_id", label, "排在最前", (t) => `排在「${t}」之后`);
  if (after === null) return null;
  return `${named("plan.node.add")} · ${title} · ${under} · ${after}${fieldNamesClause(args)}`;
}

/**
 * `fields`（C2：字段名 → 值）里的字段名，照模型给的先后；不是一张表、或者一格都没有回 `null`。**值不印**：填的是什么是内容，卡上逐格摆着
 * （同 `proposeCardFieldsSummary`）。
 */
function fieldNames(args: Dict): string[] | null {
  const fields = args.fields;
  if (typeof fields !== "object" || fields === null || Array.isArray(fields)) return null;
  const names = Object.keys(fields).filter((name) => name.trim() !== "");
  return names.length === 0 ? null : names;
}

/** 新建时顺手带的字段值（`propose_plan_node` / `propose_relation` 的 add，C2 B 步）：「 · 字段：方向、作用」；没带就什么都不加。 */
function fieldNamesClause(args: Dict): string {
  const names = fieldNames(args);
  return names === null ? "" : ` · 字段：${names.join("、")}`;
}

/**
 * 节点模板那一格（`propose_story_line` 的 `template`，C2 B 步）说成几个字：预设名是「「情绪折线」」，字段表是「自定义（方向、作用）」，
 * 空表是 `""`（没有模板 / 去掉模板，由调用的那一句说）。认不出的形状回 `null`。
 */
function templateWords(template: unknown): string | null {
  if (typeof template === "string") return template.trim() === "" ? null : `「${template.trim()}」`;
  if (!Array.isArray(template)) return null;
  const names = template
    .map((field) => (typeof field === "object" && field !== null && typeof (field as Dict).name === "string" ? String((field as Dict).name).trim() : ""))
    .filter((name) => name !== "");
  if (template.length === 0) return "";
  return names.length === 0 ? null : `自定义（${names.join("、")}）`;
}

/** 作用描述那一格的前十几个字（同参考资料那几句截法）。 */
const LINE_DESCRIPTION_CHARS = 12;

/**
 * 新建故事线顺手带的节点模板、作用描述（C2 B 步）：「 · 节点模板「情绪折线」 · 作用「记每个期待的埋和兑现」」。两格都是这条线**是一条什么线**，
 * 一轮里连着提两条新线时，不印它们两行只差一个线名。描述截前十几个字（全文在卡上）。没带就什么都不加。
 */
function lineSettingsClause(args: Dict): string {
  const template = templateWords(args.template);
  const description = typeof args.description === "string" ? args.description.trim() : "";
  return (
    (template === null || template === "" ? "" : ` · 节点模板${template}`) +
    (description === "" ? "" : ` · 作用「${description.slice(0, LINE_DESCRIPTION_CHARS)}」`)
  );
}

/**
 * 改已有线的作用描述 / 节点模板（`propose_story_line` 的 `set_description` / `set_template`，C2 B 步）：「故事线设置修改 · 「主线」 ·
 * 节点模板换成「情绪折线」」「… · 作用描述改成「……」」。描述给空串是清掉、模板给空表是去掉（后端同一条）；该给的那一格没给、形状认不出，
 * 整句退回工具名（后端那一刻也当场拒）。
 */
function proposeLineSettingsSummary(args: Dict, line: string): string | null {
  const head = `${named("story_line.settings")} · 「${line}」`;
  if (args.action === "set_description") {
    if (typeof args.description !== "string") return null;
    const description = args.description.trim();
    return description === "" ? `${head} · 清掉作用描述` : `${head} · 作用描述改成「${description.slice(0, LINE_DESCRIPTION_CHARS)}」`;
  }
  const template = templateWords(args.template);
  if (template === null) return null;
  return template === "" ? `${head} · 去掉节点模板` : `${head} · 节点模板换成${template}`;
}

/** 分类那一族（D）认的两种卡：「概念分类」「关系分类」，同卡上「种类」那一行（`changeList.ts` 的 `CATEGORY_KIND_WORD`）。 */
const CATEGORY_KIND_WORDS: Readonly<Record<string, string>> = { concept: "概念分类", relation: "关系分类" };

/**
 * 分类那一格字段表（`propose_card_category` 的 `fields`，`[{name, type, options}]`）里的字段名；不是这个形状回 `null`（后端那一刻也当场拒），空表是 `[]`。
 */
function categoryFieldNames(fields: unknown): string[] | null {
  if (!Array.isArray(fields)) return null;
  const names = fields.map((field) => (isDict(field) && typeof field.name === "string" ? field.name.trim() : ""));
  return names.some((name) => name === "") ? null : names;
}

/**
 * 「分类新增 · 概念分类「人物」 · 带正文模板 · 字段：境界、阵营」「分类修改 · 「人物」→「角色」」「分类移动 · 「人物」排到「地点」后面」「分类删除 ·
 * 「人物」」「分类设置修改 · 「人物」 · 描述改成「……」/ 正文模板改成「……」/ 字段换成：境界、阵营」。`name(id)` 查分类名（查不到的不印编号）。
 * 该给的那一格没给、形状认不出，整句退回工具名（同 `proposeLineSettingsSummary`）。
 */
function proposeCardCategorySummary(args: Dict, name: (id: string) => string): string | null {
  const id = typeof args.id === "string" && args.id !== "" ? name(args.id) : null;
  const title = typeof args.name === "string" && args.name.trim() !== "" ? args.name.trim() : null;
  const words = (text: string) => `「${text.slice(0, LINE_DESCRIPTION_CHARS)}」`;
  switch (args.action) {
    case "add": {
      const kind = typeof args.kind === "string" ? CATEGORY_KIND_WORDS[args.kind] : undefined;
      if (kind === undefined || title === null) return null;
      const description = typeof args.description === "string" ? args.description.trim() : "";
      const template = typeof args.template === "string" ? args.template.trim() : "";
      const fields = categoryFieldNames(args.fields ?? []) ?? [];
      return (
        `${named("card_category.add")} · ${kind}「${title}」` +
        (description === "" ? "" : ` · 描述${words(description)}`) +
        (template === "" ? "" : ` · 正文模板${words(template)}`) +
        (fields.length === 0 ? "" : ` · 字段：${fields.join("、")}`)
      );
    }
    case "rename":
      return id === null || title === null ? null : `${named("card_category.rename")} · 「${id}」→「${title}」`;
    case "move": {
      if (id === null) return null;
      const after = typeof args.after_id === "string" && args.after_id !== "" ? `排到「${name(args.after_id)}」后面` : "排到最前";
      return `${named("card_category.move")} · 「${id}」${after}`;
    }
    case "remove":
      return id === null ? null : `${named("card_category.remove")} · 「${id}」`;
    case "set_description": {
      if (id === null || typeof args.description !== "string") return null;
      const description = args.description.trim();
      const head = `${named("card_category.settings")} · 「${id}」`;
      return description === "" ? `${head} · 清掉描述` : `${head} · 描述改成${words(description)}`;
    }
    case "set_template": {
      if (id === null || typeof args.template !== "string") return null;
      const template = args.template.trim();
      const head = `${named("card_category.settings")} · 「${id}」`;
      return template === "" ? `${head} · 去掉正文模板` : `${head} · 正文模板改成${words(template)}`;
    }
    case "set_fields": {
      const fields = categoryFieldNames(args.fields);
      if (id === null || fields === null) return null;
      const head = `${named("card_category.settings")} · 「${id}」`;
      return fields.length === 0 ? `${head} · 去掉全部字段` : `${head} · 字段换成：${fields.join("、")}`;
    }
    default:
      return null;
  }
}

/**
 * 删这一笔的主语是**节点现在的标题**（`id` 反查），后面跟一块警告：这一删会连带
 * 整棵子树。
 *
 * 括号里那个 N 是**整棵子树的后代数、不含自己**，口径写在
 * `LookupPlanNodeDescendantCount` 上，这里只负责印不印。
 *
 * **两种情况整块括号不印**：N 为 0（叶子——「带 0 个子节点」是噪音），以及查不到数
 * （节点已经不在树上，没数可印）。这半句存在的理由只有警告连带删除，没有连带可警告
 * 的时候它就该消失。`<= 0` 而不是 `=== 0`：接线那一侧要是把 `- 1` 减多了，宁可整块
 * 不印，也不印一个「带 -1 个子节点」。
 */
function proposePlanNodeRemoveSummary(
  args: Dict,
  lookupCardLabel: LookupCardLabel,
  lookupPlanNodeDescendantCount: LookupPlanNodeDescendantCount,
): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;
  const head = `${named("plan.node.remove")} · ${cardLabel(id, lookupCardLabel, PLAN_NODE_KINDS)}`;
  const descendants = lookupPlanNodeDescendantCount(id);
  if (descendants === null || descendants <= 0) return head;
  return `${head}（带 ${descendants} 个子节点）`;
}

/**
 * 挪的是已经在树上的一条，所以主语是**现在的标题**（`id` 反查），不是 `title`——
 * 这个工具压根没有 `title` 参数。同 `propose_time_point_move`。
 *
 * 后面只跟**一截**落点（`排在「谁」之后`）。没有「在「谁」下」那一截，不是为了和建
 * 那一句省事，是 `move` 这一支只在同一层里换位置：~~这个工具的合同里压根没有 `parent_id`~~
 * 作者 10-07 起工具有了 `parent_id`（给 `relocate` 用），可 `move` 收到它后端当场打回
 * （`agent.py` 的 `propose_plan_node_tool`），换层、换线走 `relocate` 那一句。为了两句对称给它
 * 编一截出来，等于替一件不会发生的事说话——同 `placementClause` 那条「不退回『在顶层』」。
 *
 * `after_id` 原先也留在句子外，靠的是「这一族的落点一律归变更清单」这个统一说法。
 * 那个说法作者已经推翻了（理由见 `proposePlanNodeAddSummary`）：一轮里三笔「移计划
 * 节点」不写落点，屏幕上就只剩三个节点名，看不出谁挪到了哪儿。落点仍然由变更清单
 * 那一格完整显示，摘要行说的是半句。
 */
function proposePlanNodeMoveSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;
  // 同建节点那一句：指定计划节点这一族（CONTROL 10-15）。
  const label = (nodeId: string): string => cardLabel(nodeId, lookupCardLabel, PLAN_NODE_KINDS);
  const after = placementClause(args, "after_id", label, "排在最前", (t) => `排在「${t}」之后`);
  if (after === null) return null;
  return `${named("plan.node.move")} · ${label(id)} · ${after}`;
}

/**
 * 缩进 / 提级（作者 10-07 调整大纲那一单）：args 里只有 `id`，落点是**后端在记提议那一刻算的**（前一个兄弟的最后一个子节点 /
 * 上级紧后面），所以这一行只说「缩进一层」「提级一层」，不在这里替后端再算一遍落点——算出来的那一处由变更清单那一格说。
 */
function proposePlanNodeShiftSummary(args: Dict, lookupCardLabel: LookupCardLabel, words: string): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;
  return `${named("plan.node.move")} · ${cardLabel(id, lookupCardLabel, PLAN_NODE_KINDS)} · ${words}`;
}

/**
 * 挪到指定位置（跨层、跨线都用它）：主语是节点现在的标题，后面跟落点两截——「到「谁」下」（缺省「到最外层」）、
 * 「排在「谁」之后」（缺省「排在最前」），同建节点那一句的两截（「在」换成「到」，同时间点挪动那一句）。`line_id` 照旧不进句子：
 * 这一侧没有脉络的查表（理由见 `proposePlanNodeAddSummary`），挪到哪条线由变更清单那一格说。
 */
function proposePlanNodeRelocateSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;
  const label = (nodeId: string): string => cardLabel(nodeId, lookupCardLabel);
  const under = placementClause(args, "parent_id", label, "到最外层", (t) => `到「${t}」下`);
  if (under === null) return null;
  const after = placementClause(args, "after_id", label, "排在最前", (t) => `排在「${t}」之后`);
  if (after === null) return null;
  return `${named("plan.node.move")} · ${label(id)} · ${under} · ${after}`;
}

/**
 * 改标题：主语是节点**现在**的标题（反查），后面是改成的标题——标题短，而且一轮里两笔改标题不印新标题就分不出来（同改关系线上的字
 * 那一句印新的值）。首尾空白照后端去掉。
 */
function proposePlanNodeTitleSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;
  const title = requiredString(args, "title");
  if (title === null) return null;
  return `${named("plan.node.fields")} · ${cardLabel(id, lookupCardLabel, PLAN_NODE_KINDS)} · 标题改成「${title.trim()}」`;
}

/**
 * 改挂的时间点：时间点名字反查（换不到原样显示 id）；不填或 `null` 是清掉（后端同一条），在场但不是字符串整句退回工具名
 * （`placementClause` 那条规矩）。
 */
function proposePlanNodeTimeSummary(
  args: Dict,
  lookupCardLabel: LookupCardLabel,
  lookupTimePointTitle: LookupTimePointTitle,
): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;
  const when = placementClause(
    args,
    "time_point_id",
    (timePointId) => timePointTitle(timePointId, lookupTimePointTitle),
    "清掉时间",
    (t) => `时间改到「${t}」`,
  );
  if (when === null) return null;
  return `${named("plan.node.fields")} · ${cardLabel(id, lookupCardLabel, PLAN_NODE_KINDS)} · ${when}`;
}

/**
 * 建关系那一刻**这张卡还不存在**，没有名字可用，所以句子报的是两端。
 *
 * 这和 `proposeRelationRemoveSummary` 印一整串 `relationLabel` 是**故意不同**的两件
 * 事，别把两边统一（理由写在 prd §3 那张表底下）：删的那一张卡在别处已经有名字了，
 * 同一张卡在两处不能叫两个名字；建的那一张还没有名字，在这里拼一个出来，等于赶在
 * 提议落地之前先造了一个第二种说法。
 *
 * 关系是什么类型、有没有方向、描述写什么，都是**这张卡将会成为什么**——内容，归
 * 变更清单那一格。
 */
function proposeRelationAddSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const aId = requiredString(args, "a_id");
  if (aId === null) return null;
  const bId = requiredString(args, "b_id");
  if (bId === null) return null;
  // 顺手带的字段值（C2 B 步）只说哪几格，值归卡上那几行（同新建计划节点那一句）。
  return `${named("relation.add")} · ${cardLabel(aId, lookupCardLabel)} ↔ ${cardLabel(bId, lookupCardLabel)}${fieldNamesClause(args)}`;
}

/**
 * 改一条关系线上的字：主语是这张在册的关系卡（现在的名字，同 `proposeRelationRemoveSummary`），后面是改成的字。值空着是「线上不写字」。
 */
function proposeRelationValueSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;
  const value = typeof args.value === "string" ? args.value.trim() : "";
  return `${named("card.fields", "relation")} · ${cardLabel(id, lookupCardLabel)} · ${value === "" ? "线上不写字" : `值改成「${value}」`}`;
}

/**
 * 「分类「人物」」；没给、空串、只有空白都是「未分类」（作者 10-06 第 4 条，后端同一条）。新建设定卡、换分类两句共用。
 * ~~「类型「…」」~~：作者 10-06 起卡上那一格叫「分类」。
 */
/**
 * `propose_card` 的 `set_fields`（C2）：「概念字段修改 · 林照 · 从「青绫抵司」起的字段：境界、阵营」。
 *
 * - 定位三样：哪张卡（反查现名，同 `set_description`）、从哪一刻起（`at`；`origin` 是「最初那一份」——字段值没有「初始描述」那种说法，
 *   卡片上那一格写的就是「最初」）、改的是哪几格（`fields` 的键，字段名，照模型给的先后）。
 * - **值不印**：改成什么是内容，卡上那几行逐格摆着前后（同 `set_description` 不印描述）。
 * - `fields` 不是一张「字段名 → 值」的表、或者一格都没有：整句退回工具名，不编半句（后端那一刻也当场拒：「set_fields 要给 fields」）。
 */
function proposeCardFieldsSummary(
  args: Dict,
  id: string,
  label: string,
  lookupCardLabel: LookupCardLabel,
  lookupTimePointTitle: LookupTimePointTitle,
): string | null {
  const fields = args.fields;
  if (typeof fields !== "object" || fields === null || Array.isArray(fields)) return null;
  const names = Object.keys(fields).filter((name) => name.trim() !== "");
  if (names.length === 0) return null;
  const when = proposalTimePoint(args, lookupTimePointTitle);
  if (when === null) return null;
  const from = when === "初始" ? "最初那一份" : `从「${when}」起`;
  return `${named("card.field_values", lookupCardLabel(id)?.kind)} · ${label} · ${from}的字段：${names.join("、")}`;
}

/**
 * 改别名那一截（`propose_card` / `propose_relation` 的 `set_aliases`，E 单）：「别名改成：老沈、沈大人」；一个都没有（`[]` 是清空）说「清空别名」。
 * 别名是短词、是这张卡的又一种叫法，同改分类那一支印分类。空白那几个不算（后端同一条：去首尾空白、去空串）。`aliases` 不是一串字：`null`，整句
 * 退回工具名，不编半句（后端那一刻也当场拒）。
 */
function aliasesClause(args: Dict): string | null {
  const aliases = args.aliases;
  if (!Array.isArray(aliases) || !aliases.every((one) => typeof one === "string")) return null;
  const kept = aliases.map((one: string) => one.trim()).filter((one) => one !== "");
  return kept.length === 0 ? "清空别名" : `别名改成：${kept.join("、")}`;
}

/**
 * 改一条关系的两端（E 单）：主语是这张在册的关系卡（现在的名字，同 `proposeRelationRemoveSummary`），后面是换成的那两张概念卡（反查现名，同建关系
 * 那一句报两端的写法）。两端缺一格整句退回工具名。
 */
function proposeRelationEndsSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const id = requiredString(args, "id");
  const aId = requiredString(args, "a_id");
  const bId = requiredString(args, "b_id");
  if (id === null || aId === null || bId === null) return null;
  return `${named("card.fields", "relation", { aId })} · ${cardLabel(id, lookupCardLabel)} · 两端改成 ${cardLabel(aId, lookupCardLabel)} ↔ ${cardLabel(bId, lookupCardLabel)}`;
}

/**
 * 改一条关系有没有方向（E 单）：「改成无向」；有向时 `a_id` 给了是起点那张卡——「改成有向，从「沈砚」出发」，没给就是现在的 a 端出发，只说「改成有向」。
 * `directed` 不是真假：整句退回工具名（后端那一刻也当场拒）。
 */
function proposeRelationDirectedSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const id = requiredString(args, "id");
  if (id === null || typeof args.directed !== "boolean") return null;
  const head = `${named("card.fields", "relation", { directed: args.directed })} · ${cardLabel(id, lookupCardLabel)}`;
  if (!args.directed) return `${head} · 改成无向`;
  const from = requiredString(args, "a_id");
  return from === null ? `${head} · 改成有向` : `${head} · 改成有向，从「${cardLabel(from, lookupCardLabel)}」出发`;
}

function categoryWords(args: Dict): string {
  const cardType = typeof args.card_type === "string" ? args.card_type.trim() : "";
  return cardType === "" ? "未分类" : `分类「${cardType}」`;
}

/**
 * 删的是一张已经在册的关系卡，它在别处已经有名字了（`model.ts` 的 `relationLabel`，
 * 形如 `沈砚 →怀疑→ 程录事`），摘要行用的就是那个名字——同一张卡在两处不能叫两个
 * 名字。反查不到就退回 id，同别处。
 */
function proposeRelationRemoveSummary(args: Dict, lookupCardLabel: LookupCardLabel): string | null {
  const id = requiredString(args, "id");
  if (id === null) return null;
  return `${named("relation.remove")} · ${cardLabel(id, lookupCardLabel)}`;
}

/**
 * 卡 / 计划节点 / 资料 / 卡版本那四支摘要行共用的头：`读取设定卡 · 沈砚`、
 * `读取计划节点 · 第三幕转折`、`读取参考资料 · 唐代官制`、`读取设定卡版本 · 沈砚`。
 *
 * **走 `cardLabel`，不原样回显 `title_or_id`。** 这一支原先叫 `echoSummary`，名副
 * 其实地把 `title_or_id` 原样印出来——模型报标题的那几次看着没事，报 id 的那几次
 * 屏幕上就是一串裸 ULID。`cardLabel` 的退回语义正好是这里要的：**查得到印现在的
 * 标题，查不到原样退回那个词**，所以模型报标题的那几次一个字都不会变，只有原先
 * 印得最糟的那几次有变化。
 *
 * 四支共用这一个头（`readCardVersionsSummary` 也从这里取），是为了「同一次读在屏
 * 幕上两处出现必须是同一个名字」只有一条路可走：这一侧和「根据」那一侧的
 * `cardBasis` 现在都只经过 `cardLabel`，两处印的是同一个名字。**这一条由
 * `toolSummary.test.ts` 里「同一次调用，摘要行和「根据」行说的是同一张卡」钉住：
 * 只改其中一侧，那条就红。**
 *
 * ~~⚠️ `cardLabel` **只按 id 查、不看 `kind`**（见它自己那一段）。于是一次
 * `read_material` 要是把 `title_or_id` 报成一张概念卡的 id，这里会印成
 * `读取参考资料 · 沈砚`。这个错位不是这一支引入的——「根据」那一侧一直就是这样
 * （`cardBasis` 同样不看 `kind`），而两侧一致比两侧各错一种好。按 `kind` 过滤是
 * 另一条路，没走：`LookupCardLabel` 根本没有「资料」这一种，过滤等于让
 * `read_material` 这一支退化成永远不查——那就既没治错位，又把这一支的接线变成
 * 一段没有任何变异抓得住的死码。~~
 * 这一段被 124-FE 推翻了，而且它当时给「不过滤」找的那个理由本身就不成立：
 * 「两侧一致比两侧各错一种好」是真的，但它只说明两侧要**一起**改，没说明错位可以
 * 留着。挡住那条路的是「`LookupCardLabel` 没有资料这一种」——那是个**可以补的**
 * 前提，补掉之后（`kind` 多了 `"material"`，接线在 `VariantAWrite.tsx` 的
 * `planWork.materials` 那一支）过滤既不会让这一支永远不查，也不会变成死码：四支各自
 * 认的那一族现在**真的能查到、也真的能查不到**。
 *
 * 所以今天四支各传各的 `kinds`（见 `SETTING_CARD_KINDS` 那一段），**族外当查不到**。
 * 两侧仍然一致——因为 `cardBasis` 吃的是同一张表、走的是同一个 `cardLabel`。
 */
function cardTitleSummary(
  args: Dict,
  lookupCardLabel: LookupCardLabel,
  prefix: string,
  kinds: readonly CardKind[],
): string | null {
  const titleOrId = requiredString(args, "title_or_id");
  if (titleOrId === null) return null;
  return `${prefix}${cardLabel(titleOrId, lookupCardLabel, kinds)}`;
}

type Dict = Record<string, unknown>;

function isDict(value: unknown): value is Dict {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 句式里要原样填进去的那个字段。缺了、不是字符串、或是空串，一律 `null`。
 *
 * 这不是给未登记工具开的兜底口子，是同一条规矩的另一面：`读取设定卡 · ` 后面
 * 空着，和编一句话一样是在假装知道。宁可只显示工具名。
 */
function requiredString(args: Dict, key: string): string | null {
  const value = args[key];
  return typeof value === "string" && value !== "" ? value : null;
}

/** 段号解不出来时的哨兵——和「这一端本来就是 `null`」不是一回事。 */
const MALFORMED = Symbol("malformed-paragraph-index");

function paragraphIndex(value: unknown): number | null | typeof MALFORMED {
  if (value === null || value === undefined) return null;
  // 非整数、负数都算解不出来：印一个 `第 0 段` 这种不存在的段号，比不印更糟。
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return MALFORMED;
  return value;
}
