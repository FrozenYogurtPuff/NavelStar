import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";

/**
 * 换模型、换思维链强度那一行（作者 10-27：「从「允许修改·连贯」换到「允许修改·复核」 这个很好。现在切换模型，切换思维链强度的时候，也要加这种分隔符」；
 * 单子 order-fe-model-change-line）：按相邻两轮 `round_model` 里作者选的比，换了就在后一轮上面画一行，同换档那一行的画法。不另记、不动后端。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络；服务商是本机的假服务商（`lib/fakeChatProvider.ts`，回的模型名就是请求里那一个）。每一轮之间
 * 用接口改「这本书用哪个模型 / 思考深度」再刷新页面（底栏照新的设置发话，那一轮记下的 `round_model` 就是新的），或者直接在底栏下拉里换。
 * 截图在仓库根的 `.tmp/model-change-line/`。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/model-change-line");
const GEMINI = "gemini-4-argon";
const CLAUDE = "claude-opus-5-5";
const LONG = "claude-opus-5-5-thinking-high-preview";
const MODELS = [GEMINI, CLAUDE, LONG];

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
// 两倍像素：截图给作者看。高一点：三轮和两行分隔要在侧栏里截得下。
test.use({ viewport: { width: 1440, height: 1800 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const live = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"]');
const rounds = (page: Page): Locator => live(page).locator("article[data-round-index]");
const modelLines = (page: Page): Locator => live(page).locator("[data-model-change]");

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

/** 这本书用哪个模型、思考深度哪一档（同底栏那两个下拉写的那一份）。 */
async function pick(world: World, provider: FakeChatProvider, model: string, effort: string): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: `p1:${model}`, reasoningEffort: effort });
}

/**
 * 打开页面进第 3 章；给了第一句就从历史目录进那一条对话，等那段对话的气泡画出来再交回：点了就交回的话，紧接着 `send` 数气泡
 * 会数到 0（满负载时读回、画出来都慢），`nth(0)` 指着第一轮去等新那一轮的回复，等不到（10-28 演练门槛红过一次）。
 */
async function open(page: Page, firstQuestion: string | null): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "对这一章说点什么" })).toBeVisible();
  if (firstQuestion !== null) {
    // 重开页面以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
    await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: new RegExp(firstQuestion) }).first());
    await expect(rounds(page).first().getByText(firstQuestion, { exact: true })).toBeVisible({ timeout: 30_000 });
  }
}

/** 发一句，等这一轮收尾（用量那一行定下来：这一轮的 `round_model` 是那时候读回来的）。交回这一轮。 */
async function send(page: Page, text: string, model: string): Promise<Locator> {
  const before = await rounds(page).count();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const round = rounds(page).nth(before);
  await expect(round.getByText(`收到（${model}）。`, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(round.locator("[data-round-usage]:not([data-round-usage-live])").first()).toBeVisible({ timeout: 30_000 });
  await expect(round.locator("[data-round-head] [data-round-model]")).toHaveText(model);
  return round;
}

/** 对话里从上到下：每一轮 `round:<下标>`，换模型那一行 `line:<字>`。 */
const order = (page: Page) =>
  live(page)
    .locator("article[data-round-index], [data-model-change]")
    .evaluateAll((nodes) =>
      nodes.map((node) => (node.hasAttribute("data-model-change") ? `line:${node.textContent}` : `round:${node.getAttribute("data-round-index")}`)),
    );

const THREE = [
  "round:0",
  "line:思维链强度从「mid」换到「high」",
  "round:1",
  `line:模型从「${GEMINI}」换到「${CLAUDE}」`,
  "round:2",
];

/** 只截几轮和中间那几行分隔（第一轮的顶到最后一轮的底，左右各让一点）：侧栏顶上钉着的提议列表、上下文那两块不进来。 */
async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await rounds(page).last().evaluate((element) => element.scrollIntoView({ block: "end" }));
  const [first, last] = await Promise.all([rounds(page).first().boundingBox(), rounds(page).last().boundingBox()]);
  if (first === null || last === null) throw new Error("量不到");
  const pad = 8;
  await page.screenshot({
    path: resolve(SHOTS, name),
    animations: "disabled",
    clip: { x: first.x - pad, y: first.y - pad, width: first.width + 2 * pad, height: last.y + last.height - first.y + 2 * pad },
  });
}

test("三轮 A·mid → A·high → B·high：第二轮上面是强度那一行，第三轮上面是模型那一行，第一轮上面没有；刷新以后从库里读回来一样", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await pick(world, provider, GEMINI, "medium");
  await open(page, null);
  await send(page, "第一句看看这一章", GEMINI);
  await expect(modelLines(page)).toHaveCount(0);

  await pick(world, provider, GEMINI, "high");
  await open(page, "第一句看看这一章");
  await send(page, "第二句想深一点", GEMINI);
  await pick(world, provider, CLAUDE, "high");
  await open(page, "第一句看看这一章");
  await send(page, "第三句换个模型", CLAUDE);
  expect(await order(page)).toEqual(THREE);

  // 库里那一份（真回包的 round_model）：刷新再读一遍，一样。
  await open(page, "第一句看看这一章");
  await expect(rounds(page)).toHaveCount(3, { timeout: 30_000 });
  await expect(modelLines(page)).toHaveCount(2);
  expect(await order(page)).toEqual(THREE);
  await shoot(page, "1-three-rounds.png");
});

test("底栏下拉换了模型、没发话：不留线；发一句，新那一轮上面出这一行", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await pick(world, provider, GEMINI, "medium");
  await open(page, null);
  await send(page, "第一句看看这一章", GEMINI);

  // 底栏那个下拉换成 claude（真 PUT），来回点一下，不发话：没有新行。
  const picker = page.getByRole("combobox", { name: "这本书用哪个模型", exact: true }).filter({ visible: true }).first();
  for (const model of [CLAUDE, GEMINI, CLAUDE]) {
    const saved = page.waitForResponse((response) => response.request().method() === "PUT" && new URL(response.url()).pathname === "/api/settings/agent");
    await picker.selectOption(`p1:${model}`);
    expect((await saved).ok()).toBe(true);
  }
  await page.waitForLoadState("networkidle");
  await expect(modelLines(page)).toHaveCount(0);

  await send(page, "第二句换个模型", CLAUDE);
  await expect(modelLines(page)).toHaveCount(1);
  expect(await order(page)).toEqual(["round:0", `line:模型从「${GEMINI}」换到「${CLAUDE}」`, "round:1"]);
});

test("侧栏最窄 260px：长模型名那一行折行，不冲出、不横滚", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
  });
  await pick(world, provider, GEMINI, "medium");
  await open(page, null);
  await send(page, "第一句看看这一章", GEMINI);
  await pick(world, provider, LONG, "xhigh");
  await open(page, "第一句看看这一章");
  await send(page, "第二句换个长名字的模型", LONG);
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(260);

  const line = modelLines(page).first();
  await expect(line).toHaveText(`模型从「${GEMINI}」换到「${LONG}」，思维链强度从「mid」换到「xhigh」`);
  const [lineBox, roundBox] = await Promise.all([line.boundingBox(), rounds(page).first().boundingBox()]);
  expect(lineBox).not.toBeNull();
  expect(roundBox).not.toBeNull();
  // 和气泡一样宽的那一栏里：左右不出去。
  expect(lineBox!.x).toBeGreaterThanOrEqual(roundBox!.x - 0.5);
  expect(lineBox!.x + lineBox!.width).toBeLessThanOrEqual(roundBox!.x + roundBox!.width + 0.5);
  // 字折成了几行（一行放不下），字本身也没出这一行的框。
  const [textScroll, textClient, lineHeight] = await line.locator("span:not([aria-hidden])").evaluate((element) => [
    element.scrollWidth,
    element.clientWidth,
    Number.parseFloat(getComputedStyle(element).lineHeight),
  ]);
  expect(textScroll).toBeLessThanOrEqual(textClient);
  expect(lineBox!.height).toBeGreaterThan(lineHeight * 1.5);
  const [paneScroll, paneClient] = await sidebar(page).locator('[data-collab-scroll="live"]').evaluate((element) => [element.scrollWidth, element.clientWidth]);
  expect(paneScroll).toBeLessThanOrEqual(paneClient);
  await shoot(page, "2-narrow-260.png");
});
