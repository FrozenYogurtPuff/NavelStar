import type { ChangeItemView } from "./api/writes";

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
};

/** 锚点在当前正文里的一处命中，`before` / `after` 是给作者认位置的上下文。 */
export type Occurrence = {
  index: number;
  start: number;
  before: string;
  after: string;
};

/** 采纳这一条要往哪里写什么。执行归面板，这里只把它算出来。 */
export type ChangeApply =
  | { to: "chapter"; chapterId: string; text: string }
  | { to: "node"; nodeId: string; body: string }
  /**
   * `at` 是**这一笔往哪一刻写**：`null` 写初始那一份，否则写那一刻自己的那一份
   * （那一刻还没有自己的版本就在那一刻立一份新的）。它跟着 agent 提议时说的
   * `base.at` 走，**不跟着「作者现在停在哪一刻」走**。
   */
  | { to: "card"; cardKind: CardKind; id: string; at: string | null; description: string };

export type CardKind = "concept" | "relation";

/**
 * 父设计 §4.3 的四种情形，加一条「我暂时不认识」。
 *
 * `current` / `proposed` 是**给作者看的那一小块**，不是整章：`text.replace` 给的是
 * 锚点所在那一段的现在与之后，面板拿它做并排 diff。措辞和 diff 都只说到这一段，
 * 不许出现「本章未改动」这类章级断言——`ready` 从来不是对整章的担保。
 */
export type ChangeVerdict =
  | { outcome: "ready"; current: string; proposed: string; apply: ChangeApply }
  /** 目标已经找不到：把提议内容原样给出来，作者自行安放。**不自动找相近的。** */
  | { outcome: "missing"; proposed: string }
  /** 目标不止一处：列出各处让作者挑。**不猜。** */
  | { outcome: "ambiguous"; occurrences: Occurrence[]; proposed: string }
  /** 原文已变 / 已经变过：并排 diff，三条路。`changedField` 是描述类「变的是哪一项」。 */
  | {
      outcome: "drifted";
      current: string;
      proposed: string;
      changedField: string | null;
      apply: ChangeApply;
    }
  | { outcome: "unrecognised"; kind: string };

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
  if (!exists(base) || current === undefined) return { outcome: "missing", proposed };

  // 三岔在 `landTextReplace` 里，这里只把它翻成作者看得懂的三种情形。
  const landing = landTextReplace(current, anchor, proposed);
  if (landing.hits === "none") return { outcome: "missing", proposed };
  if (landing.hits === "many") {
    return { outcome: "ambiguous", occurrences: landing.occurrences, proposed };
  }

  const { hit, text: replaced } = landing;
  const end = hit.start + anchor.length;
  const nowParagraph = paragraphAround(current, hit.start, end);
  const afterParagraph = paragraphAround(replaced, hit.start, hit.start + proposed.length);
  const apply: ChangeApply = { to: "chapter", chapterId, text: replaced };

  const wasText = str(base, "text");
  const wasHits = wasText === null ? [] : countOccurrences(wasText, anchor);
  const comparable = wasText !== null && wasHits.length === 1;
  const wasParagraph = comparable
    ? paragraphAround(wasText, wasHits[0].start, wasHits[0].start + anchor.length)
    : null;

  if (wasParagraph === nowParagraph) {
    return { outcome: "ready", current: nowParagraph, proposed: afterParagraph, apply };
  }
  return {
    outcome: "drifted",
    current: nowParagraph,
    proposed: afterParagraph,
    changedField: null,
    apply,
  };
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
  if (!exists(base) || current === undefined) return { outcome: "missing", proposed };

  const apply: ChangeApply = { to: "chapter", chapterId, text: current + proposed };
  if (str(base, "text") === current) {
    return { outcome: "ready", current, proposed: current + proposed, apply };
  }
  return {
    outcome: "drifted",
    current,
    proposed: current + proposed,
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
  if (!exists(base) || current === undefined) return { outcome: "missing", proposed };

  const apply: ChangeApply = { to: "node", nodeId, body: proposed };
  if (str(base, "body") === current) {
    return { outcome: "ready", current, proposed, apply };
  }
  return { outcome: "drifted", current, proposed, changedField: "正文", apply };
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
  if (!exists(base) || current === undefined) return { outcome: "missing", proposed };

  const apply: ChangeApply = { to: "card", cardKind, id: cardId, at, description: proposed };
  if (str(base, "description") === current) {
    return { outcome: "ready", current, proposed, apply };
  }
  return { outcome: "drifted", current, proposed, changedField: "描述", apply };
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
 * 注册表：「这条提议是哪一类」全仓只在这一处分岔
 * ========================================================================== */

/** `locate` 的回答：这一条落在作品的哪一格上、那一格现在是什么。`FoldWhere` 见下。 */
type ChangeSpot = { key: string; where: FoldWhere; current: string };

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
 */
type ChangeKindSpec = {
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
  ) => ChangeSpot | null;
};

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
    { assess: assessTextReplace, land: landTextReplaceStep, locate: locateChapter },
  ],
  [
    "text.insert",
    { assess: assessTextInsert, land: landTextInsertStep, locate: locateChapter },
  ],
  [
    "plan.node.body",
    { assess: assessNodeBody, land: landNodeBodyStep, locate: locateNodeBody },
  ],
  [
    "card.description",
    {
      // 这两处 `target` 不传进去是**故意的**：认哪张卡、改哪一刻，全部只看 `base`
      // （理由见 `assessCardDescription` 和 `locateCardDescription`）。签名上就拿不到，
      // 才不会有人顺手把 AI 自报的那个 `kind` 读回去。`land` 那一支相反——见上面。
      assess: (_target, payload, base, work) => assessCardDescription(payload, base, work),
      land: landCardDescriptionStep,
      locate: (_target, base, work) => locateCardDescription(base, work),
    },
  ],
]);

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
  return spec.assess(
    item.target as Record<string, unknown>,
    item.payload as Record<string, unknown>,
    item.base as Record<string, unknown>,
    work,
  );
}

/**
 * 提议文本存在 `payload` 的哪个键下。
 *
 * 四条判定各读各的键：`text.replace` / `text.insert` 读 `text`（`:155`、`:215`），
 * `plan.node.body` / `card.description` 读 `description`（`:244`、`:285`）。改写要装
 * 回**同一个键**，所以这张表和那四行必须一起改——写错键，存回后端的是一份判定读不到
 * 的 payload，这一条从此就成了「我暂时不认识」。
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
 */
function landChange(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  current: string,
): ChangeLanding {
  const spec = CHANGE_KINDS.get(kind);
  if (spec === undefined) return { landed: false, reason: "unrecognised" };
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
  | { to: "card"; cardKind: CardKind; id: string; at: string | null };

/**
 * 这一处里的一步。
 *
 * `before` 是**上一步叠完之后的中间态**，不是作者当前作品里的原文（§4.4）。
 * A2 是接着 A1 改出来的那一句提的；展开里如果给 A2 显示原始的 T，那一屏就是在
 * 说谎——作者会以为 A2 是对着他现在看得见的字提的。
 */
export type FoldStep = { itemId: string; before: string; after: string };

/** 一处：合起来的「前→后」，加上它是由哪几步、按什么顺序叠出来的。 */
export type FoldSpot = {
  where: FoldWhere;
  before: string;
  after: string;
  steps: FoldStep[];
};

export type FoldSkipReason = "variants" | "drifted" | TransformSkipReason;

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
type OrderedStep = FoldStep & { order: number };

type Container = {
  where: FoldWhere;
  origin: string;
  text: string;
  regions: Region[];
};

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
): ChangeSpot | null {
  const chapterId = str(target, "chapter_id");
  if (chapterId === null) return null;
  const current = work.chapters[chapterId];
  if (current === undefined) return null;
  return { key: `chapter:${chapterId}`, where: { to: "chapter", chapterId }, current };
}

/**
 * `plan.node.body` 两个键都认：夹具写 `node_id`，产线上 `propose_*` 发的是 `id`。
 * 后端那侧是 `target.get("id", target.get("node_id"))`，认的也是两个。**别删任何一个。**
 */
function locateNodeBody(
  target: Record<string, unknown>,
  _base: Record<string, unknown>,
  work: WorkText,
): ChangeSpot | null {
  const nodeId = str(target, "id") ?? str(target, "node_id");
  if (nodeId === null) return null;
  const current = work.nodeBodies[nodeId];
  if (current === undefined) return null;
  return { key: `node:${nodeId}`, where: { to: "node", nodeId }, current };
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
): ChangeSpot | null {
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
  return { key, where: { to: "card", cardKind, id, at }, current };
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
  return spec.locate(target, base, work);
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
function stackOn(container: Container, landing: Landed, itemId: string, order: number): void {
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
  const containers = new Map<string, Container>();
  const appeared: string[] = [];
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

    // 形状先判、容器后找：「这条提议认不认得」由 `kind`/`target`/`payload` 说了算，
    // 跟那一章在不在作品里没关系。后端 `_merged_work` 是反过来的（先找容器，找不到
    // 就报 `missing`），差别只在一种 `propose_*` 发不出来的畸形 target 上，且两边都是
    // 不叠——回执里记了这一处。
    const shape = landChange(item.kind, target, payload, "");
    if (!shape.landed && shape.reason === "unrecognised") {
      skipped.push({ itemId: item.id, reason: "unrecognised", detail: skipDetail(shape) });
      continue;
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

    let container = containers.get(spot.key);
    if (container === undefined) {
      container = { where: spot.where, origin: spot.current, text: spot.current, regions: [] };
      containers.set(spot.key, container);
      appeared.push(spot.key);
    }

    const landing = landChange(item.kind, target, payload, container.text);
    if (!landing.landed) {
      skipped.push({ itemId: item.id, reason: landing.reason, detail: skipDetail(landing) });
      continue;
    }
    stackOn(container, landing, item.id, order);
    order += 1;
  }

  const spots: FoldSpot[] = [];
  for (const key of appeared) {
    const container = containers.get(key);
    if (container === undefined) continue;
    for (const region of container.regions) {
      spots.push({
        where: container.where,
        before: container.origin.slice(region.originStart, region.originEnd),
        after: container.text.slice(region.start, region.end),
        steps: [...region.steps]
          .sort((left, right) => left.order - right.order)
          .map(({ itemId, before, after }) => ({ itemId, before, after })),
      });
    }
  }
  return { spots, skipped };
}
