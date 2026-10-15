import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { openFloatList } from "./lib/floatList";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/*
  AI 提议新建 / 改 / 挪 / 删笔记和笔记文件夹（G 单，作者 10-15「建议做的全做」），真浏览器、真后端、不拦网络：

  - 8 个动作各一条：桩一轮回答（`proposeToolRounds` 走真的 `propose_note`）→ 协作栏那张卡上点「应用」→ **作者平时看笔记的地方**（浮窗的目录
    侧栏；改正文看那张笔记的正文框）看得到变了，`GET /api/work` 也变了 → 「撤回」→ 回到原样（删掉的一样不少地放回来：同 id、同正文、同文件夹、
    同两个时间）。
  - live mode 一条：一轮里提几样，进 live，浮窗打开、目录里新添的绿影、要删的红影划掉、挪的「挪走 / 挪到这里」、改正文那一行「改动」，
    那张笔记的正文框只画 diff、不画输入框。

  截图在 `.tmp/fe-notes-tool/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-notes-tool");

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
// 每条用例自己起一个世界，互不相干。
test.describe.configure({ mode: "parallel" });

/** 书里的文件夹（人物 › 配角；灵感，空的）、两张笔记（「青绫纸的来路」在最外层，「程录事」在「人物」里）。id 是 ULID 的样子。 */
const FA = "01K6B00000000000000000FA01";
const FB = "01K6B00000000000000000FB01";
const FC = "01K6B00000000000000000FC01";
const NA = "01K6B00000000000000000NA01";
const NB = "01K6B00000000000000000NB01";

type SavedNote = { id: string; body: string; folderId: string | null; createdAt: string; updatedAt: string };
type SavedFolder = { id: string; parentId: string | null; title: string };
type Saved = { notes: SavedNote[]; noteFolders: SavedFolder[] };

async function seed(world: World) {
  for (const folder of [
    { id: FA, title: "人物", parentId: null },
    { id: FB, title: "配角", parentId: FA },
    { id: FC, title: "灵感", parentId: null },
  ]) {
    const response = await fetch(`${world.baseURL}/api/note-folders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(folder),
    });
    expect(response.ok).toBe(true);
  }
  for (const note of [
    { id: NA, body: "青绫纸的来路\n北衙库房、三年前、一批。" },
    { id: NB, body: "程录事\n知道多少？", folderId: FA },
  ]) {
    const response = await fetch(`${world.baseURL}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(note),
    });
    expect(response.ok).toBe(true);
  }
}

async function saved(world: World): Promise<Saved> {
  const response = await fetch(`${world.baseURL}/api/work`);
  expect(response.ok).toBe(true);
  const work = (await response.json()) as Saved;
  return { notes: work.notes, noteFolders: work.noteFolders };
}

const collab = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });

/** 桩一轮：AI 调了这几次 `propose_note`。 */
async function propose(world: World, threadId: string, calls: Record<string, unknown>[]) {
  await proposeToolRounds(world, {
    threadId,
    chapterId: "c3",
    rounds: [calls.map((args) => ({ tool: "propose_note", args: { rationale: "e2e", ...args } }))],
  });
}

/** 到第 3 章、从历史目录进这段对话。 */
async function openConversation(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await collab(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
}

/** 这一类的那张卡（按卡自己带的 `data-card-kind` 挑类）。 */
const card = (page: Page, kind: string) => collab(page).locator(`li[data-card-kind="${kind}"]`).first();

type Box = { x: number; y: number; width: number; height: number };
async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到这个元素（不在屏幕上？）");
  return found;
}
const center = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 4, from.y + (to.y - from.y) / 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

const win = (page: Page) => page.locator("[data-float-window]").first();
const floatSidebar = (w: Locator) => w.locator("[data-float-sidebar]");
const row = (w: Locator, id: string) => floatSidebar(w).locator(`button[data-row-id="${id}"]`);

/** 开一个宽浮窗（≥ 520，目录贴左挤内容），挪到协作栏左边、不挡它。 */
async function openWideFloat(page: Page): Promise<Locator> {
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  const w = win(page);
  const blank = await box(w.locator("[data-float-drag]"));
  const origin = await box(w);
  await drag(page, center(blank), { x: center(blank).x + (300 - origin.x), y: center(blank).y + (70 - origin.y) });
  const corner = await box(w.locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: 300 + 620, y: 70 + 560 });
  await expect(floatSidebar(w)).toHaveAttribute("data-float-sidebar", "push");
  return w;
}

/**
 * 目录里笔记那一组现在画着的样子：按目录里的先后，一行一格「缩进 · 名字」，只看笔记那一组。先把折着的（组头、文件夹：折叠记号
 * `data-caret="closed"`）一个个摊开——整棵树都在屏幕上，比的就是作者摊开之后看到的那一棵。
 */
async function noteTree(w: Locator): Promise<string[]> {
  for (let round = 0; round < 8; round += 1) {
    const closed = floatSidebar(w).locator(
      'button[data-row-id="group:note"]:has([data-caret="closed"]), button[data-row-id^="folder:note:"]:has([data-caret="closed"])',
    );
    if ((await closed.count()) === 0) break;
    await closed.first().click();
  }
  return floatSidebar(w)
    .locator("button[data-row-id]")
    .evaluateAll((rows) =>
      rows
        .filter((one) => {
          const id = one.getAttribute("data-row-id") ?? "";
          return id.startsWith("note:") || id.startsWith("folder:note:");
        })
        .map((one) => {
          const el = one as HTMLElement;
          // 文件夹那一行的缩进在它自己的 `padding-left` 上；能选的那一行（笔记）在它前面那一格的 `margin-left` 上（`TreeList`）。
          const spacer = el.previousElementSibling as HTMLElement | null;
          const indent = el.style.paddingLeft !== "" ? el.style.paddingLeft : (spacer?.style.marginLeft ?? "0");
          const name = (el.hasAttribute("data-row-folder") ? el.textContent : el.getAttribute("aria-label")?.replace(/^选择 /, "")) ?? "";
          return `${Math.round(Number.parseFloat(indent))}·${name.trim()}`;
        }),
    );
}

/** 「应用」之后等它真记成已采纳（前端先写作品、落定之后才交采纳记录）。 */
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

/** 去掉写入时刻（新建那一行的时刻本来就是新的），只比内容。 */
const withoutTimes = (work: Saved) => ({
  notes: work.notes.map(({ createdAt: _c, updatedAt: _u, ...rest }) => rest),
  noteFolders: work.noteFolders,
});

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

type Case = {
  readonly name: string;
  readonly kind: string;
  readonly args: Record<string, unknown>;
  /** 卡上的标题行。 */
  readonly title: string;
  /** 应用之后作品里该有的那一样（`GET /api/work`）。 */
  readonly landed: (work: Saved) => void;
  /** 应用之后目录里笔记那一组的样子（缩进层数 · 名字）。缩进照原样比，所以是相对的那几个数（`indent`）。 */
  readonly tree: (indent: readonly number[]) => string[];
};

/** 目录里笔记那一组原来的样子：「笔记」组头下面一层是文件夹（按名字）再笔记（按最后修改时间）。 */
const TREE_BEFORE = (d: readonly number[]) => [`${d[1]}·人物`, `${d[2]}·配角`, `${d[2]}·程录事`, `${d[1]}·灵感`, `${d[1]}·青绫纸的来路`];

const CASES: readonly Case[] = [
  {
    name: "新建笔记（放进「人物」）",
    kind: "note.add",
    args: { action: "add", body: "南市火情\n夜禁三刻落锁。", folder_id: FA },
    title: "南市火情",
    landed: (work) => expect(work.notes.find((one) => one.body === "南市火情\n夜禁三刻落锁。")?.folderId).toBe(FA),
    tree: (d) => [`${d[1]}·人物`, `${d[2]}·配角`, `${d[2]}·南市火情`, `${d[2]}·程录事`, `${d[1]}·灵感`, `${d[1]}·青绫纸的来路`],
  },
  {
    name: "改笔记正文",
    kind: "note.edit",
    args: { action: "edit", id: NA, body: "青绫纸的来路\n北衙库房、三年前、两批。" },
    title: "青绫纸的来路",
    landed: (work) => expect(work.notes.find((one) => one.id === NA)?.body).toBe("青绫纸的来路\n北衙库房、三年前、两批。"),
    tree: TREE_BEFORE,
  },
  {
    name: "挪笔记（进「灵感」）",
    kind: "note.move",
    args: { action: "move", id: NA, folder_id: FC },
    title: "青绫纸的来路",
    landed: (work) => expect(work.notes.find((one) => one.id === NA)?.folderId).toBe(FC),
    tree: (d) => [`${d[1]}·人物`, `${d[2]}·配角`, `${d[2]}·程录事`, `${d[1]}·灵感`, `${d[2]}·青绫纸的来路`],
  },
  {
    name: "删笔记",
    kind: "note.remove",
    args: { action: "remove", id: NB },
    title: "程录事",
    landed: (work) => expect(work.notes.some((one) => one.id === NB)).toBe(false),
    tree: (d) => [`${d[1]}·人物`, `${d[2]}·配角`, `${d[1]}·灵感`, `${d[1]}·青绫纸的来路`],
  },
  {
    name: "新建文件夹（在「人物」底下）",
    kind: "note.folder.add",
    args: { action: "add_folder", title: "地名", parent_id: FA },
    title: "地名",
    landed: (work) => expect(work.noteFolders.find((one) => one.title === "地名")?.parentId).toBe(FA),
    tree: (d) => [`${d[1]}·人物`, `${d[2]}·地名`, `${d[2]}·配角`, `${d[2]}·程录事`, `${d[1]}·灵感`, `${d[1]}·青绫纸的来路`],
  },
  {
    name: "文件夹改名",
    kind: "note.folder.rename",
    args: { action: "rename_folder", id: FC, title: "闲笔" },
    title: "灵感 → 闲笔",
    landed: (work) => expect(work.noteFolders.find((one) => one.id === FC)?.title).toBe("闲笔"),
    tree: (d) => [`${d[1]}·人物`, `${d[2]}·配角`, `${d[2]}·程录事`, `${d[1]}·闲笔`, `${d[1]}·青绫纸的来路`],
  },
  {
    name: "挪文件夹（「配角」挪进「灵感」）",
    kind: "note.folder.move",
    args: { action: "move_folder", id: FB, parent_id: FC },
    title: "配角",
    landed: (work) => expect(work.noteFolders.find((one) => one.id === FB)?.parentId).toBe(FC),
    tree: (d) => [`${d[1]}·人物`, `${d[2]}·程录事`, `${d[1]}·灵感`, `${d[2]}·配角`, `${d[1]}·青绫纸的来路`],
  },
  {
    name: "删空文件夹",
    kind: "note.folder.remove",
    args: { action: "remove_folder", id: FC },
    title: "灵感",
    landed: (work) => expect(work.noteFolders.some((one) => one.id === FC)).toBe(false),
    tree: (d) => [`${d[1]}·人物`, `${d[2]}·配角`, `${d[2]}·程录事`, `${d[1]}·青绫纸的来路`],
  },
];

/** 目录里那几层的缩进（px）：从原来那棵树上量（「人物」是第 1 层，「配角」是第 2 层）。 */
function indentsOf(tree: readonly string[]): number[] {
  const at = (name: string) => Number(tree.find((one) => one.endsWith(`·${name}`))?.split("·")[0]);
  const first = at("人物");
  const second = at("配角");
  return [first - (second - first), first, second];
}

for (const one of CASES) {
  test(`${one.name}：卡上点「应用」→ 浮窗目录里看得到、作品变了 → 撤回 → 一样不少地回来`, async ({ page, world }) => {
    test.setTimeout(120_000);
    await seed(world);
    await propose(world, `e2e-notes-${one.kind}`, [one.args]);
    page.on("dialog", (dialog) => void dialog.accept());
    const before = await saved(world);

    await openConversation(page);
    const proposal = card(page, one.kind);
    await expect(proposal).toBeVisible({ timeout: 60_000 });
    await expect(proposal.locator("[data-card-title]")).toHaveText(one.title);
    // 卡上不印任何一个 id（作者 10-15「删除一切莫名其妙出现的编号」）。
    for (const id of [FA, FB, FC, NA, NB]) await expect(proposal).not.toContainText(id);

    const w = await openWideFloat(page);
    await row(w, "group:note").click();
    const original = await noteTree(w);
    const d = indentsOf(original);
    expect(original).toEqual(TREE_BEFORE(d));

    await applyCard(page, one.kind);
    one.landed(await saved(world));
    await expect.poll(() => noteTree(w)).toEqual(one.tree(d));
    if (one.kind === "note.edit") {
      await row(w, `note:${NA}`).click();
      await expect(w.getByRole("textbox", { name: "浮窗 · 笔记 · 正文" })).toHaveValue("青绫纸的来路\n北衙库房、三年前、两批。");
    }
    await page.mouse.move(1430, 890);
    await w.screenshot({ path: resolve(SHOTS, `${one.kind}-applied.png`), animations: "disabled" });

    await undoCard(page, one.kind);
    const after = await saved(world);
    if (one.kind === "note.remove" || one.kind === "note.folder.remove" || one.kind === "note.move" || one.kind === "note.folder.move" || one.kind === "note.folder.rename") {
      // 删掉的一样不少地放回来：同 id、同正文、同文件夹，**连两个时间**（列表按最后修改时间排）。挪、改名不碰笔记的时间。
      expect(after).toEqual(before);
    } else {
      // 新建的撤回 = 删掉；改正文撤回 = 照原文写回，最后修改时间是这一次（那是一次真的改动），只比内容。
      expect(withoutTimes(after)).toEqual(withoutTimes(before));
    }
    await expect.poll(() => noteTree(w)).toEqual(TREE_BEFORE(d));
    if (one.kind === "note.edit") {
      await expect(w.getByRole("textbox", { name: "浮窗 · 笔记 · 正文" })).toHaveValue("青绫纸的来路\n北衙库房、三年前、一批。");
    }
  });
}

test("live mode：浮窗打开，目录里新添的绿影、要删的红影、挪的「挪走 / 挪到这里」、改正文那一行「改动」；那张笔记的正文框只画 diff", async ({
  page,
  world,
}) => {
  test.setTimeout(180_000);
  await seed(world);
  await propose(world, "e2e-notes-live", [
    { action: "edit", id: NA, body: "青绫纸的来路\n北衙库房、三年前、两批。" },
    { action: "remove", id: NB },
    { action: "add", body: "南市火情\n夜禁三刻落锁。", folder_id: FC },
    { action: "move_folder", id: FB, parent_id: FC },
  ]);
  await openConversation(page);
  await expect(card(page, "note.edit")).toBeVisible({ timeout: 60_000 });

  // 先开着一个浮窗，停在「笔记」那一组上（作者平时看笔记的样子）。
  const w = await openWideFloat(page);
  await row(w, "group:note").click();

  // 进 live，一条一条走到最后（四条都在「笔记」那一段；不按先后猜哪一条是哪一样）。走过的那几处照样画着（浅），记号都在。
  await page.getByRole("button", { name: "进入 live mode" }).click();
  const nav = page.getByRole("group", { name: "live mode 导航" });
  const count = nav.locator("[data-live-count]");
  await expect(count).toHaveText("1/4", { timeout: 15_000 });
  for (const at of [2, 3, 4]) {
    await expect(async () => {
      if ((await count.textContent()) !== `${at}/4`) await nav.getByRole("button", { name: "下一处", exact: true }).click();
      await expect(count).toHaveText(`${at}/4`, { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
  }

  // 改正文：浮窗里那张笔记开在一个标签页里，正文框只画 diff、没有输入框；目录里那一行「改动」。
  const body = w.locator("[data-live-note-body]");
  await expect(body).toBeVisible({ timeout: 15_000 });
  await expect(body.locator('[data-diff="added"]')).toContainText("两");
  await expect(body.locator('[data-diff="removed"]')).toContainText("一");
  await expect(w.getByRole("textbox", { name: "浮窗 · 笔记 · 正文" })).toHaveCount(0);
  await expect(row(w, `note:${NA}`)).toHaveAttribute("data-live-row", "changed");
  // 删笔记：那一行罩红、名字划掉、行尾「要删掉」。
  await expect(row(w, `note:${NB}`)).toHaveAttribute("data-live-row", "removed");
  await expect(row(w, `note:${NB}`).locator("[data-live-tag]")).toHaveText("要删掉");
  // 新建笔记：「灵感」那一层多一行绿影「提议新增」。
  const ghost = floatSidebar(w).locator('button[data-live-row="added"]', { hasText: "南市火情" });
  await expect(ghost).toBeVisible();
  await expect(ghost.locator("[data-live-tag]")).toHaveText("提议新增");
  // 挪文件夹：原处「挪走」，要去的那一层「挪到这里」——看得出从哪到哪。
  await expect(row(w, `folder:note:${FB}`)).toHaveAttribute("data-live-row", "removed");
  await expect(row(w, `folder:note:${FB}`).locator("[data-live-tag]")).toHaveText("挪走");
  const moved = floatSidebar(w).locator('button[data-live-row="added"]', { hasText: "配角" });
  await expect(moved.locator("[data-live-tag]")).toHaveText("挪到这里");
  await page.mouse.move(1430, 890);
  await w.screenshot({ path: resolve(SHOTS, "live-all.png"), animations: "disabled" });

  // 绿影那一行点不开（它还不在书里），书里一样都没变。
  const was = await saved(world);
  expect(was.notes.map((one) => one.id).sort()).toEqual([NA, NB].sort());
  expect(was.noteFolders.find((one) => one.id === FB)?.parentId).toBe(FA);
});
