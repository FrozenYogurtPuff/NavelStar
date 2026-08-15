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
// Effective story time
// ---------------------------------------------------------------------------

// P2 (08-15-timeline-segments-resolution): replace this with the four-tier
// currentStoryTime — override / explicit / inherited / carried / initial, with
// conflicts surfaced instead of guessed. Kept behaviour-compatible for now so
// the existing badge keeps working on the new model.
export function effectiveTime(
  work: Work,
  chapter: Chapter,
): {
  id: string | null;
  title: string;
  source: string;
} {
  if (chapter.timePointId) {
    return {
      id: chapter.timePointId,
      title: timeTitle(work, chapter.timePointId),
      source: "章钉住的时间点",
    };
  }
  const times = [
    ...new Set(
      planNodesForChapter(work, chapter.id)
        .map((node) => node.timePointId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (times.length === 1) {
    return {
      id: times[0],
      title: timeTitle(work, times[0]),
      source: "本章所挂计划",
    };
  }
  return { id: null, title: "初始", source: "没有单一时间点" };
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
