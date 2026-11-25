import { expect, test as base, type Page } from "@playwright/test";
import { sampleText, type TextSample } from "./lib/contrast";
import { clickRailPage, openBookHistory, railItem, type RailPage } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  默认主题的字和记号都看得清（单子 order-default-contrast 第 5 步，作者 11-25「都做」）：默认主题下九页（正文、故事线、大纲、时间轴、时序图、设定卡、参考资料、
  历史、设置每一类）+ 书架，每个有字的元素对它背后真实叠出来的底不到 3:1 的，一处都不许有（量法 `lib/contrast.ts`）。
  ~~默认主题自己 315 处不到 3:1（最左栏分类名 2.35、协作栏上下文那一行的分隔点 1.47、各页章号 / 计数 / 「＋」…）~~——CONTRAST 把写字那一处的颜色换成调色板里
  同一条梯子上的深一档（纸面上 978c82、窗口 / 面板上 8d8277），调色板本身的值一格没动。
  这里只量默认主题：别的 13 套是从默认算出来的，前后按同一个元素比在 worker-out/default-contrast 的探针里（不进门槛，太慢）。
  不量的：「字正文排版」预览里前后两段示意文字（`[data-text-preview]`，aria-hidden、故意画淡，看的是段距）。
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

const PAGES: RailPage[] = ["故事线", "大纲", "时间轴", "时序图", "设定卡", "参考资料"];

type Failure = { where: string; text: string; ratio: number; fg: number[]; bg: number[] };

async function failuresOn(page: Page, where: string): Promise<Failure[]> {
  // 鼠标挪开、焦点放掉：量的是平时的样子，不是悬停 / 聚焦那一下。
  await page.mouse.move(1436, 450);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  // 等颜色过渡跑完再量：按钮刚从「不能点」变成能点（`transition` 带着颜色），切过来马上量会量到半路的颜色——设置 · 作品文件夹的「保存」红过一次
  // （浅字压在禁用那一格灰底上 1.6）。只等 CSS 过渡，不等转圈那种一直转的动画。
  await page.waitForTimeout(300);
  await page.evaluate(() => Promise.all(document.getAnimations().filter((one) => one instanceof CSSTransition).map((one) => one.finished.catch(() => undefined))));
  const samples: TextSample[] = await sampleText(page, { skip: "[data-text-preview]" });
  expect(samples.length, `${where} 一个带字的元素都没量到`).toBeGreaterThan(0);
  return samples
    .filter((one) => !one.image && one.ratio < 3 - 0.005)
    .map((one) => ({ where, text: one.text, ratio: one.ratio, fg: one.fg, bg: one.bg }));
}

test("默认主题：九页 + 设置每一类 + 书架，字和记号对背后的底都到 3:1", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect(railItem(page, "正文")).toBeVisible();
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "default");

  const failures: Failure[] = [...(await failuresOn(page, "正文"))];
  for (const label of PAGES) {
    await railItem(page, label).click();
    await expect(railItem(page, label)).toHaveAttribute("aria-current", "page");
    failures.push(...(await failuresOn(page, label)));
  }
  await openBookHistory(page);
  failures.push(...(await failuresOn(page, "历史")));

  await clickRailPage(page, "设置");
  const nav = page.getByRole("navigation", { name: "设置分类" });
  await expect(nav).toBeVisible();
  const labels = await nav.getByRole("button").evaluateAll((all) => all.map((one) => (one.textContent ?? "").trim()));
  expect(labels.length, "设置分类一类都没有").toBeGreaterThan(0);
  for (const [index, label] of labels.entries()) {
    await nav.getByRole("button").nth(index).click();
    await expect(nav.getByRole("button").nth(index)).toHaveAttribute("aria-current", "page");
    failures.push(...(await failuresOn(page, `设置 · ${label}`)));
  }

  await page.getByRole("button", { name: "回到书架", exact: true }).click();
  await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();
  failures.push(...(await failuresOn(page, "书架")));

  expect(failures, failures.map((one) => `${one.where}「${one.text}」${one.ratio} fg ${one.fg} bg ${one.bg}`).join("\n")).toEqual([]);
});
