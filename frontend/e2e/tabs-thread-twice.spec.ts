import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";

/*
  同一条协作对话开两份（作者 11-20 定「能开两份，在答时另一边等着」，单子 order-1119-layout-text「D 第 4 条定了」）。真浏览器、真后端、假服务商（`hold` 让回话停在闸上 =
  「正在回答」）。

  - 同一条对话左右各一份：左组主页点那一条、它在右组开着 → 直接切到右组那一份（作者 11-21「补 2」，~~弹小列表 →「新建页面」这个主页就地变成那一条~~）；两份照标签记录摆。
  - 左边发 → 右边框上写「正在另一个标签里回答」、发送键按不下去、没有停止键 → 放闸答完 → 右边自动刷新出完整回答、又能发。
  - 右边再发 → 左边等着、发不了；关掉正在答的右边 → 那一轮在后台答完（照 dual-run 的规矩，左边接回那一份），左边出完整回答。后端那一条三轮都在、各答完。
  截图 `.tmp/tabs-multi/4-同一条对话两份-另一边等着.png`。
*/

const MODELS = ["model-a"];
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/tabs-multi");
const ANSWER = "收到（model-a）。";
const WAITING = "正在另一个标签里回答";

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(MODELS);
    try {
      await use(provider);
    } finally {
      await provider.close();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
test.use({ viewport: { width: 1440, height: 900 } });

type Side = "left" | "right";
const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const composer = (page: Page, side: Side): Locator => group(page, side).getByRole("textbox", { name: "对这一章说点什么" });
const sendButton = (page: Page, side: Side): Locator => group(page, side).getByRole("button", { name: "发送", exact: true });
const stopButton = (page: Page, side: Side): Locator => group(page, side).getByRole("button", { name: "停止回复" });
const waitingNote = (page: Page, side: Side): Locator => group(page, side).locator("[data-answered-elsewhere]");
const threadIn = (page: Page, side: Side): Locator => group(page, side).getByTestId("collab-thread");

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function useFakeModel(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

type Listed = { threadId: string; firstMessage: string | null };
type Stored = { rounds: { userMessage: string; assistantText: string | null }[] };
async function threadIdOf(world: World, first: string): Promise<string | null> {
  const listed = (await api(world, "GET", "/agent/threads")) as Listed[];
  return listed.find((one) => one.firstMessage === first)?.threadId ?? null;
}
async function storedRounds(world: World, threadId: string): Promise<{ question: string; answer: string | null }[]> {
  const stored = (await api(world, "GET", `/agent/threads/${encodeURIComponent(threadId)}`)) as Stored;
  return stored.rounds.map((round) => ({ question: round.userMessage, answer: round.assistantText }));
}

const Q1 = "第一句：开头是不是太慢了？";
const Q2 = "第二句：那就压掉一段";
const Q3 = "第三句：结尾再收一下";

test("同一条对话左右各一份：一边在答，另一边写「正在另一个标签里回答」、发不了、没有停止键，答完自动刷新出完整回答；关掉正在答的那一边，那一轮照样答完、另一边出完整回答", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await useFakeModel(world, provider);
  await page.goto("/");
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();

  // —— 右组的协作主页发第一句：建起一条对话（不压闸，答完）——
  await composer(page, "right").fill(Q1);
  await sendButton(page, "right").click();
  await expect(group(page, "right").getByRole("tab", { name: Q1, exact: true })).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect(threadIn(page, "right").getByText(ANSWER, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => threadIdOf(world, Q1), { timeout: 30_000 }).not.toBeNull();
  const threadId = (await threadIdOf(world, Q1))!;

  /*
    —— 左组也开一份这一条（同一条对话开两份）——
    ~~左组开一个协作主页、点这一条：它在右组开着，弹小列表；「新建页面」——这个主页就地变成这一条~~：作者 11-21 起点到已经开着的直接切过去（单子 order-copies-active「补 2」），
    主页点它就切到右组那一份（先认这一下：不弹、左组那个主页不变），界面上点不出第二份了。两份照标签记录摆（同刷新以后摆回来的那样）：作者 11-20 定的「能开两份，在答时
    另一边等着」那一套照旧要守。~~`railItem(page, "协作")` 开主页~~：作者 11-21 起点图标栏「协作」开着就切到最近用过的那一份（单子「补」），左组主页用 [+] 开。
  */
  await page.getByRole("tab", { name: /青绫纸/ }).click();
  await page.locator('[data-tab-new="left"]').click();
  await page.locator('[data-tab-new-menu="left"]').getByRole("menuitem", { name: "协作", exact: true }).click();
  const row = group(page, "left").locator(`[data-thread-row="${threadId}"] > button`).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(group(page, "right").getByRole("tab", { name: Q1, exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-open-copy]"), "点到已经开着的不该弹出开着的那几行").toHaveCount(0);
  await expect(group(page, "left").getByRole("tab", { name: Q1, exact: true })).toHaveCount(0);
  await page.addInitScript(
    ({ threadId: id, label }) => {
      if (window.sessionStorage.getItem("tabs-thread-twice-seeded") !== null) return;
      window.sessionStorage.setItem("tabs-thread-twice-seeded", "1");
      const key = Object.keys(window.localStorage).find((one) => one.startsWith("navelstar.tabs.v1:"));
      if (key === undefined) return;
      const stored = JSON.parse(window.localStorage.getItem(key) ?? "{}") as { tabs: { left: { tabs: unknown[]; active: string | null; minimized: boolean }; focus: string } };
      stored.tabs.left.tabs.push({ id: "tdup", kind: "collab", target: `thread:${id}`, label });
      stored.tabs.left.active = "tdup";
      stored.tabs.left.minimized = false;
      stored.tabs.focus = "left";
      window.localStorage.setItem(key, JSON.stringify(stored));
    },
    { threadId, label: Q1 },
  );
  await page.reload();
  await expect(group(page, "left").getByRole("tab", { name: Q1, exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(group(page, "right").getByRole("tab", { name: Q1, exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(threadIn(page, "left").getByText(ANSWER, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(waitingNote(page, "left")).toHaveCount(0);
  await expect(waitingNote(page, "right")).toHaveCount(0);

  // —— 左边发（压闸 = 正在回答）：右边写原因、发送键灰着（框里打了字也按不下去）、没有停止键 ——
  provider.hold();
  await composer(page, "left").fill(Q2);
  await sendButton(page, "left").click();
  await expect(stopButton(page, "left")).toBeVisible({ timeout: 30_000 });
  await expect(waitingNote(page, "right")).toBeVisible();
  await expect(waitingNote(page, "right")).toContainText(WAITING);
  await composer(page, "right").fill("右边想插一句");
  await expect(sendButton(page, "right")).toBeDisabled();
  await expect(stopButton(page, "right")).toHaveCount(0);
  // 「压缩」也灰着（压这一条要等那一轮答完）。
  await expect(group(page, "right").locator('[data-compress="header"]')).toBeDisabled();
  await expect(waitingNote(page, "left")).toHaveCount(0);
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "4-同一条对话两份-另一边等着.png"), animations: "disabled" });

  // —— 放闸：左边答完；右边自动刷新出第二轮完整回答、不再写等着、框里那半句还在、又能发 ——
  provider.release();
  await expect.poll(() => storedRounds(world, threadId), { timeout: 30_000 }).toEqual([
    { question: Q1, answer: ANSWER },
    { question: Q2, answer: ANSWER },
  ]);
  await expect(threadIn(page, "right").getByText(Q2)).toBeVisible({ timeout: 30_000 });
  await expect(threadIn(page, "right").getByText(ANSWER, { exact: true })).toHaveCount(2);
  await expect(waitingNote(page, "right")).toHaveCount(0);
  await expect(composer(page, "right")).toHaveValue("右边想插一句");
  await expect(sendButton(page, "right")).toBeEnabled();
  await expect(group(page, "right").locator('[data-compress="header"]')).toBeEnabled();

  // —— 右边发（压闸）：左边等着、发不了 ——
  provider.hold();
  await composer(page, "right").fill(Q3);
  await sendButton(page, "right").click();
  await expect(stopButton(page, "right")).toBeVisible({ timeout: 30_000 });
  await expect(waitingNote(page, "left")).toBeVisible();
  await composer(page, "left").fill("左边想插一句");
  await expect(sendButton(page, "left")).toBeDisabled();

  // —— 关掉正在答的右边那个标签：那一轮在后台接着答（dual-run 的规矩），放闸以后后端三轮都答完、左边出完整回答、又能发 ——
  await group(page, "right").getByRole("button", { name: `关闭「${Q1}」`, exact: true }).click();
  await expect(group(page, "right").getByRole("tab", { name: Q1, exact: true })).toHaveCount(0);
  provider.release();
  await expect.poll(() => storedRounds(world, threadId), { timeout: 30_000 }).toEqual([
    { question: Q1, answer: ANSWER },
    { question: Q2, answer: ANSWER },
    { question: Q3, answer: ANSWER },
  ]);
  await expect(threadIn(page, "left").getByText(Q3)).toBeVisible({ timeout: 30_000 });
  await expect(threadIn(page, "left").getByText(ANSWER, { exact: true })).toHaveCount(3, { timeout: 30_000 });
  await expect(waitingNote(page, "left")).toHaveCount(0);
  await expect(sendButton(page, "left")).toBeEnabled();
});
