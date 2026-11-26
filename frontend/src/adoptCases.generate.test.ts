import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import {
  assess,
  assessUndo,
  changeKinds,
  type ChangeApply,
  type TombstoneRead,
  type UndoApply,
} from "./changeList";
import { manuscriptParagraphRanges, shiftBeatRangesAtEdits } from "./manuscript";
import type { Beat, CardCategory, Chapter, Concept, FieldDef, Material, Note, NoteFolder, PlanNode, Relation, StoryLine, TextRef, Work, WritingRule } from "./types";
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
 * `records` 那一段是 5fb5022 那一次拿当时的 `applicationOf` 跑出来冻住的。第三步删掉了这 7 类的前端采纳写法（`applicationOf` 那几支，记录改由
 * 后端拼），前端再也跑不出来：从那以后重生成原样带上已经冻住的那几条（后端照它逐字对拍），~~现算~~。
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
/** 冻住的那一段（见抬头）：形状照原样，这一份不再读里面的格子。 */
type RecordCase = Record<string, unknown>;
type UndoCase = { name: string; item: ChangeItemView; now: Work; tombstone: TombstoneRead | null; expect: Expect<UndoApply> };

const cases: Case[] = [];
// 第 1 批（7 类删除）、第 2 批（15 类新增）、第 3 批（20 类整格改字）的采纳记录均已冻在 `contracts/adopt-cases.json` 的 `records` 里，前端 `applicationOf` 已删去这 42 支；
// 重生成时原样保留冻住的 `records`，后端 `test_adopt_contract.py` 照它逐字对拍。
const records: RecordCase[] = (JSON.parse(readFileSync(OUT, "utf8")) as { records: RecordCase[] }).records;
const undo: UndoCase[] = [];

function judge(name: string, work: Work, one: ChangeItemView): void {
  const verdict = assess(one, workTextOf(work, {}));
  // ~~章节正文那一种摘掉 `edits` 再冻（`withoutEdits`）~~：第 4 批正文两类搬到后端（单子 order-adopt-b4），后端要照 `edits` 挪节拍范围，`edits` 进合同、
  // 两边逐个比（`chapterWrites` 那一段另冻写完以后的整组范围）。之前三批没有一条是章节正文那一种，摘不摘都一样。
  const apply = "apply" in verdict ? verdict.apply : null;
  cases.push({ name, work, item: one, expect: { outcome: verdict.outcome, apply } });
}

/*
  ~~`record(name, apply, before, after)`：拿到墓碑 / 没拿到墓碑各记一条，由 `applicationOf` 现算~~——前端不再拼这 7 类的记录，`records` 原样带上冻住的那一份
  （见抬头）。各类那一段里原来那一行 `record(...)` 也跟着删了：拿的是删之前那一份书和删之后那一份（`after`），就是下面撤回那几条用的同一份。
*/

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

// ===========================================================================
// 第 2 批：新增 15 类（单子 order-adopt-b2）
// ===========================================================================

const FIELD_DEFS: FieldDef[] = [
  { id: "fld-note", name: "备注", type: "text", options: [] },
  {
    id: "fld-camp",
    name: "阵营",
    type: "single",
    options: [
      { id: "opt-a", label: "正派" },
      { id: "opt-b", label: "反派" },
    ],
  },
  {
    id: "fld-tags",
    name: "标签",
    type: "multi",
    options: [
      { id: "opt-x", label: "伏笔" },
      { id: "opt-y", label: "主线" },
    ],
  },
];

function category(
  id: string,
  kind: "concept" | "relation",
  name: string,
  position: number,
  extra: Partial<CardCategory> = {},
): CardCategory {
  return { id, kind, name, description: "", template: "", position, fields: [], ...extra };
}

function material(id: string, position: number, title: string, useWhen = "", body = ""): Material {
  return { id, position, title, useWhen, body };
}

function noteFolder(id: string, parentId: string | null, title: string): NoteFolder {
  return { id, parentId, title };
}

function note(id: string, folderId: string | null, body: string): Note {
  return { id, folderId, body, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" };
}

function writingRule(id: string, text: string, extra: Partial<WritingRule> = {}): WritingRule {
  return {
    id,
    text,
    enabled: true,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    sourceChangeItemId: null,
    scope: [],
    ...extra,
  };
}

function line(id: string, position: number, title: string, color: string, extra: Partial<StoryLine> = {}): StoryLine {
  return { id, position, title, color, description: "", fields: [], ...extra };
}

function adoptedAdd(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  application: Record<string, unknown>,
): ChangeItemView {
  return item(kind, target, payload, {}, { status: "adopted", application, adoptedAt: "2026-11-24T00:00:00Z" });
}

// --- time.point.add -------------------------------------------------------

{
  const kind = "time.point.add";
  const target = { parent_id: "f1", after_id: "t1" };
  const payload = { id: "t-new", title: "雨水", description: "雨落雾港。" };
  judge(`${kind} · 落在分组里`, book(), item(kind, target, payload, {}));
  judge(`${kind} · 最外层最前 · 老提议没铸 id、没给说明`, book(), item(kind, { parent_id: null, after_id: null }, { title: "冬至" }, {}));
  judge(`${kind} · 上级分组不在`, book(), item(kind, { parent_id: "f-gone", after_id: null }, payload, {}));
  judge(`${kind} · 上级是时间点不是分组`, book(), item(kind, { parent_id: "t3", after_id: null }, payload, {}));
  judge(`${kind} · 前一个不在这一层`, book(), item(kind, { parent_id: "f1", after_id: "t3" }, payload, {}));
  judge(`${kind} · 空标题`, book(), item(kind, target, { id: "t-new", title: "" }, {}));
  judge(`${kind} · 缺 parent_id`, book(), item(kind, { after_id: null }, payload, {}));

  const addedBook = book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
  });

  const rec = { kind: "timePointAdd", timeNodeId: "t-new", parentId: "f1", afterId: "t1", title: "雨水", description: "雨落雾港。" };
  const one = () => adoptedAdd(kind, target, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 改过标题`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "谷雨", description: "雨落雾港。" });
  }), null);
  revert(`${kind} · 改过说明`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "改过了。" });
  }), null);
  revert(`${kind} · 换了上级`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: null, position: 2, kind: "point", title: "雨水", description: "雨落雾港。" });
  }), null);
  revert(`${kind} · 挂了子时刻`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    work.timeNodes.push({ id: "t-sub", parentId: "t-new", position: 0, kind: "point", title: "子刻", description: "" });
  }), null);
  revert(`${kind} · 计划节点钉上去了`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    nodeIn(work, "n3").timePointId = "t-new";
  }), null);
  revert(`${kind} · 对应正文钉上去了`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    nodeIn(work, "n1").textRefs[0].timePointId = "t-new";
  }), null);
  revert(`${kind} · 章钉上去了`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    chapterIn(work, "c2").timePointId = "t-new";
  }), null);
  revert(`${kind} · 卡片写了快照`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    work.concepts[0].snapshots["t-new"] = "这一刻的样子。";
  }), null);
  revert(`${kind} · 卡片设了退场时间`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    work.relations[0].existsUntil = "t-new";
  }), null);
  revert(`${kind} · 已经不在`, one(), book(), null);
}

// --- time.folder.add ------------------------------------------------------

{
  const kind = "time.folder.add";
  const payload = { folderId: "f-new", parentId: null, afterId: "f1", title: "仲春", description: "二月。" };
  judge(`${kind} · 落在最外层`, book(), item(kind, { parentId: null, afterId: "f1" }, payload, {}));
  judge(`${kind} · 落在分组里、没给说明`, book(), item(kind, { parentId: "f1", afterId: null }, { folderId: "f-new", parentId: "f1", afterId: null, title: "子组" }, {}));
  judge(`${kind} · 上级是时间点`, book(), item(kind, {}, { ...payload, parentId: "t3", afterId: null }, {}));
  judge(`${kind} · 前一个不在这一层`, book(), item(kind, {}, { ...payload, parentId: null, afterId: "t1" }, {}));
  judge(`${kind} · 标题全是空白`, book(), item(kind, {}, { ...payload, title: "   " }, {}));

  const addedBook = book((work) => {
    work.timeNodes.push({ id: "f-new", parentId: null, position: 1, kind: "folder", title: "仲春", description: "二月。" });
  });

  const rec = { kind: "timeFolderAdd", folderId: "f-new", parentId: null, afterId: "f1", title: "仲春", description: "二月。" };
  const one = () => adoptedAdd(kind, { parentId: null, afterId: "f1" }, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 改过名`, one(), book((work) => {
    work.timeNodes.push({ id: "f-new", parentId: null, position: 1, kind: "folder", title: "晚春", description: "二月。" });
  }), null);
  revert(`${kind} · 里面放了东西`, one(), book((work) => {
    work.timeNodes.push({ id: "f-new", parentId: null, position: 1, kind: "folder", title: "仲春", description: "二月。" });
    work.timeNodes.push({ id: "t-in", parentId: "f-new", position: 0, kind: "point", title: "春分", description: "" });
  }), null);
}

// --- plan.node.add --------------------------------------------------------

{
  const kind = "plan.node.add";
  const withFieldsBook = () => book((work) => {
    work.lines[0].fields = structuredClone(FIELD_DEFS);
  });
  const target = { line_id: "L1", parent_id: null, after_id: "n1" };
  const payload = { id: "n-new", title: "拆信", body: "她拆开了旧信。" };
  const values = { "fld-note": "关键", "fld-camp": "opt-a", "fld-tags": ["opt-x"] };
  const payloadWithValues = { ...payload, values };

  judge(`${kind} · 顶层不带字段`, book(), item(kind, target, payload, {}));
  judge(`${kind} · 子节点带合法字段值`, withFieldsBook(), item(kind, { line_id: "L1", parent_id: "n1", after_id: "n2" }, payloadWithValues, {}));
  judge(`${kind} · 故事线不在`, book(), item(kind, { line_id: "L-gone", parent_id: null, after_id: null }, payload, {}));
  judge(`${kind} · 上级节点不在`, book(), item(kind, { line_id: "L1", parent_id: "n-gone", after_id: null }, payload, {}));
  judge(`${kind} · 前一个不在这一组`, book(), item(kind, { line_id: "L1", parent_id: null, after_id: "n2" }, payload, {}));
  judge(`${kind} · 字段不在模板里`, book(), item(kind, target, payloadWithValues, {}));
  judge(`${kind} · 选项不在字段里`, withFieldsBook(), item(kind, target, { ...payload, values: { "fld-camp": "opt-bad" } }, {}));
  judge(`${kind} · values 是空对象认不出`, withFieldsBook(), item(kind, target, { ...payload, values: {} }, {}));
  judge(`${kind} · 缺 id`, book(), item(kind, target, { title: "拆信" }, {}));

  const addedBook = book((work) => {
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [], timePointId: null, fieldValues: {} });
  });

  const rec = { kind: "planNodeAdd", planNodeId: "n-new", lineId: "L1", parentId: null, afterId: "n1", title: "拆信", body: "她拆开了旧信。" };
  const one = (p: Record<string, unknown> = payload) => adoptedAdd(kind, target, p, rec);
  revert(`${kind} · 撤得回 · 不带字段`, one(), addedBook, null);
  revert(`${kind} · 撤得回 · 带字段值且空值未存`, one({ ...payload, values: { "fld-note": "关键", "fld-camp": null } }), book((work) => {
    work.lines[0].fields = structuredClone(FIELD_DEFS);
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [], timePointId: null, fieldValues: { "fld-note": "关键" } });
  }), null);
  revert(`${kind} · 改过正文`, one(), book((work) => {
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "改过了。", textRefs: [], timePointId: null, fieldValues: {} });
  }), null);
  revert(`${kind} · 钉了时间点`, one(), book((work) => {
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [], timePointId: "t1", fieldValues: {} });
  }), null);
  revert(`${kind} · 字段值改过`, one(payloadWithValues), book((work) => {
    work.lines[0].fields = structuredClone(FIELD_DEFS);
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [], timePointId: null, fieldValues: { "fld-note": "改过", "fld-camp": "opt-a", "fld-tags": ["opt-x"] } });
  }), null);
  revert(`${kind} · 底下挂了子节点`, one(), book((work) => {
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [], timePointId: null, fieldValues: {} });
    work.nodes.push(node("n-child", "n-new", 0, "子节点", null, []));
  }), null);
  revert(`${kind} · 挂了对应正文`, one(), book((work) => {
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [ref("r-new", 0, ["c1", null], ["c1", null], null)], timePointId: null, fieldValues: {} });
  }), null);
}

// --- plan.node.ref.add ----------------------------------------------------

{
  const kind = "plan.node.ref.add";
  const target = { node_id: "n3" };
  const payload = { id: "r-new", from_chapter_id: "c1", from_beat_id: "b1", to_chapter_id: "c2", to_beat_id: null, time_point_id: "t1" };
  judge(`${kind} · 带节拍和时刻`, book(), item(kind, target, payload, {}));
  judge(`${kind} · 整章不带时刻`, book(), item(kind, target, { id: "r-new", from_chapter_id: "c3", from_beat_id: null, to_chapter_id: "c3", to_beat_id: null, time_point_id: null }, {}));
  judge(`${kind} · 节点不在`, book(), item(kind, { node_id: "n-gone" }, payload, {}));
  judge(`${kind} · 章不在`, book(), item(kind, target, { ...payload, from_chapter_id: "c-gone" }, {}));
  judge(`${kind} · 节拍不在那一章`, book(), item(kind, target, { ...payload, from_chapter_id: "c2", from_beat_id: "b1" }, {}));
  judge(`${kind} · 时刻不在`, book(), item(kind, target, { ...payload, time_point_id: "t-gone" }, {}));
  judge(`${kind} · 缺 from_beat_id 键`, book(), item(kind, target, { id: "r-new", from_chapter_id: "c1", to_chapter_id: "c2", to_beat_id: null, time_point_id: null }, {}));

  const addedBook = book((work) => {
    nodeIn(work, "n3").textRefs.push(ref("r-new", 0, ["c1", "b1"], ["c2", null], "t1"));
  });

  const rec = { kind: "planNodeRefAdd", nodeId: "n3", refId: "r-new", fromChapterId: "c1", fromBeatId: "b1", toChapterId: "c2", toBeatId: null, timePointId: "t1" };
  const one = () => adoptedAdd(kind, target, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 起止变了`, one(), book((work) => {
    nodeIn(work, "n3").textRefs.push(ref("r-new", 0, ["c1", "b2"], ["c2", null], "t1"));
  }), null);
  revert(`${kind} · 对应时间变了`, one(), book((work) => {
    nodeIn(work, "n3").textRefs.push(ref("r-new", 0, ["c1", "b1"], ["c2", null], null));
  }), null);
}

// --- chapter.add ----------------------------------------------------------

{
  const kind = "chapter.add";
  const payload = { chapterId: "c-new", volumeId: "v1", afterId: "c1", title: "夜雾", text: "雾起来了。", outline: "起雾。" };
  judge(`${kind} · 落在卷一 c1 后`, book(), item(kind, { volumeId: "v1", afterId: "c1" }, payload, {}));
  judge(`${kind} · 卷外最前`, book(), item(kind, { volumeId: null, afterId: null }, { ...payload, volumeId: null, afterId: null, text: "", outline: "" }, {}));
  judge(`${kind} · 卷不在`, book(), item(kind, {}, { ...payload, volumeId: "v-gone", afterId: null }, {}));
  judge(`${kind} · afterId 在别的卷`, book(), item(kind, {}, { ...payload, volumeId: "v1", afterId: "c4" }, {}));
  judge(`${kind} · 标题为空白`, book(), item(kind, {}, { ...payload, title: " " }, {}));
  judge(`${kind} · 缺 volumeId`, book(), item(kind, {}, { chapterId: "c-new", afterId: null, title: "夜雾", text: "", outline: "" }, {}));

  const addedBook = book((work) => {
    work.chapters.push(chapter("c-new", 1, "夜雾", "雾起来了。", null, [], "v1"));
    work.chapters[work.chapters.length - 1].outline = "起雾。";
  });

  const rec = { kind: "chapterAdd", chapterId: "c-new", volumeId: "v1", afterId: "c1", title: "夜雾", text: "雾起来了。", outline: "起雾。" };
  const one = () => adoptedAdd(kind, { volumeId: "v1", afterId: "c1" }, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 正文改过`, one(), book((work) => {
    const added = chapter("c-new", 1, "夜雾", "雾散了。", null, [], "v1");
    added.outline = "起雾。";
    work.chapters.push(added);
  }), null);
  revert(`${kind} · 钉了时间点`, one(), book((work) => {
    const added = chapter("c-new", 1, "夜雾", "雾起来了。", "t1", [], "v1");
    added.outline = "起雾。";
    work.chapters.push(added);
  }), null);
  revert(`${kind} · 里面加了节拍`, one(), book((work) => {
    const added = chapter("c-new", 1, "夜雾", "雾起来了。", null, [beat("b-in", 0, "起雾", null, null)], "v1");
    added.outline = "起雾。";
    work.chapters.push(added);
  }), null);
  revert(`${kind} · 对应正文终点落在这一章`, one(), book((work) => {
    const added = chapter("c-new", 1, "夜雾", "雾起来了。", null, [], "v1");
    added.outline = "起雾。";
    work.chapters.push(added);
    nodeIn(work, "n3").textRefs.push(ref("r-to", 0, ["c1", null], ["c-new", null], null));
  }), null);
}

// --- beat.add -------------------------------------------------------------

{
  const kind = "beat.add";
  const payloadUnset = { beatId: "b-new", chapterId: "c1", afterId: "b1", title: "回信", rangeStart: null, rangeEnd: null, color: "#64748b", tailFollowing: false };
  const payloadRange = { beatId: "b-new", chapterId: "c3", afterId: null, title: "进城", rangeStart: 0, rangeEnd: 5, color: "", tailFollowing: true };
  judge(`${kind} · 没定范围`, book(), item(kind, { chapterId: "c1", afterId: "b1" }, payloadUnset, {}));
  judge(`${kind} · 有范围且落得下`, book(), item(kind, { chapterId: "c3", afterId: null }, payloadRange, {}));
  judge(`${kind} · 范围出了正文（原文已变、照给采纳）`, book(), item(kind, { chapterId: "c3", afterId: null }, { ...payloadRange, rangeEnd: 99 }, {}));
  judge(`${kind} · 范围压到现有节拍（原文已变、照给采纳）`, book(), item(kind, { chapterId: "c1", afterId: null }, { ...payloadUnset, afterId: null, rangeStart: 2, rangeEnd: 8 }, {}));
  judge(`${kind} · 章不在`, book(), item(kind, {}, { ...payloadUnset, chapterId: "c-gone", afterId: null }, {}));
  judge(`${kind} · afterId 在别的章`, book(), item(kind, {}, { ...payloadUnset, chapterId: "c1", afterId: "b3" }, {}));
  judge(`${kind} · 半边范围认不出`, book(), item(kind, {}, { ...payloadUnset, rangeStart: 0, rangeEnd: null }, {}));
  judge(`${kind} · tailFollowing 不是布尔`, book(), item(kind, {}, { ...payloadUnset, tailFollowing: 1 }, {}));

  const addedBook = book((work) => {
    chapterIn(work, "c3").beats.push({ id: "b-new", position: 0, title: "进城", range: { start: 0, end: 5 }, color: "", tailFollowing: true });
  });

  const rec = { kind: "beatAdd", ...payloadRange };
  const one = () => adoptedAdd(kind, { chapterId: "c3", afterId: null }, payloadRange, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 范围变了`, one(), book((work) => {
    chapterIn(work, "c3").beats.push({ id: "b-new", position: 0, title: "进城", range: { start: 0, end: 6 }, color: "", tailFollowing: true });
  }), null);
  revert(`${kind} · 对应正文指着它`, one(), book((work) => {
    chapterIn(work, "c3").beats.push({ id: "b-new", position: 0, title: "进城", range: { start: 0, end: 5 }, color: "", tailFollowing: true });
    nodeIn(work, "n3").textRefs.push(ref("r-b", 0, ["c3", "b-new"], ["c3", "b-new"], null));
  }), null);
}

// --- volume.add -----------------------------------------------------------

{
  const kind = "volume.add";
  const payload = { volumeId: "v-new", afterId: "v1", title: "第三卷", outline: "雾散。" };
  judge(`${kind} · 落在 v1 后带卷纲`, book(), item(kind, { afterId: "v1" }, payload, {}));
  judge(`${kind} · 最前空卷纲`, book(), item(kind, { afterId: null }, { ...payload, afterId: null, outline: "" }, {}));
  judge(`${kind} · afterId 不在`, book(), item(kind, { afterId: "v-gone" }, { ...payload, afterId: "v-gone" }, {}));
  judge(`${kind} · 空标题`, book(), item(kind, {}, { ...payload, title: "" }, {}));

  const addedBook = book((work) => {
    work.volumes.push({ id: "v-new", position: 1, title: "第三卷", outline: "雾散。" });
  });

  const rec = { kind: "volumeAdd", ...payload };
  const one = () => adoptedAdd(kind, { afterId: "v1" }, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 卷纲改过`, one(), book((work) => {
    work.volumes.push({ id: "v-new", position: 1, title: "第三卷", outline: "改过。" });
  }), null);
  revert(`${kind} · 卷里加了章`, one(), book((work) => {
    work.volumes.push({ id: "v-new", position: 1, title: "第三卷", outline: "雾散。" });
    work.chapters.push(chapter("c-in", 0, "新章", "", null, [], "v-new"));
  }), null);
}

// --- story_line.add -------------------------------------------------------

{
  const kind = "story_line.add";
  const target = { after_id: "L1" };
  const payloadLegacy = { id: "L-new", title: "暗线", color: "#2563eb" };
  const payloadFull = { id: "L-new", title: "暗线", color: "#2563eb", description: "查信。", fields: structuredClone(FIELD_DEFS) };
  judge(`${kind} · 老提议不带描述和模板`, book(), item(kind, target, payloadLegacy, {}));
  judge(`${kind} · 最前带描述和模板`, book(), item(kind, { after_id: null }, payloadFull, {}));
  judge(`${kind} · after_id 不在`, book(), item(kind, { after_id: "L-gone" }, payloadLegacy, {}));
  judge(`${kind} · 模板里字段重名认不出`, book(), item(kind, target, {
    ...payloadLegacy,
    fields: [
      { id: "f1", name: "方向", type: "text", options: [] },
      { id: "f2", name: " 方向 ", type: "text", options: [] },
    ],
  }, {}));

  const addedBook = book((work) => {
    work.lines.push(line("L-new", 1, "暗线", "#2563eb", { description: "查信。", fields: structuredClone(FIELD_DEFS) }));
  });

  const rec = { kind: "storyLineAdd", lineId: "L-new", afterId: "L1", title: "暗线", color: "#2563eb" };
  const one = (p: Record<string, unknown> = payloadFull) => adoptedAdd(kind, target, p, rec);
  revert(`${kind} · 撤得回 · 带描述和模板`, one(), addedBook, null);
  revert(`${kind} · 撤得回 · 老提议`, one(payloadLegacy), book((work) => {
    work.lines.push(line("L-new", 1, "暗线", "#2563eb"));
  }), null);
  revert(`${kind} · 模板改过`, one(), book((work) => {
    work.lines.push(line("L-new", 1, "暗线", "#2563eb", { description: "查信。", fields: [] }));
  }), null);
  revert(`${kind} · 线下加了节点`, one(), book((work) => {
    work.lines.push(line("L-new", 1, "暗线", "#2563eb", { description: "查信。", fields: structuredClone(FIELD_DEFS) }));
    work.nodes.push({ id: "n-in", lineId: "L-new", parentId: null, position: 0, title: "节点", body: "", textRefs: [], timePointId: null, fieldValues: {} });
  }), null);
}

// --- relation.add ---------------------------------------------------------

{
  const kind = "relation.add";
  const withRelCat = () => book((work) => {
    work.cardCategories.push(category("cat-r1", "relation", "人物关系", 0, { fields: structuredClone(FIELD_DEFS) }));
  });
  const target = { a_id: "k2", b_id: "k3" };
  const payload = { id: "rel-new", type: "人物关系", value: "追查", directed: true, description: "林照追查旧信。" };
  const payloadWithValues = { ...payload, values: { "fld-note": "初遇" } };
  const payloadLegacy = { id: "rel-old", type: "追查", directed: false, description: "老提议。" };

  judge(`${kind} · 正常不带字段`, book(), item(kind, target, payload, {}));
  judge(`${kind} · 带分类字段值`, withRelCat(), item(kind, target, payloadWithValues, {}));
  judge(`${kind} · 迁移前老提议没 value 键`, book(), item(kind, target, payloadLegacy, {}));
  judge(`${kind} · 一端概念卡不在`, book(), item(kind, { a_id: "k2", b_id: "k-gone" }, payload, {}));
  judge(`${kind} · 字段不在分类模板里`, book(), item(kind, target, payloadWithValues, {}));
  judge(`${kind} · 两端是同一张卡`, book(), item(kind, { a_id: "k2", b_id: "k2" }, payload, {}));

  const addedBook = withRelCat();
  addedBook.relations.push({
    id: "rel-new", aId: "k2", bId: "k3", type: "人物关系", value: "追查", directed: true,
    aliases: [], description: "林照追查旧信。", snapshots: {}, existsFrom: null, existsUntil: null,
    fieldValues: { "fld-note": { "": "初遇" } },
  });

  const rec = { kind: "relationAdd", relationId: "rel-new", aId: "k2", bId: "k3", type: "人物关系", value: "追查", directed: true, description: "林照追查旧信。" };
  const one = (p: Record<string, unknown> = payloadWithValues) => adoptedAdd(kind, target, p, rec);
  revert(`${kind} · 撤得回 · 带字段值`, one(), addedBook, null);
  revert(`${kind} · 写了某一刻的字段值`, one(), book((work) => {
    work.cardCategories.push(category("cat-r1", "relation", "人物关系", 0, { fields: structuredClone(FIELD_DEFS) }));
    work.relations.push({
      id: "rel-new", aId: "k2", bId: "k3", type: "人物关系", value: "追查", directed: true,
      aliases: [], description: "林照追查旧信。", snapshots: {}, existsFrom: null, existsUntil: null,
      fieldValues: { "fld-note": { "": "初遇", t1: "后改" } },
    });
  }), null);
  revert(`${kind} · 改过线上的字`, one(payload), book((work) => {
    work.relations.push({
      id: "rel-new", aId: "k2", bId: "k3", type: "人物关系", value: "改了", directed: true,
      aliases: [], description: "林照追查旧信。", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {},
    });
  }), null);
}

// --- card.add -------------------------------------------------------------

{
  const kind = "card.add";
  const withCat = () => book((work) => {
    work.cardCategories.push(category("cat-c1", "concept", "人物", 0, { fields: structuredClone(FIELD_DEFS) }));
  });
  const target = { kind: "concept", id: "k-new" };
  const payload = { id: "k-new", title: "周老板", type: "人物", description: "渡口茶铺掌柜。", exists_from: "t1", exists_until: "t2", values: { "fld-camp": "opt-a" } };
  const payloadUncat = { id: "k-new", title: "青石码头", type: "", description: "", exists_from: null, exists_until: null };

  judge(`${kind} · 带分类、在场区间和字段值`, withCat(), item(kind, target, payload, {}));
  judge(`${kind} · 未分类无区间`, book(), item(kind, target, payloadUncat, {}));
  judge(`${kind} · 登场时刻不在`, withCat(), item(kind, target, { ...payload, exists_from: "t-gone" }, {}));
  judge(`${kind} · 字段不在分类模板里`, book(), item(kind, target, payload, {}));
  judge(`${kind} · target.kind 不是 concept`, book(), item(kind, { kind: "relation", id: "k-new" }, payloadUncat, {}));
  judge(`${kind} · 分类只有空白`, book(), item(kind, target, { ...payloadUncat, type: "  " }, {}));

  const addedBook = withCat();
  addedBook.concepts.push(concept("k-new", "周老板", "人物", {
    description: "渡口茶铺掌柜。", existsFrom: "t1", existsUntil: "t2", fieldValues: { "fld-camp": { "": "opt-a" } },
  }));

  const rec = { kind: "cardAdd", cardKind: "concept", cardId: "k-new", cardType: "人物", title: "周老板", description: "渡口茶铺掌柜。", existsFrom: "t1", existsUntil: "t2", afterId: null };
  const one = () => adoptedAdd(kind, target, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 加了别名`, one(), book((work) => {
    work.cardCategories.push(category("cat-c1", "concept", "人物", 0, { fields: structuredClone(FIELD_DEFS) }));
    work.concepts.push(concept("k-new", "周老板", "人物", {
      aliases: ["老周"], description: "渡口茶铺掌柜。", existsFrom: "t1", existsUntil: "t2", fieldValues: { "fld-camp": { "": "opt-a" } },
    }));
  }), null);
  revert(`${kind} · 挂了关系卡`, one(), book((work) => {
    work.cardCategories.push(category("cat-c1", "concept", "人物", 0, { fields: structuredClone(FIELD_DEFS) }));
    work.concepts.push(concept("k-new", "周老板", "人物", {
      description: "渡口茶铺掌柜。", existsFrom: "t1", existsUntil: "t2", fieldValues: { "fld-camp": { "": "opt-a" } },
    }));
    work.relations.push(relation("rel-k", "k1", "k-new", "", "熟人", false));
  }), null);
}

// --- card_category.add ----------------------------------------------------

{
  const kind = "card_category.add";
  const withCats = () => book((work) => {
    work.cardCategories.push(
      category("cat-c1", "concept", "人物", 0),
      category("cat-r1", "relation", "人物关系", 0),
    );
  });
  const target = { card_kind: "concept", after_id: "cat-c1" };
  const payload = { id: "cat-new", name: "器物", description: "关键物件。", template: "来历：", fields: structuredClone(FIELD_DEFS) };

  judge(`${kind} · 落在人物分类后`, withCats(), item(kind, target, payload, {}));
  judge(`${kind} · 关系分类最前`, withCats(), item(kind, { card_kind: "relation", after_id: null }, { ...payload, name: "师徒" }, {}));
  judge(`${kind} · 同类已有同名（不给采纳）`, withCats(), item(kind, { card_kind: "concept", after_id: null }, { ...payload, name: "人物" }, {}));
  judge(`${kind} · after_id 不在同类`, withCats(), item(kind, { card_kind: "concept", after_id: "cat-r1" }, payload, {}));
  judge(`${kind} · card_kind 不认识`, withCats(), item(kind, { card_kind: "chapter", after_id: null }, payload, {}));

  const addedBook = withCats();
  addedBook.cardCategories.push(category("cat-new", "concept", "器物", 1, { description: "关键物件。", template: "来历：", fields: structuredClone(FIELD_DEFS) }));

  const rec = { kind: "cardCategoryAdd", categoryId: "cat-new", cardKind: "concept", afterId: "cat-c1", name: "器物" };
  const one = () => adoptedAdd(kind, target, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 模板改过`, one(), book((work) => {
    work.cardCategories.push(category("cat-new", "concept", "器物", 0, { description: "关键物件。", template: "改了：", fields: structuredClone(FIELD_DEFS) }));
  }), null);
  revert(`${kind} · 有卡用这个分类`, one(), book((work) => {
    work.cardCategories.push(category("cat-new", "concept", "器物", 0, { description: "关键物件。", template: "来历：", fields: structuredClone(FIELD_DEFS) }));
    work.concepts.push(concept("k-use", "铜铃", "器物"));
  }), null);
}

// --- material.add ---------------------------------------------------------

{
  const kind = "material.add";
  const withMats = () => book((work) => {
    work.materials.push(material("m1", 0, "雾港地图", "写地理时看", "南市在码头西。"));
  });
  const payload = { materialId: "m-new", afterId: "m1", title: "潮汐表", body: "初一十五大潮。", useWhen: "写渡口时看" };

  judge(`${kind} · 落在 m1 后`, withMats(), item(kind, { afterId: "m1" }, payload, {}));
  judge(`${kind} · 最前`, book(), item(kind, { afterId: null }, { ...payload, afterId: null }, {}));
  judge(`${kind} · afterId 不在`, withMats(), item(kind, { afterId: "m-gone" }, { ...payload, afterId: "m-gone" }, {}));
  judge(`${kind} · 空标题`, book(), item(kind, {}, { ...payload, afterId: null, title: "  " }, {}));

  const addedBook = withMats();
  addedBook.materials.push(material("m-new", 1, "潮汐表", "写渡口时看", "初一十五大潮。"));

  const rec = { kind: "materialAdd", ...payload };
  const one = () => adoptedAdd(kind, { afterId: "m1" }, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 正文改过`, one(), book((work) => {
    work.materials.push(material("m-new", 0, "潮汐表", "写渡口时看", "改过了。"));
  }), null);
}

// --- writing.rule.add -----------------------------------------------------

{
  const kind = "writing.rule.add";
  const payload = { ruleId: "wr-new", text: "对白不加多余说明。", scope: ["text", "outline"] };
  judge(`${kind} · 带适用范围`, book(), item(kind, {}, payload, {}));
  judge(`${kind} · 老提议不带 scope`, book(), item(kind, {}, { ruleId: "wr-old", text: "保持克制。" }, {}));
  judge(`${kind} · 空正文`, book(), item(kind, {}, { ruleId: "wr-new", text: "   " }, {}));
  judge(`${kind} · scope 次序不对认不出`, book(), item(kind, {}, { ruleId: "wr-new", text: "规矩。", scope: ["outline", "text"] }, {}));

  const rec = { kind: "writingRuleAdd", ruleId: "wr-new", text: "对白  不加\n多余说明。", scope: ["text", "outline"] };
  const one = () => adoptedAdd(kind, {}, payload, rec);
  revert(`${kind} · 撤得回 · 折空白后相等`, one(), book((work) => {
    work.writingRules.push(writingRule("wr-new", "对白 不加 多余说明。", { scope: ["text", "outline"] }));
  }), null);
  // 老形状记录（第 14 版前没有 scope 键）：照旧撤得回。
  revert(`${kind} · 撤得回 · 老形状记录没 scope`, adoptedAdd(kind, {}, { ruleId: "wr-old", text: "保持克制。" }, { kind: "writingRuleAdd", ruleId: "wr-old", text: "保持克制。" }), book((work) => {
    work.writingRules.push(writingRule("wr-old", "保持克制。"));
  }), null);
  revert(`${kind} · 已停用`, one(), book((work) => {
    work.writingRules.push(writingRule("wr-new", "对白 不加 多余说明。", { enabled: false, scope: ["text", "outline"] }));
  }), null);
  revert(`${kind} · 正文改过`, one(), book((work) => {
    work.writingRules.push(writingRule("wr-new", "对白要短。", { scope: ["text", "outline"] }));
  }), null);
}

// --- note.add -------------------------------------------------------------

{
  const kind = "note.add";
  const withFolder = () => book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"));
  });
  const payload = { noteId: "nt-new", folderId: "nf1", body: "码头雨声\n记一笔细节。" };

  judge(`${kind} · 放进文件夹`, withFolder(), item(kind, {}, payload, {}));
  judge(`${kind} · 最外层`, book(), item(kind, {}, { noteId: "nt-new", folderId: null, body: "随记。" }, {}));
  judge(`${kind} · 文件夹不在`, book(), item(kind, {}, payload, {}));
  judge(`${kind} · 正文空白`, book(), item(kind, {}, { noteId: "nt-new", folderId: null, body: "  " }, {}));

  const addedBook = withFolder();
  addedBook.notes.push(note("nt-new", "nf1", "码头雨声\n记一笔细节。"));

  const rec = { kind: "noteAdd", ...payload };
  const one = () => adoptedAdd(kind, {}, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 正文改过`, one(), book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"));
    work.notes.push(note("nt-new", "nf1", "改过了。"));
  }), null);
}

// --- note.folder.add ------------------------------------------------------

{
  const kind = "note.folder.add";
  const withFolder = () => book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"));
  });
  const payload = { folderId: "nf-new", parentId: "nf1", title: "人物碎片" };

  judge(`${kind} · 放进上级文件夹`, withFolder(), item(kind, {}, payload, {}));
  judge(`${kind} · 最外层`, book(), item(kind, {}, { folderId: "nf-new", parentId: null, title: "杂记" }, {}));
  judge(`${kind} · 上级不在`, book(), item(kind, {}, payload, {}));
  judge(`${kind} · 空标题`, book(), item(kind, {}, { folderId: "nf-new", parentId: null, title: "" }, {}));

  const addedBook = withFolder();
  addedBook.noteFolders.push(noteFolder("nf-new", "nf1", "人物碎片"));

  const rec = { kind: "noteFolderAdd", ...payload };
  const one = () => adoptedAdd(kind, {}, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 改过名`, one(), book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"), noteFolder("nf-new", "nf1", "改名"));
  }), null);
  revert(`${kind} · 里面放了笔记`, one(), book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"), noteFolder("nf-new", "nf1", "人物碎片"));
    work.notes.push(note("nt-in", "nf-new", "放进来的笔记。"));
  }), null);
  revert(`${kind} · 里面放了子文件夹`, one(), book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"), noteFolder("nf-new", "nf1", "人物碎片"), noteFolder("nf-sub", "nf-new", "子夹"));
  }), null);
}

// ===========================================================================
// 第 3 批：整格改字 20 类（单子 order-adopt-b3）
//
// `records` 这一段是 2ce33fa 那一次拿当时的 `applicationOf` 跑出来冻住的；之后前端删了这 20 支（记录在后端拼），重生成原样带上冻住的那一份
// （同第 1、2 批，见抬头）。~~由 `applicationOf` 现算、同名的替换掉冻住的那一条~~。
// ===========================================================================

function recordFrom(name: string, _work: Work, _one: ChangeItemView): Record<string, unknown> {
  // 照名字取冻住的那一条（撤回那几条用的采纳记录就是它的 `expect`）；`_work` / `_one` 留着：哪一份书、哪一条提议跑出来的，读用例时对得上。
  const frozen = records.find((old) => old.name === name);
  if (frozen === undefined || frozen.expect === null || typeof frozen.expect !== "object") throw new Error(`${name}：冻住的记录里没有这一条`);
  return frozen.expect as Record<string, unknown>;
}

function adoptedChange(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  application: Record<string, unknown>,
): ChangeItemView {
  return item(kind, target, payload, base, { status: "adopted", application, adoptedAt: "2026-11-25T00:00:00Z" });
}

// --- plan.node.body -------------------------------------------------------

{
  const kind = "plan.node.body";
  const target = { id: "n1", type: "plan.node" };
  const payload = { description: "她拆开信，手在抖。" };
  const base = { exists: true, id: "n1", body: "" };
  judge(`${kind} · 能应用`, book(), item(kind, target, payload, base));
  judge(`${kind} · 作者改过正文`, book((work) => { nodeIn(work, "n1").body = "作者自己写的摘要。"; }), item(kind, target, payload, base));
  judge(`${kind} · 节点不在`, book(), item(kind, { id: "n-gone" }, payload, { ...base, id: "n-gone" }));
  judge(`${kind} · 提议那一刻就不在`, book(), item(kind, target, payload, { exists: false, id: "n1" }));
  judge(`${kind} · 没给正文`, book(), item(kind, target, {}, base));

  const before = book((work) => { nodeIn(work, "n1").body = "旧摘要。"; });
  const rec = recordFrom(`${kind} · 记录`, before, item(kind, target, payload, { ...base, body: "旧摘要。" }));
  const one = () => adoptedChange(kind, target, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { nodeIn(work, "n1").body = "她拆开信，手在抖。"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { nodeIn(work, "n1").body = "又改了一遍。"; }), null);
  revert(`${kind} · 节点不在了`, one(), book((work) => { work.nodes = work.nodes.filter((node) => node.id !== "n1" && node.parentId !== "n1"); }), null);
}

// --- card.description -----------------------------------------------------

{
  const kind = "card.description";
  const payload = { description: "沈砚，巡夜司的人。" };
  const initial = { exists: true, kind: "concept", id: "k1", description: "", at: null };
  const atT1 = { exists: true, kind: "concept", id: "k1", description: "沈砚立春那天到了雾港。", at: "t1" };
  const atT2 = { exists: true, kind: "concept", id: "k1", description: "沈砚立春那天到了雾港。", at: "t2" };
  judge(`${kind} · 最初那一份 · 能应用`, book(), item(kind, { id: "k1" }, payload, initial));
  judge(`${kind} · 那一刻自己那一版 · 能应用`, book(), item(kind, { id: "k1", at: "t1" }, payload, atT1));
  judge(`${kind} · 那一刻接着用前面的 · 能应用`, book(), item(kind, { id: "k1", at: "t2" }, payload, atT2));
  judge(`${kind} · AI 把关系卡报成概念卡 · 照 base 认关系卡`, book(), item(kind, { id: "rel1", kind: "concept" }, payload,
    { exists: true, kind: "relation", id: "rel1", description: "", at: null }));
  judge(`${kind} · 作者改过描述`, book((work) => { work.concepts[0].description = "作者写的。"; }), item(kind, { id: "k1" }, payload, initial));
  judge(`${kind} · 卡不在`, book(), item(kind, { id: "k-gone" }, payload, { ...initial, id: "k-gone" }));
  judge(`${kind} · base 里的 kind 认不出`, book(), item(kind, { id: "n1" }, payload, { ...initial, kind: "plan.node", id: "n1" }));
  judge(`${kind} · 没给描述`, book(), item(kind, { id: "k1" }, {}, initial));

  const recInitial = recordFrom(`${kind} · 记录 · 最初那一份`, book((work) => { work.concepts[0].description = "旧描述。"; }),
    item(kind, { id: "k1" }, payload, { ...initial, description: "旧描述。" }));
  const recOwn = recordFrom(`${kind} · 记录 · 那一刻原来有自己那一版`, book(), item(kind, { id: "k1", at: "t1" }, payload, atT1));
  const recInherited = recordFrom(`${kind} · 记录 · 那一刻原来没有自己那一版`, book(), item(kind, { id: "k1", at: "t2" }, payload, atT2));

  revert(`${kind} · 最初那一份 · 撤得回`, adoptedChange(kind, { id: "k1" }, payload, initial, recInitial),
    book((work) => { work.concepts[0].description = "沈砚，巡夜司的人。"; }), null);
  revert(`${kind} · 那一刻原来有自己那一版 · 撤得回`, adoptedChange(kind, { id: "k1", at: "t1" }, payload, atT1, recOwn),
    book((work) => { work.concepts[0].snapshots = { t1: "沈砚，巡夜司的人。" }; }), null);
  revert(`${kind} · 那一刻原来没有自己那一版 · 撤回删掉那一版`, adoptedChange(kind, { id: "k1", at: "t2" }, payload, atT2, recInherited),
    book((work) => { work.concepts[0].snapshots = { t1: "沈砚立春那天到了雾港。", t2: "沈砚，巡夜司的人。" }; }), null);
  revert(`${kind} · 采纳之后又改过`, adoptedChange(kind, { id: "k1" }, payload, initial, recInitial),
    book((work) => { work.concepts[0].description = "又改了。"; }), null);
}

// --- time.point.rename ----------------------------------------------------

{
  const kind = "time.point.rename";
  const base = { exists: true, title: "立春", description: "" };
  judge(`${kind} · 改名 · 能应用`, book(), item(kind, { id: "t1" }, { title: "立春日" }, base));
  judge(`${kind} · 只改说明 · 能应用`, book(), item(kind, { id: "t1" }, { description: "春天来了。" }, base));
  judge(`${kind} · 分组也是一条时刻`, book(), item(kind, { id: "f1" }, { title: "早春" }, { exists: true, title: "初春", description: "" }));
  judge(`${kind} · 作者改过名字`, book((work) => { work.timeNodes[1].title = "立春前"; }), item(kind, { id: "t1" }, { title: "立春日" }, base));
  judge(`${kind} · 只改说明、作者改过名字不碍事`, book((work) => { work.timeNodes[1].title = "立春前"; }),
    item(kind, { id: "t1" }, { description: "春天来了。" }, base));
  judge(`${kind} · 时刻不在`, book(), item(kind, { id: "t-gone" }, { title: "立春日" }, base));
  judge(`${kind} · 空标题`, book(), item(kind, { id: "t1" }, { title: "" }, base));
  judge(`${kind} · payload 多一格（叠加认不出）`, book(), item(kind, { id: "t1" }, { title: "立春日", color: "#fff" }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, { id: "t1" }, { title: "立春日" }, base));
  const one = () => adoptedChange(kind, { id: "t1" }, { title: "立春日" }, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { work.timeNodes[1].title = "立春日"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { work.timeNodes[1].title = "立春日后"; }), null);
}

// --- card.existence -------------------------------------------------------

{
  const kind = "card.existence";
  const base = { exists: true, kind: "concept", id: "k2", exists_from: "t1", exists_until: null };
  judge(`${kind} · 改登场 · 能应用`, book(), item(kind, { id: "k2" }, { exists_from: "t2" }, base));
  judge(`${kind} · 改退场为一直在 · 能应用`, book(), item(kind, { id: "k2" }, { exists_until: null }, base));
  judge(`${kind} · 作者改过登场`, book((work) => { work.concepts[1].existsFrom = "t3"; }), item(kind, { id: "k2" }, { exists_from: "t2" }, base));
  judge(`${kind} · 要落的那一刻不在`, book(), item(kind, { id: "k2" }, { exists_from: "t-gone" }, base));
  judge(`${kind} · 卡不在`, book(), item(kind, { id: "k-gone" }, { exists_from: "t2" }, { ...base, id: "k-gone" }));
  judge(`${kind} · 两头都没给`, book(), item(kind, { id: "k2" }, {}, base));
  judge(`${kind} · 给的不是时刻 id`, book(), item(kind, { id: "k2" }, { exists_from: 3 }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, { id: "k2" }, { exists_from: "t2" }, base));
  const one = () => adoptedChange(kind, { id: "k2" }, { exists_from: "t2" }, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { work.concepts[1].existsFrom = "t2"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { work.concepts[1].existsFrom = "t3"; }), null);
}

// --- chapter.rename -------------------------------------------------------

{
  const kind = "chapter.rename";
  const target = { chapterId: "c1" };
  const payload = { chapterId: "c1", title: "雨夜来信" };
  judge(`${kind} · 能应用`, book(), item(kind, target, payload, { title: "雨夜" }));
  judge(`${kind} · 作者改过章名`, book((work) => { chapterIn(work, "c1").title = "夜雨"; }), item(kind, target, payload, { title: "雨夜" }));
  judge(`${kind} · 章不在`, book(), item(kind, { chapterId: "c-gone" }, { chapterId: "c-gone", title: "雨夜来信" }, { title: "雨夜" }));
  judge(`${kind} · base 里没有章名`, book(), item(kind, target, payload, {}));
  judge(`${kind} · 空章名`, book(), item(kind, target, { chapterId: "c1", title: "" }, { title: "雨夜" }));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, target, payload, { title: "雨夜" }));
  const one = () => adoptedChange(kind, target, payload, { title: "雨夜" }, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { chapterIn(work, "c1").title = "雨夜来信"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { chapterIn(work, "c1").title = "雨夜的信"; }), null);
  revert(`${kind} · 采纳之前没有名字`, adoptedChange(kind, target, payload, { title: "" },
    { kind: "chapterRename", chapterId: "c1", before: { title: "第3章" }, after: { title: "雨夜来信" } }),
    book((work) => { chapterIn(work, "c1").title = "雨夜来信"; }), null);
}

// --- material.edit --------------------------------------------------------

{
  const kind = "material.edit";
  const withMaterial = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.materials.push(material("m1", 0, "潮汐", "写渡口时看", "初一大潮。"));
    edit(work);
  });
  const payload = { materialId: "m1", before: { body: "初一大潮。" }, after: { body: "初一十五大潮。" } };
  const base = { materialId: "m1", before: { body: "初一大潮。" } };
  judge(`${kind} · 能应用`, withMaterial(), item(kind, { materialId: "m1", fields: ["body"] }, payload, base));
  judge(`${kind} · 改两格 · 能应用`, withMaterial(), item(kind, { materialId: "m1" },
    { materialId: "m1", before: { title: "潮汐", useWhen: "写渡口时看" }, after: { title: "潮汐表", useWhen: "写海上时看" } },
    { materialId: "m1", before: { title: "潮汐", useWhen: "写渡口时看" } }));
  judge(`${kind} · 作者改过正文`, withMaterial((work) => { work.materials[0].body = "作者改的。"; }), item(kind, { materialId: "m1" }, payload, base));
  judge(`${kind} · 资料不在`, book(), item(kind, { materialId: "m1" }, payload, base));
  judge(`${kind} · 改成空名字`, withMaterial(), item(kind, { materialId: "m1" }, { materialId: "m1", after: { title: "  " } }, base));
  judge(`${kind} · after 里有认不出的格`, withMaterial(), item(kind, { materialId: "m1" }, { materialId: "m1", after: { color: "#fff" } }, base));

  const rec = recordFrom(`${kind} · 记录`, withMaterial(), item(kind, { materialId: "m1" }, payload, base));
  const one = () => adoptedChange(kind, { materialId: "m1" }, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), withMaterial((work) => { work.materials[0].body = "初一十五大潮。"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), withMaterial((work) => { work.materials[0].body = "又改了。"; }), null);
}

// --- card.fields ----------------------------------------------------------

{
  const kind = "card.fields";
  const conceptBase = { exists: true, kind: "concept", id: "k1", cardType: "人物", description: "", aliases: [], title: "沈砚" };
  const relationBase = { exists: true, kind: "relation", id: "rel1", cardType: "人物关系", description: "", aliases: [], value: "旧识", aId: "k1", bId: "k2", directed: false };
  judge(`${kind} · 概念卡改名加别名 · 能应用`, book(), item(kind, { id: "k1" }, { title: "沈砚之", aliases: ["阿砚"] }, conceptBase));
  judge(`${kind} · 关系卡改线上的字和描述 · 能应用`, book(), item(kind, { id: "rel1" }, { value: "故交", description: "多年旧识。" }, relationBase));
  judge(`${kind} · 关系卡换两端 · 能应用`, book(), item(kind, { id: "rel1" }, { aId: "k3", bId: "k2" }, relationBase));
  judge(`${kind} · 作者改过别名`, book((work) => { work.concepts[0].aliases = ["砚哥"]; }), item(kind, { id: "k1" }, { title: "沈砚之", aliases: ["阿砚"] }, conceptBase));
  judge(`${kind} · 卡不在`, book(), item(kind, { id: "k-gone" }, { title: "沈砚之" }, { ...conceptBase, id: "k-gone" }));
  judge(`${kind} · 换两端、那一端不在`, book(), item(kind, { id: "rel1" }, { aId: "k-gone", bId: "k2" }, relationBase));
  judge(`${kind} · 概念卡给了关系卡才有的格`, book(), item(kind, { id: "k1" }, { value: "旧识" }, conceptBase));
  judge(`${kind} · 只给描述（不算一次改格）`, book(), item(kind, { id: "k1" }, { description: "新描述。" }, conceptBase));

  const recConcept = recordFrom(`${kind} · 记录 · 概念卡`, book(), item(kind, { id: "k1" }, { title: "沈砚之", aliases: ["阿砚"] }, conceptBase));
  const recRelation = recordFrom(`${kind} · 记录 · 关系卡带描述`, book(), item(kind, { id: "rel1" }, { value: "故交", description: "多年旧识。" }, relationBase));
  const recEnds = recordFrom(`${kind} · 记录 · 换两端`, book(), item(kind, { id: "rel1" }, { aId: "k3", bId: "k2" }, relationBase));
  revert(`${kind} · 概念卡 · 撤得回`, adoptedChange(kind, { id: "k1" }, { title: "沈砚之", aliases: ["阿砚"] }, conceptBase, recConcept),
    book((work) => { work.concepts[0].title = "沈砚之"; work.concepts[0].aliases = ["阿砚"]; }), null);
  revert(`${kind} · 关系卡 · 撤得回`, adoptedChange(kind, { id: "rel1" }, { value: "故交", description: "多年旧识。" }, relationBase, recRelation),
    book((work) => { work.relations[0].value = "故交"; work.relations[0].description = "多年旧识。"; }), null);
  revert(`${kind} · 采纳之后又改过`, adoptedChange(kind, { id: "k1" }, { title: "沈砚之", aliases: ["阿砚"] }, conceptBase, recConcept),
    book((work) => { work.concepts[0].title = "沈砚之"; work.concepts[0].aliases = ["砚哥"]; }), null);
  revert(`${kind} · 原来那一端不在了`, adoptedChange(kind, { id: "rel1" }, { aId: "k3", bId: "k2" }, relationBase, recEnds),
    book((work) => {
      work.relations[0].aId = "k3";
      work.relations = work.relations.filter((one) => one.id !== "rel2");
      work.concepts = work.concepts.filter((one) => one.id !== "k1");
    }), null);
}

// --- card.field_values ----------------------------------------------------

{
  const kind = "card.field_values";
  const withFields = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.cardCategories.push(category("cat-p", "concept", "人物", 0, { fields: structuredClone(FIELD_DEFS) }));
    edit(work);
  });
  const initial = { exists: true, kind: "concept", id: "k1", at: null, values: { "fld-note": null }, own: { "fld-note": false } };
  const atT1 = { exists: true, kind: "concept", id: "k1", at: "t1", values: { "fld-camp": null }, own: { "fld-camp": false } };
  const payloadInitial = { at: null, values: { "fld-note": "巡夜司" } };
  const payloadT1 = { at: "t1", values: { "fld-camp": "opt-a" } };
  judge(`${kind} · 最初那一份 · 能应用`, withFields(), item(kind, { id: "k1", at: null, fields: ["fld-note"] }, payloadInitial, initial));
  judge(`${kind} · 某一刻 · 能应用`, withFields(), item(kind, { id: "k1", at: "t1", fields: ["fld-camp"] }, payloadT1, atT1));
  judge(`${kind} · 作者填过那一格`, withFields((work) => { work.concepts[0].fieldValues = { "fld-note": { "": "作者填的" } }; }),
    item(kind, { id: "k1" }, payloadInitial, initial));
  judge(`${kind} · 选项不在了`, withFields(), item(kind, { id: "k1", at: "t1" }, { at: "t1", values: { "fld-camp": "opt-gone" } }, atT1));
  judge(`${kind} · 那一刻不在`, withFields(), item(kind, { id: "k1", at: "t-gone" }, { at: "t-gone", values: { "fld-camp": "opt-a" } }, { ...atT1, at: "t-gone" }));
  judge(`${kind} · 分类里没有那一格`, book(), item(kind, { id: "k1" }, payloadInitial, initial));
  judge(`${kind} · 没给值`, withFields(), item(kind, { id: "k1" }, { at: null, values: {} }, initial));

  const recInitial = recordFrom(`${kind} · 记录 · 最初那一份`, withFields(), item(kind, { id: "k1" }, payloadInitial, initial));
  const recT1 = recordFrom(`${kind} · 记录 · 某一刻原来有自己那一行`,
    withFields((work) => { work.concepts[0].fieldValues = { "fld-camp": { t1: "opt-b" } }; }),
    item(kind, { id: "k1", at: "t1" }, payloadT1, { ...atT1, values: { "fld-camp": "opt-b" }, own: { "fld-camp": true } }));
  const recT1Inherited = recordFrom(`${kind} · 记录 · 某一刻原来接着用前面的`,
    withFields((work) => { work.concepts[0].fieldValues = { "fld-camp": { "": "opt-b" } }; }),
    item(kind, { id: "k1", at: "t1" }, payloadT1, { ...atT1, values: { "fld-camp": "opt-b" } }));

  revert(`${kind} · 最初那一份 · 撤得回（写回空值）`, adoptedChange(kind, { id: "k1" }, payloadInitial, initial, recInitial),
    withFields((work) => { work.concepts[0].fieldValues = { "fld-note": { "": "巡夜司" } }; }), null);
  revert(`${kind} · 某一刻原来有自己那一行 · 撤得回`, adoptedChange(kind, { id: "k1", at: "t1" }, payloadT1, atT1, recT1),
    withFields((work) => { work.concepts[0].fieldValues = { "fld-camp": { t1: "opt-a" } }; }), null);
  revert(`${kind} · 某一刻原来接着用前面的 · 撤回撤掉那一行`, adoptedChange(kind, { id: "k1", at: "t1" }, payloadT1, atT1, recT1Inherited),
    withFields((work) => { work.concepts[0].fieldValues = { "fld-camp": { "": "opt-b", t1: "opt-a" } }; }), null);
  revert(`${kind} · 采纳之后又改过`, adoptedChange(kind, { id: "k1", at: "t1" }, payloadT1, atT1, recT1),
    withFields((work) => { work.concepts[0].fieldValues = { "fld-camp": { t1: "opt-b" } }; }), null);
  revert(`${kind} · 那一格已经不在分类里`, adoptedChange(kind, { id: "k1", at: "t1" }, payloadT1, atT1, recT1),
    book((work) => {
      work.cardCategories.push(category("cat-p", "concept", "人物", 0, { fields: [] }));
      work.concepts[0].fieldValues = { "fld-camp": { t1: "opt-a" } };
    }), null);
}

// --- writing.rule.edit ----------------------------------------------------

{
  const kind = "writing.rule.edit";
  const withRule = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.writingRules.push(writingRule("wr1", "少用形容词。"));
    edit(work);
  });
  const base = { text: "少用形容词。", enabled: true };
  const textPayload = { ruleId: "wr1", before: { text: "少用形容词。" }, after: { text: "少用形容词和副词。" } };
  judge(`${kind} · 改正文 · 能应用`, withRule(), item(kind, { ruleId: "wr1" }, textPayload, base));
  judge(`${kind} · 作者只动了首尾空白、换行 · 照能应用`, withRule((work) => { work.writingRules[0].text = "  少用形容词。\n"; }), item(kind, { ruleId: "wr1" }, textPayload, base));
  judge(`${kind} · 作者在字中间加了空格 · 算改过`, withRule((work) => { work.writingRules[0].text = "少用 形容词。"; }), item(kind, { ruleId: "wr1" }, textPayload, base));
  judge(`${kind} · 作者改过正文`, withRule((work) => { work.writingRules[0].text = "少用副词。"; }), item(kind, { ruleId: "wr1" }, textPayload, base));
  judge(`${kind} · 停用 · 能应用`, withRule(), item(kind, { ruleId: "wr1" }, { ruleId: "wr1", before: { enabled: true }, after: { enabled: false } }, base));
  judge(`${kind} · 停用、作者已经停了又开过`, withRule((work) => { work.writingRules[0].enabled = false; }),
    item(kind, { ruleId: "wr1" }, { ruleId: "wr1", before: { enabled: true }, after: { enabled: false } }, base));
  judge(`${kind} · 改适用范围 · 能应用`, withRule(), item(kind, { ruleId: "wr1" },
    { ruleId: "wr1", before: { scope: [] }, after: { scope: ["text", "outline"] } }, { ...base, scope: [] }));
  judge(`${kind} · 改适用范围、作者已经改过范围`, withRule((work) => { work.writingRules[0].scope = ["plan"]; }), item(kind, { ruleId: "wr1" },
    { ruleId: "wr1", before: { scope: [] }, after: { scope: ["text", "outline"] } }, { ...base, scope: [] }));
  judge(`${kind} · 范围里有认不出的档`, withRule(), item(kind, { ruleId: "wr1" }, { ruleId: "wr1", after: { scope: ["chat"] } }, base));
  judge(`${kind} · 守则不在`, book(), item(kind, { ruleId: "wr1" }, textPayload, base));
  judge(`${kind} · 改成空正文`, withRule(), item(kind, { ruleId: "wr1" }, { ruleId: "wr1", after: { text: "  " } }, base));

  const rec = recordFrom(`${kind} · 记录`, withRule(), item(kind, { ruleId: "wr1" }, textPayload, base));
  const one = () => adoptedChange(kind, { ruleId: "wr1" }, textPayload, base, rec);
  revert(`${kind} · 撤得回`, one(), withRule((work) => { work.writingRules[0].text = "少用形容词和副词。"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), withRule((work) => { work.writingRules[0].text = "全删了。"; }), null);
}

// --- work.title -----------------------------------------------------------

{
  const kind = "work.title";
  const base = { exists: true, title: "雾港旧事" };
  judge(`${kind} · 能应用`, book(), item(kind, {}, { title: "雾港新事" }, base));
  judge(`${kind} · 作者改过书名`, book((work) => { work.title = "雾港"; }), item(kind, {}, { title: "雾港新事" }, base));
  judge(`${kind} · 书里没有书名那一格`, book((work) => { delete (work as Partial<Work>).title; }), item(kind, {}, { title: "雾港新事" }, base));
  judge(`${kind} · 空书名`, book(), item(kind, {}, { title: " " }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, {}, { title: "雾港新事" }, base));
  const one = () => adoptedChange(kind, {}, { title: "雾港新事" }, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { work.title = "雾港新事"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { work.title = "雾港往事"; }), null);
  revert(`${kind} · 采纳之前没有书名`, adoptedChange(kind, {}, { title: "雾港新事" }, { exists: true, title: "" },
    { kind: "workTitle", before: "", after: "雾港新事" }), book((work) => { work.title = "雾港新事"; }), null);
}

// --- note.edit ------------------------------------------------------------

{
  const kind = "note.edit";
  const withNote = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.notes.push(note("nt1", null, "第一条笔记。"));
    edit(work);
  });
  const payload = { noteId: "nt1", before: { body: "第一条笔记。" }, after: { body: "改过的笔记。" } };
  const base = { noteId: "nt1", before: { body: "第一条笔记。" } };
  judge(`${kind} · 能应用`, withNote(), item(kind, { noteId: "nt1" }, payload, base));
  judge(`${kind} · 作者改过笔记`, withNote((work) => { work.notes[0].body = "作者改的。"; }), item(kind, { noteId: "nt1" }, payload, base));
  judge(`${kind} · 笔记不在`, book(), item(kind, { noteId: "nt1" }, payload, base));
  judge(`${kind} · 改成空的`, withNote(), item(kind, { noteId: "nt1" }, { noteId: "nt1", after: { body: "" } }, base));

  const rec = recordFrom(`${kind} · 记录`, withNote(), item(kind, { noteId: "nt1" }, payload, base));
  const one = () => adoptedChange(kind, { noteId: "nt1" }, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), withNote((work) => { work.notes[0].body = "改过的笔记。"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), withNote((work) => { work.notes[0].body = "又改了。"; }), null);
}

// --- note.folder.rename ---------------------------------------------------

{
  const kind = "note.folder.rename";
  const withFolder = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"));
    edit(work);
  });
  const payload = { folderId: "nf1", before: { title: "灵感" }, after: { title: "灵感碎片" } };
  const base = { folderId: "nf1", before: { title: "灵感" } };
  judge(`${kind} · 能应用`, withFolder(), item(kind, { folderId: "nf1" }, payload, base));
  judge(`${kind} · 作者改过名字`, withFolder((work) => { work.noteFolders[0].title = "杂记"; }), item(kind, { folderId: "nf1" }, payload, base));
  judge(`${kind} · 文件夹不在`, book(), item(kind, { folderId: "nf1" }, payload, base));
  judge(`${kind} · 空名字`, withFolder(), item(kind, { folderId: "nf1" }, { folderId: "nf1", after: { title: " " } }, base));

  const rec = recordFrom(`${kind} · 记录`, withFolder(), item(kind, { folderId: "nf1" }, payload, base));
  const one = () => adoptedChange(kind, { folderId: "nf1" }, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), withFolder((work) => { work.noteFolders[0].title = "灵感碎片"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), withFolder((work) => { work.noteFolders[0].title = "杂记"; }), null);
}

// --- beat.fields ----------------------------------------------------------

{
  const kind = "beat.fields";
  const payload = { beatId: "b1", before: { title: "等信" }, after: { title: "等一封信" } };
  const base = { chapterId: "c1", before: { title: "等信" } };
  judge(`${kind} · 改名 · 能应用`, book(), item(kind, { beatId: "b1" }, payload, base));
  judge(`${kind} · 改颜色 · 能应用`, book(), item(kind, { beatId: "b1" }, { beatId: "b1", before: { color: "" }, after: { color: "#2563eb" } },
    { chapterId: "c1", before: { color: "" } }));
  judge(`${kind} · 改跟着正文长 · 能应用`, book(), item(kind, { beatId: "b2" }, { beatId: "b2", before: { tailFollowing: false }, after: { tailFollowing: true } },
    { chapterId: "c1", before: { tailFollowing: false } }));
  judge(`${kind} · 作者改过名字`, book((work) => { chapterIn(work, "c1").beats[0].title = "盼信"; }), item(kind, { beatId: "b1" }, payload, base));
  judge(`${kind} · 节拍不在`, book(), item(kind, { beatId: "b-gone" }, { ...payload, beatId: "b-gone" }, base));
  judge(`${kind} · 一次改两格`, book(), item(kind, { beatId: "b1" }, { beatId: "b1", after: { title: "等一封信", color: "#fff" } }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, { beatId: "b1" }, payload, base));
  const one = () => adoptedChange(kind, { beatId: "b1" }, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { chapterIn(work, "c1").beats[0].title = "等一封信"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { chapterIn(work, "c1").beats[0].title = "盼信"; }), null);
}

// --- chapter.outline / volume.outline -------------------------------------

for (const scope of ["chapter", "volume"] as const) {
  const kind = `${scope}.outline`;
  const key = scope === "chapter" ? "chapter_id" : "volume_id";
  const id = scope === "chapter" ? "c1" : "v1";
  const target = { [key]: id };
  const payload = { outline: scope === "chapter" ? "她等到了信。" : "这一卷写雾港的雨季。" };
  const base = { exists: true, [key]: id, outline: "" };
  const setOutline = (work: Work, outline: string) => {
    if (scope === "chapter") chapterIn(work, "c1").outline = outline;
    else work.volumes[0].outline = outline;
  };
  judge(`${kind} · 能应用`, book(), item(kind, target, payload, base));
  judge(`${kind} · 作者改过`, book((work) => setOutline(work, "作者写的纲。")), item(kind, target, payload, base));
  judge(`${kind} · 不在`, book(), item(kind, { [key]: `${id}-gone` }, payload, { ...base, [key]: `${id}-gone` }));
  judge(`${kind} · base 里没有那一份`, book(), item(kind, target, payload, { exists: false, [key]: id, outline: null }));

  const rec = recordFrom(`${kind} · 记录`, book((work) => setOutline(work, "旧纲。")), item(kind, target, payload, { ...base, outline: "旧纲。" }));
  const one = () => adoptedChange(kind, target, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => setOutline(work, payload.outline)), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => setOutline(work, "又改了。")), null);
}

// --- story_line.rename / volume.rename ------------------------------------

{
  const kind = "story_line.rename";
  const base = { exists: true, title: "主线" };
  judge(`${kind} · 能应用`, book(), item(kind, { id: "L1" }, { title: "明线" }, base));
  judge(`${kind} · 作者改过名字`, book((work) => { work.lines[0].title = "暗线"; }), item(kind, { id: "L1" }, { title: "明线" }, base));
  judge(`${kind} · 线不在`, book(), item(kind, { id: "L-gone" }, { title: "明线" }, base));
  judge(`${kind} · 空名字`, book(), item(kind, { id: "L1" }, { title: " " }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, { id: "L1" }, { title: "明线" }, base));
  const one = () => adoptedChange(kind, { id: "L1" }, { title: "明线" }, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { work.lines[0].title = "明线"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { work.lines[0].title = "暗线"; }), null);
}

{
  const kind = "volume.rename";
  const payload = { volumeId: "v1", title: "卷一 · 雾港" };
  const base = { exists: true, title: "第一卷" };
  judge(`${kind} · 能应用`, book(), item(kind, { volumeId: "v1" }, payload, base));
  judge(`${kind} · 作者改过卷名`, book((work) => { work.volumes[0].title = "上卷"; }), item(kind, { volumeId: "v1" }, payload, base));
  judge(`${kind} · 卷不在`, book(), item(kind, { volumeId: "v-gone" }, { volumeId: "v-gone", title: "卷一 · 雾港" }, base));
  judge(`${kind} · 空卷名`, book(), item(kind, { volumeId: "v1" }, { volumeId: "v1", title: "" }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, { volumeId: "v1" }, payload, base));
  const one = () => adoptedChange(kind, { volumeId: "v1" }, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { work.volumes[0].title = "卷一 · 雾港"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { work.volumes[0].title = "上卷"; }), null);
}

// --- card_category.rename -------------------------------------------------

{
  const kind = "card_category.rename";
  const withCats = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.cardCategories.push(category("cat-p", "concept", "人物", 0), category("cat-o", "concept", "物件", 1));
    edit(work);
  });
  const base = { exists: true, name: "人物", cards: 2 };
  judge(`${kind} · 能应用`, withCats(), item(kind, { id: "cat-p" }, { name: "角色" }, base));
  judge(`${kind} · 作者改过名字`, withCats((work) => { work.cardCategories[0].name = "人"; }), item(kind, { id: "cat-p" }, { name: "角色" }, base));
  judge(`${kind} · 同一类里已经有那个名字`, withCats(), item(kind, { id: "cat-p" }, { name: "物件" }, base));
  judge(`${kind} · 分类不在`, book(), item(kind, { id: "cat-p" }, { name: "角色" }, base));
  judge(`${kind} · 空名字`, withCats(), item(kind, { id: "cat-p" }, { name: " " }, base));

  const rec = recordFrom(`${kind} · 记录`, withCats(), item(kind, { id: "cat-p" }, { name: "角色" }, base));
  const one = () => adoptedChange(kind, { id: "cat-p" }, { name: "角色" }, base, rec);
  // 改分类名同一类里用旧名的卡跟着改（`update_category`，同一个事务）：采纳之后那几张卡的分类也是新名字，书才是真的那样。
  const retype = (work: Work, from: string, to: string) => {
    for (const card of work.concepts) if (card.type === from) card.type = to;
  };
  revert(`${kind} · 撤得回`, one(), withCats((work) => { work.cardCategories[0].name = "角色"; retype(work, "人物", "角色"); }), null);
  revert(`${kind} · 采纳之后又改过`, one(), withCats((work) => { work.cardCategories[0].name = "人"; retype(work, "人物", "人"); }), null);
  revert(`${kind} · 旧名字又被别的分类用了`, one(), withCats((work) => {
    work.cardCategories[0].name = "角色";
    retype(work, "人物", "角色");
    work.cardCategories[1].name = "人物";
    retype(work, "物件", "人物");
  }), null);
}

// --- plan.node.ref.update -------------------------------------------------

{
  const kind = "plan.node.ref.update";
  const target = { node_id: "n1", ref_id: "r1" };
  const payload = { from_chapter_id: "c1", from_beat_id: "b1", to_chapter_id: "c2", to_beat_id: null, time_point_id: "t1" };
  const base = {
    exists: true, node_id: "n1", title: "她等到了信", ref_id: "r1", position: 0,
    from_chapter_id: "c1", from_beat_id: "b1", to_chapter_id: "c1", to_beat_id: "b2", time_point_id: null,
  };
  judge(`${kind} · 能应用`, book(), item(kind, target, payload, base));
  judge(`${kind} · 作者改过那一段的时间`, book((work) => { nodeIn(work, "n1").textRefs[0].timePointId = "t3"; }), item(kind, target, payload, base));
  judge(`${kind} · 要改到的那一章不在`, book(), item(kind, target, { ...payload, to_chapter_id: "c-gone" }, base));
  judge(`${kind} · 那一段不在`, book(), item(kind, { node_id: "n1", ref_id: "r-gone" }, payload, base));
  judge(`${kind} · 少一格`, book(), item(kind, target, { from_chapter_id: "c1", to_chapter_id: "c2" }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, target, payload, base));
  const one = () => adoptedChange(kind, target, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => {
    nodeIn(work, "n1").textRefs[0] = ref("r1", 0, ["c1", "b1"], ["c2", null], "t1");
  }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => {
    nodeIn(work, "n1").textRefs[0] = ref("r1", 0, ["c1", "b1"], ["c2", null], "t2");
  }), null);
}

// --- plan.node.fields -----------------------------------------------------

{
  const kind = "plan.node.fields";
  const withTemplate = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.lines[0].fields = structuredClone(FIELD_DEFS);
    edit(work);
  });
  const payload = { title: "她终于等到了信", timePointId: "t3", values: { "fld-camp": "opt-a" } };
  const base = { exists: true, title: "她等到了信", timePointId: "t2", values: {} };
  judge(`${kind} · 能应用`, withTemplate(), item(kind, { id: "n1" }, payload, base));
  judge(`${kind} · 只改标题 · 能应用`, withTemplate(), item(kind, { id: "n1" }, { title: "她终于等到了信" }, base));
  judge(`${kind} · 作者改过标题`, withTemplate((work) => { nodeIn(work, "n1").title = "信来了"; }), item(kind, { id: "n1" }, payload, base));
  judge(`${kind} · 作者填过那一格字段`, withTemplate((work) => { nodeIn(work, "n1").fieldValues = { "fld-camp": "opt-b" }; }),
    item(kind, { id: "n1" }, payload, base));
  judge(`${kind} · 要改成的时间点不在`, withTemplate(), item(kind, { id: "n1" }, { ...payload, timePointId: "t-gone" }, base));
  judge(`${kind} · 那一格不在线的模板里`, book(), item(kind, { id: "n1" }, payload, base));
  judge(`${kind} · 节点不在`, withTemplate(), item(kind, { id: "n-gone" }, payload, base));
  judge(`${kind} · 认不出的格`, withTemplate(), item(kind, { id: "n1" }, { color: "#fff" }, base));

  const rec = recordFrom(`${kind} · 记录`, withTemplate(), item(kind, { id: "n1" }, payload, base));
  const one = () => adoptedChange(kind, { id: "n1" }, payload, base, rec);
  const adoptedBook = (edit: (work: Work) => void = () => {}) => withTemplate((work) => {
    const node = nodeIn(work, "n1");
    node.title = "她终于等到了信";
    node.timePointId = "t3";
    node.fieldValues = { "fld-camp": "opt-a" };
    edit(work);
  });
  revert(`${kind} · 撤得回`, one(), adoptedBook(), null);
  revert(`${kind} · 采纳之后又改过标题`, one(), adoptedBook((work) => { nodeIn(work, "n1").title = "信来了"; }), null);
  revert(`${kind} · 采纳之后又改过那一格字段`, one(), adoptedBook((work) => { nodeIn(work, "n1").fieldValues = { "fld-camp": "opt-b" }; }), null);
  revert(`${kind} · 原来的时间点不在了`, one(), adoptedBook((work) => { work.timeNodes = work.timeNodes.filter((one) => one.id !== "t2"); }), null);
  revert(`${kind} · 那一格不在模板里了`, one(), adoptedBook((work) => { work.lines[0].fields = []; }), null);
}


// ===========================================================================
// 第 4 批：正文替换 / 插入 2 类（单子 order-adopt-b4）
//
// 一章专门的书（`c5`，第二卷第二章：五段、三个节拍各占几段、一个没定范围）。判定、记录、撤回三段照前三批；另冻一段 `chapterWrites`：每一条能写的
// `apply`（判定交出来的、撤回交出来的）写完以后这一章整组节拍范围——由前端 `shiftBeatRangesAtEdits` 现算（同 `session.setDraftText(…, "located")`
// 那一下：`beatOffsets` / `rangesOf`），后端 `adopt_text.ranges_after` 逐条比（CONTROL 11-26 定 B：别两边各写各的期望值）。
// `records` 这一批是前端 `applicationOf` 的 `chapter` 那一支删掉之前拿它现算冻住的，之后同前三批原样带上冻住的那一份（`textRecord`）。
// ===========================================================================

type ChapterWriteCase = { name: string; work: Work; apply: ChangeApply | UndoApply; expect: { beatId: string; range: { start: number; end: number } | null }[] };
const chapterWrites: ChapterWriteCase[] = [];

const T5 = ["雾从海上来。", "码头的灯一盏盏亮了。", "沈砚把信折好。", "他想起三年前那一夜。", "码头的灯一盏盏亮了。"].join("\n");
const P5 = T5.split("\n");

/** 照 `text` 现切的段落给 c5 的三个节拍定范围：b5 第 1–2 段、b6 第 3 段、b7 第 4–5 段（段数不够的那一头截到最后一段），b8 没定范围。 */
function beatsFor(text: string): Beat[] {
  const rows = manuscriptParagraphRanges(text);
  const at = (index: number) => rows[Math.min(index, rows.length - 1)];
  if (rows.length === 0) return [beat("b5", 0, "起雾", null, null), beat("b8", 1, "没落位", null, null)];
  return [
    beat("b5", 0, "起雾", at(0).from, at(1).to),
    beat("b6", 1, "折信", at(2).from, at(2).to),
    beat("b7", 2, "旧事", at(3).from, at(4).to),
    beat("b8", 3, "没落位", null, null),
  ].filter((one, index, all) => index === 0 || one.range === null || (all[index - 1].range?.end ?? 0) < (one.range?.start ?? 0));
}

/** 加一章 c5（第二卷第二章）：`text` 是这一章现在的正文，节拍照它定范围（`beats` 给了就用给的）。 */
function withC5(text: string, beats?: Beat[]): Work {
  return book((work) => { work.chapters.push(chapter("c5", 1, "雾港", text, null, beats ?? beatsFor(text), "v2")); });
}

const c5Base = (text = T5): Record<string, unknown> => ({ exists: true, chapter_id: "c5", text });

/** 照前端 `setDraftText(…, "located")` 那一下算写完以后这一章整组节拍范围（`session.tsx`：`beatOffsets` / `rangesOf` / `shiftBeatRangesAtEdits`）。 */
function writeRanges(name: string, work: Work, apply: ChangeApply | UndoApply | null): void {
  if (apply === null || apply.to !== "chapter" || apply.edits === undefined) return;
  const holder = work.chapters.find((one) => one.id === apply.chapterId);
  if (holder === undefined || holder.beats.length === 0) return;
  const offsets = holder.beats.map((one) => ({ id: one.id, start: one.range?.start ?? 0, end: one.range?.end ?? 0 }));
  const current = Object.fromEntries(holder.beats.map((one) => [one.id, one.range]));
  const { ranges } = shiftBeatRangesAtEdits(apply.text, apply.edits, offsets, current, null);
  chapterWrites.push({ name, work, apply, expect: holder.beats.map((one) => ({ beatId: one.id, range: ranges[one.id] ?? null })) });
}

/** 判一条、能写的那一份顺手冻进 `chapterWrites`。 */
function judgeText(name: string, work: Work, one: ChangeItemView): ChangeApply | null {
  judge(name, work, one);
  const frozen = cases[cases.length - 1].expect.apply;
  writeRanges(name, work, frozen);
  return frozen;
}

/**
 * 记录：照名字取冻住的那一条（同第 3 批 `recordFrom`）。这一批的 `records` 是删掉前端 `applicationOf` 的 `chapter` 那一支之前拿它现算冻住的；之后
 * 记录在后端拼（`adopt_text.record`），前端跑不出来了。`_before` / `_apply` 留着：哪一份书、哪一条判定跑出来的，读用例时对得上。
 */
function textRecord(name: string, _before: Work, _apply: ChangeApply): Record<string, unknown> {
  // 不调 `item()`：它给条目编号，多调一次后面每一条用例的 id 都跟着挪。
  return recordFrom(name, _before, {} as ChangeItemView);
}

function revertText(name: string, one: ChangeItemView, now: Work): void {
  revert(name, one, now, null);
  const frozen = undo[undo.length - 1].expect.apply;
  writeRanges(name, now, frozen);
}

// --- text.replace ---------------------------------------------------------

{
  const kind = "text.replace";
  const anchor = (text: string, proposed: string, base = c5Base(), chapterId = "c5") =>
    item(kind, { chapter_id: chapterId, anchor: text }, { text: proposed }, base);
  const span = (form: "replace" | "delete", from: number, to: number, extra: Record<string, unknown>, proposed: string) =>
    item(kind, { chapter_id: "c5", [`${form}_from`]: from, [`${form}_to`]: to, ...extra }, { text: proposed }, c5Base());
  const texts = (from: number, to: number) => P5.slice(from - 1, to);
  const head = (paragraph: number) => [...P5[paragraph - 1]].slice(0, 4).join("");

  // 锚点那一路（老写法）
  const ready = judgeText(`${kind} · 锚点 · 能应用`, withC5(T5), anchor("沈砚把信折好", "沈砚把信收进怀里"));
  judgeText(`${kind} · 锚点 · 那一段在提议之后改过`, withC5(T5), anchor("沈砚把信折好", "沈砚把信收进怀里", c5Base(T5.replace("沈砚把信折好。", "沈砚把信折好，叹了口气。"))));
  judgeText(`${kind} · 锚点 · 提议那一刻的正文里找不到锚点`, withC5(T5), anchor("沈砚把信折好", "沈砚把信收进怀里", c5Base("另一份正文。")));
  judgeText(`${kind} · 锚点 · 不止一处`, withC5(T5), anchor("码头的灯", "港口的灯"));
  judgeText(`${kind} · 锚点 · 一处都找不到`, withC5(T5), anchor("没有这一句", "替换"));
  judgeText(`${kind} · 锚点 · 那一章不在`, withC5(T5), anchor("雾从海上来", "雾", { exists: true, chapter_id: "c9", text: "x" }, "c9"));
  judgeText(`${kind} · 锚点 · 提议那一刻就没有这一章`, withC5(T5), anchor("雾从海上来", "雾", { exists: false, chapter_id: "c5" }));
  judgeText(`${kind} · 锚点是空串`, withC5(T5), anchor("", "雾"));
  judgeText(`${kind} · 没给新正文`, withC5(T5), item(kind, { chapter_id: "c5", anchor: "雾从海上来" }, {}, c5Base()));
  const emoji = ["雾从海上来🌊。", "码头的灯😀一盏盏亮了。", "沈砚把信折好。"].join("\n");
  // 两个码元的字：换成的那一个和原来那一个高位不同（😀→🌙）。共用高位的（😀→🔥）前端掐公共前缀会切开代理对，记录里留下半个字、存不进协作库；
  // 后端拼记录不切对子（`adopt_text.record`），那一种只有后端那一份测试（`test_adopt_text.py`）。
  judgeText(`${kind} · 锚点 · 两个码元的字`, withC5(emoji), item(kind, { chapter_id: "c5", anchor: "灯😀一盏" }, { text: "灯🌙一盏" }, c5Base(emoji)));
  judgeText(`${kind} · 锚点 · 跨两段`, withC5(T5), anchor("亮了。\n沈砚", "亮了。\n\n沈砚"));

  // 段号那一路：替换
  judgeText(`${kind} · 替换第 3 段 · 原文一字不差`, withC5(T5), span("replace", 3, 3, { head: head(3), paragraph_texts: texts(3, 3) }, "沈砚把信撕了。"));
  judgeText(`${kind} · 替换第 2–3 段 · 第 3 段在提议之后改过`, withC5(T5.replace("沈砚把信折好。", "沈砚把信折好，揣进袖里。")),
    span("replace", 2, 3, { head: head(2), paragraph_texts: texts(2, 3) }, "灯灭了。\n信也烧了。"));
  judgeText(`${kind} · 替换第 3 段 · 前面多了一段，原文挪到第 4 段`, withC5(`新加的一段。\n${T5}`), span("replace", 3, 3, { head: head(3), paragraph_texts: texts(3, 3) }, "沈砚把信撕了。"));
  judgeText(`${kind} · 替换第 7 段 · 越界、原文也找不回`, withC5(T5), span("replace", 7, 7, { head: "不在", paragraph_texts: ["不在的一段。"] }, "x"));
  judgeText(`${kind} · 替换第 4–3 段 · 倒着写`, withC5(T5), span("replace", 4, 3, { head: head(4), paragraph_texts: [] }, "x"));
  judgeText(`${kind} · 替换第 3 段 · 老条目没记原文、校验头对得上`, withC5(T5), span("replace", 3, 3, { head: head(3) }, "沈砚把信撕了。"));
  judgeText(`${kind} · 替换第 3 段 · 老条目没记原文、校验头对不上`, withC5(T5), span("replace", 3, 3, { head: "作者改过" }, "沈砚把信撕了。"));
  judgeText(`${kind} · 替换第 3 段 · 老条目没带校验头`, withC5(T5), span("replace", 3, 3, {}, "沈砚把信撕了。"));
  judgeText(`${kind} · 替换第 9 段 · 老条目越界`, withC5(T5), span("replace", 9, 9, { head: "x" }, "x"));
  // 段号那一路：删除（连一处接缝一起删的三种）
  judgeText(`${kind} · 删除第 3 段 · 后面还有段`, withC5(T5), span("delete", 3, 3, { head: head(3), paragraph_texts: texts(3, 3) }, ""));
  judgeText(`${kind} · 删除第 5 段 · 最后一段`, withC5(T5), span("delete", 5, 5, { head: head(5), paragraph_texts: texts(5, 5) }, ""));
  const lone = "只有这一段。\n";
  judgeText(`${kind} · 删除第 1 段 · 整章删光`, withC5(lone), item(kind, { chapter_id: "c5", delete_from: 1, delete_to: 1, head: "只有这一", paragraph_texts: ["只有这一段。"] }, { text: "" }, c5Base(lone)));
  judgeText(`${kind} · 段号两种写法一起来`, withC5(T5), item(kind, { chapter_id: "c5", replace_from: 3, replace_to: 3, delete_from: 4, delete_to: 4, head: head(3) }, { text: "x" }, c5Base()));
  judgeText(`${kind} · 段号那一路 · 那一章不在`, withC5(T5), item(kind, { chapter_id: "c9", replace_from: 1, replace_to: 1, head: "雾从海上" }, { text: "x" }, { exists: true, chapter_id: "c9", text: "x" }));

  // 记录、撤回
  const before = withC5(T5);
  const rec = textRecord(`${kind} · 记录 · 锚点`, before, ready as ChangeApply);
  const adoptedText = (ready as { text: string }).text;
  const one = () => item(kind, { chapter_id: "c5", anchor: "沈砚把信折好" }, { text: "沈砚把信收进怀里" }, c5Base(), { status: "adopted", application: rec, adoptedAt: "2026-11-26T00:00:00Z" });
  revertText(`${kind} · 撤得回`, one(), withC5(adoptedText));
  revertText(`${kind} · 撤得回 · 前面又多写了一段`, one(), withC5(`作者后来加的一段。\n${adoptedText}`));
  revertText(`${kind} · 采纳之后那一处又改过`, one(), withC5(adoptedText.replace("沈砚把信收进怀里", "沈砚把信扔进海里")));
  revertText(`${kind} · 改后那一截连着前后文出现了两处`, one(), withC5(`${adoptedText}\n${adoptedText}`));
  revertText(`${kind} · 那一章不在了`, one(), book());
  const emojiBefore = withC5(emoji);
  const emojiApply = cases.find((one) => one.name === `${kind} · 锚点 · 两个码元的字`)?.expect.apply ?? null;
  const emojiRec = textRecord(`${kind} · 记录 · 两个码元的字`, emojiBefore, emojiApply as ChangeApply);
  revertText(`${kind} · 撤得回 · 两个码元的字`, item(kind, { chapter_id: "c5", anchor: "灯😀一盏" }, { text: "灯🌙一盏" }, c5Base(emoji),
    { status: "adopted", application: emojiRec, adoptedAt: "2026-11-26T00:00:00Z" }), withC5((emojiApply as { text: string }).text));
}

// --- text.insert ----------------------------------------------------------

{
  const kind = "text.insert";
  const after = (index: number, head: string | null, proposed: string) =>
    item(kind, { chapter_id: "c5", after_paragraph: index, ...(head === null ? {} : { head }) }, { text: proposed }, c5Base());
  const legacy = (proposed: string, base = c5Base(), chapterId = "c5") => item(kind, { chapter_id: chapterId, anchor: "" }, { text: proposed }, base);

  const ready = judgeText(`${kind} · 插在第 2 段后`, withC5(T5), after(2, "码头的灯", "潮水退了。"));
  judgeText(`${kind} · 插在全章最前`, withC5(T5), after(0, "", "那年冬天。"));
  judgeText(`${kind} · 插在第 3 段后 · 正好落在下一个节拍起点上`, withC5(T5), after(3, "沈砚把信", "他把信揣进怀里。"));
  judgeText(`${kind} · 插在最后一段后`, withC5(T5), after(5, "码头的灯", "夜深了。"));
  judgeText(`${kind} · 插在第 9 段后 · 越界`, withC5(T5), after(9, "x", "x"));
  judgeText(`${kind} · 插在第 3 段后 · 校验头对不上`, withC5(T5), after(3, "作者改过", "x"));
  judgeText(`${kind} · 插在第 3 段后 · 没带校验头`, withC5(T5), after(3, null, "x"));
  const emoji = ["雾从海上来🌊。", "码头的灯😀一盏盏亮了。", "沈砚把信折好。"].join("\n");
  judgeText(`${kind} · 插在第 1 段后 · 两个码元的字`, withC5(emoji), item(kind, { chapter_id: "c5", after_paragraph: 1, head: "雾从海上" }, { text: "🌙夜里起风。" }, c5Base(emoji)));
  judgeText(`${kind} · 老写法 · 追加到章末`, withC5(T5), legacy("\n天亮了。"));
  judgeText(`${kind} · 老写法 · 这一章在提议之后改过`, withC5(`${T5}\n作者后来写的。`), legacy("\n天亮了。"));
  judgeText(`${kind} · 老写法 · 那一章不在`, withC5(T5), legacy("x", { exists: true, chapter_id: "c9", text: "x" }, "c9"));
  judgeText(`${kind} · 老写法 · 提议那一刻就没有这一章`, withC5(T5), legacy("x", { exists: false, chapter_id: "c5" }));
  judgeText(`${kind} · 没给新正文`, withC5(T5), item(kind, { chapter_id: "c5", after_paragraph: 2, head: "码头的灯" }, {}, c5Base()));
  judgeText(`${kind} · 段号两种写法一起来 · 落回老写法追加到章末`, withC5(T5), item(kind, { chapter_id: "c5", after_paragraph: 2, replace_from: 3, replace_to: 3, head: "码头的灯" }, { text: "\nx" }, c5Base()));

  const before = withC5(T5);
  const rec = textRecord(`${kind} · 记录 · 插在第 2 段后`, before, ready as ChangeApply);
  const adoptedText = (ready as { text: string }).text;
  const one = () => item(kind, { chapter_id: "c5", after_paragraph: 2, head: "码头的灯" }, { text: "潮水退了。" }, c5Base(), { status: "adopted", application: rec, adoptedAt: "2026-11-26T00:00:00Z" });
  revertText(`${kind} · 撤得回`, one(), withC5(adoptedText));
  revertText(`${kind} · 采纳之后那一段又改过`, one(), withC5(adoptedText.replace("潮水退了。", "潮水涨了。")));
  // 整章从空写起：记录里前后文、改前都是空串，撤回只在这一章现在也是空的时候撤（D42 那一支）。
  const empty = withC5("");
  const whole = judgeText(`${kind} · 老写法 · 空章追加`, empty, legacy("第一句。", c5Base("")));
  const wholeRec = textRecord(`${kind} · 记录 · 空章追加`, empty, whole as ChangeApply);
  const blankOne = () => item(kind, { chapter_id: "c5", anchor: "" }, { text: "第一句。" }, c5Base(""), { status: "adopted", application: { ...wholeRec, after: "", contextBefore: "", contextAfter: "" }, adoptedAt: "2026-11-26T00:00:00Z" });
  revertText(`${kind} · 记录全空 · 这一章现在也是空的`, blankOne(), withC5(""));
  revertText(`${kind} · 记录全空 · 这一章现在有字`, blankOne(), withC5("有字了。"));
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
  "后端各拿同一份逐条比。kinds 是全部 69 类（= 前端 changeKinds()）；三段只写已经搬到后端的那几类（第 1 批：七类带墓碑的删除；第 2 批：十五类新增；第 3 批：二十类整格改字；第 4 批：正文替换 / 插入两类）。" +
  "chapterWrites：正文两类（第 4 批）每一条能写的 apply 写完以后那一章整组节拍范围，由前端 shiftBeatRangesAtEdits 现算（同 setDraftText 那一下），后端 adopt_text.ranges_after 逐条比。" +
  "作品（work / before / after / now）是 GET /work 那一份的形状；条目是 ChangeItemView；墓碑是 GET /tombstones/{id} 回的 {kind, targetId, payload}。" +
  "只比 outcome + apply：卡面上摆的字（detail、why、changedField）不进合同。records 里 expect 为 null = 记不下来（没拿到墓碑 id 或新增 id）。";

describe.runIf(process.env.WRITE_ADOPT_CASES === "1")("生成 contracts/adopt-cases.json", () => {
  it("写盘", () => {
    for (const section of [cases, records, undo, chapterWrites]) {
      const names = section.map((one) => one.name);
      expect(new Set(names).size).toBe(names.length);
    }
    const body = { why: WHY, kinds: changeKinds().map((one) => one.kind), cases, records, undo, chapterWrites };
    writeFileSync(OUT, `${format(body, 5)}\n`, "utf8");
  });
});
