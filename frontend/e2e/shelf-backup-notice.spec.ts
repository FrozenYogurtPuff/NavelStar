import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { readSettingsFile } from "./lib/settingsFile";
import { makeSamplePackage } from "./lib/world";

/**
 * 没设备份文件夹时书架上整体说一句（SHELFSEARCHBOLD 第 1 条，作者 12-09 批；`bookshelf.ts` 的 `backupUnset`，`WorkHome` 那一段）。
 *
 * 真后端，全程作者的动作：data 里一本书 → 回到书架（测试起的后端默认不设备份文件夹）→ 标题下面说「未设置备份文件夹。…」，只说一遍 → 点它后面的「设置」→
 * 设置框开在「作品文件夹」那一页，「备份文件夹」那一格在眼前、光标在它的路径框里，设置框的抬头没被滚走 → 填好、保存 → 关框 → 那一句没了，设置文件里存下了。
 *
 * 截图（1440×900，起服务时带 `VITE_AGENTATION=off`）放 `.tmp/shelf-backup-notice/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/shelf-backup-notice");
const NOTICE = "未设置备份文件夹。设置后，作品有改动时每小时自动备份。";

test.use({ viewport: { width: 1440, height: 900 } });

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("没设备份文件夹：书架上说一句，点「设置」落到备份文件夹那一格；填好保存、关框，这一句就没了", async ({ page, world }) => {
  await makeSamplePackage(world, join(world.runFolder, "data", "巡夜录.navelstar"));
  const backup = join(world.dir, "网盘", "NavelStar 备份");
  await mkdir(backup, { recursive: true });

  await page.goto("/");
  await page.getByRole("button", { name: "回到书架" }).click();
  await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();
  const shelf = page.getByRole("list", { name: "这台机器上的作品" });
  await expect(shelf.getByRole("button", { name: /^巡夜录/ })).toBeVisible();

  const notice = page.locator("[data-backup-unset]");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveText(`${NOTICE}设置`);
  await expect(page.getByText(NOTICE)).toHaveCount(1);
  // 书下面没有备份那一行；书照样点得动（不拦打开）。
  await expect(shelf.locator("[data-book-backup]")).toHaveCount(0);
  await expect(shelf.getByRole("button", { name: /^巡夜录/ })).toBeEnabled();
  await shoot(page, "1-书架-未设置备份文件夹.png");

  // —— 点「设置」：落在「作品文件夹」，备份文件夹那一格在眼前，光标在路径框里 ——
  await notice.getByRole("button", { name: "设置备份文件夹", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "作品文件夹", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const cell = dialog.locator("[data-backup-root]");
  const path = cell.getByRole("textbox", { name: "备份文件夹的路径" });
  await expect(path).toBeFocused();
  await expect(cell.getByRole("heading", { name: "备份文件夹" })).toBeInViewport({ ratio: 1 });
  await expect(path).toBeInViewport({ ratio: 1 });
  // 只滚了设置框中间那一栏：抬头（「设置」和关闭钮）还在原处，整页没被滚走。
  await expect(dialog.getByRole("button", { name: "关闭设置" })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0);

  await page.keyboard.type(backup);
  await cell.getByRole("button", { name: "保存", exact: true }).click();
  await expect(cell.getByText("已保存。", { exact: true })).toBeVisible();
  expect(readSettingsFile(world)?.backupRoot).toBe(backup);

  await dialog.getByRole("button", { name: "关闭设置" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  await expect(page.getByText(NOTICE)).toHaveCount(0);
  // 设了以后书下面是「还没备份过」（每本书那一行照旧，不是整体那一句）。
  await expect(shelf.getByRole("button", { name: /^巡夜录/ }).locator("[data-book-backup]")).toHaveText("还没备份过");
});
