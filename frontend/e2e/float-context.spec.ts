import { mkdir } from "node:fs/promises";
import path, { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { floatLayoutKey } from "../src/floatLayout";
import { disposeAllWorlds, startGatedWorld, type World } from "./lib/world";
import { openFloatList } from "./lib/floatList";

/**
 * 浮窗里开着的卡进协作上下文（F5，设计 `docs/float-cards-design.md` §7、§12），在真浏览器里走一遍：
 *
 * 两个浮窗——一个开着、当前页是设定卡「程录事」；一个**最小化着**、当前页是第 3 章「青绫纸」。主界面停在第 1 章（此刻「入司夜」），
 * 这两张卡自动那一半都不带（程录事此刻还没登场、第 3 章在后面）。于是：
 *
 * 1. 右侧「上下文」里两行都带「浮窗」小签；
 * 2. 发一句话，请求体（`POST /api/agent/chat` 的 `forwardedProps.contextText`）里有那两段**全文**；
 * 3. 取消勾选第 3 章那一行，下一句不带它（程录事照旧带着）。
 *
 * **只听不拦**（README 四件不许做的事第 1 条）：`page.waitForRequest` 等那一次请求、读它的请求体，同 `selection-regression.spec.ts`。
 * 布局直接写进这本书那一格 localStorage 再刷新（刷新之后窗口一律最小化，从列表点开一个）——开卡那几步是 F1 / F2 的事，这里问的是
 * 「开着的卡进不进上下文」。
 *
 * 截图放 `.tmp/cards-f5/`：带「浮窗」小签的那几行（章、设定卡）；过了 3 万字的那一句提醒，和那一章那一行。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/cards-f5");

let world: World;

test.beforeAll(async () => {
  world = await startGatedWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

type WorkJson = {
  chapters: { id: string; title: string; text: string }[];
  concepts: { id: string; title: string; description: string; snapshots: Record<string, string> }[];
};

function floatWindow(id: string, left: number, card: { kind: string; id: string }, title: string) {
  return {
    id,
    left,
    top: 80,
    width: 420,
    height: 520,
    tabs: [{ id: `${id}-tab`, card, title }],
    activeTabId: `${id}-tab`,
    opacity: 1,
    minimized: false,
  };
}

async function seedFloats(page: Page, windows: unknown[]) {
  const key = floatLayoutKey(path.basename(world.packagePath));
  await page.evaluate(([one, value]) => window.localStorage.setItem(one, value), [key, JSON.stringify({ v: 2, windows })]);
  await page.reload();
}


/** 从浮窗列表点开一个（刷新之后都是最小化的）。 */
async function openFromList(page: Page, windowId: string) {
  await (await openFloatList(page)).locator(`[data-float-row="${windowId}"] [data-float-row-main]`).click();
  await expect(page.locator(`[data-float-window="${windowId}"]`)).toBeVisible();
}

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const contextCard = (page: Page) => page.getByRole("region", { name: "上下文" });
const rowOf = (page: Page, id: string): Locator => contextCard(page).locator(`[data-context-entry="${id}"]`);

/**
 * 进到正在说的那一条（「上下文」卡只挂在那里，同 jsdom 那边的 `enterLiveThread`）：开页停在「历史」目录，还没有一条对话时点目录
 * 抬头上那颗「＋ 新对话」；已经有了就点标「当前」的那一行。点的都是屏幕上真有的按钮。
 */
async function enterLiveThread(page: Page) {
  if (await contextCard(page).isVisible()) return;
  const current = sidebar(page).locator('[data-collab-scroll="index"] button[aria-current="true"]');
  if ((await current.count()) > 0) await current.first().click();
  // 正在说的那一条抬头上也有一颗同名的，看目录时它连同那一片一起 `hidden`：只点看得见的那一颗（目录抬头上的）。
  else await sidebar(page).getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  await expect(contextCard(page)).toBeVisible();
}

async function openContextCard(page: Page) {
  await enterLiveThread(page);
  const toggle = contextCard(page).getByRole("button", { name: /^上下文/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

async function send(page: Page, text: string): Promise<string> {
  const request = page.waitForRequest((item) => item.url().includes("/api/agent/chat") && item.method() === "POST");
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送" }).click();
  const body = JSON.parse((await request).postData() ?? "{}") as { forwardedProps?: { contextText?: string } };
  return body.forwardedProps?.contextText ?? "";
}

test("浮窗里开着的设定卡、最小化窗口里的一章：两行带「浮窗」小签；发一句，请求体里有两段全文；取消勾选那一章，下一句不带它", async ({
  page,
}) => {
  const work = (await (await page.request.get(`${world.backendBase}/work`)).json()) as WorkJson;
  const chapter = work.chapters.find((one) => one.id === "c3")!;
  const cheng = work.concepts.find((one) => one.id === "k5")!;
  expect(chapter.text.split("\n").filter((line) => line.trim() !== "").length).toBeGreaterThan(1);

  await page.goto(world.baseURL);
  await seedFloats(page, [
    floatWindow("wa-setting", 300, { kind: "concept", id: "k5" }, cheng.title),
    { ...floatWindow("wb-chapter", 760, { kind: "chapter", id: "c3" }, "第3章 青绫纸"), minimized: true },
  ]);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  // 主界面停在第 1 章（此刻「入司夜」：程录事还没登场、第 3 章在后面——两张卡自动那一半都不带）。
  await page.getByRole("complementary").first().getByText("入司", { exact: true }).first().click();
  await openFromList(page, "wa-setting");
  await expect(page.locator('[data-float-window="wb-chapter"]')).toBeHidden();

  await openContextCard(page);
  for (const id of ["card:k5", "text:c3"]) {
    await expect(rowOf(page, id)).toHaveCount(1);
    await expect(rowOf(page, id).locator("[data-context-float]")).toBeVisible();
    await expect(rowOf(page, id).locator("[data-context-float]")).toContainText("来自浮窗");
    await expect(rowOf(page, id).getByRole("checkbox")).toBeChecked();
    // 没有 ×：要拿掉就关掉那个标签页。
    await expect(rowOf(page, id).getByRole("button", { name: /^移除/ })).toHaveCount(0);
  }
  await rowOf(page, "text:c3").scrollIntoViewIfNeeded();
  await sidebar(page).screenshot({ path: resolve(SHOTS, "1a-float-row-chapter.png") });
  await rowOf(page, "card:k5").scrollIntoViewIfNeeded();
  await sidebar(page).screenshot({ path: resolve(SHOTS, "1b-float-row-setting.png") });

  // —— 发一句：两段全文都在请求体里。——
  // 章正文送出去时每段行首带段号（`[N] `，单子 order-be-paragraph-markers）：逐段带号比，整章原文不再原样出现。切段照「一个换行一段、
  // 空行和只有空格制表符的行算分隔」，这里另写一份、不借产品的 `numberedText`。
  const numbered = chapter.text
    .split(/\n(?:[\t ]*\n)*/)
    .filter((one) => one !== "")
    .map((one, index) => `[${index + 1}] ${one}`);
  expect(numbered.length).toBeGreaterThan(1);
  const first = await send(page, "这两张参考卡你都看到了吗？");
  for (const line of numbered) expect(first).toContain(line);
  expect(first).toContain(`k5 · ${cheng.title}`);
  expect(first).toContain(cheng.description);

  // 让这一轮跑完（gated 模型停在第一条提议之后，放行才收尾），再发下一句。
  await world.waitForGate!();
  world.releaseGate!();
  await expect(page.getByText("两条提议都已完成。").first()).toBeVisible({ timeout: 30_000 });

  // —— 取消勾选第 3 章那一行：它还在、不勾了，下一句不带它；程录事照旧带着。——
  await openContextCard(page);
  await rowOf(page, "text:c3").getByRole("checkbox").uncheck();
  await expect(rowOf(page, "text:c3").getByRole("checkbox")).not.toBeChecked();
  await expect(rowOf(page, "text:c3").locator("[data-context-float]")).toBeVisible();
  const second = await send(page, "那就只看程录事。");
  for (const line of numbered) expect(second).not.toContain(line);
  expect(second).not.toContain("c3 · 第3章 青绫纸");
  expect(second).toContain(cheng.description);
});

test("截图：浮窗开着的一章超过 3 万字，「上下文」抬头下面提醒一句", async ({ page }) => {
  // 样例书里没有那么长的章：开页之前用真的写入端点把第 4 章「南市」（空章，在当前章后面、自动那一半不带）写成三万多字。
  // 不拦网络：这是一笔真写进这份临时包里的正文，同作者打进去的一样。
  const long = Array.from({ length: 31 }, (_, index) => `南市第${index + 1}段。` + "巡".repeat(1000)).join("\n");
  const put = await page.request.put(`${world.backendBase}/chapters/c4/text`, { data: { text: long } });
  expect(put.ok()).toBe(true);

  await page.goto(world.baseURL);
  await seedFloats(page, [floatWindow("wc-long", 300, { kind: "chapter", id: "c4" }, "第4章 南市")]);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByRole("complementary").first().getByText("入司", { exact: true }).first().click();

  // 窗口还最小化着：它照样算，提醒已经在了。
  await enterLiveThread(page);
  const warning = contextCard(page).locator("[data-context-long]");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText(/上下文约 3\.\d 万字，有点长/);
  await openFromList(page, "wc-long");
  await openContextCard(page);
  await expect(rowOf(page, "text:c4").locator("[data-context-float]")).toBeVisible();
  await rowOf(page, "text:c4").scrollIntoViewIfNeeded();
  await sidebar(page).screenshot({ path: resolve(SHOTS, "2b-long-row.png") });
  await warning.scrollIntoViewIfNeeded();
  await sidebar(page).screenshot({ path: resolve(SHOTS, "2a-long-warning.png") });

  // 取消勾选那一章：勾着的回到三万字以下，提醒跟着没了。
  await rowOf(page, "text:c4").getByRole("checkbox").uncheck();
  await expect(warning).toHaveCount(0);
});
