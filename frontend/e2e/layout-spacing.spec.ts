import { expect, test } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { pickOpenCopy, railItem } from "./lib/nav";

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

/*
  整份共用一个世界，标签记录跟着书走：章树里点的那一章常常已经在一个标签里开着（换走再换回来、上一条开过的）——作者 11-19 多开起点到开着的弹小列表
  （单子 order-1119-layout-text D 第 2 条），点头一行切过去（`pickOpenCopy`），同从前点一下就切过去。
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
  await railItem(page, "正文").click();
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
          // 行左边那道内边距（按钮左沿 → 「·」左沿）。它这一轮一个字没动，拿它当尺。
          // ~~按钮左沿 → 第一格左沿~~：2026-09-30 那 10px 从按钮的 `pl-2.5` 挪进了「·」那一格自己（它是拖章的抓手，左边那
          // 10px 要算进热区），第一格的左沿于是贴着按钮左沿、量出来是 0——这把尺就不是尺了。「·」离行左沿照旧 10px，量到它。
          leftInset:
            box(kids[0]).left + Number.parseFloat(getComputedStyle(kids[0]).paddingLeft) - box(button).left,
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
  await railItem(page, "正文").click();

  // 挑一章空的来写：自己铺文字，不去动样例书里已有的正文。
  await page.getByText("南市", { exact: true }).first().click();
  await pickOpenCopy(page);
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
  await pickOpenCopy(page);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByText("南市", { exact: true }).first().click();
  await pickOpenCopy(page);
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

test("正文：「字」里的段距三档——宽 > 标准 > 窄，窄也比一段之内两行之间更开", async ({ page }) => {
  /*
    作者 2026-09-28：「在「字」中加一个段落间距的控制，现在的可以算宽，再来一个标准和窄」。同上一条的量法（两行一段 + 一行一段，量行
    顶），只是每一档各量一次：从「字」面板上点那一档，不改设置里的字——作者就是这么点的。
  */
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByText("火班", { exact: true }).first().click();
  await pickOpenCopy(page);
  const editor = page.getByRole("textbox", { name: "章节正文" });
  await expect(editor).toBeVisible();
  await editor.click();
  await editor.pressSequentially("远处隐约的铜铃声一阵紧过一阵，沈砚把信收进袖里，转身往南市那边看了一眼。");
  await page.keyboard.press("Enter");
  await editor.pressSequentially("火光已经亮了。");
  // 换走再换回来：走「重新铺一遍」那条路（同上一条）。
  await page.getByText("对质", { exact: true }).first().click();
  await pickOpenCopy(page);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByText("火班", { exact: true }).first().click();
  await pickOpenCopy(page);
  await expect(editor).toContainText("火光已经亮了");

  const measure = () =>
    page.evaluate(() => {
      const ed = document.querySelector("[role='textbox'][aria-label='章节正文']") as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(ed);
      const tops = [
        ...new Set(
          [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top)),
        ),
      ].sort((a, b) => a - b);
      return { within: tops[1] - tops[0], across: tops[tops.length - 1] - tops[tops.length - 2], lines: tops.length };
    });
  /*
    ~~「段距」一行点「宽 / 标准 / 窄」~~：作者 11-19 的文本设置里段距是「段后」几行（单子 order-1119-layout-text B）。三档换成它们在 20px 下的那个数
    （`textLayout.ts` 的 `legacySpaceAfter`：宽 0.5、标准 0.25、窄 0.15 行，取整正好是原来的 14 / 7 / 4px），判据一个不改。
  */
  const SPACE_AFTER: Record<string, string> = { 宽: "0.5", 标准: "0.25", 窄: "0.15" };
  const pick = async (label: string) => {
    await page.getByRole("button", { name: "排版设置" }).click();
    const field = page.getByRole("group", { name: "排版" }).getByRole("textbox", { name: "段后" });
    await field.fill(SPACE_AFTER[label]);
    await field.press("Enter");
    await expect(field).toHaveValue(SPACE_AFTER[label]);
    await page.keyboard.press("Escape");
    return measure();
  };

  const wide = await measure();
  // 前提：真的是「两行 + 分段 + 一行」，同上一条。
  expect(wide.lines).toBeGreaterThanOrEqual(3);
  const standard = await pick("标准");
  const narrow = await pick("窄");
  const back = await pick("宽");

  expect(wide.across).toBeGreaterThan(standard.across);
  expect(standard.across).toBeGreaterThan(narrow.across);
  // 窄也不许和折行一样宽：那是 09-20 刚治好的「看不出哪一行是换行」。
  expect(narrow.across).toBeGreaterThan(narrow.within);
  // 段内行距三档都不动；切回「宽」就是一开始那样。
  expect(new Set([wide.within, standard.within, narrow.within]).size).toBe(1);
  expect(back).toEqual(wide);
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
test("按住分割线拖：左栏、正文、右栏一起跟着动，输入框那一截跟着右栏", async ({ page }) => {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  /** 三栏各自多宽，外加底栏那一条的左右两条边。 */
  const frame = () =>
    page.evaluate(() => {
      const box = (node: Element | null) =>
        node === null ? null : Math.round(node.getBoundingClientRect().width);
      // ~~拖动边的父节点~~：10-12 起那条边 portal 到糊外面那一层（`LeftRail.tsx`「拖动边不在这一栏里面」），父节点是那一格空的锚点；
      // 章树就是这一页的左栏。
      const tree = document.querySelector("aside[data-float-rail]");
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
  // ~~底栏两条边本来就该等于两栏的宽~~——作者 11-14（单子 order-collab-layout-abcf · A）：输入框那一截在右栏（协作栏）最底下，横着就是右栏那么宽（左边差一道 1px 的分界线）。
  expect(Math.abs((before.dockLeft as number) - (1440 - (before.right as number)))).toBeLessThanOrEqual(1);
  expect(before.dockRight).toBe(0);

  /** 按住某一条分割线，往右拖 `by` 像素。 */
  const dragHandle = async (side: "left" | "right", by: number) => {
    const handle = page.locator(`[data-resize-handle='${side}']`);
    const box = await handle.boundingBox();
    if (box === null) throw new Error(`拖不到 ${side} 那条分割线`);
    const x = box.x + box.width / 2;
    // 按在线的上四分之一处，不按正中：右边那条线的竖向正中是「交换」那颗按钮（`CollabBoundary`，2026-10-01）。~~按在它上面不起拖~~：
    // 作者 10-20 起按住它也拖线（`pane-swap.spec.ts` 最后一条）；这里量的是线自己，照旧按在线身上。
    const y = box.y + box.height / 4;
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
  // 拖左边不碰输入框那一截（~~底栏左边跟着走，从前写死 `left-[232px]` 的那一处~~）。
  expect(afterLeft.dockLeft).toBe(before.dockLeft);
  // 右栏一个像素没动——拖左边不该把右边也带走。
  expect(afterLeft.right).toBe(before.right);

  await dragHandle("right", 40);
  const afterRight = await frame();
  // 右栏在正文右边：鼠标往右走，它让出去的是自己的宽度。
  expect(afterRight.right).toBe((before.right as number) - 40);
  // 输入框那一截跟着右栏变宽（~~底栏右边等于右栏宽~~）。
  expect(Math.abs((afterRight.dockLeft as number) - (1440 - (afterRight.right as number)))).toBeLessThanOrEqual(1);
  expect(afterRight.dockRight).toBe(0);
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
  await railItem(page, "正文").click();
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

/**
 * 章名被截断，**当且仅当**它已经没有剩余空间可用（作者 2026-09-20：「这个章节条目右侧
 * 空出来一块，没有顶满，有问题啊，修出问题来了」）。
 *
 * 作者看到的那一行是「· 23 爱吃瓜的大… 2403」：章名出了省略号，字数右边却空着一大块。
 * 量出来那块空地是 34px，其中 24px 是 ↗ × 那一摞占的位——**而那两颗平时是看不见的**。
 *
 * 样例书里的章名都只有两三个字、不会截断，所以这一条自己动手造那一行：改个长名字、
 * 灌两千多字凑出四位数的字数。不造的话它会在一个「没有截断」的前提上永远绿。
 */
test("章名被截断时，那一行右边没有剩下的空间", async ({ page }) => {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByText("南市", { exact: true }).first().click();
  await pickOpenCopy(page);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  // 抬头上那颗章名按钮点开就是输入框。
  await page.locator("h1 button").first().click();
  const nameBox = page.getByRole("textbox", { name: "章标题" });
  await nameBox.fill("爱吃瓜的大西瓜和他的朋友们");
  await nameBox.press("Enter");

  const editor = page.getByRole("textbox", { name: "章节正文" });
  await editor.click();
  /*
   * **先清空**：整份用例共用一个世界，上面那条「段与段之间」已经往这一章里写过字，
   * 不清的话这里灌进去的是追加，字数不是 2403（2026-09-20 实测踩过一次）。
   */
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  // `insertText` 一次到位；一个一个敲两千多字会把这条用例拖到几分钟。
  await page.keyboard.insertText("字".repeat(2403));
  // 等那一行上真的出现四位数的字数——问「四位数」不问具体那个数，免得又被别处的字数干扰。
  await expect(page.getByText(/^\d{4}$/).first()).toBeVisible();

  const row = await page.evaluate((name: string) => {
    /*
     * 认**改过名的那一行**，不是第一行。第一行是「入司」，名字两个字，根本不会截断
     * ——按第一行去量的话这条用例会在「没有截断」上直接绿掉（2026-09-20 实测踩过）。
     */
    const jump = [...document.querySelectorAll("button")].find((one) => {
      const label = one.getAttribute("aria-label") ?? "";
      return /去故事计划改.*的章纲$/.test(label) && label.includes(name);
    });
    const line = jump?.closest("[data-tree-row]")?.firstElementChild as HTMLElement | null;
    if (line === null || line === undefined) return null;
    const button = line.querySelector("button") as HTMLElement;
    const kids = [...button.children] as HTMLElement[];
    const titleCell = kids.find((k) => k.className.includes("flex-1")) as HTMLElement;
    const inner = titleCell.firstElementChild as HTMLElement;
    const count = kids[kids.length - 1];
    const lineBox = line.getBoundingClientRect();
    const style = getComputedStyle(line);
    return {
      clipped: inner.scrollWidth > inner.clientWidth,
      titleWidth: Math.round(titleCell.getBoundingClientRect().width),
      fontSize: Number.parseFloat(getComputedStyle(inner).fontSize),
      countRight: Math.round(count.getBoundingClientRect().right),
      // 行自己的内容右沿（去掉它的右内边距）。
      contentRight: Math.round(lineBox.right - Number.parseFloat(style.paddingRight)),
      buttonRight: Math.round(button.getBoundingClientRect().right),
      // 不取整的两条右沿，内容右沿再扣掉右边框：作者 11-14 批的左侧导航，章那一行照骨架带一圈 1px 边（选中时是细边框，平时透明），
      // ~~只扣内边距~~ 量出来差 1（293 / 292）。
      exact: {
        content: lineBox.right - Number.parseFloat(style.paddingRight) - Number.parseFloat(style.borderRightWidth),
        button: button.getBoundingClientRect().right,
      },
    };
  }, "爱吃瓜的大西瓜");

  expect(row, "没找到那一行").not.toBeNull();
  const seen = row as NonNullable<typeof row>;

  // 前提：这一行的章名**真的被截断了**。不截断的话下面那一句问的不是作者报的那件事。
  expect(seen.clipped).toBe(true);

  /*
   * 那就不许还有空间。「有空间」写成**一个字的宽度**：省略号出现时，剩下的空地要是还能
   * 再放下一个字，那就是白白截掉了一个字——正是作者说的「没有顶满」。
   * 不写死像素：字号一改，「一个字」跟着改。
   */
  expect(seen.contentRight - seen.countRight).toBeLessThan(seen.fontSize);

  // 那颗按钮一直铺到行的内容右沿：↗ × 那一摞叠在它上面，不再从它身上切走 24px。~~`buttonRight` 等于 `contentRight`（各自取整）~~：比不取整的，差不过半个像素。
  expect(Math.abs(seen.exact.button - seen.exact.content), JSON.stringify(seen.exact)).toBeLessThanOrEqual(0.5);
});

/**
 * ↗ 和 × **待在自己那一行里**（作者 2026-09-20：「现在列高太窄了。导致x按钮overflow了」
 * ——截图上 × 掉到下一行，压在下一章上面）。
 *
 * 这一条是上面那条的连带：把 ↗ × 那一摞挪出流之后，它不再撑着行，行落回按钮自己的高度，
 * 而竖着摞的两颗还是 24 + 16 = 40px。治法是把两颗横过来（理由写在 `OutlineJump` 上：
 * 行高一个像素不加——这本书 300 章，行高每多 4px 就是一屏少看两章）。
 *
 * 三条都写成**关系**，不写死像素：行高会随字号、纲目预览变。
 */
test("章节行：↗ × 不越出自己那一行，相邻两行不重叠，选中与否行高一致", async ({ page }) => {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  const rows = await page.evaluate(() => {
    const box = (node: Element | null) => {
      if (node === null) return null;
      const r = node.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: r.height };
    };
    return [...document.querySelectorAll("[data-tree-row]")]
      .map((one) => {
        const line = one.firstElementChild as HTMLElement;
        const jump = line.querySelector("button[aria-label^='去故事计划改']");
        const del = line.querySelector("button[aria-label^='删除']");
        // 只要章那一行：~~卷那一行没有删除按钮~~（09-30 起有了）——卷那一行的第一个子元素是卷名那颗按钮，↗ × 在它旁边
        // 那一摞里，这里只在第一个子元素里找，所以照旧认不到卷。
        if (jump === null || del === null) return null;
        return {
          /*
           * 当前那一章认 `aria-expanded`（只有它那颗按钮带这个属性，用来收放节拍）。
           * ~~`className.includes("bg-white")`~~ 认不出来：没选中的行带的是
           * `hover:bg-white/60`，里面也有 "bg-white" 这几个字，于是每一行都被判成当前章
           * （2026-09-20 实测踩过，`plain` 拿到 undefined）。
           */
          current: line.querySelector("button")?.hasAttribute("aria-expanded") === true,
          line: box(line),
          jump: box(jump),
          del: box(del),
        };
      })
      .filter((one) => one !== null);
  });

  expect(rows.length).toBeGreaterThan(2);

  for (const row of rows) {
    const line = row!.line!;
    /*
     * 两颗按钮的上下边界都落在这一行之内。**上下都要问**：只问下边界的话，一个「整个
     * 往上跑」的摆法照样绿。
     */
    for (const button of [row!.jump!, row!.del!]) {
      expect(button.bottom).toBeLessThanOrEqual(line.bottom);
      expect(button.top).toBeGreaterThanOrEqual(line.top);
    }
  }

  /*
   * 相邻两行的可点区域不重叠。**量的是「这一行连同它两颗按钮」的最低处**，不是行自己的
   * 下边界——作者报的正是「按钮压到下一行上面还点得着」，只量行框的话那件事看不见。
   */
  for (let at = 1; at < rows.length; at += 1) {
    const above = rows[at - 1]!;
    const below = rows[at]!;
    const lowest = Math.max(above.line!.bottom, above.jump!.bottom, above.del!.bottom);
    expect(lowest).toBeLessThanOrEqual(below.line!.top);
  }

  /*
   * 选中的那一行和没选中的行**一样高**：不一样的话，点一下侧栏整棵树会跳一下。
   * 夹具里第一章是当前章，所以两类都有。
   */
  const current = rows.find((one) => one!.current);
  const plain = rows.find((one) => !one!.current);
  expect(current, "夹具里没有当前章那一行").toBeDefined();
  expect(plain, "夹具里没有未选中的行").toBeDefined();
  expect(Math.round(current!.line!.height)).toBe(Math.round(plain!.line!.height));
});

/**
 * 字数那一格的三态（作者 2026-09-20：「章节选中但是没有hover的时候，希望右侧也照样显示
 * 字数」）。
 *
 * 规则是「**hover 才让位**」，不是「选中就让位」。上一版写成 `group-focus-within`，而点
 * 一下章那一行就会让行里那颗主按钮取得焦点——于是那一章只要选中着，字数就一直隐着。
 *
 * 三态各问一次，**少一态就分不出这两条规则**：「选中就让位」在「未选中未 hover」和
 * 「选中 hover」这两态上和正确实现完全一样。
 */
test("字数那一格：选中不让位，hover 才让位", async ({ page }) => {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  /**
   * 某一行的字数与 ↗ 各自的不透明度。`null` = 这一行没有字数那一格。
   *
   * 章那几行认 `data-chapter-block`（只有章带）。~~行里有删除按钮的就是章~~：2026-09-30 起卷那一行也有删卷那颗 ×，这把尺
   * 在下面三处各数一遍、有的含卷有的不含，点到的成了另一行（门槛实测红在「选中之后」那一句）。三处都改成同一把。
   */
  const cell = (index: number) =>
    page.evaluate((at: number) => {
      const rows = [...document.querySelectorAll("[data-chapter-block]")].map(
        (one) => one.firstElementChild as HTMLElement,
      );
      const line = rows[at];
      if (line === undefined) return null;
      const kids = [...(line.querySelector("button")?.children ?? [])] as HTMLElement[];
      const count = kids[kids.length - 1];
      if (!/^\d+$/.test(count.textContent ?? "")) return null;
      const jump = line.querySelector("button[aria-label^='去故事计划改']") as HTMLElement;
      return {
        count: Number.parseFloat(getComputedStyle(count).opacity),
        jump: Number.parseFloat(getComputedStyle(jump).opacity),
        selected: line.querySelector("button")?.hasAttribute("aria-expanded") === true,
      };
    }, index);

  /**
   * 等章那几行上的过渡都走完再读（〇丙，CONTROL 10-26：be 2b-3 的门槛红在「选中之后」那一句，读到 0.999655）。字数那一格和 ↗ 都带 `transition`：
   * 点那一行时鼠标先指到它上面（字数开始淡出、↗ 开始淡入），挪开以后两样往回走，`getComputedStyle` 紧接着读到的是回到一半的值。机器一忙，点下去之前
   * 那一下悬停就长，往回走的那一截也长——拉长法（悬停多停 1 秒、过渡拉到 2 秒）照原来那样读，5 次红 5 次（字数读到 0.18–0.20）。
   * 只看章那几行（`getAnimations({ subtree: true })`）：页面别处有没走完的动画不碍这里。
   */
  const settled = () =>
    page.waitForFunction(() =>
      [...document.querySelectorAll("[data-chapter-block]")].every((row) =>
        row.getAnimations({ subtree: true }).every((one) => one.playState !== "running"),
      ),
    );

  // 把鼠标挪到谁都碰不到的地方，好让「未 hover」是真的未 hover。
  await page.mouse.move(1400, 850);
  await settled();

  // 一、未选中、未 hover → 有字数。
  const rows = await page.evaluate(() => document.querySelectorAll("[data-chapter-block]").length);
  expect(rows).toBeGreaterThan(1);

  let plainIndex = -1;
  for (let at = 0; at < rows; at += 1) {
    const got = await cell(at);
    if (got !== null && !got.selected) {
      plainIndex = at;
      expect(got.count).toBe(1);
      break;
    }
  }
  expect(plainIndex, "没找到一行未选中又有字数的").toBeGreaterThanOrEqual(0);

  // 二、选中、未 hover → **照样有字数**（这一条是新的）。
  /*
   * **按同一份过滤取行**：`cell()` 数的是章那几行（`data-chapter-block`，~~有删除按钮的那些行~~——09-30 起卷也有），
   * 而 `page.locator("[data-tree-row]").nth(n)` 数的是全部行——两把尺不一样，点到的会是
   * 另一行（2026-09-20 实测踩过：点完那一行并没有变成选中）。
   */
  const chapterRows = page.locator("[data-chapter-block]");
  const line = chapterRows.nth(plainIndex).locator("button").first();
  await line.click();
  await page.mouse.move(1400, 850);
  // ~~挪开就读~~：点的时候指过它，字数、↗ 都在往回走，等走完（见 `settled`）。
  await settled();
  const selected = await cell(plainIndex);
  expect(selected, "选中之后那一行没有字数那一格了").not.toBeNull();
  expect(selected!.selected).toBe(true);
  expect(selected!.count).toBe(1);
  // 对照：这一刻 ↗ 是藏着的——字数在、按钮不在，两样没有同时出现。
  expect(selected!.jump).toBe(0);

  // 三、选中、hover → 字数让位，↗ 出来。
  await line.hover();
  /*
   * 等那一下淡出跑完再读。那一格带 `transition`，`getComputedStyle` 紧接着读到的是
   * 过渡中途的值（实测读到 1）——那不是「没让位」，是问早了。
   */
  await expect
    .poll(async () => (await cell(plainIndex))?.count, { timeout: 5_000 })
    .toBe(0);
  // ↗ 的淡入和字数的淡出是两个过渡，字数到 0 了 ↗ 不一定到 1：一起等走完。
  await settled();
  const hovered = await cell(plainIndex);
  expect(hovered!.count).toBe(0);
  expect(hovered!.jump).toBe(1);
});
