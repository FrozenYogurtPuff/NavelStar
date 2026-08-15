export type Surface = "write" | "plan" | "world";
export type WorldPane = "setting" | "material";
export type PlanPane = "tree" | "timeline";

export type TimePoint = {
  id: string;
  title: string;
  description: string;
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

export type PlanNode = {
  id: string;
  lineId: string;
  parentId: string | null;
  title: string;
  body: string;
  chapterIds: string[];
  timePointId: string | null;
};

export type PlanLine = {
  id: string;
  title: string;
  color: string;
};

export type Concept = {
  id: string;
  title: string;
  type: string;
  baseline: string;
  snapshots: Record<string, string>;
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
  lines: PlanLine[];
  nodes: PlanNode[];
  concepts: Concept[];
  materials: Material[];
  revisions: Revision[];
  context: ContextItem[];
  candidates: CandidateVersion[];
  analysis: AnalysisPoint[];
  thread: ThreadEntry[];
};
