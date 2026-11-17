import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/group-redo");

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

async function openConversation(page: Page) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  return sidebar;
}

async function shot(target: Locator, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await target.scrollIntoViewIfNeeded();
  await target.screenshot({ path: resolve(SHOTS, name) });
}

/**
 * 已处理的卡画回完整内容（作者 2026-09-23：「已采纳或放弃的卡片在侧边栏现在过于简略，应该也有正常的内容显示，
 * 可以颜色是dim的或者是灰色的表示已经应用或拒绝」）。真后端：应用一条正文改写、写着理由放弃一张新资料卡。
 */
test("已采纳、已拒绝的卡（~~带理由~~，作者 10-11 放弃不再写理由）：完整内容、压暗；悬停恢复", async ({ page, world }) => {
  await proposeToolRounds(world, {
    threadId: "e2e-settled-cards",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_text_change",
          args: {
            chapter_id: "c3",
            action: "replace_exact",
            exact_text: "浆色也对不上",
            new_text: "浆色怎么也仿不出来",
            rationale: "上一段说纸是旧的，仿不出来更顺",
          },
        },
        {
          tool: "propose_material",
          args: {
            action: "add",
            id: null,
            title: "沈砚手札",
            body: "他随身带着的手札，记着每夜巡到哪一坊。",
            use_when: "写到沈砚时",
            after_id: "m2",
            rationale: "第三章要翻出来",
          },
        },
      ],
    ],
  });

  await page.goto("/");
  const sidebar = await openConversation(page);
  const prose = sidebar.locator("[data-proposed-item-id]").nth(0).locator("li[data-fold-block]");
  const material = sidebar.locator("[data-proposed-item-id]").nth(1).locator("li[data-fold-block]");
  await expect(prose.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 30_000 });

  // 应用那一条正文改写。
  await prose.getByRole("button", { name: "应用" }).click();
  await expect(prose.locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 15_000 });
  // 鼠标还停在刚按的那颗「应用」那儿，也就是这张卡上——悬停本来就恢复对比度（末尾那一段问的就是它）。先挪开再看压暗。
  await page.mouse.move(0, 0);
  await expect(prose).toHaveAttribute("data-dim", "");
  await expect(prose.getByText("上一段说纸是旧的，仿不出来更顺")).toBeVisible();
  // 作品里已经是新字，卡上照旧画记下的旧 → 新。收着那两行在改动太碎时只摆改完之后那一段（同摊开时的上下对照判据），完整的前→后在
  // 卡右下那颗「展开」里——已处理的卡不再进 live，这是它们看全文的地方（作者 2026-09-23）。
  await prose.getByRole("button", { name: "展开", exact: true }).click();
  await expect(prose.locator("[class*='bg-(color:--c-f6e0e0)']").first()).toBeVisible();
  await expect(prose.locator("[class*='bg-(color:--c-dff0e2)']").first()).toBeVisible();
  await page.mouse.move(0, 0);
  await shot(prose, "settled-adopted.png");

  // 放弃那张新资料卡：点一下就放弃（作者 2026-10-11）。~~写着理由放弃（理由框里写「太直白了」，卡上「放弃理由：太直白了」）~~。
  await material.getByRole("button", { name: "放弃" }).click();
  await expect(material.locator("[data-settled-tag]")).toHaveText("已拒绝", { timeout: 15_000 });
  await expect(material.getByText(/放弃理由：/)).toHaveCount(0);
  // 已拒绝的也撤得回（CONTROL 2026-10-11）：卡上有「撤回」。
  await expect(material.getByRole("button", { name: "撤回" })).toBeVisible();
  await expect(material.locator("[data-card-title]", { hasText: /^沈砚手札$/ })).toBeVisible();
  await expect(material.getByText("他随身带着的手札，记着每夜巡到哪一坊。")).toBeVisible();
  await page.mouse.move(0, 0);
  await shot(material, "settled-rejected.png");

  // 悬停恢复正常对比度。
  await material.hover();
  await expect(material).not.toHaveAttribute("data-dim", "");
});
