import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { resolvePython } from "./lib/python";
import { startSampleWorld, type World } from "./lib/world";

/**
 * live 里一串挂着待定上级 / 排在待定兄弟后面的新添：前面那条应用之后，后面那条不许把已经落下的再画一遍（作者 10-11：「即使前面已经应用了，
 * 后面显示的时候还是不会接着已经显示的内容只显示新增的节点，大概率会从建线开始重新再显示一遍新增+现在已有的，导致重复两次」）。
 *
 * 提议走产品路径（同 `pending-plan-chain.spec.ts` / `pending-time-chain.spec.ts`：`/agent/chat` 真入口，模型按步写死、后一步用前一步回包里
 * 铸好的 id），浏览器里只点胶囊，不拦网络（README 第 1 条）：
 * - 故事线：新线 L「第一卷感情线」、L 上的新节点 A「初遇」、排在 A 后面的新节点 B「误会」；
 * - 时间点：T「北上」排在书里 sf4 后面、t1「渡河」排在 T 后面、t2「入京」排在 t1 后面。
 *
 * 判据数的是**那一页上看得见的行**（故事线大纲：线那一块、真节点行、绿影行；时间轴：真行、绿影行），每个标题各出现几次、绿影是哪几行。
 * 每一步看到的那一份另记在 `.tmp/be-live-chain-dup/seen-*.json`（报告里那张复现表）。截图在 `.tmp/be-live-chain-dup/`。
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
const SHOTS = resolve(HERE, "../../.tmp/be-live-chain-dup");
const THREAD = "chapter:c3";

/** 一轮：模型分几步提，每一步拿前面回包里铸好的 id 现算这一步的落点（`STEPS` 换成具体那几步）。交回 {标题: 条目 id}。 */
const PROPOSE = `
import json, sys
from uuid import uuid4
from backend.e2e_fixture import fixture_client  # 带开发钥匙的 TestClient（页面钥匙）
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
import backend.agent as agent
from backend.app import create_app

package, thread, said = sys.argv[1:4]
WHY = "e2e 链上重复"
returns = {}

def minted(call_id):
    result = returns[call_id]
    if isinstance(result, str):
        result = json.loads(result)
    assert "error" not in result, result
    return result["item"]["payload"]["id"]

def node(call_id, title, **landing):
    return (call_id, "propose_plan_node", {"action": "add", "id": None, "line_id": None, "parent_id": None, "after_id": None,
                                            **landing, "title": title, "body": f"{title}的安排", "rationale": WHY})

def point(call_id, title, after_id):
    return (call_id, "propose_time_point", {"action": "add", "id": None, "parent_id": None, "after_id": after_id,
                                             "title": title, "description": f"{title}那一天", "rationale": WHY})

STEPS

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
        json={"threadId": thread, "runId": f"e2e-chain-dup-{uuid4()}", "tools": [], "context": [],
              "messages": [{"id": "u1", "role": "user", "content": said}],
              "forwardedProps": {"contextText": "e2e"}},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text
    items = client.get("/change-items", params={"threadId": thread}).json()
    print(json.dumps({item["payload"]["title"]: item["id"] for item in items}, ensure_ascii=False))
`;
import { railItem } from "./lib/nav";

const PLAN_STEPS = `
steps = [
    lambda: [("c-L", "propose_story_line", {"action": "add", "id": None, "title": "第一卷感情线", "color": "#d9822b", "after_id": "l2", "rationale": WHY})],
    lambda: [node("c-A", "初遇", line_id=minted("c-L"))],
    lambda: [node("c-B", "误会", line_id=minted("c-L"), after_id=minted("c-A"))],
]
`;

const TIME_STEPS = `
steps = [
    lambda: [point("c-T", "北上", "sf4")],
    lambda: [point("c-t1", "渡河", minted("c-T"))],
    lambda: [point("c-t2", "入京", minted("c-t1"))],
]
`;

/** 异步跑（不堵这个 worker 的事件循环，README「worker 不许堵事件循环」）。 */
async function propose(world: World, steps: string, said: string, titles: readonly string[]): Promise<Record<string, string>> {
  const { stdout: out } = await promisify(execFile)(resolvePython(), ["-c", PROPOSE.replace("STEPS", steps), world.packagePath, THREAD, said], {
    cwd: resolve(HERE, "../.."),
    env: { ...process.env, NAVELSTAR_CONFIG_HOME: world.configHome, NAVELSTAR_HOME: world.runFolder, NAVELSTAR_BUILTIN_SKILLS: world.builtinSkills },
    encoding: "utf8",
  });
  const ids = JSON.parse(out.trim().split("\n").pop() ?? "{}") as Record<string, string>;
  expect(Object.keys(ids).sort()).toEqual([...titles].sort());
  return ids;
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const panel = (page: Page): Locator => page.getByRole("region", { name: "提议列表" });
const capsule = (page: Page): Locator => page.getByRole("group", { name: "审阅提议导航" });
const position = (page: Page): Locator => capsule(page).locator("span.tabular-nums");
const outline = (page: Page): Locator => page.getByRole("tree", { name: "故事线大纲" });

/** 进那一条对话、进 live mode，停在 1/3。 */
async function enterLive(page: Page, said: RegExp) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await sidebar(page).getByRole("button", { name: said }).first().click();
  await expect(panel(page).page().locator("[data-proposal-pending]")).toHaveText("3 条待处理", { timeout: 30_000 });
  await panel(page).page().getByRole("button", { name: "进入审阅提议" }).click();
  await expect(position(page)).toHaveText("1/3");
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
}

/**
 * 从第 1 处**直接**跳到最后一处（计数下面那条拖动条，拿到焦点按 End）：中间那几处没亮过，不在「走过的那几处」里（`liveTrail`），屏幕上
 * 它们只能由最后那一条的链画出来——问的正是「链上那几条照旧整串画出来」。~~按两下「下一处」~~：那样中间那几处各自亮过一次、自己画了，
 * 链不画它们也照样各一次，这一条咬不住。
 */
async function jumpToLast(page: Page, at: string) {
  await capsule(page).locator("[data-live-count]").hover();
  const track = page.locator("[data-live-scrubber-track]");
  await expect(track).toBeVisible();
  await track.focus();
  await page.keyboard.press("End");
  await expect(position(page)).toHaveText(at);
  await page.mouse.move(2, 2);
}

async function adoptAndLand(page: Page, next: string) {
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect(position(page)).toHaveText(next, { timeout: 15_000 });
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
}

/**
 * 故事线大纲上看得见的那几行，从上到下：线那一块（`线:` / 待定新线 `+线:`）、真节点（标题）、绿影（`+标题`）。
 * 待定新线那一块的抬头本身也挂着 `data-live-ghost`（它是线，不是一行节点），算在 `+线:` 里、不另算一行。
 */
async function outlineRows(page: Page): Promise<string[]> {
  return outline(page).evaluate((root) => {
    const rows: string[] = [];
    for (const element of root.querySelectorAll<HTMLElement>("section[aria-label], [data-outline-row], [data-live-ghost]")) {
      if (!element.checkVisibility()) continue;
      if (element.matches("section[aria-label]")) {
        rows.push(`${element.dataset.ghostLine !== undefined ? "+线:" : "线:"}${element.getAttribute("aria-label")}`);
        continue;
      }
      if (element.dataset.liveGhost !== undefined) {
        const line = element.closest<HTMLElement>("section[data-ghost-line]");
        if (line !== null && element.closest("[data-outline-body]") === null) continue;
        rows.push(`+${element.dataset.liveGhost}`);
        continue;
      }
      const title = element.querySelector<HTMLTextAreaElement>('textarea[aria-label$=" 标题"]')?.value ?? "";
      rows.push(title);
    }
    return rows;
  });
}

/** 时间轴左栏看得见的那几行：真行（标题）、绿影（`+标题`）。只数这一串里的标题。 */
async function timelineRows(page: Page, titles: readonly string[]): Promise<string[]> {
  return page.locator("aside[data-float-rail]").first().evaluate((root, wanted) => {
    const rows: string[] = [];
    for (const element of root.querySelectorAll<HTMLElement>("[data-row-id], [data-live-ghost]")) {
      if (!element.checkVisibility()) continue;
      if (element.dataset.liveGhost !== undefined) {
        rows.push(`+${element.dataset.liveGhost}`);
        continue;
      }
      const text = element.querySelector("button")?.textContent ?? "";
      const title = wanted.find((one) => text.includes(one));
      if (title !== undefined) rows.push(title);
    }
    return rows;
  }, titles);
}

/** 一个标题在这一串里出现几次（线那一块、真行、绿影都算）。 */
const countOf = (rows: readonly string[], title: string) =>
  rows.filter((row) => row === title || row === `+${title}` || row === `线:${title}` || row === `+线:${title}`).length;
const ghostsIn = (rows: readonly string[]) => rows.filter((row) => row.startsWith("+") && !row.startsWith("+线:"));

/** 这一步看到的那一份记下来（复现表）。 */
function note(name: string, rows: readonly string[]) {
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(resolve(SHOTS, `seen-${name}.json`), `${JSON.stringify(rows)}\n`);
}

async function shoot(page: Page, target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const PLAN = ["第一卷感情线", "初遇", "误会"] as const;
const TIME = ["北上", "渡河", "入京"] as const;

test.describe("故事线：新线 L、L 上的 A、排在 A 后面的 B", () => {
  test("三条都待定，从 L 直接跳到 B（A 没亮过）：L、A、B 各出现一次，都是绿影（整串照旧画出来）", async ({ page, world }) => {
    await propose(world, PLAN_STEPS, "搭第一卷的感情线", PLAN);
    await enterLive(page, /搭第一卷的感情线/);
    await jumpToLast(page, "3/3");
    await expect(outline(page).locator('[data-live-ghost="误会"]')).toBeVisible();

    const rows = await outlineRows(page);
    note("plan-1-all-pending-at-B", rows);
    expect(PLAN.map((title) => countOf(rows, title))).toEqual([1, 1, 1]);
    expect(rows.filter((row) => row.includes("第一卷感情线") || row.includes("初遇") || row.includes("误会"))).toEqual([
      "+线:第一卷感情线",
      "+初遇",
      "+误会",
    ]);
  });

  test("✓ L → 亮 A：只有 A 一条绿影、挂在真线 L 底下；✓ A → 亮 B：只有 B 一条绿影、排在真节点 A 后面；L、A、B 各只出现一次", async ({
    page,
    world,
  }) => {
    await propose(world, PLAN_STEPS, "搭第一卷的感情线", PLAN);
    await enterLive(page, /搭第一卷的感情线/);
    note("plan-2-at-L", await outlineRows(page));

    await adoptAndLand(page, "2/3");
    await expect(outline(page).locator('[data-live-ghost="初遇"]').first()).toBeVisible();
    const atA = await outlineRows(page);
    note("plan-3-L-adopted-at-A", atA);
    expect(PLAN.map((title) => countOf(atA, title))).toEqual([1, 1, 0]);
    expect(ghostsIn(atA)).toEqual(["+初遇"]);
    // 挂在真线那一块里：线那一块之后、下一块之前。
    const realLine = atA.indexOf("线:第一卷感情线");
    expect(realLine).toBeGreaterThanOrEqual(0);
    const nextSection = atA.findIndex((row, at) => at > realLine && (row.startsWith("线:") || row.startsWith("+线:")));
    expect(atA.slice(realLine, nextSection < 0 ? undefined : nextSection)).toEqual(["线:第一卷感情线", "+初遇"]);

    await adoptAndLand(page, "3/3");
    await expect(outline(page).locator('[data-live-ghost="误会"]').first()).toBeVisible();
    const atB = await outlineRows(page);
    note("plan-4-A-adopted-at-B", atB);
    // 先拍（修前红在下面那几句上，照片也要留下来）：亮 B 时整个大纲那一栏。
    await shoot(page, outline(page), "plan-at-B-after-L-A-adopted.png");
    expect(PLAN.map((title) => countOf(atB, title))).toEqual([1, 1, 1]);
    expect(ghostsIn(atB)).toEqual(["+误会"]);
    const line = atB.indexOf("线:第一卷感情线");
    const after = atB.findIndex((row, at) => at > line && (row.startsWith("线:") || row.startsWith("+线:")));
    expect(atB.slice(line, after < 0 ? undefined : after)).toEqual(["线:第一卷感情线", "初遇", "+误会"]);
  });
});

test.describe("时间点：T 排在 sf4 后面、t1 排在 T 后面、t2 排在 t1 后面", () => {
  test("三条都待定，从 T 直接跳到 t2（t1 没亮过）：T、t1、t2 各出现一次，都是绿影（整串照旧画出来）", async ({ page, world }) => {
    await propose(world, TIME_STEPS, "排第二卷开头那几天", TIME);
    await enterLive(page, /排第二卷开头那几天/);
    await jumpToLast(page, "3/3");
    await expect(page.locator('aside[data-float-rail] [data-live-ghost="入京"]')).toBeVisible();

    const rows = await timelineRows(page, TIME);
    note("time-1-all-pending-at-t2", rows);
    expect(TIME.map((title) => countOf(rows, title))).toEqual([1, 1, 1]);
    expect(rows).toEqual(["+北上", "+渡河", "+入京"]);
  });

  test("✓ T → 亮 t1：只有 t1 一条绿影、排在真行 T 后面；✓ t1 → 亮 t2：只有 t2 一条绿影；各只出现一次", async ({ page, world }) => {
    await propose(world, TIME_STEPS, "排第二卷开头那几天", TIME);
    await enterLive(page, /排第二卷开头那几天/);
    note("time-2-at-T", await timelineRows(page, TIME));

    await adoptAndLand(page, "2/3");
    await expect(page.locator('aside[data-float-rail] [data-live-ghost="渡河"]').first()).toBeVisible();
    const atT1 = await timelineRows(page, TIME);
    note("time-3-T-adopted-at-t1", atT1);
    expect(atT1).toEqual(["北上", "+渡河"]);

    await adoptAndLand(page, "3/3");
    await expect(page.locator('aside[data-float-rail] [data-live-ghost="入京"]').first()).toBeVisible();
    const atT2 = await timelineRows(page, TIME);
    note("time-4-t1-adopted-at-t2", atT2);
    await shoot(page, page.locator("aside[data-float-rail]").first(), "time-at-t2-after-T-t1-adopted.png");
    expect(atT2).toEqual(["北上", "渡河", "+入京"]);
  });
});
