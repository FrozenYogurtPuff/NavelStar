import { expect, test } from "@playwright/test";
import { disposeAllWorlds, startGatedWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

let world: World;

test.beforeAll(async () => {
  world = await startGatedWorld();
});
test.afterAll(async () => {
  await disposeAllWorlds();
});

test("正文选区在 Composer 聚焦后仍可观察，并发送同一 contextText", async ({ page }) => {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  // 南市是空章；选取样本中确有正文的章节，避免测试在占位提示上伪造选区。
  await page.getByText("青绫纸", { exact: true }).first().click();
  const editor = page.getByRole("textbox", { name: "章节正文" });
  await editor.waitFor();

  const selected = await editor.evaluate((node) => {
    const editor = node as HTMLElement;
    const text = editor.textContent ?? "";
    const candidate = text.trim().slice(0, Math.min(8, text.trim().length));
    if (candidate === "") throw new Error("sample chapter has no text");
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let textNode: Text | null = null;
    let from = -1;
    while (walker.nextNode()) {
      const current = walker.currentNode as Text;
      const offset = current.data.indexOf(candidate);
      if (offset >= 0) {
        textNode = current;
        from = offset;
        break;
      }
    }
    if (textNode === null || from < 0) throw new Error("selection anchor not found");
    const range = document.createRange();
    range.setStart(textNode, from);
    range.setEnd(textNode, from + candidate.length);
    const selection = window.getSelection();
    if (selection === null) throw new Error("browser has no Selection");
    selection.removeAllRanges();
    selection.addRange(range);
    editor.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return candidate;
  });

  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? ""))
    .toBe(selected);
  await expect(page.getByRole("group", { name: "引用" })).toContainText(selected);

  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  await composer.click();
  await expect(composer).toBeFocused();
  const afterFocus = await page.evaluate(() => {
    const native = window.getSelection();
    const overlays = [...document.querySelectorAll<HTMLElement>("[data-selection-overlay] > div")];
    return {
      nativeText: native?.toString() ?? "",
      overlayCount: overlays.length,
      overlayRects: overlays.map((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          width: rect.width,
          height: rect.height,
          opacity: Number(style.opacity),
          backgroundColor: style.backgroundColor,
        };
      }),
    };
  });
  // Composer 抢焦点后浏览器可以替换 native Range；产品的可见 overlay 才是稳定的视觉合同。
  expect(afterFocus.overlayCount).toBeGreaterThan(0);
  expect(afterFocus.overlayRects.every((rect) =>
    rect.width > 0 && rect.height > 0 && rect.opacity > 0 && rect.backgroundColor !== "rgba(0, 0, 0, 0)",
  )).toBe(true);
  expect(afterFocus.nativeText === "" || afterFocus.nativeText === selected).toBe(true);

  // 只认带请求体的那一次（11-06 两次总门槛都红在下面那一句）：`CollabThread` 在 `GET /settings/model` 回来那一下会重探一次模型（`probeModel`，空请求体），
  // 满负载时那一次正好在这一行挂上之后才出门，~~等第一个 `/api/agent/chat`~~ 接到的就是它、不是「发送」那一次。「发送」一定带请求体，探测一定不带。
  const request = page.waitForRequest((item) => item.url().includes("/api/agent/chat") && (item.postData() ?? "") !== "");
  await composer.fill("请保留这段选区");
  await page.getByRole("button", { name: "发送" }).click();
  const body = JSON.parse((await request).postData() ?? "{}") as {
    forwardedProps?: { contextText?: string };
  };
  expect(body.forwardedProps?.contextText).toContain(selected);
});
