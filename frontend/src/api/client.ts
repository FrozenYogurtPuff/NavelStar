import type { CardCategory, WorkWithCategories } from "../cardCategoryTypes";
import type { Work } from "../types";
import type { WorkDto } from "./contract";

/**
 * The one read the app performs at startup. The writes live next door in
 * `writes.ts`; only 资料 has any yet (parent design 3.4 stage 1), so every
 * other mutation is still pure in-memory state.
 */

/** Shared with `writes.ts`: one place decides where the service is. */
export const API_BASE = import.meta.env.VITE_API_BASE ?? "/api";

// ---------------------------------------------------------------------------
// 代次：这一份 work 是第几代包
// ---------------------------------------------------------------------------

/**
 * 后端在**每一个**响应上挂的那个头。**只有这一份**：读它的是这里，挂它的是
 * `writes.ts` 的 `attempt()`。
 */
export const PACKAGE_GENERATION_HEADER = "X-NavelStar-Package-Generation";

/**
 * 手上这一份 `work` 是**第几代包**。没有就是 `null`。
 *
 * ## 它守的是哪个洞（`09-02-package-management/design.md` 8.6）
 *
 * 「现在开着哪一部」是**后端进程**上的一个状态，不是这一个标签页上的。作者在另一
 * 个窗口、另一台设备上切过包之后，这个标签页手里的正文、卡片、计划全都属于**上一
 * 部作品**，而它自己不知道——下一笔写入会照着旧世界的 id 落到**新包**里去。
 *
 * 代次是那件事的编号：后端每切一次包就加一，每一笔写入把手上这个数带上去，对不上
 * 就 409 拦掉。**它只是一个整数，不含包名**——包名进不了这个头，也进不了 URL
 * （design 8.4：包身份只走那一条专门的切包请求的 body）。
 *
 * ## 缺席不是 0
 *
 * 头缺席时这里存的是 `null`，不是 `0`。后端那边「缺席 ⇒ 放行」，所以一个存成 0 的
 * 代次会被当成**一个真的代次**送上去，而 0 恰好是个合法的代次——第一代。于是每一
 * 笔写入都会撞上一次 409，而作者看到的是一句「别的地方切过包了」，可是谁都没切过。
 */
let generation: number | null = null;

/** 手上那个代次。`writes.ts` 每发一笔请求读一次。 */
export function packageGeneration(): number | null {
  return generation;
}

/**
 * 换掉手上那个数。
 *
 * **只有两处写它**：这个文件里 `GET /work` 回来的时候（下面的 `noteGeneration`），
 * 和 `writes.ts` 里 `POST /packages/select` 成功的时候。
 *
 * **别顺手扩成「每个响应回来都更新一次」。** 那样做等于把守卫拆掉：别的地方切包
 * 之后，这一笔写入撞 409，而那次 409 的响应头上带的是**新的**代次；照它更新一次，
 * 下一笔写入就名正言顺地落进另一部作品里了——正是这一格要拦的那件事。
 */
export function rememberPackageGeneration(next: number | null): void {
  generation = next;
}

/** 严格一点：`"3x"` 不算 3。取不出整数就当这次回话没带代次。 */
function integerOf(raw: string): number | null {
  const trimmed = raw.trim();
  return /^-?\d+$/.test(trimmed) ? Number(trimmed) : null;
}

/**
 * 这次回话说包是第几代。**以这次回话为准**：头缺席就把手上那个数清掉。
 *
 * 清掉而不是留着，理由和「缺席不是 0」是同一条的另一半：留着一个上一次听来的数，
 * 而这次的后端根本不发这个头（旧版本、被代理剥掉），那笔写入带上去的就是一个谁都
 * 没保证过的数。带不上去只是回到没有守卫的状态，带错了是拦住一笔本该落库的写入。
 */
function noteGeneration(response: Response): void {
  const raw = response.headers.get(PACKAGE_GENERATION_HEADER);
  generation = raw === null ? null : integerOf(raw);
}

/** Every failure the shell has to be able to say something useful about. */
export type WorkLoadFailure =
  | { kind: "unreachable"; detail: string }
  | { kind: "package_not_found"; detail: string }
  | { kind: "unsupported_schema"; detail: string }
  | { kind: "invalid_package"; detail: string }
  | { kind: "unexpected"; status: number; detail: string }
  /**
   * 后端一部作品都没开着（133-BE：没给包路径、作品文件夹里也没有上次选的那一部）。**不是故障**：
   * `LoadedSessionProvider` 把它交给作品选择主页（`packages/WorkHome.tsx`），不交给报错页。
   */
  | { kind: "no_package_selected" };

export type WorkLoadResult =
  | { ok: true; work: WorkWithCategories }
  | { ok: false; failure: WorkLoadFailure };

/** `{"error": ..., "detail": ...}` — the shape every backend handler returns. */
type ErrorBody = { error?: unknown; detail?: unknown };

/** 响应体里那个机器读的 `error` 码。没有就是 `null`。 */
function errorCodeOf(body: unknown): string | null {
  if (typeof body === "object" && body !== null) {
    const error = (body as ErrorBody).error;
    if (typeof error === "string") return error;
  }
  return null;
}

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
    "notes",
    "noteFolders",
    "revisions",
    "context",
    "candidates",
    "analysis",
    "thread",
  ] as const;
  return collections.every((key) => Array.isArray(candidate[key]));
}

/**
 * 设定卡分类那一单（作者 10-06，`spec-card-categories.md`）的新格子，读进来时补齐：后端那一侧（be 同一时间在做）合进来之前，`GET /work`
 * 还没有 `cardCategories`、关系还没有 `value`，概念卡上还挂着 ~~`addressForms`（称谓，作者 10-06 删了）~~。这里补成新形状：清单缺了就是
 * 空的、称谓那一格丢掉；**关系缺 `value` 时照迁移的规矩换算**（spec「数据」：旧 `relation.type` 搬进 `value`，`type` 置空）——老后端的
 * `type` 就是线上那个字（「怀疑」），不换的话屏幕上那条线没了字、卡上反倒挂一颗写着「怀疑」的分类标签。后端合进来之后这几格本来就在
 * （迁移已经换过了），这一层照旧原样交出去。
 */
function withCardCategoryShape(work: Work): WorkWithCategories {
  const raw = work as Work & { cardCategories?: unknown };
  const concepts = work.concepts.map((card) => {
    const { addressForms: _dropped, ...rest } = card as typeof card & { addressForms?: unknown };
    return rest;
  });
  const relations = work.relations.map((card) =>
    typeof card.value === "string" ? card : { ...card, type: "", value: typeof card.type === "string" ? card.type : "" },
  );
  return {
    ...work,
    cardCategories: Array.isArray(raw.cardCategories) ? (raw.cardCategories as CardCategory[]) : legacyCategories(concepts, relations),
    concepts,
    relations,
  };
}

/**
 * 后端还没有分类清单时（be 合进来之前）照迁移的规矩现补一份：卡上已有的分类名全部进清单（spec「数据」最后一条），模板空、按卡出现的
 * 先后排。id 是现拼的（`legacy:概念:人物`），后端合进来之后清单由后端给、这一支走不到。
 */
function legacyCategories(
  concepts: readonly { type: string }[],
  relations: readonly { type: string }[],
): CardCategory[] {
  const out: CardCategory[] = [];
  const add = (kind: CardCategory["kind"], cards: readonly { type: string }[]) => {
    let position = 0;
    for (const card of cards) {
      if (card.type === "" || out.some((one) => one.kind === kind && one.name === card.type)) continue;
      out.push({ id: `legacy:${kind}:${card.type}`, kind, name: card.type, template: "", position: position++ });
    }
  };
  add("concept", concepts);
  add("relation", relations);
  return out;
}

/**
 * 只看一眼分类清单（`GET /work` 的 `cardCategories`）：设定卡分类那一单里，建卡、换分类、删卡、分类那几样写入落定之后，会话那一层
 * 整份读回来（清单由后端在同一个事务里自动加 / 删，前端不自己维护）。**不记代次**（`noteGeneration`）——那是 `fetchWork` 的事：
 * 这里只取一格，不认一个新包。读不到、形状不对交 `null`（调用方什么都不动）；后端还没有这一格（be 合进来之前）交空的一份。
 */
export async function fetchCardCategories(): Promise<CardCategory[] | null> {
  try {
    const response = await fetch(`${API_BASE}/work`);
    if (!response.ok) return null;
    const body = (await response.json()) as { cardCategories?: unknown } | null;
    if (body === null || typeof body !== "object") return null;
    // 后端还没有这一格：同 `withCardCategoryShape`，照卡上的分类名现补。
    if (body.cardCategories === undefined) return looksLikeWork(body) ? withCardCategoryShape(body).cardCategories : [];
    return Array.isArray(body.cardCategories) ? (body.cardCategories as CardCategory[]) : null;
  } catch {
    return null;
  }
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
        // 这条路由上的 409 有两种：一部作品都没开着（133-BE 的 `no_package_selected`），和包比
        // 程序新（`unsupported_schema`）。**按 `error` 码分，不按状态码**——同一个 409，一种是
        // 去挑一部，一种是去升级程序。
        if (errorCodeOf(body) === "no_package_selected") {
          return { ok: false, failure: { kind: "no_package_selected" } };
        }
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
  // 记代次的位置**卡在这里，不在上面**：代次说的是「手上这份 work 属于第几代包」，
  // 所以它只跟着一份**真的读回来了的** work 走。上面每一条失败分支都不换代次——
  // 那几条走完，屏幕上留着的还是上一份 work（`reloadWork()` 的规矩是「读不回来就
  // 什么都不动」），此刻把新代次记下来，等于让旧世界的下一笔写入拿着新包的通行证。
  noteGeneration(response);
  return { ok: true, work: withCardCategoryShape(payload) };
}
