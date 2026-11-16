import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
// 同 `card-jump-history.spec.ts`：这一个叶子模块 e2e 的 tsconfig 认得。
import { WRITE_DELAY } from "../src/api/writeDelay";
import { readBeatsFromDisk, readChapterTextFromDisk } from "./lib/db";
import { card, openRound } from "./lib/landing";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 预览拆章 / 合章 / 节拍范围这几类提议时，正文先锁住（作者 11-01 三选一里的第 1 个：「只锁打字会让提议作废的那几类」；单子
 * order-fe-preview-lock）。真浏览器、样例书（`startSampleWorld`），一轮里 AI 提一条（`proposeToolRounds`），点卡头 ↗ 进预览：
 *
 * - 拆章 / 合章 / 改节拍范围：在第 3 章最前面点一下、打两个字——正文一个字没变、包里那一章没变、卡上「应用」还在（没锁的话拆章、合章
 *   那一条一颗采纳的钮都不剩，改范围只剩「覆盖应用」）、正文上方那一句在；点「退出审阅」，同一处再打就存进去了。
 * - 反面：改章名预览时同一处打字照样存进去，卡上「应用」也还在（作者同一句话：「改章名、挪章、删章预览时照样能写」）。
 *
 * 截图（拆章那一条锁着时整屏一张、状态行放大一张）在仓库根的 `.tmp/fe-preview-lock/`。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/fe-preview-lock");

/**
 * 打完字等多久再比书：正文的自动保存过写入链，停手 `WRITE_DELAY`（300 毫秒）才发，再留一截给请求真的出门（写入链是异步发的，防抖一满
 * 同步数到的「没变」只是还没来得及，同 `card-jump-history.spec.ts` 的 `SETTLE_MS`）。
 */
const SETTLE_MS = WRITE_DELAY + 700;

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
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

/** 样例书第 3 章「青绫纸」：雨停 b4 [0, 37)、未拆的信 b5 [39, 103)、南市火光 b6 [105, 242)，后面两段没有节拍。 */
const CHAPTER = "青绫纸";
const FREE_PARAGRAPH = "巡夜司不查文官私信。这是北衙与南衙心照不宣的界限。越过这条线，不是立功，是把脖子伸进别人的刀把里。";

/** 正文上方那一句（`VariantAWrite.tsx` 的 `typingLockNote`；e2e 不 import 产品代码，字抄在这里）。 */
const lockNote = (what: string) => `这一条${what}，打字会让它作废，预览时先不能打字。点「退出审阅」就能接着写。`;

const LOCKED = [
  {
    name: "拆章",
    kind: "chapter.split",
    what: "要拆这一章",
    call: {
      tool: "propose_chapter_structure",
      args: { action: "split", ids: ["c3"], split_at_text: FREE_PARAGRAPH, new_title: "拆出来的一章", keep_id: null, rationale: "拆章" },
    },
  },
  {
    name: "合章",
    kind: "chapter.merge",
    what: "要合并这几章",
    call: {
      tool: "propose_chapter_structure",
      args: { action: "merge", ids: ["c3", "c4"], split_at_text: null, new_title: null, keep_id: "c3", rationale: "合章" },
    },
  },
  {
    name: "改节拍范围",
    kind: "beat.range",
    what: "要改节拍的范围",
    // 未拆的信挪到后面那一段没有节拍的上去：在它前面打字，它自己的范围就跟着挪，提议里那两个数不挪。
    call: {
      tool: "propose_beat",
      args: { action: "set_range", id: "b5", chapter_id: null, after_id: null, title: null, range_text: FREE_PARAGRAPH, color: null, tail_following: null, rationale: "改范围" },
    },
  },
] as const;

const RENAME = {
  tool: "propose_chapter",
  args: { action: "rename", id: "c3", volume_id: null, after_id: null, title: "青绫", text: null, outline: null, rationale: "改章名" },
};

const editorOf = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const textOf = (editor: Locator) => editor.evaluate((node) => node.textContent ?? "");

/** 在正文最前面点一下、打两个字（第一行行首：正文那一格左上角往里一点）。 */
async function typeAtStart(page: Page, editor: Locator) {
  await editor.click({ position: { x: 4, y: 12 } });
  await page.keyboard.type("字字");
}

/** 那一轮里这一类的卡上那颗「应用」（只认这一个名字：「覆盖应用」不算）。 */
const adoptOn = (sidebar: Locator, kind: string): Locator =>
  sidebar.locator(`li[data-card-kind="${kind}"]`).first().getByRole("button", { name: "应用", exact: true });

/** 点卡头 ↗ 进预览，等 live 真亮了（胶囊条上那颗「退出审阅」出来）。 */
async function preview(page: Page, sidebar: Locator, kind: string) {
  await card(sidebar, kind).click();
  await expect(page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" })).toBeVisible();
}

for (const one of LOCKED) {
  test(`${one.name}预览亮着时在这一章正文里打字：一个字没进去、包里没变、卡上「应用」还在；退出审阅 后同一处打得进去`, async ({ page, world }) => {
    await proposeToolRounds(world, { threadId: `e2e-preview-lock-${one.kind}`, chapterId: "c3", rounds: [[one.call]] });
    const sidebar = await openRound(page);
    const editor = editorOf(page);
    await expect(editor).toBeVisible();
    const disk = readChapterTextFromDisk(world.packagePath, CHAPTER);
    const beats = readBeatsFromDisk(world.packagePath, CHAPTER);
    await expect(adoptOn(sidebar, one.kind)).toBeVisible();

    await preview(page, sidebar, one.kind);
    const note = page.getByText(lockNote(one.what), { exact: true });
    await expect(note).toBeVisible();
    /*
      合章（EXP-BATCH4 P3，单子 order-fe-structure-ops）预览时正文那一格整块换成合出来那一份（只读的「正文预览」，`changePreview`），~~锁着的编辑框~~：
      在它上面点、打字，同样一个字进不去；状态行照旧是这一句（不说「可以直接在上面改」）。别的两类照旧是锁着的编辑框。
    */
    const merging = one.kind === "chapter.merge";
    const body = merging ? page.getByLabel("正文预览") : editor;
    if (merging) await expect(editor).toHaveCount(0);
    const before = await textOf(body);

    if (one.kind === "chapter.split") {
      await page.mouse.move(700, 300);
      await page.screenshot({ path: resolve(SHOTS, "1-split-locked.png"), animations: "disabled" });
      await note.locator("..").screenshot({ path: resolve(SHOTS, "2-status-row.png"), animations: "disabled" });
    }

    await typeAtStart(page, body);
    await page.waitForTimeout(SETTLE_MS);

    expect(await textOf(body), "正文里打进了字").toBe(before);
    expect(readChapterTextFromDisk(world.packagePath, CHAPTER), "包里那一章变了").toBe(disk);
    expect(readBeatsFromDisk(world.packagePath, CHAPTER), "包里那一章的节拍挪了").toEqual(beats);
    await expect(adoptOn(sidebar, one.kind), "卡上「应用」没了").toBeVisible();
    await expect(note).toBeVisible();
    /*
      上面几道是行为（字进没进去、卡上还剩什么），下面几道是它靠什么成立——只读、按钮条（撤销 / 粘贴 / 查找……）同文字预览时一样不画、
      状态行粗字那一半。**放在后面**：放在打字之前，拿掉只读那一刀红在属性这一句上，看不出打字到底进没进去（一道闸挡在另一道前面）。
    */
    await expect(note.locator("..")).toContainText("预览提议");
    if (merging) await expect(body).not.toHaveAttribute("contenteditable", "true");
    else await expect(editor).toHaveAttribute("contenteditable", "false");
    await expect(page.getByRole("toolbar", { name: "正文编辑" })).toHaveCount(0);

    await page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" }).click();
    await expect(note).toHaveCount(0);
    await typeAtStart(page, editor);
    await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { message: "退出之后打的字没存进去" }).toBe(`字字${disk}`);
    await expect(editor).toHaveAttribute("contenteditable", "true");
  });
}

test("反面 · 改章名预览亮着时在这一章正文里打字：存进去了，卡上「应用」还在，没有那一句", async ({ page, world }) => {
  await proposeToolRounds(world, { threadId: "e2e-preview-lock-rename", chapterId: "c3", rounds: [[RENAME]] });
  const sidebar = await openRound(page);
  const editor = editorOf(page);
  await expect(editor).toBeVisible();
  const disk = readChapterTextFromDisk(world.packagePath, CHAPTER);

  await preview(page, sidebar, "chapter.rename");
  await typeAtStart(page, editor);
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { message: "改章名预览时打的字没存进去" }).toBe(`字字${disk}`);
  await expect(adoptOn(sidebar, "chapter.rename")).toBeVisible();
  // 同上：属性、那一句放在行为后面。
  await expect(page.getByText(/打字会让它作废/)).toHaveCount(0);
  await expect(editor).toHaveAttribute("contenteditable", "true");
});
