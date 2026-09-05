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
  /** `${"concept"|"relation"}:${id}` → 卡片的**初始**描述 */
  cardDescriptions: Record<string, string>;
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
  | { to: "card"; cardKind: CardKind; id: string; description: string };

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
 * **`needle` 为空串的情形到不了这里**：`text.insert` 在 `assess` 的分流那一层就被
 * 截走了，空串的「出现次数」是退化的（每个位置都算命中），让它掉进计数分支等于
 * 把所有 insert 判成「不止一处」。以后谁想把 insert 挪进来，先看这一段。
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
 * `card.description` —— 写的是卡片的**初始**描述那一栏。
 *
 * `proposal_base` 读的就是 `card["description"]`（`backend/change_set.py:231-236`），
 * 比较对象和写入对象必须是同一个，否则这张表整个失效。作者若正停在某个时间点上、
 * 而这张卡在那一刻另有一份快照，采纳之后屏幕上那一段不会立刻变——**那个落差由面板
 * 说出来**（它要知道作者停在哪一刻，这一层不知道）。
 *
 * **已知缺口，本波不修**：`read_setting_card` 返回的是投影到当前时刻之后的文本
 * （`backend/agent_tools.py:169` 的 `projected["text"]`），而 `propose_description_change`
 * 提议改的是初始描述。**agent 读到的和它提议改的不是同一份。** 修法是给
 * `propose_description_change` 加 `time_point_id`，属后端，不在本波——前端不在这里
 * 擦这个影子。
 *
 * `target.kind`（`"concept"` / `"relation"`）与 `item.kind`（`"card.description"`）
 * 同名不同义，读的时候当心。这一层只认这两个值，认不出就走「我暂时不认识」。
 *
 * **拦这一道的理由是信任边界，不是「后端会赌」**：`proposal_base`
 * （`backend/change_set.py` 的 `proposal_base`，现在在 `:324-326`）先
 * `if card_kind not in {"concept", "relation"}: raise InvalidTarget`，再
 * `key = "concepts" if card_kind == "concept" else "relations"`——那道 `raise`
 * 把「其余」全挡在外面了，能走到 `else` 的**只可能**是 `"relation"`。所以后端并没有
 * 把未知值当 relation 猜。前端仍然自己拦一道，是因为 `target` 是从另一个进程递过来的
 * 数据，这一层不该拿「对面此刻的校验」当自己的前置条件——那份校验哪天松了，
 * 松的地方不会来通知这里。
 */
function assessCardDescription(
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  work: WorkText,
): ChangeVerdict {
  const cardKind = str(target, "kind");
  const cardId = str(target, "id");
  const proposed = str(payload, "description");
  if (
    (cardKind !== "concept" && cardKind !== "relation") ||
    cardId === null ||
    cardId === "" ||
    proposed === null
  ) {
    return { outcome: "unrecognised", kind: "card.description" };
  }

  const current = work.cardDescriptions[cardDescriptionKey(cardKind, cardId)];
  if (!exists(base) || current === undefined) return { outcome: "missing", proposed };

  const apply: ChangeApply = { to: "card", cardKind, id: cardId, description: proposed };
  if (str(base, "description") === current) {
    return { outcome: "ready", current, proposed, apply };
  }
  return { outcome: "drifted", current, proposed, changedField: "描述", apply };
}

/** `cardDescriptions` 的键。面板拼这张表时用同一个函数，两边不各拼各的。 */
export function cardDescriptionKey(kind: CardKind, id: string): string {
  return `${kind}:${id}`;
}

/**
 * 唯一的导出入口。分流在这一层完成——**`text.insert` 在计数之前就被截走**。
 *
 * 没见过的 `kind` 走 `unrecognised`：不 `throw`（一条认不出的条目不该让整个面板白屏），
 * 也不默默当文本处理（波 4 的结构类工具是延后不是取消，把它们猜成正文改动会写错东西）。
 */
export function assess(item: ChangeItemView, work: WorkText): ChangeVerdict {
  const target = item.target as Record<string, unknown>;
  const payload = item.payload as Record<string, unknown>;
  const base = item.base as Record<string, unknown>;
  switch (item.kind) {
    case "text.replace":
      return assessTextReplace(target, payload, base, work);
    case "text.insert":
      return assessTextInsert(target, payload, base, work);
    case "plan.node.body":
      return assessNodeBody(target, payload, base, work);
    case "card.description":
      return assessCardDescription(target, payload, base, work);
    default:
      return { outcome: "unrecognised", kind: item.kind };
  }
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
