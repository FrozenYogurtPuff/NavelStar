import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 气泡抬头在窄侧栏里（作者 10-27：「侧边栏较窄的时候，第 1 轮 · 第1章 第十四级台阶与公款报销 · 刚刚 会超过容器，模型名 gemini-4-argon 会挤压到极大的
 * 高度，请重新调整」；单子 order-fe-round-head-narrow，排法 CONTROL 定）：
 *
 * - 轮次、时间永远完整；章名（钉在哪）是唯一能缩的那一段，缩了截成省略号、`title` 看全名；
 * - 模型名永远一行，放不下整个挪到第二行，第二行也放不下就截、`title` 看全名；档位那一段照旧能折到第二行；
 * - 整个抬头最多两行，不冲出气泡、页面不横滚；放得下的时候照旧一行。
 *
 * ~~`ai-modes.spec.ts` 那条 260px~~（fe 10-27 `bce8ac7`）：用的是样书短章名、假模型的短名字，没撞上长章名把模型名挤成一个字一行。这一份按三种侧栏宽
 * （260 最窄 / 316 缺省 / 520 宽）× 两种章名（作者那一章的名字、再长一截）× 两种模型名（`gemini-4-argon`、`claude-opus-5-5-thinking-high`）各发一轮量。
 *
 * 量的是会坏的那几个元素本身（盒子、算出来的高），不是看类名：「不横滚」量不出溢进兄弟那一格，所以另量两两不相交。真浏览器、产品原样的后端
 * （`startSampleWorld`），模型是本机的假服务商（`lib/fakeChatProvider.ts`，回的模型名就是请求里那一个）。截图在仓库根的 `.tmp/round-head/`。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/round-head");

const GEMINI = "gemini-4-argon";
const CLAUDE = "claude-opus-5-5-thinking-high";
const MODELS = [GEMINI, CLAUDE];
/** 作者截图里那一章的名字；第 3 章改成它。 */
const AUTHOR_TITLE = "第十四级台阶与公款报销";
/** 再长一截：316 也放不下一行。 */
const LONG_TITLE = "第十四级台阶与公款报销：北衙内库领纸簿上按过手印的那一页";

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(MODELS);
    try {
      await use(provider);
    } finally {
      await provider.close();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
// 两倍像素：截图要给作者看。量的是 CSS 像素，不受它影响。
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type Box = { x: number; y: number; width: number; height: number };
const apart = (a: Box, b: Box) => a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5;
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box, "量不到").not.toBeNull();
  return box as Box;
}

/**
 * 第 3 章改名、这本书换成这个模型，打开页面进第 3 章，开一条新对话发一句，等这一轮收尾（用量那一行定下来：抬头上的档、模型名都是那时候齐的）。
 * 每一次都是一条新对话的第一轮：只有第一轮（和换了焦点的那一轮）抬头上印钉在哪。
 */
async function oneRound(page: Page, world: World, provider: FakeChatProvider, title: string, model: string): Promise<Locator> {
  await api(world, "PATCH", "/chapters/c3", { title });
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: `p1:${model}`, reasoningEffort: "medium" });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(title, { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "对这一章说点什么" })).toBeVisible();
  await sidebar(page).getByRole("button", { name: "＋ 新对话" }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("看看这一章");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const round = rounds(page).first();
  await expect(round.getByText(`收到（${model}）。`, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(round.locator("[data-round-usage]:not([data-round-usage-live])").first()).toBeVisible({ timeout: 30_000 });
  await expect(round.locator("[data-round-head] [data-round-model]")).toHaveText(model);
  await expect(round.locator("[data-round-head] [data-round-mode]")).toHaveText("允许修改·复核");
  return round;
}

type Measured = { lines: number; focusTruncated: boolean; modelTruncated: boolean; tailBelow: boolean };

/** 单子判据那几样，每一种组合都量。交回几行、章名 / 模型名截了没有、第二段在不在第二行。 */
async function measure(page: Page, round: Locator, title: string, model: string, label: string): Promise<Measured> {
  const head = round.locator("[data-round-head]");
  const [headBox, roundBox] = await Promise.all([boxOf(head), boxOf(round)]);
  const lineHeight = await head.evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight));
  const rowGap = await head.evaluate((element) => Number.parseFloat(getComputedStyle(element).rowGap) || 0);
  expect(lineHeight, `${label}：抬头的行高`).toBeGreaterThan(10);

  // 不比气泡宽、不冲出去；页面、对话那一栏都不横滚。
  expect(inside(headBox, roundBox), `${label}：抬头 ${JSON.stringify(headBox)} 冲出气泡 ${JSON.stringify(roundBox)}`).toBe(true);
  const [paneScroll, paneClient] = await sidebar(page).locator('[data-collab-scroll="live"]').evaluate((element) => [element.scrollWidth, element.clientWidth]);
  expect(paneScroll, `${label}：对话那一栏横滚`).toBeLessThanOrEqual(paneClient);
  const pageScroll = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(pageScroll[0], `${label}：页面横滚`).toBeLessThanOrEqual(pageScroll[1]);

  // 模型名一行（算出来的高，不看类名）；整个抬头最多两行。
  const modelEl = head.locator("[data-round-model]");
  const modelBox = await boxOf(modelEl);
  expect(modelBox.height, `${label}：模型名高 ${modelBox.height}，一行是 ${lineHeight}`).toBeLessThanOrEqual(lineHeight + 0.5);
  expect(headBox.height, `${label}：抬头高 ${headBox.height}，两行是 ${2 * lineHeight + rowGap}`).toBeLessThanOrEqual(2 * lineHeight + rowGap + 0.5);

  // 轮次、时间那几个字完整：盒子在抬头里、没被裁（自己的内容宽 ≤ 盒子宽）。
  for (const [name, selector] of [["轮次", "[data-round-ordinal]"], ["时间", "[data-round-time]"]] as const) {
    const part = head.locator(selector);
    const box = await boxOf(part);
    expect(inside(box, headBox), `${label}：${name} ${JSON.stringify(box)} 不在抬头 ${JSON.stringify(headBox)} 里`).toBe(true);
    const [scroll, client] = await part.evaluate((element) => [element.scrollWidth, element.clientWidth]);
    expect(scroll, `${label}：${name}被裁了`).toBeLessThanOrEqual(client);
  }
  await expect(head.locator("[data-round-ordinal]")).toHaveText("第 1 轮");
  await expect(head.locator("[data-round-time]")).toHaveText(/^ · \S/);

  // 章名、模型名 title 是全名（截不截都给）；截了的认得出来。
  const focus = head.locator("[data-round-focus]");
  const fullFocus = (await focus.textContent()) ?? "";
  expect(fullFocus, `${label}：钉在哪那一格是这一章`).toContain(title);
  await expect(focus).toHaveAttribute("title", fullFocus);
  await expect(modelEl).toHaveAttribute("title", model);
  const truncated = (locator: Locator) => locator.evaluate((element) => element.scrollWidth > element.clientWidth + 0.5);

  // 几格两两不相交：溢进兄弟那一格时「不横滚」照样成立。
  const parts: [string, Box][] = [
    ["轮次", await boxOf(head.locator("[data-round-ordinal]"))],
    ["章名", await boxOf(focus)],
    ["时间", await boxOf(head.locator("[data-round-time]"))],
    ["档位", await boxOf(head.locator("[data-round-mode]"))],
    ["模型名", modelBox],
  ];
  for (let i = 0; i < parts.length; i += 1) {
    for (let j = i + 1; j < parts.length; j += 1) {
      expect(apart(parts[i][1], parts[j][1]), `${label}：${parts[i][0]} ${JSON.stringify(parts[i][1])} 压着${parts[j][0]} ${JSON.stringify(parts[j][1])}`).toBe(true);
    }
  }

  const ordinalBox = parts[0][1];
  return {
    lines: Math.round((headBox.height + rowGap) / (lineHeight + rowGap)),
    focusTruncated: await truncated(focus),
    modelTruncated: await truncated(modelEl),
    tailBelow: modelBox.y >= ordinalBox.y + ordinalBox.height - 0.5,
  };
}

async function shoot(round: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await round.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 这一宽度下四种组合各发一轮、各量一遍。`rightWidth` 为 `null` 是缺省宽（不写）。 */
async function runWidth(page: Page, world: World, provider: FakeChatProvider, rightWidth: number | null, expected: number) {
  if (rightWidth !== null) {
    // 带迁移记号：没记号的 316 会被读成 400（作者 11-14，单子 order-collab-layout-abcf · A；`appearance.ts` 的 `rightWidthMigrated`）。
    await page.addInitScript((width) => {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: width, rightWidthMigrated: true }));
    }, rightWidth);
  }
  const results: Record<string, Measured> = {};
  for (const title of [AUTHOR_TITLE, LONG_TITLE]) {
    for (const model of MODELS) {
      const round = await oneRound(page, world, provider, title, model);
      expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(expected);
      const key = `${expected}px · ${title === LONG_TITLE ? "长章名" : "作者那一章"} · ${model}`;
      results[key] = await measure(page, round, title, model, key);
      await shoot(round, `${expected}-${title === LONG_TITLE ? "long" : "author"}-${model === GEMINI ? "gemini" : "claude"}.png`);
    }
  }
  return results;
}

test("侧栏最窄 260px：长章名截成省略号、title 是全名；模型名一行，挪到第二行、放不下就截；抬头两行、不冲出气泡", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  const results = await runWidth(page, world, provider, 260, 260);
  for (const [key, one] of Object.entries(results)) {
    // 这么窄，第二段（档位 + 模型名）都在第二行。
    expect(one.lines, key).toBe(2);
    expect(one.tailBelow, key).toBe(true);
  }
  // 长章名在第一行放不下：截了（title 是全名，上面量过）。
  expect(results[`260px · 长章名 · ${GEMINI}`].focusTruncated).toBe(true);
  expect(results[`260px · 长章名 · ${CLAUDE}`].focusTruncated).toBe(true);
  // 长模型名在第二行也放不下：截了，没有折。
  expect(results[`260px · 作者那一章 · ${CLAUDE}`].modelTruncated).toBe(true);
});

test("316px（11-14 之前的缺省宽）：同样不冲出、最多两行；作者那一章的名字在第一行放得下就不截", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  // ~~`null`（缺省宽，不写）~~：缺省 11-14 起是 400，这一条照旧量 316。
  const results = await runWidth(page, world, provider, 316, 316);
  expect(results[`316px · 作者那一章 · ${GEMINI}`].focusTruncated).toBe(false);
  expect(results[`316px · 作者那一章 · ${GEMINI}`].modelTruncated).toBe(false);
  expect(results[`316px · 长章名 · ${GEMINI}`].focusTruncated).toBe(true);
});

test("宽 520px：放得下就一行（作者那一章 + gemini-4-argon），不无缘无故折；放不下照样两行、不冲出", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  const results = await runWidth(page, world, provider, 520, 520);
  const fits = results[`520px · 作者那一章 · ${GEMINI}`];
  expect(fits.lines).toBe(1);
  expect(fits.focusTruncated).toBe(false);
  expect(fits.modelTruncated).toBe(false);
  expect(results[`520px · 长章名 · ${CLAUDE}`].lines).toBeLessThanOrEqual(2);
});
