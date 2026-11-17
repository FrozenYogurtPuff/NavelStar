import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * be 的 live 收尾报告 §4 那两条（10-05，CONTROL 定「都修」），真浏览器里量：
 *
 * 1. **`line-clamp-N` 真的压到 N 行**。改之前 10 处写的是 `block line-clamp-*`：`.block` 在生成的样式表里排在 `.line-clamp-*` 后面，
 *    把 `display: -webkit-box` 顶掉，行数限制失效（计划页左栏节点那一行写的是一行，摆了 2–3 行）。jsdom 不排版，只能在这里量高度。
 *    每一处都先断「这里的字真的比 N 行长」（`scrollHeight` 比框高），不然量的是本来就不超行的字，怎么改都绿。
 * 2. **有 live 记号的那一行，计算后的底色就是记号那一色**。改之前选中 / 常驻那一层底色和记号叠写，样式表里它们排在后面，落点那一行
 *    是白的 / 黄的、只剩一圈边。
 *
 * 夹具同 `live-fields-placement.spec.ts`：样例包上让 AI 真提一条（`proposeToolRounds`，走 `/agent/chat` 记下），侧栏点开那一轮、进 live。
 * 不拦网络（README 第 1 条）。截图放 `.tmp/clamp-and-selected/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/clamp-and-selected");

test.use({ viewport: { width: 1440, height: 900 } });

test.afterAll(async () => {
  await disposeAllWorlds();
});

/**
 * 改动那一档（落点 / 改了）的底色（`liveShadowUi.tsx` 的 `FULL_TONE`）。~~删除那一档 `#f6e0e0`~~：量它的那一条（挪走的节点）作者 10-07 起是压淡，不是红底。
 * ~~`#fdf7ec` = rgb(253, 247, 236)~~：颜色合并（作者 11-17）以后那一格并进了强调色浅底 `#fdf1e6`（类名没改）。
 */
const CHANGED = "rgb(253, 241, 230)";

type Call = { tool: string; args: Record<string, unknown> };

/** 起样例包、记下一轮提议，侧栏点开那一轮、进 live mode。 */
async function enterLive(page: Page, call: Call): Promise<World> {
  const world = await startSampleWorld();
  await proposeToolRounds(world, { threadId: `e2e-clamp-${call.tool}`, chapterId: "c3", rounds: [[call]] });
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入审阅提议" }).click();
  await expect(page.getByRole("group", { name: "审阅提议导航" })).toBeVisible();
  return world;
}

/** 一个 `line-clamp-N` 元素量出来的样子：N、高、行高、内容有多高。 */
async function clampOf(locator: Locator) {
  return locator.evaluate((node) => {
    const clamp = node.matches('[class*="line-clamp-"]') ? node : node.closest('[class*="line-clamp-"]');
    if (!(clamp instanceof HTMLElement)) return null;
    const style = getComputedStyle(clamp);
    const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.25;
    return {
      n: Number(/line-clamp-(\d+)/.exec(clamp.className)?.[1] ?? 0),
      height: clamp.getBoundingClientRect().height,
      lineHeight,
      content: clamp.scrollHeight,
      text: (clamp.textContent ?? "").slice(0, 24),
    };
  });
}

/** 不超过 N 行（留 1px 余量），而且这里的字真的比 N 行长。 */
async function expectClamped(locator: Locator, n: number) {
  const seen = await clampOf(locator);
  const said = JSON.stringify(seen);
  expect(seen, "这里没有 line-clamp").not.toBeNull();
  expect(seen!.n, said).toBe(n);
  expect(seen!.content, `前提：字比 ${n} 行长 ${said}`).toBeGreaterThan(n * seen!.lineHeight + 1);
  expect(seen!.height, said).toBeLessThanOrEqual(n * seen!.lineHeight + 1);
}

/** 这一屏上每一个看得见的 `line-clamp-N` 元素都不超过 N 行。交回量过几个、其中几个真的有字被压掉。 */
async function sweep(page: Page, where: string) {
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[class*="line-clamp-"]')]
      .filter((node) => node.getBoundingClientRect().height > 0)
      .map((node) => {
        const style = getComputedStyle(node);
        const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.25;
        const n = Number(/line-clamp-(\d+)/.exec(node.className)?.[1] ?? 0);
        return {
          n,
          height: Math.round(node.getBoundingClientRect().height),
          max: Math.round(n * lineHeight + 1),
          clipped: node.scrollHeight > n * lineHeight + 1,
          text: (node.textContent ?? "").slice(0, 16),
        };
      }),
  );
  expect(rows.filter((one) => one.height > one.max), `${where}：超过 N 行的`).toEqual([]);
  return { measured: rows.length, clipped: rows.filter((one) => one.clipped).length };
}

/** 计算后的底色。 */
const backgroundOf = (locator: Locator) => locator.evaluate((node) => getComputedStyle(node).backgroundColor);

test.describe("line-clamp 压得住", () => {
  /*
    ~~「计划页左栏节点那一行一行」~~：左栏那棵节点树 2026-10-06 随故事线换成大纲删掉了（左栏只剩线胶囊）；大纲里每一行的标题、摘要是
    会长高的输入框，不压行数，计划页这一屏没有 line-clamp 可量。这一条留下时间轴 / 世界观三屏。
  */
  test("不在 live：时间轴 / 世界观各屏的 line-clamp 都不超行", async ({ page }) => {
    const world = await startSampleWorld();
    try {
      await page.goto(world.baseURL);
      await page.getByRole("button", { name: "时间轴", exact: true }).click();
      await page.locator('[data-row-id="t1"] button').click();
      const timeline = await sweep(page, "时间轴");
      await railItem(page, "设定卡").click();
      await page.locator('[data-setting-row="k1"]').click();
      const cards = await sweep(page, "世界观 · 设定卡");
      await page.getByRole("button", { name: "参考资料", exact: true }).click();
      await sweep(page, "世界观 · 参考资料");
      // 记账：时间轴、设定卡两屏都量到了东西。~~参考资料那一屏也该量到（左栏那一行的「何时参考」是 line-clamp-1）~~——作者 11-15（导航3）：那一行压成一行、
      // 何时参考进了悬停提示，左栏没有 line-clamp 了；换成量那几行都是一行高（30 来高，名字那一格 `truncate`）。
      for (const [where, seen] of Object.entries({ timeline, cards })) {
        expect(seen.measured, `${where} 一个 line-clamp 都没量到`).toBeGreaterThan(0);
      }
      const materialRows = page.locator("[data-material-row]");
      expect(await materialRows.count(), "参考资料一行都没有（前提）").toBeGreaterThan(0);
      for (const height of await materialRows.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height))) {
        expect(height, "参考资料那一行不止一行高").toBeLessThanOrEqual(31);
      }
    } finally {
      await world.dispose();
    }
  });

  test("live 改节点正文（长、好几行）：故事线大纲那一行的摘要预览一行", async ({ page }) => {
    const world = await enterLive(page, {
      tool: "propose_plan_node",
      args: {
        action: "edit_body",
        id: "n1",
        line_id: null,
        parent_id: null,
        after_id: null,
        title: null,
        body: "以夜试入职，不提北衙旧事。\n先查青绫纸的来路，再查是谁把它送进了巡夜司的值房，又为什么偏偏挑在他第一次值夜的那一晚。\n纸背的墨点留着，不解释。",
        rationale: "行数",
      },
    });
    try {
      // 大纲那一行的摘要预览（`line-clamp-1`）在画 diff。~~左栏那棵树那一行、链上那张卡（`line-clamp-3`）~~：2026-10-06 换成大纲。
      const row = page.getByRole("tree", { name: "故事线大纲" }).locator("[data-live-preview]");
      await expect(row).toHaveCount(1);
      await expectClamped(row, 1);
      await page.mouse.move(1430, 890);
      await page.screenshot({ path: resolve(SHOTS, "2-live-node-previews.png"), animations: "disabled" });
    } finally {
      await world.dispose();
    }
  });

  // ~~左栏那一行的「何时参考」一行~~——作者 11-15（导航3）：那一行压成一行，何时参考进了悬停提示；问的换成「整行一行、不被长何时参考撑高」。
  test("live 改参考资料（「何时参考」长）：左栏那一行照旧一行（何时参考在悬停提示里，不撑高这一行）", async ({ page }) => {
    const world = await enterLive(page, {
      tool: "propose_material",
      args: {
        action: "edit",
        id: "m1",
        title: null,
        body: null,
        use_when: "写值夜程序、报火旧例、失火之后谁来追责、巡夜司与火班谁先到场、夜禁之下文官私第能不能进",
        after_id: null,
        rationale: "行数",
      },
    });
    try {
      const row = page.locator('[data-material-row="m1"]');
      await expect(row.getByText("改动", { exact: true })).toBeVisible();
      await expect(row.locator("[data-material-use-when-line]")).toHaveCount(0);
      // 一行：整行高度不超过一行列表行（30px，`min-h-[30px]`；名字那一格 `truncate`，不折行）。
      expect((await row.boundingBox())?.height ?? 0).toBeLessThanOrEqual(31);
      await page.mouse.move(1430, 890);
      await page.screenshot({ path: resolve(SHOTS, "3-live-material-row.png"), animations: "disabled" });
    } finally {
      await world.dispose();
    }
  });
});

test.describe("live 记号那一行的底色", () => {
  test("计划页：挪走的那个节点，故事线大纲那一行压淡、挂「将挪到 …」，底色不是选中的黄（也不是删除那一档的红）", async ({ page }) => {
    const world = await enterLive(page, {
      tool: "propose_plan_node",
      args: { action: "move", id: "n1", line_id: null, parent_id: null, after_id: "n3", title: null, body: null, rationale: "底色" },
    });
    try {
      /*
        ~~左栏那一行、链上那张卡~~：2026-10-06 起是大纲那一行。落点选中它（选中是黄底），记号那一套盖得住。~~删除那一档的红底、说「挪走」~~：
        作者 10-07 起挪走的那一行压淡、挂一枚「将挪到 …」小签（spec-plan-node-proposals「live」），不是删除的样子——量的是算出来的样式。
      */
      const row = page.getByRole("tree", { name: "故事线大纲" }).locator('[data-outline-row="n1"]');
      await expect(row.locator("[data-live-move-tag]")).toHaveText("将挪到 青绫私信 后面");
      expect(await backgroundOf(row)).toBe("rgba(0, 0, 0, 0)");
      expect(await row.getByRole("textbox", { name: "1 标题" }).evaluate((node) => getComputedStyle(node).opacity)).toBe("0.45");
      expect(await row.locator("[data-live-move-tag]").evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
      await page.mouse.move(1430, 890);
      await page.screenshot({ path: resolve(SHOTS, "4-live-node-row-and-card.png"), animations: "disabled" });
    } finally {
      await world.dispose();
    }
  });

  test("时间轴：改名的那个时间点那一行是改动那一档的底色（不是选中的白）", async ({ page }) => {
    const world = await enterLive(page, {
      tool: "propose_time_point",
      args: { action: "edit", id: "t1", parent_id: null, after_id: null, title: "初雪那夜", description: "沈砚第一次值夜。", rationale: "底色" },
    });
    try {
      const button = page.locator('[data-row-id="t1"] button');
      await expect(button.locator('[data-diff="added"]').first()).toBeVisible();
      expect(await backgroundOf(button)).toBe(CHANGED);
      await page.mouse.move(1430, 890);
      await page.screenshot({ path: resolve(SHOTS, "5-live-time-point-row.png"), animations: "disabled" });
    } finally {
      await world.dispose();
    }
  });

  test("时间轴：改名的那个文件夹那一行同样", async ({ page }) => {
    const world = await enterLive(page, {
      tool: "propose_time_point",
      args: { action: "edit", id: "sf3", parent_id: null, after_id: null, title: "青绫案起", description: null, rationale: "底色" },
    });
    try {
      const button = page.locator('[data-row-id="sf3"] button');
      await expect(button.locator('[data-diff="added"]').first()).toBeVisible();
      expect(await backgroundOf(button)).toBe(CHANGED);
    } finally {
      await world.dispose();
    }
  });

  test("关系卡：改了在场区间的那条关系，在沈砚那张卡上关系那一段里是改动那一档的底色（不是白底）", async ({ page }) => {
    const world = await enterLive(page, {
      tool: "propose_card",
      args: {
        action: "set_existence",
        id: "rel2",
        at: "origin",
        title: null,
        card_type: null,
        description: null,
        exists_from: "unchanged",
        exists_until: "t4",
        rationale: "底色",
      },
    });
    try {
      // ~~「概念」那一格~~：作者 10-06 起左栏是「分类 / 卡片」两段。
      await page.getByRole("tab", { name: "卡片", exact: true }).click();
      await page.locator('[data-setting-row="k1"]').click();
      const card = page.getByRole("button", { name: /^打开关系 隶属/ });
      await expect(card).toHaveCount(1);
      await card.scrollIntoViewIfNeeded();
      expect(await backgroundOf(card)).toBe(CHANGED);
    } finally {
      await world.dispose();
    }
  });
});
