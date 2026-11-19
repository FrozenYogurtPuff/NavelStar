import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * AI 提议删段，段与段之间空一行的那一章删完还是原来的样子（DELBLANK，作者 11-19「看这一章原来的样子」；单子 order-1119-followups-be 第 ② 节）。
 *
 * 样书第 3 章「青绫纸」七段、段与段之间都正好空一行、头尾不空。真后端；提议走产品入口（`proposeToolRounds`：`/agent/chat`，模型照步读这一章、
 * 删第 N 段），浏览器里只点：卡上点「应用」，后端存着的整章**逐字**等于「删掉那一段、剩下的段与段之间各空一行」
 * （~~删中间一段留两个空行、删第一段章首留一个空行、删最后一段章尾留空行~~）；再点「撤回」，整章逐字回到原样。
 *
 * 截图 `.tmp/delete-paragraph-seams/`：应用之前的卡、应用之后的正文。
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
test.use({ viewport: { width: 1440, height: 1000 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/delete-paragraph-seams");
const CHAPTER = "青绫纸";

async function chapterText(world: World): Promise<string> {
  const response = await fetch(`${world.backendBase}/work`);
  const work = (await response.json()) as { chapters: { id: string; text: string }[] };
  return work.chapters.find((chapter) => chapter.id === "c3")?.text ?? "";
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const card = (page: Page, itemId: string): Locator =>
  sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();

async function shoot(target: Locator, page: Page, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 打开第 3 章、进这一条对话，等到卡上「应用」点得了。 */
async function openProposal(page: Page, itemId: string): Promise<void> {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(CHAPTER, { exact: true }).click();
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(card(page, itemId).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
}

for (const { name, at } of [
  { name: "删第一段", at: 1 },
  { name: "删中间一段", at: 4 },
  { name: "删最后一段", at: 7 },
]) {
  test(`段间空一行的章${name}：应用以后整章逐字只剩一种接缝（不多留空行、头尾不空）；撤回以后整章逐字回到原样`, async ({ page, world }) => {
    const before = await chapterText(world);
    const paragraphs = before.split("\n\n");
    // 前提：七段、段与段之间都正好一个空行（拿 "\n\n" 切开每一截都是一段、没有别的换行）。
    expect(paragraphs).toHaveLength(7);
    for (const one of paragraphs) expect(one.trim() !== "" && !one.includes("\n"), JSON.stringify(one)).toBe(true);
    const deleted = paragraphs[at - 1];

    const [[itemId]] = await proposeToolRounds(world, {
      threadId: `e2e-delete-seams-${at}`,
      chapterId: "c3",
      rounds: [
        [
          { tool: "read_chapter", args: { chapter_id: "c3" } },
          {
            tool: "propose_text_change",
            args: {
              chapter_id: "c3",
              action: "delete_range",
              from_paragraph: at,
              to_paragraph: at,
              head: [...deleted].slice(0, 12).join(""),
              new_text: "",
              rationale: "这一段多余",
            },
          },
        ],
      ],
    });
    await openProposal(page, itemId);
    await shoot(card(page, itemId), page, `${at}-1-card.png`);

    await card(page, itemId).getByRole("button", { name: "应用", exact: true }).click();
    const expected = paragraphs.filter((_, index) => index !== at - 1).join("\n\n");
    await expect.poll(() => chapterText(world), { timeout: 20_000 }).toBe(expected);
    await expect(editor(page)).not.toContainText(deleted);
    await shoot(editor(page), page, `${at}-2-adopted.png`);

    await card(page, itemId).getByRole("button", { name: "撤回", exact: true }).click();
    await expect.poll(() => chapterText(world), { timeout: 20_000 }).toBe(before);
    await expect(editor(page)).toContainText(deleted);
  });
}
