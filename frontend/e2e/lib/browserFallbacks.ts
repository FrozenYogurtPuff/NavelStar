import type { Page } from "@playwright/test";

/*
  让 Playwright 的 Chromium 走「不认」那条兜底路（`.trellis/spec/frontend/browser-support.md`）。拦的是浏览器特性，不碰请求（README 第 1 条
  不许拦网络）；都要在页面脚本跑之前挂上（`addInitScript`），同不认的浏览器一打开就是那个样子。
*/

/**
 * 不认 `text-indent: … each-line`（Chrome 146、Firefox 121 之前）：`CSS.supports` 问到 `each-line` 一律回假，别的照问浏览器。
 * 产品按 `CSS.supports("text-indent", "1em each-line")` 选路（`PlainTextManuscript` 的 `eachLineIndent`）。
 */
export async function withoutEachLine(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const ask = CSS.supports.bind(CSS) as (...args: string[]) => boolean;
    CSS.supports = ((...args: string[]) => (args.join(" ").includes("each-line") ? false : ask(...args))) as typeof CSS.supports;
  });
}

/**
 * 不认 `scrollend`（Safari 26.2 之前）：`onscrollend` 从原型链上拿掉（`"onscrollend" in 元素` 为假），`addEventListener("scrollend")` 吃掉
 * （挂了也收不到）。产品按 `"onscrollend" in pane` 选路（`JumpRail` 的 `useRoundJumps`）。
 */
export async function withoutScrollEnd(page: Page): Promise<void> {
  await page.addInitScript(() => {
    for (const proto of [HTMLElement.prototype, Element.prototype, Document.prototype, Window.prototype]) {
      if (Object.prototype.hasOwnProperty.call(proto, "onscrollend")) Reflect.deleteProperty(proto, "onscrollend");
    }
    const listen = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, ...rest: unknown[]) {
      if (type === "scrollend") return;
      return (listen as (this: EventTarget, type: string, ...rest: unknown[]) => void).call(this, type, ...rest);
    } as typeof EventTarget.prototype.addEventListener;
  });
}

/** 「字」面板里的首行缩进先设成 `chars` 字（存在浏览器里的那一份界面设置，同作者点过）。 */
export async function withIndent(page: Page, chars: number): Promise<void> {
  await page.addInitScript((indent) => {
    const key = "navelstar.appearance.v1";
    const held = JSON.parse(window.localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    window.localStorage.setItem(key, JSON.stringify({ ...held, indent }));
  }, chars);
}
