import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { railItem } from "./lib/nav";
import { resolvePython } from "./lib/python";
import { startSampleWorld, type World } from "./lib/world";

/**
 * AI 协作里说清原因的那几处（AITRUST，作者 12-22「全部修改。」）：真浏览器、真后端，截三张图（1440×900，起服务时带 `VITE_AGENTATION=off`）放
 * `.tmp/aitrust/`，交活时拷进 worker-out。
 *
 * 1. 「正文未写完」那张卡（第 2 条）：交接写回来、两次都被长度上限断了的那一段照样进清单，卡上的理由末尾写明。卡由后端那一套（`writer.with_note` +
 *    `CUT_SENTENCES`，同 `agent._record_written`）记进这本书，页面原样读出来。
 * 2. 余额不足（第 5 条）：本机假服务商回 402「Insufficient Balance」（DeepSeek 的原话），后端认成 `provider_billing`，协作栏摆那一句。
 * 3. 步数到顶（第 5 条）：后端换成一个只回 `RUN_ERROR code=step_limit` 的小服务（同 friendly-errors 的 `standIn`：一轮真跑满 100 步要 100 次请求，
 *    后端那一半在 `test_run_errors.py` 里真跑过），协作栏照 code 摆那一句。
 */

const MODELS = ["model-a"];
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/aitrust");
const execFileAsync = promisify(execFile);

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

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function api(world: World, method: string, route: string, body: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

async function open(page: Page, world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS });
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

const SEED_CUT = `
import json, sys
from uuid import uuid4
from backend import agent_tools
from backend.e2e_fixture import fixture_client  # 带开发钥匙的 TestClient（页面钥匙）
from backend.storage import load_work
from backend.writer import CUT_SENTENCES, PROSE_CUT_LENGTH, with_note
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
import backend.agent as agent
from backend.app import create_app

package, thread = sys.argv[1:3]
chapter = next(one for one in load_work(package)["chapters"] if one["id"] == "c3")
head = next(line for line in chapter["text"].split("\\n") if line.strip())[: agent_tools.TEXT_PROPOSAL_HEAD_LENGTH]
prose = "沈砚推门出去，雨还没停，檐下的水一串一串往下掉。他把灯笼提高了一点，照见巷口那块旧石碑。碑上的字被雨水冲得发白，他蹲下去看，"
# 卡上的理由就是交接写回来没写完时后端记的那一份（\`agent._record_written\`：\`writer.with_note\` 接上 \`CUT_SENTENCES\`）。
why = with_note("续写沈砚出门巡夜的一段", CUT_SENTENCES[PROSE_CUT_LENGTH])
steps = [[("c-cut", "propose_text_change", {"chapter_id": "c3", "action": "insert_after", "after_paragraph": 1, "head": head,
                                            "new_text": prose, "rationale": why})]]
items = {}

async def stream(messages, _info):
    for message in messages:
        for part in getattr(message, "parts", []):
            if getattr(part, "part_kind", None) == "tool-return":
                result = part.content if isinstance(part.content, dict) else json.loads(part.content)
                items[part.tool_call_id] = result
    if steps:
        calls = steps.pop(0)
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=call_id)
               for index, (call_id, name, args) in enumerate(calls)}
        return
    yield "正文写好了，已加入提议列表。" + CUT_SENTENCES[PROSE_CUT_LENGTH]

agent.configured_model = lambda: FunctionModel(stream_function=stream)
with fixture_client(create_app(package)) as client:
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": thread, "x-agent-focus": json.dumps({"kind": "chapter", "id": "c3"}), "x-agent-now-time-id": "t3"},
        json={"threadId": thread, "runId": f"e2e-aitrust-{uuid4()}", "tools": [], "context": [],
              "messages": [{"id": "u1", "role": "user", "content": "接着第3章往下写，沈砚出门去巡夜。"}],
              "forwardedProps": {"contextText": "e2e"}},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text
    made = items["c-cut"]
    assert "error" not in made, made
    print(json.dumps({"item": made["item"]["id"]}))
`;

test("正文未写完的那张卡：理由末尾写明「正文未写完：已达到模型的输出长度上限。」", async ({ page, world }) => {
  test.setTimeout(120_000);
  const { stdout } = await execFileAsync(resolvePython(), ["-c", SEED_CUT, world.packagePath, "chapter:c3"], {
    cwd: resolve(HERE, "../.."),
    env: { ...process.env, NAVELSTAR_CONFIG_HOME: world.configHome, NAVELSTAR_HOME: world.runFolder, NAVELSTAR_BUILTIN_SKILLS: world.builtinSkills },
    encoding: "utf8",
  });
  const { item } = JSON.parse(stdout.trim().split("\n").pop() ?? "{}") as { item: string };
  await page.goto("/");
  await railItem(page, "正文").click();
  await sidebar(page).getByRole("button", { name: /接着第3章往下写/ }).first().click();
  const card = sidebar(page).locator(`[data-proposed-item-id="${item}"]`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("正文未写完：已达到模型的输出长度上限。");
  await card.scrollIntoViewIfNeeded();
  await shoot(page, "1-正文未写完的卡.png");
});

test("余额不足：协作栏说「服务商账户余额不足或额度已用完」，不叫作者稍后重试", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  provider.fail({ status: 402, body: { error: { message: "Insufficient Balance", type: "unknown_error", param: null, code: "invalid_request_error" } } });
  await open(page, world, provider);
  await send(page, "接着写一段");
  await expect(sidebar(page).getByText("服务商账户余额不足或额度已用完。请充值，或在「设置 · 模型」中换用其他服务商。", { exact: true }))
    .toBeVisible({ timeout: 30_000 });
  await expect(sidebar(page).locator("[data-round-failure]").last()).not.toContainText("稍后重试");
  await shoot(page, "2-余额不足.png");
});

/** 停掉后端，在它那个端口上起一个对话那一路只回「步数到顶」那一条 RUN_ERROR 的小服务（别的请求回 404，同 friendly-errors 的 `standIn`）。 */
async function stepLimitStandIn(world: World): Promise<Server> {
  await world.stopBackend();
  const port = Number(new URL(world.backendBase).port);
  const server = createServer((request, response) => {
    if (request.method === "POST" && (request.url ?? "").startsWith("/agent/chat")) {
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        const events = [
          { type: "RUN_STARTED", threadId: "chapter:c3", runId: "r" },
          { type: "RUN_ERROR", code: "step_limit", message: "本轮已达到 100 步上限，已停止。",
            rawEvent: { detail: "error=UsageLimitExceeded The next request would exceed the request_limit of 100", autoRetried: false } },
        ];
        response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
      });
      return;
    }
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ detail: "not here" }));
  });
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  return server;
}

test("步数到顶：协作栏说「本轮已达到 100 步上限，已停止。……发送「继续」可以接着做。」", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  await open(page, world, provider);
  const server = await stepLimitStandIn(world);
  try {
    await send(page, "把这一卷的设定卡都核一遍");
    await expect(sidebar(page).getByText("本轮已达到 100 步上限，已停止。已提出的修改保留在提议列表中，发送「继续」可以接着做。", { exact: true }))
      .toBeVisible({ timeout: 30_000 });
    await shoot(page, "3-步数到顶.png");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
