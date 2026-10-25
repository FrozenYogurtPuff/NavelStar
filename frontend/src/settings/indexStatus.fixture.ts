import type { SearchIndexStatus } from "../api/searchIndex";

/**
 * `GET /search/index` 的一份答复。**形状照 `backend/vector_index.py` 的
 * `index_status()` 实物抄：十个键，一个不多一个不少。**（`mismatchKind` 2026-10-26 加的：`mismatch: true` 的桩
 * 要连它一起给，后端从不回 `mismatch: true` 而 `mismatchKind: null`。）
 *
 * 单独成文件而不是在每个桩里各抄一份，是因为它现在有八处要用：设置面板一挂上去就
 * 会读一次索引状态，于是每一个渲染 `ModelPanel` 的测试都得有这条路由——抄八份，后端
 * 改一个字段名，八份里改对几份没人知道，而没改到的那几份会**继续绿**（桩子答的是
 * 旧形状，代码读的也是旧形状，两边一起错开真后端）。
 *
 * 缺省这一份是**一切正常**：建好了、和作品对得上、`reason` 是 `null`。桩子的缺省
 * 状态得是「没什么要说的」，否则每一个和索引无关的测试都会在屏幕上多出一句报错，
 * 而它们各自的断言会开始绕着那句话走。
 */
export function indexStatus(over: Partial<SearchIndexStatus> = {}): SearchIndexStatus {
  return {
    built: true,
    model: "gpt-4o-mini",
    profileId: "profile-a",
    indexedRevision: 1,
    currentRevision: 1,
    chunks: 12,
    stale: false,
    mismatch: false,
    mismatchKind: null,
    reason: null,
    ...over,
  };
}
