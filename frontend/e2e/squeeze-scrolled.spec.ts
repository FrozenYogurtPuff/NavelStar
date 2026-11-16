import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 那一格**先往下滚了一段、再被挤窄**，看得见的那一截照样是糊着的内容、牌子在那一截正中（作者 10-11：「侧边栏滚动到较下方位置，空间
 * 缩窄后显示无内容，而非拓宽本栏宽度以完整显示——因为「拓宽本栏宽度以完整显示」不会跟随viewport移动，模糊也只在前viewport 100%高度有」）。
 *
 * 坏的那一类：世界观页换过位置，设定卡 / 资料卡在右边那一格。那一格是**外面那一层在滚**（`swapCellStyle` 的 `scroll: "cell"`），
 * 糊却挂在里面的内容层（`data-pane-fit="世界观"`）上；那一层只有一格高、内容溢出它，`clip-path: inset(0)` 把第一屏以外全裁掉，牌子按它
 * 的框摆、跟着它滚走——滚过一屏高，看得见的那一截就是一片空白、牌子在视口外面。别的挂糊的地方（正文、故事计划各视图、单编、中间的
 * 协作栏、没换位置的世界观总览）糊的都是不比视口高的那一格，滚到哪都对（报告 `report-fe-squeeze-scrolled.md` 的复现表）。
 *
 * 真浏览器、真拖分隔线：右边那一格先拖到不糊的窄宽 → 那一格滚下去超过一格高 → 拖到最窄（糊上）→ 量：看得见的那一截正中那一带截图
 * 不是一片底色（牌子先藏起来再截，免得量到的是牌子自己）、牌子在视口里、在那一截正中、和糊同一帧挂上；糊着时那一格再滚（作者看不见，
 * 是程序滚的：跟着协作改动跳过去那一类）牌子也不动 → 拖回原来的宽 → 不糊、没牌子、滚动位置照旧。不拦网络（README 第 1 条）。
 * 截图 `.tmp/fe-squeeze-scrolled/`。
 */

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
// 矮一点的窗口：样例书里最长的那张卡在 340 宽下约 1250 高，900 高的窗口里一格 795，滚不过一格高；640 高时一格 535，滚得过（用例里
// 先断言这一条，书改短了会在那一句红，不会悄悄变成「没滚过一屏，修没修都绿」）。
test.use({ viewport: { width: 1440, height: 640 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-squeeze-scrolled");

const line = (page: Page) => page.getByRole("separator", { name: "调整右侧栏宽度" });
const notice = (page: Page) => page.locator("[data-squeeze-notice]");
/**
 * 卡上的标题框。按属性找、不按读屏名：糊着时整格 `inert`，读屏树里没有它，可它还挂着——要问的正是这个。不认标签种类：标题那一格 10-21 起是
 * 折行的 `textarea`（`OneLineTitle`），~~`input[aria-label=…]`~~。
 */
const title = (page: Page) => page.locator('[data-world-main] [aria-label="设定标题"]');

/** 按住分隔线的上四分之一处（正中是交换按钮）横着拖 `dx`，松手后鼠标挪开。 */
async function dragLine(page: Page, dx: number) {
  const b = (await line(page).boundingBox())!;
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y);
  await page.mouse.move(x + dx, y);
  await page.mouse.up();
  await page.mouse.move(4, 4);
}

/** 把右边那一格拖到 `width` 宽（往右拖是变窄）。 */
async function dragCellTo(page: Page, cell: Locator, width: number) {
  await dragLine(page, (await cell.boundingBox())!.width - width);
}

/** 帧计数 + `data-squeezed` / 牌子的变动记录（同 `squeeze-notice.spec.ts`）。 */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frame: number; __log: [string, number][] };
    w.__frame = 0;
    w.__log = [];
    const tick = () => {
      w.__frame += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const isNotice = (node: Node) => node instanceof HTMLElement && node.matches("[data-squeeze-notice]");
    new MutationObserver((records) => {
      for (const one of records) {
        if (one.type === "attributes") w.__log.push([(one.target as HTMLElement).hasAttribute("data-squeezed") ? "veil+" : "veil-", w.__frame]);
        for (const node of one.addedNodes) if (isNotice(node)) w.__log.push(["notice+", w.__frame]);
        for (const node of one.removedNodes) if (isNotice(node)) w.__log.push(["notice-", w.__frame]);
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-squeezed"] });
  });
}

async function sameFrame(page: Page, a: string, b: string) {
  const log = await page.evaluate(() => (window as unknown as { __log: [string, number][] }).__log);
  const at = (kind: string) => log.find((one) => one[0] === kind)?.[1];
  expect(at(a), `${a} 没记到：${JSON.stringify(log)}`).not.toBeUndefined();
  expect(at(b), `${b} 和 ${a} 不在同一帧：${JSON.stringify(log)}`).toBe(at(a));
}

type Box = { x: number; y: number; width: number; height: number };

/** 那一格此刻在视口里看得见的那一截。 */
async function visibleSlice(cell: Locator): Promise<Box> {
  return cell.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    return { x, y, width: Math.min(innerWidth, r.right) - x, height: Math.min(innerHeight, r.bottom) - y };
  });
}

/**
 * 截 `clip` 那一块，回亮度的标准差。一片底色是 0（修之前量到 0.00）；糊开的字、卡的边框和底色深浅交界在 3 以上（10-11 量的：同一截不
 * 挤窄时 19.7，糊开以后 8.3、再滚半屏 9.1）。牌子先藏起来再截——它就叠在正中，不藏的话量到的是牌子，不是牌子底下那一截。
 */
async function spread(page: Page, clip: Box): Promise<number> {
  const hide = await page.addStyleTag({ content: "[data-squeeze-notice]{visibility:hidden!important}" });
  const png = await page.screenshot({ clip, animations: "disabled" });
  await hide.evaluate((el) => (el as HTMLStyleElement).remove());
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0;
    let squares = 0;
    const n = data.length / 4;
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      sum += lum;
      squares += lum * lum;
    }
    const mean = sum / n;
    return Math.sqrt(Math.max(0, squares / n - mean * mean));
  }, png.toString("base64"));
}

/** 看得见的那一截正中那一带（整宽、上下各 80）。 */
const middleBand = (slice: Box): Box => ({ x: slice.x, y: slice.y + slice.height / 2 - 80, width: slice.width, height: 160 });

/** 糊着：正中那一带画出了东西（不是一片底色）；牌子在视口里、在那一截正中（差不过 2px）、只有一张。 */
async function expectBlurredWithNoticeInView(page: Page, cell: Locator, label: string) {
  const slice = await visibleSlice(cell);
  const shown = await spread(page, middleBand(slice));
  expect(shown, `${label}：看得见的那一截正中是一片底色（亮度标准差 ${shown.toFixed(2)}）`).toBeGreaterThan(3);
  // 那一点上盖着的是糊：页面上带 `data-squeezed` 的那一层，框罩得住那一点、filter 里有 blur。
  const over = await page.evaluate(({ x, y }) => {
    const hit = [...document.querySelectorAll<HTMLElement>("[data-squeezed]")].find((el) => {
      const r = el.getBoundingClientRect();
      return r.left <= x && x <= r.right && r.top <= y && y <= r.bottom;
    });
    return hit === undefined ? null : getComputedStyle(hit).filter;
  }, { x: slice.x + slice.width / 2, y: slice.y + slice.height / 2 });
  expect(over, `${label}：看得见的那一截正中没有糊着的那一层罩着`).toContain("blur(");
  await expect(notice(page)).toHaveCount(1);
  const card = notice(page).getByRole("status");
  const box = (await card.boundingBox())!;
  const where = `${label}：牌子 ${JSON.stringify(box)}，看得见的那一截 ${JSON.stringify(slice)}`;
  expect(box.y, where).toBeGreaterThanOrEqual(slice.y);
  expect(box.y + box.height, where).toBeLessThanOrEqual(slice.y + slice.height);
  expect(Math.abs(box.y + box.height / 2 - (slice.y + slice.height / 2)), where).toBeLessThanOrEqual(2);
  expect(Math.abs(box.x + box.width / 2 - (slice.x + slice.width / 2)), where).toBeLessThanOrEqual(2);
  expect(await notice(page).evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
}

test("世界观在右组（~~换过位置~~）：那一页滚下去超过一屏再挤窄 → 看得见的那一截糊着、牌子在它正中；糊着时再滚牌子不动；拖宽回来清楚、滚动位置照旧", async ({ page, world }) => {
  /*
    「沈砚」那张卡的描述写长一截（真写进这份临时包，同作者打进去的一样）：世界观主体不再为浮着的输入框垫那一截（作者 11-14（单子 order-collab-layout-abcf · A）），原来那张卡
    在 340 宽时差 35px 滚不过一屏，下面「滚过一整格高」那个前提立不住。~~窗口调矮~~：换过位置时右边那一格的高跟着窗口反着变，调矮更滚不动。
    作者 11-14 批的左侧导航拆了 68 高的顶栏，那一格高了 69，又差 85px（量到滚得到 555、一格高 640）。~~描述再写长~~（36 句照样 555：描述框
    定高、自己滚）——给沈砚再挂两条关系（关系那一段不定高，一条七十来高），卡长一截。
  */
  const long = Array.from({ length: 24 }, (_, index) => `第${index + 1}句：沈砚在巡夜司值夜，记下廊下的每一个脚步。`).join("");
  const put = await fetch(`${world.backendBase}/cards/concept/k1/text`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ timePointId: null, text: long }),
  });
  expect(put.ok, `PUT 描述 → ${put.status}`).toBe(true);
  for (const [id, other, value] of [
    ["01M3TNMY2N3FBYJEHS6M3VQR01", "k3", "持有"],
    ["01M3TNMY2N3FBYJEHS6M3VQR02", "k4", "旧识"],
  ] as const) {
    const made = await fetch(`${world.backendBase}/relations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, aId: "k1", bId: other, type: "", value, description: `沈砚和${other}之间的一条关系，写长一点好让卡长一截。` }),
    });
    expect(made.ok, `POST /relations → ${made.status}`).toBe(true);
  }
  await page.goto("/");
  await page.getByRole("button", { name: "设定卡", exact: true }).click();
  // 互换（作者 11-15 批的标签页：两组整组对换；~~交换按钮在分隔线正中，鼠标悬上去才出来~~ 常驻在分隔线顶上）：设定卡那一页到右组，协作到左组。
  await page.locator("[data-tab-swap]").click();
  await page.mouse.move(4, 4);
  // 「沈砚」那张卡挂着两条关系，窄了够长。
  await page.getByRole("button", { name: "沈砚", exact: true }).click();
  /*
    等「沈砚」那个标签切过去再往下：开新标签、挂上新的一页，旧那一页整个卸掉。~~点一张卡先换的是会话，原来那个标签（北衙）那一页先画出沈砚、下一拍才开新标签~~
    ——那时只等标题是「沈砚」会在旧那一页上就过了，接着去量的那一格随即被卸掉（`boundingBox` 回 null，CONTROL 整门槛 @71a6303）；产品那边改成同一下点击里
    就切好（`TabsProvider` 的「会话 → 标签」，整门槛 @90be8ac），这一句照样等标签选中。
  */
  await expect(page.locator('[data-tab-group="right"]').getByRole("tab", { name: "沈砚", exact: true, selected: true })).toBeVisible();
  await expect(title(page)).toHaveValue("沈砚");

  /*
    右组那一页里滚的那一层：总览那一层（`world-list-scroll`），同左组。~~换过位置后是右边那一格在滚（`scroll: "cell"`）~~：标签页里各页不再换排法。
    协作在左组、线是它的右边：往右拖，右组这一页变窄（`dragCellTo` 的方向不变）。
  */
  const cell = page.locator('[data-tab-group="right"] [data-testid="world-list-scroll"]');
  await dragCellTo(page, cell, 340);
  await expect(page.locator("[data-squeezed]")).toHaveCount(0);
  const wide = (await cell.boundingBox())!.width;

  // 往下滚，滚过一整格高：糊要是只盖着最上面一格高，看得见的那一截就整个落在外面。
  const before = await cell.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return { top: el.scrollTop, height: el.clientHeight };
  });
  expect(before.top, `那一格不够长，滚不过一屏：${JSON.stringify(before)}`).toBeGreaterThan(before.height);

  await record(page);
  await dragCellTo(page, cell, 200); // 拖到 200：窄过 300 糊上（~~拖到底：右边那一格最窄 260~~：页面那一组挤得到 124）
  await expect(page.locator("[data-squeezed]")).toHaveCount(1);
  await sameFrame(page, "veil+", "notice+");
  /*
    挤窄那一下还停在滚过一屏的那一截：卡在 200 宽下更长，没被夹。~~一个像素都不动~~——那是原来右边那一格（`scroll: "cell"`）的样子；标签页里滚的是总览那一层，
    挤窄时卡里的字重新折行、上面那几段变高，Chrome 的滚动锚定把 scrollTop 往下挪一截（让看得见的那几行不动，F1 后量到 54），挪得不多。
  */
  const squeezedTop = await cell.evaluate((el) => el.scrollTop);
  expect(squeezedTop).toBeGreaterThan(before.height);
  expect(Math.abs(squeezedTop - before.top)).toBeLessThanOrEqual(100);
  // 挤窄不卸内容：卡还挂着，只是糊着、点不动。
  await expect(title(page)).toHaveValue("沈砚");
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, "world-swapped-scrolled-squeezed.png"), animations: "disabled" });
  await expectBlurredWithNoticeInView(page, cell, "滚下去再挤窄");

  // 糊着时那一格被程序滚了（往回滚半屏）：看得见的那一截还是糊着的内容，牌子不跟着内容走。
  await cell.evaluate((el) => {
    el.scrollTop -= el.clientHeight / 2;
  });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expectBlurredWithNoticeInView(page, cell, "糊着时再滚");
  await cell.evaluate((el, top) => {
    el.scrollTop = top;
  }, squeezedTop);

  await record(page);
  await dragCellTo(page, cell, wide);
  await expect(page.locator("[data-squeezed]")).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await sameFrame(page, "veil-", "notice-");
  expect(await cell.evaluate((el) => getComputedStyle(el).filter)).toBe("none");
  // 拉宽回来还停在那一截（滚动锚定把挤窄时挪的那一截挪回去，差不过几行）。
  expect(Math.abs((await cell.evaluate((el) => el.scrollTop)) - before.top)).toBeLessThanOrEqual(100);
});
