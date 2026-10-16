import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 胶囊条空着的时候（作者 2026-10-16：「没有待审阅提议或者没有进对话的时候，右上角那个胶囊条就显示类似目前无待处理啊之类的」）。真包、真后端、真浏览器，
 * AI 真提（`proposeToolRounds` 走 `/agent/chat`），不拦网络。
 *
 * 1. 一本没有对话的书打开：三页的胶囊条那一段都是一行淡字「目前无待处理」——不铺底、不描胶囊边、没有按钮、鼠标不变手形（量算出来的样式）。
 * 2. AI 提一条、进那段对话：变成「待处理 1 条」+ 进入钮；「目前无待处理」那一行没了。两种一眼分得开：那一种描边，这一种的字更淡（亮度比它高）。
 * 3. 进入 → 采纳 → 退出：回到「目前无待处理」。
 *
 * 截图 `.tmp/live-capsule-empty/`。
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
const SHOTS = resolve(HERE, "../../.tmp/live-capsule-empty");
const CLEAR = "rgba(0, 0, 0, 0)";

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const bar = (page: Page) => page.locator("[data-live-bar]");
const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });

/** 浏览器算出来的那几样：字、字色、光标、边框、底色，胶囊条那一段的底色，里面有几颗按钮。 */
async function lookOf(text: Locator) {
  return text.evaluate((element) => {
    const own = getComputedStyle(element);
    const holder = element.closest("[data-live-bar]") as HTMLElement;
    return {
      text: element.textContent,
      color: own.color,
      cursor: own.cursor,
      // 边框宽：Tailwind 的 preflight 给所有元素铺了 `border: 0 solid`，问样式永远是 solid，问宽才知道描没描边。
      border: own.borderTopWidth,
      background: own.backgroundColor,
      barBackground: getComputedStyle(holder).backgroundColor,
      buttons: holder.querySelectorAll("button").length,
    };
  });
}

/** `rgb(r, g, b)` 的相对亮度（WCAG 那一条算法）：越大越淡。 */
function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number).map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function itemStatus(page: Page, world: World, itemId: string): Promise<string | undefined> {
  const response = await page.request.get(`${world.baseURL}/api/change-items`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { id: string; status: string }[]).find((one) => one.id === itemId)?.status;
}

test("胶囊条空着时是一行「目前无待处理」：没有对话的书三页都是 → AI 提一条变成「待处理 1 条」+ 进入 → 采纳完退出回到「目前无待处理」", async ({
  page,
  world,
}) => {
  test.setTimeout(180_000);
  await page.goto("/");

  // —— 1. 一本没有对话的书：三页的胶囊条那一段都是那一行淡字，不铺底、不描边、没有按钮、鼠标不变手形 ——
  let empty: Awaited<ReturnType<typeof lookOf>> | null = null;
  for (const surface of ["创作", "故事计划", "世界观"] as const) {
    await page.getByRole("button", { name: surface, exact: true }).click();
    await expect(bar(page)).toHaveAttribute("data-live-bar", "none");
    // 变异点：空着时照旧什么都不画。
    await expect(bar(page)).toHaveText("目前无待处理");
    empty = await lookOf(bar(page).locator("[data-live-empty]"));
    expect(empty).toMatchObject({ text: "目前无待处理", cursor: "default", border: "0px", background: CLEAR, barBackground: CLEAR, buttons: 0 });
  }
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await shoot(page, "1-no-conversation.png");

  // —— 2. AI 真提一条，进那段对话：「待处理 1 条」+ 进入钮，那一行没了；那一种描边、字更深 ——
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-capsule-empty",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_text_change",
          args: { chapter_id: "c3", action: "replace_exact", exact_text: "被潮气浸透一角", new_text: "被雨气浸透了半边", rationale: "胶囊条" },
        },
      ],
    ],
  });
  await page.reload();
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(bar(page).locator("[data-live-pending]")).toHaveText("待处理 1 条", { timeout: 60_000 });
  await expect(bar(page)).toHaveAttribute("data-live-bar", "invite");
  await expect(bar(page).locator("[data-live-empty]")).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "进入 live mode" })).toBeVisible();
  const invite = await bar(page)
    .locator("[data-live-invite]")
    .evaluate((element) => ({ border: getComputedStyle(element).borderTopWidth }));
  const pendingColor = await bar(page).locator("[data-live-pending]").evaluate((element) => getComputedStyle(element).color);
  expect(invite.border).toBe("1px");
  expect(luminance(empty!.color)).toBeGreaterThan(luminance(pendingColor));
  await shoot(page, "2-pending.png");

  // —— 3. 进入 → 采纳 → 退出：回到「目前无待处理」 ——
  await bar(page).getByRole("button", { name: "进入 live mode" }).click();
  await expect(capsule(page)).toBeVisible();
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => itemStatus(page, world, itemId), { timeout: 15_000 }).toBe("adopted");
  await capsule(page).getByRole("button", { name: "退出 live mode", exact: true }).click();
  await expect(capsule(page)).toHaveCount(0);
  await expect(bar(page)).toHaveAttribute("data-live-bar", "none");
  await expect(bar(page)).toHaveText("目前无待处理");
  await expect(bar(page).getByRole("button", { name: "进入 live mode" })).toHaveCount(0);
  await shoot(page, "3-after-exit.png");
});
