import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { goTo, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 本章总览（作者 11-14 批，单子 order-chapter-overview；`ChapterOverview.tsx`）：真后端、样书，不读 ./data。
 *
 * - 第 3 章「青绫纸」：291 字、3 个节拍（雨停 37 / 未拆的信 64 / 南市火光 133，和章树节拍那一行一个数）；时间点「青绫抵司」；故事线三个（主线 · 2 青绫私信 整章、
 *   北衙旧案 · 1 北衙抄档旧事 节拍「未拆的信」、北衙旧案 · 2 核心诡计 · 青绫辨伪 第 3–4 章）；设定卡沈砚、青绫纸更新版本，程录事本章登场，沈砚 →怀疑→ 程录事
 *   新关系——和时间轴页选「青绫抵司」时那三组一致；提到的设定北衙 ×3、沈砚 ×3、巡夜司 ×2、青绫纸 ×1。
 * - 第 5 章「火班」（没设时间点）：时间点那一块写「本章还没设时间点」，没有「设定卡」那一段。
 * - Tab 一遍：焦点只停在「返回正文」和那几行「跳过去」上，进不到底下的正文。
 * - 点节点、点卡都跳到；从总览回正文，正文的光标和滚动位置都还在。
 * 截图在 `.tmp/chapter-overview/`（1440 宽，`VITE_AGENTATION=off` 由 playwright 配置起的前端带）。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/chapter-overview");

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

const overview = (page: Page): Locator => page.getByRole("region", { name: "本章总览" });
const group = (page: Page, name: string | RegExp): Locator => overview(page).getByRole("group", { name });

async function openChapter(page: Page, title: string) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(title, { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
}

async function openOverview(page: Page) {
  await page.locator("[data-chapter-overview-open]").click();
  await expect(overview(page)).toBeVisible();
}

/**
 * 正文往下滚过以后，先让抬头露出来再点抬头里的「本章总览」。
 *
 * 抬头随滚动收起（作者 11-19「向下滚动时表头也随滚动渐隐藏……除非用户向上滚动一下、或者在章节开始的位置才会重现」，8925d17 HEADERPIN，
 * `headerReveal.ts`）。往下滚过、抬头收满时，「本章总览」被裁在标签栏底下：矩形还在，Playwright 认它看得见、稳定，点下去落在标签栏那块空白上。
 * 11-21、11-23 两次整门槛红在这里（SENDTOP 报告第 8 节）：光标那一处滚完停在三分之一以上时，「滚到三分之一」那一下是往下滚，抬头一直收着。
 *
 * 照作者的用法：在正文上往上滚一下滚轮（超过 `REVEAL_AFTER_UP` 的 8px），等那颗钮的中心点上摸到的是它自己。不回章首：这一条要的就是停在
 * 中间一处（`before.top > 0`）。
 */
async function revealHeader(page: Page) {
  const center = await page.evaluate(() => {
    let scroller = document.querySelector<HTMLElement>('[contenteditable="true"]')?.parentElement ?? null;
    while (scroller !== null && getComputedStyle(scroller).overflowY !== "auto") scroller = scroller.parentElement;
    const rect = scroller?.getBoundingClientRect();
    return rect === undefined ? null : { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  if (center === null) throw new Error("找不到正文的滚动区");
  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, -60);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const button = document.querySelector<HTMLElement>("[data-chapter-overview-open]");
        const rect = button?.getBoundingClientRect();
        if (button === null || rect === undefined) return false;
        return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }),
    )
    .toBe(true);
}

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("第 3 章「青绫纸」：字数、节拍（同章树的数）、时间点、三个故事线节点、设定卡（同时间轴页那三组）、提到的设定", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto("/");
  await openChapter(page, "青绫纸");
  // 章树上这一章节拍那几行报的字数（那一颗「节拍「X」字数 N」），按树上的先后。
  const treeCounts = await page
    .locator('[data-chapter-block="c3"]')
    .getByRole("button", { name: /^节拍「.+」字数 \d+$/ })
    .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")?.replace(/^.*字数 /, "") ?? ""));
  await openOverview(page);
  await expect(overview(page).getByRole("heading", { level: 1 })).toHaveText("青绫纸");

  const tiles = overview(page).locator("[data-overview-tile]");
  await expect(tiles).toHaveText([/^291\s*字3 个节拍$/, /^青绫抵司时间点$/, /^3对应的故事线节点$/, /^3设定卡在这一刻有变化$/, /^1关系在这一刻有变化$/]);

  const beats = overview(page).locator("[data-overview-beat]");
  await expect(beats).toHaveText(["雨停37 字", "未拆的信64 字", "南市火光133 字"]);
  // 和章树节拍那一行一个数。
  expect(treeCounts).toEqual(["37", "64", "133"]);

  const nodes = group(page, "故事计划 · 这一章写的是").getByRole("button");
  // 行尾那一枚 ↗ 在字里，按开头认。
  await expect(nodes).toHaveText([/^主线 · 2青绫私信整章/, /^北衙旧案 · 1北衙抄档旧事节拍「未拆的信」/, /^北衙旧案 · 2核心诡计 · 青绫辨伪第 3–4 章/]);

  const cards = group(page, "设定卡 · 在「青绫抵司」这一刻").getByRole("button");
  const rows = await cards.evaluateAll((all) => all.map((one) => `${one.getAttribute("data-overview-label")}·${one.getAttribute("data-overview-tag")}`));
  expect(rows).toEqual(["沈砚·更新版本", "青绫纸·更新版本", "程录事·本章登场", "沈砚 →怀疑→ 程录事·新关系"]);

  await expect(group(page, "本章提到的设定").getByRole("listitem")).toHaveText(["北衙 ×3", "沈砚 ×3", "巡夜司 ×2", "青绫纸 ×1"]);
  await shoot(page, "1-第3章总览.png");

  // 和时间轴页选「青绫抵司」时那三组一致。
  await goTo(page, "时间轴");
  await page.locator('[data-row-id="t3"]').click();
  const labels = (name: string) =>
    page.getByRole("group", { name }).getByRole("button").evaluateAll((all) => all.map((one) => one.querySelector("span > span")?.textContent?.trim() ?? ""));
  const appearing = await labels("此刻新出现的设定与关系");
  const changing = await labels("此刻改变的设定与关系");
  const ending = await labels("此刻退场的设定与关系");
  const byTag = (tags: string[]) => rows.filter((row) => tags.includes(row.split("·")[1])).map((row) => row.split("·")[0]);
  expect(byTag(["本章登场", "新关系"])).toEqual(appearing);
  expect(byTag(["更新版本", "字段更新", "关系更新"])).toEqual(changing);
  expect(byTag(["本章退场", "关系结束"])).toEqual(ending);
  expect(appearing.length + changing.length).toBe(4);
});

test("第 5 章「火班」（没设时间点）：时间点那一块写「本章还没设时间点」，没有设定卡那一段；没有节点的那一段一行灰字", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "火班");
  await openOverview(page);
  await expect(overview(page).locator("[data-overview-tile]").nth(1)).toContainText("本章还没设时间点");
  await expect(group(page, /^设定卡/)).toHaveCount(0);
  await expect(group(page, "故事计划 · 这一章写的是")).toContainText("还没有故事线节点对应到这一章。");
  await expect(group(page, "故事计划 · 这一章写的是").getByRole("button")).toHaveCount(0);
  await shoot(page, "2-第5章总览.png");
});

test("整页只读：Tab 一遍，焦点只停在「返回正文」和那几行跳过去上，进不到底下的正文；Esc 回去", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "青绫纸");
  await openOverview(page);
  const stops: string[] = [];
  for (let step = 0; step < 20; step += 1) {
    await page.keyboard.press("Tab");
    const where = await page.evaluate(() => {
      const active = document.activeElement;
      if (active === null) return "none";
      if (active.closest("[data-overview-under]") !== null) return "under";
      if (active.closest("[data-chapter-overview]") === null) return "outside";
      if (active.hasAttribute("data-overview-node")) return "node";
      if (active.hasAttribute("data-overview-card")) return "card";
      return active.textContent?.trim() ?? active.tagName;
    });
    if (where === "outside" || where === "under") {
      stops.push(where);
      break;
    }
    stops.push(where);
  }
  expect(stops).toEqual(["返回正文", "node", "node", "node", "card", "card", "card", "card", "outside"]);
  // 反过来也进不去：从这一页往前 Tab，跳过底下那一整列。
  await overview(page).focus();
  await page.keyboard.press("Shift+Tab");
  expect(await page.evaluate(() => document.activeElement?.closest("[data-overview-under]") === null)).toBe(true);
  await overview(page).focus();
  await page.keyboard.press("Escape");
  await expect(overview(page)).toHaveCount(0);
});

test("点节点去故事计划选中它；回正文那一页还开着，点卡去世界观那张卡、「此刻」停在青绫抵司", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto("/");
  await openChapter(page, "青绫纸");
  await openOverview(page);
  await group(page, "故事计划 · 这一章写的是").getByRole("button").filter({ hasText: "核心诡计 · 青绫辨伪" }).click();
  await expect(railItem(page, "故事线")).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[role="treeitem"][data-node-id="n8"]')).toHaveAttribute("aria-selected", "true");

  await railItem(page, "正文").click();
  await expect(overview(page)).toBeVisible();
  await overview(page).locator('[data-overview-label="程录事"]').click();
  const main = page.locator("[data-world-main]");
  await expect(main.getByLabel("设定标题")).toHaveValue("程录事");
  await expect(main.getByRole("group", { name: "版本轴" }).getByRole("button", { name: /^查看 青绫抵司/ })).toHaveAttribute("aria-current", "true");
});

test("从总览回正文：光标和滚动位置都还在", async ({ page }) => {
  // 矮一点，让这一章的正文滚得动。
  await page.setViewportSize({ width: 1440, height: 560 });
  await page.goto("/");
  await openChapter(page, "青绫纸");
  const editor = page.getByRole("textbox", { name: /正文/ }).first();
  await editor.getByText("可火光已经亮了。", { exact: false }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  const read = () =>
    page.evaluate(() => {
      const box = document.querySelector<HTMLElement>('[contenteditable="true"]');
      let scroller = box?.parentElement ?? null;
      while (scroller !== null && getComputedStyle(scroller).overflowY !== "auto") scroller = scroller.parentElement;
      const picked = window.getSelection();
      return {
        top: Math.round(scroller?.scrollTop ?? -1),
        max: scroller === null ? -1 : scroller.scrollHeight - scroller.clientHeight,
        focused: document.activeElement === box,
        node: picked?.anchorNode?.textContent ?? null,
        offset: picked?.anchorOffset ?? -1,
      };
    });
  /*
    等滚稳：隔 500ms 连着两次读到一样的才算（第一次只记、不比）。点字那一下浏览器把那一处**平滑地**滚进视野，要滚几百毫秒（探针录到 scrollTop 28 → 250 → 372 →
    545 一路往下走，开 / 收总览那几下一格都没动）。~~读两次马上比~~：`expect.poll` 头一次是立刻调的，两次隔几毫秒，读到的是滚到半路的数，后面那半程就落在开 / 收总览
    之后，看着像总览把正文滚到了底（第二、三版就是这样红的）。
  */
  const settle = async () => {
    // 放在一个对象里：回调里改的 `let`，TS 的收窄看不见。
    const held: { last: Awaited<ReturnType<typeof read>> | null } = { last: null };
    await expect
      .poll(
        async () => {
          const now = await read();
          const same = held.last !== null && JSON.stringify(now) === JSON.stringify(held.last);
          held.last = now;
          return same;
        },
        { intervals: [500] },
      )
      .toBe(true);
    if (held.last === null) throw new Error("没读到");
    return held.last;
  };
  await settle();
  // 再滚到中间一处（不在顶、不在底）：滚到底那种毛病在底上看不出来。
  await page.evaluate(() => {
    let scroller = document.querySelector<HTMLElement>('[contenteditable="true"]')?.parentElement ?? null;
    while (scroller !== null && getComputedStyle(scroller).overflowY !== "auto") scroller = scroller.parentElement;
    if (scroller !== null) scroller.scrollTop = Math.round((scroller.scrollHeight - scroller.clientHeight) / 3);
  });
  // 抬头可能收着（上面这一下是往下滚的时候），照作者的用法往上滚一下等它出来，再记「之前」（`revealHeader` 头上）。
  await revealHeader(page);
  const before = await settle();
  expect(before.max).toBeGreaterThan(0);
  expect(before.top).toBeGreaterThan(0);
  expect(before.top).toBeLessThan(before.max - 10);
  expect(before.focused).toBe(true);
  // 光标落在哪一段不要紧（点的是正文里的字），要紧的是回来以后还是那一段的那一格。
  expect(before.node).not.toBeNull();
  expect(before.offset).toBeGreaterThanOrEqual(0);

  await openOverview(page);
  await overview(page).getByRole("button", { name: "返回正文", exact: true }).click();
  await expect(overview(page)).toHaveCount(0);
  // 滚稳了再比（收起之后要是晚一拍才滚走，马上读会碰巧相等）。
  expect(await settle()).toEqual(before);
});
