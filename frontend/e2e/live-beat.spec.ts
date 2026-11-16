import { expect, test as base } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 节拍那几类的 live 预览在真浏览器里：正文里那一拍的小字标题画出来、正文滚到那一拍的开头（作者 2026-09-27：「节拍的 live mode
 * 切换时，正文部分跳转到 beat 所在的开头，并且也要显示现在节拍的那个行上小字标题，也是在 diff的背景色和颜色里」）。
 *
 * **这一条只有真浏览器守得住**：节拍的开头一律在段首，而 Chrome 对折叠在行首的 Range 回全零的矩形——头一版拿它量位置，jsdom 里
 * 桩出来的矩形一切正常，真浏览器里标签一行都没画、也一下都没滚（`PlainTextManuscript` 的 `startRect` 那一段）。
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

test("新添一拍进 live：正文里新范围开头画出一行绿标签，正文滚到那儿", async ({ page, world }) => {
  // 样例书第 3 章三拍把字铺满了（「南市火光」跟到章尾）：先把它收到 242，给新添的那一拍腾出最后两段。
  const patched = await page.request.patch(`${world.backendBase}/beats/b6`, {
    data: { range: { start: 105, end: 242 }, tailFollowing: false },
  });
  expect(patched.ok()).toBe(true);
  await proposeToolRounds(world, {
    threadId: "e2e-live-beat",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_beat",
          args: {
            action: "add",
            id: null,
            chapter_id: "c3",
            after_id: "b6",
            title: "余波",
            // 范围要整段（从段首到段尾）：第 3 章倒数第二段。
            range_text: "巡夜司不查文官私信。这是北衙与南衙心照不宣的界限。越过这条线，不是立功，是把脖子伸进别人的刀把里。",
            color: null,
            tail_following: false,
            rationale: "live 节拍标签",
          },
        },
      ],
    ],
  });

  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();

  const label = page.locator('[data-live-beat-label="added"]');
  await expect(label).toHaveText("余波");
  await expect(label).toBeInViewport();
  // 对准的是新范围的开头（第 3 章里那一段从第 244 个字起），而且真的滚过去了。
  const scroll = page.locator("[data-live-anchor-at]");
  await expect(scroll).toHaveAttribute("data-live-anchor-at", "244");
  expect(await scroll.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
});
