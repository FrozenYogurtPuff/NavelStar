import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  ChapterTakeBackResponse,
  Fetched,
  HistoryChangeDetail,
  HistoryComparison,
  HistoryCurrent,
  HistoryKind,
  HistoryRestoreImpact,
  HistoryRestoreResponse,
  HistorySource,
  HistorySummary,
  HistoryVersion,
  WriteFailure,
} from "../api/writes";
import { work as sampleWork } from "../fixture";
import {
  chapterRestoreConfirmView,
  chapterTakeBackOutcomeMessage,
  chapterTakeBackView,
} from "./chapterVersions";
import {
  changeBlocks,
  currentSummaryLine,
  ENTRY_UNCHANGED,
  fieldViews,
  gapText,
  KIND_WORD,
  NO_CHANGES,
  NO_CHANGES_TO_RESTORE,
  SECTION_TITLE,
  sectionStatusSentence,
  summaryLine,
} from "./historyChanges";
import {
  canSave,
  clockLabel,
  dayHeading,
  defaultSaveLabel,
  fullClock,
  historyListView,
  historyTimeline,
  HISTORY_TITLE,
  isKnownSource,
  isManual,
  KNOWN_SOURCES,
  restoreConfirmView,
  restoreOutcomeMessage,
  RESTORE_REASSURANCE,
  RETENTION_NOTE,
  rowClock,
  saveOutcomeMessage,
  SOURCE_TAG,
  sourceTag,
  versionTitle,
  type HistoryRow,
} from "./versions";

/**
 * 判断层的测试。每一条都要能红——写完挑了三条把被守的行为改坏跑过一遍，见
 * `research/w4-fe-mutation-log.md`。
 */

/** 本机时区的某一刻，写成后端那种带 `Z` 的 UTC。 */
const at = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): string => new Date(year, month - 1, day, hour, minute).toISOString();

/**
 * `packageTitle` 一律喂成**真的时间点名**。
 *
 * 这是防混第 5 条唯一抓得住的回归形状：`label` 是作者自己打的字（他把一份存成
 * 「结案前夜」是他的自由，界面照原样显示不算违规），而 `packageTitle` 是**系统填进去
 * 的**，它一旦被透传到界面上，列表里就出现了一个不该出现的名字。喂成「巡夜司」的话，
 * 把 `versionTitle` 换成 `(v) => v.packageTitle` 这种很自然的回归**检查不出来**。
 */
const version = (over: Partial<HistoryVersion> & { id: string }): HistoryVersion => ({
  createdAt: at(2026, 8, 28, 14, 2),
  label: "",
  packageTitle: "青绫抵司",
  source: "session",
  ...over,
});

/** 一份的摘要（后端 H1）：`chapters` 是它相比上一份改过的那几章（「本章」筛选看的就是这一格）。 */
const summary = (chapters: string[] = [], status: HistorySummary["status"] = "ok"): HistorySummary => ({
  status,
  baseId: status === "first" ? null : "below",
  counts: chapters.length === 0 ? [] : [{ kind: "chapter", added: 0, deleted: 0, changed: chapters.length }],
  plus: chapters.length,
  minus: 0,
  chapterIds: chapters,
});

/** 列表里的一行：一份 + 它的摘要（`null` = 刚存下、摘要还没读回来）。 */
const row = (
  over: Partial<HistoryVersion> & { id: string },
  rowSummary: HistorySummary | null = summary(),
): HistoryRow => ({ ...version(over), summary: rowSummary });

const failure = (kind: string, detail = "detail"): WriteFailure => ({ kind, detail });
const failed = <T,>(kind: string, detail?: string): Fetched<T> => ({
  ok: false,
  failure: failure(kind, detail),
});

/**
 * 「本章」那一档（H2b）。**这一组从前守的是「本章历史」那具抽屉的分组**（`groupVersions`：手动的在上、自动的在下、各自新的
 * 在前、坏时间沉底）；抽屉拆了、分组函数跟着删了，它守的三件事改写成新面板上的「本章」筛选：只留改过这一章的那几份、照样
 * 按时间不分组、坏时间照样沉底。
 */
describe("historyTimeline · 本章那一档", () => {
  const now = new Date(2026, 8, 30, 20, 0);
  const ids = (sections: { rows: { id: string }[] }[]) => sections.flatMap((section) => section.rows.map((one) => one.id));

  it("只留摘要里改过这一章的那几份；比不出来的（最早那一份、下面那一份不在了、刚存还没读回摘要）一份都不算改过", () => {
    const versions = [
      row({ id: "a1", source: "before-apply", createdAt: at(2026, 9, 30, 10, 0) }, summary(["c3"])),
      row({ id: "m1", source: "manual", label: "定稿前", createdAt: at(2026, 9, 30, 9, 0) }, summary(["c1", "c3"])),
      row({ id: "a2", source: "session", createdAt: at(2026, 9, 30, 8, 0) }, summary(["c1"])),
      row({ id: "m2", source: "manual", label: "别的章", createdAt: at(2026, 9, 29, 9, 0) }, summary([])),
      row({ id: "gone", createdAt: at(2026, 9, 29, 8, 0) }, summary([], "base-missing")),
      row({ id: "fresh", source: "manual", label: "刚存的", createdAt: at(2026, 9, 30, 11, 0) }, null),
      row({ id: "oldest", createdAt: at(2026, 9, 28, 8, 0) }, summary([], "first")),
    ];

    const kept = ids(historyTimeline(versions, now, "chapter", "c3"));
    // 集合先钉住：确实挑出了东西，也确实筛掉了东西。
    expect(kept).toEqual(["a1", "m1"]);
    expect(ids(historyTimeline(versions, now, "all"))).toHaveLength(7);
    expect(ids(historyTimeline(versions, now, "chapter", "c1"))).toEqual(["m1", "a2"]);
    // 没有这一章（书里一章都没有）时一份都不留，而不是退回「全部」。
    expect(ids(historyTimeline(versions, now, "chapter", null))).toEqual([]);
  });

  it("这一档照样不按来源分组、新的在前，而且不靠后端的 ORDER BY", () => {
    // 故意用最旧的在最前的顺序喂进去：靠上游排序的实现会原样吐回来；分组的实现会把手动的排上去。
    const versions = [
      row({ id: "m-old", source: "manual", label: "旧", createdAt: at(2026, 9, 1, 9, 0) }, summary(["c3"])),
      row({ id: "a-mid", source: "session", createdAt: at(2026, 9, 2, 9, 0) }, summary(["c3"])),
      row({ id: "m-new", source: "manual", label: "新", createdAt: at(2026, 9, 28, 9, 0) }, summary(["c3"])),
      row({ id: "a-new", source: "before-apply", createdAt: at(2026, 9, 29, 9, 0) }, summary(["c3"])),
    ];

    expect(ids(historyTimeline(versions, now, "chapter", "c3"))).toEqual(["a-new", "m-new", "a-mid", "m-old"]);
  });

  it("时间戳读不出来的那一份排到最后，不是最前", () => {
    const versions = [
      row({ id: "broken", source: "manual", label: "坏时间", createdAt: "不是时间" }, summary(["c3"])),
      row({ id: "good", source: "manual", label: "好时间", createdAt: at(2026, 1, 1, 0, 0) }, summary(["c3"])),
    ];

    expect(ids(historyTimeline(versions, now, "chapter", "c3"))).toEqual(["good", "broken"]);
  });
});

/**
 * 作品级列表的排法（H2a，作者 2026-09-30）：**不按来源分组、不折叠**，整张按时间倒序、按本机日历切段。
 *
 * `now` 一律是固定时钟（2026-09-30 周三 20:00），理由同 `clockLabel`。
 */
describe("historyTimeline", () => {
  const now = new Date(2026, 8, 30, 20, 0);
  const ids = (sections: { rows: { id: string }[] }[]) =>
    sections.map((section) => section.rows.map((row) => row.id));

  it("不按来源分组：一份自动的比手动的新，它就排在手动的上面（同一个日期段里按时间）", () => {
    const versions = [
      version({ id: "m-0900", source: "manual", label: "开工那一版", createdAt: at(2026, 9, 30, 9, 0) }),
      version({ id: "a-1000", source: "before-apply", createdAt: at(2026, 9, 30, 10, 0) }),
      version({ id: "a-0800", source: "session", createdAt: at(2026, 9, 30, 8, 0) }),
      version({ id: "m-1100", source: "manual", label: "改结局之前", createdAt: at(2026, 9, 30, 11, 0) }),
    ];

    const sections = historyTimeline(versions, now, "all");

    // 集合先钉成非空、而且确实全落在同一段里——下面那句「谁在谁上面」才有意义。
    expect(sections.map((section) => section.heading)).toEqual(["今天"]);
    // 分组的实现（手动的在上）会给 ["m-1100", "m-0900", "a-1000", "a-0800"]。
    expect(ids(sections)).toEqual([["m-1100", "a-1000", "m-0900", "a-0800"]]);
  });

  it("按本机日历切段：今天 / 昨天 / 更早各落在对的段，段内新的在前，段与段也是新的在前", () => {
    const versions = [
      version({ id: "earlier", createdAt: at(2026, 9, 27, 21, 14) }),
      version({ id: "today-late", source: "manual", label: "晚上", createdAt: at(2026, 9, 30, 19, 30) }),
      // 00:10 离 now 快 20 个小时，但它在今天：按日历算，不按时长算。
      version({ id: "today-early", createdAt: at(2026, 9, 30, 0, 10) }),
      // 23:50 离 now 不到一天，但它在昨天。
      version({ id: "yesterday", source: "before-restore", createdAt: at(2026, 9, 29, 23, 50) }),
    ];

    const sections = historyTimeline(versions, now, "all");

    expect(sections.map((section) => section.heading)).toEqual(["今天", "昨天", "9月27日 周日"]);
    expect(ids(sections)).toEqual([["today-late", "today-early"], ["yesterday"], ["earlier"]]);
    expect(sections.map((section) => section.key)).toEqual(["2026-09-30", "2026-09-29", "2026-09-27"]);
  });

  it("不靠后端的 ORDER BY：最旧的在最前喂进去，吐出来照样是新的在前", () => {
    const versions = [
      version({ id: "old", createdAt: at(2026, 9, 28, 9, 0) }),
      version({ id: "mid", createdAt: at(2026, 9, 29, 9, 0) }),
      version({ id: "new", createdAt: at(2026, 9, 30, 9, 0) }),
    ];
    expect(ids(historyTimeline(versions, now, "all"))).toEqual([["new"], ["mid"], ["old"]]);
  });

  it("筛选「手动保存」只剩手动的，自动的一份都不进来", () => {
    const versions = [
      version({ id: "a1", source: "session", createdAt: at(2026, 9, 30, 10, 0) }),
      version({ id: "m1", source: "manual", label: "开工那一版", createdAt: at(2026, 9, 30, 9, 0) }),
      version({ id: "a2", source: "before-restore", createdAt: at(2026, 9, 29, 10, 0) }),
      version({ id: "m2", source: "manual", label: "昨晚", createdAt: at(2026, 9, 29, 9, 0) }),
    ];

    const manual = historyTimeline(versions, now, "manual");
    expect(ids(manual)).toEqual([["m1"], ["m2"]]);
    expect(manual.flatMap((section) => section.rows).every((row) => row.source === "manual")).toBe(true);
    // 「全部」那一档四份都在——筛选确实筛掉了东西，不是本来就只有两份。
    expect(historyTimeline(versions, now, "all").flatMap((section) => section.rows)).toHaveLength(4);
  });

  it("读不出时间的排在最后，自成「时间不详」一段，不混进哪一天", () => {
    const versions = [
      version({ id: "broken", source: "manual", label: "坏时间", createdAt: "不是时间" }),
      version({ id: "good", createdAt: at(2026, 9, 30, 9, 0) }),
    ];
    const sections = historyTimeline(versions, now, "all");
    expect(sections.map((section) => section.heading)).toEqual(["今天", "时间不详"]);
    expect(ids(sections)).toEqual([["good"], ["broken"]]);
  });

  it("一份都没有就一段都没有", () => {
    expect(historyTimeline([], now, "all")).toEqual([]);
  });
});

describe("dayHeading", () => {
  const now = new Date(2026, 8, 30, 20, 0);

  it("今天 / 昨天按墙上的日历算", () => {
    expect(dayHeading(at(2026, 9, 30, 0, 1), now)).toBe("今天");
    expect(dayHeading(at(2026, 9, 29, 23, 59), now)).toBe("昨天");
  });

  it("再往前写几月几日、带星期；同一年不写年份", () => {
    expect(dayHeading(at(2026, 9, 27, 9, 0), now)).toBe("9月27日 周日");
    expect(dayHeading(at(2026, 9, 26, 9, 0), now)).toBe("9月26日 周六");
  });

  it("跨年的才写年份", () => {
    expect(dayHeading(at(2025, 12, 3, 9, 31), now)).toBe("2025年12月3日 周三");
  });

  it("读不出时间时说「时间不详」", () => {
    expect(dayHeading("不是时间", now)).toBe("时间不详");
  });
});

describe("rowClock / fullClock", () => {
  it("行上只写时分，补零", () => {
    expect(rowClock(at(2026, 9, 30, 1, 5))).toBe("01:05");
    expect(rowClock("不是时间")).toBe("—");
  });

  it("详情抬头写全：年-月-日 时:分（本机时区）", () => {
    expect(fullClock(at(2026, 9, 30, 1, 20))).toBe("2026-09-30 01:20");
    expect(fullClock("不是时间")).toBe("时间不详");
  });
});

describe("来源小签", () => {
  it("九种来源各有一个词，和应用里别处对作者说的一致", () => {
    // 集合先钉住：九种一种不少（`Record<KnownSource, string>` 是编译期那一道，这一句是运行时那一道）。~~八种~~：单 31 ④ 加了每小时自动保存。
    expect(SOURCE_TAG).toEqual({
      manual: "手动",
      session: "自动",
      "before-apply": "应用前",
      "before-import": "导入前",
      "before-restore": "还原前",
      "before-revert": "撤回前",
      "before-delete": "删除前",
      "before-auto": "全自动模式前",
      hourly: "每小时",
    });
  });

  it("名字后面画那个词；名字本身就是那个词时不画第二遍", () => {
    expect(sourceTag(version({ id: "m", source: "manual", label: "开工那一版" }))).toBe("手动");
    expect(sourceTag(version({ id: "s", source: "session" }))).toBe("自动");
    expect(sourceTag(version({ id: "a", source: "before-apply" }))).toBe("应用前");
    expect(sourceTag(version({ id: "v", source: "before-revert" }))).toBe("撤回前");
    expect(
      sourceTag(version({ id: "d", source: "before-delete", label: "删除文件夹「人物」前" })),
    ).toBe("删除前");
    // 「还原前」「导入前」那两行的名字就是这个词。
    expect(versionTitle(version({ id: "r", source: "before-restore" }))).toBe("还原前");
    expect(sourceTag(version({ id: "r", source: "before-restore" }))).toBeNull();
    expect(sourceTag(version({ id: "i", source: "before-import" }))).toBeNull();
    // 全自动模式开跑前那一份（10-28 跟着模式改名）：行名按来源印、不印存下的标签——改名之前存下的那几份标签还是旧字，屏幕上照样是新名。
    expect(versionTitle(version({ id: "u", source: "before-auto", label: "自动模式开始前" }))).toBe("全自动模式开始前");
    expect(sourceTag(version({ id: "u", source: "before-auto", label: "自动模式开始前" }))).toBe("全自动模式前");
  });

  it("这一版不认识的 source（更新的版本建的种类，退回旧版本后读到）：名字「自动保存」、签「自动」，不印后端那句标签、不抛", () => {
    // 单 be-history-downgrade-safe（CONTROL 11-12）。类型上没有这一种——它只在运行时、从更新的版本建的索引里来。
    const future = version({ id: "f", source: "nightly" as HistorySource, label: "Nightly snapshot" });
    expect(versionTitle(future)).toBe("自动保存");
    expect(sourceTag(future)).toBe("自动");
    expect(isManual(future)).toBe(false);
    // 原型链上的名字也不算认得（`AUTOMATIC_REASON["toString"]` 那种是函数，不是一句话）。
    expect(versionTitle(version({ id: "p", source: "toString" as HistorySource }))).toBe("自动保存");
    expect(sourceTag(version({ id: "p", source: "constructor" as HistorySource }))).toBe("自动");
  });
});

describe("clockLabel", () => {
  const now = new Date(2026, 7, 28, 20, 0);

  it("同一个自然日是「今天」，用的是墙上的钟点", () => {
    expect(clockLabel(at(2026, 8, 28, 14, 2), now)).toBe("今天 14:02");
  });

  it("前一个自然日是「昨天」，哪怕只隔了几个小时", () => {
    // 21:14 距 now 不到 24 小时，但它在昨天。按日历算，不按时长算。
    expect(clockLabel(at(2026, 8, 27, 21, 14), now)).toBe("昨天 21:14");
  });

  it("再往前的写日期，同一年不写年份", () => {
    expect(clockLabel(at(2026, 8, 20, 9, 31), now)).toBe("8月20日 09:31");
  });

  it("跨年的才写年份", () => {
    expect(clockLabel(at(2025, 12, 3, 9, 31), now)).toBe("2025年12月3日 09:31");
  });

  it("时间戳读不出来时说「时间不详」，不是 NaN", () => {
    const label = clockLabel("不是时间", now);
    expect(label).toBe("时间不详");
    expect(label).not.toContain("NaN");
  });
});

describe("versionTitle", () => {
  it("手动的用作者起的名字", () => {
    expect(
      versionTitle(version({ id: "m", source: "manual", label: "改结局之前" })),
    ).toBe("改结局之前");
  });

  it("手动的没名字时不显示空白", () => {
    expect(versionTitle(version({ id: "m", source: "manual", label: "   " }))).toBe(
      "未命名版本",
    );
  });

  it("自动的说清为什么存下来，四种都有话可说", () => {
    const automatic: Exclude<HistorySource, "manual">[] = [
      "before-apply",
      "before-import",
      "before-restore",
      "session",
    ];
    expect(automatic.length).toBe(4);
    const titles = automatic.map((source) => versionTitle(version({ id: source, source })));
    expect(titles).toEqual(["应用变更前", "导入前", "还原前", "当天第一次改动前"]);
  });

  it("应用 / 撤回之前那一份印后端的标签（带着这一次动的是哪几条）；改之前存下的照旧；标签空着才退回来源那一句", () => {
    // 名字是后端按条目 id 查出来拼的（CONTROL 2026-09-30），这边照印，不翻译 source。
    expect(versionTitle(version({ id: "a", source: "before-apply", label: "应用变更前 · 第3章 正文" }))).toBe(
      "应用变更前 · 第3章 正文",
    );
    expect(
      versionTitle(version({ id: "a", source: "before-apply", label: "应用变更前 · 设定卡「青绫纸」等 3 条" })),
    ).toBe("应用变更前 · 设定卡「青绫纸」等 3 条");
    expect(versionTitle(version({ id: "v", source: "before-revert", label: "撤回变更前 · 第3章 正文" }))).toBe(
      "撤回变更前 · 第3章 正文",
    );
    // 改之前存下的：后端写的就是这一句本身（作者三本书的索引里都是），印出来和从前一样。
    expect(versionTitle(version({ id: "a", source: "before-apply", label: "应用变更前" }))).toBe("应用变更前");
    expect(versionTitle(version({ id: "v", source: "before-revert", label: "撤回变更前" }))).toBe("撤回变更前");
    expect(versionTitle(version({ id: "a", source: "before-apply", label: " " }))).toBe("应用变更前");
    expect(versionTitle(version({ id: "v", source: "before-revert", label: "" }))).toBe("撤回变更前");
    // 名字里多了东西，来源小签就回来了（名字不再就是那个词）。
    expect(sourceTag(version({ id: "a", source: "before-apply", label: "应用变更前 · 第3章 正文" }))).toBe("应用前");
  });

  it("措辞会漂的那几种照旧翻译 source、不印标签", () => {
    expect(versionTitle(version({ id: "s", source: "session", label: "会话开始前" }))).toBe("当天第一次改动前");
    expect(versionTitle(version({ id: "i", source: "before-import", label: "导入前 · 别的话" }))).toBe("导入前");
    expect(versionTitle(version({ id: "r", source: "before-restore", label: "还原前 · 别的话" }))).toBe("还原前");
  });

  it("删文件夹之前那一份印后端的标签（带着删的是哪个文件夹）；标签空着才退回「删除文件夹前」", () => {
    expect(
      versionTitle(version({ id: "d", source: "before-delete", label: "删除文件夹「人物」前" })),
    ).toBe("删除文件夹「人物」前");
    expect(versionTitle(version({ id: "d", source: "before-delete", label: " " }))).toBe("删除文件夹前");
  });

  it("一处都不显示列表行上的 packageTitle——那是存快照当时的旧值，会骗人", () => {
    const stale = version({
      id: "m",
      source: "manual",
      label: "改结局之前",
      packageTitle: "南市火后",
    });
    expect(versionTitle(stale)).not.toContain(stale.packageTitle);
  });

  it("packageTitle 是空串是正常的历史数据，不当异常", () => {
    // `package_title` 是后来加的列，此前建的快照这里就是空串（交接第 6 条）。
    const old = version({ id: "m", source: "manual", label: "早年存的", packageTitle: "" });
    expect(versionTitle(old)).toBe("早年存的");
  });
});

describe("historyListView", () => {
  const now = new Date(2026, 7, 28, 20, 0);

  it("还没回来是 loading", () => {
    expect(historyListView(null, now, "all")).toEqual({ state: "loading" });
  });

  it("history/ 读不出来时说「读取历史版本失败」，并且明说不影响写作和保存", () => {
    const view = historyListView(
      failed<HistoryRow[]>("http_500", "history index unreadable"),
      now,
      "all",
    );
    expect(view.state).toBe("unavailable");
    if (view.state !== "unavailable") throw new Error("unreachable");
    expect(view.message).toContain(`读取${HISTORY_TITLE}失败`);
    // 这一格最贵的不变量：历史面 500 不是卡点，作者照常写字（交接第 7 条）。
    expect(view.message).toContain("不影响继续写作和保存");
  });

  it("一份都没有时是 empty，不是 unavailable；两档筛选各说各的", () => {
    expect(historyListView({ ok: true, value: [] }, now, "all")).toEqual({
      state: "empty",
      message: "还没有保存任何版本。",
    });
    // 有自动的、没有手动的：「全部」那一档不空，「手动保存」那一档空。
    const onlyAutomatic = { ok: true as const, value: [row({ id: "a" })] };
    expect(historyListView(onlyAutomatic, now, "all").state).toBe("ready");
    expect(historyListView(onlyAutomatic, now, "manual")).toEqual({
      state: "empty",
      message: "还没有手动保存的版本。",
    });
  });

  /**
   * 原「本章历史」`chapterHistoryView` 守的那一条搬过来：**「一份都没存过」和「存过、可没有一份改过这一章」是两屏**——后者要
   * 让作者知道存档是有的；比不出改了什么的那几份（下面那一份不在了、自己的文件没了、刚存还没读回摘要）挑不出来，数目分开说，
   * 不吞成「没改过」。
   */
  it("「本章」那一档一份都没有：一份没存过、存过但没改过这一章、有几份看不出改了什么——三句话", () => {
    expect(historyListView({ ok: true, value: [] }, now, "chapter", "c3")).toEqual({
      state: "empty",
      message: "还没有保存任何版本。",
    });
    expect(
      historyListView({ ok: true, value: [row({ id: "a" }, summary(["c1"]))] }, now, "chapter", "c3"),
    ).toEqual({ state: "empty", message: "没有修改过这一章的版本。" });
    expect(
      historyListView(
        {
          ok: true,
          value: [
            row({ id: "a" }, summary(["c1"])),
            row({ id: "b" }, summary([], "base-missing")),
            row({ id: "c" }, null),
          ],
        },
        now,
        "chapter",
        "c3",
      ),
    ).toEqual({ state: "empty", message: "没有修改过这一章的版本；另有 2 个版本无法比较修改内容。" });
    expect(
      historyListView(
        { ok: true, value: [row({ id: "b" }, summary([], "missing")), row({ id: "c" }, null)] },
        now,
        "chapter",
        "c3",
      ),
    ).toEqual({ state: "empty", message: "这 2 个版本都无法比较修改内容，找不到修改过这一章的版本。" });
  });

  it("有东西时把日期段交出来，不是来源分组", () => {
    const view = historyListView(
      {
        ok: true,
        value: [
          row({ id: "m", source: "manual", label: "定稿前", createdAt: at(2026, 8, 28, 9, 0) }),
          row({ id: "a", createdAt: at(2026, 8, 28, 10, 0) }),
        ],
      },
      now,
      "all",
    );
    expect(view.state).toBe("ready");
    if (view.state !== "ready") throw new Error("unreachable");
    expect(view.sections.map((section) => section.heading)).toEqual(["今天"]);
    expect(view.sections[0].rows.map((one) => one.id)).toEqual(["a", "m"]);
  });
});

describe("restoreConfirmView", () => {
  const now = new Date(2026, 7, 28, 20, 0);
  const impact = (over: Partial<HistoryRestoreImpact> = {}): Fetched<HistoryRestoreImpact> => ({
    ok: true,
    value: {
      packageTitle: "巡夜司（快照里的真话）",
      createdAt: at(2026, 8, 28, 14, 2),
      integrityOk: true,
      ...over,
    },
  });

  it("作品名与时间只认预检，不认列表行", () => {
    // 交接第 1 条：串包之后列表行上的 packageTitle 是旧值。这个函数收不到列表行，
    // 所以它连骗人的机会都没有——这里钉住的是「显示的确实是预检里那个」。
    const view = restoreConfirmView(impact(), now);
    expect(view.state).toBe("ready");
    if (view.state !== "ready") throw new Error("unreachable");
    expect(view.workTitle).toBe("巡夜司（快照里的真话）");
    expect(view.prompt).toContain("巡夜司（快照里的真话）");
    expect(view.clock).toBe("今天 14:02");
    expect(view.prompt).toContain("今天 14:02");
  });

  it("能还原时给出「之后可以再还原回来」的保证", () => {
    const view = restoreConfirmView(impact(), now);
    if (view.state !== "ready") throw new Error("unreachable");
    expect(view.canRestore).toBe(true);
    expect(view.warning).toBeNull();
    expect(RESTORE_REASSURANCE).toContain("之后可以再还原回来");
  });

  it("integrityOk 为假时不许还原，并说清为什么", () => {
    const view = restoreConfirmView(impact({ integrityOk: false }), now);
    expect(view.state).toBe("ready");
    if (view.state !== "ready") throw new Error("unreachable");
    expect(view.canRestore).toBe(false);
    expect(view.warning).not.toBeNull();
    expect(view.warning ?? "").toContain("损坏");
  });

  it("预检 404 说的是「刚被自动清理掉了」，不是笼统的失败", () => {
    const view = restoreConfirmView(failed<HistoryRestoreImpact>("not_found"), now);
    expect(view.state).toBe("gone");
    if (view.state !== "gone") throw new Error("unreachable");
    expect(view.message).toContain("自动清理");
  });

  it("别的失败不冒充「被清理了」", () => {
    const view = restoreConfirmView(failed<HistoryRestoreImpact>("unreachable"), now);
    expect(view.state).toBe("unavailable");
    if (view.state !== "unavailable") throw new Error("unreachable");
    expect(view.message).not.toContain("自动清理");
    expect(view.message).toContain("作品未改动");
  });

  it("快照里作品名是空串时给个说法，不显示空白", () => {
    const view = restoreConfirmView(impact({ packageTitle: "" }), now);
    if (view.state !== "ready") throw new Error("unreachable");
    expect(view.workTitle).toBe("未命名作品");
  });

  it("还没回来是 loading", () => {
    expect(restoreConfirmView(null, now)).toEqual({ state: "loading" });
  });
});

describe("restoreOutcomeMessage", () => {
  const now = new Date(2026, 8, 30, 20, 0);
  const done: Fetched<HistoryRestoreResponse> = {
    ok: true,
    value: { revision: 3, beforeRestoreId: "before-1", packageTitle: "巡夜司" },
  };
  const restoredTo = version({ id: "m1", source: "manual", label: "开工那一版" });
  const beforeRestore = version({
    id: "before-1",
    source: "before-restore",
    label: "还原前",
    createdAt: at(2026, 9, 30, 1, 22),
  });

  it("成功那句点名还原到哪一份、还原前的样子存在列表里哪一行（名字 · 时分）", () => {
    // 作者 09-30 那句的原样：面板不关，「还原前」那一份就在「当前」下面，这句话要能拿去列表里对上那一行。
    expect(restoreOutcomeMessage(done, restoredTo, beforeRestore, now)).toBe(
      "已还原到「开工那一版」。还原前的内容已保存为版本「还原前 · 01:22」。",
    );
  });

  it("自动的那几份也按行上的名字点名", () => {
    const session = version({ id: "s1", source: "session", label: "会话开始前" });
    expect(restoreOutcomeMessage(done, session, beforeRestore, now)).toContain(
      "已还原到「当天第一次改动前」",
    );
  });

  it("「还原前」那一行没找回来（重读失败）：不点名，照样告诉作者还能再还原回来", () => {
    const message = restoreOutcomeMessage(done, restoredTo, null, now);
    expect(message).toContain("已还原到「开工那一版」");
    expect(message).toContain("可以再还原回来");
    expect(message).not.toContain("「还原前 ·");
  });

  it("面板开着跨过了午夜：「还原前」那一份不在 now 那一天，带上日期，免得指错那一天", () => {
    const afterMidnight = version({
      id: "before-2",
      source: "before-restore",
      createdAt: at(2026, 10, 1, 0, 5),
    });
    expect(restoreOutcomeMessage(done, restoredTo, afterMidnight, now)).toContain(
      "「还原前 · 10月1日 00:05」",
    );
  });

  it("还原时才发现被清理掉了，说清是被清理，且作品未改动", () => {
    const message = restoreOutcomeMessage(
      failed<HistoryRestoreResponse>("not_found"),
      restoredTo,
      null,
      now,
    );
    expect(message).toContain("自动清理");
    expect(message).toContain("作品未改动");
  });

  it("快照损坏时明说作品未改动——后端在替换之前就拦住了", () => {
    const message = restoreOutcomeMessage(
      failed<HistoryRestoreResponse>("invalid_snapshot"),
      restoredTo,
      null,
      now,
    );
    expect(message).toContain("作品未改动");
  });
});

describe("手动保存", () => {
  it("默认名字：「手动保存 · 9月30日 01:20」，本机时钟、补零（拿固定时钟测）", () => {
    expect(defaultSaveLabel(new Date(2026, 8, 30, 1, 20))).toBe("手动保存 · 9月30日 01:20");
    expect(defaultSaveLabel(new Date(2026, 0, 5, 9, 3))).toBe("手动保存 · 1月5日 09:03");
  });

  it("默认名字本身存得下（不是空名）", () => {
    expect(canSave(defaultSaveLabel(new Date(2026, 8, 30, 1, 20)))).toBe(true);
  });

  it("空名字不许存——后端也拒收", () => {
    expect(canSave("")).toBe(false);
    expect(canSave("   ")).toBe(false);
    expect(canSave("改结局之前")).toBe(true);
  });

  it("存成功就一句「已保存。」，失败说出原因", () => {
    expect(
      saveOutcomeMessage({
        ok: true,
        value: version({ id: "m", source: "manual", label: "改结局之前" }),
      }),
    ).toBe("已保存。");
    expect(saveOutcomeMessage(failed<HistoryVersion>("unreachable"))).toContain(
      "无法连接本机服务",
    );
  });
});

/**
 * 防混五条（design 第 6 节）里落在措辞上的那三条，逐条验收。
 *
 * 这一组守的是「历史版本」和设定卡右栏的「版本轴」不会被并排误读。它对**这个模块
 * 能产出的全部人话**求值，所以先把那个集合钉成非空——集合空掉的话下面每一条都会
 * 无条件通过，而这棵树正是被这个形状咬过的。
 */
/**
 * 「改了什么」（`historyChanges.ts`）和「只恢复当前章」（`chapterVersions.ts`）两个模块能说出口的每一句话（H2b）——防混那几条
 * 扫的集合扩到它们。**喂的名字全是中性的**（卡叫「某张卡」、时间点叫「某个时间点」）：这里扫的是模块自己的措辞；设定卡随时间
 * 点变的描述抬头上印的那个时间点名是书里的内容（`fieldViews` 头上写了为什么），不是这边的时钟。
 */
function changeSentences(): string[] {
  const kinds = Object.keys(KIND_WORD) as HistoryKind[];
  const ok = (over: Partial<HistorySummary> = {}): HistorySummary => ({
    status: "ok",
    baseId: "below",
    counts: kinds.map((kind) => ({ kind, added: 1, deleted: 1, changed: 1 })),
    plus: 1240,
    minus: 86,
    chapterIds: ["c1"],
    ...over,
  });
  const fields = [
    // ~~`addressForms`~~（称谓，作者 10-06 删了）；关系多一格 `value`。
    "title", "text", "outline", "timePointId", "color", "range", "body", "description", "type", "value", "aliases",
    "existsFrom", "existsUntil", "snapshots", "aId", "bId", "directed", "useWhen", "enabled", "textRefs", "location", "order",
    // EXP-BATCH3 单 12 · T7：字段值、字段表 / 节点模板、正文模板、适用范围。
    "fieldValues", "fields", "template", "scope", "status",
  ] as const;
  const comparison: HistoryComparison = {
    from: "a",
    to: "b",
    changes: kinds.flatMap((kind) =>
      (["added", "deleted", "changed"] as const).map((changeKind) => ({
        kind,
        id: `${kind}-${changeKind}`,
        name: kind === "note" ? "" : "某一条",
        number: kind === "chapter" || kind === "chapterOutline" ? 3 : null,
        change: changeKind,
        fields: changeKind === "changed" ? [...fields] : [],
        plus: kind === "chapter" ? 3 : null,
        minus: kind === "chapter" ? 1 : null,
      })),
    ),
    counts: [],
    plus: 0,
    minus: 0,
    chapterIds: [],
  };
  const empty = { text: null, ref: null, flag: null, items: null, number: null, range: null, spans: null };
  const detail: HistoryChangeDetail = {
    from: "a",
    to: "b",
    kind: "concept",
    id: "k1",
    name: "某张卡",
    number: null,
    change: "changed",
    fields: fields.map((field) => ({
      field,
      timePointId: field === "snapshots" ? "t1" : null,
      timePointName: field === "snapshots" ? "某个时间点" : null,
      changed: true,
      long: field === "text",
      before: { ...empty },
      after: { ...empty, text: "改后", flag: false, items: [], number: 2 },
      diff: field === "text" ? [{ text: "改后", kind: "added" }] : null,
      plus: field === "text" ? 2 : null,
      minus: field === "text" ? 0 : null,
    })),
  };
  const current = (over: Partial<HistoryCurrent>): Fetched<HistoryCurrent> => ({
    ok: true,
    value: { latestId: "a", identical: false, summary: ok(), ...over },
  });
  return [
    ...Object.values(KIND_WORD),
    ...(["ok", "first", "base-missing", "missing"] as const).map((status) => summaryLine(ok({ status })).text),
    summaryLine(ok({ counts: [] })).text,
    ...[
      currentSummaryLine(current({ identical: true }), "开工那一版"),
      currentSummaryLine(current({}), null),
      currentSummaryLine(current({ latestId: null, summary: ok({ status: "first" }) }), null),
      currentSummaryLine({ ok: false, failure: { kind: "unreachable", detail: "x" } }, null),
    ].map((line) => line?.text ?? ""),
    ...Object.values(SECTION_TITLE),
    ...(["first", "base-missing", "missing"] as const).map(sectionStatusSentence),
    NO_CHANGES,
    NO_CHANGES_TO_RESTORE,
    ENTRY_UNCHANGED,
    gapText(1234),
    ...(["since", "restore"] as const).flatMap((direction) =>
      changeBlocks(comparison, direction).flatMap((block) => [
        block.heading,
        ...block.rows.flatMap((one) => [one.verb ?? "", one.label, one.meta ?? ""]),
      ]),
    ),
    ...fieldViews(detail).flatMap((view) =>
      view.shape === "pair" ? [view.label, view.before ?? "", view.after ?? ""] : [view.label, view.delta ?? ""],
    ),
    ...(
      [
        chapterTakeBackView(null),
        chapterTakeBackView({ ok: false, failure: { kind: "not_found", detail: "x" } }),
        chapterTakeBackView({ ok: false, failure: { kind: "unreachable", detail: "x" } }),
      ] as const
    ).map((view) => ("message" in view ? view.message : "")),
    ...Object.values(chapterRestoreConfirmView("那一份", "现在", "今天 01:20")),
    // 拿回这一章的几种结局（EXP-BATCH4 B2 起后端一趟）：拿回了（点名 / 找不回那一行；有节拍没落位，点名 / 只说个数）、不在了（404）、没拿回、
    // 回包读不懂。~~先存的那一份就没存下 / 写失败~~：一趟做完，分不出是哪一步。
    ...(() => {
      const takenFrom = version({ id: "m1", source: "manual", label: "开工那一版" });
      const before = version({ id: "b1", source: "before-restore", label: "还原前", createdAt: at(2026, 9, 30, 8, 40) });
      const done = (unplacedBeatIds: string[]): Fetched<ChapterTakeBackResponse> => ({
        ok: true,
        value: { revision: 1, beforeRestoreId: "b1", unplacedBeatIds },
      });
      const today = new Date(2026, 8, 30, 9, 0);
      return [
        chapterTakeBackOutcomeMessage(done([]), takenFrom, before, [], today),
        chapterTakeBackOutcomeMessage(done([]), takenFrom, null, [], today),
        chapterTakeBackOutcomeMessage(done(["b9"]), takenFrom, before, ["雨夜"], today),
        chapterTakeBackOutcomeMessage(done(["b8", "b9"]), takenFrom, before, ["雨夜", null], today),
        chapterTakeBackOutcomeMessage(done(["b8", "b9"]), takenFrom, before, ["雨夜", "追兵"], today),
        chapterTakeBackOutcomeMessage(failed<ChapterTakeBackResponse>("not_found"), takenFrom, null, [], today),
        chapterTakeBackOutcomeMessage(failed<ChapterTakeBackResponse>("unreachable"), takenFrom, null, [], today),
        chapterTakeBackOutcomeMessage(failed<ChapterTakeBackResponse>("invalid_response"), takenFrom, null, [], today),
      ];
    })(),
  ];
}

describe("防混（design 6）", () => {
  const now = new Date(2026, 7, 28, 20, 0);

  /** 这个模块能对作者说出来的每一句话。 */
  const everySentence = (): string[] => {
    const versions: HistoryRow[] = [
      row({ id: "m1", source: "manual", label: "改结局之前" }, summary(["c1"])),
      row({ id: "m2", source: "manual", label: "" }, summary([], "base-missing")),
      row({ id: "a1", source: "before-apply" }, summary([], "missing")),
      row({ id: "a2", source: "before-import" }, null),
      row({ id: "a3", source: "before-restore" }),
      row({ id: "a4", source: "session", createdAt: at(2025, 12, 3, 9, 31) }, summary([], "first")),
      row({ id: "a5", source: "session", createdAt: "不是时间" }),
    ];
    const listStates = [
      historyListView(null, now, "all"),
      historyListView({ ok: true, value: [] }, now, "all"),
      historyListView({ ok: true, value: [] }, now, "manual"),
      historyListView({ ok: true, value: versions }, now, "all"),
      historyListView({ ok: true, value: versions }, now, "manual"),
      historyListView({ ok: true, value: versions }, now, "chapter", "c1"),
      historyListView({ ok: true, value: versions }, now, "chapter", "c9"),
      historyListView({ ok: true, value: [versions[1], versions[3]] }, now, "chapter", "c9"),
      historyListView({ ok: true, value: [] }, now, "chapter", "c1"),
      historyListView(failed<HistoryRow[]>("http_500", "history index unreadable"), now, "all"),
      historyListView(failed<HistoryRow[]>("unreachable"), now, "all"),
    ];
    const restoredTo = versions[0];
    const beforeRestore = version({ id: "b", source: "before-restore", createdAt: at(2026, 8, 28, 19, 0) });
    const confirmStates = [
      restoreConfirmView(null, now),
      restoreConfirmView(
        { ok: true, value: { packageTitle: "巡夜司", createdAt: at(2026, 8, 28, 14, 2), integrityOk: true } },
        now,
      ),
      restoreConfirmView(
        { ok: true, value: { packageTitle: "", createdAt: at(2026, 8, 20, 9, 31), integrityOk: false } },
        now,
      ),
      restoreConfirmView(failed<HistoryRestoreImpact>("not_found"), now),
      restoreConfirmView(failed<HistoryRestoreImpact>("invalid_response", "还原预检的响应形状不对。"), now),
    ];

    const restored: Fetched<HistoryRestoreResponse> = {
      ok: true,
      value: { revision: 1, beforeRestoreId: "b", packageTitle: "巡夜司" },
    };

    return [
      HISTORY_TITLE,
      RESTORE_REASSURANCE,
      RETENTION_NOTE,
      defaultSaveLabel(now),
      ...Object.values(SOURCE_TAG),
      ...versions.map(versionTitle),
      ...versions.map((one) => clockLabel(one.createdAt, now)),
      ...versions.map((one) => dayHeading(one.createdAt, now)),
      ...versions.map((one) => rowClock(one.createdAt)),
      ...versions.map((one) => fullClock(one.createdAt)),
      ...listStates.flatMap((view) => {
        if (view.state === "unavailable" || view.state === "empty") return [view.message];
        if (view.state === "ready") return view.sections.map((section) => section.heading);
        return [];
      }),
      ...confirmStates.flatMap((view) => {
        if (view.state === "ready") return [view.prompt, view.workTitle, view.warning ?? ""];
        if (view.state === "gone" || view.state === "unavailable") return [view.message];
        return [];
      }),
      saveOutcomeMessage({
        ok: true,
        value: version({ id: "m1", source: "manual", label: "改结局之前" }),
      }),
      saveOutcomeMessage(failed<HistoryVersion>("unreachable")),
      restoreOutcomeMessage(restored, restoredTo, beforeRestore, now),
      restoreOutcomeMessage(restored, restoredTo, null, now),
      restoreOutcomeMessage(failed<HistoryRestoreResponse>("not_found"), restoredTo, null, now),
      restoreOutcomeMessage(
        failed<HistoryRestoreResponse>("invalid_snapshot"),
        restoredTo,
        null,
        now,
      ),
      ...changeSentences(),
    ].filter((sentence) => sentence !== "");
  };

  /*
    ~~第 4 条：不许单独用「版本」二字，只能是「历史版本」~~——作者 11-12 采纳文案统一叫法（单 copy-pass B 段）：存下来的一份就叫「版本」
    （删除此版本 / 还原到此版本 / 此版本有修改……）。反过来守：「一份 / 这一份 / 存档」那几种老叫法一句都不再出现。
  */
  it("第 4 条（作者 11-12 改）：存下来的一份叫「版本」，「一份 / 这一份 / 存档」不再出现", () => {
    const sentences = everySentence();
    expect(sentences.length).toBeGreaterThan(20);
    expect(sentences.filter((sentence) => /一份|存档/.test(sentence))).toEqual([]);
    expect(sentences.some((sentence) => sentence.split(HISTORY_TITLE).join("").includes("版本"))).toBe(true);
  });

  it("第 5 条：一个时间点名都不许出现——那是版本轴的词汇", () => {
    const timePointNames = sampleWork.timeNodes
      .filter((node) => node.kind === "point")
      .map((node) => node.title);
    // 集合非空是这条断言有意义的前提。
    expect(timePointNames.length).toBeGreaterThan(0);
    expect(timePointNames).toContain("青绫抵司");

    const sentences = everySentence();
    expect(sentences.length).toBeGreaterThan(20);
    const leaked = sentences.filter((sentence) =>
      timePointNames.some((name) => sentence.includes(name)),
    );
    expect(leaked).toEqual([]);
  });

  it("第 2 条：每一条的时间是真实时钟，不是时间点名", () => {
    const versions = [
      version({ id: "a", createdAt: at(2026, 8, 28, 14, 2) }),
      version({ id: "b", createdAt: at(2026, 8, 27, 21, 14) }),
      version({ id: "c", createdAt: at(2026, 8, 20, 9, 31) }),
    ];
    const clocks = versions.map((one) => clockLabel(one.createdAt, now));
    expect(clocks.length).toBe(3);
    // 真实时钟长成什么样：一定带 hh:mm。
    expect(clocks.every((clock) => /\d{2}:\d{2}$/.test(clock))).toBe(true);
    expect(clocks).toEqual(["今天 14:02", "昨天 21:14", "8月20日 09:31"]);
  });
});

describe("KNOWN_SOURCES：这一版认得的种类和后端那张清单一样（be 533c1ee 起回包 source 是 string，编译期那一道没了，CONTROL 11-12 让补回来）", () => {
  it("schema.ts 里 source 那一句说明（后端 `get_args(HistorySource)` 拼的）列的种类 = KNOWN_SOURCES，一种不多一种不少；两张表的键也是这几种", () => {
    // 那一句是后端照它自己的清单拼的（`backend/app.py`：「manual / before-apply / … / hourly；更新的版本写下的别的种类也照样列出来。」），
    // `schema.ts` 跟着后端重新生成（`api:check` 守着）。后端加一种、这里没跟上，这一条红。
    const schema = readFileSync(join(import.meta.dirname, "../api/schema.ts"), "utf8");
    const lists = [...schema.matchAll(/@description ([a-z -/]+)；更新的版本写下的别的种类也照样列出来。/g)].map((match) =>
      match[1].split(" / ").map((one) => one.trim()),
    );
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) expect([...list].sort()).toEqual([...KNOWN_SOURCES].sort());
    expect(Object.keys(SOURCE_TAG).sort()).toEqual([...KNOWN_SOURCES].sort());
  });

  it("isKnownSource 只认清单里的字：nightly、空串、原型链上的 toString / constructor 都不认", () => {
    expect(KNOWN_SOURCES.every((one) => isKnownSource(one))).toBe(true);
    for (const stranger of ["nightly", "", "toString", "constructor", "__proto__", "Manual"]) expect(isKnownSource(stranger)).toBe(false);
  });
});

describe("全书替换留下的那一份叫什么（FINDWRITE 第 5 节）", () => {
  it("后端名字带「全书替换前：」的印那句名字（带旧词新词）、签写「替换前」；旧记录「全书替换前」四个字照旧叫「还原前」", () => {
    const replaced = version({ id: "r", source: "before-restore", label: "全书替换前：「北衙」→「南衙」" });
    expect(versionTitle(replaced)).toBe("全书替换前：「北衙」→「南衙」");
    expect(sourceTag(replaced)).toBe("替换前");
    const old = version({ id: "o", source: "before-restore", label: "全书替换前" });
    expect(versionTitle(old)).toBe("还原前");
    expect(sourceTag(old)).toBeNull();
    // 整本还原、只拿回这一章存的那几份（标签是别的字）照旧。
    expect(versionTitle(version({ id: "t", source: "before-restore", label: "只拿回这一章前" }))).toBe("还原前");
  });
});
