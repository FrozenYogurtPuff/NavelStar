import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 正文模型写好了、记进清单失败时，正文留在交接单卡上（单子 order-be-keep-unrecorded-prose）：卡上一行「正文写好了，没记进清单：原因」、一格「写好的正文」
 * （默认收着，点开看全文）、「再记一次」「复制正文」。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络；服务商是本机的假服务商（`lib/fakeChatProvider.ts` 的 `handoff`）。「写的这一阵书改了」：正文模型
 * 吐完第一块停在闸上（`holdWriter`）时，经后端的 `PUT /chapters/c3/text` 改掉第 2 段开头（交接单 `head` 核的那一段），再放闸——写回来记不进去。
 * 「写在哪」卡上不改（`HandoffCard` 抬头那一段：段号和章要换跟 AI 说），照 `write_prose` 回包那一句走：AI 用 `draft_handoff` 带 `handoff_id` 改，版本加一、
 * 正文照留，作者再点「再记一次」。截图在仓库根的 `.tmp/handoff-unrecorded/`。夹具是仓库里的样本书和编的正文。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/handoff-unrecorded");
const MODELS = ["model-a"];
const OLD_HEAD = "信是用旧年的青绫纸封的。";
const NEW_LINE = "那封信用的是旧年的青绫纸。";
const MARKER = "封口的青绫纸边上起了一道毛";
const PROSE = "沈砚把信翻过来，封口的青绫纸边上起了一道毛。\n他认得这种纸，北衙内库领纸要按手印。\n伍长的灯笼晃了一下，他把信收进袖里。";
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
  reply: "正文写好了，没记进清单，正文在交接单卡上。",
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

/** 起草 → 作者批准 → 正文模型写到一半时第 2 段开头改了 → 记不进去。交回那张卡（「没记进清单」那一行已经出来）。 */
async function failedWrite(page: Page, world: World, provider: FakeChatProvider): Promise<Locator> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await api(world, "PUT", "/ai-mode", { mode: "review" });
  provider.handoff(PLAN);
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await say(page, "接着写拆信之前那一下");
  const card = handoffCard(page);
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 30_000 });

  provider.holdWriter();
  await card.getByRole("button", { name: "批准，开始写" }).click();
  await expect.poll(() => provider.writerSeen.length, { timeout: 30_000 }).toBe(1);
  const work = (await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] };
  const c3 = work.chapters.find((one) => one.id === "c3");
  expect(c3?.text, "样本书第 3 章第 2 段开头变了，这一条的前提不成立").toContain(`\n${OLD_HEAD}`);
  await api(world, "PUT", "/chapters/c3/text", { text: c3!.text.replace(OLD_HEAD, NEW_LINE) });
  provider.releaseWriter();

  // 给作者看的那一句（返修 fix1：不带「你给的」「重读」），下面一句小字说接下来怎么办；再批一次退成浅色的「批准，重新写」。
  await expect(card.locator("[data-handoff-unrecorded-line]")).toHaveText("正文写好了，没记进清单：写的这段时间，第 2 段改过了，位置对不上。", {
    timeout: 30_000,
  });
  await expect(card.locator("[data-handoff-unrecorded-hint]")).toHaveText("位置不对的话，跟 AI 说写在哪，它改好交接单后再点「再记一次」。");
  await expect(card.getByRole("button", { name: "批准，重新写" })).toHaveAttribute("title", "交给正文模型重写一遍");
  await expect(card).toHaveAttribute("data-handoff-status", "pending");
  return card;
}

async function shoot(card: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await card.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await card.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

type Item = { id: string; kind: string; status: string; payload: { text?: string } };

test("写好了没记进清单：卡上那一行和「写好的正文」（点开看全文、复制）；AI 改了「写在哪」、点「再记一次」→ 清单里出那一条、卡变写好了", async ({
  page,
  world,
  provider,
  context,
}) => {
  test.setTimeout(180_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const card = await failedWrite(page, world, provider);

  // 「写好的正文」：默认收着，点开是全文（换行照原样）。
  const prose = card.locator("[data-handoff-unrecorded-prose]");
  await expect(prose).toHaveAttribute("data-open", "false");
  await shoot(card, "1-unrecorded.png");
  await card.getByRole("button", { name: "点开看全文" }).click();
  await expect(prose).toHaveAttribute("data-open", "true");
  expect(await prose.evaluate((element) => (element as HTMLElement).innerText)).toBe(PROSE);
  await shoot(card, "2-unrecorded-open.png");

  // 复制：剪贴板里是全文。
  await card.getByRole("button", { name: "复制正文" }).click();
  await expect(card.getByText("正文复制好了。")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PROSE);

  // AI 照那一句改「写在哪」（版本加一、正文照留）：head 抄现在的第 2 段。
  const handoffId = (await card.getAttribute("data-handoff-card"))!;
  provider.handoff({
    ...PLAN,
    callId: "call-fix-place",
    args: { ...PLAN.args, handoff_id: handoffId, head: NEW_LINE.slice(0, 12) },
    drafted: "写在哪改好了，请再记一次。",
  });
  await say(page, "第 2 段改过了，照现在的样子改一下写在哪");
  await expect(card).toHaveAttribute("data-handoff-version", "2", { timeout: 30_000 });
  await expect(card.locator("[data-handoff-unrecorded-line]")).toHaveText("正文写好了，没记进清单。");

  // 再记一次：不调正文模型，清单里出那一条（正文一字不差），卡变写好了。
  await card.getByRole("button", { name: "再记一次" }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  await expect(card.locator("[data-handoff-unrecorded]")).toHaveCount(0);
  await expect(card.locator("[data-handoff-reveal]")).toBeVisible();
  const items = (await api(world, "GET", "/change-items")) as Item[];
  expect(items.filter((item) => item.payload.text === PROSE).map((item) => [item.kind, item.status])).toEqual([["text.insert", "pending"]]);
  expect(provider.writerSeen).toHaveLength(1);

  // 「看写好的那一条」：回复里没有它的卡（不是哪一次工具调用记的），照清单里点它的那一路打开——进预览、正文跳到那一章那一处（返修 fix1）。
  // 页面上第 3 章还是改之前那一份：上面那一下是绕过页面、直接经后端改的书（作者在页面上改的话，页面手上就是新的）。清单那一路照页面上的正文认落点，
  // 不刷新就会说「第 2 段现在的开头和提议里记的对不上」——清单里点它也是这一句。刷新一下，同作者在页面上改过的样子。不能早刷：正文模型那一轮还停着。
  await page.reload();
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  // 刷新以后侧栏停在「历史」那一列：点回这条对话（那一行写着「1 条提议没处理」——再记一次记下的那一条）。
  await sidebar(page).getByRole("button", { name: /接着写拆信之前那一下.*1 条提议没处理/ }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  // 横条分三档（`LiveHead.tsx`）：没在 live 里时是 none / invite，进了预览才是 live。
  await expect(page.locator('[data-live-bar="live"]')).toHaveCount(0);
  await card.locator("[data-handoff-reveal]").click();
  await expect(page.locator('[data-live-bar="live"]')).toBeVisible({ timeout: 30_000 });
  // 正文那一格换成「正文预览」（`PreviewManuscript`），新写的那一段标着 `data-diff`、滚进了视口（同 `diff-landing.spec.ts` 认落点的那一句）。
  const mark = page.getByRole("article", { name: "正文预览" }).locator("[data-diff]").first();
  await expect(mark).toContainText(PROSE.split("\n")[0]);
  await expect(mark).toBeInViewport();
  await expect(page.getByText("正在应用变更清单预览")).toBeVisible();
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "4-reveal-written.png"), clip: { x: 0, y: 0, width: 1440, height: 1100 }, animations: "disabled" });
});

test("侧栏最窄 260px：「没记进清单」那一块不比气泡宽、对话那一栏不横滚", async ({ page, world, provider }) => {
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
