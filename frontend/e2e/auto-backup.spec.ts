import { existsSync } from "node:fs";
import { mkdir, readdir, rename } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { readSettingsFile } from "./lib/settingsFile";
import { makeSamplePackage, makeTitledPackage, type World } from "./lib/world";

/**
 * 自动备份到另一个文件夹（EXP-BATCH46 第 1 条，作者 12-08 批；后端 `backend/auto_backup.py`，单子 order-be-auto-backup）。
 *
 * 真后端，全程作者的动作：运行文件夹的 data 里两本书 → 打开、回到书架（没设备份文件夹，书下面没有备份那一行）→ 书架右上「设置」→
 * 「作品文件夹」那一页填备份文件夹、保存 → 「立即备份」→ 按钮旁边说「已备份 2 本。」、盘上每本书一个子文件夹里一份 zip → 关掉设置，
 * 书架上两本都写「上次备份：今天 …」→ 再建一本 → 它写「还没备份过」→ 备份文件夹被挪走（像拔了盘）→ 三本都写「备份文件夹找不到」、
 * 设置里「立即备份」灰着说为什么。
 *
 * 截图（1440×900，起服务时带 `VITE_AGENTATION=off`）放 `.tmp/auto-backup/`，交活时拷进 worker-out。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/auto-backup");

test.use({ viewport: { width: 1440, height: 900 } });

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

function localDay(): string {
  const now = new Date();
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
}

async function openWorksSettings(page: Page) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog.getByLabel("作品文件夹的路径")).toBeVisible();
  return dialog;
}

async function closeSettings(page: Page) {
  await page.getByRole("button", { name: "关闭设置" }).click();
  await expect(page.getByRole("dialog", { name: "设置" })).toHaveCount(0);
}

async function twoBooks(world: World) {
  const data = join(world.runFolder, "data");
  await makeSamplePackage(world, join(data, "巡夜录.navelstar"));
  await makeTitledPackage(world, join(data, "夜航船.navelstar"), "夜航船");
}

test("填好备份文件夹点「立即备份」：书架上每一本都备一份，书下面写上次备份的时间；新书写还没备份过；文件夹挪走后写找不到", async ({ page, world }) => {
  await twoBooks(world);
  const backup = join(world.dir, "网盘", "NavelStar 备份");
  await mkdir(backup, { recursive: true });

  await page.goto("/");
  await page.getByRole("button", { name: "回到书架" }).click();
  await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();
  const shelf = page.getByRole("list", { name: "这台机器上的作品" });
  await expect(shelf.getByRole("button", { name: /^巡夜录/ })).toBeVisible();
  // 没设备份文件夹：书下面不画备份那一行。
  await expect(shelf.locator("[data-book-backup]")).toHaveCount(0);

  // —— 设置里填备份文件夹、保存、立即备份 ——
  const dialog = await openWorksSettings(page);
  const cell = dialog.locator("[data-backup-root]");
  await expect(cell.getByRole("heading", { name: "备份文件夹" })).toBeVisible();
  const now = cell.getByRole("button", { name: "立即备份" });
  await expect(now).toBeDisabled();
  await expect(cell.getByText("先填写备份文件夹并保存，才能备份。", { exact: true })).toBeVisible();
  await cell.getByLabel("备份文件夹的路径").fill(backup);
  await cell.getByRole("button", { name: "保存", exact: true }).click();
  await expect(cell.getByText("已保存。", { exact: true })).toBeVisible();
  expect(readSettingsFile(world)?.backupRoot).toBe(backup);
  await expect(now).toBeEnabled();
  await now.click();
  await expect(cell.getByText("已备份 2 本。", { exact: true })).toBeVisible();
  const day = localDay();
  expect((await readdir(backup)).sort()).toEqual(["夜航船", "巡夜录"]);
  expect(await readdir(join(backup, "巡夜录"))).toEqual([`巡夜录-${day}.zip`]);
  expect(await readdir(join(backup, "夜航船"))).toEqual([`夜航船-${day}.zip`]);
  await cell.scrollIntoViewIfNeeded();
  await shoot(page, "1-设置-备份文件夹-刚点过立即备份.png");

  // —— 书架上那一行 ——
  await closeSettings(page);
  for (const title of ["巡夜录", "夜航船"]) {
    await expect(shelf.getByRole("button", { name: new RegExp(`^${title}`) }).locator("[data-book-backup]")).toHaveText(
      /^上次备份：今天 \d{2}:\d{2}$/,
    );
  }
  // 再建一本（同作者在书架上新建；建完不打开，直接回包），它还没备份过。
  const created = await page.request.post(`${world.baseURL}/api/packages`, { data: { name: "新书" } });
  expect(created.ok()).toBe(true);
  await openWorksSettings(page);
  await closeSettings(page);
  const fresh = shelf.getByRole("button", { name: /^新书/ });
  await expect(fresh.locator("[data-book-backup]")).toHaveText("还没备份过");
  await expect(fresh).toHaveAccessibleName(/还没备份过$/);
  await shoot(page, "2-书架-上次备份与还没备份过.png");

  // —— 备份文件夹被挪走（像拔了盘）：只说找不到，不弹框、不拦打开；设置里「立即备份」灰着 ——
  await rename(backup, `${backup}（挪走了）`);
  await openWorksSettings(page);
  const gone = page.getByRole("dialog", { name: "设置" }).locator("[data-backup-root]");
  await expect(gone.getByText("找不到这个文件夹。", { exact: false })).toBeVisible();
  await expect(gone.getByRole("button", { name: "立即备份" })).toBeDisabled();
  await expect(gone.getByText("备份文件夹找不到，无法备份。", { exact: true })).toBeVisible();
  await closeSettings(page);
  await expect(shelf.locator("[data-book-backup]")).toHaveText(["备份文件夹找不到", "备份文件夹找不到", "备份文件夹找不到"]);
  expect(existsSync(backup)).toBe(false);
  await shoot(page, "3-书架-备份文件夹找不到.png");

  // 找不到也照样能打开书、写字。
  await shelf.getByRole("button", { name: /^巡夜录/ }).click();
  await expect(page.getByRole("heading", { name: "选择作品" })).toHaveCount(0);
});
