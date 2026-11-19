import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readPlanNodeFromDisk } from "./lib/db";
import { startSampleWorld, type World } from "./lib/world";
import { railItem, sameRoomAsLeftRail } from "./lib/nav";

/**
 * 故事线 / 大纲 / 时间轴 / 时序图（和世界观总览）被挤窄时也要能用（作者 2026-10-01：「故事线、大纲、时间轴、时序图在侧边栏的时候，没有
 * 考虑过被压缩到较小比例的情况」）。CONTROL 定的规矩：**按这一块实际拿到的宽度排**（不按窗口），窄了换紧凑摆法、不整块横滚，窄到放不下
 * 再糊——换没换位置、在中间还是在右边那一格，同一套。
 *
 * 真后端、样例书、真鼠标拖线，没有 `page.route`。jsdom 那边（`src/variants/center-squeeze.test.tsx`）守「哪一块被量、窄过哪个数糊谁」；
 * 这里量的是**屏幕上真的排成什么样**：
 *
 * - 每个视图在几档宽度下（换过去在右边那一格、没换在中间各一遍）：页面、那一块、从那一块到那一行之间每一层都不横滚（那张时序图、节点
 *   那一条链、版本轴是各自滚动区里横滚，`data-scrolls-x`，除外）；那一块里每颗按钮、每个输入框横向都整个在那一块里，按钮上的字没被截；
 *   那一块正中打得到它自己的内容。窄过「再窄就没法用」的数（`paneFit.ts`）那一档是糊的：`data-squeezed`、`inert`、`filter` 里有 `blur(`。
 * - 故事计划页换过去、真鼠标把右边那一格拖到 480：详情排到主列下面、看得见，选一个节点、改正文、落到磁盘上；拖到最小可用宽度以下糊上，
 *   左栏照常点得动；拖回来恢复，刚改的字还在。
 * - 时序图拖窄：图在自己的滚动区里横着滚得动，页面不横滚，工具条折行、每颗按钮都在。
 *
 * 截图 `.tmp/narrow-plan-views/`：四个视图在 480 宽下各一张（换过去在右边那一格），故事线 360 一张，糊着的一张。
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
/*
  作者 11-19 起图标栏缺省在上（不占这一行、占 58 高）：窗口照「图标栏在左、1440 × 900」那一块一样大开（`sameRoomAsLeftRail`：1372 × 958），下面的数（732、260、
  360、480……）一个不改。
*/
test.use({ viewport: sameRoomAsLeftRail(1440, 900) });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/narrow-plan-views");
const WIDTH = sameRoomAsLeftRail(1440, 0).width;
/**
 * ~~换过去、还没拖过时右边那一格多宽：窗口一半（720）~~。作者 11-15 批的标签页（单子 order-tabs）：协作那一格定宽，页面那一组占剩下的——1440 时
 * 剩下 1440 − 68（图标栏）− 240（列表栏）= `PAGE_SPACE`（两组中间那条线不占宽），协作默认 400，页面那一组 732。在左组、在右组同一个数。
 */
// ~~`WIDTH − 68 − 240`~~：图标栏在上不占这一行（`WIDTH` 已经少了那 68），剩下的一样是 1132。
const PAGE_SPACE = WIDTH - 240;
const PAGE_DEFAULT = PAGE_SPACE - 400;

/**
 * 各视图「这一块」（不算这一页自己的左栏）再窄就没法用的数——同 `src/variants/paneFit.ts` 的那几个具名常量（e2e 不 import 产品代码，
 * 数抄在这里，两边不一致这一套就红）。`rail` 是没换位置时同在中间那一格里、不算进这一块的左栏宽（时间轴那一格两边各 1px 边线）。
 */
const VIEWS = [
  // ~~272~~：故事线 2026-10-06 换成大纲，左栏只剩线胶囊，~~208~~。10-12 起故事线 / 大纲 / 时间轴的左栏和创作页章树共用 `leftWidth`
  // （`src/variants/LeftRail.tsx`），这里没设过，是缺省 232；时间轴清单最窄画 300（`TIMELINE_RAIL_FLOOR`），~~320~~ + 两边各 1px 边线。
  // 世界观清单 ~~340~~ 同一天也共用了（作者：「世界观的页面也这样改下啊」），缺省 232（~~比它的最窄 224 宽，不夹~~：返修后世界观不夹了）。
  // 作者 11-14 批的左侧导航：各页的左栏都住进了常驻的列表栏（`LeftRail.tsx` 的 `ListColumn`），不在中间那一格里了——`rail` 都是 0，只剩时间轴
  // 那一格两边各 1px 边线（~~232 / 302~~）。
  { name: "故事线", page: "plan", tab: "故事线", rail: 0, min: 320 },
  { name: "大纲", page: "plan", tab: "大纲", rail: 0, min: 280 },
  { name: "时间轴", page: "plan", tab: "时间轴", rail: 2, min: 280 },
  { name: "时序图", page: "plan", tab: "时序图", rail: 0, min: 360 },
  { name: "世界观", page: "world", tab: "设定卡", rail: 0, min: 300 },
] as const;
type View = (typeof VIEWS)[number];
const minOf = (name: View["name"]): number => VIEWS.find((view) => view.name === name)!.min;
const STORY_LINE_MIN = minOf("故事线");
const CHRONOLOGY_MIN = minOf("时序图");

type Box = { x: number; y: number; width: number; height: number };
const right = (b: Box) => b.x + b.width;

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到");
  return found;
}

function line(page: Page): Locator {
  return page.getByRole("separator", { name: "调整右侧栏宽度" });
}

function pane(page: Page, name: string): Locator {
  return page.locator(`[data-pane-fit="${name}"]`);
}

async function stored(page: Page): Promise<{ panesSwapped?: boolean; rightWidth?: number; rightWidthSwapped?: number | null }> {
  return page.evaluate(() => JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") ?? "{}"));
}

/** 按住线的上四分之一处往右拖 `dx`（正中是交换按钮）。往右拖右边那一格变窄。 */
async function dragLine(page: Page, dx: number) {
  const b = await box(line(page));
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y);
  await page.mouse.move(x + dx, y);
  await page.mouse.up();
}

async function shoot(page: Page, name: string): Promise<void> {
  await page.mouse.move(5, 895);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function open(page: Page, view: View) {
  // ~~先点「故事计划 / 世界观」页签、再点那一格~~：图标栏一项就是一格（作者 11-14 批的左侧导航，`lib/nav.ts`）。
  await railItem(page, view.tab).click();
  await expect(pane(page, view.name)).toBeVisible();
}

/**
 * 量一遍「这一块」。都在页面里量（真排版），回来的是几句可读的话，断言时直接把它们印出来。
 *
 * - `ancestors`：那一块往上到页面根的每一层，凡是 `scrollWidth > clientWidth` 的（原来的毛病就是右边那一格整块横滚：768 > 720）。
 * - `overflow`：那一块里每个会裁 / 会滚的元素（`overflow-x` 不是 `visible`）横向放不下的——输入框里的字在框里滚是输入框的事，不算；
 *   `data-scrolls-x`（时序图、节点链、版本轴）和它们里面的东西不算。
 * - `outside`：那一块里每颗按钮 / 下拉 / 输入框，横向露出这一块的；`clipped`：按钮自己的字放不下的。同样不算 `data-scrolls-x` 里面的。
 * - `hit`：那一块横向正中、顶下来 80px 那一点，`elementFromPoint` 打到的是不是这一块里面的东西。
 * - `veil`：那一块或它外面最近的 `data-squeezed` 那一层：有没有、`inert`、`filter`、它里面有没有这一页自己的左栏。`self` 问的是「糊的是
 *   右边那一格自己」：那一块，或者直接套着它的那一格（`data-swap-cell`）——世界观总览换过去是外面那一格在滚、卡在里面往下长，糊的是
 *   那一格（作者 10-11，`squeeze-scrolled.spec.ts`）；故事计划各视图是那一块自己。
 */
async function inspect(page: Page, name: string) {
  return pane(page, name).evaluate((node) => {
    const el = node as HTMLElement;
    const rect = el.getBoundingClientRect();
    const own = (one: Element) => one.closest("[data-scrolls-x]") !== null;
    const describe = (one: Element) =>
      `${one.tagName.toLowerCase()}${one.getAttribute("aria-label") ? `[${one.getAttribute("aria-label")}]` : ""}「${(one.textContent ?? "").trim().slice(0, 14)}」`;
    // 「横着滚」：会滚的那几种（`auto` / `scroll` 用户滚得动，`hidden` 程序滚得动——原来那个 bug 就是 `scrollIntoView` 推了一层
    // hidden）。`clip` 不滚，那一块自己横向用的是它（`overflow-x-clip`），窄过最小可用宽度糊着的时候里面放不下是被裁掉，不是滚。
    const ancestors: string[] = [];
    for (let at: HTMLElement | null = el; at !== null; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (style.display === "contents" || style.overflowX === "visible" || style.overflowX === "clip") continue;
      if (at.scrollWidth > at.clientWidth + 1) ancestors.push(`${describe(at)} ${at.scrollWidth}/${at.clientWidth}`);
    }
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) ancestors.push(`页面 ${root.scrollWidth}/${root.clientWidth}`);
    const overflow: string[] = [];
    const outside: string[] = [];
    const clipped: string[] = [];
    for (const one of [el, ...Array.from(el.querySelectorAll<HTMLElement>("*"))]) {
      if (own(one)) continue;
      const style = getComputedStyle(one);
      if (style.display === "contents" || style.display === "none") continue;
      if (one.tagName !== "INPUT" && one.tagName !== "TEXTAREA" && style.overflowX !== "visible" && one.clientWidth > 0 && one.scrollWidth > one.clientWidth + 1) {
        overflow.push(`${describe(one)} ${one.scrollWidth}/${one.clientWidth}`);
      }
      if (!one.matches("button, select, input, textarea")) continue;
      const at = one.getBoundingClientRect();
      if (at.width === 0 || at.height === 0) continue;
      if (at.left < rect.left - 1 || at.right > rect.right + 1) outside.push(`${describe(one)} ${Math.round(at.left)}..${Math.round(at.right)}`);
      if (one.tagName === "BUTTON" && one.scrollWidth > one.clientWidth + 1) clipped.push(`${describe(one)} ${one.scrollWidth}/${one.clientWidth}`);
    }
    const hitAt = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 80);
    const veil = el.closest<HTMLElement>("[data-squeezed]");
    return {
      width: Math.round(rect.width),
      ancestors,
      overflow,
      outside,
      clipped,
      hit: hitAt !== null && el.contains(hitAt),
      veil:
        veil === null
          ? null
          : {
              self: veil === el || veil === el.closest('[data-swap-cell="center"]'),
              inert: veil.hasAttribute("inert"),
              blurred: getComputedStyle(veil).filter.includes("blur("),
              // 认真的那一栏（`data-float-rail`，`LeftRail` 那一层）：~~`[data-swap-cell="rail"]`~~ 时间轴那一格的空壳还在中间，左栏 portal 走了它是空的。
              holdsRail: veil.querySelector("[data-float-rail]") !== null,
            },
    };
  });
}

/**
 * 量「这一块」，**等糊不糊那件事真定下来了再量**。`min` 是这个视图再窄就没法用的那个数，`where` 是红的时候那句话的开头。
 *
 * 遮罩是 `useSqueezeGuard` 在 ResizeObserver 回调里挂的（`src/variants/centerSqueeze.ts`）：故事计划页四个视图**共用一个守卫**，切视图那一下
 * 先撤掉上一块的，新那一块挂上之后，下一帧的 ResizeObserver 才量出它多宽、该不该糊；拖线也一样，拖完那一帧才重量。那一帧**绘制之前**就
 * 糊上了（逐帧账本核过：300 次视图插入，遮罩全在插入后的第一帧挂上，没有一帧画成没糊的样子——作者看不到），可 `open()` / 拖完回来到
 * 下一帧之间，`evaluate` 插得进去：原来立刻量，量到的就是「新那一块挂上了、还没量」那一拍，`veil` 是 null（2026-10-02 串行 30 次红 6 次，
 * 全是「时序图（换过去在右边 260）：窄过 360 没糊」）。
 *
 * 所以按宽度分两种等（宽度本身不等：它是排版定的，不看糊没糊）：
 * - **窄过 `min`**：等遮罩真出现（`expect.poll`）。永远不挂的话，等到超时红在这一句上。
 * - **没窄过**：等两帧——第二个 rAF 跑的时候，第一帧的 ResizeObserver 已经量过、该撤的已经撤了——再问「没糊」。不等的话，拖回来那一下旧的
 *   遮罩还没撤就会假红；反过来，一个**不该挂**的遮罩也可能还没挂上，「没糊」那一句就假绿。等的是一件事（那一帧量过了），不是一段时长。
 */
async function inspectSettled(page: Page, name: string, min: number, where: string) {
  const { width } = await inspect(page, name);
  if (width < min) {
    await expect
      .poll(async () => (await inspect(page, name)).veil !== null, { message: `${where}：窄过 ${min} 没糊` })
      .toBe(true);
  } else {
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  return inspect(page, name);
}

/**
 * 摆法是**按那一块的宽度**换的，不是按窗口：换过去时窗口一直是 1440，按窗口换的话右边那一格多窄都是宽的摆法。各视图换摆法的那个宽度
 * （类名里的 `@min-[…]:` / `@max-[…]:`）：故事线主列 + 详情 700 以下上下排；时序图工具条 600 以下折行（图例掉到下一行）；世界观卡
 * 640 以下标题和登场 / 退场那一格上下排。
 */
async function checkArrangement(page: Page, view: View, width: number, where: string) {
  const fit = pane(page, view.name);
  if (view.name === "故事线") {
    const main = await box(fit.getByRole("main"));
    const details = await box(fit.locator("[data-plan-details]"));
    const stacked = details.y >= main.y + main.height - 1;
    expect(stacked, `${where}：主列和详情${width < 700 ? "该上下排" : "该并排"}`).toBe(width < 700);
  }
  if (view.name === "时序图") {
    /*
      ~~600 以下折行（图例掉到选线下拉那一行下面）~~：选线的下拉挪进左栏当图例以后（作者 11-14 批的左侧导航），工具条只剩排法两颗 + 图例三个字，
      窄了折不折看字多宽、不是一条规矩。剩下的规矩：600 起三格一行（排法在正中）；多窄都不拆字、不出这一块（上面 `overflow` / `outside` / `clipped`）。
    */
    if (width >= 600) {
      const mode = await box(fit.getByRole("button", { name: "计划节点序", exact: true }));
      const legend = await box(fit.getByText("补间", { exact: true }));
      expect(legend.y < mode.y + mode.height - 1, `${where}：工具条该一行`).toBe(true);
    }
  }
  if (view.name === "世界观") {
    const title = await box(fit.getByRole("textbox", { name: "设定标题" }));
    const range = await box(fit.getByRole("button", { name: "登场时间" }));
    const sideBySide = range.x >= right(title) - 1;
    expect(sideBySide, `${where}：标题和登场 / 退场${width < 640 ? "该上下排" : "该并排"}`).toBe(width >= 640);
  }
}

/** ~~`swapped`：换过去在右边那一格 / 没换在中间那一格~~ → 页面在哪一组（作者 11-15 批的标签页：左右互换是两组整组对换）。 */
type Layout = { side: "left" | "right"; width: number };

/** 协作那一组在左边没有（互换过）。 */
const collabOnLeft = async (page: Page) => (await page.locator('[data-tab-group="left"] [aria-label="统一侧边栏"]').count()) > 0;

/**
 * 摆成「这一块所在的那一组是 `width` 宽」：~~换过去是右边那一格（`rightWidthSwapped`）、没换是中间那一格~~——标签页里协作那一格定宽、页面那一组占剩下的，
 * 两边同一个算法：协作那一格 = 窗口 − 68 − 240 − `width`。在右组（窗口 1440）：互换一次，标签记录记着，之后刷新还在右组；在左组（窗口 1508：
 * 1200 + 图标栏 + 列表栏，同原来「没换」那一份）。写进程序设置那一份，刷新。
 */
async function layOut(page: Page, layout: Layout) {
  // 图标栏在上（缺省）：~~1200 + 68 + 240~~、~~窗口 − 68 − 240 − width~~，不再减图标栏那 68；高照 `sameRoomAsLeftRail` 多 58。
  const viewport = layout.side === "right" ? WIDTH : 1200 + 240;
  await page.setViewportSize({ width: viewport, height: sameRoomAsLeftRail(0, 900).height });
  await page.evaluate((value) => window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify(value)), { rightWidth: viewport - 240 - layout.width });
  await page.reload();
  // 先等协作那一格挂上再问它在哪一组：刚刷新那一拍它还没挂上，数出来是 0，会当成「在右组」再点一次互换——把已经换过去的又换回来（s11 @3a76b35 红过一次）。
  await expect(page.getByRole("complementary", { name: "统一侧边栏" })).toBeVisible();
  if ((layout.side === "right") !== (await collabOnLeft(page))) {
    await page.locator("[data-tab-swap]").click();
    await expect.poll(() => collabOnLeft(page)).toBe(layout.side === "right");
  }
}

async function checkAt(page: Page, layout: Layout) {
  for (const view of VIEWS) {
    await open(page, view);
    const where = `${view.name}（${layout.side === "right" ? "在右组" : "在左组"} ${layout.width}）`;
    const seen = await inspectSettled(page, view.name, view.min, where);
    // 量的是这一块自己：那一组的宽减掉这一页自己留在里面的（只有时间轴两条边线）。~~换过去就是那一格的宽~~：左组、右组同一个摆法。
    const expected = layout.width - view.rail;
    expect(Math.abs(seen.width - expected), `${where}：那一块 ${seen.width}，该是 ${expected}`).toBeLessThanOrEqual(3);
    // 不管糊没糊，页面和那一块往上的每一层都不横滚。
    expect(seen.ancestors, `${where}：横着滚了`).toEqual([]);
    if (seen.width < view.min) {
      expect(seen.veil, `${where}：窄过 ${view.min} 没糊`).not.toBeNull();
      expect(seen.veil!.inert, `${where}：糊了但没 inert`).toBe(true);
      expect(seen.veil!.blurred, `${where}：糊了但 filter 里没有 blur`).toBe(true);
      // ~~换过去糊的是右边那一格自己；没换糊的是整个中间那一格~~：左组、右组都糊这一页外面那一层（同原来「没换」），不是这一块自己。
      expect(seen.veil!.self, `${where}：糊错了层`).toBe(false);
      // ~~没换时连左栏一起糊~~：左栏住进了列表栏（作者 11-14 批的左侧导航），哪一页糊都糊不到它，换没换都一样。
      expect(seen.veil!.holdsRail, `${where}：左栏被糊进去了`).toBe(false);
      continue;
    }
    expect(seen.veil, `${where}：没窄过 ${view.min} 却糊了`).toBeNull();
    expect(seen.overflow, `${where}：里面有放不下的`).toEqual([]);
    expect(seen.outside, `${where}：有按钮 / 输入框露出这一块`).toEqual([]);
    expect(seen.clipped, `${where}：按钮上的字被截了`).toEqual([]);
    expect(seen.hit, `${where}：正中打不到这一块的内容`).toBe(true);
    await checkArrangement(page, view, seen.width, where);
    // ~~「大纲 · N 字」那条抬头换过去在右边那一格顶上：放不下就折行~~——那一条作者 10-06 去掉了（「去掉这一栏」）。
    if (layout.side === "right" && layout.width === 480 && view.page === "plan") await shoot(page, `${view.name}-480.png`);
    if (layout.side === "right" && layout.width === 360 && view.name === "故事线") await shoot(page, "故事线-360.png");
  }
}

test("在右组（~~换过去在右边那一格~~）：260 / 360 / 480 / 640 / 800 各量一遍——不横滚、按钮都在、内容看得见；窄过最小可用宽度的是糊的", async ({ page }) => {
  test.setTimeout(300_000);
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  for (const width of [260, 360, 480, 640, 800]) {
    await layOut(page, { side: "right", width });
    await checkAt(page, { side: "right", width });
  }
});

test("在左组（~~没换、在中间那一格~~）：360 / 480 / 640 / 800 各量一遍——同一套规矩（量的是那一块，不算这一页自己的左栏）", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/");
  for (const width of [360, 480, 640, 800]) {
    await layOut(page, { side: "left", width });
    await checkAt(page, { side: "left", width });
  }
});

test("故事计划页在右组、拖到 480：详情排到主列下面，选一个节点、改正文存下去；拖到最小可用宽度以下糊上；拖回来恢复", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");
  await railItem(page, "故事线").click();
  const lines = page.getByRole("complementary", { name: "故事线" });
  await expect(lines).toBeVisible();

  // 互换（~~指到线的正中出那颗按钮~~：互换按钮常驻在分隔线顶上）：故事线那一页到右组，协作到左组。
  await page.locator("[data-tab-swap]").click();
  await expect.poll(() => collabOnLeft(page)).toBe(true);
  const fit = pane(page, "故事线");
  expect(Math.round((await box(fit)).width)).toBe(PAGE_DEFAULT);

  // 往右拖 252：协作那一格 400 → 652，右组那一页 732 → 480（~~右边那一格 720 → 480~~）。
  await dragLine(page, PAGE_DEFAULT - 480);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(PAGE_SPACE - 480);
  const paneBox = await box(fit);
  expect(Math.round(paneBox.width)).toBe(480);
  expect(Math.round(right(paneBox))).toBe(WIDTH);

  // 主列、详情上下排：详情在主列下面，两样都整宽、都在这一块里；没有一层横着滚。
  const main = fit.getByRole("main");
  const details = fit.locator("[data-plan-details]");
  const mainBox = await box(main);
  const detailsBox = await box(details);
  expect(detailsBox.y).toBeGreaterThanOrEqual(mainBox.y + mainBox.height - 1);
  expect(Math.round(detailsBox.width)).toBe(480);
  expect(Math.round(mainBox.width)).toBe(480);
  expect((await inspect(page, "故事线")).ancestors).toEqual([]);

  // 选一个节点（~~左栏那一条里的「2 青绫私信」~~：左栏那棵树 2026-10-06 随故事线换成大纲删掉了，点大纲里它的标题）：详情换成它，
  // 标题、摘要（~~正文~~）那两格就在屏幕上、整个在这一块里。
  const outlineTitle = (line: string, number: string) =>
    fit.getByRole("tree", { name: "故事线大纲" }).getByRole("region", { name: line, exact: true }).getByRole("textbox", { name: `${number} 标题`, exact: true });
  await outlineTitle("主线", "2").click();
  const title = details.getByRole("textbox", { name: "节点标题" });
  const body = details.getByRole("textbox", { name: "摘要", exact: true });
  await expect(title).toHaveValue("青绫私信");
  for (const field of [title, body]) {
    const at = await box(field);
    expect(at.x).toBeGreaterThanOrEqual(paneBox.x);
    expect(right(at)).toBeLessThanOrEqual(WIDTH);
    expect(at.y + at.height).toBeLessThanOrEqual(900);
  }
  expect(
    await body.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }),
  ).toBe(true);

  // 改正文：点进去、到末尾、打几个字，落到磁盘上。
  const before = readPlanNodeFromDisk(world.packagePath, "青绫私信").body;
  await body.click();
  await page.keyboard.press("End");
  await page.keyboard.type("窄栏补记");
  await expect(body).toHaveValue(`${before}窄栏补记`);
  await expect.poll(() => readPlanNodeFromDisk(world.packagePath, "青绫私信").body).toBe(`${before}窄栏补记`);

  // 再往右拖 200：480 → 280，窄过 320：糊上、inert，内容不卸（刚改的字还在框里）。糊的是这一页外面那一层（~~右边那一格自己~~）。
  await dragLine(page, 200);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(PAGE_SPACE - 280);
  const veiled = await inspectSettled(page, "故事线", STORY_LINE_MIN, "故事线拖到 280");
  expect(veiled.width).toBe(280);
  expect(veiled.veil).toEqual({ self: false, inert: true, blurred: true, holdsRail: false });
  expect(veiled.ancestors).toEqual([]);
  await expect(body).toHaveValue(`${before}窄栏补记`);
  // 糊着的那一块点不进去：焦点先挪开，再点在正文框上，焦点不进去。
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const bodyBox = await box(body);
  await page.mouse.click(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).not.toBe("摘要");
  // 左栏照常点得动：点「北衙旧案」那颗胶囊（~~「1 沈砚入巡夜司」那一行~~），右边（糊着）那一块只画这一条线。糊着的那一块 inert，读屏
  // 树里没有它，按 DOM 认。
  expect(await lines.evaluate((el) => el.closest("[inert]") === null)).toBe(true);
  // 线那一行的名字后面跟着「N 个节点」（作者 11-14 批的左侧导航，列表栏骨架）。
  await lines.getByRole("button", { name: /^北衙旧案\s*\d*( \d+ 个节点)?$/ }).click();
  await expect(fit.locator('section[aria-label="北衙旧案"]')).toHaveCount(1);
  await expect(fit.locator('section[aria-label="主线"]')).toHaveCount(0);
  await shoot(page, "糊着-故事线-280.png");

  // 拖回来：280 → 480，不糊、能点；再选回「青绫私信」，刚才改的字在。
  await dragLine(page, -200);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(PAGE_SPACE - 480);
  expect((await inspectSettled(page, "故事线", STORY_LINE_MIN, "故事线拖回 480")).veil).toBeNull();
  await lines.getByRole("button", { name: /^主线\s*\d*( \d+ 个节点)?$/ }).click();
  await outlineTitle("主线", "2").click();
  await expect(title).toHaveValue("青绫私信");
  await expect(body).toHaveValue(`${before}窄栏补记`);
  await body.click();
  await expect(body).toBeFocused();
});

test("时序图拖窄：图在自己的滚动区里横着滚得动，页面不横滚；工具条折行，每颗按钮都在", async ({ page }) => {
  await page.goto("/");
  await railItem(page, "时序图").click();
  await page.locator("[data-tab-swap]").click();
  await expect.poll(() => collabOnLeft(page)).toBe(true);

  // 右组那一页 732 → 400（~~720 → 400~~：协作那一格往右拖宽 332）。
  await dragLine(page, PAGE_DEFAULT - 400);
  await expect.poll(async () => (await stored(page)).rightWidth).toBe(PAGE_SPACE - 400);
  const fit = pane(page, "时序图");
  const seen = await inspectSettled(page, "时序图", CHRONOLOGY_MIN, "时序图拖到 400");
  expect(seen.width).toBe(400);
  expect(seen.veil).toBeNull();
  expect(seen.ancestors).toEqual([]);
  expect(seen.overflow).toEqual([]);
  expect(seen.outside).toEqual([]);
  expect(seen.clipped).toEqual([]);

  // 图比这一块宽，在它自己的滚动区里：横向滚轮滚得动，滚的是它，页面和这一块都不动。
  const chart = fit.locator("[data-scrolls-x]");
  const [scrollWidth, clientWidth] = await chart.evaluate((el) => [el.scrollWidth, el.clientWidth]);
  expect(scrollWidth).toBeGreaterThan(clientWidth);
  const chartBox = await box(chart);
  await page.mouse.move(chartBox.x + chartBox.width / 2, chartBox.y + chartBox.height / 2);
  await page.mouse.wheel(240, 0);
  await expect.poll(() => chart.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  expect(await fit.evaluate((el) => el.scrollLeft)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollLeft)).toBe(0);
  expect(chartBox.width).toBeLessThanOrEqual(400);

  // 工具条：~~折行：图例掉到线和排法那一行下面~~（选线的下拉挪进左栏当图例以后——作者 11-14 批的左侧导航——折不折看字多宽）；两种排法的按钮、
  // 图例三个字一个字都没拆开，都在这一块里。
  const block = await box(fit);
  for (const mode of ["计划节点序", "全书章序"]) {
    const button = fit.getByRole("button", { name: mode, exact: true });
    const at = await box(button);
    expect(at.height, mode).toBeLessThan(44);
    expect(right(at), mode).toBeLessThanOrEqual(right(block) + 0.5);
  }
  for (const word of ["声明", "继承", "补间"]) {
    const at = await box(fit.getByText(word, { exact: true }));
    expect(at.height, word).toBeLessThan(24);
    expect(right(at), word).toBeLessThanOrEqual(right(block) + 0.5);
  }
});
