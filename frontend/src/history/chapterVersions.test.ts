import { describe, expect, it } from "vitest";
import type { ChapterHistoryDetail, ChapterTakeBackResponse, Fetched, WriteFailure } from "../api/writes";
import {
  chapterRestoreConfirmView,
  chapterTakeBackOutcomeMessage,
  chapterTakeBackView,
  unplacedBeatsSentence,
} from "./chapterVersions";

/**
 * 「只拿回这一章」判断层的测试。
 *
 * ## 从「本章历史」搬过来的那几条（2026-09-30，H2b：抽屉拆了，本事并进「历史版本」面板）
 *
 * 这个文件从前按那具抽屉要回答的三个问题分三段：**有哪些份 / 差在哪 / 拿回来**。抽屉拆了，判据一条没删，各自搬到新面板
 * 里对应的那一处（CONTROL 核「改判据、不删」用这张表对）：
 *
 * | 从前那一条（chapterVersions.test.ts） | 现在守在哪 |
 * | --- | --- |
 * | 「一份存档都没有」和「每一份里都没有这一章」不是同一屏 | `versions.test.ts` › historyListView › 「本章」那一档一份都没有：…三句话 |
 * | 那一份里没有这一章时，如实说「那时还没有这一章」，不吞成 0 字 | 本文件 › 那一份里有没有这一章 › 那时还没有这一章… |
 * | 存档读不出来时说读不出来，不说成「那时还没有这一章」 | 本文件 › 那一份里有没有这一章 › 读不出来… |
 * | 行上写的是翻译过的 source，不是后端存下来的 label | `HistoryPanel.chapter.test.tsx` › 本章那一档的行和「全部」里同一句… |
 * | 手动的用作者起的名字，名字是空白才兜底 | `versions.test.ts` › versionTitle › 手动的用作者起的名字 / 手动的没名字时不显示空白 |
 * | 手动的排在自动的上面，时刻用的是同一个时钟 | 反过来了（作者 09-30：不按来源分组）→ `versions.test.ts` › historyTimeline · 本章那一档 › 照样不按来源分组… |
 * | 读不出来时说清为什么，并且说明写入不受影响 | `versions.test.ts` › historyListView › history/ 读不出来时… |
 * | 还没回来时是 loading，不是「一份都没有」 | `versions.test.ts` › historyListView › 还没回来是 loading |
 * | 只要有一份在场，顶上就不再多那句话 / 两种数目分开说 | `versions.test.ts` › historyListView › 「本章」那一档一份都没有：…三句话 |
 * | 对照的方向是「那一份 → 现在」 | 对照由后端算了：`HistoryPanel.test.tsx` › 「和当前比」请求是 from=current&to=这一份…；拿回去写的是那一份原样的正文 → 本文件 › …正文原样 |
 * | 两个字数是同一把尺量的，都不数空白 | 本文件 › 拿回这一章 › 覆盖掉的字数和别处同一把尺 |
 * | 一模一样时说得出来，不是没有对照 | `historyChanges.test.ts` › 摘要那一行 › 一样都没变… / `HistoryPanel.test.tsx` › 详情…和上一份没有差别 |
 * | 那时还没有这一章 / 存档读不出来 / 契约说在场却没带正文 / 404 和读不出来是两句话 / 还没回来是 loading | 本文件 › 那一份里有没有这一章（五条，原样搬） |
 * | 拿回这一章（五条） | 本文件 › 拿回这一章：确认框三条原样；回执那两条 CONTROL 09-30 返修时改写成「回执」四条（拿回之前先存一份「还原前」，回执点名它） |
 *
 * 「不在场」和「读不出来」**各有各的守卫**，一条都不能省：`readable: false` 的那一份 `presence` 也是 `absent`（原清单那条就这么
 * 回；详情这条读不出来改回 404，这一格契约上还在），两者共用一个断言就等于没有守住其中一个。
 */

/** 本机时区的某一刻，写成后端那种带 `Z` 的 UTC。同 `versions.test.ts`。 */
const at = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): string => new Date(year, month - 1, day, hour, minute).toISOString();

/** 那一份里这一章。缺省是**在场、读得出来、有正文**的那一种，各条只改自己要说的那一样。 */
const detail = (
  over: Partial<ChapterHistoryDetail> & { versionId: string },
): ChapterHistoryDetail => ({
  createdAt: at(2026, 9, 9, 14, 2),
  label: "会话开始前",
  source: "session",
  presence: "present",
  title: "第一章 青绫抵司",
  length: 635,
  readable: true,
  text: "从前的样子。",
  ...over,
});

const loaded = <T,>(value: T): Fetched<T> => ({ ok: true, value });
const failure = (kind: string, text = "detail"): WriteFailure => ({ kind, detail: text });
const failed = <T,>(kind: string, text?: string): Fetched<T> => ({
  ok: false,
  failure: failure(kind, text),
});

// ---------------------------------------------------------------------------
// 那一份里有没有这一章
// ---------------------------------------------------------------------------

describe("那一份里有没有这一章", () => {
  /**
   * 拿回去要写的就是那一份的正文，**原样**——不是从哪份对照里拼回来的（从前那份前端对照还在的时候，这一句守的是「不从
   * `parts` 拼」；对照交给后端之后，它守的是「ready 那一支交出来的就是回包里的 `text`」）。
   */
  it("读得出、在场、有正文：交出来的就是那一份的正文原样，底部那颗按钮才出", () => {
    const view = chapterTakeBackView(loaded(detail({ versionId: "v1", text: "青绫\n抵司。" })));
    expect(view).toEqual({ state: "ready", text: "青绫\n抵司。" });
  });

  it("那时还没有这一章时说实话，按钮不出，不吞成「0 字」", () => {
    const view = chapterTakeBackView(
      loaded(detail({ versionId: "v1", presence: "absent", title: null, length: null, text: null })),
    );
    expect(view).toEqual({ state: "nothing", message: "那时还没有这一章，没有可拿回的正文。" });
  });

  /**
   * 和上面那一条**分开**：`readable: false` 的那一份 `presence` 也是 `absent`（原「本章历史」清单那条就这么回；详情这条读不出来
   * 改回 404，这一格契约上还在），先判 `presence` 会把它说成「那时还没有这一章」——那是句假话。
   */
  it("存档读不出来时说读不出来，并且明说稿子没有变，不说成「那时还没有这一章」", () => {
    const view = chapterTakeBackView(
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
    );
    expect(view).toEqual({
      state: "nothing",
      message: "这一份读不出来，拿不回这一章。你的稿子没有变。",
    });
  });

  it("契约说在场却没带正文时如实说，不拿空串去写（那会把这一章写成空的）", () => {
    const view = chapterTakeBackView(loaded(detail({ versionId: "v1", text: null })));
    expect(view).toEqual({ state: "nothing", message: "这一份里没有这一章的正文，读不出来。" });
  });

  /**
   * 404 不猜原因（CONTROL 2026-09-30）：这一条接口的 404 管三种——被自动清理掉了、快照文件不在了、快照读不出来——前端分不出
   * 是哪一种，~~「这一份刚刚被自动清理掉了……列表马上会刷新」~~ 在后两种时是假话。
   */
  it("找不到那一份（404）不猜原因，和别的失败是两句话，两句都说稿子没有变", () => {
    expect(chapterTakeBackView(failed<ChapterHistoryDetail>("not_found"))).toEqual({
      state: "nothing",
      message: "这一份找不到了，拿不回这一章。你的稿子没有变。",
    });
    expect(chapterTakeBackView(failed<ChapterHistoryDetail>("invalid_snapshot"))).toEqual({
      state: "unavailable",
      message: "读不出这一份里的这一章：它的快照读不出来，文件可能损坏。你的稿子没有变。",
    });
  });

  it("还没回来时是 loading", () => {
    expect(chapterTakeBackView(null)).toEqual({ state: "loading" });
  });
});

// ---------------------------------------------------------------------------
// 拿回这一章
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

  it("说明这一下不是单向门：拿回之前先存一份「还原前」，之后还能再换回来", () => {
    const view = chapterRestoreConfirmView("那一份。", "现在。", "今天 09:30");
    expect(view.reassurance).toBe("拿回之前会先把现在的样子存一份「还原前」，之后还能再换回来。");
  });

  /**
   * 拿回这一章的回执。~~先存的那一份「还原前」（`saved`）、写正文那一下（`written`）各有各的结果~~：EXP-BATCH4 B2 起后端一趟（`takeBackChapter`），
   * 失败分不出是哪一步（合同 `takeBack.frontendNotes` 第 3 条）。
   */
  describe("回执", () => {
    const takenFrom = { source: "manual" as const, label: "开工那一版" };
    const before = {
      id: "b1",
      source: "before-restore" as const,
      label: "还原前",
      packageTitle: "青绫抵司",
      createdAt: at(2026, 9, 30, 8, 40),
    };
    const today = new Date(2026, 8, 30, 9, 0);
    const done = (unplacedBeatIds: string[] = []): Fetched<ChapterTakeBackResponse> => ({
      ok: true,
      value: { revision: 42, beforeRestoreId: "b1", unplacedBeatIds },
    });

    it("拿回之后照整本还原那句的样子：拿回的是哪一份，拿回之前的样子存在列表里哪一行（名字 · 时分）", () => {
      expect(chapterTakeBackOutcomeMessage(done(), takenFrom, before, [], today)).toBe(
        "已拿回「开工那一版」里的这一章，拿回之前的样子存在「还原前 · 08:40」。",
      );
    });

    it("写完重读列表没找回那一行：不点名，但照样说拿回之前的样子存下来了", () => {
      expect(chapterTakeBackOutcomeMessage(done(), takenFrom, null, [], today)).toBe(
        "已拿回「开工那一版」里的这一章。拿回之前的样子也存下来了，可以再换回去。",
      );
    });

    it("有节拍没落位：后面接一句，点名（一个 / 几个）；有一个叫不出名字就只说个数", () => {
      expect(chapterTakeBackOutcomeMessage(done(["b9"]), takenFrom, before, ["雨夜"], today)).toBe(
        "已拿回「开工那一版」里的这一章，拿回之前的样子存在「还原前 · 08:40」。节拍「雨夜」那时还没有它圈的字，没有落位。",
      );
      expect(unplacedBeatsSentence(["雨夜", "追兵"])).toBe("有 2 个节拍那时还没有它们圈的字，没有落位：「雨夜」「追兵」。");
      expect(unplacedBeatsSentence(["雨夜", null])).toBe("有 2 个节拍那时还没有它们圈的字，没有落位。");
      expect(unplacedBeatsSentence([null])).toBe("有 1 个节拍那时还没有它圈的字，没有落位。");
      expect(unplacedBeatsSentence([])).toBe("");
    });

    /** ~~先存的那一份没存下 / 存下了、写没成，各一句~~：一趟做完，存「还原前」失败（5xx）、连不上都是「这一章一个字都没动」。 */
    it("没拿回（5xx、连不上）：说原因，并说这一章一个字都没动", () => {
      expect(chapterTakeBackOutcomeMessage(failed<ChapterTakeBackResponse>("unreachable"), takenFrom, null, [], today)).toBe(
        "没能拿回：连不上本机服务（后端没起来？）。这一章一个字都没动。",
      );
      // 单 copy-pass A 段补 1：~~「服务返回了 500：{英文}」~~——英文的 detail 不上屏，说通用一句带上状态码；中文的原样，不叠前缀。
      expect(chapterTakeBackOutcomeMessage(failed<ChapterTakeBackResponse>("http_500"), takenFrom, null, [], today)).toBe(
        "没能拿回：请求失败（500），请重试。这一章一个字都没动。",
      );
      expect(chapterTakeBackOutcomeMessage(failed<ChapterTakeBackResponse>("http_500", "存还原前那一份时盘满了"), takenFrom, null, [], today)).toBe(
        "没能拿回：存还原前那一份时盘满了。这一章一个字都没动。",
      );
    });

    it("404（那一份、那一份里的这一章、现在的这一章不在了）：说不在了，一个字都没动", () => {
      expect(chapterTakeBackOutcomeMessage(failed<ChapterTakeBackResponse>("not_found"), takenFrom, null, [], today)).toBe(
        "没能拿回：那一份或者这一章已经不在了。这一章一个字都没动。",
      );
    });

    it("回 200 却读不懂回包：说不准拿回了没有，不说「一个字都没动」", () => {
      const said = chapterTakeBackOutcomeMessage(failed<ChapterTakeBackResponse>("invalid_response"), takenFrom, null, [], today);
      expect(said).toMatch(/^拿回那一下的回包读不懂（.*），说不准拿回了没有；屏幕上已经照书里现在的样子重读。$/);
      expect(said).not.toContain("一个字都没动");
    });
  });
});
