import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 章节抬头右边第一行：这一章对应的故事线节点（作者 11-14 批，单子 order-collab-layout-abcf · C；11-15 改成三行里的第一行，order-chapter-header-three-lines）。
 * 真后端、样书。
 *
 * - 第 1 章「入司」：一行写第一个「主线 · 1 沈砚入巡夜司」（线的颜色点）+「等 2 个」+ 下拉箭头，整行点了列全部（按线的先后，第二个是「北衙旧案 · 2 核心诡计 · 青绫辨伪」）。
 * - 点「北衙旧案 · 2 …」：换到故事线、选中那个节点（大纲那一行 `aria-selected`）。
 * - 在那个节点的详情里删掉它对应第 1 章那一处（只到节拍 b2）：回正文第 1 章，那一枚马上少一个——只剩主线那一个、没有「等」。
 * - 第 5 章「火班」一个节点都没对应：这一行不画。
 * 截图在 `.tmp/chapter-plan-nodes/`（1440 宽）。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/chapter-plan-nodes");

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

const tag = (page: Page) => page.locator("[data-chapter-plan-nodes]");

async function openChapter(page: Page, title: string) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(title, { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
}

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("第 1 章：主线 · 1 沈砚入巡夜司 +「等 2 个」→ 列全部 → 点北衙旧案那一个跳到故事线选中它 → 删掉它对应第 1 章那一处，回来只剩一个；第 5 章不画", async ({ page }) => {
  test.setTimeout(150_000);
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/");
  await openChapter(page, "入司");

  await expect(tag(page)).toBeVisible();
  // 作者 11-15（单子 order-chapter-header-three-lines）：抬头右边三行的第一行，整行一颗按钮，点了出下拉。~~第一个一枚（点了直接跳）+「等 N 个」一枚~~。
  const line = tag(page).getByRole("button", { name: "这一章对应的故事线节点：主线 · 1 沈砚入巡夜司 等 2 个", exact: true });
  await expect(line).toBeVisible();
  await expect(line).toContainText("等 2 个");
  // 线的颜色点：主线那条线的颜色。
  const dot = await line.locator("span[aria-hidden]").first().evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(dot).not.toBe("rgba(0, 0, 0, 0)");
  // 在时间点那一行上面，右边对齐。
  const [tagBox, timeBox] = [await line.boundingBox(), await page.getByRole("button", { name: /^当前故事时间：/ }).boundingBox()];
  if (tagBox === null || timeBox === null) throw new Error("量不到");
  expect(tagBox.y + tagBox.height).toBeLessThanOrEqual(timeBox.y + 0.5);
  expect(Math.abs(tagBox.x + tagBox.width - (timeBox.x + timeBox.width))).toBeLessThanOrEqual(1);
  await page.mouse.move(2, 2);
  await shoot(page, "1-第1章抬头.png");

  await line.click();
  const list = page.getByRole("dialog", { name: "这一章对应的故事线节点" });
  // 字后面跟着一枚 ↗（`aria-hidden`），按开头认。
  await expect(list.getByRole("button")).toHaveText([/^主线 · 1 沈砚入巡夜司/, /^北衙旧案 · 2 核心诡计 · 青绫辨伪/]);
  await shoot(page, "2-等2个点开.png");

  await list.getByRole("button", { name: "北衙旧案 · 2 核心诡计 · 青绫辨伪", exact: true }).click();
  await expect(railItem(page, "故事线")).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[role="treeitem"][data-node-id="n8"]')).toHaveAttribute("aria-selected", "true");
  await shoot(page, "3-跳到故事线选中.png");

  // 删掉 n8 对应第 1 章那一处（第 1 处，只到节拍 b2）。
  await page.getByLabel("删除第 1 处对应正文", { exact: true }).click();
  await openChapter(page, "入司");
  await expect(tag(page).getByRole("button", { name: "这一章对应的故事线节点：主线 · 1 沈砚入巡夜司", exact: true })).toBeVisible();
  await expect(tag(page)).not.toContainText("等");
  await page.mouse.move(2, 2);
  await shoot(page, "4-删掉一处以后.png");

  await openChapter(page, "火班");
  await expect(tag(page)).toHaveCount(0);
  await shoot(page, "5-第5章没有.png");
});

/*
  1280 宽抬头不挤（C 头一版在这里挤坏过：右边那一栏按内容宽一起收，加了这一枚以后左边被压窄，面包屑折成三行、时间点那颗折成两行）：右边那一栏拿剩下的宽度。
  11-15 起右边是三行（单子 order-chapter-header-three-lines）：面包屑一行，节点那一行在时间点那一行上面、名字不被挤成两三个字（「主线 · 1 …」）。
*/
test("1280 宽：抬头不挤——面包屑一行，节点那一行在时间点上面、名字整个露着", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await openChapter(page, "入司");
  await expect(tag(page)).toBeVisible();
  const crumb = page.getByText("第1章", { exact: true }).locator("xpath=..");
  const crumbBox = await crumb.boundingBox();
  const time = page.getByRole("button", { name: /^当前故事时间：/ });
  const line = tag(page).getByRole("button", { name: /^这一章对应的故事线节点：/ });
  const [timeBox, lineBox] = [await time.boundingBox(), await line.boundingBox()];
  if (crumbBox === null || timeBox === null || lineBox === null) throw new Error("量不到");
  expect(crumbBox.height, "面包屑折行了").toBeLessThanOrEqual(24);
  expect(timeBox.height, "时间点那一行折成两行").toBeLessThanOrEqual(30);
  expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(timeBox.y + 0.5);
  // 名字那一截没被截：整句「主线 · 1 沈砚入巡夜司」放得下。
  const label = line.locator("span.truncate").first();
  expect(await label.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), "节点名被截短了").toBe(true);
  await page.mouse.move(2, 2);
  await shoot(page, "6-1280抬头.png");
});
