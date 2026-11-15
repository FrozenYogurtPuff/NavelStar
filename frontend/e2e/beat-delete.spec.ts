import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { openChapterInTree, railItem } from "./lib/nav";

/**
 * 章树里节拍那一行的删除按钮（作者 10-25：「侧边栏节拍hover上去显示删除按钮」，单子 order-fe-beat-delete-button）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README 第 1 条）。真鼠标指到节拍那一行、× 才显出来（量算出来的透明度）；量 ×、字数、锁
 * 三样两两不相交；真的原生确认框（`page.on("dialog")` 读原文：取消一次一笔不写，点头之后才删）；收尾问后端那一章的节拍、正文逐字不变、刷新之后。
 * 样例书第 3 章「青绫纸」三拍：b4 雨停、b5 未拆的信、b6 南市火光。
 */

const CHARACTER_COUNT_RULE = "按字符数：去掉空格和换行，标点也算。";
const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/beat-delete");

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

type WorkRow = {
  locks: { kind: string; id: string }[];
  chapters: { id: string; text: string; beats: { id: string; title: string }[] }[];
  nodes: { id: string; textRefs: { from: { beatId: string | null }; to: { beatId: string | null } }[] }[];
};

async function work(world: World): Promise<WorkRow> {
  const response = await fetch(`${world.backendBase}/work`);
  expect(response.ok).toBe(true);
  return (await response.json()) as WorkRow;
}
const chapter3 = async (world: World) => {
  const found = (await work(world)).chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("样例书没有第 3 章");
  return found;
};
/** 有一处对应正文起点或终点落在这一拍上的计划节点（照后端那一份现数，同界面那一句的口径）。 */
const anchoredAt = async (world: World, beatId: string) =>
  (await work(world)).nodes.filter((node) => node.textRefs.some((ref) => ref.from.beatId === beatId || ref.to.beatId === beatId)).length;

const beatRow = (page: Page, id: string): Locator => page.locator(`[data-beat-row="${id}"]`);
const cross = (page: Page, title: string): Locator => page.getByRole("button", { name: `删除节拍「${title}」`, exact: true });
const beatCount = (page: Page, id: string): Locator => beatRow(page, id).locator(`button[title="${CHARACTER_COUNT_RULE}"]`);
const beatLock = (page: Page, id: string): Locator => page.locator(`[data-lock-target="beat:${id}"]`);

async function openChapter3(page: Page) {
  await railItem(page, "正文").click();
  // 刷新以后标签页摆回的就是第 3 章：已经在这一章就不点（点当前章那一行是收起节拍，`openChapterInTree`）。
  await openChapterInTree(page, "青绫纸");
  await expect(beatRow(page, "b4")).toBeVisible();
}

/** 鼠标挪到正文那一列中间：不指着章树上任何一行。 */
async function away(page: Page) {
  await page.mouse.move(900, 500);
}

type Box = { x: number; y: number; width: number; height: number };
async function boxOf(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到");
  return found;
}
/** 两个框叠住的面积（相邻贴着算 0）。 */
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/** 点 ×，照 `answer` 答那个原生确认框，交回框上的原文。 */
async function clickAndAnswer(page: Page, button: Locator, answer: "accept" | "dismiss"): Promise<string> {
  let said = "";
  page.once("dialog", (dialog) => {
    said = dialog.message();
    void (answer === "accept" ? dialog.accept() : dialog.dismiss());
  });
  await button.click();
  await expect.poll(() => said).not.toBe("");
  return said;
}

test("指到节拍那一行 × 才显；× 和字数、锁两两不相交；问过点头就删——章树和后端都没有它，正文逐字不变，刷新还是没有", async ({ page, world }) => {
  test.setTimeout(90_000);
  const before = await chapter3(world);
  const pointing = await anchoredAt(world, "b5");
  await page.goto("/");
  await openChapter3(page);

  // 平时看不见；指到这一行才显（量算出来的透明度）。
  await away(page);
  await expect(cross(page, "未拆的信")).toHaveCSS("opacity", "0");
  await beatRow(page, "b5").hover({ position: { x: 40, y: 10 } });
  await expect(cross(page, "未拆的信")).toHaveCSS("opacity", "1");
  // 字数往左让开那一下有个过渡：等它让到 × 左边、停住再量（不写死让多少）。
  await expect
    .poll(async () => (await boxOf(beatCount(page, "b5"))).x + (await boxOf(beatCount(page, "b5"))).width <= (await boxOf(cross(page, "未拆的信"))).x)
    .toBe(true);
  await page.waitForTimeout(300);
  const boxes = { cross: await boxOf(cross(page, "未拆的信")), count: await boxOf(beatCount(page, "b5")), lock: await boxOf(beatLock(page, "b5")) };
  expect(overlap(boxes.cross, boxes.count), "× 压着字数").toBe(0);
  expect(overlap(boxes.cross, boxes.lock), "× 压着锁").toBe(0);
  expect(overlap(boxes.count, boxes.lock), "字数压着锁").toBe(0);
  // 三样都在这一行里，× 在锁左边、字数在 × 左边。
  expect(boxes.count.x + boxes.count.width).toBeLessThanOrEqual(boxes.cross.x);
  expect(boxes.cross.x + boxes.cross.width).toBeLessThanOrEqual(boxes.lock.x);
  await mkdir(SHOTS, { recursive: true });
  await page.getByRole("complementary").first().screenshot({ path: resolve(SHOTS, "1-hover-beat.png"), animations: "disabled" });

  const said = await clickAndAnswer(page, cross(page, "未拆的信"), "accept");
  expect(said).toBe(
    [
      "删除节拍「未拆的信」？",
      "",
      "这一段正文不会删，只是不再分成这一拍。",
      ...(pointing > 0 ? [`${pointing} 条计划安排的对应正文指着它，删掉以后会找不到这一拍。`] : []),
    ].join("\n"),
  );
  await expect(beatRow(page, "b5")).toHaveCount(0);
  await expect.poll(async () => (await chapter3(world)).beats.map((one) => one.id)).toEqual(
    before.beats.map((one) => one.id).filter((id) => id !== "b5"),
  );
  expect((await chapter3(world)).text).toBe(before.text);

  await page.reload();
  await openChapter3(page);
  await expect(beatRow(page, "b5")).toHaveCount(0);
  await expect(beatRow(page, "b6")).toBeVisible();
});

test("取消那一次：一笔不写，节拍还在（章树、后端）", async ({ page, world }) => {
  test.setTimeout(60_000);
  const before = await chapter3(world);
  await page.goto("/");
  await openChapter3(page);
  await beatRow(page, "b4").hover({ position: { x: 40, y: 10 } });
  const said = await clickAndAnswer(page, cross(page, "雨停"), "dismiss");
  expect(said.split("\n")[0]).toBe("删除节拍「雨停」？");
  // 放空一拍再数：写入是异步出门的。
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(500);
  await expect(beatRow(page, "b4")).toBeVisible();
  expect((await chapter3(world)).beats.map((one) => one.id)).toEqual(before.beats.map((one) => one.id));
});

test("锁着的那一拍也删得掉（锁只管 AI）", async ({ page, world }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await openChapter3(page);
  await beatLock(page, "b6").click();
  await expect(beatLock(page, "b6")).toHaveAttribute("data-lock", "own", { timeout: 10_000 });
  await expect.poll(async () => (await work(world)).locks.map((one) => `${one.kind}:${one.id}`)).toContain("beat:b6");

  await beatRow(page, "b6").hover({ position: { x: 40, y: 10 } });
  await expect(cross(page, "南市火光")).toHaveCSS("opacity", "1");
  await expect(cross(page, "南市火光")).toBeEnabled();
  await clickAndAnswer(page, cross(page, "南市火光"), "accept");
  await expect(beatRow(page, "b6")).toHaveCount(0);
  await expect.poll(async () => (await chapter3(world)).beats.map((one) => one.id)).not.toContain("b6");
});

test("没指着的时候，节拍的字数右缘照旧和章那一行的字数对齐", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await openChapter3(page);
  await away(page);
  const chapterCount = page.locator(`[data-tree-row="c3"] span[title="${CHARACTER_COUNT_RULE}"]`).first();
  await expect(chapterCount).toBeVisible();
  const chapterRight = (await boxOf(chapterCount)).x + (await boxOf(chapterCount)).width;
  for (const id of ["b4", "b5", "b6"]) {
    await expect(beatCount(page, id)).toHaveCSS("margin-right", "0px");
    const box = await boxOf(beatCount(page, id));
    expect(Math.abs(box.x + box.width - chapterRight), `${id} 的字数右缘和章那一行差了`).toBeLessThanOrEqual(1);
  }
});
