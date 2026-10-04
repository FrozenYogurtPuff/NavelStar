import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { emptyWork, work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import type { PlanNode, Work } from "../types";
import { NO_STORY_LINES_YET } from "./Onboarding";
import { VariantA } from "./VariantA";

/**
 * 计划页，光标停在第三章。
 *
 * 「⟳ 此刻」问的是「我正写的这一段对应哪个计划节点」，答案跟着光标走，所以
 * 这一整个文件的前提是光标在第三章。以前作品打开时正好停在那里，是白送的；
 * 现在初始选中从作品推导、落在第一章，所以把它写明。
 */
function goToChapterThree() {
  // 「·」开头的那一个才是结构树里的章行；章名前面还有一个单独的章编号。
  fireEvent.click(screen.getByRole("button", { name: /^·\s*3\s*青绫纸/ }));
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

/**
 * Drives the chapter picker: open it from a field, then click that chapter's row.
 *
 * 认的是**整章那一行**，不是「名字对得上的第一行」。~~章名剥掉「第X章」之后，样例
 * 书里 c2 就叫「名册」，而 c1 的第二个节拍也叫「名册」——两行的可访问名一字不差，
 * `getByRole` 当场报 multiple。~~ 章那一行接上 `chapterLabel` 之后带了号
 * （「第2章 名册」），那次撞名自己没了，所以传进来的名字都得带号。
 *
 * 「整章」这道筛子留着：它挡的是「章名恰好和某个节拍同名」这一类，而号只在章那一
 * 边加，节拍那边没有——哪天有人给节拍也起名叫「第2章 名册」，撞名还会回来。节拍那
 * 一行角标写的是字数，整章那一行写的是「整章」，用它把两者分开；按出现次序取第几
 * 个是另一回事，那会跟着样例书的顺序一起漂。
 */
function pickChapterVia(fieldName: string | RegExp, chapterName: string) {
  fireEvent.click(screen.getByRole("button", { name: fieldName }));
  const dialog = screen.getByRole("dialog");
  const rows = within(dialog).getAllByRole("button", {
    name: `选择 ${chapterName}`,
  });
  const chapter = rows.find((row) => within(row).queryByText("整章") !== null);
  if (chapter === undefined) {
    throw new Error(`选章弹窗里没有「${chapterName}」这一整章`);
  }
  fireEvent.click(chapter);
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

  /**
   * PRD（`08-15-story-structure-unification`）：「同一棵计划树上，任意节点都能被选中、编辑正文、并继续下钻，
   * 没有任何『只能组织不能编辑』的节点类型」。
   *
   * 要问的是**有子节点的那一种**：folder / leaf 二分废掉之前，有孩子的就是文件夹，只能装东西不能写。所以挑
   * 「沈砚入巡夜司」（下面挂着「名册第三十七行」），在同一个详情里改它的正文、再往下钻；钻下去之后那个子节点
   * 也照样能写。只问叶子的话，把「有孩子就不让写」加回来这一条照样绿。
   */
  it("有子节点的节点也能选中、改正文、再往下钻——没有只能组织不能写的那一种", () => {
    openPlan();
    selectNode("沈砚入巡夜司");
    expect(screen.getByLabelText("节点标题")).toHaveValue("沈砚入巡夜司");

    fireEvent.change(screen.getByLabelText("节点正文"), {
      target: { value: "他先认字，再认人。" },
    });
    expect(screen.getByLabelText("节点正文")).toHaveValue("他先认字，再认人。");

    fireEvent.click(screen.getByRole("button", { name: "下钻到沈砚入巡夜司" }));
    expect(screen.getByText("沈砚入巡夜司的拆解")).toBeInTheDocument();

    // 钻下去之后它的号是「1.1」，`selectNode` 那个 `^\d+` 认不出带点的号，这里照卡片上的号点。
    fireEvent.click(
      screen.getAllByRole("button", { name: /^1\.1\s*名册第三十七行/ })[0],
    );
    expect(screen.getByLabelText("节点标题")).toHaveValue("名册第三十七行");
    fireEvent.change(screen.getByLabelText("节点正文"), {
      target: { value: "墨点比字新。" },
    });
    expect(screen.getByLabelText("节点正文")).toHaveValue("墨点比字新。");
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
    pickChapterVia("选择对应正文位置", "第2章 名册");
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
        "子节点 2.1「南市放火」范围包含正文「第4章 南市」，超出当前节点范围",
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

  /**
   * 普查（110-BE）那一条：父节点的属性默认是子树的并集、灰显，可以手动覆盖；**覆盖值和推导值不一致
   * 时只提示、不阻止保存**。
   *
   * 上面三条问的是「提示说得对不对」，用的都是样例书里本来就对不上的那几处——没有一条是作者**亲手
   * 覆盖**出一个对不上的值，更没有一条问「那一下存下去没有」。这一条从覆盖那一下走到底：
   *
   * - 看得见：按钮上当场是新值，计划检查把对不上的那一处点出来；
   * - 存得下：那一笔 `PATCH` 真发出去，带着新的对应时间，横条上什么都没有。
   *
   * 把保存挡掉（不一致就不写），或者不一致时不出提示，这一条都红。
   */
  it("keeps an override that disagrees with the breakdown, and says so without stopping the save", async () => {
    openPlan();
    selectNode("青绫私信");
    pickTimeVia("对应时间", /^选择 入司夜/);

    expect(screen.getByRole("button", { name: "对应时间" })).toHaveTextContent("入司夜");
    expandPlanChecks();
    expect(
      screen.getByText("本节点对应时间是「入司夜」，但子节点 2.1「南市放火」落在「南市火后」"),
    ).toBeInTheDocument();

    const patches = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([input, init]) =>
            String(input) === "/api/plan-nodes/n3" &&
            (init?.method ?? "GET").toUpperCase() === "PATCH",
        )
        .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
    // 改对应时间走合并器（防抖 300ms），等它真的发出去、走完一个来回。
    await waitFor(() => expect(patches()).toHaveLength(1), { timeout: 3000 });
    expect(patches()[0]).toMatchObject({ timePointId: "t1" });
    await waitFor(() => expect(screen.getByTestId("save-status").textContent).not.toContain("保存中"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  /**
   * 普查（110-BE）那一条的详情那一半：一个计划节点对应的多处正文，在详情里都看得见、**删得掉**。
   *
   * 142-FE 量过：「看得见」早有守卫（详情只列第一处，现有四条当场红）；「删得掉」没有——把第 2 处
   * 起那颗 × 拿掉，全量一条都不红，因为现有测试删的从来都是某个节点仅有的那一处。调度端 2026-09-13：
   * 「F4b 补——并进这一单」。所以这一条删的是**第 2 处**：那一处不见了，别的几处原样、次序不变，
   * 删的请求恰好一次、删的就是它。
   */
  it("deletes the second of several corresponding places, and only that one", async () => {
    openPlan();
    fireEvent.click(screen.getAllByRole("button", { name: /2\s*核心诡计/ })[0]);

    /** 详情里每一处对应正文的那一格，去掉前面的序号（删掉一处之后序号会重排）。 */
    const places = () =>
      screen
        .getAllByRole("button", { name: /^跳转到第 \d+ 处对应正文$/ })
        .map((jump) => (jump.previousElementSibling?.textContent ?? "").replace(/^\d+\./, ""));
    const before = places();
    expect(before).toHaveLength(5);
    expect(new Set(before).size).toBe(5);

    fireEvent.click(screen.getByRole("button", { name: "删除第 2 处对应正文" }));
    expect(places()).toEqual([before[0], ...before.slice(2)]);

    const deletions = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([, init]) => (init?.method ?? "GET").toUpperCase() === "DELETE")
        .map(([input]) => String(input));
    await waitFor(() => expect(deletions()).toEqual(["/api/text-refs/ref-n8-2"]));
    await waitFor(() => expect(screen.getByTestId("save-status").textContent).not.toContain("保存中"));
    // 删完回来没对不上账、没回滚：横条上什么都没有，剩下那四处还是那四处。
    expect(screen.queryByRole("alert")).toBeNull();
    expect(places()).toEqual([before[0], ...before.slice(2)]);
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
    const bar = screen.getByRole("button", { name: "计划检查 · 2" });
    expect(bar).toHaveAttribute("aria-expanded", "false");
    expect(planCheckTexts()).toEqual([]);

    fireEvent.click(bar);
    expect(bar).toHaveAttribute("aria-expanded", "true");
    expect(planCheckTexts()).toHaveLength(2);
  });

  // 一个写着「计划检查 · 0」的空壳，是让作者每次都确认一遍没事。
  it("renders no bar at all on a node with nothing to say", () => {
    openPlan();
    selectNode("当众揭穿");

    expect(screen.queryByRole("button", { name: /计划检查/ })).toBeNull();
  });

  // 上一条那个节点是空的——没有对应正文也没有子节点，两条检查都还没开口就
  // 返回了。这一条要的是另一种 0：名册第三十七行有对应正文、有对应时间、有
  // 子节点，两条检查都真跑了一遍，跑完没话说。作者最常看见的正是这一种，
  // 而它在此之前凑不出来（撤掉的那条判定会在这里响一声）。
  it("renders no bar on a node whose breakdown checks out", () => {
    openPlan();
    fireEvent.click(screen.getByRole("button", { name: "下钻到沈砚入巡夜司" }));
    fireEvent.click(
      screen.getAllByRole("button", { name: /^[\d.]+名册第三十七行/ })[0],
    );

    expect(screen.getByLabelText("节点标题")).toHaveValue("名册第三十七行");
    expect(screen.queryByRole("button", { name: /计划检查/ })).toBeNull();
  });

  // 箭头是画出来的，不是打出来的：⌄(U+2304)、⌵(U+2335) 在技术符号区，各字体的
  // 字面大小和基线都不统一，换成另一个字符只是换一种歪法。这两条各守一件事——
  // 去掉旋转只有前一条红，改回字符只有后一条红。
  it("turns the chevron over when the checks open, instead of swapping the mark", () => {
    openPlan();
    selectNode("青绫私信");

    const bar = screen.getByRole("button", { name: "计划检查 · 2" });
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
    ["计划检查 · 2", "对应时间", "选择对应正文位置"].forEach((name) => {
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
    pickChapterVia("选择对应正文位置", "第2章 名册");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("button", { name: "添加对应正文" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "跳转到第 2 处对应正文" }),
    ).toBeNull();
  });

  it("starts clean after a cancel rather than reopening the old draft", () => {
    openPlan();

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
    pickChapterVia("选择对应正文位置", "第2章 名册");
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
    pickChapterVia("选择对应正文位置", "第2章 名册");
    fireEvent.click(screen.getByRole("button", { name: "添加对应正文" }));

    expect(
      screen.getByRole("button", { name: "跳转到第 2 处对应正文" }),
    ).toBeInTheDocument();
  });

  it("splits into start and end only once a range is asked for", () => {
    openPlan();

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
    pickChapterVia("选择对应正文位置", "第2章 名册");
    fireEvent.click(screen.getByLabelText("选取范围"));

    // 勾选时终点先跟上起点，只有真要改才动第二个。
    expect(
      screen.getByRole("button", { name: "选择对应正文起点" }),
    ).toHaveTextContent("第2章 名册");
    expect(
      screen.getByRole("button", { name: "选择对应正文终点" }),
    ).toHaveTextContent("第2章 名册");

    pickChapterVia("选择对应正文终点", "第4章 南市");
    expect(
      screen.getByRole("button", { name: "选择对应正文终点" }),
    ).toHaveTextContent("第4章 南市");
  });

  it("drops the end when the range is unchecked again", () => {
    openPlan();

    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
    pickChapterVia("选择对应正文位置", "第2章 名册");
    fireEvent.click(screen.getByLabelText("选取范围"));
    pickChapterVia("选择对应正文终点", "第4章 南市");
    fireEvent.click(screen.getByLabelText("选取范围"));
    fireEvent.click(screen.getByRole("button", { name: "添加对应正文" }));

    // 收起范围后加出来的是单点，而不是被一个看不见的旧终点悄悄拉长。
    const row = screen
      .getByRole("button", { name: "跳转到第 2 处对应正文" })
      .closest("div")!;
    expect(row.textContent).toContain("第2章 名册");
    expect(row.textContent).not.toContain("第4章 南市");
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

    // 找的名字从 ~~「第二章 名册」~~ 收成「名册」:正文抬头拆成三行之后,
    // 「第X章」自己占一行,h1 里只剩章名。判据没变——跳没跳对章。
    expect(screen.getByRole("heading", { name: "名册" })).toBeInTheDocument();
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

// --- 计划树：光标停在哪个节点上 ----------------------------------------------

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

/** 树里被点亮的那些行——`aria-current` 是那道高亮说给读屏用户听的那一份。 */
const highlighted = () =>
  screen
    .queryAllByRole("button", { current: true })
    .map((button) => button.textContent ?? "");

describe("node tree: which plan node is this passage", () => {
  it("highlights the one node the caret's passage belongs to, and only it", () => {
    // 唯一覆盖第三章的节点埋在第二层：高亮常驻，不需要先下钻到它那一层。
    const top = { ...covering("top", "l1", null, "c1"), title: "上层" };
    const deep = { ...covering("deep", "l1", "t3"), parentId: "top" };
    openPlanWith([top, deep]);

    expect(highlighted()).toHaveLength(1);
    expect(highlighted()[0]).toContain("节点 deep");
  });

  it("keeps the highlight on its own row rather than over the whole subtree", () => {
    // 高亮的这一行有后代。竖线画在这一行的按钮上，不在装着「这一行 + 全部
    // 后代行」的那个容器上——挂错地方会画成一条罩住整棵子树的长竖线。
    const top = covering("top", "l1", "t3");
    const kid = { ...covering("kid", "l1", "t1", "c1"), parentId: "top" };
    openPlanWith([top, kid]);

    const row = screen.getByRole("button", { current: true });
    expect(row.textContent).toContain("节点 top");
    expect(row.contains(screen.getByTestId("caret-rail"))).toBe(true);
    // 后代那一行不在这颗按钮里，所以竖线也够不到它。
    const kidRow = screen
      .getAllByRole("button")
      .find((button) => button.textContent?.includes("节点 kid"))!;
    expect(row.contains(kidRow)).toBe(false);
  });

  it("shows the highlight and the selection at once, neither covering the other", () => {
    openPlanWith([covering("here", "l1", "t3")]);

    const row = screen.getByRole("button", { current: true });
    fireEvent.click(row);

    const after = screen.getByRole("button", { current: true });
    // 选中态是琥珀底，高亮是另外那层罩子加竖线——同一行上两者都还在。
    // 断言 class 是脆的，但「选中」在这棵树上没有别的出口。
    expect(after.className).toContain("#fff8e8");
    expect(after.contains(screen.getByTestId("caret-rail"))).toBe(true);
  });

  it("highlights nothing when two nodes cover the caret and disagree about when", () => {
    openPlanWith([
      covering("main", "l1", "t2"),
      covering("side", "l2", "t4"),
      covering("far", "l1", "t1", "c1"),
    ]);

    // 分歧没有一个可高亮的答案——两行都点亮等于把分歧说成了共识。
    expect(highlighted()).toEqual([]);
    // 也不再拦下作者问一句：常驻反馈不该弹窗。
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("highlights nothing, and says nothing, when no node covers the caret", () => {
    // 唯一的节点标在第一章，第三章的时间是沿用来的——沿用不指向任何节点。
    openPlanWith([covering("elsewhere", "l1", "t1", "c1")]);

    expect(highlighted()).toEqual([]);
    // 没命中就是没有高亮：不出提示块，也不留那颗按钮。
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByLabelText("跳到此刻对应的计划节点")).toBeNull();
  });

  it("highlights the row on whichever line the node sits on", () => {
    // 侧栏本来就把所有线的树都渲染出来，「节点在另一条线上」不再是一种失败。
    openPlan();

    const row = screen.getByRole("button", { current: true });
    expect(row.textContent).toContain("核心诡计 · 青绫辨伪");
    // 高亮不替作者换线：中间栏还停在主线上。
    expect(screen.getByLabelText("节点标题")).not.toHaveValue(
      "核心诡计 · 青绫辨伪",
    );
  });

  it("drops the sidebar's note about which layer is editable", () => {
    openPlan();
    expect(screen.queryByText(/最深的一层在线上编辑/)).toBeNull();

    // 中间栏祖先层卡片上那个「参考与导航」讲的是另一件事，留着。
    fireEvent.click(
      screen.getByRole("button", { name: "下钻到沈砚入巡夜司" }),
    );
    expect(screen.getAllByText("参考与导航").length).toBeGreaterThan(0);
  });
});

// --- 顶栏二级项：当前这一页的版图 --------------------------------------------

/**
 * 作者 2026-09-07：「点击故事计划时，能有下方选项：故事线（原节点树改名）、大纲
 * （原卷与章）、时间轴、时序图，这个版图切换的功能整合到顶栏菜单中，删除侧栏的
 * 视图切换。同样地，世界观下面也有选项：设定卡、参考资料，删除左侧栏的设定、
 * 资料切换。」
 *
 * 这一组问三件事：名字与顺序是不是作者给的那一份、点下去**换的是屏幕上那一格**
 * 而不只是按钮的高亮、以及三页的二级项不同框（创作页一条都不出）。
 */
describe("顶栏二级项 · 版图切换", () => {
  /** 顶栏那一行二级项，自左至右。它有自己的 `aria-label`，不会撞上主导航那一排。 */
  const topPanes = () =>
    within(screen.getByRole("navigation", { name: "版图" }))
      .getAllByRole("button")
      .map((button) => button.textContent ?? "");

  /** 世界观页左边那一列——设定/资料那两颗原来就钉在这里面。 */
  const worldLeftColumn = () =>
    screen.getByPlaceholderText("搜索设定与参考资料").closest("aside")!;

  it("计划页上是作者定的四个名字和顺序，旧名字一个都不剩", () => {
    openPlan();

    // 时间轴排在时序图前面，和原来那一排不一样——顺序也是作者给的。
    expect(topPanes()).toEqual(["故事线", "大纲", "时间轴", "时序图"]);
    expect(screen.queryByRole("button", { name: "节点树" })).toBeNull();
    expect(screen.queryByRole("button", { name: "卷与章" })).toBeNull();
  });

  it("点「大纲」，换掉的是屏幕上那一格", () => {
    openPlan();
    // 认那一格里的内容，不认按钮的高亮：只问 `aria-current`，把 `onClick` 摘掉
    // 照样绿——那时候作者点下去屏幕上什么都不会变。
    //
    // 认的是**那个可写的框**，不是光凭这个名字找。这一页的右栏上现在挂着「正在
    // 参考」（2026-09-09 起三个页面同一份），它把卷纲也列成一行，那一行的可访问名
    // 一字不差就是这一个——不限定角色的话，还没点「大纲」这句就已经撞上它了。
    expect(screen.queryByRole("textbox", { name: "卷纲 · 卷一 · 青绫" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    expect(
      screen.getByRole("textbox", { name: "卷纲 · 卷一 · 青绫" }),
    ).toBeInTheDocument();

    // 改名要改到底：顶栏写「大纲」、进来这一格的抬头还写「卷与章」的话，作者看见的
    // 是两个名字。（创作页那棵「卷与章」树不在这一页上，不会误伤。）
    expect(screen.queryByText("卷与章")).toBeNull();
  });

  it("世界观页上是两颗，左列里那一对连同它们的条数一起没了", () => {
    openPlan();
    goTo("世界观");

    expect(topPanes()).toEqual(["设定卡", "参考资料"]);

    // 左列顶上原来摆着〔设定 N｜资料 N〕。搬上顶栏之后左列里一颗都不该剩——
    // 分清左列和顶栏，问的是「左列里没有」，不是「整页上没有」。
    expect(
      within(worldLeftColumn()).queryByRole("button", { name: /^设定/ }),
    ).toBeNull();
    expect(
      within(worldLeftColumn()).queryByRole("button", { name: /^资料/ }),
    ).toBeNull();

    // 设定卡自己那三格没有动，还在左列里。
    for (const view of ["概念", "关系", "此刻"]) {
      expect(
        within(worldLeftColumn()).getByRole("button", { name: view }),
      ).toBeInTheDocument();
    }
  });

  it("点「参考资料」，换掉的是屏幕上那一格", () => {
    openPlan();
    goTo("世界观");
    expect(screen.queryByLabelText("参考资料正文")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "参考资料" }));
    expect(screen.getByLabelText("参考资料正文")).toBeInTheDocument();
  });

  it("创作页没有版图，那一行整条不出现", () => {
    openPlan();
    goTo("创作");

    // 三页的二级项不同框：创作页上一条都不该有，别页那几颗也不该跟过来。
    expect(screen.queryByRole("navigation", { name: "版图" })).toBeNull();
    for (const label of ["故事线", "大纲", "时序图", "设定卡", "参考资料"]) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    }
  });
});

// --- 侧栏「此刻」只跟当前页 --------------------------------------------------

/**
 * ~~世界观页与故事计划页上~~ **世界观页上**「此刻」的那一块。
 *
 * 标注 5 先把这两页的此刻从顶栏那条横栏收进了统一侧边栏的抬头
 * （`SidebarHeader kicker="此刻"` 里的 `NowSidebarBlock`）；作者 2026-09-07 又把
 * 横栏整条撤掉，于是只剩这一副摆法。下面这一组问的还是同一件事——「当前这一页有
 * 没有拨到别处、只说它一页的事、拨走了怎么回来」——只是照它现在摆的地方去问。
 *
 * ~~故事计划页也有一块。~~ 2026-09-10 作者裁掉了：「选2，整块删掉，连抬头一起」
 * （理由见 `VariantA.tsx` 的 `useNowDrifts` 头上）。**所以这个取值器今天只服务
 * 世界观页**——它靠 `getByText("此刻")` 找那块抬头，在故事计划页上会当场抛，
 * 那正是它该有的样子：那一页不再有此刻抬头，不该有测试还能从它身上读出东西来。
 *
 * 回去的那颗按钮念的是「回到此刻」（~~「回到当前时刻」~~——作者 2026-09-12：屏幕上两颗
 * 「回到……」都叫「⟳ 回到此刻」）。
 */
/**
 * ~~`describe("此刻 in the sidebar: only the page in front of the author")`~~
 * 2026-09-20 整组撤掉：那块侧栏抬头（`SidebarHeader kicker="此刻"` 里的
 * `NowSidebarBlock`）被作者删了（「删除这部分」），屏幕上再没有「此刻」那两个字、
 * 没有那条「⚠ 当前正在查看…」，也没有那颗「回到此刻」。组里四条问的全是它。
 *
 * **三件事跟着搬了家，不是漏测**：
 *
 * 1. 「回到此刻」还在——在版本条上（`VersionRail.tsx:186`），它自己的判据在
 *    `WorldWorkbench.test.tsx` 那一族；
 * 2. 「创作页没有自己的查看时间、读的是当前故事时间」照旧成立，下面那一条留着；
 * 3. 「两页各有各的查看时间」由 `session` 那一层的判据管，本来就不靠这块抬头。
 */
function dialWorldAway() {
  render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "世界观" }));
  const rail = screen.getByRole("button", { name: "上一个更新版本" });
  fireEvent.click(rail);
}

const goTo = (surface: string) =>
  fireEvent.click(screen.getByRole("button", { name: surface }));

describe("此刻：抬头撤掉之后，剩下的那几句话", () => {
  it("创作页读的是它自己那一份：当前故事时间", () => {
    dialWorldAway();
    goTo("创作");

    // 创作页没有自己的查看时间，别页拨到哪儿它都做不了什么。
    expect(screen.queryByText(/正在查看/)).toBeNull();
    expect(screen.queryByLabelText(/回到(此刻|当前时刻)/)).toBeNull();
    /*
     * 断的是**这一页读的是「当前故事时间」这一份**，不是某一个具体的时刻名：
     * 时刻名跟着光标停在哪一章走，写死一个名字会让这条红在一件它没打算问的事上
     * （2026-09-20 实测踩过——旧那个 fixture 把两页都拨走，落点和这里不一样）。
     */
    expect(screen.getByLabelText(/^当前故事时间：/)).toBeInTheDocument();
  });

  it("三页的侧栏上都没有「此刻」那块抬头了", () => {
    dialWorldAway();

    for (const surface of ["创作", "故事计划", "世界观"]) {
      goTo(surface);
      const sidebar = screen.getByRole("complementary", { name: "统一侧边栏" });
      // 连那个 kicker 都不该在：整块没了，不是藏起来。
      expect(within(sidebar).queryByText("此刻")).toBeNull();
      expect(within(sidebar).queryByText(/正在查看/)).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// 空包上的插入位
// ---------------------------------------------------------------------------

/**
 * 默认写入桩本身就是一个 `vi.fn`（`test-setup.ts`），所以「发过什么」直接从它
 * 身上读，不必再桩一层。
 */
/** 写入排在队列里发，所以断言之前要把队列跑完。同 `session.test.tsx`。 */
async function settleWrites() {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
}

function requestsTo(path: string) {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.map(([input, init]) => ({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    }))
    .filter((sent) => sent.url.includes(path));
}

/**
 * 空包上的故事线视图（作者 2026-10-04：「没有添加故事线的时候，不要显示中间的故事线层次，会让人困惑」）。
 *
 * ~~空包上的插入位照旧渲染、按下去一个请求都不发（岔路 E-甲，AC1）~~ —— E-甲 作废：没有线时中间不画
 * 节点层次（面包屑、当前层、插入位），右边的节点详情也不画，整块只有一句 `NO_STORY_LINES_YET`。原来那条
 * AC1 问的「一个请求都不发」照旧问，只是现在连那颗按钮都没有了。
 *
 * 判空认的是会话交出来的 `lineId`（`null` ⟺ 一条线都没有）。有三条路会让作者那一份「有线却是 null」或
 * 「指着一条不在了的线」，下面各一条：采纳加线、整本重读、建线没存住回滚。
 */
describe("空包上的故事线视图", () => {
  const insertSlots = () => screen.queryAllByRole("button", { name: /插入节点/ });
  /** 中间那一块里有线时才有的东西：当前层那一行、节点数、右边详情那一格。 */
  const nodeLayers = () => ({
    当前层: screen.queryByText("当前层"),
    详情: document.querySelector("[data-plan-details]"),
    详情空态: screen.queryByText("先在线上添加一个节点。"),
  });
  const LINE = { id: "line-adopted", position: 0, title: "北衙旧案", color: "#0f766e" };

  function openEmptyPlan(start: Work = emptyWork) {
    const seen: { current: Session | null } = { current: null };
    function Capture() {
      seen.current = useSession();
      return null;
    }
    render(
      <SessionProvider work={start} initialSurface="plan">
        <Capture />
        <VariantA />
      </SessionProvider>,
    );
    return () => {
      if (seen.current === null) throw new Error("session missing");
      return seen.current;
    };
  }

  /**
   * 证伪：「没线也画 `NodeChain`」（把空态那一支拿掉、照旧画节点那一组），这一条红在插入位那一句上。
   *
   * 后半那句「一个请求都不发」是原来 AC1 的断言，原样留着：静默的空操作和悄悄失败的写入在屏幕上是同一个
   * 样子，区别只在有没有一个 `lineId` 是 `""` 的 POST 出去过。
   */
  it("没有故事线：中间没有插入位、没有节点层次，右边没有详情，只有那一句；一个请求都不发", async () => {
    const session = openEmptyPlan();

    expect(screen.getByText(NO_STORY_LINES_YET)).toBeInTheDocument();
    expect(insertSlots()).toEqual([]);
    expect(nodeLayers()).toEqual({ 当前层: null, 详情: null, 详情空态: null });
    // 那句被推翻的话不在了。
    expect(screen.queryByText(/插入位按下去不会有节点落下来/)).toBeNull();
    // 左边那个建线框还在：空态里那句话指的就是它。
    expect(screen.getByRole("textbox", { name: "新建故事线" })).toBeInTheDocument();
    expect(session().lineId).toBeNull();

    // 写入是排队发的，当场读 `fetch` 永远是空的——那是个假绿。断言点在队列跑完之后。
    await settleWrites();
    expect(requestsTo("/plan-nodes")).toEqual([]);
  });

  /**
   * 证伪：「有线也只画空态」（空态那一支的条件写成恒真），这一条红在插入位那一句上。
   */
  it("建出第一条线：那一句走了，中间当场换成节点那一组，插入位按下去发的是新线的 id", async () => {
    openEmptyPlan();
    expect(insertSlots()).toEqual([]);

    fireEvent.change(screen.getByRole("textbox", { name: "新建故事线" }), { target: { value: "主线" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "新建故事线" }), { key: "Enter" });
    await settleWrites();
    const lineId = requestsTo("/story-lines")[0].body.id;

    expect(screen.queryByText(NO_STORY_LINES_YET)).toBeNull();
    expect(screen.getByText("当前层")).toBeInTheDocument();
    expect(screen.getByText("主线 · 根层")).toBeInTheDocument();
    expect(document.querySelector("[data-plan-details]")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "在第 1 个位置插入节点" }));
    await settleWrites();
    const sent = requestsTo("/plan-nodes");
    expect(sent).toHaveLength(1);
    expect(sent[0].body.lineId).toBe(lineId);
  });

  /**
   * `addStoryLine`（采纳 AI 的「故事线新增」、撤回「故事线删除」）建完**不切过去**——作者那一份在空包上还是
   * `null`。不在会话里收口的话，左边一排有了这条线，中间却说「还没有故事线」。
   *
   * 证伪：会话交出去的不再派生、直接交作者那一份，这一条红在 `session().lineId` 那一句上。
   */
  it("空包上采纳一条加线（`addStoryLine`）：中间画那条线，不说还没有故事线", async () => {
    const session = openEmptyPlan();
    expect(screen.getByText(NO_STORY_LINES_YET)).toBeInTheDocument();

    act(() => session().addStoryLine(LINE));
    await settleWrites();

    expect(session().lineId).toBe(LINE.id);
    expect(screen.queryByText(NO_STORY_LINES_YET)).toBeNull();
    expect(screen.getByText(`${LINE.title} · 根层`)).toBeInTheDocument();
    expect(insertSlots().length).toBeGreaterThan(0);
  });

  /**
   * 结构类写入失败一律回滚（`writeQueue.ts`）：空包上建第一条线没存住，线退回去了，作者那一份还指着它。
   * 不收口的话中间照旧画节点那一组、插入位按下去发一条不存在的线的 id。
   *
   * 证伪：交出去的 `lineId` 不核「那条线还在不在」，这一条红在 `session().lineId` 那一句上。
   */
  it("空包上建第一条线没存住（回滚）：线没了，中间回到那一句", async () => {
    const answer = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === "/api/story-lines" && (init?.method ?? "GET").toUpperCase() === "POST"
          ? new Response(JSON.stringify({ detail: "写不进去" }), { status: 500 })
          : answer(input, init),
      ),
    );
    const session = openEmptyPlan();

    fireEvent.change(screen.getByRole("textbox", { name: "新建故事线" }), { target: { value: "主线" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "新建故事线" }), { key: "Enter" });
    await settleWrites();

    expect(requestsTo("/story-lines")).toHaveLength(1);
    await waitFor(() => expect(session().planWork.lines).toEqual([]));
    expect(session().lineId).toBeNull();
    expect(screen.getByText(NO_STORY_LINES_YET)).toBeInTheDocument();
    expect(insertSlots()).toEqual([]);
  });

  /**
   * `reloadWork`（全局历史还原、导入之后重读）整本换掉，不重挑线。
   *
   * 证伪：交出去的不再派生——还原前没线、还原后有线，那一份还是 `null`，红在第一句 `lineId` 上；只核「在不在」、
   * 不在就交 `null`（不退到第一条）的话，第二条红。
   */
  it("整本重读之后有线了（原来一条都没有）：中间画第一条线", async () => {
    const answer = globalThis.fetch;
    const restored: Work = { ...emptyWork, revision: emptyWork.revision + 1, lines: [LINE] };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === "/api/work" && (init?.method ?? "GET").toUpperCase() === "GET"
          ? new Response(JSON.stringify(restored), { status: 200, headers: { "Content-Type": "application/json" } })
          : answer(input, init),
      ),
    );
    const session = openEmptyPlan();
    expect(screen.getByText(NO_STORY_LINES_YET)).toBeInTheDocument();

    await act(async () => {
      expect(await session().reloadWork()).toBe(true);
    });

    expect(session().lineId).toBe(LINE.id);
    expect(screen.queryByText(NO_STORY_LINES_YET)).toBeNull();
    expect(screen.getByText(`${LINE.title} · 根层`)).toBeInTheDocument();
  });

  it("整本重读之后作者指着的那条线不在了：落到第一条，不指着空", async () => {
    const answer = globalThis.fetch;
    const OTHER = { id: "line-restored", position: 0, title: "还原出来的线", color: "#b45309" };
    /*
      还原出来的包里**至少两条线**，第一条 ≠ 最后一条。只有一条的话「第一条」和「最后一条」是同一条，退路写成
      `storyLines[storyLines.length - 1]` 这一条照样绿（CONTROL 10-05 打出来的：82/82 没咬住）。
    */
    const LATER = { id: "line-restored-2", position: 1, title: "还原出来的第二条线", color: "#0f766e" };
    const before: Work = { ...emptyWork, lines: [LINE] };
    const restored: Work = { ...emptyWork, revision: emptyWork.revision + 1, lines: [OTHER, LATER] };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === "/api/work" && (init?.method ?? "GET").toUpperCase() === "GET"
          ? new Response(JSON.stringify(restored), { status: 200, headers: { "Content-Type": "application/json" } })
          : answer(input, init),
      ),
    );
    const session = openEmptyPlan(before);
    expect(session().lineId).toBe(LINE.id);

    await act(async () => {
      expect(await session().reloadWork()).toBe(true);
    });

    expect(session().lineId).toBe(OTHER.id);
    expect(screen.getByText(`${OTHER.title} · 根层`)).toBeInTheDocument();
    expect(screen.queryByText(`${LATER.title} · 根层`)).toBeNull();
  });
});
