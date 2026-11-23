import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startReviseWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";
import { allProposalSectionsOpen, openCapsule } from "./lib/proposalBar";

/**
 * 同一处有两版、采纳一版另一版自动拒绝（作者 10-28；~~作废~~）之后，live 胶囊的计数、拖动条、各档的数不许乱（作者 10-11：「接纳新出的修改，导致旧修改作废之后，好像
 * livemode胶囊里的状态会错乱，索引数和滑动条里的分类都会错误」）。
 *
 * 真后端、真浏览器，不拦网络。后端是每一轮都提议的确定模型（`startReviseWorld`，`backend/e2e_fixture.py` 的 `_revise_model`）：
 * - 作者发一句 → 第 3 章那三处各流过来一条（A「被潮气浸透一角」、B「浆色也对不上」、C「南市方向有火光」），live 自己进预览；
 * - live 面板上走到 B，「继续抽卡」（~~「在此基础上修改」~~，作者 10-11 改名）写一句带着「浆色也对不上」→ 这一轮流过来 B 的第 2 版 B2，并进 B 那一处
 *   （第 2 处，「版 1 2」）。~~作者 10-15「点击继续抽卡后，默认拒绝旧版本」：B 自动拒绝、离开 live，B2 自己一处排在最后；「版 1 2」要在 B 那张卡上撤回
 *   那次自动拒绝才出来~~——作者 10-28 起几版并行，B 照旧待处理，单列一条断这件事。
 * - 下面三条问版本机制：采纳 B2（B 自动拒绝，作者 10-28；~~作废~~）/ 反过来切回第 1 版采纳 B（B2 自动拒绝；10-12 起 B 是更早一轮处理过的，这一处
 *   整格拿掉）/ 两处的队列里第 2 处有两版。
 *
 * 每一步记下胶囊「n/M」、各档的数（`data-live-panel-counts`）、队列里每一处的状态（`data-live-queue-status`）、拖动条按章分的那几段
 * （`data-live-scrub-segment` 的标题）：`.tmp/be-live-versions-tally/seen-*.json`（报告最前面那张表）。截图同一个目录。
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

test.use({ viewport: { width: 1440, height: 900 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/be-live-versions-tally");

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const panel = (page: Page): Locator => page.getByRole("region", { name: "提议列表" });
const head = (page: Page): Locator => page.getByRole("group", { name: "审阅提议导航" });
const count = (page: Page): Locator => head(page).locator("[data-live-count]");
const deckButton = (page: Page, name: string): Locator => head(page).getByRole("button", { name, exact: true });

type Seen = { position: string; counts: string; rows: string[]; segments: string[] };

/** 各档的数那一行（不用指上去，轮询用它）。 */
async function countsOf(page: Page): Promise<string> {
  return ((await panel(page).locator("[data-live-panel-counts]").textContent()) ?? "").trim();
}

/** 队列里每一处的状态（不用指上去，轮询用它）。 */
async function rowsOf(page: Page): Promise<string[]> {
  /*
    照队里的先后（`data-live-queue-index`），~~照画出来的先后~~：作者 11-21 起列表按状态分段（单子 order-proposal-sections），已采纳那一段画在待处理上面，
    画出来的第 2 行不再是队里第 2 处。
  */
  return panel(page)
    .locator("[data-live-queue-row]")
    .evaluateAll((items) =>
      items
        .map((one) => ({ at: Number(one.getAttribute("data-live-queue-index")), status: one.querySelector("[data-live-queue-status]")?.getAttribute("data-live-queue-status") ?? "" }))
        .sort((a, b) => a.at - b.at)
        .map((one) => one.status),
    );
}

/**
 * 这一刻胶囊、各档的数、队列每一处的状态、拖动条那几段。拖动条要指到计数上才出来，**整段重试到读得到为止**（指上去那一下可能正赶上
 * 胶囊重画）；轮询别用它，用上面两个。
 */
async function seen(page: Page): Promise<Seen> {
  let value: Seen | null = null;
  await expect(async () => {
    const position = ((await count(page).textContent()) ?? "").trim();
    const counts = await countsOf(page);
    const rows = await rowsOf(page);
    await count(page).hover();
    const scrubber = page.locator("[data-live-scrubber]");
    await expect(scrubber).toBeVisible({ timeout: 2_000 });
    const segments = await scrubber
      .locator("[data-live-scrub-segment]")
      .evaluateAll((items) => items.map((one) => one.getAttribute("title") ?? ""));
    await page.mouse.move(2, 2);
    await expect(scrubber).toBeHidden({ timeout: 2_000 });
    value = { position, counts, rows, segments };
  }).toPass({ timeout: 15_000 });
  return value as unknown as Seen;
}

function note(name: string, value: Seen) {
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(resolve(SHOTS, `seen-${name}.json`), `${JSON.stringify(value)}\n`);
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await panel(page).screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 发一句，等这一轮回完（模型收尾那一句出来）。 */
async function say(page: Page, words: string) {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(words);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText("这几处都提好了。").first()).toBeVisible({ timeout: 30_000 });
}

/**
 * 光标挪到第 `at` 处（从 1 数），等批阅那一组按得下去。**整段重试到站稳为止**：一轮回完时 live 会自己跳回第一条待处理的（`roundEnd`），
 * 那一跳可能晚于「回答出来了」那一刻，刚挪到的又被拽回去。
 */
async function goTo(page: Page, at: number, total: number, then?: () => Promise<void>) {
  await expect(async () => {
    for (let guard = 0; guard < total * 2; guard += 1) {
      const [now] = ((await count(page).textContent()) ?? "").trim().split("/").map(Number);
      if (now === at) break;
      await head(page).getByRole("button", { name: now < at ? "下一处" : "上一处" }).click();
    }
    await expect(count(page)).toHaveText(`${at}/${total}`, { timeout: 1_000 });
    await expect(head(page).getByRole("group", { name: "批阅" })).toBeVisible({ timeout: 2_000 });
    await then?.();
  }).toPass({ timeout: 20_000 });
}

/** 开书、到第 3 章、发第一句：三处（或点到的那几处）流过来，live 自己进预览。 */
async function open(page: Page, words: string, total: number) {
  // 问的是行本身，不是分段：各段先都开着（作者 11-21 起按状态分段、缺省只开待处理，单子 order-proposal-sections；`allProposalSectionsOpen`）。
  await allProposalSectionsOpen(page);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await say(page, words);
  // 流过来时 live 自己进预览；没进（设置里关着自动跳之类）就从面板上点进去。
  const enter = panel(page).page().getByRole("button", { name: "进入审阅提议" });
  if (await enter.isVisible()) await enter.click();
  // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
  await openCapsule(page);
  await expect(count(page)).toHaveText(new RegExp(`^\\d/${total}$`), { timeout: 30_000 });
}

/**
 * 在第 `at` 处「继续抽卡」（~~「在此基础上修改」~~），话里带着那一句：这一轮流过来那一处的新一版，等这一轮回完。新一版并进那一处（「版 1 2」
 * 出来，画的是新一版）——~~10-15 起旧的那一版这时被自动拒绝、离开 live，新一版自己一处、排在最后（`rerollAndUndo` 把旧的撤回来）~~，作者 10-28
 * 起几版并行，旧的照旧待处理。
 */
async function reroll(page: Page, at: number, total: number, words: string) {
  await goTo(page, at, total, () => expect(deckButton(page, "继续抽卡")).toBeEnabled({ timeout: 2_000 }));
  await deckButton(page, "继续抽卡").click();
  // ~~在卡里（`panel(page)`）~~：作者 10-14 胶囊挪到顶上，框贴着胶囊条底下浮着。
  const dialog = page.locator("[data-live-below] [data-live-deck-dialog]");
  await dialog.getByLabel("继续抽卡").fill(words);
  // ~~「送出去」~~：框里那一颗跟着叫「继续抽卡」（`LiveHead.tsx` 的 `ReviseBox`）。
  await dialog.getByRole("button", { name: "继续抽卡", exact: true }).click();
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(2, { timeout: 30_000 });
}

/**
 * 继续抽卡，等第 `at` 处摆出「版 1 2」。~~再在旧那一版的卡上「撤回」那次自动拒绝、旧的并进新一版那一处（在最后一处）~~（`rerollAndUndo`，10-15
 * 那一版）：作者 10-28 起旧的照旧待处理，新一版并进旧的那一处，位置不动。
 */
async function rerollTwoVersions(page: Page, at: number, total: number, words: string) {
  await reroll(page, at, total, words);
  await goTo(page, at, total, () =>
    expect(head(page).getByRole("group", { name: "这一处的几个版本" }).getByRole("button")).toHaveCount(2, { timeout: 2_000 }),
  );
}

/** 第 `index` 轮（从 0 数）切到「过程」：那一轮的卡卸掉（作者翻去看过程时就是这样），它们这一拍不读清单、不报。 */
async function hideRound(page: Page, index: number) {
  const round = sidebar(page).locator(`article[data-round-index="${index}"]`);
  await round.getByRole("tab", { name: /^过程 · / }).click();
  await expect(round.locator("[data-proposed-item-id]")).toHaveCount(0);
}

/**
 * 面板重读一遍：第 `index` 轮切回「回复」，那一轮的卡重新挂上、各自去读清单、把自己那一条报上来。**只有这几张卡报**——这一拍最后报的
 * 就是它们那几条。
 */
async function showRound(page: Page, index: number) {
  const round = sidebar(page).locator(`article[data-round-index="${index}"]`);
  await round.getByRole("tab", { name: "回复" }).click();
  await expect(round.locator("[data-proposed-item-id]").first()).toBeVisible();
  await page.waitForTimeout(1_000);
}

const PENDING_3 = "待处理 3 · 已采纳 0 · 已拒绝 0 · 失败 0";
const PENDING_2 = "待处理 2 · 已采纳 0 · 已拒绝 0 · 失败 0";
const ONE_ADOPTED_OF_3 = "待处理 2 · 已采纳 1 · 已拒绝 0 · 失败 0";

/** 采纳了一版之后那一处该是的样子：总数不变、已采纳 +1、待处理 −1、没有多出一档、那一处是「已采纳」、拖动条还是同一章一段。 */
async function expectOneAdopted(page: Page, at: number, total: number, counts: string) {
  await expect.poll(() => countsOf(page), { timeout: 15_000 }).toBe(counts);
  const now = await seen(page);
  expect(now.position.endsWith(`/${total}`)).toBe(true);
  expect(now.rows).toHaveLength(total);
  expect(now.rows[at - 1]).toBe("adopted");
  expect(now.rows.filter((one) => one === "superseded")).toEqual([]);
  expect(new Set(now.segments).size).toBe(1);
  expect(now.segments).toHaveLength(1);
}

/** 那一处整格拿掉之后：剩下两处（A、C）都待处理，没有「已作废」那一档，拖动条还是同一章一段。 */
async function expectRemoved(page: Page) {
  await expect.poll(() => countsOf(page), { timeout: 15_000 }).toBe(PENDING_2);
  const now = await seen(page);
  expect(now.position.endsWith("/2")).toBe(true);
  expect(now.rows).toEqual(["pending", "pending"]);
  expect(new Set(now.segments).size).toBe(1);
}

/** 清单里每一条（id、状态、改自哪一条），按记进去的先后。 */
function onDisk(world: World): { id: string; status: string; from: string | null }[] {
  const db = new DatabaseSync(join(world.packagePath, "collab.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const rows = db.prepare("SELECT id, status, derived_from_item_id FROM change_item ORDER BY rowid").all() as {
      id: string;
      status: string;
      derived_from_item_id: string | null;
    }[];
    return rows.map((row) => ({ id: row.id, status: row.status, from: row.derived_from_item_id }));
  } finally {
    db.close();
  }
}

test("继续抽卡之后：B 照旧待处理，B2 并进 B 那一处（第 2 处、「版 1 2」、画 B2）；总数 3 不变、各档的数「待处理 3」、拖动条不多出一段", async ({
  page,
  world,
}) => {
  test.setTimeout(120_000);
  await open(page, "把这三句改一下", 3);
  await reroll(page, 2, 3, "再收一点「浆色也对不上」");

  // 库里：A、B、C、B2（改自 B）；四条都待处理（变异点：留着自动拒，B 是 rejected）。
  await expect.poll(() => onDisk(world).map((row) => row.status)).toEqual(["pending", "pending", "pending", "pending"]);
  const [a, b, c, b2] = onDisk(world);
  expect(b2.from).toBe(b.id);

  // live：还是三处、都待处理；画着的是 A、B2、C——B2 并进 B 那一处，位置不动。
  await expect.poll(() => countsOf(page), { timeout: 15_000 }).toBe(PENDING_3);
  await expect
    .poll(() => panel(page).locator("[data-live-queue-row]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-live-queue-row"))))
    .toEqual([a.id, b2.id, c.id]);
  const after = await seen(page);
  note("3n-1-after-reroll", after);
  await shoot(page, "after-reroll.png");
  expect(after.position.endsWith("/3")).toBe(true);
  expect(after.rows).toEqual(["pending", "pending", "pending"]);
  expect(new Set(after.segments).size).toBe(1);
  // B 那一处两版：「版 1 2」，画的是第 2 版。
  await goTo(page, 2, 3);
  await expect(head(page).getByRole("group", { name: "这一处的几个版本" }).getByRole("button")).toHaveCount(2);
  // 「版本 ‹ 2/2 ›」（10-28 起左右翻，~~「版 1 2」按着的那一颗~~）：画的是第 2 版。
  await expect(head(page).getByRole("group", { name: "这一处的几个版本" }).locator("[data-live-versions-at]")).toHaveText("2/2");
});

test("三处、B 那一处有两版：采纳 B2（B 自动拒绝）→ 那一处「已采纳」、总数 3 不变、各档的数对、拖动条不多出一段；重读之后照旧；撤回 → 回到待处理", async ({
  page,
  world,
}) => {
  test.setTimeout(120_000);
  await open(page, "把这三句改一下", 3);
  note("3-1-all-pending", await seen(page));
  await rerollTwoVersions(page, 2, 3, "再收一点「浆色也对不上」");
  const twoVersions = await seen(page);
  note("3-2-B-has-two-versions", twoVersions);
  // ~~"3/3"~~（10-15：B 那一处是 B2 自己开的那一格，排在最后）：作者 10-28 起 B2 并进 B 那一处，还是第 2 处。
  expect(twoVersions.position).toBe("2/3");
  expect(twoVersions.counts).toBe(PENDING_3);

  // 胶囊停在 B 那一处、画的是 B2（新一版）：在胶囊上采纳。这时第 1 轮（B 那一张卡）切在「过程」上，B 的卡没挂着。
  await hideRound(page, 0);
  await goTo(page, 2, 3);
  // 「版本 ‹ 2/2 ›」（10-28 起左右翻，~~「版 1 2」按着的那一颗~~）：画的是第 2 版。
  await expect(head(page).getByRole("group", { name: "这一处的几个版本" }).locator("[data-live-versions-at]")).toHaveText("2/2");
  await deckButton(page, "应用").click();
  await expect.poll(async () => (await rowsOf(page))[1], { timeout: 15_000 }).not.toBe("pending");
  const adopted = await seen(page);
  note("3-3-B2-adopted", adopted);
  await shoot(page, "after-B2-adopted.png");
  await expectOneAdopted(page, 2, 3, ONE_ADOPTED_OF_3);
  // 库里：B 自动拒绝（作者 10-28；~~作废~~）。
  await expect.poll(() => onDisk(world).map((row) => row.status)).toEqual(["pending", "rejected", "pending", "adopted"]);

  // 面板重读之后：第 1 轮切回「回复」，B 那一张卡挂上、报「B 已拒绝」——没在画的那一版报的结论不动这一处（`decided`）。
  await showRound(page, 0);
  const reread = await seen(page);
  note("3-4-B2-adopted-after-reread", reread);
  await expectOneAdopted(page, 2, 3, ONE_ADOPTED_OF_3);

  // 撤回 B2（胶囊停在 B 那一处，「撤销」；撤回前会问一句，作者按「是」，同 `live-queue.spec.ts`）：后端把 B2 放回待处理、因它被自动拒的 B
  // 也放回待处理（`revert_status` 认 `rejected_by_item_id`），这一处回到待处理。
  await goTo(page, 2, 3);
  page.once("dialog", (dialog) => void dialog.accept());
  await deckButton(page, "撤销").click();
  await expect.poll(() => countsOf(page), { timeout: 15_000 }).toBe(PENDING_3);
  const undone = await seen(page);
  note("3-5-B2-undone", undone);
  expect(undone.rows).toEqual(["pending", "pending", "pending"]);
  expect(undone.position).toBe("2/3");
  await expect.poll(() => onDisk(world).map((row) => row.status)).toEqual(["pending", "pending", "pending", "pending"]);
});

/*
  ~~反过来：切回第 1 版采纳 B（B2 作废）→ 那一处「已采纳」、画 B、总数不变~~（作者 10-11 那一版）——作者 10-12：「此前所有轮次接受/拒绝的
  从队列（胶囊数字以及清单）中移除，所有已作废的移除」。B 是第 1 轮提的，最近一轮是 B2 流过来的那一轮（第 2 轮）：采纳 B 之后这一处整格
  拿掉（画的 B 是更早一轮处理过的；B2 10-28 起是自动拒绝、~~作废~~），总数 3 → 2。采纳 B2 那一场（上面）B2 是最近一轮的，这一处照旧在。
*/
test("反过来：切回第 1 版采纳 B（B2 自动拒绝）→ B 是第 1 轮的，这一处整格拿掉：总数 3 → 2、各档的数「待处理 2」、没有「已作废」「已采纳」；重读之后照旧", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, "把这三句改一下", 3);
  // ~~先撤回那次自动拒绝（B 回到待处理）~~：10-28 起 B 本来就待处理，「看第 1 版」在、B 能采纳。
  await rerollTwoVersions(page, 2, 3, "再收一点「浆色也对不上」");
  await head(page).getByRole("button", { name: "看第 1 版" }).click();
  await expect(head(page).getByRole("group", { name: "这一处的几个版本" }).locator("[data-live-versions-at]")).toHaveText("1/2");
  await deckButton(page, "应用").click();
  await expect.poll(() => countsOf(page), { timeout: 15_000 }).toBe(PENDING_2);
  note("3r-1-B-adopted", await seen(page));
  await shoot(page, "after-B-adopted.png");
  await expectRemoved(page);
  // 面板重读之后：B2 那一页（10-28 起收进第 1 轮那张卡组，单子 order-fe-reroll-version-deck；~~第 2 轮那一张卡~~）重挂、再报一遍「B2 已拒绝」
  // ——它那一处已经不在队里，照旧拿掉。
  await hideRound(page, 0);
  await showRound(page, 0);
  note("3r-2-B-adopted-after-reread", await seen(page));
  await expectRemoved(page);
});

test("两处、第 2 处有两版：采纳 B2 → 那一处「已采纳」、总数 2 不变", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, "改「被潮气浸透一角」「浆色也对不上」", 2);
  await rerollTwoVersions(page, 2, 2, "再收一点「浆色也对不上」");
  await hideRound(page, 0);
  await goTo(page, 2, 2);
  await deckButton(page, "应用").click();
  await expect.poll(async () => (await rowsOf(page))[1], { timeout: 15_000 }).not.toBe("pending");
  note("2-1-B2-adopted", await seen(page));
  await expectOneAdopted(page, 2, 2, "待处理 1 · 已采纳 1 · 已拒绝 0 · 失败 0");
  await showRound(page, 0);
  note("2-2-B2-adopted-after-reread", await seen(page));
  await expectOneAdopted(page, 2, 2, "待处理 1 · 已采纳 1 · 已拒绝 0 · 失败 0");
});
