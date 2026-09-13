import { describe, expect, it } from "vitest";
import { buildContextList } from "./contextList";
import type { ContextFocus, ContextListOptions } from "./contextList";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端的移植读的是同一个文件。
// `?raw` 而非 JSON import —— tsconfig 没开 resolveJsonModule，照 model.test.ts
// 读 projection-golden.json 的那条既有做法。
import goldenRaw from "../../contracts/context-list-golden.json?raw";
import type { Work } from "./types";

/**
 * 上下文清单的黄金合同 —— 前端这一侧的断言。
 *
 * 这份用例表是给**两侧**用的：后端要把 buildContextList 移植过去（08-25 波 4 的
 * 读工具要发的就是这份清单），移植方读同一个文件、断同一批期望值。所以这里断的
 * 不是「前端没写坏」，是「这份合同说的就是前端此刻的行为」——两句话在今天等价，
 * 明天前端改了行为而合同没跟着改时就不等价了，那一刻这条测试该红。
 *
 * 期望值由前端实现产出，用例语义由 Coordinator 在任务书里给定（`implement.md:13`：
 * 「用例表由 Coordinator 在任务书里给定，实现方只负责让它通过，不许自行增删用例
 * 语义」）。改这份 JSON 里的 `expect` 来让测试变绿是把合同倒过来写，不是修复。
 *
 * 每条用例单独一个 it：一次改动同时踩中几条时，要一眼看得出踩中的是哪几条。
 */

type Case = {
  id: string;
  why: string;
  focus: ContextFocus;
  now: string | null;
  options: ContextListOptions;
  expect: unknown;
};

const golden = JSON.parse(goldenRaw) as { why: string; work: Work; cases: Case[] };

describe("上下文清单黄金合同", () => {
  it("用例表不是空的", () => {
    // 合同文件读不进来或被清空时，`it.each([])` 会一条都不跑而整个文件仍然是绿的。
    expect(golden.cases.length).toBeGreaterThan(0);
  });

  it.each(golden.cases.map((one) => [one.id, one] as const))("%s", (_id, one) => {
    expect(buildContextList(golden.work, one.focus, one.now, one.options)).toEqual(
      one.expect,
    );
  });
});
