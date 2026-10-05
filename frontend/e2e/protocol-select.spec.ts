import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { readSettingsFile } from "./lib/settingsFile";
import type { World } from "./lib/world";

/**
 * 服务商档案的「协议」——真后端那一头（作者 2026-10-05：「需要支持 anthropic 格式的 api，在编辑 provider 的时候加个
 * endpoint 格式选项，可以选择是哪种类型的协议」）。
 *
 * jsdom 那一半（`src/settings/protocol.test.tsx`）用的是照后端抄的夹具；这里问夹具答不了的：真后端真写进全局设置
 * 文件的是哪一种、刷新页面之后读回来的是哪一种、小标画的是哪个图标，以及「编辑」里切过去还没存就拉列表时，发出去的
 * 请求体带的是哪一种。
 *
 * **没有 `page.route`，回包一个字没改**：请求只用 `page.on("request")` 记下来看。拉列表打的是一个连不上的地址
 * （`127.0.0.1:1`），后端照实回一句人话，界面原样显示——这里不起假服务商。
 *
 * 全局设置落在这一套世界的临时目录（`world.configHome`），**不碰作者的真设置**——那里面有真 key。
 * 截图放 `.tmp/protocol-select/`：「看」（说 Anthropic 的那一档）、「编辑」各一张。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/protocol-select");

/** 连不上的地址：拉列表一定失败，失败的那句话由后端说。 */
const NOWHERE = "http://127.0.0.1:1/v1";
const RELAY = { profileId: "e2e-relay", name: "中转站" };
const OFFICIAL = { profileId: "e2e-official", name: "OpenAI 正式" };
/** 只在这一套临时世界里存在的 key。 */
const FAKE_KEY = "sk-e2e-protocol-0001";

async function api(world: World, method: string, route: string, body: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

type StoredProfile = { id: string; protocol?: string; enabledModels: string[] };

/** 这一套世界的全局设置文件里那一档（磁盘说的，不是界面说的）。 */
function onDisk(world: World, id: string): StoredProfile {
  // 读到后端写了一半的那一份会隔一会儿再读（`lib/settingsFile.ts`）。
  const settings = readSettingsFile(world) as { profiles?: StoredProfile[] } | null;
  expect(settings).not.toBeNull();
  const profile = (settings?.profiles ?? []).find((one) => one.id === id);
  if (profile === undefined) throw new Error(`设置文件里没有 ${id}`);
  return profile;
}

/** 作品菜单 →「项目设置」→ 左边「模型」。 */
async function openModelSettings(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "模型", exact: true }).click();
  return settings;
}

async function shoot(target: Locator, page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(5, 5);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("协议：编辑切成 Anthropic、没存就拉列表（请求体带 anthropic）→ 存 → 刷新还是 Anthropic、小标是星芒 → 「看」里存模型协议不变 → 改回 OpenAI 兼容 → 刷新还是它", async ({
  page,
  world,
}) => {
  // 两档：说哪种协议的小标两种都要在截图里。新建的档后端给的是 openai。
  await api(world, "PUT", "/settings/provider", {
    ...OFFICIAL, baseUrl: NOWHERE, apiKey: FAKE_KEY, enabledModels: ["gpt-4o"], keyless: false,
  });
  await api(world, "PUT", "/settings/provider", {
    ...RELAY, baseUrl: NOWHERE, apiKey: FAKE_KEY, enabledModels: ["model-a"], keyless: false,
  });
  expect(onDisk(world, RELAY.profileId).protocol).toBe("openai");

  // 只记、不拦：发出去的请求体原样留一份。
  const pulls: Record<string, unknown>[] = [];
  const saves: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/settings/provider/models")) {
      pulls.push(request.postDataJSON() as Record<string, unknown>);
    }
    if (request.method() === "PUT" && request.url().endsWith("/settings/provider")) {
      saves.push(request.postDataJSON() as Record<string, unknown>);
    }
  });

  // 截图要把整块详情装下：设置框随视口高。
  await page.setViewportSize({ width: 1440, height: 1300 });
  await page.goto("/");
  let settings = await openModelSettings(page);

  const group = () => settings.getByRole("radiogroup", { name: "协议" });
  const radio = (label: "OpenAI 兼容" | "Anthropic") => group().getByRole("radio", { name: label, exact: true });
  // 那颗单选是 `sr-only` 的，作者点的是它外面那块 `<label>`。
  const pick = (label: "OpenAI 兼容" | "Anthropic") => group().locator("label").filter({ hasText: label }).click();
  // `has` 里的定位器是**相对那一行**去找的，不能从对话框起头。
  const row = (name: string) =>
    settings.getByRole("listitem").filter({ has: page.getByRole("radio", { name, exact: true }) });
  const mark = (name: string) => row(name).locator("svg[data-mark]");
  /*
    按「保存」、**等这一次 PUT 回来**再往下看。只等「已保存。」不够：连着存两次时，上一次那句可能还挂着，等到的是
    上一拍，紧接着读磁盘读到的就是旧的。
  */
  const save = async () => {
    const answered = page.waitForResponse(
      (response) => response.request().method() === "PUT" && response.url().endsWith("/settings/provider"),
    );
    await settings.getByRole("button", { name: "保存", exact: true }).click();
    expect((await answered).ok()).toBe(true);
    await expect(settings.getByText("已保存。")).toBeVisible();
  };
  const editProfile = () => settings.getByRole("button", { name: "编辑档案", exact: true });
  const look = async (name: string) => {
    await settings.getByRole("radio", { name, exact: true }).click();
    await expect(settings.getByLabel("Base URL", { exact: true })).toHaveValue(NOWHERE);
  };
  const reopen = async () => {
    await page.reload();
    settings = await openModelSettings(page);
    await look(RELAY.name);
  };

  // —— 「看」：两档都是 OpenAI 兼容，小标都是那朵花；协议锁着 ——
  await look(RELAY.name);
  await expect(radio("OpenAI 兼容")).toBeChecked();
  await expect(radio("OpenAI 兼容")).toBeDisabled();
  await expect(mark(RELAY.name)).toHaveAttribute("data-mark", "openai");
  await expect(mark(OFFICIAL.name)).toHaveAttribute("data-mark", "openai");

  // —— 「编辑」→ 切成 Anthropic → 不存，先拉列表：请求体带 anthropic，界面原样给出后端那句人话 ——
  await editProfile().click();
  await pick("Anthropic");
  await expect(radio("Anthropic")).toBeChecked();
  await settings.getByRole("button", { name: "获取模型列表", exact: true }).click();
  await expect(settings.getByText("无法连接服务商，请检查域名和 Base URL")).toBeVisible();
  expect(pulls).toHaveLength(1);
  expect(pulls[0]).toMatchObject({ profileId: RELAY.profileId, baseUrl: NOWHERE, protocol: "anthropic" });
  // 没存：磁盘上还是 openai。
  expect(onDisk(world, RELAY.profileId).protocol).toBe("openai");

  // —— 存 → 回到「看」；磁盘上是 anthropic ——
  await save();
  await expect(editProfile()).toBeVisible();
  expect(saves.at(-1)).toMatchObject({ profileId: RELAY.profileId, protocol: "anthropic" });
  expect(onDisk(world, RELAY.profileId).protocol).toBe("anthropic");

  // —— 刷新页面：读回来还是 Anthropic，小标是星芒；另一档照旧是那朵花 ——
  await reopen();
  await expect(radio("Anthropic")).toBeChecked();
  await expect(radio("Anthropic")).toBeDisabled();
  await expect(mark(RELAY.name)).toHaveAttribute("data-mark", "claude");
  await expect(mark(OFFICIAL.name)).toHaveAttribute("data-mark", "openai");
  await expect(settings.getByText(/Anthropic 填|中转站给的地址|一般以 \/v1 结尾/)).toHaveCount(0);
  await shoot(settings, page, "1-view.png");

  await editProfile().click();
  await expect(radio("Anthropic")).toBeEnabled();
  /*
    ~~那句地址提示出来~~ —— 作者 2026-10-05：「删去 Anthropic 填 https://api.anthropic.com 或中转站给的地址；OpenAI 兼容的
    地址一般以 /v1 结尾。」「看」和「编辑」都没有它。空态示例：「Anthropic 的时候，placeholder 的域名依旧是
    api.example.com」——填到根、不带 `/v1`。
  */
  await expect(settings.getByText(/Anthropic 填|中转站给的地址|一般以 \/v1 结尾/)).toHaveCount(0);
  await expect(settings.getByLabel("Base URL", { exact: true })).toHaveAttribute("placeholder", "https://api.example.com");
  await shoot(settings, page, "2-edit.png");
  await settings.getByRole("button", { name: "取消", exact: true }).click();
  await expect(editProfile()).toBeVisible();

  // —— 「看」里加一个模型、存（不进编辑）：模型存下了，协议还是 anthropic ——
  await settings.getByLabel("手动添加模型名", { exact: true }).fill("model-z");
  await settings.getByRole("button", { name: "添加", exact: true }).click();
  await save();
  expect(saves.at(-1)).toMatchObject({ profileId: RELAY.profileId, protocol: "anthropic" });
  expect(onDisk(world, RELAY.profileId).enabledModels).toContain("model-z");
  expect(onDisk(world, RELAY.profileId).protocol).toBe("anthropic");

  // —— 改回 OpenAI 兼容 → 存 → 刷新：是 OpenAI 兼容，小标是那朵花 ——
  await editProfile().click();
  await pick("OpenAI 兼容");
  await save();
  expect(onDisk(world, RELAY.profileId).protocol).toBe("openai");

  await reopen();
  await expect(radio("OpenAI 兼容")).toBeChecked();
  await expect(mark(RELAY.name)).toHaveAttribute("data-mark", "openai");
});
