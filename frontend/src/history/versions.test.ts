import { describe, expect, it } from "vitest";
import type {
  Fetched,
  HistoryRestoreImpact,
  HistoryRestoreResponse,
  HistorySource,
  HistoryVersion,
  WriteFailure,
} from "../api/writes";
import { work as sampleWork } from "../fixture";
import {
  automaticSummary,
  canSave,
  clockLabel,
  groupVersions,
  historyListView,
  HISTORY_TITLE,
  restoreConfirmView,
  restoreOutcomeMessage,
  RESTORE_REASSURANCE,
  saveOutcomeMessage,
  versionTitle,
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

const failure = (kind: string, detail = "detail"): WriteFailure => ({ kind, detail });
const failed = <T,>(kind: string, detail?: string): Fetched<T> => ({
  ok: false,
  failure: failure(kind, detail),
});

describe("groupVersions", () => {
  it("手动的一组和自动的一组分开，谁也不掉进对方那一组", () => {
    const versions = [
      version({ id: "a1", source: "before-apply" }),
      version({ id: "m1", source: "manual", label: "定稿前" }),
      version({ id: "a2", source: "session" }),
      version({ id: "m2", source: "manual", label: "改结局之前" }),
      version({ id: "a3", source: "before-import" }),
      version({ id: "a4", source: "before-restore" }),
    ];

    const groups = groupVersions(versions);

    // 断言是对集合求值的，所以先把集合非空钉住。
    expect(groups.manual.length).toBe(2);
    expect(groups.automatic.length).toBe(4);
    expect(groups.manual.map((one) => one.id).sort()).toEqual(["m1", "m2"]);
    expect(groups.automatic.map((one) => one.id).sort()).toEqual([
      "a1",
      "a2",
      "a3",
      "a4",
    ]);
    expect(groups.manual.every((one) => one.source === "manual")).toBe(true);
    expect(groups.automatic.some((one) => one.source === "manual")).toBe(false);
  });

  it("两组各自新的在前，且不靠后端的 ORDER BY", () => {
    // 故意用最旧的在最前的顺序喂进去：靠上游排序的实现会原样吐回来。
    const versions = [
      version({ id: "m-old", source: "manual", label: "旧", createdAt: at(2026, 8, 1, 9, 0) }),
      version({ id: "m-new", source: "manual", label: "新", createdAt: at(2026, 8, 28, 9, 0) }),
      version({ id: "a-old", source: "session", createdAt: at(2026, 8, 2, 9, 0) }),
      version({ id: "a-new", source: "session", createdAt: at(2026, 8, 27, 9, 0) }),
    ];

    const groups = groupVersions(versions);

    expect(groups.manual.map((one) => one.id)).toEqual(["m-new", "m-old"]);
    expect(groups.automatic.map((one) => one.id)).toEqual(["a-new", "a-old"]);
  });

  it("时间戳读不出来的那一条排到最后，不是最前", () => {
    const versions = [
      version({ id: "broken", source: "manual", label: "坏时间", createdAt: "不是时间" }),
      version({ id: "good", source: "manual", label: "好时间", createdAt: at(2026, 1, 1, 0, 0) }),
    ];

    expect(groupVersions(versions).manual.map((one) => one.id)).toEqual([
      "good",
      "broken",
    ]);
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
      "未命名的一份",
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
  it("还没回来是 loading", () => {
    expect(historyListView(null)).toEqual({ state: "loading" });
  });

  it("history/ 读不出来时说「暂时不可用」，并且明说写入不受影响", () => {
    const view = historyListView(failed<HistoryVersion[]>("http_500", "history index unreadable"));
    expect(view.state).toBe("unavailable");
    if (view.state !== "unavailable") throw new Error("unreachable");
    expect(view.message).toContain(`${HISTORY_TITLE}暂时不可用`);
    // 这一格最贵的不变量：历史面 500 不是卡点，作者照常写字（交接第 7 条）。
    expect(view.message).toContain("写入不受影响");
  });

  it("一份都没有时是 empty，不是 unavailable", () => {
    expect(historyListView({ ok: true, value: [] })).toEqual({ state: "empty" });
  });

  it("有东西时把分组交出来", () => {
    const view = historyListView({
      ok: true,
      value: [version({ id: "m", source: "manual", label: "定稿前" }), version({ id: "a" })],
    });
    expect(view.state).toBe("ready");
    if (view.state !== "ready") throw new Error("unreachable");
    expect(view.groups.manual.map((one) => one.id)).toEqual(["m"]);
    expect(view.groups.automatic.map((one) => one.id)).toEqual(["a"]);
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

  it("能还原时给出「还能再撤销回来」的保证", () => {
    const view = restoreConfirmView(impact(), now);
    if (view.state !== "ready") throw new Error("unreachable");
    expect(view.canRestore).toBe(true);
    expect(view.warning).toBeNull();
    expect(RESTORE_REASSURANCE).toContain("撤销");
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
    expect(view.message).toContain("作品没有变");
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
  const done: Fetched<HistoryRestoreResponse> = {
    ok: true,
    value: { revision: 3, beforeRestoreId: "before-1", packageTitle: "巡夜司" },
  };

  it("成功那句必须告诉作者还能撤销回去", () => {
    const message = restoreOutcomeMessage(done, "今天 14:02");
    expect(message).toContain("今天 14:02");
    expect(message).toContain("可以再撤销回去");
  });

  it("还原时才发现被清理掉了，说清是被清理，且作品没有变", () => {
    const message = restoreOutcomeMessage(failed<HistoryRestoreResponse>("not_found"), "今天 14:02");
    expect(message).toContain("自动清理");
    expect(message).toContain("作品没有变");
  });

  it("快照损坏时明说一个字都没动——后端在替换之前就拦住了", () => {
    const message = restoreOutcomeMessage(
      failed<HistoryRestoreResponse>("invalid_snapshot"),
      "今天 14:02",
    );
    expect(message).toContain("一个字都没动");
  });
});

describe("存一份", () => {
  it("空名字不许存——后端也拒收", () => {
    expect(canSave("")).toBe(false);
    expect(canSave("   ")).toBe(false);
    expect(canSave("改结局之前")).toBe(true);
  });

  it("存成功说出名字，失败说出原因", () => {
    expect(
      saveOutcomeMessage({
        ok: true,
        value: version({ id: "m", source: "manual", label: "改结局之前" }),
      }),
    ).toContain("改结局之前");
    expect(saveOutcomeMessage(failed<HistoryVersion>("unreachable"))).toContain(
      "连不上本机服务",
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
describe("防混（design 6）", () => {
  const now = new Date(2026, 7, 28, 20, 0);

  /** 这个模块能对作者说出来的每一句话。 */
  const everySentence = (): string[] => {
    const versions: HistoryVersion[] = [
      version({ id: "m1", source: "manual", label: "改结局之前" }),
      version({ id: "m2", source: "manual", label: "" }),
      version({ id: "a1", source: "before-apply" }),
      version({ id: "a2", source: "before-import" }),
      version({ id: "a3", source: "before-restore" }),
      version({ id: "a4", source: "session", createdAt: at(2025, 12, 3, 9, 31) }),
      version({ id: "a5", source: "session", createdAt: "不是时间" }),
    ];
    const listStates = [
      historyListView(null),
      historyListView({ ok: true, value: [] }),
      historyListView({ ok: true, value: versions }),
      historyListView(failed<HistoryVersion[]>("http_500", "history index unreadable")),
      historyListView(failed<HistoryVersion[]>("unreachable")),
    ];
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

    return [
      HISTORY_TITLE,
      RESTORE_REASSURANCE,
      automaticSummary(versions.length),
      ...versions.map(versionTitle),
      ...versions.map((one) => clockLabel(one.createdAt, now)),
      ...listStates.flatMap((view) =>
        view.state === "unavailable" ? [view.message] : [],
      ),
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
      restoreOutcomeMessage(
        { ok: true, value: { revision: 1, beforeRestoreId: "b", packageTitle: "巡夜司" } },
        "今天 14:02",
      ),
      restoreOutcomeMessage(failed<HistoryRestoreResponse>("not_found"), "今天 14:02"),
      restoreOutcomeMessage(failed<HistoryRestoreResponse>("invalid_snapshot"), "今天 14:02"),
    ].filter((sentence) => sentence !== "");
  };

  it("第 4 条：不许单独用「版本」二字，只能是「历史版本」", () => {
    const sentences = everySentence();
    expect(sentences.length).toBeGreaterThan(20);
    const bare = sentences.filter((sentence) =>
      sentence.split(HISTORY_TITLE).join("").includes("版本"),
    );
    expect(bare).toEqual([]);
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
