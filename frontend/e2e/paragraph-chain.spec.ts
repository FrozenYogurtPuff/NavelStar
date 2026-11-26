import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { resolvePython } from "./lib/python";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 一章分两块写，第二块接在第一块后面（单子 order-be-chained-paragraph-ui 第 1 条），真后端走一遍：AI 真提、作者真点。
 *
 * 提议走产品路径：`/agent/chat` 真入口，模型按步写死（同 `pending-plan-chain.spec.ts`）——两轮，各提一块：第一块插在第 3 章最后一段后面
 * （两段），第二块插在第一块后面（段号对着 AI 读到的那一份：书 + 第一块，后端记提议时就核这一份）。浏览器里只点，不拦网络。
 *
 * - 第一块还待处理：第二块的卡上不是「原文已变」，是「接在上一步后面」和「连同它依赖的那几条一起采纳」；
 * - 点它 → 两块都记成已采纳，书里第 3 章末尾是第一块的两段、再是第二块，次序对。
 *
 * 截图 `.tmp/paragraph-chain/`。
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
const SHOTS = resolve(HERE, "../../.tmp/paragraph-chain");
const THREAD = "chapter:c3";
const TOGETHER = "连同它依赖的那几条一起采纳";
const FIRST = ["块一甲：沈砚推门出去，雨还没停。", "块一乙：他把灯笼提高了一点。"];
const SECOND = "块二甲：石碑后面有人影一闪。";

/** 两轮：每一轮模型提一块。第二块的段号对着「书 + 第一块」算。交回 [第一块的条目 id, 第二块的条目 id]。 */
const PROPOSE = `
import json, sys
from uuid import uuid4
from backend.e2e_fixture import fixture_client  # 带开发钥匙的 TestClient（页面钥匙）
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
import backend.agent as agent
from backend.agent_tools import _addressable_paragraphs
from backend.app import create_app
from backend.storage import load_work

package, thread, first, second = sys.argv[1:5]
paragraphs = _addressable_paragraphs(next(c for c in load_work(package)["chapters"] if c["id"] == "c3")["text"])
first_lines = first.split("\\n")
rounds = [
    ("接着第3回往下写一段", {"chapter_id": "c3", "action": "insert_after", "after_paragraph": len(paragraphs),
                           "head": paragraphs[-1][:12], "new_text": first, "rationale": "接着写"}),
    ("再往下写一段", {"chapter_id": "c3", "action": "insert_after", "after_paragraph": len(paragraphs) + len(first_lines),
                    "head": first_lines[-1][:12], "new_text": second, "rationale": "接着写"}),
]

def scripted(args):
    called = []
    async def stream(messages, _info):
        if not called:
            called.append(True)
            yield {0: DeltaToolCall(name="propose_text_change", json_args=json.dumps(args, ensure_ascii=False), tool_call_id="c-text")}
            return
        yield "写好了。"
    return FunctionModel(stream_function=stream)

with fixture_client(create_app(package)) as client:
    for number, (words, args) in enumerate(rounds, start=1):
        model = scripted(args)
        agent.configured_model = lambda: model
        response = client.post(
            "/agent/chat",
            headers={"x-agent-thread-id": thread, "x-agent-focus": json.dumps({"kind": "chapter", "id": "c3"}), "x-agent-now-time-id": "t3"},
            json={"threadId": thread, "runId": f"e2e-chain-{number}-{uuid4()}", "tools": [], "context": [],
                  "messages": [{"id": f"u{number}", "role": "user", "content": words}], "forwardedProps": {"contextText": "e2e"}},
        )
        assert response.status_code == 200, response.text
        assert "RUN_ERROR" not in response.text, response.text
    # 按记下的字认（/change-items 回来的先后不是提议的先后）。第 3 章段间空一行，记下的那一份照这一章排（AINOBLANK，作者 11-19「看这一章原来的样子」）：
    # 头上一个换行（落进书里和上一段之间正好一个空行）、段与段之间一个空行。
    stored_first, stored_second = "\\n" + "\\n\\n".join(first_lines), "\\n" + second
    ids = {item["payload"]["text"]: item["id"] for item in client.get("/change-items", params={"threadId": thread}).json()}
    assert set(ids) == {stored_first, stored_second}, ids
    print(json.dumps([ids[stored_first], ids[stored_second]]))
`;
import { railItem } from "./lib/nav";

const execFileAsync = promisify(execFile);

/** 异步跑 python（~~`execFileSync`~~）：同步跑会把 worker 的事件循环堵上几秒，下一句 `fetch` 撞上被对面关掉的闲连接（`e2e/README.md`「worker 不许堵事件循环」）。 */
async function propose(world: World): Promise<[string, string]> {
  const { stdout: out } = await execFileAsync(resolvePython(), ["-c", PROPOSE, world.packagePath, THREAD, FIRST.join("\n"), SECOND], {
    cwd: resolve(HERE, "../.."),
    env: { ...process.env, NAVELSTAR_CONFIG_HOME: world.configHome, NAVELSTAR_HOME: world.runFolder, NAVELSTAR_BUILTIN_SKILLS: world.builtinSkills },
    encoding: "utf8",
  });
  const ids = JSON.parse(out.trim().split("\n").pop() ?? "[]") as string[];
  expect(ids).toHaveLength(2);
  return [ids[0], ids[1]];
}

async function statuses(world: World): Promise<Record<string, string>> {
  const response = await fetch(`${world.backendBase}/change-items?threadId=${encodeURIComponent(THREAD)}`);
  const items = (await response.json()) as { id: string; status: string }[];
  return Object.fromEntries(items.map((item) => [item.id, item.status]));
}

async function chapterText(world: World): Promise<string> {
  const response = await fetch(`${world.backendBase}/work`);
  const work = (await response.json()) as { chapters: { id: string; text: string }[] };
  return work.chapters.find((chapter) => chapter.id === "c3")?.text ?? "";
}

async function chapterParagraphs(world: World): Promise<string[]> {
  // 一个换行一段、空行不算一段（同 `manuscriptParagraphRanges`）。
  return (await chapterText(world)).split(/\n(?:[\t ]*\n)*/).filter((part) => part !== "");
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"]`);

async function shoot(target: Locator, page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("第二块接在第一块后面：卡上不是「原文已变」，点「连同……」两块都落对", async ({ page, world }) => {
  const [first, second] = await propose(world);
  const before = await chapterParagraphs(world);
  const beforeText = await chapterText(world);

  await page.goto("/");
  await railItem(page, "正文").click();
  await sidebar(page).getByRole("button", { name: /接着第3回往下写一段/ }).first().click();

  const two = card(page, second);
  await two.scrollIntoViewIfNeeded();
  await expect(two.getByText("接在上一步后面")).toBeVisible();
  await expect(two.getByRole("button", { name: TOGETHER })).toBeVisible();
  await expect(two.getByText("原文已变")).toHaveCount(0);
  await expect(two.getByRole("button", { name: "使用新版重做" })).toHaveCount(0);
  await expect(two.getByRole("button", { name: "覆盖应用" })).toHaveCount(0);
  await shoot(two, page, "1-second-card.png");

  await two.getByRole("button", { name: TOGETHER }).click();
  await expect.poll(() => statuses(world)).toEqual({ [first]: "adopted", [second]: "adopted" });
  expect(await chapterParagraphs(world)).toEqual([...before, ...FIRST, SECOND]);
  // 整章逐字（AINOBLANK）：第 3 章段间空一行，接上的三段和原来最后一段之间、彼此之间都正好一个空行，书里只有一种样子。
  expect(await chapterText(world)).toBe(`${beforeText}\n\n${[...FIRST, SECOND].join("\n\n")}`);
});
