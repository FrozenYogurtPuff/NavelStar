import type { SearchGroup, SearchHit, SearchResults } from "../api/writes";

/**
 * 测试里拼一份 `GET /search` 的回包：`groups` 照 `hits` 里挨着的类数出来（同后端 `search_work`，单子 FINDWRITE 第 1 节）。`more` 按类给（默认 0）。
 * 夹具不许比真回包少一格：`groups` 漏了，`isSearchResults` 认成读不懂的回包。
 */
export function searchResultsOf(
  query: string,
  hits: SearchHit[],
  more: Partial<Record<SearchHit["kind"], number>> = {},
): SearchResults {
  const groups: SearchGroup[] = [];
  for (const hit of hits) {
    const last = groups.at(-1);
    if (last !== undefined && last.kind === hit.kind) last.count += 1;
    else groups.push({ kind: hit.kind, count: 1, more: more[hit.kind] ?? 0 });
  }
  return { query, truncated: groups.some((group) => group.more > 0), hits, groups };
}
