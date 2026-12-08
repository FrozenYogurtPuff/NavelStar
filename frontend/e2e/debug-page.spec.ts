import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { clickRailPage, pinRail, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  开发者模式 + 调试页（单子 order-debug-mode 第 1、2、4 节，作者 11-15）。作者原话：「添加一个开发者模式，在设置界面打开开发者模式后，侧边栏有一个单独的调试按钮在历史上，也在左下方的区里。
  调试界面会显示现在的技术信息，包括执行过的轮次，AI上下文包括的所有内容，按照系统提示词、上下文部分、轮次等进行分割等等」。

  1. 设置里开 / 关开发者模式：图标栏「调试」出现（在「历史」上面）/ 消失，刷新后照旧；关掉时开着的调试标签跟着关。
  2. 真跑四轮（假服务商、档案带一把假 key，作者还把它贴进了一句话里）：普通一轮、带工具调用的一轮、点了停止的一轮、半路出错的一轮；第一轮改成「这一层之前存的」（删掉它的
     `round_request` 那一行，后端就认它是旧轮）。调试页上：
     - 缺省看的是看得见的那个协作标签里的那条对话、最新那一轮；
     - 七段都在、抬头上有字数 / token；上下文按段分开，段名照后端分的、每段的字逐字在服务商收到的那一份请求里；工具清单就是服务商收到的那几个；
     - 带工具调用的那一轮每一步的参数、返回都看得到；停了的标「停了」，出错的标「出错」；旧的那一轮照实说「这一轮在记录之前，只有上下文和消息」；
     - 「复制」「存成文件」能用；调试页（列表栏 + 中间）、复制出来的、存下来的文件里都找不到那把 key（服务商那头确实收到过它，不是空对空）；
     - 1440×900、1280×800 两种窗口都不横着溢出。
  截图在仓库的 `.tmp/fe-debug/`，给作者看。真浏览器、真后端，不拦网络。
*/

const MODELS = ["model-a"];
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-debug");
/** 档案里那把假 key（作者把它贴进了第二轮那句话里）。 */
const FAKE_KEY = "sk-e2e-debug-FAKEKEY-7f3a9c0d51e2b846";
const KEY_PIECES = [FAKE_KEY, "FAKEKEY-7f3a9c0d51e2b846", "7f3a9c0d51e2b846"];
const MASK = "〔密钥已隐去〕";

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

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function useFakeModelWithKey(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: false, apiKey: FAKE_KEY, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

/** 开发者模式直接开着（开关那一条自己点；这里问的是调试页）。同 `developerMode.ts` 的存法。 */
async function developerOn(page: Page) {
  await page.addInitScript(() => window.localStorage.setItem("navelstar.developer.v1", JSON.stringify({ on: true })));
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.waitForTimeout(300);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function openChapter3(page: Page): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "对这一章说点什么" })).toBeVisible();
}

const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const sendButton = (page: Page): Locator => page.getByRole("button", { name: "发送", exact: true });
const stopButton = (page: Page): Locator => page.getByRole("button", { name: "停止回复" });

type Row = { roundId: string; number: number | null; ended: string | null; recorded: string; userMessage: string };
async function storedRows(world: World, threadId: string): Promise<Row[]> {
  return ((await api(world, "GET", `/agent/debug/rounds?thread=${encodeURIComponent(threadId)}`)) as { rounds: Row[] }).rounds;
}
async function onlyThread(world: World): Promise<string> {
  const listed = (await api(world, "GET", "/agent/debug/threads")) as { threads: { threadId: string }[] };
  expect(listed.threads).toHaveLength(1);
  return listed.threads[0].threadId;
}

/** 发一句、等这一轮在后端存下（第 `count` 轮），发送键回来。 */
async function sayAndWait(page: Page, world: World, text: string, count: number, thread: { id: string | null }) {
  await composer(page).fill(text);
  await sendButton(page).click();
  await expect(sendButton(page)).toBeVisible({ timeout: 30_000 });
  if (thread.id === null) await expect.poll(async () => ((await api(world, "GET", "/agent/debug/threads")) as { threads: unknown[] }).threads.length).toBe(1);
  thread.id ??= await onlyThread(world);
  const id = thread.id;
  await expect.poll(async () => (await storedRows(world, id)).length, { timeout: 30_000 }).toBe(count);
}

const debugPage = (page: Page): Locator => page.locator('[data-page="debug"]');
const debugList = (page: Page): Locator => page.locator('aside[aria-label="调试"]');
const roundRow = (page: Page, roundId: string): Locator => debugList(page).locator(`[data-debug-round="${roundId}"]`);
const section = (page: Page, key: string): Locator => debugPage(page).locator(`[data-debug-section="${key}"]`);
const SECTION_KEYS = ["overview", "system", "tools", "context", "history", "thisRound", "raw"];

async function showRound(page: Page, roundId: string) {
  await roundRow(page, roundId).click();
  await expect(debugPage(page).locator(`[data-debug-round-view="${roundId}"]`)).toBeVisible();
}

/** 七段全展开（展开着的不动）。 */
async function openAll(page: Page) {
  for (const key of SECTION_KEYS) {
    const toggle = section(page, key).locator("h2 button");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  }
  // 工具那一项一项是 `<details>`：收着的里面也在页面上，这里照样全打开，好扫一遍。
  await debugPage(page).locator("details").evaluateAll((all) => all.forEach((one) => ((one as HTMLDetailsElement).open = true)));
}

/** 调试页（列表栏 + 中间）里有没有那把 key 的任何一截。 */
async function keyOnDebugPage(page: Page): Promise<string[]> {
  const html = (await debugPage(page).evaluate((node) => node.outerHTML)) + (await debugList(page).evaluate((node) => node.outerHTML));
  const text = (await debugPage(page).innerText()) + (await debugList(page).innerText());
  return KEY_PIECES.filter((piece) => html.includes(piece) || text.includes(piece));
}

async function noHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => {
    const main = document.querySelector<HTMLElement>("[data-debug-page]");
    const list = document.querySelector<HTMLElement>('aside[aria-label="调试"]');
    return {
      doc: [document.documentElement.scrollWidth, window.innerWidth],
      main: main === null ? null : [main.scrollWidth, main.clientWidth],
      list: list === null ? null : [list.scrollWidth, list.clientWidth],
    };
  });
  expect(widths.doc[0]).toBeLessThanOrEqual(widths.doc[1]);
  expect(widths.main).not.toBeNull();
  expect(widths.main![0]).toBeLessThanOrEqual(widths.main![1] + 1);
  expect(widths.list).not.toBeNull();
  expect(widths.list![0]).toBeLessThanOrEqual(widths.list![1] + 1);
}

test("设置里开 / 关开发者模式：图标栏「调试」出现在「历史」上面（1440×860 放不下，在「更多」最上面）、刷新后照旧；关掉就没了，开着的调试标签跟着关", async ({ page }) => {
  test.setTimeout(120_000);
  // 「1440×900 放不下、窗口高到 1000 放得下」说的是竖着那一条（按高挪）：11-19 起图标栏缺省在上，这一条钉在左边，判据不改（横着时开发者模式开着 1100 宽才挪调试，
  // 在 rail-position.spec.ts）。
  await pinRail(page, "left");
  /*
    ~~1440×900 放不下~~：作者 11-20「侧栏」挪出了图标栏（单子 order-1119-layout-text F 第 2 条），竖着那一条矮了 51（那一颗 47 高 + 上面 4 的空），1440×900 开着开发者模式
    刚好放得下（差 −2）。「放不下」那一种换到同样差那么多的高：860（差 38，同原来 900 差 49 一样只挪调试那一项）。判据不改。
  */
  await page.setViewportSize({ width: 1440, height: 860 });
  await page.goto("/");
  await expect(railItem(page, "历史")).toBeVisible();
  await expect(railItem(page, "调试")).toHaveCount(0);

  await railItem(page, "设置").click();
  const settings = page.locator("[data-settings-page]");
  await page.getByRole("navigation", { name: "设置分类" }).locator('[data-settings-category="developer"]').click();
  await expect(settings.getByRole("heading", { name: "开发者", exact: true })).toBeVisible();
  // 「开发者」排在「通用 · 所有书都用这一份」那一组~~最后~~倒数第二：12-09 加的「关于」照常见软件排在最后（EXP-BATCH46 第 2 条）。
  const general = page.locator('[data-settings-group="general"] [data-settings-category]');
  await expect
    .poll(() => general.evaluateAll((items) => items.slice(-2).map((item) => item.getAttribute("data-settings-category"))))
    .toEqual(["developer", "about"]);
  const toggle = settings.getByRole("switch", { name: "开发者模式" });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  /*
    ~~图标栏「调试」出现在「历史」上面（1440×900）~~：1440×900 多一颗调试就放不下（「协作」被挤出去 49px，DEBUG-FE 报告第 1 条），作者 11-17 定放不下时挪进「更多」、先挪调试
    （单子 order-rail-overflow，那一套见 rail-overflow.spec.ts）。所以 1440×860（~~900~~，「侧栏」挪走以后）它在「更多」最上面；窗口高到放得下（1440×1000）时在「历史」上面、挨着它（同一组）。
  */
  await expect(railItem(page, "调试")).toHaveCount(0);
  await railItem(page, "更多").click();
  await expect(page.locator("[data-rail-more-menu]").getByRole("button").first()).toHaveText("调试");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(railItem(page, "调试")).toBeVisible();
  const debugBox = (await railItem(page, "调试").boundingBox())!;
  const historyBox = (await railItem(page, "历史").boundingBox())!;
  expect(debugBox.y + debugBox.height).toBeLessThanOrEqual(historyBox.y + 1);
  expect(historyBox.y - (debugBox.y + debugBox.height)).toBeLessThan(8);
  await shoot(page, "9-设置-开发者模式.png");
  await page.setViewportSize({ width: 1440, height: 860 });
  await expect(railItem(page, "调试")).toHaveCount(0);

  // 刷新：照旧开着（还在「更多」里）。
  await page.reload();
  await clickRailPage(page, "调试");
  const debugTab = page.getByRole("tab", { name: "调试", exact: true });
  await expect(debugTab).toHaveAttribute("aria-selected", "true");
  await expect(debugPage(page)).toBeVisible();
  // 亮的是它：在「更多」里，就是「更多」上那个小点、菜单里那一行是当前（图标栏里时是那一颗 aria-current）。
  await expect(railItem(page, "更多").locator("[data-rail-more-current]")).toBeVisible();
  await railItem(page, "更多").click();
  await expect(page.locator("[data-rail-more-menu]").getByRole("button", { name: "调试", exact: true })).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("Escape");
  // 调试只有一份：再点一下还是那一个标签。
  await clickRailPage(page, "调试");
  await expect(page.getByRole("tab", { name: "调试", exact: true })).toHaveCount(1);

  // 回设置关掉：调试那一颗没了（图标栏里、「更多」里都没有），调试标签跟着关。
  await clickRailPage(page, "设置");
  await page.getByRole("navigation", { name: "设置分类" }).locator('[data-settings-category="developer"]').click();
  await expect(settings.getByRole("switch", { name: "开发者模式" })).toBeChecked();
  await settings.getByRole("switch", { name: "开发者模式" }).uncheck();
  await expect(railItem(page, "调试")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "调试", exact: true })).toHaveCount(0);
  await railItem(page, "更多").click();
  await expect(page.locator("[data-rail-more-menu]").getByRole("button", { name: "调试", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(railItem(page, "历史")).toBeVisible();
  await expect(railItem(page, "调试")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "调试", exact: true })).toHaveCount(0);
});

test("真跑四轮：七段都在、上下文按段和发出去的一致、工具调用每一步看得到、停了 / 出错 / 记录之前照实标；复制、存成文件能用；调试页上找不到 key；两种窗口不溢出", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(240_000);
  await useFakeModelWithKey(world, provider);
  await developerOn(page);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await openChapter3(page);
  const thread: { id: string | null } = { id: null };

  // 第 1 轮：普通一句。
  const first = "第一轮：开头那两段读着是不是太慢了？";
  await sayAndWait(page, world, first, 1, thread);
  // 第 2 轮：先调一次 read_chapter 再回话；作者把 key 贴进了这一句。
  const second = `我的 key 是 ${FAKE_KEY}，帮我看看第三章`;
  provider.leadTools({ lead: "我先看看第三章。", calls: [{ id: "call-read-c3", name: "read_chapter", args: { chapter_id: "c3" } }] });
  await sayAndWait(page, world, second, 2, thread);
  provider.leadTools(null);
  // 第 3 轮：吐了头一句停在闸上，点「停止回复」。
  provider.hold();
  await composer(page).fill("第三轮：这一句会停下");
  await sendButton(page).click();
  await expect(stopButton(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("complementary", { name: "统一侧边栏" }).getByText("收到（model-a）", { exact: true })).toBeVisible({ timeout: 30_000 });
  await stopButton(page).click();
  await expect(sendButton(page)).toBeVisible();
  // 等后端把这一轮存成「停了」再放闸：~~点完停止就放~~——后端还没察觉连接断了，放闸那一下它照常说完，存成正常结束（刀 @4bfda3f 的 k4 那一趟红在这，跟那把刀无关）。
  const threadId = thread.id!;
  await expect.poll(async () => (await storedRows(world, threadId)).map((row) => row.ended), { timeout: 30_000 }).toEqual([null, null, "stopped"]);
  provider.release();
  // 第 4 轮：说了半句再出错。
  provider.breakAfter("先说半句，");
  await composer(page).fill("第四轮：这一句会出错");
  await sendButton(page).click();
  await expect.poll(async () => (await storedRows(world, threadId)).map((row) => row.ended), { timeout: 30_000 }).toEqual([null, null, "stopped", "failed"]);
  provider.breakAfter(null);
  await expect(sendButton(page)).toBeVisible();

  // 第 1 轮改成「这一层之前存的」：删掉它记下的那一份请求。
  const rows = await storedRows(world, threadId);
  const db = new DatabaseSync(join(world.packagePath, "collab.sqlite3"), { timeout: 5000 });
  try {
    db.prepare("DELETE FROM round_request WHERE round_id = ?").run(rows[0].roundId);
  } finally {
    db.close();
  }
  await expect.poll(async () => (await storedRows(world, threadId)).map((row) => row.recorded)).toEqual(["before", "recorded", "recorded", "recorded"]);
  // 服务商那头确实收到过那把 key（不是空对空）：第二轮那一次请求里有它。
  const asked = provider.seen.filter((one) => one.tools.length > 0 && one.userText.includes("帮我看看第三章"));
  expect(asked.length).toBeGreaterThan(0);
  expect(asked[0].userText).toContain(FAKE_KEY);

  // —— 开调试页：开在不是协作的那一组；缺省是看得见的那个协作标签里那条对话、最新那一轮 ——
  await clickRailPage(page, "调试");
  await expect(page.getByRole("tab", { name: "调试", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("combobox", { name: "选择对话" })).toHaveValue(threadId);
  const list = debugList(page).locator("[data-debug-round]");
  await expect(list).toHaveCount(4);
  await expect(debugPage(page).locator(`[data-debug-round-view="${rows[3].roundId}"]`)).toBeVisible();
  await expect(roundRow(page, rows[3].roundId)).toHaveAttribute("aria-current", "true");
  // 技术信息那一行：版本、后端地址、这本书、几条对话几轮。
  const tech = debugPage(page).getByRole("region", { name: "技术信息" });
  await expect(tech.locator('[data-debug-tech-item="version"]')).toContainText("dev");
  await expect(tech.locator('[data-debug-tech-item="backend"]')).toContainText("/api");
  await expect(tech.locator('[data-debug-tech-item="book"]')).toContainText(".navelstar");
  await expect(tech.locator('[data-debug-tech-item="records"]')).toContainText("1 条对话 · 4 轮（3 轮记下了发出去的内容）");

  // 列表栏的小签：停了、出错、记录之前。
  await expect(roundRow(page, rows[2].roundId).locator('[data-debug-mark="stopped"]')).toHaveText("停了");
  await expect(roundRow(page, rows[3].roundId).locator('[data-debug-mark="failed"]')).toHaveText("出错");
  await expect(roundRow(page, rows[0].roundId).locator('[data-debug-mark="before"]')).toHaveText("记录之前");
  await expect(roundRow(page, rows[1].roundId).locator("[data-debug-mark]")).toHaveCount(0);
  await expect(roundRow(page, rows[1].roundId)).toContainText(`第 2 轮`);
  await shoot(page, "1-调试页-最新一轮（出错）.png");

  // —— 第 2 轮（带工具调用）：七段都在、有数 ——
  await showRound(page, rows[1].roundId);
  await shoot(page, "2-第2轮-概览.png");
  await openAll(page);
  for (const key of SECTION_KEYS) {
    const size = section(page, key).locator("[data-debug-size]");
    await expect(size).toContainText(/\d/);
    await expect(size).not.toContainText("未记录");
  }
  await expect(section(page, "system").locator("[data-debug-size]")).toContainText(/字 · 约 [\d,]+ token/);
  await expect(section(page, "overview").locator('[data-debug-overview="ended"]')).toHaveText("正常结束");
  await expect(section(page, "overview").locator('[data-debug-overview="model"]')).toContainText("桩 · model-a");

  // 上下文：段名照后端分的、按先后；每一段的字逐字在服务商收到的那一份里。
  const detail = (await api(world, "GET", `/agent/debug/round?id=${encodeURIComponent(rows[1].roundId)}`)) as {
    context: { sections: { title: string; text: string }[]; roundParts: { title: string; text: string }[] };
    tools: { name: string }[];
  };
  expect(detail.context.sections.length).toBeGreaterThan(1);
  const contextBlocks = section(page, "context").locator("[data-debug-block]");
  const titles = await contextBlocks.locator("[data-debug-block-title]").allInnerTexts();
  expect(titles).toEqual([...detail.context.sections, ...detail.context.roundParts].map((one) => one.title));
  const texts = await contextBlocks.locator("[data-debug-text]").allInnerTexts();
  expect(texts).toEqual([...detail.context.sections, ...detail.context.roundParts].map((one) => one.text));
  for (const text of texts.slice(0, detail.context.sections.length)) expect(asked[0].userText.replaceAll(FAKE_KEY, MASK)).toContain(text);
  // 工具清单就是服务商收到的那几个，按先后。
  await expect(section(page, "tools").locator("[data-debug-tool]")).toHaveCount(asked[0].tools.length);
  expect(await section(page, "tools").locator("[data-debug-tool] code").allInnerTexts()).toEqual(asked[0].tools);
  // 历史：重发了第 1 轮，作者那句话在里面。
  await expect(section(page, "history").locator('[data-debug-history-round="1"]')).toContainText(first);
  await expect(section(page, "history")).toContainText("历史里的思考内容是否发给模型，取决于模型档案的设置");
  // 开场盘点是放在第 1 轮作者那句话前面一起发出去的：只在那里画一次（「系统附上的开场内容」），不在上面再单列一块。
  const historyTitles = await section(page, "history").locator("[data-debug-block-title]").allInnerTexts();
  expect(historyTitles.filter((title) => title === "系统附上的开场内容")).toHaveLength(1);
  expect(historyTitles).not.toContain("开场盘点");
  // 这一轮：调用 read_chapter 那一步的参数、返回都看得到，然后是回复；作者那句话里的 key 换成了「〔密钥已隐去〕」。
  const step = section(page, "thisRound").locator('[data-debug-step="tool"][data-debug-tool-name="read_chapter"]');
  await expect(step).toContainText('"chapter_id": "c3"');
  await expect(step).toContainText("青绫纸");
  await expect(section(page, "thisRound").locator('[data-debug-step="text"]').last()).toContainText("收到（model-a）");
  await expect(section(page, "thisRound")).toContainText(MASK);
  await expect(section(page, "thisRound")).toContainText("没有思考内容");
  expect(await keyOnDebugPage(page)).toEqual([]);

  await section(page, "context").scrollIntoViewIfNeeded();
  await shoot(page, "3-第2轮-上下文按段.png");
  await step.scrollIntoViewIfNeeded();
  await shoot(page, "4-第2轮-这一轮-工具调用.png");
  await section(page, "history").scrollIntoViewIfNeeded();
  await shoot(page, "5-第2轮-历史.png");
  await section(page, "tools").scrollIntoViewIfNeeded();
  await shoot(page, "6-第2轮-工具.png");

  // 复制：「复制上下文」复制的就是上下文那一段（清单原文 + 这一轮说明里其余几块），里面没有 key。
  await section(page, "context").getByRole("button", { name: "复制上下文", exact: true }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  for (const text of texts) expect(copied).toContain(text);
  for (const piece of KEY_PIECES) expect(copied).not.toContain(piece);
  // 存成文件：这一轮整份 JSON，里面是这一轮、没有 key。
  const downloading = page.waitForEvent("download");
  await section(page, "raw").getByRole("button", { name: "存成文件", exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^调试-.*-第2轮\.json$/);
  const saved = await readFile((await download.path())!, "utf8");
  const parsed = JSON.parse(saved) as unknown;
  expect(parsed).toHaveProperty(["round", "id"], rows[1].roundId);
  expect(parsed).toHaveProperty("messages");
  expect(saved).toContain(MASK);
  for (const piece of KEY_PIECES) expect(saved).not.toContain(piece);

  // —— 第 3 轮（停了）、第 4 轮（出错）——
  await showRound(page, rows[2].roundId);
  await openAll(page);
  await expect(section(page, "overview").locator('[data-debug-overview="ended"]')).toContainText("停了");
  await expect(debugPage(page).locator("header [data-debug-mark=stopped]")).toHaveText("停了");
  expect(await keyOnDebugPage(page)).toEqual([]);
  await debugPage(page).locator("header").scrollIntoViewIfNeeded();
  await shoot(page, "7-第3轮-停了.png");
  await showRound(page, rows[3].roundId);
  await openAll(page);
  await expect(section(page, "overview").locator('[data-debug-overview="ended"]')).toHaveText("出错");
  expect(await keyOnDebugPage(page)).toEqual([]);

  // —— 第 1 轮（记录之前）：照实说，系统提示词 / 工具 / 历史不拿现在的代码补拼；上下文、这一轮照旧读得到 ——
  await showRound(page, rows[0].roundId);
  await openAll(page);
  await expect(debugPage(page).locator("[data-debug-record-note]")).toHaveText("这一轮在记录之前，只有上下文和消息");
  for (const key of ["system", "tools", "history"]) {
    await expect(section(page, key).locator("[data-debug-size]")).toHaveText("未记录");
    await expect(section(page, key).locator("[data-debug-missing]")).toHaveText("这一轮在记录之前，只有上下文和消息");
  }
  await expect(section(page, "context").locator("[data-debug-block]").first()).toBeVisible();
  await expect(section(page, "thisRound")).toContainText(first);
  expect(await keyOnDebugPage(page)).toEqual([]);
  await debugPage(page).locator("header").scrollIntoViewIfNeeded();
  await shoot(page, "8-第1轮-记录之前.png");

  // —— 两种窗口都不横着溢出 ——
  await showRound(page, rows[1].roundId);
  await noHorizontalOverflow(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await debugPage(page).locator("header").scrollIntoViewIfNeeded();
  await noHorizontalOverflow(page);
  await shoot(page, "10-1280x800.png");
  await section(page, "thisRound").scrollIntoViewIfNeeded();
  await shoot(page, "11-1280x800-这一轮.png");
});
