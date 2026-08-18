import { work } from "./fixture";
import type { TimeNode, Work } from "./types";

/**
 * A timeline at the scale an author who marks freely would actually reach —
 * roughly 240 moments across nested folders. Kept apart from `fixture.ts` so
 * the readable sample stays readable and every other test keeps running
 * against a book that makes sense.
 *
 * Loaded only via `?fixture=stress`; nothing in the UI links to it.
 */
function buildStressTimeline(): TimeNode[] {
  const nodes: TimeNode[] = [];
  const volumes = 6;
  const arcsPerVolume = 4;
  const momentsPerArc = 10;

  for (let volume = 0; volume < volumes; volume += 1) {
    const volumeId = `sv${volume}`;
    nodes.push({
      id: volumeId,
      parentId: null,
      position: volume,
      kind: "folder",
      title: `卷${volume + 1}`,
      description: `第 ${volume + 1} 卷的全部时刻。`,
    });

    for (let arc = 0; arc < arcsPerVolume; arc += 1) {
      const arcId = `${volumeId}-a${arc}`;
      nodes.push({
        id: arcId,
        parentId: volumeId,
        position: arc,
        kind: "folder",
        title: `卷${volume + 1} · 第${arc + 1}段`,
        description: "",
      });

      for (let moment = 0; moment < momentsPerArc; moment += 1) {
        nodes.push({
          id: `${arcId}-t${moment}`,
          parentId: arcId,
          position: moment,
          kind: "point",
          title: `${volume + 1}-${arc + 1}-${moment + 1} 时刻`,
          description:
            moment % 3 === 0 ? "世界在这里换了一次样子。" : "",
        });
      }
    }
  }

  return nodes;
}

/**
 * The plan and setting cards still point at the original fixture ids, so most
 * of these moments have no references at all — which is the point: it is the
 * shape the 「无引用」 filter and bulk cleanup exist for.
 */
export const stressWork: Work = {
  ...work,
  timeNodes: buildStressTimeline(),
  nodes: work.nodes.map((node) => ({
    ...node,
    timePointId: null,
    textRefs: node.textRefs.map((ref) => ({ ...ref, timePointId: null })),
  })),
  chapters: work.chapters.map((chapter) => ({ ...chapter, timePointId: null })),
  concepts: work.concepts.map((card) => ({
    ...card,
    snapshots: {},
    existsFrom: null,
    existsUntil: null,
  })),
  relations: work.relations.map((card) => ({
    ...card,
    snapshots: {},
    existsFrom: null,
    existsUntil: null,
  })),
};
