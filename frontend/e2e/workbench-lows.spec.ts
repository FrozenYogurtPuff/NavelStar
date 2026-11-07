import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base } from "@playwright/test";
import { readWorkFromDisk } from "./lib/db";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 工作台那几处（EXP-BATCH4 单 20）真浏览器里的两条：
 *
 * - **B6**：创作页「+ 新增卷」→ 卷上〔＋〕加一章 → 故事计划 · 大纲：章卡抬头、展开按钮、全屏编辑三处是同一个章号，和章树（大纲左边那条「卷与章」）一致。
 *   ~~按钮、全屏编辑按 `work.chapters.findIndex + 1`~~：新卷里第一章落在数组开头，那两处写「第 1 章」，抬头写第 9 章，到刷新前都错。调卷序作者在屏幕上
 *   没有入口（只有采纳 AI 提议那一路，同一个 `session.reorderVolumes`），那一半在 vitest（`VolumesWorkbench.test.tsx`「卷纲页的章号同章树」）。
 * - **B7**：删一张带 2 条关系的概念卡，确认框照实说关系卡是整张删掉；点确认以后这张卡和那 2 张关系卡都不在后端了（框里那句话不是空话）。
 *   框是浏览器原生的 `window.confirm`，不在页面截图里：话从 `dialog.message()` 原样落成一份文字，截图拍的是点删除那一刻的页面。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/workbench-lows");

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

test.use({ viewport: { width: 1680, height: 1002 } });
test.describe.configure({ mode: "parallel" });

test("B6 新增卷、在里面加一章：卷纲页上章卡抬头、展开按钮、全屏编辑三处同章树一个号（~~按钮和全屏编辑说第 1 章~~）", async ({ page, world }) => {
  await page.goto("/");
  const before = readWorkFromDisk(world.packagePath).chapters.length;
  expect(before).toBeGreaterThan(1);

  await page.getByRole("button", { name: "+ 新增卷", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增卷" });
  await dialog.getByRole("textbox", { name: "卷名", exact: true }).fill("卷三 · 新卷");
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await page.getByRole("button", { name: "在「卷三 · 新卷」末尾添加章", exact: true }).click();

  // 新卷排在最后、里面这一章是全书最后一章：章树上的号是原有章数加一（不是 1）。
  const number = before + 1;
  const nameField = page.getByRole("textbox", { name: `第${number}章章名`, exact: true });
  await expect(nameField).toBeFocused();
  await page.keyboard.type("新卷第一章");
  await page.keyboard.press("Enter");
  await expect(nameField).toHaveCount(0);
  await expect.poll(() => readWorkFromDisk(world.packagePath).chapters.some((one) => one.title === "新卷第一章")).toBe(true);
  const created = readWorkFromDisk(world.packagePath).chapters.find((one) => one.title === "新卷第一章");
  if (created === undefined) throw new Error("新章没落盘");

  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "大纲", exact: true }).click();

  // 章树：大纲左边那条「卷与章」，同创作页的章树一个号。
  const rail = page.getByRole("complementary", { name: "卷与章" });
  await expect(rail.getByRole("button", { name: `第${number}章 新卷第一章`, exact: true })).toBeVisible();
  // 卡头。
  const heading = page.locator(`[data-chapter-heading="${created.id}"]`);
  await expect(heading).toContainText(`第${number}章 新卷第一章`);
  // 按钮：读屏名和悬停提示都是这个号；全书只有一颗「展开第1章」（原来的第 1 章那一颗）。
  const expand = heading.getByRole("button", { name: `展开第${number}章全屏编辑`, exact: true });
  await expect(expand).toHaveAttribute("title", `展开第${number}章全屏编辑`);
  await expect(page.getByRole("button", { name: "展开第1章全屏编辑", exact: true })).toHaveCount(1);
  await heading.hover();
  await expect(expand).toHaveCSS("opacity", "1");
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, "b6-outline-card-and-button.png") });

  // 全屏编辑：区域、抬头、编辑框、退出钮。
  await expand.click();
  const region = page.getByRole("region", { name: `第${number}章章纲文档`, exact: true });
  await expect(region).toBeVisible();
  await expect(region.getByText(`第 ${number} 章 · 章纲`, { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: `第${number}章章纲`, exact: true })).toBeVisible();
  await page.screenshot({ path: resolve(SHOTS, "b6-outline-document-mode.png") });
  await page.getByRole("button", { name: `退出第${number}章全屏编辑`, exact: true }).click();
  await expect(expand).toBeVisible();
});

type BookCard = { id: string; aId?: string; bId?: string };

test("B7 删一张带 2 条关系的概念卡：确认框照实说「连带删掉 2 张关系卡」，点确认后卡和那 2 张关系卡都不在了", async ({ page, world }) => {
  const book = async () => {
    const response = await page.request.get(`${world.backendBase}/work`);
    expect(response.ok()).toBe(true);
    return (await response.json()) as { concepts: BookCard[]; relations: BookCard[] };
  };
  const related = (await book()).relations.filter((one) => one.aId === "k1" || one.bId === "k1").map((one) => one.id);
  expect(related).toHaveLength(2);

  await page.goto("/");
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  const row = page.locator('[data-world-list] [data-setting-row="k1"]');
  await row.hover();
  const remove = page.getByRole("button", { name: "删除 沈砚", exact: true });
  await expect(remove).toBeVisible();
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, "b7-delete-concept-row.png") });

  // 先点「取消」：话照实，卡和关系一张没少。
  const said: string[] = [];
  page.once("dialog", (one) => {
    said.push(one.message());
    void one.dismiss();
  });
  await remove.click();
  await expect.poll(() => said.length).toBe(1);
  expect(said[0]).toBe("删除「沈砚」？连带删掉 2 张关系卡（连同卡上写的内容）。");
  await writeFile(resolve(SHOTS, "b7-confirm-message.txt"), `${said[0]}\n`);
  expect((await book()).concepts.some((one) => one.id === "k1")).toBe(true);
  expect((await book()).relations.filter((one) => related.includes(one.id))).toHaveLength(2);

  // 再点「确定」：这张卡和那 2 张关系卡都删掉了（框里那句话说的就是这个）。
  page.once("dialog", (one) => {
    said.push(one.message());
    void one.accept();
  });
  await row.hover();
  await remove.click();
  await expect.poll(() => said.length).toBe(2);
  expect(said[1]).toBe(said[0]);
  await expect.poll(async () => (await book()).concepts.some((one) => one.id === "k1")).toBe(false);
  expect((await book()).relations.filter((one) => related.includes(one.id))).toEqual([]);
});
