import type {
  Chapter,
  Concept,
  ContextItem,
  PlanNode,
  Surface,
  TimePoint,
  Work,
  WorldPane,
} from "./types";

export function chapterOf(work: Work, id: string): Chapter {
  return work.chapters.find((chapter) => chapter.id === id) ?? work.chapters[0];
}

export function timeTitle(work: Work, id: string | null): string {
  if (!id) return "基线";
  return work.timePoints.find((point) => point.id === id)?.title ?? "未知时点";
}

export function planNodesForChapter(work: Work, chapterId: string): PlanNode[] {
  return work.nodes.filter((node) => node.chapterIds.includes(chapterId));
}

export function effectiveTime(work: Work, chapter: Chapter): {
  id: string | null;
  title: string;
  source: string;
} {
  if (chapter.timePointId) {
    return {
      id: chapter.timePointId,
      title: timeTitle(work, chapter.timePointId),
      source: "章的默认时点",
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
  return { id: null, title: "基线", source: "没有单一时点" };
}

export function conceptText(concept: Concept, timeId: string | null): string {
  if (timeId && concept.snapshots[timeId]) return concept.snapshots[timeId];
  if (!timeId) return concept.baseline;
  const order = ["t1", "t2", "t3", "t4"];
  const index = order.indexOf(timeId);
  for (let i = index; i >= 0; i -= 1) {
    const hit = concept.snapshots[order[i]];
    if (hit) return hit;
  }
  return concept.baseline;
}

export function nodesOnLine(work: Work, lineId: string): PlanNode[] {
  return work.nodes.filter((node) => node.lineId === lineId);
}

export function childrenOf(nodes: PlanNode[], parentId: string | null): PlanNode[] {
  return nodes.filter((node) => node.parentId === parentId);
}

export function chapterTitle(work: Work, id: string): string {
  return work.chapters.find((chapter) => chapter.id === id)?.title ?? "已失效的章";
}

export function pointById(work: Work, id: string): TimePoint | undefined {
  return work.timePoints.find((point) => point.id === id);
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
