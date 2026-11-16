import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { startEchoWorld, type World } from "./lib/world";
import { closeContextCard, contextToggle } from "./lib/contextCard";
import { openSettingsCategory, railItem, settingsPage } from "./lib/nav";

/**
 * 技能分「内置 / 外部」两类（作者 10-11）：
 *
 * > 「添加技能」改为「添加内置技能」，旁边再加上「添加外部技能」。所谓外部技能，就是用户在 data/skills 里自己放的技能。
 * > 同样地，在项目设置-技能中，技能文件夹下面的分割线以下，改成两个section button group并排式的：内置技能 和 外部技能。
 * > 在内置技能中，删掉写作守则的item。……保证「技能总览」是在顶端第一个的。在添加内置技能的选择modal中也一样……
 * > 技能总览改名为「内置技能总览」以消除歧义。
 *
 * 真后端、真空包，模型换成回声模型（`backend/e2e_fixture.py` 的 `echo-server`）：点名的技能正文真到了模型手上，答话里多一句
 * 「（读到技能正文：…）」——外部的那一项也走得通整条链。没有 `page.route`。
 *
 * 内置技能放在本次的临时目录（`world.builtinSkills`），外部技能放在临时运行文件夹的 `data/skills`（`world.runFolder`，`NAVELSTAR_HOME`
 * 指着它）：都不碰仓库的 `backend/builtin_skills` 和真 `data/`。写之前先核这两条路径在本次的临时根目录底下。
 *
 * 截图 `.tmp/fe-skills-builtin-external/`：上下文技能那一块、两个框（外部空着、各自列的、满 3 项）、设置里两颗各一张。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startEchoWorld();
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
const SHOTS = resolve(HERE, "../../.tmp/fe-skills-builtin-external");

const Q = "帮我排一下第一卷，顺便看看打斗。";

function putSkill(root: string, folder: string, name: string, description: string) {
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n${name}的正文。\n`, "utf-8");
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const contextCard = (page: Page): Locator => page.getByRole("dialog", { name: "上下文" });
/** 输入框上面那一排里「共 N 项」那一枚（~~卡抬头那一行~~：作者 11-14 · B 起卡默认收成那一排标签，`lib/contextCard.ts`）。 */
const toggleOf = (page: Page): Locator => contextToggle(page);
const block = (page: Page): Locator => contextCard(page).locator("[data-forced-skills]");
const BUILTIN = { button: "＋ 添加内置技能", title: "添加内置技能", placeholder: "搜索内置技能…" } as const;
const EXTERNAL = { button: "＋ 添加外部技能", title: "添加外部技能", placeholder: "搜索外部技能…" } as const;
type Words = typeof BUILTIN | typeof EXTERNAL;
const dialogOf = (page: Page, words: Words): Locator => page.getByRole("dialog", { name: words.title, exact: true });
const rowIds = (dialog: Locator) => dialog.locator("button[data-row-id]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row-id")));

async function openPicker(page: Page, words: Words): Promise<Locator> {
  await block(page).getByRole("button", { name: words.button, exact: true }).click();
  const dialog = dialogOf(page, words);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function shoot(target: Locator, page: Page, name: string): Promise<void> {
  await page.mouse.move(2, 2);
  // 按 Esc 关框之后焦点回到按下的那一颗，截出来带着一圈焦点框（截的是「长什么样」，不是「焦点在哪」）。
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const kindTab = (scope: Locator, label: "内置技能" | "外部技能") =>
  scope.getByRole("tablist", { name: "技能分类" }).getByRole("tab", { name: label, exact: true });

test("内置 / 外部两颗各开各的框、各带上一项；外部框空着说怎么加；内置技能总览第一；两类合起来满 3 两边都灰；设置里两颗切换", async ({
  page,
  world,
}) => {
  await mkdir(SHOTS, { recursive: true });
  const external = join(world.runFolder, "data", "skills");
  expect(world.builtinSkills.startsWith(world.dir)).toBe(true);
  expect(external.startsWith(world.dir)).toBe(true);
  // 后端按名字码位排：人 < 内 < 卷 < 审——「内置技能总览」不是第一个，框里、设置里它都要挪到最前面。
  for (const [folder, description] of [
    ["人设", "设计、打磨角色或做人物卡时用。"],
    ["内置技能总览", "先看分工：各技能管哪一层、该读哪几个。"],
    ["卷纲规划", "规划一卷的主线、分幕和节奏时用。"],
    ["审稿", "审读一章的节奏、人设和伏笔时用。"],
  ] as const) {
    putSkill(world.builtinSkills, folder, folder, description);
  }

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(page.getByText("这个作品还没有任何卷章")).toBeVisible();
  await sidebar(page).getByRole("button", { name: "＋ 新对话" }).click();
  const box = page.getByRole("textbox", { name: "对这本书说点什么" });
  await expect(box).toBeVisible();
  if ((await toggleOf(page).getAttribute("aria-expanded")) !== "true") await toggleOf(page).click();

  // —— 技能那一块底下那一排：「＋ 添加内置技能」「＋ 添加外部技能」，逐字、先内置后外部 ——
  await expect(block(page).getByRole("button", { name: /^＋ 添加/ })).toHaveText([BUILTIN.button, EXTERNAL.button]);
  await expect(contextCard(page).getByRole("button", { name: "＋ 添加技能", exact: true })).toHaveCount(0);
  await shoot(block(page), page, "1-block-two-buttons.png");

  // —— 外部框：一项都还没有，说怎么加（技能文件夹那条完整路径，逐字） ——
  let dialog = await openPicker(page, EXTERNAL);
  await expect(dialog).toContainText(`还没有外部技能：在技能文件夹 ${external} 里建一个文件夹、放一个 SKILL.md，就会出现在这里。`);
  await expect(dialog.locator("button[data-row-id]")).toHaveCount(0);
  await shoot(dialog, page, "2-external-picker-empty.png");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // 作者往 data/skills 里放两项（码位：对 < 打）。框每次打开现读，不用刷新。
  putSkill(external, "dialogue-rhythm", "对白节奏", "写多人对话的节奏、打断和留白时用。");
  putSkill(external, "fight-scenes", "打斗场面", "写打斗、对决、追逐场面时用。");

  // —— 内置框：只列内置的，「内置技能总览」第一个、其余照后端次序；抬头 / 淡字逐字；带上「卷纲规划」 ——
  dialog = await openPicker(page, BUILTIN);
  await expect(dialog.locator("button[data-row-id]")).toHaveCount(4);
  expect(await rowIds(dialog)).toEqual(["内置技能总览", "人设", "卷纲规划", "审稿"]);
  await expect(dialog.getByRole("textbox", { name: `${BUILTIN.title}搜索` })).toHaveAttribute("placeholder", BUILTIN.placeholder);
  await shoot(dialog, page, "3-builtin-picker.png");
  await dialog.locator('button[data-row-id="卷纲规划"]').click();
  await expect(dialog).toHaveCount(0);

  // —— 外部框：只列外部的；带上「打斗场面」 ——
  dialog = await openPicker(page, EXTERNAL);
  await expect(dialog.locator("button[data-row-id]")).toHaveCount(2);
  expect(await rowIds(dialog)).toEqual(["dialogue-rhythm", "fight-scenes"]);
  await expect(dialog.getByRole("textbox", { name: `${EXTERNAL.title}搜索` })).toHaveAttribute("placeholder", EXTERNAL.placeholder);
  await expect(dialog.locator('button[data-row-id="fight-scenes"]')).toContainText("写打斗、对决、追逐场面时用。");
  await shoot(dialog, page, "4-external-picker.png");
  await dialog.locator('button[data-row-id="fight-scenes"]').click();
  await expect(dialog).toHaveCount(0);

  // —— 再带一项内置的：满 3 项（两类合起来）。小签不分类，按点的先后 ——
  dialog = await openPicker(page, BUILTIN);
  await dialog.locator('button[data-row-id="审稿"]').click();
  await expect(dialog).toHaveCount(0);
  await expect(block(page).locator("[data-forced-skill]")).toHaveText(["卷纲规划×", "打斗场面×", "审稿×"]);

  dialog = await openPicker(page, BUILTIN);
  await expect(dialog.getByRole("button", { name: "选择 内置技能总览 · 一轮最多带 3 项", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "选择 人设 · 一轮最多带 3 项", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "选择 卷纲规划 · 已经带上了", exact: true })).toBeDisabled();
  await shoot(dialog, page, "5-builtin-picker-full.png");
  await page.keyboard.press("Escape");
  dialog = await openPicker(page, EXTERNAL);
  await expect(dialog.getByRole("button", { name: "选择 对白节奏 · 一轮最多带 3 项", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "选择 打斗场面 · 已经带上了", exact: true })).toBeDisabled();
  await shoot(dialog, page, "6-external-picker-full.png");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await block(page).scrollIntoViewIfNeeded();
  await shoot(block(page), page, "7-block-three-picked.png");

  // —— 发一轮：三项 id 随请求走（外部那一项也是），模型读到三项正文；选中的清空 ——
  // 上下文弹窗盖在整页上（第二期 2d）：开着点不到「发送」，先关上。
  await closeContextCard(page);
  const sent = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/agent/chat"));
  await box.fill(Q);
  await page.getByRole("button", { name: "发送" }).click();
  expect((await sent).postDataJSON().forwardedProps.forcedSkillIds).toEqual(["卷纲规划", "fight-scenes", "审稿"]);
  await expect(sidebar(page).getByText(`收到：${Q}（这一轮钉在整本书上）（读到技能正文：卷纲规划、打斗场面、审稿）`)).toBeVisible();

  // —— 项目设置「技能」：缺省「内置技能」，「内置技能总览」第一个，没有写作守则；点「外部技能」只列外部的 ——
  // ~~作品菜单 →「项目设置」框 → 左边那一类~~：设置是图标栏里的一页（作者 11-15），换到设置页、点列表栏里那一类。
  const settings = await openSettingsCategory(page, "技能");
  const list = settings.getByRole("list", { name: "技能清单" });
  await expect(kindTab(settings, "内置技能")).toHaveAttribute("aria-selected", "true");
  await expect(kindTab(settings, "外部技能")).toHaveAttribute("aria-selected", "false");
  // 设置里按拼音排：卷 < 人 < 审；总览挪到最前面。
  await expect(list.getByRole("listitem")).toHaveText([/^内置技能总览/, /^卷纲规划/, /^人设/, /^审稿/]);
  await expect(settings.locator('[data-skill="managed:writing-rules"]')).toHaveCount(0);
  // 两颗并排、一样宽（同世界观左栏「分类 / 卡片」那一组）。
  const widths = await settings
    .getByRole("tablist", { name: "技能分类" })
    .getByRole("tab")
    .evaluateAll((tabs) => tabs.map((tab) => Math.round(tab.getBoundingClientRect().width)));
  expect(widths).toHaveLength(2);
  expect(Math.abs(widths[0] - widths[1])).toBeLessThanOrEqual(1);
  await shoot(settingsPage(page), page, "8-settings-builtin.png");

  await kindTab(settings, "外部技能").click();
  await expect(kindTab(settings, "外部技能")).toHaveAttribute("aria-selected", "true");
  // 拼音：打 < 对。
  await expect(list.getByRole("listitem")).toHaveText([/^打斗场面/, /^对白节奏/]);
  await expect(list.getByRole("listitem").first()).toContainText("skills/fight-scenes");
  await shoot(settingsPage(page), page, "9-settings-external.png");
});
