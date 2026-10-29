import { describe, expect, it } from "vitest";
import { changeKinds } from "./changeList";
import { revertInMemory } from "./liveRevert";
import { ADOPTED_CASES } from "./liveRevert.testkit";
import { liveRevertTargetOf, liveThenTargetOf, type LiveThen } from "./liveThen";
import type { Work } from "./types";
import { workTextOf } from "./variants/VariantAWrite";

/**
 * 已采纳的卡 ↗ 看历史修改（作者 10-29「其它卡片同理」；单子 order-fe-card-jump-diff-fix1 第 1 条）：69 类每一类已采纳的一条，面板那一层算出来的那一份
 * （`liveThenTargetOf ?? liveRevertTargetOf`，同 `SettledItem`）都画得出来、落在它那一页，今天的书一个字不动。
 *
 * 在内存里撤的那几类另问一句「撤完那一格回到采纳之前」（`back`，夹具上手搭的「前」），并且交给主界面的就是撤完的那一份（`then.work`）——照今天的书
 * 画，删掉的那一处找不到（红在「画得出来」），新增的那一处画在已经有了它的书上（红在 `then.work`）。
 */

/** 接线层那一份（`VariantAWrite` 交给面板的 `textOf`），测试里没有草稿、没有锁。 */
const textOf = (book: Work) => workTextOf(book, {});

function recalled(kind: string): (LiveThen & { work?: Work }) | null {
  const one = ADOPTED_CASES[kind];
  return liveThenTargetOf(one.item, textOf(one.book)) ?? liveRevertTargetOf(one.item, one.book, one.tombstones ?? {}, textOf, false);
}

describe("已采纳的卡 ↗ 看历史修改 · 69 类一类不少", () => {
  it("注册表里有几类，这里就对了几类——两边逐名对", () => {
    expect(new Set(Object.keys(ADOPTED_CASES))).toEqual(new Set(changeKinds().map((one) => one.kind)));
    expect(Object.keys(ADOPTED_CASES)).toHaveLength(69);
  });

  for (const [kind, one] of Object.entries(ADOPTED_CASES)) {
    it(`${kind} · 画得出来、落在它那一页、今天的书一个字不动`, () => {
      const frozen = structuredClone(one.book);
      const then = recalled(kind);

      expect(then).not.toBeNull();
      expect(then!.target.itemId).toBe(one.item.id);
      expect(then!.target.kind).toBe(kind);
      expect(then!.target.place).toMatchObject(one.place);
      expect(one.book).toEqual(frozen);
    });

    const back = one.back;
    if (back === undefined) {
      it(`${kind} · 照记录直接画，不在内存里撤`, () => {
        expect(liveThenTargetOf(one.item, textOf(one.book))).not.toBeNull();
        expect(revertInMemory(one.book, one.item, one.tombstones)).toBeNull();
      });
      continue;
    }
    it(`${kind} · 在内存里撤：撤完那一格回到采纳之前，交给主界面的就是撤完那一份`, () => {
      expect(back.of(one.book)).toEqual(back.now);
      expect(liveThenTargetOf(one.item, textOf(one.book))).toBeNull();

      const before = revertInMemory(one.book, one.item, one.tombstones);
      expect(before).not.toBeNull();
      expect(back.of(before!)).toEqual(back.was);
      expect(recalled(kind)?.work).toEqual(before);
    });
  }
});

/*
  单子第 3 条：那一处今天整个没了——删除类照墓碑画回来（上面那一组）；不是删除类的不画 ↗。新增类「那一处」是它加的那一样：后来又删了，同样不画。
*/
describe("已采纳的卡 ↗ 看历史修改 · 那一处今天没了", () => {
  const without = (book: Work, change: Partial<Work>): Work => ({ ...book, ...change });
  const cases: [string, (book: Work) => Work][] = [
    ["card.add", (book) => without(book, { concepts: book.concepts.filter((one) => one.id !== "k9") })],
    ["plan.node.add", (book) => without(book, { nodes: book.nodes.filter((one) => one.id !== "pn9") })],
    ["material.add", (book) => without(book, { materials: book.materials.filter((one) => one.id !== "m9") })],
    ["writing.rule.add", (book) => without(book, { writingRules: [] })],
    ["chapter.rename", (book) => without(book, { chapters: book.chapters.filter((one) => one.id !== "c2") })],
    ["material.edit", (book) => without(book, { materials: book.materials.filter((one) => one.id !== "m1") })],
    ["writing.rule.edit", (book) => without(book, { writingRules: [] })],
    ["beat.move", (book) => without(book, { chapters: book.chapters.filter((one) => one.id !== "c3") })],
  ];
  for (const [kind, gone] of cases) {
    it(`${kind} · 那一样后来又没了：不画 ↗`, () => {
      const one = ADOPTED_CASES[kind];
      const book = gone(one.book);
      expect(revertInMemory(book, one.item, one.tombstones)).toBeNull();
      expect(liveThenTargetOf(one.item, textOf(book)) ?? liveRevertTargetOf(one.item, book, one.tombstones ?? {}, textOf, false)).toBeNull();
    });
  }

  it("删除类墓碑还没读回来 / 读不到：不画 ↗（读回来了才画）", () => {
    const one = ADOPTED_CASES["card.remove"];
    expect(liveRevertTargetOf(one.item, one.book, {}, textOf, false)).toBeNull();
    expect(liveRevertTargetOf(one.item, one.book, { "tb-k5": null }, textOf, false)).toBeNull();
    expect(liveRevertTargetOf(one.item, one.book, one.tombstones ?? {}, textOf, false)).not.toBeNull();
  });
});
