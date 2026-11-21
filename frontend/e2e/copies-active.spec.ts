import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  开着的标签页列表里，此刻显示着的那几行画成按下（作者 11-21「如果现在正在打开的左、右是这个页面，条目应该显示成按下（或者说是激活）状态。已经被折叠起来的标签页也算」；
  浮窗作者选「浮窗开着算、最小化不算」；单子 order-copies-active）。真浏览器、真后端、样书。

  - 正文左两份（一份当前）+ 右一份 → 悬停「正文」：左当前那行按下、左另一行不按下、右那行按下；鼠标停在不按下那一行上时，两行底色还分得开（悬停底色 ≠ 按下底色）。截一张。
  - 折叠左栏（标签栏那颗最小化）再悬停：左当前那行照样按下。
  - 历史拖进浮窗（开着）→ 悬停「历史」：[浮窗] 那一行按下；最小化浮窗 → 不按下。（正文拖进浮窗变章卡、不在正文那张列表里，所以浮窗这一条用历史。）
  - 「补 2」：参考资料侧栏点已经开着的「小说设定」（作者 11-21 附图那一处；样书里没有这一份，先建一份同名的）→ 不弹小列表、直接切过去、不另开。截切过去以后的样子。
  点图标栏按钮开着就切（「补」）在 `rail-hover.spec.ts`；最小化的浮窗摆回来在 `tabs-drag.spec.ts` / `rail-overflow.spec.ts`。
  截图在 `.tmp/copies-active/`（交活时拷进 worker-out）。
*/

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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/copies-active");

type Side = "left" | "right";
const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const names = (page: Page, side: Side) =>
  group(page, side)
    .locator('[role="tab"][data-tab-id]')
    .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? ""));
const activeTab = (page: Page, side: Side): Locator => group(page, side).locator('[role="tab"][aria-selected="true"]');
const chip = (page: Page, side: Side, name: string): Locator => page.locator(`[data-tab-bar="${side}"]`).getByRole("tab", { name, exact: true });
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");
const hoverList = (page: Page): Locator => page.locator("[data-rail-tabs]");
/** 悬停那张里 `where`（left / right / float）那几行，照先后。 */
const rowsAt = (page: Page, where: "left" | "right" | "float"): Locator => hoverList(page).locator(`[data-open-copy-side="${where}"]`);
const mainOf = (row: Locator): Locator => row.locator("[data-open-copy-main]");
/** 正文那一块里一处空地（那里悬停不弹东西）。 */
const REST = { x: 640, y: 600 };

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** [+] 那个下拉里点一项（在那一组新开那一页）。 */
async function newTab(page: Page, side: Side, item: string): Promise<void> {
  await page.locator(`[data-tab-new="${side}"]`).click();
  await page.locator(`[data-tab-new-menu="${side}"]`).getByRole("menuitem", { name: item, exact: true }).click();
}

/** 鼠标先挪到空地、等开着的那张收了，再悬停图标栏那一颗、等它弹出来。 */
async function hoverRail(page: Page, label: Parameters<typeof railItem>[1]): Promise<void> {
  await page.mouse.move(REST.x, REST.y);
  await expect(hoverList(page)).toBeHidden();
  await railItem(page, label).hover();
  await expect(hoverList(page)).toBeVisible();
}

/** 按下那一行：读屏 `aria-current="true"`。不按下：没有这一格。 */
async function expectPressed(main: Locator, on: boolean, what: string): Promise<void> {
  if (on) await expect(main, `${what} 应该按下`).toHaveAttribute("aria-current", "true");
  else await expect(main, `${what} 不该按下`).not.toHaveAttribute("aria-current", /.*/);
}

const background = (locator: Locator) => locator.evaluate((node) => getComputedStyle(node).backgroundColor);

async function post(world: World, route: string, body: unknown): Promise<void> {
  const answer = await fetch(`${world.backendBase}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(answer.ok, `POST ${route} → ${answer.status}`).toBe(true);
}

test("正文左两份（一份当前）+ 右一份 → 悬停「正文」：左当前那行、右那行按下，左另一行不按下；悬停底色和按下分得开；折叠左栏照样按下；截一张", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  // 左两份入司（新开的那一份当前），右一份青绫纸（右组原来那个协作照旧）。
  await newTab(page, "left", "正文");
  await newTab(page, "right", "正文");
  await expect.poll(() => names(page, "right")).toEqual(["协作", "1 入司"]);
  await listColumn(page).getByText("青绫纸", { exact: true }).click();
  await expect(activeTab(page, "right")).toHaveAccessibleName("3 青绫纸");
  await group(page, "right").getByRole("button", { name: "关闭「1 入司」", exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "1 入司"]);
  await expect.poll(() => names(page, "right")).toEqual(["协作", "3 青绫纸"]);
  const leftIds = await group(page, "left")
    .locator('[role="tab"][data-tab-id]')
    .evaluateAll((all) => all.map((one) => one.getAttribute("data-tab-id") ?? ""));
  await expect(activeTab(page, "left")).toHaveAttribute("data-tab-id", leftIds[1]);

  await hoverRail(page, "正文");
  await expect(rowsAt(page, "left")).toHaveCount(2);
  await expect(rowsAt(page, "right")).toHaveCount(1);
  await expect(rowsAt(page, "left").nth(0)).toHaveAttribute("data-open-copy", leftIds[0]);
  await expectPressed(mainOf(rowsAt(page, "left").nth(0)), false, "左边后台那一份");
  await expectPressed(mainOf(rowsAt(page, "left").nth(1)), true, "左边当前那一份");
  await expectPressed(mainOf(rowsAt(page, "right").nth(0)), true, "右边那一份");
  await shoot(page, "1-1440x900-悬停正文.png");

  // 鼠标停在不按下那一行上：它的悬停底色和按下那一行的底色不一样（作者一眼分得出哪一行是按下的）。
  const idle = await background(rowsAt(page, "left").nth(0));
  await rowsAt(page, "left").nth(0).hover();
  await expect.poll(() => background(rowsAt(page, "left").nth(0))).not.toBe(idle);
  const hovered = await background(rowsAt(page, "left").nth(0));
  const down = await background(rowsAt(page, "left").nth(1));
  expect(hovered, "悬停底色和按下底色一样，分不开").not.toBe(down);
  expect(down, "按下那一行没有底色").not.toBe(idle);

  // 折叠左栏（标签栏那颗最小化）：左当前那一份照样按下。
  await page.mouse.move(REST.x, REST.y);
  await expect(hoverList(page)).toBeHidden();
  await page.getByRole("button", { name: "最小化左边标签栏", exact: true }).click();
  await expect(page.locator('[data-tab-group="left"][data-tab-minimized]')).toBeVisible();
  await hoverRail(page, "正文");
  await expectPressed(mainOf(rowsAt(page, "left").nth(0)), false, "折叠着：左边后台那一份");
  await expectPressed(mainOf(rowsAt(page, "left").nth(1)), true, "折叠着：左边当前那一份");
  await expectPressed(mainOf(rowsAt(page, "right").nth(0)), true, "折叠着：右边那一份");
});

test("历史拖进浮窗（开着）→ 悬停「历史」：[浮窗] 那一行按下；最小化浮窗 → 不按下", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await railItem(page, "历史").click();
  await expect(chip(page, "left", "历史")).toHaveAttribute("aria-selected", "true");
  // 按住标签拖到左组那一块里松手（同 tabs-drag / float-page-alpha）：整页变浮窗。
  const from = (await chip(page, "left", "历史").boundingBox())!;
  const area = (await group(page, "left").boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 2, { steps: 2 });
  await page.mouse.move(area.x + area.width / 2, area.y + 200, { steps: 10 });
  await page.mouse.up();
  const win = page.locator("[data-float-window]");
  await expect(win).toHaveCount(1);
  await expect(win.locator('[data-float-page-kind="history"]')).toBeVisible();
  await expect(chip(page, "left", "历史")).toHaveCount(0);

  await hoverRail(page, "历史");
  await expect(rowsAt(page, "float")).toHaveCount(1);
  await expectPressed(mainOf(rowsAt(page, "float").nth(0)), true, "开着的浮窗里那一页");

  await page.mouse.move(REST.x, REST.y);
  await expect(hoverList(page)).toBeHidden();
  await win.getByRole("button", { name: "最小化", exact: true }).click();
  await expect(win.locator('[data-float-page-kind="history"]')).toBeHidden();
  await hoverRail(page, "历史");
  await expect(rowsAt(page, "float")).toHaveCount(1);
  await expectPressed(mainOf(rowsAt(page, "float").nth(0)), false, "最小化了的浮窗里那一页");
});

test("参考资料侧栏点已经开着的「小说设定」：不弹小列表、直接切过去、不另开（「补 2」），截一张", async ({ page, world }) => {
  test.setTimeout(120_000);
  await post(world, "/materials", { id: "01M5HS0000000000000000M3XS", position: 2, title: "小说设定", useWhen: "写设定时", body: "世界观的几条总规矩。" });
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  // 参考资料没开：点图标栏新开列表页；侧栏点「小说设定」落上去，再点「唐代巡夜职掌摘录」开第二个。
  await railItem(page, "参考资料").click();
  await listColumn(page).getByText("小说设定", { exact: true }).click();
  await expect(activeTab(page, "left")).toHaveAccessibleName(/小说设定/);
  await listColumn(page).getByText("唐代巡夜职掌摘录", { exact: true }).click();
  await expect(activeTab(page, "left")).toHaveAccessibleName(/唐代巡夜职掌摘录/);
  const before = await names(page, "left");
  // 再点「小说设定」：它开着——直接切过去，不弹那张选择的列表、不另开。
  await listColumn(page).getByText("小说设定", { exact: true }).click();
  await expect(activeTab(page, "left")).toHaveAccessibleName(/小说设定/);
  await expect(page.locator("[data-open-copy]"), "点到已经开着的不该弹出开着的那几行").toHaveCount(0);
  await expect.poll(() => names(page, "left")).toEqual(before);
  await page.mouse.move(REST.x, REST.y);
  await shoot(page, "2-1440x900-参考资料侧栏点开着的小说设定.png");
});
