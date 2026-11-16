import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 悬停「撤销这一处」时指着的那一处加深一档（作者 10-17：「移动到 diff 上，提示撤销这一处时，需要将 hover 的部分也高亮（红的更红、绿的更绿，也就是颜色
 * 更亮一些）以标明正在指向的部分」）。
 *
 * 真包、真后端、真浏览器，AI 真提（`proposeToolRounds` 走 `/agent/chat`），不拦网络（README 第 1 条）。问的是**真浏览器算出来的底色**
 * （`getComputedStyle(...).backgroundColor`），不只问挂没挂记号：记号挂上了、那一条规则没压过去，屏幕上照旧是原来那一色。
 *
 * 1. 正文预览（第三章「手里那封未拆的信已经被潮气浸透一角」→「撕开」「半边」两处，各是红绿混的一处）：
 *    - 移到「撕开」上、气泡出来：「未拆」「撕开」两截都比悬停前深（红的更红、绿的更绿），「一角」「半边」一个色不变；
 *    - 移到气泡上：照旧深着（等过气泡收起那 220ms）；移开、气泡收起：回到原来那一色；
 *    - 移到红的那一截（「一角」）上：深的是那一处，前一处回原样；
 *    - 显示新版（绿的压淡那一档）：「撕开」从淡那一档往上一档——比淡的深、比对照浅；「半边」照旧是淡那一档；移到气泡上照旧、移开回淡那一档。
 * 2. 设定卡「沈砚」的描述（能直接改的那一格，`EditableLiveDiff`）：「三」→「五」那一处红绿两截都深，另一处（新加的「旧事」）不变；移开回原样。
 *
 * 截图 `.tmp/hunk-hover/`。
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
const SHOTS = resolve(HERE, "../../.tmp/hunk-hover");

/** 对照那一档（`markClass`）、显示新版压淡那一档（`diffView.css`）。 */
const GREEN = "rgb(223, 240, 226)";
const RED = "rgb(246, 224, 224)";
const FAINT_GREEN = "rgba(223, 240, 226, 0.4)";

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });
const position = (page: Page) => capsule(page).locator("span.tabular-nums");
const picker = (page: Page) => page.getByRole("button", { name: /^diff 怎么看：/ });
const manuscript = (page: Page) => page.getByRole("article", { name: "正文预览" });
const cardCell = (page: Page) => page.locator("[data-live-card-text] [data-diff-edit]");
const bubble = (page: Page) => page.getByRole("tooltip");
const undoButton = (page: Page) => bubble(page).getByRole("button", { name: "撤销这一处" });
/** 一块里第几种（红 / 绿）、字是这一截的那一片。 */
const piece = (root: Locator, kind: "added" | "removed", text: string) => root.locator(`[data-diff="${kind}"]`).filter({ hasText: new RegExp(`^${text}$`) });

/** 真浏览器算出来的底色。 */
const bgOf = (mark: Locator) => mark.evaluate((element) => getComputedStyle(element).backgroundColor);

/**
 * 屏幕上真画出来的那一色：从这一片往外找到第一层不透明的底，再一层一层往里叠（半透明的底色叠在底下那一层上）。淡那几档是半透明的，只看那一串
 * `rgba` 比不出深浅。
 */
const paintOf = (mark: Locator) =>
  mark.evaluate((element) => {
    const parse = (value: string) => {
      const [r, g, b, a = 1] = (value.match(/\d+(\.\d+)?/g) ?? []).map(Number);
      return { r, g, b, a: value.startsWith("rgba") ? a : 1 };
    };
    const layers: { r: number; g: number; b: number; a: number }[] = [];
    for (let at: Element | null = element; at !== null; at = at.parentElement) {
      const layer = parse(getComputedStyle(at).backgroundColor);
      if (layer.a === 0) continue;
      layers.unshift(layer);
      if (layer.a === 1) break;
    }
    let paint = { r: 255, g: 255, b: 255 };
    for (const { r, g, b, a } of layers) paint = { r: r * a + paint.r * (1 - a), g: g * a + paint.g * (1 - a), b: b * a + paint.b * (1 - a) };
    return `rgb(${paint.r}, ${paint.g}, ${paint.b})`;
  });

/** `rgb(r, g, b)` 的相对亮度（WCAG 那一条算法）：越小越深。 */
function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number).map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 几片各自的底色（同时量，一拍里的样子）。 */
const bgsOf = (marks: readonly Locator[]) => Promise.all(marks.map(bgOf));

/**
 * 移到气泡上、等过气泡收起那一下（离开那几个字之后 220ms，`useHunkBubble` 的 `hideSoon`）：要是移到气泡上没接住，到这里气泡已经收了、颜色已经回去了。
 * 等的是一段比那一下长得多的时间，不是赌它什么时候到——这一段问的就是「过了那一下还在」。
 */
async function restOnBubble(page: Page) {
  await undoButton(page).hover();
  await page.waitForTimeout(800);
  await expect(undoButton(page)).toBeVisible();
}

/** 移开、等气泡收起。 */
async function moveAway(page: Page) {
  await page.mouse.move(4, 4);
  await expect(bubble(page)).toHaveCount(0);
}

const LABEL = { compare: "显示对照", new: "显示新版 +" } as const;

/** 点开胶囊条上那颗、选一档（`diff-view-modes.spec.ts` 同一个点法）。 */
async function choose(page: Page, view: keyof typeof LABEL) {
  await picker(page).click();
  const menu = page.getByRole("menu", { name: "diff 怎么看" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitemradio", { name: new RegExp(LABEL[view].replace("+", "\\+")) }).click();
  await expect(menu).toHaveCount(0);
  await expect(picker(page)).toHaveAccessibleName(`diff 怎么看：${LABEL[view]}`);
}

async function enterLive(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  await expect(position(page)).toHaveText("1/2");
}

/** 截图不挪鼠标（挪开气泡就收了）。 */
async function snap(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("悬停一处：气泡出着时那一处整处（红那一截和绿那一截）深一档，别处不变；移到气泡上照旧深，移开回原样；显示新版时从淡那一档往上一档；能改的设定卡那一格同样", async ({
  page,
  world,
}) => {
  test.setTimeout(180_000);
  await proposeToolRounds(world, {
    threadId: "e2e-hunk-hover",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_text_change",
          args: {
            chapter_id: "c3",
            action: "replace_exact",
            exact_text: "手里那封未拆的信已经被潮气浸透一角",
            new_text: "手里那封撕开的信已经被潮气浸透半边",
            rationale: "正文两处",
          },
        },
        {
          tool: "propose_card",
          args: {
            action: "set_description",
            id: "k1",
            at: "origin",
            title: null,
            card_type: null,
            description: "巡夜司夜官。五年前曾在北衙抄档，对外从不提起旧事。",
            exists_from: null,
            exists_until: null,
            rationale: "设定卡两处",
          },
        },
      ],
    ],
  });
  await enterLive(page);

  // —— 1/2 正文预览：能改的那一块，两处各是红绿混的一处 ——
  const article = manuscript(page);
  await expect(article).toHaveAttribute("contenteditable", "true");
  const torn = { removed: piece(article, "removed", "未拆"), added: piece(article, "added", "撕开") };
  const half = { removed: piece(article, "removed", "一角"), added: piece(article, "added", "半边") };
  const all = [torn.removed, torn.added, half.removed, half.added];
  for (const one of all) await expect(one).toHaveCount(1);
  // 两处是两个号（不是同一处）。
  expect(await torn.added.getAttribute("data-hunk")).toBe(await torn.removed.getAttribute("data-hunk"));
  expect(await half.added.getAttribute("data-hunk")).not.toBe(await torn.added.getAttribute("data-hunk"));
  expect(await bgsOf(all)).toEqual([RED, GREEN, RED, GREEN]);

  // —— 移到「撕开」上：气泡出来，「未拆」「撕开」两截都比悬停前深，旁边那一处不变 ——
  await torn.added.hover();
  await expect(undoButton(page)).toBeVisible();
  await expect.poll(() => bgOf(torn.added)).not.toBe(GREEN);
  const [tornRedHot, tornGreenHot, halfRedNow, halfGreenNow] = await bgsOf(all);
  expect(luminance(tornRedHot)).toBeLessThan(luminance(RED));
  expect(luminance(tornGreenHot)).toBeLessThan(luminance(GREEN));
  // 红的更红、绿的更绿：深下去的那一色还是那一种颜色（红那一截红分量最大，绿那一截绿分量最大）。
  const [r1, g1, b1] = (tornRedHot.match(/\d+/g) ?? []).map(Number);
  const [r2, g2, b2] = (tornGreenHot.match(/\d+/g) ?? []).map(Number);
  expect(r1).toBeGreaterThan(Math.max(g1, b1));
  expect(g2).toBeGreaterThan(Math.max(r2, b2));
  expect([halfRedNow, halfGreenNow]).toEqual([RED, GREEN]);
  await snap(page, "1-compare-hover.png");

  // —— 移到气泡上：照旧深着 ——
  await restOnBubble(page);
  expect(await bgsOf(all)).toEqual([tornRedHot, tornGreenHot, RED, GREEN]);

  // —— 移开、气泡收起：回到原来那一色 ——
  await moveAway(page);
  expect(await bgsOf(all)).toEqual([RED, GREEN, RED, GREEN]);

  // —— 移到红的那一截「一角」上：深的是这一处，前一处不动 ——
  await half.removed.hover();
  await expect(undoButton(page)).toBeVisible();
  await expect.poll(() => bgOf(half.removed)).not.toBe(RED);
  expect(await bgsOf(all)).toEqual([RED, GREEN, tornRedHot, tornGreenHot]);
  await moveAway(page);
  expect(await bgsOf(all)).toEqual([RED, GREEN, RED, GREEN]);

  // —— 显示新版：绿的压淡；悬停「撕开」从淡那一档往上一档（比淡的深、比对照浅），「半边」照旧是淡那一档 ——
  await choose(page, "new");
  await moveAway(page);
  await expect(torn.removed).toBeHidden();
  expect(await bgsOf([torn.added, half.added])).toEqual([FAINT_GREEN, FAINT_GREEN]);
  const faintPaint = await paintOf(torn.added);
  await torn.added.hover();
  await expect(undoButton(page)).toBeVisible();
  await expect.poll(() => bgOf(torn.added)).not.toBe(FAINT_GREEN);
  const faintHot = await bgOf(torn.added);
  const faintHotPaint = await paintOf(torn.added);
  expect(luminance(faintHotPaint)).toBeLessThan(luminance(faintPaint));
  expect(luminance(faintHotPaint)).toBeGreaterThan(luminance(GREEN));
  expect(await bgOf(half.added)).toBe(FAINT_GREEN);
  await snap(page, "2-new-hover.png");
  await restOnBubble(page);
  expect(await bgsOf([torn.added, half.added])).toEqual([faintHot, FAINT_GREEN]);
  await moveAway(page);
  expect(await bgsOf([torn.added, half.added])).toEqual([FAINT_GREEN, FAINT_GREEN]);
  await choose(page, "compare");

  // —— 2/2 设定卡描述（能直接改的那一格）：「三」→「五」那一处红绿两截都深，新加的「旧事」不变 ——
  await capsule(page).getByRole("button", { name: "下一处", exact: true }).click();
  await expect(position(page)).toHaveText("2/2");
  const cell = cardCell(page);
  await expect(cell).toHaveAttribute("contenteditable", "true");
  const five = { removed: piece(cell, "removed", "三"), added: piece(cell, "added", "五") };
  const story = piece(cell, "added", "旧事");
  const marks = [five.removed, five.added, story];
  for (const one of marks) await expect(one).toHaveCount(1);
  await moveAway(page);
  expect(await bgsOf(marks)).toEqual([RED, GREEN, GREEN]);
  await five.added.hover();
  await expect(undoButton(page)).toBeVisible();
  await expect.poll(() => bgOf(five.added)).not.toBe(GREEN);
  expect(await bgsOf(marks)).toEqual([tornRedHot, tornGreenHot, GREEN]);
  await snap(page, "3-card-hover.png");
  await restOnBubble(page);
  expect(await bgsOf(marks)).toEqual([tornRedHot, tornGreenHot, GREEN]);
  await moveAway(page);
  expect(await bgsOf(marks)).toEqual([RED, GREEN, GREEN]);
});
