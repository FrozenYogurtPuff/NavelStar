import { expect, test as base, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/*
  合成卡折着时的叠影（作者 2026-09-24：「合并状态的时候右上角可加一些堆叠效果和阴影，提示这是很多张卡片的堆叠」）。真浏览器量三件事：
  叠影往右上错开（后面那层更远）、展开之后没有；chevron 和每一行都在最上面、点得到；侧栏拖到最窄 260px 时不出横向滚动条。
  类名那一层在 `variants/proposal-groups.test.tsx`。
*/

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

const material = (title: string, why: string) => ({
  tool: "propose_material",
  args: { action: "add", id: null, title, body: `${title}的正文。`, use_when: `写到${title}时`, after_id: "m2", rationale: why },
});

async function collectionRow(page: Page, world: World) {
  await proposeToolRounds(world, {
    threadId: "e2e-collection-stack",
    chapterId: "c3",
    rounds: [[
      material("沈砚手札", "他随身带着，第三章要翻出来"),
      material("程录事日记", "名册那条线要有人记下来"),
      material("青绫纸样", "北衙内库的纸要有实物可查"),
    ]],
  });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮/ }).first().click();
  const row = sidebar.locator('[data-proposal-group="参考资料新增"]');
  await expect(row.locator("[data-collection-count]")).toHaveText("3", { timeout: 30_000 });
  await row.scrollIntoViewIfNeeded();
  return { sidebar, row };
}

/** `(x, y)` 这一点上最上面那个元素，是不是 `selector` 那一个（或在它里面）。 */
async function topmostAt(page: Page, selector: string, index = 0) {
  return page.evaluate(
    ({ selector, index }) => {
      const target = document.querySelectorAll(selector)[index];
      if (!(target instanceof HTMLElement)) return "missing";
      const box = target.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return hit !== null && target.contains(hit) ? "yes" : `no: ${hit?.outerHTML.slice(0, 80)}`;
    },
    { selector, index },
  );
}

test("折着：两层卡边往右上错开（后面那层更远），chevron 和每一行都在最上面、点得到；展开之后没有叠影", async ({ page, world }) => {
  const { row } = await collectionRow(page, world);
  const main = await row.locator("[data-collection-card]").boundingBox();
  const back = await row.locator('[data-collection-stack="back"]').boundingBox();
  const front = await row.locator('[data-collection-stack="front"]').boundingBox();
  if (main === null || back === null || front === null) throw new Error("叠影或主卡不在屏幕上");
  const right = (box: { x: number; width: number }) => box.x + box.width;
  // 往右上：右边超出主卡、上边高过主卡（~~往下错开~~：上边低于主卡、底边超出主卡）。
  expect(right(front)).toBeGreaterThan(right(main));
  expect(front.y).toBeLessThan(main.y);
  expect(right(back)).toBeGreaterThan(right(front));
  expect(back.y).toBeLessThan(front.y);
  // 露出来的只是右上那一角：两层的底边都在主卡底边之上，左边在主卡左边之右。
  expect(back.y + back.height).toBeLessThan(main.y + main.height);
  expect(front.x).toBeGreaterThan(main.x);
  // 错开的那 8px 在这一格里面让出来：最远那层不出这一格（`data-fold-block`）的右边、上边。
  const shell = await row.boundingBox();
  if (shell === null) throw new Error("这一格不在屏幕上");
  expect(right(back)).toBeLessThanOrEqual(right(shell) + 0.5);
  expect(back.y).toBeGreaterThanOrEqual(shell.y - 0.5);

  // chevron、每一行都在最上面。
  expect(await topmostAt(page, '[data-proposal-group="参考资料新增"] [data-collection-toggle]')).toBe("yes");
  for (let index = 0; index < 3; index += 1) {
    expect(await topmostAt(page, '[data-proposal-group="参考资料新增"] [data-collection-line]', index)).toBe("yes");
  }

  await row.locator("[data-collection-toggle]").click();
  await expect(row.locator("[data-proposed-item-id]")).toHaveCount(3);
  await expect(row.locator("[data-collection-stack]")).toHaveCount(0);
});

test("侧栏拖到最窄 260px：折着的合成卡连同叠影都在侧栏里，不出横向滚动条", async ({ page, world }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
  });
  const { sidebar, row } = await collectionRow(page, world);
  expect(Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(260);
  await expect(row.locator("[data-collection-stack]")).toHaveCount(2);
  const pane = sidebar.locator('[data-collab-scroll="live"]');
  const [scrollWidth, clientWidth] = await pane.evaluate((el) => [el.scrollWidth, el.clientWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  /*
    叠影最右那一层不出这一格（`data-fold-block`，也就是对话那一栏的内容宽）。~~只量「在滚动区里」~~：滚动区两边各有 12px 内边距，
    叠影不让出那 8px、直接探进内边距里也不出横向滚动条——那样量不出「别撑出容器」（变异里拿掉 `pr-2 pt-2` 时这里照绿过）。
  */
  const back = await row.locator('[data-collection-stack="back"]').boundingBox();
  const shell = await row.boundingBox();
  if (back === null || shell === null) throw new Error("量不到");
  expect(back.x + back.width).toBeLessThanOrEqual(shell.x + shell.width + 0.5);
});

/*
  展开之后是一个整体（作者 2026-09-24：「资料新增目前视觉上和下方展开物分不清界限，无法看出是一体的，可以改为全宽。并且在展开时，上方综述
  卡片只显示卡片表头」）：表头贴满外框内宽，展开的卡都在同一个外框里；汇总行和状态句不画。
*/
async function expandedFrame(page: Page, world: World, width: number | null) {
  if (width !== null) {
    await page.addInitScript((w) => {
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: w }));
    }, width);
  }
  const { sidebar, row } = await collectionRow(page, world);
  await row.locator("[data-collection-toggle]").click();
  await expect(row.locator("[data-proposed-item-id]")).toHaveCount(3);
  return { sidebar, row, frame: row.locator("[data-collection-frame]") };
}

test("展开：表头贴满外框内宽，展开的三张卡都在同一个外框里；汇总行和状态句不画", async ({ page, world }) => {
  const { row, frame } = await expandedFrame(page, world, null);
  // 表头宽 = 外框内宽（外框只有 1px 描边、没有内边距）。
  const [headerWidth, frameInner] = await frame.evaluate((el) => {
    const header = el.querySelector("[data-collection-card]") as HTMLElement;
    return [header.getBoundingClientRect().width, el.clientWidth];
  });
  expect(Math.abs(headerWidth - frameInner)).toBeLessThanOrEqual(0.5);
  /*
    展开的卡在外框里面。先等三张卡都读回来、画完（刚展开那一拍卡还是「正在从变更清单里读出来…」一行字，矮；读回来才长高），再**同一拍**
    量外框和卡——分两次量的话，外框量的是卡长高之前的样子。
  */
  await expect(row.locator("[data-proposed-item-id] [data-card-title]")).toHaveCount(3);
  /*
    卡从**这一行**里找，不从外框里找：~~`frame.querySelectorAll`~~——卡要是被摆到外框外面，从外框里一张都找不到，「没有一张在外面」
    照样成立（变异里把卡挪出外框时这里照绿过）。先断言找到的是三张，再逐张问在不在外框里。
  */
  const outside = await row.evaluate((shell) => {
    const frameElement = shell.querySelector("[data-collection-frame]");
    if (frameElement === null) return ["没有外框"];
    const outer = frameElement.getBoundingClientRect();
    const cards = [...shell.querySelectorAll("[data-proposed-item-id]")];
    if (cards.length !== 3) return [`找到 ${cards.length} 张卡，不是 3 张`];
    return cards.flatMap((card, index) => {
      const box = card.getBoundingClientRect();
      const inside =
        box.left >= outer.left - 0.5 && box.right <= outer.right + 0.5 && box.bottom <= outer.bottom + 0.5 && box.top >= outer.top - 0.5;
      return inside ? [] : [`第 ${index + 1} 张卡 ${JSON.stringify(box)} 不在外框 ${JSON.stringify(outer)} 里`];
    });
  });
  expect(outside).toEqual([]);
  // 表头只剩类名、圈数、收起。
  await expect(row.locator("[data-collection-name]")).toHaveText("参考资料新增");
  await expect(row.locator("[data-collection-count]")).toHaveText("3");
  await expect(row.getByRole("button", { name: "收起", exact: true })).toBeVisible();
  await expect(row.locator("[data-proposal-group-line]")).toHaveCount(0);
  await expect(row.locator("[data-proposal-group-status]")).toHaveCount(0);
});

test("侧栏 260px 展开着：不出横向滚动条，外框不出这一格", async ({ page, world }) => {
  const { sidebar, row, frame } = await expandedFrame(page, world, 260);
  const pane = sidebar.locator('[data-collab-scroll="live"]');
  const [scrollWidth, clientWidth] = await pane.evaluate((el) => [el.scrollWidth, el.clientWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  const frameBox = await frame.boundingBox();
  const shell = await row.boundingBox();
  if (frameBox === null || shell === null) throw new Error("量不到");
  expect(frameBox.x + frameBox.width).toBeLessThanOrEqual(shell.x + shell.width + 0.5);
});
