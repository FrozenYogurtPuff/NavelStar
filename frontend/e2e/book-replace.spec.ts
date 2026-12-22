import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 全书替换（EXP-BATCH11 单 30；单子 `orders/order-fe-book-replace.md`，合同 `contracts/book-replace.json`）。真后端、样书，不拦网络（第三条只把
 * 一章正文那一笔存档压住一会儿，再原样放行）。
 *
 * 样书上先摆好一个书里别处都没有的名字「霍临渊」：
 * - 三章正文：第 3 章「青绫纸」里原来的三处「沈砚」换成它（这一章三个节拍盖着正文，第 2 拍整段在第一处后面；节拍范围按段重摆），
 *   第 4 章「南市」、第 5 章「火班」各一句；
 * - 一个章名：第 6 章改叫「霍临渊对质」；
 * - 一张设定卡：k5 卡名改成它，「人物」分类加一格任意值「出身」（「霍临渊旧部出身」）和一格单选「派系」（选项文字「霍临渊一系」）。
 *
 * 1. 只勾正文 + 设定卡：预览 7 处 5 项、单选那一格说一句；换完只有勾了的那几处变了（章名、单选选项文字没动），第 3 章的节拍还盖着原来那几段
 *    （按段比，不按偏移）；屏幕上开着的那一章跟着变；撤回一次全部回到换之前。
 * 2. 锁着的一章：缺省不勾、不换；勾上才换。
 * 3. 一章刚打的字还没存上（那一笔存档压着）时点替换：等那一笔存上才换——存上以后书比预览新了，重新预览、说一声；再点一次，那几个字在换完的书里。
 * 4. 预览之后书变了（别处又写了一处）：替换不换、一格不动，重新预览、说一声，数跟着变；再点一次全换。
 *
 * 截图在仓库的 `.tmp/book-replace/`：替换框、预览、锁着那一栏、撤回之后。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/book-replace");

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
test.use({ viewport: { width: 1440, height: 1000 } });

const NAME = "霍临渊";
const NEW = "霍渊";
/** 字段 id 都是合法的 ULID（后端校验）。 */
const ORIGIN = { id: "01M5RP0000000000000000CHSN", name: "出身", type: "text", options: [] };
const OPTION = { id: "01M5RP0000000000000000HXY1", label: `${NAME}一系` };
const OTHER_OPTION = { id: "01M5RP0000000000000000BYA2", label: "北衙" };
const FACTION = { id: "01M5RP0000000000000000PXFN", name: "派系", type: "single", options: [OPTION, OTHER_OPTION] };
const C4_TEXT = `${NAME}在南市等火班的人。`;
const C5_TEXT = `火班到时，${NAME}已经走了。`;
const C6_TITLE = `${NAME}对质`;
const REPLACE_STALE = "预览之后作品有改动，已重新预览，请确认后再替换。";

type Range = { start: number; end: number } | null;
type Book = {
  chapters: { id: string; title: string; text: string; beats: { id: string; range: Range }[] }[];
  concepts: { id: string; title: string; fieldValues?: Record<string, Record<string, unknown>> }[];
  cardCategories: { id: string; kind: string; name: string; fields?: { id: string; options?: { label: string }[] }[] }[];
};

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}

const book = async (world: World): Promise<Book> => (await api(world, "GET", "/work")) as Book;

/** 节拍盖着的那几个字（按段比：换完以后照样是那几段，只是里面的名字换了）。 */
const covered = (chapter: Book["chapters"][number]): (string | null)[] =>
  chapter.beats.map((beat) => (beat.range === null ? null : chapter.text.slice(beat.range.start, beat.range.end)));

/** 书里跟这一单有关的那几格。 */
async function facts(world: World) {
  const work = await book(world);
  const chapter = (id: string) => {
    const found = work.chapters.find((one) => one.id === id);
    if (found === undefined) throw new Error(`没有 ${id}`);
    return found;
  };
  const card = work.concepts.find((one) => one.id === "k5");
  const people = work.cardCategories.find((one) => one.kind === "concept" && one.name === "人物");
  return {
    c3: chapter("c3").text,
    beats: covered(chapter("c3")),
    c4: chapter("c4").text,
    c5: chapter("c5").text,
    c6Title: chapter("c6").title,
    cardTitle: card?.title,
    origin: Object.values(card?.fieldValues?.[ORIGIN.id] ?? {}),
    options: (people?.fields ?? []).find((one) => one.id === FACTION.id)?.options?.map((one) => one.label),
  };
}
type Facts = Awaited<ReturnType<typeof facts>>;

const swap = (value: string): string => value.replaceAll(NAME, NEW);

async function seed(world: World): Promise<Facts> {
  const work = await book(world);
  const c3 = work.chapters.find((one) => one.id === "c3")!;
  const words = covered(c3);
  const text = c3.text.replaceAll("沈砚", NAME);
  expect(text.split(NAME)).toHaveLength(4);
  await api(world, "PUT", "/chapters/c3/text", { text });
  // 节拍照原来那几段重摆（名字变长了，偏移跟着挪）。
  const ranges = c3.beats.map((beat, index) => {
    const was = words[index];
    if (was === null) return { beatId: beat.id, range: null };
    const now = was.replaceAll("沈砚", NAME);
    const start = text.indexOf(now);
    return { beatId: beat.id, range: { start, end: start + now.length } };
  });
  await api(world, "PUT", "/chapters/c3/beat-ranges", { ranges });
  await api(world, "PUT", "/chapters/c4/text", { text: C4_TEXT });
  await api(world, "PUT", "/chapters/c5/text", { text: C5_TEXT });
  await api(world, "PATCH", "/chapters/c6", { title: C6_TITLE });
  await api(world, "PATCH", "/concepts/k5", { title: NAME });
  const people = work.cardCategories.find((one) => one.kind === "concept" && one.name === "人物");
  if (people === undefined) throw new Error("样书里没有「人物」分类");
  await api(world, "PATCH", `/card-categories/${people.id}`, { fields: [ORIGIN, FACTION] });
  await api(world, "PUT", "/cards/concept/k5/field-values", { timePointId: null, values: { [ORIGIN.id]: `${NAME}旧部出身`, [FACTION.id]: OPTION.id } });
  const seeded = await facts(world);
  // 摆好的样子：第 3 章三处、第 2 拍在第一处后面；卡名、出身、单选选项都带着名字。
  expect(seeded.c3.indexOf(NAME)).toBeLessThan(seeded.c3.indexOf(seeded.beats[1]!));
  expect(seeded.cardTitle).toBe(NAME);
  expect(seeded.origin).toEqual([`${NAME}旧部出身`]);
  expect(seeded.options).toEqual([OPTION.label, OTHER_OPTION.label]);
  return seeded;
}

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const panel = (page: Page): Locator => page.locator("div.rounded-2xl").filter({ has: page.locator("[data-search-input]") });
const notice = (page: Page): Locator => page.locator("[data-replace-notice]");
const summary = (page: Page): Locator => page.locator("[data-replace-preview-list] > p").first();
const runButton = (page: Page): Locator => page.locator("[data-replace-run]");
const rowBox = (page: Page, name: string | RegExp): Locator => page.getByRole("checkbox", { name });

async function openChapter(page: Page, title: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText(title, { exact: true }).click();
  await expect(editor(page)).toBeVisible();
}

/** 全书搜索 → 「替换」：查找、替换为、范围（缺省只勾正文，`extra` 再勾几类）。 */
async function openReplace(page: Page, extra: readonly string[] = []) {
  await page.getByRole("button", { name: /搜索全书/ }).click();
  await page.locator("[data-search-input]").fill(NAME);
  await page.locator("[data-search-replace-toggle]").click();
  await page.getByRole("textbox", { name: "替换为", exact: true }).fill(NEW);
  await expect(page.locator('[data-replace-category="text"]')).toBeChecked();
  for (const key of extra) await page.locator(`[data-replace-category="${key}"]`).check();
}

async function preview(page: Page) {
  await page.locator("[data-replace-preview]").click();
  await expect(page.locator("[data-replace-preview-list]")).toBeVisible();
}

/** 光标放到正文里 `needle` 那几个字后面（同 `author-split-merge.spec.ts`）。 */
async function clickAfter(page: Page, needle: string) {
  const box = await editor(page).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + needle.length - 1);
      range.setEnd(node, at + needle.length);
      const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
      return { x: rect.right - 1, y: rect.top + rect.height / 2 };
    }
    throw new Error(`正文里没有「${needle}」`);
  }, needle);
  await page.mouse.click(box.x, box.y);
}

async function shoot(target: Locator, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("只勾正文 + 设定卡：预览的数对；换完只有勾了的那几处变了（章名、单选没动），节拍还盖着原来那几段，开着的那一章跟着变；撤回一次全部回到换之前", async ({
  page,
  world,
}) => {
  const seeded = await seed(world);
  await openChapter(page, "南市");
  await expect(editor(page)).toHaveText(C4_TEXT);
  await openReplace(page, ["concept"]);
  await shoot(panel(page), "1-replace-box.png");
  await preview(page);

  // 三章正文 3 + 1 + 1，卡名 1，出身 1；章名没勾、不列；单选那一格只说一句。
  await expect(summary(page)).toHaveText("共 7 处，5 项");
  await expect(rowBox(page, "替换章「青绫纸」的正文")).toBeChecked();
  await expect(rowBox(page, "替换章「南市」的正文")).toBeChecked();
  await expect(rowBox(page, "替换章「火班」的正文")).toBeChecked();
  await expect(rowBox(page, `替换设定「${NAME}」的卡名`)).toBeChecked();
  await expect(rowBox(page, new RegExp(`^替换设定「${NAME}」的出身`))).toBeChecked();
  await expect(page.locator("[data-replace-row]")).toHaveCount(5);
  await expect(page.locator("[data-replace-choice-note]")).toHaveText("单选 / 多选字段里有 1 处。单选 / 多选字段的选项文字不在这里替换，请前往分类设置修改。");
  await expect(runButton(page)).toHaveText("替换所选（7 处）");
  await shoot(panel(page), "2-preview.png");

  await runButton(page).click();
  await expect(notice(page)).toHaveText("已替换 7 处。");
  // 书：勾了的那几格换了；章名、单选的选项文字没动；第 3 章每一拍盖的还是原来那几段（里面的名字换了）。
  await expect.poll(() => facts(world)).toEqual({
    ...seeded,
    c3: swap(seeded.c3),
    beats: seeded.beats.map((words) => (words === null ? null : swap(words))),
    c4: swap(seeded.c4),
    c5: swap(seeded.c5),
    cardTitle: NEW,
    origin: seeded.origin.map((one) => swap(String(one))),
  });
  // 屏幕：开着的那一章是换完的那一份（整份重读过）；章树里那个章名没动。
  await expect(editor(page)).toHaveText(swap(C4_TEXT));
  await expect(tree(page).getByText(C6_TITLE, { exact: true })).toBeVisible();

  await page.locator("[data-replace-undo]").click();
  await expect(notice(page)).toHaveText("已撤回替换。");
  await expect.poll(() => facts(world)).toEqual(seeded);
  await expect(editor(page)).toHaveText(C4_TEXT);
  await shoot(panel(page), "4-undone.png");
});

test("锁着的一章：预览里单列、缺省不勾，替换时不换；勾上才换", async ({ page, world }) => {
  const seeded = await seed(world);
  await api(world, "POST", "/locks/toggle", { kind: "chapter", id: "c5" });
  await openChapter(page, "入司");
  await openReplace(page);
  await preview(page);
  await expect(summary(page)).toHaveText("共 5 处，3 项");
  const locked = page.locator("[data-replace-locked]");
  await expect(locked.locator("h3")).toHaveText("已锁定（默认不替换）");
  await expect(locked.getByRole("checkbox", { name: "替换章「火班」的正文" })).not.toBeChecked();
  await expect(rowBox(page, "替换章「青绫纸」的正文")).toBeChecked();
  await expect(runButton(page)).toHaveText("替换所选（4 处）");
  await shoot(panel(page), "3-locked.png");

  await runButton(page).click();
  await expect(notice(page)).toHaveText("已替换 4 处。");
  let now = await facts(world);
  expect(now.c3).toBe(swap(seeded.c3));
  expect(now.c4).toBe(swap(seeded.c4));
  expect(now.c5).toBe(seeded.c5);

  // 锁着的那一章还带着名字：再预览一次，作者自己勾上才换。
  await preview(page);
  await expect(summary(page)).toHaveText("共 1 处，1 项");
  await expect(runButton(page)).toBeDisabled();
  await locked.getByRole("checkbox", { name: "替换章「火班」的正文" }).check();
  await expect(runButton(page)).toHaveText("替换所选（1 处）");
  await runButton(page).click();
  await expect(notice(page)).toHaveText("已替换 1 处。");
  now = await facts(world);
  expect(now.c5).toBe(swap(seeded.c5));
});

test("一章刚打的字还没存上时点替换：等那一笔存上才换（存上以后书比预览新，重新预览、说一声）；再点一次，那几个字在换完的书里", async ({ page, world }) => {
  const seeded = await seed(world);
  await openChapter(page, "南市");
  // 第 4 章正文那一笔存档压在半路（后端还没收到），等用例放行，原样发出去。
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let saves = 0;
  await page.route("**/api/chapters/c4/text", async (route) => {
    if (route.request().method() === "PUT") {
      saves += 1;
      await held;
    }
    await route.fallback();
  });
  const words = "又添一句。";
  await clickAfter(page, "火班的人。");
  await page.keyboard.insertText(words);
  await expect.poll(() => saves, { timeout: 15_000 }).toBe(1);

  await openReplace(page);
  await preview(page);
  await expect(summary(page)).toHaveText("共 5 处，3 项");
  await runButton(page).click();
  await expect(runButton(page)).toHaveText("正在替换…");
  // 那一笔还压着：一处都不许换。
  await page.waitForTimeout(1500);
  let now = await facts(world);
  expect(now.c3).toBe(seeded.c3);
  expect(now.c4).toBe(seeded.c4);

  release();
  // 自己那一笔存上了，书比预览新：不拿旧预览换，重新预览、说一声。
  await expect(notice(page)).toHaveText(REPLACE_STALE);
  await expect.poll(async () => (await facts(world)).c4).toBe(`${C4_TEXT}${words}`);
  expect((await facts(world)).c3).toBe(seeded.c3);
  await expect(runButton(page)).toHaveText("替换所选（5 处）");
  await runButton(page).click();
  await expect(notice(page)).toHaveText("已替换 5 处。");
  now = await facts(world);
  expect(now.c4).toBe(swap(`${C4_TEXT}${words}`));
  expect(now.c3).toBe(swap(seeded.c3));
  expect(now.c5).toBe(swap(seeded.c5));
  await expect(editor(page)).toHaveText(swap(`${C4_TEXT}${words}`));
});

test("预览之后书变了（别处又写了一处）：一格不换，重新预览、说一声，数跟着变；再点一次全换", async ({ page, world }) => {
  const seeded = await seed(world);
  await openChapter(page, "入司");
  await openReplace(page);
  await preview(page);
  await expect(summary(page)).toHaveText("共 5 处，3 项");
  await expect(runButton(page)).toHaveText("替换所选（5 处）");

  const more = `${C4_TEXT}${NAME}又来了。`;
  await api(world, "PUT", "/chapters/c4/text", { text: more });
  await runButton(page).click();
  await expect(notice(page)).toHaveText(REPLACE_STALE);
  await expect(summary(page)).toHaveText("共 6 处，3 项");
  // 没有半换：三章都还是原来那样。
  let now = await facts(world);
  expect(now.c3).toBe(seeded.c3);
  expect(now.c4).toBe(more);
  expect(now.c5).toBe(seeded.c5);

  await expect(runButton(page)).toHaveText("替换所选（6 处）");
  await runButton(page).click();
  await expect(notice(page)).toHaveText("已替换 6 处。");
  now = await facts(world);
  expect(now.c3).toBe(swap(seeded.c3));
  expect(now.c4).toBe(swap(more));
  expect(now.c5).toBe(swap(seeded.c5));
});

test("换完关掉搜索再打开：「撤回替换」还在、说撤的是哪一次，点了照样撤回；历史里那一份写明是全书替换、带旧词新词（FINDWRITE 第 5 节）", async ({ page, world }) => {
  const seeded = await seed(world);
  await openChapter(page, "南市");
  await openReplace(page);
  await preview(page);
  await runButton(page).click();
  await expect(notice(page)).toHaveText(/^已替换 \d+ 处。$/);

  // 关掉搜索那一层（面板整个卸掉），再打开、切到替换。
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-search-input]")).toHaveCount(0);
  await page.getByRole("button", { name: /搜索全书/ }).click();
  await page.locator("[data-search-replace-toggle]").click();
  await expect(page.locator("[data-replace-undo]")).toBeVisible();
  await expect(page.locator("[data-replace-last]")).toHaveText(`上一次全书替换：「${NAME}」→「${NEW}」`);
  await page.locator("[data-replace-undo]").click();
  await expect(notice(page)).toHaveText("已撤回替换。");
  await expect.poll(() => facts(world)).toEqual(seeded);
  await expect(page.locator("[data-replace-undo]")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 历史：那一份叫「全书替换前：「旧」→「新」」，签「替换前」。
  await railItem(page, "历史").click();
  await expect(page.getByText(`全书替换前：「${NAME}」→「${NEW}」`, { exact: true }).first()).toBeVisible();
});
