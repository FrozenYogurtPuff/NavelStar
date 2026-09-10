import { describe, expect, it } from "vitest";
import type {
  ChapterHistoryDetail,
  ChapterHistoryEntry,
  Fetched,
  WriteFailure,
  WriteResult,
} from "../api/writes";
import {
  chapterCompareView,
  chapterHistoryView,
  chapterRestoreConfirmView,
  chapterRestoreOutcomeMessage,
  chapterVersionClock,
  chapterVersionState,
} from "./chapterVersions";
import { versionTitle } from "./versions";

/**
 * 「这一章的历史」判断层的测试。
 *
 * 按那一格要回答的三个问题分成三段：**有哪些份 / 差在哪 / 拿回来**。每一条都单独把
 * 被守的那一行改坏跑过一遍确认它会红，红的原文粘在下面各条的注释里。
 *
 * 「不在场」和「读不出来」**各有各的守卫**，一条都不能省：后端在读不出来时把
 * `presence` 也置成 `absent`，两者共用一个断言就等于没有守住其中一个。
 */

/** 本机时区的某一刻，写成后端那种带 `Z` 的 UTC。同 `versions.test.ts`。 */
const at = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): string => new Date(year, month - 1, day, hour, minute).toISOString();

/**
 * 一条列表记录。缺省是**在场、读得出来、有正文**的那一种，各条只改自己要说的那一样。
 *
 * `label` 缺省喂的是后端对 `source: "session"` 真回的那句「会话开始前」——**故意保持
 * 真实数据的样子，而屏幕上要出现的是另一句**「当天第一次改动前」（`AUTOMATIC_REASON`
 * 那张表）。这一处不是随手挑的措辞：只有喂成这一句，「改回去显示后端给的 `label`」那
 * 种很自然的回归才会红。为什么显示的不是 `label`，见 `chapterVersions.ts`「一行叫什
 * 么」那段。
 */
const entry = (
  over: Partial<ChapterHistoryEntry> & { versionId: string },
): ChapterHistoryEntry => ({
  createdAt: at(2026, 9, 9, 14, 2),
  label: "会话开始前",
  source: "session",
  presence: "present",
  title: "第一章 青绫抵司",
  length: 635,
  readable: true,
  ...over,
});

const detail = (
  over: Partial<ChapterHistoryDetail> & { versionId: string },
): ChapterHistoryDetail => ({ ...entry(over), text: "从前的样子。", ...over });

const loaded = <T,>(value: T): Fetched<T> => ({ ok: true, value });
const failure = (kind: string, detail = "detail"): WriteFailure => ({ kind, detail });
const failed = <T,>(kind: string, detail?: string): Fetched<T> => ({
  ok: false,
  failure: failure(kind, detail),
});

/** 每一行画出来是什么样，摊平成一句好断言的话。 */
const linesOf = (view: ReturnType<typeof chapterHistoryView>): string[] => {
  if (view.state !== "ready") throw new Error(`不是 ready，是 ${view.state}`);
  return [...view.groups.manual, ...view.groups.automatic].map(
    (row) => `${versionTitle(row)}｜${chapterVersionState(row)}`,
  );
};

// ---------------------------------------------------------------------------
// 问题一：有哪些份
// ---------------------------------------------------------------------------

describe("有哪些份", () => {
  /**
   * 这一格最容易写错的一条。
   *
   * 红过：把 `chapterHistoryView` 的空清单那一支删掉（让它照常走 `ready`），
   * `AssertionError: expected 'ready' to be 'empty' // Object.is equality`。
   */
  it("「一份存档都没有」和「每一份里都没有这一章」不是同一屏", () => {
    const nothingSaved = chapterHistoryView(loaded<ChapterHistoryEntry[]>([]));
    expect(nothingSaved.state).toBe("empty");

    const savedButTooEarly = chapterHistoryView(
      loaded([
        entry({ versionId: "v2", presence: "absent", title: null, length: null }),
        entry({ versionId: "v1", presence: "absent", title: null, length: null }),
      ]),
    );
    // 存档是有的，两行都要照画出来——不能和上面那一屏一样是一片空白。
    expect(savedButTooEarly.state).toBe("ready");
    expect(linesOf(savedButTooEarly)).toHaveLength(2);
    expect(
      savedButTooEarly.state === "ready" ? savedButTooEarly.notice : null,
    ).toBe("这一章在这 2 份存档里都不在场——它们都存在这一章写下之前。");
  });

  /**
   * 红过：把 `chapterVersionState` 的 `presence === "absent"` 那一支删掉，让它落到
   * `${row.length ?? 0} 字`，
   * `AssertionError: expected [ '会话开始前｜0 字' ] to deeply equal [ '会话开始前｜那时还没有这一章' ]`。
   */
  it("那一份里没有这一章时，如实说「那时还没有这一章」，不吞成 0 字", () => {
    const view = chapterHistoryView(
      loaded([
        entry({ versionId: "v1", presence: "absent", title: null, length: null }),
      ]),
    );
    expect(linesOf(view)).toEqual(["当天第一次改动前｜那时还没有这一章"]);
  });

  /**
   * 和上面那一条**分开写**，因为后端在存档读不出来时同时把 `presence` 置成
   * `absent`——两条并成一条的话，把 `readable` 那一支删掉仍然是绿的。
   *
   * 红过：把 `chapterVersionState` 里 `readable` 那一支挪到 `presence` 之后，
   * `AssertionError: expected [ '会话开始前｜那时还没有这一章' ] to deeply equal [ '会话开始前｜这个存档读不出来' ]`。
   */
  it("存档读不出来时说读不出来，不说成「那时还没有这一章」", () => {
    const view = chapterHistoryView(
      loaded([
        entry({
          versionId: "v1",
          readable: false,
          // 后端就是这么回的：读不出来的那一份，`presence` 一并是 absent。
          presence: "absent",
          title: null,
          length: null,
        }),
      ]),
    );
    expect(linesOf(view)).toEqual(["当天第一次改动前｜这个存档读不出来"]);
  });

  /**
   * **这一条钉的是这次改动本身**：行上写的是翻译过的 `source`，不是后端存下来的
   * `label`。喂进去的这一条就是作者库里真躺着的那种形状——`source: "session"` 配
   * `label: "会话开始前"`——所以谁把它改回显示 `label`，当场红。
   *
   * 红过：把 `versions.ts` 里 `return AUTOMATIC_REASON[version.source];` 换成
   * `return version.label;`（也就是「翻译改回吐后端那句」），
   * `AssertionError: expected [ '会话开始前｜635 字' ] to deeply equal`
   * `[ '当天第一次改动前｜635 字' ]`。同一次里另外七条也红，其中
   * `versions.test.ts > versionTitle > 自动的说清为什么存下来` 报的是
   * `expected [ '', '', '', '' ] to deeply equal [ '应用变更前', '导入前', '还原前', '当天第一次改动前' ]`
   * ——章级那几条 `HistoryVersion` 里没有的字段喂进去也一样走同一支。
   */
  it("行上写的是翻译过的 source，不是后端存下来的 label", () => {
    const view = chapterHistoryView(loaded([entry({ versionId: "v1" })]));
    expect(linesOf(view)).toEqual(["当天第一次改动前｜635 字"]);
  });

  /**
   * 手动那一条走的是另一支：作者自己起的名字原样显示，空白名字才落到兜底那一句。
   * 两半写在一条里，是因为它们守的是同一支代码的两个出口——`versions.ts` 里
   * `UNNAMED` 那一支被删掉，这一条的后半会红。
   *
   * 红过：把 `versions.ts` 里 `return named === "" ? UNNAMED : named;` 削成
   * `return named;`，`AssertionError: expected [ '｜635 字' ] to deeply equal`
   * `[ '未命名的一份｜635 字' ]`（同一次里 `versions.test.ts > versionTitle > 手动的没`
   * `名字时不显示空白` 也红：`expected '' to be '未命名的一份'`）。
   */
  it("手动的用作者起的名字，名字是空白才兜底", () => {
    const named = chapterHistoryView(
      loaded([entry({ versionId: "m1", source: "manual", label: "雨后初定" })]),
    );
    expect(linesOf(named)).toEqual(["雨后初定｜635 字"]);

    const blank = chapterHistoryView(
      loaded([entry({ versionId: "m2", source: "manual", label: "   " })]),
    );
    expect(linesOf(blank)).toEqual(["未命名的一份｜635 字"]);
  });

  /**
   * 借的是作品级那一份分组与时钟，这一条守的是「借到了」。
   *
   * 红过：把 `groupVersions(rows)` 换成 `{ manual: [], automatic: rows }`，
   * `AssertionError: expected [ '会话开始前｜635 字', '我存的这一份｜635 字' ] to deeply`
   * `equal [ '我存的这一份｜635 字', '会话开始前｜635 字' ]`。
   */
  it("手动的排在自动的上面，时刻用的是同一个时钟", () => {
    const view = chapterHistoryView(
      loaded([
        entry({ versionId: "v1", createdAt: at(2026, 9, 9, 9, 30) }),
        entry({
          versionId: "v2",
          source: "manual",
          label: "我存的这一份",
          createdAt: at(2026, 9, 8, 21, 14),
        }),
      ]),
    );
    expect(linesOf(view)).toEqual(["我存的这一份｜635 字", "当天第一次改动前｜635 字"]);

    const now = new Date(2026, 8, 9, 15, 0);
    const manual = view.state === "ready" ? view.groups.manual[0] : null;
    expect(manual === null ? "" : chapterVersionClock(manual, now)).toBe("昨天 21:14");
  });

  it("读不出来时说清为什么，并且说明写入不受影响", () => {
    const view = chapterHistoryView(failed<ChapterHistoryEntry[]>("unreachable"));
    expect(view.state === "unavailable" ? view.message : "").toBe(
      "这一章的历史暂时读不出来：连不上本机服务（后端没起来？）。你照常写，写入不受影响。",
    );
  });

  it("还没回来时是 loading，不是「一份都没有」", () => {
    expect(chapterHistoryView(null).state).toBe("loading");
  });

  it("只要有一份在场，顶上就不再多那句话", () => {
    const view = chapterHistoryView(
      loaded([
        entry({ versionId: "v2" }),
        entry({ versionId: "v1", presence: "absent", title: null, length: null }),
      ]),
    );
    expect(view.state === "ready" ? view.notice : "有").toBeNull();
  });

  it("一份在场的都没有、又有读不出来的，两种数目分开说", () => {
    const view = chapterHistoryView(
      loaded([
        entry({ versionId: "v3", readable: false, presence: "absent", length: null }),
        entry({ versionId: "v2", presence: "absent", length: null }),
        entry({ versionId: "v1", presence: "absent", length: null }),
      ]),
    );
    expect(view.state === "ready" ? view.notice : "").toBe(
      "这 3 份存档里都没有这一章：1 份读不出来，其余的存下时还没有这一章。",
    );
  });
});

// ---------------------------------------------------------------------------
// 问题二：那一份和现在差在哪
// ---------------------------------------------------------------------------

describe("差在哪", () => {
  /**
   * 方向必须是「那一份 → 现在」：绿色（`added`）是现在多出来的。反过来的话作者会把
   * 自己新写的那一段读成「要被删掉的」。
   *
   * 红过：把 `diffChars(detail.text, currentText)` 的两个参数对调，
   * `AssertionError: expected [ { text: '青绫', kind: 'same' }, …(1) ] to deeply equal`
   * `[ { text: '青绫', kind: 'same' }, …(1) ]`（差的那一项 vitest 折起来了：实际是
   * `kind: 'removed'`，期望的是 `kind: 'added'`）。
   */
  it("对照的方向是「那一份 → 现在」，现在多出来的是 added", () => {
    const view = chapterCompareView(
      loaded(detail({ versionId: "v1", text: "青绫" })),
      "青绫抵司。",
    );
    expect(view.state === "ready" ? view.parts : []).toEqual([
      { text: "青绫", kind: "same" },
      { text: "抵司。", kind: "added" },
    ]);
    expect(view.state === "ready" ? view.changed : false).toBe(true);
    // 拿回去要写的就是那一份的正文，原样，不是从对照里拼回来的。
    expect(view.state === "ready" ? view.text : "").toBe("青绫");
  });

  /**
   * 红过：把 `summary` 里的 `countOf(currentText)` 换成 `currentText.length`，
   * `AssertionError: expected '那时 2 字，现在 9 字。' to be '那时 2 字，现在 8 字。'`
   * ——差的正是那一个换行。
   */
  it("两个字数是同一把尺量的，都不数空白", () => {
    const view = chapterCompareView(
      loaded(detail({ versionId: "v1", text: "青绫" })),
      "青绫抵司。\n下一段",
    );
    expect(view.state === "ready" ? view.summary : "").toBe("那时 2 字，现在 8 字。");
  });

  it("一模一样时说得出来，不是没有对照", () => {
    const view = chapterCompareView(
      loaded(detail({ versionId: "v1", text: "一样的。" })),
      "一样的。",
    );
    expect(view.state === "ready" ? view.changed : true).toBe(false);
  });

  /**
   * 红过：把 `presence === "absent"` 那一支删掉，它落到 `detail.text === null` 那句
   * 上——`AssertionError: expected '这一份里没有回这一章的正文，读不出来。' to be`
   * `'那时还没有这一章，所以没有可对照的正文。' // Object.is equality`。
   */
  it("那时还没有这一章时说实话，不画成「整章都是新写的」", () => {
    const view = chapterCompareView(
      loaded(
        detail({
          versionId: "v1",
          presence: "absent",
          title: null,
          length: null,
          text: null,
        }),
      ),
      "现在写了很多字。",
    );
    expect(view.state).toBe("nothing");
    expect(view.state === "nothing" ? view.message : "").toBe(
      "那时还没有这一章，所以没有可对照的正文。",
    );
  });

  /**
   * 又一次和上面那一条**分开**，理由同列表那两条：后端把读不出来的那一份的
   * `presence` 也置成了 `absent`。
   *
   * 红过：把 `!detail.readable` 那一支挪到 `presence` 之后，
   * `AssertionError: expected '那时还没有这一章，所以没有可对照的正文。' to be`
   * `'这个存档读不出来，看不到这一章那时的样子。你的稿子没有变。' // Object.is equality`。
   */
  it("存档读不出来时说读不出来，并且明说稿子没有变", () => {
    const view = chapterCompareView(
      loaded(
        detail({
          versionId: "v1",
          readable: false,
          presence: "absent",
          title: null,
          length: null,
          text: null,
        }),
      ),
      "现在写了很多字。",
    );
    expect(view.state === "nothing" ? view.message : "").toBe(
      "这个存档读不出来，看不到这一章那时的样子。你的稿子没有变。",
    );
  });

  it("契约说在场却没带正文时如实说，不拿空串去对照", () => {
    const view = chapterCompareView(
      loaded(detail({ versionId: "v1", text: null })),
      "现在的样子。",
    );
    expect(view.state === "nothing" ? view.message : "").toBe(
      "这一份里没有回这一章的正文，读不出来。",
    );
  });

  it("这一份刚被清理掉（404）和读不出来是两句话", () => {
    const gone = chapterCompareView(failed<ChapterHistoryDetail>("not_found"), "现在");
    expect(gone.state === "nothing" ? gone.message : "").toBe(
      "这一份刚刚被自动清理掉了，已经看不到了。列表马上会刷新。",
    );

    const broken = chapterCompareView(
      failed<ChapterHistoryDetail>("invalid_snapshot"),
      "现在",
    );
    expect(broken.state === "unavailable" ? broken.message : "").toBe(
      "读不出这一份：它的快照读不出来，文件可能损坏。你的稿子没有变。",
    );
  });

  it("还没回来时是 loading", () => {
    expect(chapterCompareView(null, "现在").state).toBe("loading");
  });
});

// ---------------------------------------------------------------------------
// 问题三：拿回这一章
// ---------------------------------------------------------------------------

describe("拿回这一章", () => {
  /**
   * 确认框里**必须有「现在的多少字会被覆盖」**。没有这一句，这个框问的是「要不要」，
   * 而作者要判断的是「代价多大」。
   *
   * 红过：把 `cost` 改成不带数目的「现在这一章会被整段覆盖。」，
   * `AssertionError: expected '现在这一章会被整段覆盖。' to contain '9 字'`。
   */
  it("确认里说清现在的多少字会被覆盖，换成的又是多少字", () => {
    const view = chapterRestoreConfirmView("那一份。", "现在这一章长很多。", "昨天 21:14");
    // 时刻和「存下的」之间不留空格，和作品级那一句同一个写法
    // （`versions.ts` 的 `要把《…》整个换回${clock}存下的那一份吗？`）。
    expect(view.prompt).toBe("要把这一章换回昨天 21:14存下的那一份吗？");
    expect(view.cost).toContain("9 字");
    expect(view.cost).toBe("现在这一章的 9 字会被整段覆盖，换成那一份的 4 字。");
  });

  /**
   * 红过：把 `cost` 里的 `countOf(currentText)` 换成 `currentText.length`，
   * `AssertionError: expected '现在这一章的 10 字会被整段覆盖，换成那一份的 4 字。' to be`
   * `'现在这一章的 9 字会被整段覆盖，换成那一份的 4 字。' // Object.is equality`。
   */
  it("覆盖掉的字数和别处同一把尺，不数空白", () => {
    const view = chapterRestoreConfirmView("那一份。", "现在这一\n章长很多。", "今天 09:30");
    expect(view.cost).toBe("现在这一章的 9 字会被整段覆盖，换成那一份的 4 字。");
  });

  it("说明这一下不是单向门，之后还能再换回来", () => {
    const view = chapterRestoreConfirmView("那一份。", "现在。", "今天 09:30");
    expect(view.reassurance).toContain("还能再换回来");
  });

  it("换回去成功之后说清换到了哪一刻，并且说这一下也留在历史里", () => {
    const done: WriteResult = { ok: true, revision: 42 };
    expect(chapterRestoreOutcomeMessage(done, "昨天 21:14")).toBe(
      "已经把这一章换回昨天 21:14存下的那一份。这一次覆盖本身也留在历史里，还能再换回来。",
    );
  });

  it("没换成时说清一个字都没动", () => {
    const broke: WriteResult = { ok: false, failure: failure("unreachable") };
    expect(chapterRestoreOutcomeMessage(broke, "今天 09:30")).toBe(
      "没能换回去：连不上本机服务（后端没起来？）。这一章一个字都没动。",
    );
  });
});
