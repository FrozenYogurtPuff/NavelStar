import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 全书搜索停一下再发、输入法拼着不发、旧结果点不进去（EXP-BATCH45 第 3 条前端那一半）。真浏览器、真后端、样书，不拦网络（README 第 1 条）。
 *
 * - 连敲：同一拍里连着三下 input（一次 `evaluate` 里发完，中间不会有计时器插进来，不靠敲键的快慢）→ 只发最后那一个词。
 * - 输入法：CDP `Input.imeSetComposition` 组字、`Input.insertText` 上屏（同 `editor-ime-outside.spec.ts`）。拼着的时候一条都不发；列表里
 *   那一份是上一个词的，变淡、真鼠标点下去不跳（`inert`）；上屏以后发一次，新的回来就点得进去。
 *   「请求在路上」那一段这里造不出来（不拦网络），在 vitest `search.test.tsx` 那一格；拼字那一段和它是同一个「旧的那一份」。
 */

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const box = (page: Page) => page.getByRole("textbox", { name: "搜索全书", exact: true });
const list = (page: Page) => page.getByRole("list", { name: "搜索结果" });

/** 从现在起发出去的 `GET /search` 的非空词，按先后。 */
function searchesFrom(page: Page): () => string[] {
  const asked: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/search") {
      const q = url.searchParams.get("q") ?? "";
      if (q !== "") asked.push(q);
    }
  });
  return () => [...asked];
}

async function compose(cdp: CDPSession, text: string) {
  await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
}

test("连着三下只发最后那一个词；输入法拼着不发、旧结果点不进去，上屏发一次、新结果点得进去", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  const asked = searchesFrom(page);
  await page.getByRole("button", { name: /搜索全书/ }).click();
  await expect(box(page)).toBeFocused();

  // 同一拍里「青」「青绫」「青绫纸」三下 input。
  await box(page).evaluate((input) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const value of ["青", "青绫", "青绫纸"]) {
      setValue.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await expect(list(page).getByRole("button").first()).toBeVisible({ timeout: 15_000 });
  await expect(list(page)).not.toHaveAttribute("data-search-stale");
  await page.waitForTimeout(600);
  expect(asked()).toEqual(["青绫纸"]);
  const oldFirst = await list(page).getByRole("button").first().getAttribute("aria-label");

  // 输入法：全选以后组字（组的字盖掉选中的那一段），拼音字母拼了好几下。拼着的时候一条都不发，列表里那一份算旧的。
  const cdp = await page.context().newCDPSession(page);
  await box(page).press("ControlOrMeta+A");
  for (const letters of ["s", "shen", "shenyan"]) await compose(cdp, letters);
  await expect(box(page)).toHaveValue("shenyan");
  await expect(list(page)).toHaveAttribute("data-search-stale", "");
  await page.waitForTimeout(600);
  expect(asked(), "拼着的时候发了").toEqual(["青绫纸"]);

  // 上屏：发一次，发的是上屏的字；新的回来就不再变淡。
  await cdp.send("Input.insertText", { text: "沈砚" });
  await expect(box(page)).toHaveValue("沈砚");
  await expect(list(page)).not.toHaveAttribute("data-search-stale", { timeout: 15_000 });
  await page.waitForTimeout(600);
  expect(asked()).toEqual(["青绫纸", "沈砚"]);
  const fresh = await list(page).getByRole("button").first().getAttribute("aria-label");

  // 再拼一个字：列表里「沈砚」那一份又是旧的。真鼠标点在第一条上（`force`：不等它变得点得动）→ 面板不关、不跳（跳成了那一下就收起面板，
  // 同一个事件里卸掉）。这一下点走了焦点，浏览器把拼到一半的「q」上了屏、停一下就去搜「q」，列表随后换成「q」的结果——~~再问「那一条还在」~~：
  // 负载高时「q」的结果抢在那一句前面回来，10 次红过 1 次（`rep10-new-search-debounce.txt`），问的不是这一条要证的事。
  await expect(page.getByRole("button", { name: fresh! })).toBeVisible();
  await box(page).press("ControlOrMeta+A");
  await compose(cdp, "q");
  await expect(list(page)).toHaveAttribute("data-search-stale", "");
  await list(page).getByRole("button").first().click({ force: true });
  await expect(box(page)).toBeVisible();

  // 换一个词、新的回来：点得进去，面板收起。
  await box(page).fill("青绫纸");
  await expect(list(page)).not.toHaveAttribute("data-search-stale", { timeout: 15_000 });
  await expect(list(page).getByRole("button").first()).toHaveAttribute("aria-label", oldFirst!);
  await list(page).getByRole("button").first().click();
  await expect(box(page)).toHaveCount(0);
});
