// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 `test_adopt_b4.py` 拿真后端核同一份。
import shapeRaw from "../../../contracts/adopt-response-shape.json?raw";
import { textHash } from "../adoptRemote";
import type { AdoptSeen, ChangeItemView } from "../api/writes";
import { applyAtOccurrence, assess, assessUndo, type ChangeApply, type UndoApply } from "../changeList";
import { shiftBeatRangesAtEdits } from "../manuscript";
import type { Work } from "../types";
import { undoWorkOf, workTextOf } from "../variants/VariantAWrite";
import { backendRecordOf } from "./backendRecord";

/**
 * 正文两类（`text.replace` / `text.insert`）采纳 / 撤回那几条后端路由的**测试替身**（采纳搬到后端第 4 批，单子 order-adopt-b4）。
 *
 * 搬到后端以后卡上「应用」「撤回」这两类调 `POST /change-items/adopt`、`POST /change-items/{id}/undo`、`GET …/undo-check`，页面照 `GET /api/work` 接书。
 * 那几份测 UI 流程的测试（live 胶囊、批量进度、一起采纳……）要后端照真的那样落正文，用这一份：
 *
 * - **判、写、记照的是合同钉住和后端一样的那几份**：判定 `assess`（`contracts/adopt-cases.json` 的 `cases`）、节拍范围 `shiftBeatRangesAtEdits`
 *   （`chapterWrites`）、记录 `backendRecordOf`（`records`，后端 `adopt_text.record` 的抄本）、撤回 `assessUndo`（`undo`）。
 * - **回包形状、作者那一路的那几句照 `contracts/adopt-response-shape.json`**：后端那份测试拿真后端核同一份（CONTROL 11-26：替身不许比真后端多一格、
 *   或者停在旧形状），`textBackend.test.ts` 核这一份。
 * - 只管正文两类：别的类撤回、撤回前那一问交回 `null`，照各份测试自己那一段桩。
 *
 * `revision` 和那一份桩共用（`bump`）：页面接书时比回包的 revision 和自己见过的，替身回的书比桩回过的旧就会一直重读。
 */
type Shape = {
  adopt: { response: string[]; result: string[] };
  undo: { response: string[] };
  undoCheck: { response: string[] };
  item: string[];
  application: string[];
  sentences: Record<
    "missing" | "stale" | "ambiguous" | "conflict" | "unrecognised" | "textReplaceGone" | "textInsertGone" | "undoModified" | "writeFailed" | "noPoint",
    string
  >;
};

export const RESPONSE_SHAPE = JSON.parse(shapeRaw) as Shape;
const SAY = RESPONSE_SHAPE.sentences;

const TEXT_KINDS: ReadonlySet<string> = new Set(["text.replace", "text.insert"]);

/** 同后端 `adopt.STATUS_WORDS`：已经有结论的那一条说的是什么。 */
const STATUS_WORDS: Record<string, string> = {
  adopted: "已采纳", rejected: "已拒绝", superseded: "已被同组选择取代", reverted: "采纳后已撤回", stale: "已失效",
};

/** 后端 `ChangeItemView` 那几格没给时的样子（夹具里的条目常常少几格）。 */
const ITEM_DEFAULTS: Record<string, unknown> = {
  adoptedAt: null, application: null, derivedFromItemId: null, editedByAuthor: false, originalPayload: null, outcomeNote: null, rationale: "",
  revertedAt: null, variantGroup: "", variantIndex: 0, versionNumber: 1, position: 0, base: {}, payload: {}, target: {},
};

type Json = (value: unknown, status?: number) => Response;
const json: Json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

export type TextBackend = {
  /** 后端那一本书（`GET /api/work` 回它；采纳 / 撤回写的就是它）。 */
  readonly book: Work;
  /** 桩里别的写也走这一个计数（`return json({ revision: backend.bump() })`）。 */
  bump(): number;
  readonly revision: number;
  /** 这几条路由归它答（`POST …/adopt`、正文两类的 `POST …/undo` / `GET …/undo-check`、`GET /api/work`）；别的回 `null`，照桩自己那一段。 */
  answer(url: string, method: string, raw: string | null): Promise<Response | null>;
};

/** 要替身在某一条上「没写成」时给哪一种（同后端那两种：写进作品那一步出错、「应用变更前」那个历史点存不上；都一字不写、停在这一条）。 */
export type TextBackendRefusal = "write_failed" | "no_point";

export function textBackend(
  items: ChangeItemView[],
  work: Work,
  options: { serveWork?: boolean; refuse?: (itemId: string) => TextBackendRefusal | null } = {},
): TextBackend {
  const book = structuredClone(work);
  let revision = book.revision ?? 0;
  const serveWork = options.serveWork ?? true;

  const view = (item: ChangeItemView): Record<string, unknown> =>
    Object.fromEntries(RESPONSE_SHAPE.item.map((key) => [key, (item as Record<string, unknown>)[key] ?? ITEM_DEFAULTS[key] ?? null]));

  const write = (apply: ChangeApply | UndoApply) => {
    if (apply.to !== "chapter") throw new Error(`替身只写正文两类：${apply.to}`);
    const chapter = book.chapters.find((one) => one.id === apply.chapterId);
    if (chapter === undefined) throw new Error(`没有这一章：${apply.chapterId}`);
    // 同后端 `adopt_text.ranges_after`（合同 `chapterWrites`）：这一章有节拍就照改动位置挪整组范围。
    if (chapter.beats.length > 0) {
      const offsets = chapter.beats.map((beat) => ({ id: beat.id, start: beat.range?.start ?? 0, end: beat.range?.end ?? 0 }));
      const current = Object.fromEntries(chapter.beats.map((beat) => [beat.id, beat.range]));
      const { ranges } = shiftBeatRangesAtEdits(apply.text, apply.edits ?? [], offsets, current, null);
      chapter.beats = chapter.beats.map((beat) => ({ ...beat, range: ranges[beat.id] ?? null }));
    }
    chapter.text = apply.text;
    revision += 1;
  };

  const refused = (itemId: string, code: string, why: string, item: ChangeItemView | undefined) => ({
    itemId, outcome: "refused" as const, code, why, item: item === undefined ? null : view(item),
  });

  async function picked(item: ChangeItemView, seen: AdoptSeen | undefined): Promise<ChangeApply | "stale" | null> {
    if (seen?.outcome !== "ambiguous" || typeof seen.occurrence !== "number" || typeof seen.textHash !== "string") return null;
    const chapterId = (item.target as Record<string, unknown>)["chapter_id"];
    const text = typeof chapterId === "string" ? book.chapters.find((one) => one.id === chapterId)?.text : undefined;
    if (text === undefined || (await textHash(text)) !== seen.textHash) return "stale";
    return applyAtOccurrence(item, workTextOf(book, {}), seen.occurrence) ?? "stale";
  }

  async function adopt(raw: string | null): Promise<Response> {
    const body = JSON.parse(raw ?? "{}") as { itemIds?: string[]; seen?: Record<string, AdoptSeen> };
    const ids = body.itemIds ?? [];
    const results: ReturnType<typeof refused>[] | Record<string, unknown>[] = [];
    let stoppedAt: number | null = null;
    for (const [index, itemId] of ids.entries()) {
      const item = items.find((one) => one.id === itemId);
      const stop = (code: string, why: string) => {
        (results as Record<string, unknown>[]).push(refused(itemId, code, why, item));
        stoppedAt = index;
      };
      if (item === undefined) { stop("missing", SAY.missing); break; }
      if (item.status !== "pending") { stop("not_pending", `已经有结论了（${STATUS_WORDS[item.status] ?? item.status}）`); break; }
      if (!TEXT_KINDS.has(item.kind)) throw new Error(`替身只采纳正文两类：${item.kind}`);
      const verdict = assess(item, workTextOf(book, {}));
      const seen = body.seen?.[itemId];
      let apply: ChangeApply | null = null;
      if (verdict.outcome === "ready") apply = verdict.apply;
      else if (verdict.outcome === "drifted") {
        if (verdict.apply === null) { stop("conflict", SAY.conflict); break; }
        if (seen?.outcome !== "drifted") { stop("stale", SAY.stale); break; }
        apply = verdict.apply;
      } else if (verdict.outcome === "ambiguous") {
        const at = await picked(item, seen);
        if (at === null) { stop("ambiguous", SAY.ambiguous); break; }
        if (at === "stale") { stop("stale", SAY.stale); break; }
        apply = at;
      } else if (verdict.outcome === "missing") {
        stop("target_missing", item.kind === "text.insert" ? SAY.textInsertGone : SAY.textReplaceGone);
        break;
      } else { stop("unrecognised", SAY.unrecognised); break; }
      const failure = options.refuse?.(itemId) ?? null;
      if (failure !== null) { stop(failure, failure === "write_failed" ? SAY.writeFailed : SAY.noPoint); break; }
      const before = undoWorkOf(structuredClone(book));
      write(apply);
      item.status = "adopted";
      item.application = backendRecordOf(apply, before);
      item.adoptedAt = "2026-11-26T00:00:00Z";
      (results as Record<string, unknown>[]).push({ itemId, outcome: "adopted", code: null, why: null, item: view(item) });
    }
    return json({ results, stoppedAt, revision, historyVersionId: "h-adopt", batchId: ids.length > 1 ? "batch-1" : null });
  }

  function undo(item: ChangeItemView): Response {
    const verdict = assessUndo(item, undoWorkOf(book), null);
    if (verdict.outcome !== "revertible") {
      return json({ outcome: "refused", code: "modified", why: SAY.undoModified, item: view(item), revision, historyVersionId: null });
    }
    write(verdict.apply);
    item.status = "pending";
    item.application = null;
    item.revertedAt = "2026-11-26T00:00:00Z";
    return json({ outcome: "reverted", code: null, why: null, item: view(item), revision, historyVersionId: "h-undo" });
  }

  function undoCheck(item: ChangeItemView): Response {
    const can = item.status === "adopted" && assessUndo(item, undoWorkOf(book), null).outcome === "revertible";
    return json({ canUndo: can, code: can ? null : "modified", why: can ? null : SAY.undoModified, reasons: [], plain: null, batchId: null, batchSize: 0 });
  }

  return {
    book,
    get revision() {
      return revision;
    },
    bump() {
      revision += 1;
      return revision;
    },
    async answer(url, method, raw) {
      const path = new URL(url, "http://x").pathname.replace(/^\/api(?=\/)/, "");
      if (method === "POST" && path === "/change-items/adopt") return adopt(raw);
      const one = /^\/change-items\/([^/]+)\/(undo|undo-check)$/.exec(path);
      if (one !== null) {
        const item = items.find((entry) => entry.id === one[1]);
        if (item === undefined || !TEXT_KINDS.has(item.kind)) return null;
        if (method === "POST" && one[2] === "undo") return undo(item);
        if (method === "GET" && one[2] === "undo-check") return undoCheck(item);
      }
      if (serveWork && method === "GET" && path === "/work") return json({ ...structuredClone(book), revision });
      return null;
    },
  };
}
