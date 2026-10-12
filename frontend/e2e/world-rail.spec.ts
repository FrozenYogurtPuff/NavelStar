import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { modelProbeSettled } from "./lib/floatList";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 世界观页的左栏也能拖宽、和创作页 / 故事计划几页共用一个宽（作者 10-12：「故事计划几页的左栏能拖宽，并且和创作页共用同一个宽度：世界观的
 * 页面也这样改下啊」）。~~世界观清单定宽 340~~。真浏览器、真鼠标拖那条边，量 `aside` 的矩形：
 *
 * - 在哪一页拖（创作页、世界观总览、世界观单编），换到别的页都是这个宽；刷新还在；换过位置照样。
 * - 没换位置时总览是清单和设定卡一起在外面那一层滚：滚下去一截，拖动边在看得见的那一截上照样抓得到，拖的时候跟着鼠标、宽度照样变，
 *   滚动位置不动。
 * - 最窄：共用的宽是 180 时世界观画 224（`WORLD_RAIL_FLOOR`：关系那一行两头的名字），存的不改、拖不窄；224 时清单不横向溢出、按钮不露出
 *   栏外、字没截，卡片 / 资料那一行的字和 ↗ × 两两不相交，关系那一行两头的名字都露出头一个字和省略号，和右边那一格不相交。
 *
 * 截图 `.tmp/fe-world-rail/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-world-rail");
/** 世界观清单最窄画多宽（`src/variants/VariantA.tsx` 的 `WORLD_RAIL_FLOOR`，e2e 不 import 产品代码，抄在这里）。 */
const WORLD_FLOOR = 224;
const KEY = "navelstar.appearance.v1";

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

type Box = { x: number; y: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到这个元素（不在屏幕上？）");
  return found;
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
const rightOf = (b: Box) => b.x + b.width;

const rail = (page: Page) => page.locator("aside[data-float-rail]");
const handle = (page: Page) => page.getByRole("separator", { name: "调整左侧栏宽度" });

type Where = "创作" | "故事线" | "世界观总览" | "世界观单编";

async function go(page: Page, where: Where) {
  if (where === "创作") {
    await page.getByRole("button", { name: "创作", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
    return;
  }
  if (where === "故事线") {
    await page.getByRole("button", { name: "故事计划", exact: true }).click();
    await page.getByRole("button", { name: "故事线", exact: true }).click();
    await expect(page.locator('[data-pane-fit="故事线"]')).toBeVisible();
    return;
  }
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  const exit = page.getByRole("button", { name: "退出参考资料正文全屏编辑" });
  if (where === "世界观总览") {
    if (await exit.isVisible()) await exit.click();
    await page.getByRole("button", { name: "设定卡", exact: true }).click();
    await expect(page.locator('[data-pane-fit="世界观"]')).toBeVisible();
    return;
  }
  if (!(await exit.isVisible())) {
    await page.getByRole("button", { name: "参考资料", exact: true }).click();
    await page.getByRole("button", { name: "展开参考资料正文全屏编辑" }).click();
  }
  await expect(page.getByRole("region", { name: "参考资料正文文档" })).toBeVisible();
}

/** 左栏右边那一格：创作页是章树后面那一列，故事线是那一块，世界观总览是设定卡那一块，单编是正文那一块。 */
function rightCell(page: Page, where: Where): Locator {
  if (where === "创作") return page.locator("aside[data-float-rail] + *");
  if (where === "故事线") return page.locator('[data-pane-fit="故事线"]');
  if (where === "世界观总览") return page.locator('[data-pane-fit="世界观"]');
  return page.getByRole("region", { name: "参考资料正文文档" });
}

async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

async function railWidth(page: Page): Promise<number> {
  return Math.round((await box(rail(page))).width);
}

async function storedLeft(page: Page): Promise<number | undefined> {
  return page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").leftWidth, KEY);
}

async function setStored(page: Page, patch: Record<string, unknown>) {
  await page.evaluate(
    ({ key, patch }) => {
      const held = JSON.parse(window.localStorage.getItem(key) ?? "{}");
      window.localStorage.setItem(key, JSON.stringify({ ...held, ...patch }));
    },
    { key: KEY, patch },
  );
  await page.reload();
}

/**
 * 拖动边上**看得见的那一截**的正中（热区可能比视口高：没换位置的总览里它和那一行一样高，滚下去以后上面一截在视口外），并问那一点打到的
 * 是不是它——「滚到哪里都抓得到」。
 */
async function grabPoint(page: Page): Promise<{ x: number; y: number }> {
  const point = await handle(page).evaluate((node) => {
    const r = node.getBoundingClientRect();
    let top = Math.max(r.top, 0);
    let bottom = Math.min(r.bottom, window.innerHeight);
    for (let at = node.parentElement; at !== null && at !== document.body; at = at.parentElement) {
      // `display: contents` 那几层（换过位置时的 `world-list-scroll`）不出盒子，矩形全是 0，不裁东西。
      const style = getComputedStyle(at);
      if (style.overflowY === "visible" || style.display === "contents") continue;
      const clip = at.getBoundingClientRect();
      top = Math.max(top, clip.top);
      bottom = Math.min(bottom, clip.bottom);
    }
    const x = r.left + r.width / 2;
    const y = (top + bottom) / 2;
    return { x, y, hit: bottom - top > 20 && document.elementFromPoint(x, y) === node };
  });
  expect(point.hit, `拖动边看得见的那一截正中打不到它：${JSON.stringify(point)}`).toBe(true);
  return { x: point.x, y: point.y };
}

/** 真鼠标把左栏那条边拖到 `width` 宽。 */
async function dragRailTo(page: Page, width: number) {
  const now = await railWidth(page);
  const { x, y } = await grabPoint(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + (width - now) / 2, y, { steps: 4 });
  await page.mouse.move(x + (width - now), y, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(700, 5);
}

/** 量一遍世界观的左栏：不横滚、控件不露出栏外、按钮上的字没截、和右边那一格不相交；关系那一行两头的名字露出头一个字和省略号。 */
async function worldRailFits(page: Page, where: Where, label: string) {
  await settle(page);
  const seen = await rail(page).evaluate((root) => {
    const rr = root.getBoundingClientRect();
    const describe = (one: Element) => `${one.tagName.toLowerCase()}「${(one.getAttribute("aria-label") ?? one.textContent ?? "").trim().slice(0, 14)}」`;
    const scrolls: string[] = [];
    const outside: string[] = [];
    const clipped: string[] = [];
    for (const one of [root, ...root.querySelectorAll<HTMLElement>("*")]) {
      if (one.closest("[data-resize-handle]") !== null) continue;
      const r = one.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (/(auto|scroll)/.test(getComputedStyle(one).overflowX) && one.scrollWidth > one.clientWidth + 1) scrolls.push(`${describe(one)} ${one.scrollWidth}>${one.clientWidth}`);
      if (/^(BUTTON|INPUT|SELECT|TEXTAREA|LABEL)$/.test(one.tagName) && (r.left < rr.left - 0.5 || r.right > rr.right + 0.5)) outside.push(describe(one));
      if (one.tagName === "BUTTON" && one.scrollWidth > one.clientWidth + 1) clipped.push(`${describe(one)} ${one.scrollWidth}>${one.clientWidth}`);
    }
    // 关系那一行（「沈砚 —怀疑→ 程录事」）：两头的名字是 `truncate`，放不下时至少头一个字整个露着、后面还露出一截省略号（看得出被截了）。
    const names: string[] = [];
    for (const line of root.querySelectorAll<HTMLElement>("[data-relation-line]")) {
      for (const name of [line.firstElementChild, line.lastElementChild] as HTMLElement[]) {
        if (name.scrollWidth <= name.clientWidth) continue;
        const text = name.firstChild;
        if (text === null || text.nodeType !== Node.TEXT_NODE) continue;
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        const glyph = range.getBoundingClientRect();
        const r = name.getBoundingClientRect();
        if (glyph.right > r.right + 0.5 || r.width < glyph.width + 1.5) names.push(`「${name.textContent}」宽 ${r.width.toFixed(1)}，头一个字 ${glyph.width.toFixed(1)}`);
      }
    }
    return { scrolls, outside, clipped, names, page: document.documentElement.scrollWidth > window.innerWidth };
  });
  expect(seen.scrolls, `${label}：横着滚了`).toEqual([]);
  expect(seen.outside, `${label}：控件露出栏外`).toEqual([]);
  expect(seen.clipped, `${label}：按钮上的字被截了`).toEqual([]);
  expect(seen.names, `${label}：关系那一行的名字被挤没了`).toEqual([]);
  expect(seen.page, `${label}：整页横滚`).toBe(false);
  expect(overlaps(await box(rail(page)), await box(rightCell(page, where))), `${label}：和右边那一格相交`).toBe(false);
}

/** 悬停在一行上：行里的字和 ↗、× 三者两两不相交，都在栏里。 */
async function rowActionsClear(page: Page, row: Locator, text: Locator, arrow: Locator, remove: Locator, label: string) {
  await row.hover();
  await expect.poll(() => remove.evaluate((el) => getComputedStyle(el).opacity), { message: `${label}：× 没出来` }).toBe("1");
  const railBox = await box(rail(page));
  const [t, a, x] = [await box(text), await box(arrow), await box(remove)];
  expect(overlaps(t, a), `${label}：字和 ↗ 相交`).toBe(false);
  expect(overlaps(t, x), `${label}：字和 × 相交`).toBe(false);
  expect(overlaps(a, x), `${label}：↗ 和 × 相交`).toBe(false);
  for (const one of [t, a, x]) expect(rightOf(one), `${label}：露出栏外`).toBeLessThanOrEqual(rightOf(railBox));
}

test("创作页拖到 300 → 世界观总览、单编都是 300；在世界观总览拖到 260 → 创作页、故事线 260，刷新还是；在单编拖一次 → 总览、创作页跟着", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await go(page, "创作");
  await modelProbeSettled(page);

  // —— 缺省：世界观也是 232（~~340~~），挂着拖动边。——
  for (const where of ["世界观总览", "世界观单编"] as const) {
    await go(page, where);
    expect(await railWidth(page), where).toBe(232);
    await expect(handle(page), `${where}：左栏有拖动边`).toBeVisible();
  }

  // —— 创作页拖到 300：世界观总览、单编都是 300。——
  await go(page, "创作");
  await dragRailTo(page, 300);
  expect(await railWidth(page)).toBe(300);
  expect(await storedLeft(page)).toBe(300);
  await settle(page);
  await page.screenshot({ path: resolve(SHOTS, "1-write-300.png"), animations: "disabled" });
  for (const where of ["世界观总览", "世界观单编"] as const) {
    await go(page, where);
    expect(await railWidth(page), where).toBe(300);
    await settle(page);
    await page.screenshot({ path: resolve(SHOTS, `1-${where}-300.png`), animations: "disabled" });
  }

  // —— 在世界观总览拖到 260：回创作页、故事线是 260；刷新之后还是 260。——
  await go(page, "世界观总览");
  await dragRailTo(page, 260);
  expect(await railWidth(page)).toBe(260);
  expect(await storedLeft(page)).toBe(260);
  for (const where of ["创作", "故事线"] as const) {
    await go(page, where);
    expect(await railWidth(page), where).toBe(260);
  }
  await page.reload();
  for (const where of ["创作", "世界观总览"] as const) {
    await go(page, where);
    expect(await railWidth(page), `刷新后 ${where}`).toBe(260);
  }

  // —— 在单编拖一次（到 280）：总览、创作页都跟着。——
  await go(page, "世界观单编");
  expect(await railWidth(page)).toBe(260);
  await dragRailTo(page, 280);
  expect(await railWidth(page)).toBe(280);
  for (const where of ["世界观总览", "创作"] as const) {
    await go(page, where);
    expect(await railWidth(page), where).toBe(280);
  }
});

test("换过位置：在世界观总览、单编各拖一次，宽度照样共用；清单贴着窗口左边，协作栏从它右沿起", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await setStored(page, { panesSwapped: true });
  await go(page, "世界观总览");
  expect(await railWidth(page)).toBe(232);

  await dragRailTo(page, 320);
  expect(await railWidth(page)).toBe(320);
  const list = await box(rail(page));
  const collab = await box(page.getByRole("complementary", { name: "统一侧边栏" }));
  expect(Math.round(list.x)).toBe(0);
  expect(Math.round(collab.x)).toBe(Math.round(rightOf(list)));
  for (const where of ["创作", "故事线", "世界观单编"] as const) {
    await go(page, where);
    expect(await railWidth(page), `换过 ${where}`).toBe(320);
  }
  await settle(page);
  await page.screenshot({ path: resolve(SHOTS, "2-swapped-世界观单编-320.png"), animations: "disabled" });

  await dragRailTo(page, 250);
  expect(await railWidth(page)).toBe(250);
  expect(await storedLeft(page)).toBe(250);
  for (const where of ["世界观总览", "创作"] as const) {
    await go(page, where);
    expect(await railWidth(page), `换过 ${where}`).toBe(250);
  }
  await go(page, "世界观总览");
  await settle(page);
  await page.screenshot({ path: resolve(SHOTS, "2-swapped-世界观总览-250.png"), animations: "disabled" });
});

test("没换位置：总览滚下去一截再拖——拖动边在看得见的那一截上抓得到，拖的时候跟着鼠标，宽度照样变，滚动位置不动", async ({ page }) => {
  // 矮一点的窗口、协作栏拖宽到 700（设定卡那一块窄、卡长），「沈砚」那张卡挂着两条关系；清单用搜索筛到只剩「沈砚」那几行（短）。滚到底时
  // 清单整个在视口上面、看得见的那一截里只有设定卡——拖动边要是只和清单一样高（那一栏没撑满那一行），这时就抓不到。~~滚到六成~~：清单
  // 比滚过的那一截长，还露着一截，这一条没撑满也照样绿（刀 K5 量出来的）。
  await page.setViewportSize({ width: 1440, height: 640 });
  await page.goto(world.baseURL);
  await setStored(page, { rightWidth: 700 });
  await go(page, "世界观总览");
  await page.locator("[data-world-list]").getByRole("button", { name: "沈砚", exact: true }).click();
  await expect(page.locator('[data-world-main] input[aria-label="设定标题"]')).toHaveValue("沈砚");
  await page.getByPlaceholder("搜索设定与参考资料").fill("沈砚");
  await expect(page.locator("[data-world-list]").getByRole("button", { name: "北衙", exact: true })).toHaveCount(0);
  const scroller = page.getByTestId("world-list-scroll");
  const before = await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return { top: el.scrollTop, height: el.clientHeight, range: el.scrollHeight - el.clientHeight };
  });
  expect(before.top, `总览滚不动：${JSON.stringify(before)}`).toBeGreaterThan(200);
  // 清单整个滚到视口上面去了（书改了、卡变短，会红在这一句，不会悄悄变成「清单还露着、没撑满也绿」）。
  const listBottom = await page.locator("[data-world-list]").evaluate((el) => el.getBoundingClientRect().bottom);
  const scrollerTop = (await box(scroller)).y;
  expect(listBottom, "清单还露在视口里，滚得不够").toBeLessThan(scrollerTop);
  // 拖动边比视口高（它和那一行一样高），顶上那一截已经滚到视口外面。
  const tall = await box(handle(page));
  expect(tall.y, "拖动边的顶该在视口上面").toBeLessThan(0);

  const start = await railWidth(page);
  expect(start).toBe(232);
  const { x, y } = await grabPoint(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  // 拖到半路：边跟着鼠标（热区正中、栏的右沿都在鼠标那一列），那一点打到的还是它。
  await page.mouse.move(x + 20, y, { steps: 4 });
  await page.mouse.move(x + 34, y, { steps: 4 });
  const mid = await box(handle(page));
  const midRail = await box(rail(page));
  // 鼠标坐标落到整像素上，差一两个像素。
  expect(Math.abs(mid.x + mid.width / 2 - (x + 34)), "拖到半路，拖动边没跟着鼠标").toBeLessThanOrEqual(2);
  expect(Math.abs(rightOf(midRail) - (x + 34)), "拖到半路，栏的右沿没跟着鼠标").toBeLessThanOrEqual(2);
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute("data-resize-handle") ?? null, { x: x + 34, y })).toBe("left");
  await page.mouse.move(x + (300 - start), y, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(700, 5);

  expect(await railWidth(page)).toBe(300);
  expect(await storedLeft(page)).toBe(300);
  const after = await scroller.evaluate((el) => el.scrollTop);
  expect(Math.abs(after - before.top), `滚动位置变了：${before.top} → ${after}`).toBeLessThanOrEqual(1);
  const edge = await box(handle(page));
  expect(Math.abs(edge.x + edge.width / 2 - rightOf(await box(rail(page)))), "松手后拖动边不在栏的右沿上").toBeLessThanOrEqual(2);
  // 还在原来那一截上，再拖一次照样抓得到（往回拖到 260）。
  await dragRailTo(page, 260);
  expect(await railWidth(page)).toBe(260);
  await page.screenshot({ path: resolve(SHOTS, "3-overview-scrolled-260.png"), animations: "disabled" });
});

for (const swapped of [false, true]) {
  test(`最窄（${swapped ? "换过位置" : "没换位置"}）：创作页拖到 180 → 世界观画 ${WORLD_FLOOR}、存的不改、拖不窄；清单四处（卡片、分类、参考资料、单编）放得下，行上的字和 ↗ × 不相交`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(world.baseURL);
    if (swapped) await setStored(page, { panesSwapped: true });
    await go(page, "创作");
    await dragRailTo(page, 120);
    expect(await storedLeft(page)).toBe(180);
    expect(await railWidth(page)).toBe(180);

    await go(page, "世界观总览");
    expect(await railWidth(page)).toBe(WORLD_FLOOR);
    expect(await storedLeft(page)).toBe(180);
    // 在世界观上往窄里拖：拖不动、存的不改。
    await dragRailTo(page, 200);
    expect(await railWidth(page)).toBe(WORLD_FLOOR);
    expect(await storedLeft(page)).toBe(180);

    await page.getByRole("tab", { name: "卡片", exact: true }).click();
    await worldRailFits(page, "世界观总览", "卡片");
    const settingRow = (id: string) => page.locator(`[data-world-list] [data-setting-row="${id}"]`);
    for (const id of ["k4", "rel1"]) {
      const row = settingRow(id);
      const holder = row.locator("xpath=..");
      await rowActionsClear(
        page,
        row,
        row.locator(":scope > span").nth(1),
        holder.locator("[data-row-actions] > *").first(),
        holder.getByRole("button", { name: /^删除 / }),
        `卡片 ${id}`,
      );
    }
    await settingRow("rel1").hover();
    await page.screenshot({ path: resolve(SHOTS, `4-floor-${swapped ? "swapped" : "usual"}-cards.png`), animations: "disabled" });

    await page.getByRole("tab", { name: "分类", exact: true }).click();
    await worldRailFits(page, "世界观总览", "分类");

    await page.getByRole("button", { name: "参考资料", exact: true }).click();
    await expect(page.locator("[data-material-row]").first()).toBeVisible();
    await worldRailFits(page, "世界观总览", "参考资料");
    const material = page.locator("[data-material-row]").first();
    const holder = material.locator("xpath=..");
    await rowActionsClear(page, material, material.locator(":scope > span").nth(1), holder.locator(":scope > span[aria-hidden]").first(), holder.getByRole("button", { name: /^删除 / }), "资料");

    await go(page, "世界观单编");
    expect(await railWidth(page)).toBe(WORLD_FLOOR);
    await worldRailFits(page, "世界观单编", "单编");
    await page.mouse.move(700, 5);
    await page.screenshot({ path: resolve(SHOTS, `4-floor-${swapped ? "swapped" : "usual"}-document.png`), animations: "disabled" });

    // 别的页照旧画存的那个 180。
    await go(page, "故事线");
    expect(await railWidth(page)).toBe(180);
  });
}
