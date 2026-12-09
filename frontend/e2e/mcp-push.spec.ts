import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test as base, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { REPO_ROOT } from "./lib/paths";
import { resolvePython } from "./lib/python";
import { rawFetch, startSampleWorld, type World } from "./lib/world";

/**
 * MCP 第一步 1a-2（单子 order-mcp-1a2）：页面开着，外面的 AI 工具经 MCP 提一条 → 后台把「什么变了」推给页面（`GET /events`，设计第四节）。
 * 页面那一头怎么接（重读、提示）是 1b；这里只钉后台真推了、推的只是编号，还有页面钥匙在真浏览器里那一圈（作者 11-26 定「挡」）。
 *
 * - 真浏览器、产品原样的后端（`startSampleWorld`：《巡夜录》）。另开一个浏览器环境、**不带**配置里那个开发钥匙头（别的用例都带着，见
 *   `lib/world.ts` 文件头）：开页面之前写 → 403；页面打开拿到 cookie；页面自己写（同源 `fetch`）靠 cookie 过得去。这一条是 e2e 里唯一只靠 cookie 的。
 * - 页面里开一个 `EventSource`（同 1b 要用的那一条路：经 vite 的 `/api` 反代，同源）。
 * - 连接钥匙：`GET /api/settings/mcp` 要页面钥匙——`page.request` 和这个浏览器共用 cookie，页面打开时拿到的那一把就在里面；node 这一头裸的
 *   `fetch`（同本机别的程序，不带开发钥匙）拿不到。
 * - 外面的工具：官方 SDK 的 Python 客户端（`mcp.Client` + Streamable HTTP），连后端的 `/mcp`，开一轮、提一条章纲、收尾。
 */

const execFileAsync = promisify(execFile);

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});

/** 外面的工具那一头：开一轮、列章、给第一章提一条章纲、收尾；最后一行印对话 id 和那一条提议的 id。 */
const OUTSIDE_TOOL = String.raw`
import asyncio, json, os
from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from mcp.shared._httpx_utils import create_mcp_http_client
from mcp_types import Implementation


async def main():
    http = create_mcp_http_client(headers={"Authorization": "Bearer " + os.environ["NS_MCP_KEY"]})
    async with http:
        transport = streamable_http_client(os.environ["NS_MCP_URL"], http_client=http)
        async with Client(transport, client_info=Implementation(name="claude-code", version="e2e")) as client:
            async def call(name, **args):
                result = await client.call_tool(name, args)
                return json.loads(result.content[0].text)

            started = await call("start_turn", author_message="把第一章的章纲改一改")
            chapters = await call("list_chapters", turn=started["turn"])
            first = chapters["items"][0]["id"]
            proposed = await call("propose_outline", turn=started["turn"], scope="chapter", id=first, outline="外面提的章纲", rationale="e2e")
            assert "item" in proposed, proposed
            await call("end_turn", turn=started["turn"], reply="提了一条章纲。")
            print(json.dumps({"conversation": started["conversation"], "item": proposed["item"]["id"]}))


asyncio.run(main())
`;

type Pushed = { kind: string; data: Record<string, unknown> };

async function listen(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const holder = window as unknown as { __pushed: Pushed[] };
        holder.__pushed = [];
        const source = new EventSource("/api/events");
        const timer = setTimeout(() => reject(new Error("10 秒内没收到 ready")), 10_000);
        for (const kind of ["ready", "reset", "rounds", "items", "book", "handoffs", "refused", "package"]) {
          source.addEventListener(kind, (event) => {
            holder.__pushed.push({ kind, data: JSON.parse((event as MessageEvent<string>).data) as Record<string, unknown> });
            if (kind === "ready") {
              clearTimeout(timer);
              resolve();
            }
          });
        }
      }),
  );
}

function pushed(page: Page): Promise<Pushed[]> {
  return page.evaluate(() => (window as unknown as { __pushed: Pushed[] }).__pushed);
}

test("外面的工具经 MCP 提一条，开着的页面收到推送，只有编号；页面靠 cookie 读写", async ({ browser, world }) => {
  // 另开一个浏览器环境、不带配置里那个开发钥匙头（`playwright.config.ts` 的 `extraHTTPHeaders`）：这一条要的就是页面只靠 cookie 的那一圈。
  const context = await browser.newContext({ baseURL: world.baseURL, viewport: { width: 1440, height: 900 }, extraHTTPHeaders: {} });
  try {
    const page = await context.newPage();
    // 自查：这个环境真的没带开发钥匙，页面也还没打开过（没有 cookie）——写接口 403。
    expect((await context.request.put("/api/chapters/c2/outline", { data: { text: "开页面之前" } })).status()).toBe(403);
    await page.goto("/");
    await expect(railItem(page, "正文")).toBeVisible();
    expect((await context.cookies()).map((one) => one.name)).toContain("navelstar_page");
    await listen(page);
    await outsideToolProposes(page, world);
    // 页面自己写（同源 fetch，浏览器自动带 cookie）：带着写接口要的那个头（`src/api/writeHeader.ts`，单子 WRITEHEADER）过得去；
    // cookie 对、没带那个头的照样 403 `write_header`（同一台机器上别的端口的网页就是这个样子）。
    const answered = await page.evaluate(async () => {
      const put = async (headers: Record<string, string>) => {
        const response = await fetch("/api/chapters/c2/outline", {
          method: "PUT",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ text: "页面写的" }),
        });
        return { status: response.status, error: ((await response.json().catch(() => ({}))) as { error?: string }).error ?? null };
      };
      return { without: await put({}), with: await put({ "X-NavelStar-Write": "1" }) };
    });
    expect(answered.without).toEqual({ status: 403, error: "write_header" });
    expect(answered.with.status).toBe(200);
  } finally {
    await context.close();
  }
});

async function outsideToolProposes(page: Page, world: World): Promise<void> {
  const settings = await page.request.get("/api/settings/mcp");
  expect(settings.status()).toBe(200);
  const { key } = (await settings.json()) as { key: string };
  expect((await rawFetch(`${world.backendBase}/settings/mcp`)).status).toBe(403);

  const env: NodeJS.ProcessEnv = { ...process.env, NS_MCP_URL: `${world.backendBase}/mcp`, NS_MCP_KEY: key, NO_PROXY: "127.0.0.1,localhost" };
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) delete env[name];
  const { stdout } = await execFileAsync(resolvePython(), ["-c", OUTSIDE_TOOL], { cwd: REPO_ROOT, env, encoding: "utf8", timeout: 90_000 });
  const outside = JSON.parse(stdout.trim().split("\n").pop() ?? "{}") as { conversation: string; item: string };
  expect(outside.conversation).toBeTruthy();

  await expect
    .poll(async () => (await pushed(page)).filter((one) => one.kind === "items").map((one) => one.data.threadId))
    .toContain(outside.conversation);
  const events = await pushed(page);
  const mine = events.filter((one) => one.data.threadId === outside.conversation);
  expect(mine.some((one) => one.kind === "rounds" && one.data.state === "open")).toBe(true);
  await expect
    .poll(async () => (await pushed(page)).some((one) => one.kind === "rounds" && one.data.threadId === outside.conversation && one.data.state === "closed"))
    .toBe(true);
  // 只推编号：提议的内容不在推送里，页面要自己去取。
  expect(JSON.stringify(await pushed(page))).not.toContain("外面提的章纲");
  const ids = events.filter((one) => one.kind !== "ready").map((one) => Number(one.data.id));
  expect(ids).toEqual([...ids].sort((a, b) => a - b));
}
