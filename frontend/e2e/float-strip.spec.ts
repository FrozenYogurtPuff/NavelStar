import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { openFloatList } from "./lib/floatList";
import { railItem, sidebarToggle } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  浮窗里那一页收起它那一栏时也留一条竖条（单子 order-float-strip，SIDEBARSTRIP 延后的那一条；`variants/LeftRail.tsx` 的 `ListColumnInFloat`、`tabs/FloatListToggle.tsx`）。
  真浏览器、真后端、样书。整页那一种才有：正文拖进浮窗是那一章的章卡（卡片目录，CONTROL 11-21 认的前提更正），所以「一章一颗」用大纲问。

  - 大纲拖成浮窗、单编第 3 章、收起那一栏：竖条 44 宽、和浮窗那一页一样高、贴着左边；一章一颗、第 3 章亮；最上面「显示列表」，标签条上那一颗不在。点第 5 章浮窗里那一页换过去，
    主界面那一组那一章、列表栏都不动；「显示列表」那一栏回来、还是第 5 章；再收起、最小化再还原、刷新再开：照旧收着。
  - 设定卡总览拖成浮窗、主界面那一组也新开一个设定卡、侧栏也收着：先点主界面那一组（会话跟着它），再点浮窗竖条里一张卡——开在浮窗那一页上，主界面那一页、那一条竖条都不动
    （刀「点浮窗竖条动了主界面」）。
  - 最窄那一档（220）：竖条 + 页面量出来，写 `.tmp/float-strip/narrow.json`（报告第 2 节）。
  截图（1440×900）：浮窗里大纲收着、设定卡收着（`.tmp/float-strip/shots/`；交活时拷进 worker-out/float-strip/）。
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
/** 截图、量出来的数先落在这棵树的 `.tmp/`（刀那棵树跑同一份不盖掉交上去的那几份），交活时拷进 worker-out。 */
const OUT = resolve(HERE, "../../.tmp/float-strip");

type Side = "left" | "right";
const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const bar = (page: Page, side: Side): Locator => page.locator(`[data-tab-bar="${side}"]`);
const chip = (page: Page, side: Side, name: string | RegExp): Locator => bar(page, side).getByRole("tab", { name, exact: typeof name === "string" });
const selectedChip = (page: Page, side: Side): Locator => bar(page, side).locator('[role="tab"][aria-selected="true"]');
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");
const mainStrip = (page: Page): Locator => page.locator("[data-list-strip]");
const floats = (page: Page): Locator => page.locator("[data-float-window]");
const floatStrip = (win: Locator): Locator => win.locator("[data-float-list-strip]");
const tabStrip = (win: Locator): Locator => win.locator("[data-float-tabstrip]");
const currentOf = (strip: Locator): Locator => strip.locator('[data-strip-item][aria-current="true"]');
const box = async (locator: Locator) => (await locator.boundingBox())!;
/** 竖条里亮着的那一颗是谁（一颗都不亮是 `null`）。 */
const currentKey = async (strip: Locator): Promise<string | null> => ((await currentOf(strip).count()) === 0 ? null : currentOf(strip).getAttribute("data-strip-item"));

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const at = await box(locator);
  return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
}

/** 按住标签拖到那一组正中松手：整页变成浮窗（同 `tabs-drag.spec.ts`）。 */
async function floatOut(page: Page, name: string): Promise<Locator> {
  const from = await center(chip(page, "left", name));
  const groupBox = await box(group(page, "left"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y + 2, { steps: 2 });
  await page.mouse.move(groupBox.x + groupBox.width / 2, groupBox.y + groupBox.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(floats(page)).toHaveCount(1);
  return floats(page).first();
}

/** 浮窗列表里那一扇（只有一扇）点出来：最小化的、刷新后读回来的（一律最小化）摆回眼前。 */
async function revealFromLauncher(page: Page): Promise<void> {
  const list = await openFloatList(page);
  await list.locator("[data-float-row-main]").first().click();
  await expect(floats(page).first()).toBeVisible();
}

async function shoot(page: Page, name: string): Promise<void> {
  const shots = resolve(OUT, "shots");
  await mkdir(shots, { recursive: true });
  // 鼠标停在协作栏那一片空白（~~720, 30~~ 是图标栏「时序图」，悬停弹出「新建页面」那张列表、进了截图），等悬停出来的列表都收了。
  await page.mouse.move(1250, 400);
  await expect(page.locator("[data-rail-tabs]")).toBeHidden();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.screenshot({ path: resolve(shots, name), animations: "disabled" });
}

/** 竖条贴着浮窗那一页左边、44 宽、和那一页一样高；页面那一块从竖条右边起、占满剩下的。 */
async function expectStripLayout(win: Locator): Promise<void> {
  const strip = await box(floatStrip(win));
  const panel = await box(win.locator("[data-float-page]"));
  expect(strip.width).toBe(44);
  expect(Math.abs(strip.x - panel.x)).toBeLessThan(0.5);
  expect(Math.abs(strip.y - panel.y)).toBeLessThan(0.5);
  expect(Math.abs(strip.height - panel.height)).toBeLessThan(0.5);
}

test("大纲拖成浮窗、收起那一栏：竖条一章一颗、当前那一章亮；点一章浮窗里换过去、主界面不动；展开回来照旧；最小化再还原、刷新再开照旧收着", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await railItem(page, "大纲").click();
  await expect(chip(page, "left", "大纲")).toHaveAttribute("aria-selected", "true");
  const win = await floatOut(page, "大纲");
  await expect(win.locator('[data-float-page-kind="volumes"]')).toBeVisible();
  // 刚拖出来那一栏开着：在浮窗里头左边，标签条上是「收起列表」。
  await expect(win.locator("[data-float-page-list] aside[aria-label='卷与章']")).toBeVisible();
  await win.getByRole("button", { name: "展开第3章全屏编辑" }).click();
  await expect(win.getByRole("button", { name: "退出第3章全屏编辑" })).toBeVisible();

  // 点回主界面那一组（会话跟着它）：后面点浮窗竖条那一下要自己把会话换过去。
  const mainName = (await selectedChip(page, "left").getAttribute("aria-label"))!;
  await selectedChip(page, "left").click();
  const mainHeading = (await group(page, "left").getByRole("heading", { level: 1 }).first().textContent())!;

  await tabStrip(win).getByRole("button", { name: "收起列表" }).click();
  const strip = floatStrip(win);
  await expect(strip).toBeVisible();
  await expect(strip).toHaveAttribute("aria-label", "列表：卷与章");
  await expect(win.locator("[data-float-page-list]")).toHaveCount(0);
  await expect(tabStrip(win).locator("[data-float-list-toggle]")).toHaveCount(0);
  await expect(strip.locator("[data-float-list-toggle]")).toHaveAttribute("aria-label", "显示列表");
  await expectStripLayout(win);
  await expect(strip.locator("[data-strip-item]")).toHaveCount(8);
  await expect(strip.locator("[data-strip-break]")).toHaveCount(1);
  await expect(strip.locator("[data-strip-item] > span:last-child")).toHaveText(["1", "2", "3", "4", "5", "6", "7", "8"]);
  await expect(currentOf(strip)).toHaveAttribute("title", /^第3章 /);
  // 主界面那一条：侧栏展开着，没有竖条；列表栏还是左组那一页的章树。
  await expect(mainStrip(page)).toHaveCount(0);
  await expect(listColumn(page).getByText("作品结构", { exact: true })).toBeVisible();
  await shoot(page, "1-1440x900-浮窗里大纲收着.png");

  // 悬停看全名，点第 5 章：浮窗里那一页换过去，主界面那一组那一章不动。
  const five = strip.locator("[data-strip-item]").nth(4);
  await expect(five).toHaveAttribute("title", /^第5章 /);
  await five.click();
  await expect(win.getByRole("button", { name: "退出第5章全屏编辑" })).toBeVisible();
  await expect(currentOf(strip)).toHaveAttribute("title", /^第5章 /);
  await expect(selectedChip(page, "left")).toHaveAttribute("aria-label", mainName);
  await expect(group(page, "left").getByRole("heading", { level: 1 }).first()).toHaveText(mainHeading);
  await expect(listColumn(page).getByText("作品结构", { exact: true })).toBeVisible();

  // 「显示列表」：那一栏回来、还是第 5 章；标签条上又是「收起列表」。
  await strip.locator("[data-float-list-toggle]").click();
  await expect(strip).toHaveCount(0);
  await expect(win.locator("[data-float-page-list] aside[aria-label='卷与章']")).toBeVisible();
  await expect(win.getByRole("button", { name: "退出第5章全屏编辑" })).toBeVisible();
  await expect(tabStrip(win).getByRole("button", { name: "收起列表" })).toBeVisible();

  // 再收起；最小化、从浮窗列表里还原：照旧收着、还是第 5 章亮。
  await tabStrip(win).getByRole("button", { name: "收起列表" }).click();
  await expect(strip).toBeVisible();
  await tabStrip(win).getByRole("button", { name: "最小化" }).click();
  await expect(win).toBeHidden();
  await revealFromLauncher(page);
  await expect(strip).toBeVisible();
  await expect(currentOf(strip)).toHaveAttribute("title", /^第5章 /);
  await expectStripLayout(win);

  // 刷新（关掉再开）：读回来的浮窗一律最小化，还原出来照旧收着（单编不记，回到总览，一颗都不亮）。
  await page.reload();
  await expect(railItem(page, "大纲")).toBeVisible();
  await revealFromLauncher(page);
  const again = floats(page).first();
  await expect(floatStrip(again)).toBeVisible();
  await expect(again.locator("[data-float-page-list]")).toHaveCount(0);
  await expect(floatStrip(again).locator("[data-strip-item]")).toHaveCount(8);
  await expectStripLayout(again);
});

test("设定卡总览拖成浮窗、主界面也开着设定卡、侧栏也收着：点浮窗竖条里一张卡开在浮窗那一页上，主界面那一页和那一条竖条都不动", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await railItem(page, "设定卡").click();
  await expect(chip(page, "left", "设定卡")).toHaveAttribute("aria-selected", "true");
  const win = await floatOut(page, "设定卡");
  await expect(win.locator('[data-float-page-kind="setting"]')).toBeVisible();
  // 主界面那一组也新开一个设定卡（左组 [+]「设定卡」；~~图标栏点了新开~~——作者 11-21 起设定卡开着（浮窗里那一页）就切过去，单子 order-copies-active「补」），侧栏收起。
  await page.locator('[data-tab-new="left"]').click();
  await page.locator('[data-tab-new-menu="left"]').getByRole("menuitem", { name: "设定卡", exact: true }).click();
  await expect(chip(page, "left", "设定卡")).toHaveAttribute("aria-selected", "true");
  await sidebarToggle(page, "collapse").click();
  await expect(mainStrip(page)).toHaveAttribute("aria-label", "侧栏：设定卡");
  await tabStrip(win).getByRole("button", { name: "收起列表" }).click();
  const strip = floatStrip(win);
  await expect(strip).toHaveAttribute("aria-label", "列表：设定卡");
  await expectStripLayout(win);
  // 两条各是各的：同一份条目（同一种页、都在总览「卡片」那一段），各在各的地方。
  const mainKeys = await mainStrip(page).locator("[data-strip-item]").evaluateAll((all) => all.map((one) => one.getAttribute("data-strip-item")));
  const floatKeys = await strip.locator("[data-strip-item]").evaluateAll((all) => all.map((one) => one.getAttribute("data-strip-item")));
  expect(floatKeys).toEqual(mainKeys);
  await shoot(page, "2-1440x900-浮窗里设定卡收着.png");

  // 点回主界面那一组（会话跟着它）。
  await selectedChip(page, "left").click();
  const mainCurrent = await currentKey(mainStrip(page));
  const floatCurrent = await currentKey(strip);
  const key = floatKeys.find((one) => one !== null && one.startsWith("concept:") && one !== mainCurrent && one !== floatCurrent)!;
  expect(key).toBeTruthy();
  const target = strip.locator(`[data-strip-item="${key}"]`);
  const title = (await target.getAttribute("aria-label"))!;

  await target.click();
  await expect(target).toHaveAttribute("aria-current", "true");
  await expect(tabStrip(win).getByRole("tab", { name: title, exact: true })).toBeVisible();
  // 主界面：那一组当前还是「设定卡」总览、竖条亮着的还是原来那一颗、条目一颗没变。
  await expect(selectedChip(page, "left")).toHaveAttribute("aria-label", "设定卡");
  if (mainCurrent === null) await expect(currentOf(mainStrip(page))).toHaveCount(0);
  else await expect(currentOf(mainStrip(page))).toHaveAttribute("data-strip-item", mainCurrent);
  await expect
    .poll(() => mainStrip(page).locator("[data-strip-item]").evaluateAll((all) => all.map((one) => one.getAttribute("data-strip-item"))))
    .toEqual(mainKeys);
});

test("最窄那一档（220 宽）：竖条 44 从浮窗那一页里扣，量页面还剩多宽、挤没挤糊，和开着那一栏、整栏不画两样比（写进报告）", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  const rows: Record<string, unknown>[] = [];
  for (const name of ["大纲", "设定卡"] as const) {
    await railItem(page, name).click();
    await expect(chip(page, "left", name)).toHaveAttribute("aria-selected", "true");
    const win = await floatOut(page, name);
    // 窗口拉到最窄：从右沿往左拖到底。
    const frame = await box(win);
    const edge = win.locator('[data-float-resize="right"]');
    const handle = await center(edge);
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x - frame.width, handle.y, { steps: 12 });
    await page.mouse.up();
    await expect.poll(async () => (await box(win)).width).toBe(220);
    for (const state of ["open", "strip"] as const) {
      if (state === "strip") await tabStrip(win).getByRole("button", { name: "收起列表" }).click();
      await expect(win.locator(state === "open" ? "[data-float-page-list]" : "[data-float-list-strip]")).toBeVisible();
      // 等两帧：量宽、挤没挤糊那一层（`ResizeObserver`）跟上这一下。
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      rows.push({
        view: name,
        state,
        ...(await win.evaluate((root) => {
          const panel = root.querySelector<HTMLElement>("[data-float-page]")!;
          const side = root.querySelector<HTMLElement>("[data-float-page-list], [data-float-list-strip]");
          const body = side?.nextElementSibling as HTMLElement | null;
          const squeezed = root.querySelector("[data-squeezed]");
          // 页面那一块里横着溢出去的：比自己那一格宽、又不是本来就横着滚的那几格。
          const spill = body === null ? 0 : Math.max(0, ...[...body.querySelectorAll<HTMLElement>("*")].map((one) => one.getBoundingClientRect().right - body.getBoundingClientRect().right));
          return {
            window: root.getBoundingClientRect().width,
            panel: panel.getBoundingClientRect().width,
            side: side === null ? 0 : side.getBoundingClientRect().width,
            page: body === null ? 0 : body.getBoundingClientRect().width,
            squeezed: squeezed !== null,
            spillPx: Math.round(spill),
          };
        })),
      });
      if (state === "strip") {
        await shoot(page, `narrow-220-${name}-收着.png`);
        await expect(floatStrip(win).locator("[data-strip-item]").first()).toBeVisible();
      }
    }
    await tabStrip(win).getByRole("button", { name: "关闭窗口" }).click();
    await expect(floats(page)).toHaveCount(0);
  }
  await mkdir(OUT, { recursive: true });
  await writeFile(resolve(OUT, "narrow.json"), JSON.stringify(rows, null, 2));
  // 竖条那一档：页面 = 那一页 − 44（边线在竖条里）。
  for (const row of rows.filter((one) => one.state === "strip")) expect(Math.round((row.panel as number) - (row.page as number))).toBe(44);
});
