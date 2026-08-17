import type {
  Chapter,
  Concept,
  ContextItem,
  NarrativePoint,
  NarrativeSpan,
  PlanNode,
  Surface,
  Tensed,
  TextRef,
  TimePoint,
  TimeSegment,
  Work,
  WorldPane,
} from "./types";

export function chapterOf(work: Work, id: string): Chapter {
  return work.chapters.find((chapter) => chapter.id === id) ?? work.chapters[0];
}

export function timeTitle(work: Work, id: string | null): string {
  if (!id) return "初始";
  return work.timePoints.find((point) => point.id === id)?.title ?? "未知时点";
}

export function pointById(work: Work, id: string): TimePoint | undefined {
  return work.timePoints.find((point) => point.id === id);
}

/**
 * The sequence range a segment spans, derived from its endpoints. Returns null
 * when either endpoint is gone — a segment whose bounds no longer exist is not
 * silently widened to something plausible.
 */
export function segmentRange(
  work: Work,
  segment: TimeSegment,
): [number, number] | null {
  const from = pointById(work, segment.fromPointId);
  const to = pointById(work, segment.toPointId);
  if (!from || !to) return null;
  return [
    Math.min(from.sequence, to.sequence),
    Math.max(from.sequence, to.sequence),
  ];
}

/** Time points a segment contains, in story order. */
export function pointsInSegment(work: Work, segment: TimeSegment): TimePoint[] {
  const range = segmentRange(work, segment);
  if (!range) return [];
  return work.timePoints
    .filter(
      (point) => point.sequence >= range[0] && point.sequence <= range[1],
    )
    .sort((a, b) => a.sequence - b.sequence);
}

// ---------------------------------------------------------------------------
// Narrative order
// ---------------------------------------------------------------------------

export type NarrativeOrder = {
  /** Slot index by `chapterId` and by `chapterId:beatId`. */
  index: Map<string, number>;
  /** Inclusive slot range each chapter occupies, including its beats. */
  chapterSpan: Map<string, [number, number]>;
  /** Chapter ordinal (0-based) by chapterId, for adjacency checks. */
  chapterOrder: Map<string, number>;
};

const orderCache = new WeakMap<Work, NarrativeOrder>();

/**
 * Flattens the whole work into one linear sequence of slots:
 * volumes -> their chapters (in `work.chapters` order) -> each chapter's beats.
 * Chapters that belong to no known volume are appended last, in their existing
 * order, so the sequence stays total and deterministic.
 *
 * This is the single source of truth for "is A before B" across the app.
 */
export function buildNarrativeOrder(work: Work): NarrativeOrder {
  const index = new Map<string, number>();
  const chapterSpan = new Map<string, [number, number]>();
  const chapterOrder = new Map<string, number>();

  const known = new Set(work.volumes.map((volume) => volume.id));
  const ordered = [
    ...work.volumes.flatMap((volume) =>
      work.chapters.filter((chapter) => chapter.volumeId === volume.id),
    ),
    ...work.chapters.filter(
      (chapter) => chapter.volumeId === null || !known.has(chapter.volumeId),
    ),
  ];

  let slot = 0;
  ordered.forEach((chapter, ordinal) => {
    const start = slot;
    chapterOrder.set(chapter.id, ordinal);
    index.set(chapter.id, slot);
    slot += 1;
    [...chapter.beats]
      .sort((a, b) => a.start - b.start)
      .forEach((beat) => {
        index.set(`${chapter.id}:${beat.id}`, slot);
        slot += 1;
      });
    chapterSpan.set(chapter.id, [start, slot - 1]);
  });

  return { index, chapterSpan, chapterOrder };
}

function narrativeOrder(work: Work): NarrativeOrder {
  const cached = orderCache.get(work);
  if (cached) return cached;
  const built = buildNarrativeOrder(work);
  orderCache.set(work, built);
  return built;
}

/** Slot index of a narrative point, or -1 when it points at something gone. */
export function narrativeIndex(work: Work, point: NarrativePoint): number {
  const { index } = narrativeOrder(work);
  const key = point.beatId
    ? `${point.chapterId}:${point.beatId}`
    : point.chapterId;
  return index.get(key) ?? -1;
}

/** Slot range one endpoint stands for. A whole-chapter point covers its beats. */
function endpointRange(
  work: Work,
  point: NarrativePoint,
): [number, number] | null {
  if (point.beatId) {
    const at = narrativeIndex(work, point);
    return at < 0 ? null : [at, at];
  }
  return narrativeOrder(work).chapterSpan.get(point.chapterId) ?? null;
}

/**
 * Slot range a span occupies. Each endpoint is expanded on its own and the two
 * are unioned, so the result does not depend on which end was written first —
 * a reversed span covers exactly what the forward one does. Returns null when
 * either endpoint no longer resolves.
 */
export function spanRange(
  work: Work,
  span: NarrativeSpan,
): [number, number] | null {
  const from = endpointRange(work, span.from);
  const to = endpointRange(work, span.to);
  if (!from || !to) return null;
  return [Math.min(from[0], to[0]), Math.max(from[1], to[1])];
}

/** Whether a span covers a point. Beat-level points are covered by their chapter. */
export function spanCovers(
  work: Work,
  span: NarrativeSpan,
  point: NarrativePoint,
): boolean {
  const range = spanRange(work, span);
  const at = narrativeIndex(work, point);
  if (!range || at < 0) return false;
  return at >= range[0] && at <= range[1];
}

/** True when the ref names a single beat or a single whole chapter. */
export function isSinglePoint(ref: NarrativeSpan): boolean {
  return (
    ref.from.chapterId === ref.to.chapterId && ref.from.beatId === ref.to.beatId
  );
}

/** Beat-level refs are more precise than whole-chapter ones. */
export function refPrecision(ref: NarrativeSpan): "beat" | "chapter" {
  return ref.from.beatId || ref.to.beatId ? "beat" : "chapter";
}

// ---------------------------------------------------------------------------
// Plan tree
// ---------------------------------------------------------------------------

export function nodeById(work: Work, id: string): PlanNode | undefined {
  return work.nodes.find((node) => node.id === id);
}

export function childrenOf(work: Work, node: PlanNode): PlanNode[] {
  return work.nodes
    .filter((item) => item.lineId === node.lineId && item.parentId === node.id)
    .sort((a, b) => a.position - b.position);
}

export function rootNodesOf(work: Work, lineId: string): PlanNode[] {
  return work.nodes
    .filter((node) => node.lineId === lineId && node.parentId === null)
    .sort((a, b) => a.position - b.position);
}

function sameSiblingGroup(
  node: PlanNode,
  lineId: string,
  parentId: string | null,
): boolean {
  return node.lineId === lineId && node.parentId === parentId;
}

function withSiblingOrder(
  nodes: readonly PlanNode[],
  lineId: string,
  parentId: string | null,
  ordered: readonly PlanNode[],
): PlanNode[] {
  const positions = new Map(
    ordered.map((node, position) => [node.id, position] as const),
  );
  return nodes.map((node) => {
    if (!sameSiblingGroup(node, lineId, parentId)) return node;
    const position = positions.get(node.id);
    return position === undefined || position === node.position
      ? node
      : { ...node, position };
  });
}

/** Inserts one node into a sibling group and keeps positions contiguous. */
export function insertNodeAt(
  nodes: readonly PlanNode[],
  node: PlanNode,
  position: number,
): PlanNode[] {
  const siblings = nodes
    .filter((item) => sameSiblingGroup(item, node.lineId, node.parentId))
    .sort((a, b) => a.position - b.position);
  const target = Math.max(0, Math.min(position, siblings.length));
  const inserted = { ...node, position: target };
  siblings.splice(target, 0, inserted);
  return [
    ...withSiblingOrder(nodes, node.lineId, node.parentId, siblings),
    inserted,
  ];
}

/**
 * Moves a node to one of the insertion slots around its siblings. `targetSlot`
 * is measured against the pre-move list, so a group of three has four slots.
 */
export function moveSiblingNode(
  nodes: readonly PlanNode[],
  nodeId: string,
  targetSlot: number,
): PlanNode[] {
  const node = nodes.find((item) => item.id === nodeId);
  if (!node) return [...nodes];
  const siblings = nodes
    .filter((item) => sameSiblingGroup(item, node.lineId, node.parentId))
    .sort((a, b) => a.position - b.position);
  const from = siblings.findIndex((item) => item.id === nodeId);
  if (from < 0) return [...nodes];
  const without = siblings.filter((item) => item.id !== nodeId);
  const clampedSlot = Math.max(0, Math.min(targetSlot, siblings.length));
  const target = Math.max(
    0,
    Math.min(clampedSlot > from ? clampedSlot - 1 : clampedSlot, without.length),
  );
  without.splice(target, 0, node);
  return withSiblingOrder(nodes, node.lineId, node.parentId, without);
}

/** Deletes a node and every descendant, then closes the sibling position gap. */
export function removeNodeSubtree(
  nodes: readonly PlanNode[],
  nodeId: string,
): { nodes: PlanNode[]; removedIds: Set<string> } {
  const root = nodes.find((node) => node.id === nodeId);
  if (!root) return { nodes: [...nodes], removedIds: new Set() };

  const removedIds = new Set<string>();
  const collect = (id: string) => {
    if (removedIds.has(id)) return;
    removedIds.add(id);
    nodes
      .filter((node) => node.parentId === id)
      .forEach((child) => collect(child.id));
  };
  collect(nodeId);

  const remaining = nodes.filter((node) => !removedIds.has(node.id));
  const siblings = remaining
    .filter((node) => sameSiblingGroup(node, root.lineId, root.parentId))
    .sort((a, b) => a.position - b.position);
  return {
    nodes: withSiblingOrder(remaining, root.lineId, root.parentId, siblings),
    removedIds,
  };
}

export function ancestorsOf(work: Work, node: PlanNode): PlanNode[] {
  const chain: PlanNode[] = [];
  const seen = new Set<string>([node.id]);
  let current = node.parentId ? nodeById(work, node.parentId) : undefined;
  while (current && !seen.has(current.id)) {
    chain.push(current);
    seen.add(current.id);
    current = current.parentId ? nodeById(work, current.parentId) : undefined;
  }
  return chain;
}

/** The node and everything under it, in tree order. */
export function subtreeOf(work: Work, node: PlanNode): PlanNode[] {
  return [node, ...childrenOf(work, node).flatMap((child) => subtreeOf(work, child))];
}

/**
 * Outline number derived from depth and sibling position: "2", "2.1", "2.1.1".
 * Never stored, so reordering updates it immediately.
 */
export function nodeNumber(work: Work, nodeId: string): string {
  const node = nodeById(work, nodeId);
  if (!node) return "";
  const parts: number[] = [];
  const seen = new Set<string>();
  let current: PlanNode | undefined = node;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const siblings: PlanNode[] = current.parentId
      ? childrenOf(work, nodeById(work, current.parentId)!)
      : rootNodesOf(work, current.lineId);
    parts.push(siblings.findIndex((item) => item.id === current!.id) + 1);
    current = current.parentId ? nodeById(work, current.parentId) : undefined;
  }
  return parts.reverse().join(".");
}

export type ResolvedSpans = {
  /** true when the spans come from the subtree rather than the node itself. */
  derived: boolean;
  spans: NarrativeSpan[];
};

/**
 * 对应正文 for a node. A node that names its own places wins outright; a node
 * that names none shows the union of its subtree's, with runs merged.
 *
 * Merging is judged on chapter order, not slot index, so two beat-level spans
 * in neighbouring chapters merge into one run while genuinely distant places
 * stay separate — that is what makes "第 3、7、9–12、16 章" readable.
 */
export function derivedTextRefs(work: Work, nodeId: string): ResolvedSpans {
  const node = nodeById(work, nodeId);
  if (!node) return { derived: false, spans: [] };
  if (node.textRefs.length > 0) {
    return { derived: false, spans: node.textRefs };
  }

  const { chapterOrder } = narrativeOrder(work);
  const collected = subtreeOf(work, node)
    .slice(1)
    .flatMap((item) => item.textRefs);

  const resolved = collected
    .flatMap((ref) => {
      const range = spanRange(work, ref);
      return range ? [{ ref, range }] : [];
    })
    .sort((a, b) => a.range[0] - b.range[0]);

  const merged: { from: NarrativePoint; to: NarrativePoint; range: [number, number] }[] =
    [];
  resolved.forEach(({ ref, range }) => {
    const last = merged[merged.length - 1];
    const lastChapter = last ? chapterOrder.get(last.to.chapterId) : undefined;
    const nextChapter = chapterOrder.get(ref.from.chapterId);
    const contiguous =
      last !== undefined &&
      lastChapter !== undefined &&
      nextChapter !== undefined &&
      nextChapter <= lastChapter + 1;

    if (last && (range[0] <= last.range[1] + 1 || contiguous)) {
      if (range[1] > last.range[1]) {
        last.to = ref.to;
        last.range = [last.range[0], range[1]];
      }
      return;
    }
    merged.push({ from: ref.from, to: ref.to, range });
  });

  return {
    derived: true,
    spans: merged.map(({ from, to }) => ({ from, to })),
  };
}

export type ResolvedTimeRange = {
  derived: boolean;
  from: string;
  to: string;
};

/**
 * Earliest–latest placement underneath a node, excluding the node-level
 * default itself. Per-reference times owned by the node still participate,
 * because they are part of the node's detailed breakdown.
 */
export function subtreeTimeRange(
  work: Work,
  nodeId: string,
): ResolvedTimeRange | null {
  const node = nodeById(work, nodeId);
  if (!node) return null;

  const ids = [
    ...node.textRefs.map((ref) => ref.timePointId),
    ...subtreeOf(work, node)
      .slice(1)
      .flatMap((item) => [
        item.timePointId,
        ...item.textRefs.map((ref) => ref.timePointId),
      ]),
  ].filter((id): id is string => Boolean(id));

  const placed = ids
    .flatMap((id) => {
      const point = pointById(work, id);
      return point ? [point] : [];
    })
    .sort((a, b) => a.sequence - b.sequence);

  if (placed.length === 0) return null;
  return {
    derived: true,
    from: placed[0].id,
    to: placed[placed.length - 1].id,
  };
}

/**
 * 对应时间 for a node: its own if set, otherwise the earliest–latest span of
 * everything underneath. Returns null when nothing in the subtree is placed.
 */
export function derivedTimeRange(
  work: Work,
  nodeId: string,
): ResolvedTimeRange | null {
  const node = nodeById(work, nodeId);
  if (!node) return null;
  if (node.timePointId) {
    return { derived: false, from: node.timePointId, to: node.timePointId };
  }
  return subtreeTimeRange(work, nodeId);
}

/** Whether a node-level 对应时间 disagrees with placed details underneath. */
export function subtreeTimeDiffersFromOwn(
  work: Work,
  nodeId: string,
): boolean {
  const node = nodeById(work, nodeId);
  if (!node?.timePointId) return false;
  const range = subtreeTimeRange(work, nodeId);
  return range !== null && (
    range.from !== node.timePointId || range.to !== node.timePointId
  );
}

/**
 * 对应时间 for one place: the ref's own, else the node's, else the nearest
 * ancestor that has one.
 */
export function timeAt(
  work: Work,
  node: PlanNode,
  ref: TextRef,
): string | null {
  if (ref.timePointId) return ref.timePointId;
  if (node.timePointId) return node.timePointId;
  return (
    ancestorsOf(work, node).find((item) => item.timePointId)?.timePointId ?? null
  );
}

/** Every node with a 对应正文 touching this chapter. */
export function planNodesForChapter(work: Work, chapterId: string): PlanNode[] {
  const span = narrativeOrder(work).chapterSpan.get(chapterId);
  if (!span) return [];
  return work.nodes.filter((node) =>
    node.textRefs.some((ref) => {
      const range = spanRange(work, ref);
      return range !== null && range[0] <= span[1] && range[1] >= span[0];
    }),
  );
}

/** Every node whose 对应正文 covers this exact position, deepest last. */
export function planNodesAt(work: Work, point: NarrativePoint): PlanNode[] {
  return work.nodes.filter((node) =>
    node.textRefs.some((ref) => spanCovers(work, ref, point)),
  );
}

/** Descendant spans that extend beyond every span explicitly owned by a node. */
export function subtreeOutsideOwn(
  work: Work,
  nodeId: string,
): NarrativeSpan[] {
  const node = nodeById(work, nodeId);
  if (!node || node.textRefs.length === 0) return [];
  const ownRanges = node.textRefs.flatMap((ref) => {
    const range = spanRange(work, ref);
    return range ? [range] : [];
  });
  return subtreeOf(work, node)
    .slice(1)
    .flatMap((item) => item.textRefs)
    .filter((ref) => {
      const range = spanRange(work, ref);
      return (
        range !== null &&
        !ownRanges.some(([start, end]) => start <= range[0] && end >= range[1])
      );
    })
    .map(({ from, to }) => ({ from, to }));
}

/** The 1-based place number whose span covers a narrative point. */
export function refOrdinalAt(
  work: Work,
  node: PlanNode,
  point: NarrativePoint,
): { index: number; total: number } | null {
  const index = node.textRefs.findIndex((ref) => spanCovers(work, ref, point));
  return index < 0 ? null : { index: index + 1, total: node.textRefs.length };
}

// ---------------------------------------------------------------------------
// Tensed projection
// ---------------------------------------------------------------------------

export type Projection =
  | { state: "not-yet" }
  | { state: "ended" }
  | { state: "active"; text: string; asOf: string | null };

/** 初始 sits before every named time point. */
function sequenceOf(points: readonly TimePoint[], id: string | null): number {
  if (!id) return Number.NEGATIVE_INFINITY;
  const found = points.find((point) => point.id === id);
  return found ? found.sequence : Number.NEGATIVE_INFINITY;
}

/**
 * What a tensed card says at a given story time. Shared by concepts and
 * relations — the mechanism exists once, not once per card kind.
 */
export function project(
  card: Tensed,
  timeId: string | null,
  points: readonly TimePoint[],
): Projection {
  const now = sequenceOf(points, timeId);
  if (card.existsFrom && now < sequenceOf(points, card.existsFrom)) {
    return { state: "not-yet" };
  }
  if (card.existsUntil && now > sequenceOf(points, card.existsUntil)) {
    return { state: "ended" };
  }

  const latest = Object.keys(card.snapshots)
    .flatMap((id) => {
      const point = points.find((item) => item.id === id);
      return point && point.sequence <= now ? [point] : [];
    })
    .sort((a, b) => a.sequence - b.sequence)
    .pop();

  return latest
    ? { state: "active", text: card.snapshots[latest.id], asOf: latest.id }
    : { state: "active", text: card.description, asOf: null };
}

/** Convenience for the setting page, which always renders something. */
export function conceptText(
  concept: Concept,
  timeId: string | null,
  points: readonly TimePoint[],
): string {
  const projected = project(concept, timeId, points);
  return projected.state === "active" ? projected.text : concept.description;
}

// ---------------------------------------------------------------------------
// Current story time
// ---------------------------------------------------------------------------

export type StoryTimeTier =
  | "override"
  | "explicit"
  | "inherited"
  | "carried"
  | "initial";

export type StoryTimeConflict = {
  timePointId: string;
  nodeId: string;
  refId: string;
};

export type StoryTime = {
  id: string | null;
  title: string;
  tier: StoryTimeTier;
  /** One sentence the author can read, e.g. 「来自计划节点 2.2 青绫私信」. */
  source: string;
  /** Non-empty when the explicit tier was skipped because it disagreed. */
  conflicts?: StoryTimeConflict[];
};

type RefHit = {
  node: PlanNode;
  ref: TextRef;
  precision: "beat" | "chapter";
};

function refsCovering(work: Work, at: NarrativePoint): RefHit[] {
  return work.nodes.flatMap((node) =>
    node.textRefs
      .filter((ref) => spanCovers(work, ref, at))
      .map((ref) => ({ node, ref, precision: refPrecision(ref) })),
  );
}

type TierPick =
  | { kind: "hit"; timePointId: string; hits: RefHit[] }
  | { kind: "conflict"; conflicts: StoryTimeConflict[] }
  | { kind: "none" };

/** One precision group agrees only when every marked ref names the same point. */
function pickWithinGroup(group: RefHit[]): TierPick {
  const marked = group.filter((hit) => hit.ref.timePointId);
  if (marked.length === 0) return { kind: "none" };
  const distinct = [...new Set(marked.map((hit) => hit.ref.timePointId!))];
  if (distinct.length === 1) {
    return { kind: "hit", timePointId: distinct[0], hits: marked };
  }
  return {
    kind: "conflict",
    conflicts: marked.map((hit) => ({
      timePointId: hit.ref.timePointId!,
      nodeId: hit.node.id,
      refId: hit.ref.id,
    })),
  };
}

/**
 * Beat-level marks beat chapter-level ones, which is what makes a flashback
 * inside an otherwise present-tense chapter resolve correctly. A disagreement
 * is only a conflict *within* one precision group — beat vs chapter is the
 * normal shape, not a contradiction.
 */
function explicitAt(work: Work, at: NarrativePoint): TierPick {
  const covering = refsCovering(work, at);
  const beat = pickWithinGroup(covering.filter((hit) => hit.precision === "beat"));
  if (beat.kind !== "none") return beat;
  return pickWithinGroup(covering.filter((hit) => hit.precision === "chapter"));
}

/** Walks the owning node then its ancestors for the nearest marked time. */
function inheritedFrom(work: Work, hits: RefHit[]): TierPick {
  const found = hits.flatMap((hit) => {
    const owner = hit.node.timePointId
      ? hit.node
      : ancestorsOf(work, hit.node).find((item) => item.timePointId);
    return owner?.timePointId
      ? [{ hit, owner, timePointId: owner.timePointId }]
      : [];
  });
  if (found.length === 0) return { kind: "none" };
  const distinct = [...new Set(found.map((item) => item.timePointId))];
  if (distinct.length === 1) {
    return {
      kind: "hit",
      timePointId: distinct[0],
      hits: found.map((item) => ({ ...item.hit, node: item.owner })),
    };
  }
  return {
    kind: "conflict",
    conflicts: found.map((item) => ({
      timePointId: item.timePointId,
      nodeId: item.owner.id,
      refId: item.hit.ref.id,
    })),
  };
}

type CarriedTable = {
  /** Slot -> time resolved at that slot by explicit/inherited, if any. */
  resolved: (string | null)[];
  /** Slot -> nearest resolved time at or before it, in narrative order. */
  carried: (string | null)[];
  /** Slot -> which slot the carried value came from. */
  carriedFrom: (number | null)[];
  /** Slot -> author-facing label of that slot, for the source sentence. */
  labels: string[];
};

const carriedCache = new WeakMap<Work, CarriedTable>();

/**
 * Resolving `carried` by scanning backwards per position is O(n²) over a whole
 * book. Instead every slot is resolved once and then filled forward, and the
 * table is cached per Work. Session updates replace `planWork` wholesale, so
 * the WeakMap entry falls away with the old object — no manual invalidation.
 */
function buildCarriedTable(work: Work): CarriedTable {
  const order = narrativeOrder(work);
  const size = order.index.size;
  const resolved: (string | null)[] = new Array(size).fill(null);
  const labels: string[] = new Array(size).fill("");

  work.chapters.forEach((chapter) => {
    const points: NarrativePoint[] = [
      { chapterId: chapter.id, beatId: null },
      ...chapter.beats.map((beat) => ({
        chapterId: chapter.id,
        beatId: beat.id,
      })),
    ];
    points.forEach((point) => {
      const slot = narrativeIndex(work, point);
      if (slot < 0) return;
      labels[slot] = point.beatId
        ? `${chapter.title} · ${
            chapter.beats.find((beat) => beat.id === point.beatId)?.title ?? ""
          }`
        : chapter.title;
      const explicit = explicitAt(work, point);
      if (explicit.kind === "hit") {
        resolved[slot] = explicit.timePointId;
        return;
      }
      if (explicit.kind === "conflict") return;
      if (chapter.timePointId) {
        resolved[slot] = chapter.timePointId;
        return;
      }
      const inherited = inheritedFrom(work, refsCovering(work, point));
      if (inherited.kind === "hit") resolved[slot] = inherited.timePointId;
    });
  });

  const carried: (string | null)[] = new Array(size).fill(null);
  const carriedFrom: (number | null)[] = new Array(size).fill(null);
  let lastId: string | null = null;
  let lastSlot: number | null = null;
  for (let slot = 0; slot < size; slot += 1) {
    if (resolved[slot]) {
      lastId = resolved[slot];
      lastSlot = slot;
    }
    carried[slot] = lastId;
    carriedFrom[slot] = lastSlot;
  }

  return { resolved, carried, carriedFrom, labels };
}

function carriedTable(work: Work): CarriedTable {
  const cached = carriedCache.get(work);
  if (cached) return cached;
  const built = buildCarriedTable(work);
  carriedCache.set(work, built);
  return built;
}

/** 「2.2 青绫私信」 — how a node is named to the author. */
export function nodeLabel(work: Work, nodeId: string): string {
  const node = nodeById(work, nodeId);
  if (!node) return "已失效的节点";
  const number = nodeNumber(work, nodeId);
  return number ? `${number} ${node.title}` : node.title;
}

/**
 * Which story time applies at a narrative position.
 *
 * Tiers are tried in order and the first that yields a single answer wins.
 * `carried` is what lets an author mark three nodes and still have every
 * chapter resolve. Disagreement is never guessed away: the tier is skipped and
 * the competing marks are handed back for the author to settle.
 *
 * `override` uses undefined for "no override" so that null can keep meaning
 * 初始, which is itself a legitimate choice.
 */
export function currentStoryTime(
  work: Work,
  at: NarrativePoint,
  override?: string | null,
): StoryTime {
  if (override !== undefined) {
    return {
      id: override,
      title: timeTitle(work, override),
      tier: "override",
      source: "本轮覆盖，不写回作品",
    };
  }

  const conflicts: StoryTimeConflict[] = [];

  const explicit = explicitAt(work, at);
  if (explicit.kind === "hit") {
    return {
      id: explicit.timePointId,
      title: timeTitle(work, explicit.timePointId),
      tier: "explicit",
      source: `来自计划节点 ${nodeLabel(work, explicit.hits[0].node.id)}`,
    };
  }
  if (explicit.kind === "conflict") conflicts.push(...explicit.conflicts);

  const chapter = work.chapters.find((item) => item.id === at.chapterId);
  if (conflicts.length === 0 && chapter?.timePointId) {
    return {
      id: chapter.timePointId,
      title: timeTitle(work, chapter.timePointId),
      tier: "explicit",
      source: "本章钉住的时间点",
    };
  }

  const inherited = inheritedFrom(work, refsCovering(work, at));
  if (conflicts.length === 0 && inherited.kind === "hit") {
    return {
      id: inherited.timePointId,
      title: timeTitle(work, inherited.timePointId),
      tier: "inherited",
      source: `继承自计划节点 ${nodeLabel(work, inherited.hits[0].node.id)}`,
    };
  }
  if (inherited.kind === "conflict") conflicts.push(...inherited.conflicts);

  const table = carriedTable(work);
  const slot = narrativeIndex(work, at);
  const carriedId = slot >= 0 ? table.carried[slot] : null;
  const from = slot >= 0 ? table.carriedFrom[slot] : null;
  if (carriedId && from !== null && from !== slot) {
    return {
      id: carriedId,
      title: timeTitle(work, carriedId),
      tier: "carried",
      source: `沿用${table.labels[from]}`,
      ...(conflicts.length > 0 ? { conflicts } : {}),
    };
  }

  return {
    id: null,
    title: timeTitle(work, null),
    tier: "initial",
    source:
      conflicts.length > 0 ? "此处标注互相矛盾" : "全书尚未标注时间",
    ...(conflicts.length > 0 ? { conflicts } : {}),
  };
}

export function chapterTitle(work: Work, id: string): string {
  return work.chapters.find((chapter) => chapter.id === id)?.title ?? "已失效的章";
}

/** Author-facing label for a span, e.g. "第三章 · 未拆的信" or "第九 – 十二章". */
export function spanLabel(work: Work, span: NarrativeSpan): string {
  const label = (point: NarrativePoint) => {
    const chapter = work.chapters.find((item) => item.id === point.chapterId);
    if (!chapter) return "已失效的章";
    if (!point.beatId) return chapter.title;
    const beat = chapter.beats.find((item) => item.id === point.beatId);
    return beat ? `${chapter.title} · ${beat.title}` : chapter.title;
  };
  return isSinglePoint(span)
    ? label(span.from)
    : `${label(span.from)} – ${label(span.to)}`;
}

export const surfaces: { id: Surface; label: string }[] = [
  { id: "write", label: "创作" },
  { id: "plan", label: "故事计划" },
  { id: "world", label: "世界观" },
];

export const worldPanes: { id: WorldPane; label: string }[] = [
  { id: "setting", label: "设定" },
  { id: "material", label: "资料" },
];

export const contextTone: Record<ContextItem["kind"], string> = {
  focus: "焦点",
  neighbor: "邻近",
  retrieval: "全书",
  setting: "设定",
  material: "资料",
  plan: "计划",
};
