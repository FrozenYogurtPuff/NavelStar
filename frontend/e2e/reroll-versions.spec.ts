import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type ParallelCall } from "./lib/fakeChatProvider";
import { startReviseWorld, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";
import { openCapsule } from "./lib/proposalBar";

/**
 * 继续抽卡的几版收进同一张卡组，横向翻「版本 1 / 2 / 3」（作者 10-28：「新版本与旧版本是并行的，而不是替代关系，改名叫版本1、版本2，取消新/旧的说法」
 * 「点击「重新抽卡」后……新版本直接显示在提议卡片的右侧，呈横向<>切换风格……做得醒目一点」「总之要把多版本重新抽卡归并成一个thread内的感觉」；
 * 单子 order-fe-reroll-version-deck）；作者看过截图返修（fix1）：拿掉边沿露出的前后几版、胶囊整宽（不宽居中、宽了靠左）、「正在生成」只到第一个字、对话里
 * 那一行只写「第 2 轮 · 版本 2」、作者那句话做成页面顶上的气泡。
 *
 * 真浏览器、真后端，不拦网络（README 第 1 条；只有拍「正在生成」那一页时把那一轮的请求先压一下再放）。前几条的模型是每一轮都提议的确定模型
 * （`startReviseWorld`）：作者话里用「」点到哪一句就改哪一句，同一句第 n 次改带「（第 n 版）」。「先出字、再出卡」那一条换成本机的假服务商
 * （`startFakeChatProvider` 的 `leadTools` + `pace` + `hold`：慢一点开口、说一句停在闸上）。截图在仓库根的 `.tmp/reroll-versions/`。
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
const head = (page: Page): Locator => page.getByRole("group", { name: "审阅提议导航" });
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
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("改「浆色也对不上」");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(1, { timeout: 30_000 });
  const enter = page.getByRole("button", { name: "进入审阅提议" });
  if (await enter.isVisible()) await enter.click();
  // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
  await openCapsule(page);
  await expect(count(page)).toHaveText("1/1", { timeout: 30_000 });
  return onDisk(world)[0].id;
}

/** 在卡（或最新宿主轮的卡组此刻翻到的那一页）上「继续抽卡」、写一句、按框里那颗发出去。 */
async function drawAgain(page: Page, rootId: string, words: string) {
  const host = (await deck(page).count()) > 0 ? deck(page) : proposed(page, rootId);
  await host.getByRole("button", { name: "继续抽卡", exact: true }).click();
  await host.getByRole("textbox", { name: "继续抽卡" }).fill(words);
  await host.getByRole("button", { name: "继续抽卡", exact: true }).click();
}

/** 记下「正在生成」那一页出现过没有（一闪而过，事后去问问不到：先挂上观察）。 */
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

/**
 * 卡组那一页每一次变动时「正在生成」在不在、「AI 说」里是什么字（`正在生成|字`）：「正在生成」只该在第一个字之前——两样同时在过就是没换掉。
 */
async function watchGenerating(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __generating: string[] }).__generating = seen;
    new MutationObserver(() => {
      const deck = document.querySelector("[data-version-deck]");
      if (deck === null) return;
      const generating = deck.querySelector("[data-version-generating]") !== null;
      const said = deck.querySelector("[data-version-voice] p")?.textContent ?? "";
      seen.push(`${generating ? "正在生成" : "-"}|${said}`);
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  });
}
const generatingSeen = (page: Page) => page.evaluate(() => (window as unknown as { __generating: string[] }).__generating);

/**
 * 胶囊上「版本 2 / 3」那几个字在胶囊里的位置（量字本身：那一格是撑满的，量它看不出居中没有）、胶囊的左右边和宽。
 */
function labelPlace(page: Page) {
  return pager(page).evaluate((element) => {
    const label = element.querySelector("[data-version-pager-label]") as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(label);
    const text = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return { textLeft: text.left, textRight: text.right, boxLeft: box.left, boxRight: box.right, width: box.width };
  });
}

/** 字在胶囊正中（左右各差不过 1px；作者 10-28 返修 fix2：「胶囊上的版本文字改成始终居中吧」）。`wide` 问的是胶囊宽没宽过 420（~~宽过就靠左~~那一档拿掉了）。 */
async function expectCentered(page: Page, wide: boolean) {
  const at = await labelPlace(page);
  expect(at.width > 420, `胶囊宽 ${at.width}`).toBe(wide);
  expect(Math.abs((at.textLeft + at.textRight) / 2 - (at.boxLeft + at.boxRight) / 2)).toBeLessThanOrEqual(1);
}

/**
 * 一组里左箭头、字、右箭头三样墨的竖直中心（作者 10-28 返修 fix2：「调整 <> 和 文本的高度，现在高度没有对齐」）。画的图标量 svg 的框（那两笔上下对称，框心就是
 * 墨心）；字量字形真画出来的那一截——基线（字的框顶 + 字体的上伸）加上画布量出来的墨的上下伸，不量行框：字符「‹」的行框是正的，墨却落在 x 高那一截。
 */
function inkCenters(group: Locator, label: string) {
  return group.evaluate((element, selector) => {
    const ink = (node: Element): number => {
      const svg = node.querySelector("svg");
      if (svg !== null) {
        const box = svg.getBoundingClientRect();
        return box.top + box.height / 2;
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      const style = getComputedStyle(node);
      const context = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
      context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const metrics = context.measureText((node.textContent ?? "").trim());
      const baseline = box.top + metrics.fontBoundingBoxAscent;
      return baseline - (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
    };
    const buttons = element.querySelectorAll("button");
    return [ink(buttons[0]), ink(element.querySelector(selector) as Element), ink(buttons[buttons.length - 1])];
  }, label);
}

/** 三样的竖直中心两两差不过 1px。 */
async function expectAligned(group: Locator, label: string) {
  const centers = await inkCenters(group, label);
  expect(Math.max(...centers) - Math.min(...centers), `左箭头 / 字 / 右箭头的竖直中心 ${centers.map((one) => one.toFixed(2)).join(" / ")}`).toBeLessThanOrEqual(1);
}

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
  // 等的是「抽出来了」（正在生成那一页收掉了），不只是「版本 2 / 2」：正在生成那一页自己也写着「版本 2 / 2」。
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

test("继续抽卡：卡组改画在最新一版所在轮，2 版时 R1 留跳转条且 R2 不折叠、宿主页无重复气泡/回复，翻回 v1 展示 R1 上下文；3 版时卡组迁到 R3，R2 纯抽卡旧轮折成「第 2 轮 · 版本 2」且可点翻、展开原样", async ({
  page,
  world,
}) => {
  test.setTimeout(180_000);
  const root = await firstRound(page, world);
  await watchDrawing(page);
  // 拍「正在生成」那一页（第一个字之前）：这一轮的请求先压着，拍完再放（不改它，只是晚一点发出去）。
  let release: () => void = () => undefined;
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/api/agent/chat", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await drawAgain(page, root, "再收一点「浆色也对不上」");
  await expect(deck(page).locator("[data-version-generating]")).toHaveText("版本 2 · 正在生成……");
  await expect(label(page)).toHaveText("版本 2 / 2");
  await expect(deck(page).locator("[data-version-said]")).toHaveText("再收一点「浆色也对不上」");
  await shoot(page, deck(page), "3-generating.png");
  // 放了以后那一路只是原样放行（不拆：拆的那一刻还压着的那一个请求就没人放了）。
  release();

  await expect.poll(() => onDisk(world).map((row) => [row.status, row.text]), { timeout: 30_000 }).toEqual([
    ["pending", V1],
    ["pending", V2],
  ]);
  const [v1, v2] = onDisk(world).map((row) => row.id);
  expect(await drawingSeen(page)).toContain("running|版本 2 / 2");
  // 2 版场景：卡组迁到最新一版（第 2 轮 v2）所在位置，第 2 轮含当前最新宿主绝不折叠；第 1 轮 v1 原位置留指向第 2 轮的跳转条。
  await expect(deck(page).locator("[data-version-drawing]")).toHaveCount(0, { timeout: 15_000 });
  await expect(label(page)).toHaveText("版本 2 / 2");
  await expect(deck(page).locator(`[data-version-page="${v2}"]`)).toContainText(V2);
  expect(await deck(page).count()).toBe(1);
  await expect(proposed(page, v2).locator(`[data-version-deck="${root}"]`)).toHaveCount(1);
  await expect(proposed(page, v1).locator(`[data-version-stub="${v1}"]`)).toContainText("版本 1 已经收进第 2 轮那张卡");
  await expect(sidebar(page).locator("[data-reroll-line]")).toHaveCount(0);

  // 宿主轮（第 2 轮）本版页不重复画作者气泡与「AI 说」（外层第 2 轮已有）。
  await expect(deck(page).locator("[data-version-said]")).toHaveCount(0);
  await expect(deck(page).locator("[data-version-voice]")).toHaveCount(0);

  // 翻回版本 1：照旧待处理，内容是版本 1 的字，显示第 1 轮的作者气泡与「AI 说」。
  await pager(page).getByRole("button", { name: "看版本 1" }).click();
  await expect(label(page)).toHaveText("版本 1 / 2");
  const first = deck(page).locator(`[data-version-page="${v1}"]`);
  await expect(first).toContainText(V1);
  await expect(first).not.toContainText("（第 2 版）");
  await expect(deck(page).locator("[data-version-said]")).toHaveText("改「浆色也对不上」");
  await expect(deck(page).locator("[data-version-voice]")).toContainText("这几处都提好了。");
  await expect(first.getByRole("button", { name: "应用本版", exact: true })).toBeVisible();
  await shoot(page, deck(page), "2-deck-version-1.png");

  // 翻回版本 2 后点第 1 轮跳转条「看这一版」：翻回版本 1 并定位到第 2 轮卡组。
  await pager(page).getByRole("button", { name: "看版本 2" }).click();
  await expect(label(page)).toHaveText("版本 2 / 2");
  await proposed(page, v1).getByRole("button", { name: "看这一版" }).click();
  await expect(label(page)).toHaveText("版本 1 / 2");

  // 再抽第 3 版（第 3 轮）：卡组迁到第 3 轮 v3，第 2 轮纯抽卡旧轮被接管后折成「第 2 轮 · 版本 2」，第 1 轮跳转条更新指向第 3 轮。
  await pager(page).getByRole("button", { name: "看版本 2" }).click();
  await drawAgain(page, root, "再狠一点「浆色也对不上」");
  await expect.poll(() => onDisk(world).length, { timeout: 30_000 }).toBe(3);
  const v3 = onDisk(world)[2].id;
  await expect(deck(page).locator("[data-version-drawing]")).toHaveCount(0, { timeout: 15_000 });
  await expect(label(page)).toHaveText("版本 3 / 3");
  await expect(proposed(page, v3).locator(`[data-version-deck="${root}"]`)).toHaveCount(1);
  await expect(deck(page).locator(`[data-version-page="${v3}"]`)).toContainText(V3);
  await expect(deck(page).locator("[data-version-said]")).toHaveCount(0);
  await expect(deck(page).locator("[data-version-voice]")).toHaveCount(0);
  await expect(proposed(page, v1).locator(`[data-version-stub="${v1}"]`)).toContainText("版本 1 已经收进第 3 轮那张卡");

  // 第 2 轮纯抽卡旧轮折成一行，字恰好是「第 2 轮 · 版本 2」（作者那句话、「继续抽卡」都不在这一行）。
  const line = sidebar(page).locator("[data-reroll-line]");
  await expect(line).toHaveCount(1);
  const row = line.getByRole("button", { name: "第 2 轮 · 版本 2", exact: true });
  await expect(row).toHaveText("第 2 轮 · 版本 2");
  await expect(line).not.toContainText("继续抽卡");
  await shoot(page, line, "4-reroll-line.png");

  // 点那一行（整行可点，指针是手）：翻到版本 2，展示第 2 轮的作者气泡与「AI 说」。
  expect(await row.evaluate((element) => getComputedStyle(element).cursor)).toBe("pointer");
  await row.click();
  await expect(label(page)).toHaveText("版本 2 / 3");
  await expect(deck(page).locator("[data-version-said]")).toHaveText("再收一点「浆色也对不上」");
  await expect(deck(page).locator("[data-version-voice]")).toContainText("这几处都提好了。");
  // 行尾「▾」看第 2 轮原样（作者那一句、指向第 3 轮的跳转条都在），再收起来。
  await line.getByRole("button", { name: "看第 2 轮原样" }).click();
  await expect(sidebar(page).locator("[data-reroll-line]")).toHaveCount(0);
  await expect(proposed(page, v2).locator(`[data-version-stub="${v2}"]`)).toContainText("版本 2 已经收进第 3 轮那张卡");
  const foldBack = sidebar(page).getByRole("button", { name: "收起第 2 轮" });
  await expect(foldBack).toBeVisible();
  await foldBack.click();
  await expect(sidebar(page).locator("[data-reroll-line]")).toHaveCount(1);
  // 整页扫不到「重新抽卡」「新版本」「旧版本」（作者：改名、取消新/旧的说法）。
  const words = await page.locator("body").innerText();
  for (const old of ["重新抽卡", "新版本", "旧版本", "新一版", "正在抽", "你说：", "最初那一版"]) expect(words, old).not.toContain(old);
});

test("正文里的 live 跟着卡组翻到的那一版画；✓ 应用的是当前那一版：应用版本 1 → 书里是版本 1 的字，版本 2 已拒绝、翻过去看得见；撤销 → 两版都待处理；胶囊上换版本，卡组跟着翻", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  const [v1, v2] = await versions(page, world);
  // 胶囊上「版本 ‹ 2/2 ›」，同卡组那一份。
  await expect(capsuleVersions(page).locator("[data-live-versions-at]")).toHaveText("2/2");
  // 胶囊上那一组的箭头同卡组那一对、和「2/2」上下对齐（返修 fix2）。
  await expectAligned(capsuleVersions(page), "[data-live-versions-at]");
  await shoot(page, head(page), "5-capsule-versions.png");
  await shoot(page, capsuleVersions(page), "5b-capsule-versions-closeup.png");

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
  await expect(second.locator("[data-settled-tag]")).toHaveText("已拒绝");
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
  /*
    按 316 宽量（11-14 之前的缺省）：右栏缺省 11-14 起是 400（作者，单子 order-collab-layout-abcf · A），这一条量的是这个宽度下的排法，照旧摆成 316。
    带迁移记号：没记号的 316 会被读成 400（`appearance.ts` 的 `rightWidthMigrated`）。
  */
  await page.addInitScript(() => window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 316, rightWidthMigrated: true })));
  const [v1, v2, v3] = await versions(page, world, true);
  expect(onDisk(world).map((row) => row.status)).toEqual(["pending", "pending", "pending"]);
  // 提议列表：一家几版算一行，「待处理 1」按家数。
  const row = page.getByRole("region", { name: "提议列表" }).locator("[data-live-queue-row]");
  await expect(row).toHaveCount(1);
  await expect(row.locator("[data-live-queue-versions]")).toHaveText(" · 3 版");

  await pager(page).getByRole("button", { name: "看版本 2" }).click();
  await expect(label(page)).toHaveText("版本 2 / 3");
  // 316 宽（11-14 之前的缺省，上面摆的）：字居中；箭头和字上下对齐。
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(316);
  await expectCentered(page, false);
  await expectAligned(pager(page), "[data-version-pager-label]");
  await shoot(page, deck(page), "1-deck-version-2-of-3-316.png");
  await shoot(page, pager(page), "7-pager-316.png");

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

test("侧栏拖宽到 520px：胶囊宽过 420px，「版本 2 / 3」照旧居中（~~靠左~~，返修 fix2）、箭头和字上下对齐；‹ › 照旧贴两端", async ({ page, world }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 520 }));
  });
  await versions(page, world, true);
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(520);
  await pager(page).getByRole("button", { name: "看版本 2" }).click();
  await expect(label(page)).toHaveText("版本 2 / 3");
  await expectCentered(page, true);
  await expectAligned(pager(page), "[data-version-pager-label]");
  // ‹ › 贴两端：两颗按钮各在胶囊的一头。
  const [box, buttons] = await Promise.all([pager(page).boundingBox(), pager(page).getByRole("button").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON() as DOMRect))]);
  expect(buttons[0].left - (box?.x ?? 0)).toBeLessThanOrEqual(1);
  expect((box?.x ?? 0) + (box?.width ?? 0) - buttons[1].right).toBeLessThanOrEqual(1);
  await shoot(page, deck(page), "8-deck-version-2-of-3-520.png");
  await shoot(page, pager(page), "9-pager-520.png");
});

test("侧栏最窄 260px：卡组不横滚、没有边沿那几条、字居中；翻页胶囊的按钮 ≥ 28px", async ({ page, world }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
  });
  await versions(page, world, true);
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(260);
  await pager(page).getByRole("button", { name: "看版本 2" }).click();
  await expect(label(page)).toHaveText("版本 2 / 3");
  await expect(deck(page).locator("[data-version-edge]")).toHaveCount(0);
  await expectCentered(page, false);
  await expectAligned(pager(page), "[data-version-pager-label]");
  for (const button of await pager(page).getByRole("button").all()) {
    const box = await button.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(28);
  }
  const [scrollWidth, clientWidth] = await sidebar(page).locator('[data-collab-scroll="live"]').evaluate((element) => [element.scrollWidth, element.clientWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  await shoot(page, deck(page), "6-deck-260.png");
});

/**
 * 「先出字、再出卡」那一路要模型慢一点开口、说一句停住：换成本机的假服务商（`leadTools`），书是样书（产品原样的后端，模型指到这个服务商）。
 */
const paced = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(["model-a"]);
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
paced.use({ viewport: { width: 1440, height: 1600 }, deviceScaleFactor: 2 });

async function api(world: World, method: string, route: string, body: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

/** 第 3 章「浆色也对不上」那一处改成 `text`（同确定模型那一份）。 */
const proposeAt = (id: string, text: string): ParallelCall => ({
  id,
  name: "propose_text_change",
  args: { chapter_id: "c3", action: "replace_exact", exact_text: "浆色也对不上", new_text: text, rationale: "版本计数验收：浆色也对不上" },
});

paced("「正在生成」只在第一个字到之前：先出字——那一块换掉、字流进「AI 说」、标题旁一个小点；改动出来了换成版本 2，同一段「AI 说」接着画；这一轮跑完小点消失", async ({
  page,
  world,
  provider,
}) => {
  paced.setTimeout(150_000);
  await api(world, "PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: ["model-a"] });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  // 第 1 轮：一开口就提版本 1（不说话），工具回来以后那一次照旧回「收到（model-a）」。
  provider.leadTools({ lead: "", calls: [proposeAt("call-v1", V1)] });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("改「浆色也对不上」");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => onDisk(world).length, { timeout: 30_000 }).toBe(1);
  await expect(sidebar(page).getByText("收到（model-a）")).toHaveCount(1, { timeout: 30_000 });
  const root = onDisk(world)[0].id;

  // 第 2 轮（继续抽卡）：过 2.5 秒才开口，先说一句、停在闸上，放了以后才提版本 2。
  provider.leadTools({ lead: "我把这一句再收一点。", calls: [proposeAt("call-v2", V2)] });
  provider.pace(2500, 0);
  provider.hold();
  await watchGenerating(page);
  await drawAgain(page, root, "再收一点");
  const generating = deck(page).locator("[data-version-generating]");
  const voice = deck(page).locator("[data-version-voice]");
  await expect(generating).toHaveText("版本 2 · 正在生成……");
  await expect(voice).toHaveCount(0);

  // 第一段字到了：「正在生成」那一块不在了，字在「AI 说」里，标题旁一个小点（闸压着，这一轮停在这一句后面）。
  await expect(voice.locator("p")).toHaveText("我把这一句再收一点。", { timeout: 30_000 });
  await expect(generating).toHaveCount(0);
  await expect(voice.locator("[data-version-voice-live]")).toBeVisible();
  await shoot(page, deck(page), "3b-streaming.png");

  // 放闸：改动出来了，卡组平滑迁到第 2 轮（宿主）并停在版本 2；本轮外层已展示 AI 回复，卡组内不重复画「AI 说」，第 1 轮留指向第 2 轮的跳转条。
  provider.release();
  await expect.poll(() => onDisk(world).length, { timeout: 30_000 }).toBe(2);
  const v2 = onDisk(world)[1].id;
  await expect(proposed(page, v2).locator(`[data-version-deck="${root}"]`)).toHaveCount(1, { timeout: 30_000 });
  await expect(deck(page).locator(`[data-version-page="${v2}"]`)).toContainText(V2, { timeout: 30_000 });
  await expect(deck(page).locator("[data-version-drawing]")).toHaveCount(0, { timeout: 30_000 });
  await expect(deck(page).locator("[data-version-voice-live]")).toHaveCount(0, { timeout: 30_000 });
  await expect(deck(page).locator("[data-version-voice]")).toHaveCount(0);
  await expect(sidebar(page).locator('article[data-round-index="1"]')).toContainText("我把这一句再收一点。");
  await expect(proposed(page, root).locator(`[data-version-stub="${root}"]`)).toContainText("版本 1 已经收进第 2 轮那张卡");
  await expect(label(page)).toHaveText("版本 2 / 2");

  // 整个过程里：「正在生成」出现过；它和「AI 说」里的字从没同时在过。
  const states = await generatingSeen(page);
  expect(states.some((one) => one.startsWith("正在生成|"))).toBe(true);
  expect(states.filter((one) => one.startsWith("正在生成|") && one !== "正在生成|")).toEqual([]);
});

/**
 * 跨轮混合提议真实浏览器验收（1440×900 整页清晰截图）：
 * 第 1 轮提 2 处（a1、b1），第 2 轮既有 a1 的并列版本 2（a2，version_of=a1）又有独立新提议（c1）。
 * 确认最新一轮直接渲染卡组与独立新卡、不倒吸回第 1 轮且无重复气泡/回复，第 1 轮保留 b1 完整卡并在 a1 原位置显示指向第 2 轮的跳转条。
 */
const mixed = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(["model-a"]);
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
mixed.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

const proposeExact = (id: string, exact: string, text: string, rationale: string, versionOf?: string): ParallelCall => ({
  id,
  name: "propose_text_change",
  args: {
    chapter_id: "c3",
    action: "replace_exact",
    exact_text: exact,
    new_text: text,
    rationale,
    ...(versionOf !== undefined ? { version_of: versionOf } : {}),
  },
});

mixed("跨轮混合提议（R1 两处 + R2 含 v2 与独立新 v1）：最新轮渲染卡组与独立新卡且无重复回复，旧轮保留其余卡与指向最新轮跳转条（1440×900 验收截图）", async ({
  page,
  world,
  provider,
}) => {
  mixed.setTimeout(150_000);
  await api(world, "PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: ["model-a"] });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });

  // 第 1 轮：提两处（a1 改青绫纸浆色、b1 改潮气浸透）。
  const r1Reply = "第 1 轮两处细节改法已经提好，先看整体语气。";
  provider.say(r1Reply);
  provider.leadTools({
    lead: "",
    calls: [
      proposeExact("call-a1", "浆色也对不上", V1, "把青绫纸的浆色写得更难仿"),
      proposeExact("call-b1", "被潮气浸透一角", "被潮气洇透了半角", "用「洇透」贴合雨夜潮气"),
    ],
  });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("先改青绫纸浆色和信纸潮气这两处");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => onDisk(world).length, { timeout: 30_000 }).toBe(2);
  await expect(sidebar(page).getByText(r1Reply)).toHaveCount(1, { timeout: 30_000 });
  const [a1, b1] = onDisk(world).map((row) => row.id);

  // 第 2 轮：a1 明确并列对比出第 2 版（a2，version_of=a1）+ 独立新提议 c1（改南市火光）。
  const r2Reply = "第 2 轮已将青绫纸一处作为版本 2 与上一版并列，同时附上南市火光的独立改法。";
  provider.say(r2Reply);
  provider.leadTools({
    lead: "",
    calls: [
      proposeExact("call-a2", "浆色也对不上", "浆色冷得刺眼，绝非旧纸", "换一种冷峻写法并列对比", a1),
      proposeExact("call-c1", "南市方向有火光", "南市坊间腾起火光", "顺手收紧火光动感"),
    ],
  });
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("青绫纸那处和上一版并列对比再抽一版，顺便改一句南市火光");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => onDisk(world).length, { timeout: 30_000 }).toBe(4);
  await expect(sidebar(page).getByText(r2Reply)).toHaveCount(1, { timeout: 30_000 });

  const rows = onDisk(world);
  expect(rows.map((row) => row.status)).toEqual(["pending", "pending", "pending", "pending"]);
  const [, , a2Row, c1Row] = rows;
  expect(a2Row.from).toBe(a1);
  expect(c1Row.from).toBeNull();
  const [a2, c1] = [a2Row.id, c1Row.id];

  const round1 = sidebar(page).locator('article[data-round-index="0"]');
  const round2 = sidebar(page).locator('article[data-round-index="1"]');
  // 第 2 轮含最新宿主与独立新卡，绝不折叠。
  await expect(sidebar(page).locator("[data-reroll-line]")).toHaveCount(0);

  // 第 1 轮：无卡组被倒吸回来；a1 显示指向第 2 轮的跳转条；b1 照旧是完整独立提议卡。
  await expect(round1.locator("[data-version-deck]")).toHaveCount(0);
  await expect(round1.locator(`[data-version-stub="${a1}"]`)).toContainText("版本 1 已经收进第 2 轮那张卡");
  await expect(round1.locator(`[data-version-stub="${a1}"]`).getByRole("button", { name: "看这一版" })).toBeVisible();
  await expect(round1.locator(`[data-proposed-item-id="${b1}"]`)).toContainText("用「洇透」贴合雨夜潮气");
  await expect(round1.locator(`[data-proposed-item-id="${b1}"]`).getByRole("button", { name: "应用", exact: true })).toBeVisible();

  // 第 2 轮：a2 直接作为宿主渲染版本卡组（版本 2 / 2），无重复气泡与「AI 说」；c1 完整画在第 2 轮。
  const round2Deck = round2.locator(`[data-proposed-item-id="${a2}"] [data-version-deck="${a1}"]`);
  await expect(round2Deck).toHaveCount(1);
  await expect(round2Deck.locator("[data-version-pager-label]")).toHaveText("版本 2 / 2");
  await expect(round2Deck).toContainText("换一种冷峻写法并列对比");
  await expect(round2Deck).toContainText("冷得刺眼，绝非旧纸");
  await expect(round2Deck.locator("[data-version-said]")).toHaveCount(0);
  await expect(round2Deck.locator("[data-version-voice]")).toHaveCount(0);
  await expect(round2.locator(`[data-proposed-item-id="${c1}"]`)).toContainText("顺手收紧火光动感");
  await expect(round2.locator(`[data-proposed-item-id="${c1}"]`).getByRole("button", { name: "应用", exact: true })).toBeVisible();
  await expect(round2.locator(`[data-proposed-item-id="${c1}"] [data-version-deck]`)).toHaveCount(0);
  await expect(round2.locator(`[data-proposed-item-id="${c1}"] [data-version-stub]`)).toHaveCount(0);

  // 截图 1（1440×900）：最新一轮（第 2 轮）完整呈现轮头、作者气泡、版本 2 / 2 卡组（无重复气泡/回复）与独立新卡。
  mkdirSync(SHOTS, { recursive: true });
  await round2.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "1-最新轮展示版本卡组.png"), animations: "disabled" });

  // 截图 2（1440×900）：旧轮（第 1 轮）原位置显示「版本 1 已经收进第 2 轮那张卡 · 看这一版」跳转条、其余独立卡与第 1 轮回复。
  const stubEl = round1.locator(`[data-version-stub="${a1}"]`);
  await round1.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "2-旧轮显示指向最新轮的跳转条.png"), animations: "disabled" });

  // 点旧轮跳转条「看这一版」：翻到版本 1，展示第 1 轮作者气泡与「AI 说」；翻回版本 2 再次隐藏。
  await stubEl.getByRole("button", { name: "看这一版" }).click();
  await expect(round2Deck.locator("[data-version-pager-label]")).toHaveText("版本 1 / 2");
  await expect(round2Deck.locator("[data-version-said]")).toHaveText("先改青绫纸浆色和信纸潮气这两处");
  await expect(round2Deck.locator("[data-version-voice]")).toContainText(r1Reply);
  await round2Deck.getByRole("button", { name: "看版本 2" }).click();
  await expect(round2Deck.locator("[data-version-pager-label]")).toHaveText("版本 2 / 2");
  await expect(round2Deck.locator("[data-version-said]")).toHaveCount(0);
  await expect(round2Deck.locator("[data-version-voice]")).toHaveCount(0);
});
