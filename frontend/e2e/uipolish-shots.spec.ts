import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test as base, type Page } from "@playwright/test";
import { goTo, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * UIPOLISH 改前改后的截图（单子「交活」：1440×900 和 1920×1080，浅色深色都要，`VITE_AGENTATION=off`——e2e 打包时本来就关着；样例书，不用真书）。
 * 同一份 spec 在改前（41edfce）改后各跑一遍：`UIPOLISH_SHOTS_DIR` 放哪、`UIPOLISH_SHOTS_TAG` 叫什么（before / after）。没给目录就不跑。
 *
 * 每一档各拍：正文页（工具条的放大镜 / 时钟、章树、「添加节拍」；改后再拍卷头右键菜单）、参考资料（正文框高）、时间轴（左栏统计）、故事线（对应正文小签、
 * 齿轮那一行、工具条「删除」）、设定卡（「此卡历史」、默认落哪一张）、时序图（第一次进来展开到哪）。
 */

const DIR = process.env.UIPOLISH_SHOTS_DIR;
const TAG = process.env.UIPOLISH_SHOTS_TAG ?? "now";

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

async function shoot(page: Page, name: string) {
  await page.mouse.move(2, 450);
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(DIR!, `${TAG}-${name}.png`), animations: "disabled" });
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
]) {
  for (const theme of ["light", "dark"] as const) {
    test(`${viewport.width}×${viewport.height} · ${theme}`, async ({ page }) => {
      test.skip(DIR === undefined, "没给 UIPOLISH_SHOTS_DIR");
      test.setTimeout(240_000);
      await mkdir(DIR!, { recursive: true });
      await page.setViewportSize(viewport);
      if (theme === "dark") {
        await page.addInitScript(() =>
          window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ theme: { id: "night", custom: { from: "night", bg: null } } })),
        );
      }
      const at = `${viewport.width}x${viewport.height}-${theme}`;
      await page.goto("/");
      if (theme === "dark") await expect(page.locator("html")).toHaveAttribute("data-theme-dark", "");

      await railItem(page, "正文").click();
      await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
      await shoot(page, `${at}-1-write`);
      // 卷头右键（改后才有）。
      const head = page.locator("[data-tree-head][data-tree-row]").first();
      await head.click({ button: "right" });
      if ((await page.locator("[data-row-menu]").count()) > 0) {
        await page.screenshot({ path: resolve(DIR!, `${TAG}-${at}-1b-volume-menu.png`), animations: "disabled" });
        await page.keyboard.press("Escape");
      }

      await goTo(page, "参考资料");
      await page.locator("[data-material-row]").first().click();
      await shoot(page, `${at}-2-material`);

      await goTo(page, "时间轴");
      await shoot(page, `${at}-3-timeline`);

      await goTo(page, "故事线");
      await expect(page.locator("[data-outline-row]").first()).toBeVisible();
      await shoot(page, `${at}-4-plan`);

      await goTo(page, "设定卡");
      await shoot(page, `${at}-5-card`);

      await goTo(page, "时序图");
      await shoot(page, `${at}-6-chronology`);
    });
  }
}
