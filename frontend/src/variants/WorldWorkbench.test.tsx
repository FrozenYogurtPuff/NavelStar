import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SessionProvider } from "../session";
import { work } from "../fixture";
import { VariantA } from "./VariantA";

/**
 * 世界观页，光标停在第三章。
 *
 * 这一组测试讲的是版本轴与「此刻」的关系，而「此刻」是光标推出来的：第三章
 * 钉在「青绫抵司」，版本轴因此把它所在的两层文件夹都展开。以前作品打开时正
 * 好停在第三章，这个前提是白送的；现在初始选中从作品推导、落在第一章，所以
 * 把它写明——测试守的是版本轴，不是默认停在哪一章。
 */
function openWorld() {
  render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
  // 「·」开头的那一个才是结构树里的章行；章名前面还有一个单独的章编号。
  fireEvent.click(screen.getByRole("button", { name: /^·\s*3\s*青绫纸/ }));
  fireEvent.click(screen.getByRole("button", { name: "世界观" }));
}

function openWrite() {
  render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
}

const rail = () => screen.getByRole("group", { name: "版本轴" });
const description = () => screen.getByLabelText("描述") as HTMLTextAreaElement;

/** Every moment the rail is currently showing, in story order. */
const stops = () =>
  within(rail())
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? "");

/**
 * Which moment the rail marks as the one being viewed, by name.
 *
 * 轨上方那句「正在看 X」撤掉之后，这件事由选中那一格的 `aria-current` 说——也就是
 * 读屏用户听到的那一份。改这条断言的读法而不是删掉它：它问的还是同一件事，只是
 * 换成从**说给人听的那个出口**问。
 */
const viewing = () =>
  within(rail())
    .getByRole("button", { current: true })
    .getAttribute("aria-label")
    ?.replace(/^(查看|展开) /, "")
    .replace(/ · 更新$/, "");

const view = (title: string | RegExp) =>
  fireEvent.click(
    within(rail()).getByRole("button", {
      name: typeof title === "string" ? new RegExp(`^查看 ${title}`) : title,
    }),
  );

describe("world page: editing a concept", () => {
  it("saves a description instead of dropping it on the floor", () => {
    openWorld();
    // 这一页原本是个假页面：改了不保存。
    fireEvent.change(description(), { target: { value: "改过的沈砚" } });

    view("初始");
    view("青绫抵司");
    expect(description()).toHaveValue("改过的沈砚");
  });

  it("renames a concept and retypes it", () => {
    openWorld();
    fireEvent.change(screen.getByLabelText("设定标题"), {
      target: { value: "沈砚之" },
    });
    fireEvent.change(screen.getByLabelText("设定类型"), {
      target: { value: "主角" },
    });

    expect(screen.getByLabelText("设定标题")).toHaveValue("沈砚之");
    expect(screen.getByLabelText("设定类型")).toHaveValue("主角");
  });

  it("creates a new concept and lands on it", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: /新建设定/ }));
    expect(screen.getByLabelText("设定标题")).toHaveValue("新设定");
  });
});

describe("world page: the version rail", () => {
  it("leaves room above the ticks for the cursor's ring", () => {
    openWorld();
    // 游标的 ring / shadow 画在 border box 外面，滚动容器会把露出 padding box
    // 的那部分切掉——上边被削平就是这么来的。jsdom 不排版，只能直接问内边距。
    const scroller = rail().closest(".overflow-x-auto");
    expect(scroller?.className).toContain("pt-2");
    expect(scroller?.className).toContain("pb-2");
  });

  it("marks the moments this card has its own words at", () => {
    openWorld();
    // 沈砚 只在「青绫抵司」改过一次。
    expect(stops()).toContain("查看 青绫抵司 · 更新");
    expect(stops()).toContain("查看 南市火后");
    expect(stops()).not.toContain("查看 南市火后 · 更新");
  });

  it("folds the stretches the author is not in", () => {
    openWorld();
    // 「入司之前」不是当前所在的那一段，收成一个可点开的刻度。
    expect(stops()).toContain("展开 入司之前");
    expect(stops()).not.toContain("查看 三年前");
  });

  it("opens a folded stretch, and folds it again from its bar", () => {
    openWorld();
    fireEvent.click(within(rail()).getByRole("button", { name: "展开 入司之前" }));
    expect(stops()).toContain("查看 三年前");

    // 展开之后必须还能收回去——上一版就是收不回来。
    fireEvent.click(screen.getByRole("button", { name: "折叠 入司之前" }));
    expect(stops()).not.toContain("查看 三年前");
  });

  it("keeps the rail open when stepping onto 初始", () => {
    openWorld();
    view("南市火后");
    view("初始");

    // 初始 在树外面。踩上去不该把整条轴收起来、把作者扔回开头。
    expect(stops()).toContain("查看 南市火后");
  });

  it("greys the moments the card is not on stage for", async () => {
    openWorld();
    fireEvent.click(screen.getByLabelText("登场时间"));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "选择 南市火后",
      }),
    );

    // 选完不再当场落笔：收窄登场区间要先问一句后端「改完之后有几份版本落在区间
    // 外」（`ExistenceHost`）。默认桩回 0，所以不弹框、直接写下去——但那要多走一
    // 个微任务。这里等的是那一趟，问的还是同一件事：变灰的是哪几刻。
    const dim = (name: RegExp) =>
      within(rail()).getByRole("button", { name }).className.includes("opacity-45");
    await waitFor(() => expect(dim(/^查看 名册被点/)).toBe(true));
    expect(dim(/^查看 结案前夜/)).toBe(false);
  });
});

describe("world page: writing at a moment", () => {
  it("shows an inherited version read-only rather than forking it silently", () => {
    openWorld();
    view("南市火后");

    // 作者常常只是想看看那时候它什么样。
    expect(description()).toHaveAttribute("readonly");
    expect(description()).toHaveValue(
      "巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。",
    );
    expect(screen.getByText(/沿用 青绫抵司 版本/)).toBeInTheDocument();
  });

  it("says inside the box where the words came from, and goes there", () => {
    openWorld();
    view("南市火后");

    const jump = screen.getByRole("button", { name: /跳转到当前版本起始位置/ });
    expect(jump).toHaveTextContent("青绫抵司");
    // 导航，不是编辑：框还是只读的，框下面那对「沿用 / 更新当前版本」照旧在。
    expect(description()).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "更新当前版本" })).toBeInTheDocument();

    fireEvent.click(jump);
    expect(viewing()).toBe("青绫抵司");
    expect(description()).not.toHaveAttribute("readonly");
  });

  it("names 初始 when the words in force are the card's own opening ones", () => {
    openWorld();
    view("入司夜");

    // 沈砚 在入司夜之前没改过，这时候读到的就是初始那一版。
    fireEvent.click(screen.getByRole("button", { name: /跳转到当前版本起始位置/ }));
    expect(viewing()).toBe("初始");
  });

  it("has nothing to jump to where the card has words of its own", () => {
    openWorld();
    // 青绫抵司 这一刻有自己的版本,「从哪儿来」这个问题不成立。
    expect(
      screen.queryByRole("button", { name: /跳转到当前版本起始位置/ }),
    ).toBeNull();
  });

  it("forks a new version only when asked", () => {
    openWorld();
    view("南市火后");
    fireEvent.click(screen.getByRole("button", { name: "更新当前版本" }));

    expect(description()).not.toHaveAttribute("readonly");
    expect(stops()).toContain("查看 南市火后 · 更新");
  });

  it("drops a moment's version and goes back to inheriting", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "删除当前版本" }));

    expect(description()).toHaveAttribute("readonly");
    expect(stops()).not.toContain("查看 青绫抵司 · 更新");
  });

  it("always lets 初始 be edited, since it is the card's own words", () => {
    openWorld();
    view("初始");
    expect(description()).not.toHaveAttribute("readonly");
    expect(screen.getByText(/这是初始版本/)).toBeInTheDocument();
  });
});

describe("world page: existence range", () => {
  it("reads as 自始至终 when both ends are empty", () => {
    openWorld();
    expect(screen.getByLabelText("登场时间")).toHaveTextContent("初始");
    expect(screen.getByLabelText("退场时间")).toHaveTextContent("结束");
  });

  it("shares the title's line instead of taking one of its own", () => {
    openWorld();
    // jsdom 不排版，所以只能问结构：两者在同一个横排里，区间占半幅。
    const row = screen.getByLabelText("登场时间").closest(".items-end");
    expect(row).toContainElement(screen.getByLabelText("设定标题"));
    expect(row?.className).toContain("flex");

    const range = screen.getByLabelText("登场时间").closest(".rounded-xl");
    expect(range?.className).toContain("w-1/2");
  });

  it("offers 结束 rather than 初始 when picking the exit", () => {
    openWorld();
    fireEvent.click(screen.getByLabelText("退场时间"));

    // 同一个 null，故事的两头。
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "选择 结束" }),
    ).toHaveTextContent("晚于全部时间点");
  });

  it("shuts the box when the card is not on stage yet", async () => {
    openWorld();
    fireEvent.click(screen.getByLabelText("登场时间"));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "选择 南市火后",
      }),
    );

    // 同上：预检那一趟往返之后才落笔。
    // 正在看的是青绫抵司，而它现在要到南市火后才登场——没有话可读。
    await waitFor(() =>
      expect(screen.getByText("此刻这个设定尚未登场")).toBeInTheDocument(),
    );
    expect(screen.queryByLabelText("描述")).toBeNull();
    expect(screen.getByText(/登场时间是「南市火后」/)).toBeInTheDocument();
  });
});

describe("world page: dragging the cursor along the rail", () => {
  /** 和 VersionRail 里的 TICK_W 一致：刻度定宽，上面的文件夹横条要对齐。 */
  const TICK_W = 84;
  const middleOf = (index: number) => index * TICK_W + TICK_W / 2;

  /** jsdom 不排版，得先告诉这条轴它自己在哪儿。 */
  const measureRail = () => {
    vi.spyOn(rail(), "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: TICK_W * stops().length,
      bottom: 0,
      width: TICK_W * stops().length,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
  };

  const cursorIndex = () =>
    within(rail())
      .getAllByRole("button")
      .findIndex((tick) => tick.className.includes("cursor-grab"));

  const drag = (to: number, { release = true } = {}) => {
    measureRail();
    const from = middleOf(cursorIndex());
    fireEvent.pointerDown(rail(), { pointerId: 1, button: 0, clientX: from });
    fireEvent.pointerMove(rail(), { pointerId: 1, clientX: middleOf(to) });
    if (release) fireEvent.pointerUp(rail(), { pointerId: 1, clientX: middleOf(to) });
  };

  it("follows the pointer while dragging and lands on the tick it is let go over", () => {
    openWorld();
    // 刻度顺序：初始 · 入司之前(收起) · 入司夜 · 名册被点 · 青绫抵司 · 南市火后 · 结案前夜
    expect(viewing()).toBe("青绫抵司");

    drag(3, { release: false });
    // 跟手：还没松开，描述框就已经是那一刻的了。
    expect(viewing()).toBe("名册被点");

    fireEvent.pointerUp(rail(), { pointerId: 1, clientX: middleOf(6) });
    expect(viewing()).toBe("结案前夜");
  });

  it("drops into the stretch a folded tick stands for, not onto the folder", () => {
    openWorld();
    expect(stops()).toContain("展开 入司之前");

    drag(1);

    // 落在这一段里的第一刻，并且那一段展开了——不是停在一个装成时刻的文件夹上。
    expect(viewing()).toBe("三年前");
    expect(stops()).toContain("查看 三年前");
  });

  it("does not also take the drag as a click on where it started", () => {
    openWorld();
    const startedOn = within(rail()).getByRole("button", {
      name: /^查看 青绫抵司/,
    });
    drag(6);

    // 有些浏览器会把 drag 之后那一下 click 派回起点，回到起点就白拖了。
    fireEvent.click(startedOn);
    expect(viewing()).toBe("结案前夜");
  });

  it("leaves a press that goes nowhere as an ordinary click", () => {
    openWorld();
    measureRail();
    const here = middleOf(cursorIndex());
    fireEvent.pointerDown(rail(), { pointerId: 1, button: 0, clientX: here });
    fireEvent.pointerUp(rail(), { pointerId: 1, clientX: here + 1 });

    // 手抖一像素不该算拖动，点开折叠段这类事情得照旧。
    fireEvent.click(within(rail()).getByRole("button", { name: "展开 入司之前" }));
    expect(stops()).toContain("查看 三年前");
    expect(viewing()).toBe("青绫抵司");
  });
});

describe("world page: deleting the open card", () => {
  const removeOpen = () =>
    fireEvent.click(screen.getByRole("button", { name: "删除条目" }));

  it("sits next to 新建设定 rather than in the card's heading", () => {
    openWorld();
    const remove = screen.getByRole("button", { name: "删除条目" });
    const add = screen.getByRole("button", { name: "＋ 新建设定" });

    // 加和减是同一张清单上的一对,放在一起。
    expect(remove.parentElement).toBe(add.parentElement);
    // 抬头里那个走了,不然两处都能删同一张卡。
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
  });

  it("says how many relations go with a concept", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openWorld();
    removeOpen();

    // 沈砚 参与两条关系，作者有权在按下去之前知道。
    expect(confirm.mock.calls[0][0]).toContain("2 条关系");
    expect(screen.getByLabelText("设定标题")).toHaveValue("沈砚");
    confirm.mockRestore();
  });

  it("takes the relations with it once confirmed", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openWorld();
    removeOpen();

    expect(screen.getByLabelText("设定标题")).not.toHaveValue("沈砚");
    confirm.mockRestore();
  });

  it("deletes the relation instead when a relation is what is open", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: /打开关系 怀疑 程录事/ }));
    removeOpen();

    // 关系没有连带失效的东西,不该借用概念那句话。
    expect(confirm.mock.calls[0][0]).not.toContain("条关系");
    // 删掉之后落回概念卡,沈砚 还在。
    expect(screen.getByLabelText("设定标题")).toHaveValue("沈砚");
    expect(
      screen.queryByRole("button", { name: /打开关系 怀疑 程录事/ }),
    ).toBeNull();
    confirm.mockRestore();
  });
});

describe("world page: deleting from the list", () => {
  const aside = () => within(document.querySelector("aside")!);
  const removeFromList = (label: string) =>
    fireEvent.click(aside().getByRole("button", { name: `删除 ${label}` }));
  const listed = (label: string) => aside().queryByText(label) !== null;
  const openView = (label: string) =>
    fireEvent.click(screen.getByRole("button", { name: label }));

  it("says how many relations a concept takes with it, as the card does", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openWorld();
    removeFromList("沈砚");

    // 与卡内那个删除同一个口径——两处说的是同一件事，不该只有一处说得出代价。
    expect(confirm.mock.calls[0][0]).toContain("2 条关系");
    // 没点确认,列表原封不动。
    expect(listed("沈砚")).toBe(true);
    confirm.mockRestore();
  });

  it("deletes the concept once confirmed", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openWorld();
    removeFromList("程录事");

    expect(listed("程录事")).toBe(false);
    confirm.mockRestore();
  });

  it("does not talk about relations when what goes is a relation", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openWorld();
    openView("关系");
    removeFromList("沈砚 →隶属→ 巡夜司");

    // 一条关系走了就是走了,没有别的东西跟着它一起失效。
    expect(confirm.mock.calls[0][0]).not.toContain("条关系");
    expect(listed("沈砚 →隶属→ 巡夜司")).toBe(false);
    confirm.mockRestore();
  });

  it("deletes from the 此刻 list too, either kind", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openWorld();
    openView("此刻");
    // 这一档把概念与关系混在一起分组列出,两种都要能删,口径各按各的。
    removeFromList("沈砚 →怀疑→ 程录事");
    expect(confirm.mock.calls[0][0]).not.toContain("条关系");

    removeFromList("巡夜司");
    expect(confirm.mock.calls[1][0]).toContain("1 条关系");
    expect(listed("巡夜司")).toBe(false);
    confirm.mockRestore();
  });
});

describe("world page: relations", () => {
  const relationRow = (name: RegExp) =>
    screen.getByRole("button", { name });

  it("lists the relations a concept takes part in", () => {
    openWorld();
    expect(relationRow(/打开关系 怀疑 程录事/)).toBeInTheDocument();
    expect(relationRow(/打开关系 隶属 巡夜司/)).toBeInTheDocument();
  });

  it("opens a relation into the same editor a concept uses", () => {
    openWorld();
    fireEvent.click(relationRow(/打开关系 怀疑 程录事/));

    // 同一条版本轴、同一个描述框、同一个存在区间。
    expect(rail()).toBeInTheDocument();
    expect(screen.getByLabelText("描述")).toBeInTheDocument();
    expect(screen.getByLabelText("登场时间")).toBeInTheDocument();
    expect(screen.getByLabelText("关系类型")).toHaveValue("怀疑");
  });

  it("shows the same relation from the other end, arrow turned round", () => {
    openWorld();
    fireEvent.click(relationRow(/打开关系 怀疑 程录事/));
    // 从关系卡跳到对端概念。
    fireEvent.click(screen.getByRole("button", { name: "程录事" }));

    expect(screen.getByLabelText("设定标题")).toHaveValue("程录事");
    expect(relationRow(/打开关系 怀疑 沈砚/)).toBeInTheDocument();
  });

  it("creates a relation from one card and finds it on the other", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "＋ 新建关系" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "选择 北衙",
      }),
    );

    // 建完直接落在这条新关系上，两端都是它。
    expect(screen.getByLabelText("关系类型")).toHaveValue("关联");
    expect(screen.getByRole("button", { name: "北衙" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "沈砚" })).toBeInTheDocument();
  });

  it("cannot relate a concept to itself", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "＋ 新建关系" }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "选择 沈砚" })).toBeNull();
  });

  it("turns a relation's direction on and off", () => {
    openWorld();
    fireEvent.click(relationRow(/打开关系 怀疑 程录事/));
    fireEvent.click(screen.getByLabelText("关系方向"));

    expect(screen.getByLabelText("关系方向")).toHaveTextContent("无向");
  });
});

describe("world page: 别名与称谓", () => {
  /** 记下**每一笔非 GET**，好问「发了没有、发的是什么」。 */
  function recording(): { url: string; method: string; body: unknown }[] {
    const sent: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (method !== "GET") {
          sent.push({
            url,
            method,
            body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
          });
        }
        return new Response(JSON.stringify({ revision: 3 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    return sent;
  }

  /** 冲着这张卡去的那些写请求。协作那一格自己会往 `/agent/` 发几趟，跟这里无关。 */
  const toCard = (
    sent: { url: string; method: string; body: unknown }[],
    path: string,
  ) => sent.filter((one) => one.url.includes(path));

  const settle = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  it("别名称谓 · 概念卡上两栏都在，摆在描述上面", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "＋ 别名" }));
    fireEvent.click(screen.getByRole("button", { name: "＋ 称谓" }));

    const alias = screen.getByLabelText("别名 1");
    const form = screen.getByLabelText("第 1 条称谓的称呼");
    const body = description();

    // 合同 §4 要的是「在描述之前」。比的是**文档顺序**，不是「两栏存在」——把它们挪到描述
    // 底下，两栏照样都在，只有这一句会红。
    expect(
      alias.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      form.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("别名称谓 · 关系卡上只有别名，没有称谓", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: /打开关系 怀疑 程录事/ }));

    expect(screen.getByRole("button", { name: "＋ 别名" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "＋ 称谓" })).toBeNull();
  });

  it("别名称谓 · 说话人和被称呼人只能从卡片里挑", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "＋ 称谓" }));

    // 两头都不是能打字的框：手打一个 id 进去，后端整笔拒（两端必须是现有 concept 或 null）。
    expect(screen.queryByRole("textbox", { name: "第 1 条称谓的说话人" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "第 1 条称谓的被称呼人" })).toBeNull();

    fireEvent.click(screen.getByLabelText("第 1 条称谓的说话人"));
    expect(
      within(screen.getByRole("dialog")).getByRole("button", { name: "选择 程录事" }),
    ).toBeInTheDocument();
  });

  it("别名称谓 · 称呼留空不发请求", async () => {
    const sent = recording();
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "＋ 称谓" }));

    // 屏幕上留着这一行等作者填，并且说明它现在存不上。
    expect(screen.getByText("称呼不能为空")).toBeInTheDocument();

    // 失焦即提交——**这一下很关键**：没有它，这条测试在「照发不误」的实现上也会绿，
    // 因为合并器那 300 毫秒本来就还没到。
    fireEvent.blur(screen.getByLabelText("第 1 条称谓的称呼"));
    await settle();

    expect(toCard(sent, "/concepts/")).toEqual([]);
  });

  it("别名称谓 · 改一个别名走一次合并写入，请求体逐字段对", async () => {
    const sent = recording();
    openWorld();

    fireEvent.click(screen.getByRole("button", { name: "＋ 别名" }));
    const alias = screen.getByLabelText("别名 1");
    fireEvent.change(alias, { target: { value: "沈大人" } });
    fireEvent.blur(alias);

    await waitFor(() => expect(toCard(sent, "/concepts/k1")).toHaveLength(1));

    // **一次**：加一行和打字合进同一笔（同一个合并键），不是一个动作一笔。
    const [patch] = toCard(sent, "/concepts/k1");
    expect(patch.method).toBe("PATCH");
    // 只带改了的那一格，且空行已经滤掉（后端不收空别名）。
    expect(patch.body).toEqual({ aliases: ["沈大人"] });
  });

  it("别名称谓 · 关系卡改别名：走 PATCH /relations/{id}，请求体逐字段对", async () => {
    /*
      两种卡共用同一个 `writeCardAliases`，而它按 `kind` 分岔挑接口。分岔写错（一律发
      `patchConcept`）是**真会出事**的那一种：关系卡上改的别名会打到设定卡的接口上——要么
      404，要么更糟，改了另一张同 id 的卡。上一版一条测试都没问过关系卡这一头。
    */
    const sent = recording();
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: /打开关系 怀疑 程录事/ }));

    fireEvent.click(screen.getByRole("button", { name: "＋ 别名" }));
    const alias = screen.getByLabelText("别名 1");
    fireEvent.change(alias, { target: { value: "那桩旧案" } });
    fireEvent.blur(alias);

    await waitFor(() => expect(toCard(sent, "/relations/rel1")).toHaveLength(1));

    const [patch] = toCard(sent, "/relations/rel1");
    expect(patch.method).toBe("PATCH");
    expect(patch.body).toEqual({ aliases: ["那桩旧案"] });
    // 一笔都不许打到设定卡那条路上去。
    expect(toCard(sent, "/concepts/")).toEqual([]);
  });

  it("别名称谓 · 别名打成空白：本地那一行还在，发出去的那份没有它", async () => {
    /*
      §4.3：「别名去首尾空白后为空 → 那一行当作删除，不发」。两头都要断：

      - **本地那一行必须还在**。作者清空它多半是在重打，行当场消失连光标都没了；
      - **发出去的那一份里不能有它**。后端收到空别名是 `CardConstraintError`，整笔失败——
        连同一起发的那些好行一起。
    */
    const sent = recording();
    openWorld();

    fireEvent.click(screen.getByRole("button", { name: "＋ 别名" }));
    const alias = screen.getByLabelText("别名 1");
    fireEvent.change(alias, { target: { value: "沈大人" } });
    fireEvent.blur(alias);
    await waitFor(() => expect(toCard(sent, "/concepts/k1")).toHaveLength(1));

    // 清成全是空白。
    fireEvent.change(screen.getByLabelText("别名 1"), { target: { value: "   " } });
    fireEvent.blur(screen.getByLabelText("别名 1"));
    await waitFor(() => expect(toCard(sent, "/concepts/k1")).toHaveLength(2));

    // 屏幕上那一行还在，作者接着打就是了。
    expect(screen.getByLabelText("别名 1")).toHaveValue("   ");
    // 出到线上的那一份里没有它。
    expect(toCard(sent, "/concepts/k1")[1].body).toEqual({ aliases: [] });
  });

  it("别名称谓 · 说话人没挑：屏幕上写「任何人」，发出去的是 null", async () => {
    /*
      `null` 的意思是「不限这一头」（§8.1 第 4 条），屏幕上得有个名字，不能是一片空白——
      空白会被读成「这里还没填完」。而**出到线上的那一份必须仍然是 `null`**：把屏幕上那三个
      字当值发出去，后端拿「任何人」当 concept id 去查，整笔写入当场失败。
    */
    const sent = recording();
    openWorld();

    fireEvent.click(screen.getByRole("button", { name: "＋ 称谓" }));
    expect(screen.getByLabelText("第 1 条称谓的说话人")).toHaveTextContent("任何人");
    expect(screen.getByLabelText("第 1 条称谓的被称呼人")).toHaveTextContent("任何人");

    // 称呼填上才发得出去（空的那一笔整笔不发）。
    const form = screen.getByLabelText("第 1 条称谓的称呼");
    fireEvent.change(form, { target: { value: "沈大人" } });
    fireEvent.blur(form);
    await waitFor(() => expect(toCard(sent, "/concepts/k1")).toHaveLength(1));

    expect(toCard(sent, "/concepts/k1")[0].body).toEqual({
      addressForms: [
        { speakerCardId: null, addresseeCardId: null, form: "沈大人", note: "" },
      ],
    });
  });
});

describe("world page: the 此刻 view", () => {
  const openNow = () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "此刻" }));
  };

  // 分组标题只在左栏。同样这三个词也是打开那张卡的投影结果，右边那份不算。
  const list = () => within(document.querySelector("aside")!);

  const groupCount = (label: string) => {
    const heading = list().getByText(label).parentElement!;
    return heading.textContent?.replace(label, "").trim();
  };

  it("splits everything into 成立 / 尚未出现 / 已不成立", () => {
    openNow();
    ["成立", "尚未出现", "已不成立"].forEach((label) =>
      expect(list().getByText(label)).toBeInTheDocument(),
    );
  });

  it("answers what the model would see at an earlier moment", () => {
    openNow();
    view("入司夜");

    // 程录事 自「青绫抵司」起才成立,入司夜时他还没出现。
    expect(groupCount("尚未出现")).not.toBe("0");
    expect(screen.getAllByText(/自「青绫抵司」起/).length).toBeGreaterThan(0);
  });

  it("counts relations alongside concepts, not separately", () => {
    openNow();
    view("入司夜");
    // rel1 的存在区间也从青绫抵司开始,它和程录事一起落在同一组。
    expect(screen.getAllByText(/自「青绫抵司」起/).length).toBeGreaterThan(1);
  });
});

describe("world page: stepping between versions", () => {
  it("walks to the next moment this card was rewritten at", () => {
    openWorld();
    // 沈砚 只在 初始 和 青绫抵司 有自己的版本。
    fireEvent.click(screen.getByLabelText("上一个更新版本"));
    expect(description()).toHaveValue(
      "巡夜司夜官。三年前曾在北衙抄档，对外从不提起。",
    );
  });

  it("dims the step when there is nothing further that way", () => {
    openWorld();
    fireEvent.click(screen.getByLabelText("上一个更新版本"));
    // 已经在最早的一版上，再往前没有了。
    expect(screen.getByLabelText("上一个更新版本")).toBeDisabled();
    expect(screen.getByLabelText("下一个更新版本")).not.toBeDisabled();
  });

  it("offers a way back to whatever moment the manuscript is at", () => {
    openWorld();
    view("南市火后");
    // 2026-09-12 起侧栏那条提醒里的按钮也叫「回到此刻」（作者：两颗都叫「⟳ 回到此刻」），拨走
    // 的时候屏幕上是同名的两颗。这一条问的是**版本条上那一颗**，所以把侧栏里那颗排除掉再取。
    const railBack = () => {
      const sidebar = screen.getByRole("complementary", { name: "统一侧边栏" });
      const outside = screen
        .getAllByLabelText("回到此刻")
        .filter((button) => !sidebar.contains(button));
      expect(outside).toHaveLength(1);
      return outside[0];
    };
    expect(railBack()).not.toBeDisabled();

    fireEvent.click(railBack());
    // 光标在第三章,推出来的此刻是青绫抵司。名字要断言到——只查按钮变灰的话,
    // 这条在此刻还没接上、一路回到「初始」的年代也照样通过。
    expect(viewing()).toBe("青绫抵司");
    expect(description()).toHaveValue(
      "巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。",
    );
    // 回到此刻之后侧栏那条提醒就没了，屏幕上只剩版本条那一颗，而且按不下去。
    expect(screen.getByLabelText("回到此刻")).toBeDisabled();
  });
});

describe("此刻: one clock, and each page's own viewing time", () => {
  const goTo = (surface: string) =>
    fireEvent.click(screen.getByRole("button", { name: surface }));

  /**
   * 世界观页上「此刻」的那一块。
   *
   * 标注 5 把世界观页与故事计划页的此刻从顶栏那条横栏收进了统一侧边栏的抬头
   * （`SidebarHeader kicker="此刻"` 里的 `NowSidebarBlock`）；作者 2026-09-07
   * 又把横栏本身整条撤掉，创作页与时间轴那一格剩下的那条路也归到这里来了。
   *
   * 所以这一组问的还是同一件事——此刻是哪一刻、这一页有没有拨到别处、拨走了怎么
   * 回来——只是照它现在摆的地方去问。抬头是**按「此刻」这两个字找**到的：那一块
   * 要是没了，这里当场抛，不会退化成「随便找个还在的元素」。
   */
  const nowBlock = () =>
    within(screen.getByRole("complementary", { name: "统一侧边栏" })).getByText(
      "此刻",
    ).parentElement!;

  it("names the moment the manuscript is at, read-only, in the sidebar", () => {
    openWorld();
    // 光标在第三章,此刻是青绫抵司。侧边栏抬头说出来,世界观页默认就停在那里。
    expect(within(nowBlock()).getByText("青绫抵司")).toBeInTheDocument();
    expect(viewing()).toBe("青绫抵司");
  });

  it("starts the world page wherever the caret is, not at a fixed moment", () => {
    openWrite();
    // 光标挪到第二章,它钉在「名册被点」。「·」开头的那一个才是结构树里的
    // 章行——页边面板此刻也提到「名册被点」。
    fireEvent.click(screen.getByRole("button", { name: /^·\s*2\s*名册/ }));
    goTo("世界观");

    expect(within(nowBlock()).getByText("名册被点")).toBeInTheDocument();
    expect(viewing()).toBe("名册被点");
  });

  it("says so in the sidebar once the world page is dialed away", () => {
    openWorld();
    view("结案前夜");

    expect(nowBlock()).toHaveTextContent("当前正在查看「结案前夜」时间点的版本");
    // 拨动的是查看时间,此刻本身没有跟着走——它没有反向写入的口子。
    expect(within(nowBlock()).getByText("青绫抵司")).toBeInTheDocument();

    fireEvent.click(within(nowBlock()).getByLabelText("回到此刻"));
    expect(viewing()).toBe("青绫抵司");
    expect(within(nowBlock()).queryByLabelText("回到此刻")).toBeNull();
  });

  /**
   * 作者 2026-09-12：问「屏幕上有两颗『回到现在』的按钮，功能一样、字不一样。要不要统一？」，
   * 选「都叫『⟳ 回到此刻』」。
   *
   * 尺是世界观页版本条上那一颗（它本来就叫这个，这一单没动它）：侧栏提醒里那颗得和它一字不差
   * ——看得见的字、读屏念的名字都算。**不写死那几个字**：哪天要一起改名，改尺那一颗、这一颗
   * 跟着改就还是绿的；只改其中一颗，这一条当场红。
   */
  it("侧栏提醒里那颗「回到……」和版本条那颗是同一个字", () => {
    openWorld();
    view("结案前夜");

    // 版本条那一颗：版本条最上面那一行里的按钮。「上一个更新版本」往上两层就是版本条本身，
    // 先确认拿到的这一层真的包着「版本轴」，别取错了一块。
    const railRoot = screen.getByLabelText("上一个更新版本").parentElement!.parentElement!;
    expect(railRoot).toContainElement(rail());
    const ruler = within(railRoot).getAllByRole("button")[0];
    const banner = within(nowBlock()).getByRole("button");

    expect(ruler.textContent?.trim()).not.toBe("");
    expect(banner.textContent).toBe(ruler.textContent);
    expect(banner.getAttribute("aria-label")).toBe(ruler.getAttribute("aria-label"));
  });

  it("leaves the write page where the caret put it", () => {
    openWorld();
    view("结案前夜");
    goTo("创作");

    // 这条是「此刻只读 + 每页各有查看时间」的全部保护:世界观页拨到哪儿,
    // 创作页要参考的仍然是光标推出来的那一刻。
    expect(screen.getByLabelText("当前故事时间：青绫抵司")).toBeInTheDocument();
    expect(screen.queryByText("结案前夜")).toBeNull();

    // 而世界观页自己拨到的那一刻也没被顺手抹掉。
    goTo("世界观");
    expect(viewing()).toBe("结案前夜");
  });
});

describe("world page: sorting the list", () => {
  const titles = () =>
    within(document.querySelector("aside")!)
      .getAllByRole("button")
      .map((button) => button.textContent?.trim() ?? "");

  it("sorts concepts by when they come on stage", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "按登场时间" }));

    const shown = titles();
    // 程录事 自「青绫抵司」起才登场，排在自始就有的那些后面。
    const at = (title: string) => shown.findIndex((text) => text.startsWith(title));
    expect(at("沈砚")).toBeLessThan(at("程录事"));
  });

  it("puts the cards under the type heading, indented", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "按分类" }));

    // 只有这一档在条目上面有一行分类标题,条目得看得出来是它下面的。
    const group = screen.getByRole("group", { name: "人物 条目" });
    expect(within(group).getByText("沈砚")).toBeInTheDocument();
    expect(group.className).toMatch(/\bpl-\d/);
  });

  it("leaves the other views flush, having no heading to sit under", () => {
    openWorld();
    // 概念这一档是平的一列,内缩会缩得没有道理。
    expect(screen.queryByRole("group", { name: /条目$/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "按登场时间" }));
    expect(screen.queryByRole("group", { name: /条目$/ })).toBeNull();
  });

  it("offers 按分类 only where a type exists to group by", () => {
    openWorld();
    expect(screen.getByRole("button", { name: "按分类" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关系" }));
    expect(screen.queryByRole("button", { name: "按分类" })).toBeNull();
    expect(screen.getByRole("button", { name: "按登场时间" })).toBeInTheDocument();
  });
});

/**
 * 三角是树的惯例（收起 ▸ 朝右、展开 ▾ 朝下），chevron 是横栏的惯例（收起朝下、
 * 展开朝上）。版本对照是一条横栏，和「计划检查」同形状，所以换族之后展开态的
 * 方向翻了过来——那是这次收口要的结果，不是回归。
 */
describe("版本对照横栏的箭头", () => {
  const diffBar = () =>
    screen.getByRole("button", { name: /对照上一版|这是它第一次被写下/ });

  const chevronClass = () => {
    const drawn = diffBar().querySelector("svg");
    if (!drawn) throw new Error("版本对照横栏上没有画出 chevron");
    return drawn.getAttribute("class") ?? "";
  };

  it("一打开就是展开的，这一轮只换符号没碰这个行为", () => {
    openWorld();

    // 对照的正文就在条下面摊着——默认展开是作者上一轮定的行为。
    expect(diffBar().parentElement).toHaveTextContent("开始考虑是否越界。");
    expect(chevronClass()).toContain("rotate-180");
  });

  it("收起时正文收走，箭头转回朝下", () => {
    openWorld();

    fireEvent.click(diffBar());

    expect(diffBar().parentElement).not.toHaveTextContent("开始考虑是否越界。");
    expect(chevronClass()).not.toContain("rotate-180");
  });

  it("箭头是画出来的，不是打出来的", () => {
    openWorld();

    const bar = diffBar();
    expect(bar.textContent).not.toMatch(/[▸▾⌄⌵⌃]/);
    // 「不含那个字符」光靠把箭头删掉也能满足，所以还要它真在那儿。
    expect(bar.querySelector("svg")).not.toBeNull();
  });
});
