import { describe, expect, it } from "vitest";
import { batchLabel, chapterAfterDelete } from "./deleteMany";

describe("一批删除说成一句（底下那一行）", () => {
  it("每类一段，照章 → 时间点 → 计划节点 → 故事线 → 概念卡 → 关系卡 → 资料排，不照勾的先后", () => {
    expect(
      batchLabel([
        { kind: "material", id: "m1" },
        { kind: "timePoint", id: "t1" },
        { kind: "chapter", id: "c1" },
        { kind: "timePoint", id: "t2" },
        { kind: "chapter", id: "c2" },
      ]),
    ).toBe("2 章、2 个时间点、1 份资料");
  });

  it("只有章：「108 章」，不带「个」", () => {
    expect(batchLabel(Array.from({ length: 108 }, (_, at) => ({ kind: "chapter" as const, id: `c${at}` })))).toBe("108 章");
  });

  it("同一样勾了两次只算一次", () => {
    expect(
      batchLabel([
        { kind: "chapter", id: "c1" },
        { kind: "chapter", id: "c1" },
      ]),
    ).toBe("1 章");
  });
});

describe("删完正打开的那一章落到哪（同单删一章）", () => {
  const order = ["c1", "c2", "c3", "c4", "c5"];

  it("落到它后面第一章还在的", () => {
    expect(chapterAfterDelete(order, "c2", new Set(["c2", "c3"]))).toBe("c4");
  });

  it("后面全删了：落到前面最近那一章", () => {
    expect(chapterAfterDelete(order, "c4", new Set(["c3", "c4", "c5"]))).toBe("c2");
  });

  it("全删光：null", () => {
    expect(chapterAfterDelete(order, "c3", new Set(order))).toBeNull();
  });

  it("没删到正打开的那一章：原样不动", () => {
    expect(chapterAfterDelete(order, "c1", new Set(["c2", "c3"]))).toBe("c1");
  });
});
