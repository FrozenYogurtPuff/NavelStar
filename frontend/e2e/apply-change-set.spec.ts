import fs from "node:fs";

import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import {
  historySnapshotPath,
  readHistoryIndexFromDisk,
  readSnapshotFromDisk,
  readWorkFromDisk,
} from "./lib/db";
import { proposeDescriptionChange } from "./lib/world";
import { historyPage, openBookHistory, railItem } from "./lib/nav";

/**
 * 丙 #5：**`before_apply` 真实应用变更集整链**。
 *
 * 分层的守卫本来就有：前端 `ChangeListPanel.test.tsx` 咬着「采纳之前先 `POST
 * /history`」，后端咬着「`source: before-apply` 路由到 `before_apply`」。中间那一段
 * 没有任何东西咬着——作者在真浏览器里点一下「应用」，磁盘上到底有没有多出那个
 * **可以回去的**点。这一条用例就站在那一段上。
 *
 * 一条整链：空包 → 起名建线建章 → 真的建一张设定卡 → 照产品提议路径造一条针对它的
 * 变更集 → 在界面上打开「变更清单」→ 点「应用」→ 去磁盘上看。
 *
 * **收尾的三句话是分开的三件事：**
 *
 * 1. 索引里有那一行，`source` 是 `before-apply`；
 * 2. `history/<id>.sqlite3` 这个**文件**真的在磁盘上——索引那一行和这个文件是
 *    `create_version` 里两次独立的写，只查账等于相信一条记账说自己有货，而作者点
 *    「还原」的时候要的是那个文件；
 * 3. **打开那个文件，里面那张卡的描述还是改之前那一句。**
 *
 * 第 3 句是这条用例真正值钱的地方。PRD（`08-25-history-versions/prd.md`）那四个自动
 * 事件，第一条的原话是「应用变更集**之前**」，旁边特意注了「没有『之后』」。
 * 「存了一个点」和「存的是应用之前那个点」是两件事：只断言「多了一行 before-apply」，
 * 把点打在应用之后照样绿——而那种版本作者是回不去的，它就是把改坏了的结果又存了
 * 一遍。
 *
 * 末了再打开「历史版本」看那一行叫什么（CONTROL 2026-09-30，设计第 3 节「应用变更前 · <那一条提议的摘要>」）：前端打点时
 * 只带这一条的 id，后端去协作记录里查出它改的是哪张卡、自己拼名字，面板照印后端那一句——三层串起来，作者在列表里分得清是
 * 哪一次应用。
 */

/** 顶栏那颗保存点。按**作者看得见的那个词**认，不按 DOM 顺序、不按位置。 */
function saveStatus(page: Page) {
  return page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
}

/**
 * 铺场那几步「存下去了没有」，一律问磁盘，不问顶栏。
 *
 * `write-chain.spec.ts` 那套「先等『保存中』再等『已保存』」在这里用不了：那一档是
 * **一闪而过**的，而这条链每一步之前都先 `toBeVisible` 等了一下界面，等回来的时候
 * 它早翻回「已保存」了（实测取样 44 次，44 次都是「已保存」）。硬去等它，这条用例
 * 会以一种和它要问的事毫无关系的方式变红。
 *
 * 更要紧的是，这几步问的本来就不是屏幕。下一步那条提议要读库里这张卡的描述当基准，
 * 读不到就会变成「目标已经找不到」，界面上压根不出现「应用」——所以「准备好了」的
 * 定义只能是**库里已经是这个样子**。
 *
 * 这不是硬等时间：`expect.poll` 问的是一个真条件，成立就往下走。
 */
const TILL_ON_DISK = { timeout: 20_000 } as const;

test("在浏览器里点「应用」，磁盘上多出的那个点存的是应用之前的样子", async ({
  page,
  world,
}) => {
  const workTitle = "潮汐之间";
  const lineTitle = "守塔人";
  const cardTitle = "北岬灯塔";
  // 这两句话是这条用例的全部要害：**快照里必须是前一句，包里必须是后一句。**
  const before = "石砌的塔身，灯室里那盏灯自建成起就没有熄过。";
  const after = "石砌的塔身，灯室里那盏灯在三年前的那个冬天熄过一次。";

  await page.goto("/");

  // ① 先站到起点上：空包的结构树摆着那三件事。
  await expect(
    page.getByText("这本书还是空的，还没有卷章——从下面三件事里挑一件开始，顺序随你。"),
  ).toBeVisible();

  // ② 起名 → 建线 → 建章。变更清单钉在**章**上（面板的焦点是章），所以这一步不是
  //    装饰：没有章，那一格只会说「还没有落在哪一章上」。
  await page.locator("[data-book-title-row]").getByRole("button", { name: "给作品起名" }).click();
  const titleInput = page.getByRole("textbox", { name: "作品名" });
  await titleInput.fill(workTitle);
  await titleInput.press("Enter");

  const lineInput = page.getByRole("textbox", { name: "新建故事线" });
  await lineInput.fill(lineTitle);
  await page.getByRole("button", { name: "确认新建故事线" }).click();

  // 空包上唯一的建章入口：那三件事的第三件自带的「建第一章」（~~〔＋新建章〕~~
  // 2026-09-12 撤了；卷上的〔＋〕要先有卷或「未分卷」那一行，空包上两样都没有）。
  await page.getByRole("button", { name: "建第一章" }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect
    .poll(() => readWorkFromDisk(world.packagePath).chapters.length, TILL_ON_DISK)
    .toBe(1);

  // ③ 真的建一张设定卡，描述就是「改之前那一句」。
  //
  //    这张卡走界面建，不换一个带样本的 seed：这一条链最后要问的是「快照里那张卡
  //    还是不是旧描述」，而只有作者自己敲进去的那一句才让「旧」这个字有确切所指。
  //    理由的全文在 `e2e/README.md`。
  await railItem(page, "设定卡").click();
  /*
    ~~右栏那一节「条目」里的「＋ 新建设定」~~：2026-09-20 作者让增删搬到最左那一列
    （「最左侧侧边栏添加「+ 新建」」）。屏幕上那颗现在写着「＋ 新建」，可及名字按当前
    这一格分成「新建设定」/「新建参考资料」——这里要的是设定那一格。
  */
  await page.getByRole("button", { name: "新建设定" }).click();

  const cardTitleInput = page.getByRole("textbox", { name: "设定标题" });
  await expect(cardTitleInput).toBeVisible();
  await cardTitleInput.fill(cardTitle);
  const descriptionInput = page.getByRole("textbox", { name: "描述" });
  await descriptionInput.fill(before);

  // 卡片真的落盘了才谈得上「针对它提一条议」。
  await expect
    .poll(
      () =>
        readWorkFromDisk(world.packagePath).concepts.find((one) => one.title === cardTitle)
          ?.description,
      TILL_ON_DISK,
    )
    .toBe(before);

  const seeded = readWorkFromDisk(world.packagePath);
  const card = seeded.concepts.find((one) => one.title === cardTitle)!;
  const chapter = seeded.chapters[0]!;

  // ④ 造一条真的变更集，落在这一章的脉络上。走的是产品提议路径，不是往库里插行。
  const threadId = `chapter:${encodeURIComponent(chapter.id)}`;
  await proposeDescriptionChange(world, {
    target: { kind: "concept", id: card.id },
    newDescription: after,
    threadId,
  });

  // ⑤ 回到创作，在「协作」里找到那条提议。
  //
  //    ~~侧边栏「变更清单」那一格：先确认它摊着，再收一次、摊一次（这一格靠重挂才会重新去拉，裁决 Q3）~~——
  //    那一格 2026-09-09 撤了（作者：「现在三个页面上共享页边协作的内容，协作清单都撤掉」）。今天一条提议唯一
  //    的入口，是「协作」里提出它的那一轮底下那张提议卡（`CollabThread` 的 `renderProposedItem`）。卡要长得
  //    出来，这条脉络上得真有那一轮：be 的 147（`backend/e2e_fixture.py`）让 fixture 用一个按剧本回话的假模型
  //    走一次真的 agent 调用，由 agent 自己调提议工具、自己存下那一轮。
  //
  //    ~~本意不变，走法换成今天的：「协作」那一段默认摊着，先确认，再收一次、摊一次——折起来的「协作」照旧挂着，
  //    摊开时提议卡**重新读一遍清单**（`agent/multi-thread.test.tsx` 的 B3 守的就是这件事）。~~——那条能折起来的
  //    「协作」标头 2026-09-15 撤了（作者验收第 4 条：「将协作作为侧边栏唯一的section，去掉标头的 toggle 协作
  //    板块」；`09-14-collab-sidebar-d/prd.md` B8 验收：「侧栏没有『协作』那条可以折起来的标头」）。今天侧栏开页停
  //    在「历史」目录（作者 2026-09-16：「停在历史列表上，你自己点。」），目录里点一行就是进那条对话。
  //
  //    本意不变，走法再换成今天的：从目录点进提出它的那条对话（那一行认的是它的第一句，`backend/e2e_fixture.py`
  //    替 agent 那一轮问的「请提出这项改动」），看见「应用」；再点「‹ 历史」离开——正在说的那一条只是藏起来，照旧
  //    挂着——然后点目录里标「当前」的那一行回来。**回来那一下提议卡重新读一遍清单**（`VariantAWrite` 的
  //    `onBackToLive` → `noteCollabActivity`，接的正是原来折起再摊开那一下），所以这里只听不拦地等那一次
  //    `GET /change-sets?threadId=…` 真的发出去。走完这一趟才算真的确认「回来」把那条提议又拉了回来。
  await railItem(page, "正文").click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  // ~~「历史」标题~~：协作主页不要那个标题了（作者 11-15，单子 order-tabs 5.1），认主页最上面那一行筛选。
  const directory = sidebar.getByRole("group", { name: "筛选", exact: true });
  const thread = sidebar.getByRole("button", { name: /请提出这项改动/ });
  const apply = sidebar.getByRole("button", { name: "应用", exact: true });
  await expect(directory).toBeVisible();
  await thread.click();
  await expect(apply).toBeVisible();

  await sidebar.getByRole("button", { name: "列表", exact: true }).click();
  await expect(directory).toBeVisible();
  await expect(apply).toBeHidden();
  // ~~那一行标着「当前」（`aria-current`）~~：主页不再标「当前」（作者 11-15「退出对话到历史列表的时候，就不应该有「当前」了」）。

  // 上限和 `expect` 那一档一样：回来那一下没重读，就红在这一句，不拖到整条用例 180s 超时。
  const reread = page.waitForRequest(
    (request) => {
      const url = new URL(request.url());
      return url.pathname === "/api/change-sets" && url.searchParams.get("threadId") === threadId;
    },
    { timeout: 20_000 },
  );
  await thread.click();
  await reread;
  await expect(directory).toBeHidden();
  await expect(apply).toBeVisible();
  await apply.click();

  // 「已采纳」是整条链走完的那一刻：历史点打过了、作品写进去了、状态也记上了。
  // 记状态那一步排在写入落定之后（`ChangeListPanel` 的 `awaiting`），所以等到它
  // 出现，磁盘上该有的东西就都该有了。
  await expect(page.getByText("已采纳")).toBeVisible();
  await expect(saveStatus(page)).toHaveText("已保存");

  // —— 到此为止，上面每一句说的都是屏幕。下面这一段说的是作品。——

  // 一、变更真的落进了作品。
  const applied = readWorkFromDisk(world.packagePath);
  expect(applied.concepts.find((one) => one.id === card.id)?.description).toBe(after);

  // 二、索引里有那一行，而且 `source` 是 `before-apply`。
  //
  //     包里另有一行 `session`（`history_write_guard` 在当天第一次写入之前打的那个
  //     兜底点），所以这里挑的是**这一档**，不是「最后一行」。
  const points = readHistoryIndexFromDisk(world.packagePath).filter(
    (one) => one.source === "before-apply",
  );
  //     名字带着这一次应用的是哪一条（后端按前端给的条目 id 查出来的：改的是「北岬灯塔」这张设定卡的描述）。
  expect(
    points.map((one) => one.label),
    "索引里没有恰好一行 before-apply，或者它的名字没说应用的是哪一条",
  ).toEqual([`应用变更前 · 设定卡「${cardTitle}」`]);

  // 三、那个快照**文件**真的在磁盘上。
  //
  //     索引那一行和这个文件是 `create_version` 里两次独立的写（先 `VACUUM INTO`
  //     落文件，再 `INSERT INTO version` 记账）。只查账，等于相信一条记账说自己
  //     有货；作者点「还原」的时候要的是这个文件。
  const snapshot = historySnapshotPath(world.packagePath, points[0]!.id);
  expect(fs.existsSync(snapshot), `${snapshot} 不在磁盘上`).toBe(true);

  // 四、**正主**：打开那个快照，里面那张卡的描述还是改之前那一句。
  //
  //     快照是 `VACUUM INTO` 出来的一个完整的 `work.sqlite3`，所以用读作品的那同
  //     一段代码读它。这一句是「存的是应用**之前**那个点」的唯一证据：点要是打在
  //     应用之后，索引那一行照样有、文件照样在，只有这里会说出真话。
  const inSnapshot = readSnapshotFromDisk(snapshot).concepts.find(
    (one) => one.id === card.id,
  );
  expect(inSnapshot, "快照里没有那张设定卡——这个点打得比建卡还早").toBeDefined();
  expect(inSnapshot?.description).toBe(before);

  // 五、打开「历史版本」：那一行的名字带着这一条的摘要，名字后面照旧是「应用前」那枚小签。
  // ~~「更多」→「历史版本…」开面板~~：历史是图标栏里的一页（作者 11-15），进「全书」那一半。
  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();
  const row = history.locator(`[data-version-id="${points[0]!.id}"]`);
  await expect(row.locator("[data-row-title]")).toHaveText(`应用变更前 · 设定卡「${cardTitle}」`);
  await expect(row).toContainText("应用前");
});
