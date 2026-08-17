export type Surface = "write" | "plan" | "world";
export type WorldPane = "setting" | "material";
export type PlanPane = "tree" | "timeline";

/**
 * A point on the story timeline. `sequence` is the single ordering: it is both
 * story order and display order. There is deliberately no second position
 * field — segments derive their place from the points they contain.
 */
export type TimePoint = {
  id: string;
  title: string;
  description: string;
  sequence: number;
};

/**
 * A contiguous run of time points, used for grouping and folding. A segment is
 * a stretch of time, not a moment, so it can never be chosen as a 对应时间.
 *
 * The bounds are stored **by endpoint, not by sequence value**. Inserting a
 * time point renumbers every `sequence` after it; storing numbers here would
 * mean re-syncing every segment (and every nested child) on each insert, and a
 * missed one silently misplaces a segment. By endpoint, a point inserted
 * between the two bounds simply falls inside the segment with no bookkeeping.
 */
export type TimeSegment = {
  id: string;
  parentId: string | null;
  title: string;
  fromPointId: string;
  toPointId: string;
};

export type Beat = {
  id: string;
  title: string;
  start: number;
  end: number;
};

export type BeatTextRange = {
  start: number;
  end: number;
};

export type BeatRangeUpdate = {
  beatId: string;
  range: BeatTextRange | null;
};

export type Chapter = {
  id: string;
  volumeId: string | null;
  title: string;
  wordCount: number;
  timePointId: string | null;
  beats: Beat[];
  text: string;
};

export type Volume = {
  id: string;
  title: string;
};

/** A position in narrative order. `beatId: null` means whole-chapter granularity. */
export type NarrativePoint = {
  chapterId: string;
  beatId: string | null;
};

/** A one-shot navigation request from plan references into the manuscript. */
export type WritingTarget = NarrativePoint & {
  requestId: number;
};

/** A stretch of narrative. `from` equal to `to` is a single point. */
export type NarrativeSpan = {
  from: NarrativePoint;
  to: NarrativePoint;
};

/**
 * 对应正文 — one place a plan node lands. A node may hold several of these and
 * they need not be adjacent: one trick used in five scattered chapters is one
 * node with five refs.
 *
 * `timePointId` is 对应时间 for this particular place; null inherits the node's.
 */
export type TextRef = NarrativeSpan & {
  id: string;
  timePointId: string | null;
};

/**
 * A node on a story line. There is no folder/leaf split: every node can carry
 * body text, can hold 对应正文, and can be broken down into a child line. A
 * node's children *are* its sub-line — sub-lines are not separate objects.
 */
export type PlanNode = {
  id: string;
  lineId: string;
  parentId: string | null;
  position: number;
  title: string;
  body: string;
  textRefs: TextRef[];
  /** Node-level 对应时间. Still meaningful when textRefs is empty — an unwritten
   * plan node must be placeable in story time. */
  timePointId: string | null;
};

/** A top-level, author-named line. Its nodes' children form the sub-lines. */
export type StoryLine = {
  id: string;
  title: string;
  color: string;
};

/**
 * Fields shared by every card whose description changes over story time.
 * Concepts and relations use the same mechanism so the author learns it once
 * and `project()` only exists in one place.
 */
export type Tensed = {
  /** 初始 — not bound to any time point, logically earlier than all of them. */
  description: string;
  /** timePointId -> the whole description as of that point. */
  snapshots: Record<string, string>;
  existsFrom: string | null;
  existsUntil: string | null;
};

export type Concept = Tensed & {
  id: string;
  title: string;
  type: string;
};

export type Relation = Tensed & {
  id: string;
  aId: string;
  bId: string;
  type: string;
  directed: boolean;
};

export type Material = {
  id: string;
  title: string;
  useWhen: string;
  body: string;
};

export type Revision = {
  id: string;
  at: string;
  source: string;
  summary: string;
  bookmark: string | null;
};

export type ContextItem = {
  id: string;
  kind: "focus" | "neighbor" | "retrieval" | "setting" | "material" | "plan";
  title: string;
  excerpt: string;
  included: boolean;
};

export type CandidateVersion = {
  id: string;
  label: string;
  text: string;
};

export type AnalysisPoint = {
  id: string;
  title: string;
  body: string;
  evidence: string;
};

export type ThreadEntry = {
  id: string;
  role: "author" | "assistant";
  kind: "note" | "candidate" | "analysis";
  text: string;
};

export type Work = {
  title: string;
  packageName: string;
  volumes: Volume[];
  chapters: Chapter[];
  timePoints: TimePoint[];
  timeSegments: TimeSegment[];
  lines: StoryLine[];
  nodes: PlanNode[];
  concepts: Concept[];
  relations: Relation[];
  materials: Material[];
  revisions: Revision[];
  context: ContextItem[];
  candidates: CandidateVersion[];
  analysis: AnalysisPoint[];
  thread: ThreadEntry[];
};
