import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startGatedWorld, startSampleWorld, type World } from "./lib/world";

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
 * 截图 `.tmp/fe-diff-landing/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-diff-landing");
/** 同 `src/landing.ts` 的 `LANDING_TOP`（e2e 不 import 产品代码，数抄在这里）。 */
const LANDING_TOP = 72;
const KEY = "navelstar.appearance.v1";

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

type Box = { x: number; y: number; width: number; height: number };
const bottom = (b: Box) => b.y + b.height;
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < bottom(b) && bottom(a) > b.y;

/** 一篇长资料：60 段，每段一句不同的话；改的是第 31 段（正中）。 */
const PARAGRAPHS = Array.from({ length: 60 }, (_, at) => `第${at + 1}条：夜漏尽时街使巡行，火起先告左右巡、再告金吾，文官私第非诏不得入，此为第${at + 1}条旧例。`);
const MATERIAL_BEFORE = PARAGRAPHS.join("\n");
const MATERIAL_AFTER = PARAGRAPHS.map((one, at) => (at === 30 ? "第31条：此条改过——夜禁之后坊门闭，巡夜司持鱼符方得出入。" : one)).join("\n");

async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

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

/** 创作页、第 3 章，打开那一轮（协作历史里那一条）。 */
async function openRound(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  return sidebar;
}

function card(sidebar: Locator, kind: string): Locator {
  return sidebar.locator(`li[data-card-kind="${kind}"] [data-card-title]`).first();
}

/**
 * 量落点：`mark` 在它最近那一层会滚的容器里看得见的那一截里、离顶 72±3（`exact`；滚不到那么远时不问）、正中打到的是它、不和顶栏 / live 卡
 * 抬头 / 底部协作栏相交。回那一层的 `scrollTop`。
 */
async function landed(page: Page, mark: Locator, what: string, exact = true): Promise<number> {
  await expect(mark, `${what}：改动没画出来`).toBeVisible();
  await settle(page);
  const seen = await mark.evaluate((node) => {
    const el = node as HTMLElement;
    let scroll: HTMLElement | null = null;
    for (let at = el.parentElement; at !== null; at = at.parentElement) {
      const style = getComputedStyle(at);
      if ((style.overflowY === "auto" || style.overflowY === "scroll") && at.scrollHeight > at.clientHeight + 1) {
        scroll = at;
        break;
      }
    }
    // 量改动的开头那一截（前 40 像素，比 40 矮就整个）：落点说的是「从哪儿开始」，比一屏还高的那一块（新添的一整张卡）整个露不出来。
    const whole = el.getBoundingClientRect();
    const r = { left: whole.left, top: whole.top, width: whole.width, height: Math.min(whole.height, 40), bottom: whole.top + Math.min(whole.height, 40) };
    if (scroll === null) return { error: "没有会滚的那一层" } as const;
    const box = scroll.getBoundingClientRect();
    const top = box.top + scroll.clientTop;
    const hit = document.elementFromPoint(r.left + Math.min(4, r.width / 2), r.top + Math.min(r.height / 2, 8));
    return {
      offset: r.top - top,
      inside: r.top >= top - 0.5 && r.bottom <= top + scroll.clientHeight + 0.5 && r.top >= 0 && r.bottom <= window.innerHeight,
      atEnd: scroll.scrollTop >= scroll.scrollHeight - scroll.clientHeight - 1,
      // 改动本来就在内容最上面那一截（离内容顶不到 72）：滚到 0 也摆不到离顶 72，停在 0 就对。
      atStart: scroll.scrollTop <= 0.5 && r.top - top < 72,
      scrollTop: scroll.scrollTop,
      hit: hit !== null && (el.contains(hit) || hit.contains(el)),
      hitWhat: hit === null ? null : `${hit.tagName.toLowerCase()}.${String(hit.className).slice(0, 40)}`,
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
    };
  });
  if ("error" in seen) throw new Error(`${what}：${seen.error}`);
  expect(seen.inside, `${what}：改动不在滚动区看得见的那一截里（${JSON.stringify(seen)}）`).toBe(true);
  expect(seen.hit, `${what}：改动被盖着（${JSON.stringify(seen)}）`).toBe(true);
  if (exact && !seen.atEnd && !seen.atStart) expect(Math.abs(seen.offset - LANDING_TOP), `${what}：落点离顶 ${seen.offset.toFixed(1)}，该是 ${LANDING_TOP}`).toBeLessThanOrEqual(3);
  for (const [name, locator] of [
    ["顶栏", page.locator("header").first()],
    ["live 卡抬头", page.locator("[data-live-head]")],
    ["底部协作栏", page.locator("[data-collab-dock]")],
  ] as const) {
    if ((await locator.count()) === 0) continue;
    const other = await locator.first().boundingBox();
    if (other !== null && other.height > 0) expect(overlaps(seen.rect, other), `${what}：改动和${name}相交`).toBe(false);
  }
  return seen.scrollTop;
}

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
  const panel = sidebar.getByRole("region", { name: "live mode 进度" });
  await expect(panel.getByText("待处理 2 条", { exact: true })).toBeVisible({ timeout: 60_000 });
  await panel.getByRole("button", { name: "进入 live mode" }).click();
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
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await page.getByRole("button", { name: "参考资料", exact: true }).click();
  await page.locator('[data-material-row="m1"]').click();
  await page.getByRole("button", { name: "展开参考资料正文全屏编辑" }).click();
  await expect(page.getByRole("region", { name: "参考资料正文文档" })).toBeVisible();
  await card(sidebar, "material.edit").click();
  const mark = page.getByRole("region", { name: "参考资料正文文档" }).getByLabel("正文预览").locator("[data-diff]").first();
  await expect(mark).toContainText("第31条");
  expect(await landed(page, mark, "单编"), "正文预览没滚").toBeGreaterThan(0);
});

/** 世界观页、设定卡那一段，开着 `id` 那一张卡，整栏滚到底（作者正在看卡的下面那一截）。回滚到底时的 `scrollTop`。 */
async function worldScrolledDown(page: Page, id: string): Promise<number> {
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await page.getByRole("button", { name: "设定卡", exact: true }).click();
  await page.locator(`[data-world-list] [data-setting-row="${id}"]`).click();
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
  await page.setViewportSize({ width: 1440, height: 560 });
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
  await page.setViewportSize({ width: 1440, height: 560 });
  await proposeToolRounds(world, {
    threadId: "e2e-landing-relation-remove",
    chapterId: "c3",
    rounds: [[{ tool: "propose_relation", args: { action: "remove", id: "rel1", a_id: null, b_id: null, value: null, card_type: null, description: null, directed: null, rationale: "关系删除" } }]],
  });
  const sidebar = await openRound(page);
  const before = await worldScrolledDown(page, "k1");
  await card(sidebar, "relation.remove").click();
  const row = page.locator('[data-world-list] [data-setting-row="rel1"]');
  await expect(row).toHaveAttribute("data-live-mark", "removed");
  expect(await landed(page, row, "关系删除"), "那一栏没动").toBeLessThan(before);
});

test("同一张卡上前一条改过的那一格还画着：胶囊从描述那一条换到这张卡的关系新增——落到下面关系那一段，不停在前一条的描述上", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 560 });
  await proposeToolRounds(world, {
    threadId: "e2e-landing-same-card",
    chapterId: "c3",
    rounds: [[
      { tool: "propose_card", args: { action: "set_description", id: "k1", at: "origin", description: "沈砚：巡夜司里最年轻的司吏，话少，记性极好。", exists_from: "unchanged", exists_until: "unchanged", rationale: "同一张卡的描述" } },
      RELATION_ADD,
    ]],
  });
  const sidebar = await openRound(page);
  const panel = sidebar.getByRole("region", { name: "live mode 进度" });
  await expect(panel.getByText("待处理 2 条", { exact: true })).toBeVisible({ timeout: 60_000 });
  await panel.getByRole("button", { name: "进入 live mode" }).click();
  await expect(page.locator("[data-world-main] [data-live-card-text]")).toBeVisible();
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

test("换过位置（协作栏在中间、世界观在右边那一格）：参考资料那一条同样落到中间那一段", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await writeLongMaterial(world);
  await proposeToolRounds(world, { threadId: "e2e-landing-swapped", chapterId: "c3", rounds: [[MATERIAL_EDIT]] });
  await page.goto("/");
  await page.evaluate((key) => window.localStorage.setItem(key, JSON.stringify({ panesSwapped: true })), KEY);
  const sidebar = await openRound(page);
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
    await page.setViewportSize({ width: 1440, height: 640 });
    await page.goto("/");
    await page.getByRole("button", { name: "创作" }).click();
    await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("请分两步处理这一段");
    await page.getByRole("button", { name: "发送" }).click();
    await world.waitForGate!();
    // 第一条（沈砚那张卡的描述）流过来：live 顺势亮它、换到世界观、落到改动上。
    const mark = page.locator("[data-world-main] [data-diff]").first();
    await expect(page.locator("[data-world-main]")).toContainText("闸前的第一条提议。");
    await landed(page, mark, "第一条", false);
    // 作者按一下胶囊（接管本轮：之后流过来的不再自动跳），把那一栏滚到底——改动整个滚出视野（还看得见的话，重落一次也不动，问不出拉没拉回）。
    await page.getByRole("button", { name: "下一处" }).click();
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
