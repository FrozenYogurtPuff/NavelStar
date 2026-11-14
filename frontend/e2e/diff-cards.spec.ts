import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 协作栏改动卡也按句判（CONTROL 10-07，接作者那一句：「只有一小块改得很碎 可以这一小块（如当前句）先红后绿。」）。
 *
 * ~~卡对整条改动判一次~~：`diff-sentence-stack` 那一单截图里右栏那张卡——一长段里只有第二句碎，几处改动挤在一起，整条翻成了上下对照。
 * 真跑：AI 真提一条正文改写（走 `/agent/chat` 记下）——样例包第 3 章第 9 段（四句），第一句换一个词、第二句改碎。不进 live，在侧栏
 * 那张卡上点「展开」看：
 *
 * 1. **缺省（自动）**：卡上只有第二句原句（红、删除线）紧跟改后那一句（绿），就地在这一段里；那一块的字就是那一句，这一段别的字不在
 *    里面；第一句那个词逐字；「显示方式」亮「逐字」。
 * 2. **手动「对照」**：整条原文在上、改后在下（「原文」「修改后」两行小字），没有按句那两块。
 * 3. **手动「逐字」**：整条逐字交错，那一句也拆成一处处红绿。
 *
 * 不拦网络（README 第 1 条）。截图放 `.tmp/diff-cards/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/diff-cards");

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

// 侧栏上半是「上下文」那一格，900 高的窗口里「对照」那一档（原文、修改后两整段）在卡底被切掉一截：截图要整张卡。
test.use({ viewport: { width: 1440, height: 1300 } });

/** 样例包第 3 章第 9 段：四句。 */
const LONG = "伍长应声下去。廊下只剩雨后的滴水和远处隐约的铜铃声。沈砚没有立刻回值房。他在想那张纸——以及纸背后那个人为什么此刻才肯让他看见。";
const DRIP = ["廊下只剩雨后的滴水和远处隐约的铜铃声。", "廊上只余檐角漏雨和更远处若有若无的铃响。"] as const;
const AFTER = LONG.replace("下去", "退下").replace(DRIP[0], DRIP[1]);

/** 侧栏里那一轮的那张卡，展开。 */
async function openCard(page: Page): Promise<Locator> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const card = sidebar.locator('li[data-card-kind="text.replace"]');
  await expect(card).toHaveCount(1, { timeout: 60_000 });
  await card.getByRole("button", { name: "展开", exact: true }).click();
  await expect(card.getByRole("group", { name: "显示方式" })).toBeVisible();
  return card;
}

const pressed = (card: Locator) => card.getByRole("group", { name: "显示方式" }).locator('button[aria-pressed="true"]');

async function shoot(page: Page, card: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(700, 1290);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
  await card.screenshot({ path: resolve(SHOTS, name.replace(".png", "-card.png")), animations: "disabled" });
}

test("改动卡：缺省只那一句先红后绿、就地在段里；手动「对照」整条上下；手动「逐字」整条逐字", async ({ page, world }) => {
  await proposeTextRounds(world, {
    threadId: "e2e-diff-cards",
    chapterId: "c3",
    rounds: [[{ exact: LONG, text: AFTER }]],
  });
  const card = await openCard(page);

  // —— 1. 缺省（自动）——
  await expect(pressed(card)).toHaveText("逐字");
  const groups = card.locator("[data-stacked]");
  await expect(groups).toHaveCount(2);
  await expect(card.getByRole("group", { name: "原文" })).toHaveText(DRIP[0]);
  await expect(card.getByRole("group", { name: "改后" })).toHaveText(DRIP[1]);
  await expect(card.locator('[data-stacked-scope="sentence"]')).toHaveCount(2);
  await expect(card.locator("[data-stacked-gap]")).toHaveCount(0);
  await expect(card.getByText("修改后", { exact: true })).toHaveCount(0);
  // 第一句那个词逐字：删的「去」、加的「退」在那两块外面；后两句原样，也在外面。
  await expect(card.locator('[data-diff="removed"]:not([data-stacked])')).toHaveText(["去"]);
  await expect(card.locator('[data-diff="added"]:not([data-stacked])')).toHaveText(["退"]);
  await expect(card).toContainText("沈砚没有立刻回值房。他在想那张纸");
  const layout = await card.evaluate((root) => {
    const before = root.querySelector<HTMLElement>('[data-stacked="before"]')!;
    const after = root.querySelector<HTMLElement>('[data-stacked="after"]')!;
    const paragraph = before.closest("p")!.getBoundingClientRect();
    // 「原文」那一块前面紧挨着的那个字：上一句的句号。
    const previous = before.previousElementSibling!;
    const text = [...previous.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).at(-1) as Text;
    const range = document.createRange();
    range.setStart(text, text.data.length - 1);
    range.setEnd(text, text.data.length);
    const dot = range.getBoundingClientRect();
    const span = document.createRange();
    span.setStartBefore(before);
    span.setEndAfter(after);
    const first = before.getClientRects()[0];
    return {
      dot: { top: dot.top, right: dot.right, text: text.data.at(-1) },
      first: { top: first.top, left: first.left },
      lineStart: paragraph.left,
      adjacent: before.nextElementSibling === after,
      covered: span.toString(),
      decoration: [getComputedStyle(before).textDecorationLine, getComputedStyle(after).textDecorationLine],
    };
  });
  // 那一块的字就是那一句（原句 + 改后），别的一个字不在里面；原句紧跟改后。
  expect(layout.covered).toBe(DRIP[0] + DRIP[1]);
  expect(layout.adjacent).toBe(true);
  expect(layout.decoration[0]).toContain("line-through");
  expect(layout.decoration[1]).not.toContain("line-through");
  // 就地在段里：原句接着上一句的句号排（同一行、在它右边）；正好折行的话，就从下一行的行首起。
  expect(layout.dot.text).toBe("。");
  if (Math.abs(layout.first.top - layout.dot.top) < 2) expect(layout.first.left).toBeGreaterThanOrEqual(layout.dot.right - 1);
  else expect(Math.abs(layout.first.left - layout.lineStart)).toBeLessThan(2);
  await shoot(page, card, "1-auto.png");

  // —— 2. 手动「对照」：整条上下 ——
  await card.getByRole("group", { name: "显示方式" }).getByRole("button", { name: "对照" }).click();
  await expect(pressed(card)).toHaveText("对照");
  await expect(card.locator("[data-stacked]")).toHaveCount(0);
  await expect(card.getByText("原文", { exact: true })).toBeVisible();
  await expect(card.getByText("修改后", { exact: true })).toBeVisible();
  const original = card.getByText("原文", { exact: true }).locator("xpath=following-sibling::*[1]");
  const revised = card.getByText("修改后", { exact: true }).locator("xpath=following-sibling::*[1]");
  await expect(original).toHaveText(LONG);
  await expect(revised).toHaveText(AFTER);
  const [top, bottom] = [await original.boundingBox(), await revised.boundingBox()];
  expect(bottom!.y).toBeGreaterThan(top!.y + top!.height - 1);
  await shoot(page, card, "2-manual-stacked.png");

  // —— 3. 手动「逐字」：整条逐字交错 ——
  await card.getByRole("group", { name: "显示方式" }).getByRole("button", { name: "逐字" }).click();
  await expect(pressed(card)).toHaveText("逐字");
  await expect(card.locator("[data-stacked]")).toHaveCount(0);
  await expect(card.getByText("修改后", { exact: true })).toHaveCount(0);
  // 那一句拆成了一处处：删掉的不止一截、而且没有哪一截是整句。
  const struck = await card.locator(".line-through").allTextContents();
  expect(struck.length).toBeGreaterThan(2);
  expect(struck).not.toContain(DRIP[0]);
  await shoot(page, card, "3-manual-inline.png");
});
