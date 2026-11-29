import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { clickRailPage, railItem } from "./lib/nav";
import { backToDirectory } from "./lib/openThread";
import { REPO_ROOT } from "./lib/paths";
import { resolvePython } from "./lib/python";
import { rawFetch, startSampleWorld, type World } from "./lib/world";

/**
 * MCP 第一步 1b（单子 order-mcp-1b）：页面那一半——接推送、外部对话的样子、页面钥匙被拒重拿、设置里「在 AI 工具里连接」。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`：《巡夜录》）。外面的 AI 工具是官方 SDK 的 Python 客户端（同 `mcp-push.spec.ts`），连后端的 `/mcp`；
 * 弹框（采纳前的确认）由客户端点「确认」。**整条都不刷新页面**：页面上看到的全是推送过来以后自己重读的。
 *
 * 1. 外面那一路分两段：先开一轮、读第 3 章、给第 3 章提一条章纲、再提一条认不得的（后台退回），这一轮先不收尾——协作栏目录里出现「来自 Claude Code」那一条、
 *    「进行中」、没处理的提议数；点进去「过程」里一行一行（读了、提了、没成和退回的那一句），输入框那一格是只读那一句。再照作者的话采纳、收尾——卡上已采纳、
 *    书在页面上跟着变（章纲那一格）、「进行中」没了、留的话出来。
 * 2. 没刷新的老页面（cookie 没了：后台换上页面钥匙以前就开着、一次 GET 都没发过）存稿：头一下 403，页面自己重拿、再发一次，存上。另开一个不带开发钥匙的浏览器环境。
 * 3. 设置「在 AI 工具里连接」：地址就是后端的 `/mcp`；钥匙换一把，旧的连不上、新的连得上。
 *
 * 截图在仓库根的 `.tmp/mcp-1b/`（交活时拷进 `worker-out/mcp-1b/shots/`）。
 */

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/mcp-1b");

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
test.use({ viewport: { width: 1440, height: 900 } });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const chapterOutline = (page: Page): Locator => page.getByRole("textbox", { name: "章纲 · 第3章 青绫纸", exact: true });
/** 章纲那一格在「大纲」那一页上（同 `adopt-b3.spec.ts` 的 `openOutlineView`）：先开第 3 章、再切到大纲。 */
async function openOutlineView(page: Page) {
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  await expect(chapterOutline(page)).toBeVisible();
}
const AUTHOR_SAYS = "把第3章的章纲改一改；可以，就采纳这一条";
const NEW_OUTLINE = "外面的 AI 改过的章纲：沈砚先看封口，再拆信。";
const FULL_REPLY = [
  "## 第3章「青绫纸」章纲修改说明",
  "",
  "我已读完第 3 章正文并按你的要求收紧章纲，同时采纳了这条章纲提议，以下是本轮完整说明：",
  "",
  "- **先看封口、再拆信**：把沈砚辨认北衙内库青绫纸浆色的停顿挪到章纲开头，和第 2 章名册线索紧扣。",
  "- **保留南市火光悬念**：不在章纲里提前剧透第 4 章的盘问走向，只点到值夜伍长来报。",
  "",
  "> 连续性核查：青绫纸出自北衙内库，三年前抄档的细节与前文一致，未改动正文任何一段。",
  "",
  "不确定处与后续建议：若第 3 章末尾想再补一句廊下铜铃停响的收束，可以告诉我再单独提一条正文修改。以上为本轮完整回复。",
].join("\n");

/**
 * 外面的工具那一头。`NS_STEP=first`：开一轮、读第 3 章、提一条章纲、再提一条认不得的（后台退回），不收尾，最后一行印 `{conversation, turn, item}`；
 * `NS_STEP=second`：接着那一轮（`NS_TURN`）照作者的话采纳 `NS_ITEM`（弹框点确认）、收尾。轮次编号是后台发的，换一个进程照样接得上（设计第三节：不认 MCP 的会话）。
 */
const OUTSIDE_TOOL = String.raw`
import asyncio, json, os
from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from mcp.shared._httpx_utils import create_mcp_http_client
from mcp_types import ElicitResult, Implementation
from backend import mcp_text


async def main():
    asked = []
    action = os.environ.get("NS_ELICIT_ACTION", "accept")
    client_name = os.environ.get("NS_CLIENT", "claude-code")

    async def elicit(_context, params):
        asked.append(str(params.message))
        if action == "accept":
            return ElicitResult(action="accept", content={mcp_text.CONFIRM_FIELD: True})
        return ElicitResult(action=action)

    http = create_mcp_http_client(headers={"Authorization": "Bearer " + os.environ["NS_MCP_KEY"]})
    async with http:
        transport = streamable_http_client(os.environ["NS_MCP_URL"], http_client=http)
        async with Client(transport, client_info=Implementation(name=client_name, version="e2e"), elicitation_callback=elicit) as client:
            async def call(name, **args):
                result = await client.call_tool(name, args)
                return json.loads(result.content[0].text)

            step = os.environ["NS_STEP"]
            if step == "first":
                started = await call("start_turn", author_message=os.environ["NS_SAYS"], chapter_id="c3")
                turn = started["turn"]
                read = await call("read_chapter", turn=turn, chapter_id="c3")
                assert "error" not in read, read
                proposed = await call("propose_outline", turn=turn, scope="chapter", id="c3", outline=os.environ["NS_OUTLINE"], rationale="收一收")
                assert "item" in proposed, proposed
                refused = await call("propose_outline", turn=turn, scope="chapter", id="no-such-chapter", outline="x", rationale="r")
                assert "error" in refused, refused
                print(json.dumps({"conversation": started["conversation"], "turn": turn, "item": proposed["item"]["id"], "refused": refused["message"]}))
            elif step == "adopt_one":
                started = await call("start_turn", author_message=os.environ["NS_SAYS"], chapter_id="c3")
                turn = started["turn"]
                proposed = await call("propose_outline", turn=turn, scope="chapter", id="c3", outline=os.environ["NS_OUTLINE"], rationale="按作者指示调整章纲")
                assert "item" in proposed, proposed
                decided = await call("decide_proposals", turn=turn, author_words="可以，就采纳这一条", decisions=[{"item_id": proposed["item"]["id"], "decision": "adopt"}])
                if "reply" in os.environ and os.environ["reply"]:
                    await call("end_turn", turn=turn, reply=os.environ["reply"])
                elif os.environ.get("NS_REPLY"):
                    await call("end_turn", turn=turn, reply=os.environ["NS_REPLY"])
                print(json.dumps({"conversation": started["conversation"], "turn": turn, "item": proposed["item"]["id"], "decided": decided, "asked": len(asked)}))
            else:
                turn = os.environ["NS_TURN"]
                decided = await call("decide_proposals", turn=turn, author_words="可以，就采纳这一条", decisions=[{"item_id": os.environ["NS_ITEM"], "decision": "adopt"}])
                assert "error" not in decided, decided
                await call("end_turn", turn=turn, reply=os.environ["NS_REPLY"])
                print(json.dumps({"ok": True}))


asyncio.run(main())
`;

async function mcpKey(page: Page): Promise<string> {
  const settings = await page.request.get("/api/settings/mcp");
  expect(settings.status()).toBe(200);
  return ((await settings.json()) as { key: string }).key;
}

async function outside(world: World, key: string, env: Record<string, string>): Promise<Record<string, string>> {
  const full: NodeJS.ProcessEnv = { ...process.env, NS_MCP_URL: `${world.backendBase}/mcp`, NS_MCP_KEY: key, NO_PROXY: "127.0.0.1,localhost", ...env };
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) delete full[name];
  const { stdout } = await execFileAsync(resolvePython(), ["-c", OUTSIDE_TOOL], { cwd: REPO_ROOT, env: full, encoding: "utf8", timeout: 90_000 });
  return JSON.parse(stdout.trim().split("\n").pop() ?? "{}") as Record<string, string>;
}

async function shoot(page: Page, name: string, target?: Locator) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await (target ?? page).screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("外面的 AI 工具经 MCP 读、提、被后台退回、照作者的话采纳：协作栏里一行一行出现，书在页面上跟着变，整条不刷新；外部对话网页上只能看", async ({ page, world }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await openOutlineView(page);
  const before = await chapterOutline(page).inputValue();
  expect(before).not.toBe(NEW_OUTLINE);
  const pane = sidebar(page);
  await backToDirectory(page, pane);
  const key = await mcpKey(page);

  // 第一段：开一轮、读、提一条、再提一条认不得的（退回），不收尾。
  const first = await outside(world, key, { NS_STEP: "first", NS_SAYS: AUTHOR_SAYS, NS_OUTLINE: NEW_OUTLINE });
  const row = pane.locator(`[data-thread-row="${first.conversation}"]`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row.locator("[data-thread-source]")).toHaveText("来自 Claude Code");
  await expect(row.locator("[data-thread-external-live]")).toContainText("进行中");
  await expect(row.getByText("条提议没处理")).toHaveCount(1);
  await row.locator("button").first().click();

  // 点进去：作者在外面说的那句、提议卡；输入框那一格是只读那一句（没有框、没有发送键）。
  const round = pane.locator('[data-collab-view="live"] article[data-round-index]').first();
  await expect(round).toContainText(AUTHOR_SAYS);
  await expect(pane.locator("[data-external-readonly]").or(page.locator("[data-external-readonly]")).first()).toHaveText(
    "这条对话在 Claude Code 里进行，网页上只能查看。要在网页上聊，请新建对话。",
  );
  await expect(page.getByRole("textbox", { name: "对这一章说点什么" })).toHaveCount(0);
  await expect(pane.locator("[data-external-live]")).toContainText("Claude Code 还在这一轮里");
  await round.getByRole("tab", { name: /^过程 · / }).click();
  const steps = round.locator("[data-step]");
  await expect(round.getByText("开始这一轮，读了开场（模式、写作守则、待处理的提议）")).toBeVisible();
  await expect(round.locator("[data-step-refused]")).toContainText("没成");
  await expect(round.getByText(`后台退回：${first.refused}`)).toBeVisible();
  await shoot(page, "1-外部对话-进行中.png", pane);

  // 第二段：照作者的话采纳（弹框点确认）、收尾同步完整多段 Markdown 回复。页面不刷新。
  const stepsBefore = await steps.count();
  await outside(world, key, { NS_STEP: "second", NS_TURN: first.turn, NS_ITEM: first.item, NS_REPLY: FULL_REPLY });
  await expect(chapterOutline(page)).toHaveValue(NEW_OUTLINE, { timeout: 15_000 });
  await expect(round.getByText(/照你的话/).first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => steps.count()).toBeGreaterThan(stepsBefore);
  await expect(pane.locator("[data-external-live]")).toHaveCount(0, { timeout: 15_000 });
  // 「过程」里读、提、被退回、采纳各一行（单子第 7 条那一张）。
  await shoot(page, "2-外部对话-过程-读提退回采纳.png", pane);
  await round.getByRole("tab", { name: /^回复/ }).click();
  const assertFullMarkdownVisible = async (target: Locator) => {
    await expect(target.locator("h4", { hasText: "第3章「青绫纸」章纲修改说明" })).toBeVisible({ timeout: 15_000 });
    await expect(target.locator("li", { hasText: "先看封口、再拆信" })).toBeVisible();
    await expect(target.locator("li", { hasText: "保留南市火光悬念" })).toBeVisible();
    await expect(target.locator("blockquote", { hasText: "连续性核查：青绫纸出自北衙内库" })).toBeVisible();
    await expect(target).toContainText("以上为本轮完整回复。");
  };
  await assertFullMarkdownVisible(round);
  await expect(round.locator('[data-card-status="adopted"]').first()).toBeVisible({ timeout: 15_000 });
  await shoot(page, "3-外部对话-采纳以后-书跟着变.png");

  // 切回目录再重新点进该外部对话（从后端 GET /agent/threads/{id} 完整重读）：多段 Markdown 完整回复依然无截断渲染。
  await backToDirectory(page, pane);
  await pane.locator(`[data-thread-row="${first.conversation}"]`).locator("button").first().click();
  const reopenedRound = pane.locator('[data-collab-view="live"] article[data-round-index]').first();
  await assertFullMarkdownVisible(reopenedRound);
  await reopenedRound.getByText("以上为本轮完整回复。").scrollIntoViewIfNeeded();
  await shoot(page, "5-外部对话-完整回复Markdown.png");
});

test("没刷新的老页面（cookie 没了）存稿：头一下被页面钥匙拒（403），页面自己重拿、再发一次，存上", async ({ browser, world }) => {
  test.setTimeout(120_000);
  // 不带配置里那个开发钥匙头（同 `mcp-push.spec.ts`）：这一条要的就是页面只靠 cookie。
  const context = await browser.newContext({ baseURL: world.baseURL, viewport: { width: 1440, height: 900 }, extraHTTPHeaders: {} });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await railItem(page, "正文").click();
    await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
    await openOutlineView(page);
    // 装成后台换上页面钥匙以前就开着的老页面：cookie 没了。
    await context.clearCookies();
    const statuses: number[] = [];
    page.on("response", (response) => {
      if (response.request().method() === "PUT" && response.url().includes("/chapters/c3/outline")) statuses.push(response.status());
    });
    const typed = "老页面上补的一句。";
    await chapterOutline(page).click();
    await page.keyboard.press("End");
    await page.keyboard.type(typed);
    await expect.poll(() => statuses).toEqual([403, 200]);
    const work = (await (await rawFetch(`${world.backendBase}/work`)).json()) as { chapters: { id: string; outline: string }[] };
    expect(work.chapters.find((one) => one.id === "c3")?.outline).toContain(typed);
    expect((await context.cookies()).map((one) => one.name)).toContain("navelstar_page");
    await expect(page.getByText(/保存失败/)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } },
};

async function initialize(world: World, key: string): Promise<number> {
  const response = await rawFetch(`${world.backendBase}/mcp`, {
    method: "POST",
    headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(INITIALIZE),
  });
  return response.status;
}

test("设置「在 AI 工具里连接」：地址就是后端的 /mcp；钥匙换一把，旧的连不上、新的连得上", async ({ page, world }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect(railItem(page, "正文")).toBeVisible();
  await clickRailPage(page, "设置");
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "在 AI 工具里连接", exact: true }).click();
  await expect(page.locator("[data-connect-url]")).toHaveText(`${world.backendBase}/mcp`);
  await page.getByRole("button", { name: "显示", exact: true }).click();
  const oldKey = (await page.locator("[data-connect-key]").textContent()) ?? "";
  expect(oldKey.length).toBeGreaterThanOrEqual(24);
  expect(await initialize(world, oldKey)).toBe(200);
  await expect(page.locator('[data-connect-snippet="Claude Code 的连接命令"] [data-connect-code]')).toContainText(`${world.backendBase}/mcp --header "Authorization: Bearer ${oldKey}"`);
  await shoot(page, "4-设置-在AI工具里连接.png");

  await page.getByRole("button", { name: "换一把", exact: true }).click();
  await page.getByRole("button", { name: "确认更换", exact: true }).click();
  await expect(page.locator("[data-connect-key]")).not.toHaveText(oldKey);
  const newKey = (await page.locator("[data-connect-key]").textContent()) ?? "";
  expect(await initialize(world, oldKey)).toBe(401);
  expect(await initialize(world, newKey)).toBe(200);
});

async function openConnectSettings(page: Page) {
  await clickRailPage(page, "设置");
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "在 AI 工具里连接", exact: true }).click();
  await expect(page.locator("[data-connect-confirm-setting]")).toBeVisible();
}

test("弹框确认开关：默认关闭刷新持久；Antigravity 客户端（回调固定 decline）默认直接采纳生效，勾选开启后被 not_confirmed 拦下", async ({ page, world }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await expect(railItem(page, "正文")).toBeVisible();

  // 1. 设置页「在 AI 工具里连接」：复选框默认未勾选，拍 1440×900 截图 1；勾选/取消后刷新均保持状态。
  await openConnectSettings(page);
  const checkbox = page.locator("[data-connect-confirm-elicit]");
  await expect(checkbox).not.toBeChecked();
  await shoot(page, "1-设置-连接页-弹框确认开关默认关闭.png");

  const enableResponse = page.waitForResponse((res) => res.request().method() === "PUT" && res.url().includes("/settings/mcp/confirm") && res.status() === 200);
  await checkbox.click();
  await enableResponse;
  await expect(checkbox).toBeChecked();

  await page.reload();
  await expect(railItem(page, "正文")).toBeVisible();
  await openConnectSettings(page);
  await expect(page.locator("[data-connect-confirm-elicit]")).toBeChecked();

  const disableResponse = page.waitForResponse((res) => res.request().method() === "PUT" && res.url().includes("/settings/mcp/confirm") && res.status() === 200);
  await page.locator("[data-connect-confirm-elicit]").click();
  await disableResponse;
  await expect(page.locator("[data-connect-confirm-elicit]")).not.toBeChecked();

  await page.reload();
  await expect(railItem(page, "正文")).toBeVisible();
  await openConnectSettings(page);
  await expect(page.locator("[data-connect-confirm-elicit]")).not.toBeChecked();

  // 2. 切回第 3 章大纲：默认关闭时 Antigravity（回调固定 decline）直接采纳生效、页面实时更新、侧栏显示「来自 Antigravity」。
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await openOutlineView(page);
  const pane = sidebar(page);
  await backToDirectory(page, pane);
  const key = await mcpKey(page);

  const directOutline = "Antigravity 默认直接采纳的新章纲：沈砚先辨青绫纸浆色，再问南市火光。";
  const direct = (await outside(world, key, {
    NS_STEP: "adopt_one",
    NS_CLIENT: "antigravity-client",
    NS_ELICIT_ACTION: "decline",
    NS_SAYS: AUTHOR_SAYS,
    NS_OUTLINE: directOutline,
    NS_REPLY: "已按你的原话直接采纳第 3 章章纲修改（未弹确认框），你可以随时在网页撤回。",
  })) as unknown as { conversation: string; decided: { results?: { outcome: string }[] }; asked: number };
  expect(direct.asked).toBe(0);
  expect(direct.decided.results?.[0]?.outcome).toBe("adopted");

  await expect(chapterOutline(page)).toHaveValue(directOutline, { timeout: 15_000 });
  const row = pane.locator(`[data-thread-row="${direct.conversation}"]`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row.locator("[data-thread-source]")).toHaveText("来自 Antigravity");
  await row.locator("button").first().click();
  const round = pane.locator('[data-collab-view="live"] article[data-round-index]').first();
  await expect(round.locator('[data-card-status="adopted"]').first()).toBeVisible({ timeout: 15_000 });
  await expect(round).toContainText("已按你的原话直接采纳第 3 章章纲修改");
  await shoot(page, "2-默认关闭时外部工具直接采纳生效.png");

  // 3. 在设置页勾选开启弹框确认后，同一 Antigravity 客户端再调 decide_proposals 被 not_confirmed 拦下，书与清单不动。
  await openConnectSettings(page);
  const turnOn = page.waitForResponse((res) => res.request().method() === "PUT" && res.url().includes("/settings/mcp/confirm") && res.status() === 200);
  await page.locator("[data-connect-confirm-elicit]").click();
  await turnOn;
  await expect(page.locator("[data-connect-confirm-elicit]")).toBeChecked();

  const blockedOutline = "开启弹框确认后不应落盘的章纲。";
  const blocked = (await outside(world, key, {
    NS_STEP: "adopt_one",
    NS_CLIENT: "antigravity-client",
    NS_ELICIT_ACTION: "decline",
    NS_SAYS: AUTHOR_SAYS,
    NS_OUTLINE: blockedOutline,
    NS_REPLY: "作者未在确认框里同意采纳，已保留原样。",
  })) as unknown as { conversation: string; item: string; decided: { error?: string }; asked: number };
  expect(blocked.asked).toBe(1);
  expect(blocked.decided.error).toBe("not_confirmed");

  const workAfter = (await (await rawFetch(`${world.backendBase}/work`)).json()) as { chapters: { id: string; outline: string }[] };
  expect(workAfter.chapters.find((one) => one.id === "c3")?.outline).toBe(directOutline);
  const allItems = (await (await rawFetch(`${world.backendBase}/change-items`)).json()) as { id: string; status: string }[];
  expect(allItems.find((one) => one.id === blocked.item)?.status).toBe("pending");
});
