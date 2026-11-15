import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 判「改得碎不碎」的单位从一句缩到半句；括号里面不切（作者 2026-10-14：「之前说diff交错的话单独开一段：旧段红、新段绿。然后说粒度缩小到
 * 一句话或半句话。可以用逗号、分号、句号、问号、叹号、破折号等进行分割」，附一张卷纲 diff 截图：「比如这句话，前面的几处应该是括号内删除
 * 即可，而不是前红后绿，应该是分割有误。」）。
 *
 * 就是作者截图那一处：卷纲全屏单编的 live 预览。字用 CONTROL 复现时那段自造文字（结构同截图，不是作者书里的字）：AI 把后面三句并成一句、
 * 中间改成分号，括号里那一段对白删掉。先真写上卷纲（`PUT /volumes/v1/outline`），再让 AI 真提一条改卷纲（走 `/agent/chat` 记下，同
 * `diff-stacked.spec.ts` 章纲那一条），进 live 看：
 *
 * - 括号那一截（「（“……”“……”）」）是**一整块删除**，不在先红后绿那一对块里，中间也不夹一个没动的逗号；
 * - 整段只有一对先红后绿：「但退回来的每一份都夹一张便条，」→「退回的每一份方案都夹一张便条，」（照现在的阈值它还是碎的，阈值的事）；
 * - 别的逐字：「。」→「；」就地改，删掉的几截只红，「回头想想~~又~~像在提醒~~他~~阿青。」就地改。
 *
 * 切法和排法的细账在 `src/diff.test.ts`（「按半句切」「按半句：括号里面不切」两组）。不拦网络（README 第 1 条）。截图放 `.tmp/diff-clause/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/diff-clause");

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

const BEFORE =
  "【组长】：外勤组组长，男，四十出头（名字未定）。开会永远走题（“你知道饺子皮先放哪一边吗？”“方案写得像信，信是不能报账的哦。”），签字有时盖印、有时画只狗。没人知道他是真迷糊、在装傻，还是早就看透了一切——阿青的假方案每一份都批了，但退回来的每一份都夹一张便条，看着像随手乱写，回头想想又像在提醒他。本卷不揭底。另：会议室的钥匙只有他有。";
const AFTER =
  "【组长】：外勤组组长，男，四十出头（名字未定）。开会永远走题，签字有时盖印、有时画只狗；退回的每一份方案都夹一张便条，回头想想像在提醒阿青。会议室的钥匙只有他有。";
const BRACKET = "（“你知道饺子皮先放哪一边吗？”“方案写得像信，信是不能报账的哦。”）";

/** 同 `diff-stacked.spec.ts`：创作页上点第 3 章那根脉络、点开第 1 轮那张提议、从胶囊条上进 live mode（~~从 live 面板~~，10-15 挪到顶上）。 */
async function enterLive(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  // ~~live 面板（「live mode 进度」那张卡）上的「待处理 1 条」+「进入」~~：作者 10-14 / 10-15 挪到顶上那一条胶囊条（卡改名「提议列表」）。
  // 「待处理」和「进入」在输入框上面那一条上（第二期 2c，~~协作栏最上面那条胶囊条~~）。
  const bar = page.locator("[data-proposal-bar]");
  await expect(bar.getByText("1 条待处理")).toBeVisible({ timeout: 60_000 });
  await bar.getByRole("button", { name: "进入 live mode" }).click();
}

test("卷纲全屏单编：括号那一截一整块只红，不进先红后绿那一对、中间不夹没动的逗号；整段只有阈值判碎的那一截先红后绿", async ({ page, world }) => {
  // 样例包的卷没写卷纲：先真写上（同作者在单编里敲进去的那一条路）。
  const put = await fetch(`${world.backendBase}/volumes/v1/outline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: BEFORE }),
  });
  expect(put.status).toBe(200);
  await proposeToolRounds(world, {
    threadId: "e2e-diff-clause-volume",
    chapterId: "c3",
    rounds: [[{ tool: "propose_outline", args: { scope: "volume", id: "v1", outline: AFTER, rationale: "三句并一句" } }]],
  });
  await enterLive(page);
  // 改纲是改一篇已经在的字：live 默认开单编（作者 09-23）。
  const doc = page.getByRole("region", { name: "卷一 · 青绫卷纲文档" });
  const preview = doc.getByRole("article", { name: "正文预览" });
  await expect(preview).toBeVisible();

  // 括号那一截：一整块删除，字就是整个括号；它不在先红后绿那两块里。
  const bracket = preview.locator('[data-diff="removed"]', { hasText: "饺子皮" });
  await expect(bracket).toHaveCount(1);
  await expect(bracket).toHaveText(BRACKET);
  await expect(preview.locator("[data-stacked]", { hasText: "饺子皮" })).toHaveCount(0);
  await expect(preview.locator("[data-diff]", { hasText: "报账" })).toHaveCount(1);
  // 紧挨着它的两边是没动的字：前面「开会永远走题」，后面「，签字有时盖印、有时画只狗」——不是「~~（“…像信~~，~~信是…），~~」。
  const around = await bracket.evaluate((node) => ({
    before: node.previousSibling?.textContent ?? "",
    beforeMarked: node.previousElementSibling?.hasAttribute("data-diff") === true && node.previousSibling === node.previousElementSibling,
    after: node.nextSibling?.textContent ?? "",
    afterMarked: node.nextElementSibling?.hasAttribute("data-diff") === true && node.nextSibling === node.nextElementSibling,
  }));
  expect(around.before.endsWith("开会永远走题"), JSON.stringify(around)).toBe(true);
  expect(around.after.startsWith("，签字有时盖印、有时画只狗"), JSON.stringify(around)).toBe(true);
  expect(around.beforeMarked || around.afterMarked, JSON.stringify(around)).toBe(false);

  // 整段只有一对先红后绿：阈值判碎的那一截（单子：照实，不为它动阈值）。
  await expect(preview.getByRole("group")).toHaveCount(2);
  await expect(preview.getByRole("group", { name: "原文" })).toHaveText("但退回来的每一份都夹一张便条，");
  await expect(preview.getByRole("group", { name: "改后" })).toHaveText("退回的每一份方案都夹一张便条，");
  await expect(preview.locator('[data-stacked-scope="sentence"]')).toHaveCount(2);

  // 别的逐字：删掉的几截只红、「。」→「；」「他」→「阿青」就地改。
  await expect(preview.locator('[data-diff="removed"]:not([data-stacked])')).toHaveText([
    BRACKET,
    "。",
    "没人知道他是真迷糊、在装傻，还是早就看透了一切——阿青的假方案每一份都批了，",
    "看着像随手乱写，",
    "又",
    "他",
    "本卷不揭底。另：",
  ]);
  await expect(preview.locator('[data-diff="added"]:not([data-stacked])')).toHaveText(["；", "阿青"]);

  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, "volume-outline-clause.png"), animations: "disabled" });
});
