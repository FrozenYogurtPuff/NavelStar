import { describe, expect, it } from "vitest";

import { directionsIn, directionsOf } from "./directions";
// 合同正文，不是 fixture：仓库根 `contracts/` 下那一份前后端共读。`?raw` 而非 JSON
// import —— tsconfig 没开 resolveJsonModule，先例是 `toolNames.test.ts` / `toolSummary.test.ts`。
import directionsRaw from "../../../contracts/agent-directions.json?raw";

/**
 * `offer_directions`（「挑一个方向，我照它写全文」）那份**跨层合同**，前端这一半的销子。
 *
 * ## 为什么补这一条
 *
 * 真书里出过事：AI 送出去的是 `{id, text}`，**后端回了「已提供方向」，前端一个按钮都没画**
 * ——`directionsIn` 要求 `id` 与 `title` 两样都在，缺一样整条不画，一条不剩时整块不画；
 * 而后端当时对 `title` 根本不校验，所以它说成功。be 在 `d6bdd37` 补上了后端那一侧的校验，
 * 那条具体的路堵住了。
 *
 * **但那道销子只钉了一半**：`contracts/agent-directions.json` 全仓**只有
 * `backend/tests/test_agent.py` 在读**，前端一处都没读。也就是哪天这一侧多要一个键、
 * 或者少要一个键，后端照旧说「成功」，作者照旧看见空白——同一个洞，方向反过来。
 *
 * ## 读的是合同那一份，不抄
 *
 * 抄一份到前端的话，量的是「我抄得和自己一致」，**看不见后端改了**。这个坑 2026-09-20
 * 在 `liveCapsuleLayout.ts` 的阈值上实测过一次（那个模块 2026-10-05 随浮着的胶囊删了）：把产品里的数调低，照抄的那一族照绿。
 */
describe("方向那一族 · 前端认的和合同说的是同一件事", () => {
  const contract = JSON.parse(directionsRaw) as {
    tool: string;
    arguments: { directions: Record<string, string>[] };
    rules: string[];
  };
  /** 合同 `arguments.directions[0]` 上列出来的那几个键。 */
  const shape = contract.arguments.directions[0] ?? {};
  const keys = Object.keys(shape);

  it("合同真的读回来了 —— 读空的那几条路是真实存在的", () => {
    /*
      `?raw` 拿到空串、路径写错、JSON 解析出个 `{}`——三条路都走得通，而走通之后下面
      每一条都会**一声不响地全绿**（没有键就没有要查的）。先把这件事拦住。
    */
    expect(contract.tool).toBe("offer_directions");
    expect(keys.length).toBeGreaterThan(0);
    expect(contract.rules.length).toBeGreaterThan(0);
  });

  /**
   * 合同 → 这一侧：**`id` 与 `title` 是必需项**。
   *
   * 判据不是「去代码里找这两个字符串」，是**动它再看画不画得出来**：合同上列出的每一个键
   * 逐个拿掉，`id` / `title` 少一个这一条就整条不画，别的键（今天只有 `note`）照画。
   */
  it("合同列出的键里，id 与 title 是必需的，note 是可选的", () => {
    const full = Object.fromEntries(keys.map((key) => [key, `值-${key}`]));
    // 前提：整份给齐的时候画得出来，不然下面每一句都是在拿「本来就不画」当证据。
    expect(directionsIn([full])).toHaveLength(1);

    const required: string[] = [];
    const optional: string[] = [];
    for (const key of keys) {
      const without = { ...full };
      delete without[key];
      (directionsIn([without]).length === 0 ? required : optional).push(key);
    }
    /*
      **两侧一起断**。只断「必需的是这两个」的话，`note` 哪天变成必需的也过得去——而那
      正是这一单要拦的反方向：这一侧多要一个键，后端照旧说成功，作者看见空白。
    */
    expect(required.sort()).toEqual(["id", "title"]);
    expect(optional).toEqual(["note"]);
  });

  /**
   * 合同 `rules` 那几句，和这一侧的行为逐句对。
   *
   * **句子从合同里读出来，不在这里抄一份**：抄的那一句改了后端也不会红。读不到那一句就
   * 说明合同改了措辞——那时候该有人回来看这一族，所以那也算一次该红。
   */
  const ruleSaying = (fragment: string) =>
    contract.rules.find((one) => one.includes(fragment));

  it("「非空 id 与 title，note 可选」这一句，这一侧对得上", () => {
    const rule = ruleSaying("non-empty id and title");
    expect(rule, "合同里那一句找不到了——措辞改了就该回来看这一族").toBeDefined();
    expect(rule).toContain("note is optional");

    // 非空：空串和缺了这个键是同一档，整条不画。
    expect(directionsIn([{ id: "", title: "甲" }])).toEqual([]);
    expect(directionsIn([{ id: "d1", title: "" }])).toEqual([]);
    // `note` 可选：缺了照画，那一格是空串。
    expect(directionsIn([{ id: "d1", title: "甲" }])).toEqual([
      { id: "d1", title: "甲", note: "" },
    ]);
  });

  it("「同一次调用里 id 不许重复」这一句，这一侧只留第一个", () => {
    const rule = ruleSaying("ids must be unique");
    expect(rule, "合同里那一句找不到了").toBeDefined();
    /*
      **留的是第一个，不是最后一个**：id 是点下去要发回去的那一格，两个一样的 id 发出去
      的是同一句话，而作者以为自己选了不同的方向。断的是留下来那一条的**标题**——只断
      「剩一条」的话，留最后一个也照样绿。
    */
    expect(
      directionsIn([
        { id: "d1", title: "先来的" },
        { id: "d1", title: "后来的" },
      ]),
    ).toEqual([{ id: "d1", title: "先来的", note: "" }]);
  });

  it("「个数 2–3」那一句归后端，这一侧照收不挡", () => {
    const rule = ruleSaying("2 or 3 entries");
    expect(rule, "合同里那一句找不到了").toBeDefined();
    /*
      真出了 4 个，作者看见 4 个总比看见 0 个强——而「后端漏了校验」这件事有它自己的判据，
      不该由这一层顺手挡掉（挡掉之后那道漏洞永远没人发现）。这一句把那个决定钉住。
    */
    const four = [1, 2, 3, 4].map((at) => ({ id: `d${at}`, title: `第${at}个` }));
    expect(directionsIn(four)).toHaveLength(4);
    expect(directionsIn([{ id: "d1", title: "只有一个" }])).toHaveLength(1);
  });

  it("两个入口认的是同一份：原样 JSON 那条路和已解析那条路给出一样的结果", () => {
    // `directionsOf` 是渲染那条路（拿到的是原样 JSON），`directionsIn` 是「过程」那条路。
    // 两处各验一份的话，哪天「一条方向要算数得有什么」改了，只会改得动一处。
    const listed = [
      { id: "d1", title: "甲", note: "n" },
      { id: "", title: "没有 id" },
    ];
    expect(directionsOf(JSON.stringify({ directions: listed }))).toEqual(
      directionsIn(listed),
    );
    // 坏 JSON 一律当没有，不抛。
    expect(directionsOf("{ 这不是 JSON")).toEqual([]);
  });
});
