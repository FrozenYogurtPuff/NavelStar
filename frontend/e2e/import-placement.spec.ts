import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { APIRequestContext, Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { railItem } from "./lib/nav";

/**
 * TXT / Word 导入以后章的先后和预览一样（EXP-BATCH3 单 8 · T2，作者 11-06 定 TXT PLAN「甲甲甲」；合同 `contracts/txt-import-placement.json`）。
 * 真后端、真界面，不拦网络：预览上画的、按钮上说的，和导进去以后 `GET /work` 读回来的先后一一对上。
 *
 * 1. 书里已有两章、都没分卷，再导一份带「第一卷」的稿子：这一次不建卷，预览在那棵树上面说一句（书里一卷都没有，是 `allLoose` 那一句），
 *    树上没有卷那一行；导进去以后新章接在原有那两章后面、都不分卷——同按钮「把这 2 章接在现有的 2 章后面」。
 * 2. 空书导一份第一卷之前有楔子的稿子：预览里楔子画在「风起」下面第一个；导进去以后顺序和预览一样（~~楔子存成不分卷、跑到全书最后~~）。
 * 3. 书里既有卷、又有「未分卷」的章，再导一份带卷的：同样不建卷，说的是 `mixed` 那一句（和第一种不一样）；新章接在「未分卷」那几章后面。
 *
 * 截图在 `.tmp/import-placement/`：三种情形的预览（第一、三种那两句是新字，要作者看）。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/import-placement");

/** 同后端 `test_txt_import_placement.py` 那三份稿子。 */
const OLD_LOOSE = "第一章 旧一\n旧正文一。\n第二章 旧二\n旧正文二。";
const NEW_WITH_VOLUME = "第一卷 新卷\n第三章 新三\n新正文三。\n第四章 新四\n新正文四。";
const PROLOGUE_FIRST = [
  "楔子",
  "那一夜，长街尽头起了火。",
  "第一卷 风起",
  "第一章 入司",
  "林七第一次走进巡夜司。",
  "第二章 点卯",
  "点卯的鼓声响了三遍。",
  "第二卷 云涌",
  "第三章 夜奔",
  "城门在身后合上。",
].join("\n");

const ALL_LOOSE = "书里原有的章都没有分卷，这一次的 1 卷不建，2 章接在它们后面；要分卷，导入以后在卷章页里建。";
const MIXED = "书里有的章在「未分卷」里，这一次的 1 卷不建，2 章接在「未分卷」那几章后面；要分卷，导入以后在卷章页里建。";

/** 第三种情形的书：先导一份带卷的（建「旧卷」），再导一份没有卷的（照旧不分卷、接在最后）——书里就既有卷、又有「未分卷」的章。 */
const OLD_WITH_VOLUME = "第一卷 旧卷\n第一章 旧一\n旧正文一。\n第二章 旧二\n旧正文二。";
const LATER_LOOSE = "第一章 散一\n散正文一。\n第二章 散二\n散正文二。";

async function seed(request: APIRequestContext, baseURL: string, text: string, filename: string) {
  const answered = await request.post(`${baseURL}/api/import/manuscript`, { data: { text, filename, overrides: {} } });
  expect(answered.ok(), await answered.text()).toBe(true);
}

type Row = [string | null, string];

/** 书里现在的先后：每一章带它在哪一卷（没分卷是 `null`）。`GET /work` 的 `chapters` 就是全书的次序（同后端 `_book_order`）。 */
async function bookOrder(request: APIRequestContext, baseURL: string): Promise<Row[]> {
  const answered = await request.get(`${baseURL}/api/work`);
  expect(answered.ok(), await answered.text()).toBe(true);
  const work = (await answered.json()) as { volumes: { id: string; title: string }[]; chapters: { volumeId: string | null; title: string }[] };
  const volumes = new Map(work.volumes.map((volume) => [volume.id, volume.title]));
  return work.chapters.map((chapter) => [chapter.volumeId === null ? null : (volumes.get(chapter.volumeId) ?? "?"), chapter.title]);
}

/**
 * 预览那棵树画出来的先后：每一章带它画在哪一卷下面（卷那一行之前的章是 `null`）。读的是屏幕上那一行行，不是回包——要比的就是作者看见的。
 */
async function drawnOrder(tree: Locator): Promise<Row[]> {
  const rows = await tree.getByRole("listitem").evaluateAll((items) =>
    items.map((item) => ({
      volume: item.getAttribute("data-level") === "volume",
      title: item.querySelector(":scope > span > span:first-child")?.textContent ?? "",
    })),
  );
  const drawn: Row[] = [];
  let volume: string | null = null;
  for (const row of rows) {
    if (row.volume) volume = row.title;
    else drawn.push([volume, row.title]);
  }
  return drawn;
}

async function openImport(page: Page, manuscript: string, name: string): Promise<Locator> {
  await page.goto("/");
  await railItem(page, "更多").click();
  await page.getByRole("button", { name: "导入 TXT / Word" }).click();
  const panel = page.getByRole("dialog", { name: "导入 TXT / Word" });
  await panel.getByLabel("要导入的 TXT 或 Word 文件").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(manuscript, "utf-8") });
  return panel;
}

async function shoot(target: Locator, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("书里两章都没分卷、导一份带「第一卷」的：预览上说这一次不建卷、树上没有卷那一行；导进去以后新章接在后面、都不分卷，同按钮说的", async ({
  page,
  request,
  world,
}) => {
  // 书里先有两章、都没分卷（照产品那一路导进去：稿子里没有卷）。
  await seed(request, world.baseURL, OLD_LOOSE, "旧稿.txt");
  expect(await bookOrder(request, world.baseURL)).toEqual([
    [null, "旧一"],
    [null, "旧二"],
  ]);

  const panel = await openImport(page, NEW_WITH_VOLUME, "新稿.txt");
  const tree = panel.getByRole("list", { name: "认出来的卷和章" });
  await expect(tree.getByText("新三", { exact: true })).toBeVisible();
  const said = panel.getByText(ALL_LOOSE, { exact: true });
  await expect(said).toBeVisible();
  // 摆在树上面：那一句的底边在树的顶边之上。
  const saidBox = await said.boundingBox();
  const treeBox = await tree.boundingBox();
  expect(saidBox !== null && treeBox !== null && saidBox.y + saidBox.height <= treeBox.y).toBe(true);
  // 树上没有卷那一行：回包本来就没有（`volumes` 是 []），章都在卷那一行之前。
  await expect(tree.getByText("新卷", { exact: true })).toHaveCount(0);
  expect(await drawnOrder(tree)).toEqual([
    [null, "新三"],
    [null, "新四"],
  ]);
  await shoot(panel, "1-loose-book-preview.png");

  const confirm = panel.getByRole("button", { name: "把这 2 章接在现有的 2 章后面" });
  await confirm.click();
  // 回执照实说：这一次建了 0 卷（合同 `import.volumesNote`）。回执是后端答完才出现的，磁盘上那一笔事务也就落完了。
  await expect(page.getByText(/已经接进来 0 卷 2 章/)).toBeVisible();
  expect(await bookOrder(request, world.baseURL)).toEqual([
    [null, "旧一"],
    [null, "旧二"],
    [null, "新三"],
    [null, "新四"],
  ]);
});

test("空书导一份第一卷之前有楔子的：预览里楔子在「风起」下面第一个、不说那一句；导进去以后顺序和预览一样", async ({ page, request, world }) => {
  expect(await bookOrder(request, world.baseURL)).toEqual([]);

  const panel = await openImport(page, PROLOGUE_FIRST, "风起.txt");
  const tree = panel.getByRole("list", { name: "认出来的卷和章" });
  await expect(tree.getByText("夜奔", { exact: true })).toBeVisible();
  const drawn = await drawnOrder(tree);
  expect(drawn).toEqual([
    ["风起", "楔子"],
    ["风起", "入司"],
    ["风起", "点卯"],
    ["云涌", "夜奔"],
  ]);
  // 这一次的卷照建，没有那一句。
  await expect(panel.getByText(/这一次的 \d+ 卷不建/)).toHaveCount(0);
  await shoot(panel, "2-prologue-preview.png");

  await panel.getByRole("button", { name: "把这 4 章导进来" }).click();
  await expect(page.getByText(/已经接进来 2 卷 4 章/)).toBeVisible();
  expect(await bookOrder(request, world.baseURL)).toEqual(drawn);
});

test("书里既有卷、又有「未分卷」的章，导一份带卷的：同样不建卷，说的是 mixed 那一句（和书里一卷都没有那一句不一样）；新章接在「未分卷」那几章后面", async ({
  page,
  request,
  world,
}) => {
  await seed(request, world.baseURL, OLD_WITH_VOLUME, "旧稿.txt");
  await seed(request, world.baseURL, LATER_LOOSE, "散稿.txt");
  // 前提：书里真的既有卷、又有「未分卷」的章。
  expect(await bookOrder(request, world.baseURL)).toEqual([
    ["旧卷", "旧一"],
    ["旧卷", "旧二"],
    [null, "散一"],
    [null, "散二"],
  ]);

  const panel = await openImport(page, NEW_WITH_VOLUME, "新稿.txt");
  const tree = panel.getByRole("list", { name: "认出来的卷和章" });
  await expect(tree.getByText("新三", { exact: true })).toBeVisible();
  await expect(panel.getByText(MIXED, { exact: true })).toBeVisible();
  await expect(panel.getByText(ALL_LOOSE, { exact: true })).toHaveCount(0);
  expect(await drawnOrder(tree)).toEqual([
    [null, "新三"],
    [null, "新四"],
  ]);
  await shoot(panel, "3-mixed-book-preview.png");

  await panel.getByRole("button", { name: "把这 2 章接在现有的 4 章后面" }).click();
  await expect(page.getByText(/已经接进来 0 卷 2 章/)).toBeVisible();
  expect(await bookOrder(request, world.baseURL)).toEqual([
    ["旧卷", "旧一"],
    ["旧卷", "旧二"],
    [null, "散一"],
    [null, "散二"],
    [null, "新三"],
    [null, "新四"],
  ]);
});
