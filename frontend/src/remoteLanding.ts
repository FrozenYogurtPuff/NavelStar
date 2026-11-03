/**
 * 后端写了书以后，把读回来的那一份接到屏幕上（会话的 `landRemoteWork`，设计 `docs/ai-decide/design-adopt-on-backend.md` 4.1 第 4 步）：**三方合并**。
 *
 * 每一片拿三份：
 * - `local`：屏幕上那一份，可能压着作者还没存进包里的改动（合并器里的、在路上的、乐观先改了的）；
 * - `base`：这次之前写入链里那一片的已确认值（包里原来是什么）；
 * - `remote`：刚从后端读回来的那一份（包里现在是什么）。
 *
 * 规矩一格一格算：后端没动过的格（`remote` 同 `base`）留屏幕上那一份——作者没碰过的照旧是包里那一份，碰过的那一笔还排着；作者没动过的格
 * （`local` 同 `base`）换成后端那一份；两边都是对象就逐键再算；两边都是一行行带 id 的就逐行算（后端删掉的行删掉、后端新加的行加上、作者新建还没存
 * 的行留着）；**两边都动了同一格**（按钮那一路靠冻结走不到，AI 那一路作者恰好在同一格动了手）留屏幕上那一份：那一笔还在写入链上，落定以后包里就是它，
 * 屏幕换成后端那一份反倒和马上要存进去的对不上。~~整份换成读回来的那一份（`reloadWork`）~~：那是还原、导入用的，草稿和排着的改动一并丢掉。
 */

/** 结构比较：同一份 JSON 值。`undefined` 只等于 `undefined`（「这一格不在」）。 */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((one, index) => same(one, other[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && same(left[key], right[key]));
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 一列带 id 的行（节拍、计划节点、对应正文……）：每一个都是对象、都有字符串 `id`。空的一列也算（三份里有一份不空才认得出是不是行）。 */
const isRows = (value: unknown): value is { id: string }[] =>
  Array.isArray(value) && value.every((one) => isPlainObject(one) && typeof one.id === "string");

/** 一格（任意 JSON 值，`undefined` = 这一格不在）三方合并。 */
function rebaseValue(local: unknown, base: unknown, remote: unknown): unknown {
  if (same(remote, base)) return local;
  if (same(local, base)) return remote;
  if (isPlainObject(local) && isPlainObject(base) && isPlainObject(remote)) return rebaseObject(local, base, remote);
  if (isRows(local) && isRows(base) && isRows(remote)) return rebaseRows(local, base, remote);
  return local;
}

function rebaseObject(
  local: Record<string, unknown>,
  base: Record<string, unknown>,
  remote: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(local), ...Object.keys(base), ...Object.keys(remote)]);
  for (const key of keys) {
    const merged = rebaseValue(local[key], base[key], remote[key]);
    if (merged !== undefined) out[key] = merged;
  }
  return out;
}

/** 一个值的三方合并（见抬头）。 */
export function rebase<T>(local: T, base: T, remote: T): T {
  return rebaseValue(local, base, remote) as T;
}

/**
 * 一列行的三方合并，按 `keyOf` 认是不是同一行（缺省按 `id`）：
 *
 * - 三份里都有：逐格合并（`rebase`）；
 * - 包里原来有、后端删了：删（作者在上面还排着的改动跟着作废——那一笔落到一样已经不在的东西上；要留住的作者的字由调用方先拿走，见 10.2）；
 * - 包里原来有、屏幕上已经没了（作者删了、那一笔还排着）：照旧没有；
 * - 包里原来没有、后端加了（撤回删除放回来的那一行）：加上；
 * - 包里原来没有、只在屏幕上（作者新建还没存）：留着。
 *
 * **次序照读回来的那一份**（同 `reloadWork` 整份换上时的次序：后端放回来的那一行落在它原来那个位置上），作者新建还没存的那几行接在末尾。~~次序照屏幕
 * 上那一份、后端新加的接在末尾~~：撤回删章放回来的那一章就排到了整组最后（数组里的先后，`position` 是对的），照数组先后列的那几处（章树测试里那一份
 * `chaptersInVolume`）就错了。
 */
export function rebaseRows<T>(
  local: readonly T[],
  base: readonly T[],
  remote: readonly T[],
  keyOf: (row: T) => string = (row) => (row as { id: string }).id,
): T[] {
  const baseOf = new Map(base.map((row) => [keyOf(row), row]));
  const localOf = new Map(local.map((row) => [keyOf(row), row]));
  const remoteKeys = new Set(remote.map(keyOf));
  const out: T[] = [];
  for (const row of remote) {
    const key = keyOf(row);
    const mine = localOf.get(key);
    const was = baseOf.get(key);
    if (was !== undefined && mine === undefined) continue;
    out.push(mine === undefined ? row : rebase(mine, was ?? row, row));
  }
  for (const row of local) {
    const key = keyOf(row);
    if (!remoteKeys.has(key) && !baseOf.has(key)) out.push(row);
  }
  return out;
}

/** 一张按 id 记的表（每章的节拍、每章的正文已存值……）三方合并：键是行，值逐个 `rebase`；后端删掉的键删掉、后端新加的键加上。 */
export function rebaseRecord<V>(
  local: Readonly<Record<string, V>>,
  base: Readonly<Record<string, V>>,
  remote: Readonly<Record<string, V>>,
): Record<string, V> {
  return rebaseObject(local, base, remote) as Record<string, V>;
}

/** 包里原来有、读回来没有了的那几个 id（后端这一趟删掉的）。 */
export function removedKeys<T>(base: readonly T[], remote: readonly T[], keyOf: (row: T) => string): string[] {
  const now = new Set(remote.map(keyOf));
  return base.map(keyOf).filter((key) => !now.has(key));
}
