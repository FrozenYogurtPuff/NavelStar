import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 「上下文」卡**收起时**那几行摘要怎么排（作者 09-30 贴了一行：「节拍进度（7 条）：铺垫：教室里的战力争论（225 字）、立人设：……
 * 上下文的节拍进度等字段显示现在是每行居中，并且auto wrap有问题，需要调整」），真浏览器里量——jsdom 不排版、不跑 Tailwind，「居中」
 * 「折到了哪」只有这里量得到：
 *
 * 1. 每一行摘要、每一颗名字：计算样式 `text-align` 是左对齐（`left` / `start`），不是居中（名字是按钮，按钮默认居中，一折行每一行
 *    都居中——作者看到的就是这个）；
 * 2. 节拍进度（列表型）一条一行：表题一行在前，各条的顶一条比一条低、左边对齐；
 * 3. 名字太长在自己那一行里折，「（N 字）」不挤到下一行开头：那个「（」左边还有字。
 *
 * 样例书第 3 章的三个节拍用真的写入端点改成长名字，创作页停在第 3 章，右边那一栏照默认宽（约 300px）。截图
 * `.tmp/context-kinds/4b-summary-after.png`（改前那一张 `4a-summary-before.png` 是同一套步骤在改之前的代码上截的）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/context-kinds");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

/** 作者那一章的节拍名就这么长（「立人设：'网文主角早就独断万古'」），再长一截，保证在窄栏里一定折行。 */
const LONG_BEATS: readonly [string, string][] = [
  ["b4", "铺垫：教室里的战力争论"],
  ["b5", "立人设：'网文主角早就独断万古'，然后在教室里跟所有人争论战力排行榜到底谁最强"],
  ["b6", "收束：'我避它锋芒？！'"],
];

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const contextCard = (page: Page) => page.getByRole("region", { name: "上下文" });

async function openCollapsedCard(page: Page) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const [id, title] of LONG_BEATS) {
    const response = await page.request.patch(`${world.baseURL}/api/beats/${id}`, { data: { title } });
    expect(response.ok()).toBe(true);
  }
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).first().click();
  await page.waitForLoadState("networkidle");
  if (!(await contextCard(page).isVisible())) {
    await sidebar(page).getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  await expect(contextCard(page)).toBeVisible();
  await expect(contextCard(page).getByRole("button", { name: /^上下文/ })).toHaveAttribute("aria-expanded", "false");
  await expect(contextCard(page).locator('[data-context-summary="beats"]')).toContainText("立人设");
  // 截图前把鼠标挪开：别让哪一颗名字带着悬停的下划线。
  await page.mouse.move(700, 500);
}

test("收起时的摘要：左对齐不居中；节拍进度一条一行；长名字在自己那一行里折、「（N 字）」不落到下一行开头", async ({ page }) => {
  await openCollapsedCard(page);
  const card = contextCard(page);
  await card.screenshot({ path: resolve(SHOTS, "4b-summary-after.png"), animations: "disabled" });

  // —— 1. 左对齐：每一行、每一颗名字。——
  const aligns = await card
    .locator("[data-context-summary], [data-context-summary] button")
    .evaluateAll((nodes) => nodes.map((node) => `${node.getAttribute("aria-label") ?? node.getAttribute("data-context-summary")}=${getComputedStyle(node).textAlign}`));
  expect(aligns.length).toBeGreaterThan(3);
  expect(aligns.filter((one) => !/=(left|start)$/.test(one))).toEqual([]);

  // —— 2. 节拍进度一条一行：表题在上面一行；各条一条比一条低、左边齐。——
  const beats = card.locator('[data-context-summary="beats"]');
  const items = beats.locator("[data-context-summary-item]");
  await expect(items).toHaveCount(3);
  const label = (await beats.locator("[data-context-summary-label]").boundingBox())!;
  const boxes = await items.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left };
    }),
  );
  expect(boxes[0].top).toBeGreaterThanOrEqual(label.y + label.height - 0.5);
  for (let index = 1; index < boxes.length; index += 1) {
    expect(boxes[index].top).toBeGreaterThanOrEqual(boxes[index - 1].bottom - 0.5);
    expect(Math.abs(boxes[index].left - boxes[0].left)).toBeLessThanOrEqual(0.5);
  }

  // —— 3. 长名字真折了行（不然下面问的是空话），而且每一条的「（」左边都还有字（没被挤到一行开头）。——
  // 一行 20px（`leading-5`）：高过 30 就是至少折成了两行。
  const heights = await items.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  expect(Math.max(...heights)).toBeGreaterThan(30);
  const openingAtLineStart = await items.evaluateAll((nodes) =>
    nodes.flatMap((node) => {
      const text = node.textContent ?? "";
      const at = text.lastIndexOf("（");
      if (at <= 0) return [`没有「（」：${text}`];
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let seen = 0;
      for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) {
        const length = current.textContent?.length ?? 0;
        if (at < seen + length) {
          const range = document.createRange();
          range.setStart(current, at - seen);
          range.setEnd(current, at - seen + 1);
          const mark = range.getBoundingClientRect();
          const start = node.getBoundingClientRect().left;
          return mark.left - start < 2 ? [text] : [];
        }
        seen += length;
      }
      return [`找不到那个「（」：${text}`];
    }),
  );
  expect(openingAtLineStart).toEqual([]);
});

/*
  「选区邻近」（~~光标前后原文~~，作者 09-30：「改成选区邻近：显示选区文本，超过3行显示的时候截断（实际上不截断）」）：收起时画的是
  那几段的原文；**屏幕上**一段最多 3 行，DOM 里是整段；点一下展开看全。样例书第 4 章是空的：用真的写入端点写一段很长的、一段短的。
*/
const LONG_PARAGRAPH =
  "火是从南市西头那排油坊烧起来的，巡夜司的人赶到时半条街已经红了。沈砚站在风口上看着火势往北衙那边卷，" +
  "心里想的却是那封还没拆的信：信封上的青绫纸和油坊账房里那一摞是同一批，他在火光里看得清清楚楚。" +
  "程录事从人群后面挤过来，说火是意外，油坊的伙计打翻了灯。沈砚没接话，只问他三年前北衙抄档那一批纸，是谁经的手。";
const SHORT_PARAGRAPH = "程录事没有回答。";

test("「选区邻近」收起时是那几段原文：长的那一段屏幕上只占 3 行、DOM 里整段；点一下展开看全、再点收回", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const response = await page.request.put(`${world.baseURL}/api/chapters/c4/text`, {
    data: { text: `${LONG_PARAGRAPH}\n${SHORT_PARAGRAPH}` },
  });
  expect(response.ok()).toBe(true);
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByRole("complementary").first().getByText("南市", { exact: true }).first().click();
  await page.waitForLoadState("networkidle");
  if (!(await contextCard(page).isVisible())) {
    await sidebar(page).getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  const card = contextCard(page);
  await expect(card.getByRole("button", { name: /^上下文/ })).toHaveAttribute("aria-expanded", "false");
  const line = card.locator('[data-context-summary="passage"]');
  await expect(line.locator("[data-context-summary-label]")).toHaveText(/^选区邻近（\d+ 条）$/);
  // 原文，不是段号清单。
  await expect(line).not.toContainText("第 1 段");
  const texts = line.locator("[data-passage-text]");
  await expect(texts).toHaveCount(2);
  await expect(line.locator("[data-passage-here] [data-passage-text]")).toHaveText(LONG_PARAGRAPH);
  await page.mouse.move(700, 500);
  await card.screenshot({ path: resolve(SHOTS, "5a-passage-clamped.png"), animations: "disabled" });

  // 长的那一段：屏幕上 3 行（一行 20px），截断是 CSS 的多行截断（3 行）；DOM 里一字不少。
  const long = texts.first();
  const measure = () =>
    long.evaluate((node) => ({
      height: node.getBoundingClientRect().height,
      clamp: getComputedStyle(node).getPropertyValue("-webkit-line-clamp"),
      full: node.scrollHeight,
      text: node.textContent,
    }));
  const clamped = await measure();
  expect(clamped.text).toBe(LONG_PARAGRAPH);
  expect(clamped.clamp).toBe("3");
  expect(clamped.height).toBeLessThanOrEqual(61);
  expect(clamped.height).toBeGreaterThan(40);
  // 整段本来远不止 3 行：真的截了显示（不然这一条问的是空话）。
  expect(clamped.full).toBeGreaterThan(80);

  // 点一下展开看全（卡照旧收着），再点收回。
  await line.getByRole("button", { name: "展开 第 1 段（光标在这里）" }).click();
  const opened = await measure();
  expect(opened.clamp).not.toBe("3");
  expect(opened.height).toBeGreaterThan(80);
  await expect(card.getByRole("button", { name: /^上下文/ })).toHaveAttribute("aria-expanded", "false");
  await page.mouse.move(700, 500);
  await card.screenshot({ path: resolve(SHOTS, "5b-passage-expanded.png"), animations: "disabled" });
  await line.getByRole("button", { name: "收起 第 1 段（光标在这里）" }).click();
  expect((await measure()).height).toBeLessThanOrEqual(61);
});
