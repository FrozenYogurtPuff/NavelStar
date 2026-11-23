import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider, useSession, type Session } from "../session";
import { emptyWork, work } from "../fixture";
import { COMPOSING } from "../ime.testkit";
import { recordScrolls, restoreScrollProbe } from "./scrollProbe";
import { rowHalf } from "./TimelineWorkbench";
import { NO_TIME_POINTS_YET, TIMELINE_EMPTY_DETAIL } from "./Onboarding";
import { VariantA } from "./VariantA";
import { railButton } from "./railTestKit";

afterEach(restoreScrollProbe);

function openTimeline() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
}

/**
 * Every tree row, with the state its caret is in. That state used to ride
 * along in the row's own text — the first character was ▼ or ► — and a drawn
 * caret puts nothing in the text at all, so it is read off the caret instead.
 * Spelled out rather than reusing the old characters: the screen no longer has
 * either of them on it.
 */
const rowStates = () =>
  screen.getAllByRole("button").flatMap((button) => {
    const caret = button.querySelector("[data-caret]");
    if (!caret) return [];
    return [`${caret.getAttribute("data-caret")}:${button.textContent?.trim() ?? ""}`];
  });

/** 顶栏那颗点念出来的那个词：保存中 / 已保存 / 未保存（`VariantA` 的 `SaveDot`）。 */
const dot = () => screen.getByTestId("save-status").textContent ?? "";

/**
 * 等这一笔写入**走完一个来回**再断言。
 *
 * 删除是这一页上唯一会发真请求的操作，而**回滚是 `.then()` 里跑的**：它落在断言
 * 之前还是之后，取决于那一次的微任务排布（`test-setup.ts` 开头警告的正是这件事）。
 * 同步断言「删掉的那一行不在屏幕上了」于是问不出任何东西——它在回滚把那一行放回来
 * 之前就已经看过一眼了，所以桩回什么它都绿。
 * 按 `.trellis/spec/guides/can-this-check-fail.md`：**绿只有在红可达时才是信息。**
 *
 * `submit` 是同步把这一档推成「保存中」的（`writeQueue.ts:443`），所以「不再是保存
 * 中」就是这一笔已经收场——成了是「已保存」，砸了是「未保存」。
 */
const settled = () => waitFor(() => expect(dot()).not.toContain("保存中"));

/**
 * 横条上那句话，没有横条就是 `null`（`VariantA` 的 `WriteErrorNotice`）。
 *
 * 取 `textContent` 而不是断言元素本身为空，是为了让红的时候**失败信息里就是那句
 * 话**——「时间轴「…」没能从包里删掉…」直接印出来，而不是一句「收到了一个
 * HTMLElement」，还要再回来一趟才知道是哪一样对不上。
 */
const writeErrorText = () => screen.queryByRole("alert")?.textContent ?? null;

/**
 * 这一次测试里真发出去的那些删除请求的地址。
 *
 * 只挑 `DELETE`，不问「一个请求都没发过吗」：上面那条改名的测试留了一笔防抖里的
 * `PATCH`，它会在后面某一条测试的桩上落地（`fetch` 是每条测试各装一个的）。那笔
 * 与删不删无关，把它算进来只会让这条断言随测试顺序时红时绿。
 */
const deletionsSent = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(
      ([, init]) => (init?.method ?? "GET").toUpperCase() === "DELETE",
    )
    .map(([input]) => String(input));

describe("timeline page", () => {
  it("opens instead of leaving the toggle inert", () => {
    openTimeline();
    expect(screen.getByLabelText("筛选时间点")).toBeInTheDocument();
  });

  it("reads story order straight down the tree", () => {
    openTimeline();
    const list = screen.getByLabelText("筛选时间点").closest("aside")!;
    const labels = within(list)
      .getAllByRole("button")
      .map((button) => button.textContent ?? "");
    const at = (title: string) =>
      labels.findIndex((label) => label.includes(title));
    expect(at("三年前")).toBeLessThan(at("入司夜"));
    expect(at("入司夜")).toBeLessThan(at("青绫抵司"));
    expect(at("青绫抵司")).toBeLessThan(at("结案前夜"));
  });

  it("draws every fold mark on the page instead of spelling it", () => {
    openTimeline();
    const list = screen.getByLabelText("筛选时间点").closest("aside")!;

    expect(list.textContent).not.toMatch(/[▼►]/);
    // 「不含 ▼」把标记全删掉也满足，所以还要它们真在那儿。
    expect(list.querySelectorAll("[data-caret] svg").length).toBeGreaterThan(0);
  });

  it("keeps an empty folder visible so there is something to drag into", () => {
    openTimeline();
    expect(rowStates()).toContain("open:卷二 · 未名");
  });

  it("folds a folder away and back", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫案发/ }));
    expect(screen.queryByRole("button", { name: /^南市火后/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^青绫案发/ }));
    expect(screen.getByRole("button", { name: /^南市火后/ })).toBeInTheDocument();
  });

  it("filters by title without breaking the tree apart", () => {
    openTimeline();
    fireEvent.change(screen.getByLabelText("筛选时间点"), {
      target: { value: "火后" },
    });
    expect(screen.getByRole("button", { name: /^南市火后/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^入司夜/ })).toBeNull();
    // 祖先文件夹要留着，否则命中项会变成孤儿行。
    expect(rowStates()).toContain("open:青绫案发");
  });

  /**
   * PRD（`08-14-first-version-scope`）：「页内筛选框可按**标题与描述**过滤」。上面那条只筛标题；南市火后的描述是
   * 「火不是意外。信与火指向同一处。」，筛「意外」只能靠描述命中它。
   */
  it("filters by description too, not only by title", () => {
    openTimeline();
    fireEvent.change(screen.getByLabelText("筛选时间点"), {
      target: { value: "意外" },
    });
    expect(screen.getByRole("button", { name: /^南市火后/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^入司夜/ })).toBeNull();
  });

  /**
   * PRD（`08-14-first-version-scope`）：「引用计数可见」。每一行尾巴上写着这一刻被多少节点 / 对应正文、多少张快照引用；
   * 登场 / 退场落在这里的卡也写出来——「无引用」不收这样的时刻，行上得看得出为什么（149-FE）。青绫抵司：计划节点 n3 与
   * 对应正文 ref-n8-3 两处、快照三张（k1 / k3 / rel1）、登场两张（k5 / rel1）。
   */
  it("shows on each row how much points at the moment", () => {
    openTimeline();
    expect(listRow(/青绫抵司/)).toHaveTextContent("2节点·3快照·2登场/退场");
  });

  it("says so plainly when a filter matches nothing", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: "无引用" }));
    expect(screen.getByText("没有符合的时间点。")).toBeInTheDocument();
  });

  it("creates an empty folder that can then be renamed", async () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: "新建文件夹" }));

    const title = screen.getByLabelText("文件夹名称");
    expect(title).toHaveValue("新文件夹");
    fireEvent.change(title, { target: { value: "卷三" } });
    expect(rowStates()).toContain("open:卷三");
    // 改名走的是合并器（`session.updateTimeNode` 防抖 300ms）。断言完就收工的话，
    // 那一笔 PATCH 会在这条测试**结束之后**才发出去，落到下一条测试新装的那个
    // `fetch` 桩上——一条别人写的测试，忽然多出一次谁也没做过的写。等它走完一个
    // 来回再收工，这一笔就落在自己家里。
    await settled();
  });

  /**
   * 普查（110-BE）那一条的前端这一半：时间轴里新建一个空文件夹，存下去、重载之后还在、而且是空的。
   * 后端那一半（真的落盘、真的读回来）在 141-BE。
   *
   * 上面那条和拖拽那一族只问了屏幕上那一刻（「建出来能改名」「空的有一格坑」），没问**发出去的是
   * 什么**，也没问**再打开一次还在不在**。这一条两半都问：
   *
   * 1. 写入里它是一个 `kind: "folder"`，而且没有第二笔写入建在它里面——「空」在请求那一层就是空；
   * 2. 拿「后端存下的就是这一份」那个作品重新挂一次（换一份 work 重新渲染），树上那一行还在，
   *    紧跟着它的是那格「空文件夹」，不是一行孩子。
   */
  it("keeps a new empty folder an empty folder, in the write and after reopening", async () => {
    openTimeline();
    fireEvent.click(within(listPanel()).getByRole("button", { name: /新建文件夹/ }));
    await settled();

    const writes = vi
      .mocked(fetch)
      .mock.calls.filter(([, init]) => (init?.method ?? "GET").toUpperCase() !== "GET");
    const creates = writes
      .filter(
        ([input, init]) =>
          String(input) === "/api/time-nodes" && (init?.method ?? "").toUpperCase() === "POST",
      )
      .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
    expect(creates).toHaveLength(1);
    const [folder] = creates;
    expect(folder).toMatchObject({ kind: "folder", title: "新文件夹", parentId: null });
    expect(
      writes.some(([, init]) => String(init?.body ?? "").includes(`"parentId":"${String(folder.id)}"`)),
    ).toBe(false);

    cleanup();
    const reopened = {
      ...work,
      timeNodes: [
        ...work.timeNodes,
        {
          id: String(folder.id),
          parentId: null,
          position: Number(folder.position),
          kind: "folder" as const,
          title: String(folder.title),
          description: String(folder.description),
        },
      ],
    };
    render(
      <SessionProvider work={reopened} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "时间轴" }));

    const row = listPanel().querySelector(`[data-row-id="${String(folder.id)}"]`);
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("新文件夹");
    // 锁定（作者 10-21）起这一行和它旁边那颗锁包在一层里：空文件夹那一格紧跟在这一层后面。~~`row.nextElementSibling`~~。
    expect(row?.parentElement?.nextElementSibling?.getAttribute("data-testid")).toBe("empty-folder-well");
  });

  it("shows what is happening at a moment and what changes there", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫抵司/ }));

    expect(screen.getByText("此刻发生的计划节点")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /青绫私信/ })).toBeInTheDocument();
    // 标签带上关系类型：「谁对谁怎么样」比「谁连着谁」有用得多。
    expect(
      screen.getByRole("button", { name: /沈砚 →怀疑→ 程录事/ }),
    ).toBeInTheDocument();
  });

  /**
   * PRD（`08-14-first-version-scope`）：时间轴「能列出某一时间点上的计划节点……**并可跳转**」。卡片那三组的跳转由
   * 「opens the card at that moment from any of the three groups」钉着；计划节点这一组点下去该落到故事线上、
   * 选中的就是它——之前没有一条测试点过它。
   */
  it("jumps from a plan node listed at the moment to that node on the story line", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫抵司/ }));
    fireEvent.click(screen.getByRole("button", { name: /青绫私信/ }));

    expect(screen.getByLabelText("节点标题")).toHaveValue("青绫私信");
  });

  it("names the line on a node number, since each line numbers from one", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫抵司/ }));

    // 两条线都有自己的 2，只写数字会撞车。
    expect(screen.getByText("主线 · 2")).toBeInTheDocument();
    expect(screen.getByText("北衙旧案 · 2")).toBeInTheDocument();
  });

  it("carries the node's own words so the list reads on its own", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫抵司/ }));

    expect(
      screen.getByText("信只露纸，不露字。沈砚因纸识人。"),
    ).toBeInTheDocument();
  });

  it("shows what a card said before against what it says now", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫抵司/ }));

    expect(screen.getByText(/− 巡夜司夜官。三年前曾在北衙抄档/)).toBeInTheDocument();
    expect(screen.getByText(/＋ 巡夜司夜官。已认出青绫纸/)).toBeInTheDocument();
  });

  it("marks a card as new rather than inventing a previous version", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫抵司/ }));

    // 这张关系卡的存在区间就从此刻开始，没有旧版本可对照——所以它属于
    // 「新出现」，而不该在「改变」里跟一个不存在的旧版本对照。
    const appearing = screen.getByRole("group", {
      name: "此刻新出现的设定与关系",
    });
    expect(
      within(appearing).getByRole("button", { name: /沈砚 →怀疑→ 程录事/ }),
    ).toBeInTheDocument();

    const changing = screen.getByRole("group", {
      name: "此刻改变的设定与关系",
    });
    expect(
      within(changing).queryByRole("button", { name: /沈砚 →怀疑→ 程录事/ }),
    ).toBeNull();
  });

  it("dissolves a folder without disturbing what was inside", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫案发/ }));
    fireEvent.click(screen.getByRole("button", { name: "解散分组" }));

    expect(rowStates()).not.toContain("open:青绫案发");
    ["青绫抵司", "南市火后", "结案前夜"].forEach((title) => {
      expect(screen.getByRole("button", { name: new RegExp(`^${title}`) })).toBeInTheDocument();
    });
  });

  it("spells out the damage before deleting a moment", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫抵司/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    const prompt = confirm.mock.calls[0][0] as string;
    expect(prompt).toContain("个计划节点");
    expect(prompt).toContain("处对应正文");
    expect(prompt).toContain("个章节钉住");
    expect(prompt).toContain("张设定/关系卡");

    /**
     * 取消就什么都不做——而「什么都不做」是一个**缺席**，缺席本身不是证据。
     * 「那一行还在屏幕上」在答了「否」和「答了否却照删、只是回滚又把它放了回来」
     * 这两种情况下长得一模一样，所以这里问的是**有没有请求发出去**，那是这两件事
     * 唯一分得开的地方。
     */
    await settled();
    expect(deletionsSent()).toEqual([]);
    expect(writeErrorText()).toBeNull();
    expect(screen.getByRole("button", { name: /^青绫抵司/ })).toBeInTheDocument();
    confirm.mockRestore();
  });

  /**
   * PRD（`08-25-wire-the-writes:78`）：「确认框里的影响面数字与实际清掉的一致」。
   *
   * 删一个时刻，被清掉的卡有两种：这一刻上有快照的（快照删除），登场或退场时间就是这一刻的（那一端清空）。
   * 144-FE 量到确认框只数前一种：删青绫抵司说 3 张，实际清了 4 张——程录事从青绫抵司登场，那一端被清空，
   * 框里一个字没有。现在两行都从 `timeDeleteAccount` 数，和删除之后对账的 `clearedAccount` 同一把尺：
   * 快照 k1 / k3 / rel1 三张，登场 k5 / rel1 两张（rel1 两样都占，并起来正好是清掉的 4 张）。
   */
  it("确认框把登场 / 退场时间也数上：删青绫抵司，快照 3 张、登场或退场 2 张", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫抵司/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    const prompt = confirm.mock.calls[0][0] as string;
    expect(prompt).toContain("3 张设定/关系卡在这一刻的快照会被删除");
    expect(prompt).toContain("2 张设定/关系卡的登场或退场时间会被清空");
    confirm.mockRestore();
  });

  /**
   * 退场那一端同样算。夹具里没有哪张卡在青绫抵司退场，所以就地让巡夜司在那一刻退场：那一行变成 3 张。
   * 确认框要是另写一把只认登场的尺，这一条当场红。
   */
  it("退场时间落在这一刻的卡也算进那一行，不是只数登场", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const ending = {
      ...work,
      concepts: work.concepts.map((card) =>
        card.id === "k2" ? { ...card, existsUntil: "t3" } : card,
      ),
    };
    render(
      <SessionProvider work={ending} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
    fireEvent.click(screen.getByRole("button", { name: /^青绫抵司/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    expect(confirm.mock.calls[0][0] as string).toContain(
      "3 张设定/关系卡的登场或退场时间会被清空",
    );
    confirm.mockRestore();
  });

  /**
   * 「无引用」那一格底下就是「全部删除」。一个时刻只被某张卡当作退场时间，它就不是没人引用——列进去、
   * 一键删掉，那张卡的退场时间就悄悄没了，而那句确认说的是「没有任何引用的时间点」。和确认框同一把尺。
   */
  it("「无引用」不把谁的登场 / 退场时间当成没人引用", () => {
    const lone = {
      id: "t9",
      parentId: null,
      position: 99,
      kind: "point" as const,
      title: "只有退场的一刻",
      description: "",
    };
    const bound = {
      ...work,
      timeNodes: [...work.timeNodes, lone],
      concepts: work.concepts.map((card) =>
        card.id === "k2" ? { ...card, existsUntil: "t9" } : card,
      ),
    };
    render(
      <SessionProvider work={bound} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
    // 它确实在列表上……
    expect(listRow(/只有退场的一刻/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "无引用" }));
    // ……但不在「无引用」里。
    expect(
      within(listPanel()).queryByRole("button", { name: /^只有退场的一刻/ }),
    ).toBeNull();
  });

  it("clears the references a deleted moment leaves behind", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: /^青绫抵司/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    /**
     * 先等这一笔落地，再看屏幕。青绫抵司身上挂着四组引用（计划节点 n3、对应正文
     * ref-n8-3、第三章的钉住、三张卡的快照与存在区间），所以这一条同时是**那份
     * `cleared` 对不对得上**的检查：桩少数一组，删除当场判 cascade_mismatch，四个
     * 槽一起回滚，这一行就会被放回来。
     */
    await settled();
    expect(writeErrorText()).toBeNull();
    expect(screen.queryByRole("button", { name: /^青绫抵司/ })).toBeNull();

    // 计划页的对应时间选择里也不该再有它。
    fireEvent.click(screen.getByRole("button", { name: "故事线" }));
    fireEvent.click(screen.getByRole("button", { name: "对应时间" }));
    const picker = screen.getByRole("dialog");
    expect(
      within(picker).queryByRole("button", { name: "选择 青绫抵司" }),
    ).toBeNull();
    confirm.mockRestore();
  });

  /**
   * 删文件夹连里面的时刻一起走——**这一页上唯一一处 `deleted` 会多于一条的删除**。
   * 上面那两条删的都是叶子时刻，「子树漏掉了」在它们身上看不出来：一个没有子节点
   * 的时刻，整棵子树就是它自己。要让「子树算错了」变红，得真删一棵有内容的。
   */
  it("takes the moments inside a folder down with it", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openTimeline();
    // 点两下：行既选中也折叠，第二下把它重新展开——里面那三个时刻要留在屏幕上，
    // 才看得见它们有没有被放回来。
    fireEvent.click(screen.getByRole("button", { name: /^青绫案发/ }));
    fireEvent.click(screen.getByRole("button", { name: /^青绫案发/ }));
    fireEvent.click(screen.getByRole("button", { name: "连内容删除" }));

    await settled();
    expect(writeErrorText()).toBeNull();
    ["青绫案发", "青绫抵司", "南市火后", "结案前夜"].forEach((title) => {
      expect(
        screen.queryByRole("button", { name: new RegExp(`^${title}`) }),
      ).toBeNull();
    });
    confirm.mockRestore();
  });
});

describe("rowHalf", () => {
  it("reads the top of a row as above it", () => {
    expect(rowHalf(104, 100, 32)).toBe("before");
  });

  it("reads the bottom of a row as below it", () => {
    expect(rowHalf(128, 100, 32)).toBe("after");
  });

  it("gives the exact midpoint to the lower half, so neither is a gap", () => {
    expect(rowHalf(116, 100, 32)).toBe("after");
  });
});

// --- dragging ---------------------------------------------------------------

/** jsdom has no real DnD, so a minimal transfer object stands in. */
function transfer() {
  const data = new Map<string, string>();
  return {
    effectAllowed: "",
    dropEffect: "",
    setData: (key: string, value: string) => void data.set(key, value),
    getData: (key: string) => data.get(key) ?? "",
  };
}

/** Titles also appear inside the detail panel's diff, so rows are found in the list. */
const listPanel = () => screen.getByLabelText("筛选时间点").closest("aside")!;

/**
 * 列表里名字对得上的那一行（行按钮）。~~名字对得上的那一颗按钮~~：BATCHDELETE 第 1 步起每一行行尾有一颗 ×，读屏名「删除「X」」/「连内容删除「X」」里也带着
 * 名字，按名字找会多找到它（`data-time-remove`），这里只认行按钮。
 */
const listRow = (name: RegExp) => {
  const rows = within(listPanel())
    .getAllByRole("button", { name })
    .filter((button) => !button.hasAttribute("data-time-remove"));
  if (rows.length !== 1) throw new Error(`列表里名字对得上 ${String(name)} 的行有 ${rows.length} 个`);
  return rows[0];
};

/**
 * Which half of a moment's row was hit decides above vs below. It cannot be
 * driven from here: jsdom has no `DragEvent`, so Testing Library falls back to
 * a plain `Event` and `clientY` never arrives. It reads as 0 against a 0×0 box,
 * which lands in the lower half — so these drops all mean "below". The halving
 * itself is covered by the `rowHalf` unit tests.
 */
async function dragOnto(sourceName: RegExp, targetElement: Element) {
  const dataTransfer = transfer();
  fireEvent.dragStart(listRow(sourceName), { dataTransfer });
  fireEvent.dragOver(targetElement, { dataTransfer });
  fireEvent.drop(targetElement, { dataTransfer });
  /*
    放下以后先问一次会不会让卡的在场区间颠倒（`TimeMoveHost`，EXP-BATCH3 单 10 · T6；默认桩回「一张都不会」，`test-setup.ts`），问完才挪：等那一趟回来、
    挪的那一下落到屏幕上。~~同步就挪~~。
  */
  await act(async () => {
    for (let tick = 0; tick < 3; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const plainOrder = () =>
  listOrder().map((row) => row.replace(/\d+节点.*/, "").trim());

const listOrder = () => {
  return within(listPanel())
    .getAllByRole("button")
    // 锁定（作者 10-21）那一颗锁（`data-lock`）、行尾那颗 ×（`data-time-remove`，BATCHDELETE 第 1 步）跟在每一行旁边，不是一行。
    .filter((button) => !button.hasAttribute("data-lock") && !button.hasAttribute("data-time-remove"))
    .map((button) => button.textContent?.trim() ?? "")
    .filter((text) => !text.includes("新建") && !["全部", "有节点", "有快照", "无引用"].includes(text));
};

describe("timeline dragging", () => {
  it("moves a moment into a folder and story order follows the page", async () => {
    openTimeline();
    const folderRow = listRow(/卷二 · 未名/).closest("div")!;

    await dragOnto(/三年前/, folderRow);

    // 「三年前」原本在最前，拖进最后一个文件夹后就成了最晚的时刻。
    const order = listOrder();
    expect(order.at(-1)).toContain("三年前");
  });

  it("keeps a folder's contents with it when the folder moves", async () => {
    openTimeline();
    const target = listRow(/入司之前/).closest("div")!;

    await dragOnto(/青绫案发/, target);

    const order = listOrder().map((row) => row.replace(/\d+节点.*/, "").trim());
    const at = (title: string) => order.findIndex((row) => row.includes(title));
    // 文件夹连着它的三个时间点一起搬走了。
    expect(at("青绫抵司")).toBe(at("青绫案发") + 1);
    expect(at("南市火后")).toBe(at("青绫案发") + 2);
    expect(at("结案前夜")).toBe(at("青绫案发") + 3);
  });

  it("takes a drop anywhere on a moment's row, not just the gap above it", async () => {
    openTimeline();
    // 结案前夜 在「青绫案发」里,名册被点 在「卷一 · 青绫」里——跨层。
    await dragOnto(/结案前夜/, listRow(/名册被点/).closest("div")!);

    const order = plainOrder();
    expect(order[order.indexOf("名册被点") + 1]).toBe("结案前夜");
  });

  it("takes the highlight only from a move the author actually made", async () => {
    openTimeline();
    const highlighted = () =>
      within(listPanel())
        .getAllByRole("button")
        // The exact token, not a substring: `hover:bg-white/60` — the CSS
        // version this replaced — sits on every row and would match.
        // ~~`bg-white/60`~~ → `bg-[#fffdf9]/60`：作者 11-14 批的左侧导航，这一栏换成七页同一个骨架（悬停那一档半透明的暖白）。
        .filter((button) => button.className.split(" ").includes("bg-(color:--c-fffdf9)/60"))
        .map((button) => button.textContent?.replace(/\d+节点.*/, "").trim());

    const move = (name: RegExp, clientX: number) =>
      fireEvent.mouseMove(listRow(name).closest("div")!, {
        clientX,
        clientY: 200,
      });

    move(/结案前夜/, 40);
    expect(highlighted()).toEqual(["结案前夜"]);

    await dragOnto(/结案前夜/, listRow(/名册被点/).closest("div")!);

    // 指针没动,列表却变了。这时候点亮任何一行都是猜的。
    expect(highlighted()).toEqual([]);

    // 浏览器事后的重同步落在同一个坐标上,而且是按尚未重排的行发的——忽略。
    move(/南市火后/, 40);
    expect(highlighted()).toEqual([]);

    // 真动了一下,才点亮指针底下的那一行。
    move(/南市火后/, 41);
    expect(highlighted()).toEqual(["南市火后"]);
  });

  it("pins the drag ghost to one row, then takes the clone away", async () => {
    openTimeline();
    const setDragImage = vi.fn();
    const source = listRow(/名册被点/);

    fireEvent.dragStart(source, {
      dataTransfer: { ...transfer(), setDragImage },
    });

    // 不交代的话浏览器自己挑快照,在密集列表里会把邻居一起框进去。
    expect(setDragImage).toHaveBeenCalledTimes(1);
    const ghost = setDragImage.mock.calls[0][0] as HTMLElement;
    expect(ghost).not.toBe(source);
    expect(ghost.textContent).toContain("名册被点");
    expect(document.body.contains(ghost)).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.body.contains(ghost)).toBe(false);
  });

  it("still refuses a moment dropped on its own row", async () => {
    openTimeline();
    const before = listOrder();

    await dragOnto(/名册被点/, listRow(/名册被点/).closest("div")!);

    expect(listOrder()).toEqual(before);
  });

  it("gives a new empty folder an interior to drop into", async () => {
    openTimeline();
    fireEvent.click(
      within(listPanel()).getByRole("button", { name: /新建文件夹/ }),
    );

    // 新文件夹建在根层末尾,所以它的坑是最后一个。
    const well = screen.getAllByTestId("empty-folder-well").at(-1)!;
    await dragOnto(/三年前/, well);

    // 空文件夹在屏幕上没有内部,只有它自己那一行；下方那 8px 属于下一行,
    // 落偏几个像素时刻就掉在文件夹旁边而不是里面。
    const order = listOrder();
    expect(order.at(-2)).toContain("新文件夹");
    expect(order.at(-1)).toContain("三年前");
  });

  it("takes the interior away once the folder holds something", async () => {
    openTimeline();
    // fixture 里只有 卷二 · 未名 是空的。
    expect(screen.getAllByTestId("empty-folder-well")).toHaveLength(1);

    // 名册被点 来自卷一,卷一还剩别的孩子,所以不会腾出第二个空文件夹。
    await dragOnto(/名册被点/, listRow(/卷二 · 未名/).closest("div")!);

    expect(screen.queryAllByTestId("empty-folder-well")).toHaveLength(0);
  });

  it("refuses to drop a folder inside itself", async () => {
    openTimeline();
    const before = listOrder();
    const inner = listRow(/青绫案发/).closest("div")!;

    await dragOnto(/卷一 · 青绫/, inner);

    expect(listOrder()).toEqual(before);
  });

  it("agrees with what the manuscript badge resolves after a move", async () => {
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "时间轴" }));

    const folderRow = listRow(/卷二 · 未名/).closest("div")!;
    await dragOnto(/三年前/, folderRow);

    // 第三章「未拆的信」这一节拍标的是三年前；它现在是最晚的时刻，
    // 徽章仍应报出同一个名字——页面顺序与解析结果是同一份数据。
    fireEvent.click(railButton("正文"));
    // 作品打开时停在第一章，而这一节拍在第三章——先走过去。
    // 「·」开头的那一个才是结构树里的章行；页边面板也提到这一章。章名前面
    // 还有一个单独的章编号。
    fireEvent.click(screen.getByRole("button", { name: /^·\s*3\s*青绫纸/ }));
    fireEvent.click(
      screen.getByRole("button", { name: /节拍「未拆的信」字数/ }),
    );
    expect(
      screen.getByRole("button", { name: "当前故事时间：三年前" }),
    ).toBeInTheDocument();
  });
});

/**
 * 「无引用 · 全部删除」走批量（BATCHDELETE 第 4 步 4d，CONTROL 定）：一个框（应用里的，不是浏览器的）、一次 `POST /deletions`、底下那一行一笔。~~浏览器确认框 + 一个一个带墓碑删~~。
 * 这里桩那三条：影响面、批量删除、整份重读（`GET /work` 照夹具、拿掉删了的那几个）；别的照默认那一份（`test-setup.ts`）。
 */
function stubBatchDeletes() {
  const fallback = globalThis.fetch;
  const calls: { url: string; method: string; body: unknown }[] = [];
  let gone = new Set<string>();
  let revision = work.revision;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
      calls.push({ url, method, body });
      if (method === "GET" && url === "/api/work") return json({ ...work, revision, timeNodes: work.timeNodes.filter((one) => !gone.has(one.id)) });
      if (method === "POST" && url === "/api/deletions/impact") {
        const items = (body as { items: { kind: string; id: string }[] }).items;
        const impact = { isGroup: 0, points: 0, folders: 0, planNodes: 0, textRefs: 0, chapters: 0, snapshots: 0, valueCards: 0, values: 0, bounds: 0 };
        return json({ sections: [{ kind: "timePoint", count: items.length, impact }], missing: [] });
      }
      if (method === "POST" && url === "/api/deletions") {
        const items = (body as { items: { kind: string; id: string }[] }).items;
        gone = new Set([...gone, ...items.map((item) => item.id)]);
        revision += 1;
        return json({ revision, batchId: "batch-1", deleted: { timePoint: items.map((item) => item.id) }, cleared: {}, skipped: [] });
      }
      return fallback(input, init);
    }),
  );
  return calls;
}

describe("timeline at scale", () => {
  it("offers to clear every unreferenced moment at once：一个框、一次批量删除、一个浏览器确认框都不弹", async () => {
    const calls = stubBatchDeletes();
    const confirm = vi.spyOn(window, "confirm");
    openTimeline();
    // 先造两个没人引用的时间点。
    fireEvent.click(screen.getByRole("button", { name: "新建时间点" }));
    fireEvent.click(screen.getByRole("button", { name: "新建时间点" }));
    await settled();

    fireEvent.click(screen.getByRole("button", { name: "无引用" }));
    expect(screen.getByText("2 个时间点没有任何引用")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "全部删除" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删除时间点" });
    expect(dialog).toHaveTextContent("删除这 2 个时间点？");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.getByText("没有符合的时间点。")).toBeInTheDocument());
    const batches = calls.filter((call) => call.method === "POST" && call.url === "/api/deletions");
    expect(batches).toHaveLength(1);
    expect((batches[0].body as { items: unknown[] }).items).toHaveLength(2);
    // 一个一个删的那一条路一笔都没走：没有逐个的 DELETE，也没有浏览器确认框。
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(writeErrorText()).toBeNull();
  });

  it("leaves referenced moments alone when clearing", async () => {
    const calls = stubBatchDeletes();
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: "新建时间点" }));
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "无引用" }));
    fireEvent.click(screen.getByRole("button", { name: "全部删除" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除时间点" })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/deletions")).toBe(true));

    // 批里只有那一个没人引用的；有引用的一个都不在里头。
    const sent = (calls.find((call) => call.method === "POST" && call.url === "/api/deletions")!.body as { items: { id: string }[] }).items;
    expect(sent).toHaveLength(1);
    expect(work.timeNodes.some((one) => one.id === sent[0].id)).toBe(false);
    await settled();
    expect(writeErrorText()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    expect(listRow(/青绫抵司/)).toBeInTheDocument();
  });
});

describe("creating a moment from where it is needed", () => {
  it("adds one straight from the plan node's picker", () => {
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "对应时间" }));
    const picker = screen.getByRole("dialog");
    const before = within(picker).getAllByRole("button", {
      name: /^选择 /,
    }).length;

    // 点 ＋ 进插入模式，点一条缝隙说清楚建在哪，就地写名字，✅ 落地。
    fireEvent.click(within(picker).getByRole("button", { name: "插入时间点" }));
    fireEvent.click(
      within(picker).getByRole("button", { name: "在「入司夜」之后插入时间点" }),
    );
    fireEvent.change(within(picker).getByLabelText("新时间点名称"), {
      target: { value: "点名之后" },
    });
    fireEvent.click(within(picker).getByRole("button", { name: "确认创建" }));

    // 建完直接指向新时刻，不必去时间轴页走一趟。
    expect(
      screen.getByRole("button", { name: "对应时间" }),
    ).toHaveTextContent("点名之后");

    fireEvent.click(screen.getByRole("button", { name: "对应时间" }));
    const after = within(screen.getByRole("dialog")).getAllByRole("button", {
      name: /^选择 /,
    }).length;
    expect(after).toBe(before + 1);
  });
});

/** 就地写新时间点名字那一格：输入法选字时那一下回车是在选词（`ime.ts`），不建；不带选字标记的回车照常建。 */
describe("新时间点名称 · 输入法选字时回车不提交", () => {
  it.each(COMPOSING)("选字时回车（%s）不建，不带选字标记的回车建好并指过去", (_name, composing) => {
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "对应时间" }));
    const picker = screen.getByRole("dialog");
    fireEvent.click(within(picker).getByRole("button", { name: "插入时间点" }));
    fireEvent.click(within(picker).getByRole("button", { name: "在「入司夜」之后插入时间点" }));
    const field = within(picker).getByLabelText("新时间点名称");
    fireEvent.change(field, { target: { value: "点名之后" } });

    fireEvent.keyDown(field, { key: "Enter", ...composing });
    expect(within(screen.getByRole("dialog")).getByLabelText("新时间点名称")).toHaveValue("点名之后");

    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.queryByLabelText("新时间点名称")).toBeNull();
    expect(screen.getByRole("button", { name: "对应时间" })).toHaveTextContent("点名之后");
  });
});

describe("timeline page: its own viewing time, and the way back to 此刻", () => {
  // 「正在查看…」从顶栏那条横栏搬到了右侧栏抬头（作者 2026-09-07）。世界观页上
  // 有两个 complementary，这里明说要的是那条统一侧边栏。
  const sidebar = () =>
    screen.getByRole("complementary", { name: "统一侧边栏" });
  const selectedTitle = () => screen.getByLabelText("时间点名称");
  const goToNow = () =>
    fireEvent.click(screen.getByRole("button", { name: "滚动到此刻" }));

  it("opens on 此刻 rather than on a moment fixed at mount", () => {
    openTimeline();
    // 光标在第一章，此刻是入司夜——时间轴页默认就停在那里。
    expect(selectedTitle()).toHaveValue("入司夜");
  });

  /**
   * ~~says so at the top of the sidebar once dialed away, and goes back in one
   * click~~ ——右侧栏那条告警 2026-09-10 被作者整块裁了，原话：「选2，整块删掉，
   * 连抬头一起。首先，时间轴点击其它时间节点不会影响其它页面对吧？那记录处于
   * 什么时刻并告警就没用。并且，时间轴左栏已经有此刻按钮回到当前时刻。」
   *
   * **这一条就是他后半句那句话的守卫**，所以不能只把旧断言删掉了事：整个裁决压在
   * 「左栏那颗〔⟳ 此刻〕真的能回到当前时刻」上，那颗按钮要是哪天只剩滚动、不再
   * `setTimeNodeId`，作者就再没有回此刻的路了，而屏幕上不会有任何东西提醒他。
   * 于是改成正向走一遍：拨走 → 侧栏确实不再说话 → 按左栏那颗 → 真的回来了。
   */
  it("no longer says so in the sidebar; the way back is 左栏那颗〔⟳ 此刻〕", () => {
    openTimeline();
    fireEvent.click(listRow(/结案前夜/));
    expect(selectedTitle()).toHaveValue("结案前夜");

    // 抬头整块没了：既没有那句话，也没有那颗按钮。
    expect(sidebar()).not.toHaveTextContent("正在查看");
    expect(screen.queryByLabelText("回到此刻")).toBeNull();

    // 剩下的那条路——而且它不只是滚动，是真的把查看时间拨回此刻。
    goToNow();
    expect(selectedTitle()).toHaveValue("入司夜");
  });

  /**
   * ~~并且「回到当前时刻」不出现~~ ——那颗按钮全页都没有了，那半句今天恒真。
   * 剩下的半件事仍然要钉：**选中一个文件夹不改查看时间**。所以断言换成对着
   * 「此刻」那一颗按钮的 `title` 问——它印的是当前此刻的名字，选文件夹之前
   * 之后都该是「入司夜」。
   */
  it("does not call a selected folder a viewing time", () => {
    openTimeline();
    // 文件夹是一段时间不是一个时刻，选中它没有「拨到别处」这回事。
    fireEvent.click(listRow(/青绫案发/));
    expect(screen.getByLabelText("文件夹名称")).toHaveValue("青绫案发");
    expect(screen.getByRole("button", { name: "滚动到此刻" })).toHaveAttribute(
      "title",
      "此刻：入司夜",
    );
  });

  it("opens the folders 此刻 is folded inside", () => {
    openTimeline();
    fireEvent.click(listRow(/结案前夜/));
    // 把 t1 所在的文件夹折起来，行就不在列表里了。
    fireEvent.click(listRow(/卷一 · 青绫/));
    expect(within(listPanel()).queryByRole("button", { name: /^入司夜/ })).toBeNull();

    goToNow();
    expect(listRow(/入司夜/)).toBeInTheDocument();
    expect(selectedTitle()).toHaveValue("入司夜");
  });

  it("clears a filter that was hiding 此刻, and only then", () => {
    openTimeline();
    fireEvent.click(listRow(/结案前夜/));
    fireEvent.change(screen.getByLabelText("筛选时间点"), {
      target: { value: "南市" },
    });
    expect(within(listPanel()).queryByRole("button", { name: /^入司夜/ })).toBeNull();

    goToNow();
    expect(screen.getByLabelText("筛选时间点")).toHaveValue("");
    expect(selectedTitle()).toHaveValue("入司夜");
  });

  it("leaves a filter alone when 此刻 is showing under it anyway", () => {
    openTimeline();
    fireEvent.click(listRow(/结案前夜/));
    fireEvent.change(screen.getByLabelText("筛选时间点"), {
      target: { value: "入司" },
    });

    goToNow();
    // 筛选是作者自己开的，此刻既然就在里面，就不该顺手替他关掉。
    expect(screen.getByLabelText("筛选时间点")).toHaveValue("入司");
    expect(selectedTitle()).toHaveValue("入司夜");
  });

  /**
   * **滚的只有那一条列表，别的祖先一个都没动。**
   *
   * ~~`row.scrollIntoView({ block: "center" })`~~ 是这里从前的写法。它按规范滚的不是
   * 「那一个」容器，是目标**每一个**可滚的祖先，`overflow: hidden` 的也在内——而这
   * 一页上压着 `App.tsx` 最外面那层 `relative h-full overflow-hidden`（时间轴这一页
   * 上实测 `scrollHeight 1726 / clientHeight 1002`）。浏览器实测：点一下「滚动到
   * 此刻」，那层没有滚动条的 hidden 被推走 71.5px，**作者没有任何手势能把它推回去**。
   * 卷与章那条快速道上是同一个毛病，作者的原话是「整个页面会向上错误推动……无法
   * 还原」。（B6 起最外面那层是 `overflow-clip`，推不动了；只滚一个容器的写法照旧要守。）
   *
   * 所以这里断的不是「滚过」，是**只有它被滚过**：写 `scrollTop` 的有且只有一个元素，
   * 而那一个正是装着所有行的列表容器——不是它外面那个 `aside`（外面那个还装着筛选
   * 框），更不是页面。
   */
  it("回到此刻只滚列表那一个容器，别的祖先一个都没动", () => {
    const probe = recordScrolls();
    openTimeline();
    fireEvent.click(listRow(/结案前夜/));

    goToNow();

    expect(probe.written).toHaveLength(1);
    const list = probe.written[0] as HTMLElement;
    expect(within(list).getByRole("button", { name: /^入司夜/ })).toBeInTheDocument();
    // 筛选框在列表**外面**：被滚的要是更外面那一层，它会跟着一起走。
    expect(list.contains(screen.getByLabelText("筛选时间点"))).toBe(false);
    // 量的是此刻那一行——只断「滚过」的话，滚到别处也绿。
    expect(probe.measured).toContain(
      listRow(/入司夜/).closest("[data-row-id]"),
    );
  });
});

describe("timeline page: what appears, changes and ends at a moment", () => {
  const group = (name: string) => screen.getByRole("group", { name });

  it("lists the cards whose 登场时间 is this moment", () => {
    openTimeline();
    fireEvent.click(listRow(/青绫抵司/));

    const appearing = group("此刻新出现的设定与关系");
    expect(
      within(appearing).getByRole("button", { name: /^程录事/ }),
    ).toBeInTheDocument();
    expect(
      within(appearing).getByRole("button", { name: /沈砚 →怀疑→ 程录事/ }),
    ).toBeInTheDocument();
  });

  it("says a moment has no departures rather than leaving the group out", () => {
    openTimeline();
    fireEvent.click(listRow(/青绫抵司/));

    expect(
      within(group("此刻退场的设定与关系")).getByText("这一刻没有设定退场。"),
    ).toBeInTheDocument();
  });

  it("opens the card at that moment from any of the three groups", () => {
    openTimeline();
    fireEvent.click(listRow(/青绫抵司/));
    fireEvent.click(
      within(group("此刻新出现的设定与关系")).getByRole("button", {
        name: /^程录事/,
      }),
    );

    expect(screen.getByLabelText("设定标题")).toHaveValue("程录事");
  });

  /**
   * 点关系卡要落到**那张关系卡、那一刻**（作者 09-29 同意修）。~~只设时刻、切页~~——世界观页主栏还是上次那张设定卡。
   * 从「不在设定那一栏、也不在关系那一档」的地方出发：作者上次停在资料栏、「此刻」那一档，设定卡那条路同样得落得到。
   */
  function openTimelineWithProbe(): () => Session {
    let current: Session | null = null;
    function Probe() {
      current = useSession();
      return null;
    }
    render(
      <SessionProvider work={work} initialSurface="plan">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
    return () => current!;
  }

  it("opens a relation card on that relation, at that moment", () => {
    const session = openTimelineWithProbe();
    // 作者上次看的是另一张关系卡。~~从缺省出发~~：会话里 `relationId` 缺省就是 rel1，不设它也「落对了」——变异打出来的。
    act(() => session().setRelationId("rel2"));
    fireEvent.click(listRow(/青绫抵司/));
    fireEvent.click(
      within(group("此刻新出现的设定与关系")).getByRole("button", { name: /沈砚 →怀疑→ 程录事/ }),
    );

    expect(session().surface).toBe("world");
    expect(session().worldPane).toBe("setting");
    expect(session().settingView).toBe("relation");
    expect(session().relationId).toBe("rel1");
    expect(session().worldTimeId).toBe("t3");
    // 值写在关系卡抬头那张图的箭头上（作者 10-07；~~「值」那一格~~）。
    expect(screen.getByRole("button", { name: "关系的值：怀疑，点击修改" })).toBeInTheDocument();
    expect(screen.queryByLabelText("设定标题")).toBeNull();
  });

  // ~~「或 此刻」~~：左栏 10-06 改成「分类 / 卡片」两段（「此刻」退成勾选框），最不像卡的那一档换成「分类」。
  it("lands on the card even when the world page was last left on 资料 or on 分类", () => {
    const session = openTimelineWithProbe();
    act(() => {
      session().setWorldPane("material");
      session().setSettingView("category");
      session().setRelationId("rel2");
    });
    fireEvent.click(listRow(/青绫抵司/));
    fireEvent.click(
      within(group("此刻新出现的设定与关系")).getByRole("button", { name: /沈砚 →怀疑→ 程录事/ }),
    );
    // 值写在关系卡抬头那张图的箭头上（作者 10-07；~~「值」那一格~~）。
    expect(screen.getByRole("button", { name: "关系的值：怀疑，点击修改" })).toBeInTheDocument();

    act(() => {
      session().setWorldPane("material");
      session().setSettingView("category");
      session().setSurface("plan");
    });
    fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
    fireEvent.click(listRow(/青绫抵司/));
    fireEvent.click(within(group("此刻新出现的设定与关系")).getByRole("button", { name: /^程录事/ }));
    expect(session().settingView).toBe("concept");
    expect(screen.getByLabelText("设定标题")).toHaveValue("程录事");
    expect(session().worldTimeId).toBe("t3");
  });

  it("shows none of the three for a folder, which is not a moment", () => {
    openTimeline();
    fireEvent.click(listRow(/青绫案发/));

    expect(screen.queryByRole("group", { name: "此刻新出现的设定与关系" })).toBeNull();
    expect(screen.queryByRole("group", { name: "此刻退场的设定与关系" })).toBeNull();
  });
});

/**
 * 时间轴空着的时候（作者 10-05 同意：上一单第 5 条列的「时间轴一个时间点都没有」）。
 *
 * ~~左边一律「没有符合的时间点。」~~——那句说的是「有，被筛掉了」。一个都没有时说「还没有时间点。」，筛选框和那一排筛选、
 * 〔⟳ 此刻〕都不画（没东西可筛），中间不说「选一个」、说第一个从哪儿来；底下〔新建时间点〕〔新建文件夹〕一直在。
 * 被筛掉的那一种照旧，由上面「says so plainly when a filter matches nothing」守着。
 */
describe("时间轴 · 一个时间点都没有", () => {
  function openEmptyTimeline() {
    render(
      <SessionProvider work={emptyWork} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
  }

  /**
   * 证伪：「两种说法互换」——这一条红在第一句（空包上说成「没有符合的」），上面那条筛空的红在它自己那一句。
   */
  it("左边说「还没有时间点。」，不说「没有符合的」；筛选不画；中间说第一个从哪儿来；两颗新建都在", () => {
    openEmptyTimeline();

    expect(screen.getByText(NO_TIME_POINTS_YET)).toBeInTheDocument();
    expect(screen.queryByText("没有符合的时间点。")).toBeNull();
    expect(screen.queryByLabelText("筛选时间点")).toBeNull();
    for (const name of ["全部", "有节点", "有快照", "无引用", "滚动到此刻"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.getByText(TIMELINE_EMPTY_DETAIL)).toBeInTheDocument();
    expect(screen.queryByText(/选一个时间点或文件夹/)).toBeNull();
    expect(screen.getByRole("button", { name: "新建时间点" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "新建文件夹" })).toBeEnabled();
  });

  it("建出第一个：那句话走了，筛选那一排回来；筛到没有符合的，说的是「没有符合的时间点。」", () => {
    openEmptyTimeline();

    fireEvent.click(screen.getByRole("button", { name: "新建时间点" }));

    expect(screen.queryByText(NO_TIME_POINTS_YET)).toBeNull();
    expect(screen.getByLabelText("筛选时间点")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "无引用" })).toBeInTheDocument();
    // 刚建的那一个被选中，中间是它的详情，不是那句「第一个从哪儿来」。
    expect(screen.queryByText(TIMELINE_EMPTY_DETAIL)).toBeNull();

    // 新建的那一个没人引用，筛「有快照」就一个都不剩——这时候是「被筛掉了」那一句。
    fireEvent.click(screen.getByRole("button", { name: "有快照" }));
    expect(screen.getByText("没有符合的时间点。")).toBeInTheDocument();
    expect(screen.queryByText(NO_TIME_POINTS_YET)).toBeNull();
  });

  /**
   * 中间那句的另一支：**有时间点、只是没选中**，照旧「选一个时间点或文件夹…」。只守「一个都没有」那一支的话，条件写成恒真
   * （`timeNodes.length >= 0`），有时间点也说「先用左下〔新建时间点〕…」，上面两条照样绿（CONTROL 10-05 复打出来的）。
   *
   * 证伪：那个条件写成 `>= 0`，这一条红在 `getByText(/选一个时间点或文件夹/)` 那一句。
   */
  it("建出第一个之后、没选中：中间是「选一个时间点或文件夹…」，不是「先用左下〔新建时间点〕…」", () => {
    const seen: { current: Session | null } = { current: null };
    function Capture() {
      seen.current = useSession();
      return null;
    }
    render(
      <SessionProvider work={emptyWork} initialSurface="plan">
        <Capture />
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
    expect(screen.getByText(TIMELINE_EMPTY_DETAIL)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "新建时间点" }));
    // 新建会把新的那一个选中；回到「有一个、谁都没选」。
    act(() => seen.current?.setTimeNodeId(null));

    expect(screen.getByText(/选一个时间点或文件夹/)).toBeInTheDocument();
    expect(screen.queryByText(TIMELINE_EMPTY_DETAIL)).toBeNull();
    expect(screen.queryByText(NO_TIME_POINTS_YET)).toBeNull();
  });
});
