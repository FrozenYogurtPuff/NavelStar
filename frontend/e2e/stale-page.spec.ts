import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 升级后浏览器还在用旧页面（作者 11-13，单子 order-stale-page-cache fe 段）：真浏览器里走一遍「页面比服务旧」那几步。
 *
 * - **页面是哪一版**：这一份世界起 vite 时带 `VITE_APP_VERSION=local-42`（`lib/world.ts` 的 `childEnv` 把 `process.env` 原样交给 vite；只在
 *   起世界那一下设上、起完马上还原，别的用例照旧是没版本的开发页面——没版本就连问都不问，见 `src/staleVersion.ts`）。
 * - **服务是哪一版**：`GET /api/app/version` 用 `page.route` 回（开发起的后端回 `"dev"`，dev 不比；这里要的是「服务已经是新版」那一刻）。
 * - 数页面加载了几次（`document` 请求）：自己刷新只刷一次，不死循环。问了几次版本不数准数：开发页面开着 StrictMode，副作用挂两遍、一次加载问两次
 *   （打包版只问一次）；只比「问没问」「藏到后台时多没多问」。
 *
 * 截图在仓库根的 `.tmp/stale-page/`（`VITE_AGENTATION=off`，world 起 vite 时就关了）。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/stale-page");
const PAGE_VERSION = "local-42";
const STALE_TEXT = "页面不是最新版本，请刷新页面。";

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const before = process.env.VITE_APP_VERSION;
    process.env.VITE_APP_VERSION = PAGE_VERSION;
    let world: World;
    try {
      world = await startSampleWorld();
    } finally {
      if (before === undefined) delete process.env.VITE_APP_VERSION;
      else process.env.VITE_APP_VERSION = before;
    }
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
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

/** 服务说自己是哪一版（`GET /api/app/version`），随时换得动；记下问了几次。 */
async function serveVersion(page: Page, initial: string): Promise<{ set(next: string): void; asks(): number }> {
  let version = initial;
  let asks = 0;
  await page.route("**/api/app/version", async (route) => {
    asks += 1;
    await route.fulfill({ json: { version } });
  });
  return {
    set: (next) => {
      version = next;
    },
    asks: () => asks,
  };
}

/** 数这一页整页加载了几次（`document` 请求：第一次打开 + 每一次刷新）。 */
function countLoads(page: Page): () => number {
  let loads = 0;
  page.on("request", (request) => {
    if (request.resourceType() === "document") loads += 1;
  });
  return () => loads;
}

const banner = (page: Page) => page.getByRole("alert").filter({ hasText: STALE_TEXT });
const reloadedFor = (page: Page) => page.evaluate(() => window.sessionStorage.getItem("navelstar.reloadedForVersion"));

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("服务已经是新版：带 ?v= 打开 → 地址里的 v 去掉；自己刷新一次；还是旧的 → 顶上出那一条，不再自己刷；点「刷新」刷一次", async ({ page }) => {
  await serveVersion(page, "local-43");
  const loads = countLoads(page);
  await page.goto(`/?v=${PAGE_VERSION}`);

  await expect(banner(page)).toBeVisible({ timeout: 30_000 });
  // 第一次打开 + 自己刷的那一次；之后不再刷。
  expect(loads()).toBe(2);
  expect(await reloadedFor(page)).toBe("local-43");
  expect(new URL(page.url()).searchParams.has("v")).toBe(false);
  await page.waitForTimeout(1500);
  expect(loads()).toBe(2);
  await expect(banner(page).getByRole("button", { name: "刷新" })).toBeVisible();
  // 不压着切页按钮（刷新也不管用时这一条一直在，不能挡路）：~~顶栏正中那一排，那一条在它下面~~——作者 11-14 批的左侧导航把切页挪进最左边的图标栏，
  // 书名那一行在列表栏顶上；那一条不压这两样。
  const bar = (await banner(page).boundingBox())!;
  for (const [what, locator] of [["图标栏", page.locator("[data-icon-rail]")], ["书名那一行", page.locator("[data-book-title-row]")]] as const) {
    const other = (await locator.boundingBox())!;
    const hits = bar.x < other.x + other.width && bar.x + bar.width > other.x && bar.y < other.y + other.height && bar.y + bar.height > other.y;
    expect(hits, `那一条压着${what}`).toBe(false);
  }
  await shoot(page, "stale-1-banner.png");
  await banner(page).screenshot({ path: resolve(SHOTS, "stale-2-banner-close.png"), animations: "disabled" });

  // 点「刷新」：刷一次；服务还是新版、页面还是旧的 → 那一条照旧，也不会自己再刷。
  await banner(page).getByRole("button", { name: "刷新" }).click();
  await expect.poll(loads).toBe(3);
  await expect(banner(page)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  expect(loads()).toBe(3);
});

test("服务和页面同一版：不刷、不出那一条；地址里的 v 照样去掉", async ({ page }) => {
  const server = await serveVersion(page, PAGE_VERSION);
  const loads = countLoads(page);
  await page.goto(`/?v=${PAGE_VERSION}`);
  await expect.poll(server.asks, { timeout: 30_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  expect(loads()).toBe(1);
  await expect(page.getByText(STALE_TEXT)).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has("v")).toBe(false);
  expect(await reloadedFor(page)).toBeNull();
});

test("旧标签页没关、服务升级了：切回前台再比一次 → 自己刷新一次；还是旧的 → 顶上那一条", async ({ page }) => {
  const server = await serveVersion(page, PAGE_VERSION);
  const loads = countLoads(page);
  await page.goto("/");
  await expect.poll(server.asks, { timeout: 30_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(loads()).toBe(1);
  const asked = server.asks();

  // 升级重启：服务换成 local-43。作者切到别的窗口再切回来（visibilitychange → visible）。
  server.set("local-43");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(500);
  // 藏到后台不问。
  expect(server.asks()).toBe(asked);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(banner(page)).toBeVisible({ timeout: 30_000 });
  expect(loads()).toBe(2);
  expect(await reloadedFor(page)).toBe("local-43");
});

test("真后端（不拦网络）：GET /api/app/version 走到 be 的路由（be 6a3079f），开发起的服务回 dev → 不比、不刷、不出那一条", async ({ page }) => {
  const loads = countLoads(page);
  const answered = page.waitForResponse((response) => response.url().endsWith("/api/app/version"));
  await page.goto("/");
  const response = await answered;
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ version: "dev" });
  await page.waitForTimeout(1500);
  expect(loads()).toBe(1);
  await expect(page.getByText(STALE_TEXT)).toHaveCount(0);
  expect(await reloadedFor(page)).toBeNull();
});
