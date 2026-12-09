import { API_BASE } from "./client";
import type { components } from "./schema";
import { WRITE_HEADERS } from "./writeHeader";

/**
 * 最近一次升级的结果（本地更新包自动升级，作者 10-27；后端 `backend/updater.py` 写在运行文件夹的 `data/update-result.json`）：页面打开后读一次，
 * 作者还没看过就提示一次（`UpdateNotice`），关掉就记成看过了。
 *
 * - `GET /update/status` → `{result: null | {kind, fromVersion, toVersion, reason, at, seen}}`；
 * - `POST /update/seen` → `{seen}`。
 *
 * 形状照生成的 `UpdateStatus`；认不出就当没有——这一条提示可有可无，读不到不该挡住作者打开书，也不该画一条编出来的话。
 */
export type UpdateResult = components["schemas"]["UpdateResult"];

const KINDS: readonly UpdateResult["kind"][] = ["upgraded", "rolled_back", "unused"];

const nullableString = (value: unknown): value is string | null => value === null || typeof value === "string";

export function parseUpdateStatus(payload: unknown): UpdateResult | null {
  if (typeof payload !== "object" || payload === null) return null;
  const result = (payload as { result?: unknown }).result;
  if (typeof result !== "object" || result === null) return null;
  const held = result as Record<string, unknown>;
  if (!KINDS.includes(held.kind as UpdateResult["kind"]) || typeof held.seen !== "boolean") return null;
  if (![held.fromVersion, held.toVersion, held.reason, held.at].every(nullableString)) return null;
  return {
    kind: held.kind as UpdateResult["kind"],
    fromVersion: held.fromVersion as string | null,
    toVersion: held.toVersion as string | null,
    reason: held.reason as string | null,
    at: held.at as string | null,
    seen: held.seen,
  };
}

export async function fetchUpdateStatus(): Promise<UpdateResult | null> {
  try {
    const response = await fetch(`${API_BASE}/update/status`);
    if (!response.ok) return null;
    return parseUpdateStatus(await response.json());
  } catch {
    return null;
  }
}

export async function markUpdateSeen(): Promise<void> {
  try {
    // 不经 `attempt`：写请求要的那个头自己带（`writeHeader.ts`，单子 WRITEHEADER）。
    await fetch(`${API_BASE}/update/seen`, { method: "POST", headers: { ...WRITE_HEADERS } });
  } catch {
    // 记不上就算了：下次打开再提示一次，比让作者看见一句报错好。
  }
}

/** 提示那一句（单子原话）：升级成功 / 没成功已回到旧版本 / 包没用上。 */
export function updateNoticeText(result: UpdateResult): string {
  const reason = result.reason ?? "原因没记下来";
  switch (result.kind) {
    case "upgraded":
      return `已经升级到 ${result.toVersion ?? "新版本"}（原来是 ${result.fromVersion ?? "旧版本"}）`;
    case "rolled_back":
      return `这次升级没成功，已经回到 ${result.fromVersion ?? "旧版本"}：${reason}`;
    case "unused":
      return `update 文件夹里的包没用上：${reason}`;
  }
}
