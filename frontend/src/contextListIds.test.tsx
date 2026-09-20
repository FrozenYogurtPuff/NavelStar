import { describe, expect, it } from "vitest";
import {
  buildContextList,
  entrySignatures,
  renderContextList,
  withoutIds,
} from "./contextList";
import { work } from "./fixture";

/**
 * **屏幕上不画 id，送出去一个字不少。**
 *
 * 作者 2026-09-20：「章 01M2X3G442MP7KRWJ0AWZA4871 第1章 少女只想过平静生活 为什么现在
 * 显示的章中有乱码，这是id么，可以在上下文界面中隐藏这个。」
 *
 * 那串是章的 ULID。**它不能不发**：送出去的每一块第一行都以「工具能吃的那个 id」开头，
 * AI 调工具一律认 id 不认名字，拿章名去调会在重名时改错章。所以这一族分两头问，
 * 两头都要，缺一头就会走到最危险的那条改法上——屏幕好看了，AI 开始改错章。
 *
 * ## 为什么这个文件自己造 id，不用仓库里那份夹具
 *
 * `fixture.ts` 里的 id 是 `c1` / `k3` / `m1` 这种短串，**不是 ULID**。这一刀认的是 ULID
 * 的字形（`ids.ts` 那套 Crockford base32，26 位），所以拿那份夹具去问，什么都不会被剥掉
 * ——整套测试会在一个它根本没走到的路径上变绿（2026-09-20 实测：改完之后 122 个文件
 * 3661 条一条没红）。要问这件事就得自己摆真 id 形状的字。
 */

/** 真 ULID 的样子（26 位 Crockford base32）。 */
const CHAPTER_ID = "01M2X3G442MP7KRWJ0AWZA4871";
const BEAT_ID = "01M2YQ7ZS2VEQPR22RT6Z3RKDR";
const CARD_ID = "01M2Z8PC4H0N6XV5WQ3BJ7TKD9";

/** 「像 id 的那种串」——判据用它去查，不写死作者那一个具体值。 */
const LOOKS_LIKE_ID = /[0-9A-HJKMNP-TV-Z]{26}/;

describe("上下文清单 · 屏幕上不画 id", () => {
  it("「正在写的位置」那一块：屏幕上只剩人话", () => {
    const sent = [
      "【正在写的位置】",
      `章 ${CHAPTER_ID} · 节拍 ${BEAT_ID}`,
      "第1章 少女只想过平静生活",
      "选区：结业前夕的伯伦私立学院。",
    ].join("\n");

    const shown = withoutIds(sent);

    // 作者报的那一幕：那一行「章 …（· 节拍 …）」整行不见了。
    expect(shown).not.toMatch(LOOKS_LIKE_ID);
    expect(shown).toContain("第1章 少女只想过平静生活");
    expect(shown).toContain("选区：结业前夕的伯伦私立学院。");
    // 抬头照旧——摘的是 id，不是这一块。
    expect(shown).toContain("【正在写的位置】");
  });

  it("每一块第一行那个「id · 」前缀都摘掉 —— 不只是作者看见的那一处", () => {
    /*
     * 作者只看见「正在写的位置」那一处，但送出去的**每一块第一行都带 id**
     * （`renderEntry` 抬头那一段）。只修他指的那一处，他换个块又会看见——所以这一条
     * 把好几类摆在一起问，一类漏了就红。
     */
    const sent = [
      "【关联正文】",
      `${CHAPTER_ID} · 第1章 少女只想过平静生活（当前章）`,
      "结业前夕的伯伦私立学院。",
      "",
      "【关联设定与关系】",
      `${CARD_ID} · 艾米`,
      "同学。",
    ].join("\n");

    const shown = withoutIds(sent);

    expect(shown).not.toMatch(LOOKS_LIKE_ID);
    expect(shown).toContain("第1章 少女只想过平静生活（当前章）");
    expect(shown).toContain("艾米");
  });

  it("句子中间的 id 不动 —— 摘的是开头那一个，不是满篇扫一遍", () => {
    /*
     * 这一刀只认**行首**那个「id · 」和「章 …」整行。正文里要是真出现一串长得像 ULID 的
     * 字（作者写的密码、编号），不该被悄悄吃掉——屏幕上少一截字比多一截 id 更难查。
     */
    const sent = `【关联正文】\n${CHAPTER_ID} · 第1章\n密码是 ${CARD_ID} 别忘了。`;

    const shown = withoutIds(sent);

    expect(shown).toContain(`密码是 ${CARD_ID} 别忘了。`);
    expect(shown).not.toContain(`${CHAPTER_ID} · `);
  });
});

describe("上下文清单 · 送出去那一份照旧带着 id", () => {
  const list = buildContextList(
    work,
    { at: { chapterId: "c3", beatId: null } },
    null,
  );

  it("每一块第一行仍然以那一条自己的 id 开头 —— 逐块各问一次", () => {
    /*
     * **这是这一族里最危险的那条改法的闸门**：屏幕好看了、送出去的也跟着把 id 去掉，
     * AI 从此只有名字可抓，重名时会改错章，而屏幕上一切正常。
     *
     * 逐块问：`entrySignatures` 给的就是「这一条在送出文本里的那一块」，键是条目 id。
     * 每一块的第一行必须以**那条自己的 id**开头（`detail.*Id`，不是 `entry.id` 那个
     * 复合键——那个键没有一个工具吃得下）。
     */
    /*
     * 期望值从 `detail` 上现取，**不从条目那个复合键里猜**：条目键是
     * `plan:outline:volume:v1` 这种，切一刀拿不准哪一截才是 id（2026-09-20 头一版就是
     * 这么栽的）。`detail` 上那几个 `*Id` 才是送出去那一行印的东西。
     */
    const idOf = (detail: { kind: string } & Record<string, unknown>): string | null => {
      switch (detail.kind) {
        case "rule":
          return detail.ruleId as string;
        case "plan":
          return detail.nodeId as string;
        case "outline":
          return (detail.scope === "volume" ? detail.volumeId : detail.chapterId) as string;
        case "chapter":
          return detail.chapterId as string;
        case "card":
          return detail.cardId as string;
        case "material":
          return detail.materialId as string;
        // 「当前选区」与写作简报那四块没有自己的 id（前者的两个 id 单独占一行，
        // 后者是一段拼好的字）——下面单独问，不混进来当成漏。
        default:
          return null;
      }
    };

    const signatures = entrySignatures(list);
    let checked = 0;
    const kinds = new Set<string>();
    for (const section of list.sections) {
      for (const entry of section.entries) {
        const block = signatures[entry.id];
        if (block === undefined) continue;
        const own = idOf(entry.detail as never);
        if (own === null) continue;
        const first = block.split("\n")[0];
        expect(
          first.startsWith(`${own} · `),
          `「${entry.id}」那一块的第一行没有以它自己的 id 开头：${first}`,
        ).toBe(true);
        kinds.add(entry.detail.kind);
        checked += 1;
      }
    }
    // 真的逐块问过，而且**问到了好几类**——只走到一类的话这一条等于只守住了一块。
    expect(checked).toBeGreaterThan(3);
    expect(kinds.size).toBeGreaterThan(1);
  });

  it("「当前选区」那一块照旧把章 id（和节拍 id）送出去", () => {
    const sent = renderContextList(list);
    // 那一行是工具唯一能把「在选区后面接着写」翻成 id 的地方。
    expect(sent).toContain("章 c3");
  });

  it("屏幕上那份和送出那份**不再逐字相等**，但人话仍然找得到", () => {
    /*
     * `writingBrief.ts` 那条「`title` 与 `sendTitle` 必须是同一句话」的理由是
     * 「屏幕上勾着的那几行标题，逐行都要能在送出去的那一段里原样找得到」。
     *
     * 这一单让**显示**和**送出**第一次不一样了，所以那条规矩的说法要跟着改：
     * 不再是逐字相等（屏幕上少了 id），而是**屏幕上看到的那句人话，在送出去的那一段里
     * 仍然找得到**——只是它前面多了个 id。后半句必须还成立，否则作者确认的和 AI 读到的
     * 就真的是两件事了。
     */
    const sent = [
      "【关联正文】",
      `${CHAPTER_ID} · 第1章 少女只想过平静生活（当前章）`,
      "结业前夕的伯伦私立学院。",
    ].join("\n");
    const shown = withoutIds(sent);

    expect(shown).not.toBe(sent);
    for (const line of shown.split("\n")) {
      expect(sent).toContain(line);
    }
  });
});

