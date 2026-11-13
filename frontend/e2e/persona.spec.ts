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
 * 2. 开人设、选一个 → 发一句（先说一句带引文的话、再提一处改动）→ 「回复」那一栏是改写的字、抬头「人设：沈砚」、用量多一行「人设回复」；点右下角「设定」
 *    切到原始回复（次一级颜色、按钮变「原始」）；改写还没交字时是「正在生成回复…」。
 * 3. 先开着发一轮，再关掉开关发同一句 → 没有人设那几样、没有改写那一次请求、对话请求次数和开着时一样、两轮的提议逐字相同。
 *    （刀：开着时显示原回复 → 红在 2；关着也画「人设：」抬头 → 红在 3。）
 * 4. 退回原回复两种：改写改动了引用的原文 / 改写没生成出来。
 * 5. 改写用的模型（作者 11-12 补）：设置页选一个 → 改写那一次发到它、主请求照旧对话模型；选的那一个不勾了 → 不发改写、显示原回复 + 后端那一句；设置页那一节也说。
 * 6. 人设描述不设上限（作者 11-12「人设应该允许长文本，不设置人设上限」，单子 order-persona-2）：设置那一类和开关是新名字「智能体人设」；
 *    贴进 5 万字能保存、刷新后逐字还在，计数只显示字数，输入框能滚动。（刀：前端照旧按 2000 拦 → 红在这一条。）
 *
 * 7. 「设定 / 原始」（作者 11-12 加、11-13 改名，单子 order-persona-3 / 3b，~~「原 / 设」~~；be 6c35d0d 起开人设时原回复照常以 TEXT_MESSAGE 推过来）：
 *    **按钮上的字 = 现在显示的那一版**（人设回复「设定」、原始回复「原始」），提示文字说点了会怎样。勾上「未改写完成前显示原文」时主请求期间原始回复流式、
 *    颜色比人设回复浅、按钮「原始」，改写开始自动切到人设回复、按钮「设定」；没勾时主请求期间是「正在生成回复…」、按钮「设定」，点一下看得到原文、按钮「原始」；
 *    两个气泡各切各的；刷新后都是「设定」；侧栏最窄 260px 时和「复制」并排不相交、同高、字一行。字后面跟一颗循环图标（作者 11-13 补），和字是同一颗按钮、点图标也能切。
 *    （刀：字改回两格对调 → 红在这几条；没勾也自动进原始回复 → 红在「没勾」那一条；切换影响到别的气泡 → 红在「两个气泡」那一条；去掉图标 → 红在这几条。）
 *
 * 截图在仓库的 `.tmp/persona/`：设置页关 / 开、编辑表单、人设回复 + 抬头、看原回复、正在生成回复、两种退回；改写用的模型 9–11；新名字 12、长描述 13；
 * 设置勾选框 p3-1；「设定 / 原始」p3b-1 – p3b-6（勾上时原始回复流式中、改写开始自动切到「设定」、同一个气泡手动点成「原始」、两个气泡一个「原始」一个「设定」、
 * 改写失败那一轮没有按钮、侧栏最窄时和「复制」并排）。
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
  showOriginalWhileRewriting: boolean;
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

test("开人设选一个：改写还没交字时「正在生成回复…」；回复是改写的字、抬头有名字、用量多一行；点「设定」切到原始回复、按钮变「原始」", async ({ page, world, provider }) => {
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

  // 气泡右下角那一颗（~~「查看原回复」文字按钮~~）：显示人设回复时写「设定」，点了切到原始回复、按钮变「原始」。
  // 原回复照常以 TEXT_MESSAGE 推过来（be 6c35d0d），画的是这一轮自己的文字段（两段：先说的那句、收尾那句）。
  await expect(first.getByRole("button", { name: SHOWING_PERSONA })).toHaveText("设定");
  await first.getByRole("button", { name: SHOWING_PERSONA }).click();
  await expect(first.locator("[data-persona-reply]")).toHaveCount(0);
  await expect(first.locator('[data-reply-text="original"]').first()).toContainText(LEAD);
  await expect(first).toContainText("收到（model-a）。");
  await expect(first).not.toContainText("（人设）");
  await expect(first.getByRole("button", { name: SHOWING_ORIGINAL })).toHaveText("原始");
  await shoot(first, "6-view-original.png");
  await first.getByRole("button", { name: SHOWING_ORIGINAL }).click();
  await expect(first.locator("[data-persona-reply]")).toContainText("（人设）");
  await expect(first.locator("[data-persona-view]")).toHaveText("设定");
});

/** 一处的字色（`rgb(r, g, b)`）→ 亮度（0–255，越大越浅）。原始回复那一版要比人设回复浅。 */
async function lightness(target: Locator): Promise<number> {
  const color = await target.evaluate((element) => getComputedStyle(element).color);
  const [r, g, b] = (color.match(/\d+/g) ?? ["0", "0", "0"]).map(Number);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * 「设定 / 原始」那一颗的名字（提示文字）：说点了会怎样（单子 order-persona-3b）。按钮上的字按字面断言（「设定」「原始」），不读产品里的常量——
 * 刀「两格对调」要红在这里。
 */
const SHOWING_PERSONA = "正在显示人设回复，点击切换为原始回复";
const SHOWING_ORIGINAL = "正在显示原始回复，点击切换为人设回复";
const toggleOf = (round: Locator): Locator => round.locator("[data-persona-view]");
/** 字后面那颗循环图标（作者 11-13 补；`CycleIcon`，`data-icon="cycle"`），在那颗按钮里面。 */
const cycleOf = (round: Locator): Locator => toggleOf(round).locator('svg[data-icon="cycle"]');
/** 截图前把焦点拿走：刚点过的那一颗还带着焦点，抬头那一行会多出焦点时才有的那几样。 */
const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
/** 这一颗现在的样子：显示哪一版、按钮上的字、名字；三样一起比，对不上一眼看得出是哪一样。 */
async function expectToggle(round: Locator, view: "persona" | "original", options?: { timeout?: number }): Promise<void> {
  const toggle = toggleOf(round);
  await expect(toggle).toHaveAttribute("data-persona-view", view, options);
  await expect(toggle).toHaveText(view === "persona" ? "设定" : "原始");
  await expect(toggle).toHaveAttribute("aria-label", view === "persona" ? SHOWING_PERSONA : SHOWING_ORIGINAL);
  await expect(toggle).toHaveAttribute("title", view === "persona" ? SHOWING_PERSONA : SHOWING_ORIGINAL);
  await expect(cycleOf(round)).toHaveCount(1);
}

test("「设定 / 原始」勾上（缺省）：主请求期间原始回复流式、颜色比人设回复浅、按钮「原始」；改写开始后自动切到人设回复、按钮「设定」；同一个气泡手动点回「原始」", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await useProvider(world, provider);
  await useShen(world);
  expect((await personas(world)).showOriginalWhileRewriting).toBe(true);
  await openWrite(page);
  // 设置页那一格：缺省勾上，字样不变（作者原话）。
  const settings = await openPersonaSettings(page);
  await expect(settings.getByRole("checkbox", { name: "未改写完成前显示原文" })).toBeChecked();
  await shoot(settings, "p3-1-setting-checkbox.png");
  await settings.getByRole("button", { name: "关闭项目设置" }).click();
  await page.getByRole("button", { name: "作品菜单" }).click();

  // 主请求停在闸上（吐完头一句）：原文那一句已经在气泡里、浅色，按钮「原始」。
  provider.hold();
  provider.holdPersona();
  const round = await send(page, provider);
  const original = round.locator('[data-reply-text="original"]').first();
  await expect(original).toContainText(LEAD.slice(0, 6), { timeout: 30_000 });
  await expectToggle(round, "original");
  await expect(round.locator("[data-persona-reply]")).toHaveCount(0);
  const originalLight = await lightness(original);
  await shoot(round, "p3b-1-original-streaming.png");

  // 主请求说完、改写开始：自动切到人设回复（改写那一次还停在闸上，是「正在生成回复…」），原文消失，按钮「设定」。
  provider.release();
  await expectToggle(round, "persona", { timeout: 30_000 });
  await expect(round.locator('[data-reply-text="original"]')).toHaveCount(0);
  await expect(round.locator("[data-persona-pending]")).toHaveText("正在生成回复…");
  await shoot(round, "p3b-2-auto-persona.png");
  provider.releasePersona();
  await done(page);
  await expect(round.locator("[data-persona-reply]")).toContainText("（人设）");
  await expectToggle(round, "persona");
  const personaLight = await lightness(round.locator("[data-persona-reply]"));
  expect(originalLight).toBeGreaterThan(personaLight + 20);

  // 同一个气泡手动点一下：原始回复、浅色、按钮「原始」；再点回「设定」。
  await toggleOf(round).click();
  await expectToggle(round, "original");
  await expect(round.locator("[data-persona-reply]")).toHaveCount(0);
  expect(await lightness(round.locator('[data-reply-text="original"]').first())).toBeGreaterThan(personaLight + 20);
  await blur(page);
  await shoot(round, "p3b-3-manual-original.png");
  await toggleOf(round).click();
  await expectToggle(round, "persona");
  await expect(round.locator("[data-persona-reply]")).toContainText("（人设）");
});

test("「设定 / 原始」没勾：主请求期间一直是「正在生成回复…」、按钮「设定」、不自动进原始回复；点了「原始」、再点「设定」；作者点过的照他点的，改写开始也不自动切", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await useProvider(world, provider);
  await useShen(world);
  await openWrite(page);
  // 设置页点掉那一格（走界面），后端那一格跟着变。
  const settings = await openPersonaSettings(page);
  await settings.getByRole("checkbox", { name: "未改写完成前显示原文" }).uncheck();
  await expect.poll(async () => (await personas(world)).showOriginalWhileRewriting).toBe(false);
  await settings.getByRole("button", { name: "关闭项目设置" }).click();
  await page.getByRole("button", { name: "作品菜单" }).click();

  provider.hold();
  provider.holdPersona();
  const round = await send(page, provider);
  await expect(round.locator("[data-persona-pending]")).toHaveText("正在生成回复…", { timeout: 30_000 });
  // 原文那一句其实已经流过来了，只是不显示（不自动进原始回复）。
  await page.waitForTimeout(500);
  await expectToggle(round, "persona");
  await expect(round.locator('[data-reply-text="original"]')).toHaveCount(0);
  // 点一下：看得到正在流的原文、按钮「原始」；再点：回到「正在生成回复…」、按钮「设定」。
  await toggleOf(round).click();
  await expect(round.locator('[data-reply-text="original"]').first()).toContainText(LEAD.slice(0, 6));
  await expectToggle(round, "original");
  // 再点一下，这次点在后面那颗图标上：字和图标是同一颗按钮，效果一样。
  await cycleOf(round).click();
  await expectToggle(round, "persona");
  await expect(round.locator("[data-persona-pending]")).toHaveText("正在生成回复…");
  await expect(round.locator('[data-reply-text="original"]')).toHaveCount(0);

  // 作者点成「原始」：主请求说完、改写开始也留在原始回复。
  await toggleOf(round).click();
  await expectToggle(round, "original");
  provider.release();
  provider.releasePersona();
  await done(page);
  await expectToggle(round, "original");
  await toggleOf(round).click();
  await expect(round.locator("[data-persona-reply]")).toContainText("（人设）");
  await expectToggle(round, "persona");
});

test("「设定 / 原始」只管这一个气泡：两轮里第一轮点成「原始」，第二轮照旧「设定」；刷新后都回到「设定」", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  // 截图 p3b-4 要两个气泡整个都在：侧栏顶上提议列表、上下文那两块占了大半高，这一条把窗口拉高，两轮不用滚就都在。
  await page.setViewportSize({ width: 1440, height: 2400 });
  await useProvider(world, provider);
  await useShen(world);
  await openWrite(page);
  const first = await send(page, provider);
  await done(page);
  const second = await send(page, provider, "再看看第三章那一句");
  await done(page);
  await expectToggle(first, "persona");
  await expectToggle(second, "persona");
  await toggleOf(first).click();
  await expectToggle(first, "original");
  await expectToggle(second, "persona");
  await expect(second.locator("[data-persona-reply]")).toContainText("（人设）");
  await blur(page);
  await shoot(sidebar(page).locator('[data-collab-view="live"]'), "p3b-4-two-bubbles.png");

  await openWrite(page);
  const after = rounds(page);
  await expect(after).toHaveCount(2, { timeout: 30_000 });
  for (const one of [after.nth(0), after.nth(1)]) {
    await expectToggle(one, "persona");
    await expect(one.locator("[data-persona-reply]")).toContainText("（人设）");
  }
});

test("「设定 / 原始」侧栏最窄 260px：按钮（含循环图标）和「复制」并排、两颗不相交、同高、字一行，都在气泡里；两种字都量、图标同一颗不转", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
  });
  await useProvider(world, provider);
  await useShen(world);
  provider.usage({ prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 });
  await openWrite(page);
  const round = await send(page, provider);
  await done(page);
  await expect(round.locator("[data-persona-reply]")).toContainText("（人设）");
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(260);

  type Box = { x: number; y: number; width: number; height: number };
  const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const inside = (inner: Box, outer: Box) => inner.x >= outer.x - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5;
  const measure = async () =>
    round.evaluate((article) => {
      const box = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      const toggle = article.querySelector("[data-persona-view]") as HTMLElement;
      const copy = article.querySelector("[data-round-foot] [data-copy-button]") as HTMLElement;
      const icon = toggle.querySelector('svg[data-icon="cycle"]') as SVGElement;
      // 字占几行：只量字那一段（图标不算），按字的框顶边分组数（折成两行就是 2）。
      const words = Array.from(toggle.childNodes).find((node) => node.nodeType === Node.TEXT_NODE) as Text;
      const range = document.createRange();
      range.selectNodeContents(words);
      const lines = new Set(Array.from(range.getClientRects()).map((rect) => Math.round(rect.top))).size;
      const wordsBox = range.getBoundingClientRect();
      return {
        article: box(article),
        toggle: box(toggle),
        copy: box(copy),
        icon: box(icon),
        words: { x: wordsBox.x, y: wordsBox.y, width: wordsBox.width, height: wordsBox.height },
        drawn: icon.outerHTML,
        turned: getComputedStyle(icon).transform,
        lines,
        spill: toggle.scrollWidth - toggle.clientWidth,
      };
    });
  const drawn: string[] = [];
  for (const view of ["persona", "original"] as const) {
    if (view === "original") await toggleOf(round).click();
    await expectToggle(round, view);
    const m = await measure();
    drawn.push(m.drawn);
    expect(m.turned, view).toBe("none");
    // 图标在按钮里、排在字后面、和字同一行（竖向中线对齐到 2px 以内），中间有一点空。
    const within = (inner: Box, outer: Box) =>
      inner.x >= outer.x - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y >= outer.y - 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;
    expect(within(m.icon, m.toggle), view).toBe(true);
    expect(m.icon.width, view).toBe(16);
    expect(m.icon.x - (m.words.x + m.words.width), view).toBeGreaterThan(1);
    expect(Math.abs(m.icon.y + m.icon.height / 2 - (m.words.y + m.words.height / 2)), view).toBeLessThanOrEqual(2);
    expect(m.lines, view).toBe(1);
    expect(m.spill, view).toBeLessThanOrEqual(0);
    expect(m.toggle.height, view).toBe(m.copy.height);
    expect(m.toggle.width, view).toBeGreaterThanOrEqual(m.copy.width);
    expect(overlap(m.toggle, m.copy), view).toBe(false);
    expect(m.toggle.x + m.toggle.width, view).toBeLessThanOrEqual(m.copy.x);
    expect(inside(m.toggle, m.article), view).toBe(true);
    expect(inside(m.copy, m.article), view).toBe(true);
    if (view === "persona") await shoot(round, "p3b-6-narrow.png");
  }
  // 两种状态同一颗图标（不换样子、不换方向）。
  expect(drawn[1]).toBe(drawn[0]);
  const [scrollWidth, clientWidth] = await sidebar(page)
    .locator('[data-collab-scroll="live"]')
    .evaluate((element) => [element.scrollWidth, element.clientWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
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
  await expect(second.locator("[data-persona-view]")).toHaveCount(0);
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
  await expect(round.locator("[data-persona-view]")).toHaveCount(0);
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
  // 改写没成：原回复就是正式答案，正常颜色、没有「设定 / 原始」那一颗（CONTROL 补定）。
  await expect(round.locator("[data-persona-view]")).toHaveCount(0);
  await expect(round.locator('[data-reply-text="original"]')).toHaveCount(0);
  await expect(round.getByRole("button", { name: SHOWING_PERSONA })).toHaveCount(0);
  await expect(round.getByRole("button", { name: SHOWING_ORIGINAL })).toHaveCount(0);
  expect(await lightness(round.getByText(LEAD.slice(0, 6)).first())).toBeLessThan(100);
  await shoot(round, "8-fallback-failed.png");
  await shoot(round, "p3b-5-rewrite-failed.png");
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
