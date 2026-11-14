import { expect, test as base, type Page } from "@playwright/test";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/*
  审批按钮的加载态、✓✓ 的进度、写完自动跳（作者 2026-09-28：「点击审批按钮应用时，应该有加载动画，尤其是前述全部应用按钮，应该在
  loading动画（如胶囊下方出现一个正在应用的转圈icon）时显示进度」「点击前述全部应用按钮，等待全部条目加载完成后，没有自动跳转到需要审批的
  下一条」）。

  **怎么看「中间那几拍」**：这一套不许拦网络（README「四件不许做的事」第 1 条），扣不住哪一趟请求；按下去到落定、一条条写成，在真后端上
  都只是几百毫秒，事后去问屏幕会问到哪一拍全凭运气。所以按下去之前在页面里挂一个 `MutationObserver`（`watch`），DOM 每变一次就记一笔：
  胶囊下面那一行的字、胶囊上那组批阅按钮的样子（哪颗 `aria-busy`、哪颗按得下去）、转圈那一颗此刻的计算样式。它只看、不碰——请求照样
  走到 uvicorn，页面上的事照样由产品自己发生；DOM 的每一次改动都会进它的记录（同一拍里合并的改动它看到的是合并之后的样子，那本来就是
  作者屏幕上那一帧）。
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

// 窗宽 1440：协作栏正常宽（316）。~~够宽，胶囊浮着（`FLOAT_MIN_WIDTH` 1280 以上）~~——2026-10-05 胶囊并进协作栏那张 live 卡的抬头。
test.use({ viewport: { width: 1440, height: 900 } });

/** 一轮一条、互不重叠，都落在第 3 章「青绫纸」：队列里第 1–N 处就是正文里的先后。 */
const EDITS = [
  { exact: "雨落到第三更才停", text: "雨下到三更才歇" },
  { exact: "被潮气浸透一角", text: "被雨气浸透了半边" },
  { exact: "浆色也对不上", text: "浆色怎么也仿不出来" },
  { exact: "南市方向有火光", text: "南边坊里有火光" },
  { exact: "远处隐约的铜铃声", text: "远处隐隐的铜铃" },
] as const;

function rounds(world: World, threadId: string, n: number) {
  return proposeTextRounds(world, { threadId, chapterId: "c3", rounds: EDITS.slice(0, n).map((edit) => [edit]) });
}

/** 到创作页、站到第 3 章、从历史目录进这段对话，从胶囊条上进入 live mode（~~从 live 面板~~，作者 10-15 挪到顶上），落在 1/N。 */
async function enterLive(page: Page, n: number) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = sidebar.getByRole("region", { name: "提议列表" });
  await expect(panel.page().getByText(`待处理 ${n} 条`, { exact: true })).toBeVisible({ timeout: 30_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  const capsule = page.getByRole("group", { name: "live mode 导航" });
  await expect(capsule.locator("[data-live-count]")).toHaveText(`1/${n}`);
  await expect(capsule.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  return { panel, capsule, count: capsule.locator("[data-live-count]") };
}

type Seen = {
  /** 胶囊下面那一行出现过的每一句（去掉相邻重复）。 */
  progress: string[];
  /** 胶囊上那组批阅按钮带转圈时的样子：哪几颗转、哪几颗按得下去，那一刻胶囊是什么底色（`data-live-tone`）（去掉相邻重复）。 */
  decks: { busy: string[]; enabled: string[]; tone: string | null }[];
  /** 「正在应用」那一行在的时候，胶囊上那组批阅按钮里按得下去的那几颗（去掉相邻重复）。 */
  batchEnabled: string[][];
  /** 转圈那一颗（`[data-spinner]`）和它旁边那个「…」此刻的计算样式（去重）。 */
  motion: { svg: string; animation: string; dots: string }[];
};

/** 挂上记录器（见文件头）。之后每次 `seen` 取的是从挂上到此刻记下的全部。 */
async function watch(page: Page) {
  await page.evaluate(() => {
    const seen: Seen = { progress: [], decks: [], batchEnabled: [], motion: [] };
    (window as unknown as { __seen: Seen }).__seen = seen;
    const last = <T,>(list: T[]) => (list.length === 0 ? null : JSON.stringify(list[list.length - 1]));
    const look = () => {
      const line = document.querySelector("[data-live-applying-text]");
      if (line !== null) {
        const text = (line.textContent ?? "").replace(/\s+/g, " ").trim();
        if (last(seen.progress) !== JSON.stringify(text)) seen.progress.push(text);
      }
      const capsule = document.querySelector('[role="group"][aria-label="live mode 导航"]');
      const deck = capsule === null ? null : capsule.querySelector('[role="group"][aria-label="批阅"]');
      const buttons = deck === null ? [] : Array.from(deck.querySelectorAll("button"));
      const busy = buttons.filter((one) => one.getAttribute("aria-busy") === "true").map((one) => one.getAttribute("aria-label") ?? "");
      if (line !== null) {
        const enabled = buttons.filter((one) => !one.disabled).map((one) => one.getAttribute("aria-label") ?? "");
        if (last(seen.batchEnabled) !== JSON.stringify(enabled)) seen.batchEnabled.push(enabled);
      }
      if (busy.length > 0) {
        const state = {
          busy,
          enabled: buttons.filter((one) => !one.disabled).map((one) => one.getAttribute("aria-label") ?? ""),
          tone: capsule?.getAttribute("data-live-tone") ?? null,
        };
        if (last(seen.decks) !== JSON.stringify(state)) seen.decks.push(state);
      }
      for (const svg of Array.from(document.querySelectorAll("[data-spinner]"))) {
        const dots = svg.nextElementSibling;
        const style = getComputedStyle(svg);
        const state = {
          svg: style.display,
          animation: style.animationName,
          dots: dots === null ? "(没有)" : getComputedStyle(dots).display,
        };
        if (!seen.motion.some((one) => JSON.stringify(one) === JSON.stringify(state))) seen.motion.push(state);
      }
    };
    new MutationObserver(look).observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  });
}

const seen = (page: Page) => page.evaluate(() => (window as unknown as { __seen: Seen }).__seen);

/*
  五轮各一条：最近一轮是第 5 轮。作者 2026-10-12 起前四轮里采纳的那几条当场从队列里拿掉（「此前所有轮次接受/拒绝的从队列（胶囊数字以及
  清单）中移除」），胶囊上的数跟着变：~~「2/5」「4/5」「5/5」~~ → 「1/4」「3/4」「1/1」。
*/
test("作者的路径：✓ 按下去那一颗转圈、别的按不下去，写成跳到下一条（第 1 轮的那一条拿掉，1/4）；走到原来的第 4 处按 ✓✓，胶囊下面「正在应用 k / 3」一条条往上走，全部写成那一行消失，跳到后面第一条待处理的那一处（原来的第 5 处，1/1）的预览", async ({
  page,
  world,
}) => {
  await rounds(world, "e2e-apply-loading", 5);
  const { panel, capsule, count } = await enterLive(page, 5);
  await watch(page);

  // 单条 ✓：按下去到落定之间，它转圈、这一组别的都按不下去；落定之后跳到下一条待处理的。
  await capsule.getByRole("button", { name: "应用", exact: true }).click();
  // ~~「2/5」~~：第 1 条是第 1 轮的，采纳之后拿掉，光标停在原来的第 2 条上。
  await expect(count).toHaveText("1/4", { timeout: 15_000 });
  const single = await seen(page);
  // 每一拍都是这样：转的只有「应用」，一颗都按不下去（没有哪一拍转着圈、别的还能点）；胶囊是平常的底色——正文先写进去、状态后记上，
  // 中间那一拍它对着新正文判「找不到」，不许跟着闪成失败的淡灰。
  expect(single.decks.length).toBeGreaterThan(0);
  for (const one of single.decks) expect(one).toEqual({ busy: ["应用"], enabled: [], tone: "plain" });
  // 转着（不是减少动态效果）：`spin` 在动，「…」藏着。
  expect(single.motion.length).toBeGreaterThan(0);
  for (const one of single.motion) {
    expect(one.svg).not.toBe("none");
    expect(one.animation).toBe("spin");
    expect(one.dots).toBe("none");
  }
  // 单条不走「正在应用」那一行。
  expect(single.progress).toEqual([]);

  // 走到原来的第 4 处，✓✓：从头到这里待处理的 3 条（原来的第 2–4 处；~~「3/5」「4/5」~~）。
  await capsule.getByRole("button", { name: "下一处" }).click();
  await expect(count).toHaveText("2/4");
  await capsule.getByRole("button", { name: "下一处" }).click();
  await expect(count).toHaveText("3/4");
  await expect(capsule.getByRole("button", { name: "连同前面的一起同意" })).toBeEnabled();
  await watch(page);
  await capsule.getByRole("button", { name: "连同前面的一起同意" }).click();

  /*
    全部写成：跳到当前（原来的第 4 处）之后第一条待处理的——原来的第 5 处，显示它的预览；那一行没了、不留话。~~「5/5」~~：写成的那三条
    都是更早几轮的，一条条拿掉，只剩它：「1/1」。
  */
  await expect(count).toHaveText("1/1", { timeout: 30_000 });
  await expect(page.getByLabel("正文预览")).toBeVisible();
  await expect(page.locator("[data-live-applying]")).toHaveCount(0);
  await expect(page.locator("[data-live-check-all-note]")).toHaveCount(0);
  // ~~「已采纳 4」~~：采纳的四条都是更早几轮的，都拿掉了。
  await expect(panel.locator("[data-live-panel-counts]")).toHaveText("待处理 1 · 已采纳 0 · 已拒绝 0 · 失败 0");
  // 预览是以写成之后的正文为底画的：前四处都已经是改过的样子。
  for (const edit of EDITS.slice(0, 4)) await expect(page.getByLabel("正文预览")).toContainText(edit.text);

  // 那一行一条一条往上走过：0 / 3 → 1 / 3 → 2 / 3（第 3 条写成那一下和「走完」是同一拍，直接收掉）。
  const batch = await seen(page);
  expect(batch.progress).toEqual(["正在应用 0 / 3", "正在应用 1 / 3", "正在应用 2 / 3"]);
  // 走着的每一拍，胶囊上那组批阅按钮一颗都按不下去。
  expect(batch.batchEnabled).toEqual([[]]);
});

test("减少动态效果（prefers-reduced-motion）：转圈不转、藏掉，换成静态的「…」；✓✓ 的进度照样一条条走", async ({ page, world }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await rounds(world, "e2e-apply-loading-reduced", 3);
  const { capsule, count } = await enterLive(page, 3);
  await capsule.getByRole("button", { name: "下一处" }).click();
  await expect(count).toHaveText("2/3");
  await expect(capsule.getByRole("button", { name: "连同前面的一起同意" })).toBeEnabled();
  await watch(page);
  await capsule.getByRole("button", { name: "连同前面的一起同意" }).click();

  // ~~「3/3」~~：写成的那两条是第 1、2 轮的（最近一轮是第 3 轮），拿掉，只剩第 3 条（作者 2026-10-12）。
  await expect(count).toHaveText("1/1", { timeout: 30_000 });
  await expect(page.locator("[data-live-applying]")).toHaveCount(0);
  const reduced = await seen(page);
  expect(reduced.progress).toEqual(["正在应用 0 / 2", "正在应用 1 / 2"]);
  expect(reduced.motion.length).toBeGreaterThan(0);
  for (const one of reduced.motion) {
    expect(one.svg).toBe("none");
    expect(one.dots).not.toBe("none");
  }
});
