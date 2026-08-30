import type { Material } from "../types";
import { API_BASE } from "./client";
import type { components, operations } from "./schema";

/**
 * The writing half of the boundary. Stage 1 of the migration (parent design
 * 3.4) connects one slice at a time; 资料 is the first, so this file holds
 * the three material routes the 资料 pane actually calls, plus the shape every
 * other slice will reuse. (`PUT /materials/order` exists on the server; no
 * surface reorders 资料, and an endpoint nobody calls is an endpoint nobody
 * tests.)
 *
 * Two rules from the write contract (`research/write-api-contract.md`) are
 * load-bearing here and easy to lose:
 *
 *  - Requests carry **only the fields that endpoint writes**. The models are
 *    `extra="forbid"`, so a stray key is a 422 rather than a silent drop —
 *    which is why the bodies below are spelled out instead of spreading the
 *    caller's object.
 *  - Responses carry `{revision}` and nothing the caller could compute. The
 *    optimistic update already knows what it wrote; a full echo would be a
 *    second truth.
 *
 * These functions are typed by hand rather than off `schema.ts`: the material
 * routes are not in the generated schema yet, because they land in the same
 * wave as this file. Regenerating is a separate step.
 */

/** `{"error": ..., "detail": ...}` — the shape every backend handler returns. */
type ErrorBody = { error?: unknown; detail?: unknown };

export type WriteFailure = {
  /** The backend's own `error` slug, or `unreachable` when nothing answered. */
  kind: string;
  detail: string;
};

export type WriteResult =
  | { ok: true; revision: number }
  | { ok: false; failure: WriteFailure };

function stringField(body: unknown, key: keyof ErrorBody): string | null {
  if (typeof body !== "object" || body === null) return null;
  const value = (body as ErrorBody)[key];
  return typeof value === "string" && value !== "" ? value : null;
}

/** A request that came back, before anyone decides what the body had to hold. */
export type Answered =
  | { ok: true; payload: unknown }
  | { ok: false; failure: WriteFailure };

/**
 * One request, and the one place a failure gets its name.
 *
 * `send` and `sendDeletion` below both narrow this rather than each running
 * their own fetch: the rules about what counts as a failure — 502-504 is
 * really "nothing is listening", the backend's own `error` slug otherwise —
 * are the sort that get fixed in one copy and not the other.
 *
 * Exported for `settings.ts`, which needs those same rules but **not** `send`:
 * the four `/settings/*` routes answer `{saved: true}` / `{models: [...]}` and
 * carry no `revision`, because settings are not work content (task design 8.3).
 * Going through `send` would fail every one of them on a missing revision — and
 * a settings client that re-read `/work` to "refresh" would be telling the app
 * the work changed when it did not.
 */
export async function request(
  path: string,
  method: string,
  body?: unknown,
): Promise<Answered> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (cause) {
    // No response at all: the local service is not running. Same ordinary
    // case the read path names, and it deserves the same words.
    return {
      ok: false,
      failure: {
        kind: "unreachable",
        detail: cause instanceof Error ? cause.message : String(cause),
      },
    };
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    // 502/503/504 is nothing answering upstream — in development that is the
    // dev proxy reporting a refused connection. The read path calls that
    // `unreachable` and so does this one: the author needs to be told the
    // service is not running, not handed an ECONNREFUSED.
    const unreachable = response.status >= 502 && response.status <= 504;
    return {
      ok: false,
      failure: {
        kind: unreachable
          ? "unreachable"
          : (stringField(payload, "error") ?? `http_${response.status}`),
        detail: stringField(payload, "detail") ?? response.statusText,
      },
    };
  }
  return { ok: true, payload };
}

function revisionOf(payload: unknown): number | null {
  return typeof payload === "object" &&
    payload !== null &&
    typeof (payload as { revision?: unknown }).revision === "number"
    ? (payload as { revision: number }).revision
    : null;
}

async function send(
  path: string,
  method: string,
  body?: unknown,
): Promise<WriteResult> {
  const answered = await request(path, method, body);
  if (!answered.ok) return answered;

  const revision = revisionOf(answered.payload);
  if (revision === null) {
    // A 200 without a revision means the write and this client disagree about
    // the contract. Treating it as success would leave the author believing
    // something landed that may not have.
    return {
      ok: false,
      failure: {
        kind: "invalid_response",
        detail: "写入响应里没有 revision。",
      },
    };
  }
  return { ok: true, revision };
}

/** Everything `PATCH /materials/{id}` is allowed to change. */
export type MaterialPatch = Partial<Pick<Material, "title" | "useWhen" | "body">>;

export function createMaterial(material: Material): Promise<WriteResult> {
  return send("/materials", "POST", {
    id: material.id,
    position: material.position,
    title: material.title,
    useWhen: material.useWhen,
    body: material.body,
  });
}

export function patchMaterial(
  id: string,
  patch: MaterialPatch,
): Promise<WriteResult> {
  return send(`/materials/${encodeURIComponent(id)}`, "PATCH", patch);
}

export function deleteMaterial(id: string): Promise<WriteResult> {
  return send(`/materials/${encodeURIComponent(id)}`, "DELETE");
}

// ---------------------------------------------------------------------------
// 设定卡与关系卡
// ---------------------------------------------------------------------------

/**
 * The card half of the boundary — transport only.
 *
 * **These are wrappers, not a write mechanism.** Optimistic update, rollback,
 * the in-flight epoch guard and the confirm-only-on-success rule all belong to
 * one implementation shared by every slice (task design 1.7), and that
 * implementation is specified in `wire-the-writes`'s
 * `research/write-path-contract.md`. Nothing below decides any of it: each
 * function sends one request and reports what came back.
 *
 * Bodies are typed off `schema.ts`'s `operations[...]` rather than spelled out
 * again here. The material routes above predate the generated schema and are
 * hand-typed for that reason; the card routes are in it, so a hand-written
 * body would be a second description of a wire that already has one — and the
 * models are `extra="forbid"`, so the two parting company is a 422 at runtime
 * rather than a red typecheck.
 *
 * `GET /concepts/{id}/delete-impact` is deliberately absent: it feeds the
 * 「连带失效 N 条关系」 confirm, which lives on a surface this line must not
 * touch (spec §7). Same rule the materials note above states — an endpoint
 * nobody calls is an endpoint nobody tests.
 */

/** Which of the two card tables a route is addressing. */
export type CardKindPath = "concept" | "relation";

type Body<O extends keyof operations> = operations[O] extends {
  requestBody: { content: { "application/json": infer B } };
}
  ? B
  : never;

export type ConceptCreateBody = Body<"post_concept_concepts_post">;
export type ConceptPatchBody = Body<"patch_concept_concepts__concept_id__patch">;
export type RelationCreateBody = Body<"post_relation_relations_post">;
export type RelationPatchBody = Body<"patch_relation_relations__relation_id__patch">;
export type CardTextBody = Body<"put_card_text_cards__kind___card_id__text_put">;
export type CardExistenceBody =
  Body<"patch_card_existence_cards__kind___card_id__existence_patch">;

/**
 * Deleting a card is the one write whose response says more than `revision`.
 *
 * A concept takes its relations with it, in one server-side transaction. The
 * caller clears the same set optimistically, so `deleted` is what the two
 * accounts get reconciled against — not a list to apply. Applying it would
 * make the optimistic clear pointless; comparing it is what catches the two
 * having disagreed.
 */
export type DeletionResult =
  | { ok: true; revision: number; deleted: string[] }
  | { ok: false; failure: WriteFailure };

async function sendDeletion(path: string): Promise<DeletionResult> {
  const answered = await request(path, "DELETE");
  if (!answered.ok) return answered;

  const revision = revisionOf(answered.payload);
  const deleted = (answered.payload as { deleted?: unknown } | null)?.deleted;
  if (
    revision === null ||
    !Array.isArray(deleted) ||
    !deleted.every((id): id is string => typeof id === "string")
  ) {
    // Same reasoning as the missing-revision case above: without the list
    // there is nothing to reconcile against, and reporting success would
    // assert an agreement that was never checked.
    return {
      ok: false,
      failure: {
        kind: "invalid_response",
        detail: "删除响应里没有 revision 与 deleted。",
      },
    };
  }
  return { ok: true, revision, deleted };
}

const id = encodeURIComponent;

export function createConcept(body: ConceptCreateBody): Promise<WriteResult> {
  return send("/concepts", "POST", body);
}

export function patchConcept(
  conceptId: string,
  body: ConceptPatchBody,
): Promise<WriteResult> {
  return send(`/concepts/${id(conceptId)}`, "PATCH", body);
}

export function deleteConcept(conceptId: string): Promise<DeletionResult> {
  return sendDeletion(`/concepts/${id(conceptId)}`);
}

export function createRelation(body: RelationCreateBody): Promise<WriteResult> {
  return send("/relations", "POST", body);
}

export function patchRelation(
  relationId: string,
  body: RelationPatchBody,
): Promise<WriteResult> {
  return send(`/relations/${id(relationId)}`, "PATCH", body);
}

export function deleteRelation(relationId: string): Promise<DeletionResult> {
  return sendDeletion(`/relations/${id(relationId)}`);
}

/**
 * 初始 when `timePointId` is null, that moment's own version otherwise — the
 * same null-means-初始 spelling the model uses, carried through unchanged so
 * the two ends do not need a translation table.
 */
export function putCardText(
  kind: CardKindPath,
  cardId: string,
  body: CardTextBody,
): Promise<WriteResult> {
  return send(`/cards/${kind}/${id(cardId)}/text`, "PUT", body);
}

export function deleteCardSnapshot(
  kind: CardKindPath,
  cardId: string,
  timePointId: string,
): Promise<WriteResult> {
  return send(
    `/cards/${kind}/${id(cardId)}/snapshots/${id(timePointId)}`,
    "DELETE",
  );
}

/**
 * Both ends are optional *and* nullable on the wire, and the two are not the
 * same thing: an absent key leaves that end alone, an explicit `null` clears
 * it. `JSON.stringify` drops `undefined`, so a patch naming one end travels as
 * one key — which is what `extra="forbid"` on the far side requires.
 */
export function patchCardExistence(
  kind: CardKindPath,
  cardId: string,
  body: CardExistenceBody,
): Promise<WriteResult> {
  return send(`/cards/${kind}/${id(cardId)}/existence`, "PATCH", body);
}

// ---------------------------------------------------------------------------
// 历史版本
// ---------------------------------------------------------------------------

/**
 * 历史版本的四条路由，以及它们的响应体唯一被检查的地方。
 *
 * **这几条不走 `send()`**：`send()` 存在的意义是逼每一次写入都回 `{revision}`，
 * 而这里四条有三条回的根本不是那个（一张列表、一份预检、一份还原报告）。让
 * 它们复用 `send()` 就得把那条规则放松，那条规则也就不值钱了。
 *
 * `GET /history/{id}/restore-impact` 是个只读端点，出现在这个文件里看起来与上面
 * 两段注释的规矩相反（「没人调的端点就是没人测的端点」）。**它有人调**：还原确认框
 * 的作品名必须从快照文件里读，不能用列表行上的 `packageTitle` —— 那个值是存快照
 * 当时记下的，包被串过之后它是旧值、会骗人（`research/w4-handoff-to-fe.md` 第 1
 * 条）。列表行自己的 `packageTitle` 因此一处都不显示。
 *
 * 读端点放在 `writes.ts` 而不是 `client.ts`，是因为这一格只被授权动这一个 API
 * 文件；四条同源的路由分居两处会更糟。
 */

export type HistoryVersion = components["schemas"]["HistoryVersion"];
export type HistorySource = HistoryVersion["source"];
export type HistoryRestoreImpact = components["schemas"]["HistoryRestoreImpact"];
export type HistoryRestoreResponse = components["schemas"]["HistoryRestoreResponse"];
export type HistoryCreateBody = components["schemas"]["HistoryCreate"];

/**
 * 一次读回来的东西，成败两态。
 *
 * 和 `WriteResult` 分开，因为 `WriteResult` 的成功态只有 `revision` —— 那是
 * 「写入落了」这件事的证据，不是一个可以往里塞任意载荷的容器。
 */
export type Fetched<T> = { ok: true; value: T } | { ok: false; failure: WriteFailure };

const HISTORY_SOURCES: readonly HistorySource[] = [
  "manual",
  "before-apply",
  "before-import",
  "before-restore",
  "session",
];

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function isHistoryVersion(value: unknown): value is HistoryVersion {
  return (
    typeof field(value, "id") === "string" &&
    typeof field(value, "createdAt") === "string" &&
    typeof field(value, "label") === "string" &&
    typeof field(value, "packageTitle") === "string" &&
    HISTORY_SOURCES.includes(field(value, "source") as HistorySource)
  );
}

function isRestoreImpact(value: unknown): value is HistoryRestoreImpact {
  return (
    typeof field(value, "packageTitle") === "string" &&
    typeof field(value, "createdAt") === "string" &&
    typeof field(value, "integrityOk") === "boolean"
  );
}

function isRestoreResponse(value: unknown): value is HistoryRestoreResponse {
  return (
    typeof field(value, "revision") === "number" &&
    typeof field(value, "beforeRestoreId") === "string" &&
    typeof field(value, "packageTitle") === "string"
  );
}

/**
 * 一个 200 但形状不对，和上面 `send()` 里缺 `revision` 是同一件事：这一端和线上
 * 那一端对契约的理解分了叉。**当成成功往下传，界面就会拿一份自己没看懂的东西去
 * 渲染**，而作者会以为他看见的是真的。
 */
function checked<T>(
  answered: Answered,
  guard: (value: unknown) => value is T,
  what: string,
): Fetched<T> {
  if (!answered.ok) return answered;
  const payload: unknown = answered.payload;
  if (!guard(payload)) {
    return {
      ok: false,
      failure: { kind: "invalid_response", detail: `${what}的响应形状不对。` },
    };
  }
  return { ok: true, value: payload };
}

/** 列表。`history/` 读不出来时后端整个历史面 500，这里如实报上去。 */
export async function listHistoryVersions(): Promise<Fetched<HistoryVersion[]>> {
  const answered = await request("/history", "GET");
  return checked(
    answered,
    (value): value is HistoryVersion[] =>
      Array.isArray(value) && value.every(isHistoryVersion),
    "历史版本列表",
  );
}

/** 存一份。`label` 是作者起的名字，后端拒收空名。 */
export async function createHistoryVersion(
  label: string,
): Promise<Fetched<HistoryVersion>> {
  const body: HistoryCreateBody = { label, source: "manual" };
  const answered = await request("/history", "POST", body);
  return checked(answered, isHistoryVersion, "存一份历史版本");
}

/**
 * 还原前的预检 —— 确认框里那本书的名字与时间**只能**来自这里。
 *
 * `integrityOk === false` 时后端仍会在替换之前拦住（422，`work.sqlite3` 一个字节
 * 不动），所以前端这道闸失效不会丢数据；它防的是让作者点一个必然失败的按钮。
 */
export async function fetchRestoreImpact(
  versionId: string,
): Promise<Fetched<HistoryRestoreImpact>> {
  const answered = await request(`/history/${id(versionId)}/restore-impact`, "GET");
  return checked(answered, isRestoreImpact, "还原预检");
}

/**
 * 还原。成功回的 `revision` 是**快照自己的计数**：还原会让它倒退，之后的写入还会
 * 重号。**不要拿它比大小判「我过期了」**，会判反。成功返回本身才是信号——收到之后
 * 重新 `GET /work`，并把 `writeQueue` 的已确认状态整体换掉。
 */
export async function restoreHistoryVersion(
  versionId: string,
): Promise<Fetched<HistoryRestoreResponse>> {
  const answered = await request(`/history/${id(versionId)}/restore`, "POST");
  return checked(answered, isRestoreResponse, "还原");
}
