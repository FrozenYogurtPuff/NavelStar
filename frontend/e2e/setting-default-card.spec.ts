import { expect, test as base, type Page } from "@playwright/test";
import { goTo } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 设定卡页（通读清单 12-22 之后的小项，单子 UIPOLISH 7）：
 * - 没选过卡时，默认落在**此刻已经登场的第一张**；一张都没登场才落第一张。~~书里排第一的那张~~：它此刻还没登场时，一进来就是一大块「此刻这个设定尚未登场」。
 * - 「此卡历史」和标题那一行对齐，不贴着上面那块时间轨的框底。
 *
 * 样例书第一张是沈砚（k1）。把它的登场挪到最后一个时刻，站在开书时那一刻看，它还没登场。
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

type Book = {
  concepts: { id: string; title: string; existsFrom: string | null; existsUntil: string | null }[];
  timeNodes: { id: string; kind: string; parentId: string | null; position: number }[];
};

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}

const titleField = (page: Page) => page.locator("[data-world-main]").getByRole("textbox", { name: "设定标题" });

test("没选过卡：落在此刻已经登场的第一张，不落在还没登场的那一张", async ({ page, world }) => {
  const book = (await api(world, "GET", "/work")) as Book;
  const first = book.concepts[0];
  expect(first.existsFrom, "样例书第一张本来就自始至终在场").toBeNull();
  // 最后一个时刻（时间轴里排最后的那个点）。
  const points = book.timeNodes.filter((node) => node.kind === "point");
  const last = points[points.length - 1].id;
  await api(world, "PATCH", `/cards/concept/${first.id}/existence`, { existsFrom: last, existsUntil: null });
  const expected = book.concepts.slice(1).find((card) => card.existsFrom === null && card.existsUntil === null);
  expect(expected, "样例书里得有第二张自始至终在场的卡").toBeDefined();

  await page.goto("/");
  await goTo(page, "设定卡");
  await expect(titleField(page)).toHaveValue(expected!.title);
  await expect(page.getByText("此刻这个设定尚未登场")).toHaveCount(0);

  // 作者自己点了那一张还没登场的：照旧记着、画它。
  await page.locator(`[data-setting-row="${first.id}"]`).click();
  await expect(titleField(page)).toHaveValue(first.title);
});

test("「此卡历史」在登场 / 退场那一格上面靠右，不贴着时间轨那块框，也不占标题的宽", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "设定卡");
  const history = page.locator("[data-card-history]").first();
  await expect(history).toBeVisible();
  const box = (await history.boundingBox())!;
  const range = (await page.locator("[data-existence-row]").first().boundingBox())!;
  const title = (await titleField(page).boundingBox())!;
  const rail = (await page.locator("[data-world-main] [data-scrolls-x]").first().boundingBox())!;
  // 紧挨着登场 / 退场那一格的上边、右边对齐。
  expect(range.y - (box.y + box.height)).toBeGreaterThanOrEqual(0);
  expect(range.y - (box.y + box.height)).toBeLessThan(14);
  expect(Math.abs(box.x + box.width - (range.x + range.width))).toBeLessThan(2);
  // 离上面时间轨那块框有一截（原来贴着它的下边）；和标题各占各的，不挤它（关系卡「沈砚 → 程录事」要在一行里，`relation-value-inline.spec.ts`）。
  expect(box.y - (rail.y + rail.height)).toBeGreaterThan(12);
  expect(box.x).toBeGreaterThan(title.x + title.width);
});
