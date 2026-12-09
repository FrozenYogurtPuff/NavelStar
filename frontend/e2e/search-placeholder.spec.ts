import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { railItem } from "./lib/nav";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 全书搜索框的占位字补上 SEARCHALL 加的几类（SHELFSEARCHBOLD 第 2 条，作者 12-09 批；`search.ts` 的 `SEARCH_PLACEHOLDER`，为什么这么列写在那儿），
 * 默认宽度下**一个字都不被截断**：拿框里的字体（字号、字重、字距、字体栈）把占位字排一遍量宽，比框里能放字的那一截（去掉内边距）窄才算完整。
 * 读不出 `::placeholder` 排出来多宽，所以照它的样子另排一份量；同一个字体、同一号字，排出来的宽和框里画的是一回事。
 *
 * 搜索框按读屏名字「搜索全书」找（不按占位字，改占位字不用改测试）。
 *
 * 截图 `.tmp/search-placeholder/`（1440×900）。
 */

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/search-placeholder");

test("搜索框的占位字列上笔记、写作守则，1440×900 下完整显示、不截断", async ({ page }) => {
  await mkdir(SHOTS, { recursive: true });
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByRole("button", { name: /搜索全书/ }).click();
  const box = page.getByRole("textbox", { name: "搜索全书", exact: true });
  await expect(box).toBeVisible();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("");

  const placeholder = await box.getAttribute("placeholder");
  expect(placeholder).toBe("搜正文、计划、设定、参考资料、笔记、写作守则");

  const fit = await box.evaluate((input) => {
    const el = input as HTMLInputElement;
    const css = getComputedStyle(el);
    const probe = document.createElement("span");
    for (const key of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch", "letterSpacing", "wordSpacing", "fontFeatureSettings"] as const) {
      probe.style[key] = css[key];
    }
    probe.style.position = "absolute";
    probe.style.whiteSpace = "pre";
    probe.style.visibility = "hidden";
    probe.textContent = el.placeholder;
    document.body.appendChild(probe);
    const text = probe.getBoundingClientRect().width;
    probe.remove();
    const room = el.clientWidth - Number.parseFloat(css.paddingLeft) - Number.parseFloat(css.paddingRight);
    return { text: Math.round(text * 10) / 10, room, font: `${css.fontWeight} ${css.fontSize} ${css.fontFamily}` };
  });
  // 量到的是真排出来的一串（不是 0），而且放得下。
  expect(fit.text, JSON.stringify(fit)).toBeGreaterThan(200);
  expect(fit.text, JSON.stringify(fit)).toBeLessThanOrEqual(fit.room);
  test.info().annotations.push({ type: "placeholder-fit", description: JSON.stringify(fit) });
  console.log(`[search-placeholder] ${JSON.stringify(fit)}`);

  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "1-搜索框-占位字.png"), animations: "disabled" });
});
