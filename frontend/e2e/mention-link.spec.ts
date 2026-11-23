import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 输入框里 @ 留下的链接画出来（作者 11-21：「协作原位置也要有文本对应，是链接形式的。最好链接前面还有个条目对应分类的icon」；单子 order-mention-link 第 3 步，
 * `MentionMirror`）：真浏览器、产品原样的后端（样书，不读 ./data）。
 *
 * - 框里两个链接（一张设定卡、一章）：链接色、下划线，「@」那一格是分类图标；截图。
 * - **镜像和框自己画的字逐像素对得上**（PLAN 1.3 那个探针搬进产品）：框自己画（红）、镜像不画，和框透明、镜像画（红，链接色 / 图标 / 下划线拿掉）各截一张，
 *   每通道比，三个滚动位置都 0 处不同。字一歪，光标、选区就和看到的字错开——这一条就是守它的。
 * - 链接末尾退格整块删、清单那一枚跟着去掉；⌘Z 带回链接、那一枚回来；输入法拼字时镜像照拼字那一截画虚线，拼完的字一个不少。
 * 截图在 `.tmp/mention-link/`（1440 宽）。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/mention-link");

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

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const box = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const menu = (page: Page): Locator => page.getByRole("listbox", { name: "引用到上下文" });
const mirror = (page: Page): Locator => page.locator("[data-mention-mirror]");
const composer = (page: Page): Locator => page.locator("[data-composer-box]").filter({ has: box(page) });

async function openChapter(page: Page, title: string) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(title, { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
}

/**
 * 镜像里一个链接画出来的字：盖在「@」上的那枚图标不算（有的图标就是一个字符，章节那一枚是 ✎；它绝对定位、不占地方），
 * 剩下的要和框里那一截一字不差。
 */
const linkText = (link: Locator) =>
  link.evaluate((node) => {
    const copy = node.cloneNode(true) as Element;
    for (const icon of copy.querySelectorAll(".absolute")) icon.remove();
    return copy.textContent;
  });

const twoFrames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function shoot(target: Page | Locator, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 打「@查询」，在选单里点 `option` 那一行（`kind:id`）。 */
async function mention(page: Page, query: string, option: string) {
  await page.keyboard.type(`@${query}`);
  await expect(menu(page)).toBeVisible();
  await menu(page).locator(`[data-mention-option="${option}"]`).click();
  await expect(menu(page)).toHaveCount(0);
}

/*
 * ~~比的时候跳过镜像里「@」那几格（`atCells`）~~：探针页上那一个字差 93 个像素（PLAN 1.3），当时以为是它单包了一层、抗锯齿差一点，就跳过了。
 * 产品里真正错开的是整段字：镜像按取整的 `offsetTop` 摆，往下错了半个像素（`MentionMirror` 的 `place`）；摆对以后「@」那一格也一个像素不差，不跳了。
 */

/** 两张截图每通道比（`pixel-compare-per-channel`：转灰度会把只差一点蓝的像素舍掉）：交回不同的像素数、最大差、红字像素数。 */
async function differ(page: Page, a: Buffer, b: Buffer): Promise<{ differ: number; worst: number; inked: number }> {
  return page.evaluate(
    async ([x, y]) => {
      const load = (src: string) =>
        new Promise<HTMLImageElement>((done) => {
          const img = new Image();
          img.onload = () => done(img);
          img.src = src;
        });
      const [ia, ib] = await Promise.all([load(x), load(y)]);
      const pixels = (img: HTMLImageElement) => {
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const g = canvas.getContext("2d")!;
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, img.width, img.height).data;
      };
      const pa = pixels(ia);
      const pb = pixels(ib);
      let count = 0;
      let worst = 0;
      let inked = 0;
      for (let i = 0; i < pa.length; i += 4) {
        let d = 0;
        for (let k = 0; k < 3; k += 1) d = Math.max(d, Math.abs(pa[i + k] - pb[i + k]));
        if (d > 0) count += 1;
        worst = Math.max(worst, d);
        if (pa[i] > 200 && pa[i + 1] < 120 && pa[i + 2] < 120) inked += 1;
      }
      return { differ: count, worst, inked };
    },
    [`data:image/png;base64,${a.toString("base64")}`, `data:image/png;base64,${b.toString("base64")}`] as const,
  );
}

const BOX_INK = `
  [data-composer-box] textarea { color: red !important; caret-color: transparent !important; }
  [data-mention-mirror] { visibility: hidden !important; }
`;
const MIRROR_INK = `
  [data-composer-box] textarea { color: transparent !important; caret-color: transparent !important; }
  [data-mention-mirror] * { color: red !important; text-decoration: none !important; }
  [data-mention-mirror] .absolute { display: none !important; }
  [data-mention-mirror] .relative { position: static !important; }
`;

test("框里两个链接（一张设定卡、一章）：链接色、图标在 @ 那一格；镜像和框自己画的字逐像素对得上（三个滚动位置）", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "青绫纸");
  await box(page).click();
  await page.keyboard.type("看看");
  await mention(page, "北", "concept:k4");
  await page.keyboard.type("在");
  await mention(page, "青绫", "chapter:c3");
  await page.keyboard.type("里怎么写");
  await expect(box(page)).toHaveValue("看看@北衙在@第3章 青绫纸里怎么写");
  await expect(mirror(page).locator("[data-mirror-link]")).toHaveCount(2);
  for (const [option, words] of [
    ["concept:k4", "@北衙"],
    ["chapter:c3", "@第3章 青绫纸"],
  ] as const) {
    const link = mirror(page).locator(`[data-mirror-link="${option}"]`);
    await expect.poll(() => linkText(link), option).toBe(words);
    await expect(link.locator(".absolute"), `${option} 的「@」那一格盖着一枚图标`).toHaveCount(1);
  }
  await page.mouse.move(2, 2);
  await shoot(composer(page), "1-框里两个链接.png");
  await shoot(page, "1b-框里两个链接（整页）.png");

  // 拉长到要滚：中英混排、一个要断开的长英文单词、emoji、中文标点、换行。
  await page.keyboard.type("，再对一下沈砚说的话 abc def, 还有 emoji 🙂 和很长的英文 supercalifragilisticexpialidocious 断行。");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("第二段：");
  await mention(page, "沈", "concept:k1");
  await page.keyboard.type(" 和 ");
  await mention(page, "巡夜", "concept:k2");
  await page.keyboard.type(" 的关系要不要改，标点“引号”（括号）——破折号……省略号。还有一行。再一行。最后一行。");
  // 框长到五行封顶、再往下才滚：多垫几行，滚到中间、滚到底那两个位置才有东西可比。
  for (const line of ["第三段：滚到中间这一行也要对得上。", "A plain English line that is long enough to wrap around the edge of the box once.", "第五段。", "第六段，结尾。"]) {
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(line);
  }
  await expect(mirror(page).locator("[data-mirror-link]")).toHaveCount(4);
  const scroll = await box(page).evaluate((node: HTMLTextAreaElement) => node.scrollHeight - node.clientHeight);
  expect(scroll, "框没有长到要滚，滚动那两个位置问不出东西").toBeGreaterThan(20);
  await box(page).evaluate((node: HTMLTextAreaElement) => node.blur());

  // 空串会被当成没给 content：先放一句注释占位，下面每张截图前换成那一套。
  const style = await page.addStyleTag({ content: "/* 截图前换 */" });
  const capture = async (css: string) => {
    await style.evaluate((node, text) => {
      node.textContent = text;
    }, css);
    await twoFrames(page);
    return box(page).screenshot({ animations: "disabled" });
  };
  for (const top of [0, Math.round(scroll / 2), scroll]) {
    await box(page).evaluate((node: HTMLTextAreaElement, at) => {
      node.scrollTop = at;
    }, top);
    await twoFrames(page);
    const own = await capture(BOX_INK);
    const drawn = await capture(MIRROR_INK);
    const result = await differ(page, own, drawn);
    // 两张都留着：红了直接拿来叠着看错在哪。
    await mkdir(SHOTS, { recursive: true });
    await writeFile(resolve(SHOTS, `比-滚到${top}-框自己画.png`), own);
    await writeFile(resolve(SHOTS, `比-滚到${top}-镜像画.png`), drawn);
    expect(result.inked, `滚到 ${top}：截图里没有红字，比的是两张白图`).toBeGreaterThan(500);
    expect(result, `滚到 ${top}：${JSON.stringify(result)}`).toMatchObject({ differ: 0 });
  }
  await style.evaluate((node) => (node as Element).remove());
});

test("链接末尾退格整块删、清单那一枚跟着去掉；⌘Z 带回链接和那一枚；输入法拼字时镜像照拼字那一截画虚线，拼完的字一个不少", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "青绫纸");
  await box(page).click();
  await page.keyboard.type("看看");
  await mention(page, "北", "concept:k4");
  const chip = sidebar(page).locator('[data-context-pinned="card:k4"]');
  await expect(chip).toContainText("北衙");
  await page.keyboard.press("Backspace");
  await expect(box(page)).toHaveValue("看看");
  await expect(chip).toHaveCount(0);
  await expect(mirror(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(box(page)).toHaveValue("看看@北衙");
  await expect(chip).toContainText("北衙");
  await expect(mirror(page).locator('[data-mirror-link="concept:k4"]')).toBeVisible();
  // 光标在链接后面：方向键往左一下跳过整个链接（落不进中间）。
  await page.keyboard.press("ArrowLeft");
  expect(await box(page).evaluate((node: HTMLTextAreaElement) => node.selectionStart)).toBe(2);

  await page.keyboard.press("End");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "zai", selectionStart: 3, selectionEnd: 3 });
  await twoFrames(page);
  await expect(mirror(page).locator("[data-mirror-composing]")).toHaveText("zai");
  await shoot(composer(page), "2-拼字时的虚线.png");
  // 上面那张里拼字那一截是一块黄底（255,221,85）：CDP 拼字给不了下划线样式，Blink 照缺省垫的底色（真输入法给下划线、不垫底），把底下镜像的字盖住了。
  // 另截一张把框调成全透明（不动焦点、拼字照旧），只看镜像画的那一层。
  const bare = await page.addStyleTag({ content: "[data-composer-box] textarea { opacity: 0 !important; }" });
  await shoot(composer(page), "2b-拼字时的虚线（只看镜像那一层）.png");
  await bare.evaluate((node) => (node as Element).remove());
  await expect(mirror(page).locator("[data-mirror-composing]")).toHaveText("zai");
  await cdp.send("Input.insertText", { text: "在" });
  await expect(box(page)).toHaveValue("看看@北衙在");
  await expect(mirror(page).locator("[data-mirror-composing]")).toHaveCount(0);
  await expect.poll(() => linkText(mirror(page).locator('[data-mirror-link="concept:k4"]'))).toBe("@北衙");
});
