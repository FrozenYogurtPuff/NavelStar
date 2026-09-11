import type { WorkText } from "../changeList";

/**
 * 「这个变更集我已经打过点了」这件事，跨面板重挂还记得——**但只在正文没动过的
 * 前提下算数**。
 *
 * 作者 2026-09-11 的裁决叫「记住，但正文变了就再存」：
 *
 * ```
 * 历史
 *   ┌ 应用变更前   10:02   ← 第一次采纳（失败了）
 *   │  （重开面板，正文没动过）
 *   └ 应用变更前   10:02   ← 沿用同一个点，不新增
 *
 * 历史
 *   ┌ 应用变更前   10:02   ← 第一次采纳（失败了）
 *   ├ 应用变更前   10:09   ← 中间作者自己改过正文，所以新存一个
 * ```
 *
 * 「只记住 setId」那个更省事的办法**作者没有选**：作者要是在两次尝试之间改过正文，
 * 那个旧的点就不再是「改之前的样子」了，沿用它等于把作者自己写的那几个字扔在点的
 * 外面。所以记忆是两半——**setId + 当时的正文指纹**，两半都对得上才算数。
 *
 * 为什么是 `sessionStorage`（照 `history/restoreNotice.ts` 那一套）：它的寿命正好是
 * 「这个标签页这一次」，和「面板重挂一次」是同一个量级；换成 `localStorage` 就得自己
 * 写一套过期，而没人会记得去清。
 *
 * **取不到就是「没有记忆」，也就是照旧再打一个点。** 绝不许兜成「就当打过了」：
 * 多一个点是安全的一侧（存档多一份），少一个点是作者回不去。
 */

/** 带命名空间，免得和别人放在同一个 `sessionStorage` 里的键撞上。 */
export const POINT_MEMORY_KEY = "navelstar.agent.point-memory";

/**
 * `sessionStorage` 在无痕窗口、或作者在浏览器里关掉了站点数据时**取用本身就会抛**，
 * 不只是回 null。一个「少发一次 POST」的优化，不值得为它把面板炸掉。
 */
function storeOf(store: Storage | null | undefined): Storage | null {
  if (store !== undefined) return store;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** 一张表按键排好序之后的样子。键的插入顺序不该改变指纹——那是同一份正文。 */
function tableOf(table: Record<string, string>): string {
  return JSON.stringify(
    Object.keys(table)
      .sort()
      .map((key) => [key, table[key]]),
  );
}

/** FNV-1a，32 位。 */
function fnv1a(text: string): number {
  let acc = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    acc = Math.imul(acc ^ text.charCodeAt(at), 0x01000193);
  }
  return acc >>> 0;
}

/**
 * djb2（xor 变体），32 位。**混法和 `fnv1a` 不一样**，不是同一个函数换个初值。
 *
 * 这句话现在有人守着：`pointMemory.test.ts` 里「一条混法撞了，另一条还拦得住」拿的是
 * 一对**真的在 FNV-1a 上撞车**的正文——把这里换成 `return fnv1a(text);`，那一对的指纹
 * 就完全相等，那条当场红。
 */
function djb2(text: string): number {
  let acc = 5381;
  for (let at = 0; at < text.length; at += 1) {
    acc = Math.imul(acc, 33) ^ text.charCodeAt(at);
  }
  return acc >>> 0;
}

/** 32 位无符号数写成八位十六进制。 */
function hex(value: number): string {
  return value.toString(16).padStart(8, "0");
}

/**
 * 「现在屏幕上这份正文」的指纹。
 *
 * **只算 `chapters` 和 `nodeBodies` 两张表**——`WorkText` 里能枚举的就这两张。
 * 卡片正文（`cardTextAt`）、时刻（`timePoint`）、在场区间（`cardExistence`）、
 * 计划节点（`planNode`）、关系（`relation`）在那个类型里**是函数，不是表**（见
 * `changeList.ts` 里那几段：卡 × 时刻是个乘积，接线层没法预先铺平），枚举不出来，
 * 所以**指纹不覆盖它们**：作者只改了一张卡的描述、正文一个字没动，这里会答「没变」，
 * 于是沿用那个旧点。这条残余是**明知的、有界的**——把话说小：它护的是章正文和
 * 节点正文，不是整本书。
 *
 * 不存正文原文、只存指纹：`sessionStorage` 是有配额的，整本书塞进去迟早写不下，
 * 而写不下就退回「没有记忆」，那道门等于白开。
 *
 * 哈希用的是**两条混法不同的 32 位滚动哈希拼起来**（FNV-1a + djb2），一共 64 位。
 * 只用一条 32 位的也够快，但撞上的那一侧是**不安全**的一侧：两份不同的正文撞出
 * 同一个指纹，就会把「作者改过」判成「没改过」，少打一个点。加第二条几乎不要钱。
 */
export function workFingerprint(work: Pick<WorkText, "chapters" | "nodeBodies">): string {
  // ~~两张表各带一个前缀，免得「章 a 写着 x」和「节点 a 写着 x」串成同一个串。~~
  // 真正让两张表分得开的既不是这两个字母、也不是那个空格：`tableOf` 出来的永远是一个
  // **自带边界**的 JSON 数组——外层那个 `[` 只在末尾闭合一次，值里的 `[` `]` `"` 全在
  // 转义过的字符串内部，所以换一个断点切出来的左半截根本不是一个合法的数组。前缀和
  // 空格是不花钱的第二道保险，留着；但它们不是这条性质的承重墙（124-FE 量的）。
  const canonical = `c${tableOf(work.chapters)} n${tableOf(work.nodeBodies)}`;
  return `${hex(fnv1a(canonical))}${hex(djb2(canonical))}`;
}

/** 记忆本身：setId → 打那个点的时候正文长什么样。 */
function heldOf(target: Storage): Record<string, string> {
  try {
    const raw = target.getItem(POINT_MEMORY_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    return parsed as Record<string, string>;
  } catch {
    // 取用抛了、或者存进去的不是 JSON。当作没有记忆——安全的一侧。
    return {};
  }
}

/**
 * 打点成功之后记一笔。记不下就算了：下次重挂会多打一个点，仅此而已。
 *
 * 不删旧的：一个标签页这一次里能采纳的变更集是几十条量级，每条几十个字节；真写满
 * 了配额，`setItem` 抛出来被这里吞掉，结果也只是退回「没有记忆」。
 */
export function rememberPoint(
  setId: string,
  fingerprint: string,
  store?: Storage | null,
): void {
  const target = storeOf(store);
  if (target === null) return;
  try {
    target.setItem(
      POINT_MEMORY_KEY,
      JSON.stringify({ ...heldOf(target), [setId]: fingerprint }),
    );
  } catch {
    // 配额满、或写入被拦。没有值得升级的后果。
  }
}

/**
 * 记忆里这个 set 的点还作数吗？
 *
 * **取不到记忆 = 不作数**（照旧再打一个点）。这一行是整块的方向所在：翻成 `true`
 * 就成了「取不到就当打过了」，无痕窗口里的作者从此一个点都没有。
 */
export function pointStillFits(
  setId: string,
  fingerprint: string,
  store?: Storage | null,
): boolean {
  const target = storeOf(store);
  if (target === null) return false;
  return heldOf(target)[setId] === fingerprint;
}
