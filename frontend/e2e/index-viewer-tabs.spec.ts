import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { organizerDigest, recordAsIndexed, startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startOrganizerWorld, type World } from "./lib/world";

/**
 * 翻看索引层的四块（第 2d 步，单子 order-fe-step2d-viewer-names-threads-map；作者 10-26：「整理出来的内容用户能翻看，但是目前仅只读即可，也要显示
 * 进度」）：各章、名字、伏笔、全书地图，**都是真后端的真回包**（夹具不许比真回包多一格：界面认的每一格真回包里都得有，解析器认不出来屏幕上就是
 * 「读不到…的形状」）。
 *
 * 真浏览器、产品原样的后端（`startOrganizerWorld`，索引器调快了），不拦网络。索引模型指到本机的假服务商：每一章的索引照 `organizerDigest`，只是埋下 /
 * 回收换成一件跨章的事（第 1 章埋下、第 3 章回收）和一件开着的事（第 2 章埋下）；记账照这一章索引里写的记（`recordAsIndexed`）；段摘要是一句固定的。
 * 样书：卷一 c1–c6、卷二 c7–c8，有正文的只有前三章。
 *
 * 截图（四块各一张）放在仓库根的 `.tmp/index-viewer-tabs/`（同别的 spec：门槛的「干净」不管根上那个 `.tmp/`）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/index-viewer-tabs");

const MODELS = ["tidy-mini"];
const LETTER = "沈砚没拆的那封信是谁写的";
const ROSTER = "名册上第三十七行被谁墨点过";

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

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type Status = {
  done: number;
  progress: string;
  threads: { through: unknown; open: number; resolved: number; progress: string };
  map: { done: number; stale: number; pending: number; total: number; progress: string };
};

const statusOf = async (world: World) => (await api(world, "GET", "/organizer/status")) as Status;

/** 作品菜单 →「项目设置」→ 左边「模型」，回「索引层」那一节。 */
async function openIndexSection(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "模型", exact: true }).click();
  const section = settings.locator("[data-index-layer-section]");
  await expect(section.locator("[data-organizer-progress-line]")).toBeVisible();
  return section;
}

test("四块都看到真数据：各章、名字（点开看叫法和出现处）、伏笔（开着 / 回收了）、全书地图；设置里多两行进度；翻看全程只发 GET", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  provider.organize((chapter) => ({
    ...organizerDigest(chapter),
    opened: chapter.title === "入司" ? [{ text: LETTER, paragraph: 1 }] : chapter.title === "名册" ? [{ text: ROSTER, paragraph: 1 }] : [],
    resolved: chapter.title === "青绫纸" ? [{ text: LETTER, paragraph: 2 }] : [],
  }));
  provider.ledger(recordAsIndexed);
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/organizer", { model: "p1:tidy-mini", reasoningEffort: null });
  // 三章索引好、账记下了那两件（一件回收）、地图一段不剩没做的。
  await expect
    .poll(async () => {
      const status = await statusOf(world);
      return status.done === 3 && status.threads.open === 1 && status.threads.resolved === 1 && status.map.pending === 0 && status.map.total > 0;
    }, { timeout: 60_000 })
    .toBe(true);
  const status = await statusOf(world);

  await page.goto("/");
  const section = await openIndexSection(page);
  // 设置里那一节：「已索引 N / M 章」下面两行是后端那两句原样。
  await expect(section.locator("[data-organizer-progress-line]")).toHaveText(status.progress);
  await expect(section.locator("[data-organizer-threads-progress]")).toHaveText(status.threads.progress);
  await expect(section.locator("[data-organizer-map-progress]")).toHaveText(status.map.progress);

  // 从点开翻看起记下页面发出去的每一条接口请求：只许读。
  const asked: { method: string; path: string }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) asked.push({ method: request.method(), path: url.pathname });
  });
  await section.getByRole("button", { name: "翻看索引层" }).click();
  const viewer = page.getByRole("dialog", { name: "索引层（只读）" });
  const tab = (label: string) => viewer.getByRole("tab", { name: label, exact: true });
  const shot = (name: string) => viewer.screenshot({ path: resolve(SHOTS, `${name}.png`), animations: "disabled" });

  // 各章。
  await expect(tab("各章")).toHaveAttribute("aria-selected", "true");
  await expect(viewer.getByRole("list", { name: "各章" }).getByRole("button")).toHaveCount(8);
  await expect(viewer.locator("[data-organizer-summary]")).toContainText("「入司」的摘要");
  await shot("1-chapters");

  // 名字：沈砚在表里（人物、有出现处）；点开看全部叫法和出现在哪。
  await tab("名字").click();
  const names = viewer.getByRole("list", { name: "名字" });
  const shen = names.getByRole("button").filter({ hasText: "沈砚" }).first();
  await expect(shen).toContainText("人物");
  await expect(shen).toContainText("出现");
  await shen.click();
  const detail = viewer.getByRole("region", { name: "「沈砚」" });
  await expect(detail.locator("[data-name-aliases]")).toBeVisible();
  await expect(detail.getByRole("list", { name: "出现处" }).getByRole("listitem").first()).toContainText("第");
  await shot("2-names");

  // 伏笔：缺省看还开着的——第 2 章埋下的那一件；头上是后端那一句「账记到第 N 章」。切到全部，第 1 章埋下、第 3 章回收的那一件也在，写着回收在哪。
  await tab("伏笔").click();
  const threads = viewer.getByRole("list", { name: "伏笔" });
  await expect(threads.getByRole("listitem")).toHaveCount(1);
  await expect(threads.getByRole("listitem").first()).toContainText(ROSTER);
  await expect(threads.getByRole("listitem").first()).toContainText("埋在第 2 章「名册」第 1 段");
  await expect(viewer.locator("[data-threads-head]")).toContainText(status.threads.progress);
  await viewer.getByRole("group", { name: "看哪些伏笔" }).getByRole("button", { name: "全部" }).click();
  await expect(threads.getByRole("listitem")).toHaveCount(2);
  const letter = threads.getByRole("listitem").filter({ hasText: LETTER });
  await expect(letter).toHaveAttribute("data-thread-state", "resolved");
  await expect(letter.locator("[data-thread-opened]")).toHaveText("埋在第 1 章「入司」第 1 段");
  await expect(letter.locator("[data-thread-resolved]")).toHaveText("回收在第 3 章「青绫纸」第 2 段");
  await shot("3-threads");

  // 全书地图：头上「地图做了 d / t 段」原样；每段一行带摘要。
  await tab("全书地图").click();
  const map = viewer.getByRole("list", { name: "全书地图" });
  await expect(viewer.locator("[data-map-head]")).toContainText(status.map.progress);
  await expect(map.locator("[data-map-segment]").first()).toBeVisible();
  await expect(map.locator("[data-map-summary]").first()).toHaveText("这一段的段摘要。");
  await shot("4-map");

  // 回章：地图那一段点「第 a—b 章」回到各章那一块。
  await map.locator("[data-map-segment] button").first().click();
  await expect(tab("各章")).toHaveAttribute("aria-selected", "true");

  // 四块哪一块都没有「读不到…的形状」：界面认的每一格真回包里都有。
  await expect(viewer.getByText(/读不到/)).toHaveCount(0);
  // 翻看全程只读：五条读接口都问到了，一条写都没有。
  expect(asked.filter((one) => one.method !== "GET")).toEqual([]);
  const paths = new Set(asked.map((one) => one.path.replace(/\/organizer\/names\/[^/]+$/, "/organizer/names/{id}")));
  for (const route of ["/api/organizer/chapters", "/api/organizer/names", "/api/organizer/names/{id}", "/api/organizer/threads", "/api/organizer/map"]) {
    expect([...paths], route).toContain(route);
  }
});
