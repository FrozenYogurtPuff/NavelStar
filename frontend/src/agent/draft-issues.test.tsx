import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoWork, WorkText } from "../changeList";
import { ChangeListPanel, type ChangeListPanelProps, type ChangePreview } from "./ChangeListPanel";

/**
 * 卡上那几行草稿检查提醒（P4）。
 *
 * 判定不在这里问（那是后端按时间投影算的，`backend/agent_tools.check_draft`），这里问的
 * 是**卡上说出来的对不对**：几行、说了什么、第几段、什么时候整块不画。
 *
 * 和 `derived-versions.test.tsx` 一样挂**两份面板**：生产里一次 `propose_*` 底下一张卡，
 * 同组两个候选就是两份面板各读各的 payload（合同：每个候选各查各的草稿）。
 */

/** 三段，一个回车一段——正文编辑器那一刀。 */
const NEW_TEXT = "雨停了。\n程录事推门进来。\n「阿箬，你来。」";

function stub(items: ChangeItemView[]) {
  const sets: ChangeSetView[] = [
    { id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-09-18T00:00:00Z", status: "pending" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      if (url.includes("/items")) return json(items.filter((one) => url.includes(one.setId)));
      if (url.includes("/change-sets")) return json(sets);
      return json({});
    }),
  );
}

function item(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.insert",
    target: { chapter_id: "c1", anchor: "" },
    payload: { text: NEW_TEXT, draftIssues: [] },
    rationale: "",
    base: { exists: true, chapter_id: "c1", text: "原来的正文。" },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/** 后端 `check_draft` 真的发出来的三种形状（照 `agent_tools.py` 抄）。 */
const NOT_YET = {
  kind: "not_yet_present",
  target: { id: "k1", name: "程录事" },
  message: "此刻尚未登场",
  evidence: { text: "程录事", start: NEW_TEXT.indexOf("程录事"), end: NEW_TEXT.indexOf("程录事") + 3 },
};
const ALREADY_GONE = {
  kind: "already_gone",
  target: { id: "k2", name: "阿箬" },
  message: "此刻已经退场",
  evidence: { text: "阿箬", start: NEW_TEXT.indexOf("阿箬"), end: NEW_TEXT.indexOf("阿箬") + 2 },
};
/** 删称谓之前记下的那一类（作者 10-06 删了称谓，后端不再报）：协作库里老提议上还存着，读到时不画。 */
const OLD_ADDRESS = {
  kind: "address_mismatch",
  target: { id: "k2", name: "阿箬" },
  message: "称谓应为「阿箬姑娘」",
  evidence: {
    text: "「阿箬，你来。」",
    start: NEW_TEXT.indexOf("「"),
    end: NEW_TEXT.length,
    speaker: "沈砚",
    addressee: "阿箬",
    expected: "阿箬姑娘",
    source_card_id: "k2",
  },
};

const WORK: WorkText = {
  chapters: { c1: "原来的正文。" },
  nodeBodies: {},
  cardTextAt: () => undefined,
  timePoint: () => undefined,
  cardExistence: () => undefined,
  planNode: () => undefined,
  relation: () => undefined,
  storyLine: () => undefined,
  concept: () => undefined,
  chapter: () => undefined,
  beat: () => undefined,
  material: () => undefined,
  writingRule: () => undefined,
  volume: () => undefined,
  manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
};

const NO_UNDO_WORK: UndoWork = {
  chapterTexts: {},
  chapters: [],
  timeNodes: [],
  lines: [],
  nodes: [],
  concepts: [],
  relations: [],
  volumes: [],
  materials: [],
  writingRules: [],
};

const NO_TIME: ChangeListPanelProps["timePoint"] = {
  now: null,
  cardOverrides: {},
  titleOf: () => null,
};

const NO_PREVIEW: ChangePreview = { itemId: null, toggle: () => {}, clear: () => {} };

function mount(items: ChangeItemView[], onlyItemIds: string[]) {
  stub(items);
  return render(
    <>
      {onlyItemIds.map((onlyItemId) => (
        <div key={onlyItemId} data-card={onlyItemId}>
          <ChangeListPanel
            threadId="t1"
            onlyItemId={onlyItemId}
            work={WORK}
            undoWork={NO_UNDO_WORK}
            timePoint={NO_TIME}
            applyToWork={async () => true}
            settleWork={() => null}
            saveStatus="idle"
            preview={NO_PREVIEW}
            activity={0}
          />
        </div>
      ))}
    </>,
  );
}

function card(itemId: string): HTMLElement {
  return document.querySelector<HTMLElement>(`[data-card="${itemId}"]`)!;
}

/** 卡上那几行提醒，按屏幕顺序。 */
function lines(root: HTMLElement = document.body): string[] {
  return within(root)
    .queryAllByText(/^第 \d+ 段：/)
    .map((node) => node.textContent ?? "");
}

/**
 * 那一块在不在（不是「有没有行」）。
 *
 * 两者分得开才算守住：一条问题都没有却照样把 `<ul>` 画出来时，行数同样是 0，而屏幕上
 * 多了一截间距。数行的判据对这种错法是瞎的——实测过，拆掉那句提前返回全绿。
 */
function blocks(root: HTMLElement = document.body): number {
  return root.querySelectorAll("[data-draft-issues]").length;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("提议卡 · 段号那一路的落点话（T4）", () => {
  /** 四段，好数。 */
  const FOUR = "第一段的字。\n第二段的字。\n第三段的字。\n第四段的字。";

  const withTarget = (target: Record<string, unknown>, kind = "text.replace") =>
    item({
      kind,
      target: { chapter_id: "c1", ...target },
      payload: { text: "换上去的字。", draftIssues: [] },
      base: { exists: true, chapter_id: "c1", text: FOUR },
    });

  const mountOne = (one: ChangeItemView) => {
    stub([one]);
    render(
      <ChangeListPanel
        threadId="t1"
        onlyItemId={one.id}
        work={{ ...WORK, chapters: { c1: FOUR } }}
        undoWork={NO_UNDO_WORK}
        timePoint={NO_TIME}
        applyToWork={async () => true}
        settleWork={() => null}
        saveStatus="idle"
        preview={NO_PREVIEW}
        activity={0}
      />,
    );
  };
  /** 落点那句在卡的「展开」里（作者 2026-09-23：收着只摆理由、状态、修改的字段）。 */
  const expand = async () => fireEvent.click(await screen.findByRole("button", { name: "展开" }));

  it("替换：卡上写「替换第 2–3 段」", async () => {
    mountOne(withTarget({ replace_from: 2, replace_to: 3, head: "第二段", anchor: "" }));
    await expand();
    expect(await screen.findByText("替换第 2–3 段")).toBeInTheDocument();
  });

  it("插入：卡上写「在第 2 段后插入」，不再说「将追加到本章末尾」", async () => {
    mountOne(
      withTarget({ after_paragraph: 2, head: "第二段", anchor: "" }, "text.insert"),
    );
    await expand();
    expect(await screen.findByText("在第 2 段后插入")).toBeInTheDocument();
    // 两句话是两路，段号那一路不许再说老话——说了作者会以为它要追加到末尾。
    expect(screen.queryByText("将追加到本章末尾")).not.toBeInTheDocument();
  });

  it("删除：卡上写「删除第 4 段」", async () => {
    mountOne(withTarget({ delete_from: 4, delete_to: 4, head: "第四段", anchor: "" }));
    await expand();
    expect(await screen.findByText("删除第 4 段")).toBeInTheDocument();
  });

  it("老条目照旧：只有 anchor 的那一条不摆段号那句话", async () => {
    mountOne(withTarget({ anchor: "第三段的字。" }));
    await screen.findByText("待处理");
    await expand();
    expect(screen.queryByText(/^替换第|^删除第|^在第 \d+ 段后插入$/)).not.toBeInTheDocument();
  });
});

describe("提议卡 · 草稿检查的提醒", () => {
  it("两类各说各的话，段号按新文字数；删称谓之前记下的称谓那一类不画", async () => {
    mount([item({ payload: { text: NEW_TEXT, draftIssues: [NOT_YET, ALREADY_GONE, OLD_ADDRESS] } })], [
      "i1",
    ]);
    await screen.findByText(/第 2 段/);

    /*
      「程录事」在第 2 段、「阿箬」在第 3 段。变异点三条各自咬这里：段号从 0 起（全体
      少一）、丢掉 `target.name`（只剩「此刻尚未登场」）、整块不画。
    */
    expect(lines()).toEqual([
      "第 2 段：程录事此刻尚未登场",
      "第 3 段：阿箬此刻已经退场",
      // ~~「第 3 段：阿箬称谓应为「阿箬姑娘」」~~：作者 10-06 删了称谓。
    ]);
  });

  it("一条问题都没有时，整块不出现——不摆「没有问题」的空壳", async () => {
    mount([item()], ["i1"]);
    // 卡自己画出来了（不是还没读回来），只是没有这一块。
    await screen.findByText("待处理");
    // 变异点：拿掉「一条都没有就整块不画」那一句——`blocks()` 变 1，这一条红。
    expect(blocks()).toBe(0);
    expect(lines()).toEqual([]);
  });

  it("同组两版各查各的，各显示各的", async () => {
    /*
      合同：每个同组候选都是独立 change item，按各自的 `payload.text` 分别检查。共用一份
      的话，作者照着第 1 版的提醒去看第 2 版的字，那几段根本对不上——而两张卡都不会报错。
    */
    const second = "阿箬先走了。";
    mount(
      [
        item({ payload: { text: NEW_TEXT, draftIssues: [NOT_YET] } }),
        item({
          id: "i2",
          variantIndex: 2,
          payload: {
            text: second,
            draftIssues: [
              {
                ...ALREADY_GONE,
                evidence: { text: "阿箬", start: 0, end: 2 },
              },
            ],
          },
        }),
      ],
      ["i1", "i2"],
    );
    // 等两张卡都读回来（正文里也有「程录事」三个字，认那一行要连段号一起认）。
    await screen.findByText("第 2 段：程录事此刻尚未登场");
    await screen.findByText("第 1 段：阿箬此刻已经退场");

    expect(lines(card("i1"))).toEqual(["第 2 段：程录事此刻尚未登场"]);
    expect(lines(card("i2"))).toEqual(["第 1 段：阿箬此刻已经退场"]);
  });

  it("作者自己改过这一条之后，这一块不再画", async () => {
    /*
      口径（CONTROL 定）：检查跑的是 AI 那份草稿。作者把字重写过之后，那句「此刻尚未
      登场」可能连人名都被他删了，而「第 2 段」指的是一份不存在的文字里的第 2 段。
    */
    mount(
      [
        item({
          editedByAuthor: true,
          payload: { text: "作者自己重写的一段。", draftIssues: [NOT_YET] },
        }),
      ],
      ["i1"],
    );
    await screen.findByText("作者已改");
    expect(blocks()).toBe(0);
    expect(lines()).toEqual([]);
  });
});
