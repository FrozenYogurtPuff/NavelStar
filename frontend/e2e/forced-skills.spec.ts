import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { disposeAllWorlds, startEchoWorld, startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";

/**
 * 协作栏「上下文」里点名本轮直接带上的技能（作者 10-10：「在上下文中加一个可以选择本轮强制注入某个技能的入口……」）。
 *
 * 10-10 作者几句改了摆法：技能「像其他部分一样」——摊开时是「写作守则」下面那一块「技能」，块底下 ~~一颗「＋ 添加技能」~~ 两颗「＋ 添加内置
 * 技能」「＋ 添加外部技能」（10-11）、点开是全局框（这一份只用内置的；两颗、外部框在 `skills-builtin-external.spec.ts`）；
 * 收着时摘要里一行「技能（N 条）：…」，排在「写作守则」那一行下面。第二条用例（样例书）走这一套，截图 `.tmp/be-skills-in-context/`。
 *
 * 真后端、真空包，模型换成回声模型（`backend/e2e_fixture.py` 的 `echo-server`）：它读后端真拼给模型的那一段，点名的技能正文到了，
 * 答话里就多一句「（读到技能正文：卷纲规划、审稿）」——浏览器里看见这一句，说明选的、发的、后端拼进去的是同一条链。没有 `page.route`。
 *
 * 选两项内置技能 → 发 → 回答里读到了这两项、「过程」第一步「带上技能「卷纲规划」、「审稿」」、选中的清空、后端记录里有这两项；再发一轮
 * 不选 → 回答里没有那一句、记录里是空的。截图 `.tmp/forced-skills/`。
 *
 * 内置技能放在本次的临时目录里（`world.builtinSkills`，`NAVELSTAR_BUILTIN_SKILLS`），不碰仓库的 `backend/builtin_skills`。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startEchoWorld();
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/forced-skills");
const LAYOUT_SHOTS = resolve(HERE, "../../.tmp/be-skills-in-context");

const Q1 = "帮我排一下第一卷。";
const Q2 = "接着说说第二幕。";

function putBuiltin(world: World, folder: string, name: string, description: string, body: string) {
  const dir = join(world.builtinSkills, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`, "utf-8");
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
/** 「上下文」那张卡：作者 11-14（单子 order-collab-layout-abcf · B） 起收着时不画，摊开才有。 */
const contextCard = (page: Page): Locator => page.getByRole("dialog", { name: "上下文" });
/** 输入框上面那一排标签里「共 N 项」那一枚：摊开 / 收回整张卡（~~卡抬头那一行~~）。 */
const chipRow = (page: Page): Locator => page.locator("[data-context-chips]");
const toggleOf = (page: Page): Locator => chipRow(page).getByRole("button", { name: /^上下文 · 共 \d+ 项$/ });
/** 摊开时技能那一块。 */
const block = (page: Page): Locator => contextCard(page).locator("[data-forced-skills]");
const regionOf = (page: Page, name: string): Locator => contextCard(page).getByRole("region", { name, exact: true });
const picker = (page: Page): Locator => page.getByRole("dialog", { name: "添加内置技能" });

/**
 * 开 / 关上下文弹窗。开：点「共 N 项」那一枚；关：弹窗右上角「关闭上下文」——弹窗盖在整页上（第二期 2d，`aria-modal`、底下一层遮罩），开着时那一枚在遮罩
 * 底下点不到（~~再点那一枚收回~~）。弹窗开着时也点不到「发送」、对话里的东西：发之前、去点对话之前先关。
 */
async function setOpen(page: Page, open: boolean): Promise<void> {
  if ((await toggleOf(page).getAttribute("aria-expanded")) !== String(open)) {
    if (open) await toggleOf(page).click();
    else await contextCard(page).getByRole("button", { name: "关闭上下文", exact: true }).click();
  }
  await expect(toggleOf(page)).toHaveAttribute("aria-expanded", String(open));
}

const addButton = (page: Page): Locator => block(page).getByRole("button", { name: "＋ 添加内置技能", exact: true });

/** 技能那一块底下的「＋ 添加内置技能」→ 全局框 → 点一项（框随即关上）。 */
async function addSkill(page: Page, id: string): Promise<void> {
  await addButton(page).click();
  await picker(page).locator(`button[data-row-id="${id}"]`).click();
  await expect(picker(page)).toHaveCount(0);
}

async function shoot(target: Locator, page: Page, name: string, dir: string = SHOTS): Promise<void> {
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(dir, name), animations: "disabled" });
}

type StoredRound = { userMessage: string; forcedSkills: { id: string; name: string }[] };

/**
 * 库里存下的那几轮。一轮存进库是在它收尾那一下（后端 `on_complete`），屏幕上那一句、「过程」那一步都比它早：调用处用 `expect.poll` 等到那几轮都在。
 * 这条对话还没存下来时回空的（`expect.poll` 里抛错不重试、当场红）；不止一条对话是真错，照旧当场红。
 */
async function storedRounds(world: World): Promise<StoredRound[]> {
  const threads = (await (await fetch(`${world.backendBase}/agent/threads`)).json()) as { threadId: string }[];
  if (threads.length === 0) return [];
  expect(threads).toHaveLength(1);
  const thread = (await (await fetch(`${world.backendBase}/agent/threads/${encodeURIComponent(threads[0].threadId)}`)).json()) as {
    rounds: StoredRound[];
  };
  return thread.rounds;
}

test("选两项内置技能发一轮：模型读到正文、「过程」第一步写出来、选中的清空、记录里有；再发一轮不选就没有", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  putBuiltin(world, "卷纲规划", "卷纲规划", "规划一卷的主线、分幕和节奏时用。", "先定这一卷的主线冲突，再排三幕。");
  putBuiltin(world, "审稿", "审稿", "审读一章的节奏、人设和伏笔时用。", "逐段看节奏和人设有没有走样。");
  await page.goto("/");
  await expect(page.getByText("这个作品还没有任何卷章")).toBeVisible();
  await sidebar(page).getByRole("button", { name: "＋ 新对话" }).click();
  const box = page.getByRole("textbox", { name: "对这本书说点什么" });
  await expect(box).toBeVisible();

  // —— 摊开「上下文」：技能那一块，空着 ——
  await setOpen(page, true);
  await expect(block(page)).toHaveAttribute("aria-label", "技能");
  await expect(block(page)).toContainText("这一区暂时没有内容");
  await expect(block(page).locator("[data-forced-skill]")).toHaveCount(0);
  await shoot(block(page), page, "1-block-empty.png");

  // —— 全局框：两项内置技能，名字 + 说明 ——
  await addButton(page).click();
  await expect(picker(page).locator("button[data-row-id]")).toHaveCount(2);
  await expect(picker(page).locator('button[data-row-id="卷纲规划"]')).toContainText("规划一卷的主线、分幕和节奏时用。");
  await shoot(picker(page), page, "2-picker.png");
  await page.keyboard.press("Escape");
  await addSkill(page, "卷纲规划");
  await addSkill(page, "审稿");
  await expect(block(page).locator("[data-forced-skill]")).toHaveText(["卷纲规划×", "审稿×"]);
  await shoot(block(page), page, "3-block-two-picked.png");

  // —— 发：模型读到了这两项正文；选中的清空 ——
  await setOpen(page, false);
  const sent = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/agent/chat"));
  await box.fill(Q1);
  await page.getByRole("button", { name: "发送" }).click();
  expect((await sent).postDataJSON().forwardedProps.forcedSkillIds).toEqual(["卷纲规划", "审稿"]);
  await expect(sidebar(page).getByText(`收到：${Q1}（这一轮钉在整本书上）（读到技能正文：卷纲规划、审稿）`)).toBeVisible();
  await setOpen(page, true);
  await expect(block(page).locator("[data-forced-skill]")).toHaveCount(0);
  await setOpen(page, false);

  // —— 「过程」第一步 ——
  const first = sidebar(page).locator("article[data-round-index]").filter({ hasText: Q1 });
  await first.getByRole("tab", { name: /^过程 · / }).click();
  await expect(first.locator("li[data-step-kind]").first()).toHaveAttribute("data-step-kind", "skills");
  await expect(first.locator("[data-step-forced-skills]")).toHaveText("带上技能「卷纲规划」、「审稿」");
  await shoot(first, page, "4-process-step.png");
  await expect.poll(async () => (await storedRounds(world)).map((one) => one.forcedSkills), { timeout: 15_000 }).toEqual([
    [
      { id: "卷纲规划", name: "卷纲规划" },
      { id: "审稿", name: "审稿" },
    ],
  ]);

  // —— 再发一轮，不选：没有那一句，记录里是空的，「过程」里没有那一步 ——
  await box.fill(Q2);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText(`收到：${Q2}（这一轮钉在整本书上）`, { exact: true })).toBeVisible();
  const second = sidebar(page).locator("article[data-round-index]").filter({ hasText: Q2 });
  await expect(second.locator("[data-step-forced-skills]")).toHaveCount(0);
  await expect.poll(async () => (await storedRounds(world)).map((one) => one.forcedSkills), { timeout: 15_000 }).toEqual([
    [
      { id: "卷纲规划", name: "卷纲规划" },
      { id: "审稿", name: "审稿" },
    ],
    [],
  ]);

  // —— 刷新、从目录点回这一条：从库里读回来，第一轮的「过程」第一步照样在 ——
  await page.reload();
  const entry = sidebar(page).getByRole("button", { name: new RegExp(Q1) });
  // 刷新以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), entry);
  await expect(sidebar(page).getByText(`收到：${Q2}（这一轮钉在整本书上）`, { exact: true })).toBeVisible();
  const reread = sidebar(page).locator("article[data-round-index]").filter({ hasText: Q1 });
  await reread.getByRole("tab", { name: /^过程 · / }).click();
  await expect(reread.locator("[data-step-forced-skills]")).toHaveText("带上技能「卷纲规划」、「审稿」");
});

/* ------------------------------------------------------------------------------------------------------------------------------ */

/** 样例书：别的区都有东西，「技能」那一块挨着「写作守则」才看得出摆在哪。 */
let sample: World | null = null;

test.afterAll(async () => {
  sample = null;
  await disposeAllWorlds();
});

test("技能像其他部分一样：摊开时在「写作守则」下面一块、块底下「＋ 添加内置技能」开全局框；满 3 项点不动；收着时摘要一行在守则那一行下面", async ({ page }) => {
  sample = await startSampleWorld();
  await mkdir(LAYOUT_SHOTS, { recursive: true });
  for (const [folder, description] of [
    ["卷纲规划", "规划一卷的主线、分幕和节奏时用。"],
    ["审稿", "审读一章的节奏、人设和伏笔时用。"],
    ["人设", "设计、打磨角色或做人物卡时用。"],
    ["感情线", "规划或推进感情线时用。"],
  ] as const) {
    putBuiltin(sample, folder, folder, description, `${folder}的正文。`);
  }
  // 一条写作守则：收着时摘要里有「写作守则」那一行，才问得出技能那一行是不是紧跟在它下面。走真写入端点。
  const ruled = await page.request.post(`${sample.baseURL}/api/writing-rules`, { data: { text: "对白少用感叹号" } });
  expect(ruled.ok()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(sample.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  // 卡挂在正在说的那一条里（目录上没有）：停在目录上就先进一条。~~等卡自己出现~~——作者 11-14（单子 order-collab-layout-abcf · B） 起卡默认收着、不画，认那一片。
  if (!(await sidebar(page).locator('[data-collab-view="live"]').isVisible())) {
    const current = sidebar(page).locator('[data-collab-scroll="index"] button[aria-current="true"]');
    if ((await current.count()) > 0) await current.first().click();
    else await sidebar(page).getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  await expect(sidebar(page).locator('[data-collab-view="live"]')).toBeVisible();
  await expect(toggleOf(page)).toBeVisible();
  const countNow = async () => Number(/共 (\d+) 项/.exec((await toggleOf(page).textContent()) ?? "")?.[1] ?? NaN);
  const before = await countNow();

  // —— 摊开：「技能」那一块是「写作守则」的下一个兄弟（同一个容器，不在抬头下面）；「＋ 添加内置技能」在它里面，「计划」那一排照旧四颗 ——
  await setOpen(page, true);
  expect(
    await block(page).evaluate((node) => ({
      previous: node.previousElementSibling?.getAttribute("aria-label") ?? null,
      underHeader: node.parentElement === node.closest("[data-next-round]"),
      heading: node.firstElementChild?.firstElementChild?.textContent ?? null,
    })),
  ).toEqual({ previous: "写作守则", underHeader: false, heading: "技能" });
  await expect(addButton(page)).toBeVisible();
  await expect(regionOf(page, "计划").getByRole("button", { name: /^＋ 添加/ })).toHaveText([
    "＋ 添加计划节点",
    "＋ 添加大纲",
    "＋ 添加故事线",
    "＋ 添加时间点",
  ]);
  // 块头、块底下那一颗和别的区量出来一样（同一个 `SectionHeading` / `AddButton`）。
  const looksOf = (region: Locator) =>
    region.evaluate((node) => {
      const heading = node.firstElementChild?.firstElementChild as HTMLElement;
      const add = node.querySelector<HTMLElement>('button[aria-label^="＋"]')!;
      const pick = (element: HTMLElement) => {
        const style = getComputedStyle(element);
        return { size: style.fontSize, weight: style.fontWeight, color: style.color, spacing: style.letterSpacing };
      };
      return { heading: pick(heading), add: pick(add), gap: getComputedStyle(node).marginBottom };
    });
  expect(await looksOf(block(page))).toEqual(await looksOf(regionOf(page, "关联参考资料")));

  // —— 全局框：抬头「添加内置技能」、能搜、每行名字 + 说明；点一项带上、框关 ——
  await addButton(page).click();
  await expect(picker(page).locator("button[data-row-id]")).toHaveCount(4);
  await expect(picker(page).getByRole("textbox", { name: "添加内置技能搜索" })).toHaveAttribute("placeholder", "搜索内置技能…");
  await expect(picker(page).locator('button[data-row-id="人设"]')).toContainText("设计、打磨角色或做人物卡时用。");
  await shoot(picker(page), page, "1-picker.png", LAYOUT_SHOTS);
  await picker(page).getByRole("textbox", { name: "添加内置技能搜索" }).fill("审");
  await expect(picker(page).locator("button[data-row-id]")).toHaveCount(1);
  await picker(page).locator('button[data-row-id="审稿"]').click();
  await expect(picker(page)).toHaveCount(0);
  await expect(block(page).locator("[data-forced-skill]")).toHaveText(["审稿×"]);

  // —— 满 3 项：其余点不动「一轮最多带 3 项」，已带上的「已经带上了」 ——
  await addSkill(page, "卷纲规划");
  await addSkill(page, "人设");
  await expect(block(page).locator("[data-forced-skill]")).toHaveText(["审稿×", "卷纲规划×", "人设×"]);
  await addButton(page).click();
  await expect(picker(page).getByRole("button", { name: "选择 感情线 · 一轮最多带 3 项", exact: true })).toBeDisabled();
  await expect(picker(page).getByRole("button", { name: "选择 审稿 · 已经带上了", exact: true })).toBeDisabled();
  await shoot(picker(page), page, "2-picker-full.png", LAYOUT_SHOTS);
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);

  // —— 小签 × 拿掉一项：摊开（点了两项）——
  await block(page).getByRole("button", { name: "这一轮不带技能「人设」" }).click();
  await expect(block(page).locator("[data-forced-skill]")).toHaveText(["审稿×", "卷纲规划×"]);
  // 截弹窗（第二期 2d，~~协作栏里那一格 `data-collab-scroll="context"`~~：上下文那一格拿掉了）；弹窗里比它高的在弹窗里滚，先把技能那一块滚进来。
  await block(page).scrollIntoViewIfNeeded();
  await shoot(contextCard(page), page, "3-expanded-two.png", LAYOUT_SHOTS);

  // —— 收着：标签那一排多一枚「技能 2」，紧跟在「写作守则」那一枚后面；卡不在（没有添加技能那两颗）；N 多 2 ——
  // ~~摘要里「技能（2 条）：审稿、卷纲规划」紧跟在「写作守则」那一行下面、表题加重~~——作者 11-14（单子 order-collab-layout-abcf · B） 起收着时是标签。
  await setOpen(page, false);
  await expect(contextCard(page)).toHaveCount(0);
  const chip = chipRow(page).locator('[data-context-chip="skills"]');
  await expect(chip).toHaveText("技能2");
  // 前一枚（~~紧挨着的那个元素~~：第二期 2d 一行里各枚之间隔着「·」那一小段）。
  expect(
    await chip.evaluate((node) => {
      let at = node.previousElementSibling;
      while (at !== null && !at.hasAttribute("data-context-chip")) at = at.previousElementSibling;
      return at?.getAttribute("data-context-chip") ?? null;
    }),
  ).toBe("rule");
  await expect(page.getByRole("button", { name: /^＋ 添加.*技能$/ })).toHaveCount(0);
  await expect(block(page)).toHaveCount(0);
  expect(await countNow()).toBe(before + 2);
  await shoot(chipRow(page), page, "4-collapsed-two.png", LAYOUT_SHOTS);

  // —— 点技能那一枚：摊开，技能那一块在 ——
  await chip.click();
  await expect(toggleOf(page)).toHaveAttribute("aria-expanded", "true");
  await expect(block(page).locator("[data-forced-skill]")).toHaveText(["审稿×", "卷纲规划×"]);
});
