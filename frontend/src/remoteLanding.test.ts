import { describe, expect, it } from "vitest";
import { rebase, rebaseRecord, rebaseRows, removedKeys, same } from "./remoteLanding";

/*
  三方合并（`remoteLanding.ts`）：`local` 屏幕上那一份、`base` 包里原来那一份（写入链的已确认值）、`remote` 刚读回来的那一份。每一条用例都让三份
  不一样到分得出该挑哪一份——两份一样的话，挑错了也看不出来。
*/

type Row = { id: string; title: string; position: number; refs?: { id: string; at: number }[]; snaps?: Record<string, string> };
const row = (id: string, title: string, position = 0, extra: Partial<Row> = {}): Row => ({ id, title, position, ...extra });

describe("same：同一份 JSON 值", () => {
  it("逐格比；键的先后不算；缺一格不等于那一格是 undefined 以外的值", () => {
    expect(same({ a: 1, b: [1, { c: "x" }] }, { b: [1, { c: "x" }], a: 1 })).toBe(true);
    expect(same({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(same([1, 2], [2, 1])).toBe(false);
    expect(same(null, {})).toBe(false);
    expect(same([], {})).toBe(false);
  });
});

describe("rebase：一格", () => {
  it("后端没动过：留屏幕上那一份（作者还排着的改动）", () => {
    expect(rebase("作者改的", "包里原来", "包里原来")).toBe("作者改的");
  });
  it("作者没动过：换成后端那一份", () => {
    expect(rebase("包里原来", "包里原来", "后端写的")).toBe("后端写的");
  });
  it("两边都动了同一格：留屏幕上那一份（那一笔还在写入链上，落定以后包里就是它）", () => {
    expect(rebase("作者改的", "包里原来", "后端写的")).toBe("作者改的");
  });
  it("对象逐键：后端改了这一键、作者改了那一键，两样都留", () => {
    expect(rebase({ title: "作者的名字", body: "原来", tags: 1 }, { title: "原来", body: "原来", tags: 1 }, { title: "原来", body: "后端的正文", tags: 1 })).toEqual({
      title: "作者的名字",
      body: "后端的正文",
      tags: 1,
    });
  });
  it("对象里后端删掉的一键：作者没动过就删；作者动过就留", () => {
    expect(rebase({ t1: "那一刻", t2: "另一刻" }, { t1: "那一刻", t2: "另一刻" }, { t2: "另一刻" })).toEqual({ t2: "另一刻" });
    expect(rebase({ t1: "作者改了那一刻", t2: "另一刻" }, { t1: "那一刻", t2: "另一刻" }, { t2: "另一刻" })).toEqual({
      t1: "作者改了那一刻",
      t2: "另一刻",
    });
  });
});

describe("rebaseRows：一列带 id 的行", () => {
  it("后端删掉的行删掉，作者在上面还排着的改动跟着作废", () => {
    const base = [row("a", "甲"), row("b", "乙", 1)];
    const local = [row("a", "甲"), row("b", "作者改的乙", 1)];
    expect(rebaseRows(local, base, [row("a", "甲")])).toEqual([row("a", "甲")]);
  });

  it("后端加的行照读回来那一份的次序落在原来那个位置；作者新建、还没存的行留着、接在末尾；作者删了还排着的行照旧没有", () => {
    const base = [row("a", "甲"), row("c", "丙", 2)];
    const local = [row("c", "丙", 2), row("mine", "作者新建的", 3)];
    const remote = [row("a", "甲"), row("back", "后端放回来的", 1), row("c", "丙", 2)];
    expect(rebaseRows(local, base, remote)).toEqual([row("back", "后端放回来的", 1), row("c", "丙", 2), row("mine", "作者新建的", 3)]);
  });

  it("后端重编了号（删了前面一行），作者没碰过的那一行跟着换号；作者改过名的那一行名字留着、号照后端", () => {
    const base = [row("a", "甲", 0), row("b", "乙", 1), row("c", "丙", 2)];
    const local = [row("a", "甲", 0), row("b", "乙", 1), row("c", "作者改的丙", 2)];
    const remote = [row("b", "乙", 0), row("c", "丙", 1)];
    expect(rebaseRows(local, base, remote)).toEqual([row("b", "乙", 0), row("c", "作者改的丙", 1)]);
  });

  it("行里的一列行（节点上的对应正文）逐行合：后端删了一段、作者加了一段，两样都在", () => {
    const base = [row("n", "节点", 0, { refs: [{ id: "r1", at: 0 }, { id: "r2", at: 1 }] })];
    const local = [row("n", "节点", 0, { refs: [{ id: "r1", at: 0 }, { id: "r2", at: 1 }, { id: "mine", at: 2 }] })];
    const remote = [row("n", "节点", 0, { refs: [{ id: "r1", at: 0 }] })];
    expect(rebaseRows(local, base, remote)).toEqual([row("n", "节点", 0, { refs: [{ id: "r1", at: 0 }, { id: "mine", at: 2 }] })]);
  });

  it("行里的一张表（卡在各刻的描述版本）逐键合：后端删了那一刻、作者改了另一刻", () => {
    const base = [row("k", "卡", 0, { snaps: { t1: "那一刻", t2: "另一刻" } })];
    const local = [row("k", "卡", 0, { snaps: { t1: "那一刻", t2: "作者改的另一刻" } })];
    const remote = [row("k", "卡", 0, { snaps: { t2: "另一刻" } })];
    expect(rebaseRows(local, base, remote)).toEqual([row("k", "卡", 0, { snaps: { t2: "作者改的另一刻" } })]);
  });

  it("按给的键认是不是同一行（锁那一张没有唯一的 id）", () => {
    const key = (one: { kind: string; id: string }) => `${one.kind}:${one.id}`;
    const base = [{ kind: "chapter", id: "x" }, { kind: "beat", id: "x" }];
    const remote = [{ kind: "beat", id: "x" }];
    expect(rebaseRows(base, base, remote, key)).toEqual([{ kind: "beat", id: "x" }]);
  });
});

describe("rebaseRecord：一张按 id 记的表", () => {
  it("每章的节拍：后端删了一章（连它的节拍）、删了另一章里的一拍；作者在第三章改的拍名留着", () => {
    const base = { c1: [row("b1", "一")], c2: [row("b2", "二"), row("b3", "三", 1)], c3: [row("b4", "四")] };
    const local = { c1: [row("b1", "一")], c2: [row("b2", "二"), row("b3", "三", 1)], c3: [row("b4", "作者改的四")] };
    const remote = { c2: [row("b2", "二")], c3: [row("b4", "四")] };
    expect(rebaseRecord(local, base, remote)).toEqual({ c2: [row("b2", "二")], c3: [row("b4", "作者改的四")] });
  });
});

describe("removedKeys", () => {
  it("包里原来有、读回来没有的那几个", () => {
    expect(removedKeys([row("a", ""), row("b", ""), row("c", "")], [row("b", "")], (one) => one.id)).toEqual(["a", "c"]);
  });
});
