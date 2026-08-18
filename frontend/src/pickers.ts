import { timeOrder, timePointUsage } from "./model";
import type { NarrativePoint, Work } from "./types";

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
};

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
    const beats = [...chapter.beats].sort((a, b) => a.start - b.start);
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
        hint: `${Math.max(0, beat.end - beat.start)} 字`,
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
    };
  });
}
