import type {
  Beat,
  Chapter,
  Concept,
  Relation,
  ContextItem,
  FieldDef,
  FieldValue,
  Fielded,
  NarrativePoint,
  NarrativeSpan,
  PlanNode,
  Surface,
  Tensed,
  TextRef,
  TimeNode,
  Volume,
  Work,
  WorldPane,
} from "./types";
import { valueDisplay } from "./fieldTemplates";

export function chapterOf(work: Work, id: string): Chapter {
  return work.chapters.find((chapter) => chapter.id === id) ?? work.chapters[0];
}

export function timeTitle(work: Work, id: string | null): string {
  if (!id) return "初始";
  const found = work.timeNodes.find(
    (node) => node.id === id && node.kind === "point",
  );
  return found?.title ?? "未知时点";
}

export function timeNodeById(work: Work, id: string): TimeNode | undefined {
  return work.timeNodes.find((node) => node.id === id);
}

// ---------------------------------------------------------------------------
// Story time order
// ---------------------------------------------------------------------------

export type TimeOrder = {
  /** Pre-order traversal including folders — what the timeline page renders. */
  flat: { node: TimeNode; depth: number }[];
  /** Points only, in story order. */
  points: TimeNode[];
  /** pointId -> index in `points`. */
  rankOf: Map<string, number>;
  /** folderId -> inclusive range it occupies in `flat`, itself included. */
  subtree: Map<string, [number, number]>;
};

const timeOrderCache = new WeakMap<Work, TimeOrder>();

/**
 * Flattens the timeline tree in pre-order. That traversal *is* story order —
 * read the page top to bottom and that is the order events happen in.
 *
 * Nodes whose parent is missing, or that sit in a cycle, are appended at the
 * end rather than dropped, so the order stays total and deterministic. Same
 * principle as `buildNarrativeOrder` with volume-less chapters.
 */
export function buildTimeOrder(work: Pick<Work, "timeNodes">): TimeOrder {
  const flat: { node: TimeNode; depth: number }[] = [];
  const points: TimeNode[] = [];
  const rankOf = new Map<string, number>();
  const subtree = new Map<string, [number, number]>();
  const visited = new Set<string>();

  const childrenOfParent = (parentId: string | null) =>
    work.timeNodes
      .filter((node) => node.parentId === parentId)
      .sort((a, b) => a.position - b.position);

  const walk = (node: TimeNode, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const start = flat.length;
    flat.push({ node, depth });
    if (node.kind === "point") {
      rankOf.set(node.id, points.length);
      points.push(node);
    } else {
      childrenOfParent(node.id).forEach((child) => walk(child, depth + 1));
      subtree.set(node.id, [start, flat.length - 1]);
    }
  };

  childrenOfParent(null).forEach((node) => walk(node, 0));
  work.timeNodes
    .filter((node) => !visited.has(node.id))
    .forEach((node) => walk(node, 0));

  return { flat, points, rankOf, subtree };
}

export function timeOrder(work: Work): TimeOrder {
  const cached = timeOrderCache.get(work);
  if (cached) return cached;
  const built = buildTimeOrder(work);
  timeOrderCache.set(work, built);
  return built;
}

/** Time points in story order. Folders are not moments and never appear. */
export function timePointsOf(work: Work): TimeNode[] {
  return timeOrder(work).points;
}

/**
 * How far along the timeline a point sits. 初始 (`null`) is earlier than every
 * named point; an id that no longer resolves is treated the same way rather
 * than being placed somewhere plausible.
 */
export function pointRank(work: Work, id: string | null): number {
  if (!id) return Number.NEGATIVE_INFINITY;
  const rank = timeOrder(work).rankOf.get(id);
  return rank === undefined ? Number.NEGATIVE_INFINITY : rank;
}

/** Every node inside a folder, itself excluded, in pre-order. */
export function timeNodesInFolder(work: Work, folderId: string): TimeNode[] {
  const order = timeOrder(work);
  const range = order.subtree.get(folderId);
  if (!range) return [];
  return order.flat.slice(range[0] + 1, range[1] + 1).map((row) => row.node);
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
 * volumes -> their chapters (in `work.chapters` order) -> each chapter's beats,
 * in text order (`beatsInTextOrder`: by where each starts in the chapter, the
 * ones with no range yet last). ~~Beats used to go by `position`~~ — the author
 * wants beats in the order the text has them (2026-09-27), and a comparison that
 * disagreed with the order everything lists them in would say 「A 在 B 之前」
 * about two beats shown the other way round.
 * Chapters that belong to no known volume are appended last, in their existing
 * order, so the sequence stays total and deterministic.
 *
 * This is the single source of truth for "is A before B" across the app.
 */
export function buildNarrativeOrder(work: Work): NarrativeOrder {
  const index = new Map<string, number>();
  const chapterSpan = new Map<string, [number, number]>();
  const chapterOrder = new Map<string, number>();

  const ordered = volumeBuckets(work).flatMap((bucket) => bucket.chapters);

  let slot = 0;
  ordered.forEach((chapter, ordinal) => {
    const start = slot;
    chapterOrder.set(chapter.id, ordinal);
    index.set(chapter.id, slot);
    slot += 1;
    beatsInTextOrder(chapter.beats).forEach((beat) => {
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

/**
 * 计划节点的索引（EXP-BATCH4 单 20 · B3）：每一份 `work.nodes` 建一次——按 id，按（线 → 上级）分好、按 `position` 排好的那几组。
 * ~~每问一次扫一遍全部节点~~：大纲每一行的时间、对应正文小签都要走一遍它的子树（`derivedTimeRange` / `derivedTextRefs` → `subtreeOf` →
 * `childrenOf`），一行扫一遍全体，1,500 个节点画一次就是几百万次比较（真浏览器采样：打 5 个字，`subtreeOf` 一项 1.1 秒）。
 *
 * 键是那个数组本身：会话里每改一个节点就换一份新数组（不原地改），旧的那份连同索引一起被回收。建好之后原地 push / 改上级的数组读到的是
 * 旧索引——这个模块里没有那样用的，测试里搭书也是搭完才问。
 */
type PlanIndex = {
  byId: Map<string, PlanNode>;
  groups: Map<string, Map<string | null, PlanNode[]>>;
};
const planIndexes = new WeakMap<readonly PlanNode[], PlanIndex>();
const NO_PLAN_NODES: readonly PlanNode[] = [];

function planIndexOf(nodes: readonly PlanNode[]): PlanIndex {
  const known = planIndexes.get(nodes);
  if (known !== undefined) return known;
  const byId = new Map<string, PlanNode>();
  const groups = new Map<string, Map<string | null, PlanNode[]>>();
  for (const node of nodes) {
    // 同一个 id 出现两次（不该有）时认头一个，同 `Array.find`。
    if (!byId.has(node.id)) byId.set(node.id, node);
    let line = groups.get(node.lineId);
    if (line === undefined) {
      line = new Map();
      groups.set(node.lineId, line);
    }
    const group = line.get(node.parentId);
    if (group === undefined) line.set(node.parentId, [node]);
    else group.push(node);
  }
  // `sort` 稳定：位置一样的照数组里的先后，同原来那一句 `filter(...).sort(...)`。
  for (const line of groups.values()) for (const group of line.values()) group.sort((a, b) => a.position - b.position);
  const built = { byId, groups };
  planIndexes.set(nodes, built);
  return built;
}

function planGroup(work: Work, lineId: string, parentId: string | null): readonly PlanNode[] {
  return planIndexOf(work.nodes).groups.get(lineId)?.get(parentId) ?? NO_PLAN_NODES;
}

export function nodeById(work: Work, id: string): PlanNode | undefined {
  return planIndexOf(work.nodes).byId.get(id);
}

/** 交回一份新数组（调用方可以随便改），同从前那一句 `filter(...).sort(...)`。 */
export function childrenOf(work: Work, node: PlanNode): PlanNode[] {
  return [...planGroup(work, node.lineId, node.id)];
}

export function rootNodesOf(work: Work, lineId: string): PlanNode[] {
  return [...planGroup(work, lineId, null)];
}

function sameSiblingGroup(
  node: PlanNode,
  lineId: string,
  parentId: string | null,
): boolean {
  return node.lineId === lineId && node.parentId === parentId;
}

/**
 * 计划树上「同一层」的那一组，按 `position` 排好。
 *
 * 一层由**脉络 + 上级**两件事一起说定，比时间轴多一维——`timeSiblings` 只要一个
 * `parentId`，这一个要两个。两根脉络的顶层 `parentId` 都是 `null`，只按上级取会把它们
 * 当成同一层。
 *
 * 导出给撤回判定（`changeList.ts` 的 `assessUndo`）读兄弟先后用：「这一组现在的先后」全仓只按这一处排。
 */
export function planSiblings(
  nodes: readonly PlanNode[],
  lineId: string,
  parentId: string | null,
): PlanNode[] {
  return nodes
    .filter((node) => sameSiblingGroup(node, lineId, parentId))
    .sort((a, b) => a.position - b.position);
}

/** 一组计划节点照给定的先后从 0 连续编号。导出给撤回复原之后的重排（`session.tsx` 的 `restoreRemoved`）。 */
export function withSiblingOrder(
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
 * Inserts one chapter into its volume and keeps that volume's positions
 * contiguous. `position` is clamped to the volume's ends, the same way
 * `insertNodeAt` clamps to a sibling group.
 *
 * **和 `insertNodeAt` 有一处不同：新的一章要落在数组里的位置上，不只是把
 * `position` 写对。** 读章的那几处都是按 `work.chapters` 的数组顺序取的
 * （`chapterPickerRows` 的卷内那一段、`VariantAWrite.tsx` 的分卷桶），没有一处
 * 像 `rootNodesOf` / `childrenOf` 那样先按 `position` 排过。只改 `position` 而把
 * 新章追加在数组末尾，它在包里排在卷中间、在屏幕上却挂在卷末——两边对同一次
 * 新建给出不同的答案。
 */
export function insertChapterAt(
  chapters: readonly Chapter[],
  chapter: Chapter,
  position: number,
): Chapter[] {
  // 按 `volumeId` 严格分组，与后端那条 `volume_id IS ?` 的作用域谓词同一口径
  // （任务 `design.md §4.1`）。侧栏的「未分卷」桶还会把卷 id 认不出来的章一起
  // 收进去，那是显示上的收容，不是编号的分组。
  const sameVolume = (item: Chapter) => item.volumeId === chapter.volumeId;
  const siblings = chapters.filter(sameVolume);
  const target = Math.max(0, Math.min(position, siblings.length));
  const inserted = { ...chapter, position: target };
  const shifted = chapters.map((item) =>
    sameVolume(item) && item.position >= target
      ? { ...item, position: item.position + 1 }
      : item,
  );
  const anchor = siblings[target];
  const at =
    anchor === undefined
      ? // 这一卷的末尾。卷与卷之间的先后由 `volumes` 定，所以这里只要不越过本卷
        // 最后一章即可；一章都还没有的卷就落在数组开头。
        shifted.reduce((last, item, index) => (sameVolume(item) ? index : last), -1) + 1
      : shifted.findIndex((item) => item.id === anchor.id);
  shifted.splice(at, 0, inserted);
  return shifted;
}

/**
 * 把一章挪进 `volumeId` 那一组，那一组的新顺序就是 `orderedSiblingIds`（含它自己）——也就是
 * `PUT /chapters/{id}/location` 发出去的那一份（提议卡 S5）。
 *
 * **和服务端 `relocate_chapter` 同一个结果**：目标组照 `orderedSiblingIds` 编号；跨组时原来那一组
 * 拿掉它、按原先后压实。别的卷一章都不碰。
 *
 * **数组里的先后也要跟着排**，不只是 `position`：全书先后（`buildNarrativeOrder`）和侧栏那几个桶
 * （`volumeBuckets`）读的是 `work.chapters` 的数组顺序。只改号不挪格，侧栏上那一章还停在原处，
 * 刷新一次才跳过去。挪的办法是拿掉它、把目标组其余几章在它们原来那几格里按新先后排好，再交给
 * `insertChapterAt` 插回去——插的规则只有那一份。
 *
 * 本地乐观那一笔和写入链的已确认值用**同一个函数、同一份顺序**（同 `insertBeat` 的 `place`）。
 */
export function relocateChapterIn(
  chapters: readonly Chapter[],
  chapterId: string,
  volumeId: string | null,
  orderedSiblingIds: readonly string[],
): Chapter[] {
  const moving = chapters.find((item) => item.id === chapterId);
  if (moving === undefined) return [...chapters];
  const without = chapters.filter((item) => item.id !== chapterId);
  const rankOf = (order: readonly string[]) =>
    new Map(order.map((id, position) => [id, position] as const));
  // 目标组其余几章的先后照发出去的那一份；原来那一组（跨组时）照原先后压实。
  const target = rankOf(orderedSiblingIds.filter((id) => id !== chapterId));
  const vacated = rankOf(
    chapterSiblings(without, moving.volumeId).map((item) => item.id),
  );
  const numbered = without.map((item) => {
    const position =
      item.volumeId === volumeId
        ? target.get(item.id)
        : item.volumeId === moving.volumeId
          ? vacated.get(item.id)
          : undefined;
    return position === undefined || position === item.position
      ? item
      : { ...item, position };
  });
  const slots = numbered.flatMap((item, index) =>
    item.volumeId === volumeId ? [index] : [],
  );
  const group = slots
    .map((index) => numbered[index])
    .sort((a, b) => a.position - b.position);
  slots.forEach((slot, rank) => {
    numbered[slot] = group[rank];
  });
  return insertChapterAt(
    numbered,
    { ...moving, volumeId },
    orderedSiblingIds.indexOf(chapterId),
  );
}

/**
 * 删一卷、卷里的章交给相邻那一卷（创作页侧栏卷那一行的 ×，作者 2026-09-30：「默认卷中的内容保持章节数字不变，也就是说如果前面
 * 有卷就自动合并到前面卷，否则合并到后面的卷中」）——`DELETE /volumes/{id}?merge=1` 在本地的那一份。
 *
 * **和服务端 `_merge_away_chapters` 同一个结果**，两边拿同一张 `contracts/volume-dissolve-cases.json` 测：前面有卷（哪怕是空的）
 * 接到它末尾；没有前面的、有后面的，接到它开头；前后都没有，进「未分卷」、排在那几章前面（未分卷总在最后，那正是这一卷原来的
 * 位置）。三种都不改任何一章在全书里排第几，所以号一个都不变。剩下的卷照原先后重编号（服务端 `_set_order`）。
 *
 * 「未分卷」这一组按 `volumeId === null` 认（`chapterSiblings`，同服务端 `volume_id IS NULL`），不按 `volumeBuckets` 的收容。
 *
 * **数组里的先后跟着排**（理由同 `relocateChapterIn`）：收章那一组的几章，在它们原来那几格里照新先后摆。卷和号都没变的章原样交回
 * 同一个对象。这一卷已经不在了回 `null`。
 */
export function dissolveVolumeIn(
  volumes: readonly Volume[],
  chapters: readonly Chapter[],
  volumeId: string,
): { volumes: Volume[]; chapters: Chapter[]; into: string | null } | null {
  const ordered = [...volumes].sort((a, b) => a.position - b.position);
  const at = ordered.findIndex((volume) => volume.id === volumeId);
  if (at < 0) return null;
  const into = at > 0 ? ordered[at - 1].id : (ordered[at + 1]?.id ?? null);
  const moving = chapterSiblings(chapters, volumeId);
  const staying = chapterSiblings(chapters, into);
  const order = at > 0 ? [...staying, ...moving] : [...moving, ...staying];
  const taking = new Set(order.map((chapter) => chapter.id));
  const slots = chapters.flatMap((chapter, index) => (taking.has(chapter.id) ? [index] : []));
  const next = [...chapters];
  slots.forEach((slot, position) => {
    const chapter = order[position];
    next[slot] =
      chapter.volumeId === into && chapter.position === position
        ? chapter
        : { ...chapter, volumeId: into, position };
  });
  return {
    volumes: ordered
      .filter((volume) => volume.id !== volumeId)
      .map((volume, position) => (volume.position === position ? volume : { ...volume, position })),
    chapters: next,
    into,
  };
}

/**
 * 在侧栏里拖一章，松手落在 `volumeId` 那一组（`null` = 未分卷）、排在 `beforeId` 那一章前面（`null` = 那一组末尾）——交回那一组
 * 完整的新顺序（含它自己），就是 `relocateChapter`（`PUT /chapters/{id}/location`）要的那一份（作者 2026-09-30：「按住章节拖动可以
 * 更换顺序……也可以拖动到其它卷中」）。
 *
 * **落回原处回 `null`**：同一组、先后一格没变（排在自己前面、排在紧跟着它的那一章前面、本来就在末尾又落在末尾），一笔都不用写。
 * `beforeId` 已经不在那一组里（松手前那一刻树刚变过）也回 `null`：宁可不挪，不挪错。那一组照 `chapterSiblings` 认，同
 * `relocateChapterIn`。
 */
export function chapterOrderAfterDrop(
  chapters: readonly Chapter[],
  chapterId: string,
  volumeId: string | null,
  beforeId: string | null,
): string[] | null {
  const moving = chapters.find((chapter) => chapter.id === chapterId);
  if (moving === undefined || beforeId === chapterId) return null;
  const current = chapterSiblings(chapters, volumeId).map((chapter) => chapter.id);
  const others = current.filter((id) => id !== chapterId);
  const at = beforeId === null ? others.length : others.indexOf(beforeId);
  if (at < 0) return null;
  const order = [...others.slice(0, at), chapterId, ...others.slice(at)];
  const unchanged = moving.volumeId === volumeId && order.every((id, index) => id === current[index]);
  return unchanged ? null : order;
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
  const siblings = planSiblings(nodes, node.lineId, node.parentId);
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

/**
 * 把一个节点连同整棵子树挪到 `lineId` 那条线、`parentId` 底下，排在兄弟 `afterId` 后面（`null` = 第一个）——和后端
 * `POST /plan-nodes/{id}/move` 同一个说法（`api/writes.ts` 的 `movePlanNode`）。换线时子孙的 `lineId` 跟着换；离开的那一组、落进去
 * 的那一组都从 0 连续编号。
 *
 * 挪不了就回 `null`，一个字节都不改：节点不在、父节点不在或不在那条线上、父节点是它自己或它的子孙、`afterId` 不是新那一组里的兄弟
 * 或者就是它自己。拒绝的条件和后端那五条一一对上——前端先挡一遍，作者看见的是一句话，而不是一次 422。
 */
export function relocatePlanNode(
  nodes: readonly PlanNode[],
  nodeId: string,
  target: { lineId: string; parentId: string | null; afterId: string | null },
): PlanNode[] | null {
  const node = nodes.find((item) => item.id === nodeId);
  if (node === undefined) return null;
  const subtree = new Set<string>([nodeId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const item of nodes) {
      if (item.parentId !== null && subtree.has(item.parentId) && !subtree.has(item.id)) {
        subtree.add(item.id);
        grew = true;
      }
    }
  }
  if (target.parentId !== null) {
    if (subtree.has(target.parentId)) return null;
    const parent = nodes.find((item) => item.id === target.parentId);
    if (parent === undefined || parent.lineId !== target.lineId) return null;
  }
  const others = planSiblings(nodes, target.lineId, target.parentId).filter((item) => item.id !== nodeId);
  let at = 0;
  if (target.afterId !== null) {
    if (target.afterId === nodeId) return null;
    const after = others.findIndex((item) => item.id === target.afterId);
    if (after < 0) return null;
    at = after + 1;
  }
  const moved: PlanNode = { ...node, lineId: target.lineId, parentId: target.parentId };
  const joined = [...others.slice(0, at), moved, ...others.slice(at)];
  const relined = nodes.map((item) =>
    item.id === nodeId ? moved : subtree.has(item.id) && item.lineId !== target.lineId ? { ...item, lineId: target.lineId } : item,
  );
  const left = planSiblings(relined, node.lineId, node.parentId).filter((item) => item.id !== nodeId);
  return withSiblingOrder(withSiblingOrder(relined, node.lineId, node.parentId, left), target.lineId, target.parentId, joined);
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

  const placed = [...new Set(ids)]
    .filter((id) => timeOrder(work).rankOf.has(id))
    .sort((a, b) => pointRank(work, a) - pointRank(work, b));

  if (placed.length === 0) return null;
  return {
    derived: true,
    from: placed[0],
    to: placed[placed.length - 1],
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

/**
 * One placed time a node-level 对应时间 does not cover, and who holds it.
 * `self` is one of the node's own 对应正文 — a node with several places can
 * disagree with itself, no breakdown involved. `descendant` is the node in the
 * breakdown that actually holds the time, however deep: a grandchild is named
 * as itself rather than as the child it sits under, because that is where the
 * author has to go to change it.
 *
 * There is no separate "does it differ" flag. An entry exists only because
 * something is outside, so an empty list *is* agreement and the two halves can
 * never contradict each other.
 */
export type TimeOutsideOwn =
  | { kind: "self"; place: number; timePointId: string }
  | { kind: "descendant"; node: PlanNode; timePointId: string };

/**
 * Placed times under a node that its own 对应时间 does not cover.
 *
 * The mirror check — 「本节点指到的某一刻，没有任何子节点接手」 — was built
 * (`timeUncoveredByChildren`) and **the author withdrew it on 2026-08-28 after
 * seeing it run**: it assumes a plan tree is a strict decomposition, that once
 * a node is broken down every detail belongs to a child. The author's trees
 * are not: a node holds 对应正文 of its own alongside its children — the parent
 * keeps the opening, the children each carry on from there — so the check sat
 * on a perfectly sound structure and complained forever. Exempting leaves cut
 * most of the noise and none of the cause. Do not rebuild it: this direction
 * only asks a real question under an assumption this project does not make.
 *
 * The two that remain ask the opposite, and still hold: 「子树跨出了本节点声明
 * 的范围」 (`subtreeOutsideOwn`, spans) and 「子树落在我声明的那一点之外」
 * (here, times).
 */
export function subtreeTimeOutsideOwn(
  work: Work,
  nodeId: string,
): TimeOutsideOwn[] {
  const node = nodeById(work, nodeId);
  const ownTime = node?.timePointId;
  if (!node || !ownTime) return [];
  const outside = (id: string | null): id is string =>
    id !== null && id !== ownTime && timeOrder(work).rankOf.has(id);

  const seen = new Set<string>();
  return [
    ...node.textRefs.flatMap((ref, index) =>
      outside(ref.timePointId)
        ? [
            {
              kind: "self" as const,
              place: index + 1,
              timePointId: ref.timePointId,
            },
          ]
        : [],
    ),
    ...subtreeOf(work, node)
      .slice(1)
      .flatMap((item) =>
        [item.timePointId, ...item.textRefs.map((ref) => ref.timePointId)]
          .filter(outside)
          .flatMap((id) => {
            // One node carrying the same time on itself and on one of its
            // places is one thing to fix, so it is said once.
            const key = `${item.id}\u0000${id}`;
            if (seen.has(key)) return [];
            seen.add(key);
            return [{ kind: "descendant" as const, node: item, timePointId: id }];
          }),
      ),
  ];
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

/** 一处对应正文碰没碰到这一章（这一章在书里占的那一段槽位）：整章、只到某个节拍、跨几章的一段都算。`planNodesForChapter`、`chapterTextRefs` 共用这一条。 */
function refTouchesChapter(work: Work, ref: NarrativeSpan, span: readonly [number, number]): boolean {
  const range = spanRange(work, ref);
  return range !== null && range[0] <= span[1] && range[1] >= span[0];
}

/** Every node with a 对应正文 touching this chapter. */
export function planNodesForChapter(work: Work, chapterId: string): PlanNode[] {
  const span = narrativeOrder(work).chapterSpan.get(chapterId);
  if (!span) return [];
  return nodesOfHits(refsInRange(work, span[0], span[1]));
}

/** 这个节点自己写的对应正文里，碰到这一章的那几处（本章总览「怎么对应的」那一截）。口径同 `planNodesForChapter`。 */
export function chapterTextRefs(work: Work, node: PlanNode, chapterId: string): TextRef[] {
  const span = narrativeOrder(work).chapterSpan.get(chapterId);
  if (!span) return [];
  return node.textRefs.filter((ref) => refTouchesChapter(work, ref, span));
}

/**
 * 一处对应正文对这一章来说是怎么对应的（本章总览「故事计划 · 这一章写的是」每行后面那一截，单子 order-chapter-overview）：
 * - 两头都在这一章：有一头是整章就是「整章」；两头是同一个节拍「节拍「未拆的信」」；两个节拍「节拍「雨停」–「南市火光」」。
 * - 跨章：「第 3–4 章」（按书里的先后，号同 `chapterHeading`），哪一头落在节拍上不细说。
 */
export function chapterRefHow(work: Work, ref: NarrativeSpan, chapterId: string): string {
  if (ref.from.chapterId === chapterId && ref.to.chapterId === chapterId) {
    if (!ref.from.beatId || !ref.to.beatId) return "整章";
    const beats = work.chapters.find((chapter) => chapter.id === chapterId)?.beats ?? [];
    const title = (beatId: string) => beats.find((beat) => beat.id === beatId)?.title ?? "";
    return ref.from.beatId === ref.to.beatId
      ? `节拍「${title(ref.from.beatId)}」`
      : `节拍「${title(ref.from.beatId)}」–「${title(ref.to.beatId)}」`;
  }
  const order = narrativeOrder(work).chapterOrder;
  const [first, last] = [ref.from.chapterId, ref.to.chapterId].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  return `第 ${chapterHeading(work, first).number}–${chapterHeading(work, last).number} 章`;
}

/**
 * 章节抬头那一枚「这一章对应的故事线节点」（作者 11-14 批，单子 order-collab-layout-abcf · C）：从各节点**自己的**对应正文（`textRefs`）反查，
 * 不加新数据。口径：
 * - 一处对应正文的范围碰到这一章就算（`planNodesForChapter`）：整章、只到某个节拍、跨几章的一段（这一章在中间也算）都算；
 * - 只认节点自己写的那几处——~~父节点没写、子节点写了也算父节点~~（大纲里 `derivedTextRefs` 那种「从子树并上来」的不算）：抬头上列的是「哪几个节点
 *   明说了写在这一章」，父节点那一层由它的子节点代表；
 * - 先后：按线的先后（故事线页上线的次序），同一条线里按大纲的先后（先父后子、同层按位置）。
 */
export function chapterPlanNodes(work: Work, chapterId: string): PlanNode[] {
  const touching = new Set(planNodesForChapter(work, chapterId).map((node) => node.id));
  if (touching.size === 0) return [];
  const ordered: PlanNode[] = [];
  const walk = (nodes: readonly PlanNode[]) => {
    for (const node of nodes) {
      if (touching.has(node.id)) ordered.push(node);
      walk(childrenOf(work, node));
    }
  };
  for (const line of [...work.lines].sort((a, b) => a.position - b.position)) walk(rootNodesOf(work, line.id));
  return ordered;
}

/** 「主线 · 1 沈砚入巡夜司」——章节抬头那一枚上一个节点怎么写：线名 · 大纲编号 + 节点名（同 `planNodeNumberLabel` 再接名字）。 */
export function chapterPlanNodeLabel(work: Work, nodeId: string): string {
  const node = nodeById(work, nodeId);
  if (node === undefined) return "";
  const title = node.title.trim() === "" ? "未命名节点" : node.title;
  return `${planNodeNumberLabel(work, nodeId)} ${title}`;
}

/**
 * 有一处对应正文的起点或终点**就落在这一拍上**的计划节点（作者 10-25 删节拍：问一句之前数它）。只认端点上写着这一拍（`from.beatId` /
 * `to.beatId`），不认「这一拍落在某段对应正文的中间」：删掉中间那一拍，那一段的两头还在，照样找得到；端点上那一拍删了，那一处就找不到起点 / 终点了。
 * 一个节点几处都指着它，算一个。
 */
export function planNodesAnchoredAtBeat(work: Work, beatId: string): PlanNode[] {
  return work.nodes.filter((node) => node.textRefs.some((ref) => ref.from.beatId === beatId || ref.to.beatId === beatId));
}

/** Every node whose 对应正文 covers this exact position, deepest last. */
export function planNodesAt(work: Work, point: NarrativePoint): PlanNode[] {
  return nodesOfHits(refsCovering(work, point));
}

/**
 * A descendant that reaches outside every span the node itself owns, together
 * with the spans that do. Named the same way as `TimeOutsideOwn`: the node
 * holding the ref, however deep, and no entry without spans to show — so an
 * empty list is the whole answer to "is anything outside".
 */
export type OutsideOwn = { node: PlanNode; spans: NarrativeSpan[] };

/** Descendants whose 对应正文 extend beyond every span owned by a node. */
export function subtreeOutsideOwn(
  work: Work,
  nodeId: string,
): OutsideOwn[] {
  const node = nodeById(work, nodeId);
  if (!node || node.textRefs.length === 0) return [];
  const ownRanges = node.textRefs.flatMap((ref) => {
    const range = spanRange(work, ref);
    return range ? [range] : [];
  });
  return subtreeOf(work, node)
    .slice(1)
    .flatMap((item) => {
      const spans = item.textRefs
        .filter((ref) => {
          const range = spanRange(work, ref);
          return (
            range !== null &&
            !ownRanges.some(([start, end]) => start <= range[0] && end >= range[1])
          );
        })
        .map(({ from, to }): NarrativeSpan => ({ from, to }));
      return spans.length > 0 ? [{ node: item, spans }] : [];
    });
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

/**
 * What a tensed card says at a given story time. Shared by concepts and
 * relations — the mechanism exists once, not once per card kind.
 *
 * All ordering goes through `pointRank`, so it follows the timeline tree and
 * there is nothing to keep in sync when the author rearranges it.
 */
export function project(
  work: Work,
  card: Tensed,
  timeId: string | null,
): Projection {
  const standing = standingAt(work, card, timeId);
  if (standing !== "active") return { state: standing };

  const { text, asOf } = versionAt(work, card, timeId);
  return { state: "active", text, asOf };
}

/**
 * Whether a card is on stage at a moment — the existence-range half of
 * `project()`, without the lookup.
 *
 * The range is closed on both ends: 早于 `existsFrom` does not include
 * `existsFrom` itself, 晚于 `existsUntil` does not include `existsUntil`
 * itself. A version written at the moment the card appears still counts.
 *
 * This is also the whole of 「这一版还能不能读」: **a version is unusable
 * exactly when the card does not stand at the moment it was written at**, i.e.
 * `standingAt(work, card, 该版本的时间点) !== "active"`. Narrowing the range
 * therefore silences the versions that fall outside it and widening it brings
 * them back, with nothing stored and nothing to keep in sync.
 *
 * It exists as its own function only so that `versionAt` can ask the question
 * without `project` asking it back — there is still one range comparison in
 * the app, and this is it. Comparing time points anywhere else would let the
 * same card be active by one answer and unusable by another.
 */
export function standingAt(
  work: Work,
  card: Tensed,
  timeId: string | null,
): Projection["state"] {
  const now = pointRank(work, timeId);
  if (card.existsFrom && now < pointRank(work, card.existsFrom)) {
    return "not-yet";
  }
  if (card.existsUntil && now > pointRank(work, card.existsUntil)) {
    return "ended";
  }
  return "active";
}

/**
 * The words in force at a moment, and which moment they were written at —
 * ignoring whether the card exists *then*.
 *
 * The editor needs that much: an author viewing a card outside its existence
 * range still has to see and edit what it says, otherwise setting the range
 * wrong once would lock the card shut.
 *
 * What it does not ignore is whether each *candidate version* was written at a
 * moment the card stands at. A version outside the range is not deleted —
 * nothing about the card changes — it simply stops being an answer, and comes
 * back the moment the range is widened again. When every version is silenced
 * this way the card falls back to 初始描述, which is bound to no moment and so
 * can never fall outside anything.
 */
export function versionAt(
  work: Work,
  card: Tensed,
  timeId: string | null,
): { text: string; asOf: string | null } {
  const latest = latestVersionKey(work, card, timeId, Object.keys(card.snapshots));
  return latest !== null
    ? { text: card.snapshots[latest], asOf: latest }
    : { text: card.description, asOf: null };
}

/**
 * `keys`（写过东西的那几个时间点）里，按 `timeId` 那一刻读该用哪一个：那一刻之前（含）最近的、且卡在那一刻在场的；都没有回 `null`
 * （用「最初那一份」）。
 *
 * **描述快照和字段值共用这一条**（作者 10-10，C2）：描述整段取一次（`versionAt`），字段值每个字段各自取一次（`fieldValuesAt`）——同一张卡
 * 同一刻，两样东西不会一个按这套判、一个按那套判。后端 `projection.latest_version_key` 同一条，合同 `contracts/projection-golden.json`。
 */
export function latestVersionKey(
  work: Work,
  card: Tensed,
  timeId: string | null,
  keys: Iterable<string>,
): string | null {
  const now = pointRank(work, timeId);
  const { rankOf } = timeOrder(work);
  const latest = [...keys]
    // A snapshot keyed on a deleted time point can never be found again. It is
    // inert rather than an error, so it is skipped instead of throwing.
    .filter((id) => rankOf.has(id) && rankOf.get(id)! <= now)
    .filter((id) => standingAt(work, card, id) === "active")
    .sort((a, b) => rankOf.get(a)! - rankOf.get(b)!)
    .pop();
  return latest ?? null;
}

/** `fieldValues[字段 id]` 里「最初那一份」的键（后端 `card_field_value.time_point_id` 也是空串）。 */
export const INITIAL_VALUE_KEY = "";

/**
 * 一个字段在 `timeId` 那一刻的值：`written` 是写过没有，`asOf` 是从哪个时间点起（`null` = 最初那一份）。没写过 `value` 是 `null`。
 */
export function fieldValueAt(
  work: Work,
  card: Tensed & Partial<Fielded>,
  fieldId: string,
  timeId: string | null,
): { written: boolean; value: FieldValue; asOf: string | null } {
  const history = card.fieldValues?.[fieldId] ?? {};
  const latest = latestVersionKey(work, card, timeId, Object.keys(history).filter((key) => key !== INITIAL_VALUE_KEY));
  if (latest !== null) return { written: true, value: history[latest], asOf: latest };
  if (INITIAL_VALUE_KEY in history) return { written: true, value: history[INITIAL_VALUE_KEY], asOf: null };
  return { written: false, value: null, asOf: null };
}

/**
 * 卡在 `timeId` 那一刻、`fields`（它分类里的字段表）每一格的值：**每个字段各自**取那一刻之前（含）最近的一次（`latestVersionKey`，同
 * 描述快照），都没有就取最初那一份，再没有就是这一类的空值（任意值 `""`、单选 `null`、多选 `[]`）。后端 `projection.field_values_at`。
 */
export function fieldValuesAt(
  work: Work,
  card: Tensed & Partial<Fielded>,
  fields: readonly Pick<FieldDef, "id" | "type">[],
  timeId: string | null,
): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  for (const field of fields) {
    const found = fieldValueAt(work, card, field.id, timeId);
    values[field.id] = found.written ? found.value : field.type === "text" ? "" : field.type === "multi" ? [] : null;
  }
  return values;
}

/** Convenience for the setting page, which always renders something. */
export function conceptText(
  work: Work,
  concept: Concept,
  timeId: string | null,
): string {
  const projected = project(work, concept, timeId);
  return projected.state === "active" ? projected.text : concept.description;
}

/**
 * Who a tensed card is, apart from what it says at any one moment. Concepts and
 * relations answer this the same way, which is what lets one lookup serve both.
 */
export type CardIdentity = {
  id: string;
  kind: "concept" | "relation";
  /** 「沈砚」 / 「沈砚 →怀疑→ 程录事」 — the name the author reads it by. */
  label: string;
  /** The author's own word for the sort of card: 人物, 物件, 怀疑, 隶属. */
  type: string;
};

export type TensedCard = CardIdentity & { card: Tensed & Fielded };

/** A card looked up by id, as of a moment. `missing` is not a failure state. */
export type ProjectedCard =
  | { state: "missing"; id: string }
  | (CardIdentity & Projection);

/** One tensed card by id, whichever kind it is. */
export function tensedCardById(work: Work, id: string): TensedCard | undefined {
  return tensedCards(work).find((entry) => entry.id === id);
}

/**
 * What one card says at a moment, found by id.
 *
 * `project()` takes the card object because everything on the world page
 * already holds one. A tool call does not: an agent asking 查设定「程录事」 has
 * an id and nothing else, so the lookup belongs inside the unit — and
 * 「找不到这张卡」 has to be tellable from 「找到了但此刻不成立」.
 *
 * Projection semantics are not restated here. This is `project()` plus a lookup
 * plus the card's name, so the two cannot drift.
 *
 * A `not-yet` or `ended` card deliberately carries no text, and that absence is
 * the guard: an agent asking about someone who has not appeared is told they
 * have not appeared, rather than handed their future description.
 */
export function projectCard(
  work: Work,
  cardId: string,
  atTimeId: string | null,
): ProjectedCard {
  const found = tensedCardById(work, cardId);
  if (!found) return { state: "missing", id: cardId };

  const { card, ...identity } = found;
  const projected = project(work, card, atTimeId);
  return projected.state === "active"
    ? { ...identity, state: "active", text: projected.text, asOf: projected.asOf }
    : { ...identity, state: projected.state };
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
  /** One sentence the author can read, e.g. 「来自计划节点 2.2「青绫私信」」. */
  source: string;
  /** The plan node the answer came from, when one did. Drives colour-by-source. */
  sourceNodeId?: string;
  /** Non-empty when the explicit tier was skipped because it disagreed. */
  conflicts?: StoryTimeConflict[];
};

type RefHit = {
  node: PlanNode;
  ref: TextRef;
  precision: "beat" | "chapter";
};

// 全书每个位置都可能要查对应正文（沿用时间、年表）。同一份书只展开一次范围，
// 跨很多章的引用也只存一份。按起点排序，中间一项记下这段子树最远的终点，
// 查询时整段跳过完全在左边或右边的引用。结果恢复节点及引用原序，保留冲突提示顺序。
type IndexedRef = RefHit & { start: number; end: number; ordinal: number; maxEnd: number };
const refIndexes = new WeakMap<Work, IndexedRef[]>();

function refIndex(work: Work): IndexedRef[] {
  const cached = refIndexes.get(work);
  if (cached) return cached;
  const rows: IndexedRef[] = [];
  for (const node of work.nodes) {
    for (const ref of node.textRefs) {
      const range = spanRange(work, ref);
      if (!range) continue;
      rows.push({
        node, ref, precision: refPrecision(ref), ordinal: rows.length,
        start: range[0], end: range[1], maxEnd: range[1],
      });
    }
  }
  rows.sort((a, b) => a.start - b.start);
  function measure(lo: number, hi: number): number {
    if (lo >= hi) return -1;
    const mid = Math.floor((lo + hi) / 2);
    const row = rows[mid];
    row.maxEnd = Math.max(row.end, measure(lo, mid), measure(mid + 1, hi));
    return row.maxEnd;
  }
  measure(0, rows.length);
  refIndexes.set(work, rows);
  return rows;
}

function refsInRange(work: Work, start: number, end: number): RefHit[] {
  const rows = refIndex(work);
  const hits: IndexedRef[] = [];
  function visit(lo: number, hi: number) {
    if (lo >= hi || rows[lo].start > end) return;
    const mid = Math.floor((lo + hi) / 2);
    const row = rows[mid];
    if (row.maxEnd < start) return;
    visit(lo, mid);
    if (row.start <= end && row.end >= start) hits.push(row);
    visit(mid + 1, hi);
  }
  visit(0, rows.length);
  return hits.sort((a, b) => a.ordinal - b.ordinal);
}

function refsCovering(work: Work, at: NarrativePoint): RefHit[] {
  const slot = narrativeIndex(work, at);
  return slot < 0 ? [] : refsInRange(work, slot, slot);
}

function nodesOfHits(hits: RefHit[]): PlanNode[] {
  return [...new Set(hits.map((hit) => hit.node))];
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
function explicitAt(covering: RefHit[]): TierPick {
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
    // 「沿用X」这一句里没有别处画号（`VariantAWrite.tsx:1058` 就印 `derived.source`
    // 一行），所以号得拼在这里边——走 `chapterLabel`，顺带拿到空名兜底。
    //
    // 提到 `points.forEach` 外面是有意的：`chapterLabel` 里那次 `chapters.find` 是
    // O(章数)，留在里层就变成「每个节拍扫一遍全书」，正是这个函数上面那段注释要躲开
    // 的那个 O(n²)。
    const heading = chapterLabel(work, chapter.id);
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
        ? `${heading} · ${
            chapter.beats.find((beat) => beat.id === point.beatId)?.title ?? ""
          }`
        : heading;
      const covering = refsCovering(work, point);
      const explicit = explicitAt(covering);
      if (explicit.kind === "hit") {
        resolved[slot] = explicit.timePointId;
        return;
      }
      if (explicit.kind === "conflict") return;
      if (chapter.timePointId) {
        resolved[slot] = chapter.timePointId;
        return;
      }
      const inherited = inheritedFrom(work, covering);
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
 * 「2.2「青绫私信」」 — how a node is named *inside a sentence*.
 *
 * A label owns an element of its own, so the layout gives it edges and it stays
 * bare. Dropped into running text it has none: the author's own title runs into
 * the verb that follows it, and a title with a space or a `·` in it stops being
 * one thing. So a mention brackets the title and leaves the number outside,
 * where it reads as the address it is.
 *
 * Deliberately not folded into `nodeLabel`: two occasions, two functions. The
 * bracket travelled through three rounds of review precisely because every
 * caller shaped its own sentence.
 */
export function nodeMention(work: Work, nodeId: string): string {
  const node = nodeById(work, nodeId);
  if (!node) return "已失效的节点";
  const number = nodeNumber(work, nodeId);
  return number ? `${number}「${node.title}」` : `「${node.title}」`;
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

  const covering = refsCovering(work, at);
  const explicit = explicitAt(covering);
  if (explicit.kind === "hit") {
    return {
      id: explicit.timePointId,
      title: timeTitle(work, explicit.timePointId),
      tier: "explicit",
      source: `来自计划节点 ${nodeMention(work, explicit.hits[0].node.id)}`,
      sourceNodeId: explicit.hits[0].node.id,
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

  const inherited = inheritedFrom(work, covering);
  if (conflicts.length === 0 && inherited.kind === "hit") {
    return {
      id: inherited.timePointId,
      title: timeTitle(work, inherited.timePointId),
      tier: "inherited",
      source: `继承自计划节点 ${nodeMention(work, inherited.hits[0].node.id)}`,
      sourceNodeId: inherited.hits[0].node.id,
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

/** One plan node the caret could belong to, and the moment it puts it at. */
export type PlanNodeChoice = { nodeId: string; timePointId: string | null };

/**
 * Which plan node the passage under the caret belongs to.
 *
 * The answer is already computed: `currentStoryTime` had to decide where the
 * time came from, and it hands back either the node it took it from or the
 * marks that disagreed. This only reads that decision — a second walk over
 * `textRefs` would be a second opinion, and the two would drift.
 *
 * `several` is the case worth naming: two nodes cover this passage and put it
 * at different moments, so there is no answer to drill to, only a question to
 * put to the author.
 */
export type PlanNodeAtCaret =
  | { kind: "one"; nodeId: string }
  | { kind: "several"; choices: PlanNodeChoice[] }
  | { kind: "none" };

export function planNodeAtCaret(
  work: Work,
  at: NarrativePoint,
): PlanNodeAtCaret {
  const now = currentStoryTime(work, at);

  // One node marked twice with two moments is a contradiction about *time*,
  // not about which node this passage belongs to — so it collapses to that
  // node rather than opening a picker with a single row in it.
  const choices: PlanNodeChoice[] = [];
  (now.conflicts ?? []).forEach((conflict) => {
    if (choices.some((choice) => choice.nodeId === conflict.nodeId)) return;
    choices.push({
      nodeId: conflict.nodeId,
      timePointId: conflict.timePointId,
    });
  });
  if (choices.length > 1) return { kind: "several", choices };
  if (choices.length === 1) return { kind: "one", nodeId: choices[0].nodeId };

  return now.sourceNodeId
    ? { kind: "one", nodeId: now.sourceNodeId }
    : { kind: "none" };
}

/**
 * 一组章，和认领它们的那个卷。
 *
 * `volume` 是 null 的那一桶就是「未分卷」——**它是一个虚构的分组，不是一个卷**。
 * 它没有 id、没有卷纲，也没有一个「去改这一卷的卷纲」的地方可以跳。把它写成一个
 * `title` 是 "未分卷" 的假卷，调用方就得靠比字符串来认它，而作者完全可以把一个真
 * 的卷取名叫「未分卷」。所以这件事写在类型上，不写在标题上。
 */
/**
 * 「未分卷」这四个字，**屏幕上只有这一处出处**。
 *
 * 它是一个**显示用的说法**，不是身份：认不认领得看 `VolumeBucket.volume === null`，
 * 而不是比这个串（上面那段说的就是这件事——作者完全可以把一个真的卷取名叫「未分卷」）。
 *
 * 提成常量是 2026-09-20 的事：正文抬头那一行漏了「没有卷」这一支，画出来是「· 第1章」
 * （空卷名 + 一根挂在半空的点）。补那一处的时候另造一个词的话，屏幕上就会有两种说法，
 * 而作者原话是「未分卷的话应该显示 未分卷·第1章」——用的正是侧栏那一组的名字。
 */
export const UNVOLUMED_TITLE = "未分卷";

export type VolumeBucket = {
  /** `null` 就是「未分卷」那一桶。 */
  volume: Volume | null;
  /** React key。真卷用卷 id；「未分卷」只有一桶，用一个固定串。 */
  key: string;
  title: string;
  chapters: Chapter[];
};

/**
 * 按卷分组，末尾多一个「未分卷」桶（岔路 B-甲）。
 *
 * 第一章落在 `volumeId: null`——空包里一个卷都没有，为了建第一章先逼作者建一个
 * 卷，是在开工的门槛上再加一层。而只画 `volumes.map` 的树，认领不到卷的章**一章
 * 都不显示**：建出来了，屏幕上没有。
 *
 * 判定和顺序照 `buildNarrativeOrder`——`volumeId` 是 null，**或者**指着一个这个包里
 * 没有的卷，都算不认领；这类章排在所有卷之后。桶是空的就不出现。
 *
 * 创作页那棵卷与章树和计划页的「卷与章」那一格都问这件事，而它们必须给出同一个
 * 答案：两边各写一份，迟早有一边先学会「未分卷也有卷纲」。
 */
export function volumeBuckets(work: Work): VolumeBucket[] {
  const groups = new Map(work.volumes.map((volume) => [volume.id, [] as Chapter[]]));
  const orphans: Chapter[] = [];
  for (const chapter of work.chapters) {
    const group = chapter.volumeId === null ? undefined : groups.get(chapter.volumeId);
    (group ?? orphans).push(chapter);
  }
  return [
    ...work.volumes.map((volume) => ({
      volume,
      key: volume.id,
      title: volume.title,
      chapters: groups.get(volume.id)!,
    })),
    ...(orphans.length === 0
      ? []
      : [
          {
            volume: null,
            key: UNVOLUMED_TITLE,
            title: UNVOLUMED_TITLE,
            chapters: orphans,
          },
        ]),
  ];
}

/**
 * 一行章目的两半：号，和名字。
 *
 * **号只有位置这一个来源**——它在书里排第几（`narrativeOrder` 的 `chapterOrder`），
 * 章名一个字都不参与。作者 2026-09-10 的裁决：「就不允许章名写第几章。直接替章名做
 * 主。」号从此是系统管的一个派生字段，不再是作者写在 `chapter.title` 前面的一截约
 * 定，所以这里既不去读标题里的系统编号前缀、也不去剥它：`name` 就是 `chapter.title`
 * 原样。~~从前是「作者写的号优先，没写才退回位置」~~，那条规则连同它读中文数字的那
 * 个 `chineseNumeral` 一起删了——号有两个来源，就一定有两个对不上的时候。
 *
 * 章名里的号由**写入那一侧**挡：入口都过 `normalizeChapterTitle`，敲进来的号在存下
 * 去之前就剥掉；后端 schema migration 5 再把已经落盘的七种旧编号统一洗掉。
 *
 * `number` 是空串的那一支**契约不变**：这一章不在这个 `work` 里，编不出号。
 * `VariantAWrite.tsx` 那边靠它决定「号是空串就整行不画」。
 */
/**
 * 按 id 找章，每一份 `chapters` 建一次表（EXP-BATCH2 单 5 · M4）：~~`work.chapters.find`~~——章树每一行、协作栏每一处章名都问一次，310 章的书上
 * 画一次章树就是 310 × 310 次比较。同一个 id 出现两次（不该有）时认头一个，同 `find`。键是那个数组本身：换一份章（新建、改名、挪）就是新的一份。
 */
const chapterIndexes = new WeakMap<readonly Chapter[], Map<string, Chapter>>();
function chapterIndexOf(chapters: readonly Chapter[]): Map<string, Chapter> {
  const known = chapterIndexes.get(chapters);
  if (known !== undefined) return known;
  const byId = new Map<string, Chapter>();
  for (const chapter of chapters) if (!byId.has(chapter.id)) byId.set(chapter.id, chapter);
  chapterIndexes.set(chapters, byId);
  return byId;
}

export function chapterHeading(
  work: Work,
  id: string,
): { number: string; name: string } {
  const chapter = chapterIndexOf(work.chapters).get(id);
  if (chapter === undefined) return { number: "", name: "已失效的章" };
  const ordinal = narrativeOrder(work).chapterOrder.get(id);
  return {
    number: ordinal === undefined ? "" : String(ordinal + 1),
    name: chapter.title,
  };
}

/**
 * 号认半角/全角阿拉伯数字和中文数字，单位认 `章回节话篇部集` 七种。
 *
 * 单位后必须是空白、标点或行尾；否定预查会把紧跟汉字、字母或数字的形状留下，所以
 * 「第三节课」是完整章名，不会被静默吃成「课」。全角数字、`万` 和号内空白也都得认。
 *
 * 单位集与否定预查字符集必须和后端 `storage.py` 那一份逐字相同。数字集里 `〇零` 和
 * 后端的 `零〇` 只是集合顺序不同；真正少一个字符，两侧就在同一条输入上给出两个答案。
 */
const CHAPTER_NUMBER_PREFIX =
  /^第\s*[0-9０-９〇零一二两三四五六七八九十百千万]+\s*[章回节话篇部集](?![0-9０-９A-Za-zＡ-Ｚａ-ｚ一-鿿㐀-䶿])/;

/**
 * 号和名字之间那一截：空白（含全角空格）、冒号、点、顿号、间隔号、各种横杠。
 *
 * 横杠有三个：半角 `-`、破折号 `—`、以及全角 `－`（U+FF0D）。全角那个同样是照后端
 * 补的——中文输入法下敲出来的横杠默认就是它。
 */
const CHAPTER_NUMBER_TAIL = /^[\s:：.．、·\-—－_]+/;

/**
 * 作者敲进来的章名，剥掉开头那截「第X章/回/节/话/篇/部/集」。
 *
 * 号归系统管（见 `chapterHeading`），所以章名里不许再有号——作者敲了也直接替他剥掉，
 * **不提示、不拦**（作者 2026-09-10：「就不允许章名写第几章。直接替章名做主。」）。
 *
 * 剥完还要把跟在号后面的空白和分隔符一起去掉，否则「第3章·南市」会剩下「·南市」。
 * 认号只认数字，不认 `.+?`；单位后还必须留出空白、标点或行尾。「第三节课」里的
 * 「节」是词的一半，不是号，不能把章名静默吃成「课」。
 *
 * **剥完可能是空串**（作者只敲了「第三章」或「第三回」），这是合法返回值，怎么办由调用方决定：
 * `renameChapter` 空串就当没改，`createChapter` 原样传下去（见各自那头）。
 *
 * 另一份在 `backend/`，用例表是 `contracts/chapter-title-cases.json`。
 *
 * ~~2026-09-10 手工把那张表的九条喂给这个函数，九条全对，所以两边对得上。~~ 那张表
 * 照不出分歧：同一天把这两个正则抠成脚本、和后端那个函数对跑十三条输入，**岔了六
 * 条**，而表里那九条两边都过。三条是这边少认（「万」、号里的空白、全角横杠 `－`），
 * 已在这一轮补齐；另三条（`第三章<TAB>火班`、`第3章 tavern`、`第3章 t恤`）是后端把
 * 字符串里的 `\t` 写成了字面的反斜杠加字母 t，这边本来就是对的，由后端去修。表跟着
 * 当时扩到十五条；本轮加入七种单位与词内边界后，合同表扩到三十二条。
 *
 * ~~补齐之后仍然**没有任何测试在读那张表**，接上去是另一单的事——也就是说两边对得上
 * 靠的还是人核过一次，不是闸门守着。这一段的规则改了、表改了，都不会有东西红。~~
 * 那一单做完了：`frontend/src/model.test.ts` 逐条读那张表喂这个函数，后端那一份是
 * `backend/tests/test_manuscript.py`。**改这一段的规则、改后端那份、或者改表，三者
 * 任动其一都会红**——两边对得上从此是闸门守着，不再靠人核过一次。
 */
export function normalizeChapterTitle(raw: string): string {
  const trimmed = raw.trim();
  const prefix = CHAPTER_NUMBER_PREFIX.exec(trimmed);
  if (prefix === null) return trimmed;
  return trimmed.slice(prefix[0].length).replace(CHAPTER_NUMBER_TAIL, "");
}

/**
 * 还没起名的章在屏幕上叫什么。
 *
 * 作者 2026-09-10 从三个选项（「第1章 未命名」／拿正文第一句当名字／把「第一章」原
 * 样留作章名）里挑的就是这一个，**别再发明第二个兜底词**。
 *
 * 建章的默认名也是它，2026-10-05 起这一句才名副其实：~~空书引导那颗「建第一章」建出来叫「新的一章」~~（第二个兜底词，
 * 只有它一处在用）——作者 10-05 同意它和「＋ 添加章」一样，建「未命名」、在左栏那一行改名（`VariantAWrite.tsx` 的
 * `createUnnamedChapterIn`）。「＋ 添加章」10-04 起就是这样。
 *
 * 是个常量而不是各处写一遍那三个字：屏幕上有两种画法——号和名同一格的走
 * `chapterLabel`，号已经单独占一格的（创作页侧栏、正文抬头）只补名字这一半。两种画
 * 法要说同一个词，而「改一处漏三处」在这一族里已经发生过一次。
 */
export const UNNAMED_CHAPTER = "未命名";

/** 一个字都没写的笔记叫什么（N2，同 Apple Notes 的「新备忘录」）。 */
export const UNTITLED_NOTE = "新笔记";

/**
 * 一张笔记叫什么（N2，作者 09-29：「参考 Apple Notes」）：**正文第一行非空的字**——笔记没有单独的标题，写第一行就是在起名。
 * 空笔记叫「新笔记」。目录那一行、标签名、上下文里那一行、写入失败横条都读这一份，改一处不漏三处。
 */
export function noteTitle(body: string): string {
  return body.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? UNTITLED_NOTE;
}

/**
 * 一章的节拍**按它们在正文里的起点**排，最早的在前（作者 2026-09-27：「章节下的节拍显示顺序调整，永远按照正文中的顺序显示，最早的
 * 文本区域显示第一个节拍，最晚的显示最后一个」）。没有范围的（起了名还没落笔）排在最后，彼此照原来的先后（`position`）。起点相同
 * 的（不该有，范围不许叠）也照 `position`，好让次序每次都一样。
 *
 * **只管次序**：存下的 `position` 一个都不动。
 *
 * ~~叙事次序（`buildNarrativeOrder`——登场 / 退场、此刻这些「谁先谁后」的比较）和挑位置的那棵选择树（`pickers.ts`）照旧按
 * `position`~~：调度员 09-27 定了一起换——节拍就是正文里的一段，先后以正文为准。现在列节拍的地方（左侧树、上下文、写作说明）、
 * 叙事次序、挑位置的选择树、时间线的叙事轴都走这一个函数，**别在别处再抄一份比较**：选择树列出来的先后和比较用的先后必须是同一个，
 * 作者挑的「从这一拍到那一拍」才和比较对得上。
 *
 * 删线那句里「登场 / 退场」说错了：卡的登场 / 退场挂在**时间点**上（`pointRank` / `standingAt`），和节拍的先后无关。叙事次序
 * 管的是计划节点的正文引用盖不盖得住某一处（`spanCovers`——光标所在处的此刻、沿用的时间点）、时间线叙事轴上的落点和编年里引用的先后。
 */
export function beatsInTextOrder<T extends Pick<Beat, "position" | "range">>(beats: readonly T[]): T[] {
  return [...beats].sort((a, b) => {
    const left = a.range?.start ?? null;
    const right = b.range?.start ?? null;
    if (left !== null && right !== null && left !== right) return left - right;
    if (left !== null && right === null) return -1;
    if (left === null && right !== null) return 1;
    return a.position - b.position;
  });
}

/**
 * 一章写成一行字：「第3章 青绫纸」。
 *
 * 号和名是两个字段（`chapterHeading`），屏幕上大多数地方也是分开画的——侧栏一行两
 * 格、抬头两行。但有些地方只有一行的位置：`spanLabel` 拼在句子里，「本章历史」那行
 * 小字，上下文清单的条目。**这一句怎么拼只该有一份**，否则「空号省掉」「空名补成
 * 「未命名」」这两条规矩要在四个地方各写一遍，改一处漏三处。
 *
 * 两条边界都在这里定死：
 *
 *  - **号是空的就整段省掉**，不印「第章」。号只有在这一章不在书里（`chapterOrder`
 *    取不到）时才是空的。
 *  - **名是空的补成「未命名」**，不留一段空白。作者只敲了「第三章」的时候，剥完就
 *    是空名（`normalizeChapterTitle`），这不是坏数据，是还没起名。
 *
 * 章本身不在书里时 `chapterHeading` 交回的是「已失效的章」，这里原样透出去。
 */
export function chapterLabel(work: Work, id: string): string {
  const { number, name } = chapterHeading(work, id);
  return [
    number === "" ? "" : `第${number}章`,
    name === "" ? UNNAMED_CHAPTER : name,
  ]
    .filter((part) => part !== "")
    .join(" ");
}

/** Author-facing label for a span, e.g. "第3章 青绫纸 · 未拆的信". */
export function spanLabel(work: Work, span: NarrativeSpan): string {
  const label = (point: NarrativePoint) => {
    // 章那一截连号一起（`chapterLabel`）。~~从前这里拼的是 `chapter.title` 原样~~，
    // 号是搭着标题的便车来的；号归系统管之后标题里没有号了，不走这个函数的话这里
    // 会变成光秃秃一个「青绫纸 · 未拆的信」。
    const heading = chapterLabel(work, point.chapterId);
    const chapter = work.chapters.find((item) => item.id === point.chapterId);
    if (chapter === undefined || !point.beatId) return heading;
    const beat = chapter.beats.find((item) => item.id === point.beatId);
    return beat ? `${heading} · ${beat.title}` : heading;
  };
  return isSinglePoint(span)
    ? label(span.from)
    : `${label(span.from)} – ${label(span.to)}`;
}

/**
 * 「「第2章 名册 · 旧档」」 — how a stretch of text is named *inside a
 * sentence*, the same split `nodeMention` makes against `nodeLabel`: a label
 * owns an element and gets its edges from the layout, a mention has to carry
 * its own. The whole label goes inside one pair of brackets, a range included
 * — `「第2章 名册 – 第4章 南市」` is one place named once, not two.
 *
 * 号这件事 2026-09-10 翻过一次，这里跟着改口：**章号是系统管的一个派生字段**，就是
 * 它在书里排第几（`chapterHeading`），不再是作者写在 `chapter.title` 里的一截约定；
 * 章名里从此不许有号，写入的入口都过 `normalizeChapterTitle` 剥掉。~~写入那三个入
 * 口~~——「三个」在**前端**是数不出来的，那多半数的是后端那一侧。数得出来的说法：
 *
 * - **前端两处**：`session.tsx:2391`（`createChapter`）、`session.tsx:2568`
 *   （`renameChapter`）。（`VariantAWrite.tsx:3855` 那句是**注释**，说的是「上游已
 *   经剥过了，这里不用剥第二遍」，不是入口，别数进去。）
 * - **后端另有三处**：`manuscript.py:104`（新建）、`manuscript.py:356`（改名）、
 *   `txt_import.py:80`（导入）。
 *
 *   （这几个行号 2026-09-12 重对过一遍：原来写的是 `session.tsx:2286 / 2405`、
 *   `VariantAWrite.tsx:3522`、`manuscript.py:96 / 333`，前端三个和后端两个都已经漂走了；
 *   `txt_import.py:80` 没漂。行号是会漂的，函数名才是认它们的凭据。）
 *
 * 已经落盘的旧数据由后端 schema migration 5 洗（`storage.py` 的
 * `_renormalize_chapter_titles`），那是迁移，不是入口，别数进上面任何一栏。
 *
 * ~~从前这里
 * 写着「一章没有号这个字段，号是标题里的约定，而约定不是拿来解析的」~~——那是裁决
 * 之前的说法，今天每一句都不成立了。
 *
 * 所以 `spanLabel` 也跟着改了走法：它现在拼 `chapterLabel`，号从 `chapterHeading`
 * 取位置算。~~从前它拼的是 `chapter.title` 原样~~，号是搭标题的便车来的——标题洗干
 * 净之后那条路会给出「青绫纸 · 未拆的信」，一个号都没有。
 *
 * 注意句子里的号从此是**阿拉伯数字**：「第3章 青绫纸 · 未拆的信」，不是「第三章」。
 * 号是算出来的，算出来的是数；要中文数字就得再挑一套读法（十一 / 一十一），那是显
 * 示层的事，不该藏在一个拼字符串的函数里。
 *
 * One line, and staying its own function: the label/mention split still holds,
 * and whether `spanLabel` keeps the spaces around its `·` is still open. If
 * that tightens, it tightens here rather than in every sentence.
 */
export function spanMention(work: Work, span: NarrativeSpan): string {
  return `「${spanLabel(work, span)}」`;
}

export const surfaces: { id: Surface; label: string }[] = [
  { id: "write", label: "创作" },
  { id: "plan", label: "故事计划" },
  { id: "world", label: "世界观" },
];

export const worldPanes: { id: WorldPane; label: string }[] = [
  { id: "setting", label: "设定" },
  { id: "material", label: "参考资料" },
];

export const contextTone: Record<ContextItem["kind"], string> = {
  focus: "焦点",
  neighbor: "邻近",
  retrieval: "全书",
  setting: "设定",
  material: "参考资料",
  plan: "计划",
};

// ---------------------------------------------------------------------------
// Timeline tree edits
// ---------------------------------------------------------------------------

/** 时间轴上同一个上级底下的那一组，按 `position` 排好。导出理由同 `planSiblings`。 */
export function timeSiblings(
  nodes: readonly TimeNode[],
  parentId: string | null,
): TimeNode[] {
  return nodes
    .filter((node) => node.parentId === parentId)
    .sort((a, b) => a.position - b.position);
}

/** Rewrites one sibling group so positions run 0,1,2… in the given order. 导出理由同 `withSiblingOrder`。 */
export function withTimeOrderApplied(
  nodes: readonly TimeNode[],
  parentId: string | null,
  ordered: readonly TimeNode[],
): TimeNode[] {
  const positions = new Map(ordered.map((node, index) => [node.id, index]));
  return nodes.map((node) => {
    if (node.parentId !== parentId) return node;
    const position = positions.get(node.id);
    return position === undefined || position === node.position
      ? node
      : { ...node, position };
  });
}

export function insertTimeNodeAt(
  nodes: readonly TimeNode[],
  node: TimeNode,
  position: number,
): TimeNode[] {
  const siblings = timeSiblings(nodes, node.parentId);
  const target = Math.max(0, Math.min(position, siblings.length));
  const inserted = { ...node, position: target };
  siblings.splice(target, 0, inserted);
  return [...withTimeOrderApplied(nodes, node.parentId, siblings), inserted];
}

/** Ids of a node and everything under it. */
export function timeSubtreeIds(
  nodes: readonly TimeNode[],
  rootId: string,
): Set<string> {
  const ids = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    nodes.forEach((node) => {
      if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) {
        ids.add(node.id);
        grew = true;
      }
    });
  }
  return ids;
}

/**
 * Moves a node, possibly to a different parent — which is what makes dragging
 * into a folder work. Dropping a folder inside its own subtree would detach
 * that subtree from the root and lose it from the order, so it is refused.
 */
export function moveTimeNode(
  nodes: readonly TimeNode[],
  nodeId: string,
  targetParentId: string | null,
  targetPosition: number,
): TimeNode[] {
  const node = nodes.find((item) => item.id === nodeId);
  if (!node) return [...nodes];
  if (targetParentId !== null) {
    const parent = nodes.find((item) => item.id === targetParentId);
    if (!parent || parent.kind !== "folder") return [...nodes];
    if (timeSubtreeIds(nodes, nodeId).has(targetParentId)) return [...nodes];
  }

  const detached = nodes.filter((item) => item.id !== nodeId);
  const sameParent = node.parentId === targetParentId;
  const siblings = timeSiblings(detached, targetParentId);
  // Measured against the pre-move list, so a group of three offers four slots.
  const shift =
    sameParent && node.position < targetPosition ? targetPosition - 1 : targetPosition;
  const target = Math.max(0, Math.min(shift, siblings.length));
  const moved = { ...node, parentId: targetParentId, position: target };
  siblings.splice(target, 0, moved);

  const compacted = sameParent
    ? detached
    : withTimeOrderApplied(
        detached,
        node.parentId,
        timeSiblings(detached, node.parentId),
      );
  return [
    ...withTimeOrderApplied(compacted, targetParentId, siblings),
    moved,
  ];
}

/** Removes a folder but keeps its contents, splicing them into its place. */
export function dissolveTimeFolder(
  nodes: readonly TimeNode[],
  folderId: string,
): TimeNode[] {
  const folder = nodes.find((item) => item.id === folderId);
  if (!folder || folder.kind !== "folder") return [...nodes];
  const children = timeSiblings(nodes, folderId);
  const siblings = timeSiblings(nodes, folder.parentId).filter(
    (item) => item.id !== folderId,
  );
  siblings.splice(folder.position, 0, ...children);
  const promoted = nodes
    .filter((item) => item.id !== folderId)
    .map((item) =>
      item.parentId === folderId ? { ...item, parentId: folder.parentId } : item,
    );
  return withTimeOrderApplied(
    promoted,
    folder.parentId,
    siblings.map((item) => ({ ...item, parentId: folder.parentId })),
  );
}

/**
 * 解散的反操作（H 单：撤回「时间分组解散」，后端 `POST /time-nodes/{id}/regroup` 同一件事）：在 `parentId` 那一层第 `position` 格把分组建回来，
 * `childIds` 按这个先后放回它里面。前提同后端：那个 id 空着、`childIds` 现在从那一格起连着、先后一样——不满足原样交回（什么都不动），同
 * `dissolveTimeFolder` 对「不是文件夹」原样交回。
 */
export function regroupTimeFolder(
  nodes: readonly TimeNode[],
  spec: {
    readonly folderId: string;
    readonly parentId: string | null;
    readonly position: number;
    readonly title: string;
    readonly description: string;
    readonly childIds: readonly string[];
  },
): TimeNode[] {
  if (nodes.some((item) => item.id === spec.folderId)) return [...nodes];
  const layer = timeSiblings(nodes, spec.parentId);
  const run = layer.slice(spec.position, spec.position + spec.childIds.length).map((item) => item.id);
  if (run.length !== spec.childIds.length || run.some((id, index) => id !== spec.childIds[index])) return [...nodes];
  const inside = new Set(spec.childIds);
  const folder: TimeNode = {
    id: spec.folderId,
    parentId: spec.parentId,
    position: spec.position,
    kind: "folder",
    title: spec.title,
    description: spec.description,
  };
  const moved = nodes.map((item) =>
    inside.has(item.id) ? { ...item, parentId: spec.folderId, position: spec.childIds.indexOf(item.id) } : item,
  );
  const rest = layer.filter((item) => !inside.has(item.id));
  rest.splice(spec.position, 0, folder);
  return withTimeOrderApplied([...moved, folder], spec.parentId, rest);
}

/** Removes a node and, for folders, everything under it. */
export function removeTimeSubtree(
  nodes: readonly TimeNode[],
  nodeId: string,
): TimeNode[] {
  const node = nodes.find((item) => item.id === nodeId);
  if (!node) return [...nodes];
  const doomed = timeSubtreeIds(nodes, nodeId);
  const kept = nodes.filter((item) => !doomed.has(item.id));
  return withTimeOrderApplied(
    kept,
    node.parentId,
    timeSiblings(kept, node.parentId),
  );
}

/**
 * 删掉 `doomed` 这几个时刻，会清掉哪些行——**全项目只有这一把尺**。
 *
 * 删除之前的确认框（`timePointUsage`）、「无引用」那一格（`TimelineWorkbench.tsx` 的 `matchesFilter`）、
 * 删除之后和服务端对账的那一份（`session.tsx` 的 `clearedAccount`）都从这里数。三处各写一份的时候，确认框
 * 只数「这一刻有快照的卡」，删的时候却连「登场 / 退场时间就是这一刻」的卡一起清：样例书删「青绫抵司」，
 * 确认框说 3 张，实际清了 4 张，程录事的登场时间被清空、一个字没提（144-FE 量到，`08-25-wire-the-writes:78`）。
 *
 * 卡片分三组给：`snapshotCards` 是这几个时刻上有快照的，`valueCards` 是这几个时刻上写了字段值的（C2：`fieldValues[字段][时刻]`，
 * 后端 `card_field_value` 那几行，删时刻一起删，`backend/cards.py` 的 `_clear_card_field_values`），`boundCards` 是登场或退场时间落在
 * 这几个时刻上的；一张卡可以几组都在（rel1 在青绫抵司既有快照、又从那一刻登场）。`cards` 是三组的并集，键是 `kind:id`，就是服务端
 * `cleared.cards` 的形状（`backend/cards.py` 的 `card_ids_referencing_time_nodes`，那边快照、字段值、登场 / 退场三样 UNION）。
 *
 * ~~两组（快照、登场 / 退场）~~（EXP-BATCH4 B1）：只带字段值的时刻在这一把尺上是「没有引用」——行上「0节点·0快照」、算进「无引用 · 全部删除」、
 * 确认框全是 0；后端照删、回的 `cleared.cards` 多一张卡，对账对不上整笔回滚，盘上已经没了的那一行又回到屏幕上。
 */
export type TimeDeleteAccount = {
  planNodes: string[];
  textRefs: string[];
  chapters: string[];
  snapshotCards: string[];
  /** 这几个时刻上写了字段值的卡（`kind:id`）。 */
  valueCards: string[];
  /** 上面那几张卡在这几个时刻上一共写了几格（一张卡、一个字段、一个时刻算一格）。最初那一份（键是空串）不算：它不属于哪一刻。 */
  valueCells: number;
  boundCards: string[];
  cards: string[];
};

export function timeDeleteAccount(
  work: Pick<Work, "nodes" | "chapters" | "concepts" | "relations">,
  doomed: ReadonlySet<string>,
): TimeDeleteAccount {
  const hit = (at: string | null): boolean => at !== null && doomed.has(at);
  const bySnapshot = (card: Tensed): boolean =>
    Object.keys(card.snapshots).some((at) => doomed.has(at));
  const cellsOf = (card: Tensed & Partial<Fielded>): number =>
    Object.values(card.fieldValues ?? {}).reduce(
      (sum, history) => sum + Object.keys(history).filter((at) => doomed.has(at)).length,
      0,
    );
  const byValue = (card: Tensed & Partial<Fielded>): boolean => cellsOf(card) > 0;
  const byBound = (card: Tensed): boolean => hit(card.existsFrom) || hit(card.existsUntil);
  const keyed = (test: (card: Tensed & Partial<Fielded>) => boolean): string[] => [
    ...work.concepts.filter(test).map((card) => `concept:${card.id}`),
    ...work.relations.filter(test).map((card) => `relation:${card.id}`),
  ];
  return {
    planNodes: work.nodes.filter((node) => hit(node.timePointId)).map((node) => node.id),
    textRefs: work.nodes.flatMap((node) =>
      node.textRefs.filter((ref) => hit(ref.timePointId)).map((ref) => ref.id),
    ),
    chapters: work.chapters
      .filter((chapter) => hit(chapter.timePointId))
      .map((chapter) => chapter.id),
    snapshotCards: keyed(bySnapshot),
    valueCards: keyed(byValue),
    valueCells: [...work.concepts, ...work.relations].reduce((sum, card) => sum + cellsOf(card), 0),
    boundCards: keyed(byBound),
    cards: keyed((card) => bySnapshot(card) || byValue(card) || byBound(card)),
  };
}

/** Everything that points at a time point, for the delete confirmation. */
export type TimePointUsage = {
  nodes: number;
  textRefs: number;
  chapters: number;
  /** 这一刻上有快照的卡——删掉时这些快照会被删除。 */
  snapshots: number;
  /** 这一刻上写了字段值的卡（EXP-BATCH4 B1）——删掉时这一刻写的那几格会被删除。 */
  valueCards: number;
  /** 那几张卡在这一刻写的字段值一共几格。 */
  values: number;
  /** 登场或退场时间就是这一刻的卡——删掉时这一端会被清空，那张卡就当作从头就在 / 一直都在。 */
  bounds: number;
};

/** 数的是 `timeDeleteAccount` 那一份，不另写规则。 */
export function timePointUsage(work: Work, id: string): TimePointUsage {
  const account = timeDeleteAccount(work, new Set([id]));
  return {
    nodes: account.planNodes.length,
    textRefs: account.textRefs.length,
    chapters: account.chapters.length,
    snapshots: account.snapshotCards.length,
    valueCards: account.valueCards.length,
    values: account.valueCells,
    bounds: account.boundCards.length,
  };
}

/** Plan nodes whose 对应时间 — their own or one of their references — is this point. */
export function planNodesAtTime(work: Work, timePointId: string): PlanNode[] {
  return work.nodes.filter(
    (node) =>
      node.timePointId === timePointId ||
      node.textRefs.some((ref) => ref.timePointId === timePointId),
  );
}

/** The moment immediately before this one in story order, or null for the first. */
export function previousPointId(work: Work, timePointId: string): string | null {
  const { points, rankOf } = timeOrder(work);
  const rank = rankOf.get(timePointId);
  if (rank === undefined || rank === 0) return null;
  return points[rank - 1].id;
}

/**
 * `after_id` ⇄ `position` —— 「放在谁后面」和「排第几」的换算。
 *
 * 树上两种说法各有各的地方，不能只留一种：
 *
 * - 编辑口（`insertTimeNodeAt` / `moveTimeNode` / `insertNodeAt` / `moveSiblingNode` /
 *   服务端 `timeline.py`、`plan.py`）收的是 **`position` 数字**——它要的是一个槽，
 *   兄弟组有三个就有四个槽。
 * - agent 的结构类提议（设计文档 §7.1）说的是 **`after_id`**——一个 id 挪不动、
 *   也不会因为别人插了一条就指错地方，而数字会。
 *
 * 所以中间必须有一次换算。**算术只准有这一份**：下面 `afterIdInGroup` /
 * `slotAfterInGroup` 那两个。两棵树的「同一层」不是同一件事（时间轴一维、计划树是
 * 脉络加上级两维），所以**入口各一个**，各自负责把自己那一组兄弟取出来递进去；
 * 抽出来的那一份只认「一串排好序的东西」，两棵树的差别到不了它跟前。
 *
 * **判定层（`changeList.ts`）一个都不许自己算。** 接线层填
 * `WorkText.timePoint().afterId` / `WorkText.planNode().afterId` 时调 `afterIdOf` /
 * `planAfterIdOf`，采纳时调 `positionAfter` / `planPositionAfter`。理由和 `cardTextAt`
 * 那段注释一字不差——后端有它自己的一份，两份是认了的，第三份就是三处各错一遍。
 *
 * **和 `previousPointId` 不是一回事，别互相替代**：那个问的是「故事顺序里的上一刻」
 * （`timeOrder` 拉平之后跨层的前一个），这个问的是「同一个父底下紧挨着它的那一条」。
 * 跨层的上一刻塞进 `relocateTimeNode` 会把节点挪到别人家里去。
 */

/** 换算只认这个形状：一串**已经按显示顺序排好**的东西，各族自己去取。 */
type OrderedSibling = { id: string };

/** 同一组里紧挨在它前面的那个；`null` 是「它就排在最前」，不在组里也是 `null`。 */
function afterIdInGroup(
  siblings: readonly OrderedSibling[],
  id: string,
): string | null {
  const index = siblings.findIndex((item) => item.id === id);
  return index <= 0 ? null : siblings[index - 1].id;
}

/**
 * 反过来：要落在 `afterId` 之后，那是第几个槽。
 *
 * `afterId` 为 `null` 是「排在最前」，也就是 0 号槽。`afterId` 指的那一条**不在这
 * 一组里**时回 `null`——不夹到两端凑一个数出来：那会把「放在某条已经不在了的记录
 * 后面」悄悄变成「放在最前」，作者点的是一件事，落地的是另一件。
 *
 * 槽号是对着**当前**这一组算的，同层重排时被挪的那一条**仍然在组里**——
 * `moveTimeNode` 与 `moveSiblingNode` 收的正是这个口径（它们自己减那个 1）。
 */
function slotAfterInGroup(
  siblings: readonly OrderedSibling[],
  afterId: string | null,
): number | null {
  if (afterId === null) return 0;
  const index = siblings.findIndex((item) => item.id === afterId);
  return index === -1 ? null : index + 1;
}

/**
 * 一组**按 `position` 排的**东西里，紧挨在它前面的那个；`null` 是排在最前，
 * 不在这一组里也是 `null`。
 *
 * 节拍（一组就是一章）和参考资料（全书一组）共用这一个：两者的「同一组」都不必再多说
 * 一维，**取那一组是调用方的事**——和 `afterIdOf` / `planAfterIdOf` 各自把自己那一组
 * 取出来递进去是同一条分工。章不走这一个，它那一组要按 `volumeId` 分（`chapterSiblings`）。
 */
export function afterIdByPosition(
  rows: readonly { id: string; position: number }[],
  id: string,
): string | null {
  return afterIdInGroup([...rows].sort((a, b) => a.position - b.position), id);
}

/**
 * 上面那一个的**反方向**：一组按 `position` 排的东西里，要落在 `afterId` 之后是第几个槽。
 *
 * 参考资料（全书一组）和节拍（一组就是一章）共用这一个，分组仍旧是调用方的事——同
 * `afterIdByPosition` 那一段。章不走这一个，它那一组要按 `volumeId` 分
 * （`chapterPositionAfter`）。
 *
 * `afterId` 指的那一条不在这一组里时回 `null`，**不夹一个数出来**：理由与
 * `slotAfterInGroup` 头上那段一字不差——那会把「放在某条已经不在了的记录后面」悄悄变成
 * 「放在最前」。
 */
export function positionAfterByPosition(
  rows: readonly { id: string; position: number }[],
  afterId: string | null,
): number | null {
  return slotAfterInGroup(
    [...rows].sort((a, b) => a.position - b.position),
    afterId,
  );
}

/** 时刻族：同一层里紧挨在它前面的那条时刻。 */
export function afterIdOf(
  nodes: readonly TimeNode[],
  id: string,
): string | null {
  const node = nodes.find((item) => item.id === id);
  // 问一条不在树上的节点「前面是谁」，能说的也只有「没有」。
  if (node === undefined) return null;
  return afterIdInGroup(timeSiblings(nodes, node.parentId), id);
}

/** 时刻族：要落在 `parentId` 底下、`afterId` 之后，那是第几个槽。 */
export function positionAfter(
  nodes: readonly TimeNode[],
  parentId: string | null,
  afterId: string | null,
): number | null {
  return slotAfterInGroup(timeSiblings(nodes, parentId), afterId);
}

/**
 * 章族的「同一组兄弟」：**严格按 `volumeId` 分组**，和 `insertChapterAt` 同一口径，
 * 也就是后端那条 `volume_id IS ?` 的作用域谓词。
 *
 * **不要拿 `volumeBuckets` 来当这一组。** 那一个是画侧栏用的：它把 `volumeId` 为
 * `null` 的、和指着一个这个包里没有的卷的章一起收进「未分卷」桶——那是显示上的收容，
 * 不是编号的分组（`insertChapterAt` 头上那段说的就是这件事）。拿它来算「排在谁后面」，
 * 一章挂在已删的卷上时会被算进 `null` 那一组，于是落点指到另一组里去。
 */
export function chapterSiblings<T extends Pick<Chapter, "volumeId" | "position">>(
  chapters: readonly T[],
  volumeId: string | null,
): T[] {
  return chapters
    .filter((chapter) => chapter.volumeId === volumeId)
    .sort((a, b) => a.position - b.position);
}

/** 章族：同一卷里紧挨在它前面的那一章。「同一组」见 `chapterSiblings`。 */
export function chapterAfterIdOf(
  chapters: readonly Chapter[],
  id: string,
): string | null {
  const chapter = chapters.find((item) => item.id === id);
  // 同 `afterIdOf`：问一章不在书里的章「前面是谁」，能说的也只有「没有」。
  if (chapter === undefined) return null;
  return afterIdInGroup(chapterSiblings(chapters, chapter.volumeId), id);
}

/**
 * 章族：要落在**这一卷那一组**里、`afterId` 之后，那是第几个槽。
 *
 * 分组严格按 `volumeId`（`chapterSiblings`），所以**槽号是卷内序号**，不是「全书第几章」
 * ——`Chapter.position` 每卷从 0 重新数，后端 `POST /chapters` 收的也是这一个。拿全书顺序
 * 去数，一本有两卷的书上这两个数不一样，新章会落到卷里的另一个位置上，而且不报错。
 *
 * 卷本身在不在不由这里回答：问一个不存在的卷要槽号，这一组是空的，`afterId` 为 `null`
 * 时照样算得出 0。那道门在判定层（`assessChapterAdd` 查 `work.volume`），同
 * `positionAfter` 与 `landingExists` 的分工。
 */
export function chapterPositionAfter(
  chapters: readonly Chapter[],
  volumeId: string | null,
  afterId: string | null,
): number | null {
  return slotAfterInGroup(chapterSiblings(chapters, volumeId), afterId);
}

/** 计划树族：同一层里紧挨在它前面的那条节点。「一层」见 `planSiblings`。 */
export function planAfterIdOf(
  nodes: readonly PlanNode[],
  id: string,
): string | null {
  const node = nodes.find((item) => item.id === id);
  if (node === undefined) return null;
  return afterIdInGroup(planSiblings(nodes, node.lineId, node.parentId), id);
}

/**
 * 计划树族：要落在 `lineId` / `parentId` 这一层里、`afterId` 之后，那是第几个槽。
 *
 * 脉络也要给：`parentId` 为 `null` 的那一层在每根脉络上各有一组，少了 `lineId`
 * 就会把别根脉络的顶层算进来，槽号于是指到另一根脉络里去。
 */
export function planPositionAfter(
  nodes: readonly PlanNode[],
  lineId: string,
  parentId: string | null,
  afterId: string | null,
): number | null {
  return slotAfterInGroup(planSiblings(nodes, lineId, parentId), afterId);
}

export type CardChange = {
  id: string;
  label: string;
  kind: "concept" | "relation";
  /** What the card said just before. null when it had not appeared yet. */
  before: string | null;
  after: string;
  /**
   * 只有「此刻改变的设定与关系」那一组带（`cardsChangingAt`）：这一刻写了描述快照没有。只在这一刻写了字段值的卡是 `false`——描述那两行
   * 前后一字不差，不画（EXP-BATCH4 B1）。
   */
  text?: boolean;
  /** 同上那一组：这一刻写的那几格字段值，各自上一刻是什么、这一刻是什么（EXP-BATCH4 B1）。没写字段值就没有这一格。 */
  fields?: readonly FieldChange[];
};

/** 一张卡在某一刻写的一格字段值（给人看的字：单选 / 多选已经换成选项文字，`valueDisplay`；没填是空串）。 */
export type FieldChange = { fieldId: string; name: string; before: string; after: string };

/** 字段表里查不到这一格（卡换过分类、那个字段不在这一类的任何分类里）时，详情里这一格叫什么。值后端照样存着、删时刻照样删。 */
export const FIELD_NOT_IN_CATEGORY = "（不在现在分类里的字段）";

/** The concept a relation end points at, or a stand-in if it has been deleted. */
export function conceptTitle(work: Work, id: string): string {
  return work.concepts.find((card) => card.id === id)?.title ?? "已失效的概念";
}

/**
 * 「沈砚 →怀疑→ 程录事」 — how a relation is named to the author in text (float-card titles, search, the context list, AI
 * summaries). The word on the arrow is the relation's value (线上的字); undirected is 「—怀疑—」; no value is a bare 「→」 / 「—」.
 *
 * ~~拿 `type` 当线上的字~~：作者 10-06 把分类（卡上的小标签，`type`）和值（线上的字，`value`）分开了。**文字形状照旧**：上下文清单那份
 * 黄金合同（`contracts/context-list-golden.json`）前后端各算一遍，后端 `context_list.py` 拼的就是这个形状——改成「—怀疑→」得两边一起改。
 * 屏幕上那一行 / 关系卡那张图不用这串字，用 `RelationArrow`（值写在箭头上面，order-fe-card-categories）。
 */
export function relationLabel(work: Work, relation: Relation): string {
  return `${conceptTitle(work, relation.aId)} ${relationLine(relation.value, relation.directed)} ${conceptTitle(work, relation.bId)}`;
}

/** 两端中间那一截：「→怀疑→」「—怀疑—」；没有值就是一根「→」「—」（~~「→→」~~：值可以空着）。 */
export function relationLine(value: string, directed: boolean): string {
  const arrow = directed ? "→" : "—";
  return value === "" ? arrow : `${arrow}${value}${arrow}`;
}

/**
 * Every relation one concept takes part in, either end. A relation is not owned
 * by either side — it is maintained from whichever card the author opened, and
 * shows up on both.
 */
export function relationsOf(work: Work, conceptId: string): Relation[] {
  return work.relations.filter(
    (relation) => relation.aId === conceptId || relation.bId === conceptId,
  );
}

/** The other end, as the author reads it from `conceptId`'s card. */
export function relationFacing(
  work: Work,
  relation: Relation,
  conceptId: string,
): { value: string; arrow: string; otherId: string; otherTitle: string } {
  const outgoing = relation.aId === conceptId;
  const otherId = outgoing ? relation.bId : relation.aId;
  return {
    // 线上的字（作者 10-06 起是 `value`；~~`type`~~ 现在是分类）。
    value: relation.value,
    // An undirected relation reads the same from both ends; a directed one
    // points away from the card you are standing on, or back at it.
    arrow: relation.directed ? (outgoing ? "→" : "←") : "—",
    otherId,
    otherTitle: conceptTitle(work, otherId),
  };
}

/**
 * Every tensed card in the work, concepts before relations, each already
 * carrying the name the author reads it by.
 *
 * The three 此刻 queries below differ only in which cards they keep, so they
 * share this one traversal rather than each restating "concepts, then
 * relations, and a relation is labelled differently". A fourth question about
 * a moment should extend `cardsAt`, not copy it.
 */
export function tensedCards(work: Work): TensedCard[] {
  return [
    ...work.concepts.map((card) => ({
      card,
      id: card.id,
      label: card.title,
      type: card.type,
      kind: "concept" as const,
    })),
    ...work.relations.map((card) => ({
      card,
      id: card.id,
      label: relationLabel(work, card),
      type: card.type,
      kind: "relation" as const,
    })),
  ];
}

/**
 * What the kept cards said just before this moment and what they say at it.
 *
 * `before` is null when the card was not standing a moment ago — not yet, or
 * already ended. That is always the case for a card appearing here, which is
 * why the three questions can share one shape instead of one each.
 *
 * A card that does not stand *here* is dropped before `keep` is consulted at
 * all: whatever it records at this moment cannot be read at this moment, so it
 * is not changing, appearing or ending here either. That guard lives in the
 * shared traversal rather than in each of the three, so the three cannot
 * disagree about it.
 */
function cardsAt(
  work: Work,
  timePointId: string,
  keep: (entry: TensedCard) => boolean,
  more: (entry: TensedCard, previous: string | null) => Partial<CardChange> = () => ({}),
): CardChange[] {
  const previous = previousPointId(work, timePointId);
  return tensedCards(work)
    .filter((entry) => standingAt(work, entry.card, timePointId) === "active")
    .filter((entry) => keep(entry))
    .map((entry) => {
      const { card, id, label, kind } = entry;
      const was = project(work, card, previous);
      return {
        id,
        label,
        kind,
        before: was.state === "active" ? was.text : null,
        after: versionAt(work, card, timePointId).text,
        ...more(entry, previous),
      };
    });
}

/**
 * 这张卡在这一刻写的那几格字段值，各自上一刻是什么、这一刻是什么。字段名、选项文字从这一类（概念 / 关系）的分类字段表里认（字段 id 全书
 * 唯一）；先按卡现在那个分类的字段次序排，别的接在后面。上一刻照 `fieldValueAt` 读（同卡片上按那一刻显示的那一份，最初那一份兜底）。
 */
function fieldsChangingAt(work: Work, entry: TensedCard, timePointId: string, previous: string | null): FieldChange[] {
  const history = entry.card.fieldValues ?? {};
  const categories = (work.cardCategories ?? []).filter((one) => one.kind === entry.kind);
  const own = categories.find((one) => one.name === entry.type)?.fields ?? [];
  const defs = [...own, ...categories.flatMap((one) => one.fields).filter((field) => !own.includes(field))];
  const rank = (fieldId: string) => {
    const at = defs.findIndex((field) => field.id === fieldId);
    return at === -1 ? defs.length : at;
  };
  const shown = (fieldId: string, value: FieldValue | undefined): string => {
    const def = defs.find((field) => field.id === fieldId);
    if (def !== undefined) return valueDisplay(def, value);
    return Array.isArray(value) ? value.join("、") : (value ?? "");
  };
  return Object.keys(history)
    .filter((fieldId) => timePointId in history[fieldId])
    .sort((a, b) => rank(a) - rank(b))
    .map((fieldId) => {
      const was = fieldValueAt(work, entry.card, fieldId, previous);
      return {
        fieldId,
        name: defs.find((field) => field.id === fieldId)?.name ?? FIELD_NOT_IN_CATEGORY,
        before: was.written ? shown(fieldId, was.value) : "",
        after: shown(fieldId, history[fieldId][timePointId]),
      };
    });
}

/**
 * Cards that record a different description starting at this point, each with
 * the version it replaces — the author should be able to see what changed
 * without opening the card.
 *
 * 字段值也算（EXP-BATCH4 B1）：这一刻只写了字段值的卡也在这一组里，`fields` 是那几格的前后，`text` 说描述在这一刻改没改。~~只看描述快照~~：
 * 详情说「这一刻没有设定改写」，删的时候后端连那几格一起删。**哪几张卡从删时刻那一把尺认**（`timeDeleteAccount` 的快照、字段值两组）：详情说的
 * 「这一刻改了哪几张」和确认框说的「删了会删掉哪几张的快照 / 字段值」是同一组，不另写一份规则。
 */
export function cardsChangingAt(work: Work, timePointId: string): CardChange[] {
  const account = timeDeleteAccount(work, new Set([timePointId]));
  const written = new Set([...account.snapshotCards, ...account.valueCards]);
  return cardsAt(
    work,
    timePointId,
    (entry) => written.has(`${entry.kind}:${entry.id}`),
    (entry, previous) => {
      const fields = fieldsChangingAt(work, entry, timePointId, previous);
      return { text: timePointId in entry.card.snapshots, ...(fields.length > 0 ? { fields } : {}) };
    },
  );
}

/**
 * Cards whose 登场时间 is this moment — the ones the world gains here.
 *
 * Keyed on `existsFrom` rather than on "not-yet before, active now" so that it
 * answers the same field the author filled in. A card that merely starts
 * saying something here is 改变, not 新出现.
 */
export function cardsAppearingAt(work: Work, timePointId: string): CardChange[] {
  return cardsAt(work, timePointId, (entry) => entry.card.existsFrom === timePointId);
}

/**
 * Cards whose 退场时间 is this moment. `existsUntil` is inclusive — the card
 * still stands here and is gone from the next moment on — so `after` is the
 * last thing it says rather than a replacement.
 */
export function cardsEndingAt(work: Work, timePointId: string): CardChange[] {
  return cardsAt(work, timePointId, (entry) => entry.card.existsUntil === timePointId);
}

/**
 * 一个时间点上的那三组：「此刻新出现 / 此刻改变 / 此刻退场的设定与关系」。时间轴页时间点详情、正文的本章总览（单子 order-chapter-overview：
 * 「同一回事，直接用 `cardsAppearingAt` / `cardsChangingAt` / `cardsEndingAt`，不另写」）两处都从这里拿，同一份。
 *
 * The three queries each answer their own field, so a card that both comes into existence here and writes its first version here
 * answers two of them. Both are true, but the author should not read the same row twice: coming or going is the larger fact, so 改变
 * is what is left over. Nothing is lost — every row shows what the card says at this moment either way.
 */
export function cardChangesAt(
  work: Work,
  timePointId: string,
): { appearing: CardChange[]; changing: CardChange[]; ending: CardChange[] } {
  const appearing = cardsAppearingAt(work, timePointId);
  const ending = cardsEndingAt(work, timePointId);
  const alreadyShown = new Set([...appearing, ...ending].map((card) => `${card.kind}-${card.id}`));
  const changing = cardsChangingAt(work, timePointId).filter((card) => !alreadyShown.has(`${card.kind}-${card.id}`));
  return { appearing, changing, ending };
}

/** 「主线 · 2」 — which line a plan node is on, and where it sits. */
export function planNodeNumberLabel(work: Work, nodeId: string): string {
  const node = nodeById(work, nodeId);
  if (!node) return "";
  const line = work.lines.find((item) => item.id === node.lineId);
  const number = nodeNumber(work, nodeId);
  return line ? `${line.title} · ${number}` : number;
}
