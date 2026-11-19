import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";

/**
 * 正文模型写好了、加入提议列表失败时（~~记进清单失败时~~），正文留在交接单卡上（单子 order-be-keep-unrecorded-prose）：卡上标题「写好了，还没放进提议列表」、原因另起一行（~~「写好了，但没能加入提议列表：原因」~~，返修 fix2）、一格「写好的
 * 内容」（收起露两行、展开全文；对话框里全文在最前那一组）、「加入提议列表」「复制」（作者 10-28 改字：~~正文写好了，没记进清单 / 写好的正文 / 再记一次 /
 * 复制正文~~，「不是人话」）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络；服务商是本机的假服务商（`lib/fakeChatProvider.ts` 的 `handoff`）。「写的这一阵那一章锁上了」：
 * 正文模型吐完第一块停在闸上（`holdWriter`）时，经后端的 `POST /locks/toggle` 锁上第 3 章，再放闸——写回来加不进提议列表。~~经 `PUT /chapters/c3/text` 改掉
 * 第 2 段开头~~：书改了、位置对不上的，后端对着现在的书放、照样记成提议（单子 order-be-writer-auto-resolve），不再留在卡上。
 * 「写在哪」卡上不改（`HandoffCard` 抬头那一段：段号和章要换跟 AI 说）：作者解了锁，AI 用 `draft_handoff` 带 `handoff_id` 改一版，版本加一、正文照留，
 * 作者再点「加入提议列表」。舍弃了再撤回（单子 order-handoff-undo-discard B 段）：舍弃时后端照留写好的内容（be 702bc5d），已舍弃时卡上、框里不画那一块，撤回以后
 * 跟着回来、「加入提议列表」照样能用。截图在仓库根的 `.tmp/handoff-unrecorded/`。夹具是仓库里的样本书和编的正文。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/handoff-unrecorded");
const MODELS = ["model-a"];
const OLD_HEAD = "信是用旧年的青绫纸封的。";
const MARKER = "封口的青绫纸边上起了一道毛";
const PROSE = "沈砚把信翻过来，封口的青绫纸边上起了一道毛。\n他认得这种纸，北衙内库领纸要按手印。\n伍长的灯笼晃了一下，他把信收进袖里。";
// 加入提议列表以后记下的那一份：第 3 章段间空一行，接在第 2 段后面的照这一章排（AINOBLANK，作者 11-19「看这一章原来的样子」）——头上一个换行（落进书里
// 和第 2 段之间正好一个空行；后面原来就是一个空行，不再补）、段与段之间一个空行。卡上「写好的内容」是正文模型写的原样（PROSE），没进提议列表、不排。
const STORED = "\n沈砚把信翻过来，封口的青绫纸边上起了一道毛。\n\n他认得这种纸，北衙内库领纸要按手印。\n\n伍长的灯笼晃了一下，他把信收进袖里。";
const PLAN: HandoffPlan = {
  args: {
    action: "insert_after",
    chapter_id: "c3",
    after_paragraph: 2,
    head: OLD_HEAD,
    goal: "沈砚拆信之前先看封口，收在他没拆。",
    viewpoint: "沈砚",
    characters: ["沈砚", "伍长"],
    length: 300,
    avoid: ["不写信里写了什么"],
    refs: [{ chapter_id: "c3", paragraph_start: 0, paragraph_end: 2 }],
    notes: { approach: "先写手上的动作，再写他想起北衙内库", details: [MARKER], open_questions: [] },
    rationale: "作者要接着写拆信之前那一下",
  },
  marker: MARKER,
  prose: PROSE,
  pieces: 3,
  drafted: "交接单写好了，你看一眼。",
  reply: "写好了，还没放进提议列表，写好的内容在交接单卡上。",
};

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
// 高一点：整张卡在侧栏里截得下（同 `handoff-card.spec.ts`）。两倍像素：截图给作者看。
test.use({ viewport: { width: 1440, height: 2400 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const handoffCard = (page: Page): Locator => sidebar(page).locator("[data-handoff-card]");

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function say(page: Page, words: string): Promise<void> {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(words);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

/** 第 3 章锁上、解开（同作者点锁：`POST /locks/toggle` 点一下换一次）。 */
async function toggleChapterLock(world: World): Promise<void> {
  await api(world, "POST", "/locks/toggle", { kind: "chapter", id: "c3" });
}

/** 起草 → 作者批准 → 正文模型写到一半时第 3 章锁上了 → 加不进提议列表。交回那张卡（「写好了，还没放进提议列表」那一块已经出来；~~没记进清单~~）。 */
async function failedWrite(page: Page, world: World, provider: FakeChatProvider): Promise<Locator> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await api(world, "PUT", "/ai-mode", { mode: "review" });
  provider.handoff(PLAN);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await say(page, "接着写拆信之前那一下");
  const card = handoffCard(page);
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 30_000 });

  provider.holdWriter();
  await card.getByRole("button", { name: "开始撰写" }).click();
  await expect.poll(() => provider.writerSeen.length, { timeout: 30_000 }).toBe(1);
  await toggleChapterLock(world);
  provider.releaseWriter();

  // 标题一行、原因（后端给的那一句，锁着的带上锁的是哪一章）另起一行（返修 fix2，作者：「这个我没懂」），下面一句小字说接下来怎么办；再写一次退成浅色的「重新撰写」。
  await expect(card.locator("[data-handoff-unrecorded-line]")).toHaveText("写好了，还没放进提议列表", { timeout: 30_000 });
  await expect(card.locator("[data-handoff-unrecorded-reason]")).toHaveText(/^那一处锁着（『[^』]+』）。$/);
  await expect(card.locator("[data-handoff-unrecorded-hint]")).toHaveText("先解开锁，或者跟 AI 说换个地方，再点「加入提议列表」；也可以复制下来自己贴。");
  await expect(card.getByRole("button", { name: "重新撰写" })).toHaveAttribute("title", "交给正文模型重写一遍");
  await expect(card).toHaveAttribute("data-handoff-status", "pending");
  return card;
}

async function shoot(card: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await card.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await card.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

type Item = { id: string; kind: string; status: string; payload: { text?: string } };

test("写好了还没放进提议列表：卡上那一块和「写好的内容」（展开看全文、对话框里也有、复制）；解了锁、AI 改了一版、点「加入提议列表」→ 清单里出那一条、卡变写好了", async ({
  page,
  world,
  provider,
  context,
}) => {
  test.setTimeout(180_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const card = await failedWrite(page, world, provider);

  // 「写好的内容」：卡上收起时露两行；展开全部时卡里全文（返修 fix1）；放大看是交接单对话框，全文在最前那一组（一段一块，换行照原样）。
  const prose = card.locator("[data-handoff-unrecorded-prose]");
  const [proseHeight, proseLine] = await prose.evaluate((element) => [element.getBoundingClientRect().height, Number.parseFloat(getComputedStyle(element).lineHeight)]);
  expect(proseHeight, "卡上「写好的内容」露两行").toBeLessThanOrEqual(2 * proseLine + 0.5);
  await shoot(card, "1-unrecorded.png");
  await card.getByRole("button", { name: "展开全部 ▾" }).click();
  expect(await prose.evaluate((element) => (element as HTMLElement).innerText)).toBe(PROSE);
  // 卡上扫不到旧字（作者 10-28：「「再记一次」和「复制正文」看不懂，不是人话，改」）。只扫卡：「过程」那一步照原样印后端回给 AI 的那一句，那几句 be 另改。
  for (const old of ["再记一次", "复制正文", "没记进清单", "写好的正文", "没能加入提议列表"]) await expect(card).not.toContainText(old);
  await shoot(card, "1b-unrecorded-expanded.png");
  await card.getByRole("button", { name: "收起 ▴" }).click();
  await card.getByRole("button", { name: "放大看交接单" }).click();
  const dialog = page.getByRole("dialog", { name: "交接单" });
  const full = dialog.locator('[data-handoff-group="unrecorded"] [data-handoff-unrecorded-full]');
  expect(await full.evaluate((element) => (element as HTMLElement).innerText)).toBe(PROSE);
  await mkdir(SHOTS, { recursive: true });
  await dialog.screenshot({ path: resolve(SHOTS, "2-unrecorded-dialog.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // 复制：剪贴板里是全文。
  await card.getByRole("button", { name: "复制", exact: true }).click();
  await expect(card.getByText("复制好了。")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PROSE);

  // 作者解了锁，AI 带 handoff_id 改一版（版本加一、正文照留）：写在哪照旧。
  await toggleChapterLock(world);
  const handoffId = (await card.getAttribute("data-handoff-card"))!;
  provider.handoff({
    ...PLAN,
    callId: "call-fix-place",
    args: { ...PLAN.args, handoff_id: handoffId, goal: "沈砚拆信之前先看封口，收在他把信收进袖里。" },
    drafted: "交接单改好了，请点「加入提议列表」。",
  });
  await say(page, "锁解开了，收在他把信收进袖里");
  await expect(card).toHaveAttribute("data-handoff-version", "2", { timeout: 30_000 });
  await expect(card.locator("[data-handoff-unrecorded-line]")).toHaveText("写好了，还没放进提议列表");
  await expect(card.locator("[data-handoff-unrecorded-reason]")).toHaveCount(0);

  // 加入提议列表（~~再记一次~~）：不调正文模型，清单里出那一条（段里的字一字不差、段间照第 3 章的样子排，见 STORED；~~正文一字不差~~），卡变写好了。
  await card.getByRole("button", { name: "加入提议列表" }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  await expect(card.locator("[data-handoff-unrecorded]")).toHaveCount(0);
  await expect(card.locator("[data-handoff-reveal]")).toBeVisible();
  const items = (await api(world, "GET", "/change-items")) as Item[];
  expect(items.filter((item) => item.payload.text === STORED).map((item) => [item.kind, item.status])).toEqual([["text.insert", "pending"]]);
  expect(provider.writerSeen).toHaveLength(1);

  // 「查看正文」（~~看写好的那一条~~）：回复里没有它的卡（不是哪一次工具调用记的），照清单里点它的那一路打开——进预览、正文跳到那一章那一处（返修 fix1）。
  // 第 3 章的锁是绕过页面、直接经后端锁上又解开的（作者在页面上点的话，页面手上就是新的）：刷新一下，同作者在页面上点过的样子。不能早刷：正文模型
  // 那一轮还停着。
  await page.reload();
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  // 刷新以后点回这条对话（那一行写着「1 条提议没处理」——「加入提议列表」记下的那一条；~~再记一次~~）。~~刷新以后侧栏停在「历史」那一列~~：单 32 起
  // 回到原来开着的那一条，眼前不是目录就先点「历史」（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /接着写拆信之前那一下.*1 条提议没处理/ }));
  await expect(card).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  // 横条分三档（`LiveHead.tsx`）：没在 live 里时是 none / invite，进了预览才是 live。
  await expect(page.locator('[data-live-bar="live"]')).toHaveCount(0);
  await card.locator("[data-handoff-reveal]").click();
  await expect(page.locator('[data-live-bar="live"]')).toBeVisible({ timeout: 30_000 });
  // 正文那一格换成「正文预览」（`PreviewManuscript`），新写的那一段标着 `data-diff`、滚进了视口（同 `diff-landing.spec.ts` 认落点的那一句）。
  const mark = page.getByRole("article", { name: "正文预览" }).locator("[data-diff]").first();
  await expect(mark).toContainText(PROSE.split("\n")[0]);
  await expect(mark).toBeInViewport();
  await expect(page.getByText("正在审阅提议")).toBeVisible();
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "4-reveal-written.png"), clip: { x: 0, y: 0, width: 1440, height: 1100 }, animations: "disabled" });
});

test("侧栏最窄 260px：「写好了，还没放进提议列表」那一块（~~没记进清单~~）不比气泡宽、对话那一栏不横滚", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
  });
  const card = await failedWrite(page, world, provider);
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(260);

  const [block, cardBox] = await Promise.all([card.locator("[data-handoff-unrecorded]").boundingBox(), card.boundingBox()]);
  expect(block).not.toBeNull();
  expect(cardBox).not.toBeNull();
  expect(block!.x + block!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 0.5);
  const [scrollWidth, clientWidth] = await sidebar(page).locator('[data-collab-scroll="live"]').evaluate((element) => [element.scrollWidth, element.clientWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  await shoot(card, "3-unrecorded-260.png");
});

test("舍弃了再撤回：已舍弃时卡上（展开也是）、框里都不画写好的内容那一块，后端照留；「撤回」以后那一块跟着回来（原因、写好的内容），解了锁点「加入提议列表」→ 清单里出那一条、卡变写好了", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(180_000);
  const card = await failedWrite(page, world, provider);
  await card.getByRole("button", { name: "舍弃", exact: true }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "discarded", { timeout: 15_000 });
  await expect(card.locator("[data-handoff-unrecorded]")).toHaveCount(0);
  // 展开以后也不画（舍弃了的点「加入提议列表」后端不收）；撤回那一颗展开以后照样在。
  await card.locator("[data-handoff-collapsed-line]").click();
  await expect(card).toHaveAttribute("data-expanded", "");
  await expect(card.locator("[data-handoff-unrecorded]")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "加入提议列表" })).toHaveCount(0);
  await card.getByRole("button", { name: "放大看交接单" }).click();
  const dialog = page.getByRole("dialog", { name: "交接单" });
  await expect(dialog.locator('[data-handoff-group="unrecorded"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  // 后端照留（舍弃不再清，be 702bc5d）。
  const list = (await api(world, "GET", "/agent/threads")) as { threadId: string }[];
  const stored = (await api(world, "GET", `/agent/threads/${encodeURIComponent(list[0].threadId)}/handoffs`)) as { status: string; unrecordedProse: string | null }[];
  expect(stored.map((one) => [one.status, one.unrecordedProse])).toEqual([["discarded", PROSE]]);

  await card.getByRole("button", { name: "撤回", exact: true }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 15_000 });
  await expect(card.locator("[data-handoff-unrecorded-line]")).toHaveText("写好了，还没放进提议列表");
  await expect(card.locator("[data-handoff-unrecorded-reason]")).toHaveText(/^那一处锁着（『[^』]+』）。$/);
  // 展开着撤回的，照旧展开：写好的内容全文。
  expect(await card.locator("[data-handoff-unrecorded-prose]").evaluate((element) => (element as HTMLElement).innerText)).toBe(PROSE);
  await card.getByRole("button", { name: "收起 ▴" }).click();
  await shoot(card, "5-restored-unrecorded.png");

  await toggleChapterLock(world);
  await card.getByRole("button", { name: "加入提议列表" }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  await expect(card.locator("[data-handoff-unrecorded]")).toHaveCount(0);
  const items = (await api(world, "GET", "/change-items")) as Item[];
  expect(items.filter((item) => item.payload.text === STORED).map((item) => [item.kind, item.status])).toEqual([["text.insert", "pending"]]);
  expect(provider.writerSeen).toHaveLength(1);
});
