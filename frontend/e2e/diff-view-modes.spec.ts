import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";

/**
 * diff 三种看法（作者 10-15 第 3 条）：「所有 diff 界面，在 livemode 胶囊上都支持选择『显示新版+/显示旧版-/显示对照』，默认显示对照。选择显示新版时
 * 去掉所有红项，选择显示旧版时去掉所有绿项；本身增删的背景颜色保留但是变淡。」
 *
 * 真包、真后端、真浏览器，AI 真提（`proposeToolRounds` 走 `/agent/chat`）。一轮两条：① 改第三章正文一处（「被潮气浸透一角」→「被潮气浸透半边」）；
 * ② 改设定卡「沈砚」的描述。进 live，胶囊条上那颗开关三档各切一次，每一档量：
 *
 * - 正文预览（①）、设定卡描述那一框（②）、协作栏那张卡收着的两行（①）：红的看不看得见、绿的看不看得见；
 * - 底色是不是淡的那一档、显示旧版时删除线去没去——**量算出来的样式**，不断类名。
 *
 * 然后刷新：再进 live 还是上次那一档；退出 live，协作栏那张卡回到对照（开关只在 live 那一段上，不在 live 里屏幕不按它少画一侧）。
 * 截图 `.tmp/diff-view-modes/`。
 */

const test = base.extend<{ world: World }>({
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

test.use({ viewport: { width: 1440, height: 900 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/diff-view-modes");

const GREEN = "rgb(223, 240, 226)";
const RED = "rgb(246, 224, 224)";
const FAINT_GREEN = "rgba(223, 240, 226, 0.4)";
const FAINT_RED = "rgba(246, 224, 224, 0.4)";

type Seen = {
  removed: number;
  added: number;
  /** 看得见的那几块各自算出来的底色、删除线（去重）。 */
  removedBg: string[];
  addedBg: string[];
  removedLine: string[];
};

/** 一块里看得见的红、绿各几块，各自的底色和删除线（真排版算出来的；看不见的不算）。 */
async function seen(root: Locator): Promise<Seen> {
  return root.evaluate((element) => {
    const visible = (kind: string) =>
      Array.from(element.querySelectorAll<HTMLElement>(`.diff-${kind}`)).filter((one) => one.checkVisibility() && (one.textContent ?? "").trim() !== "");
    const unique = (values: string[]) => [...new Set(values)];
    const removed = visible("removed");
    const added = visible("added");
    return {
      removed: removed.length,
      added: added.length,
      removedBg: unique(removed.map((one) => getComputedStyle(one).backgroundColor)),
      addedBg: unique(added.map((one) => getComputedStyle(one).backgroundColor)),
      removedLine: unique(removed.map((one) => getComputedStyle(one).textDecorationLine)),
    };
  });
}

/** 三档各该是什么样子。 */
function expectLook(got: Seen, view: "compare" | "new" | "old") {
  if (view === "compare") {
    expect(got.removed).toBeGreaterThan(0);
    expect(got.added).toBeGreaterThan(0);
    expect(got.addedBg).toEqual([GREEN]);
    expect(got.removedBg).toEqual([RED]);
    expect(got.removedLine).toEqual(["line-through"]);
  } else if (view === "new") {
    expect(got.removed).toBe(0);
    expect(got.added).toBeGreaterThan(0);
    expect(got.addedBg).toEqual([FAINT_GREEN]);
  } else {
    expect(got.added).toBe(0);
    expect(got.removed).toBeGreaterThan(0);
    expect(got.removedBg).toEqual([FAINT_RED]);
    expect(got.removedLine).toEqual(["none"]);
  }
}

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });
const position = (page: Page) => capsule(page).locator("span.tabular-nums");
const picker = (page: Page) => page.getByRole("button", { name: /^diff 怎么看：/ });
const manuscript = (page: Page) => page.getByRole("article", { name: "正文预览" });
const cardText = (page: Page) => page.locator("[data-live-card-text]");
const peek = (page: Page, itemId: string) => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] [data-card-peek]`);

const LABEL = { compare: "显示对照", new: "显示新版 +", old: "显示旧版 −" } as const;

/** 点开胶囊条上那颗、选一档：只点两下（开、选），不包重试。 */
async function choose(page: Page, view: keyof typeof LABEL) {
  await picker(page).click();
  const menu = page.getByRole("menu", { name: "diff 怎么看" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitemradio", { name: new RegExp(LABEL[view].replace("+", "\\+")) }).click();
  await expect(menu).toHaveCount(0);
  await expect(picker(page)).toHaveAccessibleName(`diff 怎么看：${LABEL[view]}`);
}

async function rootView(page: Page): Promise<string | null> {
  return page.evaluate(() => document.documentElement.getAttribute("data-diff-view"));
}

async function enterLive(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  // 重开页面以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  await expect(position(page)).toHaveText("1/2");
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("胶囊条上三档各切一次：正文、设定卡、提议卡都跟着换，量出来的底色是淡的那一档；刷新后还是上次那一种；退出 live 回到对照", async ({ page, world }) => {
  test.setTimeout(180_000);
  const [[textItem]] = await proposeToolRounds(world, {
    threadId: "e2e-diff-view-modes",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_text_change",
          args: { chapter_id: "c3", action: "replace_exact", exact_text: "被潮气浸透一角", new_text: "被潮气浸透半边", rationale: "正文一处" },
        },
        {
          tool: "propose_card",
          args: {
            action: "set_description",
            id: "k1",
            at: "origin",
            title: null,
            card_type: null,
            description: "巡夜司夜官。三年前曾在北衙抄档，肩上带伤。",
            exists_from: null,
            exists_until: null,
            rationale: "设定卡一格",
          },
        },
      ],
    ],
  });
  await enterLive(page);

  // —— 1/2 改正文：缺省显示对照 ——
  await expect(picker(page)).toHaveAccessibleName("diff 怎么看：显示对照");
  expect(await rootView(page)).toBeNull();
  await expect(manuscript(page).locator('[data-diff="added"]').first()).toBeVisible();
  expectLook(await seen(manuscript(page)), "compare");
  expectLook(await seen(peek(page, textItem)), "compare");

  // —— 显示新版 + ——
  await choose(page, "new");
  expect(await rootView(page)).toBe("new");
  expectLook(await seen(manuscript(page)), "new");
  expectLook(await seen(peek(page, textItem)), "new");
  // 读出来就是新版：按浏览器排出来的字比（`innerText`，藏起来的不算；`textContent` 照样带着藏起来的那一截）。
  await expect(manuscript(page)).toContainText("被潮气浸透半边。", { useInnerText: true });
  await shoot(page, "1-text-new.png");

  // —— 显示旧版 − ——
  await choose(page, "old");
  expect(await rootView(page)).toBe("old");
  expectLook(await seen(manuscript(page)), "old");
  expectLook(await seen(peek(page, textItem)), "old");
  await expect(manuscript(page)).toContainText("被潮气浸透一角。", { useInnerText: true });
  await shoot(page, "2-text-old.png");

  // —— 显示对照 ——
  await choose(page, "compare");
  expect(await rootView(page)).toBeNull();
  expectLook(await seen(manuscript(page)), "compare");

  // —— 2/2 改设定卡描述：三档各切一次 ——
  await capsule(page).getByRole("button", { name: "下一处", exact: true }).click();
  await expect(position(page)).toHaveText("2/2");
  await expect(cardText(page).locator("[data-diff]").first()).toBeVisible();
  expectLook(await seen(cardText(page)), "compare");
  for (const view of ["new", "old", "compare"] as const) {
    await choose(page, view);
    expectLook(await seen(cardText(page)), view);
    if (view === "new") await shoot(page, "3-card-new.png");
  }

  // —— 刷新：再进 live 还是上次那一种 ——
  await choose(page, "old");
  await page.reload();
  await enterLive(page);
  await expect(picker(page)).toHaveAccessibleName("diff 怎么看：显示旧版 −");
  expect(await rootView(page)).toBe("old");
  await expect(manuscript(page).locator('[data-diff="removed"]').first()).toBeVisible();
  expectLook(await seen(manuscript(page)), "old");

  // —— 退出 live：页面根上摘掉，协作栏那张卡回到对照（偏好还是旧版，下次进 live 照旧） ——
  await capsule(page).getByRole("button", { name: "退出 live mode" }).click();
  await expect(capsule(page)).toHaveCount(0);
  expect(await rootView(page)).toBeNull();
  expectLook(await seen(peek(page, textItem)), "compare");
});
