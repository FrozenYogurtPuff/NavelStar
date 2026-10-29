import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { copyText } from "../copy";
import { CopyButton } from "../CopyButton";
import { revealProposedItem } from "../agent/CollabRound";
import { liveThenTargetOf } from "../liveThen";
import { work as fixtureWork } from "../fixture";
import { manuscriptParagraphRanges } from "../manuscript";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread } from "../test-setup";
import type { Work } from "../types";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/*
  「复制全部」那一颗（作者 10-28：「所有的卡片，所有交接单，所有的用户气泡右下角，所有的AI回答右下角，所有正文工具栏，都要添加一个复制全部的icon……历史版本的
  卡片点击复制时，行为也要正常。如A改为B的正文，目前版本为C，点击A改B卡片显示的是A和B的diff，此时复制得到的是B。」；单子 order-fe-copy-everywhere）。

  从真挂载点画（`VariantA` + 真的协作栏 + 真的提议卡，网络换成桩，同 `settled-cards.test.tsx`），**两个模块探针**：
  - `copyText` 换成 `vi.fn`——每一处点下去调的是不是全应用那一个复制函数、交进去的是什么字；某一处另写一份（直接 `navigator.clipboard.writeText`）它就没被调；
  - `CopyButton` 包成 `vi.fn`——每一处画的是不是那一个组件（扫一遍名字）。
  交接单、历史版本那两处在 `HandoffDialog.test.tsx` / `HistoryPanel.test.tsx`。
*/
vi.mock("../copy", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("../CopyButton", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../CopyButton")>();
  return { ...actual, CopyButton: vi.fn(actual.CopyButton) };
});
/*
  已处理的卡 ↗（作者 10-29，单子 order-fe-card-jump-diff）两个模块探针：走的是「查看历史修改」那一路（`liveThenTargetOf`，真实现照跑），不是在侧栏里滚到它
  （`revealProposedItem`，同样包真实现）。
*/
vi.mock("../liveThen", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../liveThen")>();
  return { ...actual, liveThenTargetOf: vi.fn(actual.liveThenTargetOf) };
});
vi.mock("../agent/CollabRound", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/CollabRound")>();
  return { ...actual, revealProposedItem: vi.fn(actual.revealProposedItem) };
});

afterEach(() => {
  restoreScrollProbe();
  vi.mocked(copyText).mockClear();
  vi.mocked(CopyButton).mockClear();
  vi.restoreAllMocks();
});

const chapter3 = (() => {
  const found = fixtureWork.chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

/** A → B 采纳了以后作者又改成了 C：书里现在是 C，卡上画的是记下的 A → B，复制得 B。 */
const A = "浆色也对不上";
const B = "浆色怎么也仿不出来";
const C = "浆色到底差在哪里";
const adoptedChapter3 = chapter3.replace(A, B);
const at = adoptedChapter3.indexOf(B);
const nowChapter3 = adoptedChapter3.replace(B, C);

/** 删第 2 段（段号那一路，`delete_from` / `delete_to`）：复制得那一段。 */
const paragraph2 = (() => {
  const range = manuscriptParagraphRanges(nowChapter3)[1];
  return nowChapter3.slice(range.from, range.to);
})();

const work: Work = {
  ...fixtureWork,
  chapters: fixtureWork.chapters.map((one) => (one.id === "c3" ? { ...one, text: nowChapter3 } : one)),
};

const common = { variantIndex: 1, editedByAuthor: false };

const adoptedProse: ChangeItemView = {
  ...common,
  id: "a",
  versionRootId: "a",
  versionNumber: 1,
  setId: "s1",
  position: 0,
  kind: "text.replace",
  target: { chapter_id: "c3", anchor: A },
  payload: { text: B },
  rationale: "仿不出来更顺",
  base: { exists: true, chapter_id: "c3", text: chapter3 },
  variantGroup: "g-a",
  status: "adopted",
  application: {
    kind: "chapter",
    chapterId: "c3",
    before: A,
    after: B,
    contextBefore: adoptedChapter3.slice(Math.max(0, at - 20), at),
    contextAfter: adoptedChapter3.slice(at + B.length, at + B.length + 20),
  },
};

const pendingDelete: ChangeItemView = {
  ...common,
  id: "d",
  versionRootId: "d",
  versionNumber: 1,
  setId: "s2",
  position: 0,
  kind: "text.replace",
  target: { chapter_id: "c3", delete_from: 2, delete_to: 2, head: paragraph2.slice(0, 12) },
  payload: { text: "" },
  rationale: "这一段多余",
  base: { exists: true, chapter_id: "c3", text: nowChapter3 },
  variantGroup: "g-d",
  status: "pending",
};

const pendingConcept: ChangeItemView = {
  ...common,
  id: "k",
  versionRootId: "k",
  versionNumber: 1,
  setId: "s3",
  position: 0,
  kind: "card.add",
  target: { kind: "concept", id: "k-new" },
  payload: { id: "k-new", title: "巡夜司主簿", type: "人物", description: "管名册的人。\n夜里也在。", exists_from: null, exists_until: null },
  rationale: "名册要有人管",
  base: {},
  variantGroup: "g-k",
  status: "pending",
};

const TOOL_OF: Record<string, string> = { "text.replace": "propose_text_change", "card.add": "propose_card" };

/** 第一轮 AI 说的话：粗体、行内代码、列表、链接、小标题——复制得到的是画出来的字，记号一个不带。 */
const SAID = "**沈砚**的信有两处要改：\n\n- 第一处：`浆色`\n- 第二处：[北衙旧档](https://example.com/a)\n\n## 收尾\n就这样。";
const SAID_PLAIN = "沈砚的信有两处要改：\n\n• 第一处：浆色\n• 第二处：北衙旧档 https://example.com/a\n\n收尾\n\n就这样。";
/** 第一轮作者那句：原样，含换行。 */
const ASKED = "请改这一段\n顺便看看信封";

function stub(items: ChangeItemView[]) {
  const sets: ChangeSetView[] = items.map((item, index) => ({
    id: item.setId,
    threadId: "chapter:c3",
    roundId: `r${index + 1}`,
    createdAt: `2026-09-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          rounds: items.map((item, index) => ({
            id: `stored-round-${index}`,
            userMessage: index === 0 ? ASKED : `第 ${index + 1} 轮`,
            assistantText: index === 0 ? SAID : "提好了。",
            toolCalls: [{ name: TOOL_OF[item.kind], args: {}, result: { message: "已记入清单第 1 条", item } }],
          })),
        });
      }
      if (url.includes("/agent/chat")) return json({});
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: 1 });
    }),
  );
}

function open(): () => Session {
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
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const card = (itemId: string) => {
  const found = sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
  if (found === null) throw new Error(`卡 ${itemId} 不在`);
  return found;
};
const firstRound = () => sidebar().querySelector<HTMLElement>('[data-collab-view="live"] article[data-round-index="0"]') as HTMLElement;

/** 点那一颗，交回这一下交给复制函数的字。 */
async function copied(button: Element): Promise<string> {
  vi.mocked(copyText).mockClear();
  await act(async () => fireEvent.click(button));
  expect(copyText).toHaveBeenCalledTimes(1);
  return vi.mocked(copyText).mock.calls[0][0];
}

async function ready() {
  stub([structuredClone(adoptedProse), structuredClone(pendingDelete), structuredClone(pendingConcept)]);
  const session = open();
  await waitFor(() => expect(card("a").querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"));
  await waitFor(() => expect(card("d")).not.toBeNull());
  await waitFor(() => expect(card("k")).not.toBeNull());
  return session;
}

describe("每一处都画了那一颗（`CopyButton`），点下去都调那一个复制函数（`copyText`）", () => {
  it("扫一遍：提议卡、作者气泡、AI 回答、正文工具栏都有，名字说复制的是什么", async () => {
    await ready();
    const labels = new Set(vi.mocked(CopyButton).mock.calls.map(([props]) => props.label));
    for (const label of ["复制这条提议", "复制这句话", "复制 AI 的回答", "复制本章全文"]) expect(labels.has(label), label).toBe(true);
    // 每一张提议卡卡头都有：已采纳的、待处理的、删正文的、新设定卡。
    for (const id of ["a", "d", "k"]) {
      expect(within(card(id)).getByRole("button", { name: "复制这条提议" }), id).toBeInTheDocument();
    }
  });
});

describe("复制的字对", () => {
  it("提议 A → B、书里现在是 C（采纳以后作者又改过）：卡上画的是 A → B，复制得到 B，不是 C", async () => {
    await ready();
    expect(nowChapter3).toContain(C);
    expect(nowChapter3).not.toContain(B);
    const text = await copied(within(card("a")).getByRole("button", { name: "复制这条提议" }));
    expect(text).toBe(B);
    expect(text).not.toContain(C);
  });

  it("删正文（第 2 段）：复制得到要删掉的那一段", async () => {
    await ready();
    expect(await copied(within(card("d")).getByRole("button", { name: "复制这条提议" }))).toBe(paragraph2.replace(/\n+$/, ""));
  });

  it("新设定卡：第一行标题，下面一格一行「格子：值」，同卡上那几格；空的格子不出（卡上画「（无）」的登场、退场时间）", async () => {
    await ready();
    // 卡上照旧画那两格「（无）」，只是复制里不出（CONTROL 10-29，单子 order-fe-copy-everywhere-fix1 第 1 条）。
    fireEvent.click(card("k").querySelector("[data-card-expand]") as HTMLElement);
    expect(card("k").textContent).toContain("登场时间（无）");
    const text = await copied(within(card("k")).getByRole("button", { name: "复制这条提议" }));
    expect(text).toBe("巡夜司主簿\n分类：人物\n标题：巡夜司主簿\n描述：管名册的人。\n夜里也在。");
    expect(text).not.toContain("（无）");
  });

  it("作者气泡：原样那句话（换行照留），不含引用块", async () => {
    await ready();
    expect(await copied(within(firstRound()).getByRole("button", { name: "复制这句话" }))).toBe(ASKED);
  });

  it("AI 回答：画出来的字（粗体、代码、链接、小标题、列表的记号一个不带，段落之间空一行），不含提议卡上的字", async () => {
    await ready();
    const button = firstRound().querySelector("[data-round-foot] [data-copy-button]") as HTMLElement;
    expect(button).toHaveAccessibleName("复制 AI 的回答");
    const text = await copied(button);
    expect(text).toBe(SAID_PLAIN);
    for (const mark of ["**", "`", "](", "## ", "- "]) expect(text, mark).not.toContain(mark);
    expect(text).not.toContain(B);
  });

  /*
   * 作者 10-29：「合并成一个吧……没有选中的时候，默认复制全部。」（单子 order-fe-copy-everywhere-fix2；~~「复制本章全文」另一颗、复制选区那一颗自己写~~）
   * 工具栏里名字「复制」开头的只一颗，是那一个组件；选着一段复制那一段，没选复制全文。
   */
  it("正文工具栏：只一颗复制（`CopyButton`）；没选复制这一章此刻编辑器里的全文（含没存下去的字），选着一段复制那一段", async () => {
    const session = await ready();
    const typed = `${nowChapter3}\n他把灯芯又挑了一次。`;
    act(() => session().setDraftText("c3", typed));
    const toolbar = screen.getByRole("toolbar", { name: "正文编辑" });
    const copies = () =>
      within(toolbar)
        .getAllByRole("button")
        .filter((node) => (node.getAttribute("aria-label") ?? "").startsWith("复制"));
    /** 工具栏里那一颗（点过以后名字是「已复制」，按名字认不出它，按记号认）。 */
    const copyKey = () => {
      const found = toolbar.querySelectorAll("[data-copy-button]");
      expect(found).toHaveLength(1);
      return found[0];
    };
    expect(copies()).toHaveLength(1);
    expect(copies()[0]).toBe(copyKey());
    expect(copyKey()).toHaveAccessibleName("复制本章全文");
    expect(await copied(copyKey())).toBe(typed);

    vi.mocked(CopyButton).mockClear();
    const from = typed.indexOf(C);
    act(() => session().setSelection({ from, to: from + C.length, text: C, paragraphIndex: 1 }));
    // 刚点过还停在 ✓「已复制」：名字看那一个组件这一拍拿到的 `label`。
    const labels = vi.mocked(CopyButton).mock.calls.map(([props]) => props.label);
    expect(labels).toContain("复制选中的字（⌘C）");
    expect(labels).not.toContain("复制本章全文");
    expect(await copied(copyKey())).toBe(C);
  });
});

/*
  点卡身改成展开 / 收起，原来点卡身做的那件事挪到卡头 ↗（作者 10-28：「点击卡片的逻辑改为展开/收起。卡片原来点击会定位的行为，改为卡片右上角添加一个
  跳转按钮，类似 ↗」）：待处理的 ↗ 进预览（`actions.preview.toggle`，正文换成「正文预览」），已处理的 ↗ 进 live 看它当时的改动（`actions.preview.recall`，
  作者 10-29；~~在侧栏里滚到它、闪一下（`reveal` → `flashRing`）~~）。jsdom 没有 Web Animations：闪那一圈记下闪在谁身上（同 `proposal-groups.test.tsx`），
  问的是「不闪」。
*/
describe("点卡身展开 / 收起；卡头 ↗ 做原来点卡身那一件", () => {
  let animated: Element[] = [];
  const probeFlash = () => {
    animated = [];
    Element.prototype.animate = function animate(this: Element) {
      animated.push(this);
      return {} as Animation;
    } as unknown as Element["animate"];
  };
  afterEach(() => {
    delete (Element.prototype as { animate?: unknown }).animate;
  });
  const shell = (itemId: string) => sidebar().querySelector(`[data-proposed-item-id="${itemId}"]`);
  const expandButton = (itemId: string) => card(itemId).querySelector("[data-card-expand]") as HTMLElement;

  it("卡头右侧从左到右「复制」「↗」；待处理的 ↗ 悬停「在正文里看这一处」，已处理的「查看历史修改」（~~「滚到这条」~~）", async () => {
    await ready();
    const tools = (itemId: string) =>
      [...(card(itemId).querySelector("[data-card-tools]") as HTMLElement).querySelectorAll("button")].map((button) => [
        button.getAttribute("aria-label"),
        button.getAttribute("title"),
      ]);
    expect(tools("d")).toEqual([
      ["复制这条提议", "复制这条提议"],
      ["在正文里看这一处", "在正文里看这一处"],
    ]);
    expect(tools("a")).toEqual([
      ["复制这条提议", "复制这条提议"],
      ["查看历史修改", "查看历史修改"],
    ]);
    // ↗ 是章树上「去故事计划」那一颗的记号（`Glyph` 的 `arrow`）；28px、不靠悬停显形。
    const jump = card("d").querySelector("[data-card-jump]") as HTMLElement;
    expect(jump.textContent).toBe("↗");
    expect(jump.className.split(/\s+/)).toEqual(expect.arrayContaining(["h-7", "w-7"]));
    expect(jump.className).not.toMatch(/opacity-0|group-hover/);
  });

  it("点卡身：展开 / 收起这张卡（同右下「展开」那一件），不进预览；拖着选了字的那一下不切；点「复制」不切", async () => {
    await ready();
    probeFlash();
    const body = card("d").querySelector("[data-card-rationale]") as HTMLElement;
    fireEvent.click(body);
    expect(card("d")).toHaveAttribute("data-expanded", "");
    expect(expandButton("d")).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    expect(animated).toEqual([]);
    fireEvent.click(body);
    expect(card("d")).not.toHaveAttribute("data-expanded");
    expect(expandButton("d")).toHaveAttribute("aria-expanded", "false");
    // 右下「展开」是同一件事。
    fireEvent.click(expandButton("d"));
    expect(card("d")).toHaveAttribute("data-expanded", "");
    fireEvent.click(expandButton("d"));
    expect(card("d")).not.toHaveAttribute("data-expanded");

    const selection = vi.spyOn(window, "getSelection").mockReturnValue({ toString: () => "选中的几个字" } as Selection);
    fireEvent.click(body);
    expect(card("d")).not.toHaveAttribute("data-expanded");
    selection.mockRestore();

    await act(async () => fireEvent.click(within(card("d")).getByRole("button", { name: "复制这条提议" })));
    expect(card("d")).not.toHaveAttribute("data-expanded");
    // 已处理的那张点卡身也是展开（~~在侧栏里滚到它~~），不闪。
    fireEvent.click(card("a").querySelector("[data-card-title]") as HTMLElement);
    expect(card("a")).toHaveAttribute("data-expanded", "");
    expect(animated).toEqual([]);
  });

  it("待处理的 ↗：进预览（正文换成「正文预览」、↗ 按下去了），卡不展开；再点一下退出", async () => {
    await ready();
    const jump = within(card("d")).getByRole("button", { name: "在正文里看这一处" });
    expect(jump).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(jump);
    expect(await screen.findByLabelText("正文预览")).toBeInTheDocument();
    await waitFor(() => expect(within(card("d")).getByRole("button", { name: "在正文里看这一处" })).toHaveAttribute("aria-pressed", "true"));
    expect(card("d")).not.toHaveAttribute("data-expanded");
    fireEvent.click(within(card("d")).getByRole("button", { name: "在正文里看这一处" }));
    await waitFor(() => expect(screen.queryByLabelText("正文预览")).toBeNull());
  });

  /*
    ~~已处理的 ↗：在侧栏里滚到它、闪一下，不进预览~~——作者 10-29：「为什么正文修改卡片我点右上角的↗ 给我原地跳转卡片，而不是展示正文diff页面？」「所以点击↗ 的时候
    应该跳转到当时的diff」「同时应该进live mode」。A 改成 B 采纳了、书后来又改成 C：画的是 A → B，不是 C；胶囊只能看（不摆批阅那几颗）；再点一下退出。
  */
  it("已处理的 ↗：进 live、正文画当时的改动（A → B，不是现在的 C），只能看；不在侧栏里滚、卡不展开；再点一下退出", async () => {
    await ready();
    probeFlash();
    vi.mocked(liveThenTargetOf).mockClear();
    vi.mocked(revealProposedItem).mockClear();
    const jump = within(card("a")).getByRole("button", { name: "查看历史修改" });
    expect(jump).toHaveAttribute("aria-pressed", "false");
    await act(async () => fireEvent.click(jump));

    expect(vi.mocked(liveThenTargetOf).mock.calls.some(([item]) => item.id === "a")).toBe(true);
    expect(vi.mocked(revealProposedItem).mock.calls.some(([, itemId]) => itemId === "a")).toBe(false);
    expect(animated).not.toContain(shell("a"));

    const preview = await screen.findByLabelText("正文预览");
    const marks = (kind: "removed" | "added") => [...preview.querySelectorAll(`[data-diff="${kind}"]`)].map((one) => one.textContent).join("");
    expect(marks("removed")).toContain(A);
    expect(marks("added")).toContain(B);
    expect(preview.textContent).not.toContain(C);

    const capsule = document.querySelector("[data-live-recalled]") as HTMLElement;
    expect(capsule).toHaveAttribute("data-live-recalled", "adopted");
    expect(capsule.textContent).toContain("历史修改 · 已采纳");
    // 位置是当时的那一句：正文抬头下面那一行说（胶囊那一段窄，摆不下，悬停那一句看得到）。
    expect(screen.getByText(/这里后来又改过，显示的是当时的位置/)).toBeInTheDocument();
    expect(capsule.querySelector("[data-live-recalled-label]")?.getAttribute("title")).toContain("这里后来又改过，显示的是当时的位置");
    expect(capsule.querySelector("[data-live-deck]")).toBeNull();
    for (const name of ["应用", "放弃", "撤回", "上一处", "下一处"]) expect(within(capsule).queryByRole("button", { name })).toBeNull();
    await waitFor(() => expect(within(card("a")).getByRole("button", { name: "查看历史修改" })).toHaveAttribute("aria-pressed", "true"));
    expect(card("a")).not.toHaveAttribute("data-expanded");

    fireEvent.click(within(card("a")).getByRole("button", { name: "查看历史修改" }));
    await waitFor(() => expect(screen.queryByLabelText("正文预览")).toBeNull());
    expect(document.querySelector("[data-live-recalled]")).toBeNull();
  });
});
