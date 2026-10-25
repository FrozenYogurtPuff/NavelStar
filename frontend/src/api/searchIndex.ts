import { request, type WriteFailure } from "./writes";

/**
 * 向量索引的状态与重建。
 *
 * 和 `settings.ts` 分开，因为这两条不是设置：`GET /search/index` 读的是**这个作品包
 * 磁盘上那个索引文件**的实况（建过没有、几段、拿哪一档的哪个模型建的、和现在的作品
 * 对不对得上），`POST /search/index/rebuild` 是一次分钟级的作业。
 *
 * 这一层最要紧的一件事：**`stale` / `mismatch` ~~/ `reason`~~ 是后端的结论，照抄。**（`reason` 2026-09-12 起不上屏：
 * 设置里那一节按结构字段拼一句人话，见 `settings/panel.ts` 的 `indexSituation`。）
 * payload 里同时有 `indexedRevision` 和 `currentRevision`，两个数摆在一起，写一句
 * `indexed !== current` 的诱惑很大——那就是第二个判据，而它会在写入链还没落盘的那
 * 几百毫秒里说谎（作者刚敲的字已经进了 revision，索引当然还没跟上，界面于是在他
 * 每敲一个字的时候闪一下「已过期」）。两个数在这里~~只是**给作者看的凭据**，~~不是
 * 给代码比的。（作者 2026-09-12：「不要写版本号」——两个数都不上屏了，这一侧也照旧不拿它们比。）
 */

/**
 * `index_status()` 回来的那十个字段（`backend/vector_index.py`）。
 *
 * **`model` 和 `profileId` 是两个字段，不许拼成一个。** 作者屏幕上要能看出「这个索引
 * 是哪一档的哪个模型建的」——他的对话在 DeepSeek、嵌入在本机 ollama，分得清两者靠的
 * 就是这两个字段各自是什么。拼成一个字符串之后，档案名一改就再也拆不回来了。
 */
export type SearchIndexStatus = {
  built: boolean;
  /** 建这个索引用的模型名，**裸名**（可能自带冒号，如 `qwen3-embedding:0.6b`）。 */
  model: string | null;
  /** 建这个索引用的那一档的 id。作者看的是档案名，那要拿这个 id 去 `profiles` 里找。 */
  profileId: string | null;
  /** 索引建在作品的哪一版上。 */
  indexedRevision: number | null;
  /** 作品现在是哪一版。~~**摆着给作者看，**~~**不参与任何判断**（2026-09-12 起也不上屏），见文件头。 */
  currentRevision: number;
  chunks: number;
  /** 后端的结论：作品变过了。**不是这一侧比两个 revision 比出来的。** */
  stale: boolean;
  /** 后端的结论：索引是拿另一档/另一个模型建的，或者那一档已经没了，或者是旧切法建的（2026-10-26 起，那时整章算一块）。 */
  mismatch: boolean;
  /**
   * 后端的结论：`mismatch` 是哪一种（2026-10-26）。`"config"` 换了嵌入模型 / 档案（或那一档没了），`"chunking"`
   * 配置没变、是旧切法建的；两种都成立时后端给 `"config"`。不 `mismatch` 时是 `null`。屏幕上那一句按它分开说
   * （`settings/panel.ts` 的 `indexSituation`）——**不拿 `reason` 的中文去分**，同 `stale` / `mismatch`。
   */
  mismatchKind: "config" | "chunking" | null;
  /** 「为什么现在用不了」那一句中文。~~**原样显示**。~~ 2026-09-12 起不上屏，见文件头。一切正常时是 `null`。 */
  reason: string | null;
};

export type IndexStatusLoad =
  | { ok: true; status: SearchIndexStatus }
  | { ok: false; failure: WriteFailure };

/**
 * 建完那一次的**流水**：这一次一共切了几段、其中几段是从旧索引里原样搬过来的
 * （`reused`）、几段是真的送去模型算了一遍的（`embedded`）。
 *
 * 只留这两个数，`chunks` / `model` / `profileId` / `indexedRevision` 仍然不读——它们
 * 是**状态**，状态以重新读一次 `GET /search/index` 为准，见 `rebuildSearchIndex` 的
 * 抬头。这两个不是状态：它们只在这一次作业里存在，读完这一次就再也问不到了。
 */
export type IndexRebuild =
  | { ok: true; reused: number; embedded: number }
  | { ok: false; failure: WriteFailure };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function isNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

/** 建过之前 `indexedRevision` 就是 `null`，这不是畸形。 */
function isNullableNumber(value: unknown): value is number | null | undefined {
  return value === undefined || value === null || typeof value === "number";
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

/**
 * 形状不对就**具名拒绝**，不凑一份出来。
 *
 * 和 `parseModelSettings` 同一条理由，而且这里更狠一点：凑出来的那一份长成
 * `{built: false, reason: null}`——屏幕上是「还没建过索引，去建一个吧」，作者点下去
 * 等几分钟，然后发现磁盘上那个建好的索引一直都在。三个布尔一个都不许猜：`built`
 * 猜错是骗他，`stale` / `mismatch` 猜错是替后端下了一个它没下的结论。
 */
function parseIndexStatus(payload: unknown): SearchIndexStatus | null {
  const held = record(payload);
  if (held === null) return null;
  if (typeof held.built !== "boolean") return null;
  if (typeof held.stale !== "boolean") return null;
  if (typeof held.mismatch !== "boolean") return null;
  // 同那三个布尔：缺了不猜成 `null`（猜了就是替后端说「两种都不是」）。
  if (held.mismatchKind !== null && held.mismatchKind !== "config" && held.mismatchKind !== "chunking") return null;
  if (typeof held.chunks !== "number") return null;
  if (typeof held.currentRevision !== "number") return null;
  if (!isNullableNumber(held.indexedRevision)) return null;
  if (!isNullableString(held.model)) return null;
  if (!isNullableString(held.profileId)) return null;
  if (!isNullableString(held.reason)) return null;
  return {
    built: held.built,
    model: nullableString(held.model),
    profileId: nullableString(held.profileId),
    indexedRevision: nullableNumber(held.indexedRevision),
    currentRevision: held.currentRevision,
    chunks: held.chunks,
    stale: held.stale,
    mismatch: held.mismatch,
    mismatchKind: held.mismatchKind,
    reason: nullableString(held.reason),
  };
}

export async function fetchIndexStatus(): Promise<IndexStatusLoad> {
  // `?package=` 不传，和 `/settings/model` 同一条。**这条规矩的理由换过一次**：
  // 从前写的是「后端有默认选中包」，那半句不再准确——包身份现在由一条专门的切包
  // 请求（`POST /packages/select`）来换，不是一个从头到尾不动的默认值。
  //
  // 结论没被推翻，反倒更该守：多传一个参数就是多一处能和它分家的地方，而那个
  // 「它」现在会动。另一头由代次兜着（`client.ts` 的
  // `PACKAGE_GENERATION_HEADER`）——身份对不上，后端 409 拦掉，不会静悄悄落到另
  // 一部作品上。
  const answered = await request("/search/index", "GET");
  if (!answered.ok) return answered;
  const status = parseIndexStatus(answered.payload);
  return status === null
    ? {
        ok: false,
        failure: {
          kind: "invalid_response",
          detail: "GET /search/index 的响应不是索引状态的形状。",
        },
      }
    : { ok: true, status };
}

/**
 * 这两个数缺一个就**具名拒绝**，**不许缺省成 0**。
 *
 * 因为 0 在这两个数上是真会发生的一个值：一次全新的索引 `reused` 就是 0，一次什么都
 * 没改的重建 `embedded` 就是 0。缺省成 0 之后，「后端没给这两个数」和「后端给了 0」
 * 在屏幕上长得一模一样——作者看见「复用 0 段，新算 612 段」，会当成后端把整本书重算
 * 了一遍（那是几分钟的事，他会照这句话去判断增量重建到底有没有生效），而真相可能是
 * 后端根本没说。宁可给他一句「响应不是这个形状」，那句话至少是真的。
 */
function parseRebuildLedger(payload: unknown): { reused: number; embedded: number } | null {
  const held = record(payload);
  if (held === null) return null;
  if (typeof held.reused !== "number") return null;
  if (typeof held.embedded !== "number") return null;
  return { reused: held.reused, embedded: held.embedded };
}

/**
 * 重建索引。**分钟级的一次作业**（作者本机 ollama、`qwen3-embedding:0.6b`、600 段
 * 中文实测 37.7 秒；一本一百万字的书要好几分钟）。
 *
 * **这里不加超时。** `writes.ts` 的 `attempt()` 用的是裸 `fetch`，没有超时——那是对的：
 * 加一个的话，正常建到一半的索引会被界面判成失败，而后端那一边照样把它建完，于是
 * 作者面对的是一句「失败了」和一个其实建好了的索引。
 *
 * 成功回的是 `{chunks, reused, embedded, model, profileId, indexedRevision}`，这一侧
 * 只读中间那两个。另外四个**照旧不读**：状态以重新读一次 `GET /search/index` 为准
 * （磁盘上那一份才是真的）。`reused` / `embedded` 是这一条规矩的例外，而且是唯一的
 * 例外——它们说的不是「索引现在什么样」，是「刚才那几分钟里发生了什么」，作业一结束
 * 就没有第二个地方能问到了；`GET /search/index` 回来的 `chunks` 是两者之和，拆不开。
 *
 * 失败时 409 = 还没配好、502 = 服务商那头出事，两条后端都带一句中文，`failure.detail`
 * 就是那句话，**原样往上带**。
 */
export async function rebuildSearchIndex(): Promise<IndexRebuild> {
  const answered = await request("/search/index/rebuild", "POST");
  if (!answered.ok) return answered;
  const ledger = parseRebuildLedger(answered.payload);
  return ledger === null
    ? {
        ok: false,
        failure: {
          kind: "invalid_response",
          detail: "POST /search/index/rebuild 的响应不是重建结果的形状。",
        },
      }
    : { ok: true, reused: ledger.reused, embedded: ledger.embedded };
}
