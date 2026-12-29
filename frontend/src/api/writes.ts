import type {
  Beat,
  Chapter,
  Material,
  Note,
  NoteFolder,
  PlanNode,
  StoryLine,
  TextRef,
  TimeNode,
  Volume,
  RuleScope,
  WritingRule,
} from "../types";
import { isBeatStructure, isChapterPairStructure, isChapterStructure } from "../manuscriptStructure";
import {
  API_BASE,
  PACKAGE_GENERATION_HEADER,
  packageGeneration,
  rememberPackageGeneration,
} from "./client";
import type { components, operations } from "./schema";
import { WRITE_HEADERS } from "./writeHeader";

/**
 * The writing half of the boundary: one function per route the interface
 * actually calls, and nothing else.
 *
 * **These are wrappers, not a write mechanism.** Optimistic update, rollback,
 * the in-flight epoch guard and the confirm-only-on-success rule all belong to
 * one implementation shared by every slice (task design 1.7), specified in
 * `wire-the-writes`'s `research/write-path-contract.md`. Nothing below decides
 * any of it: each function sends one request and reports what came back.
 *
 * Two rules from the write contract
 * (`08-23-backend-backfill/research/write-api-contract.md`) are load-bearing
 * here and easy to lose:
 *
 *  - Requests carry **only the fields that endpoint writes**. The models are
 *    `extra="forbid"`, so a stray key is a 422 rather than a silent drop. That
 *    is why every body below is typed by `Body<O>` off the generated schema
 *    rather than spread from the caller's domain object — and in particular why
 *    a create body never carries that object's nested collections
 *    (`POST /plan-nodes` takes no `textRefs`; each 对应正文 is its own row).
 *  - Responses carry `{revision}` and nothing the caller could compute. The
 *    optimistic update already knows what it wrote; a full echo would be a
 *    second truth. Deletes add `deleted`, and the timeline's delete adds
 *    `cleared`, because how far a cascade reached is the one thing the caller
 *    cannot work out for itself.
 *
 * The type aliases alone would not keep the two ends honest — a renamed field
 * just renames the alias, and a wrapper that forwards its argument keeps
 * compiling. What makes a backend change go red on the day it happens is the
 * set of assertions in `contract.ts`; they are the check, these are the
 * transport.
 *
 * ## Routes the server has that are deliberately absent here
 *
 * Task design 5.3, copied in full. **This is a ledger, not an oversight.**
 * Whoever adds one of these surfaces wires its write in the same PR.
 *
 * | Route | Why it is not wired |
 * | --- | --- |
 * | `GET /time-nodes/{id}/delete-impact` | The four things it counts — plan nodes, 对应正文, chapters pinned to the moment, card snapshots — are all reachable in the client now that `cards-into-the-package` has landed, and `timePointUsage` already computes the same numbers. It computes them *synchronously*, which is what `window.confirm` needs and an awaited round trip cannot give; a bulk 「全部删除」 would also turn into N round trips. The server's own count is not left unchecked — it comes back as `cleared` on the DELETE and is reconciled against there, one step later than the confirm |
 * | `GET /concepts/{id}/delete-impact` | Same shape of reason: it feeds the 「连带失效 N 条关系」 confirm, on a surface this line must not touch (spec §7) |
 *
 * ~~`PATCH /story-lines`, `PUT /story-lines/order` — no surface renames, recolours or reorders a line~~: they left
 * the table with 提议卡 fe-newkinds, together with the three volume routes that arrived in the same backend step
 * (`PATCH /volumes/{id}`, `PUT /volumes/order`, `DELETE /volumes/{id}`). Adopting and undoing a 「故事线修改 / 移动」
 * or a 「卷修改 / 移动 / 删除」 is their only caller (`updateStoryLine` / `reorderStoryLines` / `updateVolume` /
 * `reorderVolumes` / `deleteVolume`) — the ledger's own rule, applied a third time. ~~only caller~~ for
 * `DELETE /volumes/{id}` since 2026-09-30: the sidebar's × on a volume row sends it too, with `?merge=1` (its chapters
 * go to a neighbour instead of the delete being refused); the adopt / undo path still sends it bare and still only
 * ever deletes an empty volume.
 *
 * The third `delete-impact` route, `GET /chapters/{id}/delete-impact`, is
 * **not** in that table and is the time-node row read backwards: three of its
 * four numbers are in this end's hands, but 协作脉络 is not — threads live in
 * the collab store rather than in `work`, and the one surface that lists them
 * (`CollabHistory.tsx`) only ever gets them through an async
 * `loadThreadList()` — so 删章 has to await the server's count before it can
 * put a number in front of the author, and `fetchChapterDeleteImpact` is
 * wired in the same commit as `deleteChapter`.
 *
 * Two more that belong in the same ledger, found by the same grep:
 *
 * | Route | Why it is not wired |
 * | --- | --- |
 * | `GET /change-items/{id}` | 两条 PATCH 都回整条 `ChangeItemView`，采纳和编辑之后不必再单查一次。变更清单波 3 接了另外 4 条，独独留下这一条 —— 同一条规矩：没有调用点的客户端函数是没人测的函数 |
 * | `PUT /plan-nodes/{id}/text-refs/order` | Removing one 对应正文 leaves the others' `position` alone (`session.tsx` `removeTextRef` filters, it does not renumber), and nothing drags them. There is no order to send |
 *
 * `PUT /chapters/{id}/beats/order` left the first table in 提议卡 S5: adopting
 * (and undoing) a 「挪节拍」 sends the chapter's whole new order (`reorderBeats`).
 * It had shared its row with `DELETE /beats/{id}` until 提议卡 S4 wired
 * `deleteBeat`; with both gone the row went too — the ledger's own rule again.
 * `PUT /chapters/{id}/location` never made either table although no surface
 * called it either — a gap in the ledger, not a decision. The same step wired
 * it (`relocateChapter`, for 「挪章」).
 *
 * `POST /chapters/{id}/split`, `POST /beats/{id}/split` and
 * `POST /change-items/{id}/restore-structure` arrived with 提议卡 S7 and were
 * wired in that same step (`splitChapter` / `splitBeat` / `restoreStructureChange`):
 * adopting a 「拆章」「拆节拍」 is their only caller, undoing one is the only caller
 * of the third (undoing a merge calls it too since 提议卡 S8).
 * `POST /chapters/merge` and `POST /beats/merge` were wired in 提议卡 S8
 * (`mergeChapters` / `mergeBeats`): adopting a 「合并章」「合并节拍」 is their only
 * caller. With them the gap S7 wrote down here is closed — every structure route
 * the backend has now has a surface.
 *
 * `PUT /chapters/{id}/beat-ranges` — one whole group of beat ranges in one
 * request — was on that list while the endpoint was being built. It is wired
 * now (`putBeatRanges`), and it is the only route `session.tsx` sends a range
 * through: the beat `PATCH` it uses carries a title, a colour or a tail flag.
 * The `PATCH` still accepts `range` — one beat's range is a legitimate request
 * and the transport does not get to decide otherwise — but a caller reaching
 * for it to move a boundary is reaching for the bug described above.
 */

/** `{"error": ..., "detail": ...}` — the shape every backend handler returns. */
type ErrorBody = { error?: unknown; detail?: unknown };

export type WriteFailure = {
  /** The backend's own `error` slug, or `unreachable` when nothing answered. */
  kind: string;
  detail: string;
  /**
   * 409 `base_changed`（BASECHECK，合同 `contracts/base-check.json`）带的那两格：过时的是哪几格（`fields`），那几格库里现在是什么（`current`，形状同请求体
   * 里那一格）。别的失败没有。
   */
  fields?: string[];
  current?: Record<string, unknown>;
};

export type WriteResult =
  | { ok: true; revision: number }
  | { ok: false; failure: WriteFailure };

/**
 * The request body one operation accepts, read straight out of the generated
 * schema. Every slice takes its bodies from here; a hand-written one would be
 * a second description of a wire that already has one, and the two parting
 * company is a 422 at runtime rather than a red typecheck.
 */
type Body<O extends keyof operations> = operations[O] extends {
  requestBody: { content: { "application/json": infer B } };
}
  ? B
  : never;

/**
 * A patch body: the **keys** are the endpoint's, the **value types** the
 * domain's. Both halves are doing work.
 *
 * The keys have to come from `schema.ts`, or a renamed backend field would go
 * unnoticed — a key the domain model does not have resolves to `never`, so
 * nothing at all can be passed for it, which is the shape a rename arrives in.
 *
 * The values cannot come from there. Every patch field on the far side is
 * declared `X | None = None`, so the generated type says *everything* is
 * nullable, while the handlers dump with `exclude_unset=True` — an explicit
 * `null` is written through, not treated as "leave it alone". The two are not
 * the same and the wire type cannot tell them apart; the domain model can. A
 * beat's `range` and a node's `timePointId` really are clearable; a beat's
 * title is not. So `null` survives here only where the domain keeps it, and
 * `patchBeat(id, {title: null})` — which would otherwise typecheck and then
 * store a null title — does not compile.
 *
 * Note the mapping carries **no `?` of its own**: it is homomorphic, so each
 * key keeps whatever the generated body said about it. Writing `?` here would
 * make every field optional no matter what the wire requires — the client would
 * then be free to omit a field the server has started demanding, and the
 * mismatch would surface as a 422 at runtime instead of a red typecheck.
 * `contract.ts` asserts separately that a patch body has no required key at
 * all; that assertion is only meaningful because this one preserves them.
 */
type Patch<O extends keyof operations, Domain> = {
  [K in keyof Body<O>]: K extends "base"
    ? // 底稿（BASECHECK）只在传输层有、领域模型里没有这一格：照生成的那一份原样放过去。
      Body<O>[K]
    : K extends keyof Domain
      ? Exclude<Body<O>[K], null> | Extract<Domain[K], null>
      : never;
};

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
  /** `keepalive`：关页那一下补发的（`proposalEdits.ts` 的 `flushOnLeave`，EXP-BATCH2 单 4 · L4）——页面没了请求照样发完。 */
  options: { keepalive?: boolean } = {},
): Promise<Answered> {
  return answeredOf(
    await attempt(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(options.keepalive === true ? { keepalive: true } : {}),
    }),
  );
}

/**
 * 一次请求「有没有回话」，回话本身还没被读过。
 *
 * 拆出来是给 `GET /packages/export` 用的：它回的是 zip，不是 JSON，`answeredOf`
 * 那一步会把整个包当成一个读不出来的 body 扔掉。而「没有任何东西应答 =
 * `unreachable`」这条规矩两边都要，写两遍就是两份会各自漂的规矩。
 */
type Attempt = { ok: true; response: Response } | { ok: false; failure: WriteFailure };

/**
 * `init` 收窄成「headers 只能是一张普通的表」，不是原样的 `RequestInit`。
 *
 * 那个类型的 `headers` 还能是 `Headers` 或者 `[name, value][]`，三种形状展开的写法
 * 各不相同；下面 `withGeneration` 要往里加一个头，收窄之后那一行展开就是准的，而不
 * 是「大多数时候是准的」。这个文件里四个调用点传的本来就都是对象字面量或者
 * `undefined`，收窄不挡任何人的路——挡的是以后有人塞进来一个 `Headers`，那时候是
 * 一条红的 typecheck，不是一个静悄悄丢掉的代次头。
 */
type Init = Omit<RequestInit, "headers"> & { headers?: Record<string, string> };

/**
 * 给这一笔请求挂上代次头——**手里没有代次就不挂**。
 *
 * 「不挂」和「挂一个占位的值」在后端那边是两件完全不同的事：缺席 ⇒ 放行，带了一个
 * 对不上的数 ⇒ 409。所以这里绝不能把 `null` 写成 `String(null)` 或者 `0` 混过去，
 * 那会把每一笔写入都变成一次 409，而屏幕上说的是「别的地方切过包了」——可是谁都
 * 没切过。
 */
function withGeneration(init: Init): Init {
  const held = packageGeneration();
  if (held === null) return init;
  return {
    ...init,
    headers: { ...init.headers, [PACKAGE_GENERATION_HEADER]: String(held) },
  };
}

/**
 * **代次只在这一处挂上去。**
 *
 * `attempt` 是这个文件里唯一碰 `fetch` 的地方，四条路（`request`、导出包、导入包、
 * 导出正文）全从这里过，所以守卫不会漏掉哪一条——也不用每加一条路由就记得挂一次。
 *
 * 代价说明白：这里也走 GET，于是**读**也会带上这个头。后端那边 `/packages*` 三条
 * 路由是豁免的，别的路带上去只是多一次相等比较；而反过来「只给写入挂」要在这一层
 * 认 method，就等于在传输层判断哪一笔算写入——那种判断迟早和后端分家。
 *
 * **写请求要的那个头（`WRITE_HEADERS`，单子 WRITEHEADER）也只在这一处挂**，同一个理由：后端的写接口不带它就 403 `write_header`。读也带上，
 * 不认 method（同上）。调用的地方自己传的头不会把它盖掉（它展开在最后）。
 */
async function attempt(path: string, init: Init): Promise<Attempt> {
  try {
    const sent = withGeneration(init);
    return { ok: true, response: await fetch(`${API_BASE}${path}`, { ...sent, headers: { ...sent.headers, ...WRITE_HEADERS } }) };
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
}

/**
 * 一个非 2xx 叫什么名字。**失败取名只有这一处**——`answeredOf` 与
 * `exportPackage` 都从这里拿。
 */
/**
 * 别的地方把包切走了，这一笔没有写下去。
 *
 * 后端自己就回 `{"error": "package_switched", ...}`，所以正常那一路根本走不到下面
 * 那个兜底——`stringField(payload, "error")` 先接住了。兜底管的是**没有 slug 的那种
 * 409**：body 读不出来、被代理换过、旧版本后端。没有它，那种 409 会取名
 * `http_409`，而 `writeQueue` 的 `reasonOf` 认得这个形状，会照着它拼出「服务返回了
 * 409：…」——判据 7 明说屏幕上不许出现「409」。
 */
const PACKAGE_SWITCHED = "package_switched";
/** 后端拿不到库的写锁时回的 503 `{"error": "write_busy"}`（`backend/plan.py` 的 `WriteBusyError`）。只有它不当「连不上」（`failureOf`）。 */
const WRITE_BUSY = "write_busy";

/** 兜底那一路自己带的话。后端有 body 时用后端的，这句只在它没话说时顶上。 */
const PACKAGE_SWITCHED_DETAIL =
  "别的地方已经切换了作品，这一笔没有写下去，请刷新后再来。";

async function failureOf(response: Response): Promise<WriteFailure> {
  const payload: unknown = await response.json().catch(() => null);
  // 502/503/504 is nothing answering upstream — in development that is the
  // dev proxy reporting a refused connection. The read path calls that
  // `unreachable` and so does this one: the author needs to be told the
  // service is not running, not handed an ECONNREFUSED.
  //
  // **后端说「忙」的不算**（EXP-BATCH2 单 4 · L4）：503 `{"error": "write_busy"}` 是后端拿不到库的写锁，~~502–504 一律「连不上」~~——作者读到「连不上本机服务
  // （后端没起来？）」会去重启 / 刷新，叠上关页丢字就真丢了。只认这一个：vite 反代在后端不在时回的也是 503（`backend_unreachable`，`vite.config.ts`），那个照旧是连不上。
  // ~~回包里有 `error` 就照它认~~：那样反代那一句也成了别的，自动重试、「连不上」那句话都跟着丢了。
  const slug = stringField(payload, "error");
  const unreachable = slug !== WRITE_BUSY && response.status >= 502 && response.status <= 504;
  const switched = response.status === 409;
  const kind = unreachable
    ? "unreachable"
    : (slug ?? (switched ? PACKAGE_SWITCHED : `http_${response.status}`));
  const failure: WriteFailure = {
    kind,
    detail:
      stringField(payload, "detail") ??
      (kind === PACKAGE_SWITCHED ? PACKAGE_SWITCHED_DETAIL : response.statusText),
  };
  // BASECHECK：底稿对不上那一种带着那几格库里现在的值，页面拿它把那一格读回来（`writeQueue` 的 `holdConflict`）。
  if (kind === "base_changed" && typeof payload === "object" && payload !== null) {
    const { fields, current } = payload as { fields?: unknown; current?: unknown };
    if (Array.isArray(fields)) failure.fields = fields.filter((one): one is string => typeof one === "string");
    if (typeof current === "object" && current !== null && !Array.isArray(current)) failure.current = current as Record<string, unknown>;
  }
  return failure;
}

/** 回话读成 JSON。成功体读不出来时 `payload` 是 `null`，由各自的 guard 去说。 */
async function answeredOf(sent: Attempt): Promise<Answered> {
  if (!sent.ok) return sent;
  if (!sent.response.ok) return { ok: false, failure: await failureOf(sent.response) };
  const payload: unknown = await sent.response.json().catch(() => null);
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

/**
 * Deleting is the one write whose response says more than `revision`.
 *
 * A concept takes its relations with it, a plan node takes its subtree, a time
 * node takes both and empties references besides — each in one server-side
 * transaction. The caller clears the same set optimistically, so `deleted` is
 * what the two accounts get reconciled against, not a list to apply. Applying
 * it would make the optimistic clear pointless; comparing it is what catches
 * the two having disagreed.
 *
 * `Extra` is how the one cascading delete carries `cleared` without there
 * being a second result type and a second validator: the wording of
 * `invalid_response` is the part an author reads, and two copies of it drift.
 */
export type DeletionResult<Extra = unknown> =
  | ({
      ok: true;
      revision: number;
      deleted: string[];
      /**
       * 带 `?tombstone=1` 删的那几类（时刻、计划节点、关系、章、节拍、对应正文）才有这一格：后端把这一次删掉和清空的整批记成的墓碑
       * （D54）。**没要墓碑时这个键根本不在结果上**，从前的调用方拿到的结果一字不差；要了但回包里没有，是 `null`
       * ——删除照样落了地，只是这一条以后撤不回，不能因为少一格就把一次真删了的东西报成失败。
       */
      tombstoneId?: string | null;
    } & Extra)
  | { ok: false; failure: WriteFailure };

/** 三类可以记墓碑的删除收的那一个开关（撤回用，BU-F）。 */
export type TombstoneOption = { tombstone?: boolean };

const tombstoneQuery = (option: TombstoneOption): string => (option.tombstone === true ? "?tombstone=1" : "");

/**
 * 只回 revision 的那几种删除（卷并进相邻那一卷、解散时间段、卡的某一刻、资料、笔记、守则；单 31 第一步，合同 contracts/history-timeline.json 的
 * `tombstones`）：带了墓碑回包多一格 `tombstoneId`。没要墓碑就一个键都不多（同 `DeletionResult.tombstoneId`）。
 */
export type TombstonedWriteResult =
  | { ok: true; revision: number; tombstoneId?: string | null }
  | { ok: false; failure: WriteFailure };

async function sendTombstoned(path: string, method: string, option: TombstoneOption): Promise<TombstonedWriteResult> {
  const answered = await request(path, method);
  if (!answered.ok) return answered;
  const revision = revisionOf(answered.payload);
  if (revision === null) return { ok: false, failure: { kind: "invalid_response", detail: "删除响应里没有 revision。" } };
  if (option.tombstone !== true) return { ok: true, revision };
  const got = (answered.payload as { tombstoneId?: unknown } | null)?.tombstoneId;
  return { ok: true, revision, tombstoneId: typeof got === "string" ? got : null };
}

/** 地址上已经有别的参数（`?merge=1`）时接墓碑那一个。 */
const withTombstone = (path: string, option: TombstoneOption): string =>
  option.tombstone === true ? `${path}${path.includes("?") ? "&" : "?"}tombstone=1` : path;

/**
 * The reference groups a cascading delete emptied but did not delete: rows that
 * still exist with one field blanked. Only `DELETE /time-nodes/{id}` reaches
 * that far.
 */
export type ClearedRefs = components["schemas"]["Cleared"];

/**
 * 删一章清掉的那两组。**和上面那一组不是一回事**：时刻那一条清空的是别人身上的
 * 一个字段（行还在，指向没了），章这一条列的是**跟着一起消失的行**——`text_ref`
 * 被删掉，`beat` 靠 `ON DELETE CASCADE` 跟着走。同一个词 `cleared`，两本账，所以
 * 是两个类型，不是一个类型加几个可选字段。
 */
export type ChapterClearedRefs = components["schemas"]["ChapterCleared"];

/** A delete whose response also accounts for what it cleared. */
export type CascadeResult = DeletionResult<{ cleared: ClearedRefs }>;

/** 同上，账目是删章那两组。 */
export type ChapterCascadeResult = DeletionResult<{
  cleared: ChapterClearedRefs;
}>;

/**
 * Keyed off `ClearedRefs` rather than spelled out: a group the backend adds,
 * renames or drops fails here at the `satisfies`, or at the return below,
 * instead of arriving as a silently missing account.
 */
const CLEARED_GROUPS = [
  "planNodes",
  "textRefs",
  "chapters",
  "cards",
] as const satisfies readonly (keyof ClearedRefs)[];

const CHAPTER_CLEARED_GROUPS = [
  "textRefs",
  "beats",
] as const satisfies readonly (keyof ChapterClearedRefs)[];

function idList(value: unknown): string[] | null {
  return Array.isArray(value) &&
    value.every((entry): entry is string => typeof entry === "string")
    ? (value as string[])
    : null;
}

/**
 * 一本「哪几组、每组哪些 id」的账，逐组验型。两条级联删除分的组不同，验的方法一
 * 模一样——写两遍就是两份会各自漂的规矩。**少一组回 `null`，不是回空数组**：没送
 * 来和送来一个空的是两回事，前者是两端对不上，后者是「这一组真的没有」。
 */
function groupsOf<K extends string>(
  value: unknown,
  groups: readonly K[],
): Record<K, string[]> | null {
  if (typeof value !== "object" || value === null) return null;
  const source = value as Record<string, unknown>;
  const cleared = {} as Record<K, string[]>;
  for (const group of groups) {
    const ids = idList(source[group]);
    if (ids === null) return null;
    cleared[group] = ids;
  }
  return cleared;
}

// 这两个的返回类型写死成 `ClearedRefs` / `ChapterClearedRefs`，不写成 `groupsOf`
// 自己推出来的那个：漏列一组红在这一行，而不是等到界面上少对一笔账。
function clearedOf(value: unknown): ClearedRefs | null {
  return groupsOf(value, CLEARED_GROUPS);
}

function chapterClearedOf(value: unknown): ChapterClearedRefs | null {
  return groupsOf(value, CHAPTER_CLEARED_GROUPS);
}

/**
 * One deletion. 回包里那本 `cleared` 该怎么验，是级联删除和其它删除唯一的分别，
 * 所以它是一个参数——而且是**验的那个函数本身**，不是一个 `cascades: true` 开关：
 * 时刻和章分的组不一样，开关只能挑中其中一种。「哪几组」留在调用点，「少了就是
 * 没对上账」这句话仍然只写在下面这一处。
 */
async function sendDeletion(
  path: string,
  readCleared?: undefined,
  tombstone?: boolean,
): Promise<DeletionResult>;
async function sendDeletion<C>(
  path: string,
  readCleared: (value: unknown) => C | null,
  tombstone?: boolean,
): Promise<DeletionResult<{ cleared: C }>>;
async function sendDeletion<C>(
  path: string,
  readCleared?: (value: unknown) => C | null,
  tombstone = false,
): Promise<DeletionResult | DeletionResult<{ cleared: C }>> {
  const answered = await request(path, "DELETE");
  if (!answered.ok) return answered;

  // Same reasoning as the missing-revision case above: without the list there
  // is nothing to reconcile against, and reporting success would assert an
  // agreement that was never checked. Which list went missing is worth saying —
  // it is the difference between a stale client and a half-built cascade — but
  // it is said from one place, because the wording is what an author reads.
  const incomplete = (missing: string): { ok: false; failure: WriteFailure } => ({
    ok: false,
    failure: { kind: "invalid_response", detail: `删除响应里没有${missing}。` },
  });

  const payload = answered.payload as
    | { deleted?: unknown; cleared?: unknown; tombstoneId?: unknown }
    | null;
  const revision = revisionOf(answered.payload);
  const deleted = idList(payload?.deleted);
  if (revision === null || deleted === null) return incomplete(" revision 与 deleted");
  // 要了墓碑才往结果上加这一格；没要就一个键都不多（见 `DeletionResult.tombstoneId`）。
  const tombstoned = tombstone
    ? { tombstoneId: typeof payload?.tombstoneId === "string" ? payload.tombstoneId : null }
    : {};
  if (readCleared === undefined) return { ok: true, revision, deleted, ...tombstoned };

  const cleared = readCleared(payload?.cleared);
  if (cleared === null) return incomplete("级联清空的那份账 cleared");
  return { ok: true, revision, deleted, cleared, ...tombstoned };
}

const id = encodeURIComponent;

// ---------------------------------------------------------------------------
// 笔记
// ---------------------------------------------------------------------------

export type NoteCreateBody = Body<"post_note_notes_post">;

/** Everything `PATCH /notes/{id}` is allowed to change. */
export type NotePatch = Patch<"patch_note_notes__note_id__patch", Note>;

/*
  笔记文件夹（2026-09-29，作者「笔记支持文件夹……可以多层次嵌套，可以拖动文件进行组织」）。挪走 `…/location`（同章、时间轴）：挪不算
  改了它，笔记的 `updatedAt` 不动。删文件夹连里面的笔记和子文件夹一起删；里面有东西的，后端删之前先存一份「删除文件夹「X」前」，回包的
  `beforeDeleteId` 就是它。调用函数在下面（笔记文件夹的界面那一单，浮窗侧栏「笔记」那一组）。
*/

/** 挪一张笔记：`folderId` 必填，`null` 就是挪回最外层。 */
export type NoteLocationBody = Body<"put_note_location_notes__note_id__location_put">;

export type NoteFolderCreateBody = Body<"post_note_folder_note_folders_post">;

/** Everything `PATCH /note-folders/{id}` is allowed to change：只有名字（挪走 location）。 */
export type NoteFolderPatch = Patch<"patch_note_folder_note_folders__folder_id__patch", NoteFolder>;

/** 挪一个文件夹：`parentId` 必填，`null` 就是挪回最外层。挪进它自己或它下面的文件夹，后端 422。 */
export type NoteFolderLocationBody = Body<"put_note_folder_location_note_folders__folder_id__location_put">;

export type NoteFolderDeletion = components["schemas"]["NoteFolderDeletionResponse"];

/**
 * 笔记（N1 / N2，作者 09-29：「笔记感觉和现在的其它类型的存储一个设计就行」）：照资料那一套。id 由前端铸好带进来（同
 * `createMaterial`：新建那一拍就要把 id 交回去，浮窗才能当场在当前标签页打开它）；只发 id 和正文——时间由后端记，没有标题、没有位置。
 * **建在某个文件夹里才带 `folderId`**：最外层那一张的请求和文件夹来之前一个键都不多。
 */
/**
 * 建一张笔记。`keepTimes`：连 `createdAt` / `updatedAt` 一起发（G 单，只有撤回一条「AI 删笔记」用）——列表按最后修改时间排，不带这两个
 * 时间，放回去的那一张就跑到最上面去。别的时候不发，时间照旧由后端记。
 */
export function createNote(note: Note, keepTimes = false): Promise<WriteResult> {
  const body: NoteCreateBody = {
    id: note.id,
    body: note.body,
    ...(note.folderId === null ? {} : { folderId: note.folderId }),
    ...(keepTimes ? { createdAt: note.createdAt, updatedAt: note.updatedAt } : {}),
  };
  return send("/notes", "POST", body);
}

export function patchNote(noteId: string, patch: NotePatch): Promise<WriteResult> {
  return send(`/notes/${id(noteId)}`, "PATCH", patch);
}

/** 笔记没有谁指着它（同资料），`deleted` 就是调用方自己删掉的那一条，同资料一样只收 `revision`。 */
export function deleteNote(noteId: string, option: TombstoneOption = {}): Promise<TombstonedWriteResult> {
  return sendTombstoned(`/notes/${id(noteId)}${tombstoneQuery(option)}`, "DELETE", option);
}

/** 把一张笔记挪进一个文件夹（`null` = 挪回最外层）。`folderId` 必填（不给和给 `null` 不是一回事，同 `relocateTimeNode`）。 */
export function relocateNote(noteId: string, folderId: string | null): Promise<WriteResult> {
  const body: NoteLocationBody = { folderId };
  return send(`/notes/${id(noteId)}/location`, "PUT", body);
}

/** 建一个笔记文件夹：id 前端铸（同 `createNote`，建好那一行当场就要进改名），`parentId` 是 `null` 就建在最外层。 */
export function createNoteFolder(folder: NoteFolder): Promise<WriteResult> {
  const body: NoteFolderCreateBody = { id: folder.id, title: folder.title, parentId: folder.parentId };
  return send("/note-folders", "POST", body);
}

/** 改文件夹只改名字（挪它走 `relocateNoteFolder`）。 */
export function patchNoteFolder(folderId: string, patch: NoteFolderPatch): Promise<WriteResult> {
  return send(`/note-folders/${id(folderId)}`, "PATCH", patch);
}

/** 把一个文件夹挪到另一个底下（`null` = 挪回最外层）。挪进它自己或它下面的文件夹后端回 422——前端在拖的时候就不让（`canMoveNoteFolder`）。 */
export function relocateNoteFolder(folderId: string, parentId: string | null): Promise<WriteResult> {
  const body: NoteFolderLocationBody = { parentId };
  return send(`/note-folders/${id(folderId)}/location`, "PUT", body);
}

/**
 * 删一个笔记文件夹：连里面的一起。回包里两份账——`deleted` 是跟着没了的文件夹（它自己在最前），`deletedNotes` 是跟着没了的笔记——
 * 前端已经乐观地拿掉了同样那一棵子树，两份都拿回来对（`session.deleteNoteFolder`）。`beforeDeleteId` 是删之前后端存的那一份存档点
 * （空文件夹不存，是 `null`）。
 */
export type NoteFolderDeletionResult = ({ ok: true } & NoteFolderDeletion) | { ok: false; failure: WriteFailure };

export async function deleteNoteFolder(folderId: string, option: TombstoneOption = {}): Promise<NoteFolderDeletionResult> {
  const answered = await request(`/note-folders/${id(folderId)}${tombstoneQuery(option)}`, "DELETE");
  if (!answered.ok) return answered;
  const payload = answered.payload as { deleted?: unknown; deletedNotes?: unknown; beforeDeleteId?: unknown } | null;
  const revision = revisionOf(answered.payload);
  const deleted = idList(payload?.deleted);
  const deletedNotes = idList(payload?.deletedNotes);
  // 同 `sendDeletion`：少了哪一份账都没法对，不能报成功。
  if (revision === null || deleted === null || deletedNotes === null) {
    return { ok: false, failure: { kind: "invalid_response", detail: "删除响应里没有 revision、deleted 与 deletedNotes。" } };
  }
  const before = payload?.beforeDeleteId;
  const done = { ok: true as const, revision, deleted, deletedNotes, beforeDeleteId: typeof before === "string" ? before : null };
  if (option.tombstone !== true) return done;
  const got = (payload as { tombstoneId?: unknown } | null)?.tombstoneId;
  return { ...done, tombstoneId: typeof got === "string" ? got : null };
}

// ---------------------------------------------------------------------------
// 资料
// ---------------------------------------------------------------------------

export type MaterialCreateBody = Body<"post_material_materials_post">;

/** Everything `PATCH /materials/{id}` is allowed to change. */
export type MaterialPatch = Patch<
  "patch_material_materials__material_id__patch",
  Material
>;

/**
 * The caller holds a whole `Material`; the endpoint writes five fields of it.
 * Naming them one at a time — into a body the schema types — is what keeps a
 * later field on the domain object from riding along into an `extra="forbid"`
 * model as a 422.
 */
export function createMaterial(material: Material): Promise<WriteResult> {
  const body: MaterialCreateBody = {
    id: material.id,
    position: material.position,
    title: material.title,
    useWhen: material.useWhen,
    body: material.body,
  };
  return send("/materials", "POST", body);
}

export function patchMaterial(
  materialId: string,
  patch: MaterialPatch,
): Promise<WriteResult> {
  return send(`/materials/${id(materialId)}`, "PATCH", patch);
}

/**
 * 资料 has no dependents, so its `deleted` is always the one id the caller
 * already removed — nothing to reconcile, and this narrows to `revision` like
 * any other write.
 */
export function deleteMaterial(materialId: string, option: TombstoneOption = {}): Promise<TombstonedWriteResult> {
  return sendTombstoned(`/materials/${id(materialId)}${tombstoneQuery(option)}`, "DELETE", option);
}

// ---------------------------------------------------------------------------
// 写作守则
// ---------------------------------------------------------------------------

export type WritingRuleCreateBody = Body<"post_writing_rule_writing_rules_post">;

/**
 * Everything `PATCH /writing-rules/{id}` is allowed to change. 适用范围（作者 10-21 使用意见第 8 条）那一格生成出来是宽的 `string[]`，
 * 这里收窄成四档（`RuleScope`）：界面和采纳只发得出这四个，宽着写会让一个拼错的档一路过到服务端才 422。
 */
export type WritingRulePatch = Omit<
  Patch<"patch_writing_rule_writing_rules__rule_id__patch", WritingRule>,
  "scope"
> & { scope?: RuleScope[] };

/**
 * id 由调用方铸好带进来，同 `createMaterial`：`insertWritingRule` 要在同一拍里把 id 交回
 * 去，那一行才画得出来（理由在 `ids.ts`）。
 *
 * `sourceChangeItemId` 照发不误，哪怕它是 `null`：有值的只有「加进写作守则」那张提议卡
 * 采纳出来的那一条（`design-proposal-cards.md §2`），作者在守则页上手写的那条没有来源。
 * 这一格是那两条路**唯一**的分别，省掉它就分不出哪条守则是 AI 提的。
 */
export function createWritingRule(rule: WritingRule, restore = false): Promise<WriteResult> {
  const body: WritingRuleCreateBody = {
    id: rule.id,
    text: rule.text,
    sourceChangeItemId: rule.sourceChangeItemId,
    /*
      撤回一条「写作守则删除」（F 单）：照记录建回来，启用和两个时刻也照记录写——守则按建的那一刻排，`createdAt` 不照写，放回来的那条
      就跑到最后。平常新建不发这三格，时刻由服务端记（同 G 单撤回删笔记那一条路）。
    */
    ...(restore ? { enabled: rule.enabled, createdAt: rule.createdAt, updatedAt: rule.updatedAt } : {}),
    /*
      适用范围（作者 10-21 使用意见第 8 条）：有范围才带这一格（采纳一条带范围的「新增守则」、撤回删掉的一条有范围的守则）；全部不带，
      服务端缺省就是全部——作者在守则页新建的这一条和从前一字不差。
    */
    ...(rule.scope.length > 0 ? { scope: rule.scope } : {}),
  };
  return send("/writing-rules", "POST", body);
}

export function patchWritingRule(
  ruleId: string,
  patch: WritingRulePatch,
): Promise<WriteResult> {
  return send(`/writing-rules/${id(ruleId)}`, "PATCH", patch);
}

/**
 * 守则没有从属物，它的 `deleted` 恒是调用方已经删掉的那一条——没有要对账的东西，所以
 * 这一支和别的写入一样只收 `revision`。
 */
export function deleteWritingRule(ruleId: string, option: TombstoneOption = {}): Promise<TombstonedWriteResult> {
  return sendTombstoned(`/writing-rules/${id(ruleId)}${tombstoneQuery(option)}`, "DELETE", option);
}

// ---------------------------------------------------------------------------
// 设定卡与关系卡
// ---------------------------------------------------------------------------

/** Which of the two card tables a route is addressing. */
export type CardKindPath = "concept" | "relation";

export type ConceptCreateBody = Body<"post_concept_concepts_post">;
/*
  关系卡读写多一格 `value`（线上的字），`type` 改作分类、可以是空串；概念卡的 PATCH 没有 ~~`addressForms`（称谓，作者 10-06 删了）~~。
  ~~夹具阶段手写的 `Omit<…>` / `& { value }`~~：be 合了，照旧全是生成的。建关系**总带 `value`**（生成类型里必填，空也带）。
*/
export type ConceptPatchBody = Body<"patch_concept_concepts__concept_id__patch">;
export type RelationCreateBody = Body<"post_relation_relations_post">;
export type RelationPatchBody = Body<"patch_relation_relations__relation_id__patch">;
export type CardTextBody = Body<"put_card_text_cards__kind___card_id__text_put">;
/** 从某一刻起改卡上的几格字段值（C2）：`timePointId` 空 = 最初那一份；`unset` 撤掉那一刻自己的几格（回到接着用前面的值）。 */
export type CardFieldValuesBody = Body<"put_card_field_values_cards__kind___card_id__field_values_put">;
export type CardExistenceBody =
  Body<"patch_card_existence_cards__kind___card_id__existence_patch">;

export function createConcept(body: ConceptCreateBody): Promise<WriteResult> {
  return send("/concepts", "POST", body);
}

export function patchConcept(
  conceptId: string,
  body: ConceptPatchBody,
): Promise<WriteResult> {
  return send(`/concepts/${id(conceptId)}`, "PATCH", body);
}

/**
 * `option.tombstone`（E 单）：采纳一条「概念删除」带墓碑删（`?tombstone=1`），回包多一格 `tombstoneId`——墓碑里连着外键连带删掉的那几张关系卡，
 * 撤回照它整套放回（`restoreRemovedChange`）。没要就同从前，一个键都不多（同 `deleteRelation`）。
 */
export function deleteConcept(conceptId: string, option: TombstoneOption = {}): Promise<DeletionResult> {
  return sendDeletion(`/concepts/${id(conceptId)}${tombstoneQuery(option)}`, undefined, option.tombstone === true);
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

export function deleteRelation(
  relationId: string,
  option: TombstoneOption = {},
): Promise<DeletionResult> {
  return sendDeletion(
    `/relations/${id(relationId)}${tombstoneQuery(option)}`,
    undefined,
    option.tombstone === true,
  );
}

// ---------------------------------------------------------------------------
// 设定卡的分类（作者 10-06：分类清单、正文模板；`spec-card-categories.md` 的「接口」那一节）
// ---------------------------------------------------------------------------

/*
  分类清单本身前端不维护：建 / 改 / 删 / 挪之后整份读回来（`GET /card-categories`，会话那一层的 `refreshCardCategories`）。
  ~~夹具阶段手写的形状~~：be 合了，换成生成的。
*/
export type CardCategoryKind = Body<"post_card_category_card_categories_post">["kind"];
export type CardCategoryCreateBody = Body<"post_card_category_card_categories_post">;
export type CardCategoryPatchBody = Body<"patch_card_category_card_categories__category_id__patch">;
export type CardCategoryOrderBody = Body<"put_card_category_order_card_categories_order_put">;

/** `POST /card-categories` → `{ revision, id }`：同一类同名已有 409，名字空 422。 */
export async function createCardCategory(
  body: CardCategoryCreateBody,
): Promise<{ ok: true; revision: number; id: string } | { ok: false; failure: WriteFailure }> {
  const answered = await request("/card-categories", "POST", body);
  if (!answered.ok) return answered;
  const revision = revisionOf(answered.payload);
  const created = (answered.payload as { id?: unknown } | null)?.id;
  if (revision === null || typeof created !== "string" || created === "") {
    return { ok: false, failure: { kind: "invalid_response", detail: "新建分类的响应里没有 revision 和 id。" } };
  }
  return { ok: true, revision, id: created };
}

/** `PATCH /card-categories/{id}`：改名时用这个分类的卡一起改名（后端一个事务）；新名和同一类另一个分类撞了 409。 */
export function patchCardCategory(categoryId: string, body: CardCategoryPatchBody): Promise<WriteResult> {
  return send(`/card-categories/${id(categoryId)}`, "PATCH", body);
}

/**
 * 改字段表 / 节点模板会清掉值、又没带 `dropValues: true` 时后端回的那一种 409 的 `error`（合同 `contracts/field-drop.json` 的 `adoption.refusal`）。
 * 回包带 `impact`（同 `fields-impact` 那一路的数），书一个字没动。
 */
export const FIELD_VALUES_WOULD_DROP = "field_values_would_drop";

/** 换字段表 / 节点模板那一笔的回话：多一种「会清掉值、没带确认」，带着回包里的 `impact`（会话那一层照它问作者，`askDrop`）。 */
export type FieldsDropResult<Impact> = WriteResult | { ok: false; failure: WriteFailure; impact: Impact };

async function patchFields<Impact>(path: string, body: unknown, isImpact: (value: unknown) => value is Impact): Promise<FieldsDropResult<Impact>> {
  const sent = await attempt(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  // 409 `field_values_would_drop`：拿出 `impact`，交给会话那一层再问作者一次（EXP-BATCH4 P2）。别的回话照 `send` 那一套认。
  if (sent.ok && sent.response.status === 409) {
    const payload: unknown = await sent.response.clone().json().catch(() => null);
    const impact = isRecord(payload) && payload.error === FIELD_VALUES_WOULD_DROP ? payload.impact : undefined;
    if (impact !== undefined && isImpact(impact)) {
      return { ok: false, failure: { kind: FIELD_VALUES_WOULD_DROP, detail: stringField(payload, "detail") ?? "" }, impact };
    }
  }
  const answered = await answeredOf(sent);
  if (!answered.ok) return answered;
  const revision = revisionOf(answered.payload);
  if (revision === null) return { ok: false, failure: { kind: "invalid_response", detail: "写入响应里没有 revision。" } };
  return { ok: true, revision };
}

/** `PATCH /card-categories/{id}` 换字段表那一笔（`fields`，可带 `dropValues`）：会清掉卡上的值又没带确认，回 409 带 `impact`（`FieldsDropResult`）。 */
export function patchCardCategoryFields(categoryId: string, body: CardCategoryPatchBody): Promise<FieldsDropResult<CardCategoryFieldsImpact>> {
  return patchFields(`/card-categories/${id(categoryId)}`, body, isCardCategoryFieldsImpact);
}

/** `DELETE /card-categories/{id}` → `{ revision, cleared }`：用它的卡改成未分类，`cleared` 是改了几张。 */
export async function deleteCardCategory(
  categoryId: string,
  option: TombstoneOption = {},
): Promise<{ ok: true; revision: number; cleared: number; tombstoneId?: string | null } | { ok: false; failure: WriteFailure }> {
  const answered = await request(`/card-categories/${id(categoryId)}${tombstoneQuery(option)}`, "DELETE");
  if (!answered.ok) return answered;
  const revision = revisionOf(answered.payload);
  const payload = answered.payload as { cleared?: unknown; tombstoneId?: unknown } | null;
  const cleared = payload?.cleared;
  if (revision === null || typeof cleared !== "number") {
    return { ok: false, failure: { kind: "invalid_response", detail: "删除分类的响应里没有 revision 和 cleared。" } };
  }
  if (option.tombstone !== true) return { ok: true, revision, cleared };
  return { ok: true, revision, cleared, tombstoneId: typeof payload?.tombstoneId === "string" ? payload.tombstoneId : null };
}

export type CardCategoryFieldsImpact = components["schemas"]["CardCategoryFieldsImpact"];

function isCardCategoryFieldsImpact(value: unknown): value is CardCategoryFieldsImpact {
  return typeof field(value, "cards") === "number" && Array.isArray(field(value, "fields")) && Array.isArray(field(value, "options"));
}

/**
 * 把分类的字段表换成 `fields`，会清掉几张卡上的值（C2，删字段 / 删选项的确认框用）。**这个数不在前端算**：卡上各时间点的值后端
 * 看得全，PATCH 也照同一个数判要不要确认（没带 `dropValues: true` 又有值要清，回 409 `field_values_would_drop`）。只算不写。
 */
export async function fetchCardCategoryFieldsImpact(
  categoryId: string,
  fields: CardCategoryFieldsImpactBody["fields"],
): Promise<Fetched<CardCategoryFieldsImpact>> {
  const answered = await request(`/card-categories/${id(categoryId)}/fields-impact`, "POST", { fields });
  return checked(answered, isCardCategoryFieldsImpact, "字段删除预检");
}

export type CardCategoryFieldsImpactBody =
  Body<"post_card_category_fields_impact_card_categories__category_id__fields_impact_post">;

/**
 * 删这个分类会怎样（EXP-BATCH3 单 11 · T9，合同 `contracts/field-drop.json` 的 `categoryDelete.impact`）：会变成未分类的卡几张（`cards`），其中几张卡上填着
 * 这个分类的字段值（`valueCards`，各时间点的历史一起算）、一共几格（`valueCells`），逐个列有值的字段（`fields`）。~~删分类的确认框只说「N 张卡会变成未分类」~~：
 * 删了以后卡上的值还挂在旧字段下，界面、AI 都够不着，同名重建再挪回去也是空的。只算不写。
 */
export type CardCategoryDeleteImpact = components["schemas"]["CardCategoryDeleteImpact"];

function isCardCategoryDeleteImpact(value: unknown): value is CardCategoryDeleteImpact {
  const fields = field(value, "fields");
  return (
    typeof field(value, "cards") === "number" &&
    typeof field(value, "valueCards") === "number" &&
    typeof field(value, "valueCells") === "number" &&
    Array.isArray(fields) &&
    fields.every(
      (one) => typeof field(one, "id") === "string" && typeof field(one, "name") === "string" && typeof field(one, "cards") === "number",
    )
  );
}

export async function fetchCardCategoryDeleteImpact(categoryId: string): Promise<Fetched<CardCategoryDeleteImpact>> {
  const answered = await request(`/card-categories/${id(categoryId)}/delete-impact`, "GET");
  return checked(answered, isCardCategoryDeleteImpact, "删分类预检");
}

/** `PUT /card-categories/order`：一类分类在清单里的先后（整份 id）。 */
export function putCardCategoryOrder(body: CardCategoryOrderBody): Promise<WriteResult> {
  return send("/card-categories/order", "PUT", body);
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

/** `PUT /cards/{kind}/{id}/field-values`：按卡**现在的分类**的字段表校验，选项外的 422（C2）。 */
export function putCardFieldValues(
  kind: CardKindPath,
  cardId: string,
  body: CardFieldValuesBody,
): Promise<WriteResult> {
  return send(`/cards/${kind}/${id(cardId)}/field-values`, "PUT", body);
}

export function deleteCardSnapshot(
  kind: CardKindPath,
  cardId: string,
  timePointId: string,
  option: TombstoneOption = {},
): Promise<TombstonedWriteResult> {
  return sendTombstoned(`/cards/${kind}/${id(cardId)}/snapshots/${id(timePointId)}${tombstoneQuery(option)}`, "DELETE", option);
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

/**
 * 回包里的 `source` 只判是不是字符串，**不按清单判**（单 be-history-downgrade-safe，CONTROL 11-12）。
 *
 * ~~回包里认得的 source 列成一张运行时清单（`HISTORY_SOURCES`），`isHistoryVersion` 靠它判回包~~——漏一种，那一种版本的回包整条
 * 读不回来；列表是 `every`，有一条就整张历史列表都读不回来（`before-delete` / `before-auto` / `hourly` 加进来时各撞过一次这条线）。
 * 退回旧版本之后更躲不开：更新的版本建的种类（local-40 的 `hourly` 退回 local-39）这一版的清单里本来就没有，旧版本没法提前列上。
 * 所以这里放行任意字符串，不认识的那几种照样列出来，叫什么由 `history/versions.ts` 兜底（名字「自动保存」、签「自动」）。
 * 认得的那几种列在 `history/versions.ts` 的 `KNOWN_SOURCES`：那边两张表照它穷尽（编译期），和后端那张清单对不对由 `versions.test.ts` 比 `schema.ts` 那一句说明
 * （be 533c1ee 起回包 `source` 是 `string`，`schema.ts` 里不再是枚举）。
 */
const isSourceString = (value: unknown): boolean => typeof field(value, "source") === "string";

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
    isSourceString(value)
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

/**
 * 列表。`history/` 读不出来时后端整个历史面 500，这里如实报上去。
 *
 * 2026-09-30（H1）起每一行多一格 `summary`（相比紧挨在它下面那一份改了什么）。原来那五格一个字节没动，所以先过
 * `isHistoryVersion`，再逐格验摘要——摘要少一格也不算成功。
 */
export async function listHistoryVersions(): Promise<Fetched<HistoryListEntry[]>> {
  const answered = await request("/history", "GET");
  return checked(
    answered,
    (value): value is HistoryListEntry[] => Array.isArray(value) && value.every(isListEntry),
    "历史版本列表",
  );
}

/**
 * 存一份。`label` 是作者起的名字，后端拒收空名。
 *
 * `label === null` 表示**这次不带名字**——body 里连 `label` 这个键都不出现。
 * 三个 `before-*` 来源走的是后端自己那套文案（`backend/history.py:321` 的
 * `before_apply()` 一系），客户端带了 label 会被拒；这里也**不许自己编一个**，
 * 编了同一句话就有了两个来源，以后统一文案只改一处，两条路径就分叉，
 * 而没有任何测试会红。
 *
 * 是扩这一个函数而不是另开一个 `createAutoHistoryVersion`（规格 §6.6）：
 * 两者发的是同一条 `POST /history`，fork 出去就是两份会各自漂的传输层。
 *
 * `itemIds`：应用 / 撤回之前那一份，这一次动的是哪几条提议（CONTROL 2026-09-30）。**只给 id**——后端拿它们去协作记录里查
 * 真实的条目，自己拼成「应用变更前 · 第3章 正文」那一句（`backend/history_labels.py`）；这边一个字都不编，理由同上。
 * 空的、没给的，body 里连这个键都不出现（后端照旧只写「应用变更前」）。
 */
export async function createHistoryVersion(
  label: string | null,
  source: HistoryCreateBody["source"] = "manual",
  itemIds: readonly string[] = [],
): Promise<Fetched<HistoryVersion>> {
  const body: HistoryCreateBody = label === null ? { source } : { label, source };
  if (itemIds.length > 0) body.itemIds = [...itemIds];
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

/**
 * 「只拿回这一章」（EXP-BATCH4 B2，合同 `contracts/history-take-back.json` 的 `takeBack`）：一趟做完——后端先读那一份里的这一章，再存「还原前」，
 * 再在一个写事务里写正文（`chapter.version` +1，同改正文）和这一章每个节拍的范围、「跟着往下写」。~~前端两步（`POST /history` 存「还原前」→
 * `PUT /chapters/{id}/text`）~~：那一路不经节拍，拿回以后节拍停在新稿的位置上。
 *
 * 回的 `revision` 是作品修订号（同别的写）；`unplacedBeatIds` 是这一次变成没落位的节拍，按先后，没有是 `[]`。成功以后照旧整份重读
 * （`session.reloadWork()`）：正文、节拍、`chapter.version` 在服务端都换了。404：那一份 / 那一份里的这一章 / 现在的这一章不在了，什么都没写。
 */
export type ChapterTakeBackResponse = components["schemas"]["ChapterTakeBackResponse"];

function isTakeBackResponse(value: unknown): value is ChapterTakeBackResponse {
  const unplaced = field(value, "unplacedBeatIds");
  return (
    typeof field(value, "revision") === "number" &&
    typeof field(value, "beforeRestoreId") === "string" &&
    Array.isArray(unplaced) &&
    unplaced.every((one) => typeof one === "string")
  );
}

export async function takeBackChapter(
  versionId: string,
  chapterId: string,
): Promise<Fetched<ChapterTakeBackResponse>> {
  const answered = await request(`/history/${id(versionId)}/chapters/${id(chapterId)}/take-back`, "POST");
  return checked(answered, isTakeBackResponse, "拿回这一章");
}

// ---------------------------------------------------------------------------
// 历史版本：改了什么（后端 H1，2026-09-30）
// ---------------------------------------------------------------------------

/**
 * 「改了什么」那几条：列表每一行的摘要（上面 `listHistoryVersions`）、「当前」、两份对照、一条的前后，还有手动那几份的
 * 改名 / 删除。合同在 be 的 H1 报告「1. 接口」「形状」两节。
 *
 * **方向写死：`added` 是 `to` 有、`from` 没有的**（`deleted` 反过来）。`from` / `to` 都可以是一份的 id，或字面量
 * `current`（现在的书，`CURRENT_BOOK`）。
 *
 * 回包逐格验，照上面 `isHistoryVersion` 那一套：少一格、多出一种认不出的类 / 格 / 状态，都不算成功
 * （`invalid_response`）——界面拿一份自己没看懂的东西去画，作者会以为他看见的是真的。认得哪几种写成
 * `Record<…, true>`：后端往枚举里加一种、`schema.ts` 重新生成，这里当场类型红；运行时判回包也靠同一张表。
 */
export type HistoryListEntry = components["schemas"]["HistoryListEntry"];
export type HistorySummary = components["schemas"]["HistorySummary"];
export type HistoryKindCount = components["schemas"]["HistoryKindCount"];
export type HistoryKind = HistoryKindCount["kind"];
export type HistoryCurrent = components["schemas"]["HistoryCurrent"];
export type HistoryComparison = components["schemas"]["HistoryComparison"];
export type HistoryChange = components["schemas"]["HistoryChange"];
export type HistoryFieldName = HistoryChange["fields"][number];
export type HistoryChangeDetail = components["schemas"]["HistoryChangeDetail"];
export type HistoryFieldDetail = components["schemas"]["HistoryFieldDetail"];
export type HistoryFieldValue = components["schemas"]["HistoryFieldValue"];
export type HistoryDiffPart = components["schemas"]["HistoryDiffPart"];
export type HistorySpan = components["schemas"]["HistorySpan"];
export type HistorySpanEnd = components["schemas"]["HistorySpanEnd"];
// ~~`HistoryAddressForm`~~：称谓那一格（作者 10-06 删了）随后端的历史对照一起删。
export type HistoryDeletion = components["schemas"]["HistoryDeletion"];
type HistoryRenameBody = components["schemas"]["HistoryRename"];
type HistoryTextRange = components["schemas"]["BeatTextRange"];

/** 「现在的书」在 `from` / `to` 里的写法。只写这一处，别处拼字面量拼错了是一次 404。 */
export const CURRENT_BOOK = "current";

const HISTORY_KINDS: Record<HistoryKind, true> = {
  work: true,
  chapter: true,
  volume: true,
  chapterOutline: true,
  beat: true,
  storyLine: true,
  planNode: true,
  timeNode: true,
  concept: true,
  relation: true,
  cardCategory: true,
  material: true,
  note: true,
  noteFolder: true,
  writingRule: true,
};

const HISTORY_FIELDS: Record<HistoryFieldName, true> = {
  title: true,
  text: true,
  outline: true,
  timePointId: true,
  color: true,
  range: true,
  body: true,
  description: true,
  type: true,
  value: true,
  aliases: true,
  existsFrom: true,
  existsUntil: true,
  snapshots: true,
  aId: true,
  bId: true,
  directed: true,
  useWhen: true,
  enabled: true,
  textRefs: true,
  location: true,
  order: true,
  // EXP-BATCH3 单 12 · T7（后端 order-be-history）：卡 / 节点上的字段值、分类的字段表和故事线的节点模板、分类的正文模板、守则的适用范围。
  fieldValues: true,
  fields: true,
  template: true,
  scope: true,
  status: true,
};

const SUMMARY_STATUSES: Record<HistorySummary["status"], true> = {
  ok: true,
  first: true,
  "base-missing": true,
  missing: true,
};

const CHANGE_KINDS: Record<HistoryChange["change"], true> = {
  added: true,
  deleted: true,
  changed: true,
};

const DETAIL_CHANGE_KINDS: Record<HistoryChangeDetail["change"], true> = {
  ...CHANGE_KINDS,
  unchanged: true,
};

const DIFF_KINDS: Record<HistoryDiffPart["kind"], true> = {
  same: true,
  added: true,
  removed: true,
};

function isOneOf<K extends string>(table: Record<K, true>, value: unknown): value is K {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(table, value);
}

const isString = (value: unknown): value is string => typeof value === "string";
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isStringOrNull = (value: unknown) => value === null || isString(value);
const isCountOrNull = (value: unknown) => value === null || isCount(value);

function isListOf<T>(value: unknown, guard: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.every(guard);
}

function isKindCount(value: unknown): value is HistoryKindCount {
  return (
    isOneOf(HISTORY_KINDS, field(value, "kind")) &&
    isCount(field(value, "added")) &&
    isCount(field(value, "deleted")) &&
    isCount(field(value, "changed"))
  );
}

function isSummary(value: unknown): value is HistorySummary {
  return (
    isOneOf(SUMMARY_STATUSES, field(value, "status")) &&
    isStringOrNull(field(value, "baseId")) &&
    isListOf(field(value, "counts"), isKindCount) &&
    isCount(field(value, "plus")) &&
    isCount(field(value, "minus")) &&
    isListOf(field(value, "chapterIds"), isString)
  );
}

function isListEntry(value: unknown): value is HistoryListEntry {
  return isHistoryVersion(value) && isSummary(field(value, "summary"));
}

function isCurrent(value: unknown): value is HistoryCurrent {
  return (
    isStringOrNull(field(value, "latestId")) &&
    typeof field(value, "identical") === "boolean" &&
    isSummary(field(value, "summary"))
  );
}

function isFieldName(value: unknown): value is HistoryFieldName {
  return isOneOf(HISTORY_FIELDS, value);
}

function isChange(value: unknown): value is HistoryChange {
  return (
    isOneOf(HISTORY_KINDS, field(value, "kind")) &&
    isString(field(value, "id")) &&
    isString(field(value, "name")) &&
    isCountOrNull(field(value, "number")) &&
    isOneOf(CHANGE_KINDS, field(value, "change")) &&
    isListOf(field(value, "fields"), isFieldName) &&
    isCountOrNull(field(value, "plus")) &&
    isCountOrNull(field(value, "minus"))
  );
}

function isComparison(value: unknown): value is HistoryComparison {
  return (
    isString(field(value, "from")) &&
    isString(field(value, "to")) &&
    isListOf(field(value, "changes"), isChange) &&
    isListOf(field(value, "counts"), isKindCount) &&
    isCount(field(value, "plus")) &&
    isCount(field(value, "minus")) &&
    isListOf(field(value, "chapterIds"), isString)
  );
}

function isDiffPart(value: unknown): value is HistoryDiffPart {
  return isString(field(value, "text")) && isOneOf(DIFF_KINDS, field(value, "kind"));
}

function isTextRange(value: unknown): value is HistoryTextRange {
  return isCount(field(value, "start")) && isCount(field(value, "end"));
}

function isSpanEnd(value: unknown): value is HistorySpanEnd {
  return (
    isStringOrNull(field(value, "chapterId")) &&
    isStringOrNull(field(value, "chapterName")) &&
    isCountOrNull(field(value, "chapterNumber")) &&
    isStringOrNull(field(value, "beatId")) &&
    isStringOrNull(field(value, "beatName"))
  );
}

function isSpan(value: unknown): value is HistorySpan {
  return (
    isSpanEnd(field(value, "from")) &&
    isSpanEnd(field(value, "to")) &&
    isStringOrNull(field(value, "timePointId")) &&
    isStringOrNull(field(value, "timePointName"))
  );
}

/** 一格在一边的值：按格子只填一两样，其余是 `null`——**是 `null`，不是没有这个键**，缺键照样不算。 */
function isFieldValue(value: unknown): value is HistoryFieldValue {
  const nullOr = (item: unknown, guard: (item: unknown) => boolean) =>
    item === null || guard(item);
  const flag = field(value, "flag");
  return (
    typeof value === "object" &&
    value !== null &&
    isStringOrNull(field(value, "text")) &&
    isStringOrNull(field(value, "ref")) &&
    (flag === null || typeof flag === "boolean") &&
    nullOr(field(value, "items"), (item) => isListOf(item, isString)) &&
    isCountOrNull(field(value, "number")) &&
    nullOr(field(value, "range"), isTextRange) &&
    nullOr(field(value, "spans"), (item) => isListOf(item, isSpan))
  );
}

function isFieldDetail(value: unknown): value is HistoryFieldDetail {
  const before = field(value, "before");
  const after = field(value, "after");
  const diff = field(value, "diff");
  return (
    isFieldName(field(value, "field")) &&
    isStringOrNull(field(value, "timePointId")) &&
    isStringOrNull(field(value, "timePointName")) &&
    typeof field(value, "changed") === "boolean" &&
    typeof field(value, "long") === "boolean" &&
    (before === null || isFieldValue(before)) &&
    (after === null || isFieldValue(after)) &&
    (diff === null || isListOf(diff, isDiffPart)) &&
    isCountOrNull(field(value, "plus")) &&
    isCountOrNull(field(value, "minus"))
  );
}

function isChangeDetail(value: unknown): value is HistoryChangeDetail {
  return (
    isString(field(value, "from")) &&
    isString(field(value, "to")) &&
    isOneOf(HISTORY_KINDS, field(value, "kind")) &&
    isString(field(value, "id")) &&
    isString(field(value, "name")) &&
    isCountOrNull(field(value, "number")) &&
    isOneOf(DETAIL_CHANGE_KINDS, field(value, "change")) &&
    isListOf(field(value, "fields"), isFieldDetail)
  );
}

/** 「当前」：现在的书相比最近一份。一份都没存过时 `latestId` 为空、摘要 `first`。 */
export async function fetchHistoryCurrent(): Promise<Fetched<HistoryCurrent>> {
  const answered = await request("/history/current", "GET");
  return checked(answered, isCurrent, "「当前」的摘要");
}

/**
 * 两份之间的逐条清单。三种用法（H1 报告）：这一份相比上一份 = `from=<summary.baseId>&to=<这一份>`；「当前」详情 =
 * `from=<latestId>&to=current`；「和当前比」（还原到这一份会改掉什么）= `from=current&to=<这一份>`。
 */
export async function compareHistory(
  from: string,
  to: string,
  /** 后端筛（单 31 第二步 ③）：按名字搜、只看这几种变化、只看这几类；counts / plus / minus 照旧整份。 */
  filter: { readonly q?: string; readonly change?: readonly string[]; readonly kinds?: readonly string[] } = {},
): Promise<Fetched<HistoryComparison>> {
  const query = new URLSearchParams({ from, to });
  if ((filter.q ?? "").trim() !== "") query.set("q", (filter.q ?? "").trim());
  for (const one of filter.change ?? []) query.append("change", one);
  for (const one of filter.kinds ?? []) query.append("kind", one);
  const answered = await request(`/history/compare?${query.toString()}`, "GET");
  return checked(answered, isComparison, "两份对照");
}

/** 清单里一条在两边的内容（点开一行才取）。长文字格带后端算好的逐字对照 `diff`——**前端不再算一遍**。 */
export async function fetchHistoryChange(
  from: string,
  to: string,
  kind: HistoryKind,
  entryId: string,
): Promise<Fetched<HistoryChangeDetail>> {
  const query = new URLSearchParams({ from, to, kind, id: entryId });
  const answered = await request(`/history/compare/entry?${query.toString()}`, "GET");
  return checked(answered, isChangeDetail, "这一条的前后");
}

/** 改名（只收手动的；自动的后端回 422）。回的是改过名的那一行，没有 `summary`。 */
export async function renameHistoryVersion(
  versionId: string,
  label: string,
): Promise<Fetched<HistoryVersion>> {
  const body: HistoryRenameBody = { label };
  const answered = await request(`/history/${id(versionId)}`, "PATCH", body);
  return checked(answered, isHistoryVersion, "改名");
}

/**
 * 删掉一份（只收手动的，连快照文件一起）。回包说删的是哪一份；**说的不是我要删的那一份，也不算成功**——那是两边对
 * 「刚才删了什么」的理解分了叉。
 */
export async function deleteHistoryVersion(versionId: string): Promise<Fetched<HistoryDeletion>> {
  const answered = await request(`/history/${id(versionId)}`, "DELETE");
  return checked(
    answered,
    (value): value is HistoryDeletion => field(value, "deleted") === versionId,
    "删除这一份",
  );
}

// ---------------------------------------------------------------------------
// 一份存档里的某一章（「只拿回这一章」）
// ---------------------------------------------------------------------------

/**
 * 同样那几份存档，只看其中一章：那一份里这一章是什么样，带正文。只读，和上面几条同一个理由留在这个文件里：同源的路由
 * 分居两处更糟。「历史版本」面板底部「只拿回这一章」先问它（`HistoryPanel.tsx` 的 `TakeBack`）。
 *
 * ~~`listChapterHistory`（`GET /chapters/{id}/history`：每一份里这一章的清单，不带正文）~~ 2026-09-30 删了：它唯一的调用点
 * 是「本章历史」那具抽屉，抽屉拆了（H2b），「本章」筛选改看摘要里的 `chapterIds`——哪几份改过这一章，摘要已经说了。后端那条
 * 路由还在。
 *
 * ## 这一条怎么回（`backend/history.py` 的 `get_chapter_history`）
 *
 *  - 那一份在、快照读得出来 → **200**：这一章在就 `presence: "present"` + 标题、字数、正文；不在（包括 id 根本不是一章）就
 *    `presence: "absent"`，`title` / `length` / `text` 都是 `null`。
 *  - 那一份不在索引里（被保留策略清掉了）、快照文件不在了、快照读不出来 → **一律 404**（`{"error":"not_found"}`）。
 *
 * 所以这一条回的 `readable` 总是 `true`——读不出来走的是 404。这一格是和清单那条共用的形状（清单那条遇到读不出来的那一份
 * 给的是 `readable: false` + `presence: "absent"`），`chapterTakeBackView` 照旧判它，不当它会出现。
 */

export type ChapterHistoryEntry = components["schemas"]["ChapterHistoryEntry"];
export type ChapterHistoryDetail = components["schemas"]["ChapterHistoryDetail"];

/** `string | null` 的字段：缺这个键和显式 `null` 不是一回事，缺键要判成形状不对。 */
function isNullableString(value: unknown, key: string): boolean {
  const held = field(value, key);
  return held === null || typeof held === "string";
}

function isChapterHistoryEntry(value: unknown): value is ChapterHistoryEntry {
  const presence = field(value, "presence");
  const length = field(value, "length");
  return (
    typeof field(value, "versionId") === "string" &&
    typeof field(value, "createdAt") === "string" &&
    typeof field(value, "label") === "string" &&
    isSourceString(value) &&
    (presence === "present" || presence === "absent") &&
    isNullableString(value, "title") &&
    (length === null || typeof length === "number") &&
    typeof field(value, "readable") === "boolean"
  );
}

function isChapterHistoryDetail(value: unknown): value is ChapterHistoryDetail {
  return isChapterHistoryEntry(value) && isNullableString(value, "text");
}

/** 其中一份里的这一章，带正文。「只拿回这一章」写回去的就是这里的 `text`，原样。 */
export async function fetchChapterHistoryVersion(
  chapterId: string,
  versionId: string,
): Promise<Fetched<ChapterHistoryDetail>> {
  const answered = await request(
    `/chapters/${id(chapterId)}/history/${id(versionId)}`,
    "GET",
  );
  return checked(answered, isChapterHistoryDetail, "这一章的某一份历史");
}

// ---------------------------------------------------------------------------
// 登场区间的预检
// ---------------------------------------------------------------------------

export type CardExistenceImpact = components["schemas"]["CardExistenceImpact"];

function isCardExistenceImpact(value: unknown): value is CardExistenceImpact {
  return typeof field(value, "snapshotsOutsideRange") === "number";
}

/**
 * 收窄登场区间之前，问一句「改完之后会有几份版本落在区间外」。
 *
 * **这个数不许在前端自己算。** `PATCH /cards/{kind}/{id}/existence` 成功只回
 * `{revision}`，回包里没有这个数；前端算出来的数服务端永远不会纠正，算错了没有
 * 任何一条路径会发现。所以它必须是一次真的往返：先 `await` 拿数，再决定弹不弹
 * 确认，最后才 PATCH。
 *
 * ---
 *
 * **两个参数不是 patch 语义，和 PATCH 那条路正相反。**
 *
 * `backend/cards.py` 的 `existence_impact` 里是
 * `proposed["existsFrom"] = exists_from` / `proposed["existsUntil"] = exists_until`
 * ——**无条件覆盖**。漏传一个参数不是「那一头保持原样」，而是「把那一头设成不设
 * 限」。而 `PATCH .../existence` 走的是 `model_dump(exclude_unset=True)`，是真
 * patch：没提到的键原样不动。同一对字段，两条路由语义相反。
 *
 * 所以这个函数收的是一对**已经定好的完整区间**（`ExistenceRange`），不是 patch。
 * 「改的那一头用新值、另一头从当前卡上取」这件事发生在 `resolveExistenceRange`
 * 里，只有那一处；这里只负责把定好的一对编码上线。
 *
 * `null` 的编码方式是**不出现这个参数**——实测过，不是猜的：
 *
 * ```
 * 两个都不传              -> 200 {"snapshotsOutsideRange":0}
 * from=t2&until=t3       -> 200 {"snapshotsOutsideRange":1}
 * from=t2（until 不传）   -> 200 {"snapshotsOutsideRange":1}   ← until 被当成不设限
 * until 传空串            -> 422 constraint_violated: card time reference must name a time point
 * ```
 *
 * 空串和不传在后端是两回事，别拿 `String(value)` 图省事。
 */
export async function fetchCardExistenceImpact(
  kind: CardKindPath,
  cardId: string,
  range: { existsFrom: string | null; existsUntil: string | null },
): Promise<Fetched<CardExistenceImpact>> {
  const query = new URLSearchParams();
  if (range.existsFrom !== null) query.set("exists_from", range.existsFrom);
  if (range.existsUntil !== null) query.set("exists_until", range.existsUntil);
  const suffix = query.toString();
  const answered = await request(
    `/cards/${kind}/${id(cardId)}/existence-impact${suffix === "" ? "" : `?${suffix}`}`,
    "GET",
  );
  return checked(answered, isCardExistenceImpact, "登场区间预检");
}

// ---------------------------------------------------------------------------
// 作品包：整包出去、整包进来
// ---------------------------------------------------------------------------

/**
 * 这两条路由在后端都是 `response_model=None` 且没有声明 `responses=`，所以
 * `schema.ts` 里它们的 200 是 `unknown`（见 `operations` 里那两条）——**没有生成的
 * 类型可以借**，形状只能在这里自己认。这不是绕过契约：契约那边确实没说，`api:check`
 * 也不会因为这里写了什么而变绿或变红。
 */

/**
 * `POST /packages/import` 成功时后端回的全部内容（`import_package` 的返回值）。单 34 起多一格 `modelSettings`：包里带着模型设置时是几个档案、
 * 几个带 API 密钥、一个领取码（后端**不装、不加**，前端问过作者、点了才拿领取码去加，`addImportedModelSettings`）；没带是 `null`。
 * ~~`schema.ts` 里这条的 200 是 `unknown`~~：be-exportpick 9ec6410 起有了类型（`PackageImported`），这里照它认。
 */
export type ImportedModelSettingsOffer = Readonly<components["schemas"]["ImportedModelSettingsOffer"]>;
export type PackageImported = { imported: true; modelSettings: ImportedModelSettingsOffer | null };

function isModelSettingsOffer(value: unknown): value is ImportedModelSettingsOffer {
  return (
    typeof field(value, "profiles") === "number" &&
    typeof field(value, "withKey") === "number" &&
    typeof field(value, "token") === "string" &&
    field(value, "token") !== ""
  );
}

function isPackageImported(value: unknown): value is { imported: true; modelSettings?: unknown } {
  if (field(value, "imported") !== true) return false;
  const offer = field(value, "modelSettings");
  return offer === undefined || offer === null || isModelSettingsOffer(offer);
}

/**
 * 导出时带哪几样（单 34，合同 `contracts/export-pick.json`）。正文和设定必带，不在这里。**每一格都显式发**（`true` / `false`），不靠后端的缺省：
 * 作者去掉的那一勾要是没发出去，后端照缺省「带」，作者以为没带的东西就在包里。
 */
export type ExportPick = {
  collab: boolean;
  /** 只在 `collab` 是 `true` 时算数（后端：不带协作对话就一条对话都不带）。 */
  deletedCollab: boolean;
  history: boolean;
  index: boolean;
  /** 这台电脑上全部模型档案，连 API 密钥。 */
  modelSettings: boolean;
};
export const EXPORT_PICK_KEYS: readonly (keyof ExportPick)[] = ["collab", "deletedCollab", "history", "index", "modelSettings"];

/** 导出前那一问（`GET /packages/export/parts`）：每一样进包之前多大（字节，没压缩）、必不必带、缺省勾不勾；模型设置另说几个档案、几个带密钥。 */
export type ExportPart = Readonly<components["schemas"]["ExportPart"]>;
export type ExportParts = { parts: readonly ExportPart[]; modelSettings: { profiles: number; withKey: number } };
const EXPORT_PART_KEYS: readonly ExportPart["key"][] = ["core", "collab", "deletedCollab", "history", "index", "modelSettings"];

function isExportPart(value: unknown): value is ExportPart {
  return (
    EXPORT_PART_KEYS.includes(field(value, "key") as ExportPart["key"]) &&
    typeof field(value, "bytes") === "number" &&
    typeof field(value, "required") === "boolean" &&
    typeof field(value, "defaultIncluded") === "boolean"
  );
}

function isExportParts(value: unknown): value is ExportParts {
  const parts = field(value, "parts");
  const settings = field(value, "modelSettings");
  return (
    Array.isArray(parts) &&
    parts.every(isExportPart) &&
    typeof field(settings, "profiles") === "number" &&
    typeof field(settings, "withKey") === "number"
  );
}

export async function fetchExportParts(): Promise<Fetched<ExportParts>> {
  return checked(await request("/packages/export/parts", "GET"), isExportParts, "导出前的那几样");
}

/** 作者点了「加进来」：拿领取码把包里的档案加到这台电脑上（`POST /packages/import/model-settings`）。不覆盖已有的：同 id 的换新 id。 */
export type ImportedModelSettingsAdded = Readonly<components["schemas"]["ImportedModelSettingsAdded"]>;
const MODEL_CHOICES: readonly ImportedModelSettingsAdded["choices"][number][] = ["agent", "organizer", "writer"];

function isModelSettingsAdded(value: unknown): value is ImportedModelSettingsAdded {
  const choices = field(value, "choices");
  return (
    typeof field(value, "added") === "number" &&
    typeof field(value, "renamed") === "number" &&
    Array.isArray(choices) &&
    choices.every((one) => MODEL_CHOICES.includes(one as ImportedModelSettingsAdded["choices"][number]))
  );
}

/** 领取码不认得、过期了（30 分钟）、用过了：后端 404 `model_settings_expired`，`detail` 是给作者的那一句。 */
export async function addImportedModelSettings(token: string): Promise<Fetched<ImportedModelSettingsAdded>> {
  return checked(await request("/packages/import/model-settings", "POST", { token }), isModelSettingsAdded, "加进来的模型设置");
}

/** 取回来的那份 zip，连同它该叫什么名字。 */
export type PackageArtifact = { blob: Blob; filename: string };

/**
 * 服务器自己起的名字读不出来时用它。
 *
 * 和 `app.py` 里 `FileResponse(..., filename="package.navelstar.zip")` 是同一个
 * 字符串——两份，所以先读 `Content-Disposition`，只有读不到才落到这里。走
 * `<a href>` 直接下载可以完全省掉这份重复（浏览器自己读那个头），代价是失败时作者
 * 拿到的是一个装着错误 JSON 的 .zip；这一格宁可多这一个常量，也要能说出「没能导出：…」。
 */
const EXPORT_FALLBACK_FILENAME = "package.navelstar.zip";

function filenameOf(response: Response): string {
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const named = /filename="?([^";]+)"?/i.exec(disposition)?.[1]?.trim();
  return named === undefined || named === "" ? EXPORT_FALLBACK_FILENAME : named;
}

/**
 * 整包导出。**不走 `request()`**：回来的是 zip，不是 JSON。
 *
 * 失败时后端回的仍然是 `{"error","detail"}`（`app.py` 的 `PackageError` 处理器
 * 一律 422），所以失败这一半和别的路由共用 `failureOf`。
 */
export async function exportPackage(pick: ExportPick): Promise<Fetched<PackageArtifact>> {
  const query = new URLSearchParams();
  for (const key of EXPORT_PICK_KEYS) query.set(key, pick[key] ? "true" : "false");
  const sent = await attempt(`/packages/export?${query.toString()}`, { method: "GET" });
  if (!sent.ok) return sent;
  if (!sent.response.ok) return { ok: false, failure: await failureOf(sent.response) };
  return {
    ok: true,
    value: { blob: await sent.response.blob(), filename: filenameOf(sent.response) },
  };
}

/**
 * 整包导入。**破坏性**：后端会把 `work.sqlite3` 连同可携带的那几个文件整个换掉。
 *
 * `payload` 直接就是作者选的那个 `File`：读成 `ArrayBuffer` 再发一遍，等于把整个
 * 包在内存里多放一份，而 `fetch` 本来就能把它流出去。不带 `Content-Type` ——
 * 后端读的是 `request.stream()` 的原始字节，认的不是头。
 */
export async function importPackage(payload: Blob): Promise<Fetched<PackageImported>> {
  const answered = await answeredOf(
    await attempt("/packages/import", { method: "POST", body: payload }),
  );
  const read = checked(answered, isPackageImported, "导入作品包");
  if (!read.ok) return read;
  // 导进开着的这一本，后台代次加了一（同切书，单子 order-fix-readonly-import）：照回包记下，这一页下一笔不被自己挡掉；别的标签页手里的旧代次再写被挡下。
  // 老回包没有这一格、导进别的那本是 null：不动手上的。
  const generation = field(read.value, "generation");
  if (typeof generation === "number") rememberPackageGeneration(generation);
  // 老回包没有 `modelSettings`：当没带（`null`）。
  const offer = read.value.modelSettings;
  return { ok: true, value: { imported: true, modelSettings: isModelSettingsOffer(offer) ? offer : null } };
}

// ---------------------------------------------------------------------------
// 作品包：现在开着哪一部、盘上有哪几部、换一部开
// ---------------------------------------------------------------------------

/**
 * 上面两条是**整包的字节**进出，这三条是**开着哪一部**。两组都叫「作品包」，做的
 * 事完全相反：导入会覆盖现在这一部，切换一个字节都不动，两部都还在。
 *
 * ## 包名走 body，一处都不许进 URL
 *
 * 作者钉死的（`design.md` 8.4）。这三条路由的包名全在 `{name}` 里，`request()` 的
 * 第一个参数是三个写死的字面量常量，没有一处模板串。
 *
 * 理由不是好看：包名是作者打的字，里面可以有空格、`#`、`?`、中文、emoji。拼进查询串
 * 就要编码一次、解码一次，而两端各有一套编码习惯；更糟的是它会出现在日志、referer、
 * 浏览器历史里——那几处都不是「一个名字」该待的地方。
 *
 * ## 三条路由的 `name` 是同一种东西
 *
 * **收作者打的字，回盘上的名字。** `POST /packages` 的 body 里那个 name 不带后缀
 * （作者打的），回的那个带（`巡夜录.navelstar`）；`GET /packages` 回的一串也带；
 * `POST /packages/select` 的 body 要的就是带后缀那一种。所以新建之后直接把回来的
 * 名字交给切换，中间不需要任何拼接——**不许在这一侧自己接 `.navelstar` 上去**，那
 * 是在猜后端的命名规则。屏幕上要怎么称呼它，交给 `packages/library.ts` 的
 * `displayPackageName`。
 */

export type PackageList = components["schemas"]["PackageListResponse"];
export type PackageName = components["schemas"]["PackageNameResponse"];
/** 书架上「打开示例书」的回包（EXP-BATCH46 第 2 条）：示例书的盘上名字（带后缀）、这一次是不是新造的。 */
export type SamplePackage = components["schemas"]["SamplePackageResponse"];
export type PackageSelection = components["schemas"]["PackageSelectionResponse"];
type PackageNameBody = Body<"create_package_route_packages_post">;

function isPackageList(value: unknown): value is PackageList {
  const packages = field(value, "packages");
  return Array.isArray(packages) && packages.every((one) => typeof one === "string");
}

function isPackageName(value: unknown): value is PackageName {
  return typeof field(value, "name") === "string";
}

function isSamplePackage(value: unknown): value is SamplePackage {
  return typeof field(value, "name") === "string" && typeof field(value, "created") === "boolean";
}

function isPackageSelection(value: unknown): value is PackageSelection {
  return (
    typeof field(value, "name") === "string" &&
    typeof field(value, "generation") === "number"
  );
}

/** 盘上有哪几部。名字带后缀，摆到屏幕上之前过一次 `displayPackageName`。 */
export async function listPackages(): Promise<Fetched<PackageList>> {
  const answered = await request("/packages", "GET");
  return checked(answered, isPackageList, "作品名单");
}

/**
 * 新建一部。`name` 是作者打的字，**不带后缀**。
 *
 * 这一侧只挡 `packageNameProblem` 那几条（空名、斜杠、点号开头、自己写了后缀）。
 * 重名、works root 建不出来、磁盘满一律等这条路由说话：400 和 422 的 `detail` 是
 * 英文内部话，**别原样甩给作者**，由 `library.ts` 换成人话。
 */
export async function createPackage(name: string): Promise<Fetched<PackageName>> {
  const body: PackageNameBody = { name };
  const answered = await request("/packages", "POST", body);
  return checked(answered, isPackageName, "新建作品");
}

/**
 * 书架上「打开示例书」（EXP-BATCH46 第 2 条，作者 12-08 批）：后端在作品文件夹里造一本《巡夜录》，已经有同名的就回那一本（不覆盖、不另造）。
 * 回来的名字照「新建作品」那样拿去 `selectPackage` 打开。作品文件夹找不到时后端同新建回 409 `works_root_missing`。
 */
export async function openSampleBook(): Promise<Fetched<SamplePackage>> {
  const answered = await request("/packages/sample", "POST");
  return checked(answered, isSamplePackage, "打开示例书");
}

/**
 * 换一部开。`name` 是**盘上的名字**（带后缀），从名单或者新建的回话里原样拿。
 *
 * 成功之后代次从**响应体**里换掉，这是 `client.ts` 之外唯一写它的地方，也是唯一
 * 该写的地方：这一刻「开着哪一部」真的变了，手上那个数当场作废。写晚一步——比如等
 * `reloadWork()` 回来再写——中间那个窗口里任何一笔写入都会带着旧代次撞 409。
 *
 * 失败时**不动**代次。切没切成是后端说了算，没切成就还是原来那一部，原来那个数还
 * 是对的。
 */
export async function selectPackage(name: string): Promise<Fetched<PackageSelection>> {
  const body: PackageNameBody = { name };
  const answered = await request("/packages/select", "POST", body);
  const selected = checked(answered, isPackageSelection, "切换作品");
  if (selected.ok) rememberPackageGeneration(selected.value.generation);
  return selected;
}

// ---------------------------------------------------------------------------
// 整书导出：一份纯文本，不是 JSON
// ---------------------------------------------------------------------------

/**
 * `GET /export/manuscript` 回来的东西。**`text/plain`，不是 JSON**——所以这一格
 * 里没有一个 `is…()` 守卫，也不该有：`checked()` 那套问的是「这个 JSON 的形状对
 * 不对」，而这条路上根本没有 JSON 可问。硬套一个只会得到一句「形状不对」的假话。
 */
export type ManuscriptArtifact = { blob: Blob; filename: string };

/**
 * 后端没说名字时用它。
 *
 * 和 `app.py` 里 `ascii_filename = "manuscript.txt"` 是同一个字符串——**故意的**。
 * 那条路由的 `Content-Disposition` 里摆了两个名字：ASCII 那半永远是这个常量（给
 * 读不懂 RFC 5987 的老浏览器兜底），`filename*` 那半才是作品名。所以「取不到名字」
 * 和「取到的是 manuscript.txt」在作者眼里是同一件事，两条路落在同一个字符串上不是
 * 巧合。
 */
const MANUSCRIPT_FALLBACK_FILENAME = "manuscript.txt";

/**
 * 从 `Content-Disposition` 的 **`filename*=UTF-8''…`** 那一半取名。
 *
 * 不复用上面那个 `filenameOf`：它读的是 ASCII 的 `filename="…"`，而这条路由的
 * ASCII 那半**按设计**就是 `manuscript.txt`，读它等于永远读不到作品名。
 *
 * 也**不拿前端手上的 `work.title` 去拼**。和 `fetchRestoreImpact` 那句「确认框里那
 * 本书的名字**只能**来自这里」是同一条规矩：屏幕上那个书名和后端刚刚渲染进这份字节
 * 里的那个书名是两份，作者改完名还没落盘、或者 `?package=` 指着另一个包的时候，拼出
 * 来的文件名会指着一部并不是这份字节的作品。名字只能来自送这份字节过来的那次回话。
 *
 * `decodeURIComponent` 会对半截的百分号抛（后端那边是 `quote()` 出来的，正常不会，
 * 但这份字节能不能存下来不该取决于一个头解得开解不开）——抛了就当没取到。
 */
function utf8FilenameOf(response: Response, fallback: string = MANUSCRIPT_FALLBACK_FILENAME): string {
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]?.trim();
  if (encoded === undefined || encoded === "") return fallback;
  try {
    const named = decodeURIComponent(encoded);
    return named === "" ? fallback : named;
  } catch {
    return fallback;
  }
}

/**
 * 整书导出。**不走 `request()`**：回来的是 `text/plain`，不是 JSON。
 *
 * 和 `exportPackage` 同一个形状，同一个理由——那两句「没有任何东西应答叫
 * unreachable」「非 2xx 怎么取名」两边都要，所以共用 `attempt` 与 `failureOf`。
 * 失败时后端回的仍然是 `{"error","detail"}`（`package_not_found` 404 /
 * `unsupported_schema` 409），那一半是 JSON，读得出来。
 */
export async function exportManuscriptText(
  query = "",
  fallbackFilename: string = MANUSCRIPT_FALLBACK_FILENAME,
): Promise<Fetched<ManuscriptArtifact>> {
  // `query` 是「导出整书」框里选的那几样（`manuscriptExport.ts` 的 `manuscriptExportQuery`）；缺省是空串，发的就是原来那一条。
  // Word / 每章一个文件回的是 docx / zip：名字照旧只认回话里的 `filename*`，取不到用框里那种格式的兜底名。
  const sent = await attempt(`/export/manuscript${query}`, { method: "GET" });
  if (!sent.ok) return sent;
  if (!sent.response.ok) return { ok: false, failure: await failureOf(sent.response) };
  return {
    ok: true,
    value: {
      blob: await sent.response.blob(),
      filename: utf8FilenameOf(sent.response, fallbackFilename),
    },
  };
}

// ---------------------------------------------------------------------------
// 数据迁移：一次导出 / 导入全部数据，换新版本用（作者 10-11）
// ---------------------------------------------------------------------------

/**
 * 四条路由都在 `/data-migration` 底下，管的是整个程序、不是开着的那一本：后端不看代次（同 `/packages`）。
 * 做法和口径在 `backend/data_migration.py` 头上；屏幕上说什么在 `packages/migration.ts`。
 */
export type DataImportSummary = components["schemas"]["DataImportSummary"];
export type DataImported = components["schemas"]["DataImported"];
export type DataExportPrepared = components["schemas"]["DataExportPrepared"];
export type DataArtifact = { blob: Blob; filename: string };

/** 后端没说名字时用它：和 `app.py` 那条路由 `Content-Disposition` 里 ASCII 的那半是同一个字符串。 */
const DATA_EXPORT_FALLBACK_FILENAME = "NavelStar-data.zip";

function isDataExportPrepared(value: unknown): value is DataExportPrepared {
  return typeof field(value, "token") === "string";
}

/**
 * 导出全部，两步（10-30）：先让后端打包（`POST`，回一个编号），再按编号取那份做好的 zip（同 `exportManuscriptText`：名字从
 * `filename*` 那半取，中文名）。取的那一下后端不再打包、不拿锁，两分钟里同一个编号重复取都是同一份：~~一条 GET 当场打包~~ 同一个
 * 地址被再 GET 一遍（浏览器重新验证、DevTools 补取响应体）就整份再打一遍、占着「同时只做一件」，作者紧跟着选文件被说「正在进行」。
 * 打包要一会儿，调用方先说「正在打包」。
 */
export async function exportAllData(): Promise<Fetched<DataArtifact>> {
  const prepared = checked(await request("/data-migration/export", "POST"), isDataExportPrepared, "数据迁移导出");
  if (!prepared.ok) return prepared;
  const sent = await attempt(`/data-migration/export/${encodeURIComponent(prepared.value.token)}`, { method: "GET" });
  if (!sent.ok) return sent;
  if (!sent.response.ok) return { ok: false, failure: await failureOf(sent.response) };
  return {
    ok: true,
    value: {
      blob: await sent.response.blob(),
      filename: utf8FilenameOf(sent.response, DATA_EXPORT_FALLBACK_FILENAME),
    },
  };
}

function isNamedFlag(value: unknown): boolean {
  return typeof field(value, "name") === "string" && typeof field(value, "replaces") === "boolean";
}

function isDataImportSummary(value: unknown): value is DataImportSummary {
  const books = field(value, "books");
  const skills = field(value, "skills");
  const warnings = field(value, "warnings");
  const version = field(value, "appVersion");
  const source = field(value, "source");
  return (
    typeof field(value, "token") === "string" &&
    (source === "export" || source === "dataFolder") &&
    (version === null || typeof version === "string") &&
    Array.isArray(books) &&
    books.every((book) => isNamedFlag(book) && typeof field(book, "title") === "string") &&
    typeof field(value, "hasSettings") === "boolean" &&
    typeof field(value, "profileCount") === "number" &&
    Array.isArray(skills) &&
    skills.every(isNamedFlag) &&
    Array.isArray(warnings) &&
    warnings.every((warning) => typeof warning === "string")
  );
}

function isDataImported(value: unknown): value is DataImported {
  return (
    typeof field(value, "books") === "number" &&
    typeof field(value, "backup") === "string" &&
    typeof field(value, "generation") === "number"
  );
}

/**
 * 导入第一步：把作者选的 zip 原样传上去（同 `importPackage`：直接是那个 `File`，不读进内存），后端解开、校验，回一份摘要。
 * **这一步什么都不动**；作者看过摘要点「导入」才走 `commitDataImport`，点「取消」走 `cancelDataImport`。
 */
export async function stageDataImport(payload: Blob): Promise<Fetched<DataImportSummary>> {
  const answered = await answeredOf(await attempt("/data-migration/import", { method: "POST", body: payload }));
  return checked(answered, isDataImportSummary, "数据迁移的摘要");
}

/**
 * 导入第二步。后端先把现在的数据另存一份、再换进去，关掉开着的那本书、代次加一。
 *
 * 成功之后代次从**响应体**里换掉（同 `selectPackage`，`client.ts` 头上那两处之外的第三处）：这一刻「开着哪一部」变了（一部都没开着），
 * 手上那个数当场作废。不换的话，选书页上接着存设置会带着旧代次撞 409。
 */
export async function commitDataImport(token: string): Promise<Fetched<DataImported>> {
  const answered = await request(`/data-migration/import/${encodeURIComponent(token)}`, "POST");
  const done = checked(answered, isDataImported, "数据迁移导入");
  if (done.ok) rememberPackageGeneration(done.value.generation);
  return done;
}

/** 第二步之前取消：后端把暂存清掉。已经不在了也算取消了。 */
export async function cancelDataImport(token: string): Promise<Fetched<{ cancelled: boolean }>> {
  const answered = await request(`/data-migration/import/${encodeURIComponent(token)}`, "DELETE");
  return checked(answered, (value): value is { cancelled: boolean } => field(value, "cancelled") === true, "取消导入");
}

// ---------------------------------------------------------------------------
// 作品与卷章
// ---------------------------------------------------------------------------

export type WorkPatchBody = Body<"patch_work_work_patch">;
export type StoryLineCreateBody = Body<"post_story_line_story_lines_post">;

/**
 * 起作品名。**一个字段，没有别的** —— `WorkPatch` 只有 `title`，所以这里不用
 * `Patch<>`：那个别名管的是「一次改哪几个字段」，而这条路由没有第二个字段可挑。
 */
export function patchWork(body: WorkPatchBody): Promise<WriteResult> {
  return send("/work", "PATCH", body);
}

export type LockToggleBody = Body<"post_lock_toggle_locks_toggle_post">;
type LockRefWire = components["schemas"]["LockRef"];

/** 点一下锁的回包：除了 revision，还有这一下之后全书的显式锁（`POST /locks/toggle`，层次多选那一套是后端算的，前端照它重画）。 */
export type LockToggleResult =
  | { ok: true; revision: number; locks: LockRefWire[] }
  | { ok: false; failure: WriteFailure };

/**
 * 点一下锁（作者 10-21「锁定」）。后端在一个事务里算完加谁减谁（`locks.toggled_locks`），回 `{revision, locks}`；前端不自己算，拿回来的
 * `locks` 整份换上（不用再读 `/work`）。回包少了 `locks`、形状不对算写入失败（同 `send` 少 revision）：照着一份对不上的锁重画，比报错更糟。
 */
export async function postLockToggle(body: LockToggleBody): Promise<LockToggleResult> {
  const answered = await request("/locks/toggle", "POST", body);
  if (!answered.ok) return answered;
  const revision = revisionOf(answered.payload);
  const locks = (answered.payload as { locks?: unknown }).locks;
  const shaped =
    Array.isArray(locks) &&
    locks.every(
      (one): one is LockRefWire =>
        typeof one === "object" && one !== null && typeof (one as LockRefWire).kind === "string" && typeof (one as LockRefWire).id === "string",
    );
  if (revision === null || !shaped) {
    return { ok: false, failure: { kind: "invalid_response", detail: "锁定的回包里没有 revision 或 locks。" } };
  }
  return { ok: true, revision, locks };
}

/**
 * 建一条故事线。`color` 是必填 —— 后端 `StoryLineCreate` 四个字段全是必填，
 * 少一个就是 422。第一条线的颜色取界面那组预设的第一个，不新造一套调色板
 * （`VariantAWrite.tsx` 的 `beatPresets`）。
 */
export function createStoryLine(
  body: StoryLineCreateBody,
): Promise<WriteResult> {
  return send("/story-lines", "POST", body);
}

export type StoryLinePatchBody = Patch<
  "patch_story_line_story_lines__line_id__patch",
  // `dropValues` 不是线上的一格，是这一次改模板「作者确认了一起清掉」的那一下（C2 B 步）。
  StoryLine & { dropValues: boolean }
>;
export type StoryLineOrderBody = Body<"put_story_line_order_story_lines_order_put">;

export type StoryLineFieldsImpact = components["schemas"]["StoryLineFieldsImpact"];

function isStoryLineFieldsImpact(value: unknown): value is StoryLineFieldsImpact {
  return typeof field(value, "nodes") === "number" && Array.isArray(field(value, "fields")) && Array.isArray(field(value, "options"));
}

/**
 * 把一条线的节点模板换成 `fields`，会清掉几个节点上的值（C2 B 步，删字段 / 删选项的确认框用；同分类那一套
 * `fetchCardCategoryFieldsImpact`）。数由后端算——字段 id 全书唯一，挪到别的线上、留着不显示的那一格也算；PATCH 照同一个数判要不要确认。
 * 只算不写。
 */
export async function fetchStoryLineFieldsImpact(
  lineId: string,
  fields: StoryLineFieldsImpactBody["fields"],
): Promise<Fetched<StoryLineFieldsImpact>> {
  const answered = await request(`/story-lines/${id(lineId)}/fields-impact`, "POST", { fields });
  return checked(answered, isStoryLineFieldsImpact, "字段删除预检");
}

export type StoryLineFieldsImpactBody = Body<"post_story_line_fields_impact_story_lines__line_id__fields_impact_post">;

/**
 * 改一条故事线：改名（采纳 / 撤回「故事线修改」）、作用描述、节点模板（C2 B 步）。后端 `StoryLinePatch` 收 `title` / `color` /
 * `description` / `fields` / `dropValues`，都可缺；`fields` 整份换，删掉的字段 / 选项在节点上有值又没带 `dropValues: true`，回 409
 * `field_values_would_drop`（先 `fetchStoryLineFieldsImpact` 问清几处、作者确认了再带）。键集合由 `contract.ts` 的
 * `_StoryLinePatchKeys` 钉着。
 */
export function updateStoryLine(
  lineId: string,
  body: StoryLinePatchBody,
): Promise<WriteResult> {
  return send(`/story-lines/${id(lineId)}`, "PATCH", body);
}

/** `PATCH /story-lines/{id}` 换节点模板那一笔（`fields`，可带 `dropValues`）：会清掉节点上的值又没带确认，回 409 带 `impact`（同 `patchCardCategoryFields`）。 */
export function patchStoryLineFields(lineId: string, body: StoryLinePatchBody): Promise<FieldsDropResult<StoryLineFieldsImpact>> {
  return patchFields(`/story-lines/${id(lineId)}`, body, isStoryLineFieldsImpact);
}

/**
 * 全书故事线的**完整**新顺序（采纳 / 撤回「故事线移动」）。服务端 `_set_order` 要每条线恰好出现一次，只发挪动的那一条
 * 是 422——同 `reorderPlanNodes` 头上那句：整组顺序，不是「挪到第几格」。
 */
export function reorderStoryLines(body: StoryLineOrderBody): Promise<WriteResult> {
  return send("/story-lines/order", "PUT", body);
}

export type ChapterCreateBody = Body<"post_chapter_chapters_post">;

/**
 * 建一章。
 *
 * **这个 body 一度是这份文件里唯一手写的一个**：`POST /chapters` 当时在前端那棵
 * 树的后端里还不存在（S0 是另一个人的段，见任务 `design.md §4.1`），而 `schema.ts`
 * 是从同一棵树的 FastAPI app 生成的，所以 `Body<"post_chapter_chapters_post">`
 * 那天解析不出来；契约先钉在 `design.md §4.1`，两边各自照它实现。
 *
 * 两棵树合到一起、`schema.ts` 重生成之后它有了，就按当初就地留下的话换了过来。
 * 手写那一版**钉不住后端**——后端改一个字段它不会红，这一点当时实测过一遍，记在
 * `research/mutation-red-green.md` 的「三、S5 集成」。现在钉住它的是
 * `contract.ts` 的 `_ChapterCreateBodyKeys` 与 `_ChapterFitsItsCreateBody`：
 * 别名本身跟着后端一起改名、永远不会红，键集合和值才是那道咬得动的守卫。
 */
export function createChapter(body: ChapterCreateBody): Promise<WriteResult> {
  return send("/chapters", "POST", body);
}

export type VolumeCreateBody = Body<"post_volume_volumes_post">;

/**
 * 建一卷（be `cbedb52`，作者 2026-09-12「+ 新增卷」）。三个字段全是必填：`id` 由前端生成，
 * 和建章一样。标题服务端去首尾空白、去完为空回 422，撞 id 回 409；`position` 大于卷数时服务端
 * **钳到末尾**——和建章那条拒绝越界不一样，但会话那一头照样发眼下的卷数，不靠这一下。
 * 键集合由 `contract.ts` 的 `_VolumeCreateBodyKeys` 钉着。
 */
export function createVolume(body: VolumeCreateBody): Promise<WriteResult> {
  return send("/volumes", "POST", body);
}

export type VolumePatchBody = Patch<"patch_volume_volumes__volume_id__patch", Volume>;
export type VolumeOrderBody = Body<"put_volume_order_volumes_order_put">;

/**
 * 给一卷改名（采纳 / 撤回「卷修改」；be fe-newkinds 那一步新开的路由）。服务端去首尾空白、去完为空回 422。
 * 键集合由 `contract.ts` 的 `_VolumePatchKeys` 钉着。
 */
export function updateVolume(
  volumeId: string,
  body: VolumePatchBody,
): Promise<WriteResult> {
  return send(`/volumes/${id(volumeId)}`, "PATCH", body);
}

/** 全书卷的**完整**新顺序（采纳 / 撤回「卷移动」），理由同 `reorderStoryLines`。 */
export function reorderVolumes(body: VolumeOrderBody): Promise<WriteResult> {
  return send("/volumes/order", "PUT", body);
}

/**
 * 给全书的参考资料排先后（H 单：采纳 / 撤回「参考资料移动」）。~~没有界面排资料，这一条没接~~（`PUT /materials/order` 原来在上面那张
 * 「没接的路由」表里）：H 单起 AI 能提「挪参考资料」，接上了。
 */
export type MaterialOrderBody = Body<"put_material_order_materials_order_put">;

export function reorderMaterials(body: MaterialOrderBody): Promise<WriteResult> {
  return send("/materials/order", "PUT", body);
}

/**
 * 删一卷。两条路，由 `merge` 分：
 *
 * - **不带**（采纳「卷删除」、撤回「卷新增」）：**只删空卷**。卷里还有章，服务端回 422 `constraint_violated`（外键会把那几章的卷置空、
 *   撞上卷外那一组的序号），所以判定那一层先问卷里有没有章，有就不给采纳 / 撤回。这一条的行为 09-30 一个字没动。
 * - **`merge: true`**（创作页侧栏卷那一行的 ×，作者 2026-09-30）：`?merge=1`，卷里的章在同一个事务里交给相邻那一卷——前面有卷接到它
 *   末尾，否则接到后面那一卷开头，前后都没有进「未分卷」、排在那几章前面。全书章序一格不变。本地那一份照同一条规矩摆
 *   （`model.ts` 的 `dissolveVolumeIn`，和服务端读同一张 `contracts/volume-dissolve-cases.json`）。
 *
 * 回包两条路都只有 `{revision}`，不是 `DeletionResult`：删掉的只有这一卷自己，章是挪了、不是删了，挪到哪儿这一端自己算得出来。
 */
export function deleteVolume(volumeId: string, option: { merge?: boolean } & TombstoneOption = {}): Promise<TombstonedWriteResult> {
  return sendTombstoned(withTombstone(`/volumes/${id(volumeId)}${option.merge === true ? "?merge=1" : ""}`, option), "DELETE", option);
}

export type ChapterPatchBody = Patch<
  "patch_chapter_chapters__chapter_id__patch",
  Chapter
>;

/**
 * 改一章的属性。今天后端 `ChapterPatch` 里只有 `title` 一个字段，所以这条路今天
 * 就是「改名」——键集合由 `contract.ts` 的 `_ChapterPatchKeys` 钉着，后端哪天加一
 * 格，红的是那一行，不是某个调用点。
 *
 * 地址是**章自己那一条**，和 `DELETE /chapters/{id}` 同一个：契约只嵌一层，且只在
 * 父级用来标识子集合时才嵌（同 `patchBeat` 头上那句）。
 *
 * `Chapter.title` 在领域模型里不可为空（`types.ts`），于是 `Patch<>` 把线上那个
 * `string | null` 收成 `string`：**`patchChapter(id, { title: null })` 编译不过**。
 * 后端 `update_chapter` 对空标题回的是 `PackageError`，那是底线；把它挡在类型上，
 * 才不必靠读回包才知道写错了。
 */
export function patchChapter(
  chapterId: string,
  body: ChapterPatchBody,
): Promise<WriteResult> {
  return send(`/chapters/${id(chapterId)}`, "PATCH", body);
}

export type ChapterLocationBody =
  Body<"put_chapter_location_chapters__chapter_id__location_put">;

/**
 * 挪一章：落到哪一卷（`null` = 卷外那一组）+ **那一组完整的新顺序**，含它自己。
 *
 * 今天唯一的调用点是采纳 / 撤回一条「挪章」提议（提议卡 S5）。形状和 `relocateTimeNode` 同一条
 * 道理：挪章可能跨组，不是纯重排——服务端 `relocate_chapter` 要求 `orderedSiblingIds` **恰好**是
 * 目标组里每一章各出现一次（`ordered sibling ids must be the complete target sibling group`），
 * 跨组时原来那一组由它自己压实。只发挪动的那一章过不了那道校验，也把「挪到第 N 位」这种中间
 * 状态放进了接口。
 */
export function relocateChapter(
  chapterId: string,
  body: ChapterLocationBody,
): Promise<WriteResult> {
  return send(`/chapters/${id(chapterId)}/location`, "PUT", body);
}

export type ChapterStatusesBody = Body<"put_chapter_statuses_chapters_status_put">;

/**
 * 改几章的状态（CHAPTERSTATE：草稿 / 定稿 / 已发布）：几章一起改是一笔，每一章各给一档（撤销时各回各的）。有一章不在 404、一章都不写。
 */
export function setChapterStatuses(body: ChapterStatusesBody): Promise<WriteResult> {
  return send("/chapters/status", "PUT", body);
}

export type ChapterSplitBody =
  Body<"post_chapter_split_chapters__chapter_id__split_post">;
export type ChapterStructureChange = components["schemas"]["ChapterStructureChange"];

/** `{revision, before, after}` 三个键，两侧都是逐键验过的 `ChapterStructure`（`manuscriptStructure.ts`）。 */
function isChapterStructureChange(value: unknown): value is ChapterStructureChange {
  return (
    isObject(value) &&
    Object.keys(value as object).length === 3 &&
    typeof field(value, "revision") === "number" &&
    isChapterStructure(field(value, "before")) &&
    isChapterStructure(field(value, "after"))
  );
}

/**
 * 拆一章：从 `offset`（UTF-16）切开，后半截成新的一章 `newChapterId`，排在它后面。今天唯一的调用点是采纳一条
 * 「拆章」提议（提议卡 S7）；`newChapterId` 是后端提议那一刻铸好的，不重铸。
 *
 * 回包的 `before` / `after` 是后端在同一个事务里从库里回读的两份结构，**采纳记录原样抄它们**，这一端不自己拼
 * （`design.md §6.1.4`）。所以回包逐键验：缺一组、行里多一个键少一个键都是 `invalid_response`，会话那一层据此
 * 不落地、不记采纳。
 */
export async function splitChapter(
  chapterId: string,
  body: ChapterSplitBody,
): Promise<Fetched<ChapterStructureChange>> {
  const answered = await request(`/chapters/${id(chapterId)}/split`, "POST", body);
  return checked(answered, isChapterStructureChange, "拆章");
}

export type ChapterSplitIntoNextBody = components["schemas"]["ChapterSplitIntoNextBody"];
export type ChapterSplitIntoNextChange = components["schemas"]["ChapterSplitIntoNextChange"];

/** `{revision, before, after}` 三个键，两侧都是逐键验过的 `ChapterPairStructure`（`manuscriptStructure.ts`）。 */
function isChapterSplitIntoNextChange(value: unknown): value is ChapterSplitIntoNextChange {
  return (
    isObject(value) &&
    Object.keys(value as object).length === 3 &&
    typeof field(value, "revision") === "number" &&
    isChapterPairStructure(field(value, "before")) &&
    isChapterPairStructure(field(value, "after"))
  );
}

/**
 * 拆分内容并入下一章（作者 11-12 拆章重做，be 82a1bbd `POST /chapters/{id}/split-into-next`）：`offset`（两段之间）后面那一截挪到全书顺序的下一章开头。
 * 拆在节拍中间时用 `newBeatId` 拆出「{名}（续）」（调用方每次都铸一个）。全书最后一章 409 `no_next_chapter`（「已是全书最后一章，没有下一章。」）；
 * 不在两段之间 422 `not_paragraph_start`。回包 `before` / `after` 是两章那一份（`ChapterPairStructure`），逐键验，理由同 `splitChapter`。
 */
export async function splitChapterIntoNext(chapterId: string, body: ChapterSplitIntoNextBody): Promise<Fetched<ChapterSplitIntoNextChange>> {
  const answered = await request(`/chapters/${id(chapterId)}/split-into-next`, "POST", body);
  return checked(answered, isChapterSplitIntoNextChange, "拆分内容并入下一章");
}

export type ChapterMergeBody = Body<"post_chapter_merge_chapters_merge_post">;

/**
 * 合并几章：`chapterIds` 按这一卷里的先后排好、相邻，正文照这个先后拼进 `keepChapterId`，其余几章删掉。今天唯一的调用点
 * 是采纳一条「合并章」提议（提议卡 S8）。回包同拆章（`ChapterStructureChange`，after 的参与者是 `[keepChapterId]`），
 * 验型也是同一个：理由同 `splitChapter`。
 */
export async function mergeChapters(body: ChapterMergeBody): Promise<Fetched<ChapterStructureChange>> {
  const answered = await request("/chapters/merge", "POST", body);
  return checked(answered, isChapterStructureChange, "合并章");
}

export type ChapterDeleteImpact = components["schemas"]["ChapterDeleteImpact"];
export type StoryLineDeleteImpact = components["schemas"]["StoryLineDeleteImpact"];

/**
 * 四个数一个都不能少，所以列成一张按 `ChapterDeleteImpact` 的键钉死的表：后端加
 * 一个数、改一个名、去掉一个，红在这一行的 `satisfies` 上，而不是让确认框上少一
 * 行字——少的那一行作者根本不知道它本来该在。
 */
const CHAPTER_IMPACT_COUNTS = {
  textRefs: true,
  planNodes: true,
  beats: true,
  threads: true,
} satisfies Record<keyof ChapterDeleteImpact, true>;

function isChapterDeleteImpact(value: unknown): value is ChapterDeleteImpact {
  return Object.keys(CHAPTER_IMPACT_COUNTS).every(
    (key) => typeof field(value, key) === "number",
  );
}

/**
 * 删一章之前，问一句「会带走多少东西」。
 *
 * **这四个数里有一个前端算不出来。** `textRefs` / `planNodes` / `beats` 都在
 * `work` 里，照 `timePointUsage` 的样子当场就能数；`threads`（协作脉络）不在——
 * 脉络存在协作那一侧，`CollabHistory.tsx` 拿它靠的是一次异步的 `loadThreadList()`。
 * 少的正是这一个数，而它恰恰是作者最需要先知道的那一个：删掉这一章，有几条谈过
 * 的话会失去它钉着的地方。所以这一条和删时刻那一条相反，必须真的往返一次（台账
 * 顶上 `GET /time-nodes/{id}/delete-impact` 那一行的反面）。
 *
 * 读不回来时**不许当成 0**：那是把一次「不知道」画成了「没事」。调用点照
 * `ExistenceHost.tsx` 的做法，仍然摆确认，在框里明说这次没能算出来。
 */
export type TodayWords = components["schemas"]["TodayWords"];

function isTodayWords(value: unknown): value is TodayWords {
  return (
    isObject(value) &&
    typeof field(value, "day") === "string" &&
    (field(value, "baseline") === null || typeof field(value, "baseline") === "number") &&
    typeof field(value, "total") === "number"
  );
}

/** 今天写了多少字的起点（CHAPTERSTATE 第 2 节，`GET /today-words`）：今天没改过这本书是 `baseline: null`。 */
export async function fetchTodayWords(): Promise<Fetched<TodayWords>> {
  return checked(await request("/today-words", "GET"), isTodayWords, "今日字数");
}

export async function fetchChapterDeleteImpact(
  chapterId: string,
): Promise<Fetched<ChapterDeleteImpact>> {
  const answered = await request(
    `/chapters/${id(chapterId)}/delete-impact`,
    "GET",
  );
  return checked(answered, isChapterDeleteImpact, "删章预检");
}

/** 批量删除里的一样（`POST /deletions/impact` / `POST /deletions` 的 `items`）。 */
export type DeletionRef = components["schemas"]["DeletionItem"];
/** 批量删除的影响面：按类合起来的数（后端去重，每样只数一次），批里已经不在的列在 `missing`。 */
export type BatchDeletionImpact = components["schemas"]["BatchDeletionImpactResponse"];

const DELETION_KINDS: ReadonlySet<string> = new Set(["storyLine", "planNode", "chapter", "timePoint", "relation", "concept", "material"]);
const isDeletionRef = (value: unknown): value is DeletionRef =>
  isRecord(value) && typeof value.kind === "string" && DELETION_KINDS.has(value.kind) && typeof value.id === "string";
const isBatchDeletionImpact = (value: unknown): value is BatchDeletionImpact =>
  isRecord(value) &&
  Array.isArray(value.sections) &&
  value.sections.every(
    (section) =>
      isRecord(section) &&
      typeof section.kind === "string" &&
      DELETION_KINDS.has(section.kind) &&
      typeof section.count === "number" &&
      isRecord(section.impact) &&
      Object.values(section.impact).every((count) => typeof count === "number"),
  ) &&
  Array.isArray(value.missing) &&
  value.missing.every(isDeletionRef);

/**
 * 一批删除的影响面（`POST /deletions/impact`，只读；BATCHDELETE 第 3 步，后端那一半已合 dc8e90d）。「全部应用」里一次删好几章 / 时间点时那一个框的数
 * 都读它：后端去重，一处对应正文钉在两章上只数一次、一条协作脉络只数一次、几棵时间子树同一刻只数一次；~~第 0 步前端照屏幕上那一份书自己数、协作脉络逐章问
 * 单章那个口子加起来~~。读不回来**不当成 0**，调用点在框里明说这次没能算出来（同 `fetchChapterDeleteImpact`）。
 */
export async function fetchDeletionImpact(items: readonly DeletionRef[]): Promise<Fetched<BatchDeletionImpact>> {
  const answered = await request("/deletions/impact", "POST", { items: [...items] });
  return checked(answered, isBatchDeletionImpact, "删除影响面");
}

/**
 * 删一章。回包里的 `deleted` 只有这一章自己（卷不动、别的章只是重新编号），
 * `cleared` 是跟着一起没了的两组行：`text_ref` 被后端显式删掉，`beat` 靠
 * `ON DELETE CASCADE` 跟着走。两组都要拿回来和这一端乐观清掉的那一份对账。
 *
 * `tombstone` 是采纳一条「删章」提议那条路要的（提议卡 S6）：后端把整章连节拍、引用记成墓碑，
 * 撤回靠它复原。作者自己在章上点删除、撤回一条「新添一章」都不要。
 */
export function deleteChapter(
  chapterId: string,
  option: TombstoneOption = {},
): Promise<ChapterCascadeResult> {
  return sendDeletion(
    `/chapters/${id(chapterId)}${tombstoneQuery(option)}`,
    chapterClearedOf,
    option.tombstone === true,
  );
}

const STORY_LINE_IMPACT_COUNTS = {
  textRefs: true,
  planNodes: true,
} satisfies Record<keyof StoryLineDeleteImpact, true>;

function isStoryLineDeleteImpact(value: unknown): value is StoryLineDeleteImpact {
  return Object.keys(STORY_LINE_IMPACT_COUNTS).every(
    (key) => typeof field(value, key) === "number",
  );
}

/**
 * 删一条故事线之前，问一句「会带走多少东西」。
 *
 * 后端 `story_line_delete_impact`（`backend/plan.py`）数的是这条线底下的
 * `plan_node`，和挂在这些节点上的 `text_ref`——`story_line → plan_node →
 * text_ref` 两级 `ON DELETE CASCADE`。
 *
 * 为什么还要真的往返一次？两个数这一端其实都数得出来。因为「能数」和「该由谁
 * 数」是两回事：级联到哪一步为止是后端那两条外键说了算，这一端自己数一遍就是把同
 * 一条规矩抄成了两份，日后后端加一级级联，屏幕上的数不会红、只会悄悄少。同
 * `fetchChapterDeleteImpact`：读不回来传 `null` 下去，界面明说这次没算出来。
 */
export async function fetchStoryLineDeleteImpact(
  lineId: string,
): Promise<Fetched<StoryLineDeleteImpact>> {
  const answered = await request(
    `/story-lines/${id(lineId)}/delete-impact`,
    "GET",
  );
  return checked(answered, isStoryLineDeleteImpact, "删线预检");
}

/**
 * 删一条故事线。回包里的 `deleted` 是**这条线加上跟着走的每一个计划节点、每一处
 * 对应正文**（后端 `delete_story_line` 显式列出来的那三段），所以对账拿的是这一份
 * 完整清单，不是「线自己一个 id」——只比线，级联到哪一步永远看不出来。没有
 * `cleared` 那本账：这一条删掉的是行本身，不是把别人身上的指向抹平。
 */
export function deleteStoryLine(lineId: string, option: TombstoneOption = {}): Promise<DeletionResult> {
  return sendDeletion(`/story-lines/${id(lineId)}${tombstoneQuery(option)}`, undefined, option.tombstone === true);
}

// ---------------------------------------------------------------------------
// 正文与节拍
// ---------------------------------------------------------------------------

export type ChapterTextBody = Body<"put_chapter_text_chapters__chapter_id__text_put">;
export type BeatCreateBody = Body<"post_beat_chapters__chapter_id__beats_post">;
export type BeatPatchBody = Patch<"patch_beat_beats__beat_id__patch", Beat>;
export type BeatRangesBody =
  Body<"put_beat_ranges_chapters__chapter_id__beat_ranges_put">;

/**
 * The whole chapter text, every time. `wordCount` and `version` come back
 * derived on the next read; neither is sent, and neither is echoed here.
 */
export function saveChapterText(
  chapterId: string,
  body: ChapterTextBody,
): Promise<WriteResult> {
  return send(`/chapters/${id(chapterId)}/text`, "PUT", body);
}

export type VolumeOutlineBody =
  Body<"put_volume_outline_volumes__volume_id__outline_put">;
export type ChapterOutlineBody =
  Body<"put_chapter_outline_chapters__chapter_id__outline_put">;

/**
 * 卷纲 / 章纲，整段每次。
 *
 * **章纲这一条故意不推 `chapter.version`**（后端 `save_outline` 只 `UPDATE …
 * SET outline = ?` 加一次 `_bump_revision`，对照 `save_chapter_text` 的
 * `SET text = ?, version = version + 1`）：`version` 是正文的版本，纲目是另一件
 * 事，让它跟着涨会把「正文变过几次」这句话变成假的。所以本地写完也不许把
 * `version` 加一。
 */
export function saveVolumeOutline(
  volumeId: string,
  body: VolumeOutlineBody,
): Promise<WriteResult> {
  return send(`/volumes/${id(volumeId)}/outline`, "PUT", body);
}

export function saveChapterOutline(
  chapterId: string,
  body: ChapterOutlineBody,
): Promise<WriteResult> {
  return send(`/chapters/${id(chapterId)}/outline`, "PUT", body);
}

export function createBeat(
  chapterId: string,
  body: BeatCreateBody,
): Promise<WriteResult> {
  return send(`/chapters/${id(chapterId)}/beats`, "POST", body);
}

/**
 * A beat lives under its chapter but is addressed by its own id — the contract
 * nests one level and only to name a collection, never `/chapters/{c}/beats/{b}`.
 */
export function patchBeat(
  beatId: string,
  body: BeatPatchBody,
): Promise<WriteResult> {
  return send(`/beats/${id(beatId)}`, "PATCH", body);
}

/**
 * 删一个节拍。两个调用点：撤回一条「新添节拍」（提议卡 S4，**不带墓碑**——撤回一条新增以后没有人
 * 会去复原它），和采纳一条「删节拍」（S6，带 `?tombstone=1`，撤回靠那张墓碑复原）。
 *
 * A beat has no dependents the server clears with it (`delete_beat` leaves text
 * refs alone), so its `deleted` is always the one id the caller already removed
 * — nothing to reconcile. It still goes through `sendDeletion` rather than
 * narrowing to `revision`: that is where `tombstoneId` is read, and one route
 * with two readers is two places that can disagree about what came back.
 */
export function deleteBeat(
  beatId: string,
  option: TombstoneOption = {},
): Promise<DeletionResult> {
  return sendDeletion(
    `/beats/${id(beatId)}${tombstoneQuery(option)}`,
    undefined,
    option.tombstone === true,
  );
}

export type BeatOrderBody =
  Body<"put_beat_order_chapters__chapter_id__beats_order_put">;

/**
 * 一章里节拍的完整新顺序。今天唯一的调用点是采纳 / 撤回一条「挪节拍」提议（提议卡 S5）。
 *
 * **`beatIds` 必须恰好是本章全部节拍**（`reorder_beats`：`beat order must contain exactly the
 * chapter beats`），所以请求体由调用方从当前作品现拼，不从提议里抄——提议那一刻的顺序、或者只有
 * 挪动的那一个，都过不了那道校验。和 `putBeatRanges` 同一个理由：整组一次，重放是幂等的。
 */
export function reorderBeats(
  chapterId: string,
  body: BeatOrderBody,
): Promise<WriteResult> {
  return send(`/chapters/${id(chapterId)}/beats/order`, "PUT", body);
}

export type BeatSplitBody = Body<"post_beat_split_beats__beat_id__split_post">;
export type BeatStructureChange = components["schemas"]["BeatStructureChange"];

/** 同 `isChapterStructureChange`，两侧是 `BeatStructure`。 */
function isBeatStructureChange(value: unknown): value is BeatStructureChange {
  return (
    isObject(value) &&
    Object.keys(value as object).length === 3 &&
    typeof field(value, "revision") === "number" &&
    isBeatStructure(field(value, "before")) &&
    isBeatStructure(field(value, "after"))
  );
}

/**
 * 拆一个节拍：从 `offset` 切开，后半截成新节拍 `newBeatId`，排在它后面。今天唯一的调用点是采纳一条「拆节拍」提议
 * （提议卡 S7）。回包验型的理由同 `splitChapter`。
 */
export async function splitBeat(
  beatId: string,
  body: BeatSplitBody,
): Promise<Fetched<BeatStructureChange>> {
  const answered = await request(`/beats/${id(beatId)}/split`, "POST", body);
  return checked(answered, isBeatStructureChange, "拆节拍");
}

export type BeatMergeBody = Body<"post_beat_merge_beats_merge_post">;

/**
 * 合并几个节拍：`beatIds` 按本章先后排好、相邻、都有范围，范围并成 `[第一个起点, 最后一个终点)` 落到 `keepBeatId` 上，其余
 * 几个删掉。今天唯一的调用点是采纳一条「合并节拍」提议（提议卡 S8）。回包验型同 `splitBeat`。
 */
export async function mergeBeats(body: BeatMergeBody): Promise<Fetched<BeatStructureChange>> {
  const answered = await request("/beats/merge", "POST", body);
  return checked(answered, isBeatStructureChange, "合并节拍");
}

/**
 * Every range in the chapter, in one transaction — never one `PATCH` per beat.
 *
 * The server validates a new range against the ranges its siblings currently
 * hold (`backend/manuscript.py` `_validate_no_overlap`), so sending a group one
 * at a time walks through states the batch never has. Dragging the boundary
 * between `A[0,10]` and `B[10,20]` rightwards to 14 means `A[0,14]` overlaps
 * the stored `B[10,20]` if A goes first; dragging leftwards inverts which order
 * works. **No fixed per-beat order is right in both directions** — and the bug
 * only shows on one drag direction, which is exactly the shape that survives a
 * review. `update_beat_ranges` writes the whole batch before it validates, so
 * the intermediate state never exists (task design 3.1B, approved 2026-08-26).
 *
 * The body must name **every** beat in the chapter, not just the moved ones:
 * the handler rejects a set that is not exactly the chapter's beats, which is
 * what makes a replay of this request idempotent rather than partial.
 */
export function putBeatRanges(
  chapterId: string,
  body: BeatRangesBody,
): Promise<WriteResult> {
  return send(`/chapters/${id(chapterId)}/beat-ranges`, "PUT", body);
}

// ---------------------------------------------------------------------------
// 故事计划
// ---------------------------------------------------------------------------

export type PlanNodeCreateBody = Body<"post_plan_node_plan_nodes_post">;
export type PlanNodePatchBody = Patch<
  "patch_plan_node_plan_nodes__node_id__patch",
  PlanNode
>;
export type PlanNodeOrderBody =
  Body<"put_node_order_story_lines__line_id__node_order_put">;
export type TextRefCreateBody =
  Body<"post_text_ref_plan_nodes__node_id__text_refs_post">;
export type TextRefPatchBody = Patch<
  "patch_text_ref_text_refs__ref_id__patch",
  TextRef
>;

/**
 * The body has no `textRefs`, and that is the contract's own emphasis: a new
 * node has no 对应正文, and one that did would still have to build each ref
 * through its own route. A server that accepted the key silently would hand
 * the client a 200 for something it never stored.
 */
export function createPlanNode(
  body: PlanNodeCreateBody,
): Promise<WriteResult> {
  return send("/plan-nodes", "POST", body);
}

export function patchPlanNode(
  nodeId: string,
  body: PlanNodePatchBody,
): Promise<WriteResult> {
  return send(`/plan-nodes/${id(nodeId)}`, "PATCH", body);
}

/** Takes the whole subtree with it; `deleted` is how far it actually reached. */
export function deletePlanNode(
  nodeId: string,
  option: TombstoneOption = {},
): Promise<DeletionResult> {
  return sendDeletion(
    `/plan-nodes/${id(nodeId)}${tombstoneQuery(option)}`,
    undefined,
    option.tombstone === true,
  );
}

/**
 * The complete new order of one parent's children, never "move to slot N" —
 * that is what makes a replay idempotent and keeps the half-applied states a
 * `position` unique constraint would reject out of the interface entirely.
 *
 * It hangs off the line rather than the parent node because a root-level node's
 * `parentId` is `null` and cannot appear in a path; carrying it in the body
 * covers root and non-root with one route.
 */
export function reorderPlanNodes(
  lineId: string,
  body: PlanNodeOrderBody,
): Promise<WriteResult> {
  return send(`/story-lines/${id(lineId)}/node-order`, "PUT", body);
}

/**
 * 把一个节点**连同整棵子树**挪到 `lineId` 那条线、`parentId` 底下（`null` = 顶层），排在兄弟 `afterId` 后面（`null` = 排第一个）；
 * 换线时子孙一起换线，两边那一组兄弟的次序后端重排成连续的。大纲上的缩进、提级、拖动（换上级 / 换线）都走它（作者 10-06，大纲转
 * 正式版）；同一组兄弟里换先后照旧走 `reorderPlanNodes`。
 *
 * 拒绝（`backend/plan.py` 的 `move_plan_node`）：节点 / 线不存在 404；上级不在这条线上、挪进自己或子孙、`afterId` 不是新那一组的
 * 兄弟 422。三种都是普通的写失败：界面回到挪之前、说一句人话（写入链的回滚）。
 */
export type PlanNodeMoveBody = Body<"post_plan_node_move_plan_nodes__node_id__move_post">;

export function movePlanNode(
  nodeId: string,
  body: PlanNodeMoveBody,
): Promise<WriteResult> {
  return send(`/plan-nodes/${id(nodeId)}/move`, "POST", body);
}

/**
 * 照一张墓碑原样复原：作者在大纲上删了节点又按 ⌘Z（`deletePlanNode`），在设定页删了概念卡又按 ⌘Z（`deleteConcept`，连带删掉的关系卡一起回来；
 * EXP-BATCH4 单 20 · B7）。删的时候带 `?tombstone=1` 拿到墓碑 id，复原就交这个 id，不带请求体。成功回 revision；墓碑不在是 404；409 四种，
 * `error` 分得开、`detail` 都是人话：`already_restored`（复原过了）、`already_modified`（删掉之后那一块又被动过，复原不了原样）、
 * `unsupported_kind`（不是计划节点、概念卡那两种）、`adopted_proposal`（采纳 AI 提议时删的，到那张提议卡上撤回）。
 *
 * 和提议卡撤回那条（`restoreRemovedChange`，`/change-items/{id}/restore-removed`）是同一份后端复原，只是不经过提议卡。只交作者
 * 自己删的那一笔拿到的墓碑：AI 提议卡上的墓碑归那张卡撤回，从这里复原会绕过它（卡上照旧写着「已采纳」）——后端也拦（`adopted_proposal`）。
 */
export function restoreTombstone(tombstoneId: string): Promise<WriteResult> {
  return send(`/tombstones/${id(tombstoneId)}/restore`, "POST");
}

/** 作者自己多选删的一批（`POST /deletions` 的回包，BATCHDELETE 第 4 步）。 */
export type BatchDeletion = components["schemas"]["BatchDeletionResponse"];
/** 整批拿回的回包（`POST /deletions/{batchId}/restore`）。 */
export type BatchDeletionRestore = components["schemas"]["BatchDeletionRestoreResponse"];

const isIdLists = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  Object.values(value).every((ids) => Array.isArray(ids) && ids.every((one) => typeof one === "string"));
const isBatchDeletion = (value: unknown): value is BatchDeletion =>
  typeof field(value, "revision") === "number" &&
  typeof field(value, "batchId") === "string" &&
  isIdLists(field(value, "deleted")) &&
  isIdLists(field(value, "cleared")) &&
  Array.isArray(field(value, "skipped"));
const isBatchDeletionRestore = (value: unknown): value is BatchDeletionRestore =>
  typeof field(value, "revision") === "number" && typeof field(value, "batchId") === "string" && Array.isArray(field(value, "restored"));

/**
 * 作者自己多选删的一批，一个事务删完（`POST /deletions`，BATCHDELETE 第 4 步；后端 dc8e90d，`worker-out/batch-delete/report-be.md`「给 fe 的接口说明」）：
 * 一个字不写的两种——409 `changed`（批里有一样已经不在了，`detail` 一句人话）、别的失败照常。成了回 `batchId`，撤回整批拿回交它（`restoreDeletionBatch`）。
 * 锁、只读锁定不拦这一路（锁只管 AI，同单个删除）。删完由调用方整份重读（同撤回删除）。
 */
export async function deleteBatch(items: readonly { kind: string; id: string }[]): Promise<Fetched<BatchDeletion>> {
  const answered = await request("/deletions", "POST", { items: items.map((item) => ({ kind: item.kind, id: item.id })) });
  return checked(answered, isBatchDeletion, "批量删除");
}

/** 整批拿回没成：`itemTitle` 是对不上的那一样删之前的名字（409 `already_modified` 才有，认不出是空串、没有是 `null`），前端拼「撤回删除失败：〈名字〉〈原因〉」。 */
export type BatchRestoreFailed = { ok: false; failure: WriteFailure; itemTitle: string | null };

/**
 * 整批拿回（`POST /deletions/{batchId}/restore`）：倒着逐块、一个事务，哪一块对不上整批一个字不写。409 三种：`already_restored`（撤回过了）、`already_modified`
 * （`detail` 只放原因句，CONTROL 11-12；`item.title` 是哪一样）；404 没有这一批。`item` 不在 `WriteFailure` 里（那里只有 `error` / `detail`），所以这一条另读一份回包。
 */
export async function restoreDeletionBatch(batchId: string): Promise<{ ok: true; value: BatchDeletionRestore } | BatchRestoreFailed> {
  const sent = await attempt(`/deletions/${id(batchId)}/restore`, { method: "POST" });
  let itemTitle: string | null = null;
  if (sent.ok && !sent.response.ok) {
    const payload: unknown = await sent.response
      .clone()
      .json()
      .catch(() => null);
    const title = field(field(payload, "item"), "title");
    itemTitle = typeof title === "string" ? title : null;
  }
  const answered = checked(await answeredOf(sent), isBatchDeletionRestore, "撤回删除");
  return answered.ok ? answered : { ...answered, itemTitle };
}

export function createTextRef(
  nodeId: string,
  body: TextRefCreateBody,
): Promise<WriteResult> {
  return send(`/plan-nodes/${id(nodeId)}/text-refs`, "POST", body);
}

export function patchTextRef(
  refId: string,
  body: TextRefPatchBody,
): Promise<WriteResult> {
  return send(`/text-refs/${id(refId)}`, "PATCH", body);
}

/**
 * 删一段对应正文。`tombstone`：采纳「删对应正文」那一笔要（撤回照墓碑原样、原 id 放回原位，同 `deletePlanNode`）；作者自己
 * 删不要，回包里也就没有 `tombstoneId` 那一格。
 */
export function deleteTextRef(refId: string, option: TombstoneOption = {}): Promise<DeletionResult> {
  return sendDeletion(`/text-refs/${id(refId)}${tombstoneQuery(option)}`, undefined, option.tombstone === true);
}

// ---------------------------------------------------------------------------
// 时间轴
// ---------------------------------------------------------------------------

export type TimeNodeCreateBody = Body<"post_time_node_time_nodes_post">;
export type TimeNodePatchBody = Patch<
  "patch_time_node_time_nodes__node_id__patch",
  TimeNode
>;
export type TimeNodeLocationBody =
  Body<"put_time_node_location_time_nodes__node_id__location_put">;

export function createTimeNode(
  body: TimeNodeCreateBody,
): Promise<WriteResult> {
  return send("/time-nodes", "POST", body);
}

/**
 * Title and description only. Moving a node is `relocateTimeNode`, and the
 * split is deliberate: a patch that could also change `parentId` would let a
 * move land as a reparent with no sibling order, which is precisely the
 * half-applied state the order-shaped routes exist to prevent.
 */
export function patchTimeNode(
  nodeId: string,
  body: TimeNodePatchBody,
): Promise<WriteResult> {
  return send(`/time-nodes/${id(nodeId)}`, "PATCH", body);
}

/**
 * A move crosses parents, so it is not a pure reorder: the target parent and
 * that parent's complete new sibling order travel together, which keeps it
 * idempotent all the same.
 */
export async function relocateTimeNode(
  nodeId: string,
  body: TimeNodeLocationBody,
): Promise<TimeMoveResult> {
  const path = `/time-nodes/${id(nodeId)}/location`;
  const sent = await attempt(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  /*
    409 `card_existence_inverts`（合同 `contracts/structure-ops.json` 的 `timeMove.refusal`，EXP-BATCH3 单 10 · T6）：会颠倒的卡没被 `confirmInverted`
    全盖住，书一个字没动。回包里 `cards` 点名那几张——会话那一层照它再问作者一次（问完 impact 到挪之间别处改了）。别的回话照 `send` 那一套认。
  */
  if (sent.ok && sent.response.status === 409) {
    const payload: unknown = await sent.response.clone().json().catch(() => null);
    const cards = isRecord(payload) && payload.error === TIME_MOVE_INVERTS ? invertedCardsOf(payload.cards) : null;
    if (cards !== null) {
      return {
        ok: false,
        failure: { kind: TIME_MOVE_INVERTS, detail: stringField(payload, "detail") ?? "" },
        inverted: cards,
      };
    }
  }
  const answered = await answeredOf(sent);
  if (!answered.ok) return answered;
  const revision = revisionOf(answered.payload);
  if (revision === null) {
    return { ok: false, failure: { kind: "invalid_response", detail: "写入响应里没有 revision。" } };
  }
  return { ok: true, revision };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 挪了以后在场区间会颠倒的一张卡（合同 `timeMove.impact.card`）：`title` 是屏幕上的名字（关系卡「A → B」/「A — B」）。 */
export type InvertedCard = components["schemas"]["InvertedCard"];

/** 挪时间点被拒那一种 409 的 `error`（合同 `timeMove.refusal.error`）。 */
export const TIME_MOVE_INVERTS = "card_existence_inverts";

/** 挪时间点那一笔的回话：多一种「会颠倒、没全确认」，带着回包点名的那几张卡。 */
export type TimeMoveResult = WriteResult | { ok: false; failure: WriteFailure; inverted: readonly InvertedCard[] };

function invertedCardOf(value: unknown): InvertedCard | null {
  if (!isRecord(value)) return null;
  const { kind, id: cardId, title } = value;
  if ((kind !== "concept" && kind !== "relation") || typeof cardId !== "string" || typeof title !== "string") return null;
  return { kind, id: cardId, title };
}

function invertedCardsOf(value: unknown): InvertedCard[] | null {
  if (!Array.isArray(value)) return null;
  const cards = value.map(invertedCardOf);
  return cards.every((card): card is InvertedCard => card !== null) ? cards : null;
}

/**
 * 照这一份最终先后挪了以后，在场区间会颠倒的那几张卡（`GET /time-nodes/{id}/location-impact`，合同 `timeMove.impact`）：只问、不写。
 * 参数同 `PUT …/location` 体里那两格：`parentId` 不带 = 最上层，`orderedSiblingIds` 重复带（`?orderedSiblingIds=a&orderedSiblingIds=b`）。
 */
export async function fetchTimeMoveImpact(
  nodeId: string,
  place: { parentId: string | null; orderedSiblingIds: readonly string[] },
): Promise<Fetched<readonly InvertedCard[]>> {
  const query = new URLSearchParams();
  if (place.parentId !== null) query.set("parentId", place.parentId);
  for (const sibling of place.orderedSiblingIds) query.append("orderedSiblingIds", sibling);
  const suffix = query.toString();
  const answered = await request(`/time-nodes/${id(nodeId)}/location-impact${suffix === "" ? "" : `?${suffix}`}`, "GET");
  if (!answered.ok) return answered;
  const cards = isRecord(answered.payload) ? invertedCardsOf(answered.payload.invertedCards) : null;
  if (cards === null) return { ok: false, failure: { kind: "invalid_response", detail: "挪时间点预检的响应形状不对。" } };
  return { ok: true, value: cards };
}

/**
 * Its own route rather than a flag on DELETE (`08-14` PRD:154). Dissolving
 * removes the grouping only: the moments inside rise to the parent in place,
 * and no snapshot or reference is touched. Nothing is deleted, so nothing comes
 * back but the revision.
 */
export function dissolveTimeNode(nodeId: string, option: TombstoneOption = {}): Promise<TombstonedWriteResult> {
  return sendTombstoned(`/time-nodes/${id(nodeId)}/dissolve${tombstoneQuery(option)}`, "POST", option);
}

/**
 * 解散的反操作（H 单：撤回「时间分组解散」）：在 `parentId` 底下第 `position` 格照原来的 id、名字、说明把分组建回来，再把 `childIds` 按这个
 * 先后放回它里面——后端一个事务做完。前提（那个 id 空着、那几个现在从那一格起连着、先后没变）不满足回 409 `regroup_mismatch`，一笔不写。
 */
export type TimeNodeRegroupBody = Body<"post_time_node_regroup_time_nodes__node_id__regroup_post">;

export function regroupTimeNode(nodeId: string, body: TimeNodeRegroupBody): Promise<WriteResult> {
  return send(`/time-nodes/${id(nodeId)}/regroup`, "POST", body);
}

/**
 * The one delete that reaches past its own subtree. `deleted` accounts for the
 * moments themselves; `cleared` accounts for the rows that survive with a
 * reference blanked — plan nodes, 对应正文, chapters pinned to the moment, card
 * snapshots. The client clears the same six things optimistically, so both
 * lists are there to be compared against what it already did.
 */
export function deleteTimeNode(
  nodeId: string,
  option: TombstoneOption = {},
): Promise<CascadeResult> {
  return sendDeletion(
    `/time-nodes/${id(nodeId)}${tombstoneQuery(option)}`,
    clearedOf,
    option.tombstone === true,
  );
}

// ---------------------------------------------------------------------------
// 变更清单
// ---------------------------------------------------------------------------

export type ChangeSetView = components["schemas"]["ChangeSetView"];
export type ChangeItemView = components["schemas"]["ChangeItemView"];
export type ChangeStatus = ChangeItemView["status"];
export type ChangeStatusBody = components["schemas"]["ChangeStatusBody"];
export type ChangePayloadBody = components["schemas"]["ChangePayloadBody"];

/**
 * 回包里认得的条目状态。同从前的 `HISTORY_SOURCES`（~~历史版本的 source 清单~~，11-12 起那边放行任意字符串）：这是运行时的判别，漏一种，清单里只要有一条那种状态，整份就读不回来。
 */
const CHANGE_STATUSES: readonly ChangeStatus[] = [
  "pending",
  "adopted",
  "rejected",
  "superseded",
  "stale",
  "reverted",
];

function isObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isChangeSetView(value: unknown): value is ChangeSetView {
  const items = field(value, "items");
  return (
    (items == null || (Array.isArray(items) && items.every((item) =>
      isChangeItemView(item) && item.setId === field(value, "id") &&
      (field(item, "batchId") === null || typeof field(item, "batchId") === "string") &&
      typeof field(item, "batchSize") === "number"
    ))) &&
    typeof field(value, "id") === "string" &&
    typeof field(value, "threadId") === "string" &&
    typeof field(value, "roundId") === "string" &&
    typeof field(value, "createdAt") === "string" &&
    CHANGE_STATUSES.includes(field(value, "status") as ChangeStatus)
  );
}

/**
 * 逐字段查，`target` / `payload` / `base` 只查到「是个对象」为止。
 *
 * 里面装什么由 `kind` 决定，四种 kind 的键名互不相同（`plan.node.body` 的 payload
 * 键是 `description`，base 键是 `body`）。这一层认下去就等于把判定逻辑抄一份到传输层；
 * 那件事归 `changeList.ts` 的纯函数，它对着不认识的形状会走「这一条我暂时不认识」。
 */
export function isChangeItemView(value: unknown): value is ChangeItemView {
  return (
    typeof field(value, "id") === "string" &&
    typeof field(value, "setId") === "string" &&
    typeof field(value, "position") === "number" &&
    typeof field(value, "kind") === "string" &&
    isObject(field(value, "target")) &&
    isObject(field(value, "payload")) &&
    typeof field(value, "rationale") === "string" &&
    isObject(field(value, "base")) &&
    typeof field(value, "variantGroup") === "string" &&
    typeof field(value, "variantIndex") === "number" &&
    typeof field(value, "editedByAuthor") === "boolean" &&
    CHANGE_STATUSES.includes(field(value, "status") as ChangeStatus) &&
    // 第几版（作者 10-28「新版本与旧版本是并行的……改名叫版本1、版本2」；be 514bda6 起每一条都带）：这一家最早那一版的 id、1 起的号。
    // 前端认「哪几条是同一家的几个版本」只认这两格（`versionFamilies.ts`），~~顺着 `derivedFromItemId` 自己认亲~~。
    typeof field(value, "versionRootId") === "string" &&
    typeof field(value, "versionNumber") === "number"
  );
}

/**
 * 一个 thread 提过的所有清单。`threadId` 是必给的——面板永远只看当前这一根线。
 *
 * `includeDeleted`（EXP-BATCH15 单 35，合同 `contracts/collab-manage.json` 的 `includeDeleted`）：连已删除那几轮（单删的、整条删的）提的清单一起要，
 * 每一组的 `deleted` 标着它在不在已删除里。只有「协作对话管理」带；不带（缺省）同协作栏那一份，后端不给已删除的。
 */
export async function listChangeSets(
  threadId: string,
  includeDeleted = false,
  includeItems = false,
): Promise<Fetched<ChangeSetView[]>> {
  const query = `threadId=${id(threadId)}${includeDeleted ? "&includeDeleted=true" : ""}${includeItems ? "&includeItems=true" : ""}`;
  const answered = await request(`/change-sets?${query}`, "GET");
  return checked(
    answered,
    (value): value is ChangeSetView[] =>
      Array.isArray(value) && value.every(isChangeSetView),
    "变更清单列表",
  );
}

/** 一个清单里的条目。`includeDeleted` 同 `listChangeSets`：已删除那几轮里的那一组也要（不带的话后端回不给）。 */
export async function listChangeItems(
  setId: string,
  includeDeleted = false,
): Promise<Fetched<ChangeItemView[]>> {
  const answered = await request(`/change-sets/${id(setId)}/items${includeDeleted ? "?includeDeleted=true" : ""}`, "GET");
  return checked(
    answered,
    (value): value is ChangeItemView[] =>
      Array.isArray(value) && value.every(isChangeItemView),
    "变更清单条目",
  );
}

/**
 * 全书所有变更集——**不带** `threadId`。
 *
 * 只有历史里那几颗小红点要它：条目只带 `setId`，「这一条归哪一条对话」得拿全书的变更集
 * 对过去（`agent/awaiting.ts`）。面板那一头照旧只看当前这一根线（`listChangeSets`）。
 */
export async function listAllChangeSets(): Promise<Fetched<ChangeSetView[]>> {
  const answered = await request(`/change-sets`, "GET");
  return checked(
    answered,
    (value): value is ChangeSetView[] =>
      Array.isArray(value) && value.every(isChangeSetView),
    "全书变更清单列表",
  );
}

/**
 * 全书所有变更条目（`GET /change-items`，be 128-BE 那条只读路由）——**不带 `status`**。
 *
 * 那条路由也收 `?status=pending`，这里故意不用：服务端先筛一遍的话，「还没处理」就有了两
 * 把尺——服务端那一句和页边那张卡自己那一句（`changeList.ts` 的 `awaitsDecision`）。今天
 * 两句一样，哪天卡那一句变了（比如 `stale` 也算还能点），红点会悄悄和作者看到的卡数分家，
 * 而两边都没错。所以原料要全的，判定只在卡那一句上。原料就是原料：不聚合、不计数。
 */
export async function listAllChangeItems(): Promise<Fetched<ChangeItemView[]>> {
  const answered = await request(`/change-items`, "GET");
  return checked(
    answered,
    (value): value is ChangeItemView[] =>
      Array.isArray(value) && value.every(isChangeItemView),
    "全书变更条目",
  );
}

/**
 * 记下作者对这一条的处置。
 *
 * **这一条不进写入链。** 它写的是 `collab.sqlite3`，不是作品；走链等于凭空造出一次
 * 「保存中」，而作者的正文一个字都没动（写入通路规格 §6.1 的同一条理由）。
 *
 * 后端会连带把同组其它还能收口的条目改成 `superseded`，所以回来的这一条不是全部
 * 真相——采纳之后要重新拉一次条目，别拿它就地补一个本地状态。
 */
export async function setChangeItemStatus(
  itemId: string,
  status: ChangeStatus,
  extras: {
    /**
     * 采纳那一次带上的采纳记录（§4.4.2，形状见 `changeList.ts` 的 `Application`）。后端只校验形状、存、原样带回；
     * 不是 `adopted` 带了它是 422。**没给就不往 body 里放这个键**：别的状态、以及没有记录可带的采纳，body 仍然只有
     * `status` 一个键。
     */
    application?: Record<string, unknown>;
    /**
     * 作者处理这一条时顺手写的那句为什么（P2，作者 09-18：「拒绝也可以添加理由」）。下一轮开场时，
     * 后端把这条对话里各条提议的结局连同这句话一起喂给 AI。
     *
     * **没写就不往 body 里放这个键**，不是放一个空串：后端「不带这一格时原来那句不会被清掉」，
     * 而空串是一次真的写入——它会把之前写过的那句话抹成空的。
     */
    outcomeNote?: string;
  } = {},
): Promise<Fetched<ChangeItemView>> {
  /*
    **三件事要一起发，别丢。** 上一版这里是一个三元（`application === undefined ? {status} : {...}`），
    再加一格就会变成四种写法里挑一种，而漏掉的那一格不会报错——请求发得出去、回包也是好的，
    只是那一格没存上。所以改成逐格往上加。
  */
  const body: ChangeStatusBody = { status };
  if (extras.application !== undefined) body.application = extras.application;
  if (extras.outcomeNote !== undefined) body.outcomeNote = extras.outcomeNote;
  const answered = await request(
    `/change-items/${id(itemId)}/status`,
    "PATCH",
    body,
  );
  return checked(answered, isChangeItemView, "变更条目状态");
}

/**
 * 作者就地改了提议内容。**只改这一条**，不产生新条目、不动 `variantIndex`——
 * 「再要一版」只能由 agent 再调一次写工具（后端合同写死了）。
 */
export async function setChangeItemPayload(
  itemId: string,
  payload: Record<string, unknown>,
  options: { keepalive?: boolean } = {},
): Promise<Fetched<ChangeItemView>> {
  const body: ChangePayloadBody = { payload };
  const answered = await request(
    `/change-items/${id(itemId)}/payload`,
    "PATCH",
    body,
    options,
  );
  return checked(answered, isChangeItemView, "变更条目内容");
}

/**
 * 恢复 AI 原稿（作者 10-15 第 4 条）：payload 换回 AI 给的那一份、`originalPayload` 回 `null`、`editedByAuthor` 回 `false`。没改过照样 200、
 * 什么都不动。只对待处理的（409 `not_pending`）。在 diff 上逐处撤销撤到和 AI 原稿一模一样时也调它（后端不自动判，改回原样照样记「改过」）。
 */
export async function resetChangeItemPayload(itemId: string, options: { keepalive?: boolean } = {}): Promise<Fetched<ChangeItemView>> {
  const answered = await request(`/change-items/${id(itemId)}/payload/reset`, "POST", undefined, options);
  return checked(answered, isChangeItemView, "恢复 AI 原稿");
}

// ---------------------------------------------------------------------------
// 撤回（BU-F；后端合同 design §4.4）
//
// 三条都不进写入链的理由各不相同：墓碑是读；`revert` 只改协作库（同 `setChangeItemStatus`）；复原**是**作品写，
// 但它由 `session.restoreRemoved` 包进写入链再调这里——这一层只发一次请求、如实报回来，同文件抬头那条规矩。
// 409 / 422 的错误码（`already_modified` / `already_reverted` / `not_adopted` / `no_application` /
// `unsupported_kind` / `bad_application`）原样放在 `failure.kind` 上交给调用方；`already_modified` 的
// `detail` 是一张原因表（给日志和测试，不给作者看），这里读成字符串时退回 HTTP 状态字，调用方只认 `kind`。
// ---------------------------------------------------------------------------

export type TombstoneView = components["schemas"]["TombstoneView"];
export type RestoreRemovedResponse = components["schemas"]["RestoreRemovedResponse"];
export type RestoredRows = RestoreRemovedResponse["restored"];

function isTombstoneView(value: unknown): value is TombstoneView {
  return (
    typeof field(value, "id") === "string" &&
    typeof field(value, "kind") === "string" &&
    typeof field(value, "targetId") === "string" &&
    typeof field(value, "createdAt") === "string" &&
    isObject(field(value, "payload"))
  );
}

/** 撤回前判定删除三类要读的墓碑内容（§4.2.4 末段）。只读，不过写入守卫。 */
export async function getTombstone(tombstoneId: string): Promise<Fetched<TombstoneView>> {
  const answered = await request(`/tombstones/${id(tombstoneId)}`, "GET");
  // 「{what}的响应形状不对。」会上屏：不用内部词「墓碑」（单 copy-pass A 段补 3）。
  return checked(answered, isTombstoneView, "删除记录");
}

/**
 * 记账：~~`adopted → reverted`（D49）~~ `adopted → pending`（作者 2026-09-23「撤销后可以再应用」：撤回 = 回到采纳
 * 之前；后端顺手把被这一次采纳顶掉的同组 / 上下版放回待处理，`revertedAt` 留着「撤回过」）。作品已经由前端写回（或复原
 * 接口复原）之后才调。
 */
export async function revertChangeItem(itemId: string): Promise<Fetched<ChangeItemView>> {
  const answered = await request(`/change-items/${id(itemId)}/revert`, "POST");
  return checked(answered, isChangeItemView, "撤回记账");
}

/** 「舍弃全部」回来的那一份：拒了几条、拒的是哪几条（按第几版排）。一条都没拒是 0 和空表。 */
export type RejectVersionsResponse = { readonly count: number; readonly items: readonly ChangeItemView[] };

const isRejectVersionsResponse = (value: unknown): value is RejectVersionsResponse =>
  typeof field(value, "count") === "number" && Array.isArray(field(value, "items")) && (field(value, "items") as unknown[]).every(isChangeItemView);

/**
 * 「舍弃全部」（作者 10-28：「都不要 -> 舍弃全部」；单子 order-fe-reroll-version-deck）：这一家还待处理的几版一起记成已拒绝（be 514bda6，
 * `POST /change-items/{id}/reject-versions`，理由「舍弃全部」）。已采纳的、作者自己拒过的、已作废的不动。`itemId` 是这一家里任何一版。
 */
export async function rejectVersions(itemId: string): Promise<Fetched<RejectVersionsResponse>> {
  const answered = await request(`/change-items/${id(itemId)}/reject-versions`, "POST");
  return checked(answered, isRejectVersionsResponse, "舍弃全部");
}

// ~~AiDecisionReport / reportAiDecisionMiss~~：第 6 批收官（order-adopt-b6）后全部 69 类由后端直接采纳，等待桥已删。

const isStringOrNullValue = (value: unknown): boolean => value === null || typeof value === "string";
const listOf = (value: unknown, each: (one: unknown) => boolean): boolean =>
  Array.isArray(value) && value.every(each);

const RESTORED_TIME_LINK_KINDS: readonly unknown[] = ["planNode", "textRef", "chapter"];
const CARD_KINDS: readonly unknown[] = ["concept", "relation"];

/** 节拍那一行（`Beat`）。`range` 是 `null`（还没定范围）或 `{start, end}` 两个数。 */
const isRestoredBeatRow = (one: unknown): boolean => {
  const range = field(one, "range");
  return (
    typeof field(one, "id") === "string" &&
    typeof field(one, "position") === "number" &&
    typeof field(one, "title") === "string" &&
    (range === null ||
      (typeof field(range, "start") === "number" && typeof field(range, "end") === "number")) &&
    typeof field(one, "color") === "string" &&
    typeof field(one, "tailFollowing") === "boolean"
  );
};

/** 引用的一端：哪一章（必有）、哪个节拍（可空）。 */
const isNarrativePoint = (one: unknown): boolean =>
  typeof field(one, "chapterId") === "string" && isStringOrNullValue(field(one, "beatId"));

/**
 * 复原回包逐组验型。**~~九~~十组一组都不许缺**（CONTROL 2026-09-15 定：六组必填；提议卡 S6 把删章 / 删节拍要的
 * `chapters` / `beats` / `textRefs` 三组补进来，后端 `RestoredRows` 本来就是九组；E 单补了删概念卡要的 `concepts`）——少一组是两端对不上，不是
 * 「这一组没有」，当成空数组放回 `planWork` 就是在对账前先把账撕掉一页。`existence.fields` 只认 `existsFrom` /
 * `existsUntil` 两个键（后端在源头就给 camelCase、只放记过的那一端）；认出列名（`exists_from`）就是合同回退了。
 *
 * 新补的三组验到 `applyRestored` 要读的每一格：章落回哪一卷第几个、正文与节拍；节拍落回哪一章第几个、范围；
 * 引用挂回哪个计划节点第几处、两端。少验一格，落地那一步就是往本地作品里塞 `undefined`。
 */
function isRestoreRemovedResponse(value: unknown): value is RestoreRemovedResponse {
  const restored = field(value, "restored");
  if (typeof field(value, "revision") !== "number" || !isObject(restored)) return false;
  return (
    listOf(
      field(restored, "chapters"),
      (one) =>
        typeof field(one, "id") === "string" &&
        isStringOrNullValue(field(one, "volumeId")) &&
        typeof field(one, "position") === "number" &&
        typeof field(one, "title") === "string" &&
        typeof field(one, "outline") === "string" &&
        typeof field(one, "wordCount") === "number" &&
        typeof field(one, "version") === "number" &&
        isStringOrNullValue(field(one, "timePointId")) &&
        listOf(field(one, "beats"), isRestoredBeatRow) &&
        typeof field(one, "text") === "string",
    ) &&
    listOf(
      field(restored, "beats"),
      (one) => typeof field(one, "chapterId") === "string" && isRestoredBeatRow(one),
    ) &&
    listOf(
      field(restored, "textRefs"),
      (one) =>
        typeof field(one, "id") === "string" &&
        typeof field(one, "nodeId") === "string" &&
        typeof field(one, "position") === "number" &&
        isNarrativePoint(field(one, "from")) &&
        isNarrativePoint(field(one, "to")) &&
        isStringOrNullValue(field(one, "timePointId")),
    ) &&
    listOf(
      field(restored, "timeNodes"),
      (one) =>
        typeof field(one, "id") === "string" &&
        isStringOrNullValue(field(one, "parentId")) &&
        typeof field(one, "position") === "number" &&
        typeof field(one, "kind") === "string" &&
        typeof field(one, "title") === "string" &&
        typeof field(one, "description") === "string",
    ) &&
    listOf(
      field(restored, "planNodes"),
      (one) =>
        typeof field(one, "id") === "string" &&
        typeof field(one, "lineId") === "string" &&
        isStringOrNullValue(field(one, "parentId")) &&
        typeof field(one, "position") === "number" &&
        Array.isArray(field(one, "textRefs")) &&
        isStringOrNullValue(field(one, "timePointId")),
    ) &&
    /*
      复原的概念卡（E 单，撤回「概念删除」）：别的几类删除这一组是空数组，**照样必填**（同上面九组一组都不许缺）。验到 `applyRestored` 要读的那几格：
      id、名字、分类、别名、描述——整张卡照回包放回本地那一列。
    */
    listOf(
      field(restored, "concepts"),
      (one) =>
        typeof field(one, "id") === "string" &&
        typeof field(one, "title") === "string" &&
        typeof field(one, "type") === "string" &&
        typeof field(one, "description") === "string" &&
        listOf(field(one, "aliases"), (alias) => typeof alias === "string"),
    ) &&
    listOf(
      field(restored, "relations"),
      (one) =>
        typeof field(one, "id") === "string" &&
        typeof field(one, "aId") === "string" &&
        typeof field(one, "bId") === "string" &&
        typeof field(one, "directed") === "boolean",
    ) &&
    listOf(
      field(restored, "snapshots"),
      (one) =>
        typeof field(one, "cardId") === "string" &&
        CARD_KINDS.includes(field(one, "cardKind")) &&
        isStringOrNullValue(field(one, "timePointId")) &&
        typeof field(one, "text") === "string",
    ) &&
    listOf(
      field(restored, "timeLinks"),
      (one) =>
        RESTORED_TIME_LINK_KINDS.includes(field(one, "kind")) &&
        typeof field(one, "id") === "string" &&
        isStringOrNullValue(field(one, "timePointId")),
    ) &&
    listOf(field(restored, "existence"), (one) => {
      const fields = field(one, "fields");
      return (
        CARD_KINDS.includes(field(one, "cardKind")) &&
        typeof field(one, "id") === "string" &&
        isObject(fields) &&
        Object.entries(fields as Record<string, unknown>).every(
          ([key, held]) => (key === "existsFrom" || key === "existsUntil") && isStringOrNullValue(held),
        )
      );
    })
  );
}

/**
 * 删除三类的撤回：后端在一个事务里按原 id、原位置复原墓碑里的整批（D55）。**先校验、后写**：前提不满足回 409
 * `already_modified`，作品一行不动。条目状态不在这里改（仍是 `adopted`），落定之后调用方再调 `revertChangeItem`。
 */
export async function restoreRemovedChange(itemId: string): Promise<Fetched<RestoreRemovedResponse>> {
  const answered = await request(`/change-items/${id(itemId)}/restore-removed`, "POST");
  return checked(answered, isRestoreRemovedResponse, "复原删除");
}

export type RestoreStructureResponse = components["schemas"]["RestoreStructureResponse"];

/** `{revision, restored}` 两个键；`restored` 是两种结构之一，逐键验（两种的键集合不相交）。 */
function isRestoreStructureResponse(value: unknown): value is RestoreStructureResponse {
  const restored = field(value, "restored");
  return (
    isObject(value) &&
    Object.keys(value as object).length === 2 &&
    typeof field(value, "revision") === "number" &&
    (isChapterStructure(restored) || isBeatStructure(restored))
  );
}

/**
 * 拆 / 合四类的撤回（`design.md §6.1.5`）：**无请求体**，后端只读这条已采纳条目上的 application，按 `after` 的参与者
 * 取现状、逐字比，不等回 409 `already_modified`（作品一行不动）；等了按 `before` 写回，回包 `restored` 是写完回读的
 * 结构。条目状态不在这里改，落定之后调用方再调 `revertChangeItem`（同 `restoreRemovedChange`）。
 */
export async function restoreStructureChange(itemId: string): Promise<Fetched<RestoreStructureResponse>> {
  const answered = await request(`/change-items/${id(itemId)}/restore-structure`, "POST");
  return checked(answered, isRestoreStructureResponse, "复原结构");
}

export type ChapterStructureUndoBody = components["schemas"]["ChapterStructureUndoBody"];
export type ChapterSplitIntoNextUndoBody = components["schemas"]["ChapterSplitIntoNextUndoBody"];
export type ChapterStructureUndoResponse = components["schemas"]["ChapterStructureUndoResponse"];

/** `{revision, restored}` 两个键；`restored` 是拆 / 合那一种（`ChapterStructure`）或并入下一章那一种（`ChapterPairStructure`），逐键验（键集合不相交）。 */
function isChapterStructureUndoResponse(value: unknown): value is ChapterStructureUndoResponse {
  const restored = field(value, "restored");
  return (
    isObject(value) &&
    Object.keys(value as object).length === 2 &&
    typeof field(value, "revision") === "number" &&
    (isChapterStructure(restored) || isChapterPairStructure(restored))
  );
}

/**
 * 撤销作者自己拆 / 合 / 并入下一章的那一下（EXP-BATCH10 单 29，be 328707e `POST /chapters/structure-undo`；作者 11-12 重做多了 kind `chapterSplitIntoNext`，
 * be 82a1bbd）：不经采纳记录，`before` / `after` 原样带那一下回包里的两格（**不带 `revision`**，多带 422；合章不带 `keepChapterId`）。回包
 * `ChapterStructureUndoResponse`（`{revision, restored}`，`restored` 就是 `before`：拆 / 合是章那一种，并入下一章是两章那一份；~~同 `restoreStructureChange`~~）。
 * 书在那之后被动过回 409 `already_modified`（一笔不写；`detail` 是后端的英文原因，不给作者看）；`before` / `after` 不是同一下回 422。
 */
export async function undoChapterStructure(
  body: ChapterStructureUndoBody | ChapterSplitIntoNextUndoBody,
): Promise<Fetched<ChapterStructureUndoResponse>> {
  const answered = await request("/chapters/structure-undo", "POST", body);
  return checked(answered, isChapterStructureUndoResponse, "撤销拆分 / 合并");
}

// ---------------------------------------------------------------------------
// 全书搜索
// ---------------------------------------------------------------------------

export type SearchHit = components["schemas"]["SearchHit"];
export type SearchResults = components["schemas"]["SearchResults"];
export type SearchGroup = components["schemas"]["SearchGroup"];
export type SearchHitKind = SearchHit["kind"];

/**
 * 十种命中（~~六种~~：单子 SEARCHALL 补了故事线、时间轴、写作守则、笔记，作者 12-08 批）。**顺序照 `backend/search.py` 的 `SEARCH_FIELDS`**——
 * 那份字典的遍历顺序就是 `hits` 的域序，抄成同一个次序，下一个人读这两处时不必再去对一遍。名字和卡的类名同名（`cardDirectory.ts` 的 `hitCard`）。
 *
 * ~~导出给 `api/semanticSearch.ts`（语义那条路的合同把 `kind` 写成了裸 `string`，那一侧照这份名单自己认一遍）~~：第 2f 步删了按意思找
 * （作者 10-26 定删掉嵌入模型）。现在导出给 `cardDirectory.ts`。
 */
export const SEARCH_HIT_KINDS: readonly SearchHitKind[] = [
  "chapter",
  "volume",
  "planNode",
  "concept",
  "relation",
  "material",
  "line",
  "timeNode",
  "writingRule",
  "note",
];

/**
 * `kind` 认到枚举为止，`field` 只认「是个字符串」。
 *
 * 两者的判据不一样是故意的：`kind` 决定点下去走哪一条路（`search.ts` 的
 * `jumpToHit` 对它穷举），认不出来的 kind 一路传下去会变成一个点了没反应的按钮；
 * 而 `field` 只是屏幕上那一枚小标签，后端哪天多搜一个字段，这里认不认得都不该让
 * 整次搜索变成一句「响应形状不对」——`hitFieldLabel` 对不认识的字段名如实照抄。
 */
function isSearchHit(value: unknown): value is SearchHit {
  const timePointId = field(value, "timePointId");
  return (
    SEARCH_HIT_KINDS.includes(field(value, "kind") as SearchHitKind) &&
    typeof field(value, "id") === "string" &&
    typeof field(value, "title") === "string" &&
    typeof field(value, "path") === "string" &&
    typeof field(value, "field") === "string" &&
    (timePointId === null || typeof timePointId === "string") &&
    typeof field(value, "count") === "number" &&
    typeof field(value, "excerpt") === "string" &&
    typeof field(value, "match") === "string"
  );
}

function isSearchGroup(value: unknown): value is SearchGroup {
  const count = field(value, "count");
  const more = field(value, "more");
  return (
    SEARCH_HIT_KINDS.includes(field(value, "kind") as SearchHitKind) &&
    typeof count === "number" &&
    Number.isInteger(count) &&
    count > 0 &&
    typeof more === "number" &&
    Number.isInteger(more) &&
    more >= 0
  );
}

/**
 * `groups` 要和 `hits` 对得上（单子 FINDWRITE 第 1 节）：一类挨着一类、条数加起来就是 `hits` 的条数、每一段里都是那一类。对不上就是读不懂的回包
 * （`invalid_response`，同 `kind` 认不出来）：界面照 `groups` 切 `hits` 画，对不上的话一类的标题底下会画着别一类的命中。
 */
function groupsMatchHits(groups: readonly SearchGroup[], hits: readonly SearchHit[]): boolean {
  let at = 0;
  for (const group of groups) {
    if (!hits.slice(at, at + group.count).every((hit) => hit.kind === group.kind)) return false;
    at += group.count;
  }
  return at === hits.length && new Set(groups.map((group) => group.kind)).size === groups.length;
}

function isSearchResults(value: unknown): value is SearchResults {
  const hits = field(value, "hits");
  const groups = field(value, "groups");
  return (
    typeof field(value, "query") === "string" &&
    typeof field(value, "truncated") === "boolean" &&
    Array.isArray(hits) &&
    hits.every(isSearchHit) &&
    Array.isArray(groups) &&
    groups.every(isSearchGroup) &&
    groupsMatchHits(groups, hits)
  );
}

/**
 * 全书搜索。**`hits` 的顺序是后端定的**（域序 + 字段序 + 故事时间序），这一层原样
 * 传上去，界面那一层也不许再排——见 `search.ts` 顶上那段。
 *
 * **不带 `limit`。** 那个数（`DEFAULT_SEARCH_LIMIT`，每一类最多几条，FINDWRITE 起 10；~~整次 50 条~~）归后端，前端带一个就是
 * 第二份会各自漂的默认值；而「这一次是不是被切掉了尾巴」不用前端算，回包里每一类的
 * `more` 就是答案。整条路上前端对条数唯一要做的事，是把每一类的 `more` 说出来（~~把 `truncated` 说出来~~，FINDWRITE 第 1 节）。
 *
 * **空 `q` 不拦。** 后端对空词回 `{query, truncated: false, hits: [], groups: []}`，不报错——
 * 前端再加一道「空词不发」的闸，就是把「后端说没有」和「前端没问」两件事混成一个
 * 状态，而界面要靠回包里那个 `query` 才分得清该显示初始态还是「没找到」。
 */
export async function searchWork(query: string): Promise<Fetched<SearchResults>> {
  const answered = await request(`/search?q=${id(query)}`, "GET");
  return checked(answered, isSearchResults, "全书搜索");
}

// ---------------------------------------------------------------------------
// TXT 导入：预览与落库发的是**同一个对象**
// ---------------------------------------------------------------------------

/**
 * 作者对某一行的裁定。行号是键，值是这一行算什么。
 *
 * 键写成 `string` 不是将就：JSON 对象的键**只有字符串**，后端那边是
 * `dict[int, Literal[...]]`，pydantic 在宽松模式（`StrictRequest` 只设了
 * `extra="forbid"`）下把 `"5"` 收成 `5`。写成 `Record<number, …>` 会让这一层看着
 * 像发的是数字，而线上从来不是——我拿真后端量过这一条。
 */
export type LineVerdict = "volume" | "chapter" | "prose";

/**
 * **这一单最要紧的那条不变式的落点。**
 *
 * 预览和导入收的是同一个类型、发的是同一个对象：后端切分是纯函数、不存会话态，
 * 所以每次改判定都是把**原文连同全部 overrides 整个重发一次**。前端这一层因此
 * 一个字都不缓存、也没有「上次预览的结果」可以打补丁——两条路一旦各自拼 body，
 * 作者在预览里看见的就不再是他将要得到的东西，而这件事**在界面上看不出来**。
 *
 * ## `filename` 为什么在这里，而且**不是可选的**
 *
 * 后端那条路上它是可选的（`filename: str | None = None`，缺了就退到「未命名.txt」），
 * 这一层写成必填是**故意的**：它唯一的用处是「整份稿子一个标题都没认出来」那一支
 * ——那时后端拿文件名去掉后缀当章名（`txt_import.py` 那句 `if not accepted:`），
 * 而作者手里那份 `我的小说.txt` 本来就带着名字，漏送一次他得到的是一章「未命名」。
 * 写成可选，「这一次忘了带」在类型上就成了一条合法的路，而它在屏幕上的样子和真
 * 「没名字」一模一样。
 *
 * **不在这一层清洗**：路径分隔符、怪字符都原样送，取最后一段、去后缀是后端那一句
 * `filename.rsplit("/", 1)[-1].rsplit(".", 1)[0]` 的事。前端再切一次，就有了第二套
 * 规矩——和这个文件顶上「一行是不是标题只有后端说了算」同一个理由。
 */
export type ManuscriptDraft = {
  text: string;
  filename: string;
  overrides: Record<string, LineVerdict>;
};

/**
 * 预览回来的一章。
 *
 * **手写，不从 `schema.ts` 借。** 后端 `TxtPreviewResponse` 三个字段都是
 * `list[dict[str, object]]`，生成出来的类型里一个条目字段都没有——重新生成
 * `schema.ts` 也变不出来。所以形状由这一层自己声明，并由下面那几个守卫真的去问。
 *
 * `line` 与 `volumeIndex` 是**可选的**：整份稿子一个标题都没认出来时，后端把全文
 * 当成一章、拿文件名做标题（`txt_import.py` 那条 `if not accepted:`），那一章既没
 * 有行号也没有卷。要求它们存在，那条真实分支会被判成「形状不对」。
 *
 * ## ~~`text`~~ 2026-09-20 起没有这一格
 *
 * be 的 `2766088` 把整段正文从预览回包里摘了（下行 4.55 MB → 85 KB，量出来的）：
 * 画那棵树只用 `title` / `line` / `wordCount` / `firstLine`，**正文一处都没读**。
 *
 * **手写的类型不会因此报错，而且 `schema.ts` 也看不见**——后端把 `chapters` 声明成
 * 不透明的 `list[dict[str, object]]`，OpenAPI 里根本没有这一层。所以这一格留在这里
 * 就是一句谎：类型说必填的字符串，运行时是 `undefined`，下一个写 `chapter.text` 的人
 * 会拿到空值还以为拿到了正文。
 *
 * **而且它当时已经把屏幕弄坏了**：下面 `isPreviewChapter` 是**运行时**守卫，它要求
 * `text` 是字符串——后端不发之后每一次预览都过不了这道闸，作者看到的是
 * 「TXT 预览的响应形状不对。」，不是那棵树。真后端回包核实过：章节键只剩
 * `firstLine / line / title / volumeIndex / wordCount`。
 */
export type PreviewChapter = {
  title: string;
  firstLine: string;
  wordCount: number;
  line?: number;
  volumeIndex?: number | null;
};

export type PreviewVolume = {
  title: string;
  line: number;
  chapters: PreviewChapter[];
};

/**
 * 被否掉的一行，连同**那句人话理由**。
 *
 * 除了 `line` / `text` / `reason`，别的一概不要求：头部那条伪条目
 * （「第一个标题之前的内容，默认不导入…」）是后端另外拼的，`kind`、`number`、
 * `title`、`strong`、`shape` 一个都没有。多问一个字段，那一条就整份被判成
 * 「形状不对」——而它恰好是作者最需要看见的一条。
 */
export type RejectedLine = {
  line: number;
  text: string;
  reason: string;
  kind?: LineVerdict;
  raw?: string;
};

/**
 * 稿子里认出来、这一次却不建的一卷（EXP-BATCH3 单 8 · T2，合同 `contracts/txt-import-placement.json` 的 `preview.skippedVolume`）：书里已有
 * 「未分卷」的章，这一次的章全部接在它们后面、不分卷，卷名记在这里。`line` 是稿子里那一行的行号。
 */
export type SkippedVolume = {
  line: number;
  title: string;
};

export type ManuscriptPreview = {
  volumes: PreviewVolume[];
  chapters: PreviewChapter[];
  rejected: RejectedLine[];
  /** 这一次不建的卷，没有是 `[]`。**可缺**：dc17872 之前的后端不发这一格，缺了当 `[]`（`txtImport.ts` 的 `skippedVolumesOf`）。 */
  skippedVolumes?: SkippedVolume[];
};

/** 落库回来的那三个数。`volumes` / `chapters` 是**这一次进来了多少**，不是总数。 */
export type ManuscriptImported = {
  revision: number;
  volumes: number;
  chapters: number;
};

function isPreviewChapter(value: unknown): value is PreviewChapter {
  /*
    **不要求 `text`**（2026-09-20）。它是运行时那道闸，`PreviewChapter` 上那一格只管
    编译期——后端 `2766088` 不发正文之后，这里每一次都判「形状不对」，屏幕上那棵树整个
    不画。理由与那一格的去留写在 `PreviewChapter` 抬头。
  */
  return (
    typeof field(value, "title") === "string" &&
    typeof field(value, "firstLine") === "string" &&
    typeof field(value, "wordCount") === "number"
  );
}

function isPreviewVolume(value: unknown): value is PreviewVolume {
  const chapters = field(value, "chapters");
  return (
    typeof field(value, "title") === "string" &&
    typeof field(value, "line") === "number" &&
    Array.isArray(chapters) &&
    chapters.every(isPreviewChapter)
  );
}

function isRejectedLine(value: unknown): value is RejectedLine {
  return (
    typeof field(value, "line") === "number" &&
    typeof field(value, "text") === "string" &&
    typeof field(value, "reason") === "string"
  );
}

function isSkippedVolume(value: unknown): value is SkippedVolume {
  return typeof field(value, "line") === "number" && typeof field(value, "title") === "string";
}

function isManuscriptPreview(value: unknown): value is ManuscriptPreview {
  const volumes = field(value, "volumes");
  const chapters = field(value, "chapters");
  const rejected = field(value, "rejected");
  const skipped = field(value, "skippedVolumes");
  return (
    Array.isArray(volumes) &&
    volumes.every(isPreviewVolume) &&
    Array.isArray(chapters) &&
    chapters.every(isPreviewChapter) &&
    Array.isArray(rejected) &&
    rejected.every(isRejectedLine) &&
    // 缺了照旧（老后端）；带了就要每一条都认得——认不得的一条当整份读不懂，不悄悄少说几卷。
    (skipped === undefined || (Array.isArray(skipped) && skipped.every(isSkippedVolume)))
  );
}

function isManuscriptImported(value: unknown): value is ManuscriptImported {
  return (
    typeof field(value, "revision") === "number" &&
    typeof field(value, "volumes") === "number" &&
    typeof field(value, "chapters") === "number"
  );
}

/**
 * 切一遍看看，**照导进去以后的样子摆**。**只读**，一个字节都不落盘：后端拆一遍（同一份稿子拆过就从预览缓存里拿），再看一眼开着的那本书
 * 有没有「未分卷」的章，交给 `txt_import.place_in_book` 摆（导入用的是同一个），回包多一格 `skippedVolumes`（EXP-BATCH3 单 8 · T2）。
 * 不带 `package` 就是开着的那本书，同导入那一条；一本书都没开时当空书摆。~~就是 `split_manuscript(body.text, body.overrides,
 * filename=...)` 一句~~：T2 起要读书里的章，同一份稿子在不同的书里摆出来不一样。
 *
 * `draft` **整份发出去**，不在这里挑字段重拼一份：挑的那一下就是两条路分家的地方，
 * 而下面 `importManuscript` 发的是同一个对象。
 */
export async function previewManuscript(
  draft: ManuscriptDraft,
): Promise<Fetched<ManuscriptPreview>> {
  const answered = await request("/import/manuscript/preview", "POST", draft);
  return checked(answered, isManuscriptPreview, "稿子预览");
}

/**
 * 真的接进去。**追加**，不是覆盖：后端 `import_manuscript` 把卷章接在现有内容
 * 后面，落库前无条件建一个「导入前」的还原点（`before_import`）。
 *
 * `draft` 与上面那次预览是**同一个对象**，不是照着它重拼的一份。
 *
 * **不经过 `session.*`。** 「组件不许直接调 `writes.ts`」（规格 §6.7）管的是写入
 * 链里那些**改作品的乐观写**——它们要有唯一的已确认状态和回滚。这条路和
 * `importPackage()` 是同一类：后端在一个事务里改完盘，前端手上那份状态整份作废，
 * 调用点接的是 `session.reloadWork()`，没有乐观值、也没有可回滚的中间态。硬塞进
 * 写入链，反而要为它造一个根本没有的乐观形态。
 */
export async function importManuscript(
  draft: ManuscriptDraft,
): Promise<Fetched<ManuscriptImported>> {
  const answered = await request("/import/manuscript", "POST", draft);
  return checked(answered, isManuscriptImported, "稿子导入");
}

// ---------------------------------------------------------------------------
// Word 文档：先变成字，之后走上面那一条（作者 2026-09-29：「解析方案可以和txt保持类似」）
// ---------------------------------------------------------------------------

/**
 * `POST /import/manuscript/extract` 回的那一份：Word 文档读成的纯文本（一段一行）。`format` 是后端按**内容**认的——金山 WPS 的
 * .wps 和 .doc 同一个格式，也是 `doc`。
 */
export type ManuscriptExtracted = {
  text: string;
  filename: string;
  format: "docx" | "doc";
};

function isManuscriptExtracted(value: unknown): value is ManuscriptExtracted {
  const format = field(value, "format");
  return (
    typeof field(value, "text") === "string" &&
    typeof field(value, "filename") === "string" &&
    (format === "docx" || format === "doc")
  );
}

/**
 * 把作者选的 Word 文件交给后端读成字。**只读**：后端一个字节都不落盘、也不存历史点；拿回来的 `text` 连同原文件名进
 * `ManuscriptDraft`，之后预览、改判、导入和 TXT 一步不差。
 *
 * 字节原样发，不包 multipart（后端按 `/packages/import` 那样读原始 body）。面板为了分路（`isWordFile` 要看头几个字节）已经
 * 把整份读成了 `ArrayBuffer`，就发那一份，不再让 `fetch` 回头把文件读第二遍。文件名走查询串（后端 `?filename=`）：它只是
 * 回显，不是作品包名（包名那条「一处都不许进 URL」管不到它）。
 *
 * 认不出、读不了的，后端回 400 和一句给作者的话（`detail`），失败那一半原样带着它（`wordReadFailureMessage`）。
 */
export async function extractManuscript(
  bytes: ArrayBuffer,
  filename: string,
): Promise<Fetched<ManuscriptExtracted>> {
  const answered = await answeredOf(
    await attempt(`/import/manuscript/extract?filename=${encodeURIComponent(filename)}`, {
      method: "POST",
      body: bytes,
    }),
  );
  return checked(answered, isManuscriptExtracted, "Word 读取");
}

/*
 * 采纳搬到后端（作者 11-01「按理说AI调用工具不需要走前端，你这样太耦合了」，设计 `docs/ai-decide/design-adopt-on-backend.md` 3.1、第七节）：
 * 名单里的类（`adoptRemote.ts` 的 `ADOPT_ON_BACKEND`）卡上「应用」、「撤回」都调这两条，一趟在后端做完（判、打点、写书、记账）。页面只管按之前
 * 落定、写完以后把新的书接进来（会话的 `landRemoteWork`）。
 */
export type AdoptSeen = components["schemas"]["AdoptSeen"];
export type AdoptResult = components["schemas"]["AdoptResult"];
export type AdoptResponse = components["schemas"]["AdoptResponse"];
export type AdoptBody = components["schemas"]["AdoptBody"];
export type UndoResponse = components["schemas"]["UndoResponse"];

const ADOPT_OUTCOMES: readonly unknown[] = ["adopted", "refused"];
const UNDO_OUTCOMES: readonly unknown[] = ["reverted", "refused"];
const isStringOrNullField = (value: unknown, key: string): boolean => {
  const held = field(value, key);
  return held === null || typeof held === "string";
};

/** 一条的结局：`code` / `why` 只在没成时有；`item` 是这一条现在的样子（提议不见了是 `null`）。 */
function isAdoptResult(value: unknown): value is AdoptResult {
  const item = field(value, "item");
  return (
    typeof field(value, "itemId") === "string" &&
    ADOPT_OUTCOMES.includes(field(value, "outcome")) &&
    isStringOrNullField(value, "code") &&
    isStringOrNullField(value, "why") &&
    (item === null || isChangeItemView(item))
  );
}

/** 只认这一份形状（逐格验）：后端回的是「判过了的结局」，一律 200，没成的那一条在 `results` 里说。 */
function isAdoptResponse(value: unknown): value is AdoptResponse {
  const results = field(value, "results");
  const stoppedAt = field(value, "stoppedAt");
  return (
    Array.isArray(results) &&
    results.every(isAdoptResult) &&
    (stoppedAt === null || typeof stoppedAt === "number") &&
    typeof field(value, "revision") === "number" &&
    isStringOrNullField(value, "historyVersionId")
  );
}

function isUndoResponse(value: unknown): value is UndoResponse {
  const item = field(value, "item");
  return (
    UNDO_OUTCOMES.includes(field(value, "outcome")) &&
    isStringOrNullField(value, "code") &&
    isStringOrNullField(value, "why") &&
    (item === null || isChangeItemView(item)) &&
    typeof field(value, "revision") === "number" &&
    isStringOrNullField(value, "historyVersionId")
  );
}

/**
 * `POST /change-items/adopt`：按 `itemIds` 的先后逐条采纳，一条不成就停（前面写成的不回滚）。`seen` 是按下那一刻卡上是哪一种（后端照它重判，
 * 取代前端的 `applyNow`）；`batch` 只给「应用变更前」那个点起名。没给的格子不往 body 里放。
 */
export async function adoptOnBackend(
  itemIds: readonly string[],
  seen: Readonly<Record<string, AdoptSeen>>,
  batch: readonly string[] | null = null,
  /** 一趟一起采纳的批号（`RemoteRun.batchId`，BATCHDELETE 第 3 步）：这一趟逐条调时每一次带同一个；单点「应用」不带（不记批）。 */
  batchId: string | null = null,
): Promise<Fetched<AdoptResponse>> {
  const body: AdoptBody = { itemIds: [...itemIds] };
  if (Object.keys(seen).length > 0) body.seen = { ...seen };
  if (batch !== null) body.batch = [...batch];
  if (batchId !== null) body.batchId = batchId;
  const answered = await request("/change-items/adopt", "POST", body);
  return checked(answered, isAdoptResponse, "采纳");
}

/** 「撤回这一批」的回包（`POST /change-items/batches/{batchId}/undo`）。 */
export type BatchUndoResponse = components["schemas"]["AdoptBatchUndoResponse"];

const isStringArrayField = (value: unknown, key: string): boolean => {
  const got = field(value, key);
  return Array.isArray(got) && got.every((one) => typeof one === "string");
};
function isBatchUndoResponse(value: unknown): value is BatchUndoResponse {
  return (
    typeof field(value, "batchId") === "string" &&
    isStringArrayField(value, "undone") &&
    isStringArrayField(value, "skipped") &&
    isStringOrNullField(value, "stoppedAt") &&
    isStringOrNullField(value, "code") &&
    isStringOrNullField(value, "why") &&
    isStringOrNullField(value, "plain") &&
    typeof field(value, "revision") === "number"
  );
}

/**
 * 「撤回这一批」（`POST /change-items/batches/{batchId}/undo`，BATCHDELETE 第 3 步，后端那一半已合 dc8e90d）：一趟一起采纳的那一批倒着逐条撤（同一卷删了好几章，
 * 正着撤会撞同级顺序），各自撤回过的跳过（`skipped`），整批只打一个「撤回变更前」的点。撞上撤不回的那一条停在那儿（`stoppedAt`，`code` / `plain` 说为什么），
 * 前面（后采纳的）撤回了的照旧撤回了，不整批回滚。404 是没有这一批。
 */
export async function undoBatchOnBackend(batchId: string): Promise<Fetched<BatchUndoResponse>> {
  const answered = await request(`/change-items/batches/${id(batchId)}/undo`, "POST");
  return checked(answered, isBatchUndoResponse, "撤回这一批");
}

/** `POST /change-items/{id}/undo`：判 → 打「撤回变更前」的点 → 写回 → 回到待处理，一趟做完。没成照 `code` / `why` 说。 */
export async function undoOnBackend(itemId: string, confirmInverted?: readonly string[]): Promise<Fetched<UndoResponse>> {
  const body = confirmInverted === undefined ? undefined : { confirmInverted: [...confirmInverted] };
  const answered = await request(`/change-items/${id(itemId)}/undo`, "POST", body);
  return checked(answered, isUndoResponse, "撤回");
}
