import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { makeSamplePackage, makeTitledPackage } from "./lib/world";

/**
 * 书架上「从备份恢复」（RESTORE，作者 12-22「全部修改。」清单第 21 条；后端 `backend/backup_restore.py`，前端 `RestoreDialog.tsx`）。真后端，全程作者的动作：
 *
 * 1. 两本书 → 设置里填备份文件夹、「立即备份」→ 一本被误删（书架上没有卡片了）→ 书架头上「从备份恢复…」→ 左边那一本标「书架上没有」、点中它那一份
 *    说几卷几章多少字 → 「恢复」→ 回到书架，新书那张卡亮出来，**没有打开它**；点它打开得了。备份文件夹前后逐文件（名字、修改时间）一样。
 * 2. 另一本书的「⋯」→「从备份恢复…」：框停在这一本；名字改成已经有的那一本 → 「恢复失败：这个名字已经有一部作品了，换一个。」，框留着、书架不多。
 */

function localDay(): { dash: string; monthDay: string } {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return { dash: `${now.getFullYear()}-${month}-${day}`, monthDay: `${month}-${day}` };
}

async function listing(folder: string): Promise<Record<string, number>> {
  const found: Record<string, number> = {};
  for (const sub of await readdir(folder)) {
    for (const name of await readdir(join(folder, sub))) found[`${sub}/${name}`] = (await stat(join(folder, sub, name))).mtimeMs;
  }
  return found;
}

async function backupBothBooks(page: Page, backup: string) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  const cell = dialog.locator("[data-backup-root]");
  await cell.getByLabel("备份文件夹的路径").fill(backup);
  await cell.getByRole("button", { name: "保存", exact: true }).click();
  await expect(cell.getByText("已保存。", { exact: true })).toBeVisible();
  await cell.getByRole("button", { name: "立即备份" }).click();
  await expect(cell.getByText("已备份 2 本。", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "关闭设置" }).click();
  await expect(dialog).toHaveCount(0);
}

test("误删的书从书架头上找回来成一本新书，回到书架、那张卡亮出来、不打开；书的菜单停在那一本，重名照实说", async ({ page, world }) => {
  const data = join(world.runFolder, "data");
  await makeSamplePackage(world, join(data, "巡夜录.navelstar"));
  await makeTitledPackage(world, join(data, "夜航船.navelstar"), "夜航船");
  const backup = join(world.dir, "网盘", "NavelStar 备份");
  await mkdir(backup, { recursive: true });
  await page.goto("/");
  await page.getByRole("button", { name: "回到书架" }).click();
  const shelf = page.getByRole("list", { name: "这台机器上的作品" });
  await expect(shelf.getByRole("button", { name: /^夜航船/ })).toBeVisible();
  await backupBothBooks(page, backup);
  const before = await listing(backup);

  // —— 1. 夜航船被误删 ——
  await rm(join(data, "夜航船.navelstar"), { recursive: true, force: true });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "关闭设置" }).click(); // 关设置框时书单重读
  await expect(shelf.getByRole("button", { name: /^夜航船/ })).toHaveCount(0);

  await page.locator("[data-restore-entry]").click();
  const dialog = page.getByRole("dialog", { name: "从备份恢复" });
  const books = dialog.getByRole("radiogroup", { name: "备份里的作品" });
  const lost = books.getByRole("radio", { name: /夜航船/ });
  await expect(lost).toContainText("书架上没有");
  await expect(books.getByRole("radio", { name: "巡夜录" })).not.toContainText("书架上没有");
  await lost.click();
  await expect(dialog.getByRole("radiogroup", { name: "备份时间" }).getByRole("radio")).toHaveCount(1);
  await expect(dialog.locator("[data-restore-facts]")).toHaveText(/^\d+ 卷 · \d+ 章 · \d+ 字$/);
  const { monthDay } = localDay();
  await expect(dialog.getByRole("textbox", { name: "恢复为" })).toHaveValue(`夜航船（${monthDay} 备份）`);
  await dialog.getByRole("button", { name: "恢复", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText(`已恢复为「夜航船（${monthDay} 备份）」。`);
  const card = page.locator(`[data-book-card="夜航船（${monthDay} 备份）.navelstar"]`);
  await expect(card).toHaveAttribute("data-just-restored", "");
  await expect(card).toBeInViewport();
  await expect(shelf).toBeVisible(); // 没有打开它
  expect(await listing(backup)).toEqual(before);

  // —— 2. 巡夜录的菜单：停在这一本；重名照实说 ——
  await shelf.getByRole("button", { name: "「巡夜录」的更多操作" }).click();
  await page.getByRole("menuitem", { name: "从备份恢复…" }).click();
  await expect(books.getByRole("radio", { name: "巡夜录" })).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("textbox", { name: "恢复为" }).fill(`夜航船（${monthDay} 备份）`);
  await dialog.getByRole("button", { name: "恢复", exact: true }).click();
  await expect(dialog.locator("[data-restore-failure]")).toHaveText("恢复失败：这个名字已经有一部作品了，换一个。");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(shelf.getByRole("listitem")).toHaveCount(4); // 巡夜录、恢复出来的那本、示例书、新建
  expect(await listing(backup)).toEqual(before);

  // 恢复出来的那本打得开
  await card.getByRole("button", { name: /^夜航船（/ }).click();
  await expect(shelf).toHaveCount(0);
});
