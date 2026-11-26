import { UNDO_CONTEXT, type Application, type ChangeApply, type UndoWork } from "../changeList";
import { fieldValueAt, INITIAL_VALUE_KEY } from "../model";
import type { FieldValue, Work } from "../types";

/**
 * 第 3 批整格改字那二十类、第 4 批正文两类（`chapter`，`backend/adopt_text.py` 的 `record`）的采纳记录，**后端拼的那一份**（`backend/adopt_record.py`）在测试里的抄本。
 *
 * 前端 `applicationOf` 那二十支删了（采纳搬到后端第 3 批，单子 order-adopt-b3：记录在后端拼），可前端还留着撤回判定（`assessUndo`，卡上摆「撤回」
 * 还是「已经修改，无法撤回」）——那几份撤回用例要一份真样子的记录当输入，从这里拿。
 *
 * 和后端那一份逐字一样：`adoptCases.contract.test.ts` 拿冻住的 `records`（2ce33fa 冻进去时跑的就是删掉之前那二十支）逐条比这一份。
 * **产品代码不许 import 它**（产品那一侧这二十类一份记录都不拼）。不是这二十类回 `null`。
 */
export function backendRecordOf(apply: ChangeApply, before: UndoWork): Application | null {
  const one = build(apply as unknown as Record<string, unknown>, before);
  return one === null ? null : (one as unknown as Application);
}

type Row = Record<string, unknown>;

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value.filter((one) => typeof one === "object" && one !== null) as Row[]) : []);
const find = (value: unknown, id: unknown): Row | undefined => rows(value).find((one) => one.id === id);
const pick = (row: Row, keys: readonly string[]): Row => Object.fromEntries(keys.filter((key) => key in row).map((key) => [key, row[key]]));
const copy = (value: unknown): unknown => (Array.isArray(value) ? [...value] : value);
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

function build(apply: Row, before: UndoWork): Row | null {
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
