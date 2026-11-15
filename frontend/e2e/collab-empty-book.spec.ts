import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { startEchoWorld, type World } from "./lib/world";
import { backToDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";

/**
 * 空书也能协作（作者 2026-10-01：「刚创建的书为什么不显示协作框，要求允许显示协作框进行协作哈，包括没有章节的时候，右侧也应该
 * 有协作侧边栏。没有上下文嵌入的条目你就留空」）。
 *
 * 真后端、真新建的空包（`backend.seed` 不带 `--sample`），模型换成 `backend/e2e_fixture.py` 的回声模型（`echo-server`）：每一轮
 * 回「收到：<那一句>（这一轮钉在哪）」，后半句读的是**后端真拼给模型的那段开场**——浏览器里读到「钉在整本书上」，说明前端发的焦点、
 * 后端拼的那一句是同一条链。没有 `page.route`，没有拦网络。
 *
 * 新建书 → 创作页右边协作栏在 → 发一句 → 回答出来 → 再说一句 → 建第一章 → 同一条对话接着发 → 抬头上两种焦点都在（只在第一轮
 * 和换了焦点的那一轮印）；重开页面从目录点回这一条，三轮从库里读回来同一个规矩。截图 `.tmp/collab-empty-book/`。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startEchoWorld();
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/collab-empty-book");

const Q1 = "这本书想写一个巡夜人的故事，先帮我理一理。";
const Q2 = "主角先从哪儿出场比较好？";
const Q3 = "这一章就从他第一次巡夜写起。";

function sidebar(page: Page): Locator {
  return page.getByRole("complementary", { name: "统一侧边栏" });
}

/** 正在说的那一条里，问了 `question` 的那一轮（认的是作者自己那句话，不按先后取）。 */
function roundOf(page: Page, question: string): Locator {
  return sidebar(page).locator("article[data-round-index]").filter({ hasText: question });
}

async function send(page: Page, box: Locator, question: string): Promise<void> {
  await box.fill(question);
  await page.getByRole("button", { name: "发送" }).click();
}

/** 截图之前把会动的停住：鼠标挪开（悬停底色）、过渡冻结由 `animations: "disabled"` 管。 */
async function shoot(page: Page, name: string): Promise<void> {
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("空书：右栏在、发一句有回答、建第一章后同一条接着说，历史里整本书和那一章都在", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto("/");

  // 起点：一章都没有。中间照旧是那一句，右边协作那一栏在（~~没章这一支不画右栏~~），目录那句话说「从这里开始」。
  await expect(page.getByText("这个作品还没有任何卷章")).toBeVisible();
  await expect(sidebar(page)).toBeVisible();
  await expect(
    sidebar(page).getByText("这本书还没有过协作记录。在下面写下想问的，第一条就从这里开始。"),
  ).toBeVisible();
  await shoot(page, "1-empty-book-write.png");

  // 目录抬头上那颗「＋ 新对话」：进一条还没建的新对话，抬头那一行小字是「整本书」。
  await sidebar(page).getByRole("button", { name: "＋ 新对话" }).click();
  // ~~整本书~~：作者 11-15「「整本书」->「全书」」（`WHOLE_BOOK`）。
  await expect(sidebar(page).locator("header").getByText("全书", { exact: true })).toBeVisible();
  const wholeBookBox = page.getByRole("textbox", { name: "对这本书说点什么" });
  await expect(wholeBookBox).toBeVisible();

  await send(page, wholeBookBox, Q1);
  await expect(sidebar(page).getByText(`收到：${Q1}（这一轮钉在整本书上）`)).toBeVisible();
  await send(page, wholeBookBox, Q2);
  await expect(sidebar(page).getByText(`收到：${Q2}（这一轮钉在整本书上）`)).toBeVisible();

  // 故事计划页：同一格协作跟过去（换页不卸），这一条对话还在。
  await railItem(page, "故事线").click();
  await expect(sidebar(page).getByText(`收到：${Q2}（这一轮钉在整本书上）`)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "对这本书说点什么" })).toBeVisible();
  await shoot(page, "2-empty-book-plan.png");
  await railItem(page, "正文").click();

  // 建第一章（空书上唯一的建章入口）。光标落到这一章上，焦点跟着换：输入框说回「这一章」。
  await page.getByRole("button", { name: "建第一章" }).click();
  // 建出来叫「未命名」，左栏那一行是章名框（2026-10-05 起同「＋ 添加章」；~~叫「新的一章」、正文抬头进编辑态~~）：敲名字回车。
  const chapterName = page.getByRole("textbox", { name: "第1章章名" });
  await expect(chapterName).toBeFocused();
  await page.keyboard.type("序章");
  await page.keyboard.press("Enter");
  await expect(chapterName).toHaveCount(0);
  const chapterBox = page.getByRole("textbox", { name: "对这一章说点什么" });
  await expect(chapterBox).toBeVisible();
  await expect(page.getByText("这个作品还没有任何卷章")).toHaveCount(0);
  await send(page, chapterBox, Q3);
  await expect(sidebar(page).getByText(`收到：${Q3}（这一轮钉在一章上）`)).toBeVisible();

  /*
    同一条对话里三轮，各带各的焦点（前两轮整本书，第三轮那一章）。抬头只在第一轮和换了焦点的那一轮印钉在哪（CONTROL
    2026-10-01 返修）：第 1 轮「整本书」、第 2 轮和上一轮一样只有号与时间、第 3 轮那一章。
  */
  await expectFocusPrinted(page);
  await shoot(page, "3-first-chapter-same-thread.png");

  // 库里：一条对话、三轮，焦点逐轮落下来（`round.focus_json`）；目录那一行认第一轮的「整本书」。
  const threads = (await (await page.request.get(`${world.baseURL}/api/agent/threads`)).json()) as {
    threadId: string;
    focus: Record<string, unknown>;
    roundCount: number;
  }[];
  expect(threads).toHaveLength(1);
  expect(threads[0].focus).toEqual({ kind: "work" });
  expect(threads[0].roundCount).toBe(3);
  expect(threads[0].threadId).toMatch(/^work~/);
  const thread = (await (
    await page.request.get(`${world.baseURL}/api/agent/threads/${encodeURIComponent(threads[0].threadId)}`)
  ).json()) as { rounds: { userMessage: string; focus: Record<string, unknown> }[] };
  const chapters = (await (await page.request.get(`${world.baseURL}/api/work`)).json()) as {
    chapters: { id: string }[];
  };
  expect(thread.rounds.map((round) => [round.userMessage, round.focus])).toEqual([
    [Q1, { kind: "work" }],
    [Q2, { kind: "work" }],
    [Q3, { kind: "chapter", id: chapters.chapters[0].id }],
  ]);

  // 重开：从目录点回这一条（那一行的小字是「整本书」），三轮从库里读回来，抬头同一个规矩。单 32 起重开回到原来开着的这一条里：等开页那一下落定、
  // 先点「历史」回目录，再看那一行（`lib/openThread.ts`）。
  await page.reload();
  await backToDirectory(page, sidebar(page));
  const row = sidebar(page).getByRole("button", { name: new RegExp(Q1) });
  await expect(row).toBeVisible();
  await expect(row.getByText("全书", { exact: true })).toBeVisible();
  await row.click();
  await expectFocusPrinted(page);
});

/** 第 1 轮印「整本书」，第 2 轮（焦点同上一轮）只有号与时间，第 3 轮（换到了第一章）印那一章。 */
async function expectFocusPrinted(page: Page): Promise<void> {
  await expect(roundOf(page, Q1).locator("[data-round-focus]")).toHaveText("全书");
  await expect(roundOf(page, Q2)).toBeVisible();
  await expect(roundOf(page, Q2).locator("[data-round-focus]")).toHaveCount(0);
  await expect(roundOf(page, Q2).getByText(/^第 2 轮 · /)).toBeVisible();
  await expect(roundOf(page, Q3).locator("[data-round-focus]")).toContainText("序章");
}
