import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 输入框底下那一排（模式 · 模型 · 思考深度 · 发送）：400 宽的协作栏、配了模型时**必须一行**，模型名很长也一样（作者 11-15，exp EXP-BATCH30 · 协作1，
 * 单子 order-collab-rail-fixups-1115）。模型名截短（太长的部分「…」，悬停看全名），右边那一条按剩下的宽度排（`Composer` / `AgentPicker` 的 `inline`）。
 *
 * 模型名用很长的那种（四十来个字）：1440×900、1280×800 各量一次——模式那颗和发送同一行；模型那一格真截了（字比格宽）、`title` 是全名；底栏不横着溢出、
 * 发送那颗整个在白胶囊里。截图在 `.tmp/composer-foot-one-line/`。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/composer-foot-one-line");
const LONG = "deepseek-r1-distill-qwen-32b-instruct-preview-0915";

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
    const provider = await startFakeChatProvider([LONG]);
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

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

const boxOf = async (target: Locator) => {
  const found = await target.boundingBox();
  if (found === null) throw new Error("量不到");
  return found;
};
const middle = (box: { y: number; height: number }) => box.y + box.height / 2;

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

for (const size of [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
]) {
  test(`${size.width}×${size.height}、模型名很长：底下那一排一行（模式和发送同一行），模型名截成「…」、悬停是全名，不横着溢出`, async ({ page, world, provider }) => {
    await api(world, "PUT", "/settings/provider", {
      profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: [LONG],
    });
    await api(world, "PUT", "/settings/agent", { model: `p1:${LONG}`, reasoningEffort: "medium" });
    await page.setViewportSize(size);
    await page.goto("/");
    await railItem(page, "正文").click();
    await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();

    const foot = page.locator("[data-collab-dock] [data-composer-foot]");
    await expect(foot).toBeVisible();
    const mode = foot.locator("[data-mode-trigger]");
    const send = foot.getByRole("button", { name: "发送", exact: true });
    const label = foot.locator("[data-model-label]");
    await expect(label).toHaveText(`桩 · ${LONG}`);

    const [modeBox, sendBox] = [await boxOf(mode), await boxOf(send)];
    expect(Math.abs(middle(modeBox) - middle(sendBox)), "模式那颗和发送不在同一行").toBeLessThanOrEqual(4);
    // 模型那一格真截了：字比格宽，悬停（`title`）是全名。
    const cut = await label.evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }));
    expect(cut.scroll, `模型名没截（${JSON.stringify(cut)}）`).toBeGreaterThan(cut.client);
    await expect(label.locator("xpath=..")).toHaveAttribute("title", `桩 · ${LONG}`);
    // 底栏不横着溢出；发送整个在白胶囊里。
    const overflow = await foot.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow, "底栏横着溢出").toBeLessThanOrEqual(0);
    const capsule = await boxOf(page.locator("[data-collab-dock] div.group").first());
    expect(sendBox.x + sendBox.width, "发送露出白胶囊").toBeLessThanOrEqual(capsule.x + capsule.width + 0.5);
    // 下拉本身还在、名字没变，选得到那一项（截短只是看起来）。
    await expect(page.getByRole("combobox", { name: "这本书用哪个模型", exact: true })).toHaveValue(`p1:${LONG}`);
    await shoot(page, `${size.width}x${size.height}-long-model.png`);
  });
}
