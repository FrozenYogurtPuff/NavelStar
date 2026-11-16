import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { STATUS_INK } from "../src/statusWords";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 协作历史目录每一行「N 轮」后面那一排，每轮一颗状态图标（作者 10-19：「这个东西也改成更通俗易懂的icon，就是之前说的那个什么对错之类的。」
 * order-fe-round-mark-icons；~~每轮一个 7px 小方块，只靠颜色分~~）。真后端、真浏览器，不拦网络。
 *
 * 一条四轮的对话（产品路径真跑出来的：`proposeToolRounds`），进那条对话在提议卡上真点：第 1 轮「应用」、第 2 轮「放弃」、第 3 轮两条一条
 * 「应用」一条「放弃」（部分采纳）、第 4 轮留着待处理 → 回目录：那一排四颗依次是 ✓ ✕ 半对 ○（~~半实心圈~~，作者 10-20 换的），量的是
 * 画出来的那颗（`svg` 的框、算出来的描边色 / 填色、粗细，半对那颗另量它画的几笔），鼠标停在每一颗上，指针底下那一颗的 `title` 是那一档的字。
 *
 * 另一条三十轮都待处理的对话：一行装不下时整颗折到看不见的第二行、不切半颗；「N 轮」和相对时间不被挤掉，这一行不长高。
 * 截图在仓库根的 `.tmp/round-marks/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/round-marks");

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

// 截图放大三倍：图标只有 11px，一倍的截图里认不清是哪一颗。
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 3 });

const THREAD = "e2e-round-marks";
const CROWDED = "e2e-round-marks-crowded";
/** 只有目录那一行才有的那一档（部分采纳）的颜色，`CollabHistory.tsx` 的 `MARK_INK.partial`。 */
const PARTIAL_INK = "#b59a3c";

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page) => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const threadRow = (page: Page, threadId: string) => sidebar(page).locator(`[data-thread-row="${threadId}"]`);
const marksIn = (row: Locator) => row.locator("[data-round-marks] > [data-mark]");
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

function box(target: Locator, name: string) {
  return target.boundingBox().then((found) => {
    if (found === null) throw new Error(`量不到 ${name}`);
    return found;
  });
}

async function shoot(page: Page, target: Locator, name: string, pad = 8) {
  await mkdir(SHOTS, { recursive: true });
  const found = await box(target, name);
  await page.screenshot({
    path: resolve(SHOTS, name),
    animations: "disabled",
    clip: { x: Math.max(0, found.x - pad), y: Math.max(0, found.y - pad), width: found.width + pad * 2, height: found.height + pad * 2 },
  });
}

/** 那一轮里那一条提议卡上点「应用」/「放弃」，等卡上落定那一档的字。 */
async function decide(page: Page, round: number, itemId: string, button: "应用" | "放弃", settled: string) {
  const card = rounds(page).nth(round).locator(`[data-proposed-item-id="${itemId}"]`);
  await expect(card.getByRole("button", { name: button, exact: true })).toBeVisible({ timeout: 30_000 });
  await card.getByRole("button", { name: button, exact: true }).click();
  await expect(card.locator("[data-settled-tag]")).toHaveText(settled, { timeout: 15_000 });
}

/**
 * 那一颗画出来的样子：哪颗图标、框多大、描边色、粗细、填色；画了哪几笔（每一笔算出来的填色、`d`、画出来多长）。
 * `crosses`：第二笔正中那一点落不落在第一笔的描边上、两头落不落（半对那一道横穿 ✓：正中在上、两头都不在）。~~部分采纳那颗另量填实的那半边~~。
 */
async function drawn(mark: Locator) {
  return mark.evaluate((node) => {
    const svg = node.querySelector("svg");
    if (svg === null) return null;
    const rect = svg.getBoundingClientRect();
    const style = getComputedStyle(svg);
    const shapes = [...svg.querySelectorAll<SVGGeometryElement>("path, circle, ellipse, line, polyline, polygon, rect")];
    const [first, second] = shapes;
    const onFirst = (at: number) => {
      const point = second.getPointAtLength(at);
      return first.isPointInStroke(new DOMPoint(point.x, point.y));
    };
    return {
      icon: svg.getAttribute("data-icon"),
      width: rect.width,
      height: rect.height,
      stroke: style.stroke,
      strokeWidth: style.strokeWidth,
      fill: style.fill,
      shapes: shapes.map((shape) => ({ tag: shape.tagName, fill: getComputedStyle(shape).fill, d: shape.getAttribute("d"), length: shape.getTotalLength() })),
      crosses:
        second === undefined ? null : { middle: onFirst(second.getTotalLength() / 2), ends: [onFirst(0), onFirst(second.getTotalLength())] },
    };
  });
}

/** 鼠标停到这一颗正中，指针底下那个元素往上找到的第一个 `title`（浏览器悬停出的就是它）。 */
async function titleUnderPointer(page: Page, mark: Locator) {
  const found = await box(mark, "那一颗");
  const x = found.x + found.width / 2;
  const y = found.y + found.height / 2;
  await page.mouse.move(x, y);
  return page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest("[title]")?.getAttribute("title") ?? null, [x, y]);
}

test("目录那一排每轮一颗：已采纳 ✓、已拒绝 ✕、部分采纳 半对、待处理 ○；颜色是那一档、悬停有字；装不下时整颗收起、不挤掉时间", async ({ page, world }) => {
  const prose = (exact: string, next: string) => ({
    tool: "propose_text_change",
    args: { chapter_id: "c3", action: "replace_exact", exact_text: exact, new_text: next, rationale: "e2e" },
  });
  const material = (title: string) => ({
    tool: "propose_material",
    args: { action: "add", id: null, title, body: "他随身带着的手札。", use_when: "写到沈砚时", after_id: "m2", rationale: "e2e" },
  });
  const [first, second, third, fourth] = await proposeToolRounds(world, {
    threadId: THREAD,
    chapterId: "c3",
    rounds: [
      [prose("南市方向有火光", "南边坊里有火光")],
      [prose("先报火班，再报我", "先报火班，再来报我")],
      // 两条不同类：同一轮同类的会叠成一组，「应用」得先摊开。
      [prose("被潮气浸透一角", "被雨气浸透了半边"), material("沈砚手札")],
      [prose("隐约的铜铃声", "隐约的铜铃响")],
    ],
  });
  expect([first, second, third, fourth].map((one) => one.length)).toEqual([1, 1, 2, 1]);
  // 后提的这一条最近说过话，排在目录最上面；三十轮都待处理。
  const crowded = await proposeToolRounds(world, {
    threadId: CROWDED,
    chapterId: "c3",
    rounds: Array.from({ length: 30 }, (_, index) => [material(`手札 ${index + 1}`)]),
  });
  expect(crowded).toHaveLength(30);

  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const row = threadRow(page, THREAD);
  // 还没拿主意：四颗都是待处理那个空心圈。
  await expect(marksIn(row)).toHaveCount(4, { timeout: 30_000 });
  expect(await marksIn(row).evaluateAll((marks) => marks.map((mark) => mark.getAttribute("data-mark")))).toEqual(["pending", "pending", "pending", "pending"]);
  expect(await marksIn(row).locator('svg[data-icon="status-pending"]').count()).toBe(4);

  // 进这条对话，在提议卡上真点。
  await row.getByRole("button", { name: /第 1 轮：请改这几处/ }).click();
  await expect(rounds(page)).toHaveCount(4, { timeout: 30_000 });
  await decide(page, 0, first[0], "应用", "已采纳");
  await decide(page, 1, second[0], "放弃", "已拒绝");
  await decide(page, 2, third[0], "应用", "已采纳");
  await decide(page, 2, third[1], "放弃", "已拒绝");

  // 回目录。
  await sidebar(page).getByRole("button", { name: "列表", exact: true }).click();
  await expect(marksIn(row)).toHaveCount(4);
  await expect
    .poll(() => marksIn(row).evaluateAll((marks) => marks.map((mark) => mark.getAttribute("data-mark"))))
    .toEqual(["adopted", "rejected", "partial", "pending"]);

  const expected = [
    { icon: "status-adopted", ink: STATUS_INK.adopted, title: "已采纳" },
    { icon: "status-rejected", ink: STATUS_INK.rejected, title: "已拒绝" },
    { icon: "status-partial", ink: PARTIAL_INK, title: "部分采纳" },
    { icon: "status-pending", ink: STATUS_INK.pending, title: "待处理" },
  ];
  const adoptedCheck = (await drawn(marksIn(row).nth(0)))?.shapes.map((shape) => shape.d);
  expect(adoptedCheck, "已采纳那颗就一笔 ✓").toHaveLength(1);
  for (const [index, want] of expected.entries()) {
    const shown = await drawn(marksIn(row).nth(index));
    expect(shown, `第 ${index + 1} 颗不是画的图标`).not.toBeNull();
    expect(shown?.icon, `第 ${index + 1} 颗`).toBe(want.icon);
    // 大小同提议列表那一列（11px 那一档，图标 1em 见方），粗细同那几颗（1.8）。
    expect(shown?.width ?? 0, `第 ${index + 1} 颗的宽`).toBeGreaterThan(10);
    expect(shown?.width ?? 0, `第 ${index + 1} 颗的宽`).toBeLessThan(12);
    expect(shown?.height ?? 0, `第 ${index + 1} 颗的高`).toBeGreaterThan(10);
    expect(shown?.height ?? 0, `第 ${index + 1} 颗的高`).toBeLessThan(12);
    expect(shown?.strokeWidth, `第 ${index + 1} 颗的粗细`).toBe("1.8px");
    expect(shown?.stroke, `第 ${index + 1} 颗的颜色`).toBe(rgb(want.ink));
    // 半对（作者 10-20：「部分采纳的icon改成半对」）：全是描边、两笔——头一笔是已采纳那一笔 ✓，第二笔横穿它。~~填实的半边是那一档的色~~。
    if (want.icon === "status-partial") {
      expect(shown?.fill, "部分采纳那颗整颗不填").toBe("none");
      expect(shown?.shapes.map((shape) => shape.tag), "部分采纳那颗画了两笔").toEqual(["path", "path"]);
      expect(shown?.shapes.map((shape) => shape.fill), "两笔都不填").toEqual(["none", "none"]);
      for (const shape of shown?.shapes ?? []) expect(shape.length, "每一笔都画出了长短").toBeGreaterThan(2);
      expect(shown?.shapes[0].d, "头一笔就是已采纳那颗的 ✓").toBe(adoptedCheck?.[0]);
      expect(shown?.crosses, "第二笔横穿 ✓：正中落在 ✓ 的描边上，两头都露在外面").toEqual({ middle: true, ends: [false, false] });
    }
  }
  // 一排之间留着空，不挤成一团。
  const boxes = await marksIn(row).evaluateAll((marks) => marks.map((mark) => mark.getBoundingClientRect().toJSON() as DOMRect));
  for (let at = 1; at < boxes.length; at += 1) {
    expect(boxes[at].left - boxes[at - 1].right, `第 ${at} 颗和第 ${at + 1} 颗之间`).toBeGreaterThanOrEqual(3);
  }
  // 悬停：指针底下那一颗的字。
  for (const [index, want] of expected.entries()) {
    expect(await titleUnderPointer(page, marksIn(row).nth(index)), `停在第 ${index + 1} 颗上`).toBe(want.title);
  }
  // 这一行按钮的读屏名字不念这一排（外面那一层 aria-hidden）。
  await expect(row.locator("[data-round-marks]")).toHaveAttribute("aria-hidden", "true");
  const rowButton = row.getByRole("button", { name: /第 1 轮：请改这几处/ });
  await expect(rowButton).toHaveAccessibleName(/4 轮/);
  await expect(rowButton).not.toHaveAccessibleName(/已采纳|已拒绝|部分采纳|待处理/);
  await page.mouse.move(4, 4);
  await shoot(page, row, "1-row.png");

  // 三十轮那一条：装得下几颗画几颗，剩下的整颗折到看不见的第二行。
  const busy = threadRow(page, CROWDED);
  await expect(marksIn(busy)).toHaveCount(30);
  const strip = busy.locator("[data-round-marks]");
  const stripBox = await box(strip, "那一排");
  const placed = await marksIn(busy).evaluateAll((marks) => marks.map((mark) => mark.getBoundingClientRect().toJSON() as DOMRect));
  const inside = placed.filter((one) => one.left >= stripBox.x - 0.5 && one.right <= stripBox.x + stripBox.width + 0.5 && one.top >= stripBox.y - 0.5 && one.bottom <= stripBox.y + stripBox.height + 0.5);
  const below = placed.filter((one) => one.top >= stripBox.y + stripBox.height - 0.5);
  expect(inside.length, "看得见的那几颗").toBeGreaterThan(3);
  expect(inside.length, "三十颗不该全装得下（这一条问的就是装不下）").toBeLessThan(30);
  // 每一颗要么整颗在那一排里、要么整颗在看不见的第二行：没有被切掉半颗的。
  expect(inside.length + below.length).toBe(30);
  /*
    「N 轮」和相对时间都在、都在这一行按钮里，那一排不压着谁。第二期主页每条两行（作者 11-15，单子 order-tabs 5.1）：第一行第一句话 + 相对时间，
    第二行「最新：……」· 那一排 · 「N 轮」——~~一行里「N 轮」· 那一排 · 相对时间~~。那一排在第二行、排在「N 轮」左边。
  */
  const rounds30 = strip.locator("xpath=following-sibling::span[1]");
  const when = busy.locator("[data-thread-first]").locator("xpath=../span[last()]");
  // 那一格写「钉在哪 · N 轮」（第二期 5.1）：认结尾那一截。
  await expect(rounds30).toHaveText(/(^|· )30 轮$/);
  await expect(when).toBeVisible();
  const roundsBox = await box(rounds30, "「30 轮」");
  const whenBox = await box(when, "相对时间");
  const buttonBox = await box(busy.getByRole("button", { name: /第 1 轮：请改这几处/ }), "这一行");
  expect(stripBox.x + stripBox.width).toBeLessThanOrEqual(roundsBox.x + 0.5);
  expect(roundsBox.x + roundsBox.width).toBeLessThanOrEqual(buttonBox.x + buttonBox.width + 0.5);
  expect(whenBox.x + whenBox.width).toBeLessThanOrEqual(buttonBox.x + buttonBox.width + 0.5);
  expect(await when.evaluate((node) => node.scrollWidth <= node.clientWidth + 0.5)).toBe(true);
  // 「30 轮」不折成两行；这一行和四轮那一行一样高（第一句一样长）。
  expect(roundsBox.height).toBeLessThan(20);
  expect(Math.abs(buttonBox.height - (await box(row.getByRole("button", { name: /第 1 轮：请改这几处/ }), "四轮那一行")).height)).toBeLessThan(0.5);
  await shoot(page, busy, "2-crowded.png");
});
