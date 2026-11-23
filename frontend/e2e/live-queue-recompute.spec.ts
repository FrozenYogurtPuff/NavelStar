import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startReviseWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";
import { allProposalSectionsOpen, openCapsule } from "./lib/proposalBar";

/**
 * live 的队列随时重算（作者 10-12：「每一轮对话结束、生成了新的条目，以及每次一点击接受/拒绝导致旧的条目失效等等后，就重新计算live mode
 * 现在队列中的条目数量，最近一轮已经确认接受/拒绝的仍然保留，此前所有轮次接受/拒绝的从队列（胶囊数字以及清单）中移除，所有已作废的移除」）。
 *
 * 真后端、真浏览器，不拦网络。后端是每一轮都提议的确定模型（`startReviseWorld`，`backend/e2e_fixture.py` 的 `_revise_model`：话里用「」
 * 点到第 3 章哪几句，就给那几句各提一条；同一句再提一次，改成的字带「（第 n 版）」）：
 * - 第 1 轮点两句 → A「被潮气浸透一角」、B「浆色也对不上」流过来，live 自己进预览；采纳 A——它是最近一轮的，留在队里（2 处）。
 * - 第 2 轮点「浆色也对不上」「南市方向有火光」→ B2（同一句的第 2 版：后端同一组，但不是「继续抽卡」改出来的，不并进 B 那一格）、C
 *   流过来。生成完：A（第 1 轮处理过）不在了，B 还待处理留着 → 胶囊「n/3」、拖动条 3 格、清单 3 行、各档的数「待处理 3」。
 * - 采纳 B2：B 跟着作废、拿掉 → 胶囊、清单、各档的数同一拍变成 2 处（页面里挂一个 MutationObserver，每一次 DOM 变动都记一笔，三样
 *   从头到尾没有一笔对不上）。
 *
 * 截图 `.tmp/fe-live-queue-recompute/`。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startReviseWorld();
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-live-queue-recompute");

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const panel = (page: Page): Locator => page.getByRole("region", { name: "提议列表" });
const head = (page: Page): Locator => page.getByRole("group", { name: "审阅提议导航" });
const count = (page: Page): Locator => head(page).locator("[data-live-count]");
const deckButton = (page: Page, name: string): Locator => head(page).getByRole("button", { name, exact: true });

/** 各档的数那一行。 */
async function countsOf(page: Page): Promise<string> {
  return ((await panel(page).locator("[data-live-panel-counts]").textContent()) ?? "").trim();
}

/**
 * 清单上每一行是哪一条：按行上的条目 id 问后端那一条（`GET /change-items/{id}`），看它**改成的字**（`payload`）认（B2 先认——它的字以 B
 * 的字开头）。~~看侧栏里那张卡上的字~~：第 1 轮那两条同类、合成一叠折着，卡没画出来就读不到。~~整条找字~~：`base` 里带着那一段原文，
 * A 采纳之后 C 的原文里就有 A 改成的字。
 */
async function labelsOf(page: Page, baseURL: string): Promise<string[]> {
  const ids = await panel(page)
    .locator("[data-live-queue-row]")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-live-queue-row") ?? ""));
  const labels: string[] = [];
  for (const id of ids) {
    const response = await page.request.get(`${baseURL}/api/change-items/${encodeURIComponent(id)}`);
    const text = JSON.stringify(((await response.json()) as { payload?: unknown }).payload ?? null);
    labels.push(
      text.includes("（第 2 版）")
        ? "B2"
        : text.includes("被雨气浸透了半边")
          ? "A"
          : text.includes("浆色怎么也仿不出来")
            ? "B"
            : text.includes("南边坊里有火光")
              ? "C"
              : `?${id}`,
    );
  }
  return labels;
}

/** 拖动条有几格（要指到计数上才出来）。整段重试到读得到为止：指上去那一下可能正赶上抬头重画。 */
async function scrubCells(page: Page): Promise<number> {
  let cells = -1;
  await expect(async () => {
    await count(page).hover();
    const track = page.locator("[data-live-scrubber-track]");
    await expect(track).toBeVisible({ timeout: 2_000 });
    cells = Number(await track.getAttribute("aria-valuemax"));
    await page.mouse.move(2, 2);
    await expect(page.locator("[data-live-scrubber]")).toBeHidden({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  return cells;
}

/** 发一句，等这一轮回完：模型收尾那一句出来到第 `rounds` 次（`.first()` 会被上一轮那一句先满足）。 */
async function say(page: Page, words: string, rounds: number) {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(words);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(rounds, { timeout: 30_000 });
}

/**
 * 光标挪到第 `at` 处（从 1 数），等批阅那一组按得下去。整段重试到站稳为止：一轮回完时 live 会自己跳回第一条待处理的（`roundEnd`），
 * 那一跳可能晚于「回答出来了」那一刻（同 `live-versions-tally.spec.ts`）。
 */
async function goTo(page: Page, at: number, total: number) {
  await expect(async () => {
    for (let guard = 0; guard < total * 2; guard += 1) {
      const [now] = ((await count(page).textContent()) ?? "").trim().split("/").map(Number);
      if (now === at) break;
      await head(page).getByRole("button", { name: now < at ? "下一处" : "上一处" }).click();
    }
    await expect(count(page)).toHaveText(`${at}/${total}`, { timeout: 1_000 });
    await expect(deckButton(page, "应用")).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

type Frame = { count: string; rows: number; counts: string };

/** 每一次 DOM 变动都记一笔「胶囊上的数、清单几行、各档的数」（`__liveFrames`）。 */
async function recordFrames(page: Page) {
  await page.evaluate(() => {
    const store = window as unknown as { __liveFrames: Frame[]; __liveFramesStop: () => void };
    store.__liveFrames = [];
    const sample = () => {
      const panelNode = document.querySelector('[aria-label="提议列表"]');
      store.__liveFrames.push({
        count: (document.querySelector("[data-live-count]")?.textContent ?? "").trim(),
        rows: panelNode?.querySelectorAll("[data-live-queue-row]").length ?? -1,
        counts: (panelNode?.querySelector("[data-live-panel-counts]")?.textContent ?? "").trim(),
      });
    };
    const observer = new MutationObserver(sample);
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    store.__liveFramesStop = () => observer.disconnect();
    sample();
  });
}

async function stopFrames(page: Page): Promise<Frame[]> {
  return page.evaluate(() => {
    const store = window as unknown as { __liveFrames: Frame[]; __liveFramesStop: () => void };
    store.__liveFramesStop();
    return store.__liveFrames;
  });
}

/** 一笔里三样对不对得上：胶囊上的总数（「n/M」或「共 M 处」）、清单行数、各档的数加起来。 */
function totals(frame: Frame): { capsule: number; rows: number; tally: number } {
  const capsule = Number(/\/(\d+)$/.exec(frame.count)?.[1] ?? /共 (\d+) 处/.exec(frame.count)?.[1] ?? Number.NaN);
  const tally = (frame.counts.match(/\d+/g) ?? []).map(Number).reduce((sum, one) => sum + one, 0);
  return { capsule, rows: frame.rows, tally };
}

test("两轮：第 1 轮采纳的那一条到第 2 轮就不在队里；第 2 轮采纳新那一版、旧的作废 → 胶囊、拖动条、清单、各档的数同一拍少一处", async ({
  page,
  world,
}) => {
  test.setTimeout(120_000);
  // 问的是行本身，不是分段：各段先都开着（作者 11-21 起按状态分段、缺省只开待处理，单子 order-proposal-sections；`allProposalSectionsOpen`）。
  await allProposalSectionsOpen(page);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();

  // —— 第 1 轮：A、B 两条，采纳 A ——
  await say(page, "改「被潮气浸透一角」「浆色也对不上」", 1);
  const enter = panel(page).page().getByRole("button", { name: "进入审阅提议" });
  if (await enter.isVisible()) await enter.click();
  // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
  await openCapsule(page);
  await expect(count(page)).toHaveText(/^\d\/2$/, { timeout: 30_000 });
  await expect.poll(() => labelsOf(page, world.baseURL), { timeout: 15_000 }).toEqual(["A", "B"]);
  await goTo(page, 1, 2);
  await deckButton(page, "应用").click();
  await expect.poll(() => countsOf(page), { timeout: 15_000 }).toBe("待处理 1 · 已采纳 1 · 已拒绝 0 · 失败 0");
  // A 是最近一轮的：采纳之后照旧在队里、照旧数在 2 处里。
  await expect(count(page)).toHaveText(/^\d\/2$/);
  expect(await labelsOf(page, world.baseURL)).toEqual(["A", "B"]);

  // —— 第 2 轮：B2（同一句第 2 版，各占一格）、C 流过来 ——
  await say(page, "再改「浆色也对不上」「南市方向有火光」", 2);
  // 生成完：A（第 1 轮处理过）不在了；B 还待处理，留着。四样都是 3。
  await expect.poll(() => labelsOf(page, world.baseURL), { timeout: 15_000 }).toEqual(["B", "B2", "C"]);
  await expect(count(page)).toHaveText(/^\d\/3$/);
  expect(await countsOf(page)).toBe("待处理 3 · 已采纳 0 · 已拒绝 0 · 失败 0");
  await expect(panel(page).locator("[data-live-queue-row]")).toHaveCount(3);
  expect(await scrubCells(page)).toBe(3);
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await panel(page).screenshot({ path: resolve(SHOTS, "round-2-generated.png"), animations: "disabled" });

  // —— 第 2 轮里采纳 B2：B 作废、拿掉 ——
  await goTo(page, 2, 3);
  await recordFrames(page);
  await deckButton(page, "应用").click();
  await expect.poll(() => countsOf(page), { timeout: 15_000 }).toBe("待处理 1 · 已采纳 1 · 已拒绝 0 · 失败 0");
  await expect(count(page)).toHaveText(/^\d\/2$/);
  // 稍等一拍再收：落定之后面板还会再读一遍、再报一遍，那几笔也要对得上。
  await page.waitForTimeout(1_000);
  const frames = await stopFrames(page);
  expect(await labelsOf(page, world.baseURL)).toEqual(["B2", "C"]);
  await expect(panel(page).locator("[data-live-queue-row]")).toHaveCount(2);
  expect(await scrubCells(page)).toBe(2);
  await panel(page).screenshot({ path: resolve(SHOTS, "round-2-B2-adopted.png"), animations: "disabled" });

  // 同一拍：每一笔里胶囊上的总数、清单行数、各档的数加起来都是同一个数；从 3 走到 2，中间没有一笔是对不上的。
  const seen = frames.map(totals);
  expect(seen.length).toBeGreaterThan(1);
  for (const one of seen) {
    expect(one.rows).toBe(one.capsule);
    expect(one.tally).toBe(one.capsule);
  }
  expect(seen[0].capsule).toBe(3);
  expect(seen[seen.length - 1].capsule).toBe(2);
});
