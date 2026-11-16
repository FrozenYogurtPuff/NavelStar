import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 改动预览按句判（作者 2026-10-07，CONTROL 问「一段很长、只有一小块地方改得比较碎的时候，要不要还是整段先红后绿」，作者答：「只有一小块
 * 改得很碎 可以这一小块（如当前句）先红后绿。」）。
 *
 * 真跑三条，各让 AI 真提一条正文改写（走 `/agent/chat` 记下），进 live 看正文预览（样例包第 3 章）：
 *
 * 1. **长段里只改碎一句**：第 9 段（四句）只把第二句改碎、第一句改一个词——屏幕上只有第二句原句（红、删除线）紧跟改后那一句（绿），
 *    就地在这一段的文字流里：原句接着上一句的句号排在同一行上，中间没有间距；量出来那两块的字就是那一句，这一段别的字都不在里面；
 *    第一句那个词照旧逐字。
 * 2. **两句挨着都碎**：同一段第二、三句都改碎——并成一块：一段红（两句原文）、一段绿（两句改后），不红绿红绿地交替。
 * 3. **整段每一句都碎**：第 3 段三句都改碎——照旧整段原文在上、改后在下，中间一道段距。
 *
 * 不拦网络（README 第 1 条）。截图放 `.tmp/diff-sentence-stack/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/diff-sentence-stack");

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

/** 样例包第 3 章第 9 段：四句。 */
const LONG = "伍长应声下去。廊下只剩雨后的滴水和远处隐约的铜铃声。沈砚没有立刻回值房。他在想那张纸——以及纸背后那个人为什么此刻才肯让他看见。";
const DRIP = ["廊下只剩雨后的滴水和远处隐约的铜铃声。", "廊上只余檐角漏雨和更远处若有若无的铃响。"] as const;
const BACK = ["沈砚没有立刻回值房。", "沈砚并未马上回去值宿。"] as const;
/** 样例包第 3 章第 3 段：三句，三句都改碎。 */
const LETTER = "信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时摸过同样的一批。";
/*
  ~~「……外头仿得再真，……他原不该识得，……」~~：作者 2026-10-14 起按半句切，那两截各只改一两个字、逐字了，这一段不再整段碎。第 3 条问的是
  「整段每一截都碎就整段上下」，把那两截改成也碎的。
*/
const LETTER_AFTER = "信封用的是陈年青绫笺。此纸唯北衙内库所藏，坊间纵有赝品，颜色总差一层。按说他无从知晓，偏偏三年前在北衙誊档时碰过同一批。";

async function enterLive(page: Page): Promise<Locator> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  const preview = page.getByRole("article", { name: "正文预览" });
  await expect(preview).toBeVisible();
  return preview;
}

type Rect = { readonly top: number; readonly left: number; readonly right: number; readonly bottom: number };

type Layout = {
  /** 「原文」那一块前面紧挨着的那个字（同一段上一句的最后一个字）的位置。 */
  readonly previous: { readonly top: number; readonly right: number } | null;
  /** 「原文」「改后」两块各自画出来的那几截矩形（跨行就是几截）。 */
  readonly before: readonly Rect[];
  readonly after: readonly Rect[];
  /** 「改后」那一块后面紧挨着的那个字（同一段下一句的头一个字）的位置。 */
  readonly next: { readonly top: number; readonly left: number } | null;
  /** 两块中间隔着别的东西没有（一道间距、一个字）。 */
  readonly adjacent: boolean;
  /** 从「原文」那一块头到「改后」那一块尾，一共是哪些字。 */
  readonly covered: string;
  readonly decoration: { readonly before: string; readonly after: string };
};

/** 量那一块：两块各占哪几截、前后紧挨着的那两个字在哪、中间夹没夹东西。 */
async function layoutOf(preview: Locator): Promise<Layout> {
  return preview.evaluate((article) => {
    const before = article.querySelector<HTMLElement>('[data-stacked="before"]')!;
    const after = article.querySelector<HTMLElement>('[data-stacked="after"]')!;
    /** 一个元素里最后（或头一个）不是换行的字，量它的矩形。 */
    const charRect = (node: Node | null, last: boolean): DOMRect | null => {
      if (node === null) return null;
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const texts: Text[] = [];
      for (let one = walker.nextNode(); one !== null; one = walker.nextNode()) texts.push(one as Text);
      for (const text of last ? texts.reverse() : texts) {
        const data = text.data;
        const indexes = [...data].map((_, at) => at);
        for (const at of last ? indexes.reverse() : indexes) {
          if (data[at] === "\n") continue;
          const range = document.createRange();
          range.setStart(text, at);
          range.setEnd(text, at + 1);
          return range.getBoundingClientRect();
        }
      }
      return null;
    };
    const rects = (element: HTMLElement) =>
      [...element.getClientRects()].map((rect) => ({ top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom }));
    const previous = charRect(before.previousElementSibling, true);
    const next = charRect(after.nextElementSibling, false);
    const span = document.createRange();
    span.setStartBefore(before);
    span.setEndAfter(after);
    return {
      previous: previous === null ? null : { top: previous.top, right: previous.right },
      before: rects(before),
      after: rects(after),
      next: next === null ? null : { top: next.top, left: next.left },
      adjacent: before.nextElementSibling === after,
      covered: span.toString(),
      decoration: {
        before: getComputedStyle(before).textDecorationLine,
        after: getComputedStyle(after).textDecorationLine,
      },
    };
  });
}

/**
 * 段里那几句先红后绿：整篇就这一处（两块），字就是那几句，读屏念得出名字；就地在文字流里——原句接着上一句排、改后紧跟原句、下一句
 * 紧跟改后，中间没有间距；原句划掉、改后不划。
 */
async function expectStackedInPlace(preview: Locator, before: string, after: string): Promise<Layout> {
  const groups = preview.getByRole("group");
  await expect(groups).toHaveCount(2);
  await expect(preview.getByRole("group", { name: "原文" })).toHaveText(before);
  await expect(preview.getByRole("group", { name: "改后" })).toHaveText(after);
  await expect(preview.locator('[data-stacked-scope="sentence"]')).toHaveCount(2);
  await expect(preview.locator("[data-stacked-gap]")).toHaveCount(0);
  const layout = await layoutOf(preview);
  expect(layout.adjacent).toBe(true);
  expect(layout.covered).toBe(before + after);
  expect(layout.decoration.before).toContain("line-through");
  expect(layout.decoration.after).not.toContain("line-through");
  // 原句的头一截和上一句的最后一个字在同一行上、就在它右边：接着排，不是另起一行的一整块。
  expect(layout.previous).not.toBeNull();
  expect(Math.abs(layout.before[0].top - layout.previous!.top)).toBeLessThan(2);
  expect(layout.before[0].left).toBeGreaterThanOrEqual(layout.previous!.right - 1);
  // 改后紧跟原句：原句最后一截的右边就是改后头一截的左边（同一行），或者正好折到下一行的行首。
  const lastBefore = layout.before[layout.before.length - 1];
  const firstAfter = layout.after[0];
  if (Math.abs(firstAfter.top - lastBefore.top) < 2) expect(Math.abs(firstAfter.left - lastBefore.right)).toBeLessThan(2);
  else expect(firstAfter.top).toBeGreaterThan(lastBefore.top);
  // 下一句紧跟改后：同一行接着排，或者正好折到下一行。
  expect(layout.next).not.toBeNull();
  const lastAfter = layout.after[layout.after.length - 1];
  if (Math.abs(layout.next!.top - lastAfter.top) < 2) expect(layout.next!.left).toBeGreaterThanOrEqual(lastAfter.right - 1);
  else expect(layout.next!.top).toBeGreaterThan(lastAfter.top);
  return layout;
}

/** 全页一张；再拍那一块的近照（`rows` 是那几块的矩形，往上、往下各留几行）。 */
async function shoot(page: Page, preview: Locator, name: string, rows: readonly Rect[]): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
  const box = await preview.boundingBox();
  if (box === null || rows.length === 0) return;
  const top = Math.max(0, Math.min(...rows.map((row) => row.top)) - 120);
  const bottom = Math.max(...rows.map((row) => row.bottom)) + 120;
  await page.screenshot({
    path: resolve(SHOTS, name.replace(".png", "-close.png")),
    clip: { x: box.x, y: top, width: box.width, height: bottom - top },
    animations: "disabled",
  });
}

test("长段里只改碎一句：只有那一句先红后绿，就地在段里；别的句逐字", async ({ page, world }) => {
  await proposeTextRounds(world, {
    threadId: "e2e-sentence-one",
    chapterId: "c3",
    rounds: [[{ exact: LONG, text: LONG.replace("下去", "退下").replace(DRIP[0], DRIP[1]) }]],
  });
  const preview = await enterLive(page);

  const layout = await expectStackedInPlace(preview, DRIP[0], DRIP[1]);
  // 这一段别的三句都不在那两块里：第一句那个词照旧逐字（删的「去」、加的「退」在那两块外面），后两句原样。
  const outside = (kind: "removed" | "added") => preview.locator(`[data-diff="${kind}"]:not([data-stacked])`);
  await expect(outside("removed")).toHaveText(["去"]);
  await expect(outside("added")).toHaveText(["退"]);
  await expect(preview).toContainText(`${BACK[0]}他在想那张纸`);
  await expect(preview.locator("[data-diff]")).toHaveCount(4);

  await shoot(page, preview, "1-one-sentence.png", [...layout.before, ...layout.after]);
});

test("两句挨着都碎：并成一块——一段红、一段绿，不交替", async ({ page, world }) => {
  await proposeTextRounds(world, {
    threadId: "e2e-sentence-two",
    chapterId: "c3",
    rounds: [[{ exact: LONG, text: LONG.replace(DRIP[0], DRIP[1]).replace(BACK[0], BACK[1]) }]],
  });
  const preview = await enterLive(page);

  const layout = await expectStackedInPlace(preview, DRIP[0] + BACK[0], DRIP[1] + BACK[1]);
  await expect(preview.locator("[data-diff]")).toHaveCount(2);

  await shoot(page, preview, "2-two-adjacent.png", [...layout.before, ...layout.after]);
});

test("整段每一句都碎：照旧整段原文在上、改后在下，中间一道段距", async ({ page, world }) => {
  await proposeTextRounds(world, {
    threadId: "e2e-sentence-whole",
    chapterId: "c3",
    rounds: [[{ exact: LETTER, text: LETTER_AFTER }]],
  });
  const preview = await enterLive(page);

  await expect(preview.getByRole("group")).toHaveCount(2);
  const original = preview.getByRole("group", { name: "原文" });
  const revised = preview.getByRole("group", { name: "改后" });
  await expect(original).toHaveText(LETTER);
  await expect(revised).toHaveText(LETTER_AFTER);
  await expect(preview.locator('[data-stacked-scope="paragraph"]')).toHaveCount(2);
  const [top, bottom] = [await original.boundingBox(), await revised.boundingBox()];
  expect(bottom!.y).toBeGreaterThan(top!.y + top!.height);
  const gap = await preview.locator("[data-stacked-gap]").evaluate((node) => node.getBoundingClientRect().height);
  expect(gap).toBeGreaterThan(0);

  const rows = await preview.evaluate((article) =>
    [...article.querySelectorAll<HTMLElement>("[data-stacked]")].flatMap((one) =>
      [...one.getClientRects()].map((rect) => ({ top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom })),
    ),
  );
  await shoot(page, preview, "3-whole-paragraph.png", rows);
});
