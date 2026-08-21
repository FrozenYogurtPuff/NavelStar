import { timeNodesInFolder, timeOrder } from "./model";
import type { Tensed, Work } from "./types";

/**
 * The strip of moments along the top of a tensed card.
 *
 * It is two things at once, which is why it is worth having: a way to move
 * through story time, and the card's own version history — the moments where
 * this card says something of its own are drawn solid, the rest hollow. The
 * author sees at a glance that 沈砚 changed twice, and where.
 *
 * The timeline is a folder tree and a work may hold hundreds of moments, so
 * the rail shows only the folder the author is currently inside; its siblings
 * collapse to chips. Same idea as the chart's axes — a tree flattened to an
 * expansion frontier — with the frontier fixed by where you are rather than by
 * what you have opened.
 */
export type RailStop =
  | { kind: "initial"; hasVersion: boolean; viewing: boolean }
  | {
      kind: "point";
      id: string;
      title: string;
      hasVersion: boolean;
      now: boolean;
      viewing: boolean;
    }
  | {
      kind: "folder";
      id: string;
      title: string;
      /** Moments inside, at any depth. Zero means it is not drawn at all. */
      points: number;
      /** How many of those this card has its own version at. */
      versions: number;
      /** True when the author is inside it, so it reads as a heading. */
      open: boolean;
    };

/** Folder ids from a moment up to the root. */
function foldersAbove(work: Work, pointId: string | null): Set<string> {
  const above = new Set<string>();
  let at = pointId
    ? (work.timeNodes.find((node) => node.id === pointId)?.parentId ?? null)
    : null;
  while (at) {
    above.add(at);
    at = work.timeNodes.find((node) => node.id === at)?.parentId ?? null;
  }
  return above;
}

export function versionRail(
  work: Work,
  card: Tensed,
  viewingId: string | null,
  nowId: string | null,
  /**
   * Which stretch stands open. Normally the folder around the moment being
   * viewed — but 初始 sits above the tree rather than inside it, so viewing it
   * would collapse the whole rail and throw the author back to the opening
   * stretch. The caller keeps the last moment actually visited and passes it
   * here, so 初始 is a stop you can step onto and off again.
   */
  anchorId: string | null,
): RailStop[] {
  const open = foldersAbove(
    work,
    anchorId ?? viewingId ?? nowId ?? timeOrder(work).points[0]?.id ?? null,
  );
  const stops: RailStop[] = [
    {
      kind: "initial",
      hasVersion: card.description.trim() !== "",
      viewing: viewingId === null,
    },
  ];

  let skipDeeperThan: number | null = null;
  timeOrder(work).flat.forEach(({ node, depth }) => {
    if (skipDeeperThan !== null) {
      if (depth > skipDeeperThan) return;
      skipDeeperThan = null;
    }

    if (node.kind === "point") {
      stops.push({
        kind: "point",
        id: node.id,
        title: node.title,
        hasVersion: node.id in card.snapshots,
        now: node.id === nowId,
        viewing: node.id === viewingId,
      });
      return;
    }

    const inside = timeNodesInFolder(work, node.id).filter(
      (item) => item.kind === "point",
    );
    // An empty folder holds no moment, so there is nothing to stand for.
    if (inside.length === 0) return;

    stops.push({
      kind: "folder",
      id: node.id,
      title: node.title,
      points: inside.length,
      versions: inside.filter((item) => item.id in card.snapshots).length,
      open: open.has(node.id),
    });
    // An open folder lets its own moments through; a closed one stands in for
    // everything under it.
    if (!open.has(node.id)) skipDeeperThan = depth;
  });

  return stops;
}

/** The first moment inside a folder, for when a chip is clicked open. */
export function firstPointIn(work: Work, folderId: string): string | null {
  return (
    timeNodesInFolder(work, folderId).find((item) => item.kind === "point")
      ?.id ?? null
  );
}
