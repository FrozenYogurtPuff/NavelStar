import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 升级之后页面上提示一次（本地更新包自动升级，作者 10-27；单子 order-fe-auto-update 第 3 条）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README 第 1 条）。最近一次的结果是升级那一步（`backend/updater.py` 的
 * `write_result`，启动前跑）写进运行文件夹 `data/update-result.json` 的；这里不真升级，照那个形状先把文件放进这一套世界的运行文件夹，
 * 页面打开时后端 `GET /update/status` 读的就是它。点「知道了」以后 `POST /update/seen` 把文件里的 `seen` 改成真——再打开不出。
 *
 * 三种各一张截图（`.tmp/update-notice/`），交给 CONTROL 看样子：左下角一张小卡，不挡正文、协作栏、底下输入框。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/update-notice");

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

const resultFile = (world: World) => resolve(world.runFolder, "data", "update-result.json");

async function leave(world: World, record: Record<string, unknown>) {
  const path = resultFile(world);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ at: "2026-11-01T10:00:00+08:00", seen: false, ...record }), "utf-8");
}

const notice = (page: Page) => page.locator("[data-update-notice]");

type Box = { x: number; y: number; width: number; height: number };
const apart = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

const CASES = [
  {
    shot: "1-upgraded.png",
    record: { kind: "upgraded", from: "20261026-9102391", to: "20261101-abcdef1", reason: null },
    text: "已经升级到 20261101-abcdef1（原来是 20261026-9102391）",
  },
  {
    shot: "2-rolled-back.png",
    record: {
      kind: "rolled_back", from: "20261026-9102391", to: "20261101-abcdef1",
      reason: "新版本 20261101-abcdef1 没有起来（起来之前就退出了，或者试的时候被关掉、断电）",
    },
    text: "这次升级没成功，已经回到 20261026-9102391：新版本 20261101-abcdef1 没有起来（起来之前就退出了，或者试的时候被关掉、断电）",
  },
  {
    shot: "3-unused.png",
    record: { kind: "unused", from: "20261026-9102391", to: null, reason: "NavelStar-windows-x64-20261101-abcdef1.zip：这是给 Windows 的包" },
    text: "update 文件夹里的包没用上：NavelStar-windows-x64-20261101-abcdef1.zip：这是给 Windows 的包",
  },
] as const;

for (const { shot, record, text } of CASES) {
  test(`${record.kind}：提示一次那一句，「知道了」以后记成看过，再打开不出`, async ({ page, world }) => {
    await leave(world, record);
    await page.goto("/");
    await expect(notice(page)).toHaveText(`${text}知道了`);
    await expect(notice(page)).toHaveAttribute("data-update-notice", record.kind);
    // 不抢眼：不压底下那条协作栏（输入框所在的那一整张浮着的卡）、不压正文。~~宽 380 时右半截压在输入框和「自动模式」上~~。
    const bar = await page.getByRole("textbox", { name: "对这一章说点什么" }).evaluate((input) => {
      let node: HTMLElement | null = input as HTMLElement;
      while (node && getComputedStyle(node).position !== "fixed") node = node.parentElement;
      const box = (node ?? (input as HTMLElement)).getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    });
    const card = await notice(page).boundingBox();
    const prose = await page.getByText("沈砚入司的那个晚上没有月亮。").filter({ visible: true }).first().boundingBox();
    expect(card).not.toBeNull();
    for (const other of [bar, prose]) {
      expect(other).not.toBeNull();
      expect(apart(card!, other!), `提示卡 ${JSON.stringify(card)} 压着 ${JSON.stringify(other)}`).toBe(true);
    }
    await mkdir(SHOTS, { recursive: true });
    await page.screenshot({ path: resolve(SHOTS, shot), animations: "disabled" });

    await notice(page).getByRole("button", { name: "知道了", exact: true }).click();
    await expect(notice(page)).toHaveCount(0);
    await expect.poll(async () => JSON.parse(await readFile(resultFile(world), "utf-8")).seen).toBe(true);

    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(notice(page)).toHaveCount(0);
  });
}

test("没有结果：什么都不出，也不写文件", async ({ page, world }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await expect(notice(page)).toHaveCount(0);
  await expect(readFile(resultFile(world), "utf-8")).rejects.toThrow();
});
