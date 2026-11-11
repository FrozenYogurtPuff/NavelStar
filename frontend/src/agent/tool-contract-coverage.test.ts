import { describe, expect, it } from "vitest";
// 合同正文，不是 fixture：仓库根 `contracts/` 下那一份由**后端生成**（它 introspect
// `agent.py` 的 `@target.tool`），所以「后端加了个工具 / 改了个名字」在这里是一条会红的
// 测试，不是一个要靠人记得的约定。
import agentToolsRaw from "../../../contracts/agent-tools.json?raw";
import { MISSES, READERS, stepDescription } from "./stepDescription";
import { GLYPH_BY_TOOL } from "./CollabRound";
import { basisLine } from "./toolSummary";

/**
 * 认工具名的那几张表，合同一改就得跟上（T7 准备单，2026-09-19）。
 *
 * ## 这一族守的是什么
 *
 * `toolNames` 和 `toolSummary` 早就有合同驱动的守卫（那两张表少一个名字当场红）。可前端
 * **还有四处按工具名分支**，一处守卫都没有：
 *
 * | 地方 | 认不出那个名字会怎样 |
 * |---|---|
 * | `stepDescription.ts` 的 `READERS` | 「过程」里那一步从几行人话变成一坨原样 JSON |
 * | `stepDescription.ts` 的 `MISSES` | 「没找到」那句特殊说法退回通用的 |
 * | `toolSummary.ts` 的 `basisPart` | 「参考了」那一排里整条不出现 |
 * | `CollabRound.tsx` 的 `GLYPH_BY_TOOL` | 步骤前面那个记号退回默认的 `▱` |
 *
 * **四处都不报错、不红**，屏幕上只是悄悄少了点东西。T7 要把 42 个工具合并成 22 个、旧名字
 * 直接消失，这四处会一起踩中——所以在改名之前先补成硬门槛。清单见
 * `.trellis/tasks/09-18-ai-tools-rework/research/t7-frontend-surface.md`。
 *
 * ## 两种表，两种问法
 *
 * - **该全的表**（`READERS`、`basisPart`）：问「合同里每个读工具都进了吗」。漏一个就是屏幕
 *   上真的少一块，所以漏的必须写进本文件里那张豁免表**并写明理由**，不能靠改判据放过。
 * - **opt-in 的表**（`MISSES`、`GLYPH_BY_TOOL`）：不在表里是正常的（有默认行为），所以反过来
 *   问「表上的名字还在合同里吗」。这是**过期豁免**那种问法，照
 *   `toolSummary.test.ts` 里 `PARAM_NOT_IN_SENTENCE` 那两条写的。
 */

const contract = JSON.parse(agentToolsRaw) as Record<string, string[]>;
const NAMES = Object.keys(contract);

/**
 * 「读工具」怎么算。
 *
 * **不按名字前缀数**（`read_` / `search_` / `find_`）：`semantic_search` 和 `check_draft` 就不
 * 符合那几个前缀，而它们都是读工具；T7 之后还会冒出 `search_manuscript` 这种新名字。
 *
 * 按**它不是什么**来定义，跨得过改名：合同里既不以 `propose_` 打头（那是提议，`stepDescription`
 * 第一句就把它们挡掉了）、又不是 `offer_directions`（给方向，既不读也不提议，
 * `agent/directions.ts` 抬头写着它为什么两边都不算）、也不是 `decide_proposals`（照作者的话对已有的提议拍板，作者 2026-10-11：
 * 它不读书里的东西，「参考了」那一排没有它可写的；逐条结局写在「过程」那一步底下，`stepDescription` 的 `READERS` 里有它）的，就是读工具。
 */
const isReadTool = (name: string): boolean =>
  !name.startsWith("propose_") &&
  name !== "offer_directions" &&
  name !== "decide_proposals" &&
  /*
    正文模型那两个（作者 10-26 再改：交接分两段）都不是读工具，「参考了」那一排没有它们可写的：写交接单是把 AI 要交出去的东西写给作者看（交接单卡在「回复」里），交给正文
    模型写是批准那一轮里照交接单写正文、记成提议。「过程」里那两步底下写什么在 `handoff.ts`（参数、回包一起读），不走 `READERS`。
  */
  name !== "draft_handoff" &&
  name !== "write_prose";

const READ_TOOLS = NAMES.filter(isReadTool);

/**
 * 今天还没进「参考了」那一排的读工具，一个名字一条理由。
 *
 * **这张表越短越好，而且只许因为「补上了」变短。** 为了让判据绿而往里加名字，等于把这道门
 * 拆了——那正是这一单要治的毛病。
 */
const NO_BASIS_LINE: Record<string, string> = {
  /*
    ~~`semantic_search`~~ **T7 R3 之后这一条没了**：两个搜索工具合成 `search_manuscript`，
    只剩一支，而那一支进得了「参考了」（`searchBasis`）。当初那条豁免写的就是「到那时一起
    定更省事」——现在定了：**按查询词报，不分模式**。「参考了」那一排列的是读到手的东西，
    关键词还是按意思找的是同一份正文；模式由「过程」里那条摘要说。
  */
  find_style_examples:
    "「参考了」列的是**这一轮读到手的东西**。它读回来的是作者自己写过的几块正文，拿来学写法的样子，不是这一轮据以下结论的材料；" +
    "~~返回形状里没有章的身份~~（第 2e 步起每块带章 id、全书第几章和段号），要不要在这一排里按章各占一格还没定，" +
    "不是这一单的事（`research/b8-step-descriptions.md`）。",
  /*
    ~~`read_writing_rules`：不指向作者能点开的东西，进不了~~——作者 2026-10-14：「读取技能的话，也要添加到 参考了 的那些小标记里」。
    它和 `read_skill` 读「写作守则」是同一份，现在进了：「写作守则（技能）」，点了跳到「过程」里那一步（同这一排别的标签）。
  */
  read_skill:
    "**进了「参考了」，只是不走 `basisLine` 这一层**（作者 2026-10-14）：标签的名字要的是回包里的技能名，不是 AI 传进来的那一格" +
    "（文件夹名或名字都认），而 `basisLine` 只看参数。那一格由 `basisSources` 从 `ToolTrace.skillName` 取（`rounds.ts` 造段时从" +
    "原样回包上取一次），判据在 `toolSummary.test.ts`「读技能进「参考了」」那一组。~~不指向作者能在书里点开的东西，进不了~~。",
  check_draft:
    "它不是「读了什么」而是「检查了什么」——读到的是草稿本身加几张卡，而草稿此刻就在作者" +
    "眼前。它的结果已经在提议卡上逐条画着了（`draftIssues.ts`），在「参考了」里再列一次是" +
    "同一件事说两遍。",
};

/** 按合同里的参数名凑一份**形状对得上**的 args。值本身不要紧，探针只问「出不出得来那一行」。 */
function argsFor(name: string): Record<string, unknown> {
  const listed: Record<string, unknown> = {};
  for (const param of contract[name]) {
    // 几个已知要数组 / 数字的，给对类型——给个字符串的话那一支会当成坏参数，
    // 探针就会把「类型喂错了」错报成「这个工具没进表」。
    if (param.endsWith("_ids")) listed[param] = ["t1"];
    // 段号、条数这些是**数字**。喂字符串的话那一支会当成坏参数、整行不出——探针就会把
    // 「我把类型喂错了」错报成「这个工具没进表」（`read_chapter` 当场被这么误报过一次）。
    else if (param === "limit" || param.startsWith("paragraph_")) listed[param] = 3;
    // 读章索引的章号（第 1b 步）同上：是数字。
    else if (param === "from_chapter" || param === "to_chapter") listed[param] = 3;
    // 未回收的事：到第几章为止、最近回收的几件（第 2b 步）同上：是数字。
    else if (param === "up_to_chapter" || param === "recent_resolved") listed[param] = 3;
    else if (param === "from_round" || param === "to_round") listed[param] = 3;
    else if (param === "directions") listed[param] = [{ id: "d1", title: "一个方向", note: "" }];
    else listed[param] = "k1";
  }
  return listed;
}

const noLookup = () => null;
const noCardLookup = () => null;
const noDescendants = () => null;

describe("认工具名的那几张表 · 合同一改就得跟上", () => {
  it("合同不是空的 —— 空合同会让下面每一条静静地全绿", () => {
    // 下面每一条都在遍历合同。合同读不进来（`?raw` 拿到空串、路径写错、解析出个 `{}`）时
    // 它们一条都不会红，只会一声不吭地跳过去。先把这件事拦住。
    expect(NAMES.length).toBeGreaterThan(20);
    expect(READ_TOOLS.length).toBeGreaterThan(5);
    // 「读工具」这个定义本身也要守：它要是把提议工具也算了进来，下面几条会开始要求
    // `propose_*` 进读工具的表，报文会指向完全错误的方向。
    expect(READ_TOOLS.every((name) => !name.startsWith("propose_"))).toBe(true);
    expect(NAMES.some((name) => name.startsWith("propose_"))).toBe(true);
  });

  it("READERS：合同里每个读工具都认得，认不出的会把原样 JSON 印到屏幕上", () => {
    /*
      两道一起断，少一道都不算数：

      1. **键在不在**——直接问表，红的时候报文里就是缺的那个名字；
      2. **真的没落到兜底那一支**——只问键的话，把 `READERS` 的某一条改成
         `() => null` 它照样绿，而屏幕上那一步会变成空的。这一道喂一份
         `found: false` 的结果：认得的工具走 `MISSES` / `missedLines`，说的是那句原因；
         认不出的工具会把整份 JSON 缩进了印出来。**看结果里有没有 `"found"` 这个键名**
         就分得开这两种。
    */
    const missing = READ_TOOLS.filter((name) => READERS[name] === undefined);
    expect(
      missing,
      `这几个读工具在合同里，却不在 \`READERS\` 上：「过程」里那一步会把后端返回的 JSON ` +
        `原样印给作者。给它们各写一段挑字段的人话（照 \`stepDescription.ts\` 里现成那几个）。`,
    ).toEqual([]);

    const dumped = READ_TOOLS.filter((name) => {
      const said = stepDescription(name, JSON.stringify({ found: false, reason: "查不到这张卡" }));
      return said !== null && said.includes('"found"');
    });
    expect(
      dumped,
      "这几个读工具把原样 JSON 印出来了——名字在表上，但走的是认不出那一支。",
    ).toEqual([]);
  });

  it("MISSES：表上的名字得还在合同里、而且得是 READERS 认得的（opt-in 表，问的是过期）", () => {
    /*
      遍历方向是**表 → 合同**，不能反过来：不在 `MISSES` 里是正常的（用通用那句就够），
      反过来问会要求每个读工具都造一句特殊说法。

      第二问是这张表独有的：`stepDescription` 里 `MISSES` 排在 `READERS` **后面**——认不出的
      工具在上一支就返回原样 JSON 了，根本走不到这里。所以一个不在 `READERS` 里的名字留在
      `MISSES` 上，是一条永远执行不到的说法。
    */
    for (const name of Object.keys(MISSES)) {
      expect(NAMES, `\`MISSES\` 上有 ${name}，可它已经不在合同里了——删掉这一条`).toContain(name);
      expect(
        READERS[name],
        `\`MISSES\` 给 ${name} 写了一句特殊的「没找到」，可 \`READERS\` 不认得它——` +
          `\`stepDescription\` 在上一支就返回原样 JSON 了，这句话永远走不到`,
      ).toBeDefined();
    }
  });

  it("basisPart：合同里每个读工具都进「参考了」，进不了的写在豁免表上并说明为什么", () => {
    /*
      走 `basisLine`（`basisPart` 没导出，也不必导出：屏幕上读的就是 `basisLine` 这一层）。
      喂一份形状对得上合同的 args，问「这一行出不出得来」。

      **豁免表上的每一条都得带理由**，理由写在 `NO_BASIS_LINE` 里，和 `l8-lock-audit.md`
      那份账同一个写法：未覆盖可以有，糊过去不行。
    */
    const silent = READ_TOOLS.filter(
      (name) =>
        basisLine(name, argsFor(name), noLookup, noLookup, noCardLookup, noLookup, noDescendants, null) ===
        null,
    );
    const unexplained = silent.filter((name) => NO_BASIS_LINE[name] === undefined);
    expect(
      unexplained,
      `这几个读工具在合同里，「参考了」那一排却不会出现它们：要么在 \`basisPart\` 里补一支，` +
        `要么把它连同理由写进 \`NO_BASIS_LINE\`。`,
    ).toEqual([]);
  });

  it("NO_BASIS_LINE：豁免表上不许有合同上没有的名字，也不许有其实已经补上的 —— 那是过期的豁免", () => {
    // 两个方向都要问。少了第二问，某一支补上之后豁免会一直挂在那儿，
    // 下一个人读到的是「这个工具没有参考了那一行」，而事实已经变了。
    for (const name of Object.keys(NO_BASIS_LINE)) {
      expect(NAMES, `\`NO_BASIS_LINE\` 上有 ${name}，可它已经不在合同里了——删掉这一条`).toContain(
        name,
      );
      expect(
        basisLine(name, argsFor(name), noLookup, noLookup, noCardLookup, noLookup, noDescendants, null),
        `\`NO_BASIS_LINE\` 说 ${name} 进不了「参考了」，可它现在进得去了——删掉这条豁免`,
      ).toBeNull();
    }
  });

  it("GLYPH_BY_TOOL：表上的名字得还在合同里（opt-in 表，问的是过期）", () => {
    /*
      不问反方向：没挑记号的工具落到默认的 `note`，那是正常的。这里只拦「后端改了名，
      这张表还留着旧名字」——那时屏幕上那个记号会悄悄退回默认的 `▱`，一条测试都不会红。
      T7 把 `search_text` 合成 `search_manuscript` 时，红的就是这一条。
    */
    for (const name of Object.keys(GLYPH_BY_TOOL)) {
      expect(
        NAMES,
        `\`GLYPH_BY_TOOL\` 上有 ${name}，可它已经不在合同里了——记号会悄悄退回默认的 ▱`,
      ).toContain(name);
    }
    // 那条 `propose_` 前缀判断也得还管用：合并之后新名字仍以 `propose_` 打头（今天 11 个），
    // 哪天不是了，提议那一族的 ✦ 会一起消失。
    expect(NAMES.filter((name) => name.startsWith("propose_")).length).toBeGreaterThan(0);
  });
});
