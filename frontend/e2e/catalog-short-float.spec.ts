import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { openFloatList } from "./lib/floatList";

/**
 * 矮浮窗里的目录（C3 浮窗那一单量到的：作者 10-10「浮窗现在最后一行显示不全」，CONTROL 定修）。
 *
 * 缺省大小的浮窗（新建出来那么大，卡片区只有 90px 高）里打开目录：目录那一列（搜索框 + 类型筛选三排小签 + 卡片清单）装不下，从前外面
 * 那一层不滚——筛选最后一排小签被下沿裁掉一半，卡片清单高度是 0，一张卡都点不到。
 *
 * 量的是会坏的那几样（memory「量会坏的那个元素」）：筛选**最后一个小签**的下沿、卡片清单那一格**露出来的高度**、清单里**最后一行**——
 * 不是量目录外框。「露出来」以目录自己的框为界（再被裁剪的祖先收窄）：外面那一列不滚时没有哪一层裁它，清单会整个从浮窗下沿漏到主界面上，
 * 还点得到。上下文「＋ 添加」那几个挑选框用的是同一个清单（`TreeList`），同样几样量一遍，照旧。截图 `.tmp/catalog-short-float/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/catalog-short-float");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
  // 「＋ 添加内置技能」那一把列的是内置技能文件夹里开着的技能、「＋ 添加外部技能」那一把列的是作者技能文件夹（`<运行文件夹>/data/skills`）
  // 里的；这一次的两个临时文件夹本来都是空的，各放四项进去，框里才有行可量。
  for (const [root, names] of [
    [world.builtinSkills, ["卷纲规划", "审稿", "人设", "感情线"]],
    [join(world.runFolder, "data", "skills"), ["对白", "打斗", "群像", "伏笔"]],
  ] as const) {
    for (const name of names) {
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}时用。\n---\n${name}的正文。\n`, "utf-8");
    }
  }
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

async function openWrite(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

/** 截浮窗连同它下面一截主界面：外面那一列不滚时清单是从浮窗下沿漏出去画在主界面上的，只截浮窗的框看不见。 */
async function shotAround(page: Page, win: Locator, name: string) {
  const box = await win.boundingBox();
  if (box === null) throw new Error("浮窗没有框");
  await page.screenshot({
    path: resolve(SHOTS, name),
    animations: "disabled",
    clip: { x: box.x - 8, y: box.y - 8, width: box.width + 16, height: box.height + 160 },
  });
}

/** 新建一个缺省大小的浮窗（空白标签页上目录是开着的）。 */
async function newWindow(page: Page): Promise<Locator> {
  const before = await page.locator("[data-float-window]").count();
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  await expect(page.locator("[data-float-window]")).toHaveCount(before + 1);
  return page.locator("[data-float-window]").last();
}

type Reach = {
  /** 最后一个小签下沿离它能被看见的那一格下沿还差多少（≥ 0 才完整）；滚到看得见它之后量。 */
  lastChipRoom: number;
  /** 卡片清单那一格露出来多高。 */
  listShown: number;
  /** 清单里的东西全摊开有多高（行少的挑选框框跟着缩，露出来的就是这么高）。 */
  listContent: number;
  /** 清单里一行多高（第一行）。 */
  rowHeight: number;
  /** 清单滚到底之后最后一行的下沿离清单可见下沿还差多少（≥ 0 才看得见）。 */
  lastRowRoom: number;
  /** 最后一行是哪一行。 */
  lastRow: string;
  /** 滚到底之后最后一张卡（不是组头）那一行的下沿离清单可见下沿还差多少。 */
  lastCardRoom: number;
  lastCard: string;
  /** 滚到底之后最后一张卡正中那一点点得到它自己（没被别的东西压住）。 */
  lastCardHit: boolean;
  /** 小签下沿那一排点上最上面是谁（看不全时说得出是被谁压住的）。 */
  chipHit: string;
};

/**
 * 在 `root` 里量：`chips` 是筛选那一格（可能没有）。清单滚动格从第一行往上找最近的 `overflow-y: auto` 那一层（改前改后都认得，不靠多加的
 * 记号）。先把小签那一格卷进它最近的能滚的那一层（目录整列滚的话就是它），量它的下沿；再把整列和清单都滚到底，量最后一行。
 */
async function reach(root: Locator, chips: string | null): Promise<Reach> {
  return root.evaluate(
    (node, chipsSelector) => {
      const scrollerOf = (element: Element): HTMLElement | null => {
        for (let at = element.parentElement; at !== null; at = at.parentElement) {
          const style = getComputedStyle(at);
          if ((style.overflowY === "auto" || style.overflowY === "scroll") && at.scrollHeight > at.clientHeight) return at;
          if (style.overflowY === "hidden" || style.overflowY === "clip") return at;
        }
        return null;
      };
      // 看得见的那一格：先是 `root` 自己的框（目录 / 挑选框），再被往上每一层裁剪的框收窄。只认裁剪的祖先不够——外面那一列不滚时没有
      // 哪一层裁它，清单整个从浮窗下沿漏出去、画在主界面上（K1 变异量出来的），按祖先算会当它看得见。
      const frame = node.getBoundingClientRect();
      const visibleBottom = (element: Element): number => {
        let bottom = frame.bottom;
        for (let at = element.parentElement; at !== null; at = at.parentElement) {
          const style = getComputedStyle(at);
          if (style.overflowY !== "visible") bottom = Math.min(bottom, at.getBoundingClientRect().bottom);
        }
        return bottom;
      };
      const visibleTop = (element: Element): number => {
        let top = frame.top;
        for (let at = element.parentElement; at !== null; at = at.parentElement) {
          const style = getComputedStyle(at);
          if (style.overflowY !== "visible") top = Math.max(top, at.getBoundingClientRect().top);
        }
        return top;
      };
      /** 这一行正中那一点上最上面是不是它自己（被别的东西压住就不是）。 */
      const hitsItself = (element: Element): boolean => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
        return hit !== null && element.contains(hit);
      };
      let lastChipRoom = Infinity;
      let chipHit = "";
      if (chipsSelector !== null) {
        const chip = node.querySelector(chipsSelector)?.lastElementChild;
        if (chip === null || chip === undefined) throw new Error("没有筛选小签");
        const scroller = scrollerOf(chip);
        if (scroller !== null && getComputedStyle(scroller).overflowY !== "hidden") {
          scroller.scrollTop += chip.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + 1;
        }
        // 看得见 = 小签下沿往里 1px 那一排点上，最上面那一层就是它自己（溢出去的那一截会被下面那一行——透明度滑条那一行——压住，
        // 外面没有哪一层裁它，光比框的下沿量不出来）。看不全就记成差了多少（负数）。
        const rect = chip.getBoundingClientRect();
        // 左右各往里 8px：小签是圆角，角上那一点浏览器不算它的（点到的是外面那一格），量不出被压没压。
        const hits = [rect.left + 8, (rect.left + rect.right) / 2, rect.right - 8].map((x) => document.elementFromPoint(x, rect.bottom - 1));
        const covered = hits.some((hit) => hit === null || !chip.contains(hit));
        chipHit = hits.map((hit) => (hit === null ? "null" : `${hit.tagName}.${String(hit.className).slice(0, 40)}「${(hit.textContent ?? "").slice(0, 8)}」`)).join(" | ");
        lastChipRoom = covered ? -Math.max(1, rect.bottom - visibleBottom(chip)) : visibleBottom(chip) - rect.bottom;
      }
      const firstRow = node.querySelector<HTMLElement>("[data-row-id]");
      if (firstRow === null) throw new Error("清单里一行都没有");
      let listBox: HTMLElement | null = firstRow.parentElement;
      while (listBox !== null && getComputedStyle(listBox).overflowY !== "auto") listBox = listBox.parentElement;
      if (listBox === null) throw new Error("没有清单滚动格");
      const rows = [...listBox.querySelectorAll<HTMLElement>("[data-row-id]")];
      const outer = scrollerOf(listBox);
      if (outer !== null) outer.scrollTop = outer.scrollHeight;
      listBox.scrollTop = listBox.scrollHeight;
      const last = rows[rows.length - 1];
      const cards = rows.filter((row) => !(row.dataset.rowId ?? "").startsWith("group:"));
      const lastCard = cards[cards.length - 1];
      const listRect = listBox.getBoundingClientRect();
      const shownBottom = Math.min(listRect.bottom, visibleBottom(listBox));
      const shownTop = Math.max(listRect.top, visibleTop(listBox));
      return {
        lastChipRoom,
        listShown: Math.max(0, shownBottom - shownTop),
        listContent: listBox.scrollHeight,
        rowHeight: rows[0]?.getBoundingClientRect().height ?? 0,
        lastRowRoom: last === undefined ? -1 : shownBottom - last.getBoundingClientRect().bottom,
        lastRow: last?.dataset.rowId ?? "",
        lastCardRoom: lastCard === undefined ? -1 : shownBottom - lastCard.getBoundingClientRect().bottom,
        lastCard: lastCard?.dataset.rowId ?? "",
        lastCardHit: lastCard !== undefined && hitsItself(lastCard),
        chipHit,
      };
    },
    chips,
  );
}

test("缺省大小的浮窗里打开目录：筛选最后一排小签完整（滚得到）、卡片清单至少露出一行、滚得到最后一张卡", async ({ page }) => {
  await openWrite(page);
  const win = await newWindow(page);
  const sidebar = win.locator("[data-float-sidebar]");
  await expect(sidebar).toBeVisible();
  // 摊开「参考资料」那一组：最后一张卡是它的第二张（再下面是「写作守则」那个空组头，样例书里没有守则）。
  const materials = sidebar.locator('[data-row-id="group:material"]');
  await materials.scrollIntoViewIfNeeded();
  await materials.click();
  await shotAround(page, win, `${process.env.SHOT_TAG ?? "after"}-default-float.png`);
  const measured = await reach(sidebar, "[data-float-filter]");
  expect(
    measured.lastChipRoom,
    `最后一个小签差 ${(-measured.lastChipRoom).toFixed(1)}px 才完整（出了目录的框，或被压住）；它下沿那一排点上最上面是 ${measured.chipHit}`,
  ).toBeGreaterThanOrEqual(0);
  expect(measured.rowHeight).toBeGreaterThan(0);
  expect(measured.listShown, `清单只露出 ${measured.listShown.toFixed(1)}px，一行 ${measured.rowHeight.toFixed(1)}px`).toBeGreaterThanOrEqual(
    measured.rowHeight,
  );
  expect(measured.lastRowRoom, `最后一行 ${measured.lastRow} 滚不到`).toBeGreaterThanOrEqual(0);
  expect(measured.lastCard).toMatch(/^material:/);
  expect(measured.lastCardRoom, `最后一张卡 ${measured.lastCard} 滚不到`).toBeGreaterThanOrEqual(0);
  expect(measured.lastCardHit, `最后一张卡 ${measured.lastCard} 被别的东西压住`).toBe(true);
  await shotAround(page, win, `${process.env.SHOT_TAG ?? "after"}-default-float-scrolled.png`);
});

/**
 * 上下文那张卡上「＋ 添加…」的全部十一把（`VariantAWrite` 里的 `AddButton`），都是 `PickerHost` → `TreePicker` → `TreeList`，不传 `minListHeight`。
 * ~~九把~~：10-10 多了「技能」那一块底下的「＋ 添加技能」（那一块紧跟在「写作守则」下面，所以排第一）。~~十把~~：10-11 那一颗分成
 * 「＋ 添加内置技能」「＋ 添加外部技能」两把。
 */
const CONTEXT_PICKERS = [
  "＋ 添加内置技能",
  "＋ 添加外部技能",
  "＋ 添加计划节点",
  "＋ 添加大纲",
  "＋ 添加故事线",
  "＋ 添加时间点",
  "＋ 添加正文",
  "＋ 添加节拍",
  "＋ 添加设定",
  "＋ 添加参考资料",
  "＋ 添加笔记",
];

test("上下文「＋ 添加…」十一把挑选框照旧：清单露出不止三行、滚得到最后一行、最后一张卡点得到", async ({ page }) => {
  await openWrite(page);
  // 样例书里没有笔记，「＋ 添加笔记」那一把只有一句「没有符合的条目。」，没有行可量：先在浮窗目录里新建一张，再把窗口收起来，不挡右边。
  const win = await newWindow(page);
  const floatSidebar = win.locator("[data-float-sidebar]");
  await floatSidebar.getByRole("button", { name: "新建", exact: true }).click();
  await floatSidebar.getByRole("menu", { name: "新建", exact: true }).getByRole("menuitem", { name: "新建笔记" }).click();
  await expect(win.locator('[data-float-body] [data-card^="note:"] textarea')).toBeFocused();
  await win.getByRole("button", { name: "最小化", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  const card = page.getByRole("region", { name: "上下文" });
  if (!(await card.isVisible())) {
    const current = sidebar.locator('[data-collab-scroll="index"] button[aria-current="true"]');
    if ((await current.count()) > 0) await current.first().click();
    else await sidebar.getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  const toggle = card.getByRole("button", { name: /^上下文/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  // 卡上的「＋ 添加…」正好是这十一把：多一把少一把都要有人来补这张单子。
  await expect(card.getByRole("button", { name: /^＋ 添加/ })).toHaveText(CONTEXT_PICKERS);
  for (const [index, name] of CONTEXT_PICKERS.entries()) {
    await card.getByRole("button", { name, exact: true }).click();
    const picker = page.getByRole("dialog");
    await expect(picker).toHaveCount(1);
    // 添加技能那两把打开时现读技能清单：等行到了再量（别的几把行是打开那一刻就有的，这一句当场过）。
    await expect(picker.locator("button[data-row-id]").first()).toBeVisible();
    const measured = await reach(picker, null);
    expect(measured.rowHeight, name).toBeGreaterThan(0);
    // 至少三行；样例书里不到三行的（故事线只有两条）框跟着缩，那就得整份都露出来。
    expect(measured.listShown, `${name}：清单只露出 ${measured.listShown.toFixed(1)}px`).toBeGreaterThanOrEqual(
      Math.min(measured.rowHeight * 3, measured.listContent),
    );
    expect(measured.lastRowRoom, `${name}：最后一行 ${measured.lastRow} 滚不到`).toBeGreaterThanOrEqual(0);
    expect(measured.lastCardHit, `${name}：最后一张卡 ${measured.lastCard} 被别的东西压住`).toBe(true);
    await picker.screenshot({ path: resolve(SHOTS, `context-picker-${index + 1}-${name.replace("＋ ", "")}.png`), animations: "disabled" });
    await picker.getByRole("button", { name: "Esc", exact: true }).click();
    await expect(picker).toHaveCount(0);
  }
});
