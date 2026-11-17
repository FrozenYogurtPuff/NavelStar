import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem, type RailPage } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  浮窗里的整页也跟着透明度走（作者 11-17：「里面也跟着透」，单子 order-float-page-alpha）。照卡片浮窗那一套两层（`float-opacity.spec.ts` 守卡片那一边）：
  - 那一页自己的底色、各块的底色 / 描边 / 投影、自己那一栏的底 = s（滑条）；
  - 字、图（故事线 / 时间轴 / 时序图的线和节点）= (1 + s) / 2；两层不许相乘。

  第三期能进浮窗的每一种整页（历史、故事线、大纲、时间轴、时序图、设定卡总览、参考资料总览、协作）都拖成浮窗，滑条 100% / 50% / 10% 各量一遍浮窗里**每一块**
  实际显示出来的不透明度（父链上计算出来的 opacity 连乘，再乘它自己底色 / 描边 / 字的 alpha），拿「这一档 ÷ 100% 那一档」比：底色、描边是 s，字、图是 (1+s)/2。
  100% 那一档和原来一个像素不差：这一层什么都不挂（`data-float-alpha` 不在）、孪生规则对不上——这里守「不挂」，像素比对在交活的探针里（两个 sha 截图逐像素比）。
  截图（`.tmp/float-page-alpha/`）：历史、故事线、设定卡总览、协作各一张 50%、一张 10%，下面垫着正文。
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
test.use({ viewport: { width: 1440, height: 900 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/float-page-alpha");

type Side = "left" | "right";
const bar = (page: Page, side: Side): Locator => page.locator(`[data-tab-bar="${side}"]`);
const chip = (page: Page, side: Side, name: string): Locator => bar(page, side).getByRole("tab", { name, exact: true });
const floats = (page: Page): Locator => page.locator("[data-float-window]");
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * 按住标签拖到一组那一块里松手（同 `tabs-drag.spec.ts`，不在标签栏上）：整页变浮窗。落点在那一组上面那一截（不是正中）：
 * 浮窗的标签条落在指针底下，窗口往下长，正好压在正文那几行字上（截图看得出透过去）。
 */
async function dragToMiddle(page: Page, from: Locator, side: Side): Promise<void> {
  const start = await center(from);
  const groupBox = (await page.locator(`[data-tab-group="${side}"]`).boundingBox())!;
  const target = { x: groupBox.x + groupBox.width / 2, y: groupBox.y + 200 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 10, start.y + 2, { steps: 2 });
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await page.mouse.up();
}

type Kind = "history" | "tree" | "volumes" | "timeline" | "chronology" | "setting" | "material" | "collab";

/** 把那一种整页拖成浮窗（每次只开一个），回那个浮窗。 */
async function floatOut(page: Page, kind: Kind): Promise<Locator> {
  if (kind === "collab") {
    // 协作主页（右组那个「协作」标签）：拖到左组中间，浮窗落在正文上面（截图看得出透过去）。
    await dragToMiddle(page, chip(page, "right", "协作"), "left");
  } else if (kind === "setting") {
    // 设定卡总览：图标栏点进来落在第一张卡上，切到「分类」那一段是整页（标签叫「设定卡」，同 tabs-drag「会话跟它走」那一条）。
    await railItem(page, "设定卡").click();
    await listColumn(page).getByRole("tab", { name: "分类", exact: true }).click();
    await expect(chip(page, "left", "设定卡")).toHaveAttribute("aria-selected", "true");
    await dragToMiddle(page, chip(page, "left", "设定卡"), "left");
  } else {
    const label: Record<Exclude<Kind, "collab" | "setting">, RailPage | "历史"> = {
      history: "历史",
      tree: "故事线",
      volumes: "大纲",
      timeline: "时间轴",
      chronology: "时序图",
      material: "参考资料",
    };
    await railItem(page, label[kind]).click();
    await expect(chip(page, "left", label[kind])).toHaveAttribute("aria-selected", "true");
    await dragToMiddle(page, chip(page, "left", label[kind]), "left");
  }
  await expect(floats(page)).toHaveCount(1);
  const win = floats(page).first();
  await expect(win.locator(`[data-float-page-kind="${kind}"]`)).toBeVisible();
  return win;
}

/** 滑条拨到 `percent`（10 / 50 / 100）：Home 是 10%，每按一下 → 多 5%。 */
async function setOpacity(page: Page, win: Locator, percent: number): Promise<void> {
  const slider = win.getByRole("slider", { name: "透明度" });
  await slider.focus();
  await page.keyboard.press("Home");
  for (let step = 0; step < (percent - 10) / 5; step += 1) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", `透明度 ${percent}%`);
  // 挪开鼠标（不留悬停底色）、焦点交还（不留焦点圈），等颜色过渡（`transition-colors`）走完再量。
  await slider.blur();
  await page.mouse.move(1430, 890);
  await page.waitForTimeout(450);
}

type Sample = { id: string; what: "bg" | "border" | "text" | "figure"; value: number; note: string };

/**
 * 浮窗里整页那一格（`[data-float-body]`）里每一块实际显示出来的不透明度。第一次量时给每一块编号（`data-alpha-probe`），之后按编号对上。
 * - bg：底色 alpha > 0 的每一块；border：有描边（宽 > 0、颜色 alpha > 0）的每一块；text：直接带字的每一块；figure：svg 里的线、形状。
 */
async function measure(win: Locator): Promise<Sample[]> {
  return win.locator("[data-float-body]").evaluate((body) => {
    const alphaOf = (color: string): number => {
      const rgba = /^rgba?\(([^)]*)\)$/.exec(color);
      if (rgba !== null) {
        const parts = rgba[1].split(/[\s,/]+/).filter(Boolean);
        return parts.length >= 4 ? Number(parts[3]) : 1;
      }
      const fn = /^[a-z-]+\(([^)]*)\)$/.exec(color);
      if (fn !== null) {
        const slash = fn[1].split("/");
        return slash.length > 1 ? Number(slash[1].trim()) : 1;
      }
      return color === "transparent" ? 0 : 1;
    };
    const chain = (node: Element): number => {
      let product = 1;
      for (let at: Element | null = node; at !== null; at = at.parentElement) product *= Number(getComputedStyle(at).opacity);
      return product;
    };
    const shown = (node: Element) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
    const samples: { id: string; what: "bg" | "border" | "text" | "figure"; value: number; note: string }[] = [];
    let next = Number(body.getAttribute("data-alpha-next") ?? "0");
    const all = [body, ...Array.from(body.querySelectorAll("*"))];
    for (const node of all) {
      if (!shown(node)) continue;
      let id = node.getAttribute("data-alpha-probe");
      if (id === null) {
        id = String(next++);
        node.setAttribute("data-alpha-probe", id);
      }
      const style = getComputedStyle(node);
      const note = `${node.tagName.toLowerCase()}.${(node.getAttribute("class") ?? "").split(/\s+/).slice(0, 6).join(".")}`;
      const opacity = chain(node);
      if (node instanceof SVGElement) {
        if (["path", "line", "circle", "rect", "polyline", "polygon", "ellipse", "text"].includes(node.tagName.toLowerCase())) {
          samples.push({ id, what: "figure", value: opacity, note });
        }
        continue;
      }
      const bg = alphaOf(style.backgroundColor);
      // 底色写在 `style` 上的（线色、节拍色那些小圆点、小签：颜色来自书里的数据）算图那一层，跟字走——同时序图里那些线和节点。
      const inline = node instanceof HTMLElement && (node.style.backgroundColor !== "" || node.style.background !== "");
      if (bg > 0.001) samples.push({ id, what: inline ? "figure" : "bg", value: bg * opacity, note });
      const sides = (["Top", "Right", "Bottom", "Left"] as const).filter(
        (side) => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 && style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== "none",
      );
      if (sides.length > 0) {
        const side = sides[0].toLowerCase();
        const border = alphaOf(style.getPropertyValue(`border-${side}-color`));
        if (border > 0.001) samples.push({ id, what: "border", value: border * opacity, note });
      }
      const hasText = Array.from(node.childNodes).some((child) => child.nodeType === Node.TEXT_NODE && (child.textContent ?? "").trim() !== "");
      const ink = alphaOf(style.color);
      if (hasText && ink > 0.001) samples.push({ id, what: "text", value: ink * opacity, note });
    }
    body.setAttribute("data-alpha-next", String(next));
    return samples;
  });
}

/** 这一档对 100% 那一档：每一块的比值该是多少（底色 / 描边 s，字 / 图 (1+s)/2），对不上的挑出来。 */
function offenders(full: Sample[], now: Sample[], s: number): string[] {
  const base = new Map(full.map((one) => [`${one.what}:${one.id}`, one]));
  const text = (1 + s) / 2;
  const wrong: string[] = [];
  for (const one of now) {
    const was = base.get(`${one.what}:${one.id}`);
    if (was === undefined || was.value < 0.001) continue;
    const ratio = one.value / was.value;
    const want = one.what === "bg" || one.what === "border" ? s : text;
    if (Math.abs(ratio - want) > 0.02) wrong.push(`${one.what} ${one.note} ${ratio.toFixed(3)}≠${want.toFixed(3)}`);
  }
  return wrong;
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const KINDS: { kind: Kind; shot?: string }[] = [
  { kind: "history", shot: "历史" },
  { kind: "tree", shot: "故事线" },
  { kind: "volumes" },
  { kind: "timeline" },
  { kind: "chronology" },
  { kind: "setting", shot: "设定卡" },
  { kind: "material" },
  { kind: "collab", shot: "协作" },
];

for (const { kind, shot } of KINDS) {
  test(`浮窗里的整页（${kind}）跟着透明度走：50% / 10% 时每一块底色、描边是 s，字、图是 (1+s)/2（两层不相乘）；100% 时什么都不挂`, async ({ page, world }) => {
    test.setTimeout(120_000);
    if (kind === "material") {
      // 参考资料那一页一份资料都没有时才是整页（有资料就落在第一份上，拖出去是那一张卡）：先把样书里的资料删光。
      const work = (await (await fetch(`${world.backendBase}/work`)).json()) as { materials: { id: string }[] };
      for (const one of work.materials) {
        const answer = await fetch(`${world.backendBase}/materials/${encodeURIComponent(one.id)}`, { method: "DELETE" });
        expect(answer.ok, `删资料 ${one.id} → ${answer.status}`).toBe(true);
      }
    }
    await page.goto("/");
    await expect(railItem(page, "正文")).toBeVisible();
    const win = await floatOut(page, kind);
    const body = win.locator("[data-float-body]");
    // 滑条拉满：这一格什么都不挂（孪生规则对不上，像素同原来）。
    await setOpacity(page, win, 100);
    await expect(body).not.toHaveAttribute("data-float-alpha");
    expect(await body.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
    const full = await measure(win);
    // 量到的东西够多：这一页真画出来了，底色、字都有。
    expect(full.filter((one) => one.what === "bg").length, "一块底色都没量到").toBeGreaterThan(0);
    expect(full.filter((one) => one.what === "text").length, "一个字都没量到").toBeGreaterThan(3);
    // 那一页自己的底色在里头。
    const pageRoot = await win.locator("[data-float-page]").getAttribute("data-alpha-probe");
    expect(full.some((one) => one.what === "bg" && one.id === pageRoot), "那一页自己的底色没量到").toBe(true);
    for (const percent of [50, 10]) {
      await setOpacity(page, win, percent);
      const s = percent / 100;
      await expect(body).toHaveAttribute("data-float-alpha", "");
      const now = await measure(win);
      expect(offenders(full, now, s), `${kind} ${percent}%：对不上的`).toEqual([]);
      // 那一页自己的底色、自己那一栏的底（有的话）都是 s。
      const root = now.find((one) => one.what === "bg" && one.id === pageRoot)!;
      expect(root.value).toBeCloseTo(s, 2);
      if (shot !== undefined) await shoot(page, `${shot}-${percent}.png`);
    }
    // 拉回 100%：又什么都不挂，量出来同一开始。
    await setOpacity(page, win, 100);
    await expect(body).not.toHaveAttribute("data-float-alpha");
    expect(offenders(full, await measure(win), 1)).toEqual([]);
  });
}
