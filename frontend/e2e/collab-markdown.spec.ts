import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { startEchoWorld, type World } from "./lib/world";
import { openFloatList } from "./lib/floatList";

/**
 * 协作记录里的 markdown 补全（作者 2026-10-02：「协作中markdown格式，支持渲染表格，支持四级小标题等」），在真浏览器里量
 * 单元测试量不出来的那几样：
 *
 * - **侧栏拖到最窄（260）时，6 列表格在自己的容器里横着滚**：表格那一层 `scrollWidth > clientWidth`，页面
 *   `document.scrollingElement` 不横滚；往上每一层会滚的也都不横滚（只有表格自己那一层滚，不是整条对话跟着横滚）。正常宽度
 *   同样量一遍。
 * - **协作栏换到中间、那一格窄（288）时同样只在表格容器里横滚**：协作那一格的另一个挂载处，外面那几层的宽由窗口减两边算，
 *   不是侧栏那个定数——要是表格撑得动谁，在这里最先撑出来。
 * - **1–4 级标题看得出层次**：真排版出来的字号 / 字重一级比一级弱，4 级不比正文小、比正文粗；5、6 级和 4 级同一档。
 *
 * AI 的回答走现成的回声模型（`startEchoWorld`：后端是 `backend/e2e_fixture.py` 的 `echo-server`，每一轮回「收到：<那一句>
 * （这一轮钉在哪）」）——作者那句话就是一段 markdown，回声回来的那一段过渲染。作者自己那句照旧原样（不过 markdown），两段同一份
 * 字正好对照着看。没有 `page.route`，没有拦网络。
 *
 * 截图 `.tmp/collab-markdown/`：侧栏正常宽、最窄、浮窗半透明压在表格上。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startEchoWorld();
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

// 截图按 2 倍像素拍：侧栏里 12px 的表格边框在 1 倍图上糊成一片，看不出浮窗底子上清不清楚。只影响截图，不影响量的 CSS 像素。
test.use({ deviceScaleFactor: 2 });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/collab-markdown");

/**
 * 照协作记录里真实回答的结构造的一段（字是编的）：`###` 下面 `####` 小标题，`*` 列表套 `  *` 子列表，一张 6 列对齐、格子里有
 * 粗体的表。第一行是一句话：回声模型在前面加「收到：」，标题要是在第一行就成了「收到：### …」。最后一行也是一句话：后缀
 * 「（这一轮钉在整本书上）」接在它后面，不落进表格那一行。
 */
const ANSWER = [
  "照这个样子回我：",
  "",
  "### 方案比较",
  "",
  "#### 第一种：从渡口写起",
  "",
  "* **方案A**：让守灯人先在渡口听见钟声。",
  "  * *理由*：开场就有声音，读者先被拉住。",
  "  * *代价*：渡口那一场要另写~~两页~~三页。",
  "* **方案B**：从值班簿写起。",
  "  * *理由*：簿子上的字迹能埋下后面的线索。",
  "",
  "#### 第二种：列个表比一比",
  "",
  "| 方案 | 起点 | 节奏 | 篇幅 | 风险 | 备注 |",
  "| :--- | :---: | ---: | --- | :--- | :--- |",
  "| **A** | 渡口 | 快 | 约两千字 | **钟声**太早 | 可以<br>再议 |",
  "| **B** | 灯塔 | 慢 | 约三千字 | 线索太散 | 先放着 |",
  "",
  "按表里的先后来。",
].join("\n");

const LADDER = [
  "六级标题排一遍：",
  "",
  "# 一级标题",
  "## 二级标题",
  "### 三级标题",
  "#### 四级标题",
  "##### 五级标题",
  "###### 六级标题",
  "",
  "标题下面的一句正文。",
].join("\n");

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到这个元素（不在屏幕上？）");
  return found;
}

const center = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

async function drag(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2);
  await page.mouse.move(to.x, to.y);
  await page.mouse.up();
}

function sidebar(page: Page): Locator {
  return page.getByRole("complementary", { name: "统一侧边栏" });
}

async function send(page: Page, box: Locator, question: string): Promise<void> {
  await box.fill(question);
  await page.getByRole("button", { name: "发送" }).click();
}

async function stored(page: Page): Promise<{ rightWidth?: number }> {
  return page.evaluate(() => JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") ?? "{}"));
}

/**
 * 量表格那一层和它外面：表格容器横向放不放得下、页面横不横滚、往上每一层**会滚的**（`overflow-x` 不是 `visible` / `clip`）有没有
 * 横向放不下的。回来的是几句读得懂的话，断言时原样印出来。
 */
async function measure(page: Page) {
  return sidebar(page)
    .getByRole("table")
    .evaluate((table) => {
      const box = table.parentElement as HTMLElement;
      const root = document.scrollingElement as HTMLElement;
      const scrollers: string[] = [];
      for (let at = box.parentElement; at !== null; at = at.parentElement) {
        const overflowX = getComputedStyle(at).overflowX;
        if (overflowX === "visible" || overflowX === "clip") continue;
        if (at.scrollWidth > at.clientWidth) {
          scrollers.push(`${at.tagName.toLowerCase()}.${at.className.slice(0, 40)} ${at.scrollWidth}/${at.clientWidth}`);
        }
      }
      return {
        table: { scroll: box.scrollWidth, client: box.clientWidth, overflowX: getComputedStyle(box).overflowX },
        page: { scroll: root.scrollWidth, client: root.clientWidth },
        scrollers,
      };
    });
}

async function expectTableScrollsAlone(page: Page): Promise<void> {
  const seen = await measure(page);
  // 表格比它的容器宽，而且容器自己会滚。
  expect(seen.table.overflowX, JSON.stringify(seen)).toBe("auto");
  expect(seen.table.scroll, JSON.stringify(seen)).toBeGreaterThan(seen.table.client);
  // 页面不横滚。
  expect(seen.page.scroll, JSON.stringify(seen)).toBeLessThanOrEqual(seen.page.client);
  // 外面那几层会滚的也不横滚：横着滚的只有表格自己那一层。
  expect(seen.scrollers, JSON.stringify(seen)).toEqual([]);
}

/** 按住线的上四分之一处往右拖 `dx`（正中是交换按钮）。往右拖右栏变窄。 */
async function dragLine(page: Page, dx: number) {
  const found = await page.getByRole("separator", { name: "调整右侧栏宽度" }).boundingBox();
  if (found === null) throw new Error("量不到右栏那条线");
  const x = found.x + found.width / 2;
  const y = found.y + found.height / 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y);
  await page.mouse.move(x + dx, y);
  await page.mouse.up();
}

/** 把回答最后那一句滚到对话那一格的底边：表格整张在眼前，上面接着小标题和列表。 */
async function showAnswerEnd(page: Page): Promise<void> {
  await sidebar(page)
    .getByText(/^按表里的先后来。/)
    .evaluate((node) => node.scrollIntoView({ block: "end" }));
}

async function shoot(page: Page, name: string): Promise<void> {
  await page.mouse.move(2, 2);
  await sidebar(page).screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("协作回答里的 6 列表格：侧栏正常宽和拖到最窄时都只在自己的容器里横滚；1–4 级标题一级一档", async ({ page }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await expect(sidebar(page)).toBeVisible();
  await sidebar(page).getByRole("button", { name: "＋ 新对话" }).click();
  const composer = page.getByRole("textbox", { name: "对这本书说点什么" });

  // 标题那一轮先发：截图里留表格那一轮在最底下。
  await send(page, composer, LADDER);
  await expect(sidebar(page).getByRole("heading", { name: "四级标题", exact: true })).toBeVisible();
  const tier = (name: string) =>
    sidebar(page)
      .getByRole("heading", { name, exact: true })
      .evaluate((node) => {
        const style = getComputedStyle(node);
        return { size: Number.parseFloat(style.fontSize), weight: Number(style.fontWeight) };
      });
  const tiers = [];
  for (const name of ["一级标题", "二级标题", "三级标题", "四级标题", "五级标题", "六级标题"]) tiers.push(await tier(name));
  const body = await sidebar(page)
    .getByText(/^标题下面的一句正文。/)
    .evaluate((node) => {
      const style = getComputedStyle(node);
      return { size: Number.parseFloat(style.fontSize), weight: Number(style.fontWeight) };
    });
  const said = JSON.stringify({ tiers, body });
  // 1→4 一级比一级弱：字号小一档，或者字号一样、字重轻一档。
  for (let level = 0; level < 3; level += 1) {
    const [upper, lower] = [tiers[level], tiers[level + 1]];
    expect(upper.size > lower.size || (upper.size === lower.size && upper.weight > lower.weight), said).toBe(true);
  }
  // 4 级不比正文小、比正文粗；5、6 级和 4 级同一档。
  expect(tiers[3].size, said).toBeGreaterThanOrEqual(body.size);
  expect(tiers[3].weight, said).toBeGreaterThan(body.weight);
  expect(tiers[4], said).toEqual(tiers[3]);
  expect(tiers[5], said).toEqual(tiers[3]);

  await sidebar(page).getByRole("heading", { name: "一级标题", exact: true }).scrollIntoViewIfNeeded();
  await shoot(page, "0-heading-ladder.png");

  await send(page, composer, ANSWER);
  const table = sidebar(page).getByRole("table");
  await expect(table).toBeVisible();
  // 回声那一段真的过了渲染：`####` 是标题，子列表套在「方案A」那一项里，表头 6 格。
  await expect(sidebar(page).getByRole("heading", { name: "第一种：从渡口写起", exact: true })).toBeVisible();
  await expect(sidebar(page).getByRole("listitem").filter({ hasText: "方案A" }).getByRole("listitem")).toHaveCount(2);
  await expect(table.getByRole("columnheader")).toHaveCount(6);

  // 正常宽（316）。
  expect((await stored(page)).rightWidth ?? 316).toBe(316);
  await expectTableScrollsAlone(page);
  await showAnswerEnd(page);
  await shoot(page, "1-sidebar-normal.png");

  // 拖到最窄：右栏下限 260（`appearance.ts` 的 `RIGHT_RANGE.min`）。
  await dragLine(page, 600);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(260);
  await expectTableScrollsAlone(page);
  await showAnswerEnd(page);
  await shoot(page, "2-sidebar-narrowest.png");

  // 浮窗半透明：开一个浮窗、透明度调到 50%，挪到侧栏上压住表格。
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  const win = page.locator("[data-float-window]");
  await expect(win).toHaveCount(1);
  const slider = win.getByRole("slider", { name: "透明度" });
  await slider.focus();
  await page.keyboard.press("Home");
  for (let step = 0; step < 8; step += 1) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "透明度 50%");
  /*
    窗口左边那一截是它自己的目录（`FloatSidebar`，约 200 宽），右边是空着的卡片那一格：把窗口挪到「目录落在中间那一格、卡片那一格
    盖住表格」，再拉大到把整张表压住——截出来的是表格隔着浮窗半透明的底子是什么样。
  */
  // 表格本身比侧栏宽（它在自己的容器里横滚），量的是屏幕上露出来的那一块：外面那一层容器。
  const under = await box(table.locator(".."));
  const strip = await box(win.locator("[data-float-drag]"));
  const at = await box(win);
  const target = { x: under.x - 240, y: under.y - 90 };
  await drag(page, center(strip), { x: center(strip).x + (target.x - at.x), y: center(strip).y + (target.y - at.y) });
  const corner = await box(win.locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: 1430, y: under.y + under.height + 60 });
  const over = await box(win);
  expect(over.x, JSON.stringify({ over, under })).toBeLessThan(under.x);
  expect(over.x + over.width, JSON.stringify({ over, under })).toBeGreaterThan(under.x + under.width - 10);
  expect(over.y, JSON.stringify({ over, under })).toBeLessThan(under.y);
  expect(over.y + over.height, JSON.stringify({ over, under })).toBeGreaterThan(under.y + under.height);
  await page.mouse.move(2, 2);
  const left = Math.max(0, over.x - 40);
  await page.screenshot({
    path: resolve(SHOTS, "3-float-translucent-over-table.png"),
    animations: "disabled",
    clip: { x: left, y: Math.max(0, over.y - 260), width: 1440 - left, height: 900 - Math.max(0, over.y - 260) },
  });
});

test("协作栏换到中间、那一格只有 288 宽：表格照样只在自己的容器里横滚，页面和外面各层不横滚", async ({ page }) => {
  // 窗口 ~~1100~~ 1176、换过位置、右边那一格 580：中间的协作栏 1176 − 68（图标栏）− 240（左栏）− 580 = 288，比它的最小可显示宽度（260）宽，不糊。
  // （作者 11-14 批的左侧导航：最左边多了 68 宽的图标栏、左栏缺省 232 → 240，窗口跟着宽 76。）
  await page.setViewportSize({ width: 1176, height: 900 });
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ panesSwapped: true, rightWidthSwapped: 580 }));
  });
  await page.goto("/");
  await sidebar(page).getByRole("button", { name: "＋ 新对话" }).click();
  await send(page, page.getByRole("textbox", { name: "对这本书说点什么" }), ANSWER);
  await expect(sidebar(page).getByRole("table")).toBeVisible();
  expect(Math.round((await box(sidebar(page))).width)).toBe(288);
  await expectTableScrollsAlone(page);
});
