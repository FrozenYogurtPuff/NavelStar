import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeTextRounds, startCarouselWorld, startReviseWorld, startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { putCollabOn, railItem, railLabelOf, settingsArea, settingsPage } from "./lib/nav";
import { allProposalSectionsOpen, openProposalPopup, proposalBar } from "./lib/proposalBar";

/*
  live mode 的胶囊条（作者 2026-10-14 / 10-15）：

  - 10-14：「进入审阅提议 后，live mode 胶囊显示位置改变：从上半栏中的顶栏（见图片绿框位置）移动到此处（见图片红框位置）。」「绿框部分的列表表头
    的 live mode 改名「提议列表」，仅保留该标题、右上角的收缩按钮，与下方列表。其它胶囊按钮全部迁移到红框位置。」
  - 10-15：「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用」「未进入审阅提议 前，只要当前对话有未完成提议，胶囊部分即开始显示
    待审阅xx条（或者现在提示的文案）字样，可以点击 进入 icon 按钮进入 livemode；进入审阅提议后……现在胶囊条（也就是header下方那整个副标题条，
    按照当前右侧边栏的宽度对应切割的部分）变更相应颜色」；创作页也常驻那一行（作者选的）。「待处理列表中，最右侧点不够醒目，可以已经通过的显示✓
    icon。拒绝的显示 错误 icon等。」

  真浏览器、真后端，不拦网络。截图放 `.tmp/fe-capsule-to-top/`。量法：

  - 胶囊条（`[data-live-bar]`）的左右沿 = 右边那一格的左右沿，差不过 1px。右边那一格拿协作栏（「统一侧边栏」）的矩形当尺子：没换位置时它就是
    右边那一格；换过时它在中间，右边那一格从它右沿到窗口右沿。
  - 不相交：胶囊条和版图那几格、书名、三页切换、已保存、作品菜单两两不相交；胶囊条里每一颗看得见的按钮整颗落在胶囊条里、落在窗口里（收法没起作用
    时按钮被裁掉，这一条红）；页面不横滚。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-capsule-to-top");

function worldFixture(start: () => Promise<World>) {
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
const test = worldFixture(startSampleWorld);
const carousel = worldFixture(startCarouselWorld);
const revise = worldFixture(startReviseWorld);
test.use({ viewport: { width: 1440, height: 900 } });
carousel.use({ viewport: { width: 1440, height: 900 } });
revise.use({ viewport: { width: 1440, height: 900 } });

/** 同一段对话两轮、共三条待处理的正文改写，都落在第 3 章「青绫纸」（同 `live-head.spec.ts`）。 */
const A = { exact: "被潮气浸透一角", text: "被雨气浸透了半边" };
const B = { exact: "浆色也对不上", text: "浆色怎么也仿不出来" };
const C = { exact: "南市方向有火光", text: "南边坊里有火光" };
function threeEdits(world: World) {
  return proposeTextRounds(world, { threadId: "e2e-capsule-bar", chapterId: "c3", rounds: [[A, B], [C]] });
}

/** 在 live 里、光标停在待处理那一条上时那一段的底（`LiveHead.tsx` 的 `LIVE_ON_COLOR`，写死在这里，不借那个常量）。 */
const LIVE_ON = "rgb(243, 230, 207)";
/** 不铺底色：透明。 */
const CLEAR = "rgba(0, 0, 0, 0)";

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page) => sidebar(page).getByRole("region", { name: "提议列表" });
/** 胶囊条本身（预览时在输入框上面那一条弹出来那一栏最上面一格，第二期 2c）。 */
const bar = (page: Page) => page.locator("[data-live-bar]");
/* 输入框上面那一条（第二期 2c，`ProposalBar`）：「提议 N 条 · M 条待处理」+ 进入——`proposalBar` 从 `lib/proposalBar` 拿（~~这里另写一份同名的~~，两份撞名整份 spec 编不过）。 */
const capsule = (page: Page) => page.getByRole("group", { name: "审阅提议导航" });
const count = (page: Page) => capsule(page).locator("[data-live-count]");
const barColor = (page: Page) => bar(page).evaluate((node) => getComputedStyle(node).backgroundColor);

type Surface = "创作" | "故事计划" | "世界观";

/** 换页：~~顶栏页签 + 等「版图」那一排出来~~ → 图标栏那一项（作者 11-14 批的左侧导航，`lib/nav.ts`；「故事计划」「世界观」去那一页缺省那一格）。 */
async function goTo(page: Page, surface: Surface) {
  await railItem(page, railLabelOf(surface)).click();
  await expect(railItem(page, railLabelOf(surface))).toHaveAttribute("aria-current", "page");
}

/** 到创作页第 3 章、从历史目录进这段对话，等胶囊条上「待处理 3 条」。 */
async function openConversation(page: Page, pending = 3) {
  await goTo(page, "创作");
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  // 重开页面以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveText(`${pending} 条待处理`, { timeout: 30_000 });
}


/** 量一遍：胶囊条、右边那一格的尺子、顶栏那几样、胶囊里的按钮。 */
async function measure(page: Page) {
  return page.evaluate(() => {
    const box = (el: Element | null) => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height };
    };
    /*
      ~~顶栏那几样（← / 书名 / 三个页签 / 保存 / 作品菜单 / 版图那一排）~~：作者 11-14 批的左侧导航拆了顶栏，胶囊条挪进协作栏最上面那一行
      （`data-collab-head`）。还能和它相交的只剩图标栏、列表栏那两条（不该相交：它在协作栏里）。
    */
    const named: { name: string; rect: ReturnType<typeof box> }[] = [
      { name: "icon-rail", rect: box(document.querySelector("[data-icon-rail]")) },
      { name: "list-column", rect: box(document.querySelector("[data-list-column]")) },
    ];
    const barEl = document.querySelector("[data-live-bar]");
    const barRect = box(barEl);
    const hits = named
      .filter((one) => one.rect !== null && barRect !== null && one.rect.w > 0)
      .filter((one) => one.rect!.l < barRect!.r - 0.5 && barRect!.l < one.rect!.r - 0.5 && one.rect!.t < barRect!.b - 0.5 && barRect!.t < one.rect!.b - 0.5)
      .map((one) => one.name);
    const buttons = barEl === null ? [] : [...barEl.querySelectorAll("button")].map((el) => ({ name: el.getAttribute("aria-label") ?? el.textContent ?? "", rect: box(el)! }));
    const clipped = buttons
      .filter((one) => one.rect.w > 0)
      .filter((one) => barRect === null || one.rect.l < barRect.l - 0.5 || one.rect.r > barRect.r + 0.5 || one.rect.r > window.innerWidth + 0.5)
      .map((one) => one.name);
    const side = box(document.querySelector('[aria-label="统一侧边栏"]'));
    return {
      inner: window.innerWidth,
      scroll: document.documentElement.scrollWidth,
      bar: barRect,
      side,
      /*
        胶囊格里胶囊那一行（`LiveBar` 的 `inline`：`data-collab-head` 里那一格 `h-9`）——~~整个 `data-collab-head`~~：第二期 2c 起「···」摊开那一组、继续抽卡的框排在这一格里胶囊底下，
        摊开时整格变高，拿它比胶囊的上下沿就红在「···」开着那一步（全量 @f0d258f）。胶囊不在那一格里（不该）时是 null。
      */
      row: box(barEl !== null && barEl.closest("[data-collab-head]") !== null ? barEl.parentElement : null),
      fold: barEl?.getAttribute("data-live-fold") ?? null,
      kind: barEl?.getAttribute("data-live-bar") ?? null,
      hits,
      clipped,
      buttons: buttons.map((one) => one.name),
    };
  });
}

/**
 * 胶囊条跟着协作栏走：在协作栏左右沿以内、两边各离不超过 12px（弹出栏宽同输入框那一截：协作栏左右各让 8px，再减弹出栏 1px 的边）。~~左右沿 = 协作栏左右沿
 * （差不过 1px，胶囊条在协作栏最上面那一行）~~——第二期 2c（作者 11-15，单子 order-tabs 5.2）：胶囊搬进输入框上面那一条弹出来那一栏最上面一格。换没换位置都跟着协作栏。
 */
function expectFollowsRightCell(m: Awaited<ReturnType<typeof measure>>, _swapped: boolean) {
  expect(m.bar, JSON.stringify(m)).not.toBeNull();
  expect(m.side, JSON.stringify(m)).not.toBeNull();
  const said = JSON.stringify(m);
  expect(m.bar!.l, said).toBeGreaterThanOrEqual(m.side!.l - 0.5);
  expect(m.bar!.r, said).toBeLessThanOrEqual(m.side!.r + 0.5);
  expect(m.bar!.l - m.side!.l, said).toBeLessThanOrEqual(12);
  expect(m.side!.r - m.bar!.r, said).toBeLessThanOrEqual(12);
}

/** 在胶囊那一行里（弹出栏最上面一格 `data-collab-head`；~~协作栏最上面那一行~~、~~副标题那一行~~）、不和图标栏 / 列表栏相交、按钮不被裁、页面不横滚。 */
function expectFits(m: Awaited<ReturnType<typeof measure>>) {
  expect(m.row, JSON.stringify(m)).not.toBeNull();
  expect(Math.abs(m.bar!.t - m.row!.t), JSON.stringify(m)).toBeLessThanOrEqual(1);
  expect(Math.abs(m.bar!.b - m.row!.b), JSON.stringify(m)).toBeLessThanOrEqual(1);
  expect(m.hits, JSON.stringify(m)).toEqual([]);
  expect(m.clipped, JSON.stringify(m)).toEqual([]);
  expect(m.scroll, JSON.stringify(m)).toBeLessThanOrEqual(m.inner);
}

async function shoot(page: Page, name: string, full = false) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({
    path: resolve(SHOTS, name),
    animations: "disabled",
    clip: full ? undefined : { x: 0, y: 0, width: page.viewportSize()!.width, height: 300 },
  });
}

/**
 * 「提议列表」那一串里一颗胶囊的按钮都没有（每一行自己的「预览 / 应用 / 不要」读屏名带着那一条的名字，同名的一颗都没有）。~~抬头只有标题和收起箭头~~——
 * 第二期 2c：那一串在弹出栏里，收起的是整个弹出栏（⌃，在输入框上面那一条上）。
 */
async function expectCardHasNoCapsule(page: Page) {
  for (const name of ["上一处", "下一处", "应用", "连同前面的一起同意", "放弃", "继续抽卡", "撤销", "退出审阅", "进入审阅提议"]) {
    await expect(card(page).getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  await expect(card(page).getByRole("group", { name: "审阅提议导航" })).toHaveCount(0);
}

for (const surface of ["创作", "故事计划", "世界观"] as const) {
  test(`${surface}：四种样子（没有提议那一条不出现 / N 条待处理 + 进入 / 进入后弹出栏打开、胶囊整段上色 / 退出回去）；在 live 里 ‹ › 走得动、✓ 采纳得了、换页胶囊还在、继续抽卡的框整块看得见`, async ({
    page,
    world,
  }) => {
    test.setTimeout(150_000);
    await threeEdits(world);
    await page.goto("/");
    const tag = { 创作: "write", 故事计划: "plan", 世界观: "world" }[surface];

    // 第 1 种：这条对话一条提议都没有（还没打开哪一段对话）：输入框上面那一条不出现（作者 11-15 删了「目前无待处理」那一条；~~一行淡字「目前无待处理」~~）。
    await goTo(page, surface);
    await expect(proposalBar(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByText("目前无待处理")).toHaveCount(0);
    await shoot(page, `${tag}-1-none.png`);

    // 第 2 种：不在 live 里、有待处理的：那一条上「3 条待处理」+ 进入钮；弹出栏收着、胶囊不在。
    await openConversation(page);
    await goTo(page, surface);
    await expect(proposalBar(page).getByRole("button", { name: "进入审阅提议" })).toHaveAttribute("title", "进入审阅提议");
    await expect(page.locator("[data-proposal-popup]")).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    await shoot(page, `${tag}-2-invite.png`);

    // 第 3 种：点进入 → 在 live 里，弹出栏自己打开，胶囊在最上面一格、整段上色（待处理那一条是金色那一档）。
    await proposalBar(page).getByRole("button", { name: "进入审阅提议" }).click();
    await expect(count(page)).toHaveText("1/3");
    await goTo(page, surface);
    await expect(bar(page)).toHaveAttribute("data-live-bar", "live");
    await expect.poll(() => barColor(page)).toBe(LIVE_ON);
    const live = await measure(page);
    expectFollowsRightCell(live, false);
    expectFits(live);
    await expectCardHasNoCapsule(page);
    await shoot(page, `${tag}-3-live.png`, true);

    // 从新位置按 ›：走到 2/3（落点在创作页第 3 章，人跟过去）；换回这一页，弹出栏还开着（预览时点外面不收）、计数不变。
    await capsule(page).getByRole("button", { name: "下一处", exact: true }).click();
    await expect(count(page)).toHaveText("2/3");
    await goTo(page, surface);
    await expect(count(page)).toHaveText("2/3");
    await capsule(page).getByRole("button", { name: "上一处", exact: true }).click();
    await expect(count(page)).toHaveText("1/3");

    // 继续抽卡的框：排在胶囊格下面（弹出栏里，~~贴着胶囊条底下浮在页面上~~），整块看得见（不被盖、落在窗口里），不在下面那一串里。
    await goTo(page, surface);
    await capsule(page).getByRole("button", { name: "继续抽卡", exact: true }).click();
    const dialog = page.locator("[data-live-deck-dialog]");
    await expect(dialog.getByRole("textbox", { name: "继续抽卡" })).toBeFocused();
    const placed = await dialog.evaluate((node) => {
      const r = node.closest("[data-live-strip]")!.getBoundingClientRect();
      const b = document.querySelector("[data-live-bar]")!.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        l: r.left, r: r.right, t: r.top, b: r.bottom, barBottom: b.bottom, inner: innerWidth, innerH: innerHeight,
        onTop: hit !== null && node.closest("[data-live-strip]")!.contains(hit),
        inCard: node.closest("[data-live-panel]") !== null,
        inPopup: node.closest("[data-proposal-popup]") !== null,
      };
    });
    expect(placed.inCard, JSON.stringify(placed)).toBe(false);
    expect(placed.inPopup, JSON.stringify(placed)).toBe(true);
    expect(placed.t, JSON.stringify(placed)).toBeGreaterThanOrEqual(placed.barBottom - 0.5);
    expect(placed.l, JSON.stringify(placed)).toBeGreaterThanOrEqual(0);
    expect(placed.r, JSON.stringify(placed)).toBeLessThanOrEqual(placed.inner);
    expect(placed.b, JSON.stringify(placed)).toBeLessThanOrEqual(placed.innerH);
    expect(placed.onTop, JSON.stringify(placed)).toBe(true);
    await shoot(page, `${tag}-3b-revise-box.png`, true);
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toHaveCount(0);

    // ✓：从新位置采纳光标那一条，落盘（对话里那张卡写着已采纳）。
    const deck = capsule(page).getByRole("group", { name: "批阅" });
    await expect(deck.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
    await deck.getByRole("button", { name: "应用", exact: true }).click();
    await expect(sidebar(page).locator("[data-settled-tag]", { hasText: "已采纳" })).toHaveCount(1, { timeout: 15_000 });

    // 第 4 种：退出 → 胶囊不在了，那一条回到「2 条待处理」+ 进入。
    await goTo(page, surface);
    await capsule(page).getByRole("button", { name: "退出审阅" }).click();
    await expect(bar(page)).toHaveCount(0);
    await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveText("2 条待处理");
    await expect(proposalBar(page).getByRole("button", { name: "进入审阅提议" })).toBeVisible();
    await shoot(page, `${tag}-4-exited.png`);
  });
}

test("拖右边栏、换位置：胶囊条的左右沿跟着右边那一格走；版图几格和它不相交", async ({ page, world }) => {
  test.setTimeout(120_000);
  await threeEdits(world);
  await page.goto("/");
  await openConversation(page);
  await proposalBar(page).getByRole("button", { name: "进入审阅提议" }).click();
  await expect(count(page)).toHaveText("1/3");
  await goTo(page, "故事计划");
  expectFollowsRightCell(await measure(page), false);

  // 拖右边栏那条线往左 120：右边那一格变宽，胶囊条跟着变宽。
  const line = page.getByRole("separator", { name: "调整右侧栏宽度" });
  const at = (await line.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + 200);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 - 60, at.y + 200, { steps: 4 });
  await page.mouse.move(at.x + at.width / 2 - 120, at.y + 200, { steps: 4 });
  await page.mouse.up();
  const dragged = await measure(page);
  expect(dragged.side!.w, JSON.stringify(dragged)).toBeGreaterThan(400);
  expectFollowsRightCell(dragged, false);
  expectFits(dragged);
  await shoot(page, "plan-5-dragged-wider.png");

  // 换位置（协作栏换到中间、主体到右边，默认半个窗口）：胶囊条铺满右边那一块主体那么宽。
  // ~~存 panesSwapped 再刷新~~：读回来的是标签记录、不换位置（`lib/nav.ts` 的 `putCollabOn`）。照旧刷新一次（原来那一下），再点互换钮。
  await page.reload();
  await putCollabOn(page, "left");
  /*
    刷新以后不在预览：胶囊条只在弹出栏里、预览时才有（第二期 2c，~~不在预览时那一条是「待处理 N 条 + 进入」~~）。在输入框上面那一条上点「进入」，
    弹出栏自己打开，再量。
  */
  await proposalBar(page).getByRole("button", { name: "进入审阅提议" }).click();
  await expect(count(page)).toHaveText("1/3", { timeout: 15_000 });
  for (const surface of ["故事计划", "创作", "世界观"] as const) {
    await goTo(page, surface);
    const swapped = await measure(page);
    expectFollowsRightCell(swapped, true);
    expect(swapped.hits, JSON.stringify(swapped)).toEqual([]);
    expect(swapped.scroll, JSON.stringify(swapped)).toBeLessThanOrEqual(swapped.inner);
  }
  await shoot(page, "world-6-swapped.png");
});

/** 把右边那一格拖到最窄（260，`appearance.ts` 的 `RIGHT_RANGE.min`）：那条线往右拖过头。 */
async function dragRightToNarrowest(page: Page) {
  const line = page.getByRole("separator", { name: "调整右侧栏宽度" });
  const at = (await line.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + 200);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 + 160, at.y + 200, { steps: 6 });
  await page.mouse.up();
}

/** 光标走到第 `at` 处（从 1 数），三处里。整段重试到站稳为止。 */
async function stepTo(page: Page, at: number, then?: () => Promise<void>) {
  await expect(async () => {
    for (let guard = 0; guard < 6; guard += 1) {
      const [now] = ((await count(page).textContent()) ?? "").trim().split("/").map(Number);
      if (now === at) break;
      await capsule(page).getByRole("button", { name: now < at ? "下一处" : "上一处" }).click();
    }
    await expect(count(page)).toHaveText(`${at}/3`, { timeout: 1_000 });
    await then?.();
  }).toPass({ timeout: 20_000 });
}

/**
 * 胶囊满编要「同一处两版」（「版 1 2」）：重新抽**第 3 处**（C），新一版 C2 并进第 3 处——A、B 两处的位置不变。~~新一版到的那一刻旧的自动拒绝、
 * 离开 live，C2 自己一处排在最后，再在第 1 轮那张卡上「撤回」那次自动拒绝，C 才并进 C2 那一处~~（作者 10-15「默认拒绝旧版本」那一版）：作者 10-28
 * 起几版并行，C 照旧待处理。
 */
async function twoVersionsAtThird(page: Page) {
  const deck = capsule(page).getByRole("group", { name: "批阅" });
  await stepTo(page, 3, () => expect(deck.getByRole("button", { name: "继续抽卡", exact: true })).toBeEnabled({ timeout: 2_000 }));
  await deck.getByRole("button", { name: "继续抽卡", exact: true }).click();
  const box = page.locator("[data-live-below] [data-live-deck-dialog]");
  await box.getByLabel("继续抽卡").fill("再收一点「南市方向有火光」");
  await box.getByRole("button", { name: "继续抽卡", exact: true }).click();
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(2, { timeout: 30_000 });
  await stepTo(page, 3, () =>
    expect(capsule(page).getByRole("group", { name: "这一处的几个版本" }).getByRole("button")).toHaveCount(2, { timeout: 2_000 }),
  );
}

/**
 * 右边那一格拖到最窄（260），胶囊满编（同一处两版：「版 1 2」也在，revise 那一份模型，`startReviseWorld`；两版怎么来见 `twoVersionsAtThird`）：自然宽放不下 260，一档一档收——
 * `live mode` 那几个字、再把「版」和批阅那一组折进「···」——每一颗都整颗落在胶囊条里；点开「···」那一组在胶囊条底下摊开、按得到。
 * 变异点：拿掉收法（`useFold` 一直回 0），按钮伸出胶囊条右沿被裁，`clipped` 不空，这里红。只有一版、计数一位数时 260 本来就放得下（10-15 量过：
 * 不收也不裁），那一种问不出收法，所以用满编那一种。
 */
revise("右边那一格拖到最窄（260）、胶囊满编（同一处两版）：胶囊条一档一档收，按钮一颗不被裁、不相交；「···」摊开那一组按得到", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto("/");
  await goTo(page, "创作");
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("把这三句改一下");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText("这几处都提好了。").first()).toBeVisible({ timeout: 30_000 });
  // 流过来时光标空着，第一条亮起来（CONTROL 10-15 定的第 1 条）。AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
  await openProposalPopup(page);
  await expect(count(page)).toHaveText("1/3", { timeout: 15_000 });
  await twoVersionsAtThird(page);
  // 满编时协作栏正常宽（316）也已经收了一档（10-15 量的：`live mode` 那几个字收掉）；拖到 260 再看。

  await dragRightToNarrowest(page);
  const m = await measure(page);
  expect(Math.round(m.side!.w), JSON.stringify(m)).toBe(260);
  expectFollowsRightCell(m, false);
  expectFits(m);
  expect(Number(m.fold), JSON.stringify(m)).toBeGreaterThanOrEqual(1);
  await shoot(page, "write-8-narrowest-260-folded.png");
  // ~~收到第 2 档以后点开「···」……（`if (fold >= 2)`）~~：程序里够得着的最窄（260）满编也只收到第 1 档，那一支从没走到过；第 2、3 档在下一条。
});

/**
 * 把胶囊条那一段直接压窄（副标题那一行上改写 `--pane-right-width`），逐档问收法本身。程序里右边那一格最窄 260，满编（同一处两版）在那里只收到
 * 第 1 档（上一条）；第 2、3 档是给更宽的内容（计数两位、版更多）留的退路，真界面上今天凑不出来，所以这里换个办法把那一段压到 200、120。
 * 压窄只动这一行的那一个数，量的照旧是浏览器排出来的。
 */
revise("胶囊条压到 200、120：收到第 2 档「版」和批阅那一组进「···」、第 3 档 ‹ › 也进去，摊开那一组按得到；放宽了一档一档放回来", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto("/");
  await goTo(page, "创作");
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("把这三句改一下");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText("这几处都提好了。").first()).toBeVisible({ timeout: 30_000 });
  // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
  await openProposalPopup(page);
  await expect(count(page)).toHaveText("1/3", { timeout: 15_000 });
  await twoVersionsAtThird(page);

  // 把胶囊条那一段压窄：~~顶栏副标题那一行（`[data-subtitle-row]`）~~ → 协作栏最上面那一行（`[data-collab-head]`，作者 11-14 批的左侧导航拆了顶栏）。~~改那一行的 `--pane-right-width`~~，直接给那一行写宽（协作栏多宽它就多宽，压它就是压协作栏那一截）。
  const squeeze = (px: number | null) =>
    page.locator("[data-collab-head]").evaluate((row, value) => {
      if (value === null) (row as HTMLElement).style.removeProperty("width");
      else (row as HTMLElement).style.setProperty("width", `${value}px`);
    }, px);
  const more = page.locator("[data-live-below] [data-live-more]");
  const toggle = capsule(page).getByRole("button", { name: /^(展开|收起)批阅按钮$/ });
  /** 收好之后：胶囊条那一段就是压的那么宽，按钮一颗不被裁、不和顶栏相交、不横滚。 */
  const settled = async (px: number, fold: number) => {
    await expect(bar(page)).toHaveAttribute("data-live-fold", String(fold));
    const m = await measure(page);
    expect(Math.abs(m.bar!.w - px), JSON.stringify(m)).toBeLessThanOrEqual(1);
    expectFits(m);
    return m;
  };

  // 第 2 档（200）：‹ 3/3 › 还在胶囊条上；「版」和 ✓ ✓✓ ✕ 继续抽卡进了「···」，摊开那一组在胶囊条底下、整块在窗口里，里面没有 ‹ ›。
  await squeeze(200);
  await settled(200, 2);
  await expect(capsule(page).getByRole("button", { name: "上一处", exact: true })).toBeVisible();
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toHaveCount(0);
  await expect(capsule(page).getByRole("group", { name: "这一处的几个版本" })).toHaveCount(0);
  await toggle.click();
  await expect(more.getByRole("group", { name: "这一处的几个版本" }).getByRole("button")).toHaveCount(2);
  await expect(more.getByRole("button", { name: "应用", exact: true })).toBeVisible();
  await expect(more.getByRole("button", { name: "下一处", exact: true })).toHaveCount(0);
  const placed = (await more.boundingBox())!;
  const barBox = (await bar(page).boundingBox())!;
  expect(placed.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
  expect(placed.x).toBeGreaterThanOrEqual(0);
  expect(placed.x + placed.width).toBeLessThanOrEqual(1440);
  await shoot(page, "write-9-squeezed-200-fold2-more-open.png", true);
  // Esc 收起那一组。
  await page.keyboard.press("Escape");
  await expect(more).toHaveCount(0);

  // 第 3 档（120）：胶囊条上只剩计数、「···」和退出；‹ › 在摊开那一组里，按得动。
  await squeeze(120);
  await settled(120, 3);
  await expect(capsule(page).getByRole("button", { name: "上一处", exact: true })).toHaveCount(0);
  await expect(capsule(page).getByRole("button", { name: "下一处", exact: true })).toHaveCount(0);
  await expect(capsule(page).getByRole("button", { name: "退出审阅", exact: true })).toBeVisible();
  // ~~"1/3"、按「下一处」到 2/3~~：两版那一处 10-15 起在第 3 处（`twoVersionsAtThird`），从它往回按「上一处」到 2/3。
  await expect(count(page)).toHaveText("3/3");
  await toggle.click();
  await expect(more.getByRole("button", { name: "上一处", exact: true })).toBeVisible();
  await shoot(page, "write-10-squeezed-120-fold3-more-open.png", true);
  await more.getByRole("button", { name: "上一处", exact: true }).click();
  await expect(count(page)).toHaveText("2/3");
  /*
    换了一处要从第 0 档重新量（`useFold`），量完照旧是第 3 档；**摊开的那一组不跟着收**——量的那几下 folded 先落到 false 再回来，收了的话作者
    在这一组里按一下 › 就得再点开一次。变异点：`LiveBar` 里「放得下了就收起」那一下不等一帧、当场判，这里红。
  */
  await settled(120, 3);
  await page.waitForTimeout(200);
  await expect(more.getByRole("button", { name: "应用", exact: true })).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await more.getByRole("button", { name: "应用", exact: true }).click();
  await expect(sidebar(page).locator("[data-settled-tag]", { hasText: "已采纳" })).toHaveCount(1, { timeout: 15_000 });
  // 采纳之后跳到下一条待处理的（这一条是前一轮的，重算时拿出队列，计数是 2/2——那是队列重算的规矩，这里只问离开了这一处）。
  await expect(count(page)).not.toHaveText("2/3");

  // 放宽回去（拿掉压的那个数，回到协作栏正常宽 316）：一档一档放回来，批阅那一组回到胶囊条上，摊开那一组和「···」都不再有。
  await squeeze(null);
  await expect(more).toHaveCount(0);
  await expect.poll(async () => Number(await bar(page).getAttribute("data-live-fold"))).toBeLessThanOrEqual(1);
  await expect(toggle).toHaveCount(0);
  await expect(capsule(page).getByRole("button", { name: "上一处", exact: true })).toBeVisible();
  expectFits(await measure(page));
});

/**
 * 三页 ×（没换 / 换过位置）× 窗宽 1024 / 1280 / 1440 / 1920，再加程序允许的最窄（600：改之前的顶栏窄到 600 不互相压、560 起「已保存」压到三页
 * 切换上，fe 10-14 量的）——在 live 里，逐一量：胶囊条跟着右边那一格、不和顶栏任何一样相交、按钮不被裁、页面不横滚。数字落进
 * `.tmp/fe-capsule-to-top/width-table.json`（报告里那张表）。
 */
test("宽度表：三页 × 没换 / 换过 × 1024 / 1280 / 1440 / 1920 / 600，胶囊条都跟着右边那一格、不相交、不裁、不横滚", async ({ page, world }) => {
  test.setTimeout(240_000);
  await threeEdits(world);
  await page.goto("/");
  await openConversation(page);
  await proposalBar(page).getByRole("button", { name: "进入审阅提议" }).click();
  await expect(count(page)).toHaveText("1/3");
  const table: Record<string, unknown>[] = [];
  for (const swapped of [false, true]) {
    if (swapped) {
      // 刷新之前回到 1440（上一圈停在 600，那一档换过位置时中间那一格挤小糊上、点不动）；刷新以后 live 不在了（退出只管这一次打开），对话
      // 从历史里再开一次、胶囊条上「进入」。
      await page.setViewportSize({ width: 1440, height: 900 });
      // ~~存 panesSwapped 再刷新~~（读回来的是标签记录、不换位置）：照旧刷新（live 只管这一次打开，下面重新进），再点互换钮。
      await page.reload();
      await putCollabOn(page, "left");
      await openConversation(page);
      await proposalBar(page).getByRole("button", { name: "进入审阅提议" }).click();
      await expect(count(page)).toHaveText("1/3");
    }
    for (const surface of ["创作", "故事计划", "世界观"] as const) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await goTo(page, surface);
      for (const width of [1024, 1280, 1440, 1920, 600]) {
        await page.setViewportSize({ width, height: 860 });
        await page.waitForTimeout(150);
        const m = await measure(page);
        table.push({ surface, swapped, width, bar: m.bar && [Math.round(m.bar.l), Math.round(m.bar.r)], fold: m.fold, hits: m.hits, clipped: m.clipped, scroll: m.scroll, buttons: m.buttons });
        expect(m.kind, `${surface} ${swapped} ${width}`).toBe("live");
        /*
          600、换过位置：协作栏在中间、拿的是右边那一格让剩下的那一截（600 − 图标栏 68 − 列表栏 240 − 右边那一格 292 = 0），挤成 0 宽、糊上
          （「显示不下，拖宽就恢复」）——~~胶囊条照样跟着右边那一格量得出来~~：作者 11-14 批的左侧导航把胶囊条挪进了协作栏最上面那一行，
          协作栏糊着时它也在糊里面，量它的宽没有意义。这一格只断：有一块糊着（协作栏）、页面不横滚。别的宽度、没换过的 600 照旧全量。
        */
        if (width === 600 && swapped) {
          expect(await page.locator("[data-squeezed]").count(), `${surface} 换过 600：协作栏该糊着`).toBeGreaterThan(0);
          expect(m.scroll, JSON.stringify(m)).toBeLessThanOrEqual(m.inner);
        } else {
          expectFollowsRightCell(m, swapped);
          expectFits(m);
        }
        if (width === 600) await shoot(page, `${surface === "创作" ? "write" : surface === "故事计划" ? "plan" : "world"}-7-${swapped ? "swapped" : "plain"}-600.png`);
      }
    }
  }
  await mkdir(SHOTS, { recursive: true });
  await writeFile(join(SHOTS, "width-table.json"), JSON.stringify(table, null, 1));
});

test("提议列表每一行最右边：待处理一个空心圈、已采纳 ✓、已拒绝 ✕，按 aria-label 和图形各找得到", async ({ page, world }) => {
  test.setTimeout(120_000);
  // 三条放在同一轮（最近一轮）：处理过的留在队列里（作者 2026-10-12，`recount`），列表里才同时有三档。
  await proposeTextRounds(world, { threadId: "e2e-capsule-bar", chapterId: "c3", rounds: [[A, B, C]] });
  // 问的是行本身，不是分段：各段先都开着（作者 11-21 起按状态分段、缺省只开待处理，单子 order-proposal-sections；`allProposalSectionsOpen`）。
  await allProposalSectionsOpen(page);
  await page.goto("/");
  await openConversation(page);
  await proposalBar(page).getByRole("button", { name: "进入审阅提议" }).click();
  await expect(count(page)).toHaveText("1/3");
  const deck = capsule(page).getByRole("group", { name: "批阅" });
  // 第 1 处采纳、第 2 处放弃，第 3 处留着待处理。
  await expect(deck.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await deck.getByRole("button", { name: "应用", exact: true }).click();
  await expect(sidebar(page).locator("[data-settled-tag]", { hasText: "已采纳" })).toHaveCount(1, { timeout: 15_000 });
  await expect(deck.getByRole("button", { name: "放弃", exact: true })).toBeEnabled({ timeout: 15_000 });
  await deck.getByRole("button", { name: "放弃", exact: true }).click();
  await expect(sidebar(page).locator("[data-settled-tag]", { hasText: "已拒绝" })).toHaveCount(1, { timeout: 15_000 });

  const status = (word: string) => card(page).locator(`[data-live-queue-status][aria-label="${word}"]`);
  await expect(status("待处理").locator('[data-icon="status-pending"]')).toHaveCount(1);
  await expect(status("已采纳").locator('[data-icon="status-adopted"]')).toHaveCount(1);
  await expect(status("已拒绝").locator('[data-icon="status-rejected"]')).toHaveCount(1);
  for (const word of ["待处理", "已采纳", "已拒绝"]) {
    await expect(status(word)).toHaveAttribute("title", word);
    await expect(status(word)).toHaveAttribute("role", "img");
  }
  // 不再是一颗实心圆点（原来那一颗 `rounded-full` 的底色就是墨点色）：颜色在图标的线上。
  expect(await status("已采纳").evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(CLEAR);
  const found = await card(page).boundingBox();
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "list-status-icons.png"), clip: { x: found!.x - 8, y: found!.y - 8, width: found!.width + 16, height: found!.height + 16 } });
});

test("设置里找不到 live mode 开关", async ({ page }) => {
  await page.goto("/");
  // ~~开设置框（`getByRole("dialog")`）~~：设置是图标栏里的一页（作者 11-15）；分类在列表栏「设置分类」那一列，内容在中间那一块（`settingsArea` 两截都包）。
  await railItem(page, "设置").click();
  await expect(settingsPage(page)).toBeVisible();
  const settings = settingsArea(page);
  const nav = page.getByRole("navigation", { name: "设置分类" });
  /*
    ~~点「协作」那一类，等那一块出了结果（「超时时间」那个数字框，或「没能读到协作设置」那一句），再看没有 live mode 字样、没有叫它的勾选框~~（be 0cc5bab：
    后端先拿掉了 `/settings/collaboration`，前端那一半拿掉这一块之前它读不回来）——单 32 前端这一半把「协作」那一类整个拿掉了（里面只剩超时时间、跨章直接
    开新对话两项，「跨章 + 超时另开」删了），开关原来就长在那一类里。所以问的是：那一类不在，剩下每一类里都没有 live mode 字样、没有叫它的勾选框。
  */
  await expect(nav.getByRole("button", { name: "模型", exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: "协作", exact: true })).toHaveCount(0);
  for (const category of ["模型", "作品文件夹", "写作守则", "技能", "智能体人设", "开发者"]) {
    await nav.getByRole("button", { name: category, exact: true }).click();
    await expect(settingsPage(page).locator("h1")).toHaveText(category);
    await expect(settings.getByText(/live mode/)).toHaveCount(0);
    await expect(settings.getByRole("checkbox", { name: /live mode/i })).toHaveCount(0);
  }
});

carousel("设置文件里留着旧的 `liveModeEnabled: false`：AI 一轮提议照样顺势进 live（胶囊条上色、1/1）", async ({ page, world }) => {
  await writeFile(join(world.configHome, "settings.json"), JSON.stringify({ version: 3, liveModeEnabled: false }), "utf-8");
  await page.goto("/");
  await goTo(page, "创作");
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("请把第三章这三处改一改");
  await page.getByRole("button", { name: "发送" }).click();
  try {
    await world.waitForStep!(2);
    // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
    await openProposalPopup(page);
    await expect(count(page)).toHaveText("1/1", { timeout: 15_000 });
    await expect(bar(page)).toHaveAttribute("data-live-bar", "live");
    await expect.poll(() => barColor(page)).toBe(LIVE_ON);
  } finally {
    for (const step of [2, 3, 4]) world.releaseStep!(step);
  }
});

export type { Locator };
