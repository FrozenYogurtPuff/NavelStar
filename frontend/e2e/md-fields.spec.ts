import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { openFloatList } from "./lib/floatList";
import { railItem } from "./lib/nav";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * MDFIELDS（作者 11-22）：参考资料正文、笔记正文、设定卡描述认出是 Markdown 就按 Markdown 画；点「编辑」是原文；提议卡的对比两边都是
 * Markdown 时按块比，表格改一格，那一行那一格标出来。
 *
 * 真浏览器、产品原样的后端（样例书）。资料是模型写的那一类：GFM 表格 + 标题 + 列表，格子里换行写字面的 `<br>`——照转述造的，不是作者书里
 * 那一条。截图放 `.tmp/md-fields/`（1440×900，e2e 起 vite 本来就带 `VITE_AGENTATION=off`）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/md-fields");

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
test.use({ viewport: { width: 1440, height: 900 } });
test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

const table = (cell: string) =>
  [
    "## 青绫纸的来历",
    "",
    "内库档册与密笺多用青绫纸，浆色偏青灰。",
    "",
    "| 时期 | 用途 | 备注 |",
    "|---|---|---|",
    "| 前朝 | 宫中誊录 | 浆色偏青<br>只供内府 |",
    `| 本朝 | ${cell} | 民间仿制增多 |`,
    "",
    "### 辨伪",
    "",
    "- 潮后更显青",
    "- 市面仿纸偏白",
  ].join("\n");
const MATERIAL = table("北衙档案");
const MATERIAL_AFTER = table("北衙文书");

async function send(page: Page, world: World, method: "PATCH" | "POST" | "PUT", path: string, data: unknown) {
  const response = await page.request.fetch(`${world.baseURL}/api${path}`, { method, data });
  expect(response.ok(), `${method} ${path} → ${response.status()}`).toBe(true);
}

const main = (page: Page) => page.locator("[data-world-main]");

async function openMaterial(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "参考资料", exact: true }).click();
  await page.locator('[data-material-row="m1"]').click();
}

test("参考资料正文：按 Markdown 画（标题、表格、格子里换行、列表）；点「编辑」是原文，离开再画回去", async ({ page, world }) => {
  await send(page, world, "PATCH", "/materials/m1", { body: MATERIAL });
  await openMaterial(page);
  const shown = main(page).getByRole("document", { name: "参考资料正文" });
  await expect(shown.locator("h4")).toHaveText("青绫纸的来历");
  await expect(shown.locator("table tbody tr")).toHaveCount(2);
  await expect(shown.locator("table tbody tr").first().locator("td br")).toHaveCount(1);
  await expect(shown.locator("li")).toHaveText(["潮后更显青", "市面仿纸偏白"]);
  await expect(shown).not.toContainText("|---|");
  await expect(main(page).getByRole("textbox", { name: "参考资料正文" })).toHaveCount(0);
  // 字体、行距同原来那个框（serif 19px、行距 36px）。
  const look = await shown.evaluate((node) => {
    const style = getComputedStyle(node.querySelector("p") ?? node);
    return { size: style.fontSize, line: style.lineHeight };
  });
  expect(look).toEqual({ size: "19px", line: "36px" });
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "1-material-markdown.png"), animations: "disabled" });

  await main(page).getByRole("button", { name: "编辑参考资料正文" }).click();
  const box = main(page).getByRole("textbox", { name: "参考资料正文" });
  await expect(box).toHaveValue(MATERIAL);
  await expect(box).toBeFocused();
  // 换回来时光标在开头（同点进一个输入框）：挪到最后再接一行（mac 上 ⌘End 不挪，直接设）。
  await box.evaluate((node) => {
    const area = node as HTMLTextAreaElement;
    area.setSelectionRange(area.value.length, area.value.length);
  });
  await page.keyboard.type("\n- 灯下看纸纹");
  await main(page).getByRole("textbox", { name: "参考资料标题" }).click();
  await expect(main(page).getByRole("textbox", { name: "参考资料正文" })).toHaveCount(0);
  await expect(shown.locator("li")).toHaveText(["潮后更显青", "市面仿纸偏白", "灯下看纸纹"]);
  // 存下的是原文：书里那一份一字不差是原文接一行。
  await expect
    .poll(async () => {
      const response = await page.request.get(`${world.baseURL}/api/work`);
      const work = (await response.json()) as { materials: { id: string; body: string }[] };
      return work.materials.find((one) => one.id === "m1")?.body;
    })
    .toBe(`${MATERIAL}\n- 灯下看纸纹`);
});

test("一条 material.edit 改了表格里一格：提议卡上那一行那一格标出来，原地正文框里也是", async ({ page, world }) => {
  await send(page, world, "PATCH", "/materials/m1", { body: MATERIAL });
  await proposeToolRounds(world, {
    threadId: "e2e-md-fields",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_material",
          args: { action: "edit", id: "m1", title: null, body: MATERIAL_AFTER, use_when: null, after_id: null, rationale: "本朝那一行的用途写准" },
        },
      ],
    ],
  });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(page.locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });

  // —— 协作栏卡上：摊开，那一行「改了」、那一格逐字标；别的行原样。——
  const card = sidebar.locator("[data-card]").filter({ hasText: "唐代巡夜职掌摘录" }).first();
  await card.getByRole("button", { name: "展开" }).click();
  await assertCellMarked(card.locator("[data-md-diff-root]"));
  // 正文那一格折在五行里（`FoldText`，同别的长字段）：再点里面那一颗「展开」看全，改了的那一格滚进视口再截。
  await card.locator("[data-step-preview]:has([data-md-diff-root]) > button").click();
  await card.locator('[data-md-cell="changed"]').scrollIntoViewIfNeeded();
  await expect(card.locator('[data-md-cell="changed"]')).toBeInViewport();
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "2-material-edit-card.png"), animations: "disabled" });

  // —— 原地：进审阅，资料正文那一框按块比。——
  await page.getByRole("button", { name: "进入审阅提议" }).click();
  const body = page.locator("[data-live-material-body]");
  await assertCellMarked(body.locator("[data-md-diff-root]"));
  await page.mouse.move(1430, 890);
  await body.screenshot({ path: resolve(SHOTS, "2b-material-edit-inplace.png"), animations: "disabled" });
});

async function assertCellMarked(diff: Locator) {
  const rows = diff.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute("data-md-row", "same");
  await expect(rows.nth(1)).toHaveAttribute("data-md-row", "changed");
  const cell = rows.nth(1).locator("td").nth(1);
  await expect(cell).toHaveAttribute("data-md-cell", "changed");
  await expect(cell.locator('[data-diff="removed"]')).toHaveText("档案");
  await expect(cell.locator('[data-diff="added"]')).toHaveText("文书");
  await expect(rows.nth(1).locator("td").nth(0)).not.toHaveAttribute("data-md-cell", /.*/);
  await expect(diff).not.toContainText("|");
  await expect(diff.locator("h4")).toHaveText("青绫纸的来历");
}

/** 笔记的 id 要是 ULID（后端照这个收）。 */
const NOTE_ID = "01HZRECD0RDN0TE00000000MD1";

test("笔记正文：浮窗里按 Markdown 画", async ({ page, world }) => {
  await send(page, world, "POST", "/notes", { id: NOTE_ID, body: "## 巡夜用鼓还是用铃\n\n- 《北衙志》：鼓\n- 《夜禁考》：鼓，三更换铃\n\n> 两本都没说铃从哪一年起。" });
  await page.goto("/");
  await railItem(page, "正文").click();
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  const win = page.locator("[data-float-window]").last();
  // 拉大一点，看得全（缺省 1/5 × 1/5 只够一个标题）。
  const corner = await win.locator('[data-float-resize="bottom-right"]').boundingBox();
  if (corner === null) throw new Error("量不到浮窗右下角");
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + 200, corner.y + 260, { steps: 10 });
  await page.mouse.up();
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  const row = win.locator(`[data-float-sidebar] button[data-row-id="note:${NOTE_ID}"]`);
  if ((await row.count()) === 0) await win.locator('[data-float-sidebar] [data-row-id="group:note"]').click();
  await row.click();
  const shown = win.getByRole("document", { name: "浮窗 · 笔记 · 正文" });
  await expect(shown.locator("h4")).toHaveText("巡夜用鼓还是用铃");
  await expect(shown.locator("li")).toHaveText(["《北衙志》：鼓", "《夜禁考》：鼓，三更换铃"]);
  await expect(shown.locator("blockquote")).toHaveText("两本都没说铃从哪一年起。");
  await expect(win.getByRole("textbox", { name: "浮窗 · 笔记 · 正文" })).toHaveCount(0);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "3-note-markdown.png"), animations: "disabled" });
  await win.getByRole("button", { name: "编辑浮窗 · 笔记 · 正文" }).click();
  await expect(win.getByRole("textbox", { name: "浮窗 · 笔记 · 正文" })).toHaveValue(/^## 巡夜用鼓还是用铃\n\n- 《北衙志》/);
});

test("设定卡描述：按 Markdown 画", async ({ page, world }) => {
  const text = "### 巡夜司\n\n南衙下属，掌夜巡与火盗。\n\n| 职 | 人 |\n|---|---|\n| 夜官 | 沈砚 |\n| 录事 | 程录事<br>三年前调来 |\n\n- 明文不查文官私信\n- 鼓声绝后才出巡";
  await send(page, world, "PUT", "/cards/concept/k2/text", { timePointId: null, text });
  await page.goto("/");
  await railItem(page, "设定卡").click();
  await page.locator('[data-world-list] [data-setting-row="k2"]').click();
  const shown = main(page).getByRole("document", { name: "描述" });
  await expect(shown.locator("h5")).toHaveText("巡夜司");
  await expect(shown.locator("table tbody tr")).toHaveCount(2);
  await expect(shown.locator("table tbody tr").nth(1).locator("td br")).toHaveCount(1);
  await expect(shown.locator("li")).toHaveCount(2);
  // 「此刻」那一刻这张卡没有自己的版本，沿用初始那一版：改不动、没有「编辑」，框左上角那颗「跳转到当前版本起始位置」照旧看得见、点得到（没被画出来的那一块盖住）。
  await expect(main(page).getByRole("button", { name: "编辑描述" })).toHaveCount(0);
  const marker = main(page).getByRole("button", { name: /跳转到当前版本起始位置/ });
  await expect(marker).toBeVisible();
  const markerBox = await marker.boundingBox();
  if (markerBox === null) throw new Error("量不到那颗钮");
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.textContent ?? null, {
    x: markerBox.x + markerBox.width / 2,
    y: markerBox.y + markerBox.height / 2,
  });
  expect(hit).toContain("跳转到当前版本起始位置");
  // 看初始那一版：这张卡自己的那一份，能改。
  await page.getByRole("group", { name: "版本轴" }).getByRole("button", { name: /^查看 初始/ }).click();
  await expect(main(page).getByRole("button", { name: "编辑描述" })).toBeVisible();
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "4-card-description-markdown.png"), animations: "disabled" });
  await main(page).getByRole("button", { name: "编辑描述" }).click();
  await expect(main(page).getByRole("textbox", { name: "描述" })).toHaveValue(text);
});
