import {
  beatsInTextOrder,
  chapterLabel,
  childrenOf,
  currentStoryTime,
  narrativeIndex,
  nodeById,
  nodeNumber,
  pointRank,
  rootNodesOf,
  subtreeOf,
  timeAt,
  timeNodesInFolder,
  timeOrder,
  type StoryTimeTier,
} from "./model";
import type { NarrativePoint, PlanNode, TimeNode, Work } from "./types";

/**
 * The chronology chart plots narrative order across and story time down. Both
 * of its modes are the same shape — a tree flattened to an expansion frontier —
 * so the axis is built once here and the chart only draws it.
 */

export type ChartTier = "explicit" | "inherited" | "carried";

export type ChartMark = {
  timePointId: string | null;
  tier: ChartTier;
  /** Line the mark belongs to, for colour. null when nothing owns it. */
  lineId: string | null;
};

export type ChartColumn = {
  id: string;
  label: string;
  kind: "node" | "volume" | "chapter" | "beat";
  depth: number;
  expandable: boolean;
  /** Distinct story times in this column, earliest first. May be empty. */
  marks: ChartMark[];
  /** Competing marks that made currentStoryTime skip a tier. */
  conflicts: number;
};

/** An expanded ancestor, spanning the columns its descendants occupy. */
export type ChartBand = {
  id: string;
  label: string;
  depth: number;
  from: number;
  to: number;
};

/**
 * A row is whatever sits on the vertical expansion frontier: a moment, or a
 * folder standing in for every moment inside it.
 */
export type ChartRow = {
  id: string;
  label: string;
  depth: number;
  kind: "point" | "folder";
  expandable: boolean;
};

/**
 * 同一个计划节点挂在几处正文上时，那几处在章序图上的点连成的一条线（146-FE）。
 *
 * PRD（`08-15-story-structure-unification`）：「一个节点挂五处互不相邻的正文后：……时序图全书章序模式下这五处
 * 横向散开并以同色细线相连。」作者 2026-09-13 选的是「照文档补上」。
 *
 * `points` 按叙述的先后排（先比章、同一章里再比节拍），下标落在 `columns` / `rows` 上；**至少两个点**——
 * 只有一个点的节点没有线可画。怎么找「这一处是哪个点」见 `nodeTraces`。
 */
export type ChartTrace = {
  nodeId: string;
  /**
   * 这个节点所在的那条线；线的颜色跟它。这个节点自己提供时间的那几个点就是这个颜色——某一处的时间恰好和那一章
   * 自己钉住的相同时，那个点按「本章钉住」画成中性色，线照样连过去（见 `nodeTraces`）。
   */
  lineId: string;
  points: { col: number; row: number }[];
};

export type ChronologyAxis = {
  columns: ChartColumn[];
  bands: ChartBand[];
  /** Rows earliest first; the index is the y coordinate. */
  rows: ChartRow[];
  /** timePointId -> the row it lands on at the current frontier. */
  rowOfPoint: Map<string, number>;
  /** 章序模式里同一节点几处之间的连线；计划节点序那种排法**恒为空**（那里一个节点只占一列，没什么可连）。 */
  traces: ChartTrace[];
};

export type ChronologyMode = "node" | "chapter";

const TIER_STRENGTH: Record<ChartTier, number> = {
  explicit: 0,
  inherited: 1,
  carried: 2,
};

const CHART_TIER: Record<StoryTimeTier, ChartTier> = {
  override: "explicit",
  explicit: "explicit",
  inherited: "inherited",
  carried: "carried",
  // Nothing marked this stretch at all; reads the same as carried to the author.
  initial: "carried",
};

function dedupeMarks(work: Work, marks: ChartMark[]): ChartMark[] {
  const best = new Map<string, ChartMark>();
  marks.forEach((mark) => {
    const key = mark.timePointId ?? "\u0000initial";
    const held = best.get(key);
    // Strongest tier wins: a time that is explicit somewhere in this column
    // should not be dimmed because it is also merely carried elsewhere in it.
    if (!held || TIER_STRENGTH[mark.tier] < TIER_STRENGTH[held.tier]) {
      best.set(key, mark);
    }
  });
  return [...best.values()].sort(
    (a, b) => pointRank(work, a.timePointId) - pointRank(work, b.timePointId),
  );
}

/** Every 对应时间 a plan node itself owns: its default and each reference's. */
function marksOwnedByNode(work: Work, node: PlanNode): ChartMark[] {
  const marks: ChartMark[] = [];
  if (node.timePointId) {
    marks.push({
      timePointId: node.timePointId,
      tier: "explicit",
      lineId: node.lineId,
    });
  }
  node.textRefs.forEach((ref) => {
    const resolved = timeAt(work, node, ref);
    if (!resolved) return;
    marks.push({
      timePointId: resolved,
      tier: ref.timePointId ? "explicit" : "inherited",
      lineId: node.lineId,
    });
  });
  return marks;
}

/**
 * Narrative positions a chart column stands for, in order.
 *
 * 节拍的先后照正文（`beatsInTextOrder`，和 `buildNarrativeOrder` 同一个函数）。~~从前按 `position`~~：叙事次序 09-27 换成正文
 * 顺序以后，这里再按 `position` 摆，轴上的列就不是叙述先后了——`nodeTraces` 靠「列本来就按叙述顺序排」让整章那一处落在这一章最早
 * 的那一列，列一乱，线就连到正文里靠后的那一拍上去。
 */
function positionsUnder(
  work: Work,
  kind: "volume" | "chapter" | "beat",
  id: string,
): NarrativePoint[] {
  if (kind === "beat") {
    const [chapterId, beatId] = id.split(":");
    return [{ chapterId, beatId }];
  }
  const chapters =
    kind === "chapter"
      ? work.chapters.filter((chapter) => chapter.id === id)
      : work.chapters.filter((chapter) => chapter.volumeId === id);
  return chapters.flatMap<NarrativePoint>((chapter) =>
    chapter.beats.length > 0
      ? beatsInTextOrder(chapter.beats).map((beat) => ({ chapterId: chapter.id, beatId: beat.id }))
      : [{ chapterId: chapter.id, beatId: null }],
  );
}

function narrativeColumnMarks(
  work: Work,
  kind: "volume" | "chapter" | "beat",
  id: string,
): { marks: ChartMark[]; conflicts: number } {
  const seenConflicts = new Set<string>();
  const marks = positionsUnder(work, kind, id).map((at) => {
    const resolved = currentStoryTime(work, at);
    resolved.conflicts?.forEach((conflict) =>
      seenConflicts.add(`${conflict.nodeId}:${conflict.refId}`),
    );
    const owner = resolved.sourceNodeId
      ? nodeById(work, resolved.sourceNodeId)
      : undefined;
    return {
      timePointId: resolved.id,
      tier: CHART_TIER[resolved.tier],
      lineId: owner?.lineId ?? null,
    };
  });
  return { marks: dedupeMarks(work, marks), conflicts: seenConflicts.size };
}

/**
 * Flattens one of the two source trees down to the current expansion frontier.
 *
 * An expanded item gives up its column and becomes a band spanning its
 * descendants — it is never drawn twice. Collapse it to see its own mark again.
 */
export function chronologyAxis(
  work: Work,
  mode: ChronologyMode,
  options: {
    lineId?: string;
    expanded: ReadonlySet<string>;
    rowExpanded?: ReadonlySet<string>;
  },
): ChronologyAxis {
  const columns: ChartColumn[] = [];
  const bands: ChartBand[] = [];
  const { rows, rowOfPoint } = chronologyRows(work, options.rowExpanded);

  const emitNode = (node: PlanNode, depth: number) => {
    const children = childrenOf(work, node);
    const expandable = children.length > 0;
    if (expandable && options.expanded.has(node.id)) {
      const from = columns.length;
      children.forEach((child) => emitNode(child, depth + 1));
      bands.push({
        id: node.id,
        label: `${nodeNumber(work, node.id)} ${node.title}`,
        depth,
        from,
        to: columns.length - 1,
      });
      return;
    }
    const owned = marksOwnedByNode(work, node);
    const inner = expandable
      ? subtreeOf(work, node)
          .slice(1)
          .flatMap((item) => marksOwnedByNode(work, item))
      : [];
    columns.push({
      id: node.id,
      label: `${nodeNumber(work, node.id)} ${node.title}`,
      kind: "node",
      depth,
      expandable,
      marks: dedupeMarks(work, [...owned, ...inner]),
      conflicts: 0,
    });
  };

  const emitNarrative = (
    kind: "volume" | "chapter" | "beat",
    id: string,
    label: string,
    depth: number,
    expandable: boolean,
    children: () => void,
  ) => {
    if (expandable && options.expanded.has(id)) {
      const from = columns.length;
      children();
      bands.push({ id, label, depth, from, to: columns.length - 1 });
      return;
    }
    const { marks, conflicts } = narrativeColumnMarks(work, kind, id);
    columns.push({ id, label, kind, depth, expandable, marks, conflicts });
  };

  if (mode === "node") {
    const lineId = options.lineId ?? work.lines[0]?.id ?? "";
    rootNodesOf(work, lineId).forEach((node) => emitNode(node, 0));
    return { columns, bands, rows, rowOfPoint, traces: [] };
  }

  const emitChapter = (chapterId: string, depth: number) => {
    const chapter = work.chapters.find((item) => item.id === chapterId);
    if (!chapter) return;
    // 章下节拍的列按正文里的先后（见 `positionsUnder`）。
    const beats = beatsInTextOrder(chapter.beats);
    emitNarrative(
      "chapter",
      chapter.id,
      // 章列抬头旁边没有另画号的格子（时间节点那一支 `emitNode` 自己拼了
      // `nodeNumber`），所以号得拼进这一行里。~~从前是 `chapter.title` 原样~~：
      // 号还搭标题便车的时候看不出来，剥掉之后满屏都是刚建的「未命名」（当时叫「新的一章」），分不出是哪一章。
      chapterLabel(work, chapter.id),
      depth,
      beats.length > 0,
      () =>
        beats.forEach((beat) =>
          emitNarrative(
            "beat",
            `${chapter.id}:${beat.id}`,
            beat.title,
            depth + 1,
            false,
            () => {},
          ),
        ),
    );
  };

  work.volumes.forEach((volume) => {
    const chapters = work.chapters.filter(
      (chapter) => chapter.volumeId === volume.id,
    );
    emitNarrative("volume", volume.id, volume.title, 0, chapters.length > 0, () =>
      chapters.forEach((chapter) => emitChapter(chapter.id, 1)),
    );
  });

  // Chapters outside any known volume sit at the top level rather than vanish,
  // same principle as buildNarrativeOrder.
  const known = new Set(work.volumes.map((volume) => volume.id));
  work.chapters
    .filter((chapter) => chapter.volumeId === null || !known.has(chapter.volumeId))
    .forEach((chapter) => emitChapter(chapter.id, 0));

  return { columns, bands, rows, rowOfPoint, traces: nodeTraces(work, columns, rowOfPoint) };
}

/**
 * 章序图上，每个挂了两处及以上对应正文的计划节点，它那几处的点连成的线。见 `ChartTrace`。
 *
 * **这一处是哪个点**——图上每一列画的是那一列里各段正文解析出来的当前故事时间（`narrativeColumnMarks`），
 * 所以一处正文的点就是：
 *
 * - **列**：它的起点（`from`）此刻落在哪一列。列是展开边界上的卷 / 章 / 节拍：卷折着就是那一卷，章折着就是
 *   那一章，章展开了就是那个节拍；整章的那一处（`beatId` 为空）落在这一章最早出现的那一列。一处跨好几章的，
 *   只取它开头那一章——一处正文在图上就是一个点，跨过去的那几列各自画着各自解析出来的时间。
 * - **行**：它的对应时间（`timeAt`：自己写了用自己的，没写用节点的，再没有就往上找）落在哪一行。
 * - **那一列里真的画着它**：那一列的点里有这个时间。没有的话**跳过这一处，不凭空画一个点**——比如这个时间
 *   不在时间轴上，或者那一段被别的节点的对应时间顶掉了（互相打架时 `currentStoryTime` 跳过那一层，画出来的
 *   是沿用下来的那个时间）。
 *
 *   **只比时间，不比点的颜色。** 一列里同一个时间只画一个点，颜色取先到的那个来源：夹具第 1 章自己钉住的就是
 *   t1，核心诡计第一处也是 t1，那个点按「本章钉住」画成中性色。点是在的、就是这个时间——那也是这一处的点，
 *   线照样连过去（线的颜色仍是这个节点那条线的）。~~起初写的是「而且是这个节点那条线的颜色」~~：那样第 1 章
 *   这一处被当成「没画点」跳过了，而它明明画着。
 *
 * 点按叙述先后排（`narrativeIndex`：先比章，同一章里再比节拍），**不按挂上去的先后**——作者要看的是「这个
 * 节点在书里从前往后走过哪几处」。前后两处落在同一个格子里就只算一个点；排完不足两个点的节点不画。
 */
function nodeTraces(
  work: Work,
  columns: readonly ChartColumn[],
  rowOfPoint: ReadonlyMap<string, number>,
): ChartTrace[] {
  // 每个叙述位置此刻落在哪一列。列本来就按叙述顺序排，所以「整章」这个键先到先得，落在这一章最早的那一列。
  const columnAt = new Map<string, number>();
  const claim = (key: string, index: number) => {
    if (!columnAt.has(key)) columnAt.set(key, index);
  };
  columns.forEach((column, index) => {
    if (column.kind === "node") return;
    positionsUnder(work, column.kind, column.id).forEach((at) => {
      claim(at.chapterId, index);
      if (at.beatId !== null) claim(`${at.chapterId}:${at.beatId}`, index);
    });
  });

  const traces: ChartTrace[] = [];
  work.nodes.forEach((node) => {
    if (node.textRefs.length < 2) return;
    const ordered = [...node.textRefs].sort(
      (a, b) => narrativeIndex(work, a.from) - narrativeIndex(work, b.from),
    );
    const points: ChartTrace["points"] = [];
    ordered.forEach((ref) => {
      const key =
        ref.from.beatId === null ? ref.from.chapterId : `${ref.from.chapterId}:${ref.from.beatId}`;
      const col = columnAt.get(key);
      const time = timeAt(work, node, ref);
      if (col === undefined || time === null) return;
      const row = rowOfPoint.get(time);
      if (row === undefined) return;
      const drawn = columns[col].marks.some((mark) => mark.timePointId === time);
      if (!drawn) return;
      const last = points[points.length - 1];
      if (last !== undefined && last.col === col && last.row === row) return;
      points.push({ col, row });
    });
    if (points.length >= 2) traces.push({ nodeId: node.id, lineId: node.lineId, points });
  });
  return traces;
}

/** Volume ids, which mode B starts with expanded so the frontier is chapters. */
export function defaultChapterExpansion(work: Work): Set<string> {
  return new Set(work.volumes.map((volume) => volume.id));
}

/**
 * The vertical axis is the same shape as the horizontal one: a tree flattened
 * to an expansion frontier. A folded folder stands in for everything inside
 * it, so a moment deep in 卷1 · 第1段 is drawn on whichever ancestor is
 * currently showing.
 */
export function chronologyRows(
  work: Work,
  rowExpanded?: ReadonlySet<string>,
): { rows: ChartRow[]; rowOfPoint: Map<string, number> } {
  const expanded = rowExpanded ?? defaultRowExpansion(work);
  const order = timeOrder(work);
  const rows: ChartRow[] = [];
  const rowOfPoint = new Map<string, number>();

  let skipDeeperThan: number | null = null;
  let absorbInto: number | null = null;

  order.flat.forEach(({ node, depth }: { node: TimeNode; depth: number }) => {
    if (skipDeeperThan !== null) {
      if (depth > skipDeeperThan) {
        // Inside a folded folder: its moments land on the folder's row.
        if (node.kind === "point" && absorbInto !== null) {
          rowOfPoint.set(node.id, absorbInto);
        }
        return;
      }
      skipDeeperThan = null;
      absorbInto = null;
    }

    const index = rows.length;
    if (node.kind === "point") {
      rows.push({
        id: node.id,
        label: node.title,
        depth,
        kind: "point",
        expandable: false,
      });
      rowOfPoint.set(node.id, index);
      return;
    }

    const holds = timeNodesInFolder(work, node.id).some(
      (item) => item.kind === "point",
    );
    // An empty folder holds no story time, so it has nothing to be a row for.
    if (!holds) return;

    // An expanded folder keeps its row as a header. Dropping it would leave
    // no way to fold it again and no sign of where its moments sit — the same
    // mistake the horizontal axis made before the band carried the collapse.
    rows.push({
      id: node.id,
      label: node.title,
      depth,
      kind: "folder",
      expandable: true,
    });
    if (expanded.has(node.id)) return;
    skipDeeperThan = depth;
    absorbInto = index;
  });

  return { rows, rowOfPoint };
}

/**
 * Fully expanded while that stays readable; otherwise only the top level, so a
 * timeline the author has filled in freely does not open as a wall of rows.
 * The author is never asked to configure this.
 */
const READABLE_ROWS = 40;

export function defaultRowExpansion(work: Work): Set<string> {
  const folders = work.timeNodes.filter((node) => node.kind === "folder");
  const points = work.timeNodes.filter((node) => node.kind === "point").length;
  return points <= READABLE_ROWS
    ? new Set(folders.map((folder) => folder.id))
    : new Set();
}

/** 图上此刻画着几个点：一列在一行上至多一个点（同 `Chart` 那一层按行合并），落不到行上的不算。 */
export function chartDotCount(axis: ChronologyAxis): number {
  let count = 0;
  axis.columns.forEach((column) => {
    const rows = new Set<number>();
    column.marks.forEach((mark) => {
      const at = mark.timePointId ? axis.rowOfPoint.get(mark.timePointId) : undefined;
      if (at !== undefined) rows.add(at);
    });
    count += rows.size;
  });
  return count;
}

/** 第一次进来至少要露出这么多个点（通读清单 12-22 之后的小项，单子 UIPOLISH 7）。 */
export const FIRST_LOOK_DOTS = 8;

/**
 * 第一次进时序图时两条轴各展开到哪（通读清单 12-22 之后的小项，单子 UIPOLISH 7）。~~行照 `defaultRowExpansion`（时刻多于 40 个就全折）、计划节点序的列全折~~：
 * 一本写开了的书一进来两条轴全折，整张图只有两个点。
 *
 * 从缺省那一份（`defaultRowExpansion`；章序那一面卷照旧展开，`defaultChapterExpansion`）起，**从最外层往里一层层展开**——第 L 层是两条轴上深度 < L 的
 * 每一格都打开——停在第一个不少于 `FIRST_LOOK_DOTS` 个点的那一层；都不到就停在点最多的那一层（一样多取最外面的，见 `levelFor`）。只在第一次（页记忆里还没有这一格）用；作者自己折过、展开过的照旧记着，不再动它。
 *
 * 计划节点序按线：每条线各自数到够（列的 id 各线不重，一并收进一份）；行那一轴跟着此刻选中的那条线。
 */
export function firstLookExpansion(
  work: Work,
  mode: ChronologyMode,
  lineId: string | null,
): { expanded: Set<string>; rowExpanded: Set<string> } {
  const folderDepth = new Map<string, number>();
  timeOrder(work).flat.forEach(({ node, depth }: { node: TimeNode; depth: number }) => {
    if (node.kind === "folder") folderDepth.set(node.id, depth);
  });
  const rowsAt = (level: number) => {
    const rows = defaultRowExpansion(work);
    folderDepth.forEach((depth, id) => {
      if (depth < level) rows.add(id);
    });
    return rows;
  };
  const maxRowDepth = Math.max(-1, ...folderDepth.values()) + 1;

  /** 一面里每一格能展开的列（有孩子的）在第几层。 */
  const columnDepths = (line: string | null): Map<string, number> => {
    const depths = new Map<string, number>();
    if (mode === "node") {
      const walk = (node: PlanNode, depth: number) => {
        const children = childrenOf(work, node);
        if (children.length === 0) return;
        depths.set(node.id, depth);
        children.forEach((child) => walk(child, depth + 1));
      };
      rootNodesOf(work, line ?? "").forEach((node) => walk(node, 0));
      return depths;
    }
    const known = new Set(work.volumes.map((volume) => volume.id));
    work.volumes.forEach((volume) => {
      if (work.chapters.some((chapter) => chapter.volumeId === volume.id)) depths.set(volume.id, 0);
    });
    work.chapters.forEach((chapter) => {
      if (chapter.beats.length === 0) return;
      const loose = chapter.volumeId === null || !known.has(chapter.volumeId);
      depths.set(chapter.id, loose ? 0 : 1);
    });
    return depths;
  };
  const base = mode === "node" ? new Set<string>() : defaultChapterExpansion(work);
  const columnsAt = (depths: Map<string, number>, level: number) => {
    const expanded = new Set(base);
    depths.forEach((depth, id) => {
      if (depth < level) expanded.add(id);
    });
    return expanded;
  };
  /**
   * 这一面（这一条线）展开到第几层：从最外层往里数，**第一个不少于 `FIRST_LOOK_DOTS` 个点的那一层**；都不到，就用**点最多的那一层**，一样多取最外面的。
   * ~~都不到就全展开~~（CONTROL 12-23 返修 2，规则是他先前定错的）：折着的节点把底下几个时间点画在自己那一列上，展开以后各归各的列、同一行上并成一个，
   * 点反而少了——样例书主线折着 5 个点，全展开只剩 3 个。
   */
  const levelFor = (line: string | null) => {
    const depths = columnDepths(line);
    const deepest = Math.max(maxRowDepth, Math.max(-1, ...depths.values()) + 1);
    let best = { level: 0, dots: -1 };
    for (let level = 0; level <= deepest; level += 1) {
      const dots = chartDotCount(chronologyAxis(work, mode, { lineId: line ?? "", expanded: columnsAt(depths, level), rowExpanded: rowsAt(level) }));
      if (dots >= FIRST_LOOK_DOTS) return level;
      if (dots > best.dots) best = { level, dots };
    }
    return best.level;
  };

  const level = levelFor(lineId);
  if (mode === "chapter") return { expanded: columnsAt(columnDepths(null), level), rowExpanded: rowsAt(level) };
  const expanded = new Set<string>();
  work.lines.forEach((line) => {
    const own = line.id === lineId ? level : levelFor(line.id);
    columnsAt(columnDepths(line.id), own).forEach((id) => expanded.add(id));
  });
  return { expanded, rowExpanded: rowsAt(level) };
}
