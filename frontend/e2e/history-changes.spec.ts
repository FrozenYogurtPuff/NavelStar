import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page, type Request } from "@playwright/test";

import {
  historySnapshotPath,
  readChapterTextFromDisk,
  readHistoryIndexFromDisk,
  readWorkFromDisk,
} from "./lib/db";
import { seedHistory, startSampleWorld, type World } from "./lib/world";
import { historyArea, historyPage, openBookHistory, pickOpenCopy, railItem, railSwitchTo } from "./lib/nav";

/**
 * 「历史版本」面板 H2b（后端 H1 的摘要 / 对照，作者 2026-09-30）在真浏览器、真后端上走一遍。
 *
 * 第一条是单子那条：改一章 → 打开「历史版本」→「当前」那一行的摘要写着这一章 → 手动保存 → 再改 → 选中刚存的那一份 → 详情里
 * 展开那一章看到逐字对照 → 打开「和当前比」→ 还原 → 多出「还原前」；再从「本章历史」进单项 · 章（~~切「本章」~~，作者 11-15）→ 只恢复当前项 → 别的章没动；改名一份手动
 * 的、删掉它。第二条造齐几种摘要（有改动、没差别、最早那一份、前一份不在了、自己的文件不在了）截图。判断层和组件层的判据在
 * `src/history/historyChanges.test.ts` / `HistoryPanel.test.tsx`。
 *
 * 不拦网络（README 第 1 条）：要看发了哪几笔写入，用 `page.on("request")` 只听。「文件不在了」那一行是把那一份的快照文件
 * 真的删掉造出来的（同步工具弄丢文件的那种），几天前的那几份是 `seedHistory` 走后端自己的 `create_version` 造的。
 *
 * 截图放 `.tmp/history-h2b/`：列表带摘要（几种状态各一行）、详情展开一章的对照、「和当前比」、单项 · 章（~~「本章」筛选、窄屏详情~~，作者 11-15）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/history-h2b");

/** 样例包（`backend.seed --sample`）的第 1、2 章，都只有一句：点一下、按 End 就接在末尾。 */
const CHAPTER = "入司";
const OTHER = "名册";

async function withSampleWorld(run: (world: World) => Promise<void>) {
  const world = await startSampleWorld();
  try {
    await run(world);
  } finally {
    await world.dispose();
  }
}

async function openWriting(page: Page, world: World) {
  await page.goto(world.baseURL);
  // 开书就在正文那一页（左组那一个正文标签）：~~点图标栏「正文」~~ 作者 11-20 起点了是再新开一个（单子 order-rail-hover 第 4 条），回到开着的那一个。
  await railSwitchTo(page, "正文");
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

/** 结构树里点那一章（只在左边那一栏里找，别点到同名的卡）。 */
async function goToChapter(page: Page, title: string) {
  await page.getByRole("complementary").first().getByText(title, { exact: true }).first().click();
  // 回到开过的那一章：开着（作者 11-19 多开，单子 order-1119-layout-text D 第 2 条：点到已经开着的弹小列表，点头一行切过去，`pickOpenCopy`）。
  await pickOpenCopy(page);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
}

/**
 * 在这一章末尾打一句，等它落盘。判据是**磁盘上那一章**（`lib/db.ts` 开头那段：界面说「已保存」是前端自己说的），
 * 不是去抓「保存中」那一闪——本机后端回得快，那一拍可能短到轮询看不见。
 */
async function typeAtEnd(page: Page, world: World, title: string, text: string) {
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await manuscript.click();
  await page.keyboard.press("End");
  await manuscript.pressSequentially(text);
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, title).endsWith(text)).toBe(true);
  await expect(page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/)).toHaveText("已保存");
}

/** 从正文按钮条 ▤ 打开。 */
async function openHistory(page: Page): Promise<Locator> {
  // ~~正文按钮条 ▤「查看历史版本」开面板~~：▤ 换成「本章历史」（落到单项 · 这一章，作者 11-15）；看版本列表从图标栏「历史」进「全书」。
  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();
  return history;
}

async function closeHistory(history: Locator) {
  // ~~关掉面板~~：离开历史页、回到正文那一页。~~`leaveHistory`（点图标栏「正文」）~~：作者 11-20 起点了是新开一个正文标签（单子 order-rail-hover 第 4 条），新开的那一页
  // 树是缺省的样子（当前章节拍展开，「名册」那个节拍排在第 2 章前面）；回到开着的那一个（头一个正文标签：这一条一直写第 1 章）。
  await railSwitchTo(history.page(), "正文");
  await expect(historyPage(history.page())).toHaveCount(0);
}

const row = (history: Locator, id: string) => history.locator(`[role='option'][data-version-id='${id}']`);
const summaryOf = (history: Locator, id: string) => row(history, id).locator("[data-row-summary]");
/**
 * 按行名找一份。**认名字那一格、整句相等**：按无障碍名找是子串，「当前」那一行的摘要「与「第一稿」相同」里也有「第一稿」。
 */
const option = (history: Locator, title: string) =>
  history.getByRole("option").filter({
    has: history.page().locator("[data-row-title]", { hasText: new RegExp(`^${title}$`) }),
  });
const idOf = async (target: Locator) => (await target.getAttribute("data-version-id")) ?? "";

async function saveManually(history: Locator, label: string) {
  await history.locator("[data-save-origin='header']") /* 列表栏抬头那颗「手动保存」（~~面板顶栏 header~~） */.click();
  const name = history.getByRole("textbox", { name: "版本名称" });
  await name.fill(label);
  await name.press("Enter");
  await expect(option(history, label)).toHaveAttribute("aria-selected", "true");
}

/** 截图之前：鼠标挪开（不留悬停底色），过渡冻住。 */
async function shoot(page: Page, target: Locator | Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 同 `history-panel.spec.ts`：本机日历上几天前的某个钟点，离此刻多少分钟。 */
function minutesAgo(daysAgo: number, hour: number, minute: number): number {
  const now = new Date();
  const sinceMidnight = now.getHours() * 60 + now.getMinutes();
  return sinceMidnight + (daysAgo - 1) * 1440 + (1440 - (hour * 60 + minute));
}

test("改一章 → 「当前」写着这一章 → 手动保存 → 再改 → 看刚存那一份的逐字对照 → 和当前比 → 还原 → 「本章」只恢复当前章、别的章没动 → 改名、删掉", async ({
  page,
}) => {
  await withSampleWorld(async (world) => {
    await openWriting(page, world);
    await goToChapter(page, CHAPTER);
    // 今天第一笔写入：后端先打一份「当天第一次改动前」，再落这五个字。
    await typeAtEnd(page, world, CHAPTER, "他推开门。");

    // 「当前」那一行：比最近一份（「当天第一次改动前」）改了一章、多了五个字；详情里写着是哪一章。
    let history = await openHistory(page);
    await expect(summaryOf(history, "current")).toHaveText("1 章 · +5 / −0 字");
    const since = history.getByRole("region", { name: "自最近的版本以来的修改" });
    await expect(since.getByRole("button", { name: /第1章 入司/ })).toContainText("+5 / −0 字");

    // 手动保存（默认名）。存好之后「当前」和它一模一样：那一行写「与「…」相同」，它自己那一行是比上一份多的那五个字。
    await history.locator("[data-save-origin='header']") /* 列表栏抬头那颗「手动保存」（~~面板顶栏 header~~） */.click();
    const name = history.getByRole("textbox", { name: "版本名称" });
    const label = await name.inputValue();
    await name.press("Enter");
    await expect(history.getByRole("status")).toHaveText("已保存。");
    const saved = history.getByRole("listbox").getByRole("option").nth(1);
    await expect(saved).toContainText(label);
    const savedId = await idOf(saved);
    await expect(summaryOf(history, "current")).toHaveText(`与「${label}」相同`);
    await expect(summaryOf(history, savedId)).toHaveText("1 章 · +5 / −0 字");
    await closeHistory(history);

    // 再改：同一章接着打。
    await typeAtEnd(page, world, CHAPTER, "海风停了。");

    // 选中刚存的那一份：详情是它相比上一份（「当天第一次改动前」）改了什么；展开那一章，逐字对照里只有那五个字带底色。
    history = await openHistory(page);
    await expect(summaryOf(history, "current")).toHaveText("1 章 · +5 / −0 字");
    await row(history, savedId).click();
    const changed = history.getByRole("region", { name: "此版本相比上一版本的修改" });
    await changed.getByRole("button", { name: /第1章 入司/ }).click();
    const diff = history.locator("[data-entry-diff]");
    await expect(diff).toHaveText("沈砚入司的那个晚上没有月亮。他推开门。");
    await expect(diff.locator("span[class*='bg-']")).toHaveText(["他推开门。"]);

    // 和当前比：还原到此版本后的变化——那一章会改回去，「海风停了。」那五个字会没了。
    await history.getByRole("button", { name: "和当前比" }).click();
    const restoring = history.getByRole("region", { name: "还原到此版本后的变化" });
    const restoringChapter = restoring.getByRole("button", { name: /第1章 入司/ });
    await expect(restoringChapter).toContainText("还原后修改");
    await expect(restoringChapter).toContainText("+0 / −5 字");

    // 还原：面板还开着，「当前」下面多出「还原前」。
    await history.getByRole("button", { name: "还原到此版本" }).click();
    await page.getByRole("dialog", { name: "还原确认" }).getByRole("button", { name: "还原" }).click();
    await expect(history.getByRole("status")).toContainText(`已还原到「${label}」。还原前的内容已保存为版本「还原前 · `);
    const beforeRestore = history.getByRole("listbox").getByRole("option").nth(1);
    await expect(beforeRestore).toContainText("还原前");
    const beforeRestoreId = await idOf(beforeRestore);
    await closeHistory(history);
    await expect(page.getByRole("textbox", { name: "章节正文" })).toHaveText("沈砚入司的那个晚上没有月亮。他推开门。");

    // 别的章改一笔（「本章」拿回的时候它必须原样留着），再回到这一章。
    await goToChapter(page, OTHER);
    await typeAtEnd(page, world, OTHER, "新的一句。");
    await goToChapter(page, CHAPTER);

    // ~~「本章」：只剩改过这一章的那几份（列表筛成三行）~~——作者 11-15：「本章」那一档拿掉，并进历史页单项 · 章。正文按钮条「本章历史」→ 单项 · 第1章：
    // 卡片是改过这一章的那几个版本（「当天第一次改动前」是最早那一个，标「最早的版本」）。
    await page.getByRole("button", { name: "本章历史", exact: true }).click();
    history = historyArea(page);
    const timeline = historyPage(page).locator("[data-item-timeline='chapter:c1']");
    await expect(timeline.locator(`[data-item-card='${beforeRestoreId}']`)).toBeVisible();
    await expect(timeline.locator(`[data-item-card='${savedId}']`)).toBeVisible();

    // 选「还原前」那一个版本，只恢复当前项（~~只恢复当前章~~：并进单项 · 章卡片上那一颗，走的还是原来那一条）：先存一份「还原前」（CONTROL 09-30 返修），再只写这一章，别的章一个请求都没发。EXP-BATCH4 B2 起这两步在后端
    // 一趟里（`POST /history/{v}/chapters/{id}/take-back`，正文和节拍一起回），前端就发这一条。
    const restorePointsBefore = readHistoryIndexFromDisk(world.packagePath).filter(
      (version) => version.source === "before-restore",
    ).length;
    const writes: Request[] = [];
    const listen = (request: Request) => {
      if (request.method() !== "GET" && new URL(request.url()).pathname.startsWith("/api/")) writes.push(request);
    };
    page.on("request", listen);
    await timeline.locator(`[data-item-card='${beforeRestoreId}'] [data-take-back-chapter]`).click();
    const confirm = page.getByRole("dialog", { name: "恢复当前章确认" });
    await expect(confirm.getByRole("button", { name: "取消" })).toBeFocused();
    await confirm.getByRole("button", { name: "只恢复当前章" }).click();
    await expect(history.getByRole("status")).toContainText("已从「还原前」恢复当前章。恢复前的内容已保存为版本「还原前 · ");
    // 写入是异步出门的：等网络静下来再数，别在「还没来得及」的那一拍数到一个。
    await page.waitForLoadState("networkidle");
    page.off("request", listen);
    // ~~先存、再写，就这两笔：`POST /api/history`（`source: "before-restore"`）→ `PUT /api/chapters/c1/text`~~——那一路不经节拍，拿回以后节拍停在新稿的位置上
    // （EXP-BATCH4 B2）。现在就这一条：拿回哪一份的哪一章，不带请求体（先存「还原前」、再写，后端那一趟里做，守在 `backend/tests/test_take_back.py`）。
    expect(writes.map((request) => `${request.method()} ${new URL(request.url()).pathname}`)).toEqual([
      `POST /api/history/${beforeRestoreId}/chapters/c1/take-back`,
    ]);
    expect(writes[0].postData()).toBeNull();
    expect(readChapterTextFromDisk(world.packagePath, CHAPTER)).toBe("沈砚入司的那个晚上没有月亮。他推开门。海风停了。");
    expect(readChapterTextFromDisk(world.packagePath, OTHER)).toBe("名册上第三十七行被墨点过。新的一句。");
    // 历史里多了一份「还原前」，列表「当前」下面第一行就是它，回执点名的名字 · 时分和那一行上画的对得上（列表在「全书」那一半：切过去，回执还在）。
    await page.getByRole("tablist", { name: "全书或单项" }).getByRole("tab", { name: "全书", exact: true }).click();
    const restorePoints = readHistoryIndexFromDisk(world.packagePath).filter((version) => version.source === "before-restore");
    expect(restorePoints).toHaveLength(restorePointsBefore + 1);
    const takenBackPoint = history.getByRole("listbox").getByRole("option").nth(1);
    await expect(takenBackPoint).toHaveAttribute("data-version-id", restorePoints[restorePoints.length - 1].id);
    const takenBackClock = ((await takenBackPoint.locator("[data-row-clock]").textContent()) ?? "").trim();
    await expect(history.getByRole("status")).toHaveText(
      `已从「还原前」恢复当前章。恢复前的内容已保存为版本「还原前 · ${takenBackClock}」。`,
    );

    // 改名一份手动的。
    await history.getByRole("group", { name: "筛选" }).getByRole("button", { name: "全部" }).click();
    await row(history, savedId).click();
    await history.getByRole("button", { name: `重命名：${label}` }).click();
    const rename = history.getByRole("textbox", { name: "版本的新名称" });
    await rename.fill("开工那一版");
    await rename.press("Enter");
    await expect(option(history, "开工那一版")).toHaveAttribute("aria-selected", "true");
    expect(readHistoryIndexFromDisk(world.packagePath).find((version) => version.id === savedId)?.label).toBe(
      "开工那一版",
    );

    // 删掉它：确认框焦点在「取消」；删完选中挪到它下面那一份（屏幕上的先后）；索引那一行、快照文件都没了。
    const order = await history
      .getByRole("listbox")
      .getByRole("option")
      .evaluateAll((options) => options.map((element) => element.getAttribute("data-version-id")));
    const belowId = order[order.indexOf(savedId) + 1] ?? "";
    expect(belowId).not.toBe("");
    await history.getByRole("button", { name: "删除此版本" }).click();
    const deleting = page.getByRole("dialog", { name: "删除确认" });
    await expect(deleting.getByRole("button", { name: "取消" })).toBeFocused();
    await deleting.getByRole("button", { name: "删除" }).click();
    await expect(history.getByRole("status")).toHaveText("已删除版本「开工那一版」。");
    await expect(option(history, "开工那一版")).toHaveCount(0);
    await expect(row(history, belowId)).toHaveAttribute("aria-selected", "true");
    expect(readHistoryIndexFromDisk(world.packagePath).some((version) => version.id === savedId)).toBe(false);
    expect(fs.existsSync(historySnapshotPath(world.packagePath, savedId))).toBe(false);
  });
});

test("几种摘要各一行（有改动、没差别、最早那一份、前一份不在了、自己的文件不在了）、展开一章、和当前比、单项 · 章（~~本章、窄屏详情~~）：截图", async ({
  page,
}) => {
  await withSampleWorld(async (world) => {
    // 几天前的三份，内容都是样例包原样：前两份一模一样（「没有差别」），最早那一份没得比。
    await seedHistory(world, [
      { source: "manual", label: "开书", minutesAgo: minutesAgo(3, 20, 0) },
      { source: "session", label: "当天第一次改动前", minutesAgo: minutesAgo(2, 9, 0) },
      { source: "before-import", label: "", minutesAgo: minutesAgo(1, 21, 0) },
    ]);
    // 「导入前」那一份的快照文件没了（同步工具弄丢的那种）。**在第一次列出来之前删**：比得出来的摘要后端会记下来。
    const lost = readHistoryIndexFromDisk(world.packagePath).find((version) => version.source === "before-import");
    if (lost === undefined) throw new Error("没造出「导入前」那一份");
    fs.unlinkSync(historySnapshotPath(world.packagePath, lost.id));

    await openWriting(page, world);
    await goToChapter(page, CHAPTER);
    await typeAtEnd(page, world, CHAPTER, "他推开门，海风把桌上的纸吹得翻了个身。");
    let history = await openHistory(page);
    await saveManually(history, "第一稿");
    await closeHistory(history);

    // 第二稿：这一章、别的一章、书名各改一笔——摘要里两类都在，书名在前（后端固定的类序）。
    await typeAtEnd(page, world, CHAPTER, "后来他把门关上了。");
    await goToChapter(page, OTHER);
    await typeAtEnd(page, world, OTHER, "新的一句。");
    await page.locator("[data-book-title-row]").getByRole("button", { name: "给作品起名" }).click();
    await page.getByRole("textbox", { name: "作品名" }).fill("巡夜录·改");
    await page.getByRole("textbox", { name: "作品名" }).press("Enter");
    await expect.poll(() => readWorkFromDisk(world.packagePath).title).toBe("巡夜录·改");
    await goToChapter(page, CHAPTER);
    history = await openHistory(page);
    await saveManually(history, "第二稿");

    await expect(summaryOf(history, "current")).toHaveText("与「第二稿」相同");
    await expect(summaryOf(history, await idOf(option(history, "第二稿")))).toHaveText("书名 1 · 2 章 · +14 / −0 字");
    await expect(summaryOf(history, await idOf(option(history, "第一稿")))).toHaveText("1 章 · +19 / −0 字");
    await expect(summaryOf(history, lost.id)).toHaveText("此版本的文件已不存在");
    await expect(summaryOf(history, await idOf(option(history, "开书")))).toHaveText("最早的版本");
    const sessions = option(history, "当天第一次改动前");
    await expect(sessions).toHaveCount(2);
    // 今天那一份紧挨在「导入前」上面，比的正是那一份丢了文件的；前天那一份和「开书」一字不差。
    await expect(sessions.nth(0).locator("[data-row-summary]")).toHaveText("上一版本已不存在，无法比较");
    await expect(sessions.nth(1).locator("[data-row-summary]")).toHaveText("与上一版本没有差别");
    await shoot(page, page, "1-list-summaries.png");

    // 详情：第二稿相比第一稿，展开第1章看逐字对照。
    await option(history, "第二稿").click();
    await history
      .getByRole("region", { name: "此版本相比上一版本的修改" })
      .getByRole("button", { name: /第1章 入司/ })
      .click();
    await expect(history.locator("[data-entry-diff] span[class*='bg-']")).toHaveText(["后来他把门关上了。"]);
    await shoot(page, page.locator("[data-workbench]"), "2-detail-chapter-diff.png");

    // 和当前比：选第一稿 → 还原到它会改掉什么（书名改回、两章改回）。
    await option(history, "第一稿").click();
    await history.getByRole("button", { name: "和当前比" }).click();
    const restoring = history.getByRole("region", { name: "还原到此版本后的变化" });
    await expect(restoring.getByRole("button", { name: /第1章 入司/ })).toContainText("还原后修改");
    await expect(restoring.getByRole("button", { name: /第2章 名册/ })).toContainText("还原后修改");
    await expect(restoring.locator("[data-change-block='work']")).toContainText("还原后修改");
    await shoot(page, page.locator("[data-workbench]"), "3-compare-with-current.png");

    // ~~「本章」：只剩改过第1章的那几份，底部「只恢复当前章」~~——作者 11-15：并进单项 · 章。回正文页点「本章历史」：第一稿那一张卡片上是「只恢复当前项」。
    // 第一稿的 id 在「全书」那一半的列表上读（单项那一半没有那一列）。
    const firstDraftId = await idOf(option(history, "第一稿"));
    await railItem(page, "正文").click();
    await page.getByRole("button", { name: "本章历史", exact: true }).click();
    const timeline = historyPage(page).locator("[data-item-timeline='chapter:c1']");
    const firstDraft = timeline.locator(`[data-item-card='${firstDraftId}']`);
    await expect(firstDraft.locator("[data-take-back-chapter]")).toHaveText("只恢复当前项");
    await shoot(page, page.locator("[data-workbench]"), "4-chapter-item.png");

    // ~~窄屏（700）：单栏，点一行进它的详情~~——历史 11-15 起是一页，没有面板那种单栏 / 两栏（列表栏和中间那一块同各页的骨架）；1440 / 1280 不挤守在
    // `left-rail.spec.ts`。
  });
});
