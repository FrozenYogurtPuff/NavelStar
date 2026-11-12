import { describe, expect, it } from "vitest";
import type { WriteFailure } from "../api/writes";
import { chapterTakeBackOutcomeMessage, chapterTakeBackView } from "./chapterVersions";
import { UNDO_FAILED } from "./deleteUndo";
import { TAKE_BACK_FAILED } from "./itemTakeBack";
import { RESTORE_FAILED } from "./timeline";
import {
  actionFailedLine,
  actionFailureReason,
  endSentence,
  failedLine,
  GENERIC_FAILURE_SENTENCE,
  historyListView,
  reasonOf,
  restoreConfirmView,
  restoreOutcomeMessage,
  saveOutcomeMessage,
} from "./versions";

/**
 * 失败句（单 copy-pass A 段第 1–3 条）：
 * - 拿回删掉的东西 / 撤回删除 / 只恢复当前项三处走同一个函数（`actionFailedLine`）：前缀 + 后端那一句，不叠「服务返回了错误：」。
 * - 两个句号的守卫：原因句自带「。」时不再补一个。拼出来的每一句里都没有「。。」。
 * - 英文不上屏：`invalid_request` / `invalid_package` 的 detail 纯 ASCII 时说通用一句。
 */

const fail = (kind: string, detail: string): WriteFailure => ({ kind, detail });
/** 后端一条原因：只放原因句、不带前缀（CONTROL 11-12：撤回删除、只恢复当前项都是这样，前缀前端加）。 */
const SENTENCE = "一并删除的关系卡另一端的设定卡已被删除。";
const NOW = new Date("2026-11-12T10:00:00");

describe("三处的失败原因：后端那一句原样", () => {
  it("409 带中文 detail：原样，不叠「服务返回了错误：」", () => {
    for (const kind of ["already_modified", "cannot_take_back", "already_restored", "http_409"]) {
      expect(actionFailureReason(fail(kind, SENTENCE))).toBe(SENTENCE);
    }
  });

  it("三处同一个 409：只差前缀", () => {
    const failure = fail("already_modified", SENTENCE);
    expect(actionFailedLine(RESTORE_FAILED, failure)).toBe(`撤回删除失败：${SENTENCE}`);
    expect(actionFailedLine(UNDO_FAILED, failure)).toBe(`撤回删除失败：${SENTENCE}`);
    expect(actionFailedLine(TAKE_BACK_FAILED, failure)).toBe(`恢复失败：${SENTENCE}`);
  });

  it("404 后端给了中文（这条删除记录不存在。）：原样；给的是英文：「内容已不存在。」", () => {
    expect(actionFailedLine(UNDO_FAILED, fail("not_found", "这条删除记录不存在。"))).toBe("撤回删除失败：这条删除记录不存在。");
    expect(actionFailedLine(RESTORE_FAILED, fail("not_found", "history version does not exist"))).toBe("撤回删除失败：内容已不存在。");
  });

  it("后端说的是英文、或者什么都没说：通用一句，不摆英文", () => {
    expect(actionFailedLine(TAKE_BACK_FAILED, fail("invalid_package", "beat ranges must not overlap"))).toBe(`恢复失败：${GENERIC_FAILURE_SENTENCE}`);
    expect(actionFailedLine(UNDO_FAILED, fail("http_500", ""))).toBe("撤回删除失败：请求失败（500），请重试。");
    expect(actionFailedLine(UNDO_FAILED, fail("already_modified", "conflict"))).toBe(`撤回删除失败：${GENERIC_FAILURE_SENTENCE}`);
  });

  it("连不上：照 reasonOf 那一句", () => {
    expect(actionFailedLine(RESTORE_FAILED, fail("unreachable", "Failed to fetch"))).toBe("撤回删除失败：无法连接本机服务。");
  });
});

describe("英文不上屏：reasonOf 兜底那两支（单 copy-pass A 段补 1）", () => {
  it("带 error 码的：英文 detail 说通用一句，中文 detail 原样，不叠「服务返回了错误：」", () => {
    expect(reasonOf(fail("constraint_violated", "only manually saved history versions can be renamed or deleted"))).toBe(GENERIC_FAILURE_SENTENCE);
    expect(reasonOf(fail("already_modified", SENTENCE))).toBe(SENTENCE);
  });

  it("没有 error 码（http_{码}）：英文 / 空的说「请求失败（{码}），请重试。」，中文原样，不叠「服务返回了 {码}：」", () => {
    expect(reasonOf(fail("http_500", "Internal Server Error"))).toBe("请求失败（500），请重试。");
    expect(reasonOf(fail("http_409", ""))).toBe("请求失败（409），请重试。");
    expect(reasonOf(fail("http_500", "存的时候盘满了"))).toBe("存的时候盘满了");
  });

  it("历史面板这一份 reasonOf 拼出来的话里不再有「服务返回了」", () => {
    for (const failure of [fail("http_500", "boom"), fail("constraint_violated", "x"), fail("http_422", "这一份名字重了"), fail("weird_code", "")]) {
      expect(reasonOf(failure)).not.toContain("服务返回了");
    }
  });
});

describe("英文不上屏：reasonOf 的 invalid_request / invalid_package", () => {
  it("纯 ASCII 的 detail 换通用一句；有中文的照旧原样", () => {
    expect(reasonOf(fail("invalid_package", "manual history label is required"))).toBe(GENERIC_FAILURE_SENTENCE);
    expect(reasonOf(fail("invalid_request", "bad request"))).toBe(GENERIC_FAILURE_SENTENCE);
    expect(reasonOf(fail("invalid_package", "这一份的快照里没有书"))).toBe("这一份的快照里没有书");
  });
});

describe("两个句号的守卫", () => {
  it("endSentence：没有句末标点补一个，有了就不补", () => {
    expect(endSentence("内容已不存在。")).toBe("内容已不存在。");
    expect(endSentence("时间线的响应形状不对。")).toBe("时间线的响应形状不对。");
    expect(endSentence("真的吗？")).toBe("真的吗？");
    expect(failedLine("读取删除记录失败：", "时间线的响应形状不对。")).toBe("读取删除记录失败：时间线的响应形状不对。");
  });

  /** 各种失败喂给每一个拼失败句的地方：原因句自带句号的（回包形状不对、通用一句）、不带的、后端中文的、英文的。 */
  const FAILURES: WriteFailure[] = [
    fail("invalid_response", "此项历史的响应形状不对。"),
    fail("invalid_package", "manual history label is required"),
    fail("not_found", "no such version"),
    fail("not_found", "这条删除记录不存在。"),
    fail("already_modified", SENTENCE),
    fail("http_500", "Internal Server Error"),
    fail("unreachable", ""),
  ];
  const INLINE_PREFIXES = ["重命名失败：", "删除版本失败：", "与最近的版本比较失败：", "读取删除记录失败：", "读取修改内容失败：", "比较失败：", "读取此项历史失败：", "预览失败："];

  it("拼出来的失败句里没有「。。」", () => {
    const lines: string[] = [];
    for (const failure of FAILURES) {
      const failed = { ok: false as const, failure };
      for (const prefix of [RESTORE_FAILED, UNDO_FAILED, TAKE_BACK_FAILED]) lines.push(actionFailedLine(prefix, failure));
      for (const prefix of INLINE_PREFIXES) lines.push(failedLine(prefix, reasonOf(failure)));
      lines.push(saveOutcomeMessage(failed));
      lines.push(restoreOutcomeMessage(failed, { source: "manual", label: "早上" }, null, NOW));
      const list = historyListView(failed, NOW, "all");
      if (list.state === "unavailable") lines.push(list.message);
      const confirm = restoreConfirmView(failed, NOW);
      if (confirm.state === "gone" || confirm.state === "unavailable") lines.push(confirm.message);
      const chapter = chapterTakeBackView(failed);
      if (chapter.state !== "loading" && chapter.state !== "ready") lines.push(chapter.message);
      lines.push(chapterTakeBackOutcomeMessage(failed, { source: "manual", label: "早上" }, null, [], NOW));
    }
    expect(lines.length).toBeGreaterThan(100);
    expect(lines.filter((line) => line.includes("。。"))).toEqual([]);
  });
});
