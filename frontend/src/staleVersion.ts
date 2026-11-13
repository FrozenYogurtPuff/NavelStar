import { fetchAppVersion } from "./api/appVersion";
import { pageHasUnsavedWork } from "./unsavedWork";

/**
 * 升级以后浏览器还在用旧页面（作者 11-13「为什么20261113的版本，朋友用的时候发现没有智能体人设？」「看着好像回到了一个更早的版本，但是versions里
 * current确实是最新版本……时有时无」；单子 order-stale-page-cache 的 fe 段）。
 *
 * 原因（CONTROL 复现过，`control-tools/repro/browser-cache/`）：打包版后端出页面时没带 Cache-Control，浏览器按文件年龄自己估一段新鲜期，这段时间里
 * 直接用缓存里的旧页面、旧脚本，连问都不问新服务；升级后地址（端口）不变，所以还是同一个缓存条目。后端那一半（be-stale-cache）给页面加 `no-cache`、
 * 启动器开浏览器带 `?v=<版本>` 绕开 41 留下的旧缓存；这里是页面这一半：
 *
 * 1. 地址里的 `?v=` 一打开就去掉（`stripVersionParam`，`main.tsx` 挂页面之前调一次）：它只是用来换一个缓存条目的，书签里不该留着。
 * 2. 页面打开时、从后台切回前台时，问一次服务现在是哪一版（`GET /app/version`），和页面自己打包时记下的那一版（`VITE_APP_VERSION`，
 *    `packaging/build.py` 打包时设）比（`checkPageVersion`）：
 *    - 任一边是 `dev` / 没有：不比。开发、e2e 都是这样——页面自己没版本就连问都不问。
 *    - 一样：什么都不做。
 *    - 不一样：自己刷新一次，刷之前在 sessionStorage 记「为版本 X 刷过」（`RELOADED_FOR_KEY`）。
 *    - 为同一个 X 已经刷过、还是不一样：不再刷（防死循环），顶上出一条「页面不是最新版本，请刷新页面。」+「刷新」（`StaleVersionNotice`）。
 *    - 记不上（sessionStorage 被禁）：也不刷，直接出那一条——刷了以后记不住刷过，就会一直刷下去。
 *    - 这一页还有没存上的字（`unsavedWork.ts` 的 `pageHasUnsavedWork`，和关页那一问同一个条件；单子「补」，CONTROL 11-13）：也不自动刷，直接出那一条，
 *      作者点「刷新」时浏览器那一问照常。这时**不记**刷过：字存上了以后再切回前台，照样自动刷一次。~~不一样就刷~~：撞上关页那一问，作者切回窗口时会凭空
 *      弹一个「确定离开」。
 *    管的场景：升级重启时旧标签页没关，切回去还是旧页面。
 */

/** 启动器开浏览器时加在地址上的那一格（`/?v=<版本>`，be 定的名字）。 */
export const VERSION_PARAM = "v";
/** sessionStorage 里那一格：为哪一版自己刷新过。只在这个标签页里、关掉就没了。 */
export const RELOADED_FOR_KEY = "navelstar.reloadedForVersion";
/** 刷过还是不一样时顶上那一条（文案照常见软件）。 */
export const STALE_PAGE_TEXT = "页面不是最新版本，请刷新页面。";
export const STALE_PAGE_ACTION = "刷新";

type UrlTarget = {
  location: Pick<Location, "href">;
  history: Pick<History, "state" | "replaceState">;
};

/** 地址里有 `?v=` 就用 `history.replaceState` 去掉（别的参数、`#` 后面照留），不加一条历史、不重新加载。去掉了返回 `true`。 */
export function stripVersionParam(target: UrlTarget = window): boolean {
  const url = new URL(target.location.href);
  if (!url.searchParams.has(VERSION_PARAM)) return false;
  url.searchParams.delete(VERSION_PARAM);
  target.history.replaceState(target.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  return true;
}

/** 页面自己是哪一版：打包时 `VITE_APP_VERSION` 写进来的；开发、e2e 没设就是 `null`。每次现读（测试里 `vi.stubEnv` 换得动）。 */
export function pageVersion(): string | null {
  const raw: unknown = import.meta.env.VITE_APP_VERSION;
  return typeof raw === "string" && raw.trim() !== "" ? raw : null;
}

/** 能拿来比的版本：有、不是空的、不是 `dev`。 */
const comparable = (version: string | null): version is string => version !== null && version.trim() !== "" && version !== "dev";

/**
 * 比的结果：
 * - `skip`：不比（任一边是 `dev` / 没有 / 读不到）；
 * - `same`：一样；
 * - `reload`：不一样、还没为这一版刷过——该刷一次；
 * - `stale`：不一样、已经为这一版刷过——不再刷，出那一条。
 */
export type VersionCheck = "skip" | "same" | "reload" | "stale";

export function judgeVersion(page: string | null, server: string | null, reloadedFor: string | null): VersionCheck {
  if (!comparable(page) || !comparable(server)) return "skip";
  if (page === server) return "same";
  return reloadedFor === server ? "stale" : "reload";
}

/** 刷新那一下单独放一格：测试里换成探针（jsdom 不会真的刷新），产品里就是 `location.reload()`。 */
export const pageActions = {
  reload: (): void => window.location.reload(),
};

function reloadedFor(): string | null {
  try {
    return window.sessionStorage.getItem(RELOADED_FOR_KEY);
  } catch {
    return null;
  }
}

/** 记下「为 `version` 刷过」；记不上（被禁、满了）返回 `false`——那就不能刷。 */
function rememberReload(version: string): boolean {
  try {
    window.sessionStorage.setItem(RELOADED_FOR_KEY, version);
    return window.sessionStorage.getItem(RELOADED_FOR_KEY) === version;
  } catch {
    return false;
  }
}

/**
 * 比一次，该刷就刷（先记刷过、再刷）。返回比的结果：`stale` 时调用的那一方出顶上那一条。
 * 页面自己没有可比的版本（开发、e2e）就直接 `skip`，不发请求。
 * 该刷、但这一页还有没存上的字，或记不上刷过：不刷，也回 `stale`（出那一条）。
 */
export async function checkPageVersion(): Promise<VersionCheck> {
  const page = pageVersion();
  if (!comparable(page)) return "skip";
  const server = await fetchAppVersion();
  const verdict = judgeVersion(page, server, reloadedFor());
  if (verdict !== "reload") return verdict;
  if (pageHasUnsavedWork()) return "stale";
  if (server === null || !rememberReload(server)) return "stale";
  pageActions.reload();
  return "reload";
}
