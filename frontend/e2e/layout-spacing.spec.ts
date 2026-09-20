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

/**
 * 侧栏拖宽拖窄，**三栏和底栏一起动**（作者 2026-09-20：「左侧栏右侧栏应当在与正文部分的
 * 分割线上能够拖动」）。
 *
 * jsdom 那边守得住「宽度来自那份设置」「底栏读的是同一组数」这些结构判据
 * （`appearance.test.tsx`、`collab-dock.test.tsx`），但**量不出真的拖动**：那边所有
 * `getBoundingClientRect` 都是 0，`cursor` 是一个不生效的类。所以真按住拖、真量这四条边
 * 的活，只能落在这里。
 */
test("按住分割线拖：左栏、正文、右栏、底栏两条边一起跟着动", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  /** 三栏各自多宽，外加底栏那一条的左右两条边。 */
  const frame = () =>
    page.evaluate(() => {
      const box = (node: Element | null) =>
        node === null ? null : Math.round(node.getBoundingClientRect().width);
      const tree = document.querySelector("[data-resize-handle='left']")?.parentElement ?? null;
      const sidebar = document.querySelector("aside[aria-label='统一侧边栏']");
      const dock = document.querySelector("[data-collab-dock]") as HTMLElement | null;
      const dockBox = dock === null ? null : dock.getBoundingClientRect();
      return {
        left: box(tree),
        right: box(sidebar),
        dockLeft: dockBox === null ? null : Math.round(dockBox.left),
        dockRight:
          dockBox === null ? null : Math.round(window.innerWidth - dockBox.right),
      };
    });

  const before = await frame();
  expect(before.left).not.toBeNull();
  expect(before.right).not.toBeNull();
  // 前提：底栏这一刻真的挂着。不挂的话下面那两条「跟着走」是在 null 上问，永远绿。
  expect(before.dockLeft).not.toBeNull();
  // 底栏两条边本来就该等于两栏的宽——这是它们「同一组数」的起点。
  expect(before.dockLeft).toBe(before.left);
  expect(before.dockRight).toBe(before.right);

  /** 按住某一条分割线，往右拖 `by` 像素。 */
  const dragHandle = async (side: "left" | "right", by: number) => {
    const handle = page.locator(`[data-resize-handle='${side}']`);
    const box = await handle.boundingBox();
    if (box === null) throw new Error(`拖不到 ${side} 那条分割线`);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    // 分两步走：一步到位的话，有些实现会把它当成一次「点击」而不是拖动。
    await page.mouse.move(x + by / 2, y);
    await page.mouse.move(x + by, y);
    await page.mouse.up();
  };

  await dragHandle("left", 60);
  const afterLeft = await frame();
  expect(afterLeft.left).toBe((before.left as number) + 60);
  // 底栏左边跟着走。这一条就是从前写死 `left-[232px]` 的那一处。
  expect(afterLeft.dockLeft).toBe(afterLeft.left);
  // 右栏一个像素没动——拖左边不该把右边也带走。
  expect(afterLeft.right).toBe(before.right);

  await dragHandle("right", 40);
  const afterRight = await frame();
  // 右栏在正文右边：鼠标往右走，它让出去的是自己的宽度。
  expect(afterRight.right).toBe((before.right as number) - 40);
  expect(afterRight.dockRight).toBe(afterRight.right);
  expect(afterRight.left).toBe(afterLeft.left);

  /*
   * 正文那一列是被两边挤出来的：两栏各自变了多少，它就反着变多少。单独量它容易量到
   * 别的盒子上（那一列里还套着限宽的正文），所以这里量的是「窗口 − 两栏」这个差。
   */
  const mainBefore = 1440 - (before.left as number) - (before.right as number);
  const mainAfter = 1440 - (afterRight.left as number) - (afterRight.right as number);
  expect(mainAfter).toBe(mainBefore - 60 + 40);

  // 刷新一次还在：这几样跟着人走，不跟着这一次打开走。
  await page.reload();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  const reloaded = await frame();
  expect(reloaded.left).toBe(afterRight.left);
  expect(reloaded.right).toBe(afterRight.right);
});

test("拖动时鼠标形状对、不选中文字；松手就撤掉", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  const handle = page.locator("[data-resize-handle='left']");
  // 热区自己的光标：指上去就该是「左右拉」。
  await expect(handle).toHaveCSS("cursor", "col-resize");

  const box = await handle.boundingBox();
  if (box === null) throw new Error("拖不到那条分割线");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + box.height / 2);

  const holding = await page.evaluate(() => ({
    userSelect: getComputedStyle(document.body).userSelect,
    cursor: document.body.style.cursor,
  }));
  // 两笔都写在 `<body>` 上：鼠标早就离开热区了，选区和光标是在它**经过的**元素上生的。
  expect(holding.userSelect).toBe("none");
  expect(holding.cursor).toBe("col-resize");

  await page.mouse.up();

  const released = await page.evaluate(() => ({
    userSelect: document.body.style.userSelect,
    cursor: document.body.style.cursor,
  }));
  // 不撤掉的话整个应用从此选不中字，而且没有任何东西说得出为什么。
  expect(released.userSelect).toBe("");
  expect(released.cursor).toBe("");
});
