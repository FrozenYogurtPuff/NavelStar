/**
 * 请求失败时「为什么」那一截的共用说法（单 copy-pass A 段补 1 / 补 2、B 段「出错」那一行）。
 *
 * 历史面板、协作栏、导出、搜索、导入、迁移、作品包、写入队列从前各有一份 `reasonOf`，兜底那一支各写各的「服务返回了错误：{detail}」
 * 「服务返回了 {码}：{detail}」——detail 是英文时英文上屏，是中文时前面又叠一层前缀。现在兜底一律走这里：
 *  - 后端给了中文（`detail` 里有一个非 ASCII 的字）：原样用，它本来就是给作者看的一句话；
 *  - 纯 ASCII（英文内部话、空的）：不上屏，说通用一句；带状态码的说「请求失败（{码}），请重试。」。
 * 各处认得的几种（连不上、包不在、名单过期……）照旧各自说，认不出的才落到这里。
 *
 * 失败句一律「{操作}失败：{原因}」，句号只有一个（`failedLine`）。
 */

/** 一个字都不是中文（全在 ASCII 里）：后端那句英文原样摆出来作者看不懂。 */
export const isAscii = (text: string): boolean => /^[\x00-\x7f]*$/.test(text);

/** 认不出、又没有中文可说时的那一句（单 copy-pass A 段第 3 条的例句）。 */
export const GENERIC_FAILURE_SENTENCE = "请求失败，请重试。";

/** 请求根本没回来（后端没起、网关 502–504）：各处同一句（协作栏 `agent/errors.ts` 的 `UNREACHABLE_SENTENCE` 也是它）。 */
export const UNREACHABLE_REASON = "无法连接本机服务。";

/**
 * 句末补一个句号；已经有句末标点就不补（单 copy-pass A 段第 2 条：两个句号）。
 * 原因句有的自带「。」（回包形状不对那一类 `…的响应形状不对。`、通用那一句），有的不带（后端那几句）：拼的那一处不该猜。
 */
export function endSentence(text: string): string {
  return /[。！？]$/.test(text) ? text : `${text}。`;
}

/**
 * 失败句：「{前缀}{原因}」收成一句，句号只有一个（`endSentence`）。前缀一律这里加，后端那句只放原因（CONTROL 11-12）——
 * ~~原因已带同一个前缀就不叠~~（下游补丁不留，be 在源头去掉了 detail / why / plain 里的「撤回删除失败：」）。
 */
export function failedLine(prefix: string, reason: string): string {
  return endSentence(`${prefix}${reason}`);
}

/** 认不出的那几种失败（各处 `reasonOf` 的兜底）：中文 detail 原样，纯 ASCII 说通用一句（有状态码带上码）。 */
export function serverFailureReason(failure: { readonly kind: string; readonly detail: string }): string {
  if (!isAscii(failure.detail)) return failure.detail;
  const status = /^http_(\d+)$/.exec(failure.kind)?.[1];
  return status === undefined ? GENERIC_FAILURE_SENTENCE : `请求失败（${status}），请重试。`;
}

/** 连不上说 `UNREACHABLE_REASON`，别的照 `serverFailureReason`：没有自己认得的几种的那几处直接用它。 */
export function failureReason(failure: { readonly kind: string; readonly detail: string }): string {
  return failure.kind === "unreachable" ? UNREACHABLE_REASON : serverFailureReason(failure);
}
