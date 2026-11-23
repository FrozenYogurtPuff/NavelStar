import { describe, expect, it } from "vitest";
import { cardContext } from "./cardTemplates";
import { mentionCandidates, mentionQuery, MENTION_GROUPS, MENTION_PER_GROUP } from "./atMention";
import { withMention } from "./mentionLinks";
import { work } from "./fixture";
import type { Work } from "./types";

/**
 * 输入框里打 @ 引用（作者 11-14 批，单子 order-collab-layout-abcf · F；`atMention.ts`）：认不认得出正在打「@…」、搜出哪几项、选中进清单的是哪一条。
 */
describe("mentionQuery：光标前面是不是正在打「@…」", () => {
  it("@ 后面的字到光标为止；中文里紧挨着也算；全角 ＠ 也认", () => {
    expect(mentionQuery("看看@北衙", 5)).toEqual({ start: 2, query: "北衙" });
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionQuery("请看＠青绫", 5)).toEqual({ start: 2, query: "青绫" });
    // 光标在中间：只认到光标。
    expect(mentionQuery("@北衙旧案", 3)).toEqual({ start: 0, query: "北衙" });
  });

  it("中间隔了空白 / 换行、@ 前面紧挨着字母数字（邮箱）、根本没有 @：都不算", () => {
    expect(mentionQuery("@北衙 看看", 6)).toBeNull();
    expect(mentionQuery("@北衙\n看", 5)).toBeNull();
    expect(mentionQuery("mail@host", 9)).toBeNull();
    expect(mentionQuery("看看北衙", 4)).toBeNull();
  });

  // ~~选完把「@…」那一截拿掉，光标落回 @ 原来那一格~~——作者 11-21：换成「@名字」留着（单子 order-mention-link）。
  it("选完「@查询」那一截换成「@名字」（选单那一行的名字，查询打了一半也是全名），光标落在链接后面", () => {
    expect(withMention("看看@北这张卡", 2, 4, "北衙")).toEqual({ text: "看看@北衙这张卡", caret: 5 });
    expect(withMention("@第3", 0, 3, "第3章 青绫纸")).toEqual({ text: "@第3章 青绫纸", caret: 8 });
  });
});

describe("mentionCandidates：按名字搜五类，选中进清单的就是「＋ 添加」/ 浮窗那一条", () => {
  it("搜「北衙」：设定卡北衙在最前，进的是 `card:k4`（设定那一段，同 `cardContext`），带默认的那几刻；节点里叫「北衙…」的也列", () => {
    const found = mentionCandidates(work, "t3", "北衙");
    expect(found[0]).toMatchObject({ group: "设定卡", label: "北衙", addition: { id: "card:k4", section: "setting" } });
    expect(found[0].addition).toEqual(cardContext(work, { kind: "concept", id: "k4" }));
    expect(found[0].seed).toEqual({ moments: ["t3"] });
    expect(found.some((one) => one.group === "故事计划节点" && one.label.startsWith("北衙旧案"))).toBe(true);
  });

  it("章节、节点、资料、笔记各自进各自那一段（`text:` / `plan:` / `material:` / `note:`，同卡片模板）", () => {
    const all = mentionCandidates(work, "t3", "");
    const of = (group: string) => all.find((one) => one.group === group)!;
    expect(of("章节").addition).toEqual({ id: "text:c1", section: "text" });
    expect(of("故事计划节点").addition.id).toMatch(/^plan:n/);
    expect(of("参考资料").addition.section).toBe("material");
    expect(all.map((one) => one.group).filter((group, index, list) => list.indexOf(group) === index)).toEqual(
      MENTION_GROUPS.filter((group) => all.some((one) => one.group === group)),
    );
  });

  it("别名、关系的名字也搜得到；不分大小写；每一类最多列几个", () => {
    const aliased: Work = { ...work, concepts: work.concepts.map((card) => (card.id === "k3" ? { ...card, aliases: ["Qingling"] } : card)) };
    expect(mentionCandidates(aliased, "t3", "qingling").map((one) => one.label)).toContain("青绫纸");
    expect(mentionCandidates(work, "t3", "怀疑").map((one) => one.label)).toContain("沈砚 →怀疑→ 程录事");
    for (const group of MENTION_GROUPS) {
      expect(mentionCandidates(work, "t3", "").filter((one) => one.group === group).length).toBeLessThanOrEqual(MENTION_PER_GROUP);
    }
  });

  it("已经在清单里的（作者 11-21「照样能选但是优先级要下移」）：照样列着、每一类里排到没加过的后面；每类最多几个照旧，挤出去就挤出去", () => {
    // 样书设定卡 5 张 + 关系 2 条 = 7 个，空着列前 5：k1…k5。
    const plain = mentionCandidates(work, "t3", "").filter((one) => one.group === "设定卡");
    expect(plain.map((one) => one.key)).toEqual(["concept:k1", "concept:k2", "concept:k3", "concept:k4", "concept:k5"]);
    // k1 加过了：没加过的往前补（关系第一条补进来），k1 挤出前 5、不再列。
    const moved = mentionCandidates(work, "t3", "", new Set(["card:k1"])).filter((one) => one.group === "设定卡");
    expect(moved).toHaveLength(MENTION_PER_GROUP);
    expect(moved.map((one) => one.key).slice(0, 4)).toEqual(["concept:k2", "concept:k3", "concept:k4", "concept:k5"]);
    expect(moved[4].kind).toBe("relation");
    expect(moved.map((one) => one.key)).not.toContain("concept:k1");
    // 搜「北衙」只有一张设定卡：加过了照样列着（在这一类最后）。
    const beiya = mentionCandidates(work, "t3", "北衙", new Set(["card:k4"])).filter((one) => one.group === "设定卡");
    expect(beiya.map((one) => one.addition.id)).toEqual(["card:k4"]);
    expect(beiya[0]).toMatchObject({ kind: "concept", id: "k4" });
  });

  it("此刻正在转变的卡：带上前一刻和这一刻，外加「这一刻正在转变」那一句（同「＋ 添加设定」那个框缺省的）", () => {
    const shen = mentionCandidates(work, "t3", "沈砚").find((one) => one.addition.id === "card:k1")!;
    expect(shen.seed?.moments).toHaveLength(2);
    expect(shen.seed?.note).toBe("这一刻正在转变……");
  });
});
