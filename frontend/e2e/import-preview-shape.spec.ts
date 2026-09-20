import { expect, test } from "@playwright/test";

import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 预览回来的一章**长什么样**——问的是**真后端真发的那一份**，不是谁手写的夹具。
 *
 * ## 为什么这一条非得在这儿
 *
 * be 的 `2766088` 把整段正文从预览回包里摘了（下行 4.55 MB → 85 KB）。前端画那棵树
 * 只用 `title` / `line` / `wordCount` / `firstLine`，正文一处都没读——**可屏幕当场就坏了**：
 * `writes.ts` 的 `isPreviewChapter` 是运行时守卫，它当时要求 `text` 是字符串，于是每一次
 * 预览都判「形状不对」，作者看到的是一行红字而不是那棵树。
 *
 * **三道本该拦住它的闸全没响**：
 *
 * - `schema.ts` 看不见——后端把 `chapters` 声明成不透明的 `list[dict[str, object]]`，
 *   OpenAPI 里根本没有这一层，`api:check` 一个字都不会变；
 * - `typecheck` 看不见——`PreviewChapter` 是**手写**的类型，写着 `text: string` 也没人核；
 * - 单元那一族看不见——`txtImport.test.tsx` 的夹具**自己补了一格 `text`**，比真回包多一格，
 *   等于替产品圆了那个谎。
 *
 * 所以这一条摆在 e2e：**只有真后端能回答「它到底发了什么」**。手写的夹具回答的永远是
 * 「我以为它发什么」。
 */

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

/** 切得出一卷两章，而且有一行认不出来——三种形状一次问齐。 */
const SAMPLE = [
  "第一卷 青绫",
  "第一章 入司",
  "他在卯时三刻推开司门。",
  "第二章 点卯",
  "老鸦坐在门房里。",
].join("\n");

test("预览回来的章节里没有正文 —— 键集合以真后端为准", async ({ request }) => {
  const answered = await request.post(`${world.baseURL}/api/import/manuscript/preview`, {
    data: { text: SAMPLE, overrides: {} },
  });
  expect(answered.ok(), await answered.text()).toBe(true);
  const preview = (await answered.json()) as {
    volumes: { chapters: Record<string, unknown>[] }[];
    chapters: Record<string, unknown>[];
  };

  // 前提：真的切出章来了，不然下面那几句问的是空集。
  expect(preview.chapters.length).toBeGreaterThan(0);
  expect(preview.volumes[0]?.chapters.length).toBeGreaterThan(0);

  /*
    **两处都问**：顶层那一份和卷里那一份在后端是同一批对象，摘正文那一笔是分别摘的
    （`app.py` 的 `preview_chapter` 各套一遍）——只问一处的话，漏摘另一处没人看得见。
  */
  for (const chapter of [...preview.chapters, ...preview.volumes[0].chapters]) {
    expect(Object.keys(chapter), "预览回包里又带上整段正文了").not.toContain("text");
  }

  /*
    **画那棵树要的那三格必须在。** 只断「没有 text」的话，后端哪天把 `firstLine` 也一起
    摘了，这一条照样绿，而屏幕上每一行都成了空白。
  */
  for (const chapter of preview.chapters) {
    expect(typeof chapter["title"]).toBe("string");
    expect(typeof chapter["firstLine"]).toBe("string");
    expect(typeof chapter["wordCount"]).toBe("number");
  }
});
