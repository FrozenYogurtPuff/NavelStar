import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { proposeToolRounds, startDecideWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * AI 改稿不盖作者后来写的字（EXP-BATCH2 单 2 · H1，单子 order-fe-h1-no-overwrite；合同 `contracts/no-overwrite.json`）。
 *
 * 真后端、真浏览器，不拦网络（README 第 1 条）。AI 那一条走产品的 `propose_text_change`（先 `read_chapter`，再 `replace_range` 第 2–3 段，`proposeToolRounds` 真跑 `/agent/chat`），
 * 后端记下那两段原文（`paragraph_texts`）。之后作者在正文里动第 2–3 段、存下：
 *
 * 1. 改了第 3 段 → 卡上「原文已变」+ 那一句（第 3 段在提议之后改过、按「覆盖应用」会换掉哪几段）+「覆盖应用」。作者说「可以，采纳吧」，照作者的话拍板的确定模型
 *    （`startDecideWorld`）调 `decide_proposals` 采纳它 → 后端自己判成原文已变、AI 那一路不写（D-1，`needs_author`）→ 正文没变、卡还在、模型说的是合同里那一句；
 *    页面那只手一笔都不报（~~替 AI 按的那只手不按、报回去的每一笔都带 `needs_author`、报到后端收下为止（HAND30）~~——正文两类第 4 批搬到了后端采纳，单子
 *    order-adopt-b4；那只手报 needs_author 那一路还在 `ai-decide.test.tsx` / `aiDecisions.test.ts` 拿名单外的类守着）。
 * 2. 在第 2、3 段之间加了一段 → 卡上点出多了一段、会换掉现在的第 2–4 段 → 作者自己按「覆盖应用」：换掉的正好是卡上说的那几段（多出来的那一段也换掉，原来的第 3 段
 *    不会留在改写后面）。
 *
 * 截图（单子要的两张）在仓库的 `.tmp/fe-h1-shots/`：改了一段的卡、插了一段的卡。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startDecideWorld();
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
// 高一点：样例书第 3 章整章摆得下、不压在底下浮着的协作栏后面（点正文那几下）。两倍像素给截图。
test.use({ viewport: { width: 1440, height: 1300 }, deviceScaleFactor: 2 });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-h1-shots");
const CONTRACT = JSON.parse(readFileSync(resolve(HERE, "../../contracts/no-overwrite.json"), "utf8")) as {
  needsAuthor: { code: string; why: string };
};

const THREAD = "e2e-no-overwrite";
/** 样书第 3 章「青绫纸」的第 2、3、4 段（`backend/seed/sample_work.json`，段与段之间隔一行空行）。 */
const P2 = "信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时摸过同样的一批。";
const P3 = "「大人。」值夜的伍长把灯笼又举高了一寸，「南市方向有火光。按旧例，该报火班，不该报我们。」";
const P4 = "「报。」沈砚把信收进袖里，「先报火班，再报我。」";
const REWRITE = "青绫纸是北衙内库的东西，他三年前抄档时摸过。伍长举着灯笼进来，说南市起了火。";
const AUTHOR_LINE = "火光映得廊下一片红。";
const INSERTED = "沈砚把纸凑到灯下，又看了一遍封口。";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page): Locator => sidebar(page).locator('article[data-round-index="0"] [data-proposed-item-id] li[data-fold-block]').first();
const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const saveStatus = (page: Page): Locator => page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);

/**
 * AI 那一条：「替换第 2–3 段」（走产品的 `propose_text_change`，后端记下那两段原文）。同真模型先 `read_chapter` 读这一章：这一轮没读到第 2–3 段就提，
 * 后端退回、给全文（be-h1 c696834），清单上记不下。
 */
async function seed(world: World): Promise<string> {
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: THREAD,
    chapterId: "c3",
    rounds: [[{ tool: "read_chapter", args: { chapter_id: "c3" } }, {
      tool: "propose_text_change",
      args: {
        chapter_id: "c3",
        action: "replace_range",
        from_paragraph: 2,
        to_paragraph: 3,
        head: [...P2].slice(0, 12).join(""),
        new_text: REWRITE,
        rationale: "两段并成一段",
      },
    }]],
  });
  if (itemId === undefined) throw new Error("「替换第 2–3 段」没记进清单（后端退回了？）");
  return itemId;
}

/** 开书、到第 3 章、从历史目录进这条对话：卡流过来（收着的卡上是理由和逐字对比，不写落点话）、还是照原样能「应用」。 */
async function open(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(card(page)).toContainText("两段并成一段", { timeout: 30_000 });
  await expect(card(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled();
}

/** 光标放到正文里 `needle` 那几个字后面（先把那一行滚到正文滚动区上三分之一处：底下浮着协作栏）。 */
async function clickAfter(page: Page, needle: string) {
  const box = await editor(page).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + needle.length - 1);
      range.setEnd(node, at + needle.length);
      let scroller = (root as HTMLElement).parentElement;
      while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
      if (scroller !== null) {
        const frame = scroller.getBoundingClientRect();
        scroller.scrollTop += range.getBoundingClientRect().top - (frame.top + frame.height / 3);
      }
      const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
      return { x: rect.right - 1, y: rect.top + rect.height / 2 };
    }
    throw new Error(`正文里没有「${needle}」`);
  }, needle);
  await page.mouse.click(box.x, box.y);
  await expect(editor(page)).toBeFocused();
}

async function shoot(target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.scrollIntoViewIfNeeded();
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const disk = (world: World) => readChapterTextFromDisk(world.packagePath, "青绫纸");

test("改了第 3 段：卡上原文已变 + 那一句 +「覆盖应用」；作者说「可以，采纳吧」→ AI 不替他按，报回去带 needs_author，模型说合同那一句，正文没变、卡还在", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  await seed(world);
  await open(page);

  // 作者在第 3 段末尾添一句，存下。
  await clickAfter(page, "不该报我们。」");
  await page.keyboard.insertText(AUTHOR_LINE);
  await expect.poll(() => disk(world), { timeout: 15_000 }).toContain(`${P3}${AUTHOR_LINE}`);
  await expect(saveStatus(page)).toHaveText("已保存");

  await expect(card(page)).toContainText("原文已变", { timeout: 15_000 });
  await expect(card(page).locator("[data-card-drift-note]")).toHaveText(
    "第 3 段在提议之后改过。按「覆盖应用」会换掉现在的第 2–3 段，改过的字也会一起换掉。",
  );
  await expect(card(page).getByRole("button", { name: "覆盖应用", exact: true })).toBeVisible();
  await shoot(card(page), "edited-paragraph-card.png");

  const before = disk(world);
  // 报没成那几笔只记下来、最后再断（只听不拦）：等它的话，替 AI 按下去了（不报）就卡在这里，红不到「正文没变」那一句上。每一笔记下带的 code、后端收没收下。
  const misses: Promise<{ code?: unknown; accepted?: unknown }>[] = [];
  page.on("response", (response) => {
    const request = response.request();
    if (request.method() !== "POST" || !request.url().includes("/decisions/")) return;
    const { code } = JSON.parse(request.postData() ?? "{}") as { code?: unknown };
    misses.push(
      response
        .json()
        .then((body: { accepted?: unknown }) => ({ code, accepted: body.accepted }))
        .catch(() => ({ code, accepted: undefined })),
    );
  });
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("可以，采纳吧");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  // 这一轮说完：确定模型把 decide_proposals 回的那一句原样说出来（`e2e_fixture._decide_model`）——采纳了是「已采纳「…」」，前端那只手报没成是
  // 「没采纳成：…」（`agent._await_adoption`），后端名单里的类没成是「没采纳：…」。
  const reply = sidebar(page).locator('article[data-round-index="1"]');
  await expect(reply).toContainText(/已采纳「|没采纳/, { timeout: 45_000 });

  // 正文没变（作者添的那一句还在、AI 的改写没进来），卡还在、还是「覆盖应用」。先放空一拍：写入链是异步出门的。
  await page.waitForTimeout(1_000);
  expect(disk(world)).toBe(before);
  expect(disk(world)).not.toContain(REWRITE);
  await expect(card(page).getByRole("button", { name: "覆盖应用", exact: true })).toBeVisible();
  await expect(card(page)).not.toContainText("已采纳");
  // 模型拿到的是合同里那一句（后端认 code、不看 why），原样说出来。~~「作者那边 30 秒内没有执行，现在算没采纳」~~（HAND30：报在后端登记在等之前，
  // 回 `accepted: false` 被丢，后端白等 30 秒）。
  await expect(reply).toContainText(CONTRACT.needsAuthor.why);
  // 记账放最后：报回去的每一笔都带合同里的 code；报到后端收下为止（`aiDecisions.ts` 的 `reportUntilHeard`）——最后一笔收下、前面的都是没收下，收下以后
  // 不再报。~~恰好一笔~~：后端还没登记在等时那一笔回 `accepted: false`，隔一拍再报（闲着的机器上 10 次里也撞上过 2 次，`worker-out/hand30/rep-cf623e7`）。
  // ~~报回去的每一笔都带合同里的 code、报到后端收下为止~~：正文第 4 批搬到了后端采纳（单子 order-adopt-b4），`decide_proposals` 在后端判、AI 那一路回
  // needs_author，不等页面那只手——页面一笔 `/decisions/` 都不报（报了就是那只手还在替正文按）。
  const heard = await Promise.all(misses);
  expect(heard).toEqual([]);
});

test("在第 2、3 段之间加了一段：卡上点出多了一段、会换掉现在的第 2–4 段；作者按「覆盖应用」→ 换掉的正好是那几段，原来的第 3 段不留在改写后面", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  await seed(world);
  await open(page);

  // 作者在第 2 段末尾按回车、写一段新的，存下。
  await clickAfter(page, "摸过同样的一批。");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(INSERTED);
  await expect.poll(() => disk(world), { timeout: 15_000 }).toContain(`${P2}\n${INSERTED}`);
  await expect(saveStatus(page)).toHaveText("已保存");

  await expect(card(page)).toContainText("原文已变", { timeout: 15_000 });
  await expect(card(page).locator("[data-card-drift-note]")).toHaveText(
    "第 2、3 段之间多了一段。按「覆盖应用」会换掉现在的第 2–4 段，多出来的那一段也会一起换掉。",
  );
  await shoot(card(page), "inserted-paragraph-card.png");

  await card(page).getByRole("button", { name: "覆盖应用", exact: true }).click();
  await expect(card(page)).toContainText("已采纳", { timeout: 15_000 });
  await expect.poll(() => disk(world), { timeout: 15_000 }).toContain(REWRITE);
  const after = disk(world);
  expect(after).not.toContain(P2);
  expect(after).not.toContain(INSERTED);
  expect(after).not.toContain(P3);
  expect(after).toContain(`${REWRITE}\n\n${P4}`);
});
