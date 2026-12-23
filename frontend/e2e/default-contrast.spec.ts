import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test as base, type Page } from "@playwright/test";
import { sampleText } from "./lib/contrast";
import { EXEMPT, failuresOn, report, revealAndMeasure, type Failure, type Seen } from "./lib/contrastGuard";
import { card, openRound } from "./lib/landing";
import { clickRailPage, openBookHistory, railItem, type RailPage } from "./lib/nav";
import { proposeToolRounds, startSampleWorld, startWorld, type World } from "./lib/world";

/*
  默认主题的字和记号都看得清（单子 order-default-contrast 第 5 步，作者 11-25「都做」）：默认主题下九页（正文、故事线、大纲、时间轴、时序图、设定卡、参考资料、
  历史、设置每一类）+ 书架，每个有字的元素对它背后真实叠出来的底不到 3:1 的，一处都不许有（量法 `lib/contrast.ts`）。
  ~~默认主题自己 315 处不到 3:1（最左栏分类名 2.35、协作栏上下文那一行的分隔点 1.47、各页章号 / 计数 / 「＋」…）~~——CONTRAST 把写字那一处的颜色换成调色板里
  同一条梯子上的深一档（纸面上 978c82、窗口 / 面板上 8d8277），调色板本身的值一格没动。
  这里只量默认主题：别的 13 套是从默认算出来的，前后按同一个元素比在 worker-out/default-contrast 的探针里（不进门槛，太慢）。
  不量的那几格点名在 `lib/contrastGuard.ts` 的 `EXEMPT`（「字正文排版」预览的示意文字、状态墨点、正文里节拍的标签），为什么也写在那里。
  后面三条（单子 CONTRAST2）量九页上平时看不到的几种状态：空书引导页（连占位字）；全书历史和最近的版本比、单项历史（没选、加载中、有版本、没进过版本的新卡）、
  故事线拖到半路的影子、AI 提议新设定卡的预览；设置里人设加载中 / 新建人设、技能读着 / 展开、写作守则适用范围、外观自定义、模型新建档案 / 存好一档、书架上的设置框。
  单子 CONTRAST3：SVG 画的小图标也量（`svg: true`，按单个记号 3:1；每一条写「至少量到 N 个」防空对空）；平时透明、指到那一行才显的删除「×」指过去量（最后一条）；
  协作栏那一轮的几种状态在 `default-contrast-collab.spec.ts`（假模型，单独一个文件好和别的文件并行跑）。
*/
function worldTest(start: () => Promise<World>) {
  return base.extend<{ world: World }>({
    world: async ({}, use) => {
      const world = await start();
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
}
const test = worldTest(startSampleWorld);
const emptyTest = worldTest(startWorld);
test.use({ viewport: { width: 1440, height: 900 } });
emptyTest.use({ viewport: { width: 1440, height: 900 } });

const PAGES: RailPage[] = ["故事线", "大纲", "时间轴", "时序图", "设定卡", "参考资料"];

test("默认主题：九页 + 设置每一类 + 书架，字和记号对背后的底都到 3:1", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect(railItem(page, "正文")).toBeVisible();
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "default");
  // 「今日 +N」（CHAPTERSTATE 第 2 节）今天没动过这本书不画：先写几个字让它露出来，再量这一页（CONTROL 12-23：没动过的书量不到它）。
  const editor = page.getByRole("textbox", { name: "章节正文" });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("夜深。");
  await expect(page.locator("[data-today-words]")).toBeVisible({ timeout: 15_000 });

  const seen: Seen = { svg: 0 };
  const failures: Failure[] = [...(await failuresOn(page, "正文", { seen }))];
  for (const label of PAGES) {
    await railItem(page, label).click();
    await expect(railItem(page, label)).toHaveAttribute("aria-current", "page");
    failures.push(...(await failuresOn(page, label, { seen })));
  }
  await openBookHistory(page);
  failures.push(...(await failuresOn(page, "历史", { seen })));

  await clickRailPage(page, "设置");
  const nav = page.getByRole("navigation", { name: "设置分类" });
  await expect(nav).toBeVisible();
  const labels = await nav.getByRole("button").evaluateAll((all) => all.map((one) => (one.textContent ?? "").trim()));
  expect(labels.length, "设置分类一类都没有").toBeGreaterThan(0);
  for (const [index, label] of labels.entries()) {
    await nav.getByRole("button").nth(index).click();
    await expect(nav.getByRole("button").nth(index)).toHaveAttribute("aria-current", "page");
    failures.push(...(await failuresOn(page, `设置 · ${label}`, { seen })));
  }

  await page.getByRole("button", { name: "回到书架", exact: true }).click();
  await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();
  failures.push(...(await failuresOn(page, "书架", { seen })));

  // SVG 那一支在量（CONTRAST3 探针在这几页上量到 549 个）：没了这个数就是 0。
  expect(seen.svg, "九页 + 设置 + 书架上一个 SVG 图标都没量到几个").toBeGreaterThanOrEqual(400);
  expect(failures, report(failures)).toEqual([]);
});

/** 直接打后端（同 e2e history-filter-item）：存一版、改字、建卡。 */
async function call(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}

/** 先压着某一类请求不回，等 `release()` 再放（量「加载中」那一下）。 */
async function hold(page: Page, url: RegExp): Promise<() => void> {
  let release: () => void = () => undefined;
  const held = new Promise<void>((done) => (release = done));
  await page.route(url, async (route) => {
    if (route.request().method() === "GET") await held;
    await route.continue();
  });
  return release;
}

emptyTest("默认主题：空书引导页（三件事、「＋ 新建故事线」和它的占位字），字和记号都到 3:1", async ({ page }) => {
  await page.goto("/");
  const onboarding = page.getByTestId("empty-onboarding");
  await expect(onboarding).toBeVisible();
  const failures = await failuresOn(page, "引导页");
  // 占位字只在这一块量（九页上别的占位字是 CONTRAST3 的事）。
  const holders = await sampleText(page, { only: "[data-testid='empty-onboarding']", placeholders: true, skip: EXEMPT });
  expect(holders.filter((one) => one.key.endsWith("::placeholder")).length, "引导页的占位字没量到").toBeGreaterThan(0);
  failures.push(...holders.filter((one) => one.ratio < 3 - 0.005).map((one) => ({ where: "引导页 · 占位字", text: one.text, ratio: one.ratio, fg: one.fg, bg: one.bg })));
  expect(failures, report(failures)).toEqual([]);
});

test("默认主题：全书历史比较、单项历史几种样子、故事线拖到半路的影子、AI 提议新卡的预览，字和记号都到 3:1", async ({ page, world }) => {
  test.setTimeout(120_000);
  // 有改动可比：c1 前面一大段没动（逐字对照里省掉的那一段）、后面加了一句；k1 的说明改了。存版之后再建一张卡（不在任何版本里）。
  const work = (await call(world, "GET", "/work")) as { chapters: { id: string; text: string }[] };
  const c1 = work.chapters.find((one) => one.id === "c1")!.text;
  const long = "巡夜司的灯一盏一盏亮起来，沈砚沿着廊下走过去。".repeat(12);
  await call(world, "PUT", "/chapters/c1/text", { text: `${long}${c1}` });
  await call(world, "POST", "/history", { label: "早上" });
  await call(world, "PUT", "/chapters/c1/text", { text: `${long}${c1}他推开门。` });
  await call(world, "PUT", "/cards/concept/k1/text", { timePointId: null, text: "改过的说明。" });
  const fresh = "01M5HS0000000000000000NEW1";
  await call(world, "POST", "/concepts", { id: fresh, title: "新来的人", type: "人物", description: "刚建的卡。" });
  await page.goto("/");
  await expect(railItem(page, "正文")).toBeVisible();
  await openBookHistory(page);
  const rows = page.locator("[data-change-row]");
  await expect(rows.first()).toBeVisible();
  for (let i = 0; i < Math.min(await rows.count(), 3); i += 1) await rows.nth(i).click();
  await expect(page.locator("[data-entry-diff]").first()).toBeVisible();
  const failures = await failuresOn(page, "全书历史 · 和最近的版本比");
  // 历史行那颗折叠小三角是 SVG 画的（`ChangeSection.tsx`，改前 2.20）：只量字的时候量不到。上面那一遍量了它；这里另数一遍，SVG 那一支没了这一条红。
  const carets = (await sampleText(page, { only: "[data-change-row] [data-caret]", skip: EXEMPT, svg: true })).filter((one) => one.svg === true);
  expect(carets.length, "历史行的折叠小三角一个都没量到").toBeGreaterThan(0);

  await page.locator('[aria-label="全书或单项"]').getByText("单项", { exact: true }).click();
  await expect(page.locator("[data-item-none]")).toBeVisible();
  failures.push(...(await failuresOn(page, "单项历史 · 没选")));
  const releaseItem = await hold(page, /\/api\/history\/item\?/);
  await page.locator('[data-history-item="chapter:c1"]').click();
  await expect(page.getByText("正在加载…")).toBeVisible();
  failures.push(...(await failuresOn(page, "单项历史 · 加载中")));
  releaseItem();
  await expect(page.locator("[data-item-card]").first()).toBeVisible();
  failures.push(...(await failuresOn(page, "单项历史 · 有版本")));
  await page.getByRole("button", { name: "设定卡", exact: true }).click();
  await page.locator(`[data-world-list] [data-setting-row="${fresh}"]`).click();
  await page.locator(`[data-card-history="${fresh}"]`).click();
  await expect(page.locator("[data-item-history-empty]")).toBeVisible();
  failures.push(...(await failuresOn(page, "单项历史 · 没进过版本的新卡")));

  // 故事线拖到半路：按住拖动把手、挪过起步那一点（落点标签出来），再往下挪。影子是 pointer-events-none（elementsFromPoint 不认它，量法会当成被盖住、
  // 不量）：量之前临时让它接指针（光标不在影子上），量完放下。
  await railItem(page, "故事线").click();
  await expect(railItem(page, "故事线")).toHaveAttribute("aria-current", "page");
  const handle = (await page.locator('[data-drag-handle="n3"]').first().boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 12, { steps: 3 });
  await expect(page.locator("[data-drop-label]").first()).toBeVisible();
  await page.mouse.move(handle.x + handle.width / 2 + 10, handle.y + handle.height / 2 + 120, { steps: 8 });
  const ghosts = await page.evaluate(() => {
    const found = [...document.querySelectorAll<HTMLElement>("body > div[aria-hidden='true'].pointer-events-none.fixed")];
    for (const el of found) el.style.pointerEvents = "auto";
    return found.length;
  });
  expect(ghosts, "拖动影子没出来").toBe(1);
  // 光标停在哪一行，那一行指上去才出来的删除 × 就出来：CONTRAST3 换过色了，一起量（~~`skipAlso: "[data-outline-remove]"`~~）。
  const ghostFailures = await failuresOn(page, "故事线 · 拖到半路", { keepPointer: true });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  failures.push(...ghostFailures);

  // AI 提议新设定卡：中间那一栏画着那张还没有的卡（「登场时间」「退场时间」）。~~只量那张卡~~——协作栏那一轮 CONTRAST3 换过色了，整页一起量（轮抬头、页签、
  // ↗、提议列表那几行）。放在最后：那一轮点开以后协作栏一直开着它。
  await proposeToolRounds(world, {
    threadId: "e2e-contrast-new-card",
    chapterId: "c3",
    rounds: [[{ tool: "propose_card", args: { action: "add", id: null, at: null, title: "新来的人物", card_type: "人物", description: "新添的一张。", exists_from: null, exists_until: null, rationale: "新添的卡" } }]],
  });
  const sidebar = await openRound(page);
  await card(sidebar, "card.add").click();
  await expect(page.locator("[data-world-main] [data-proposed-card]")).toContainText("新来的人物");
  failures.push(...(await failuresOn(page, "提议新卡的预览")));

  expect(failures, report(failures)).toEqual([]);
});

test("默认主题：设置里人设加载中 / 新建人设、技能读着 / 展开、写作守则适用范围、外观自定义、模型新建档案 / 存好一档、书架上的设置框，字和记号都到 3:1", async ({ page, world }) => {
  test.setTimeout(120_000);
  const releasePersonas = await hold(page, /\/api\/settings\/personas$/);
  const releaseSkill = await hold(page, /\/api\/skills\/[^/?]+$/);
  // 外部技能：一个只有抬头的（「（没有正文）」「文件夹里没有别的文件。」），一个带正文、带别的文件的（「文件夹里还有：」）。
  const listed = (await (await page.request.get(`${world.baseURL}/api/skills`)).json()) as { root: string };
  await mkdir(resolve(listed.root, "bare-skill"), { recursive: true });
  await writeFile(resolve(listed.root, "bare-skill", "SKILL.md"), "---\nname: 只有抬头\ndescription: 没有正文。\n---\n");
  await mkdir(resolve(listed.root, "full-skill"), { recursive: true });
  await writeFile(resolve(listed.root, "full-skill", "SKILL.md"), "---\nname: 带文件\ndescription: 带一个别的文件。\n---\n照着做。\n");
  await writeFile(resolve(listed.root, "full-skill", "notes.md"), "备注\n");
  await page.goto("/");
  await expect(railItem(page, "正文")).toBeVisible();
  await clickRailPage(page, "设置");
  const nav = page.getByRole("navigation", { name: "设置分类" });
  await nav.getByRole("button", { name: "智能体人设", exact: true }).click();
  await expect(page.getByText("正在读取…")).toBeVisible();
  const failures = await failuresOn(page, "设置 · 人设加载中");
  releasePersonas();
  await page.locator("[data-persona-new]").click();
  await expect(page.locator("[data-persona-form='new']")).toBeVisible();
  failures.push(...(await failuresOn(page, "设置 · 新建人设")));
  // 作品文件夹被环境变量顶着（只读、底下一句说明）：真回包只把「谁赢了」改成 env——环境变量设了的时候后端回的就是这个值。
  await page.route(/\/api\/settings\/works-root$/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: { ...body, source: "env" } });
  });
  await nav.getByRole("button", { name: "作品文件夹", exact: true }).click();
  await expect(page.locator("input[readonly]").first()).toBeVisible();
  failures.push(...(await failuresOn(page, "设置 · 作品文件夹（环境变量顶着）")));

  await nav.getByRole("button", { name: "技能", exact: true }).click();
  await page.getByRole("button", { name: "重新读取", exact: true }).click();
  await page.getByText("外部技能", { exact: true }).click();
  await page.locator('[data-skill="bare-skill"] button[aria-expanded]').click();
  await expect(page.getByText("正在读…")).toBeVisible();
  failures.push(...(await failuresOn(page, "设置 · 技能读着")));
  releaseSkill();
  await expect(page.getByText("（没有正文）")).toBeVisible();
  failures.push(...(await failuresOn(page, "设置 · 技能展开（没正文）")));
  await page.locator('[data-skill="full-skill"] button[aria-expanded]').click();
  await expect(page.locator("[data-skill-files]")).toBeVisible();
  failures.push(...(await failuresOn(page, "设置 · 技能展开（带文件）")));

  await nav.getByRole("button", { name: /写作守则/ }).click();
  await page.getByRole("button", { name: "＋ 新增一条", exact: true }).click();
  await page.getByLabel("新的写作守则").fill("对话多一点。");
  await page.getByRole("button", { name: /^添加/ }).last().click();
  await expect(page.locator("[data-rule-row]").first()).toBeVisible();
  failures.push(...(await failuresOn(page, "设置 · 写作守则一条")));

  await nav.getByRole("button", { name: "外观", exact: true }).click();
  await page.locator('[data-theme-card="custom"]').click();
  await expect(page.locator("[data-theme-custom]")).toBeVisible();
  failures.push(...(await failuresOn(page, "设置 · 外观自定义")));
  // 量完换回默认：后面几样量的是默认主题。
  await page.locator('[data-theme-card="default"]').click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "default");

  await nav.getByRole("button", { name: "模型", exact: true }).click();
  await page.getByRole("button", { name: "新建档案", exact: true }).click();
  await expect(page.getByLabel("Base URL")).toBeVisible();
  failures.push(...(await failuresOn(page, "设置 · 模型新建档案")));
  await page.getByLabel("Base URL").fill("http://127.0.0.1:9/v1");
  await page.getByLabel("API key").fill("sk-contrast");
  await page.getByLabel("手动添加模型名").fill("contrast-model");
  await page.getByRole("button", { name: /添加/ }).first().click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("已保存。")).toBeVisible();
  failures.push(...(await failuresOn(page, "设置 · 模型存好一档")));
  // 上下文窗口那一栏在下面：滚到它，每个模型底下那句来源才在窗口里。
  await page.locator("[data-context-window]").first().scrollIntoViewIfNeeded();
  failures.push(...(await failuresOn(page, "设置 · 模型存好一档（上下文窗口）")));

  await page.getByRole("button", { name: "回到书架", exact: true }).click();
  await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();
  await page.getByRole("button", { name: /^设置$/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "模型", exact: true }).click();
  await expect(dialog.locator("[data-index-layer-section]")).toBeVisible();
  failures.push(...(await failuresOn(page, "书架 · 设置框 · 模型")));
  expect(failures, report(failures)).toEqual([]);
});

test("默认主题：平时透明、指到那一行才显的删除「×」（正文章树、故事线、时间轴、设定卡、参考资料），指到那一行时到 3:1", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect(railItem(page, "正文")).toBeVisible();
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  // 每一页点名那几颗（CONTRAST3 探针在九页上找出来的全部「指到才显」、不到 3:1 的那几处）。
  const failures: Failure[] = [];
  for (const selector of ['[aria-label="删除「卷一 · 青绫」"]', '[aria-label="删除「第1章 入司」"]', "[data-beat-delete]"]) {
    failures.push(...(await revealAndMeasure(page, "正文", selector)));
  }
  await railItem(page, "故事线").click();
  await expect(railItem(page, "故事线")).toHaveAttribute("aria-current", "page");
  for (const selector of ['[data-outline-remove="n1"]', '[data-rail-line-actions] [aria-label="删除「主线」"]', '[aria-label="删除故事线「主线」"]']) {
    failures.push(...(await revealAndMeasure(page, "故事线", selector)));
  }
  await railItem(page, "时间轴").click();
  await expect(railItem(page, "时间轴")).toHaveAttribute("aria-current", "page");
  failures.push(...(await revealAndMeasure(page, "时间轴", '[data-time-remove="sf1"]')));
  await railItem(page, "设定卡").click();
  await expect(railItem(page, "设定卡")).toHaveAttribute("aria-current", "page");
  failures.push(...(await revealAndMeasure(page, "设定卡", '[data-row-actions] [aria-label="删除 北衙"]')));
  await railItem(page, "参考资料").click();
  await expect(railItem(page, "参考资料")).toHaveAttribute("aria-current", "page");
  failures.push(...(await revealAndMeasure(page, "参考资料", '[data-row-actions] [aria-label="删除 唐代巡夜职掌摘录"]')));
  expect(failures, report(failures)).toEqual([]);
});
