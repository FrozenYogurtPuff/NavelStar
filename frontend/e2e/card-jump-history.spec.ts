import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page, type Request } from "@playwright/test";
// ~~`../src/api/writeQueue`~~：它往下连着 `client.ts` 的 `import.meta.env`，`tsc -p e2e/tsconfig.json` 不认（61683a9 门槛红在这一步）。
import { WRITE_DELAY } from "../src/api/writeDelay";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { pickOpenCopy, railItem, settingsCategory, settingsPage } from "./lib/nav";

/**
 * 已采纳的卡每一类都画 ↗、看历史修改（作者 10-29：「其它卡片同理」「所以点击↗ 的时候应该跳转到当时的diff」；单子 order-fe-card-jump-diff-fix1）：
 * 在内存里把这一条撤掉、照「它采纳之前」那一份当待处理画（`liveRevert.ts`）。下面每一条都要：进 live、主界面换到那一处、画出当时的改动、胶囊上没有
 * 「应用」「放弃」、退出回到原处；**看完退出，书一个字没变（`GET /work` 前后比），这一段时间没有写请求**。
 *
 * 作者书里已采纳最多的几类各一条：新增设定卡、新增节点、改参考资料、改写作守则，外加删设定卡（画回划掉的那一张）、一个改名（卷名）。真浏览器、
 * 产品原样的后端（`startSampleWorld`），提议是本机的假服务商给的、作者在卡上点「应用」采纳的（采纳记录是产品自己记下的那一份）。截图在仓库根的
 * `.tmp/card-jump-history/`。
 *
 * 看的时候主界面照内存里撤完那一份书画（会话的 `planWork`）：凡是能动的写入口，写回去的就是撤完那一份（CONTROL 10-29 22:1x）。所以「没写」要等够了再数：
 * 退出以后等满自动保存的防抖（`SETTLE_MS`）再摘监听、再比书；最后一条看的时候真去拖一章、在正文里打一个字。
 */

/**
 * 退出以后等多久再数写、再比书。书上的自动保存都过写入链：正文、章纲卷纲、设定卡、参考资料、写作守则共用一个防抖（`api/writeDelay.ts` 的
 * `WRITE_DELAY`，300 毫秒，写入链 `writeQueue.ts` 读它），停手这么久才发；再留一截给请求真的出门（写入链是异步发的，防抖一满同步数到的 0 只是还没来得及）。提议卡上改提议那一份
 * （`agent/proposalEdits.ts` 的 `EDIT_SAVE_DELAY_MS`，600 毫秒，不进书）只在待处理的卡上能改，看历史修改时改不了；等的这一截也盖得住它。
 */
const SETTLE_MS = WRITE_DELAY + 700;

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/card-jump-history");
const MODELS = ["model-a"];

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(MODELS);
    try {
      await use(provider);
    } finally {
      await provider.close();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
test.use({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page): Locator => sidebar(page).locator("[data-proposed-item-id] li[data-fold-block]").first();
const capsule = (page: Page): Locator => page.locator('[data-live-bar="live"]');
/** 主界面上画出来的改动（同 `landing.ts` 的 `LANDING_MARKS`），协作栏里那几张卡上的不算。 */
const MARKS = "[data-diff], [data-live-ghost], [data-live-mark], [data-proposed-card]";
const mainMarks = (page: Page): Locator => page.locator(MARKS).filter({ hasNot: page.locator("xpath=ancestor::*[@aria-label='统一侧边栏']") });

type Book = {
  concepts: { id: string; title: string }[];
  lines: { id: string }[];
  materials: { id: string; title: string }[];
  writingRules: { id: string; text: string }[];
  volumes: { id: string; title: string }[];
};

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}
const book = async (world: World): Promise<Book> => (await api(world, "GET", "/work")) as Book;
const bookText = async (world: World): Promise<string> => JSON.stringify(await api(world, "GET", "/work"));

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function leaveLive(page: Page): Promise<void> {
  const exit = page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" });
  if (await exit.isVisible()) await exit.click();
  await expect(capsule(page)).toHaveCount(0);
}

/** 接上假服务商，开书、站到第 3 章、说一句，AI 交出那一张卡（`tool`）；作者在卡上点「应用」采纳它。停在第 3 章、live 退出。 */
async function adopt(page: Page, world: World, provider: FakeChatProvider, tool: { name: string; args: Record<string, unknown> }): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  provider.parallelTools([{ id: "call_history", ...tool }], 1);
  provider.say("提了一条。");
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("改一处");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(card(page)).toHaveAttribute("data-card-status", "pending", { timeout: 30_000 });
  await leaveLive(page);
  await card(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect(card(page)).toHaveAttribute("data-settled", "adopted", { timeout: 15_000 });
  await leaveLive(page);
  // 采纳完 live 会把主界面切到那一条的正式页面：回到第 3 章，从这里点 ↗。
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  // 第 3 章说话那会儿就开着一个标签（作者 11-19 多开，单子 order-1119-layout-text D 第 2 条：点到已经开着的弹小列表，点头一行切过去，`pickOpenCopy`）。
  await pickOpenCopy(page);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

/**
 * 点 ↗ 看历史修改、`check` 那一页上画的对不对、退出回到第 3 章；这一段时间里书一个字没变、没发一个写请求（`GET` 以外的都算写）。退出以后等满
 * `SETTLE_MS` 再摘监听、再比书：防抖里压着的那一笔晚一拍才出门，退出那一刻就摘，它出门的时候已经没人听了。
 *
 * `overlay`：落点是盖在原来那一页上的框（写作守则），正文不换走。`onWrite`：落点就在创作页这一章（拆章……），正文照旧在、画的是撤完那一份。
 */
async function lookBack(
  page: Page,
  world: World,
  shot: string | null,
  check: () => Promise<void>,
  options: { overlay?: boolean; onWrite?: boolean } = {},
): Promise<void> {
  const before = await bookText(world);
  const writes: string[] = [];
  const onRequest = (request: Request) => {
    if (request.method() !== "GET" && request.url().includes("/api/")) writes.push(`${request.method()} ${request.url()}`);
  };
  page.on("request", onRequest);
  try {
    const jump = card(page).getByRole("button", { name: "查看历史修改" });
    await expect(jump).toHaveAttribute("aria-pressed", "false");
    await jump.click();
    // ↗ 看历史修改不弹小列表（`recallChange` 不报「要开那一页」，同进预览）：那一页开着也照直切过去。~~这里点头一行~~：全量 e2e 头一遍这里弹了，是上一下点眼前那一章报的那一声没人认领、留给了这一下（`lastGesture.ts` 修了）。
    await expect(capsule(page)).toHaveAttribute("data-live-recalled", "adopted", { timeout: 15_000 });
    await expect(page.locator("[data-open-copies]")).toHaveCount(0);
    await expect(capsule(page)).toContainText("历史修改 · 已采纳");
    for (const name of ["应用", "放弃", "撤回", "上一处", "下一处"]) await expect(capsule(page).getByRole("button", { name, exact: true })).toHaveCount(0);
    // 主界面换到了那一处（不是只有侧栏滚了一下）。写作守则在「项目设置」框里，框盖在原来那一页上面（不换页）：那一条看框。
    if (options.overlay !== true && options.onWrite !== true) await expect(page.getByRole("textbox", { name: "章节正文" })).toHaveCount(0);
    await expect(mainMarks(page).first()).toBeVisible();
    await check();
    if (shot !== null) await shoot(page, shot);
    await capsule(page).getByRole("button", { name: "退出审阅" }).click();
    await expect(capsule(page)).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "青绫纸" })).toBeVisible();
    await page.waitForTimeout(SETTLE_MS);
  } finally {
    page.off("request", onRequest);
  }
  expect(writes).toEqual([]);
  expect(await bookText(world)).toBe(before);
}

test("已采纳的新增设定卡：↗ 到世界观那一页，列表里那张是绿的新一块（不是真那一行）；退出回到第 3 章，书没变、没写", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await adopt(page, world, provider, {
    name: "propose_card",
    args: { action: "add", title: "南市火班", card_type: "势力", description: "南市的火班，夜里巡街。", rationale: "正文里提到了" },
  });
  expect((await book(world)).concepts.some((one) => one.title === "南市火班")).toBe(true);
  await lookBack(page, world, "1-card-add.png", async () => {
    const list = page.locator("[data-world-list]");
    await expect(list.locator('[data-live-ghost="南市火班"]')).toBeVisible();
    // 看历史修改时小标签说「新增」，主区那一块说「已采纳，只能看。」（CONTROL 10-30：不用「提议」「当时」）。
    await expect(list.locator('[data-live-ghost="南市火班"]')).toContainText("新增");
    await expect(list.locator('[data-live-ghost="南市火班"]')).not.toContainText("提议新增");
    await expect(page.locator("[data-world-main]")).toContainText("已采纳，只能看。");
    await expect(page.locator("[data-world-main]")).not.toContainText("当时");
    // 撤掉之后那一份里没有它：列表上只有那一块绿的，没有真那一行。
    await expect(list.getByRole("button", { name: "南市火班", exact: true })).toHaveCount(0);
  });
});

test("已采纳的新增节点：↗ 到故事计划那一页，大纲里那个节点是绿的新一行；退出回到第 3 章，书没变、没写", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  const lineId = (await book(world)).lines[0].id;
  await adopt(page, world, provider, {
    name: "propose_plan_node",
    args: { action: "add", line_id: lineId, parent_id: null, after_id: null, title: "火班先到", body: "火起之前，火班已经候着。", rationale: "补一个节点" },
  });
  await lookBack(page, world, "2-node-add.png", async () => {
    await expect(page.locator('[data-live-ghost="火班先到"]').first()).toBeVisible();
    await expect(page.locator('[data-live-ghost="火班先到"]').first()).toContainText("新增");
    await expect(page.locator('[data-live-ghost="火班先到"]').first()).not.toContainText("提议新增");
    // 撤掉之后那一份里没有它：大纲里「火班先到」这几个字只有那一行绿的（2.1 的摘要里也有这四个字，按整段认）。
    await expect(page.locator('[role="tree"]').getByText("火班先到", { exact: true })).toHaveCount(1);
  });
});

test("已采纳的改参考资料：↗ 到参考资料那一页，画当时的前 → 后；退出回到第 3 章，书没变、没写", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  const material = (await book(world)).materials[0];
  await adopt(page, world, provider, {
    name: "propose_material",
    args: { action: "edit", id: material.id, use_when: "写值夜、报火的时候", rationale: "使用提示说清楚" },
  });
  await lookBack(page, world, null, async () => {
    // 「写值夜程序、报火旧例」→「写值夜、报火的时候」：逐字比，划掉的是「程序」「旧例」，绿的是「的时候」。
    await expect(page.locator('[data-world-main] [data-diff="added"]').first()).toBeVisible();
    expect((await page.locator('[data-world-main] [data-diff="removed"]').allTextContents()).join("")).toContain("旧例");
    expect((await page.locator('[data-world-main] [data-diff="added"]').allTextContents()).join("")).toContain("的时候");
  });
});

/*
  ~~↗ 开项目设置框的写作守则（盖在正文页上，`overlay`）~~——作者 11-15「设置也做成全局页面吧」：↗ 换到设置页、落在「写作守则」；退出回到第 3 章照旧。
*/
test("已采纳的改写作守则：↗ 换到设置页的写作守则，画当时的前 → 后；退出回到第 3 章，书没变、没写", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await api(world, "POST", "/writing-rules", { text: "别写回忆杀。" });
  const rule = (await book(world)).writingRules[0];
  await adopt(page, world, provider, {
    name: "propose_writing_rule",
    args: { action: "edit", id: rule.id, text: "别写回忆杀，倒叙也少用。", rationale: "说全一点" },
  });
  await lookBack(page, world, "3-rule-edit.png", async () => {
    const settings = settingsPage(page);
    await expect(settingsCategory(page, "rules")).toHaveAttribute("aria-current", "page");
    await expect(settings.locator('[data-diff="added"]').first()).toBeVisible();
    expect((await settings.locator('[data-diff="added"]').allTextContents()).join("")).toContain("倒叙");
  });
  await expect(settingsPage(page)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("已采纳的删设定卡：↗ 到世界观那一页，画回那一张、罩红「删掉」（~~「要删掉」~~，CONTROL 10-30）；退出回到第 3 章，书没变、没写", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  const gone = (await book(world)).concepts.find((one) => one.title === "程录事");
  if (gone === undefined) throw new Error("样例书里没有「程录事」");
  await adopt(page, world, provider, { name: "propose_card", args: { action: "remove", id: gone.id, rationale: "这个人用不上了" } });
  expect((await book(world)).concepts.some((one) => one.id === gone.id)).toBe(false);
  await lookBack(page, world, "4-card-remove.png", async () => {
    const row = page.locator("[data-world-list]").locator('[data-live-mark="removed"]').filter({ hasText: "程录事" });
    await expect(row.first()).toBeVisible();
    await expect(row.first()).toContainText("删掉");
    await expect(row.first()).not.toContainText("要删掉");
  });
});

test("已采纳的卷改名：↗ 到卷与章那一页，旧名划掉换新名；退出回到第 3 章，书没变、没写", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  const volume = (await book(world)).volumes[1];
  await adopt(page, world, provider, { name: "propose_volume", args: { action: "rename", id: volume.id, title: "卷二 · 旧档", rationale: "卷名定下来" } });
  await lookBack(page, world, null, async () => {
    const marks = page.locator(MARKS).filter({ hasText: /旧档|未名/ });
    await expect(marks.first()).toBeVisible();
  });
});

/** 拆章那一条：第 3 章从这一段起拆出去（同 `diff-landing-rails.spec.ts` 的 `CHAPTER_SPLIT`）。 */
const SPLIT_AT = "巡夜司不查文官私信。这是北衙与南衙心照不宣的界限。越过这条线，不是立功，是把脖子伸进别人的刀把里。";
/** 创作页左栏章树里那一章的主按钮、最左边那个「·」抓手（同 `chapter-drag.spec.ts`）。 */
const chapterButton = (page: Page, title: string): Locator =>
  page.locator("aside[data-float-rail]").getByRole("button", { name: new RegExp(`^[·▼►] \\d+ ${title}(?: |$)`) });
async function center(locator: Locator): Promise<{ x: number; y: number; box: { x: number; y: number; width: number; height: number } }> {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

/*
  CONTROL 10-29 22:1x：看历史修改时主界面照撤完那一份画，最可能漏锁的两处真去动一下。拆章那一条最能看出来：撤完那一份里第 3 章是拆之前那一整章——在上面打一个字，
  自动保存存回去的就是那一整章，拆出去的那一段在书里就有了两份。
*/
test("看历史修改（已采纳的拆章）时真去拖一章、在正文里打一个字：没发写请求、书没变；退出后第 3 章还是今天拆完的样子", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await adopt(page, world, provider, {
    name: "propose_chapter_structure",
    args: { action: "split", ids: ["c3"], split_at_text: SPLIT_AT, new_title: "拆出来的一章", keep_id: null, rationale: "拆章" },
  });
  const editor = page.getByRole("textbox", { name: "章节正文" });
  // 今天的第 3 章是拆完的样子：那一段已经去了新的一章。
  await expect(editor).not.toContainText(SPLIT_AT);
  await lookBack(
    page,
    world,
    null,
    async () => {
      // 撤完那一份：第 3 章是拆之前那一整章。
      await expect(editor).toContainText(SPLIT_AT);
      // ① 正文里打一个字（落在末尾）。
      await editor.click();
      await page.keyboard.press("End");
      await page.keyboard.type("字");
      // ② 章树里按住「名册」的抓手拖到「对质」上面、松手。
      const grip = chapterButton(page, "名册").getByText("·", { exact: true });
      const from = await center(grip);
      const target = await center(chapterButton(page, "对质"));
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(target.x, target.box.y + target.box.height * 0.25, { steps: 12 });
      await page.mouse.up();
      await expect(page.locator("[data-drag-ghost]")).toHaveCount(0);
    },
    { onWrite: true },
  );
  // 退出以后作者那一章还是今天的样子（拆完的那一份，没有多出那一段、也没有那个字）。
  await expect(editor).not.toContainText(SPLIT_AT);
  expect(await editor.innerText()).not.toMatch(/字\s*$/);
  const c3 = ((await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] }).chapters.find((one) => one.id === "c3");
  expect(c3?.text.includes(SPLIT_AT)).toBe(false);
});
