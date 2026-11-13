import { API_BASE } from "./client";

/**
 * 服务现在是哪一版（作者 11-13「更新后……看着好像回到了一个更早的版本」，单子 order-stale-page-cache）：`GET /app/version` → `{version}`，
 * 打包版是包的版本（`local-42` 那样），开发时是 `"dev"`。页面拿它和自己打包时记下的版本比（`staleVersion.ts`），对不上就是浏览器给的旧页面。
 *
 * - 这一次请求自己**不许走缓存**（`cache: "no-store"`）：问的就是「服务现在是哪一版」，缓存里的答案没有意义。
 * - 读不到、认不出就是 `null`（不比）：这一条只是兜底，读不到不该挡住作者打开书，也不该凭空刷新页面。
 */
export function parseAppVersion(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const version = (payload as { version?: unknown }).version;
  return typeof version === "string" && version.trim() !== "" ? version : null;
}

export async function fetchAppVersion(): Promise<string | null> {
  try {
    const response = await fetch(`${API_BASE}/app/version`, { cache: "no-store" });
    if (!response.ok) return null;
    return parseAppVersion(await response.json());
  } catch {
    return null;
  }
}
