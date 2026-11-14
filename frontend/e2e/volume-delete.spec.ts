import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { readChapterPlacesFromDisk, readVolumesFromDisk } from "./lib/db";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 删卷（作者 2026-09-30：「参考侧边栏删除章节的方式，添加删除卷。鼠标hover到卷上的时候，↗ 旁边也出现一个 x，点击后可以删除卷。
 * 默认卷中的内容保持章节数字不变，也就是说如果前面有卷就自动合并到前面卷，否则合并到后面的卷中。」）。
 *
 * 真做一遍：真鼠标指到卷那一行、× 才显出来；真的原生确认框（`page.on("dialog")` 读原文，先取消一次、一笔不写，再点头）；收尾问两处
 * ——**磁盘**上全书按顺序数下来的章 id 一模一样、并过去的章落在哪一卷的第几格，和**侧栏**上每一组底下的号。
 *
 * 不拦网络（README 第 1 条）。第二条用例的铺垫（把一章挪进未分卷、删掉卷二）直接打后端的接口，不经界面，开页之前做完。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/structure-edits");

test.afterAll(async () => {
  await disposeAllWorlds();
});

async function openWrite(page: Page, world: World) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

/** 创作页左栏那棵树：每一组（一卷，或「未分卷」）的名字，和它底下每一章「号 章名」，都照屏幕上的先后。 */
async function sidebar(page: Page): Promise<[string, string[]][]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-tree-group]")].map((group) => {
      const head = group.firstElementChild?.querySelector(".truncate")?.textContent ?? "";
      const chapters = [...group.children].flatMap((child) => {
        const main = child.querySelector("button");
        const number = main?.querySelector(".tabular-nums");
        if (main == null || number == null) return [];
        return [`${number.textContent} ${main.querySelector(".truncate")?.textContent ?? ""}`];
      });
      return [head, chapters] as [string, string[]];
    }),
  );
}

/**
 * 原生确认框截不到图（headless chromium 不画它，`page.screenshot` 也只截页面）。这里把 `dialog.message()` 的原文照系统确认框的样子
 * 排在页面上截一张，框上写明它是照原文排的——截的是那几行字，不是那个框。
 */
async function drawDialogText(page: Page, message: string) {
  await page.evaluate((text) => {
    const veil = document.createElement("div");
    veil.id = "e2e-dialog-text";
    veil.style.cssText =
      "position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:rgba(0,0,0,.18);font-family:-apple-system,system-ui,sans-serif";
    const card = document.createElement("div");
    card.style.cssText =
      "width:420px;background:#fff;border-radius:12px;box-shadow:0 18px 50px rgba(0,0,0,.25);padding:20px 22px 16px;color:#222";
    const note = document.createElement("div");
    note.textContent = "（e2e 照 dialog.message() 原文排版——headless 截不到原生确认框）";
    note.style.cssText = "font-size:11px;color:#999;margin-bottom:10px";
    const body = document.createElement("div");
    body.textContent = text;
    body.style.cssText = "white-space:pre-wrap;font-size:14px;line-height:1.6";
    const buttons = document.createElement("div");
    buttons.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:16px;font-size:13px";
    for (const [label, style] of [
      ["取消", "border:1px solid #ccc;background:#fff"],
      ["确定", "border:1px solid #2563eb;background:#2563eb;color:#fff"],
    ]) {
      const button = document.createElement("span");
      button.textContent = label;
      button.style.cssText = `${style};border-radius:6px;padding:4px 14px`;
      buttons.append(button);
    }
    card.append(note, body, buttons);
    veil.append(card);
    document.body.append(veil);
  }, message);
}

test("指到卷二那一行出 ×；真确认框取消一笔不写，点头之后两章并进卷一末尾，全书章序和号一格不变", async ({ page }) => {
  const world = await startSampleWorld();
  const before = readChapterPlacesFromDisk(world.packagePath);
  await openWrite(page, world);
  expect(await sidebar(page)).toEqual([
    ["卷一 · 青绫", ["1 入司", "2 名册", "3 青绫纸", "4 南市", "5 火班", "6 对质"]],
    ["卷二 · 未名", ["7 旧档重启", "8 认纸"]],
  ]);

  // 平时 × 是透明的，指到卷那一行才显出来（↗ 常显）。按名字找要 exact：删完底下那一条「撤回删除「卷二 · 未名」」也含这几个字（单 31 第一步）。
  const cross = page.getByRole("button", { name: "删除「卷二 · 未名」", exact: true });
  const jump = page.getByRole("button", { name: "去故事计划改「卷二 · 未名」的卷纲" });
  await page.mouse.move(4, 4);
  await expect(cross).toHaveCSS("opacity", "0");
  await expect(jump).toHaveCSS("opacity", "1");
  await page.getByRole("button", { name: /^卷二 · 未名/ }).hover();
  await expect(cross).toHaveCSS("opacity", "1");
  await page.locator("aside[data-float-rail]").screenshot({
    path: resolve(SHOTS, "1-volume-hover-x.png"),
    animations: "disabled",
  });

  // 真确认框：先取消——一个字节都不写。
  let said = "";
  page.once("dialog", (dialog) => {
    said = dialog.message();
    void dialog.dismiss();
  });
  await cross.click();
  await expect.poll(() => said).not.toBe("");
  expect(said).toBe(
    ["删除「卷二 · 未名」？", "", "里面的 2 章会并进「卷一 · 青绫」（章的序号不变）。", "这一卷的卷纲会一起删掉。"].join("\n"),
  );
  await expect(page.getByRole("button", { name: "删除「卷二 · 未名」", exact: true })).toBeVisible();
  expect(readVolumesFromDisk(world.packagePath).map((volume) => volume.id)).toEqual(["v1", "v2"]);
  await drawDialogText(page, said);
  await page.screenshot({ path: resolve(SHOTS, "2-volume-delete-confirm-text.png"), animations: "disabled" });
  await page.evaluate(() => document.getElementById("e2e-dialog-text")?.remove());

  // 再点一次，点头。
  page.once("dialog", (dialog) => void dialog.accept());
  await cross.click();
  await expect(page.getByRole("button", { name: "删除「卷二 · 未名」", exact: true })).toHaveCount(0);
  await expect.poll(() => readVolumesFromDisk(world.packagePath).map((volume) => volume.id)).toEqual(["v1"]);

  const after = readChapterPlacesFromDisk(world.packagePath);
  expect(after.map((chapter) => chapter.id)).toEqual(before.map((chapter) => chapter.id));
  expect(after.map((chapter) => [chapter.id, chapter.volumeId, chapter.position])).toEqual([
    ["c1", "v1", 0],
    ["c2", "v1", 1],
    ["c3", "v1", 2],
    ["c4", "v1", 3],
    ["c5", "v1", 4],
    ["c6", "v1", 5],
    ["c7", "v1", 6],
    ["c8", "v1", 7],
  ]);
  await expect
    .poll(() => sidebar(page))
    .toEqual([["卷一 · 青绫", ["1 入司", "2 名册", "3 青绫纸", "4 南市", "5 火班", "6 对质", "7 旧档重启", "8 认纸"]]]);
  await page.mouse.move(4, 4);
  await page.locator("aside[data-float-rail]").screenshot({
    path: resolve(SHOTS, "3-volume-deleted-merged.png"),
    animations: "disabled",
  });
});

test("书里只剩一卷时删它：章进「未分卷」、排在未分卷原有那一章前面，号一格不变", async ({ page }) => {
  const world = await startSampleWorld();
  // 铺垫（不经界面）：认纸挪进未分卷，卷二连着旧档重启并进卷一。剩下：卷一（1–7）、未分卷（8 认纸）。
  const put = await fetch(`${world.backendBase}/chapters/c8/location`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ volumeId: null, orderedSiblingIds: ["c8"] }),
  });
  expect(put.status).toBe(200);
  expect((await fetch(`${world.backendBase}/volumes/v2?merge=1`, { method: "DELETE" })).status).toBe(200);
  const before = readChapterPlacesFromDisk(world.packagePath);
  expect(before.map((chapter) => chapter.volumeId)).toEqual(["v1", "v1", "v1", "v1", "v1", "v1", "v1", null]);

  await openWrite(page, world);
  expect(await sidebar(page)).toEqual([
    ["卷一 · 青绫", ["1 入司", "2 名册", "3 青绫纸", "4 南市", "5 火班", "6 对质", "7 旧档重启"]],
    ["未分卷", ["8 认纸"]],
  ]);

  let said = "";
  page.once("dialog", (dialog) => {
    said = dialog.message();
    void dialog.accept();
  });
  await page.getByRole("button", { name: /^卷一 · 青绫/ }).hover();
  await page.getByRole("button", { name: "删除「卷一 · 青绫」", exact: true }).click();
  await expect.poll(() => readVolumesFromDisk(world.packagePath)).toEqual([]);
  expect(said).toBe(["删除「卷一 · 青绫」？", "", "里面的 7 章会并进未分卷（章的序号不变）。", "这一卷的卷纲会一起删掉。"].join("\n"));

  const after = readChapterPlacesFromDisk(world.packagePath);
  expect(after.map((chapter) => chapter.id)).toEqual(before.map((chapter) => chapter.id));
  expect(after.map((chapter) => [chapter.volumeId, chapter.position])).toEqual(
    before.map((_, position) => [null, position]),
  );
  await expect
    .poll(() => sidebar(page))
    .toEqual([["未分卷", ["1 入司", "2 名册", "3 青绫纸", "4 南市", "5 火班", "6 对质", "7 旧档重启", "8 认纸"]]]);
});
