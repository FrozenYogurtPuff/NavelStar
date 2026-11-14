import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { seedHistory, type World } from "./lib/world";
import { historyPage, openBookHistory, railItem } from "./lib/nav";

/**
 * 「历史版本」面板重做（H2a，作者 2026-09-30）在真浏览器里的样子。
 *
 * jsdom 答不了的几件事都在这里问：1440×900 下模态多宽、两栏怎么摆；700 宽时单栏；日期抬头**真的**贴在列表顶上（量位置）；
 * 键盘走到的那一行真的滚进了可视区、没被吸顶的抬头盖住；真按回车存、真走一趟还原。判断层和组件层的判据在
 * `src/history/versions.test.ts` / `HistoryPanel.test.tsx`。
 *
 * 不拦网络（README 第 1 条）：要看 `POST /history` 带了什么，用 `waitForRequest` 只听。几天前的那几份是
 * `seedHistory` 走后端自己的 `create_version` 造的（`lib/world.ts`）。
 *
 * 截图放 `.tmp/history-h2a/`：宽屏两栏（选中一份）、窄屏单栏的列表和详情、手动保存的起名框、滚到一半时吸顶的日期抬头。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/history-h2a");

const FIRST = "他推开门，海风把桌上的纸吹得翻了个身。";

function saveStatus(page: Page) {
  return page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
}

async function waitSaved(page: Page) {
  await expect(saveStatus(page)).toHaveText("保存中");
  await expect(saveStatus(page)).toHaveText("已保存");
}

async function openFromMenu(page: Page): Promise<Locator> {
  // ~~「更多」→「历史版本…」开面板~~：历史是图标栏里的一页（作者 11-15），进「全书」那一半。
  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();
  return history;
}

/** 截图之前：鼠标挪开（不留悬停底色）、等过渡走完（`animations: "disabled"` 管 CSS 动画和过渡）。 */
async function shoot(page: Page, target: Locator | Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/**
 * 这几条用的「现在」：默认是此刻；`E2E_HISTORY_CLOCK=HH:MM` 把它拨到今天的那个钟点（零点刚过、正午各跑一遍用，单子
 * order-be-small-bundle-1028）。种子按它算出绝对时刻（`seedHistory` 的 `createdAt`），浏览器也钉在它上面（`openWithHistory`）：
 * 「今天 / 昨天」那几段、行的先后只看这一块表，不看后端那块真表，也不怕跑到一半过了零点。
 */
function historyNow(): Date {
  const now = new Date();
  const clock = process.env.E2E_HISTORY_CLOCK;
  if (clock === undefined || clock === "") return now;
  const [hour, minute] = clock.split(":").map(Number);
  now.setHours(hour, minute, 0, 0);
  return now;
}

/** `now` 那一天往前数 `daysAgo` 天、那一天的某个钟点（本机日历）。 */
function dayAt(now: Date, daysAgo: number, hour: number, minute: number): string {
  const at = new Date(now);
  at.setDate(at.getDate() - daysAgo);
  at.setHours(hour, minute, 0, 0);
  return at.toISOString();
}

/**
 * 今天那几份：从 `now` 往回第 `step` 格，一格是今天已过那一段的四分之一、最多十分钟，按毫秒算。
 * ~~`todayMinutesAgo`：今天已过的分钟数乘一个比例、取整、至少 1~~——零点刚过那几分钟几份都夹成「1 分钟前」，同一时刻、先后就乱了
 * （10-27 门槛 00:02 撞上过）。现在 00:01 时一格 15 秒，三份照样分得开、照样落在今天。
 */
function todayBack(now: Date, step: number): string {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const gap = Math.min(10 * 60_000, (now.getTime() - midnight.getTime()) / 4);
  return new Date(now.getTime() - step * gap).toISOString();
}

/** 种好历史再打开页面：浏览器的钟先钉在 `now` 上（`setFixedTime` 只钉 `Date`，定时器照常走），面板算「今天」用的就是种子那一刻。 */
async function openWithHistory(page: Page, world: World, rows: Parameters<typeof seedHistory>[1], now: Date): Promise<void> {
  await seedHistory(world, rows);
  await page.clock.setFixedTime(now);
  await page.goto("/");
}

/** 几天里各种来源都有的一份历史：手动的几份、每一种自动的都有，最早那一份在四十天前。 */
function seedSeveralDays(now: Date) {
  return [
    { source: "before-apply", label: "", createdAt: todayBack(now, 1) },
    { source: "manual", label: "开工那一版", createdAt: todayBack(now, 2) },
    { source: "session", label: "当天第一次改动前", createdAt: todayBack(now, 3) },
    { source: "before-restore", label: "", createdAt: dayAt(now, 1, 22, 40) },
    { source: "manual", label: "改结局之前", createdAt: dayAt(now, 1, 21, 5) },
    { source: "before-revert", label: "", createdAt: dayAt(now, 1, 16, 30) },
    { source: "before-import", label: "", createdAt: dayAt(now, 1, 11, 20) },
    { source: "session", label: "当天第一次改动前", createdAt: dayAt(now, 1, 9, 2) },
    { source: "before-delete", label: "删除文件夹「人物」前", createdAt: dayAt(now, 2, 23, 10) },
    { source: "manual", label: "第二卷写完", createdAt: dayAt(now, 2, 20, 45) },
    { source: "before-apply", label: "", createdAt: dayAt(now, 2, 15, 12) },
    { source: "session", label: "当天第一次改动前", createdAt: dayAt(now, 2, 8, 30) },
    { source: "manual", label: "大纲第二稿", createdAt: dayAt(now, 4, 19, 0) },
    { source: "before-apply", label: "", createdAt: dayAt(now, 4, 14, 25) },
    { source: "session", label: "当天第一次改动前", createdAt: dayAt(now, 4, 9, 40) },
    { source: "before-import", label: "", createdAt: dayAt(now, 5, 21, 30) },
    { source: "manual", label: "导入旧稿之前", createdAt: dayAt(now, 5, 21, 0) },
    { source: "session", label: "当天第一次改动前", createdAt: dayAt(now, 5, 10, 15) },
    { source: "manual", label: "第一卷定稿", createdAt: dayAt(now, 12, 18, 0) },
    { source: "manual", label: "开书", createdAt: dayAt(now, 40, 10, 0) },
  ];
}

test("从图标栏「历史」进全书（~~正文按钮条 ▤ 打开~~）→ 手动保存（默认名）→ 新行选中 → 选更早那一份 → 还原 → 还在历史页上、多出「还原前」、那句话在", async ({
  page,
}) => {
  await page.goto("/");
  // 空包上建第一章：这是今天第一笔写入，后端先打一份「当天第一次改动前」——后面还原的「更早那一份」就是它。
  await page.getByRole("button", { name: "建第一章" }).click();
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await manuscript.click();
  await manuscript.pressSequentially(FIRST);
  await waitSaved(page);

  // ~~正文按钮条 ▤「查看历史版本」开面板~~：▤ 换成「本章历史」（落到单项 · 这一章，作者 11-15）；看版本列表从图标栏「历史」进「全书」。
  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();

  /*
    ~~1440×900：模态 min(1040, 100vw − 48) × min(760, 100vh − 48) = 1040 × 760，两栏：左边列表 360、右边详情紧挨着~~——历史 11-15 起是一页（作者「和其它按钮
    层次一样，不要modal了」）：列表那一截在左边列表栏里（同各页的骨架），详情在中间那一块，在它右边、不叠着、够宽。1440 / 1280 不挤另守在 `left-rail.spec.ts`。
  */
  const list = await page.locator("[data-history-pane='list']") /* 列表栏那一截本身（`historyArea` 的一个根，往里找找不到它自己） */.boundingBox();
  const detail = await history.locator("[data-history-pane='detail']").boundingBox();
  if (list === null || detail === null) throw new Error("列表那一截或详情没画出来");
  expect(detail.x).toBeGreaterThanOrEqual(list.x + list.width - 1);
  expect(detail.width).toBeGreaterThan(600);

  // 第一行永远是「当前」、带「未保存」；「当天第一次改动前」在它下面。
  // 只数列表（`listbox`）里的行：详情里「只看哪一类」那个下拉框的 `<option>` 也是 option（单 31 第二步 ③）。
  const rows = history.getByRole("listbox").getByRole("option");
  await expect(rows.first()).toContainText("当前");
  await expect(rows.first()).toContainText("未保存");
  const earlier = history.getByRole("option", { name: /当天第一次改动前/ });
  await expect(earlier).toBeVisible();

  // 手动保存：就地展开，默认名字填好、全选着，光标在里面。
  await history.locator("[data-save-origin='header']") /* 列表栏抬头那颗「手动保存」（~~面板顶栏 header~~） */.click();
  const name = history.getByRole("textbox", { name: "版本名称" });
  await expect(name).toBeFocused();
  const label = await name.inputValue();
  expect(label).toMatch(/^手动保存 · \d{1,2}月\d{1,2}日 \d{2}:\d{2}$/);
  expect(await name.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([
    0,
    label.length,
  ]);

  // 真按回车：POST /history 带的就是这个名字（只听，不拦）。
  const posted = page.waitForRequest(
    (request) => request.method() === "POST" && new URL(request.url()).pathname.endsWith("/history"),
  );
  await name.press("Enter");
  expect((await posted).postDataJSON()).toEqual({ label, source: "manual" });
  await expect(history.getByRole("status")).toHaveText("已保存。");
  // 新的一行在「当前」下面，选中着。
  await expect(rows.nth(1)).toContainText(label);
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(name).toBeHidden();

  // 选更早那一份 → 还原到此版本 → 确认。
  await earlier.click();
  await expect(earlier).toHaveAttribute("aria-selected", "true");
  await history.getByRole("button", { name: "还原到此版本" }).click();
  const confirm = page.getByRole("dialog", { name: "还原确认" });
  await confirm.getByRole("button", { name: "还原" }).click();

  // 还在历史页上（~~面板还开着~~）、确认框收了；「当前」下面多出「还原前」；那句话点名的就是那一行（名字 · 时分）。
  const status = history.getByRole("status");
  await expect(status).toContainText("已还原到「当天第一次改动前」。还原前的内容已保存为版本「还原前 · ");
  await expect(confirm).toBeHidden();
  await expect(historyPage(page)).toBeVisible();
  const before = rows.nth(1);
  await expect(before).toContainText("还原前");
  // 认时分那一格（`data-row-clock`），不认「第一个 span」：H2b 给每一行加了摘要，名字那一行包进了一层 span，第一个 span
  // 成了「08:30还原前」（09-30 在最终 sha 上这样红过）。
  const clock = ((await before.locator("[data-row-clock]").textContent()) ?? "").trim();
  expect(clock).toMatch(/^\d{2}:\d{2}$/);
  await expect(status).toHaveText(`已还原到「当天第一次改动前」。还原前的内容已保存为版本「还原前 · ${clock}」。`);
  // 顶栏没有另挂一条同样的话：同一句话一个显示点。
  await expect(page.getByRole("status").filter({ hasText: "已还原到" })).toHaveCount(1);
});

test("几天的历史：日期分段、抬头吸顶（量位置）、键盘走到的那一行滚进可视区、筛选「手动保存」；截图", async ({
  page,
  world,
}) => {
  const now = historyNow();
  await openWithHistory(page, world, seedSeveralDays(now), now);
  const history = await openFromMenu(page);
  await expect(history.getByRole("option", { name: /开书/ })).toBeAttached();

  // 按日期分段：今天、昨天在最前，往下是「几月几日 周几」（跨年的带年份）。
  const headings = await history
    .locator("[data-day-heading] > span:first-child")
    .allTextContents();
  expect(headings.slice(0, 2)).toEqual(["今天", "昨天"]);
  expect(headings.length).toBe(7);
  for (const heading of headings.slice(2)) {
    expect(heading).toMatch(/^(\d{4}年)?\d{1,2}月\d{1,2}日 周[日一二三四五六]$/);
  }
  // 不按来源分组：今天那一段里，自动的「应用前」那一份比手动的新，排在手动的上面。
  const today = history.getByRole("listbox").locator("[data-day]").first();
  await expect(today.getByRole("option").nth(0)).toContainText("应用变更前");
  await expect(today.getByRole("option").nth(1)).toContainText("开工那一版");

  // 宽屏两栏、选中一份手动的：截图。
  await history.getByRole("option", { name: /改结局之前/ }).click();
  await expect(history.locator("[data-history-pane='detail']").getByRole("heading", { name: "改结局之前" })).toBeVisible();
  await shoot(page, page, "1-split-selected.png");

  // 手动保存的起名框展开：截图（不存，Esc 收起）。
  await history.locator("[data-save-origin='header']") /* 列表栏抬头那颗「手动保存」（~~面板顶栏 header~~） */.click();
  await expect(history.getByRole("textbox", { name: "版本名称" })).toBeFocused();
  await shoot(page, page.locator("[data-workbench]"), "3-save-form-open.png");
  await page.keyboard.press("Escape");
  await expect(history.getByRole("textbox", { name: "版本名称" })).toBeHidden();
  await expect(historyPage(page)).toBeVisible();

  /*
    吸顶：滚到一半，贴在列表顶上的那一个抬头，它所在的那一段的开头已经滚到列表顶上面去了——不吸顶的话，抬头跟着那一段的
    开头一起在上面，列表顶上一个抬头都没有。
  */
  const scroller = history.locator("[data-history-scroll]");
  await scroller.evaluate((element) => {
    element.scrollTop = (element.scrollHeight - element.clientHeight) / 2;
  });
  const stuck = await scroller.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    return [...element.querySelectorAll<HTMLElement>("[data-day]")].map((section) => {
      const heading = section.querySelector<HTMLElement>("[data-day-heading]");
      return {
        heading: heading?.firstElementChild?.textContent ?? "",
        headingTop: (heading?.getBoundingClientRect().top ?? Number.NaN) - top,
        sectionTop: section.getBoundingClientRect().top - top,
        sectionBottom: section.getBoundingClientRect().bottom - top,
      };
    });
  });
  const pinned = stuck.filter((section) => Math.abs(section.headingTop) < 1);
  expect(pinned).toHaveLength(1);
  expect(pinned[0].sectionTop).toBeLessThan(-10);
  expect(pinned[0].sectionBottom).toBeGreaterThan(40);
  await shoot(page, page.locator("[data-workbench]"), "4-sticky-heading-mid-scroll.png");

  /*
    键盘：焦点回到列表上，↓ 一路走到底，最后那一行整个在可视区里；再 ↑ 往回走十步，那一行也在可视区里，而且没被吸在顶上的
    那个抬头盖住（`scroll-mt`）。
  */
  const listbox = history.getByRole("listbox");
  await listbox.focus();
  const total = await listbox.getByRole("option").count();
  for (let step = 0; step < total; step += 1) await page.keyboard.press("ArrowDown");
  const last = listbox.getByRole("option").last();
  await expect(last).toHaveAttribute("aria-selected", "true");
  await expect(last).toContainText("开书");
  for (let step = 0; step < 10; step += 1) await page.keyboard.press("ArrowUp");
  const selected = history.locator("[role='option'][aria-selected='true']");
  const placement = await selected.evaluate((option) => {
    const scrollerBox = option.closest("[data-history-scroll]")?.getBoundingClientRect();
    const box = option.getBoundingClientRect();
    const covering = [...document.querySelectorAll<HTMLElement>("[data-day-heading]")]
      .map((heading) => heading.getBoundingClientRect())
      .filter((heading) => scrollerBox !== undefined && Math.abs(heading.top - scrollerBox.top) < 1);
    return {
      inside: scrollerBox !== undefined && box.top >= scrollerBox.top - 1 && box.bottom <= scrollerBox.bottom + 1,
      belowPinned: covering.every((heading) => box.top >= heading.bottom - 1),
    };
  });
  expect(placement).toEqual({ inside: true, belowPinned: true });

  // 筛选「手动保存」：只剩手动的（「当前」照旧在第一行）。
  await history.getByRole("group", { name: "筛选" }).getByRole("button", { name: "手动保存" }).click();
  const manualRows = listbox.getByRole("option");
  await expect(manualRows).toHaveCount(1 + 7);
  const texts = await manualRows.allTextContents();
  expect(texts[0]).toContain("当前");
  for (const text of texts.slice(1)) expect(text).toContain("手动");
});

/*
  ~~「700 宽单栏：点一行进详情、「←」回列表；键盘回车进详情、Esc 一层一层收」~~——那是弹框的本事（窗口窄了框自己换成单栏）。历史 11-15 起是一页（作者「和其它
  按钮层次一样，不要modal了」）：没有单栏 / 两栏，没有「回到列表」，Esc 不关页面（换页走图标栏）。留下的本事：窄一些的窗口（1280）列表那一截和详情都在、
  不挤；键盘在列表上 ↓ / ↑ 走、详情跟着换；Esc 不把作者从历史页上踢走。
*/
test("1280 宽：列表那一截和详情都在；列表上 ↓ 选下一行、详情跟着换；Esc 不离开历史页", async ({ page, world }) => {
  const now = historyNow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWithHistory(page, world, seedSeveralDays(now).slice(0, 6), now);
  const history = await openFromMenu(page);
  await expect(history.getByRole("option", { name: /改结局之前/ })).toBeVisible();
  const listPane = page.locator("[data-history-pane='list']") /* 列表栏那一截本身（`historyArea` 的一个根，往里找找不到它自己） */;
  const detailPane = history.locator("[data-history-pane='detail']");
  await expect(listPane).toBeVisible();
  await expect(detailPane).toBeVisible();
  const [listBox, detailBox] = [await listPane.boundingBox(), await detailPane.boundingBox()];
  if (listBox === null || detailBox === null) throw new Error("列表那一截或详情没画出来");
  expect(detailBox.x).toBeGreaterThanOrEqual(listBox.x + listBox.width - 1);
  expect(detailBox.width).toBeGreaterThan(360);
  await shoot(page, page.locator("[data-workbench]"), "2a-1280-list-detail.png");

  // 点一行：详情换成它。焦点在列表上，↓ 选下一行，详情跟着换。
  await history.getByRole("option", { name: /改结局之前/ }).click();
  await expect(detailPane.getByRole("heading", { name: "改结局之前" })).toBeVisible();
  const listbox = history.getByRole("listbox");
  await listbox.focus();
  await page.keyboard.press("ArrowDown");
  const selected = history.locator("[role='option'][aria-selected='true']");
  const title = ((await selected.locator("[data-row-title]").textContent()) ?? "").trim();
  expect(title).not.toBe("改结局之前");
  await expect(detailPane.getByRole("heading", { name: title })).toBeVisible();
  await shoot(page, page.locator("[data-workbench]"), "2b-1280-keyboard.png");

  // Esc：没有框要收，历史页还在、选中不变。
  await page.keyboard.press("Escape");
  await expect(historyPage(page)).toBeVisible();
  await expect(selected.locator("[data-row-title]")).toHaveText(title);
});
