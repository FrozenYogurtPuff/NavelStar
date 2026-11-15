import { chapterTextCount } from "./contextList";
import { beatCharacterCount } from "./manuscript";
import {
  beatsInTextOrder,
  cardChangesAt,
  chapterPlanNodes,
  chapterRefHow,
  chapterTextRefs,
  planNodeNumberLabel,
  timeTitle,
  type CardChange,
} from "./model";
import type { PlanNode, Relation, Work } from "./types";

/**
 * 本章总览：一章的「胜利结算」，只读的一页（作者 11-14：「这个章节除了字数等统计信息外，也有改动或实现了哪些共有内容相当于胜利结算（如设定卡版本、
 * 故事计划线对应等），最好不要有额外可以编辑的内容，这个只是一个信息页」；看了原型「章节预览可以」。单子 order-chapter-overview）。
 *
 * **不加数据**：每一样都从现有的东西现算，而且尽量调别处已经在用的那一个函数，不写第二份——
 * - 字数：`chapterTextCount`（章树那一行、抬头、协作格的清单同一把尺）；节拍字数：`beatCharacterCount`（章树节拍那一行同一个函数），次序 `beatsInTextOrder`
 *   （章树同一个次序）。
 * - 故事线节点：`chapterPlanNodes`（章节抬头那一枚同一个反查，C 段），「怎么对应的」`chapterRefHow`。
 * - 设定卡：`cardChangesAt`（时间轴页时间点详情那三组同一份，底下就是 `cardsAppearingAt` / `cardsChangingAt` / `cardsEndingAt`）。
 * - 本章提到的设定：**没有现成的出场计数**可用（协作格清单的 `relevanceScores` 只认标题、数到 3 就停、还按位置加权；整理层的名字索引要索引模型跑过、
 *   在后端），所以在这里数：`cardMentions`。
 *
 * `text` 是屏幕上这一章此刻那一份正文（草稿优先，同抬头的字数）。
 */
export type ChapterOverview = {
  words: number;
  beats: OverviewBeat[];
  /** 这一章的时间点；没设是 `null`。`others`：另外还有几章用的是同一个时间点（卡的变化挂在时间点上，不全是这一章的）。 */
  time: { id: string; title: string; others: number } | null;
  nodes: OverviewNode[];
  /** 「设定卡 · 在这一刻」那一段；没设时间点是 `null`（整段不出）。 */
  cards: OverviewCard[] | null;
  mentions: OverviewMention[];
};

export type OverviewBeat = { id: string; title: string; color: string; words: number };

export type OverviewNode = {
  node: PlanNode;
  /** 「北衙旧案 · 2」（`planNodeNumberLabel`）。 */
  number: string;
  /** 「整章」「节拍「未拆的信」」「第 3–4 章」；同一个节点几处碰到这一章就用顿号接起来。 */
  how: string;
};

/** 每行后面那一枚。先后就是这一段里各行的先后。 */
export const OVERVIEW_CARD_TAGS = ["更新版本", "字段更新", "本章登场", "本章退场", "新关系", "关系更新", "关系结束"] as const;
export type OverviewCardTag = (typeof OVERVIEW_CARD_TAGS)[number];

export type OverviewCard = {
  change: CardChange;
  tag: OverviewCardTag;
  /** 设定卡的分类（空串 = 未分类，不挂小标签）；关系卡这一格不用。 */
  category: string;
  /** 关系卡：那一条关系本身（行上画「沈砚 —怀疑→ 程录事」）；设定卡是 `null`。 */
  relation: Relation | null;
};

export type OverviewMention = { id: string; title: string; count: number };

export const OVERVIEW_EMPTY = {
  nodes: "还没有故事线节点对应到这一章。",
  cards: "这一刻没有设定卡变化。",
  mentions: "正文里还没有提到设定卡。",
  beats: "这一章还没有节拍。",
} as const;

export function chapterOverview(work: Work, chapterId: string, text: string): ChapterOverview | null {
  const chapter = work.chapters.find((one) => one.id === chapterId);
  if (chapter === undefined) return null;
  const timeId = chapter.timePointId ?? null;
  return {
    words: chapterTextCount(chapterId, text),
    beats: beatsInTextOrder(chapter.beats).map((beat) => ({
      id: beat.id,
      title: beat.title,
      color: beat.color,
      words: beatCharacterCount(text, beat.range),
    })),
    time:
      timeId === null
        ? null
        : {
            id: timeId,
            title: timeTitle(work, timeId),
            others: work.chapters.filter((one) => one.id !== chapterId && one.timePointId === timeId).length,
          },
    nodes: chapterPlanNodes(work, chapterId).map((node) => ({
      node,
      number: planNodeNumberLabel(work, node.id),
      how: [...new Set(chapterTextRefs(work, node, chapterId).map((ref) => chapterRefHow(work, ref, chapterId)))].join("、"),
    })),
    cards: timeId === null ? null : overviewCards(work, timeId),
    mentions: cardMentions(work, text),
  };
}

/** 「设定卡 · 在这一刻」那一段：时间轴页那三组（`cardChangesAt`）拼成一列，每行一枚说它是哪一种，按 `OVERVIEW_CARD_TAGS` 的先后排。 */
export function overviewCards(work: Work, timePointId: string): OverviewCard[] {
  const { appearing, changing, ending } = cardChangesAt(work, timePointId);
  const row = (change: CardChange, tag: OverviewCardTag): OverviewCard => ({
    change,
    tag,
    category: change.kind === "concept" ? (work.concepts.find((card) => card.id === change.id)?.type ?? "") : "",
    relation: change.kind === "relation" ? (work.relations.find((card) => card.id === change.id) ?? null) : null,
  });
  const rows = [
    ...changing.map((change) =>
      row(change, change.kind === "relation" ? "关系更新" : change.text === false ? "字段更新" : "更新版本"),
    ),
    ...appearing.map((change) => row(change, change.kind === "relation" ? "新关系" : "本章登场")),
    ...ending.map((change) => row(change, change.kind === "relation" ? "关系结束" : "本章退场")),
  ];
  return rows
    .map((one, index) => ({ one, index }))
    .sort((a, b) => OVERVIEW_CARD_TAGS.indexOf(a.one.tag) - OVERVIEW_CARD_TAGS.indexOf(b.one.tag) || a.index - b.index)
    .map(({ one }) => one);
}

/**
 * 正文里提到了哪几张设定卡、各几次：按卡名 + 别名逐字找（一个字的名字也算，空的不算）。同一张卡的几个叫法在同一处叠着（「青绫」和「青绫纸」）
 * 只算一次：从左往右扫，同一处取最长的那个叫法、跳过它再接着找。不同的卡各数各的（「北衙旧案」里的「北衙」照样算北衙一次）。只数设定卡（概念）：
 * 关系卡没有自己的名字。次数多的在前，一样多的按卡名排——同世界观设定卡那一列「按标题」那一档（`WorldSettingRail` 的 `localeCompare(…, "zh")`）。
 */
export function cardMentions(work: Work, text: string): OverviewMention[] {
  return work.concepts
    .map((card) => ({ card, count: countNames(text, [card.title, ...(card.aliases ?? [])]) }))
    .filter((one) => one.count > 0)
    .sort((a, b) => b.count - a.count || a.card.title.localeCompare(b.card.title, "zh"))
    .map(({ card, count }) => ({ id: card.id, title: card.title, count }));
}

function countNames(text: string, names: readonly string[]): number {
  const words = [...new Set(names.map((name) => name.trim()).filter((name) => name !== ""))].sort((a, b) => b.length - a.length);
  if (words.length === 0) return 0;
  let count = 0;
  let at = 0;
  while (at < text.length) {
    let next = -1;
    let length = 0;
    for (const word of words) {
      const found = text.indexOf(word, at);
      // 更靠前的赢；同一处取更长的（`words` 已按长短排好，先到的就是最长的）。
      if (found !== -1 && (next === -1 || found < next)) {
        next = found;
        length = word.length;
      }
    }
    if (next === -1) break;
    count += 1;
    at = next + length;
  }
  return count;
}
