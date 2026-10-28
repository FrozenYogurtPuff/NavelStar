import { describe, expect, it } from "vitest";
import type { ChangeItemView, ChangeStatus } from "../api/writes";
import { pendingNamesOf } from "../pendingNames";
import type { RoundLookups } from "./CollabRound";
import { withPendingLookups } from "./pendingLookups";
import type { Round } from "./rounds";
import { stepDescription } from "./stepDescription";
import { toolSummary } from "./toolSummary";

/*
  单子 fe-pending-names（作者 10-15 贴的例子）：「过程」那一句、每一步底下那一行指着「这条对话里刚提、还没应用」的那一条时，写它的标题、后面跟
  「（还没应用）」，不说「书里没有的…」，也不印编号。已经应用的写书里的名字；都查不到照旧「书里没有的…」。
*/

/** 后端铸的 ULID 样子的 id（`looksLikeId` 认得出）。 */
const NODE = "01M4XG9MBKXHPRZTNFA493F709";
const CHAPTER = "01M4XG9MBKXHPRZTNFA493F710";
const POINT = "01M4XG9MBKXHPRZTNFA493F711";
const LINE = "01M4XG9MBKXHPRZTNFA493F712";
const GONE = "01M4XG9MBKXHPRZTNFA493F799";

function proposal(id: string, kind: string, payload: Record<string, unknown>): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind,
    target: {},
    payload,
    rationale: "",
    base: {},
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/** 这条对话里提过的四样新东西（提议那一刻的快照，status 永远是 pending）。 */
const ITEMS = [
  proposal("i-node", "plan.node.add", { id: NODE, title: "第三单元占位", body: "" }),
  proposal("i-chapter", "chapter.add", { chapterId: CHAPTER, volumeId: null, afterId: null, title: "夜市", text: "", outline: "" }),
  proposal("i-point", "time.point.add", { id: POINT, title: "三更", description: null }),
  proposal("i-line", "story_line.add", { id: LINE, title: "暗线", color: "#5b8def" }),
];

/** 只有一轮、每一次工具调用记下一条提议。`Round` 别的格子这里用不上。 */
const ROUNDS = [{ tools: ITEMS.map((item) => ({ proposedItem: item })) }] as unknown as Round[];

/** 书：一样都查不到（那四样都还没应用），只认 `book` 里给的。 */
function bookLookups(book: Record<string, string> = {}): RoundLookups {
  return {
    lookupChapterName: (id) => book[id] ?? null,
    lookupTimePointTitle: (id) => book[id] ?? null,
    lookupCardLabel: (id) => (book[id] === undefined ? null : { kind: "plan.node", label: book[id] }),
    lookupBeatTitle: (id) => book[id] ?? null,
    lookupPlanNodeDescendantCount: () => null,
  };
}

function say(lookups: RoundLookups, name: string, args: Record<string, unknown>): string | null {
  return toolSummary(
    name,
    args,
    lookups.lookupChapterName,
    lookups.lookupTimePointTitle,
    lookups.lookupCardLabel,
    lookups.lookupBeatTitle,
    lookups.lookupPlanNodeDescendantCount,
    null,
  );
}

const statuses = (status: ChangeStatus) => new Map<string, ChangeStatus>(ITEMS.map((item) => [item.id, status]));

const NODE_AFTER = { action: "add", line_id: "l1", parent_id: null, after_id: NODE, title: "第四单元", rationale: "因为" };

/*
  建计划节点那一句「排在谁后面」查不到时的名词是「一个计划节点」（CONTROL 10-15 定，H 单里 `cardLabel` 指定计划节点那一族），~~「一张卡」
  （`toolSummary` 的 `cardLabel` 不指定族时那一句，C 单定的现行说法）~~。
*/
describe("「过程」那一句 · 指着这条对话里还没应用的那一条", () => {
  it("写它提议里的标题，后面跟「（还没应用）」，在书名号外面；不印编号、不说「书里没有」", () => {
    const lookups = withPendingLookups(bookLookups(), ROUNDS, null);
    const line = say(lookups, "propose_plan_node", NODE_AFTER);
    expect(line).toBe("计划节点新增 · 第四单元 · 在最外层 · 排在「第三单元占位」（还没应用）之后");
    expect(line).not.toContain(NODE);
    expect(line).not.toContain("书里没有");
    // 章、时间点、故事线各一族。
    expect(say(lookups, "propose_chapter", { action: "add", id: null, volume_id: null, after_id: CHAPTER, title: "新章", rationale: "r" })).toContain(
      "排在「夜市」（还没应用）之后",
    );
    expect(say(lookups, "propose_time_point", { action: "add", parent_id: null, after_id: POINT, title: "四更", rationale: "r" })).toContain(
      "「三更」（还没应用）",
    );
    expect(say(lookups, "propose_story_line", { action: "move", id: "l2", title: null, color: null, after_id: LINE, rationale: "r" })).toContain(
      "「暗线」（还没应用）",
    );
  });

  it("已经应用了：写书里现在的名字（不带那一句）；书里也没有（应用之后删了）：照旧「书里没有的…」", () => {
    const applied = withPendingLookups(bookLookups({ [NODE]: "第三单元" }), ROUNDS, statuses("adopted"));
    expect(say(applied, "propose_plan_node", NODE_AFTER)).toBe("计划节点新增 · 第四单元 · 在最外层 · 排在「第三单元」之后");
    const deleted = withPendingLookups(bookLookups(), ROUNDS, statuses("adopted"));
    expect(say(deleted, "propose_plan_node", NODE_AFTER)).toBe("计划节点新增 · 第四单元 · 在最外层 · 排在书里没有的一个计划节点之后");
  });

  it("拒绝了 / 被替代了：不再当它在提议列表里，照旧「书里没有的…」；别的对话里的（这里没记）也一样", () => {
    for (const status of ["rejected", "superseded", "stale"] as const) {
      const lookups = withPendingLookups(bookLookups(), ROUNDS, statuses(status));
      expect([status, say(lookups, "propose_plan_node", NODE_AFTER)]).toEqual([
        status,
        "计划节点新增 · 第四单元 · 在最外层 · 排在书里没有的一个计划节点之后",
      ]);
    }
    const lookups = withPendingLookups(bookLookups(), ROUNDS, null);
    expect(say(lookups, "propose_plan_node", { ...NODE_AFTER, after_id: GONE })).toBe(
      "计划节点新增 · 第四单元 · 在最外层 · 排在书里没有的一个计划节点之后",
    );
  });

  it("族要对得上：一个新时间点的 id 填进了节点那一格，不拿时间点的名字冒充节点", () => {
    const lookups = withPendingLookups(bookLookups(), ROUNDS, null);
    expect(say(lookups, "propose_plan_node", { ...NODE_AFTER, after_id: POINT })).toContain("书里没有的一个计划节点");
  });

  it("这条对话里一条新东西都没提：查表原样交回（身份不变）", () => {
    const book = bookLookups();
    expect(withPendingLookups(book, [{ tools: [] }] as unknown as Round[], null)).toBe(book);
  });
});

describe("每一步底下那一行 · 编号换成还没应用的那一条的名字", () => {
  it("读一个还没应用的新节点：「没找到」那句里写它的名字，不印编号；不是这条对话里的照旧「…」", () => {
    const lookups = withPendingLookups(bookLookups(), ROUNDS, null);
    const result = JSON.stringify({ found: false, message: `没找到计划节点「${NODE}」，也没找到「${GONE}」` });
    const line = stepDescription("read_plan_node", result, lookups.lookupPendingName);
    expect(line).toBe("没找到计划节点「第三单元占位（还没应用）」，也没找到「…」");
    // 不给（只读历史那一处）：照旧都换成「…」。
    expect(stepDescription("read_plan_node", result)).toBe("没找到计划节点「…」，也没找到「…」");
  });
});

describe("pendingNamesOf · 哪几条算", () => {
  it("只认待处理的新增类、payload 里有 id 和标题的；同一个 id 后面的版本盖前面的", () => {
    const names = pendingNamesOf([
      ...ITEMS,
      { ...proposal("i-rejected", "beat.add", { beatId: "01M4XG9MBKXHPRZTNFA493F720", title: "旧拍" }), status: "rejected" },
      proposal("i-untitled", "volume.add", { volumeId: "01M4XG9MBKXHPRZTNFA493F721", title: "  " }),
      proposal("i-edit", "plan.node.body", { id: NODE, title: "不是新增" }),
      proposal("i-node-2", "plan.node.add", { id: NODE, title: "第三单元（二版）", body: "" }),
    ]);
    expect([...names.entries()]).toEqual([
      [NODE, { family: "planNode", title: "第三单元（二版）" }],
      [CHAPTER, { family: "chapter", title: "夜市" }],
      [POINT, { family: "timePoint", title: "三更" }],
      [LINE, { family: "storyLine", title: "暗线" }],
    ]);
  });
});

/*
  CONTROL 10-15：设定卡的分类工具（D）新建分类也铸 id，名字在 payload 的 `name` 那一格（不是 `title`）。没登记的时候，同一轮新建分类「甲」、
  再有一条指着甲的，那一句说「书里没有的一个分类」，每一步底下那一行印「…」。
*/
describe("新建分类（card_category.add）：名字在 name 那一格", () => {
  const CATEGORY = "01M4XG9MBKXHPRZTNFA493F713";
  const made = proposal("i-cat", "card_category.add", { id: CATEGORY, name: "甲", description: "", template: "", fields: [] });
  const rounds = [{ tools: [{ proposedItem: made }] }] as unknown as Round[];

  it("登记表认它：族是分类、名字取 name", () => {
    expect(pendingNamesOf([made]).get(CATEGORY)).toEqual({ family: "cardCategory", title: "甲" });
  });

  it("挪一个分类排到甲后面：写「甲」（还没应用），不说「书里没有的一个分类」、不印编号；每一步底下那一行也认得它", () => {
    const lookups = withPendingLookups(bookLookups({ k9: "地点" }), rounds, null);
    const line = say(lookups, "propose_card_category", { action: "move", kind: null, id: "k9", name: null, after_id: CATEGORY, rationale: "r" });
    expect(line).toContain("「地点」排到「甲」（还没应用）后面");
    expect(line).not.toContain("书里没有");
    expect(line).not.toContain(CATEGORY);
    // 每一步底下那一行（读工具「没找到「…」」那几句）换编号用的那一张（`stepDescription` 的第三个参数）。
    expect(lookups.lookupPendingName?.(CATEGORY)).toBe("甲（还没应用）");
    // 没有这条提议（别的对话里的）：照旧「书里没有的一个分类」。
    const elsewhere = withPendingLookups(bookLookups({ k9: "地点" }), [{ tools: [] }] as unknown as Round[], null);
    expect(say(elsewhere, "propose_card_category", { action: "move", kind: null, id: "k9", name: null, after_id: CATEGORY, rationale: "r" })).toContain(
      "书里没有的一个分类",
    );
  });
});
