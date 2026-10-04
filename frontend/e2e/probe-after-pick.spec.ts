import fs from "node:fs";
import path from "node:path";

import { expect, test } from "./fixtures";
import { modelProbeSettled } from "./lib/floatList";
import type { World } from "./lib/world";

/**
 * 协作框底下换成能用的模型之后，「对话暂时停用」当场消失（作者 10-05：「当我切换下侧选择新的正常可用的模型后，这个暂时停用的显示
 * 不会马上消失，需要再切换转移焦点才能消失」）。
 *
 * 真后端、隔离的设置目录（`lib/world.ts`）。两档都是 keyless、地址连不上——探测（`POST /agent/chat` 空请求体）只问「这本书钉着的
 * 模型配没配好」，后端先查模型、再读请求体，不会去连服务商。先把这本书钉在第一档的模型上、再停用第一档（接口，和作者在设置里扳那个
 * 开关是同一条 `PUT .../enabled`），开页：停用告示出来；在底栏选择器里换到第二档的模型，**不点别处**——告示要自己走。
 *
 * 等的都是那件事本身（`data-model-probe` 的值、告示在不在），没有硬等；没有 `page.route`，没有拦网络。
 */

const NOWHERE = "http://127.0.0.1:1/v1";
const OFF = { profileId: "e2e-off", name: "停用的档", enabledModels: ["model-off"] };
const ON = { profileId: "e2e-on", name: "能用的档", enabledModels: ["model-on"] };

async function api(world: World, method: string, route: string, body: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

/** 全局设置里存下的那一段（磁盘说的，不是界面说的）。 */
function storedAgent(world: World): unknown {
  const raw = fs.readFileSync(path.join(world.configHome, "settings.json"), "utf8");
  return (JSON.parse(raw) as { agent?: unknown }).agent ?? null;
}

test("停用这本书钉着的那一档 → 协作框停用 → 底栏换到另一档的模型，不点别处：停用告示自己消失", async ({ page, world }) => {
  for (const profile of [OFF, ON]) {
    await api(world, "PUT", "/settings/provider", { ...profile, baseUrl: NOWHERE, keyless: true, apiKey: null });
  }
  await api(world, "PUT", "/settings/agent", { model: `${OFF.profileId}:model-off`, reasoningEffort: null });
  await api(world, "PUT", `/settings/provider/profiles/${OFF.profileId}/enabled`, { enabled: false });

  await page.goto("/");
  await modelProbeSettled(page);
  const thread = page.getByTestId("collab-thread");
  await expect(thread).toHaveAttribute("data-model-probe", "unavailable");
  await expect(page.getByText("对话暂时停用", { exact: true })).toBeVisible();

  const select = page.getByRole("combobox", { name: "这本书用哪个模型", exact: true });
  await select.selectOption({ label: `${ON.name} · model-on` });
  await expect.poll(() => storedAgent(world)).toMatchObject({ profileId: ON.profileId, model: "model-on" });

  // 不点别处：告示自己走，探测说配好了。
  await expect(thread).toHaveAttribute("data-model-probe", "configured");
  await expect(page.getByText("对话暂时停用", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "去设置里配", exact: true })).toHaveCount(0);
  /*
    ~~最后断「焦点还在选择器上」，证明不是焦点变化碰巧刷掉的~~：选择器在保存那一下是 `disabled` 的（`AgentPicker` 的
    `saving`），浏览器自己会把焦点从被禁用的元素上拿走，这一句在修好的代码上也不成立。「不是焦点刷出来的」由变异证：拿掉
    `noteAgentWritten()`，这一条红在等 `configured` 那一句上（报告里有那一刀）。
  */
});
