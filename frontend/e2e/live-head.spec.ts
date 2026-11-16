import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * ~~协作栏那张「live mode」卡的抬头那一行（2026-10-05）~~ → ~~胶囊条在协作栏最上面、「提议列表」那张卡在抬头下面（作者 10-14 / 10-15）~~ → 第二期 2c（作者 11-15，
 * 单子 order-tabs 5.2「提议 + 待处理合成一条，钉在输入框上面……点了往上弹出一栏：正在正文上预览的那一条在最上面（就是原来的 live 胶囊）；下面一条一项」，
 * `ProposalBar`）。这一份照新的分法走一遍，真后端、真浏览器：
 *
 * - 不在预览：输入框上面那一条「提议 3 条 · 3 条待处理 · 第 N 轮：……」+「进入」，弹出栏收着；
 * - 进入：弹出栏自己打开，最上面一格是胶囊（‹ n/N › · ✓ ✓✓ ✕ 继续抽卡 · 退出 一行放得下），每一颗点了都生效（下一处真跳、✓ 真采纳落盘、✓✓ 真的一次
 *   写进去、「继续抽卡」的框在胶囊下面展开、退出真的退）；下面那一串（「提议列表」）里一颗胶囊的批阅钮都没有（每一行自己的「预览 / 应用 / 不要」带着那一条的名字）；
 * - 收起弹出栏：胶囊跟着收，那一条上「预览中 i/N」+ 退出；再展开胶囊照旧能按。
 * - 胶囊窄了怎么收、横不横滚在 `live-capsule-bar.spec.ts`。
 *
 * 截图在仓库根的 `.tmp/capsule-into-panel/`。不拦网络（README 第 1 条）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/capsule-into-panel");

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

/** 同一段对话两轮、共三条待处理的正文改写，都落在第 3 章「青绫纸」（同 `live-queue.spec.ts`）。 */
function threeEdits(world: World) {
  return proposeTextRounds(world, {
    threadId: "e2e-live-head",
    chapterId: "c3",
    rounds: [
      [
        { exact: "被潮气浸透一角", text: "被雨气浸透了半边" },
        { exact: "浆色也对不上", text: "浆色怎么也仿不出来" },
      ],
      [{ exact: "南市方向有火光", text: "南边坊里有火光" }],
    ],
  });
}

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page) => sidebar(page).getByRole("region", { name: "提议列表" });
/** 输入框上面那一条（第二期 2c；~~协作栏最上面那条胶囊条 `[data-live-bar]`~~）。 */
const bar = (page: Page) => page.locator("[data-proposal-bar]");
const head = (page: Page) => page.getByRole("group", { name: "live mode 导航" });
const count = (page: Page) => head(page).locator("[data-live-count]");

/** 到创作页第 3 章、从历史目录进这段对话，等卡上「待处理 3 条」。 */
async function openConversation(page: Page) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(card(page).page().locator("[data-proposal-pending]")).toHaveText("3 条待处理", { timeout: 30_000 });
}

/** 进入 live mode，停在 1/3，等批阅入口登记上来（✓ 按得下去）。 */
async function enter(page: Page) {
  await bar(page).getByRole("button", { name: "进入 live mode" }).click();
  await expect(count(page)).toHaveText("1/3");
  await expect(head(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
}

/** 截卡那一块（上下各留一点边），鼠标先挪开、过渡冻住。 */
/**
 * 截一张给人看的图：`target` 缺省是弹出栏里那张提议列表；弹出栏收着时截那一条（`bar`）。~~收着时也截那张卡、`.catch` 吞掉~~：那张卡不在，
 * `boundingBox` 一直等到整条测试超时（第二期全量 @980cf00 红在这儿）。
 */
async function shootCard(page: Page, name: string, target: Locator = card(page)) {
  await page.mouse.move(2, 2);
  const found = await target.boundingBox({ timeout: 10_000 });
  if (found === null) throw new Error("量不到要截的那一块");
  await page.screenshot({
    path: resolve(SHOTS, name),
    animations: "disabled",
    clip: { x: found.x - 12, y: found.y - 12, width: found.width + 24, height: found.height + 24 },
  });
}

/**
 * 量抬头那一行和它外面（同 `collab-markdown.spec.ts` 那种量法）：抬头自己横向放不放得下、往上每一层**会滚的**（`overflow-x` 不是
 * `visible` / `clip`）有没有横向放不下的、页面横不横滚；再看批阅那一组和计数是不是在同一行。
 */
async function measureHead(locator: Locator) {
  return locator.evaluate((node) => {
    const root = document.scrollingElement as HTMLElement;
    const scrollers: string[] = [];
    for (let at = node.parentElement; at !== null; at = at.parentElement) {
      const overflowX = getComputedStyle(at).overflowX;
      if (overflowX === "visible" || overflowX === "clip") continue;
      if (at.scrollWidth > at.clientWidth) {
        scrollers.push(`${at.tagName.toLowerCase()}.${at.className.slice(0, 40)} ${at.scrollWidth}/${at.clientWidth}`);
      }
    }
    const top = (selector: string) => Math.round(node.querySelector(selector)?.getBoundingClientRect().top ?? -1);
    /*
      抬头里哪两样叠在一起了：只拆掉折行（`flex-wrap`）时，左边那一段放不下的部分溢进右边退出钮那一块——抬头自己的框没被撑宽（溢出的
      那一截还在它里面），上面那几句量不出来，叠上了才看得出。
    */
    const parts = [...node.querySelectorAll<HTMLElement>("button, [data-live-count]")].map((one) => ({
      name: one.getAttribute("aria-label") ?? one.textContent ?? "",
      box: one.getBoundingClientRect(),
    }));
    const overlaps: string[] = [];
    parts.forEach((a, i) =>
      parts.slice(i + 1).forEach((b) => {
        const w = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
        const h = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
        if (w > 0.5 && h > 0.5) overlaps.push(`${a.name} × ${b.name}`);
      }),
    );
    return {
      head: { scroll: node.scrollWidth, client: node.clientWidth },
      overlaps,
      page: { scroll: root.scrollWidth, client: root.clientWidth },
      scrollers,
      countTop: top("[data-live-count]"),
      deckTop: top("[data-live-deck]"),
      exitTop: top('[aria-label="退出 live mode"]'),
    };
  });
}

/** 横向谁都不溢出：抬头自己、外面会滚的各层、页面；抬头里也没有两样叠在一起。 */
function expectNoSideways(seen: Awaited<ReturnType<typeof measureHead>>) {
  const said = JSON.stringify(seen);
  expect(seen.overlaps, said).toEqual([]);
  expect(seen.head.scroll, said).toBeLessThanOrEqual(seen.head.client);
  expect(seen.scrollers, said).toEqual([]);
  expect(seen.page.scroll, said).toBeLessThanOrEqual(seen.page.client);
}

test.describe("协作栏正常宽（316）", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("不在预览 → 进入（弹出栏自己打开）；胶囊上 n/N、前后、✓ ✓✓ ✕ 继续抽卡、退出各自生效；下面那一串里没有胶囊的钮；收起弹出栏再展开照样能按；全部处理完；退出", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const world = await startSampleWorld();
    try {
      await threeEdits(world);
      await page.goto(world.baseURL);
      await openConversation(page);

      // —— 不在预览：那一条上「3 条待处理」+「进入」，弹出栏收着、胶囊不在（~~卡的抬头「提议列表」+ 收起箭头；胶囊条第 2 种样子~~，第二期 2c）。——
      await expect(head(page)).toHaveCount(0);
      await expect(bar(page).locator("[data-proposal-pending]")).toHaveText("3 条待处理");
      await expect(bar(page).getByRole("button", { name: "进入 live mode" })).toBeVisible();
      await expect(page.locator("[data-proposal-popup]")).toHaveCount(0);
      await expect(card(page)).toHaveCount(0);

      // —— 进入：弹出栏自己打开，最上面一格是胶囊（一行放得下）；下面那一串里一颗胶囊的批阅钮都没有。——
      await enter(page);
      await expect(page.locator("[data-proposal-popup]")).toBeVisible();
      expect(await card(page).getByRole("group", { name: "live mode 导航" }).count()).toBe(0);
      expect(await page.locator("[data-proposal-popup] [data-collab-head]").getByRole("group", { name: "live mode 导航" }).count()).toBe(1);
      for (const name of ["上一处", "下一处", "应用", "连同前面的一起同意", "放弃", "继续抽卡", "退出 live mode"]) {
        await expect(head(page).getByRole("button", { name, exact: true }), name).toBeVisible();
      }
      const wide = await measureHead(head(page));
      expectNoSideways(wide);
      expect(wide.deckTop, JSON.stringify(wide)).toBe(wide.countTop);
      expect(wide.exitTop, JSON.stringify(wide)).toBe(wide.countTop);
      // 下面那一串里没有胶囊那几颗（每一行自己那几颗读屏名带着那一条的名字，同名的一颗都没有），也不单写一行「第 i / N 处」。
      for (const name of ["应用", "放弃", "继续抽卡"]) {
        await expect(card(page).getByRole("button", { name, exact: true }), name).toHaveCount(0);
      }
      await expect(card(page).getByText(/第 \d+ \/ \d+ 处/)).toHaveCount(0);
      await shootCard(page, "2-previewing.png");

      // —— 前后跳：真的换处——下面那一串里亮的那一行跟着走，正文上画的那一份跟着换。——
      const rows = await card(page).locator("[data-live-queue-row]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-live-queue-row")));
      const current = card(page).locator('[data-live-queue-row][aria-current="step"]');
      await expect(current).toHaveAttribute("data-live-queue-row", rows[0] ?? "");
      // 两处画在同一章的不同两句上：红绿交错的字样不一样（比字，不比 HTML——光标那一处的高亮属性会跟着变）。
      const drawnAt = async () => page.getByLabel("正文预览").textContent();
      const first = await drawnAt();
      await head(page).getByRole("button", { name: "下一处", exact: true }).click();
      await expect(count(page)).toHaveText("2/3");
      await expect(current).toHaveAttribute("data-live-queue-row", rows[1] ?? "");
      await expect.poll(drawnAt).not.toBe(first);
      await head(page).getByRole("button", { name: "上一处", exact: true }).click();
      await expect(count(page)).toHaveText("1/3");
      await expect(current).toHaveAttribute("data-live-queue-row", rows[0] ?? "");
      await expect.poll(drawnAt).toBe(first);

      // —— 继续抽卡：框排在胶囊格下面（弹出栏里，~~贴着胶囊条底下浮着~~），Esc 收掉框（弹出栏不收）、什么都没发。——
      await head(page).getByRole("button", { name: "继续抽卡", exact: true }).click();
      await expect(card(page).getByRole("textbox", { name: "继续抽卡" })).toHaveCount(0);
      const revise = page.locator("[data-proposal-popup] [data-live-below]").getByRole("textbox", { name: "继续抽卡" });
      await expect(revise).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(revise).toHaveCount(0);
      await expect(page.locator("[data-proposal-popup]")).toBeVisible();
      await expect(card(page).locator('[data-live-queue-status="pending"]')).toHaveCount(3);

      // —— 收起弹出栏（⌃）：胶囊和下面那一串跟着收，那一条上「预览中 1/3」+ 退出。——
      await page.getByRole("button", { name: "收起提议", exact: true }).click();
      await expect(head(page)).toHaveCount(0);
      await expect(card(page)).toHaveCount(0);
      await expect(bar(page).locator("[data-proposal-previewing]")).toHaveText("预览中 1/3");
      await expect(bar(page).getByRole("button", { name: "退出 live mode", exact: true })).toBeVisible();
      await shootCard(page, "4-collapsed.png", bar(page));

      /*
        再展开按 ✓：真的采纳（对话里那张卡变「已采纳」），记下之后自己跳到下一条待处理的。~~「2/3」~~——第 1 条是第 1 轮的、最近一轮是第 2 轮：采纳之后从队列里
        拿掉（作者 2026-10-12），光标停在原来的第 2 条上：「1/2」。
      */
      await page.getByRole("button", { name: "展开提议", exact: true }).click();
      await expect(head(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
      await head(page).getByRole("button", { name: "应用", exact: true }).click();
      await expect(sidebar(page).locator("[data-settled-tag]", { hasText: /^已采纳$/ })).toHaveCount(1, { timeout: 15_000 });
      await expect(count(page)).toHaveText("1/2", { timeout: 15_000 });
      await head(page).getByRole("button", { name: "下一处", exact: true }).click();
      await expect(count(page)).toHaveText("2/2");

      /*
        —— ✓✓：第 1–2 处里还待处理的两条一次写进去；全部处理完：胶囊换成完成那一档、退出钮写着「退出」。——
        ~~「已采纳 3」~~：第 1 轮那两条采纳之后拿掉，队列里只剩第 2 轮（最近一轮）那一条、留着（作者 2026-10-12）。对话里三张卡照旧都是「已采纳」。
      */
      await expect(head(page).getByRole("button", { name: "连同前面的一起同意", exact: true })).toBeEnabled({ timeout: 15_000 });
      await head(page).getByRole("button", { name: "连同前面的一起同意", exact: true }).click();
      await expect(head(page)).toHaveAttribute("data-live-done", "", { timeout: 30_000 });
      await expect(sidebar(page).locator("[data-settled-tag]", { hasText: /^已采纳$/ })).toHaveCount(3);
      await expect(head(page).getByRole("button", { name: "退出 live mode", exact: true })).toHaveText("退出");
      await expect(card(page).locator("[data-live-panel-counts]")).toHaveText("待处理 0 · 已采纳 1 · 已拒绝 0 · 失败 0");
      await shootCard(page, "3-all-done.png");

      // —— 退出：真的退了；那一条只剩「提议 3 条」（没有「待处理」那一截、没有进入钮）；预览时那一串不在了。~~胶囊条回到「目前无待处理」~~（作者 11-15 删了那一条）。——
      await head(page).getByRole("button", { name: "退出 live mode", exact: true }).click();
      await expect(head(page)).toHaveCount(0);
      await expect(bar(page).locator("[data-proposal-toggle]")).toContainText("提议 3 条");
      await expect(bar(page).locator("[data-proposal-pending]")).toHaveCount(0);
      await expect(bar(page).getByRole("button", { name: "进入 live mode" })).toHaveCount(0);
      await expect(card(page)).toHaveCount(0);
    } finally {
      await world.dispose();
    }
  });
});

/*
 * ~~「协作栏拖到最窄（260）：抬头不横滚、不撑宽页面，批阅那一组折到第二行、照样能按」~~、~~「协作栏换到中间、那一格只有 288 宽：抬头不横滚、不撑宽
 * 页面」~~——量的是卡抬头里那一行的折法。作者 2026-10-14 胶囊挪到页面顶上，卡的抬头只剩「提议列表」和收起箭头；胶囊条窄了怎么收、横不横滚、和
 * 顶栏相不相交在 `live-capsule-bar.spec.ts`（「右边那一格拖到最窄」「宽度表」）。
 */
