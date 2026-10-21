import { describe, expect, it } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 `backend/tests/test_locks.py` 读的是同一个文件、断同一批期望值。
// `?raw` 而非 JSON import —— tsconfig 没开 resolveJsonModule（同 contextList.golden.test.ts）。
import goldenRaw from "../../contracts/effective-locks-golden.json?raw";
import { effectiveLocks, lockKey, type LockWork } from "./locks";
import type { LockRef } from "./types";

/**
 * 锁定（作者 10-21）的有效锁对拍——前端这一侧。后端那一侧（`effective_locks`）和这里各算一遍同一份用例；两边哪一边改了算法、合同没跟着改，
 * 那一边就红。每条用例单独一个 it，一次改动踩中几条时看得出是哪几条。
 */

type Case = { name: string; locks: LockRef[]; effective: LockRef[] };
type Golden = { work: Record<string, unknown[]>; cases: Case[] };

const golden = JSON.parse(goldenRaw) as Golden;

/** 合同里的作品只放了算层级要的几格，缺的那几格（节拍的范围、卡的分类……）层级用不到，补成空的好过类型。 */
const work = {
  volumes: golden.work.volumes,
  chapters: golden.work.chapters,
  lines: golden.work.lines,
  nodes: golden.work.nodes,
  timeNodes: golden.work.timeNodes,
  concepts: golden.work.concepts,
  relations: golden.work.relations,
  materials: golden.work.materials,
} as unknown as LockWork;

describe("有效锁（contracts/effective-locks-golden.json）", () => {
  it("用例不是空的", () => {
    expect(golden.cases.length).toBeGreaterThan(10);
  });

  for (const one of golden.cases) {
    it(one.name, () => {
      expect([...effectiveLocks(work, one.locks)].sort()).toEqual(one.effective.map((ref) => lockKey(ref)).sort());
    });
  }
});
