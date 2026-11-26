import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { resolvePython } from "./lib/python";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 段号链那张卡上的小锁（单子 order-fe-chain-lock-grey；CONTROL 10-27 合「一章分几块写」时记下的疑点）：一章分两块写、第二块接在第一块后面、第一块还待
 * 处理，这一章**只锁了某个节拍**时，第二块的卡挂不挂小锁、「连同它依赖的那几条一起采纳」灰不灰。
 *
 * 夹具（样书第 3 章：b4「雨停」第 1 段、b5「未拆的信」第 2 段、b6「南市火光」第 3–5 段）：第一块插在第 1 段后面（两段）；第二块接在第一块后面——它的段号是
 * 叠着第一块数的（`after_paragraph: 3`），换算回原书，两块都落在第 1、2 段之间（碰到第 1、2 段，即 b4、b5）。
 *
 * - 不相交：锁 b6。两块的落点都碰不到它 → 不该灰；点「连同……」两块都落对。
 * - 盖住（对照）：锁 b5。两块的落点都碰到第 2 段 → 该灰，书不动。
 *
 * 真后端（`startSampleWorld`）：提议走 `/agent/chat` 真入口、模型按步写死（同 `paragraph-chain.spec.ts`），锁走 `POST /locks/toggle`。浏览器里只看、只点。
 * 截图 `.tmp/chain-lock/`。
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
const SHOTS = resolve(HERE, "../../.tmp/chain-lock");
const THREAD = "chapter:c3";
const TOGETHER = "连同它依赖的那几条一起采纳";
const FIRST = ["块一甲：沈砚推门出去，雨还没停。", "块一乙：他把灯笼提高了一点。"];
const SECOND = "块二甲：石碑后面有人影一闪。";

/** 两轮：每一轮模型提一块。第一块插在第 1 段后面；第二块的段号对着「书 + 第一块」算（接在第一块最后一段后面）。交回 [第一块 id, 第二块 id]。 */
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
    ("接着第1段往下写一段", {"chapter_id": "c3", "action": "insert_after", "after_paragraph": 1,
                          "head": paragraphs[0][:12], "new_text": first, "rationale": "接着写"}),
    ("再往下写一段", {"chapter_id": "c3", "action": "insert_after", "after_paragraph": 1 + len(first_lines),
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
            json={"threadId": thread, "runId": f"e2e-chain-lock-{number}-{uuid4()}", "tools": [], "context": [],
                  "messages": [{"id": f"u{number}", "role": "user", "content": words}], "forwardedProps": {"contextText": "e2e"}},
        )
        assert response.status_code == 200, response.text
        assert "RUN_ERROR" not in response.text, response.text
    # 按记下的字认。第 3 章段间空一行，记下的那一份照这一章排（AINOBLANK，作者 11-19「看这一章原来的样子」）：头上一个换行（落进书里和上一段之间
    # 正好一个空行；后面那一处原来就是一个空行，不再补）、段与段之间一个空行。
    stored_first, stored_second = "\\n" + "\\n\\n".join(first_lines), "\\n" + second
    ids = {item["payload"]["text"]: item["id"] for item in client.get("/change-items", params={"threadId": thread}).json()}
    assert set(ids) == {stored_first, stored_second}, ids
    print(json.dumps([ids[stored_first], ids[stored_second]]))
`;
import { railItem } from "./lib/nav";

const execFileAsync = promisify(execFile);

/** 异步跑 python（e2e 里不许同步起子进程：`e2e/README.md`「worker 不许堵事件循环」）。 */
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

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function statuses(world: World): Promise<Record<string, string>> {
  const items = (await api(world, "GET", `/change-items?threadId=${encodeURIComponent(THREAD)}`)) as { id: string; status: string }[];
  return Object.fromEntries(items.map((item) => [item.id, item.status]));
}

async function chapterText(world: World): Promise<string> {
  const work = (await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] };
  return work.chapters.find((chapter) => chapter.id === "c3")?.text ?? "";
}

async function chapterParagraphs(world: World): Promise<string[]> {
  return (await chapterText(world)).split(/\n(?:[\t ]*\n)*/).filter((part) => part !== "");
}

/** 锁第 3 章的某一拍（真 `POST /locks/toggle`），书里只这一把。 */
async function lockBeat(world: World, beatId: string): Promise<void> {
  await api(world, "POST", "/locks/toggle", { kind: "beat", id: beatId, versionKey: null });
  const work = (await api(world, "GET", "/work")) as { locks: { kind: string; id: string }[] };
  expect(work.locks.map((one) => `${one.kind}:${one.id}`)).toEqual([`beat:${beatId}`]);
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"]`);

async function openThread(page: Page): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await sidebar(page).getByRole("button", { name: /接着第1段往下写一段/ }).first().click();
}

async function shoot(target: Locator, page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("只锁了和两块落点都不相交的那一拍（b6「南市火光」）：第二块的卡不挂小锁，「连同……」不灰；点了两块都落对", async ({ page, world }) => {
  const [first, second] = await propose(world);
  await lockBeat(world, "b6");
  const before = await chapterParagraphs(world);
  const beforeText = await chapterText(world);
  expect(beforeText.startsWith(`${before[0]}\n\n`), "第 1、2 段之间原来空一行").toBe(true);

  await openThread(page);
  const one = card(page, first);
  const two = card(page, second);
  await two.scrollIntoViewIfNeeded();
  await expect(two.getByText("接在上一步后面")).toBeVisible({ timeout: 30_000 });
  await shoot(two, page, "1-disjoint-second-card.png");
  // 第一块：落在第 1、2 段之间，碰不到 b6。
  await expect(one.locator("[data-card-locked]")).toHaveCount(0);
  // 第二块：换算回原书也落在第 1、2 段之间，碰不到 b6——不挂小锁，「连同……」按得下去。
  await expect(two.locator("[data-card-locked]")).toHaveCount(0);
  const together = two.getByRole("button", { name: TOGETHER });
  await expect(together).toBeEnabled();

  await together.click();
  await expect.poll(() => statuses(world)).toEqual({ [first]: "adopted", [second]: "adopted" });
  expect(await chapterParagraphs(world)).toEqual([before[0], ...FIRST, SECOND, ...before.slice(1)]);
  // 整章逐字（AINOBLANK）：插在第 1、2 段之间的三段，前后、彼此之间都正好一个空行，同这一章原来的段间一样。
  expect(await chapterText(world)).toBe(`${before[0]}\n\n${[...FIRST, SECOND].join("\n\n")}${beforeText.slice(before[0].length)}`);
});

test("对照：锁的那一拍正好盖住落点（b5「未拆的信」第 2 段）：第二块的卡挂小锁，「连同……」灰；书不动", async ({ page, world }) => {
  const [, second] = await propose(world);
  await lockBeat(world, "b5");
  const before = await chapterParagraphs(world);

  await openThread(page);
  const two = card(page, second);
  await two.scrollIntoViewIfNeeded();
  await expect(two.getByText("接在上一步后面")).toBeVisible({ timeout: 30_000 });
  await shoot(two, page, "2-covered-second-card.png");
  await expect(two.locator("[data-card-locked]")).toHaveCount(1);
  await expect(two.getByRole("button", { name: TOGETHER })).toBeDisabled();
  expect(await chapterParagraphs(world)).toEqual(before);
});
