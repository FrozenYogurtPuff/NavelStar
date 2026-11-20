import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { pickOpenCopy, railItem } from "./lib/nav";

/**
 * 关系卡抬头：值在箭头上就地改（作者 10-07：「删掉绿色框的部分，改为在黄色框中的部分可以点击文本修改；在无文本的时候黄色框中有淡色的
 * placeholder 提示这里还没有值」）。真后端、样例书，不拦网络。
 *
 * rel1「沈砚 →怀疑→ 程录事」：点「怀疑」改成「猜忌」回车 → 书里是猜忌 → 刷新后箭头上是「猜忌」；再点、清空回车 → 书里空串 → 箭头上
 * 「还没有值」，刷新后照旧。截图 `.tmp/relation-value-inline/`：有值（平时 / 悬停 / 编辑中）、没值（淡字）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/relation-value-inline");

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

const main = (page: Page) => page.locator("[data-world-main]");
const arrowValue = (page: Page) => main(page).locator("h2 [data-relation-arrow] [data-relation-value]");

async function openRel1(page: Page) {
  await page.goto("/");
  await railItem(page, "设定卡").click();
  await page.locator('[data-world-list] [data-setting-row="rel1"]').click();
  /*
    刷新以后那条关系的标签还开着（标签记录摆回来的）：点清单里那一行弹「已经开着」那张小列表，点头一行切过去（`pickOpenCopy`）。~~图标栏「设定卡」开最近看的那一条~~：
    作者 11-20 起图标栏点了新开的是列表页（单子 order-rail-hover 第 4 条）。
  */
  await pickOpenCopy(page);
  await expect(main(page).locator("h2")).toBeVisible();
}

async function valueOf(page: Page, world: World): Promise<string | undefined> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { relations: { id: string; value: string }[] };
  return body.relations.find((one) => one.id === "rel1")?.value;
}

/** 截抬头那一块（分类、方向那一行和下面那张图）。 */
async function shoot(page: Page, name: string, keepPointer = false, caret: "hide" | "initial" = "hide") {
  await mkdir(SHOTS, { recursive: true });
  if (!keepPointer) await page.mouse.move(2, 2);
  const box = await main(page).locator("h2").boundingBox();
  if (box === null) throw new Error(`量不到 ${name}`);
  await page.screenshot({
    path: resolve(SHOTS, name),
    animations: "disabled",
    caret,
    clip: { x: Math.max(0, box.x - 24), y: Math.max(0, box.y - 110), width: 560, height: box.height + 140 },
  });
}

test("点箭头上的「怀疑」改成「猜忌」回车 → 刷新后还是「猜忌」；Esc 一笔不发；清空回车 → 「还没有值」", async ({ page, world }) => {
  // 发到这条关系上的每一笔（`PATCH /api/relations/rel1`）：回车只发一笔（输入框换回按钮那一下失焦不再算一次），Esc 一笔不发。
  const patches: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" && request.url().endsWith("/api/relations/rel1")) patches.push(request.postData() ?? "");
  });
  const settled = async () => {
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(300);
  };
  await openRel1(page);
  // 抬头那一行没有「值」那一格了。
  await expect(main(page).getByLabel("值", { exact: true })).toHaveCount(0);
  const button = main(page).getByRole("button", { name: "关系的值：怀疑，点击修改" });
  await expect(button).toBeVisible();
  await shoot(page, "1-value.png");
  await button.hover();
  await shoot(page, "2-value-hover.png", true);

  await button.click();
  const field = main(page).getByRole("textbox", { name: "关系的值" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("怀疑");
  // 点进去位置不跳、宽度跟着字走：输入框窄窄的（两个字那么宽），「程录事」还在同一行。
  const width = (await field.boundingBox())?.width ?? 0;
  expect(width).toBeLessThan(80);
  const row = await main(page).locator("h2").evaluate((h2) => {
    const tops = [...h2.querySelectorAll(":scope > button")].map((one) => Math.round(one.getBoundingClientRect().top));
    return new Set(tops).size;
  });
  expect(row, "两端的名字还在同一行").toBe(1);
  await shoot(page, "3-value-editing.png", false, "initial");
  await field.fill("猜忌");
  await field.press("Enter");
  await expect(arrowValue(page)).toHaveText("猜忌");
  await expect.poll(() => valueOf(page, world)).toBe("猜忌");
  await settled();
  expect(patches.map((body) => JSON.parse(body))).toEqual([{ value: "猜忌" }]);

  // Esc：放弃，箭头上回到「猜忌」，一笔不发。
  await main(page).getByRole("button", { name: "关系的值：猜忌，点击修改" }).click();
  await main(page).getByRole("textbox", { name: "关系的值" }).fill("提防");
  await main(page).getByRole("textbox", { name: "关系的值" }).press("Escape");
  await expect(arrowValue(page)).toHaveText("猜忌");
  await settled();
  expect(patches).toHaveLength(1);
  expect(await valueOf(page, world)).toBe("猜忌");

  await page.reload();
  await openRel1(page);
  await expect(arrowValue(page)).toHaveText("猜忌");

  // 清空回车：书里是空串，箭头上一行淡字「还没有值」；刷新之后照旧。
  await main(page).getByRole("button", { name: "关系的值：猜忌，点击修改" }).click();
  await main(page).getByRole("textbox", { name: "关系的值" }).fill("");
  await main(page).getByRole("textbox", { name: "关系的值" }).press("Enter");
  await expect.poll(() => valueOf(page, world)).toBe("");
  const empty = main(page).getByRole("button", { name: "关系的值：还没有值，点击填写" });
  await expect(empty).toHaveText("还没有值");
  // 回车之后焦点回到这颗按钮上（键盘焦点那一层淡底）：截「平时没值」那一张先让它失焦。
  await empty.evaluate((node) => (node as HTMLElement).blur());
  await shoot(page, "4-no-value.png");
  await page.reload();
  await openRel1(page);
  await expect(main(page).getByRole("button", { name: "关系的值：还没有值，点击填写" })).toBeVisible();
});
