import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 全书搜索补四类、⌘K 在每一页都能用（单子 SEARCHALL，EXP-BATCH46 第 3 条，作者 12-08 批），真浏览器里走一遍：
 *
 * 1. 停在**故事线页、设定卡页**（不在创作页，各在自己的标签里）按 ⌘K 开得出搜索、光标在搜索框里；开着「故事线设置」那个框（`aria-modal`）时
 *    按 ⌘K 不叠第二层，框关了再按照开。~~只有创作页按得出来（监听装在创作页左栏）~~。
 * 2. 书里有一张笔记（放在文件夹里）、一条写作守则、一条故事线写着作用描述、一个时间点写着说明：搜「旧案」，结果里四类都在（拍图给作者看）；
 *    点那张笔记，搜索收起、浮窗里开着那一张。
 *
 * 不拦网络（README 第 1 条）：开页之前用真的写入端点建笔记、守则，写故事线的作用描述。截图放 `.tmp/search-all/`（交活时拷进
 * worker-out/search-all/shots/），1440×900，`VITE_AGENTATION=off` 起的页面。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/search-all");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const searchBox = (page: Page) => page.getByRole("textbox", { name: "搜索全书", exact: true });
const results = (page: Page) => page.getByRole("list", { name: "搜索结果" });
/** 苹果上是 ⌘K、别的是 Ctrl+K（`src/platform.ts`）；Playwright 的 ControlOrMeta 同一个分法。 */
const HOTKEY = "ControlOrMeta+K";

/** id 是 ULID 的样子（后端只收 ULID）。 */
const FOLDER = "01K6S00000000000000000SF01";
const NOTE_IN_FOLDER = "01K6S00000000000000000SN01";
const NOTE_LOOSE = "01K6S00000000000000000SN02";
const RULE = "01K6S00000000000000000SR01";

async function seed(page: Page) {
  const folder = await page.request.post(`${world.baseURL}/api/note-folders`, {
    data: { id: FOLDER, title: "伏笔", parentId: null },
  });
  expect(folder.ok(), await folder.text()).toBe(true);
  for (const note of [
    { id: NOTE_IN_FOLDER, body: "北衙旧案的线头\n青绫纸从内库流出，第三十七行那个人知道。", folderId: FOLDER },
    { id: NOTE_LOOSE, body: "程录事\n和旧案有牵连，先别点破。" },
  ]) {
    const written = await page.request.post(`${world.baseURL}/api/notes`, { data: note });
    expect(written.ok(), await written.text()).toBe(true);
  }
  const rule = await page.request.post(`${world.baseURL}/api/writing-rules`, {
    data: { id: RULE, text: "旧案的线索每章最多露一处", sourceChangeItemId: null },
  });
  expect(rule.ok(), await rule.text()).toBe(true);
  const line = await page.request.patch(`${world.baseURL}/api/story-lines/l2`, {
    data: { description: "三年前那桩旧案怎么一层层翻出来" },
  });
  expect(line.ok(), await line.text()).toBe(true);
  // 样书「入司之前」文件夹里的「三年前」那个时间点：说明里也写上「旧案」，四类在同一屏里都看得到。
  const point = await page.request.patch(`${world.baseURL}/api/time-nodes/t0`, {
    data: { description: "北衙抄档，旧案就从这一年埋下。" },
  });
  expect(point.ok(), await point.text()).toBe(true);
}

test("故事线页、设定卡页按 ⌘K 开得出搜索；开着「故事线设置」那个框时不叠第二层，框关了照开", async ({ page }) => {
  await page.goto(world.baseURL);

  // —— 故事线页 ——
  await railItem(page, "故事线").click();
  const settingsButton = page.getByRole("button", { name: "设置故事线「主线」" });
  await expect(settingsButton).toBeVisible();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toHaveCount(0);
  await page.keyboard.press(HOTKEY);
  await expect(searchBox(page)).toBeVisible();
  await expect(searchBox(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(searchBox(page)).toHaveCount(0);

  // 开着别的模态框（故事线设置，`aria-modal="true"`）：⌘K 吞掉、不开。
  await settingsButton.click();
  const dialog = page.getByRole("dialog", { name: "故事线设置" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press(HOTKEY);
  // 给它一拍：开的话是同一个任务里就画出来的。
  await page.waitForTimeout(200);
  await expect(searchBox(page)).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press(HOTKEY);
  await expect(searchBox(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(searchBox(page)).toHaveCount(0);

  // —— 设定卡页 ——
  await railItem(page, "设定卡").click();
  await expect(page.getByRole("tab", { name: "分类", exact: true })).toBeVisible();
  await page.keyboard.press(HOTKEY);
  await expect(searchBox(page)).toBeVisible();
  await expect(searchBox(page)).toBeFocused();
  // 搜到的是真的后端：样书里「青绫」那几条在。
  await page.keyboard.type("青绫");
  await expect(results(page).getByRole("button", { name: "打开章「青绫纸」的正文" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(searchBox(page)).toHaveCount(0);
});

test("搜「旧案」：故事线、时间轴、写作守则、笔记都在结果里（拍图）；点那张笔记，浮窗里开着它", async ({ page }) => {
  await seed(page);
  await page.goto(world.baseURL);
  await railItem(page, "故事线").click();
  await expect(page.getByRole("button", { name: "设置故事线「主线」" })).toBeVisible();

  await page.keyboard.press(HOTKEY);
  await expect(searchBox(page)).toBeFocused();
  await page.keyboard.type("旧案");
  const list = results(page);
  // 次序是后端的（FINDWRITE 第 1 节起按类分组）：名字对得上的那几类在前——故事线「北衙旧案」、笔记「北衙旧案的线头」（第一行是笔记的名字）——
  // 一类里名字对得上的在前；再是时间轴、写作守则。~~老六类之后，故事线 → 时间轴 → 写作守则 → 笔记~~。
  const labels = () => list.getByRole("button").evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")));
  await expect.poll(async () => (await labels()).length).toBe(6);
  expect(await labels()).toEqual([
    "打开故事线「北衙旧案」的线名",
    "打开故事线「北衙旧案」的作用描述",
    "打开笔记「北衙旧案的线头」的正文",
    "打开笔记「程录事」的正文",
    "打开时间轴「三年前」的说明",
    "打开写作守则「旧案的线索每章最多露一处」的正文",
  ]);
  expect(await list.locator("[data-search-group] > h3").allTextContents()).toEqual(["故事线", "笔记", "时间轴", "写作守则"]);
  // 时间点在文件夹里：那一行底下写着「入司之前 / 三年前」。
  await expect(list.getByRole("button", { name: "打开时间轴「三年前」的说明" })).toContainText("入司之前 / 三年前");
  // 笔记在文件夹里：那一行底下写着「伏笔 / 北衙旧案的线头」。
  await expect(list.getByRole("button", { name: "打开笔记「北衙旧案的线头」的正文" })).toContainText("伏笔 / 北衙旧案的线头");
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "1-搜索结果-故事线-时间轴-守则-笔记.png") });

  await list.getByRole("button", { name: "打开笔记「北衙旧案的线头」的正文" }).click();
  await expect(searchBox(page)).toHaveCount(0);
  const win = page.locator("[data-float-window]").first();
  await expect(win.getByRole("tab", { name: "北衙旧案的线头", selected: true })).toBeVisible();
});
