import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { enterFromDirectory } from "./lib/openThread";
import { openProposalPopup, proposalBar, proposalPopup } from "./lib/proposalBar";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/*
  输入框上面那张提议列表按状态分段、能折叠（作者 11-21：「待处理、已采纳的那个列表，可以在内部进行聚类section显示：> 已采纳 (xx 条) v 待处理 (xx 条) 这样显示更直观」，
  单子 order-proposal-sections）。真浏览器、真后端、样书，不拦网络。

  - 不在预览：待处理 + 已采纳 + 已拒绝都有 → 三段、已采纳在上待处理在下、缺省只开待处理；点「已采纳」打开；应用一条 → 它挪到已采纳、两段的数当场变。
  - 进预览：胶囊 ‹ 跳到已采纳里那一条（那一段收着、列表滚在最底下）→ 那一段自己打开、那一行是光标那一行、在弹出栏眼前。
  先后、记住开收、多选跨段、失败算进待处理在 vitest `variants/proposalSections.test.tsx`。

  夹具：同一轮十二条正文改动（第 3 章各一处，互不重叠）：同一轮同类的在对话里合成一行，弹出栏里一条一行；十二行比弹出栏（协作那一格一半高）高，列表要在自己里面滚。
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

const EDITS = [
  { exact: "被潮气浸透一角", text: "被雨气浸透了半边" },
  { exact: "浆色也对不上", text: "浆色怎么也仿不出来" },
  { exact: "南市方向有火光", text: "南边坊里有火光" },
  { exact: "伍长应声下去", text: "伍长应了一声退下" },
  { exact: "隐约的铜铃声", text: "隐隐的铃声" },
  { exact: "雨落到第三更才停", text: "雨到三更才停" },
  { exact: "信是用旧年的青绫纸封的", text: "信用的是旧年的青绫纸" },
  { exact: "他本不该认得", text: "他原本不该认得" },
  { exact: "沈砚把信收进袖里", text: "沈砚把信揣进袖中" },
  { exact: "沈砚没有立刻回值房", text: "沈砚没急着回值房" },
  { exact: "巡夜司不查文官私信", text: "巡夜司向来不查文官私信" },
  { exact: "可火光已经亮了", text: "可火已经烧起来了" },
] as const;

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
/** 弹出栏里各段的抬头（从上到下）写的那一句。 */
const heads = (page: Page) => proposalPopup(page).locator("[data-proposal-section-head]").allTextContents();
const head = (page: Page, section: string): Locator => proposalPopup(page).locator(`[data-proposal-section-head="${section}"]`);
/** 那一段里画着的行（收着的段一行都不画），按先后写 id。 */
const rowsIn = (page: Page, section: string) =>
  proposalPopup(page)
    .locator(`[data-proposal-section="${section}"] [data-section-row]`)
    .evaluateAll((all) => all.map((one) => one.getAttribute("data-section-row") ?? ""));
const rowOf = (page: Page, itemId: string): Locator => proposalPopup(page).locator(`[data-proposal-row="${itemId}"]`);

async function chapter3(page: Page, world: World): Promise<string> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  const book = (await response.json()) as { chapters: { id: string; text: string }[] };
  return book.chapters.find((one) => one.id === "c3")?.text ?? "";
}

/** 提十二条、进第 3 章那一条对话（从目录点进去），等「12 条待处理」。 */
async function setUp(page: Page, world: World, threadId: string): Promise<string[]> {
  const [ids] = await proposeTextRounds(world, { threadId, chapterId: "c3", rounds: [EDITS] });
  expect(ids).toHaveLength(EDITS.length);
  const before = await chapter3(page, world);
  for (const edit of EDITS) expect(before, `样书第 3 章里没有「${edit.exact}」`).toContain(edit.exact);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveText(`${EDITS.length} 条待处理`, { timeout: 30_000 });
  return ids;
}

test("不在预览：待处理 + 已采纳 + 已拒绝 → 三段、已采纳在上待处理在下、缺省只开待处理；点「已采纳」打开；应用一条 → 它挪到已采纳、两段的数当场变", async ({ page, world }) => {
  test.setTimeout(150_000);
  const ids = await setUp(page, world, "e2e-proposal-sections");
  await openProposalPopup(page);
  // 一开始只有待处理一段（开着），十二行都在。
  await expect.poll(() => heads(page)).toEqual(["待处理 (12 条)"]);
  await expect(head(page, "pending")).toHaveAttribute("aria-expanded", "true");

  // 第一条应用、第二条拒绝（行上那几颗）：各自挪进已采纳、已拒绝那一段（缺省收着，行不画）。
  const apply = rowOf(page, ids[0]).getByRole("button", { name: /^应用「/ });
  await expect(apply).toBeEnabled({ timeout: 5_000 });
  await apply.click();
  await expect.poll(() => heads(page), { timeout: 15_000 }).toEqual(["已采纳 (1 条)", "待处理 (11 条)"]);
  const reject = rowOf(page, ids[1]).getByRole("button", { name: /^拒绝「/ });
  await expect(reject).toBeEnabled();
  await reject.click();
  await expect.poll(() => heads(page), { timeout: 15_000 }).toEqual(["已采纳 (1 条)", "已拒绝 (1 条)", "待处理 (10 条)"]);
  await expect(head(page, "adopted")).toHaveAttribute("aria-expanded", "false");
  await expect(head(page, "rejected")).toHaveAttribute("aria-expanded", "false");
  await expect(head(page, "pending")).toHaveAttribute("aria-expanded", "true");
  expect(await rowsIn(page, "adopted")).toEqual([]);
  expect(await rowsIn(page, "rejected")).toEqual([]);
  expect(await rowsIn(page, "pending")).toEqual(ids.slice(2));
  // 三段从上到下：已采纳、已拒绝、待处理（待处理贴着输入框）。
  const tops = await proposalPopup(page)
    .locator("[data-proposal-section-head]")
    .evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().top)));
  expect(tops).toEqual([...tops].sort((a, b) => a - b));

  // 点「已采纳」打开：那一行在、写着「已采纳 · 撤回」。键盘也行：Tab 到「已拒绝」抬头、回车打开。
  await head(page, "adopted").click();
  await expect(head(page, "adopted")).toHaveAttribute("aria-expanded", "true");
  expect(await rowsIn(page, "adopted")).toEqual([ids[0]]);
  await expect(rowOf(page, ids[0]).locator("[data-proposal-done]")).toHaveText("已采纳");
  await head(page, "rejected").focus();
  await page.keyboard.press("Enter");
  await expect(head(page, "rejected")).toHaveAttribute("aria-expanded", "true");
  expect(await rowsIn(page, "rejected")).toEqual([ids[1]]);

  // 再应用一条：它挪到已采纳那一段（开着，看得见）、两段的数当场变；正文真改了。
  await rowOf(page, ids[2]).getByRole("button", { name: /^应用「/ }).click();
  await expect.poll(() => heads(page), { timeout: 15_000 }).toEqual(["已采纳 (2 条)", "已拒绝 (1 条)", "待处理 (9 条)"]);
  expect(await rowsIn(page, "adopted")).toEqual([ids[0], ids[2]]);
  expect(await rowsIn(page, "pending")).toEqual(ids.slice(3));
  await expect.poll(() => chapter3(page, world), { timeout: 15_000 }).toContain(EDITS[2].text);
});

test("进预览：胶囊 ‹ 跳到已采纳里那一条（那一段收着、列表滚在最底下）→ 那一段自己打开、那一行是光标那一行、在弹出栏眼前", async ({ page, world }) => {
  test.setTimeout(150_000);
  const ids = await setUp(page, world, "e2e-proposal-sections-preview");
  await proposalBar(page).getByRole("button", { name: "进入审阅提议" }).click();
  const capsule = page.getByRole("group", { name: "审阅提议导航" });
  await expect(capsule).toBeVisible();
  await expect(capsule.locator("[data-live-count]")).toHaveText(`1/${EDITS.length}`);
  // 胶囊上应用第一处：它挪进已采纳那一段（缺省收着），光标到第二处。
  await capsule.getByRole("button", { name: "应用", exact: true }).click();
  await expect(capsule.locator("[data-live-count]")).toHaveText(`2/${EDITS.length}`, { timeout: 15_000 });
  await expect.poll(() => heads(page), { timeout: 15_000 }).toEqual([`已采纳 (1 条)`, `待处理 (${EDITS.length - 1} 条)`]);
  await expect(head(page, "adopted")).toHaveAttribute("aria-expanded", "false");
  // 列表在弹出栏里自己滚（十二行比它高）；滚到最底下，最上面的已采纳那一段在眼前之外。
  const scroller = proposalPopup(page).locator("[data-live-panel]").locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')][1]");
  const tall = await scroller.evaluate((element) => ({ scroll: element.scrollHeight, client: element.clientHeight }));
  expect(tall.scroll, "十二行没把弹出栏撑到要滚").toBeGreaterThan(tall.client);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });

  // 胶囊 ‹：回到已采纳的那一处 → 已采纳那一段自己打开，那一行是光标那一行，滚进弹出栏眼前。
  await capsule.getByRole("button", { name: "上一处" }).click();
  await expect(capsule.locator("[data-live-count]")).toHaveText(`1/${EDITS.length}`);
  await expect(head(page, "adopted")).toHaveAttribute("aria-expanded", "true");
  const current = proposalPopup(page).locator(`[data-live-queue-row="${ids[0]}"]`);
  await expect(current).toHaveAttribute("aria-current", "step");
  await expect
    .poll(async () => {
      const row = (await current.boundingBox())!;
      const frame = (await scroller.boundingBox())!;
      return row.y >= frame.y - 0.5 && row.y + row.height <= frame.y + frame.height + 0.5;
    }, { message: "光标那一行不在弹出栏眼前" })
    .toBe(true);
});
