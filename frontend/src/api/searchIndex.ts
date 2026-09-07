import { request, type WriteFailure } from "./writes";

/**
 * 向量索引的状态与重建。
 *
 * 和 `settings.ts` 分开，因为这两条不是设置：`GET /search/index` 读的是**这个作品包
 * 磁盘上那个索引文件**的实况（建过没有、几段、拿哪一档的哪个模型建的、和现在的作品
 * 对不对得上），`POST /search/index/rebuild` 是一次分钟级的作业。
 *
 * 这一层最要紧的一件事：**`stale` / `mismatch` / `reason` 是后端的结论，照抄。**
 * payload 里同时有 `indexedRevision` 和 `currentRevision`，两个数摆在一起，写一句
 * `indexed !== current` 的诱惑很大——那就是第二个判据，而它会在写入链还没落盘的那
 * 几百毫秒里说谎（作者刚敲的字已经进了 revision，索引当然还没跟上，界面于是在他
 * 每敲一个字的时候闪一下「已过期」）。两个数在这里只是**给作者看的凭据**，不是
 * 给代码比的。
 */

/**
 * `index_status()` 回来的那九个字段（`backend/vector_index.py`）。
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
  /** 作品现在是哪一版。**摆着给作者看，不参与任何判断**，见文件头。 */
  currentRevision: number;
  chunks: number;
  /** 后端的结论：作品变过了。**不是这一侧比两个 revision 比出来的。** */
  stale: boolean;
  /** 后端的结论：索引是拿另一档/另一个模型建的，或者那一档已经没了。 */
  mismatch: boolean;
  /** 「为什么现在用不了」那一句中文，**原样显示**。一切正常时是 `null`。 */
  reason: string | null;
};

export type IndexStatusLoad =
  | { ok: true; status: SearchIndexStatus }
  | { ok: false; failure: WriteFailure };

export type IndexRebuild = { ok: true } | { ok: false; failure: WriteFailure };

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
    reason: nullableString(held.reason),
  };
}

export async function fetchIndexStatus(): Promise<IndexStatusLoad> {
  // `?package=` 不传，和 `/settings/model` 同一条：后端有默认选中包，多传一个参数
  // 就是多一处能和它分家的地方。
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
 * 重建索引。**分钟级的一次作业**（作者本机 ollama、`qwen3-embedding:0.6b`、600 段
 * 中文实测 37.7 秒；一本一百万字的书要好几分钟）。
 *
 * **这里不加超时。** `writes.ts` 的 `attempt()` 用的是裸 `fetch`，没有超时——那是对的：
 * 加一个的话，正常建到一半的索引会被界面判成失败，而后端那一边照样把它建完，于是
 * 作者面对的是一句「失败了」和一个其实建好了的索引。
 *
 * 成功回的是 `{chunks, model, profileId, indexedRevision}`，这一侧**不读它**：状态以
 * 重新读一次 `GET /search/index` 为准（磁盘上那一份才是真的）。失败时 409 = 还没配好、
 * 502 = 服务商那头出事，两条后端都带一句中文，`failure.detail` 就是那句话，**原样往上带**。
 */
export async function rebuildSearchIndex(): Promise<IndexRebuild> {
  const answered = await request("/search/index/rebuild", "POST");
  return answered.ok ? { ok: true } : answered;
}
