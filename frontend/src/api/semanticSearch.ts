import { SEARCH_HIT_KINDS, request, type Fetched, type SearchHitKind } from "./writes";

/**
 * `GET /search/semantic`——**按意思找**的那一条。
 *
 * 和 `GET /search` 是两件事，不是同一件事的两种排法：关键词那条在后端内存里做一次
 * 全量扫描，回来的是「这个词在哪几处出现过」，`count` 是次数；这一条要把作者敲的
 * 那句话拿去本机 ollama 算一次向量，再和磁盘上那份索引比余弦距离，回来的是「这几
 * 段的意思和它最近」，`score` 是距离。**两个数不可比**，所以这一层不提供任何把两
 * 份结果合起来的东西——合起来就得有一个排序键，而那个键两边都没有。
 *
 * 类型是**手写的**，不是从 `schema.ts` 里取的：那份生成文件里到现在还没有这两个
 * 模型（`grep -n Semantic frontend/src/api/schema.ts` 一条都没有），而重新生成它归
 * 另一条流程管。手写这一份的规矩照 `searchIndex.ts`：**形状不对就具名拒绝，不凑一
 * 份出来。**
 *
 * 和线上那份合同有一处对不上，写在这里免得下一个人以为是笔误：`SemanticSearchHit`
 * 的 `kind` 在 openapi 里是个**裸 `string`**（`SearchHit.kind` 是六值枚举）。实际
 * 到得了线上的仍然只有那六种——`backend/semantic_search.py` 的 `_hit()` 拿一张六项
 * 的字典去换集合名，换不到就回 `None`，那一条根本不进 `hits`。但类型是松的，所以
 * 这一侧照 `isSearchHit` 的口径自己认一遍：认不出来的 `kind` 一路传下去，会变成一
 * 个点了没反应的按钮（`search.ts` 的 `jumpToHit` 对这六种穷举）。
 */

export type SemanticSearchHit = {
  kind: SearchHitKind;
  id: string;
  title: string;
  path: string;
  field: string;
  timePointId: string | null;
  /**
   * 余弦相似度。**必须画到屏幕上**，见 `SearchLayer.tsx` 里语义那一段。
   *
   * 真机上的理由：作者搜「老鸦」（全书没有这两个字），回来的第一条是「北衙」，
   * 0.534——鸦和衙在这个模型的向量空间里挨得近，而 0.48 那道地板放它过去了。
   * 藏掉这个数，这种结果就变成了没法解释的噪音。
   */
  score: number;
  excerpt: string;
};

export type SemanticSearchResults = {
  query: string;
  /** 后端的结论：这一次到底能不能按意思找。假的时候 `reason` 说为什么。 */
  available: boolean;
  /**
   * 后端的结论：这个 Embedding 模型有没有校准过的分数地板。
   *
   * **假的时候后端根本没做分数过滤**（`semantic_search.py` 里 `floor is None` 那一
   * 支不筛），回来的是全库最接近的前 N 段，几乎一定夹着不相关的东西。所以这一位
   * 决定的是那句话**显不显眼**，不是显不显示。
   */
  calibrated: boolean;
  /** 后端的结论：索引建在这次改动之前。**不是这一侧比两个 revision 比出来的。** */
  stale: boolean;
  /** 「为什么」那一句中文，**原样显示**。一切正常时是 `null`。 */
  reason: string | null;
  truncated: boolean;
  hits: SemanticSearchHit[];
};

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function parseHit(value: unknown): SemanticSearchHit | null {
  const held = record(value);
  if (held === null) return null;
  if (!SEARCH_HIT_KINDS.includes(held.kind as SearchHitKind)) return null;
  if (typeof held.id !== "string") return null;
  if (typeof held.title !== "string") return null;
  if (typeof held.path !== "string") return null;
  if (typeof held.field !== "string") return null;
  if (held.timePointId !== null && typeof held.timePointId !== "string") return null;
  if (typeof held.score !== "number") return null;
  if (typeof held.excerpt !== "string") return null;
  return {
    kind: held.kind as SearchHitKind,
    id: held.id,
    title: held.title,
    path: held.path,
    field: held.field,
    timePointId: held.timePointId,
    score: held.score,
    excerpt: held.excerpt,
  };
}

/**
 * 形状不对就**具名拒绝**。
 *
 * 三个布尔一个都不许猜，和 `parseIndexStatus` 同一条理由，而且这里更险：凑出来的
 * 那一份长成 `{available: false, reason: null}`——屏幕上是一段没有结果也没有原因的
 * 空白，作者会读成「这本书里没有意思相近的东西」，然后再也不来按这一格。`calibrated`
 * 猜成 `true` 更糟：那等于替后端宣布「这些分数是校准过的」，而它恰恰是没校准的那
 * 一档，屏幕上于是少了唯一一句提醒他「下面这几条可能全都不相关」的话。
 */
function parseSemanticResults(payload: unknown): SemanticSearchResults | null {
  const held = record(payload);
  if (held === null) return null;
  if (typeof held.query !== "string") return null;
  if (typeof held.available !== "boolean") return null;
  if (typeof held.calibrated !== "boolean") return null;
  if (typeof held.stale !== "boolean") return null;
  if (typeof held.truncated !== "boolean") return null;
  if (held.reason !== null && typeof held.reason !== "string") return null;
  if (!Array.isArray(held.hits)) return null;
  const hits: SemanticSearchHit[] = [];
  for (const one of held.hits) {
    const hit = parseHit(one);
    if (hit === null) return null;
    hits.push(hit);
  }
  return {
    query: held.query,
    available: held.available,
    calibrated: held.calibrated,
    stale: held.stale,
    reason: held.reason,
    truncated: held.truncated,
    hits,
  };
}

/**
 * 按意思找一次。
 *
 * **不带 `limit`。** 和 `searchWork` 同一条：那个数归后端，前端带一个就是第二份会
 * 各自漂的默认值；这一次有没有被切掉尾巴，回包里的 `truncated` 就是答案。
 *
 * **空词这一侧不发。** 和关键词那条正好相反，理由也正好是它的反面：关键词那一次是
 * 本机内存里的一次扫描，发出去几乎不花什么，而回包里那个 `query` 恰好是界面分辨
 * 「还没搜」和「搜了没有」的唯一依据；这一条每发一次都是一次真的模型调用，要花作
 * 者自己的算力，而空词算出来的那个向量不指向任何东西。拦在调用它的地方（见
 * `SearchLayer.tsx` 那一段），不拦在这里——这一层只管「打出去、把回来的东西认一遍」。
 */
export async function searchSemantic(query: string): Promise<Fetched<SemanticSearchResults>> {
  const answered = await request(`/search/semantic?q=${encodeURIComponent(query)}`, "GET");
  if (!answered.ok) return answered;
  const results = parseSemanticResults(answered.payload);
  return results === null
    ? {
        ok: false,
        failure: {
          kind: "invalid_response",
          detail: "GET /search/semantic 的响应不是语义检索结果的形状。",
        },
      }
    : { ok: true, value: results };
}
