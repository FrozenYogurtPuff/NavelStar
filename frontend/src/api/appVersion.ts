import { API_BASE } from "./client";
import type { components } from "./schema";

/**
 * 服务现在是哪一版（作者 11-13「更新后……看着好像回到了一个更早的版本」，单子 order-stale-page-cache）：`GET /app/version` → `{version}`，
 * 便携版是包的版本号（`20261113-1a89081` 那样，日期-短 sha），开发时是 `"dev"`。页面拿它和自己打包时记下的版本比（`staleVersion.ts`），对不上就是浏览器给的旧页面。
 *
 * - 这一次请求自己**不许走缓存**（`cache: "no-store"`）：问的就是「服务现在是哪一版」，缓存里的答案没有意义。
 * - 读不到、认不出就是 `null`（不比）：这一条只是兜底，读不到不该挡住作者打开书，也不该凭空刷新页面。
 * - 形状照生成的 `AppVersionResponse`（be 6a3079f，合同 `contracts/app-version.json`）；便携版那个版本号和打包时设进页面的 `VITE_APP_VERSION` 是同一个。
 */
type AppVersionResponse = components["schemas"]["AppVersionResponse"];

export function parseAppVersion(payload: unknown): AppVersionResponse["version"] | null {
  if (typeof payload !== "object" || payload === null) return null;
  const version = (payload as Partial<Record<keyof AppVersionResponse, unknown>>).version;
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

/**
 * 这一版的版本号和更新说明（EXP-BATCH46 第 2 条，作者 12-08 批）：`GET /app/changelog` → `{version, changelog}`。设置里「关于」那一页、升级提示的
 * 「看看改了什么」读它。`changelog` 是 Markdown 原文（包里 `versions/<版本>/CHANGELOG.md`，出包时签名之前放进去）；开发时没有，是空串——
 * 那时升级提示不出「看看改了什么」，「关于」那一页说没有。
 *
 * 读不到、认不出就是 `null`（同上：可有可无的一页，不挡作者，也不画一段编出来的话）。问的是「现在这一版」，不走缓存。
 */
export type AppChangelog = components["schemas"]["AppChangelogResponse"];

export function parseAppChangelog(payload: unknown): AppChangelog | null {
  if (typeof payload !== "object" || payload === null) return null;
  const held = payload as Partial<Record<keyof AppChangelog, unknown>>;
  if (typeof held.version !== "string" || held.version.trim() === "" || typeof held.changelog !== "string") return null;
  return { version: held.version, changelog: held.changelog };
}

export async function fetchAppChangelog(): Promise<AppChangelog | null> {
  try {
    const response = await fetch(`${API_BASE}/app/changelog`, { cache: "no-store" });
    if (!response.ok) return null;
    return parseAppChangelog(await response.json());
  } catch {
    return null;
  }
}
