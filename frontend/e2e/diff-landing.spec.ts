import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { card, landed, openRound, settle } from "./lib/landing";
import { proposeToolRounds, startGatedWorld, startSampleWorld, type World } from "./lib/world";
import { putCollabOn, railItem, sameRoomAsLeftRail } from "./lib/nav";
import { openCapsule } from "./lib/proposalBar";

/**
 * 换到一条提议时，主界面落到那一条第一处改动上（作者 10-12：「diff mode里预览部分，直接移动到出现diff的部分：如参考资料中中间才出现diff，
 * 点击卡片时，显示参考资料页，viewport从出现diff那段开始」，`src/landing.ts`）。真浏览器、样例书、真跑 `/agent/chat` 造的提议。
 *
 * 每一条都量同一件事（`landed`）：第一处带颜色的改动（的开头那一截，前 40 像素）在它那一层滚动区看得见的那一截里、离顶 `LANDING_TOP`（72）上下 3 像素以内（滚得到的
 * 话：改动本来就在内容最上面那一截、或者在最底下滚到头了，不问）、正中那一点打到的就是它（没有东西盖着），和顶栏、live 卡抬头、底部协作栏的矩形都不相交；那一层真滚过了。
 *
 * - 参考资料（作者的例子）：一篇长资料（正文比窗口高两倍多），改动在中间一段，画在资料卡那个定高的正文框里。从创作页点协作历史里那张卡、
 *   用 live 胶囊换过来，各一遍；换过位置（世界观在右边那一格）再一遍。
 * - 参考资料开着单编（正文全屏）时点那张卡：正文预览自己落（令牌递给 `PreviewManuscript`）。
 * - 设定卡（描述）、新添的卡、关系删除（只在清单那一行上罩红）：作者在世界观页滚到了下面，点那条提议，那一栏回到改动 / 那一行。
 * - 同一张卡上两条（先改描述、再新添关系）：胶囊换到第二条时前一条那一格还画着、排在前面，落点认的是正看着的这一条（`data-live-faint`）。
 * - 关系（设定卡下面那一段）：从创作页点过去，改动在卡下面、第一屏以外。
 * - 生成中：落过一次以后作者接管、把改动滚出视野，后面的提议和字流进来，位置不被拉回。
 * - 同一条连点两下（live 面板上点正亮着的那一行）、胶囊走开又走回来，各落一次（中间作者手动滚走过）。不走「再点一次协作历史里那张卡」：
 *   再点亮着的那张卡是熄掉（现有的规矩，这一单不动）。
 *
 * 截图 `.tmp/fe-diff-landing/`。量法（`landed`）、打开那一轮、找卡在 `lib/landing.ts`（章树、快速道、时间轴、故事线大纲那几条
 * `diff-landing-rails.spec.ts` 用同一份）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-diff-landing");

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

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

/** 一篇长资料：60 段，每段一句不同的话；改的是第 31 段（正中）。 */
const PARAGRAPHS = Array.from({ length: 60 }, (_, at) => `第${at + 1}条：夜漏尽时街使巡行，火起先告左右巡、再告金吾，文官私第非诏不得入，此为第${at + 1}条旧例。`);
const MATERIAL_BEFORE = PARAGRAPHS.join("\n");
const MATERIAL_AFTER = PARAGRAPHS.map((one, at) => (at === 30 ? "第31条：此条改过——夜禁之后坊门闭，巡夜司持鱼符方得出入。" : one)).join("\n");

async function writeLongMaterial(world: World) {
  const patched = await fetch(`${world.backendBase}/materials/m1`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body: MATERIAL_BEFORE }),
  });
  expect(patched.status).toBe(200);
}

const MATERIAL_EDIT = {
  tool: "propose_material",
  args: { action: "edit", id: "m1", title: null, body: MATERIAL_AFTER, use_when: null, after_id: null, rationale: "资料中间那一段" },
};
const TEXT_CHANGE = {
  tool: "propose_text_change",
  args: { chapter_id: "c3", action: "replace_exact", exact_text: "被潮气浸透一角", new_text: "被雨气浸透了半边", rationale: "正文一处" },
};
const RELATION_ADD = {
  tool: "propose_relation",
  args: { action: "add", id: null, a_id: "k1", b_id: "k4", value: "旧识", card_type: "", description: "", directed: false, rationale: "卡下面那一段" },
};

/** 资料卡那个定高的正文框、里面第一处带颜色的改动（第 31 段整段改碎了，原段红、删除线在上——第一块是它）。 */
const materialBox = (page: Page) => page.locator("[data-live-material-body]");
const materialMark = (page: Page) => materialBox(page).locator("[data-diff]").first();

test("参考资料（作者的例子）：长资料中间一段改了，从创作页点协作历史里那张卡——换到世界观那一张，正文框滚到那一段", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await writeLongMaterial(world);
  await proposeToolRounds(world, { threadId: "e2e-landing-material", chapterId: "c3", rounds: [[MATERIAL_EDIT]] });
  const sidebar = await openRound(page);
  await card(sidebar, "material.edit").click();
  await expect(page.locator("[data-world-main]")).toBeVisible();
  await expect(materialMark(page)).toContainText("第31条");
  const top = await landed(page, materialMark(page), "点卡");
  expect(top, "正文框没滚（改动在中间，该滚过去）").toBeGreaterThan(0);
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "1-material-card.png"), animations: "disabled" });
});

test("参考资料：live 胶囊从创作页那一条换过来，同样落到中间那一段", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await writeLongMaterial(world);
  await proposeToolRounds(world, { threadId: "e2e-landing-capsule", chapterId: "c3", rounds: [[TEXT_CHANGE, MATERIAL_EDIT]] });
  const sidebar = await openRound(page);
  const panel = sidebar.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入审阅提议" }).click();
  // 头一条是正文那一处，停在创作页；下一处换到世界观那一份资料。
  await expect(page.getByLabel("正文预览")).toBeVisible();
  await page.getByRole("button", { name: "下一处" }).click();
  await expect(page.locator("[data-world-main]")).toBeVisible();
  await expect(materialMark(page)).toContainText("第31条");
  expect(await landed(page, materialMark(page), "胶囊换过来")).toBeGreaterThan(0);
});

test("参考资料单编（正文全屏）：开着全屏点那张卡，正文预览滚到中间那一段", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await writeLongMaterial(world);
  await proposeToolRounds(world, { threadId: "e2e-landing-document", chapterId: "c3", rounds: [[MATERIAL_EDIT]] });
  const sidebar = await openRound(page);
  await page.getByRole("button", { name: "参考资料", exact: true }).click();
  await page.locator('[data-material-row="m1"]').click();
  await page.getByRole("button", { name: "展开参考资料正文全屏编辑" }).click();
  await expect(page.getByRole("region", { name: "参考资料正文文档" })).toBeVisible();
  await card(sidebar, "material.edit").click();
  const mark = page.getByRole("region", { name: "参考资料正文文档" }).getByLabel("正文预览").locator("[data-diff]").first();
  await expect(mark).toContainText("第31条");
  expect(await landed(page, mark, "单编"), "正文预览没滚").toBeGreaterThan(0);
});

/** `row` 有没有整个落在离它最近的那一层会滚的容器看得见的那一截里（量「点之前它不在」用：不在才问得出落没落）。没有会滚的那一层算在。 */
async function inItsScroller(row: Locator): Promise<boolean> {
  return row.evaluate((node) => {
    const r = node.getBoundingClientRect();
    for (let at = node.parentElement; at !== null; at = at.parentElement) {
      const style = getComputedStyle(at);
      if ((style.overflowY === "auto" || style.overflowY === "scroll") && at.scrollHeight > at.clientHeight + 1) {
        const box = at.getBoundingClientRect();
        return r.top >= box.top + at.clientTop - 0.5 && r.bottom <= box.top + at.clientTop + at.clientHeight + 0.5;
      }
    }
    return true;
  });
}

/** 样书里这几张卡的名字（标签上那几个字）。 */
const CARD_NAME: Record<string, string> = { k1: "沈砚", k3: "青绫纸" };

/** 世界观页、设定卡那一段，开着 `id` 那一张卡，整栏滚到底（作者正在看卡的下面那一截）。回滚到底时的 `scrollTop`。 */
async function worldScrolledDown(page: Page, id: string): Promise<number> {
  await page.getByRole("button", { name: "设定卡", exact: true }).click();
  await page.locator(`[data-world-list] [data-setting-row="${id}"]`).click();
  /*
    等这张卡那个标签选中（每张卡一个标签，作者 11-15 批的标签页）再滚：开新标签、挂上新的一页，旧那一页卸掉。~~点完马上滚~~：点一行原来是先换会话、下一拍才切
    标签，滚的那一下赶上换页，滚的是要卸掉的那一页（整门槛 @90be8ac 读回 0）；产品那边改成同一下点击里就切好（`TabsProvider` 的「会话 → 标签」），这里照样等。
  */
  await expect(page.getByRole("tab", { name: CARD_NAME[id], exact: true, selected: true })).toBeVisible();
  const scroller = page.getByTestId("world-list-scroll");
  const at = await scroller.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
    return node.scrollTop;
  });
  expect(at, "那一栏滚不动：窗口太高，问不出落没落").toBeGreaterThan(150);
  return at;
}

test("设定卡（描述）：作者在世界观页滚到了卡的下面一截，点那条提议——那一栏滚回到描述那一处", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 560 });
  await proposeToolRounds(world, {
    threadId: "e2e-landing-card",
    chapterId: "c3",
    rounds: [[{ tool: "propose_card", args: { action: "set_description", id: "k3", at: "origin", description: "青绫纸：北衙内库旧纸，浆里掺了胶，遇潮起皱。", exists_from: "unchanged", exists_until: "unchanged", rationale: "设定卡" } }]],
  });
  const sidebar = await openRound(page);
  const before = await worldScrolledDown(page, "k3");
  await card(sidebar, "card.description").click();
  const mark = page.locator("[data-world-main] [data-diff]").first();
  await expect(mark).toBeVisible();
  expect(await landed(page, mark, "设定卡描述"), "那一栏没动").toBeLessThan(before);
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "4-card-description.png"), animations: "disabled" });
});

test("新添的卡：作者在世界观页滚到了卡的下面一截，点「新添一张卡」那条提议——那一栏回到新卡那一张的顶上", async ({ page, world }) => {
  /*
    ~~560~~ 360：作者 11-14 批的左侧导航把清单挪进常驻的列表栏，`world-list-scroll` 里只剩中间那张卡（原来清单和卡一起在这一层里滚，清单把它撑得
    比窗口高）；新添的那一张不长，560 时这一层不会滚，问不出「回没回到顶上」。窗口高只是这个前提要的。
  */
  await page.setViewportSize({ width: 1440, height: 360 });
  await proposeToolRounds(world, {
    threadId: "e2e-landing-new-card",
    chapterId: "c3",
    rounds: [[{ tool: "propose_card", args: { action: "add", id: null, at: null, title: "落点新人物", card_type: "人物", description: "新添的一张。", exists_from: null, exists_until: null, rationale: "新添的卡" } }]],
  });
  const sidebar = await openRound(page);
  const before = await worldScrolledDown(page, "k1");
  await card(sidebar, "card.add").click();
  const mark = page.locator("[data-world-main] [data-proposed-card]");
  await expect(mark).toContainText("落点新人物");
  expect(await landed(page, mark, "新添的卡"), "那一栏没动").toBeLessThan(before);
});

test("关系删除（只在清单那一行上罩红）：作者滚到了下面，点那条提议——落到清单里那一行", async ({ page, world }) => {
  /*
    作者 11-14 批的左侧导航：清单在常驻的列表栏里、自己滚，不再和设定卡一起在 `world-list-scroll` 里滚。~~量 `world-list-scroll` 滚回来没有~~
    ——量列表栏落没落到那一行。~~560~~ 400：样书清单只有 5 张卡 2 条关系，560 时关系那一行在列表栏第一屏里，问不出落没落。
    作者 11-19 起图标栏缺省在上：窗口照「图标栏在左、1440 × 400」那一块一样大开（`sameRoomAsLeftRail`：1372 × 458），前提和判据都不改（直接开 1440 × 400 时
    「点之前那一行不在第一屏」那个前提不成立了）。
  */
  await page.setViewportSize(sameRoomAsLeftRail(1440, 400));
  await proposeToolRounds(world, {
    threadId: "e2e-landing-relation-remove",
    chapterId: "c3",
    rounds: [[{ tool: "propose_relation", args: { action: "remove", id: "rel1", a_id: null, b_id: null, value: null, card_type: null, description: null, directed: null, rationale: "关系删除" } }]],
  });
  const sidebar = await openRound(page);
  await worldScrolledDown(page, "k1");
  const row = page.locator('[data-world-list] [data-setting-row="rel1"]');
  expect(await inItsScroller(row), "点之前那一行就在列表栏第一屏里：窗口太高，问不出落没落").toBe(false);
  await card(sidebar, "relation.remove").click();
  await expect(row).toHaveAttribute("data-live-mark", "removed");
  expect(await landed(page, row, "关系删除"), "列表栏没动").toBeGreaterThan(0);
});

test("同一张卡上前一条改过的那一格还画着：胶囊从描述那一条换到这张卡的关系新增——落到下面关系那一段，不停在前一条的描述上", async ({ page, world }) => {
  // ~~560~~ 400：关系那一段要在第一屏以外才问得出落没落。原来 560 时它被浮着的输入框盖着、算看不见；输入框挪进协作栏（作者 11-14（单子 order-collab-layout-abcf · A））以后
  // 560、460 时它都整个看得见（离那一栏顶 316），落点照规矩不动这一层。窗口高只是这个前提要的。
  /*
    作者 11-14 批的左侧导航又拆了 68 高的顶栏，那一栏高了 69：第一条（描述）落到离顶 72 以后，绿影离顶 316，400 时整个看得见、落点照规矩不动
    （探针量过：换到第二条以后这一栏一笔 `scrollTop` 都没写）。~~窗口再矮 70~~（330 时协作栏装不下那一轮的卡——胶囊条挪进了协作栏最上面那一行，
    协作栏比那一栏矮 36）——第一条落完以后作者把那一栏滚回顶上（绿影离内容顶 699，在第一屏下面），再换到第二条；给沈砚先挂两条关系，卡长一截，
    落到绿影时滚得到离顶 72（不挂的话滚到底也差一百来像素）。
  */
  await page.setViewportSize({ width: 1440, height: 400 });
  for (const [id, other, value] of [
    ["01M3TNMY2N3FBYJEHS6M3VQR11", "k3", "持有"],
    ["01M3TNMY2N3FBYJEHS6M3VQR12", "k5", "旧债"],
  ] as const) {
    const made = await fetch(`${world.backendBase}/relations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, aId: "k1", bId: other, type: "", value, description: "先挂上的一条，让关系那一段长一截。" }),
    });
    expect(made.ok, `POST /relations → ${made.status}`).toBe(true);
  }
  await proposeToolRounds(world, {
    threadId: "e2e-landing-same-card",
    chapterId: "c3",
    rounds: [[
      { tool: "propose_card", args: { action: "set_description", id: "k1", at: "origin", description: "沈砚：巡夜司里最年轻的司吏，话少，记性极好。", exists_from: "unchanged", exists_until: "unchanged", rationale: "同一张卡的描述" } },
      RELATION_ADD,
    ]],
  });
  const sidebar = await openRound(page);
  const panel = sidebar.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入审阅提议" }).click();
  await expect(page.locator("[data-world-main] [data-live-card-text]")).toBeVisible();
  await settle(page);
  const room = await page.getByTestId("world-list-scroll").evaluate((node) => {
    node.scrollTop = 0;
    return { range: node.scrollHeight - node.clientHeight, height: node.clientHeight };
  });
  // 滚回顶上：绿影在第一屏下面才问得出落没落；滚得动的余量够把它摆到离顶 72（离内容顶 699 − 72）。
  expect(room.range, `那一栏滚不到绿影离顶 72：${JSON.stringify(room)}`).toBeGreaterThan(699 - 72);
  await page.getByRole("button", { name: "下一处" }).click();
  const ghost = page.locator("[data-world-main] [data-live-ghost]").first();
  await expect(ghost).toContainText("北衙");
  // 前一条那一格还画着（浅的那几层），排在关系那一段前面。
  await expect(page.locator("[data-world-main] [data-live-card-text]")).toBeVisible();
  expect(await landed(page, ghost, "同一张卡的下一条")).toBeGreaterThan(0);
});

test("关系（设定卡下面那一段）：从创作页点过去，改动在第一屏以外——那一栏滚到它", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 640 });
  await proposeToolRounds(world, { threadId: "e2e-landing-relation", chapterId: "c3", rounds: [[RELATION_ADD]] });
  const sidebar = await openRound(page);
  await card(sidebar, "relation.add").click();
  const mark = page.locator("[data-world-main] [data-live-ghost]").first();
  await expect(mark).toContainText("北衙");
  const top = await landed(page, mark, "关系");
  expect(top, "那一栏没滚（关系那一段在卡下面）").toBeGreaterThan(0);
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "2-relation.png"), animations: "disabled" });
});

// ~~协作栏在中间、世界观在右边那一格~~：标签页里换过位置是两组整组对换（作者 11-15）。
test("换过位置（协作在左组、世界观在右组）：参考资料那一条同样落到中间那一段", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await writeLongMaterial(world);
  await proposeToolRounds(world, { threadId: "e2e-landing-swapped", chapterId: "c3", rounds: [[MATERIAL_EDIT]] });
  /*
    换过位置：开那一轮以后点互换钮，协作到左组、页面到右组，再点卡上 ↗（`putCollabOn`）。~~开书前存 panesSwapped~~：没刷新那一下根本不读，`openRound` 自己
    再开一次书时读回来的是标签记录、不换位置。
  */
  const sidebar = await openRound(page);
  await putCollabOn(page, "left");
  await card(sidebar, "material.edit").click();
  await expect(page.locator('[data-swap-cell="center"] [data-world-main]')).toBeVisible();
  await expect(materialMark(page)).toContainText("第31条");
  expect(await landed(page, materialMark(page), "换过位置")).toBeGreaterThan(0);
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "3-material-swapped.png"), animations: "disabled" });
});

test("同一条连点两下：live 面板上点正亮着的那一行、再点一下，各落一次；胶囊走开又走回来也落（中间作者手动滚走过）", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await writeLongMaterial(world);
  await proposeToolRounds(world, { threadId: "e2e-landing-twice", chapterId: "c3", rounds: [[TEXT_CHANGE, MATERIAL_EDIT]] });
  const sidebar = await openRound(page);
  await card(sidebar, "material.edit").click();
  await expect(materialMark(page)).toContainText("第31条");
  const first = await landed(page, materialMark(page), "点卡");
  const scrollAway = () =>
    materialBox(page).evaluate((node) => {
      node.scrollTop = 0;
    });
  // 认令牌不认内容：同一条、同样的字，点一下就再落一下（作者滚走之后点回来，正是这个用法）。
  const row = sidebar.locator('[data-live-queue-row][aria-current="step"]');
  for (const what of ["面板上点它一下", "再点一下"]) {
    await scrollAway();
    expect(await materialBox(page).evaluate((node) => node.scrollTop)).toBe(0);
    await row.click();
    expect(Math.abs((await landed(page, materialMark(page), what)) - first), `${what}：没落回那一段`).toBeLessThanOrEqual(2);
  }
  // 胶囊：走到正文那一条（换到创作页），再走回来——又落一次。
  await scrollAway();
  await page.getByRole("button", { name: "上一处" }).click();
  await expect(page.getByLabel("正文预览")).toBeVisible();
  await page.getByRole("button", { name: "下一处" }).click();
  await expect(materialMark(page)).toContainText("第31条");
  expect(Math.abs((await landed(page, materialMark(page), "走开又走回来")) - first)).toBeLessThanOrEqual(2);
});

const gated = base.extend<{ world: World }>({
    world: async ({}, use) => {
      const world = await startGatedWorld();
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

gated("生成中：落过一次以后作者接管、把改动滚出视野，后面的提议和字流进来，位置不被拉回", async ({ page, world }) => {
    /*
      ~~640~~ → 560：作者 10-15 起设定卡改描述时只画 diff、文本框不画（`TensedEditor.tsx`），那一栏比原来短了一截（少了文本框、版本说明、对照上一版），
      640 高的窗口滚到底改动还在视野里，下面「滚出视野」那个前提立不住。窗口高只是这个前提要的，不是这一条要问的东西。
      ~~560~~ → 460：各滚动区不再为浮着的输入框垫那一截（作者 11-14，单子 order-collab-layout-abcf · A），那一栏又短了一截，同一个理由。
      ~~460~~ → 390：作者 11-14 批的左侧导航拆了 68 高的顶栏，那一栏高了 69，同一个理由。
    */
    await page.setViewportSize({ width: 1440, height: 390 });
    await page.goto("/");
    await railItem(page, "正文").click();
    await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("请分两步处理这一段");
    await page.getByRole("button", { name: "发送" }).click();
    await world.waitForGate!();
    // 第一条（沈砚那张卡的描述）流过来：live 顺势亮它、换到世界观、落到改动上。
    const mark = page.locator("[data-world-main] [data-diff]").first();
    await expect(page.locator("[data-world-main]")).toContainText("闸前的第一条提议。");
    await landed(page, mark, "第一条", false);
    // 作者按一下胶囊（接管本轮：之后流过来的不再自动跳），把那一栏滚到底——改动整个滚出视野（还看得见的话，重落一次也不动，问不出拉没拉回）。
    // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
    await (await openCapsule(page)).getByRole("button", { name: "下一处" }).click();
    const scroller = page.getByTestId("world-list-scroll");
    const held = await scroller.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
      return node.scrollTop;
    });
    const out = await mark.evaluate((node) => {
      const r = node.getBoundingClientRect();
      const box = document.querySelector<HTMLElement>('[data-testid="world-list-scroll"]')!.getBoundingClientRect();
      return r.bottom <= box.top || r.top >= box.bottom;
    });
    expect(out, "滚到底了改动还在视野里：窗口太高，问不出「拉没拉回」").toBe(true);
    world.releaseGate!();
    // 第二条和收尾那句话流进来。
    await expect(page.getByText("两条提议都已完成。")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("complementary", { name: "统一侧边栏" }).getByText("放行后的第二条提议。").first()).toBeVisible({ timeout: 30_000 });
    for (let at = 0; at < 10; at += 1) await settle(page);
    expect(await scroller.evaluate((node) => node.scrollTop), "流进来的字把位置拉回去了").toBe(held);
});
