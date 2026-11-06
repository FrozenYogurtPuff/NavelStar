import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readPlanNodeFromDisk } from "./lib/db";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 打字那一笔指着的东西被后端删了（EXP-BATCH7 单 25 · R5，单 4 37b37d8 M2 带来的回归；exp 探针 `exp-batch6-evidence/r/probe-keep-404.mjs`）。
 *
 * 探针那个场景：样例书「故事计划 → 故事线」点开「青绫私信」，在「摘要」末尾补一句；那一笔发出去时后端已经删了这个节点（探针按住那一笔、从后端删掉、
 * 再放过去，顶替 AI 删）。这里不拦网络：**先**从后端删掉（这一页不知道，同 AI 在后端删、这一页还没接书那一刻），**再**补那一句——那一笔照样回 404，
 * 走的是同一条路（写入链合并器里 keep 那一种回 `not_found`）。
 *
 * ~~4afe2f1：横条收不掉（「重试保存」又 404；「知道了」后焦点一离开又发一次、又回来）、关页一直问、导出整书被拦「没有导出：有改动没保存成功……」~~。
 * 现在：横条说一次、没有「重试保存」、顶栏「已保存」；字摆在横条下面那一块里能复制走；焦点离开不再发；导出整书照常导出；那一块在时关页问一声、「知道了」以后不问（作者 11-06 定 B）。
 *
 * 截图在 `.tmp/keep-removed/`：横条和那一块字（新字，要作者看）。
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
const SHOTS = resolve(HERE, "../../.tmp/keep-removed");
const NODE = "青绫私信";

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 输入框 / 文本框：光标放到最后，打一句（同 `save-reliability.spec.ts`）。 */
async function appendTo(page: Page, box: Locator, words: string) {
  await box.click();
  await box.evaluate((field: HTMLTextAreaElement | HTMLInputElement) => field.setSelectionRange(field.value.length, field.value.length));
  await page.keyboard.insertText(words);
}

/** 故事计划 · 故事线：点大纲里「主线」第 2 个节点（「青绫私信」），详情里那一格「摘要」（同 `save-reliability.spec.ts`）。 */
async function openNodeBody(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  const pane = page.locator('[data-pane-fit="故事线"]');
  await pane.getByRole("tree", { name: "故事线大纲" }).getByRole("region", { name: "主线", exact: true }).getByRole("textbox", { name: "2 标题", exact: true }).click();
  const details = pane.locator("[data-plan-details]");
  await expect(details.getByRole("textbox", { name: "节点标题" })).toHaveValue(NODE);
  return details.getByRole("textbox", { name: "摘要", exact: true });
}

test("计划节点摘要里补一句、那一刻它已经被后端删掉：横条说一次、没有「重试保存」、顶栏「已保存」；字摆在下面能复制走；焦点离开不再发；导出整书照常导出；那一块在时关页问一声，「知道了」以后不问", async ({
  page,
  world,
}) => {
  // 刀那一轮（去掉修法）soft 七句全红、各等满缺省 20 秒，再加导出那 15 秒、关页那一句，120 秒不够走到底（见下面那段）。
  test.setTimeout(300_000);
  const words = "删掉以后补的一句。";
  await page.goto("/");
  const body = await openNodeBody(page);
  const node = readPlanNodeFromDisk(world.packagePath, NODE);
  const patches: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" && new URL(request.url()).pathname === `/api/plan-nodes/${node.id}`) patches.push(request.url());
  });

  // 后端删掉它（同 AI 采纳「删计划节点」那一笔：带墓碑）。这一页不知道。
  const removed = await page.request.delete(`${world.baseURL}/api/plan-nodes/${node.id}?tombstone=1`);
  expect(removed.ok(), await removed.text()).toBe(true);
  const answered = page.waitForResponse((response) => response.request().method() === "PATCH" && new URL(response.url()).pathname === `/api/plan-nodes/${node.id}`);
  await appendTo(page, body, words);
  expect((await answered).status()).toBe(404);

  /*
    下面关页之前那几句都是 `expect.soft`：**每一句都要能单独红**，前面一句红了不许挡住后面的（去掉修法那一刀要红在「导出不拦」「关页不问」，
    横条那一句先红就停在那儿的话，那两句根本没走到）。最后关页那一句是硬的。soft 那几句照缺省等（满负载时 404 回来以后屏幕跟上可能要好几秒，
    ~~只等 5 秒~~ 会在正常那一路偶发红——CONTROL 11-06，同 10-07「别单写短上限」）；整条的上限放到 300 秒，够刀那一轮七句全红、各等满缺省
    还走得到导出、关页（1bb6a31 那一轮刀一就是 120 秒吃光、超时停在「作品菜单」那一下）。正常那一路照样几秒就过。
  */
  const alert = page.getByRole("alert");
  await expect.soft(alert).toContainText(`计划树「${NODE}」已经不在书里了`);
  // 不缀后端那句英文（~~「服务说：no such plan node」~~，CONTROL 11-06）。
  await expect.soft(alert).not.toContainText("服务说");
  await expect.soft(alert.getByRole("button", { name: "重试保存" })).toHaveCount(0);
  const held = page.locator("[data-held-gone]");
  await expect.soft(held.locator("[data-held-text]")).toHaveText(`${node.body}${words}`);
  await expect.soft(held.getByRole("button", { name: "复制没存进去的字" })).toBeVisible();
  // 顶栏那颗点照「书里该存的都存了」算（作者 11-06 定 B）：~~红着的「未保存」等下一笔存成~~。截图里那颗点是绿的。
  await expect.soft(page.getByTestId("save-status")).toHaveText("已保存");
  await shoot(page, "gone-banner-and-text.png");

  // 横条上「知道了」（焦点跟着离开摘要框）：合并器里没有它了，不再发、横条不回来（~~又发一次、又 404、横条又回来~~）。
  await alert.getByRole("button", { name: "知道了" }).click();
  await page.waitForLoadState("networkidle");
  expect.soft(patches, "失焦以后又发了一次").toHaveLength(1);
  await expect.soft(page.getByRole("alert")).toHaveCount(0);
  // 字那一块作者点它自己的「知道了」才收。
  await expect.soft(held).toBeVisible();

  // 导出整书照常导出（~~「没有导出：有改动没保存成功。先把它保存好再导出……」~~）。被拦就没有下载：等满 60 秒记一笔（~~15 秒~~，正常那一路满负载时
  // 导出也可能要好几秒），接着往下走到关页那一句。
  const downloading = page.waitForEvent("download", { timeout: 60_000 }).catch(() => null);
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "导出整书", exact: true }).click();
  const exported = await downloading;
  expect.soft(exported?.suggestedFilename() ?? "导出被拦了，没有下载", "导出整书").toMatch(/\.txt$/);
  await expect.soft(page.getByText(/^没有导出：/)).toHaveCount(0);

  /*
    关页（作者 11-06 定 B）：那一块「没存进去的字」还在时问一声（同 M1 那个浏览器框；那几个字只在这一页的内存里）——选「留下」，这一页还在；
    点了那一块的「知道了」以后不问，页关得掉。~~一直不问~~（4afe2f1 是一直问、c173410 是一直不问）。
  */
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.dismiss();
  });
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked.length > 0 || page.isClosed()).toBe(true);
  expect(asked, "那一块还在、关页没问").toEqual(["beforeunload"]);
  expect(page.isClosed()).toBe(false);
  // 点那一块自己的「知道了」（刀那一轮这一块可能根本没有：没有就跳过，下面关页那一句照样问得出来）。
  const dismissHeld = held.getByRole("button", { name: "知道了" });
  if (await dismissHeld.isVisible()) await dismissHeld.click();
  await expect.soft(held).toHaveCount(0);
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => page.isClosed()).toBe(true);
  expect(asked, "「知道了」以后关页又问了").toEqual(["beforeunload"]);
});
