import type { CardSource } from "./cardTemplates";
import { work } from "./fixture";
import type { Work } from "./types";

/**
 * 卡片那几份测试共用的样例书：`fixture.ts` 的《巡夜录》，补上它没有的几样，让设计 §2.4 那张推导表的**每一行**在书里至少有一条——
 * 少一行，「砍掉这一种推导 → 红」就无从谈起：
 *
 * - 写作守则两条（一条有字、启用；一条空的、停用——标题兜底成「第 2 条写作守则」）；
 * - 沈砚（k1）一个别名、两条称谓：程录事叫他「沈夜官」（说话人是别的卡）、他叫巡夜司「司里」（被称呼的是别的卡）；
 * - 程录事（k5）在「结案前夜」退场；关系「怀疑」（rel1）同样在那一刻退场；
 * - 笔记两张（N2）：一张两行字、最近改过（排在前面）；一张空的（标题兜底成「新笔记」），早些时候的。
 */
export const cardsBook: Work = {
  ...work,
  notes: [
    {
      id: "nt1",
      body: "巡夜用鼓还是用铃？\n查过两本书，都说是鼓。",
      createdAt: "2026-09-20T08:00:00Z",
      updatedAt: "2026-09-28T09:30:00Z",
      folderId: null,
    },
    {
      id: "nt2",
      body: "",
      createdAt: "2026-09-21T08:00:00Z",
      updatedAt: "2026-09-21T08:00:00Z",
      folderId: null,
    },
  ],
  writingRules: [
    {
      id: "r1",
      text: "不写心理独白。\n动作和对白替人物说话。",
      enabled: true,
      createdAt: "2026-09-01T00:00:00Z",
      updatedAt: "2026-09-01T00:00:00Z",
      sourceChangeItemId: null,
    },
    {
      id: "r2",
      text: "",
      enabled: false,
      createdAt: "2026-09-02T00:00:00Z",
      updatedAt: "2026-09-02T00:00:00Z",
      sourceChangeItemId: null,
    },
  ],
  concepts: work.concepts.map((card) => {
    if (card.id === "k1") {
      return {
        ...card,
        aliases: ["沈夜官"],
        addressForms: [
          { speakerCardId: "k5", addresseeCardId: "k1", form: "沈夜官", note: "" },
          { speakerCardId: "k1", addresseeCardId: "k2", form: "司里", note: "" },
        ],
      };
    }
    if (card.id === "k5") return { ...card, existsUntil: "t5" };
    return card;
  }),
  relations: work.relations.map((relation) => (relation.id === "rel1" ? { ...relation, existsUntil: "t5" } : relation)),
};

/**
 * 第 3 章的草稿：把「未拆的信」那一拍里的「信」换成同样长的「笺」——**长度不变**，节拍范围照旧对得上，但草稿和存下的正文在这一拍里
 * 不一样。节拍那一截要是读成存下的正文（不读草稿），这里一眼就看得出来。
 */
export function draftOfChapter3(): string {
  const chapter = cardsBook.chapters.find((one) => one.id === "c3")!;
  const beat = chapter.beats.find((one) => one.id === "b5")!;
  const range = beat.range!;
  const inside = chapter.text.slice(range.start, range.end);
  if (!inside.includes("信")) throw new Error("样例书第 3 章「未拆的信」那一拍里没有「信」字了——换一个对照字");
  return chapter.text.slice(0, range.start) + inside.replaceAll("信", "笺") + chapter.text.slice(range.end);
}

/** 此刻停在「青绫抵司」（t3）：沈砚、青绫纸、「怀疑」在这一刻都有自己的快照，和初始描述不一样。 */
export function cardsSource(overrides: Partial<CardSource> = {}): CardSource {
  return { work: cardsBook, drafts: { c3: draftOfChapter3() }, nowTimeId: "t3", ...overrides };
}
