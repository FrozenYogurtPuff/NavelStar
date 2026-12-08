import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, startWorld } from "./lib/world";
import { openSettings, settingsCategory, settingsPage } from "./lib/nav";

/**
 * 书架上放一本示例书；升级后能看到这一版改了什么（单子 SAMPLEBOOK，EXP-BATCH46 第 2 条，作者 12-08 批）。真浏览器、产品原样的后端，不拦网络
 * （README 第 1 条）。
 *
 * 1. 空书架点「打开示例书」进到《巡夜录》；在里面记一笔，回书架再点一次，还是同一本（记的那一笔在）、书架上只有一本、作品文件夹里也只有它。
 * 2. 运行文件夹里放一份 `CHANGELOG.md`（包里它在版本文件夹里，开发时后端看运行文件夹，同 `VERSION`）和一条升级成功的结果：提示后面有
 *    「看看改了什么」，点开是那份说明（协作栏那套 Markdown 画出来）；设置里「关于」是版本号 + 同一份说明。
 *
 * 截图三张放 `.tmp/sample-changelog/`（交活时拷进 worker-out/sample-changelog/shots/），1440×900，`VITE_AGENTATION=off` 起的页面。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/sample-changelog");

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const shelf = (page: Page) => page.getByRole("list", { name: "这台机器上的作品" });
const sampleButton = (page: Page) => shelf(page).getByRole("button", { name: "打开示例书", exact: true });
const backToShelf = async (page: Page) => {
  await page.getByRole("button", { name: "回到书架" }).click();
  await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();
};
/** 进了《巡夜录》：书名那一行印着它，后端开着的也是它。 */
async function expectInSample(page: Page, baseURL: string) {
  await expect(page.locator("[data-book-title-row]")).toContainText("巡夜录");
  const opened = (await (await page.request.get(`${baseURL}/api/packages`)).json()) as { current: string | null };
  expect(opened.current).toBe("巡夜录.navelstar");
}

/** ULID 的样子（后端只收 ULID）。 */
const MARK = "01K6S00000000000000000SB01";

test("空书架点「打开示例书」进到《巡夜录》；回书架再点一次还是同一本，书架上只有一本", async ({ page }) => {
  const world = await startWorld();
  await page.goto(world.baseURL);
  await backToShelf(page);

  // 空书架：只有「打开示例书」「新建作品」两格，示例书那一格紧挨在新建前面（新建永远是最后一格）。
  const items = shelf(page).getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0).getByRole("button", { name: "打开示例书", exact: true })).toBeVisible();
  await expect(items.nth(1).getByRole("button", { name: "新建作品", exact: true })).toBeVisible();
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "1-书架-打开示例书.png") });

  await sampleButton(page).click();
  await expectInSample(page, world.baseURL);
  // 在示例书里记一笔：再点「打开示例书」要回到的就是有这一笔的那一本（不覆盖、不另造）。
  const noted = await page.request.post(`${world.baseURL}/api/notes`, { data: { id: MARK, body: "示例书里记的一笔" } });
  expect(noted.ok(), await noted.text()).toBe(true);

  await backToShelf(page);
  await expect(shelf(page).getByRole("button", { name: /^巡夜录/ })).toHaveCount(1);
  await sampleButton(page).click();
  await expectInSample(page, world.baseURL);
  const book = (await (await page.request.get(`${world.baseURL}/api/work`)).json()) as { notes: { id: string; body: string }[] };
  expect(book.notes.map((note) => note.body)).toContain("示例书里记的一笔");

  await backToShelf(page);
  await expect(shelf(page).getByRole("button", { name: /^巡夜录/ })).toHaveCount(1);
  await expect(shelf(page).getByRole("listitem")).toHaveCount(3);
  // 作品文件夹（运行文件夹的 data/）里也只有这一本。
  const inData = (await readdir(join(world.runFolder, "data"))).filter((name) => name.endsWith(".navelstar"));
  expect(inData).toEqual(["巡夜录.navelstar"]);
});

const VERSION = "20261209-1a2b3c4";
const NOTES = `# 这一版改了什么

## 新增

- 书架上多了 **打开示例书**：一键打开示例作品《巡夜录》，先在一本写好的书里看看各个功能是什么样子。
- 设置里多了 **关于**：查看当前版本和这一版的更新说明。
- 升级之后，提示里可以点 **看看改了什么**。

## 改进

- 全书搜索也能搜到笔记、故事线、时间轴和写作守则。
- 在任何一页都可以按 ⌘K 打开搜索。
`;

test("升级提示后面有「看看改了什么」，点开是这一版的说明；设置里「关于」是版本号和同一份说明", async ({ page }) => {
  const world = await startSampleWorld();
  // 开发时后端到运行文件夹里找 VERSION、CHANGELOG.md（`data_migration._release_places`）；升级的结果在运行文件夹的 data/ 里（`updater.write_result` 的形状）。
  await writeFile(join(world.runFolder, "VERSION"), `${VERSION}\n`, "utf-8");
  await writeFile(join(world.runFolder, "CHANGELOG.md"), NOTES, "utf-8");
  await mkdir(join(world.runFolder, "data"), { recursive: true });
  await writeFile(
    join(world.runFolder, "data", "update-result.json"),
    JSON.stringify({ kind: "upgraded", from: "20261130-791a625", to: VERSION, reason: null, at: "2026-12-09T10:00:00+08:00", seen: false }),
    "utf-8",
  );
  await page.goto(world.baseURL);

  const notice = page.locator("[data-update-notice]");
  await expect(notice).toContainText(`已经升级到 ${VERSION}（原来是 20261130-791a625）`);
  const whatsNew = notice.getByRole("button", { name: "看看改了什么" });
  await whatsNew.click();
  const dialog = page.getByRole("dialog", { name: "更新说明" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`版本 ${VERSION}`);
  // Markdown 画出来了：小标题、粗体、列表各是各的，井号、星号不露在字里。
  await expect(dialog.getByRole("heading", { name: "新增" })).toBeVisible();
  await expect(dialog.locator("strong", { hasText: "打开示例书" })).toBeVisible();
  await expect(dialog.getByRole("listitem")).toHaveCount(5);
  expect(await dialog.textContent()).not.toMatch(/##|\*\*/);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "3-升级提示-看看改了什么.png") });

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "知道了" }).click();
  await expect(notice).toHaveCount(0);

  // —— 设置 · 关于 ——
  await openSettings(page);
  await settingsCategory(page, "about").click();
  const about = settingsPage(page);
  await expect(about.getByRole("heading", { level: 1 })).toHaveText("关于");
  await expect(about.locator("[data-about-version]")).toHaveText(VERSION);
  const notes = about.getByRole("region", { name: "更新说明" });
  await expect(notes.getByRole("heading", { name: "改进" })).toBeVisible();
  await expect(notes.getByRole("listitem")).toHaveCount(5);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "2-设置-关于.png") });
});
