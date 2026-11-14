import { expect, test } from "./fixtures";
import { readWorkFromDisk } from "./lib/db";
import { railItem } from "./lib/nav";

/**
 * 拿一份**没有任何章节标题**的 `我的小说.txt` 来导，那一章叫什么。
 *
 * ## 屏幕上那件坏事
 *
 * 整份稿子后端一个标题都没认出来时，它把全文当**一章**，拿**文件名去掉后缀**做那一章
 * 的名字（`backend/txt_import.py` 的 `if not accepted:`）。文件名是请求里带上来的，
 * 缺了就退到后端自己那个默认值 `未命名.txt`——于是作者手里明明是一份
 * 《我的小说》，导进来得到的是一章「未命名」。
 *
 * ## 为什么这一条非得在这儿
 *
 * 「那一章叫什么」是**后端算出来的**，而且只在这一支上算：
 *
 * - `txtImport.test.tsx` 那一族问的是**前端送了什么**（判据六），它手里没有后端——
 *   要在那一层断出「章名变成了文件名」，只能让夹具自己把这条回退规则演一遍，而那就是
 *   替产品圆谎：夹具照着我以为的规则算，后端照它自己的算，两者分家的那天测试照绿；
 * - `api:check` / `typecheck` 也答不出来：那两道只管「`filename` 这一格在不在、是什么
 *   类型」（`contract.ts` 末尾那两条销子），管不了「送进去之后它被用成了什么」。
 *
 * 所以这一条摆在 e2e：真后端 + 真界面，从作者选文件那一下起，到磁盘上那一行为止。
 *
 * ## 两头都问
 *
 * 预览里看见「未命名」和导入之后变成「未命名」是**同一件事的两头**：后端切分是纯函数、
 * 不存会话态，预览和导入各收一份自己的 body，只补一头等于没补。而补了一头的样子最坏
 * ——预览里章名是对的，导进去之后变了，作者在最不可能回头看的那一刻才发现。
 * 下面 ① 是预览那一头，② 是落进包里那一头，**两句断的是同一个常量**。
 */

/** 作者选的那份文件。 */
const FILE_NAME = "我的小说.txt";

/** 后端那句 `filename.rsplit("/", 1)[-1].rsplit(".", 1)[0]` 的结果。 */
const CHAPTER_TITLE = "我的小说";

/** 前端不送 `filename` 时后端退到的那一个——这一单之前作者拿到的就是它。 */
const BACKEND_DEFAULT_TITLE = "未命名";

/**
 * **一个章节标题都没有的稿子。** 这一支唯一的入口：只要后端认出任何一行像标题，
 * 走的就是另一条路，这一条问的事情整个不存在。
 */
const MANUSCRIPT = [
  "他在卯时三刻推开司门。",
  "老鸦坐在门房里，抬头看了他一眼。",
  "雨停了，檐下还在滴水。",
].join("\n");

test("没有章节标题的稿子：那一章的名字就是作者选的那份文件的名字", async ({
  page,
  request,
  world,
}) => {
  /*
    **先把前提量出来**：这一份稿子真的走的是「一个标题都没认出来」那一支，而那一支
    的章名真的是从 `filename` 算的——不带那一格，回来的就是「未命名」。

    没有这一句，下面两条在某些坏法下会变成空话：稿子哪天被改成后端认得出标题的样子，
    ①② 照样绿（章名另有来处），而这一单要防的那件事再也没人问了。
   */
  const withoutName = await request.post(
    `${world.baseURL}/api/import/manuscript/preview`,
    { data: { text: MANUSCRIPT, overrides: {} } },
  );
  expect(withoutName.ok(), await withoutName.text()).toBe(true);
  const fallback = (await withoutName.json()) as { chapters: { title: string }[] };
  expect(fallback.chapters.map((chapter) => chapter.title)).toEqual([
    BACKEND_DEFAULT_TITLE,
  ]);

  await page.goto("/");
  await railItem(page, "更多").click();
  await page.getByRole("button", { name: "导入 TXT / Word" }).click();
  const panel = page.getByRole("dialog", { name: "导入 TXT / Word" });

  await panel.getByLabel("要导入的 TXT 或 Word 文件").setInputFiles({
    name: FILE_NAME,
    mimeType: "text/plain",
    buffer: Buffer.from(MANUSCRIPT, "utf-8"),
  });

  /*
    ① 预览那一头。**断在那棵树里面**，不是整个面板里：面板顶上还有一行灰字显示
    「我的小说.txt」，在面板范围里找「我的小说」会撞上它——那一行是前端自己显示的
    文件名，不是后端切出来的章名，撞上它这一句就永远绿。
   */
  const tree = panel.getByRole("list", { name: "认出来的卷和章" });
  await expect(tree.getByText(CHAPTER_TITLE, { exact: true })).toBeVisible();
  await expect(tree.getByText(BACKEND_DEFAULT_TITLE, { exact: true })).toHaveCount(0);

  // ② 落进包里那一头。按钮上写着「把这 1 章导进来」——空包上没有「现有的 N 章」。
  await panel.getByRole("button", { name: `把这 1 章导进来` }).click();
  // 回执是后端答完才出现的，所以它到了，磁盘上那一笔事务也就落完了。
  await expect(page.getByText(/已经接进来 0 卷 1 章/)).toBeVisible();

  /*
    收尾问**磁盘**，不问屏幕：屏幕上那棵树是预览那一次的产物，它对了不代表导入那一路
    也带了文件名。包里那一行才是作者明天打开这本书会看见的东西。
   */
  const chapters = readWorkFromDisk(world.packagePath).chapters;
  expect(chapters.map((chapter) => chapter.title)).toEqual([CHAPTER_TITLE]);
});
