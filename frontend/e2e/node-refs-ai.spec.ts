import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Page } from "@playwright/test";

import { readTextRefsFromDisk } from "./lib/db";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * AI 给计划节点加一段「对应正文」（作者 10-05：问「现在ai工具支持添加、查询、修改、删除故事节点对应的正文映射吗？」→「要加上」）。
 *
 * 真后端，一条链：样例包上让 AI 真提一条 `propose_text_ref` add（走 `/agent/chat` 记下，同 `live-fields-placement.spec.ts`）——
 * 给「当众揭穿」（n6，原来一段对应正文都没有）加一段「第3章 青绫纸 · 雨停 – 第4章 南市」→ 协作栏有卡，卡上那一句说的是这一段 →
 * 进 live mode，落到故事计划页、选中这个节点，详情里「对应正文」那一块有一行绿影 → 在 live 那一栏点「应用」→ 库里 `text_ref` 多
 * 这一行（读库核）→ 侧栏那张卡「撤回」→ 那一行没了。
 *
 * 不拦网络（README 第 1 条）。截图放 `.tmp/node-refs-ai/`：卡片、live 绿影、采纳后各一张。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/node-refs-ai");
const SPAN = "第3章 青绫纸 · 雨停 – 第4章 南市";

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

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const livePanel = (page: Page) => sidebar(page).getByRole("region", { name: "提议列表" });

test("AI 加一段对应正文：卡上那一句 → live 里节点详情有绿影 → 采纳，库里多这一行 → 撤回，那一行没了", async ({ page, world }) => {
  test.setTimeout(120_000);
  await mkdir(SHOTS, { recursive: true });
  await proposeToolRounds(world, {
    threadId: "e2e-node-refs",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_text_ref",
          args: {
            action: "add",
            node_id: "n6",
            ref_id: null,
            from_chapter_id: "c3",
            from_beat_id: "b4",
            to_chapter_id: "c4",
            to_beat_id: null,
            time_point_id: null,
            rationale: "当众揭穿那一场写在雨停到南市",
          },
        },
      ],
    ],
  });
  expect(readTextRefsFromDisk(world.packagePath, "n6")).toEqual([]);
  page.on("dialog", (dialog) => void dialog.accept());

  // —— 卡：标题是那个节点，badge 说「对应正文 · 新增」，那一行说的是这一段。——
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(livePanel(page).page().locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  const card = sidebar(page).locator('li[data-card-kind="plan.node.ref.add"]');
  await expect(card.locator("[data-card-title]")).toHaveText("当众揭穿");
  await expect(card).toContainText("对应正文");
  await expect(card).toContainText("新增");
  await expect(card).toContainText(SPAN);
  await card.scrollIntoViewIfNeeded();
  await page.mouse.move(1430, 890);
  await card.screenshot({ path: resolve(SHOTS, "1-card.png"), animations: "disabled" });

  // —— live：落到故事计划页、选中「当众揭穿」，详情里「对应正文」那一块一行绿影。——
  await livePanel(page).page().getByRole("button", { name: "进入 live mode" }).click();
  const refs = page.locator("[data-text-refs]");
  await expect(refs.locator("[data-live-ghost]")).toHaveAttribute("data-live-ghost", SPAN);
  await expect(page.getByRole("textbox", { name: "节点标题" })).toHaveValue("当众揭穿");
  // 真实的那一列照旧空着：绿影不是一行真的对应正文。
  await expect(refs.locator("[data-text-ref]")).toHaveCount(0);
  // 大纲那一行的对应正文小签（对应正文那一格平时显示的地方，~~节点那一行、链上那张卡那一行小字~~）也画「旧 → 新」：改之前「尚未对应
  // 正文」，改之后是这一段。
  const refLines = page.getByRole("tree", { name: "故事线大纲" }).locator("[data-live-refs-line]");
  await expect(refLines).toHaveCount(1);
  await expect(refLines.first()).toBeVisible();
  const sides = await refLines.evaluateAll((lines) =>
    lines.map((line) => {
      const strip = (side: string) => {
        const copy = line.cloneNode(true) as Element;
        copy.querySelectorAll(`[data-diff="${side}"], [data-arrow], [data-newline]`).forEach((one) => one.remove());
        return copy.textContent;
      };
      return [strip("added"), strip("removed")];
    }),
  );
  for (const side of sides) expect(side).toEqual(["尚未对应正文", SPAN]);
  const refRow = refLines.first().locator("xpath=ancestor::*[@data-outline-row][1]");
  await refRow.scrollIntoViewIfNeeded();
  await page.mouse.move(1430, 890);
  await refRow.screenshot({ path: resolve(SHOTS, "2b-live-row.png"), animations: "disabled" });
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "2-live-ghost.png"), animations: "disabled" });

  // —— 采纳：live 那一栏的「应用」。库里 n6 多这一行，id 是提议铸好的那一个。——
  await page.getByRole("group", { name: "live mode 导航" }).getByRole("button", { name: "应用", exact: true }).click();
  await expect
    .poll(() => readTextRefsFromDisk(world.packagePath, "n6").map((ref) => [ref.fromChapterId, ref.fromBeatId, ref.toChapterId, ref.toBeatId, ref.timePointId]), { timeout: 15_000 })
    .toEqual([["c3", "b4", "c4", null, null]]);
  // 前端先写作品、等它落定，再交采纳记录：记成「已采纳」比那一行落库晚一拍，等它。
  const item = async () => {
    const items = (await (await fetch(`${world.baseURL}/api/change-items?threadId=e2e-node-refs`)).json()) as {
      kind: string;
      status: string;
      payload: { id: string };
    }[];
    return items.find((one) => one.kind === "plan.node.ref.add");
  };
  await expect.poll(async () => (await item())?.status, { timeout: 15_000 }).toBe("adopted");
  const [written] = readTextRefsFromDisk(world.packagePath, "n6");
  expect(written.id).toBe((await item())?.payload.id);
  // 采纳之后详情里是那一段真的一行（不再是绿影）。
  await expect(refs.locator("[data-text-ref]")).toHaveCount(1);
  await expect(refs.locator("[data-text-ref]")).toContainText(SPAN);
  await expect(refs.locator("[data-live-ghost]")).toHaveCount(0);
  await expect(refLines).toHaveCount(0);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "3-adopted.png"), animations: "disabled" });

  // —— 撤回：侧栏那张卡的「撤回」。库里那一行没了，那一条回到待处理。——
  await sidebar(page).getByRole("button", { name: "撤回", exact: true }).click();
  await expect.poll(() => readTextRefsFromDisk(world.packagePath, "n6"), { timeout: 15_000 }).toEqual([]);
  await expect.poll(async () => (await item())?.status, { timeout: 15_000 }).toBe("pending");
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeVisible();
});
