import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider, useSession, type Session } from "../session";
import { work } from "../fixture";
import { COMPOSING } from "../ime.testkit";
import { markClass } from "../diff";
import { CHARACTER_COUNT_RULE, manuscriptCharacterCount, manuscriptParagraphRanges } from "../manuscript";
import { UNVOLUMED_TITLE } from "../model";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { ContextEntry } from "../contextList";
// 真算法：上面那个 `vi.mock` 只换掉 `buildContextList`，其余照 `...actual` 透过去。
// 判据要的就是「送出去的那一块」本身，自己在测试里另拼一份就不是同一件事了。
import { entrySignatures } from "../contextList";
import type { Chapter, PlanNode, Work } from "../types";
import { discardWithoutNote, enterLiveThread, findCardJump, findCardJumps, getCardJump, getCardJumps, queryCardJump, selectManuscriptRange, storedThreadWithProposals } from "../test-setup";
import { UNSAVED_BEFORE_ASK } from "../agent/CollabThread";
// 那一栏的说明只有一份：判据照它取，不在测试里另抄一句。
import { RULES_EXPLANATION } from "../settings/panel";
import { RETRY_SAVE_ACTION } from "../packages/library";
import { CARET_CLOSED, CARET_OPEN } from "../ui";
import { recordScrolls, restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { changedEntries, sectionSummaries, sendableCount } from "./VariantAWrite";
// 落点那个数只有一份：判据照它算，不在测试里另写一个 10。
import { LANDING_MARGIN } from "../agent/roundTracking";
import { railButton, railLabel } from "./railTestKit";
import { withoutBase } from "../test-fixtures/withoutBase";

/**
 * 关联正文 fills backwards until the word budget runs out, and the budget is a
 * module constant the panel does not take as a prop. A chapter's word count is
 * derived from its text — the backend computes it and never stores it — and
 * the sample book's text is a few hundred characters standing in for a novel,
 * so under the default 4000 nothing is ever left out and the boundary stops
 * being exercised. Tests that need a chapter dropped say so here instead of
 * having the fixture claim a length its text does not have.
 */
const budget = vi.hoisted(() => ({ words: undefined as number | undefined }));

/**
 * 纲目的字数，用和产品代码同一把尺（`/\s/g`，不数空白）。
 *
 * 别换回 `.length`：样例书卷一那段纲目里有一个换行，两把尺差 1（36 / 35）。
 */
const outlineWords = (text: string) =>
  manuscriptCharacterCount(text, 0, text.length);

/**
 * 整段「关联参考资料」换成手捏的几条，直接喂给渲染层。
 *
 * 「`reason` 是空串、`detail.useWhen` 却有字」这个组合真实数据里出不来——两端都是
 * 同一句 `material.useWhen ? \`用于…\` : ""` 算出来的，有 `useWhen` 就一定有
 * `reason`。可那正是这一行要问的形状：印出来的到底是 `reason` 本身，还是有人就地拿
 * `useWhen` 又拼了一遍。只有捏一条才问得出来，所以留这个口子。
 *
 * 是**换掉**不是追加：另外那两条真资料各自带着自己的「用于…」，留着的话「这一行整个
 * 不出现」就没法验了。
 */
const handMade = vi.hoisted(() => ({
  materials: null as ContextEntry[] | null,
}));

/**
 * 逼 `chapterHeading` 交出一个真实数据里出不来的形状。
 *
 * `chapterHeading` 的返回类型允许 `number: ""`（`model.ts:1337`，那一章根本不在这个
 * 作品里的时候），可正文抬头这一屏永远走不到那一支：`useChapter` 的章就是从
 * `session.planWork` 里查出来的，查得到才有得画。**但契约允许的形状，调用方就得接
 * 得住**——空号那一行画出来是一个「第章」，那是屏幕上一句读不通的话。
 *
 * 同 `handMade`：只有捏一个才问得出来，所以留这个口子。缺省不生效，走真函数。
 */
const heading = vi.hoisted(() => ({
  forced: null as { id: string; number: string; name: string } | null,
}));

vi.mock("../model", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../model")>();
  return {
    ...actual,
    chapterHeading: (
      ...args: Parameters<typeof actual.chapterHeading>
    ): ReturnType<typeof actual.chapterHeading> => {
      // 只捏**指名那一章**：全捏的话侧栏八行印的是同一个名字，连「点开青绫纸」
      // 这一下都点不动了。
      const forced = heading.forced;
      if (forced === null || forced.id !== args[1]) {
        return actual.chapterHeading(...args);
      }
      return { number: forced.number, name: forced.name };
    },
  };
});

vi.mock("../contextList", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../contextList")>();
  return {
    ...actual,
    buildContextList: (
      ...args: Parameters<typeof actual.buildContextList>
    ): ReturnType<typeof actual.buildContextList> => {
      const [source, focus, nowId, options = {}] = args;
      const list = actual.buildContextList(source, focus, nowId, {
        ...options,
        ...(budget.words === undefined ? {} : { wordBudget: budget.words }),
      });
      const swap = handMade.materials;
      if (swap === null) return list;
      return {
        ...list,
        sections: list.sections.map((section) =>
          section.id === "material" ? { ...section, entries: swap } : section,
        ),
      };
    },
  };
});

afterEach(() => {
  budget.words = undefined;
  handMade.materials = null;
  heading.forced = null;
});

/**
 * 滚动探针打的是 `Element.prototype`，不还回去下一个文件也在打过桩的原型上跑。
 * 没开探针的用例调它也没事——它认得「本来就没打过」。为什么这么打桩、断言该断
 * 什么，都写在 `./scrollProbe` 开头。
 */
afterEach(restoreScrollProbe);

/**
 * 创作页，光标停在第三章。
 *
 * 这个文件问的几乎全是「此刻是什么时候」「清单里带出了什么」，两者都跟着光
 * 标走：第三章由计划节点标为「青绫抵司」。以前作品打开时正好停在那里，这个
 * 前提是白送的；现在初始选中从作品推导、落在第一章，所以把它写明。
 */
function openWrite() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  goToChapter("青绫纸");
  // ⑤-3c 起开页停在目录：这个文件问的是清单、卡、字数，先进正在说的那一条（理由见 `test-setup`）。
  enterLiveThread();
}

/** The badge names the time; the panel behind it explains where it came from. */
function openBadge() {
  const badge = screen.getByRole("button", { name: /^当前故事时间：/ });
  fireEvent.click(badge);
  return badge;
}

/** The badge no longer lists moments inline; it opens the timeline picker. */
function overrideWith(title: string) {
  const panel = screen.getByRole("dialog", { name: "选择当前故事时间" });
  fireEvent.click(within(panel).getByRole("button", { name: /改用别的时间点/ }));
  const dialog = screen.getByRole("dialog", { name: "本轮改用哪个时间点" });
  fireEvent.click(within(dialog).getByRole("button", { name: `选择 ${title}` }));
}

/**
 * 创作页侧边栏两段自上而下的次序：协作 → 正在参考。B8-3 起「协作」不是一段了，是占满这一栏的那一格，没有标题条、
 * 不能折（作者 2026-09-15 第 4 条，D63）；~~「正在参考」一段在它下面~~ B8-4 起它收进了正在说的那一条最后的「下一轮」卡
 * （D64），侧栏上一段都没有了。
 *
 * **这是个决定，不是巧合。** 次序是作者定的（原话：「协作放在上面，正在参考放在
 * 下面」）。中间原来还夹着「变更清单」那一格，理由是三段连起来读成一句话——说了什么
 * → 提出了什么 → 依据是什么；那一格 2026-09-09 整格撤了（作者原话：「现在三个页面上
 * 共享页边协作的内容，协作清单都撤掉」），清单面板今天只在正文页边那张 `propose_*`
 * 卡上，所以那条「读成一句话」的理由跟着作废，上下两头贴到了一起。
 *
 * 这一条在这里，是为了让下一次改次序成为一次**明写出来的改动**，而不是谁顺手调了个
 * 顺序、两千条照样全绿。
 *
 * 认段落靠 `section > button[aria-expanded]` 这条直属链：侧边栏里带开合状态的按钮
 * 不止标题条一种（「协作」那一段身体里的 `CollabThread` 自己也有），所以不能只按
 * `aria-expanded` 泛筛。次序读的是文档序，也就是作者从上往下看见的那个顺序。
 *
 * 世界观页与故事计划页今天挂的是同一对段落，次序由 `协作与正在参考 · 三个页面都挂`
 * 那一族各自钉；这一条只管创作页。
 */
/** 提议条那一框里的「退出审阅」（胶囊上那颗，或收起时那一行上那颗）。横幅上那颗同名（作者 11-17「记得统一叫退出审阅」），按所在的地方分。 */
const barExit = (): HTMLElement | null => {
  const shell = document.querySelector<HTMLElement>("[data-proposal-bar]");
  return shell === null ? null : within(shell).queryByRole("button", { name: "退出审阅" });
};
/** 协作标签顶上那一条横幅（「正在审阅提议 · 退出审阅」）。 */
const previewBanner = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>("[data-preview-banner]");
  if (found === null) throw new Error("横幅不在");
  return found;
};

describe("创作页侧边栏 · 段落次序", () => {
  it("侧栏上只有协作那一格：没有能折的标题条；「正在参考」收进了正在说的那一条最后的「下一轮」卡", () => {
    openWrite();

    const sidebar = screen.getByRole("complementary", { name: "统一侧边栏" });
    const headers = Array.from(
      sidebar.querySelectorAll<HTMLElement>(
        ":scope > div > section > button[aria-expanded]",
      ),
    );

    // 标题条的可访问名是标题 + 提示 + 角标连起来的一整串，所以按标题**那一个节点**
    // 取字。取不到就当场抛：哪一段被改了名要在这里炸出来，不许退化成「随便比个还在
    // 的字」。
    const titles = headers.map(
      (header) => within(header).getByText(/^(协作|正在参考)$/).textContent,
    );

    // ~~["协作", "正在参考"]~~——B8-3（D63）：「协作」没有标题条了；B8-4（D64）：「正在参考」收进了「下一轮」卡。
    expect(titles).toEqual([]);
    expect(within(sidebar).queryByRole("button", { name: /^协作/ })).toBeNull();
    // 「下一轮」卡在正在说的那一条里（作者 11-14（单子 order-collab-layout-abcf · B） 起默认收着，摊开才画）。
    openNextRound();
    // ~~卡在正在说的那一条里~~——第二期 2d：上下文是盖在整页上的弹窗（不在协作栏里）。
    expect(sidebar).not.toContainElement(screen.getByRole("dialog", { name: "上下文" }));
  });

  it("右侧栏顶上不再有「页边协作」那一条", () => {
    openWrite();

    // 作者 2026-09-16 第二轮验收：「右侧顶栏页边协作这一条删掉」。四个字、底下那条
    // `border-b`、为空横幅留的那一格一起走；`header` 现在就是 `ChangePreviewBanner`
    // 本身，没有预览时它 `return null`，`UnifiedSidebar` 那句光秃秃的 `{header}` 于是
    // 什么都不出。反过来钉住：谁把这条抬头加回来，这一条就红。
    const sidebar = screen.getByRole("complementary", { name: "统一侧边栏" });
    expect(within(sidebar).queryByText("页边协作")).toBeNull();
    // 连那条空横线也不许剩下：抬头那一块是侧边栏的直接子 div，自带 `border-b`。
    // （本页 `sections={[]}`，所以段落那一层带 `border-b` 的容器根本不渲染。）
    expect(sidebar.querySelector(":scope > div.border-b")).toBeNull();
  });
});

describe("结构树 · 章字数跟着手上的草稿走", () => {
  /**
   * 作者 2026-09-09 对着 dev server 实测报的：打字的时候左栏那一章的字数不动。
   *
   * 原因是那一行读的是 `item.wordCount`——服务端算完存在作品树上的那个数，一次编辑
   * 到落库之间它一直是旧的。它底下节拍那一行从来都是现算的，所以同一栏里一行活一行死。
   *
   * 这一条同时钉两件事，因为它们是同一个改动的两半：**数的是手上那份草稿**（打完字
   * 当场变），**用的是节拍那一行同一把尺**（不计空白）。只钉前一半的话，把它改成
   * 「现算但连空白一起数」照样绿，而那就又是两个口径了。
   */
  it("往正文里打字，左栏那一章的字数当场跟着动", () => {
    const chapter = work.chapters.find((item) => item.title.includes("青绫纸"));
    if (chapter === undefined) throw new Error("样例书里没有第三章");

    openWrite();
    // 打字之前就已经是「不含空白的字数」，不是服务端那个 `text.length`。
    expect(chapterWordCount("青绫纸")).toBe(
      chapter.text.replace(/\s/g, "").length,
    );

    const editor = screen.getByRole("textbox", { name: "章节正文" });
    const typed = `${chapter.text}\n\n落款那一行还没写。`;
    editor.textContent = typed;
    fireEvent.input(editor);

    expect(chapterWordCount("青绫纸")).toBe(typed.replace(/\s/g, "").length);
  });
});

/**
 * 151-FE（浏览器回归里看到的）：在第 1 章末尾打一句，抬头、左栏、大纲的字数都跟着变，右栏「正在参考 →
 * 关联正文」那一章还停在打字之前的数，切页不变，要退回书架重开才对上。
 *
 * 那个数是 `contextList.ts` 的 `chapterWords` 给的，而它**先读服务端载入时算好的 `wordCount`**，只有
 * `wordCount` 为 0 才去数正文——打了字，`wordCount` 不会变。抬头和左栏读的是屏幕上的正文，两边就分了家。
 */
describe("字数 · 右栏「关联正文」和抬头是同一把尺", () => {
  const added = "回归测试补一句。";

  it("往正文里打字，右栏「关联正文」那一章的字数跟着动，和抬头那个数一样", () => {
    openWrite();
    openNextRound();
    const before = headerWordCount("青绫纸");

    const editor = screen.getByRole("textbox", { name: "章节正文" });
    editor.textContent = `${editor.textContent ?? ""}\n\n${added}`;
    fireEvent.input(editor);

    const after = headerWordCount("青绫纸");
    expect(after).toBe(before + added.length);
    expect(
      within(row("第3章 青绫纸（当前章）")).getByText(`${after} 字`),
    ).toBeInTheDocument();
  });

  /**
   * 更要紧的那一半：数旧的时候，发给 agent 的那一章正文是不是也旧。照作者的顺序走——打字、等它存上、
   * 再按发送——然后看出到线上的上下文清单里有没有刚打的那一句。
   */
  it("打字、存上、再发送：送出去的「关联正文」里就是刚打的那一句", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    editor.textContent = `${editor.textContent ?? ""}\n\n${added}`;
    fireEvent.input(editor);
    // 等防抖把正文发出去、回来——作者看到的是顶栏「已保存」之后才按的发送。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(
      calls.some((call) => call.method === "PUT" && call.url.endsWith("/text")),
    ).toBe(true);

    expect(await sentContextText(calls)).toContain(added);
  });
});

describe("字数 · 抬头和侧栏是同一把尺", () => {
  /**
   * 作者 2026-09-09 对着 dev server 实测报的：「侧边栏和正文标题栏旁边的章节字数
   * 对不上」。
   *
   * 差的不是热更新，是**两把尺**：侧栏那一行走 `manuscriptCharacterCount`（不计
   * 空白），抬头写的是 `text.length`（空格、换行全算）。两边读的是同一份文本，所以
   * 正文里空白越多，两个数差得越远——一章分十段，光换行就差出十个字。
   *
   * 跟过来的是抬头不是侧栏：不计空白那把尺才让一章报的数等于它各节拍报的数之和。
   *
   * 这一条**必须用带空行的正文**：正文里一个空白都没有的话两把尺算出来一样，断言就
   * 恒成立，那是一道永远绿的假闸门。下面第一句 `toBeLessThan` 就是钉这件事的。
   */
  it("正文里有空行和换行的时候，抬头报的数和侧栏那一行一模一样", () => {
    openWrite();

    const editor = screen.getByRole("textbox", { name: "章节正文" });
    const typed = "雨停了。\n\n他把信摊开。\n\n  青绫纸，旧年的。\n";
    editor.textContent = typed;
    fireEvent.input(editor);

    const bare = typed.replace(/\s/g, "").length;
    expect(bare).toBeLessThan(typed.length);

    expect(headerWordCount("青绫纸")).toBe(bare);
    expect(headerWordCount("青绫纸")).toBe(chapterWordCount("青绫纸"));
  });

  it("抬头那个字数、侧栏那一章的字数：悬停说怎么数（作者 10-21 转来的使用意见第 10 条：「196 字」是怎么数的）", () => {
    openWrite();
    const heading = screen.getByRole("heading", { name: "青绫纸" });
    // 只认写着字数的那一格本身（最里面那一层）：它和「今日 +N」包在同一层里（CHAPTERSTATE 第 2 节）。
    const header = [...(heading.parentElement?.querySelectorAll("span") ?? [])].find(
      (one) => one.childElementCount === 0 && /^\d+ 字$/.test(one.textContent ?? ""),
    );
    expect(header).toHaveAttribute("title", CHARACTER_COUNT_RULE);
    const structure = screen.getAllByRole("complementary")[0];
    const row = within(structure).getByText("青绫纸").closest("button");
    expect(row?.children[3]).toHaveAttribute("title", CHARACTER_COUNT_RULE);
  });
});

describe("字数 · 没有字数就不出现那一格", () => {
  /**
   * 作者 2026-09-09 实测：「没有字数的时候不显示 -」。
   *
   * 撤掉的是**那一格**，不是把它印成空串：空串是一个没有字的元素，屏幕上看不出来，
   * 读屏器那边照样报得出一格来。所以这里数的是格数，不是最后一格里印着什么。
   *
   * 抬头那个「0 字」不在这一族里：作者反对的是那根破折号，不是数字 0。抬头上「0 字」
   * 是一句读得出来的话，侧栏上一根孤零零的「—」不是。
   */
  it("一个字都没有的章，行末那一格整个不渲染", () => {
    openWrite();

    const structure = screen.getAllByRole("complementary")[0];
    const row = within(structure).getByText("南市").closest("button");
    if (row === null) throw new Error("章名「南市」不在一颗按钮里");

    // 记号、编号、章名——三格，没有第四格。
    expect(row.children.length).toBe(3);
    expect(row.textContent).not.toContain("—");
  });

  /**
   * 节拍那一行跟着同一条规矩走：章那一行报不报数、节拍这一行报不报数，是同一件事
   * （「同一份文本、同一把尺」不只管数怎么算，也管什么时候不报）。
   *
   * 这一格的两个 0 从前也没有分别——没有范围的节拍和有范围但一个字没写的节拍，印的
   * 都是同一根「—」，所以撤掉它没有抹掉任何今天分得开的区别。
   */
  it("把一章清空，它底下节拍那几行的数也跟着不见", () => {
    openWrite();
    expect(
      screen.getByRole("button", { name: /^节拍「未拆的信」字数 \d+$/ }),
    ).toBeInTheDocument();

    const editor = screen.getByRole("textbox", { name: "章节正文" });
    editor.textContent = "";
    fireEvent.input(editor);

    // 节拍还在——不见的只是那一格数。
    const beatRow = screen.getByText("未拆的信").parentElement;
    if (beatRow === null) throw new Error("节拍「未拆的信」没有外层");
    expect(
      screen.queryByRole("button", { name: /^节拍「未拆的信」字数/ }),
    ).toBeNull();
    // 只看这一行。~~侧边栏别处还有一颗印着「—」的按钮（「确认添加节奏」）~~——
    // 那一颗 2026-09-09 也改掉了（见下一条），侧栏上现在一根都不剩；范围仍旧收在
    // 这一行上，是因为这一条问的是「这一行的那一格没了」，不是「全屏没有破折号」。
    expect(beatRow.textContent).not.toContain("—");
  });

  /**
   * 「确认添加节奏」那一颗，空着的时候印的也是一根「—」。作者裁的是同一件事：一根
   * 旁边没有任何字说明它在说什么的破折号，读不出意思。
   *
   * 处理跟上面两处**不一样**：那两格是整格不画，这一颗**按钮本身不撤**——撤了这一
   * 行的宽度会跟着输入框里有没有字左右跳。改成一直是 ✓，~~空着的时候 `disabled` 淡
   * 着：能不能按看颜色和光标，不看记号变形。~~
   *
   * 淡色那一半同一天就被作者往前推掉了（~~「当且仅当添加节奏hover，并且上方输入文字
   * 后，对勾符号才可见。」~~ 悬停那一半 2026-09-11 又被作者推翻，见下一族）：空着的
   * 时候它是**藏着**的，不是淡着的，`disabled` 那条样式再也显不出来——这一半到今天
   * 没变。下面那一族钉的是新规矩。这一条留着的仍旧是它本来问的那件事——**那颗按钮里
   * 印的不是一根「—」**，而且它按不下去。
   *
   * 标题里原来写的是「一颗淡的 ✓」，淡色那一半作废那天就已经不对了；这一条也不断
   * 「藏着」（那是下一族的事），所以标题只说它断了的那两件。
   */
  it("「确认添加节拍」空着的时候印的是 ✓，不是一根「—」，而且按不下去", () => {
    openWrite();

    const confirm = screen.getByRole("button", { name: "确认添加节拍" });
    expect(confirm).toBeDisabled();
    expect(confirm.textContent).not.toContain("—");
    expect(confirm.textContent).toContain("✓");
  });
});

// ---------------------------------------------------------------------------
// 章那一行的 ▼：收起 / 展开节拍
// ---------------------------------------------------------------------------

/**
 * 作者 2026-09-14：「结构树里章旁边的 ▼ 开关，点了收不起节拍。要能点一下收起、再点展开。」
 *
 * **本来就坏，不是 fe-feedback-01 把 ▼ 改小弄坏的**：那一次只动了 ▼ 的字号；HEAD（bef9f08）里章那
 * 一行点下去只切章，节拍只看「是不是当前章」，从来没有收起这回事（`ui.tsx` 的 `CARET_OPEN` 头上当
 * 时写着它「not a fold mark」）。
 *
 * 变异：`StructureTree` 里节拍那一块的条件去掉 `beatsFoldedFor !== item.id`（= 回到 HEAD 的形态）
 * → 第一下点完节拍还在，这一条红。
 */
describe("章那一行的 ▼：点一下收起节拍，再点展开", () => {
  const structure = () => screen.getAllByRole("complementary")[0];
  const currentRow = () => {
    const found = within(structure()).getByText("青绫纸").closest("button");
    if (found === null) throw new Error("「青绫纸」那一行不在一颗按钮里");
    return found;
  };
  const beatControls = () =>
    within(structure()).queryAllByRole("button", { name: /^更改节拍「/ });
  const addBeatField = () => within(structure()).queryByRole("textbox", { name: "添加节拍" });

  it("点当前章那一行：节拍收起、▼ 变 ►；再点一下回来——章一直是这一章", () => {
    openWrite();
    // 地基：光标在青绫纸，它底下有节拍。
    expect(beatControls().length).toBeGreaterThan(0);
    expect(currentRow()).toHaveAttribute("aria-expanded", "true");
    expect(currentRow().textContent).toContain(CARET_OPEN);

    fireEvent.click(currentRow());

    expect(beatControls()).toHaveLength(0);
    expect(addBeatField()).toBeNull();
    expect(currentRow()).toHaveAttribute("aria-expanded", "false");
    expect(currentRow().textContent).toContain(CARET_CLOSED);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");

    fireEvent.click(currentRow());

    expect(beatControls().length).toBeGreaterThan(0);
    expect(addBeatField()).not.toBeNull();
    expect(currentRow()).toHaveAttribute("aria-expanded", "true");
  });

  it("收着切到别的章：那一章是展开的；切回来也是展开的", () => {
    openWrite();
    fireEvent.click(currentRow());
    expect(addBeatField()).toBeNull();

    goToChapter("入司");
    expect(addBeatField()).not.toBeNull();

    goToChapter("青绫纸");
    expect(addBeatField()).not.toBeNull();
    expect(currentRow()).toHaveAttribute("aria-expanded", "true");
  });
});

// ---------------------------------------------------------------------------
// 添加节奏那颗 ✓ 什么时候看得见
// ---------------------------------------------------------------------------

/**
 * ~~作者 2026-09-09 实测：「当且仅当添加节奏hover，并且上方输入文字后，对勾符号才可
 * 见。」——两个条件同时成立才显形，四格里只有一格是可见的：~~
 *
 * ~~| 悬停在那一行 | 有字：**可见** | 没字：不可见 |~~
 * ~~| 没有悬停     | 有字：不可见   | 没字：不可见 |~~
 *
 * **作者 2026-09-11 把悬停那一半推翻了**：「只要添加节拍这里有字，右侧就要显示对勾。
 * 去掉hover判断机制。」——四格塌成两格，悬停不再是条件：
 *
 * | 上面有字（trim 之后）  | **看得见**，按得下          |
 * | 上面没字（含全是空格） | `invisible`，而且 `disabled` |
 *
 * ## 判据为什么钉的是 class，不是 `toBeVisible()`
 *
 * jsdom 不跑 Tailwind：`invisible` 这一类在这里连一条 CSS 规则都不存在，`toBeVisible()`
 * 对着它永远说「看得见」。所以这里钉的是**这一格该带哪几个类**。
 *
 * **每一条都顺手断一句「class 里没有任何 `group-hover:`」**：悬停那一支是被推翻的规矩，
 * 有人把它原样加回来（`invisible` 打底、`group-hover:visible` 翻出来），只断「有字时不
 * 带 `invisible`」是不够的——「没字」那一格的断言对那一套照样绿。
 *
 * ## 为什么是 `invisible` 而不是不渲染
 *
 * 同 `:274` 那一条：撤掉这颗按钮，这一行的宽度会跟着输入框里有没有字左右跳。藏是藏
 * 起来，位置照占。
 *
 * ## 键盘那条路
 *
 * ~~`visibility: hidden` 的元素**不在 Tab 序里**——所以 ✓ 藏起来的时候，键盘根本走不
 * 到它（这一点和 `:230` 那颗删除按钮不一样，那颗用的是 `opacity-0`，藏着也还能聚
 * 焦）。加节奏于是只剩输入框里那一下回车这一条路，它断了就是整条路断了，所以它自己
 * 有一条判据。~~ 2026-09-11 之后有字的时候 ✓ 看得见、在 Tab 序里，键盘走得到它了；没
 * 字的时候它不在 Tab 序里，可那时它本来就按不下去。输入框里那一下回车照旧是最短的那
 * 条路——它断了，作者每加一拍都得伸手去点——所以它自己仍有一条判据。
 */
describe("添加节拍那颗 ✓ · 上面有字就看得见，悬停不管", () => {
  /** 输入框和它右边那颗 ✓。 */
  function beatAddRow() {
    const input = screen.getByRole("textbox", { name: "添加节拍" });
    const confirm = screen.getByRole("button", { name: "确认添加节拍" });
    return { input, confirm };
  }

  it("上面没字：藏着，按不下去", () => {
    openWrite();
    const { confirm } = beatAddRow();

    // 还在 DOM 里——藏是藏起来，不是撤掉。
    expect(confirm).toBeInTheDocument();
    expect(confirm.className.split(" ")).toContain("invisible");
    expect(confirm).toBeDisabled();
    expect(confirm.className).not.toContain("group-hover:");
  });

  it("上面有字：直接看得见，不等悬停", () => {
    openWrite();
    const { input, confirm } = beatAddRow();

    fireEvent.change(input, { target: { value: "新的一拍" } });

    // 这一格没有「没悬停所以还藏着」这回事了：底子上就不带 `invisible`。
    expect(confirm.className.split(" ")).not.toContain("invisible");
    expect(confirm).toBeEnabled();
    // 被推翻的那一支：任何一个 `group-hover:` 都不许回来。
    expect(confirm.className).not.toContain("group-hover:");
  });

  /**
   * 「有字」用的必须是和 `disabled` **同一句**判断（`newBeatTitle.trim() !== ""`）。
   * 一个 trim 一个不 trim 的话，敲三个空格就会出现「看得见、按下去没反应」的一颗
   * ✓——比一直藏着更糟。
   */
  it("敲几个空格不算有字：看不看得见和能不能按是同一句判断", () => {
    openWrite();
    const { input, confirm } = beatAddRow();

    fireEvent.change(input, { target: { value: "   " } });

    expect(confirm).toBeDisabled();
    expect(confirm.className.split(" ")).toContain("invisible");
    expect(confirm.className).not.toContain("group-hover:");
  });

  /**
   * **键盘最短的那条路不许断。** 有字时 ✓ 虽然看得见、Tab 走得到，可作者敲完一拍的名
   * 字，手在键盘上，回车才是他会按的那一下。
   */
  it("输入框里回车照样加得上节奏", () => {
    openWrite();
    const { input } = beatAddRow();

    fireEvent.change(input, { target: { value: "新的一拍" } });
    fireEvent.keyDown(input, { key: "Enter" });

    const structure = screen.getAllByRole("complementary")[0];
    expect(within(structure).getByText("新的一拍")).toBeInTheDocument();
    // 加完输入框自己清空，下一拍接着敲。
    expect((input as HTMLInputElement).value).toBe("");
  });
});

// ---------------------------------------------------------------------------
// 正文抬头拆成三行
// ---------------------------------------------------------------------------

/**
 * 作者 2026-09-09 实测：「第X章字样移动到上一行。卷一下面添加一行「第X章」，与卷一
 * 一样为淡色字迹。字号略大于卷一但小于标题。」
 *
 * 从前抬头是两行：卷名，然后一整条 `chapter.title`（那时样例书里写的是「第三章 青
 * 绫纸」）。现在是三行——卷名 / 第X章 / 章名，h1 里只剩章名。
 *
 * **号从 `chapterHeading` 来，也就是侧栏那一行用的同一个函数**（`:537`）。不在这儿
 * 另写一份解析「第X章」的逻辑：那就是第二把尺，两处迟早给同一章报出两个号。它报的
 * 是**阿拉伯数字**，而且 2026-09-10 起号只看「它在书里排第几」，标题里写没写号一概
 * 不看——作者的裁决是「就不允许章名写第几章，直接替章名做主」。要改成中文数字是另
 * 一件事，得在 `chapterHeading` 那一处改，改一处两边一起动。
 *
 * 就地改标题**不在这一趟里**：后端今天还没有那条改名路由，标题这一 commit 先不可
 * 点，也不给悬停下划线之类的暗示——点不动的暗示比没有暗示更糟。
 */
describe("正文抬头 · 卷、第X章、章名各占一行", () => {
  /** 抬头那一块。三行都在里面，侧栏在外面。 */
  function manuscriptHeader() {
    const h1 = screen.getByRole("heading", { level: 1 });
    const header = h1.closest("header");
    if (header === null) throw new Error("h1 不在抬头里");
    return { h1, header };
  }

  it("h1 里只剩章名，「第X章」自己占一行、排在卷名和章名中间", () => {
    openWrite();
    const { h1, header } = manuscriptHeader();

    // 「第三章 青绫纸」——号搬走了，h1 上只剩名字。
    expect(h1.textContent).toBe("青绫纸");

    const volume = within(header).getByText("卷一 · 青绫");
    const number = within(header).getByText("第3章");
    /*
      次序按文档序钉：卷名在号前面，号在章名上面。`DOCUMENT_POSITION_FOLLOWING` 读的
      正是「在它后面」。

      **2026-09-19 起卷名和号在同一行**（作者：「卷一·xx 第X章 可以合并成一行」）。
      光有次序分不开「一行」和「两行」——上下两行的次序也是这个。所以另断一句：两截
      同一个爹。拆回两行时它当场红。
    */
    const following = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(volume.compareDocumentPosition(number) & following).toBeTruthy();
    expect(number.compareDocumentPosition(h1) & following).toBeTruthy();
    expect(volume.parentElement).toBe(number.parentElement);
  });

  /**
   * 空号那一行**整行不画**，不是画一个「第章」。
   *
   * `chapterHeading` 的契约允许空号，这一屏今天走不到那一支（见上面 `heading` 那个
   * 口子的说明），所以这一条是捏出来的——捏的是**契约允许、调用方必须接得住**的那个
   * 形状，不是一个假想的 bug。
   */
  it("章号是空的时候，那一行整行不出现", () => {
    // c3 就是光标停着的那一章「第三章 青绫纸」。
    heading.forced = { id: "c3", number: "", name: "青绫纸" };
    openWrite();
    const { h1, header } = manuscriptHeader();

    // 「第章」也罢、只剩一个「第」也罢，都不该在屏幕上。
    expect(within(header).queryByText(/^第.*章$/)).toBeNull();
    // 撤的只是中间那一行：卷名和章名照旧。
    expect(within(header).getByText("卷一 · 青绫")).toBeInTheDocument();
    expect(h1.textContent).toBe("青绫纸");
  });

  /**
   * 另一头：章名是空的。h1 不能是一个空框——一块 31px 高的空白，作者看不出那是
   * 「还没起名」还是「这里坏了」。
   *
   * ~~捏法是把标题写成「第一章」：号在、名字没有。~~ 章号归系统管之后标题里不再
   * 写号，`chapterHeading` 拿的是整条 `chapter.title`，所以「名字是空的」现在只有
   * 一种捏法：**标题整条是空串**。
   *
   * 侧栏那一行（`VariantAWrite.tsx:547`）有一模一样的情形，**这一趟没动它**。
   */
  it("章名是空的时候，h1 印的是一句占位的话，不是一块空白", () => {
    const nameless: Work = {
      ...work,
      chapters: work.chapters.map((chapter, index) =>
        index === 0 ? { ...chapter, title: "" } : chapter,
      ),
    };
    render(
      <SessionProvider work={nameless} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    // 光标缺省落在第一章，也就是刚被抹掉名字的那一章。
    const { h1, header } = manuscriptHeader();

    expect(h1.textContent).toBe("未命名");
    // 号还在——没名字不等于没号。
    expect(within(header).getByText("第1章")).toBeInTheDocument();
  });

  /**
   * **没有卷的那一章，卷名那一格印「未分卷」，不是印一个空的。**
   *
   * 作者 2026-09-20：「未分卷的话应该显示 未分卷·第1章」。他看到的是「· 第1章」——
   * 卷名那一格空着，分隔点还留着，前面还空着一段。这正是上面「号是空串就连分隔一起
   * 不画」想避免的样子，只是漏在了卷这一半：合并成一行那一笔只想到了有卷的情形。
   *
   * 「未分卷」这四个字取的是**侧栏那一组的名字**（`model.ts` 的 `UNVOLUMED_TITLE`），
   * 不另造一个词：同一件东西在屏幕上有两种说法，比没有说法更糟。
   */
  it("没有卷的那一章：抬头是「未分卷 · 第N章」，不是以分隔点开头", () => {
    const orphaned: Work = {
      ...work,
      chapters: work.chapters.map((chapter, index) =>
        index === 0 ? { ...chapter, volumeId: null } : chapter,
      ),
    };
    render(
      <SessionProvider work={orphaned} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    const { header } = manuscriptHeader();

    const unvolumed = within(header).getByText(UNVOLUMED_TITLE);
    /*
     * 号**不写死**：把一章的 `volumeId` 抹成 null，它在叙事序里就排到所有卷后面去了
     * （`buildNarrativeOrder` 的规矩），号跟着变。这一条问的是「卷名那一格印什么」，
     * 不是「号是几」——写死一个号会让它红在一件它没打算问的事情上。
     */
    const number = within(header).getByText(/^第\d+章$/);
    // 同一行（合并那一笔钉住的就是这件事），而且卷名在号前面。
    expect(unvolumed.parentElement).toBe(number.parentElement);
    expect(
      unvolumed.compareDocumentPosition(number) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    /*
     * 再直说一遍作者看见的那个样子：**那一行不以分隔点开头**。只断「有『未分卷』三个
     * 字」的话，一个「空格 · 未分卷 · 第1章」也绿。
     */
    const line = unvolumed.parentElement as HTMLElement;
    expect((line.textContent ?? "").trim().startsWith("·")).toBe(false);
    // 这一行末尾还有一颗章节状态（CHAPTERSTATE 第 1 节，`ChapterStatusPicker`）：比的是它前面的卷名和号。
    const picker = line.querySelector("[data-chapter-status-picker]");
    expect(picker).not.toBeNull();
    expect((line.textContent ?? "").replace(picker?.textContent ?? "", "").trim()).toBe(
      `${UNVOLUMED_TITLE}·${number.textContent ?? ""}`,
    );
  });

  /**
   * 指着一个这个包里**已经没有**的卷，和根本没有卷，是同一回事。
   *
   * 侧栏把这两类章收进同一个「未分卷」桶（`volumeBuckets` 那一刀），抬头这里得给出
   * 同一个答案——不然同一章在两处显示成两件事。
   */
  it("卷 id 指着一个包里没有的卷：也算未分卷", () => {
    const dangling: Work = {
      ...work,
      chapters: work.chapters.map((chapter, index) =>
        index === 0 ? { ...chapter, volumeId: "卷-早就删了" } : chapter,
      ),
    };
    render(
      <SessionProvider work={dangling} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    const { header } = manuscriptHeader();
    expect(within(header).getByText(UNVOLUMED_TITLE)).toBeInTheDocument();
  });

  it("有卷的那一章照旧印卷名", () => {
    openWrite();
    const { header } = manuscriptHeader();
    // 反向对照：补「未分卷」那一支不许把有卷的那一支也改掉。
    expect(within(header).getByText("卷一 · 青绫")).toBeInTheDocument();
    expect(within(header).queryByText(UNVOLUMED_TITLE)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 正文抬头 · 标题点一下就地改名
// ---------------------------------------------------------------------------

/**
 * 作者 2026-09-09 实测的后半句：「并且标题部分可以点击修改。」上一趟这里还写着
 * 「标题还点不动」——后端那条改名路由（`PATCH /chapters/{id}`）到了，这一趟接上。
 *
 * 交出去的那一半（发到哪条路由、空标题挡在哪儿、版本号动没动）在 `session.test.tsx`
 * 的「改一章的名字」那一节；这里问的是**作者手上的那一半**：
 *
 *  1. 点一下标题就地变成一个输入框，里面是当前章名——**只有名字**，不带「第X章」。
 *     号那一行是另一行，作者改的是名字，不是号。
 *  2. Enter 落定：抬头、侧栏都是新名字（两处读的是同一个 `chapterHeading`），而且
 *     真发了一次 `PATCH`——发出去的标题里**作者原来写的那截号还在**。
 *  3. Esc 收回：屏幕上一个字没变，一个请求都没发。
 *  4. 空标题**前端先挡一次**，名字退回原来那个。后端 `update_chapter` 里有同一道，
 *     两道都要。
 *  5. 右上角那颗 `+` 建完一章，正文这边的标题**当场是编辑态、而且拿到了焦点**——
 *     作者原话的最后一句：「此时正文章节部分标题区域focus，可以更改标题。」
 */
describe("正文抬头 · 标题点一下就地改名", () => {
  /** 抬头那一块。三行都在里面，侧栏在外面。 */
  function manuscriptHeader() {
    const h1 = screen.getByRole("heading", { level: 1 });
    const header = h1.closest("header");
    if (header === null) throw new Error("h1 不在抬头里");
    return { h1, header };
  }

  /** 抬头上那个可点的标题。名字就是它印着的字，所以不另给 `aria-label`。 */
  function titleButton(name: string) {
    const { header } = manuscriptHeader();
    return within(header).getByRole("button", { name });
  }

  const titleField = () => screen.getByRole("textbox", { name: "章标题" });

  /**
   * 改名那一发。`/chapters` 底下 `PATCH` 只有这一条路由（正文走 `/text`、章纲走
   * `/outline`、节拍走 `/beats`），所以按「章自己那条地址 + PATCH」取就够了。
   */
  function chapterPatches() {
    return vi
      .mocked(globalThis.fetch)
      .mock.calls.map(([input, init]) => ({
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        body: init?.body === undefined ? undefined : withoutBase(JSON.parse(String(init.body))),
      }))
      .filter(
        (sent) =>
          sent.method === "PATCH" && /\/api\/chapters\/[^/?]+$/.test(sent.url),
      );
  }

  it("点一下标题，就地变成一个输入框，里面是章名而不是整条标题", () => {
    openWrite();

    fireEvent.click(titleButton("青绫纸"));

    // 抬头是「第3章」「青绫纸」两行，框里给的是名字那一行。号归系统管，不在框里。
    expect(titleField()).toHaveValue("青绫纸");
    // 号那一行照旧在，改名不是把抬头拆掉。
    const { header } = manuscriptHeader();
    expect(within(header).getByText("第3章")).toBeInTheDocument();
  });

  /**
   * **发出去的就是框里那几个字：「青绫纸的下半夜」。**
   *
   * ~~发出去的是「第三章 青绫纸的下半夜」：章号是作者写在 `chapter.title` 前面的一
   * 截约定，只把框里的字写回去会把它顺手删掉。~~ 2026-09-10 作者裁掉了这条规矩——
   * 「就不允许章名写第几章。直接替章名做主。」号从此归系统管（`chapterHeading` 只看
   * 它在书里排第几），`chapter.title` 里只剩名字，所以写回去的也只有名字。
   *
   * 这一条守的是「框里是什么就发什么」；作者自己在框里写了号的那一支，由下面
   * 「作者自己在框里写了号」那一条守。
   */
  it("回车落定：抬头和侧栏一起变，而且真发了一次 PATCH", async () => {
    openWrite();

    fireEvent.click(titleButton("青绫纸"));
    fireEvent.change(titleField(), { target: { value: "青绫纸的下半夜" } });
    fireEvent.keyDown(titleField(), { key: "Enter" });

    // 输入框收了，抬头印的是新名字。
    expect(screen.queryByRole("textbox", { name: "章标题" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "青绫纸的下半夜",
    );
    // 号那一行也还在，而且还是系统算出来的那个 3——改名不动号。
    expect(
      within(manuscriptHeader().header).getByText("第3章"),
    ).toBeInTheDocument();
    // 侧栏那一行读的是同一个 `chapterHeading`，所以它也得跟着变。
    const structure = screen.getAllByRole("complementary")[0];
    expect(within(structure).getByText("青绫纸的下半夜")).toBeInTheDocument();

    await waitFor(() => expect(chapterPatches()).toHaveLength(1));
    expect(chapterPatches()[0].url).toBe("/api/chapters/c3");
    expect(chapterPatches()[0].body).toEqual({ title: "青绫纸的下半夜" });
  });

  /** 输入法选字时那一下回车是在选词（`ime.ts`）：框还开着、名字没落；不带选字标记的回车照常落定。 */
  it.each(COMPOSING)("输入法选字时回车（%s）不落定；不带选字标记的回车落定", async (_name, composing) => {
    openWrite();

    fireEvent.click(titleButton("青绫纸"));
    fireEvent.change(titleField(), { target: { value: "青绫纸的下半夜" } });
    fireEvent.keyDown(titleField(), { key: "Enter", ...composing });
    expect(titleField()).toHaveValue("青绫纸的下半夜");
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveTextContent("青绫纸的下半夜");

    fireEvent.keyDown(titleField(), { key: "Enter" });
    expect(screen.queryByRole("textbox", { name: "章标题" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸的下半夜");
    await waitFor(() => expect(chapterPatches()).toHaveLength(1));
  });

  it("Esc 收回：屏幕上一个字没变，一个请求也没发", async () => {
    openWrite();

    fireEvent.click(titleButton("青绫纸"));
    fireEvent.change(titleField(), { target: { value: "改到一半" } });
    fireEvent.keyDown(titleField(), { key: "Escape" });

    expect(screen.queryByRole("textbox", { name: "章标题" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
    await settleWrites();
    expect(chapterPatches()).toEqual([]);
  });

  /**
   * **前端先挡一次。** 后端 `update_chapter` 里有同一道（空标题是 `PackageError`），
   * 可让请求飞一趟再被弹回来，作者眼前先看到的是一个没有名字的抬头。
   */
  it("清空标题按回车：名字退回原来那个，一个 PATCH 都不发", async () => {
    openWrite();

    fireEvent.click(titleButton("青绫纸"));
    fireEvent.change(titleField(), { target: { value: "   " } });
    fireEvent.keyDown(titleField(), { key: "Enter" });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
    await settleWrites();
    expect(chapterPatches()).toEqual([]);
  });

  /**
   * ~~作者原话的最后一句：「在点击右上角 + 按钮后，左侧栏自动滚动到最后，此时已经
   * 添加了新的章节槽位。此时正文章节部分标题区域focus，可以更改标题。」~~（2026-09-09；
   * 09-12 跟着挪到卷上那颗〔＋〕）
   *
   * 作者 2026-09-14 把入口换成每一卷末尾那一行「＋ 添加章」，交互照抄「＋ 添加节奏」：名字在框
   * 里就敲好了。所以这一条反过来钉：建完**不**再把正文标题打开成编辑态、不把光标从框里抢走，抬头
   * 直接就是敲的那个名字。~~空书引导那颗「建第一章」建出来叫「新的一章」，那一颗仍旧打开标题~~——2026-10-05 起它和「＋ 添加章」
   * 同一条（`createUnnamedChapterIn`），也不打开（`Onboarding.test.tsx` 问那一颗）。
   *
   * 2026-10-04 起「＋ 添加章」点一下就建「未命名」、改名在左栏新那一行上（作者：「再进入章名编辑模式
   * 默认全选文本」）——抬头照旧不打开：两个框抢一个光标。点完那一刻就问一次，改完名再问一次。
   */
  it("「＋ 添加章」建完一章：抬头就是敲的名字，标题不进编辑态", async () => {
    openWrite();

    fireEvent.click(addChapterButton(work.volumes[0].title));
    expect(screen.queryByRole("textbox", { name: "章标题" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: /^第\d+章章名$/ }), { target: { value: "夜巡" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: /^第\d+章章名$/ }), { key: "Enter" });
    await settleWrites();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("夜巡");
    expect(screen.queryByRole("textbox", { name: "章标题" })).toBeNull();
  });
});

describe("current story time badge", () => {
  it("names the time for the chapter the author is in", () => {
    openWrite();
    // 光标在第三章，该章由计划节点标为「青绫抵司」。
    expect(
      screen.getByRole("button", { name: "当前故事时间：青绫抵司" }),
    ).toBeInTheDocument();
  });

  it("explains which tier the answer came from", () => {
    openWrite();
    openBadge();

    const panel = screen.getByRole("dialog", { name: "选择当前故事时间" });
    expect(within(panel).getByText(/来自计划节点/)).toBeInTheDocument();
  });

  it("switches to the flashback's own time when a beat is selected", () => {
    openWrite();
    // 「未拆的信」这一节拍被北衙旧案标为三年前，比整章的青绫抵司更早。
    fireEvent.click(
      screen.getByRole("button", { name: /节拍「未拆的信」字数/ }),
    );

    expect(
      screen.getByRole("button", { name: "当前故事时间：三年前" }),
    ).toBeInTheDocument();
  });

  it("marks an override as this round only", () => {
    openWrite();
    openBadge();

    overrideWith("入司夜");

    expect(
      screen.getByRole("button", { name: /当前故事时间：入司夜/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("本轮")).toBeInTheDocument();
  });

  it("resets an override back to the derived answer", () => {
    openWrite();
    openBadge();
    overrideWith("入司夜");

    fireEvent.click(screen.getByRole("button", { name: "重置为默认时点" }));

    expect(
      screen.getByRole("button", { name: "当前故事时间：青绫抵司" }),
    ).toBeInTheDocument();
  });

  it("no longer uses the retired wording anywhere on the surface", () => {
    openWrite();
    openBadge();

    expect(document.body.textContent).not.toContain("有效时点");
    expect(document.body.textContent).not.toContain("基线");
  });

  /**
   * **它摆在正文抬头里，跟历史那颗同一列。**
   *
   * 这一颗来回搬过两次：先在正文抬头，中途收进页边协作的抬头，作者 2026-09-09 看完
   * 又搬了回来，原话「移动到正文部分修订历史下边吧」。搬家在 jsdom 里是看不见的——
   * 上面每一条 `screen.getByRole` 都是全屏找，摆哪里都绿。所以钉的是**落在谁底下**：
   * 和历史那颗同一个 `<header>` 里，且页边那一栏里没有第二颗。
   *
   * 作者原话里的「修订历史」那一颗 2026-09-10 已经整颗删掉（那一格连的是一具原型
   * 壳子）；~~同一条格子上剩的是「本章历史」，所以这里认的是它~~——那一颗 2026-09-30 也拆了
   * （作者：「删除正文区右上角的本章历史」），那条格子上~~今天只剩「自动保存」，所以认它~~——「自动保存」那一行作者 11-15 也删了，认抬头那个 h1
   * （章名）所在的 `<header>`。
   */
  it("摆在正文抬头历史那一列里，页边不再有", () => {
    openWrite();

    const badge = screen.getByRole("button", {
      name: "当前故事时间：青绫抵司",
    });
    const header = screen.getByRole("heading", { level: 1, name: "青绫纸" }).closest("header");
    expect(header).not.toBeNull();
    expect(header!.contains(badge)).toBe(true);

    const panel = screen.getAllByRole("complementary").at(-1)!;
    expect(
      within(panel).queryByRole("button", { name: /^当前故事时间：/ }),
    ).toBeNull();
  });
});

/**
 * ~~「本章历史」这颗按钮，也就是那一格的**唯一入口**~~——作者 2026-09-30：「删除正文区右上角的本章历史，只保留「历史版本」
 * 按钮」。那颗按钮和它开的那具抽屉拆了，它的本事（只看这一章、前后对照、只恢复当前章）并进了「历史版本」面板（正文按钮条
 * ▤ 打开）：列表上面那一排筛选的第三颗「本章 · 第3章 青绫纸」、详情里点开一章、底部「只恢复当前章」。
 *
 * 这一组从前那三条改判据、不删，问的还是同样三件事：**那条格子上摆着什么**（现在：什么都不摆了）、**「本章」问的是不是光标
 * 停着的那一章**、**抬头那一句跟不跟着当前这一章走**（现在是「本章」那一颗上的字）。第二件仍是唯一会悄悄坏掉的：面板自己不
 * 知道当前是哪一章，是这一屏（`VariantA`）传过去的；传错一章，面板照开、列表照画，作者拿回来的是别人的正文。所以断言落在
 * **那一笔请求的路径**上。
 *
 * 作者 11-15 再改一次（单子 order-history-settings-pages）：▤ 换成钟表图标「本章历史」，点了换到历史页「单项」、选中这一章；「本章」那一档拿掉，「只恢复
 * 当前章」并进单项 · 章卡片上的「只恢复当前项」。三件事照问：格子上摆什么、落到的是不是光标停着的那一章（断言照旧落在请求路径上）、换一章跟不跟着换。
 */
describe("本章历史 · 正文按钮条那一颗进历史页单项 · 这一章", () => {
  const summary = (chapterIds: string[]) => ({
    status: "ok",
    baseId: "below",
    counts: chapterIds.length === 0 ? [] : [{ kind: "chapter", added: 0, deleted: 0, changed: chapterIds.length }],
    plus: chapterIds.length,
    minus: 0,
    chapterIds,
  });

  /**
   * 面板开着时读的那几条：列表（一份改过第三章、一份改过第一章）、「当前」、对照、那一份里的某一章。别的请求（设置、
   * 协作那一串）一律回一张空清单——那些不归这个文件管，全算进来的话这几条会被隔壁的改动带红。
   */
  function watchHistoryCalls(): string[] {
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? "GET").toUpperCase();
        seen.push(`${method} ${url}`);
        const path = new URL(url, "http://test").pathname;
        const reply = (body: unknown) =>
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        if (method === "GET" && path === "/api/history") {
          return reply([
            { id: "v3", createdAt: new Date(2026, 8, 29, 10, 0).toISOString(), label: "改青绫纸", packageTitle: "巡夜录", source: "manual", summary: summary(["c3"]) },
            { id: "v1", createdAt: new Date(2026, 8, 29, 9, 0).toISOString(), label: "改入司", packageTitle: "巡夜录", source: "manual", summary: summary(["c1"]) },
          ]);
        }
        if (method === "GET" && path === "/api/history/current") {
          return reply({ latestId: "v3", identical: false, summary: summary([]) });
        }
        if (method === "GET" && path === "/api/history/compare") {
          const query = new URL(url, "http://test").searchParams;
          return reply({ from: query.get("from"), to: query.get("to"), changes: [], counts: [], plus: 0, minus: 0, chapterIds: [] });
        }
        // 历史页单项 · 章（作者 11-15）：这一章在各个版本里的样子。第三章只在 v3 改过，第一章只在 v1 改过；两个版本里都有这两章。
        if (method === "GET" && path === "/api/history/item") {
          const query = new URL(url, "http://test").searchParams;
          const chapterId = query.get("id") ?? "";
          const name = chapterId === "c1" ? "入司" : "青绫纸";
          const changedIn = chapterId === "c1" ? "v1" : "v3";
          const version = (versionId: string, hour: number, label: string) => ({
            versionId,
            createdAt: new Date(2026, 8, 29, hour, 0).toISOString(),
            label,
            source: "manual",
            readable: true,
            presence: "present",
            name,
            change: versionId === changedIn ? "changed" : "unchanged",
            fields: versionId === changedIn ? ["text"] : [],
            plus: versionId === changedIn ? 3 : null,
            minus: versionId === changedIn ? 1 : null,
          });
          return reply({
            kind: "chapter",
            id: chapterId,
            name,
            current: { change: "unchanged", fields: [], plus: null, minus: null, presence: "present", name },
            versions: [version("v3", 10, "改青绫纸"), version("v1", 9, "改入司")],
          });
        }
        const one = /^\/api\/chapters\/([^/]+)\/history\/([^/]+)$/.exec(path);
        if (method === "GET" && one !== null) {
          return reply({
            versionId: one[2],
            createdAt: new Date(2026, 8, 29, 10, 0).toISOString(),
            label: "",
            source: "manual",
            presence: "present",
            title: "青绫纸",
            length: 3,
            readable: true,
            text: "那时的",
          });
        }
        return reply([]);
      }),
    );
    return seen;
  }

  /**
   * 从正文按钮条那颗「本章历史」进历史页（~~▤「查看历史版本」开「历史版本」面板~~——作者 11-15「改成历史时间的icon，点击变成打开本章的历史」）：
   * 换到历史页「单项」、选中光标停着的那一章，等那一章的版本卡片画出来。
   */
  async function openChapterHistory() {
    fireEvent.click(screen.getByRole("button", { name: "本章历史" }));
    await waitFor(() => expect(document.querySelector("[data-history-page]")).not.toBeNull());
  }

  /** 单项那一栏里选中的是哪一样（`data-history-item`）。 */
  const selectedItem = () => document.querySelector("[data-history-item][aria-selected='true']")?.getAttribute("data-history-item") ?? null;

  /**
   * 从前：摆在「自动保存」旁边，点开问的是光标停着的那一章；后来：▤ 打开的面板里「本章」是光标停着的那一章。现在（作者 11-15）：那条格子上照旧不摆；
   * 正文按钮条上「本章历史」换到历史页「单项」、选中光标停着的那一章——那一章各个版本卡片上的「只恢复当前项」（~~只恢复当前章~~，并进来了）去问的
   * 是 `/chapters/c3/history/<那个版本>`。
   *
   * `requestItemHistory("chapter", …)` 传成书里第一章的话（手滑写成 `planWork.chapters[0]`），历史页照开、卡片照画，这一条红在请求路径上——屏幕上看不
   * 出来的那种错。
   */
  it("抬头右边那几行里没有它；「本章历史」落到的是光标停着的那一章，恢复问的也是这一章", async () => {
    const seen = watchHistoryCalls();
    openWrite();

    // ~~「自动保存」那一行里一颗按钮都没有~~——那一行作者 11-15 删了；抬头右边那三行（节点 / 时间点 / 本章总览）里没有「本章历史」。
    const meta = document.querySelector<HTMLElement>("[data-chapter-header-meta]");
    expect(meta).not.toBeNull();
    expect(within(meta!).queryByRole("button", { name: "本章历史" })).toBeNull();

    await openChapterHistory();
    expect(screen.getByRole("tab", { name: "单项" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(selectedItem()).toBe("chapter:c3"));
    const timeline = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-item-timeline]");
      if (found === null) throw new Error("那一章的版本还没画出来");
      return found;
    });
    await waitFor(() => expect(within(timeline).getAllByRole("button", { name: "只恢复当前项" }).length).toBeGreaterThan(0));
    const chapterCalls = seen.filter((call) => /\/chapters\/[^/]+\/history\//.test(call));
    expect(chapterCalls).toContain("GET /api/chapters/c3/history/v3");
    expect(chapterCalls.every((call) => call.startsWith("GET /api/chapters/c3/history/"))).toBe(true);
  });

  /**
   * 从前：这条格子上只剩一颗，「修订历史」四个字全屏没有；后来那一颗也没了，「本章历史」全屏没有。现在（作者 11-15）「本章历史」回来了，但只在正文按钮条上
   * 那一颗（一枚钟表图标，名字在 `aria-label` / `title` 上）：这条格子上照旧一颗按钮都不剩，「修订历史」全屏没有——哪天谁把它们加回原处，这一条当场红。
   */
  it("「自动保存」那一行没了，「修订历史」全屏没有，「本章历史」只在正文按钮条上那一颗", () => {
    openWrite();

    // ~~这条格子上一颗按钮都不剩~~：那一行（「● 自动保存」）作者 11-15 整行删了，「自动保存」四个字全屏没有。
    expect(screen.queryByText("自动保存")).toBeNull();
    expect(screen.queryByText("修订历史")).toBeNull();
    expect(screen.queryByText("本章历史")).toBeNull();
    const buttons = screen.getAllByRole("button", { name: "本章历史" });
    expect(buttons).toHaveLength(1);
    expect(buttons[0].querySelector("[data-icon='rail-history']")).not.toBeNull();
  });

  /**
   * 从前：抬头第二行跟着当前这一章走（那具被删掉的壳子写死过「第三章的修订」）；后来是「本章」那一颗上的字。现在「本章」那一档拿掉了（作者 11-15），
   * 跟着走的是「本章历史」落到哪一样：喂两章，比两次——永远落到某一章的话，喂一章是看不出来的。
   */
  it("「本章历史」跟着当前这一章走，两章各是各的", async () => {
    watchHistoryCalls();
    openWrite();

    await openChapterHistory();
    await waitFor(() => expect(selectedItem()).toBe("chapter:c3"));

    // 换一章再进一次：先回正文页（图标栏「正文」：回到原来那一章——作者 11-21 起开着就切到最近用过的那一份，单子 order-copies-active「补」；~~作者 11-20 起新开一个正文标签~~），换到第一章，再点「本章历史」。
    fireEvent.click(railButton("正文"));
    goToChapter("入司");
    await openChapterHistory();
    await waitFor(() => expect(selectedItem()).toBe("chapter:c1"));
  });

  /**
   * 跳转请求放在模块里（`itemHistoryRequest.ts`），书换了它还在。这一本卸掉（回书架、换一本书）时不清的话，下一本一挂上就被那一笔带到历史页、去选上一本
   * 那一章的 id——换书在这里就是整个卸掉再挂一次（`cleanup` + `render`）。拿掉 `Workbench` 里清它的那一句，这一条红在「挂上就是历史页」上。
   */
  it("点过「本章历史」再换一本书：新挂上的那一本停在正文页，不被那一笔带到历史页", async () => {
    watchHistoryCalls();
    openWrite();
    await openChapterHistory();
    await waitFor(() => expect(selectedItem()).toBe("chapter:c3"));

    cleanup();
    /*
      换的是**另一本书**（包名不同）。~~同一份 `work` 再挂一次~~：作者 11-15 批的标签页起同一本书重开照它的标签记录摆回去（单子第 1 节「重新打开这本书」），刚才开着的
      「历史 · 3 青绫纸」那个标签就是该摆回来的；这一条问的是那一笔跳转请求不跟到别的书上。
    */
    render(
      <SessionProvider work={{ ...work, packageName: "另一本.navelstar" }} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    // 留一拍：跳页那一下在 effect 里。
    await act(async () => undefined);
    expect(document.querySelector("[data-history-page]")).toBeNull();
    expect(railButton("正文")).toHaveAttribute("aria-current", "page");
  });
});

describe("current story time badge · conflict", () => {
  /**
   * 第三章同时被两条线的整章标注覆盖，且两者时间不同。这是作者的计划自相
   * 矛盾，不是回忆段落那种正常的 beat/章分歧。
   */
  const clashing: PlanNode[] = [
    {
      id: "main",
      lineId: "l1",
      parentId: null,
      position: 0,
      title: "主线冲突源",
      body: "",
      fieldValues: {},
      timePointId: null,
      textRefs: [
        {
          id: "r-main",
          position: 0,
          from: { chapterId: "c3", beatId: null },
          to: { chapterId: "c3", beatId: null },
          timePointId: "t2",
        },
      ],
    },
    {
      id: "side",
      lineId: "l2",
      parentId: null,
      position: 0,
      title: "支线冲突源",
      body: "",
      fieldValues: {},
      timePointId: null,
      textRefs: [
        {
          id: "r-side",
          position: 0,
          from: { chapterId: "c3", beatId: null },
          to: { chapterId: "c3", beatId: null },
          timePointId: "t4",
        },
      ],
    },
  ];

  function openClashing() {
    render(
      <SessionProvider work={work} initialSurface="write" initialNodes={clashing}>
        <VariantA />
      </SessionProvider>,
    );
    // 互相矛盾的两处标注都落在第三章上。
    goToChapter("青绫纸");
  }

  it("shows how many marks disagree instead of picking one", () => {
    openClashing();
    expect(screen.getByText("2 处冲突")).toBeInTheDocument();
  });

  it("names each competing mark and the node it came from", () => {
    openClashing();
    openBadge();

    const block = screen.getByRole("group", { name: "互相矛盾的时间标注" });
    expect(within(block).getByText("名册被点")).toBeInTheDocument();
    expect(within(block).getByText("南市火后")).toBeInTheDocument();
    expect(within(block).getByText(/主线冲突源/)).toBeInTheDocument();
    expect(within(block).getByText(/支线冲突源/)).toBeInTheDocument();
  });

  it("says a chosen mark only applies to this round", () => {
    openClashing();
    openBadge();

    const panel = screen.getByRole("dialog", { name: "选择当前故事时间" });
    expect(
      within(panel).getByText(/只对本轮生效，不会改动计划/),
    ).toBeInTheDocument();
  });

  it("keeps the conflict after settling it for one round", () => {
    openClashing();
    openBadge();

    const block = screen.getByRole("group", { name: "互相矛盾的时间标注" });
    fireEvent.click(within(block).getByText("南市火后").closest("button")!);

    expect(
      screen.getByRole("button", { name: /当前故事时间：南市火后/ }),
    ).toBeInTheDocument();
    // 选定只是本轮覆盖，计划数据没被改写，所以冲突提示仍在。
    expect(screen.getByText("2 处冲突")).toBeInTheDocument();
  });

  it("offers a way back to the plan page to fix the source", () => {
    openClashing();
    openBadge();

    expect(
      screen.getByRole("button", { name: /去计划页查看这 2 处/ }),
    ).toBeInTheDocument();
  });

  it("does not flag the fixture, whose marks are consistent", () => {
    render(
      <SessionProvider work={work} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    expect(screen.queryByText(/处冲突/)).not.toBeInTheDocument();
    expect(work.nodes.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 上下文清单
// ---------------------------------------------------------------------------

// 上下文清单那一格在「下一轮」卡里（B8-4，D64），默认收着：先摊开再找。
const section = (title: string) => {
  openNextRound();
  return screen.getByRole("region", { name: title });
};
/**
 * 清单上那一条。
 *
 * **同名的两条要分得开**：2026-09-19 把「此刻在场与称谓」拆成一人一条之后，「沈砚」在
 * 屏幕上有两条——一条是那张设定卡（「关联设定与关系」），一条是在场名单里的他。这个
 * 助手默认取**在场名单之外**那一条，因为这个文件里几十处 `row("沈砚")` 问的都是那张卡；
 * 在场名单那一条由它自己那几条判据按区取（`within(section("此刻在场"))`）。
 *
 * 还剩两条以上就抛——**不挑第一条**：挑了的话，哪天又冒出一个同名的，这里会安静地
 * 问错对象。
 */
const row = (title: string) => {
  openNextRound();
  const all = screen.getAllByRole("group", { name: title });
  if (all.length === 1) return all[0];
  const cast = screen.queryByRole("region", { name: "此刻在场" });
  const outside = all.filter((one) => cast === null || !cast.contains(one));
  if (outside.length !== 1) {
    throw new Error(`「${title}」在屏幕上有 ${all.length} 条，去掉在场名单之后还有 ${outside.length} 条，按区取`);
  }
  return outside[0];
};
/**
 * 时间那一格上印的字。
 *
 * **2026-09-19 起它是纯文字，不是按钮**（作者：「时间节点本身去掉超链接」）——所以按
 * `aria-label` 找那个 `<span>`，不再按 role=button 找。跳转由旁边那颗 ↗ 管
 * （`jumpButton`），选版本由 ✎ 管（`pickButton`）。
 */
const badgeOf = (title: string) =>
  within(row(title)).getByLabelText(new RegExp(`^${title} · ◷`)).textContent;

/** 时间旁边那颗 ↗（跳到这张卡）。 */
const jumpButton = (title: string) =>
  within(row(title)).getByRole("button", { name: `跳到 ${title}` });

/** 时间旁边那颗 ✎（选取时间节点）。 */
const pickButton = (title: string) =>
  within(row(title)).getByRole("button", { name: `为 ${title} 选取时间节点` });

/**
 * The chapter list on the left is the only way the caret changes chapters.
 * Scoped to that pane: the same chapter can also be sitting in the right-hand
 * 关联正文 list, and an unscoped name match would find both.
 *
 * 认的是章名**那一个节点**，不是整行连起来的那一长串可访问名。卷纲章纲落地之后，
 * 松筛整行会捞到三样东西：行本身、行里那一行纲目预览（一段纲目里完全可以出现别的
 * 章的名字——样例书第一章的章纲就写着「青绫纸」）、以及右边那颗「去故事计划改…的
 * 章纲」的箭头。按节点取字则是精确比：只有章名那一格恰好等于这个短名。
 *
 * 同 `创作页侧边栏 · 段落次序` 里那一处的办法：取不到就当场抛，不退化成「随便点一
 * 个还在的按钮」。
 */
function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  // 那一章已经开着（作者 11-19 多开）：直接切过去（作者 11-21，单子 order-copies-active「补 2」；~~弹小列表，点头一行切过去，`pickOpenCopy`~~）。
  fireEvent.click(row);
}

/**
 * 结构树里某一章那一行上报的字数。
 *
 * 取的是那一行**最后一格**：抬头依次是记号、编号、章名（连着纲目预览），字数排在
 * 最后。不按 class 取——class 是样式，改配色就红；也不按「一串数字」取——编号那一格
 * 在没有「第 N 章」前缀的章上也会是数字，两格会撞。
 *
 * **按格数认「有没有字数」**，不按最后一格的内容认（2026-09-09 改）：一个字都没有
 * 的章现在整格不渲染，那一行只剩三格。四格＝末格是字数，三格＝这一章没字数、报 0。
 * 反过来写成「末格解析不出数字就当 0」看着更省事，但那样一来渲染坏掉（末格印成
 * 「NaN」「undefined」）也会被当成「这章没字」悄悄报 0——一道认不出坏的闸门。
 */
function chapterWordCount(shortTitle: string): number {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  const cells = row.children.length;
  if (cells === 3) return 0;
  if (cells !== 4)
    throw new Error(`章「${shortTitle}」那一行有 ${cells} 格，认不出来`);
  const shown = row.children[3].textContent ?? "";
  const count = Number(shown);
  if (!Number.isInteger(count))
    throw new Error(`章「${shortTitle}」行末那一格不是个数：「${shown}」`);
  return count;
}

/**
 * 结构树里某一章那一行上印着的**编号**。
 *
 * 取的是那一行**第二格**：抬头依次是记号、编号、章名（连着纲目预览），字数排在最后
 * ——格位同 `chapterWordCount`，两处一起看才读得懂那一行的形状。不按 class 取（class
 * 是样式，改配色就红），也不在整棵树上按「一串数字」取（字数那一格也是数字）。
 *
 * 返回的是字符串原样：编号取不到时 `chapterHeading` 给的是空串，而「空」和「0」是
 * 两回事，转成数字会把它们抹成同一个。
 */
function chapterNumber(shortTitle: string): string {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  return row.children[1].textContent ?? "";
}

/**
 * 正文抬头那一行上报的字数（「N 字」里的 N）。
 *
 * 从 `h1` 那颗抬头往上取一层，字数就排在它旁边。不按 class、不按 `getByText(/\d+ 字/)`
 * 全局取——屏幕上报「N 字」的地方不止一处。
 *
 * 认的是**章名**，~~不是整条「第三章 青绫纸」~~：抬头 2026-09-09 拆成了三行，号搬去
 * 了上一行，h1 上只剩名字（见「正文抬头 · 卷、第X章、章名各占一行」那一族）。
 */
function headerWordCount(name: string): number {
  const heading = screen.getByRole("heading", { name });
  const row = heading.parentElement;
  if (row === null) throw new Error(`抬头「${name}」没有外层`);
  // ~~整行字的末尾就是「N 字」~~：字数后面多了一颗「本章总览」（作者 11-14 批），认悬停说怎么数的那一格（`CHARACTER_COUNT_RULE`）。
  const shown = row.querySelector(`[title="${CHARACTER_COUNT_RULE}"]`)?.textContent ?? row.textContent ?? "";
  const match = /^(\d+) 字$/.exec(shown);
  if (match === null) throw new Error(`正文抬头没报出字数：「${shown}」`);
  return Number(match[1]);
}

/**
 * 顶栏那三颗页签。按**作者看得见的那个词**认，不按 session 上的 `surface`。
 *
 * 限定在顶栏里：侧边栏和各页面里同名的按钮不止一颗（世界观页自己就有一颗
 * 「世界观」），泛筛会撞上。`banner` 也不止一个（各页面自己还有一条），取头一个
 * ——顶栏在文档序上排在所有页面内容之前，和 `goToChapter` 取第一个
 * `complementary` 是同一个办法。
 */
function goToSurface(label: "创作" | "故事计划" | "世界观") {
  fireEvent.click(
    railButton(railLabel(label)),
  );
  /*
    ~~换页那一下协作这一格是**卸掉重挂**的（三个页面各挂各的 `MarginPanel`），而「眼前是目录还是
    正在说的那一条」是这一格自己的 state——⑤-3c 之后它的初值是目录，所以换一次页面就回到目录。~~
    LB（2026-09-17）起协作那一格只挂一份、换页不卸（`CollabDock.tsx`），换页之后停在哪个视图就还在哪个视图。
    这一族问的是清单、提议卡、「下一轮」卡，照旧叫一声 `enterLiveThread`：已经在正在说的那一条上它什么都不点。
  */
  enterLiveThread();
}

/**
 * 这一屏此刻会送出去的那份清单原文。
 *
 * 原来这里读的是「预览实际上下文清单」那颗按钮摊开的 `<pre aria-label="实际送出
 * 内容">`。作者 2026-09-09 实测之后点名把那颗按钮删了，那扇窗户就没有了。
 *
 * **问的问题一个字没变，观察点挪到了它一直在替身的那件事上**：真的出到线上的那一次
 * `POST /agent/chat`，请求体里的 `forwardedProps.contextText`。这比原来那扇窗户还硬
 * 一点——预览是面板照着 `list` 再渲染一遍，请求体是 agent **真的收到的字**；面板预
 * 览得对、送出去的却是另一份，原来那个写法看不出来，这个写法当场红。
 * （同一个断言口径在 `agent/margin-panel.test.tsx` 里有先例。）
 *
 * 每叫一次就真发一句话，取**最后**那一次——「改之前 / 改之后各看一眼」的那几条
 * 因此照旧写得出来。
 */
async function sentContextText(calls: ChangeCall[]): Promise<string> {
  await waitFor(() =>
    expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument(),
  );
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), {
    target: { value: "这一章还缺什么？" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const chat = calls.filter(
    (call) => call.url.includes("/agent/chat") && call.body !== null,
  );
  const last = chat.at(-1);
  if (last === undefined) throw new Error("一次带请求体的 /agent/chat 都没发出去");
  const forwarded = (last.body as { forwardedProps?: { contextText?: unknown } })
    .forwardedProps;
  if (typeof forwarded?.contextText !== "string")
    throw new Error("这次请求体里没有 forwardedProps.contextText");
  return forwarded.contextText;
}

/**
 * 这一轮请求体里的 `forwardedProps.includeRecap`（T9-b）。
 *
 * 和 `sentContextText` 读的是**同一次请求**，只是取另一格：前情提要那一块的正文不进
 * `contextText`（由后端拼），作者的取舍全靠这个布尔。
 */
async function sentIncludeRecap(calls: ChangeCall[]): Promise<unknown> {
  await sentContextText(calls);
  const chat = calls.filter((call) => call.url.includes("/agent/chat") && call.body !== null);
  const last = chat.at(-1);
  if (last === undefined) throw new Error("一次带请求体的 /agent/chat 都没发出去");
  return (last.body as { forwardedProps?: { includeRecap?: unknown } }).forwardedProps
    ?.includeRecap;
}

/**
 * 上面那条要的两样：一份接管了 fetch 的桩（`test-setup.ts` 的默认桩一遇到 GET 就
 * 抛，而协作那一格开口就是 GET），外加它记下来的调用表。清单本身留空——这几条问的
 * 是上下文清单，不是变更清单。
 */
function openWriteWithAgent(): ChangeCall[] {
  const calls = stubChangeList([]);
  openWrite();
  return calls;
}

/** Titles of the rows in one section, in the order the panel lists them. */
function titlesIn(sectionTitle: string): string[] {
  return within(section(sectionTitle))
    .getAllByRole("group")
    .map((node) => node.getAttribute("aria-label") ?? "");
}

describe("写作守则 · 会话这一头", () => {
  const RULE_ON = {
    id: "wr-on",
    text: "对话多一点，别大段描写心理。",
    enabled: true,
    createdAt: "2026-09-15T01:00:00.000Z",
    updatedAt: "2026-09-15T01:00:00.000Z",
    sourceChangeItemId: null,
    scope: [],
  };
  const RULE_OFF = {
    id: "wr-off",
    text: "每章结尾留一个钩子。",
    enabled: true,
    createdAt: "2026-09-15T02:00:00.000Z",
    updatedAt: "2026-09-15T02:00:00.000Z",
    sourceChangeItemId: null,
    scope: [],
  };
  const ruled: Work = { ...work, writingRules: [RULE_ON, RULE_OFF] };

  /**
   * 创作页 + 会话探针，**换一本带写作守则的书**。
   *
   * 不复用 `openWriteWithSession`：那一个挂的是样例书，而样例书一条守则都没有——守则那一系
   * 因此不会出现在清单里，这两条问的事就都不存在了。
   */
  function openRuled(): { calls: ChangeCall[]; session: () => Session } {
    const calls = stubChangeList([]);
    let captured: Session | null = null;
    function Probe() {
      captured = useSession();
      return null;
    }
    render(
      <SessionProvider work={ruled} initialSurface="write">
        <VariantA />
        <Probe />
      </SessionProvider>,
    );
    goToChapter("青绫纸");
    enterLiveThread();
    return {
      calls,
      session: () => {
        if (captured === null) throw new Error("session missing");
        return captured;
      },
    };
  }

  it("写作守则 · 在守则页停用一条：下一轮送出去的开场清单里没有它", async () => {
    /*
      **端到端，判据落在真的出到线上的那一份上**（`POST /agent/chat` 的
      `forwardedProps.contextText`），不是清单对象、也不是屏幕。

      `contextList.test.ts` 那几条都是**直接喂一个 `Work`** 给 `buildContextList`，会话那一段
      整个不在场；守则页那几条问的是界面。中间这一截——「作者在守则页改了，下一轮真的跟着变」
      ——没有一条测试走过：把 `session.tsx` 里 `planWork` 那个对象里的 `writingRules,` 去掉，
      清单就永远读载入那一刻那一份，而上面两类测试一条都不会红。这一条补的正是那一截。

      先发一句看基准、再停用、再发一句看变化：只断「改完之后没有它」是不够的——那条守则要是
      压根没进过清单，这一句照样绿。
    */
    const { calls, session } = openRuled();

    const before = await sentContextText(calls);
    expect(before).toContain(RULE_ON.text);
    expect(before).toContain(RULE_OFF.text);

    // 守则页那颗「启用」开关调的就是它。
    await act(async () => {
      session().updateWritingRule(RULE_OFF.id, { enabled: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const after = await sentContextText(calls);
    expect(after).toContain(RULE_ON.text);
    expect(after).not.toContain(RULE_OFF.text);
  });

  it("写作守则 · 上下文卡里「管理写作守则」点开的是设置页写作守则那一栏", () => {
    /*
      入口在「上下文」卡里（§8.1 第 8 条）。~~长在折叠态的摘要行里、不摊开那张卡~~——作者 11-14 · B 起收起态是输入框上面那一排标签，
      入口挪到摊开后「写作守则」那一段底下，所以先摊开。

      两头都断：按得下去（按钮在），而且点开之后**右半边真的是那一栏**——只断「开了个框」的话，
      落在「模型」那一类上也算过。
    */
    openRuled();
    openNextRound();

    const card = screen.getByRole("dialog", { name: "上下文" });
    const rules = card.querySelector<HTMLElement>('[data-context-section="rule"]');
    if (rules === null) throw new Error("摊开的卡里没有「写作守则」那一段");
    fireEvent.click(within(rules).getByRole("button", { name: "管理写作守则" }));

    // ~~开「项目设置」框~~——作者 11-15：设置是图标栏里的一页。换到设置页（图标栏亮「设置」），停在「写作守则」那一类，中间那一块是它的说明。
    expect(screen.queryByRole("dialog", { name: "项目设置" })).toBeNull();
    expect(railButton("设置")).toHaveAttribute("aria-current", "page");
    const nav = screen.getByRole("navigation", { name: "设置分类" });
    expect(within(nav).getByRole("button", { name: /写作守则/ })).toHaveAttribute("aria-current", "page");
    const page = document.querySelector<HTMLElement>("[data-settings-page]");
    if (page === null) throw new Error("没换到设置页");
    expect(within(page).getByText(RULES_EXPLANATION)).toBeInTheDocument();
  });

  /*
    ~~「写作守则 · 表题加深不碰『管理』那颗按钮（作者 2026-09-18）」~~：那颗夹在收起态「写作守则（N 条）：」那一行的表题和冒号之间；收起态那几行
    收成标签了（作者 11-14 · B），「管理写作守则」挪到摊开后守则那一段底下（上面那一条），夹在表题里这件事不再有。
  */
});

describe("上下文清单 · 十区", () => {
  it("lists the ten sections in the order they are sent", () => {
    openWrite();
    openNextRound();
    // 「下一轮」卡自己也是一个 region（B8-4），不是清单上的一区；紧挨着它的 live mode 进度面板（作者 2026-09-23 P4）也不是。
    const titles = screen
      .getAllByRole("region")
      .map((node) => node.getAttribute("aria-label"))
      .filter((name) => name !== "上下文" && name !== "提议列表");
    // ~~五区~~ C1 加了「写作守则」，**排在最前**（守则管「怎么写」，先给规矩再给材料；
    // 合同 `design.md §5` 那半句已跟着改，见 `contextList.ts` 的 `contextSections`）。
    //
    // 样例书里一条守则都没有，这一区照样**画得出来**：六区是恒在的（同「关联参考资料」空着
    // 时也在），空的那一区自己会说「这一区暂时没有内容」。所以这里断的是**区在不在、次序
    // 对不对**，和它有没有内容无关。
    /*
      ~~六区~~ **十区**（T5）：写作简报那四块插了进来，各自挨着它要补的那一段——光标前后
      原文挨着「当前选区」，节拍进度挨着「计划」，此刻在场挨着「设定与关系」。~~文风样例
      排在最后（最占字数、默认不勾）~~——2026-09-19 作者整块取消了。次序就是**送出顺序**（`contextSections`），屏幕上
      这一排和请求体里那几段必须是同一个次序。
    */
    /*
      **「光标前后原文」2026-09-19 从面板上撤了**（作者：「这部分直接去掉吧，不用显示在
      界面上，实际你自己带在上下文里就行了」）——**只撤了屏幕这一层**，送出去的那一段
      一个字没少，见下面那两条。所以这里是九区，不是十区。
    */
    /*
      **一个例外：「技能」那一块**（作者 10-10：「上下文展开时……应该在写作守则的下面显示「技能」，然后下方一行有「＋ 添加技能」」）。
      它不是清单上的一段（不在 `contextSections` 里），技能正文是后端附在整份清单**之后**的（`backend/agent.py` 的 `round_text`），
      照送出顺序它该排最后；作者要它挨着写作守则——两样都在说「这一轮照什么做」。所以屏幕上它紧跟守则，别的十区照旧是送出顺序。
      把它挪回别处（比如最后），这里红。
    */
    expect(titles).toEqual([
      "写作守则",
      "技能",
      "当前选区",
      "计划",
      "节拍进度",
      // ~~「前情提要」~~：作者 2026-09-23 让面板上那一格删掉（送照旧，见下面「includeRecap 恒为 true」）。
      "关联正文",
      "关联设定与关系",
      // ~~「此刻在场与称谓」~~：称谓作者 10-06 删了。
      "此刻在场",
      "关联参考资料",
      // 09-30：笔记单开一段（作者：「侧边协作栏的上下文 section 中应该能显示并调整笔记选取」），排在参考资料后面；空着也在——
      // 「＋ 添加笔记」挂在它底下。
      "笔记",
    ]);
  });

  it("shows the selection as a quote rather than something to tick off", () => {
    openWrite();
    openNextRound();
    expect(
      within(section("当前选区")).queryByRole("checkbox"),
    ).not.toBeInTheDocument();
    expect(within(section("当前选区")).getByText("第3章 青绫纸")).toBeInTheDocument();
  });

  it("carries the plan node's whole chain, titles and descriptions", () => {
    openWrite();
    openNextRound();
    expect(
      within(row("北衙旧案 · 2 核心诡计 · 青绫辨伪")).getByText(
        "同一手法要用五次，读者第五次才该看懂。",
      ),
    ).toBeInTheDocument();
  });

  it("counts the words 关联正文 will actually send", () => {
    // 第三章 291 字进得来；第二章会把总数推到 304，超了预算被丢掉，所以这个提示数
    // 的只有当前这一章。
    //
    // ~~第三章 is 303 字 and fits; 第二章 would take the total past 310~~ ——
    // 2026-09-10 前后端把字数口径统一到「不数空白」（`/\s/g`，对上
    // `backend/text_metrics.py` 的 `manuscript_character_count`）之后，第三章从 303
    // 变成 291，累计从 303 / 316 变成 291 / 304。**原来那个 310 是挑在 303 和 316 之
    // 间的，换尺之后 291 + 13 = 304 还在 310 以内**，第二章会被悄悄收进来。预算跟着挪
    // 进 [291, 303]，取 300，和 `contextList.test.ts` 里那两处同一个数。
    budget.words = 300;
    openWrite();
    openNextRound();
    /*
      ~~291（只有当前这一章）~~ → **304**（T5）：前面那几章改成只带**结尾几段**，而且
      **前一章是保底的**——第二章那 13 字的结尾就算把总数推过 300 也带上。接着往下写最
      要紧的恰恰是上一章怎么收的，把它挤掉之后剩下的几章反而没有落点。

      这个数仍然数的是「真的会发出去的那些」，一个字没变；变的是那几章各自要花多少。
    */
    expect(within(section("关联正文")).getByText("约 304 字")).toBeInTheDocument();
    // 前一章进来的是**结尾几段**，不是整章：徽章上直接写着带了几段。
    expect(within(section("关联正文")).getByText("结尾 1 段 · 13 字")).toBeInTheDocument();
  });
});

/**
 * 写作简报那四块接上屏幕之后（T5）。
 *
 * 内容对不对由 `writingBrief.test.ts` 逐块钉；这里问的是**那一头到这一头真的接上了**：
 * 四块在清单上摆出来了，勾着的那几块真的进了请求体，勾掉的那一块真的没进。
 */
describe("上下文清单 · 写作简报那四块", () => {
  it("三块都在清单上，都默认勾着", () => {
    openWrite();
    openNextRound();
    goToChapter("青绫纸");

    const ticked = (title: string) =>
      within(section(title))
        .getAllByRole("checkbox")
        .map((box) => (box as HTMLInputElement).checked);

    expect(ticked("节拍进度").every(Boolean)).toBe(true);
    expect(ticked("此刻在场").every(Boolean)).toBe(true);
  });

  it("勾着的三块真的进了请求体；**文风样例整块没了**", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    goToChapter("青绫纸");
    const sent = await sentContextText(calls);
    expect(sent).toContain("【选区邻近");
    expect(sent).toContain("【这一章的节拍进度");
    expect(sent).toContain("【此刻在场的人");
    /*
      变异点：把 `voiceSection` 加回 `buildWritingBrief`——这一句红。

      2026-09-19 作者整块取消了（「文风样例 取消掉吧」）。~~原来它在清单上、默认不勾。~~
      **`find_style_examples` 那个工具没有动**：那是 AI 自己要用时调的，T7 的表里留着它，
      取消的只是开场清单里这一块。
    */
    expect(sent).not.toContain("【文风样例");
    expect(screen.queryByRole("region", { name: "文风样例" })).toBeNull();
  });

  /** 抬头右边那个数（「4 人」「3 拍」「6 项」）。 */
  const hintOf = (title: string) => {
    const heading = section(title).querySelector("div")!;
    return (heading.textContent ?? "").replace(title, "").trim();
  };

  it("抬头那个数用**块自己的量词**，不是一律「N 项」", () => {
    /*
      变异点：`hintFor` 改回对除 selection/text 外一律 `${entries.length} 项`——这一条红。

      在这之前块给的那句话（「4 人」「3 / 7 拍已写」）根本到不了屏幕：`hintFor` 把它整个
      重算掉了。作者看到的就是那句「此刻在场与称谓 / 1 项」。
    */
    openWrite();
    openNextRound();
    goToChapter("青绫纸");

    // **认的是那个字**，不是「有没有量词」：改回「人」这一条就红（CONTROL 2026-09-19 点名要的）。
    expect(hintOf("此刻在场")).toMatch(/^\d+ 张$/);
    expect(hintOf("节拍进度")).toMatch(/^\d+ 拍$/);
    // 没给量词的那几区照旧「N 项」——这一改只动了给了量词的块。
    expect(hintOf("关联设定与关系")).toMatch(/^\d+ 项$/);
  });

  it("抬头那个数按**当前还勾着的**算 —— 勾掉一个人，它跟着少一个", () => {
    /*
      变异点：让块把构建时算出来的死数直接交上去（`hintFor` 原样用 `section.hint`）——
      勾掉之后数字不动，这一条红。

      `hintFor` 抬头那句 `unticking a chapter must move it` 说的就是这件事；原来那句话
      只对「关联正文」成立（它按字数重算），别的区用的是 `entries.length`，勾掉根本不动。
    */
    openWrite();
    openNextRound();
    goToChapter("青绫纸");

    const before = Number(hintOf("此刻在场").replace(" 张", ""));
    expect(before).toBeGreaterThan(1);

    const box = within(section("此刻在场")).getAllByRole("checkbox")[0];
    fireEvent.click(box);

    expect(Number(hintOf("此刻在场").replace(" 张", ""))).toBe(before - 1);
  });

  /*
    ~~「前情提要」在清单上、默认勾着 / 这一格不画内容 / 勾着送 true、勾掉送 false~~：作者 2026-09-23「上下文中『前情提要 1 项 /
    前情提要 · 前面几章的摘要』删除」。只删面板上那一格——送给 AI 的照旧（那一块的正文后端按预算拼，前端只送这个布尔）。
  */
  it("面板上没有「前情提要」那一格", () => {
    // 变异点：把 `recapSection()` 加回 `buildWritingBrief`——这一条红。
    openWrite();
    openNextRound();
    goToChapter("青绫纸");
    const titles = screen.getAllByRole("region").map((node) => node.getAttribute("aria-label"));
    expect(titles).not.toContain("前情提要");
    expect(screen.queryByText(/前情提要 · 前面几章的摘要/)).toBeNull();
    expect(screen.queryByText(/^前情提要/)).toBeNull();
  });

  it("送出去的 `includeRecap` 恒为 `true`——面板上那一格没了，前情提要照旧带", async () => {
    /*
      变异点：写回「跟着清单里那一格的勾」——那一格没了，找不到就是 false，这一条红。

      断的是**请求体里那一格**：这一块的正文不走 `contextText`，这个布尔是它唯一的通道。
    */
    const calls = openWriteWithAgent();
    openNextRound();
    goToChapter("青绫纸");
    expect(await sentIncludeRecap(calls)).toBe(true);
  });

  it("「前情提要」不进 `contextText` —— 那一块的正文由后端拼", async () => {
    // 它在面板上有一格，但送出去的那一段里不该有它的抬头：两条路，别混成一条。
    const calls = openWriteWithAgent();
    openNextRound();
    goToChapter("青绫纸");
    expect(await sentContextText(calls)).not.toContain("【前情提要】");
  });

  it("「选区邻近」（~~光标前后原文~~，09-30 改名）**摊开的面板上找不到它**（作者 2026-09-19 撤掉了这一块）", () => {
    /*
      变异点：把面板那一层的过滤去掉——这一条当场红。

      和下面那一条是**一对**，缺一不可：这一条只问屏幕，下面那一条只问送出去的文字。
      合成一条的话，「连送带画一起删掉」会照样绿，而作者要的是「屏幕上不画、照旧送」。
    */
    openWrite();
    openNextRound();
    goToChapter("青绫纸");

    const titles = screen
      .getAllByRole("region")
      .map((node) => node.getAttribute("aria-label"));
    // 改了名，判据跟着新名字走——还拿旧名字断，这一条就永远是绿的。
    expect(titles).not.toContain("选区邻近");
    expect(titles).not.toContain("光标前后原文");
  });

  it("「选区邻近」**照旧送出去，内容和今天一样**（抬头跟着改叫「选区邻近」）", async () => {
    /*
      变异点：把这一段从 `list` 里真删掉（而不是只在画的时候过滤）——这一条红。

      代价照实记：看不见就勾不掉了，它照样按 `PASSAGE_RADIUS` 占字数预算。这是作者要的
      ——他要屏幕上少一块，不是模型少一块材料。
    */
    const calls = openWriteWithAgent();
    openNextRound();
    goToChapter("青绫纸");
    const sent = await sentContextText(calls);
    expect(sent).toContain("【选区邻近");
    // 内容还是那几段：光标那一段标着，前后各有几段（`PASSAGE_RADIUS`）。
    expect(sent).toContain("光标在这里");
    /*
      09-30：收起时屏幕上每段只显示 3 行，**实际不截**——送出去的是整段原文。拿章节原文比（不拿屏幕上的字比：数据那一层要是截短了，
      屏幕和请求体会一起短，比不出来）。变异点：把段落截短——这一条红。
    */
    const c3 = work.chapters.find((chapter) => chapter.id === "c3")!;
    const paragraphs = manuscriptParagraphRanges(c3.text)
      .map((range) => c3.text.slice(range.from, range.to).trim())
      .filter((one) => one !== "");
    const block = sent.slice(sent.indexOf("【选区邻近"), sent.indexOf("\n【", sent.indexOf("【选区邻近") + 1));
    for (const paragraph of paragraphs.slice(0, 3)) expect(block).toContain(paragraph);
  });

  it("把「节拍进度」那一块勾掉，它就不进请求体了", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    goToChapter("青绫纸");

    const box = within(section("节拍进度")).getAllByRole("checkbox")[0];
    fireEvent.click(box);
    const sent = await sentContextText(calls);
    // 勾的是第一拍，所以整块不会消失——断的是那一拍不在了。
    expect(sent).not.toContain("雨停（");
    // 别的两块不受牵连——勾掉一条不该把邻居一起带走。
    expect(sent).toContain("【选区邻近");
    expect(sent).toContain("【此刻在场的人");
  });

  it("一份数据两种呈现：面板上只有名字，送给模型的那一份带 id", async () => {
    /*
      P1 定的是「对作者一律说名字，不摆编号」；而模型要靠 id 调工具。两件事不冲突——
      **同一条条目，面板画的是标题，送出去的是 `detail.text`**（`RowExcerpt` 对
      `brief` 这一支不画正文）。

      变异点：让 `RowExcerpt` 把 `brief` 的正文也画出来——面板上当场冒出「k1 · 沈砚」，
      这一条红。

      唯一另一处看得到 id 的地方是「过程」第 1 步底下那份**送出原文**，它的定义就是
      「一字不差地给作者看这一轮真的发了什么」（`margin-panel.test.tsx` 那一条钉着），
      而那份里现有六段本来就全带 id。那是整份清单的口径，不是这一块自己的事。
    */
    const calls = openWriteWithAgent();
    openNextRound();
    goToChapter("青绫纸");

    const shown = section("此刻在场").textContent ?? "";
    expect(shown).toContain("此刻在场");
    expect(shown).not.toContain("k1");
    expect(shown).not.toContain("·");

    const sent = await sentContextText(calls);
    expect(sent).toContain("k1 · 沈砚");
  });

});

describe("上下文清单 · 自动带出", () => {
  it("takes the version in force at 此刻", () => {
    openWrite();
    openNextRound();
    goToChapter("认纸");
    // 第八章由核心诡计节点定在结案前夜；沈砚在那一刻没有自己的版本，
    // 仍沿用青绫抵司那一版。
    expect(badgeOf("沈砚")).toBe("青绫抵司");
  });

  it("leaves out a card that does not hold at 此刻", () => {
    openWrite();
    openNextRound();
    expect(row("程录事")).toBeInTheDocument();

    // 第一章是入司夜，程录事要到青绫抵司才登场。
    goToChapter("入司");
    expect(screen.queryByRole("group", { name: "程录事" })).not.toBeInTheDocument();
  });

  it("takes both sides of a card that turns at 此刻, and says so", () => {
    openWrite();
    openNextRound();
    goToChapter("认纸");
    const relation = row("沈砚 →怀疑→ 程录事");

    expect(badgeOf("沈砚 →怀疑→ 程录事")).toBe("青绫抵司+结案前夜");
    expect(within(relation).getByText("此刻正在改变")).toBeInTheDocument();
    expect(within(relation).getByText(/^先前（青绫抵司）：/)).toBeInTheDocument();
    expect(within(relation).getByText(/^此刻（结案前夜）：/)).toBeInTheDocument();
  });

  /**
   * 这一条以前问的是「那两行摆出来了没有，是不是标成不可用」——纲目还没有落地的
   * 时候，它们是一行灰的、勾不动的、后面缀着「—— 尚未支持 ——」的占位。落地之后
   * 问的还是同一件事（那两行在不在清单里、作者能不能用），只是答案换了形态：占位
   * 那句没有了，「＋ 添加大纲」不再 disabled。
   *
   * **写了纲目的那一行和没写的那一行答案不一样**，所以两行都要在场。写了的（卷一）
   * 勾得动、而且默认就勾上；没写的（第三章）摆在清单里、角标写「还没写」，但勾不动。
   *
   * 角标读的是 fixture 自己那段字，不是抄一个数字进来：写死数字只会在改 fixture 那
   * 天变成一条要人回来对账的谜题。~~`buildOutlineEntry` 用 `outline.length` 算角标~~
   * ——2026-09-10 起它用的是 `manuscriptCharacterCount`（`/\s/g`，不数空白，对上后端
   * `context_list.py` 的 `manuscript_character_count(outline)`），所以这里也得用同一
   * 把尺。**这不是一个空转的改动**：样例书卷一那段纲目里有一个换行，`.length` 是 36，
   * 新尺子是 35，这一条当天就红在「Unable to find an element with the text: 36 字」上。
   */
  it("shows 卷纲 and 章纲 as writable, with 字数 / 还没写 on the badge", () => {
    openWrite();
    openNextRound();

    // 样例书的卷一写了纲目，第三章还没写——两种状态各要一行。
    const volume = row("卷纲 · 卷一 · 青绫");
    expect(
      within(volume).getByText(`${outlineWords(work.volumes[0].outline)} 字`),
    ).toBeInTheDocument();
    expect(within(volume).getByRole("checkbox")).not.toBeDisabled();
    expect(within(volume).getByRole("checkbox")).toBeChecked();

    const chapter = row("章纲 · 第3章 青绫纸");
    expect(within(chapter).getByText("还没写")).toBeInTheDocument();
    // 空的纲目**勾不动**。作者 2026-09-09 实测第 17 条的原话：「正在参考中的卷纲章纲
    // 等如果没写，disabled 状态不能被取消。现在没写点击就能直接 enabled。」——勾上一
    // 段空字送给模型，等于告诉它「这一章的纲目就是空的」，那是句假话；而屏幕上那一行
    // 又确实该在，作者要看见「这里还没写」。所以是摆着、写明还没写、按不动，三件事一
    // 起成立。
    //
    // 这一行以前写的是 `not.toBeDisabled()`，注释是「空的纲目仍然勾得动，只是默认不
    // 占预算」。那是旧行为，不是这条测试问错了问题——`contextList.ts` 的
    // `buildOutlineEntry` 现在算的是 `available: body.length > 0`。判据翻面，问的还是
    // 同一件事。
    expect(within(chapter).getByRole("checkbox")).toBeDisabled();
    // 勾不动之外还要没勾上：`included` 同样跟着 `body.length > 0`。一个勾着却按不动
    // 的框，是把空纲目锁在了清单里，比勾得动更糟。
    expect(within(chapter).getByRole("checkbox")).not.toBeChecked();

    expect(
      screen.getByRole("button", { name: "＋ 添加大纲" }),
    ).not.toBeDisabled();
  });
});

/**
 * 右栏清单每一区底下那一排「＋ …」是**一族**，不是五颗各自为政的按钮。
 *
 * 这一族的字被翻过两次：`08-21` 的 PRD 写着「＋ 加入大纲」，`08-25` 作者第三轮
 * review 裁的却是「「加入」通篇改「添加」」；112 那一单照 PRD 把大纲那颗翻成
 * 「加入」（`94d9d5b`），116 这一单照作者 2026-09-11 的裁决又翻回「添加」，并把
 * PRD 那两行一起改了。**光改字守不住**——它已经被改过两次了，下一次有人拿哪份文档
 * 做判据，这颗按钮还会再翻一次。
 *
 * 所以这里钉的是**族规**，不是五个字符串：
 *
 * - 五颗都在（哪一区底下的按钮被删掉，这里红）；
 * - 五颗的动词是同一个（任何一颗单独跑偏，这里红——不管跑偏的是哪一颗）；
 * - 那个动词不是「加入」（整族一起被翻回去，上一条照样全绿，得这一条来接）。
 *
 * 判据写成规则而不是逐个写死字符串，是为了让**第六颗**也落进网里：写死五个串的
 * 话，将来新加的那一颗爱叫什么叫什么。
 */
describe("上下文清单 · 右栏那一排「添加」按钮是一族", () => {
  /**
   * 每一区底下那一排按钮，按区分组取。
   *
   * 区名不写死——`getAllByRole("region")` 拿到的就是清单上摆出来的那几区，是哪几
   * 区、什么次序由 `上下文清单 · 五区` 钉着，这里只管它们各自底下有几颗按钮。
   */
  const byRegion = () =>
    screen
      .getAllByRole("region")
      // 「下一轮」卡自己也是一个 region（B8-4），不是清单上的一区；live mode 进度面板（P4）也不是。
      .filter((region) => !["上下文", "提议列表"].includes(region.getAttribute("aria-label") ?? ""))
      .map((region) => ({
      title: region.getAttribute("aria-label") ?? "",
      labels: Array.from(
        region.querySelectorAll<HTMLElement>("button[aria-label]"),
      )
        .map((button) => button.getAttribute("aria-label") ?? "")
        .filter((label) => label.startsWith("＋")),
    }));

  const labels = () => byRegion().flatMap((region) => region.labels);

  /**
   * 「＋ 添加大纲」→「添加」。
   *
   * 动词按两个字取：这个仓库里这一族出现过的两个词（「添加」「加入」）都是两个字。
   * 取歪了只会多红一次——一条为了「明写出来的改动」而存在的守卫，宁可多红。
   */
  const verbOf = (label: string) => label.replace(/^＋\s*/, "").slice(0, 2);

  it("十一颗都在——该有得加的每一区底下都有，一共就这十一颗（~~五颗~~：09-30 补上节拍、故事线、时间点、笔记；~~九颗~~：10-10 补上技能；~~十颗~~：10-11 技能分内置 / 外部两颗）", () => {
    openWrite();
    openNextRound();

    // 两区**故意**没有按钮：
    //
    // - 「当前选区」照着光标算出来，不是手工加进来的东西（`section.id !== "selection"`
    //   那道口子）；
    // - 「写作守则」是**全书的规矩**，不是「这个位置相关的东西」——这一区里没有「从别处挑一条
    //   加进来」这回事，它整份由设置页那一栏管（协作栏里那颗「管理」就是去那儿的）。
    //
    /*
      写作简报那四块（T5）同样**故意没有按钮**：它们是照落点和此刻**算出来**的
      ——光标落在哪一段、这一章节拍写到哪、此刻谁在台上、最近写过哪两段——没有
      「从别处挑一条加进来」这回事。要多带一章正文、多带一张卡，走的还是原来那五颗。

      按钮仍旧是五颗：加了四个区没有顺手多长出一颗来（这一句就是这一条的全部意思）。

      ~~五颗~~ **九颗**（09-30）：浮窗开得了、手动挑不了的四类补上了——「计划」底下多「故事线」「时间点」，「关联正文」底下多
      「节拍」，新的「笔记」那一段一颗。简报那几块照旧一颗没有。

      ~~九颗~~ **十颗**（10-10）：新的「技能」那一块底下一颗「＋ 添加技能」（点名本轮直接带上的技能；动词照这一族的「添加」）。

      ~~十颗~~ **十一颗**（10-11）：作者「「添加技能」改为「添加内置技能」，旁边再加上「添加外部技能」」——技能那一块底下两颗。
    */
    expect(
      Object.fromEntries(byRegion().map((region) => [region.title, region.labels.length])),
    ).toEqual({
      写作守则: 0,
      // 10-10：「技能」那一块底下一颗「＋ 添加技能」（作者「应该在写作守则的下面显示「技能」，然后下方一行有「＋ 添加技能」」）；
      // 10-11 分成「＋ 添加内置技能」「＋ 添加外部技能」两颗。
      技能: 2,
      当前选区: 0,
      // 「光标前后原文」2026-09-19 从面板上撤了（照旧送出去），所以这里没有它那一行。
      // ~~计划: 5~~（「＋ 添加技能」放进这一排）：作者 10-10 更正「按钮不应该放在一起」，它在「技能」那一块底下（下面）。
      计划: 4,
      节拍进度: 0,
      // ~~前情提要: 0~~——那一格 2026-09-23 从面板上撤了（作者）。
      关联正文: 2,
      关联设定与关系: 1,
      此刻在场: 0,
      关联参考资料: 1,
      笔记: 1,
    });
  });

  it("每一把框都盖在整个页面上，不画在右栏「上下文」那张卡里（画在卡里的话，520px 的框被右栏裁掉一截、伸出屏幕）", () => {
    /*
      09-30 真浏览器里量的：「＋ 添加计划节点」那几把从前直接画在面板里，`TreePicker` 的 `absolute inset-0` 只盖得住右栏——框的左边在
      x=1086、右栏从 1124 起，标题只剩「加计划节点」。现在一律从 `PickerHost` 开（同「＋ 添加正文」那一把）。jsdom 量不了几何，这里问
      的是框挂在哪一层；几何在 `e2e/context-kinds.spec.ts` 里量。
    */
    openWrite();
    openNextRound();
    const all = labels();
    expect(all.length).toBeGreaterThanOrEqual(9);
    for (const label of all) {
      fireEvent.click(screen.getByRole("button", { name: label }));
      // 上下文本身是一个弹窗了（第二期 2d）：点开的那一把是另一个框，不在上下文那个弹窗里面。
      expect(pickerDialog().closest("[data-next-round]"), label).toBeNull();
      fireEvent.keyDown(document, { key: "Escape" });
    }
  });

  it("五颗的动词是同一个", () => {
    openWrite();
    openNextRound();

    const all = labels();
    // 拿第一颗的动词当尺，不写死是哪两个字：这一条问的只是「五颗一样」。**是不是
    // 「加入」由下一条管**——两条分开写，才看得出是哪一半塌了。
    const verb = verbOf(all[0] ?? "");
    expect(all.filter((label) => verbOf(label) !== verb)).toEqual([]);
  });

  it("那个动词不是「加入」", () => {
    openWrite();
    openNextRound();

    // 上一条只问「五颗一样」——五颗**一起**翻回「加入」它照样全绿。这一条钉的是
    // 方向：作者 2026-09-11 的裁决是「添加」。
    expect(labels().filter((label) => label.startsWith("＋ 加入"))).toEqual([]);
  });

  it("按钮的词和它点开那个框的抬头是同一个词", () => {
    openWrite();
    openNextRound();

    const pairs = labels().map((label) => {
      fireEvent.click(screen.getByRole("button", { name: label }));
      const title = pickerDialog().getAttribute("aria-label") ?? "";
      // 五个框都是 `TreePicker`，Escape 一律关掉；不关掉下一轮 `getByRole("dialog")`
      // 会撞见两个。
      fireEvent.keyDown(document, { key: "Escape" });
      return [label, title] as const;
    });

    // 五个抬头各不相同（「添加计划节点」「添加卷纲与章纲」「添加哪一章正文」「添加
    // 设定与关系」「添加参考资料」），共同的只有开头那个动词。**按钮上写一个词、点开
    // 是另一个词**，是这一族最容易漏掉的那半边——112 那一单当天的形态就是它：屏幕
    // 上写着「＋ 加入大纲」，点开的框抬头写着「添加卷纲与章纲」。
    expect(
      pairs.filter(([label, title]) => !title.startsWith(verbOf(label))),
    ).toEqual([]);
  });
});

describe("上下文清单 · 手动添加", () => {
  /** ＋ 添加设定 → 选卡 → 多选时间点 picker → 确定. */
  function addCard(label: string) {
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加设定" }));
    const picker = screen.getByRole("dialog", { name: "添加设定与关系" });
    fireEvent.click(within(picker).getByRole("button", { name: `选择 ${label}` }));
    return screen.getByRole("dialog", { name: new RegExp("取哪几刻的版本$") });
  }

  it("goes through the multi-select moment picker", () => {
    openWrite();
    openNextRound();
    const moments = addCard("沈砚 →怀疑→ 程录事");
    // 时刻本身与装着它的两层文件夹都标了「← 此刻」。
    expect(within(moments).getAllByText("← 此刻").length).toBeGreaterThan(0);
    fireEvent.click(within(moments).getByRole("button", { name: "确定" }));

    expect(row("沈砚 →怀疑→ 程录事")).toBeInTheDocument();
  });

  it("opens on both sides of the turn and prefills the note", () => {
    openWrite();
    openNextRound();
    goToChapter("认纸");
    const moments = addCard("沈砚 →隶属→ 巡夜司");
    // 隶属那条在此刻没有自己的版本，所以只默认选一刻，也不预填说明。
    fireEvent.click(within(moments).getByRole("button", { name: "确定" }));
    expect(
      within(row("沈砚 →隶属→ 巡夜司")).queryByText(/这一刻正在转变/),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "移除 沈砚 →隶属→ 巡夜司" }));
    const turning = addCard("沈砚 →怀疑→ 程录事");
    expect(
      within(turning).getByText(/这张卡此刻正在改变，已替你选上前后两版/),
    ).toBeInTheDocument();
    fireEvent.click(within(turning).getByRole("button", { name: "确定" }));

    const added = row("沈砚 →怀疑→ 程录事");
    expect(badgeOf("沈砚 →怀疑→ 程录事")).toBe("青绫抵司+结案前夜");
    expect(
      within(added).getByLabelText("沈砚 →怀疑→ 程录事 的说明"),
    ).toHaveValue("这一刻正在转变……");
  });

  it("pins a hand-added entry and puts it after the automatic ones", () => {
    openWrite();
    openNextRound();
    goToChapter("入司");
    const before = titlesIn("关联设定与关系");
    expect(before).not.toContain("程录事");

    const moments = addCard("程录事");
    fireEvent.click(within(moments).getByRole("button", { name: "确定" }));

    const after = titlesIn("关联设定与关系");
    expect(after.at(-1)).toBe("程录事");
    expect(after.slice(0, -1)).toEqual(before);
    expect(within(row("程录事")).getByLabelText("手动添加")).toBeInTheDocument();
  });

  it("takes a hand-added card at a moment it was never active at", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    goToChapter("入司");
    const moments = addCard("程录事");
    fireEvent.click(within(moments).getByRole("button", { name: "确定" }));

    // 此刻尚未出场的卡不与既成事实混排，送出时自带一句说明这一点的抬头。
    expect(await sentContextText(calls)).toContain("【以下尚未在正文中发生");
  });

  /**
   * PRD（`08-15-story-structure-unification`）：当前故事时间早于某张卡的存在区间起点时，「该卡标记为『此刻尚未
   * 出现』并默认不注入，作者可手工加入」。后两半上面两条钉着（默认不在清单里、手工加进来之后单独一段抬头）；
   * 这一条钉**标记**：作者在选择器里挑它的那一刻，那一行上就写着「此刻尚未出现」，不是它的类型。
   * 对照组是此刻已经成立的沈砚——只断言程录事那一行的话，把所有行都写成这句也能绿。
   */
  it("此刻还没出场的卡，选择器那一行上写着「此刻尚未出现」", () => {
    openWrite();
    openNextRound();
    goToChapter("入司");
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加设定" }));
    const picker = screen.getByRole("dialog", { name: "添加设定与关系" });

    expect(
      within(picker).getByRole("button", { name: "选择 程录事" }),
    ).toHaveTextContent("此刻尚未出现");
    expect(
      within(picker).getByRole("button", { name: "选择 沈砚" }),
    ).not.toHaveTextContent("此刻尚未出现");
  });

  it("removes a hand-added entry with ✕", () => {
    openWrite();
    openNextRound();
    goToChapter("入司");
    const moments = addCard("程录事");
    fireEvent.click(within(moments).getByRole("button", { name: "确定" }));

    fireEvent.click(screen.getByRole("button", { name: "移除 程录事" }));
    expect(screen.queryByRole("group", { name: "程录事" })).not.toBeInTheDocument();
  });

  it("adds a chapter through the shared chapter picker", async () => {
    // 第一章 has to be outside the budget for there to be anything to add back.
    //
    // ~~310~~ → 300：字数换成了不数空白的那把尺（`/\s/g`，见 `manuscript.ts` 的
    // `manuscriptCharacterCount`），第三章从 303 掉到 291，倒着填的累计从
    // 303 / 316 / 330 变成 291 / 304 / 318。310 原来卡在 303 和 316 中间，现在
    // 它比 304 还大，第二章也进得来，第一章就成了「第一个超预算的那一章」——
    // 而超预算的第一章照旧要列出来，于是这一条当天红在
    // 「expected [ … ] to not include '第一章 入司'」上。300 落在 291 和 304
    // 之间，把「第三章进、第二章第一个超」这个原意原封不动搬回来。
    /*
      ~~300~~ → **130**（T5）：前面那几章改成只带结尾几段之后，全书的结尾加起来才 148 字
      （第三章 121、第二章 13、第一章 14），300 的预算里一章都不会掉出去，这一条要的
      「第一章还没进清单」就不成立了。

      130 落在 121 和 134 之间，把原意原封不动搬回来：第三章的结尾进得来（121），第二章
      是**第一个超预算的**——列出来但不勾，然后就此打住，第一章根本不会被列到。
    */
    budget.words = 130;
    const calls = openWriteWithAgent();
    openNextRound();
    goToChapter("认纸");
    // ~~`not.toContain("入司")`~~ → 写全称。清单上每一条章都连着号
    // （`chapterLabel`），手动加进去的这一条也一样（`session.tsx` 的 `case "text":`
    // ——它是那条路上最后一处还裸用 `chapter.title` 的地方，跟着 `contextList.ts` 的
    // 另外四处一起收齐了）。裸写「入司」的话这一句恒真，就不再是「第一章还没进清
    // 单」的意思了。
    expect(titlesIn("关联正文")).not.toContain("第1章 入司");

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加正文" }));
    const picker = screen.getByRole("dialog", { name: "添加哪一章正文" });
    fireEvent.click(within(picker).getByRole("button", { name: "选择 第1章 入司" }));

    // 变异：这两行换回 `chapter.title` → 这一句红成
    // `Expected: "第1章 入司" / Received: "入司"`。
    expect(titlesIn("关联正文").at(-1)).toBe("第1章 入司");
    expect(await sentContextText(calls)).toContain("沈砚入司的那个晚上没有月亮。");
  });

  /**
   * 152-FE：手动加进来的那一章，字数跟着正文走，不是停在载入时服务端算好的 `wordCount` 上。
   *
   * 151 把 `contextList.ts` 的 `chapterWords` 改成数正文，`session.tsx` 手动加一章那一条（`case "text"`）改成调它；
   * 自动带出那一半有测试守着，手动这一半没有——把那一句抄回 `chapter.wordCount`，三个文件一条都不红（调度员复核量到）。
   *
   * 走法：先在青绫纸里打几个字，让它的 `wordCount` 过期；再把光标挪到入司——自动那一半只往前补，入司前面没有章，
   * 所以青绫纸不在清单上——用「＋ 添加正文」把青绫纸加进来，那一行的「N 字」必须是打过字之后抬头那个数。
   */
  it("手动加进来的那一章，字数是打过字之后的数，不是载入时的 wordCount", () => {
    const loaded = work.chapters.find((chapter) => chapter.title === "青绫纸")?.wordCount;
    if (loaded === undefined) throw new Error("样例书里没有青绫纸");

    openWrite();
    openNextRound();
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    editor.textContent = `${editor.textContent ?? ""}\n\n回归测试补一句。`;
    fireEvent.input(editor);
    const after = headerWordCount("青绫纸");
    // 前提：这一章的 `wordCount` 真的过期了——否则两把尺算出来一样，这一条恒绿。
    expect(after).toBe(loaded + "回归测试补一句。".length);

    goToChapter("入司");
    expect(titlesIn("关联正文")).not.toContain("第3章 青绫纸");
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加正文" }));
    const picker = screen.getByRole("dialog", { name: "添加哪一章正文" });
    fireEvent.click(within(picker).getByRole("button", { name: "选择 第3章 青绫纸" }));

    expect(titlesIn("关联正文").at(-1)).toBe("第3章 青绫纸");
    expect(within(row("第3章 青绫纸")).getByText(`${after} 字`)).toBeInTheDocument();
  });

  it("adds a plan node and a 资料 by hand", () => {
    openWrite();
    openNextRound();
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加计划节点" }));
    const plan = screen.getByRole("dialog", { name: "添加计划节点" });
    fireEvent.click(
      within(plan).getByRole("button", { name: "选择 主线 · 3 当众揭穿" }),
    );
    expect(titlesIn("计划").at(-1)).toBe("主线 · 3 当众揭穿");

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加参考资料" }));
    const material = screen.getByRole("dialog", { name: "添加参考资料" });
    fireEvent.click(
      within(material).getByRole("button", { name: "选择 唐代巡夜职掌摘录" }),
    );
    expect(titlesIn("关联参考资料").at(-1)).toBe("唐代巡夜职掌摘录");
  });

  it("carries the author's own line into the sent text", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    fireEvent.click(screen.getByRole("button", { name: "为 北衙 添加说明文本" }));
    fireEvent.change(screen.getByLabelText("北衙 的说明"), {
      target: { value: "只提一句界限，不要展开。" },
    });

    expect(await sentContextText(calls)).toContain("作者说明：只提一句界限，不要展开。");
  });
});

describe("上下文清单 · 已添加的不再给选", () => {
  /**
   * 四个 ＋添加 picker 各走一遍：加一条，再打开同一个 picker，那一行还在原地，
   * 但已经点不动了，行上写着为什么。
   *
   * 四个用例分别拿到自己那一行，最后一个用例把四行的样式并排比一次——这一条
   * 才是重点：作者只该学一次「变淡了就是已经加过」。
   */
  function addedSettingRow(): HTMLElement {
    goToChapter("入司");
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加设定" }));
    const picker = screen.getByRole("dialog", { name: "添加设定与关系" });
    fireEvent.click(within(picker).getByRole("button", { name: "选择 程录事" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: new RegExp("取哪几刻的版本$") }),
      ).getByRole("button", { name: "确定" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加设定" }));
    return within(
      screen.getByRole("dialog", { name: "添加设定与关系" }),
    ).getByRole("button", { name: "选择 程录事 · 已添加" });
  }

  function addedTextRow(): HTMLElement {
    // 第一章得先落在预算外，才有东西可以加回来。
    // ~~310~~ → 300，和上面 `adds a chapter through the shared chapter picker`
    // 同一个理由：新尺子不数空白，倒着填的累计成了 291 / 304 / 318，310 已经不再
    // 把第一章挡在外面。
    budget.words = 300;
    goToChapter("认纸");
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加正文" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "添加哪一章正文" }),
      ).getByRole("button", { name: "选择 第1章 入司" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加正文" }));
    return within(
      screen.getByRole("dialog", { name: "添加哪一章正文" }),
    ).getByRole("button", { name: "选择 第1章 入司 · 已添加" });
  }

  function addedPlanRow(): HTMLElement {
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加计划节点" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "添加计划节点" }),
      ).getByRole("button", { name: "选择 主线 · 3 当众揭穿" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加计划节点" }));
    return within(
      screen.getByRole("dialog", { name: "添加计划节点" }),
    ).getByRole("button", { name: "选择 主线 · 3 当众揭穿 · 已添加" });
  }

  function addedMaterialRow(): HTMLElement {
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加参考资料" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "添加参考资料" }),
      ).getByRole("button", { name: "选择 唐代巡夜职掌摘录" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加参考资料" }));
    return within(
      screen.getByRole("dialog", { name: "添加参考资料" }),
    ).getByRole("button", { name: "选择 唐代巡夜职掌摘录 · 已添加" });
  }

  it("⑤ 已添加的设定不再给选", () => {
    openWrite();
    openNextRound();
    expect(addedSettingRow()).toBeDisabled();
  });

  it("⑥ 已添加的章节不再给选，连它的节拍一起", () => {
    openWrite();
    openNextRound();
    const chapter = addedTextRow();
    expect(chapter).toBeDisabled();
    // 节拍行交回的也是同一章，留着就是一行点了没反应的按钮。
    expect(
      within(screen.getByRole("dialog", { name: "添加哪一章正文" })).getByRole(
        "button",
        { name: "选择 夜试 · 已添加" },
      ),
    ).toBeDisabled();
    // 别的章一点没受影响。
    expect(
      within(screen.getByRole("dialog", { name: "添加哪一章正文" })).getByRole(
        "button",
        { name: "选择 第2章 名册" },
      ),
    ).toBeEnabled();
  });

  it("⑦ 已添加的计划节点不再给选", () => {
    openWrite();
    openNextRound();
    expect(addedPlanRow()).toBeDisabled();
  });

  it("⑧ 已添加的资料不再给选", () => {
    openWrite();
    openNextRound();
    expect(addedMaterialRow()).toBeDisabled();
  });

  it("点不动，而且清单里也没有多出第二条", () => {
    openWrite();
    openNextRound();
    const material = addedMaterialRow();
    fireEvent.click(material);

    expect(
      titlesIn("关联参考资料").filter((title) => title === "唐代巡夜职掌摘录"),
    ).toHaveLength(1);
  });

  it("四处长得一模一样，禁用样式只有一套", () => {
    const looks = [
      addedSettingRow,
      addedTextRow,
      addedPlanRow,
      addedMaterialRow,
    ].map((open) => {
      openWrite();
      openNextRound();
      const found = open();
      const look = {
        className: found.className,
        ariaDisabled: found.getAttribute("aria-disabled"),
        reason: within(found).getByText("已添加").className,
      };
      cleanup();
      budget.words = undefined;
      return look;
    });

    expect(new Set(looks.map((look) => JSON.stringify(look))).size).toBe(1);
    expect(looks[0].className).toContain("cursor-not-allowed");
    expect(looks[0].className).toContain("opacity-45");
    expect(looks[0].ariaDisabled).toBe("true");
  });
});

describe("上下文清单 · 资料条目为什么在这里", () => {
  /** `reason` 空着、`useWhen` 有字的一条——真实数据里配不出来，见 `handMade`。 */
  function bareReason(): ContextEntry {
    return {
      id: "material:m-bare",
      section: "material",
      title: "没写用场的一张资料",
      sendTitle: "没写用场的一张资料",
      badge: "",
      included: true,
      available: true,
      pinned: false,
      note: "",
      reason: "",
      detail: {
        kind: "material",
        materialId: "m-bare",
        useWhen: "写纸色、封缄、辨伪",
        body: "开元二十三年，尚书省下符……",
      },
    };
  }

  it("资料条目上写着它为什么在这里", () => {
    openWrite();
    openNextRound();
    expect(
      within(row("青绫与笺纸笔记")).getByText("用于写纸色、封缄、辨伪"),
    ).toBeInTheDocument();
    expect(
      within(row("唐代巡夜职掌摘录")).getByText("用于写值夜程序、报火旧例"),
    ).toBeInTheDocument();
  });

  it("那句话照抄 reason，不拿 useWhen 现拼一遍", () => {
    handMade.materials = [bareReason()];
    openWrite();
    openNextRound();

    // 这一条身上 `useWhen` 是有字的。现拼的话屏幕上会冒出这句话来。
    expect(
      within(row("没写用场的一张资料")).queryByText("用于写纸色、封缄、辨伪"),
    ).toBeNull();
  });

  it("reason 是空串就整行不出现，不出一个光秃秃的「用于」", () => {
    handMade.materials = [bareReason()];
    openWrite();
    openNextRound();

    // 空串照出是一个没有字的元素，只按文字找找不着，所以按形状找。
    expect(within(row("没写用场的一张资料")).queryByRole("note")).toBeNull();
  });

  it("设定卡不吃这一行：「此刻正在改变」在行上只说一次", () => {
    openWrite();
    openNextRound();
    goToChapter("认纸");
    const relation = row("沈砚 →怀疑→ 程录事");

    // `reason` 一字段两用：设定卡那一支装的是状态词，不是来由。闸门要是只看
    // 「`reason` 非空」，这句话会在同一行上被印第二遍。
    expect(within(relation).getAllByText("此刻正在改变")).toHaveLength(1);
    expect(within(relation).queryByRole("note")).toBeNull();
  });

  it("作者手工加进来的资料卡，行上显示的还是「用于…」", () => {
    openWrite();
    openNextRound();
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加参考资料" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "添加参考资料" })).getByRole(
        "button",
        { name: "选择 唐代巡夜职掌摘录" },
      ),
    );

    const added = row("唐代巡夜职掌摘录");
    // 手工加进来的那一条顶掉了自动带出的那一条，屏幕上只剩这一行。
    expect(within(added).getByLabelText("手动添加")).toBeInTheDocument();
    expect(
      within(added).getByText("用于写值夜程序、报火旧例"),
    ).toBeInTheDocument();
    // 「是我自己加的」由 📌 和 ✕ 说，不该占掉这一行。
    expect(within(added).queryByText("手动加入")).toBeNull();
  });
});

describe("上下文清单 · 页边说明", () => {
  it("① 顶部说明只讲清单是怎么来的", () => {
    openWrite();
    openNextRound();
    expect(screen.getByText("基于当前选区自动计算")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("随光标变");
  });

  it("③ ✎ 按上有字，没说明时是「添加」，有说明时是「编辑」", () => {
    openWrite();
    openNextRound();
    expect(
      within(row("北衙")).getByRole("button", { name: "为 北衙 添加说明文本" }),
    ).toHaveTextContent("添加说明文本");

    fireEvent.click(screen.getByRole("button", { name: "为 北衙 添加说明文本" }));
    fireEvent.change(screen.getByLabelText("北衙 的说明"), {
      target: { value: "只提一句界限，不要展开。" },
    });
    fireEvent.blur(screen.getByLabelText("北衙 的说明"));

    expect(
      within(row("北衙")).getByRole("button", { name: "为 北衙 编辑说明文本" }),
    ).toHaveTextContent("编辑说明文本");
    expect(
      within(row("北衙")).queryByRole("button", { name: "为 北衙 添加说明文本" }),
    ).toBeNull();
  });

  it("时间那一格是**纯文字**，点下去什么都不发生", () => {
    /*
      变异点：把它改回可点的链接（`<button onClick={jumpToCard}>`）——这一条红。

      断的是**功能落在哪**，不是「有两个按钮」：那一格上没有 button 这个 role，而它旁边
      那两颗各自还在（下面两条分别问它们走的是哪条路）。
    */
    openWrite();
    openNextRound();
    const badge = within(row("沈砚")).getByLabelText(/^沈砚 · ◷/);
    expect(badge.tagName).toBe("SPAN");
    expect(badge.closest("button")).toBeNull();
    // 那一格上也不该再有下划线那种「我是链接」的暗示。
    expect(badge.className).not.toContain("underline");
  });

  it("✎ 走的是**选取时间节点**那条路，↗ 走的是**跳转**那条路 —— 两颗没接反", () => {
    /*
      变异点：两颗接反（✎ 接 jumpToCard、↗ 接 pickMoments）——这一条红。

      分得开它们的是**按下去发生了什么**：✎ 开的是多选 picker（屏幕上出现「取哪几刻的
      版本」），↗ 把人带到世界观页那张卡。只断「有两颗按钮」的话，接反了照样绿。
    */
    openWrite();
    openNextRound();

    fireEvent.click(pickButton("沈砚"));
    const picker = screen.getByRole("dialog", { name: new RegExp("取哪几刻的版本$") });
    expect(picker).toBeInTheDocument();
    fireEvent.click(within(picker).getByRole("button", { name: "确定" }));

    fireEvent.click(jumpButton("沈砚"));
    // 跳到了世界观页那张卡：卡上那一版描述的原话出现在屏幕上（同下面那条现成的判据）。
    expect(screen.getByDisplayValue(/巡夜司夜官/)).toBeInTheDocument();
  });

  it("④ 换版本改叫选取时间节点", () => {
    openWrite();
    openNextRound();
    /*
      **2026-09-19 起这颗只有图标**（作者：「在时间旁边有一个编辑笔 icon」），所以不再断
      「按上有这几个字」，改断它在时间那一格旁边、可及名字仍然写全——读屏和判据都靠它。
    */
    const pick = pickButton("沈砚");
    expect(pick).toBeInTheDocument();
    expect(pick.textContent).not.toContain("选取时间节点");
    // 它和时间那一格挨着（同一个爹），不在底下那一排。
    expect(pick.parentElement?.parentElement).toContainElement(
      within(row("沈砚")).getByLabelText(/^沈砚 · ◷/),
    );
    expect(document.body.textContent).not.toContain("换版本");
  });

  it("⑪ 底部那条「当前故事时间来源」已经整条删掉", () => {
    openWrite();
    openNextRound();
    expect(document.body.textContent).not.toContain("当前故事时间来源");
    // 那枚时间标签不在这一条的范围里，仍然照旧——只是它 2026-09-09 从页边搬去了正文
    // 抬头，所以这里不再往侧栏里找。在哪一格由「摆在历史那一列里」那一条钉。
    // 上下文弹窗最上面「此刻」也是这一颗（第二期 2d，同一份状态）：弹窗开着时屏幕上两颗，正文抬头那一颗照旧在。
    expect(
      screen.getAllByRole("button", { name: "当前故事时间：青绫抵司" }).filter((one) => one.closest("[data-context-dialog]") === null),
    ).toHaveLength(1);
  });
});

describe("上下文清单 · 稀疏覆盖", () => {
  /** 选取时间节点 → 在多选 picker 里改选 → 确定. */
  function reVersion(title: string, toggle: RegExp) {
    fireEvent.click(pickButton(title));
    const moments = screen.getByRole("dialog", {
      name: new RegExp("取哪几刻的版本$"),
    });
    fireEvent.click(within(moments).getByRole("checkbox", { name: toggle }));
    fireEvent.click(within(moments).getByRole("button", { name: "确定" }));
  }

  it("keeps an edited entry while the untouched ones follow the caret", () => {
    openWrite();
    openNextRound();
    expect(badgeOf("沈砚")).toBe("初始+青绫抵司");
    expect(badgeOf("青绫纸")).toBe("初始+青绫抵司");

    // 只改沈砚这一条：去掉初始那一版，只留此刻。
    reVersion("沈砚", /^选择 初始/);
    expect(badgeOf("沈砚")).toBe("青绫抵司");

    // 光标退回第一章，此刻变成入司夜——默认清单跟着变了一个世界。
    goToChapter("入司");
    expect(badgeOf("青绫纸")).toBe("初始");
    // 改过的那一条不动，而且顺序词随新的此刻重算成「将来」。
    expect(badgeOf("沈砚")).toBe("青绫抵司");
    expect(
      within(row("沈砚")).getByText(/^将来（青绫抵司）：/),
    ).toBeInTheDocument();
  });

  it("keeps a tick the same way", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    fireEvent.click(screen.getByLabelText("选中 北衙"));
    expect(screen.getByLabelText("选中 北衙")).not.toBeChecked();

    goToChapter("入司");
    expect(screen.getByLabelText("选中 北衙")).not.toBeChecked();
    expect(await sentContextText(calls)).not.toContain("文官档案所在");
  });

  it("puts one entry's version back with ⟲", () => {
    openWrite();
    openNextRound();
    reVersion("沈砚", /^选择 初始/);
    expect(
      screen.queryByRole("button", { name: "把 青绫纸 的版本退回默认" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "把 沈砚 的版本退回默认" }));
    expect(badgeOf("沈砚")).toBe("初始+青绫抵司");
  });

  it("resets everything from the top", () => {
    openWrite();
    openNextRound();
    reVersion("沈砚", /^选择 初始/);
    fireEvent.click(screen.getByLabelText("选中 北衙"));
    expect(screen.getByText("已手动改动 2 处")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重置上下文清单" }));

    expect(badgeOf("沈砚")).toBe("初始+青绫抵司");
    expect(screen.getByLabelText("选中 北衙")).toBeChecked();
    expect(screen.getByRole("button", { name: "重置上下文清单" })).toBeDisabled();
  });

  /**
   * 作者 2026-09-14：「右栏上下文面板「已手动改动 N 处」换章后不更新，停在旧章的数。」
   *
   * 数的是**这一份清单上**动过的行（`session.tsx` 的 `manualChangeCount`），不是两本账的总条数：在
   * 第三章勾掉一个只有第三章清单上才有的计划节点，切到第一章，那一行不在清单上，顶上就该回到「基于
   * 当前选区自动计算」；切回来，那一处还在——账换章不清（上面「keeps a tick the same way」钉着）。
   *
   * 变异：`ContextPanel` 的 `touched` 换回 `Object.keys(overrides).length + additions.length`
   * → 切到第一章那一步还说「已手动改动 1 处」，这一条红。
   */
  it("「已手动改动 N 处」跟着换章走：数的是这一章清单上动过的行", () => {
    openWrite();
    openNextRound();
    const node = "北衙旧案 · 2 核心诡计 · 青绫辨伪";
    fireEvent.click(screen.getByLabelText(`选中 ${node}`));
    expect(screen.getByText("已手动改动 1 处")).toBeInTheDocument();

    goToChapter("入司");
    // 地基：那一行确实不在第一章的清单上——不然这一条问的不是这件事。
    expect(screen.queryByRole("group", { name: node })).toBeNull();
    expect(screen.getByText("基于当前选区自动计算")).toBeInTheDocument();
    expect(screen.queryByText(/已手动改动/)).toBeNull();

    goToChapter("青绫纸");
    expect(screen.getByLabelText(`选中 ${node}`)).not.toBeChecked();
    expect(screen.getByText("已手动改动 1 处")).toBeInTheDocument();
  });

  it("drops a hand-added entry on reset too", () => {
    openWrite();
    openNextRound();
    goToChapter("入司");
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加设定" }));
    const picker = screen.getByRole("dialog", { name: "添加设定与关系" });
    fireEvent.click(within(picker).getByRole("button", { name: "选择 程录事" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: new RegExp("取哪几刻的版本$") }),
      ).getByRole("button", { name: "确定" }),
    );
    expect(row("程录事")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重置上下文清单" }));
    expect(screen.queryByRole("group", { name: "程录事" })).not.toBeInTheDocument();
  });
});

describe("上下文清单 · 送出", () => {
  it("sends the sections in the order the panel lists them", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    const text = await sentContextText(calls);
    const order = [
      "【正在写的位置】",
      "【这一段的安排",
      "【正文】",
      "【设定与关系】",
      "【参考资料】",
    ].map((heading) => text.indexOf(heading));

    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("sends the cards in the order the panel lists them", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    const text = await sentContextText(calls);
    // 卡名也会出现在别的卡的描述里（沈砚那一版就提到青绫纸），所以按行首对齐。
    // 行首现在是这张卡的域内 id，先把 `<id> · ` 削掉再对齐——问的还是同一个顺序。
    const block = text.slice(text.indexOf("【设定与关系】"));
    const cards =
      "\n" +
      block
        .split("\n")
        .slice(1)
        .map((line) => line.replace(/^[^\s·]+ · /, ""))
        .join("\n");
    const listed = titlesIn("关联设定与关系").filter(
      (title) => !title.includes("→"),
    );
    const sent = listed.map((title) => cards.indexOf(`\n${title}`));
    expect(sent.every((at) => at >= 0)).toBe(true);
    expect([...sent].sort((a, b) => a - b)).toEqual(sent);
  });

  it("names no time point on a single-version card, and both on a pair", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    goToChapter("认纸");
    const text = await sentContextText(calls);

    expect(text).toContain("沈砚 —— 巡夜司夜官。已认出青绫纸来自北衙内库");
    expect(text).toContain("先前（青绫抵司）—— ");
    expect(text).toContain("此刻（结案前夜）—— ");
    expect(text).not.toContain("（截至：");
  });

  it("leaves out anything unticked", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    expect(await sentContextText(calls)).toContain("南衙下属，掌夜巡与火盗");

    fireEvent.click(screen.getByLabelText("选中 巡夜司"));
    expect(await sentContextText(calls)).not.toContain("南衙下属，掌夜巡与火盗");
  });

  /**
   * 这一条以前钉的是「纲目一个字都不出去」——那时候它还没有落地，摆在清单上只是
   * 一行按不动的占位，勾不勾都不该影响送出去的字。落地之后钉的是同一个位置上的
   * 新答案：纲目**会**出去，而且要出在【安排】那一块里、不许混进【正文】——纲目
   * 是还没写进正文的计划，模型把它当成已发生的正文续下去，就是写重。
   *
   * 「勾不勾都一样」也换成了「跟着勾选走」：这一行现在是作者能开能关的，关掉之后
   * 送出去的字里就不该再有它。
   */
  it("sends 卷纲 in the 安排 block, never inside 正文, and drops it when unticked", async () => {
    const calls = openWriteWithAgent();
    openNextRound();
    const text = await sentContextText(calls);
    const body = work.volumes[0].outline.split("\n")[0];

    expect(text).toContain("卷纲 · 卷一 · 青绫");
    expect(text).toContain(body);
    // 位置断言，不是「在不在」：纲目那一段要落在【正文】开始之前。
    expect(text.indexOf(body)).toBeGreaterThan(0);
    expect(text.indexOf(body)).toBeLessThan(text.indexOf("【正文】"));

    fireEvent.click(screen.getByLabelText("选中 卷纲 · 卷一 · 青绫"));
    expect(await sentContextText(calls)).not.toContain(body);
  });
});

describe("上下文清单 · 版本标签", () => {
  it("jumps to that card at that moment on the world page", () => {
    openWrite();
    openNextRound();
    goToChapter("认纸");
    // 跳转从「点那一格字」改成「点旁边那颗 ↗」（作者 2026-09-19）。
    fireEvent.click(jumpButton("沈砚"));

    // 世界观页打开在沈砚这张卡的青绫抵司那一刻，描述是那一版的原话。
    expect(
      screen.getByDisplayValue(/已认出青绫纸来自北衙内库，仍未拆信/),
    ).toBeInTheDocument();
  });
});

/**
 * 创作页剩下的两处箭头：时间徽章（有开合，弹层锚在它上面）和弹层里那行
 * 「改用别的时间点…」（下拉指示，常态朝下）。两处都改成画出来的 chevron——
 * ⌄(U+2304) / ⌵(U+2335) 在技术符号区，各字体的字面大小与基线都不统一。
 */
describe("创作页箭头收口", () => {
  it("时间徽章的箭头随开合翻面", () => {
    openWrite();

    const badge = screen.getByRole("button", { name: /^当前故事时间：/ });
    const chevronClass = () => {
      // 徽章打头那颗钟也是画的了（`clock`，UIPOLISH 2，带 `data-icon`）：认不带 `data-icon` 的那一颗（`Chevron`）。
      const drawn = badge.querySelector("svg:not([data-icon])");
      if (!drawn) throw new Error("时间徽章上没有画出 chevron");
      return drawn.getAttribute("class") ?? "";
    };

    expect(chevronClass()).not.toContain("rotate-180");
    fireEvent.click(badge);
    expect(chevronClass()).toContain("rotate-180");
  });

  it("两处都画出来，没有一处还是打出来的", () => {
    openWrite();
    const badge = openBadge();
    const row = within(
      screen.getByRole("dialog", { name: "选择当前故事时间" }),
    ).getByRole("button", { name: /改用别的时间点/ });

    expect(badge.textContent).not.toMatch(/[⌄⌵⌃▸▾]/);
    expect(row.textContent).not.toMatch(/[⌄⌵⌃▸▾]/);
    // 「不含那个字符」把箭头整个删掉也满足，所以还要它们真在那儿。
    expect(badge.querySelector("svg")).not.toBeNull();
    expect(row.querySelector("svg")).not.toBeNull();
  });
});

/**
 * 甲（回车即分段）之下,「段」在产品里的意思变了:从此不再区分「行」和文学意义
 * 上的「段」。页边这句提示是界面上唯一解释这件事的地方,原话「范围**始终**按整段
 * 吸附」不算假,但读者会拿自己心里的「段」去理解它,而那个理解已经不对了。
 * 这条测试守的就是这句话——不是守它好看,是守它别被退回去。
 */
describe("节拍范围提示语 · 说清楚一次回车就是一段", () => {
  /** 选中一个已经有范围的节拍,页边就换成拖动控制柄的说明。 */
  function selectBeat() {
    openWrite();
    fireEvent.click(screen.getByRole("button", { name: /节拍「未拆的信」字数/ }));
  }

  it("选中节拍后,提示语点明一次回车就是一段", () => {
    selectBeat();

    expect(
      screen.getByText(
        "在正文里上下拖动就改这个节拍的范围，点一下切到别的节拍；横向起止控制柄照旧可用。范围按整段吸附，一次回车就是一段。",
      ),
    ).toBeInTheDocument();
  });

  it("不再说「始终按整段吸附」——那句话现在是空的", () => {
    selectBeat();

    expect(document.body.textContent).not.toContain("范围始终按整段吸附");
  });

  /**
   * 波5 把正文上的按下拖动接管成了「改这个节拍的范围」,点一下改成了「切到那个节拍」。
   * 这两件事在界面上**没有任何别的地方**说得出来:没有光标、没有把手、没有提示气泡,
   * 手势本身是隐形的。旧句只讲控制柄,照着它做的人永远发现不了新手势——
   * 「模式可发现」这条要求就落在这一句上。
   *
   * 两个方向都断言:新说法在,**旧说法不在**。只断言前者的话,把新句追加在旧句后面
   * 也能绿,而那正是「提示语越写越长、旧的错话留在里面」的开始。
   */
  it("提示语讲清了新手势:正文里拖=改范围、点一下=切节拍、按整段吸附", () => {
    selectBeat();

    const hint = document.body.textContent ?? "";
    expect(hint).toContain("在正文里上下拖动就改这个节拍的范围");
    expect(hint).toContain("点一下切到别的节拍");
    expect(hint).toContain("按整段吸附");
    // 旧句只讲控制柄——照着它做,正文上的拖动永远发现不了。
    expect(hint).not.toContain(
      "上下拖动正文中的横向起止控制柄；范围按整段吸附",
    );
  });
});

// ---------------------------------------------------------------------------
// 卷上那颗〔＋〕：在这一卷的末尾建章（非空包，AC10 的后身）
// ---------------------------------------------------------------------------

/**
 * ~~落点规则在 `design.md:79-80`：建在**当前章所在的卷**里、接在它后面；当前章
 * 没有卷（或没有当前章）才落到卷外末尾。~~
 *
 * ~~**这条规则 2026-09-09 被作者实测推翻了**……现在的规则是一句话：**落在全书最后一格**
 * ——`volumeBuckets` 的最后一桶、那一桶的末尾。~~
 *
 * **2026-09-12 作者改了入口**：「现在原本的+改成「+ 新增卷」……在卷上最右侧添加+号，点击
 * +号后在该卷结尾新增章节。」所以落点跟着入口走：点的是哪一卷上的〔＋〕，就落在哪一卷的
 * 末尾。有了卷之后「未分卷」那一行不再挂〔＋〕（作者同一天：「一个卷都没有时，章建进
 * 「未分卷」；有了卷以后只建进卷里。」）。
 *
 * 这一族**必须点第一卷**：样例书有两卷，全书最后一桶是卷二。点卷二的〔＋〕的话，「无条件
 * 落在全书最后一桶」这种退回旧规矩的写法照样绿。
 */
/** 写入排在队列里发，所以断言之前要把队列跑完。同 `session.test.tsx`。 */
async function settleWrites() {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
}

/**
 * 只要建章那一发。`/chapters` 这个前缀底下还有存正文、存节拍那几条路由，按
 * 子串取会把它们一起捞进来。
 */
function chapterCreations() {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.map(([input, init]) => ({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      body: init?.body === undefined ? undefined : withoutBase(JSON.parse(String(init.body))),
    }))
    .filter((sent) => sent.method === "POST" && sent.url.endsWith("/chapters"));
}

/** 卷外还有两章的包。样例书里一章都不在卷外，而卷外正是这条规则的另一半。 */
const looseChapter = (id: string, position: number, title: string): Chapter => ({
  id,
  volumeId: null,
  position,
  title,
  wordCount: 0,
  version: 0,
  timePointId: null, status: "draft",
  outline: "",
  beats: [],
  text: "",
});
const workWithLooseChapters: Work = {
  ...work,
  chapters: [
    ...work.chapters,
    looseChapter("c9", 0, "番外 断简"),
    looseChapter("c10", 1, "番外 残页"),
  ],
};

/**
 * ~~卷那一行最右边那颗〔＋〕~~——2026-09-14 起是这一卷末尾那一行「＋ 添加章」（作者：「删掉卷标题
 * 旁的新建章按钮。改成每卷末尾一行「+ 添加章」」）。可访问名里带着卷名：一卷一行，认的就是这一卷。
 * ~~它是个输入框（`textbox`）~~——2026-10-04 起是一颗按钮，点一下就建（作者：「先创建好新章节（默认名
 * 未命名）、再进入章名编辑模式」）。
 */
function addChapterButton(title: string) {
  const structure = screen.getAllByRole("complementary")[0];
  return within(structure).getByRole("button", { name: `在「${title}」末尾添加章` });
}

/**
 * ~~在那一行里敲名字、按 ✓~~ 点「＋ 添加章」、在新那一行的章名框里敲名字、按 ✓（2026-10-04 起的流程）。
 * 名字默认敲「雨夜」——下面几条问的是落点和号，名字随便哪一个、样例书里没有的就行。~~默认「新的一章」：照用从前那颗〔＋〕
 * 写死的那一个~~——产品里 2026-10-05 起不再有这个名字（「建第一章」也建「未命名」）。章名框只有新那一行有，按样子认（号跟着
 * 落点变）。
 */
function addChapterIn(title: string, name = "雨夜") {
  /*
    每一步重新取树：作者 11-15 批的标签页起建出来的那一章开在一个新标签里，章树跟着那个标签重挂（新那一行的改名框挪到新树上，`TabsProvider` 的
    `inheritMemory`）。~~点之前取一次树、后面一直用它~~——那是已经卸掉的那棵，往它的框里打字、按它的 ✓，事件到不了 React。
  */
  const structure = () => screen.getAllByRole("complementary")[0];
  fireEvent.click(addChapterButton(title));
  const field = within(structure()).getByRole("textbox", { name: /^第\d+章章名$/ });
  fireEvent.change(field, { target: { value: name } });
  fireEvent.click(within(structure()).getByRole("button", { name: /^确认第\d+章章名$/ }));
}

describe("每卷末尾那一行「＋ 添加章」：在这一卷末尾建章", () => {
  const first = work.volumes[0];
  const inFirst = work.chapters.filter((chapter) => chapter.volumeId === first.id);

  it("在第一卷末尾那一行建章，落在第一卷的末尾——不是全书最后一桶，也不是这一卷开头", async () => {
    // 地基：样例书有两卷，第一卷不是最后一桶，而且第一卷里不止一章——不然「末尾」和
    // 「开头」分不开。
    expect(work.volumes.length).toBeGreaterThanOrEqual(2);
    expect(inFirst.length).toBeGreaterThan(1);
    openWrite();

    addChapterIn(first.title);
    await settleWrites();

    const sent = chapterCreations();
    expect(sent).toHaveLength(1);
    expect(sent[0].body.volumeId).toBe(first.id);
    // 这一卷原有 N 章，新的一章排 N。发出去的这个数是 `insertChapterAt` **夹过之后**读回来
    // 的：会话那边递进去的是全书章数，服务端 `_insert_at` 对越界是拒绝而不是夹。
    expect(sent[0].body.position).toBe(inFirst.length);
  });

  /**
   * 有卷的时候，「未分卷」那一行**不挂**〔＋〕：作者「有了卷以后只建进卷里」。卷外那两章照旧
   * 在那一桶里、照旧点得到——拿走的只是往那一桶里再建一章的入口。
   */
  it("书里有卷时，「未分卷」那一组末尾不挂「＋ 添加章」", () => {
    render(
      <SessionProvider work={workWithLooseChapters} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    const structure = screen.getAllByRole("complementary")[0];

    expect(within(structure).getByText("未分卷")).toBeInTheDocument();
    expect(
      within(structure).queryByRole("button", { name: "在「未分卷」末尾添加章" }),
    ).toBeNull();
    // 真的卷那两卷都挂着。
    for (const volume of work.volumes) expect(addChapterButton(volume.title)).toBeInTheDocument();
  });

  /**
   * **代价**：章号只看它在书里排第几。在卷一末尾建一章，排在它后面的每一章——卷二那两章
   * ——号都往后挪一格。09-09 那次担心的「撞号」来自标题里写着号；标题里写号 2026-09-10 起
   * 被禁了，号只剩位置这一个来源，所以现在是**挪号、不撞号**。这一条两件一起钉：挪了，而且
   * 没有两行同号。
   */
  it("在卷一末尾建一章：卷二每一章的号往后挪一格，没有两行同号", async () => {
    openWrite();
    goToChapter("入司");
    const lastInFirst = inFirst[inFirst.length - 1];
    const before = {
      lastInFirst: chapterNumber(lastInFirst.title),
      travel: chapterNumber("旧档重启"),
      paper: chapterNumber("认纸"),
    };

    addChapterIn(first.title);
    await settleWrites();

    // 新的一章接在卷一最后那一章后面。
    expect(chapterNumber("雨夜")).toBe(String(Number(before.lastInFirst) + 1));
    // 卷一最后那一章不动；卷二那两章各往后挪一格。
    expect(chapterNumber(lastInFirst.title)).toBe(before.lastInFirst);
    expect(chapterNumber("旧档重启")).toBe(String(Number(before.travel) + 1));
    expect(chapterNumber("认纸")).toBe(String(Number(before.paper) + 1));
    const shown = [...work.chapters.map((chapter) => chapter.title), "雨夜"].map(chapterNumber);
    expect(new Set(shown).size).toBe(shown.length);
  });
});

// ---------------------------------------------------------------------------
// 抬头那颗是「+ 新增卷」，不再建章
// ---------------------------------------------------------------------------

/**
 * ~~作者 2026-09-09 实测：「最后，删掉这里的新建章，取而代之使用目前左侧右上角的 +
 * 按钮实现新建章。在点击右上角 + 按钮后，左侧栏自动滚动到最后……」~~
 *
 * 2026-09-12 作者把抬头那一颗改成「+ 新增卷」，建章挪到每一卷那一行最右边的〔＋〕上。这一族
 * 问的仍是那两件事，换了主语：
 *
 *  1. 抬头那一行上是一颗印着「+ 新增卷」的按钮，侧栏里**没有**一颗叫「新建章」的按钮；
 *  2. 建完侧栏把新的那一行滚到正中——**只滚树那一个容器**，量的是**刚建的那一行**（落点不
 *     再是全书最后，「滚到底」不再对），而且**只在「刚建了」这一下滚**。
 */
describe("抬头那颗是「+ 新增卷」", () => {
  it("抬头那一行上是「作品结构」和「+ 新增卷」，「卷与章」那行没了，侧栏里没有叫「新建章」的按钮", () => {
    openWrite();
    const structure = screen.getAllByRole("complementary")[0];

    const buttons = within(structure).getAllByRole("button", { name: "+ 新增卷" });
    expect(buttons).toHaveLength(1);
    // 认「在抬头那一行上」，不认 class：~~那一行上还站着「卷与章」~~ 那一行上只剩「作品结构」四个
    // 字（作者 2026-09-14：「结构树顶部只留「作品结构」四个字并放大；下面「卷与章」那行删掉」）。
    expect(buttons[0].parentElement?.textContent).toContain("作品结构");
    expect(within(structure).queryByText("卷与章")).toBeNull();
    expect(within(structure).queryAllByRole("button", { name: /新建章/ })).toHaveLength(0);
  });

  it("「＋ 添加章」建完之后，树把新的那一行滚到正中，而且只滚了树那一个容器", async () => {
    const probe = recordScrolls();
    openWrite();

    addChapterIn(work.volumes[0].title);
    await settleWrites();

    // jsdom 没有排版，钉不了「滚到了第几像素」——真数字在浏览器里量。钉得住的是**写的是哪个
    // 容器、量的是哪一行**。不用 `scrolledRow`：它取「第一个量过、又不是容器的元素」，而这一页
    // 上正文那边也在量东西（节拍的矩形），第一个未必是树上那一行。所以正着问：写的只有树，
    // 刚建的那一行在被量过的里面。
    /*
      ~~`probe.written` 只有一个~~：作者 11-15 批的标签页起建出来的那一章开在一个新标签里（单子第 1 节「要换页面的点击默认开新标签」），新标签那棵树接着
      滚过去（`TabsProvider` 的 `inheritMemory` 把「刚建了一章」挪给它）；原来那个标签的树在同一下里先滚了一下就卸了。问的还是同一件事：写的**只有树**
      （每一个都是树那一层），屏幕上那棵树（最后写的那个、还挂着）量的是刚建的那一行。
    */
    expect(probe.written.length).toBeGreaterThanOrEqual(1);
    for (const one of probe.written) expect((one as HTMLElement).dataset.pageScroll).toBe("write:tree");
    const tree = probe.written.at(-1) as HTMLElement;
    expect(tree.isConnected).toBe(true);
    const row = within(tree).getByText("雨夜").closest("[data-tree-row]");
    if (row === null) throw new Error("雨夜那一行不在树上");
    expect(probe.measured).toContain(row);
    // 抬头（「作品结构」和「+ 新增卷」本身）在树**外面**：滚的要是整条侧栏，抬头会跟着走。（重新取一次侧栏：建章开了新标签，原来那一条卸掉了。）
    expect(tree.contains(within(screen.getAllByRole("complementary")[0]).getByText("作品结构"))).toBe(false);
  });

  /**
   * **点一下是一个动作，不是一份状态。** 开着探针把创作页用一遍，一次 `scrollTop` 都不许写。
   */
  it("光标换章不会把侧栏拽走", () => {
    const probe = recordScrolls();
    openWrite();

    goToChapter("名册");
    goToChapter("认纸");

    expect(probe.written).toEqual([]);
  });
});

/**
 * 清单面板的**接线**。
 *
 * `ChangeListPanel.test.tsx` 问的是面板自己的行为，props 是喂进去的；喂错了它一个
 * 字都测不出来。这条接线上有三件事错了不会报错、只会安静地写错东西：
 *
 *  1. 卡片那一条写成「作者现在停着的那一刻」，而提议改的是**初始**描述；
 *  2. 章的正文取落盘那一份，把作者刚敲进去还没保存的字判成「没变过」；
 *  3. 面板根本没挂上，作者眼前那一轮 `propose_*` 底下是一块空白。
 *
 * 第 3 条 2026-09-09 换了个身子：从前它守的是右栏「变更清单」那一格挂没挂上，那一格
 * 整格撤了（作者：「现在三个页面上共享页边协作的内容，协作清单都撤掉」），今天守的是
 * 「协作」里那张提议卡——面板只剩这一个入口，它是空的就是整条接线断了。
 *
 * 三条各自对应下面一条。`stubChangeList` 自己接管 fetch —— `test-setup.ts` 的默认桩
 * 一遇到 GET 就抛，而这条接线开口就是两条 GET。
 */

type ChangeCall = { url: string; method: string; body: Record<string, unknown> | null };

function stubChangeList(
  items: ChangeItemView[],
  sets?: ChangeSetView[],
  /**
   * 一轮对话跑起来的时候，服务端那边顺手做点什么。
   *
   * `onChat` 是「这一轮里 agent 真的往库里放了一条提议」——测试直接改 `items` 那个
   * 本体，下一次 GET 就读得到它。`chatEvents` 换掉默认那两个空事件，用来造出「某次
   * 工具调用有了返回」这一刻。
   *
   * `proposedIds` 是**这条脉络的记录里提过哪几条**，缺省就是清单上现有的那几条。
   * 两者今天多数时候是同一份，但它们不是同一件事，得分得开：
   *
   *  - 「提过、清单上却没有」——那张卡要说「这一条提议已经不在变更清单上了」；
   *  - 「卡先挂上、条目稍后才进库」——热刷新那一条要的正是这个时序。
   *
   * 取值在**每次请求的时候**才算，不是建桩的时候：`onChat` 改的是 `items` 本体。
   */
  hooks: {
    onChat?: () => void;
    chatEvents?: (threadId: string) => unknown[];
    proposedIds?: readonly string[];
    /**
     * 让探测答「还没配模型」。
     *
     * 探测是只读的 `GET /agent/model-status`（BACKUP2；~~那次空请求体的 `POST /agent/chat`~~）：缺省回 200，`probeModel` 据此判
     * 成「配过了」；这里回 `503 model_not_configured`，整格对话就停用，屏幕上换成
     * 「对话暂时停用」那张告示。停用态没有输入框——E5 把输入框搬进正文那一列之后，
     * 「停用那一支还留在侧边栏里没被一起搬走」得有地方问，就是这个开关。
     */
    notConfigured?: boolean;
    /** ~~回 `/settings/collaboration`（live mode 开关那一份）~~：开关 10-15 拿掉、那条路由单 32 拿掉了，给不给都一样，调用点留着不动。 */
    liveSettings?: boolean;
    historyThreads?: readonly {
      threadId: string;
      focus?: { kind: string; id: string };
      updatedAt?: string;
      roundCount?: number;
      firstMessage: string;
    }[];
  } = {},
): ChangeCall[] {
  const calls: ChangeCall[] = [];
  const list: ChangeSetView[] = sets ?? [
    {
      id: "s1",
      threadId: "chapter:c3",
      roundId: "r1",
      createdAt: "2026-09-04T00:00:00Z",
      status: "pending",
    },
  ];
  // 写入的回音每次换一个 revision，和 `test-setup.ts` 那份默认桩同一个理由。
  let revision = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const raw =
        init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : withoutBase(JSON.parse(raw)) });
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      // 对话那两条：形状照 `agent/margin-panel.test.tsx` 那份桩，理由也一样——
      // 探模型那一下（`probeModel`，`GET /agent/model-status`）回 200 它才判成「配了模型」，
      // 否则整格对话会停用，连输入框都不画。
      // 这条脉络上得真有 `propose_*` 那么几轮，清单面板才长得出来——它今天唯一的
      // 入口就是那一轮底下那张卡（右栏「变更清单」那一格 2026-09-09 撤了）。
      if (url.endsWith("/agent/threads")) {
        return json(hooks.historyThreads ?? []);
      }
      if (url.includes("/agent/threads/")) {
        return json(
          storedThreadWithProposals(hooks.proposedIds ?? items.map((entry) => entry.id)),
        );
      }
      if (url.includes("/agent/model-status")) {
        // 探模型配没配（BACKUP2：只读的 GET；~~空请求体的 POST /agent/chat~~）。
        if (hooks.notConfigured === true) {
          return new Response(
            JSON.stringify({ error: "model_not_configured", detail: "未配置模型" }),
            { status: 503, headers: { "Content-Type": "application/json" } },
          );
        }
        return json({ configured: true });
      }
      if (url.includes("/agent/chat")) {
        hooks.onChat?.();
        const threadId = headers["x-agent-thread-id"];
        const events = hooks.chatEvents?.(threadId) ?? [
          { type: "RUN_STARTED", threadId, runId: "r1" },
          { type: "RUN_FINISHED", threadId, runId: "r1" },
        ];
        return new Response(
          events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/history")) {
        // 文案归后端（`history.py` 的 `before-apply` 那一档自己写 label）。
        return json({
          id: "h1",
          createdAt: "2026-09-04T00:00:00Z",
          label: "应用变更前",
          packageTitle: "巡夜录",
          source: "before-apply",
        });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(entry.id));
        /*
          和真后端记同样几格：状态、采纳记录（「已应用」那一份淡的就是照它画的）、作者写的
          那句为什么；`/revert` 是撤回的记账那一下（作者 2026-09-23 起：回到 `pending`、采纳记录清掉）。
        */
        if (target !== undefined && url.endsWith("/revert")) {
          target.status = "pending";
          target.application = null;
          target.revertedAt = "2026-09-23T00:00:00Z";
        } else if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) {
            target.application = patch["application"] as ChangeItemView["application"];
          }
          if (typeof patch["outcomeNote"] === "string") target.outcomeNote = patch["outcomeNote"];
        }
        return json(target ?? {});
      }
      // `/change-sets/{id}/items` 两个子串都占，先判细的那一条。
      if (url.includes("/items")) {
        const answer = items.filter((entry) => url.includes(entry.setId));
        return json(answer);
      }
      if (url.includes("/change-sets")) {
        /*
          **只有自带对话列表的那几条（`historyThreads`）才按 `?threadId=` 过滤。**

          ~~一律按 `threadId` 过滤~~（Codex 09-22 为「切到历史里另一条对话」那一条加的）：这份
          桩里其余几十条造的变更集都写着 `threadId: "chapter:c3"`，而面板问的是开页那一刻新
          铸的那一条（见上面 `/change-sets?threadId=` 那一段）。一律过滤之后清单是空的，卡一张
          都画不出来——VariantAWrite 这一份当场红了 35 条，全是「找不到那颗按钮」的超时。
        */
        const threadId = new URL(url, "http://localhost").searchParams.get("threadId");
        const byThread = hooks.historyThreads !== undefined && threadId !== null;
        return json(byThread ? list.filter((set) => set.threadId === threadId) : list);
      }
      revision += 1;
      return json({ revision });
    }),
  );
  return calls;
}

/**
 * 出到线上那一次对话请求里，作者这一头说出去的话。
 *
 * **两处都不兜底**：不是恰好一次请求、请求体里没有 `messages`，都当场抛。「一句话都
 * 没发出去」和「发了一句空话」在一条 `toContain` 上长得一样，得在这里就分开。
 */
function saidInChat(calls: ChangeCall[]): string {
  const chats = calls.filter(
    (call) => call.url.includes("/agent/chat") && call.body !== null,
  );
  if (chats.length !== 1) {
    throw new Error(`带请求体的 /agent/chat 不是恰好一次，是 ${chats.length} 次`);
  }
  const messages = (chats[0].body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) throw new Error("请求体里没有 messages");
  return messages
    .filter((one): one is { role: string; content: string } => {
      const entry = one as { role?: unknown; content?: unknown };
      return entry.role === "user" && typeof entry.content === "string";
    })
    .map((one) => one.content)
    .join("\n");
}

/** 创作页 + 一个能读到 `Session` 的探针，光标停在第三章。 */
function openWriteWithSession(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  goToChapter("青绫纸");
  enterLiveThread();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

/**
 * ~~「协作」那一段的标题条~~——B8-3 起「协作」不是一段了，没有标题条可折（作者 2026-09-15 第 4 条，D63）。离开正在说的
 * 那一条的动作换成左上「‹ 历史」进目录；正在说的那一条在目录里只是藏起来，不卸（§13.2）。
 */
function enterDirectory() {
  fireEvent.click(
    within(screen.getByRole("complementary", { name: "统一侧边栏" })).getByRole("button", { name: "列表" }),
  );
}

/**
 * 把「下一轮」卡摊开（B8-4，D64）：原来侧栏里那一段「正在参考」收进了正在说的那一条最后这张卡，默认收着。已经摊开就
 * 不动；换页之后协作那一格是新挂的、卡又收着，所以用到清单那一格的地方每次都先叫一声。
 */
/**
 * 从上下文弹窗里点开的那一把框（「＋ 添加…」）：上下文自己也是一个弹窗了（第二期 2d），屏幕上两个 `dialog`，取不是上下文那一个。Esc 只关它，上下文弹窗还在。
 */
function pickerDialog(): HTMLElement {
  const others = screen.getAllByRole("dialog").filter((one) => !one.hasAttribute("data-context-dialog"));
  if (others.length !== 1) throw new Error(`上下文以外的框应当正好一个，现在是 ${others.length} 个`);
  return others[0];
}

/** 摊开「上下文」那张卡：~~点卡抬头那一行~~——作者 11-14 · B 起卡默认不画，点输入框上面那一排里「共 N 项」那一枚摊开。 */
function openNextRound() {
  if (screen.queryByRole("dialog", { name: "上下文" }) !== null) return;
  fireEvent.click(screen.getByRole("button", { name: /^上下文 · 共 \d+ 项$/ }));
}

/**
 * 种子里的那一份。**不给兜底值**：fixture 改了就当场抛，别让断言悄悄比一个空串。
 */
function seedChapterText(chapterId: string): string {
  const found = work.chapters.find((item) => item.id === chapterId);
  if (found === undefined) throw new Error(`fixture broken: 没有这一章 ${chapterId}`);
  return found.text;
}

function seedConcept(cardId: string) {
  const found = work.concepts.find((card) => card.id === cardId);
  if (found === undefined) throw new Error(`fixture broken: 没有这张卡 ${cardId}`);
  return found;
}

/**
 * 锚点所在的**那一段**。判定按自然段比（`changeList.ts` 那张表），重出那句话里
 * 带的也是这一段，所以断言拿的必须是同一个单位。
 *
 * 不是恰好一段就当场抛：fixture 改动之后「包含」这种断言最容易变成恒真。
 */
function paragraphWith(chapterId: string, anchor: string): string {
  const hits = seedChapterText(chapterId)
    .split("\n")
    .filter((line) => line.includes(anchor));
  if (hits.length !== 1) {
    throw new Error(`fixture broken: 「${anchor}」在 ${chapterId} 里不是恰好一段`);
  }
  return hits[0];
}

function changeItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor: "浆色也对不上" },
    payload: { text: "浆色也仿不出" },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: seedChapterText("c3") },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/**
 * `changeItem()` 那一条画在侧栏上的标题，也就是能按下去点开预览的那颗按钮的名字：这一条动的那个东西的名字，c3 的 `label`
 * （`workTextOf` 走 `chapterLabel`）。~~「类名：标题名」~~——作者 2026-09-23：类名由卡首行两个 badge 说，标题行只写名字。
 */
const PROSE_HEAD = "第3章 青绫纸";

describe("变更清单接进 MarginPanel", () => {
  /**
   * 判据 1。采纳一条卡片描述提议，写的必须是**初始**那一份（`timePointId: null`）。
   *
   * 改成「作者现在停着的那一刻」在屏幕上看不出来：那一刻本来就另有一份描述，写进去
   * 之后作者眼前那句话变了，看着像成功了——变的却是快照，agent 提议改的初始描述一个字
   * 没动，而落差提示还挂在那里说着相反的话。
   */
  it("卡片那一条写的是初始那一份，不是作者停着的那一刻", async () => {
    const k3 = seedConcept("k3");
    const proposed = "北衙内库用纸，浆色难仿。纸背另有一道暗记。";
    const calls = stubChangeList([
      changeItem({
        kind: "card.description",
        target: { kind: "concept", id: "k3" },
        payload: { description: proposed },
        base: { exists: true, kind: "concept", id: "k3", description: k3.description },
      }),
    ]);
    openWrite();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "应用" })).toBeInTheDocument(),
    );

    // 前提，得先立住：此刻是第三章那个「青绫抵司」（t3），而 k3 在那一刻**另有**
    // 一份快照。没有这两条，「写此刻」和「写初始」发出去的是同一条请求，这一条
    // 判据就永远绿。落差提示的出现同时证明面板那一侧确实拿到了一个活的时刻。
    expect(k3.snapshots["t3"]).toBeDefined();
    expect(screen.getByText(/你现在停在「青绫抵司」/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    // 卡片描述第 3 批搬到了后端（单子 order-adopt-b3）：页面只交给后端那一趟，写哪一份由后端照判定交出来的 `apply.at` 写——提议没说哪一刻
    // （`base.at` 缺）就是 `null` = 初始那一份（合同 card.description「最初那一份」那几条、`test_adopt_b3.py` 钉着）。
    // ~~页面自己 `PUT /cards/concept/k3/text`、body 是 `{timePointId: null, text}`~~。这里钉的还是同一件事的页面那一半：不照作者停着的那一刻
    // 写——页面一笔卡片正文都不发，判定交给后端的写法里那一刻是 `null`。
    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/change-items/adopt"))).toBe(true));
    expect(calls.filter((call) => call.url.includes("/cards/concept/k3/"))).toEqual([]);
    expect(proposed).not.toBe(k3.snapshots["t3"]);
  });

  /**
   * PRD（`08-25-change-list`）：「采纳失败（后端不可达）：说得出**是哪一条**没存进去」。
   *
   * ~~卡片那一笔写不进去，顶上那条横条（`role="alert"`，四片共用的那一个）说得出是哪一张卡~~：卡片描述第 3 批搬到了后端（单子 order-adopt-b3），
   * 页面不再自己写那一笔——连不上的是 `POST /change-items/adopt` 那一趟，那一句挂在**这一张卡上**（同名单里别的类）。清单上这一条没被记成
   * 已采纳，「应用」还在，作者可以再点一次。
   */
  it("采纳时后端连不上：这一张卡上说没写进去、也没记成已采纳，这一条仍然等着", async () => {
    const k3 = seedConcept("k3");
    stubChangeList([
      changeItem({
        kind: "card.description",
        target: { kind: "concept", id: "k3" },
        payload: { description: "北衙内库用纸，浆色难仿。纸背另有一道暗记。" },
        base: { exists: true, kind: "concept", id: "k3", description: k3.description },
      }),
    ]);
    const inner = vi.mocked(fetch);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).endsWith("/change-items/adopt")
          ? new Response(JSON.stringify({ error: "unavailable", detail: "连不上本机后端" }), {
              status: 503,
              headers: { "Content-Type": "application/json" },
            })
          : inner(input, init),
      ),
    );
    openWrite();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "应用" })).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "应用" }));

    expect(await screen.findByText(/这一条没有写进作品、也没有记成已采纳。/)).toBeInTheDocument();
    expect(screen.queryByText("已采纳")).toBeNull();
    expect(screen.getByRole("button", { name: "应用" })).toBeInTheDocument();
  });

  /**
   * 判据 2。判定拿去比的那份章正文必须是**屏幕上**那一份（`drafts[id] ?? text`）。
   *
   * 退回落盘那份不会报错，只会把作者刚敲进去的改动判成「没变过」，然后一句
   * 「这一段可以照原样替换」把它盖回去——正是「原文已变」这一档要拦住的那件事。
   */
  it("章的正文取屏幕上那一份，作者刚敲的那几个字也算数", async () => {
    const anchor = "浆色也对不上";
    stubChangeList([changeItem({ target: { chapter_id: "c3", anchor } })]);
    const session = openWriteWithSession();

    // 作者把锚点那几个字改掉了，还没落盘；落盘的那份里锚点仍然在。
    const drafted = seedChapterText("c3").replace(anchor, "颜色也对不上");
    expect(drafted).not.toBe(seedChapterText("c3"));
    expect(drafted.includes(anchor)).toBe(false);
    act(() => session().setDraftText("c3", drafted));

    // ~~「目标已经找不到」~~ → 卡上写「失败」（作者 2026-09-23）：用不上，没有「应用」。
    await waitFor(() => expect(screen.getByText("失败")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
  });

  /**
   * 判据 3。挂上来的是清单面板**本身**。
   *
   * 上一版这一格自己占着右栏一段，屏幕上那句话是「这根脉络上还没有提议。」（整份清
   * 单的空状态）。那一段 2026-09-09 撤了：面板今天只从「协作」里 `propose_*` 那一轮
   * 底下长出来，而那张卡问的永远是**指名的那一条**。所以这一条改成从那张卡问——脉络
   * 的记录里提过 `i-gone`，清单上却没有这一条。
   *
   * 两个断言各挡一半：那两条 GET 只有面板挂上了才会出去（整格渲染成 `null` 时一发
   * 都没有），而「这一条提议已经不在变更清单上了。」那一句只有面板会画——换句话说，
   * 既不能把面板换成一段自己写的空状态，也不能只挂一个不读数据的壳。
   *
   * 第三条断言是 39-B 自己那条判据：**正常态整块屏幕上没有「刷新」两个字。**
   * 从前这里断的是那颗「刷新」按钮在（那时候它是面板挂上了的凭据之一），作者的话是
   * 「变更清单应该是热刷新的，不要刷新按钮」，所以它翻了个面——问的还是同一格，只是
   * 现在问的是它**不该**长出什么来。
   */
  it("协作里那张卡挂的是清单面板本身", async () => {
    const calls = stubChangeList([], [], { proposedIds: ["i-gone"] });
    openWrite();

    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "GET" &&
            // ~~`threadId=chapter:c3`~~：⑤-3c 起钉的是开页 mint 的那一条，前半截是开页那一刻
            // 站着的那一章（这个文件开在第一章）。这一句问的是「面板真的挂上并去读了清单」，
            // 读的是哪一条由页边那张卡自己认（`A6` 那条在 `multi-thread.test.tsx` 守）。
            decodeURIComponent(call.url).includes("/change-sets?threadId="),
        ),
      ).toBe(true),
    );
    expect(
      await screen.findByText("这一条提议已经不在变更清单上了。"),
    ).toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toContain("刷新");
  });

  /**
   * 39-B 的**接线**。作者原话：「变更清单应该是热刷新的，不要刷新按钮」。
   *
   * **这一条只能写在这一层。** `ChangeListPanel.test.tsx` 那边喂的是 `activity`
   * 这个 prop，它证明的是「给了信号我会重读」——线一根都没接上它照样绿。两格真的
   * 同时挂着、信号真的从协作那一头走到清单那一头，只有这里问得出来。
   *
   * 线是三截：`CollabThread` 在「某次工具调用有了返回」和「一轮结束」时往上抛
   * （`onCollabActivity`），`VariantAWrite` 接住记在会话上（`noteCollabActivity`），
   * 清单那一格看着 `session.collabActivity` 重读。中间任何一截断了这条都会红。
   *
   * **走的是会话，不是面板和对话之间一根横线**：那张卡是「协作」这一段身体里的一
   * 块，收起「协作」就把对话连着卡一起卸掉（裁决 Q3）——横线两头谁先卸掉都说不准。
   * 也**不许让面板自己去摸 runtime**——runtime 关在 `CollabThread` 里边，那条口子只
   * 准接发送口。
   *
   * 起点那一句是「这一条提议已经不在变更清单上了。」：卡先挂上（脉络的记录里提过
   * `i-hot`），条目稍后才进库。这正是热刷新要接住的那个时序。
   *
   * 「作者一次都不点」是判据的字面：他发完那句话之后手就离开了。屏幕上此刻也确实
   * 没有第二颗按钮可点——上一条断言了正常态一个「刷新」都没有。
   */
  it("agent 这一轮里提出来的新条目自己出现在清单上，作者一次都没点", async () => {
    const items: ChangeItemView[] = [];
    const sets: ChangeSetView[] = [];
    stubChangeList(items, sets, {
      // 卡先挂上、条目稍后才进库：脉络的记录里提过 `i-hot`，而 `items` 起手是空的。
      proposedIds: ["i-hot"],
      // 这一轮里 agent 调了 `propose_text_change`，服务端那边就多了一个变更集和它
      // 里面那一条。屏幕上这份清单是发话之前读回来的，它不会自己知道。
      onChat: () => {
        sets.push({
          id: "s1",
          threadId: "chapter:c3",
          roundId: "r1",
          createdAt: "2026-09-04T00:00:00Z",
          status: "pending",
        });
        items.push(
          changeItem({
            id: "i-hot",
            payload: { text: "浆色也对不上，纸背还有一道暗记" },
            rationale: "",
          }),
        );
      },
      chatEvents: (threadId) => [
        { type: "RUN_STARTED", threadId, runId: "r1" },
        { type: "TOOL_CALL_START", toolCallId: "tc1", toolCallName: "propose_text_change" },
        {
          type: "TOOL_CALL_ARGS",
          toolCallId: "tc1",
          delta: '{"chapter_id":"c3","anchor":"浆色也对不上"}',
        },
        { type: "TOOL_CALL_END", toolCallId: "tc1" },
        { type: "TOOL_CALL_RESULT", messageId: "tm1", toolCallId: "tc1", content: '{"ok":true}' },
        { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "提了一条。" },
        { type: "TEXT_MESSAGE_END", messageId: "m1" },
        { type: "RUN_FINISHED", threadId, runId: "r1" },
      ],
    });
    openWrite();

    // 起点：卡在屏幕上，而它要的那一条清单上确实还没有——这句话得等服务端确认过才画。
    expect(
      await screen.findByText("这一条提议已经不在变更清单上了。"),
    ).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("对这一章说点什么"), {
      target: { value: "这一段的浆色再想想。" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // 到这里为止作者做过的事只有「说了一句话」。下面这一条是清单自己长出来的。
    //
    // 断的是**提议的正文真的上了屏**，不是「列表里多了一行」——`getAllByRole
    // ("listitem")` 这一页上还有章节列表和上下文清单，数行数那种断言线掐断了照样绿。
    // 「纸背还有一道暗记」只在这一条提议的 payload 里，别处一个字都没有。
    await waitFor(() => expect(document.body.textContent ?? "").toContain("纸背还有一道暗记"));
    expect(screen.queryByText("这一条提议已经不在变更清单上了。")).toBeNull();
  });

  /**
   * L10 的**接线**：AI 一边回答，主界面自己跳过去画。
   *
   * **这一条只能写在这一层。** `live-stream.test.tsx` 从会话那两个口子进去，证明的是
   * 「两个信号对上了会排队会跳」——`CollabThread` 那个 `onProposed` 整段删掉、或者
   * `VariantAWrite` 那一行 `onProposed={...}` 删掉，它照样全绿。线真的从段流走到
   * 会话，只有这里问得出来。
   *
   * 起手作者停在故事计划页（`initialSurface="plan"`），说完那句话之后**他一次都没点**，
   * 人被带到创作页、停在这一条改的那一章上——这就是作者会看到的那一幕。
   */
  it("重开集成：历史 pending 完整入队，重复重开不累积，已处理不复活", async () => {
    const items = [2, 0, 1].map((position) => changeItem({
      id: `reopen-${position}`, position, kind: "chapter.rename",
      target: { chapterId: `c${position + 1}` },
      payload: { chapterId: `c${position + 1}`, title: `重开${position}` },
      base: { title: "旧名" },
    }));
    stubChangeList(items, undefined, {
      liveSettings: true, proposedIds: ["reopen-0", "reopen-1", "reopen-2"],
    });
    const session = openWriteWithSession();
    await waitFor(() => expect(screen.getAllByRole("button", { name: "放弃" })).toHaveLength(3));
    const position = () => screen.getByRole("group", { name: "审阅提议导航" })
      .querySelector("span.tabular-nums")?.textContent;
    /*
      ~~设置里关掉再打开（`setLiveModeEnabled(false)` / `(true)`）~~——作者 2026-10-15 拿掉了那个开关。「重开」现在就是胶囊条上退出、再按
      「进入」（`liveEnter`：此刻算队列、落在第一条上，同从前设置里重新打开那一处）。
    */
    const reopen = async () => {
      const exit = barExit();
      if (exit !== null) fireEvent.click(exit);
      expect(screen.queryByRole("group", { name: "审阅提议导航" })).toBeNull();
      await act(async () => {
        fireEvent.click(await screen.findByRole("button", { name: "进入审阅提议" }));
      });
    };
    // 没有直接喂 session 的 proposal 信号；真实历史轮次挂真实清单面板。
    await reopen();
    expect(position()).toBe("1/3");
    expect(session().liveTarget?.itemId).toBe("reopen-0");
    fireEvent.click(screen.getByRole("button", { name: "下一处" }));
    expect(position()).toBe("2/3");
    expect(session().liveTarget?.itemId).toBe("reopen-1");
    fireEvent.click(screen.getByRole("button", { name: "下一处" }));
    expect(position()).toBe("3/3");
    expect(session().liveTarget?.itemId).toBe("reopen-2");
    await reopen();
    expect(position()).toBe("1/3");
    // 真放弃写入与清单重读，不 monkeypatch settled。
    /*
      卡上那几颗「放弃」（live 卡抬头上也有一颗同名的，作用于光标停着的那一条，不数它——它走的是 live 里批阅那条路，放弃之后会跳到下一条
      待处理的（作者 2026-09-27），这一条问的是卡上那条路）。~~胶囊上那一颗另外排除~~：2026-10-05 胶囊并进 live 卡，排除 live 卡就够了；10-14
      胶囊挪到页面顶上（`[data-live-bar]`，折起来的那一组在 `[data-live-below]`），一起排除。
    */
    const cardDiscards = () =>
      screen.getAllByRole("button", { name: "放弃" }).filter((button) => button.closest("[data-live-panel], [data-live-bar], [data-live-below]") === null);
    discardWithoutNote(cardDiscards()[0]);
    await waitFor(() => expect(cardDiscards()).toHaveLength(2));
    await reopen();
    expect(position()).toBe("1/2");
    expect(session().liveTarget?.itemId).toBe("reopen-1");
    await reopen();
    expect(position()).toBe("1/2");
  });

  it("agent 提出一条之后，主界面自己跳过去，作者一次都没点", async () => {
    const items: ChangeItemView[] = [];
    const sets: ChangeSetView[] = [];
    stubChangeList(items, sets, {
      // 这条脉络的记录里一轮都不放：屏幕上起手一张卡都没有。
      proposedIds: [],
      onChat: () => {
        sets.push({
          id: "s1",
          threadId: "chapter:c3",
          roundId: "r1",
          createdAt: "2026-09-04T00:00:00Z",
          status: "pending",
        });
        items.push(
          changeItem({
            id: "i-live",
            kind: "chapter.rename",
            target: { chapterId: "c1" },
            payload: { chapterId: "c1", title: "夜巡" },
            base: { title: "旧名" },
          }),
        );
      },
      chatEvents: (threadId) => [
        { type: "RUN_STARTED", threadId, runId: "r1" },
        { type: "TOOL_CALL_START", toolCallId: "tc1", toolCallName: "propose_chapter_rename" },
        { type: "TOOL_CALL_ARGS", toolCallId: "tc1", delta: '{"chapter_id":"c1"}' },
        { type: "TOOL_CALL_END", toolCallId: "tc1" },
        {
          type: "TOOL_CALL_RESULT",
          messageId: "tm1",
          toolCallId: "tc1",
          // 段上那个 id 从这里来（`rounds.ts` 的 `proposedItemIdOf`）。
          content: '{"ok":true,"item":{"id":"i-live"}}',
        },
        { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "提了一条。" },
        { type: "TEXT_MESSAGE_END", messageId: "m1" },
        { type: "RUN_FINISHED", threadId, runId: "r1" },
      ],
    });
    openWrite();

    await waitFor(() =>
      expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("对这一章说点什么"), {
      target: { value: "第一章的名字再想想。" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    /*
      作者做过的事只有「说了一句话」。下面这一样是自己发生的：**导航胶囊出现了**，
      上面写着「1/1」。

      **判据不能是「屏幕上出现了『夜巡』」**——那两个字在提议卡上本来就印着，卡是
      `renderProposedItem` 画的，和 live 一根线都不沾。试过：把 `onProposed={...}`
      那一行整个删掉，那种断言照样绿（178/178）。胶囊只在 `liveNav !== null` 时才画，
      而 `liveNav` 只有队列里真有东西才不是 `null`。
    */
    // ~~胶囊~~：AI 顺势进的预览弹出栏收着（第二期 2c，`liveEnteredBy`），胶囊在收着的那一栏里；输入框上面那一条写「审阅中 1/1」（同一个 `liveNav`，同样只在队列里真有东西时才有）。
    await waitFor(() => expect(document.querySelector("[data-proposal-previewing]")?.textContent).toBe("审阅中 1/1"));
  });

  /**
   * 一轮流过来三条，**整条链**：段流上流过来三条、这一轮结束——胶囊一直停在第 1 处、人在第 1 章，没有「轮播中」。作者做过的事只有「说了一句话」。
   * 作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」~~生成时的轮播（作者 2026-10-11：「全部都生成结束，生成完成后，
   * 自动跳转回第一条等待用户审批」）：胶囊回到第 1 处、「轮播中」收掉~~。
   *
   * ~~这一份假流一拍到底：「这一轮结束」比面板那几趟读先到。会话等这一轮流过来的都读到了才送「生成完」（`roundArrivalsRef`）——不等的话
   * 这里停在 3/3：跳回去那一下落空，三条随后才进队、一条条跳过去~~：那一套等待随轮播拆了。光标空着时第一条亮起来，后两条只排队（CONTROL 10-15）。
   */
  describe("一轮流过来三条：胶囊一直停在第 1 处（整条链，作者 2026-10-15 不自动跳）", () => {
    const THREE = ["i-a", "i-b", "i-c"];
    /** 第 n 条改第 n+1 章的名字：跳到哪一条，人就在哪一章上。 */
    const renames = () =>
      THREE.map((id, n) =>
        changeItem({
          id,
          position: n,
          kind: "chapter.rename",
          target: { chapterId: `c${n + 1}` },
          payload: { chapterId: `c${n + 1}`, title: `新名${n + 1}` },
          base: { title: "旧名" },
          variantGroup: `g-${id}`,
        }),
      );
    /** 段流：三次工具调用各有返回（返回里带条目 id，`rounds.ts` 的 `proposedItemIdOf`）；`finished` 为假就断在三条之后，不到 `RUN_FINISHED`。 */
    const threeProposals = (threadId: string, finished: boolean) => [
      { type: "RUN_STARTED", threadId, runId: "r1" },
      ...THREE.flatMap((id, n) => [
        { type: "TOOL_CALL_START", toolCallId: `tc${n}`, toolCallName: "propose_chapter_rename" },
        { type: "TOOL_CALL_ARGS", toolCallId: `tc${n}`, delta: `{"chapter_id":"c${n + 1}"}` },
        { type: "TOOL_CALL_END", toolCallId: `tc${n}` },
        { type: "TOOL_CALL_RESULT", messageId: `tm${n}`, toolCallId: `tc${n}`, content: JSON.stringify({ ok: true, item: { id } }) },
      ]),
      ...(finished
        ? [
            { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
            { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "提了三条。" },
            { type: "TEXT_MESSAGE_END", messageId: "m1" },
            { type: "RUN_FINISHED", threadId, runId: "r1" },
          ]
        : []),
    ];

    async function ask(finished: boolean) {
      const items: ChangeItemView[] = [];
      const sets: ChangeSetView[] = [];
      stubChangeList(items, sets, {
        proposedIds: [],
        onChat: () => {
          sets.push({ id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-10-11T00:00:00Z", status: "pending" });
          items.push(...renames());
        },
        chatEvents: (threadId) => threeProposals(threadId, finished),
      });
      const session = openWriteWithSession();
      await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
      fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: "三章的名字都再想想。" } });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "发送" }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      return session;
    }
    /*
      第几处：胶囊上那个数；AI 顺势进的预览弹出栏收着（`liveEnteredBy`，第二期 2c），胶囊不在眼前，数写在输入框上面那一条上（「审阅中 1/3」，同一个 `liveNav`）。
      不替作者点开那一栏：这两条问的就是「作者什么都没点」。
    */
    const position = () => {
      const count = screen.queryByRole("group", { name: "审阅提议导航" })?.querySelector("[data-live-count]")?.textContent;
      if (count !== undefined && count !== null) return count;
      const bar = document.querySelector("[data-proposal-previewing]")?.textContent ?? null;
      return bar === null ? null : bar.replace(/^审阅中\s*/, "") || null;
    };

    it("流完：胶囊停在第 1 处（1/3）、人在第 1 章，没有「轮播中」", async () => {
      const session = await ask(true);
      await waitFor(() => expect(position()).toBe("1/3"));
      // 放空一拍：没有晚到的一条再把光标拽走。
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(position()).toBe("1/3");
      expect(session().liveTarget?.itemId).toBe("i-a");
      expect(session().chapterId).toBe("c1");
      expect(document.querySelector("[data-live-carousel]")).toBeNull();
    });

    it("流断在半路（停掉，没到 RUN_FINISHED）：也停在第 1 处", async () => {
      const session = await ask(false);
      await waitFor(() => expect(position()).toBe("1/3"));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(position()).toBe("1/3");
      expect(session().liveTarget?.itemId).toBe("i-a");
      expect(document.querySelector("[data-live-carousel]")).toBeNull();
    });
  });

  /**
   * 作者实测第 12 条的**接线**：「当工具使用了 propose* 后，直接在下方渲染卡片显示
   * 变更清单」。
   *
   * **这一条只能写在这一层。** `CollabThread.test.tsx` 喂的是一个只印 id 的替身，
   * 它证明「这次调用记下的 id 递出来了」；`ChangeListPanel.test.tsx` 喂的是
   * `onlyItemId` 这个 prop，它证明「给了 id 我会只画那一条」。两格都绿，而
   * `renderProposedItem={...}` 那一行被删掉的话，屏幕上只是**没有卡片**——没有任何
   * 东西会红。两格真的接上，只有这里问得出来。
   *
   * 顺带把判据 C2-1 走完整一条链：活的清单上这一条是 `adopted`，而工具返回里嵌的
   * 那份快照写着 `pending`（后端 `change_set.py` 的 `append_item` 写死的）。卡上必须
   * 是「已采纳」。照快照画的卡在这条链上看着一切正常——它只是永远停在待定。
   *
   * **这条脉络的记录里一轮都不放**（`proposedIds: []`）：放了的话一挂上来屏幕上就
   * 已经有一张卡在说「已采纳」，那句「作者说话之前一个字都没有」立不住，这一条也就
   * 分不清字是从哪儿来的了。上一版靠的是把侧栏「变更清单」那一格收起来——那一格
   * 2026-09-09 撤了，同一件事现在由夹具来立。
   */
  it("propose_* 之后，那一次调用下面直接长出这一条的卡片", async () => {
    const adopted = changeItem({
      id: "i-card",
      status: "adopted",
      rationale: "浆色对不上，纸背还有一道暗记",
    });
    stubChangeList([adopted], undefined, {
      proposedIds: [],
      chatEvents: (threadId) => [
        { type: "RUN_STARTED", threadId, runId: "r1" },
        { type: "TOOL_CALL_START", toolCallId: "tc1", toolCallName: "propose_text_change" },
        {
          type: "TOOL_CALL_ARGS",
          toolCallId: "tc1",
          delta: '{"chapter_id":"c3","anchor":"浆色也对不上"}',
        },
        { type: "TOOL_CALL_END", toolCallId: "tc1" },
        {
          type: "TOOL_CALL_RESULT",
          messageId: "tm1",
          toolCallId: "tc1",
          // 后端 `agent_tools.py` 那三处返回的形状：`{message, item}`，`item` 是
          // `append_item` 回的整条——**`status` 在这里永远是 `pending`**。
          content: JSON.stringify({
            message: "已记入清单第 1 条",
            item: { id: "i-card", setId: "s1", position: 0, status: "pending" },
          }),
        },
        { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "提了一条。" },
        { type: "TEXT_MESSAGE_END", messageId: "m1" },
        { type: "RUN_FINISHED", threadId, runId: "r1" },
      ],
    });
    openWrite();

    await waitFor(() =>
      expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument(),
    );
    expect(document.body.textContent ?? "").not.toContain("纸背还有一道暗记");

    fireEvent.change(screen.getByLabelText("对这一章说点什么"), {
      target: { value: "这一段的浆色再想想。" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // 作者**一下都没点**——工具块默认是折叠的，卡片挂在它外面，所以不点也看得见。
    await waitFor(() => expect(document.body.textContent ?? "").toContain("纸背还有一道暗记"));
    expect(screen.getByText("已采纳")).toBeInTheDocument();
  });

  /**
   * 判据 4。「使用新版重做」拟好的那句话必须真的进了这条脉络。
   *
   * 这一条钉的是**送出去了没有**，不是「切过去了没有」。上一版切是切过去了，话在
   * 交接处被静默丢掉——两者在屏幕上长得一模一样，只有出到线上的那一次请求分得开。
   * 所以断言落在 `POST /agent/chat` 的请求体里，而且要求那一段现在的原文**逐字**
   * 在里面：发一句空话、发一句「请重提」、或者干脆不发，三种都会红。
   *
   * 「现在这一段」是重出的全部意义（`ChangeListPanel.tsx` 的 `askAgainMessage`）：
   * agent 手上那份 `base` 已经旧了，只说「重提」它会照旧原文再提一遍一样的东西。
   *
   * **上一版这里先把「协作」收起来再点，现在不收了——那一下今天点不着那颗按钮。**
   * 从前重出按钮在右栏「变更清单」那一段里，收起「协作」只卸掉收件人，按钮还在，
   * 于是「话有没有在交接处被丢掉」问得出口。那一段 2026-09-09 撤了，按钮跟着提议卡
   * 进了「协作」自己的身体：收起「协作」，按钮和收件人一起卸掉，屏幕上先没有可点的
   * 东西；不收，那一段本来就摊开着，`SidebarReveal` 是空操作。**于是这一条今天问不
   * 出「摊开指令到没到位」**——那条路的现状写在 `useCollabReveal` 的说明里，守卫留
   * 着，理由也留着。
   *
   * 这一条剩下的判据一个字没减，而且它本来就是主的那一半：拟好的那句话有没有**逐字**
   * 出到线上。发一句空话、发一句「请重提」、或者干脆不发，三种都会红。
   */
  it("「使用新版重做」把拟好的那句话送进了对话", async () => {
    const anchor = "浆色也对不上";
    const drifted = "外面仿得再像";
    const current = paragraphWith("c3", anchor);
    // 「原文已变」这一档：锚点还在（不是 missing），但那一段和 agent 提议时看到的
    // 那一份不一样了。改的是同一段里的**别处**，锚点原样留着。
    const was = seedChapterText("c3").replace(drifted, "外面仿得再真");
    expect(was).not.toBe(seedChapterText("c3"));
    expect(was.split(anchor)).toHaveLength(2);
    const calls = stubChangeList([
      changeItem({ base: { exists: true, chapter_id: "c3", text: was } }),
    ]);
    openWrite();

    const reask = await screen.findByRole("button", { name: "使用新版重做" });
    // 前提：这一条确实落在「原文已变」那一档，三条出路是那一档才有的。
    expect(screen.getByText("原文已变")).toBeInTheDocument();

    // 前提：收件人就在眼前——按钮和它同住「协作」这一段，作者看得见按钮就看得见这个
    // 框。话要是被丢掉了，屏幕上照样是这个样子，所以判据落在线上。
    expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument();

    /*
      **2026-09-18 起这颗按钮先开框**（P2，作者：「基于上一条提议修改，可以添加理由」），
      和「继续抽卡」（~~「在此基础上继续修改」~~，作者 10-11 改名）共用同一个框。不补话也能直接发出去——那一句自带原文的话
      自己就是一个完整的请求，所以这条端到端的路一字未减，只是中间多了一下框里那颗「继续抽卡」（~~「送出去」~~）。
    */
    await act(async () => {
      fireEvent.click(reask);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // 「恰好一次」和「说了什么」一起挪进了 `saidInChat`，两处判据一字未减。
    //
    // 外面再包一层 `waitFor`：从点下去到出到线上，中间隔着 `CollabThread` 收话那个
    // effect 里推迟的一拍（`setTimeout`，为的是躲开 StrictMode 那次丢弃），再加
    // `append` 自己那几个微任务。上面那一拍 `setTimeout(0)` 多数时候够，满负载跑全
    // 量时不够——这一条因此会零星地红。重试的是「还没发出去」：`saidInChat` 在 0 次
    // 和 2 次都当场抛，磨不成绿。
    const said = await waitFor(() => saidInChat(calls));
    expect(said).toContain(current);
    // 送出去的是**现在**这一段，不是 agent 手上那份旧的。
    expect(said).toContain(drifted);
    expect(said).not.toContain("外面仿得再真");
  });

  /*
    SENDTOP（单子 order-send-follow 末尾「作者改主意」：重试 / 使用新版重做 / 给方向这类「作者让它开始答」的都算发出一句）：拟好的那一句发出去，协作栏停在新的那一轮
    顶端、可视区顶端下方 10px（B8-3 就是这样落的，这一条之前没人守）。~~到最底下、跟着回答长~~（SENDFOLLOW，作者推翻）。作者先往上翻过（滚轮 + 停在 100）。
    每一轮卡 400 高、一张接一张，第一张顶在内容顶端下 30；内容 4000 高，顶端 +10 够得着。
  */
  it("「使用新版重做」发出去：协作栏停在新的那一轮顶端下方 10px（往上翻过也一样）", async () => {
    const anchor = "浆色也对不上";
    const was = seedChapterText("c3").replace("外面仿得再像", "外面仿得再真");
    expect(was.split(anchor)).toHaveLength(2);
    const calls = stubChangeList([changeItem({ base: { exists: true, chapter_id: "c3", text: was } })]);
    const tall = vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return this instanceof HTMLElement && this.dataset.collabScroll === "live" ? 4000 : 0;
    });
    const placed = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const scroller = this.closest<HTMLElement>('[data-collab-scroll="live"]');
      const index = this.dataset.roundIndex;
      const top = index === undefined || scroller === null ? 0 : 30 + Number(index) * 400 - scroller.scrollTop;
      return { top, bottom: top + 400, left: 0, right: 0, width: 0, height: 400, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    try {
      openWrite();
      const reask = await screen.findByRole("button", { name: "使用新版重做" });
      const pane = document.querySelector<HTMLElement>('[data-collab-scroll="live"]');
      if (pane === null) throw new Error("协作那一片不在");
      fireEvent.wheel(pane, { deltaY: -400 });
      pane.scrollTop = 100;
      fireEvent.scroll(pane);

      await act(async () => {
        fireEvent.click(reask);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => saidInChat(calls));

      const live = [...document.querySelectorAll<HTMLElement>('[data-collab-scroll="live"]')].filter((one) => one.closest("[hidden]") === null);
      expect(live).toHaveLength(1);
      // 新的那一轮 = 那一片里最后一张卡（`data-round-index` 是第几轮）：顶端在内容里 30 + 400 × 第几轮，停在那儿 − 10。
      await waitFor(() => {
        const cards = live[0].querySelectorAll<HTMLElement>("[data-round-index]");
        expect(cards.length).toBeGreaterThan(0);
        const last = Number(cards[cards.length - 1].dataset.roundIndex);
        expect(live[0].scrollTop).toBe(30 + last * 400 - 10);
      });
    } finally {
      tall.mockRestore();
      placed.mockRestore();
    }
  });

  /*
   * 这里原来还有一条：**摊开着协作历史的时候点重出**，判据是那句话照样进了活脉络
   * （`CollabTab` 里「`pendingAsk` 一来就收起历史」那个 effect 的靶子）。
   *
   * **2026-09-09 起它写不出来了，所以删掉，理由留在这儿。** 那颗重出按钮从前在右栏
   * 「变更清单」那一段里，跟历史不在同一棵子树上：摊开历史卸掉的是活的对话，按钮
   * 还在，点得着。那一段整格撤了之后，按钮跟着提议卡搬进了「协作」自己的身体——而
   * 历史一摊开，`CollabHistory` 顶掉的正是那棵子树（它也从来没拿到过
   * `renderProposedItem`）。于是按钮先没了：`fireEvent.click` 点在一个已经离开
   * 文档的节点上，React 那边一个处理器都不会跑，一句话也发不出去。**这不是守卫塌
   * 了，是屏幕上不再有那个处境。**
   *
   * 那个 effect **没删**——它守的是「话来了历史要让开」，这句话本身一个字没塌，只是
   * 今天没有一条路走得到（同 `useCollabReveal`，两处同一个根因）。留着的理由、以及
   * 它一并报给作者这件事，写在 `VariantAWrite` 的 `CollabTab` 上。
   */
});

/**
 * 作者的原话：「变更清单的条目点击预览时，可以**加载到**正文和相关页面上，不仅仅
 * 停留在侧边栏。」这一格问的就是「加载到正文」这一半——面板自己那一半在
 * `ChangeListPanel.test.tsx`（它只把「点了哪一条」递上去），正文换不换是这里的事。
 *
 * 「相关页面」是第二阶段，不在这里。
 */
describe("变更清单 · 点一条就在正文上看", () => {
  /** 胶囊上那一格「第几处 / 共几处」，作者眼睛看到的那一份。没画胶囊就是 `null`。 */
  const capsulePosition = () =>
    screen.queryByRole("group", { name: "审阅提议导航" })
      ?.querySelector("span.tabular-nums")?.textContent ?? null;

  it("首次打开、live 开着：不自动跳、不出胶囊、正文不锁；点第二张卡 → 2/3，选中的就是它", async () => {
    stubChangeList(
      [1, 2, 3].map((n) => changeItem({
        id: `initial-${n}`, position: n - 1, variantGroup: `initial-group-${n}`,
        payload: { text: `初始改稿${n}` },
      })),
      undefined,
      { liveSettings: true },
    );
    // ~~先把协作设置读回来（`reloadCollabSettings`）~~：那一份单 32 拿掉了；留一拍，同原来那一下的时机。
    await act(async () => undefined);
    const getSession = openWriteWithSession();

    const rows = await findCardJumps(document.body, PROSE_HEAD);
    expect(rows).toHaveLength(3);
    // 面板读回来之后再放空一拍：它报「定位」走的是 effect。
    await act(async () => undefined);
    /*
      **首次打开不自动跳、不出胶囊、正文不锁**（CONTROL 2026-09-23 第 5 条）。
      ~~首次进入已启用 live：三条 pending 立即进入 1/3 导航~~——Codex 09-22 那一版，一打开
      页面就被历史提议拽着走、正文被锁。
    */
    // ~~`expect(getSession().liveEnabled).toBe(true)`~~：live mode 永远开着（作者 2026-10-15），会话上没有这一格了。
    expect(getSession().liveNav).toBeNull();
    expect(getSession().liveLocked).toBe(false);
    expect(capsulePosition()).toBeNull();

    // 作者的路径：点第二张卡。总数是这条对话全部待处理，不是 1/1。
    fireEvent.click(rows[1]);
    await waitFor(() => expect(capsulePosition()).toBe("2/3"));
    expect(getSession().liveTarget?.itemId).toBe("initial-2");
    // 再点第三张：还是那三条，不是每点一张加一个总数。
    fireEvent.click(getCardJumps(document.body, PROSE_HEAD)[2]);
    await waitFor(() => expect(capsulePosition()).toBe("3/3"));
  });

  it("从历史目录切到另一条对话：不自动出胶囊；点那边第二张卡 → 2/3，只算那一条对话的", async () => {
    const items = [1, 2, 3].map((n) => changeItem({
      id: `history-switch-${n}`,
      setId: "switch-set",
      position: n - 1,
      variantGroup: `history-switch-group-${n}`,
      payload: { text: `历史改稿${n}` },
    }));
    const sets: ChangeSetView[] = [{
      id: "old-thread-set",
      threadId: "chapter:c3",
      roundId: "old-round",
      createdAt: "2026-09-03T00:00:00Z",
      status: "pending",
    }, {
      id: "switch-set",
      threadId: "history-thread",
      roundId: "history-round",
      createdAt: "2026-09-04T00:00:00Z",
      status: "pending",
    }];
    stubChangeList(items, sets, {
      liveSettings: true,
      historyThreads: [
        {
          threadId: "history-thread",
          focus: { kind: "chapter", id: "c3" },
          updatedAt: "2026-09-05T00:00:00Z",
          roundCount: 3,
          firstMessage: "历史三条待处理",
        },
      ],
      proposedIds: items.map((entry) => entry.id),
    });
    // ~~先把协作设置读回来（`reloadCollabSettings`）~~：那一份单 32 拿掉了；留一拍，同原来那一下的时机。
    await act(async () => undefined);
    const session = openWriteWithSession();
    // ~~`await waitFor(() => expect(session().liveEnabled).toBe(true))`~~：live mode 永远开着（作者 2026-10-15）。
    // 协作栏左上那颗「‹ 历史」（图标栏也有一颗「历史」了，作者 11-15：认在侧栏里那一颗）。
    enterDirectory();
    const historyRow = await screen.findByRole("button", { name: /历史三条待处理/ });
    fireEvent.click(historyRow);

    // 这是从 CollabHistory 进入的真实 thread 切换；没有直接调用定位回调。
    await waitFor(() => expect(session().threadPin?.threadId).toBe("history-thread"));
    const rows = await findCardJumps(document.body, PROSE_HEAD);
    expect(rows).toHaveLength(3);
    await act(async () => undefined);
    // 换到另一条对话也不自动跳（第 5 条）：它的三条待处理是历史，不是刚到的。
    expect(session().liveNav).toBeNull();
    expect(capsulePosition()).toBeNull();

    fireEvent.click(rows[1]);
    await waitFor(() => expect(capsulePosition()).toBe("2/3"));
    expect(session().liveTarget?.itemId).toBe("history-switch-2");
    // 前进、后退仍以这条对话的三条为总数，旧对话那一组不混进来。
    act(() => session().liveStep(1));
    expect(capsulePosition()).toBe("3/3");
    act(() => session().liveStep(-1));
    expect(capsulePosition()).toBe("2/3");
    act(() => session().liveExit());
    expect(session().liveNav).toBeNull();
  });

  it("点胶囊退出：不发关闭设置的 PUT；再点第三张卡 → 3/3，选中的就是它", async () => {
    const items = [1, 2, 3].map((n) => changeItem({
      id: `reopen-${n}`, position: n - 1, variantGroup: `reopen-group-${n}`,
      payload: { text: `浆色改稿${n}` },
    }));
    const calls = stubChangeList(items, undefined, { liveSettings: true });
    // ~~先把协作设置读回来（`reloadCollabSettings`）~~：那一份单 32 拿掉了；留一拍，同原来那一下的时机。
    await act(async () => undefined);
    const session = openWriteWithSession();
    const rows = await findCardJumps(document.body, PROSE_HEAD);
    expect(rows).toHaveLength(3);
    // 不调用 noteProposalLocated：三个落点全部来自真实 ChangeListPanel 的 ordered effect。
    fireEvent.click(rows[0]);
    await waitFor(() => expect(capsulePosition()).toBe("1/3"));

    // 关键路径：点胶囊上那颗「退出审阅」，而不是横幅上的「退出审阅」（~~清单的「退出预览」~~）。
    const settingsPuts = () => calls.filter(
      (call) => call.method === "PUT" && call.url.includes("/settings/collaboration"),
    );
    fireEvent.click(barExit()!);
    expect(session().liveActive).toBe(false);
    expect(capsulePosition()).toBeNull();
    await act(async () => undefined);
    expect(settingsPuts()).toEqual([]);
    // ~~`expect(session().liveEnabled).toBe(true)`~~：live mode 永远开着（作者 2026-10-15）。

    // 退出之后点第三张：整批待处理回到导航，当前位置是 3/3，不是只剩它一条的 1/1。
    fireEvent.click(getCardJumps(document.body, PROSE_HEAD)[2]);
    await waitFor(() => expect(capsulePosition()).toBe("3/3"));
    expect(session().liveTarget?.itemId).toBe("reopen-3");
  });

  /** 这一条落在作者眼前这一章（c3），锚点原样还在 → `ready`。 */
  const anchor = "浆色也对不上";

  /** 屏幕上那一条的抬头，也就是能按下去的那个点击目标。 */
  const row = () => getCardJump(document.body, PROSE_HEAD);

  /** 这一章的正文真的发出去过几趟、发的是什么。 */
  const textPuts = (calls: ChangeCall[]) =>
    calls
      .filter(
        (call) => call.method === "PUT" && call.url.includes("/chapters/c3/text"),
      )
      .map((call) => (call.body as { text?: unknown }).text);

  it("点一条就把整章改完的样子铺到正文上，作者的稿子一个字没写", async () => {
    const before = seedChapterText("c3");
    const after = before.replace(anchor, "浆色也仿不出");
    // 前提，得先立住：这条提议真的会改动这一章，而且只改一处。
    expect(after).not.toBe(before);
    expect(before.split(anchor)).toHaveLength(2);

    const calls = stubChangeList([changeItem()]);
    openWrite();

    await findCardJump(document.body, PROSE_HEAD);
    expect(screen.getByLabelText("章节正文").textContent).toContain(anchor);

    fireEvent.click(row());

    const body = await screen.findByLabelText("正文预览");
    const spans = [...body.querySelectorAll("span")];
    /*
     * 两头一起问，才问得出「铺的是整章改完的样子」：
     *
     *  - 把「删了」那些遮掉，读出来必须**逐字**等于这条提议落定之后的整章；
     *  - 把「加了」那些遮掉，读出来必须逐字等于作者手上原来的整章。
     *
     * 只铺被改的那一段（作者会以为提议要把整章删到只剩一段）、把提议算错、
     * 或者把颜色打在别的字上，三种都过不去。断言不碰 diff 的分块方式——LCS 怎么
     * 切「对不上」和「仿不出」是它自己的事，那件事在 `diff.test.ts`。
     */
    const readingPast = (hidden: "added" | "removed") =>
      spans
        .filter((one) => one.className !== markClass(hidden))
        .map((one) => one.textContent ?? "")
        .join("");
    expect(readingPast("removed")).toBe(after);
    expect(readingPast("added")).toBe(before);

    // 上面两条都能在**一处颜色都没有**（整章一个 `same` 块）的时候成立——只有
    // `before === after` 才会那样，而前提已经排除了。这两条把它钉死：改动处确实
    // 上了色，而且用的是全仓那一套（`markClass` 只在 `diff.ts` 写着一份）。
    expect(spans.some((one) => one.className === markClass("added"))).toBe(true);
    expect(spans.some((one) => one.className === markClass("removed"))).toBe(true);

    // **是替换，不是又开一个面板。** 可编辑的那块正文这时不在了——留着它，作者会
    // 对着一份带颜色的稿子打字，而那些字没有任何地方接得住。
    expect(screen.queryByLabelText("章节正文")).toBeNull();

    // 只是看看。作品一个字都没写回去。
    expect(textPuts(calls)).toEqual([]);
  });

  it("退出审阅，两条路都回得到作者自己的稿子", async () => {
    // 亮着的那一条上再点一下、和右侧栏抬头那条横幅上的「退出预览」，是同一件事的
    // 两个入口。少哪一个作者都可能卡在一份不是自己写的稿子前面。
    stubChangeList([changeItem()]);
    openWrite();

    await findCardJump(document.body, PROSE_HEAD);

    fireEvent.click(row());
    await screen.findByLabelText("正文预览");
    fireEvent.click(within(previewBanner()).getByRole("button", { name: "退出审阅" }));
    await waitFor(() =>
      expect(screen.getByLabelText("章节正文")).toBeInTheDocument(),
    );
    expect(screen.queryByLabelText("正文预览")).toBeNull();

    fireEvent.click(row());
    await screen.findByLabelText("正文预览");
    fireEvent.click(row());
    await waitFor(() =>
      expect(screen.getByLabelText("章节正文")).toBeInTheDocument(),
    );
    expect(screen.queryByLabelText("正文预览")).toBeNull();
  });

  it("点条目之前先把作者刚敲的那几个字发出去", async () => {
    /*
     * 点一条会把正文那块整个换掉。作者刚敲进去的字**不会**因此丢——`setDraftText`
     * 是同步落进 `draftsRef` 的，卸掉组件不影响它。压在半空的是**发出去的那一趟**：
     * `writeManuscript` 把这一批交给 `chapterTextSlot` 的合并器，静止 300 毫秒才走。
     * 拿掉 `toggle` 里那句 `session.flushCardWrites()`，最后那几个字就留在防抖计时器
     * 里没发出去。
     *
     * 所以这一条**不推进任何计时器**：点完立刻数线上有什么。等一等再数，防抖自己
     * 也会到点，那句话拿掉照样绿。
     */
    const calls = stubChangeList([changeItem()]);
    const session = openWriteWithSession();

    await findCardJump(document.body, PROSE_HEAD);

    const typed = `${seedChapterText("c3")}\n他把灯芯又挑了一次。`;
    act(() => session().setDraftText("c3", typed));
    expect(textPuts(calls)).toEqual([]);

    fireEvent.click(row());
    await settleWrites();

    expect(textPuts(calls)).toEqual([typed]);
  });
});

/**
 * 第二阶段：**「点了哪一条」这件事从创作页搬到了 session 上。**
 *
 * 第一阶段那一格问的是「铺到正文上了没有」，状态还压在 `WriteSurface` 自己的
 * `useState` 里——那样的话它跟创作页同生共死：作者切去世界观看一眼再回来，预览没了；
 * 而那一条提议往后三个页面都要够得着，从计划页点开的那一条，正文在创作页上，作者得
 * 被带过去。两件事都要求这份选择比创作页活得久。
 *
 * ~~原来这句话的出处是 to-fe-22 裁决甲「清单三个页面都在」。~~ 那条裁决 2026-09-09
 * 被推翻了（作者：「现在三个页面上共享页边协作的内容，协作清单都撤掉」），右栏
 * 「变更清单」那一格整格没了。**但这六条一条都没作废**：三个页面上挂的换成了「协作」，
 * 那一条提议长在它身体里，「从计划页点开、正文在创作页上」这件事原样还在。
 *
 * 下面六条各钉一件事，**互相之间不重叠**：
 *
 *  1. 换一次页面回来，预览还在，清单上那一行也还亮着（`itemId` 真的跨过去了）；
 *  2. 收起「协作」这一段再摊开，预览还在（面板重挂 ≠ 作者放弃了预览）；
 *  3. 作者自己换到别的章，那一份预览作废（「换章就熄掉」跟着状态一起挪上来了）；
 *  4. 从别的页面点开一条，作者落在创作页上，预览就在正文上（「跨页面落点」）；
 *  5. ~~正改到一半的那一条，换一次页面就不跟着走~~ → 正改到一半的那一条，换一次页面**跟着走**（LB 翻过来，见那一条）；
 *  6. ~~每挂一次就重读一次清单~~ → 每换一次页就重读一次清单（裁决 Q3 那条故意行为，第二阶段不许顺手换掉）。
 *
 * ~~第 5、6 两条是第 1 条的**配重**：把三个页面都常驻着（`display:none` 换掉
 * `&&`）也能让预览「跨过去」，但那是把裁决 Q3 拆了，而且会把作者半途的编辑原样摆到
 * 另一屏上。这两条一起把那条路堵死。~~
 *
 * LB（2026-09-17）之后：常驻的不是三个页面，是**协作那一格**（只挂一份、换页不卸，`CollabDock.tsx`）——回答到一半换页
 * 这一轮不断，就得这样。第 6 条照旧堵着裁决 Q3 那条路：没有重挂了，换页时由 `CollabDock` 记一笔活动，清单照那根线重读。
 * 第 5 条翻过来了，理由写在那一条里。
 *
 * 「跨页面落点」在这一轮里只有导航和这份共享的选择，**计划页、世界观页上不另画一块
 * 逐字着色的正文**——那是第二块 diff 界面，作者没要过。
 */
describe("变更清单 · 这一条选择比创作页活得久", () => {
  /** 屏幕上那一条的抬头，也就是能按下去、也能读出「亮没亮」的那个目标。 */
  const row = () => getCardJump(document.body, PROSE_HEAD);

  /**
   * 去拉清单**列表**的那几趟。`/change-sets/{id}/items` 这条也带同一个子串，所以按
   * `?threadId=` 挑。
   *
   * ~~而且钉死是第三章那一根脉络——`openWrite()` 开在第一章、再走到第三章，第一章那一趟不算数~~
   * —— ⑤-3c 起**整页自始至终只有一条钉着的对话**：开页 mint 那一条，换章不动它（「对话不属于
   * 任何章」）。「第一章那一趟」这件事不再存在，也就没有要排掉的东西；再按 `chapter:c3` 筛只会
   * 一条都筛不到（mint 出来的 id 前半截是开页那一刻站着的那一章）。
   */
  const listGets = (calls: ChangeCall[]) =>
    calls.filter(
      (call) =>
        call.method === "GET" &&
        decodeURIComponent(call.url).includes("/change-sets?threadId="),
    );

  it("切去世界观再回来，预览还在，清单上那一行也还亮着", async () => {
    stubChangeList([changeItem()]);
    openWrite();

    fireEvent.click(await findCardJump(document.body, PROSE_HEAD));
    await screen.findByLabelText("正文预览");

    // 走开的时候正文那一整块是**卸掉**的，不是藏起来——预览跟着不在。这一句同时
    // 立住了下面「回来还在」问的是重建，不是它一直挂在那儿。
    goToSurface("世界观");
    expect(screen.queryByLabelText("正文预览")).toBeNull();

    goToSurface("创作");
    /*
     * 先等清单重挂重读走完，再问「还在不在」。
     *
     * 面板里那个熄灯 effect（`preview.itemId` 在 `itemsBySet` 里找不着就 `clear()`）
     * 挂在读回来的那一份上；重挂的一瞬间它手上是空的。不等过这一格，这一条会在
     * 预览刚被熄掉之前抢答，问出来的就不是同一件事了。
     *
     * 等的这一句自己也是判据：`aria-pressed` 为真要求 `preview.itemId` 逐字等于这
     * 一条的 id——跨过去的是**那一条选择**，不只是一段文本。
     */
    await waitFor(() => expect(row()).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
    expect(screen.queryByLabelText("章节正文")).toBeNull();
  });

  it("进目录再回到正在说的那一条，预览也还在", async () => {
    /*
     * ~~把「协作」这一段收起来再摊开：收起是**卸掉**（裁决 Q3），面板重挂之后手上那份清单是空的，这一条证明「熄灯」那一层
     * 得分清「还没读回来」和「读回来了但它不在了」~~——B8-3 起没有「收起协作」了（作者 2026-09-15 第 4 条，D63），
     * 「创作页一直站着、只有面板重挂」这种情形造不出来了；重挂那一层由上一条（换页）守。
     *
     * 留下的是作者今天离开正在说的那一条的动作：进目录（「‹ 历史」），再回来。面板在目录里只是藏起来
     * （§13.2），回来那一条提议还亮着、正文上的预览还在。这一下同样点在侧栏上，跟他正在看的那份预览毫无关系。
     */
    stubChangeList([changeItem()]);
    openWrite();

    fireEvent.click(await findCardJump(document.body, PROSE_HEAD));
    await screen.findByLabelText("正文预览");

    enterDirectory();
    expect(queryCardJump(document.body, PROSE_HEAD)).toBeNull();
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
    /*
      回到正在说的那一条。~~这一份桩不回目录，所以点目录里补上的那一行「当前」~~ —— ⑤-3d 起走到
      这里时**一条对话都还没建起来**（作者 2026-09-17：「它的创建应该推迟到出现用户发问之后」），
      目录里没有那一行。改点屏幕上此刻真有的那一颗（`enterLiveThread` 按当下有哪一颗挑，这里是目录
      抬头上的「＋ 新对话」——手上那条本来就没建，按它就是回到它，id 一个字都不变）。

      这一条问的事一个字没改：离开正在说的那一条再回来，那条提议还亮着、正文上的预览还在。
    */
    enterLiveThread();

    await waitFor(() => expect(row()).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
  });

  it("作者自己换到别的章，那一份预览就作废了，换回来也不会自己又亮起来", async () => {
    /*
     * 「换章就熄掉」这一条**跟着状态一起挪到了 session 上**。留在创作页里的话，作者在
     * 别的页面上换章就没人管了——那一屏一切走，effect 跟着卸掉。
     *
     * ~~**点这一下之前先把「协作」收起来**，让开面板那一道闸——收起之后面板是卸掉的（裁决
     * Q3），只剩 session 那一条路。~~ B8-3 起「协作」收不起来了（D63），面板一直挂着。面板
     * 自己也会熄灯（换了章就是换了一根脉络，重读回来那一条不在新清单里），可那一道要等新那
     * 一章的清单**读回来**才动；下面两次换章之间一个 `await` 都没有，挡在前面的只能是
     * session 那一道。变异核过：拿掉 session 那一道，这一条红（`research/b8-notes.md` B8-3）。
     *
     * 断言落在**换回来**那一格上：走开的那一格屏幕上本来就看不出区别（正文那一层
     * 拿 `preview.chapterId === chapter.id` 挡着，不是同一章就不铺）。留着不熄，作者
     * 绕一圈回来会看见一份自己早就点掉了的预览凭空又亮起来。
     */
    stubChangeList([changeItem()]);
    openWrite();

    fireEvent.click(await findCardJump(document.body, PROSE_HEAD));
    await screen.findByLabelText("正文预览");

    goToChapter("入司");
    expect(screen.queryByLabelText("正文预览")).toBeNull();

    goToChapter("青绫纸");
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    expect(screen.getByLabelText("章节正文")).toBeInTheDocument();
  });

  it("从别的页面点开一条，作者被带到创作页，预览就在正文上", async () => {
    /*
     * 「跨页面落点」。~~原来这句话的依据是裁决甲「清单三个页面都在」；~~ 那条 2026-09-09
     * 被推翻，换成三个页面共享「协作」，那一条提议长在它身体里——够得着这件事没变，
     * 所以这一下仍然是**在计划页上真按那一条**，不是绕开界面去推 session。
     *
     * 铺出来的是不是「整章改完的样子」由第一阶段那一条钉着；这一条只问**作者落在
     * 哪儿**：不带过去的话，他点完一条，眼前的计划页一点动静都没有。
     */
    stubChangeList([changeItem()]);
    const session = openWriteWithSession();
    await findCardJump(document.body, PROSE_HEAD);

    goToSurface("故事计划");
    expect(screen.queryByLabelText("章节正文")).toBeNull();
    expect(screen.queryByLabelText("正文预览")).toBeNull();

    // 计划页上那一份清单是自己重挂重读出来的，等它读回来再按。
    fireEvent.click(await findCardJump(document.body, PROSE_HEAD));

    await waitFor(() =>
      expect(screen.getByLabelText("正文预览")).toBeInTheDocument(),
    );
    expect(session().surface).toBe("write");
    expect(screen.queryByLabelText("章节正文")).toBeNull();
  });

  it("正写到一半的那一条（「继续抽卡」框），换一次页面跟着走，字还在", async () => {
    /*
     * ~~跨过去的只有「点了哪一条」。`editing`（还有 `awaiting`）是**作者在这一格里做到
     * 一半的事**，跟着这一格重挂清掉才对：把它一并搬上去，作者切一次页面，一个开着
     * 的改写框就摆到另一屏上，而那一屏上没有任何东西接得住它。~~
     *
     * LB（2026-09-17）翻过来：协作那一格三页是**同一个**（只挂一份、换页不卸），框所在的那张卡跟着一起到了另一页的侧栏里——
     * 「那一屏上没有任何东西接得住它」不成立了。框里写到一半的字和底栏输入框里没发出去的字是同一类东西，CONTROL 定的是「换页后
     * 框里的字也要还在」，这里跟着同一条。~~问的是「改一改」那个改写框~~：「改一改」作者 2026-10-11 撤了，卡上留下的那个框是
     * 「继续抽卡」，同一条规矩问它。
     */
    stubChangeList([changeItem()]);
    openWrite();

    fireEvent.click(await screen.findByRole("button", { name: "继续抽卡" }));
    const box = screen.getByLabelText("继续抽卡");
    fireEvent.change(box, { target: { value: "浆色也学不来" } });
    expect(screen.getByLabelText("继续抽卡")).toHaveValue("浆色也学不来");

    goToSurface("世界观");
    /*
     * 世界观页上挂着的是**同一行**（三个页面共享同一段「协作」），所以这一句现在
     * 问得出口了：改到一半的
     * 那个框有没有原样摆到另一屏上。等那一行读回来再问——先出现、再确认框不在，
     * 否则「还没读回来」也能让这一句绿。
     */
    expect(await screen.findByLabelText("继续抽卡")).toHaveValue("浆色也学不来");

    goToSurface("创作");

    expect(await screen.findByLabelText("继续抽卡")).toHaveValue("浆色也学不来");
  });

  it("每换一次页就重读一次清单", async () => {
    /*
     * 裁决 Q3：~~这一份清单靠重挂才会重新去拉~~ 这一份清单不轮询，作者从别处回来得看见新的。第二阶段最省事的走法是把
     * 三个页面都常驻着——预览「跨过去」了，重读也没了，作者从别处回来看见的是走开之前那一份旧清单。这一条就站在那条路上。
     *
     * LB 起协作那一格真的常驻了（换页不卸），不再靠重挂读：换页那一下 `CollabDock` 往会话上记一笔活动，提议卡照那根线
     * 重读（`CollabDock.tsx` 文件头「搬节点的两个代价」）。这一条照旧数得出来。
     */
    const calls = stubChangeList([changeItem()]);
    openWrite();
    await findCardJump(document.body, PROSE_HEAD);
    expect(listGets(calls)).toHaveLength(1);

    goToSurface("世界观");
    /*
     * 世界观页上现在也挂着**同一份**清单（三个页面共享同一段「协作」，那一条提议连
     * 着面板一起长在它身体里），所以走开这一步不再是「什么都没
     * 发生」——那一页挂上来的那一份自己也要读一次。跟着光标走的是同一根脉络，所以
     * 它读的也是 `chapter:c3` 那一趟，`listGets` 数得上。
     */
    await waitFor(() => expect(listGets(calls)).toHaveLength(2));

    goToSurface("创作");

    await waitFor(() => expect(listGets(calls)).toHaveLength(3));
  });
});

/**
 * 作者 2026-09-07：「现在三个页面上共享页边协作的内容，协作清单都撤掉」；问到
 * 「正在参考」时：「跟着一起过去」。上下次序也是他定的：**协作在上，正在参考在下**。
 *
 * 上一版这里是裁决甲「清单三个页面都在」，右栏上摆的是「变更清单」那一格。那一格
 * 2026-09-09 整格撤了——提议今天就长在「协作」里 `propose_*` 那一轮底下，紧挨着提它
 * 的那句话；同一栏里再摆一份整本的清单，是同一件事说两遍。
 *
 * 上一组问的是「跨过去的是什么」，这一组问的是**在不在**：三个页面各自的侧边栏上都
 * 摆着这两段、上下次序一样，而且提议是同一条（同一根脉络），不是三份各画各的。第
 * 一条顺带钉死「变更清单」那一格**一个页面上都不剩**。
 *
 * 第二条是这一单真正的分量所在。协作三个页面都挂，可那张卡的两个出口——「在正文上
 * 看」和「让 agent 重出」——落点都只在创作页上：一个是正文，一个是那一段对话。作者
 * 在计划页上按下重出，那句话得跨过一次换页才有人收得下。切过去了但话被丢掉，跟话送
 * 到了，在屏幕上长得一模一样，只有出到线上的那一次请求分得开。
 */
describe("协作与正在参考 · 三个页面都挂", () => {
  /**
   * 那一栏里各段的标题，自上而下。
   *
   * 认的是标题**那一个节点**（同 `创作页侧边栏 · 段落次序`）：整条可访问名是标题 +
   * 提示 + 角标连起来的一长串，松筛比出来的顺序不作数。取不到就当场抛，不退化成
   * 「随便比个还在的字」。
   */
  const sectionTitles = (names: RegExp) =>
    Array.from(
      screen
        .getByRole("complementary", { name: "统一侧边栏" })
        .querySelectorAll<HTMLElement>(
          ":scope > div > section > button[aria-expanded]",
        ),
    ).map((header) => within(header).getByText(names).textContent);

  /**
   * 「变更清单」那一格的标题条，在不在。
   *
   * 认的是**段落的标题条**（`button[aria-expanded]`），不是屏幕上有没有这四个字：
   * 「协作」里那张卡在读不到条目时会说「这一条提议已经不在变更清单上了。」，那句话
   * 是要留着的。按整块文本扫会把它一起扫掉。
   */
  const listSectionHeader = () =>
    Array.from(
      screen
        .getByRole("complementary", { name: "统一侧边栏" })
        .querySelectorAll<HTMLElement>(":scope > div > section > button[aria-expanded]"),
    ).filter((header) => within(header).queryByText(/^变更清单$/) !== null);

  // ~~`collabPaneOrder`：协作那一格在某一段标题条的上面还是下面（D70）~~——2026-09-26 起哪一页的侧栏都没有自己的段了（世界观页的
  // 「关系」挪去了中间那一栏），没有次序可问。

  /** 「下一轮」卡在协作那一格正在说的那一条里（B8-4，D64）。 */
  /*
    ~~「下一轮」卡在协作那一格正在说的那一条里~~——第二期 2d：上下文是一个弹窗（挂在整页上，`NextRoundCard`）。问的还是「开着就一直开着、换页不收」（开没开记在常驻的
    那一格上）。
  */
  const nextRoundInLivePane = () => document.querySelector("[data-context-dialog]") !== null;

  it("三个页面的侧边栏上都是协作那一格、里面都有「下一轮」卡，摆的是同一条提议", async () => {
    stubChangeList([changeItem()]);
    openWrite();
    await findCardJump(document.body, PROSE_HEAD);
    // 「下一轮」卡作者 11-14（单子 order-collab-layout-abcf · B） 起默认收着：摊开一次，换页不收回去（开没开记在常驻的那一格上）。
    openNextRound();
    // B8-3（D63）：协作那一格没有标题条；B8-4（D64）：「正在参考」收进了「下一轮」卡。
    expect(sectionTitles(/^(协作|正在参考)$/)).toEqual([]);
    expect(nextRoundInLivePane()).toBe(true);
    expect(listSectionHeader()).toEqual([]);

    /*
     * 两句一组，缺一不可：标题那一句问「这两段在不在、谁在上面」，那一行提议问「挂
     * 上来的协作是不是真的那一段」。只有前一句的话，挂一个不读数据的空壳照样绿。
     *
     * 那一行**跟着光标所在的那一章走**，和这一页在看哪一格无关——所以计划页、世界观
     * 页上出现的是第三章那一条，跟创作页上那一条逐字同一句。
     */
    goToSurface("故事计划");
    // 「视图」那一段随版图切换搬上顶栏一起撤了，计划页这一栏现在只剩协作那一格。
    expect(sectionTitles(/^(协作|正在参考)$/)).toEqual([]);
    expect(nextRoundInLivePane()).toBe(true);
    expect(listSectionHeader()).toEqual([]);
    expect(
      await findCardJump(document.body, PROSE_HEAD),
    ).toBeInTheDocument();

    goToSurface("世界观");
    /*
      ~~D70：世界观页自己那几段照旧在上面、照旧能折，协作那一格在它们下面。~~
      ~~那几段里原来还有一节「条目」~~——2026-09-20 作者让整节撤掉（增删搬到左列）；剩下的「关系」一节 2026-09-26 也挪去了
      中间那一栏（作者：「这个部分移动到中间区域的下方显示。在右侧边栏中删除。」）。所以这一页的侧栏和另外两页一样，只有协作
      那一格。
    */
    expect(sectionTitles(/^(条目|关系|协作|正在参考)$/)).toEqual([]);
    expect(nextRoundInLivePane()).toBe(true);
    expect(listSectionHeader()).toEqual([]);
    expect(
      await findCardJump(document.body, PROSE_HEAD),
    ).toBeInTheDocument();
  });

  it("正文上选中的那一段，跨过换页还在「正在参考」里", async () => {
    /*
     * 这一条守的是**这两段挂上三页之后唯一会掉出去的那件东西**。
     *
     * `useContextList` 剩下的输入全在 session 和 `useChapter()` 上，跟人在哪一页无关；
     * 只有选区上一版住在 `WriteSurface` 自己的 `useState` 里（`types.ts` 的
     * `ManuscriptSelection` 头上记着这次搬家）。留在那儿的话，作者在正文上选中一段、
     * 切去故事计划页发问，送出去的材料清单里那一段就没了——**而屏幕上没有一处会说这
     * 件事**：「当前选区」那张卡照样在，只是里边换成了「还没有选中任何文字。」。
     *
     * 所以三句连起来才算数：先立住没选之前是那句缺省话，再立住选中之后卡上是作者选
     * 的字，最后换两次页各问一遍。少了第一句，一张永远画着这段字的死卡也绿；少了最
     * 后那句 `queryByText(缺省话)`，「选区没跨过去、卡退回缺省」和「跨过去了」在只看
     * 前一句时分不开——`getByText` 找不到会抛，但抛出来的话看不出是退回了还是整张卡
     * 都不见了。
     *
     * 走的是 `session.setSelection`，也就是 `PlainTextManuscript` 抬起手来调的那一个
     * （`VariantAWrite.tsx` 里 `setSelection(next)` 那一处）——不是绕开界面另塞一份
     * state。字是第三章正文里真的一段。
     *
     * **最后两句钉的是一件实测出来的事，不是本单要的效果：走回创作页，选区没了。**
     * 正文那一格是随页面卸掉重挂的，重挂时它按浏览器里此刻的选区重算一次，jsdom 里
     * （真机上作者切走再回来也一样）那是「什么都没选」，于是 `onSelectionChange(null)`
     * 把 session 上那一份也清了。作者要的「跟着一起过去」在去程上是齐的——上面三页都
     * 问过了；回程这一下是正文那一层的既有行为，本单没动它，也没有判据说它该怎样。
     * 写成断言而不是留白，是为了它哪天变了有人知道；要不要改是作者的事，已上报。
     */
    const selected = "外面仿得再像，浆色也对不上。";
    stubChangeList([]);
    const session = openWriteWithSession();
    expect(
      within(section("当前选区")).getByText("还没有选中任何文字。"),
    ).toBeInTheDocument();

    act(() => {
      session().setSelection({
        from: 24,
        to: 38,
        text: selected,
        paragraphIndex: 0,
      });
    });
    expect(within(section("当前选区")).getByText(selected)).toBeInTheDocument();

    goToSurface("故事计划");
    expect(within(section("当前选区")).getByText(selected)).toBeInTheDocument();
    expect(
      within(section("当前选区")).queryByText("还没有选中任何文字。"),
    ).toBeNull();

    goToSurface("世界观");
    expect(within(section("当前选区")).getByText(selected)).toBeInTheDocument();
    expect(
      within(section("当前选区")).queryByText("还没有选中任何文字。"),
    ).toBeNull();

    goToSurface("创作");
    expect(session().selection).toBeNull();
    expect(
      within(section("当前选区")).getByText("还没有选中任何文字。"),
    ).toBeInTheDocument();
  });

  it("在计划页上点「使用新版重做」，那句话跨过一次换页进了对话", async () => {
    /*
     * 「原文已变」那一档的搭法照 `变更清单接进 MarginPanel` 判据 4：锚点还在（不是
     * missing），但那一段里别处已经和 agent 提议时看到的那份不一样了，三条出路才会
     * 出现。
     */
    const anchor = "浆色也对不上";
    const drifted = "外面仿得再像";
    const current = paragraphWith("c3", anchor);
    const was = seedChapterText("c3").replace(drifted, "外面仿得再真");
    expect(was).not.toBe(seedChapterText("c3"));
    expect(was.split(anchor)).toHaveLength(2);
    const calls = stubChangeList([
      changeItem({ base: { exists: true, chapter_id: "c3", text: was } }),
    ]);
    const session = openWriteWithSession();
    await screen.findByRole("button", { name: "使用新版重做" });

    goToSurface("故事计划");
    /*
     * 前提，得先立住：作者此刻**不在创作页上**——正文那一整块是卸掉的，不是藏起来。
     * 这一句立不住的话，下面那一次请求跟「跨过一次换页」就没关系了。
     *
     * 上一版这里立的是另一句：「这一页上根本没有『协作』那一段」。2026-09-09 之后
     * 「协作」三个页面都挂，那句话不成立了，而它要挡的事换了个人挡：`askAgainAt` 在
     * **同一批**里置话、换页（`session.tsx`），这一页那一段还没来得及重渲染就被
     * `Workbench` 整个卸掉；再加上 `saidInChat` 要求带请求体的 `/agent/chat` 恰好一
     * 次——两页都发了它会当场抛。
     */
    expect(screen.queryByLabelText("章节正文")).toBeNull();

    const reask = await screen.findByRole("button", {
      name: "使用新版重做",
    });
    expect(screen.getByText("原文已变")).toBeInTheDocument();

    /*
      这颗按钮 2026-09-18 起先开框（P2：重出那一处也能补一句为什么），框和「继续抽卡」（~~「在此基础上
      继续修改」~~）是同一个。**换页发生在框里那颗「继续抽卡」（~~「送出去」~~）那一下**，不是在开框那一下——所以上面
      那句「作者此刻不在创作页上」要在开框之后仍然成立。
    */
    await act(async () => {
      fireEvent.click(reask);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByLabelText("章节正文")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "继续抽卡" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // 作者被带到了创作页：正文回来了，那一段对话也跟着回来了——话出现在他看得见的
    // 地方，不是背地里发掉。
    await waitFor(() =>
      expect(screen.getByLabelText("章节正文")).toBeInTheDocument(),
    );
    expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument();
    expect(session().surface).toBe("write");

    /*
     * 断言落在请求体里：发一句空话、发一句「请重提」、或者干脆不发，三种都会红。
     * 送出去的还必须是**现在**这一段，不是 agent 手上那份旧的——只说「重提」它会照
     * 旧原文再提一遍一样的东西。
     *
     * 外面包一层 `waitFor` 的理由同判据 4：中间隔着 `CollabThread` 那一拍推迟的
     * `setTimeout`，满负载时一拍 `setTimeout(0)` 等不到。`saidInChat` 在 0 次和 2 次
     * 都当场抛，重试磨不成绿。
     */
    const said = await waitFor(() => saidInChat(calls));
    expect(said).toContain(current);
    expect(said).toContain(drifted);
    expect(said).not.toContain("外面仿得再真");
  });
});

/**
 * 作者的原话：「现在应用变更清单预览，进入状态与退出提示都不醒目，建议在 页边协作
 * 顶栏 参考世界观页的 `⚠ 世界观页正在查看「名册被点」 ⟳ 回到当前时刻` 的样式显示：
 * **正在审阅提议　退出预览** 进行显示」
 *
 * 两句一组，缺一不可：一句问「横幅在不在抬头上」，一句问「按下去预览是不是真的
 * 熄了」。只有前一句的话，画一条不接 `session.clearChangePreview()` 的横幅照样绿，
 * 而作者会对着一份退不出去的稿子。
 *
 * 三个页面各问一次：预览是会话级的一个开关，作者可以开着它切去别页。
 *
 * ~~三个页面问的都是同一件事（横幅在不在、按下去熄不熄）。~~ 2026-09-10 起
 * **故事计划页问的是另一件事**：作者那天裁掉了那一页右侧栏顶上整块「此刻」抬头
 * （「选2，整块删掉，连抬头一起」），而 `ChangePreviewBanner` 就挂在那块抬头里，
 * 于是这一页上再没有「退出预览」那颗按钮。所以下面变成：
 *
 * - **世界观页**：照旧对着抬头问（`VariantA` 里那块 `kicker="此刻"`，那一页的抬头还在）；
 * - **创作页**：2026-09-16 作者第二轮验收裁掉了「页边协作」那条抬头，横幅改成直接当
 *   `UnifiedSidebar` 的 `header`。横幅还在、「退出预览」也还在，但**判据要对着整条侧边栏
 *   问**：抬头没了之后 `sidebarHeader()` 取的 `:scope > div` 会落到下面的段落容器上，拿它
 *   断言「没有横幅」是恒真的假绿——和下面故事计划页那一条踩的是同一个坑；
 * - **故事计划页**：问**剩下的那条出口**——再点一下那条点亮着的提议卡。
 *   `toggleChangePreview` 头一句就是「同一条同一章再点一次 → `setChangePreview(null)`」
 *   并且**当场 return**（不走后面的 `setSurface("write")`），所以在这一页点它就是
 *   就地熄掉预览。提议卡长在「协作」里，而「协作」三个页面都挂。
 *
 * 这一页的判据不能放松成只断言「横幅没了」：那样的话，万一作者在这一页真的退不出
 * 预览，测试照样绿。**必须正向走一遍那条出口。**
 */
describe("变更清单预览 · 进出都在右侧栏抬头上", () => {
  /**
   * 右侧栏最上面那一块抬头（`SidebarHeader`）。**今天只有世界观页还有这一块**——创作页
   * 那一条 2026-09-16 被作者裁掉了，那一页的判法见下面那一条 `it`。
   *
   * 判据钉的是「摆在抬头里」：底下那些段落收起来是**卸掉**的
   * （`UnifiedSidebar` 的 `open &&`），出口混进去就会跟着一起消失。
   */
  const sidebarHeader = () =>
    screen
      .getByRole("complementary", { name: "统一侧边栏" })
      // `:not([data-resize-handle])`：2026-09-20 起这一栏的第一个子节点是那条可拖动的
      // 分割线（也是 `div`），不排掉的话这个助手拿到的是它，下面每一条都在一个空元素上
      // 问「有没有横幅」，永远是「没有」。2026-10-01 起那条线外面套了一层（`CollabBoundary`，线上多一颗交换按钮），
      // 第一个子节点是那一层，一样排掉。
      .querySelector<HTMLElement>(":scope > div:not([data-resize-handle]):not([data-collab-boundary])")!;

  const exitPreview = () =>
    fireEvent.click(
      within(sidebarHeader()).getByRole("button", { name: "退出审阅" }),
    );

  /** 开一份预览：清单上那一条点亮，正文换成带颜色的那一份。 */
  async function previewOnWritePage() {
    stubChangeList([changeItem()]);
    openWrite();
    fireEvent.click(
      await findCardJump(document.body, PROSE_HEAD),
    );
    await screen.findByLabelText("正文预览");
  }

  it("创作页：横幅在右侧栏顶上，点它正文就回到作者自己那一份", async () => {
    await previewOnWritePage();

    // 「页边协作」那条抬头 2026-09-16 删了（作者第二轮验收），横幅现在**就是**
    // `UnifiedSidebar` 的 `header`。所以这一页不能再用 `sidebarHeader()`：横幅收起来
    // 之后它取的 `:scope > div` 会落到下面的段落容器上，拿那个断言「没有横幅」是恒真
    // 的假绿。对着整条侧边栏问，和故事计划页那一条同一个理由。
    const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
    expect(sidebar()).toHaveTextContent("正在审阅提议");

    fireEvent.click(within(previewBanner()).getByRole("button", { name: "退出审阅" }));
    await waitFor(() =>
      expect(screen.getByLabelText("章节正文")).toBeInTheDocument(),
    );
    expect(within(sidebar()).queryByRole("button", { name: "退出审阅" })).toBeNull();
    expect(sidebar()).not.toHaveTextContent("正在审阅提议");
    expect(screen.queryByLabelText("正文预览")).toBeNull();
  });

  /**
   * ~~故事计划页：横幅跟过来，在这里也退得掉~~ ——2026-09-10 作者把这一页右侧栏
   * 顶上那块抬头整块裁了（原话「选2，整块删掉，连抬头一起」），横幅跟着没了。
   * 这一条于是改钉**剩下的那条出口**，理由和形状写在 describe 头上。
   *
   * 判空**不能用 `sidebarHeader()`**：抬头没了之后它取的 `:scope > div` 落到了
   * 下面的段落容器上，拿那个断言「没有横幅」是恒真的假绿。所以这里对着整条
   * 侧边栏问。
   */
  it("故事计划页：抬头连横幅一起没了，出口是再点一下那条提议", async () => {
    await previewOnWritePage();
    goToSurface("故事计划");

    // 这一页上没有那条横幅了——对着**整页**问，不是对着抬头。~~按名字问整条侧边栏有没有「退出审阅」~~：作者 11-17 起胶囊上那颗也叫「退出审阅」（审阅在这一页照旧开着、
    // 胶囊那颗在），认横幅那一条（`data-preview-banner`）。
    expect(document.querySelector("[data-preview-banner]")).toBeNull();

    // 剩下的出口：那条提议还点亮着，再点一下就地熄掉。
    //
    // 这里必须 `find` 不能 `get`：换页是把整栏卸掉重挂的，新挂的那张卡要自己
    // 重跑一遍「列出变更集 + 列出条目」两个 GET 才画得出来（见 `ChangeListTab`
    // 头上「每张卡是一个自己读一遍清单的 `ChangeListPanel`」那一段）。上面那条
    // 「退出预览」判空是同步的，因为预览开关是会话级的、换页不用重取。
    fireEvent.click(
      await findCardJump(document.body, PROSE_HEAD),
    );

    // 「真的熄了」只有回到创作页才看得见：那一页的正文是卸掉的，不是藏起来的。
    goToSurface("创作");
    await waitFor(() =>
      expect(screen.getByLabelText("章节正文")).toBeInTheDocument(),
    );
    expect(screen.queryByLabelText("正文预览")).toBeNull();
  });

  /*
    ~~「世界观页：横幅跟过来，在这里也退得掉」~~ 和 ~~「「此刻」那块读数和横幅并存，
    预览排在上面」~~ 两条，2026-09-20 随世界观页那块侧栏抬头一起撤掉：作者让把那一块
    整个删了（「删除这部分」），横幅和此刻读数都长在那块抬头里，屏幕上不再有它们。

    **退出预览的出口没有丢，所以这不是少了一条判据**：这一页还剩「再点一下那条点亮着
    的提议卡」那条路，它自己的守卫在 `ChangeListPanel` 那一族里（说明写在
    `VariantAWrite.tsx` 的 `ChangePreviewBanner` 头上）。创作页的横幅一个字没动，
    上面那几条照旧在问它。
  */

});

/**
 * Live mode 在正文上（L3）。
 *
 * 作者原话：「对于AI生成的提议，直接渲染在屏幕上……在原文上有diff，红色删除绿色追加
 * ……期间用户不能操作修改内容。」这一单接的是**作者点侧栏某一条**这条路（AI 边说边
 * 自动跳是 L10），画的是正文那两类（`text.replace` / `text.insert`）。
 *
 * 「铺出来的是不是整章改完的样子」由上面那一族钉着，这里问的是另外三件：
 *
 *  1. **锁**：画着的时候正文那六个写入口一笔都写不出去；
 *  2. **退出**：退出 live 之后解锁、回普通模式，而普通模式那份单条预览一条都没退步；
 *  3. **胶囊**：第几处 / 一共几处、前进后退、按到头。
 */
describe("live mode · 正文上那一条", () => {
  const row = (name = PROSE_HEAD) =>
    getCardJump(document.body, name);

  /** 这一章的正文 / 章名真的发出去过几趟。**「一笔都没写出去」判的就是它。** */
  const chapterWrites = (calls: ChangeCall[]) =>
    calls.filter(
      (call) =>
        call.method !== "GET" &&
        (call.url.includes("/chapters/c3/text") ||
          (call.url.includes("/chapters/c3") && call.method === "PATCH")),
    );

  const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });

  /**
   * 正文抬头上那颗可点的章名。**只在抬头里找**：结构树那一列里也有同名的一行，
   * 对着整屏问会同时捞到两颗。
   */
  const titleButton = () => {
    const header = screen.getByRole("heading", { level: 1 }).closest("header");
    if (header === null) throw new Error("h1 不在抬头里");
    return within(header).getByRole("button", { name: /青绫纸/ });
  };

  /** 开一条：点亮清单上那一条，正文换成带颜色的那一份。 */
  async function showOne(name?: string) {
    fireEvent.click(await findCardJump(document.body, name ?? PROSE_HEAD));
    await screen.findByLabelText("正文预览");
  }

  it("点一条，正文跳过去画红删绿增，胶囊挂在上头", async () => {
    stubChangeList([changeItem()]);
    openWrite();
    await showOne();

    // 画出来的是提议改完的那一份；可编辑那块正文这时不在了。
    expect(screen.queryByLabelText("章节正文")).toBeNull();
    expect(capsule()).toHaveTextContent("1/1");
  });

  it("画着的时候，正文那六个写入口一笔都写不出去", async () => {
    const calls = stubChangeList([changeItem()]);
    const session = openWriteWithSession();
    await findCardJump(document.body, PROSE_HEAD);

    /*
     * **先让作者真敲一句。** 撤销走的是这一章那摞快照（`useDraftHistory`），一格都
     * 没有的时候 ⌘Z 本来就是空操作——不先敲这一句，下面第 ④ 项「撤销写不出去」是恒真
     * 的假绿：拿掉那道闸它照样什么都不会发生。锚点那一句原样留着，这一条提议仍然
     * `ready`，卡还在。
     */
    const typed = `${seedChapterText("c3")}\n\n作者自己后加的一句。`;
    act(() => session().setDraftText("c3", typed));
    await waitFor(() => expect(session().drafts["c3"]).toBe(typed));

    await showOne();
    // 打开预览那一下会把压在防抖里的那一笔冲出去（`queue.flush()`），所以基线从这里数。
    const writesBefore = chapterWrites(calls).length;

    const preview = screen.getByLabelText("正文预览");
    expect(session().liveLocked).toBe(true);

    /*
      次序有讲究：**先按键盘、后动 DOM**。最后那一项要往预览那块字上硬塞
      `textContent`，塞完这一块的子节点就被换掉了，再往它上面按 ⌘Z 就不是在按屏幕上
      那块字了——那会让下面几项变成恒真的假绿（核过：调换次序，拆掉闸门也不红）。
    */

    // ① ⌘Z / ⌘Y：这一对装在 `document` 上，光标落在预览那块字里照样够得着，
    //    撤销走的又是同一摞快照——不拦下来是真会把作者的稿子改掉的一条。
    //    **每按一下当场问一次**：⌘Z 之后紧跟 ⇧⌘Z 是撤销再重做，最后那份文本又转回
    //    原样——只在末尾问一句，闸门拆掉它照样绿（核过：合在一起问，这一刀不红）。
    fireEvent.keyDown(preview, { key: "z", metaKey: true });
    expect(session().drafts["c3"]).toBe(typed);
    fireEvent.keyDown(preview, { key: "z", metaKey: true, shiftKey: true });
    expect(session().drafts["c3"]).toBe(typed);
    fireEvent.keyDown(preview, { key: "y", metaKey: true });
    expect(session().drafts["c3"]).toBe(typed);

    // ② 章标题：点得下去，但编辑框不出现，改名那条路一处也走不到。
    fireEvent.click(titleButton());
    expect(screen.queryByLabelText("章标题")).toBeNull();

    // ③ 查找替换：查找条不画，⌘F 也开不出来。
    fireEvent.keyDown(preview, { key: "f", metaKey: true });
    expect(screen.queryByLabelText("查找")).toBeNull();

    // ④ 粘贴：工具条整条不画，那颗按钮不在。
    expect(screen.queryByRole("button", { name: "粘贴" })).toBeNull();

    // ⑤ 正文里的节拍范围拖拽：色带长在那块可编辑正文上，那块不在，拖不着。
    expect(document.querySelector("[data-beat-band]")).toBeNull();

    /*
      ⑥ 打字：可编辑的那块正文整个不在了。~~预览那块也不可编辑（`not.toHaveAttribute("contenteditable")`）~~——作者 10-15 第 4 条起预览那块能直接改，
      改的是**这一条提议**顶上去的那一截（`data-diff-edit`，存进提议），不是正文；这里整块字硬换掉，两头锁着的正文对不上，一笔都不收（`accept`）。
      下面照旧断：草稿一个字没动，正文一趟写都没发。
    */
    expect(screen.queryByLabelText("章节正文")).toBeNull();
    expect(preview).toHaveAttribute("data-diff-edit");
    fireEvent.input(preview, { target: { textContent: "作者硬敲的字" } });

    // 判的不是「按钮变灰」：屏幕上那份草稿一个字没动，线上一趟新的写都没发出去。
    expect(session().drafts["c3"]).toBe(typed);
    expect(chapterWrites(calls)).toHaveLength(writesBefore);
  });

  it("对照：没画 diff 的时候，同样这一下 ⌘Z 是真撤得动的", async () => {
    /*
     * 上一条里那几下「按了没反应」得先立得住**它本来有反应**。少了这一条，⌘Z、章标题
     * 那几项全是恒真的假绿——闸拆掉照样什么都不会发生，而测试还是绿的。
     */
    stubChangeList([changeItem()]);
    const session = openWriteWithSession();
    await findCardJump(document.body, PROSE_HEAD);

    const typed = `${seedChapterText("c3")}\n\n作者自己后加的一句。`;
    act(() => session().setDraftText("c3", typed));
    await waitFor(() => expect(session().drafts["c3"]).toBe(typed));

    fireEvent.keyDown(screen.getByLabelText("章节正文"), { key: "z", metaKey: true });
    await waitFor(() => expect(session().drafts["c3"]).toBe(seedChapterText("c3")));

    // 章标题那一条同样先立住：这时候点它，编辑框是真出得来的。
    fireEvent.click(titleButton());
    expect(screen.getByLabelText("章标题")).toBeInTheDocument();
  });

  it("已经点开标题在改了，这时候亮起一条，那次改名发不出去", async () => {
    /*
     * 上一条点的是「锁上之后再去点标题」。这一条问的是另一半：**闸装在「正在改名」
     * 这件事本身上，不是装在那颗按钮上**。作者先点开标题、字都敲好了，这时候一条提议
     * 亮起来——框跟着收掉，那次改名不该悄悄发出去。
     */
    const calls = stubChangeList([changeItem()]);
    openWriteWithSession();
    await findCardJump(document.body, PROSE_HEAD);

    fireEvent.click(titleButton());
    fireEvent.change(screen.getByLabelText("章标题"), {
      target: { value: "改了一半的名字" },
    });

    await showOne();

    expect(screen.queryByLabelText("章标题")).toBeNull();
    expect(chapterWrites(calls)).toEqual([]);
  });

  it("放弃手上这一条：diff 收掉、正文解锁——那张卡已经没了，屏幕上不能还锁着", async () => {
    /*
      prd 验收第 4 条：「显示 diff 时内容不可编辑；**应用 / 放弃 / 退出后恢复可编辑**」。

      退出那条路上面那一条守着；放弃这一条走的是另一条线：卡上点「放弃」→ 状态记上 →
      那张卡从清单上没了。**要是没有人把这件事告诉 live**，队列里那一条照旧「正在亮」，
      正文就一直锁着、还画着一份已经被放弃的 diff，而作者手上连那张卡都没有了——只能去
      按「退出审阅」。
    */
    const calls = stubChangeList([changeItem()]);
    const session = openWriteWithSession();
    await showOne();
    expect(session().liveLocked).toBe(true);

    // 侧栏那张卡上的「放弃」（live 卡抬头上也有一颗同名的，见 `LiveHead` 的批阅按钮，不算它；~~胶囊上那一颗~~ 2026-10-05 并进 live 卡）。
    discardWithoutNote(
      within(screen.getByRole("complementary", { name: "统一侧边栏" }))
        .getAllByRole("button", { name: "放弃" })
        .filter((button) => button.closest("[data-live-panel], [data-live-bar], [data-live-below]") === null)[0],
    );

    await waitFor(() => expect(screen.getByLabelText("章节正文")).toBeInTheDocument());
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    expect(session().liveLocked).toBe(false);

    // 解锁了就是真能改（同退出那一条：光看 `liveLocked` 不算，得真写得出去）。
    fireEvent.click(titleButton());
    fireEvent.change(screen.getByLabelText("章标题"), { target: { value: "青绫纸改名" } });
    fireEvent.blur(screen.getByLabelText("章标题"));
    await waitFor(() => expect(chapterWrites(calls)).toHaveLength(1));
  });

  it("放弃一条**结构**提议：影子收掉、树解锁——正文族那道自愈闸对这一族够不着", async () => {
    /*
      探洞（L11）。上面那一条走的是正文族，它解锁靠的是面板里那个「亮着的那一条不再
      `pending` 就熄掉预览」的 effect——而那个 effect 认的是 `preview.itemId`，也就是
      `ChangePreviewTarget`，**只有正文族才有**（`session.tsx` 里 `paint.of !==
      "manuscript"` 一律回 `null`）。

      所以章、节拍、卡片那十几类走的是另一条路：它们的影子画在树上，`preview.itemId`
      从头到尾是 `null`，那个 effect 一次都不会跑。要是没有第二条路把「这一条已经处理
      掉了」告诉 live，作者放弃之后，树上那行影子还画着、树还锁着，而那张卡已经没了。
    */
    const calls = stubChangeList([
      changeItem({
        kind: "chapter.rename",
        target: { chapterId: "c3" },
        payload: { chapterId: "c3", title: "改过的章名" },
        base: { title: "青绫纸" },
      }),
    ]);
    const session = openWriteWithSession();

    fireEvent.click(await findCardJump(document.body, "青绫纸 → 改过的章名"));
    await waitFor(() => expect(session().liveLocked).toBe(true));

    // 侧栏那张卡上的「放弃」（live 卡抬头上也有一颗同名的，见 `LiveHead` 的批阅按钮，不算它；~~胶囊上那一颗~~ 2026-10-05 并进 live 卡）。
    discardWithoutNote(
      within(screen.getByRole("complementary", { name: "统一侧边栏" }))
        .getAllByRole("button", { name: "放弃" })
        .filter((button) => button.closest("[data-live-panel], [data-live-bar], [data-live-below]") === null)[0],
    );

    await waitFor(() => expect(session().liveLocked).toBe(false));
    // 解锁了就是真写得出去：章标题那条路回来了。
    fireEvent.click(titleButton());
    fireEvent.change(screen.getByLabelText("章标题"), { target: { value: "青绫纸改名" } });
    fireEvent.blur(screen.getByLabelText("章标题"));
    await waitFor(() => expect(chapterWrites(calls)).toHaveLength(1));
  });

  it("处理掉手上这一条之后，「下一处」走到下一条，不在已经处理掉的那一条上打转", async () => {
    /*
      探洞（L11）。`liveMode` 里「作者应用 / 放弃了这一条」那一整支（5 条单元判据）靠的是
      `{kind:"settled"}` 这个事件——而**全仓没有一处发它**（只有测试里有）。真正让屏幕
      解锁的是另一条路：面板那个 effect 看见亮着的这一条不再 `pending` 就 `preview.clear()`，
      也就是 `dismiss`——它只收光标，队列里那一条照旧「还没处理」。

      于是「下一处」（`neighbour` 只跳过 `settled` 的）会一头撞回那条已经被放弃的提议：
      屏幕重新锁上、画着一份已经不存在的 diff，紧接着又被那个 effect 熄掉。作者按几次都
      到不了下一条。
    */
    stubChangeList([
      changeItem(),
      // 第 2 条换一类，卡上的抬头才和第 1 条分得开（两条正文提议的抬头是同一句话）。
      changeItem({
        id: "i2",
        setId: "s1",
        position: 1,
        variantGroup: "g2",
        kind: "chapter.rename",
        target: { chapterId: "c3" },
        payload: { chapterId: "c3", title: "改过的章名" },
        base: { title: "青绫纸" },
      }),
    ]);
    const session = openWriteWithSession();
    /*
      排成「已处理的那一条排在前面」：先点第 1 条（进队列、排第 0 位），再点第 2 条
      （排第 1 位、光标落在它身上），再按「上一处」把光标挪回第 1 条。这一步是必须的
      ——光标要停在**待会儿被放弃的那一条**上，才走得到那条会打转的路。
    */
    await showOne();
    fireEvent.click(getCardJump(document.body, "青绫纸 → 改过的章名"));
    await waitFor(() => expect(session().liveNav?.total).toBe(2));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(session().liveNav?.at).toBe(1));

    /*
      放弃的是**卡上**那一颗：这一条探的就是卡上那条路（live 卡抬头上那一颗走 live 批阅那条路，放弃之后自己跳到下一条待处理的，作者
      2026-09-27——那一条路另有判据，见 `live-auto-next.test.tsx`；~~胶囊上那一颗~~ 2026-10-05 并进 live 卡）。
    */
    discardWithoutNote(
      screen.getAllByRole("button", { name: "放弃" }).filter((button) => button.closest("[data-live-panel], [data-live-bar], [data-live-below]") === null)[0],
    );
    /*
      ~~卡上放弃之后光标停在原处、只是解锁（`liveLocked` 回 false），再按「下一处」~~——作者 2026-10-11 起卡上的「放弃」和胶囊 ✕ 一样：记下
      之后自己跳到下一条待处理的（「点击对话中的那个卡片上的应用或者拒绝不会自动跳转，行为不一致」，`live-card-decide.test.tsx`）。
      落在第 2 处，不是停在刚放弃掉的第 1 处。
    */
    await waitFor(() => expect(session().liveNav?.at).toBe(2));
    expect(session().liveLocked).toBe(true);

    // 这一条原来要守的照旧守：退回放弃掉的那一处（不画、解锁），再按「下一处」，走得到第 2 处，不在它身上打转。
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(session().liveNav?.at).toBe(1));
    expect(session().liveLocked).toBe(false);
    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    await waitFor(() => expect(session().liveNav?.at).toBe(2));
    expect(session().liveLocked).toBe(true);
  });

  it("退出 live：diff 收掉、正文解锁、胶囊没了", async () => {
    const calls = stubChangeList([changeItem()]);
    const session = openWriteWithSession();
    await showOne();

    fireEvent.click(within(capsule()).getByRole("button", { name: "退出审阅" }));

    await waitFor(() =>
      expect(screen.getByLabelText("章节正文")).toBeInTheDocument(),
    );
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    expect(screen.queryByRole("group", { name: "审阅提议导航" })).toBeNull();
    expect(session().liveLocked).toBe(false);
    expect(session().liveActive).toBe(false);
    // ~~`expect(session().liveEnabled).toBe(true)`~~：live mode 永远开着（作者 2026-10-15）。

    // 解锁了就是真能改：章标题这条路回来了，改名真的发得出去。
    fireEvent.click(titleButton());
    fireEvent.change(screen.getByLabelText("章标题"), { target: { value: "青绫纸改名" } });
    fireEvent.blur(screen.getByLabelText("章标题"));
    await waitFor(() => expect(chapterWrites(calls)).toHaveLength(1));
  });

  it("退出之后点侧栏的卡，恢复 live 预览与导航", async () => {
    /*
     * 退出 live **不许**把普通模式那份单条预览一起带走：作者点一条，正文上照旧看得到
     * 那一条改完的样子，再点一下熄掉，右栏抬头那条横幅照旧是出口。
     */
    stubChangeList([changeItem()]);
    const session = openWriteWithSession();
    await showOne();
    fireEvent.click(within(capsule()).getByRole("button", { name: "退出审阅" }));
    await waitFor(() => expect(screen.getByLabelText("章节正文")).toBeInTheDocument());

    fireEvent.click(row());
    await screen.findByLabelText("正文预览");
    // 全局偏好未关闭，点卡恢复当前对话的 live 导航。
    expect(screen.getByRole("group", { name: "审阅提议导航" })).toBeInTheDocument();
    // 画着的时候照样锁着——「显示 diff 的内容不能打字」对两种模式是同一句话。
    expect(session().liveLocked).toBe(true);

    fireEvent.click(
      within(previewBanner()).getByRole(
        "button",
        { name: "退出审阅" },
      ),
    );
    await waitFor(() => expect(screen.getByLabelText("章节正文")).toBeInTheDocument());
    expect(session().liveLocked).toBe(false);
  });

  it("胶囊上前进后退走队列，按到头就停在原地", async () => {
    /*
     * 点开第一张，队列里就是这条对话的两条（~~两条都点开过，队列里才有两条~~——那正是作者
     * 09-22 报的「每点一个卡片才把这个卡片加到显示列表中」，这一条原来钉的就是那个 bug）。
     * 前进 / 后退走的是 L1 那台状态机的 `stepped`——处数从它算，不从数组下标算。
     */
    stubChangeList([
      changeItem(),
      changeItem({
        id: "i2",
        position: 1,
        target: { chapter_id: "c3", anchor: "南市方向有火光" },
        payload: { text: "南边坊里有火光" },
        variantGroup: "g2",
      }),
    ]);
    openWrite();

    const rows = await findCardJumps(document.body, PROSE_HEAD);
    fireEvent.click(rows[0]);
    await screen.findByLabelText("正文预览");
    expect(capsule()).toHaveTextContent("1/2");

    fireEvent.click(getCardJumps(document.body, PROSE_HEAD)[1]);
    await waitFor(() => expect(capsule()).toHaveTextContent("2/2"));

    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(capsule()).toHaveTextContent("1/2"));

    // 按到头：停在原地，不绕回去、也不报错。
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    expect(capsule()).toHaveTextContent("1/2");

    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    await waitFor(() => expect(capsule()).toHaveTextContent("2/2"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    expect(capsule()).toHaveTextContent("2/2");
  });

  it("走开那一条之后，胶囊只报总数，不报一个「第 0 处」", async () => {
    stubChangeList([changeItem()]);
    openWrite();
    await showOne();

    // 再点一下那条亮着的卡 = 这一处不看了（`dismiss`）：队列还在，光标收回来了。
    fireEvent.click(row());
    await waitFor(() => expect(screen.getByLabelText("章节正文")).toBeInTheDocument());

    expect(capsule()).toHaveTextContent("共 1 处");
    expect(capsule()).not.toHaveTextContent("第 0");
  });

  it("定位不住的那一条点不动，也画不出 diff——卡上写「失败」", async () => {
    /*
     * 正文那两类「定位不住」的三种（章不在了、锚点一处都没命中、命中好几处）在判定层
     * 就没有 `apply`，卡上本来就点不动——**这条路上够不着 live**。所以这一单里那句理由
     * 摆在侧栏卡上（今天就在），不另找地方说；等 L10 接上 AI 自己推过来的提议，
     * `liveTargetOf` 那句 `{ unlocatable: 理由 }` 才有第二个落点。
     */
    const calls = stubChangeList([changeItem()]);
    const session = openWriteWithSession();
    await findCardJump(document.body, PROSE_HEAD);

    // 作者把锚点那一句改掉：这一条就地变成「失败」（~~「目标已经找不到」~~，作者 2026-09-23）。
    const drafted = seedChapterText("c3").replace("浆色也对不上", "颜色也对不上");
    act(() => session().setDraftText("c3", drafted));
    await waitFor(() => expect(screen.getByText("失败")).toBeInTheDocument());

    expect(
      queryCardJump(document.body, PROSE_HEAD),
    ).toBeNull();

    /*
      **真去点那张卡。** 只断言「没有可预览的抬头按钮」是在问长相；这里按的是作者会
      按的那一下——整条卡（`<li>`，点开预览的处理器就挂在它身上）。定位不住的那一条
      即使被点了，也不许跳、不许画。
    */
    const card = screen.getByText("失败").closest("li");
    expect(card).not.toBeNull();
    fireEvent.click(card!);

    expect(screen.queryByLabelText("正文预览")).toBeNull();
    expect(screen.queryByRole("group", { name: "审阅提议导航" })).toBeNull();
    expect(screen.getByLabelText("章节正文")).toBeInTheDocument();
    // 不跳、不画之外还有一条：不许替它猜一个落点写出去。
    expect(chapterWrites(calls).filter((call) => call.method === "PATCH")).toEqual([]);
  });
});

/**
 * 作者 2026-09-10 对着「协作」那一格实测：「把这个改成在正文底栏浮动吧，就像
 * codex 那样」——配图是一条横贯正文下沿的白色胶囊。
 *
 * 搬的是**位置**，不是零件：输入框、`aria-label`、占位符、两个下拉、发送按钮全是
 * 原来那几个，只有它挂在哪里变了。实现上走的是 `agent/composerSlot.tsx` 那个
 * 插槽——创作页在 `<main>` 底下留一个挂点，`CollabThread` 认得挂点就 `createPortal`
 * 过去，认不得就照旧画在原地。
 *
 * **所以这一族问的全是「它挂在哪棵子树下」，不是「屏幕上有没有」。** 后者一条都不
 * 顶用：把输入框留在侧边栏原地不动，「屏幕上有一个输入框」照样绿，而作者要的那件事
 * 一点没发生。portal 的 DOM 位置和 React 位置是分开的，`toContainElement` 问的是
 * **DOM** 那一份，也就是作者眼睛看见的那一份。
 *
 * 三个页面分两支，因为挂点只有创作页有：
 *
 * - **创作页**：`<main>` 里，侧边栏那一段里没有；
 * - **故事计划页 / 世界观页**：侧边栏那一段里，照旧。
 *
 * 后一支不能写成「没有 `role="main"`」——`PlanWorkbench` 自己就有一个
 * （`VariantA.tsx:1570`，故事线/大纲那一栏）。所以正着问「在侧边栏里」，再对**每一个**
 * `main` 反着问一遍「不在里面」。
 *
 * 像素的事一条都不在这里：jsdom 没有排版，`getBoundingClientRect` 一律是 0，量出来
 * 的「正文最后一行离浮动栏多远」是个假数。那两个数在真浏览器里量，写在提交信息里。
 */
describe("协作输入框 · 浮在正文底栏上", () => {
  const sidebar = () =>
    screen.getByRole("complementary", { name: "统一侧边栏" });
  const composer = () => screen.getByLabelText("对这一章说点什么");

  /** 这一屏出到线上的那几次带请求体的对话。探测那次空体的不算。 */
  const chatCalls = (calls: ChangeCall[]) =>
    calls.filter((call) => call.url.includes("/agent/chat") && call.body !== null);

  it("创作页：输入框在协作栏（侧栏）最底下那一截里，不在正文那一列里", async () => {
    stubChangeList([]);
    openWrite();
    await waitFor(() => expect(composer()).toBeInTheDocument());

    // ~~LB（作者 2026-09-18）起底栏是三页外面唯一的一条浮层，横铺正文那一列底部~~——作者 11-14（单子 order-collab-layout-abcf · A）：挪进协作栏最底下。
    expect(composer().closest("[data-collab-dock]")).not.toBeNull();
    expect(sidebar()).toContainElement(composer());
    for (const main of screen.queryAllByRole("main")) expect(main).not.toContainElement(composer());
  });

  /*
    ~~故事计划页与世界观页：照旧在侧边栏那一段里~~——LB（作者 2026-09-17「在所有页面，都应该有底部协作栏」）起两页的输入框也在
    主内容区底部那一条里（`CollabDock.tsx`），侧栏里没有输入框。三页底栏齐不齐、收起与浮动按钮，在 `collab-dock.test.tsx`；
    这一条留在这里问的是**来回切**：三页始终在同一条底栏里，从不落进侧栏或哪一页的 `<main>`。
  */
  it("故事计划页与世界观页：输入框在协作栏最底下、不在哪一页的 `<main>` 里，来回切一趟也一样", async () => {
    stubChangeList([]);
    openWrite();
    await waitFor(() => expect(composer()).toBeInTheDocument());

    for (const page of ["故事计划", "世界观"] as const) {
      goToSurface(page);
      await waitFor(() => expect(composer().closest("[data-collab-dock]")).not.toBeNull());

      // ~~不在侧边栏里、底栏浮在整片主内容区底部~~——作者 11-14（单子 order-collab-layout-abcf · A）：在协作栏（侧栏）最底下。
      expect(sidebar()).toContainElement(composer());
      // 故事计划页「故事线」那一格自己有一个 `<main>`（中间那一栏）：输入框不在那一栏里面。
      for (const main of screen.queryAllByRole("main")) {
        expect(main).not.toContainElement(composer());
      }

      goToSurface("创作");
      await waitFor(() => expect(composer().closest("[data-collab-dock]")).not.toBeNull());
      expect(sidebar()).toContainElement(composer());
    }
  });

  it("穿过 portal 之后，这句话照样发得出去", async () => {
    const calls = stubChangeList([]);
    openWrite();
    await waitFor(() => expect(composer()).toBeInTheDocument());
    // 前提：真的在底栏里。挂点要是没接上，下面那一句是在侧边栏原地那一支上
    // 发的，这一条就变成了在测老样子。
    expect(composer().closest("[data-collab-dock]")).not.toBeNull();

    fireEvent.change(composer(), { target: { value: "这一章还缺什么？" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(saidInChat(calls)).toContain("这一章还缺什么？");
    // 发完清空：`onSend` 之前那一步 `setText("")` 是在 portal 那一侧的 state 上，
    // 接错了树它一样会红。
    expect(composer()).toHaveValue("");
    expect(chatCalls(calls)).toHaveLength(1);
  });

  /**
   * ~~停用那一支**没有输入框**，所以它没有跟着搬——它连同「去设置里配」那颗按钮留在
   * 侧边栏里。~~
   *
   * **作者 2026-09-21 推翻**（「这个部分怎么又回去了，能不能保持下面对话协作栏的形式，
   * 哪怕现在的模型没有正确配置」）：上面那句理由把「没有输入框」当成前提，而那个前提是
   * 那一支自己造出来的——停用时本来可以有输入框，只是发不出去。
   *
   * **这一条要问的事一个字没变**，换的是答案：改的人眼里只有输入框、把「前往设置」
   * 顺手做没，仍旧是这次最容易发生的坏事——停用态是作者唯一一条「我现在就要换一个能用的
   * 模型」的路。所以下面照旧钉那颗按钮，只是钉在它今天所在的地方。
   */
  it("对话停用的时候，告示和「前往设置」跟着输入框一起在协作栏最底下那一截里", async () => {
    stubChangeList([], undefined, { notConfigured: true });
    openWrite();
    await waitFor(() =>
      expect(screen.getByText("对话暂时停用")).toBeInTheDocument(),
    );

    const dock = document.querySelector<HTMLElement>("[data-collab-dock]");
    expect(dock, "底栏那一条不在").not.toBeNull();
    expect(dock).toContainElement(screen.getByText("对话暂时停用"));
    // **这一颗是重点**：搬家最容易把它搬丢，而它正是作者点进来的目的。
    expect(within(dock as HTMLElement).getByRole("button", { name: "前往设置" })).toBeVisible();
    // ~~停用态本来就没有输入框~~：现在它在，而且在同一条栏里——按不下去这件事由
    // `agent/disabled-notice.test.tsx` 那一条断（它断的是一条请求都没出门）。
    expect(within(dock as HTMLElement).getByLabelText("对这一章说点什么")).toBeVisible();
    // 只这一份（~~不在侧栏里~~——作者 11-14（单子 order-collab-layout-abcf · A） 起那一截就在侧栏最底下）：协作格顶上那个告示挂点里没有第二份。
    expect(screen.getAllByText("对话暂时停用")).toHaveLength(1);
    expect(sidebar()).toContainElement(dock as HTMLElement);
  });
});

/**
 * 发起协作之前，等正文真的存进包里（145-FE）——整机那一头。
 *
 * `agent/CollabThread.test.tsx` 那一族把 `onFlushWrites` 直接给成一个承诺，问的是「拿到承诺就等」；这一条问
 * 的是**会话真的交出了那个承诺**：作者在正文里打完字、那一笔还压在 300 毫秒的防抖里，就按了发送——
 * `session.settleWrites()` 当场把它推出去，对话请求要等这一笔 PUT 回来之后才出门。
 *
 * 正文那一笔 PUT 在这里被截下来、由测试决定什么时候回；别的请求照旧交给 `stubChangeList` 那一份。
 * 把 `onFlushWrites` 改回只发不等（`session.flushCardWrites()`，不交回东西），这一条红。
 */
describe("发起协作之前，等正文真的存进包里", () => {
  const composer = () => screen.getByLabelText("对这一章说点什么");
  const chatCalls = (calls: ChangeCall[]) =>
    calls.filter((call) => call.url.includes("/agent/chat") && call.body !== null);

  it("正文刚打完、还压在防抖里就按发送：先等那一笔 PUT 回来，再发对话", async () => {
    const calls = stubChangeList([]);
    const base = vi.mocked(fetch).getMockImplementation();
    if (base === undefined) throw new Error("stubChangeList 没装上 fetch");
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const order: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "PUT" && /\/chapters\/[^/]+\/text$/.test(url)) {
          order.push("正文 PUT 发出");
          await held;
          order.push("正文 PUT 回来");
        }
        if (url.includes("/agent/chat") && init?.body !== undefined && init.body !== null) {
          order.push("对话请求");
        }
        return base(input, init);
      }),
    );

    openWrite();
    await waitFor(() => expect(composer()).toBeInTheDocument());

    const editor = screen.getByRole("textbox", { name: "章节正文" });
    editor.textContent = "落款那一行刚打完。";
    fireEvent.input(editor);
    fireEvent.change(composer(), { target: { value: "这一章还缺什么？" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    // 那一笔被当场推了出去（没等防抖），卡在服务端；这时候一条对话请求都不该有。
    await waitFor(() => expect(order).toContain("正文 PUT 发出"));
    expect(screen.getByRole("button", { name: "正在保存…" })).toBeDisabled();
    expect(chatCalls(calls)).toHaveLength(0);

    await act(async () => {
      release();
    });
    await waitFor(() => expect(chatCalls(calls)).toHaveLength(1));
    expect(order.indexOf("正文 PUT 回来")).toBeLessThan(order.indexOf("对话请求"));
    expect(composer()).toHaveValue("");
  });

  /**
   * 没存上那一头，同样走真会话：正文那一笔 PUT 回 503（后端没起来），按发送——对话不发，字留在框里，
   * 框上面挂那一句；点**这一格里**那颗「重试保存」（失败横条上另有一颗，这里认的是框旁边这一颗），重发
   * 成功之后那一句自己收起来，字还在，再按一次发送才真的发出去。
   *
   * 钉的是 `VariantAWrite` 交给 `CollabThread` 的那两根线：`retryWrite`（不接，框旁边就没有重试）和
   * `saveFailing`（不接，存好了那一句也不收）——`CollabThread.test.tsx` 那一族是直接把它们塞进去的，
   * 这两根线断了它们看不见。
   */
  it("正文那一笔没存上：对话不发，字留在框里；框旁边那颗「重试保存」存好之后，那一句自己收起来", async () => {
    const calls = stubChangeList([]);
    const base = vi.mocked(fetch).getMockImplementation();
    if (base === undefined) throw new Error("stubChangeList 没装上 fetch");
    let refuse = true;
    const textPuts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "PUT" && /\/chapters\/[^/]+\/text$/.test(url)) {
          textPuts.push(url);
          if (refuse) {
            return new Response(
              JSON.stringify({ error: "backend_unreachable", detail: "后端没起来" }),
              { status: 503, headers: { "Content-Type": "application/json" } },
            );
          }
        }
        return base(input, init);
      }),
    );

    openWrite();
    await waitFor(() => expect(composer()).toBeInTheDocument());

    const editor = screen.getByRole("textbox", { name: "章节正文" });
    editor.textContent = "落款那一行刚打完。";
    fireEvent.input(editor);
    fireEvent.change(composer(), { target: { value: "这一章还缺什么？" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    const said = await screen.findByText(UNSAVED_BEFORE_ASK);
    expect(chatCalls(calls)).toHaveLength(0);
    expect(composer()).toHaveValue("这一章还缺什么？");

    const notice = said.closest('[role="alert"]');
    if (notice === null) throw new Error("那一句不在一个 alert 里");
    refuse = false;
    fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: RETRY_SAVE_ACTION }));

    await waitFor(() => expect(screen.queryByText(UNSAVED_BEFORE_ASK)).toBeNull());
    expect(textPuts.length).toBeGreaterThanOrEqual(2);
    expect(composer()).toHaveValue("这一章还缺什么？");

    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(chatCalls(calls)).toHaveLength(1));
    expect(composer()).toHaveValue("");
  });
});

describe("结构树 · 章编号", () => {
  /**
   * 一章行里的编号那一段和章名那一段。
   *
   * 章名认的是**那一个文本节点**再爬回按钮，理由同 `goToChapter`：行里现在还挂着
   * 一行纲目预览，而一段纲目里完全可以提到别的章的名字，整行的可访问名不再唯一。
   *
   * 编号仍按位置取（`·` 之后那一段）。这不是退让：编号要是被并进章名那一段，这里
   * 取到的就是包着章名的那个外层 span，`textContent` 立刻不等于「3」，下面那条照
   * 样红。
   */
  function chapterParts(shortTitle: string) {
    const structure = screen.getAllByRole("complementary")[0];
    const name = within(structure).getByText(shortTitle);
    const row = name.closest("button");
    if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
    return { number: Array.from(row.querySelectorAll("span"))[1], name };
  }

  it("章名前面给出编号，且编号与章名是两个 part", () => {
    openWrite();
    const { number, name } = chapterParts("青绫纸");

    expect(number.textContent).toBe("3");
    expect(name.textContent).toBe("青绫纸");
    // 两段读起来要是两种东西，所以字形必须不一样 —— 合成一个 span 就换不了
    // 字形，这条会红。
    expect(number.className).not.toBe(name.className);
    expect(number.className).toContain("tabular-nums");
  });

  it("号来自它排第几，章名那一段里一个号都不留", () => {
    openWrite();
    // ~~fixture 里这一章的标题是「第二章 名册」。作者写「二」，就显示 2。~~
    // 2026-09-10 之后样例书里写的就是「名册」：号归系统管，`chapterHeading` 只问
    // `narrativeOrder` 它排第几。这一条在这儿守的是「侧栏那一列印的是那个号」；
    // 「作者在标题里另写一个号也不算数」由「章号归系统管 · 号看位置，名看整条标题」
    // 那一族用 `misnumbered` 咬住。
    const { number, name } = chapterParts("名册");

    expect(number.textContent).toBe("2");
    // 编号既然单独成段，章名那一段里就不该再冒出一个号。
    expect(name.textContent).toBe("名册");
  });
});

// ---------------------------------------------------------------------------
// 正文一侧的「这是第 N / M 处」
// ---------------------------------------------------------------------------

/**
 * PRD 08-14 §150 的后半句：「作者在节点上看得到全部对应处及其序号；在正文一侧看得到
 * 「这是第 N / M 处」。」前半句在故事计划页早就有了，这一段问的是正文这一侧。
 *
 * 全部用手捏的节点，不走 fixture：fixture 里绝大多数对应处的 `timePointId` 是 null，
 * 而「计划」那一段的行只在 `currentStoryTime` 交出 `sourceNodeId` 时才出现（显式与
 * 继承两档），所以样例书里只有 `n8` 一个节点会露面——一个节点问不出「三处里的第二
 * 处」和「上级安排那一行」这两种形状。捏节点也顺带把 `fixture.ts` 留在原地：那份夹具
 * 被 52 个测试文件共用。
 *
 * 同一章里的两处**共用一个时间点**（都是 `t3`），否则会另外触发「2 处冲突」，问的就
 * 不是序号这件事了。
 */
function openWith(nodes: PlanNode[]) {
  render(
    <SessionProvider work={work} initialSurface="write" initialNodes={nodes}>
      <VariantA />
    </SessionProvider>,
  );
  goToChapter("青绫纸");
  enterLiveThread();
}

/** 光标落到本章的某个节拍上。整行都能点，认的是行里那颗字数按钮。 */
function goToBeat(title: string) {
  fireEvent.click(
    screen.getByRole("button", { name: new RegExp(`^节拍「${title}」字数`) }),
  );
}

/** 一处 `textRef`；`beatId` 给了就是节拍级，不给就是整章。 */
function ref(
  id: string,
  position: number,
  chapterId: string,
  beatId: string | null,
  timePointId: string,
) {
  return {
    id,
    position,
    from: { chapterId, beatId },
    to: { chapterId, beatId },
    timePointId,
  };
}

describe("上下文清单 · 计划行上的「第 N / M 处」", () => {
  /**
   * 三处：本章的一个节拍、本章整章、以及第六章。
   *
   * 「只有两处落在本章」是**故意**的：M 是这个节点全部对应处的条数，不是落在本章的
   * 那几处的条数。把 M 换成「盖住本章的那几处」会读出 2，下面那条「第 2 / 3 处」就红。
   */
  const threePlaces: PlanNode[] = [
    {
      id: "p1",
      lineId: "l1",
      parentId: null,
      position: 0,
      title: "反复出现的一手",
      body: "同一手伏笔要在三个地方各露一次。",
      fieldValues: {},
      timePointId: null,
      textRefs: [
        ref("r1", 0, "c3", "b4", "t3"),
        ref("r2", 1, "c3", null, "t3"),
        ref("r3", 2, "c6", null, "t4"),
      ],
    },
  ];

  it("三处里的第二处，行上写着 第 2 / 3 处", () => {
    openWith(threePlaces);
    openNextRound();

    // 光标停在第三章整章上，盖住它的是第二处（r2）。第一处是章里的节拍，
    // 第三处在第六章。
    expect(
      within(row("主线 · 1 反复出现的一手")).getByText("第 2 / 3 处"),
    ).toBeInTheDocument();
  });

  it("光标落在本章某个节拍上时，那一行报的是节拍那一处的序号", () => {
    openWith(threePlaces);
    openNextRound();
    goToBeat("雨停");

    // 同一个节点、同一章，只是光标从章挪到了章里的节拍：盖住这一点的换成了
    // 第一处（r1，节拍级）。章级的点落在章自己那一格上，盖不住节拍的区间，
    // 所以这两个答案本来就该不一样——把点里的 beatId 丢掉，这里会读回 2。
    expect(
      within(row("主线 · 1 反复出现的一手")).getByText("第 1 / 3 处"),
    ).toBeInTheDocument();
    expect(
      within(row("主线 · 1 反复出现的一手")).queryByText("第 2 / 3 处"),
    ).not.toBeInTheDocument();
  });

  /**
   * 上面那条只落在第六章和第八章，本章一处都不落；下面那条落在第三章和第六章。
   * 光标在第三章时，两条都会进「计划」那一段——下面那条是「当前计划节点」，上面
   * 那条是它的「上级安排」。
   *
   * 上面那条**故意给了两处**而不是一处：只给一处的话，`total === 1` 那道门槛会
   * 顺手把它也挡掉，「null 当成 0」这条变异就红不出来了——两道等价的闸门必须拆开
   * 才算数。
   */
  const chained: PlanNode[] = [
    {
      id: "up",
      lineId: "l1",
      parentId: null,
      position: 0,
      title: "上面那条安排",
      body: "它落在别的章。",
      fieldValues: {},
      timePointId: null,
      textRefs: [ref("u1", 0, "c6", null, "t4"), ref("u2", 1, "c8", null, "t5")],
    },
    {
      id: "down",
      lineId: "l1",
      parentId: "up",
      position: 0,
      title: "下面那条安排",
      body: "它落在第三章和第六章。",
      fieldValues: {},
      timePointId: null,
      textRefs: [ref("d1", 0, "c3", null, "t3"), ref("d2", 1, "c6", null, "t4")],
    },
  ];

  it("上级安排那一行不带处号", () => {
    openWith(chained);
    openNextRound();

    // 下面那条真的落在这一章，报第一处；上面那条一处都不落在这一章，
    // `refOrdinalAt` 交回 null——那不是「第 0 处」，是没有这一处可说。
    expect(
      within(row("主线 · 1.1 下面那条安排")).getByText("第 1 / 2 处"),
    ).toBeInTheDocument();
    expect(within(row("主线 · 1 上面那条安排")).queryByText(/处/)).toBeNull();
  });

  /**
   * 只有一处对应的节点。标题和正文里一个「处」字都没有，行上其余的字
   * （「✎添加说明文本」之类）也没有，所以整行搜「处」就是在搜这个序号。
   */
  const onePlace: PlanNode[] = [
    {
      id: "solo",
      lineId: "l1",
      parentId: null,
      position: 0,
      title: "只落在一个地方的安排",
      body: "这一条只对应一段正文。",
      fieldValues: {},
      timePointId: null,
      textRefs: [ref("s1", 0, "c3", null, "t3")],
    },
  ];

  it("只有一处对应的节点，那一行上不出现「处」字", () => {
    openWith(onePlace);
    openNextRound();

    // 「第 1 / 1 处」没有别的处可以拿来比，不回答任何问题，所以不印。
    const solo = row("主线 · 1 只落在一个地方的安排");
    expect(
      within(solo).getByText("主线 · 1 只落在一个地方的安排"),
    ).toBeInTheDocument();
    expect(within(solo).queryByText(/处/)).toBeNull();
  });

  it("序号不进发给模型的那一份", async () => {
    const calls = stubChangeList([]);
    openWith(threePlaces);
    openNextRound();

    // 屏幕上有，送出的清单里没有：这个序号是给作者看的，不是给模型的。
    expect(
      within(row("主线 · 1 反复出现的一手")).getByText("第 2 / 3 处"),
    ).toBeInTheDocument();
    const text = await sentContextText(calls);
    expect(text).toContain("反复出现的一手");
    expect(text).not.toContain("第 2 / 3 处");
  });

  it("序号不进跳回计划页那颗按钮的名字", () => {
    openWith(threePlaces);
    openNextRound();

    // 按钮名字保持「去计划页查看 ${entry.title}」原样——序号是另起的一个元素。
    expect(
      screen.getByRole("button", { name: "去计划页查看 主线 · 1 反复出现的一手" }),
    ).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// 章号归系统管
// ---------------------------------------------------------------------------

/**
 * 作者 2026-09-10 的裁决：「就不允许章名写第几章。直接替章名做主。」
 *
 * 拆成两句就是这一族问的两件事：**号是这一章在书里排第几**（`chapterHeading` 从
 * `narrativeOrder` 算，不再从章名里认），**名是 `chapter.title` 原样**（一个字都不
 * 剥）。写进来的号在 `session.renameChapter` 那头由 `normalizeChapterTitle` 剥掉。
 *
 * 这一族全部拿手捏的 `work` 来问，**不用样例书**，两个理由：
 *
 *  1. 样例书那八章写的号和排第几正好一一对应，拿它做不出「写的号和位置对不上」这
 *     一问——而那正是这条规则唯一说得清的地方。号写对了的时候，两种算法答案一样。
 *  2. 样例书的章名要清掉「第X章」（另一单），这一族不跟着那次改动动。
 */
describe("章号归系统管 · 号看位置，名看整条标题", () => {
  /** 侧栏结构树里某一章那一行。整行是一颗按钮，取法同文件上头的 `chapterNumber`。 */
  function chapterRow(title: string) {
    const structure = screen.getAllByRole("complementary")[0];
    const row = within(structure).getByText(title).closest("button");
    if (row === null) throw new Error(`章名「${title}」不在一颗按钮里`);
    return row;
  }

  /** 抬头那一块，连里面那颗可点的标题。 */
  function headerTitle(name: string) {
    const h1 = screen.getByRole("heading", { level: 1 });
    const header = h1.closest("header");
    if (header === null) throw new Error("h1 不在抬头里");
    return within(header).getByRole("button", { name });
  }

  /** 改名那一发。同上头那一族：章自己那条地址 + `PATCH`。 */
  function patches() {
    return vi
      .mocked(globalThis.fetch)
      .mock.calls.map(([input, init]) => ({
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        body: init?.body === undefined ? undefined : withoutBase(JSON.parse(String(init.body))),
      }))
      .filter(
        (sent) =>
          sent.method === "PATCH" && /\/api\/chapters\/[^/?]+$/.test(sent.url),
      );
  }

  function openWith(scene: Work) {
    render(
      <SessionProvider work={scene} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
  }

  /**
   * 张冠李戴：卷一第二章的名字里写着「第九章」。
   *
   * 这不是编出来吓人的——作者插一章、删一章之后，后面每一章标题里写着的号就全错
   * 位了，而没有人会回头一条条改。
   */
  const misnumbered: Work = {
    ...work,
    chapters: work.chapters.map((chapter) =>
      chapter.id === "c2" ? { ...chapter, title: "第九章 张冠李戴" } : chapter,
    ),
  };

  it("号印的是它排第几，不是章名里写着的那个", () => {
    openWith(misnumbered);

    // 它在卷一里排第二、全书也排第二，所以是 2。章名里那个「九」不参与。
    expect(chapterRow("第九章 张冠李戴").children[1].textContent).toBe("2");
  });

  it("名字印的是整条标题，一个字都不剥", () => {
    openWith(misnumbered);

    const row = chapterRow("第九章 张冠李戴");
    // 一行四格：记号、号、名字（连纲目预览）、字数。名字那一格的头一个孩子是章名。
    expect(row.children[2].children[0].textContent).toBe("第九章 张冠李戴");
    // 反着再问一遍：屏幕上不该另外冒出一个剥过号的「张冠李戴」。剥是写入那一头的
    // 事（`normalizeChapterTitle`），显示这一头照标题原样印。
    const structure = screen.getAllByRole("complementary")[0];
    expect(within(structure).queryByText("张冠李戴")).toBeNull();
  });

  /**
   * 号那一格的宽度。判据是作者报的那句「对不齐啊」：**一位数的行和两位数的行，章
   * 名的左边缘必须重合**。
   *
   * jsdom 不跑 Tailwind，`getBoundingClientRect()` 恒为 0——几何在这一层只能钉在
   * class 串上。真正看得见的那一半（页面上量出来齐不齐）不在这个文件里。
   */
  it("号那一格留够两位数的宽再右对齐，而且是最小宽度不是固定宽度", () => {
    openWith(misnumbered);

    const cell = chapterRow("第九章 张冠李戴").children[1];
    const className = cell.className;
    // 宽度是 `2ch + 0.16em`：`tracking-[0.08em]` 在每个数字后面都补一格，两位数占的
    // 是 2×(1ch + 0.08em)，只留 `2ch` 还差那两格字距，一位数的行仍旧窄一点点。
    expect(className).toContain("min-w-[calc(2ch+0.16em)]");
    expect(className).toContain("text-right");
    // `tabular-nums` 是上面那笔账的前提（每个数字等宽），别顺手删。
    expect(className).toContain("tabular-nums");
    // **最小**宽度：写到第 100 章那一格要能自己撑开，撑开之后整列一起右移，还是齐
    // 的。写成固定宽度的话三位数会挤出去。
    expect(className).not.toMatch(/(^|\s)w-\[/);
  });

  /**
   * 第一章的标题里自己带着号。光标缺省落在第一章，也就是这一章。
   *
   * 号写成「第1章」——**和系统给它排的号一模一样**，不是随便挑的：底下「作者把号删
   * 掉」那一条守卫全靠这个巧合才咬得住变异，理由写在那一条的注释里。
   * ~~原来写的是「第三章 入司」（作者编的号和排位对不上）~~：那个形态下拼回号得到
   * 「第1章 入司」≠「第三章 入司」，闸门放行，变异照样绿。作者编错号这件事另有
   * 「号印的是它排第几」那一条在守（`c2` 的名字里写着「第九章」）。
   */
  const numberedFirst: Work = {
    ...work,
    chapters: work.chapters.map((chapter) =>
      chapter.id === "c1" ? { ...chapter, title: "第1章 入司" } : chapter,
    ),
  };

  /**
   * **改名发出去的标题里没有号。**
   *
   * ~~2026-09-10 的裁决之前这里是反过来的：`confirmChapterTitle` 每次都把作者原来那
   * 截「第X章 」拼回框里的名字再写出去，还有一条测试钉着它。~~ 当时的理由是号不是
   * 字段、是写在 `chapter.title` 前面的一截约定，只写名字回去等于把作者自己编的号顺
   * 手删掉。裁决把这个前提整个换掉了：号归系统管，「把那一截拼回去」正是现在要禁的
   * 事。
   */
  it("改名发出去的是框里那个名字，不再把原来那截号拼回去", async () => {
    openWith(numberedFirst);

    fireEvent.click(headerTitle("第1章 入司"));
    const field = screen.getByRole("textbox", { name: "章标题" });
    fireEvent.change(field, { target: { value: "青绫纸" } });
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0].url).toBe("/api/chapters/c1");
    expect(patches()[0].body).toEqual({ title: "青绫纸" });
  });

  /**
   * 上面那一条**咬不住**「把号拼回去」这个变异，这一条才咬得住——两条一起看才读得懂
   * 为什么要写两遍。
   *
   * 把号拼回去之后，写出去的是「第1章 青绫纸」，而 `renameChapter` 那头
   * `normalizeChapterTitle` 又会把它剥成「青绫纸」：同一件事有两道闸，只拆掉外面那
   * 道，发出去的东西一个字都不差。两道闸都是要的（一道管显示、一道管入库），但守卫
   * 得挑一个两者答案不同的场面来问。
   *
   * 这就是那个场面：**作者自己把号从标题里删掉**。名字剩「入司」，拼回号之后又变回
   * 「第1章 入司」——和原标题一模一样，于是被 `next === chapter.title` 当成「没改
   * 过」整个丢掉，一个请求都不发。作者删了号，屏幕上却什么都没发生。
   *
   * 这一条**吃样例的号**：`numberedFirst` 里那个「第1章」必须和系统给 `c1` 排的号
   * 对得上，拼回去才会撞上原标题。样例里写别的号（比如「第三章」）的话，拼回去得到
   * 的是「第1章 入司」，和原标题不一样，闸门放行，这一条就跟上面那条一样咬不住了。
   */
  it("作者把号从标题里删掉，这一改要真的落下去，不能被当成没改过", async () => {
    openWith(numberedFirst);

    fireEvent.click(headerTitle("第1章 入司"));
    const field = screen.getByRole("textbox", { name: "章标题" });
    fireEvent.change(field, { target: { value: "入司" } });
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0].body).toEqual({ title: "入司" });
  });

  /**
   * 另一头：作者自己在框里敲了「第五章 青绫纸」。
   *
   * 剥这一下**在前端也要做一遍**，不能只靠后端：改名是乐观更新，本地 state 先改、
   * 再走合并器发 `PATCH`。只有后端剥的话，作者会先看见自己敲的那条带号的标题，过一
   * 会儿才被回包改回去，屏幕上闪一下。
   */
  it("作者自己在框里写了号，发出去之前剥掉", async () => {
    openWith(numberedFirst);

    fireEvent.click(headerTitle("第1章 入司"));
    const field = screen.getByRole("textbox", { name: "章标题" });
    fireEvent.change(field, { target: { value: "第五章 青绫纸" } });
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0].body).toEqual({ title: "青绫纸" });
  });
});

/**
 * 底栏引用条（作者 2026-09-12）：
 *
 * > 「取消正文中点击、或选择文本时的小圆点按钮和弹出对话框。取而代之地，职能移交给下方的输入框：
 * > 当用户点击文本位置、或选择文本后，下方输入框上方应有小引用部分显示已经引用的文本段落……引用
 * > 区域右侧可以有 x 关闭，点击关闭后，下方引用区域不显示、同时与上方文本选区取消。而点击下方引用
 * > 区域时，会scroll到文本选区部分。」
 *
 * **一把尺**（调度端）：引用条上印的字 = 这一轮送给 AI 的那段引用，一字不差。所以凡是问「印了
 * 什么」的，都接着问「送了什么」——观察点是真的出到线上的那一次 `POST /agent/chat` 的
 * `forwardedProps.contextText`（`sentContextText`），不是面板。
 *
 * 断言写成 `选区：<印的字>\n`：带着前缀和换行，送出去的比印的多一截或少一截都当场红——光
 * `toContain(印的字)` 的话，送一整段、印其中几个字也是绿的。
 */
describe("底栏引用条：印的就是这一轮送出去的那一段", () => {
  afterEach(restoreScrollProbe);

  const composer = () => screen.findByRole("textbox", { name: "对这一章说点什么" });
  const manuscript = () => screen.getByRole("textbox", { name: "章节正文" });
  const quoteBar = () => screen.queryByRole("group", { name: "引用" });

  /** 引用条上印的那段字，去掉两头那对引号。没有引用条就当场抛。 */
  function quoteOnBar(): string {
    const bar = quoteBar();
    if (bar === null) throw new Error("输入框上方没有引用条");
    const printed = bar.querySelector("[data-quote-text]")?.textContent ?? "";
    if (!printed.startsWith("“") || !printed.endsWith("”")) {
      throw new Error(`引用条上印的不是一对引号括起来的字：${printed}`);
    }
    return printed.slice(1, -1);
  }

  /** 在正文里选中 `[from, to)`（相等就是一个光标），并让界面知道——走作者抬起鼠标那一条路。 */
  function selectInManuscript(from: number, to: number) {
    const editor = manuscript();
    const range = selectManuscriptRange(editor, from, to);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.mouseUp(editor);
  }

  it("什么都没选：输入框上方没有引用条，这一轮也不送「选区：」", async () => {
    const calls = openWriteWithAgent();
    await composer();

    expect(quoteBar()).toBeNull();
    expect(await sentContextText(calls)).not.toContain("选区：");
  });

  it("选中一段（跨过一个空行）：印的就是那段字，送出去的是同一段，一字不差", async () => {
    const calls = openWriteWithAgent();
    await composer();
    const text = seedChapterText("c3");
    const from = text.indexOf("同样的一批");
    const to = text.indexOf("值夜的伍长");
    const selected = text.slice(from, to);
    // 前提：这一段跨过一个空行。从前那张卡是压了空白再印的（`replace(/\s+/g, " ")`），
    // 这种写法印出来的和送出去的对不上——这一条要的正是能把它抓出来的那种选区。
    expect(selected).toContain("\n\n");

    selectInManuscript(from, to);

    expect(quoteOnBar()).toBe(selected);
    expect(await sentContextText(calls)).toContain(`选区：${quoteOnBar()}\n`);
    // 撤掉的那两样：正文上不弹卡，也没有 ✦（藏着的也算）。
    expect(screen.queryByLabelText("焦点协作")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /打开协作|选区协作/, hidden: true }),
    ).toBeNull();
  });

  /*
   * 作者 2026-09-20：「现在只要点击文本框，底栏就会显示从该章第一个字开始的引用。引用应该
   * 只有选择某个选区的时候才显示。普通点击不应显示引用部分。」
   *
   * **分成两条，合成一条就守不住。** 上面那把尺（「印的 = 送的」）只在**有**引用的时候
   * 问得出话；「不该有」这一侧得两头各问一次，否则「界面上藏起来、请求体里照旧带着」——
   * 作者看不见、AI 照样收到一整章——会从这一族里整个漏出去。所以：
   *
   * - 下面第一条只问屏幕（引用条在不在）；
   * - 第二条只问出到线上的那一次 `POST /agent/chat`（`选区：` 那一行在不在）。
   *
   * 锚点特意挑了 `铜铃声`：它**不在第一段**。撤回成「光标所在那一段」的话，印出来的是含
   * 它的那一段（`paragraphWith`），两条都会红——不会因为恰好空串而蒙混过去。
   */
  it("只点一个位置：输入框上方没有引用条", async () => {
    openWriteWithAgent();
    await composer();
    const caret = seedChapterText("c3").indexOf("铜铃声");
    // 正向对照：同一个位置选中三个字，引用条是**挂得出来**的——所以下面那个 null 说的是
    // 「折叠光标没有引用」，不是「这个夹具上引用条根本画不出来」。
    selectInManuscript(caret, caret + 3);
    expect(quoteOnBar()).toBe(seedChapterText("c3").slice(caret, caret + 3));

    selectInManuscript(caret, caret);

    expect(quoteBar()).toBeNull();
  });

  it("只点一个位置：这一轮不送「选区：」", async () => {
    const calls = openWriteWithAgent();
    await composer();
    const text = seedChapterText("c3");
    const caret = text.indexOf("铜铃声");

    selectInManuscript(caret, caret);

    const sent = await sentContextText(calls);
    expect(sent).not.toContain("选区：");
    // 「当前选区」那一格**照旧在清单上**（它印的是光标落在哪一章哪一拍，抬头
    // 【正在写的位置】）——空掉的只有 `选区：` 那一行。断言写死这一点，免得下一个人靠
    // 「整格删掉」去满足上面那句 `not`：那样 AI 会连「作者此刻在哪一章」都不知道。
    expect(sent).toContain("【正在写的位置】");
    // 另一头：真的选中一段，两样都回来。不写这一句的话，「`quotedText` 永远返回空串」
    // 也是绿的。
    const from = text.indexOf("铜铃声");
    const to = from + 3;
    selectInManuscript(from, to);
    expect(await sentContextText(calls)).toContain(`选区：${text.slice(from, to)}\n`);
  });

  it("×：引用条收起，正文里的选区一起取消", async () => {
    stubChangeList([]);
    const session = openWriteWithSession();
    await composer();
    const text = seedChapterText("c3");
    const from = text.indexOf("青绫纸封");
    const to = from + 3;
    selectInManuscript(from, to);
    // 正向对照：× 之前引用条在、正文里真的选着这三个字。
    expect(quoteOnBar()).toBe(text.slice(from, to));
    expect(window.getSelection()?.rangeCount).toBe(1);

    fireEvent.click(within(quoteBar() as HTMLElement).getByRole("button", { name: "取消引用" }));

    expect(quoteBar()).toBeNull();
    expect(session().selection).toBeNull();
    expect(window.getSelection()?.rangeCount ?? 0).toBe(0);
  });

  it("点引用条：正文滚到那一处，选区和光标都不动", async () => {
    stubChangeList([]);
    const session = openWriteWithSession();
    await composer();
    const text = seedChapterText("c3");
    const from = text.indexOf("可火光");
    const to = from + 3;
    selectInManuscript(from, to);
    const before = session().selection;
    expect(before).toMatchObject({ from, to });

    // 作者的手去了输入框：真浏览器里原生选区这时就离开了正文。正文那一层只认落在正文里的
    // 选区，不报，会话上那一份不动——引用条还在，这正是作者要点它滚回去的时候。
    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(quoteOnBar()).toBe(text.slice(from, to));

    // 被引用的那一处在视野外面：量出来它的上下沿都在滚动框底边以下。jsdom 没有排版，
    // 这个量法和 `manuscript.test.tsx` 的 `withCaretGeometry` 同一个办法。
    const scroller = manuscript().closest(".overflow-y-auto");
    const probe = recordScrolls();
    const proto = Range.prototype as unknown as { getBoundingClientRect: () => DOMRect };
    const held = proto.getBoundingClientRect;
    proto.getBoundingClientRect = () => new DOMRect(0, 900, 40, 30);
    try {
      fireEvent.click(
        within(quoteBar() as HTMLElement).getByRole("button", {
          name: `“${text.slice(from, to)}”`,
        }),
      );
    } finally {
      proto.getBoundingClientRect = held;
    }

    // 写过 `scrollTop` 的只有正文那一个滚动框。
    expect(probe.written).toEqual([scroller]);
    // 选中的还是那三个字，会话上那一份一个字段都没变。
    expect(window.getSelection()?.toString()).toBe(text.slice(from, to));
    expect(session().selection).toEqual(before);
  });

  /**
   * 「点引用条」是一次性请求：会话上那一号在作者走开之后还在，而创作页那一屏是随换页卸掉重挂的。
   * 重挂时要是从零号数起，就会把作者早先那一下再做一遍——正文重挂那一刻本来什么都没选（见「跨过
   * 换页还在『正在参考』里」最后两句），回放一次就又替他选上了一段、还可能滚一下。
   */
  it("走开再回来：早先点过的那一下引用条不会在正文重挂时再做一遍", async () => {
    stubChangeList([]);
    openWriteWithSession();
    await composer();
    const text = seedChapterText("c3");
    const from = text.indexOf("可火光");
    const to = from + 3;
    selectInManuscript(from, to);
    fireEvent.click(
      within(quoteBar() as HTMLElement).getByRole("button", { name: `“${text.slice(from, to)}”` }),
    );
    /*
      ~~回来时一个都没选（`rangeCount` 是 0）~~：作者 11-15 批的标签页（单子 order-tabs 第 1 节「正文里光标的位置……切走再切回来原样」）起正文标签
      记着自己最后那一下光标 / 选区（`write:caret`），回来时摆回去——回来以后**有**选区。问的还是同一件事：摆回来的是作者**最后**那一下（点完引用条
      又另选的两个字），不是早先那一下引用条再做一遍。
    */
    const later = text.indexOf("浆色");
    selectInManuscript(later, later + 2);

    goToSurface("故事计划");
    // 回来：图标栏「正文」开着就切到最近用过的那一份（原来那个正文标签，光标还在；作者 11-21，单子 order-copies-active「补」）。~~作者 11-20 起点了新开一个、改点标签栏那一个~~。
    goToSurface("创作");
    enterLiveThread();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(window.getSelection()?.toString()).toBe(text.slice(later, later + 2));
  });

  it("发出去之后引用条还在，印的还是那一段", async () => {
    const calls = openWriteWithAgent();
    await composer();
    const text = seedChapterText("c3");
    const from = text.indexOf("浆色");
    selectInManuscript(from, from + 2);
    const printed = quoteOnBar();

    await sentContextText(calls);

    expect(quoteOnBar()).toBe(printed);
  });

  /**
   * 引用条和请求体要是各算各的，最先分家的地方就是「正在写的这一份」和「载入时那一份」：
   * 作者改了字、还没存，两边各拿一份稿子去算，印的和送的就是两段字。所以这一条先改稿、
   * 再选中**只在改后那一份里存在**的几个字，两头都得是它。
   *
   * ~~从前这一条落的是光标（「光标那一段按正在写的这一份算」）~~：那时候光标那一支要拿
   * `chapterText` 现切一段，草稿和旧稿的分家才有处可发生。2026-09-20 那一支撤掉之后，引用
   * 直接取 `selection.text`（作者在 DOM 上选中的那几个字，天然就是改后的），这条缝也就
   * 没了。用例留着不是留一句废话——它钉的是「别再从别处取一份稿子来重算」。
   */
  it("改过的稿子：选中的那几个字，印的和送的都是改后的", async () => {
    const calls = openWriteWithAgent();
    await composer();
    const editor = manuscript();
    const edited = seedChapterText("c3").replace("铜铃声", "铜铃声，一声比一声近");
    editor.textContent = edited;
    fireEvent.input(editor);
    const from = edited.indexOf("一声比一声近");
    const to = from + "一声比一声近".length;
    // 前提：这几个字在载入时那一份稿子里根本不存在——拿旧稿去算的话连位置都对不上。
    expect(seedChapterText("c3")).not.toContain("一声比一声近");

    selectInManuscript(from, to);

    expect(quoteOnBar()).toBe("一声比一声近");
    expect(await sentContextText(calls)).toContain(`选区：一声比一声近\n`);
  });

  /**
   * 调度端第 9 条读法是「故事计划页 / 世界观页没有正文 → 没有引用条」。**量出来这一句和第 5 条
   * （一字不差）撞了**：选区跨页还在，那两页照样把它当「当前选区」送出去（上面「跨过换页还在
   * 『正在参考』里」那一条钉着）。那两页不挂引用条，就是屏幕上没有、请求体里有——正是第 5 条要
   * 抓的那种不一致。所以照量的做：挂，送的也是它；只是那两页没有正文可滚，引用那一格不是按钮。
   */
  it("故事计划页：引用条照样挂、送的也是它，只是不能点着滚", async () => {
    const calls = openWriteWithAgent();
    await composer();
    const text = seedChapterText("c3");
    const from = text.indexOf("北衙内库");
    const to = from + 4;
    selectInManuscript(from, to);

    goToSurface("故事计划");
    await composer();

    expect(quoteOnBar()).toBe(text.slice(from, to));
    expect(within(quoteBar() as HTMLElement).queryByRole("button", { name: /^“/ })).toBeNull();
    expect(
      within(quoteBar() as HTMLElement).getByRole("button", { name: "取消引用" }),
    ).toBeInTheDocument();
    expect(await sentContextText(calls)).toContain(`选区：${text.slice(from, to)}\n`);

    // × 在这一页也管用：正文不在屏幕上，清的是会话上那一份。
    fireEvent.click(within(quoteBar() as HTMLElement).getByRole("button", { name: "取消引用" }));
    expect(quoteBar()).toBeNull();
  });
});

/**
 * 「上下文」（B9-2）——**作者 11-14（单子 order-collab-layout-abcf · B）起默认收成输入框上面一排标签**（`ContextChips`），点「共 N 项 ›」
 * 摊开那张卡（就是原来「正在参考」那一格，`NextRoundCard`），卡抬头「收起上下文」或再点「共 N 项」收回。
 *
 * ~~默认折叠、折叠态按系列出摘要（作者 09-16 第 4 条）；表题深一档（09-18）；名字列全（09-17）；列表型一条一行、「选区邻近」画原文（09-30）~~——
 * 那几条守的是收起态那几行，收成标签以后那几行没有了，判据跟着拿掉（去向写在 `ContextChips` 头上）。还成立的几条照旧：钉在抬头下面不随
 * 对话滚、最高一半、点了滚到那一段、变了的打圆点、N 的算法。
 */
describe("「上下文」：输入框上面一排标签 + 摊开的那张卡（作者 11-14 · B）", () => {
  const chipRow = () => {
    const found = document.querySelector<HTMLElement>("[data-context-chips]");
    if (found === null) throw new Error("输入框上面没有那一排标签");
    return found;
  };
  const totalChip = () => within(chipRow()).getByRole("button", { name: /^上下文 · 共 \d+ 项$/ });
  const total = () => {
    const match = /共 (\d+) 项/.exec(totalChip().textContent ?? "");
    if (match === null) throw new Error(`「共 N 项」那一枚写的是：${totalChip().textContent}`);
    return Number(match[1]);
  };
  /** 带数的那几枚（本章、各段、技能）上的数加起来。 */
  const chipSum = () =>
    [...chipRow().querySelectorAll<HTMLElement>("[data-context-count]")].reduce((sum, chip) => sum + Number(chip.dataset.contextCount), 0);
  const chip = (id: string) => chipRow().querySelector<HTMLElement>(`[data-context-chip="${id}"]`);
  const card = () => screen.getByRole("dialog", { name: "上下文" });
  const queryCard = () => screen.queryByRole("dialog", { name: "上下文" });
  /** 卡抬头「上下文 · N 项」的 N。 */
  const cardCount = () => {
    const match = /^上下文 · (\d+) 项/.exec(card().textContent ?? "");
    if (match === null) throw new Error(`卡抬头不是「上下文 · N 项」：${card().textContent?.slice(0, 40)}`);
    return Number(match[1]);
  };

  it("默认收着：输入框上面一行、弹窗不在；点「共 N 项」开弹窗（原来「正在参考」那一格），再点关上；弹窗右上角「关闭」也关上", () => {
    openWrite();
    expect(totalChip()).toHaveAttribute("aria-expanded", "false");
    expect(total()).toBeGreaterThan(0);
    expect(queryCard()).toBeNull();
    expect(screen.queryByText("基于当前选区自动计算")).toBeNull();
    // 标签那一排在输入框那颗白胶囊里、框上面。
    const box = screen.getByRole("textbox", { name: "对这一章说点什么" });
    expect(box.closest("div.group")).toContainElement(chipRow());
    expect(chipRow().compareDocumentPosition(box) & 4).toBeTruthy();

    fireEvent.click(totalChip());
    expect(totalChip()).toHaveAttribute("aria-expanded", "true");
    expect(within(card()).getByText("基于当前选区自动计算")).toBeInTheDocument();
    expect(within(card()).getByRole("region", { name: "关联正文" })).toBeInTheDocument();
    // ~~收起那一颗朝上（作者 2026-09-17「收回改成向上的箭头」）~~——第二期 2d：摊开卡换成弹窗（单子 5.2），右上角一颗「关闭」（×）。
    expect(within(card()).getByRole("button", { name: "关闭上下文" })).toBeInTheDocument();

    fireEvent.click(totalChip());
    expect(queryCard()).toBeNull();
    expect(totalChip()).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(totalChip());
    fireEvent.click(within(card()).getByRole("button", { name: "关闭上下文" }));
    expect(queryCard()).toBeNull();
  });

  it("标签上的数从同一张清单数：各枚加起来 = 共 N 项 = 卡抬头 N；「本章」算 1，「此刻」不带数；创作页没有页面那一枚", () => {
    openWrite();
    expect(chip("focus"), "创作页多了一枚页面那一枚").toBeNull();
    // 「本章 章名」：开页停在哪一章就是哪一章（章名不带「第 N 章」）。
    expect(chip("selection")?.textContent).toMatch(/^本章[^第\s]\S*$/);
    expect(chip("selection")?.dataset.contextCount).toBe("1");
    expect(chip("selection"), "创作页第一枚不是「本章」").toBe(chipRow().querySelector("[data-context-chip]"));
    // 「◷ 时间点」（单子 5.2 原型那一行「◷ 入司夜」）：「此刻」两个字读屏才念（看得见的是钟）。
    // 钟是画的（`clock`，UIPOLISH 2）：字里不再有「◷」，那颗图在。
    expect(chip("now")?.textContent).toMatch(/^此刻\S+$/);
    expect(chip("now")?.querySelector('[data-icon="clock"]')).not.toBeNull();
    expect(chip("now")?.dataset.contextCount).toBeUndefined();
    // 「当前选区」不另出一枚：它就是「本章」那一枚。
    expect(chipRow().textContent).not.toContain("当前选区");

    expect(chipSum()).toBe(total());
    openNextRound();
    expect(cardCount()).toBe(total());
    // 各段一枚、名字照段名：样书第 1 章至少有「关联设定与关系」那一段。
    expect(chip("setting")?.textContent).toMatch(/^关联设定与关系\d+$/);
  });

  it("勾掉一行：那一段那一枚和「共 N 项」当场少一，加起来照旧相等；摊开着换一章，卡不收回去", () => {
    openWrite();
    openNextRound();
    const before = total();
    const settingBefore = Number(chip("setting")?.dataset.contextCount);
    const row = card().querySelector<HTMLElement>('[data-context-section="setting"] [data-context-entry]');
    if (row === null) throw new Error("「关联设定与关系」那一段一行都没有");
    const box = within(row).getAllByRole("checkbox").find((item) => (item as HTMLInputElement).checked && !(item as HTMLInputElement).disabled);
    if (box === undefined) throw new Error("那一行没有勾着、勾得动的框");
    fireEvent.click(box);
    expect(total()).toBe(before - 1);
    expect(cardCount()).toBe(before - 1);
    expect(Number(chip("setting")?.dataset.contextCount ?? 0)).toBe(settingBefore - 1);
    expect(chipSum()).toBe(total());

    goToChapter("青绫纸");
    expect(queryCard()).not.toBeNull();
    expect(totalChip()).toHaveAttribute("aria-expanded", "true");
  });

  it("加一张卡、删一张卡：标签数跟着变，加起来照旧 = 共 N 项", () => {
    const session = openWriteWithSession();
    const before = total();
    const settingBefore = Number(chip("setting")?.dataset.contextCount);

    // 加：新建一张卡（书里多了一张，它此刻在场，「此刻在场」那一段自己就会多一条），再手动加进上下文（「＋ 添加设定」走的就是这一句）。
    let id = "";
    act(() => {
      id = session().insertConcept({ title: "灯笼匠" });
    });
    expect(chipSum()).toBe(total());
    const created = total();
    expect(created).toBeGreaterThanOrEqual(before);
    act(() => {
      session().addContextEntry({ id: `card:${id}`, section: "setting" });
    });
    expect(total()).toBe(created + 1);
    expect(Number(chip("setting")?.dataset.contextCount)).toBe(settingBefore + 1);
    expect(chipSum()).toBe(total());

    // 删：书里删掉刚加进去的那一张，它那一行跟着发不出去了（~~删自动带上的北衙~~：那一段最多列 5 张，删一张别的补上来，数不动）。
    act(() => {
      session().deleteConcept(id);
    });
    expect(total()).toBeLessThan(created + 1);
    expect(Number(chip("setting")?.dataset.contextCount)).toBe(settingBefore);
    expect(chipSum()).toBe(total());
  });

  /*
    ~~「摊开的卡钉在抬头下面、不随对话滚」「摊开的卡装在自己那一格里：最高占协作这一格的一半」~~——第二期 2d（作者 11-15，单子 order-tabs 5.2「完全拿掉协作栏上半截的……
    「上下文」卡那两个容器」「原来「共 N 项」点开的那张摊开卡不要了，换成这个弹窗」）。换成下面这一条：弹窗盖在整页上（不在协作栏里、不在对话那一片里），有遮罩，
    限高、清单在里面自己滚。
  */
  it("上下文是盖在整页上的弹窗：不在协作栏里，有遮罩；限高，清单在弹窗里自己滚；「此刻」在最上面", () => {
    stubChangeList([]);
    openWrite();
    openNextRound();
    expect(card()).toHaveAttribute("aria-modal", "true");
    expect(document.querySelector('[data-collab-host="pane"]')).not.toContainElement(card());
    expect(card().closest("[data-context-dialog-backdrop]")).not.toBeNull();
    expect(card().className).toContain("max-h-");
    const body = card().querySelector<HTMLElement>('[data-collab-scroll="context"]');
    if (body === null) throw new Error("弹窗里那一片可滚的不在");
    expect(body.className).toContain("overflow-y-auto");
    expect(body).toContainElement(card().querySelector<HTMLElement>('[data-context-section="text"]'));
    const now = card().querySelector<HTMLElement>("[data-context-now]");
    if (now === null) throw new Error("「此刻」那一行不在");
    expect(now.compareDocumentPosition(body) & 4).toBeTruthy();
  });

  it("点哪一枚标签：摊开，并且滚到那一段（滚的只有卡自己那一格，对话那一片不动）", () => {
    stubChangeList([]);
    openWrite();
    const target = chip("setting");
    if (target === null) throw new Error("没有「关联设定与关系」那一枚");
    const talk = document.querySelector<HTMLElement>('[data-collab-scroll="live"]');
    if (talk === null) throw new Error("对话那一片不在");
    talk.scrollTop = 123;

    /*
      jsdom 不排版：装两个数——卡那一格顶 100、原本滚到 500；目标那一段顶 700（摊开之后才挂上来，装在原型上）。落点按 `scrollRowIntoPane`：
      段顶 - 容器顶 + 原 scrollTop - 10。容器是卡自己那一格（`[data-collab-scroll="context"]`），摊开那一下才挂上，所以也装在原型上。
    */
    let scrollTop = 500;
    // `scrollTop` 长在 `Element.prototype` 上：在 `HTMLElement.prototype` 上盖一层，用完删掉那一层就回到原样。
    const scrollTopOf = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
    const rect = HTMLElement.prototype.getBoundingClientRect;
    Object.defineProperty(HTMLElement.prototype, "scrollTop", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.collabScroll === "context" ? scrollTop : scrollTopOf.get!.call(this);
      },
      set(this: HTMLElement, value: number) {
        if (this.dataset.collabScroll === "context") scrollTop = value;
        else scrollTopOf.set!.call(this, value);
      },
    });
    HTMLElement.prototype.getBoundingClientRect = function getRect(this: HTMLElement) {
      if (this.dataset.collabScroll === "context") return { top: 100 } as DOMRect;
      if (this.dataset.contextSection === "setting") return { top: 700 } as DOMRect;
      return rect.call(this);
    };
    try {
      fireEvent.click(target);
      expect(queryCard()).not.toBeNull();
      expect(scrollTop).toBe(700 - 100 + 500 - LANDING_MARGIN);
      expect(talk.scrollTop).toBe(123);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTop");
    }
  });

  it("和上一轮比变了：那一段那一枚标签上一个小圆点（原来名字后面那一颗）；判不出基准一个都没有", () => {
    stubChangeList([]);
    const session = openWriteWithSession();
    const marks = () => chipRow().querySelectorAll("[data-context-changed-mark]");

    // 没有基准（本章第一轮、或刚重开）：一个圆点都没有。**不许把整张清单当成「全是新增」。**
    expect(marks()).toHaveLength(0);

    const chapterId = session().chapterId;
    if (chapterId === null) throw new Error("创作页没有停在某一章上");
    /*
      ~~钉一条 `t-b9-2`（`session().pinThread`）~~：标签页里手上那一条是这个协作标签那一份协作格自己的（每个协作标签一份，单子 order-dual-run），外面改会话上那一格
      不换它手上那一条——用它手上那一条（live 那一份写回会话的那一枚）。
    */
    const threadId = session().threadPin?.threadId ?? session().draftThread?.threadId;
    if (threadId === undefined) throw new Error("协作格手上没有一条对话");
    // 植一份「上一轮真的发出去的那一份」：里面一条现在的条目都没有，所以现在这些全算新增——带数的每一枚都有圆点。
    act(() => {
      session().noteContextSent(threadId, chapterId, { "no-such-entry": "从前的样子" });
    });
    const counted = chipRow().querySelectorAll("[data-context-count]");
    expect(counted.length).toBeGreaterThan(0);
    expect(marks()).toHaveLength(counted.length);
    for (const mark of marks()) expect(mark.closest("[data-context-count]")).not.toBeNull();

    // 基准是别的章的那一轮：不算数（作者：「且都为本章」）。
    act(() => {
      session().noteContextSent(threadId, "别的章", { "no-such-entry": "从前的样子" });
    });
    expect(marks()).toHaveLength(0);
  });

  it("旧名字「下一轮会带上」不再出现在屏幕上", () => {
    stubChangeList([]);
    openWrite();
    openNextRound();
    expect(screen.queryByRole("region", { name: "下一轮会带上" })).toBeNull();
    expect(screen.queryByText(/下一轮会带上/)).toBeNull();
  });

  it("N 的算法：勾着、而且此刻用得上的才算（原来「正在参考」角标那一个）", () => {
    // 界面上今天造不出「勾着但此刻用不上」的一行（`ContextEntry.available` 头上：今天没有一条是 false），所以直接问算法。
    const entry = (included: boolean, available: boolean) => ({ included, available });
    const list = {
      sections: [
        { entries: [entry(true, true), entry(true, false), entry(false, true)] },
        { entries: [entry(true, true)] },
      ],
    } as unknown as Parameters<typeof sendableCount>[0];
    expect(sendableCount(list)).toBe(2);
  });

  it("标签那一排每一段一枚：顺序照送出顺序，空的那一系不列，数的是发得出去的那些", () => {
    const entry = (id: string, included = true, available = true) =>
      ({ id, title: id, included, available }) as unknown as ContextEntry;
    const list = {
      // 故意把「关联设定与关系」摆在「计划」前面：要照 `contextSections` 的送出顺序排，不照这份清单里碰巧的次序。
      sections: [
        { id: "setting", entries: [entry("k1")] },
        { id: "plan", entries: [entry("p1"), entry("p2", false), entry("p3", true, false)] },
        { id: "material", entries: [] },
      ],
    } as unknown as Parameters<typeof sectionSummaries>[0];

    expect(sectionSummaries(list).map((one) => [one.title, one.entries.length])).toEqual([
      ["计划", 1],
      ["关联设定与关系", 1],
    ]);
  });

  it("变了的那几条：上一轮没有的是新增，同一条内容不同的是改动；判不出基准一条都不算", () => {
    const planEntry = (id: string, body: string) =>
      ({
        id,
        section: "plan",
        title: id,
        sendTitle: id,
        badge: "",
        included: true,
        available: true,
        // `renderEntry` 最后一句读的是它（`作者说明：…`）：少了这一格，签名那一步当场抛。
        note: "",
        detail: { kind: "plan", nodeId: id, body },
      }) as unknown as ContextEntry;
    const list = {
      focus: { chapterId: "c1", beatId: null },
      sections: [{ id: "plan", entries: [planEntry("p1", "甲"), planEntry("p2", "乙")] }],
    } as unknown as Parameters<typeof changedEntries>[0];

    const basis = entrySignatures(list);

    // 一模一样：一条都不算变化。
    expect(changedEntries(list, basis)).toEqual([]);
    // 上一轮一条都没有：两条都是新增。
    expect(changedEntries(list, {}).map((one) => one.id)).toEqual(["p1", "p2"]);
    // 上一轮没有 p2：只有它是新增。
    expect(changedEntries(list, { p1: basis.p1 }).map((one) => one.id)).toEqual(["p2"]);
    // p1 那一块和从前不一样：只有它算改动。
    expect(changedEntries(list, { ...basis, p1: "从前的样子" }).map((one) => one.id)).toEqual(["p1"]);
    // 判不出基准（重开、本章第一轮、跑到一半换了页）**不等于全是新增**。
    expect(changedEntries(list, null)).toEqual([]);
  });
});

/**
 * 侧栏章节行：**右边不留谁也用不上的空地**。
 *
 * 作者 2026-09-20：「这个章节条目右侧空出来一块，没有顶满，有问题啊，修出问题来了」。
 * 量出来的样子是：章名已经在出省略号（`scrollWidth` 182 / `clientWidth` 100），而字数
 * 右边还空着 34px——其中 24px 是 ↗ × 那一摞占的位，**而那两颗平时是看不见的**
 * （`opacity-0`，指到这一行才实）。
 *
 * 治法是把那一摞挪出流、叠在行上。**这里守的是「挪出去了」这件事**；「多出来的宽度真的
 * 给了章名」那一半 jsdom 量不出来（那边所有 rect 都是 0），在
 * `e2e/layout-spacing.spec.ts` 里实测。
 */
describe("侧栏章节行 · 右边不留死空间", () => {
  /**
   * 第一行**章**（不是卷）。认的是那一行上有没有「去故事计划改…的章纲」——卷那一行
   * 上写的是「卷纲」，一字之差正好把两者分开。左边那棵树今天没有可及名字，所以从按钮
   * 往上找，不从容器往下找。
   */
  function chapterRow(): HTMLElement {
    const jump = screen
      .getAllByRole("button", { name: /去故事计划改.*的章纲$/, hidden: true })[0];
    const row = jump.closest("[data-tree-row]");
    if (row === null || row === undefined) throw new Error("找不到章节行");
    return row.firstElementChild as HTMLElement;
  }

  it("↗ × 那一摞不占行里的位——它是叠上去的", () => {
    openWrite();
    const line = chapterRow();
    // jsdom 不支持 `:has()`，所以从那颗 ↗ 往上找它在行里的那一层。
    const jump = within(line).getAllByRole("button", {
      name: /去故事计划改.*的章纲$/,
      hidden: true,
    })[0];
    const stack = [...line.children].find((node) => node.contains(jump)) as
      | HTMLElement
      | undefined;
    expect(stack).toBeDefined();

    /*
     * **这是一条读类名的判据，照实说。** jsdom 不认样式表，`getComputedStyle` 问不出
     * `position`，所以只能问那个类在不在。真正量「行有没有顶满」的是 e2e 那一条；这一条
     * 的作用是：谁把它改回排在流里（`shrink-0` 占一格），这里当场红，不必等 e2e 跑完。
     */
    expect((stack as HTMLElement).className).toMatch(/\babsolute\b/);
    expect(line.className).toMatch(/\brelative\b/);
  });

  it("那颗按钮是行里唯一会长的东西", () => {
    openWrite();
    const line = chapterRow();
    const inFlow = [...line.children].filter(
      (node) => !(node as HTMLElement).className.includes("absolute"),
    ) as HTMLElement[];

    // 在流里的只剩那颗按钮（画着影子时还会多一句短话，这一屏没有影子）。
    expect(inFlow).toHaveLength(1);
    expect(inFlow[0].tagName).toBe("BUTTON");
    expect(inFlow[0].className).toMatch(/\bflex-1\b/);
  });

  it("指到这一行时，字数让位给 ↗ ×（两样叠在同一处，行宽不动）", () => {
    openWrite();
    const line = chapterRow();
    /*
     * 字数是那颗按钮里**最后**一格。不能按「内容是数字」去找：章号那一格也是数字，
     * 而且排在前面——2026-09-20 写这一条时先抓到的就是它。
     */
    const kids = [...(line.querySelector("button")?.children ?? [])] as HTMLElement[];
    const count = kids[kids.length - 1];
    expect(/^\d+$/.test(count.textContent ?? "")).toBe(true);

    /*
     * 同样是读类名（jsdom 不算 `:hover`）。钉的是**让位这件事本身**：两样东西叠在同一
     * 处，不让位的话悬停时两串字会叠在一起。`group-focus-within` 和 `group-hover` 要
     * 成对——Tab 走到 ↗ 上时那两颗也会显形。
     */
    expect(count.className).toMatch(/group-hover:opacity-0/);
    /*
     * **不许是 `group-focus-within`**（作者 2026-09-20：「章节选中但是没有hover的时候，
     * 希望右侧也照样显示字数」）。点一下章那一行，行里那颗主按钮就取得焦点，于是
     * `focus-within` 一直为真——那一章只要是选中的，字数就一直隐着。三态各自的实测在
     * `e2e/layout-spacing.spec.ts`「字数那一格：选中不让位，hover 才让位」。
     */
    expect(count.className).not.toMatch(/focus-within/);
  });
});

/**
 * 创作页左栏那两个打名字的框：「添加节奏」、节拍改名。输入法选字时那一下回车是在选词，不是提交（`ime.ts`）；不带选字标记的回车照常。
 * 章名框（`ChapterNameField`）那一条在 `Onboarding.test.tsx`（空包上建第一章那一格最好走到）。
 */
describe("创作页左栏 · 输入法选字时回车不提交", () => {
  const structure = () => screen.getAllByRole("complementary")[0];

  it.each(COMPOSING)("添加节拍（%s）：选字时回车不添，不带选字标记的回车添上", (_name, composing) => {
    openWrite();
    const field = within(structure()).getByRole("textbox", { name: "添加节拍" });
    fireEvent.change(field, { target: { value: "夜雨" } });

    fireEvent.keyDown(field, { key: "Enter", ...composing });
    expect(field).toHaveValue("夜雨");
    expect(within(structure()).queryByRole("button", { name: "更改节拍「夜雨」颜色" })).toBeNull();

    fireEvent.keyDown(field, { key: "Enter" });
    expect(field).toHaveValue("");
    expect(within(structure()).getByRole("button", { name: "更改节拍「夜雨」颜色" })).toBeInTheDocument();
  });

  it.each(COMPOSING)("节拍改名（%s）：选字时回车不落名，不带选字标记的回车落名", (_name, composing) => {
    openWrite();
    fireEvent.click(within(structure()).getByText("雨停"));
    const field = within(structure()).getByRole("textbox", { name: "节拍「雨停」名称" });
    fireEvent.change(field, { target: { value: "雨还没停" } });

    fireEvent.keyDown(field, { key: "Enter", ...composing });
    expect(within(structure()).getByRole("textbox", { name: "节拍「雨停」名称" })).toHaveValue("雨还没停");

    fireEvent.keyDown(field, { key: "Enter" });
    expect(within(structure()).queryByRole("textbox", { name: /^节拍「.*」名称$/ })).toBeNull();
    expect(within(structure()).getByRole("button", { name: "更改节拍「雨还没停」颜色" })).toBeInTheDocument();
  });
});

/**
 * 章节抬头右边第一行：这一章对应的故事线节点（作者 11-14 批，单子 order-collab-layout-abcf · C；11-15 改成三行里的第一行，单子 order-chapter-header-three-lines；
 * `ChapterPlanNodes`）。夹具第 1 章挂着主线 n1（整章）和北衙旧案 n8（只到节拍）。整行一颗按钮：写第一个 +「等 N 个」+ 下拉箭头，**点了出下拉**列全部
 * （~~点第一个直接跳~~，一个节点时也是先出下拉）；列里点一个跳到故事计划选中它；去掉对应正文马上少一个；一个都没有就不画。
 */
describe("章节抬头 · 这一章对应的故事线节点", () => {
  const box = () => document.querySelector<HTMLElement>("[data-chapter-plan-nodes]");
  const line = () => within(box()!).getByRole("button", { name: /^这一章对应的故事线节点：/ });
  const list = () => screen.queryByRole("dialog", { name: "这一章对应的故事线节点" });

  it("第 1 章：一行写第一个（主线 · 1 沈砚入巡夜司）+「等 2 个」，点了出下拉按线的先后列全部；时间点那一行在它下面", () => {
    openWrite();
    goToChapter("入司");
    expect(box()).not.toBeNull();
    expect(line()).toHaveAccessibleName("这一章对应的故事线节点：主线 · 1 沈砚入巡夜司 等 2 个");
    expect(line()).toHaveTextContent("主线 · 1 沈砚入巡夜司等 2 个");
    expect(line()).toHaveAttribute("aria-expanded", "false");
    // 时间点那一行紧挨在它下面（右边那一栏里下一个）。
    expect(box()!.nextElementSibling?.querySelector("[aria-label^='当前故事时间：']")).not.toBeNull();

    fireEvent.click(line());
    expect(line()).toHaveAttribute("aria-expanded", "true");
    // 认读屏名（↗ 那一枚 `aria-hidden`，在字里、不在名字里）。
    expect(within(list()!).getAllByRole("button").map((one) => one.getAttribute("data-chapter-plan-node"))).toEqual(["n1", "n8"]);
    expect(within(list()!).getByRole("button", { name: "主线 · 1 沈砚入巡夜司" })).toBeInTheDocument();
    expect(within(list()!).getByRole("button", { name: "北衙旧案 · 2 核心诡计 · 青绫辨伪" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(list()).toBeNull();
  });

  it("列里点一个：跳到故事计划、选中那个节点（同浮窗「在主界面打开」那一下）", () => {
    const session = openWriteWithSession();
    goToChapter("入司");
    fireEvent.click(line());
    fireEvent.click(within(list()!).getByRole("button", { name: "北衙旧案 · 2 核心诡计 · 青绫辨伪" }));
    expect([session().surface, session().lineId, session().nodeId]).toEqual(["plan", "l2", "n8"]);
  });

  it("只有一个节点时点那一行也是先出下拉、不直接跳（作者 11-15）；去掉一个对应正文马上少一个（没有「等」）；都去掉了这一行不画", () => {
    const session = openWriteWithSession();
    goToChapter("入司");
    expect(line()).toHaveTextContent("等 2 个");
    act(() => {
      session().removeTextRef("n8", "ref-n8-1");
    });
    expect(line()).toHaveAccessibleName("这一章对应的故事线节点：主线 · 1 沈砚入巡夜司");
    expect(line()).not.toHaveTextContent("等");
    fireEvent.click(line());
    expect(session().surface).toBe("write");
    expect(within(list()!).getAllByRole("button").map((one) => one.getAttribute("data-chapter-plan-node"))).toEqual(["n1"]);
    fireEvent.keyDown(document, { key: "Escape" });
    act(() => {
      session().removeTextRef("n1", "ref-n1-1");
    });
    expect(box()).toBeNull();
  });
});

/*
  章节抬头右边那三行（作者 11-15，单子 order-chapter-header-three-lines）：节点 / 时间点 / 本章总览，每一行一颗能 Tab 到的按钮、末尾一颗箭头；「● 自动保存」那一行删了。
  量位置、边框交给 e2e（`header-three-lines.spec.ts`）；这里认次序、谁在里面、重置那一颗在时间点前面。
*/
describe("章节抬头右边三行", () => {
  const meta = () => document.querySelector<HTMLElement>("[data-chapter-header-meta]")!;

  it("从上到下：节点那一行、时间点那一行、本章总览那一行，三颗都是按钮、末尾各一颗箭头；「自动保存」没有了", () => {
    openWrite();
    goToChapter("入司");
    const buttons = [...meta().children].map((child) =>
      child.matches("button") ? child : child.querySelector("[data-chapter-plan-more], [aria-label^='当前故事时间：']"),
    );
    expect(buttons.map((one) => one?.getAttribute("data-chapter-plan-more") !== null ? "nodes" : one?.hasAttribute("data-chapter-overview-open") ? "overview" : one?.getAttribute("aria-label")?.startsWith("当前故事时间：") ? "time" : "?")).toEqual([
      "nodes",
      "time",
      "overview",
    ]);
    for (const one of buttons) expect(one?.lastElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(screen.queryByText("自动保存")).toBeNull();
  });

  it("时间点改过（本轮）：「本轮」小签在那一行里，「重置为默认时点」跟在那一行后面、绝对定位不占位（作者 11-16，末尾还是那颗箭头）", () => {
    const session = openWriteWithSession();
    act(() => session().setTimeOverride("t1"));
    const time = screen.getByRole("button", { name: /^当前故事时间：/ });
    expect(time).toHaveTextContent("本轮");
    const reset = screen.getByRole("button", { name: "重置为默认时点" });
    // ~~排在那一行前面~~（HEADER3）：跟在后面，`absolute`——不参与三颗箭头的对齐（位置在 e2e 里量）。
    expect(time.nextElementSibling).toBe(reset);
    expect(reset.className).toContain("absolute");
    expect(time.lastElementChild?.tagName.toLowerCase()).toBe("svg");
  });
});

/*
  本章总览（作者 11-14 批，单子 order-chapter-overview；`ChapterOverview.tsx`，数在 `chapterOverview.test.ts`）：抬头右边第三行那一颗（~~字数旁边~~，作者 11-15 挪的）点开，中间那一栏盖上只读的一页，
  「返回正文」/ Esc 回去；底下正文整列 `inert`。能按的只有「返回正文」和那几行「跳过去」。
*/
describe("本章总览（只读的一页）", () => {
  const page = () => screen.queryByRole("region", { name: "本章总览" });
  const openOverview = () => fireEvent.click(document.querySelector<HTMLButtonElement>("[data-chapter-overview-open]")!);

  it("抬头右边第三行那一颗点开：中间那一栏盖上总览、底下正文 inert；各段都在；「返回正文」和 Esc 都回去", () => {
    openWrite();
    const button = document.querySelector<HTMLButtonElement>("[data-chapter-overview-open]");
    expect(button).toHaveTextContent("本章总览");
    // ~~摆在字数旁边~~：作者 11-15 挪到抬头右边那三行的最后一行。
    expect(button!.parentElement).toBe(document.querySelector("[data-chapter-header-meta]"));
    expect(button).toBe(button!.parentElement!.lastElementChild);
    openOverview();
    const shown = page();
    expect(shown).not.toBeNull();
    expect(document.querySelector("[data-overview-under]")).toHaveAttribute("inert");
    expect(within(shown!).getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
    for (const title of ["节拍", "故事计划 · 这一章写的是", "设定卡 · 在「青绫抵司」这一刻", "本章提到的设定"]) {
      expect(within(shown!).getByRole("group", { name: title })).toBeInTheDocument();
    }
    fireEvent.click(within(shown!).getByRole("button", { name: "返回正文" }));
    expect(page()).toBeNull();
    expect(document.querySelector("[data-overview-under]")).toBeNull();
    openOverview();
    fireEvent.keyDown(page()!, { key: "Escape" });
    expect(page()).toBeNull();
  });

  it("整页只读：没有输入框、可编辑的格子；能按的只有「返回正文」和那几行跳过去（三个节点、四行设定卡）", () => {
    openWrite();
    openOverview();
    const shown = page()!;
    expect(shown.querySelectorAll("input, textarea, select, [contenteditable], a[href], [tabindex]:not([tabindex='-1'])")).toHaveLength(0);
    const buttons = within(shown).getAllByRole("button");
    expect(buttons.map((one) => one.getAttribute("data-overview-node") ?? one.getAttribute("data-overview-card") ?? one.textContent)).toEqual([
      "返回正文",
      "n3",
      "n5",
      "n8",
      "concept:k1",
      "concept:k3",
      "concept:k5",
      "relation:rel1",
    ]);
  });

  it("点一行故事线节点：去故事计划、选中那个节点（同章节抬头那一枚）", () => {
    const session = openWriteWithSession();
    goToChapter("青绫纸");
    openOverview();
    fireEvent.click(page()!.querySelector<HTMLButtonElement>('[data-overview-node="n8"]')!);
    expect([session().surface, session().lineId, session().nodeId]).toEqual(["plan", "l2", "n8"]);
  });

  it("点一行设定卡：去世界观那张卡，「此刻」停在这一章的时间点；关系那一行落到那条关系上", () => {
    const session = openWriteWithSession();
    goToChapter("青绫纸");
    openOverview();
    fireEvent.click(page()!.querySelector<HTMLButtonElement>('[data-overview-card="concept:k5"]')!);
    expect([session().surface, session().worldPane, session().settingView, session().conceptId, session().worldTimeId]).toEqual(["world", "setting", "concept", "k5", "t3"]);
    act(() => session().setSurface("write"));
    openOverview();
    fireEvent.click(page()!.querySelector<HTMLButtonElement>('[data-overview-card="relation:rel1"]')!);
    expect([session().surface, session().settingView, session().relationId, session().worldTimeId]).toEqual(["world", "relation", "rel1", "t3"]);
  });

  it("没设时间点的章（火班）：时间点那一块写「本章还没设时间点」，没有设定卡那一段；空的段一行灰字，不摆 0", () => {
    openWrite();
    goToChapter("火班");
    openOverview();
    const shown = page()!;
    expect(shown).toHaveTextContent("本章还没设时间点");
    expect(within(shown).queryByRole("group", { name: /^设定卡/ })).toBeNull();
    expect(within(within(shown).getByRole("group", { name: "故事计划 · 这一章写的是" })).getByText("还没有故事线节点对应到这一章。")).toBeInTheDocument();
  });

  it("换一章就收（列的是上一章的）；收起来以后焦点回到「本章总览」那一颗", () => {
    openWrite();
    openOverview();
    fireEvent.click(within(page()!).getByRole("button", { name: "返回正文" }));
    expect(document.activeElement).toBe(document.querySelector("[data-chapter-overview-open]"));
    openOverview();
    goToChapter("南市");
    expect(page()).toBeNull();
  });
});

/*
  输入框里打 @ 引用设定卡、章节、节点（作者 11-14 批，单子 order-collab-layout-abcf · F；`atMention.ts`、`Composer`、`MentionMenu`）：选中 = 在上下文清单里手动加了它
  （同一个 `ContextAddition`、同一条 `addContextEntry`），上面那排多一枚它的名字带 ×；Esc 关、字留着；输入法拼字时不弹、不接键。
  ~~框里那截「@…」收掉~~——作者 11-21（单子 order-mention-link，`mentionLinks.ts`）：换成「@名字」留在原位当链接（整块、跟着字挪、自己一摞撤销），删了链接清单
  那一条只在「这一下加进来、没动过」时跟着拿掉；已经在清单里的照样能选、排到后面；发出去带位置表，气泡里画成链接、点了打开。
*/
describe("输入框里打 @ 引用（F）", () => {
  const box = () => screen.getByLabelText("对这一章说点什么") as HTMLTextAreaElement;
  const menu = () => screen.queryByRole("listbox", { name: "引用到上下文" });
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  /**
   * 改完以后光标停在 `caret`（真浏览器里插字、删字光标就停在改动那一处；jsdom 的 `fireEvent.change` 把光标丢到末尾，框认改动在哪就认错了）。
   * 走原生 setter 换字（绕开 React 自己记的那一份，不然它当字没变、不派 onChange），摆好光标再派 change。
   */
  const typeAt = (value: string, caret: number) => {
    const node = box();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(node, value);
    node.setSelectionRange(caret, caret);
    fireEvent.change(node);
  };
  const pinnedChip = (id: string) => document.querySelector<HTMLElement>(`[data-context-pinned="${id}"]`);

  it("打「@北」弹选单、北衙在最前；回车选中：清单里手动加了这张卡、框里留「@北衙」、上面那排多一枚「北衙 ×」，点 × 移除（链接照留）", () => {
    const session = openWriteWithSession();
    type("看看@北");
    expect(menu()).not.toBeNull();
    expect(within(menu()!).getAllByRole("option")[0]).toHaveTextContent("北衙");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(menu()).toBeNull();
    // ~~框里那截 @ 收掉（`"看看"`）~~——作者 11-21：换成全名留着，光标在链接后面；贴着链接后面不再弹选单。
    expect(box().value).toBe("看看@北衙");
    expect(box().selectionStart).toBe(5);
    expect(session().contextAdditions).toContainEqual({ id: "card:k4", section: "setting" });
    expect(pinnedChip("card:k4")).toHaveTextContent("北衙");
    fireEvent.click(within(pinnedChip("card:k4")!).getByRole("button", { name: "从上下文移除「北衙」" }));
    expect(session().contextAdditions).toEqual([]);
    expect(pinnedChip("card:k4")).toBeNull();
    // 点 × 不碰框里的链接（它是字的一部分）。
    expect(box().value).toBe("看看@北衙");
  });

  it("↓ 挪到下一行再回车选它；鼠标点一行也是选；每一行前面一颗分类图标；已经加过的照样能选（排到这一类后面、写「已添加」），选了只多一个链接、清单不重复加", () => {
    const session = openWriteWithSession();
    type("@青绫");
    const options = () => within(menu()!).getAllByRole("option");
    for (const one of options()) expect(one.querySelector('[aria-hidden="true"]')).not.toBeNull();
    const second = options()[1].getAttribute("data-mention-option");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(session().contextAdditions).toHaveLength(1);
    const linked = box().value;
    type(`${linked}和@青绫`);
    // ~~挑不动（`aria-disabled`）~~：照样列着、能选，排到这一类最后，后面写「已添加」。
    const taken = options().find((one) => one.getAttribute("data-mention-option") === second)!;
    expect(taken).not.toHaveAttribute("aria-disabled");
    expect(taken).toHaveTextContent("已添加");
    const sameGroup = options().filter((one) => one.getAttribute("data-mention-option")!.split(":")[0] === second!.split(":")[0]);
    expect(sameGroup.at(-1)).toBe(taken);
    fireEvent.click(taken);
    expect(session().contextAdditions).toHaveLength(1);
    expect(box().value.split("@").length - 1).toBe(2);
    type(`${box().value}和@青绫`);
    fireEvent.click(options().find((one) => !one.hasAttribute("data-mention-taken"))!);
    expect(session().contextAdditions).toHaveLength(2);
  });

  it("退格整块删链接：这一下加进来、没动过的那一条跟着从清单拿掉；⌘Z 带回链接、清单照原样加回去（带默认那几刻）；⇧⌘Z 再删", () => {
    const session = openWriteWithSession();
    type("看看@北");
    fireEvent.keyDown(box(), { key: "Enter" });
    const seeded = session().contextOverrides["card:k4"];
    expect(session().contextAdditions).toContainEqual({ id: "card:k4", section: "setting" });
    box().setSelectionRange(5, 5);
    fireEvent.keyDown(box(), { key: "Backspace" });
    expect(box().value).toBe("看看");
    expect(session().contextAdditions).toEqual([]);
    expect(pinnedChip("card:k4")).toBeNull();
    fireEvent.keyDown(box(), { key: "z", metaKey: true });
    expect(box().value).toBe("看看@北衙");
    expect(session().contextAdditions).toContainEqual({ id: "card:k4", section: "setting" });
    expect(session().contextOverrides["card:k4"]).toEqual(seeded);
    fireEvent.keyDown(box(), { key: "z", metaKey: true, shiftKey: true });
    expect(box().value).toBe("看看");
    expect(session().contextAdditions).toEqual([]);
    // 链接开头按 Delete 同样整块删。
    fireEvent.keyDown(box(), { key: "z", metaKey: true });
    box().setSelectionRange(2, 2);
    fireEvent.keyDown(box(), { key: "Delete" });
    expect(box().value).toBe("看看");
  });

  it("删了链接、清单那一条不跟着拿掉的几种：本来就手动加过的；加进来以后改过时刻的；框里还有别的链接指着它的", () => {
    const session = openWriteWithSession();
    // 先手动加过（同「＋ 添加」那一路），再 @：链接不是它加的。
    act(() => session().addContextEntry({ id: "card:k4", section: "setting" }));
    type("@北");
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.keyDown(box(), { key: "Backspace" });
    expect(box().value).toBe("");
    expect(session().contextAdditions).toContainEqual({ id: "card:k4", section: "setting" });
    act(() => session().removeContextEntry("card:k4"));
    // 加进来以后改过时刻。
    type("@北");
    fireEvent.keyDown(box(), { key: "Enter" });
    act(() => session().setContextMoments("card:k4", [null]));
    fireEvent.keyDown(box(), { key: "Backspace" });
    expect(session().contextAdditions).toContainEqual({ id: "card:k4", section: "setting" });
    act(() => session().removeContextEntry("card:k4"));
    // 同一句里 @ 两次：删一个、清单还在；两个都删了才拿掉（「加进来的」交给留下的那一个）。
    type("@北");
    fireEvent.keyDown(box(), { key: "Enter" });
    type(`${box().value}和@北`);
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box().value).toBe("@北衙和@北衙");
    box().setSelectionRange(3, 3);
    fireEvent.keyDown(box(), { key: "Backspace" });
    expect(box().value).toBe("和@北衙");
    expect(session().contextAdditions).toContainEqual({ id: "card:k4", section: "setting" });
    box().setSelectionRange(4, 4);
    fireEvent.keyDown(box(), { key: "Backspace" });
    expect(box().value).toBe("和");
    expect(session().contextAdditions).toEqual([]);
  });

  it("光标落不进链接中间：点进去推到近的那一头、方向键从左边进来推到末尾；选区一头落进去扩到整块；链接前面插字链接跟着挪、贴着后面打字不弹选单", () => {
    openWriteWithSession();
    type("看看@北");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box().value).toBe("看看@北衙");
    // React 的 onSelect 不认原生 select 事件：框有焦点时 mouseup / keyup 那一下比选区变没变（同浏览器里 selectionchange 那一路）。
    box().focus();
    const click = (start: number, end = start) => {
      fireEvent.mouseDown(box());
      box().setSelectionRange(start, end);
      fireEvent.mouseUp(box());
      return [box().selectionStart, box().selectionEnd];
    };
    const arrow = (at: number) => {
      box().setSelectionRange(at, at);
      fireEvent.keyUp(box(), { key: "ArrowRight" });
      return [box().selectionStart, box().selectionEnd];
    };
    expect(click(3)).toEqual([2, 2]);
    expect(click(4)).toEqual([5, 5]);
    click(2);
    expect(arrow(3)).toEqual([5, 5]);
    expect(click(0, 3)).toEqual([0, 5]);
    // 链接前面插字：链接跟着挪，删的时候照样整块删。
    typeAt("先看看@北衙", 1);
    box().setSelectionRange(6, 6);
    fireEvent.keyDown(box(), { key: "Backspace" });
    expect(box().value).toBe("先看看");
    fireEvent.keyDown(box(), { key: "z", metaKey: true });
    type("先看看@北衙看");
    expect(menu()).toBeNull();
  });

  it("发出去：请求里带 mentions（trim 以后的下标）、开场清单里有它；气泡里画成带图标的链接（不画 @），点了打开北衙那张卡；复制照旧是原字", async () => {
    const calls = stubChangeList([]);
    const session = openWriteWithSession();
    type("  看看@北");
    fireEvent.keyDown(box(), { key: "Enter" });
    type(`${box().value}那边  `);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const last = calls.filter((call) => call.url.includes("/agent/chat") && call.body !== null).at(-1)!;
    const forwarded = (last.body as { forwardedProps: Record<string, unknown>; messages: { role: string; content: unknown }[] }).forwardedProps;
    const said = (last.body as { messages: { role: string; content: unknown }[] }).messages.at(-1)!.content;
    expect(said).toBe("看看@北衙那边");
    expect(forwarded.mentions).toEqual([{ kind: "concept", targetId: "k4", label: "北衙", start: 2, end: 5 }]);
    expect(String(forwarded.contextText)).toContain("k4");
    expect(box().value).toBe("");
    const link = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-mention-link="concept:k4"]');
      if (found === null) throw new Error("气泡里还没有链接");
      return found;
    });
    expect(link.tagName).toBe("BUTTON");
    expect(link.textContent).toContain("北衙");
    expect(link.textContent).not.toContain("@");
    expect(link.closest("[data-user-bubble]")?.textContent).toContain("看看");
    fireEvent.click(link);
    expect(session().conceptId).toBe("k4");
    expect(session().page).toBe("world");
  });

  it("Esc 关选单，框里的字原样留着；接着打也不再弹，再打一个 @ 才弹", () => {
    openWriteWithSession();
    type("@北");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(menu()).toBeNull();
    expect(box().value).toBe("@北");
    type("@北衙");
    expect(menu()).toBeNull();
    type("@北衙 @青");
    expect(menu()).not.toBeNull();
    // 关掉的那个 @ 删掉了（框清空）：同一格再打一个 @ 照样弹。
    fireEvent.keyDown(box(), { key: "Escape" });
    type("");
    type("@青");
    expect(menu()).not.toBeNull();
  });

  it("输入法拼字时不弹、不接键：拼音那一段没有选单，选字那一下回车不选、不发、字不动；拼完才按拼出来的字搜", () => {
    const session = openWriteWithSession();
    fireEvent.compositionStart(box());
    type("@bei");
    // 整张选单都不在（~~只认 listbox~~：「bei」一个都搜不到时选单里是一行「没有找到」、不是 listbox，误弹了也认不出来）。
    expect(document.querySelector("[data-mention-menu]")).toBeNull();
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(box().value).toBe("@bei");
    expect(session().contextAdditions).toEqual([]);
    type("@北衙");
    fireEvent.compositionEnd(box());
    expect(menu()).not.toBeNull();
    expect(within(menu()!).getAllByRole("option")[0]).toHaveTextContent("北衙");
  });

  it("@ 一个清单里本来没有的节点（当众揭穿）：发出去那一轮的上下文里有它；移除后下一轮没有", async () => {
    const calls = openWriteWithAgent();
    expect(await sentContextText(calls)).not.toContain("放在结案前夜之后");
    type("@当众");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(pinnedChip("plan:n6")).not.toBeNull();
    // 接着链接后面打字发出去（~~整框换成另一句~~：那是把链接删了，作者 11-21 起这一下加进来的那一条跟着拿掉）。
    type(`${box().value}这一段放哪`);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const sent = calls.filter((call) => call.url.includes("/agent/chat") && call.body !== null).at(-1)!;
    expect(String((sent.body as { forwardedProps: { contextText?: unknown } }).forwardedProps.contextText)).toContain("放在结案前夜之后");
    fireEvent.click(within(pinnedChip("plan:n6")!).getByRole("button", { name: /^从上下文移除/ }));
    expect(await sentContextText(calls)).not.toContain("放在结案前夜之后");
  });

  it("框里有链接才挂底下那一层镜像（框的字透明、光标照旧）；镜像和框是兄弟，框的父元素不变；链接删光了镜像就撤、框自己画字", () => {
    openWriteWithSession();
    const parentBefore = box().parentElement;
    expect(document.querySelector("[data-mention-mirror]")).toBeNull();
    expect(box().className).not.toContain("text-transparent");
    type("看看@北");
    fireEvent.keyDown(box(), { key: "Enter" });
    const mirror = document.querySelector<HTMLElement>("[data-mention-mirror]");
    expect(mirror).not.toBeNull();
    expect(mirror!.getAttribute("aria-hidden")).toBe("true");
    expect(mirror!.querySelector('[data-mirror-link="concept:k4"]')?.textContent).toBe("@北衙");
    expect(box().className).toContain("text-transparent");
    expect(box().parentElement).toBe(parentBefore);
    expect(mirror!.parentElement).toBe(parentBefore);
    fireEvent.keyDown(box(), { key: "Backspace" });
    expect(document.querySelector("[data-mention-mirror]")).toBeNull();
    expect(box().className).not.toContain("text-transparent");
  });

  it("框里的提示后面接一句 @ 的用法", () => {
    openWriteWithSession();
    expect(box()).toHaveAttribute("placeholder", "对这一章说点什么，输入 @ 引用设定或章节…");
  });
});
