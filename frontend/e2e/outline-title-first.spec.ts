import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 故事线大纲每一行：**标题先排，小标签跟在后面、靠右**（作者 10-21：「故事线节点的标题应该占满第一行，仅在确保第一行能放下的情况下，右侧再
 * 显示tag标签。tag标签显示不完的话，可以在第二行、第三行继续右对齐显示标签进行接续。节点标题超过一行的话，折行到第二行。」）。~~标题 `flex-1`、
 * 后面几组小标签 `shrink-0` 各占四成~~：小标签一多，标题被挤成四五个字一行的窄条（作者的截图）。真后端、真浏览器，不拦网络。
 *
 * 夹具照作者截图那样（走接口）：主线套四格模板（状态 / 期待 / 类型 / 长短），几个节点各填上值，对应时间、对应正文样书里本来就有。
 * - 「当众揭穿」：短标题、小标签少（一枚状态 + 时间，它没有对应正文）；
 * - 「沈砚入巡夜司」那一行改成中等长的标题、四格全填，对应时间、对应正文起长名字（窄的时候章名那一枚比一行还长）：小标签多，第一行放不下；
 * - 「青绫私信」那一行改成比一行长的标题、四格全填。
 *
 * 每一行量的是编号后面那一截（`data-outline-head`）：标题那一格的框和行数、每一枚小标签的框，规矩见 `rules`。认 `field-sizing` 和不认（注入样式
 * 压成 `fixed`，同 `browser-fallbacks.spec.ts`）各跑一遍。截图在 `.tmp/outline-title-first/`。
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

// 高一点：底下那个浮着的对话框不压着主线那几行（截图里看得全）。
test.use({ viewport: { width: 1440, height: 1200 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/outline-title-first");

/** 主线的四格模板（同作者那条线：状态、期待、类型、长短）。 */
const FIELDS = [
  {
    id: "01JD3A00000000000000000001",
    name: "状态",
    type: "single",
    options: [
      { id: "01JD3A00000000000000000011", label: "确定" },
      { id: "01JD3A00000000000000000012", label: "悬念" },
    ],
  },
  { id: "01JD3A00000000000000000002", name: "期待", type: "text", options: [] },
  {
    id: "01JD3A00000000000000000003",
    name: "类型",
    type: "single",
    options: [
      { id: "01JD3A00000000000000000031", label: "兑现" },
      { id: "01JD3A00000000000000000032", label: "加码" },
    ],
  },
  {
    id: "01JD3A00000000000000000004",
    name: "长短",
    type: "single",
    options: [
      { id: "01JD3A00000000000000000041", label: "长线" },
      { id: "01JD3A00000000000000000042", label: "短线" },
    ],
  },
] as const;

const FULL = (expect: string) => ({
  [FIELDS[0].id]: FIELDS[0].options[0].id,
  [FIELDS[1].id]: expect,
  [FIELDS[2].id]: FIELDS[2].options[1].id,
  [FIELDS[3].id]: FIELDS[3].options[0].id,
});

// 带半角的数字（作者的标题也这样写「第30天」）：字宽不是整像素，兜底不留光标那 2px 就折行（见 `fieldSizingFallback.ts` 的 `CARET`）。
const MEDIUM = "〔确定〕第30天夜试：沈砚能不能留在巡夜司";
const LONG = "〔悬念〕青绫私信是谁送进巡夜司的、火漆印为什么和北衙旧档里那一枚对不上，以及送信的人到底想让沈砚先查哪一头";
const SHORT = "当众揭穿";
/** 「沈砚入巡夜司」那一行的对应时间、对应正文（时间点 t1、第 1 章）起长名字：同作者截图，时间、章名长到第一行放不下、窄的时候一枚比一行还长。 */
const LONG_TIME = "第2天 · 笔试那天上午，雨还没停";
const LONG_CHAPTER = "满分的人一般都在撒谎，可沈砚那一夜交上去的是一张没写一个字的白卷";

/** 夹具：主线套模板，三个顶层节点照上面那样改标题、填值（都走接口）。 */
async function seed(page: Page, world: World) {
  const api = (path: string, data: unknown) => page.request.patch(`${world.baseURL}/api${path}`, { data });
  expect((await api("/story-lines/l1", { fields: FIELDS })).ok()).toBe(true);
  expect((await api("/time-nodes/t1", { title: LONG_TIME })).ok()).toBe(true);
  expect((await api("/chapters/c1", { title: LONG_CHAPTER })).ok()).toBe(true);
  expect((await api("/plan-nodes/n1", { title: MEDIUM, fieldValues: FULL("1.1 短期目标 → 留下来") })).ok()).toBe(true);
  expect((await api("/plan-nodes/n3", { title: LONG, fieldValues: FULL("7.3 雾里看花，纸比字先说话") })).ok()).toBe(true);
  expect((await api("/plan-nodes/n6", { fieldValues: { [FIELDS[0].id]: FIELDS[0].options[0].id } })).ok()).toBe(true);
}

/** 认不认 `field-sizing`：不认就在页面脚本跑之前挂一条样式，把标题那一格压成 `fixed`（同不认的浏览器一挂上就是这个样子）。 */
async function withoutFieldSizing(page: Page) {
  await page.addInitScript(() => {
    // 脚本跑的时候文档还是空的（没有 <html>），等它解析完再挂；大纲是点进去才画的，那时早挂上了。
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = 'textarea[aria-label$=" 标题"] { field-sizing: fixed !important; }';
      document.head.append(style);
    });
  });
}

const tree = (page: Page) => page.getByRole("tree", { name: "故事线大纲" });
const mainLine = (page: Page) => tree(page).getByRole("region", { name: "主线", exact: true });
const head = (page: Page, id: string) => tree(page).locator(`[data-outline-head="${id}"]`);
const titleField = (page: Page, number: string) => mainLine(page).getByRole("textbox", { name: `${number} 标题`, exact: true });

async function openOutline(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(titleField(page, "1")).toHaveValue(MEDIUM);
}

type Box = { left: number; right: number; top: number; bottom: number; width: number };
type Shape = {
  box: Box;
  /**
   * 标题那一格：框、几行、字有多宽（不折行时；框里的字量不到，另拿一个同字体的 span 量）、光标最多要的那一点宽（输入框：兜底多给 2px，同
   * `fieldSizingFallback.ts` 的 `CARET`，认 `field-sizing` 的 Chromium 量出来是 0–2px；画 diff 的那一格、绿影的标题不是框，没有光标）、
   * 算出来的 `field-sizing`。
   */
  title: Box & { lines: number; lineHeight: number; textWidth: number; caret: number; fieldSizing: string; fits: boolean };
  /** 每一枚小标签（按 DOM 先后；`display: contents` 那一层往里拆开），连它自己上下的外边距。 */
  tags: (Box & { text: string; marginTop: number; marginBottom: number })[];
  gap: number;
};

/** 编号后面那一截此刻的样子。 */
async function measure(target: Locator): Promise<Shape> {
  return target.evaluate((node) => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
    };
    const items: HTMLElement[] = [];
    const walk = (el: Element) => {
      for (const child of el.children) {
        const display = getComputedStyle(child).display;
        if (display === "contents") walk(child);
        else if (display !== "none") items.push(child as HTMLElement);
      }
    };
    walk(node);
    const [title, ...tags] = items;
    const style = getComputedStyle(title);
    const lineHeight = parseFloat(style.lineHeight);
    const text = title instanceof HTMLTextAreaElement ? title.value || title.placeholder : (title.textContent ?? "");
    const probe = document.createElement("span");
    // 一项一项抄：算出来的 `font` 简写有时是空串（Chromium），抄它会退回默认的 16px。
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
    for (const key of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch", "letterSpacing"] as const) probe.style[key] = style[key];
    probe.textContent = text;
    document.body.append(probe);
    const textWidth = probe.getBoundingClientRect().width;
    probe.remove();
    const titleBox = box(title);
    return {
      box: box(node),
      title: {
        ...titleBox,
        lines: Math.round((titleBox.bottom - titleBox.top) / lineHeight),
        lineHeight,
        textWidth,
        caret: title instanceof HTMLTextAreaElement ? 2 : 0,
        fieldSizing: style.getPropertyValue("field-sizing"),
        fits: title.scrollHeight <= title.clientHeight + 1,
      },
      tags: tags.map((tag) => {
        const tagStyle = getComputedStyle(tag);
        return { ...box(tag), text: (tag.textContent ?? "").trim(), marginTop: parseFloat(tagStyle.marginTop), marginBottom: parseFloat(tagStyle.marginBottom) };
      }),
      gap: parseFloat(getComputedStyle(node).columnGap),
    };
  });
}

/** 小标签按行分组（顶边差不到一像素算同一行），每一行按 DOM 先后。 */
function tagLines(shape: Shape) {
  const lines: Shape["tags"][] = [];
  for (const tag of shape.tags) {
    const line = lines.find((one) => Math.abs(one[0].top - tag.top) < 1);
    if (line === undefined) lines.push([tag]);
    else line.push(tag);
  }
  return lines;
}

const near = (a: number, b: number, slack = 1) => Math.abs(a - b) <= slack;

/**
 * 规矩（CONTROL 10-21 定的）一条一条断：
 * 1. 标题不被挤：比一行短（字宽 + 光标那一点放得下）就一行、框就是字那么宽；比一行长就占满整行、折成两行以上、每一行装满（框和这一截一样宽）。
 *    框里的字整条看得见（不比字矮）。
 * 2. 小标签每一行的最后一枚，右沿贴着这一截的右沿（右对齐）；同一行里一枚接一枚、不叠。
 * 3. 和标题在同一行的那几枚：顶边对齐——小标签连上下各 3px 的位子一共一行高，位子顶边就是标题那一格的顶边（照旧是在标题那一行里居中）；
 *    标题比一行长时一枚都不在它那几行里，每一枚的顶边都在标题框底边以下。
 * 4. 一枚一枚折、放得下就不折：每一行（第一行算上标题）后面那一枚，挪上去就放不下。
 */
function rules(shape: Shape, where: string) {
  const { box, title, gap } = shape;
  const long = title.textWidth + title.caret > box.width + 0.5;
  expect(title.fits, `${where}：标题框里的字整条看得见`).toBe(true);
  const lines = tagLines(shape);
  const sharing = lines.length > 0 && lines[0][0].top - lines[0][0].marginTop < title.bottom - 0.5 ? lines[0] : [];
  if (long) {
    // 先问小标签挤没挤进标题那几行（「标题放不下第一行时小标签照样挤在第一行右边」那把刀红在这一句），再问标题占没占满。
    expect(sharing.map((tag) => tag.text), `${where}：长标题的那几行里没有小标签`).toEqual([]);
    for (const tag of shape.tags) expect(tag.top, `${where}：「${tag.text}」在标题框底边以下`).toBeGreaterThanOrEqual(title.bottom - 0.5);
    expect(title.lines, `${where}：长标题折成两行以上`).toBeGreaterThanOrEqual(2);
    expect(near(title.width, box.width), `${where}：长标题框和这一截一样宽（${title.width} / ${box.width}）`).toBe(true);
  } else {
    expect(title.lines, `${where}：短标题一行，没被挤折（框高 ${title.bottom - title.top}）`).toBe(1);
    const exact = title.width >= title.textWidth - 1 && title.width <= title.textWidth + title.caret + 1;
    expect(exact, `${where}：短标题框就是字那么宽（框 ${title.width}、字 ${title.textWidth}）`).toBe(true);
  }
  expect(near(title.left, box.left), `${where}：标题从编号后面开始`).toBe(true);
  expect(lines.flat().map((tag) => tag.text), `${where}：小标签先后照 DOM`).toEqual(shape.tags.map((tag) => tag.text));
  lines.forEach((line, at) => {
    const last = line[line.length - 1];
    expect(near(last.right, box.right), `${where}：第 ${at + 1} 行小标签右对齐（最后一枚右沿 ${last.right}、行右沿 ${box.right}）`).toBe(true);
    for (let i = 1; i < line.length; i += 1) {
      expect(line[i].left, `${where}：第 ${at + 1} 行第 ${i + 1} 枚不叠上一枚`).toBeGreaterThanOrEqual(line[i - 1].right + gap - 0.5);
    }
  });
  for (const tag of sharing) {
    expect(near(tag.top - tag.marginTop, title.top), `${where}：「${tag.text}」和标题同一行、顶边对齐`).toBe(true);
    expect(tag.left, `${where}：「${tag.text}」在标题右边`).toBeGreaterThanOrEqual(title.right + gap - 0.5);
  }
  // 放得下就不折：这一行的东西 + 一道空 + 下一行头一枚，比这一截宽。第一行算上标题（长标题自己占满，不用算）。
  const rows = long ? lines.map((line) => line) : [[{ ...title, text: "标题", marginTop: 0, marginBottom: 0 }, ...sharing], ...lines.slice(sharing.length > 0 ? 1 : 0)];
  for (let at = 0; at + 1 < rows.length; at += 1) {
    const used = rows[at].reduce((sum, one) => sum + one.width, 0) + gap * (rows[at].length - 1);
    const next = rows[at + 1][0];
    expect(used + gap + next.width, `${where}：「${next.text}」折到下一行是因为放不下（这一行已用 ${used}）`).toBeGreaterThan(box.width - 0.5);
  }
}

async function shoot(page: Page, name: string, target: Locator) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

for (const fallback of [false, true]) {
  const way = fallback ? "不认 field-sizing（兜底）" : "认 field-sizing";
  test(`${way}：短标题小标签少的排在第一行右边；小标签多的第一行放得下几枚排几枚、其余一枚一枚折到下面靠右；长标题占满整行折行，小标签全在它下面`, async ({ page, world }) => {
    if (fallback) await withoutFieldSizing(page);
    await seed(page, world);
    await openOutline(page);
    const sizing = await titleField(page, "1").evaluate((node) => getComputedStyle(node).getPropertyValue("field-sizing"));
    expect(sizing, "这一遍走的是哪条路").toBe(fallback ? "fixed" : "content");

    // 短标题、小标签少：两枚都在第一行右边。
    const few = await measure(head(page, "n6"));
    rules(few, "当众揭穿");
    expect(few.tags.map((tag) => tag.text)).toEqual(["确定", "结案前夜"]); // 钟是画的（`clock`，UIPOLISH 2），字里不再有「◷」。
    expect(tagLines(few)).toHaveLength(1);
    expect(near(few.tags[0].top - few.tags[0].marginTop, few.title.top), "两枚和标题同一行").toBe(true);

    // 短标题、小标签多：第一行放不下全部，往下折、每一行靠右。
    const many = await measure(head(page, "n1"));
    rules(many, "沈砚入巡夜司那一行");
    expect(many.tags.length).toBe(6);
    expect(tagLines(many).length, "小标签多，折到第二行起").toBeGreaterThanOrEqual(2);

    // 长标题：占满整行、折行，小标签全在它下面。
    const long = await measure(head(page, "n3"));
    rules(long, "青绫私信那一行");
    expect(long.title.lines).toBeGreaterThanOrEqual(2);

    await shoot(page, `1-main-line${fallback ? "-fallback" : ""}.png`, mainLine(page));

    // 宽一点（窗口 1920，大纲那一格六百多宽，像作者截图那样宽）、窄一点（窗口 1000，那一格三百多宽）：同一套规矩。
    for (const [width, name] of [
      [1920, "2-wide"],
      [1000, "3-narrow"],
    ] as const) {
      await page.setViewportSize({ width, height: 1200 });
      await expect.poll(async () => Math.abs((await measure(head(page, "n1"))).box.width - many.box.width)).toBeGreaterThan(40);
      for (const [id, where] of [
        ["n6", `${width}：当众揭穿`],
        ["n1", `${width}：沈砚入巡夜司那一行`],
        ["n3", `${width}：青绫私信那一行`],
      ] as const) {
        await expect.poll(async () => (await measure(head(page, id))).title.fits).toBe(true);
        rules(await measure(head(page, id)), where);
      }
      // 章名那一枚：最宽一整行（窄的时候它比一行还长），再长截断加省略号、悬停看全（`title`）——每一枚自己的样子照旧。
      const chapterTag = await head(page, "n1")
        .locator('[title^="对应正文"]')
        .evaluate((node) => {
          const text = node.querySelector<HTMLElement>(".truncate");
          return {
            width: node.getBoundingClientRect().width,
            row: node.closest("[data-outline-head]")?.getBoundingClientRect().width ?? 0,
            cut: text !== null && text.scrollWidth > text.clientWidth + 0.5,
            ellipsis: text === null ? "" : getComputedStyle(text).textOverflow,
            title: node.getAttribute("title"),
          };
        });
      expect(chapterTag.width, `${width}：章名那一枚不比一行宽`).toBeLessThanOrEqual(chapterTag.row + 0.5);
      expect(chapterTag.title).toBe(`对应正文：第1章 ${LONG_CHAPTER}`);
      expect(chapterTag.ellipsis).toBe("ellipsis");
      // 那一枚只写章号（UIPOLISH 5：「第 1 章」，章名悬停看）：~~窄的时候章名那一枚比一行还长、截断~~——再窄也不截。
      expect(chapterTag.cut, `${width}：只写章号的那一枚也截了`).toBe(false);
      await shoot(page, `${name}${fallback ? "-fallback" : ""}.png`, mainLine(page));
    }
  });
}


test("边打字边排：短标题后面一直打字，打到第一行放不下时小标签当场挪到下一行；删回去，又回到第一行", async ({ page, world }) => {
  await seed(page, world);
  await openOutline(page);
  const field = titleField(page, "3");
  await expect(field).toHaveValue(SHORT);
  await field.click();
  await page.keyboard.press("Meta+ArrowRight");
  const sharesFirstLine = (shape: Shape) => near(shape.tags[0].top - shape.tags[0].marginTop, shape.title.top);
  const start = await measure(head(page, "n6"));
  expect(sharesFirstLine(start)).toBe(true);

  // 一个字一个字打：每打一个字量一遍，小标签在不在第一行要和「放不放得下」对得上；直到第一枚挪下去。
  const extra = "，沈砚当着火班的面把青绫纸摊开，一笔一笔对着墨点讲给众人听";
  let typed = 0;
  let moved = false;
  for (const char of extra) {
    await page.keyboard.type(char);
    typed += 1;
    await expect(field).toHaveValue(SHORT + extra.slice(0, typed));
    const now = await measure(head(page, "n6"));
    rules(now, `打了 ${typed} 个字`);
    if (!sharesFirstLine(now)) {
      moved = true;
      break;
    }
  }
  expect(moved, "打到放不下，小标签挪到了下一行").toBe(true);
  const after = await measure(head(page, "n6"));
  expect(after.tags[0].top).toBeGreaterThanOrEqual(after.title.bottom - 0.5);
  await shoot(page, "4-typing-moved.png", head(page, "n6"));

  // 删回去：删一个字它就回到第一行（就是挪下去之前那一个字数）。
  await page.keyboard.press("Backspace");
  await expect(field).toHaveValue(SHORT + extra.slice(0, typed - 1));
  const back = await measure(head(page, "n6"));
  rules(back, "删掉一个字");
  expect(sharesFirstLine(back), "删回放得下，小标签回到第一行").toBe(true);
  for (let at = 1; at < typed; at += 1) await page.keyboard.press("Backspace");
  await expect(field).toHaveValue(SHORT);
  rules(await measure(head(page, "n6")), "删回原样");
});

test("live：标题画逐字 diff 那一行、新添节点的绿影那一行，照同一套规矩排", async ({ page, world }) => {
  test.setTimeout(180_000);
  await seed(page, world);
  const ghostTitle = "火班先到";
  await proposeToolRounds(world, {
    threadId: "e2e-outline-title-first",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_plan_node",
          args: { action: "set_title", id: "n6", line_id: null, parent_id: null, after_id: null, title: `${SHORT}：沈砚当着火班的面把青绫纸摊开，一笔一笔对着墨点讲给众人听，讲到天亮`, body: null, rationale: "e2e" },
        },
        {
          tool: "propose_plan_node",
          args: {
            action: "add",
            id: null,
            line_id: "l1",
            parent_id: "n3",
            after_id: "n4",
            title: ghostTitle,
            body: "火起之前，火班已经在南市候着。",
            fields: { 状态: "悬念", 期待: "8.2 诡异行为 / 先到的人", 类型: "加码", 长短: "短线" },
            rationale: "e2e",
          },
        },
      ],
    ],
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(page.locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 60_000 });
  await page.getByRole("button", { name: "进入审阅提议" }).click();

  // 改标题那一行：标题那一格是逐字 diff（不是框），比一行长——占满整行，小标签全在它下面。
  const renamed = head(page, "n6");
  await expect(renamed.locator("[data-live-title]")).toBeVisible({ timeout: 30_000 });
  rules(await measure(renamed), "live 改标题那一行");

  // 新添节点的绿影（翻到它那一条才画）：短标题、带四格值——同真行的规矩。
  const capsule = page.getByRole("group", { name: "审阅提议导航" });
  await capsule.getByRole("button", { name: "下一处", exact: true }).click();
  await expect(capsule.locator("span.tabular-nums")).toHaveText("2/2");
  const ghost = tree(page).locator(`[data-live-ghost="${ghostTitle}"] [data-ghost-head]`);
  await expect(ghost).toBeVisible();
  const shape = await measure(ghost);
  rules(shape, "新添节点的绿影");
  expect(shape.tags.map((tag) => tag.text)).toEqual(["悬念", "8.2 诡异行为 / 先到的人", "加码", "短线", "提议新增"]);
  await shoot(page, "5-live.png", mainLine(page));
});
