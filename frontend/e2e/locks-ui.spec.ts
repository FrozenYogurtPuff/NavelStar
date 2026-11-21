import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeTextRounds, startDecideWorld, startSampleWorld, type World } from "./lib/world";
import { openChapterInTree, railItem } from "./lib/nav";

/**
 * 锁定（作者 10-21：「可以对卷、章节、节拍落锁，可以对故事计划落锁，可以对时间轴落锁，可以对卡片整体或某个版本落锁，可以对参考资料落锁。落锁后ai工具
 * 将在这些内容上面只读……」）的界面，在真后端、真浏览器上走一遍，不拦网络（README 第 1 条）。
 *
 * 样书（《巡夜录》，`backend.seed --sample`）：卷一 v1 里 c1–c6，第 3 章「青绫纸」c3 三个节拍 b4 雨停 / b5 未拆的信 / b6 南市火光；故事线 l1「主线」底下
 * n1 → n2 → n7；时间轴分组 sf3「青绫案发」底下 t3 / t4 / t5；设定卡 k1「沈砚」两版（最初那一版、t3 那一版）；参考资料 m1、m2。
 *
 * 每颗锁带 `data-lock-target`（`lockKey`）和 `data-lock`（没锁 none / 自己锁着 own / 继承来的 inherited / 部分锁定 partial）。点一下谁加谁减是后端算的
 * （`POST /locks/toggle`），所以「点完的样子」既问屏幕、也问后端那一份显式锁（`GET /work` 的 `locks`），刷新之后再问一遍屏幕。
 */

type Worlds = { world: World };

const sampleTest = base.extend<Worlds>({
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

const decideTest = base.extend<Worlds>({
  world: async ({}, use) => {
    const world = await startDecideWorld();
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

sampleTest.use({ viewport: { width: 1440, height: 900 } });
decideTest.use({ viewport: { width: 1440, height: 900 } });

type WorkRow = {
  locks: { kind: string; id: string; versionKey: string | null }[];
  chapters: { id: string; text: string }[];
};

async function work(world: World): Promise<WorkRow> {
  const response = await fetch(`${world.backendBase}/work`);
  expect(response.ok).toBe(true);
  return (await response.json()) as WorkRow;
}

/** 后端那一份显式锁，写成 `lockKey`、排好。 */
async function explicitLocks(world: World): Promise<string[]> {
  const { locks } = await work(world);
  return locks.map((ref) => (ref.versionKey ? `${ref.kind}:${ref.id}:${ref.versionKey}` : `${ref.kind}:${ref.id}`)).sort();
}

async function chapterText(world: World, id: string): Promise<string> {
  const found = (await work(world)).chapters.find((chapter) => chapter.id === id);
  if (found === undefined) throw new Error(`样书里没有 ${id}`);
  return found.text;
}

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/fe-locks-ui");

/** 截一张给人看的图（报告里引），鼠标先挪开，免得悬停把没锁的那几颗也显出来。 */
async function shoot(target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const lockOf = (scope: Page | Locator, key: string): Locator => scope.locator(`[data-lock-target="${key}"]`);

/** 一颗锁此刻的样子、按下没有。 */
async function expectLock(scope: Page | Locator, key: string, look: "none" | "own" | "inherited" | "partial") {
  const button = lockOf(scope, key);
  await expect(button, `${key} 应该是 ${look}`).toHaveAttribute("data-lock", look, { timeout: 10_000 });
  await expect(button).toHaveAttribute("aria-pressed", look === "own" || look === "inherited" ? "true" : "false");
}

/** 点一下锁，等这一下落定（在途那一格清掉）。 */
async function clickLock(scope: Page | Locator, key: string) {
  const button = lockOf(scope, key);
  await button.click();
  await expect(button).not.toHaveAttribute("aria-busy", "true", { timeout: 10_000 });
}

/** 创作页、第 3 章「青绫纸」，节拍展开着。 */
async function openChapter3(page: Page) {
  await railItem(page, "正文").click();
  // 刷新以后标签页摆回的就是第 3 章：已经在这一章就不点（点当前章那一行是收起节拍，`openChapterInTree`）。
  await openChapterInTree(page, "青绫纸");
  await expect(page.locator('[data-beat-row="b4"]')).toBeVisible();
}

sampleTest("作者那句话：锁一章 → 节拍都显示继承锁 → 点其中一个节拍 → 章不锁、其余节拍是自己的锁、那个节拍没锁 → 刷新还是这样", async ({ page, world }) => {
  sampleTest.setTimeout(90_000);
  await page.goto("/");
  await openChapter3(page);
  await expectLock(page, "chapter:c3", "none");

  await clickLock(page, "chapter:c3");
  await expectLock(page, "chapter:c3", "own");
  for (const beat of ["b4", "b5", "b6"]) await expectLock(page, `beat:${beat}`, "inherited");
  await expect(lockOf(page, "beat:b5")).toHaveAttribute("title", /^随第3章「青绫纸」锁定/);
  await expect(lockOf(page, "beat:b5")).toHaveAttribute("aria-label", "解锁这个节拍（同一章里其余节拍保持锁定）");
  expect(await explicitLocks(world)).toEqual(["chapter:c3"]);

  await clickLock(page, "beat:b5");
  const after = async () => {
    await expectLock(page, "chapter:c3", "partial");
    await expectLock(page, "beat:b4", "own");
    await expectLock(page, "beat:b5", "none");
    await expectLock(page, "beat:b6", "own");
  };
  await after();
  expect(await explicitLocks(world)).toEqual(["beat:b4", "beat:b6"]);
  await shoot(page.locator('[data-chapter-block="c3"]'), "tree-chapter-partial.png");

  await page.reload();
  await openChapter3(page);
  await after();
});

sampleTest("三层：锁卷 → 点某章的某个节拍 → 卷、章都不锁，同卷别的章、同章别的节拍各自锁上 → 刷新还是这样", async ({ page, world }) => {
  sampleTest.setTimeout(90_000);
  await page.goto("/");
  await openChapter3(page);
  await clickLock(page, "volume:v1");
  await expectLock(page, "volume:v1", "own");
  await expectLock(page, "chapter:c1", "inherited");
  await expectLock(page, "beat:b5", "inherited");
  await expect(lockOf(page, "beat:b5")).toHaveAttribute("title", /^随卷「卷一 · 青绫」锁定/);

  await clickLock(page, "beat:b5");
  const after = async () => {
    await expectLock(page, "volume:v1", "partial");
    await expectLock(page, "chapter:c3", "partial");
    for (const chapter of ["c1", "c2", "c4", "c5", "c6"]) await expectLock(page, `chapter:${chapter}`, "own");
    await expectLock(page, "beat:b4", "own");
    await expectLock(page, "beat:b5", "none");
    await expectLock(page, "beat:b6", "own");
    // 卷二没碰。
    await expectLock(page, "volume:v2", "none");
  };
  await after();
  expect(await explicitLocks(world)).toEqual(["beat:b4", "beat:b6", "chapter:c1", "chapter:c2", "chapter:c4", "chapter:c5", "chapter:c6"]);
  await shoot(page.getByRole("complementary").first(), "tree-three-levels.png");

  await page.reload();
  await openChapter3(page);
  await after();
});

sampleTest("故事线 → 节点：锁上主线，它底下的节点显示继承锁 → 刷新还在", async ({ page, world }) => {
  sampleTest.setTimeout(90_000);
  const open = async () => {
    await page.getByRole("button", { name: "故事线", exact: true }).click();
    await expect(page.locator('[data-outline-row="n1"]')).toBeVisible();
  };
  await page.goto("/");
  await open();
  // 线的锁有两颗：大纲里那一段的段头、左栏那一行（BATCHDELETE 第 1 步，同一个目标）。这里点、认的是段头那一颗（在大纲里）。
  const tree = page.getByRole("tree", { name: "故事线大纲" });
  await expectLock(tree, "story_line:l1", "none");
  await clickLock(tree, "story_line:l1");
  const after = async () => {
    await expectLock(tree, "story_line:l1", "own");
    await expectLock(page, "plan_node:n1", "inherited");
    await expect(lockOf(page, "plan_node:n1")).toHaveAttribute("title", /^随故事线「主线」锁定/);
    // 另一条线没碰。
    await expectLock(tree, "story_line:l2", "none");
  };
  await after();
  expect(await explicitLocks(world)).toEqual(["story_line:l1"]);
  await shoot(page.locator("body"), "plan-line-locked.png");
  await page.reload();
  await open();
  await after();
});

sampleTest("时间点树：锁上分组「青绫案发」，底下的时间点显示继承锁、上一级分组显示部分锁定 → 刷新还在", async ({ page, world }) => {
  sampleTest.setTimeout(90_000);
  const open = async () => {
    await page.getByRole("button", { name: "时间轴", exact: true }).click();
    await expect(page.locator('[data-row-id="sf3"]').first()).toBeVisible();
    // 分组折着的话打开它，底下的时间点才在屏幕上。
    if ((await page.locator('[data-row-id="t3"]').count()) === 0) await page.locator('[data-row-id="sf3"] button').first().click();
    await expect(page.locator('[data-row-id="t3"]').first()).toBeVisible();
  };
  await page.goto("/");
  await open();
  await clickLock(page, "time_point:sf3");
  const after = async () => {
    await expectLock(page, "time_point:sf3", "own");
    for (const point of ["t3", "t4", "t5"]) await expectLock(page, `time_point:${point}`, "inherited");
    await expect(lockOf(page, "time_point:t3")).toHaveAttribute("title", /^随分组「青绫案发」锁定/);
    await expectLock(page, "time_point:sf2", "partial");
    await expectLock(page, "time_point:t1", "none");
  };
  await after();
  expect(await explicitLocks(world)).toEqual(["time_point:sf3"]);
  await shoot(page.locator("body"), "timeline-folder-locked.png");
  await page.reload();
  await open();
  await after();
});

sampleTest("卡 → 版本：列表里锁上「沈砚」，单编页抬头、两版都显示；另一张卡只锁一版，列表那一行是部分锁定 → 刷新还在", async ({ page, world }) => {
  sampleTest.setTimeout(90_000);
  const list = page.locator("[data-world-list]");
  const rail = page.locator('[aria-label="版本轴"]');
  // 样书里这两张卡的名字（标签上那几个字）。
  const NAME: Record<string, string> = { k1: "沈砚", k3: "青绫纸" };
  const openCard = async (id: string) => {
    await railItem(page, "设定卡").click();
    await list.locator(`[data-setting-row="${id}"]`).click();
    // 刷新以后再点一遍：这张卡的标签还开着（作者 11-19 多开；点到已经开着的直接切过去——作者 11-21，单子 order-copies-active「补 2」；~~弹小列表、点头一行切过去，`pickOpenCopy`~~）。
    /*
      等这张卡那个标签切过去、版本轴换成这张卡的再数要不要展开（每张卡一个标签，作者 11-15 批的标签页）。~~点完马上数~~：数到的是上一张卡那条轴（CONTROL
      整门槛 @71a6303）。~~等 `card_version:<id>:origin` 那颗锁挂上就算~~：点一行原来是先换会话、下一拍才切标签，中间那一段上一个标签那一页就画着这张卡、
      版本轴照上一个标签那一份展开着，锁早就在了；数 0 不点、跟着就切到新开的那一页、折着，t3 那一格没了（整门槛 @90be8ac）。产品那边改成同一下点击里
      就切好（`TabsProvider` 的「会话 → 标签」），这里照样等标签选中、再等锁：等的是「这一页是这张卡的标签那一页」本身。初始那一版每张卡都有，那一颗锁
      摆在轴旁边、不在「版本轴」那一组里，整页找。
    */
    await expect(page.getByRole("tab", { name: NAME[id], exact: true, selected: true })).toBeVisible();
    await expect(page.locator(`[data-lock-target="card_version:${id}:origin"]`)).toBeAttached();
    // t3 那一版在分组「青绫案发」里，版本轴上那一组缺省折着（`defaultFolded`）：打开它，t3 那一格才在。
    const fold = rail.getByRole("button", { name: "展开 青绫案发", exact: true });
    if ((await fold.count()) > 0) await fold.click();
    await expect(rail.getByRole("button", { name: /^查看 青绫抵司/ })).toBeVisible();
  };
  await page.goto("/");
  await openCard("k1");
  await clickLock(list, "card:k1");
  // 青绫纸 k3 的 t3 那一版：在它的单编页版本轴上点。
  await openCard("k3");
  await expectLock(page, "card_version:k3:t3", "none");
  await clickLock(page, "card_version:k3:t3");

  const after = async () => {
    await openCard("k3");
    await expectLock(page, "card_version:k3:t3", "own");
    await expectLock(page, "card_version:k3:origin", "none");
    await expectLock(list, "card:k3", "partial");
    await openCard("k1");
    await expectLock(list, "card:k1", "own");
    // 列表那一行一颗、单编页抬头一颗，都是锁着的；版本轴上两版随整张卡锁着。
    await expect(page.locator('[data-lock-target="card:k1"][data-lock="own"]')).toHaveCount(2);
    await expectLock(page, "card_version:k1:origin", "inherited");
    await expectLock(page, "card_version:k1:t3", "inherited");
  };
  await after();
  expect(await explicitLocks(world)).toEqual(["card:k1", "card_version:k3:t3"]);
  await shoot(page.locator("body"), "world-card-locked.png");
  await page.reload();
  await after();
});

sampleTest("参考资料：列表里锁上 m1，单编页抬头那一颗也是锁着的 → 刷新还在", async ({ page, world }) => {
  sampleTest.setTimeout(90_000);
  const list = page.locator("[data-world-list]");
  const open = async () => {
    await page.getByRole("button", { name: "参考资料", exact: true }).click();
    await list.locator('[data-material-row="m1"]').click();
  };
  await page.goto("/");
  await open();
  await clickLock(list, "material:m1");
  const after = async () => {
    await expectLock(list, "material:m1", "own");
    await expectLock(list, "material:m2", "none");
    await expect(page.locator('[data-lock-target="material:m1"][data-lock="own"]')).toHaveCount(2);
  };
  await after();
  expect(await explicitLocks(world)).toEqual(["material:m1"]);
  await shoot(page.locator("body"), "material-locked.png");
  await page.reload();
  await open();
  await after();
});

sampleTest("锁着的章里，作者自己在正文里打字照样能存（输入框不禁用）", async ({ page, world }) => {
  sampleTest.setTimeout(90_000);
  await page.goto("/");
  await openChapter3(page);
  await clickLock(page, "chapter:c3");
  await expectLock(page, "chapter:c3", "own");

  const editor = page.getByRole("textbox", { name: "章节正文" });
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await editor.click();
  // 光标放到正文最后再打字。
  await editor.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.keyboard.type("锁着也照样写");
  await expect.poll(() => chapterText(world, "c3"), { timeout: 15_000 }).toContain("锁着也照样写");
  // 锁还在。
  expect(await explicitLocks(world)).toEqual(["chapter:c3"]);
});

// ---------------------------------------------------------------------------
// 待处理的提议，目标锁着
// ---------------------------------------------------------------------------

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const proposalCard = (page: Page): Locator =>
  sidebar(page).locator('article[data-round-index="0"] [data-proposed-item-id] li[data-fold-block]').first();

async function say(page: Page, words: string, answer: string | RegExp) {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(words);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText(answer).first()).toBeVisible({ timeout: 45_000 });
}

/** 开书、到第 3 章、说第一句：第 3 章那一处（「被潮气浸透一角」→「被雨气浸透了半边」）的卡流过来、还待处理。 */
async function proposalOnChapter3(page: Page) {
  await page.goto("/");
  await openChapter3(page);
  await say(page, "把「被潮气浸透一角」那一句改一下", "提好了。");
  await expect(proposalCard(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
}

decideTest("锁一章之前就有的一条正文提议 → 锁后「应用」灰掉、悬停那句话、卡上一颗小锁 → 解锁 → 能应用", async ({ page, world }) => {
  decideTest.setTimeout(150_000);
  await proposalOnChapter3(page);
  const apply = proposalCard(page).getByRole("button", { name: "应用", exact: true });
  const before = await chapterText(world, "c3");

  await clickLock(page, "chapter:c3");
  await expect(apply).toBeDisabled();
  await expect(apply).toHaveAttribute("title", "已锁定，解锁后才能应用");
  await expect(proposalCard(page).locator("[data-card-locked]")).toBeVisible();
  await shoot(proposalCard(page), "proposal-locked-card.png");
  // 放弃照常能点（不点它：点了这一条就不待处理了）。
  await expect(proposalCard(page).getByRole("button", { name: "放弃", exact: true })).toBeEnabled();
  expect(await chapterText(world, "c3")).toBe(before);

  await clickLock(page, "chapter:c3");
  await expectLock(page, "chapter:c3", "none");
  await expect(apply).toBeEnabled();
  await expect(proposalCard(page).locator("[data-card-locked]")).toHaveCount(0);
  await apply.click();
  await expect(proposalCard(page)).toContainText("已采纳", { timeout: 15_000 });
  await expect.poll(() => chapterText(world, "c3"), { timeout: 15_000 }).toContain("被雨气浸透了半边");
});

decideTest("锁一章 → AI 用 decide_proposals 采纳一条先前就在的、改这一章的提议 → 书不变、那条照旧待处理", async ({ page, world }) => {
  decideTest.setTimeout(150_000);
  await proposalOnChapter3(page);
  const before = await chapterText(world, "c3");
  await clickLock(page, "chapter:c3");
  await expect(proposalCard(page).getByRole("button", { name: "应用", exact: true })).toBeDisabled();

  // 后端那一句（锁着、采纳拒绝都不动）原样说出来：这一句出来，前端替 AI 按「应用」那只手早就该伸过了（参数一到就伸）。
  await say(page, "可以，就这个", /已经由作者锁定（定版）/);
  // 再等一拍：那只手要是没落空，写进作品的那一笔这时早落盘了。
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(2_000);
  expect(await chapterText(world, "c3")).toBe(before);
  await expect(proposalCard(page)).not.toContainText("已采纳");
  await expect(proposalCard(page).getByRole("button", { name: "应用", exact: true })).toBeDisabled();
  await expect(proposalCard(page).getByRole("button", { name: "放弃", exact: true })).toBeEnabled();
});


// ---------------------------------------------------------------------------
// live 模式：胶囊上「应用」「连同前面的一起同意」、多选「应用选中的 N 条」（返修单 order-fe-locks-ui-followup）
// ---------------------------------------------------------------------------

/**
 * 三轮、一轮一条，都在第 3 章「青绫纸」，依次落在三个节拍里：第 1 处在 b4「雨停」、第 2 处在 b5「未拆的信」、第 3 处在 b6「南市火光」。只锁一个节拍，
 * 就只有那一处锁着（正文提议碰到锁着节拍那一截才算，`lockTouches.ts`），胶囊停在锁着的、没锁的两处上分得开。提议先进库（`proposeTextRounds`，同
 * `live-apply-loading.spec.ts` 那一套，不经过模型），再锁——锁的是「锁之前就有的提议」。
 */
const LIVE_EDITS = [
  [{ exact: "雨落到第三更才停", text: "雨下到三更才歇" }],
  [{ exact: "浆色也对不上", text: "浆色怎么也仿不出来" }],
  [{ exact: "南市方向有火光", text: "南边坊里有火光" }],
] as const;

const capsule = (page: Page): Locator => page.getByRole("group", { name: "审阅提议导航" });

/** 提议进库 → 开书、到第 3 章 → 锁 `beat` 那个节拍 → 从历史目录进这段对话、进 live mode，停在 1/3。回书里第 3 章那时的正文。 */
async function liveWithLockedBeat(page: Page, world: World, beat: string): Promise<string> {
  await proposeTextRounds(world, { threadId: "e2e-locks-live", chapterId: "c3", rounds: LIVE_EDITS });
  await page.goto("/");
  await openChapter3(page);
  await clickLock(page, `beat:${beat}`);
  await expectLock(page, `beat:${beat}`, "own");
  const before = await chapterText(world, "c3");
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(page.locator("[data-proposal-pending]")).toHaveText("3 条待处理", { timeout: 30_000 });
  await page.getByRole("button", { name: "进入审阅提议" }).click();
  await expect(capsule(page).locator("[data-live-count]")).toHaveText("1/3");
  return before;
}

async function step(page: Page, at: string) {
  await capsule(page).getByRole("button", { name: "下一处", exact: true }).click();
  await expect(capsule(page).locator("[data-live-count]")).toHaveText(at);
}

sampleTest("胶囊上的「应用」：停在锁着的那一处灰掉、悬停那句话；挪到没锁的那一处能点；书没动", async ({ page, world }) => {
  sampleTest.setTimeout(120_000);
  const before = await liveWithLockedBeat(page, world, "b4");
  const apply = capsule(page).getByRole("button", { name: "应用", exact: true });
  await expect(apply).toBeDisabled({ timeout: 15_000 });
  await expect(apply).toHaveAttribute("title", "已锁定，解锁后才能应用");
  // 放弃照常。
  await expect(capsule(page).getByRole("button", { name: "放弃", exact: true })).toBeEnabled();

  await step(page, "2/3");
  await expect(apply).toBeEnabled({ timeout: 15_000 });
  await expect(apply).not.toHaveAttribute("title", "已锁定，解锁后才能应用");
  expect(await chapterText(world, "c3")).toBe(before);
});

sampleTest("「连同前面的一起同意」：范围里没有锁着的能点；范围里有一条锁着就灰掉、悬停那句话；书没动", async ({ page, world }) => {
  sampleTest.setTimeout(120_000);
  const before = await liveWithLockedBeat(page, world, "b5");
  const checkAll = capsule(page).getByRole("button", { name: "连同前面的一起同意", exact: true });
  // 停在第 1 处：范围只有第 1 处（b4，没锁）。
  await expect(checkAll).toBeEnabled({ timeout: 15_000 });
  await expect(checkAll).not.toHaveAttribute("title", "已锁定，解锁后才能应用");

  // 停在第 2 处：范围是第 1–2 处，第 2 处（b5）锁着。
  await step(page, "2/3");
  await expect(checkAll).toBeDisabled({ timeout: 15_000 });
  await expect(checkAll).toHaveAttribute("title", "已锁定，解锁后才能应用");
  expect(await chapterText(world, "c3")).toBe(before);
});

sampleTest("多选「应用选中的 N 条」：选中的里有一条锁着整颗灰掉、悬停那句话；把它取消选中就能点；书没动", async ({ page, world }) => {
  sampleTest.setTimeout(120_000);
  const before = await liveWithLockedBeat(page, world, "b5");
  const panel = sidebar(page).getByRole("region", { name: "提议列表" });
  await panel.getByRole("button", { name: "多选", exact: true }).click();
  await panel.getByRole("checkbox", { name: "选中第 1 处" }).check();
  await panel.getByRole("checkbox", { name: "选中第 2 处" }).check();
  const batch = capsule(page).getByRole("group", { name: "批阅选中的几条" });
  const two = batch.getByRole("button", { name: "应用选中的 2 条", exact: true });
  await expect(two).toBeDisabled({ timeout: 15_000 });
  await expect(two).toHaveAttribute("title", "已锁定，解锁后才能应用");
  // 放弃照常。
  await expect(batch.getByRole("button", { name: "放弃选中的 2 条", exact: true })).toBeEnabled();

  await panel.getByRole("checkbox", { name: "选中第 2 处" }).uncheck();
  const one = batch.getByRole("button", { name: "应用选中的 1 条", exact: true });
  await expect(one).toBeEnabled({ timeout: 15_000 });
  await expect(one).not.toHaveAttribute("title", "已锁定，解锁后才能应用");
  expect(await chapterText(world, "c3")).toBe(before);
});
