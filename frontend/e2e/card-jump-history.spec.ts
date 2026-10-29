import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page, type Request } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 已采纳的卡每一类都画 ↗、看历史修改（作者 10-29：「其它卡片同理」「所以点击↗ 的时候应该跳转到当时的diff」；单子 order-fe-card-jump-diff-fix1）：
 * 在内存里把这一条撤掉、照「它采纳之前」那一份当待处理画（`liveRevert.ts`）。下面每一条都要：进 live、主界面换到那一处、画出当时的改动、胶囊上没有
 * 「应用」「放弃」、退出回到原处；**看完退出，书一个字没变（`GET /work` 前后比），这一段时间没有写请求**。
 *
 * 作者书里已采纳最多的几类各一条：新增设定卡、新增节点、改参考资料、改写作守则，外加删设定卡（画回划掉的那一张）、一个改名（卷名）。真浏览器、
 * 产品原样的后端（`startSampleWorld`），提议是本机的假服务商给的、作者在卡上点「应用」采纳的（采纳记录是产品自己记下的那一份）。截图在仓库根的
 * `.tmp/card-jump-history/`。
 */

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
  const exit = page.getByRole("button", { name: "退出 live mode" });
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
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("改一处");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(card(page)).toHaveAttribute("data-card-status", "pending", { timeout: 30_000 });
  await leaveLive(page);
  await card(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect(card(page)).toHaveAttribute("data-settled", "adopted", { timeout: 15_000 });
  await leaveLive(page);
  // 采纳完 live 会把主界面切到那一条的正式页面：回到第 3 章，从这里点 ↗。
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

/**
 * 点 ↗ 看历史修改、`check` 那一页上画的对不对、退出回到第 3 章；这一段时间里书一个字没变、没发一个写请求（`GET` 以外的都算写）。
 */
async function lookBack(page: Page, world: World, shot: string | null, check: () => Promise<void>, options: { overlay?: boolean } = {}): Promise<void> {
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
    await expect(capsule(page)).toHaveAttribute("data-live-recalled", "adopted", { timeout: 15_000 });
    await expect(capsule(page)).toContainText("历史修改 · 已采纳");
    for (const name of ["应用", "放弃", "撤回", "上一处", "下一处"]) await expect(capsule(page).getByRole("button", { name, exact: true })).toHaveCount(0);
    // 主界面换到了那一处（不是只有侧栏滚了一下）。写作守则在「项目设置」框里，框盖在原来那一页上面（不换页）：那一条看框。
    if (options.overlay !== true) await expect(page.getByRole("textbox", { name: "章节正文" })).toHaveCount(0);
    await expect(mainMarks(page).first()).toBeVisible();
    await check();
    if (shot !== null) await shoot(page, shot);
    await capsule(page).getByRole("button", { name: "退出 live mode" }).click();
    await expect(capsule(page)).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "青绫纸" })).toBeVisible();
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

test("已采纳的改写作守则：↗ 开项目设置的写作守则，画当时的前 → 后；退出回到第 3 章，书没变、没写", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await api(world, "POST", "/writing-rules", { text: "别写回忆杀。" });
  const rule = (await book(world)).writingRules[0];
  await adopt(page, world, provider, {
    name: "propose_writing_rule",
    args: { action: "edit", id: rule.id, text: "别写回忆杀，倒叙也少用。", rationale: "说全一点" },
  });
  await lookBack(
    page,
    world,
    "3-rule-edit.png",
    async () => {
      const dialog = page.getByRole("dialog");
      await expect(dialog.locator('[data-diff="added"]').first()).toBeVisible();
      expect((await dialog.locator('[data-diff="added"]').allTextContents()).join("")).toContain("倒叙");
    },
    { overlay: true },
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("已采纳的删设定卡：↗ 到世界观那一页，画回那一张、罩红「要删掉」；退出回到第 3 章，书没变、没写", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  const gone = (await book(world)).concepts.find((one) => one.title === "程录事");
  if (gone === undefined) throw new Error("样例书里没有「程录事」");
  await adopt(page, world, provider, { name: "propose_card", args: { action: "remove", id: gone.id, rationale: "这个人用不上了" } });
  expect((await book(world)).concepts.some((one) => one.id === gone.id)).toBe(false);
  await lookBack(page, world, "4-card-remove.png", async () => {
    const row = page.locator("[data-world-list]").locator('[data-live-mark="removed"]').filter({ hasText: "程录事" });
    await expect(row.first()).toBeVisible();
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
