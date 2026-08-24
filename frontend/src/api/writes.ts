import type { Material } from "../types";
import { API_BASE } from "./client";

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

async function send(
  path: string,
  method: string,
  body?: unknown,
): Promise<WriteResult> {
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

  const revision =
    typeof payload === "object" &&
    payload !== null &&
    typeof (payload as { revision?: unknown }).revision === "number"
      ? (payload as { revision: number }).revision
      : null;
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
