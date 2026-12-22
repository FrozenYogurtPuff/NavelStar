import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * AI 给概念卡改名、改别名、删卡，给关系卡改两端、方向、别名（E 单，作者 10-15「建议做的全做」）：`propose_card` 的 rename / set_aliases /
 * remove，`propose_relation` 的 set_ends / set_directed / set_aliases。
 *
 * 真浏览器、真后端，不拦网络（README 第 1 条）。每一条：AI 提一条（`proposeToolRounds`，真跑 `/agent/chat`）→ 协作栏那张卡上「应用」→
 * 世界观里那张卡看得到变了（书里也核）→ 卡上「撤回」→ 回到采纳之前。删概念卡连带删掉它两端的关系卡，撤回整套放回（CONTROL 定）。另两条：
 * live mode 落到世界观那张卡上，名字那一格、关系一端那一格只画前后、原控件不挂。
 *
 * 截图在仓库根的 `.tmp/card-tool-gaps/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/card-tool-gaps");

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
test.describe.configure({ mode: "parallel" });

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

type Card = { id: string; title?: string; aId?: string; bId?: string; directed?: boolean; value?: string; aliases: string[] } & Record<string, unknown>;
type Book = { concepts: Card[]; relations: Card[] };

async function bookOf(page: Page, world: World): Promise<Book> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok(), `GET /work → ${response.status()}`).toBe(true);
  return (await response.json()) as Book;
}

const conceptOf = async (page: Page, world: World, id: string) => (await bookOf(page, world)).concepts.find((one) => one.id === id);
const relationOf = async (page: Page, world: World, id: string) => (await bookOf(page, world)).relations.find((one) => one.id === id);

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const main = (page: Page) => page.locator("[data-world-main]");
const cardRow = (page: Page, id: string) => page.locator(`[data-world-list] [data-setting-row="${id}"]`);

const CARD_ARGS = {
  id: null, at: null, description: null, exists_from: null, exists_until: null, title: null, card_type: null, fields: null, aliases: null,
  rationale: "e2e",
};
const RELATION_ARGS = {
  id: null, a_id: null, b_id: null, value: null, card_type: null, description: null, directed: null, fields: null, aliases: null,
  rationale: "e2e",
};

/** 弹出来的确认框（撤回前那一问）一律点「确定」，说了什么记下来。 */
function acceptDialogs(page: Page): string[] {
  const said: string[] = [];
  page.on("dialog", async (dialog) => {
    said.push(dialog.message());
    await dialog.accept();
  });
  return said;
}

/** AI 提一条（第 3 章那条对话，第 1 轮）。 */
async function propose(world: World, thread: string, tool: "propose_card" | "propose_relation", args: Record<string, unknown>) {
  await proposeToolRounds(world, {
    threadId: thread,
    chapterId: "c3",
    rounds: [[{ tool, args: { ...(tool === "propose_card" ? CARD_ARGS : RELATION_ARGS), ...args } }]],
  });
}

/** 进创作页第 3 章、从历史目录进这段对话，回那张提议卡。 */
async function openCard(page: Page, kind: string): Promise<Locator> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const card = sidebar(page).locator(`li[data-card-kind="${kind}"]`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  return card;
}

async function adopt(card: Locator) {
  await card.getByRole("button", { name: "应用", exact: true }).click();
  await expect(card.locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 30_000 });
}

async function undo(card: Locator) {
  await card.getByRole("button", { name: "撤回", exact: true }).click();
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeVisible({ timeout: 30_000 });
}

/** 去世界观（协作栏那条对话照旧开着），打开那一张卡。 */
async function openInWorld(page: Page, id: string) {
  await railItem(page, "设定卡").click();
  await expect(main(page)).toBeVisible();
  await cardRow(page, id).click();
}

async function backToWriting(page: Page) {
  await railItem(page, "正文").click();
}

/** 卡面上不印编号（作者 10-15「删除一切莫名其妙出现的编号」）：样书的 id 都是 k1 / rel1 这种。 */
async function noIds(card: Locator) {
  expect(await card.innerText()).not.toMatch(/\b(?:k\d|rel\d)\b|01M[0-9A-Z]{10,}/);
}

test("概念卡改名：卡上写旧名 → 新名 → 应用 → 世界观那一行、卡上名字都是新名 → 撤回 → 回到旧名", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  const titles = (await bookOf(page, world)).concepts.map((one) => [one.id, one.title]);
  await propose(world, "e2e-card-rename", "propose_card", { action: "rename", id: "k3", title: "青绫信" });
  const card = await openCard(page, "card.fields");
  await expect(card).toContainText("青绫纸");
  await expect(card).toContainText("青绫信");
  await noIds(card);
  await card.screenshot({ path: resolve(SHOTS, "1-rename-card.png"), animations: "disabled" });
  await adopt(card);
  await expect.poll(async () => (await conceptOf(page, world, "k3"))?.title).toBe("青绫信");
  // 只改了这一张：别的卡名字原样，旧名没有自动进别名。
  expect((await bookOf(page, world)).concepts.filter((one) => one.id !== "k3").map((one) => [one.id, one.title])).toEqual(
    titles.filter(([id]) => id !== "k3"),
  );
  expect((await conceptOf(page, world, "k3"))?.aliases).toEqual([]);

  await openInWorld(page, "k3");
  await expect(cardRow(page, "k3")).toContainText("青绫信");
  await expect(main(page).getByLabel("设定标题")).toHaveValue("青绫信");
  await backToWriting(page);

  await undo(card);
  await expect.poll(async () => (await conceptOf(page, world, "k3"))?.title).toBe("青绫纸");
});

test("概念卡改别名：应用 → 卡上别名那一段是新的几个 → 撤回 → 没有别名", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  await propose(world, "e2e-card-aliases", "propose_card", { action: "set_aliases", id: "k1", aliases: ["阿砚", "沈大人"] });
  const card = await openCard(page, "card.fields");
  await expect(card).toContainText("阿砚");
  await expect(card).toContainText("沈大人");
  await noIds(card);
  await adopt(card);
  await expect.poll(async () => (await conceptOf(page, world, "k1"))?.aliases).toEqual(["阿砚", "沈大人"]);

  await openInWorld(page, "k1");
  await expect(main(page).getByLabel("别名 1", { exact: true })).toHaveValue("阿砚");
  await expect(main(page).getByLabel("别名 2", { exact: true })).toHaveValue("沈大人");
  await backToWriting(page);

  await undo(card);
  await expect.poll(async () => (await conceptOf(page, world, "k1"))?.aliases).toEqual([]);
});

test("删概念卡：卡上写清连带删掉哪张关系卡 → 应用 → 卡和那张关系卡都没了 → 撤回 → 一样不少地回来", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  // 程录事（k5）挂着 rel1（沈砚 →怀疑→ 程录事）：删 k5 连带删 rel1。前提：k5 带一个别名，撤回要放回。
  expect((await page.request.patch(`${world.baseURL}/api/concepts/k5`, { data: { aliases: ["程某"] } })).ok()).toBe(true);
  const before = await bookOf(page, world);
  const k5 = before.concepts.find((one) => one.id === "k5")!;
  const rel1 = before.relations.find((one) => one.id === "rel1")!;

  await propose(world, "e2e-card-remove", "propose_card", { action: "remove", id: "k5" });
  // 采纳搬到后端第 1 批：删概念卡在名单里，应用、撤回都调后端那一份，页面一笔删除、记账、复原都不发。
  const requests: { method: string; path: string }[] = [];
  page.on("request", (request) => requests.push({ method: request.method(), path: new URL(request.url()).pathname.replace(/^\/api/, "") }));
  const card = await openCard(page, "card.remove");
  await expect(card).toContainText("程录事");
  await expect(card.locator("[data-cascade-relations]")).toContainText("沈砚");
  await expect(card.locator("[data-cascade-relations]")).toContainText("怀疑");
  await noIds(card);
  await card.screenshot({ path: resolve(SHOTS, "3-remove-card.png"), animations: "disabled" });
  await adopt(card);
  await expect.poll(async () => (await conceptOf(page, world, "k5")) === undefined).toBe(true);
  expect(await relationOf(page, world, "rel1")).toBeUndefined();

  await railItem(page, "设定卡").click();
  await expect(main(page)).toBeVisible();
  await expect(cardRow(page, "k5")).toHaveCount(0);
  await backToWriting(page);

  // 撤回：卡、别名、连带的关系卡一样不少（变异点：撤回不放回关系卡，rel1 回不来）。
  await undo(card);
  await expect.poll(() => conceptOf(page, world, "k5")).toEqual(k5);
  await expect.poll(() => relationOf(page, world, "rel1")).toEqual(rel1);
  // 前面那一道是测试进程自己问后端（page.request GET /work）：`page.on("request")` 的事件要从浏览器传回来，可能比它晚到，听到的那一份要 poll（r2 add-chapter-rename 那一类）。
  await expect.poll(() => requests.filter((one) => one.method === "POST" && one.path === "/change-items/adopt")).toHaveLength(1);
  await expect.poll(() => requests.filter((one) => one.method === "POST" && /^\/change-items\/[^/]+\/undo$/.test(one.path))).toHaveLength(1);
  expect(requests.filter((one) => one.method === "DELETE" || (one.method === "PATCH" && one.path.endsWith("/status")))).toEqual([]);
  expect(requests.filter((one) => one.path.endsWith("/restore-removed") || one.path.endsWith("/revert"))).toEqual([]);
});

test("改关系卡两端：应用 → 那一行 a 端换成新卡 → 撤回 → 回到原来那一端", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  // rel2：沈砚（k1）→ 巡夜司（k2），改成青绫纸（k3）→ 巡夜司。
  await propose(world, "e2e-relation-ends", "propose_relation", { action: "set_ends", id: "rel2", a_id: "k3", b_id: "k2" });
  const card = await openCard(page, "card.fields");
  await expect(card).toContainText("沈砚");
  await expect(card).toContainText("青绫纸");
  await noIds(card);
  await adopt(card);
  await expect.poll(async () => [(await relationOf(page, world, "rel2"))?.aId, (await relationOf(page, world, "rel2"))?.bId]).toEqual(["k3", "k2"]);

  await openInWorld(page, "rel2");
  await expect(cardRow(page, "rel2").locator('[data-relation-end="a"]')).toHaveText("青绫纸");
  await backToWriting(page);

  await undo(card);
  await expect.poll(async () => (await relationOf(page, world, "rel2"))?.aId).toBe("k1");
});

test("改关系卡方向：应用 → 那一行箭头没了方向 → 撤回 → 方向回来", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  expect((await relationOf(page, world, "rel2"))?.directed).toBe(true);
  await propose(world, "e2e-relation-directed", "propose_relation", { action: "set_directed", id: "rel2", directed: false });
  const card = await openCard(page, "card.fields");
  await noIds(card);
  await adopt(card);
  await expect.poll(async () => (await relationOf(page, world, "rel2"))?.directed).toBe(false);

  await openInWorld(page, "rel2");
  await expect(cardRow(page, "rel2").locator("[data-relation-arrow]")).toHaveAttribute("data-relation-arrow", "none");
  await backToWriting(page);

  await undo(card);
  await expect.poll(async () => (await relationOf(page, world, "rel2"))?.directed).toBe(true);
});

test("关系卡改别名：应用 → 书里别名是新的 → 撤回 → 没有别名", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  await propose(world, "e2e-relation-aliases", "propose_relation", { action: "set_aliases", id: "rel1", aliases: ["旧案牵连"] });
  const card = await openCard(page, "card.fields");
  await expect(card).toContainText("旧案牵连");
  await noIds(card);
  await adopt(card);
  await expect.poll(async () => (await relationOf(page, world, "rel1"))?.aliases).toEqual(["旧案牵连"]);

  await openInWorld(page, "rel1");
  await expect(main(page).getByLabel("别名 1", { exact: true })).toHaveValue("旧案牵连");
  await backToWriting(page);

  await undo(card);
  await expect.poll(async () => (await relationOf(page, world, "rel1"))?.aliases).toEqual([]);
});

test("live mode：改名落到世界观那张卡上，名字那一格画前后（输入框不挂）；书里还没改", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  await propose(world, "e2e-card-rename-live", "propose_card", { action: "rename", id: "k3", title: "青绫信" });
  await openCard(page, "card.fields");
  await page.getByRole("button", { name: "进入审阅提议" }).click();

  // 变异点：live 不画，这里找不到画着的名字那一格。
  const title = main(page).locator("[data-live-card-title]");
  await expect(title).toBeVisible({ timeout: 15_000 });
  await expect(title.locator('[data-diff="removed"]')).toHaveText("青绫纸");
  await expect(title.locator('[data-diff="added"]')).toHaveText("青绫信");
  await expect(main(page).getByLabel("设定标题")).toHaveCount(0);
  await page.screenshot({ path: resolve(SHOTS, "7-live-rename.png"), animations: "disabled" });
  expect((await conceptOf(page, world, "k3"))?.title).toBe("青绫纸");
});

test("live mode：改关系一端，a 端那一格画前后（按钮不挂）；书里还没改", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  await propose(world, "e2e-relation-ends-live", "propose_relation", { action: "set_ends", id: "rel2", a_id: "k3", b_id: "k2" });
  await openCard(page, "card.fields");
  await page.getByRole("button", { name: "进入审阅提议" }).click();

  const end = main(page).locator('[data-live-relation-end="a"]');
  await expect(end).toBeVisible({ timeout: 15_000 });
  await expect(end.locator('[data-diff="removed"]')).toHaveText("沈砚");
  await expect(end.locator('[data-diff="added"]')).toHaveText("青绫纸");
  await page.screenshot({ path: resolve(SHOTS, "8-live-ends.png"), animations: "disabled" });
  expect((await relationOf(page, world, "rel2"))?.aId).toBe("k1");
});
