import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { readSettingsFile } from "./lib/settingsFile";
import type { World } from "./lib/world";

/**
 * 协作框底栏的思考深度：五档滑动条（作者 10-05：「将对话的思维强度列表改为：low, mid, high, xhigh, max。不用列表，用一个滑动条的
 * 方式显示，点击下拉框后出现，通过滑动显示对应的思维强度进行选择」）。
 *
 * 真后端、隔离的设置目录（`lib/world.ts`）。真的拿鼠标拖：在现在那一格按下，拖到 `xhigh` 停住（还没松手，盘上不许变——松手才保存），
 * 拖到 `max` 松手 → 全局设置文件里是 `max` → 刷新还写着 `max`；再点开，键盘一格一格左移：两格是 `high`、三格是 `mid`，文件里是
 * `medium`（`mid` 只是屏幕上的字）。没有 `page.route`，没有拦网络。截图放 `.tmp/effort-slider/`：浮层刚打开、拖到 `xhigh` 那一刻。
 */

const NOWHERE = "http://127.0.0.1:1/v1";
const PROFILE = { profileId: "e2e-p", name: "本机", enabledModels: ["model-a"] };
const LEVELS = ["low", "medium", "high", "xhigh", "max"];

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.resolve(HERE, "../../.tmp/effort-slider");

async function api(world: World, method: string, route: string, body: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

/** 全局设置里存下的那一格（磁盘说的，不是界面说的）。 */
function storedEffort(world: World): unknown {
  // 读到后端写了一半的那一份会隔一会儿再读（`lib/settingsFile.ts`）。
  return (readSettingsFile(world) as { agent?: { reasoningEffort?: unknown } } | null)?.agent?.reasoningEffort;
}

/**
 * 滑块第 `index` 格停点的横坐标。Chrome 的滑块两头各让出半个拇指（约 8px），五个停点在剩下那一段上均分；落点就近吸到最近的那一格，
 * 所以差一两个像素无所谓。
 */
async function stopX(slider: Locator, index: number): Promise<{ x: number; y: number }> {
  const box = await slider.boundingBox();
  if (box === null) throw new Error("滑块没有画出来");
  const inset = 8;
  return { x: box.x + inset + ((box.width - inset * 2) * index) / (LEVELS.length - 1), y: box.y + box.height / 2 };
}

async function shoot(page: Page, target: Locator, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await target.screenshot({ path: path.join(SHOTS, name), animations: "disabled" });
}

test("思考深度：点开五档滑动条 → 拖到 xhigh（没松手不保存）→ 拖到 max 松手，文件里是 max、刷新还是 max → 键盘一格一格左移到 mid、文件里是 medium", async ({
  page,
  world,
}) => {
  await api(world, "PUT", "/settings/provider", { ...PROFILE, baseUrl: NOWHERE, keyless: true, apiKey: null });
  // 旧设置的样子：思考深度存着 null（「不指定」那一代），读的时候当 mid。
  await api(world, "PUT", "/settings/agent", { model: `${PROFILE.profileId}:model-a`, reasoningEffort: null });
  expect(storedEffort(world)).toBeNull();

  await page.goto("/");
  const trigger = page.getByRole("button", { name: /^思考深度：/ });
  await expect(trigger).toHaveAccessibleName("思考深度：mid");
  await trigger.click();
  const slider = page.getByRole("slider", { name: "思考深度", exact: true });
  const popover = page.locator("[data-effort-popover]");
  await expect(slider).toBeVisible();
  await expect(slider).toHaveAttribute("aria-valuetext", "mid");
  await expect(popover).toContainText("low");
  await expect(popover).toContainText("xhigh");
  await expect(popover).toContainText("max");
  await page.mouse.move(5, 5);
  // 连着那颗按钮一起拍：看得出浮层从按钮上方弹出、没被底栏裁掉。
  const around = await Promise.all([popover.boundingBox(), trigger.boundingBox()]);
  if (around[0] === null || around[1] === null) throw new Error("浮层或按钮没有画出来");
  const left = Math.min(around[0].x, around[1].x) - 24;
  const top = Math.min(around[0].y, around[1].y) - 16;
  const right = Math.max(around[0].x + around[0].width, around[1].x + around[1].width) + 24;
  const bottom = Math.max(around[0].y + around[0].height, around[1].y + around[1].height) + 16;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, "01-open.png"), clip: { x: left, y: top, width: right - left, height: bottom - top }, animations: "disabled" });
  // 底栏那一格的宽度预算是 64（`AgentPicker` 头上那段宽度账）。
  expect(around[1].width).toBeLessThanOrEqual(64);

  // —— 拖：按在现在那一格（mid），挪到 xhigh 停住——旁边写 xhigh，盘上没变 ——
  const from = await stopX(slider, 1);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const xhigh = await stopX(slider, 3);
  await page.mouse.move(xhigh.x, xhigh.y, { steps: 6 });
  await expect(slider).toHaveAttribute("aria-valuetext", "xhigh");
  await expect(popover.locator("[data-effort-current]")).toHaveText("xhigh");
  await shoot(page, popover, "02-dragging-xhigh.png");
  expect(storedEffort(world)).toBeNull();

  // —— 拖到 max 松手：保存 ——
  const max = await stopX(slider, 4);
  await page.mouse.move(max.x + 20, max.y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => storedEffort(world)).toBe("max");
  await expect(trigger).toHaveAccessibleName("思考深度：max");
  await expect(page.getByText(/没能换/)).toHaveCount(0);

  // —— 刷新：还是 max ——
  await page.reload();
  await expect(page.getByRole("button", { name: /^思考深度：/ })).toHaveAccessibleName("思考深度：max");

  // —— 再打开，键盘一格一格挪：从 max 左移两格是 high（单子写的「左移两格是 mid」差一格，max → mid 是三格），再一格是 mid ——
  await page.getByRole("button", { name: /^思考深度：/ }).click();
  await expect(slider).toBeFocused();
  await slider.press("ArrowLeft");
  await slider.press("ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuetext", "high");
  await expect.poll(() => storedEffort(world)).toBe("high");
  await slider.press("ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuetext", "mid");
  await expect.poll(() => storedEffort(world)).toBe("medium");
  await expect(page.getByRole("button", { name: /^思考深度：/ })).toHaveAccessibleName("思考深度：mid");

  // —— Esc 关掉，不再发：盘上还是 medium ——
  await page.keyboard.press("Escape");
  await expect(slider).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^思考深度：/ })).toBeFocused();
  expect(storedEffort(world)).toBe("medium");
});
