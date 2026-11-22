import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { historyPage, openBookHistory, railItem } from "./lib/nav";

/**
 * 删了找得回（EXP-BATCH12 单 31 第一步；单子 `orders/order-fe-history-tm.md`，CONTROL 11-10 改：「最近删除」并进历史那一条时间线、不过期；合同
 * `contracts/history-timeline.json`）。真后端、样书，删都从界面上删（带不带墓碑是前端的事）。
 *
 * 1. 探针 B：新建一章、写字、加一拍，从章树上删掉 → 历史时间线上那一条删除 →「拿回」：字和节拍都在。
 * 2. 探针 C：时间轴上删时间点「青绫抵司」（t3）→ 拿回 → 沈砚在 t3 那一刻的说明回来了。
 * 3. 删章、删时间点、删关系卡：删完当场 ⌘Z 回到删之前（各一条）。
 * 4. 关系卡：先删关系卡、再删它一头的设定卡 → 拿回关系卡：说要先拿回那张卡，勾上一起拿回，两样都回来。
 * 5. 拿回时有一笔刚打的字没存上（那一笔存档压在半路）：先等它存上才拿回，那几个字还在。
 * 6. 筛「删除」只剩删除条目；删除条目过了 30 天照样在（浏览器时钟拨到 40 天以后）。
 * 7. ④ 新的那种自动存档（`hourly`）在面板上叫「每小时自动保存」、签「每小时」：后端真存出一份（离上一份满一小时后的一笔写入）。
 * 8. 删完底下那一条排在协作栏上方：和协作栏里模型那一格、AI 模式、发送两两不相交（量矩形）。
 *
 * 截图在仓库的 `.tmp/history-deletions/`：时间线上的删除、删了以后底下那一条（和 ⌘Z 之后、挪到协作栏上方那一截）、拿不回那一句（连依赖勾选）、新存档的名字。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/history-deletions");

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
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
test.use({ viewport: { width: 1440, height: 1000 } });

type Beat = { id: string; title: string; range: { start: number; end: number } | null };
type Book = {
  chapters: { id: string; title: string; text: string; beats: Beat[] }[];
  timeNodes: { id: string; title: string }[];
  concepts: { id: string; title: string; snapshots?: Record<string, string> }[];
  relations: { id: string; aId: string; bId: string }[];
};

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}
const book = async (world: World): Promise<Book> => (await api(world, "GET", "/work")) as Book;

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const undoBar = (page: Page): Locator => page.locator("[data-delete-undo]");
/** 删完底下那一行 5 秒后自己收（作者 11-21）：后面还要按 ⌘Z / 点它 / 量它的那几条，先把指针停在那一行的字上（停着不收；字上没有悬停样子）。 */
const holdUndoBar = (page: Page) => undoBar(page).locator("[data-delete-undo-note]").hover();

/** 原生确认框一律点头（删章、删时间点、删卡都先问一句）。 */
const acceptDialogs = (page: Page) => page.on("dialog", (dialog) => void dialog.accept());

async function openWrite(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await expect(tree(page)).toBeVisible();
}

/** 章树上那一章的 ×（指到那一行才实）。按 id 找那一行：「名册」既是第 2 章、也是第 1 章里的一拍。 */
async function deleteChapterInTree(page: Page, id: string) {
  const row = page.locator(`[data-chapter-block="${id}"] [data-chapter-row]`).first();
  await row.hover();
  await row.getByRole("button", { name: /^删除「/ }).click();
}

/** 时间轴上选中那一个时间点，详情里「删除」。 */
async function deleteTimePoint(page: Page, id: string) {
  await page.getByRole("button", { name: "时间轴", exact: true }).click();
  const row = page.locator(`[data-row-id="${id}"]`).first();
  if (!(await row.isVisible())) await page.locator('[data-row-id="sf3"] button').first().click();
  await row.click();
  await page.getByRole("button", { name: "删除", exact: true }).click();
}

/** 世界观页「设定卡」那一列（设定卡、关系卡在同一列）：那一行的 ×。 */
async function deleteWorldRow(page: Page, id: string) {
  await page.getByRole("button", { name: "设定卡", exact: true }).click();
  // 「删除」那颗和那一行的按钮是兄弟（同在 `div.group` 里），不在 `[data-setting-row]` 里面（e2e-c2 红在这里）。
  const row = page.locator(`[data-world-list] [data-setting-row="${id}"]`);
  await row.hover();
  await row.locator("..").getByRole("button", { name: /^删除 / }).click();
}

/** 「查看历史版本」在创作页那一栏：别的页上删完先回创作页。 */
async function openHistory(page: Page): Promise<Locator> {
  // ~~正文按钮条 ▤「查看历史版本」开面板~~：▤ 换成「本章历史」（落到单项 · 这一章，作者 11-15）；看版本列表从图标栏「历史」进「全书」。
  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();
  return history;
}

const deletionRow = (history: Locator, title: string): Locator => history.locator("[data-deletion-id]").filter({ hasText: title });

async function shoot(target: Locator, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const CHAPTER = { id: "01M5HS0000000000000000CHB1", title: "雨夜追查" };
const BEAT = { id: "01M5HS0000000000000000BTB1", title: "追到桥头" };
const TEXT = "夜里又下起雨来，霍临渊没有回头。\n\n桥头那盏灯还亮着。";

test("探针 B：新建一章、写字、加一拍，删掉 → 时间线上那一条删除 →「拿回」：字和节拍都在", async ({ page, world }) => {
  acceptDialogs(page);
  await api(world, "POST", "/chapters", { id: CHAPTER.id, volumeId: "v2", position: 0, title: CHAPTER.title, text: TEXT });
  await api(world, "POST", `/chapters/${CHAPTER.id}/beats`, { id: BEAT.id, position: 0, title: BEAT.title, range: { start: 0, end: 16 } });
  const before = (await book(world)).chapters.find((one) => one.id === CHAPTER.id)!;
  await openWrite(page);
  await deleteChapterInTree(page, CHAPTER.id);
  await expect(undoBar(page)).toContainText(`已删除「`);
  await expect.poll(async () => (await book(world)).chapters.some((one) => one.id === CHAPTER.id)).toBe(false);

  const history = await openHistory(page);
  const row = deletionRow(history, CHAPTER.title);
  await expect(row).toBeVisible();
  await row.click();
  const detail = history.locator("[data-deletion-detail]");
  await expect(detail).toContainText(`章「${CHAPTER.title}」`);
  await expect(detail).toContainText("你删除的");
  await expect(detail).toContainText("连带删除");
  await shoot(page.locator("[data-workbench]"), "1-timeline-deletion.png");
  await detail.locator("[data-deletion-restore]").click();
  await expect(history.getByRole("status").first()).toContainText("已撤回删除");
  const back = (await book(world)).chapters.find((one) => one.id === CHAPTER.id);
  expect(back?.text).toBe(before.text);
  expect(back?.beats.map((beat) => [beat.id, beat.title, beat.range])).toEqual(before.beats.map((beat) => [beat.id, beat.title, beat.range]));
  // 拿回过的那一条还在时间线上，标「已拿回」。
  await expect(row).toContainText("已撤回删除");
});

test("探针 C：删时间点「青绫抵司」（t3）→ 拿回 → 沈砚在 t3 那一刻的说明回来了", async ({ page, world }) => {
  acceptDialogs(page);
  const said = (await book(world)).concepts.find((one) => one.id === "k1")?.snapshots?.t3;
  expect(said, "样书里沈砚在 t3 有一段说明").toBeTruthy();
  await page.goto("/");
  await deleteTimePoint(page, "t3");
  await expect.poll(async () => (await book(world)).timeNodes.some((one) => one.id === "t3")).toBe(false);
  expect((await book(world)).concepts.find((one) => one.id === "k1")?.snapshots?.t3).toBeUndefined();

  const history = await openHistory(page);
  await deletionRow(history, "青绫抵司").click();
  await history.locator("[data-deletion-restore]").click();
  await expect(history.getByRole("status").first()).toContainText("已撤回删除");
  const now = await book(world);
  expect(now.timeNodes.some((one) => one.id === "t3")).toBe(true);
  expect(now.concepts.find((one) => one.id === "k1")?.snapshots?.t3).toBe(said);
});

test("删章：删完当场 ⌘Z 回到删之前", async ({ page, world }) => {
  acceptDialogs(page);
  const before = (await book(world)).chapters.find((one) => one.id === "c2")!;
  await openWrite(page);
  await deleteChapterInTree(page, "c2");
  await holdUndoBar(page);
  await expect.poll(async () => (await book(world)).chapters.some((one) => one.id === "c2")).toBe(false);
  // 删了以后底下那一条（单子第一步交活的截图）：章树上没了这一章，底下「已删除「…」」和「撤回删除「…」」。
  await expect(undoBar(page)).toContainText("已删除「第2章 名册」");
  await expect(undoBar(page).getByRole("button", { name: "撤回删除「第2章 名册」", exact: true })).toBeVisible();
  await mkdir(SHOTS, { recursive: true });
  // ~~`page.mouse.move(2, 2)` 再截~~：指针停在那一行的字上截（字上没有悬停样子，章树那一行也不在指针下）——挪开了那一行会在 ⌘Z 之前自己收。
  await page.screenshot({ path: resolve(SHOTS, "2-undo-bar-after-delete.png"), animations: "disabled" });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(undoBar(page)).toContainText("已撤回删除");
  const back = (await book(world)).chapters.find((one) => one.id === "c2");
  expect(back?.text).toBe(before.text);
  expect(back?.beats.map((beat) => beat.id)).toEqual(before.beats.map((beat) => beat.id));
  await expect(page.locator('[data-chapter-block="c2"]')).toBeVisible();
  await shoot(undoBar(page), "2b-restored-after-cmd-z.png");
});

test("删时间点：删完当场 ⌘Z 回到删之前", async ({ page, world }) => {
  acceptDialogs(page);
  const said = (await book(world)).concepts.find((one) => one.id === "k1")?.snapshots?.t3;
  await page.goto("/");
  await deleteTimePoint(page, "t3");
  await holdUndoBar(page);
  await expect.poll(async () => (await book(world)).timeNodes.some((one) => one.id === "t3")).toBe(false);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(undoBar(page)).toContainText("已撤回删除");
  const now = await book(world);
  expect(now.timeNodes.some((one) => one.id === "t3")).toBe(true);
  expect(now.concepts.find((one) => one.id === "k1")?.snapshots?.t3).toBe(said);
});

test("删关系卡：删完当场 ⌘Z 回到删之前", async ({ page, world }) => {
  acceptDialogs(page);
  const before = (await book(world)).relations.find((one) => one.id === "rel1")!;
  await page.goto("/");
  await deleteWorldRow(page, "rel1");
  await holdUndoBar(page);
  await expect.poll(async () => (await book(world)).relations.some((one) => one.id === "rel1")).toBe(false);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(undoBar(page)).toContainText("已撤回删除");
  expect((await book(world)).relations.find((one) => one.id === "rel1")).toEqual(before);
});

test("关系卡：先删关系卡、再删它一头的设定卡 → 拿回关系卡说要先拿回那张卡；勾上一起拿回，两样都回来", async ({ page, world }) => {
  acceptDialogs(page);
  const start = await book(world);
  const relation = start.relations.find((one) => one.id === "rel1")!;
  const end = relation.aId;
  const endTitle = start.concepts.find((one) => one.id === end)!.title;
  await page.goto("/");
  await deleteWorldRow(page, "rel1");
  await expect.poll(async () => (await book(world)).relations.some((one) => one.id === "rel1")).toBe(false);
  await deleteWorldRow(page, end);
  await expect.poll(async () => (await book(world)).concepts.some((one) => one.id === end)).toBe(false);

  const history = await openHistory(page);
  await history.getByRole("button", { name: "删除", exact: true }).click();
  // 关系卡那一条（标题是关系的名字，不是「沈砚」那一张卡那一条）。
  const rows = history.locator("[data-deletion-id]");
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasNotText: `设定卡「${endTitle}」` }).first().click();
  const detail = history.locator("[data-deletion-detail]");
  await expect(detail.locator("[data-deletion-why]")).toBeVisible();
  const depends = detail.locator("[data-deletion-depends]");
  await expect(depends).toContainText(`设定卡「${endTitle}」`);
  await expect(depends.getByRole("checkbox")).toBeChecked();
  await shoot(page.locator("[data-workbench]"), "3-cannot-restore-depends.png");
  await depends.locator("[data-deletion-restore-with]").click();
  await expect(history.getByRole("status").first()).toContainText("已撤回删除");
  const now = await book(world);
  expect(now.concepts.some((one) => one.id === end)).toBe(true);
  expect(now.relations.find((one) => one.id === "rel1")).toEqual(relation);
});

test("拿回时有一笔刚打的字没存上：先等它存上才拿回，那几个字还在", async ({ page, world }) => {
  acceptDialogs(page);
  await openWrite(page);
  // 先删「名册」，留一条能拿回的删除。
  await deleteChapterInTree(page, "c2");
  await expect.poll(async () => (await book(world)).chapters.some((one) => one.id === "c2")).toBe(false);
  // 打开第 1 章打几个字；那一笔存档压在半路，等用例放行，原样发出去。
  await tree(page).getByText("入司", { exact: true }).click();
  await expect(editor(page)).toBeVisible();
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let saves = 0;
  await page.route("**/api/chapters/c1/text", async (route) => {
    if (route.request().method() === "PUT") {
      saves += 1;
      await held;
    }
    await route.fallback();
  });
  const words = "又添一句。";
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(words);
  await expect.poll(() => saves, { timeout: 15_000 }).toBe(1);

  const history = await openHistory(page);
  await deletionRow(history, "名册").click();
  await history.locator("[data-deletion-restore]").click();
  // 那一笔还压着：不许先拿回。
  await page.waitForTimeout(1500);
  expect((await book(world)).chapters.some((one) => one.id === "c2")).toBe(false);
  release();
  await expect(history.getByRole("status").first()).toContainText("已撤回删除", { timeout: 15_000 });
  const now = await book(world);
  expect(now.chapters.some((one) => one.id === "c2")).toBe(true);
  expect(now.chapters.find((one) => one.id === "c1")?.text).toContain(words);
});

test("筛「删除」只剩删除条目；删除条目过了 30 天照样在（浏览器时钟拨到 40 天以后）", async ({ page, world }) => {
  acceptDialogs(page);
  await api(world, "POST", "/history", { label: "开工那一版" });
  await openWrite(page);
  await deleteChapterInTree(page, "c2");
  await expect.poll(async () => (await book(world)).chapters.some((one) => one.id === "c2")).toBe(false);
  // 拨时钟：面板里「今天 / 昨天」和列不列都按浏览器这一刻算，删除条目一条都不该因为老了被筛掉。
  await page.clock.install({ time: new Date(Date.now() + 40 * 24 * 3600 * 1000) });
  await page.reload();
  await railItem(page, "正文").click();
  const history = await openHistory(page);
  await expect(deletionRow(history, "名册")).toBeVisible();
  await expect(history.locator('[data-version-id]:not([data-version-id="current"])')).not.toHaveCount(0);
  await history.getByRole("button", { name: "删除", exact: true }).click();
  await expect(deletionRow(history, "名册")).toBeVisible();
  await expect(history.locator('[data-version-id]:not([data-version-id="current"])')).toHaveCount(0);
});

/**
 * 后端每一笔写入先打「当天第一次改动前」，再看离上一份满没满一小时（`backend/autosave.py`）。样书新开、刚写一笔，上一份就是刚打的那一份：
 * 把索引里那一份的时间拨回一小时多（还在今天），再写一笔，后端就另起线程真存一份 `hourly`。
 * 本地零点到一点多之间今天那一份必然不满一小时（拨回去就成了昨天，下一笔又打一份今天的），这个产品在那一段本来就存不出 `hourly`：跳过。
 */
const HOUR_AND_A_BIT = 3700 * 1000;
test("新的那种自动存档：面板上叫「每小时自动保存」、签「每小时」", async ({ page, world }) => {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  test.skip(now.getTime() - midnight < HOUR_AND_A_BIT + 5 * 60 * 1000, "本地零点到一点多：今天那一份必然不满一小时，存不出 hourly");
  type Row = { id: string; source: string; label: string };
  const list = async (): Promise<Row[]> => {
    const got = (await api(world, "GET", "/history")) as Row[] | { versions: Row[] };
    return Array.isArray(got) ? got : got.versions;
  };
  const c1 = (await book(world)).chapters.find((one) => one.id === "c1")!.text;
  await api(world, "PUT", "/chapters/c1/text", { text: `${c1}（上午写的）` });
  expect((await list()).map((one) => one.source)).toEqual(["session"]);
  const index = new DatabaseSync(join(world.packagePath, "history", "index.sqlite3"), { timeout: 5000 });
  try {
    index.prepare("UPDATE version SET created_at = ?").run(new Date(now.getTime() - HOUR_AND_A_BIT).toISOString());
  } finally {
    index.close();
  }
  await api(world, "PUT", "/chapters/c1/text", { text: `${c1}（上午写的）（一小时以后又写的）` });
  await expect.poll(async () => (await list()).map((one) => one.source), { timeout: 20_000 }).toEqual(["hourly", "session"]);
  const hourly = (await list())[0];

  await page.goto("/");
  const history = await openHistory(page);
  const row = history.locator(`[data-version-id="${hourly.id}"]`);
  await expect(row).toContainText("每小时自动保存");
  await expect(row.getByText("每小时", { exact: true })).toBeVisible();
  await row.click();
  await expect(history.locator("[data-history-pane='detail']").getByRole("heading", { name: "每小时自动保存" })).toBeVisible();
  await shoot(page.locator("[data-workbench]"), "4-hourly-name.png");
});

/**
 * 删完底下那一条排在协作栏上方（CONTROL 11-12 定：~~贴着窗口底边居中~~，压在输入框上、挡住模型那一格）。
 * 不横滚 ≠ 没压上：量矩形——那一条和协作栏里可点的几样（模型那一格、AI 模式、发送）两两不相交。
 */
test("删完底下那一条排在协作栏上方：和模型那一格、AI 模式、发送两两不相交", async ({ page, world }) => {
  acceptDialogs(page);
  await openWrite(page);
  const dock = page.locator("[data-collab-dock]");
  await expect(dock).toBeVisible();
  await deleteChapterInTree(page, "c2");
  await holdUndoBar(page);
  await expect.poll(async () => (await book(world)).chapters.some((one) => one.id === "c2")).toBe(false);
  await expect(undoBar(page)).toContainText("已删除「第2章 名册」");
  const parts: [string, Locator][] = [
    ["底下那一条", undoBar(page)],
    ["模型那一格", dock.getByRole("combobox", { name: "这本书用哪个模型" }).filter({ visible: true }).first()],
    ["AI 模式", dock.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first()],
    ["发送", dock.getByRole("button", { name: "发送", exact: true }).filter({ visible: true }).first()],
  ];
  const boxes: { name: string; x: number; y: number; width: number; height: number }[] = [];
  for (const [name, locator] of parts) {
    await expect(locator, name).toBeVisible();
    const box = await locator.boundingBox();
    expect(box, name).not.toBeNull();
    boxes.push({ name, ...box! });
  }
  const overlaps: string[] = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const [a, b] = [boxes[i], boxes[j]];
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) overlaps.push(`${a.name} × ${b.name}`);
    }
  }
  expect(overlaps).toEqual([]);

  // 挪过以后的那一截：那一条和底下的协作栏。
  const bar = boxes[0];
  const dockBox = (await dock.boundingBox())!;
  const top = Math.max(0, bar.y - 40);
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({
    path: resolve(SHOTS, "2c-undo-bar-above-dock.png"),
    animations: "disabled",
    clip: { x: 0, y: top, width: page.viewportSize()!.width, height: Math.min(page.viewportSize()!.height, dockBox.y + dockBox.height) - top },
  });
});
