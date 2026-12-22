import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { readChapterPlacesFromDisk, type DiskChapterPlace } from "./lib/db";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 左栏「＋ 添加章」点一下就建（作者 2026-10-04：「在左侧边章节列表，点击添加章的时候，先创建好新章节（默认名 未命名）、再进入
 * 章名编辑模式 默认全选文本，可以直接输入文字替换，旁边仍然有 ✅ 号」）。
 *
 * 真做一遍：真鼠标点「＋ 添加章」→ 新那一行的章名框拿到焦点、「未命名」整串选中、旁边有 ✓（截图）→ 真键盘直接敲「雨夜」回车
 * → 左栏是「雨夜」、库里是「雨夜」→ 刷新页面还是。再点一次 → 敲几个字 → Esc → 那一章叫「未命名」。第三次敲「霜降」→ 真鼠标点
 * ✓：按下那一刻框会失焦，失焦就退出编辑——✓ 要是跟着那一下撤掉，松手的 `click` 就落空了（`ChapterNameField` 头上），这一下
 * 只有真浏览器问得出来。
 *
 * 不拦网络（README 第 1 条）：改名请求只听（`page.on("request")`），收尾问磁盘。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/add-chapter-rename");

test.afterAll(async () => {
  await disposeAllWorlds();
});

async function openWrite(page: Page, world: World) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

/** 卷一那一组底下每一章「号 章名」，照屏幕上的先后（同 `volume-delete.spec.ts` 的读法）。正改着名字的那一行不在里面。 */
async function volumeOne(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const group = document.querySelector<HTMLElement>('[data-tree-group][data-group-volume="v1"]');
    if (group === null) return [];
    return [...group.children].flatMap((child) => {
      const main = child.querySelector("button");
      const number = main?.querySelector(".tabular-nums");
      if (main == null || number == null) return [];
      return [`${number.textContent} ${main.querySelector(".truncate")?.textContent ?? ""}`];
    });
  });
}

/** 库里比开头多出来的那一章（按 id 认，不按名字）。 */
function added(world: World, known: readonly DiskChapterPlace[]): DiskChapterPlace[] {
  return readChapterPlacesFromDisk(world.packagePath).filter((one) => !known.some((old) => old.id === one.id));
}

test("点「＋ 添加章」：建好「未命名」、全选着；敲「雨夜」回车落库、刷新还在；再点一次 Esc 叫「未命名」；敲名字点 ✓ 也落", async ({ page }) => {
  const world = await startSampleWorld();
  const before = readChapterPlacesFromDisk(world.packagePath);
  const renames: { path: string; body: unknown }[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "PATCH" && /^\/api\/chapters\/[^/]+$/.test(path)) {
      renames.push({ path, body: request.postDataJSON() });
    }
  });
  await openWrite(page, world);
  expect(await volumeOne(page)).toEqual(["1 入司", "2 名册", "3 青绫纸", "4 南市", "5 火班", "6 对质"]);
  const add = page.getByRole("button", { name: "在「卷一 · 青绫」末尾添加章", exact: true });

  // —— ① 点一下：建好、进编辑、全选、旁边 ✓。——
  await add.click();
  const first = page.getByRole("textbox", { name: "第7章章名", exact: true });
  await expect(first).toBeFocused();
  await expect(first).toHaveValue("未命名");
  expect(await first.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 3]);
  await expect(page.getByRole("button", { name: "确认第7章章名", exact: true })).toBeVisible();
  // 建章那一笔落了库：名字「未命名」，卷一末尾（卷内第 6 格，0 起）。
  await expect.poll(() => added(world, before).length).toBe(1);
  const [rain] = added(world, before);
  expect(rain).toMatchObject({ title: "未命名", volumeId: "v1", position: 6 });
  // 点完那一刻：指针挪开（别让悬停底色进画面），焦点和选区还在框里。
  await page.mouse.move(700, 450);
  await expect(first).toBeFocused();
  await page.locator("aside[data-float-rail]").screenshot({
    path: resolve(SHOTS, "1-just-added-selected.png"),
    animations: "disabled",
  });

  // —— ② 直接敲就替换，回车落名字。——
  await page.keyboard.type("雨夜");
  await expect(first).toHaveValue("雨夜");
  await page.keyboard.press("Enter");
  await expect(first).toHaveCount(0);
  await expect.poll(() => volumeOne(page)).toEqual(["1 入司", "2 名册", "3 青绫纸", "4 南市", "5 火班", "6 对质", "7 雨夜"]);
  await expect
    .poll(() => readChapterPlacesFromDisk(world.packagePath).find((one) => one.id === rain.id)?.title)
    .toBe("雨夜");
  // 改名那一笔带着底稿（BASECHECK）：这一章刚建出来、已确认的名字就是「未命名」。
  // 等盘上落了以后再看听到的请求要 poll：`page.on("request")` 的事件要从浏览器传回测试进程，测试进程自己读盘可能比它先到（r2 @695b236 红在这里，
  // 那一刻库里已经是「雨夜」、`renames` 还是空的）。
  await expect.poll(() => renames).toEqual([{ path: `/api/chapters/${rain.id}`, body: { title: "雨夜", base: { title: "未命名" } } }]);

  // —— ③ 刷新页面还是「雨夜」。——
  await openWrite(page, world);
  await expect.poll(() => volumeOne(page)).toEqual(["1 入司", "2 名册", "3 青绫纸", "4 南市", "5 火班", "6 对质", "7 雨夜"]);

  // —— ④ 再点一次，敲几个字，Esc：不改名、退出编辑，那一章叫「未命名」。——
  const known = readChapterPlacesFromDisk(world.packagePath);
  await add.click();
  const second = page.getByRole("textbox", { name: "第8章章名", exact: true });
  await expect(second).toBeFocused();
  await page.keyboard.type("不要的名字");
  await page.keyboard.press("Escape");
  await expect(second).toHaveCount(0);
  await expect
    .poll(() => volumeOne(page))
    .toEqual(["1 入司", "2 名册", "3 青绫纸", "4 南市", "5 火班", "6 对质", "7 雨夜", "8 未命名"]);
  await expect.poll(() => added(world, known).length).toBe(1);
  const [skipped] = added(world, known);

  // —— ⑤ 第三次：敲「霜降」，真鼠标点 ✓。——
  const known2 = readChapterPlacesFromDisk(world.packagePath);
  await add.click();
  const third = page.getByRole("textbox", { name: "第9章章名", exact: true });
  await expect(third).toBeFocused();
  await page.keyboard.type("霜降");
  await page.getByRole("button", { name: "确认第9章章名", exact: true }).click();
  await expect(third).toHaveCount(0);
  await expect
    .poll(() => volumeOne(page))
    .toEqual(["1 入司", "2 名册", "3 青绫纸", "4 南市", "5 火班", "6 对质", "7 雨夜", "8 未命名", "9 霜降"]);
  await expect.poll(() => added(world, known2).map((one) => one.title)).toEqual(["霜降"]);
  const [frost] = added(world, known2);

  // 收尾问磁盘：Esc 那一章还叫「未命名」。它比「霜降」先建，那一笔要是发了改名，「霜降」落库之前就该到了——改名请求只听到这两笔。
  expect(readChapterPlacesFromDisk(world.packagePath).find((one) => one.id === skipped.id)?.title).toBe("未命名");
  // 同上：「霜降」那一笔的请求事件可能比读盘晚到。要的照旧是恰好这两笔（Esc 那一章发了改名，这里永远等不到相等）。
  await expect.poll(() => renames).toEqual([
    { path: `/api/chapters/${rain.id}`, body: { title: "雨夜", base: { title: "未命名" } } },
    { path: `/api/chapters/${frost.id}`, body: { title: "霜降", base: { title: "未命名" } } },
  ]);
});
