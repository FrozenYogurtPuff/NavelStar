import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Page } from "@playwright/test";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { previewJumps } from "./lib/cardJump";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";
import { allProposalSectionsOpen } from "./lib/proposalBar";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp");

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

// 窗宽 1440：协作栏正常宽（316）。~~够宽，胶囊浮着（`FLOAT_MIN_WIDTH` 1280 以上）~~——2026-10-05 胶囊并进协作栏那张 live 卡的抬头。
test.use({ viewport: { width: 1440, height: 900 } });

const THREAD = "e2e-live-queue";

/** 同一段对话两轮、共三条待处理的正文改写，都落在第 3 章「青绫纸」。 */
function twoRoundsOfThree(world: World) {
  return proposeTextRounds(world, {
    threadId: THREAD,
    chapterId: "c3",
    rounds: [
      [
        { exact: "被潮气浸透一角", text: "被雨气浸透了半边" },
        // 这一条改完会变长，把后面那一条往后推：判据 D 看的就是它。
        { exact: "浆色也对不上", text: "浆色怎么也仿不出来" },
      ],
      [{ exact: "南市方向有火光", text: "南边坊里有火光" }],
    ],
  });
}

/**
 * 待处理那几张卡的标题名（第 3 章的 `label`），认能点开预览的那几颗 ↗（`previewJumps`；~~抬头就是那颗按钮~~，作者 10-28）。~~「类名：标题名」~~——作者 2026-09-23 把类名挪到了
 * 首行的 badge 上，标题单独一行。
 * ~~名字是判定那句「这一段可以照原样替换」~~——那句挪到抬头下面一行了。已处理的卡抬头不是按钮，数不进来。
 */
const HEAD = "第3章 青绫纸";

/**
 * 到创作页、站到第 3 章、从历史目录进这段对话，再把第 1 轮合起来的那一行展开。
 *
 * 第 1 轮那两条同属「正文修改」，在「回复」里合成一张合成卡（抬头「正文修改」+ 圈 2，~~「正文修改：第3章 青绫纸 ×2」~~）、默认折着（`FoldedRow`）；
 * ~~正文改写没有类名、不合~~——作者 2026-09-23 给 30 类都起了名。展开之后三张卡才都在侧栏上；展开是粘住的，光标离开
 * 那一行也不会自己收回去。
 */
async function openConversation(page: Page) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  // 重开页面以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar, sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  const row = sidebar.locator('[data-proposal-group="正文修改"]');
  await expect(row.locator("[data-collection-count]")).toHaveText("2", { timeout: 30_000 });
  await row.getByRole("button", { name: "展开这 2 条" }).click();
  return sidebar;
}

async function shot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), fullPage: false });
}

/*
  ~~作者的路径：两轮三条 → 刷新 → 点第 2 张 2/3 → 胶囊上应用、自己跳到下一条待处理的 3/3，以新正文为底 → 退回 2/3 淡一档 → 撤销（回到
  待处理、原位）→ 再应用又跳到 3/3 → 退出再点 1/2~~——作者 2026-10-12：「此前所有轮次接受/拒绝的从队列（胶囊数字以及清单）中移除」。
  第 2 张是第 1 轮的、最近一轮是第 2 轮：采纳之后当场拿掉（3 处变 2 处），胶囊上停不到它了——撤回改在侧栏那张卡上点，回来排回原位；
  「留在原位、淡一档、胶囊上撤销」那几步改在第 2 轮（最近一轮）那一张上走。
*/
test("作者的路径：两轮三条 → 刷新 → 点第 2 张 2/3 → 胶囊上应用：第 1 轮的当场拿掉、跳到下一条待处理的 2/2，以新正文为底 → 卡上撤回：排回原位 3/3 → 再应用 → 第 2 轮那一张应用：留在原位、退回去淡一档 → 胶囊上撤销（回到待处理、原位）→ 退出再点 1/2", async ({
  page,
  world,
}) => {
  const created = await twoRoundsOfThree(world);
  expect(created.map((round) => round.length)).toEqual([2, 1]);
  const secondId = created[0]?.[1];
  const thirdId = created[1]?.[0];
  if (secondId === undefined || thirdId === undefined) throw new Error("夹具没造出第 2、3 条");

  await page.goto("/");
  let sidebar = await openConversation(page);
  const heads = () => previewJumps(sidebar, HEAD);
  await expect(heads()).toHaveCount(3, { timeout: 30_000 });

  // 作者说的「刷新之后」：live 开着，页面重新加载，再回到这段对话。
  await page.reload();
  sidebar = await openConversation(page);
  await expect(heads()).toHaveCount(3, { timeout: 30_000 });
  // 首次打开：不自动跳、不出胶囊（CONTROL 2026-09-23 第 5 条）。
  const capsule = page.getByRole("group", { name: "审阅提议导航" });
  await expect(capsule).toHaveCount(0);

  await heads().nth(1).click();
  const position = capsule.locator("span.tabular-nums");
  // 作者连报三次的那个：是 2/N（N = 这段对话的全部待处理），不是 1/1。
  await expect(position).toHaveText("2/3");
  await expect(page.getByLabel("正文预览")).toBeVisible();
  /*
    ~~胶囊多了批阅按钮之后，照旧在碰撞检查那个框的宽度里~~（`CAPSULE_WIDEST`）——2026-10-05 胶囊并进协作栏那张卡的抬头：协作栏正常宽
    （316）时这一行**一行放得下**（批阅那一组和计数在同一行上），也不横着溢出（单子第 4 条）。
  */
  const fit = await capsule.evaluate((head) => {
    const count = head.querySelector("[data-live-count]")!.getBoundingClientRect();
    const deck = head.querySelector("[data-live-deck]")!.getBoundingClientRect();
    return { scroll: head.scrollWidth, client: head.clientWidth, countTop: Math.round(count.top), deckTop: Math.round(deck.top) };
  });
  expect(fit.scroll, JSON.stringify(fit)).toBeLessThanOrEqual(fit.client);
  expect(fit.deckTop, JSON.stringify(fit)).toBe(fit.countTop);
  await shot(page, "live-queue-1-second-card-2of3.png");

  /*
    胶囊上应用：侧栏那张卡变「已采纳」；**记下之后自己跳到下一条待处理的**（作者 2026-09-27：「胶囊上审批当前条目后会自动
    跳转到下一个需要审批的条目」）。~~切到这一条的正式页面、留在 2/3~~（作者 2026-09-26）——正式页面只在没有下一条时才停，见本文件
    最后那一条。第 3 条的 diff 以应用过第 2 条之后的正文为底。
    ~~总数不变~~——第 2 张是第 1 轮的：采纳之后从队列里拿掉，3 处变 2 处，光标停在第 3 条上（「2/2」）。侧栏协作历史里那张卡照旧在
    （那是对话记录，作者 2026-10-12 那一单只管 live 的队列）。
  */
  const deck = capsule.getByRole("group", { name: "批阅" });
  await capsule.getByRole("button", { name: "应用" }).click();
  await expect(sidebar.locator(`[data-proposed-item-id="${secondId}"] [data-settled-tag]`)).toHaveText("已采纳", { timeout: 15_000 });
  await expect(position).toHaveText("2/2", { timeout: 15_000 });
  await shot(page, "live-queue-2-applied-removed-2of2.png");
  const preview = page.getByLabel("正文预览");
  await expect(preview).toContainText("浆色怎么也仿不出来");
  const struck = (await preview.locator(".line-through").allTextContents()).join("");
  expect(struck).not.toMatch(/[仿怎么出来]/);
  expect(struck).toContain("市");
  await shot(page, "live-queue-3-next-on-new-base-2of2.png");

  /*
    撤回第 2 张：它不在队里了，在侧栏那张卡上撤回（撤回前会问一句，作者按「是」）。~~撤完标「已撤回」~~——作者 2026-09-23：「撤销后可以
    再应用，这个没关系的。」撤销 = 回到采纳之前：回到待处理，**按名次排回原位**（第 2 处），光标还停在第 3 条上——「3/3」（CONTROL
    2026-10-12：「撤回 A → A 回到待处理、排回原位」）。
  */
  page.once("dialog", (dialog) => void dialog.accept());
  await sidebar.locator(`[data-proposed-item-id="${secondId}"]`).getByRole("button", { name: "撤回", exact: true }).click();
  await expect(position).toHaveText("3/3", { timeout: 15_000 });
  await expect(heads()).toHaveCount(3);
  await expect(sidebar.getByText("已撤回")).toHaveCount(0);
  await shot(page, "live-queue-3b-undone-back-in-place-3of3.png");

  // 再应用一次（真后端：撤回之后 PATCH 不再回 409）：退回第 2 处应用，又拿掉、跳到第 3 条。
  await capsule.getByRole("button", { name: "上一处" }).click();
  await expect(position).toHaveText("2/3");
  await expect(deck.getByRole("button", { name: "应用" })).toBeEnabled({ timeout: 15_000 });
  await deck.getByRole("button", { name: "应用" }).click();
  await expect(sidebar.locator(`[data-proposed-item-id="${secondId}"] [data-settled-tag]`)).toHaveText("已采纳", { timeout: 15_000 });
  await expect(position).toHaveText("2/2", { timeout: 15_000 });

  /*
    第 3 条是第 2 轮（最近一轮）的：应用之后**留在原位**，跳到下一条待处理的（绕回第 1 条：「1/2」）。走回去看它：已应用的那一份淡一档；
    停在已采纳的条目上胶囊整枚变绿、不摆「已应用」小签（作者 2026-09-27，`data-live-adopted`）。胶囊上撤销（撤回前会问一句）：留在原位、
    回到待处理，胶囊上又是应用 / 放弃 / 继续抽卡（~~在此基础上修改~~，作者 10-11），正文上的 diff 恢复正常画法（不淡）。
  */
  await expect(deck.getByRole("button", { name: "应用" })).toBeEnabled({ timeout: 15_000 });
  await deck.getByRole("button", { name: "应用" }).click();
  await expect(sidebar.locator(`[data-proposed-item-id="${thirdId}"] [data-settled-tag]`)).toHaveText("已采纳", { timeout: 15_000 });
  await expect(position).toHaveText("1/2", { timeout: 15_000 });
  await capsule.getByRole("button", { name: "下一处" }).click();
  await expect(position).toHaveText("2/2");
  await expect(page.locator("[aria-label='正文预览'] [data-faint]").first()).toBeVisible();
  await expect(capsule).toHaveAttribute("data-live-adopted", "");
  await expect(capsule.locator("[data-live-note]")).toHaveCount(0);
  await expect(page.getByText("已写进稿子。淡色的是当时改动的地方。")).toBeVisible();
  await shot(page, "live-queue-3c-latest-round-applied-faint-2of2.png");
  page.once("dialog", (dialog) => void dialog.accept());
  await capsule.getByRole("button", { name: "撤销" }).click();
  await expect(deck.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await expect(deck.getByRole("button", { name: "放弃" })).toBeVisible();
  await expect(deck.getByRole("button", { name: "继续抽卡" })).toBeVisible();
  await expect(position).toHaveText("2/2");
  await expect(capsule.locator("[data-live-note]")).toHaveCount(0);
  await expect(page.locator("[aria-label='正文预览'] [data-faint]")).toHaveCount(0);
  // 第 1、3 条待处理（第 2 条已采纳）。
  await expect(heads()).toHaveCount(2);
  await expect(sidebar.getByText("已撤回")).toHaveCount(0);
  await shot(page, "live-queue-4-undone-pending-2of2.png");

  // 退出，再点一张卡：重新算队列，处理过的那一条不在了。
  await capsule.getByRole("button", { name: "退出审阅" }).click();
  await expect(capsule).toHaveCount(0);
  await expect(heads()).toHaveCount(2);
  await heads().first().click();
  await expect(position).toHaveText("1/2");
  await shot(page, "live-queue-5-reentered-1of2.png");
});

test("卡没画出来（它那一轮切到「过程」）：胶囊停在第 2 张上照样有应用 / 放弃 / 继续抽卡；应用真的落盘，切回「回复」那张卡已采纳", async ({
  page,
  world,
}) => {
  /*
    CONTROL 2026-09-23 返修 R1。CONTROL 说的「合成一行、折着」在产品里走不到（整格清单 09-09 撤了，
    `CategoryRow` 不挂）；卡没画出来的真实情形是这一种：那一轮切到「过程」，回复连同卡一起卸掉。
  */
  await twoRoundsOfThree(world);
  await page.goto("/");
  const sidebar = await openConversation(page);
  const heads = () => previewJumps(sidebar, HEAD);
  await expect(heads()).toHaveCount(3, { timeout: 30_000 });

  await heads().nth(1).click();
  const capsule = page.getByRole("group", { name: "审阅提议导航" });
  const position = capsule.locator("span.tabular-nums");
  await expect(position).toHaveText("2/3");

  // 第 1 轮（第 2 张卡在这一轮里）切到「过程」：这一轮的两张卡都卸掉了，侧栏只剩第 2 轮那一张。
  await sidebar.getByRole("tab", { name: /^过程 · / }).first().click();
  await expect(heads()).toHaveCount(1);
  const deck = capsule.getByRole("group", { name: "批阅" });
  await expect(deck.getByRole("button", { name: "应用" })).toBeVisible();
  await expect(deck.getByRole("button", { name: "放弃" })).toBeVisible();
  await expect(deck.getByRole("button", { name: "继续抽卡" })).toBeVisible();
  await expect(position).toHaveText("2/3");
  await shot(page, "live-r1-card-not-rendered-capsule-three-buttons.png");

  await deck.getByRole("button", { name: "应用" }).click();
  /*
    记下之后跳到下一条待处理的（作者 2026-09-27）。~~「3/3」~~——第 2 张是第 1 轮的、最近一轮是第 2 轮：采纳之后从队列里拿掉（作者
    2026-10-12），3 处变 2 处，光标停在第 3 条上。
  */
  await expect(position).toHaveText("2/2", { timeout: 15_000 });
  // 真的落盘：后端那一章的正文是改过的，那一条记成了已采纳。
  await expect
    .poll(async () => {
      const response = await page.request.get(`${world.baseURL}/api/work`);
      const work = (await response.json()) as { chapters: { id: string; text: string }[] };
      return work.chapters.find((chapter) => chapter.id === "c3")?.text ?? "";
    })
    .toContain("浆色怎么也仿不出来");

  await sidebar.getByRole("tab", { name: "回复" }).first().click();
  /*
    切回「回复」时那一行合成卡是折着的：光标已经跳到第 2 轮那一条上了（作者 2026-09-27：审批完跳下一条待审批的），不再是这一行里的
    那一条，这一行就不自己展开。展开它再看那张卡。
  */
  const row = sidebar.locator('[data-proposal-group="正文修改"]');
  const unfold = row.getByRole("button", { name: "展开这 2 条" });
  if (await unfold.isVisible()) await unfold.click();
  await expect(sidebar.locator("[data-settled-tag]", { hasText: /^已采纳$/ })).toBeVisible({ timeout: 15_000 });
  await shot(page, "live-r1-back-to-reply-adopted.png");
});

/*
  ~~胶囊上 ✕ 点一下就放弃（不开框、不带理由）；跳到下一条待处理的；那一条留在原位标「已拒绝」；撤销 → 回到待处理 → ✓ 应用真的落盘~~——
  作者 2026-10-12：第 1 轮拒绝的那一条从队列里拿掉（最近一轮是第 2 轮）。撤回改在侧栏那张卡上点；「留在原位标『已拒绝』、胶囊上撤销」
  改在第 2 轮那一张上走。
*/
test("胶囊上 ✕ 点一下就放弃（不开框、不带理由）；第 1 轮的那一条拿掉、跳到下一条待处理的；卡上撤回 → 排回原位；第 2 轮的那一条放弃之后留在原位标「已拒绝」、胶囊上撤销 → 回到待处理 → ✓ 应用真的落盘", async ({
  page,
  world,
}) => {
  /*
    作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃，不再要求填写理由」。~~胶囊上放弃开同一个理由框，写的那句跟着送出去~~。
    已拒绝的也撤得回（CONTROL 2026-10-11 定，作者问「那撤销按钮是干什么的」）：撤销 → 回到待处理 → 同已应用撤回之后一样能再应用。
  */
  const created = await twoRoundsOfThree(world);
  const firstId = created[0]?.[0];
  const thirdId = created[1]?.[0];
  if (firstId === undefined || thirdId === undefined) throw new Error("夹具没造出第 1、3 条");
  // 问的是行本身，不是分段：各段先都开着（作者 11-21 起按状态分段、缺省只开待处理，单子 order-proposal-sections；`allProposalSectionsOpen`）。
  await allProposalSectionsOpen(page);
  await page.goto("/");
  const sidebar = await openConversation(page);
  const heads = () => previewJumps(sidebar, HEAD);
  await expect(heads()).toHaveCount(3, { timeout: 30_000 });

  await heads().first().click();
  const capsule = page.getByRole("group", { name: "审阅提议导航" });
  const position = capsule.locator("span.tabular-nums");
  const rows = page.getByRole("region", { name: "提议列表" }).locator("[data-live-queue-row]");
  await expect(position).toHaveText("1/3");
  const patches: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" && request.url().includes(`/change-items/${firstId}/status`)) patches.push(request.postDataJSON());
  });
  await capsule.getByRole("button", { name: "放弃" }).click();
  // 点下去没有框（变异「✕ 恢复开框」这里红）：直接放弃，请求体只有状态一格。
  await expect(page.locator("[data-live-deck-dialog]")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "放弃的理由" })).toHaveCount(0);
  await expect(sidebar.locator(`[data-proposed-item-id="${firstId}"] [data-settled-tag]`)).toHaveText("已拒绝", { timeout: 15_000 });
  expect(patches).toEqual([{ status: "rejected" }]);
  await expect(sidebar.getByText(/放弃理由：/)).toHaveCount(0);

  // 记下之后跳到下一条待处理的（作者 2026-09-27）；第 1 条是第 1 轮的，拿掉：3 处变 2 处，光标停在原来的第 2 条上。
  await expect(position).toHaveText("1/2", { timeout: 15_000 });
  await expect(rows).toHaveCount(2);

  let confirmed = 0;
  page.on("dialog", (dialog) => {
    confirmed += 1;
    void dialog.accept();
  });
  // —— 卡上撤回（不问确认：拒绝没碰过作品）：回到待处理、排回原位（第 1 处），光标还停在原来那一条上：「2/3」。——
  await sidebar.locator(`[data-proposed-item-id="${firstId}"]`).getByRole("button", { name: "撤回", exact: true }).click();
  await expect(position).toHaveText("2/3", { timeout: 15_000 });
  await expect(heads()).toHaveCount(3);
  expect(confirmed).toBe(0);

  /*
    第 3 条是第 2 轮（最近一轮）的：✕ 之后**留在原位**标「已拒绝」，跳到下一条待处理的（绕回第 1 条）。走回去：整枚淡红、读屏说「已拒绝」
    （~~胶囊上一颗「已拒绝」小签~~，作者 2026-09-27：「不再显示状态小签」）、不画预览。
  */
  await capsule.getByRole("button", { name: "下一处" }).click();
  await expect(position).toHaveText("3/3");
  await capsule.getByRole("button", { name: "放弃" }).click();
  await expect(sidebar.locator(`[data-proposed-item-id="${thirdId}"] [data-settled-tag]`)).toHaveText("已拒绝", { timeout: 15_000 });
  await expect(position).toHaveText("1/3", { timeout: 15_000 });
  // 点第 3 处那一行（按 id 找，~~`rows.nth(2)`~~：作者 11-21 起列表按状态分段，已拒绝那一段画在待处理上面，画出来的第 3 行不是队里第 3 处）。
  await rows.and(page.locator(`[data-live-queue-row="${thirdId}"]`)).click();
  await expect(position).toHaveText("3/3");
  await expect(capsule).toHaveAttribute("data-live-tone", "rejected");
  await expect(capsule.locator("[data-live-status]")).toHaveText("已拒绝");
  await expect(capsule.locator("[data-live-note]")).toHaveCount(0);
  await expect(page.getByLabel("正文预览")).toHaveCount(0);

  // —— 胶囊上撤销：回到待处理，留在原位，胶囊又给应用 / 放弃 / 继续抽卡（不问确认：拒绝没碰过作品）。——
  const deck = capsule.getByRole("group", { name: "批阅" });
  await deck.getByRole("button", { name: "撤销" }).click();
  await expect(deck.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await expect(deck.getByRole("button", { name: "放弃" })).toBeVisible();
  await expect(deck.getByRole("button", { name: "撤销" })).toHaveCount(0);
  await expect(position).toHaveText("3/3");
  await expect(capsule).toHaveAttribute("data-live-tone", "plain");
  await expect(heads()).toHaveCount(3);
  expect(confirmed).toBe(0);
  await shot(page, "live-queue-6-rejected-undone-pending-3of3.png");

  // —— ✓（第 1 条，撤回之后回到待处理的那一条）：真的应用成功、落盘。——
  await rows.nth(0).click();
  await expect(position).toHaveText("1/3");
  await expect(deck.getByRole("button", { name: "应用" })).toBeEnabled({ timeout: 15_000 });
  await deck.getByRole("button", { name: "应用" }).click();
  await expect(sidebar.locator(`[data-proposed-item-id="${firstId}"] [data-settled-tag]`)).toHaveText("已采纳", { timeout: 15_000 });
  await expect
    .poll(async () => {
      const response = await page.request.get(`${world.baseURL}/api/work`);
      const work = (await response.json()) as { chapters: { id: string; text: string }[] };
      return work.chapters.find((chapter) => chapter.id === "c3")?.text ?? "";
    })
    .toContain("被雨气浸透了半边");
});

test("最后一条待处理的 ✓：没有下一条了，停在它的正式页面（真的编辑器、改完的那一截罩一层淡黄），胶囊是全部处理完那一套", async ({
  page,
  world,
}) => {
  await proposeTextRounds(world, {
    threadId: "e2e-live-queue-last",
    chapterId: "c3",
    rounds: [[{ exact: "浆色也对不上", text: "浆色怎么也仿不出来" }]],
  });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  // 重开页面以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar, sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  const head = previewJumps(sidebar, HEAD);
  await expect(head).toHaveCount(1, { timeout: 30_000 });
  await head.click();
  const capsule = page.getByRole("group", { name: "审阅提议导航" });
  await expect(capsule.locator("span.tabular-nums")).toHaveText("1/1");
  await capsule.getByRole("button", { name: "应用" }).click();

  await expect(capsule).toHaveAttribute("data-live-done", "", { timeout: 15_000 });
  await expect(capsule.locator("span.tabular-nums")).toHaveText("1/1");
  await expect(page.getByLabel("正文预览")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toContainText("浆色怎么也仿不出来");
  await expect(page.locator("[data-formal-landing] > div").first()).toBeVisible();
  await shot(page, "live-queue-7-last-applied-formal-page-1of1.png");
});

/*
  live mode 进度面板（作者 2026-09-23：「现在在上下文下方添加一个live mode面板的section，提供进入live mode后，当前进度、待处理数量等
  情况整理」，CONTROL 的读法 P4）。真浏览器里走一遍：不在预览时「待处理 3 条」+ 按钮 → 进入落在 1/3 → 面板 i/N、四个数、队列 →
  点队列第 3 行，胶囊跳到 3/3。
*/
test("live 面板：待处理 3 条 → 进入审阅提议 落在 1/3 → 面板第 1 / 3 处、四个数 → 点第 3 行胶囊跳到 3/3", async ({
  page,
  world,
}) => {
  await twoRoundsOfThree(world);
  await page.goto("/");
  const sidebar = await openConversation(page);
  await expect(previewJumps(sidebar, HEAD)).toHaveCount(3, { timeout: 30_000 });

  const panel = sidebar.getByRole("region", { name: "提议列表" });
  const capsule = page.getByRole("group", { name: "审阅提议导航" });
  await expect(capsule).toHaveCount(0);
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("3 条待处理");
  await panel.page().getByRole("button", { name: "进入审阅提议" }).click();

  const position = capsule.locator("span.tabular-nums");
  await expect(position).toHaveText("1/3");
  // 卡上说的就是这一处：光标那一行是第 1 行（~~抬头那一行在卡里、数在抬头上~~——作者 10-14 胶囊挪到顶上，卡的抬头只剩「提议列表」）。
  await expect(panel.locator("[data-live-count]")).toHaveCount(0);
  await expect(panel.locator("[data-live-queue-row]").first()).toHaveAttribute("aria-current", "step");
  await expect(panel.locator("[data-live-panel-counts]")).toHaveText("待处理 3 · 已采纳 0 · 已拒绝 0 · 失败 0");
  await expect(panel.locator("[data-live-queue-row]")).toHaveCount(3);
  await expect(panel.locator('[data-live-queue-row][aria-current="step"]')).toHaveAttribute("data-live-queue-row", /.+/);

  await panel.locator("[data-live-queue-row]").nth(2).click();
  await expect(position).toHaveText("3/3");
  // ~~卡里抬头上的数也是 3/3~~（作者 10-14 胶囊挪到顶上，卡上不写这个数了）：光标那一行是第 3 行。
  await expect(panel.locator("[data-live-queue-row]").nth(2)).toHaveAttribute("aria-current", "step");
  await shot(page, "live-panel-3of3.png");
});
