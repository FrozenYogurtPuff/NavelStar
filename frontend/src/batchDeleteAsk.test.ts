import { describe, expect, it } from "vitest";
import type { BatchDeletionImpact } from "./api/writes";
import { batchDeleteMessage, chapterBatchNames, timeBatchNames } from "./batchDeleteAsk";
import { emptyWork, work } from "./fixture";
import { TIME_DELETE_KEEPS } from "./timeDelete";
import type { Work } from "./types";

/*
 * 「全部应用」里一次删好几章 / 好几个时间点只问一次（BATCHDELETE 第 0 步）那一个框里的字和数。数读后端的批量影响面（第 3 步，`POST /deletions/impact`，
 * 后端去重）：这里给一份回包，问框里印的就是它、名字照屏幕上那一份书列；~~第 0 步按这一份书去重数（`chapterBatchCounts`）、协作脉络逐章问加起来
 * （`chapterBatchThreads`）~~。真后端去重的数和框对得上在 e2e `batch-delete-ask.spec.ts`。
 */

/** 后端回包：章那一段、时间点那一段（给了才有）、批里已经不在的。 */
const impactOf = (
  chapter: Record<string, number> | null,
  timePoint: Record<string, number> | null = null,
  missing: BatchDeletionImpact["missing"] = [],
): BatchDeletionImpact => ({
  sections: [
    ...(chapter === null ? [] : [{ kind: "chapter" as const, count: 2, impact: chapter }]),
    ...(timePoint === null ? [] : [{ kind: "timePoint" as const, count: 2, impact: timePoint }]),
  ],
  missing,
});
const TIME_ZERO = { isGroup: 0, points: 0, folders: 0, planNodes: 0, textRefs: 0, chapters: 0, snapshots: 0, valueCards: 0, values: 0, bounds: 0 };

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

describe("batchDeleteMessage：那一个框（数读后端的批量影响面）", () => {
  it("只删章：标题、删了哪几章、「会受影响：」下面四行（后端那一份的数）、收尾一句", () => {
    expect(
      batchDeleteMessage(work, { chapters: ["c3", "c4"], timeNodes: [], others: 0 }, impactOf({ textRefs: 4, planNodes: 4, beats: 3, threads: 2 })),
    ).toBe(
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

  it("印的是后端那一份，不是屏幕上那一份书数出来的（屏幕上 c3、c4 去重是 4 处、3 个节拍，后端说 7 处、9 个就印 7、9）", () => {
    const text = batchDeleteMessage(work, { chapters: ["c3", "c4"], timeNodes: [], others: 0 }, impactOf({ textRefs: 7, planNodes: 5, beats: 9, threads: 0 }));
    expect(text).toContain("  7 处对应正文会消失");
    expect(text).toContain("  5 条计划安排会少掉它们的对应处");
    expect(text).toContain("  9 个节拍会跟着删掉");
  });

  it("数是 0 的那一行照样印", () => {
    const text = batchDeleteMessage(work, { chapters: ["c7", "c8"], timeNodes: [], others: 0 }, impactOf({ textRefs: 0, planNodes: 0, beats: 0, threads: 0 }));
    expect(text).toContain("  0 个节拍会跟着删掉");
    expect(text).toContain("  0 条协作脉络会失去它钉着的章");
  });

  it("影响面没读回来：「会受影响：」下面明说这次没能算出来，一个数都不印（不当成 0）", () => {
    const text = batchDeleteMessage(work, { chapters: ["c3", "c4"], timeNodes: ["t1"], others: 0 }, null);
    expect(text).toContain("  会少掉几处对应正文、几条计划安排、几个节拍，有几条协作脉络会失去它钉着的章，这次没能算出来");
    expect(text).toContain("会受多少影响，这次没能算出来");
    expect(text).not.toMatch(/ 0 (处|条|个|张)/);
  });

  it("只删时间点：标题说几个时间点；六句照后端时间点那一段的数说「这几刻」", () => {
    const text = batchDeleteMessage(
      work,
      { chapters: [], timeNodes: ["sf3", "t4"], others: 0 },
      impactOf(null, { ...TIME_ZERO, isGroup: 1, points: 3, planNodes: 2, textRefs: 1, chapters: 1, snapshots: 4, valueCards: 2, values: 5, bounds: 1 }),
    );
    expect(text.split("\n")[0]).toBe("删除这 2 项？");
    for (const line of [
      "  2 个计划节点的对应时间会被清空",
      "  1 处对应正文的对应时间会被清空",
      "  1 个章节钉住的时间点会被清空",
      "  4 张设定/关系卡在这几刻的快照会被删除",
      "  2 张设定/关系卡在这几刻写的 5 格字段值会被删除",
      "  1 张设定/关系卡的登场或退场时间会被清空（之后它就当作从头就在 / 一直都在）",
    ])
      expect(text).toContain(line);
    expect(text.endsWith(TIME_DELETE_KEEPS)).toBe(true);
    expect(batchDeleteMessage(work, { chapters: [], timeNodes: ["t1", "t2"], others: 0 }, impactOf(null, TIME_ZERO)).split("\n")[0]).toBe("删除这 2 个时间点？");
  });

  it("混着两类：标题「删除这 N 项？」，先章后时间点各一段、各有小标题和自己的「会受影响：」；这一趟里不问的那几条末尾说一句", () => {
    const lines = batchDeleteMessage(
      work,
      { chapters: ["c3", "c4"], timeNodes: ["t1", "sf3"], others: 3 },
      impactOf({ textRefs: 4, planNodes: 4, beats: 3, threads: 1 }, TIME_ZERO),
    ).split("\n");
    expect(lines[0]).toBe("删除这 4 项？");
    expect(lines.indexOf("章（2）")).toBeGreaterThan(0);
    expect(lines.indexOf("时间点和文件夹（2）")).toBeGreaterThan(lines.indexOf("章（2）"));
    expect(lines.filter((line) => line === "会受影响：")).toHaveLength(2);
    expect(lines[lines.length - 1]).toBe("另外 3 条的后果写在各自的卡上，这里不再列出。");
  });

  it("批里有已经不在的（后端 missing）：说一声几项不在了、数不算它们", () => {
    const text = batchDeleteMessage(
      work,
      { chapters: ["c3", "c4"], timeNodes: [], others: 0 },
      impactOf({ textRefs: 2, planNodes: 2, beats: 1, threads: 0 }, null, [{ kind: "chapter", id: "c4" }]),
    );
    expect(text).toContain("其中 1 项已经不在了，上面的数不算它们。");
  });

  it("已经不在书里的时间点不列、不算", () => {
    const text = batchDeleteMessage(work, { chapters: [], timeNodes: ["t1", "gone"], others: 0 }, impactOf(null, TIME_ZERO));
    expect(text.split("\n")[0]).toBe("删除这 1 个时间点？");
  });
});
