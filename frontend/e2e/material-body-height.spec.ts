import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 参考资料正文那一框用满这一页的高度（通读清单 12-22 第 16 条，单子 UIPOLISH 3）。从前三处写死 `h-64`，窗口再高也是 256。
 *
 * 判据量的是**那一框**（不是外面那一层，外面那一层永远贴着窗口底）：
 * - 高窗口：框比 256 高，这一页刚好一屏、不滚（滚动层 `scrollHeight` ≤ `clientHeight`），卡的底（含脚注、底边留白）贴着滚动层的底；
 * - 普通文字、Markdown 画出来那一块、live 里红删绿增三种样子一样高；
 * - 矮窗口：框照 256，整页滚。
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

const MARKDOWN = ["## 青绫纸的来历", "", "| 时期 | 用途 |", "|---|---|", "| 前朝 | 宫中誊录 |", "", "- 潮后更显青"].join("\n");

async function send(page: Page, world: World, method: "PATCH", path: string, data: unknown) {
  const response = await page.request.fetch(`${world.baseURL}/api${path}`, { method, data });
  expect(response.ok(), `${method} ${path} → ${response.status()}`).toBe(true);
}

const main = (page: Page) => page.locator("[data-world-main]");

async function openMaterial(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "参考资料", exact: true }).click();
  await page.locator('[data-material-row="m1"]').click();
}

const heightOf = async (box: Locator) => (await box.boundingBox())?.height ?? -1;

/** 往外第一层会滚的那一层：一屏多高、内容多高、卡的底离它的底多远。 */
async function scrollerFit(page: Page) {
  return main(page).evaluate((section) => {
    let scroller: HTMLElement | null = section.parentElement;
    while (scroller !== null && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    if (scroller === null) throw new Error("找不到会滚的那一层");
    // 卡的底量装内容的那一层（按内容排高）+ 卡的下内边距：`data-world-main` 本身被网格拉到页底，量它永远贴底，说不出两样话。
    const inner = section.firstElementChild as HTMLElement;
    const pad = Number.parseFloat(getComputedStyle(section).paddingBottom) || 0;
    return {
      clientHeight: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
      gap: scroller.getBoundingClientRect().bottom - (inner.getBoundingClientRect().bottom + pad),
    };
  });
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
]) {
  test(`${viewport.width}×${viewport.height}：正文框占满剩下的高度，这一页不滚；普通文字和 Markdown 一样高`, async ({ page, world }) => {
    await page.setViewportSize(viewport);
    await openMaterial(page);
    const textarea = main(page).getByRole("textbox", { name: "参考资料正文" });
    await expect(textarea).toBeVisible();
    await expect.poll(() => heightOf(textarea)).toBeGreaterThan(300);
    const plain = await heightOf(textarea);
    const fit = await scrollerFit(page);
    expect(fit.scrollHeight, "这一页多出了滚动").toBeLessThanOrEqual(fit.clientHeight);
    expect(Math.abs(fit.gap), "卡的底没贴着这一页的底").toBeLessThanOrEqual(2);

    await send(page, world, "PATCH", "/materials/m1", { body: MARKDOWN });
    await page.reload();
    const shown = main(page).getByRole("document", { name: "参考资料正文" });
    await expect(shown).toBeVisible();
    await expect.poll(() => heightOf(shown)).toBe(plain);
    // 点「编辑」换回输入框：不跳。
    await main(page).getByRole("button", { name: "编辑参考资料正文" }).click();
    await expect(textarea).toBeFocused();
    expect(await heightOf(textarea)).toBe(plain);
  });
}

test("矮窗口：正文框照 256，整页滚", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 560 });
  await openMaterial(page);
  const textarea = main(page).getByRole("textbox", { name: "参考资料正文" });
  await expect(textarea).toBeVisible();
  await expect.poll(() => heightOf(textarea)).toBe(256);
  const fit = await scrollerFit(page);
  expect(fit.scrollHeight).toBeGreaterThan(fit.clientHeight);
  // 拉高窗口：框跟着长。
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => heightOf(textarea)).toBeGreaterThan(300);
});

test("live 里红删绿增那一框和输入框一样高", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openMaterial(page);
  const textarea = main(page).getByRole("textbox", { name: "参考资料正文" });
  await expect.poll(() => heightOf(textarea)).toBeGreaterThan(300);
  const work = (await (await page.request.get(`${world.baseURL}/api/work`)).json()) as { materials: { id: string; body: string }[] };
  const before = work.materials.find((one) => one.id === "m1")?.body ?? "";
  await proposeToolRounds(world, {
    threadId: "e2e-material-height",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_material",
          args: { action: "edit", id: "m1", title: null, body: `${before}\n又一行。`, use_when: null, after_id: null, rationale: "补一行" },
        },
      ],
    ],
  });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(page.locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  await page.getByRole("button", { name: "进入审阅提议" }).click();
  const live = page.locator("[data-live-material-body]");
  await expect(live).toBeVisible();
  // live 里协作栏开着、这一页的宽变了，高只看窗口：和不在 live 时量到的输入框一样高。
  const fit = await scrollerFit(page);
  await expect.poll(() => heightOf(live)).toBeGreaterThan(300);
  expect(fit.scrollHeight).toBeLessThanOrEqual(fit.clientHeight);
  expect(Math.abs(fit.gap)).toBeLessThanOrEqual(2);
});
