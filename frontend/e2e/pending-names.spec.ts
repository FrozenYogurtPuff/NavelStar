import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { resolvePython } from "./lib/python";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 「过程」和提议卡上指着「这条对话里刚提、还没应用」的那一条时，写它的标题，不写编号、不说「书里没有的…」（单子 fe-pending-names，作者 10-15
 * 贴的例子：`… · 排在「01M4XG9MBKXHPRZTNFA493F709」之后`，排在后面的那一条就是同一轮刚提的「第三单元占位」）。
 *
 * 提议走产品路径：`/agent/chat` 真入口，模型按步写死、第二步用第一步回包里铸好的 id（同 `pending-plan-chain.spec.ts`）——一轮两条：主线（l1）最外层
 * 新添「第三单元占位」，再新添「第四单元」排在它后面。浏览器里只点，不拦网络。
 *
 * - 「过程」里第二步那一句：`排在「第三单元占位」（还没应用）之后`，整页一个编号都没有；
 * - 提议卡上「第四单元」那一张：「排在谁后面」写「第三单元占位」，没有编号；
 * - 把「第三单元占位」那一条应用了：「过程」里那一句改写书里的名字，不再带「（还没应用）」。
 * - 同一轮挪一条书里本来就有的故事线：「过程」里那一句写线名（~~章名那一张查表只查章和卷，线一律查不到~~）。
 *
 * 截图 `.tmp/fe-pending-names/`。
 */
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-pending-names");
const THREAD = "chapter:c3";
const ULID = /\b[0-9A-HJKMNP-TV-Z]{26}\b/;

/** 一轮两步：第二步拿第一步回包里铸好的 id 当 `after_id`。交回 {标题: 条目 id} 和第一条铸的节点 id。 */
const PROPOSE = `
import json, sys
from uuid import uuid4
from backend.e2e_fixture import fixture_client  # 带开发钥匙的 TestClient（页面钥匙）
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
import backend.agent as agent
from backend.app import create_app

package, thread = sys.argv[1:3]
WHY = "把第二卷的单元排一排"
returns = {}

def node(call_id, title, **landing):
    return (call_id, "propose_plan_node", {"action": "add", "id": None, "line_id": "l1", "parent_id": None, "after_id": None,
                                            **landing, "title": title, "body": f"{title}的安排", "rationale": WHY})

def minted(call_id):
    result = returns[call_id]
    if isinstance(result, str):
        result = json.loads(result)
    assert "error" not in result, result
    return result["item"]["payload"]["id"]

steps = [
    lambda: [node("c-A", "第三单元占位")],
    lambda: [node("c-B", "第四单元", after_id=minted("c-A"))],
    # 书里本来就有的两条线（样书 l1「主线」、l2「北衙旧案」）：「过程」里那一句写线名（~~线名查不到，原样印 l1 / l2~~）。
    lambda: [("c-L", "propose_story_line", {"action": "move", "id": "l1", "title": None, "color": None, "after_id": "l2", "rationale": WHY})],
]

async def stream(messages, _info):
    for message in messages:
        for part in getattr(message, "parts", []):
            if getattr(part, "part_kind", None) == "tool-return":
                returns[part.tool_call_id] = part.content
    if steps:
        calls = steps.pop(0)()
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=call_id)
               for index, (call_id, name, args) in enumerate(calls)}
        return
    yield "排好了。"

agent.configured_model = lambda: FunctionModel(stream_function=stream)
with fixture_client(create_app(package)) as client:
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": thread, "x-agent-focus": json.dumps({"kind": "chapter", "id": "c3"}), "x-agent-now-time-id": "t3"},
        json={"threadId": thread, "runId": f"e2e-pending-names-{uuid4()}", "tools": [], "context": [],
              "messages": [{"id": "u1", "role": "user", "content": "规划第二卷的几个单元"}],
              "forwardedProps": {"contextText": "e2e"}},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text
    items = client.get("/change-items", params={"threadId": thread}).json()
    print(json.dumps({"items": {item["payload"]["title"]: item["id"] for item in items if "title" in item["payload"]}, "node": minted("c-A")}, ensure_ascii=False))
`;
import { railItem } from "./lib/nav";

const execFileAsync = promisify(execFile);

/** 异步跑 python（~~`execFileSync`~~）：同步跑会把 worker 的事件循环堵上几秒，下一句请求撞上被对面关掉的闲连接（`e2e/README.md`「worker 不许堵事件循环」）。 */
async function propose(world: World): Promise<{ items: Record<string, string>; node: string }> {
  const { stdout: out } = await execFileAsync(resolvePython(), ["-c", PROPOSE, world.packagePath, THREAD], {
    cwd: resolve(HERE, "../.."),
    env: { ...process.env, NAVELSTAR_CONFIG_HOME: world.configHome, NAVELSTAR_HOME: world.runFolder, NAVELSTAR_BUILTIN_SKILLS: world.builtinSkills },
    encoding: "utf8",
  });
  const read = JSON.parse(out.trim().split("\n").pop() ?? "{}") as { items: Record<string, string>; node: string };
  expect(Object.keys(read.items).sort()).toEqual(["第三单元占位", "第四单元"].sort());
  expect(read.node).toMatch(ULID);
  return read;
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("「过程」和提议卡指着同一轮刚提、还没应用的新节点：写它的标题（还没应用），没有编号；应用之后写书里的名字", async ({ page, world }) => {
  test.setTimeout(120_000);
  const { items, node } = await propose(world);
  page.on("dialog", (dialog) => void dialog.accept());

  await page.goto("/");
  await railItem(page, "正文").click();
  await sidebar(page).getByRole("button", { name: /规划第二卷的几个单元/ }).first().click();

  // —— 提议卡：同一轮同类两条合成一行，摊开；「第四单元」那一张「排在谁后面」写「第三单元占位」，整张没有编号。——
  const row = sidebar(page).locator('[data-proposal-group="计划节点新增"]');
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: /^展开这 \d+ 条$/ }).click();
  const fourth = sidebar(page).locator(`[data-proposed-item-id="${items["第四单元"]}"] li[data-fold-block]`);
  await expect(fourth).toBeVisible();
  const expand = fourth.getByRole("button", { name: "展开", exact: true });
  if ((await expand.count()) > 0) await expand.click();
  await expect(fourth).toContainText("第三单元占位");
  await expect(fourth).not.toContainText(node);
  await expect(fourth).not.toContainText("书里没有");
  await shoot(page, "1-card.png");

  // —— 「过程」：第二步那一句写新节点的标题、跟一句「（还没应用）」；这一轮「过程」里一个编号都没有。——
  // 这条对话只有这一轮（`article[data-round-index]`，同 `ai-decide.spec.ts`）。
  const round = sidebar(page).locator('[data-collab-view="live"] article[data-round-index="0"]');
  await round.getByRole("tab", { name: /^过程 · / }).click();
  const steps = round.locator("li[data-step-kind]");
  await expect(steps.filter({ hasText: "第四单元" })).toContainText("排在「第三单元占位」（还没应用）之后");
  await expect(steps.filter({ hasText: "故事线移动" })).toContainText("「主线」排到「北衙旧案」后面");
  const text = (await round.textContent()) ?? "";
  expect(text).not.toMatch(ULID);
  expect(text).not.toContain("书里没有");
  await shoot(page, "2-process.png");

  // —— 把「第三单元占位」应用了：书里有了，「过程」里那一句写书里的名字，不再带「（还没应用）」。——
  const response = await fetch(`${world.backendBase}/change-items?threadId=${encodeURIComponent(THREAD)}`);
  expect(response.ok).toBe(true);
  await round.getByRole("tab", { name: /^回复/ }).click();
  await row.getByRole("button", { name: /^展开这 \d+ 条$/ }).click().catch(() => undefined);
  const third = sidebar(page).locator(`[data-proposed-item-id="${items["第三单元占位"]}"] li[data-fold-block]`);
  await third.getByRole("button", { name: "应用", exact: true }).click();
  await expect(third).toContainText("已采纳", { timeout: 15_000 });
  await round.getByRole("tab", { name: /^过程 · / }).click();
  await expect(steps.filter({ hasText: "第四单元" })).toContainText("排在「第三单元占位」之后");
  await expect(steps.filter({ hasText: "第四单元" })).not.toContainText("还没应用");
  await shoot(page, "3-process-after-apply.png");
});
