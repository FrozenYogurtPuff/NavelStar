import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { startFakeChatProvider, type ChatSeen, type FakeChatProvider } from "./lib/fakeChatProvider";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 输入框里打 @ 引用设定卡、章节、节点（作者 11-14 批，单子 order-collab-layout-abcf · F）：真浏览器、产品原样的后端（样书，不读 ./data），模型是本机的假服务商
 * （`lib/fakeChatProvider.ts`，记下每一次请求里 user 那几条的字——开场清单就在里面）。
 *
 * - @北衙 选中：上下文清单里手动加了它、输入框上面那排多一枚「北衙 ×」、框里那截 @ 收掉；发一句，那一轮请求里有北衙的内容；× 移除后下一轮没有。
 *   北衙的退场时间先改到「入司夜」：第 3 章（青绫抵司）时它已经退场，清单自己不会带它——不这样的话样书第 3 章本来就带着全部设定卡，「请求里有它」问不出东西。
 * - Esc 关选单、框里的字原样留着；中文输入法拼字时（CDP 起的真 composition）选单不弹、拼完的字一个不少，拼完才按拼出来的字搜。
 * 截图在 `.tmp/at-mention/`（1440 宽）。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/at-mention");
const MODELS = ["model-a"];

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

test.use({ viewport: { width: 1440, height: 900 } });

/** 北衙那张卡的说明里的一句（只在这张卡的内容里，正文、节点里都没有）。 */
const BEIYA = "文官档案所在";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const box = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const menu = (page: Page): Locator => page.getByRole("listbox", { name: "引用到上下文" });

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function useFakeModel(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

async function openChapter(page: Page, title: string) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(title, { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
}

/** 发一句，等这一轮收尾；交回这一轮那一次带工具的请求（同 `rules-scope.spec.ts`）。 */
async function send(page: Page, provider: FakeChatProvider, words: string): Promise<ChatSeen> {
  const before = provider.seen.length;
  const roundsBefore = await rounds(page).count();
  await box(page).fill(words);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const round = rounds(page).nth(roundsBefore);
  await expect(round.getByText("收到（model-a）。", { exact: true })).toBeVisible({ timeout: 30_000 });
  const asked = provider.seen.slice(before).filter((one) => one.tools.length > 0);
  expect(asked.length, "这一轮没有一次带工具的请求").toBeGreaterThan(0);
  return asked[0];
}

/** 「不弹」要等一拍再数：选单要是会弹，这时候已经画出来了。 */
const twoFrames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("@北衙：选中后清单里手动加了它、上面那排多一枚，框里那截 @ 收掉；发一句那一轮请求里有它的内容；× 移除后下一轮没有", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await useFakeModel(world, provider);
  await api(world, "PATCH", "/cards/concept/k4/existence", { existsUntil: "t1" });
  await page.goto("/");
  await openChapter(page, "青绫纸");
  // 停在协作主页上（还没有对话）：那一句后面先接「，发出去会开一个新对话」（作者 11-15，单子 order-tabs 5.1）。
  await expect(box(page)).toHaveAttribute("placeholder", "对这一章说点什么，发出去会开一个新对话，输入 @ 引用设定或章节…");
  await page.mouse.move(2, 2);
  await shoot(page, "0-提示.png");

  // 不 @ 的那一轮：清单里没有北衙（第 3 章时它已经退场）。
  const plain = await send(page, provider, "看看这一章");
  expect(plain.userText).not.toContain(BEIYA);

  await box(page).click();
  await page.keyboard.type("看看@北衙");
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole("option").first()).toHaveText(/^北衙/);
  await shoot(page, "1-打@北衙.png");
  await page.keyboard.press("Enter");
  await expect(menu(page)).toHaveCount(0);
  await expect(box(page)).toHaveValue("看看");
  const chip = sidebar(page).locator('[data-context-pinned="card:k4"]');
  await expect(chip).toContainText("北衙");
  // 清单里：设定那一段多了北衙，是手动加的那一条（点「共 N 项」看）。~~摊开卡在侧栏里、再点一次收起~~：第二期 2d 是盖在整页上的弹窗，在弹窗里找、点「关闭上下文」关上。
  await sidebar(page).locator('[data-context-chip="total"]').click();
  const contextDialog = page.getByRole("dialog", { name: "上下文" });
  await expect(contextDialog.locator('[data-context-entry="card:k4"]').first()).toBeVisible();
  await contextDialog.getByRole("button", { name: "关闭上下文" }).click();
  await expect(contextDialog).toHaveCount(0);
  await page.mouse.move(2, 2);
  await shoot(page, "2-选中以后.png");

  const withIt = await send(page, provider, "北衙那边怎么写");
  expect(withIt.userText).toContain(BEIYA);

  await chip.getByRole("button", { name: "从上下文移除「北衙」", exact: true }).click();
  await expect(chip).toHaveCount(0);
  const without = await send(page, provider, "再看看");
  expect(without.userText).not.toContain(BEIYA);
});

test("Esc 关选单、框里的字原样留着；中文输入法拼字时选单不弹、拼完的字一个不少，拼完才按拼出来的字搜", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "青绫纸");
  await box(page).click();
  await page.keyboard.type("@北");
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(box(page)).toHaveValue("@北");

  await box(page).fill("");
  const cdp = await page.context().newCDPSession(page);
  // 输入法把全角 ＠ 和拼音一起放在拼字那一段里：拼着的时候选单不弹。
  // 认整张选单（`data-mention-menu`）：「＠beiya」一个都搜不到时误弹出来的是一行「没有找到」，不是 listbox。
  const anyMenu = page.locator("[data-mention-menu]");
  await cdp.send("Input.imeSetComposition", { text: "＠", selectionStart: 1, selectionEnd: 1 });
  await twoFrames(page);
  await expect(anyMenu).toHaveCount(0);
  await cdp.send("Input.imeSetComposition", { text: "＠beiya", selectionStart: 6, selectionEnd: 6 });
  await twoFrames(page);
  await expect(anyMenu).toHaveCount(0);
  // 选字落定：字一个不少，这才按「北衙」搜。
  await cdp.send("Input.insertText", { text: "＠北衙" });
  await expect(box(page)).toHaveValue("＠北衙");
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole("option").first()).toHaveText(/^北衙/);
});
