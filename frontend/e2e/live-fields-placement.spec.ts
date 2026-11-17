import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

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
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入审阅提议" }).click();
}

test("参考资料进 live：左栏那一行（一行）没有红绿、挂「改动」，何时参考进了悬停提示；详情何时参考、正文框有红绿，放大全屏还有", async ({ page, world }) => {
  await proposeToolRounds(world, {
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

  // —— 左栏那一行：~~红绿只落在何时参考那一行里~~——作者 11-15（导航3）：那一行压成一行，何时参考进了悬停提示（`title`）。这一条只改了何时参考和
  //    正文，名字没动：行上一个红绿都没有，靠底色和「改动」说「这一条被动了」；正文里的字一个都不在。——
  const row = page.locator('[data-material-row="m1"]');
  await expect(row.locator("[data-material-use-when-line]")).toHaveCount(0);
  await expect(row).toHaveAttribute("title", /^何时参考：/);
  await expect(row.getByText("改动", { exact: true })).toBeVisible();
  await expect(row.locator("[data-diff]")).toHaveCount(0);
  for (const words of ["街使巡行", "金吾", "夜禁", "鼓声绝", "非诏不得入"]) {
    await expect(row).not.toContainText(words);
  }
  // 底色真画出来（不被选中那一套的白底盖掉，同设定卡那一行）。~~rgb(253, 247, 236)~~：颜色合并（作者 11-17）以后 `#fdf7ec` 并进了强调色浅底 `#fdf1e6`。
  expect(await row.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe("rgb(253, 241, 230)");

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
  await proposeToolRounds(world, {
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
  // ~~「节点正文」~~：详情栏那一框 2026-10-06 起叫「摘要」；有 diff 时那一框整块换成只读的红绿，没有能打字的框。
  await expect(page.getByRole("complementary", { name: "节点详情" }).getByRole("textbox", { name: "摘要", exact: true })).toHaveCount(0);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "4-plan-node-body.png"), animations: "disabled" });
});

test("自查 · 章名：改名画在正文抬头的名字上（侧栏那一行同一份）", async ({ page, world }) => {
  await proposeToolRounds(world, {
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
  await proposeToolRounds(world, {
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

/*
  收尾（CONTROL 10-05 定的那几条）：预览行要画（章纲预览、节点正文预览），设定卡那一行补上「被动了」的底色和「改动」。
*/

/**
 * 那一格里头一处红 / 绿是不是落在管行数的那一层**露出来的那几行里**：行数限制（`line-clamp-*`）把后面几行剪掉，剪掉的那一截
 * Playwright 照样算「可见」，所以按矩形量。
 */
async function shownInClamp(preview: ReturnType<Page["locator"]>, kind: "added" | "removed"): Promise<boolean> {
  return preview.evaluate((root, which) => {
    const clamp = root.parentElement?.closest('[class*="line-clamp-"]');
    const mark = root.querySelector(`[data-diff="${which}"]`);
    if (!(clamp instanceof HTMLElement) || mark === null) return false;
    const box = clamp.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(mark);
    const rect = Array.from(range.getClientRects()).find((one) => one.width > 0);
    return rect !== undefined && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
  }, kind);
}

test("收尾 · 计划节点：改正文，故事线大纲那一行的摘要预览有红绿，行数照旧", async ({ page, world }) => {
  await proposeToolRounds(world, {
    threadId: "e2e-live-node-preview",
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
            /*
              ~~「以夜试入职，先查青绫纸。」~~：作者 2026-10-14 起按半句切，「不提北衙旧事。」→「先查青绫纸。」那半句整个换掉、判成碎，先红后绿；只露
              一行的预览里先红后绿那一截只留改后，红字就不在那一行里了。这一条问的是「那一行有红有绿」，换成按半句仍逐字的改法（删「北衙」、加
              「，先查青绫纸」）。
            */
            body: "以夜试入职，不提旧事，先查青绫纸。",
            rationale: "live 节点正文预览",
          },
        },
      ],
    ],
  });
  await enterLive(page);
  await expect(page.locator("[data-live-node-body] [data-diff='added']").first()).toBeVisible();

  // ~~链上那张卡（中间那一条）~~：横向卡片 2026-10-06 随故事线换成大纲取消了，摘要预览只剩大纲那一行（下面）。
  /*
    行数照旧——**照旧的意思是跟不在 live 时一样**。~~这两处写的是 `block line-clamp-*`，`block` 在样式表里排在后面、顶掉了
    `display: -webkit-box`，行数限制在真浏览器里本来就没生效……这一单没动它，报告里交 CONTROL~~——10-05 fe 删了那几处的 `block`，
    行数限制真的生效了；压成几行由 `line-clamp-and-live-rows.spec.ts` 量（一行 / 三行，先断字真比那么多行长）。这里照旧只问红绿落在
    那一格露出来的那几行里。
  */

  // —— 大纲那一行（~~左栏那棵树~~）：预览那一格有红有绿，都在露出来的那一行里。——
  const row = page.getByRole("tree", { name: "故事线大纲" }).locator('[data-outline-row="n1"] [data-live-preview]');
  await expect(row).toHaveCount(1);
  await expect(row.locator('[data-diff="added"]')).toContainText(["先查青绫纸"]);
  expect(await shownInClamp(row, "added")).toBe(true);
  expect(await shownInClamp(row, "removed")).toBe(true);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "7-plan-node-previews.png"), animations: "disabled" });
});

test("收尾 · 设定卡：改描述，列表那一行有「被动了」的底色和「改动」", async ({ page, world }) => {
  await proposeToolRounds(world, {
    threadId: "e2e-live-setting-row",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_card",
          args: {
            action: "set_description",
            id: "k1",
            at: "origin",
            title: null,
            card_type: null,
            description: "巡夜司夜官。三年前曾在北衙抄档，肩上带伤。",
            exists_from: null,
            exists_until: null,
            rationale: "live 设定卡那一行",
          },
        },
      ],
    ],
  });
  await enterLive(page);
  const row = page.locator('[data-setting-row="k1"]');
  await expect(row).toHaveAttribute("data-live-mark", "changed");
  await expect(row.getByText("改动", { exact: true })).toBeVisible();
  await expect(row.locator("[data-diff]")).toHaveCount(0);
  /*
    底色要真画出来：落点总是选中这一张，选中那一套（`bg-white`）叠上去的话样式表里它排在后面、盖掉底色，jsdom 里类名都在、真浏览器里
    那一行是白的（第一版就是这样，这一条量出来的）。底色是 ~~`bg-[#fdf7ec]`~~ `bg-(color:--c-fdf7ec)`，颜色合并（作者 11-17）以后那一格并进了强调色浅底 `#fdf1e6`。
  */
  expect(await row.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe("rgb(253, 241, 230)");
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "8-setting-row.png"), animations: "disabled" });
});

/*
  章纲：样例包的章都还没写章纲（`sample_work.json` 里没有 `outline`），所以真后端这一条问的是「从没写过、提议写三行」——预览那一行
  本来不画，画 diff 时整段是绿的，而且还是一行高。「改动在后几行时窗口从那一行起」在 `live-structure.test.tsx`、`diff.test.ts` 里问。
*/
test("收尾 · 章纲：改章纲，章树那一行的预览有绿，还是一行高", async ({ page, world }) => {
  await proposeToolRounds(world, {
    threadId: "e2e-live-chapter-outline",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_outline",
          args: {
            scope: "chapter",
            id: "c1",
            outline: "沈砚入巡夜司，第一次摸到青绫纸。\n夜试那晚，名册上少了一行。\n他没有声张。",
            rationale: "live 章纲预览",
          },
        },
      ],
    ],
  });
  await enterLive(page);
  // 章纲那几类落在大纲页；章树那一行是作者走回创作页时看到的。
  await railItem(page, "正文").click();
  const preview = page.locator('[data-tree-row="c1"] [data-live-preview]');
  await expect(preview.locator('[data-diff="added"]').first()).toBeVisible();
  await expect(preview.locator('[data-diff="added"]').first()).toContainText("沈砚入巡夜司，第一次摸到青绫纸。");
  expect(await shownInClamp(preview, "added")).toBe(true);
  // 一行高：加上的有三行，`line-clamp-1` 真压住了（不带 `block`，带了就被顶掉）。行高 16px（`leading-4`）。
  const clamp = await preview.evaluate((node) => {
    const box = node.parentElement!.closest('[class*="line-clamp-"]') as HTMLElement;
    return { display: getComputedStyle(box).display, height: box.getBoundingClientRect().height };
  });
  // 判据是量出来的高度，不是 `display` 的计算值：这一格是 flex 列里的一项，Chrome 把它算成 `flow-root`，行数限制照样生效。
  expect(clamp.display).not.toBe("block");
  expect(clamp.height).toBeLessThanOrEqual(17);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "9-chapter-outline-preview.png"), animations: "disabled" });
});
