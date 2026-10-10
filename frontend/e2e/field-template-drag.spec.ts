import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 字段编辑器（`FieldTemplateEditor`，分类设置、故事线设置共用）的先后：六点手柄拖动（单子 fe-deferred-batch 第 5 条，照作者 10-07 对分类
 * 列表说的「上下按钮改为item左侧有六点拖拽手柄可挪动的」统一；~~↑ ↓ 两颗按钮~~）。真后端、真浏览器、真鼠标，不拦网络。
 *
 * 字段表先走真路由写进书里（`PATCH /card-categories/{id}`、`PATCH /story-lines/l1`），再在界面上按住手柄拖：拖着的时候那一块压淡、一条插入线；
 * 松手之后**书里的字段表**（`GET /api/...`）是新次序。截图在 `.tmp/fe-deferred-batch/`：拖动中一张、拖完一张，两处各一套。
 */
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-deferred-batch");

type FieldDef = { id: string; name: string; type: "text" | "single" | "multi"; options: { id: string; label: string }[] };
type Category = { id: string; kind: string; name: string; fields: FieldDef[] };

// 后端只认 ULID 的 id。
const SIDE: FieldDef = {
  id: "01JDRAG0000000000000000001",
  name: "阵营",
  type: "single",
  options: [
    { id: "01JDRAG0000000000000000011", label: "正派" },
    { id: "01JDRAG0000000000000000012", label: "反派" },
  ],
};
const REALM: FieldDef = { id: "01JDRAG0000000000000000002", name: "境界", type: "text", options: [] };
const TITLE: FieldDef = { id: "01JDRAG0000000000000000003", name: "称号", type: "text", options: [] };
const DIRECTION: FieldDef = {
  id: "01JDRAG0000000000000000004",
  name: "方向",
  type: "single",
  options: [
    { id: "01JDRAG0000000000000000041", label: "↗ 上行" },
    { id: "01JDRAG0000000000000000042", label: "↘ 下行" },
    { id: "01JDRAG0000000000000000043", label: "→ 平" },
  ],
};
const ROLE: FieldDef = { id: "01JDRAG0000000000000000005", name: "作用", type: "text", options: [] };

async function get<T>(page: Page, world: World, route: string): Promise<T> {
  const response = await page.request.get(`${world.baseURL}/api${route}`);
  expect(response.ok(), `GET ${route} → ${response.status()}`).toBe(true);
  return (await response.json()) as T;
}

const people = async (page: Page, world: World) =>
  (await get<{ cardCategories: Category[] }>(page, world, "/card-categories")).cardCategories.find(
    (one) => one.kind === "concept" && one.name === "人物",
  );
const mainLine = async (page: Page, world: World) =>
  (await get<{ lines: { id: string; fields: FieldDef[] }[] }>(page, world, "/work")).lines.find((one) => one.id === "l1");

/** 截图：把底下浮着的对话框收起来（它压在中间那一栏下半截上），截完放回来；**不动鼠标**（拖着的时候截）。 */
async function shoot(page: Page, target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  const hide = (hidden: boolean) =>
    page.evaluate((on) => {
      for (const dock of document.querySelectorAll<HTMLElement>("[data-collab-dock], [data-collab-fab]")) {
        dock.style.visibility = on ? "hidden" : "";
      }
    }, hidden);
  await hide(true);
  try {
    // 四周留一圈：插入线落在第一块上沿时，线头那个小圆圈在框外 4 像素。
    const box = await target.boundingBox();
    if (box === null) throw new Error(`量不到 ${name}`);
    const pad = 12;
    await page.screenshot({
      path: resolve(SHOTS, name),
      animations: "disabled",
      clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: box.height + pad * 2 },
    });
  } finally {
    await hide(false);
  }
}

/** 按住手柄、拖到 `to` 那一行上半截（插入线落在它上沿）；交回松手的那一下，拖着的时候先让调用方看一眼、截图。 */
async function hold(page: Page, handle: Locator, to: Locator): Promise<() => Promise<void>> {
  await handle.scrollIntoViewIfNeeded();
  const from = await handle.boundingBox();
  const onto = await to.boundingBox();
  if (from === null || onto === null) throw new Error("量不到手柄或目标那一行");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, onto.y + Math.min(6, onto.height / 4), { steps: 12 });
  return async () => {
    await page.mouse.up();
  };
}

test("分类设置：拖「称号」的六点手柄到最上面——拖着的时候那一块压淡、插入线落在第一块上沿；松手书里的字段表是新次序", async ({ page, world }) => {
  const category = await people(page, world);
  expect(category).toBeDefined();
  const written = await page.request.patch(`${world.baseURL}/api/card-categories/${category!.id}`, { data: { fields: [SIDE, REALM, TITLE] } });
  expect(written.ok(), await written.text()).toBe(true);

  await page.goto("/");
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await page.getByRole("tab", { name: "分类", exact: true }).click();
  await page.getByRole("button", { name: "概念分类 人物", exact: true }).click();
  const editor = page.locator("[data-world-main] [data-field-template-editor]");
  await expect(editor.locator("[data-field-row]")).toHaveCount(3);
  // 没有 ↑ ↓ 了。
  await expect(editor.getByRole("button", { name: /^(上移|下移)/ })).toHaveCount(0);

  const release = await hold(page, editor.getByRole("button", { name: "拖动调整字段「称号」的位置" }), editor.locator("[data-field-row]").first());
  await expect(editor.locator("[data-drop-line]")).toHaveCount(1);
  await expect(editor.locator("[data-dragging]")).toHaveAttribute("data-field-row", TITLE.id);
  await shoot(page, editor, "category-1-dragging.png");
  await release();

  await expect.poll(async () => (await people(page, world))?.fields.map((field) => field.name)).toEqual(["称号", "阵营", "境界"]);
  await expect(editor.locator("[data-drop-line]")).toHaveCount(0);
  // 名字在输入框里（不在字里）：按那一块的名字认。
  await expect
    .poll(() => editor.locator("[data-field-row]").evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label"))))
    .toEqual(["字段「称号」", "字段「阵营」", "字段「境界」"]);
  await page.mouse.move(2, 2);
  await shoot(page, editor, "category-2-after.png");
});

test("故事线设置：拖「方向」的「→ 平」到第一个、拖「作用」到最上面——书里的模板是新次序", async ({ page, world }) => {
  const written = await page.request.patch(`${world.baseURL}/api/story-lines/l1`, { data: { fields: [DIRECTION, ROLE] } });
  expect(written.ok(), await written.text()).toBe(true);

  await page.goto("/");
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await page.getByRole("button", { name: "设置故事线「主线」" }).click();
  const dialog = page.getByRole("dialog", { name: "故事线设置" });
  const editor = dialog.locator("[data-field-template-editor]");
  await expect(editor.locator("[data-field-row]")).toHaveCount(2);

  const options = editor.getByRole("list", { name: "字段「方向」的选项" });
  const release = await hold(page, options.getByRole("button", { name: "拖动调整选项「→ 平」的位置" }), options.locator("[data-option-row]").first());
  await expect(options.locator("[data-drop-line]")).toHaveCount(1);
  await shoot(page, dialog, "line-1-dragging-option.png");
  await release();
  await expect
    .poll(async () => (await mainLine(page, world))?.fields.find((field) => field.name === "方向")?.options.map((option) => option.label))
    .toEqual(["→ 平", "↗ 上行", "↘ 下行"]);

  const second = await hold(page, editor.getByRole("button", { name: "拖动调整字段「作用」的位置" }), editor.locator("[data-field-row]").first());
  await expect(editor.locator(":scope > ul > [data-drop-line]")).toHaveCount(1);
  await shoot(page, dialog, "line-2-dragging-field.png");
  await second();
  await expect.poll(async () => (await mainLine(page, world))?.fields.map((field) => field.name)).toEqual(["作用", "方向"]);
  await page.mouse.move(2, 2);
  await shoot(page, dialog, "line-3-after.png");
});
