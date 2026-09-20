import { expect, test } from "@playwright/test";
import { disposeAllWorlds, startGatedWorld, startSampleWorld, type World } from "./lib/world";

/**
 * 胶囊浮起来**不许盖住三页抬头上的任何可点元素**（作者 2026-09-20 要它浮；CONTROL 裁的
 * 是「够宽就浮，窄了退回占一行」）。
 *
 * ## 碰撞那几条量的是「假想框」，样子那一条量的是真的那一枚
 *
 * 碰撞这几条按**满编**那一枚的尺寸（`CAPSULE_WIDEST` × `CAPSULE_HEIGHT`）算出它会占的那块
 * 矩形，再逐页列出与之相交的可点元素。用假想框是因为**满编那一种形态点不出来**：满编要有
 * 「版 1 2」那一格，而那一格要同一处有两版提议，夹具今天造不出来。守的是**布局**，不是那枚
 * 胶囊本身长什么样——三页的抬头往里加东西、加到中间来，它就会红。
 *
 * ~~点不亮真的那一枚，所以只能量假想框。~~ **这半句不成立**，2026-09-20 改：
 * `startGatedWorld()` 就是「页面开着时收到提议」那套桩，发一句话、放行闸，胶囊当场亮。
 * 所以底下「撑得起来」那一条改成量**页面上真的那一枚**（见它自己的抬头）。
 *
 * `CAPSULE_HEIGHT` 因此也从替身量到的 34 改成真的那一枚量到的数（见它自己那一段）。
 */

let world: World;

/**
 * 满编那一枚有多高。宽度读产品那一份（`CAPSULE_WIDEST`）。
 *
 * **这个数不许手写着漂**：底下「撑得起来」那一条会拿真的那一枚和它逐字比
 * （`expect(floating.height).toBe(CAPSULE_HEIGHT)`），对不上当场红。
 *
 * 来历：~~34~~（拿手抄的一份标记量的）→ ~~36~~（真的那一枚，`py-1 text-[13px]` 那一版）
 * → **40**（2026-09-20 把它抬到和顶栏导航钮同档：`text-[14px]`、退出钮给了描边和 13px 字）。
 * 高度只随内边距和字号变，不随「版」那一格在不在变，所以它对满编那一种形态同样成立
 * ——变宽的是宽，不是高。
 */
const CAPSULE_HEIGHT = 40;

/*
  够宽才浮那个阈值，**从产品里读，不在这里抄一份**。

  抄一份的后果 2026-09-20 当场试出来了：把产品里的阈值调低到 1200（那一档创作页会被
  盖住），这一族**照绿**——因为它量的是自己那份 1280，看不见产品改了。读产品那一份之后，
  调低阈值这条改法会让「创作」那一条当场红。
*/
import {
  CAPSULE_WIDEST,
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
 * ## 量的是**页面上真的那一枚**，不是手抄的一份标记（2026-09-20 改）
 *
 * ~~点不亮真的那一枚（live 队列是会话内的），只能把它的类渲染出来量。~~ 这句话**不成立**：
 * `startGatedWorld()` 就是「页面开着时收到提议」那套桩（`gated-mid-response.spec.ts` 用的
 * 同一个），发一句话、放行闸，队列里就有东西，胶囊当场亮起来。
 *
 * 抄一份标记去量，**量的是自己抄得对不对**：抄的那一份只有三个 span，真组件比它多好几层
 * （`mt-3`、版号那一段的 `border-l`、`px-2 py-0.5` 的版号钮）。换过来那一刻实测两者差
 * **2px**（替身 34、真的 36），而 `CAPSULE_HEIGHT` 当初记的正是替身那个 34。
 * **替身会漂，而且已经漂了。**
 */
test("浮着的那一条撑得起来：不比抬头上的可点元素矮，且和正文分得开", async ({ page }) => {
  test.setTimeout(120_000);
  const lit = await startGatedWorld();
  try {
    await page.setViewportSize({ width: FLOAT_MIN_WIDTH, height: 900 });
    await page.goto(lit.baseURL);
    await lightTheCapsule(page, lit);

    const capsule = page.locator("[data-live-capsule]");
    const shell = page.locator("[data-live-capsule-float]");
    // 前提：这一档真的在浮。不断这一句的话，窄档退回占一行时下面几条量的是另一种形态。
    await expect(shell).toHaveCount(1);

    const floating = await measureCapsule(capsule);

    /*
      **天花板由谁守：不是这里，是「记账那两句 → 碰撞那几条」这条链。**

      CONTROL 2026-09-20 要的是「再有人加高，这一族必须当场红，不许等作者发现它盖住了
      『回到此刻』」。1280 档的天花板是 **41px**（世界观页那颗「回到此刻」挡着），而这一枚
      现在 40px——只剩 1px。这件事**是**守住的，链是两步，实跑验过：

      1. 把退出钮加高一档（整枚 40 → 48）**不改** `CAPSULE_HEIGHT` → 下面第五段那一句
         当场红（40 ≠ 48）；
      2. 连 `CAPSULE_HEIGHT` 一起改成 48 → **碰撞那三条里的「创作」「世界观」当场红**，
         各报 3 个被盖住的元素。

      ~~原来这里还有一圈「拿真的那一枚在三页各查一次有没有盖住东西」。~~ **撤掉了，留痕**：
      它**不会红**。真的那一枚（能点亮的那一种形态）只有 331px 宽，而碰撞那几条用的假想框
      是满编的 440px——**窄的那个盖不住的东西，宽的那个早就先盖住了**，所以这一圈永远是宽
      那一条的子集。实跑过两刀都没咬住：加高到 48px 没红，连 `mt-3 → mt-10` 把它整个往下
      挪 28px 也没红。一条不会红的判据比没有更糟（同 `bc3e270` 撤掉面板那条「卡上不再摆
      id」的理由），所以不留。

      真要让它有意义，得先能点亮**满编**那一种形态（要同一处两版提议，夹具今天造不出）
      ——那件事不在这一单里。
    */
    /** 顶栏那一排导航钮——胶囊的**本族**参照物，两个数现量、不写死。 */
    const pill = await page.evaluate(() => {
      const bar = document.querySelector("header");
      const node = [...(bar?.querySelectorAll("button") ?? [])].find((one) =>
        (one.textContent ?? "").includes("创作"),
      );
      if (node === undefined) return null;
      return {
        height: Math.round(node.getBoundingClientRect().height),
        fontSize: Number.parseFloat(getComputedStyle(node).fontSize),
      };
    });
    // 前提：那一排真的在，不然下面两句比的是空气。
    expect(pill).not.toBeNull();

    /*
      一、**浮着和占一行一样高**。

      这一条直接钉住作者报的那个毛病：浮着那一层是 `h-0`，flex 子项默认 `stretch`，
      在 0 高容器里会被拉成 0 高——实测 40px → **10px**（改高之前那一版是 36 → 10）。

      **两种形态量的是同一枚真胶囊**，只是把窗子拉窄到阈值以下让它退回占一行：原来那一版
      拿同一串类渲染两次假标记去比，比的是「我抄的那份在两个壳里一样不一样」，真组件被
      压扁了它看不见。拿「和占一行时一样高」当判据、不写死一个数：胶囊将来长高长矮都
      跟着走，而「浮起来就被压扁」这件事照样会红。
    */
    await page.setViewportSize({ width: FLOAT_MIN_WIDTH - 1, height: 900 });
    await expect(page.locator("[data-live-capsule-float]")).toHaveCount(0);
    const inRow = await measureCapsule(capsule);
    expect(floating.height).toBe(inRow.height);

    /*
      二、**高度与字号都不小于顶栏那一排导航钮**（CONTROL 2026-09-20 定的线）。

      这条线换过两次，两次都是**比较的对象挑错了**，记在这里省得再换第三次：

      - ~~不比抬头上**最矮**的可点元素矮~~：最矮的那个是「本章历史」20px。作者说
        「没撑起来」的那一刻胶囊 36px，这一句是过的——一条过得去却治不了作者看见的毛病
        的判据，钉住的不是作者要的那件事。
      - ~~明显大于抬头上**最高**的那个可点元素~~：最高的是创作页的**章名**「入司」
        47px / 31px（世界观那边是「▶关系 0」46 / 16）。那是**页面标题，不是控件**；而且
        够不着——1280 档的天花板是 41px。

      **对的参照物是同族**：胶囊是 chrome（跨页导航），顶栏那一排导航钮才是这个应用里
      和它同族的控件（实测 37px / 14px）。两个数**从 DOM 现量**：导航钮哪天改了，这条线
      跟着走，不会留下一个写死的旧数字。
    */
    expect(floating.height).toBeGreaterThanOrEqual(pill!.height);
    expect(Number.parseFloat(floating.fontSize)).toBeGreaterThanOrEqual(pill!.fontSize);

    /*
      三、**和正文分得开**。口径挑的是「实底 + 投影」，两样都量得出来：
      实底（底色 alpha 是 1，半透明会和正文糊在一起）、投影（`box-shadow` 不是 `none`）。
      挑这两样而不是「颜色对不对」：颜色是设计选择、会改；「浮在内容之上的东西要看得出
      是一层」是这一单的口径，不会改。
    */
    expect(floating.background).not.toMatch(/rgba\([^)]*,\s*0?\.\d+\)/);
    expect(floating.background).not.toBe("transparent");
    expect(floating.shadow).not.toBe("none");

    /*
      四、**「退出 live mode」那一颗要看得出是能点的**。

      作者点名的就是这一颗（原来是 12px 字 + 一层浅底，读起来像一段说明文字）。口径挑的是
      **两样都量得出来、而且缺一样它就退回「一段文字」**：

      - **自己有描边**——浅底在白胶囊上撑不出边界，去掉描边它就化回背景；
      - **底色和胶囊本体不一样**——底色相同的话，描边再重也只是一圈线，不是一颗钮。

      不断颜色具体是什么：颜色是设计选择、会改。断的是「它和周围分得开」这件事。
    */
    const exit = await page
      .locator("[data-live-capsule] button", { hasText: "退出 live mode" })
      .evaluate((node) => {
        const s = getComputedStyle(node);
        return {
          border: Number.parseFloat(s.borderTopWidth),
          background: s.backgroundColor,
        };
      });
    expect(exit.border).toBeGreaterThan(0);
    expect(exit.background).not.toBe(floating.background);

    /*
      五、**记账那两个常量和真的那一枚对得上**。

      **这一段故意排在最后**：它是记账，不是行为。2026-09-20 实跑发现它排在前面会把后面
      几道门**整个盖住**——把退出钮加高一档（真会盖住世界观那颗「回到此刻」）、或者把它的
      描边拿掉（真会退回「像一段文字」），两刀都先撞上这一句，报的是「高度和常量对不上」，
      而那两道真正该说话的门一次都没跑到。**一道闸挡在另一道前面，后面那道就等于不存在。**

      `CAPSULE_HEIGHT`：上面那几条碰撞用的是假想框，高度取的就是它。有人把胶囊调高、忘了
      改这个数，碰撞那几条会一声不响地继续按旧高度算。

      `CAPSULE_WIDEST`：方向相反，它是一个**上界**（满编那一形态点不亮，量不到），所以断的
      是「真的那一枚不许比它宽」——长过了上界，横向那几条就会按一个偏窄的框算出「没盖住」。
    */
    expect(floating.height).toBe(CAPSULE_HEIGHT);
    expect(floating.width).toBeLessThanOrEqual(CAPSULE_WIDEST);
  } finally {
    await lit.dispose();
  }
});

/**
 * 把真的那一枚点亮：发一句话、放行那道闸，两条提议进会话内的 live 队列。
 *
 * **`liveEnabled` 不用管**：那个全局开关缺省就是开的（`currentLiveModeEnabled` 读不回来
 * 也按 `true` 走），所以这里只要让队列里有东西。
 */
async function lightTheCapsule(
  page: import("@playwright/test").Page,
  lit: World,
): Promise<void> {
  await page.getByRole("button", { name: "创作", exact: true }).click();
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  await composer.fill("请分两步处理这一段");
  await page.getByRole("button", { name: "发送" }).click();
  await lit.waitForGate!();
  lit.releaseGate!();
  await expect(page.locator("[data-live-capsule]")).toBeVisible({ timeout: 30_000 });
}

/** 真胶囊那一枚现在长什么样。量的是 `getComputedStyle`，不是读类名——类名只是意图。 */
async function measureCapsule(capsule: import("@playwright/test").Locator) {
  return capsule.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      height: Math.round(node.getBoundingClientRect().height),
      width: Math.round(node.getBoundingClientRect().width),
      fontSize: style.fontSize,
      background: style.backgroundColor,
      shadow: style.boxShadow,
    };
  });
}
