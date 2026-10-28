import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startReviseWorld, type World } from "./lib/world";

/**
 * 继续抽卡的几版收进同一张卡组，横向翻「版本 1 / 2 / 3」（作者 10-28：「新版本与旧版本是并行的，而不是替代关系，改名叫版本1、版本2，取消新/旧的说法」
 * 「点击「重新抽卡」后……新版本直接显示在提议卡片的右侧，呈横向<>切换风格……做得醒目一点」「总之要把多版本重新抽卡归并成一个thread内的感觉」；
 * 单子 order-fe-reroll-version-deck）。
 *
 * 真浏览器、真后端，不拦网络（README 第 1 条；只有拍「正在抽」那一页时把那一轮的请求先压一下再放）。模型是每一轮都提议的确定模型（`startReviseWorld`）：
 * 作者话里用「」点到哪一句就改哪一句，同一句第 n 次改带「（第 n 版）」。截图在仓库根的 `.tmp/reroll-versions/`。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startReviseWorld();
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

// 两倍像素：截图给作者看，量的是 CSS 像素。
// 高一点：卡组整张要在侧栏顶上钉着的那两块（提议列表、上下文）下面截得下。
test.use({ viewport: { width: 1440, height: 1600 }, deviceScaleFactor: 2 });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/reroll-versions");
const V1 = "浆色怎么也仿不出来";
const V2 = "浆色怎么也仿不出来（第 2 版）";
const V3 = "浆色怎么也仿不出来（第 3 版）";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const head = (page: Page): Locator => page.getByRole("group", { name: "live mode 导航" });
const count = (page: Page): Locator => head(page).locator("[data-live-count]");
const proposed = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"]`);
const deck = (page: Page): Locator => sidebar(page).locator("[data-version-deck]");
const pager = (page: Page): Locator => deck(page).getByRole("group", { name: "这一处的几个版本" });
const label = (page: Page): Locator => deck(page).locator("[data-version-pager-label]");
const capsuleVersions = (page: Page): Locator => head(page).getByRole("group", { name: "这一处的几个版本" });

type Row = { id: string; status: string; note: string | null; from: string | null; text: string };

/** 清单里每一条（id、状态、理由那一格、改自哪一条、改成的字），按先后。 */
function onDisk(world: World): Row[] {
  const db = new DatabaseSync(join(world.packagePath, "collab.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const rows = db
      .prepare("SELECT id, status, outcome_note, derived_from_item_id, payload_json FROM change_item ORDER BY rowid")
      .all() as { id: string; status: string; outcome_note: string | null; derived_from_item_id: string | null; payload_json: string }[];
    return rows.map((row) => ({ id: row.id, status: row.status, note: row.outcome_note, from: row.derived_from_item_id, text: (JSON.parse(row.payload_json) as { text: string }).text }));
  } finally {
    db.close();
  }
}

/** 书里第 3 章那一份（采纳以后看写进去的是哪一版）。 */
async function chapter3(world: World): Promise<string> {
  const response = await fetch(`${world.backendBase}/work`);
  const work = (await response.json()) as { chapters: { id: string; text: string }[] };
  return work.chapters.find((one) => one.id === "c3")?.text ?? "";
}

/** 第 1 轮：点名「浆色也对不上」，等这一轮回完，进 live。回版本 1 的 id。 */
async function firstRound(page: Page, world: World): Promise<string> {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("改「浆色也对不上」");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(1, { timeout: 30_000 });
  const enter = page.getByRole("button", { name: "进入 live mode" });
  if (await enter.isVisible()) await enter.click();
  await expect(count(page)).toHaveText("1/1", { timeout: 30_000 });
  return onDisk(world)[0].id;
}

/** 在卡（或卡组此刻翻到的那一页）上「继续抽卡」、写一句、按框里那颗发出去。 */
async function drawAgain(page: Page, rootId: string, words: string) {
  const card = proposed(page, rootId);
  await card.getByRole("button", { name: "继续抽卡", exact: true }).click();
  await card.getByRole("textbox", { name: "继续抽卡" }).fill(words);
  await card.getByRole("button", { name: "继续抽卡", exact: true }).click();
}

/** 记下「正在抽」那一页出现过没有（一闪而过，事后去问问不到：先挂上观察）。 */
async function watchDrawing(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __drawing: string[] }).__drawing = seen;
    new MutationObserver(() => {
      const page = document.querySelector("[data-version-drawing]");
      const label = document.querySelector("[data-version-pager-label]")?.textContent ?? "";
      if (page !== null) seen.push(`${page.getAttribute("data-version-drawing")}|${label}`);
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  });
}
const drawingSeen = (page: Page) => page.evaluate(() => (window as unknown as { __drawing: string[] }).__drawing);

async function shoot(page: Page, target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  // 底对齐再拍：顶上钉着的那两块不盖住它（窗口拉高了，整张截得下）。
  await target.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.mouse.move(2, 2);
  // 冻结过渡：翻页那 200ms 的滑动、转圈都定在终点。
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 第 2 版（以及第 3 版）：在版本 1 上继续抽卡；`third` 时再在版本 2 上抽一次。回几版的 id，按版本排。 */
async function versions(page: Page, world: World, third = false): Promise<string[]> {
  const root = await firstRound(page, world);
  // 等的是「抽出来了」（正在抽那一页收掉了），不只是「版本 2 / 2」：正在抽那一页自己也写着「版本 2 / 2」。
  await drawAgain(page, root, "再收一点「浆色也对不上」");
  await expect.poll(() => onDisk(world).length, { timeout: 30_000 }).toBe(2);
  await expect(deck(page).locator("[data-version-drawing]")).toHaveCount(0, { timeout: 30_000 });
  await expect(label(page)).toHaveText("版本 2 / 2");
  if (third) {
    await drawAgain(page, root, "再狠一点「浆色也对不上」");
    await expect.poll(() => onDisk(world).length, { timeout: 30_000 }).toBe(3);
    await expect(deck(page).locator("[data-version-drawing]")).toHaveCount(0, { timeout: 30_000 });
    await expect(label(page)).toHaveText("版本 3 / 3");
  }
  return onDisk(world).map((row) => row.id);
}

test("继续抽卡：卡组马上多一页「正在抽」并翻过去，出来以后是版本 2；版本 1 照旧待处理、翻回去看得见内容；那一轮在对话里折成一行，「看这一版」翻到版本 2", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  const root = await firstRound(page, world);
  await watchDrawing(page);
  // 拍「正在抽」那一页：这一轮的请求先压着，拍完再放（不改它，只是晚一点发出去）。
  let release: () => void = () => undefined;
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/api/agent/chat", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await drawAgain(page, root, "再收一点「浆色也对不上」");
  await expect(deck(page).locator('[data-version-drawing="running"]')).toBeVisible();
  await expect(label(page)).toHaveText("版本 2 / 2");
  await shoot(page, deck(page), "3-drawing.png");
  // 放了以后那一路只是原样放行（不拆：拆的那一刻还压着的那一个请求就没人放了）。
  release();

  await expect.poll(() => onDisk(world).map((row) => [row.status, row.text]), { timeout: 30_000 }).toEqual([
    ["pending", V1],
    ["pending", V2],
  ]);
  const [v1, v2] = onDisk(world).map((row) => row.id);
  expect(await drawingSeen(page)).toContain("running|版本 2 / 2");
  // 出来了：那一页换成版本 2，卡组在版本 1 那张卡原来的位置（第 1 轮里），版本 2 那一轮不另画一整张卡。
  await expect(deck(page).locator("[data-version-drawing]")).toHaveCount(0, { timeout: 15_000 });
  await expect(label(page)).toHaveText("版本 2 / 2");
  await expect(deck(page).locator(`[data-version-page="${v2}"]`)).toContainText(V2);
  expect(await deck(page).count()).toBe(1);
  await expect(proposed(page, root).locator("[data-version-deck]")).toHaveCount(1);
  await expect(sidebar(page).locator(`[data-proposed-item-id="${v2}"] [data-card-title]`)).toHaveCount(0);

  // 那一轮折成一行：「第 2 轮 · 继续抽卡：「…」→ 版本 2」。
  const line = sidebar(page).locator("[data-reroll-line]");
  await expect(line).toHaveCount(1);
  await expect(line.locator("[data-reroll-open]")).toHaveText("第 2 轮 · 继续抽卡：「再收一点「浆色也对不上」」 → 版本 2");
  await shoot(page, line, "4-reroll-line.png");

  // 翻回版本 1：照旧待处理，内容是版本 1 的字（diff 照旧画在卡上），「最初那一版」。
  await pager(page).getByRole("button", { name: "看版本 1" }).click();
  await expect(label(page)).toHaveText("版本 1 / 2");
  const first = deck(page).locator(`[data-version-page="${v1}"]`);
  await expect(first).toContainText(V1);
  await expect(first).not.toContainText("（第 2 版）");
  await expect(deck(page).locator("[data-version-meta]")).toHaveText("待处理 · 最初那一版");
  await expect(first.getByRole("button", { name: "应用本版", exact: true })).toBeVisible();
  await shoot(page, deck(page), "2-deck-version-1.png");

  // 「看这一版」：翻到版本 2。
  await line.getByRole("button", { name: "看这一版" }).click();
  await expect(label(page)).toHaveText("版本 2 / 2");
  await expect(deck(page).locator("[data-version-meta]")).toContainText("你说：「再收一点「浆色也对不上」」");
  // 点这一行看那一轮原样（作者那一句、过程都在），再收起来。
  await line.locator("[data-reroll-open]").click();
  await expect(sidebar(page).locator("[data-reroll-line]")).toHaveCount(0);
  await expect(sidebar(page).getByRole("button", { name: "收起第 2 轮" })).toBeVisible();
  // 整页扫不到「重新抽卡」「新版本」「旧版本」（作者：改名、取消新/旧的说法）。
  const words = await page.locator("body").innerText();
  for (const old of ["重新抽卡", "新版本", "旧版本", "新一版"]) expect(words, old).not.toContain(old);
});

test("正文里的 live 跟着卡组翻到的那一版画；✓ 应用的是当前那一版：应用版本 1 → 书里是版本 1 的字，版本 2 已拒绝、翻过去看得见；撤销 → 两版都待处理；胶囊上换版本，卡组跟着翻", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  const [v1, v2] = await versions(page, world);
  // 胶囊上「版本 ‹ 2/2 ›」，同卡组那一份。
  await expect(capsuleVersions(page).locator("[data-live-versions-at]")).toHaveText("2/2");
  await shoot(page, head(page), "5-capsule-versions.png");

  // 卡上翻到版本 1：正文里的 live 换成画版本 1（胶囊上 1/2）。
  await pager(page).getByRole("button", { name: "看版本 1" }).click();
  await expect(capsuleVersions(page).locator("[data-live-versions-at]")).toHaveText("1/2", { timeout: 15_000 });

  // 胶囊上翻到第 2 版：卡组跟着翻。
  await capsuleVersions(page).getByRole("button", { name: "看第 2 版" }).click();
  await expect(label(page)).toHaveText("版本 2 / 2", { timeout: 15_000 });
  // 再翻回版本 1，胶囊 ✓：应用的是版本 1。
  await capsuleVersions(page).getByRole("button", { name: "看第 1 版" }).click();
  await expect(label(page)).toHaveText("版本 1 / 2", { timeout: 15_000 });
  await head(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => onDisk(world).map((row) => [row.id, row.status, row.note]), { timeout: 15_000 }).toEqual([
    [v1, "adopted", null],
    [v2, "rejected", "选了版本 1，自动拒绝"],
  ]);
  await expect.poll(() => chapter3(world)).toContain(V1);
  expect(await chapter3(world)).not.toContain("（第 2 版）");

  // 版本 2 已拒绝：翻过去照样看得见内容和理由。
  await pager(page).getByRole("button", { name: "看版本 2" }).click();
  const second = deck(page).locator(`[data-version-page="${v2}"]`);
  await expect(second).toContainText(V2);
  await expect(deck(page).locator("[data-version-status]")).toHaveText("已拒绝");
  await expect(second.locator("[data-outcome-note]")).toHaveText("放弃理由：选了版本 1，自动拒绝");

  // 撤回（卡组那一页上；撤回前问一句，按「是」）：两版都回到待处理。版本 1 是更早一轮的，采纳以后 live 里那一处整格拿掉了（同 `live-versions-tally`
  // 「反过来」那一场），胶囊上没有它，从卡上撤。
  await pager(page).getByRole("button", { name: "看版本 1" }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await deck(page).getByRole("button", { name: "撤回", exact: true }).click();
  await expect.poll(() => onDisk(world).map((row) => [row.status, row.note]), { timeout: 15_000 }).toEqual([
    ["pending", null],
    ["pending", null],
  ]);
});

test("只继续抽卡不挑：前几版都待处理；「舍弃本版」只拒那一版；「舍弃全部」把还待处理的都拒了；提议列表一家算一行「· 3 版」", async ({ page, world }) => {
  test.setTimeout(180_000);
  const [v1, v2, v3] = await versions(page, world, true);
  expect(onDisk(world).map((row) => row.status)).toEqual(["pending", "pending", "pending"]);
  // 提议列表：一家几版算一行，「待处理 1」按家数。
  const row = page.getByRole("region", { name: "提议列表" }).locator("[data-live-queue-row]");
  await expect(row).toHaveCount(1);
  await expect(row.locator("[data-live-queue-versions]")).toHaveText(" · 3 版");

  await pager(page).getByRole("button", { name: "看版本 2" }).click();
  await expect(label(page)).toHaveText("版本 2 / 3");
  await shoot(page, deck(page), "1-deck-version-2-of-3.png");

  // 翻到版本 1，「舍弃本版」：只拒它。
  await pager(page).getByRole("button", { name: "看版本 1" }).click();
  await deck(page).getByRole("button", { name: "舍弃本版", exact: true }).click();
  await expect.poll(() => onDisk(world).map((one) => [one.id, one.status]), { timeout: 15_000 }).toEqual([
    [v1, "rejected"],
    [v2, "pending"],
    [v3, "pending"],
  ]);
  // 「舍弃全部」：还待处理的两版一起拒，理由「舍弃全部」；作者自己拒的那一版不动。
  await pager(page).getByRole("button", { name: "看版本 2" }).click();
  await deck(page).getByRole("button", { name: "舍弃全部", exact: true }).click();
  await expect.poll(() => onDisk(world).map((one) => [one.status, one.note]), { timeout: 15_000 }).toEqual([
    ["rejected", null],
    ["rejected", "舍弃全部"],
    ["rejected", "舍弃全部"],
  ]);
  await expect(deck(page).getByRole("button", { name: "舍弃全部" })).toHaveCount(0);
});

test("侧栏最窄 260px：卡组不横滚、边沿那一窄条在卡宽里；翻页胶囊的按钮 ≥ 28px", async ({ page, world }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
  });
  await versions(page, world, true);
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(260);
  await pager(page).getByRole("button", { name: "看版本 2" }).click();
  await expect(label(page)).toHaveText("版本 2 / 3");
  await expect(deck(page).locator("[data-version-edge]")).toHaveCount(2);
  for (const button of await pager(page).getByRole("button").all()) {
    const box = await button.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(28);
  }
  const [deckBox, edges] = await Promise.all([deck(page).boundingBox(), deck(page).locator("[data-version-edge]").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON() as DOMRect))]);
  for (const edge of edges) {
    expect(edge.left).toBeGreaterThanOrEqual((deckBox?.x ?? 0) - 0.5);
    expect(edge.right).toBeLessThanOrEqual((deckBox?.x ?? 0) + (deckBox?.width ?? 0) + 0.5);
  }
  const [scrollWidth, clientWidth] = await sidebar(page).locator('[data-collab-scroll="live"]').evaluate((element) => [element.scrollWidth, element.clientWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  await shoot(page, deck(page), "6-deck-260.png");
});
