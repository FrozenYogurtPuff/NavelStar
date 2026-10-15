import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/*
  F 单（作者 10-15「建议做的全做」）：AI 提议改写作守则的正文、停用 / 启用、删，改书名。真浏览器、真后端、不拦网络：

  - 每个动作一条：桩一轮（`proposeToolRounds` 走真的 `propose_writing_rule` / `propose_work_title`）→ 协作栏那张卡上点「应用」→ **作者平时
    看它的地方**看得到变了（项目设置「写作守则」那一栏、顶栏书名），`GET /api/work` 也变了 → 「撤回」→ `GET /api/work` 逐字段回到原样
    （删掉的守则同 id、同正文、同启用、同两个时刻、同来源放回）。
  - live mode 一条：一轮里提改守则正文、删守则、改书名，进 live 一路走完，各落到它平时的地方画出来。

  截图在 `.tmp/fe-rules-title-gaps/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-rules-title-gaps");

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

type JsonObject = Record<string, unknown>;

/** e2e 自己建的两条守则（样书里一条都没有）：一条启用着，一条停用着。正文都不到 14 个字，卡的抬头整句摆得下。 */
const RULE = "01M4XG9MBKXHPRZTNFA49300R1";
const RULE_TEXT = "e2e守则：对话多一点。";
const PAUSED = "01M4XG9MBKXHPRZTNFA49300R2";
const PAUSED_TEXT = "e2e停用的守则：少写心理。";
const BOOK = "巡夜录";

async function call(world: World, method: string, route: string, body: JsonObject) {
  const response = await fetch(`${world.baseURL}/api${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} ${await response.text()}`).toBe(true);
}

async function seedRules(world: World) {
  await call(world, "POST", "/writing-rules", { id: RULE, text: RULE_TEXT });
  await call(world, "POST", "/writing-rules", { id: PAUSED, text: PAUSED_TEXT });
  await call(world, "PATCH", `/writing-rules/${PAUSED}`, { enabled: false });
}

/**
 * 作品里这一单碰得到的那两样（`GET /api/work`）：守则（六格全比，两个时刻也比：删了撤回要一样不少，改一格撤回连「改的时刻」一起写回）、
 * 书名。~~改一格那几条去掉 `updatedAt` 再比~~：all-kinds 逐字段比红出来，撤回照 G 单改笔记正文那一路连它写回了。
 */
async function saved(world: World): Promise<JsonObject> {
  const response = await fetch(`${world.baseURL}/api/work`);
  expect(response.ok).toBe(true);
  const work = (await response.json()) as JsonObject;
  return { writingRules: work["writingRules"], title: work["title"] };
}

const collab = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page, kind: string): Locator => collab(page).locator(`li[data-card-kind="${kind}"]`).first();

async function openConversation(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await collab(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
}

async function applyCard(page: Page, kind: string) {
  const one = card(page, kind);
  await expect(one).toBeVisible({ timeout: 60_000 });
  await one.getByRole("button", { name: "应用", exact: true }).click();
  await expect(collab(page).getByText("已采纳", { exact: true })).toBeVisible({ timeout: 15_000 });
}

async function undoCard(page: Page, kind: string) {
  const undo = collab(page).getByRole("button", { name: "撤回", exact: true });
  await expect(undo).toBeVisible();
  await undo.click();
  await expect(card(page, kind).getByRole("button", { name: "应用", exact: true })).toBeVisible({ timeout: 15_000 });
}

/** 作品菜单 →「项目设置」→ 左边「写作守则」（同 `skills.spec.ts`）。看完按 Esc 关掉，回到协作栏。 */
async function openRules(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "写作守则" }).click();
  return settings;
}

const ruleRow = (scope: Locator | Page, id: string) => scope.locator(`[data-rule-row="${id}"]`);

/** 一块 diff 改完之后的样子：拷一份、拿掉标成删掉的那几段，剩下的字（去掉首尾空白）。 */
const afterText = (diff: Locator) =>
  diff.evaluate((element) => {
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll('[data-diff="removed"]').forEach((one) => one.remove());
    return (copy.textContent ?? "").trim();
  });
const findRule = (work: JsonObject, id: string) => (work["writingRules"] as JsonObject[]).find((one) => one["id"] === id);

type Case = {
  readonly name: string;
  readonly kind: string;
  readonly tool: string;
  readonly args: JsonObject;
  /** 卡上的标题行。 */
  readonly title: string;
  /** 应用之后：作品里、作者平时看它的地方。 */
  readonly landed: (page: Page, work: JsonObject) => Promise<void>;
};

const CASES: readonly Case[] = [
  {
    name: "改守则正文",
    kind: "writing.rule.edit",
    tool: "propose_writing_rule",
    args: { action: "edit", id: RULE, text: "e2e守则：对话再多些。" },
    title: RULE_TEXT,
    landed: async (page, work) => {
      expect(findRule(work, RULE)?.["text"]).toBe("e2e守则：对话再多些。");
      const settings = await openRules(page);
      await expect(ruleRow(settings, RULE).getByRole("textbox")).toHaveValue("e2e守则：对话再多些。");
      await page.keyboard.press("Escape");
    },
  },
  {
    name: "停用守则",
    kind: "writing.rule.edit",
    tool: "propose_writing_rule",
    args: { action: "set_enabled", id: RULE, enabled: false },
    title: RULE_TEXT,
    landed: async (page, work) => {
      expect(findRule(work, RULE)?.["enabled"]).toBe(false);
      const settings = await openRules(page);
      await expect(ruleRow(settings, RULE).getByRole("checkbox")).not.toBeChecked();
      await page.keyboard.press("Escape");
    },
  },
  {
    name: "启用一条停用的守则",
    kind: "writing.rule.edit",
    tool: "propose_writing_rule",
    args: { action: "set_enabled", id: PAUSED, enabled: true },
    title: PAUSED_TEXT,
    landed: async (page, work) => {
      expect(findRule(work, PAUSED)?.["enabled"]).toBe(true);
      const settings = await openRules(page);
      await expect(ruleRow(settings, PAUSED).getByRole("checkbox")).toBeChecked();
      await page.keyboard.press("Escape");
    },
  },
  {
    name: "删守则（停用着的那一条）",
    kind: "writing.rule.remove",
    tool: "propose_writing_rule",
    args: { action: "remove", id: PAUSED },
    title: PAUSED_TEXT,
    landed: async (page, work) => {
      expect(findRule(work, PAUSED)).toBeUndefined();
      const settings = await openRules(page);
      await expect(ruleRow(settings, RULE)).toBeVisible();
      await expect(ruleRow(settings, PAUSED)).toHaveCount(0);
      await page.keyboard.press("Escape");
    },
  },
  {
    name: "改书名",
    kind: "work.title",
    tool: "propose_work_title",
    args: { title: "e2e夜巡记" },
    title: `${BOOK} → e2e夜巡记`,
    landed: async (page, work) => {
      expect(work["title"]).toBe("e2e夜巡记");
      await expect(page.getByRole("button", { name: "给作品起名" }).first()).toHaveText("e2e夜巡记");
    },
  },
];

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

for (const [index, one] of CASES.entries()) {
  test(`${one.name}：卡上点「应用」→ 平时看它的地方看得到、作品变了 → 撤回 → 逐字段回到原样`, async ({ page, world }) => {
    test.setTimeout(120_000);
    await seedRules(world);
    await proposeToolRounds(world, {
      threadId: `e2e-f-${index}`,
      chapterId: "c3",
      rounds: [[{ tool: one.tool, args: { rationale: "e2e", ...one.args } }]],
    });
    page.on("dialog", (dialog) => void dialog.accept());
    const before = await saved(world);

    await openConversation(page);
    const proposal = card(page, one.kind);
    await expect(proposal).toBeVisible({ timeout: 60_000 });
    await expect(proposal.locator("[data-card-title]")).toHaveText(one.title);

    await applyCard(page, one.kind);
    await one.landed(page, await saved(world));
    await page.mouse.move(2, 2);
    await page.screenshot({ path: resolve(SHOTS, `${index + 1}-${one.kind}-applied.png`), animations: "disabled" });

    await page.getByRole("button", { name: "创作", exact: true }).click();
    await undoCard(page, one.kind);
    await expect.poll(async () => saved(world)).toEqual(before);
  });
}

test("live mode：改守则正文、删守则、改书名，各落到它平时的地方画出来", async ({ page, world }) => {
  test.setTimeout(180_000);
  await seedRules(world);
  await proposeToolRounds(world, {
    threadId: "e2e-f-live",
    chapterId: "c3",
    rounds: [
      [
        { tool: "propose_writing_rule", args: { action: "edit", id: RULE, text: "e2e守则：对话再多些。", rationale: "e2e" } },
        { tool: "propose_writing_rule", args: { action: "remove", id: PAUSED, rationale: "e2e" } },
        { tool: "propose_work_title", args: { title: "e2e夜巡记", rationale: "e2e" } },
      ],
    ],
  });
  await openConversation(page);
  await expect(card(page, "work.title")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "进入 live mode" }).click();
  const nav = page.getByRole("group", { name: "live mode 导航" });
  const count = nav.locator("[data-live-count]");
  await expect(count).toHaveText(/^1\/3$/, { timeout: 15_000 });

  /*
    框跟着 live 走、live 条点一下就生效（CONTROL 10-15）：落到守则那两条时开的是「项目设置」框，框开着时点 live 条上的「下一处 / 上一处 /
    退出」**只点一下、不按 Esc**，就到了那一处——框里的下一条守则（框留着、换一行画），或者框关掉换了地方。~~先按 Esc 关框再翻~~：F 单那一版
    照「点第一下只关了框」写的。这里每一步都只点一次、不包重试：包了重试，「要点两下」会被第二下悄悄补上。
  */
  const settings = page.getByRole("dialog", { name: "项目设置" });
  const edited = page.locator(`[data-rule-row="${RULE}"] [data-live-rule-text]`);
  const removed = page.locator(`[data-rule-row="${PAUSED}"][data-live-mark="removed"]`, { hasText: "要删掉" });
  const title = page.locator("[data-live-work-title]");
  const step = async (name: string, at: string) => {
    await nav.getByRole("button", { name, exact: true }).click();
    await expect(count).toHaveText(at);
  };

  // 1/3 改守则正文：框开着，那一条正文那一框画逐字 diff（拿掉删掉的几段，剩下的是改完的整句）。
  await expect(settings).toBeVisible();
  await expect.poll(() => afterText(edited.first())).toBe("e2e守则：对话再多些。");
  await page.screenshot({ path: resolve(SHOTS, "live-1.png"), animations: "disabled" });

  // 2/3 删守则：下一处也在框里——框留着，换到那一行画红。
  await step("下一处", "2/3");
  await expect(settings).toBeVisible();
  await expect(removed).toBeVisible();
  await page.screenshot({ path: resolve(SHOTS, "live-2.png"), animations: "disabled" });

  // 3/3 改书名：不在框里——框关掉，顶栏书名画 diff。
  await step("下一处", "3/3");
  await expect(settings).toHaveCount(0);
  await expect.poll(() => afterText(title.first())).toBe("e2e夜巡记");
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "live-3.png"), animations: "disabled" });

  // 往回一处：又落进框里，框重新打开；框开着时点「退出」，退出 live、框跟着收掉。
  await step("上一处", "2/3");
  await expect(settings).toBeVisible();
  await nav.getByRole("button", { name: "退出 live mode", exact: true }).click();
  await expect(nav).toHaveCount(0);
  await expect(settings).toHaveCount(0);

  // 书里一样都没变。
  const now = await saved(world);
  expect(findRule(now, RULE)?.["text"]).toBe(RULE_TEXT);
  expect(findRule(now, PAUSED)).toBeDefined();
  expect(now["title"]).toBe(BOOK);
});
