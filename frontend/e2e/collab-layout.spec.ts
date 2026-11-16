import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { railItem, railLabelOf } from "./lib/nav";
import { proposeDescriptionChange, startSampleWorld, type World } from "./lib/world";

/**
 * 协作栏布局 A + B（作者 11-14，单子 order-collab-layout-abcf；原型 `control-tools/exp-batch9-evidence/ui/proto.mjs`）。真后端、样书，不读 ./data。
 *
 * - **A**：输入框挪到右边协作栏最底下、排在对话下面，不再浮在中间那一栏上。三页任何一页，中间栏没有可点的东西压在输入框底下（原型那个
 *   `covered()` 的量法，原样搬过来）；世界观「＋ 新建关系」真点得到（以前被浮着的胶囊盖住）；收起、拖圆钮、展开、刷新以后输入框都还在右栏底下；
 *   1440 宽时故事计划中间那一列没被挤糊。
 * - **B**：「上下文」默认收成输入框上面一排标签：各枚标签的数加起来 = 「共 N 项」= 摊开那张卡抬头的 N；「共 N 项」点开、「收起上下文」收回；
 *   提示语跟着页面走（可访问名不变）；没有待处理时「提议列表」那张卡不画。
 * - **B 段顺带**：协作历史三个筛选，数是 0 时不画数字（空书一张、有一条待处理一张截图）。
 *
 * 截图在仓库的 `.tmp/collab-layout/`（`VITE_AGENTATION=off` 由 `lib/world.ts` 起 vite 时带上），1440 × 900。每条开头配好一个假服务商的模型
 * （`lib/fakeChatProvider.ts`，不出网）：作者那一边模型是配好的，框上没有「对话暂时停用」那一张，截图照作者看到的样子截。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/collab-layout");
const WIDTH = 1440;
const HEIGHT = 900;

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
test.use({ viewport: { width: WIDTH, height: HEIGHT } });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
/** 白胶囊（`Composer` 最外那一层，带 `group`）。 */
const capsule = (page: Page): Locator => page.locator('[data-collab-dock] div.group').first();
const chips = (page: Page): Locator => page.locator("[data-context-chips]");

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

test.beforeEach(async ({ world, provider }) => {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
});

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/**
 * 换页 / 换格：~~顶上那几颗按钮（创作 · 故事计划 · 世界观；故事线 · 大纲 · …）~~ → 图标栏里那一项（作者 11-14 批的左侧导航，`lib/nav.ts`）。
 * 原来的名字照旧认（「创作」→ 正文，「故事计划」「世界观」→ 那一页缺省那一格）。
 */
async function goTo(page: Page, label: string): Promise<void> {
  await railItem(page, railLabelOf(label)).click();
}

async function openWrite(page: Page, chapter = "入司"): Promise<void> {
  await goTo(page, "创作");
  await page.getByRole("complementary").first().getByText(chapter, { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

/** 故事计划「故事线」那一格，选中主线第 1 个节点（沈砚入巡夜司）。 */
async function openPlanNode(page: Page): Promise<void> {
  await goTo(page, "故事计划");
  await goTo(page, "故事线");
  await page
    .getByRole("tree", { name: "故事线大纲" })
    .getByRole("region", { name: "主线", exact: true })
    .getByRole("textbox", { name: "1 标题", exact: true })
    .click();
  await expect(chips(page).locator('[data-context-chip="focus"]')).toContainText("节点");
}

/** 世界观「设定卡」那一格，打开 `title` 那张卡。 */
async function openWorldCard(page: Page, world: World, title: string): Promise<void> {
  const work = (await api(world, "GET", "/work")) as { concepts: { id: string; title: string }[] };
  const card = work.concepts.find((one) => one.title === title);
  if (card === undefined) throw new Error(`样书里没有「${title}」`);
  await goTo(page, "世界观");
  await goTo(page, "设定卡");
  await page.getByRole("tab", { name: "卡片", exact: true }).click();
  await page.locator(`[data-world-list] [data-setting-row="${card.id}"]`).click();
  await expect(chips(page).locator('[data-context-chip="focus"]')).toContainText(title);
}

/**
 * 原型 `proto.mjs` 的 `covered()` 原样：输入框那颗白胶囊底下压着哪些可点的东西（胶囊自己里面的不算）。之前的数：世界观「＋ 新建关系」被压；
 * 原型挪完以后 0 个。顺带量胶囊在不在协作栏（`统一侧边栏`）里、离它底边多远。
 */
async function measure(page: Page): Promise<{ under: string[]; inSidebar: boolean; gapToBottom: number }> {
  return page.evaluate(() => {
    const comp = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="对这一章说点什么"]');
    if (comp === null) throw new Error("输入框不在");
    const card = comp.closest("div.group") ?? comp;
    const c = card.getBoundingClientRect();
    const hits = [...document.querySelectorAll<HTMLElement>("main button, main a, button")]
      .filter((b) => {
        if (card.contains(b)) return false;
        const r = b.getBoundingClientRect();
        if (!r.width || !r.height) return false;
        return r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top;
      })
      .map((b) => (b.getAttribute("aria-label") || b.textContent?.trim() || "").slice(0, 16));
    const side = document.querySelector<HTMLElement>('[aria-label="统一侧边栏"]')!.getBoundingClientRect();
    return {
      under: [...new Set(hits)],
      inSidebar: c.left >= side.left - 0.5 && c.right <= side.right + 0.5 && c.top >= side.top && c.bottom <= side.bottom + 0.5,
      gapToBottom: Math.round(side.bottom - c.bottom),
    };
  });
}

async function expectInRightColumnBottom(page: Page, where: string): Promise<void> {
  const at = await measure(page);
  expect(at.inSidebar, `${where}：输入框不在右边协作栏里`).toBe(true);
  // 协作栏最底下那一截：胶囊下面只剩那一截的 `pb-3`（12px）。
  expect(at.gapToBottom, `${where}：输入框不在协作栏最底下（离底边 ${at.gapToBottom}px）`).toBeLessThanOrEqual(16);
  expect(at.under, `${where}：输入框底下压着可点的东西`).toEqual([]);
}

test.describe("A · 输入框在右边协作栏最底下", () => {
  test("三页：中间栏没有可点的东西压在输入框底下，输入框在协作栏最底下；右栏默认 400 宽", async ({ page, world }) => {
    await page.goto("/");
    await openWrite(page);
    await expectInRightColumnBottom(page, "创作");
    expect(Math.round((await sidebar(page).boundingBox())!.width), "右栏默认宽不是 400").toBe(400);
    await shoot(page, "a1-write.png");

    await openPlanNode(page);
    await expectInRightColumnBottom(page, "故事计划");
    // 1440 宽时故事计划中间那一列别挤坏：没有哪一块被盖上「显示不下」的模糊。
    await expect(page.locator("[data-squeezed]")).toHaveCount(0);
    await shoot(page, "a2-plan.png");

    await openWorldCard(page, world, "北衙");
    await expectInRightColumnBottom(page, "世界观");
    await shoot(page, "a3-world.png");
  });

  test("世界观「＋ 新建关系」真点得到（以前被浮着的输入框盖住）", async ({ page, world }) => {
    await page.goto("/");
    await openWorldCard(page, world, "北衙");
    // 真点：被别的东西盖着时 Playwright 的点击等不到它（「intercepts pointer events」），不是只看它在不在。
    await page.getByRole("button", { name: "＋ 新建关系" }).click({ timeout: 10_000 });
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("button", { name: "选择 沈砚" })).toBeVisible();
  });

  test("收起 → 圆钮在协作栏右下角 → 拖开 → 点开、刷新：输入框都还在右栏底下", async ({ page }) => {
    await page.goto("/");
    await openWrite(page);
    await composer(page).fill("还没发的一句");

    await capsule(page).hover();
    await page.getByRole("button", { name: "收起协作栏" }).click();
    await expect(composer(page)).toBeHidden();
    const fab = page.getByRole("button", { name: "展开协作栏" });
    await expect(fab).toBeVisible();
    // 没拖过：协作栏的右下角（没换位置时协作栏在右边，就是窗口右下角，各留 24）。
    const at = (await fab.boundingBox())!;
    expect(Math.round(WIDTH - (at.x + at.width))).toBe(24);
    expect(Math.round(HEIGHT - (at.y + at.height))).toBe(24);
    await shoot(page, "a4-collapsed.png");

    // 拖开（拖不算点：输入框照旧收着）。
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x - 300, at.y - 250, { steps: 8 });
    await page.mouse.up();
    await expect(composer(page)).toBeHidden();
    const moved = (await fab.boundingBox())!;
    expect(moved.x).toBeLessThan(at.x - 200);

    await fab.click();
    await expect(composer(page)).toBeVisible();
    await expect(composer(page)).toHaveValue("还没发的一句");
    await expectInRightColumnBottom(page, "展开之后");

    await page.reload();
    await openWrite(page);
    await expectInRightColumnBottom(page, "刷新之后");
  });
});

test.describe("B · 上下文收成输入框上面一排标签", () => {
  /** 各枚标签上的数（`data-context-count`）加起来；「共 N 项」的 N。 */
  async function tally(page: Page): Promise<{ sum: number; total: number; labels: string[] }> {
    const counts = await chips(page)
      .locator("[data-context-count]")
      .evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-context-count"))));
    const totalText = (await chips(page).locator('[data-context-chip="total"]').textContent()) ?? "";
    const match = /共 (\d+) 项/.exec(totalText);
    if (match === null) throw new Error(`「共 N 项」那一枚写的是「${totalText}」`);
    const labels = await chips(page)
      .locator("[data-context-chip]")
      .evaluateAll((els) => els.map((el) => `${el.getAttribute("data-context-chip")}:${el.textContent?.trim()}`));
    return { sum: counts.reduce((a, b) => a + b, 0), total: Number(match[1]), labels };
  }

  test("标签上的数加起来 = 共 N 项 = 弹窗抬头的 N；「共 N 项」打开、「关闭上下文」关上", async ({ page }) => {
    await page.goto("/");
    await openWrite(page);
    const card = page.getByRole("dialog", { name: "上下文" });
    await expect(card, "默认就摊开着").toHaveCount(0);
    await expect(chips(page).locator('[data-context-chip="selection"]')).toContainText("本章");
    await expect(chips(page).locator('[data-context-chip="selection"]')).toContainText("入司");
    await expect(chips(page).locator('[data-context-chip="now"]')).toContainText("此刻");

    const { sum, total, labels } = await tally(page);
    expect(total).toBeGreaterThan(0);
    expect(sum, `标签：${labels.join(" | ")}`).toBe(total);
    await shoot(page, "b1-chips.png");

    await chips(page).getByRole("button", { name: `上下文 · 共 ${total} 项` }).click();
    await expect(card).toBeVisible();
    await expect(card).toContainText(`上下文 · ${total} 项`);
    await expect(card.getByText("基于当前选区自动计算")).toBeVisible();
    await shoot(page, "b2-expanded.png");

    await card.getByRole("button", { name: "关闭上下文" }).click();
    await expect(card).toHaveCount(0);
  });

  test("提示语跟着页面走，可访问名不变；一条提议都没有时输入框上面那一条（提议 N 条）不出现", async ({ page, world }) => {
    /*
      提示后面都接一句 @ 的用法（作者 11-14 批 · F，`MENTION_HINT`）。停在协作主页上（开书没有开着的对话）：各页那一句后面先接「，发出去会开一个新对话」
      （作者 11-15，单子 order-tabs 5.1）。~~没有待处理时「提议列表」那张卡不画~~：那张卡整个拿掉了（单子 5.2，提议列表在输入框上面那一条往上弹出的那一栏里），
      一条提议都没有时那一条也不画。
    */
    await page.goto("/");
    await openWrite(page);
    await expect(composer(page)).toHaveAttribute("placeholder", "对这一章说点什么，发出去会开一个新对话，输入 @ 引用设定或章节…");
    await expect(sidebar(page).locator("[data-live-panel]")).toHaveCount(0);
    await expect(sidebar(page).locator("[data-proposal-bar]")).toHaveCount(0);

    await openPlanNode(page);
    await expect(composer(page)).toHaveAttribute("placeholder", "对这个节点说点什么，发出去会开一个新对话，输入 @ 引用设定或章节…");
    await goTo(page, "时间轴");
    await expect(composer(page)).toHaveAttribute("placeholder", "对故事计划说点什么，发出去会开一个新对话，输入 @ 引用设定或章节…");

    await openWorldCard(page, world, "北衙");
    await expect(composer(page)).toHaveAttribute("placeholder", "对『北衙』这张卡说点什么，发出去会开一个新对话，输入 @ 引用设定或章节…");
    await goTo(page, "参考资料");
    await expect(composer(page)).toHaveAttribute("placeholder", "对设定说点什么，发出去会开一个新对话，输入 @ 引用设定或章节…");
  });
});

test.describe("B 段顺带 · 协作历史三个筛选，0 不画数字", () => {
  const filters = (page: Page): Locator => sidebar(page).getByRole("group", { name: "筛选" });
  const chip = (page: Page, label: string): Locator => filters(page).getByRole("button", { name: new RegExp(`^${label}`) });

  test("空书：三个筛选只有字；有一条待处理：「待你处理 1」，另外两个不带数字", async ({ page, world }) => {
    await page.goto("/");
    await openWrite(page);
    await expect(sidebar(page).getByText(/这本书还没有过协作记录/)).toBeVisible();
    await expect(chip(page, "待你处理")).toBeEnabled();
    for (const label of ["待你处理", "已采纳", "只讨论"]) {
      await expect(chip(page, label), `${label}：空书还带着数字`).toHaveText(label);
    }
    await shoot(page, "z1-history-empty.png");

    const work = (await api(world, "GET", "/work")) as { concepts: { id: string; title: string }[] };
    const card = work.concepts.find((one) => one.title === "北衙")!;
    await proposeDescriptionChange(world, { target: { kind: "concept", id: card.id }, newDescription: "北衙：旧档库所在。", threadId: "chapter:c1" });
    await page.reload();
    await openWrite(page);
    await expect(chip(page, "待你处理")).toHaveText(/^待你处理\s*1$/);
    await expect(chip(page, "已采纳")).toHaveText("已采纳");
    await expect(chip(page, "只讨论")).toHaveText("只讨论");
    await shoot(page, "z2-history-one-pending.png");
  });
});
