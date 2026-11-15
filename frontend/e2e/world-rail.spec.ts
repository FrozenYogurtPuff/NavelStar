import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { modelProbeSettled } from "./lib/floatList";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 世界观页的左栏也能拖宽、和创作页 / 故事计划几页共用一个宽（作者 10-12：「故事计划几页的左栏能拖宽，并且和创作页共用同一个宽度：世界观的
 * 页面也这样改下啊」）。~~世界观清单定宽 340~~。真浏览器、真鼠标拖那条边，量 `aside` 的矩形：
 *
 * - 在哪一页拖（创作页、世界观总览、世界观单编），换到别的页都是这个宽；刷新还在；换过位置照样。
 * - 没换位置时总览是清单和设定卡一起在外面那一层滚：滚下去一截，拖动边在看得见的那一截上照样抓得到，拖的时候跟着鼠标、宽度照样变，
 *   滚动位置不动。
 * - 最窄：共用的宽是 180 时世界观也画 180（~~画 224，`WORLD_RAIL_FLOOR`~~：10-12 返修起关系那一行放不下就折行、名字照全名摆，180 放得下，
 *   那个夹拿掉了）；180 时清单不横向溢出、按钮不露出栏外、字没截，卡片 / 资料那一行的字和 ↗ × 两两不相交，关系那一行两头全名都在、没截，
 *   和右边那一格不相交。
 * - 关系那一行（返修，fe 报告「要你定的」第 2 条）：缺省 232、最窄 180、340 三档，两头全名都看得见、没截，和箭头、分类标签、↗ × 两两不
 *   相交；340 时照旧一行。
 *
 * 截图 `.tmp/fe-world-rail/`，关系那一行在 232 的样子在 `.tmp/fe-world-rail-fix1/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-world-rail");
const FIX1_SHOTS = resolve(HERE, "../../.tmp/fe-world-rail-fix1");
/**
 * 共用的左栏宽最窄多宽（`src/appearance.ts` 的 `LEFT_RANGE.min`）：世界观照这个画，不另夹。~~世界观清单最窄画 224（`WORLD_RAIL_FLOOR`）~~——
 * 关系那一行放不下就折行以后 180 放得下，那个夹 10-12 返修拿掉了（`VariantA.tsx` 那一处删线留了理由）。
 */
const RAIL_MIN = 180;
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
    await railItem(page, "正文").click();
    await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
    return;
  }
  if (where === "故事线") {
    await page.getByRole("button", { name: "故事线", exact: true }).click();
    await expect(page.locator('[data-pane-fit="故事线"]')).toBeVisible();
    return;
  }
  await railItem(page, "设定卡").click();
  const exit = page.getByRole("button", { name: "退出参考资料正文全屏编辑" });
  if (where === "世界观总览") {
    if (await exit.isVisible()) await exit.click();
    await page.getByRole("button", { name: "设定卡", exact: true }).click();
    await expect(page.locator('[data-pane-fit="世界观"]')).toBeVisible();
    return;
  }
  if (!(await exit.isVisible())) {
    await page.getByRole("button", { name: "参考资料", exact: true }).click();
    // 参考资料是另一个标签（作者 11-15 批的标签页），它记着单编开没开（「每个标签记着自己的样子：展开 / 收起」）：上一回开着，切过去还开着，不用再点。
    const expand = page.getByRole("button", { name: "展开参考资料正文全屏编辑" });
    await expect(expand.or(exit).first()).toBeVisible();
    if (!(await exit.isVisible())) await expand.click();
  }
  await expect(page.getByRole("region", { name: "参考资料正文文档" })).toBeVisible();
}

/** 左栏右边那一格：创作页是章树后面那一列，故事线是那一块，世界观总览是设定卡那一块，单编是正文那一块。 */
function rightCell(page: Page, where: Where): Locator {
  // ~~创作页是章树后面那一列（`aside + *`）~~：作者 11-14 批的左侧导航，章树住进常驻的列表栏，右边是主区那一整列。
  if (where === "创作") return page.locator("[data-main-column]");
  if (where === "故事线") return page.locator('[data-pane-fit="故事线"]');
  if (where === "世界观总览") return page.locator('[data-pane-fit="世界观"]');
  return page.getByRole("region", { name: "参考资料正文文档" });
}

async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

/** 左栏多宽：量列表栏那一整栏（作者 11-14 起常驻，里面那个 `aside` 比它窄 1px——栏右边那条线）。 */
async function railWidth(page: Page): Promise<number> {
  return Math.round((await box(page.locator("[data-list-column]"))).width);
}

async function storedLeft(page: Page): Promise<number | undefined> {
  return page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").leftWidth, KEY);
}

/**
 * 换过位置：点两组中间那颗互换（作者 11-15 批的标签页，两组整组对换），协作到左组、页面到右组（刚操作的那一组跟着页面走，图标栏的点击开在右组）。
 * ~~存 `panesSwapped: true` 再刷新~~：那个开关退休了，只在这本书还没有标签记录时照它摆一次；刷新那一下标签记录当场写掉（49b1803），读回来的是记录、
 * 不换位置（CONTROL 整门槛 @71a6303 红在 266 那一条：协作还在右边）。
 */
async function swapSides(page: Page) {
  await page.locator("[data-tab-swap]").click();
  await expect(page.locator('[data-tab-group="left"]').getByRole("tab", { name: "协作", exact: true })).toBeVisible();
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

/** 量一遍世界观的左栏：不横滚、控件不露出栏外、按钮上的字没截、和右边那一格不相交；关系那一行两头全名都在、没被截。 */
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
    // 关系那一行（「沈砚 —怀疑→ 程录事」）两头的名字：全名都在、没被截（`scrollWidth` 不大于 `clientWidth`、有宽有高）。~~两头 `truncate`，放
    // 不下时至少头一个字整个露着、后面露出一截省略号~~——10-12 返修起放不下就折行，名字照全名摆。按那一行的头一个、末一个孩子认，不认返修
    // 加的 `data-relation-end`：有人改回 `truncate` 时连那个属性一起拿掉，这一句照样量得到。
    const names: string[] = [];
    for (const line of root.querySelectorAll<HTMLElement>("[data-relation-line]")) {
      for (const name of [line.firstElementChild, line.lastElementChild] as HTMLElement[]) {
        const r = name.getBoundingClientRect();
        if (name.scrollWidth > name.clientWidth || r.width < 1 || r.height < 1) names.push(`「${name.textContent}」宽 ${r.width.toFixed(1)}，要 ${name.scrollWidth}`);
      }
    }
    return { scrolls, outside, clipped, names, page: document.documentElement.scrollWidth > window.innerWidth };
  });
  expect(seen.scrolls, `${label}：横着滚了`).toEqual([]);
  expect(seen.outside, `${label}：控件露出栏外`).toEqual([]);
  expect(seen.clipped, `${label}：按钮上的字被截了`).toEqual([]);
  expect(seen.names, `${label}：关系那一行的名字被截了`).toEqual([]);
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

  // —— 缺省：世界观也是 ~~232~~ 240（~~340~~；作者 11-14 批的左侧导航，七页缺省 240），挂着拖动边。——
  for (const where of ["世界观总览", "世界观单编"] as const) {
    await go(page, where);
    expect(await railWidth(page), where).toBe(240);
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
  await swapSides(page);
  await go(page, "世界观总览");
  expect(await railWidth(page)).toBe(240);

  await dragRailTo(page, 320);
  expect(await railWidth(page)).toBe(320);
  // ~~清单贴着窗口左边（x = 0）~~：作者 11-14 批的左侧导航，最左边是图标栏（68 宽），列表栏紧贴着它；协作栏从列表栏右沿起。
  const list = await box(page.locator("[data-list-column]"));
  const collab = await box(page.getByRole("complementary", { name: "统一侧边栏" }));
  expect(Math.round(list.x)).toBe(68);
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

test("没换位置：设定卡那一栏滚下去一截再拖——清单和拖动边不跟着滚走，拖的时候跟着鼠标，宽度照样变，设定卡那一栏不被拽回顶上", async ({ page }) => {
  // ~~总览滚下去、清单整个滚到视口上面去，拖动边在看得见的那一截上抓得到~~——作者 11-14 批的左侧导航：清单住在常驻的列表栏里，不再和设定卡一起在
  // `world-list-scroll` 里滚；这一条改问「设定卡那一栏滚下去，清单和拖动边都不跟着走」。下面原来的布置（矮窗口、协作栏 700、筛到「沈砚」）照旧。
  // 原来的说法：矮一点的窗口、协作栏拖宽到 700（设定卡那一块窄、卡长），「沈砚」那张卡挂着两条关系；清单用搜索筛到只剩「沈砚」那几行（短）。滚到底时
  // 清单整个在视口上面、看得见的那一截里只有设定卡——拖动边要是只和清单一样高（那一栏没撑满那一行），这时就抓不到。~~滚到六成~~：清单
  // 比滚过的那一截长，还露着一截，这一条没撑满也照样绿（刀 K5 量出来的）。
  await page.setViewportSize({ width: 1440, height: 640 });
  await page.goto(world.baseURL);
  await setStored(page, { rightWidth: 700 });
  await go(page, "世界观总览");
  await page.locator("[data-world-list]").getByRole("button", { name: "沈砚", exact: true }).click();
  // 标题那一格 10-21 起是折行的 `textarea`（`OneLineTitle`）：按名字认，~~`input[aria-label=…]`~~。
  await expect(page.locator('[data-world-main] [aria-label="设定标题"]')).toHaveValue("沈砚");
  await page.getByPlaceholder("搜索设定与参考资料").fill("沈砚");
  await expect(page.locator("[data-world-list]").getByRole("button", { name: "北衙", exact: true })).toHaveCount(0);
  const scroller = page.getByTestId("world-list-scroll");
  // 程序滚完要等这一次滚动的 `scroll` 事件派过了再量：拖动边是在捕获阶段听整页的 `scroll` 里重摆的（`src/variants/LeftRail.tsx`），事件
  // 下一帧才派。~~滚完紧接着量~~：量到的是滚之前摆的样子，那时栏的顶就在滚动区的顶上，往上数的裁剪层算没算都绿（刀 G4，CONTROL 10-13）。
  // 这里同样在捕获阶段听、只认这个滚动区，等的是「事件到了」这件事本身，不是一个滚之前就成立的位置；同一次派发里产品那一个也跑过了。
  const before = await scroller.evaluate(async (el) => {
    const scrolled = new Promise<void>((resolve) => {
      const heard = (event: Event) => {
        if (event.target !== el) return;
        document.removeEventListener("scroll", heard, true);
        resolve();
      };
      document.addEventListener("scroll", heard, true);
    });
    const from = el.scrollTop;
    el.scrollTop = el.scrollHeight;
    // 滚不动就没有事件，不等：下面那句「总览滚不动」会说清。
    if (el.scrollTop !== from) await scrolled;
    return { top: el.scrollTop, height: el.clientHeight, range: el.scrollHeight - el.clientHeight };
  });
  expect(before.top, `设定卡那一栏滚不动：${JSON.stringify(before)}`).toBeGreaterThan(200);
  // ~~清单整个滚到视口上面去了~~：清单的顶还在列表栏里看得见的那一截上（没跟着设定卡滚走）。
  const column = await box(page.locator("[data-list-column]"));
  const listTop = await page.locator("[data-world-list]").evaluate((el) => el.getBoundingClientRect().top);
  expect(listTop >= column.y && listTop < column.y + column.height, `清单跟着设定卡滚走了：${listTop}`).toBe(true);
  // 拖动边从列表栏的顶到底（~~从外面那一层（滚动区）的顶到底，按量出来的看得见的那一截摆~~）。
  const edge0 = await box(handle(page));
  expect(Math.abs(edge0.y - column.y), "拖动边的顶不在列表栏的顶上").toBeLessThanOrEqual(1);
  expect(Math.abs(edge0.y + edge0.height - (column.y + column.height)), "拖动边的底不在列表栏的底上").toBeLessThanOrEqual(1);

  const start = await railWidth(page);
  expect(start).toBe(240);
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
  /*
    ~~滚动位置一点不动（差不过 1）~~：清单不在这一层里以后，左栏拖宽 60 是设定卡那一栏窄了 60，卡里的字重排，浏览器的滚动锚定跟着挪一点
    （量到 365 → 353）。守的是「拖左栏不把设定卡那一栏拽回顶上」。
  */
  expect(after, `滚动位置被拽回去了：${before.top} → ${after}`).toBeGreaterThan(200);
  const edge = await box(handle(page));
  expect(Math.abs(edge.x + edge.width / 2 - rightOf(await box(rail(page)))), "松手后拖动边不在栏的右沿上").toBeLessThanOrEqual(2);
  // 还在原来那一截上，再拖一次照样抓得到（往回拖到 260）。
  await dragRailTo(page, 260);
  expect(await railWidth(page)).toBe(260);
  await page.screenshot({ path: resolve(SHOTS, "3-overview-scrolled-260.png"), animations: "disabled" });
});

for (const swapped of [false, true]) {
  test(`最窄（${swapped ? "换过位置" : "没换位置"}）：创作页拖到 180 → 世界观也画 ${RAIL_MIN}（~~夹到 224~~）；清单四处（卡片、分类、参考资料、单编）放得下，关系那一行全名没截，行上的字和 ↗ × 不相交`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(world.baseURL);
    if (swapped) await swapSides(page);
    await go(page, "创作");
    await dragRailTo(page, 120);
    expect(await storedLeft(page)).toBe(180);
    expect(await railWidth(page)).toBe(180);

    await go(page, "世界观总览");
    expect(await railWidth(page)).toBe(RAIL_MIN);
    expect(await storedLeft(page)).toBe(180);
    // 在世界观上拖宽再拖回最窄：照样到 180（~~拖不动、夹在 224~~）。
    await dragRailTo(page, 240);
    expect(await railWidth(page)).toBe(240);
    await dragRailTo(page, 120);
    expect(await railWidth(page)).toBe(RAIL_MIN);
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
        holder.locator("[data-row-actions] > *").last() /* ↗ 是最后一颗（作者 11-15「× 🔒 ↗」） */,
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
    await rowActionsClear(page, material, material.locator(":scope > span").nth(1), holder.locator("[data-row-actions] > *").last() /* ↗：~~那一层的直接子节点~~ 11-15 起在右边那一串（× 🔒 ↗）最后一颗 */, holder.getByRole("button", { name: /^删除 / }), "资料");

    await go(page, "世界观单编");
    expect(await railWidth(page)).toBe(RAIL_MIN);
    await worldRailFits(page, "世界观单编", "单编");
    await page.mouse.move(700, 5);
    await page.screenshot({ path: resolve(SHOTS, `4-floor-${swapped ? "swapped" : "usual"}-document.png`), animations: "disabled" });

    // 别的页照旧画存的那个 180。
    await go(page, "故事线");
    expect(await railWidth(page)).toBe(180);
  });
}

test("关系那一行：缺省 240、最窄 180、340——两头全名都看得见、没截，和箭头、分类标签、↗ × 两两不相交；放不下就折行，340 时照旧一行。四个字的分类标签在 180 也不压 ↗ ×", async ({ page }) => {
  test.setTimeout(180_000);
  await mkdir(FIX1_SHOTS, { recursive: true });
  // 给「沈砚 —怀疑→ 程录事」那一行挂上分类标签（样例书里关系都没分类，不挂就量不到「和标签不相交」）。
  expect((await page.request.patch(`${world.baseURL}/api/relations/rel1`, { data: { type: "人物关系" } })).ok()).toBe(true);
  // 「北衙」那张概念卡换成四个字的分类：样例书的概念分类都是两个字，180 时四个字的标签（60px）比那一行的字（43px）宽——返修拿掉世界观
  // 224 的夹以后才露出来的：标签伸出那一格、压在悬停的 ↗ 底下（`CategoryTag` 那一处）。
  expect((await page.request.patch(`${world.baseURL}/api/concepts/k4`, { data: { type: "组织机构" } })).ok()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  // ~~232~~ 240：作者 11-14 批的左侧导航，缺省 240（存着没记号的 232 会被读成 240——旧缺省迁移，`appearance.ts`）。
  for (const width of [240, RAIL_MIN, 340]) {
    await setStored(page, { leftWidth: width });
    await go(page, "世界观总览");
    await page.getByRole("tab", { name: "卡片", exact: true }).click();
    expect(await railWidth(page), `${width}：栏宽`).toBe(width);
    const rows = page.locator('[data-world-list] [data-setting-row][data-card-kind="relation"]');
    const count = await rows.count();
    expect(count, "样例书里该有关系那几行").toBeGreaterThanOrEqual(2);
    for (let at = 0; at < count; at += 1) {
      const row = rows.nth(at);
      const holder = row.locator("xpath=..");
      const label = `${width} 宽，第 ${at + 1} 条关系「${await row.getAttribute("aria-label")}」`;
      await row.hover();
      const remove = holder.getByRole("button", { name: /^删除 / });
      await expect.poll(() => remove.evaluate((el) => getComputedStyle(el).opacity), { message: `${label}：× 没出来` }).toBe("1");
      const line = row.locator("[data-relation-line]");
      // 两头全名：没截、文字就是那张卡的名字。
      const ends = await line.evaluate((el) =>
        [el.firstElementChild, el.lastElementChild].map((one) => {
          const node = one as HTMLElement;
          return { text: node.textContent, scroll: node.scrollWidth, client: node.clientWidth, height: node.getBoundingClientRect().height };
        }),
      );
      for (const end of ends) {
        expect(end.scroll, `${label}：「${end.text}」被截了（${JSON.stringify(end)}）`).toBeLessThanOrEqual(end.client);
        expect(end.height, `${label}：「${end.text}」没高度`).toBeGreaterThan(0);
      }
      expect(ends[0].text, label).toBe("沈砚");
      const parts: [string, Box][] = [
        ["前一个名字", await box(line.locator(":scope > :first-child"))],
        ["箭头", await box(line.locator("[data-relation-arrow]"))],
        ["后一个名字", await box(line.locator(":scope > :last-child"))],
        ["↗", await box(holder.locator("[data-row-actions] > *").last() /* ↗ 是最后一颗（作者 11-15「× 🔒 ↗」） */)],
        ["×", await box(remove)],
      ];
      const tag = row.locator("[data-category-tag]");
      if ((await tag.count()) > 0) parts.push(["分类标签", await box(tag)]);
      for (let a = 0; a < parts.length; a += 1) {
        for (let b = a + 1; b < parts.length; b += 1) expect(overlaps(parts[a][1], parts[b][1]), `${label}：${parts[a][0]}和${parts[b][0]}相交`).toBe(false);
      }
      const railBox = await box(rail(page));
      for (const [name, one] of parts) expect(rightOf(one), `${label}：${name}露出栏外`).toBeLessThanOrEqual(rightOf(railBox) + 0.5);
      if (width === 340) {
        // 放得下：照旧一行（两个名字在同一行上、行就是 44 高）。
        const [first, , last] = parts;
        expect(Math.abs(first[1].y + first[1].height / 2 - (last[1].y + last[1].height / 2)), `${label}：340 时该一行`).toBeLessThanOrEqual(1);
        expect((await box(row)).height, `${label}：340 时行该是一行高`).toBeLessThanOrEqual(46);
      }
    }
    // 概念那一行挂着四个字的分类标签：名字、标签、↗、× 两两不相交，标签不伸出那一行的字那一格（放不下就截成「…」）。
    const concept = page.locator('[data-world-list] [data-setting-row="k4"]');
    await concept.hover();
    const conceptHolder = concept.locator("xpath=..");
    const conceptRemove = conceptHolder.getByRole("button", { name: /^删除 / });
    await expect.poll(() => conceptRemove.evaluate((el) => getComputedStyle(el).opacity), { message: `${width}：k4 的 × 没出来` }).toBe("1");
    const textCell = await box(concept.locator(":scope > span").nth(1));
    // 名字是一段裸字（`LiveName` 没影子时不包壳），按字量：那一段文字的矩形。
    const nameBox = await concept.locator(":scope > span").nth(1).evaluate((cell) => {
      const text = [...cell.childNodes].find((one) => one.nodeType === Node.TEXT_NODE && (one.textContent ?? "").trim() !== "");
      if (text === undefined) return null;
      const range = document.createRange();
      range.selectNodeContents(text);
      const r = range.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    expect(nameBox, `${width} 宽，k4：量不到名字那一段字`).not.toBeNull();
    const conceptParts: [string, Box][] = [
      ["名字", nameBox!],
      ["分类标签", await box(concept.locator("[data-category-tag]"))],
      ["↗", await box(conceptHolder.locator("[data-row-actions] > *").last() /* ↗ 是最后一颗（作者 11-15「× 🔒 ↗」） */)],
      ["×", await box(conceptRemove)],
    ];
    for (let a = 0; a < conceptParts.length; a += 1) {
      for (let b = a + 1; b < conceptParts.length; b += 1) {
        expect(overlaps(conceptParts[a][1], conceptParts[b][1]), `${width} 宽，k4：${conceptParts[a][0]}和${conceptParts[b][0]}相交`).toBe(false);
      }
    }
    expect(rightOf(conceptParts[1][1]), `${width} 宽，k4：分类标签伸出那一行的字那一格`).toBeLessThanOrEqual(rightOf(textCell) + 0.5);
    if ((await rows.count()) > 0 && width === 240) {
      await rows.first().hover();
      const railBox = await box(rail(page));
      const listTop = (await box(rows.first())).y;
      await page.screenshot({
        path: resolve(FIX1_SHOTS, "3-relation-rows-232.png"),
        animations: "disabled",
        clip: { x: 0, y: Math.max(0, listTop - 160), width: rightOf(railBox) + 40, height: 420 },
      });
    }
  }
});
