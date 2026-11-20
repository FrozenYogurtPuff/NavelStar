import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { sidebarToggle } from "./lib/nav";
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
