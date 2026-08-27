import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import type { PlanNode } from "../types";
import { VariantA } from "./VariantA";

/**
 * 计划页，光标停在第三章。
 *
 * 「⟳ 此刻」问的是「我正写的这一段对应哪个计划节点」，答案跟着光标走，所以
 * 这一整个文件的前提是光标在第三章。以前作品打开时正好停在那里，是白送的；
 * 现在初始选中从作品推导、落在第一章，所以把它写明。
 */
function goToChapterThree() {
  // 「·」开头的那一个才是结构树里的章行。
  fireEvent.click(screen.getByRole("button", { name: /^·\s*青绫纸/ }));
  fireEvent.click(screen.getByRole("button", { name: "故事计划" }));
}

/**
 * 选中一个节点。卡片本身和卡片里的标题都能选中它，取前一个。
 * 节点详情讲的是「选中的那个节点」，而选中的是哪一个不再由写死的 id 决定。
 */
function selectNode(title: string) {
  fireEvent.click(
    screen.getAllByRole("button", { name: new RegExp(`^\\d+${title}`) })[0],
  );
}

/** 「计划检查」默认折叠，所以要读里面写了什么，先得把它摊开。 */
function expandPlanChecks() {
  fireEvent.click(screen.getByRole("button", { name: /^计划检查 · \d+$/ }));
}

const planCheckTexts = () =>
  screen.queryAllByTestId("plan-check").map((item) => item.textContent);

function openPlan() {
  render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
  goToChapterThree();
}

/** Drives the chapter picker: open it from a field, then click a row. */
function pickChapterVia(fieldName: string | RegExp, rowName: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name: fieldName }));
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: rowName }));
}

/** Drives the timeline picker the same way. */
function pickTimeVia(fieldName: string | RegExp, rowName: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name: fieldName }));
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: rowName }));
}

describe("outline drilldown editing", () => {
  it("inserts a node at an exact current-layer slot and selects it", () => {
    openPlan();

    fireEvent.click(
      screen.getByRole("button", { name: "在第 2 个位置插入节点" }),
    );

    expect(screen.getByLabelText("节点标题")).toHaveValue("新节点");
    expect(screen.getByText("4 个节点")).toBeInTheDocument();
  });

  it("creates the first child from the node footer and drills into it", () => {
    openPlan();

    fireEvent.click(
      screen.getByRole("button", { name: "为当众揭穿添加子节点" }),
    );

    expect(
      screen.getByRole("button", { name: "回到当众揭穿所在层" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("节点标题")).toHaveValue("新节点");

    fireEvent.click(
      screen.getByRole("button", { name: "回到当众揭穿所在层" }),
    );
    expect(screen.getByLabelText("节点标题")).toHaveValue("当众揭穿");
  });

  it("uses a down arrow for a node that can be drilled into", () => {
    openPlan();

    expect(
      screen.getByRole("button", { name: "下钻到青绫私信" }),
    ).toHaveTextContent("↓");
  });

  it("keeps every layer drilled through, not only the one just above", () => {
    openPlan();
    fireEvent.click(screen.getByRole("button", { name: "下钻到沈砚入巡夜司" }));
    fireEvent.click(
      screen.getByRole("button", { name: "下钻到名册第三十七行" }),
    );

    const above = screen.getAllByTestId("ancestor-layer");
    expect(above).toHaveLength(2);
    expect(above[0]).toHaveTextContent("主线 · 根层");
    expect(above[1]).toHaveTextContent("沈砚入巡夜司的拆解");
    // 最深的那一层不在参考层里,它是可编辑的那一层。
    expect(screen.getByText("名册第三十七行的拆解")).toBeInTheDocument();
  });

  it("shows nothing above the root layer, having come from nowhere", () => {
    openPlan();
    expect(screen.queryAllByTestId("ancestor-layer")).toHaveLength(0);
  });

  it("leaves every layer above read-only", () => {
    openPlan();
    fireEvent.click(screen.getByRole("button", { name: "下钻到沈砚入巡夜司" }));

    const above = screen.getAllByTestId("ancestor-layer")[0];
    expect(
      within(above).queryByRole("button", { name: /插入节点/ }),
    ).toBeNull();
    expect(within(above).queryByRole("button", { name: /^删除/ })).toBeNull();
  });

  it("goes back up by clicking a card two layers above", () => {
    openPlan();
    fireEvent.click(screen.getByRole("button", { name: "下钻到沈砚入巡夜司" }));
    fireEvent.click(
      screen.getByRole("button", { name: "下钻到名册第三十七行" }),
    );

    const root = screen.getAllByTestId("ancestor-layer")[0];
    fireEvent.click(within(root).getByText("青绫私信"));

    expect(screen.queryAllByTestId("ancestor-layer")).toHaveLength(0);
    expect(screen.getByLabelText("节点标题")).toHaveValue("青绫私信");
  });

  it("names a drilled layer after the parent node's breakdown", () => {
    openPlan();

    fireEvent.click(
      screen.getByRole("button", { name: "下钻到青绫私信" }),
    );

    expect(screen.getByText("青绫私信的拆解")).toBeInTheDocument();
    expect(screen.queryByText("2 的子线")).not.toBeInTheDocument();
  });

  it("selects a node when clicking its metadata area, not just its title", () => {
    openPlan();

    const titleButton = screen
      .getAllByRole("button", { name: /1\s*沈砚入巡夜司/ })
      .find((button) => button.closest("article"));
    const card = titleButton?.closest("article");
    expect(card).not.toBeNull();

    fireEvent.click(within(card as HTMLElement).getByText("入司夜"));

    expect(screen.getByLabelText("节点标题")).toHaveValue("沈砚入巡夜司");
  });

  it("shows a card delete button and keeps the subtree confirmation", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openPlan();
    // 节点详情讲的是选中的那个节点；它不再由写死的 id 决定，所以说明白选哪个。
    selectNode("青绫私信");

    fireEvent.click(
      screen.getByRole("button", { name: "删除节点：青绫私信" }),
    );

    expect(confirm).toHaveBeenCalledWith("删除「青绫私信」及其全部子节点？");
    expect(screen.getByLabelText("节点标题")).toHaveValue("当众揭穿");
    confirm.mockRestore();
  });

  it("reorders siblings by dropping a drag handle on an insertion slot", () => {
    openPlan();
    const values = new Map<string, string>();
    const setDragImage = vi.fn();
    const dataTransfer = {
      dropEffect: "none",
      effectAllowed: "none",
      getData: (type: string) => values.get(type) ?? "",
      setDragImage,
      setData: (type: string, value: string) => values.set(type, value),
    };

    fireEvent.dragStart(
      screen.getByRole("button", { name: "拖拽排序：沈砚入巡夜司" }),
      { dataTransfer },
    );
    const finalSlot = screen.getByRole("button", {
      name: "在第 4 个位置插入节点",
    });
    fireEvent.dragOver(finalSlot, { dataTransfer });
    expect(setDragImage).toHaveBeenCalled();
    expect(screen.getByTestId("outline-drag-preview")).toHaveTextContent(
      "沈砚入巡夜司",
    );
    fireEvent.drop(finalSlot, { dataTransfer });

    expect(
      screen.getByRole("button", {
        name: "3沈砚入巡夜司以夜试入职，不提北衙旧事。",
      }),
    ).toBeInTheDocument();
  });

  it("shows per-place time controls when a node gains a second text reference", () => {
    openPlan();

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
    pickChapterVia("选择对应正文位置", /^选择 第二章/);
    fireEvent.click(screen.getByRole("button", { name: "添加对应正文" }));

    expect(screen.getByText("默认对应时间")).toBeInTheDocument();
    expect(screen.getByLabelText("第 1 处对应时间")).toBeInTheDocument();
    expect(screen.getByLabelText("第 2 处对应时间")).toBeInTheDocument();
  });

  it("numbers a corresponding-text row even when there is only one", () => {
    openPlan();

    const jump = screen.getByRole("button", {
      name: "跳转到第 1 处对应正文",
    });
    expect(jump.closest("div")).toHaveTextContent("1.");
  });

  // 提示只说「有越界」的话，作者还得自己回去找是哪一段；所以这三条都断言到
  // 具体的节点名与章名 / 时间节点名——名字拼错了测试就该红。
  it("names the child that reaches outside, and the text it reaches into", () => {
    openPlan();
    // 节点详情讲的是选中的那个节点；它不再由写死的 id 决定，所以说明白选哪个。
    selectNode("青绫私信");
    expandPlanChecks();

    expect(
      screen.getByText(
        "子节点 2.1「南市放火」范围包含正文「第四章 南市」，超出当前节点范围",
      ),
    ).toBeInTheDocument();
  });

  it("names the child sitting at a time the node's own does not cover", () => {
    openPlan();
    // 节点详情讲的是选中的那个节点；它不再由写死的 id 决定，所以说明白选哪个。
    selectNode("青绫私信");
    expandPlanChecks();

    expect(
      screen.getByText(
        "本节点对应时间是「青绫抵司」，但子节点 2.1「南市放火」落在「南市火后」",
      ),
    ).toBeInTheDocument();
  });

  it("blames the node's own place when it has no child to blame", () => {
    // 核心诡计没有子节点：五处对应正文各带一个时间，跟节点级的结案前夜对不上的
    // 是它自己。这时说「子节点 xxx」就是在指一个不存在的东西。
    openPlan();
    fireEvent.click(
      screen.getAllByRole("button", { name: /2\s*核心诡计/ })[0],
    );
    expandPlanChecks();

    expect(
      screen.getByText(
        "本节点对应时间是「结案前夜」，但第 1 处对应正文落在「入司夜」",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "本节点对应时间是「结案前夜」，但第 4 处对应正文落在「南市火后」",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/子节点/)).toBeNull();
  });

  // 另一条判定：「我指到了这一刻，但还没把它拆成子节点」。青绫私信自己那一处
  // 落在青绫抵司，唯一的子节点南市放火站在南市火后——青绫抵司还没人接手。
  it("names the place and the moment no child has taken over yet", () => {
    openPlan();
    selectNode("青绫私信");
    expandPlanChecks();

    expect(
      screen.getByText(
        "本节点第 1 处对应正文落在「青绫抵司」，还没有子节点接手这一刻",
      ),
    ).toBeInTheDocument();
  });

  // 叶节点整个豁免：「子节点中未覆盖」预设了有子节点。核心诡计五处各落一刻，
  // 作者刻意没往下拆，一条都不该报。
  it("says nothing about children on a node the author left whole", () => {
    openPlan();
    fireEvent.click(
      screen.getAllByRole("button", { name: /2\s*核心诡计/ })[0],
    );
    expandPlanChecks();

    expect(
      screen.getByText(
        "本节点对应时间是「结案前夜」，但第 4 处对应正文落在「南市火后」",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/还没有子节点接手这一刻/)).toBeNull();
  });

  // 这两条各守一件事，所以分开写：把编号删掉只有前一条会红，把「」删掉只有
  // 后一条会红。合成一句「整句相等」的话，两种改法红在同一处，就分不出到底
  // 守住的是哪一件。
  it("carries the number the tree shows", () => {
    openPlan();
    selectNode("青绫私信");
    expandPlanChecks();

    expect(planCheckTexts()[0]).toMatch(/^子节点 2\.1/);
  });

  it("brackets the title so it does not run into the verb after it", () => {
    openPlan();
    selectNode("青绫私信");
    expandPlanChecks();

    expect(planCheckTexts()[0]).toContain("「南市放火」范围包含");
  });

  it("keeps the checks folded away until the author asks for them", () => {
    openPlan();
    selectNode("青绫私信");

    // 数字要断到具体的 3：断「有个数字」的话，数错了也照样绿。
    const bar = screen.getByRole("button", { name: "计划检查 · 3" });
    expect(bar).toHaveAttribute("aria-expanded", "false");
    expect(planCheckTexts()).toEqual([]);

    fireEvent.click(bar);
    expect(bar).toHaveAttribute("aria-expanded", "true");
    expect(planCheckTexts()).toHaveLength(3);
  });

  // 一个写着「计划检查 · 0」的空壳，是让作者每次都确认一遍没事。
  it("renders no bar at all on a node with nothing to say", () => {
    openPlan();
    selectNode("当众揭穿");

    expect(screen.queryByRole("button", { name: /计划检查/ })).toBeNull();
  });

  // 箭头是画出来的，不是打出来的：⌄(U+2304)、⌵(U+2335) 在技术符号区，各字体的
  // 字面大小和基线都不统一，换成另一个字符只是换一种歪法。这两条各守一件事——
  // 去掉旋转只有前一条红，改回字符只有后一条红。
  it("turns the chevron over when the checks open, instead of swapping the mark", () => {
    openPlan();
    selectNode("青绫私信");

    const bar = screen.getByRole("button", { name: "计划检查 · 3" });
    const chevronClass = () => {
      const drawn = bar.querySelector("svg");
      if (!drawn) throw new Error("折叠条上没有画出 chevron");
      return drawn.getAttribute("class") ?? "";
    };

    expect(chevronClass()).not.toContain("rotate-180");
    fireEvent.click(bar);
    expect(chevronClass()).toContain("rotate-180");
  });

  it("draws every chevron in the panel rather than spelling it as a character", () => {
    openPlan();
    selectNode("青绫私信");
    expandPlanChecks();
    // 第三处 chevron 在「新增一处对应正文」里，先把它开出来。
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));

    const panel = screen.getByLabelText("节点标题").closest("aside")!;
    expect(panel.textContent).not.toMatch(/[⌄⌵⌃]/);
    // 光是「没有那个字符」还不够——整个删掉也满足它。三处都得真画出来。
    ["计划检查 · 3", "对应时间", "选择对应正文位置"].forEach((name) => {
      expect(screen.getByRole("button", { name }).querySelector("svg")).not.toBeNull();
    });
  });

  it("folds back up when the author moves to another node", () => {
    openPlan();
    selectNode("青绫私信");
    expandPlanChecks();
    expect(planCheckTexts()).not.toEqual([]);

    selectNode("沈砚入巡夜司");

    expect(
      screen.getByRole("button", { name: /^计划检查 · \d+$/ }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(planCheckTexts()).toEqual([]);
  });

  it("shows the derived breakdown time when the node has no own time", () => {
    openPlan();
    // 节点详情讲的是选中的那个节点；它不再由写死的 id 决定，所以说明白选哪个。
    selectNode("青绫私信");

    pickTimeVia("对应时间", "选择 初始");

    expect(screen.getByText("拆解时间范围：南市火后")).toBeInTheDocument();
  });

  it("asks for one position, because one is what most references are", () => {
    openPlan();
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));

    expect(
      screen.getByRole("button", { name: "选择对应正文位置" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "选择对应正文起点" })).toBeNull();
    expect(screen.getByLabelText("选取范围")).not.toBeChecked();
  });

  it("backs out without adding anything", () => {
    openPlan();

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
    pickChapterVia("选择对应正文位置", /^选择 第二章/);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("button", { name: "添加对应正文" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "跳转到第 2 处对应正文" }),
    ).toBeNull();
  });

  it("starts clean after a cancel rather than reopening the old draft", () => {
    openPlan();

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
    pickChapterVia("选择对应正文位置", /^选择 第二章/);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));

    expect(
      screen.getByRole("button", { name: "选择对应正文位置" }),
    ).toHaveTextContent("选择章节或节拍");
    expect(screen.getByLabelText("选取范围")).not.toBeChecked();
  });

  it("adds a single place from one choice", () => {
    openPlan();

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
    pickChapterVia("选择对应正文位置", /^选择 第二章/);
    fireEvent.click(screen.getByRole("button", { name: "添加对应正文" }));

    expect(
      screen.getByRole("button", { name: "跳转到第 2 处对应正文" }),
    ).toBeInTheDocument();
  });

  it("splits into start and end only once a range is asked for", () => {
    openPlan();

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
    pickChapterVia("选择对应正文位置", /^选择 第二章/);
    fireEvent.click(screen.getByLabelText("选取范围"));

    // 勾选时终点先跟上起点，只有真要改才动第二个。
    expect(
      screen.getByRole("button", { name: "选择对应正文起点" }),
    ).toHaveTextContent("第二章");
    expect(
      screen.getByRole("button", { name: "选择对应正文终点" }),
    ).toHaveTextContent("第二章");

    pickChapterVia("选择对应正文终点", /^选择 第四章/);
    expect(
      screen.getByRole("button", { name: "选择对应正文终点" }),
    ).toHaveTextContent("第四章");
  });

  it("drops the end when the range is unchecked again", () => {
    openPlan();

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
    pickChapterVia("选择对应正文位置", /^选择 第二章/);
    fireEvent.click(screen.getByLabelText("选取范围"));
    pickChapterVia("选择对应正文终点", /^选择 第四章/);
    fireEvent.click(screen.getByLabelText("选取范围"));
    fireEvent.click(screen.getByRole("button", { name: "添加对应正文" }));

    // 收起范围后加出来的是单点，而不是被一个看不见的旧终点悄悄拉长。
    const row = screen
      .getByRole("button", { name: "跳转到第 2 处对应正文" })
      .closest("div")!;
    expect(row.textContent).toContain("第二章");
    expect(row.textContent).not.toContain("第四章");
    expect(row.textContent).not.toContain("–");
  });

  it("jumps from each corresponding-text row into the matching manuscript place", () => {
    openPlan();

    fireEvent.click(
      screen.getAllByRole("button", { name: /2\s*核心诡计/ })[0],
    );
    fireEvent.click(
      screen.getByRole("button", { name: "跳转到第 2 处对应正文" }),
    );

    expect(
      screen.getByRole("heading", { name: "第二章 名册" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("去写对应正文"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "完成节拍范围调整" }),
    ).not.toBeInTheDocument();
  });

  it("switches directly from one parent node's child line to another", () => {
    openPlan();

    fireEvent.click(
      screen.getByRole("button", { name: "下钻到沈砚入巡夜司" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "下钻到青绫私信" }),
    );

    expect(
      screen.getByRole("button", { name: "回到青绫私信所在层" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("节点标题")).toHaveValue("南市放火");
  });

  it("returns a parent selected from the full tree to the editable main layer", () => {
    openPlan();

    fireEvent.click(
      screen.getByRole("button", { name: "下钻到青绫私信" }),
    );
    fireEvent.click(
      screen.getAllByRole("button", { name: /^2青绫私信/ })[0],
    );

    expect(
      screen.queryByRole("button", { name: "回到青绫私信所在层" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("主线 · 根层")).toBeInTheDocument();
    expect(screen.getByLabelText("节点标题")).toHaveValue("青绫私信");
  });

  it("confirms and cascades deletion, then selects a surviving sibling", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openPlan();
    // 节点详情讲的是选中的那个节点；它不再由写死的 id 决定，所以说明白选哪个。
    selectNode("青绫私信");

    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    expect(confirm).toHaveBeenCalledWith("删除「青绫私信」及其全部子节点？");
    expect(screen.getByLabelText("节点标题")).toHaveValue("当众揭穿");
    confirm.mockRestore();
  });

  it("returns from an emptied child layer after deleting its last child", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openPlan();

    fireEvent.click(
      screen.getByRole("button", { name: "下钻到沈砚入巡夜司" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    expect(
      screen.getByRole("button", { name: "为沈砚入巡夜司添加子节点" }),
    ).toBeInTheDocument();
    confirm.mockRestore();
  });

  it("shows an empty current layer after deleting its final root node", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openPlan();

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    expect(screen.getByText("先在线上添加一个节点。")).toBeInTheDocument();
    expect(screen.queryByLabelText("节点标题")).not.toBeInTheDocument();
    confirm.mockRestore();
  });
});

// --- 节点树的「⟳ 此刻」 ------------------------------------------------------

/** A node covering the caret's chapter (c3), marked with one moment. */
function covering(
  id: string,
  lineId: string,
  timePointId: string | null,
  chapterId = "c3",
): PlanNode {
  return {
    id,
    lineId,
    parentId: null,
    position: 0,
    title: `节点 ${id}`,
    body: "",
    timePointId: null,
    textRefs: [
      {
        id: `r-${id}`,
        position: 0,
        from: { chapterId, beatId: null },
        to: { chapterId, beatId: null },
        timePointId,
      },
    ],
  };
}

function openPlanWith(nodes: readonly PlanNode[]) {
  render(
    <SessionProvider work={work} initialNodes={nodes}>
      <VariantA />
    </SessionProvider>,
  );
  goToChapterThree();
}

const goToNowNode = () =>
  fireEvent.click(screen.getByRole("button", { name: "跳到此刻对应的计划节点" }));

describe("node tree: which plan node is this passage", () => {
  it("drills to the layer the one covering node lives on, and selects it", () => {
    // 唯一覆盖第三章的节点埋在第二层：光靠选中不够，得先下钻到它那一层。
    const top = { ...covering("top", "l1", null, "c1"), title: "上层" };
    const deep = { ...covering("deep", "l1", "t3"), parentId: "top" };
    openPlanWith([top, deep]);
    expect(screen.getByLabelText("节点标题")).toHaveValue("上层");

    goToNowNode();
    expect(screen.getByLabelText("节点标题")).toHaveValue("节点 deep");
    expect(screen.getByText("上层的拆解")).toBeInTheDocument();
  });

  it("says this line has nothing here, and offers the line that does", () => {
    // fixture 里第三章的来源是 n8「核心诡计 · 青绫辨伪」，它在北衙旧案线上。
    openPlan();
    goToNowNode();

    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("「主线」上没有节点对应到这里");
    // 换线是作者的决定，所以给的是入口，不是替他跳过去。
    expect(screen.getByLabelText("节点标题")).not.toHaveValue(
      "核心诡计 · 青绫辨伪",
    );

    fireEvent.click(
      within(notice).getByRole("button", { name: /核心诡计 · 青绫辨伪/ }),
    );
    expect(screen.getByLabelText("节点标题")).toHaveValue("核心诡计 · 青绫辨伪");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("drops the notice when the author switches lines rather than rewording it", () => {
    // 提示写的是「按下按钮时那条线」；换了线还留着，它就在说一句不成立的话。
    openPlan();
    goToNowNode();
    expect(screen.getByRole("status")).toHaveTextContent("「主线」");

    fireEvent.click(screen.getByRole("button", { name: "北衙旧案" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing covers the caret rather than inventing a node", () => {
    // 唯一的节点标在第一章，第三章的时间是沿用来的——沿用不指向任何节点。
    openPlanWith([covering("elsewhere", "l1", "t1", "c1")]);
    goToNowNode();

    expect(screen.getByRole("status")).toHaveTextContent(
      "没有任何计划节点对应到这里",
    );
  });

  it("asks when two nodes cover the caret and disagree about when", () => {
    openPlanWith([
      covering("main", "l1", "t2"),
      covering("side", "l2", "t4"),
      covering("far", "l1", "t1", "c1"),
    ]);
    goToNowNode();

    const dialog = screen.getByRole("dialog", {
      name: "这一段对应到哪个计划节点？",
    });
    expect(within(dialog).getByRole("button", { name: /节点 main/ })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /节点 side/ })).toBeInTheDocument();
    // 只列候选：另一处正文上的节点不该出现在这里。
    expect(within(dialog).queryByRole("button", { name: /节点 far/ })).toBeNull();
  });

  it("names the moment each candidate puts the passage at", () => {
    openPlanWith([covering("main", "l1", "t2"), covering("side", "l2", "t4")]);
    goToNowNode();

    const dialog = screen.getByRole("dialog");
    // 冲突的正是时间，所以候选行右侧写的是各自标的那一刻。
    expect(within(dialog).getByRole("button", { name: /节点 main/ })).toHaveTextContent(
      "名册被点",
    );
    expect(within(dialog).getByRole("button", { name: /节点 side/ })).toHaveTextContent(
      "南市火后",
    );
  });

  it("groups the candidates by the line each sits on", () => {
    openPlanWith([covering("main", "l1", "t2"), covering("side", "l2", "t4")]);
    goToNowNode();

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("主线")).toBeInTheDocument();
    expect(within(dialog).getByText("北衙旧案")).toBeInTheDocument();
  });

  it("selects the candidate the author settles on, line and all", () => {
    openPlanWith([covering("main", "l1", "t2"), covering("side", "l2", "t4")]);
    goToNowNode();

    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /节点 side/,
      }),
    );
    expect(screen.getByLabelText("节点标题")).toHaveValue("节点 side");
  });
});
