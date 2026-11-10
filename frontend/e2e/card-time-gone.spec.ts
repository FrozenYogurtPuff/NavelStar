import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page, type Route } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 卡在某一刻的描述正打着字，那个**时间点**（不是卡）被后端删了（EXP-BATCH8 单 26 · R6，单 25 没盖到的一种；exp 探针
 * `exp-batch6-evidence/r/probe-card-time-gone.mjs`）。
 *
 * 探针那个场景：样例书「世界观」→「沈砚」→ 版本轴展开「青绫案发」→「查看 青绫抵司 · 更新」，在描述末尾补一句；按住那一笔 PUT（`page.route`，同探针的 CDP
 * Fetch），从后端删掉这个时间点（`DELETE /time-nodes/{id}?tombstone=1`，顶替 AI 删），再放过去。
 *
 * ~~f4f786a：那一笔回 422，横条「设定卡「沈砚」还没存进包里……原因：服务返回了错误：card time reference must name a time point」+「重试保存」（重试又 422）、
 * 关页一直问、「导出整书」被「有改动没保存成功」拦~~。现在后端回 404 `time_point_not_found`（be 41ce070），走单 25 那条路：横条说一次、说的是**时间点**不在了、
 * 没有后端那句英文、没有「重试保存」；字摆在横条下面那一块里（说清哪张卡、哪一刻）、能复制走；焦点离开不再发；导出整书照常导出；那一块在时关页问一声，
 * 「知道了」以后不问（作者 11-06 定 B，同 `keep-removed.spec.ts`）。
 *
 * 截图在 `.tmp/card-time-gone/`：横条和那一块字（新字，要作者看）。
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
const SHOTS = resolve(HERE, "../../.tmp/card-time-gone");
const CARD = "沈砚";
const TIME = "青绫抵司";

type Card = { id: string; title: string; snapshots: Record<string, string> };
type TimeNode = { id: string; title: string; kind: "point" | "folder" };

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const main = (page: Page) => page.locator("[data-world-main]");
const rail = (page: Page) => main(page).getByRole("group", { name: "版本轴" });

test("设定卡「沈砚」在「青绫抵司」那一刻的描述补一句、那一笔在路上时这个时间点被后端删了：横条说时间点不在了、没有英文、没有「重试保存」；字摆在下面（哪张卡、哪一刻）；焦点离开不再发；导出整书照常导出；那一块在时关页问一声，「知道了」以后不问", async ({
  page,
  world,
}) => {
  // 同 `keep-removed.spec.ts`：刀那一轮 soft 那几句全红、各等满缺省 20 秒，再加导出那 60 秒、关页那一句，120 秒走不到底。
  test.setTimeout(300_000);
  const words = "（作者正在补的一句）";
  const book = (await (await page.request.get(`${world.baseURL}/api/work`)).json()) as { concepts: Card[]; timeNodes: TimeNode[] };
  const card = book.concepts.find((one) => one.title === CARD);
  const time = book.timeNodes.find((one) => one.title === TIME && one.kind === "point");
  if (card === undefined || time === undefined) throw new Error(`样例书里没有设定卡「${CARD}」或时间点「${TIME}」`);
  const own = card.snapshots[time.id];
  if (own === undefined) throw new Error(`「${CARD}」在「${TIME}」没有自己的那一份描述`);
  const path = `/api/cards/concept/${card.id}/text`;

  await page.goto("/");
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await expect(main(page)).toBeVisible();
  await page.getByRole("tab", { name: "卡片", exact: true }).click();
  await page.locator(`[data-world-list] [data-setting-row="${card.id}"]`).click();
  // 青绫抵司在「青绫案发」那一组里，版本轴缺省把那一组折着（同 `card-fields.spec.ts` 的 `view`）。
  const fold = rail(page).getByRole("button", { name: "展开 青绫案发" });
  if (await fold.count()) await fold.click();
  await rail(page).getByRole("button", { name: new RegExp(`^查看 ${TIME}( · 更新)?$`) }).click();
  const box = main(page).getByRole("textbox", { name: "描述", exact: true });
  await expect(box).toHaveValue(own);
  await expect(box).toBeEditable();

  const puts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname === path) puts.push(request.url());
  });
  // 按住第一笔 PUT（这一页不知道后端要删那个时间点；同探针）。后面的照常过。
  let held: Route | null = null;
  let heldNow: () => void = () => undefined;
  const holding = new Promise<void>((done) => {
    heldNow = done;
  });
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() === "PUT" && held === null) {
      held = route;
      heldNow();
      return;
    }
    await route.fallback();
  });

  await box.click();
  await box.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(field.value.length, field.value.length));
  await page.keyboard.insertText(words);
  await holding;
  // 后端删掉这个时间点（同 AI 采纳「删时间点」那一笔：带墓碑）。卡还在。
  const removed = await page.request.delete(`${world.baseURL}/api/time-nodes/${time.id}?tombstone=1`);
  expect(removed.ok(), await removed.text()).toBe(true);
  const answered = page.waitForResponse((response) => response.request().method() === "PUT" && new URL(response.url()).pathname === path);
  await (held as Route | null)?.continue();
  const answer = await answered;
  expect(answer.status()).toBe(404);
  expect(((await answer.json()) as { error?: string }).error).toBe("time_point_not_found");

  /*
    下面关页之前那几句都是 `expect.soft`（同 `keep-removed.spec.ts`）：每一句都要能单独红，前面一句红了不许挡住后面的（「照旧只认 not_found」那一刀要红在
    导出那一句，横条那一句先红就停在那儿的话导出根本没走到）。soft 那几句照缺省等，不单写短上限。最后关页那一句是硬的。
  */
  const alert = page.getByRole("alert");
  // 说的是时间点不在了（~~「设定卡「沈砚」已经不在书里了」~~：卡还在）。
  await expect.soft(alert).toContainText(`设定卡「${CARD}」在「${TIME}」那一刻的描述没地方存了：「${TIME}」这个时间点已经不在书里了`);
  // 不缀后端那句英文（~~「原因：服务返回了错误：card time reference must name a time point」~~）。
  await expect.soft(alert).not.toContainText("card time reference");
  await expect.soft(alert).not.toContainText("服务说");
  await expect.soft(alert.getByRole("button", { name: "重试保存" })).toHaveCount(0);
  const heldBlock = page.locator("[data-held-gone]");
  await expect.soft(heldBlock.locator("[data-held-text]")).toHaveText(`${own}${words}`);
  // 那一块也说清是哪张卡、哪一刻。
  await expect.soft(heldBlock).toContainText(`设定卡「${CARD}」在「${TIME}」那一刻的描述没地方存了`);
  await expect.soft(heldBlock.getByRole("button", { name: "复制没存进去的字" })).toBeVisible();
  await expect.soft(page.getByTestId("save-status")).toHaveText("已保存");
  await shoot(page, "time-gone-banner-and-text.png");

  // 横条上「知道了」（焦点跟着离开描述框）：合并器里没有它了，不再发、横条不回来。
  await alert.getByRole("button", { name: "知道了" }).click();
  await page.waitForLoadState("networkidle");
  expect.soft(puts, "失焦以后又发了一次").toHaveLength(1);
  await expect.soft(page.getByRole("alert")).toHaveCount(0);
  await expect.soft(heldBlock).toBeVisible();

  // 导出整书照常导出（~~「没有导出：有改动没保存成功。先把它保存好再导出……」~~）。被拦就没有下载：等满 60 秒记一笔，接着往下走到关页那一句。
  const downloading = page.waitForEvent("download", { timeout: 60_000 }).catch(() => null);
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "导出整书", exact: true }).click();
  const exported = await downloading;
  expect.soft(exported?.suggestedFilename() ?? "导出被拦了，没有下载", "导出整书").toMatch(/\.txt$/);
  await expect.soft(page.getByText(/^没有导出：/)).toHaveCount(0);

  // 关页（作者 11-06 定 B，同 `keep-removed.spec.ts`）：那一块还在时问一声，选「留下」；点了那一块的「知道了」以后不问，页关得掉。
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.dismiss();
  });
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked.length > 0 || page.isClosed()).toBe(true);
  expect(asked, "那一块还在、关页没问").toEqual(["beforeunload"]);
  expect(page.isClosed()).toBe(false);
  // 刀那一轮这一块可能根本没有：没有就跳过，下面关页那一句照样问得出来。
  const dismissHeld = heldBlock.getByRole("button", { name: "知道了" });
  if (await dismissHeld.isVisible()) await dismissHeld.click();
  await expect.soft(heldBlock).toHaveCount(0);
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => page.isClosed()).toBe(true);
  expect(asked, "「知道了」以后关页又问了").toEqual(["beforeunload"]);
});
