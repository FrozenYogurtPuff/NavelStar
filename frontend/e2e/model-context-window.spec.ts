import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { readSettingsFile } from "./lib/settingsFile";
import type { World } from "./lib/world";

/**
 * 设置 → 模型 → 一档里每个模型的「上下文窗口设置」（EXP-BATCH13 单 33 第一步，作者 11-10 批；合同 `contracts/long-chat-1.json`；
 * 文案照返修单 order-fe-context-window-copy，作者 11-11：照常见软件的说法）。
 *
 * 判据：编辑之后保存得下、刷新还在；四种来源（默认值 / 未识别的模型，默认 128k / 自定义 / 请求超长，已自动调低）照后端写；页面上、读屏标签里
 * 一个旧说法都没有。真后端：数和来源是后端算的（`context_length.effective_context_window`），存进这一套世界临时目录里的全局设置文件
 * （`world.configHome`，**不碰作者的真设置**）。不起模型、不敲服务商：这一档的地址是一个没人听的端口，这一条路用不着它。
 *
 * 截图放 `.tmp/model-context-window/`：四种来源各一行一张、编辑中一张、整节一张、这一档整块详情一张（看放在哪）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/model-context-window");

/** 内置表认得的一个（`backend/context_length.py` 的 `deepseek-v4` 那一行，be LC1FIX 6d5a8a4 起 1M）、表里没有的一个、留给作者设的一个、请求超长自动调低过的一个。 */
const KNOWN = "deepseek-v4-flash";
const UNKNOWN = "e2e-local-model";
const TUNED = "e2e-tuned-model";
const LEARNED = "e2e-learned-model";

/** 旧说法（作者 11-11 打回的那一版）：页面上、读屏标签里一个都不许再有。按钮名用 exact 找。 */
const OLD_WORDS = ["能接多长", "用回默认", "按内置的表", "不认得", "撞过", "你填的"];
const OLD_BUTTONS = ["改", "存", "用回默认"];

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type StoredProfile = { id: string; contextWindows?: Record<string, number>; learnedContextWindows?: Record<string, number> };

/**
 * 「请求超长，已自动调低」那一种：后端在一轮因超长失败时记下（`settings.learn_context_window`），这里不起模型，直接在这一套世界的临时设置文件里
 * 记一笔（写临时文件再换名，同后端 `write_file_atomically`，读的那一侧不会读到半截）。
 */
function learnTooLong(world: World, model: string, tokens: number): void {
  const settings = readSettingsFile(world) as { profiles: StoredProfile[] } & Record<string, unknown>;
  const profile = settings.profiles.find((one) => one.id === "p1");
  if (profile === undefined) throw new Error("设置文件里没有 p1");
  profile.learnedContextWindows = { ...profile.learnedContextWindows, [model]: tokens };
  const file = join(world.configHome, "settings.json");
  writeFileSync(`${file}.e2e-tmp`, JSON.stringify(settings, null, 2));
  renameSync(`${file}.e2e-tmp`, file);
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
  ((readSettingsFile(world) as { profiles?: StoredProfile[] } | null)?.profiles ?? []).find((one) => one.id === "p1")?.contextWindows ?? {};

async function shoot(target: Locator, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await target.page().mouse.move(5, 5);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("上下文窗口设置：默认值 / 未识别 / 自动调低照后端写；编辑一个保存、写进全局设置；刷新再打开还在；恢复默认回到 128k；一个旧说法都没有", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 1300 });
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1",
    name: "桩",
    baseUrl: "http://127.0.0.1:9/v1",
    keyless: true,
    apiKey: null,
    enabledModels: [KNOWN, UNKNOWN, TUNED, LEARNED],
  });
  learnTooLong(world, LEARNED, 64000);
  await page.goto("/");
  let detail = await openProfile(page);
  const row = (model: string) => detail.locator(`[data-context-window="${model}"]`);
  const section = () => detail.locator("[data-context-windows]");

  await expect(section()).toContainText("上下文窗口设置");
  await expect(row(KNOWN)).toContainText("1M token");
  await expect(row(KNOWN)).toContainText("默认值");
  await expect(row(UNKNOWN)).toContainText("128k token");
  await expect(row(UNKNOWN)).toContainText("未识别的模型，默认 128k");
  await expect(row(LEARNED)).toContainText("64k token");
  await expect(row(LEARNED)).toContainText("请求超长，已自动调低");

  // 编辑：填 200（k token）保存 → 那一行是「200k token · 自定义」，全局设置里记的是 200000。
  await row(TUNED).getByRole("button", { name: `编辑「${TUNED}」的上下文窗口`, exact: true }).click();
  await row(TUNED).getByRole("textbox", { name: `「${TUNED}」的上下文窗口（k token）`, exact: true }).fill("200");
  await shoot(row(TUNED), "5-editing.png");
  await row(TUNED).getByRole("button", { name: "保存", exact: true }).click();
  await expect(row(TUNED)).toContainText("200k token");
  await expect(row(TUNED)).toContainText("自定义");
  await expect.poll(() => authoredOnDisk(world)).toEqual({ [TUNED]: 200000 });

  // 四种来源各一行一张，整节一张，整块详情一张。
  await shoot(row(KNOWN), "1-row-default-value.png");
  await shoot(row(UNKNOWN), "2-row-unrecognized.png");
  await shoot(row(TUNED), "3-row-custom.png");
  await shoot(row(LEARNED), "4-row-auto-lowered.png");
  await shoot(section(), "6-section.png");
  await shoot(detail, "7-in-panel.png");

  // 旧说法：页面上没有，读屏标签里也没有（按钮名 exact）。
  const dialog = page.getByRole("dialog", { name: "项目设置" });
  for (const word of OLD_WORDS) await expect.soft(dialog.getByText(word), `页面上还有「${word}」`).toHaveCount(0);
  for (const name of OLD_BUTTONS) await expect.soft(dialog.getByRole("button", { name, exact: true }), `还有一颗按钮叫「${name}」`).toHaveCount(0);
  await expect.soft(dialog.locator(OLD_WORDS.map((word) => `[aria-label*="${word}"]`).join(", ")), "读屏标签里还有旧说法").toHaveCount(0);

  // 刷新、重新打开：还是 200k、自定义（读的是后端，不是这一页手上那一份）。
  await page.reload();
  detail = await openProfile(page);
  await expect(row(TUNED)).toContainText("200k token");
  await expect(row(TUNED)).toContainText("自定义");
  await expect(row(UNKNOWN)).toContainText("未识别的模型，默认 128k");

  // 恢复默认：清掉自定义的那个，回到未识别、默认 128k。
  await row(TUNED).getByRole("button", { name: `编辑「${TUNED}」的上下文窗口`, exact: true }).click();
  await row(TUNED).getByRole("button", { name: "恢复默认", exact: true }).click();
  await expect(row(TUNED)).toContainText("128k token");
  await expect(row(TUNED)).toContainText("未识别的模型，默认 128k");
  await expect.poll(() => authoredOnDisk(world)).toEqual({});
});
