import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { resolvePython } from "./lib/python";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 一轮里搭起来的多层计划节点（C1 1.2，作者 10-10「全部修」），真后端走一遍：AI 真提、作者真点。
 *
 * 提议走产品路径：`/agent/chat` 真入口，模型按步写死、后一步用前一步回包里铸好的 id（同 be 的 `test_pending_plan_layers.py`）——一轮六条：
 * 新故事线 L、L 上依次排列的 A（初遇）、B（误会，排在 A 后）、C（和解，排在 B 后）、A 底下的 a1（雨夜）、a2（借伞，排在 a1 后）。
 * 浏览器里只点，不拦网络（README 第 1 条）。
 *
 * - 在 a2 上点「连同它依赖的那几条一起采纳」→ 书里多一条线 L，A 在它最前、a1 / a2 挂在 A 底下 a1 在前；L、A、a1、a2 记成已采纳，
 *   B、C 还待定；
 * - 拒绝 B → C 的卡说「排在已拒绝的「误会」后面」、不给应用、拒绝还在；
 * - 另一场：先单独采纳 L 再撤回（撤回是放回待定）→ A 的卡照常给「连同……」，点它 L、A 一起落。
 *
 * 截图 `.tmp/c1b-pending-plan/`：`real-*.png`。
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/c1b-pending-plan");
const THREAD = "chapter:c3";
const TOGETHER = "连同它依赖的那几条一起采纳";

/** 一轮：模型分四步提，每一步拿前面回包里铸好的 id 现算这一步的落点。交回 {标题: 条目 id}。 */
const PROPOSE = `
import json, sys
from uuid import uuid4
from backend.e2e_fixture import fixture_client  # 带开发钥匙的 TestClient（页面钥匙）
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
import backend.agent as agent
from backend.app import create_app

package, thread = sys.argv[1:3]
WHY = "规划第一卷的感情线"
returns = {}

def node(call_id, title, **landing):
    return (call_id, "propose_plan_node", {"action": "add", "id": None, "line_id": None, "parent_id": None, "after_id": None,
                                            **landing, "title": title, "body": f"{title}的安排", "rationale": WHY})

def minted(call_id):
    result = returns[call_id]
    if isinstance(result, str):
        result = json.loads(result)
    assert "error" not in result, result
    return result["item"]["payload"]["id"]

steps = [
    lambda: [("c-L", "propose_story_line", {"action": "add", "id": None, "title": "第一卷感情线", "color": "#d9822b", "after_id": "l2", "rationale": WHY})],
    lambda: [node("c-A", "初遇", line_id=minted("c-L"))],
    lambda: [node("c-B", "误会", line_id=minted("c-L"), after_id=minted("c-A")),
             node("c-a1", "雨夜", line_id=minted("c-L"), parent_id=minted("c-A"))],
    lambda: [node("c-C", "和解", line_id=minted("c-L"), after_id=minted("c-B")),
             node("c-a2", "借伞", line_id=minted("c-L"), parent_id=minted("c-A"), after_id=minted("c-a1"))],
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
    yield "第一卷的感情线搭好了。"

agent.configured_model = lambda: FunctionModel(stream_function=stream)
with fixture_client(create_app(package)) as client:
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": thread, "x-agent-focus": json.dumps({"kind": "chapter", "id": "c3"}), "x-agent-now-time-id": "t3"},
        json={"threadId": thread, "runId": f"e2e-plan-{uuid4()}", "tools": [], "context": [],
              "messages": [{"id": "u1", "role": "user", "content": "详细构建第一卷的感情线"}],
              "forwardedProps": {"contextText": "e2e"}},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text
    items = client.get("/change-items", params={"threadId": thread}).json()
    print(json.dumps({item["payload"]["title"]: item["id"] for item in items}, ensure_ascii=False))
`;
import { railItem } from "./lib/nav";

const execFileAsync = promisify(execFile);

/** 异步跑 python（~~`execFileSync`~~）：同步跑会把 worker 的事件循环堵上几秒，下一句请求撞上被对面关掉的闲连接（`e2e/README.md`「worker 不许堵事件循环」）。 */
async function propose(world: World): Promise<Record<string, string>> {
  const { stdout: out } = await execFileAsync(resolvePython(), ["-c", PROPOSE, world.packagePath, THREAD], {
    cwd: resolve(HERE, "../.."),
    env: { ...process.env, NAVELSTAR_CONFIG_HOME: world.configHome, NAVELSTAR_HOME: world.runFolder, NAVELSTAR_BUILTIN_SKILLS: world.builtinSkills },
    encoding: "utf8",
  });
  const ids = JSON.parse(out.trim().split("\n").pop() ?? "{}") as Record<string, string>;
  expect(Object.keys(ids).sort()).toEqual(["初遇", "和解", "借伞", "第一卷感情线", "误会", "雨夜"].sort());
  return ids;
}

type Line = { id: string; title: string; position: number };
type Node = { id: string; lineId: string; parentId: string | null; position: number; title: string };

async function bookTree(world: World): Promise<{ lines: Line[]; nodes: Node[] }> {
  const response = await fetch(`${world.backendBase}/work`);
  return (await response.json()) as { lines: Line[]; nodes: Node[] };
}

async function statuses(world: World): Promise<Record<string, string>> {
  const response = await fetch(`${world.backendBase}/change-items?threadId=${encodeURIComponent(THREAD)}`);
  const items = (await response.json()) as { status: string; payload: { title: string } }[];
  return Object.fromEntries(items.map((item) => [item.payload.title, item.status]));
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);

/** 进这一章那条对话，把「计划节点新增」那一行摊开（同一轮同类五条合成一行）。 */
async function openRound(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await sidebar(page).getByRole("button", { name: /详细构建第一卷的感情线/ }).first().click();
  const row = sidebar(page).locator('[data-proposal-group="计划节点新增"]');
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: /^展开这 \d+ 条$/ }).click();
}

async function shoot(target: Locator, page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("在 a2 上点「连同……」：L、A、a1、a2 一起落，次序对；拒绝 B → C 失效、说清为什么", async ({ page, world }) => {
  const ids = await propose(world);
  await openRound(page);

  const a2 = card(page, ids["借伞"]);
  await expect(a2.getByText("排在待定的「雨夜」后面")).toBeVisible();
  await a2.scrollIntoViewIfNeeded();
  await shoot(a2, page, "real-1-card-a2.png");
  await a2.getByRole("button", { name: TOGETHER }).click();

  await expect.poll(() => statuses(world)).toEqual({
    第一卷感情线: "adopted",
    初遇: "adopted",
    雨夜: "adopted",
    借伞: "adopted",
    误会: "pending",
    和解: "pending",
  });
  const book = await bookTree(world);
  const line = book.lines.find((one) => one.title === "第一卷感情线");
  expect(line).toBeDefined();
  // 新线排在北衙旧案后面（l2 之后）。
  expect([...book.lines].sort((x, y) => x.position - y.position).map((one) => one.title)).toEqual(["主线", "北衙旧案", "第一卷感情线"]);
  const onLine = book.nodes.filter((node) => node.lineId === line!.id);
  const top = onLine.filter((node) => node.parentId === null).sort((x, y) => x.position - y.position);
  expect(top.map((node) => node.title)).toEqual(["初遇"]);
  const under = onLine.filter((node) => node.parentId === top[0].id).sort((x, y) => x.position - y.position);
  expect(under.map((node) => node.title)).toEqual(["雨夜", "借伞"]);

  // —— 拒绝 B（误会）：C（和解）失效、说清为什么；拒绝还在 ——
  const b = card(page, ids["误会"]);
  await b.scrollIntoViewIfNeeded();
  // 点一下就放弃（作者 2026-10-11）。~~再点理由框里那一颗「放弃」（`.last()`）才是确认~~。
  await b.getByRole("button", { name: "放弃" }).click();
  await expect.poll(async () => (await statuses(world))["误会"]).toBe("rejected");
  const c = card(page, ids["和解"]);
  await expect(c.locator("[data-chain-blocked]")).toHaveText("排在已拒绝的「误会」后面");
  await expect(c.getByRole("button", { name: "应用" })).toHaveCount(0);
  await expect(c.getByRole("button", { name: TOGETHER })).toHaveCount(0);
  await expect(c.getByRole("button", { name: "放弃" })).toBeVisible();
  await c.scrollIntoViewIfNeeded();
  await shoot(c, page, "real-2-card-c-after-b-rejected.png");
});

test("撤回是放回待定：单独采纳 L 再撤回 → A 照常给「连同……」，点它 L、A 一起落", async ({ page, world }) => {
  const ids = await propose(world);
  await openRound(page);

  const l = card(page, ids["第一卷感情线"]);
  await l.scrollIntoViewIfNeeded();
  await l.getByRole("button", { name: "应用" }).click();
  await expect.poll(async () => (await statuses(world))["第一卷感情线"]).toBe("adopted");
  // L 落下之后 A 不再依赖待定的东西：一颗普通的「应用」。
  const a = card(page, ids["初遇"]);
  await expect(a.getByRole("button", { name: "应用" })).toBeVisible();

  // 撤回先问一句（浏览器自带的确认框），作者点「确定」。
  const asked: string[] = [];
  page.once("dialog", async (dialog) => {
    asked.push(dialog.message());
    await dialog.accept();
  });
  await l.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => asked.length).toBe(1);
  await expect.poll(async () => (await statuses(world))["第一卷感情线"]).toBe("pending");
  expect((await bookTree(world)).lines.map((one) => one.title)).not.toContain("第一卷感情线");
  // 撤回之后 L 又是待定的：A 照常依赖它，卡上给「连同……」，没有失效那一句。
  await expect(a.getByRole("button", { name: TOGETHER })).toBeVisible();
  await expect(a.locator("[data-chain-blocked]")).toHaveCount(0);
  await a.getByRole("button", { name: TOGETHER }).click();
  await expect.poll(async () => {
    const now = await statuses(world);
    return [now["第一卷感情线"], now["初遇"]];
  }).toEqual(["adopted", "adopted"]);
  const book = await bookTree(world);
  const line = book.lines.find((one) => one.title === "第一卷感情线");
  expect(book.nodes.filter((node) => node.lineId === line?.id).map((node) => node.title)).toEqual(["初遇"]);
});
