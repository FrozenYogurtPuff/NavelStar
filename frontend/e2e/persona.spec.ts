import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type ParallelCall } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 智能体人设（~~AI 人设~~，作者 11-12 改名，单子 `orders/order-persona-2.md`；单子 `orders/order-fe-persona.md`，作者 11-12；合同 `contracts/persona.json`）。真后端、脚本服务商（`fakeChatProvider` 的 `persona` 那一支回改写那一次）。
 *
 * 1. 设置页（作者 11-12 改成名称 + 人设描述）：新建（表单）、使用、开关、编辑；刷新后都在；删正在用的那一个 → 「未选择人设，AI 按默认方式回复。」
 * 2. 开人设、选一个 → 发一句（先说一句带引文的话、再提一处改动）→ 「回复」那一栏是改写的字、抬头「人设：沈砚」、用量多一行「人设回复」；「查看原回复」是原回复；
 *    改写还没交字时是「正在生成回复…」。
 * 3. 先开着发一轮，再关掉开关发同一句 → 没有人设那几样、没有改写那一次请求、对话请求次数和开着时一样、两轮的提议逐字相同。
 *    （刀：开着时显示原回复 → 红在 2；关着也画「人设：」抬头 → 红在 3。）
 * 4. 退回原回复两种：改写改动了引用的原文 / 改写没生成出来。
 * 5. 改写用的模型（作者 11-12 补）：设置页选一个 → 改写那一次发到它、主请求照旧对话模型；选的那一个不勾了 → 不发改写、显示原回复 + 后端那一句；设置页那一节也说。
 * 6. 人设描述不设上限（作者 11-12「人设应该允许长文本，不设置人设上限」，单子 order-persona-2）：设置那一类和开关是新名字「智能体人设」；
 *    贴进 5 万字能保存、刷新后逐字还在，计数只显示字数，输入框能滚动。（刀：前端照旧按 2000 拦 → 红在这一条。）
 *
 * 截图在仓库的 `.tmp/persona/`：设置页关 / 开、编辑表单、人设回复 + 抬头、查看原回复、正在生成回复、两种退回；改写用的模型 9–11；新名字 12、长描述 13。
 */

// 两个模型：对话用 model-a；「改写用的模型」那一条选 model-b（作者 11-12 补）。
const MODELS = ["model-a", "model-b"];
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/persona");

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
// 高一点：一轮（抬头、回复、提议卡、用量）整个放得进侧栏的滚动区，截那一轮时不截到滚动区外面去（截出来是别的格子或一片空白）。
test.use({ viewport: { width: 1440, height: 1600 } });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}

async function shoot(target: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.scrollIntoViewIfNeeded();
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function useProvider(world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

async function openWrite(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("入司", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

async function openPersonaSettings(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "智能体人设", exact: true }).click();
  await expect(settings.locator("[data-persona-panel]")).toBeVisible();
  return settings;
}

type PersonaSettings = {
  enabled: boolean;
  activeId: string | null;
  personas: { id: string; name: string; description: string }[];
  rewriteModel: string | null;
  rewriteModelStatus: { usable: boolean; reason: string | null };
};
const personas = async (world: World) => (await api(world, "GET", "/settings/personas")) as PersonaSettings;

const SHEN_DESCRIPTION = "冷静、话少，回答简短，偶尔反问。\n口头禅：且看、罢了。";

/** 沈砚那个人设，建好、用上、打开开关（走接口：协作栏那几条不测设置页）。 */
async function useShen(world: World): Promise<string> {
  const created = (await api(world, "POST", "/settings/personas", { name: "沈砚", description: SHEN_DESCRIPTION })) as { id: string };
  await api(world, "PUT", "/settings/personas/active", { activeId: created.id });
  await api(world, "PUT", "/settings/personas/enabled", { enabled: true });
  return created.id;
}

/** 这一轮先说一句带引文的话，再提一处改动（之后脚本服务商说「收到（model-a）。」）。原回复 = 这两段，中间空一行。 */
const LEAD = "第三章「浆色也对不上」这一句可以收一收。";
const PROPOSE: ParallelCall = {
  id: "call-persona-1",
  name: "propose_text_change",
  args: { chapter_id: "c3", action: "replace_exact", exact_text: "浆色也对不上", new_text: "浆色对不上", rationale: "收一收" },
};
const ASK = "看看第三章那一句";

async function send(page: Page, provider: FakeChatProvider, text = ASK): Promise<Locator> {
  provider.leadTools({ lead: LEAD, calls: [{ ...PROPOSE }] });
  const before = await rounds(page).count();
  await composer(page).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const round = rounds(page).nth(before);
  await expect(round).toBeVisible();
  return round;
}

const done = async (page: Page) => expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0, { timeout: 30_000 });
/** 对话那几次请求（带工具的；人设改写那一次不进 `seen`）。 */
const chatRequests = (provider: FakeChatProvider): number => provider.seen.filter((one) => one.tools.length > 0).length;
type Item = { id: string; kind: string; target: unknown; payload: unknown; rationale: string; base: unknown };
/** 一条提议里和「哪一轮提的」无关的那几格（id、第几条、哪一组不比）。 */
const proposalOf = (item: Item) => JSON.stringify({ kind: item.kind, target: item.target, payload: item.payload, rationale: item.rationale, base: item.base });

test("设置页：新建、使用、开关、编辑，刷新后都在；删正在用的那一个 → 未选择人设", async ({ page, world }) => {
  await openWrite(page);
  let settings = await openPersonaSettings(page);
  const panel = settings.locator("[data-persona-panel]");
  await expect(panel.getByRole("checkbox", { name: "启用智能体人设" })).not.toBeChecked();
  await expect(panel).toContainText("还没有人设。");
  await expect(panel).toContainText("关闭时 AI 按默认方式回复。");
  await shoot(settings, "1-settings-off.png");

  await panel.getByRole("button", { name: /新建人设/ }).click();
  const form = panel.getByRole("form", { name: "新建人设" });
  await form.getByLabel("名称").fill("沈砚");
  await form.getByLabel("人设描述").fill(SHEN_DESCRIPTION);
  await expect(form.locator('[data-persona-counter="description"]')).toHaveText(`${Array.from(SHEN_DESCRIPTION).length} 字`);
  await shoot(settings, "3-edit-form.png");
  await form.getByRole("button", { name: "保存" }).click();
  await expect(panel.getByRole("form")).toHaveCount(0);
  const shen = panel.locator("[data-persona-row]").filter({ hasText: "沈砚" });
  await expect(shen).toContainText("冷静、话少，回答简短，偶尔反问。 口头禅：且看、罢了。");
  await expect(panel.locator("[data-persona-off]")).toHaveText("关闭时 AI 按默认方式回复。");
  await shoot(settings, "1b-settings-off-list.png");

  await shen.getByRole("button", { name: "使用", exact: true }).click();
  await expect(shen).toContainText("使用中");
  await panel.getByRole("checkbox", { name: "启用智能体人设" }).check();
  await expect(panel.getByRole("checkbox", { name: "启用智能体人设" })).toBeChecked();
  await expect(panel).not.toContainText("未选择人设");
  // 这一条没配档案：「改写用的模型」那一节是这一页自己那一句（档案在「模型」那一类里，~~共用那一句的「上方」~~，CONTROL 11-12）。
  await expect(settings.locator("[data-persona-model-section] [data-persona-no-models]")).toHaveText("暂无可用的模型。请先在「模型」中启用档案并勾选要用的模型。");
  await expect(settings.locator("[data-persona-model-section]")).not.toContainText("上方");
  await shoot(settings, "2-settings-on.png");

  await shen.getByRole("button", { name: "编辑", exact: true }).click();
  const edit = panel.getByRole("form", { name: "编辑人设" });
  await expect(edit.getByLabel("人设描述")).toHaveValue(SHEN_DESCRIPTION);
  await edit.getByLabel("名称").fill("沈砚之");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(panel.locator("[data-persona-row]").filter({ hasText: "沈砚之" })).toContainText("使用中");

  // 刷新以后都在（存在用户设置里，不跟着书走）。
  await openWrite(page);
  settings = await openPersonaSettings(page);
  const again = settings.locator("[data-persona-panel]");
  await expect(again.getByRole("checkbox", { name: "启用智能体人设" })).toBeChecked();
  const row = again.locator("[data-persona-row]").filter({ hasText: "沈砚之" });
  await expect(row).toContainText("使用中");
  const saved = await personas(world);
  expect(saved).toMatchObject({ enabled: true, personas: [{ name: "沈砚之", description: SHEN_DESCRIPTION }] });
  expect(saved.activeId).toBe(saved.personas[0].id);

  // 删正在用的那一个：先问，删了以后开着没选。
  await row.getByRole("button", { name: "删除", exact: true }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("确定删除人设「沈砚之」吗？");
  await confirm.getByRole("button", { name: "删除", exact: true }).click();
  await expect(again.locator("[data-persona-row]")).toHaveCount(0);
  await expect(again.locator("[data-persona-none]")).toHaveText("未选择人设，AI 按默认方式回复。");
  expect(await personas(world)).toMatchObject({ enabled: true, activeId: null, personas: [] });
});

/** 5 万多字的人设描述：一段一段不一样（截图里看得出是长文），最后一句是记号，丢了尾巴就比不上。 */
const LONG_DESCRIPTION = (() => {
  const lines: string[] = [];
  for (let i = 1; lines.join("\n").length < 50_000; i += 1) {
    lines.push(`第${i}段：说话冷静、话少，回答简短，偶尔反问；常说「且看」「罢了」。遇事先问三句再下判断，不替作者拿主意。`);
  }
  lines.push("（这一句是结尾，不许丢。）");
  return lines.join("\n");
})();

test("人设描述不设上限：设置那一类和开关是新名字「智能体人设」；贴进 5 万字能保存、刷新后逐字还在，计数只显示字数，输入框能滚动", async ({ page, world }) => {
  test.setTimeout(120_000);
  expect(Array.from(LONG_DESCRIPTION).length).toBeGreaterThan(50_000);
  await openWrite(page);
  let settings = await openPersonaSettings(page);
  // 新名字（作者 11-12「AI 人设改名为：智能体人设」）：左栏那一类、开关；说明那一句里的「AI」不动。
  await expect(settings.getByRole("button", { name: "智能体人设", exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "AI 人设", exact: true })).toHaveCount(0);
  const panel = settings.locator("[data-persona-panel]");
  await expect(panel.getByRole("checkbox", { name: "启用智能体人设" })).toBeVisible();
  await expect(panel).toContainText("开启后，AI 会按选中的人设语气回复。");
  await expect(settings).not.toContainText("AI 人设");
  await shoot(settings, "12-renamed-settings.png");

  await panel.getByRole("button", { name: /新建人设/ }).click();
  const form = panel.getByRole("form", { name: "新建人设" });
  await form.getByLabel("名称").fill("长篇");
  await form.getByLabel("人设描述").fill(LONG_DESCRIPTION);
  // 只显示字数，不拦、不说超长（~~「n/2000」「人设描述不能超过 2000 个字。」~~）。
  await expect(form.locator('[data-persona-counter="description"]')).toHaveText(`${Array.from(LONG_DESCRIPTION).length} 字`);
  await expect(form).not.toContainText("不能超过");
  await expect(form.getByRole("button", { name: "保存" })).toBeEnabled();
  await form.getByRole("button", { name: "保存" }).click();
  await expect(panel.getByRole("form")).toHaveCount(0);
  await expect(panel.locator("[data-persona-refused]")).toHaveCount(0);
  const saved = await personas(world);
  expect(saved.personas.map((one) => one.name)).toEqual(["长篇"]);
  expect(saved.personas[0].description === LONG_DESCRIPTION, "存下的描述和贴进去的逐字相同").toBe(true);

  // 刷新以后逐字还在；输入框是自己滚的（8 行高，滚得到结尾那一句）。
  await openWrite(page);
  settings = await openPersonaSettings(page);
  const again = settings.locator("[data-persona-panel]");
  await again.locator("[data-persona-row]").filter({ hasText: "长篇" }).getByRole("button", { name: "编辑", exact: true }).click();
  const edit = again.getByRole("form", { name: "编辑人设" });
  const box = edit.getByLabel("人设描述");
  expect((await box.inputValue()) === LONG_DESCRIPTION, "刷新后编辑框里的描述和贴进去的逐字相同").toBe(true);
  const scroll = await box.evaluate((element) => {
    const before = { height: element.clientHeight, full: element.scrollHeight };
    element.scrollTop = element.scrollHeight;
    return { ...before, top: element.scrollTop };
  });
  expect(scroll.full).toBeGreaterThan(scroll.height * 10);
  expect(scroll.top).toBeGreaterThan(0);
  await box.evaluate((element) => {
    element.scrollTop = 0;
  });
  await shoot(edit, "13-long-description.png");
});

test("开人设选一个：改写还没交字时「正在生成回复…」；回复是改写的字、抬头有名字、用量多一行；查看原回复是原回复", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await useProvider(world, provider);
  await useShen(world);
  provider.usage({ prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 });
  await openWrite(page);

  // 改写那一次先停在闸上：「回复」那一栏是「正在生成回复…」。
  provider.holdPersona();
  const first = await send(page, provider);
  await expect(first.locator("[data-persona-pending]")).toHaveText("正在生成回复…", { timeout: 30_000 });
  await expect(first.locator("[data-round-persona]")).toHaveText(" · 人设：沈砚");
  await shoot(sidebar(page), "5-persona-writing.png");
  provider.releasePersona();
  await done(page);

  await expect(first.locator("[data-persona-reply]")).toContainText(`（人设）${LEAD}`);
  await expect(first.locator("[data-round-persona]")).toHaveText(" · 人设：沈砚");
  await expect(first.locator("[data-round-persona-usage]")).toContainText("人设回复");
  expect(provider.personaSeen).toHaveLength(1);
  expect(provider.personaSeen[0].tools).toEqual([]);
  expect(provider.personaSeen[0].text).toContain("【原回复】");
  await shoot(first, "4-persona-reply.png");

  await first.getByRole("button", { name: "查看原回复" }).click();
  await expect(first.locator("[data-persona-reply]")).toHaveCount(0);
  // 本次会话里的轮次：原回复不在 segments 里，画的是后端给的 originalText（两段：先说的那句、收尾那句）。
  await expect(first.locator("[data-persona-original]")).toContainText(LEAD);
  await expect(first.locator("[data-persona-original]")).toContainText("收到（model-a）。");
  await expect(first).not.toContainText("（人设）");
  await shoot(first, "6-view-original.png");
  await first.getByRole("button", { name: "查看人设回复" }).click();
  await expect(first.locator("[data-persona-reply]")).toContainText("（人设）");
});

test("关掉开关再发同一句：没有人设那几样、没有改写那一次、对话请求次数和开着时一样、两轮的提议逐字相同", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await useProvider(world, provider);
  await useShen(world);
  await openWrite(page);
  // 先开着发一轮（对照）。
  const first = await send(page, provider);
  await done(page);
  await expect(first.locator("[data-round-persona]")).toHaveCount(1);
  expect(provider.personaSeen).toHaveLength(1);
  const withPersona = chatRequests(provider);

  await api(world, "PUT", "/settings/personas/enabled", { enabled: false });
  const second = await send(page, provider);
  await done(page);
  await expect(second).toContainText(LEAD);
  await expect(second.locator("[data-round-persona]")).toHaveCount(0);
  await expect(second.locator("[data-persona-reply]")).toHaveCount(0);
  await expect(second.locator("[data-persona-toggle]")).toHaveCount(0);
  await expect(second.locator("[data-round-persona-usage]")).toHaveCount(0);
  expect(provider.personaSeen).toHaveLength(1);
  expect(chatRequests(provider) - withPersona).toBe(withPersona);

  // 两轮各一条提议：存下来的那几格逐字相同，卡上画出来的字也一样。
  const items = ((await api(world, "GET", "/change-items")) as Item[]).filter((one) => JSON.stringify(one.payload).includes("浆色对不上"));
  expect(items).toHaveLength(2);
  expect(proposalOf(items[1])).toBe(proposalOf(items[0]));
  const cardText = async (round: Locator) => (await round.locator("[data-proposed-item-id]").first().innerText()).trim();
  expect(await cardText(second)).toBe(await cardText(first));
});

test("退回原回复：改写改动了引用的原文 → 显示原回复 + 那一句", async ({ page, world, provider }) => {
  await useProvider(world, provider);
  await useShen(world);
  provider.persona({ reply: "且看——第三章「浆色对不上」那句收一收。收到。" });
  await openWrite(page);
  const round = await send(page, provider);
  await done(page);
  await expect(round.locator("[data-persona-note]")).toHaveText("人设回复改动了引用的原文，已显示原回复。");
  await expect(round).toContainText(LEAD);
  await expect(round).not.toContainText("且看——");
  await expect(round.locator("[data-persona-toggle]")).toHaveCount(0);
  await shoot(round, "7-fallback-quote.png");
});

test("退回原回复：改写没生成出来 → 显示原回复 + 那一句", async ({ page, world, provider }) => {
  await useProvider(world, provider);
  await useShen(world);
  provider.persona({ fail: { status: 400, body: { error: { message: "bad request", type: "invalid_request_error" } } } });
  await openWrite(page);
  const round = await send(page, provider);
  await done(page);
  await expect(round.locator("[data-persona-note]")).toHaveText("人设回复生成失败，已显示原回复。");
  await expect(round).toContainText(LEAD);
  await expect(round.locator("[data-persona-toggle]")).toHaveCount(0);
  await shoot(round, "8-fallback-failed.png");
});

test("改写用的模型：设置页选一个 → 改写那一次发到它、主请求照旧对话模型；选的那一个不勾了 → 显示原回复 + 后端那一句", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await useProvider(world, provider);
  await useShen(world);
  await openWrite(page);

  // 设置页：缺省「不选（使用对话模型）」，选 model-b → 存进人设设置。
  let settings = await openPersonaSettings(page);
  let section = settings.locator("[data-persona-model-section]");
  const select = section.getByRole("combobox", { name: "改写模型" });
  await expect(select).toHaveValue("");
  await expect(select.locator("option").first()).toHaveText("不选（使用对话模型）");
  await select.selectOption("p1:model-b");
  await expect.poll(async () => (await personas(world)).rewriteModel).toBe("p1:model-b");
  await expect(select).toHaveValue("p1:model-b");
  await expect(section.locator("[data-persona-model-line]")).toHaveCount(0);
  await shoot(settings, "9-rewrite-model.png");
  await settings.getByRole("button", { name: "关闭项目设置" }).click();
  // 关框时作品菜单不收（焦点还回那一行，同 float-layers.spec 的 closeSettings）：自己收掉，下面再开设置才点得到「项目设置」。
  await page.getByRole("button", { name: "作品菜单" }).click();
  await expect(page.getByRole("button", { name: "项目设置" })).toBeHidden();

  // 发一句：改写那一次发到 model-b，对话那几次照旧 model-a。
  const first = await send(page, provider);
  await done(page);
  await expect(first.locator("[data-persona-reply]")).toContainText(`（人设）${LEAD}`);
  expect(provider.personaSeen.map((one) => one.model)).toEqual(["model-b"]);
  expect(provider.seen.filter((one) => one.tools.length > 0).map((one) => one.model)).not.toContain("model-b");

  // 档案里不再勾 model-b：改写模型用不了——不发改写、不换成对话模型，显示原回复，小字照后端那一句。
  await api(world, "PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: ["model-a"] });
  provider.usage({ prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 });
  const second = await send(page, provider);
  await done(page);
  // 改写那一次没发：后端给 usage: null（be 7fb4c30），不画「人设回复」那一行；对话那一行照旧（CONTROL 11-12）。
  await expect(second.locator("[data-round-usage]")).toHaveCount(1);
  await expect(second.locator("[data-round-persona-usage]")).toHaveCount(0);
  await expect(second.locator("[data-persona-note]")).toHaveText(/^人设回复生成失败：人设改写模型.*model-b.*。已显示原回复。$/);
  await expect(second).toContainText(LEAD);
  await expect(second.locator("[data-persona-reply]")).toHaveCount(0);
  expect(provider.personaSeen).toHaveLength(1);
  await shoot(second, "10-rewrite-model-unusable.png");

  // 设置页那一节说同一件事（后端 rewriteModelStatus 那一句原样）。
  const status = (await personas(world)).rewriteModelStatus;
  expect(status.usable).toBe(false);
  settings = await openPersonaSettings(page);
  section = settings.locator("[data-persona-model-section]");
  await expect(section.locator("[data-persona-model-line]")).toHaveText(status.reason ?? "");
  await shoot(settings, "11-rewrite-model-unusable-settings.png");
});
