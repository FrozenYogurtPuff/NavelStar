import fs from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import type { World } from "./lib/world";

/**
 * 重启之后协作框的模型下拉还停在选过的那一项（作者 10-02：「每次重启的时候，模型选项都会掉错，丢失provider名，导致无法
 * 选择回正确模型，需要手工重新点选更正」）。
 *
 * 真后端、隔离的设置目录（`lib/world.ts`）。两档里**都有**一个叫 `shared-model` 的模型，选的是第二档那一个：读回来的要是
 * 裸名，界面对不上任何一项、多画一个孤儿；后端拿裸名去认也认不出是哪一档。选完**真停真起**后端进程（`stopBackend` /
 * `startBackend`，设置从磁盘重读），再刷新页面。没有 `page.route`，没有拦网络。
 */

/** 一个连不上的地址：这条只问「选的是哪一项」，不发模型请求。 */
const NOWHERE = "http://127.0.0.1:1/v1";
const PROFILES = [
  { profileId: "e2e-cpa", name: "cpa", enabledModels: ["gemini-3.8-flash-high", "shared-model"] },
  { profileId: "e2e-deepseek", name: "deepseek", enabledModels: ["deepseek-v4-flash", "shared-model"] },
];
const CHOSEN = { qualified: "e2e-deepseek:shared-model", label: "deepseek · shared-model" };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.resolve(HERE, "../../.tmp/model-select-restart");

async function configureProfiles(world: World): Promise<void> {
  for (const profile of PROFILES) {
    const response = await fetch(`${world.backendBase}/settings/provider`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...profile, baseUrl: NOWHERE, keyless: true }),
    });
    expect(response.ok).toBe(true);
  }
}

/** 全局设置里存下的那一段（磁盘说的，不是界面说的）。 */
function storedAgent(world: World): unknown {
  const raw = fs.readFileSync(path.join(world.configHome, "settings.json"), "utf8");
  return (JSON.parse(raw) as { agent?: unknown }).agent ?? null;
}

function modelSelect(page: Page) {
  return page.getByRole("combobox", { name: "这本书用哪个模型", exact: true });
}

async function expectSettledOnChosen(page: Page): Promise<void> {
  const select = modelSelect(page);
  await expect(select).toHaveValue(CHOSEN.qualified);
  await expect(select.locator("option:checked")).toHaveText(CHOSEN.label);
  // 没有孤儿项：只有「未指定模型」和后端那张表里的四项。
  await expect(select.locator("option")).toHaveText([
    "未指定模型",
    "cpa · gemini-3.8-flash-high",
    "cpa · shared-model",
    "deepseek · deepseek-v4-flash",
    "deepseek · shared-model",
  ]);
}

test("选一个模型 → 重启后端 → 刷新：下拉还停在「deepseek · shared-model」，没有孤儿项；换思考深度不换档", async ({
  page,
  world,
}) => {
  await mkdir(SHOTS, { recursive: true });
  await configureProfiles(world);
  await page.goto("/");

  const select = modelSelect(page);
  await expect(select).toBeVisible();
  await select.selectOption({ label: CHOSEN.label });
  await expect
    .poll(() => storedAgent(world))
    .toEqual({ profileId: "e2e-deepseek", profileName: "deepseek", model: "shared-model", reasoningEffort: null });
  await expectSettledOnChosen(page);

  await world.stopBackend();
  await world.startBackend();
  await page.reload();

  await expectSettledOnChosen(page);
  await page.mouse.move(2, 2);
  await page.screenshot({ path: path.join(SHOTS, "after-restart.png"), animations: "disabled" });

  // 换思考深度时模型那一格原样发回去：发的是限定名，存下的还是第二档那一个。
  // 10-05 起思考深度是一颗按钮、点开是五档滑动条：存着的 null 显示 mid，键盘左移一格就是 low。
  await page.getByRole("button", { name: /^思考深度：/ }).click();
  await page.getByRole("slider", { name: "思考深度", exact: true }).press("ArrowLeft");
  await expect
    .poll(() => storedAgent(world))
    .toEqual({ profileId: "e2e-deepseek", profileName: "deepseek", model: "shared-model", reasoningEffort: "low" });
  await expect(page.getByText(/没能换/)).toHaveCount(0);
  await expectSettledOnChosen(page);
});
