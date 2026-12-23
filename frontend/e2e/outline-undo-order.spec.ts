import { expect, test as base, type Page } from "@playwright/test";
import { goTo } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 大纲页 ⌘Z 一次只撤最近的那一步（单子 UIPOLISH 返修 1）：节点标题记在大纲自己那一叠、线名记在底下那一行，两边领同一个号，谁近撤谁。
 * ~~两边各撤一下~~：线名回来了，前面改的一个节点也悄悄没了。真浏览器里两种先后各走一遍，书里那一份问后端。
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

type Book = { lines: { id: string; title: string }[]; nodes: { id: string; lineId: string; parentId: string | null; position: number; title: string }[] };
const book = async (world: World) => (await (await fetch(`${world.backendBase}/work`)).json()) as Book;
const UNDO = "ControlOrMeta+z";

async function setup(page: Page, world: World) {
  const start = await book(world);
  const line = start.lines[0];
  const node = start.nodes.find((one) => one.lineId === line.id && one.parentId === null && one.position === 0)!;
  await page.goto("/");
  await goTo(page, "故事线");
  await expect(page.locator(`[data-line-name="${line.id}"]`)).toBeVisible();
  const titleBox = page.locator(`[data-outline-row="${node.id}"] textarea`).first();
  const editNode = async (next: string) => {
    await titleBox.click();
    await titleBox.fill(next);
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await book(world)).nodes.find((one) => one.id === node.id)?.title).toBe(next);
  };
  const renameLine = async (next: string) => {
    await page.locator(`[data-line-name="${line.id}"]`).dblclick();
    const field = page.getByRole("textbox", { name: "故事线名" });
    await field.fill(next);
    await field.press("Enter");
    await expect.poll(async () => (await book(world)).lines.find((one) => one.id === line.id)?.title).toBe(next);
  };
  const now = async () => {
    const at = await book(world);
    return { line: at.lines.find((one) => one.id === line.id)?.title, node: at.nodes.find((one) => one.id === node.id)?.title };
  };
  return { line, node, titleBox, editNode, renameLine, now };
}

test("改节点标题 → 改线名 → ⌘Z：只有线名回来；再 ⌘Z：节点标题回来", async ({ page, world }) => {
  const { line, node, editNode, renameLine, now } = await setup(page, world);
  await editNode(`${node.title}（新）`);
  await renameLine(`${line.title}（新）`);
  await page.mouse.click(1000, 880);
  await page.keyboard.press(UNDO);
  await expect.poll(now).toEqual({ line: line.title, node: `${node.title}（新）` });
  await page.keyboard.press(UNDO);
  await expect.poll(now).toEqual({ line: line.title, node: node.title });
});

test("改线名 → 改节点标题 → 在标题框里 ⌘Z：只有节点标题回来；再 ⌘Z：线名回来", async ({ page, world }) => {
  const { line, node, titleBox, editNode, renameLine, now } = await setup(page, world);
  await renameLine(`${line.title}（新）`);
  await editNode(`${node.title}（新）`);
  await titleBox.click();
  await page.keyboard.press(UNDO);
  await expect.poll(now).toEqual({ line: `${line.title}（新）`, node: node.title });
  await page.keyboard.press(UNDO);
  await expect.poll(now).toEqual({ line: line.title, node: node.title });
});
