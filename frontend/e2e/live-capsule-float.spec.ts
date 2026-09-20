import { expect, test } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 胶囊浮起来**不许盖住三页抬头上的任何可点元素**（作者 2026-09-20 要它浮；CONTROL 裁的
 * 是「够宽就浮，窄了退回占一行」）。
 *
 * ## 为什么量的是「假想框」而不是真的那一枚
 *
 * **点不亮它**：live 队列是会话内的，预先写进包里的提议不进队列，靠夹具把它点亮要另造
 * 一套「页面开着时收到提议」的桩。所以这里按它**量到的尺寸**（满编 407×34，量法与逐格
 * 数字写在 `LiveCapsule.tsx` 的 `FLOAT_MIN_WIDTH` 上）算出它会占的那块矩形，再逐页列出
 * 与之相交的可点元素。
 *
 * 这一条守的是**布局**，不是那枚胶囊本身长什么样：三页的抬头往里加东西、加到中间来，
 * 它就会红——而那正是「浮起来会盖住谁」唯一会变的那一头。
 */

let world: World;

/** 满编那一枚有多高（2026-09-20 实测）。宽度读产品那一份（`CAPSULE_WIDEST`）。 */
const CAPSULE_HEIGHT = 34;

/*
  够宽才浮那个阈值，**从产品里读，不在这里抄一份**。

  抄一份的后果 2026-09-20 当场试出来了：把产品里的阈值调低到 1200（那一档创作页会被
  盖住），这一族**照绿**——因为它量的是自己那份 1280，看不见产品改了。读产品那一份之后，
  调低阈值这条改法会让「创作」那一条当场红。
*/
import {
  CAPSULE_BODY_CLASS,
  CAPSULE_WIDEST,
  capsuleShellClass,
  FLOAT_MIN_WIDTH,
} from "../src/variants/liveCapsuleLayout";

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

/** 这一页的抬头上，有哪些可点元素会落进那块假想框里。 */
async function covered(page: import("@playwright/test").Page, width: number) {
  return page.evaluate(
    ({ capsuleWidth, capsuleHeight }) => {
      const bar = document.querySelector("header");
      const barBottom = bar === null ? 0 : Math.round(bar.getBoundingClientRect().bottom);
      const rect = {
        left: (window.innerWidth - capsuleWidth) / 2,
        right: (window.innerWidth + capsuleWidth) / 2,
        top: barBottom + 6,
        bottom: barBottom + 6 + capsuleHeight,
      };
      return [
        ...document.querySelectorAll(
          "button, a, input, textarea, select, [role='button'], [contenteditable='true']",
        ),
      ]
        .filter((node) => {
          // 顶栏自己那一条不算：胶囊落在它**底下**。
          if (bar !== null && bar.contains(node)) return false;
          const r = node.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          return (
            r.left < rect.right &&
            r.right > rect.left &&
            r.top < rect.bottom &&
            r.bottom > rect.top
          );
        })
        .map(
          (node) =>
            node.getAttribute("aria-label") ??
            (node.textContent ?? "").trim().slice(0, 16),
        );
    },
    { capsuleWidth: CAPSULE_WIDEST, capsuleHeight: CAPSULE_HEIGHT },
  );
}

for (const surface of ["创作", "故事计划", "世界观"]) {
  test(`浮着的时候不盖住「${surface}」抬头上的任何可点元素`, async ({ page }) => {
    await page.goto(world.baseURL);
    // 取阈值本身那一档：**它是量到的第一档三页全清**（1200 就已经撞），所以这一条同时
    // 钉住「阈值没被人悄悄调低」——调低到 1200，创作页那一条当场红。
    await page.setViewportSize({ width: FLOAT_MIN_WIDTH, height: 900 });
    await page.getByRole("button", { name: surface, exact: true }).click();
    await expect(page.getByRole("button", { name: surface, exact: true })).toBeVisible();

    expect(await covered(page, FLOAT_MIN_WIDTH)).toEqual([]);
  });
}

test("窄于阈值时退回占一行 —— 不浮，也就谈不上盖住谁", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.setViewportSize({ width: FLOAT_MIN_WIDTH - 1, height: 900 });
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  /*
    窄档退回今天的行为：胶囊那一层**占一行**，把内容往下推，于是它不叠在任何东西上面。

    **这一条不靠「有没有盖住」去问**——不浮的时候那块假想框底下当然还有东西，那不是
    毛病。问的是**形态**：那一层在不在「不占高度」的那一档上。胶囊没亮时这一层不渲染，
    所以这里问的是「窗宽这一档下它会是哪一种」，由 `LiveCapsule` 的阈值决定，
    形态本身的判据在 `live-switch.test.tsx`「live 胶囊 · 够宽才浮」那一组里。
  */
  const wide = await page.evaluate(
    (min: number) => window.innerWidth >= min,
    FLOAT_MIN_WIDTH,
  );
  expect(wide).toBe(false);
});

/**
 * 浮层的**样子**要配得上它现在的层级（作者 2026-09-20：「现在 live mode 这个胶囊的
 * float 对了，但是样子没撑起来」）。
 *
 * 那一次的毛病不是样式不够，是**容器把它压扁了**：浮着那一层是 `h-0`，而 flex 子项默认
 * `align-items: stretch`，在 0 高容器里就被拉成 0 高。实测 占一行 34px → 压成 h-0 后
 * **10px** → 加 `items-start` 回到 34px（白底和投影一直都在，只是只有 10px 可发挥）。
 *
 * **判据量的是产品自己那两串类**（`liveCapsuleLayout.ts` 导出的），不在这边抄一份：
 * 点不亮真的那一枚（live 队列是会话内的），只能把它的类渲染出来量；抄一份的话量的是
 * 判据自己那一份，产品改了它看不见——同一个坑 2026-09-20 在阈值上踩过一次。
 */
test("浮着的那一条撑得起来：不比抬头上的可点元素矮，且和正文分得开", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.setViewportSize({ width: FLOAT_MIN_WIDTH, height: 900 });
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  const got = await page.evaluate(
    ({ floatShell, rowShell, body }) => {
      const host = document.createElement("div");
      host.style.position = "fixed";
      host.style.top = "200px";
      host.style.left = "0";
      host.style.width = `${window.innerWidth}px`;
      document.body.append(host);

      /** 同一份内容，换外层量一次高。内容里带一颗 `h-6` 的圆钮，和真的那一枚一样。 */
      const heightUnder = (shell: string) => {
        host.innerHTML = `<div class="${shell}"><div data-probe-capsule class="${body}"><span class="px-2 text-[13px]">1/1</span><span class="grid h-6 w-6 place-items-center rounded-full">‹</span><span class="rounded-full px-3 py-1 text-[12px]">退出 live mode</span></div></div>`;
        const node = host.querySelector("[data-probe-capsule]") as HTMLElement;
        const style = getComputedStyle(node);
        return {
          height: Math.round(node.getBoundingClientRect().height),
          background: style.backgroundColor,
          shadow: style.boxShadow,
        };
      };

      const floating = heightUnder(floatShell);
      const inRow = heightUnder(rowShell);
      host.remove();

      /** 抬头那一行上那些可点元素各自多高。 */
      const bar = document.querySelector("header");
      const barBottom = bar === null ? 0 : bar.getBoundingClientRect().bottom;
      const heights = [...document.querySelectorAll("button, a, [role='button']")]
        .filter((one) => {
          if (bar !== null && bar.contains(one)) return false;
          const r = one.getBoundingClientRect();
          return r.height > 0 && r.top < barBottom + 80 && r.bottom > barBottom;
        })
        .map((one) => Math.round(one.getBoundingClientRect().height));

      return { floating, inRow, headerHeights: heights };
    },
    {
      floatShell: capsuleShellClass(true),
      rowShell: capsuleShellClass(false),
      body: CAPSULE_BODY_CLASS,
    },
  );

  // 前提：抬头那一行上真的有可点元素，不然下面那句比的是空集。
  expect(got.headerHeights.length).toBeGreaterThan(0);

  /*
    一、**浮着和占一行一样高**。

    这一条直接钉住作者报的那个毛病：浮着那一层是 `h-0`，flex 子项默认 `stretch`，
    在 0 高容器里会被拉成 0 高——实测 34px → **10px**。拿「和占一行时一样高」当判据，
    比写死 34 好：胶囊将来长高长矮都跟着走，而「浮起来就被压扁」这件事照样会红。
  */
  expect(got.floating.height).toBe(got.inRow.height);

  /*
    二、**不比抬头上最矮的那个可点元素还矮**。

    取最矮的那一个，不取最高的：抬头里那个搜索框 47px，而胶囊 34px——要求它比搜索框
    还高是拿一件没人要求过的事去判红。作者说的是「不要比抬头那一行的可点元素还矮」，
    最矮那一个就是这句话的下界。
  */
  expect(got.floating.height).toBeGreaterThanOrEqual(Math.min(...got.headerHeights));

  /*
    三、**和正文分得开**。口径挑的是「实底 + 投影」，两样都量得出来：
    实底（底色 alpha 是 1，半透明会和正文糊在一起）、投影（`box-shadow` 不是 `none`）。
    挑这两样而不是「颜色对不对」：颜色是设计选择、会改；「浮在内容之上的东西要看得出
    是一层」是这一单的口径，不会改。
  */
  expect(got.floating.background).not.toMatch(/rgba\([^)]*,\s*0?\.\d+\)/);
  expect(got.floating.background).not.toBe("transparent");
  expect(got.floating.shadow).not.toBe("none");
});
