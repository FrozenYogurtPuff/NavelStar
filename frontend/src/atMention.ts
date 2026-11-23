import { cardContext } from "./cardTemplates";
import { chapterLabel, chapterPlanNodeLabel, noteTitle, relationLabel, UNNAMED_CHAPTER } from "./model";
import { defaultMoments } from "./pickers";
import type { MentionKind } from "./mentionLinks";
import type { ContextAddition, ContextOverride, Work } from "./types";

/**
 * 输入框里打 @ 引用设定卡、章节、节点（作者 11-14 批，单子 order-collab-layout-abcf · F）。
 *
 * - **选中一项 = 在上下文清单里「手动加」了它**：同一个 `ContextAddition`、同一条 `session.addContextEntry`，进哪一条照卡片模板说（`cardContext`，浮窗开着它、
 *   「＋ 添加」挑它都是这一个）。设定卡另带默认的那几刻（`defaultMoments`，同「＋ 添加设定」那个框缺省勾的；此刻正在转变的照旧带那一句），不再弹框问。
 * - 一直留着直到作者移除，和手动加的一样（输入框上面那一排标签多一枚它的名字，带 ×）。
 * - ~~输入框里的「@…」那一截选完就收掉，不发给 AI。~~ 作者 11-21 改（单子 order-mention-link）：「@…」那一截**换成「@名字」留在原位**，画成带分类
 *   图标的链接（`DraftMention`，框底下那一层镜像画）；发出去那句话里原样是「@名字」，另带一张位置表（`RoundMention`，`forwardedProps.mentions`），
 *   后端在开场那一段告诉 AI 每一个是哪个 id。已发的气泡照位置表画链接，点了打开那一样。
 * - 已经在清单里的照样能选（作者 11-21「照样能选但是优先级要下移」）：选单每一类里没加过的排前面、加过的排后面；选了只在框里多一个链接，清单不重复加。
 *   ~~已经手动加过的挑不动、写「已添加」~~（11-14）。
 * - 框里把链接删掉：只有这个链接加进来的、还没动过的那一条跟着从清单拿掉（作者 11-21，`Composer` 的 `reconcileContext`）。
 */

/** 输入框里那句提示后面接的用法（作者看截图定）。 */
export const MENTION_HINT = "，输入 @ 引用设定或章节…";

/** 选单里的几类，按这个先后排（单子：设定卡、章节、故事计划节点、参考资料、笔记）。 */
export const MENTION_GROUPS = ["设定卡", "章节", "故事计划节点", "参考资料", "笔记"] as const;
export type MentionGroup = (typeof MENTION_GROUPS)[number];

export type MentionCandidate = {
  /** `kind:id`，选单里的键。 */
  key: string;
  /** 哪一类、哪一个（链接、发出去的那一项用它）。 */
  kind: MentionKind;
  id: string;
  group: MentionGroup;
  label: string;
  /** 进清单的那一条（`cardContext` 给的）；~~同一张卡已经在清单里手动加过就挑不动~~，作者 11-21：照样能选，只在框里多一个链接。 */
  addition: ContextAddition;
  seed?: ContextOverride;
};

/** 每一类最多列几个（选单不长成一面墙；再精确就接着打字）。 */
export const MENTION_PER_GROUP = 5;

/** @ 后面最多认几个字：再长就不是在点名了。 */
const MAX_QUERY = 24;

/**
 * 光标前面是不是正在打一个「@…」：从光标往回找 @（半角、全角都认），中间不能有空白、换行；@ 前面紧挨着的是字母或数字就不算（邮箱那种「a@b」）。
 * 交回 @ 的位置和 @ 后面那几个字；不是就 `null`。
 */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  for (let at = caret - 1; at >= 0 && caret - at <= MAX_QUERY + 1; at -= 1) {
    const char = text[at];
    if (/\s/.test(char)) return null;
    if (char === "@" || char === "＠") {
      if (at > 0 && /[A-Za-z0-9]/.test(text[at - 1])) return null;
      return { start: at, query: text.slice(at + 1, caret) };
    }
  }
  return null;
}

/*
  ~~`withoutMention`：选完把「@…」那一截从框里拿掉~~——作者 11-21 改成留着（`withMention`）。
*/

/**
 * 按名字搜（卡名和别名、章「第3章 青绫纸」、节点「主线 · 1 沈砚入巡夜司」、资料名、笔记第一行），不分大小写、包含就算；空着列每一类前几个。
 * 每一类按书里原来的先后，**已经在清单里的（`added`，条目 id）挪到这一类后面**（作者 11-21「照样能选但是优先级要下移」），再取前 `MENTION_PER_GROUP` 个——
 * 挤出去就挤出去。
 */
export function mentionCandidates(work: Work, nowId: string | null, query: string, added: ReadonlySet<string> = new Set()): MentionCandidate[] {
  const needle = query.trim().toLowerCase();
  const hit = (...names: readonly string[]) => needle === "" || names.some((name) => name.toLowerCase().includes(needle));
  const out: MentionCandidate[] = [];
  const push = (group: MentionGroup, kind: MentionKind, id: string, label: string, seed?: ContextOverride) => {
    const addition = cardContext(work, { kind, id });
    if (addition === null) return;
    out.push({ key: `${kind}:${id}`, kind, id, group, label, addition, ...(seed === undefined ? {} : { seed }) });
  };
  const momentsOf = (card: Parameters<typeof defaultMoments>[1]): ContextOverride => {
    const moments = defaultMoments(work, card, nowId);
    return { moments: moments.selected, ...(moments.changingNow ? { note: TURNING_NOTE } : {}) };
  };
  for (const card of work.concepts) {
    const label = card.title.trim() === "" ? "未命名设定" : card.title;
    if (hit(card.title, ...(card.aliases ?? []))) push("设定卡", "concept", card.id, label, momentsOf(card));
  }
  for (const relation of work.relations) {
    const label = relationLabel(work, relation);
    if (hit(label, ...(relation.aliases ?? []))) push("设定卡", "relation", relation.id, label, momentsOf(relation));
  }
  for (const chapter of work.chapters) {
    const label = chapterLabel(work, chapter.id);
    if (hit(label, chapter.title || UNNAMED_CHAPTER)) push("章节", "chapter", chapter.id, label);
  }
  for (const node of work.nodes) {
    const label = chapterPlanNodeLabel(work, node.id);
    if (hit(label)) push("故事计划节点", "planNode", node.id, label);
  }
  for (const material of [...work.materials].sort((a, b) => a.position - b.position)) {
    const label = material.title.trim() === "" ? "未命名资料" : material.title;
    if (hit(label)) push("参考资料", "material", material.id, label);
  }
  for (const note of work.notes ?? []) {
    const label = noteTitle(note.body);
    if (hit(label, note.body)) push("笔记", "note", note.id, label);
  }
  return MENTION_GROUPS.flatMap((group) => {
    const all = out.filter((one) => one.group === group);
    const fresh = all.filter((one) => !added.has(one.addition.id));
    const taken = all.filter((one) => added.has(one.addition.id));
    return [...fresh, ...taken].slice(0, MENTION_PER_GROUP);
  });
}

/** 此刻正在转变的卡加进来时那一句（同「＋ 添加设定」那一路的 `TURNING_NOTE`）。 */
export const TURNING_NOTE = "这一刻正在转变……";
