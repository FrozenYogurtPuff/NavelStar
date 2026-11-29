import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { clickRailPage, sidebarToggle } from "./lib/nav";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/*
  设置 → 外观新增「交换区域时不修改布局宽度」（作者 11-29，单子 order-fe-swap-keep-width）：
  1. 书内「设置 → 外观」与书架设置框均展示该复选框（位于「图标栏位置」下方），默认不勾选，勾选后刷新保留；
  2. 勾选后双正文不等宽互换（侧栏收起左 ~840 / 右 ~556，均 ≥ 520 不糊）：宽度不变（±1px）、节点不卸载重挂、
     文字折行重排后焦点/选区保留且两栏各自原焦点与阅读段落都留在视口原位置附近（不因沿用旧 scrollTop 飘出视口）；再换回同样稳固；
  3. 勾选后正文（800）+ 协作（400）互换：左栏保持 800（现为协作，贴底对话继续贴底）、右栏保持 400（现为正文，触发挤压模糊）；
     再换回左栏仍 800（正文回到原段落与焦点）、右栏仍 400（协作）；
  4. 取消勾选后互换：宽度恢复跟着页面对调（回归旧行为）。

  截图（1440×900，VITE_AGENTATION=off）落 `.tmp/swap-keep-width/`。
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
const SHOTS = resolve(HERE, "../../.tmp/swap-keep-width");
const KEY = "navelstar.appearance.v1";

type Side = "left" | "right";
const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const swapButton = (page: Page): Locator => page.locator("[data-tab-swap]");
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");
const collab = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const names = (page: Page, side: Side) =>
  group(page, side)
    .locator('[data-tab-id]:not([role="menuitem"])')
    .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? ""));
const widthOf = async (page: Page, side: Side) => (await group(page, side).boundingBox())?.width ?? 0;

/** 较长的中文段落：栏宽在 840 ↔ 556 之间切换时折行行数明显变化，若不做锚点恢复原 scrollTop 会把中间段落甩出视口。 */
const LONG = (tag: string) =>
  Array.from(
    { length: 65 },
    (_, at) =>
      `第${at + 1}段：${tag}夜雨把青绫纸的边角泡软了，沈砚把它摊在灯下一寸一寸地看，窗外巡夜司的铜铃在湿冷的风里响了三声，廊下灯影晃过半幅旧案卷。`,
  ).join("\n");

async function api(world: World, method: string, route: string, body?: unknown): Promise<void> {
  const answer = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(answer.ok, `${method} ${route} → ${answer.status}`).toBe(true);
}

async function dragBy(page: Page, target: Locator, dx: number) {
  const box = await target.boundingBox();
  if (box === null) throw new Error("量不到分隔线");
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(box.height / 2, 300);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

async function splitAt(page: Page, leftShare: number): Promise<void> {
  const left = await widthOf(page, "left");
  const right = await widthOf(page, "right");
  const wantedRight = Math.round((left + right) * (1 - leftShare));
  await dragBy(page, page.getByRole("separator", { name: "调整右侧栏宽度" }), right - wantedRight);
  await expect.poll(async () => Math.abs((await widthOf(page, "right")) - wantedRight)).toBeLessThanOrEqual(2);
}

async function twoChapters(page: Page): Promise<void> {
  await listColumn(page).getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("tab", { name: "3 青绫纸", selected: true })).toBeVisible();
  await swapButton(page).click();
  await page.getByRole("button", { name: "关闭「协作」", exact: true }).click();
  await page.locator('[data-tab-new="left"]').click();
  await page.locator('[data-tab-new-menu="left"]').getByRole("menuitem", { name: "正文", exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual(["3 青绫纸"]);
  await group(page, "right").getByRole("button", { name: "关闭「3 青绫纸」", exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual(["3 青绫纸"]);
  await expect.poll(() => names(page, "right")).toEqual(["1 入司"]);
}

async function markEditors(page: Page): Promise<void> {
  for (const side of ["left", "right"] as const) {
    const editor = group(page, side).getByRole("textbox", { name: "章节正文" });
    const chapter = side === "left" ? "c3" : "c1";
    await editor.evaluate((node, value) => node.setAttribute("data-probe-chapter", value), chapter);
  }
}

function scrollerOf(page: Page, chapter: string): Locator {
  return page.locator(`[data-probe-chapter="${chapter}"]`).locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')][1]");
}

async function scrollPhraseToOffset(page: Page, chapter: string, phrase: string, targetOffset: number): Promise<void> {
  await scrollerOf(page, chapter).evaluate(
    (box, { wanted, offset }) => {
      const editor = box.querySelector("[data-probe-chapter]")!;
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = node.textContent?.indexOf(wanted) ?? -1;
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const delta = range.getBoundingClientRect().top - box.getBoundingClientRect().top - offset;
        box.scrollTop += delta;
        return;
      }
      throw new Error(`找不到「${wanted}」`);
    },
    { wanted: phrase, offset: targetOffset },
  );
}

async function lookOf(
  page: Page,
  chapter: string,
  phrase: string,
): Promise<{ scrollTop: number; scrollHeight: number; clientHeight: number; offset: number; width: number; inView: boolean }> {
  return scrollerOf(page, chapter).evaluate((box, wanted) => {
    const editor = box.querySelector("[data-probe-chapter]")!;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const r = range.getBoundingClientRect();
      const br = box.getBoundingClientRect();
      const offset = r.top - br.top;
      return {
        scrollTop: box.scrollTop,
        scrollHeight: box.scrollHeight,
        clientHeight: box.clientHeight,
        offset,
        width: br.width,
        inView: r.bottom > br.top + 4 && r.top < br.bottom - 4,
      };
    }
    throw new Error(`找不到「${wanted}」`);
  }, phrase);
}

async function selectIn(page: Page, chapter: string, text: string): Promise<void> {
  await page.locator(`[data-probe-chapter="${chapter}"]`).evaluate((editor, wanted) => {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      (editor as HTMLElement).focus({ preventScroll: true });
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`找不到「${wanted}」`);
  }, text);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(text);
}

async function focusAndSelectionNow(page: Page): Promise<{ activeChapter: string | null; selectionChapter: string | null; text: string }> {
  return page.evaluate(() => {
    const active = document.activeElement;
    const activeChapter = active instanceof Element ? (active.closest("[data-probe-chapter]")?.getAttribute("data-probe-chapter") ?? null) : null;
    const selection = window.getSelection();
    const anchor = selection?.anchorNode ?? null;
    const selectionChapter =
      anchor === null ? null : ((anchor instanceof Element ? anchor : anchor.parentElement)?.closest("[data-probe-chapter]")?.getAttribute("data-probe-chapter") ?? null);
    return { activeChapter, selectionChapter, text: selection?.toString() ?? "" };
  });
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function settleFrames(page: Page): Promise<void> {
  await page.waitForTimeout(260);
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

test("设置 → 外观与书架设置框入口：复选框在「图标栏位置」下方、默认不勾选、勾选后刷新保留（拍图 1）", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  // 打开书内设置 → 外观。
  await clickRailPage(page, "设置");
  const nav = page.getByRole("navigation", { name: "设置分类" });
  await nav.getByRole("button", { name: "外观", exact: true }).click();
  const checkbox = page.getByRole("checkbox", { name: "交换区域时不修改布局宽度" });
  await expect(checkbox).toBeVisible();
  await expect(checkbox).not.toBeChecked();

  // 确认位于「图标栏位置」下方。
  const orderOk = await page.evaluate(() => {
    const rail = document.querySelector("[data-rail-position-setting]");
    const swap = document.querySelector("[data-swap-keep-width-setting]");
    return rail !== null && swap !== null && Boolean(rail.compareDocumentPosition(swap) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(orderOk).toBe(true);

  await page.locator("[data-swap-keep-width-setting]").evaluate((el) => el.scrollIntoView({ block: "end" }));
  await shoot(page, "1-设置-外观-复选框.png");

  // 勾选并确认立刻写入 localStorage，刷新后重新打开设置 → 外观仍保持勾选。
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  expect(await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").swapKeepLayoutWidth, KEY)).toBe(true);

  await page.reload();
  await clickRailPage(page, "设置");
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "外观", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "交换区域时不修改布局宽度" })).toBeChecked();

  // 回到书架打开设置框，同样展示「交换区域时不修改布局宽度」且与书内设置同步。
  await page.getByRole("button", { name: "回到书架", exact: true }).click();
  await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();
  await page.getByRole("button", { name: /^设置$/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "外观", exact: true }).click();
  const modalBox = dialog.getByRole("checkbox", { name: "交换区域时不修改布局宽度" });
  await expect(modalBox).toBeVisible();
  await expect(modalBox).toBeChecked();
  await modalBox.uncheck();
  await expect(modalBox).not.toBeChecked();
  expect(await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").swapKeepLayoutWidth, KEY)).toBe(false);
});

test("勾选后双正文不等宽互换（约 840 / 556）：宽度不变、不重挂、折行重排后原焦点与两栏阅读段落留在原位、选区与焦点不丢；再换回仍稳固（拍图 2、3）", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  await api(world, "PUT", "/chapters/c1/text", { text: LONG("一") });
  await api(world, "PUT", "/chapters/c3/text", { text: LONG("三") });

  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  // 先开双正文（左第 3 章、右第 1 章），再通过设置勾选「交换区域时不修改布局宽度」。
  await twoChapters(page);
  await sidebarToggle(page, "collapse").click();
  await expect(listColumn(page)).toHaveCount(0);
  // 1440 - 44 = 1396，按 60% / 40% 拉成左 ~838 / 右 ~558（两边都宽过 520，均不糊）。
  await splitAt(page, 0.6);

  // 通过 localStorage + reload 验证真实持久化的勾选态生效。
  await page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
    window.localStorage.setItem(key, JSON.stringify({ ...stored, swapKeepLayoutWidth: true }));
  }, KEY);
  await page.reload();
  await expect(group(page, "left").getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect(group(page, "right").getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await markEditors(page);

  const leftBefore = await widthOf(page, "left");
  const rightBefore = await widthOf(page, "right");
  expect(leftBefore).toBeGreaterThan(780);
  expect(rightBefore).toBeGreaterThanOrEqual(520);
  expect(leftBefore - rightBefore).toBeGreaterThan(220);

  // 左栏第 3 章滚到第 28 段并放焦点与选区；右栏第 1 章滚到第 26 段（无焦点对照阅读）。
  await scrollPhraseToOffset(page, "c1", "第26段：一", 180);
  await scrollPhraseToOffset(page, "c3", "第28段：三", 260);
  await selectIn(page, "c3", "第28段：三");
  await settleFrames(page);

  const c3Before = await lookOf(page, "c3", "第28段：三");
  const c1Before = await lookOf(page, "c1", "第26段：一");
  expect(c3Before.inView).toBe(true);
  expect(c1Before.inView).toBe(true);
  expect(await focusAndSelectionNow(page)).toEqual({ activeChapter: "c3", selectionChapter: "c3", text: "第28段：三" });

  await shoot(page, "2-双正文-勾选后互换前.png");

  // 第 1 次互换：左第 3 章（840 → 556 变窄长高），右第 1 章（556 → 840 变宽变矮）。
  await swapButton(page).click();
  await expect.poll(() => names(page, "right")).toEqual(["3 青绫纸"]);
  await expect.poll(() => names(page, "left")).toEqual(["1 入司"]);

  // 两边宽度不变（±1px），不卸载重挂。
  expect(Math.abs((await widthOf(page, "left")) - leftBefore)).toBeLessThanOrEqual(1);
  expect(Math.abs((await widthOf(page, "right")) - rightBefore)).toBeLessThanOrEqual(1);
  await expect(group(page, "right").locator('[data-probe-chapter="c3"]')).toHaveCount(1);
  await expect(group(page, "left").locator('[data-probe-chapter="c1"]')).toHaveCount(1);

  await settleFrames(page);
  const c3After = await lookOf(page, "c3", "第28段：三");
  const c1After = await lookOf(page, "c1", "第26段：一");

  // 确认真的发生了大幅折行重排（若不做锚点恢复、沿用旧 scrollTop，两段会被挤飞出视口）。
  expect(c3After.scrollHeight - c3Before.scrollHeight, "第 3 章变窄后总高没有显著增加").toBeGreaterThan(400);
  expect(c1Before.scrollHeight - c1After.scrollHeight, "第 1 章变宽后总高没有显著减少").toBeGreaterThan(400);
  expect(c3After.scrollTop, "第 3 章变窄后 scrollTop 未随之增加").toBeGreaterThan(c3Before.scrollTop + 250);
  expect(c1After.scrollTop, "第 1 章变宽后 scrollTop 未随之减小").toBeLessThan(c1Before.scrollTop - 250);

  // 核心断言：两栏焦点段落与阅读段落均稳稳留在原视口位置附近，且焦点与选区完整保留。
  expect(c3After.inView, "变窄后第 3 章焦点段落飘出视口").toBe(true);
  expect(Math.abs(c3After.offset - c3Before.offset), `第 3 章焦点段偏移过大：${c3Before.offset} → ${c3After.offset}`).toBeLessThanOrEqual(40);
  expect(c1After.inView, "变宽后第 1 章阅读段落飘出视口").toBe(true);
  expect(Math.abs(c1After.offset - c1Before.offset), `第 1 章阅读段偏移过大：${c1Before.offset} → ${c1After.offset}`).toBeLessThanOrEqual(65);
  expect(await focusAndSelectionNow(page), "鼠标点击互换后编辑器焦点或选区丢失").toEqual({
    activeChapter: "c3",
    selectionChapter: "c3",
    text: "第28段：三",
  });

  await shoot(page, "3-双正文-勾选后互换后.png");

  // 第 2 次互换（换回去）：两边宽度仍不变，原焦点/选区与两栏阅读段落仍保持原位。
  await swapButton(page).click();
  await expect.poll(() => names(page, "left")).toEqual(["3 青绫纸"]);
  await expect.poll(() => names(page, "right")).toEqual(["1 入司"]);
  expect(Math.abs((await widthOf(page, "left")) - leftBefore)).toBeLessThanOrEqual(1);
  expect(Math.abs((await widthOf(page, "right")) - rightBefore)).toBeLessThanOrEqual(1);

  await settleFrames(page);
  const c3Back = await lookOf(page, "c3", "第28段：三");
  const c1Back = await lookOf(page, "c1", "第26段：一");
  expect(c3Back.inView).toBe(true);
  expect(Math.abs(c3Back.offset - c3Before.offset)).toBeLessThanOrEqual(45);
  expect(c1Back.inView).toBe(true);
  expect(Math.abs(c1Back.offset - c1Before.offset)).toBeLessThanOrEqual(80);
  expect(await focusAndSelectionNow(page)).toEqual({
    activeChapter: "c3",
    selectionChapter: "c3",
    text: "第28段：三",
  });
});

test("勾选后正文（800）+ 协作（400）互换：左保持 800（协作宽排且贴底保持）、右保持 400（正文模糊）；换回后左仍 800（正文回原段落与焦点）、右仍 400", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  await api(world, "PUT", "/chapters/c3/text", { text: LONG("三") });
  await proposeTextRounds(world, {
    threadId: "e2e-swap-keep-collab",
    chapterId: "c3",
    rounds: [
      [{ exact: "第1段：三夜雨", text: "第1段：三细雨" }],
      [{ exact: "第2段：三夜雨", text: "第2段：三细雨" }],
      [{ exact: "第3段：三夜雨", text: "第3段：三细雨" }],
      [{ exact: "第4段：三夜雨", text: "第4段：三细雨" }],
      [{ exact: "第5段：三夜雨", text: "第5段：三细雨" }],
      [{ exact: "第6段：三夜雨", text: "第6段：三细雨" }],
    ],
  });

  await page.goto("/");
  await page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
    window.localStorage.setItem(key, JSON.stringify({ ...stored, swapKeepLayoutWidth: true }));
  }, KEY);
  await page.reload();

  await listColumn(page).getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await group(page, "left").getByRole("textbox", { name: "章节正文" }).evaluate((node) => node.setAttribute("data-probe-chapter", "c3"));

  // 左栏正文（800）先滚到第 24 段并聚焦选中（让协作底部的选区引用条先稳定展开），再将 6 轮协作对话滚至真正贴底。
  await scrollPhraseToOffset(page, "c3", "第24段：三", 240);
  await selectIn(page, "c3", "第24段：三");
  await collab(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(collab(page).locator("article[data-round-index]")).toHaveCount(6, { timeout: 30_000 });
  const collabScroll = collab(page).locator('[data-collab-scroll="live"]');
  await expect.poll(() => collabScroll.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
  await collabScroll.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await selectIn(page, "c3", "第24段：三");
  await settleFrames(page);
  await collabScroll.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  expect(await collabScroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(4);

  const leftW = await widthOf(page, "left");
  const rightW = await widthOf(page, "right");
  expect(Math.abs(leftW - 800)).toBeLessThanOrEqual(2);
  expect(Math.abs(rightW - 400)).toBeLessThanOrEqual(2);
  const c3Before = await lookOf(page, "c3", "第24段：三");
  expect(c3Before.inView).toBe(true);

  // 第 1 次互换：左栏保持 800（现为协作，贴底保持），右栏保持 400（现为正文，窄于 520 盖挤压模糊）。
  await swapButton(page).click();
  await expect.poll(async () => (await group(page, "left").locator('[aria-label="统一侧边栏"]').count()) > 0).toBe(true);
  expect(Math.abs((await widthOf(page, "left")) - leftW)).toBeLessThanOrEqual(1);
  expect(Math.abs((await widthOf(page, "right")) - rightW)).toBeLessThanOrEqual(1);
  await settleFrames(page);

  // 协作换到 800 宽后仍贴底。
  const collabBottomGap = await collabScroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  expect(collabBottomGap).toBeLessThanOrEqual(8);
  // 右栏正文 400 < 520 照现有规矩盖挤压模糊。
  await expect(group(page, "right").locator("[data-squeezed]").first()).toBeVisible();

  // 第 2 次互换（换回）：左栏仍 800（正文解除模糊，回到第 24 段并恢复焦点/选区），右栏仍 400（协作贴底）。
  await swapButton(page).click();
  await expect.poll(async () => (await group(page, "right").locator('[aria-label="统一侧边栏"]').count()) > 0).toBe(true);
  expect(Math.abs((await widthOf(page, "left")) - leftW)).toBeLessThanOrEqual(1);
  expect(Math.abs((await widthOf(page, "right")) - rightW)).toBeLessThanOrEqual(1);
  await expect(group(page, "left").locator("[data-squeezed]")).toHaveCount(0);
  await settleFrames(page);

  const c3Back = await lookOf(page, "c3", "第24段：三");
  expect(c3Back.inView, "换回宽栏后第 24 段未停在视口内").toBe(true);
  expect(await focusAndSelectionNow(page), "换回宽栏后焦点与选区未恢复").toEqual({
    activeChapter: "c3",
    selectionChapter: "c3",
    text: "第24段：三",
  });
  const collabBackGap = await collabScroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  expect(collabBackGap).toBeLessThanOrEqual(8);
});

test("取消勾选回归：关闭「交换区域时不修改布局宽度」后互换，两栏宽度恢复跟着页面对调", async ({ page, world }) => {
  test.setTimeout(120_000);
  await api(world, "PUT", "/chapters/c1/text", { text: LONG("一") });
  await api(world, "PUT", "/chapters/c3/text", { text: LONG("三") });

  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await twoChapters(page);
  await sidebarToggle(page, "collapse").click();
  await splitAt(page, 0.62);

  const a = await widthOf(page, "left");
  const b = await widthOf(page, "right");
  expect(a - b).toBeGreaterThan(250);

  // 开启 → 互换宽度保持不变。
  await page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
    window.localStorage.setItem(key, JSON.stringify({ ...stored, swapKeepLayoutWidth: true }));
  }, KEY);
  await page.reload();
  await expect(group(page, "left").getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await swapButton(page).click();
  await expect.poll(() => names(page, "right")).toEqual(["3 青绫纸"]);
  expect(Math.abs((await widthOf(page, "left")) - a)).toBeLessThanOrEqual(1);
  expect(Math.abs((await widthOf(page, "right")) - b)).toBeLessThanOrEqual(1);

  // 取消勾选（模拟在设置里取消）→ 再次互换，宽度恢复跟着页面对调（左 b、右 a）。
  await page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
    window.localStorage.setItem(key, JSON.stringify({ ...stored, swapKeepLayoutWidth: false }));
  }, KEY);
  await page.reload();
  await expect(group(page, "right").getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await swapButton(page).click();
  await expect.poll(() => names(page, "left")).toEqual(["3 青绫纸"]);
  await expect.poll(async () => Math.abs((await widthOf(page, "left")) - b)).toBeLessThanOrEqual(1);
  expect(Math.abs((await widthOf(page, "right")) - a)).toBeLessThanOrEqual(1);
});
