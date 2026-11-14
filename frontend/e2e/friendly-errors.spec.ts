import { createServer, type Server } from "node:http";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 一轮出错时说人话（作者 10-21 转来的使用意见第 5 条：「出错时把原因说成人话」）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README 第 1 条）。服务商是这条用例自己起的本机 OpenAI 兼容服务（`lib/fakeChatProvider.ts`
 * 的 `fail`）：回一块都没有的流、回 401。后端那一侧认出是哪一类（`backend/run_errors.py`），RUN_ERROR 带着 code、中文和原文；协作栏摆那句中文，
 * 原文收在「详情」里。连不上后端：真把后端停掉（`world.stopBackend()`，vite 的反代回 `503 backend_unreachable`）。流的格式不对：停掉后端之后，
 * 在它那个端口上起一个只回一串不合规事件的小服务——请求照旧从浏览器经 vite 的反代走到那个端口，路上没有一行测试代码，替掉的只是答话的那一端
 * （同假服务商的意思）。
 *
 * 「一直这样就先看看后端还在不在」只有连不上后端那一类说。
 */

const MODELS = ["model-a"];
const UNREACHABLE_REMEDY = "请重试；如果一直出现，请检查本机服务是否在运行。";

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(MODELS);
    try {
      await use(provider);
    } finally {
      await provider.close();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
test.use({ viewport: { width: 1440, height: 900 } });

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });

async function api(world: World, method: string, route: string, body: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

/** 一档指着这个服务商，这本书用 model-a。进创作页第 3 章。 */
async function open(page: Page, world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

/** 协作栏里摆出来的那一块失败（`data-round-failure`：这一轮那一格底下的「无响应」，或者一轮都没有时对话区上方那一块）。 */
function failure(page: Page): Locator {
  return sidebar(page).locator("[data-round-failure]").last();
}

async function detailOf(page: Page): Promise<string> {
  const detail = sidebar(page).locator("[data-failure-detail]").last();
  await detail.getByText("详情", { exact: true }).click();
  return (await detail.locator("pre").textContent()) ?? "";
}

test("服务商回一块都没有的流：摆「模型没有给出回复」那一句，点「详情」看得到英文原文，不说「看看后端还在不在」", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  provider.fail("empty");
  await open(page, world, provider);
  await send(page, "审一下这几章");
  await expect(sidebar(page).getByText("模型未返回回复，常见原因是读取的内容过多。请缩小范围（少读几章、先不读设定卡）后重试。", { exact: true }))
    .toBeVisible({ timeout: 30_000 });
  await expect(failure(page)).not.toContainText("本机服务是否在运行");
  // 原文收在「详情」里：点开之前看不见。
  await expect(sidebar(page).getByText("Streamed response ended without content or tool calls")).toBeHidden();
  expect(await detailOf(page)).toContain("Streamed response ended without content or tool calls");
});

test("服务商回 401：摆密钥那一句，详情里是 401 和服务商的原话", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  provider.fail({ status: 401, body: { error: { message: "Incorrect API key provided: sk-…", type: "invalid_request_error", code: "invalid_api_key" } } });
  await open(page, world, provider);
  await send(page, "说一句");
  await expect(sidebar(page).getByText("服务商拒绝了请求：密钥可能有误或已过期，或该模型未开通。请在「项目设置 · 模型」中检查。", { exact: true }))
    .toBeVisible({ timeout: 30_000 });
  await expect(failure(page)).not.toContainText("本机服务是否在运行");
  const detail = await detailOf(page);
  expect(detail).toContain("status=401");
  expect(detail).toContain("Incorrect API key provided");
});

test("后端停掉再发：只有这一类说「一直这样就先看看后端还在不在」", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  await open(page, world, provider);
  await world.stopBackend();
  await send(page, "说一句");
  await expect(sidebar(page).getByText("无法连接本机服务。", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(sidebar(page).getByText(UNREACHABLE_REMEDY, { exact: true })).toBeVisible();
});

/** 停掉后端，在它那个端口上起一个只回 `answer` 的小服务（对话那一路之外的请求回 404）。 */
async function standIn(world: World, answer: (response: import("node:http").ServerResponse) => void): Promise<Server> {
  await world.stopBackend();
  const port = Number(new URL(world.backendBase).port);
  const server = createServer((request, response) => {
    if (request.method === "POST" && (request.url ?? "").startsWith("/agent/chat")) {
      request.resume();
      request.on("end", () => answer(response));
      return;
    }
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ detail: "not here" }));
  });
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  return server;
}

async function closed(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}

test("流的格式不对（前端校验器报错那一类）：摆「格式乱了」那一句，详情里是校验器的原话", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  await open(page, world, provider);
  const server = await standIn(world, (response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    // 开头对、第二条不对：字从一条没开始的消息里来（`Cannot send 'TEXT_MESSAGE_CONTENT' event: No active text message found …`）。
    response.end(
      `data: ${JSON.stringify({ type: "RUN_STARTED", threadId: "t", runId: "r" })}\n\n` +
        `data: ${JSON.stringify({ type: "TEXT_MESSAGE_CONTENT", messageId: "nope", delta: "乱" })}\n\n`,
    );
  });
  try {
    await send(page, "说一句");
    await expect(sidebar(page).getByText("回复格式错误，重试通常可以解决；如果一直出现，请将详情反馈给我们。", { exact: true }))
      .toBeVisible({ timeout: 30_000 });
    await expect(failure(page)).not.toContainText("本机服务是否在运行");
    expect(await detailOf(page)).toContain("Cannot send 'TEXT_MESSAGE_CONTENT' event");
  } finally {
    await closed(server);
  }
});

test("端口上答话的不是这个后端（2xx 回一页网页）：同连不上后端那一类说", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  await open(page, world, provider);
  const server = await standIn(world, (response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>别的程序</title>");
  });
  try {
    await send(page, "说一句");
    await expect(sidebar(page).getByText(UNREACHABLE_REMEDY, { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await detailOf(page)).toContain("返回的内容不是对话流（text/html; charset=utf-8）。");
  } finally {
    await closed(server);
  }
});

test("流到一半连接断了：算连不上后端那一类，「连接中断。请重试；如果一直出现，请检查本机服务是否在运行。」", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  await open(page, world, provider);
  // 答话的那一端写了开头、半句字，然后把连接掐断（分块传输没写完）。经 vite 反代过来：反代要把浏览器那头也断掉（vite.config.ts），
  // 否则浏览器一直等，这一条等不到失败。
  const server = await standIn(world, (response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ type: "RUN_STARTED", threadId: "t", runId: "r" })}\n\n`);
    response.write(`data: ${JSON.stringify({ type: "TEXT_MESSAGE_START", messageId: "m", role: "assistant" })}\n\n`);
    response.write(`data: ${JSON.stringify({ type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "说到一半" })}\n\n`);
    setTimeout(() => response.destroy(), 300);
  });
  try {
    await send(page, "说一句");
    await expect(failure(page)).toContainText("连接中断。", { timeout: 30_000 });
    await expect(failure(page)).toContainText(UNREACHABLE_REMEDY);
  } finally {
    await closed(server);
  }
});
