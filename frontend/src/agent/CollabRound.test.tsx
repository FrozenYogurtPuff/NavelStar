import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPOSING } from "../ime.testkit";
import { cardOrderOf, CollabRound, groupProposals, processSteps, roundSteps, type RoundLookups } from "./CollabRound";
import type { DirectionPick } from "./directions";
import type { ChatFailure } from "./errors";
import type { Round, RoundSegment, ToolTrace } from "./rounds";

/*
 * 一轮（`CollabRound`）自己的行为：抬头、气泡、「参考了」、两个页签、过程里的步、回复里的提议卡、失败与重试。
 * props 是直接喂的——接线（活对话把失败交给最后一轮、重试走 `send`）在 `CollabThread.test.tsx`。
 */

const LOOKUPS: RoundLookups = {
  lookupChapterName: (id) => (id === "c3" ? "第三章 · 雨夜" : null),
  lookupTimePointTitle: (id) => (id === "t3" ? "青绫抵司" : null),
  lookupCardLabel: () => null,
  lookupBeatTitle: () => null,
  lookupPlanNodeDescendantCount: () => null,
};

function tool(id: string, name: string, args: Record<string, unknown>, extra: Partial<ToolTrace> = {}): ToolTrace {
  return {
    id,
    name,
    args: JSON.stringify(args),
    result: '{"found":true}',
    proposedItemId: null,
    proposedKind: null,
    proposedItem: null,
    missed: false,
    ...extra,
  };
}

const READ_CHAPTER = tool("t-read", "read_chapter", { chapter_id: "c3", paragraph_start: 5, paragraph_end: 105 });
const READ_TIMELINE = tool("t-time", "read_timeline", { at: "t3" });
const MISSED_CARD = tool("t-miss", "read_setting_card", { title_or_id: "k9" }, { missed: true });
const PROPOSAL = tool(
  "t-prop",
  "propose_text_change",
  { chapter_id: "c3", anchored_text: "雨停了", new_text: "雨没有停", rationale: "上一段刚说雨大" },
  { proposedItemId: "item-9" },
);

const DIRECTIONS = tool("t-dir", "offer_directions", {
  directions: [
    { id: "d1", title: "收在动作上", note: "不写心理，只留动作和对话。" },
    { id: "d2", title: "保留心理", note: "心理照旧，把形容词砍掉一半。" },
    { id: "d3", title: "改成对话推进", note: "让两个人把这一段说出来。" },
  ],
});

const thinking = (text: string): RoundSegment => ({ kind: "thinking", text });
const text = (value: string): RoundSegment => ({ kind: "text", text: value });
const call = (trace: ToolTrace): RoundSegment => ({ kind: "tool", tool: trace });

function makeRound(segments: readonly RoundSegment[], overrides: Partial<Round> = {}): Round {
  return {
    id: "r1",
    question: "这一章和前面对得上吗？",
    contextText: "【正在参考】\n- 第三章",
    segments,
    tools: segments.flatMap((segment) => (segment.kind === "tool" ? [segment.tool] : [])),
    answer: "",
    answerUnavailable: false,
    running: false,
    createdAt: null,
    focus: null,
    source: "stored",
    ...overrides,
  };
}

function renderRound(round: Round, props: Partial<Parameters<typeof CollabRound>[0]> = {}) {
  return render(<CollabRound round={round} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} {...props} />);
}

const processTab = () => screen.getByRole("tab", { name: /^过程 · / });
const replyTab = () => screen.getByRole("tab", { name: "回复" });

/** 这几个节点按它们在 DOM 里的先后排，返回标签序。 */
function domOrder(labelled: readonly (readonly [string, HTMLElement])[]): string[] {
  return [...labelled]
    .sort(([, a], [, b]) => ((a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 ? -1 : 1))
    .map(([label]) => label);
}

describe("一轮 · 抬头与气泡", () => {
  it("抬头写第几轮和相对时间", () => {
    const createdAt = new Date(Date.now() - 5 * 60_000).toISOString();
    renderRound(makeRound([text("答")], { createdAt }));
    // ~~`getByText("第 2 轮 · 5 分钟前")`~~：轮次和时间各占一格（时间单独不缩，单子 order-fe-round-head-narrow），字拆在两个元素里；认第一段整段的字。
    expect(document.querySelector("[data-round-lead]")?.textContent).toBe("第 2 轮 · 5 分钟前");
  });

  it("时间不在手上就只写第几轮，不印一个猜的时间", () => {
    renderRound(makeRound([text("答")], { createdAt: null }));
    expect(screen.getByText("第 2 轮")).toBeInTheDocument();
  });

  it("作者那句话原样，不过 markdown；agent 的回答过", () => {
    renderRound(makeRound([text("改的是 **浆色** 那一句。")], { question: "帮我看看 **浆色** 那一句。" }));
    expect(screen.getByText("帮我看看 **浆色** 那一句。")).toBeInTheDocument();
    expect(screen.getByText("浆色").tagName).toBe("STRONG");
  });

  it("外层带 data-round-index，从 0 数（导航条认它）", () => {
    const { container } = renderRound(makeRound([text("答")]));
    expect(container.querySelector("article")?.getAttribute("data-round-index")).toBe("1");
  });

  it("没有「收起这一轮」（D10）", () => {
    renderRound(makeRound([call(READ_CHAPTER), text("答")]));
    expect(screen.queryByRole("button", { name: /收起这一轮|展开这一轮/ })).toBeNull();
  });
});

/** 删这一轮的那颗 ×（作者 10-07：「thread里可以删除某一轮，也是删除x在右上角hover可见」）。 */
describe("一轮 · 右上角的删除 ×", () => {
  it("给了 `onDelete` 才有；按下去交上去，这一张卡自己什么都不删", () => {
    const onDelete = vi.fn();
    const { unmount } = renderRound(makeRound([text("好的。")]));
    expect(screen.queryByRole("button", { name: "删除这一轮" })).toBeNull();
    unmount();
    renderRound(makeRound([text("好的。")]), { onDelete });
    fireEvent.click(screen.getByRole("button", { name: "删除这一轮" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("这一轮还在跑：不摆（作者：「正在跑的那一轮（还在生成）不能删」）", () => {
    renderRound(makeRound([text("正在想")], { running: true }), { onDelete: vi.fn() });
    expect(screen.queryByRole("button", { name: "删除这一轮" })).toBeNull();
  });
});

describe("一轮 · 两个页签", () => {
  it("纯讨论、带了清单的一轮：有「过程 · 1 步」，那一步是带上的材料，清单原文在它底下（D61、D62）", () => {
    renderRound(makeRound([text("我看了第三章……")]));
    expect(replyTab()).toHaveAttribute("aria-selected", "true");
    expect(processTab()).toHaveTextContent("过程 · 1 步");
    expect(screen.getByText("我看了第三章……")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /本轮明细/ })).toBeNull();

    fireEvent.click(processTab());
    const step = screen.getByText("带上了这一轮的材料").closest("li") as HTMLElement;
    expect(step).toHaveAttribute("data-step-kind", "context");
    expect(step.querySelector("[data-step-description]")?.textContent).toBe("【正在参考】\n- 第三章");
  });

  it("纯讨论、没有清单的一轮（旧记录）不出页签", () => {
    renderRound(makeRound([text("我看了第三章……")], { contextText: null }));
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("我看了第三章……")).toBeInTheDocument();
  });

  it("有过程的一轮默认在回复；过程要切过去才看得到；没有「本轮明细」（D61）", () => {
    renderRound(makeRound([thinking("先看看第三章"), call(READ_CHAPTER), text("我看了第三章……")]));

    expect(replyTab()).toHaveAttribute("aria-selected", "true");
    // 带上的材料 + 想了想 + 读章节。
    expect(processTab()).toHaveTextContent("过程 · 3 步");
    expect(screen.getByText("我看了第三章……")).toBeInTheDocument();
    expect(screen.queryByText("读取 第三章 · 雨夜 第 6–105 段")).toBeNull();

    fireEvent.click(processTab());
    expect(processTab()).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("读取 第三章 · 雨夜 第 6–105 段")).toBeInTheDocument();
    expect(screen.queryByText("我看了第三章……")).toBeNull();
    expect(screen.queryByRole("button", { name: /本轮明细/ })).toBeNull();
    // 英文原名不上屏，只在那一步的提示里。
    expect(screen.queryByText("read_chapter")).toBeNull();
    expect(screen.getByText("读取 第三章 · 雨夜 第 6–105 段")).toHaveAttribute("title", "read_chapter");
    expect(
      domOrder([
        ["读章节", screen.getByText("读取 第三章 · 雨夜 第 6–105 段")],
        ["带上的材料", screen.getByText("带上了这一轮的材料")],
      ]),
    ).toEqual(["带上的材料", "读章节"]);
  });

  it("读章节目录那一步：印中文那一句（~~英文原名~~只在提示里），底下是共几章、一章一行、还有几章", () => {
    // 2026-09-24：作者「现在工具调用章节列表好像会被截断？那后面的章节还能看到，还能请求么」——AI 多了一个 `list_chapters`。
    const catalog = tool("t-cat", "list_chapters", { volume_id: null, offset: 0, limit: 2 }, {
      result: JSON.stringify({
        items: [
          { id: "c1", title: "入司", volume_id: "v1", volume_title: "卷一", position: 0, word_count: 14, has_outline: true },
          { id: "c2", title: "名册", volume_id: "v1", volume_title: "卷一", position: 1, word_count: 13, has_outline: false },
        ],
        total: 3, offset: 0, limit: 2, remaining: 1, next_offset: 2, truncated: true,
        pagination_note: "还有 1 章未返回；请用 offset=2、limit=2 再调用 list_chapters。",
      }),
    });
    renderRound(makeRound([call(catalog), text("一共三章。")]));
    fireEvent.click(processTab());
    const line = screen.getByText("读章节目录 · 全书 · 第 1–2 章");
    expect(line).toHaveAttribute("title", "list_chapters");
    expect(screen.queryByText("list_chapters")).toBeNull();
    const step = line.closest("li") as HTMLElement;
    expect(step.textContent).toContain("共 3 章");
    expect(step.textContent).toContain("卷一 · 入司（14 字，有章纲）");
    expect(step.textContent).toContain("……还有 1 章没列出来（下一页从第 3 章起）");
  });

  it("相邻的思考并成一步；被工具或正文隔开的另起一步（D14、判据 2-bis）", () => {
    const round = makeRound([
      thinking("先看看第三章写到哪了"),
      thinking("顺便看看段落数"),
      call(READ_CHAPTER),
      thinking("看完了，这一章缺一个转折"),
      text("我先说一句。"),
      thinking("再想想要不要改"),
    ]);
    renderRound(round);
    // 带上的材料 + 两段并一步 + 工具 + 隔着工具的一步 + 隔着正文的一步。
    expect(processTab()).toHaveTextContent("过程 · 5 步");

    fireEvent.click(processTab());
    const steps = screen.getAllByText("想了想").map((label) => label.closest("li") as HTMLElement);
    expect(steps).toHaveLength(3);
    expect(within(steps[0]).getByText("先看看第三章写到哪了")).toBeInTheDocument();
    expect(within(steps[0]).getByText("顺便看看段落数")).toBeInTheDocument();
    expect(within(steps[1]).getByText("看完了，这一章缺一个转折")).toBeInTheDocument();
    expect(within(steps[2]).getByText("再想想要不要改")).toBeInTheDocument();
  });

  it("processSteps 与页签上的步数同一个数", () => {
    const segments = [thinking("a"), thinking("b"), call(READ_CHAPTER), text("x"), call(READ_TIMELINE)];
    expect(processSteps(segments).map((step) => step.kind)).toEqual(["thinking", "tool", "tool"]);
  });

  it("roundSteps：带了清单就把它排在第 1 步；旧记录没有清单就没有这一步（D61、D62）", () => {
    const segments = [thinking("a"), call(READ_CHAPTER)];
    expect(roundSteps(makeRound(segments)).map((step) => step.kind)).toEqual(["context", "thinking", "tool"]);
    expect(roundSteps(makeRound(segments, { contextText: null })).map((step) => step.kind)).toEqual([
      "thinking",
      "tool",
    ]);
  });

  it("导航条要「过程」：换一个令牌就切过去；没有过程的一轮不切", () => {
    const round = makeRound([call(READ_CHAPTER), text("我看了第三章……")]);
    const { rerender } = renderRound(round);
    expect(replyTab()).toHaveAttribute("aria-selected", "true");

    rerender(<CollabRound round={round} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} processRequest={1} />);
    expect(processTab()).toHaveAttribute("aria-selected", "true");

    fireEvent.click(replyTab());
    rerender(<CollabRound round={round} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} processRequest={2} />);
    expect(processTab()).toHaveAttribute("aria-selected", "true");

    // 没有清单的纯讨论（旧记录）才没有「过程」（D62）。
    const discussion = makeRound([text("只是聊聊。")], { id: "r2", contextText: null });
    rerender(<CollabRound round={discussion} ordinal={3} nowTimeId="t3" lookups={LOOKUPS} processRequest={3} />);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("只是聊聊。")).toBeInTheDocument();
  });
});

/*
 * 作者 2026-09-18：「读取的文字 preview 可以与想一想的文字 preview 对齐，也就是和 icon 位置对齐。现在没有对齐有割裂感。想了想可以
 * 加个 thought bubble 的 icon。」
 *
 * 屏幕上的左边缘对不对齐要量（在真浏览器里量的：思考预览 / 读取预览 / 读取记号三个 left 相等），这里守的是**结构**——两种步骤的
 * 预览挂在同一格（序号右边那一列本身），标题各在自己的抬头里；这一层塌了，量出来的数一定跟着塌。
 */
describe("一轮 · 每一步两列（作者 2026-09-18）", () => {
  /** 这一步的两格：右边那一列、抬头。 */
  function partsOf(step: HTMLElement) {
    const body = step.querySelector("[data-step-body]") as HTMLElement;
    return {
      body,
      head: body.querySelector(":scope > [data-step-head]") as HTMLElement,
      preview: body.querySelector(":scope > [data-step-preview]") as HTMLElement,
    };
  }

  function stepsOnScreen() {
    // 读到了东西的那一次：底下才有描述可看（空手而归的那一次没有预览，见「提议那一步不写描述」）。
    const read = tool("t-read", "read_chapter", { chapter_id: "c1" }, {
      result: JSON.stringify({ found: true, chapter_id: "c1", chapter_title: "第一章 入司", paragraphs: ["沈砚入司的那个晚上没有月亮。"] }),
    });
    renderRound(makeRound([thinking("先看看第三章"), call(read), text("答")]));
    fireEvent.click(processTab());
    return {
      thinking: screen.getByText("想了想").closest("li") as HTMLElement,
      tool: document.querySelector('[data-step="t-read"]') as HTMLElement,
      context: screen.getByText("带上了这一轮的材料").closest("li") as HTMLElement,
    };
  }

  it("「想了想」也有记号，和别的步骤同一种抬头（思考气泡，画出来的不是 emoji）", () => {
    const { thinking: step } = stepsOnScreen();
    const { head } = partsOf(step);
    const mark = head.querySelector(':scope > [aria-hidden="true"]') as HTMLElement;
    expect(mark).not.toBeNull();
    // 画出来的：不是字符、更不是 emoji（`ui.tsx` 的 `drawnGlyphs`）。
    expect(mark.querySelector("svg")).not.toBeNull();
    expect(mark.textContent).toBe("");
    // 「想了想」在标题那一格里（记号右边），不再自己占着记号那一列。
    expect(head.contains(screen.getByText("想了想"))).toBe(true);
  });

  it("三种步骤的预览都挂在序号右边那一列本身，不挂在标题那一格里", () => {
    const screenSteps = stepsOnScreen();
    for (const [name, step] of Object.entries(screenSteps)) {
      const { body, head, preview } = partsOf(step);
      expect(head, `${name} 的抬头`).not.toBeNull();
      // 预览是那一列的直接孩子（`:scope >` 取的），所以左边缘和抬头一样从记号那一列开始。
      expect(preview, `${name} 的预览`).not.toBeNull();
      expect(preview.parentElement).toBe(body);
      // 而且不在抬头里：在抬头里就等于缩进了一个记号宽，那正是作者说的「割裂感」。
      expect(head.contains(preview)).toBe(false);
    }
  });

  it("记号和标题在抬头里并排，标题这一格让出记号的宽", () => {
    const { tool, thinking: think } = stepsOnScreen();
    for (const step of [tool, think]) {
      const { head } = partsOf(step);
      const [mark, title] = [...head.children] as HTMLElement[];
      expect(mark.getAttribute("aria-hidden")).toBe("true");
      expect(title.className).toContain("flex-1");
    }
  });
});

describe("一轮 · 过程里的一步", () => {
  it("工具一次一行：人话摘要；没找到的、记入清单的各带一句", () => {
    renderRound(makeRound([call(READ_CHAPTER), call(MISSED_CARD), call(PROPOSAL), text("答")]));
    fireEvent.click(processTab());
    expect(screen.getByText("读取 第三章 · 雨夜 第 6–105 段")).toBeInTheDocument();
    expect(screen.getByText(/没找到/).closest("li")?.getAttribute("data-step")).toBe("t-miss");
    expect(screen.getByText(/记入清单/).closest("li")?.getAttribute("data-step")).toBe("t-prop");
    // 英文函数名不上屏：只在那一步的提示（title）里（D61）。
    expect(screen.queryByText(/read_chapter/)).toBeNull();
  });

  it("未登记的工具：那一行只显示名字，不编后半句；底下原样印它的返回，不藏（D61）", () => {
    const unknown = tool("t-new", "some_new_tool", { whatever: 1 });
    renderRound(makeRound([call(unknown), text("答")], { contextText: null }));
    fireEvent.click(processTab());
    const line = screen.getByText("some_new_tool");
    const step = line.closest("li") as HTMLElement;
    // 那一行：只有工具名，一个编出来的字都没有。
    expect(line.textContent).toBe("some_new_tool");
    const glyph = step.querySelector('[aria-hidden="true"]')?.textContent ?? "";
    const description = step.querySelector("[data-step-description]")?.textContent ?? "";
    expect(description).toBe('{\n  "found": true\n}');
    expect(step.textContent).toBe(`1${glyph}some_new_tool${description}`);
  });

  it("读到的内容写在那一步底下；读章节写「id · 章名」和那几段（D61）", () => {
    const read = tool("t-read2", "read_chapter", { chapter_id: "c1" }, {
      result: JSON.stringify({ found: true, chapter_id: "c1", chapter_title: "第一章 入司", paragraphs: ["沈砚入司的那个晚上没有月亮。"] }),
    });
    renderRound(makeRound([call(read), text("答")], { contextText: null }));
    fireEvent.click(processTab());
    const step = document.querySelector('[data-step="t-read2"]') as HTMLElement;
    expect(step.querySelector("[data-step-description]")?.textContent).toBe("c1 · 第一章 入司\n沈砚入司的那个晚上没有月亮。");
  });

  it("提议那一步不写描述：卡就在「回复」里", () => {
    renderRound(makeRound([call(PROPOSAL), text("答")], { contextText: null }));
    fireEvent.click(processTab());
    const step = document.querySelector('[data-step="t-prop"]') as HTMLElement;
    expect(step.querySelector("[data-step-description]")).toBeNull();
  });

  it("描述超过 5 行：截住、默认收着，能展开 / 收起（同「想了想」）", () => {
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 200 });
    try {
      const read = tool("t-long", "read_chapter", { chapter_id: "c1" }, {
        result: JSON.stringify({ found: true, chapter_id: "c1", chapter_title: "入司", paragraphs: ["一", "二", "三", "四", "五", "六"] }),
      });
      renderRound(makeRound([call(read), text("答")], { contextText: null }));
      fireEvent.click(processTab());
      const body = document.querySelector('[data-step="t-long"] [data-step-description]') as HTMLElement;
      expect(body).toHaveAttribute("aria-expanded", "false");
      expect(body.style.maxHeight).toBe("100px");
      fireEvent.click(body);
      expect(body).toHaveAttribute("aria-expanded", "true");
      expect(body.style.maxHeight).toBe("");
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    }
  });

  it("读技能那一步写「读了技能「名字」」，读文件夹里别的文件时带上那个文件；工具原名不上屏（技能设计 §2）", () => {
    const skill = tool("t-skill", "read_skill", { skill: "打斗场面" }, {
      result: JSON.stringify({ found: true, name: "打斗场面", body: "一招一行。" }),
    });
    const file = tool("t-skill-file", "read_skill", { skill: "打斗场面", path: "refs/招式.md" });
    renderRound(makeRound([call(skill), call(file), text("答")], { contextText: null }));
    fireEvent.click(processTab());
    const first = document.querySelector('[data-step="t-skill"]') as HTMLElement;
    const second = document.querySelector('[data-step="t-skill-file"]') as HTMLElement;
    expect(within(first).getByText("读了技能「打斗场面」")).toBeInTheDocument();
    expect(first.querySelector("[data-step-description]")?.textContent).toBe("一招一行。");
    expect(within(second).getByText("读了技能「打斗场面」里的 refs/招式.md")).toBeInTheDocument();
    expect(screen.queryByText(/read_skill/)).toBeNull();
  });

  it("「没找到」只挂在 missed 的那一步上（同一个工具成对看）", () => {
    renderRound(
      makeRound([call(READ_CHAPTER), call({ ...READ_CHAPTER, id: "t-read-miss", missed: true }), text("答")]),
    );
    fireEvent.click(processTab());
    const found = document.querySelector('[data-step="t-read"]') as HTMLElement;
    const missed = document.querySelector('[data-step="t-read-miss"]') as HTMLElement;
    expect(found.textContent).not.toContain("没找到");
    expect(missed.textContent).toContain("没找到");
  });
});

describe("一轮 · 思考 5 行", () => {
  /** jsdom 不排版，`scrollHeight` 恒为 0：量出来多高由这一条说了算。行高读不出来时按 20px 算，5 行 = 100px。 */
  function stubScrollHeight(px: number) {
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => px });
  }
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
  });

  it("超过 5 行：截住，点正文展开、再点收回，旁边一个「展开 / 收起」", () => {
    stubScrollHeight(200);
    renderRound(makeRound([thinking("很长的一段思考"), text("答")], { contextText: null }));
    fireEvent.click(processTab());

    const body = screen.getByText("很长的一段思考").closest('[role="button"]') as HTMLElement;
    expect(body).toHaveAttribute("aria-expanded", "false");
    expect(body.style.maxHeight).toBe("100px");
    expect(screen.getByText("展开")).toBeInTheDocument();

    fireEvent.click(body);
    expect(body).toHaveAttribute("aria-expanded", "true");
    expect(body.style.maxHeight).toBe("");
    expect(screen.getByText("收起")).toBeInTheDocument();

    fireEvent.keyDown(body, { key: "Enter" });
    expect(body).toHaveAttribute("aria-expanded", "false");
  });

  it("不超过 5 行：原样全显示，没有任何入口", () => {
    stubScrollHeight(60);
    renderRound(makeRound([thinking("短短一段"), text("答")], { contextText: null }));
    fireEvent.click(processTab());

    expect(screen.getByText("短短一段").closest('[role="button"]')).toBeNull();
    expect(screen.queryByText("展开")).toBeNull();
  });

  it("藏起来时量到的不算：回来那一下不先全文摊开（B8-5 真浏览器抓到的）", () => {
    // 看目录、只读那一条时正在说的那一条是 `hidden`（display: none），`ResizeObserver` 那一下量到的高是 0。拿它判「不超过
    // 5 行」就把截断撤了：回来那一帧全文先摊开、下一帧再截回去，浏览器的滚动锚点借这一缩把读的位置挪走（副本上 224px）。
    const remeasure: (() => void)[] = [];
    const original = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class {
        constructor(callback: () => void) {
          remeasure.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
    try {
      let height = 200;
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => height });
      renderRound(makeRound([thinking("很长的一段思考"), text("答")], { contextText: null }));
      fireEvent.click(processTab());
      const body = screen.getByText("很长的一段思考").closest('[role="button"]') as HTMLElement;
      expect(body.style.maxHeight).toBe("100px");
      // 前提：桩真的接上了——不然下面「截断还在」是白绿。
      expect(remeasure.length).toBeGreaterThan(0);

      const step = body.closest("li") as HTMLElement;
      step.hidden = true;
      height = 0;
      act(() => remeasure.forEach((callback) => callback()));
      step.hidden = false;
      height = 200;

      expect(body.style.maxHeight).toBe("100px");
      expect(body).toHaveAttribute("aria-expanded", "false");
    } finally {
      if (original === undefined) Reflect.deleteProperty(globalThis, "ResizeObserver");
      else Object.defineProperty(globalThis, "ResizeObserver", original);
    }
  });
});

describe("一轮 · 收起回位（D59）", () => {
  /** jsdom 不排版：思考量出来多高、滚动区与那一块在哪、`scrollTop` 读写，都由这里给。 */
  function stubScrollHeight(px: number) {
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => px });
  }
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
  });

  function mountInPane(round: Round) {
    render(
      <div data-testid="pane" style={{ overflowY: "auto" }}>
        <CollabRound round={round} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} />
      </div>,
    );
    const pane = screen.getByTestId("pane");
    let scrollTop = 561.5;
    const writes: number[] = [];
    Object.defineProperty(pane, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
        writes.push(value);
      },
    });
    pane.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    return { writes, scrollTop: () => scrollTop };
  }

  function expandLongThinking() {
    fireEvent.click(processTab());
    const body = screen.getByText("很长的一段思考").closest('[role="button"]') as HTMLElement;
    fireEvent.click(body);
    return body.closest("[data-fold-block]") as HTMLElement;
  }

  it("读到底点「收起」：那一步的顶端已在可视顶端之上，放回可视顶端下方 10px；展开不动", () => {
    stubScrollHeight(200);
    const { scrollTop, writes } = mountInPane(makeRound([thinking("很长的一段思考"), text("答")], { contextText: null }));
    const block = expandLongThinking();
    expect(writes).toEqual([]);
    // 副本上量到的那一次：块顶离可视顶端 −224。
    block.getBoundingClientRect = () => ({ top: 100 - 224 }) as DOMRect;
    fireEvent.click(screen.getByText("收起"));
    expect(scrollTop()).toBe(327.5);
  });

  it("顶端还在可视区里：收起不动滚动区", () => {
    stubScrollHeight(200);
    const { writes } = mountInPane(makeRound([thinking("很长的一段思考"), text("答")], { contextText: null }));
    const block = expandLongThinking();
    block.getBoundingClientRect = () => ({ top: 180 }) as DOMRect;
    fireEvent.click(screen.getByText("收起"));
    expect(writes).toEqual([]);
  });

  it("挂上去的时候不回位：作者没点「收起」，滚动区一下都不动", () => {
    // 打开一条对话时，视口上方那些轮里的思考步是收着挂上去的。只认「点了收起」那一次，
    // 否则每挂一步就把作者往回拽一下。
    stubScrollHeight(200);
    const writes: number[] = [];
    Object.defineProperty(HTMLElement.prototype, "scrollTop", {
      configurable: true,
      get: () => 900,
      set: (value: number) => {
        writes.push(value);
      },
    });
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return { top: this.hasAttribute("data-fold-block") ? -500 : 100 } as DOMRect;
    };
    try {
      render(
        <div style={{ overflowY: "auto" }}>
          <CollabRound round={makeRound([thinking("很长的一段思考"), text("答")], { contextText: null })} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} />
        </div>,
      );
      // 思考步这时才挂上，收着。
      fireEvent.click(processTab());
      expect(screen.getByText("很长的一段思考").closest('[role="button"]')).toHaveAttribute("aria-expanded", "false");
      expect(writes).toEqual([]);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTop");
      Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
    }
  });
});

describe("一轮 · 参考了", () => {
  it("列的是读到手的东西：没找到的、提议都不进；点一个切到过程并标出那一步", () => {
    renderRound(
      makeRound([call(MISSED_CARD), call(READ_CHAPTER), call(PROPOSAL), call(READ_TIMELINE), text("答")]),
    );
    const sources = screen.getByText("参考了").parentElement as HTMLElement;
    expect(within(sources).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "第三章 · 雨夜 · 第 6–105 段",
      "时间轴 · 在「青绫抵司」",
    ]);

    fireEvent.click(within(sources).getByRole("button", { name: "时间轴 · 在「青绫抵司」" }));
    expect(processTab()).toHaveAttribute("aria-selected", "true");
    const focused = document.querySelector('[aria-current="step"]');
    expect(focused?.getAttribute("data-step")).toBe("t-time");
  });

  it("一样都没读到：整排不出，不画一个空的「参考了」", () => {
    renderRound(makeRound([call(MISSED_CARD), text("答")]));
    expect(screen.queryByText("参考了")).toBeNull();
  });

  it("没调工具：整排不出", () => {
    renderRound(makeRound([text("答")]));
    expect(screen.queryByText("参考了")).toBeNull();
  });

  /*
   * 成对看同一个工具（B2 评审第 6 条）：只改 `missed` 一个字段，「参考了」这一排从无到有。单看「没有」的那一半，
   * 整排因为别的原因（查表断了、组件不画了）不出现也能绿；单看「有」的那一半，闸门拆了也能绿。
   */
  it("同一个工具成对看：missed 就不进「参考了」，没 missed 就进", () => {
    const { unmount } = renderRound(makeRound([call({ ...READ_CHAPTER, missed: true }), text("答")]));
    expect(screen.queryByText("参考了")).toBeNull();
    unmount();

    renderRound(makeRound([call(READ_CHAPTER), text("答")]));
    const sources = screen.getByText("参考了").parentElement as HTMLElement;
    expect(within(sources).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "第三章 · 雨夜 · 第 6–105 段",
    ]);
  });
});

/*
  技能进「参考了」（作者 2026-10-14：「读取技能的话，也要添加到 参考了 的那些小标记里」）：AI 读到手的那一项（名字取自回包，`skillName`），
  作者在「上下文」里点名带上的那几项（`forcedSkills`）也进，排在最前、去重；点作者点名的那一格切到「过程」、落到「带上技能」那一步。
*/
describe("一轮 · 参考了 · 技能", () => {
  const READ_SKILL = tool("t-skill", "read_skill", { skill: "review-pass" }, { skillName: "审稿" });

  it("AI 读了技能、作者又点名带上了另一项：两格都在，点名的在前；同一项两边都有只出一个", () => {
    renderRound(
      makeRound([call(READ_SKILL), call(READ_CHAPTER), text("答")], {
        forcedSkills: [
          { id: "builtin:outline", name: "卷纲规划" },
          { id: "review-pass", name: "审稿" },
        ],
      }),
    );
    const sources = screen.getByText("参考了").parentElement as HTMLElement;
    expect(within(sources).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "卷纲规划技能",
      "审稿技能",
      "第三章 · 雨夜 · 第 6–105 段",
    ]);
  });

  it("点作者点名的那一格：切到「过程」，标出「带上技能」那一步", () => {
    renderRound(makeRound([call(READ_CHAPTER), text("答")], { forcedSkills: [{ id: "builtin:outline", name: "卷纲规划" }] }));
    const sources = screen.getByText("参考了").parentElement as HTMLElement;
    fireEvent.click(within(sources).getByRole("button", { name: "卷纲规划技能" }));
    expect(processTab()).toHaveAttribute("aria-selected", "true");
    const focused = document.querySelector('[aria-current="step"]');
    expect(focused?.getAttribute("data-step-kind")).toBe("skills");
  });

  it("读技能读到的那一格：点了落到读技能那一步", () => {
    renderRound(makeRound([call(READ_CHAPTER), call(READ_SKILL), text("答")]));
    const sources = screen.getByText("参考了").parentElement as HTMLElement;
    fireEvent.click(within(sources).getByRole("button", { name: "审稿技能" }));
    expect(document.querySelector('[aria-current="step"]')?.getAttribute("data-step")).toBe("t-skill");
  });
});

describe("一轮 · 回复", () => {
  const CARD = (itemId: string) => <p>清单卡 · {itemId}</p>;

  it("提议卡挂在回复里它提出的那个位置，不点任何东西就看得见", () => {
    renderRound(makeRound([text("先说一句。"), call(PROPOSAL), text("再说一句。")]), {
      renderProposedItem: CARD,
    });
    expect(
      domOrder([
        ["后", screen.getByText("再说一句。")],
        ["卡", screen.getByText("清单卡 · item-9")],
        ["前", screen.getByText("先说一句。")],
      ]),
    ).toEqual(["前", "卡", "后"]);
  });

  it("不给回调（历史）就不画卡，这一轮照常画完", () => {
    renderRound(makeRound([text("先说一句。"), call(PROPOSAL), text("再说一句。")]));
    expect(screen.queryByText(/清单卡/)).toBeNull();
    expect(screen.getByText("再说一句。")).toBeInTheDocument();
  });

  it("正在回答的那一轮说「正在读作品…」", () => {
    renderRound(makeRound([], { running: true }));
    expect(screen.getByText("正在读作品…")).toBeInTheDocument();
  });

  it("读不出来的那一轮明说，不画成一片空白", () => {
    renderRound(makeRound([call(READ_CHAPTER)], { answerUnavailable: true }));
    expect(screen.getByText(/这一轮的回答读不出来/)).toBeInTheDocument();
  });
});

/*
 * 作者 2026-09-18：「过程·X 步中，提议改 的部分点击可以联动回复，跳转回到回复中的提议 card。」反方向（「参考了」→「过程」里那一步）
 * 本来就有。
 *
 * 落点按 **itemId** 认，不按标题、不按第几张：一轮里提了几次就有几张卡，按第几张找的话，两张卡的顺序一变就跳错人。所以下面每一条都
 * 摆两张不同提议的卡，点的是**第二张**那一步——按第几张找的写法在这里当场红。
 */
describe("一轮 · 过程里点提议，跳回「回复」里那张卡（作者 2026-09-18）", () => {
  const PROPOSAL_2 = tool(
    "t-prop2",
    "propose_text_change",
    { chapter_id: "c3", anchored_text: "灯灭了", new_text: "灯还亮着", rationale: "上一段刚点的灯" },
    { proposedItemId: "item-7" },
  );
  /** 卡本身长什么样这里不关心（那是 `ChangeListPanel` 的事），只要它挂在那个 id 的落点里。 */
  const CARD = (itemId: string) => <p>清单卡 · {itemId}</p>;

  /** 每张提议卡的位置：文档序第 i 张在 400 + 500i；滚动区顶端在 100。`scrollIntoPane` 把落点放在顶端下方 80。 */
  const landingFor = (index: number) => 400 + 500 * index - 100 - 80;

  function mountInPane(round: Round) {
    const animated: HTMLElement[] = [];
    const animate = vi.fn(function (this: HTMLElement) {
      animated.push(this);
    });
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, writable: true, value: animate });
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.dataset.testid === "pane") return { top: 100 } as DOMRect;
      if (this.dataset.proposedItemId !== undefined) {
        const cards = [...document.querySelectorAll<HTMLElement>("[data-proposed-item-id]")];
        return { top: 400 + 500 * cards.indexOf(this) } as DOMRect;
      }
      return { top: 0 } as DOMRect;
    };
    render(
      <div data-testid="pane" style={{ overflowY: "auto" }}>
        <CollabRound round={round} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} renderProposedItem={CARD} />
      </div>,
    );
    const pane = screen.getByTestId("pane");
    let scrollTop = 0;
    const writes: number[] = [];
    Object.defineProperty(pane, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
        writes.push(value);
      },
    });
    return { writes, animated };
  }

  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
    Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
  });

  const twoProposals = () =>
    makeRound([text("先说一句。"), call(PROPOSAL), call(READ_CHAPTER), call(PROPOSAL_2), text("再说一句。")], {
      contextText: null,
    });

  /** 「提议…」那一步的那颗按钮。 */
  const proposalStep = (toolId: string) =>
    within(document.querySelector(`[data-step="${toolId}"]`) as HTMLElement).getByRole("button");

  it("点第二条提议那一步：切回「回复」，滚到 itemId 对得上的那张卡，闪一下", () => {
    const { writes, animated } = mountInPane(twoProposals());
    fireEvent.click(processTab());
    fireEvent.click(proposalStep("t-prop2"));

    expect(replyTab()).toHaveAttribute("aria-selected", "true");
    // 第二张卡（item-7），不是第一张：按第几张找的写法落在 220。
    expect(writes[0]).toBe(landingFor(1));
    expect(animated[0]?.dataset.proposedItemId).toBe("item-7");
    // 卡就在屏幕上，落点是它外面那一层。
    expect(screen.getByText("清单卡 · item-7")).toBeInTheDocument();
    expect(animated[0]?.contains(screen.getByText("清单卡 · item-7"))).toBe(true);
  });

  it("点第一条提议那一步：落在第一张卡上（同一条守卫的另一半）", () => {
    const { writes, animated } = mountInPane(twoProposals());
    fireEvent.click(processTab());
    fireEvent.click(proposalStep("t-prop"));

    expect(writes[0]).toBe(landingFor(0));
    expect(animated[0]?.dataset.proposedItemId).toBe("item-9");
  });

  it("同一条提议在这一轮里出现两次：跳第一张", () => {
    const { writes } = mountInPane(
      makeRound([call(PROPOSAL), call({ ...PROPOSAL, id: "t-prop-again" }), text("答")], { contextText: null }),
    );
    fireEvent.click(processTab());
    fireEvent.click(proposalStep("t-prop-again"));
    expect(writes[0]).toBe(landingFor(0));
  });

  it("那一步是原生按钮：Tab 到得了，Enter / 空格就是点；读屏听得出按下去会发生什么", () => {
    mountInPane(twoProposals());
    fireEvent.click(processTab());
    const step = proposalStep("t-prop2");
    expect(step.tagName).toBe("BUTTON");
    expect(step).toHaveAttribute("type", "button");
    // 没被 tabIndex={-1} 挡在 Tab 序之外。
    expect(step.tabIndex).toBe(0);
    step.focus();
    expect(document.activeElement).toBe(step);
    expect(step.getAttribute("aria-label")).toMatch(/^看回复里的这条提议：/);
  });

  it("不是提议的那一步点了什么都不动：不切页签、不滚", () => {
    const { writes } = mountInPane(twoProposals());
    fireEvent.click(processTab());
    const read = document.querySelector('[data-step="t-read"]') as HTMLElement;
    expect(within(read).queryByRole("button")).toBeNull();
    fireEvent.click(read);
    expect(processTab()).toHaveAttribute("aria-selected", "true");
    expect(writes).toEqual([]);
  });

  it("不画卡那一路（历史）：提议那一步不是按钮，点了也不切页签", () => {
    render(<CollabRound round={twoProposals()} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} />);
    fireEvent.click(processTab());
    const step = document.querySelector('[data-step="t-prop2"]') as HTMLElement;
    expect(within(step).queryByRole("button")).toBeNull();
    fireEvent.click(step);
    expect(processTab()).toHaveAttribute("aria-selected", "true");
  });

  it("作者自己点页签就撤掉这次跳转：回「过程」再回「回复」，不会又被拽回那张卡", () => {
    const { writes } = mountInPane(twoProposals());
    fireEvent.click(processTab());
    fireEvent.click(proposalStep("t-prop2"));
    expect(writes).toHaveLength(1);

    fireEvent.click(processTab());
    fireEvent.click(replyTab());
    expect(writes).toHaveLength(1);
  });
});

/*
 * 滚到那张卡之后**盯到排版定下来再放手**（CONTROL 2026-09-30，`CollabRound.tsx` 的 `holdInPane`）。
 *
 * 真浏览器里抓到的那一拍：点合成卡上一行，展开这一拍画出来的是还在读清单的空壳（「这一条正在从变更清单里读出来…」），滚是照空壳
 * 算的；清单读回来，上面那几张长高，要看的那张被推出侧栏。~~滚一下、下一帧再校一次~~ 只在读回来赶在那一帧之前时是对的。
 *
 * jsdom 不排版，也没有 `ResizeObserver`：这里桩一个，「排版变了」由用例说了算（`relayout`），卡在哪由 `grown` 说了算——同一拍
 * 在真浏览器里靠运气，在这里每次都一样。
 */
describe("一轮 · 定位到提议卡：盯到排版定下来再放手（CONTROL 2026-09-30）", () => {
  const PROPOSAL_2 = tool(
    "t-prop2",
    "propose_text_change",
    { chapter_id: "c3", anchored_text: "灯灭了", new_text: "灯还亮着", rationale: "上一段刚点的灯" },
    { proposedItemId: "item-7" },
  );
  /** 还在读清单的那一张：同 `ChangeListPanel` 那句「正在读」，带 `data-layout-pending`。 */
  let pendingId = "item-9";
  const CARD = (itemId: string) =>
    itemId === pendingId ? (
      <p data-layout-pending="">这一条正在从变更清单里读出来…</p>
    ) : (
      <p>清单卡 · {itemId}</p>
    );

  type FakeObserver = { callback: () => void; observed: Set<Element>; live: boolean };
  let observers: FakeObserver[] = [];
  let originalObserver: PropertyDescriptor | undefined;
  /** 第一张读回来长了多少：它下面那一张跟着往下挪这么多。 */
  let grown = 0;

  beforeEach(() => {
    observers = [];
    grown = 0;
    pendingId = "item-9";
    originalObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class {
        fake: FakeObserver;
        constructor(callback: () => void) {
          this.fake = { callback, observed: new Set(), live: true };
          observers.push(this.fake);
        }
        observe(target: Element) {
          this.fake.observed.add(target);
        }
        unobserve(target: Element) {
          this.fake.observed.delete(target);
        }
        disconnect() {
          this.fake.live = false;
          this.fake.observed.clear();
        }
      },
    });
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.dataset.testid === "pane") return { top: 100 } as DOMRect;
      if (this.dataset.proposedItemId !== undefined) {
        // 视口坐标：滚动区滚了多少，卡就往上挪多少（不然「已经对准了」永远量不出来）。
        const index = [...document.querySelectorAll<HTMLElement>("[data-proposed-item-id]")].indexOf(this);
        const scrolled = document.querySelector<HTMLElement>('[data-testid="pane"]')?.scrollTop ?? 0;
        return { top: 400 + 500 * index + (index > 0 ? grown : 0) - scrolled } as DOMRect;
      }
      return { top: 0 } as DOMRect;
    };
  });

  afterEach(() => {
    if (originalObserver === undefined) Reflect.deleteProperty(globalThis, "ResizeObserver");
    else Object.defineProperty(globalThis, "ResizeObserver", originalObserver);
    Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
  });

  /** 滚动区的落点：第 i 张卡的顶端放在滚动区顶端（100）下方 80。 */
  const landing = (index: number) => 400 + 500 * index + (index > 0 ? grown : 0) - 100 - 80;

  function mount() {
    render(
      <div data-testid="pane" style={{ overflowY: "auto" }}>
        <CollabRound
          round={makeRound([text("先说一句。"), call(PROPOSAL), call(READ_CHAPTER), call(PROPOSAL_2), text("再说一句。")], {
            contextText: null,
          })}
          ordinal={2}
          nowTimeId="t3"
          lookups={LOOKUPS}
          renderProposedItem={CARD}
        />
      </div>,
    );
    const pane = screen.getByTestId("pane");
    let scrollTop = 0;
    const writes: number[] = [];
    Object.defineProperty(pane, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
        writes.push(value);
      },
    });
    Object.defineProperty(pane, "scrollHeight", { configurable: true, value: 5000 });
    Object.defineProperty(pane, "clientHeight", { configurable: true, value: 367 });
    return { pane, writes };
  }

  /** 点「过程」里那一步，跳回那张卡。 */
  function reveal(toolId: string) {
    fireEvent.click(processTab());
    fireEvent.click(within(document.querySelector(`[data-step="${toolId}"]`) as HTMLElement).getByRole("button"));
  }

  /** 排完版、画出来之前，浏览器回调盯着滚动区的那几个 `ResizeObserver`。 */
  function relayout(pane: HTMLElement) {
    for (const fake of observers) if (fake.live && fake.observed.has(pane)) fake.callback();
  }
  const holding = (pane: HTMLElement) => observers.some((fake) => fake.live && fake.observed.has(pane));

  it("上面那张还在读：读回来长高了就跟着再对准；读完那一次对准之后放手，之后排版再变不再拽回来", () => {
    const { pane, writes } = mount();
    reveal("t-prop2");
    expect(writes).toEqual([landing(1)]);
    // 前提：桩真的接上了、真在盯——不然下面的「不再写」是白绿。
    expect(holding(pane)).toBe(true);

    // 开始盯那一下的回调（原来「下一帧再校一次」的位置）：排版没变，不重写。
    relayout(pane);
    expect(writes).toEqual([landing(1)]);
    expect(holding(pane)).toBe(true);

    // 读回来一截（还没读完）：跟着挪。
    grown = 300;
    relayout(pane);
    expect(writes).toEqual([720, 1020]);

    // 读完了（「正在读」那一句换成了卡）、又长一截：对准最后一次，然后放手。
    document.querySelector("[data-layout-pending]")?.removeAttribute("data-layout-pending");
    grown = 571;
    relayout(pane);
    expect(writes).toEqual([720, 1020, 1291]);
    expect(holding(pane)).toBe(false);
  });

  it.each([
    ["滚轮", (pane: HTMLElement) => fireEvent.wheel(pane)],
    ["触摸", (pane: HTMLElement) => fireEvent.touchStart(pane)],
    ["按下指针", (pane: HTMLElement) => fireEvent.pointerDown(pane)],
    ["按键", (pane: HTMLElement) => fireEvent.keyDown(pane, { key: "PageDown" })],
  ])("盯着的时候作者自己动了（%s）：立刻放手，读回来之后不把他拽回那张卡", (_, handsOn) => {
    const { pane, writes } = mount();
    reveal("t-prop2");
    expect(writes).toEqual([720]);
    expect(holding(pane)).toBe(true);
    handsOn(pane);
    expect(holding(pane)).toBe(false);
    grown = 571;
    relayout(pane);
    expect(writes).toEqual([720]);
  });

  it("还在读的那一张在它下面：不等——下面的长高挪不动这一张，开始盯那一下就放手", () => {
    pendingId = "item-7";
    const { pane, writes } = mount();
    reveal("t-prop");
    expect(writes).toEqual([landing(0)]);
    expect(holding(pane)).toBe(true);
    relayout(pane);
    expect(holding(pane)).toBe(false);
  });
});

describe("一轮 · 失败与重试（D15）", () => {
  const FAILURE: ChatFailure = {
    kind: "other",
    message: "回复未完成：network error",
    remedy: "请重试；如果一直出现，请检查本机服务是否在运行。",
    disablesChat: false,
  };

  it("「请求失败」（~~无响应~~）+ 那句话 + 能做的事，「重试」按下去调 onRetry", () => {
    const onRetry = vi.fn();
    renderRound(makeRound([]), { failure: FAILURE, onRetry });
    expect(screen.getByText("请求失败")).toBeInTheDocument();
    expect(screen.getByText(FAILURE.message)).toBeInTheDocument();
    expect(screen.getByText(FAILURE.remedy as string)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("不给 onRetry（历史）就没有「重试」", () => {
    renderRound(makeRound([]), { failure: FAILURE });
    expect(screen.getByText("请求失败")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("有过程的一轮失败了：失败在回复页签里", () => {
    renderRound(makeRound([call(READ_CHAPTER)]), { failure: FAILURE, onRetry: () => {} });
    expect(replyTab()).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("请求失败")).toBeInTheDocument();
  });
});

/**
 * 「先给方向，再写全文」那几个可点的选项（T8-b，设计见
 * `docs/tasks/09-18-ai-tools-rework/design-t8-directions-first.md`）。
 *
 * 方向**不是提议**：不进变更清单、没有采纳 / 放弃、不画 diff（设计 §7）。这一节连这
 * 一条一起钉住。
 */
describe("一轮里的方向选项", () => {
  const options = () => screen.queryAllByRole("button", { name: /收在动作上|保留心理|改成对话推进/ });

  it("有 `offer_directions` 就画成可点的选项，标题和那一两句话都在", () => {
    // 变异点（第 1 刀）：有这次调用也不渲染——这一条红。
    renderRound(makeRound([text("这几个方向你挑一个："), call(DIRECTIONS)]), {
      onPickDirection: () => {},
    });

    expect(options()).toHaveLength(3);
    expect(screen.getByText("收在动作上")).toBeInTheDocument();
    expect(screen.getByText("不写心理，只留动作和对话。")).toBeInTheDocument();
    expect(screen.getByText("让两个人把这一段说出来。")).toBeInTheDocument();
  });

  it("点一个：交出去的是那一条的 id 和「按『标题』这个方向写」", () => {
    // 变异点（第 2 刀）：点了不带 id——这一条红。id 是模型认的那一格，标题是作者
    // 在对话上读得懂的那一行，两样都要。
    const picked: [DirectionPick, string][] = [];
    renderRound(makeRound([call(DIRECTIONS)]), {
      onPickDirection: (pick, said) => picked.push([pick, said]),
    });

    fireEvent.click(screen.getByText("保留心理"));
    expect(picked).toEqual([[{ kind: "offered", id: "d2" }, "按「保留心理」这个方向写"]]);
  });

  it("点过之后那一条标出来，其余仍然点得动（口径：允许改选）", () => {
    /*
      变异点（第 4 刀）：点了没有任何反馈——`aria-pressed` 那一句红。

      为什么不禁用：作者点错一个方向，禁用之后只能重开一轮把话再说一遍；改选的代价只是
      再发一句话。整块也不收起来——那几句话是他做判断的依据。
      ~~点过之后整块锁住（CONTROL 09-28）~~——CONTROL 09-28 撤回：派单时把现有规矩写错了。改回锁住，这一条红。
    */
    const picked: string[] = [];
    renderRound(makeRound([call(DIRECTIONS)]), {
      onPickDirection: (pick) => picked.push(pick.kind === "offered" ? pick.id : pick.kind),
    });

    const second = screen.getByRole("button", { name: /保留心理/ });
    fireEvent.click(second);
    expect(second).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("已按这个方向")).toBeInTheDocument();
    // 别的两条没有被标上，也没有被禁用；「其他」同样点得开。
    const third = screen.getByRole("button", { name: /改成对话推进/ });
    expect(third).toHaveAttribute("aria-pressed", "false");
    expect(third).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "其他：我自己说" })).not.toBeDisabled();

    fireEvent.click(third);
    expect(picked).toEqual(["d2", "d3"]);
    expect(third).toHaveAttribute("aria-pressed", "true");
    expect(second).toHaveAttribute("aria-pressed", "false");
  });

  it("**方向不是提议**：没有采纳 / 放弃，也不去要提议卡", () => {
    /*
      变异点（第 3 刀）：把方向渲染成提议卡——那张卡上有「应用」「放弃」，而方向不是
      能被采纳的东西（设计 §7：不进变更清单、不画 diff）。

      `renderProposedItem` 这里真传一个：它要是被叫了，说明这一次调用被当成了提议
      （`proposedItemId` 是 `null`，本来就不该走那一支）。
    */
    const asked: string[] = [];
    renderRound(makeRound([call(DIRECTIONS)]), {
      onPickDirection: () => {},
      renderProposedItem: (itemId) => {
        asked.push(itemId);
        return <button type="button">应用</button>;
      },
    });

    expect(asked).toEqual([]);
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    expect(screen.queryByRole("button", { name: "放弃" })).toBeNull();
  });

  it("这一轮没有那次调用，就一个选项都不画", () => {
    renderRound(makeRound([text("这一段我改好了。"), call(READ_CHAPTER)]), {
      onPickDirection: () => {},
    });
    expect(options()).toEqual([]);
    expect(document.querySelector("[data-directions]")).toBeNull();
  });

  it("参数坏了就整块不画，不画半个选项", () => {
    // 一条没有标题的方向点下去，发出去的是「按『』这个方向写」。
    const broken = tool("t-bad", "offer_directions", { directions: [{ id: "d1" }, { title: "没有 id" }] });
    renderRound(makeRound([call(broken)]), { onPickDirection: () => {} });
    expect(document.querySelector("[data-directions]")).toBeNull();
  });

  it("上层没接这条路（历史那一处）就不画", () => {
    renderRound(makeRound([call(DIRECTIONS)]));
    expect(options()).toEqual([]);
  });
});

/**
 * 「给方向」那一块自带的「其他：我自己说」（作者 2026-09-28：「用户可以输入自己想要的。这个参数不需要工具调用时提供，而是自带的」）。
 * 改选同方向那几项：选了「其他」之后照样能点方向，点了方向之后照样能开「其他」；每一轮、每一次给的方向都点得动。
 * ~~和这一块什么时候点得动（只在这一轮最后一次 offer_directions 而且作者还没回时；选过就不能再选）~~——CONTROL 09-28 撤回：派单时
 * 把现有规矩写错了。
 */
describe("「给方向」自带的「其他：我自己说」", () => {
  const TWO = tool("t-two", "offer_directions", {
    directions: [
      { id: "d1", title: "收在动作上", note: "不写心理，只留动作和对话。" },
      { id: "d2", title: "保留心理", note: "心理照旧，把形容词砍掉一半。" },
    ],
  });
  /** 那一块里的每一项（按屏幕上的先后），取可读名。 */
  const items = () =>
    within(document.querySelector<HTMLElement>("[data-directions]") ?? document.body)
      .getAllByRole("button")
      .filter((button) => button.closest("[data-direction-own-box]") === null)
      .map((button) => button.textContent?.replace(/\s+/g, " ").trim() ?? "");
  const own = () => screen.getByRole("button", { name: /^其他：我自己说$|^你选了：其他——/ });
  const box = () => screen.queryByRole("textbox", { name: "其他：我自己说" });
  const send = () => screen.getByRole("button", { name: "发送" });

  function open(picked: [DirectionPick, string][] = [], props: Partial<Parameters<typeof CollabRound>[0]> = {}) {
    renderRound(makeRound([text("这两个方向你挑一个："), call(TWO)]), {
      onPickDirection: (pick, said) => picked.push([pick, said]),
      ...props,
    });
    return picked;
  }

  it("AI 给 2 个方向：界面上 3 项，最后一项固定是「其他：我自己说」", () => {
    // 变异点：去掉「其他」——这一条红。
    open();
    expect(items()).toEqual([
      "收在动作上不写心理，只留动作和对话。",
      "保留心理心理照旧，把形容词砍掉一半。",
      "其他：我自己说",
    ]);
  });

  it("点开是一个框（占位「想怎么改？直接写给它」）；空着、只有空白都发不出去；写了字点「发送」，交出去的是 custom 和那段原样", () => {
    const picked = open();
    fireEvent.click(own());
    const input = box();
    if (input === null) throw new Error("点「其他」没开框");
    expect(input).toHaveAttribute("placeholder", "想怎么改？直接写给它");
    expect(own()).toHaveAttribute("aria-expanded", "true");

    expect(send()).toBeDisabled();
    fireEvent.change(input, { target: { value: "  \n  " } });
    expect(send()).toBeDisabled();
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    fireEvent.click(send());
    expect(picked).toEqual([]);

    // 原样：换行、句末的空格都不裁，不包一句「按……写」。
    const said = "别写心理了，\n让他把信直接烧掉。 ";
    fireEvent.change(input, { target: { value: said } });
    expect(send()).toBeEnabled();
    fireEvent.click(send());
    expect(picked).toEqual([[{ kind: "custom" }, said]]);
  });

  it("Esc 收起、不发，普通 Enter 也不发（是换行）；再点开字还在，Ctrl+Enter 发送", () => {
    const picked = open();
    fireEvent.click(own());
    fireEvent.change(box() as HTMLElement, { target: { value: "写短一点" } });
    fireEvent.keyDown(box() as HTMLElement, { key: "Enter" });
    fireEvent.keyDown(box() as HTMLElement, { key: "Escape" });
    expect(box()).toBeNull();
    expect(own()).toHaveAttribute("aria-expanded", "false");
    expect(picked).toEqual([]);

    fireEvent.click(own());
    fireEvent.keyDown(box() as HTMLElement, { key: "Enter", ctrlKey: true });
    expect(picked).toEqual([[{ kind: "custom" }, "写短一点"]]);
  });

  it("⌘+Enter 发送", () => {
    const picked = open();
    fireEvent.click(own());
    fireEvent.change(box() as HTMLElement, { target: { value: "再短一点" } });
    fireEvent.keyDown(box() as HTMLElement, { key: "Enter", metaKey: true });
    expect(picked).toEqual([[{ kind: "custom" }, "再短一点"]]);
  });

  /** 输入法选字时的键是给输入法的（`ime.ts`）：⌘+Enter 不发、Esc 不收框；~~只认 `isComposing`~~——Safari 那一下只剩 keyCode 229。 */
  it.each(COMPOSING)("输入法选字时（%s）⌘+Enter 不发、Esc 不收框；不带选字标记的 ⌘+Enter 照发", (_name, composing) => {
    const picked = open();
    fireEvent.click(own());
    fireEvent.change(box() as HTMLElement, { target: { value: "再短一点" } });

    fireEvent.keyDown(box() as HTMLElement, { key: "Enter", metaKey: true, ...composing });
    fireEvent.keyDown(box() as HTMLElement, { key: "Escape", ...composing });
    expect(picked).toEqual([]);
    expect(box()).toHaveValue("再短一点");

    fireEvent.keyDown(box() as HTMLElement, { key: "Enter", metaKey: true });
    expect(picked).toEqual([[{ kind: "custom" }, "再短一点"]]);
  });

  it("发出去之后：那一项换成「你选了：其他——前一截」，框收起；方向照样点得动，点了记号就挪过去（改选）", () => {
    // ~~整块锁住——方向和「其他」都不能再选~~：CONTROL 09-28 撤回（派单时把现有规矩写错了）。改回锁住，这一条红。
    const picked = open();
    fireEvent.click(own());
    const said = "别写心理了，让他把信直接烧掉，火光照见那一行小字。";
    fireEvent.change(box() as HTMLElement, { target: { value: said } });
    fireEvent.click(send());

    expect(own()).toHaveTextContent("你选了：其他——别写心理了，让他把信直接烧掉，火光照见那…");
    expect(own()).toHaveAttribute("aria-pressed", "true");
    expect(box()).toBeNull();

    const second = screen.getByRole("button", { name: /保留心理/ });
    expect(second).toBeEnabled();
    fireEvent.click(second);
    expect(second).toHaveAttribute("aria-pressed", "true");
    expect(own()).toHaveTextContent(/^其他：我自己说$/);
    expect(own()).toHaveAttribute("aria-pressed", "false");
    expect(picked).toEqual([
      [{ kind: "custom" }, said],
      [{ kind: "offered", id: "d2" }, "按「保留心理」这个方向写"],
    ]);
  });

  it("「其他」发过一次之后再点开：框是空的，另写一句再发", () => {
    const picked = open();
    fireEvent.click(own());
    fireEvent.change(box() as HTMLElement, { target: { value: "写短一点" } });
    fireEvent.click(send());
    fireEvent.click(own());
    expect(box()).toHaveValue("");
    fireEvent.change(box() as HTMLElement, { target: { value: "还是长一点吧" } });
    fireEvent.click(send());
    expect(own()).toHaveTextContent(/^你选了：其他——还是长一点吧$/);
    expect(picked).toEqual([
      [{ kind: "custom" }, "写短一点"],
      [{ kind: "custom" }, "还是长一点吧"],
    ]);
  });

  it("短的那段整句摆出来，不接「…」", () => {
    open();
    fireEvent.click(own());
    fireEvent.change(box() as HTMLElement, { target: { value: "写短一点" } });
    fireEvent.click(send());
    expect(own()).toHaveTextContent(/^你选了：其他——写短一点$/);
  });

  it("点了一个方向之后，照样能开「其他」、写一句发出去（改选）", () => {
    // ~~点了一个方向之后，「其他」也点不开~~：CONTROL 09-28 撤回（派单时把现有规矩写错了）。改回锁住，这一条红。
    const picked = open();
    fireEvent.click(screen.getByRole("button", { name: /保留心理/ }));
    expect(own()).toBeEnabled();
    fireEvent.click(own());
    fireEvent.change(box() as HTMLElement, { target: { value: "两个都不要，写成回忆" } });
    fireEvent.click(send());
    expect(screen.getByRole("button", { name: /保留心理/ })).toHaveAttribute("aria-pressed", "false");
    expect(own()).toHaveAttribute("aria-pressed", "true");
    expect(picked).toEqual([
      [{ kind: "offered", id: "d2" }, "按「保留心理」这个方向写"],
      [{ kind: "custom" }, "两个都不要，写成回忆"],
    ]);
  });

  it("一轮里给了两次方向：两块都点得动", () => {
    // ~~只有最后那一块点得动~~：CONTROL 09-28 撤回（派单时把现有规矩写错了）。改回「只有最后一次」，这一条红。
    const picked: [DirectionPick, string][] = [];
    renderRound(makeRound([call(DIRECTIONS), text("换一组："), call(TWO)]), {
      onPickDirection: (pick, said) => picked.push([pick, said]),
    });
    const [first, second] = [...document.querySelectorAll<HTMLElement>("[data-directions]")];
    for (const button of within(first).getAllByRole("button")) expect(button).toBeEnabled();
    for (const button of within(second).getAllByRole("button")) expect(button).toBeEnabled();
    fireEvent.click(within(first).getByRole("button", { name: /改成对话推进/ }));
    fireEvent.click(within(second).getByRole("button", { name: /收在动作上/ }));
    expect(picked).toEqual([
      [{ kind: "offered", id: "d3" }, "按「改成对话推进」这个方向写"],
      [{ kind: "offered", id: "d1" }, "按「收在动作上」这个方向写"],
    ]);
  });
});

/**
 * 「回复」页签上正文的两件事，**分成两条判据**。
 *
 * 作者 2026-09-20：「回复点开现在怎么没有正文，只有 proposal 了？」——去他那本书的记录
 * 里捞出来了（只读）：那一轮 `messages_json` 是 `[]`，`tool_call` 有 42 条。也就是模型
 * 那一轮只调了工具、没留下正文，前端没有 `text` 段可画。
 *
 * **两件事必须分开问**：「有正文时画得出来」和「没有正文时别是一片空白」。合成一条的话，
 * 哪天正文真的画丢了，兜底那句会把它盖过去——屏幕上看着「有话说」，实际正文没了。
 */
describe("回复 · 正文与兜底是两件事", () => {
  it("有正文时看得见那段字", () => {
    renderRound(makeRound([text("这一章和前面对得上。"), call(READ_CHAPTER)]));

    // 断的是**内容**，不是元素在不在：元素在、字丢了，也是作者说的那件事。
    expect(screen.getByText("这一章和前面对得上。")).toBeInTheDocument();
    // 有正文时不该再冒出那句兜底。
    expect(document.querySelector("[data-reply-silent]")).toBeNull();
  });

  it("一句正文都没有、只读了几样（一条没提）时，给一句兜底「没有说明」，不说「只提了改动」，也不是一片空白", () => {
    renderRound(makeRound([call(READ_CHAPTER)]));

    const silent = document.querySelector("[data-reply-silent]");
    expect(silent, "那一轮没有正文，屏幕上却什么都不说").not.toBeNull();
    expect(silent?.textContent).toBe("这一轮没有说明。");
  });

  it("一句正文都没有、真记下了提议：说「只提了改动」", () => {
    renderRound(makeRound([call(READ_CHAPTER), call(PROPOSAL)]));

    expect(document.querySelector("[data-reply-silent]")?.textContent).toBe("这一轮只提了改动，没有说明。");
  });

  it("失败了、一条没提（读完就断了线，WRAPUP 修 1）：不说兜底那一句，只留底下「请求失败」那一块", () => {
    const failure = { kind: "other", message: "Server disconnected without sending a response", remedy: null, detail: null } as unknown as ChatFailure;
    renderRound(makeRound([call(READ_CHAPTER)]), { failure });

    expect(document.querySelector("[data-reply-silent]")).toBeNull();
    expect(document.querySelector("[data-round-failure]")).not.toBeNull();
    // 读回来的失败那一轮（`failed`，这一次的 `failure` 不在了）也一样不说。
    cleanup();
    renderRound(makeRound([call(READ_CHAPTER)], { failed: true }));
    expect(document.querySelector("[data-reply-silent]")).toBeNull();
  });

  it("失败了、但已经记下了提议：照旧说「只提了改动」（那几条是真的，卡在上面）", () => {
    const failure = { kind: "other", message: "断了", remedy: null, detail: null } as unknown as ChatFailure;
    renderRound(makeRound([call(PROPOSAL)]), { failure });

    expect(document.querySelector("[data-reply-silent]")?.textContent).toBe("这一轮只提了改动，没有说明。");
  });

  it("只有一个空正文段时，照样给那句兜底", () => {
    /*
      CONTROL 2026-09-20 核出来的那处洞：`rounds.ts` 的 `segmentsOf` 对空文本段**照收
      不滤**，于是一个 `text: ""` 的段两头落空——兜底因为「有 text 段」不出现，而
      `<Markdown text="" />` 又画不出东西，屏幕还是那一片空白。

      判据问的是**作者眼前有没有一句人话**，所以既要「兜底出现了」，也要「屏幕上确实
      没有别的正文」：只断前一句的话，把渲染那一圈整个删掉这条也绿。
    */
    renderRound(makeRound([text("   \n  "), call(READ_CHAPTER)]));

    const silent = document.querySelector("[data-reply-silent]");
    expect(silent, "那一段正文是空的，屏幕上却什么都不说").not.toBeNull();
    expect(silent?.textContent).toBe("这一轮没有说明。");
  });

  it("「读不出来」那一档不套用兜底 —— 那是另一件事，它自己有话说", () => {
    renderRound(makeRound([call(READ_CHAPTER)], { answerUnavailable: true }));

    /*
      `answerUnavailable` 说的是「记录是更新的 schema 写的，这一版解不动」，屏幕上已经
      有一句专门的话。再叠一句「只提了改动」会把两件相反的事说成同一件。
    */
    expect(screen.getByText(/这一轮的回答读不出来/)).toBeInTheDocument();
    expect(document.querySelector("[data-reply-silent]")).toBeNull();
  });
});

describe("哪几条合成一行（`groupProposals`，纯函数）", () => {
  const proposed = (id: string, itemId: string, kind: string | null): RoundSegment => ({
    kind: "tool",
    tool: tool(id, "propose_something", {}, { proposedItemId: itemId, proposedKind: kind }),
  });
  const categoryOf = (kind: string) => (kind === "material.add" ? "新资料卡" : null);

  it("同一类两条以上才合，挂在第一条上；同一个 id 的段出现两次只算一次；没有类名、没有 kind 的不合", () => {
    const { rows, folded } = groupProposals(
      [
        proposed("a", "m1", "material.add"),
        { kind: "text", text: "中间一句话" },
        proposed("b", "t1", "text.replace"),
        proposed("c", "m2", "material.add"),
        proposed("d", "m2", "material.add"),
        proposed("e", "x1", null),
      ],
      categoryOf,
    );
    expect([...rows.entries()]).toEqual([["m1", { category: "新资料卡", itemIds: ["m1", "m2"] }]]);
    expect([...folded]).toEqual(["m2"]);
  });
});

/**
 * 卡片从上往下的先后（`cardOrderOf`）：live 队列照它排（作者 2026-09-27：「live mode队列为什么不按照输出的顺序显示？」）。它得和
 * `Reply` 的摆法一模一样——按段流走，合成那一行挂在它第一条的位置整串排出，后面那几条的位置不留。
 */
describe("卡片从上往下的先后（`cardOrderOf`，纯函数）", () => {
  const proposed = (id: string, itemId: string, kind: string | null): RoundSegment => ({
    kind: "tool",
    tool: tool(id, "propose_something", {}, { proposedItemId: itemId, proposedKind: kind }),
  });
  const categoryOf = (kind: string) => (kind === "material.add" ? "新资料卡" : null);

  it("没合的照段流；合成的那一行在它第一条的位置整串排出，后面那几条不再占位；重放的段只算一次；不是提议的段不算", () => {
    const segments: RoundSegment[] = [
      { kind: "text", text: "先说一句" },
      proposed("a", "t1", "text.replace"),
      proposed("b", "m1", "material.add"),
      { kind: "tool", tool: tool("r", "read_chapter", {}) },
      proposed("c", "t2", "text.replace"),
      proposed("d", "m2", "material.add"),
      proposed("e", "m2", "material.add"),
      proposed("f", "t3", "text.replace"),
    ];
    const groups = groupProposals(segments, categoryOf);
    // 段流里是 t1 m1 t2 m2 t3；资料卡那两条合成一行挂在 m1 的位置上。
    expect(cardOrderOf(segments, groups)).toEqual(["t1", "m1", "m2", "t2", "t3"]);
  });

  it("同一处那一行同样挂在第一条的位置整串排出", () => {
    const segments: RoundSegment[] = [
      proposed("a", "t1", "text.replace"),
      proposed("b", "t2", "text.replace"),
      proposed("c", "t3", "text.replace"),
    ];
    const groups = groupProposals(segments, () => null, [["t1", "t3"]]);
    expect(cardOrderOf(segments, groups)).toEqual(["t1", "t3", "t2"]);
  });

  it("什么都不合的时候就是段流里提议的先后", () => {
    const segments: RoundSegment[] = [proposed("a", "c", "text.replace"), proposed("b", "a", "text.replace"), proposed("c", "b", null)];
    expect(cardOrderOf(segments, groupProposals(segments, () => null))).toEqual(["c", "a", "b"]);
  });
});

describe("一轮 · 用的模型、用了多少（作者 10-15）", () => {
  const USAGE = {
    requests: 2,
    inputTokens: 12_345,
    outputTokens: 80,
    cacheReadTokens: 10_000,
    cacheWriteTokens: null,
    elapsedMs: 4_200,
    firstTokenMs: 1_200,
    tps: 26.7,
  };
  const MODEL = { profileName: null, model: "model-a", reasoningEffort: "xhigh", sentEfforts: ["high"], responded: [{ name: "served-x", requests: 2 }] };

  it("右上角是用的模型（选的和实际的不一样两个都写，思考深度被退档也写）；最下面一行是 ↑ ↓ 缓存 耗时 TPS，不知道的那一格（写缓存）不画", () => {
    const { container } = renderRound(makeRound([text("答")], { usage: USAGE, model: MODEL }));
    expect(container.querySelector("[data-round-model]")?.textContent).toBe("选的 model-a · 实际 served-x · 选 xhigh · 实发 high");
    const cells = [...container.querySelectorAll("[data-round-usage] [data-usage-cell]")].map((one) => one.textContent);
    // 26.7 在 10 以上取整（`formatTps`）。
    expect(cells).toEqual(["↑ 12.3k", "↓ 80", "缓存 读 10.0k", "4.2 s", "27 tok/s"]);
    expect(container.querySelector('[data-usage-cell="elapsed"]')?.getAttribute("title")).toBe("这一轮从发出到结束 4.2 s，首字 1.2 s");
  });

  /*
    窄侧栏（作者 10-27：「第 1 轮 · 第1章 第十四级台阶与公款报销 · 刚刚 会超过容器，模型名 gemini-4-argon 会挤压到极大的高度」；单子
    order-fe-round-head-narrow）：只有章名那一段能缩、缩了截，`title` 看全名；轮次、时间不缩；模型名不折、截了也看得到全名。jsdom 量不出宽，这里认的是
    排法本身（类名、`title`），挤的时候长什么样由 e2e `round-head.spec.ts` 量。
  */
  it("抬头的排法：章名那一段能缩、截成省略号、title 是全名；轮次、时间不缩；模型名那一格不折行、title 是全名", () => {
    const createdAt = new Date(Date.now() - 2 * 60_000).toISOString();
    const { container } = renderRound(
      makeRound([text("答")], { model: MODEL, createdAt, focus: { kind: "chapter", id: "c3" } }),
      { showFocus: true },
    );
    const classes = (selector: string) => [...(container.querySelector(selector)?.classList ?? [])];
    const focus = container.querySelector("[data-round-focus]") as HTMLElement;
    expect(focus.textContent).not.toBe("");
    expect(focus.getAttribute("title")).toBe(focus.textContent);
    expect(classes("[data-round-focus]")).toEqual(expect.arrayContaining(["min-w-0", "overflow-hidden", "text-ellipsis", "whitespace-nowrap"]));
    expect(classes("[data-round-focus]")).not.toContain("shrink-0");
    for (const fixed of ["[data-round-ordinal]", "[data-round-time]"]) expect(classes(fixed)).toContain("shrink-0");
    const model = container.querySelector("[data-round-model]") as HTMLElement;
    expect(model.getAttribute("title")).toBe(model.textContent);
    expect(classes("[data-round-model]")).toEqual(expect.arrayContaining(["whitespace-nowrap", "overflow-hidden", "text-ellipsis"]));
    expect(classes("[data-round-model]").some((name) => name.includes("overflow-wrap"))).toBe(false);
    // 字照旧连得起来：「第 2 轮 · 钉在哪 · 2 分钟前」。
    expect(container.querySelector("[data-round-lead]")?.textContent).toBe(`第 2 轮 · ${focus.textContent} · 2 分钟前`);
  });

  it("模型名在「第 N 轮 · 时间」那一行右边（作者 10-16），有页签的那一轮页签那一行没有，整张卡只有这一处", () => {
    const createdAt = new Date(Date.now() - 2 * 60_000).toISOString();
    const { container } = renderRound(makeRound([call(READ_CHAPTER), text("答")], { model: MODEL, createdAt }));
    const tags = container.querySelectorAll("[data-round-model]");
    expect(tags).toHaveLength(1);
    const head = container.querySelector("[data-round-head]");
    expect(head?.contains(tags[0])).toBe(true);
    expect(head?.textContent).toContain("第 2 轮 · 2 分钟前");
    expect(screen.getByRole("tablist").parentElement?.querySelector("[data-round-model]")).toBeNull();
    // 没有页签的那一轮也一样在抬头那一行。
    cleanup();
    const plain = renderRound(makeRound([text("答")], { model: MODEL }));
    expect(plain.container.querySelector("[data-round-head] [data-round-model]")).not.toBeNull();
    expect(plain.container.querySelectorAll("[data-round-model]")).toHaveLength(1);
  });

  it("从存档推的老轮次（作者 10-16）：右上角是回包里说的模型名，最下面一行只有 ↑ ↓ 缓存，没有耗时、TPS，不写 0 / NaN", () => {
    const archivedUsage = { requests: 3, inputTokens: 2_400, outputTokens: 55, cacheReadTokens: 1_800, cacheWriteTokens: 500, elapsedMs: null, firstTokenMs: null, tps: null };
    const archivedModel = { profileName: null, model: null, reasoningEffort: null, sentEfforts: [],
                            responded: [{ name: "deepseek-flash", requests: 2 }, { name: "claude-opus-5-5", requests: 1 }] };
    const { container } = renderRound(makeRound([text("答")], { usage: archivedUsage, model: archivedModel }));
    expect(container.querySelector("[data-round-model]")?.textContent).toBe("deepseek-flash、claude-opus-5-5");
    const cells = [...container.querySelectorAll("[data-round-usage] [data-usage-cell]")].map((one) => one.textContent);
    expect(cells).toEqual(["↑ 2.4k", "↓ 55", "缓存 读 1.8k / 写 500"]);
    expect(container.querySelector('[data-usage-cell="elapsed"]')).toBeNull();
    expect(container.querySelector('[data-usage-cell="tps"]')).toBeNull();
    expect(container.querySelector("[data-round-usage]")?.textContent).not.toMatch(/NaN|undefined/);
  });

  it("这两样都没有（存档里也推不出来的老轮次）：右上角、最下面那一行都不画", () => {
    const { container } = renderRound(makeRound([text("答")]));
    expect(container.querySelector("[data-round-model]")).toBeNull();
    expect(container.querySelector("[data-round-usage]")).toBeNull();
  });

  it("这一轮还在跑、还没有进行中那一份：库里那一份不画（数还没定）", () => {
    const { container } = renderRound(makeRound([text("答")], { usage: USAGE, running: true }));
    expect(container.querySelector("[data-round-usage]")).toBeNull();
  });

  describe("进行中那一行（作者 10-16：一直更新）", () => {
    const LIVE = {
      seq: 1,
      usage: {
        requests: 1, inputTokens: 1_100_000, outputTokens: 1_100, cacheReadTokens: 1_100_000, cacheWriteTokens: null,
        elapsedMs: 100_000, firstTokenMs: 60_000, tps: null, outputEstimated: true,
      },
      model: { profileName: null, model: "model-a", reasoningEffort: null, sentEfforts: [], responded: [] },
      writer: null,
    };
    const liveCells = (container: HTMLElement) =>
      [...container.querySelectorAll("[data-round-usage-live] [data-usage-cell]")].map((one) => one.textContent);

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("还在跑：一开始就摆出来，耗时每秒往前走；↓ 里有估的那一截写「约」；模型一开始就在抬头那一行", () => {
      const { container } = renderRound(makeRound([text("答到一半")], { running: true, live: LIVE }));
      expect(liveCells(container)).toEqual(["↑ 1.1M", "↓ 约 1.1k", "缓存 读 1.1M", "1 min 40 s", "约 28 tok/s"]);
      expect(container.querySelector("[data-round-head] [data-round-model]")?.textContent).toBe("model-a");
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      // 1 min 45 s；1100 ÷ 45 秒 = 24.4 → 24。
      expect(liveCells(container)).toEqual(["↑ 1.1M", "↓ 约 1.1k", "缓存 读 1.1M", "1 min 45 s", "约 24 tok/s"]);
    });

    it("新来一份真数：「约」去掉，从那一份重新起算", () => {
      const { container, rerender } = renderRound(makeRound([text("答")], { running: true, live: LIVE }));
      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      const real = { ...LIVE, seq: 2, usage: { ...LIVE.usage, outputTokens: 1_200, elapsedMs: 104_000, outputEstimated: false } };
      rerender(<CollabRound round={makeRound([text("答")], { running: true, live: real })} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} />);
      expect(liveCells(container)).toEqual(["↑ 1.1M", "↓ 1.2k", "缓存 读 1.1M", "1 min 44 s", "27 tok/s"]);
    });

    it("停掉 / 出错（不在跑了）：定在那一刻，耗时不再走；要回来那一份之后换成它", () => {
      const { container, rerender } = renderRound(makeRound([text("答")], { running: true, live: LIVE }));
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      rerender(<CollabRound round={makeRound([text("答")], { running: false, live: LIVE })} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} />);
      const stopped = liveCells(container);
      expect(stopped[3]).toBe("1 min 42 s");
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(liveCells(container)).toEqual(stopped);
      // 要回来那一份（库里那一份）：换成它，不再是进行中那一行。
      rerender(<CollabRound round={makeRound([text("答")], { running: false, live: LIVE, usage: USAGE })} ordinal={2} nowTimeId="t3" lookups={LOOKUPS} />);
      expect(container.querySelector("[data-round-usage-live]")).toBeNull();
      expect([...container.querySelectorAll("[data-round-usage] [data-usage-cell]")].map((one) => one.textContent)).toEqual([
        "↑ 12.3k", "↓ 80", "缓存 读 10.0k", "4.2 s", "27 tok/s",
      ]);
    });
  });

  it("停掉的那一轮照样有那一行：token 不知道时只剩耗时", () => {
    const stoppedUsage = { ...USAGE, inputTokens: null, outputTokens: null, cacheReadTokens: null, tps: null };
    const { container } = renderRound(makeRound([text("说到一半")], { usage: stoppedUsage, stopped: true }));
    expect(container.querySelector("[data-round-stopped]")).not.toBeNull();
    const cells = [...container.querySelectorAll("[data-round-usage] [data-usage-cell]")].map((one) => one.textContent);
    expect(cells).toEqual(["4.2 s"]);
  });
});
