import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { readSettingsFile } from "./lib/settingsFile";
import type { World } from "./lib/world";

/**
 * 设置 → 模型 → 一档里每个模型「能接多长」（EXP-BATCH13 单 33 第一步，作者 11-10 批；合同 `contracts/long-chat-1.json`）。
 *
 * 单子的判据：改了存得下、刷新还在。真后端：数和来历是后端按内置的表 / 128k / 作者填的算的（`context_length.effective_context_window`），
 * 存进这一套世界临时目录里的全局设置文件（`world.configHome`，**不碰作者的真设置**）。不起模型、不敲服务商：这一档的地址是一个没人听的端口，
 * 「能接多长」这一条路用不着它。
 *
 * 截图放 `.tmp/model-context-window/`：设置里那一节（改之后：你填的 + 内置的表 + 不认得按 128k）、这一档整块详情（看放在哪）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/model-context-window");

/** 内置的表认得的一个（`backend/context_length.py` 的 `deepseek-` 那一行）、表里没有的一个、再一个留给作者填。 */
const KNOWN = "deepseek-v4-flash";
const UNKNOWN = "e2e-local-model";
const TUNED = "e2e-tuned-model";

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

/** 作品菜单 →「项目设置」→ 左边「模型」→ 点「桩」那一档。 */
async function openProfile(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "模型", exact: true }).click();
  await settings.getByRole("radio", { name: "桩", exact: true }).click();
  const detail = settings.getByRole("region", { name: "档案「桩」", exact: true });
  await expect(detail).toBeVisible();
  return detail;
}

const authoredOnDisk = (world: World) =>
  ((readSettingsFile(world) as { profiles?: { id: string; contextWindows?: Record<string, number> }[] } | null)?.profiles ?? []).find(
    (one) => one.id === "p1",
  )?.contextWindows ?? {};

test("每个模型能接多长：内置的表 / 不认得按 128k 照后端写；改一个存下、写进全局设置；刷新再打开还在；用回默认回到 128k", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 1300 });
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1",
    name: "桩",
    baseUrl: "http://127.0.0.1:9/v1",
    keyless: true,
    apiKey: null,
    enabledModels: [KNOWN, UNKNOWN, TUNED],
  });
  await page.goto("/");
  let detail = await openProfile(page);
  const row = (model: string) => detail.locator(`[data-context-window="${model}"]`);

  await expect(row(KNOWN)).toContainText("128k token");
  await expect(row(KNOWN)).toContainText("按内置的表");
  await expect(row(UNKNOWN)).toContainText("128k token");
  await expect(row(UNKNOWN)).toContainText("不认得这个模型，先按 128k 算");

  // 改：填 200（千 token）存下 → 那一行是「200k token · 你填的」，全局设置里记的是 200000。
  await row(TUNED).getByRole("button", { name: `改「${TUNED}」能接多长` }).click();
  await row(TUNED).getByRole("textbox", { name: `「${TUNED}」能接多长（千 token）` }).fill("200");
  await row(TUNED).getByRole("button", { name: "存", exact: true }).click();
  await expect(row(TUNED)).toContainText("200k token");
  await expect(row(TUNED)).toContainText("你填的");
  await expect.poll(() => authoredOnDisk(world)).toEqual({ [TUNED]: 200000 });
  await page.mouse.move(5, 5);
  mkdirSync(SHOTS, { recursive: true });
  await detail.locator("[data-context-windows]").screenshot({ path: resolve(SHOTS, "1-settings-row.png"), animations: "disabled" });
  // 放在哪：这一档的整块详情（勾模型那一块底下、「保存」上面）。
  await detail.screenshot({ path: resolve(SHOTS, "2-in-panel.png"), animations: "disabled" });

  // 刷新、重新打开：还是 200k、你填的（读的是后端，不是这一页手上那一份）。
  await page.reload();
  detail = await openProfile(page);
  await expect(row(TUNED)).toContainText("200k token");
  await expect(row(TUNED)).toContainText("你填的");
  await expect(row(UNKNOWN)).toContainText("不认得这个模型，先按 128k 算");

  // 用回默认：清掉作者填的那个，回到不认得、按 128k。
  await row(TUNED).getByRole("button", { name: `改「${TUNED}」能接多长` }).click();
  await row(TUNED).getByRole("button", { name: "用回默认", exact: true }).click();
  await expect(row(TUNED)).toContainText("128k token");
  await expect(row(TUNED)).toContainText("不认得这个模型，先按 128k 算");
  await expect.poll(() => authoredOnDisk(world)).toEqual({});
});
