import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { goTo } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 故事线一屏放得下几个节点（通读清单 12-22 第 18 条，单子 UIPOLISH 5）：1440×900、协作栏开着、「显示」三个勾全开，主线上造 30 个节点——每个都带对应时间、
 * 对应正文（一处跨好几章，章名都长）、一句摘要。量的是故事线那一格里**整个落在可见区里**的节点行有几行（`data-outline-row`，不量外框）。
 *
 * 同一份 spec 改前（41edfce）改后各跑一遍，数写进 `annotations` 和 `UIPOLISH_DENSITY_OUT` 指的文件；判据只要求「至少一行」（数是报告用的，不是门槛）。
 * 顺带核 CONTROL「答第 5 条」：标签一行里接着排——折到下一行的那一枚，上一行要真放不下它（`packFail` 是放得下却折了的枚数，要是 0）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/story-line-density");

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
test.use({ viewport: { width: 1440, height: 900 } });

const LONG_NAMES = ["空座位与夜班收银台", "只是暂住的第三十七行", "雨停之后的南市火光", "青绫纸上那一笔墨", "巡夜司廊下的旧档", "结案前夜的那一封信", "北衙录事的名册", "夜禁鼓声的第三更"];

async function call(world: World, method: string, route: string, body?: unknown) {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json() as Promise<unknown>;
}

async function seed(world: World) {
  const book = (await call(world, "GET", "/work")) as {
    chapters: { id: string }[];
    lines: { id: string }[];
    nodes: { lineId: string; parentId: string | null }[];
    timeNodes: { id: string; kind: string }[];
  };
  const chapters = book.chapters.map((one) => one.id);
  for (const [at, id] of chapters.entries()) await call(world, "PATCH", `/chapters/${id}`, { title: LONG_NAMES[at % LONG_NAMES.length] });
  const line = book.lines[0].id;
  const roots = book.nodes.filter((node) => node.lineId === line && node.parentId === null).length;
  const points = book.timeNodes.filter((node) => node.kind === "point").map((node) => node.id);
  for (let index = 0; index < 30; index += 1) {
    const id = `01K6S000000000000000000${String(index).padStart(3, "0")}`;
    await call(world, "POST", "/plan-nodes", {
      id,
      lineId: line,
      parentId: null,
      position: roots + index,
      title: `第 ${index + 1} 个节点：沈砚在巡夜司`,
      body: "这一段写的是他第一次值夜时看见的那几行墨点，以及那封始终没拆的信。",
      timePointId: points[index % points.length],
    });
    const from = chapters[index % chapters.length];
    const to = chapters[Math.min(chapters.length - 1, (index % chapters.length) + 3)];
    await call(world, "POST", `/plan-nodes/${id}/text-refs`, {
      id: `01K6S00000000000000000R${String(index).padStart(3, "0")}`,
      position: 0,
      from: { chapterId: from, beatId: null },
      to: { chapterId: to, beatId: null },
    });
  }
}

async function showAll(page: Page) {
  const group = page.getByRole("group", { name: "显示" });
  for (const label of ["摘要", "时间点", "对应正文"]) {
    const toggle = group.getByRole("button", { name: label });
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
  }
}

test("1440×900、协作栏开着、三个勾全开：一屏整个看得见几个节点；标签一行里接着排", async ({ page, world }) => {
  await seed(world);
  await page.goto("/");
  await goTo(page, "故事线");
  await expect(page.locator("[data-outline-row]").first()).toBeVisible();
  await showAll(page);
  await page.mouse.move(1430, 890);
  const measured = await page.locator("[data-outline-row]").first().evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>("[data-outline-row]")];
    let scroller: HTMLElement | null = rows[0].parentElement;
    while (scroller !== null && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const frame = (scroller ?? document.documentElement).getBoundingClientRect();
    const whole = rows.filter((row) => {
      const box = row.getBoundingClientRect();
      return box.top >= frame.top - 0.5 && box.bottom <= frame.bottom + 0.5 && box.height > 0;
    }).length;
    /*
      标签是不是一行里接着排（CONTROL「答第 5 条」）：一枚折到下一行，只在它上一行那一截剩下的地方放不下它时才算对。每一对挨着、却不在同一行的
      标签，量上一行还空着多宽（这一截靠右排：空着的那一段在那一行最左那一枚的左边，标题在那一行时从标题右边量起），放得下却折了的记一笔（`packFail`）。
      `wrapped` 是折到标题下面那几行的标签一共多少枚，`multi` 是有两枚以上标签的节点。
    */
    let multi = 0;
    let wrapped = 0;
    let packFail = 0;
    for (const head of document.querySelectorAll<HTMLElement>("[data-outline-head]")) {
      const [title, ...rest] = [...head.children] as HTMLElement[];
      const tags = rest.filter((one) => one.getBoundingClientRect().height > 0);
      if (tags.length >= 2) multi += 1;
      const box = head.getBoundingClientRect();
      const titleBox = title.getBoundingClientRect();
      const gap = Number.parseFloat(getComputedStyle(head).columnGap) || 0;
      const rowOf = (one: HTMLElement) => Math.round(one.getBoundingClientRect().top - Number.parseFloat(getComputedStyle(one).marginTop));
      for (let at = 0; at < tags.length; at += 1) {
        const here = tags[at];
        if (Math.round(here.getBoundingClientRect().top) > Math.round(titleBox.bottom) - 4) wrapped += 1;
        if (at === 0) continue;
        const prev = tags[at - 1];
        if (rowOf(prev) === rowOf(here)) continue;
        const sameRow = tags.filter((one) => rowOf(one) === rowOf(prev));
        const leftmost = Math.min(...sameRow.map((one) => one.getBoundingClientRect().left));
        const titleOnRow = Math.abs(rowOf(prev) - Math.round(titleBox.top)) < 6;
        const free = leftmost - (titleOnRow ? titleBox.right : box.left) - gap;
        if (here.getBoundingClientRect().width <= free - 0.5) packFail += 1;
      }
    }
    return { whole, total: rows.length, frameHeight: Math.round(frame.height), multi, wrapped, packFail };
  });
  test.info().annotations.push({ type: "density", description: JSON.stringify(measured) });
  if (process.env.UIPOLISH_DENSITY_OUT) await writeFile(process.env.UIPOLISH_DENSITY_OUT, `${JSON.stringify(measured)}\n`);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, `density-${process.env.UIPOLISH_DENSITY_TAG ?? "now"}.png`) });
  expect(measured.whole).toBeGreaterThan(0);
  expect(measured.packFail, "有标签放得下却折到了下一行").toBe(0);
});
