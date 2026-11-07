import {
  ancestorsOf,
  chapterLabel,
  conceptTitle,
  narrativeIndex,
  nodeById,
  nodeNumber,
  noteTitle,
  planNodeAtCaret,
  planNodeNumberLabel,
  pointRank,
  project,
  rootNodesOf,
  subtreeOf,
  tensedCardById,
  tensedCards,
  timeTitle,
  versionAt,
  fieldValuesAt,
} from "./model";
import { fieldSummaryLine, fieldsOfCategory } from "./fieldTemplates";
import { backlinks, cardTitle, type CardRef } from "./cardTemplates";
import { manuscriptCharacterCount, manuscriptParagraphRanges } from "./manuscript";
import { defaultMoments } from "./pickers";
import { ruleHead, ruleInFull, scopeLabel } from "./ruleScopes";
import type {
  Chapter,
  Material,
  NarrativePoint,
  PlanNode,
  Relation,
  RuleScope,
  Work,
} from "./types";

/**
 * The 上下文清单 — what gets sent, in the order it gets sent.
 *
 * Everything here is a pure function of `(work, focus, now)`. That is not a
 * style preference: `08-21-agent-context-retrieval` exposes `buildContextList`
 * and `projectCard` as tools, and a tool that reads component state cannot be
 * called from anywhere but the component. The panel (W4) layers sparse
 * overrides — `override[id] ?? 默认值` — on top of what comes back, which is
 * why every entry carries a **stable id** rather than a position.
 *
 * The list is also the outline of the sent text: `renderContextList` walks the
 * same sections in the same order, so what the author confirms is what the
 * model reads.
 */

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

export type ContextSectionId =
  | "rule"
  | "selection"
  | "plan"
  | "text"
  | "setting"
  | "material"
  /*
    写作简报那四块（T5 / P5）。**内容由 `writingBrief.ts` 造**，不由 `buildContextList`
    造——那个函数被 `contracts/context-list-golden.json` 整份钉着（12 条 `toEqual`），
    往里加段就是把合同一起判红，而合同不归这一单动。id 与送出抬头写在这里，是因为
    `ContextSectionId` 这个联合、`sendHeading` 那张表、`renderEntry` 那个 switch 都在
    这个文件里，分两处写就会漏掉一处而编译器不说话。
  */
  | "passage"
  | "beats"
  | "cast"
  /*
    笔记（作者 09-30：「笔记可以被当作上下文的一部分……侧边协作栏的上下文 section 中应该能显示并调整笔记选取」）。**自动那一半从不
    往这一段里放东西**：只收作者手动加的（📌）和浮窗里开着的（「浮窗」）。同简报那几块，不在 `buildContextList` 里造（合同钉着），
    由 `assembleContextList` 合进来。
  */
  | "note";

/**
 * The six sections, in send order. Section order is not configurable.
 *
 * **写作守则排在最前**，不是合同 `design.md §5` 原来写的那个位置。原话是「放在设定 / 资料
 * 之后、正文上下文之前」，可现有顺序里正文（`text`）本来就在设定（`setting`）、资料
 * （`material`）**之前**——那个位置根本不存在，照原话摆无处可摆。守则管的是「怎么写」而不是
 * 「写什么」，它对整轮有效：先给规矩，再给材料。合同那半句已经跟着这一笔改了（划线留痕）。
 */
export const contextSections: { id: ContextSectionId; title: string }[] = [
  { id: "rule", title: "写作守则" },
  { id: "selection", title: "当前选区" },
  // 光标前后那几段紧挨着「当前选区」：两段说的是同一件事的两个粗细。~~「光标前后原文」~~——作者 09-30 改叫「选区邻近」。
  { id: "passage", title: "选区邻近" },
  { id: "plan", title: "计划" },
  // 节拍进度挨着「计划」：都在回答「这里该发生什么、写到哪儿了」。
  { id: "beats", title: "节拍进度" },
  // ~~`{ id: "recap", title: "前情提要" }`~~：那一格 2026-09-23 从面板上撤了（作者），见 `writingBrief.ts` 的 `buildWritingBrief`。
  { id: "text", title: "关联正文" },
  { id: "setting", title: "关联设定与关系" },
  // 在场挨着设定：都在说人。~~「此刻在场与称谓」~~：称谓 10-06 删了。
  { id: "cast", title: "此刻在场" },
  { id: "material", title: "关联参考资料" },
  // 笔记排在参考资料后面：两样都是作者自己备下、写的时候翻的东西，笔记是草稿本，最不「定」的那一样，放最后。
  { id: "note", title: "笔记" },
];

/**
 * One version of a card, as it will be told to the model.
 *
 * `at` is the moment the author asked for; `asOf` is where the words actually
 * come from, which can be earlier when the card says nothing of its own at
 * `at`. The author-facing 「◷ …」 label reads `asOf` — that is the version in
 * force — while the sent text names `at`, because that is the moment other
 * cards are being aligned to.
 */
export type CardVersion = {
  at: string | null;
  asOf: string | null;
  /** 先前 / 更早 / 稍后 / 此刻 / 将来 / 更远. Empty when the version is unlabelled. */
  order: string;
  /** Title of `at`. Empty when the version is unlabelled. */
  name: string;
  text: string;
  /**
   * 那一刻的字段值拼成的一行（C2：「阵营：正派；境界：金丹」，`fieldSummaryLine`）。卡的分类没有字段、或一格都没填，就没有这个键——
   * `contracts/context-list-golden.json` 的十二例一字不动；`fieldCase` 那一例钉着前后端一样。
   */
  fields?: string;
};

export type EntryDetail =
  /**
   * 一条写作守则。带 id 是因为送出去的每一行都带 id（见 `renderContextList` 抬头那段：
   * 模型除了 id 没有别的抓手），而守则将来要能被指名改、指名撤。
   *
   * 适用范围（作者 10-21 使用意见第 8 条，`ruleScopes.ts`）：有范围的那几条多一格 `scope`；这一轮开场对不上这一页、只列一行开头的，
   * 再多一格 `brief`。「全部」的那几条两格都没有——`contracts/context-list-golden.json` 那十二例一字不动。
   */
  | { kind: "rule"; ruleId: string; text: string; scope?: RuleScope[]; brief?: true }
  | { kind: "selection"; where: string; text: string }
  /**
   * 计划节点。`fields`（C2 B 步）：按节点所在那条线的节点模板拼成的一行值（「方向：↘ 下行；作用：铺垫」，`fieldSummaryLine`），一行里
   * 看得出方向和作用；线没有模板、或一格都没填，就没有这个键（`contracts/context-list-golden.json` 的十二例一字不动，`planFieldCase`
   * 那一例钉着前后端一样）。
   */
  | { kind: "plan"; nodeId: string; body: string; fields?: string }
  /**
   * 卷纲 / 章纲。两支各带各的 id，而不是一支带一个 `scope` 加一个通用 `id`：
   * 一个卷 id 和一个章 id 在别处不通用，合成一支就得靠读 `scope` 才知道手里那串
   * 是什么，每个消费者都要重做一次这个判断。分开之后 `detail.volumeId` 只可能是卷。
   */
  | { kind: "outline"; scope: "volume"; volumeId: string; body: string }
  | { kind: "outline"; scope: "chapter"; chapterId: string; body: string }
  | {
      kind: "chapter";
      chapterId: string;
      words: number;
      text: string;
      current: boolean;
      /** Which 节拍 the selection fell in, on the current chapter only. */
      beatTitle: string | null;
      /**
       * `text` 第一段在那一章里的段号（1 起）：整章是 1，「结尾几段」从真段号起。发出去的那一份照它给每一段标上 `[N] `（`numberedText`；作者 10-27
       * 「现在文章标注的段落数和实际上高亮的对不上」，单子 order-be-paragraph-markers）。后端 `context_list.py` 同一格。
       */
      firstParagraph: number;
    }
  | {
      kind: "card";
      cardId: string;
      cardKind: "concept" | "relation";
      /** `project()` at 此刻 — which group the card is sent under. */
      standing: "active" | "not-yet" | "ended";
      moments: (string | null)[];
      versions: CardVersion[];
    }
  | { kind: "material"; materialId: string; useWhen: string; body: string }
  /**
   * 写作简报那四块里的一条（T5）。四块共用一支，因为对下游来说它们是同一件事：
   * 一个标题加一段已经拼好的字。
   *
   * **不按四块各开一支**：那样 `renderEntry` 要多四个分支，而四个分支印出来的东西
   * 一模一样——分支越多，「哪一块印错了」越难看出来。各块自己的形状（节拍一行一拍、
   * ~~称谓一行一条~~）在 `writingBrief.ts` 里就拼好了。
   */
  | {
      kind: "brief";
      briefId: "passage" | "beats" | "cast";
      text: string;
      /**
       * 光标 / 选区就落在这一段（只有「选区邻近」那一块给，别的块不给）。收起态画那几段原文时，这一段左边一道线（作者 09-30）；
       * 送出去照旧靠标题里那句「（光标在这里）」说。
       */
      here?: boolean;
    }
  /*
    浮窗里开着的卡才会带进来的四种（F5，设计 `docs/float-cards-design.md` §7、§12）：手动「＋ 添加」那几支里没有它们。
    每一支都带那张卡自己的 id（工具认 id，同上面几支），装的是那张卡「最核心的正文」的**全文**——作者 09-29：「发给AI的是正文」。
  */
  /** 一个节拍：所在章正文 `range` 那一截（草稿优先——拼进清单的 `work` 已经把草稿拼进了正文）。 */
  | { kind: "beat"; chapterId: string; beatId: string; words: number; text: string }
  /** 一条故事线：线名 + 线上各节点的标题（树的先后），不带节点正文——要看正文就开那个节点的卡。 */
  | { kind: "line"; lineId: string; nodes: { id: string; label: string }[] }
  /** 一个时间点 / 文件夹：说明 + 「这一刻」的反向链接摘要（拼好的几行）。 */
  | { kind: "time"; timeNodeId: string; body: string }
  /** 一张笔记：整段正文（手动「＋ 添加笔记」和浮窗开着的那张走同一个构造器，`buildNoteEntry`）。 */
  | { kind: "note"; noteId: string; body: string };

export type ContextEntry = {
  /** Stable across rebuilds. Sparse overrides hang on this. */
  id: string;
  section: ContextSectionId;
  /** What the panel shows. */
  title: string;
  /** What the sent text calls it — prose, where 「A →怀疑→ B」 is shorthand. */
  sendTitle: string;
  /** 「◷ 青绫抵司」, 「1200 字」, 「还没写」. */
  badge: string;
  included: boolean;
  /**
   * 勾不勾得动。False 的一条无论勾没勾都不发。
   *
   * 今天没有一条是 false —— 最后一处是卷纲章纲的占位行，字段落地之后它们成了真的一行。
   * 字段留着不是为了对称：一条「有这一行、但现在给不出内容」的路随时会再出现，而它与
   * `included`（作者的取舍）不是一回事，合成一个就分不清「作者不要」和「给不了」。
   */
  available: boolean;
  /** 📌 — added by hand, fixed in place. Never true on an automatic entry. */
  pinned: boolean;
  /** The author's one line, sent with the entry. */
  note: string;
  /** Why it came up. Author-facing, and the only trace of the ranking. */
  reason: string;
  detail: EntryDetail;
  /**
   * 浮窗里正开着这张卡（F5）。由 `session.tsx` 的 `applyContextOverrides` 按条目 id 落上去——浮窗是它的**第三个来源**，不在
   * `contextAdditions` 里：屏幕上一个「浮窗」小签、**没有 ×**（关掉那个标签页 / 换一张卡就拿掉），不算「已手动改动」，「重置」
   * 不动它。能取消勾选（勾选照旧按 id 记在 `contextOverrides` 里）。
   *
   * 可选、`buildContextList` 从不设它：那一半不知道浮窗，黄金合同（`contracts/context-list-golden.json`）整份钉着它的返回值。
   */
  float?: boolean;
};

export type ContextSection = {
  id: ContextSectionId;
  title: string;
  /** 「6 项」/「约 3400 字」 — the count shown beside the section heading. */
  hint: string;
  /**
   * 抬头那个数用哪个量词（「人」「拍」）。不给就是缺省的「项」。
   *
   * **给的是量词，不是那个数。** 数由 `session.tsx` 的 `hintFor` 按**当前还勾着的**条目
   * 现算——块自己那一刻算出来的是死数，作者勾掉一个人之后它不会动，而抬头上那个数不跟着
   * 动正是这一族原来的毛病（`hintFor` 抬头那句 `unticking a chapter must move it` 说的
   * 就是它）。
   */
  hintUnit?: string;
  entries: ContextEntry[];
  /** 「还有 N 条」 — kept out by the cap, reachable through ＋添加其他. */
  more: number;
};

export type ContextList = {
  now: { id: string | null; title: string };
  focus: NarrativePoint;
  sections: ContextSection[];
  /**
   * 这一轮开场带全文的那几档守则（`ContextListOptions.ruleScopes` 原样带出来）：发的时候照它填 `forwardedProps.ruleScopes`，开场里
   * 带了什么和告诉后端的是同一份。没给这个选项就没有这一格（黄金合同 `cases` 那十三例）。
   */
  ruleScopes?: RuleScope[];
};

/** Where the caret is and what is under it. */
export type ContextFocus = {
  at: NarrativePoint;
  /** The words under the caret. Empty when nothing is selected. */
  selection?: string;
};

export type ContextListOptions = {
  /** 关联正文 budget in 字. A setting later; 4000 is the suggested default. */
  wordBudget?: number;
  /** How many cards or materials a section lists before 「还有 N 条」. */
  cap?: number;
  /**
   * 前面那几章各带**结尾多少段**（T5：「关联正文」的预算改成按段落算，不再整章进整章出）。
   *
   * 不给 = 照旧整章。**默认就是不给**，因为 `contracts/context-list-golden.json` 用
   * `toEqual` 整份钉着这个函数的返回值，那 12 条用例都不带这一格——加一个默认开着的行为
   * 就是把合同一起判红，而合同不归这一单动（理由同 `writingBrief.ts` 的文件头）。
   * 产品那条路显式传（`VariantAWrite` 的 `useContextList`）。
   *
   * **当前章不受它管**：作者正写在那儿，整章都是上下文。
   */
  tailParagraphs?: number;
  /**
   * 这一轮开场带全文的那几档守则（作者 10-21 使用意见第 8 条，CONTROL 10-22 定按作者在哪一页，`ruleScopes.ts` 的 `pageRuleScopes`）。
   * 有范围、对不上的守则只列一行开头。**不给 = 每一条都带全文**（加这一格之前的样子；黄金合同 `cases` 那十三例都不带）。
   */
  ruleScopes?: readonly RuleScope[];
};

const DEFAULT_BUDGET = 4000;
const DEFAULT_CAP = 5;

// ---------------------------------------------------------------------------
// Ordering words
// ---------------------------------------------------------------------------

/**
 * 「先前」「此刻」「将来」 — the order word that goes in front of each version.
 *
 * The word is what the model understands; the time point's name rides along in
 * brackets so it can line the same moment up across two cards. A lone time
 * point name carries neither, which is why 「（截至：X）」 was dropped.
 *
 * `ats` must already be in story order. Two moments before 此刻 read
 * 「更早」「稍后」; a third and beyond stay 「更早」, since the list is printed in
 * order and the pair is what the design named. The future side mirrors it.
 */
function orderWordsFor(
  work: Work,
  ats: (string | null)[],
  nowId: string | null,
): string[] {
  const words = ats.map(() => "");
  const past: number[] = [];
  const future: number[] = [];

  ats.forEach((at, index) => {
    if (at === nowId) {
      words[index] = "此刻";
      return;
    }
    if (rankOf(work, at) < rankOf(work, nowId)) past.push(index);
    else future.push(index);
  });

  past.forEach((index, place) => {
    words[index] =
      past.length === 1 ? "先前" : place === past.length - 1 ? "稍后" : "更早";
  });
  future.forEach((index, place) => {
    words[index] = future.length === 1 || place === 0 ? "将来" : "更远";
  });

  return words;
}

/**
 * `pointRank` uses -Infinity for 初始, which makes `a - b` NaN when two of them
 * meet in a comparator. -1 says the same thing and subtracts.
 */
function rankOf(work: Work, id: string | null): number {
  const rank = pointRank(work, id);
  return rank === Number.NEGATIVE_INFINITY ? -1 : rank;
}

// ---------------------------------------------------------------------------
// One card
// ---------------------------------------------------------------------------

/**
 * 「沈砚对程录事（怀疑）」 — how a relation is told to the model. The word in brackets is the relation's value (线上的字); a
 * relation with no value is just the two ends. ~~`relation.type`~~: since 10-06 that is the category (the tag on the card), and
 * the word on the line moved to `value` (order-fe-card-categories).
 */
function relationProse(work: Work, relation: Relation): string {
  const joiner = relation.directed ? "对" : "与";
  const value = relation.value === "" ? "" : `（${relation.value}）`;
  return `${conceptTitle(work, relation.aId)}${joiner}${conceptTitle(work, relation.bId)}${value}`;
}

/**
 * One entry for one card, taking the versions at the given moments.
 *
 * Exported because the panel needs it too: changing which moments a card is
 * taken at has to produce the same shape as the automatic entry did, or the
 * order words would end up written twice and drift.
 *
 * **A card with one version, at 此刻, carries no time point name.** It is
 * simply what is true now, and naming the moment would suggest there is
 * sequencing to work out. A single version at any *other* moment is labelled —
 * that is the 伏笔 / 回忆 case, where the whole point is that it is not now.
 */
export function buildCardEntry(
  work: Work,
  cardId: string,
  moments: (string | null)[],
  nowId: string | null,
  extra: Partial<
    Pick<ContextEntry, "note" | "reason" | "pinned" | "included">
  > = {},
): ContextEntry | null {
  const found = tensedCardById(work, cardId);
  if (!found) return null;

  const asked = moments.length > 0 ? moments : [nowId];
  const ordered = [...new Set(asked)].sort(
    (a, b) => rankOf(work, a) - rankOf(work, b),
  );
  const words = orderWordsFor(work, ordered, nowId);
  const labelled = ordered.length > 1 || ordered[0] !== nowId;

  const fields = fieldsOfCategory(work.cardCategories ?? [], found.kind, found.type);
  const versions: CardVersion[] = ordered.map((at, index) => {
    const version = versionAt(work, found.card, at);
    const line = fields.length > 0 ? fieldSummaryLine(fields, fieldValuesAt(work, found.card, fields, at)) : "";
    return {
      at,
      asOf: version.asOf,
      order: labelled ? words[index] : "",
      name: labelled ? timeTitle(work, at) : "",
      text: version.text,
      ...(line !== "" ? { fields: line } : {}),
    };
  });

  const relation =
    found.kind === "relation"
      ? work.relations.find((item) => item.id === cardId)
      : undefined;

  return {
    id: `card:${cardId}`,
    section: "setting",
    title: found.label,
    sendTitle: relation ? relationProse(work, relation) : found.label,
    badge: `◷ ${versions.map((version) => timeTitle(work, version.asOf)).join("+")}`,
    included: extra.included ?? true,
    available: true,
    pinned: extra.pinned ?? false,
    note: extra.note ?? "",
    reason: extra.reason ?? "",
    detail: {
      kind: "card",
      cardId,
      cardKind: found.kind,
      standing: project(work, found.card, nowId).state,
      moments: ordered,
      versions,
    },
  };
}

// ---------------------------------------------------------------------------
// Relevance
// ---------------------------------------------------------------------------

/**
 * What the position is about, in three strengths.
 *
 * First cut is keywords + the plan node + the relation carry-over, as settled
 * in design ⑥. Vector retrieval belongs to the retrieval task; nothing here
 * needs to change when it arrives beyond a fourth term in the sum.
 */
type Corpus = { selection: string; passage: string; plan: string };

const WEIGHT = { selection: 6, plan: 4, passage: 3 };

/** Capped so one long chapter cannot outweigh the words under the caret. */
function occurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let from = 0;
  while (count < 3) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) break;
    count += 1;
    from = at + needle.length;
  }
  return count;
}

function hits(corpus: Corpus, term: string): number {
  if (term.trim().length === 0) return 0;
  return (
    occurrences(corpus.selection, term) * WEIGHT.selection +
    occurrences(corpus.plan, term) * WEIGHT.plan +
    occurrences(corpus.passage, term) * WEIGHT.passage
  );
}

/**
 * How relevant each tensed card is here.
 *
 * A concept scores on its own name. A relation does not have a name of its own
 * — it is named by its two ends — so it scores on them, and then hands half of
 * a relevant end's score to the other end. That carry-over is half the reason
 * relation cards exist: 沈砚 being on the page is what should bring 程录事 up,
 * and the relation is the only thing that knows they are connected.
 *
 * One round, not a closure: two hops away is not evidence, and a closure would
 * make the ranking depend on how densely the author happened to draw.
 */
function relevanceScores(
  work: Work,
  corpus: Corpus,
  nowId: string | null,
): Map<string, number> {
  const direct = new Map<string, number>();
  work.concepts.forEach((concept) =>
    direct.set(concept.id, hits(corpus, concept.title)),
  );

  const score = new Map(direct);
  work.relations.forEach((relation) => {
    if (project(work, relation, nowId).state !== "active") {
      score.set(relation.id, 0);
      return;
    }
    const a = direct.get(relation.aId) ?? 0;
    const b = direct.get(relation.bId) ?? 0;
    score.set(relation.id, Math.floor(Math.max(a, b) / 2));
    if (a > 0) score.set(relation.bId, (score.get(relation.bId) ?? 0) + Math.floor(a / 2));
    if (b > 0) score.set(relation.aId, (score.get(relation.aId) ?? 0) + Math.floor(b / 2));
  });

  return score;
}

/**
 * 参考资料「何时参考」那一格底下那句话（作者 10-21 转来的使用意见第 9 条：照 AI 工具规矩写的「关键词、顿号分开」作者在界面上看不到）。
 * 说的就是下面 `materialKeywords` 的切法：顿号（还有逗号、斜杠、空格）切开，每个词在正文里出现一次算一次；一整句话不切，得一字不差出现才算。
 */
export const USE_WHEN_HINT = "用顿号隔开几个关键词，比如：弹幕、直播、舆论。写成一整句匹配不上。";

/** 「何时参考」切成的那几个词：顿号、逗号（全角半角）、斜杠、空白切开，一个字的不算（「的」「了」到处都是）。 */
export function materialKeywords(useWhen: string): string[] {
  return useWhen.split(/[、,，/／\s]+/).filter((phrase) => phrase.length >= 2);
}

/** A 资料 is scored on its title and on 什么时候用, which is written for this. */
function materialScore(material: Material, corpus: Corpus): number {
  const phrases = materialKeywords(material.useWhen);
  return [material.title, ...phrases].reduce(
    (sum, term) => sum + hits(corpus, term),
    0,
  );
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/**
 * 这一章的字数。
 *
 * ~~The author's own 字数 where there is one, the manuscript's length otherwise.~~
 * **这句一直是假的**：`wordCount` 从来不是作者自己填的，它一路都是服务端按正文算出
 * 来再回给前端的（`backend/text_metrics.py` 的 `manuscript_character_count`）。
 *
 * ~~**兜底那一支不能删。** …先读 `wordCount`，为 0 才数正文。~~ **2026-09-13 改成永远数正文（151-FE）。**
 * `wordCount` 是服务端**载入那一刻**算好的数，作者打了字它不会跟着变：浏览器回归里在第 1 章末尾打一句，
 * 抬头、左栏、大纲都跟上了，右栏「正在参考 → 关联正文」那一章还停在打字之前的数，退回书架重开才对上。
 * 空包上新建的章不受影响，只是因为新章的 `wordCount` 起步是 0、恰好走了数正文那一支——看着像「有节拍的
 * 章才不刷新」，其实是「服务端算过的章才不刷新」（151 在游离树里拆开量过：没节拍但 `wordCount > 0` 的
 * 一章照样不刷新，有节拍但 `wordCount` 为 0 的一章照样刷新）。
 *
 * 所以只留一把尺：数这一刻清单里那一份正文（`useContextList` 已经把屏幕上的草稿拼进去），用抬头、左栏、
 * 大纲同一个 `manuscriptCharacterCount`（`/\s/g`，和后端 `manuscript_character_count` 一字不差）。
 * 正文载入时和 `wordCount` 是同一个数，打了字就跟着字走。`session.tsx` 手动加一章那一条也调这里，不再
 * 自己抄一份。
 */
export function chapterWords(chapter: Chapter): number {
  return chapterTextCount(chapter.id, chapter.text);
}

/**
 * 这一章这一份正文有多少字（同 `chapterWords`，同一张表）。章树每一行报的字数也走它（EXP-BATCH2 单 5 · M4）：~~每画一次全书每章重数一遍~~——
 * 310 章 180 万字的书上作者每打一个字光数字数 8 ms；正文没换（同一个字符串）就回上一次数的，打字那一章换了一份才重数它。章树数的是草稿
 * （`drafts[id] ?? text`），协作格的清单拼进去的也是同一份草稿，两处问的是同一个字符串，不来回顶掉。
 */
export function chapterTextCount(chapterId: string, text: string): number {
  const held = countedChapters.get(chapterId);
  if (held !== undefined && held.text === text) return held.words;
  const words = manuscriptCharacterCount(text, 0, text.length);
  countedChapters.set(chapterId, { text, words });
  return words;
}

/*
  **按章记住上一次数的那一份正文。**

  协作格的清单跟着 planWork 重建——作者在大纲页每打一个章纲字就重建一次（纲目本来就在清单
  里，重建是对的）。每次重建把当前章数两遍、前面几章各切一次段再数一遍结尾，作者那本书
  161 万字，一次就是几毫秒，而这些正文在大纲页上根本改不了：打章纲时每一章的正文都还是同
  一个字符串，比一下就知道不用再数。

  判据是字符串本身，不是章 id：换了一本书、或者草稿改了正文，同一个 id 对着的是另一份字，
  比不上就重数。一章一格，不会随着按键越攒越多。
*/
const countedChapters = new Map<string, { text: string; words: number }>();
const tailedChapters = new Map<
  string,
  { text: string; paragraphs: number; piece: TailPiece }
>();

/**
 * The default 上下文清单 at a position.
 *
 * Automatic entries only — no pins, no overrides, no author edits. Those are
 * the panel's, laid over this by id.
 */
export function buildContextList(
  work: Work,
  focus: ContextFocus,
  nowId: string | null,
  options: ContextListOptions = {},
): ContextList {
  const budget = options.wordBudget ?? DEFAULT_BUDGET;
  const cap = options.cap ?? DEFAULT_CAP;
  const tail = options.tailParagraphs;

  const chapter = work.chapters.find((item) => item.id === focus.at.chapterId);
  const beat =
    chapter && focus.at.beatId
      ? chapter.beats.find((item) => item.id === focus.at.beatId)
      : undefined;
  const selection = focus.selection ?? "";

  const chain = planChainAt(work, focus.at);
  const corpus: Corpus = {
    selection,
    // A beat with no range is named but not yet written (`Beat.range` is null
    // by design, not by accident), so it cannot narrow the passage. Fall back
    // to the whole chapter — the same corpus the no-beat case gets — rather
    // than to an empty slice, which would silently drop the passage weight.
    passage:
      beat && chapter && beat.range
        ? chapter.text.slice(beat.range.start, beat.range.end)
        : chapter?.text ?? "",
    plan: chain.map(({ node }) => `${node.title}\n${node.body}`).join("\n"),
  };

  return {
    now: { id: nowId, title: timeTitle(work, nowId) },
    focus: focus.at,
    ...(options.ruleScopes === undefined ? {} : { ruleScopes: [...options.ruleScopes] }),
    sections: [
      ruleSection(work, options.ruleScopes),
      selectionSection(work, chapter, beat?.title ?? null, selection),
      planSection(work, chain, chapter),
      textSection(work, chapter, beat?.title ?? null, budget, tail),
      settingSection(work, corpus, nowId, cap),
      materialSection(work, corpus, cap),
    ],
  };
}

/**
 * The plan nodes this passage belongs to, root first.
 *
 * `several` means two nodes cover the passage and disagree about when it
 * happens. Both chains go in: the section sends titles and descriptions only,
 * so listing both costs little, while sending neither would quietly leave the
 * model with no idea what this passage is for. The author unticks the wrong one.
 */
function planChainAt(work: Work, at: NarrativePoint): PlanLink[] {
  const caret = planNodeAtCaret(work, at);
  const heads =
    caret.kind === "one"
      ? [caret.nodeId]
      : caret.kind === "several"
        ? caret.choices.map((choice) => choice.nodeId)
        : [];

  const chain: PlanLink[] = [];
  heads.forEach((id) => {
    const node = nodeById(work, id);
    if (!node) return;
    [...ancestorsOf(work, node)].reverse().concat(node).forEach((item) => {
      const held = chain.find((link) => link.node.id === item.id);
      if (held) held.head ||= item.id === id;
      else chain.push({ node: item, head: item.id === id });
    });
  });
  return chain;
}

/** A node on the chain, and whether it is the one the passage belongs to. */
type PlanLink = { node: PlanNode; head: boolean };

/**
 * ①写作守则 —— 全书一份的规矩（C1，`design.md §5`）。
 *
 * **不跟着落点走，也不跟着这一条对话走**：它是全书的，每一轮、每一条对话都带同一份。这也是
 * 它和下面五段的根本分别——那五段都是「这个位置相关的东西」，这一段是「不管写哪儿都要照做的
 * 规矩」。所以这里既不打分也不裁剪（`cap` 一个字都不看）：裁掉一条就是作者写过的规矩不作数。
 *
 * **只收启用的**。停用是作者说「这条先别管」，把它送过去等于没停用。
 *
 * `available` 恒为 `true`、`pinned` 恒为 `false`：守则没有「有这一行但给不出内容」的状态
 * （空正文根本存不进包里，服务端 422），也不是手动加进来的那一类。`included` 仍是默认值，
 * 作者可以在「上下文」卡里临时勾掉某一条（§8.1 第 1 条）——这一栏里每一条本来都勾得掉，
 * 守则单独不给勾就成了例外。
 */
function ruleSection(work: Work, ruleScopes: readonly RuleScope[] | undefined): ContextSection {
  const entries: ContextEntry[] = work.writingRules
    .filter((rule) => rule.enabled)
    .map((rule) => {
      /*
        适用范围（作者 10-21 使用意见第 8 条）：全部的那几条和从前一字不差；有范围的签上写哪几类、`detail` 带 `scope`；这一页对不上的
        再带 `brief`，送出去只列一行开头（`renderEntry`）。同后端 `rule_scopes.rule_entry`，黄金合同 `ruleScopeCases` 对拍。
      */
      const scope = rule.scope ?? [];
      const label = scopeLabel(scope);
      const detail: EntryDetail =
        scope.length === 0
          ? { kind: "rule", ruleId: rule.id, text: rule.text }
          : ruleInFull(scope, ruleScopes)
            ? { kind: "rule", ruleId: rule.id, text: rule.text, scope: [...scope] }
            : { kind: "rule", ruleId: rule.id, text: rule.text, scope: [...scope], brief: true };
      return {
        // 跨重建稳定：钉的是守则自己的 id，不是它在数组里的位置。
        id: `rule:${rule.id}`,
        section: "rule",
        title: rule.text,
        sendTitle: rule.text,
        badge: scope.length === 0 ? "" : label,
        included: true,
        available: true,
        pinned: false,
        note: "",
        reason: scope.length === 0 ? "全书写作守则" : `只对${label}`,
        detail,
      };
    });

  return {
    id: "rule",
    title: "写作守则",
    hint: `${entries.length} 项`,
    more: 0,
    entries,
  };
}

/**
 * 「当前选区」——光标落在哪一章（哪一拍）、选中了哪几个字。
 *
 * **找不到那一章（书里还没有章）就是空的一区**（2026-10-01）。~~写成一行「未知章节」~~：那是编出来的一章——发出去
 * 的字里多一段「【正在写的位置】章 （空）/ 未知章节」，模型拿着一个不存在的落点作答。空着的这一区 `renderContextList`
 * 自己会跳过，面板上照别的空区那一句说（`VariantAWrite` 的 `SelectionCard`）。后端 `context_list.py` 同一条规矩。
 * 黄金合同（`contracts/context-list-golden.json`）`cases` 十三条都落在真有的章上，碰不到这一支。
 */
function selectionSection(
  work: Work,
  chapter: Chapter | undefined,
  beatTitle: string | null,
  selection: string,
): ContextSection {
  if (!chapter) return { id: "selection", title: "当前选区", hint: "", more: 0, entries: [] };
  const label = chapterLabel(work, chapter.id);
  const where = beatTitle ? `${label} ·「${beatTitle}」这一节拍` : label;

  return {
    id: "selection",
    title: "当前选区",
    hint: "",
    more: 0,
    entries: [
      {
        id: "selection",
        section: "selection",
        title: where,
        sendTitle: where,
        badge: "",
        included: true,
        available: true,
        pinned: false,
        note: "",
        reason: "光标所在",
        detail: { kind: "selection", where, text: selection },
      },
    ],
  };
}

/** 节点那一行值（同后端 `context_list` 的拼法）：线没模板、一格都没填就什么都不带。 */
function planFieldLine(work: Work, node: PlanNode): { fields?: string } {
  const fields = work.lines.find((line) => line.id === node.lineId)?.fields ?? [];
  const line = fields.length > 0 ? fieldSummaryLine(fields, node.fieldValues ?? {}) : "";
  return line !== "" ? { fields: line } : {};
}

/**
 * 计划 — the node's whole ancestor chain, titles and descriptions.
 *
 * Deliberately does **not** follow `textRefs`. Manuscript from elsewhere is
 * ③关联正文's, where it is counted against the budget and can be turned off one
 * chapter at a time; pulling it in here would send it twice and count it once.
 */
function planSection(
  work: Work,
  chain: PlanLink[],
  chapter: Chapter | undefined,
): ContextSection {
  const entries: ContextEntry[] = chain.map(({ node, head }) => {
    const label = `${planNodeNumberLabel(work, node.id)} ${node.title}`.trim();
    return {
      id: `plan:${node.id}`,
      section: "plan",
      title: label,
      sendTitle: label,
      badge: "",
      included: true,
      available: true,
      pinned: false,
      note: "",
      reason: head ? "当前计划节点" : "上级安排",
      detail: { kind: "plan", nodeId: node.id, body: node.body, ...planFieldLine(work, node) },
    };
  });

  const volume = chapter
    ? work.volumes.find((item) => item.id === chapter.volumeId)
    : undefined;
  const volumeOutline =
    volume && buildOutlineEntry(work, "volume", volume.id, { reason: "当前章所属卷" });
  if (volumeOutline) entries.push(volumeOutline);
  const chapterOutline =
    chapter && buildOutlineEntry(work, "chapter", chapter.id, { reason: "当前章" });
  if (chapterOutline) entries.push(chapterOutline);

  return {
    id: "plan",
    title: "计划",
    hint: `${entries.length} 项`,
    more: 0,
    entries,
  };
}

/**
 * 一条卷纲 / 章纲。自动摆上去的那两条和作者手动加进来的那些走的是这一个构造器 ——
 * 手动加的和自动来的必须是同一行，两处各搭一遍迟早长成两行。
 *
 * id 里带上那个卷 / 章的 id（`plan:outline:chapter:c1`，不是 `plan:outline:chapter`），
 * 因为它不只是「当前章那一条」：「＋ 添加大纲」要能把**别的**卷、别的章的纲目也加进来，
 * 而手动加入这件事整个是靠 id 认目标的。固定 id 会让第二条把第一条顶掉。
 *
 * `available` 看写没写：空纲目仍留在清单里提示作者，但不能勾选发送一段空正文。
 * `included` 仍接受稀疏 override；有正文时作者可以手动取消，不由 available 反向覆盖。
 *
 * 卷 / 章找不到时返回 null，跟 `manualEntry` 里别的几支一样：作者删掉一个卷之后，
 * 那条手动加入的记录还留着，重建时应当悄悄落空，而不是造一行指向不存在的东西。
 */
export function buildOutlineEntry(
  work: Work,
  scope: "volume" | "chapter",
  targetId: string,
  overrides: {
    included?: boolean;
    note?: string;
    pinned?: boolean;
    reason?: string;
  } = {},
): ContextEntry | null {
  const found =
    scope === "volume"
      ? work.volumes.find((item) => item.id === targetId)
      : work.chapters.find((item) => item.id === targetId);
  if (found === undefined) return null;
  const body = found.outline;
  const title =
    scope === "volume"
      ? `卷纲 · ${found.title}`
      : `章纲 · ${chapterLabel(work, targetId)}`;
  return {
    id: `plan:outline:${scope}:${targetId}`,
    section: "plan",
    title,
    sendTitle: title,
    // **这一行里故意有两把尺，不要统一。**
    // 「有没有写过」用 `body.length > 0`：后端那边是 `if outline else '还没写'`
    // （`backend/context_list.py`），判的是原始字符串的真假，不是字数。一份只敲了个
    // 换行的纲目在后端算「写过」，这里也必须算「写过」——所以这个判断不能改成
    // `manuscriptCharacterCount(...) > 0`，那会让同一份纲目在前后端一个说写过一个说
    // 没写。
    // 「写了多少字」才用统一的那把尺（`/\s/g`，不算空白），和后端
    // `context_list.py` 里的 `manuscript_character_count(outline)` 对上。
    // 这一处同时供卷纲和章纲用。
    badge:
      body.length > 0
        ? `${manuscriptCharacterCount(body, 0, body.length)} 字`
        : "还没写",
    included: overrides.included ?? body.length > 0,
    available: body.length > 0,
    pinned: overrides.pinned ?? false,
    note: overrides.note ?? "",
    reason: overrides.reason ?? "手动加入",
    detail:
      scope === "volume"
        ? { kind: "outline", scope, volumeId: targetId, body }
        : { kind: "outline", scope, chapterId: targetId, body },
  };
}

/**
 * ③关联正文 — whole chapters, never single 节拍.
 *
 * A 节拍 can be two hundred words; handing that to a model to continue from is
 * the same as handing it nothing. The current chapter always goes, with the
 * selection's 节拍 named so the model knows whether it is writing into the end
 * or into the middle. Earlier chapters fill backwards until the budget runs
 * out, and the first one that does not fit is still listed, unticked — the
 * author can see the next rung and take it.
 */
function textSection(
  work: Work,
  chapter: Chapter | undefined,
  beatTitle: string | null,
  budget: number,
  tail: number | undefined,
): ContextSection {
  const entries: ContextEntry[] = [];
  if (!chapter) {
    return { id: "text", title: "关联正文", hint: "约 0 字", more: 0, entries };
  }

  entries.push(chapterEntry(work, chapter, true, beatTitle, true, "当前章"));
  let spent = chapterWords(chapter);

  const here = narrativeIndex(work, { chapterId: chapter.id, beatId: null });
  const earlier = work.chapters
    .map((item) => ({
      chapter: item,
      slot: narrativeIndex(work, { chapterId: item.id, beatId: null }),
    }))
    .filter((item) => item.slot >= 0 && here >= 0 && item.slot < here)
    // An unwritten chapter costs nothing and says nothing; listing it would
    // only push a chapter that does have words out of the budget.
    .filter((item) => item.chapter.text.trim().length > 0)
    .sort((a, b) => b.slot - a.slot)
    .map((item) => item.chapter);

  let listed = 0;
  for (const item of earlier) {
    /*
      **按段算的那一路（T5）**：前面那几章不再整章进整章出，各带自己的结尾几段。

      整章进整章出的毛病是「全有或全无」：前一章要是长过预算，作者就一段上文都拿不到，
      而接着往下写最要紧的恰恰是**上一章怎么收的**。

      `tail` 不给时照旧整章——那是黄金合同钉着的行为（见 `ContextListOptions`）。
    */
    const piece = tail === undefined ? null : tailOf(item, tail);
    const words = piece === null ? chapterWords(item) : piece.words;
    listed += 1;
    /*
      **前一章的结尾是保底的**：就算它自己就超了预算也带上（`listed === 1`）。这一块的
      全部用处就是「接着上一章往下写」，把它挤掉之后，剩下那几章的结尾反而没有落点。
    */
    const guaranteed = piece !== null && listed === 1;
    if (guaranteed || spent + words <= budget) {
      entries.push(
        chapterEntry(work, item, true, null, false, guaranteed && spent + words > budget
          ? "前一章的结尾，超预算也带上"
          : piece === null
            ? "往前补足字数预算"
            : "往前补足字数预算（只带结尾几段）", piece),
      );
      spent += words;
      continue;
    }
    entries.push(chapterEntry(work, item, false, null, false, "超出字数预算", piece));
    break;
  }

  const included = entries
    .filter((entry) => entry.included && entry.detail.kind === "chapter")
    .reduce(
      (sum, entry) =>
        sum + (entry.detail.kind === "chapter" ? entry.detail.words : 0),
      0,
    );

  return {
    id: "text",
    title: "关联正文",
    hint: `约 ${included} 字`,
    more: Math.max(0, earlier.length - listed),
    entries,
  };
}

/**
 * 一章的**结尾几段**：正文、字数，以及带了几段。
 *
 * 段的切法用 `manuscriptParagraphRanges`（正文编辑器排版那一刀）——和作者在屏幕上数的
 * 段是同一刀，也和写作简报那一块是同一刀。
 */
type TailPiece = { text: string; words: number; count: number; first: number };

function tailOf(chapter: Chapter, paragraphs: number): TailPiece {
  // 切段和数字都跟着正文走，正文没变就是上一次那一份（缓存的理由见 `countedChapters`）。
  const held = tailedChapters.get(chapter.id);
  if (held !== undefined && held.text === chapter.text && held.paragraphs === paragraphs) {
    return held.piece;
  }
  const piece = cutTail(chapter, paragraphs);
  tailedChapters.set(chapter.id, { text: chapter.text, paragraphs, piece });
  return piece;
}

function cutTail(chapter: Chapter, paragraphs: number): TailPiece {
  const ranges = manuscriptParagraphRanges(chapter.text);
  const taken = ranges.slice(Math.max(0, ranges.length - paragraphs));
  if (taken.length === 0) {
    return { text: chapter.text, words: chapterWords(chapter), count: 0, first: 1 };
  }
  const text = chapter.text.slice(taken[0].from, taken[taken.length - 1].to);
  return {
    text,
    words: manuscriptCharacterCount(text, 0, text.length),
    count: taken.length,
    // 这一截第一段在那一章里的段号：发出去时照它标 `[N] `，不从 1 数。
    first: ranges.length - taken.length + 1,
  };
}

function chapterEntry(
  work: Work,
  chapter: Chapter,
  included: boolean,
  beatTitle: string | null,
  current: boolean,
  reason: string,
  piece: TailPiece | null = null,
): ContextEntry {
  const words = piece === null ? chapterWords(chapter) : piece.words;
  const label = chapterLabel(work, chapter.id);
  return {
    id: `text:${chapter.id}`,
    section: "text",
    title: current ? `${label}（当前章）` : label,
    sendTitle: label,
    badge: piece === null ? `${words} 字` : `结尾 ${piece.count} 段 · ${words} 字`,
    included,
    available: true,
    pinned: false,
    note: "",
    reason,
    detail: {
      kind: "chapter",
      chapterId: chapter.id,
      words,
      text: piece === null ? chapter.text : piece.text,
      current,
      beatTitle,
      firstParagraph: piece === null ? 1 : piece.first,
    },
  };
}

/**
 * ④关联设定与关系 — the cards that hold at 此刻, each at the version in force.
 *
 * A card that does not hold now never turns up on its own. That single rule is
 * what the whole timeline is for: the model cannot spoil what it was not given,
 * and cannot use a stale version it was not given either.
 *
 * The one exception is a card that has its own snapshot exactly at 此刻. The
 * author is writing on its turning point, which is the strongest relevance
 * signal there is, so it is listed whatever it scored — and it is listed with
 * the version before it as well, because a model handed only the new version
 * can state the new fact but cannot write the *becoming*.
 */
function settingSection(
  work: Work,
  corpus: Corpus,
  nowId: string | null,
  cap: number,
): ContextSection {
  const scores = relevanceScores(work, corpus, nowId);
  const standing = tensedCards(work).filter(
    (entry) => project(work, entry.card, nowId).state === "active",
  );

  const ranked = standing
    .map((entry, index) => ({ entry, index, score: scores.get(entry.id) ?? 0 }))
    .sort((a, b) => b.score - a.score || a.index - b.index);

  const top = ranked.slice(0, cap);
  const turning = ranked
    .slice(cap)
    .filter((item) => defaultMoments(work, item.entry.card, nowId).changingNow);

  // The note stays empty here. 「这一刻正在转变…」 is prefilled when the author
  // adds a card by hand and is being shown what the default did; on an
  // automatic entry the 先前/此刻 pair already says it, and repeating one
  // sentence under every card that turns at this moment only dilutes it.
  const entries = [...top, ...turning].flatMap((item) => {
    const moments = defaultMoments(work, item.entry.card, nowId);
    const built = buildCardEntry(work, item.entry.id, moments.selected, nowId, {
      reason: moments.changingNow ? "此刻正在改变" : "此刻成立",
    });
    return built ? [built] : [];
  });

  return {
    id: "setting",
    title: "关联设定与关系",
    hint: `${entries.length} 项`,
    more: Math.max(0, ranked.length - entries.length),
    entries,
  };
}

/** ⑤关联资料 — same shape, no tense: a 资料 is about the world, not in it. */
function materialSection(
  work: Work,
  corpus: Corpus,
  cap: number,
): ContextSection {
  // 同分时按 `position` 排，不按 `work.materials` 的数组下标。
  //
  // 今天两者同解——`storage.py` 的 `_rows` 就是按 `position` 出的，`materials.py`
  // 建 / 删 / 重排都会把 `position` 压回稠密唯一的 0..n-1——所以这一改一个字节的输出
  // 都不动（`contracts/context-list-golden.json` 照旧全绿）。改的是**写下来的规则**：
  // 后端 `context_list.py` 的第二键一直是 `position`，这边写成下标，等于同一份清单
  // 在两端各写了一条规则，哪天数组顺序和 `position` 分了家，两边就会给出不同的次序，
  // 而合同是拿今天这份数据钉的，钉不住那一天。
  const ranked = work.materials
    .map((material) => ({ material, score: materialScore(material, corpus) }))
    .sort(
      (a, b) => b.score - a.score || a.material.position - b.material.position,
    );

  const entries: ContextEntry[] = ranked.slice(0, cap).map(({ material }) => ({
    id: `material:${material.id}`,
    section: "material",
    title: material.title,
    sendTitle: material.title,
    badge: "",
    included: true,
    available: true,
    pinned: false,
    note: "",
    reason: material.useWhen ? `用于${material.useWhen}` : "",
    detail: {
      kind: "material",
      materialId: material.id,
      useWhen: material.useWhen,
      body: material.body,
    },
  }));

  return {
    id: "material",
    title: "关联参考资料",
    hint: `${entries.length} 项`,
    more: Math.max(0, ranked.length - entries.length),
    entries,
  };
}

// ---------------------------------------------------------------------------
// 浮窗里开着的卡才会带进来的几种（F5）
// ---------------------------------------------------------------------------

/*
  章、章纲卷纲、计划节点、设定 / 关系卡、资料这几类，浮窗开着它们时走的是手动「＋ 添加」那几支同一个构造器（`session.tsx` 的
  `manualEntry`：`buildCardEntry` / `buildOutlineEntry` / 章全文……），一样东西只一种写法。下面这四种是 F5 跟着浮窗带进来的：节拍、
  故事线、时间点，外加笔记（N2）。~~手动加不进来~~——09-30 起「＋ 添加」也挑得到它们（作者：「如果现在有什么内容浮窗能够显示但是上下文
  中不支持……尽快添加」），挑中的那张卡进哪一条照样问模板（`cardTemplates.ts` 的 `cardContext`），和浮窗那一路是同一个条目 id、同一个
  构造器。条目 id 各自带前缀（`beat:` / `line:` / `time:` / `note:`），跟别的几种不撞。

  找不到那条就交回 `null`（同 `buildOutlineEntry`）：浮窗那一页开着一张已经被删掉的卡时，清单上不出一行指向不存在的东西。
*/

type EntryExtra = Partial<Pick<ContextEntry, "note" | "reason" | "pinned" | "included">>;

function countWords(text: string): number {
  return manuscriptCharacterCount(text, 0, text.length);
}

/**
 * 一个节拍：所在章正文 `range` 那一截——**全文**，不是开头几句（作者 09-29：「发给AI的是正文」）。节拍还没落在正文里（`range` 是
 * `null`）时这一行在、勾不动：没有字可送（同空纲目那一行的 `available`）。
 */
export function buildBeatEntry(
  work: Work,
  chapterId: string,
  beatId: string,
  extra: EntryExtra = {},
): ContextEntry | null {
  const chapter = work.chapters.find((item) => item.id === chapterId);
  const beat = chapter?.beats.find((item) => item.id === beatId);
  if (chapter === undefined || beat === undefined) return null;
  const text = beat.range === null ? "" : chapter.text.slice(beat.range.start, beat.range.end);
  const words = countWords(text);
  const title = `${chapterLabel(work, chapter.id)} · ${beat.title === "" ? "未命名节拍" : beat.title}`;
  return {
    id: `beat:${chapter.id}:${beat.id}`,
    section: "text",
    title,
    sendTitle: title,
    badge: beat.range === null ? "还没落在正文里" : `${words} 字`,
    included: extra.included ?? true,
    available: beat.range !== null,
    pinned: extra.pinned ?? false,
    note: extra.note ?? "",
    reason: extra.reason ?? "",
    detail: { kind: "beat", chapterId: chapter.id, beatId: beat.id, words, text },
  };
}

/** 一条故事线：线名 + 线上各节点的标题，按树的先后（先上级、再下级，同层按位置）。 */
export function buildLineEntry(work: Work, lineId: string, extra: EntryExtra = {}): ContextEntry | null {
  const line = work.lines.find((item) => item.id === lineId);
  if (line === undefined) return null;
  const nodes = rootNodesOf(work, line.id)
    .flatMap((node) => subtreeOf(work, node))
    .map((node) => ({
      id: node.id,
      label: `${nodeNumber(work, node.id)} ${node.title === "" ? "未命名节点" : node.title}`.trim(),
    }));
  const title = `故事线 · ${line.title === "" ? "未命名故事线" : line.title}`;
  return {
    id: `line:${line.id}`,
    section: "plan",
    title,
    sendTitle: title,
    badge: `${nodes.length} 个节点`,
    included: extra.included ?? true,
    available: true,
    pinned: extra.pinned ?? false,
    note: extra.note ?? "",
    reason: extra.reason ?? "",
    detail: { kind: "line", lineId: line.id, nodes },
  };
}

/**
 * 「这一刻」的反向链接摘要，一种说法一行。说法就是浮窗卡上「被链到」那一段的分组（`cardTemplates.ts` 的推导表）——**从同一份
 * `backlinks` 读，不另推一遍**：两处各推一遍，迟早卡上说一套、送出去的说另一套。
 */
const MOMENT_LINES: readonly { rel: string; say: string }[] = [
  { rel: "在文件夹", say: "这一段里的时间点" },
  { rel: "故事时间", say: "这一刻的章" },
  { rel: "时间", say: "这一刻的计划节点" },
  { rel: "登场", say: "在这一刻登场" },
  { rel: "退场", say: "在这一刻退场" },
  { rel: "描述有更新", say: "描述在这一刻有更新" },
];

/** 摘要里一张卡叫什么：计划节点带号（同「计划」那一段的行名），关系卡用送出去的那种说法（「沈砚对程录事（怀疑）」）。 */
function momentName(work: Work, from: CardRef): string {
  if (from.kind === "planNode") return `${planNodeNumberLabel(work, from.id)} ${nodeById(work, from.id)?.title ?? ""}`.trim();
  if (from.kind === "relation") {
    const relation = work.relations.find((item) => item.id === from.id);
    if (relation !== undefined) return relationProse(work, relation);
  }
  return cardTitle(work, from) ?? "";
}

/** 一个时间点 / 文件夹：名、说明，和「这一刻」有哪几章、哪几个计划节点、谁登场 / 退场 / 描述有更新（文件夹：底下的时间点）。 */
export function buildTimeEntry(work: Work, timeNodeId: string, extra: EntryExtra = {}): ContextEntry | null {
  const node = work.timeNodes.find((item) => item.id === timeNodeId);
  if (node === undefined) return null;
  const folder = node.kind === "folder";
  const name = node.title !== "" ? node.title : folder ? "未命名文件夹" : "未命名时间点";
  const title = `${folder ? "时间段" : "时间点"} · ${name}`;
  const linked = backlinks(work, { kind: "timeNode", id: node.id });
  const summary = MOMENT_LINES.flatMap(({ rel, say }) => {
    const names = [...new Set(linked.filter((link) => link.rel === rel).map((link) => momentName(work, link.from)))].filter(
      (one) => one !== "",
    );
    return names.length === 0 ? [] : [`${say}：${names.join("、")}`];
  });
  const body = [...(node.description.trim() === "" ? [] : [node.description]), ...summary].join("\n");
  return {
    id: `time:${node.id}`,
    section: "plan",
    title,
    sendTitle: title,
    badge: `${countWords(body)} 字`,
    included: extra.included ?? true,
    available: true,
    pinned: extra.pinned ?? false,
    note: extra.note ?? "",
    reason: extra.reason ?? "",
    detail: { kind: "time", timeNodeId: node.id, body },
  };
}

/**
 * 一张笔记（作者 09-29：「类似草稿本，参考 Apple Notes」）。那张卡（N2，`cardTemplates.ts` 的 `noteTemplate`）的 `context` 指到这里。
 * 落在它自己那一段「笔记」（作者 09-30；~~从前塞在「参考资料」那一段~~，标题前面因此缀着「笔记 · 」好认——有了自己那一段，那个
 * 前缀就是重复，去掉）。标题同那张卡（`model.ts` 的 `noteTitle`：正文第一行非空的字，空笔记叫「新笔记」）。
 */
export function buildNoteEntry(work: Work, noteId: string, extra: EntryExtra = {}): ContextEntry | null {
  const note = work.notes.find((item) => item.id === noteId);
  if (note === undefined) return null;
  const title = noteTitle(note.body);
  return {
    id: `note:${note.id}`,
    section: "note",
    title,
    sendTitle: title,
    badge: `${countWords(note.body)} 字`,
    included: extra.included ?? true,
    available: note.body.trim() !== "",
    pinned: extra.pinned ?? false,
    note: extra.note ?? "",
    reason: extra.reason ?? "",
    detail: { kind: "note", noteId: note.id, body: note.body },
  };
}

// ---------------------------------------------------------------------------
// 合同外的几段，和整个底子怎么拼
// ---------------------------------------------------------------------------

/**
 * 「笔记」那一段的底子：**永远是空的**。笔记是作者自己的草稿本，不按落点挑、也不按相关度挑——书里有十张笔记，谁都没加、浮窗也没开，
 * 上下文里就一张都没有。进这一段的只有作者手动加的和浮窗里开着的，两样都由 `session.tsx` 的 `applyContextOverrides` 落进来。
 *
 * **空段也要在**：「＋ 添加笔记」挂在这一段底下（`VariantAWrite.tsx` 的 `ContextSectionBlock`），没有这一段就加不进第一张；
 * `applyContextOverrides` 也只往底子里已有的段里落，没有这一段的话，手动加的、浮窗开着的笔记会悄悄没了。
 */
export function noteSection(): ContextSection {
  return { id: "note", title: "笔记", hint: "0 项", more: 0, entries: [] };
}

/**
 * 清单的整个底子：`buildContextList` 那六段（合同钉着）+ 合同外的几段（写作简报那几块、笔记那一段），照 `contextSections` 的先后
 * 排好——那张表就是送出顺序，甩在最后的话屏幕上的次序和送出去的次序会分家。
 *
 * `useContextList` 和测试都从这里拼，别各拼一份：哪一处漏了「笔记」那一段，那一处的笔记就没有段可落。
 */
export function assembleContextList(built: ContextList, brief: readonly ContextSection[]): ContextList {
  const byId = new Map([...brief, noteSection()].map((section) => [section.id, section]));
  const sections = contextSections.flatMap((slot) => {
    const held = byId.get(slot.id);
    if (held !== undefined) return [held];
    const found = built.sections.find((section) => section.id === slot.id);
    return found === undefined ? [] : [found];
  });
  return { ...built, sections };
}

// ---------------------------------------------------------------------------
// The sent text
// ---------------------------------------------------------------------------

const sendHeading: Record<ContextSectionId, string> = {
  // 守则是**命令**，不是材料。这一句把整段的身份说死，免得模型把它读成「又一份参考资料」。
  rule: "【写作守则 —— 全书通用，每一条都要照做】",
  selection: "【正在写的位置】",
  // Plan nodes are arrangements, not facts, and must not read as either. The
  // heading says so once, for the whole group, rather than per line.
  plan: "【这一段的安排 —— 是尚未写进正文的计划，不是已发生的正文】",
  text: "【正文】",
  setting: "【设定与关系】",
  material: "【参考资料】",
  note: "【笔记】",
  /*
    简报那几块。每一句抬头都把「这是什么、该怎么用」说死一次。

    ~~文风样例那一句尤其要紧：不说清的话，模型容易把样例里的情节当成已经发生的事写进去。~~
    **2026-09-19 作者把文风样例整块取消了**（「文风样例 取消掉吧」）——连同它的抬头一起。
    `find_style_examples` 那个工具**没有动**：那是 AI 自己要用时调的，T7 的表里专门留着它。
  */
  // ~~「【光标前后的原文 —— …】」~~：作者 09-30 把面板上这一块改叫「选区邻近」，送出去用同一个叫法（抬头后半句照旧是给模型的用法）。
  passage: "【选区邻近 —— 光标 / 选区所在那一段和前后几段的原文，按段给，接着往下写时要接得上】",
  beats: "【这一章的节拍进度 —— 写没写、写了多少】",
  // 名单在这里，各人的描述在【设定与关系】那一段（按此刻那一版发）——分开是为了不架空作者的取舍，理由写在 `writingBrief.ts` 的
  // `castSection` 上。~~「；称谓照这里的写法，别自己改口」~~：称谓 10-06 删了。
  cast: "【此刻在场的人 —— 按此刻这一刻算】",
};

const notYetHeading =
  "【以下尚未在正文中发生 —— 可以埋伏笔、可以让读者隐约察觉，但不得写成已经发生的事，也不得让角色知道】";

const endedHeading =
  "【以下已经不再成立 —— 是先前的样子，供对照，不要当作现状】";

/**
 * The list, as the model reads it.
 *
 * Section order is list order, entry order is list order: the panel the author
 * confirms *is* the outline the model gets. Anything unticked, and anything
 * there is no field for yet, is simply absent.
 *
 * Pure in `list` alone — no `work` — so the panel can render exactly what it is
 * about to send after applying its overrides.
 *
 * Every line carries the id the tools eat, because the model has nothing else to
 * go on: without it, `read_chapter` gets called by chapter *name* and comes back
 * `found:false`, and every `propose_*` write tool takes an id and nothing but an
 * id. The author sees the ids too — this is the same string the 「正在参考」 panel
 * shows, and that identity is the whole point of the function being pure in
 * `list`.
 */
export function renderContextList(list: ContextList): string {
  return renderContextSend(list).text;
}

/**
 * 这一轮发出去的那份上下文清单（EXP-BATCH4 单 16 · I2，单子 order-fe-unticked-rules；合同 `contracts/context-ticks.json`）：
 *
 * - `text`：送出去的那段字（`forwardedProps.contextText`，就是 `renderContextList` 那一份）；
 * - `includedRuleIds`：「写作守则」那一段勾着的每一条的**守则 id**（`detail.ruleId`，不是条目 id `rule:…`），按清单先后；一条都没勾是 `[]`；
 * - `contextIncluded`：守则以外每一条的条目 id → 它带没带进开场。
 *
 * **三样是同一遍算出来的**，收不收一条只有一个判断（`sentEntry`：`included && available`）：后端照后两格定写入工具返回里附哪几条守则、正文模型那一份放
 * 哪几条、`read_context_list` 报的 `included`，和开场里真带了什么必须是同一份——两处各算一遍，作者勾掉一条之后一处跟上了、一处还是旧的，模型就又照着
 * 一条作者关掉的守则写。发的那一处（`VariantAWrite` → `CollabThread`）只调这一个函数，三样一起交下去。
 */
export type ContextSend = {
  text: string;
  includedRuleIds: string[];
  contextIncluded: Record<string, boolean>;
};

/** 这一条进不进开场：勾着、而且发得出去（同 `entrySignatures`、`sendableCount` 的口径）。 */
const sentEntry = (entry: ContextEntry): boolean => entry.included && entry.available;

export function renderContextSend(list: ContextList): ContextSend {
  const includedRuleIds: string[] = [];
  const contextIncluded: Record<string, boolean> = {};
  for (const section of list.sections) {
    for (const entry of section.entries) {
      if (section.id === "rule") {
        if (sentEntry(entry) && entry.detail.kind === "rule") includedRuleIds.push(entry.detail.ruleId);
        continue;
      }
      contextIncluded[entry.id] = sentEntry(entry);
    }
  }
  const blocks = list.sections.flatMap((section) => {
    // ~~`if (section.id === "recap") return [];`~~：前情提要那一格撤了（2026-09-23），这份文字里本来就没有它。
    const entries = section.entries.filter(sentEntry);
    if (entries.length === 0) return [];
    if (section.id !== "setting") {
      return [
        `${sendHeading[section.id]}\n${joinBlocks(
          entries.map((entry) => renderEntry(entry, list.focus)),
        )}`,
      ];
    }
    return settingGroups(entries).map(
      ([heading, group]) =>
        `${heading}\n${joinBlocks(
          group.map((entry) => renderEntry(entry, list.focus)),
        )}`,
    );
  });
  return { text: blocks.join("\n\n"), includedRuleIds, contextIncluded };
}

/**
 * 每一条**真的会发出去**的条目，id → 它在送出文本里的那一块。
 *
 * 给「这一轮和上一轮比，变了哪几条」用（B9-2）：比的是**送出去的内容本身**，所以和
 * `renderContextList` 走同一个 `renderEntry`——别处再写一个「差不多的」比法，两处就会
 * 各自漂，而漂出来的结果是屏幕上少说或多说一条「变了」。
 *
 * 只收 `included && available` 的：发不出去的那些不在「带上了什么」里，也就无所谓变没变
 * （同 `sendableCount` 的口径）。
 */
export function entrySignatures(list: ContextList): Record<string, string> {
  const signatures: Record<string, string> = {};
  for (const section of list.sections) {
    for (const entry of section.entries) {
      if (!entry.included || !entry.available) continue;
      signatures[entry.id] = renderEntry(entry, list.focus);
    }
  }
  return signatures;
}

/** Cards are grouped by whether they hold now; empty groups print no heading. */
function settingGroups(
  entries: ContextEntry[],
): [string, ContextEntry[]][] {
  const standingOf = (entry: ContextEntry) =>
    entry.detail.kind === "card" ? entry.detail.standing : "active";
  const groups: [string, ContextEntry[]][] = [
    [sendHeading.setting, entries.filter((entry) => standingOf(entry) === "active")],
    [notYetHeading, entries.filter((entry) => standingOf(entry) === "not-yet")],
    [endedHeading, entries.filter((entry) => standingOf(entry) === "ended")],
  ];
  return groups.filter(([, group]) => group.length > 0);
}

/**
 * One blank line between blocks whenever either of them runs to more than one
 * line, and none between two one-liners — so a run of short cards stays a list
 * while a chapter or a multi-version card gets air around it.
 */
function joinBlocks(blocks: string[]): string {
  return blocks.reduce((text, block, index) => {
    if (index === 0) return block;
    const gap =
      block.includes("\n") || blocks[index - 1].includes("\n") ? "\n\n" : "\n";
    return `${text}${gap}${block}`;
  }, "");
}

/**
 * The two ids the focus is made of, said once, above the selection block.
 *
 * The selection is the one entry with no id of its own, and it is also the one
 * the model needs most: 「在选区后面接着写」 has to become a chapter id and a beat
 * id before any tool can act on it. Labelled rather than a bare `c3 · b5` pair
 * because real ids are ULIDs (`ids.ts`) — an unlabelled pair does not say which
 * half is the chapter and which the beat.
 */
function focusIds(focus: NarrativePoint): string {
  return focus.beatId === null
    ? `章 ${focus.chapterId}`
    : `章 ${focus.chapterId} · 节拍 ${focus.beatId}`;
}

/*
 * 屏幕上那一份：**把 id 摘掉，只留人话**。
 *
 * 作者 2026-09-20：「章 01M2X3G442MP7KRWJ0AWZA4871 第1章 少女只想过平静生活 为什么现在
 * 显示的章中有乱码，这是id么，可以在上下文界面中隐藏这个。」
 *
 * **id 不能不发**：送出去的每一块第一行都以「工具能吃的那个 id」开头（见下面
 * `renderEntry` 抬头那一段），AI 调工具一律认 id 不认名字，拿章名去调会在重名时改错章。
 * 所以这一层只动**画**：`renderContextList` 一个字没改，送出去的仍旧带着 id。
 *
 * ## 为什么只能按 id 的字形剥，不能按结构剥
 *
 * 显示点拿到的是**存下来的那一串字**（`round.contextText`，一轮一份），不是那份清单
 * ——没有 `ContextList` 可以重画一遍。而那串字里块与块之间的分隔不是均匀的：
 * `joinBlocks` 对单行条目用一个 `\n`、多行的才用两个，所以「每一块的第一行」在一串扁平
 * 的字里认不准。
 *
 * **代价照实记**：这一刀认的是 ULID 的字形（`ids.ts` 那套 Crockford base32，26 位），外加写作守则的 32 位十六进制（见 `HEX_ID`）。
 * 包里的 id 不是 ULID 的（今天只有仓库里那份开发夹具，`c1` / `m1` 那种）剥不掉，屏幕上
 * 照旧看得见。作者手上那本书里的 id 是真 ULID。
 */
const ULID = "[0-9A-HJKMNP-TV-Z]{26}";
/**
 * 写作守则的 id 不是 ULID：`backend/writing_rules.py` 用的是 `uuid4().hex`（32 位十六进制）。~~只认 ULID~~ 那时守则那一行带着一串乱码上屏（作者
 * 10-27「写作守则不要显示 id 乱码」，单子 order-be-paragraph-markers）。
 */
const HEX_ID = "[0-9a-f]{32}";
/** 每一块第一行开头的「`<id> · `」。 */
const LEADING_ID = new RegExp(`^(?:${ULID}|${HEX_ID}) · `);
/** 「当前选区」那一块头上单独一行的「章 …（· 节拍 …）」。整行摘掉。 */
const FOCUS_IDS_LINE = new RegExp(`^章 ${ULID}(?: · 节拍 ${ULID})?$`);

/**
 * 给作者看的那一份：摘掉 id，也摘掉每段行首的段号标记（`[N] `，给 AI 认位置的，不是正文）。旧记录里没有标记，照旧。
 */
export function withoutIds(text: string): string {
  return text
    .split("\n")
    .filter((line) => !FOCUS_IDS_LINE.test(line))
    .map((line) => withoutMarker(line.replace(LEADING_ID, "")))
    .join("\n");
}

/**
 * 交给模型的正文每段行首的段号标记（作者 10-27「现在文章标注的段落数和实际上高亮的对不上」；单子 order-be-paragraph-markers）：`[N] `，方括号、阿拉伯
 * 数字、一个空格。~~【N】~~ 不用：书里论坛帖那种写法满是【】。后端 `agent_tools.mark_paragraph` / `numbered_text` 同一个写法（read_chapter、
 * read_context_list、交给正文模型的前后文都用它），对拍 `contracts/context-list-golden.json` 的 `markerCases`。
 */
export function markParagraph(number: number, text: string): string {
  return `[${number}] ${text}`;
}

/**
 * 一截正文（一整章，或一章的结尾几段）每一段行首标上段号：`first` 是这一截第一段在那一章里的段号。分段同 `manuscriptParagraphRanges`（一个换行
 * 一段，空行不算一段）；段与段之间的换行、空行原样留着。
 */
export function numberedText(text: string, first: number): string {
  let out = "";
  let at = 0;
  manuscriptParagraphRanges(text).forEach((range, index) => {
    out += text.slice(at, range.from) + markParagraph(first + index, text.slice(range.from, range.to));
    at = range.to;
  });
  return out + text.slice(at);
}

const PARAGRAPH_MARKER = /^\[\d+\] /;

/** 一行开头的段号标记（`[N] `）摘掉：给作者看的那几处（材料、「过程」里读章那一步）一律不出它。 */
export function withoutMarker(line: string): string {
  return line.replace(PARAGRAPH_MARKER, "");
}

/**
 * One entry, as the model reads it.
 *
 * The first line of every block starts with the id the tools eat, then ` · `,
 * then the sentence that was already there. That id is **`detail.*Id`, never
 * `entry.id`**: `entry.id` is the list's own compound key (`text:c1`, `card:k3`)
 * and no tool accepts it — printing it would look right and read right and fail
 * on every call.
 *
 * `focus` is passed in rather than defaulted, deliberately: the beat id lives on
 * `ContextList.focus`, and a default would let a caller that forgot to wire it
 * through print a list with the beat id silently missing.
 */
function renderEntry(entry: ContextEntry, focus: NarrativePoint): string {
  const lines: string[] = [];
  const detail = entry.detail;

  switch (detail.kind) {
    case "rule":
      if (detail.scope === undefined) {
        // 全部的那几条：和加「适用范围」之前一字不差（`backend/skills.py` 的守则正文同一行，`test_skills.py` 从这里认它）。
        lines.push(`${detail.ruleId} · ${detail.text}`);
      } else if (detail.brief) {
        // 这一页对不上：只列一行开头，写到那一类内容时工具返回里附全文（后端 `rule_scopes.rule_line`）。
        lines.push(`${detail.ruleId} · （只对${scopeLabel(detail.scope)}，写到这一类内容时会附上全文）${ruleHead(detail.text)}`);
      } else {
        lines.push(`${detail.ruleId} · （只对${scopeLabel(detail.scope)}）${detail.text}`);
      }
      break;
    case "selection":
      lines.push(focusIds(focus));
      lines.push(detail.where);
      if (detail.text.trim()) lines.push(`选区：${detail.text}`);
      break;
    case "plan":
      // 字段值（C2 B 步）跟在名字后面一对【】里，同卡的那一行：「n5 · 1.2 北衙抄档旧事【方向：↘ 下行；作用：铺垫】」。
      lines.push(`${detail.nodeId} · ${entry.sendTitle}${detail.fields !== undefined ? `【${detail.fields}】` : ""}`);
      if (detail.body.trim()) lines.push(detail.body);
      break;
    case "chapter": {
      // The beat id comes from `focus`, not from `detail`: `EntryDetail` is the
      // shape the golden contract captures whole, and a new field there moves
      // every case. (`firstParagraph` paid that price on purpose, 10-27: the
      // paragraph number has to travel with the piece and match the backend.)
      const mark = detail.current
        ? detail.beatTitle
          ? focus.beatId
            ? `（当前章，选区在 ${focus.beatId}「${detail.beatTitle}」）`
            : `（当前章，选区在「${detail.beatTitle}」）`
          : "（当前章）"
        : "";
      lines.push(`${detail.chapterId} · ${entry.sendTitle}${mark}`);
      // 每一段行首标上它在那一章里的段号（`[N] `）：AI 照它说「第几段」，不自己数（作者 10-27，真书上数错过 8–11 段）。
      if (detail.text.trim()) lines.push(numberedText(detail.text, detail.firstParagraph));
      break;
    }
    case "brief":
      lines.push(entry.sendTitle);
      if (detail.text.trim()) lines.push(detail.text);
      break;
    case "card": {
      const labelled = detail.versions.some((version) => version.order !== "");
      // 字段值（C2）跟在名字 / 时刻后面一对【】里，一行看得清：「k1 · 沈砚【阵营：正派；境界：金丹】 —— 描述」。没字段就没有这一对。
      const fieldsOf = (version: CardVersion | undefined) =>
        version?.fields !== undefined ? `【${version.fields}】` : "";
      if (!labelled) {
        lines.push(
          `${detail.cardId} · ${entry.sendTitle}${fieldsOf(detail.versions[0])} —— ${detail.versions[0]?.text ?? ""}`,
        );
        break;
      }
      lines.push(`${detail.cardId} · ${entry.sendTitle}`);
      detail.versions.forEach((version) =>
        lines.push(`  ${version.order}（${version.name}）${fieldsOf(version)}—— ${version.text}`),
      );
      break;
    }
    case "material":
      lines.push(`${detail.materialId} · ${entry.sendTitle} —— ${detail.body}`);
      break;
    case "outline":
      // 带 id：作者的原话是「清单原文带上 id，另外所有工具调用的时候，指定的内容
      // 能是 id 就是 id」。纲目现在是一个卷 / 一个章身上的字段，指得着，就报 id。
      lines.push(
        `${detail.scope === "volume" ? detail.volumeId : detail.chapterId} · ` +
          `${entry.sendTitle} —— ${detail.body}`,
      );
      break;
    case "beat":
      // 一拍要章、拍两个 id 才指得准，写法同「当前选区」头上那一行（`focusIds`）——带标签，ULID 分不出哪半是章。
      lines.push(focusIds({ chapterId: detail.chapterId, beatId: detail.beatId }));
      lines.push(entry.sendTitle);
      if (detail.text.trim()) lines.push(detail.text);
      break;
    case "line":
      lines.push(`${detail.lineId} · ${entry.sendTitle}`);
      // 一个节点一行、各带它自己的 id：模型要开哪个节点，手里就有它的 id。
      detail.nodes.forEach((node) => lines.push(`${node.id} · ${node.label}`));
      break;
    case "time":
      lines.push(`${detail.timeNodeId} · ${entry.sendTitle}`);
      if (detail.body.trim()) lines.push(detail.body);
      break;
    case "note":
      lines.push(`${detail.noteId} · ${entry.sendTitle}`);
      if (detail.body.trim()) lines.push(detail.body);
      break;
  }

  if (entry.note.trim()) lines.push(`  作者说明：${entry.note}`);
  return lines.join("\n");
}

/**
 * 这一轮「当前选区」那一段送出去的是哪一段字。
 *
 * 底栏输入框上方那条引用（作者 2026-09-12）印的就是它：**从清单里原样读回来**，不另算一份。
 * 清单那一格的字由 `manuscript.ts` 的 `quotedText` 填（**只有真的选中一段才有字**；光标
 * 折叠时是空串，2026-09-20 作者定的），
 * `renderEntry` 把同一格印成 `选区：…` 送出去——所以屏幕上那一条和请求体里那一段是同一个值。
 * 读不到（清单里没有这一格）就是空串，引用条不挂。
 */
export function selectionQuote(list: ContextList): string {
  for (const section of list.sections) {
    for (const entry of section.entries) {
      if (entry.detail.kind === "selection") return entry.detail.text;
    }
  }
  return "";
}
