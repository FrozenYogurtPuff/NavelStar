import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";

/*
  标签多了先变窄、再放不下挪进「⌄ N」、当前那个一直在、标签栏不再横着滚（作者 11-22：「侧边栏页签多了之后，会出现滚动条 1. 导致整体位置上升偏移，上部分看着不完整；
  2. 页面多的时候不应该都是先压缩单标签长度，实在不行的话显示不全，更多标签挪动到下拉菜单中吗？」单子 order-tab-overflow）。真浏览器、真后端、样书。

  - 右组开 10 个协作标签（1280 / 1920 各一遍）：标签栏不横滚、高度和标签上下沿同只有一个标签时；「⌄ N」的数 = 没画的个数；画着的放得下、再多一个就放不下；
    切到被藏的那一个 → 它进标签栏；窗口变宽多画几个、变窄少画几个；关掉几个 → 藏着的回来。
  - 藏了几个以后拖：拖到换进来的当前那个后面，这一组里它就排在那个后面。
  几个宽度下画几个、换进来的是哪一个、「⌄」菜单的分线在 vitest `tabs/tabOverflow.test.tsx`。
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

type Side = "left" | "right";
const bar = (page: Page, side: Side): Locator => page.locator(`[data-tab-bar="${side}"]`);
const chips = (page: Page, side: Side): Locator => bar(page, side).locator('[role="tablist"] [role="tab"][data-tab-id]');
const listButton = (page: Page, side: Side): Locator => page.locator(`[data-tab-list="${side}"]`);
const allMenu = (page: Page): Locator => page.getByRole("menu", { name: "这一栏全部标签" });
const ids = (page: Page, side: Side) => chips(page, side).evaluateAll((all) => all.map((one) => one.getAttribute("data-tab-id") ?? ""));
const activeId = (page: Page, side: Side) => bar(page, side).locator('[role="tab"][aria-selected="true"]').getAttribute("data-tab-id");

async function newTab(page: Page, side: Side, item: string) {
  await page.locator(`[data-tab-new="${side}"]`).click();
  await page.locator(`[data-tab-new-menu="${side}"]`).getByRole("menuitem", { name: item, exact: true }).click();
}

/**
 * 这一条标签栏此刻的样子：画着几个、「⌄」上的数、标签那一排横没横着溢出 / 滚过、栏和标签的上下沿、画着的标签是不是都在那一排里头、
 * [+] 和「⌄」之间那一块空（`spare`）有多宽（再放一个标签要 100 + 3）。
 */
function measure(page: Page, side: Side) {
  return bar(page, side).evaluate((element) => {
    const list = element.querySelector<HTMLElement>('[role="tablist"]')!;
    const chips = [...list.querySelectorAll<HTMLElement>('[role="tab"][data-tab-id]')];
    const add = element.querySelector<HTMLElement>("[data-tab-new]")!.getBoundingClientRect();
    const spacer = element.querySelector<HTMLElement>("[data-tab-new]")!.parentElement!.nextElementSibling!.getBoundingClientRect();
    const frame = list.getBoundingClientRect();
    const boxes = chips.map((chip) => chip.getBoundingClientRect());
    const box = element.getBoundingClientRect();
    return {
      drawn: chips.length,
      hidden: Number(element.querySelector<HTMLElement>("[data-tab-list]")!.dataset.tabHiddenCount),
      label: element.querySelector<HTMLElement>("[data-tab-list]")!.textContent ?? "",
      overflow: list.scrollWidth - list.clientWidth,
      scrolled: list.scrollLeft,
      bar: { top: Math.round(box.top), height: Math.round(box.height) },
      chipTops: [...new Set(boxes.map((one) => Math.round(one.top)))],
      chipHeights: [...new Set(boxes.map((one) => Math.round(one.height)))],
      inside: boxes.every((one) => one.left >= frame.left - 0.5 && one.right <= frame.right + 0.5),
      beforeAdd: boxes.length === 0 || boxes[boxes.length - 1].right <= add.left + 0.5,
      minWidth: Math.min(...boxes.map((one) => one.width)),
      spare: spacer.width,
    };
  });
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
]) {
  test(`右组开 10 个协作标签（${viewport.width}）：不横滚、高度不变、「⌄ N」数对；切到藏着的那个它进栏；变宽变窄、关掉几个，藏着的回来`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(chips(page, "right")).toHaveCount(1);
    const one = await measure(page, "right");
    expect(one.hidden).toBe(0);
    expect(one.label).toBe("");

    for (let n = 1; n < 10; n += 1) await newTab(page, "right", "协作");
    const ten = await measure(page, "right");
    // 没横着溢出、没滚过；标签栏和标签的上下沿同只有一个标签的时候（作者报的就是滚动条把标签往上顶）。
    expect(ten.overflow, "标签那一排横着溢出了").toBeLessThanOrEqual(0);
    expect(ten.scrolled).toBe(0);
    expect(ten.bar).toEqual(one.bar);
    expect(ten.chipTops).toEqual(one.chipTops);
    expect(ten.chipHeights).toEqual(one.chipHeights);
    expect(ten.inside && ten.beforeAdd).toBe(true);
    // 画着的 + 藏着的 = 10；藏了几个钮上就写几；画着的都缩到最窄（100），剩下那块空再放不下一个（100 + 缝 3）。
    expect(ten.hidden).toBeGreaterThan(0);
    expect(ten.drawn + ten.hidden).toBe(10);
    expect(ten.label).toBe(String(ten.hidden));
    await expect(listButton(page, "right")).toHaveAccessibleName(`列出这一栏全部标签（${ten.hidden} 个未显示）`);
    expect(Math.round(ten.minWidth)).toBe(100);
    expect(ten.spare).toBeGreaterThanOrEqual(0);
    expect(ten.spare, "还放得下一个却藏了").toBeLessThan(103 + 1);

    // 「⌄」点开：10 个都在，线下面是没画的那几个；点最后一个藏着的 → 它是当前那个、画在栏里，个数照旧。
    await listButton(page, "right").click();
    await expect(allMenu(page).getByRole("menuitem")).toHaveCount(10);
    const away = allMenu(page).locator("[role=menuitem][data-tab-hidden]");
    await expect(away).toHaveCount(ten.hidden);
    const target = await away.first().getAttribute("data-tab-id");
    await away.first().click();
    await expect.poll(() => activeId(page, "right")).toBe(target);
    expect(await ids(page, "right")).toContain(target);
    const swapped = await measure(page, "right");
    expect(swapped.drawn).toBe(ten.drawn);
    expect(swapped.hidden).toBe(ten.hidden);
    expect(swapped.overflow).toBeLessThanOrEqual(0);

    /*
      窗口变宽变窄：右组是记着的宽（缺省 400，跟窗口无关），跟着窗口变的是左组——左组用 [+] 再开 8 种页面（一共 9 个），窗口拖到 1280 少画几个、
      拖到 2400 全画回来、「⌄」不带数，回到原来的宽又是原来那几个；每一步都不溢出、高度不变。
    */
    for (const item of ["故事线", "大纲", "时间轴", "时序图", "设定卡", "参考资料", "历史", "设置"]) await newTab(page, "left", item);
    const here = await measure(page, "left");
    expect(here.drawn + here.hidden).toBe(9);
    const sizes: number[] = [];
    for (const width of [1280, 2400, viewport.width]) {
      await page.setViewportSize({ width, height: viewport.height });
      await expect.poll(async () => (await measure(page, "left")).overflow, `${width} 宽时左组横着溢出了`).toBeLessThanOrEqual(0);
      const seen = await measure(page, "left");
      expect(seen.drawn + seen.hidden).toBe(9);
      expect(seen.bar.height).toBe(one.bar.height);
      expect(seen.chipHeights).toEqual(one.chipHeights);
      sizes.push(seen.drawn);
    }
    expect(sizes[0], "1280 宽左组 9 个应该藏几个").toBeLessThan(9);
    expect(sizes[1], "2400 宽左组 9 个应该全画").toBe(9);
    expect(sizes[2]).toBe(here.drawn);
    expect((await measure(page, "left")).label).toBe(here.hidden === 0 ? "" : String(here.hidden));
    expect((await measure(page, "right")).drawn).toBe(ten.drawn);

    // 关掉几个（每次关当前那个）：剩下的放得下时都画回来、「⌄」不带数。
    while ((await chips(page, "right").count()) + (await measure(page, "right")).hidden > ten.drawn - 1) {
      await bar(page, "right").locator('[role="tab"][aria-selected="true"]').getByRole("button", { name: /^关闭/ }).click();
    }
    const after = await measure(page, "right");
    expect(after.hidden).toBe(0);
    expect(after.label).toBe("");
    expect(after.drawn).toBe(ten.drawn - 1);
    expect(after.bar).toEqual(one.bar);
  });
}

test("藏了几个以后拖：拖到换进来的当前那个后面，这一组里它就排在那个后面", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  for (const item of ["故事线", "大纲", "时间轴", "时序图", "设定卡", "参考资料", "历史", "设置"]) await newTab(page, "right", item);
  const state = await measure(page, "right");
  expect(state.hidden, "1440 下右组 9 个应该藏几个").toBeGreaterThan(0);
  const chip = (name: string) => bar(page, "right").getByRole("tab", { name, exact: true });
  // 最后开的「设置」是当前那个、换进了最后一格；第二个「故事线」拖到它后面。
  await expect(chips(page, "right").last()).toHaveAccessibleName("设置");
  await expect(chip("故事线")).toBeVisible();
  const from = (await chip("故事线").boundingBox())!;
  const last = (await chip("设置").boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 2, { steps: 2 });
  await page.mouse.move(last.x + last.width + 6, last.y + last.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(bar(page, "right").locator('[role="tab"][aria-selected="true"]')).toHaveAccessibleName("故事线");
  await expect(chips(page, "right").last()).toHaveAccessibleName("故事线");
  // 再切回「设置」：「故事线」在这一组里排在它后面——藏着的那一截（「⌄」线下面，照先后）最后一个是「故事线」。
  await listButton(page, "right").click();
  await allMenu(page).getByRole("menuitem", { name: "设置", exact: true }).click();
  await expect(chips(page, "right").last()).toHaveAccessibleName("设置");
  await listButton(page, "right").click();
  await expect(allMenu(page).locator("[role=menuitem][data-tab-hidden]").last()).toHaveText("故事线");
});
