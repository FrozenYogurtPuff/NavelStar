import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { clickRailPage, goTo, sidebarToggle } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  侧栏收起后留一条细竖条（作者 11-21：「侧边栏收起来改成不完全收起来，还有一个细长条上面只有icon+一个字，类似现在标签页栏收起来的显示状态。如果是章节列表可以是icon+数字」，
  单子 order-sidebar-strip，PLAN `worker-out/sidebar-strip/plan.md`）。真浏览器、真后端、样书。第 1 步骨架这一份问：

  - 开 / 收侧栏，两组整块不重挂：正文还是原来那个节点、滚到哪（scrollTop、同一段字离那一格顶上多远）不变、选区还在，协作框里没发出去的字还在。
    ~~收起时外面不套列表栏那一层、直接摆两组~~：开收那一下两组前面那一格换了类型，两组整块卸了重挂（51188a5 上这一条红在「正文不是原来那个节点」，CONTROL 11-21 要先钉住）。
  - 竖条摆在哪、多宽：1440×900，图标栏在上 / 在左，竖条 44 宽、贴着两组左边、和两组一样高；两组加起来 = 窗口 − 图标栏 − 44；「展开侧栏」在竖条最上面。
    底色同列表栏（CONTROL 11-21 照 PLAN 第 7 节定；缺省主题里标签栏那一色是它的别名，两条同色，见下面那一段）；左组也最小化时两条并排，侧栏那一条在左、中间一道边线。
  截图：收着、左组也最小化两条并排（`.tmp/sidebar-strip/`）。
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
const SHOTS = resolve(HERE, "../../.tmp/sidebar-strip");
const KEY = "navelstar.appearance.v1";

type Side = "left" | "right";
const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");
const listStrip = (page: Page): Locator => page.locator("[data-list-strip]");
const box = async (locator: Locator) => (await locator.boundingBox())!;

async function api(world: World, method: string, route: string, body?: unknown): Promise<void> {
  const answer = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(answer.ok, `${method} ${route} → ${answer.status}`).toBe(true);
}

const LONG = (tag: string) => Array.from({ length: 60 }, (_, at) => `第${at + 1}段：${tag}夜雨把青绫纸的边角泡软了，沈砚把它摊在灯下一寸一寸地看。`).join("\n");

async function putRail(page: Page, position: "top" | "left"): Promise<void> {
  await page.evaluate(
    ({ key, value }) => {
      const raw = window.localStorage.getItem(key);
      const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
      window.localStorage.setItem(key, JSON.stringify({ ...stored, railPosition: value }));
    },
    { key: KEY, value: position },
  );
  await page.reload();
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(720, 600);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const scroller = (page: Page): Locator => editor(page).locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')][1]");

/** 正文那一列此刻的样子：是不是打过记号的那个节点、滚到哪、「第 N 段」那一行离那一格顶上多远。 */
async function lookOf(page: Page, paragraph: string): Promise<{ same: boolean; top: number; offset: number }> {
  return scroller(page).evaluate((frame, wanted) => {
    const node = frame.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
      const at = text.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + 1);
      return {
        same: (node as HTMLElement & { __stripProbe?: boolean }).__stripProbe === true,
        top: frame.scrollTop,
        offset: range.getBoundingClientRect().top - frame.getBoundingClientRect().top,
      };
    }
    throw new Error(`没有「${wanted}」`);
  }, paragraph);
}

async function selectIn(page: Page, text: string): Promise<void> {
  await editor(page).evaluate((node, wanted) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let one = walker.nextNode(); one !== null; one = walker.nextNode()) {
      const at = one.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      (node as HTMLElement).focus();
      const range = document.createRange();
      range.setStart(one, at);
      range.setEnd(one, at + wanted.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`没有「${wanted}」`);
  }, text);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(text);
  await page.waitForTimeout(150);
}

const selectionNow = (page: Page) =>
  page.evaluate(() => {
    const selection = window.getSelection();
    const anchor = selection?.anchorNode ?? null;
    const inEditor = anchor !== null && (anchor instanceof Element ? anchor : anchor.parentElement)?.closest('[role="textbox"][aria-label="章节正文"]') !== null;
    return { inEditor, text: selection?.toString() ?? "" };
  });

test("开 / 收侧栏，两组整块不重挂：正文还是那个节点、滚到哪和选区不变，协作框里没发出去的字还在（~~收起时外面不套列表栏那一层~~，51188a5 上红）", async ({ page, world }) => {
  test.setTimeout(120_000);
  await api(world, "PUT", "/chapters/c1/text", { text: LONG("一") });
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await expect(group(page, "right").getByRole("tab", { name: "协作", exact: true })).toBeVisible();
  // 正文那个节点打一个记号（换了节点就没了）、滚下去、放一个选区；协作框里打一句不发。
  await editor(page).evaluate((node) => {
    (node as HTMLElement & { __stripProbe?: boolean }).__stripProbe = true;
  });
  await expect.poll(() => scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight), { message: "第 1 章不够长" }).toBeGreaterThan(950);
  await scroller(page).evaluate((el) => {
    el.scrollTop = 900;
  });
  await page.waitForTimeout(250);
  const draft = group(page, "right").getByRole("textbox", { name: "对这一章说点什么" });
  await draft.fill("还没发出去的一句");
  await selectIn(page, "第22段：一");
  const before = await lookOf(page, "第30段");
  expect(before.same).toBe(true);

  for (const state of ["collapse", "expand"] as const) {
    // 只认列表栏那一列在不在（竖条是这一单新加的，这一条在 51188a5 上也要跑得到「重挂没有」那一步）。
    await sidebarToggle(page, state).click();
    if (state === "collapse") await expect(listColumn(page)).toHaveCount(0);
    else await expect(listColumn(page)).toBeVisible();
    await page.waitForTimeout(300);
    const now = await lookOf(page, "第30段");
    expect(now.same, `${state === "collapse" ? "收起" : "展开"}以后正文不是原来那个节点（整块重挂了）`).toBe(true);
    expect(Math.abs(now.top - before.top), "滚到哪变了").toBeLessThanOrEqual(1);
    expect(Math.abs(now.offset - before.offset), "「第30段」离顶上多远变了").toBeLessThanOrEqual(1);
    expect(await selectionNow(page)).toEqual({ inEditor: true, text: "第22段：一" });
    await expect(draft).toHaveValue("还没发出去的一句");
  }
});

for (const position of ["top", "left"] as const) {
  test(`竖条摆在哪、多宽（图标栏在${position === "top" ? "上" : "左"}）：44 宽、贴着两组左边、和两组一样高，两组加起来 = 窗口 − 图标栏 − 44；「展开侧栏」在最上面；底色同列表栏；左组也最小化时两条并排`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto("/");
    await putRail(page, position);
    await expect(editor(page)).toBeVisible();
    const listColor = await listColumn(page).evaluate((node) => getComputedStyle(node).backgroundColor);
    await sidebarToggle(page, "collapse").click();
    await expect(listStrip(page)).toBeVisible();
    await page.waitForTimeout(250);

    const rail = position === "left" ? 68 : 0;
    const [strip, left, right] = [await box(listStrip(page)), await box(group(page, "left")), await box(group(page, "right"))];
    expect(Math.round(strip.width), "竖条不是 44 宽").toBe(44);
    expect(Math.round(strip.x), "竖条没摆在最左（图标栏右边）").toBe(rail);
    expect(Math.abs(strip.x + strip.width - left.x), "竖条没贴着左组").toBeLessThanOrEqual(1);
    expect(Math.abs(strip.y - left.y) <= 1 && Math.abs(strip.height - left.height) <= 1, "竖条和两组不一样高").toBe(true);
    expect(Math.abs(left.width + right.width - (1440 - rail - 44)), "两组加起来不是窗口 − 图标栏 − 44").toBeLessThanOrEqual(1);
    const expand = listStrip(page).getByRole("button", { name: "展开侧栏", exact: true });
    await expect(expand).toBeVisible();
    expect((await box(expand)).y - strip.y, "「展开侧栏」不在竖条最上面").toBeLessThan(12);
    expect(await listStrip(page).evaluate((node) => getComputedStyle(node).backgroundColor), "竖条底色不是列表栏那一色").toBe(listColor);
    if (position === "top") await shoot(page, "1-1440x900-顶部-侧栏收着.png");

    /*
      左组也最小化：两条并排，侧栏那一条在左、中间一道边线；侧栏那一条最上面是「展开侧栏」，左组那一条最上面是「还原」、里面没有「展开侧栏」。
      ~~两条不同色（侧栏那一条同列表栏、左组那一条同标签栏）~~：缺省主题里标签栏那一色（`--c-f3eee8`）本来就是列表栏那一色的别名（`index.css`，调色板收过），
      两条同色——只在「砚台」那一类主题里侧栏那一条跟着列表栏变（`theme/engine.ts` 的 `ZONE_SELECTORS.left`）。PLAN 第 7 节第 1 条的理由是错的，已报 CONTROL。
    */
    await page.getByRole("button", { name: "最小化左边标签栏", exact: true }).click();
    const minimized = page.locator('[data-tab-group="left"][data-tab-minimized]');
    await expect(minimized).toBeVisible();
    const [side, tabs] = [await box(listStrip(page)), await box(minimized)];
    expect(Math.abs(side.x + side.width - tabs.x), "侧栏那一条不在左组那一条左边、挨着").toBeLessThanOrEqual(1);
    expect([Math.round(side.width), Math.round(tabs.width)]).toEqual([44, 44]);
    expect(await listStrip(page).evaluate((node) => getComputedStyle(node).borderRightWidth), "两条中间没有边线").toBe("1px");
    await expect(minimized.getByRole("button", { name: "展开侧栏", exact: true })).toHaveCount(0);
    await expect(minimized.getByRole("button", { name: "还原左边标签栏", exact: true })).toBeVisible();
    if (position === "top") await shoot(page, "2-1440x900-顶部-左组也最小化两条并排.png");
    await minimized.getByRole("button", { name: "还原左边标签栏", exact: true }).click();
    await expand.click();
    await expect(listColumn(page)).toBeVisible();
  });
}

/*
  第 2 步：正文页章树交给竖条的那一份（`VariantAWrite.tsx` 的 `StructureTree`）。样书卷一 c1–c6、卷二 c7–c8：一章一颗「正文图标 + 章号」，卷和卷之间一道线；点第 5 章正文切到
  第 5 章（同点章树那一行，开一个新标签）。
*/
const stripOrder = (page: Page) =>
  listStrip(page)
    .locator("[data-strip-item], [data-strip-break]")
    .evaluateAll((all) => all.map((one) => (one.hasAttribute("data-strip-break") ? "—" : (one.textContent ?? ""))));

test("正文：竖条里一章一颗「图标 + 章号」、卷和卷之间一道线、当前那一章亮；悬停写「第5章 火班」，点了正文切到第 5 章", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await sidebarToggle(page, "collapse").click();
  await expect.poll(() => stripOrder(page)).toEqual(["1", "2", "3", "4", "5", "6", "—", "7", "8"]);
  await expect(listStrip(page).locator('[data-strip-item][aria-current="true"]')).toHaveAttribute("title", "第1章 入司");
  await shoot(page, "3-1440x900-正文收着.png");
  const fifth = listStrip(page).getByRole("button", { name: "第5章 火班", exact: true });
  await expect(fifth).toHaveAttribute("title", "第5章 火班");
  await fifth.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("火班");
  await expect(fifth).toHaveAttribute("aria-current", "true");
});

/*
  310 章（PLAN 第 3.2 节）：开着第 287 章收起，第 287 章那一颗整颗在竖条看得见的那一截里（当前那一条滚进眼前）；换到第 1 章那个标签（不经竖条点，Playwright 点竖条会先替它滚），
  第 1 章那一颗也滚进来。
*/
async function inView(page: Page, title: string): Promise<boolean> {
  return listStrip(page).evaluate((strip, wanted) => {
    const items = strip.querySelector<HTMLElement>("[data-list-strip-items]")!;
    const chip = [...items.querySelectorAll<HTMLElement>("[data-strip-item]")].find((one) => one.getAttribute("title") === wanted);
    if (chip === undefined) return false;
    const a = chip.getBoundingClientRect();
    const f = items.getBoundingClientRect();
    return a.top >= f.top - 0.5 && a.bottom <= f.bottom + 0.5;
  }, title);
}

test("310 章：开着第 287 章收起，那一颗在竖条看得见的那一截里；换回第 1 章那个标签，第 1 章那一颗也滚进来", async ({ page, world }) => {
  test.setTimeout(180_000);
  for (let at = 0; at < 302; at += 1) {
    // 章 id 要是 ULID（后端 `_validate_id`）：22 位固定头 + 4 位序号。
    await api(world, "POST", "/chapters", { id: `01M5HS0000000000000000${String(at).padStart(4, "0")}`, volumeId: "v2", position: 2 + at, title: `长夜${at + 1}`, text: "一段。" });
  }
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  // 第 287 章 = 样书 8 章之后的第 279 章。
  await listColumn(page).getByText("长夜279", { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("长夜279");
  await sidebarToggle(page, "collapse").click();
  await expect(listStrip(page).locator("[data-strip-item]")).toHaveCount(310);
  await expect(listStrip(page).locator('[data-strip-item][aria-current="true"]')).toHaveAttribute("title", "第287章 长夜279");
  await expect.poll(() => inView(page, "第287章 长夜279"), { message: "第 287 章那一颗不在竖条看得见的那一截里" }).toBe(true);
  expect(await inView(page, "第1章 入司")).toBe(false);
  await shoot(page, "4-1440x900-310章收着滚到第287章.png");
  await page.getByRole("tab", { name: "1 入司", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("入司");
  await expect.poll(() => inView(page, "第1章 入司"), { message: "换回第 1 章，那一颗没滚进来" }).toBe(true);
});

/*
  第 2 步：大纲页卷与章交给竖条的那一份（`VolumesWorkbench.tsx`）：一章一颗「大纲图标 + 章号」、卷和卷之间一道线；「筛选章节」里留着字照样全量（框不进竖条，PLAN 第 0 节第 2 条）。
*/
test("大纲：竖条里一章一颗、卷和卷之间一道线；「筛选章节」里留着字收起，竖条照样全量", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await goTo(page, "大纲");
  const rail = page.getByRole("complementary", { name: "卷与章" });
  await rail.getByRole("textbox", { name: "筛选章节" }).fill("没有这一章");
  await expect(rail.getByText("没有对得上的章。").first()).toBeVisible();
  await sidebarToggle(page, "collapse").click();
  await expect.poll(() => stripOrder(page)).toEqual(["1", "2", "3", "4", "5", "6", "—", "7", "8"]);
  await expect(listStrip(page).getByRole("button", { name: "第3章 青绫纸", exact: true })).toBeVisible();
  await expect(listStrip(page)).toHaveAttribute("aria-label", "侧栏：卷与章");
});

/*
  第 4 步：设定卡、参考资料交给竖条的那一份（`VariantA.tsx` 的 `WorldWorkbench`、`WorldSettingRail.tsx`）。卡片那一段竖条从上到下就是展开时那一列从上到下（同一份
  `groupCardRows`），概念卡绿点、关系卡琥珀点；点一张关系卡，中间换成它。参考资料一份一颗。
*/
test("设定卡：竖条从上到下同展开时那一列、组和组之间一道线；点一张关系卡中间换成它；参考资料一份一颗", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await goTo(page, "设定卡");
  const expanded = await listColumn(page)
    .locator("[data-setting-row]")
    .evaluateAll((rows) => rows.map((row) => `${(row as HTMLElement).dataset.cardKind}:${(row as HTMLElement).dataset.settingRow}`));
  expect(expanded.length).toBeGreaterThan(4);
  await sidebarToggle(page, "collapse").click();
  const keys = () =>
    listStrip(page)
      .locator("[data-strip-item]")
      .evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.stripItem ?? ""));
  await expect.poll(keys).toEqual(expanded);
  await expect.poll(() => listStrip(page).locator("[data-strip-break]").count()).toBe(1);
  await shoot(page, "5-1440x900-设定卡收着.png");
  const relation = listStrip(page).locator('[data-strip-item^="relation:"]').first();
  const wanted = (await relation.getAttribute("title")) ?? "";
  await relation.click();
  await expect(relation).toHaveAttribute("aria-current", "true");
  await expect(page.locator("[data-tab-group] [role=\"tab\"][aria-selected=\"true\"]").first()).toBeVisible();
  expect(wanted).toMatch(/→/);

  await goTo(page, "参考资料");
  await expect(listStrip(page)).toHaveAttribute("aria-label", "侧栏：参考资料");
  await expect.poll(() => listStrip(page).locator("[data-strip-item]").count()).toBeGreaterThan(1);
  await expect(listStrip(page).locator('[data-strip-item][aria-current="true"]')).toHaveCount(1);
});

/*
  第 6 步：历史收着那一张截图（CONTROL 11-21「PLAN 回复」要的五张之一）。历史的清单是 fe 那一支交的（`history/HistoryPanel.tsx`），条目细节在下面「各页交的条目」那一条和
  vitest；这里只存几份、收起，竖条条数同展开时那几行，截一张。
*/
test("历史收着：竖条条数同展开时那几行（「当前」+ 存的几份），截一张", async ({ page, world }) => {
  for (const label of ["开头那一版", "改完第二章", "收尾前"]) await api(world, "POST", "/history", { label });
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await clickRailPage(page, "历史");
  // 存的那一份（`收尾前 手动 …`）。~~/收尾前/~~：打开书不再多打一份「当天第一次改动前」（BACKUP2 第 2 条），「当前」那一行写的是「与「收尾前」相同」，两行都对得上。
  await expect(listColumn(page).getByRole("option", { name: /收尾前 手动/ })).toBeVisible();
  const options = await listColumn(page).getByRole("option").count();
  await sidebarToggle(page, "collapse").click();
  await expect(listStrip(page)).toHaveAttribute("aria-label", "侧栏：历史");
  await expect(listStrip(page).locator("[data-strip-item]")).toHaveCount(options);
  await expect(listStrip(page).locator('[data-strip-item][aria-current="true"]')).toHaveAttribute("title", "当前");
  await shoot(page, "6-1440x900-历史收着.png");
});

/*
  各页交的条目：故事线、时序图、时间轴、历史、设置、调试（单子 order-sidebar-strip 第 3、5 步，fe 那一支；PLAN 第 1.2 / 1.4 / 1.5 / 1.8 / 1.9 / 1.10 节）。
  每页：图标栏点开那一页、收起侧栏，竖条里是那几条（字、悬停的全名、当前那一条），文字筛选不照、分段照着；点一条，展开回去那一行是选中的那一行。
  条目的图标、分隔线、每一种的细节在 vitest（`tabs/listStripPlanPages.test.tsx`、`history/HistoryPanel.test.tsx`、`debug/DebugPage.test.tsx`）。
*/
test.describe("各页交的条目（故事线 / 时序图 / 时间轴 / 历史 / 设置 / 调试）", () => {
  const chips = (page: Page): Locator => listStrip(page).locator("[data-strip-item]");
  const titlesOf = (page: Page) => chips(page).evaluateAll((all) => all.map((one) => (one as HTMLElement).title));
  const keysOf = (page: Page) => chips(page).evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.stripItem ?? ""));
  const marksOf = (page: Page) => chips(page).evaluateAll((all) => all.map((one) => one.lastElementChild?.textContent ?? ""));
  const currentOf = (page: Page) => chips(page).evaluateAll((all) => all.filter((one) => one.getAttribute("aria-current") === "true").map((one) => (one as HTMLElement).title));
  const chip = (page: Page, title: string): Locator => listStrip(page).locator(`[data-strip-item][title="${title}"]`);

  async function collapse(page: Page): Promise<void> {
    await sidebarToggle(page, "collapse").click();
    await expect(listStrip(page)).toBeVisible();
    await expect(listColumn(page)).toHaveCount(0);
  }
  async function expand(page: Page): Promise<void> {
    await sidebarToggle(page, "expand").click();
    await expect(listColumn(page)).toBeVisible();
  }
  async function start(page: Page): Promise<void> {
    await page.goto("/");
    await expect(editor(page)).toBeVisible();
  }

  test("故事线：「全部」+ 每条线，筛选框里的字不照；点一条线，展开回去那一行选中、框里的字还在", async ({ page }) => {
    await start(page);
    await goTo(page, "故事线");
    const filterBox = listColumn(page).getByLabel("筛选故事线");
    await filterBox.fill("北衙");
    await expect(listColumn(page).getByRole("button", { name: /^主线/ })).toHaveCount(0);
    await collapse(page);
    await expect(listStrip(page)).toHaveAttribute("aria-label", "侧栏：故事线");
    expect(await titlesOf(page)).toEqual(["全部", "主线", "北衙旧案"]);
    expect(await marksOf(page)).toEqual(["全", "主", "北"]);
    expect(await currentOf(page)).toEqual(["全部"]);
    await chip(page, "北衙旧案").click();
    await expect(chip(page, "北衙旧案")).toHaveAttribute("aria-current", "true");
    await expand(page);
    await expect(filterBox).toHaveValue("北衙");
    await expect(listColumn(page).getByRole("button", { name: /^北衙旧案/ })).toHaveAttribute("aria-pressed", "true");
  });

  test("时序图：每条线一条，当前是选中的线；点另一条，展开回去那一行选中", async ({ page }) => {
    await start(page);
    await goTo(page, "时序图");
    await expect(listColumn(page).locator("[data-chronology-line]")).toHaveCount(2);
    await collapse(page);
    await expect(listStrip(page)).toHaveAttribute("aria-label", "侧栏：时序图");
    expect(await titlesOf(page)).toEqual(["主线", "北衙旧案"]);
    expect(await currentOf(page)).toEqual(["主线"]);
    await chip(page, "北衙旧案").click();
    await expect(chip(page, "北衙旧案")).toHaveAttribute("aria-current", "true");
    await expand(page);
    await expect(listColumn(page).locator('[data-chronology-line="l2"]')).toHaveAttribute("aria-pressed", "true");
  });

  test("时间轴：分段照着、筛选框不照（竖条 = 那一档框里没字时展开的那几行）；悬停带路径；点文件夹收 / 开它并选中", async ({ page }) => {
    await start(page);
    await goTo(page, "时间轴");
    const rows = () => listColumn(page).locator("[data-row-id]").evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.rowId ?? ""));
    await listColumn(page).getByRole("button", { name: "有节点", exact: true }).click();
    const withNodes = await rows();
    expect(withNodes.length).toBeGreaterThan(0);
    await listColumn(page).getByLabel("筛选时间点").fill("青绫");
    expect(await rows()).not.toEqual(withNodes);
    await collapse(page);
    await expect(listStrip(page)).toHaveAttribute("aria-label", "侧栏：时间轴");
    expect(await keysOf(page)).toEqual(withNodes);
    await expand(page);
    await listColumn(page).getByLabel("筛选时间点").fill("");
    await listColumn(page).getByRole("button", { name: "全部", exact: true }).click();
    await collapse(page);
    expect(await keysOf(page)).toEqual(["sf1", "t0", "sf2", "t1", "t2", "sf3", "t3", "t4", "t5", "sf4"]);
    await expect(chip(page, "卷一 · 青绫 / 青绫案发 / 青绫抵司")).toHaveCount(1);
    await chip(page, "卷一 · 青绫 / 青绫案发").click();
    await expect(chip(page, "卷一 · 青绫 / 青绫案发")).toHaveAttribute("aria-current", "true");
    expect(await keysOf(page)).toEqual(["sf1", "t0", "sf2", "t1", "t2", "sf3", "sf4"]);
    await expand(page);
    expect(await rows()).toEqual(["sf1", "t0", "sf2", "t1", "t2", "sf3", "sf4"]);
  });

  test("历史：「当前」+ 每一份（字写时分），当前是「当前」；点一份，展开回去那一行选中", async ({ page, world }) => {
    await api(world, "POST", "/history", { label: "竖条里点的那一份" });
    await start(page);
    await clickRailPage(page, "历史");
    // 存的那一份；「当前」那一行写的是「与「竖条里点的那一份」相同」（BACKUP2 第 2 条以后打开书不再多打一份），不能两行都对上。
    const saved = listColumn(page).getByRole("option", { name: /竖条里点的那一份 手动/ });
    await expect(saved).toBeVisible();
    const options = await listColumn(page).getByRole("option").count();
    await collapse(page);
    await expect(listStrip(page)).toHaveAttribute("aria-label", "侧栏：历史");
    await expect(chips(page)).toHaveCount(options);
    expect((await titlesOf(page))[0]).toBe("当前");
    expect((await marksOf(page))[0]).toBe("当");
    expect(await currentOf(page)).toEqual(["当前"]);
    const mine = listStrip(page).locator("[data-strip-item]").filter({ has: page.locator("xpath=self::*[contains(@title, '竖条里点的那一份')]") });
    await expect(mine).toHaveCount(1);
    expect(await mine.evaluate((one) => one.lastElementChild?.textContent ?? "")).toMatch(/^\d\d:\d\d$/);
    await mine.click();
    await expect(mine).toHaveAttribute("aria-current", "true");
    await expand(page);
    await expect(saved).toHaveAttribute("aria-selected", "true");
  });

  test("设置：每一类一条，当前是开着的那一类，搜索框不照；点「外观」，中间换成外观", async ({ page }) => {
    await start(page);
    await clickRailPage(page, "设置");
    await listColumn(page).getByLabel("搜索设置").fill("外观");
    await collapse(page);
    await expect(listStrip(page)).toHaveAttribute("aria-label", "侧栏：设置");
    // 「在 AI 工具里连接」紧跟「模型」（MCP 第一步 1b）；「关于」排最后（EXP-BATCH46 第 2 条）。
    // 「快捷键」（FINDWRITE 第 6 节）在「作品文件夹」后面、「开发者」前面；「用量」（EXPORTUSE）紧跟「作品文件夹」。
    expect(await titlesOf(page)).toEqual(["写作守则", "外观", "正文排版", "模型", "在 AI 工具里连接", "技能", "智能体人设", "作品文件夹", "用量", "快捷键", "开发者", "关于"]);
    expect(await currentOf(page)).toEqual(["模型"]);
    await chip(page, "外观").click();
    await expect(page.getByRole("heading", { level: 1, name: "外观", exact: true })).toBeVisible();
    await expand(page);
    await expect(listColumn(page).locator('[data-settings-category="appearance"]')).toHaveAttribute("aria-current", "page");
  });

  test("调试：竖条里的轮次 = 展开时那几行（样书没有协作对话时只有「展开侧栏」）", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("navelstar.developer.v1", JSON.stringify({ on: true })));
    await start(page);
    await clickRailPage(page, "调试");
    await expect(listColumn(page).getByText(/正在读取/)).toHaveCount(0);
    const rounds = await listColumn(page).locator("[data-debug-round]").evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.debugRound ?? ""));
    await collapse(page);
    await expect(listStrip(page)).toHaveAttribute("aria-label", "侧栏：调试");
    expect(await keysOf(page)).toEqual(rounds);
    await expect(listStrip(page).getByRole("button", { name: "展开侧栏", exact: true })).toBeVisible();
  });
});
