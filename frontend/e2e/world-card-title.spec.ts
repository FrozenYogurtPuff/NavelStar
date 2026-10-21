import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 世界观卡的标题整条显示（作者 10-21：「世界观卡的标题应该显示全，修改」，截图里「木漏日漫画喫茶（网…」被右边登场 / 退场那一块挡住一半），
 * 连同顺手那三处（作者 10-21 转来的使用意见第 9、10 条，作者 10-21 问的故事线模板入口）。真后端、真浏览器，不拦网络。
 *
 * - 设定卡：标题一行字、显示上折行——放一个二三十个字的名字，框里字全在、折成两行以上、不压着登场 / 退场那一块；接着打字框长高，删短缩回
 *   一行；回车不换行，粘贴「甲\n乙」存成「甲 乙」，撤销一步回去；刷新照样整条。认 `field-sizing` 和不认（注入样式压成 `fixed`，同
 *   `browser-fallbacks.spec.ts`）各跑一遍。
 * - 参考资料：同一个框；「何时参考」底下那句怎么写。live 画改名那一格（设定卡、参考资料）整条、折行。
 * - 「N 字」悬停说怎么数；故事线抬头那枚模板小签不悬停就看得见，点开加一个字段、存下、刷新还在；进 live 再打开说一句为什么改不了。
 *
 * 截图在 `.tmp/world-card-title/`。
 */

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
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

test.use({ viewport: { width: 1440, height: 900 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/world-card-title");

/** 照作者截图那种名字：二三十个字，38px 的标题那一格一行放不下。 */
const LONG = "木漏日漫画喫茶（网咖）：枫睡的地方，包夜便宜，前台的阿姨没敢说不收";
const COUNT_RULE = "按字符数：去掉空格和换行，标点也算。";
const USE_WHEN_HINT = "用顿号隔开几个关键词，比如：弹幕、直播、舆论。写成一整句匹配不上。";
const LOCKED = "live mode 正在看提议，这里先只能看；退出 live mode 再改。";
const CARD = { id: null, at: null, description: null, exists_from: null, exists_until: null, title: null, card_type: null, fields: null, aliases: null, rationale: "e2e" };

type Book = { concepts: { id: string; title: string }[]; materials: { id: string; title: string }[]; lines: { id: string; fields: { name: string; type: string }[] }[] };

async function book(page: Page, world: World): Promise<Book> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as Book;
}

async function patch(page: Page, world: World, path: string, data: unknown) {
  const response = await page.request.patch(`${world.baseURL}/api${path}`, { data });
  expect(response.ok(), `PATCH ${path} → ${response.status()}`).toBe(true);
}

/** 认不认 `field-sizing`：不认就在页面脚本跑之前挂一条样式，把这几格标题压成 `fixed`（同不认的浏览器一挂上就是这个样子）。 */
async function withoutFieldSizing(page: Page) {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = 'textarea[aria-label="设定标题"], textarea[aria-label="参考资料标题"] { field-sizing: fixed !important; }';
      document.head.append(style);
    });
  });
}

const main = (page: Page) => page.locator("[data-world-main]");
const cardRow = (page: Page, id: string) => page.locator(`[data-world-list] [data-setting-row="${id}"]`);
const conceptTitle = (page: Page) => main(page).getByRole("textbox", { name: "设定标题", exact: true });
const materialTitle = (page: Page) => main(page).getByRole("textbox", { name: "参考资料标题", exact: true });
const tree = (page: Page) => page.getByRole("tree", { name: "故事线大纲" });
const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "故事线设置" });

async function openConcept(page: Page, id: string) {
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await cardRow(page, id).click();
}

/**
 * 标题那一格此刻的样子：什么元素、字全不全在框里（`scrollHeight ≤ clientHeight`、不横着滚）、几行、算出来的 `field-sizing`、行内写没写高度，
 * 和登场 / 退场那一块（设定卡才有）两个框交不交。
 */
async function titleShape(target: Locator) {
  return target.evaluate((node) => {
    const el = node as HTMLElement;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const lineHeight = parseFloat(style.lineHeight);
    const range = el.closest("[data-world-main]")?.querySelector("[data-existence-row]")?.getBoundingClientRect() ?? null;
    const overlaps =
      range !== null && rect.left < range.right && range.left < rect.right && rect.top < range.bottom && range.top < rect.bottom;
    return {
      tag: el.tagName,
      fits: el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1,
      lines: Math.round(el.clientHeight / lineHeight),
      clientHeight: el.clientHeight,
      lineHeight,
      fieldSizing: style.getPropertyValue("field-sizing"),
      inlineHeight: el.style.height,
      overlaps,
      rightOfRange: range === null ? null : rect.right <= range.left + 0.5,
    };
  });
}

async function shoot(page: Page, name: string, target: Locator) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  // 底下浮着的协作框压在中间那一栏下半截上：截之前藏一下，截完放回来（只是截图）。
  const hide = (hidden: boolean) =>
    page.evaluate((on) => {
      for (const dock of document.querySelectorAll<HTMLElement>("[data-collab-dock], [data-collab-fab]")) dock.style.visibility = on ? "hidden" : "";
    }, hidden);
  await hide(true);
  try {
    await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
  } finally {
    await hide(false);
  }
}

/** 鼠标停到这个元素正中，指针底下那个元素往上找到的第一个 `title`（浏览器悬停出的就是它）。 */
async function titleUnderPointer(page: Page, target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("量不到那个元素");
  const x = found.x + found.width / 2;
  const y = found.y + found.height / 2;
  await page.mouse.move(x, y);
  return page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest("[title]")?.getAttribute("title") ?? null, [x, y]);
}

for (const fallback of [false, true]) {
  const way = fallback ? "不认 field-sizing（兜底）" : "认 field-sizing";
  test(`${way}：设定卡长标题整条显示、折行、不压着登场退场那一块；打字长高、删短缩回；回车不换行、粘贴换行变空格、撤销一步；刷新照样`, async ({ page, world }) => {
    if (fallback) await withoutFieldSizing(page);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: world.baseURL });
    await patch(page, world, "/concepts/k3", { title: LONG });
    await page.goto("/");
    await openConcept(page, "k3");
    const title = conceptTitle(page);
    await expect(title).toHaveValue(LONG);

    // 字全在框里要等一拍：不认的那条路是 JS 写高（挂上时写一次，网页字体下完再写一次，`fieldSizingFallback.ts`）。
    await expect.poll(async () => (await titleShape(title)).fits, "字全在框里（不比字矮、不横着滚）").toBe(true);
    let shape = await titleShape(title);
    expect(shape.fieldSizing, "这一遍走的是哪条路").toBe(fallback ? "fixed" : "content");
    expect(shape.tag, "~~单行 input~~：一行起步、跟着字长高的框").toBe("TEXTAREA");
    expect(shape.fits, "字全在框里（不比字矮、不横着滚）").toBe(true);
    expect(shape.lines, "放不下一行，折成两行以上").toBeGreaterThanOrEqual(2);
    expect(shape.overlaps, "不压着登场 / 退场那一块").toBe(false);
    expect(shape.rightOfRange, "登场 / 退场那一块照旧在它右边").toBe(true);
    if (!fallback) expect(shape.inlineHeight, "认的浏览器里一笔高度都不写").toBe("");
    await shoot(page, `1-concept-long${fallback ? "-fallback" : ""}.png`, main(page));

    // 刷新：照样整条。
    await page.reload();
    await openConcept(page, "k3");
    await expect(title).toHaveValue(LONG);
    await expect.poll(async () => (await titleShape(title)).fits).toBe(true);
    shape = await titleShape(title);
    expect(shape.lines).toBeGreaterThanOrEqual(2);
    const tall = shape.clientHeight;

    // 接着打字：框跟着长高。
    await title.click();
    await title.evaluate((node) => {
      const field = node as HTMLTextAreaElement;
      field.setSelectionRange(field.value.length, field.value.length);
    });
    await page.keyboard.type("，第30—31章三天热饭，第31章吉冈小姐退房了");
    await expect.poll(async () => (await titleShape(title)).clientHeight).toBeGreaterThan(tall);
    expect((await titleShape(title)).fits).toBe(true);

    // 删短：缩回一行。
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("木漏日");
    await expect.poll(async () => (await titleShape(title)).lines).toBe(1);
    expect((await titleShape(title)).fits).toBe(true);

    // 回车：不换行，失焦；书里没有换行。
    await page.keyboard.press("Enter");
    await expect(title).not.toBeFocused();
    await expect.poll(async () => (await book(page, world)).concepts.find((one) => one.id === "k3")?.title).toBe("木漏日");
    await expect(title).toHaveValue("木漏日");

    // 粘贴「甲\n乙」：存成「甲 乙」；撤销一步回到粘贴之前。
    await page.evaluate(() => navigator.clipboard.writeText("甲\n乙"));
    await title.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("ControlOrMeta+V");
    await expect(title).toHaveValue("甲 乙");
    await expect.poll(async () => (await book(page, world)).concepts.find((one) => one.id === "k3")?.title).toBe("甲 乙");
    await page.keyboard.press("ControlOrMeta+Z");
    await expect(title).toHaveValue("木漏日");
  });
}

test("参考资料：长标题同一个框，整条、折行；「何时参考」底下一句怎么写", async ({ page, world }) => {
  await patch(page, world, "/materials/m1", { title: LONG });
  await page.goto("/");
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await page.getByRole("button", { name: "参考资料", exact: true }).click();
  await page.locator("[data-world-list]").getByText(LONG).first().click();
  const title = materialTitle(page);
  await expect(title).toHaveValue(LONG);
  const shape = await titleShape(title);
  expect(shape.tag).toBe("TEXTAREA");
  expect(shape.fits).toBe(true);
  expect(shape.lines).toBeGreaterThanOrEqual(2);
  // 「何时参考」底下那一句，平常就看得到（不是占位字：填了字它照样在）。
  const useWhen = main(page).getByLabel("何时参考");
  await expect(useWhen).not.toHaveValue("");
  const hint = main(page).locator("[data-use-when-hint]");
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText(USE_WHEN_HINT);
  await expect(useWhen).toHaveAttribute("aria-describedby", (await hint.getAttribute("id")) ?? "");
  await shoot(page, "2-material-long.png", main(page));
});

test("live：AI 改名（设定卡、参考资料）那一格画前后，也整条显示、折行", async ({ page, world }) => {
  test.setTimeout(180_000);
  await proposeToolRounds(world, {
    threadId: "e2e-world-card-title",
    chapterId: "c3",
    rounds: [
      [
        { tool: "propose_card", args: { ...CARD, action: "rename", id: "k3", title: LONG } },
        { tool: "propose_material", args: { action: "edit", id: "m1", title: LONG, body: null, use_when: null, after_id: null, rationale: "e2e" } },
      ],
    ],
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("complementary", { name: "统一侧边栏" }).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const bar = page.locator("[data-live-bar]");
  await expect(bar.getByText("待处理 2 条", { exact: true })).toBeVisible({ timeout: 60_000 });
  await bar.getByRole("button", { name: "进入 live mode" }).click();
  const capsule = page.getByRole("group", { name: "live mode 导航" });

  const concept = main(page).locator("[data-live-card-title]");
  await expect(concept).toBeVisible({ timeout: 30_000 });
  let shape = await titleShape(concept);
  expect(shape.fits, "改名那一格：字全在框里、不横着滚").toBe(true);
  expect(shape.lines, "放不下一行，折行").toBeGreaterThanOrEqual(2);
  expect(shape.overlaps, "不压着登场 / 退场那一块").toBe(false);
  await shoot(page, "3-live-concept-rename.png", main(page));

  await capsule.getByRole("button", { name: "下一处", exact: true }).click();
  const material = main(page).locator("[data-live-material-title]");
  await expect(material).toBeVisible({ timeout: 30_000 });
  shape = await titleShape(material);
  expect(shape.fits).toBe(true);
  expect(shape.lines).toBeGreaterThanOrEqual(2);
  await shoot(page, "4-live-material-rename.png", main(page));
});

test("「N 字」悬停说怎么数：正文抬头、目录那一章", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const heading = page.getByRole("heading", { name: "青绫纸" });
  const header = heading.locator("xpath=..").locator("span").filter({ hasText: /^\d+ 字$/ });
  await expect(header).toBeVisible();
  expect(await titleUnderPointer(page, header), "正文抬头那个字数").toBe(COUNT_RULE);
  const row = page.getByRole("complementary").first().getByRole("button", { name: /青绫纸/ }).first();
  const rowCount = row.locator("span").filter({ hasText: /^\d+$/ }).last();
  await expect(rowCount).toBeAttached();
  expect(await rowCount.getAttribute("title"), "目录那一章的字数").toBe(COUNT_RULE);
});

test("故事线模板入口：不悬停就看得到线名后面那枚小签 → 点开加一个字段 → 存下 → 刷新还在；进 live 再打开说一句为什么改不了", async ({ page, world }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(tree(page)).toBeVisible();
  await page.mouse.move(2, 2);
  const chip = (lineId: string) => tree(page).locator(`[data-line-template="${lineId}"]`);
  // 不悬停：小签和齿轮都看得见（算出来的不透明度，连外面那几层）。
  const opacity = (target: Locator) =>
    target.evaluate((node) => {
      let value = 1;
      for (let at: Element | null = node; at !== null; at = at.parentElement) value *= Number(getComputedStyle(at).opacity);
      return value;
    });
  await expect(chip("l2")).toBeVisible();
  await expect(chip("l2")).toHaveText("＋ 节点模板");
  expect(await opacity(chip("l2")), "小签不靠悬停").toBe(1);
  expect(await opacity(page.getByRole("button", { name: "设置故事线「北衙旧案」" })), "齿轮不靠悬停").toBe(1);
  await shoot(page, "5-line-template-chip.png", tree(page));

  // 点小签 → 设置框 → 加一个字段「伏笔」→ 存下。
  await chip("l2").click();
  await expect(settingsDialog(page).locator("[data-story-line-name]")).toHaveText("北衙旧案");
  await settingsDialog(page).getByRole("button", { name: "＋ 加字段" }).click();
  await page.keyboard.type("伏笔");
  // 「完成」关框：打着的字段名也存下（模板那一块离开那一块才交那一笔，关框同离开）。
  await settingsDialog(page).getByRole("button", { name: "完成" }).click();
  await expect.poll(async () => (await book(page, world)).lines.find((one) => one.id === "l2")?.fields.map((field) => field.name)).toEqual(["伏笔"]);
  await expect(chip("l2")).toHaveText("自定义模板 · 1 个字段");

  // 刷新：还在。
  await page.reload();
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(chip("l2")).toHaveText("自定义模板 · 1 个字段");

  // 进 live（AI 提一条改节点正文的），再打开：框顶上说为什么改不了。
  await proposeToolRounds(world, {
    threadId: "e2e-world-card-title-live",
    chapterId: "c3",
    rounds: [[{ tool: "propose_plan_node", args: { action: "edit_body", id: "n1", line_id: null, parent_id: null, after_id: null, title: null, body: "以夜试入职。", rationale: "e2e" } }]],
  });
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("complementary", { name: "统一侧边栏" }).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const bar = page.locator("[data-live-bar]");
  await expect(bar.getByText("待处理 1 条", { exact: true })).toBeVisible({ timeout: 60_000 });
  await bar.getByRole("button", { name: "进入 live mode" }).click();
  await expect(tree(page)).toBeVisible({ timeout: 30_000 });
  await chip("l2").click();
  await expect(settingsDialog(page).getByText(LOCKED)).toBeVisible();
  await expect(settingsDialog(page).getByRole("textbox", { name: "作用描述" })).toHaveAttribute("readonly", "");
  await shoot(page, "6-line-settings-live.png", settingsDialog(page));
});
