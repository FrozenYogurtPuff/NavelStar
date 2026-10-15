import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/*
  H 单（作者 10-15「建议做的全做」）：AI 提议参考资料改标题 / 挪 / 删，节拍改名字 / 颜色 / 跟着正文长，时间轴新建分组 / 解散分组。真浏览器、
  真后端、不拦网络，用样书现成的那几样：

  - 每个动作一条：桩一轮（`proposeToolRounds` 走真的 `propose_*`）→ 协作栏那张卡上点「应用」→ **作者平时看它的地方**看得到变了（资料页那一列、
    章树里那一拍、时间轴那一列），`GET /api/work` 也变了 → 「撤回」→ `GET /api/work` 逐字段回到原样（删掉的资料同 id、四格、同位置放回；
    解散的分组层级、先后原样回来）。
  - live mode 一条：一轮里提删资料、改节拍名、解散分组，进 live 一路走完，各落到它平时的地方画出来。

  截图在 `.tmp/fe-material-beat-time-gaps/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-material-beat-time-gaps");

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
test.describe.configure({ mode: "parallel" });

type JsonObject = Record<string, unknown>;

/*
  删资料、解散分组用 e2e 自己建的那几样（ULID）：样书自带的资料是老格式 id（m1 / m2），删了撤回建不回同一份，后端提议那一刻就拒（照
  `backend/e2e_fixture.py` 的 all-kinds 夹具同一个理由，分组同样自己建）。
*/
const DOOMED_MATERIAL = "01M4XG9MBKXHPRZTNFA49300M1";
const DISSOLVED_FOLDER = "01M4XG9MBKXHPRZTNFA49300F1";
const FOLDER_CHILDREN = ["01M4XG9MBKXHPRZTNFA49300P1", "01M4XG9MBKXHPRZTNFA49300P2"];

async function post(world: World, route: string, body: JsonObject) {
  const response = await fetch(`${world.baseURL}/api${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, `${route} ${await response.text()}`).toBe(true);
}

/*
  样书 c3 最后一个有范围的节拍 b6「南市火光」本来就开着「接着写」，提「开」是改完和现在一样、后端拒。提「开」那一条先走作者改节拍那一个接口把它关掉。
*/
async function tailOff(world: World) {
  const response = await fetch(`${world.baseURL}/api/beats/b6`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tailFollowing: false }),
  });
  expect(response.ok, await response.text()).toBe(true);
}

async function seedMaterial(world: World) {
  await post(world, "/materials", { id: DOOMED_MATERIAL, position: 2, title: "e2e要删的资料", useWhen: "e2e 删除验收时", body: "删了撤回要一样不少地放回。" });
}

/** 时间轴最上层最后（卷二 · 未名 sf4 后面）一个分组，里面两个时间点。 */
async function seedFolder(world: World) {
  await post(world, "/time-nodes", { id: DISSOLVED_FOLDER, parentId: null, position: 3, kind: "folder", title: "e2e夜巡那几天", description: "解散了撤回要原样放回。" });
  for (const [index, id] of FOLDER_CHILDREN.entries()) {
    await post(world, "/time-nodes", { id, parentId: DISSOLVED_FOLDER, position: index, kind: "point", title: `e2e分组里的时刻${index + 1}`, description: "" });
  }
}

/** 作品里这一单碰得到的那几张表（`GET /api/work`），去掉写入代次。 */
async function saved(world: World): Promise<JsonObject> {
  const response = await fetch(`${world.baseURL}/api/work`);
  expect(response.ok).toBe(true);
  const work = (await response.json()) as JsonObject;
  return { materials: work["materials"], chapters: work["chapters"], timeNodes: work["timeNodes"] };
}

const collab = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page, kind: string): Locator => collab(page).locator(`li[data-card-kind="${kind}"]`).first();

async function openConversation(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await collab(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
}

async function applyCard(page: Page, kind: string) {
  const one = card(page, kind);
  await expect(one).toBeVisible({ timeout: 60_000 });
  await one.getByRole("button", { name: "应用", exact: true }).click();
  await expect(collab(page).getByText("已采纳", { exact: true })).toBeVisible({ timeout: 15_000 });
}

async function undoCard(page: Page, kind: string) {
  const undo = collab(page).getByRole("button", { name: "撤回", exact: true });
  await expect(undo).toBeVisible();
  await undo.click();
  await expect(card(page, kind).getByRole("button", { name: "应用", exact: true })).toBeVisible({ timeout: 15_000 });
}

/** 资料页那一列，按先后：每一行的名字。 */
async function materialRows(page: Page): Promise<string[]> {
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await page.getByRole("button", { name: "参考资料", exact: true }).click();
  return page.locator("[data-world-list] [data-material-row]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-material-row") ?? ""));
}

async function timelineRow(page: Page, id: string): Promise<Locator> {
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "时间轴", exact: true }).click();
  return page.locator(`[data-row-id="${id}"]`).first();
}

async function beatRow(page: Page, chapter: string, id: string): Promise<Locator> {
  await page.getByRole("button", { name: "创作", exact: true }).click();
  const name = page.getByRole("complementary").first().getByText(chapter, { exact: true });
  await expect(name).toBeVisible();
  const row = page.locator(`[data-beat-row="${id}"]`).first();
  // 打开对话时点过的那一章（`openConversation` 点的是「青绫纸」）本来就展开着，再点一下是收起来：那一拍不在才点。
  if (!(await row.isVisible())) await name.click();
  return row;
}

type Case = {
  readonly name: string;
  readonly kind: string;
  readonly tool: string;
  readonly args: JsonObject;
  /** 卡上的标题行。 */
  readonly title: string;
  /** 提议之前先建好的那几样（删资料、解散分组）。 */
  readonly seed?: (world: World) => Promise<void>;
  /** 应用之后：作品里、作者平时看它的地方。 */
  readonly landed: (page: Page, work: JsonObject) => Promise<void>;
};

const find = (rows: unknown, id: string) => (rows as JsonObject[]).find((one) => one["id"] === id);
const beatOf = (work: JsonObject, id: string) =>
  (work["chapters"] as JsonObject[]).flatMap((chapter) => chapter["beats"] as JsonObject[]).find((one) => one["id"] === id);

const CASES: readonly Case[] = [
  {
    name: "改参考资料的标题",
    kind: "material.edit",
    tool: "propose_material",
    args: { action: "edit", id: "m1", title: "唐代巡夜职掌（改）" },
    title: "唐代巡夜职掌摘录 → 唐代巡夜职掌（改）",
    landed: async (page, work) => {
      expect(find(work["materials"], "m1")?.["title"]).toBe("唐代巡夜职掌（改）");
      await materialRows(page);
      await expect(page.locator('[data-world-list] [data-material-row="m1"]')).toContainText("唐代巡夜职掌（改）");
    },
  },
  {
    name: "挪参考资料（m1 排到 m2 后面）",
    kind: "material.move",
    tool: "propose_material",
    args: { action: "move", id: "m1", after_id: "m2" },
    title: "唐代巡夜职掌摘录",
    landed: async (page) => {
      await expect.poll(() => materialRows(page)).toEqual(["m2", "m1"]);
    },
  },
  {
    name: "删参考资料",
    kind: "material.remove",
    tool: "propose_material",
    args: { action: "remove", id: DOOMED_MATERIAL },
    title: "e2e要删的资料",
    seed: seedMaterial,
    landed: async (page, work) => {
      expect(find(work["materials"], DOOMED_MATERIAL)).toBeUndefined();
      await expect.poll(() => materialRows(page)).toEqual(["m1", "m2"]);
    },
  },
  {
    name: "改节拍名",
    kind: "beat.fields",
    tool: "propose_beat",
    args: { action: "rename", id: "b2", title: "名册（改）" },
    title: "名册 → 名册（改）",
    landed: async (page, work) => {
      expect(beatOf(work, "b2")?.["title"]).toBe("名册（改）");
      await expect(await beatRow(page, "入司", "b2")).toContainText("名册（改）");
    },
  },
  {
    name: "改节拍颜色（只动这一拍）",
    kind: "beat.fields",
    tool: "propose_beat",
    args: { action: "set_color", id: "b2", color: "#d4679a" },
    title: "名册",
    landed: async (page, work) => {
      expect(beatOf(work, "b2")?.["color"]).toBe("#d4679a");
      // 同一章那一拍颜色没动（判据：节拍改色写进了别的节拍）。
      expect(beatOf(work, "b1")?.["color"]).toBe("#5b8def");
      await expect(await beatRow(page, "入司", "b2")).toBeVisible();
    },
  },
  {
    name: "节拍开「接着写」（这一章最后一个有范围的那一拍）",
    kind: "beat.fields",
    tool: "propose_beat",
    args: { action: "set_tail_following", id: "b6", tail_following: true },
    title: "南市火光",
    seed: tailOff,
    landed: async (page, work) => {
      expect(beatOf(work, "b6")?.["tailFollowing"]).toBe(true);
      await expect(await beatRow(page, "青绫纸", "b6")).toBeVisible();
    },
  },
  {
    name: "节拍关「接着写」",
    kind: "beat.fields",
    tool: "propose_beat",
    args: { action: "set_tail_following", id: "b6", tail_following: false },
    title: "南市火光",
    landed: async (page, work) => {
      expect(beatOf(work, "b6")?.["tailFollowing"]).toBe(false);
      await expect(await beatRow(page, "青绫纸", "b6")).toBeVisible();
    },
  },
  {
    name: "新建时间分组",
    kind: "time.folder.add",
    tool: "propose_time_point",
    args: { action: "add_folder", title: "卷三 · 余波", parent_id: null, after_id: "sf4" },
    title: "卷三 · 余波",
    landed: async (page, work) => {
      const folder = (work["timeNodes"] as JsonObject[]).find((one) => one["title"] === "卷三 · 余波");
      expect(folder?.["kind"]).toBe("folder");
      expect(folder?.["parentId"]).toBeNull();
      await expect(await timelineRow(page, String(folder?.["id"]))).toContainText("卷三 · 余波");
    },
  },
  {
    name: "解散时间分组（里面那两个接到它原来的位置）",
    kind: "time.folder.dissolve",
    tool: "propose_time_point",
    args: { action: "dissolve", id: DISSOLVED_FOLDER },
    title: "e2e夜巡那几天",
    seed: seedFolder,
    landed: async (page, work) => {
      const nodes = work["timeNodes"] as JsonObject[];
      expect(find(nodes, DISSOLVED_FOLDER)).toBeUndefined();
      expect(FOLDER_CHILDREN.map((id) => [find(nodes, id)?.["parentId"], find(nodes, id)?.["position"]])).toEqual([
        [null, 3],
        [null, 4],
      ]);
      await expect(await timelineRow(page, FOLDER_CHILDREN[0])).toBeVisible();
      await expect(page.locator(`[data-row-id="${DISSOLVED_FOLDER}"]`)).toHaveCount(0);
    },
  },
];

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

for (const [index, one] of CASES.entries()) {
  test(`${one.name}：卡上点「应用」→ 平时看它的地方看得到、作品变了 → 撤回 → 逐字段回到原样`, async ({ page, world }) => {
    test.setTimeout(120_000);
    await one.seed?.(world);
    await proposeToolRounds(world, {
      threadId: `e2e-h-${one.kind}-${one.args["action"]}`,
      chapterId: "c3",
      rounds: [[{ tool: one.tool, args: { rationale: "e2e", ...one.args } }]],
    });
    page.on("dialog", (dialog) => void dialog.accept());
    const before = await saved(world);

    await openConversation(page);
    const proposal = card(page, one.kind);
    await expect(proposal).toBeVisible({ timeout: 60_000 });
    await expect(proposal.locator("[data-card-title]")).toHaveText(one.title);

    await applyCard(page, one.kind);
    await one.landed(page, await saved(world));
    await page.mouse.move(2, 2);
    await page.screenshot({ path: resolve(SHOTS, `${index + 1}-${one.kind}-${one.args["action"]}-applied.png`), animations: "disabled" });

    await page.getByRole("button", { name: "创作", exact: true }).click();
    await undoCard(page, one.kind);
    await expect.poll(async () => saved(world)).toEqual(before);
  });
}

test("live mode：删资料、改节拍名、解散分组，各落到它平时的地方画出来", async ({ page, world }) => {
  test.setTimeout(180_000);
  await seedMaterial(world);
  await seedFolder(world);
  await proposeToolRounds(world, {
    threadId: "e2e-h-live",
    chapterId: "c3",
    rounds: [
      [
        { tool: "propose_material", args: { action: "remove", id: DOOMED_MATERIAL, rationale: "e2e" } },
        { tool: "propose_beat", args: { action: "rename", id: "b5", title: "未拆的信（改）", rationale: "e2e" } },
        { tool: "propose_time_point", args: { action: "dissolve", id: DISSOLVED_FOLDER, rationale: "e2e" } },
      ],
    ],
  });
  await openConversation(page);
  await expect(card(page, "material.remove")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "进入 live mode" }).click();
  const nav = page.getByRole("group", { name: "live mode 导航" });
  const count = nav.locator("[data-live-count]");
  await expect(count).toHaveText(/^1\/3$/, { timeout: 15_000 });

  const seen = new Set<string>();
  for (const at of [1, 2, 3]) {
    await expect(async () => {
      if ((await count.textContent()) !== `${at}/3`) await nav.getByRole("button", { name: "下一处", exact: true }).click();
      await expect(count).toHaveText(`${at}/3`, { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    // 落到哪一页就看那一页上画的那一处（不按先后猜哪一条是哪一样）。
    // 资料那一行罩红时行尾那一句是「要删掉」（`liveMarkLabel`）。
    const material = page.locator(`[data-material-row="${DOOMED_MATERIAL}"]`, { hasText: "要删掉" });
    const beat = page.locator('[data-beat-row="b5"]');
    const folder = page.locator(`[data-row-id="${DISSOLVED_FOLDER}"]`);
    await expect(async () => {
      if ((await material.count()) > 0) seen.add("material");
      if ((await beat.count()) > 0 && ((await beat.first().textContent()) ?? "").includes("未拆的信（改）")) seen.add("beat");
      // 行尾那一句「解散」（`liveMarkLabel`）紧跟在名字后面。~~`includes("解散")`~~：分组原来叫「e2e要解散的分组」，名字里就有这两个字，
      // 标签拿掉照样绿（刀 K5c 没咬住）；名字换成不带它的，再按「名字 + 解散」整行认。
      if ((await folder.count()) > 0 && /e2e夜巡那几天\s*解散\s*$/.test(((await folder.first().textContent()) ?? "").trim())) seen.add("folder");
      expect(seen.size).toBeGreaterThanOrEqual(at);
    }).toPass({ timeout: 15_000 });
    await page.mouse.move(2, 2);
    await page.screenshot({ path: resolve(SHOTS, `live-${at}.png`), animations: "disabled" });
  }
  expect([...seen].sort()).toEqual(["beat", "folder", "material"]);
  // 书里一样都没变。
  const now = await saved(world);
  expect(find(now["materials"], DOOMED_MATERIAL)).toBeDefined();
  expect(find(now["timeNodes"], DISSOLVED_FOLDER)).toBeDefined();
});
