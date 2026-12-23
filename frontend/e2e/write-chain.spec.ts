import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { readWorkFromDisk } from "./lib/db";

/**
 * 丙 #9 / 父级 AC-P2：**真 seed → 真服务 → 起名 / 建线 / 建章 / 打字**，一条整链。
 *
 * 一个 test，从一个空包开始，全程只做作者看得见的动作。没有 `page.route`、没有任何
 * 打桩——每一次请求都真的走到 uvicorn，再由 uvicorn 写进 `work.sqlite3`。
 *
 * **收尾断言落在磁盘上。** 界面说「已保存」是前端自己说的；API 回 200 是服务说的；
 * 只有库里那一行是作品说的。
 */

/**
 * 顶栏那颗保存点。按**作者看得见的那个词**认，不按 DOM 顺序、不按位置。
 *
 * 圈在 `banner` 里是为了把话说准：这三个词是顶栏在说的，不是页面上碰巧有的某段文字。
 */
function saveStatus(page: Page) {
  return page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
}

/**
 * 等它真的存下去。
 *
 * 两句，缺一不可。只等「已保存」是不够的：`idle` 和 `saved` 在顶栏是同一个词
 * （刚载入、一次没写过的包说自己「已保存」是实话），所以打完字立刻问，会问到一个
 * 上一秒就成立的绿。先等「保存中」把「这一笔进了链」钉住，再等它落地。
 *
 * 这一步没有硬等：`saving` 是**进合并器那一刻**就置上的（`writeQueue.ts`：「进了
 * 合并器就算保存中，不必等它真的发出去」），所以第一句等的是一个已经发生的事实，
 * 第二句等的是一个真的要花时间的事实。
 */
async function waitSaved(page: Page) {
  await expect(saveStatus(page)).toHaveText("保存中");
  await expect(saveStatus(page)).toHaveText("已保存");
}

test("空包上起名、建线、建章、打字，四样都进了磁盘上的库", async ({ page, world }) => {
  const workTitle = "山那边的灯";
  const lineTitle = "灯塔看守人";
  // ~~〔＋新建章〕给的默认名~~——那颗按钮 2026-09-12（129-FE）撤了。~~今天空包上建出来的第一章叫「新的一章」~~：2026-10-05
  // 起「建第一章」和「＋ 添加章」同一套，建出来叫「未命名」、左栏那一行当场是章名框，作者在那儿起名。这是作者敲的名字。
  const chapterTitle = "灯塔下";
  const prose = "他推开门，海风把桌上的纸吹得翻了个身。";

  await page.goto("/");

  // 空包的样子：结构树上摆着那三件事。先确认自己站在起点上——否则后面每一步都可能
  // 是在一个和空包无关的界面上做的。
  await expect(page.getByText("这本书还是空的，还没有卷章——从下面三件事里挑一件开始，顺序随你。")).toBeVisible();

  // ① 起名。顶栏那个书名点一下就改；空包的树里摆的是同一个控件，所以圈在 banner 里。
  await page.locator("[data-book-title-row]").getByRole("button", { name: "给作品起名" }).click();
  const titleInput = page.getByRole("textbox", { name: "作品名" });
  await titleInput.fill(workTitle);
  await titleInput.press("Enter");
  await expect(page.locator("[data-book-title-row]").getByRole("button", { name: "给作品起名" })).toHaveText(workTitle);

  // ② 建一条故事线。
  const lineInput = page.getByRole("textbox", { name: "新建故事线" });
  await lineInput.fill(lineTitle);
  await page.getByRole("button", { name: "确认新建故事线" }).click();

  // ③ 建第一章。按钮上那几个字，不按位置。
  //
  // ~~〔＋新建章〕~~ 2026-09-12（129-FE「卷与章」入口改版）撤了：「卷与章」右边那颗成了
  // 「+ 新增卷」，建章挪到每一卷那一行最右边的〔＋〕。空包上一个卷都没有、一章都没有，
  // 「未分卷」那一行也还没长出来（`volumeBuckets` 桶空就不出），所以卷上那颗〔＋〕在这里
  // 无处可点。作者在空包上看得见的建章入口只有一个：结构树上那三件事的第三件自带的
  // 「建第一章」（章落进「未分卷」）。起名、建线走的也是那三件事，这一步和它们同一处。
  await page.getByRole("button", { name: "建第一章" }).click();
  // 左栏那一行是章名框、「未命名」全选着：直接敲就替换掉，回车落下（~~正文抬头进编辑态~~，2026-10-05）。用键盘敲，
  // 「全选」在真浏览器里才算数——没选中的话敲出来是「未命名灯塔下」。
  const chapterName = page.getByRole("textbox", { name: "第1章章名" });
  await expect(chapterName).toBeFocused();
  await page.keyboard.type(chapterTitle);
  await page.keyboard.press("Enter");
  await expect(chapterName).toHaveCount(0);

  // ④ 在正文里打字。`pressSequentially` 一个字一个字地敲，走的是真的键盘事件——
  // 正文是 contenteditable，一次性灌进去和作者打字不是同一条路。
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await expect(manuscript).toBeVisible();
  await manuscript.click();
  await manuscript.pressSequentially(prose);

  await waitSaved(page);

  // —— 到此为止，上面每一句说的都是屏幕。下面这一段说的是作品。——
  const disk = readWorkFromDisk(world.packagePath);
  expect(disk.title).toBe(workTitle);
  expect(disk.storyLines).toContain(lineTitle);
  expect(disk.chapters.map((chapter) => chapter.title)).toContain(chapterTitle);
  expect(disk.chapters.find((chapter) => chapter.title === chapterTitle)?.text).toBe(prose);
});
