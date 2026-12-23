import type { ChangeItemView } from "./api/writes";
import { parseApplication, type Application, type TombstoneRead } from "./changeList";
import { rememberedStatus } from "./chapterStatus";
import { manuscriptCharacterCount } from "./manuscript";
import { INITIAL_VALUE_KEY } from "./model";
import type {
  Beat,
  CardCategory,
  Chapter,
  Concept,
  FieldDef,
  FieldValue,
  Material,
  PlanNode,
  Relation,
  RuleScope,
  StoryLine,
  TextRef,
  TimeNode,
  Volume,
  Work,
} from "./types";

/**
 * 已采纳的卡 ↗ 看历史修改（作者 10-29：「其它卡片同理」「所以点击↗ 的时候应该跳转到当时的diff」；单子 order-fe-card-jump-diff-fix1 第 2 条）：在**内存里**把
 * 这一条撤掉，得到「它采纳之前，那一处的样子」。主界面在看历史修改的那一会儿照这一份画（会话的 `planWork`），这一条当作待处理交给待处理预览那一套去画
 * ——新增画成绿的新一块、删除画成红的划掉落在原来的位置、改名旧名划掉换新名、挪动画到新位置。**一个字不写进书，不发任何请求**：只读作品、采纳记录、
 * 删除时记下的墓碑（`tombstones`，面板早已为撤回判定读回来的那几份）。
 *
 * 照的是撤回那一套的数据（采纳记录 `application` 里记下的「前」，删除类的墓碑），不问撤回判定：后来又改过、撤不回的（「已经修改，无法撤回」），照样照记下的
 * 那一份「前」撤，只是画的时候说一句「这里后来又改过」（面板那一层给 `moved`）。
 *
 * 回 `null`：认不出（不是已采纳、没有记录、记录认不出），或者那一处今天整个没了（改名的那一章后来被删了、新建的那张卡后来又删了……）——↗ 不画（单子第 3 条）。
 * 删除类那一处本来就没了，照墓碑画回来；墓碑还没读回来、读不到，也是 `null`。
 *
 * 正文那两类、节点正文、卡面描述、章纲、卷纲不走这里（`liveThen.ts` 那一套直接照记录画，正文还要落在今天那一章它那一处）。
 */
export type TombstoneBook = Readonly<Record<string, TombstoneRead | null>>;

export function revertInMemory(work: Work, item: ChangeItemView, tombstones: TombstoneBook = {}): Work | null {
  if (item.status !== "adopted") return null;
  const application = parseApplication(item.application);
  if (application === null) return null;
  return revert(work, application, item, tombstones);
}

type Positioned = { id: string; position: number };

/** 排在 `ids` 里的那几行照它的先后重编号（0 起）；别的行不动。`ids` 里有今天没有的 id 不管。 */
function reorder<T extends Positioned>(rows: readonly T[], ids: readonly string[]): T[] {
  const at = new Map(ids.map((id, index) => [id, index]));
  return rows.map((row) => (at.has(row.id) ? { ...row, position: at.get(row.id)! } : row));
}

/**
 * 把 `row` 放回 `inGroup` 那一组里第 `index` 个（越界夹到头尾），那一组照新的先后重编号。删掉之后别的行可能已经重编过号，所以不靠原来的号挤进去。
 */
function insertAt<T extends Positioned>(rows: readonly T[], inGroup: (row: T) => boolean, row: T, index: number): T[] {
  const group = rows.filter(inGroup).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const clamped = Math.max(0, Math.min(index, group.length));
  const ordered = [...group.slice(0, clamped), row, ...group.slice(clamped)];
  const rest = rows.filter((one) => !inGroup(one));
  return [...rest, ...ordered.map((one, position) => ({ ...one, position }))];
}

/** 放在 `afterId` 后面（`null` = 最前）；`afterId` 今天不在这一组就放最后。 */
function insertAfter<T extends Positioned>(rows: readonly T[], inGroup: (row: T) => boolean, row: T, afterId: string | null): T[] {
  const group = rows.filter(inGroup).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const index = afterId === null ? 0 : group.findIndex((one) => one.id === afterId) + 1 || group.length;
  return insertAt(rows, inGroup, row, index);
}

const has = <T extends { id: string }>(rows: readonly T[], id: string) => rows.some((row) => row.id === id);
const without = <T extends { id: string }>(rows: readonly T[], id: string) => rows.filter((row) => row.id !== id);
function patch<T extends { id: string }>(rows: readonly T[], id: string, change: (row: T) => T): T[] | null {
  if (!has(rows, id)) return null;
  return rows.map((row) => (row.id === id ? change(row) : row));
}
const defined = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined)) as Partial<T>;

function json<T>(text: unknown, fallback: T): T {
  if (typeof text !== "string") return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
const str = (row: Record<string, unknown>, key: string): string => (typeof row[key] === "string" ? (row[key] as string) : "");
const strOrNull = (row: Record<string, unknown>, key: string): string | null => (typeof row[key] === "string" ? (row[key] as string) : null);
const num = (row: Record<string, unknown>, key: string): number => (typeof row[key] === "number" ? (row[key] as number) : 0);
const rows = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => typeof one === "object" && one !== null) : [];
const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

/** 墓碑里那一份，认得是这一条记的那一张才给（`kind`、`targetId` 对得上）。 */
function tombstoneOf(application: { tombstoneId: string; targetId: string; kind: string }, tombstones: TombstoneBook): Record<string, unknown> | null {
  const read = tombstones[application.tombstoneId] ?? null;
  if (read === null || read.targetId !== application.targetId) return null;
  return read.payload;
}

/** 描述版本、字段值那几行（墓碑里的库行）→ 卡上那两格。 */
function cardTimes(snapshotRows: unknown, valueRows: unknown) {
  const snapshots: Record<string, string> = {};
  for (const one of rows(snapshotRows)) snapshots[str(one, "time_point_id")] = str(one, "text");
  const fieldValues: Record<string, Record<string, FieldValue>> = {};
  for (const one of rows(valueRows)) {
    const field = str(one, "field_id");
    const at = str(one, "time_point_id");
    fieldValues[field] = { ...(fieldValues[field] ?? {}), [at === "" ? INITIAL_VALUE_KEY : at]: json<FieldValue>(one["value_json"], null) };
  }
  return { snapshots, fieldValues };
}

function relationFrom(payload: Record<string, unknown>): Relation {
  const row = record(payload["relation"]);
  return {
    id: str(row, "id"),
    aId: str(row, "a_id"),
    bId: str(row, "b_id"),
    type: str(row, "type"),
    value: str(row, "value"),
    directed: row["directed"] === 1 || row["directed"] === true,
    description: str(row, "description"),
    existsFrom: strOrNull(row, "exists_from"),
    existsUntil: strOrNull(row, "exists_until"),
    aliases: json<string[]>(row["aliases_json"], []),
    ...cardTimes(payload["snapshots"], payload["fieldValues"]),
  };
}

function textRefFrom(row: Record<string, unknown>): TextRef {
  return {
    id: str(row, "id"),
    position: num(row, "position"),
    from: { chapterId: str(row, "fromChapterId") || str(row, "from_chapter_id"), beatId: strOrNull(row, "fromBeatId") ?? strOrNull(row, "from_beat_id") },
    to: { chapterId: str(row, "toChapterId") || str(row, "to_chapter_id"), beatId: strOrNull(row, "toBeatId") ?? strOrNull(row, "to_beat_id") },
    timePointId: strOrNull(row, "timePointId") ?? strOrNull(row, "time_point_id"),
  };
}

function beatFrom(row: Record<string, unknown>): Beat {
  const start = row["rangeStart"];
  const end = row["rangeEnd"];
  return {
    id: str(row, "id"),
    position: num(row, "position"),
    title: str(row, "title"),
    range: typeof start === "number" && typeof end === "number" ? { start, end } : null,
    color: str(row, "color"),
    tailFollowing: row["tailFollowing"] === true,
  };
}

/** 卡片那两张表里某一张卡改一处。 */
function patchCard(work: Work, cardKind: "concept" | "relation", id: string, change: (card: Concept & Relation) => Partial<Concept & Relation>): Work | null {
  if (cardKind === "concept") {
    const concepts = patch(work.concepts, id, (card) => ({ ...card, ...change(card as Concept & Relation) }) as Concept);
    return concepts === null ? null : { ...work, concepts };
  }
  const relations = patch(work.relations, id, (card) => ({ ...card, ...change(card as Concept & Relation) }) as Relation);
  return relations === null ? null : { ...work, relations };
}

/** 某个计划节点那几段对应正文改一处。 */
function patchRefs(work: Work, nodeId: string, change: (refs: readonly TextRef[]) => TextRef[] | null): Work | null {
  const node = work.nodes.find((one) => one.id === nodeId);
  if (node === undefined) return null;
  const textRefs = change(node.textRefs);
  if (textRefs === null) return null;
  return { ...work, nodes: work.nodes.map((one) => (one.id === nodeId ? { ...one, textRefs } : one)) };
}

/**
 * 引用那几行换回记录里那一份（`TextRefRow`；拆 / 合的「前」、删章墓碑里的 `textRefs` 同一个形状）：同 id 的换掉，今天没有的放回它那个节点、照号排。
 * 那个节点今天没了就不管（节点那一页上本来就没有它）。
 */
function refsBack(work: Work, refRows: unknown): Work {
  const byNode = new Map<string, TextRef[]>();
  for (const one of rows(refRows)) {
    const nodeId = str(one, "nodeId") || str(one, "node_id");
    byNode.set(nodeId, [...(byNode.get(nodeId) ?? []), textRefFrom(one)]);
  }
  if (byNode.size === 0) return work;
  return {
    ...work,
    nodes: work.nodes.map((node) => {
      const back = byNode.get(node.id);
      if (back === undefined) return node;
      const ids = new Set(back.map((ref) => ref.id));
      return { ...node, textRefs: [...node.textRefs.filter((ref) => !ids.has(ref.id)), ...back].sort((a, b) => a.position - b.position) };
    }),
  };
}

/** 拆 / 合（章）：那几章换回记录里「前」那一份（整章正文、节拍跟着换），那一卷照「前」的先后排，两端落在这几章上的引用换回「前」那一份。 */
function chaptersBack(
  work: Work,
  before: { volumeId: string | null; siblings: string[]; chapters: unknown; beats: unknown; textRefs: unknown },
  afterIds: readonly string[],
): Work {
  const rowsBefore = rows(before.chapters);
  const beatsBefore = rows(before.beats);
  const gone = new Set([...afterIds, ...rowsBefore.map((one) => str(one, "id"))]);
  const restored: Chapter[] = rowsBefore.map((one) => {
    const id = str(one, "id");
    const was = work.chapters.find((chapter) => chapter.id === id);
    const text = str(one, "text");
    return {
      id,
      volumeId: strOrNull(one, "volumeId"),
      position: num(one, "position"),
      title: str(one, "title"),
      wordCount: manuscriptCharacterCount(text, 0, text.length),
      version: was?.version ?? 0,
      timePointId: strOrNull(one, "timePointId"),
      outline: str(one, "outline"),
      // 状态不在行上（CHAPTERSTATE）：还在的那一章照它现在的，插回来的那一章照它最后一次见到的（后端那一边自己回来）。
      status: was?.status ?? rememberedStatus(id),
      beats: beatsBefore.filter((beat) => str(beat, "chapterId") === id).map(beatFrom),
      text,
    };
  });
  const chapters = reorder([...work.chapters.filter((one) => !gone.has(one.id)), ...restored], before.siblings);
  return refsBack({ ...work, chapters }, before.textRefs);
}

function revert(work: Work, application: Application, item: ChangeItemView, tombstones: TombstoneBook): Work | null {
  switch (application.kind) {
    /* ---- 正文、节点正文、卡面描述、章纲、卷纲：`liveThen.ts` 照记录直接画，不走这里 ---- */
    case "chapter":
    case "node":
    case "card":
    case "chapterOutline":
    case "volumeOutline":
      return null;

    /* ---- 时间轴 ---- */
    case "timePointEdit": {
      const timeNodes = patch(work.timeNodes, application.timeNodeId, (node) => ({ ...node, ...defined(application.before) }) as TimeNode);
      return timeNodes === null ? null : { ...work, timeNodes };
    }
    case "timePointAdd":
    case "timeFolderAdd": {
      const id = application.kind === "timePointAdd" ? application.timeNodeId : application.folderId;
      if (!has(work.timeNodes, id)) return null;
      return { ...work, timeNodes: without(work.timeNodes, id) };
    }
    case "timePointMove": {
      if (!has(work.timeNodes, application.timeNodeId)) return null;
      const moved = work.timeNodes.map((node) => (node.id === application.timeNodeId ? { ...node, parentId: application.before.parentId } : node));
      return { ...work, timeNodes: reorder(moved, application.before.siblings) };
    }
    case "timeFolderDissolve": {
      if ("tombstoneId" in application) {
        const payload = tombstoneOf(application, tombstones);
        if (payload === null) return null;
        const row = record(payload["folder"]);
        const folderId = str(row, "id");
        const parentId = strOrNull(row, "parent_id");
        const position = num(row, "position");
        const childIds = Array.isArray(payload["children"]) ? payload["children"].filter((one): one is string => typeof one === "string") : [];
        const children = new Set(childIds);
        const folder: TimeNode = { id: folderId, parentId, position, kind: "folder", title: str(row, "title"), description: str(row, "description") };
        const order = new Map(childIds.map((id, index) => [id, index]));
        const moved = work.timeNodes.map((node) => (children.has(node.id) ? { ...node, parentId: folderId, position: order.get(node.id)! } : node));
        return { ...work, timeNodes: insertAt(moved, (node) => node.parentId === parentId, folder, position) };
      }
      const children = new Set(application.childIds);
      const folder: TimeNode = {
        id: application.folderId,
        parentId: application.parentId,
        position: application.position,
        kind: "folder",
        title: application.title,
        description: application.description,
      };
      // 解散前那几个照 `childIds` 的先后排回文件夹里。
      const order = new Map(application.childIds.map((id, index) => [id, index]));
      const moved = work.timeNodes.map((node) => (children.has(node.id) ? { ...node, parentId: application.folderId, position: order.get(node.id)! } : node));
      return { ...work, timeNodes: insertAt(moved, (node) => node.parentId === application.parentId, folder, application.position) };
    }
    case "timePointRemove": {
      const payload = tombstoneOf(application, tombstones);
      if (payload === null) return null;
      const nodes: TimeNode[] = rows(payload["nodes"]).map((one) => ({
        id: str(one, "id"),
        parentId: strOrNull(one, "parent_id"),
        position: num(one, "position"),
        kind: str(one, "kind") === "folder" ? "folder" : "point",
        title: str(one, "title"),
        description: str(one, "description"),
      }));
      const root = nodes.find((one) => one.id === application.targetId);
      if (root === undefined) return null;
      const parentId = strOrNull(payload, "rootParentId");
      let timeNodes = insertAt(work.timeNodes, (node) => node.parentId === parentId, root, root.position);
      timeNodes = [...timeNodes, ...nodes.filter((one) => one.id !== root.id)];
      const references = record(payload["references"]);
      const at = (key: string) => new Map(rows(references[key]).map((one) => [str(one, "id"), strOrNull(one, "time_point_id")]));
      const chapterAt = at("chapters");
      const nodeAt = at("planNodes");
      const refAt = at("textRefs");
      const existence = rows(references["existence"]);
      const snapshots = rows(references["snapshots"]);
      // 卡上在这几刻写的字段值（迁移 12 起墓碑里有这一格，老墓碑没有）。
      const values = rows(references["fieldValues"]);
      const backTo = <T extends Concept | Relation>(card: T, cardKind: "concept" | "relation"): T => {
        let next = card;
        for (const one of existence) {
          if (one["cardKind"] !== cardKind || one["id"] !== card.id) continue;
          for (const field of Array.isArray(one["fields"]) ? (one["fields"] as unknown[][]) : []) {
            if (field[0] === "exists_from") next = { ...next, existsFrom: String(field[1]) };
            if (field[0] === "exists_until") next = { ...next, existsUntil: String(field[1]) };
          }
        }
        const own = snapshots.filter((one) => one["card_kind"] === cardKind && one["card_id"] === card.id);
        if (own.length > 0) next = { ...next, snapshots: { ...next.snapshots, ...Object.fromEntries(own.map((one) => [str(one, "time_point_id"), str(one, "text")])) } };
        const written = values.filter((one) => one["card_kind"] === cardKind && one["card_id"] === card.id);
        if (written.length > 0) {
          const fieldValues = { ...next.fieldValues };
          for (const one of written) {
            const field = str(one, "field_id");
            fieldValues[field] = { ...(fieldValues[field] ?? {}), [str(one, "time_point_id")]: json<FieldValue>(one["value_json"], null) };
          }
          next = { ...next, fieldValues };
        }
        return next;
      };
      return {
        ...work,
        timeNodes,
        chapters: work.chapters.map((one) => (chapterAt.has(one.id) ? { ...one, timePointId: chapterAt.get(one.id) ?? null } : one)),
        nodes: work.nodes.map((node) => ({
          ...node,
          timePointId: nodeAt.has(node.id) ? (nodeAt.get(node.id) ?? null) : node.timePointId,
          textRefs: node.textRefs.map((ref) => (refAt.has(ref.id) ? { ...ref, timePointId: refAt.get(ref.id) ?? null } : ref)),
        })),
        concepts: work.concepts.map((card) => backTo(card, "concept")),
        relations: work.relations.map((card) => backTo(card, "relation")),
      };
    }

    /* ---- 计划节点 ---- */
    case "planNodeAdd":
      if (!has(work.nodes, application.planNodeId)) return null;
      return { ...work, nodes: without(work.nodes, application.planNodeId) };
    case "planNodeMove": {
      const node = work.nodes.find((one) => one.id === application.planNodeId);
      if (node === undefined) return null;
      if ("siblings" in application.before) {
        const siblings = application.before.siblings;
        return { ...work, nodes: reorder(work.nodes, siblings) };
      }
      const spot = application.before as { lineId: string; parentId: string | null; afterId: string | null };
      const moved = { ...node, lineId: spot.lineId, parentId: spot.parentId };
      return {
        ...work,
        nodes: insertAfter(without(work.nodes, node.id), (one) => one.lineId === spot.lineId && one.parentId === spot.parentId, moved, spot.afterId),
      };
    }
    case "planNodeFields": {
      const { values, ...cells } = application.before;
      const nodes = patch(work.nodes, application.planNodeId, (node) => ({
        ...node,
        ...defined(cells),
        ...(values === undefined ? {} : { fieldValues: { ...node.fieldValues, ...values } }),
      }));
      return nodes === null ? null : { ...work, nodes };
    }
    case "planNodeRemove": {
      const payload = tombstoneOf(application, tombstones);
      if (payload === null) return null;
      const refRows = rows(payload["textRefs"]);
      const nodes: PlanNode[] = rows(payload["nodes"]).map((one) => {
        const id = str(one, "id");
        return {
          id,
          lineId: str(one, "line_id"),
          parentId: strOrNull(one, "parent_id"),
          position: num(one, "position"),
          title: str(one, "title"),
          body: str(one, "body"),
          textRefs: refRows.filter((ref) => (ref["node_id"] ?? ref["nodeId"]) === id).map(textRefFrom),
          timePointId: strOrNull(one, "time_point_id"),
          fieldValues: json<Record<string, FieldValue>>(one["fields_json"], {}),
        };
      });
      const root = nodes.find((one) => one.id === application.targetId);
      if (root === undefined) return null;
      const placed = insertAt(work.nodes, (one) => one.lineId === root.lineId && one.parentId === root.parentId, root, root.position);
      return { ...work, nodes: [...placed, ...nodes.filter((one) => one.id !== root.id)] };
    }
    case "planNodeRefAdd":
      return patchRefs(work, application.nodeId, (refs) => (refs.some((ref) => ref.id === application.refId) ? without(refs, application.refId) : null));
    case "planNodeRefUpdate":
      return patchRefs(work, application.nodeId, (refs) => {
        if (!refs.some((ref) => ref.id === application.refId)) return null;
        const cells = application.before;
        return refs.map((ref) =>
          ref.id === application.refId
            ? { ...ref, from: { chapterId: cells.fromChapterId, beatId: cells.fromBeatId }, to: { chapterId: cells.toChapterId, beatId: cells.toBeatId }, timePointId: cells.timePointId }
            : ref,
        );
      });
    case "planNodeRefRemove": {
      const payload = tombstoneOf(application, tombstones);
      if (payload === null) return null;
      const row = record(payload["textRef"]);
      const nodeId = str(row, "nodeId") || str(row, "node_id");
      const ref = textRefFrom(row);
      return patchRefs(work, nodeId, (refs) => insertAt(refs, () => true, ref, ref.position));
    }

    /* ---- 故事线 ---- */
    case "storyLineAdd":
      if (!has(work.lines, application.lineId)) return null;
      return { ...work, lines: without(work.lines, application.lineId) };
    case "storyLineRename": {
      const lines = patch(work.lines, application.lineId, (line) => ({ ...line, title: application.before.title }));
      return lines === null ? null : { ...work, lines };
    }
    case "storyLineMove":
      if (!has(work.lines, application.lineId)) return null;
      return { ...work, lines: reorder(work.lines, application.before.siblings) };
    case "storyLineRemove": {
      if ("tombstoneId" in application) {
        const payload = tombstoneOf(application, tombstones);
        if (payload === null) return null;
        const row = record(payload["line"]);
        const line: StoryLine = {
          id: str(row, "id"),
          position: num(row, "position"),
          title: str(row, "title"),
          color: str(row, "color"),
          description: str(row, "description"),
          fields: json<FieldDef[]>(row["fields"], []),
        };
        return { ...work, lines: insertAt(work.lines, () => true, line, line.position) };
      }
      const line: StoryLine = {
        id: application.lineId,
        position: application.position,
        title: application.title,
        color: application.color,
        description: application.description ?? "",
        fields: application.fields ?? [],
      };
      return { ...work, lines: insertAt(work.lines, () => true, line, application.position) };
    }
    case "storyLineSettings": {
      const lines = patch(work.lines, application.lineId, (line) => ({ ...line, ...defined(application.before) }) as StoryLine);
      if (lines === null) return null;
      const dropped = application.droppedValues;
      const nodes = work.nodes.map((node) => (dropped[node.id] === undefined ? node : { ...node, fieldValues: { ...node.fieldValues, ...dropped[node.id] } }));
      return { ...work, lines, nodes };
    }

    /* ---- 卷、章、节拍 ---- */
    case "volumeAdd":
      if (!has(work.volumes, application.volumeId)) return null;
      return { ...work, volumes: without(work.volumes, application.volumeId) };
    case "volumeRename": {
      const volumes = patch(work.volumes, application.volumeId, (volume) => ({ ...volume, title: application.before.title }));
      return volumes === null ? null : { ...work, volumes };
    }
    case "volumeMove":
      if (!has(work.volumes, application.volumeId)) return null;
      return { ...work, volumes: reorder(work.volumes, application.before.siblings) };
    case "volumeRemove": {
      if ("tombstoneId" in application) {
        const payload = tombstoneOf(application, tombstones);
        if (payload === null) return null;
        const row = record(payload["volume"]);
        const volume: Volume = { id: str(row, "id"), position: num(row, "position"), title: str(row, "title"), outline: str(row, "outline") };
        return { ...work, volumes: insertAt(work.volumes, () => true, volume, volume.position) };
      }
      const volume: Volume = { id: application.volumeId, position: application.position, title: application.title, outline: application.outline };
      return { ...work, volumes: insertAt(work.volumes, () => true, volume, application.position) };
    }
    case "chapterAdd":
      if (!has(work.chapters, application.chapterId)) return null;
      return { ...work, chapters: without(work.chapters, application.chapterId) };
    case "chapterRename": {
      const chapters = patch(work.chapters, application.chapterId, (chapter) => ({ ...chapter, title: application.before.title }));
      return chapters === null ? null : { ...work, chapters };
    }
    case "chapterMove": {
      if (!has(work.chapters, application.chapterId)) return null;
      const moved = work.chapters.map((chapter) => (chapter.id === application.chapterId ? { ...chapter, volumeId: application.before.volumeId } : chapter));
      return { ...work, chapters: reorder(moved, application.before.siblings) };
    }
    case "chapterRemove": {
      const payload = tombstoneOf(application, tombstones);
      if (payload === null) return null;
      const row = record(payload["chapter"]);
      const text = str(row, "text");
      const chapter: Chapter = {
        id: str(row, "id"),
        volumeId: strOrNull(row, "volumeId"),
        position: num(row, "position"),
        title: str(row, "title"),
        wordCount: manuscriptCharacterCount(text, 0, text.length),
        version: 0,
        timePointId: strOrNull(row, "timePointId"),
        outline: str(row, "outline"),
        status: rememberedStatus(str(row, "id")),
        beats: rows(payload["beats"]).map(beatFrom),
        text,
      };
      // 删章连带删掉的引用（两端有一端落在这一章上的，墓碑里的 `textRefs`）一起放回。
      return refsBack({ ...work, chapters: insertAt(work.chapters, (one) => one.volumeId === chapter.volumeId, chapter, chapter.position) }, payload["textRefs"]);
    }
    case "chapterSplit":
      return chaptersBack(work, application.before, [application.chapterId, application.newChapterId]);
    case "chapterMerge":
      return chaptersBack(work, application.before, application.chapterIds);
    case "beatAdd":
    case "beatRange":
    case "beatFields":
    case "beatMove":
    case "beatSplit":
    case "beatMerge":
      return revertBeat(work, application);
    case "beatRemove": {
      const payload = tombstoneOf(application, tombstones);
      if (payload === null) return null;
      const row = record(payload["beat"]);
      const beat = beatFrom(row);
      const chapterId = str(row, "chapterId");
      const chapter = work.chapters.find((one) => one.id === chapterId);
      if (chapter === undefined) return null;
      const beats = insertAt(chapter.beats, () => true, beat, beat.position);
      return { ...work, chapters: work.chapters.map((one) => (one.id === chapterId ? { ...one, beats } : one)) };
    }

    /* ---- 设定卡、关系卡、分类 ---- */
    case "cardAdd":
      if (application.cardKind === "concept") {
        if (!has(work.concepts, application.cardId)) return null;
        return { ...work, concepts: without(work.concepts, application.cardId) };
      }
      if (!has(work.relations, application.cardId)) return null;
      return { ...work, relations: without(work.relations, application.cardId) };
    case "relationAdd":
      if (!has(work.relations, application.relationId)) return null;
      return { ...work, relations: without(work.relations, application.relationId) };
    case "cardExistence":
      return patchCard(work, application.cardKind, application.cardId, () => defined(application.before));
    case "cardFields":
      return patchCard(work, application.cardKind, application.cardId, () => {
        const { cardType, ...rest } = application.before;
        return defined({ ...rest, ...(cardType === undefined ? {} : { type: cardType }) });
      });
    case "cardFieldValues": {
      const at = application.at ?? INITIAL_VALUE_KEY;
      return patchCard(work, application.cardKind, application.cardId, (card) => {
        const fieldValues = { ...card.fieldValues };
        for (const [fieldId, value] of Object.entries(application.before)) {
          const history = { ...(fieldValues[fieldId] ?? {}) };
          if (application.hadOwnValues[fieldId] === false) delete history[at];
          else history[at] = value;
          fieldValues[fieldId] = history;
        }
        return { fieldValues };
      });
    }
    case "relationRemove": {
      const payload = tombstoneOf(application, tombstones);
      if (payload === null) return null;
      const relation = relationFrom(payload);
      return has(work.relations, relation.id) ? work : { ...work, relations: [...work.relations, relation] };
    }
    case "conceptRemove": {
      const payload = tombstoneOf(application, tombstones);
      if (payload === null) return null;
      const row = record(payload["concept"]);
      const concept: Concept = {
        id: str(row, "id"),
        title: str(row, "title"),
        type: str(row, "type"),
        description: str(row, "description"),
        existsFrom: strOrNull(row, "exists_from"),
        existsUntil: strOrNull(row, "exists_until"),
        aliases: json<string[]>(row["aliases_json"], []),
        ...cardTimes(payload["snapshots"], payload["fieldValues"]),
      };
      const relations = rows(payload["relations"]).map(relationFrom).filter((one) => !has(work.relations, one.id));
      return {
        ...work,
        concepts: has(work.concepts, concept.id) ? work.concepts : [...work.concepts, concept],
        relations: [...work.relations, ...relations],
      };
    }
    case "cardCategoryAdd":
      if (!has(work.cardCategories, application.categoryId)) return null;
      return { ...work, cardCategories: without(work.cardCategories, application.categoryId) };
    case "cardCategoryRename": {
      const category = work.cardCategories.find((one) => one.id === application.categoryId);
      if (category === undefined) return null;
      const cardCategories = work.cardCategories.map((one) => (one.id === category.id ? { ...one, name: application.before.name } : one));
      // 改分类名连卡上的分类一起改（后端 `update_category` 的 `UPDATE {kind} SET type=?`）：那一类里分类是新名的卡换回旧名。
      const back = <T extends Concept | Relation>(card: T): T => (card.type === application.after.name ? { ...card, type: application.before.name } : card);
      return category.kind === "concept"
        ? { ...work, cardCategories, concepts: work.concepts.map(back) }
        : { ...work, cardCategories, relations: work.relations.map(back) };
    }
    case "cardCategoryMove":
      if (!has(work.cardCategories, application.categoryId)) return null;
      return { ...work, cardCategories: reorder(work.cardCategories, application.before.siblings) };
    case "cardCategoryRemove": {
      if ("tombstoneId" in application) {
        const payload = tombstoneOf(application, tombstones);
        if (payload === null) return null;
        const row = record(payload["category"]);
        const cardKind: CardCategory["kind"] = str(row, "kind") === "relation" ? "relation" : "concept";
        const category: CardCategory = {
          id: str(row, "id"),
          kind: cardKind,
          name: str(row, "name"),
          description: str(row, "description"),
          template: str(row, "template"),
          fields: json<FieldDef[]>(row["fields"], []),
          position: num(row, "position"),
        };
        return { ...work, cardCategories: insertAt(work.cardCategories, (one) => one.kind === cardKind, category, category.position) };
      }
      const category: CardCategory = {
        id: application.categoryId,
        kind: application.cardKind,
        name: application.name,
        description: application.description,
        template: application.template,
        fields: application.fields,
        position: application.position,
      };
      return { ...work, cardCategories: insertAt(work.cardCategories, (one) => one.kind === application.cardKind, category, application.position) };
    }
    case "cardCategorySettings": {
      const cardCategories = patch(work.cardCategories, application.categoryId, (one) => ({ ...one, ...defined(application.before) }) as CardCategory);
      if (cardCategories === null) return null;
      let next: Work = { ...work, cardCategories };
      for (const drop of application.droppedValues) {
        const at = drop.timePointId ?? INITIAL_VALUE_KEY;
        next =
          patchCard(next, drop.cardKind, drop.cardId, (card) => ({
            fieldValues: { ...card.fieldValues, [drop.fieldId]: { ...(card.fieldValues[drop.fieldId] ?? {}), [at]: drop.value } },
          })) ?? next;
      }
      return next;
    }

    /* ---- 参考资料、写作守则、书名、笔记 ---- */
    case "materialAdd":
      if (!has(work.materials, application.materialId)) return null;
      return { ...work, materials: without(work.materials, application.materialId) };
    case "materialEdit": {
      const materials = patch(work.materials, application.materialId, (one) => ({ ...one, ...defined(application.before) }) as Material);
      return materials === null ? null : { ...work, materials };
    }
    case "materialMove":
      if (!has(work.materials, application.materialId)) return null;
      return { ...work, materials: reorder(work.materials, application.before.siblings) };
    case "materialRemove": {
      if ("tombstoneId" in application) {
        const payload = tombstoneOf(application, tombstones);
        if (payload === null) return null;
        const row = record(payload["material"]);
        const material: Material = {
          id: str(row, "id"),
          position: num(row, "position"),
          title: str(row, "title"),
          body: str(row, "body"),
          useWhen: str(row, "use_when"),
        };
        return { ...work, materials: insertAt(work.materials, () => true, material, material.position) };
      }
      const material: Material = { id: application.materialId, position: application.position, title: application.title, body: application.body, useWhen: application.useWhen };
      return { ...work, materials: insertAt(work.materials, () => true, material, application.position) };
    }
    case "writingRuleAdd":
      if (!has(work.writingRules, application.ruleId)) return null;
      return { ...work, writingRules: without(work.writingRules, application.ruleId) };
    case "writingRuleEdit": {
      const writingRules = patch(work.writingRules, application.ruleId, (rule) => ({ ...rule, ...defined(application.before) }));
      return writingRules === null ? null : { ...work, writingRules };
    }
    case "writingRuleRemove": {
      if ("tombstoneId" in application) {
        const payload = tombstoneOf(application, tombstones);
        if (payload === null) return null;
        const row = record(payload["rule"]);
        const id = str(row, "id");
        if (has(work.writingRules, id)) return work;
        return {
          ...work,
          writingRules: [
            ...work.writingRules,
            {
              id,
              text: str(row, "text"),
              enabled: row["enabled"] === 1 || row["enabled"] === true,
              createdAt: str(row, "created_at"),
              updatedAt: str(row, "updated_at"),
              sourceChangeItemId: strOrNull(row, "source_change_item_id"),
              scope: json<RuleScope[]>(row["scope"], []),
            },
          ],
        };
      }
      if (has(work.writingRules, application.ruleId)) return work;
      return {
        ...work,
        writingRules: [
          ...work.writingRules,
          {
            id: application.ruleId,
            text: application.text,
            enabled: application.enabled,
            createdAt: application.createdAt,
            updatedAt: application.updatedAt,
            sourceChangeItemId: application.sourceChangeItemId,
            scope: application.scope ?? [],
          },
        ],
      };
    }
    case "workTitle":
      return { ...work, title: application.before };
    case "noteAdd":
      if (!has(work.notes, application.noteId)) return null;
      return { ...work, notes: without(work.notes, application.noteId) };
    case "noteEdit": {
      const notes = patch(work.notes, application.noteId, (note) => ({ ...note, body: application.before.body }));
      return notes === null ? null : { ...work, notes };
    }
    case "noteMove": {
      const notes = patch(work.notes, application.noteId, (note) => ({ ...note, folderId: application.before.folderId }));
      return notes === null ? null : { ...work, notes };
    }
    case "noteRemove": {
      if ("tombstoneId" in application) {
        const payload = tombstoneOf(application, tombstones);
        if (payload === null) return null;
        const row = record(payload["note"]);
        const id = str(row, "id");
        if (has(work.notes, id)) return work;
        return {
          ...work,
          notes: [
            ...work.notes,
            { id, body: str(row, "body"), folderId: strOrNull(row, "folder_id"), createdAt: str(row, "created_at"), updatedAt: str(row, "updated_at") },
          ],
        };
      }
      if (has(work.notes, application.noteId)) return work;
      return {
        ...work,
        notes: [
          ...work.notes,
          { id: application.noteId, body: application.body, folderId: application.folderId, createdAt: application.createdAt, updatedAt: application.updatedAt },
        ],
      };
    }
    case "noteFolderAdd":
      if (!has(work.noteFolders, application.folderId)) return null;
      return { ...work, noteFolders: without(work.noteFolders, application.folderId) };
    case "noteFolderRename": {
      const noteFolders = patch(work.noteFolders, application.folderId, (folder) => ({ ...folder, title: application.before.title }));
      return noteFolders === null ? null : { ...work, noteFolders };
    }
    case "noteFolderMove": {
      const noteFolders = patch(work.noteFolders, application.folderId, (folder) => ({ ...folder, parentId: application.before.parentId }));
      return noteFolders === null ? null : { ...work, noteFolders };
    }
    case "noteFolderRemove": {
      if ("tombstoneId" in application) {
        const payload = tombstoneOf(application, tombstones);
        if (payload === null) return null;
        const folders = rows(payload["folders"])
          .map((one) => ({ id: str(one, "id"), title: str(one, "title"), parentId: strOrNull(one, "parent_id") }))
          .filter((one) => !has(work.noteFolders, one.id));
        const notes = rows(payload["notes"])
          .map((one) => ({
            id: str(one, "id"),
            body: str(one, "body"),
            folderId: strOrNull(one, "folder_id"),
            createdAt: str(one, "created_at"),
            updatedAt: str(one, "updated_at"),
          }))
          .filter((one) => !has(work.notes, one.id));
        return { ...work, noteFolders: [...work.noteFolders, ...folders], notes: [...work.notes, ...notes] };
      }
      if (has(work.noteFolders, application.folderId)) return work;
      return { ...work, noteFolders: [...work.noteFolders, { id: application.folderId, title: application.title, parentId: application.parentId }] };
    }
  }
}

/** 节拍那几类：都在某一章里改它那一组节拍。 */
function revertBeat(
  work: Work,
  application: Extract<Application, { kind: "beatAdd" | "beatRange" | "beatFields" | "beatMove" | "beatSplit" | "beatMerge" }>,
): Work | null {
  const inChapter = (chapterId: string, change: (beats: readonly Beat[]) => Beat[] | null): Work | null => {
    const chapter = work.chapters.find((one) => one.id === chapterId);
    if (chapter === undefined) return null;
    const beats = change(chapter.beats);
    if (beats === null) return null;
    return { ...work, chapters: work.chapters.map((one) => (one.id === chapterId ? { ...one, beats } : one)) };
  };
  const chapterOfBeat = (beatId: string) => work.chapters.find((chapter) => chapter.beats.some((beat) => beat.id === beatId))?.id ?? null;
  switch (application.kind) {
    case "beatAdd":
      return inChapter(application.chapterId, (beats) => (beats.some((beat) => beat.id === application.beatId) ? without(beats, application.beatId) : null));
    case "beatRange": {
      const chapterId = chapterOfBeat(application.beatId);
      if (chapterId === null) return null;
      const { rangeStart, rangeEnd } = application.before;
      return inChapter(chapterId, (beats) =>
        beats.map((beat) =>
          beat.id === application.beatId ? { ...beat, range: rangeStart === null || rangeEnd === null ? null : { start: rangeStart, end: rangeEnd } } : beat,
        ),
      );
    }
    case "beatFields": {
      const chapterId = chapterOfBeat(application.beatId);
      if (chapterId === null) return null;
      return inChapter(chapterId, (beats) => beats.map((beat) => (beat.id === application.beatId ? { ...beat, ...defined(application.before) } : beat)));
    }
    case "beatMove":
      return inChapter(application.chapterId, (beats) => (beats.some((beat) => beat.id === application.beatId) ? reorder(beats, application.before.siblings) : null));
    case "beatSplit":
    case "beatMerge": {
      const before = application.before;
      const back = inChapter(before.chapterId, () => rows(before.beats).map(beatFrom));
      return back === null ? null : refsBack(back, before.textRefs);
    }
  }
}
