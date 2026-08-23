import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import { defaultMoments } from "../pickers";
import { SessionProvider } from "../session";
import type { Tensed } from "../types";
import { PickerHost, usePicker } from "./PickerHost";
import { VariantA } from "./VariantA";

function openChapterPicker() {
  render(
    <SessionProvider initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
  fireEvent.click(screen.getByRole("button", { name: "选择对应正文位置" }));
  return screen.getByRole("dialog");
}

function openTimePicker() {
  render(
    <SessionProvider initialSurface="plan">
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
    expect(labels).toContain("第三章 青绫纸");
    expect(labels).toContain("未拆的信");
  });

  it("groups by volume without letting one be chosen", () => {
    const dialog = openChapterPicker();
    // 卷不是一个叙述位置，所以没有「选择」这个动作。
    expect(
      within(dialog).queryByRole("button", { name: "选择 卷一 · 青绫" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "选择 第三章 青绫纸" }),
    ).toBeInTheDocument();
  });

  it("folds a chapter's beats away", () => {
    const dialog = openChapterPicker();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "展开 第三章 青绫纸" }),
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
    expect(labels).toContain("第三章 青绫纸");
    expect(labels).toContain("卷一 · 青绫");
    expect(labels).not.toContain("第一章 入司");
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
      within(dialog).getByRole("button", { name: "选择 青绫抵司" }).className,
    ).toContain("ring-[#e0c58a]");
  });

  it("offers to create a moment after the current one", () => {
    const dialog = openTimePicker();
    expect(
      within(dialog).getByRole("button", { name: /在「青绫抵司」之后新建时间点/ }),
    ).toBeInTheDocument();
  });

  it("closes when the backdrop is clicked", () => {
    const dialog = openTimePicker();
    fireEvent.click(dialog.parentElement!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 多选时间点 picker
// ---------------------------------------------------------------------------

/**
 * 这一档还没有生产调用方——上下文清单的「＋ 加入设定」属于后面一波。所以
 * picker 从一个只会开它的小组件里打开，而不是从界面上点得到的地方。
 */
function openMomentPicker(options: {
  card: Tensed;
  now?: string | null;
  current?: (string | null)[];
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
    <SessionProvider>
      <PickerHost>
        <Opener />
      </PickerHost>
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "开" }));
  return { dialog: screen.getByRole("dialog"), picked };
}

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
      current: ["t1"],
    });
    expect(taken(dialog)).toEqual(["选择 入司夜"]);
  });

  it("comes back to the defaults on 重置默认", () => {
    const { dialog } = openMomentPicker({ card: suspicion, current: ["t1"] });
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
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "选择 入司夜" }));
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
