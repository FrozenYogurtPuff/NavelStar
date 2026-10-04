import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * live mode 的改动画在哪（作者 2026-10-05，世界观 → 参考资料）：「左侧参考资料列表应该只显示标题与何时参考的diff。正文部分要显示
 * 正文的diff。并且不管是文本框（缩小）情况还是放大正文全屏情况，都应该有diff显示。」
 *
 * 真跑一遍：样例包上让 AI 真提一条「改参考资料」（`propose_material` 的 edit，走 `/agent/chat` 记下，同 `live-beat.spec.ts`）——正文
 * 改成三段、何时参考补一截 → 侧栏点开那一轮、进 live mode（落点把人带到世界观 → 参考资料）→ 左栏那一行只有何时参考那一行带红绿、正文
 * 里的字一个都不在 → 详情的正文框有红绿 → 放大全屏还有，没有可写的框。参考资料今天没有哪一类提议会改标题（`material.edit` 只收正文和
 * 何时参考），所以真后端这一条问不到标题那一格；标题那一格在 `live-structure.test.tsx` 里补一格问。
 *
 * 不拦网络（README 第 1 条）。截图放 `.tmp/live-fields-placement/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/live-fields-placement");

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

/** 样例包 `m1`「唐代巡夜职掌摘录」改成三段：中间插一段、末一句另起一段。 */
const BODY_AFTER = "夜漏尽，街使巡行。火起则先告左右巡，再告金吾。\n\n夜禁：鼓声绝，止行人。\n\n文官私第，非诏不得入。";
const USE_WHEN_AFTER = "写值夜程序、报火旧例与失火追责";

/**
 * 一块字里几处的纵坐标（真排版量出来的）：按字找到它所在的那个文本节点，量那几个字的矩形。jsdom 量不出来，所以「三段各在各的行上」
 * 只在这里问（作者 10-05：「diff情况下也应该正常显示换行，不要所有的内容都塌缩在一行里」）。
 */
async function topsOf(block: ReturnType<Page["locator"]>, needles: readonly string[]): Promise<(number | null)[]> {
  return block.evaluate((root, words) => {
    const topOf = (needle: string): number | null => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = (node.textContent ?? "").indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        return range.getBoundingClientRect().top;
      }
      return null;
    };
    return words.map(topOf);
  }, needles);
}

/** 三段依次往下：每一段都量得到，而且一段比一段低。 */
function expectStacked(tops: readonly (number | null)[]) {
  expect(tops.every((top) => top !== null)).toBe(true);
  const [first, second, third] = tops as number[];
  expect(second).toBeGreaterThan(first);
  expect(third).toBeGreaterThan(second);
}

async function enterLive(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "live mode 进度" });
  await expect(panel.getByText("待处理 1 条")).toBeVisible({ timeout: 60_000 });
  await panel.getByRole("button", { name: "进入 live mode" }).click();
}

test("参考资料进 live：左栏只有何时参考的红绿，正文框有红绿，放大全屏还有", async ({ page, world }) => {
  proposeToolRounds(world, {
    threadId: "e2e-live-material",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_material",
          args: {
            action: "edit",
            id: "m1",
            title: null,
            body: BODY_AFTER,
            use_when: USE_WHEN_AFTER,
            after_id: null,
            rationale: "live 资料字段的落点",
          },
        },
      ],
    ],
  });
  await enterLive(page);

  // —— 左栏那一行：红绿只落在何时参考那一行里，正文里的字一个都不在。——
  const row = page.locator('[data-material-row="m1"]');
  const useWhen = row.locator("[data-material-use-when-line]");
  await expect(useWhen.locator('[data-diff="added"]')).toHaveText("与失火追责");
  const inRow = await row.locator("[data-diff]").count();
  expect(inRow).toBeGreaterThan(0);
  expect(await useWhen.locator("[data-diff]").count()).toBe(inRow);
  for (const words of ["街使巡行", "金吾", "夜禁", "鼓声绝", "非诏不得入"]) {
    await expect(row).not.toContainText(words);
  }

  // —— 详情：何时参考那一框、正文那一框各画各的。——
  await expect(page.locator("[data-live-material-use-when] [data-diff='added']")).toHaveText("与失火追责");
  const body = page.locator("[data-live-material-body]");
  await expect(body.locator('[data-diff="added"]').first()).toBeVisible();
  await expect(body).toContainText("夜禁：鼓声绝，止行人。");
  await expect(page.getByLabel("参考资料正文", { exact: true })).toHaveCount(0);
  // 换行：那一框是 pre-wrap（计算样式），三段各在各的行上，加上的四处换行各有一枚绿「↵」。
  expect(await body.evaluate((node) => getComputedStyle(node).whiteSpace)).toBe("pre-wrap");
  expectStacked(await topsOf(body, ["金吾", "夜禁", "文官私第"]));
  await expect(body.locator('[data-newline="added"]')).toHaveCount(4);
  await expect(body.locator('[data-newline="added"]').first()).toBeVisible();
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "1-material-row-and-detail.png"), animations: "disabled" });
  await body.screenshot({ path: resolve(SHOTS, "3-material-body-paragraphs.png"), animations: "disabled" });

  // —— 放大全屏：正文照样画 diff，没有可写的框。——
  await page.getByRole("button", { name: "展开参考资料正文全屏编辑" }).click();
  const doc = page.getByRole("region", { name: "参考资料正文文档" });
  const preview = doc.getByRole("article", { name: "正文预览" });
  await expect(preview.locator('[data-diff="added"]').first()).toBeVisible();
  await expect(preview).toContainText("夜禁：鼓声绝，止行人。");
  await expect(doc.getByRole("textbox")).toHaveCount(0);
  expect(await preview.evaluate((node) => getComputedStyle(node).whiteSpace)).toBe("pre-wrap");
  expectStacked(await topsOf(preview, ["金吾", "夜禁", "文官私第"]));
  await expect(preview.locator('[data-newline="added"]')).toHaveCount(4);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "2-material-fullscreen.png"), animations: "disabled" });
});

/*
  自查改过的那几页（同一条规矩：每一格的 diff 画在它平时显示的地方）。各真提一条、进 live、看那一格，各截一张。
*/

test("自查 · 计划节点：改正文画在节点详情的正文框里，打不进字", async ({ page, world }) => {
  proposeToolRounds(world, {
    threadId: "e2e-live-node-body",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_plan_node",
          args: {
            action: "edit_body",
            id: "n1",
            line_id: null,
            parent_id: null,
            after_id: null,
            title: null,
            body: "以夜试入职。\n不提北衙旧事，先查青绫纸。",
            rationale: "live 节点正文的落点",
          },
        },
      ],
    ],
  });
  await enterLive(page);
  const body = page.locator("[data-live-node-body]");
  await expect(body.locator('[data-diff="added"]').first()).toBeVisible();
  await expect(body).toContainText("先查青绫纸");
  await expect(body.locator('[data-newline="added"]')).toHaveCount(1);
  await expect(page.getByLabel("节点正文", { exact: true })).toHaveCount(0);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "4-plan-node-body.png"), animations: "disabled" });
});

test("自查 · 章名：改名画在正文抬头的名字上（侧栏那一行同一份）", async ({ page, world }) => {
  proposeToolRounds(world, {
    threadId: "e2e-live-chapter-title",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_chapter",
          args: {
            action: "rename",
            id: "c3",
            volume_id: null,
            after_id: null,
            title: "青绫",
            text: null,
            outline: null,
            rationale: "live 章名的落点",
          },
        },
      ],
    ],
  });
  await enterLive(page);
  const heading = page.getByRole("heading", { level: 1 }).locator("[data-live-chapter-title]");
  await expect(heading.locator('[data-diff="removed"]')).toHaveText("纸");
  await expect(page.locator('[data-tree-row="c3"] [data-diff="removed"]')).toHaveText("纸");
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "5-chapter-heading-rename.png"), animations: "disabled" });
});

test("自查 · 时间点：描述画在详情的描述框里，左边那一行只有名字的 diff", async ({ page, world }) => {
  proposeToolRounds(world, {
    threadId: "e2e-live-time-point",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_time_point",
          args: {
            action: "edit",
            id: "t1",
            parent_id: null,
            after_id: null,
            title: "初雪那夜",
            description: "沈砚第一次值夜。\n雪落了一夜。",
            rationale: "live 时间点的落点",
          },
        },
      ],
    ],
  });
  await enterLive(page);
  const row = page.locator('[data-row-id="t1"]');
  await expect(row.locator('[data-diff="added"]').first()).toBeVisible();
  await expect(row).not.toContainText("雪落了一夜");
  const description = page.locator("[data-live-time-description]");
  await expect(description).toContainText("雪落了一夜");
  await expect(description.locator('[data-diff="added"]').first()).toBeVisible();
  await expect(page.locator("[data-live-time-title] [data-diff='added']").first()).toBeVisible();
  await expect(page.getByLabel("描述", { exact: true })).toHaveCount(0);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "6-time-point-detail.png"), animations: "disabled" });
});
