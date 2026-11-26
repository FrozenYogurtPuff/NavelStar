import { API_BASE } from "./api/client";

/**
 * 页面钥匙被拒时自己重拿、再发一次（MCP 第一步 1b，单子第 2 条；后台那一道是 `backend/page_key.py`，MCP1A2 报告第九节）。
 *
 * 后台给网页用的那套接口加了一把「页面钥匙」（作者 11-26 定挡：外面的 AI 工具别绕开 MCP 直接 `curl` 改书）：写接口不带对的 cookie 回
 * 403 `{"error": "page_key"}`，书一字不动。cookie 是浏览器打开页面、同源 GET 后台那一下发的（`Sec-Fetch-Site` / `Sec-Fetch-Mode` 浏览器自己带，
 * 脚本改不了），所以页面开着就一直有——**除了**这几种：后台换上这一版之前就开着、一次 GET 都还没发过的老页面；后台那一份钥匙换过（全局设置被换了）。
 * 这时候作者打的字一存就是 403，没这一层的话存稿失败、字留在屏幕上等作者自己刷新。
 *
 * 这一层装在页面最开头（`main.tsx`，挂 React 之前），包住 `window.fetch`：
 * - **只认这一种 403**：状态 403、回包是 JSON、`error` 是 `page_key`。别的 403（锁着、别的拒绝）、别的状态原样交回，一个字不改。
 * - 认出来以后同源 GET 一次后台（`GET /work/revision`，最轻的那一条；浏览器自己带上那两个头，后台就发 cookie），再把原来那一下**原样**发一次
 *   （同一个地址、同一份请求体、同一个 `signal`）。几下同时被拒只拿一次（`refreshing`）。
 * - **只重发一次**：重发还是 403，就照原样交回去（调用的地方照旧当失败处理），不绕圈。
 * - 请求体是流的（`ReadableStream`）读过就没了、重发不了：不重发，照原样交回。我们自己的写接口都是字串 / JSON。
 * 每个接口文件都不用改（CONTROL 11-26 认这个办法：写接口散在十几个文件和 `session.tsx` 里）。
 */

/** 后台被拒那一句的 `error`（`backend/page_key.py`）。 */
export const PAGE_KEY_ERROR = "page_key";

/** 重拿钥匙打的那一条：只回两个数，最轻。 */
export const PAGE_KEY_REFRESH_URL = `${API_BASE}/work/revision`;

type Fetch = typeof fetch;

/** 这一下回包是不是「页面钥匙不对」那一种 403（读的是一份拷贝，原来那一份调用的地方照样能读）。 */
export async function isPageKeyRefusal(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  if (!(response.headers.get("content-type") ?? "").includes("application/json")) return false;
  try {
    const body: unknown = await response.clone().json();
    return typeof body === "object" && body !== null && (body as { error?: unknown }).error === PAGE_KEY_ERROR;
  } catch {
    return false;
  }
}

const replayable = (init: RequestInit | undefined): boolean => !(typeof ReadableStream !== "undefined" && init?.body instanceof ReadableStream);

/**
 * 包一层：被页面钥匙拒了就重拿、再发一次。`original` 是原来的 `fetch`。交回包好的那一个（`installPageKeyRetry` 拿它换掉 `window.fetch`；测试直接拿它）。
 */
export function withPageKeyRetry(original: Fetch): Fetch {
  let refreshing: Promise<void> | null = null;
  const refresh = (): Promise<void> => {
    refreshing ??= original(PAGE_KEY_REFRESH_URL, { cache: "no-store", credentials: "same-origin" })
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  };
  return async (input, init) => {
    // 原来那一下要是一个 `Request`，它的请求体发一次就读掉了：先留一份拷贝，重发用它。
    const replay = input instanceof Request ? input.clone() : input;
    const response = await original(input, init);
    if (!replayable(init) || !(await isPageKeyRefusal(response))) return response;
    await refresh();
    return original(replay, init);
  };
}

let installed = false;

/** 页面最开头装一次（`main.tsx`）。装过就不再装（热更新、重复调用都只包一层）。 */
export function installPageKeyRetry(target: { fetch: Fetch } = window): void {
  if (installed) return;
  installed = true;
  target.fetch = withPageKeyRetry(target.fetch.bind(target));
}
