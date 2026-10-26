import { expect, test } from "./fixtures";

/**
 * 08-21 / 08-25 两份 PRD 的那一条：**断网（没配模型）时，整个应用从打开到稳定，除了本机的前后端，
 * 一个请求都不往外发。**
 *
 * 普查（110-BE）说今天只有局部守卫：`src/agent/offline.test.tsx` 把对话那一格单独挂在 jsdom 里，把
 * `fetch` 和另外五条通道换成记录器。那一条问得到「对话那一格」，问不到「整个应用」——更问不到**浏览器
 * 自己**发的那些：`index.html` 里的 `<link>`、样式表里的 `@import`、字体文件、图片。那些请求不走
 * `fetch`，jsdom 里根本不存在。
 *
 * 这一条在真 chromium 里跑，**只听不拦**（README「四件不许做的事」第 1 条）：`context.on("request")`
 * 把这一页发出的每一个请求记下来，`page.on("websocket")` 把每一条 WebSocket 记下来，一个都不改、
 * 不挡、不回。走的是作者没配模型时打开这个应用真会走的那一路：打开 → 读设置 → 建第一章（对话那一格要
 * 钉在一章上）→ 看见「对话暂时停用」→ 打开「项目设置」翻到「模型」→ 关上回到正文 → 等网络静下来。
 * 然后断言：每一个请求的主机都是这套世界自己的 vite 或 uvicorn 那两个端口之一。
 *
 * **下界**：一个请求都没记到的话，「没有外发」对空集合成立。所以先断言记到的请求里真有页面本身、
 * `/settings/model`、探模型那一次 `/agent/chat`、以及索引层那一节的 `/organizer/status`——四样都是这一路上一定会发
 * 的，少一样就是记录器没接上，而不是「没有外发」。（~~`/search/index`~~：向量检索那一节第 2f 步删了，作者 10-26 定删掉嵌入模型。）
 *
 * `data:` / `blob:` 不是网络请求（内容就在地址里 / 就在这一页的内存里），不算外发，也不参与判定。
 */

type Seen = { readonly url: string; readonly kind: string };

test("没配模型的整机：从打开到稳定，页面发出去的每一个请求都只落在这套世界自己的两个端口上", async ({
  page,
  world,
}) => {
  const seen: Seen[] = [];
  page.context().on("request", (request) => {
    seen.push({ url: request.url(), kind: request.resourceType() });
  });
  page.on("websocket", (socket) => {
    seen.push({ url: socket.url(), kind: "websocket" });
  });
  const ours = new Set([new URL(world.baseURL).host, new URL(world.backendBase).host]);

  // 打开。空包：结构树上摆着那三件事。
  await page.goto("/");
  await expect(
    page.getByText("还没有卷章。这个包是空的——从下面三件事里挑一件开始，顺序随你。"),
  ).toBeVisible();

  // 建第一章：对话那一格要钉在一章上。
  await page.getByRole("button", { name: "建第一章" }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  // 「没配模型」这个前提在屏幕上的样子：这套世界的全局设置是一个空的临时目录，探模型回来之后对话
  // 那一格停用。没有这一句，下面问的就是一台配好了模型的机器。
  await expect(page.getByText("对话暂时停用")).toBeVisible();

  // 打开设置框，翻到「模型」。那一类最下面索引层那一行数要等 `GET /organizer/status` 回来才有（~~向量检索那一句等的是
  // `GET /search/index`~~，那一节第 2f 步删了）。
  // 「模型」圈在左边「设置分类」那一栏里认：面板里另有一颗同名的按钮（拉模型列表那一颗），
  // 不圈的话认不准是哪一颗。
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "模型" }).click();
  await expect(settings.locator("[data-organizer-counts]")).toBeVisible();
  await expect(settings.getByText("嵌入模型")).toHaveCount(0);
  await settings.getByRole("button", { name: "关闭项目设置" }).click();
  await expect(settings).toBeHidden();

  // 回到正文，等网络静下来。
  await page.getByRole("textbox", { name: "章节正文" }).click();
  await page.waitForLoadState("networkidle");

  // —— 下界：记录器真的接上了。——
  expect(seen.some(({ kind }) => kind === "document")).toBe(true);
  for (const path of ["/api/settings/model", "/api/agent/chat", "/api/organizer/status"]) {
    expect(seen.map(({ url }) => new URL(url).pathname), `这一路上一定会发 ${path}`).toContain(path);
  }

  // —— 判定：除了这套世界自己的两个端口，一个都没有。——
  const foreign = seen
    .filter(({ url }) => !url.startsWith("data:") && !url.startsWith("blob:"))
    .filter(({ url }) => !ours.has(new URL(url).host))
    .map(({ kind, url }) => `${kind} ${url}`);
  expect(foreign).toEqual([]);
});
