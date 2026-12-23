import { expect, test as base, type Page } from "@playwright/test";
import { goTo } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 时间轴左栏那一行右边的统计（「2节点·3快照」）：**整串放得下才显示，放不下整串不显示**（通读清单 12-22 第 17 条，单子 UIPOLISH 4）。
 * 从前名字优先、统计先让，让到最后剩「1·」「0…」。名字优先照旧（EXP-BATCH4 单 19 · 五）。
 *
 * 量的是每一行那一串字自己：看得见的（顶在那一格里面）就得整串都在那一格里、自己没被截（`scrollWidth ≤ clientWidth`）；不然就整个在那一格外面。
 * 左栏拖窄、拖宽各量一遍；窄的那一档至少一行藏起来、宽的那一档全显示——两头都到得了，判据才说得出两样话。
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

type Row = { text: string; shown: boolean; whole: boolean };

async function measure(page: Page): Promise<Row[]> {
  return page.locator("[data-whole-or-nothing]").evaluateAll((boxes) =>
    boxes.map((box) => {
      const counts = box.querySelector<HTMLElement>("[data-time-counts]");
      if (counts === null) throw new Error("那一格里没有统计");
      const outer = box.getBoundingClientRect();
      const own = counts.getBoundingClientRect();
      const shown = own.top < outer.bottom - 0.5 && own.bottom > outer.top + 0.5 && own.right > outer.left + 0.5 && own.left < outer.right - 0.5;
      const whole = own.left >= outer.left - 0.5 && own.right <= outer.right + 0.5 && own.top >= outer.top - 0.5 && own.bottom <= outer.bottom + 0.5 && counts.scrollWidth <= counts.clientWidth + 0.5;
      return { text: counts.textContent ?? "", shown, whole };
    }),
  );
}

async function dragRail(page: Page, dx: number) {
  const handle = (await page.getByRole("separator", { name: "调整左侧栏宽度" }).boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + dx, handle.y + handle.height / 2, { steps: 12 });
  await page.mouse.up();
}

test("统计整串显示或整串不显示，左栏拖宽拖窄跟着变；悬停看全", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "时间轴");
  await expect(page.locator("[data-whole-or-nothing]").first()).toBeVisible();
  await page.mouse.move(1430, 890);

  const seen = { hidden: 0, shown: 0 };
  const check = async (label: string) => {
    const rows = await measure(page);
    expect(rows.length, `${label}：一行都没量到`).toBeGreaterThan(2);
    for (const row of rows) {
      if (row.shown) {
        seen.shown += 1;
        expect(row.whole, `${label}：「${row.text}」露出来半截`).toBe(true);
      } else seen.hidden += 1;
    }
    return rows;
  };

  // 拖到最窄：名字优先，统计至少有一行整串让掉。
  await dragRail(page, -400);
  const narrow = await check("最窄");
  expect(narrow.some((row) => !row.shown), "最窄时一行都没藏：这一档量不出「藏起来」").toBe(true);
  // 一点点拖宽，每一档都量。
  for (let step = 0; step < 8; step += 1) {
    await dragRail(page, 25);
    await check(`拖宽第 ${step + 1} 档`);
  }
  // 拖到很宽：全显示。
  await dragRail(page, 400);
  const wide = await check("很宽");
  expect(wide.every((row) => row.shown), "很宽时还有藏起来的").toBe(true);
  expect(seen.hidden).toBeGreaterThan(0);
  expect(seen.shown).toBeGreaterThan(0);

  // 悬停看全：那一格带着整串。
  const first = page.locator("[data-whole-or-nothing]").first();
  await expect(first).toHaveAttribute("title", (await first.locator("[data-time-counts]").textContent()) ?? "");
});
