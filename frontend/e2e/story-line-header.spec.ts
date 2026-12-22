import { expect, test as base, type Page } from "@playwright/test";
import { goTo } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 故事线页（通读清单 12-22 第 18 条，单子 UIPOLISH 5）：
 * - 线名那一行的齿轮和线名同一行，窄的时候先截线名（~~窄过 520 整块折到下一行，齿轮单独一行~~）；
 * - 工具条和右边详情栏的「删除」同一个样子：不带底的红字。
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

const LONG = "主线：沈砚在巡夜司查青绫纸、一路查到北衙录事、再查到他自己头上的那一整条线";

async function renameFirstLine(world: World) {
  const book = (await (await fetch(`${world.backendBase}/work`)).json()) as { lines: { id: string }[] };
  const id = book.lines[0].id;
  const answer = await fetch(`${world.backendBase}/story-lines/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: LONG }),
  });
  expect(answer.ok, `PATCH /story-lines/${id} → ${answer.status}`).toBe(true);
  return id;
}

async function headerShape(page: Page, id: string) {
  const name = page.locator(`[data-line-name="${id}"]`);
  const gear = page.getByRole("button", { name: `设置故事线「${LONG}」` });
  const a = (await name.boundingBox())!;
  const b = (await gear.boundingBox())!;
  const cut = await name.evaluate((one) => one.scrollWidth > one.clientWidth + 0.5);
  return { nameMid: a.y + a.height / 2, gearMid: b.y + b.height / 2, cut };
}

for (const width of [1440, 1000]) {
  test(`${width}：齿轮和线名同一行；放不下时截的是线名`, async ({ page, world }) => {
    const id = await renameFirstLine(world);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await goTo(page, "故事线");
    await expect(page.locator(`[data-line-name="${id}"]`)).toBeVisible();
    const shape = await headerShape(page, id);
    expect(Math.abs(shape.nameMid - shape.gearMid), `${width}：齿轮掉到了另一行`).toBeLessThanOrEqual(6);
    expect(shape.cut, `${width}：这么长的线名应当截着`).toBe(true);
  });
}

test("工具条「删除」同详情栏那一颗：不带底的红字", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await goTo(page, "故事线");
  await page.locator("[data-outline-row]").first().click();
  const toolbar = page.getByRole("toolbar", { name: "大纲编辑" }).getByRole("button", { name: "删除", exact: true });
  const details = page.getByRole("complementary", { name: "节点详情" }).getByRole("button", { name: "删除", exact: true });
  await expect(toolbar).toBeVisible();
  await expect(details).toBeVisible();
  const look = (button: typeof toolbar) =>
    button.evaluate((one) => {
      const style = getComputedStyle(one);
      return { color: style.color, background: style.backgroundColor, border: style.boxShadow };
    });
  const [a, b] = [await look(toolbar), await look(details)];
  expect(a.background).toBe("rgba(0, 0, 0, 0)");
  expect(a.color).toBe(b.color);
  expect(a.border).toBe("none");
});
