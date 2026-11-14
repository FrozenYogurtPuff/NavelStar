import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { organizerDigest, recordAsIndexed, startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startOrganizerWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 「过程」那几步对着**真回包**画（单子 order-fe-steps-real-shape 第 3 条）：产品原样的后端（索引器调快了的那一档，样书）真跑常用的那几个读工具，「过程」里每一步
 * 要画出的那一格都在。~~只有 vitest 拿手写夹具喂~~——查出场、别名两处都是夹具比真回包多一格 / 停在老形状上，真回包在「过程」里画不出来，测试一直绿。
 *
 * 逐条对过真回包查出来的三处各有一句（单子第 2 条）：
 * - 读设定卡只要别名：印出「别名：沈大人、砚哥」（~~读顶层 `aliases`~~，真回包在 `aliases_terms`）；
 * - 读一条笔记：标题只印一次（~~正文整段再印一遍，第一行印两遍~~）；
 * - 出场：一处一行（摘录跨段落夹着的换行收成空格，~~一处拆成好几行~~），行数照后端交给模型的那一份（`seen[].toolResults`）。
 *
 * be c3aea27 之后又加两句：
 * - 带版本读一张两个时间点改过字段值的卡：印出字段在各时间点的变化（~~read_card 只抄 versions，`field_changes` 从来没交出来~~）；
 * - 只要版本、只要别名，卡找不到：各说一句哪一样没读到、为什么（`versions_note` / `aliases_terms_note`，~~一片空白~~）。
 *
 * be f62f91f 之后（EXP-BATCH10 单 28，VNOWSTEPS）：读卡各版、字段变化每一处带 `status`，此刻之后那一版、那一处行末带「（此刻之后）」（同出场那一截的说法）；
 * 此刻那一版、此刻之前那一处不带。这一轮从界面发出去，此刻是作品停在的青绫抵司（t3）；k1 另在结案前夜（t5）写一版描述、一格字段值。
 *
 * 模型那一侧是本机的假服务商（`lib/fakeChatProvider.ts`）：一轮里并行调这些工具。截图在仓库根的 `.tmp/steps-real-shape/`。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/steps-real-shape");
const MODELS = ["tidy-mini", "model-a"];
const LETTER = "沈砚没拆的那封信是谁写的";
const ROSTER = "名册上第三十七行被谁墨点过";
/** 笔记要合法的 ULID。 */
const NOTE_ID = "01HZRECD0RDN0TE00000000AC0";
/** 「人物」类新加的字段「驻地」（字段 id 也要 ULID）。 */
const FIELD_ID = "01HZRECD0RDF1E1D0000000AB0";
/** k1 在结案前夜（t5）那一版的描述：此刻（青绫抵司）之后。 */
const T5_TEXT = "已查明在名册上点墨的是程录事，只差当众拆穿。";

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startOrganizerWorld();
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
test.use({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  expect(response.ok, `${method} ${route} → ${response.status} ${text.slice(0, 300)}`).toBe(true);
  return text === "" ? null : JSON.parse(text);
}

type Book = { nodes: { id: string; title: string }[]; materials: { id: string; title: string }[] };

/**
 * 「过程」里那一步描述那一段此刻的字（收着的时候截在五行，`innerText` 照样读得到全文）；读法画不出东西（交回 `null`，没有描述那一段）是空串。
 *
 * **只拿来配 `expect.poll` 用**（会重试，读到对的为止）。眼下那一步和描述是同一次提交画出来的：没有结果的工具段整段不进段流（`rounds.ts` 的
 * `hiddenFromAuthor`），描述照同一份结果同步算（`CollabRound` 的 `stepDescription`）。~~先等那一步画出来、再同步读一次描述~~——靠的就是这一条；
 * 哪天结果没回来的那一步也先画出来，那一下就读到空串、偶发红（CONTROL 3e72512 指出）。重试的读法不靠它。
 */
async function descriptionText(round: Locator, callId: string): Promise<string> {
  const box = round.locator(`[data-step="${callId}"] [data-step-description]`);
  return (await box.count()) === 0 ? "" : (await box.first().innerText()).trim();
}

test("一轮把常用的读工具都调一遍：「过程」里每一步要画出的那一格都在（别名、笔记、出场三处各一句）", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  provider.organize((chapter) => ({
    ...organizerDigest(chapter),
    opened: chapter.title === "入司" ? [{ text: LETTER, paragraph: 1 }] : chapter.title === "名册" ? [{ text: ROSTER, paragraph: 1 }] : [],
    resolved: chapter.title === "青绫纸" ? [{ text: LETTER, paragraph: 2 }] : [],
  }));
  provider.ledger(recordAsIndexed);
  await api(world, "PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS });
  await api(world, "PUT", "/settings/organizer", { model: "p1:tidy-mini", reasoningEffort: null });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await expect
    .poll(
      async () => {
        const status = (await api(world, "GET", "/organizer/status")) as { done: number; threads: { open: number; resolved: number }; map: { pending: number; total: number } };
        return status.done === 3 && status.threads.open === 1 && status.threads.resolved === 1 && status.map.pending === 0 && status.map.total > 0;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  await api(world, "PATCH", "/concepts/k1", { aliases: ["沈大人", "砚哥"] });
  await api(world, "POST", "/writing-rules", { text: "对白里不用感叹号。" });
  await api(world, "POST", "/notes", { id: NOTE_ID, body: "信的来历\n青绫纸只在北衙内库里有。" });
  // 字段值随时间变的卡：「人物」类加字段「驻地」，k1 初始「南城」、青绫抵司（t3）起「北衙」。
  const categories = (await api(world, "GET", "/card-categories")) as { cardCategories: { id: string; kind: string; name: string; fields: unknown[] }[] };
  const people = categories.cardCategories.find((one) => one.kind === "concept" && one.name === "人物");
  expect(people, "样书里没有「人物」这一类").toBeDefined();
  await api(world, "PATCH", `/card-categories/${(people as { id: string }).id}`, {
    fields: [...(people as { fields: unknown[] }).fields, { id: FIELD_ID, name: "驻地", type: "text", options: [] }],
  });
  await api(world, "PUT", "/cards/concept/k1/field-values", { timePointId: null, values: { [FIELD_ID]: "南城" } });
  await api(world, "PUT", "/cards/concept/k1/field-values", { timePointId: "t3", values: { [FIELD_ID]: "北衙" } });
  // 结案前夜（t5）再写一版描述、一格字段值：此刻（青绫抵司）之后（VNOWSTEPS）。
  await api(world, "PUT", "/cards/concept/k1/text", { timePointId: "t5", text: T5_TEXT });
  await api(world, "PUT", "/cards/concept/k1/field-values", { timePointId: "t5", values: { [FIELD_ID]: "刑部" } });
  const book = (await api(world, "GET", "/work")) as Book;
  expect(book.nodes.length > 0 && book.materials.length > 0, "样书里没有计划节点 / 资料").toBe(true);

  // 每一步要画出的那一格（几样只靠后端此刻的数；数靠不住的那几样只认一截字）。
  const calls: { id: string; name: string; args: Record<string, unknown>; shows: string[] }[] = [
    { id: "sr_read_card_aliases", name: "read_card", args: { id: "k1", at: "now", include: ["aliases_terms"] }, shows: ["别名：沈大人、砚哥"] },
    { id: "sr_read_note", name: "read_note", args: { title_or_id: NOTE_ID }, shows: ["信的来历", "青绫纸只在北衙内库里有。"] },
    { id: "sr_read_card_appearances", name: "read_card", args: { id: "k1", at: "now", include: ["appearances"] }, shows: ["出场共", "最早 · 入司：沈砚入司的那个晚上没有月亮。"] },
    { id: "sr_read_card_current", name: "read_card", args: { id: "k1", at: "t5" }, shows: ["沈砚", "关系：沈砚 →隶属→ 巡夜司、沈砚 →怀疑→ 程录事"] },
    { id: "sr_read_card_field_changes", name: "read_card", args: { id: "k1", at: "now", include: ["versions"] }, shows: ["初始起：驻地：南城"] },
    { id: "sr_read_card_missing_sections", name: "read_card", args: { id: "查无此卡", at: "now", include: ["versions", "aliases_terms"] }, shows: ["历次改动没读到："] },
    { id: "sr_read_chapter", name: "read_chapter", args: { chapter_id: "c1" }, shows: ["入司", "沈砚入司的那个晚上没有月亮。"] },
    { id: "sr_lookup_name", name: "lookup_name", args: { name: "沈砚" }, shows: ["沈砚（人物 · 有设定卡）：出现在", "叫法：沈砚、沈大人、砚哥"] },
    { id: "sr_read_book_map", name: "read_book_map", args: {}, shows: ["已做 1 段", "第 1–3 章 · 卷一 · 青绫："] },
    { id: "sr_read_open_threads", name: "read_open_threads", args: { recent_resolved: 5 }, shows: ["开着 1 件", `${ROSTER}（名册 · 第 1 段埋下）`, "最近回收的："] },
    { id: "sr_read_chapter_index", name: "read_chapter_index", args: {}, shows: ["已索引 3 章", "入司（已索引）："] },
    { id: "sr_search_manuscript", name: "search_manuscript", args: { query: "信" }, shows: ["青绫纸：信是用旧年的青绫纸封的。"] },
    { id: "sr_read_plan_node", name: "read_plan_node", args: { title_or_id: book.nodes[0].id }, shows: [book.nodes[0].title] },
    { id: "sr_read_material", name: "read_material", args: { title_or_id: book.materials[0].id }, shows: [book.materials[0].title, "用在："] },
    { id: "sr_list_chapters", name: "list_chapters", args: {}, shows: ["共 8 章", "卷一 · 青绫 · 入司"] },
    { id: "sr_list_story_lines", name: "list_story_lines", args: {}, shows: ["共 2 条故事线"] },
    { id: "sr_list_card_categories", name: "list_card_categories", args: {}, shows: ["概念卡：人物"] },
    // 此刻跟着作品（从界面发出去是作品停在的那一刻，不是「初始」）：只认「此刻：」那一行在。
    { id: "sr_read_timeline", name: "read_timeline", args: {}, shows: ["此刻：", "〔卷一 · 青绫〕"] },
    { id: "sr_read_context_list", name: "read_context_list", args: { chapter_id: "c3" }, shows: ["当前选区：第3章 青绫纸", "关联设定与关系："] },
    // 按「入司夜」查（`at`）：那时程录事还没登场。~~按此刻~~——此刻跟着作品，到了程录事登场之后就查不出来。
    { id: "sr_check_draft", name: "check_draft", args: { chapter_id: "c1", draft_text: "程录事来了。", at: "t1" }, shows: ["程录事 · 此刻尚未登场：「程录事」"] },
    { id: "sr_read_writing_rules", name: "read_writing_rules", args: {}, shows: ["对白里不用感叹号。"] },
    { id: "sr_read_skill", name: "read_skill", args: { skill: "写作守则" }, shows: ["对白里不用感叹号。"] },
    { id: "sr_find_style_examples", name: "find_style_examples", args: { name: "沈砚" }, shows: ["青绫纸："] },
  ];
  provider.parallelTools(calls.map(({ id, name, args }) => ({ id, name, args })), 1);
  provider.say("都读过了。");

  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("把常用的读工具都调一遍");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const round = rounds(page).first();
  await expect(round.getByText("都读过了。", { exact: true })).toBeVisible({ timeout: 60_000 });
  await round.getByRole("tab", { name: /^过程/ }).click();

  // 读设定卡只要别名：那一步就是这一句（~~什么都不印~~）。
  await expect.poll(() => descriptionText(round, "sr_read_card_aliases")).toBe("别名：沈大人、砚哥");
  // 读一条笔记：标题只印一次（~~第一行印两遍~~）。
  await expect.poll(() => descriptionText(round, "sr_read_note")).toBe("信的来历\n青绫纸只在北衙内库里有。");
  // 出场：一行一共几处、一处一行——行数照后端交给模型的那一份。
  const returned = provider.seen.flatMap((one) => one.toolResults).find((one) => one.toolCallId === "sr_read_card_appearances");
  expect(returned, "假服务商没收到出场那一次的结果").toBeDefined();
  const appearances = (JSON.parse((returned as { content: string }).content) as { appearances: { total: number; hits: unknown[] } }).appearances;
  expect(appearances.hits.length).toBeGreaterThan(1);
  await expect
    .poll(async () => {
      const shown = (await descriptionText(round, "sr_read_card_appearances")).split("\n");
      return { head: shown[0], lines: shown.length };
    })
    .toEqual({ head: `出场共 ${appearances.total} 处`, lines: 1 + appearances.hits.length });

  // 带版本读那张卡：字段在各时间点的变化，初始那一处在前、再按时间轴（be c3aea27 起才交）。
  await expect.poll(() => descriptionText(round, "sr_read_card_field_changes")).toContain("\n初始起：驻地：南城\n青绫抵司起：驻地：北衙");
  // 此刻（青绫抵司）之后那一版、那一处行末带「（此刻之后）」（VNOWSTEPS，be f62f91f 起每一处带 status；~~一个字不标~~）。两句都是 soft：各自能红，
  // 前一句红了不挡后一句（刀「不读 status」要红在这两句上；~~硬断言~~时只红到前一句）。
  await expect.soft.poll(() => descriptionText(round, "sr_read_card_field_changes")).toContain(`\n结案前夜：${T5_TEXT}（此刻之后）\n`);
  await expect.soft.poll(() => descriptionText(round, "sr_read_card_field_changes")).toContain("\n结案前夜起：驻地：刑部（此刻之后）");
  // ……此刻那一版（青绫抵司）、此刻之前那一处（初始）不带：带的正好是那两行。
  await expect
    .poll(async () => (await descriptionText(round, "sr_read_card_field_changes")).split("\n").filter((line) => line.endsWith("（此刻之后）")))
    .toEqual([`结案前夜：${T5_TEXT}（此刻之后）`, "结案前夜起：驻地：刑部（此刻之后）"]);
  // 只要版本、只要别名，卡找不到：两句都在，各带是哪一样没读到。
  await expect
    .poll(() => descriptionText(round, "sr_read_card_missing_sections"))
    .toBe("历次改动没读到：设定卡「查无此卡」不存在或不唯一\n别名没读到：找不到这张设定卡");

  for (const call of calls) {
    const step = round.locator(`[data-step="${call.id}"]`);
    for (const piece of call.shows) await expect(step, `${call.id} 少了「${piece}」`).toContainText(piece);
  }

  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  for (const [index, id] of ["sr_read_card_aliases", "sr_read_note", "sr_read_card_appearances", "sr_read_card_field_changes", "sr_read_card_missing_sections"].entries()) {
    const step = round.locator(`[data-step="${id}"]`);
    await step.scrollIntoViewIfNeeded();
    await step.screenshot({ path: resolve(SHOTS, `${index + 1}-${id.replace(/^sr_/, "").replace(/_/g, "-")}.png`), animations: "disabled" });
  }
});
