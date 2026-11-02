import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import {
  applicationOf,
  assess,
  assessUndo,
  changeKinds,
  type Application,
  type ApplyReceipt,
  type ChangeApply,
  type TombstoneRead,
  type UndoApply,
} from "./changeList";
import type { Beat, Chapter, Concept, PlanNode, Relation, TextRef, Work } from "./types";
import { undoWorkOf, workTextOf } from "./variants/VariantAWrite";

/**
 * `contracts/adopt-cases.json` 的生成脚本（单子 order-fe-adopt-b1 第一步，设计 `docs/ai-decide/design-adopt-on-backend.md` 2.1）。
 *
 * 拿**现在的前端判定**（`assess` / `applicationOf` / `assessUndo`）跑下面这组手搭场景，把答案冻成合同：前端 `adoptCases.contract.test.ts`
 * 和后端各拿同一份逐条比。期望值不手写、json 不手改——用例要改就改这里，重生成，另提一笔：
 *
 *     cd frontend && WRITE_ADOPT_CASES=1 npx vitest run src/adoptCases.generate.test.ts
 *
 * 平时（verify 里）这一份整个跳过：合同那一份测试已经逐条比判定，这里再比一遍，「判定翻掉一支」那一刀会红在两处。
 *
 * 三段只写第 1 批那 7 类（带墓碑的删除）；`kinds` 写全 69 类（= `changeKinds()`）。
 *
 * - **作品**一律是 `GET /work` 那一份的形状（前端 `Work`，键同后端 `load_work`），由下面那一本小书改出来；前端拿 `workTextOf(work, {})` /
 *   `undoWorkOf(work)` 转，后端拿它自己那一份读法。
 * - **条目**是 `ChangeItemView`；`base` 照后端记提议时拼的那一份（`change_set.py` 的 base、`concept_remove_base`），只是手搭。
 * - **墓碑**照后端 `tombstone.py` 的 `capture_*` 拼（从删之前那一份作品现算）：章 / 节拍 / 对应正文那三类是驼峰那一面（`chapter_row`
 *   / `beat_row` / `text_ref_row`），时刻 / 计划节点 / 关系 / 概念那四类是库里那几列的蛇形原样。
 * - **只比 `outcome` + `apply`**（设计 2.1）：卡面上摆的字（`detail`、`why`、`changedField`）不进合同。
 *
 * 第三步删掉这 7 类的前端采纳写法（`applicationOf` 那几支）以后，`records` 那一段前端再也跑不出来：到那时这里改成原样带上已经冻住的那几条
 * （后端照它对拍），不再现算。
 */

// jsdom 底下 `import.meta.url` 不是 file: 那一种，按这份文件所在的目录找。
const OUT = resolve(__dirname, "../../contracts/adopt-cases.json");

// ---------------------------------------------------------------------------
// 那一本小书
// ---------------------------------------------------------------------------

function beat(id: string, position: number, title: string, start: number | null, end: number | null): Beat {
  return { id, position, title, range: start === null || end === null ? null : { start, end }, color: "", tailFollowing: false };
}

function chapter(
  id: string, position: number, title: string, text: string, timePointId: string | null, beats: Beat[], volumeId = "v1",
): Chapter {
  return { id, volumeId, position, title, wordCount: text.length, version: 1, timePointId, outline: "", beats, text };
}

type End = [chapterId: string, beatId: string | null];
function ref(id: string, position: number, from: End, to: End, timePointId: string | null): TextRef {
  return { id, position, from: { chapterId: from[0], beatId: from[1] }, to: { chapterId: to[0], beatId: to[1] }, timePointId };
}

function node(id: string, parentId: string | null, position: number, title: string, timePointId: string | null, textRefs: TextRef[]): PlanNode {
  return { id, lineId: "L1", parentId, position, title, body: "", textRefs, timePointId, fieldValues: {} };
}

function concept(id: string, title: string, type: string, extra: Partial<Concept> = {}): Concept {
  return {
    id, title, type, aliases: [], description: "", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {}, ...extra,
  };
}

function relation(id: string, aId: string, bId: string, type: string, value: string, directed: boolean): Relation {
  return {
    id, aId, bId, type, value, directed, aliases: [], description: "", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {},
  };
}

/**
 * 第一卷三章（c1 有两拍、钉着 t1；c2 一拍没定范围；c3 空着），第二卷一章 c4（撤回删章时「对应正文另一端那一章没了」删它，第一卷的先后
 * 不跟着变），一个分组 f1（t1、t2）加一个最外层的 t3，一条线上三个节点（n1 带两段对应正文、底下挂 n2），三张概念卡（k1 在 t1 有一份描述
 * 版本，k2 从 t1 登场），两条关系（都挂在 k1 上）。
 */
const BOOK: Work = {
  title: "雾港旧事",
  packageName: "adopt-cases",
  revision: 1,
  volumes: [
    { id: "v1", position: 0, title: "第一卷", outline: "" },
    { id: "v2", position: 1, title: "第二卷", outline: "" },
  ],
  chapters: [
    chapter("c1", 0, "雨夜", "雨下了一夜。她在窗边等信。", "t1", [beat("b1", 0, "等信", 0, 6), beat("b2", 1, "敲门", 6, 13)]),
    chapter("c2", 1, "渡口", "船到渡口时天刚亮。", null, [beat("b3", 0, "上岸", null, null)]),
    chapter("c3", 2, "回城", "进城的路上他没有说话。", null, []),
    chapter("c4", 0, "海上", "风从南边来。", null, [], "v2"),
  ],
  timeNodes: [
    { id: "f1", parentId: null, position: 0, kind: "folder", title: "初春", description: "" },
    { id: "t1", parentId: "f1", position: 0, kind: "point", title: "立春", description: "" },
    { id: "t2", parentId: "f1", position: 1, kind: "point", title: "惊蛰", description: "" },
    { id: "t3", parentId: null, position: 1, kind: "point", title: "清明", description: "" },
  ],
  lines: [{ id: "L1", position: 0, title: "主线", color: "#6b7280", description: "", fields: [] }],
  nodes: [
    node("n1", null, 0, "她等到了信", "t2", [ref("r1", 0, ["c1", "b1"], ["c1", "b2"], null), ref("r2", 1, ["c2", null], ["c4", null], "t3")]),
    node("n2", "n1", 0, "信里写了什么", null, [ref("r3", 0, ["c2", null], ["c2", null], null)]),
    node("n3", null, 1, "动身去渡口", null, []),
  ],
  concepts: [
    concept("k1", "沈砚", "人物", { snapshots: { t1: "沈砚立春那天到了雾港。" } }),
    concept("k2", "林照", "人物", { existsFrom: "t1" }),
    concept("k3", "旧信", "物件"),
  ],
  relations: [relation("rel1", "k1", "k2", "人物关系", "旧识", false), relation("rel2", "k1", "k3", "", "收着", true)],
  cardCategories: [],
  materials: [],
  notes: [],
  noteFolders: [],
  writingRules: [],
  locks: [],
  revisions: [],
  context: [],
  candidates: [],
  analysis: [],
  thread: [],
};

/** 从那一本小书改出一份（深拷贝，各条用例互不影响）。 */
function book(edit: (work: Work) => void = () => {}): Work {
  const work = structuredClone(BOOK);
  edit(work);
  return work;
}

function chapterIn(work: Work, id: string): Chapter {
  const found = work.chapters.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no chapter ${id}`);
  return found;
}

function nodeIn(work: Work, id: string): PlanNode {
  const found = work.nodes.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no node ${id}`);
  return found;
}

// ---------------------------------------------------------------------------
// 删掉之后那一份（照后端删的连带：删章连带它的节拍和两端碰到它的对应正文，删时刻连整棵子树、清掉指着那几刻的格子，删节点连子树，删概念卡
// 连两端有它的关系卡）
// ---------------------------------------------------------------------------

function dropChapter(work: Work, id: string): void {
  work.chapters = work.chapters.filter((one) => one.id !== id);
  work.nodes.forEach((one) => {
    one.textRefs = one.textRefs.filter((item) => item.from.chapterId !== id && item.to.chapterId !== id);
  });
}

function dropBeat(work: Work, id: string): void {
  work.chapters.forEach((one) => {
    one.beats = one.beats.filter((item) => item.id !== id);
  });
}

function timeSubtree(work: Work, id: string): string[] {
  const doomed = [id];
  for (let index = 0; index < doomed.length; index += 1) {
    work.timeNodes.filter((one) => one.parentId === doomed[index]).forEach((one) => doomed.push(one.id));
  }
  return doomed;
}

function dropTime(work: Work, id: string): void {
  const doomed = new Set(timeSubtree(work, id));
  work.timeNodes = work.timeNodes.filter((one) => !doomed.has(one.id));
  const clear = (at: string | null) => (at !== null && doomed.has(at) ? null : at);
  work.chapters.forEach((one) => (one.timePointId = clear(one.timePointId)));
  work.nodes.forEach((one) => {
    one.timePointId = clear(one.timePointId);
    one.textRefs.forEach((item) => (item.timePointId = clear(item.timePointId)));
  });
  [...work.concepts, ...work.relations].forEach((card) => {
    card.existsFrom = clear(card.existsFrom);
    card.existsUntil = clear(card.existsUntil);
    card.snapshots = Object.fromEntries(Object.entries(card.snapshots).filter(([at]) => !doomed.has(at)));
  });
}

function planSubtree(work: Work, id: string): string[] {
  const doomed = [id];
  for (let index = 0; index < doomed.length; index += 1) {
    work.nodes.filter((one) => one.parentId === doomed[index]).forEach((one) => doomed.push(one.id));
  }
  return doomed;
}

function dropNode(work: Work, id: string): void {
  const doomed = new Set(planSubtree(work, id));
  work.nodes = work.nodes.filter((one) => !doomed.has(one.id));
}

function dropRelation(work: Work, id: string): void {
  work.relations = work.relations.filter((one) => one.id !== id);
}

function dropConcept(work: Work, id: string): void {
  work.concepts = work.concepts.filter((one) => one.id !== id);
  work.relations = work.relations.filter((one) => one.aId !== id && one.bId !== id);
}

function dropRef(work: Work, nodeId: string, refId: string): void {
  const holder = nodeIn(work, nodeId);
  holder.textRefs = holder.textRefs.filter((one) => one.id !== refId);
}

// ---------------------------------------------------------------------------
// 提议那一刻的 base（照后端 `change_set.py` 记提议时拼的那一份）
// ---------------------------------------------------------------------------

function chapterRemoveBase(work: Work, id: string): Record<string, unknown> {
  const found = chapterIn(work, id);
  return { title: found.title, volumeId: found.volumeId };
}

function beatRemoveBase(work: Work, id: string): Record<string, unknown> {
  const holder = work.chapters.find((one) => one.beats.some((item) => item.id === id));
  const found = holder?.beats.find((item) => item.id === id);
  if (holder === undefined || found === undefined) throw new Error(`no beat ${id}`);
  return { chapterId: holder.id, title: found.title };
}

function timeRemoveBase(work: Work, id: string): Record<string, unknown> {
  const found = work.timeNodes.find((one) => one.id === id);
  return { exists: found !== undefined, title: found?.title ?? null };
}

function planRemoveBase(work: Work, id: string): Record<string, unknown> {
  const found = work.nodes.find((one) => one.id === id);
  if (found === undefined) return { exists: false, id, title: null, descendants: [], text_ref_count: 0 };
  const doomed = planSubtree(work, id);
  const descendants = doomed.slice(1).map((one) => ({ id: one, title: nodeIn(work, one).title }));
  const count = doomed.reduce((sum, one) => sum + nodeIn(work, one).textRefs.length, 0);
  return { exists: true, id, title: found.title, descendants, text_ref_count: count };
}

function relationRemoveBase(work: Work, id: string): Record<string, unknown> {
  const found = work.relations.find((one) => one.id === id);
  if (found === undefined) return { exists: false, id };
  return {
    exists: true, id, a_id: found.aId, b_id: found.bId, type: found.type, value: found.value, description: found.description,
  };
}

function conceptRemoveBase(work: Work, id: string): Record<string, unknown> {
  const found = work.concepts.find((one) => one.id === id);
  if (found === undefined) return { exists: false, id };
  const titleOf = (cardId: string) => work.concepts.find((one) => one.id === cardId)?.title ?? "";
  const relations = work.relations
    .filter((one) => one.aId === id || one.bId === id)
    .map((one) => ({ id: one.id, aId: one.aId, bId: one.bId, aTitle: titleOf(one.aId), bTitle: titleOf(one.bId), value: one.value, type: one.type }));
  const mentions = work.chapters.reduce((sum, one) => sum + one.text.split(found.title).length - 1, 0);
  return { exists: true, id, title: found.title, type: found.type, relations, mentions };
}

function refRemoveBase(work: Work, nodeId: string, refId: string): Record<string, unknown> {
  const holder = work.nodes.find((one) => one.id === nodeId);
  if (holder === undefined) return { exists: false, node_id: nodeId, title: null };
  const held = { exists: true, node_id: nodeId, title: holder.title };
  const found = holder.textRefs.find((one) => one.id === refId);
  if (found === undefined) return { ...held, exists: false, ref_id: refId };
  return {
    ...held,
    ref_id: refId,
    position: found.position,
    from_chapter_id: found.from.chapterId,
    from_beat_id: found.from.beatId,
    to_chapter_id: found.to.chapterId,
    to_beat_id: found.to.beatId,
    time_point_id: found.timePointId,
  };
}

// ---------------------------------------------------------------------------
// 墓碑（照后端 `tombstone.py` 的 `capture_*`，从删之前那一份现算）
// ---------------------------------------------------------------------------

const byPosition = <T extends { id: string; position: number }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

const camelRef = (nodeId: string, one: TextRef) => ({
  id: one.id,
  nodeId,
  position: one.position,
  fromChapterId: one.from.chapterId,
  fromBeatId: one.from.beatId,
  toChapterId: one.to.chapterId,
  toBeatId: one.to.beatId,
  timePointId: one.timePointId,
});

const snakeRef = (nodeId: string, one: TextRef) => ({
  id: one.id,
  node_id: nodeId,
  position: one.position,
  from_chapter_id: one.from.chapterId,
  from_beat_id: one.from.beatId,
  to_chapter_id: one.to.chapterId,
  to_beat_id: one.to.beatId,
  time_point_id: one.timePointId,
});

const beatRow = (chapterId: string, one: Beat) => ({
  id: one.id,
  chapterId,
  position: one.position,
  title: one.title,
  rangeStart: one.range?.start ?? null,
  rangeEnd: one.range?.end ?? null,
  color: one.color,
  tailFollowing: one.tailFollowing,
});

const snapshotRows = (kind: "concept" | "relation", card: Concept | Relation) =>
  Object.keys(card.snapshots)
    .sort()
    .map((at) => ({ card_id: card.id, card_kind: kind, time_point_id: at, text: card.snapshots[at] }));

function tomb(kind: string, targetId: string, payload: Record<string, unknown>): TombstoneRead {
  return { kind, targetId, payload };
}

function chapterTomb(work: Work, id: string): TombstoneRead {
  const found = chapterIn(work, id);
  const refs = work.nodes
    .flatMap((holder) => holder.textRefs.map((one) => ({ holder: holder.id, one })))
    .filter(({ one }) => one.from.chapterId === id || one.to.chapterId === id)
    .sort((a, b) => (a.holder < b.holder ? -1 : a.holder > b.holder ? 1 : a.one.position - b.one.position))
    .map(({ holder, one }) => camelRef(holder, one));
  return tomb("chapterRemove", id, {
    chapter: {
      id, volumeId: found.volumeId, position: found.position, title: found.title, text: found.text, outline: found.outline,
      timePointId: found.timePointId,
    },
    beats: byPosition(found.beats).map((one) => beatRow(id, one)),
    textRefs: refs,
    siblingsAfter: byPosition(work.chapters.filter((one) => one.volumeId === found.volumeId && one.id !== id)).map((one) => one.id),
  });
}

function beatTomb(work: Work, id: string): TombstoneRead {
  const holder = work.chapters.find((one) => one.beats.some((item) => item.id === id));
  const found = holder?.beats.find((item) => item.id === id);
  if (holder === undefined || found === undefined) throw new Error(`no beat ${id}`);
  return tomb("beatRemove", id, {
    beat: beatRow(holder.id, found),
    siblingsAfter: byPosition(holder.beats.filter((one) => one.id !== id)).map((one) => one.id),
  });
}

function timeTomb(work: Work, id: string): TombstoneRead {
  const doomed = timeSubtree(work, id);
  const doomedSet = new Set(doomed);
  const root = work.timeNodes.find((one) => one.id === id);
  if (root === undefined) throw new Error(`no time node ${id}`);
  const rows = work.timeNodes
    .filter((one) => doomedSet.has(one.id))
    .sort((a, b) => {
      if ((a.parentId === null) !== (b.parentId === null)) return a.parentId === null ? -1 : 1;
      if (a.parentId !== b.parentId) return (a.parentId ?? "") < (b.parentId ?? "") ? -1 : 1;
      return a.position - b.position;
    })
    .map((one) => ({ id: one.id, parent_id: one.parentId, position: one.position, kind: one.kind, title: one.title, description: one.description }));
  const pinned = (at: string | null) => at !== null && doomedSet.has(at);
  const existence = (kind: "concept" | "relation", cards: readonly (Concept | Relation)[]) =>
    cards
      .filter((card) => pinned(card.existsFrom) || pinned(card.existsUntil))
      .map((card) => ({
        cardKind: kind,
        id: card.id,
        fields: [
          ...(pinned(card.existsFrom) ? [["exists_from", card.existsFrom]] : []),
          ...(pinned(card.existsUntil) ? [["exists_until", card.existsUntil]] : []),
        ],
      }));
  return tomb("timePointRemove", id, {
    rootId: id,
    rootParentId: root.parentId,
    siblingsAfter: byPosition(work.timeNodes.filter((one) => one.parentId === root.parentId && one.id !== id)).map((one) => one.id),
    nodes: rows,
    references: {
      planNodes: work.nodes.filter((one) => pinned(one.timePointId)).map((one) => ({ id: one.id, time_point_id: one.timePointId })),
      textRefs: work.nodes.flatMap((one) => one.textRefs).filter((one) => pinned(one.timePointId)).map((one) => ({ id: one.id, time_point_id: one.timePointId })),
      chapters: work.chapters.filter((one) => pinned(one.timePointId)).map((one) => ({ id: one.id, time_point_id: one.timePointId })),
      snapshots: [
        ...work.concepts.flatMap((card) => snapshotRows("concept", card)),
        ...work.relations.flatMap((card) => snapshotRows("relation", card)),
      ].filter((row) => doomedSet.has(row.time_point_id)),
      existence: [...existence("concept", work.concepts), ...existence("relation", work.relations)],
      fieldValues: [],
    },
  });
}

function planTomb(work: Work, id: string): TombstoneRead {
  const doomed = planSubtree(work, id);
  const root = nodeIn(work, id);
  const rows = doomed.map((one) => nodeIn(work, one));
  return tomb("planNodeRemove", id, {
    rootId: id,
    rootParentId: root.parentId,
    siblingsAfter: byPosition(work.nodes.filter((one) => one.lineId === root.lineId && one.parentId === root.parentId && one.id !== id)).map(
      (one) => one.id,
    ),
    nodes: rows.map((one) => ({
      id: one.id, line_id: one.lineId, parent_id: one.parentId, position: one.position, title: one.title, body: one.body,
      time_point_id: one.timePointId,
    })),
    textRefs: rows.flatMap((one) => byPosition(one.textRefs).map((item) => snakeRef(one.id, item))),
  });
}

function relationPayload(card: Relation): Record<string, unknown> {
  return {
    relation: {
      id: card.id, a_id: card.aId, b_id: card.bId, type: card.type, directed: card.directed ? 1 : 0, description: card.description,
      exists_from: card.existsFrom, exists_until: card.existsUntil, value: card.value,
    },
    snapshots: snapshotRows("relation", card),
    fieldValues: [],
  };
}

function relationTomb(work: Work, id: string): TombstoneRead {
  const found = work.relations.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no relation ${id}`);
  return tomb("relationRemove", id, relationPayload(found));
}

function conceptTomb(work: Work, id: string): TombstoneRead {
  const found = work.concepts.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no concept ${id}`);
  return tomb("conceptRemove", id, {
    concept: {
      id, title: found.title, type: found.type, description: found.description, exists_from: found.existsFrom, exists_until: found.existsUntil,
    },
    snapshots: snapshotRows("concept", found),
    fieldValues: [],
    relations: work.relations
      .filter((one) => one.aId === id || one.bId === id)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map(relationPayload),
  });
}

function refTomb(work: Work, nodeId: string, refId: string): TombstoneRead {
  const holder = nodeIn(work, nodeId);
  const found = holder.textRefs.find((one) => one.id === refId);
  if (found === undefined) throw new Error(`no ref ${refId}`);
  return tomb("planNodeRefRemove", refId, {
    textRef: camelRef(nodeId, found),
    siblingsAfter: byPosition(holder.textRefs.filter((one) => one.id !== refId)).map((one) => one.id),
  });
}

// ---------------------------------------------------------------------------
// 条目
// ---------------------------------------------------------------------------

let serial = 0;

function item(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  settled: Partial<ChangeItemView> = {},
): ChangeItemView {
  serial += 1;
  const id = `item-${String(serial).padStart(3, "0")}`;
  return {
    id,
    setId: "set-1",
    position: 0,
    kind,
    target,
    payload,
    rationale: "",
    base,
    variantGroup: "",
    variantIndex: 0,
    editedByAuthor: false,
    originalPayload: null,
    status: "pending",
    application: null,
    adoptedAt: null,
    revertedAt: null,
    outcomeNote: null,
    derivedFromItemId: null,
    versionRootId: id,
    versionNumber: 1,
    ...settled,
  };
}

// ---------------------------------------------------------------------------
// 三段
// ---------------------------------------------------------------------------

type Expect<T> = { outcome: string; apply: T | null };
type Case = { name: string; work: Work; item: ChangeItemView; expect: Expect<ChangeApply> };
type RecordCase = { name: string; apply: ChangeApply; before: Work; after: Work; receipt: ApplyReceipt; expect: Application | null };
type UndoCase = { name: string; item: ChangeItemView; now: Work; tombstone: TombstoneRead | null; expect: Expect<UndoApply> };

const cases: Case[] = [];
const records: RecordCase[] = [];
const undo: UndoCase[] = [];

function judge(name: string, work: Work, one: ChangeItemView): void {
  const verdict = assess(one, workTextOf(work, {}));
  const apply = "apply" in verdict ? verdict.apply : null;
  cases.push({ name, work, item: one, expect: { outcome: verdict.outcome, apply } });
}

/** 写成了（拿到墓碑 id）记一条；没拿到墓碑 id 记不下来（`null`）。两条都由 `applicationOf` 现算。 */
function record(name: string, apply: ChangeApply, before: Work, after: Work): void {
  for (const [suffix, tombstoneId] of [["拿到墓碑", "tomb-1"], ["没拿到墓碑", null]] as const) {
    const receipt: ApplyReceipt = { createdId: null, tombstoneId };
    records.push({ name: `${name} · ${suffix}`, apply, before, after, receipt, expect: applicationOf(apply, undoWorkOf(before), undoWorkOf(after), receipt) });
  }
}

function adopted(kind: string, applicationKind: string, targetId: string, target: Record<string, unknown>, base: Record<string, unknown>): ChangeItemView {
  return item(kind, target, {}, base, {
    status: "adopted",
    application: { kind: applicationKind, targetId, tombstoneId: "tomb-1" },
    adoptedAt: "2026-11-02T00:00:00Z",
  });
}

function revert(name: string, one: ChangeItemView, now: Work, tombstone: TombstoneRead | null): void {
  const verdict = assessUndo(one, undoWorkOf(now), tombstone);
  undo.push({ name, item: one, now, tombstone, expect: { outcome: verdict.outcome, apply: verdict.outcome === "revertible" ? verdict.apply : null } });
}

// --- chapter.remove -------------------------------------------------------

{
  const kind = "chapter.remove";
  const pick = (id: string) => item(kind, { chapterId: id }, { chapterId: id }, chapterRemoveBase(BOOK, id));
  judge(`${kind} · 章在`, book(), pick("c2"));
  judge(`${kind} · 章已经不在`, book((work) => dropChapter(work, "c2")), pick("c2"));
  judge(`${kind} · payload 没有 chapterId`, book(), item(kind, { chapterId: "c2" }, {}, chapterRemoveBase(BOOK, "c2")));
  judge(`${kind} · chapterId 是空串`, book(), item(kind, { chapterId: "" }, { chapterId: "" }, {}));

  const after = book((work) => dropChapter(work, "c2"));
  record(kind, { to: "chapterRemove", id: "c2" }, book(), after);

  const one = () => adopted(kind, "chapterRemove", "c2", { chapterId: "c2" }, chapterRemoveBase(BOOK, "c2"));
  const stone = chapterTomb(BOOK, "c2");
  revert(`${kind} · 撤得回`, one(), after, stone);
  revert(`${kind} · 撤得回 · 钉着时刻、节拍有范围的那一章`, adopted(kind, "chapterRemove", "c1", { chapterId: "c1" }, chapterRemoveBase(BOOK, "c1")), book((work) => dropChapter(work, "c1")), chapterTomb(BOOK, "c1"));
  revert(`${kind} · 不是已采纳`, item(kind, { chapterId: "c2" }, {}, chapterRemoveBase(BOOK, "c2"), { status: "rejected" }), after, stone);
  revert(`${kind} · 没有采纳记录`, item(kind, { chapterId: "c2" }, {}, chapterRemoveBase(BOOK, "c2"), { status: "adopted" }), after, stone);
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 墓碑是别的类`, one(), after, { ...stone, kind: "beatRemove" });
  revert(`${kind} · 墓碑是别的章`, one(), after, { ...stone, targetId: "c3" });
  revert(`${kind} · 章 id 又有了`, one(), book(), stone);
  revert(`${kind} · 节拍 id 被占`, one(), book((work) => {
    dropChapter(work, "c2");
    chapterIn(work, "c3").beats.push(beat("b3", 0, "另一拍", null, null));
  }), stone);
  revert(`${kind} · 卷没了`, one(), book((work) => {
    dropChapter(work, "c2");
    work.volumes = [];
    work.chapters.forEach((chapterOne) => (chapterOne.volumeId = null));
  }), stone);
  revert(`${kind} · 那一卷的先后变了`, one(), book((work) => {
    dropChapter(work, "c2");
    chapterIn(work, "c3").position = 0;
    chapterIn(work, "c1").position = 1;
  }), stone);
  revert(`${kind} · 钉的时刻没了`, adopted(kind, "chapterRemove", "c1", { chapterId: "c1" }, chapterRemoveBase(BOOK, "c1")), book((work) => {
    dropChapter(work, "c1");
    dropTime(work, "t1");
  }), chapterTomb(BOOK, "c1"));
  revert(`${kind} · 对应正文原来那个位置被占`, one(), book((work) => {
    dropChapter(work, "c2");
    nodeIn(work, "n1").textRefs.push(ref("r9", 1, ["c3", null], ["c3", null], null));
  }), stone);
  revert(`${kind} · 对应正文另一端那一章没了`, one(), book((work) => {
    dropChapter(work, "c2");
    dropChapter(work, "c4");
  }), stone);
}

// --- beat.remove ----------------------------------------------------------

{
  const kind = "beat.remove";
  const pick = (id: string) => item(kind, { beatId: id }, { beatId: id }, beatRemoveBase(BOOK, id));
  judge(`${kind} · 节拍在`, book(), pick("b2"));
  judge(`${kind} · 节拍在 · 还没定范围`, book(), pick("b3"));
  judge(`${kind} · 节拍已经不在`, book((work) => dropBeat(work, "b2")), pick("b2"));
  judge(`${kind} · 那一章没了`, book((work) => dropChapter(work, "c2")), pick("b3"));
  judge(`${kind} · payload 没有 beatId`, book(), item(kind, { beatId: "b2" }, {}, beatRemoveBase(BOOK, "b2")));

  const after = book((work) => dropBeat(work, "b2"));
  record(kind, { to: "beatRemove", id: "b2" }, book(), after);

  const one = () => adopted(kind, "beatRemove", "b2", { beatId: "b2" }, beatRemoveBase(BOOK, "b2"));
  const stone = beatTomb(BOOK, "b2");
  revert(`${kind} · 撤得回`, one(), after, stone);
  revert(`${kind} · 撤得回 · 没定范围的那一拍`, adopted(kind, "beatRemove", "b3", { beatId: "b3" }, beatRemoveBase(BOOK, "b3")), book((work) => dropBeat(work, "b3")), beatTomb(BOOK, "b3"));
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 节拍 id 又有了`, one(), book(), stone);
  revert(`${kind} · 那一章没了`, one(), book((work) => dropChapter(work, "c1")), stone);
  revert(`${kind} · 那一章的节拍先后变了`, one(), book((work) => {
    dropBeat(work, "b2");
    chapterIn(work, "c1").beats.push(beat("b9", 1, "新的一拍", null, null));
  }), stone);
  revert(`${kind} · 范围出了正文`, one(), book((work) => {
    dropBeat(work, "b2");
    chapterIn(work, "c1").text = "雨下了一夜。";
  }), stone);
  revert(`${kind} · 范围压到别的节拍`, one(), book((work) => {
    dropBeat(work, "b2");
    chapterIn(work, "c1").beats[0].range = { start: 0, end: 8 };
  }), stone);
}

// --- time.point.remove ----------------------------------------------------

{
  const kind = "time.point.remove";
  const pick = (id: string) => item(kind, { id }, {}, timeRemoveBase(BOOK, id));
  judge(`${kind} · 时刻在`, book(), pick("t3"));
  judge(`${kind} · 时刻在 · 有东西钉着`, book(), pick("t1"));
  judge(`${kind} · 分组在`, book(), pick("f1"));
  judge(`${kind} · 改过名`, book((work) => (work.timeNodes[3].title = "清明前后")), pick("t3"));
  judge(`${kind} · 已经不在`, book((work) => dropTime(work, "t3")), pick("t3"));
  judge(`${kind} · 提议那一刻就不在`, book(), item(kind, { id: "t3" }, {}, { exists: false, title: null }));
  judge(`${kind} · target 没有 id`, book(), item(kind, {}, {}, timeRemoveBase(BOOK, "t3")));

  const after = book((work) => dropTime(work, "t1"));
  record(kind, { to: "timePointRemove", id: "t1" }, book(), after);

  const one = () => adopted(kind, "timePointRemove", "t1", { id: "t1" }, timeRemoveBase(BOOK, "t1"));
  const stone = timeTomb(BOOK, "t1");
  revert(`${kind} · 撤得回 · 清掉的那几格还空着`, one(), after, stone);
  revert(`${kind} · 撤得回 · 整个分组`, adopted(kind, "timePointRemove", "f1", { id: "f1" }, timeRemoveBase(BOOK, "f1")), book((work) => dropTime(work, "f1")), timeTomb(BOOK, "f1"));
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 时刻 id 又有了`, one(), book(), stone);
  revert(`${kind} · 原来那个分组没了`, one(), book((work) => {
    dropTime(work, "t1");
    work.timeNodes = work.timeNodes.filter((time) => time.id !== "f1");
    work.timeNodes.forEach((time) => (time.parentId = time.parentId === "f1" ? null : time.parentId));
  }), stone);
  revert(`${kind} · 那一组的先后变了`, one(), book((work) => {
    dropTime(work, "t1");
    work.timeNodes.push({ id: "t4", parentId: "f1", position: 2, kind: "point", title: "春分", description: "" });
  }), stone);
  revert(`${kind} · 章又钉上了别的时刻`, one(), book((work) => {
    dropTime(work, "t1");
    chapterIn(work, "c1").timePointId = "t3";
  }), stone);
  revert(`${kind} · 那一刻的描述版本又有了`, one(), book((work) => {
    dropTime(work, "t1");
    work.concepts[0].snapshots = { t1: "又写了一份。" };
  }), stone);
  revert(`${kind} · 登场那一端又设上了`, one(), book((work) => {
    dropTime(work, "t1");
    work.concepts[1].existsFrom = "t3";
  }), stone);
  revert(`${kind} · 计划节点又钉上了别的时刻`, adopted(kind, "timePointRemove", "f1", { id: "f1" }, timeRemoveBase(BOOK, "f1")), book((work) => {
    dropTime(work, "f1");
    nodeIn(work, "n1").timePointId = "t3";
  }), timeTomb(BOOK, "f1"));
}

// --- plan.node.remove -----------------------------------------------------

{
  const kind = "plan.node.remove";
  const pick = (id: string) => item(kind, { id }, {}, planRemoveBase(BOOK, id));
  judge(`${kind} · 节点在`, book(), pick("n3"));
  judge(`${kind} · 节点在 · 带子节点和对应正文`, book(), pick("n1"));
  judge(`${kind} · 改过名`, book((work) => (nodeIn(work, "n3").title = "改了名的节点")), pick("n3"));
  judge(`${kind} · 已经不在`, book((work) => dropNode(work, "n3")), pick("n3"));
  judge(`${kind} · 提议那一刻就不在`, book(), item(kind, { id: "n3" }, {}, { exists: false, id: "n3", title: null, descendants: [], text_ref_count: 0 }));
  judge(`${kind} · target 没有 id`, book(), item(kind, {}, {}, planRemoveBase(BOOK, "n3")));

  const after = book((work) => dropNode(work, "n1"));
  record(kind, { to: "planNodeRemove", id: "n1" }, book(), after);

  const one = () => adopted(kind, "planNodeRemove", "n1", { id: "n1" }, planRemoveBase(BOOK, "n1"));
  const stone = planTomb(BOOK, "n1");
  revert(`${kind} · 撤得回 · 连子节点`, one(), after, stone);
  revert(`${kind} · 撤得回 · 没有对应正文的那一个`, adopted(kind, "planNodeRemove", "n3", { id: "n3" }, planRemoveBase(BOOK, "n3")), book((work) => dropNode(work, "n3")), planTomb(BOOK, "n3"));
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 节点 id 又有了`, one(), book(), stone);
  revert(`${kind} · 那条线没了`, one(), book((work) => {
    work.lines = [];
    work.nodes = [];
  }), stone);
  revert(`${kind} · 那一层的先后变了`, one(), book((work) => {
    dropNode(work, "n1");
    work.nodes.push(node("n4", null, 2, "后来加的", null, []));
  }), stone);
  revert(`${kind} · 对应正文的那一章没了`, one(), book((work) => {
    dropNode(work, "n1");
    dropChapter(work, "c2");
  }), stone);
}

// --- relation.remove ------------------------------------------------------

{
  const kind = "relation.remove";
  const pick = (id: string, base: Record<string, unknown> = relationRemoveBase(BOOK, id)) => item(kind, { id }, {}, base);
  judge(`${kind} · 关系在`, book(), pick("rel1"));
  judge(`${kind} · 改过分类`, book((work) => (work.relations[0].type = "师徒")), pick("rel1"));
  judge(`${kind} · 改过线上的字`, book((work) => (work.relations[0].value = "故交")), pick("rel1"));
  judge(`${kind} · 只改了描述`, book((work) => (work.relations[0].description = "多年未见。")), pick("rel1"));
  // 迁移之前记的老提议：base 里没有 `value`，那时的 `type` 就是线上的字。
  const legacy = { exists: true, id: "rel1", a_id: "k1", b_id: "k2", type: "旧识", description: "" };
  judge(`${kind} · 老提议 · 线上的字没变`, book(), pick("rel1", legacy));
  judge(`${kind} · 老提议 · 线上的字变了`, book((work) => (work.relations[0].value = "故交")), pick("rel1", legacy));
  judge(`${kind} · 已经不在`, book((work) => dropRelation(work, "rel1")), pick("rel1"));
  judge(`${kind} · 提议那一刻就不在`, book(), pick("rel1", { exists: false, id: "rel1" }));
  judge(`${kind} · target 没有 id`, book(), item(kind, {}, {}, relationRemoveBase(BOOK, "rel1")));

  const after = book((work) => dropRelation(work, "rel1"));
  record(kind, { to: "relationRemove", id: "rel1" }, book(), after);

  const one = () => adopted(kind, "relationRemove", "rel1", { id: "rel1" }, relationRemoveBase(BOOK, "rel1"));
  const stone = relationTomb(BOOK, "rel1");
  revert(`${kind} · 撤得回`, one(), after, stone);
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 关系 id 又有了`, one(), book(), stone);
  revert(`${kind} · 一端的概念卡没了`, one(), book((work) => dropConcept(work, "k2")), stone);
  const pinnedBook = book((work) => (work.relations[0].existsFrom = "t3"));
  revert(`${kind} · 登场那一刻没了`, one(), book((work) => {
    dropRelation(work, "rel1");
    dropTime(work, "t3");
  }), relationTomb(pinnedBook, "rel1"));
}

// --- card.remove ----------------------------------------------------------

{
  const kind = "card.remove";
  const pick = (id: string, base: Record<string, unknown> = conceptRemoveBase(BOOK, id)) => item(kind, { kind: "concept", id }, {}, base);
  judge(`${kind} · 卡在 · 连带两张关系卡`, book(), pick("k1"));
  judge(`${kind} · 卡在 · target 不带 kind`, book(), item(kind, { id: "k3" }, {}, conceptRemoveBase(BOOK, "k3")));
  judge(`${kind} · 改过名`, book((work) => (work.concepts[0].title = "沈砚之")), pick("k1"));
  judge(`${kind} · 只改了描述`, book((work) => (work.concepts[0].description = "后来写的。")), pick("k1"));
  judge(`${kind} · 连带的关系卡多了一张`, book((work) => work.relations.push(relation("rel3", "k3", "k1", "", "惦记", false))), pick("k1"));
  judge(`${kind} · 连带的关系卡少了一张`, book((work) => dropRelation(work, "rel2")), pick("k1"));
  judge(`${kind} · 已经不在`, book((work) => dropConcept(work, "k1")), pick("k1"));
  judge(`${kind} · 提议那一刻就不在`, book(), pick("k1", { exists: false, id: "k1" }));
  judge(`${kind} · target 没有 id`, book(), item(kind, { kind: "concept" }, {}, conceptRemoveBase(BOOK, "k1")));
  judge(`${kind} · target 是关系卡`, book(), item(kind, { kind: "relation", id: "rel1" }, {}, {}));

  const after = book((work) => dropConcept(work, "k1"));
  record(kind, { to: "conceptRemove", id: "k1" }, book(), after);

  const one = () => adopted(kind, "conceptRemove", "k1", { kind: "concept", id: "k1" }, conceptRemoveBase(BOOK, "k1"));
  const stone = conceptTomb(BOOK, "k1");
  revert(`${kind} · 撤得回 · 连同两张关系卡`, one(), after, stone);
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 卡 id 又有了`, one(), book(), stone);
  revert(`${kind} · 连带的一张关系卡 id 又有了`, one(), book((work) => {
    dropConcept(work, "k1");
    work.concepts.push(concept("k9", "新卡", "人物"));
    work.relations.push(relation("rel2", "k9", "k3", "", "收着", true));
  }), stone);
  revert(`${kind} · 连带关系卡的另一端没了`, one(), book((work) => {
    dropConcept(work, "k1");
    dropConcept(work, "k2");
  }), stone);
  revert(`${kind} · 描述版本那一刻没了`, one(), book((work) => {
    dropConcept(work, "k1");
    dropTime(work, "t1");
  }), stone);
}

// --- plan.node.ref.remove -------------------------------------------------

{
  const kind = "plan.node.ref.remove";
  const pick = (nodeId: string, refId: string, base: Record<string, unknown> = refRemoveBase(BOOK, nodeId, refId)) =>
    item(kind, { node_id: nodeId, ref_id: refId }, {}, base);
  judge(`${kind} · 那一段在`, book(), pick("n1", "r1"));
  judge(`${kind} · 那一段在 · 带时刻`, book(), pick("n1", "r2"));
  judge(`${kind} · 起止变了`, book((work) => (nodeIn(work, "n1").textRefs[0].to = { chapterId: "c1", beatId: "b1" })), pick("n1", "r1"));
  judge(`${kind} · 时刻变了`, book((work) => (nodeIn(work, "n1").textRefs[0].timePointId = "t3")), pick("n1", "r1"));
  judge(`${kind} · 起止变了 · 老提议 base 里没有那几格`, book((work) => (nodeIn(work, "n1").textRefs[0].to = { chapterId: "c1", beatId: "b1" })), pick("n1", "r1", { exists: true, node_id: "n1", title: "她等到了信" }));
  judge(`${kind} · 那一段已经不在`, book((work) => dropRef(work, "n1", "r1")), pick("n1", "r1"));
  judge(`${kind} · 节点已经不在`, book((work) => dropNode(work, "n1")), pick("n1", "r1"));
  judge(`${kind} · target 没有 ref_id`, book(), item(kind, { node_id: "n1" }, {}, refRemoveBase(BOOK, "n1", "r1")));

  const after = book((work) => dropRef(work, "n1", "r1"));
  record(kind, { to: "planNodeRefRemove", nodeId: "n1", refId: "r1" }, book(), after);

  const one = () => adopted(kind, "planNodeRefRemove", "r1", { node_id: "n1", ref_id: "r1" }, refRemoveBase(BOOK, "n1", "r1"));
  const stone = refTomb(BOOK, "n1", "r1");
  revert(`${kind} · 撤得回`, one(), after, stone);
  revert(`${kind} · 撤得回 · 带时刻的那一段`, adopted(kind, "planNodeRefRemove", "r2", { node_id: "n1", ref_id: "r2" }, refRemoveBase(BOOK, "n1", "r2")), book((work) => dropRef(work, "n1", "r2")), refTomb(BOOK, "n1", "r2"));
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 那一段 id 又有了`, one(), book(), stone);
  revert(`${kind} · 节点没了`, one(), book((work) => dropNode(work, "n1")), stone);
  revert(`${kind} · 一端的节拍没了`, one(), book((work) => {
    dropRef(work, "n1", "r1");
    dropBeat(work, "b1");
  }), stone);
  revert(`${kind} · 时刻没了`, adopted(kind, "planNodeRefRemove", "r2", { node_id: "n1", ref_id: "r2" }, refRemoveBase(BOOK, "n1", "r2")), book((work) => {
    dropRef(work, "n1", "r2");
    dropTime(work, "t3");
  }), refTomb(BOOK, "n1", "r2"));
  revert(`${kind} · 那个节点里的先后变了`, one(), book((work) => {
    dropRef(work, "n1", "r1");
    nodeIn(work, "n1").textRefs.push(ref("r9", 2, ["c3", null], ["c3", null], null));
  }), stone);
}

// ---------------------------------------------------------------------------
// 落盘：上面三层逐行展开，再往里（作品、条目、墓碑里的每一格）一行写完
// ---------------------------------------------------------------------------

function format(value: unknown, depth: number, indent = ""): string {
  if (depth === 0 || value === null || typeof value !== "object") return JSON.stringify(value);
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[\n${value.map((one) => inner + format(one, depth - 1, inner)).join(",\n")}\n${indent}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return "{}";
  return `{\n${entries.map(([key, one]) => `${inner}${JSON.stringify(key)}: ${format(one, depth - 1, inner)}`).join(",\n")}\n${indent}}`;
}

const WHY =
  "采纳搬到后端（设计 docs/ai-decide/design-adopt-on-backend.md 2.1）的对拍用例：判定（cases）、采纳记录（records）、撤回判定（undo）。" +
  "期望值是前端现在的判定跑出来冻住的（生成脚本 frontend/src/adoptCases.generate.test.ts，不许手改这份 json）；前端 adoptCases.contract.test.ts、" +
  "后端各拿同一份逐条比。kinds 是全部 69 类（= 前端 changeKinds()）；三段只写已经搬到后端的那几类（第 1 批：七类带墓碑的删除）。" +
  "作品（work / before / after / now）是 GET /work 那一份的形状；条目是 ChangeItemView；墓碑是 GET /tombstones/{id} 回的 {kind, targetId, payload}。" +
  "只比 outcome + apply：卡面上摆的字（detail、why、changedField）不进合同。records 里 expect 为 null = 记不下来（没拿到墓碑 id）。";

describe.runIf(process.env.WRITE_ADOPT_CASES === "1")("生成 contracts/adopt-cases.json", () => {
  it("写盘", () => {
    for (const section of [cases, records, undo]) {
      const names = section.map((one) => one.name);
      expect(new Set(names).size).toBe(names.length);
    }
    const body = { why: WHY, kinds: changeKinds().map((one) => one.kind), cases, records, undo };
    writeFileSync(OUT, `${format(body, 5)}\n`, "utf8");
  });
});
