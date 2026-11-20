import { DatabaseSync } from "node:sqlite";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readBeatsFromDisk, readChapterTextFromDisk } from "./lib/db";
import { startSampleWorld, type World } from "./lib/world";
import { historyArea, historyPage, leaveHistory, openBookHistory, openChapterInTree, pickOpenCopy, railItem } from "./lib/nav";

/**
 * 「只恢复当前章」走后端一趟（EXP-BATCH4 B2 前端那一半，单子 order-fe-history-takeback；后端 be-history 3276d62，合同 `contracts/history-take-back.json`）。
 * 作者 11-15 起那一颗并进历史页单项 · 章卡片上的「只恢复当前项」（单子 order-history-settings-pages），从正文按钮条「本章历史」进去；本事、确认框、回执一样不少。
 *
 * ~~前端两步：`POST /history` 存「还原前」→ `PUT /chapters/{id}/text`~~——那一路不经节拍：exp 第四批的场景，「青绫纸」开头写三段再拿回存的那一份，正文回去了，
 * 节拍还停在新稿的位置上（「雨停」从下一段中间开始）。现在一条 `POST /history/{v}/chapters/{id}/take-back`，正文和节拍一趟写回那一份的样子。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README 第 1 条）。样例书第 3 章「青绫纸」三拍：b4 雨停、b5 未拆的信、b6 南市火光。
 * 「那一份之后才建的节拍」照后端的路由直接建（`POST /chapters/c3/beats`，准备场景用，同 `beat-delete.spec.ts` 直接问后端），建完重新打开页面。
 * 截图放 `.tmp/history-take-back/`：回执那一句、没落位的那一拍。
 */
const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/history-take-back");
const CHAPTER = "青绫纸";
const LABEL = "开头写三段之前";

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

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const saveStatus = (page: Page): Locator => page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
const beatRow = (page: Page, id: string): Locator => page.locator(`[data-beat-row="${id}"]`);
const CHARACTER_COUNT_RULE = "按字符数：去掉空格和换行，标点也算。";
/** 章树里节拍那一行报的字数（`characterCount > 0` 才画那一格：没落位的节拍不报）。 */
const beatCount = (page: Page, id: string): Locator => beatRow(page, id).locator(`button[title="${CHARACTER_COUNT_RULE}"]`);

async function openChapter3(page: Page) {
  await railItem(page, "正文").click();
  // 刷新以后标签页摆回的就是第 3 章：已经在这一章就不点（点当前章那一行是收起节拍，`openChapterInTree`）。
  await openChapterInTree(page, CHAPTER);
  await expect(beatRow(page, "b4")).toBeVisible();
}

/** 历史页「全书」那一半（存版本用）。~~正文按钮条 ▤「查看历史版本」开面板~~：▤ 换成「本章历史」（落到单项 · 这一章，作者 11-15）。 */
async function openHistory(page: Page): Promise<Locator> {
  return openBookHistory(page);
}

/**
 * 离开历史页：点图标栏「正文」回去。~~按 Esc 直到它关上（面板在存 / 拿回的路上不收 Esc，满负载时那一下被吞掉）~~——历史 11-15 起是一页，换页没有那一道闸。
 */
async function closeHistory(page: Page) {
  await leaveHistory(page);
}

/** 手动保存一个版本，名字照给的写（列表栏抬头那颗「手动保存」；~~面板顶栏 `header` 里那颗~~）。 */
async function saveManual(history: Locator, label: string) {
  await history.locator("[data-save-origin='header']").click();
  const name = history.getByRole("textbox", { name: "版本名称" });
  await name.fill(label);
  await name.press("Enter");
  await expect(history.getByRole("status")).toHaveText("已保存。");
}

/**
 * 回正文页（还停在第 3 章）、点正文按钮条「本章历史」→ 历史页单项 · 第 3 章；在那个版本的卡片上按「只恢复当前项」、确认；回 `historyArea`。
 * ~~在面板里切到「本章」那一档、选中那一份、按底下「只恢复当前章」~~——作者 11-15：「本章」那一档拿掉，「只拿回这一章」并进单项 · 章卡片上的「只恢复当前项」；
 * 走的还是那一条（确认框照旧是「恢复当前章确认」，`POST /history/{v}/chapters/{id}/take-back`）。卡片按标题认（手动保存的版本标题就是它的名字）。
 */
async function takeBack(page: Page): Promise<Locator> {
  await railItem(page, "正文").click();
  await page.getByRole("button", { name: "本章历史", exact: true }).click();
  // 第二回拿回：上一回开的「单项 · 第 3 章」那一页还开着（作者 11-19 多开，单子 order-1119-layout-text D 第 2 条：点到已经开着的弹小列表，点头一行切过去，`pickOpenCopy`）。
  await pickOpenCopy(page);
  const timeline = historyPage(page).locator("[data-item-timeline='chapter:c3']");
  // 认抬头那一行里的标题（展开的那一张里还有逐字对照，按字找可能撞上）。
  const card = timeline.locator("[data-item-card]").filter({ has: page.locator("button[aria-expanded]").getByText(LABEL, { exact: true }) });
  await card.locator("[data-take-back-chapter]").click();
  const confirm = page.getByRole("dialog", { name: "恢复当前章确认" });
  await confirm.getByRole("button", { name: "只恢复当前章" }).click();
  await expect(confirm).toBeHidden();
  return historyArea(page);
}

/** 磁盘上这一章此刻的正文，和每个节拍盖的字（范围是 UTF-16 下标，同 JS 的 `slice`）；没落位是 `null`。 */
function coveredOnDisk(world: World): { text: string; beats: { id: string; title: string; words: string | null }[] } {
  const text = readChapterTextFromDisk(world.packagePath, CHAPTER);
  const beats = readBeatsFromDisk(world.packagePath, CHAPTER).map((beat) => ({
    id: beat.id,
    title: beat.title,
    words: beat.rangeStart === null || beat.rangeEnd === null ? null : text.slice(beat.rangeStart, beat.rangeEnd),
  }));
  return { text, beats };
}

/** 光标放到这一章最前面、焦点进正文。 */
async function caretAtStart(page: Page) {
  await editor(page).evaluate((root) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode();
    if (first === null) getSelection()!.collapse(root, 0);
    else getSelection()!.collapse(first, 0);
  });
}

/** 光标放到这一章末尾、焦点进正文。 */
async function caretAtEnd(page: Page) {
  await editor(page).evaluate((root) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) last = node as Text;
    if (last === null) getSelection()!.collapse(root, 0);
    else getSelection()!.collapse(last, last.data.length);
  });
}

/** 测试自己的一条连接占住写锁（同 `save-reliability.spec.ts`、后端 `test_plan.py`）：这期间产品的写存不上。 */
function holdWriteLock(world: World): () => void {
  const db = new DatabaseSync(join(world.packagePath, "work.sqlite3"), { timeout: 5_000 });
  db.exec("BEGIN IMMEDIATE");
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    db.exec("ROLLBACK");
    db.close();
  };
}

/**
 * 存那一份之前先在这一章末尾补一句、等它落盘：今天第一笔写，后端先打一份「当天第一次改动前」，存下的那一份和它比改了这一章，「本章」那一档里才有它
 * （「本章」只列和上一份比改了这一章的那几份；一笔不写就存，那一份不在那一档里）。
 */
async function touchChapter(page: Page, world: World) {
  const before = readChapterTextFromDisk(world.packagePath, CHAPTER);
  await caretAtEnd(page);
  await page.keyboard.insertText("存这一份之前补的一句。");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toBe(`${before}存这一份之前补的一句。`);
  await expect(saveStatus(page)).toHaveText("已保存");
}

/** 那一份之后才建的那一拍的 id（后端要 ULID）。 */
const LATER_BEAT = "01JCB0H7X5Q2M8N4R6T9V3W1YZ";

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("「青绫纸」开头写三段再拿回存的那一份：三个节拍盖的字和存那一份时一模一样；之后建的那一拍字没了——回执里说它没落位、章树那一行不报字数、磁盘上范围空着", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  await page.goto("/");
  await openChapter3(page);
  await touchChapter(page, world);
  const saved = coveredOnDisk(world);
  expect(saved.beats.map((beat) => beat.id)).toEqual(["b4", "b5", "b6"]);
  expect(saved.beats.every((beat) => beat.words !== null && beat.words.length > 0)).toBe(true);

  let history = await openHistory(page);
  await saveManual(history, LABEL);
  await closeHistory(page);

  // 开头另起三段（exp 第四批 B2 那个场景）：先在最前面回车空出一行、挪上去再写。
  // ~~字落在「雨停」前面、不归它，节拍跟着往后挪，盖的字照旧~~——单 36（EXP-BATCH16 · R14，作者 11-10）起「在一个节拍第一段段首回车、再回上一行打的，
  // 也归这个节拍（同拆段）」：这三段归了「雨停」。要「那一份之后章首多了三段、不归任何节拍」，作者自己把「雨停」的起点拖回它原来那一段（下面，拖节拍边界
  // 那一路），拿回那一份的判据一句不改。
  // ~~光标放在第一段开头直接打~~：打进去的字落在「雨停」的第一段里，那一拍把它吞进去、照旧从 0 开始。
  await caretAtStart(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.insertText("新开头一。");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("新开头二。");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("新开头三。");
  await expect
    .poll(() => {
      const now = readChapterTextFromDisk(world.packagePath, CHAPTER);
      return now.startsWith("新开头一。") && now.includes("新开头三。") && now.endsWith(saved.text);
    }, { timeout: 15_000 })
    .toBe(true);
  await expect(saveStatus(page)).toHaveText("已保存");
  const written = readChapterTextFromDisk(world.packagePath, CHAPTER);
  const prefix = written.slice(0, written.length - saved.text.length);
  // 新写的三段归了「雨停」（单 36 规矩 2）。把「雨停」的起点把手拖到它原来那一段（「雨落到第三更才停」）上：三段让出来、不归任何节拍。
  await expect.poll(() => coveredOnDisk(world).beats.find((beat) => beat.id === "b4")?.words?.startsWith("新开头一。") ?? false).toBe(true);
  await page.getByRole("button", { name: "调整节拍「雨停」的正文范围" }).click();
  const startHandle = page.getByRole("slider", { name: "调整节拍「雨停」起始段落" });
  await expect(startHandle).toBeVisible();
  const grip = (await startHandle.boundingBox())!;
  const target = await editor(page).evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf("雨落到第三更才停");
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
      return rect.top + rect.height / 2;
    }
    throw new Error("正文里没有「雨落到第三更才停」");
  });
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, target, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => coveredOnDisk(world).beats, { timeout: 15_000 }).toEqual(saved.beats);

  // 那一份之后才建的一拍，圈住新写的三段：那一份里没有这几个字，拿回以后它该没落位。
  const created = await fetch(`${world.backendBase}/chapters/c3/beats`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: LATER_BEAT, position: 3, title: "新开头", range: { start: 0, end: prefix.trimEnd().length } }),
  });
  expect(created.ok, await created.clone().text()).toBe(true);
  expect(coveredOnDisk(world).beats.find((beat) => beat.id === LATER_BEAT)?.words).toBe(prefix.trimEnd());
  await page.reload();
  await openChapter3(page);
  await expect(beatCount(page, LATER_BEAT)).toBeVisible();

  history = await takeBack(page);

  // 回执：拿回的是哪一份、「还原前」存在哪一行，再说那一拍没落位。
  const status = history.getByRole("status");
  await expect(status).toContainText(`已从「${LABEL}」恢复当前章。恢复前的内容已保存为版本「还原前 · `);
  await expect(status).toContainText("节拍「新开头」在该版本中没有对应的正文，未定位。");
  await shoot(page, "take-back-receipt.png");

  // 磁盘：正文是那一份的；三拍盖的字和存那一份时一模一样；后建的那一拍还在、范围空着。
  const after = coveredOnDisk(world);
  expect(after.text).toBe(saved.text);
  expect(after.beats.filter((beat) => beat.id !== LATER_BEAT)).toEqual(saved.beats);
  expect(after.beats.find((beat) => beat.id === LATER_BEAT)).toEqual({ id: LATER_BEAT, title: "新开头", words: null });

  // 屏幕：离开历史页（~~关掉面板~~），章树里那一拍还在、不报字数（没落位）；三拍照旧报。
  await closeHistory(page);
  await expect(beatRow(page, LATER_BEAT)).toBeVisible();
  await expect(beatCount(page, LATER_BEAT)).toHaveCount(0);
  for (const id of ["b4", "b5", "b6"]) await expect(beatCount(page, id)).toBeVisible();
  await expect(editor(page)).not.toContainText("新开头一。");
  await beatRow(page, LATER_BEAT).scrollIntoViewIfNeeded();
  await shoot(page, "take-back-unplaced-beat.png");
});

test("拿回之前有一笔没存上（写锁占着，刚打的字存失败挂着）：拦住、一条不发，说「没有拿回：…」；存上以后再拿回，拿回来的那一份不被那一笔盖掉", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  const takeBacks: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/take-back")) takeBacks.push(request.url());
  });
  await page.goto("/");
  await openChapter3(page);
  await touchChapter(page, world);
  const saved = coveredOnDisk(world);
  let history = await openHistory(page);
  await saveManual(history, LABEL);
  await closeHistory(page);

  const words = "这一句还没存进去。";
  const release = holdWriteLock(world);
  try {
    await caretAtEnd(page);
    await page.keyboard.insertText(words);
    // 正文这一路撞上写锁，等 1 秒回 503 `write_busy`（单 7 · L6；~~回 500，不是 503 write_busy~~）：横条说没存进包里；前端写队列按「忙」挂着、过一会儿自己再试（2、4、8 秒退避）。
    await expect(page.getByRole("alert")).toContainText(`正文「第3章 ${CHAPTER}」还没存进包里`, { timeout: 20_000 });

    history = await takeBack(page);
    await expect(
      history.getByText("无法恢复：有改动未保存。请先保存再恢复，否则未保存的改动会被覆盖，版本「还原前」中也不会有这些改动。"),
    ).toBeVisible();
    // 放空一拍再数：拿回那一条一个都没发，磁盘上还是存那一份时的样子。
    await page.waitForTimeout(1_000);
    expect(takeBacks).toEqual([]);
    expect(readChapterTextFromDisk(world.packagePath, CHAPTER)).toBe(saved.text);
  } finally {
    release();
  }

  /*
    放开写锁以后那一笔存上，再拿回。两条路都走得通，哪一条先到不一定：前端写队列按「忙」自己再试（单 7 · L6 起撞写锁 1 秒就回 503 `write_busy`），
    先存上了横条和「重试保存」跟着没了；还没轮到它再试时「重试保存」还在，点一下。~~只等「重试保存」去点~~：自动重试先存上的那几次等它等到超时
    （be-low 390a828 上十次红六次，be 报告 l7b「六」）。所以：「重试保存」在就点，盘上存上了就往下——等的是盘上那一笔，不是那颗按钮。
  */
  const retry = history.getByRole("button", { name: "重试保存" });
  await expect
    .poll(
      async () => {
        const onDisk = readChapterTextFromDisk(world.packagePath, CHAPTER);
        // 还没存上、按钮还在：点一下（点的那一下它可能刚好没了——自动重试先到——那就算了，接着等盘上）。
        if (onDisk !== `${saved.text}${words}` && (await retry.isVisible())) await retry.click({ timeout: 2_000 }).catch(() => undefined);
        return onDisk;
      },
      { timeout: 60_000 },
    )
    .toBe(`${saved.text}${words}`);
  history = await takeBack(page);
  await expect(history.getByRole("status")).toContainText(`已从「${LABEL}」恢复当前章`);
  expect(takeBacks).toHaveLength(1);
  expect(readChapterTextFromDisk(world.packagePath, CHAPTER)).toBe(saved.text);
  // 自动重试那几拍（2、4 秒……）都过去：没有哪一笔排在后面把拿回来的盖掉；屏幕上也是拿回来的那一份。
  await page.waitForTimeout(7_000);
  expect(readChapterTextFromDisk(world.packagePath, CHAPTER)).toBe(saved.text);
  expect(coveredOnDisk(world).beats).toEqual(saved.beats);
  await closeHistory(page);
  await expect(editor(page)).not.toContainText(words);
});
