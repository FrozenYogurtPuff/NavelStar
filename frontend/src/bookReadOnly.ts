/**
 * 只能看的那一页一笔不写（单子 order-fix-readonly-import，作者 11-27「毛病也修」；清点 `worker-out/fix-readonly-import/inventory.md`）。
 *
 * 同一个浏览器里同一本书后开的那一页只能看（`bookLease.ts`，作者 11-03 定 D-2）。原来只挡写入链和正文编辑器，别的直接打后端的路（提议卡「应用」、
 * 撤回删除、历史还原、全书替换、导入、协作栏发一句话……）照样写书。入口一个个灰掉、输入框只读之外，**这里兜底**：页面最开头（`main.tsx`，挂 React
 * 之前）包住 `window.fetch`，开关立着时写请求（POST / PUT / PATCH / DELETE）**一律不发**，只有放行名单（`ALLOWED_WRITES`）里的照发——入口漏了、
 * 以后新加了写接口，默认都挡（vitest 拿 OpenAPI 里全部写接口逐个过一遍，CONTROL 11-27）。
 *
 * 为什么放在 `fetch` 这一层、不在会话层：写请求散在五条路上（`api/writes.ts` 的 `attempt`、`agent/transport.ts`、`api/handoffs.ts`、
 * `history/itemTakeBack.ts`、写入链），会话层没有一处兜得全。开关由会话照租约立（`setBookReadOnly`，session.tsx）：只能看、或者刚拿到书那一遍重读
 * 还没回来时立着，接手能写了落下。
 *
 * 挡下的那一笔就地回一个 423 `book_elsewhere`（不发出去），调用方照现有的失败那一路说那一句。
 */
import { API_BASE } from "./api/client";

/** 顶上那一句、按钮悬停那一句的开头（同 `VariantA.tsx` 的 `BOOK_ELSEWHERE`）。 */
export const ELSEWHERE_LEAD = "这本书在另一个页面里开着，这一页只能看";

/** 灰着的按钮悬停那一句（同 `liveLockedStep` 的说法：先说为什么，再说先不能做什么、怎么办）。 */
export function elsewhereStep(what: string): string {
  return `${ELSEWHERE_LEAD}，先不能${what}。关掉那一页，这里就能接着写。`;
}

/** 挡下的那一笔回的话（`detail`）。 */
export const BOOK_ELSEWHERE_DETAIL = `${ELSEWHERE_LEAD}。关掉那一页，这里就能接着写。`;
export const BOOK_ELSEWHERE_ERROR = "book_elsewhere";

/**
 * 只能看时照样放行的写接口（路径照 OpenAPI 的写法，`{…}` 是一段）。每一项写为什么能放：**不碰开着的这本书**（书在 `<书>.navelstar` 里，
 * 这几项动的是程序自己的设置 `data/settings.json`、别的书、或者只读）。不在这里的写接口一律挡。
 */
export const ALLOWED_WRITES: readonly { method: "POST" | "PUT" | "PATCH" | "DELETE"; path: string; why: string }[] = [
  { method: "POST", path: "/packages", why: "新建一本书：只建、不选，开着的这本一字不动" },
  { method: "POST", path: "/packages/restore", why: "从备份恢复：在作品文件夹里另建一本新书、不选它，开着的这本一字不动、不打存档点" },
  {
    method: "POST", path: "/packages/select",
    why: "切到别的书：只换这一页看哪本；后台代次加一，开着这本的那一页下一笔被代次挡下、说「别的地方已经切换了作品」（同别的标签页切书）",
  },
  { method: "POST", path: "/data-migration/export", why: "导出全部数据：只读，打一个包给浏览器下载" },
  { method: "PUT", path: "/settings/works-root", why: "作品文件夹放哪：程序级设置；开着那本的路径后台记死了，不跟着变" },
  { method: "PUT", path: "/settings/backup-root", why: "备份文件夹放哪：这台电脑的设置（data/settings.json），不在书里" },
  { method: "POST", path: "/backups/run", why: "立即备份：只读书架上的每一本，写到备份文件夹；不改书、不打存档点（后端 history_write_guard 跳过）" },
  { method: "PUT", path: "/settings/provider", why: "模型服务商：程序级设置，不在书里" },
  { method: "PUT", path: "/settings/provider/profiles/{profile_id}/enabled", why: "模型档案开关：程序级设置" },
  { method: "PUT", path: "/settings/provider/profiles/{profile_id}/context-window", why: "模型上下文长度：程序级设置" },
  { method: "DELETE", path: "/settings/provider/profiles/{profile_id}", why: "删一个模型档案：程序级设置" },
  { method: "PATCH", path: "/settings/provider/profiles/{profile_id}", why: "改模型档案的名字：程序级设置" },
  { method: "POST", path: "/settings/provider/models", why: "向服务商问有哪些模型：只读，填模型设置时用" },
  { method: "PUT", path: "/settings/agent", why: "对话用哪个模型：程序级设置" },
  { method: "PUT", path: "/settings/organizer", why: "索引用哪个模型：程序级设置（索引重建、暂停那几下动的是开着的书，不放）" },
  { method: "PUT", path: "/settings/writer", why: "正文用哪个模型：程序级设置" },
  { method: "POST", path: "/settings/mcp/key", why: "换一把连接钥匙：程序级设置（在 AI 工具里连接）" },
  { method: "PUT", path: "/settings/mcp/confirm", why: "外部工具采纳 / 批准交接单前是否要求客户端弹框确认：程序级设置（在 AI 工具里连接）" },
  { method: "POST", path: "/settings/personas", why: "新建智能体人设：程序级设置" },
  { method: "PUT", path: "/settings/personas/enabled", why: "人设开关：程序级设置" },
  { method: "PUT", path: "/settings/personas/active", why: "用哪个人设：程序级设置" },
  { method: "PUT", path: "/settings/personas/model", why: "人设用的模型：程序级设置" },
  { method: "PUT", path: "/settings/personas/show-original", why: "显不显示人设原文：程序级设置" },
  { method: "PUT", path: "/settings/personas/{persona_id}", why: "改一个人设：程序级设置" },
  { method: "DELETE", path: "/settings/personas/{persona_id}", why: "删一个人设：程序级设置" },
  { method: "PUT", path: "/skills/{skill_id}/enabled", why: "技能开关：记进全局设置（`skills.set_skill_enabled`），不在书里" },
  { method: "POST", path: "/update/seen", why: "更新提示看过了：记在运行文件夹的 data/update-result.json，不在书里" },
];

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function patternOf(path: string): RegExp {
  const escaped = path.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\\?\{[^}]+\\?\}/g, "[^/]+");
  return new RegExp(`^${escaped}$`);
}

const ALLOWED = ALLOWED_WRITES.map((entry) => ({ method: entry.method, pattern: patternOf(entry.path) }));

/** 请求打的是后台哪一条（去掉域名、`API_BASE` 前缀、查询串）。 */
export function backendPath(url: string): string {
  const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
  let path = new URL(url, origin).pathname;
  const base = API_BASE.replace(/\/$/, "");
  if (base !== "" && (path === base || path.startsWith(`${base}/`))) path = path.slice(base.length) || "/";
  return path;
}

/** 只能看时这一笔发不发。读（GET / HEAD）照发；写只发放行名单里的。 */
export function allowedWhileReadOnly(method: string, url: string): boolean {
  const upper = method.toUpperCase();
  if (!WRITE_METHODS.has(upper)) return true;
  const path = backendPath(url);
  return ALLOWED.some((entry) => entry.method === upper && entry.pattern.test(path));
}

/**
 * `writable`：能写（没开书、书架上、这一页拿着这本书）。`readOnly`：只能看。`pending`：开着书、还没问到这一页拿没拿到（`bookLease` 的 `checking`，
 * 一拍以内）——这时不在放行名单里的写请求**先等一下**，问到了再判：拿到了照发，没拿到挡掉。不等的话，页面挂上那一拍顺手发的几笔（记下开着哪条
 * 对话、模型探测……）会从只能看的那一页漏出去（11-27 探索时实测：只能看那一句出现之前 80 毫秒漏了三笔）。
 */
type GuardState = "writable" | "readOnly" | "pending";
let state: GuardState = "writable";
let waiting: (() => void)[] = [];
/** 等租约最多等这么久，到点照当时的状态走（`bookLease` 认不得锁、问锁出错都当能写，正常一拍以内就有结论）。 */
export const PENDING_LIMIT_MS = 5_000;

/** 会话照租约立 / 落（session.tsx）：只能看、或者拿到书后那一遍重读还没回来时 `true`；还没问到 `null`；没开书 `false`。 */
export function setBookReadOnly(next: boolean | null): void {
  state = next === null ? "pending" : next ? "readOnly" : "writable";
  if (state === "pending") return;
  const resume = waiting;
  waiting = [];
  for (const one of resume) one();
}

export function bookReadOnly(): boolean {
  return state === "readOnly";
}

function settled(): Promise<void> {
  if (state !== "pending") return Promise.resolve();
  return new Promise<void>((resolve) => {
    waiting.push(resolve);
    setTimeout(resolve, PENDING_LIMIT_MS);
  });
}

type Fetch = typeof fetch;

function refused(): Response {
  return new Response(JSON.stringify({ error: BOOK_ELSEWHERE_ERROR, detail: BOOK_ELSEWHERE_DETAIL }), {
    status: 423,
    headers: { "Content-Type": "application/json" },
  });
}

/** 包一层：开关立着时，不在放行名单里的写请求就地回 423、不发出去；还没问到时先等问到。 */
export function withBookReadOnlyGuard(base: Fetch): Fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    if (state !== "writable") {
      const request = input instanceof Request ? input : null;
      const method = init?.method ?? request?.method ?? "GET";
      const url = request !== null ? request.url : input instanceof URL ? input.href : String(input);
      if (!allowedWhileReadOnly(method, url)) {
        await settled();
        if (state === "readOnly") return refused();
      }
    }
    return base(input, init);
  };
}

let installed = false;

/** 装在页面最开头（`main.tsx`），包在页面钥匙重试（`pageKey.ts`）外面：挡下的那一笔连重拿钥匙都不去。 */
export function installBookReadOnlyGuard(target: { fetch: Fetch } = window): void {
  if (installed) return;
  installed = true;
  target.fetch = withBookReadOnlyGuard(target.fetch.bind(target));
}
