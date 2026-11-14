import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { openFloatList } from "./lib/floatList";
import { railItem } from "./lib/nav";

/**
 * 浮窗里的长文本框显示全、滚得到底（作者 10-10，新包实测：「浮窗内，卷纲等部分文本框的视图不能滚轮滚动且无侧边滚动条，导致显示不全」）。
 *
 * 坏的是卡上那一格自动长高的 textarea（章纲、卷纲、计划节点正文、时间点说明、资料正文、写作守则、笔记）：从前长高那一步先把框归 `auto`
 * 再读 `scrollHeight`，框一缩成一行，卡片滚动格那一刻装得下了，**滚动条占宽**的系统上滚动条跟着没了、框变宽，量到的是没有滚动条时的高；
 * 设回去之后滚动条又出来，框窄回一条滚动条那么宽、多折出几行，框还是那个高——最后几行被框的 `overflow-hidden` 裁掉，框里滚轮滚不动、
 * 没有滚动条，外面那一格只滚到框的下沿。治在源头（`FloatCard.tsx` 的 `textHeight`）：拿一个绝对定位的影子框按原框此刻的宽去量，量的时候
 * 卡片里什么都不动。章正文、节拍、设定 / 关系卡的描述不是自动长高的框，随字撑开，一直是好的——挑设定卡描述一起守着。
 *
 * 两件事凑齐才坏，这一份把两件都摆出来，并且**先断言它们真的摆出来了**（摆不出来就红在前提上，不悄悄变成测不到）：
 *
 * - **滚动条占宽**：Playwright 的 Chromium 缺省带 `--hide-scrollbars`，滚动条不占宽，整套 e2e 一直看不见这个毛病。这一份去掉这个参数
 *   （`ignoreDefaultArgs`，只对这一个文件），量卡片滚动格的 `offsetWidth - clientWidth` > 0。**再给页面注一段滚动条样式**
 *   （`FORCE_SCROLLBAR`，CONTROL 10-12）：只去掉那个参数时，滚动条占不占宽还看这台 Mac 的系统设置——「自动」那一档接着鼠标是常显、
 *   只有触控板是浮层，10-12 凌晨机器换成浮层，这一份整份红在前提上（基线上一样红）。注了之后不管系统是哪一档都测同一种。
 * - **窗口高到卡上除了这一格都装得下**：卡上别的东西本来就比窗口高时滚动条一直在、宽度不跳（缺省大小的窗口、拖矮的窗口都是这样，复现表见
 *   报告）。这里先把窗口拖到顶、拉到能拉的最大，再量「这一格缩成一行时整张卡装不装得下」。
 *
 * 字用一串**逐段长一位的数字**收尾：纯中文一字 13px，每一行的余量都一样，余量够时窄 11px 一行也不改折（复现时纯中文那一份就没坏）；
 * 数字窄，逐段长一位，窄一条滚动条的宽就一定有几段多折一行。作者真书里的卷纲夹着数字、字母、引号，也是这样参差的。
 *
 * 量的是会坏的那一个（memory「量会坏的那个元素」）：框自己藏没藏字（`overflow-y: hidden` 的框 `scrollHeight` 不许超过 `clientHeight`）、
 * 最后一行的下沿；滚动用真滚轮指在框上滚。两条路都走：在浮窗里填进去那一下（值变了量），换一张再换回来（卡挂上时量）。
 * 截图 `.tmp/fe-float-scroll/`。
 */

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-float-scroll");

let world: World;

/**
 * 让滚动条一律占宽：Chromium 里元素带 `::-webkit-scrollbar` 样式时画自定的滚动条，**照它的宽占位**，不跟系统的浮层设置走。产品自己给
 * 所有元素设了 `scrollbar-width: thin` / `scrollbar-color`（`index.css`），标准那两条在时 `::-webkit-scrollbar` 不生效，所以先退回
 * `auto`。宽给 11px，和常显时 `thin` 那一条差不多宽——这一份要的只是「窄一条滚动条的宽就多折几行」，不量具体多宽。
 */
const FORCE_SCROLLBAR = `
* { scrollbar-width: auto !important; scrollbar-color: auto !important; }
::-webkit-scrollbar { width: 11px; height: 11px; }
::-webkit-scrollbar-thumb { background: rgba(125, 112, 98, 0.32); border-radius: 6px; }
::-webkit-scrollbar-track { background: transparent; }
`;

/** 样例书里没有写作守则、没有笔记：各建一张（笔记的 id 要是 ULID）。 */
const RULE = "rule-long";
const NOTE = "01JC0F10A75CR0110000000000";

const LONG =
  Array.from({ length: 70 }, (_, index) => `第${index + 1}段卷纲：${"1".repeat(index + 20)}`).join("\n") + "\n最后一行到这里";

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
  const api = world.backendBase;
  for (const [what, call] of [
    ["写作守则", () => fetch(`${api}/writing-rules`, post({ text: "一条写作守则", id: RULE }))],
    ["笔记", () => fetch(`${api}/notes`, post({ id: NOTE, body: "一张笔记" }))],
    ["设定卡描述", () => fetch(`${api}/cards/concept/k1/text`, { ...post({ timePointId: null, text: LONG }), method: "PUT" })],
  ] as const) {
    const response = await call();
    if (!response.ok) throw new Error(`建${what}没成：${response.status} ${await response.text()}`);
  }
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

function post(data: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) };
}

async function openWrite(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await page.addStyleTag({ content: FORCE_SCROLLBAR });
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

async function drag(page: Page, from: Locator, dx: number, dy: number) {
  const box = await from.boundingBox();
  if (box === null) throw new Error("拖的那一块没有框");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
}

/** 新建一个浮窗，拖到左上角，再从右下角拉到能拉的最大（夹在窗口里）。 */
async function tallWindow(page: Page): Promise<Locator> {
  const before = await page.locator("[data-float-window]").count();
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  await expect(page.locator("[data-float-window]")).toHaveCount(before + 1);
  const win = page.locator("[data-float-window]").last();
  const strip = await win.locator("[data-float-drag]").boundingBox();
  if (strip === null) throw new Error("浮窗没有标签条");
  await drag(page, win.locator("[data-float-drag]"), 360 - strip.x, 16 - strip.y);
  await drag(page, win.locator('[data-float-resize="bottom-right"]'), 200, 1000);
  return win;
}

/** 从目录开一张卡，开完把目录收起来。 */
async function openFromDirectory(win: Locator, key: string) {
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  const row = win.locator(`[data-float-sidebar] button[data-row-id="${key}"]`);
  if ((await row.count()) === 0) await win.locator(`[data-float-sidebar] [data-row-id="group:${key.split(":")[0]}"]`).click();
  await row.click();
  await expect(win.locator(`[data-float-body] [data-card="${key}"]`)).toBeVisible();
  if ((await win.locator("[data-float-sidebar]").count()) > 0) await win.getByRole("button", { name: "目录" }).click();
}

type Look = {
  /** 卡片滚动格的竖滚动条占了多宽（`offsetWidth - clientWidth`）。 */
  scrollbarWidth: number;
  /** 这一格缩成一行（35px：一行 21 + 上下内边距 12 + 边线 2）时整张卡多高，滚动格多高。 */
  restOfCard: number;
  viewHeight: number;
  /** 框自己藏起来的那一截：`overflow-y` 不是 visible 的框（滚不动）里，`scrollHeight - clientHeight`。 */
  hiddenInBox: number;
  /** 卡片滚动格：能滚的那一格。 */
  scroller: { scrollHeight: number; clientHeight: number; overflowY: string; scrollTop: number };
  /** 最后一行的下沿减去看得见的下沿（≤ 0 才看得见）。 */
  lastBelow: number;
  what: string;
};

async function look(box: Locator): Promise<Look> {
  return box.evaluate((node) => {
    const el = node as HTMLElement;
    const scroller = el.closest<HTMLElement>("[data-float-card-scroll]");
    if (scroller === null) throw new Error("这一格不在卡片滚动格里");
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    let visibleBottom = scroller.getBoundingClientRect().bottom;
    let lastBottom: number;
    let what: string;
    if (el instanceof HTMLTextAreaElement) {
      // 框里排着的字的下沿 = 框上沿 + 上边线 − 框自己卷走的 + 字的总高 − 下内边距；框只露出边线以内那一块。
      lastBottom = rect.top + parseFloat(style.borderTopWidth) - el.scrollTop + el.scrollHeight - parseFloat(style.paddingBottom);
      visibleBottom = Math.min(visibleBottom, rect.bottom - parseFloat(style.borderBottomWidth));
      what = `textarea「${el.value.split("\n").pop()}」`;
    } else {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let last: Text | null = null;
      for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
        if ((text.textContent ?? "").trim() !== "") last = text as Text;
      }
      if (last === null) throw new Error("这一格里没有字");
      const text = last.textContent ?? "";
      const range = document.createRange();
      range.setStart(last, text.length - 1);
      range.setEnd(last, text.length);
      lastBottom = range.getBoundingClientRect().bottom;
      what = `字「${text.slice(-6)}」`;
    }
    const scrollerStyle = getComputedStyle(scroller);
    return {
      scrollbarWidth: scroller.offsetWidth - scroller.clientWidth,
      restOfCard: scroller.scrollHeight - el.offsetHeight + 35,
      viewHeight: scroller.clientHeight,
      hiddenInBox: style.overflowY === "visible" ? 0 : el.scrollHeight - el.clientHeight,
      scroller: { scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight, overflowY: scrollerStyle.overflowY, scrollTop: scroller.scrollTop },
      lastBelow: lastBottom - visibleBottom,
      what,
    };
  });
}

/** 滚动格回到顶，鼠标指在这一格上（滚动格里看得见的那一截），真滚轮往下滚到滚不动为止。 */
async function wheelToEnd(page: Page, box: Locator) {
  await box.evaluate((node) => {
    node.closest("[data-float-card-scroll]")?.scrollTo(0, 0);
  });
  const rect = await box.boundingBox();
  const view = await box.evaluate((node) => {
    const bounds = node.closest("[data-float-card-scroll]")!.getBoundingClientRect();
    return { top: bounds.top, bottom: bounds.bottom };
  });
  if (rect === null) throw new Error("这一格没有框");
  await page.mouse.move(rect.x + rect.width / 2, Math.min(Math.max(rect.y + 12, view.top + 12), view.bottom - 12));
  const scrollTop = () => box.evaluate((node) => node.closest("[data-float-card-scroll]")!.scrollTop);
  let before = -1;
  for (let turn = 0; turn < 60; turn += 1) {
    await page.mouse.wheel(0, 600);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const now = await scrollTop();
    if (now === before) break;
    before = now;
  }
}

/** 那两件凑齐了（滚动条占宽、卡上除了这一格都装得下），这一格不藏字，真滚轮滚到底最后一行在看得见的地方。 */
async function expectWholeAndReachable(page: Page, box: Locator, where: string) {
  const first = await look(box);
  expect(first.scrollbarWidth, `${where}：卡片滚动格的滚动条不占宽——这一份要的是滚动条占宽的浏览器，没摆出来就测不到`).toBeGreaterThan(0);
  expect(
    first.restOfCard,
    `${where}：这一格缩成一行时整张卡 ${first.restOfCard}px，滚动格只有 ${first.viewHeight}px——窗口不够高，滚动条一直在，测不到`,
  ).toBeLessThanOrEqual(first.viewHeight);
  expect(first.hiddenInBox, `${where}：框里藏着 ${first.hiddenInBox}px 字（框滚不动、没有滚动条）`).toBeLessThanOrEqual(0);
  await wheelToEnd(page, box);
  const end = await look(box);
  expect(end.scroller.scrollHeight, `${where}：卡片滚动格装得下——没有可滚的`).toBeGreaterThan(end.scroller.clientHeight);
  expect(["auto", "scroll"], `${where}：卡片滚动格的 overflow-y 是 ${end.scroller.overflowY}`).toContain(end.scroller.overflowY);
  expect(end.scroller.scrollTop, `${where}：真滚轮指在框上滚，卡片滚动格没动`).toBeGreaterThan(0);
  expect(end.lastBelow, `${where}：滚到底，最后一行（${end.what}）还在看得见的下沿外 ${end.lastBelow.toFixed(1)}px`).toBeLessThanOrEqual(0.5);
}

const LONG_TEXT: readonly { key: string; name: string }[] = [
  { key: "chapterOutline:c1", name: "章纲" },
  { key: "volume:v1", name: "卷纲" },
  { key: "planNode:n1", name: "计划节点正文" },
  { key: "timeNode:sf1", name: "时间点说明" },
  { key: "material:m1", name: "资料正文" },
  { key: `writingRule:${RULE}`, name: "写作守则" },
  { key: `note:${NOTE}`, name: "笔记" },
];

for (const one of LONG_TEXT) {
  test(`${one.name}：滚动条占宽、拉高的浮窗里填一段长文——框不藏字，真滚轮滚到底最后一行看得见（填进去时、重开这张卡时）`, async ({ page }) => {
    await openWrite(page);
    const win = await tallWindow(page);
    await openFromDirectory(win, one.key);
    const box = win.locator(`[data-float-body] [data-card="${one.key}"] textarea`);
    await box.fill(LONG);
    await page.mouse.move(4, 4);
    await expectWholeAndReachable(page, box, `${one.name} · 填进去`);

    await openFromDirectory(win, one.key === "volume:v1" ? "line:l1" : "volume:v1");
    await openFromDirectory(win, one.key);
    await expect(box).toHaveValue(LONG);
    await expectWholeAndReachable(page, box, `${one.name} · 重开`);
    if (one.key === "volume:v1") {
      await page.mouse.move(4, 4);
      await win.screenshot({ path: resolve(SHOTS, "volume-bottom.png"), animations: "disabled" });
    }
  });
}

test("卷纲：拖窄浮窗之后重新折行、重新量高，框照样不藏字、最后一行滚得到", async ({ page }) => {
  await openWrite(page);
  const win = await tallWindow(page);
  await openFromDirectory(win, "volume:v1");
  const box = win.locator('[data-float-body] [data-card="volume:v1"] textarea');
  await box.fill(LONG);
  await page.mouse.move(4, 4);
  const wide = await box.evaluate((node) => node.getBoundingClientRect().height);
  await drag(page, win.locator('[data-float-resize="right"]'), -140, 0);
  await expect.poll(() => box.evaluate((node) => node.getBoundingClientRect().height), { message: "拖窄之后框没长高" }).toBeGreaterThan(wide);
  await expectWholeAndReachable(page, box, "卷纲 · 拖窄");
});

test("设定卡描述（随字撑开，不是自动长高的框）：一直是好的，一起守着", async ({ page }) => {
  await openWrite(page);
  const win = await tallWindow(page);
  await openFromDirectory(win, "concept:k1");
  const text = win.locator('[data-float-body] [data-card="concept:k1"] [data-card-tensed-text]');
  await expect(text).toContainText("最后一行到这里");
  await wheelToEnd(page, text);
  const end = await look(text);
  expect(end.scrollbarWidth, "卡片滚动格的滚动条不占宽").toBeGreaterThan(0);
  expect(["auto", "scroll"]).toContain(end.scroller.overflowY);
  expect(end.scroller.scrollTop, "真滚轮指在描述上滚，卡片滚动格没动").toBeGreaterThan(0);
  expect(end.lastBelow, `滚到底，最后一行（${end.what}）还在看得见的下沿外 ${end.lastBelow.toFixed(1)}px`).toBeLessThanOrEqual(0.5);
});
