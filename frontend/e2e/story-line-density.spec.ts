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
 * 顺带核 CONTROL「答第 5 条」：标签一行里接着排——量每一个节点那一截标签各自落在第几行，记下「一枚一行」的节点有几个。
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
    // 每个节点那一截标签（`data-outline-head` 里标题以外的那几枚）各在第几行：有两枚以上、却一枚占一行的算「一枚一行」。
    let onePerLine = 0;
    let multi = 0;
    for (const head of document.querySelectorAll<HTMLElement>("[data-outline-head]")) {
      const tags = [...head.children].slice(1).filter((one) => one.getBoundingClientRect().height > 0);
      if (tags.length < 2) continue;
      multi += 1;
      const tops = new Set(tags.map((one) => Math.round(one.getBoundingClientRect().top)));
      if (tops.size === tags.length) onePerLine += 1;
    }
    return { whole, total: rows.length, frameHeight: Math.round(frame.height), multi, onePerLine };
  });
  test.info().annotations.push({ type: "density", description: JSON.stringify(measured) });
  if (process.env.UIPOLISH_DENSITY_OUT) await writeFile(process.env.UIPOLISH_DENSITY_OUT, `${JSON.stringify(measured)}\n`);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, `density-${process.env.UIPOLISH_DENSITY_TAG ?? "now"}.png`) });
  expect(measured.whole).toBeGreaterThan(0);
});
