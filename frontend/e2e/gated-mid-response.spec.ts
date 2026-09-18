import { expect, test as base } from "@playwright/test";

import { startGatedWorld, type World } from "./lib/world";

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startGatedWorld();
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

test("回答到一半换页，放行后第二条提议仍在同一轮", async ({ page, world }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "创作" }).click();
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  await composer.fill("请分两步处理这一段");
  await page.getByRole("button", { name: "发送" }).click();

  await world.waitForGate!();
  await page.getByRole("button", { name: "世界观" }).click();
  await expect(page.getByRole("button", { name: "世界观" })).toBeVisible();
  world.releaseGate!();

  await expect.poll(async () => {
    const response = await page.request.get(`${world.baseURL}/api/change-items?threadId=chapter%3Ac1`);
    if (!response.ok()) return [];
    const items = await response.json() as Array<{ payload?: { description?: string } }>;
    return items.map((item) => item.payload?.description);
  }, { timeout: 30_000 }).toEqual([
    "闸前的第一条提议。", "放行后的第二条提议。",
  ]);

  await page.getByRole("button", { name: "创作" }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  const thread = sidebar.getByRole("button", { name: /当前/ });
  await expect(thread).toBeVisible();
  await thread.click();

  await expect(page.getByText("闸前的第一条提议。", { exact: true })).toBeVisible();
  await expect(page.getByText("放行后的第二条提议。", { exact: true })).toBeVisible();

  const summariesResponse = await page.request.get(`${world.baseURL}/api/agent/threads`);
  expect(summariesResponse.ok()).toBe(true);
  const summaries = await summariesResponse.json() as Array<{ threadId: string }>;
  const details = await Promise.all(summaries.map(async ({ threadId }) => {
    const response = await page.request.get(`${world.baseURL}/api/agent/threads/${encodeURIComponent(threadId)}`);
    return response.ok() ? await response.json() as { rounds?: Array<{ toolCalls?: Array<{ name: string }> }> } : null;
  }));
  const round = details.flatMap((thread) => thread?.rounds ?? [])
    .find((candidate) => (candidate.toolCalls ?? []).length === 2);
  expect(round?.toolCalls?.map((call) => call.name)).toEqual([
    "propose_description_change",
    "propose_description_change",
  ]);
});
