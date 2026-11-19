import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 节拍调整态两侧那两块压暗的页边，内沿贴着正文那一列的两边（作者 09-30 截图：「节拍选区编辑时，两侧阴影区域未根据当前设置的宽度等
 * 进行调整」——「字」里调宽了，两块还按「标准」那一档画，盖进正文里）。
 *
 * **真值不从应用里来**：量屏幕上正文那一框（「章节正文」）和两块页边的矩形，内沿对正文那一框的左右边、外沿对它们挂的那一层的左右边，
 * 差都不许过半个像素。「字」里宽 / 标准 / 窄三档各量一遍（三档量出来的正文宽度必须两两不同，不然这一条什么都没问）；再换字号 +
 * 首行缩进、缩窗口、拖左栏各量一遍。写死「标准」那一档的宽度（旧的 `calc(50% - 324px)`）宽、窄两档各差 70px，必须红。
 *
 * 不拦网络（README 第 1 条）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/structure-edits");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

// 宽那一档（900）要真的比「标准」宽：中间那一栏得放得下它，1440 的视口在两边栏各占一块之后放不下。
test.use({ viewport: { width: 1680, height: 1000 } });

const CHAPTER = "青绫纸";
const LEFT_MARGIN = "退出节拍范围调整（左页边）";

async function openChapter(page: Page) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(CHAPTER) }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(CHAPTER);
  await expect(page.locator('button[aria-label^="调整节拍「"]').first()).toBeVisible();
}

/**
 * 「字」面板（排版设置）里某一行挑一档，再把面板收起来。~~「首行缩进」那一行挑「2 字」~~：作者 11-19 的文本设置里首行缩进在「特殊格式」（无 / 首行缩进 /
 * 悬挂缩进 + 度量值，缺省 2 字符，单子 order-1119-layout-text B），那一行改成选「首行缩进」、看度量值是 2。
 */
async function pick(page: Page, row: "宽度" | "字号" | "首行缩进", choice: string) {
  const toggle = page.getByRole("button", { name: "排版设置" });
  await toggle.click();
  const panel = page.getByRole("group", { name: "排版" });
  if (row === "首行缩进") {
    await panel.getByRole("combobox", { name: "特殊格式" }).selectOption("first");
    await expect(panel.getByRole("textbox", { name: "度量值" })).toHaveValue(choice.replace(" 字", ""));
  } else {
    const button = panel.getByRole("group", { name: row }).getByRole("button", { name: choice, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
  }
  await toggle.click();
  await expect(panel).toBeHidden();
}

async function enterBeatMode(page: Page) {
  await page.locator('button[aria-label^="调整节拍「"]').first().click();
  await expect(page.getByRole("button", { name: LEFT_MARGIN })).toBeVisible();
}

async function leaveBeatMode(page: Page) {
  await page.getByRole("button", { name: LEFT_MARGIN }).click();
  await expect(page.getByRole("button", { name: LEFT_MARGIN })).toBeHidden();
}

type Fit = { worst: number; column: number };

/** 两块页边四条边各离该贴的那条边多远，取最远那一条（px）；外加正文那一框此刻多宽。 */
async function fit(page: Page): Promise<Fit> {
  return page.evaluate((leftName) => {
    const column = document
      .querySelector('[role="textbox"][aria-label="章节正文"]')!
      .getBoundingClientRect();
    const leftButton = document.querySelector(`button[aria-label="${leftName}"]`)!;
    const left = leftButton.getBoundingClientRect();
    const right = document
      .querySelector('button[aria-label="退出节拍范围调整（右页边）"]')!
      .getBoundingClientRect();
    const frame = leftButton.parentElement!.getBoundingClientRect();
    return {
      worst: Math.max(
        Math.abs(left.right - column.left),
        Math.abs(right.left - column.right),
        Math.abs(left.left - frame.left),
        Math.abs(right.right - frame.right),
      ),
      column: column.width,
    };
  }, LEFT_MARGIN);
}

const hugs = (page: Page) => expect.poll(async () => (await fit(page)).worst, { timeout: 5000 });

test("宽 / 标准 / 窄三档下，两块页边的内沿都贴着正文那一列的两边", async ({ page }) => {
  await openChapter(page);
  const widths: Record<string, number> = {};
  for (const measure of ["宽", "标准", "窄"]) {
    await pick(page, "宽度", measure);
    await enterBeatMode(page);
    await hugs(page).toBeLessThanOrEqual(0.5);
    widths[measure] = (await fit(page)).column;
    if (measure === "宽") {
      await page.mouse.move(4, 4);
      await page.screenshot({ path: resolve(SHOTS, "5-beat-margins-wide.png"), animations: "disabled" });
    }
    await leaveBeatMode(page);
  }
  // 三档真的是三种宽度（900 / 760 / 620 减去左右内边距），不然上面三遍量的是同一件事。
  expect(widths["宽"]).toBeGreaterThan(widths["标准"] + 100);
  expect(widths["标准"]).toBeGreaterThan(widths["窄"] + 100);
  test.info().annotations.push({ type: "column-widths", description: JSON.stringify(widths) });
});

test("换字号、首行缩进，缩窗口、拖左栏：两块页边跟着正文那一列走", async ({ page }) => {
  await openChapter(page);
  await pick(page, "宽度", "宽");
  await pick(page, "字号", "28");
  await pick(page, "首行缩进", "2 字");
  await enterBeatMode(page);
  await hugs(page).toBeLessThanOrEqual(0.5);

  // 窗口缩到放不下「宽」那一档：正文那一列撑满中间那一栏，两块只剩那一列的内边距那么宽。
  await page.setViewportSize({ width: 1180, height: 1000 });
  await hugs(page).toBeLessThanOrEqual(0.5);
  await page.setViewportSize({ width: 1680, height: 1000 });
  await hugs(page).toBeLessThanOrEqual(0.5);

  // 调整态里拖左栏：窗口一像素没动，中间那一栏窄了，正文那一列整体挪过去。
  const handle = (await page.getByRole("separator", { name: "调整左侧栏宽度" }).boundingBox())!;
  const before = (await fit(page)).column;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 220, handle.y + handle.height / 2, { steps: 20 });
  await page.mouse.up();
  await hugs(page).toBeLessThanOrEqual(0.5);
  test.info().annotations.push({
    type: "column-before-after-rail-drag",
    description: `${before} → ${(await fit(page)).column}`,
  });
});
