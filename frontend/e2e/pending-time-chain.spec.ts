import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { resolvePython } from "./lib/python";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 一轮里排起来的一串新时间点（单子 fe-tp-chain：C1 1.2 那一套套到时间点上；CONTROL 10-10 更正定 A），真后端走一遍：AI 真提、作者真点。
 *
 * 提议走产品路径：`/agent/chat` 真入口，模型按步写死、后一步用前一步回包里铸好的 id（同 `pending-plan-chain.spec.ts`）——一轮四条：
 * T（北上）排在书里最后一个顶层节点 sf4「卷二 · 未名」后面；t1（渡河）排在 T 后、t2（入京）排在 t1 后；U（折返）也排在 T 后（和 t1
 * 同落点、不同标题）。浏览器里只点，不拦网络（README 第 1 条）。
 *
 * - 在 t2 上点「连同它依赖的那几条一起采纳」→ 书里最上层 sf4 后面依次多出 T、t1、t2；T、t1、t2 记成已采纳，U 还待定；
 * - 另一场：拒绝 T → t1、U 的卡说「排在已拒绝的「北上」后面」，t2 照 1.2 的说法，都不给应用、拒绝还在；
 * - 另一场：拒绝 t2 → T 照常给「应用」，t1、U 照常给「连同……」。
 *
 * 截图 `.tmp/fe-tp-chain/`：`real-*.png`。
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
const SHOTS = resolve(HERE, "../../.tmp/fe-tp-chain");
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
WHY = "排第二卷开头那几天"
returns = {}

def point(call_id, title, after_id):
    return (call_id, "propose_time_point", {"action": "add", "id": None, "parent_id": None, "after_id": after_id,
                                            "title": title, "description": f"{title}那一天", "rationale": WHY})

def minted(call_id):
    result = returns[call_id]
    if isinstance(result, str):
        result = json.loads(result)
    assert "error" not in result, result
    return result["item"]["payload"]["id"]

steps = [
    lambda: [point("c-T", "北上", "sf4")],
    lambda: [point("c-t1", "渡河", minted("c-T"))],
    lambda: [point("c-t2", "入京", minted("c-t1"))],
    lambda: [point("c-U", "折返", minted("c-T"))],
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
    yield "第二卷开头那几天排好了。"

agent.configured_model = lambda: FunctionModel(stream_function=stream)
with fixture_client(create_app(package)) as client:
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": thread, "x-agent-focus": json.dumps({"kind": "chapter", "id": "c3"}), "x-agent-now-time-id": "t3"},
        json={"threadId": thread, "runId": f"e2e-time-{uuid4()}", "tools": [], "context": [],
              "messages": [{"id": "u1", "role": "user", "content": "排第二卷开头那几天"}],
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
  expect(Object.keys(ids).sort()).toEqual(["入京", "北上", "折返", "渡河"].sort());
  return ids;
}

type TimeNode = { id: string; parentId: string | null; position: number; title: string; kind: string };

async function topLevel(world: World): Promise<string[]> {
  const response = await fetch(`${world.backendBase}/work`);
  const nodes = ((await response.json()) as { timeNodes: TimeNode[] }).timeNodes;
  return nodes.filter((node) => node.parentId === null).sort((x, y) => x.position - y.position).map((node) => node.title);
}

async function statuses(world: World): Promise<Record<string, string>> {
  const response = await fetch(`${world.backendBase}/change-items?threadId=${encodeURIComponent(THREAD)}`);
  const items = (await response.json()) as { status: string; payload: { title: string } }[];
  return Object.fromEntries(items.map((item) => [item.payload.title, item.status]));
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);

/** 进这一章那条对话，把「时间点新增」那一行摊开（同一轮同类四条合成一行）。 */
async function openRound(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await sidebar(page).getByRole("button", { name: /排第二卷开头那几天/ }).first().click();
  const row = sidebar(page).locator('[data-proposal-group="时间点新增"]');
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: /^展开这 \d+ 条$/ }).click();
}

async function reject(page: Page, world: World, one: Locator, title: string) {
  await one.scrollIntoViewIfNeeded();
  // 点一下就放弃（作者 2026-10-11）。~~再点理由框里那一颗「放弃」（`.last()`）才是确认~~。
  await one.getByRole("button", { name: "放弃" }).click();
  await expect.poll(async () => (await statuses(world))[title]).toBe("rejected");
}

async function shoot(target: Locator, page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("在 t2 上点「连同……」：T、t1、t2 依次落在 sf4 后面，U 不动", async ({ page, world }) => {
  const ids = await propose(world);
  await openRound(page);

  const t2 = card(page, ids["入京"]);
  await expect(t2.getByText("排在待定的「渡河」后面")).toBeVisible();
  await expect(t2.getByRole("button", { name: "应用", exact: true })).toHaveCount(0);
  await t2.scrollIntoViewIfNeeded();
  await shoot(t2, page, "real-1-card-t2.png");
  await t2.getByRole("button", { name: TOGETHER }).click();

  await expect.poll(() => statuses(world)).toEqual({ 北上: "adopted", 渡河: "adopted", 入京: "adopted", 折返: "pending" });
  expect(await topLevel(world)).toEqual(["入司之前", "卷一 · 青绫", "卷二 · 未名", "北上", "渡河", "入京"]);
  // T 落下之后 U 不再依赖待定的东西：一颗普通的「应用」。
  const u = card(page, ids["折返"]);
  await expect(u.getByRole("button", { name: "应用", exact: true })).toBeVisible();
  await expect(u.getByRole("button", { name: TOGETHER })).toHaveCount(0);
});

test("拒绝 T：t1、U、t2 都判成采纳不了、各一句话；拒绝还在", async ({ page, world }) => {
  const ids = await propose(world);
  await openRound(page);
  await reject(page, world, card(page, ids["北上"]), "北上");

  const said = {
    渡河: "排在已拒绝的「北上」后面",
    折返: "排在已拒绝的「北上」后面",
    入京: "排在「渡河」后面，「渡河」排在已拒绝的「北上」后面",
  };
  for (const [title, sentence] of Object.entries(said)) {
    const one = card(page, ids[title]);
    await expect(one.locator("[data-chain-blocked]")).toHaveText(sentence);
    await expect(one.getByRole("button", { name: "应用", exact: true })).toHaveCount(0);
    await expect(one.getByRole("button", { name: TOGETHER })).toHaveCount(0);
    await expect(one.getByRole("button", { name: "放弃" })).toBeVisible();
  }
  const t2 = card(page, ids["入京"]);
  await t2.scrollIntoViewIfNeeded();
  await shoot(t2, page, "real-2-card-t2-after-t-rejected.png");
  expect(await topLevel(world)).toEqual(["入司之前", "卷一 · 青绫", "卷二 · 未名"]);
});

test("拒绝 t2：T 照常给「应用」，t1、U 照常给「连同……」——不往上游传", async ({ page, world }) => {
  const ids = await propose(world);
  await openRound(page);
  await reject(page, world, card(page, ids["入京"]), "入京");

  await expect(card(page, ids["北上"]).getByRole("button", { name: "应用", exact: true })).toBeVisible();
  for (const title of ["渡河", "折返"]) {
    const one = card(page, ids[title]);
    await expect(one.getByRole("button", { name: TOGETHER })).toBeVisible();
    await expect(one.locator("[data-chain-blocked]")).toHaveCount(0);
  }
  // t1 上点「连同……」：T、t1 一起落。
  await card(page, ids["渡河"]).getByRole("button", { name: TOGETHER }).click();
  await expect.poll(() => statuses(world)).toEqual({ 北上: "adopted", 渡河: "adopted", 入京: "rejected", 折返: "pending" });
  expect(await topLevel(world)).toEqual(["入司之前", "卷一 · 青绫", "卷二 · 未名", "北上", "渡河"]);
});
