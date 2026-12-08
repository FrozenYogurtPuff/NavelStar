import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "./fixtures";
import { readSettingsFile } from "./lib/settingsFile";
import { makeTitledPackage } from "./lib/world";

/**
 * 作品文件夹找不到了（作者朋友 10-11 换版本时撞上的）：旧设置里的作品文件夹是一条绝对路径，跟着 data 复制到新版，指的地方
 * 没了，选书那一页一本都没有——书其实就在新版的 data 里。
 *
 * 真后端，全程作者的动作：设置里的作品文件夹指着一个不存在的地方（走产品的 `PUT /settings/works-root`，同作者在设置里填）、
 * 运行文件夹的 data 里放两本书 → 打开、回到书架 → 书架上方那句话逐字在、书架上只有新建那一格、这时候一笔改设置的请求都
 * 没发 → 点「改回用 data」→ 两本书出现在书架上、那句话没了、设置文件里那一项删掉了。请求只听不拦（README 第 1 条）。
 *
 * CONTROL 10-11 接着加：找不到那一态「新建作品」点不动、底下说为什么，后端的 `POST /packages` 也回 409，那条旧路径一直没被建出来；
 * 改回之后新建照常，新书落在 data 里。
 * 截图放 `.tmp/be-portable-data-safety/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/be-portable-data-safety");

test.use({ viewport: { width: 1280, height: 800 } });

test("作品文件夹指着不存在的地方、data 里有两本：书架上方说找不到并问要不要改回用 data，新建点不动；点了书单出来、新建照常", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  const gone = join(world.dir, "旧版", "NavelStar", "data");
  const data = join(world.runFolder, "data");
  await makeTitledPackage(world, join(data, "旧书甲.navelstar"), "旧书甲");
  await makeTitledPackage(world, join(data, "旧书乙.navelstar"), "旧书乙");
  const stored = await page.request.put(`${world.baseURL}/api/settings/works-root`, { data: { worksRoot: gone } });
  expect(stored.ok()).toBe(true);
  // 后端说的路径是解析过的（mac 的临时目录前面会多一段 /private），屏幕上印的是它。
  const root = (await stored.json()) as { effective: string; exists: boolean; defaultPackageCount: number };
  expect(root).toMatchObject({ exists: false, defaultPackageCount: 2 });

  const writes: { url: string; body: unknown }[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && new URL(request.url()).pathname.endsWith("/settings/works-root")) {
      writes.push({ url: new URL(request.url()).pathname, body: request.postDataJSON() });
    }
  });

  await page.goto("/");
  await page.getByRole("button", { name: "回到书架" }).click();
  await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();

  const sentence = page.getByText(
    `作品文件夹 ${root.effective} 找不到了。这台电脑上 data 里有 2 本书，要改回用 data 吗？`,
    { exact: true },
  );
  await expect(sentence).toBeVisible();
  const shelf = page.getByRole("list", { name: "这台机器上的作品" });
  // 「打开示例书」「新建作品」两格（~~1~~：EXP-BATCH46 第 2 条加了示例书那一格）。
  await expect(shelf.getByRole("listitem")).toHaveCount(2);
  await expect(shelf.getByRole("button", { name: "新建作品" })).toBeVisible();
  await expect(page.getByText("这里一部作品都没有列出来", { exact: false })).toHaveCount(0);
  // 只说，不替作者改：到这儿一笔改设置的请求都没有，设置文件里那一项原样在，那个文件夹也没被建出来。
  expect(writes).toEqual([]);
  expect(readSettingsFile(world)?.worksRoot).toBe(gone);
  expect(existsSync(gone)).toBe(false);

  // —— 新建点不动、底下说为什么；点了也不开起名小窗。后端那一层同样拒：409，旧路径没被建出来。——
  const newWork = shelf.getByRole("button", { name: "新建作品" });
  const blocked = "作品文件夹找不到了，请改回用 data 或前往设置换一个，才能新建。";
  await expect(newWork).toBeDisabled();
  await expect(newWork).toHaveAccessibleDescription(blocked);
  await expect(shelf.getByText(blocked, { exact: true })).toBeVisible();
  await newWork.click({ force: true });
  await expect(page.getByRole("dialog", { name: "新建作品" })).toHaveCount(0);
  const refused = await page.request.post(`${world.baseURL}/api/packages`, { data: { name: "新书" } });
  expect(refused.status()).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toBe("works_root_missing");
  expect(existsSync(gone)).toBe(false);
  // 「打开示例书」同一个口径（EXP-BATCH46 第 2 条）：点不动、为什么是同一句；后端同样 409，旧路径没被建出来。
  const sample = shelf.getByRole("button", { name: "打开示例书" });
  await expect(sample).toBeDisabled();
  await expect(sample).toHaveAccessibleDescription(blocked);
  const refusedSample = await page.request.post(`${world.baseURL}/api/packages/sample`);
  expect(refusedSample.status()).toBe(409);
  expect(((await refusedSample.json()) as { error: string }).error).toBe("works_root_missing");
  expect(existsSync(gone)).toBe(false);
  await page.mouse.move(1270, 790);
  await page.screenshot({ path: resolve(SHOTS, "1-gone.png"), animations: "disabled" });

  await page.getByRole("button", { name: "改回用 data" }).click();

  await expect(shelf.getByRole("button", { name: /^旧书甲/ })).toBeVisible();
  await expect(shelf.getByRole("button", { name: /^旧书乙/ })).toBeVisible();
  // 两本书 + 示例书、新建两格（~~3~~）。
  await expect(shelf.getByRole("listitem")).toHaveCount(4);
  await expect(sentence).toHaveCount(0);
  await expect(page.getByRole("button", { name: "改回用 data" })).toHaveCount(0);
  expect(writes).toEqual([{ url: "/api/settings/works-root", body: { worksRoot: "" } }]);
  expect(readSettingsFile(world)).not.toHaveProperty("worksRoot");
  expect(existsSync(gone)).toBe(false);
  await expect(newWork).toBeEnabled();
  await expect(shelf.getByText(blocked, { exact: true })).toHaveCount(0);
  await page.mouse.move(1270, 790);
  await page.screenshot({ path: resolve(SHOTS, "2-back-to-data.png"), animations: "disabled" });

  // —— 改回之后新建照常：起名、建好直接打开，新书在 data 里；旧路径还是没有。——
  await newWork.click();
  const naming = page.getByRole("dialog", { name: "新建作品" });
  await naming.getByLabel("新作品的名字").fill("新书");
  await naming.getByRole("button", { name: "新建并打开" }).click();
  await expect(page.getByRole("button", { name: "回到书架" })).toBeVisible();
  expect(existsSync(join(data, "新书.navelstar", "work.sqlite3"))).toBe(true);
  expect(existsSync(gone)).toBe(false);
});
