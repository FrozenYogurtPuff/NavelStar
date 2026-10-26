import { mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { readSettingsFile } from "./lib/settingsFile";
import type { World } from "./lib/world";

/**
 * 项目设置「模型」——服务商档案的「看」和「编辑」（作者 2026-10-04）。
 *
 * 作者原话：「隔离开档案item和下面的BASE URL、API key和模型列表。只有点击已有档案，选择编辑档案或者
 * 新建档案的时候，才会显示下面的模型列表。点击现有档案的时候，模型列表可以编辑，BASE URL、API KEY是
 * disabled field状态只能看不能读；新建或编辑档案的时候可以修改BASE url和API key」。
 *
 * jsdom 那一半（`src/settings/profiles.test.tsx`「看 / 编辑」）用的是照后端抄的桩；这里问的是桩答不了的：
 * 真后端真写进全局设置文件的是什么、刷新页面之后读回来的是什么、「看」里「获取模型列表」真的拿着**存着的**
 * 地址和 key 去敲了服务商。
 *
 * **服务商是这条用例自己起的一个本地 HTTP 服务**（只答 `GET /v1/models`），和 `echo-server` 同一个意思：
 * 不起真模型、不出本机。浏览器 → vite → uvicorn 这一路一条都没拦（README 第 1 条）；uvicorn 往外那一跳
 * 敲的是真的端口，回什么由这里定，而它**收到了什么**（哪个路径、哪把 key）也由这里记下来问。
 *
 * 全局设置落在这一套世界的临时目录（`world.configHome`），**不碰作者的真设置**——那里面有真 key。
 * 截图放 `.tmp/profile-view-edit/`：谁都没选 / 看 / 编辑 三张。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/profile-view-edit");

/** 只在这一套临时世界里存在的 key。它出现在临时设置文件里是对的——那正是要核的东西。 */
const FAKE_KEY = "sk-e2e-view-edit-0001";
const DRAFT_URL = "http://127.0.0.1:9/v1";
const MODELS = ["e2e-alpha", "e2e-beta"];

type FakeProvider = { baseUrl: string; seen: { path: string; auth: string | null }[]; close(): Promise<void> };

/** 一个只会答「有哪些模型」的服务商。记下每一次被敲的路径和带来的 key。 */
async function startFakeProvider(): Promise<FakeProvider> {
  const seen: { path: string; auth: string | null }[] = [];
  const server: Server = createServer((request: IncomingMessage, response) => {
    seen.push({ path: request.url ?? "", auth: request.headers.authorization ?? null });
    if (request.method === "GET" && request.url === "/v1/models") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          object: "list",
          data: MODELS.map((id) => ({ id, object: "model", created: 0, owned_by: "e2e" })),
        }),
      );
      return;
    }
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { message: "not here" } }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

type StoredProfile = { id: string; name: string; baseUrl: string; apiKey: string; enabledModels: string[] };

/** 这一套世界的全局设置文件里那几档（临时目录，不是作者那份）。 */
function profilesOnDisk(world: World): StoredProfile[] {
  // 读到后端写了一半的那一份会隔一会儿再读（`lib/settingsFile.ts`）。
  const settings = readSettingsFile(world) as { profiles?: StoredProfile[] } | null;
  return settings?.profiles ?? [];
}

/** 作品菜单 →「项目设置」→ 左边「模型」。 */
async function openModelSettings(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "模型", exact: true }).click();
  return settings;
}

async function shoot(target: Locator, page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(5, 5);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("服务商档案：新建落在编辑 → 存完回到看（锁着）→ 编辑改地址再取消，地址不变 → 看里拉列表勾一个存下 → 刷新、点那一行，勾还在", async ({
  page,
  world,
}) => {
  const provider = await startFakeProvider();
  try {
    // 三张截图要把整块详情装下：设置框随视口高，默认 900 装不下列表 + 详情 + 下面那几节（~~向量检索~~第 2f 步删了，现在是对话模型、索引层）。
    await page.setViewportSize({ width: 1440, height: 1300 });
    await page.goto("/");
    await expect(page.getByText("还没有卷章。这个包是空的——从下面三件事里挑一件开始，顺序随你。")).toBeVisible();
    let settings = await openModelSettings(page);

    const baseUrl = () => settings.getByLabel("Base URL", { exact: true });
    const apiKey = () => settings.getByLabel("API key", { exact: true });
    const save = () => settings.getByRole("button", { name: "保存", exact: true });
    const editProfile = () => settings.getByRole("button", { name: "编辑档案", exact: true });
    const cancel = () => settings.getByRole("button", { name: "取消", exact: true });
    const row = () => settings.getByRole("radio", { name: "新档案", exact: true });
    const detail = () => settings.getByRole("region", { name: "档案「新档案」", exact: true });

    // —— 全新的全局设置：一档都没有，只有那句话和「新建档案」，下面没有地址、key、模型 ——
    await expect(settings.getByText("还没有服务商档案。新建一个，填上 Base URL 和 key，再勾几个模型。")).toBeVisible();
    await expect(baseUrl()).toHaveCount(0);
    expect(profilesOnDisk(world)).toEqual([]);

    // —— 新建 → 直接落在「编辑」：框没锁，填地址和 key，保存 ——
    await settings.getByRole("button", { name: "新建档案", exact: true }).click();
    await expect(row()).toBeChecked();
    await expect(detail()).toBeVisible();
    await expect(baseUrl()).toBeEnabled();
    await expect(apiKey()).toBeEnabled();
    await expect(editProfile()).toHaveCount(0);
    await baseUrl().fill(provider.baseUrl);
    await apiKey().fill(FAKE_KEY);
    await save().click();

    // 存完回到「看」：两格锁上，地址是存下去的那个，key 框是空的（只剩那串圆点 placeholder）。
    await expect(settings.getByText("已保存。")).toBeVisible();
    await expect(baseUrl()).toBeDisabled();
    await expect(apiKey()).toBeDisabled();
    await expect(baseUrl()).toHaveValue(provider.baseUrl);
    await expect(apiKey()).toHaveValue("");
    await expect(editProfile()).toBeVisible();
    await expect(cancel()).toHaveCount(0);
    expect(profilesOnDisk(world)).toMatchObject([{ name: "新档案", baseUrl: provider.baseUrl, apiKey: FAKE_KEY }]);

    // —— 「编辑档案」→ 改地址 → 「取消」：框里回到原来那个，磁盘上一个字没动 ——
    await editProfile().click();
    await expect(baseUrl()).toBeEnabled();
    await baseUrl().fill(DRAFT_URL);
    await expect(baseUrl()).toHaveValue(DRAFT_URL);
    await cancel().click();
    await expect(baseUrl()).toBeDisabled();
    await expect(baseUrl()).toHaveValue(provider.baseUrl);
    await expect(editProfile()).toBeVisible();
    expect(profilesOnDisk(world)).toMatchObject([{ baseUrl: provider.baseUrl, apiKey: FAKE_KEY }]);

    // —— 「看」里拉列表：拿**存着的**地址和 key 去敲服务商 ——
    expect(provider.seen).toEqual([]);
    await settings.getByRole("button", { name: "获取模型列表", exact: true }).click();
    const alpha = settings.getByRole("checkbox", { name: MODELS[0], exact: true });
    const beta = settings.getByRole("checkbox", { name: MODELS[1], exact: true });
    await expect(beta).toBeVisible();
    await expect(alpha).not.toBeChecked();
    await expect(beta).not.toBeChecked();
    // 那一跳真的打在这里，带的是存着的那把 key——不是空的，也不是草稿地址那一家。
    expect(provider.seen).toEqual([{ path: "/v1/models", auth: `Bearer ${FAKE_KEY}` }]);
    await expect(baseUrl()).toBeDisabled();

    // —— 勾一个、保存（还在「看」）——
    await beta.check();
    await save().click();
    await expect(settings.getByText("已保存。")).toBeVisible();
    await expect.poll(() => profilesOnDisk(world)[0]?.enabledModels).toEqual([MODELS[1]]);
    // 「看」的保存只存模型那一部分：地址和 key 原样留着。
    expect(profilesOnDisk(world)).toMatchObject([{ baseUrl: provider.baseUrl, apiKey: FAKE_KEY }]);
    await expect(baseUrl()).toBeDisabled();

    // —— 刷新页面：谁都没选；点那一行，勾还在 ——
    await page.reload();
    await expect(page.getByText("还没有卷章。这个包是空的——从下面三件事里挑一件开始，顺序随你。")).toBeVisible();
    settings = await openModelSettings(page);
    await expect(row()).toBeVisible();
    await expect(row()).not.toBeChecked();
    await expect(baseUrl()).toHaveCount(0);
    await expect(settings.getByRole("list", { name: "启用哪些模型", exact: true })).toHaveCount(0);
    await shoot(settings, page, "01-none-selected.png");

    await row().click();
    await expect(detail()).toBeVisible();
    await expect(baseUrl()).toHaveValue(provider.baseUrl);
    await expect(baseUrl()).toBeDisabled();
    await expect(apiKey()).toBeDisabled();
    await expect(settings.getByLabel("无需 key", { exact: true })).toBeDisabled();
    await expect(beta).toBeChecked();
    await expect(alpha).not.toBeChecked();
    await expect(beta).toBeEnabled();
    await shoot(settings, page, "02-view.png");

    await editProfile().click();
    await expect(baseUrl()).toBeEnabled();
    await expect(apiKey()).toBeEnabled();
    await expect(cancel()).toBeVisible();
    await shoot(settings, page, "03-edit.png");
    await cancel().click();
    await expect(baseUrl()).toBeDisabled();
  } finally {
    await provider.close();
  }
});
