import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startOrganizerWorld, type World } from "./lib/world";

/**
 * 设置里的索引层（作者 10-26：「添加一个整理模型，在设置里需要指定。整理出来的内容用户能翻看，但是目前仅只读即可，也要显示进度」；「整理模型
 * 改名叫索引模型」「整理层改名叫索引层」。单子 order-fe-step1c-index-ui）。
 *
 * 真浏览器、产品原样的后端（`startOrganizerWorld`：只是索引器每 0.5 秒看一次书、一章改完 10 秒没再动就重做，原样是 10 秒、3 分钟），不拦网络
 * （README 第 1 条）。索引模型是作者在设置里选的那一档，指到本机的假服务商（`lib/fakeChatProvider.ts` 认得出索引那一次，照交过来的正文回一份
 * 确定的摘要 / 事件 / 名字 / 埋收，`organizerDigest`）。样书：卷一 c1–c6、卷二 c7–c8，有正文的只有前三章，后五章是空章——「已索引 N / 3 章」。
 */

const MODELS = ["tidy-mini"];

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startOrganizerWorld();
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

/** 第 3 章写成五段（一个换行一段）：关键事件「第 1—2 段」点过去要量得出落在哪几段。 */
const CHAPTER3 = [
  "雨落到第三更才停，沈砚站在巡夜司廊下。",
  "他手里那封未拆的信已经被潮气浸软了一角。",
  "门房说青绫纸是南市那家铺子才有的。",
  "沈砚把信收进袖里，没有回头。",
  "灯芯又短了一截。",
];

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type Progress = { done: number; stale: number; progress: string };

const progressOf = async (world: World) => (await api(world, "GET", "/organizer/status")) as Progress;

/** 一档指到假服务商的档案（无需 key，只勾索引模型那一个），第 3 章换成上面那五段。索引模型先不选。 */
async function prepare(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/chapters/c3/text", { text: CHAPTER3.join("\n") });
}

/** 后端那一头先把三章索引好（走设置那一条写索引模型的接口），再开页面。 */
async function indexedBook(world: World, provider: FakeChatProvider) {
  await prepare(world, provider);
  await api(world, "PUT", "/settings/organizer", { model: "p1:tidy-mini", reasoningEffort: null });
  await expect.poll(async () => (await progressOf(world)).done, { timeout: 30_000 }).toBe(3);
}

/** 作品菜单 →「项目设置」→ 左边「模型」，回「索引层」那一节。 */
async function openIndexSection(page: Page): Promise<{ settings: Locator; section: Locator }> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "模型", exact: true }).click();
  const section = settings.locator("[data-index-layer-section]");
  await expect(section.locator("[data-organizer-progress-line]")).toBeVisible();
  return { settings, section };
}

const viewerOf = (page: Page) => page.getByRole("dialog", { name: "索引层（只读）" });
const rowOf = (viewer: Locator, label: string) => viewer.getByRole("list", { name: "各章" }).getByRole("button").filter({ hasText: label });
const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });

/** 一个换行一段：第 `from` 到第 `to` 段在正文里从哪儿起、到哪儿止（UTF-16，同 `reply-paragraph-links.spec.ts`）。 */
function span(lines: readonly string[], from: number, to: number): string {
  const start = lines.slice(0, from - 1).reduce((sum, line) => sum + line.length + 1, 0);
  const end = lines.slice(0, to).reduce((sum, line) => sum + line.length + 1, 0) - 1;
  return `${start}:${end}`;
}

test("指定索引模型 → 进度从 0 走到全部 → 翻看里看得到摘要、名字、埋收 → 点关键事件跳到正文那几段", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await prepare(world, provider);
  provider.holdOrganizer();
  await page.goto("/");
  const { settings, section } = await openIndexSection(page);

  // 没指定：明说，进度是 0；等过好几轮后端看书，假服务商一次都没被问（不拿对话模型顶，也不默认一个）。
  await expect(section.getByText("还没指定索引模型，索引不会开始。")).toBeVisible();
  await expect(section.locator("[data-organizer-progress-line]")).toHaveText("已索引 0 / 3 章");
  await expect(section.locator("[data-organizer-counts]")).toHaveText("过期 0 章 · 待索引 3 章 · 失败 0 章（另有 5 章空章，不用索引）");
  await page.waitForTimeout(3_000);
  expect(provider.organizerSeen).toHaveLength(0);

  // 指定：照对话模型那一套选（档案名 · 模型名）。第一章停在闸上：界面说「正在索引第 1 章」——进度会动，不用作者刷新。
  await section.getByLabel("索引模型", { exact: true }).selectOption("p1:tidy-mini");
  await expect(section.getByText("还没指定索引模型，索引不会开始。")).toBeHidden();
  await expect(section.locator("[data-organizer-activity]")).toHaveText("正在索引第 1 章「入司」。", { timeout: 30_000 });
  await expect(section.locator("[data-organizer-progress-line]")).toHaveText("已索引 0 / 3 章");
  provider.releaseOrganizer();
  await expect(section.locator("[data-organizer-progress-line]")).toHaveText("已索引 3 / 3 章", { timeout: 30_000 });
  await expect(section.locator("[data-organizer-counts]")).toHaveText("过期 0 章 · 待索引 0 章 · 失败 0 章（另有 5 章空章，不用索引）");
  // 问的是选下去的那一个，一章一次、按书序；思考深度没拨过，不带（走服务商默认）。
  expect(provider.organizerSeen.map((one) => [one.model, one.effort, one.chapter.title])).toEqual([
    ["tidy-mini", null, "入司"],
    ["tidy-mini", null, "名册"],
    ["tidy-mini", null, "青绫纸"],
  ]);
  expect(provider.organizerSeen[2].chapter.paragraphs).toEqual(CHAPTER3);

  // 翻看：按章列，每章一行带状态；点第 3 章看它的摘要、关键事件、名字、埋下 / 回收。
  await section.getByRole("button", { name: "翻看索引层" }).click();
  const viewer = viewerOf(page);
  await expect(viewer.getByRole("list", { name: "各章" }).getByRole("button")).toHaveCount(8);
  for (const [label, state] of [["第 1 章「入司」", "done"], ["第 3 章「青绫纸」", "done"], ["第 4 章「南市」", "empty"]] as const) {
    await expect(rowOf(viewer, label)).toHaveAttribute("data-organizer-state", state);
  }
  await rowOf(viewer, "第 3 章「青绫纸」").click();
  const detail = viewer.locator("[data-organizer-chapter]");
  await expect(detail.locator("[data-organizer-summary]")).toHaveText(`「青绫纸」的摘要：${CHAPTER3[0]}`);
  await expect(detail.locator("[data-organizer-name-kind='人物']")).toHaveText("人物沈砚");
  await expect(detail.locator("[data-organizer-name-kind='地点']")).toHaveText("地点巡夜司");
  await expect(detail.getByRole("list", { name: "埋下的事" })).toContainText("「青绫纸」埋下的事");
  await expect(detail.getByRole("list", { name: "回收的事" })).toContainText("「青绫纸」回收的事");
  // 只读：窗里没有能打字的框（搜章名、跳到第几章那两格以外）。
  await expect(viewer.locator("textarea, select, [contenteditable]")).toHaveCount(0);
  await expect(viewer.locator("input")).toHaveCount(2);

  // 点关键事件「第 1—2 段」：翻看那一窗、设置框都关，正文切到第 3 章，滚到第 1—2 段（同回复里段落链接那一套）。
  await detail.getByRole("list", { name: "关键事件" }).getByRole("button", { name: "第 1—2 段", exact: true }).click();
  await expect(viewer).toBeHidden();
  await expect(settings).toBeHidden();
  await expect(editor(page)).toContainText(CHAPTER3[0]);
  await expect(page.locator("[data-paragraph-jump]")).toHaveAttribute("data-paragraph-jump", span(CHAPTER3, 1, 2));
});

test("改一章 → 那一章变「过期」（写清这是改之前的样子）→ 过一阵又变「已索引」，摘要换成新正文的", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await indexedBook(world, provider);
  await page.goto("/");
  const { section } = await openIndexSection(page);
  await expect(section.locator("[data-organizer-progress-line]")).toHaveText("已索引 3 / 3 章");
  await section.getByRole("button", { name: "翻看索引层" }).click();
  const viewer = viewerOf(page);
  await rowOf(viewer, "第 2 章「名册」").click();
  const detail = viewer.locator("[data-organizer-chapter]");
  await expect(detail.locator("[data-organizer-summary]")).toHaveText("「名册」的摘要：名册上第三十七行被墨点过。");
  const asked = provider.organizerSeen.length;

  // 改第 2 章（走后端写正文那一条）。设置开着：界面自己刷到「过期」，翻看那一窗跟着重读这一页。
  const edited = ["名册上第三十七行的墨点被人刮掉了。", "天亮时那一行自己显出名字。"];
  await api(world, "PUT", "/chapters/c2/text", { text: edited.join("\n") });
  await expect(rowOf(viewer, "第 2 章「名册」")).toHaveAttribute("data-organizer-state", "stale", { timeout: 20_000 });
  await expect(detail.locator("[data-organizer-stale-note]")).toContainText("这是改之前的样子");
  await expect(detail.locator("[data-organizer-summary]")).toHaveText("「名册」的摘要：名册上第三十七行被墨点过。");

  // 过一阵（防抖 10 秒）只重做这一章，又变「已索引」，摘要是新正文的。
  await expect(rowOf(viewer, "第 2 章「名册」")).toHaveAttribute("data-organizer-state", "done", { timeout: 40_000 });
  await expect(detail.locator("[data-organizer-summary]")).toHaveText(`「名册」的摘要：${edited[0]}`);
  await expect(detail.locator("[data-organizer-stale-note]")).toHaveCount(0);
  expect(provider.organizerSeen.slice(asked).map((one) => [one.chapter.title, one.chapter.paragraphs])).toEqual([["名册", edited]]);
});

test("暂停后不再前进：改过的那一章一直是「过期」、一次都不再问；点「继续」才接着来", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await indexedBook(world, provider);
  await page.goto("/");
  const { section } = await openIndexSection(page);
  await expect(section.locator("[data-organizer-progress-line]")).toHaveText("已索引 3 / 3 章");
  const asked = provider.organizerSeen.length;

  await section.getByRole("button", { name: "暂停索引" }).click();
  await expect(section.locator("[data-organizer-activity]")).toHaveText("索引已暂停");
  await expect(section.getByRole("button", { name: "继续索引" })).toBeVisible();

  await api(world, "PUT", "/chapters/c2/text", { text: "名册上第三十七行的墨点被人刮掉了。" });
  await expect(section.locator("[data-organizer-counts]")).toHaveText("过期 1 章 · 待索引 0 章 · 失败 0 章（另有 5 章空章，不用索引）", { timeout: 20_000 });
  await expect(section.locator("[data-organizer-progress-line]")).toHaveText("已索引 2 / 3 章");
  // 防抖是 10 秒、后端每 0.5 秒看一次书：等过防抖再多等几轮，暂停着就一次都不问，那一章一直是过期。
  await page.waitForTimeout(14_000);
  expect(provider.organizerSeen).toHaveLength(asked);
  await expect(section.locator("[data-organizer-progress-line]")).toHaveText("已索引 2 / 3 章");
  expect((await progressOf(world)).stale).toBe(1);

  await section.getByRole("button", { name: "继续索引" }).click();
  await expect(section.locator("[data-organizer-progress-line]")).toHaveText("已索引 3 / 3 章", { timeout: 30_000 });
  expect(provider.organizerSeen.slice(asked).map((one) => one.chapter.title)).toEqual(["名册"]);
});
