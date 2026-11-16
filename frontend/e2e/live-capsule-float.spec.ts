import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startGatedWorld } from "./lib/world";
import { railItem, railLabelOf } from "./lib/nav";
import { openCapsule } from "./lib/proposalBar";

/**
 * ~~胶囊浮起来**不许盖住三页抬头上的任何可点元素**（作者 2026-09-20 要它浮；CONTROL 裁的是「够宽就浮，窄了退回占一行」）~~——
 * **2026-10-05 胶囊不浮了**，整个并进协作栏那张「live mode」卡的抬头（作者：「live mode的胶囊合并到侧边栏的 live mode section 中，拼到
 * 红框的地方里」）。
 *
 * ## 这一份原来守什么、现在守什么
 *
 * 原来那几条量的全是「一枚浮在页面上的东西」：按满编尺寸（`CAPSULE_WIDEST` 440 × `CAPSULE_HEIGHT` 40）的假想框在 `FLOAT_MIN_WIDTH`
 * 1280 那一档盖不盖住三页抬头上的可点元素、窄于阈值退回占一行、浮着的那一枚高度 / 字号 / 实底 / 投影撑不撑得起来、退出钮看不看得出
 * 能点。胶囊没了，这些都没有对象了——那几个常量连同 `liveCapsuleLayout.ts` 一起删了（原文在 git 历史里）。
 *
 * **它们背后那件作者在意的事没变**：live 亮起来，**三页抬头上的东西一个都不许被盖住、也不许被往下推**（2026-09-20 作者抱怨的正是
 * 「将整体布局往下移动」）。这一份现在直接问这件事，不再借一个假想框：
 *
 * 1. live 亮着，页面上 live 的导航**只有一份**，~~在协作栏那张卡里~~——作者 2026-10-14 / 10-15 挪到页面顶上：副标题那一行里、右边那一格正上方
 *    那一段（胶囊条，`LiveBar`）；卡里没有。副标题那一行三页常驻（创作页也在，作者 10-15），亮不亮都在，所以下面第 3 条照旧问得出「推没推」；
 * 2. 三页抬头那一条带上的每一个可点元素，正中那一点上最上面的就是它自己（`elementFromPoint`）——有什么浮上来盖住它就红；
 * 3. 同一页 live 亮着 / 退出之后，抬头那一条带上每一个可点元素的位置一像素不差——有什么把页面往下推就红。
 *
 * 三条都在 1440 和 1280（原来那个阈值、三页刚好全清的那一档）各跑一遍。~~1279 / 1024（原来退回占一行的那一档）~~：没有两种形态了；
 * 1024 档中间那一页本来就被挤小糊上（`centerSqueeze`，和 live 无关），抬头上每一样都「被那层糊盖着」，问不出东西。浮窗和那张卡谁压着谁在
 * `float-layers.spec.ts`；卡抬头那一行本身（按钮、宽度、收起）在 `live-head.spec.ts`。
 */

test.afterAll(async () => {
  await disposeAllWorlds();
});

/** 三页，各带一样只有那一页才有的东西：点过去之后等它出现，才算到了那一页。 */
const SURFACES = [
  // ~~「自动保存」那几个字~~（作者 11-15 删了那一行）：认抬头右边时间点那一行。
  { name: "创作", here: (page: Page) => page.getByRole("button", { name: /^当前故事时间：/ }) },
  { name: "故事计划", here: (page: Page) => page.getByRole("button", { name: "时间轴", exact: true }) },
  { name: "世界观", here: (page: Page) => page.getByRole("button", { name: "参考资料", exact: true }) },
] as const;

/**
 * 这一页抬头那一条带上（顶栏底下 100px 以内、两边侧栏之外）的可点元素：名字、位置、正中那一点上最上面的是不是它自己。
 * 侧栏不算：协作栏那张卡亮起来本来就会长高，那是它自己那一格里的事，不是「页面被推下去」。
 */
async function headBand(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector("header");
    const top = bar === null ? 0 : bar.getBoundingClientRect().bottom;
    return [...document.querySelectorAll<HTMLElement>("button, a, input, textarea, select, [role='button'], [contenteditable='true']")]
      .filter((node) => {
        if (bar !== null && bar.contains(node)) return false;
        if (node.closest("aside, [role='complementary']") !== null) return false;
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= top && r.top < top + 100;
      })
      .map((node) => {
        const r = node.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          name: (node.getAttribute("aria-label") ?? node.textContent ?? "").trim().slice(0, 16),
          at: `${Math.round(r.left)},${Math.round(r.top)}`,
          covered: hit !== null && !node.contains(hit) ? (hit.closest("[class]")?.className.toString().slice(0, 60) ?? hit.tagName) : null,
        };
      });
  });
}

/**
 * live 的导航：只有一份，~~在协作栏那张卡里~~——作者 2026-10-14 挪到页面顶上：副标题那一行里、右边那一格正上方那一段（胶囊条，`LiveBar`），卡里没有。
 */
async function expectNavOnlyInCard(page: Page) {
  await expect(page.getByRole("group", { name: "审阅提议导航" })).toHaveCount(1);
  await expect(page.locator("[data-collab-head]").getByRole("group", { name: "审阅提议导航" })).toHaveCount(1);
  await expect(page.locator("[data-live-panel] [data-live-count]")).toHaveCount(0);
}

for (const width of [1440, 1280]) {
  test(`窗宽 ${width}：live 亮着时导航只在顶上那一条里（~~协作栏那张卡里~~）；三页抬头上的可点元素一个都没被盖住，亮着和退出之后位置一样`, async ({ page }) => {
    test.setTimeout(180_000);
    const lit = await startGatedWorld();
    try {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(lit.baseURL);
      await railItem(page, "正文").click();
      const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
      await composer.fill("请分两步处理这一段");
      await page.getByRole("button", { name: "发送" }).click();
      await lit.waitForGate!();
      lit.releaseGate!();
      // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
      await openCapsule(page);
      /*
        走三页之前等**这一轮生成完**（~~卡上那句「轮播中」收掉，`data-live-carousel`~~——作者 10-15 轮播拿掉了，那一句不再有；等收尾那句话出来、
        面板那一趟读落定）。~~导航在第一条提议一到就亮了，可这一轮还在生成：生成中 live 自动跟着跳——第二条到了跳过去、生成完跳回第一条待处理的
        （作者 10-11），每一下都把人带回世界观页（`setSurface("world")`）~~——10-15 起不自动跳（「只要用户不点击，永远停留在第一条」），等这一轮
        生成完只是让量的那一刻没有正在落地的东西。
        ~~导航一亮就走~~：满负载时这一轮的尾巴落在「点到某一页」和「量」之间，量到的是世界观页的抬头（「创作：live 亮着时抬头被挪动了」，
        多出来的「回到此刻」「展开 卷一 · 青绫」……全是世界观页的），或者点了「创作」又被拽走、「自动保存」等不到（CONTROL 10-13：压负载
        9/24 红，fe 分支和基线一样）。不是抬头被挪了。

        「轮播中」和那两下跳是同一次状态更新提交的（`session.tsx` 的 `runLive`：`setLive` 和 `landAt` 同步连着），它没了，跳就都落定了。
        生成中它一直在，所以等它没了等的是「这一轮真结束了」，不是一个本来就成立的条件。
      */
      await expect(page.getByText("两条提议都已完成。")).toBeVisible({ timeout: 30_000 });
      await page.waitForLoadState("networkidle");

      // 亮着：三页各走一遍。
      const lightOn = new Map<string, Awaited<ReturnType<typeof headBand>>>();
      for (const surface of SURFACES) {
        await railItem(page, railLabelOf(surface.name)).click();
        await expect(surface.here(page)).toBeVisible();
        await expectNavOnlyInCard(page);
        const band = await headBand(page);
        // 前提：这一条带上真的有东西（不然下面两句问的是空气）。
        expect(band.length, `${surface.name}：抬头那一条带上一个可点元素都没找到`).toBeGreaterThan(0);
        expect(band.filter((one) => one.covered !== null), `${surface.name}：被盖住的`).toEqual([]);
        lightOn.set(surface.name, band);
      }

      // 退出，再走一遍：位置一像素不差。
      await page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" }).click();
      await expect(page.getByRole("group", { name: "审阅提议导航" })).toHaveCount(0);
      for (const surface of SURFACES) {
        await railItem(page, railLabelOf(surface.name)).click();
        await expect(surface.here(page)).toBeVisible();
        const off = await headBand(page);
        const on = lightOn.get(surface.name) ?? [];
        const where = (band: typeof off) => band.map((one) => `${one.name}@${one.at}`);
        expect(where(on), `${surface.name}：live 亮着时抬头被挪动了`).toEqual(where(off));
      }
    } finally {
      await lit.dispose();
    }
  });
}
