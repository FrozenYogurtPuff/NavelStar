import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { work } from "../fixture";
import { defaultMoments } from "../pickers";
import { SessionProvider } from "../session";
import type { Tensed, Work } from "../types";
import { PickerHost, usePicker } from "./PickerHost";
import { recordScrolls, restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

afterEach(restoreScrollProbe);

function openChapterPicker() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
  fireEvent.click(screen.getByRole("button", { name: "选择对应正文位置" }));
  return screen.getByRole("dialog");
}

function openTimePicker() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "对应时间" }));
  return screen.getByRole("dialog");
}

const rows = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("button")
    .map((button) => button.textContent?.trim() ?? "");

describe("chapter picker", () => {
  it("shows 卷 → 章 → 节拍 rather than one flat list", () => {
    const dialog = openChapterPicker();
    const labels = rows(dialog).join("|");
    expect(labels).toContain("卷一 · 青绫");
    // 章那一行自己带号（`pickers.ts` 的 `chapterPickerRows` 走 `chapterLabel`）：
    // 这棵树一行只有一个标签，没有号那一格；见下面「只管点名的那几行」里那段撞名。
    expect(labels).toContain("第3章 青绫纸");
    expect(labels).toContain("未拆的信");
  });

  it("groups by volume without letting one be chosen", () => {
    const dialog = openChapterPicker();
    // 卷不是一个叙述位置，所以没有「选择」这个动作。
    expect(
      within(dialog).queryByRole("button", { name: "选择 卷一 · 青绫" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "选择 第3章 青绫纸" }),
    ).toBeInTheDocument();
  });

  it("folds a chapter's beats away", () => {
    const dialog = openChapterPicker();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "展开 第3章 青绫纸" }),
    );
    expect(
      within(dialog).queryByRole("button", { name: "选择 未拆的信" }),
    ).toBeNull();
  });

  it("keeps a hit's ancestors so it is clear where the hit lives", () => {
    const dialog = openChapterPicker();
    fireEvent.change(within(dialog).getByLabelText(/搜索$/), {
      target: { value: "火光" },
    });

    const labels = rows(dialog).join("|");
    expect(labels).toContain("南市火光");
    // 没有祖先，「南市火光」会变成一行孤儿，看不出它在第三章里。
    expect(labels).toContain("第3章 青绫纸");
    expect(labels).toContain("卷一 · 青绫");
    expect(labels).not.toContain("第1章 入司");
  });

  it("says so when a search matches nothing", () => {
    const dialog = openChapterPicker();
    fireEvent.change(within(dialog).getByLabelText(/搜索$/), {
      target: { value: "没有这一章" },
    });
    expect(within(dialog).getByText("没有符合的条目。")).toBeInTheDocument();
  });

  it("hands the picked position back and closes", () => {
    openChapterPicker();
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "选择 未拆的信",
      }),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "选择对应正文位置" }),
    ).toHaveTextContent("未拆的信");
  });

  it("closes on Esc without picking anything", () => {
    openChapterPicker();
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "选择对应正文位置" }),
    ).toHaveTextContent("选择章节或节拍");
  });
});

describe("timeline picker", () => {
  it("keeps the timeline's folders instead of flattening them", () => {
    const dialog = openTimePicker();
    const labels = rows(dialog).join("|");
    expect(labels).toContain("卷一 · 青绫");
    expect(labels).toContain("青绫案发");
    expect(labels).toContain("青绫抵司");
  });

  it("groups by folder without letting one be chosen", () => {
    const dialog = openTimePicker();
    // 文件夹是一段时间，不是一个时刻。
    expect(
      within(dialog).queryByRole("button", { name: "选择 青绫案发" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "选择 青绫抵司" }),
    ).toBeInTheDocument();
  });

  it("offers 初始 above the tree, since it is not a node in it", () => {
    const dialog = openTimePicker();
    expect(
      within(dialog).getByRole("button", { name: "选择 初始" }),
    ).toBeInTheDocument();
  });

  it("shows how many references a moment has", () => {
    const dialog = openTimePicker();
    expect(
      within(dialog).getByRole("button", { name: "选择 青绫抵司" }),
    ).toHaveTextContent("2节点 · 3快照");
  });

  it("highlights the value the field already holds", () => {
    const dialog = openTimePicker();
    expect(
      within(dialog).getByRole("button", { name: "选择 入司夜" }).className,
    ).toContain("ring-(color:--c-e0c58a)");
  });

  it("no longer offers to append a moment after whatever is selected", () => {
    // 作者原话：这个功能一点都不实用，因为现在无法选定具体是在哪里创建。
    const dialog = openTimePicker();
    expect(
      within(dialog).queryByRole("button", { name: /新建时间点/ }),
    ).toBeNull();
  });

  it("closes when the backdrop is clicked", () => {
    const dialog = openTimePicker();
    fireEvent.click(dialog.parentElement!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /**
   * **打开时滚到已选中那一行，滚的只有列表那一个容器。**
   *
   * ~~`selectedRef.current.scrollIntoView({ block: "center" })`~~ 是这里从前的写法。
   * 它按规范滚的不是「那一个」容器，是目标**每一个**可滚的祖先，`overflow: hidden`
   * 的也在内。这个对话框是浮在页面上的一层，底下压着 `App.tsx` 最外面那个
   * `relative h-full overflow-hidden`（实测 `scrollHeight 1645 / clientHeight 1002`）
   * ——浏览器实测：一打开选择器，那层没有滚动条的 hidden 就被推走 189.5px，关掉对话
   * 框之后它**还停在那儿**，作者没有任何手势能把它推回去。作者报的那句「整个页面会
   * 向上错误推动……无法还原」，说的就是这一族毛病。（B6 起最外面那层是 `overflow-clip`，
   * 推不动了；对话框自己的框还是 hidden，这一条照旧要守。）
   *
   * 所以这里断的不是「滚过」，是**只有它被滚过**，而且那一个是对话框里那条列表——
   * 不是对话框本身（那里面还装着搜索框），更不是它下面的页面。
   */
  it("打开时只滚列表那一个容器，别的祖先一个都没动", () => {
    const probe = recordScrolls();
    const dialog = openTimePicker();

    expect(probe.written).toHaveLength(1);
    const list = probe.written[0] as HTMLElement;
    const selected = within(dialog).getByRole("button", { name: "选择 入司夜" });
    expect(list.contains(selected)).toBe(true);
    // 搜索框在列表外面、对话框里面：滚的要是对话框本身，它会跟着一起走。
    expect(list.contains(within(dialog).getByRole("textbox"))).toBe(false);
    // 量的是选中那一行——只断「滚过」的话，滚到别处也绿。
    expect(probe.measured).toContain(selected);
  });
});

// ---------------------------------------------------------------------------
// 多选时间点 picker
// ---------------------------------------------------------------------------

/**
 * 这一档还没有生产调用方——上下文清单的「＋ 添加设定」属于后面一波。所以
 * picker 从一个只会开它的小组件里打开，而不是从界面上点得到的地方。
 */
function openMomentPicker(options: {
  card: Tensed;
  now?: string | null;
  current?: (string | null)[];
  /** 换一本书开（缺省是样例书）。 */
  source?: Work;
}) {
  const picked: (string | null)[][] = [];

  function Opener() {
    const open = usePicker();
    return (
      <button
        type="button"
        onClick={() =>
          open({
            kind: "moments",
            title: "取哪几刻的版本",
            card: options.card,
            now: options.now === undefined ? "t5" : options.now,
            current: options.current,
            onPick: (ids) => picked.push(ids),
          })
        }
      >
        开
      </button>
    );
  }

  render(
    <SessionProvider work={options.source ?? work}>
      <PickerHost>
        <Opener />
      </PickerHost>
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "开" }));
  return { dialog: screen.getByRole("dialog"), picked };
}

// ---------------------------------------------------------------------------
// 「这一项存在，但此刻不能选」
// ---------------------------------------------------------------------------

/**
 * 一套禁用样式，任何调用方都能借。理由是调用方给的字符串，不是写死的「已添加」
 * ——上下文清单的四个 ＋添加 用它说「已添加」，存在区间那一波会用它说别的。
 */
function openBlockedChapterPicker(reason: string) {
  function Opener() {
    const open = usePicker();
    return (
      <button
        type="button"
        onClick={() =>
          open({
            kind: "chapter",
            title: "选哪一章",
            current: null,
            unavailable: { ids: new Set(["c1"]), reason },
            onPick: () => {},
          })
        }
      >
        开
      </button>
    );
  }

  render(
    <SessionProvider work={work}>
      <PickerHost>
        <Opener />
      </PickerHost>
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "开" }));
  return screen.getByRole("dialog");
}

describe("picker · 不能选的行", () => {
  it("留在原地、变淡、点不动，并说出理由", () => {
    const dialog = openBlockedChapterPicker("不在存在区间内");
    const blocked = within(dialog).getByRole("button", {
      name: "选择 第1章 入司 · 不在存在区间内",
    });

    // 藏起来会让作者去找一个他明明看得见的东西。
    expect(blocked).toBeInTheDocument();
    expect(blocked).toBeDisabled();
    expect(blocked).toHaveAttribute("aria-disabled", "true");
    expect(blocked.className).toContain("cursor-not-allowed");
    expect(blocked.className).toContain("opacity-45");
    expect(within(blocked).getByText("不在存在区间内")).toBeInTheDocument();
  });

  it("只管点名的那几行", () => {
    const dialog = openBlockedChapterPicker("不在存在区间内");
    // ~~挑的是 c3「青绫纸」而不是 c2：章名剥掉号之后，c2 叫「名册」，而 c1 的第二
    // 个节拍也叫「名册」——同一句可访问名指得到两行，`getByRole` 当场报 multiple。~~
    // 号接上去之后那次撞名自己没了（c2 是「第2章 名册」，节拍还是光秃秃的「名册」）
    // ——**这正是这棵树非要带号不可的理由**：撞名的两行作者也分不出来，而他要在这
    // 棵树上挑一个位置。挑哪一章现在无所谓，留 c3 不动只是少改一行。
    expect(
      within(dialog).getByRole("button", { name: "选择 第3章 青绫纸" }),
    ).toBeEnabled();
  });

  it("没给 unavailable 时谁也不禁", () => {
    const dialog = openChapterPicker();
    expect(
      within(dialog).getByRole("button", { name: "选择 第1章 入司" }),
    ).toBeEnabled();
  });
});

/**
 * 键盘（浮窗笔记「移到…」那一单：键盘要走得完整条）：搜索框里 ↓ 进列表、行间 ↑ ↓、灰掉的跳过、第一行上 ↑ 回搜索框，回车就是那颗按钮
 * 自己的点。关掉之后焦点还给打开之前在的地方——除非选完之后调用方自己把焦点放到了别处。
 */
describe("picker · 键盘与焦点", () => {
  function openRowsPicker(onPick: (id: string) => void = () => {}) {
    function Opener() {
      const open = usePicker();
      return (
        <button
          type="button"
          onClick={() =>
            open({
              kind: "rows",
              title: "挑一个",
              placeholder: "搜…",
              rows: [
                { id: "a", label: "甲", depth: 0, selectable: true, hint: "", expandable: false, unavailable: "不行" },
                { id: "b", label: "乙", depth: 0, selectable: true, hint: "", expandable: false },
                { id: "c", label: "丙", depth: 0, selectable: true, hint: "", expandable: false },
              ],
              onPick,
            })
          }
        >
          开
        </button>
      );
    }
    render(
      <SessionProvider work={work}>
        <PickerHost>
          <Opener />
          <input aria-label="别处" />
        </PickerHost>
      </SessionProvider>,
    );
    const opener = screen.getByRole("button", { name: "开" });
    opener.focus();
    fireEvent.click(opener);
    return { dialog: screen.getByRole("dialog", { name: "挑一个" }), opener };
  }

  const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });

  it("搜索框里 ↓ 到第一行能选的（灰掉的「甲」跳过）；↓ ↑ 在行间走；第一行上 ↑ 回搜索框；回车选中、关掉，焦点回到打开它的按钮", () => {
    const picked: string[] = [];
    const { dialog, opener } = openRowsPicker((id) => picked.push(id));
    const search = within(dialog).getByRole("textbox");
    expect(document.activeElement).toBe(search);
    key("ArrowDown");
    expect(document.activeElement).toHaveAccessibleName("选择 乙");
    key("ArrowDown");
    expect(document.activeElement).toHaveAccessibleName("选择 丙");
    key("ArrowDown");
    expect(document.activeElement).toHaveAccessibleName("选择 丙");
    key("ArrowUp");
    key("ArrowUp");
    expect(document.activeElement).toBe(search);
    key("ArrowDown");
    key("ArrowDown");
    fireEvent.click(document.activeElement!, { detail: 0 });
    expect(picked).toEqual(["c"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("Esc 关掉：焦点回到打开它的按钮", () => {
    const { opener } = openRowsPicker();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("选完之后调用方把焦点放到了别处：不抢回来", () => {
    const { dialog } = openRowsPicker(() => screen.getByRole("textbox", { name: "别处" }).focus());
    fireEvent.click(within(dialog).getByRole("button", { name: "选择 乙" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "别处" }));
  });
});

/**
 * 存在区间收窄的那一波用的是同一套禁用样式，只是理由跟着行走：一行是「还没登场」，
 * 下一行是「已经退场」，整批共用一句说不了这个。
 */
describe("picker · 落在存在区间外的版本", () => {
  /** 从 t0-t3 收成 t1-t2 的一张卡。t0 与 t3 上各有一份版本。 */
  const narrowed: Tensed = {
    description: "初始描述",
    snapshots: { t0: "最早", t1: "登场那一刻", t3: "最晚" },
    existsFrom: "t1",
    existsUntil: "t2",
  };

  /**
   * 按时刻名字找，不按理由找：理由要是没写出来，这里也还是能拿到那一行，
   * 于是断言红在「它没被禁」，而不是红在「元素找不到」。
   */
  const row = (dialog: HTMLElement, title: string) =>
    within(dialog).getByRole("checkbox", {
      name: new RegExp(`^选择 ${title}( ·|$)`),
    });

  it("把两端的时刻灰掉、点不动，并各说各的理由", () => {
    const { dialog } = openMomentPicker({ card: narrowed, now: "t1" });
    const before = row(dialog, "三年前");
    const after = row(dialog, "青绫抵司");

    [before, after].forEach((one) => {
      expect(one).toBeDisabled();
      expect(one).toHaveAttribute("aria-disabled", "true");
      expect(one.className).toContain("cursor-not-allowed");
      expect(one.className).toContain("opacity-45");
    });

    // 两侧不是同一句话，所以理由是行自己带的，不是整批共用一句。
    expect(before.getAttribute("aria-label")).toBe(
      "选择 三年前 · 更新 · 这一刻卡未登场",
    );
    expect(after.getAttribute("aria-label")).toBe(
      "选择 青绫抵司 · 更新 · 这一刻卡已退场",
    );
  });

  it("点不动就是真的取不到", () => {
    const { dialog, picked } = openMomentPicker({ card: narrowed, now: "t1" });
    fireEvent.click(row(dialog, "三年前"));
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));

    // 只剩默认的那两个（初始 + 此刻），t0 一步也没进来。
    expect(picked).toEqual([[null, "t1"]]);
  });

  it("区间内的时刻照选不误，实心也照旧", () => {
    const { dialog } = openMomentPicker({ card: narrowed, now: "t1" });
    const inside = row(dialog, "入司夜");
    expect(inside).toBeEnabled();
    expect(inside.getAttribute("aria-label")).toBe("选择 入司夜 · 更新");
  });

  it("放宽回去，它们自己就回来了", () => {
    const widened = { ...narrowed, existsFrom: "t0", existsUntil: "t3" };
    const { dialog } = openMomentPicker({ card: widened, now: "t1" });
    expect(row(dialog, "三年前")).toBeEnabled();
    expect(row(dialog, "青绫抵司")).toBeEnabled();
  });
});

/** 沈砚 →怀疑→ 程录事：t3 与 t5 各有自己的版本，初始也有话说。 */
const suspicion = work.relations.find((relation) => relation.id === "rel1")!;
/** 沈砚：只在 t3 有自己的版本，t5 沿用它。 */
const shenyan = work.concepts.find((concept) => concept.id === "k1")!;
/** 巡夜司：一份初始描述，一个快照也没有。 */
const office = work.concepts.find((concept) => concept.id === "k2")!;

const taken = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("checkbox")
    .filter((box) => box.getAttribute("aria-checked") === "true")
    .map((box) => box.getAttribute("aria-label") ?? "");

describe("moment picker", () => {
  it("takes more than one moment, and hands them back in story order", () => {
    const { dialog, picked } = openMomentPicker({ card: office, now: "t1" });
    // 先选一个将来的（埋伏笔），再选一个过去的（回忆）——同一个动作。
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "选择 结案前夜" }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "选择 三年前" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));

    expect(picked).toEqual([["t0", "t1", "t5"]]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the dialog open while moments are being toggled", () => {
    const { dialog, picked } = openMomentPicker({ card: office, now: "t1" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "选择 结案前夜" }));

    // 单选是「点一下就是答案」，多选不是——中途关掉就没法选第二个。
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(picked).toEqual([]);
  });

  it("drops a moment that is toggled a second time", () => {
    const { dialog, picked } = openMomentPicker({ card: suspicion });
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "选择 青绫抵司 · 更新" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));

    expect(picked).toEqual([["t5"]]);
  });

  it("marks the moments where this card says something of its own", () => {
    const { dialog } = openMomentPicker({ card: suspicion });
    // 实心：这一刻这张卡有自己的版本。和版本轴同一套视觉语言。
    expect(
      within(dialog).getByRole("checkbox", { name: "选择 青绫抵司 · 更新" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("checkbox", { name: "选择 结案前夜 · 更新" }),
    ).toBeInTheDocument();
    // 空心：沿用前一版。
    expect(
      within(dialog).getByRole("checkbox", { name: "选择 南市火后" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("checkbox", { name: "选择 南市火后 · 更新" }),
    ).toBeNull();
  });

  it("marks 初始 solid or hollow the same way", () => {
    const withWords = openMomentPicker({ card: suspicion }).dialog;
    expect(
      within(withWords).getByRole("checkbox", { name: "选择 初始 · 更新" }),
    ).toBeInTheDocument();

    cleanup();
    const withoutWords = openMomentPicker({
      card: { ...office, description: "" },
    }).dialog;
    expect(
      within(withoutWords).getByRole("checkbox", { name: "选择 初始" }),
    ).toBeInTheDocument();
  });

  it("says which moment is 此刻", () => {
    const { dialog } = openMomentPicker({ card: suspicion });
    expect(
      within(dialog).getByRole("checkbox", { name: "选择 结案前夜 · 更新" }),
    ).toHaveTextContent("← 此刻");
    expect(
      within(dialog).getByRole("checkbox", { name: "选择 青绫抵司 · 更新" }),
    ).not.toHaveTextContent("← 此刻");
  });

  it("puts 「← 此刻」 on 初始 when the story has not reached a moment yet", () => {
    const { dialog } = openMomentPicker({ card: suspicion, now: null });
    expect(
      within(dialog).getByRole("checkbox", { name: "选择 初始 · 更新" }),
    ).toHaveTextContent("← 此刻");
  });

  it("keeps 此刻 findable when the stretch holding it is folded away", () => {
    const { dialog } = openMomentPicker({ card: suspicion });
    fireEvent.click(within(dialog).getByRole("button", { name: /青绫案发/ }));

    expect(
      within(dialog).queryByRole("checkbox", { name: "选择 结案前夜 · 更新" }),
    ).toBeNull();
    // 折起来之后行没了，但「此刻在这条里」还得看得见，否则作者找不回自己。
    expect(
      within(dialog).getByRole("button", { name: /青绫案发/ }),
    ).toHaveTextContent("← 此刻");
  });

  it("defaults to 此刻 alone for a card that is not changing here", () => {
    const { dialog } = openMomentPicker({ card: shenyan });
    expect(taken(dialog)).toEqual(["选择 结案前夜"]);
    expect(within(dialog).queryByText(/此刻正在改变/)).toBeNull();
  });

  it("defaults to both sides when the card changes at 此刻, and says why", () => {
    const { dialog } = openMomentPicker({ card: suspicion });
    // 作者写的常常就是变化点：前一版给出「改变前是什么样」。
    expect(taken(dialog)).toEqual([
      "选择 青绫抵司 · 更新",
      "选择 结案前夜 · 更新",
    ]);
    expect(
      within(dialog).getByText(/这张卡此刻正在改变，已替你选上前后两版/),
    ).toBeInTheDocument();
  });

  it("does not reach past the start for a card whose first version is 此刻", () => {
    // 此刻就是它第一次开口：没有「改变前」，也就没有转折可对照。
    const { dialog } = openMomentPicker({
      card: { ...suspicion, description: "", snapshots: { t3: "只此一版。" } },
      now: "t3",
    });
    expect(taken(dialog)).toEqual(["选择 青绫抵司 · 更新"]);
    expect(within(dialog).queryByText(/此刻正在改变/)).toBeNull();
  });

  it("opens on what was already taken rather than on the defaults", () => {
    const { dialog } = openMomentPicker({
      card: suspicion,
      current: ["t4"],
    });
    expect(taken(dialog)).toEqual(["选择 南市火后"]);
  });

  it("comes back to the defaults on 重置默认", () => {
    const { dialog } = openMomentPicker({ card: suspicion, current: ["t4"] });
    fireEvent.click(within(dialog).getByRole("button", { name: "重置默认" }));

    expect(taken(dialog)).toEqual([
      "选择 青绫抵司 · 更新",
      "选择 结案前夜 · 更新",
    ]);
  });

  it("refuses to commit nothing", () => {
    const { dialog } = openMomentPicker({ card: shenyan });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "选择 结案前夜" }));

    // 一张一个版本都不取的卡送出去是空的，所以确定这时候是关着的。
    expect(within(dialog).getByRole("button", { name: "确定" })).toBeDisabled();
  });

  it("discards the draft when the dialog is dismissed", () => {
    const { dialog, picked } = openMomentPicker({ card: suspicion });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "选择 南市火后" }));
    fireEvent.keyDown(document, { key: "Escape" });

    expect(picked).toEqual([]);
  });

  it("keeps search, ancestor retention and folding working here too", () => {
    const { dialog } = openMomentPicker({ card: suspicion });
    fireEvent.change(within(dialog).getByLabelText(/搜索$/), {
      target: { value: "结案" },
    });

    // 可选的行在这一档是 checkbox 而不是 button，所以两种角色都要收。
    const labels = [
      ...rows(dialog),
      ...within(dialog)
        .getAllByRole("checkbox")
        .map((box) => box.textContent?.trim() ?? ""),
    ].join("|");
    expect(labels).toContain("结案前夜");
    expect(labels).toContain("青绫案发");
    expect(labels).toContain("卷一 · 青绫");
    expect(labels).not.toContain("入司夜");
  });
});

describe("defaultMoments", () => {
  it("treats a card with no words at all as having nothing to contrast", () => {
    const blank = { ...office, description: "", snapshots: {} };
    expect(defaultMoments(work, blank, "t3")).toEqual({
      selected: ["t3"],
      changingNow: false,
    });
  });

  it("counts 初始 as the earlier version when the card turns at the first moment", () => {
    const turning = { ...office, snapshots: { t0: "改了。" } };
    expect(defaultMoments(work, turning, "t0")).toEqual({
      selected: [null, "t0"],
      changingNow: true,
    });
  });

  it("ignores a snapshot keyed on a moment later than 此刻", () => {
    expect(defaultMoments(work, suspicion, "t4")).toEqual({
      selected: ["t4"],
      changingNow: false,
    });
  });
});

// ---------------------------------------------------------------------------
// 插入模式
// ---------------------------------------------------------------------------

/** 「选择 X」按钮与勾选框，按屏幕上的先后——也就是故事顺序。 */
const momentOrder = (dialog: HTMLElement) =>
  [
    ...within(dialog).queryAllByRole("button", { name: /^选择 / }),
    ...within(dialog).queryAllByRole("checkbox", { name: /^选择 / }),
  ]
    .sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    )
    .map((node) => (node.getAttribute("aria-label") ?? "").replace("选择 ", ""));

/** 文件夹行的「N 个时间点」提示——一个时刻落进了哪个文件夹，这里看得出来。 */
const folderHint = (dialog: HTMLElement, title: string) =>
  within(dialog)
    .getAllByRole("button")
    .find((button) => (button.textContent ?? "").includes(title))
    ?.textContent?.trim() ?? "";

/** 同一次 render 里再开一次，而不是重新挂一个应用。 */
const reopenTimePicker = () => {
  fireEvent.click(screen.getByRole("button", { name: "对应时间" }));
  return screen.getByRole("dialog");
};

const enterInsertMode = (dialog: HTMLElement) =>
  fireEvent.click(within(dialog).getByRole("button", { name: "插入时间点" }));

const draftInto = (dialog: HTMLElement, gap: string, title: string) => {
  fireEvent.click(within(dialog).getByRole("button", { name: gap }));
  fireEvent.change(within(dialog).getByLabelText("新时间点名称"), {
    target: { value: title },
  });
};

describe("inserting a moment from the picker", () => {
  it("keeps the gaps out of the way until ＋ is pressed", () => {
    const dialog = openTimePicker();
    expect(
      within(dialog).queryByRole("button", { name: /插入时间点$/ }),
    ).not.toBeNull(); // 就是 ＋ 自己
    expect(
      within(dialog).queryByRole("button", { name: /之后插入时间点/ }),
    ).toBeNull();

    enterInsertMode(dialog);
    expect(
      within(dialog).getAllByRole("button", { name: /插入时间点$/ }).length,
    ).toBeGreaterThan(1);
  });

  it("names each gap by the slot it will fill", () => {
    const dialog = openTimePicker();
    enterInsertMode(dialog);

    // 列表最顶上：根、最前面。作者要在「入司之前」之前放一刻，走这里。
    expect(
      within(dialog).getByRole("button", { name: "在最前面插入时间点" }),
    ).toBeInTheDocument();
    // 展开的文件夹表头之下：插进这个文件夹的开头。缝隙画在表头和第一个孩子
    // 之间，插到别处针就在骗人。
    expect(
      within(dialog).getByRole("button", { name: "在「入司之前」开头插入时间点" }),
    ).toBeInTheDocument();
    // 同深度两行之间：接在上一行后面。
    expect(
      within(dialog).getByRole("button", { name: "在「入司夜」之后插入时间点" }),
    ).toBeInTheDocument();
  });

  it("reads a step back out as the innermost slot", () => {
    // 「三年前」是「入司之前」里的最后一刻，下一行是根上的「卷一 · 青绫」。
    // 这条缝可以是「入司之前的末尾」也可以是「根上、卷一之前」——取里面那个。
    const dialog = openTimePicker();
    enterInsertMode(dialog);
    draftInto(dialog, "在「三年前」之后插入时间点", "抄档之后");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认创建" }));

    const reopened = reopenTimePicker();
    expect(momentOrder(reopened)).toEqual([
      "初始",
      "三年前",
      "抄档之后",
      "入司夜",
      "名册被点",
      "青绫抵司",
      "南市火后",
      "结案前夜",
    ]);
    // 故事顺序两种解释一样，差别在归属：它进了「入司之前」。
    expect(folderHint(reopened, "入司之前")).toContain("2 个时间点");
  });

  it("puts one at the very front, ahead of every folder", () => {
    const dialog = openTimePicker();
    enterInsertMode(dialog);
    draftInto(dialog, "在最前面插入时间点", "开篇之前");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认创建" }));

    const reopened = reopenTimePicker();
    expect(momentOrder(reopened)[1]).toBe("开篇之前");
    // 根上，不在任何文件夹里。
    expect(folderHint(reopened, "入司之前")).toContain("1 个时间点");
  });

  it("puts one inside an open folder when the gap sits under its header", () => {
    const dialog = openTimePicker();
    enterInsertMode(dialog);
    draftInto(dialog, "在「青绫案发」开头插入时间点", "案发当日");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认创建" }));

    const reopened = reopenTimePicker();
    expect(momentOrder(reopened)).toContain("案发当日");
    expect(folderHint(reopened, "青绫案发")).toContain("4 个时间点");
  });

  it("edits the new moment's name in place and refuses an empty one", () => {
    const dialog = openTimePicker();
    enterInsertMode(dialog);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "在「入司夜」之后插入时间点" }),
    );

    // ✅ 在其他行显示「x 节点 · x 快照」的那一列。空标题不给落地。
    expect(within(dialog).getByRole("button", { name: "确认创建" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("新时间点名称"), {
      target: { value: "点名之后" },
    });
    expect(
      within(dialog).getByRole("button", { name: "确认创建" }),
    ).not.toBeDisabled();
  });

  it("selects the new moment and closes, in the single-select shape", () => {
    const dialog = openTimePicker();
    enterInsertMode(dialog);
    draftInto(dialog, "在「入司夜」之后插入时间点", "点名之后");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认创建" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "对应时间" })).toHaveTextContent(
      "点名之后",
    );
  });

  it("commits on Enter as well as on ✅", () => {
    const dialog = openTimePicker();
    enterInsertMode(dialog);
    draftInto(dialog, "在「入司夜」之后插入时间点", "点名之后");
    fireEvent.keyDown(within(dialog).getByLabelText("新时间点名称"), {
      key: "Enter",
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "对应时间" })).toHaveTextContent(
      "点名之后",
    );
  });

  it("makes the rows inert while a gap is being aimed at", () => {
    const dialog = openTimePicker();
    enterInsertMode(dialog);
    // 瞄歪一行本来会选中一个时刻并把窗口关掉——插入模式下不该有这种事。
    const row = within(dialog).getByRole("button", { name: "选择 入司夜" });
    expect(row).toBeDisabled();
    fireEvent.click(row);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("lets Esc back out of insert mode before it closes anything", () => {
    const dialog = openTimePicker();
    enterInsertMode(dialog);
    draftInto(dialog, "在「入司夜」之后插入时间点", "半个名字");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: /之后插入时间点/ }),
    ).toBeNull();
    expect(within(dialog).getByRole("button", { name: "选择 入司夜" })).not
      .toBeDisabled();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not point at gaps in a filtered list", () => {
    const dialog = openTimePicker();
    fireEvent.change(within(dialog).getByLabelText(/搜索$/), {
      target: { value: "结案" },
    });
    enterInsertMode(dialog);

    // 筛过的列表不是那棵树：屏幕上挨着的两行之间可能还有别的，缝隙指不准。
    expect(within(dialog).getByLabelText(/搜索$/)).toHaveValue("");
    expect(
      within(dialog).getByRole("button", { name: "在「入司夜」之后插入时间点" }),
    ).toBeInTheDocument();
  });

  it("builds the first moment at the top level and takes it, when the timeline is empty", () => {
    // 作者 09-30：时间轴一个时间点都没有时，点「插入时间点」没反应。现在按一下就建第一个（最外层）并选上。
    render(
      <SessionProvider work={{ ...work, timeNodes: [] }} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "对应时间" }));
    const dialog = screen.getByRole("dialog");
    expect(momentOrder(dialog)).toEqual(["初始"]);

    enterInsertMode(dialog);

    // 单选那一种：选上、关窗，那一格读出新名字。
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "对应时间" })).toHaveTextContent("新时间点");
    // 真的进了时间轴：再开一次，它在树里、在最外层，而且是这一格现在选着的那一个。
    const reopened = reopenTimePicker();
    expect(momentOrder(reopened)).toEqual(["初始", "新时间点"]);
    expect(within(reopened).getByRole("button", { name: "选择 新时间点" }).className).toContain("bg-(color:--c-fff4dc)");
    // 有了一个时间点，＋ 照旧只进插入模式、不再直接建。
    enterInsertMode(reopened);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(momentOrder(screen.getByRole("dialog"))).toEqual(["初始", "新时间点"]);
    expect(
      within(screen.getByRole("dialog")).getByRole("button", { name: "在「新时间点」之后插入时间点" }),
    ).toBeInTheDocument();
  });

  it("ticks the first moment and stays open in the multi-select shape, when the timeline is empty", () => {
    const { dialog, picked } = openMomentPicker({ card: office, now: null, source: { ...work, timeNodes: [] } });
    expect(taken(dialog)).toEqual(["选择 初始 · 更新"]);

    enterInsertMode(dialog);

    // 多选那一种：勾上、窗口留着（中途关掉就没法再选别的）。
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(taken(screen.getByRole("dialog"))).toEqual(["选择 初始 · 更新", "选择 新时间点"]);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确定" }));
    expect(picked).toHaveLength(1);
    expect(picked[0][0]).toBeNull();
    expect(picked[0]).toHaveLength(2);
  });

  it("leaves insert mode as soon as the author searches again", () => {
    const dialog = openTimePicker();
    enterInsertMode(dialog);
    fireEvent.change(within(dialog).getByLabelText(/搜索$/), {
      target: { value: "结案" },
    });

    expect(
      within(dialog).queryByRole("button", { name: /插入时间点$/ }),
    ).toHaveAccessibleName("插入时间点"); // ＋ 自己还在，缝隙没了
    expect(
      within(dialog).queryByRole("button", { name: /之后插入时间点/ }),
    ).toBeNull();
  });

  it("takes the new moment into the selection and stays open, when multi", () => {
    const { dialog, picked } = openMomentPicker({ card: suspicion });
    enterInsertMode(dialog);
    draftInto(dialog, "在「结案前夜」之后插入时间点", "结案之后");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认创建" }));

    // 多选档关窗等于把作者已经选好的都扔掉，所以这里只是「选上」。
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(taken(dialog)).toEqual([
      "选择 青绫抵司 · 更新",
      "选择 结案前夜 · 更新",
      "选择 结案之后",
    ]);

    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    expect(picked).toHaveLength(1);
    expect(picked[0]).toHaveLength(3);
  });
});

describe("inserting around a folded stretch", () => {
  // 插入模式下缝隙也叫「…青绫案发…」，所以认表头要从展开的箭头认起。那个箭头
  // 以前是行文本里的第一个字符 ▼，现在是画出来的，行文本里不再有它。
  const fold = (dialog: HTMLElement, title: string) => {
    const header = within(dialog)
      .getAllByRole("button")
      .find(
        (button) =>
          button.querySelector('[data-caret="open"]') !== null &&
          (button.textContent ?? "").trim().startsWith(title),
      );
    if (!header) throw new Error(`没有展开着的「${title}」表头`);
    fireEvent.click(header);
  };

  it("reads the gap under a folded stretch as sitting after all of it", () => {
    const dialog = openTimePicker();
    fold(dialog, "青绫案发");
    enterInsertMode(dialog);
    draftInto(dialog, "在「青绫案发」之后插入时间点", "案子之后");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认创建" }));

    const reopened = reopenTimePicker();
    // 折起来的时候，那条缝在它所有内容的下面——插进去就不再是「开头」。
    expect(folderHint(reopened, "青绫案发")).toContain("3 个时间点");
    expect(folderHint(reopened, "卷一 · 青绫")).toContain("6 个时间点");
    expect(momentOrder(reopened)).toEqual([
      "初始",
      "三年前",
      "入司夜",
      "名册被点",
      "青绫抵司",
      "南市火后",
      "结案前夜",
      "案子之后",
    ]);
  });

  it("drops a half-aimed draft rather than letting a fold move it", () => {
    const dialog = openTimePicker();
    enterInsertMode(dialog);
    // 「入司夜」之后是从上往下数第 5 条缝。
    draftInto(dialog, "在「入司夜」之后插入时间点", "半个名字");

    // 折的是这条缝**上面**那一段：「三年前」收进去，它下面每一行都往上挪一
    // 格，第 5 条缝于是变成「名册被点」之后。折下面的「青绫案发」不算数——
    // 那只删掉缝隙之后的行，下标一个都不动，草稿留着也不会跑。
    fold(dialog, "入司之前");

    expect(within(dialog).queryByLabelText("新时间点名称")).toBeNull();
    // 两条缝都还是空的缝：草稿没有被悄悄挪到隔壁那一条上去。
    expect(
      within(dialog).getByRole("button", { name: "在「入司夜」之后插入时间点" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "在「名册被点」之后插入时间点" }),
    ).toBeInTheDocument();
  });
});
