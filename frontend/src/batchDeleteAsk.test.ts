import { afterEach, describe, expect, it, vi } from "vitest";
import { batchDeleteMessage, chapterBatchCounts, chapterBatchNames, chapterBatchThreads, timeBatchNames } from "./batchDeleteAsk";
import { emptyWork, work } from "./fixture";
import { timeDeleteEffects, timeDeleteImpact, TIME_DELETE_KEEPS } from "./timeDelete";
import type { Work } from "./types";

/*
 * 「全部应用」里一次删好几章 / 好几个时间点只问一次（BATCHDELETE 第 0 步）那一个框里的字和数。样书（`fixture.ts`）：n8 有一处对应正文从第 3 章
 * 跨到第 4 章（c3 > c4），逐章问单章那个口子加起来会数两回——这里数一回。
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 一卷 120 章、章名「名1」……（压区间那几条用）。 */
const long: Work = {
  ...emptyWork,
  volumes: [{ ...work.volumes[0], id: "v1" }],
  chapters: Array.from({ length: 120 }, (_, index) => ({
    ...work.chapters[3],
    id: `k${index + 1}`,
    volumeId: "v1",
    position: index,
    title: `名${index + 1}`,
    beats: [],
  })),
};
const ks = (...numbers: number[]) => numbers.map((one) => `k${one}`);
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

describe("chapterBatchCounts：按这一份书去重", () => {
  it("跨两章的那一处对应正文、钉着两章的那个节点各只数一次；节拍照章加", () => {
    // 逐章：c3 三处（n3、n5、n8 的 c3>c4）+ c4 两处（n4、n8 的 c3>c4）= 5；去重是 4 处、4 个节点。
    expect(chapterBatchCounts(work, ["c3", "c4"])).toEqual({ textRefs: 4, planNodes: 4, beats: 3 });
  });

  it("一个节点在这几章里有好几处：处照数，节点只数一个", () => {
    // n8：c1>c1、c2>c2 两处；n1（c1）、n2、n7（c2）各一处。
    expect(chapterBatchCounts(work, ["c1", "c2"])).toEqual({ textRefs: 5, planNodes: 4, beats: 3 });
  });

  it("没有对应正文、没有节拍的章：三个 0", () => {
    expect(chapterBatchCounts(work, ["c7"])).toEqual({ textRefs: 0, planNodes: 0, beats: 0 });
  });
});

describe("chapterBatchNames：删的是哪几章", () => {
  it("五章以内列名字（带号）", () => {
    expect(chapterBatchNames(work, ["c3", "c4"])).toBe("「第3章 青绫纸」、「第4章 南市」");
    expect(chapterBatchNames(long, ks(1, 2, 3, 4, 5))).toBe("「第1章 名1」、「第2章 名2」、「第3章 名3」、「第4章 名4」、「第5章 名5」");
  });

  it("多了按号压成区间，号断开另起一段；给的先后乱着也照号排", () => {
    expect(chapterBatchNames(long, ks(12, ...range(20, 30), ...range(3, 10)))).toBe("第 3–10 章、第 12 章、第 20–30 章");
    expect(chapterBatchNames(long, ks(...range(1, 108)))).toBe("第 1–108 章");
  });

  it("超过六段只列前六段，后面「等 N 章」", () => {
    expect(chapterBatchNames(long, ks(1, 3, 5, 7, 9, 11, 13))).toBe("第 1 章、第 3 章、第 5 章、第 7 章、第 9 章、第 11 章 等 7 章");
  });
});

describe("timeBatchNames：删的是哪几个时间点 / 文件夹", () => {
  it("时间点列名字；文件夹带上里面几个时间点（连下级文件夹里的）", () => {
    expect(timeBatchNames(work, ["t1", "sf3"])).toBe("「入司夜」、文件夹「青绫案发」（里面 3 个时间点）");
    expect(timeBatchNames(work, ["sf2"])).toBe("文件夹「卷一 · 青绫」（里面 5 个时间点）");
  });

  it("多了列前五个，后面「等 N 个」", () => {
    expect(timeBatchNames(work, ["t0", "t1", "t2", "t3", "t4", "t5"])).toBe("「三年前」、「入司夜」、「名册被点」、「青绫抵司」、「南市火后」 等 6 个");
  });
});

describe("batchDeleteMessage：那一个框", () => {
  it("只删章：标题、删了哪几章、「会受影响：」下面四行（去重的数）、收尾一句", () => {
    expect(batchDeleteMessage(work, { chapters: ["c3", "c4"], timeNodes: [], others: 0 }, 2)).toBe(
      [
        "删除这 2 章？",
        "",
        "「第3章 青绫纸」、「第4章 南市」",
        "",
        "会受影响：",
        "  4 处对应正文会消失",
        "  4 条计划安排会少掉它们的对应处",
        "  3 个节拍会跟着删掉",
        "  2 条协作脉络会失去它钉着的章",
        "",
        "这些章的正文会一起删掉。协作脉络本身不删，还能读。",
      ].join("\n"),
    );
  });

  it("数是 0 的那一行照样印", () => {
    const text = batchDeleteMessage(work, { chapters: ["c7", "c8"], timeNodes: [], others: 0 }, 0);
    expect(text).toContain("  0 个节拍会跟着删掉");
    expect(text).toContain("  0 条协作脉络会失去它钉着的章");
  });

  it("协作脉络没问回来：那一行明说这次没能算出来，不印 0", () => {
    const text = batchDeleteMessage(work, { chapters: ["c3", "c4"], timeNodes: [], others: 0 }, null);
    expect(text).toContain("  有几条协作脉络会失去它钉着的章，这次没能算出来");
    expect(text).not.toContain("条协作脉络会失去它钉着的章\n");
    // 前三样照样数（是本地的）。
    expect(text).toContain("  4 处对应正文会消失");
  });

  it("只删时间点：标题说几个时间点；几棵子树并成一份账，文件夹里又单独提了删的那一刻不多数", () => {
    const text = batchDeleteMessage(work, { chapters: [], timeNodes: ["sf3", "t4"], others: 0 }, 0);
    expect(text.split("\n")[0]).toBe("删除这 2 项？");
    // t4 在 sf3 里：并起来的账就是 sf3 一棵子树的账，「这几刻」。
    const sf3 = timeDeleteImpact(work, "sf3");
    expect(sf3).toBeDefined();
    for (const effect of timeDeleteEffects(sf3!)) expect(text).toContain(`  ${effect.text}`);
    expect(text.endsWith(TIME_DELETE_KEEPS)).toBe(true);
    expect(batchDeleteMessage(work, { chapters: [], timeNodes: ["t1", "t2"], others: 0 }, 0).split("\n")[0]).toBe("删除这 2 个时间点？");
  });

  it("混着两类：标题「删除这 N 项？」，先章后时间点各一段、各有小标题和自己的「会受影响：」；这一趟里不问的那几条末尾说一句", () => {
    const lines = batchDeleteMessage(work, { chapters: ["c3", "c4"], timeNodes: ["t1", "sf3"], others: 3 }, 1).split("\n");
    expect(lines[0]).toBe("删除这 4 项？");
    expect(lines.indexOf("章（2）")).toBeGreaterThan(0);
    expect(lines.indexOf("时间点和文件夹（2）")).toBeGreaterThan(lines.indexOf("章（2）"));
    expect(lines.filter((line) => line === "会受影响：")).toHaveLength(2);
    expect(lines[lines.length - 1]).toBe("另外 3 条的后果写在各自的卡上，这里不再列出。");
  });

  it("已经不在书里的时间点不列、不算", () => {
    const text = batchDeleteMessage(work, { chapters: [], timeNodes: ["t1", "gone"], others: 0 }, 0);
    expect(text.split("\n")[0]).toBe("删除这 1 个时间点？");
  });
});

describe("chapterBatchThreads：逐章问单章那个口子、加起来", () => {
  const stub = (threads: Record<string, number | "fail">) => {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const id = /\/chapters\/([^/]+)\/delete-impact$/.exec(url)?.[1] ?? "";
        asked.push(id);
        const value = threads[id];
        if (value === "fail" || value === undefined) return new Response("{}", { status: 500 });
        return new Response(JSON.stringify({ textRefs: 9, planNodes: 9, beats: 9, threads: value }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    return asked;
  };

  it("每一章问一次，协作脉络数加起来", async () => {
    const asked = stub({ c3: 2, c4: 1, c5: 0 });
    expect(await chapterBatchThreads(["c3", "c4", "c5"])).toBe(3);
    expect([...asked].sort()).toEqual(["c3", "c4", "c5"]);
  });

  it("有一章没问回来：回 null（不知道），不当成 0", async () => {
    stub({ c3: 2, c4: "fail" });
    expect(await chapterBatchThreads(["c3", "c4"])).toBeNull();
  });
});
