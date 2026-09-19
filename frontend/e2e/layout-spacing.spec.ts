import { expect, test } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 两件**只有真排版才量得出来**的事（作者 2026-09-20 提的四条里的两条）：
 *
 * 一、侧栏章节行里，章名那一格能显示多少个字；
 * 三、段与段之间的空隙，比一段之内两行之间的空隙大。
 *
 * **为什么非得在这里守。** 这两条在 jsdom 里都问不出话：那边没有排版，`getBoundingClientRect`
 * 一律是 0，`truncate` 是一个不生效的类。单元测试那边能守的只有「占位撑出来的高度 > 行盒」
 * 这种读计算样式的关系（`manuscript.test.tsx`「正文 · 段与段之间的空隙」）——它守得住数，
 * 守不住「屏幕上真的分开了」。
 *
 * **判据一概写成关系，不写死像素**：窗口宽度、字体回退、平台行高都会让绝对数漂。
 */

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test("侧栏章节行：章名那一格吃到的宽度，和字数右边那道空隙", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  const row = await page.evaluate(() => {
    /*
     * 挑**字数那一格最宽的**那一行，不是随便一行有字数的。
     *
     * 字数占掉多少宽，章名就少多少：样例书里两位数那几章（「14」「13」）章名拿得到
     * 99px，三位数那章（「291」）只有 90px——按第一行去量的话，一个把宽度退回去的改动
     * 会在两位数那一行上照样满足下面那个门槛，**这条用例就白写了**（2026-09-20 实测过，
     * 退回 `px-2.5`/`gap-2` 之后第一条断言照绿）。作者那本书章章都是四位数，最挤的那一行
     * 才是他看见的那一行。
     */
    const lines = [...document.querySelectorAll("[data-tree-row]")]
      .map((one) => one.firstElementChild as HTMLElement)
      .filter((line) => line !== null);
    const box = (node: HTMLElement) => node.getBoundingClientRect();
    const measured = lines.flatMap((line) => {
      const button = line.querySelector("button");
      if (button === null) return [];
      const kids = [...button.children] as HTMLElement[];
      // 一行是：▼/· · 号 · 章名那一格（唯一会长的那个） · 字数
      const title = kids.find((k) => k.className.includes("flex-1"));
      if (title === undefined || kids.length < 4) return [];
      const count = kids[kids.length - 1];
      if (!/^\d+$/.test(count.textContent ?? "")) return [];
      const buttons = line.children[line.children.length - 1] as HTMLElement;
      return [
        {
          title: (title.textContent ?? "").slice(0, 12),
          count: count.textContent ?? "",
          countWidth: box(count).width,
          titleWidth: box(title).width,
          titleFontSize: Number.parseFloat(
            getComputedStyle(title.firstElementChild ?? title).fontSize,
          ),
          // 字数右沿 → ↗ × 那一摞的左沿。作者：「缩小字数数字与功能按钮之间的gap」。
          countToButtons: box(buttons).left - box(count).right,
          // 行左边那道内边距（按钮左沿 → 第一格左沿）。它这一轮一个字没动，拿它当尺。
          leftInset: box(kids[0]).left - box(button).left,
        },
      ];
    });
    measured.sort((a, b) => b.countWidth - a.countWidth);
    return measured[0] ?? null;
  });

  expect(row, "侧栏里没有一行同时有章名和字数").not.toBeNull();
  const seen = row as NonNullable<typeof row>;

  /*
   * 「章名那一格能显示的字数」。作者原话：「标题显示出的字数太少」。
   *
   * 写成「至少放得下 7 个字」而不是写宽度：字号一改，同样的宽度能显示的字数就变了，而作者
   * 说的是**字数**。样例书里最挤的那一行（字数 291）改之前量到 90px / 14px = 6.4 个字，
   * 改之后 104px = 7.4 个。作者那本书字数是四位数，同一笔账是 5.9 → 6.9——截图上
   * 「4 杀人与复… 3919」削到五个字就是它。**都是多一个字**；门槛放在 7 是因为这套夹具最挤
   * 的那一行正好跨过它。
   */
  expect(seen.titleWidth / seen.titleFontSize).toBeGreaterThanOrEqual(7);

  /*
   * 字数右边那道空隙，要比行左边那道内边距**窄**。
   *
   * 这是「往右靠」的可判形式：改之前那道空隙是 14px（按钮自己的 `pr-2.5` 10 + 行的
   * `gap-1` 4），比左边那道 10px 还宽——字数看着是浮在中间的。改之后 6px。
   * 拿同一行里另一个**没动过**的数当尺，就不必写死任何像素。
   */
  expect(seen.countToButtons).toBeLessThan(seen.leftInset);
});

test("正文：段与段之间，比一段之内两行之间更开", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();

  // 挑一章空的来写：自己铺文字，不去动样例书里已有的正文。
  await page.getByText("南市", { exact: true }).first().click();
  const editor = page.getByRole("textbox", { name: "章节正文" });
  await expect(editor).toBeVisible();
  await editor.click();

  /*
   * 第一段特意打得够长，**长到会自动折行**——这一条要分辨的正是「折行」和「分段」，
   * 一段只有一行的话，段内行距根本没有第二行可量，这条用例会在一个它没问过的前提上变绿。
   */
  const long = "雨落到第三更才停，沈砚站在巡夜司的廊下，手里那封未拆的信被潮气浸透了一角。";
  await editor.pressSequentially(long);
  await page.keyboard.press("Enter");
  await editor.pressSequentially("信是用旧年的青绫纸封的。");

  // 换走再换回来：让正文走「重新铺一遍」那条路——作者打开一本已有的书走的就是它。
  await page.getByText("火班", { exact: true }).first().click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByText("南市", { exact: true }).first().click();
  await expect(editor).toContainText("青绫纸");

  const lines = await page.evaluate(() => {
    const ed = document.querySelector(
      "[role='textbox'][aria-label='章节正文']",
    ) as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(ed);
    const tops = [
      ...new Set(
        [...range.getClientRects()]
          .filter((r) => r.width > 0 && r.height > 0)
          .map((r) => Math.round(r.top)),
      ),
    ].sort((a, b) => a - b);
    return { tops, text: ed.innerText ?? "" };
  });

  // 前提：真的是「两行 + 分段 + 一行」。不到三行就说明第一段没折行，下面两个数会张冠李戴。
  expect(lines.text).toContain("\n");
  expect(lines.tops.length).toBeGreaterThanOrEqual(3);

  const withinParagraph = lines.tops[1] - lines.tops[0];
  const acrossParagraph = lines.tops[lines.tops.length - 1] - lines.tops[lines.tops.length - 2];

  // 作者：「行间距与段落间距的间距相同，看不出哪一行是换行，哪一行是 line wrap。」
  expect(acrossParagraph).toBeGreaterThan(withinParagraph);
});
