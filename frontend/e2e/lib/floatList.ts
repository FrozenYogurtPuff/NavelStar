import { expect, type Locator, type Page } from "@playwright/test";

/**
 * 悬停「浮窗」那一颗、等它弹出来的列表真开了，交回那张列表。**各 spec 开浮窗列表都走这一个**，别再各写一份。
 *
 * ## 为什么悬停之前要等
 *
 * ~~那一颗没拖过时，底边跟着底部协作栏走~~——10-12 起它在窗口左下角（作者 10-11），只有协作栏横着盖到那一竖条时才让到它上面（年表换过
 * 位置：没有左栏，协作栏从窗口左边铺起；`src/variants/FloatWindows.tsx` 的 `launcherLift`）。那一种照样会被底栏长高顶走，所以下面这一手
 * 留着。原来的说法：底边跟着底部协作栏走（`--collab-dock-space`）。开页 / 刷新之后
 * 协作栏去探一次模型（`probeModel`）；没配模型的世界，它一回来底栏就长出「对话暂时停用」那张告示，整条底栏变高，这一颗被往上顶 114px。
 *
 * 悬停落在告示出来之前的话，这一颗从**静止的**鼠标底下滑走——Chrome 照样补发一次 `pointerout`，列表过 `LIST_CLOSE_DELAY`（250ms）收起。
 * 机器忙、驱动慢的时候，等它去点列表里那一行，列表已经没了，而鼠标不会再动，就再也开不出来：2026-10-02 负载 27 时
 * `float-sidebar-overlay` 等满 3 分钟那一次就是这样（探针里造「告示晚 400ms + 驱动慢 700ms」，原写法 39/40 红）。悬停之后再等
 * 「列表开了」挡不住它：列表是先开了、被顶走之后才收的。
 *
 * ## 等的是哪件事
 *
 * **探模型那一次回来了**（`modelProbeSettled`）：协作栏那一层的 `data-model-probe` 不再是 `pending`。两种世界都成立——没配模型的
 * 世界它变成 `not_configured`、同一次提交里告示出来；配了模型的世界（gated / echo）没有告示，它也照样会变成 `configured`。不等
 * 「对话暂时停用」那几个字：配了模型的世界里那几个字永远不来。
 *
 * 告示出来之后那一颗要再过一帧才挪（底栏的高度是 ResizeObserver 量的）：这一下交给 `hover()` 自己的「位置稳定」检查——它要连着两帧
 * 量到同一个位置才往上挪鼠标。
 *
 * ## 参数
 *
 * `rest`：悬停之前鼠标先停在哪（那里不能有会悬停弹出东西的元素），先让开着的列表收起。缺省是正文上方那一块。
 */
export async function openFloatList(page: Page, rest: { x: number; y: number } = { x: 720, y: 120 }): Promise<Locator> {
  await modelProbeSettled(page);
  const list = page.locator("[data-float-list]");
  await page.mouse.move(rest.x, rest.y);
  await expect(list).toBeHidden();
  await page.getByRole("button", { name: "浮窗", exact: true }).hover();
  await expect(list, "悬停「浮窗」之后列表没开").toBeVisible();
  return list;
}

/**
 * 协作栏探模型那一次回来了：至少有一处 `data-model-probe` 已经有了结果，而且没有一处还是 `pending`。
 *
 * 「至少一处」是必须的：只问「没有 pending」，协作栏还没挂上时那一句也成立，等于没等。所以协作栏收起来（整个不在）的页面上它会一直
 * 等到超时——那时候悬停不受底栏影响，调用方别走这一个。
 */
export async function modelProbeSettled(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const states = Array.from(document.querySelectorAll("[data-model-probe]")).map((node) => node.getAttribute("data-model-probe"));
          return states.length > 0 && states.every((state) => state !== "pending");
        }),
      { message: "协作栏探模型那一次一直没回来（data-model-probe 还是 pending，或者协作栏不在）" },
    )
    .toBe(true);
}
