import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 在 diff 上直接改提议、逐处撤销（作者 10-15 第 4 条）：「diff 界面可以直接修改，当前提议卡片除了保留原本 ai 提议的原始内容备份外，用户可以直接在上面
 * 修改提议文本，这个会做持久化；用户点击采纳时会直接采纳用户改过的版本进行应用。对于红项、绿项以及红绿混项，移动到上方时还会显示弹窗 tooltip，有
 * 撤销按钮……」
 *
 * 真包、真后端、真浏览器，AI 真提（`proposeToolRounds` 走 `/agent/chat`），不拦网络（README 第 1 条）。每一步问两样：屏幕上（真浏览器排出来的字，
 * `innerText`）和后台记下的那一份（`GET /change-items`、`GET /work`）。
 *
 * 1. 正文那一条（第三章「手里那封未拆的信已经被潮气浸透一角」→ AI「手里那封撕开的信已经被潮气浸透半边」）：在 diff 上打字 → 存上 → 刷新还在、卡上
 *    「作者已改」→ 移到 AI 改的一处「撤销这一处」→ 那一处回到书里的字、别处不动 → 刷新还是这样 → 恢复 AI 原稿 → 回到 AI 那一份 → 再改一处 → 采纳 →
 *    书里是改过的那一份 → 撤回 → 回到原样。
 * 2. 设定卡「沈砚」的描述：改了、刷新还在、采纳是改过的。
 *
 * 截图 `.tmp/inline-edit-proposal/`。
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
const SHOTS = resolve(HERE, "../../.tmp/inline-edit-proposal");

const BOOK_SENTENCE = "手里那封未拆的信已经被潮气浸透一角";
const AI_SENTENCE = "手里那封撕开的信已经被潮气浸透半边";

type Item = { id: string; status: string; editedByAuthor: boolean; payload: Record<string, unknown>; originalPayload?: Record<string, unknown> | null };

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });
const manuscript = (page: Page) => page.getByRole("article", { name: "正文预览" });
const card = (page: Page, itemId: string) => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);

async function itemOf(page: Page, world: World, itemId: string): Promise<Item> {
  const response = await page.request.get(`${world.baseURL}/api/change-items`);
  expect(response.ok()).toBe(true);
  const found = ((await response.json()) as Item[]).find((one) => one.id === itemId);
  expect(found).toBeDefined();
  return found!;
}

async function bookOf(page: Page, world: World): Promise<{ chapters: { id: string; text: string }[]; concepts: { id: string; description: string }[] }> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as { chapters: { id: string; text: string }[]; concepts: { id: string; description: string }[] };
}

/** 浏览器真排出来的字（`innerText`：藏起来的、删掉的那几截照样在 DOM 里，不算）——只取「改后」那一侧：删掉的那几片（`data-edit-skip`）不读。 */
async function shownAfter(root: Locator): Promise<string> {
  return root.evaluate((element) => {
    const clone = element.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("[data-edit-skip]").forEach((one) => one.remove());
    document.body.appendChild(clone);
    const text = clone.innerText;
    clone.remove();
    return text.replaceAll(String.fromCharCode(0x200b), "");
  });
}

async function enterLive(page: Page, count: number) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().getByText(`待处理 ${count} 条`, { exact: true })).toBeVisible({ timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  await expect(capsule(page)).toBeVisible();
}

/** 在 `mark` 这一块的末尾落光标、打字（真键盘），等那一趟 PATCH（或恢复原稿那一趟）回来。 */
async function typeAtEnd(page: Page, mark: Locator, text: string, itemId: string) {
  const saved = page.waitForResponse(
    (response) => response.url().includes(`/change-items/${itemId}/payload`) && response.request().method() !== "GET",
    { timeout: 20_000 },
  );
  await mark.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    (element.closest("[data-diff-edit]") as HTMLElement).focus({ preventScroll: true });
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.type(text);
  expect((await saved).status()).toBe(200);
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("正文那一条：直接改、刷新还在 → 撤销 AI 的一处 → 恢复 AI 原稿 → 再改、采纳写的是改过的 → 撤回回到原样", async ({ page, world }) => {
  test.setTimeout(180_000);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-inline-edit-text",
    chapterId: "c3",
    rounds: [[{ tool: "propose_text_change", args: { chapter_id: "c3", action: "replace_exact", exact_text: BOOK_SENTENCE, new_text: AI_SENTENCE, rationale: "正文一处" } }]],
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await enterLive(page, 1);

  // —— 正文预览是能改的那一块；AI 的两处改动（「未拆」→「撕开」、「一角」→「半边」）各是一处 ——
  const article = manuscript(page);
  await expect(article).toHaveAttribute("contenteditable", "true");
  expect(await shownAfter(article)).toContain(AI_SENTENCE);
  const added = article.locator('[data-diff="added"]');
  await expect(added).toHaveText(["撕开", "半边"]);
  await shoot(page, "1-ai-proposal.png");

  // —— 在「半边」后面打字：存上（PATCH 200）、后台那一份是改过的、AI 原稿留着 ——
  await typeAtEnd(page, added.nth(1), "了", itemId);
  await expect.poll(async () => (await itemOf(page, world, itemId)).payload.text).toBe("手里那封撕开的信已经被潮气浸透半边了");
  const edited = await itemOf(page, world, itemId);
  expect(edited.editedByAuthor).toBe(true);
  expect(edited.originalPayload?.text).toBe(AI_SENTENCE);
  // 作者自己打的那个字原位标绿（不另起一块）：「半边了」一整块绿。
  await expect(article.locator('[data-diff="added"]')).toHaveText(["撕开", "半边了"]);
  await expect(card(page, itemId).locator("[data-author-edited]")).toBeVisible();
  await shoot(page, "2-author-typed.png");

  // —— 刷新：改的字还在 ——
  await page.reload();
  await enterLive(page, 1);
  expect(await shownAfter(manuscript(page))).toContain("手里那封撕开的信已经被潮气浸透半边了");
  await expect(card(page, itemId).locator("[data-author-edited]")).toBeVisible();

  // —— 移到 AI 改的那一处「撕开」：气泡「撤销这一处」→ 那一处回到书里的「未拆」，「半边了」不动 ——
  const first = manuscript(page).locator('[data-diff="added"]', { hasText: "撕开" });
  await first.hover();
  const bubble = page.getByRole("tooltip");
  await expect(bubble.getByRole("button", { name: "撤销这一处" })).toBeVisible();
  await shoot(page, "3-undo-bubble.png");
  const undone = page.waitForResponse((response) => response.url().includes(`/change-items/${itemId}/payload`) && response.request().method() === "PATCH");
  await bubble.getByRole("button", { name: "撤销这一处" }).click();
  expect((await undone).status()).toBe(200);
  await expect.poll(async () => (await itemOf(page, world, itemId)).payload.text).toBe("手里那封未拆的信已经被潮气浸透半边了");
  expect(await shownAfter(manuscript(page))).toContain("手里那封未拆的信已经被潮气浸透半边了");
  await expect(manuscript(page).locator('[data-diff="added"]')).toHaveText(["半边了"]);

  // 刷新还是这样。
  await page.reload();
  await enterLive(page, 1);
  expect(await shownAfter(manuscript(page))).toContain("手里那封未拆的信已经被潮气浸透半边了");

  // —— 卡上「看 AI 原稿」：对照的是 AI 那一份；「恢复 AI 原稿」→ 后台、屏幕都回到 AI 那一份，「作者已改」没了 ——
  const row = card(page, itemId).locator("[data-author-edit-row]");
  await row.getByRole("button", { name: "看 AI 原稿" }).click();
  await expect(card(page, itemId).locator("[data-ai-original]")).toContainText("撕开");
  const reset = page.waitForResponse((response) => response.url().includes(`/change-items/${itemId}/payload/reset`));
  await row.getByRole("button", { name: "恢复 AI 原稿" }).click();
  expect((await reset).status()).toBe(200);
  await expect.poll(async () => (await itemOf(page, world, itemId)).payload.text).toBe(AI_SENTENCE);
  expect((await itemOf(page, world, itemId)).editedByAuthor).toBe(false);
  await expect.poll(async () => shownAfter(manuscript(page))).toContain(AI_SENTENCE);
  await expect(card(page, itemId).locator("[data-author-edited]")).toHaveCount(0);

  // —— 再改一处（「半边」后面加「了」）→ 采纳：书里是改过的那一份 ——
  await typeAtEnd(page, manuscript(page).locator('[data-diff="added"]', { hasText: "半边" }), "了", itemId);
  await expect.poll(async () => (await itemOf(page, world, itemId)).payload.text).toBe("手里那封撕开的信已经被潮气浸透半边了");
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(async () => (await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "").toContain("手里那封撕开的信已经被潮气浸透半边了。");
  // 书先写进去，「已采纳」那一笔随后才记（采纳链：写书、等落定、记状态）。
  await expect.poll(async () => (await itemOf(page, world, itemId)).status, { timeout: 15_000 }).toBe("adopted");

  // —— 撤回：书里回到原样 ——
  await card(page, itemId).getByRole("button", { name: "撤回", exact: true }).click();
  await expect.poll(async () => (await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "").toContain(`${BOOK_SENTENCE}。`);
});

test("设定卡描述：直接改、刷新还在、采纳写的是改过的", async ({ page, world }) => {
  test.setTimeout(180_000);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-inline-edit-card",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_card",
          args: {
            action: "set_description",
            id: "k1",
            at: "origin",
            title: null,
            card_type: null,
            description: "巡夜司夜官。三年前曾在北衙抄档，肩上带伤。",
            exists_from: null,
            exists_until: null,
            rationale: "设定卡一格",
          },
        },
      ],
    ],
  });
  await enterLive(page, 1);
  const cell = page.locator("[data-live-card-text] [data-diff-edit]");
  await expect(cell).toHaveAttribute("contenteditable", "true");
  await typeAtEnd(page, cell.locator('[data-diff="added"]').last(), "从不提起", itemId);
  await expect.poll(async () => (await itemOf(page, world, itemId)).payload.description).toBe("巡夜司夜官。三年前曾在北衙抄档，肩上带伤。从不提起");
  await shoot(page, "4-card-typed.png");

  await page.reload();
  await enterLive(page, 1);
  expect(await shownAfter(page.locator("[data-live-card-text] [data-diff-edit]"))).toContain("肩上带伤。从不提起");
  await expect(card(page, itemId).locator("[data-author-edited]")).toBeVisible();

  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect
    .poll(async () => (await bookOf(page, world)).concepts.find((one) => one.id === "k1")?.description)
    .toBe("巡夜司夜官。三年前曾在北衙抄档，肩上带伤。从不提起");
});
