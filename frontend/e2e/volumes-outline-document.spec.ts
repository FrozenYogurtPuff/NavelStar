import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCREENSHOT_DIR = resolve(HERE, "../../.tmp");

let world: World;

test.use({ viewport: { width: 1680, height: 1002 } });

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test("章纲展开按钮真实 hover 可见，文档态移除清单与侧栏并可收起", async ({
  page,
}) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "大纲", exact: true }).click();

  const heading = page.locator('[data-chapter-heading="c2"]');
  const expand = page.getByRole("button", { name: "展开第2章全屏编辑" });
  await expect(heading).toBeVisible();
  await expect(expand).toHaveCSS("opacity", "0");

  await heading.hover();
  await expect(expand).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);
  await expect(expand).toHaveCSS("opacity", "0");
  await expand.focus();
  await expect(expand).toHaveCSS("opacity", "1");
  const geometry = await expand.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  });
  expect(geometry).toEqual({ width: 28, height: 28 });

  await expand.click();
  const editor = page.getByRole("textbox", { name: "第2章章纲" });
  const shrink = page.getByRole("button", { name: "退出第2章全屏编辑" });
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(shrink).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "统一侧边栏" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("complementary", { name: "卷与章" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "章纲 · 第2章 名册" }),
  ).toHaveCount(0);

  await shrink.click();
  await expect(expand).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "统一侧边栏" }),
  ).toBeVisible();
});

test("资料正文展开按钮与共享文档态在真浏览器中完整往返", async ({
  page,
}) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await page.getByRole("button", { name: "参考资料", exact: true }).click();

  const bodyGroup = page.locator('[data-material-body="m1"]');
  const expand = page.getByRole("button", {
    name: "展开资料正文全屏编辑",
  });
  await expect(bodyGroup).toBeVisible();
  await expect(expand).toHaveCSS("opacity", "0");

  await bodyGroup.hover();
  await expect(expand).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);
  await expect(expand).toHaveCSS("opacity", "0");
  await expand.focus();
  await expect(expand).toHaveCSS("opacity", "1");
  expect(
    await expand.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
  ).toEqual({ width: 28, height: 28 });

  await expand.click();
  const editor = page.getByRole("textbox", { name: "资料正文" });
  const shrink = page.getByRole("button", {
    name: "退出资料正文全屏编辑",
  });
  await expect(page.getByRole("banner")).toBeInViewport();
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(shrink).toBeVisible();
  await expect(shrink).toBeInViewport();
  await expect(
    page.getByRole("complementary", { name: "统一侧边栏" }),
  ).toHaveCount(0);
  await expect(page.locator("[data-world-list]")).toHaveCount(0);

  await editor.fill("真浏览器里从资料文档态写回来的正文。");
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: resolve(SCREENSHOT_DIR, "material-body-document-editor.png"),
    fullPage: false,
  });
  await shrink.click();

  const compact = page.getByRole("textbox", { name: "资料正文" });
  await expect(compact).toHaveValue("真浏览器里从资料文档态写回来的正文。");
  await expect(expand).toBeFocused();
});
