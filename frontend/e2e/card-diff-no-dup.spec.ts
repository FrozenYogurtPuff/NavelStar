import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/*
  live 预览设定卡时，改了的那一格只画 diff，原来的控件不再重复画（作者 10-15）：

  「设定卡中，现在修改的字段会冗余显示……现在上面有diff细节，下面又有之前的原文，冗余了。需要改成：未修改的控件、字段全部正常显示，修改的内容
  有对应的描述或者控件复现diff，对应原始控件在diff界面中直接不显示。也就是对应图里的情况的话，删去下面的文本框。」

  同一处还有一句：「适当放大设定卡的文本框高度，可以滚动看完的那种，参考现在「提议改成」栏的这种高度，风格不用借鉴。」

  样书第 3 章那段对话里一轮提一条 `propose_card`（真产品工具，`proposeToolRounds`），从胶囊条进 live，live 自己跳到世界观页沈砚（k1）那张卡。
  每条问三样：diff 在、改了的那一格原控件不在、没改的照常在；退出 live 后原控件回来、能改。真浏览器、真后端，不拦网络。截图在
  `.tmp/fe-card-diff-no-dup/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-card-diff-no-dup");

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

const main = (page: Page) => page.locator("[data-world-main]");
const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });
const description = (page: Page) => main(page).getByRole("textbox", { name: "描述" });
const marked = (root: Locator, kind: "added" | "removed") => root.locator(`[data-diff="${kind}"]`);

async function api(page: Page, world: World, method: "GET" | "PUT" | "PATCH", route: string, data?: unknown) {
  const response = await page.request.fetch(`${world.baseURL}/api${route}`, { method, data });
  expect(response.ok(), `${method} ${route} → ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

/** 样书第 3 章那段对话里提一条，回它的条目 id。 */
async function propose(world: World, threadId: string, args: Record<string, unknown>) {
  const [[itemId]] = await proposeToolRounds(world, {
    threadId,
    chapterId: "c3",
    rounds: [[{ tool: "propose_card", args: { ...args, rationale: "e2e" } }]],
  });
  expect(itemId).toBeTruthy();
}

/** 到第 3 章、从历史目录进这段对话，在胶囊条上进 live；live 跳到世界观页那张卡。 */
async function enterLive(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("complementary", { name: "统一侧边栏" }).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  // 「待处理」和「进入」在输入框上面那一条上（第二期 2c，~~协作栏最上面那条胶囊条~~）。
  const bar = page.locator("[data-proposal-bar]");
  await expect(bar.getByText("1 条待处理", { exact: true })).toBeVisible({ timeout: 60_000 });
  await bar.getByRole("button", { name: "进入 live mode" }).click();
  await expect(capsule(page).locator("[data-live-count]")).toHaveText("1/1");
  await expect(main(page)).toBeVisible();
  await expect(main(page).getByRole("textbox", { name: "设定标题" })).toHaveValue("沈砚");
}

async function exitLive(page: Page) {
  await capsule(page).getByRole("button", { name: "退出 live mode" }).click();
  await expect(capsule(page)).toHaveCount(0);
}

/** 截卡片那一栏（世界观页中间那一格），先把底下浮着的协作框藏一下（它压在中间那一栏下半截上），截完放回来。 */
async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  const hide = (hidden: boolean) =>
    page.evaluate((on) => {
      for (const dock of document.querySelectorAll<HTMLElement>("[data-collab-dock], [data-collab-fab]")) dock.style.visibility = on ? "hidden" : "";
    }, hidden);
  await hide(true);
  try {
    await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
  } finally {
    await hide(false);
  }
}

test("改描述：文本框不在、diff 画在它的位置上；说文本框那一版的那一行、对照上一版都不在；分类、登场退场照常；退出后文本框回来、能改", async ({
  page,
  world,
}) => {
  await propose(world, "e2e-nodup-description", {
    action: "set_description",
    id: "k1",
    at: "t3",
    description: "巡夜司最年轻的巡夜人，肩上带伤，查青绫纸那一夜起不再信名册。",
  });
  await enterLive(page);

  const diff = main(page).locator("[data-live-card-text]");
  await expect(diff).toBeVisible();
  await expect(diff).toContainText("提议改成（青绫抵司 这一版）");
  await expect(marked(diff, "added").first()).toBeVisible();
  // 变异点：描述那个文本框照旧画（diff 在上、原文在下），这里红。
  await expect(description(page)).toHaveCount(0);
  // 说文本框里那一版的话跟着文本框一起不画：k1 在「青绫抵司」有自己那一版，平时这里是「更新 · 删除当前版本」和「对照上一版」。
  await expect(main(page).getByRole("button", { name: "删除当前版本" })).toHaveCount(0);
  await expect(main(page).getByText(/^对照上一版/)).toHaveCount(0);
  // 没改的照常。
  await expect(main(page).getByLabel("分类", { exact: true })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "登场时间" })).toHaveText("初始");
  await expect(main(page).getByRole("button", { name: "退场时间" })).toHaveText("结束");
  await expect(main(page).locator("[data-live-existence]")).toHaveCount(0);

  // diff 那一块最矮同文本框最矮那一档（224），长了跟着内容长。量给报告：「提议改成」那一块此刻多高。
  // 外面那一框（`LiveHit`）带着最矮那一档；`data-live-card-text` 是它里面那一层（抬头 + diff）。
  const height = await diff.evaluate((node) => node.parentElement!.getBoundingClientRect().height);
  expect(height).toBeGreaterThanOrEqual(224 - 1);
  await mkdir(SHOTS, { recursive: true });
  await writeFile(resolve(SHOTS, "measure-description-diff.json"), JSON.stringify({ viewport: page.viewportSize(), diffBlockHeight: height }));
  await diff.scrollIntoViewIfNeeded();
  await shoot(page, "1-description-diff-only.png");

  await exitLive(page);
  await expect(main(page).locator("[data-live-card-text]")).toHaveCount(0);
  await expect(description(page)).toBeVisible();
  await expect(description(page)).toBeEditable();
  await expect(main(page).getByRole("button", { name: "删除当前版本" })).toBeVisible();
});

test("改登场：那一头只有 diff（初始 划掉、名册被点 绿），登场那颗钮不在；退场那颗钮照常；描述文本框照常；退出后钮回来、点得开", async ({
  page,
  world,
}) => {
  await propose(world, "e2e-nodup-existence", { action: "set_existence", id: "k1", at: "t2", exists_from: "t2", exists_until: "unchanged" });
  /*
    这一条量「diff 那一格和退场那颗钮在同一行」，按右栏 316 时的宽量：右栏缺省 11-14 起是 400（作者，单子 order-collab-layout-abcf · A），1440 时中间
    窄了 84，有 diff 的那一行（「初始 名册被点」比一颗钮宽）会折成两行——那是右栏加宽的后果，报告里给作者看了截图；这里照旧问排法本身。
    带迁移记号：没记号的 316 会被读成 400。作者 11-14 批的左侧导航又在最左边加了 68 宽的图标栏、左栏缺省 232 → 240，中间又窄 76——窗口跟着宽 76
    （1440 → 1516），中间和原来一样宽。
  */
  await page.setViewportSize({ width: 1516, height: 900 });
  await page.addInitScript(
    (key) => window.localStorage.setItem(key, JSON.stringify({ rightWidth: 316, rightWidthMigrated: true })),
    "navelstar.appearance.v1",
  );
  await enterLive(page);

  const from = main(page).locator('[data-live-existence="existsFrom"]');
  await expect(from).toBeVisible();
  await expect(marked(from, "removed")).toHaveText("初始");
  await expect(marked(from, "added")).toHaveText("名册被点");
  // 变异点：登场那一头 diff 和钮都画，这里红。
  await expect(main(page).getByRole("button", { name: "登场时间" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "退场时间" })).toHaveText("结束");
  await expect(main(page).locator('[data-live-existence="existsUntil"]')).toHaveCount(0);
  // 那一行下面不再另起一行摆前后。
  await expect(main(page).locator("[data-live-card-other]")).toHaveCount(0);
  await expect(description(page)).toBeVisible();
  await expect(main(page).getByLabel("分类", { exact: true })).toBeVisible();
  // 同一行、同一个高：diff 那一格和退场那颗钮上下对齐。
  const [diffBox, buttonBox] = await Promise.all([from.boundingBox(), main(page).getByRole("button", { name: "退场时间" }).boundingBox()]);
  expect(Math.abs(diffBox!.y + diffBox!.height / 2 - (buttonBox!.y + buttonBox!.height / 2))).toBeLessThanOrEqual(2);
  expect(Math.abs(diffBox!.height - buttonBox!.height)).toBeLessThanOrEqual(2);
  await shoot(page, "2-existence-diff-only.png");

  await exitLive(page);
  await expect(from).toHaveCount(0);
  const button = main(page).getByRole("button", { name: "登场时间" });
  await expect(button).toHaveText("初始");
  await button.click();
  await expect(page.getByRole("button", { name: "选择 初始" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("改字段值：只有「境界」那一格画 diff（炼气 划掉、金丹 绿），它的输入框不在；「阵营」照常是下拉；退出后输入框回来、能改", async ({
  page,
  world,
}) => {
  // 「人物」分类两格：单选「阵营」、任意值「境界」；沈砚最初那一份填上两格（同 `card-fields.spec.ts`，这里走接口）。
  const { cardCategories } = (await api(page, world, "GET", "/card-categories")) as {
    cardCategories: { id: string; kind: string; name: string }[];
  };
  const people = cardCategories.find((one) => one.kind === "concept" && one.name === "人物")!;
  await api(page, world, "PATCH", `/card-categories/${people.id}`, {
    fields: [
      {
        id: "01JCDD0000000000000000FACT",
        name: "阵营",
        type: "single",
        options: [
          { id: "01JCDD00000000000000000ZHG", label: "正派" },
          { id: "01JCDD00000000000000000FAN", label: "反派" },
        ],
      },
      { id: "01JCDD0000000000000000REAM", name: "境界", type: "text", options: [] },
    ],
  });
  await api(page, world, "PUT", "/cards/concept/k1/field-values", {
    timePointId: null,
    values: { "01JCDD0000000000000000FACT": "01JCDD00000000000000000ZHG", "01JCDD0000000000000000REAM": "炼气" },
  });
  await propose(world, "e2e-nodup-fields", { action: "set_fields", id: "k1", at: "t3", fields: { 境界: "金丹" } });
  await enterLive(page);

  const realm = main(page).locator('[data-card-field="01JCDD0000000000000000REAM"]');
  const shown = realm.locator("[data-live-card-field]");
  await expect(shown).toBeVisible();
  await expect(marked(shown, "removed")).toHaveText("炼气");
  await expect(marked(shown, "added")).toHaveText("金丹");
  await expect(realm.getByRole("textbox", { name: "境界" })).toHaveCount(0);
  // 「沿用最初」那一句说的是输入框里那个值，跟着不画。
  await expect(realm.locator("[data-card-field-from]")).toHaveCount(0);
  // 变异点：没改的字段也被藏了，这里红。
  const faction = main(page).getByRole("combobox", { name: "阵营" });
  await expect(faction).toBeVisible();
  await expect(faction).toHaveValue("01JCDD00000000000000000ZHG");
  // 只有那一格画 diff；~~字段那一块上面另铺一块「提议改这几格」~~。
  await expect(main(page).locator("[data-live-card-field]")).toHaveCount(1);
  await expect(main(page).getByText("提议改这几格")).toHaveCount(0);
  await expect(description(page)).toBeVisible();
  await expect(main(page).getByRole("button", { name: "登场时间" })).toBeVisible();
  await realm.scrollIntoViewIfNeeded();
  await shoot(page, "3-field-diff-only.png");

  await exitLive(page);
  const input = realm.getByRole("textbox", { name: "境界" });
  await expect(input).toBeVisible();
  await expect(input).toBeEditable();
  await expect(main(page).locator("[data-live-card-field]")).toHaveCount(0);
});

/*
  描述文本框放高（作者 10-15「适当放大设定卡的文本框高度，可以滚动看完的那种，参考现在「提议改成」栏的这种高度」）。「提议改成」那一块不定高、
  跟着内容长，所以文本框也跟着内容长（`field-sizing: content`）：最矮 224（原来的 `h-56`），最高窗口高的六成，再长在框里滚（`TensedEditor.tsx`
  的 `DESCRIPTION_HEIGHT`）。
*/
test("描述文本框：内容长时高到窗口高的六成（900 → 540，700 → 420）、框里能滚完、整页不被撑长；短的不矮于 224", async ({ page, world }) => {
  const long = Array.from({ length: 40 }, (_, at) => `第 ${at + 1} 行：沈砚在巡夜司的第 ${at + 1} 件事。`).join("\n");
  await api(page, world, "PUT", "/cards/concept/k1/text", { timePointId: null, text: long });
  await page.goto("/");
  await railItem(page, "设定卡").click();
  await page.locator('[data-world-list] [data-setting-row="k1"]').click();
  const rail = main(page).getByRole("group", { name: "版本轴" });
  await rail.getByRole("button", { name: /^查看 初始/ }).click();
  const box = description(page);
  await expect(box).toHaveValue(long);

  const measure = () =>
    box.evaluate((node) => ({
      height: node.getBoundingClientRect().height,
      scroll: node.scrollHeight,
      client: node.clientHeight,
      page: document.documentElement.scrollHeight,
      inner: window.innerHeight,
    }));
  let m = await measure();
  expect(Math.abs(m.height - 540), JSON.stringify(m)).toBeLessThanOrEqual(1);
  // 内容比框长：框里能滚完，整页不被撑长（世界观那一栏自己滚，页面本身不出竖滚动条）。
  expect(m.scroll, JSON.stringify(m)).toBeGreaterThan(m.client);
  expect(m.page, JSON.stringify(m)).toBeLessThanOrEqual(m.inner);
  await box.evaluate((node) => node.scrollTo({ top: node.scrollHeight }));
  await expect.poll(() => box.evaluate((node) => Math.round(node.scrollTop + node.clientHeight) >= node.scrollHeight - 1)).toBe(true);
  await box.evaluate((node) => node.scrollTo({ top: 0 }));
  await box.scrollIntoViewIfNeeded();
  await shoot(page, "4-description-tall-900.png");

  // 窗口矮：封顶跟着窗口走。
  await page.setViewportSize({ width: 1440, height: 700 });
  await expect.poll(async () => Math.round((await measure()).height)).toBe(420);
  m = await measure();
  expect(m.page, JSON.stringify(m)).toBeLessThanOrEqual(m.inner);

  // 短的：不矮于原来那一档（224）。
  await page.setViewportSize({ width: 1440, height: 900 });
  await box.fill("沈砚。");
  await expect.poll(async () => Math.round((await measure()).height)).toBe(224);
});
