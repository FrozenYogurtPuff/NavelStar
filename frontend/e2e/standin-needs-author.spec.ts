import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 全自动替身拍板之前就知道哪几条要作者自己定（H1 跟进单 order-fe-standin-needs-author；合同 `contracts/no-overwrite.json` 的 `autoStep.needsAuthor`）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），对话那一次和替身那一次都由本机的假服务商回（同 `auto-mode.spec.ts`），不拦网络。第 3 章那一条对话里
 * 两条提议（~~两条名单外（前端采纳）~~：段号正文那一条第 4 批搬到了后端采纳，单子 order-adopt-b4；挪时间点照旧名单外），都走产品那一条提议路进库
 * （`proposeToolRounds`），之后作者在后端把它们动的那一处都改了：
 *
 * - 「替换第 2–3 段」（记了原文那一格）：作者在第 3 段末尾添一句 → 卡上「原文已变」+ 段号那一句。后端自己也判得出原文已变，简报那一条挂
 *   「原文已变（……留给作者）」；前端那一格带了卡上那一句，后面接上「：那一句」（合同 `merge`）。
 * - 「把时间点『南市火后』挪到『结案前夜』后面」：作者先把它挪到了「青绫案发」最前 → 卡上「原文已变」（已经变过 · 排在谁后面）。这一类（挪时间点，
 *   第 5 批才搬）后端判不了，只有前端那一格说得出：简报那一条挂「要作者自己定（……留给作者）：已经变过 · 排在谁后面」。
 *   ~~「改时间点『南市火后』的标题」~~：改时间点名字采纳第 3 批（order-adopt-b3）搬到了后端，后端自己判得出原文已变，那一行挂的是「原文已变：…」，
 *   不再是只有前端说得出的那一支，换成挪时间点。
 *
 * 替身照说明（`auto_step_instructions.md`：标着的不采纳）不拍、停下说留给作者——假服务商照脚本回，替身「拍不拍」这里不量；量的是**简报里替身看得见那两行**、
 * 作者看得见替身那一句、书没被盖、两条都还待处理。
 */

const MODELS = ["model-a"];
const THREAD = "e2e-standin-needs-author";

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
test.use({ viewport: { width: 1440, height: 900 } });

/** 样书第 3 章「青绫纸」的第 2、3 段（`backend/seed/sample_work.json`，同 `no-overwrite.spec.ts`）。 */
const P2 = "信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时摸过同样的一批。";
const P3 = "「大人。」值夜的伍长把灯笼又举高了一寸，「南市方向有火光。按旧例，该报火班，不该报我们。」";
const REWRITE = "青绫纸是北衙内库的东西，他三年前抄档时摸过。伍长举着灯笼进来，说南市起了火。";
const AUTHOR_LINE = "火光映得廊下一片红。";
/** 「青绫案发」(sf3) 里的先后：AI 提议把「南市火后」(t4) 挪到「结案前夜」(t5) 后面；作者先把它挪到了最前。 */
const MOVED_BY_AUTHOR = ["t4", "t3", "t5"];
const DRIFT_WHY = "已经变过 · 排在谁后面";
/** 卡上那一句（同 `no-overwrite.spec.ts` 改了第 3 段那一条）。 */
const NOTE = "第 3 段在提议之后改过。按「覆盖应用」会换掉现在的第 2–3 段，改过的字也会一起换掉。";
/** 后端简报里那两种标签（`backend/auto_step.py` 的 `DRIFTED_LINE` / `NEEDS_AUTHOR_LINE`）。 */
const DRIFTED_LINE = "原文已变（作者在提议之后改过这一处，采纳了也不会写，留给作者）";
const NEEDS_AUTHOR_HEAD = "要作者自己定（替作者按了采纳也不会写，留给作者）：";
const STOP_REASON = "第 2–3 段和「南市火后」那一条作者在提议之后都改过，留给作者自己定";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const modeTrigger = (page: Page): Locator => page.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first();
const stepsBox = (page: Page): Locator => page.getByRole("textbox", { name: "最大步数" }).filter({ visible: true }).first();
const endLine = (page: Page): Locator => sidebar(page).locator("[data-auto-end]");
const cardOf = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}
type Book = { chapters: { id: string; text: string }[]; timeNodes: { id: string; title: string; parentId: string | null; position: number }[] };
const childrenOf = (now: Book, parentId: string) =>
  now.timeNodes
    .filter((one) => one.parentId === parentId)
    .sort((a, b) => a.position - b.position)
    .map((one) => one.id);
const book = async (world: World) => (await api(world, "GET", "/work")) as Book;
const statusOf = async (world: World, itemId: string) => ((await api(world, "GET", `/change-items/${itemId}`)) as { status: string }).status;

/** 接上桩服务商；两条提议走产品那一条提议路进库（同真模型先读这一章再提段号那一条）；交回 `[段号那一条, 挪时间点那一条]`。 */
async function seed(world: World, provider: FakeChatProvider): Promise<[string, string]> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  const [ids] = await proposeToolRounds(world, {
    threadId: THREAD,
    chapterId: "c3",
    rounds: [[
      { tool: "read_chapter", args: { chapter_id: "c3" } },
      {
        tool: "propose_text_change",
        args: {
          chapter_id: "c3",
          action: "replace_range",
          from_paragraph: 2,
          to_paragraph: 3,
          head: [...P2].slice(0, 12).join(""),
          new_text: REWRITE,
          rationale: "两段并成一段",
        },
      },
      {
        tool: "propose_time_point",
        args: { action: "move", id: "t4", parent_id: "sf3", after_id: "t5", title: null, description: null, rationale: "火后排到结案前夜后面" },
      },
    ]],
  });
  const [textId, renameId] = ids ?? [];
  if (textId === undefined || renameId === undefined) throw new Error(`两条提议没都记进清单：${JSON.stringify(ids)}`);
  return [textId, renameId];
}

/** 作者在提议之后改了那两处：第 3 段末尾添一句、「南市火后」挪到了「青绫案发」最前（走后端，页面还没开）。 */
async function authorEdits(world: World) {
  const text = (await book(world)).chapters.find((one) => one.id === "c3")?.text ?? "";
  expect(text).toContain(P3);
  await api(world, "PUT", "/chapters/c3/text", { text: text.replace(P3, `${P3}${AUTHOR_LINE}`) });
  await api(world, "PUT", "/time-nodes/t4/location", { parentId: "sf3", orderedSiblingIds: MOVED_BY_AUTHOR });
}

/** 简报里这一条那一行（`- id=<条目>；…`）。 */
function briefLine(brief: string, itemId: string): string {
  const line = brief.split("\n").find((one) => one.startsWith(`- id=${itemId}；`));
  if (line === undefined) throw new Error(`简报里没有 ${itemId} 那一条：\n${brief}`);
  return line;
}

// ~~「两条名单外的提议作者都改过」~~：段号正文那一条第 4 批搬到了后端采纳（单子 order-adopt-b4）。
test("全自动替身那一路：段号正文、挪时间点两条提议作者都改过——简报带「原文已变：卡上那一句」「要作者自己定：已经变过 · 排在谁后面」；替身不拍、告诉作者留给作者；书没被盖、两条都还待处理", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(180_000);
  const [textId, moveId] = await seed(world, provider);
  await authorEdits(world);
  const requests: { method: string; path: string }[] = [];
  page.on("request", (request) => requests.push({ method: request.method(), path: new URL(request.url()).pathname.replace(/^\/api/, "") }));

  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  // 卡上：两条都是「原文已变」；段号那一条带那一句。
  await expect(cardOf(page, textId).locator("[data-card-drift-note]")).toHaveText(NOTE, { timeout: 30_000 });
  await expect(cardOf(page, moveId).locator("[data-card-drift-hint]")).toHaveText("原文已变");

  provider.standIn([{ decisions: [], next: { kind: "stop", reason: STOP_REASON } }]);
  await modeTrigger(page).click();
  await page.getByRole("menu", { name: "AI 模式" }).locator('[data-mode-item="auto"]').click();
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "auto");
  await stepsBox(page).fill("1");
  await composer(page).fill("把这一章收一收");
  const sentAt = requests.length;
  await page.getByRole("button", { name: "发送", exact: true }).click();

  // 替身那一句作者看得见。
  await expect(endLine(page)).toContainText(STOP_REASON, { timeout: 90_000 });
  // 替身看见的那一份简报（后端拼的，假服务商记下）：两条都已搬到后端（第 4 批正文、第 5 批挪时间点），后端自己判得出原文已变，
  // 叠上前端带的那一句（合同 `merge`：后端 `DRIFTED_LINE` + 「：前端那一句」）。
  expect(provider.standInSeen).toHaveLength(1);
  const brief = provider.standInSeen[0].brief;
  expect.soft(briefLine(brief, textId)).toContain(`${DRIFTED_LINE}：${NOTE}`);
  expect.soft(briefLine(brief, moveId)).toContain(`${DRIFTED_LINE}：${DRIFT_WHY}`);
  expect.soft(briefLine(brief, moveId)).not.toContain(NEEDS_AUTHOR_HEAD);

  // 书没被盖：作者那一句还在、AI 的改写没进来，「南市火后」还在作者挪到的地方；两条都还待处理；页面没替它按「应用」。
  await page.waitForLoadState("networkidle");
  const now = await book(world);
  const c3 = now.chapters.find((one) => one.id === "c3")?.text ?? "";
  expect(c3).toContain(`${P3}${AUTHOR_LINE}`);
  expect(c3).not.toContain(REWRITE);
  expect(childrenOf(now, "sf3")).toEqual(MOVED_BY_AUTHOR);
  expect(await statusOf(world, textId)).toBe("pending");
  expect(await statusOf(world, moveId)).toBe("pending");
  // 段号正文那一条第 4 批搬到了后端采纳：页面替它按的话发的是 `POST /change-items/adopt`（~~只看 PUT 正文、PATCH 记账~~，那两样这一类再也不发）。
  const wrote = requests
    .slice(sentAt)
    .filter(
      (one) =>
        one.path === "/chapters/c3/text" ||
        one.path.startsWith("/time-nodes/t4") ||
        (one.method === "PATCH" && one.path.endsWith("/status")) ||
        (one.method === "POST" && one.path === "/change-items/adopt"),
    );
  expect(wrote).toEqual([]);
});
