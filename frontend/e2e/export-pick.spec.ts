import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readSettingsFile } from "./lib/settingsFile";
import { collabCountsInZip, proposeToolRounds, startSampleWorld, zipEntryNames, zipEntryText, type World } from "./lib/world";

/**
 * 导出作品包勾选带哪几样、导入时问要不要加包里的模型设置（EXP-BATCH15 单 34，作者 11-10 批；合同 `contracts/export-pick.json`）。
 *
 * 照方案原文的判据（`orders/exp-batch15-plan.md`「单 34」），真后端、样例书：
 * - 每个勾单独去掉（或勾上）各导一次 → zip 里那一样有或没有，别的照旧。导出走的是界面上那个框（勾、按「导出」），不是直接打接口：
 *   「勾去掉了照旧发『带』」那把刀要红在这里。
 * - 勾「模型设置」→ 包里有档案（连密钥）；不勾 → 没有。
 * - 不带已删除对话导出以后，在线那本书里已删除的对话照样在。
 * - 带模型设置的包导入 → 问；问着的时候这台电脑上的设置一个字没动；点「加进来」才加，不覆盖已有档案（同 id 的换新 id）。
 *
 * **密钥一律是假的**（`FAKE_KEY`），落在这一套世界的临时全局设置里，不碰作者的真设置。截图在 `.tmp/export-pick/`：导出那个框、导入时那一问。
 */

const FAKE_KEY = "sk-e2e-export-pick-fake-0001";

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
const SHOTS = resolve(HERE, "../../.tmp/export-pick");

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function shoot(target: Locator, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/**
 * 这本书里先摆好每一样：
 * - 协作对话两条：A 两轮、其中第 1 轮单删；B 一轮、整条删。
 * - 一份历史版本。
 * - 一份索引库（`derived/organizer.sqlite3`，真的 sqlite：导出时 `VACUUM INTO` 拷它）。
 * - 这台电脑上一档模型设置（假密钥）。
 */
async function furnish(world: World): Promise<void> {
  const text = (id: string) => ({ tool: "propose_text_change", args: { chapter_id: "c1", action: "replace_exact", exact_text: "没有月亮", new_text: `一点月光都没有（${id}）`, rationale: "夜色写重一点" } });
  await proposeToolRounds(world, { threadId: "e2e-export-a", chapterId: "c1", rounds: [[text("a1")], [text("a2")]] });
  await proposeToolRounds(world, { threadId: "e2e-export-b", chapterId: "c1", rounds: [[text("b1")]] });
  const { rounds } = (await api(world, "GET", "/agent/manage/threads/e2e-export-a")) as { rounds: { id: string }[] };
  await api(world, "DELETE", `/agent/threads/e2e-export-a/rounds/${rounds[0].id}`);
  await api(world, "DELETE", "/agent/threads/e2e-export-b");
  // 手动存的那一种要带名字（后端：`history label is required for this source`）。
  await api(world, "POST", "/history", { label: "导出勾选那一条存的" });
  mkdirSync(join(world.packagePath, "derived"), { recursive: true });
  const organizer = new DatabaseSync(join(world.packagePath, "derived", "organizer.sqlite3"));
  organizer.exec("CREATE TABLE IF NOT EXISTS e2e_marker (note TEXT); INSERT INTO e2e_marker VALUES ('索引在');");
  organizer.close();
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1",
    name: "本机那一档",
    baseUrl: "http://127.0.0.1:9/v1",
    keyless: false,
    apiKey: FAKE_KEY,
    enabledModels: ["e2e-model"],
  });
}

async function openTransfer(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "导出 / 导入作品包…" }).click();
  const box = page.getByRole("dialog", { name: "导出 / 导入作品包" });
  await expect(box).toBeVisible();
  return box;
}

type Toggle = Partial<Record<"包含协作对话" | "包含已删除的协作对话" | "包含历史版本" | "包含索引" | "包含模型设置", boolean>>;

/** 打开那个框，按 `toggle` 勾 / 去勾，按「导出」，把下载下来的包存到这一套世界的临时目录里。 */
async function exportWith(page: Page, world: World, box: Locator, name: string, toggle: Toggle, shot?: string): Promise<string> {
  await box.getByRole("button", { name: "导出作品包" }).click();
  const pick = box.getByRole("dialog", { name: "导出作品包" });
  await expect(pick.locator('[data-export-part="history"] [data-export-size]')).toBeVisible();
  for (const [label, on] of Object.entries(toggle)) await pick.getByRole("checkbox", { name: label, exact: true }).setChecked(on);
  if (shot !== undefined) await shoot(pick.locator(":scope > div"), shot);
  const downloading = page.waitForEvent("download");
  await pick.getByRole("button", { name: "导出", exact: true }).click();
  const download = await downloading;
  const saved = join(world.dir, `${name}.zip`);
  await download.saveAs(saved);
  await expect(pick).toHaveCount(0);
  return saved;
}

const hasHistory = (names: string[]) => names.some((one) => one.startsWith("history/"));

test("导出勾选：每一样单独去掉 / 勾上各导一次，zip 里那一样有或没有、别的照旧；在线那本书一个字不动；勾模型设置包里有档案（连假密钥）", async ({ page, world }) => {
  test.setTimeout(240_000);
  await furnish(world);
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  const box = await openTransfer(page);

  // —— 缺省（照后端：协作对话、历史、索引带，已删除的、模型设置不带）。框截一张：模型设置那一勾写几个档案、含 API 密钥。 ——
  const pickBox = async () => {
    await box.getByRole("button", { name: "导出作品包" }).click();
    return box.getByRole("dialog", { name: "导出作品包" });
  };
  const preview = await pickBox();
  await expect(preview.locator('[data-export-part="modelSettings"]')).toContainText("这台电脑上的 1 个档案，含 API 密钥");
  await expect(preview).not.toContainText("永远");
  await preview.getByRole("button", { name: "取消" }).click();

  const plain = await exportWith(page, world, box, "缺省", {}, "1-export-dialog.png");
  let names = await zipEntryNames(world, plain);
  expect(names).toContain("work.sqlite3");
  expect(names).toContain("collab.sqlite3");
  expect(hasHistory(names), "缺省带历史版本").toBe(true);
  expect(names, "缺省带索引").toContain("derived/organizer.sqlite3");
  expect(names, "缺省不带模型设置").not.toContain("model-settings.json");
  let counts = await collabCountsInZip(world, plain);
  expect(counts.shownRounds, "缺省带显示中的对话").toBeGreaterThan(0);
  expect(counts.deletedRounds, "缺省不带已删除的").toBe(0);
  expect(counts.deletedThreads).toBe(0);

  // —— 去掉「包含协作对话」：一条对话都没有；历史、索引照旧 ——
  const noCollab = await exportWith(page, world, box, "不带对话", { 包含协作对话: false });
  names = await zipEntryNames(world, noCollab);
  counts = await collabCountsInZip(world, noCollab);
  expect.soft(counts, "不带协作对话：一条都没有").toEqual({ shownRounds: 0, deletedRounds: 0, threads: 0, deletedThreads: 0 });
  expect.soft(hasHistory(names)).toBe(true);
  expect.soft(names).toContain("derived/organizer.sqlite3");

  // —— 勾上「包含已删除的协作对话」：单删的那一轮、整条删的那一条都在 ——
  const withDeleted = await exportWith(page, world, box, "带已删除", { 包含已删除的协作对话: true });
  counts = await collabCountsInZip(world, withDeleted);
  expect.soft(counts.deletedRounds, "带已删除的：单删那一轮 + 整条删那一条的一轮").toBe(2);
  expect.soft(counts.deletedThreads).toBe(1);
  expect.soft(counts.shownRounds).toBeGreaterThan(0);

  // —— 去掉「包含历史版本」：history/ 下一样都没有；对话、索引照旧 ——
  const noHistory = await exportWith(page, world, box, "不带历史", { 包含历史版本: false });
  names = await zipEntryNames(world, noHistory);
  expect.soft(hasHistory(names), "不带历史版本").toBe(false);
  expect.soft(names).toContain("derived/organizer.sqlite3");
  expect.soft((await collabCountsInZip(world, noHistory)).shownRounds).toBeGreaterThan(0);

  // —— 去掉「包含索引」：没有 derived/organizer.sqlite3；历史照旧 ——
  const noIndex = await exportWith(page, world, box, "不带索引", { 包含索引: false });
  names = await zipEntryNames(world, noIndex);
  expect.soft(names, "不带索引").not.toContain("derived/organizer.sqlite3");
  expect.soft(hasHistory(names)).toBe(true);

  // —— 勾上「包含模型设置」：包里有 model-settings.json，档案连假密钥 ——
  const withSettings = await exportWith(page, world, box, "带模型设置", { 包含模型设置: true });
  const settingsText = await zipEntryText(world, withSettings, "model-settings.json");
  expect(settingsText, "勾了模型设置：包里有 model-settings.json").not.toBeNull();
  const packed = JSON.parse(settingsText ?? "{}") as { profiles?: { id: string; apiKey?: string }[] };
  expect(packed.profiles?.map((one) => one.id)).toEqual(["p1"]);
  expect(packed.profiles?.[0].apiKey).toBe(FAKE_KEY);

  // —— 在线那本书一个字不动：已删除的对话照样在（管理里还找得到） ——
  const managed = (await api(world, "GET", "/agent/manage/threads?status=deleted")) as { threadId: string }[];
  expect(managed.map((one) => one.threadId)).toContain("e2e-export-b");
  const aRounds = ((await api(world, "GET", "/agent/manage/threads/e2e-export-a")) as { rounds: { deleted: boolean }[] }).rounds;
  expect(aRounds.filter((one) => one.deleted)).toHaveLength(1);
});

/** 直接打导出接口要一个带模型设置的包（这一条问的是导入那一头；导出那一头的勾在上一条）。 */
async function exportedWithSettings(world: World): Promise<string> {
  const response = await fetch(`${world.backendBase}/packages/export?collab=true&deletedCollab=false&history=true&index=true&modelSettings=true`);
  expect(response.ok).toBe(true);
  const saved = join(world.dir, "带模型设置.zip");
  writeFileSync(saved, Buffer.from(await response.arrayBuffer()));
  expect(await zipEntryNames(world, saved)).toContain("model-settings.json");
  return saved;
}

test("导入带模型设置的包：先问（几个档案、含 API 密钥），问着的时候一个字没加；点「加进来」才加，不覆盖这台电脑上已有的档案（同 id 的换新 id）", async ({ page, world }) => {
  test.setTimeout(120_000);
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1",
    name: "本机那一档",
    baseUrl: "http://127.0.0.1:9/v1",
    keyless: false,
    apiKey: FAKE_KEY,
    enabledModels: ["e2e-model"],
  });
  const withSettings = await exportedWithSettings(world);
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  const box = await openTransfer(page);

  // —— 导入带模型设置的那个包。这台电脑上那一档先改个名、换个地址：导入不许把它盖成包里那一份 ——
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1",
    name: "本机改过的那一档",
    baseUrl: "http://127.0.0.1:19/v1",
    keyless: true,
    apiKey: null,
    enabledModels: ["e2e-model"],
  });
  const before = readSettingsFile(world) as { profiles: { id: string; name: string; baseUrl: string }[] };
  expect(before.profiles).toHaveLength(1);
  await box.getByLabel("要导入的作品包文件").setInputFiles(withSettings);
  await box.getByRole("button", { name: "导入并覆盖" }).click();
  await page.getByRole("dialog", { name: "导入确认" }).getByRole("button", { name: "导入", exact: true }).click();
  const ask = box.getByRole("dialog", { name: "包里的模型设置" });
  await expect(ask).toContainText("这个作品包里带着模型设置（1 个档案，含 API 密钥）。要不要把包里的模型设置加到这台电脑上？");
  await shoot(ask.locator(":scope > div"), "2-import-offer.png");
  // 问着的时候：一个字没加。
  expect((readSettingsFile(world) as { profiles: unknown[] }).profiles, "问着的时候不加").toHaveLength(1);
  await ask.getByRole("button", { name: "加进来", exact: true }).click();

  // 加了一档，换了新 id；本机那一档原样。
  await expect(page.getByText(/把包里的 1 个模型档案加到了这台电脑上，其中 1 个和这台电脑上已有的档案撞了 id/).first()).toBeVisible();
  await expect
    .poll(() => (readSettingsFile(world) as { profiles: { id: string }[] }).profiles.length)
    .toBe(2);
  const after = readSettingsFile(world) as { profiles: { id: string; name: string; baseUrl: string; apiKey?: string }[] };
  const local = after.profiles.find((one) => one.id === "p1");
  expect(local, "本机那一档还在、没被盖掉").toMatchObject({ name: "本机改过的那一档", baseUrl: "http://127.0.0.1:19/v1" });
  const added = after.profiles.find((one) => one.id !== "p1");
  expect(added).toMatchObject({ name: "本机那一档", baseUrl: "http://127.0.0.1:9/v1", apiKey: FAKE_KEY });
});
