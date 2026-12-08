import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "./fixtures";
import { readSettingsFile } from "./lib/settingsFile";
import { makeLegacyDataZip, makeSamplePackage, makeTitledPackage, startWorld, zipEntryNames } from "./lib/world";

/**
 * 数据迁移（作者 10-11）：一次导出 / 导入全部数据，换新版本用。真后端、真浏览器，每个程序在自己的临时运行文件夹里（`world.ts`
 * 的安全线：设置落在本次的临时目录），请求只听不拦（README 第 1 条）。
 *
 * - 导出：运行文件夹的 data 里两本书 → 选书页「数据迁移」→「导出全部数据」→ 浏览器下载到一个 zip，名字是 `NavelStar-数据迁移-<时间>.zip`，
 *   里面有说明和那两本书；
 * - 导入到另一个**全新运行文件夹**起的程序：选书页「数据迁移」→ 选那个 zip → 摘要列出那两本 →「导入」→ 框里说导入了几本、备份在哪
 *   （那个文件真在）→ 书架上是那两本 → 点开《巡夜录》正文在；
 * - 旧版本的 data 文件夹压成的 zip，书名是 GBK 字节、不打 UTF-8 标记（Windows 自带的压缩）：导进来书名对（书架印的就是文件夹名）、
 *   旧设置里的作品文件夹没搬。
 *
 * 截图放 `.tmp/be-data-migration/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/be-data-migration");

test.use({ viewport: { width: 1280, height: 860 } });

test("导出全部数据下载到一个 zip；导进另一个全新运行文件夹起的程序：选书页出现那两本，点开有内容", async ({ page, world }) => {
  test.setTimeout(180_000);
  await mkdir(SHOTS, { recursive: true });
  const dataA = join(world.runFolder, "data");
  await makeSamplePackage(world, join(dataA, "巡夜录.navelstar"));
  await makeTitledPackage(world, join(dataA, "第二本.navelstar"), "第二本");

  await page.goto("/");
  await page.getByRole("button", { name: "回到书架" }).click();
  await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();
  const entry = page.getByRole("button", { name: "数据迁移", exact: true });
  await expect(entry).toBeVisible();
  await entry.click();
  const box = page.getByRole("dialog", { name: "数据迁移" });
  await expect(box.getByRole("region", { name: "导出全部数据" })).toBeVisible();
  await expect(box.getByRole("region", { name: "导入全部数据" })).toBeVisible();
  await page.mouse.move(1270, 850);
  await page.screenshot({ path: resolve(SHOTS, "1-box.png"), animations: "disabled" });

  // —— 导出：浏览器下载到一个 zip。——
  const downloading = page.waitForEvent("download");
  await box.getByRole("button", { name: "导出全部数据" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^NavelStar-数据迁移-\d{8}-\d{4}\.zip$/);
  const exported = join(world.dir, "导出.zip");
  await download.saveAs(exported);
  const names = await zipEntryNames(world, exported);
  expect(names).toContain("navelstar-migration.json");
  expect(names).toContain("books/巡夜录.navelstar/work.sqlite3");
  expect(names).toContain("books/第二本.navelstar/work.sqlite3");
  await expect(box.getByRole("status")).toHaveText(`已经交给浏览器下载：${download.suggestedFilename()}。`);

  // —— 导入到另一个全新运行文件夹起的程序。——
  const fresh = await startWorld();
  try {
    await page.goto(fresh.baseURL);
    await page.getByRole("button", { name: "回到书架" }).click();
    const shelf = page.getByRole("list", { name: "这台机器上的作品" });
    // 全新的：书架上只有「打开示例书」「新建作品」那两格（~~只有新建那一格~~，EXP-BATCH46 第 2 条加了示例书那一格）。
    await expect(shelf.getByRole("listitem")).toHaveCount(2);
    await page.mouse.move(1270, 850);
    await page.screenshot({ path: resolve(SHOTS, "4-home-button.png"), clip: { x: 0, y: 0, width: 1280, height: 160 } });

    await page.getByRole("button", { name: "数据迁移", exact: true }).click();
    const target = page.getByRole("dialog", { name: "数据迁移" });
    await target.getByLabel("要导入的数据迁移文件").setInputFiles(exported);
    const summary = target.locator("[data-migration-summary]");
    await expect(summary.getByRole("list", { name: "要导入的书" }).getByRole("listitem")).toHaveText(["《巡夜录》", "《第二本》"]);
    await expect(summary).toContainText("这是「数据迁移」导出的文件，来自版本 dev。");
    // 摘要那一步什么都没动：书架照旧只有示例书、新建那两格，备份文件夹也还没有。
    await expect(shelf.getByRole("listitem")).toHaveCount(2);
    expect(existsSync(join(fresh.runFolder, "data", "迁移备份"))).toBe(false);
    await page.mouse.move(1270, 850);
    await page.screenshot({ path: resolve(SHOTS, "2-summary.png"), animations: "disabled" });

    await target.getByRole("button", { name: "导入", exact: true }).click();
    const outcome = target.locator("[data-migration-outcome]");
    await expect(outcome).toHaveText(/^导入好了：2 本书。导入之前的数据另存在 .+\.zip。$/, { timeout: 60_000 });
    const backup = /另存在 (.+\.zip)。$/.exec((await outcome.textContent()) ?? "")?.[1] ?? "";
    expect(backup).toContain(join("data", "迁移备份", "导入前-"));
    expect(existsSync(backup)).toBe(true);
    await expect(shelf.getByRole("button", { name: /^巡夜录/ })).toBeVisible();
    await expect(shelf.getByRole("button", { name: /^第二本/ })).toBeVisible();
    await page.mouse.move(1270, 850);
    await page.screenshot({ path: resolve(SHOTS, "3-imported.png"), animations: "disabled" });

    await target.getByRole("button", { name: "关闭数据迁移" }).click();
    // 两本书 + 示例书、新建两格（~~3~~）。
    await expect(shelf.getByRole("listitem")).toHaveCount(4);
    await page.mouse.move(1270, 850);
    await page.screenshot({ path: resolve(SHOTS, "5-shelf-after-import.png"), animations: "disabled" });

    // 点开有内容：《巡夜录》第一章的正文在。
    await shelf.getByRole("button", { name: /^巡夜录/ }).click();
    await expect(page.getByRole("textbox", { name: "章节正文" })).toContainText("沈砚入司的那个晚上没有月亮。");
  } finally {
    await fresh.dispose();
  }
});

test("旧版本的 data 文件夹压成的 zip，书名是 GBK 字节：导进来书名对，旧设置的作品文件夹没搬", async ({ page, world }) => {
  test.setTimeout(120_000);
  const legacy = join(world.dir, "旧版data.zip");
  await makeLegacyDataZip(world, legacy, "青绫旧事.navelstar", "D:\\旧电脑\\我的书");

  await page.goto("/");
  await page.getByRole("button", { name: "回到书架" }).click();
  await page.getByRole("button", { name: "数据迁移", exact: true }).click();
  const box = page.getByRole("dialog", { name: "数据迁移" });
  await box.getByLabel("要导入的数据迁移文件").setInputFiles(legacy);
  const summary = box.locator("[data-migration-summary]");
  await expect(summary).toContainText("这是旧版本的 data 文件夹压成的 zip。");
  await expect(summary.getByRole("list", { name: "要导入的书" }).getByRole("listitem")).toHaveText(["《青绫旧事》"]);
  await expect(summary).toContainText("旧设置里的作品文件夹是 D:\\旧电脑\\我的书，那里的书不在这份文件里，这次导不进来。");
  await page.mouse.move(1270, 850);
  await page.screenshot({ path: resolve(SHOTS, "6-legacy-summary.png"), animations: "disabled" });

  await box.getByRole("button", { name: "导入", exact: true }).click();
  await expect(box.locator("[data-migration-outcome]")).toContainText("导入好了：1 本书。", { timeout: 60_000 });
  await box.getByRole("button", { name: "关闭数据迁移" }).click();
  // 书里作品名是空的，书架上印的就是文件夹名：GBK 那一步解错了，这里是一串乱码。
  const shelf = page.getByRole("list", { name: "这台机器上的作品" });
  await expect(shelf.getByRole("button", { name: /^青绫旧事/ })).toBeVisible();
  expect(existsSync(join(world.runFolder, "data", "青绫旧事.navelstar", "work.sqlite3"))).toBe(true);
  expect(readSettingsFile(world)).not.toHaveProperty("worksRoot");
  expect(existsSync(join(world.runFolder, "data", "__MACOSX"))).toBe(false);
});
