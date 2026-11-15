import { describe, expect, it } from "vitest";
import { cardContext } from "./cardTemplates";
import { mentionCandidates, mentionQuery, MENTION_GROUPS, MENTION_PER_GROUP, withoutMention } from "./atMention";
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

  it("选完把「@…」那一截拿掉，光标落回 @ 原来那一格", () => {
    expect(withoutMention("看看@北衙这张卡", 2, 5)).toEqual({ text: "看看这张卡", caret: 2 });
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

  it("此刻正在转变的卡：带上前一刻和这一刻，外加「这一刻正在转变」那一句（同「＋ 添加设定」那个框缺省的）", () => {
    const shen = mentionCandidates(work, "t3", "沈砚").find((one) => one.addition.id === "card:k1")!;
    expect(shen.seed?.moments).toHaveLength(2);
    expect(shen.seed?.note).toBe("这一刻正在转变……");
  });
});
