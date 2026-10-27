import { describe, expect, it } from "vitest";
import {
  buildContextList,
  entrySignatures,
  renderContextList,
  withoutIds,
} from "./contextList";
import { work } from "./fixture";
import type { Work } from "./types";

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

/**
 * **写作守则的 id、章正文每段行首的段号也不上屏**（作者 10-27「写作守则不要显示 id 乱码」；单子 order-be-paragraph-markers）。
 *
 * 守则的 id 不是 ULID：`backend/writing_rules.py` 用 `uuid4().hex`，32 位十六进制。章正文每段行首的 `[N] ` 是给 AI 认位置的段号，
 * 不是正文。两样都只摘屏幕这一份，送出去的照旧带着（下面那一组问送出这一侧）。守则、正文都是编的。
 */
const RULE_ID = "3f9a1c0e7b2d4a6f8e1c5b9d0a7f3e21";

describe("上下文清单 · 守则的 id 和段号标记不上屏", () => {
  it("「带上了这一轮的材料」那一步：守则那一行不带 32 位 id，章那几段不带 [N]", () => {
    const sent = [
      "【写作守则】",
      `${RULE_ID} · 对话里的称呼照人物卡写，不另起外号。`,
      "",
      "【关联正文】",
      `${CHAPTER_ID} · 第1章 灯下（当前章）`,
      "[1] 雨停了。",
      "",
      "[2] 更夫敲过三更。",
    ].join("\n");

    const shown = withoutIds(sent);

    expect(shown).not.toMatch(/[0-9a-f]{32}/);
    expect(shown).not.toMatch(/^\[\d+\] /m);
    expect(shown).toContain("对话里的称呼照人物卡写，不另起外号。");
    expect(shown).toContain("第1章 灯下（当前章）\n雨停了。\n\n更夫敲过三更。");
  });

  it("真走一遍 renderContextList：送出去的带守则 id 和 [N]，屏幕那一份两样都没有", () => {
    const hexWork: Work = {
      ...work,
      writingRules: [{
        id: RULE_ID, text: "对话里的称呼照人物卡写，不另起外号。", enabled: true, createdAt: "", updatedAt: "", sourceChangeItemId: null, scope: [],
      }],
    };
    const sent = renderContextList(buildContextList(hexWork, { at: { chapterId: work.chapters[2].id, beatId: null } }, null));

    expect(sent).toContain(`${RULE_ID} · 对话里的称呼`);
    expect(sent).toMatch(/^\[1\] /m);
    const shown = withoutIds(sent);
    expect(shown).not.toContain(RULE_ID);
    expect(shown).not.toMatch(/^\[\d+\] /m);
    expect(shown).toContain("对话里的称呼照人物卡写，不另起外号。");
  });

  it("只摘行首加上去的那一个：正文里本来就以 [3] 开头的那一行留着它自己的 [3]，行中间的不动", () => {
    expect(withoutIds("[1] [3] 帖子里的楼层号。\n[2] 帖子里写着 [5] 楼。")).toBe("[3] 帖子里的楼层号。\n帖子里写着 [5] 楼。");
  });
});

/**
 * **送出去那一份必须带着 id。**
 *
 * 和上面那一组**分开写，不许混进同一条用例**：那一组说「屏幕上不许有」，这一组说
 * 「送出去必须有」——混在一起，哪一头坏了都看不出是哪一头。
 *
 * 这一组守的是这一族里**最危险的那条改法**：屏幕好看了、送出去的也跟着把 id 剥掉，
 * 于是 AI 只剩名字可抓，重名的章一多就改错章，而屏幕上一切正常。
 *
 * ## 为什么非得自己造一份 ULID 的书
 *
 * `fixture.ts` 里的 id 是 `c1` / `k3` / `m1` 这种短串，而 `withoutIds` 认的是 ULID 的
 * 字形——**在那份书上它是个空操作**。2026-09-20 CONTROL 把 `renderContextList` 整个
 * 包进 `withoutIds` 试了一次：**268 条一条不红**。守送出这一侧的判据要是跑在短 id 上，
 * 它守的是一件不会发生的事。
 */
const ULID_WORK: Work = (() => {
  /*
    把夹具里那些短 id 整体换成 ULID 形状：按**整个带引号的词**替换，不碰正文里的字。
    换完再数一遍——数不对就说明这份夹具的 id 形状变了，这一组该重写而不是继续绿着。
  */
  // 4 + 4 + 18 = **26 位**，全在 Crockford base32 那 32 个字里（没有 I/L/O/U）。
  const mint = (seed: number) => `01M2${String(seed).padStart(4, "0")}G442MP7KRWJ0AWZA48`;
  let text = JSON.stringify(work);
  const shortIds = [...new Set(text.match(/"[a-z]{1,2}[0-9]{1,3}"/g) ?? [])];
  shortIds.forEach((quoted, at) => {
    text = text.split(quoted).join(`"${mint(at)}"`);
  });
  return JSON.parse(text) as Work;
})();

describe("上下文清单 · 送出去那一份照旧带着 id", () => {
  const list = buildContextList(
    ULID_WORK,
    { at: { chapterId: ULID_WORK.chapters[2].id, beatId: null } },
    null,
  );
  const sent = renderContextList(list);

  it("前提：这份夹具的 id 真的是 ULID 形状", () => {
    /*
      **这一条是上面那段话的守卫**。哪天 `mint` 或者夹具变了、id 不再是 ULID 形状，
      `withoutIds` 就又成了空操作，下面那几条会在一件不会发生的事上变绿——这一条先红。
    */
    expect(ULID_WORK.chapters[0].id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(withoutIds(sent)).not.toBe(sent);
  });

  it("每一块第一行以那一条自己的 id 开头 —— 逐块各问一次", () => {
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
        // 「当前选区」与写作简报那四块没有自己的 id——前者的两个 id 单独占一行（下面
        // 那一条问它），后者是一段拼好的字。不混进来当成漏。
        default:
          return null;
      }
    };

    /*
      **在 `renderContextList` 的结果上问，不是在 `entrySignatures` 上问。**
      头一版问的是后者，于是「把 `renderContextList` 整个包进 `withoutIds`」这条改法
      一条都不红——签名那条路没经过那一层。判据要落在**真的送出去的那一串字**上。
    */
    const blocks = sent.split("\n\n");
    let checked = 0;
    const kinds = new Set<string>();
    for (const section of list.sections) {
      for (const entry of section.entries) {
        if (!entry.included || !entry.available) continue;
        const own = idOf(entry.detail as never);
        if (own === null) continue;
        expect(
          blocks.some((block) =>
            block.split("\n").some((line) => line.startsWith(`${own} · `)),
          ),
          `送出去的文字里，「${entry.id}」那一块没有以它自己的 id 开头的行`,
        ).toBe(true);
        kinds.add(entry.detail.kind);
        checked += 1;
      }
    }
    // 真的逐块问过，而且问到了好几类——只走到一类的话这一条等于只守住了一块。
    expect(checked).toBeGreaterThan(3);
    expect(kinds.size).toBeGreaterThan(1);
  });

  it("「正在写的位置」那一块里仍然有「章 <id>」这一行", () => {
    const line = sent
      .split("\n")
      .find((one) => /^章 [0-9A-HJKMNP-TV-Z]{26}/.test(one));
    // 这一行是工具唯一能把「在选区后面接着写」翻成 id 的地方。
    expect(line, "送出去的文字里没有那一行「章 <id>」").toBeDefined();
  });

  it("屏幕那一份和送出那一份不相等，且送出那一份更长（差的正是 id）", () => {
    const shown = withoutIds(sent);
    expect(shown).not.toBe(sent);
    expect(sent.length).toBeGreaterThan(shown.length);
  });
});
