import {
  cardValuesDropped,
  categoryGroup,
  nodeValuesDropped,
  UNDO_CONTEXT,
  type Application,
  type ApplyReceipt,
  type ChangeApply,
  type SwappedCard,
  type UndoWork,
} from "../changeList";
import { isChapterShaped } from "../manuscriptStructure";
import { chapterSiblings, fieldValueAt, INITIAL_VALUE_KEY, planAfterIdOf, timeSiblings } from "../model";
import type { CardCategory, FieldDef, FieldValue, Work } from "../types";

/**
 * 第 3 批整格改字那二十类、第 4 批正文两类（`chapter`，`backend/adopt_text.py` 的 `record`）、第 5 批挪动十一类与设置两类
 * （`backend/adopt_moves.py` / `backend/adopt_rest5.py`）的采纳记录，**后端拼的那一份**在测试里的抄本。
 *
 * 前端 `applicationOf` 那几支均已删去（记录在后端拼），可前端还留着撤回判定（`assessUndo`，卡上摆「撤回」还是「已经修改，无法撤回」）——
 * 那几份撤回用例要一份真样子的记录当输入，从这里拿。
 *
 * 和后端那一份逐字一样：`adoptCases.contract.test.ts` 拿冻住的 `records` 逐条比这一份；顺手钉产品那一侧（`applicationOf`）一份都不拼。
 * **产品代码不许 import 它**。
 */
export function backendRecordOf(
  apply: ChangeApply,
  before: UndoWork,
  after: UndoWork = before,
  receipt: ApplyReceipt = { createdId: null },
): Application | null {
  const one = build(apply as unknown as Record<string, unknown>, before, after, receipt);
  return one === null ? null : (one as unknown as Application);
}

/**
 * 第 5 批那八类删除在改走墓碑之前（CONTROL 11-27 定 ①）前端老路拼的「照记录重建」老形状记录：只给测试老记录向后兼容的撤回 / 卡面用例用，
 * 不进 `contracts/adopt-cases.json` 的 `records`（新记录一律 `{kind, targetId, tombstoneId}`）。
 */
export function legacyDeleteRecordOf(apply: ChangeApply, before: UndoWork): Application | null {
  const one = buildLegacyDelete(apply as unknown as Record<string, unknown>, before);
  return one === null ? null : (one as unknown as Application);
}

type Row = Record<string, unknown>;

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value.filter((one) => typeof one === "object" && one !== null) as Row[]) : []);
const find = (value: unknown, id: unknown): Row | undefined => rows(value).find((one) => one.id === id);
const pick = (row: Row, keys: readonly string[]): Row => Object.fromEntries(keys.filter((key) => key in row).map((key) => [key, row[key]]));
const copy = (value: unknown): unknown => (Array.isArray(value) ? [...value] : value);
const copyField = (field: FieldDef): FieldDef => ({ ...field, options: field.options.map((option) => ({ ...option })) });
const byPosition = <T extends { position: number }>(list: readonly T[]): T[] => [...list].sort((a, b) => a.position - b.position);
const idsOf = (list: readonly { id: string }[]): string[] => list.map((one) => one.id);
const emptyValue = (type: unknown): FieldValue => (type === "text" ? "" : type === "multi" ? [] : null);

function cardOf(before: UndoWork, kind: unknown, id: unknown): Row | undefined {
  return find(kind === "concept" ? before.concepts : before.relations, id);
}

function cardFieldsOf(card: Row): Row {
  const relation = "aId" in card;
  return {
    cardType: card.type,
    value: relation ? card.value : "",
    description: card.description,
    title: relation ? "" : card.title,
    aliases: [...((card.aliases as string[] | undefined) ?? [])],
    aId: relation ? card.aId : "",
    bId: relation ? card.bId : "",
    directed: relation ? card.directed : false,
  };
}

function refCells(span: unknown, timePointId: unknown): Row {
  const sides = (span ?? {}) as { from?: Row; to?: Row };
  return {
    fromChapterId: sides.from?.chapterId,
    fromBeatId: sides.from?.beatId ?? null,
    toChapterId: sides.to?.chapterId,
    toBeatId: sides.to?.beatId ?? null,
    timePointId,
  };
}

function build(apply: Row, before: UndoWork, after: UndoWork, receipt: ApplyReceipt): Row | null {
  const patch = (apply.patch ?? {}) as Row;
  switch (apply.to) {
    case "node": {
      const node = find(before.nodes, apply.nodeId);
      return node === undefined ? null : { kind: "node", nodeId: apply.nodeId, before: node.body, after: apply.body };
    }
    case "card": {
      const card = cardOf(before, apply.cardKind, apply.id);
      if (card === undefined) return null;
      const snapshots = (card.snapshots ?? {}) as Row;
      const at = apply.at as string | null;
      const hadOwn = at === null || at in snapshots;
      const own = at === null ? card.description : snapshots[at];
      return { kind: "card", cardKind: apply.cardKind, cardId: apply.id, at, hadOwnVersion: hadOwn, before: hadOwn ? own : null, after: apply.description };
    }
    case "timePointEdit": {
      const node = find(before.timeNodes, apply.id);
      return node === undefined ? null : { kind: "timePointEdit", timeNodeId: apply.id, before: pick(node, Object.keys(patch)), after: { ...patch } };
    }
    case "cardExistence": {
      const card = cardOf(before, apply.cardKind, apply.id);
      return card === undefined
        ? null
        : { kind: "cardExistence", cardKind: apply.cardKind, cardId: apply.id, before: pick(card, Object.keys(patch)), after: { ...patch } };
    }
    case "planNodeFields": {
      const node = find(before.nodes, apply.id);
      if (node === undefined) return null;
      const { values, ...cells } = patch;
      const now: Row = { title: node.title, timePointId: node.timePointId };
      const was: Row = pick(now, Object.keys(cells));
      if (values !== undefined && values !== null) {
        const template = rows(find(before.lines, node.lineId)?.fields);
        const held = (node.fieldValues ?? {}) as Row;
        const valuesBefore: Row = {};
        for (const fieldId of Object.keys(values as Row)) {
          const def = template.find((field) => field.id === fieldId);
          valuesBefore[fieldId] = held[fieldId] !== undefined ? held[fieldId] : def === undefined ? null : emptyValue(def.type);
        }
        was.values = valuesBefore;
      }
      return { kind: "planNodeFields", planNodeId: apply.id, before: was, after: { ...patch } };
    }
    case "chapterRename": {
      const chapter = find(before.chapters, apply.chapterId);
      return chapter === undefined ? null : { kind: "chapterRename", chapterId: apply.chapterId, before: { title: chapter.title }, after: { title: apply.title } };
    }
    case "materialEdit": {
      const material = find(before.materials, apply.materialId);
      return material === undefined
        ? null
        : { kind: "materialEdit", materialId: apply.materialId, before: pick(material, Object.keys(patch)), after: { ...patch } };
    }
    case "cardFields": {
      const card = cardOf(before, apply.cardKind, apply.id);
      if (card === undefined) return null;
      const now = cardFieldsOf(card);
      const keys = Object.keys(patch);
      return {
        kind: "cardFields",
        cardKind: apply.cardKind,
        cardId: apply.id,
        before: Object.fromEntries(keys.map((key) => [key, copy(now[key])])),
        after: Object.fromEntries(keys.map((key) => [key, copy(patch[key])])),
      };
    }
    case "cardFieldValues": {
      const card = cardOf(before, apply.cardKind, apply.id);
      if (card === undefined) return null;
      const at = apply.at as string | null;
      const key = at ?? INITIAL_VALUE_KEY;
      const history = (card.fieldValues ?? {}) as Record<string, Row>;
      const hadOwnValues: Record<string, boolean> = {};
      const was: Row = {};
      for (const fieldId of Object.keys(apply.values as Row)) {
        const own = Object.prototype.hasOwnProperty.call(history[fieldId] ?? {}, key);
        hadOwnValues[fieldId] = own;
        if (own) {
          was[fieldId] = (history[fieldId] as Row)[key];
          continue;
        }
        const found = fieldValueAt({ timeNodes: before.timeNodes } as Work, card as never, fieldId, at);
        was[fieldId] = found.written ? found.value : null;
      }
      return { kind: "cardFieldValues", cardKind: apply.cardKind, cardId: apply.id, at, hadOwnValues, before: was, after: { ...(apply.values as Row) } };
    }
    case "writingRuleEdit": {
      const rule = find(before.writingRules, apply.ruleId);
      if (rule === undefined) return null;
      const key = Object.keys(patch)[0];
      return { kind: "writingRuleEdit", ruleId: rule.id, before: { [key]: rule[key] }, after: { ...patch }, updatedAt: rule.updatedAt };
    }
    case "workTitle":
      return before.title === undefined ? null : { kind: "workTitle", before: before.title, after: apply.title };
    case "noteEdit": {
      const note = find(before.notes, apply.noteId);
      return note === undefined
        ? null
        : { kind: "noteEdit", noteId: note.id, before: { body: note.body }, after: { body: apply.body }, updatedAt: note.updatedAt };
    }
    case "noteFolderRename": {
      const folder = find(before.noteFolders, apply.folderId);
      return folder === undefined ? null : { kind: "noteFolderRename", folderId: folder.id, before: { title: folder.title }, after: { title: apply.title } };
    }
    case "planNodeRefUpdate": {
      const ref = find(find(before.nodes, apply.nodeId)?.textRefs, apply.refId);
      return ref === undefined
        ? null
        : { kind: "planNodeRefUpdate", nodeId: apply.nodeId, refId: apply.refId, before: refCells(ref, ref.timePointId), after: refCells(apply.span, apply.timePointId) };
    }
    case "chapterOutline": {
      const chapter = find(before.chapters, apply.chapterId);
      return chapter === undefined ? null : { kind: "chapterOutline", chapterId: apply.chapterId, before: chapter.outline, after: apply.outline };
    }
    case "volumeOutline": {
      const volume = find(before.volumes, apply.volumeId);
      return volume === undefined ? null : { kind: "volumeOutline", volumeId: apply.volumeId, before: volume.outline, after: apply.outline };
    }
    case "storyLineRename": {
      const line = find(before.lines, apply.id);
      return line === undefined ? null : { kind: "storyLineRename", lineId: apply.id, before: { title: line.title }, after: { title: apply.title } };
    }
    case "volumeRename": {
      const volume = find(before.volumes, apply.volumeId);
      return volume === undefined ? null : { kind: "volumeRename", volumeId: apply.volumeId, before: { title: volume.title }, after: { title: apply.title } };
    }
    case "beatFields": {
      const beat = rows(before.chapters).flatMap((chapter) => rows(chapter.beats)).find((one) => one.id === apply.beatId);
      const key = Object.keys(patch)[0];
      return beat === undefined || key === undefined ? null : { kind: "beatFields", beatId: beat.id, before: { [key]: beat[key] }, after: { ...patch } };
    }
    case "cardCategoryRename": {
      const category = find(before.cardCategories, apply.id);
      return category === undefined
        ? null
        : { kind: "cardCategoryRename", categoryId: apply.id, before: { name: category.name }, after: { name: apply.name } };
    }
    case "chapter":
      return chapterRecord(apply, before);
    case "timePointMove": {
      const node = before.timeNodes.find((one) => one.id === apply.id);
      if (node === undefined) return null;
      const swapped = (receipt.swapped ?? []) as readonly SwappedCard[];
      return {
        kind: "timePointMove",
        timeNodeId: apply.id,
        before: { parentId: node.parentId, siblings: idsOf(timeSiblings(before.timeNodes, node.parentId)) },
        after: { parentId: apply.parentId, siblings: idsOf(timeSiblings(after.timeNodes, apply.parentId as string | null)) },
        ...(swapped.length === 0 ? {} : { swapped: swapped.map((card) => ({ kind: card.kind, id: card.id })) }),
      };
    }
    case "planNodeMove": {
      const node = before.nodes.find((one) => one.id === apply.id);
      if (node === undefined) return null;
      return {
        kind: "planNodeMove",
        planNodeId: apply.id,
        before: { lineId: node.lineId, parentId: node.parentId, afterId: planAfterIdOf(before.nodes, node.id) },
        after: { lineId: apply.lineId, parentId: apply.parentId, afterId: apply.afterId },
      };
    }
    case "noteMove": {
      const note = before.notes?.find((one) => one.id === apply.noteId);
      return note === undefined ? null : { kind: "noteMove", noteId: note.id, before: { folderId: note.folderId }, after: { folderId: apply.folderId } };
    }
    case "noteFolderMove": {
      const folder = before.noteFolders?.find((one) => one.id === apply.folderId);
      return folder === undefined
        ? null
        : { kind: "noteFolderMove", folderId: folder.id, before: { parentId: folder.parentId }, after: { parentId: apply.parentId } };
    }
    case "beatRange": {
      const beat = before.chapters.flatMap((chapter) => chapter.beats).find((one) => one.id === apply.beatId);
      if (beat === undefined) return null;
      return {
        kind: "beatRange",
        beatId: apply.beatId,
        before: { rangeStart: beat.range?.start ?? null, rangeEnd: beat.range?.end ?? null },
        after: { rangeStart: apply.rangeStart, rangeEnd: apply.rangeEnd },
      };
    }
    case "chapterMove": {
      const chapter = before.chapters.find((one) => one.id === apply.chapterId);
      if (chapter === undefined) return null;
      const landed = idsOf(chapterSiblings(after.chapters, apply.volumeId as string | null));
      if (!landed.includes(apply.chapterId as string)) return null;
      return {
        kind: "chapterMove",
        chapterId: apply.chapterId,
        before: { volumeId: chapter.volumeId, siblings: idsOf(chapterSiblings(before.chapters, chapter.volumeId)) },
        after: { volumeId: apply.volumeId, siblings: landed },
      };
    }
    case "beatMove": {
      const order = (work: UndoWork): string[] | null => {
        const chapter = work.chapters.find((one) => one.id === apply.chapterId);
        return chapter === undefined ? null : idsOf(byPosition(chapter.beats));
      };
      const was = order(before);
      const now = order(after);
      if (was === null || now === null || !was.includes(apply.beatId as string) || !now.includes(apply.beatId as string)) return null;
      return { kind: "beatMove", beatId: apply.beatId, chapterId: apply.chapterId, before: { siblings: was }, after: { siblings: now } };
    }
    case "storyLineMove": {
      const was = idsOf(byPosition(before.lines));
      const now = idsOf(byPosition(after.lines));
      if (!was.includes(apply.id as string) || !now.includes(apply.id as string)) return null;
      return { kind: "storyLineMove", lineId: apply.id, before: { siblings: was }, after: { siblings: now } };
    }
    case "volumeMove": {
      const was = idsOf(byPosition(before.volumes));
      const now = idsOf(byPosition(after.volumes));
      if (!was.includes(apply.volumeId as string) || !now.includes(apply.volumeId as string)) return null;
      return { kind: "volumeMove", volumeId: apply.volumeId, before: { siblings: was }, after: { siblings: now } };
    }
    case "materialMove": {
      const was = idsOf(byPosition(before.materials));
      const now = idsOf(byPosition(after.materials));
      if (!was.includes(apply.materialId as string) || !now.includes(apply.materialId as string)) return null;
      return { kind: "materialMove", materialId: apply.materialId, before: { siblings: was }, after: { siblings: now } };
    }
    case "cardCategoryMove": {
      const category = (before.cardCategories ?? []).find((one) => one.id === apply.id);
      if (category === undefined) return null;
      const was = idsOf(categoryGroup(before.cardCategories, category.kind));
      const now = idsOf(categoryGroup(after.cardCategories, category.kind));
      if (!now.includes(apply.id as string)) return null;
      return { kind: "cardCategoryMove", categoryId: apply.id, before: { siblings: was }, after: { siblings: now } };
    }
    case "storyLineSettings": {
      const line = before.lines.find((one) => one.id === apply.id);
      if (line === undefined) return null;
      const was: Row = {};
      const will: Row = {};
      if (apply.description !== undefined) {
        was.description = line.description ?? "";
        will.description = apply.description;
      }
      if (apply.fields !== undefined) {
        was.fields = (line.fields ?? []).map(copyField);
        will.fields = (apply.fields as FieldDef[]).map(copyField);
      }
      return {
        kind: "storyLineSettings",
        lineId: apply.id,
        before: was,
        after: will,
        droppedValues: apply.fields === undefined ? {} : nodeValuesDropped(before.nodes, line.fields ?? [], apply.fields as FieldDef[]),
      };
    }
    case "cardCategorySettings": {
      const category = (before.cardCategories ?? []).find((one) => one.id === apply.id) as CardCategory | undefined;
      if (category === undefined) return null;
      const was: Row = {};
      const will: Row = {};
      if (apply.description !== undefined) {
        was.description = category.description;
        will.description = apply.description;
      }
      if (apply.template !== undefined) {
        was.template = category.template;
        will.template = apply.template;
      }
      if (apply.fields !== undefined) {
        was.fields = category.fields.map(copyField);
        will.fields = (apply.fields as FieldDef[]).map(copyField);
      }
      const cards = category.kind === "concept" ? before.concepts : before.relations;
      return {
        kind: "cardCategorySettings",
        categoryId: apply.id,
        before: was,
        after: will,
        droppedValues:
          apply.fields === undefined ? [] : cardValuesDropped(cards, category.kind, category.fields, apply.fields as FieldDef[]),
      };
    }
    case "chapterSplit": {
      const change = receipt.structure ?? null;
      if (change === null || !isChapterShaped(change.before) || !isChapterShaped(change.after)) return null;
      return {
        kind: "chapterSplit",
        chapterId: apply.chapterId,
        newChapterId: apply.newChapterId,
        offset: apply.offset,
        newTitle: apply.newTitle,
        before: change.before,
        after: change.after,
      };
    }
    case "beatSplit": {
      const change = receipt.structure ?? null;
      if (change === null || isChapterShaped(change.before) || isChapterShaped(change.after)) return null;
      return {
        kind: "beatSplit",
        beatId: apply.beatId,
        newBeatId: apply.newBeatId,
        offset: apply.offset,
        newTitle: apply.newTitle,
        before: change.before,
        after: change.after,
      };
    }
    case "chapterMerge": {
      const change = receipt.structure ?? null;
      if (change === null || !isChapterShaped(change.before) || !isChapterShaped(change.after)) return null;
      return {
        kind: "chapterMerge",
        chapterIds: [...(apply.chapterIds as readonly string[])],
        keepChapterId: apply.keepChapterId,
        before: change.before,
        after: change.after,
      };
    }
    case "beatMerge": {
      const change = receipt.structure ?? null;
      if (change === null || isChapterShaped(change.before) || isChapterShaped(change.after)) return null;
      return {
        kind: "beatMerge",
        beatIds: [...(apply.beatIds as readonly string[])],
        keepBeatId: apply.keepBeatId,
        before: change.before,
        after: change.after,
      };
    }
    default:
      return null;
  }
}

function buildLegacyDelete(apply: Row, before: UndoWork): Row | null {
  switch (apply.to) {
    case "writingRuleRemove": {
      const rule = before.writingRules.find((one) => one.id === apply.ruleId);
      if (rule === undefined) return null;
      return {
        kind: "writingRuleRemove",
        ruleId: rule.id,
        text: rule.text,
        enabled: rule.enabled,
        createdAt: rule.createdAt,
        updatedAt: rule.updatedAt,
        sourceChangeItemId: rule.sourceChangeItemId,
        scope: [...rule.scope],
      };
    }
    case "noteRemove": {
      const note = before.notes?.find((one) => one.id === apply.noteId);
      if (note === undefined) return null;
      return { kind: "noteRemove", noteId: note.id, body: note.body, folderId: note.folderId, createdAt: note.createdAt, updatedAt: note.updatedAt };
    }
    case "noteFolderRemove": {
      const folder = before.noteFolders?.find((one) => one.id === apply.folderId);
      return folder === undefined ? null : { kind: "noteFolderRemove", folderId: folder.id, title: folder.title, parentId: folder.parentId };
    }
    case "storyLineRemove": {
      const order = byPosition(before.lines);
      const at = order.findIndex((one) => one.id === apply.id);
      if (at < 0) return null;
      const line = order[at];
      return {
        kind: "storyLineRemove",
        lineId: line.id,
        title: line.title,
        color: line.color,
        position: at,
        description: line.description ?? "",
        fields: (line.fields ?? []).map(copyField),
      };
    }
    case "timeFolderDissolve": {
      const folder = before.timeNodes.find((one) => one.id === apply.folderId);
      if (folder === undefined || folder.kind !== "folder") return null;
      const siblings = byPosition(before.timeNodes.filter((one) => one.parentId === folder.parentId));
      return {
        kind: "timeFolderDissolve",
        folderId: folder.id,
        title: folder.title,
        description: folder.description,
        parentId: folder.parentId,
        position: siblings.findIndex((one) => one.id === folder.id),
        childIds: idsOf(byPosition(before.timeNodes.filter((one) => one.parentId === folder.id))),
      };
    }
    case "materialRemove": {
      const order = byPosition(before.materials);
      const at = order.findIndex((one) => one.id === apply.materialId);
      if (at < 0) return null;
      const material = order[at];
      return { kind: "materialRemove", materialId: material.id, title: material.title, body: material.body, useWhen: material.useWhen, position: at };
    }
    case "volumeRemove": {
      const order = byPosition(before.volumes);
      const at = order.findIndex((one) => one.id === apply.volumeId);
      if (at < 0) return null;
      const volume = order[at];
      return { kind: "volumeRemove", volumeId: volume.id, title: volume.title, outline: volume.outline, position: at };
    }
    case "cardCategoryRemove": {
      const category = (before.cardCategories ?? []).find((one) => one.id === apply.id);
      if (category === undefined) return null;
      return {
        kind: "cardCategoryRemove",
        categoryId: category.id,
        cardKind: category.kind,
        name: category.name,
        description: category.description,
        template: category.template,
        fields: category.fields.map(copyField),
        position: categoryGroup(before.cardCategories, category.kind).findIndex((one) => one.id === category.id),
      };
    }
    default:
      return null;
  }
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** 正文两类：改前 / 改后整章掐掉公共前后缀、前后各留 `UNDO_CONTEXT` 个 UTF-16 字；不把代理对切成两半（同后端 `adopt_text.record`）。 */
function chapterRecord(apply: Row, before: UndoWork): Row | null {
  const chapterId = apply.chapterId as string;
  const was = before.chapterTexts[chapterId];
  if (was === undefined) return null;
  const now = apply.text as string;
  let head = 0;
  while (head < was.length && head < now.length && was[head] === now[head]) head += 1;
  if (head > 0 && isHigh(now.charCodeAt(head - 1))) head -= 1;
  let tail = 0;
  while (tail < was.length - head && tail < now.length - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail += 1;
  if (tail > 0 && isLow(now.charCodeAt(now.length - tail))) tail -= 1;
  let begin = Math.max(0, head - UNDO_CONTEXT);
  if (begin > 0 && isLow(now.charCodeAt(begin))) begin += 1;
  let stop = Math.min(now.length, now.length - tail + UNDO_CONTEXT);
  if (stop < now.length && isHigh(now.charCodeAt(stop - 1))) stop -= 1;
  return {
    kind: "chapter",
    chapterId,
    before: was.slice(head, was.length - tail),
    after: now.slice(head, now.length - tail),
    contextBefore: now.slice(begin, head),
    contextAfter: now.slice(now.length - tail, stop),
  };
}
