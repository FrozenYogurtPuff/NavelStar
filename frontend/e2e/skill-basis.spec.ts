import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/*
  两件协作栏上的显示（作者 10-14 / 10-15），真浏览器、真后端，不拦网络：

  - 「读取技能的话，也要添加到 参考了 的那些小标记里」：书外放一个技能，桩一轮 AI 回答里 `read_skill` 读了它（真产品工具跑出来的那一次，
    `proposeToolRounds` 走 `/agent/chat`），那一轮「参考了」里看得见技能名和「技能」两个字；点它切到「过程」、落到那一步。
  - 「现在修改设定卡的在场退场时间时，预览卡片中无显示，需要添加对应显示」：桩一轮 `propose_card` 的 `set_existence`，协作栏那张卡上
    看得到「登场 一开始就在 → 名册被点」；应用之后照样看得到（~~已采纳的那一张拿现在的书重判，一格都不剩~~）。

  截图在 `.tmp/fe-skill-basis/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-skill-basis");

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

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });

/** 书外的技能文件夹（`<运行文件夹>/data/skills`，同 `skills.spec.ts` 的 `putSkill`）。 */
function putSkill(world: World, folder: string, text: string) {
  const file = join(world.runFolder, "data", "skills", folder, "SKILL.md");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf-8");
}

/** 到第 3 章、从历史目录进这段对话。 */
async function openConversation(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
}

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("AI 读了技能：那一轮「参考了」里有「审稿 技能」（名字取自回包，AI 传的是文件夹名）；点它切到「过程」、落到读技能那一步", async ({
  page,
  world,
}) => {
  putSkill(
    world,
    "review-pass",
    ["---", "name: 审稿", "description: 交稿前过一遍：错字、前后矛盾、人物口吻。", "---", "先看人物口吻，再看前后矛盾。", ""].join("\n"),
  );
  await proposeToolRounds(world, {
    threadId: "e2e-skill-basis",
    chapterId: "c3",
    // 同一个技能读两次（第二次带 path 读不到——文件夹里没有那个文件，`found: false`）：「参考了」里只一个「审稿」。
    rounds: [[{ tool: "read_skill", args: { skill: "review-pass" } }, { tool: "read_skill", args: { skill: "review-pass", path: "没有.md" } }]],
  });
  await openConversation(page);

  const sources = sidebar(page).locator("div", { has: page.getByText("参考了", { exact: true }) }).last();
  const chip = sidebar(page).getByRole("button", { name: /^审稿\s*技能$/ });
  await expect(chip).toBeVisible({ timeout: 30_000 });
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveText(/审稿/);
  await expect(chip).toHaveText(/技能/);
  // 不是 AI 传进去的那一格（文件夹名）。
  await expect(sources).not.toContainText("review-pass");
  await shoot(page, "1-skill-in-sources.png");

  await chip.click();
  const step = sidebar(page).locator('[data-step][aria-current="step"]');
  await expect(step).toHaveCount(1);
  await expect(step).toContainText("读了技能「review-pass」");
});

test("改在场区间的提议卡：看得到「登场 一开始就在 → 名册被点」，退场没提就不写；应用之后照样看得到", async ({ page, world }) => {
  await proposeToolRounds(world, {
    threadId: "e2e-existence-face",
    chapterId: "c3",
    rounds: [[{ tool: "propose_card", args: { action: "set_existence", id: "k1", at: "t2", exists_from: "t2", exists_until: "unchanged", rationale: "e2e" } }]],
  });
  await openConversation(page);

  const card = sidebar(page).locator("li[data-fold-block]", { hasText: "沈砚" }).filter({ has: page.locator("[data-card-title]") }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  // 收着的时候那两行。
  await expect(card.locator("[data-card-peek]")).toHaveText("登场：一开始就在 名册被点");
  await card.getByRole("button", { name: "展开", exact: true }).click();
  const from = card.locator('[data-existence-face] [data-existence-end="from"]');
  await expect(from).toHaveText("登场一开始就在→名册被点");
  await expect(card.locator('[data-existence-end="until"]')).toHaveCount(0);
  await shoot(page, "2-existence-card-pending.png");

  // 应用：已采纳的那一张照样画当初那一笔（「前」是提议那一刻的）。
  await card.getByRole("button", { name: "应用", exact: true }).click();
  const settled = sidebar(page).locator("li", { has: page.locator("[data-settled-tag]", { hasText: "已采纳" }) }).first();
  await expect(settled).toBeVisible({ timeout: 15_000 });
  const expand = settled.getByRole("button", { name: "展开", exact: true });
  if ((await expand.count()) > 0) await expand.click();
  await expect(settled.locator('[data-existence-end="from"]')).toHaveText("登场一开始就在→名册被点");
  await shoot(page, "3-existence-card-adopted.png");
});
