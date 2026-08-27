import { pointRank, standingAt, timeNodesInFolder, timeOrder } from "./model";
import type { Tensed, Work } from "./types";

/**
 * The strip of moments across the top of a tensed card.
 *
 * It does three jobs at once, which is why it earns the space: it moves
 * through story time, it *is* the card's version history — solid where this
 * card says something of its own, hollow where it carries the earlier version
 * forward — and it shades the stretch where the card is not on stage at all.
 *
 * The timeline is a folder tree and a work may hold hundreds of moments, so
 * folders can be folded. A folded folder becomes one tick standing in for
 * everything inside it. The open ones are drawn above the axis as labelled
 * range bars, which is what makes the nesting legible: a bar spans exactly the
 * ticks it owns.
 */
export type RailTick = {
  /** null is 初始, which sits before the tree rather than inside it. */
  id: string | null;
  title: string;
  /** This card says something of its own here. */
  updated: boolean;
  now: boolean;
  viewing: boolean;
  /** The card is on stage at this moment. */
  onStage: boolean;
  /** A folded folder standing in for the moments inside it. */
  folded: false | { id: string; points: number };
};

/** An open folder, drawn as a bar over the ticks it spans. */
export type RailBand = {
  id: string;
  title: string;
  depth: number;
  /** Indices into `ticks`. */
  from: number;
  to: number;
};

export type Rail = { ticks: RailTick[]; bands: RailBand[] };

export function versionRail(
  work: Work,
  card: Tensed,
  viewingId: string | null,
  nowId: string | null,
  folded: ReadonlySet<string>,
): Rail {
  const ticks: RailTick[] = [];
  const bands: RailBand[] = [];
  const from = pointRank(work, card.existsFrom);
  const until = card.existsUntil
    ? pointRank(work, card.existsUntil)
    : Number.POSITIVE_INFINITY;
  const onStage = (id: string | null) => {
    const at = pointRank(work, id);
    return at >= from && at <= until;
  };

  ticks.push({
    id: null,
    title: "初始",
    updated: card.description.trim() !== "",
    now: nowId === null,
    viewing: viewingId === null,
    onStage: onStage(null),
    folded: false,
  });

  const open: { id: string; title: string; depth: number; from: number }[] = [];
  let skipDeeperThan: number | null = null;

  const close = (downTo: number) => {
    while (open.length > 0 && open[open.length - 1].depth >= downTo) {
      const band = open.pop()!;
      if (ticks.length - 1 >= band.from) {
        bands.push({ ...band, to: ticks.length - 1 });
      }
    }
  };

  timeOrder(work).flat.forEach(({ node, depth }) => {
    if (skipDeeperThan !== null) {
      if (depth > skipDeeperThan) return;
      skipDeeperThan = null;
    }
    close(depth);

    if (node.kind === "point") {
      ticks.push({
        id: node.id,
        title: node.title,
        updated: node.id in card.snapshots,
        now: node.id === nowId,
        viewing: node.id === viewingId,
        onStage: onStage(node.id),
        folded: false,
      });
      return;
    }

    const inside = timeNodesInFolder(work, node.id).filter(
      (item) => item.kind === "point",
    );
    // An empty folder holds no moment, so there is nothing to stand for.
    if (inside.length === 0) return;

    if (folded.has(node.id)) {
      ticks.push({
        id: inside[0].id,
        title: node.title,
        updated: inside.some((item) => item.id in card.snapshots),
        now: inside.some((item) => item.id === nowId),
        viewing: inside.some((item) => item.id === viewingId),
        onStage: inside.some((item) => onStage(item.id)),
        folded: { id: node.id, points: inside.length },
      });
      skipDeeperThan = depth;
      return;
    }

    open.push({ id: node.id, title: node.title, depth, from: ticks.length });
  });

  close(0);

  return {
    ticks,
    bands: bands.sort((a, b) => a.depth - b.depth || a.from - b.from),
  };
}

/**
 * Which folders start folded: everything except the ones the author is
 * standing inside. A work with three hundred moments should not open with
 * three hundred ticks.
 */
export function defaultFolded(
  work: Work,
  viewingId: string | null,
): Set<string> {
  const above = new Set<string>();
  let at = viewingId
    ? (work.timeNodes.find((node) => node.id === viewingId)?.parentId ?? null)
    : null;
  while (at) {
    above.add(at);
    at = work.timeNodes.find((node) => node.id === at)?.parentId ?? null;
  }
  return new Set(
    work.timeNodes
      .filter((node) => node.kind === "folder" && !above.has(node.id))
      .map((node) => node.id),
  );
}

/**
 * Every moment this card says something of its own *and can be read at*, in
 * story order, with 初始 first when it has words there.
 *
 * A version written outside the card's existence range is skipped: stepping is
 * how the author walks the version history, and landing on a moment that then
 * shows an earlier version — or 初始 — is the axis contradicting itself. The
 * tick stays solid, because the version is still there; it is just not
 * somewhere 「上一个更新版本」 can send anyone right now.
 *
 * 初始 is never skipped. It is bound to no moment, so there is no range for it
 * to fall outside of.
 *
 * Independent of folding: stepping to the next update should not depend on
 * which stretches happen to be open.
 */
export function updatedMoments(work: Work, card: Tensed): (string | null)[] {
  const { points } = timeOrder(work);
  const moments: (string | null)[] = card.description.trim() !== "" ? [null] : [];
  points.forEach((point) => {
    if (point.id in card.snapshots && standingAt(work, card, point.id) === "active") {
      moments.push(point.id);
    }
  });
  return moments;
}

/**
 * The next moment with an update in the given direction, or undefined when
 * there is none — which is what dims the button rather than making it a no-op
 * the author has to discover by clicking.
 */
export function stepUpdate(
  work: Work,
  card: Tensed,
  viewingId: string | null,
  direction: -1 | 1,
): string | null | undefined {
  const moments = updatedMoments(work, card);
  const here = pointRank(work, viewingId);
  const ranked = moments.map((id) => ({ id, at: pointRank(work, id) }));
  return direction === 1
    ? ranked.find((moment) => moment.at > here)?.id
    : [...ranked].reverse().find((moment) => moment.at < here)?.id;
}
