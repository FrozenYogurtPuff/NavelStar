import type { Work } from "../types";
import type { WorkDto } from "./contract";

/**
 * The one read the app performs at startup. The writes live next door in
 * `writes.ts`; only 资料 has any yet (parent design 3.4 stage 1), so every
 * other mutation is still pure in-memory state.
 */

/** Shared with `writes.ts`: one place decides where the service is. */
export const API_BASE = import.meta.env.VITE_API_BASE ?? "/api";

/** Every failure the shell has to be able to say something useful about. */
export type WorkLoadFailure =
  | { kind: "unreachable"; detail: string }
  | { kind: "package_not_found"; detail: string }
  | { kind: "unsupported_schema"; detail: string }
  | { kind: "invalid_package"; detail: string }
  | { kind: "unexpected"; status: number; detail: string };

export type WorkLoadResult =
  | { ok: true; work: Work }
  | { ok: false; failure: WorkLoadFailure };

/** `{"error": ..., "detail": ...}` — the shape every backend handler returns. */
type ErrorBody = { error?: unknown; detail?: unknown };

function detailOf(body: unknown, fallback: string): string {
  if (typeof body === "object" && body !== null) {
    const detail = (body as ErrorBody).detail;
    if (typeof detail === "string" && detail !== "") return detail;
  }
  return fallback;
}

/**
 * A shallow guard, not a validator. The backend's contract tests own the
 * shape; this only exists so a mismatch surfaces here, named, instead of as a
 * crash somewhere inside `model.ts` three renders later.
 */
function looksLikeWork(value: unknown): value is Work {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.title !== "string") return false;
  if (typeof candidate.packageName !== "string") return false;
  if (typeof candidate.revision !== "number") return false;
  const collections = [
    "volumes",
    "chapters",
    "timeNodes",
    "lines",
    "nodes",
    "concepts",
    "relations",
    "materials",
    "revisions",
    "context",
    "candidates",
    "analysis",
    "thread",
  ] as const;
  return collections.every((key) => Array.isArray(candidate[key]));
}

export async function fetchWork(signal?: AbortSignal): Promise<WorkLoadResult> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/work`, { signal });
  } catch (cause) {
    // No response at all: the service is not running, or the dev proxy has
    // nothing to talk to. This is the common case and deserves its own words.
    return {
      ok: false,
      failure: {
        kind: "unreachable",
        detail: cause instanceof Error ? cause.message : String(cause),
      },
    };
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    switch (response.status) {
      case 404:
        return {
          ok: false,
          failure: {
            kind: "package_not_found",
            detail: detailOf(body, "服务启动时指定的包路径不存在。"),
          },
        };
      case 409:
        return {
          ok: false,
          failure: {
            kind: "unsupported_schema",
            detail: detailOf(body, "这个包的 schema 版本比本程序新。"),
          },
        };
      case 502:
      case 503:
      case 504:
        // Nothing answered upstream. In development that is the dev proxy
        // reporting a refused connection; in production, a reverse proxy
        // saying the same thing.
        return {
          ok: false,
          failure: {
            kind: "unreachable",
            detail: detailOf(body, response.statusText),
          },
        };
      case 422:
        return {
          ok: false,
          failure: {
            kind: "invalid_package",
            detail: detailOf(body, "这个包读不出来。"),
          },
        };
      default:
        return {
          ok: false,
          failure: {
            kind: "unexpected",
            status: response.status,
            detail: detailOf(body, response.statusText),
          },
        };
    }
  }

  // Typed as the generated DTO so the boundary — and only the boundary — is
  // where the transport shape is named.
  const payload: WorkDto | null = await response
    .json()
    .then((value: WorkDto) => value)
    .catch(() => null);
  if (!looksLikeWork(payload)) {
    return {
      ok: false,
      failure: {
        kind: "invalid_package",
        detail: "GET /work 的响应缺少 Work 需要的字段。",
      },
    };
  }
  return { ok: true, work: payload };
}
