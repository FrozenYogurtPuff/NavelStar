import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { rail, railItem, sidebarToggle } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  图标栏中间那几组居中 + 「侧栏」挪到书名左边（作者 11-20：「除了返回和侧栏，以及最后的几个按钮，剩下的功能按钮居中放置。将侧栏按钮移动到图中书名左侧，这样更能看出是侧边栏，
  与现在的按钮栏脱钩。」单子 order-1119-layout-text F 节 + F 补）。真浏览器、真后端、样书。

  - 横着（上 / 下）1440×900、开发者模式开 / 关：中间那几组（头一组那一块的左边到「协作」：~~头一组的分隔线~~，作者 11-20 拿掉「创作」前面那道线以后是「创作」那行字，单子 order-rail-noline）的中点在整条栏的中线 ±2px；书架贴左头、右头那一组贴右头（离栏边都是 12）；
    中间那几组不压两头。竖着（左 / 右）照旧顶头排、不居中（CONTROL 定）。
  - 1000×800（上 / 下，开发者模式开 / 关）：挪进「更多」的不比改之前多（改之前：关着挪历史、设置，开着挪调试、历史、设置——`rail-position.spec.ts` 0cf35b7 那一版的表），
    挪的照旧是从头数的那几项；中间那几组不压两头；放不下、滑到头了，贴着书架那一头、同组和组之间一样空 12（F 补：不为了居中多挪）。
  - 放不下时慢慢滑、不跳（作者 11-20 看 40243d6 截图「改成慢慢滑」，单子 F「作者定了」）：从 1440 一路缩到 1000、每 20px 量一次（上 / 下 × 开发者模式开 / 关），
    中间那几组的左边单调不增、相邻两次差不超过 20px；每一步都不压两头。截图补 1300 / 1250 / 1200 宽（再加 1100，看得出滑到半路）。
  - 「侧栏」：图标栏里没有了；侧栏展开时「收起侧栏」在书名左边，点了收起，列表栏收成一条细竖条（作者 11-21，单子 order-sidebar-strip），「展开侧栏」在那一条最上面、
    焦点跟过去，回车展开、按钮回到书名左边。~~收起后「展开侧栏」在最左那一组标签栏的最左头（折叠按钮左边）~~。四个位置都收得起、展得开。互换以后照旧在竖条里；
    左组也最小化时两条竖条并排，侧栏那一条在左、最上面是「展开侧栏」，左组那一条最上面是「还原」、里面没有「展开侧栏」。
  截图（单子 F 第 5 条）：1440×900 上方位置侧栏展开 / 收起各一张、1000×800 挪进「更多」一张（「更多」打开）、左侧位置一张。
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/rail-center");
const KEY = "navelstar.appearance.v1";

type Position = "top" | "left" | "bottom" | "right";
const LABEL: Record<Position, string> = { top: "顶部", left: "左侧", bottom: "底部", right: "右侧" };
/** 整条栏左右（横着）/ 上下（竖着）留的空（`IconRail.tsx` 的 `RAIL_FRAME`：`px-3` / `py-3`）。 */
const FRAME_PAD = 12;
/** 组和组之间、头一组离书架的空（`ml-3`）。 */
const GROUP_GAP = 12;
/** 挪进「更多」的先后（`RAIL_SQUEEZE_ORDER`）。 */
const ORDER = ["debug", "history", "settings", "float"] as const;

const more = (page: Page): Locator => railItem(page, "更多");
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");
const leftBar = (page: Page): Locator => page.locator('[data-tab-bar="left"]');
/** 侧栏收起后那一条竖条（作者 11-21，`tabs/ListStrip.tsx`）。 */
const listStrip = (page: Page): Locator => page.locator("[data-list-strip]");

async function putRail(page: Page, position: Position): Promise<void> {
  await page.evaluate(
    ({ key, value }) => {
      const raw = window.localStorage.getItem(key);
      const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
      window.localStorage.setItem(key, JSON.stringify({ ...stored, railPosition: value }));
    },
    { key: KEY, value: position },
  );
  await page.reload();
  await expect(rail(page)).toHaveAttribute("data-rail-position", position);
  await expect(more(page)).toBeVisible();
  await settle(page);
}

async function setDeveloper(page: Page, on: boolean): Promise<void> {
  await page.evaluate((value) => window.localStorage.setItem("navelstar.developer.v1", JSON.stringify({ on: value })), on);
}

/** 等两帧：改了窗口大小、换了位置以后图标栏量完（ResizeObserver）、摆完。 */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

type Span = { left: number; right: number; top: number; bottom: number };

/**
 * 量图标栏：整条栏、中间那几组看得见的那一截（每一组那一块的外沿：头一组从「创作」那行字起——~~头一组的分隔线~~，11-20 拿掉了——到最后一组最后一颗）、书架、右头那一组（那几颗的外沿和那一道边线）、中间那一层的左外边距。
 */
async function geometry(page: Page): Promise<{ bar: Span; middle: Span; shelf: Span; bottom: Span; bottomEdge: number; margin: string; scrolls: boolean }> {
  return page.evaluate(() => {
    const span = (rects: DOMRect[]) => ({
      left: Math.min(...rects.map((r) => r.left)),
      right: Math.max(...rects.map((r) => r.right)),
      top: Math.min(...rects.map((r) => r.top)),
      bottom: Math.max(...rects.map((r) => r.bottom)),
    });
    const nav = document.querySelector("[data-icon-rail]")!;
    const list = document.querySelector<HTMLElement>("[data-rail-pages-list]")!;
    const groups = [...list.querySelectorAll(':scope > [role="group"]')].map((node) => node.getBoundingClientRect());
    const bottom = document.querySelector("[data-rail-bottom]")!;
    const bottomItems = [...bottom.querySelectorAll("[data-rail-item], [data-float-launcher-button]")].map((node) => node.getBoundingClientRect());
    const pages = document.querySelector("[data-rail-pages]")!;
    return {
      bar: span([nav.getBoundingClientRect()]),
      middle: span(groups),
      shelf: span([document.querySelector('[data-icon-rail] [data-rail-item="shelf"]')!.getBoundingClientRect()]),
      bottom: span(bottomItems),
      bottomEdge: bottom.getBoundingClientRect().left,
      margin: list.style.marginLeft,
      scrolls: pages.scrollWidth > pages.clientWidth + 0.5,
    };
  });
}

/** 现在挪进「更多」的是哪几项（照挪的先后）。开发者模式关着时没有调试这一项。 */
async function movedNow(page: Page, developer: boolean): Promise<string[]> {
  return page.evaluate((dev) => {
    const railNode = document.querySelector("[data-icon-rail]")!;
    const inRail = (key: string) =>
      key === "float" ? railNode.querySelector("[data-float-launcher-button]") !== null : railNode.querySelector(`[data-rail-item="${key}"]`) !== null;
    return ["debug", "history", "settings", "float"].filter((key) => (key !== "debug" || dev) && !inRail(key));
  }, developer);
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const centerX = (span: Span) => (span.left + span.right) / 2;

test("横着（上 / 下）1440×900、开发者模式开 / 关：中间那几组的中点在整条栏中线 ±2px，书架贴左头、右头那一组贴右头，中间不压两头；竖着（左 / 右）照旧顶头排、不居中", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  for (const developer of [false, true]) {
    await setDeveloper(page, developer);
    for (const position of ["top", "bottom"] as const) {
      const where = `图标栏在${LABEL[position]} 1440×900 开发者模式${developer ? "开" : "关"}`;
      await putRail(page, position);
      expect(await movedNow(page, developer), `${where}：1440 宽不该挪进「更多」`).toEqual([]);
      const g = await geometry(page);
      expect(Math.abs(centerX(g.middle) - centerX(g.bar)), `${where}：中间那几组中点 ${centerX(g.middle)}，整条栏中线 ${centerX(g.bar)}`).toBeLessThanOrEqual(2);
      // 两头贴边：书架离栏左边、右头那一组（「更多」）离栏右边都是栏自己留的那道空。
      expect(Math.abs(g.shelf.left - g.bar.left - FRAME_PAD), `${where}：书架没贴左头`).toBeLessThanOrEqual(1);
      expect(Math.abs(g.bar.right - g.bottom.right - FRAME_PAD), `${where}：右头那一组没贴右头`).toBeLessThanOrEqual(1);
      // 中间不压两头：在书架右边、在右头那一组那道边线左边。
      expect(g.middle.left, `${where}：中间那几组压着书架`).toBeGreaterThanOrEqual(g.shelf.right + GROUP_GAP - 0.5);
      expect(g.middle.right, `${where}：中间那几组压着右头那一组`).toBeLessThanOrEqual(g.bottomEdge + 0.5);
      expect(g.scrolls, `${where}：中间那几组在横着滚`).toBe(false);
    }
    // 竖着：照旧顶头排（CONTROL 定），那一层不让外边距；头一组紧跟在书架下面那道短线后面。
    for (const position of ["left", "right"] as const) {
      const where = `图标栏在${LABEL[position]} 开发者模式${developer ? "开" : "关"}`;
      await putRail(page, position);
      const g = await geometry(page);
      expect(g.margin, `${where}：竖着也让了外边距`).toBe("");
      expect(g.middle.top - g.shelf.bottom, `${where}：中间那几组没紧跟在书架下面（居中了？）`).toBeLessThan(30);
    }
  }
});

test("1000×800（上 / 下，开发者模式开 / 关）：挪进「更多」的不比改之前多、照旧从头数；中间那几组不压两头；放不下、滑到头了贴着书架那一头、空一道组间距", async ({ page }) => {
  test.setTimeout(180_000);
  // 改之前（0cf35b7，图标栏里还有「侧栏」）1000 宽挪的（`rail-position.spec.ts` 那张表）。
  const before: Record<"on" | "off", number> = { off: 2, on: 3 };
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto("/");
  for (const developer of [false, true]) {
    await setDeveloper(page, developer);
    for (const position of ["top", "bottom"] as const) {
      const where = `图标栏在${LABEL[position]} 1000×800 开发者模式${developer ? "开" : "关"}`;
      await putRail(page, position);
      const moved = await movedNow(page, developer);
      const order = ORDER.filter((key) => key !== "debug" || developer);
      expect(moved, `${where}：不是从头数的那几项`).toEqual(order.slice(0, moved.length));
      expect(moved.length, `${where}：比改之前多挪了（${moved.join("、")}）`).toBeLessThanOrEqual(before[developer ? "on" : "off"]);
      const g = await geometry(page);
      expect(g.middle.left, `${where}：中间那几组压着书架`).toBeGreaterThanOrEqual(g.shelf.right + GROUP_GAP - 0.5);
      expect(g.middle.right, `${where}：中间那几组压着右头那一组`).toBeLessThanOrEqual(g.bottomEdge + 0.5);
      expect(g.scrolls, `${where}：中间那几组在横着滚`).toBe(false);
      // 1000 宽放不下、滑到头了：贴着书架那一头、空一道组间距。~~要么居中要么贴书架、不停在半路~~（F 补那一版）——作者 11-20 改成慢慢滑，半路那几种在下面那一条。
      expect(Math.abs(g.middle.left - g.shelf.right - GROUP_GAP), `${where}：没贴着书架（左 ${g.middle.left}，书架右 ${g.shelf.right}）`).toBeLessThanOrEqual(1);
      if (position === "top" && !developer) {
        await more(page).click();
        await expect(page.locator("[data-rail-more-menu]")).toBeVisible();
        await page.mouse.move(500, 600);
        await shoot(page, "3-1000x800-顶部-挪进更多.png");
        await page.keyboard.press("Escape");
      }
    }
  }
});

test("「侧栏」不在图标栏里；展开时在书名左边，收起后列表栏收成一条竖条、「展开侧栏」在那一条最上面、焦点跟过去，回车展开、回到书名左边；四个位置都收得起、展得开", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  for (const position of ["top", "left", "bottom", "right"] as const) {
    const where = `图标栏在${LABEL[position]}`;
    await putRail(page, position);
    await expect(rail(page).getByRole("button", { name: /侧栏/ }), `${where}：图标栏里还有侧栏`).toHaveCount(0);
    await expect(rail(page).locator('[data-rail-item="sidebar"]')).toHaveCount(0);

    // 展开着：「收起侧栏」在书名那一行、书名左边，同一行上下居中。
    const collapse = sidebarToggle(page, "collapse");
    await expect(collapse).toBeVisible();
    await expect(sidebarToggle(page, "expand")).toHaveCount(0);
    const row = page.locator("[data-book-title-row]");
    await expect(row.getByRole("button", { name: "收起侧栏", exact: true }), `${where}：「收起侧栏」不在书名那一行`).toBeVisible();
    const [button, title, rowBox] = [(await collapse.boundingBox())!, (await row.getByText("巡夜录", { exact: true }).boundingBox())!, (await row.boundingBox())!];
    expect(button.x + button.width, `${where}：按钮不在书名左边`).toBeLessThanOrEqual(title.x);
    expect(Math.abs(button.y + button.height / 2 - (rowBox.y + rowBox.height / 2)), `${where}：按钮没在那一行上下居中`).toBeLessThanOrEqual(2);
    await expect(collapse).toHaveAttribute("title", "收起侧栏");
    if (position === "top") {
      await page.mouse.move(720, 600);
      await shoot(page, "1-1440x900-顶部-侧栏展开.png");
    }
    if (position === "left") await shoot(page, "4-1440x900-左侧.png");

    // 点了收起：书名那一行跟着列表栏不见了，列表栏收成一条竖条；「展开侧栏」在那一条最上面、焦点在它上面；标签栏头没有它（~~在左组标签栏最左头、折叠按钮左边~~，作者 11-21）。
    await collapse.click();
    await expect(listColumn(page)).toHaveCount(0);
    const expand = sidebarToggle(page, "expand");
    await expect(listStrip(page).getByRole("button", { name: "展开侧栏", exact: true }), `${where}：收起以后竖条里找不到「展开侧栏」`).toBeVisible();
    await expect(leftBar(page).getByRole("button", { name: "展开侧栏", exact: true }), `${where}：标签栏头还有「展开侧栏」`).toHaveCount(0);
    await expect(expand).toBeFocused();
    await expect(expand).toHaveAttribute("title", "展开侧栏");
    const [open, stripBox, barBox] = [(await expand.boundingBox())!, (await listStrip(page).boundingBox())!, (await leftBar(page).boundingBox())!];
    expect(Math.round(stripBox.width), `${where}：竖条不是 44 宽`).toBe(44);
    expect(Math.abs(stripBox.x + stripBox.width - barBox.x), `${where}：竖条没贴着左组`).toBeLessThanOrEqual(1);
    expect(open.x >= stripBox.x && open.x + open.width <= stripBox.x + stripBox.width, `${where}：「展开侧栏」不在竖条里`).toBe(true);
    expect(open.y - stripBox.y, `${where}：「展开侧栏」不在竖条最上面`).toBeLessThan(12);
    if (position === "top") {
      await page.mouse.move(720, 600);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await shoot(page, "2-1440x900-顶部-侧栏收起.png");
      await expand.focus();
    }

    // 回车展开：回到书名左边，焦点跟回来。
    await page.keyboard.press("Enter");
    await expect(listColumn(page)).toBeVisible();
    await expect(sidebarToggle(page, "expand")).toHaveCount(0);
    await expect(row.getByRole("button", { name: "收起侧栏", exact: true })).toBeFocused();
  }

  // 互换两组以后：照旧在竖条里（~~还在摆在左边的那一组标签栏头~~），竖条照旧在最左。
  await putRail(page, "top");
  await page.locator("[data-tab-swap]").click();
  await expect(leftBar(page).getByRole("tab", { name: "协作", exact: true })).toBeVisible();
  await sidebarToggle(page, "collapse").click();
  const swapped = sidebarToggle(page, "expand");
  await expect(listStrip(page).getByRole("button", { name: "展开侧栏", exact: true })).toBeVisible();
  expect((await swapped.boundingBox())!.x, "互换以后「展开侧栏」不在左边").toBeLessThan(80);

  // 左组也最小化：两条竖条并排，侧栏那一条在左、最上面是「展开侧栏」；左组那一条最上面是「还原」、里面没有「展开侧栏」（~~在左组那一条最上面~~，作者 11-21）。
  await leftBar(page).getByRole("button", { name: "最小化左边标签栏", exact: true }).click();
  const strip = page.locator('[data-tab-group="left"][data-tab-minimized]');
  await expect(strip.getByRole("button", { name: "还原左边标签栏", exact: true })).toBeVisible();
  await expect(strip.getByRole("button", { name: "展开侧栏", exact: true })).toHaveCount(0);
  await expect(listStrip(page).getByRole("button", { name: "展开侧栏", exact: true })).toBeVisible();
  const [sideBox, groupBox] = [(await listStrip(page).boundingBox())!, (await strip.boundingBox())!];
  expect(Math.abs(sideBox.x + sideBox.width - groupBox.x), "两条竖条没并排（侧栏那一条在左）").toBeLessThanOrEqual(1);
  expect([Math.round(sideBox.width), Math.round(groupBox.width)], "两条竖条不是都 44 宽").toEqual([44, 44]);
  await swapped.click();
  await expect(listColumn(page)).toBeVisible();
  await expect(sidebarToggle(page, "collapse")).toBeVisible();
});

test("放不下时慢慢滑、不跳：从 1440 一路缩到 1000、每 20px 量一次，中间那几组的左边单调不增、相邻两次差不超过 20px，每一步都不压两头；1440 居中、1000 贴着书架", async ({ page }) => {
  test.setTimeout(240_000);
  const STEP = 20;
  const widths = Array.from({ length: (1440 - 1000) / STEP + 1 }, (_, index) => 1440 - index * STEP);
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.goto("/");
  for (const developer of [false, true]) {
    await setDeveloper(page, developer);
    for (const position of ["top", "bottom"] as const) {
      await page.setViewportSize({ width: 1440, height: 800 });
      await putRail(page, position);
      const lefts: { width: number; left: number }[] = [];
      for (const width of widths) {
        const where = `图标栏在${LABEL[position]} ${width}×800 开发者模式${developer ? "开" : "关"}`;
        // 不刷新：窗口一点点变窄，图标栏跟着量（`ResizeObserver`），同作者拖窗口边。
        await page.setViewportSize({ width, height: 800 });
        await settle(page);
        const g = await geometry(page);
        expect(g.middle.left, `${where}：中间那几组压着书架`).toBeGreaterThanOrEqual(g.shelf.right + GROUP_GAP - 0.5);
        expect(g.middle.right, `${where}：中间那几组压着右头那一组`).toBeLessThanOrEqual(g.bottomEdge + 0.5);
        const previous = lefts.at(-1);
        if (previous !== undefined) {
          expect(g.middle.left, `${where}：比 ${previous.width} 宽时往右挪了（${previous.left} → ${g.middle.left}）`).toBeLessThanOrEqual(previous.left + 0.5);
          expect(previous.left - g.middle.left, `${where}：比 ${previous.width} 宽时一下挪了 ${previous.left - g.middle.left}px`).toBeLessThanOrEqual(STEP + 0.5);
        }
        lefts.push({ width, left: g.middle.left });
        if (width === 1440) expect(Math.abs(centerX(g.middle) - centerX(g.bar)), `${where}：没居中`).toBeLessThanOrEqual(2);
        if (width === 1000) expect(Math.abs(g.middle.left - g.shelf.right - GROUP_GAP), `${where}：滑到头了没贴着书架`).toBeLessThanOrEqual(1);
      }
      // 真在滑：1440 到 1000 之间左边动过不止一次（不是一直居中、最后一下跳过去）。
      const moves = lefts.slice(1).filter((one, index) => lefts[index].left - one.left > 0.5).length;
      expect(moves, `图标栏在${LABEL[position]} 开发者模式${developer ? "开" : "关"}：左边只动了 ${moves} 次`).toBeGreaterThan(3);
    }
  }
  // 截图（单子 F「作者定了」）：1300 / 1250 / 1200 宽，再加 1100（滑到半路）；开发者模式关、开各一组，图标栏在上。1280（单子 order-rail-noline 第 5 条「1280 宽挤着的一张」：
  // 开发者模式开着时那几组已经往左滑了）。
  for (const developer of [false, true]) {
    await setDeveloper(page, developer);
    await page.setViewportSize({ width: 1440, height: 800 });
    await putRail(page, "top");
    for (const width of developer ? [1300, 1280, 1250, 1200] : [1300, 1280, 1250, 1200, 1100]) {
      await page.setViewportSize({ width, height: 800 });
      await settle(page);
      await page.mouse.move(width / 2, 600);
      await shoot(page, `5-${width}x800-顶部-开发者模式${developer ? "开" : "关"}.png`);
    }
  }
});
