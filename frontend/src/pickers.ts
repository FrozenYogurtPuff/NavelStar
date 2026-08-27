import {
  nodeById,
  nodeNumber,
  standingAt,
  timeNodesInFolder,
  timeOrder,
  timePointUsage,
  timeTitle,
  type PlanNodeChoice,
} from "./model";
import { stepUpdate } from "./versionRail";
import type { NarrativePoint, Tensed, Work } from "./types";

/**
 * Rows for the two structure pickers. Both trees are flattened to an array
 * with a depth, the same way the timeline page renders — filtering is then a
 * filter and folding is a slice, neither of which a recursive component gives
 * for free.
 */
export type PickerRow = {
  id: string;
  label: string;
  depth: number;
  /** Groups are shown but cannot be chosen; they are not what the field holds. */
  selectable: boolean;
  /** Trailing detail: granularity for chapters, reference counts for moments. */
  hint: string;
  expandable: boolean;
  /**
   * Multi-select decoration, same vocabulary as `RailTick` on a card's version
   * rail: solid where the card says something of its own, hollow where it
   * carries the earlier version forward. Left undefined by the pickers that
   * are not about one card's versions, and then nothing is drawn.
   */
  updated?: boolean;
  /** Current story time falls here — or, on a group row, somewhere inside it. */
  now?: boolean;
  /**
   * Why this one row cannot be taken, when it cannot — the row-by-row form of
   * `TreePicker`'s `unavailable`, drawn the same way.
   *
   * The prop form gives one reason to a whole set of rows, which is right when
   * the reason is the caller's («已添加»). This form is for when the reason is
   * the row's own and differs between them: on a card's moments, one row is
   * blocked because the card has not appeared yet and the next because it has
   * already ended. Neither form is written into the picker itself.
   */
  unavailable?: string;
  /**
   * Where this row sits in the source tree. Only the picker that can create a
   * row fills it in — without it the gaps between rows have no target, and
   * insert mode is not offered at all.
   */
  place?: { parentId: string | null; position: number };
};

/**
 * A slot between two rows, resolved to the tree.
 *
 * The gaps on an indented list are not a total description of the tree: where
 * the list steps back out — the last moment of a stretch, then the next
 * stretch's header — one gap stands for two or three real slots. This picks
 * the innermost of them: 「right after that row, alongside it」.
 *
 * Choosing the innermost costs nothing in story order: the timeline is walked
 * in pre-order, so «last inside this folder» and «first outside it» are the
 * same rank. What differs is which folder the new moment belongs to, and that
 * is a drag away on the timeline page.
 */
export type InsertTarget = { parentId: string | null; position: number };

/** `chapterId` or `chapterId:beatId`, matching narrativeIndex's key shape. */
export function pointFromRowId(id: string): NarrativePoint {
  const [chapterId, beatId] = id.split(":");
  return { chapterId, beatId: beatId ?? null };
}

export function rowIdFromPoint(point: NarrativePoint): string {
  return point.beatId ? `${point.chapterId}:${point.beatId}` : point.chapterId;
}

/**
 * 卷 → 章 → 节拍, in the same order as buildNarrativeOrder so the picker and
 * every position comparison agree. A volume is not a narrative position, so it
 * groups but cannot be picked.
 */
export function chapterPickerRows(work: Work): PickerRow[] {
  const rows: PickerRow[] = [];

  const pushChapter = (chapterId: string, depth: number) => {
    const chapter = work.chapters.find((item) => item.id === chapterId);
    if (!chapter) return;
    const beats = [...chapter.beats].sort((a, b) => a.position - b.position);
    rows.push({
      id: chapter.id,
      label: chapter.title,
      depth,
      selectable: true,
      hint: "整章",
      expandable: beats.length > 0,
    });
    beats.forEach((beat) =>
      rows.push({
        id: `${chapter.id}:${beat.id}`,
        label: beat.title,
        depth: depth + 1,
        selectable: true,
        hint: `${beat.range === null ? 0 : Math.max(0, beat.range.end - beat.range.start)} 字`,
        expandable: false,
      }),
    );
  };

  work.volumes.forEach((volume) => {
    const chapters = work.chapters.filter(
      (chapter) => chapter.volumeId === volume.id,
    );
    rows.push({
      id: volume.id,
      label: volume.title,
      depth: 0,
      selectable: false,
      hint: `${chapters.length} 章`,
      expandable: chapters.length > 0,
    });
    chapters.forEach((chapter) => pushChapter(chapter.id, 1));
  });

  // Chapters outside any known volume stay reachable rather than vanish.
  const known = new Set(work.volumes.map((volume) => volume.id));
  work.chapters
    .filter((chapter) => chapter.volumeId === null || !known.has(chapter.volumeId))
    .forEach((chapter) => pushChapter(chapter.id, 0));

  return rows;
}

/**
 * The timeline's folder tree. A folder is a stretch of time, not a moment, so
 * it groups but cannot be picked — the same invariant the rest of the app
 * holds. 初始 is not in the tree; the picker offers it separately.
 */
export function timePickerRows(work: Work): PickerRow[] {
  const order = timeOrder(work);
  return order.flat.map(({ node, depth }) => {
    if (node.kind === "folder") {
      const range = order.subtree.get(node.id);
      const held =
        range === undefined
          ? 0
          : order.flat
              .slice(range[0] + 1, range[1] + 1)
              .filter((row) => row.node.kind === "point").length;
      return {
        id: node.id,
        label: node.title,
        depth,
        selectable: false,
        hint: `${held} 时刻`,
        expandable: held > 0,
        place: { parentId: node.parentId, position: node.position },
      };
    }
    const usage = timePointUsage(work, node.id);
    return {
      id: node.id,
      label: node.title,
      depth,
      selectable: true,
      hint: `${usage.nodes + usage.textRefs}节点 · ${usage.snapshots}快照`,
      expandable: false,
      place: { parentId: node.parentId, position: node.position },
    };
  });
}

/**
 * Concepts, grouped by type. Flat one level deep — a concept has no children,
 * so the "tree" here is only the grouping, which still earns the shared picker:
 * search, ancestor retention and folding all come for free.
 */
export function conceptPickerRows(work: Work, exclude: string[] = []): PickerRow[] {
  const rows: PickerRow[] = [];
  const byType = new Map<string, typeof work.concepts>();
  work.concepts
    .filter((concept) => !exclude.includes(concept.id))
    .forEach((concept) => {
      const held = byType.get(concept.type) ?? [];
      held.push(concept);
      byType.set(concept.type, held);
    });

  byType.forEach((concepts, type) => {
    rows.push({
      id: `type:${type}`,
      label: type,
      depth: 0,
      selectable: false,
      hint: `${concepts.length}`,
      expandable: true,
    });
    concepts.forEach((concept) => {
      rows.push({
        id: concept.id,
        label: concept.title,
        depth: 1,
        selectable: true,
        hint: relationCountHint(work, concept.id),
        expandable: false,
      });
    });
  });
  return rows;
}

/**
 * The candidate plan nodes, grouped by the line each sits on.
 *
 * This picker only ever opens to settle an ambiguity, so it lists the
 * candidates and nothing else: the whole tree would bury the two rows that are
 * actually in question. The line is what tells them apart at a glance — the
 * ambiguity is usually 主线 against a side line — and the moment each one puts
 * the passage at is the hint, because that disagreement is the reason there is
 * a question to answer.
 *
 * A node's number carries its path, so the candidates need no ancestor rows to
 * be locatable.
 */
export function planNodePickerRows(
  work: Work,
  choices: readonly PlanNodeChoice[],
): PickerRow[] {
  const rows: PickerRow[] = [];

  work.lines.forEach((line) => {
    const held = choices.filter(
      (choice) => nodeById(work, choice.nodeId)?.lineId === line.id,
    );
    if (held.length === 0) return;
    rows.push({
      id: `line:${line.id}`,
      label: line.title,
      depth: 0,
      selectable: false,
      hint: `${held.length}`,
      expandable: true,
    });
    held.forEach((choice) => {
      const node = nodeById(work, choice.nodeId)!;
      const number = nodeNumber(work, node.id);
      rows.push({
        id: node.id,
        label: number ? `${number} ${node.title}` : node.title,
        depth: 1,
        selectable: true,
        hint: timeTitle(work, choice.timePointId),
        expandable: false,
      });
    });
  });

  return rows;
}

function relationCountHint(work: Work, conceptId: string): string {
  const count = work.relations.filter(
    (relation) => relation.aId === conceptId || relation.bId === conceptId,
  ).length;
  return count > 0 ? `${count}条关系` : "";
}

/**
 * The same tree as `timePickerRows`, told which moments this one card says
 * something of its own at and where the story is standing.
 *
 * Solid/hollow means exactly what it means on the world page's version rail —
 * one visual language for «this card has its own version here», learned once.
 *
 * Moments outside the card's existence range are offered but blocked, with the
 * reason on the row. Taking one would put a version into the sent context that
 * the card itself cannot read at that moment; hiding them instead would leave
 * the author looking for a moment they know is on the timeline. The dimming is
 * the same one 「已添加」 uses — 「这一项存在，但此刻不能选」 is one idea, not one
 * per caller — and widening the range un-blocks them with nothing to undo.
 */
export function momentPickerRows(
  work: Work,
  card: Tensed,
  nowId: string | null,
): PickerRow[] {
  return timePickerRows(work).map((row) => {
    if (!row.selectable) {
      // A folder cannot be picked, so it gets no bullet — but it still has to
      // say 此刻 is inside, or folding one hides the author's own position.
      const inside = timeNodesInFolder(work, row.id);
      return { ...row, now: inside.some((node) => node.id === nowId) };
    }
    const standing = standingAt(work, card, row.id);
    return {
      ...row,
      updated: row.id in card.snapshots,
      now: row.id === nowId,
      unavailable:
        standing === "not-yet"
          ? "这一刻卡未登场"
          : standing === "ended"
            ? "这一刻卡已退场"
            : undefined,
    };
  });
}

export type MomentDefault = {
  /** Which versions to start on, in story order. `null` is 初始. */
  selected: (string | null)[];
  /**
   * This card changes at 此刻 and there is an earlier version to contrast it
   * with — the reason two moments were chosen rather than one.
   */
  changingNow: boolean;
};

/**
 * Which versions of a card to take when the author has not said.
 *
 * Normally the one in force right now, and nothing else — a card with one
 * version is sent without a time point name at all.
 *
 * But a card that has its own version *exactly* at 此刻 is a card that is
 * changing in the passage being written, and the pair before/at is what makes
 * that legible. Choosing both is a default rather than a rule: 重置默认 comes
 * back to it, and the author can drop either half.
 */
export function defaultMoments(
  work: Work,
  card: Tensed,
  nowId: string | null,
): MomentDefault {
  // A version the card cannot read here is not a version it turns on here, so
  // 此刻正在改变 must not fire for one. `stepUpdate` already skips them going
  // backwards, which leaves only 此刻 itself to check.
  const ownVersionNow =
    nowId === null
      ? card.description.trim() !== ""
      : nowId in card.snapshots && standingAt(work, card, nowId) === "active";
  const previous = stepUpdate(work, card, nowId, -1);
  // Nothing earlier to contrast with: the card is not turning here, it is
  // simply starting. One version, and no 转变 wording downstream.
  if (!ownVersionNow || previous === undefined) {
    return { selected: [nowId], changingNow: false };
  }
  return { selected: [previous, nowId], changingNow: true };
}
