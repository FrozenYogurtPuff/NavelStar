import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 协作栏那张「live mode」卡的抬头那一行（2026-10-05，作者：「live mode的胶囊合并到侧边栏的 live mode section 中，拼到红框的地方里。最好
 * 重新设计这个卡片的标题部分，显示胶囊的按钮内容，将livemode、条数等拼配到一行中。」）。真后端、真浏览器：
 *
 * - 不在预览：`live mode` ·「待处理 N 条」·「进入」，没有收起箭头；
 * - 预览中：`live mode` · ‹ n/N › · ✓ ✓✓ ✕ 重新抽卡 · 退出 · 收起箭头（~~✎~~，作者 10-11），**协作栏正常宽（316）一行放得下**，每一颗点了都
 *   生效（下一处真的跳、✓ 真的采纳落盘、✓✓ 真的一次写进去、「重新抽卡」的框在卡里展开、退出真的退；~~✕ 的理由框~~ 作者 10-11 撤了，✕ 点一下
 *   就放弃，见 `live-queue.spec.ts`）；卡里只有这一组批阅按钮；
 * - 收起只收下面的计数和队列，抬头那一行照样在、按钮照样能按；
 * - 拖到最窄（260）、换位置后在中间（288）：外面会滚的各层都不横滚，页面不被撑宽（量法同 `collab-markdown.spec.ts`），批阅那一组折到
 *   第二行。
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
const card = (page: Page) => sidebar(page).getByRole("region", { name: "live mode 进度" });
const head = (page: Page) => page.getByRole("group", { name: "live mode 导航" });
const count = (page: Page) => head(page).locator("[data-live-count]");

/** 到创作页第 3 章、从历史目录进这段对话，等卡上「待处理 3 条」。 */
async function openConversation(page: Page) {
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(card(page).getByText("待处理 3 条", { exact: true })).toBeVisible({ timeout: 30_000 });
}

/** 进入 live mode，停在 1/3，等批阅入口登记上来（✓ 按得下去）。 */
async function enter(page: Page) {
  await card(page).getByRole("button", { name: "进入 live mode" }).click();
  await expect(count(page)).toHaveText("1/3");
  await expect(head(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
}

/** 截卡那一块（上下各留一点边），鼠标先挪开、过渡冻住。 */
async function shootCard(page: Page, name: string) {
  await page.mouse.move(2, 2);
  const found = await card(page).boundingBox();
  if (found === null) throw new Error("量不到 live 卡");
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

  test("不在预览 → 进入；抬头一行里 n/N、前后、✓ ✓✓ ✕ 重新抽卡、退出各自生效；卡里只有这一组；收起后抬头照样能按；全部处理完；退出", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const world = await startSampleWorld();
    try {
      await threeEdits(world);
      await page.goto(world.baseURL);
      await openConversation(page);

      // —— 不在预览：「待处理 3 条」+「进入」，没有收起箭头，没有导航那一行。——
      await expect(head(page)).toHaveCount(0);
      const idle = card(page).locator("[data-live-head]");
      await expect(idle).toHaveText("live mode待处理 3 条进入");
      await expect(card(page).getByRole("button", { name: /队列/ })).toHaveCount(0);
      await shootCard(page, "1-not-previewing.png");

      // —— 进入：一行放得下，按钮都在这一行里。——
      await enter(page);
      expect(await card(page).getByRole("group", { name: "live mode 导航" }).count()).toBe(1);
      for (const name of ["上一处", "下一处", "应用", "一次同意到这一条", "放弃", "重新抽卡", "退出 live mode", "收起队列"]) {
        await expect(head(page).getByRole("button", { name, exact: true }), name).toBeVisible();
      }
      const wide = await measureHead(head(page));
      expectNoSideways(wide);
      expect(wide.deckTop, JSON.stringify(wide)).toBe(wide.countTop);
      expect(wide.exitTop, JSON.stringify(wide)).toBe(wide.countTop);
      // 卡里只有这一组批阅按钮（~~「第 i / N 处」那一行另有一组~~），也不再单写一行「第 i / N 处」。
      for (const name of ["应用", "放弃", "重新抽卡"]) {
        await expect(card(page).getByRole("button", { name, exact: true }), name).toHaveCount(1);
      }
      await expect(card(page).getByText(/第 \d+ \/ \d+ 处/)).toHaveCount(0);
      await shootCard(page, "2-previewing.png");

      // —— 前后跳：真的换处——队列里亮的那一行跟着走，正文上画的那一份跟着换。——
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

      // —— 重新抽卡（~~✎~~）：框在卡里、抬头下面展开（不弹出来），Esc 收掉、什么都没发。~~✕ 也开一个理由框~~（作者 10-11 撤了）。——
      await head(page).getByRole("button", { name: "重新抽卡", exact: true }).click();
      const revise = card(page).getByRole("textbox", { name: "重新抽卡" });
      await expect(revise).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(revise).toHaveCount(0);
      await expect(card(page).locator('[data-live-queue-status="pending"]')).toHaveCount(3);

      // —— 收起：计数、多选、队列收掉，抬头那一行和按钮照样在。——
      await head(page).getByRole("button", { name: "收起队列", exact: true }).click();
      await expect(card(page).locator("[data-live-queue]")).toHaveCount(0);
      await expect(card(page).locator("[data-live-panel-counts]")).toHaveCount(0);
      await expect(card(page).getByRole("button", { name: "多选" })).toHaveCount(0);
      await expect(head(page).getByRole("button", { name: "展开队列", exact: true })).toHaveAttribute("aria-expanded", "false");
      await shootCard(page, "4-collapsed.png");

      /*
        收着按 ✓：真的采纳（侧栏那张卡变「已采纳」），记下之后自己跳到下一条待处理的。~~「2/3」~~——第 1 条是第 1 轮的、最近一轮是
        第 2 轮：采纳之后从队列里拿掉（作者 2026-10-12），光标停在原来的第 2 条上：「1/2」。
      */
      await head(page).getByRole("button", { name: "应用", exact: true }).click();
      await expect(sidebar(page).locator("[data-settled-tag]", { hasText: /^已采纳$/ })).toHaveCount(1, { timeout: 15_000 });
      await expect(count(page)).toHaveText("1/2", { timeout: 15_000 });
      // 收着按下一处：真的跳。
      await head(page).getByRole("button", { name: "下一处", exact: true }).click();
      await expect(count(page)).toHaveText("2/2");
      await expect(card(page).locator("[data-live-queue]")).toHaveCount(0);

      /*
        —— ✓✓：第 1–2 处里还待处理的两条一次写进去；全部处理完：抬头换成完成那一档、退出钮写着「退出」。——
        ~~「已采纳 3」~~：第 1 轮那两条采纳之后拿掉，队列里只剩第 2 轮（最近一轮）那一条、留着（作者 2026-10-12）。侧栏三张卡照旧都是「已采纳」。
      */
      await expect(head(page).getByRole("button", { name: "一次同意到这一条", exact: true })).toBeEnabled({ timeout: 15_000 });
      await head(page).getByRole("button", { name: "一次同意到这一条", exact: true }).click();
      await expect(head(page)).toHaveAttribute("data-live-done", "", { timeout: 30_000 });
      await expect(sidebar(page).locator("[data-settled-tag]", { hasText: /^已采纳$/ })).toHaveCount(3);
      await expect(head(page).getByRole("button", { name: "退出 live mode", exact: true })).toHaveText("退出");
      await head(page).getByRole("button", { name: "展开队列", exact: true }).click();
      await expect(card(page).locator("[data-live-panel-counts]")).toHaveText("待处理 0 · 已采纳 1 · 已拒绝 0 · 失败 0");
      await shootCard(page, "3-all-done.png");

      // —— 退出：真的退了，卡回到「没有待处理的提议」。——
      await head(page).getByRole("button", { name: "退出 live mode", exact: true }).click();
      await expect(head(page)).toHaveCount(0);
      await expect(card(page).locator("[data-live-head]")).toHaveText("live mode没有待处理的提议");
    } finally {
      await world.dispose();
    }
  });
});

test("协作栏拖到最窄（260）：抬头不横滚、不撑宽页面，批阅那一组折到第二行、照样能按", async ({ page }) => {
  test.setTimeout(120_000);
  const world = await startSampleWorld();
  try {
    await threeEdits(world);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
    });
    await page.goto(world.baseURL);
    expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(260);
    await openConversation(page);
    await enter(page);

    const seen = await measureHead(head(page));
    expectNoSideways(seen);
    // 批阅那一组在第二行；退出、收起箭头还在第一行（和计数同一行）。
    expect(seen.deckTop, JSON.stringify(seen)).toBeGreaterThan(seen.countTop);
    expect(seen.exitTop, JSON.stringify(seen)).toBe(seen.countTop);
    await shootCard(page, "5-260-wide.png");

    // 第二行那几颗照样按得到：✓ 真的采纳。~~「2/3」~~：第 1 轮的那一条采纳之后拿掉（作者 2026-10-12）。
    await head(page).getByRole("button", { name: "应用", exact: true }).click();
    await expect(sidebar(page).locator("[data-settled-tag]", { hasText: /^已采纳$/ })).toHaveCount(1, { timeout: 15_000 });
    await expect(count(page)).toHaveText("1/2", { timeout: 15_000 });
    expectNoSideways(await measureHead(head(page)));
  } finally {
    await world.dispose();
  }
});

test("协作栏换到中间、那一格只有 288 宽：抬头不横滚、不撑宽页面", async ({ page }) => {
  test.setTimeout(120_000);
  const world = await startSampleWorld();
  try {
    await threeEdits(world);
    // 窗口 1100、换过位置、右边那一格 580：中间的协作栏 1100 − 232（左栏）− 580 = 288（同 `collab-markdown.spec.ts`）。
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ panesSwapped: true, rightWidthSwapped: 580 }));
    });
    await page.goto(world.baseURL);
    await openConversation(page);
    expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(288);
    await enter(page);
    expectNoSideways(await measureHead(head(page)));
  } finally {
    await world.dispose();
  }
});
