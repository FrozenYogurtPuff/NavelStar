import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { resolvePython } from "./lib/python";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 故事线的节点模板与计划节点的字段值（作者 10-10，派单 C2 第二版 B 步）。真后端、真浏览器，不拦网络。
 *
 * 判据（spec「四、判据」线那一条）：一轮里提一条套「情绪折线」预设的新故事线 + 线上三个带方向 / 作用的节点 → 作者采纳 → 计划页看到标签 →
 * 作者改一个节点的方向 → 下一轮 AI 读回改后的值。提议走产品路径（`/agent/chat` 真入口，模型按步写死、后一步用前一步回包里铸好的 id，同
 * `pending-plan-chain.spec.ts`）；读回那一轮也走真入口，比的是工具真回给模型的那一份。
 *
 * 另两条：作者在故事线设置里写作用描述、套用预设，删一个有值的字段先确认、数对、取消值还在；AI 改节点的字段值，live 里那一行小标签旧的划掉、
 * 新的绿，新线的绿影带上模板名，采纳后书里是新值。
 *
 * 每一步都问两样：屏幕上画了什么，和**书里变成了什么**（`GET /api/work`）。截图在 `.tmp/c2b-line-fields/`。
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
test.describe.configure({ mode: "parallel" });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/c2b-line-fields");
const THREAD = "chapter:c3";
const TOGETHER = "连同它依赖的那几条一起采纳";
const EMOTION = { 方向: ["↗ 上行", "↘ 下行", "→ 平"], 作用: ["铺垫", "悬念", "冲突", "转折", "爽点", "反应", "收获", "余韵", "日常", "过渡", "钩子"] };

type FieldDef = { id: string; name: string; type: "text" | "single" | "multi"; options: { id: string; label: string }[] };
type Line = { id: string; title: string; position: number; description: string; fields: FieldDef[] };
type Node = { id: string; lineId: string; parentId: string | null; position: number; title: string; fieldValues: Record<string, unknown> };

/** 跑一次 `/agent/chat`：`STEPS` 是 Python 列表，每一项是一个 lambda，交回这一步的调用（可以用 `minted(调用 id)` 取前面铸好的 id）。 */
const CHAT = `
import json, sys
from uuid import uuid4
from fastapi.testclient import TestClient
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
import backend.agent as agent
from backend.app import create_app

package, thread, message, script = sys.argv[1:5]
returns = {}

def minted(call_id):
    result = returns[call_id]
    if isinstance(result, str):
        result = json.loads(result)
    assert "error" not in result, result
    return result["item"]["payload"]["id"]

steps = eval(script)

async def stream(messages, _info):
    for one in messages:
        for part in getattr(one, "parts", []):
            if getattr(part, "part_kind", None) == "tool-return":
                returns[part.tool_call_id] = part.content
    if steps:
        calls = steps.pop(0)()
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=call_id)
               for index, (call_id, name, args) in enumerate(calls)}
        return
    yield "好了。"

agent.configured_model = lambda: FunctionModel(stream_function=stream)
with TestClient(create_app(package)) as client:
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": thread, "x-agent-focus": json.dumps({"kind": "chapter", "id": "c3"}), "x-agent-now-time-id": "t3"},
        json={"threadId": thread, "runId": f"e2e-line-fields-{uuid4()}", "tools": [], "context": [],
              "messages": [{"id": f"u-{uuid4()}", "role": "user", "content": message}],
              "forwardedProps": {"contextText": "e2e"}},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text
    items = client.get("/change-items", params={"threadId": thread}).json()
    print(json.dumps({"items": {item["payload"].get("title", item["kind"]): item["id"] for item in items},
                      "returns": {key: (json.loads(value) if isinstance(value, str) else value) for key, value in returns.items()}},
                     ensure_ascii=False))
`;

const execFileAsync = promisify(execFile);

/** 异步跑 python（~~`execFileSync`~~）：同步跑会把 worker 的事件循环堵上几秒，下一句请求撞上被对面关掉的闲连接（`e2e/README.md`「worker 不许堵事件循环」）。 */
async function chat(
  world: World, message: string, steps: string,
): Promise<{ items: Record<string, string>; returns: Record<string, Record<string, unknown>> }> {
  const { stdout: out } = await execFileAsync(resolvePython(), ["-c", CHAT, world.packagePath, THREAD, message, steps], {
    cwd: resolve(HERE, "../.."),
    env: { ...process.env, NAVELSTAR_CONFIG_HOME: world.configHome, NAVELSTAR_HOME: world.runFolder, NAVELSTAR_BUILTIN_SKILLS: world.builtinSkills },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop() ?? "{}");
}

/** 判据那一轮：新线「情绪线」套「情绪折线」，线上依次 A、B、C，各带方向 / 作用。 */
const CRITERION_ROUND = `[
  lambda: [("c-L", "propose_story_line", {"action": "add", "title": "情绪线", "description": "这一卷的情绪起落", "template": "情绪折线", "after_id": "l2", "rationale": "按情绪折线排第一卷"})],
  lambda: [("c-A", "propose_plan_node", {"action": "add", "line_id": minted("c-L"), "title": "超市里的九条怜", "body": "初见，压着情绪。", "fields": {"方向": "↘ 下行", "作用": "铺垫"}, "rationale": "按情绪折线排第一卷"})],
  lambda: [("c-B", "propose_plan_node", {"action": "add", "line_id": minted("c-L"), "after_id": minted("c-A"), "title": "天台对峙", "body": "第一次正面冲突。", "fields": {"方向": "↗ 上行", "作用": "冲突"}, "rationale": "按情绪折线排第一卷"})],
  lambda: [("c-C", "propose_plan_node", {"action": "add", "line_id": minted("c-L"), "after_id": minted("c-B"), "title": "雨夜收尾", "body": "情绪落回来。", "fields": {"方向": "→ 平", "作用": "余韵"}, "rationale": "按情绪折线排第一卷"})],
]`;

async function book(page: Page, world: World): Promise<{ lines: Line[]; nodes: Node[] }> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as { lines: Line[]; nodes: Node[] };
}

async function statuses(page: Page, world: World): Promise<Record<string, string>> {
  const response = await page.request.get(`${world.baseURL}/api/change-items?threadId=${encodeURIComponent(THREAD)}`);
  const items = (await response.json()) as { status: string; kind: string; payload: { title?: string } }[];
  return Object.fromEntries(items.map((item) => [item.payload.title ?? item.kind, item.status]));
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
const tree = (page: Page) => page.getByRole("tree", { name: "故事线大纲" });
const lineSection = (page: Page, line: string) => tree(page).getByRole("region", { name: line, exact: true });
const row = (page: Page, id: string) => tree(page).locator(`[data-outline-row="${id}"]`);
const details = (page: Page) => page.getByRole("complementary", { name: "节点详情" });
const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });

/** 一行上的字段小标签：[种类, 文字, diff]。 */
async function tags(target: Locator): Promise<[string, string, string][]> {
  return target.locator("[data-node-field-tag]").evaluateAll((all) =>
    all.map((one) => [(one as HTMLElement).dataset.nodeFieldTag ?? "", one.textContent ?? "", (one as HTMLElement).dataset.diff ?? ""] as [string, string, string]),
  );
}

async function goToOutline(page: Page) {
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(tree(page)).toBeVisible();
}

/** 截图时先把底下浮着的对话框收起来（它压在大纲下半截上），截完放回来。只是截图，不改状态（同 `card-fields.spec.ts`）。 */
async function shoot(page: Page, name: string, target?: Locator) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  const hide = (hidden: boolean) =>
    page.evaluate((on) => {
      for (const dock of document.querySelectorAll<HTMLElement>("[data-collab-dock], [data-collab-fab]")) {
        dock.style.visibility = on ? "hidden" : "";
      }
    }, hidden);
  await hide(true);
  try {
    if (target === undefined) {
      await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
      return;
    }
    await target.scrollIntoViewIfNeeded();
    await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
  } finally {
    await hide(false);
  }
}

/** 节点详情里单选那一格选一个（下拉、或一排可点的选项都认）。 */
async function choose(page: Page, field: string, label: string) {
  const group = details(page).getByRole("group", { name: `字段 ${field}` });
  const select = group.getByRole("combobox");
  if (await select.count()) {
    await select.selectOption({ label });
    return;
  }
  await group.getByRole("radio", { name: label, exact: true }).or(group.getByRole("button", { name: label, exact: true })).first().click();
}

const valueIds = (line: Line) => Object.fromEntries(line.fields.flatMap((field) => field.options.map((option) => [`${field.name}:${option.label}`, option.id])));

test("判据：一轮里提一条套「情绪折线」的新线 + 三个带方向 / 作用的节点 → 采纳 → 计划页看到标签 → 作者改一个方向 → 下一轮 AI 读回改后的值", async ({ page, world }) => {
  const proposed = await chat(world, "按情绪折线排第一卷", CRITERION_ROUND);
  const ids = proposed.items;
  expect(Object.keys(ids).sort()).toEqual(["情绪线", "超市里的九条怜", "天台对峙", "雨夜收尾"].sort());

  // 进这一章那条对话，把「计划节点新增」那一行摊开（同一轮同类三条合成一行），在最后一个上点「连同……」。
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await sidebar(page).getByRole("button", { name: /按情绪折线排第一卷/ }).first().click();
  const group = sidebar(page).locator('[data-proposal-group="计划节点新增"]');
  await expect(group).toBeVisible();
  await group.getByRole("button", { name: /^展开这 \d+ 条$/ }).click();
  const last = card(page, ids["雨夜收尾"]);
  await last.scrollIntoViewIfNeeded();
  await last.getByRole("button", { name: TOGETHER }).click();
  await expect.poll(() => statuses(page, world)).toEqual({ 情绪线: "adopted", 超市里的九条怜: "adopted", 天台对峙: "adopted", 雨夜收尾: "adopted" });

  // 书里：线带着「情绪折线」那两格（选项文字逐字）、作用描述；三个节点的值按字段 id / 选项 id 存。
  const adopted = await book(page, world);
  const line = adopted.lines.find((one) => one.title === "情绪线")!;
  expect(line.description).toBe("这一卷的情绪起落");
  expect(line.fields.map((field) => [field.name, field.type, field.options.map((option) => option.label)])).toEqual([
    ["方向", "single", EMOTION.方向],
    ["作用", "single", EMOTION.作用],
  ]);
  const optionId = valueIds(line);
  const [direction, role] = line.fields;
  const onLine = adopted.nodes.filter((node) => node.lineId === line.id).sort((a, b) => a.position - b.position);
  expect(onLine.map((node) => [node.title, node.fieldValues])).toEqual([
    ["超市里的九条怜", { [direction.id]: optionId["方向:↘ 下行"], [role.id]: optionId["作用:铺垫"] }],
    ["天台对峙", { [direction.id]: optionId["方向:↗ 上行"], [role.id]: optionId["作用:冲突"] }],
    ["雨夜收尾", { [direction.id]: optionId["方向:→ 平"], [role.id]: optionId["作用:余韵"] }],
  ]);
  const first = onLine[0];

  // 计划页：每一行标题后面是小标签（作者看过的 `[↘] [铺垫]`）。
  await goToOutline(page);
  const section = lineSection(page, "情绪线");
  await expect(section).toBeVisible();
  await expect.poll(() => tags(row(page, first.id))).toEqual([["option", "↘ 下行", ""], ["option", "铺垫", ""]]);
  expect(await tags(row(page, onLine[1].id))).toEqual([["option", "↗ 上行", ""], ["option", "冲突", ""]]);
  expect(await tags(row(page, onLine[2].id))).toEqual([["option", "→ 平", ""], ["option", "余韵", ""]]);
  await shoot(page, "2-outline-tags.png", section);

  // 作者在节点详情里把第一个节点的方向改成上行：书里跟着改，那一行的标签跟着变。
  await row(page, first.id).click({ position: { x: 60, y: 10 } });
  await expect(details(page)).toBeVisible();
  await choose(page, "方向", "↗ 上行");
  await expect.poll(async () => (await book(page, world)).nodes.find((node) => node.id === first.id)?.fieldValues).toEqual({
    [direction.id]: optionId["方向:↗ 上行"],
    [role.id]: optionId["作用:铺垫"],
  });
  await expect.poll(() => tags(row(page, first.id))).toEqual([["option", "↗ 上行", ""], ["option", "铺垫", ""]]);
  await shoot(page, "3-node-details-edit.png", details(page));

  // 下一轮：AI 读这个节点，工具真回给模型的那一份是改过之后的值（字段名 → 选项文字）。
  const later = await chat(world, "看看第一个节点", `[lambda: [("c-read", "read_plan_node", {"title_or_id": "${first.id}"})]]`);
  expect(later.returns["c-read"].fields).toEqual({ 方向: "↗ 上行", 作用: "铺垫" });
  expect((later.returns["c-read"].story_line as { template: unknown[] }).template).toEqual([
    { name: "方向", type: "single", options: EMOTION.方向 },
    { name: "作用", type: "single", options: EMOTION.作用 },
  ]);
});

test("故事线设置：写作用描述、套用预设「情绪折线」；删一个有值的字段先确认、数对，取消值还在，确认才清", async ({ page, world }) => {
  await page.goto("/");
  await goToOutline(page);
  await page.getByRole("button", { name: "设置故事线「主线」" }).click();
  const description = page.getByRole("textbox", { name: "作用描述" });
  await description.fill("主案：沈砚一路查下去的那条线");
  await description.blur();
  await expect.poll(async () => (await book(page, world)).lines.find((one) => one.id === "l1")?.description).toBe("主案：沈砚一路查下去的那条线");
  await page.getByRole("combobox", { name: "套用预设" }).selectOption("情绪折线");
  await expect
    .poll(async () => (await book(page, world)).lines.find((one) => one.id === "l1")?.fields.map((field) => [field.name, field.options.map((option) => option.label)]))
    .toEqual([["方向", EMOTION.方向], ["作用", EMOTION.作用]]);
  await shoot(page, "1-line-settings-preset.png", page.getByRole("dialog", { name: "故事线设置" }));

  // 造前提（走接口）：两个节点有「方向」。
  const line = (await book(page, world)).lines.find((one) => one.id === "l1")!;
  const optionId = valueIds(line);
  for (const [node, label] of [["n1", "↘ 下行"], ["n3", "↗ 上行"]] as const) {
    const response = await page.request.patch(`${world.baseURL}/api/plan-nodes/${node}`, { data: { fieldValues: { [line.fields[0].id]: optionId[`方向:${label}`] } } });
    expect(response.ok()).toBe(true);
  }
  await page.reload();
  await goToOutline(page);
  await page.getByRole("button", { name: "设置故事线「主线」" }).click();

  // 删「方向」：两个节点上有值 → 确认框说 2 个节点；取消 → 字段和值都还在。
  await page.locator("[data-field-template-editor]").getByRole("button", { name: "删掉字段「方向」" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("2 个节点上有这一格的值，删掉会一起清掉");
  await shoot(page, "1b-delete-field-confirm.png", dialog);
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.locator(`[data-field-template-editor] [data-field-row="${line.fields[0].id}"]`)).toBeVisible();
  const kept = await book(page, world);
  expect(kept.lines.find((one) => one.id === "l1")?.fields.map((field) => field.name)).toEqual(["方向", "作用"]);
  expect(kept.nodes.find((node) => node.id === "n3")?.fieldValues).toEqual({ [line.fields[0].id]: optionId["方向:↗ 上行"] });

  // 确认 → 字段没了、两个节点上的值都清掉。
  await page.locator("[data-field-template-editor]").getByRole("button", { name: "删掉字段「方向」" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "删掉" }).click();
  await expect.poll(async () => (await book(page, world)).lines.find((one) => one.id === "l1")?.fields.map((field) => field.name)).toEqual(["作用"]);
  const after = await book(page, world);
  expect(after.nodes.filter((node) => line.fields[0].id in node.fieldValues)).toEqual([]);
});

test("AI 改节点的字段值、提一条带模板的新线：live 里那一行小标签旧的划掉新的绿、新线绿影带模板名；采纳后书里是新值", async ({ page, world }) => {
  // 前提（走接口）：主线有「情绪折线」那两格，n1 下行。
  const fields: FieldDef[] = [
    { id: "01JC2E00000000000000000001", name: "方向", type: "single", options: EMOTION.方向.map((label, at) => ({ id: `01JC2E0000000000000000001${at}`, label })) },
    { id: "01JC2E00000000000000000002", name: "作用", type: "single", options: EMOTION.作用.map((label, at) => ({ id: `01JC2E000000000000000002${String(at).padStart(2, "0")}`, label })) },
  ];
  expect((await page.request.patch(`${world.baseURL}/api/story-lines/l1`, { data: { fields } })).ok()).toBe(true);
  expect((await page.request.patch(`${world.baseURL}/api/plan-nodes/n1`, { data: { fieldValues: { [fields[0].id]: fields[0].options[1].id } } })).ok()).toBe(true);

  const [[setFields, newLine]] = await proposeToolRounds(world, {
    threadId: "e2e-line-fields-live",
    chapterId: "c3",
    rounds: [[
      { tool: "propose_plan_node", args: { action: "set_fields", id: "n1", fields: { 方向: "↗ 上行" }, rationale: "这一段情绪该往上走" } },
      { tool: "propose_story_line", args: { action: "add", title: "情绪线", template: "情绪折线", description: "这一卷的情绪起落", after_id: "l2", rationale: "另起一条情绪线" } },
    ]],
  });
  expect(setFields).toBeTruthy();
  expect(newLine).toBeTruthy();

  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().getByText("待处理 2 条", { exact: true })).toBeVisible({ timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  await expect(capsule(page)).toBeVisible();

  // 第一处：n1 那一行，方向那一格「↘ 下行」划掉、「↗ 上行」绿；没改的格子照常。
  await expect.poll(() => tags(row(page, "n1"))).toEqual([["option", "↘ 下行", "removed"], ["option", "↗ 上行", "added"]]);
  await shoot(page, "4-live-node-tags.png");

  // 应用这一处：书里 n1 的方向是上行；胶囊跳到下一条待处理的（新线）。
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect
    .poll(async () => (await book(page, world)).nodes.find((node) => node.id === "n1")?.fieldValues)
    .toEqual({ [fields[0].id]: fields[0].options[0].id });

  // 第二处：新线的绿影，带上模板名和作用描述。
  const ghost = tree(page).locator("[data-ghost-line]");
  await expect(ghost).toContainText("情绪线", { timeout: 15_000 });
  await expect(ghost).toContainText("情绪折线");
  await shoot(page, "5-live-new-line-template.png", ghost);
});
