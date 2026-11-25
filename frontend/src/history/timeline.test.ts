import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteBatchWithUndo, deleteWithUndo, deleteWithUndoAsync, dropDeleteUndo, latestDelete, noteRestoredElsewhere, onRestoredElsewhere, resetDeleteUndo } from "./deleteUndo";
import {
  batchRestoreHint,
  batchRestoredLine,
  carriedLine,
  deletedLine,
  deletionByLine,
  deletionMatches,
  deletionTitle,
  dependenciesOf,
  fetchDeletions,
  isBatchDeletion,
  mergeTimeline,
  sectionCountLine,
  type TimelineDeletion,
} from "./timeline";

/**
 * 单 31 第一步（合同 `contracts/history-timeline.json`）前端那几样不画屏幕的：时间线上删除那一条怎么读、怎么说、怎么和存档并成一条线；删完当场撤回那一叠。
 * 真后端那一侧（删了拿回、⌘Z、关系卡要先拿回那张卡、刚打的字先冲掉）在 e2e。
 */

const deletion = (extra: Partial<TimelineDeletion> = {}): TimelineDeletion => ({
  type: "deletion",
  at: "2026-11-11T10:00:00Z",
  tombstoneId: "t1",
  kind: "chapterRemove",
  title: "青绫纸",
  carried: [],
  by: "author",
  proposal: null,
  restorable: true,
  why: null,
  restoredAt: null,
  dependsOn: [],
  ...extra,
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetDeleteUndo();
});

describe("时间线上的删除条目", () => {
  it("读：只收删除那一种、形状对的；响应不对说一句", async () => {
    const snapshot = { type: "snapshot", at: "2026-11-11T09:00:00Z", version: {} };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ entries: [snapshot, deletion(), { type: "deletion" }], nextBefore: null }), { status: 200, headers: { "content-type": "application/json" } })));
    const got = await fetchDeletions();
    expect(got.ok && got.value.entries.map((one) => one.tombstoneId)).toEqual(["t1"]);
    expect(got.ok && got.value.nextBefore).toBeNull();
    const url = String((fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0]);
    expect(url).toContain("/history/timeline?show=deleted");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } })));
    const bad = await fetchDeletions();
    expect(bad.ok).toBe(false);
    // 合同里 `nextBefore` 一定在（字串或 null）；缺了就是形状不对，不当成「没有更早的了」。
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ entries: [] }), { status: 200, headers: { "content-type": "application/json" } })));
    expect((await fetchDeletions()).ok).toBe(false);
  });

  it("往下接着取、按名字搜：before 原样带回、q 去掉两头空格才带，空词不带（EXP-BATCH45 第 2 条）", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        urls.push(String(input));
        return new Response(JSON.stringify({ entries: [deletion()], nextBefore: "cur sor/2" }), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    const page = await fetchDeletions({ q: "  青绫 ", before: "cur sor/1" });
    expect(page.ok && page.value.nextBefore).toBe("cur sor/2");
    await fetchDeletions({ q: "   " });
    const params = urls.map((url) => new URL(url, "http://test").searchParams);
    expect([params[0].get("show"), params[0].get("limit"), params[0].get("q"), params[0].get("before")]).toEqual(["deleted", "500", "青绫", "cur sor/1"]);
    expect([params[1].has("q"), params[1].has("before")]).toEqual([false, false]);
  });

  it("名字、连带删掉的、谁删的；认不出的种类不编", () => {
    expect(deletionTitle(deletion())).toBe("章「青绫纸」");
    expect(deletionTitle(deletion({ kind: "somethingNew", title: "X" }))).toBe("内容「X」");
    expect(carriedLine([])).toBeNull();
    expect(carriedLine([{ kind: "beat", count: 3, names: ["夜试", "名册"] }, { kind: "textRef", count: 1, names: [] }])).toBe(
      "连带删除：3 个节拍（夜试、名册 等）、1 处对应正文",
    );
    expect(deletionByLine(deletion())).toBe("你删除的");
    expect(deletionByLine(deletion({ by: "proposal", proposal: { itemId: "i1", threadId: "th", threadTitle: "第一章收紧" } }))).toBe(
      "AI 提议、你采纳（对话「第一章收紧」）",
    );
    expect(deletionByLine(deletion({ by: "proposal", proposal: { itemId: "i1", threadId: null, threadTitle: null } }))).toBe("AI 提议、你采纳");
  });

  it("按名字搜：删了什么、连带删掉的名字", () => {
    const entry = deletion({ carried: [{ kind: "beat", count: 1, names: ["夜试"] }] });
    expect(deletionMatches(entry, "青绫")).toBe(true);
    expect(deletionMatches(entry, "夜试")).toBe(true);
    expect(deletionMatches(entry, "沈砚")).toBe(false);
    expect(deletionMatches(entry, "  ")).toBe(true);
  });

  it("一批那一条自己删的（`deleted`，单 order-batch-own-vs-carried）：「删除：3 章（…）」，量词同标题那一句；单个删除没有这一行", () => {
    expect(deletedLine(null)).toBeNull();
    expect(deletedLine(undefined)).toBeNull();
    expect(deletedLine([])).toBeNull();
    expect(deletedLine([{ kind: "chapter", count: 3, names: ["青绫纸", "南市", "火班"] }])).toBe("删除：3 章（青绫纸、南市、火班）");
    expect(
      deletedLine([
        { kind: "storyLine", count: 1, names: ["北衙旧案"] },
        { kind: "planNode", count: 2, names: ["沈砚入巡夜司"] },
        { kind: "chapter", count: 108, names: ["入司", "名册", "青绫纸", "南市", "火班"] },
        { kind: "timePoint", count: 1, names: ["三年前"] },
        { kind: "relation", count: 1, names: [] },
        { kind: "concept", count: 2, names: ["沈砚", "程录事"] },
        { kind: "material", count: 1, names: ["旧档摘抄"] },
      ]),
    ).toBe(
      "删除：1 条故事线（北衙旧案）、2 个计划节点（沈砚入巡夜司 等）、108 章（入司、名册、青绫纸、南市、火班 等）、1 个时间点（三年前）、1 张关系卡、" +
        "2 张设定卡（沈砚、程录事）、1 份参考资料（旧档摘抄）",
    );
    // 认不出的种类照连带那一行的叫法，不编量词。
    expect(deletedLine([{ kind: "somethingNew", count: 2, names: [] }])).toBe("删除：2 个somethingNew");
  });

  /*
    单 COPYSET（作者 11-25「都做」）：两行同一张量词表。~~连带那一行一律「N 个X」~~（「3 个章」「2 个设定卡」「4 个对应正文」，删章确认框却写「4 处对应正文会消失」）。
    每一类一条：后端 `batch_delete.NOUN` 那七类 + 连带那几类；表里没有的照抄后端那个词、量词用「个」。
  */
  const EVERY_KIND: ReadonlyArray<readonly [kind: string, said: string]> = [
    ["chapter", "2 章"],
    ["storyLine", "2 条故事线"],
    ["planNode", "2 个计划节点"],
    ["timePoint", "2 个时间点"],
    ["relation", "2 张关系卡"],
    ["concept", "2 张设定卡"],
    ["material", "2 份参考资料"],
    ["beat", "2 个节拍"],
    ["textRef", "2 处对应正文"],
    ["note", "2 条笔记"],
    ["noteFolder", "2 个笔记文件夹"],
    ["fieldValue", "2 个字段值"],
    ["snapshot", "2 个设定卡版本"],
    ["somethingNew", "2 个somethingNew"],
  ];

  it.each(EVERY_KIND)("「删除：」「连带删除：」两行同一个量词：%s →「%s」", (kind, said) => {
    const one = [{ kind, count: 2, names: [] }];
    expect(deletedLine(one)).toBe(`删除：${said}`);
    expect(carriedLine(one)).toBe(`连带删除：${said}`);
  });

  it("两行里不再出现「N 个章」「N 个设定卡」「N 个对应正文」", () => {
    const all = EVERY_KIND.map(([kind]) => ({ kind, count: 3, names: [] }));
    for (const line of [deletedLine(all), carriedLine(all)]) {
      // 「设定卡版本」那一类是「个」，不算（它是另一样东西）。
      expect(line).not.toMatch(/\d+ 个(章|设定卡(?!版本)|对应正文)/);
      expect(line).toContain("3 章");
      expect(line).toContain("3 张设定卡");
      expect(line).toContain("3 处对应正文");
    }
  });

  it("按名字搜：一批那一条自己删的名字（在 `deleted` 里、标题只是「3 章」）也认", () => {
    const batch = deletion({ kind: "batch", title: "3 章", batchId: "b-1", deleted: [{ kind: "chapter", count: 3, names: ["青绫纸", "南市", "火班"] }] });
    expect(deletionMatches(batch, "南市")).toBe(true);
    expect(deletionMatches(batch, "入司")).toBe(false);
  });

  it("和存档并成一条线：新的在前、按日期切段，段上的数分开说", () => {
    const now = new Date("2026-11-11T12:00:00Z");
    const versions = [{ id: "v1", createdAt: "2026-11-11T11:00:00Z" }, { id: "v0", createdAt: "2026-11-10T08:00:00Z" }];
    const sections = mergeTimeline(versions, [deletion({ at: "2026-11-11T10:30:00Z" }), deletion({ tombstoneId: "t0", at: "2026-11-09T08:00:00Z" })], now);
    expect(sections.map((one) => one.items.map((item) => (item.type === "version" ? item.row.id : item.entry.tombstoneId)))).toEqual([["v1", "t1"], ["v0"], ["t0"]]);
    expect(sectionCountLine(sections[0].items)).toBe("1 个版本 · 1 次删除");
    expect(sectionCountLine(sections[2].items)).toBe("1 次删除");
  });

  it("依赖（dependsOn，CONTROL 11-11）：形状对的才认；没有这一格是空", () => {
    const dep = { tombstoneId: "t-k1", kind: "conceptRemove", title: "沈砚", restorable: true };
    expect(dependenciesOf({ dependsOn: [dep, { tombstoneId: 1 }] })).toEqual([dep]);
    expect(dependenciesOf(deletion({ kind: "relationRemove", restorable: false, dependsOn: [dep] }))).toEqual([dep]);
    expect(dependenciesOf(deletion())).toEqual([]);
  });

  it("删除条目不过期：三十天以前的照样在线上（前端一条都不按日子筛）", () => {
    const now = new Date("2026-11-11T12:00:00Z");
    const old = deletion({ at: "2026-09-01T08:00:00Z" });
    expect(mergeTimeline([], [old], now).flatMap((one) => one.items)).toHaveLength(1);
  });
});

describe("删完当场撤回那一叠（deleteUndo）", () => {
  it("删成了才记、带墓碑删；墓碑 id 落定时交回到那一笔上；取消了不记", async () => {
    let hand: ((id: string | null) => void) | undefined;
    expect(
      deleteWithUndo("青绫纸", (option) => {
        expect(option.tombstone).toBe(true);
        hand = option.onTombstone;
        return true;
      }),
    ).toBe(true);
    const entry = latestDelete();
    expect(entry?.label).toBe("青绫纸");
    expect(entry?.tombstone.id).toBeUndefined();
    hand?.("tomb-1");
    expect(latestDelete()?.tombstone.id).toBe("tomb-1");
    expect(deleteWithUndo("不删", () => false)).toBe(false);
    expect(await deleteWithUndoAsync("也不删", async () => false)).toBe(false);
    expect(latestDelete()).toBe(entry);
  });

  it("一叠：后删的先撤；撤掉一笔露出下面那一笔；清空", async () => {
    deleteWithUndo("一", () => true);
    expect(await deleteWithUndoAsync("二", async () => true)).toBe(true);
    const second = latestDelete();
    expect(second?.label).toBe("二");
    dropDeleteUndo(second!);
    expect(latestDelete()?.label).toBe("一");
    resetDeleteUndo();
    expect(latestDelete()).toBeNull();
  });
});

describe("一批删除那一条（BATCHDELETE 4b，CONTROL 11-24：历史页整批拿回）", () => {
  afterEach(() => resetDeleteUndo());

  it("作者多选删的一批（带批号）：名字照后端那一句数印，不套「内容「…」」；认得出是一批；按钮旁那一句、成了那一句说数", () => {
    const batch = deletion({ kind: "batch", title: "3 章", batchId: "b-1" });
    expect(deletionTitle(batch)).toBe("3 章");
    expect(isBatchDeletion(batch)).toBe(true);
    expect(batchRestoreHint(batch.title)).toBe("这一批删的 3 章一起回来");
    expect(batchRestoredLine(batch.title)).toBe("已撤回删除 3 章。");
  });

  it("单个删除、AI 提议采纳删的（「全部应用」那一路批号不在墓碑上，`batchId` 是 null）：不算一批", () => {
    expect(isBatchDeletion(deletion())).toBe(false);
    expect(isBatchDeletion(deletion({ batchId: null }))).toBe(false);
    expect(isBatchDeletion(deletion({ by: "proposal", proposal: { itemId: "i1", threadId: "t", threadTitle: "第 1 轮" }, batchId: null }))).toBe(false);
  });

  it("别处拿回了：底下那一叠里同一笔（单个按墓碑 id、一批按批号）放下，别的不动；听的人收到那个 id", async () => {
    const heard: string[] = [];
    const stop = onRestoredElsewhere((id) => heard.push(id));
    deleteWithUndo("青绫纸", (option) => {
      option.onTombstone?.("tomb-1");
      return true;
    });
    expect(await deleteBatchWithUndo("3 章", async () => "batch-1")).toBe(true);
    noteRestoredElsewhere("batch-1");
    expect(latestDelete()?.label).toBe("青绫纸");
    noteRestoredElsewhere("tomb-1");
    expect(latestDelete()).toBeNull();
    stop();
    noteRestoredElsewhere("again");
    expect(heard).toEqual(["batch-1", "tomb-1"]);
  });
});
