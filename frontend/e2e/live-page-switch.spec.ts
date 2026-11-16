import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Page } from "@playwright/test";
import { startCarouselWorld, startGatedWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";
import { openCapsule } from "./lib/proposalBar";

/*
  生成中作者自己换页，live 不把他拽回去。~~算接手本轮（CONTROL 10-13 问：「生成中自己换页：你自己换了页，live 还会把你拽回提议那一页。要不要
  把自己换页也算接手？我建议算。」作者答：「算」）~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」「接手」那一套
  （`navigated` / `authorTurn`）随轮播一起拿掉了：live 本来就不跳，换了页就停在那一页。这一份留着 A、B 两条照新规矩改了期望（「轮播中」那几句删了，
  计数只换总数、一次都没被拽回去照旧要守）；~~C「点的就是当前这一页（创作）的导航：不算接手，『轮播中』照旧，第二条照旧一到就切过去」~~和新规矩
  正好相反，删了（不换页时第二条也不切过去，在 `live-carousel.spec.ts`）。真浏览器、真后端，不拦网络。两份模型：

  - gated（`backend/e2e_fixture.py` 的 `_gated_model`）：第一条改 k1（沈砚）的描述、落库后停在闸上；放行后第二条改 k2（巡夜司），紧跟着收尾
    那句「两条提议都已完成。」。两条都落在世界观页。A 用它（单子上那一条：第一条落到世界观，作者点顶部导航到创作页）。
  - 轮播（`_carousel_model`）：一轮里三条正文改写（第 3 章），每一步之前都停在闸上，一道道放行。B 和「点当前这一页」用它。

  ~~**对照（同一份流不换页，第二条照旧带过去）是 `live-carousel.spec.ts`**：一到就切过去（2/2、3/3）、写着「轮播中」，生成完回到第 1 处~~——
  10-15 起不换页也不跳（`live-carousel.spec.ts` 改成了「1/1、1/2、1/3……光标一直在第 1 条」）。

  jsdom 那一层在 `src/variants/live-page-switch.test.tsx`；状态机那一下在 `src/liveMode.test.ts`「不自动跳（作者 2026-10-15）」。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-page-switch-takeover");

function worldFixture(start: () => Promise<World>) {
  return base.extend<{ world: World }>({
    world: async ({}, use) => {
      const world = await start();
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
}
const gated = worldFixture(startGatedWorld);
const carousel = worldFixture(startCarouselWorld);
gated.use({ viewport: { width: 1440, height: 900 } });
carousel.use({ viewport: { width: 1440, height: 900 } });

// ~~`SWITCH_MS`：第二条一到就切过去要在这么久里看到~~——只有删掉的 C 那一条用它（10-15 起不切了）。

// ~~「自动保存」那几个字~~（作者 11-15 删了那一行）：认抬头右边时间点那一行。
const onWrite = (page: Page) => page.getByRole("button", { name: /^当前故事时间：/ });
const onWorld = (page: Page) => page.getByRole("button", { name: "参考资料", exact: true });

/**
 * 从这一刻起记下屏幕上**出现过**的：胶囊计数的每一个值、到没到过世界观页 / 创作页（图标栏里亮着设定卡 / 参考资料那一项；有抬头右边时间点那一行，~~「自动保存」那几个字~~）。
 * 被拽回去、生成完又跳回来，中间那一下可能只停一两帧，按终态断看不见（瞬态用 MutationObserver）。
 */
async function record(page: Page) {
  await page.evaluate(() => {
    const seen = { counts: [] as string[], world: false, write: false };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const look = () => {
      const count = document.querySelector("[data-live-count]")?.textContent ?? null;
      if (count !== null && seen.counts[seen.counts.length - 1] !== count) seen.counts.push(count);
      // ~~分页签那一排（`nav[aria-label="版图"]`）里有「设定卡」~~：作者 11-14 批的左侧导航，那一排并进了图标栏、一直都在；认图标栏里亮着的那一项。
      if (["setting", "material"].includes(document.querySelector('[data-icon-rail] [aria-current="page"]')?.getAttribute("data-rail-item") ?? "")) seen.world = true;
      if (document.querySelector('[aria-label^="当前故事时间："]') !== null) seen.write = true;
    };
    look();
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
}

const seen = (page: Page) =>
  page.evaluate(() => (window as unknown as { __seen: { counts: string[]; world: boolean; write: boolean } }).__seen);

async function send(page: Page, text: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送" }).click();
}

gated("A · 第一条落到世界观页后，作者点顶部导航到创作页：第二条流进来停在创作页、计数只换总数（1/2）、没有「轮播中」；生成完仍停在创作页", async ({
  page,
  world,
}) => {
  try {
    await send(page, "请分两步处理这一段");
    await world.waitForGate!();
    // live 自己把人带到世界观页 k1 那张卡上（第一条亮起来：光标空着，CONTROL 10-15 定的第 1 条）。
    await expect(page.locator("[data-live-card-text]")).toContainText("闸前的第一条提议。", { timeout: 30_000 });
    // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
    await openCapsule(page);
    await expect(page.locator("[data-live-count]")).toHaveText("1/1");

    await railItem(page, "正文").click();
    await expect(onWrite(page)).toBeVisible();
    await record(page);
    // 「轮播中」不再有（作者 10-15）。
    await expect(page.locator("[data-live-carousel]")).toHaveCount(0);

    world.releaseGate!();
    const count = page.locator("[data-live-count]");
    await expect(count).toHaveText("1/2", { timeout: 15_000 });
    await expect(onWrite(page)).toBeVisible();
    // 「轮播中」不再有（作者 10-15）。
    await expect(page.locator("[data-live-carousel]")).toHaveCount(0);
    await mkdir(SHOTS, { recursive: true });
    await page.screenshot({ path: resolve(SHOTS, "A-second-arrived-stays-on-write.png"), animations: "disabled" });

    await expect(page.getByText("两条提议都已完成。")).toBeVisible({ timeout: 15_000 });
    // 生成完那一下要等这一轮流过来的都读到才送（`session.tsx` 的 `roundArrivalsRef`）：等面板那一趟读落定再断。
    await page.waitForLoadState("networkidle");
    await expect(onWrite(page)).toBeVisible();
    await expect(count).toHaveText("1/2");
    // 「轮播中」不再有（作者 10-15）。
    await expect(page.locator("[data-live-carousel]")).toHaveCount(0);
    // 一路上一次都没被拽回世界观页、光标没离开第一条。
    expect(await seen(page)).toMatchObject({ counts: ["1/1", "1/2"], world: false });
  } finally {
    world.releaseGate!();
  }
});

carousel("B · 第一条落到创作页（正文）后，作者点顶部导航到世界观：后两条流进来停在世界观、计数 1/2 → 1/3、没有「轮播中」；生成完仍停在世界观", async ({
  page,
  world,
}) => {
  const count = page.locator("[data-live-count]");
  try {
    await send(page, "请把第三章这三处改一改");
    await world.waitForStep!(2);
    // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
    await openCapsule(page, 15_000);
    await expect(count).toHaveText("1/1", { timeout: 15_000 });

    await railItem(page, "设定卡").click();
    await expect(onWorld(page)).toBeVisible();
    await record(page);
    // 「轮播中」不再有（作者 10-15）。
    await expect(page.locator("[data-live-carousel]")).toHaveCount(0);

    world.releaseStep!(2);
    await world.waitForStep!(3);
    await expect(count).toHaveText("1/2", { timeout: 15_000 });
    await expect(onWorld(page)).toBeVisible();
    // 「轮播中」不再有（作者 10-15）。
    await expect(page.locator("[data-live-carousel]")).toHaveCount(0);

    world.releaseStep!(3);
    await world.waitForStep!(4);
    await expect(count).toHaveText("1/3", { timeout: 15_000 });
    await expect(onWorld(page)).toBeVisible();

    world.releaseStep!(4);
    await expect(page.getByText("三处都提好了。")).toBeVisible({ timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    await expect(onWorld(page)).toBeVisible();
    await expect(count).toHaveText("1/3");
    // 一路上一次都没被拽回创作页（~~对照 `live-carousel.spec.ts`：不换页时 2/2、3/3 一条条跟过去~~——10-15 起不换页也不跟）。
    expect(await seen(page)).toMatchObject({ counts: ["1/1", "1/2", "1/3"], write: false });
  } finally {
    for (const step of [2, 3, 4]) world.releaseStep!(step);
  }
});
