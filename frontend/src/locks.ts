import type { LockKind, LockRef, Work } from "./types";

/**
 * 锁定（作者 10-21）的有效锁：显式锁本身，加上它底下的每一样（后端 `backend/locks.py` 的 `effective_locks`，两边用同一份对拍用例
 * `contracts/effective-locks-golden.json` 守着）。
 *
 * 层级：卷 → 章 → 节拍；故事线 → 计划节点 → 子节点；分组 → 时间点（时间轴的上一级只会是分组）；设定卡 / 关系卡 → 它的每一版（最初那一版
 * `origin`，再加有描述快照或字段值的那几个时间点）；参考资料单独一层。库里、`GET /work` 的 `locks` 里只有显式的。
 *
 * 点一下（层次多选那一套）是后端算的（`POST /locks/toggle`，回这一下之后的显式锁），这里只算「此刻锁没锁」。
 */

/** 能锁的几种，先后同后端 `LOCK_KINDS`（也是排序的先后）。 */
export const LOCK_KINDS: readonly LockKind[] = [
  "volume",
  "chapter",
  "beat",
  "story_line",
  "plan_node",
  "time_point",
  "card",
  "card_version",
  "material",
];

/** 卡的最初那一版的版本键（同后端 `ORIGIN_VERSION`）。 */
export const ORIGIN_VERSION = "origin";

export type LockWork = Pick<Work, "volumes" | "chapters" | "lines" | "nodes" | "timeNodes" | "concepts" | "relations" | "materials">;

/** 一把锁的键：`kind:id`，卡的某一版另接 `:版本键`。`effectiveLocks` 回的就是这些键。 */
export function lockKey(ref: Pick<LockRef, "kind" | "id"> & { versionKey?: string | null }): string {
  return ref.versionKey ? `${ref.kind}:${ref.id}:${ref.versionKey}` : `${ref.kind}:${ref.id}`;
}

type CardLike = { snapshots?: Record<string, string>; fieldValues?: Record<string, Record<string, unknown>> };

/** 一张卡有哪几版：最初那一版，再加有描述快照或字段值的那几个时间点（按 id 排）。 */
export function cardVersions(card: CardLike): string[] {
  const keys = new Set<string>();
  for (const key of Object.keys(card.snapshots ?? {})) if (key) keys.add(key);
  for (const byTime of Object.values(card.fieldValues ?? {})) {
    for (const key of Object.keys(byTime ?? {})) if (key) keys.add(key);
  }
  keys.delete(ORIGIN_VERSION);
  return [ORIGIN_VERSION, ...[...keys].sort()];
}

/** 每一样（键）底下直接的那几样（键）。 */
function childrenOf(work: LockWork): Map<string, string[]> {
  const children = new Map<string, string[]>();
  const link = (parent: string, child: string) => {
    const list = children.get(parent);
    if (list) list.push(child);
    else children.set(parent, [child]);
  };
  const volumes = new Set(work.volumes.map((volume) => volume.id));
  for (const chapter of work.chapters) {
    const key = lockKey({ kind: "chapter", id: chapter.id });
    if (chapter.volumeId !== null && volumes.has(chapter.volumeId)) link(lockKey({ kind: "volume", id: chapter.volumeId }), key);
    for (const beat of chapter.beats) link(key, lockKey({ kind: "beat", id: beat.id }));
  }
  const lines = new Set(work.lines.map((line) => line.id));
  const nodes = new Set(work.nodes.map((node) => node.id));
  for (const node of work.nodes) {
    const key = lockKey({ kind: "plan_node", id: node.id });
    if (node.parentId !== null && nodes.has(node.parentId)) link(lockKey({ kind: "plan_node", id: node.parentId }), key);
    else if (lines.has(node.lineId)) link(lockKey({ kind: "story_line", id: node.lineId }), key);
  }
  const times = new Set(work.timeNodes.map((node) => node.id));
  for (const node of work.timeNodes) {
    if (node.parentId !== null && times.has(node.parentId)) {
      link(lockKey({ kind: "time_point", id: node.parentId }), lockKey({ kind: "time_point", id: node.id }));
    }
  }
  for (const card of [...work.concepts, ...work.relations]) {
    const key = lockKey({ kind: "card", id: card.id });
    for (const version of cardVersions(card)) link(key, lockKey({ kind: "card_version", id: card.id, versionKey: version }));
  }
  return children;
}

/** 此刻锁着的每一样（`lockKey` 的键）：显式锁本身，加上它底下的每一样。 */
export function effectiveLocks(work: LockWork, locks: readonly LockRef[]): Set<string> {
  const children = childrenOf(work);
  const out = new Set<string>();
  const stack = locks.map((ref) => lockKey(ref));
  while (stack.length > 0) {
    const key = stack.pop() as string;
    if (out.has(key)) continue;
    out.add(key);
    stack.push(...(children.get(key) ?? []));
  }
  return out;
}
