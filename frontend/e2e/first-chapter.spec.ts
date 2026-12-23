import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "./fixtures";
import { readWorkFromDisk } from "./lib/db";

/**
 * 空书引导那颗「建第一章」和「＋ 添加章」一样（作者 2026-10-05：「可以」）：建「未命名」、左栏那一行当场改名。~~建出来叫「新的
 * 一章」、正文抬头进编辑态~~。
 *
 * 真后端，全程作者的动作：空包 → 点「建第一章」→ 那一行是章名框、聚焦、「未命名」三个字全选、旁边有 ✓，正文抬头没进编辑态 →
 * 直接敲「序章」（全选着，敲就替换）回车 → 左栏「1 序章」→ 读库：只有这一章，叫「序章」。建章那一笔发出去的名字是「未命名」：
 * 听请求，不拦（README 第 1 条）。截图放 `.tmp/first-chapter/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/first-chapter");

test.use({ viewport: { width: 1440, height: 900 } });

test("空包：建第一章 → 左栏那一行改名 → 敲「序章」回车 → 左栏「1 序章」，库里也是", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  const created: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/chapters")) {
      created.push(request.postDataJSON());
    }
  });

  await page.goto("/");
  await expect(page.getByText("这本书还是空的，还没有卷章——从下面三件事里挑一件开始，顺序随你。")).toBeVisible();
  await page.getByRole("button", { name: "建第一章" }).click();

  // —— 点完那一刻：左栏那一行是章名框，正文抬头不跟着打开。——
  const tree = page.getByRole("complementary").first();
  const field = tree.getByRole("textbox", { name: "第1章章名" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("未命名");
  expect(await field.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd])).toEqual([0, 3]);
  await expect(tree.getByRole("button", { name: "确认第1章章名" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "章标题" })).toHaveCount(0);
  await expect.poll(() => created.length).toBe(1);
  expect(created[0]).toMatchObject({ title: "未命名", volumeId: null, position: 0 });
  await page.screenshot({ path: resolve(SHOTS, "1-clicked.png"), animations: "disabled" });

  // —— 直接敲：全选着，敲出来就是「序章」，不是「未命名序章」。回车落下。——
  await page.keyboard.type("序章");
  await page.keyboard.press("Enter");
  await expect(field).toHaveCount(0);
  const row = tree.locator("[data-tree-row] [data-chapter-row]");
  await expect(row).toHaveCount(1);
  await expect(row).toHaveText(/1\s*序章/);
  await expect(row).not.toContainText("未命名");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("序章");

  // —— 库里：只有这一章，叫「序章」。——
  await expect.poll(() => readWorkFromDisk(world.packagePath).chapters.map((chapter) => chapter.title)).toEqual(["序章"]);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "2-renamed.png"), animations: "disabled" });
});
