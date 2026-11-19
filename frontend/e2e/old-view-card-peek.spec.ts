import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 显示旧版时卡上收着的两行（OLDPREVIEW，作者 11-19「先合，小毛病接着修」；单子 order-1119-followups-be 第 ③ 节）。
 *
 * AI 提议删最后一段，删的那一截是「上一段末尾那一处接缝 + 这一段」（DELBLANK），卡上那两行就是「↵↵这一段的字」。胶囊条上选「显示旧版 −」，
 * 每一枚删掉的换行各换一行，~~两行里只剩两枚「↵」，那一段的字到了第三行、被收起来了~~。现在两行预览开头那几枚不画，直接从那一段的字摆起；
 * 点「展开」以后照画（逐字对照不能少记号）。
 *
 * 真包、真后端、真浏览器，AI 真提（`proposeToolRounds` 走 `/agent/chat`），进 live、切显示旧版都照作者那样点（同 `diff-view-modes.spec.ts`）。
 * 样书第 3 章「青绫纸」七段、段与段之间都空一行；第 4 章「南市」原来是空的，先写进四段不空行的字。两种章 × 删第一段 / 中间一段 / 最后一段：
 *
 * - 删最后一段：显示旧版时两行预览里看得到那一段的头几个字（量真排版：那几个字的下沿在预览露出来的那一截里），预览不从「↵」起；展开以后那几枚照画。
 * - 删第一段 / 中间一段（接缝在字后面）：那几枚照画（同改前）。
 * - 插入一段、换掉一段那两类卡：只核看得见、照量一遍记下来。
 *
 * 每一张卡在显示对照、显示旧版两档下量到的（预览里的字、高度、几行、每一枚记号画没画）写进 `.tmp/old-view-card-peek/facts-*.json`：
 * 刀那一趟拿改前、改后两份逐条比——只该有「删最后一段 · 显示旧版」那几条不一样。截图（显示旧版下那张卡）同目录。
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
test.use({ viewport: { width: 1440, height: 1000 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/old-view-card-peek");

/** 第 4 章「南市」写进去的四段，段与段之间不空行。 */
const PLAIN = [
  "南市的火是从一间纸铺烧起来的，火班赶到时半条街已经亮了。",
  "沈砚站在街口，看纸灰一片一片往北飘。",
  "伍长问要不要把巡夜司的人也调过来，他没有答。",
  "他想起袖里那封信，封口用的也是这样的纸。",
];
const CHAPTERS = {
  spaced: { id: "c3", title: "青绫纸", seam: "\n\n" },
  plain: { id: "c4", title: "南市", seam: "\n" },
} as const;
type Shape = keyof typeof CHAPTERS;

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const capsule = (page: Page): Locator => page.getByRole("group", { name: "审阅提议导航" });
const picker = (page: Page): Locator => page.getByRole("button", { name: /^diff 怎么看：/ });
const card = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"]`).first();
const peek = (page: Page, itemId: string): Locator => card(page, itemId).locator("[data-card-peek]");

async function chapterText(world: World, chapterId: string): Promise<string> {
  const response = await fetch(`${world.backendBase}/work`);
  const work = (await response.json()) as { chapters: { id: string; text: string }[] };
  return work.chapters.find((chapter) => chapter.id === chapterId)?.text ?? "";
}

/** 这一章的段：第 4 章先写进那四段（只写正文，这一章没有节拍）。 */
async function paragraphsOf(world: World, shape: Shape): Promise<string[]> {
  const { id, seam } = CHAPTERS[shape];
  if (shape === "plain") {
    const response = await fetch(`${world.backendBase}/chapters/${id}/text`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: PLAIN.join(seam) }),
    });
    expect(response.ok, await response.clone().text()).toBe(true);
  }
  const text = await chapterText(world, id);
  const paragraphs = text.split(seam);
  // 前提：照这一种接缝切开，每一截都是一段（没有别的换行）。
  for (const one of paragraphs) expect(one.trim() !== "" && !one.includes("\n"), JSON.stringify(one)).toBe(true);
  return paragraphs;
}

/** 打开那一章、进这一条对话、进审阅提议（同 `diff-view-modes.spec.ts`），等到那张卡收着的两行出来。 */
async function enterLive(page: Page, shape: Shape, itemId: string): Promise<void> {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(CHAPTERS[shape].title, { exact: true }).click();
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(page.locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  await page.getByRole("button", { name: "进入审阅提议" }).click();
  await expect(capsule(page).locator("span.tabular-nums")).toHaveText("1/1");
  await expect(peek(page, itemId)).toBeVisible();
}

const LABEL = { compare: "显示对照", new: "显示新版 +", old: "显示旧版 −" } as const;

/** 点开胶囊条上那颗、选一档（同 `diff-view-modes.spec.ts` 的 `choose`）。 */
async function choose(page: Page, view: keyof typeof LABEL): Promise<void> {
  await picker(page).click();
  const menu = page.getByRole("menu", { name: "diff 怎么看" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitemradio", { name: new RegExp(LABEL[view].replace("+", "\\+")) }).click();
  await expect(menu).toHaveCount(0);
  await expect(picker(page)).toHaveAccessibleName(`diff 怎么看：${LABEL[view]}`);
  // 显示对照时页面根上不挂这一格（`useDiffViewOnPage`）。
  expect(await page.evaluate(() => document.documentElement.getAttribute("data-diff-view"))).toBe(view === "compare" ? null : view);
}

type Facts = {
  /** 预览里看得见的字（`innerText`：不画的那几枚不算）。 */
  text: string;
  height: number;
  /** 预览里那一串排下来有几行（露出来的只有两行）。 */
  lines: number;
  /** 预览里每一枚删掉的 / 加上的换行画没画。 */
  marks: boolean[];
  added: boolean[];
  /** `head` 那几个字的下沿离预览顶端多远；露出来的那一截有多高。 */
  headBottom: number | null;
  clip: number;
};

/** 量那张卡收着的两行（真排版）。 */
async function peekFacts(target: Locator, head: string): Promise<Facts> {
  return target.evaluate((element, wanted) => {
    const box = element.getBoundingClientRect();
    // 那几个字可能被逐字 diff 切在几截里（替换时新旧两段有几个字相同）：把每一截字接起来找，range 从头一截跨到末一截。记号（↵）不算字。
    const nodes: { node: Text; from: number }[] = [];
    let joined = "";
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.parentElement as HTMLElement | null)?.closest("[data-newline]")) continue;
      nodes.push({ node: node as Text, from: joined.length });
      joined += node.textContent ?? "";
    }
    const locate = (offset: number, end: boolean) => {
      const hit = [...nodes].reverse().find((one) => (end ? one.from < offset : one.from <= offset)) ?? nodes[0];
      return { node: hit.node, offset: offset - hit.from };
    };
    const at = wanted === "" ? -1 : joined.indexOf(wanted);
    let headBottom: number | null = null;
    if (at !== -1) {
      const start = locate(at, false);
      const end = locate(at + wanted.length, true);
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      headBottom = Math.max(...Array.from(range.getClientRects()).map((rect) => rect.bottom)) - box.top;
    }
    const drawn = (kind: string) => Array.from(element.querySelectorAll<HTMLElement>(`[data-newline="${kind}"]`)).map((mark) => mark.checkVisibility());
    return {
      text: (element as HTMLElement).innerText,
      height: box.height,
      lines: Math.round(element.scrollHeight / parseFloat(getComputedStyle(element).lineHeight)),
      marks: drawn("removed"),
      added: drawn("added"),
      headBottom,
      clip: element.clientHeight,
    };
  }, head);
}

function record(slug: string, facts: Record<string, Facts>): void {
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(resolve(SHOTS, `facts-${slug}.json`), `${JSON.stringify(facts, null, 1)}\n`);
}

async function shoot(page: Page, itemId: string, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await card(page, itemId).locator("li[data-fold-block]").first().screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const head4 = (text: string): string => [...text].slice(0, 4).join("");

for (const shape of ["spaced", "plain"] as const) {
  for (const where of ["last", "first", "middle"] as const) {
    const label = `${shape === "spaced" ? "段间空一行" : "段间不空行"}的章删${where === "last" ? "最后一段" : where === "first" ? "第一段" : "中间一段"}`;
    test(`显示旧版 · ${label}：两行预览里看得到那一段的头几个字${where === "last" ? "，不从换行记号起；展开以后那几枚照画" : "，接缝那几枚照画（同改前）"}`, async ({ page, world }) => {
      test.setTimeout(120_000);
      const paragraphs = await paragraphsOf(world, shape);
      const at = where === "first" ? 1 : where === "last" ? paragraphs.length : Math.ceil(paragraphs.length / 2);
      const deleted = paragraphs[at - 1];
      const head = head4(deleted);
      const { id } = CHAPTERS[shape];

      const [[itemId]] = await proposeToolRounds(world, {
        threadId: `e2e-old-view-peek-${shape}-${where}`,
        chapterId: id,
        rounds: [
          [
            { tool: "read_chapter", args: { chapter_id: id } },
            {
              tool: "propose_text_change",
              args: { chapter_id: id, action: "delete_range", from_paragraph: at, to_paragraph: at, head: [...deleted].slice(0, 12).join(""), new_text: "", rationale: "这一段多余" },
            },
          ],
        ],
      });
      await enterLive(page, shape, itemId);
      const compare = await peekFacts(peek(page, itemId), head);
      await choose(page, "old");
      const old = await peekFacts(peek(page, itemId), head);
      record(`${shape}-delete-${where}`, { compare, old });
      await shoot(page, itemId, `${shape}-delete-${where}-old.png`);

      // 显示对照：那几枚都画着（本来就和字排在一行）。
      expect(compare.marks.length).toBeGreaterThan(0);
      expect(compare.marks.every(Boolean)).toBe(true);
      // 显示旧版：那一段的头几个字在露出来的两行里。
      expect(old.headBottom, JSON.stringify(old)).not.toBeNull();
      expect(old.headBottom ?? Infinity, JSON.stringify(old)).toBeLessThanOrEqual(old.clip + 0.5);
      if (where === "last") {
        // 预览从那一段的字起，不从「↵」起；开头那几枚不画。
        expect(old.text.startsWith(head), JSON.stringify(old)).toBe(true);
        expect(old.marks.some(Boolean), JSON.stringify(old)).toBe(false);
        // 展开以后（不在那两行里）那几枚照画。
        await card(page, itemId).getByRole("button", { name: "展开", exact: true }).first().click();
        await expect
          .poll(() =>
            card(page, itemId).evaluate((element) =>
              Array.from(element.querySelectorAll<HTMLElement>('[data-newline="removed"]'))
                .filter((mark) => mark.closest("[data-card-peek]") === null)
                .map((mark) => mark.checkVisibility()),
            ),
          )
          .toEqual(Array(compare.marks.length).fill(true));
        await shoot(page, itemId, `${shape}-delete-${where}-old-open.png`);
      } else {
        expect(old.marks.every(Boolean), JSON.stringify(old)).toBe(true);
      }
    });
  }
}

/*
 * ③ 补（CONTROL 11-19）：段间空一行的章里 AI 插一段，插进去的那一截是「↵↵这一段的字」（AINOBLANK），加上的换行本来就真换一行——~~显示对照下
 * 两行里只剩两枚绿「↵」、那一段的字到了第三行被收起来~~。显示对照、显示新版两档两行里看得到那一段的头几个字、不从「↵」起；显示旧版绿的整截
 * 不画（作者 10-15「去掉所有绿项」），同改前；展开以后那两枚照画。插在第一段前面（开头不是换行）、换掉一段：照量一遍，改前改后比在刀那一趟。
 */
for (const kind of ["insert", "insert-first", "replace"] as const) {
  const label = kind === "insert" ? "插入一段（插在第 2 段后面）" : kind === "insert-first" ? "插在第一段前面" : "换掉一段";
  const lead = kind === "insert";
  test(`段间空一行的章${label}那张卡：${lead ? "显示对照、显示新版两行预览里看得到那一段的头几个字，显示旧版同改前不画；展开以后那两枚照画" : "两档都量一遍记下来（刀那一趟拿改前改后比，应当一样）"}`, async ({ page, world }) => {
    test.setTimeout(120_000);
    const paragraphs = await paragraphsOf(world, "spaced");
    const written = kind === "replace" ? "换进来的一段，灯芯爆了一下。" : "新写的一段，窗外又起了风。";
    const args =
      kind === "insert"
        ? { chapter_id: "c3", action: "insert_after", after_paragraph: 2, head: [...paragraphs[1]].slice(0, 12).join(""), new_text: written, rationale: "补一段" }
        : kind === "insert-first"
          ? { chapter_id: "c3", action: "insert_after", after_paragraph: 0, head: "", new_text: written, rationale: "开头补一段" }
          : { chapter_id: "c3", action: "replace_range", from_paragraph: 3, to_paragraph: 3, head: [...paragraphs[2]].slice(0, 12).join(""), new_text: written, rationale: "换一段" };
    const [[itemId]] = await proposeToolRounds(world, {
      threadId: `e2e-old-view-peek-${kind}`,
      chapterId: "c3",
      rounds: [[{ tool: "read_chapter", args: { chapter_id: "c3" } }, { tool: "propose_text_change", args }]],
    });
    await enterLive(page, "spaced", itemId);
    const head = head4(written);
    const compare = await peekFacts(peek(page, itemId), head);
    await shoot(page, itemId, `spaced-${kind}-compare.png`);
    await choose(page, "new");
    const fresh = await peekFacts(peek(page, itemId), head);
    await choose(page, "old");
    const old = await peekFacts(peek(page, itemId), kind === "replace" ? head4(paragraphs[2]) : head);
    record(`spaced-${kind}`, { compare, new: fresh, old });
    await shoot(page, itemId, `spaced-${kind}-old.png`);

    expect(compare.text, JSON.stringify(compare)).toContain(written);
    // 显示对照、显示新版：写进去的那几个字在露出来的两行里。
    for (const facts of [compare, fresh]) expect(facts.headBottom ?? Infinity, JSON.stringify(facts)).toBeLessThanOrEqual(facts.clip + 0.5);
    if (kind === "replace") {
      // 显示旧版：原来那一段的头几个字在两行里。
      expect(old.headBottom ?? Infinity, JSON.stringify(old)).toBeLessThanOrEqual(old.clip + 0.5);
      return;
    }
    // 显示旧版：插进去的整截是绿的，不画（同改前）。
    expect(old.text, JSON.stringify(old)).toBe("");
    if (!lead) return;
    // 预览从那一段的字起，不从「↵」起；开头那两枚不画。
    for (const facts of [compare, fresh]) {
      expect(facts.text.startsWith(head), JSON.stringify(facts)).toBe(true);
      expect(facts.added.some(Boolean), JSON.stringify(facts)).toBe(false);
    }
    // 回到显示对照、展开：不在那两行里的那两枚照画。
    await choose(page, "compare");
    await card(page, itemId).getByRole("button", { name: "展开", exact: true }).first().click();
    await expect
      .poll(() =>
        card(page, itemId).evaluate((element) =>
          Array.from(element.querySelectorAll<HTMLElement>('[data-newline="added"]'))
            .filter((mark) => mark.closest("[data-card-peek]") === null)
            .map((mark) => mark.checkVisibility()),
        ),
      )
      .toEqual([true, true]);
    await shoot(page, itemId, `spaced-${kind}-compare-open.png`);
  });
}
