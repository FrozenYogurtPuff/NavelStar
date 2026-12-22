import { chmod, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { makeSamplePackage, makeTitledPackage, type World } from "./lib/world";

/**
 * 书架上的备份那一行（BACKUP2 第 4、5 条，作者 12-22「全部修改。」；后端 `backend/auto_backup.py`）。真后端，全程作者的动作：
 *
 * 1. 两本书 → 设置里填备份文件夹、「立即备份」→ 一本的备份子文件夹变成不让写（像网盘、权限出了问题）→ 再点一次「立即备份」→ 关掉设置，
 *    那本书下面写「上次备份：今天 …· 之后备份失败：没有写入备份文件夹的权限」，超宽截断、悬停看全（`title`），不弹框、照样打得开。
 * 2. 另一本被误删、作者建了一本同名的 → 书架上新书写「还没备份过」（~~拿旧书那份的时间~~）→「立即备份」→ 新书另起一个子文件夹，
 *    旧书那一份原样留着。
 *
 * 截图（1440×900，起服务时带 `VITE_AGENTATION=off`）放 `.tmp/backup2/`，交活时拷进 worker-out。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/backup2");

test.use({ viewport: { width: 1440, height: 900 } });

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

function localDay(dash = false): string {
  const now = new Date();
  const parts = [String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")];
  return parts.join(dash ? "-" : "");
}

async function openWorksSettings(page: Page) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog.getByLabel("作品文件夹的路径")).toBeVisible();
  return dialog.locator("[data-backup-root]");
}

async function closeSettings(page: Page) {
  await page.getByRole("button", { name: "关闭设置" }).click();
  await expect(page.getByRole("dialog", { name: "设置" })).toHaveCount(0);
}

async function twoBooks(world: World) {
  const data = join(world.runFolder, "data");
  await makeSamplePackage(world, join(data, "巡夜录.navelstar"));
  await makeTitledPackage(world, join(data, "夜航船.navelstar"), "夜航船");
  return data;
}

test("备份失败书架上照实说；误删后建的同名新书写「还没备份过」、另起子文件夹，旧书那份不动", async ({ page, world }) => {
  const data = await twoBooks(world);
  const backup = join(world.dir, "网盘", "NavelStar 备份");
  await mkdir(backup, { recursive: true });
  await page.goto("/");
  await page.getByRole("button", { name: "回到书架" }).click();
  const shelf = page.getByRole("list", { name: "这台机器上的作品" });
  await expect(shelf.getByRole("button", { name: /^巡夜录/ })).toBeVisible();

  let cell = await openWorksSettings(page);
  await cell.getByLabel("备份文件夹的路径").fill(backup);
  await cell.getByRole("button", { name: "保存", exact: true }).click();
  await expect(cell.getByText("已保存。", { exact: true })).toBeVisible();
  await cell.getByRole("button", { name: "立即备份" }).click();
  await expect(cell.getByText("已备份 2 本。", { exact: true })).toBeVisible();

  // —— 1. 巡夜录那个子文件夹不让写了：再备一次没备成 ——
  const locked = join(backup, "巡夜录");
  await chmod(locked, 0o555);
  try {
    await cell.getByRole("button", { name: "立即备份" }).click();
    await expect(cell.getByText("已备份 1 本，1 本未备份：《巡夜录》没有写入备份文件夹的权限。", { exact: true })).toBeVisible();
    await closeSettings(page);
    const book = shelf.getByRole("button", { name: /^巡夜录/ });
    await expect(book.locator("[data-book-backup]")).toHaveText(/^上次备份：今天 \d{2}:\d{2}$/);
    const failed = book.locator("[data-book-backup-failure]");
    await expect(failed).toHaveText("之后备份失败：没有写入备份文件夹的权限");
    await expect(failed).toHaveAttribute("title", "之后备份失败：没有写入备份文件夹的权限");
    // 另起一行：封面那么宽，「之后备份失败」这几个字不悬停也看得见（截掉的只是原因的后半截）。
    const shown = await failed.evaluate((node) => {
      const range = document.createRange();
      range.setStart(node.firstChild as Node, 0);
      range.setEnd(node.firstChild as Node, "之后备份失败".length);
      return range.getBoundingClientRect().right <= node.getBoundingClientRect().right;
    });
    expect(shown).toBe(true);
    await expect(shelf.getByRole("button", { name: /^夜航船/ }).locator("[data-book-backup]")).toHaveText(/^上次备份：今天 \d{2}:\d{2}$/);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await shoot(page, "1-书架-备份失败那一行.png");
  } finally {
    await chmod(locked, 0o755);
  }

  // —— 2. 夜航船被误删，作者建了一本同名的 ——
  const before = await readdir(join(backup, "夜航船"));
  await rm(join(data, "夜航船.navelstar"), { recursive: true, force: true });
  const created = await page.request.post(`${world.baseURL}/api/packages`, { data: { name: "夜航船" } });
  expect(created.ok()).toBe(true);
  cell = await openWorksSettings(page);
  await closeSettings(page);
  const fresh = shelf.getByRole("button", { name: /^夜航船/ });
  await expect(fresh.locator("[data-book-backup]")).toHaveText("还没备份过");
  await shoot(page, "2-书架-同名新书还没备份过.png");

  cell = await openWorksSettings(page);
  await cell.getByRole("button", { name: "立即备份" }).click();
  await expect(cell.getByText("已备份 2 本。", { exact: true })).toBeVisible();
  const newFolder = `夜航船（${localDay(true)} 起）`;
  expect((await readdir(backup)).sort()).toEqual(["夜航船", newFolder, "巡夜录"].sort());
  expect(await readdir(join(backup, "夜航船"))).toEqual(before);
  expect(await readdir(join(backup, newFolder))).toEqual([`${newFolder}-${localDay()}.zip`]);
  await closeSettings(page);
  await expect(fresh.locator("[data-book-backup]")).toHaveText(/^上次备份：今天 \d{2}:\d{2}$/);
  // 巡夜录这一次备成了：失败那一句没了。
  await expect(shelf.getByRole("button", { name: /^巡夜录/ }).locator("[data-book-backup]")).toHaveText(/^上次备份：今天 \d{2}:\d{2}$/);
  await expect(shelf.locator("[data-book-backup-failure]")).toHaveCount(0);
});
