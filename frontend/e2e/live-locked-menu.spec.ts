import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { makeTitledPackage, proposeTextRounds, seedHistory, startSampleWorld, type World } from "./lib/world";
import { previewJumps } from "./lib/cardJump";
import { historyPage, leaveHistory, openBookHistory, railItem } from "./lib/nav";

/*
  live mode 画着 diff 时，作品菜单那四项（作者 10-14：「为什么现在点数据迁移毫无反应」）。~~闸放在开框之前，框都不该出来~~（L8，09-18）：
  框不开、一个字不说，连导出、翻历史这些只读的也一起挡了。CONTROL 定：**框照开，只读的照常用，只有换掉 / 追加作品的那一步按不下去，
  旁边写明为什么、怎么解**。

  真浏览器、真后端，不拦网络。每一条都先让 live 停在第 3 章一条画着 diff 的正文改写上（`proposeTextRounds` 造一轮、点侧栏那张卡进
  live，计数 1/1、正文预览里画着增删），然后：

  - 点了框出来；
  - 只读那一步做得成（数据迁移 / 作品包导出拿到下载、历史版本列表和对照看得到、TXT 预览切得出来）；
  - 换作品那一步灰着，旁边那句原因看得见；
  - 关框、在胶囊上退出 live mode，再开同一个框：同一颗按得下去。

  按下那一刻判（框开着时 live 变了跟着变）在 `src/variants/live-structure.test.tsx` 的 L8 那一段：开着框把提议点亮 / 熄掉，那颗跟着灰 / 亮。
  截图放 `.tmp/fe-live-locked-menu/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-live-locked-menu");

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

/** 第 3 章里那两处改写（同 `live-capsule-first-entry.spec.ts` 的 A、B）。 */
const A = { exact: "被潮气浸透一角", text: "被雨气浸透了半边" };
const B = { exact: "浆色也对不上", text: "浆色怎么也仿不出来" };
const HEAD = "第3章 青绫纸";

/** 按钮旁边那一句，逐字（`liveLockedStep`）。 */
const reason = (what: string) => `正在预览提议，先不能${what}。退出 live mode，或者把待处理的提议处理完。`;

const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });

/** 打开页面之前：库里造好提议（缺省一轮一条 A）。 */
async function propose(world: World, rounds: { exact: string; text: string }[][] = [[A]]) {
  await proposeTextRounds(world, { threadId: "e2e-live-locked-menu", chapterId: "c3", rounds });
}

/** 在创作页点开第 3 章、点侧栏第一张卡卡头的 ↗（~~点那张卡~~，作者 10-28）：live 停在它上面（共 `total` 条），正文预览里画着增删。 */
async function stopOnProposal(page: Page, total = 1) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const card = previewJumps(sidebar, HEAD);
  await expect(card).toHaveCount(total, { timeout: 30_000 });
  await card.first().click();
  await expect(capsule(page).locator("[data-live-count]")).toHaveText(`1/${total}`);
  // 逐字对照会把那一处拆成好几段（「被」「气浸透」两边都有），增、删各至少一段画着就是。
  const preview = page.getByLabel("正文预览");
  await expect(preview.locator('[data-diff="added"]').first()).toBeVisible();
  await expect(preview.locator('[data-diff="removed"]').first()).toBeVisible();
}

/** 在胶囊上退出 live mode：胶囊收了、正文回到可编辑的那一块。 */
async function exitLive(page: Page) {
  await page.getByRole("button", { name: "退出 live mode" }).click();
  await expect(capsule(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

async function openFromMenu(page: Page, item: string, title: string): Promise<Locator> {
  await railItem(page, "更多").click();
  await page.getByRole("button", { name: item, exact: true }).click();
  const box = page.getByRole("dialog", { name: title, exact: true });
  await expect(box).toBeVisible();
  return box;
}

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("数据迁移：框照开、导出拿到下载、选文件看得到摘要；「导入」灰着说为什么；退出 live mode 再开，同一颗按得下去", async ({ page, world }) => {
  test.setTimeout(180_000);
  // 样书那一部不在运行文件夹的 data 里（`world.ts`）；放一本进去，导出来的文件里才有书、摘要才列得出来。
  await makeTitledPackage(world, join(world.runFolder, "data", "第二本.navelstar"), "第二本");
  await propose(world);
  await page.goto("/");
  await stopOnProposal(page);

  let box = await openFromMenu(page, "数据迁移…", "数据迁移");
  const downloading = page.waitForEvent("download");
  await box.getByRole("button", { name: "导出全部数据" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^NavelStar-数据迁移-\d{8}-\d{4}\.zip$/);
  const exported = join(world.dir, "迁移.zip");
  await download.saveAs(exported);
  await expect(box.getByRole("status")).toHaveText(`已经交给浏览器下载：${download.suggestedFilename()}。`);

  // 选文件、看摘要那一步什么都不动，照常；「导入」那一颗灰着，旁边那句看得见。
  await box.getByLabel("要导入的数据迁移文件").setInputFiles(exported);
  const summary = box.locator("[data-migration-summary]");
  await expect(summary.getByRole("list", { name: "要导入的书" }).getByRole("listitem")).toHaveText(["《第二本》会换掉这里同名的"]);
  await expect(summary.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
  await expect(summary.getByText(reason("导入"), { exact: true })).toBeVisible();
  await shoot(page, "1-migration-locked.png");

  // 关框（看着摘要关掉 = 取消暂存）、退出 live，再开：同一颗按得下去，真导进去。
  await box.getByRole("button", { name: "关闭数据迁移" }).click();
  await expect(box).toBeHidden();
  await exitLive(page);
  box = await openFromMenu(page, "数据迁移…", "数据迁移");
  await box.getByLabel("要导入的数据迁移文件").setInputFiles(exported);
  const commit = box.locator("[data-migration-summary]").getByRole("button", { name: "导入", exact: true });
  await expect(commit).toBeEnabled();
  await expect(box.getByText(reason("导入"), { exact: true })).toHaveCount(0);
  await commit.click();
  // 导完后端关掉这一部，回选书页，框接着开着说那一句。
  await expect(page.getByRole("dialog", { name: "数据迁移" }).locator("[data-migration-outcome]")).toHaveText(/^导入好了：1 本书。/, {
    timeout: 60_000,
  });
});

test("作品包：框照开、导出拿到下载；导入并覆盖、切换、新建灰着各说为什么；退出 live mode 再开，同几颗按得下去", async ({ page, world }) => {
  test.setTimeout(120_000);
  await makeTitledPackage(world, join(world.runFolder, "data", "第二本.navelstar"), "第二本");
  await propose(world);
  await page.goto("/");
  await stopOnProposal(page);

  let box = await openFromMenu(page, "导出 / 导入作品包…", "导出 / 导入作品包");
  const downloading = page.waitForEvent("download");
  await box.getByRole("button", { name: "导出作品包" }).click();
  // 单 34 起先勾带哪几样（这里照缺省），再按框里那颗「导出」。
  await box.getByRole("dialog", { name: "导出作品包" }).getByRole("button", { name: "导出", exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/\.zip$/);
  const exported = join(world.dir, "作品包.zip");
  await download.saveAs(exported);

  // 切换：选了另一部也灰着（锁着的那一句排在「先点一部」前面）。
  const roster = box.getByRole("radiogroup", { name: "这台机器上的作品" });
  await roster.getByRole("radio", { name: /第二本/ }).check();
  await expect(box.getByRole("button", { name: "切换", exact: true })).toBeDisabled();
  await expect(box.getByText(reason("切换"), { exact: true })).toBeVisible();
  // 新建：起了名也按不下去（建完直接切过去）。
  await box.getByRole("textbox", { name: "新作品的名字" }).fill("第三本");
  await expect(box.getByRole("button", { name: "新建并打开" })).toBeDisabled();
  await expect(box.getByText(reason("新建"), { exact: true })).toBeVisible();
  // 导入并覆盖：选了文件也灰着。
  await box.getByLabel("要导入的作品包文件").setInputFiles(exported);
  await expect(box.getByRole("button", { name: "导入并覆盖" })).toBeDisabled();
  await expect(box.getByText(reason("导入"), { exact: true })).toBeVisible();
  await shoot(page, "2-package-locked.png");

  await box.getByRole("button", { name: "关闭导出 / 导入作品包" }).click();
  await expect(box).toBeHidden();
  await exitLive(page);
  box = await openFromMenu(page, "导出 / 导入作品包…", "导出 / 导入作品包");
  await expect(box.getByText(/正在预览提议/)).toHaveCount(0);

  await box.getByRole("radiogroup", { name: "这台机器上的作品" }).getByRole("radio", { name: /第二本/ }).check();
  await box.getByRole("button", { name: "切换", exact: true }).click();
  const switching = page.getByRole("dialog", { name: "切换确认" });
  await expect(switching).toBeVisible();
  await switching.getByRole("button", { name: "取消" }).click();

  await box.getByRole("textbox", { name: "新作品的名字" }).fill("第三本");
  await expect(box.getByRole("button", { name: "新建并打开" })).toBeEnabled();

  await box.getByLabel("要导入的作品包文件").setInputFiles(exported);
  await box.getByRole("button", { name: "导入并覆盖" }).click();
  const confirm = page.getByRole("dialog", { name: "导入确认" });
  await expect(confirm.getByRole("button", { name: "导入", exact: true })).toBeEnabled();
  await confirm.getByRole("button", { name: "取消" }).click();
});

/*
  ~~「历史版本：框照开……」~~——作者 11-15：历史是图标栏里的一页（不再从「更多」开框）；「只恢复当前章」并进单项 · 章卡片上的「只恢复当前项」。判据照旧：
  页照进、列表和对照看得到；换掉作品里的字的那两步（全书「还原到此版本」、单项 · 章「只恢复当前项」）灰着、旁边说为什么；退出 live mode 再进，同两颗按得下去。
*/
test("历史页：照进得去、列表和对照看得到；全书「还原到此版本」、单项 · 章「只恢复当前项」灰着说为什么；退出 live mode 再进，同两颗按得下去", async ({ page, world }) => {
  test.setTimeout(120_000);
  await seedHistory(world, [{ source: "manual", label: "开工那一版", minutesAgo: 30 }]);
  await propose(world);
  await page.goto("/");

  // 第 1 章末尾多打几个字：「开工那一版」和现在比，那一章有不一样，「和当前比」里点开它才看得到那几个字，单项 · 第1章里才有那个版本的卡片。
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("入司", { exact: true }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("入司");
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await manuscript.click();
  await page.keyboard.press("End");
  await manuscript.pressSequentially("他推开门。");
  await expect(page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/)).toHaveText("已保存", { timeout: 15_000 });
  await stopOnProposal(page);

  /** 全书：选「开工那一版」、和当前比、点开第1章看到那几个字；回那一行（去单项用）。 */
  const look = async (history: Locator) => {
    await history.getByRole("option").filter({ has: page.locator("[data-row-title]", { hasText: /^开工那一版$/ }) }).click();
    await history.getByRole("button", { name: "和当前比" }).click();
    const restoring = history.getByRole("region", { name: "还原到此版本后的变化" });
    await restoring.getByRole("button", { name: /第1章 入司/ }).click();
    await expect(history.locator("[data-entry-diff]")).toContainText("他推开门。");
    return restoring.locator("li").filter({ hasText: "第1章 入司" });
  };
  /** 从那一行后面那颗「此项历史 ›」进单项 · 第1章，回「开工那一版」那一张卡片上的「只恢复当前项」。 */
  const itemTakeBack = async (row: Locator) => {
    await row.getByRole("button", { name: "此项历史 ›" }).click();
    const card = historyPage(page)
      .locator("[data-item-timeline='chapter:c1'] [data-item-card]")
      .filter({ has: page.locator("button[aria-expanded]").getByText("开工那一版", { exact: true }) });
    return card.locator("[data-take-back-chapter]");
  };

  let history = await openBookHistory(page);
  let row = await look(history);
  await expect(history.getByRole("button", { name: "还原到此版本" })).toBeDisabled();
  await expect(history.getByText(reason("还原"), { exact: true })).toBeVisible();
  await shoot(page, "3-history-locked.png");
  let takeBack = await itemTakeBack(row);
  await expect(takeBack).toBeDisabled();
  await expect(historyPage(page).getByText(reason("恢复"), { exact: true })).toBeVisible();
  await shoot(page, "3b-history-item-locked.png");

  await leaveHistory(page);
  await exitLive(page);
  history = await openBookHistory(page);
  row = await look(history);
  await expect(history.getByText(/正在预览提议/)).toHaveCount(0);
  await history.getByRole("button", { name: "还原到此版本" }).click();
  const restore = page.getByRole("dialog", { name: "还原确认" });
  await expect(restore.getByRole("button", { name: "还原", exact: true })).toBeEnabled({ timeout: 15_000 });
  await restore.getByRole("button", { name: "取消" }).click();
  takeBack = await itemTakeBack(row);
  await expect(takeBack).toBeEnabled();
  await takeBack.click();
  const confirm = page.getByRole("dialog", { name: "恢复当前章确认" });
  await expect(confirm.getByRole("button", { name: "只恢复当前章" })).toBeEnabled();
  await confirm.getByRole("button", { name: "取消" }).click();
});

test("导入 TXT：框照开、选文件切得出预览；最后那一颗灰着说为什么；退出 live mode 再开，同一颗按得下去、真接上去", async ({ page, world }) => {
  test.setTimeout(120_000);
  const txt = join(world.dir, "新来的.txt");
  await writeFile(txt, "第一章 新来的\n\n他从北门进城。\n", "utf-8");
  await propose(world);
  await page.goto("/");
  await stopOnProposal(page);

  let box = await openFromMenu(page, "导入 TXT / Word", "导入 TXT / Word");
  await box.getByLabel("要导入的 TXT 或 Word 文件").setInputFiles(txt);
  await expect(box.getByRole("list", { name: "认出来的卷和章" })).toContainText("新来的");
  const commit = box.getByRole("button", { name: /^把这 1 章/ });
  await expect(commit).toBeDisabled();
  await expect(box.getByText(reason("导入"), { exact: true })).toBeVisible();
  await shoot(page, "4-txt-locked.png");

  await box.getByRole("button", { name: "关闭导入 TXT / Word" }).click();
  await expect(box).toBeHidden();
  await exitLive(page);
  box = await openFromMenu(page, "导入 TXT / Word", "导入 TXT / Word");
  await box.getByLabel("要导入的 TXT 或 Word 文件").setInputFiles(txt);
  const again = box.getByRole("button", { name: /^把这 1 章/ });
  await expect(again).toBeEnabled();
  await expect(box.getByText(/正在预览提议/)).toHaveCount(0);
  await again.click();
  // 导完框收了，章树里多出那一章。
  await expect(box).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole("complementary").first().getByText("新来的", { exact: true })).toBeVisible({ timeout: 15_000 });
});

/**
 * 那句话后半截「或者把待处理的提议都处理完」（单子原话是「或者先把这一条处理掉」，fe 量过改的，见 `liveLockedStep`）：两条提议，处理掉
 * 眼前这一条，live 跳到下一条、照样锁着；两条都处理完，同一颗按得下去。拿作品包框的「切换」问（选了另一部就够得着，不用摘要 / 预览）。
 */
test("两条提议：处理掉眼前这一条还锁着（跳到下一条）；两条都处理完，「切换」按得下去", async ({ page, world }) => {
  test.setTimeout(120_000);
  await makeTitledPackage(world, join(world.runFolder, "data", "第二本.navelstar"), "第二本");
  await propose(world, [[A], [B]]);
  await page.goto("/");
  await stopOnProposal(page, 2);
  const deck = capsule(page).getByRole("group", { name: "批阅" });
  const count = capsule(page).locator("[data-live-count]");
  const switchState = async () => {
    const box = await openFromMenu(page, "导出 / 导入作品包…", "导出 / 导入作品包");
    await box.getByRole("radiogroup", { name: "这台机器上的作品" }).getByRole("radio", { name: /第二本/ }).check();
    return box;
  };

  await expect(deck.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await deck.getByRole("button", { name: "应用", exact: true }).click();
  await expect(count).toHaveText("1/1", { timeout: 15_000 });
  await expect(page.getByLabel("正文预览").locator("[data-diff]").first()).toBeVisible();
  let box = await switchState();
  await expect(box.getByRole("button", { name: "切换", exact: true })).toBeDisabled();
  await expect(box.getByText(reason("切换"), { exact: true })).toBeVisible();
  await box.getByRole("button", { name: "关闭导出 / 导入作品包" }).click();

  await expect(deck.getByRole("button", { name: "放弃", exact: true })).toBeEnabled({ timeout: 15_000 });
  await deck.getByRole("button", { name: "放弃", exact: true }).click();
  await expect(page.getByLabel("正文预览")).toHaveCount(0, { timeout: 15_000 });
  box = await switchState();
  await expect(box.getByText(/正在预览提议/)).toHaveCount(0);
  await box.getByRole("button", { name: "切换", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "切换确认" })).toBeVisible();
});
