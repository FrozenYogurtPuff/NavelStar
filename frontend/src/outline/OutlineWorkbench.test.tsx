import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { WRITE_DELAY } from "../api/writeQueue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { OutlineWorkbench } from "./OutlineWorkbench";
import { blockedWrites, clearBlockedWrites, installWriteGate } from "./protoGate";

/**
 * 大纲原型的键盘（作者 10-06 定的那几条）：回车新建同级、Tab / Shift+Tab 改层级、退格删空节点的条件、**输入法选字时的回车 / Tab
 * 不算**、⌘Z 撤回；以及详情栏改摘要、大纲那一行跟着变，和整套操作一个写请求都不发。
 *
 * 种子里主线：1 沈砚入巡夜司 > 1.1 名册第三十七行 > 1.1.1 墨点是谁点的；2 青绫私信 > 2.1 南市放火；3 当众揭穿。
 */

function openOutline() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <OutlineWorkbench />
    </SessionProvider>,
  );
}

/** 详情栏那一框（第二版起叫「摘要」）。大纲里那一行的摘要框叫「编号 摘要」，名字整串比对，不会认错。 */
const detailsSummary = () => screen.getByRole("textbox", { name: "摘要" });

const lineRegion = (name = "主线") => within(screen.getByRole("tree", { name: "故事线大纲" })).getByRole("region", { name });

const titleField = (number: string, line = "主线") =>
  within(lineRegion(line)).getByRole("textbox", { name: `${number} 标题` }) as HTMLTextAreaElement;

/** 这条线从上到下：「编号:标题」。 */
const titles = (line = "主线") =>
  (within(lineRegion(line)).queryAllByRole("textbox", { name: / 标题$/ }) as HTMLTextAreaElement[]).map(
    (field) => `${field.getAttribute("aria-label")!.replace(" 标题", "")}:${field.value}`,
  );

const focusedLabel = () => document.activeElement?.getAttribute("aria-label") ?? null;

/** 光标放进某个标题的第 `caret` 个字后面（作者点进去的样子）。 */
function placeCaret(field: HTMLTextAreaElement, caret: number) {
  act(() => field.focus());
  field.setSelectionRange(caret, caret);
}

function press(field: HTMLElement, key: string, init: Partial<KeyboardEventInit> & { keyCode?: number } = {}) {
  fireEvent.keyDown(field, { key, ...init });
}

const ORIGINAL = [
  "1:沈砚入巡夜司",
  "1.1:名册第三十七行",
  "1.1.1:墨点是谁点的",
  "2:青绫私信",
  "2.1:南市放火",
  "3:当众揭穿",
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("大纲 · 回车", () => {
  it("在标题中间回车：下面新建一个同级节点，原标题不拆，光标跳到新节点", () => {
    openOutline();
    placeCaret(titleField("1.1"), 2);
    press(titleField("1.1"), "Enter");

    expect(titles()).toEqual([
      "1:沈砚入巡夜司",
      "1.1:名册第三十七行",
      "1.1.1:墨点是谁点的",
      "1.2:",
      "2:青绫私信",
      "2.1:南市放火",
      "3:当众揭穿",
    ]);
    expect(focusedLabel()).toBe("1.2 标题");
  });
});

describe("大纲 · Tab / Shift+Tab", () => {
  it("Tab：变成上一个同级节点的最后一个子节点；Shift+Tab：回到原父节点后面", () => {
    openOutline();
    placeCaret(titleField("1.1"), 0);
    press(titleField("1.1"), "Enter");
    fireEvent.change(titleField("1.2"), { target: { value: "新的一拍" } });

    press(titleField("1.2"), "Tab");
    expect(titles().slice(0, 5)).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "1.1.2:新的一拍", "2:青绫私信"]);
    expect(focusedLabel()).toBe("1.1.2 标题");

    press(titleField("1.1.2"), "Tab", { shiftKey: true });
    expect(titles().slice(0, 5)).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "1.2:新的一拍", "2:青绫私信"]);
    expect(focusedLabel()).toBe("1.2 标题");
  });

  it("Shift+Tab 带走自己的子树、留下后面的兄弟", () => {
    openOutline();
    placeCaret(titleField("1.1"), 0);
    press(titleField("1.1"), "Enter");
    fireEvent.change(titleField("1.2"), { target: { value: "留下的兄弟" } });

    press(titleField("1.1"), "Tab", { shiftKey: true });
    expect(titles()).toEqual([
      "1:沈砚入巡夜司",
      "1.1:留下的兄弟",
      "2:名册第三十七行",
      "2.1:墨点是谁点的",
      "3:青绫私信",
      "3.1:南市放火",
      "4:当众揭穿",
    ]);
  });

  it("第一个同级上按 Tab、最外层按 Shift+Tab：不动，说一句为什么", () => {
    openOutline();
    placeCaret(titleField("1"), 0);
    press(titleField("1"), "Tab");
    expect(titles()).toEqual(ORIGINAL);
    expect(screen.getByRole("status")).toHaveTextContent("上面没有同级节点");

    press(titleField("1"), "Tab", { shiftKey: true });
    expect(titles()).toEqual(ORIGINAL);
    expect(screen.getByRole("status")).toHaveTextContent("已经在最外层");
  });
});

describe("大纲 · 退格", () => {
  it("空标题、没子节点、没对应正文：删掉，光标到上一个", () => {
    openOutline();
    placeCaret(titleField("2.1"), 0);
    press(titleField("2.1"), "Enter");
    expect(titles()).toContain("2.2:");

    placeCaret(titleField("2.2"), 0);
    press(titleField("2.2"), "Backspace");
    expect(titles()).toEqual(ORIGINAL);
    expect(focusedLabel()).toBe("2.1 标题");
  });

  it("标题清空了但还有子节点：不删，给一句提示", () => {
    openOutline();
    fireEvent.change(titleField("2"), { target: { value: "" } });
    placeCaret(titleField("2"), 0);
    press(titleField("2"), "Backspace");
    expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:", "2.1:南市放火", "3:当众揭穿"]);
    expect(screen.getByRole("status")).toHaveTextContent("下面还有子节点");
  });

  it("标题清空了但挂着对应正文：不删，给一句提示", () => {
    openOutline();
    fireEvent.change(titleField("2.1"), { target: { value: "" } });
    placeCaret(titleField("2.1"), 0);
    press(titleField("2.1"), "Backspace");
    expect(titles()).toContain("2.1:");
    expect(screen.getByRole("status")).toHaveTextContent("挂着对应正文");
  });

  it("标题还有字、光标在最前：不删", () => {
    openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Backspace");
    expect(titles()).toEqual(ORIGINAL);
  });
});

/**
 * 输入法选字时那一下回车 / Tab 是给输入法的。两种说法都要认：标准的 `isComposing`，和 Safari 选字确认那一下只剩的 `keyCode` 229
 * （`compositionend` 先到、`keydown` 后到）。每一条都先问「同一下不带选字标记会动」——不然「没动」可能只是这一下本来就不动。
 */
describe("大纲 · 输入法选字时按键不算", () => {
  const composingKinds: [string, Partial<KeyboardEventInit> & { keyCode?: number }][] = [
    ["isComposing", { isComposing: true }],
    ["keyCode 229", { keyCode: 229 }],
  ];

  it.each(composingKinds)("回车（%s）：不新建", (_name, flag) => {
    openOutline();
    placeCaret(titleField("1.1"), 2);
    press(titleField("1.1"), "Enter", flag);
    expect(titles()).toEqual(ORIGINAL);

    press(titleField("1.1"), "Enter");
    expect(titles()).toContain("1.2:");
  });

  it.each(composingKinds)("Tab / Shift+Tab（%s）：不改层级", (_name, flag) => {
    openOutline();
    placeCaret(titleField("2"), 0);
    press(titleField("2"), "Tab", flag);
    expect(titles()).toEqual(ORIGINAL);
    placeCaret(titleField("1.1"), 0);
    press(titleField("1.1"), "Tab", { ...flag, shiftKey: true });
    expect(titles()).toEqual(ORIGINAL);

    press(titleField("2"), "Tab");
    expect(titles()).toContain("1.2:青绫私信");
  });

  it.each(composingKinds)("退格（%s）：空节点也不删", (_name, flag) => {
    openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Enter");
    placeCaret(titleField("4"), 0);
    press(titleField("4"), "Backspace", flag);
    expect(titles()).toContain("4:");

    press(titleField("4"), "Backspace");
    expect(titles()).toEqual(ORIGINAL);
  });

  it.each(composingKinds)("Shift+回车（%s）：不打开摘要", (_name, flag) => {
    openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Enter", { ...flag, shiftKey: true });
    expect(within(lineRegion()).queryByRole("textbox", { name: "3 摘要" })).toBeNull();

    press(titleField("3"), "Enter", { shiftKey: true });
    expect(within(lineRegion()).getByRole("textbox", { name: "3 摘要" })).toHaveFocus();
  });
});

describe("大纲 · 摘要、撤回", () => {
  it("Shift+回车写摘要，详情栏里是同一份；详情栏改，大纲那一行跟着变", () => {
    openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Enter", { shiftKey: true });
    const summary = within(lineRegion()).getByRole("textbox", { name: "3 摘要" });
    fireEvent.change(summary, { target: { value: "大纲里写的" } });
    expect(detailsSummary()).toHaveValue("大纲里写的");

    press(summary, "Escape");
    fireEvent.change(detailsSummary(), { target: { value: "详情栏里改的" } });
    expect(within(lineRegion()).getByText("详情栏里改的")).toBeInTheDocument();
  });

  it("⌘Z 撤回上一步；连着打的字算一步", () => {
    openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Enter");
    fireEvent.change(titleField("4"), { target: { value: "一" } });
    fireEvent.change(titleField("4"), { target: { value: "一二" } });

    press(titleField("4"), "z", { metaKey: true });
    expect(titles()).toContain("4:");
    press(titleField("4"), "z", { metaKey: true });
    expect(titles()).toEqual(ORIGINAL);
    expect(focusedLabel()).toBe("3 标题");
  });
});

describe("大纲原型 · 写入闸", () => {
  /**
   * 两头都问：网络上一个非 GET 都没有（闸放出去的），闸自己也一个都没拦到（大纲压根没想写）。只问前一头，大纲哪天改成走会话写入，
   * 写请求被闸吞掉、网络上照样是 0，这一条照样绿。
   *
   * 数之前先等过写入链那一拍（`WRITE_DELAY`，会话的写入是攒一拍再发的）：同步数到的 0 只是还没来得及发。
   */
  it("把大纲那几下全按一遍，一个非 GET 的请求都没有发到网络上，闸也一个都没拦到", async () => {
    const network = vi.fn(async (..._args: Parameters<typeof fetch>) => new Response("{}", { status: 200 }));
    const target = { fetch: network as unknown as typeof fetch };
    const uninstall = installWriteGate(target);
    vi.stubGlobal("fetch", target.fetch);
    clearBlockedWrites();
    try {
      openOutline();
      placeCaret(titleField("1.1"), 1);
      press(titleField("1.1"), "Enter");
      fireEvent.change(titleField("1.2"), { target: { value: "新" } });
      press(titleField("1.2"), "Tab");
      press(titleField("1.1.2"), "Tab", { shiftKey: true });
      press(titleField("1.2"), "ArrowUp", { altKey: true });
      press(titleField("1.1"), "Enter", { shiftKey: true });
      fireEvent.change(within(lineRegion()).getByRole("textbox", { name: "1.1 摘要" }), { target: { value: "摘要" } });
      fireEvent.change(detailsSummary(), { target: { value: "详情" } });
      press(titleField("1.1"), "z", { metaKey: true });
      fireEvent.click(screen.getByRole("button", { name: "缩进" }));
      fireEvent.click(screen.getByRole("button", { name: "提级" }));
      // 第二版：拖一下、四颗展开收起、删一个（带确认）。
      const layout = stubLayout();
      drag("n6", { x: HANDLE_X, y: rowMid(5) }, { x: HANDLE_X, y: 185 });
      layout.mockRestore();
      for (const name of ["收起全部", "展开一层", "收起一层", "展开全部"]) fireEvent.click(screen.getByRole("button", { name }));
      placeCaret(titleField("3"), 0);
      fireEvent.click(toolbarDelete());
      fireEvent.click(within(screen.getByRole("alertdialog", { name: "删除节点" })).getByRole("button", { name: "删除" }));
      fireEvent.change(screen.getByRole("searchbox", { name: "搜索标题和摘要" }), { target: { value: "墨点" } });

      await act(() => new Promise((resolve) => setTimeout(resolve, WRITE_DELAY * 3)));

      const writes = network.mock.calls.filter(([, init]) => (init?.method ?? "GET").toUpperCase() !== "GET");
      expect(writes).toEqual([]);
      expect(blockedWrites()).toEqual([]);
    } finally {
      uninstall();
    }
  });
});

describe("故事计划页 · 原型模式", () => {
  it("「故事线」那一格换成大纲：没有横向「当前层」；详情栏是大纲那一栏（那一框叫「摘要」，不再叫「节点正文」），改摘要大纲跟着变", () => {
    vi.stubEnv("VITE_OUTLINE_PROTO", "1");
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    expect(screen.queryByText("当前层")).toBeNull();
    expect(screen.getByRole("tree", { name: "故事线大纲" })).toBeInTheDocument();

    placeCaret(titleField("3"), 0);
    expect(screen.queryByRole("textbox", { name: "节点正文" })).toBeNull();
    const details = detailsSummary();
    expect(details).toHaveValue("还没写到。放在结案前夜之后。");
    fireEvent.change(details, { target: { value: "详情栏里改的摘要" } });
    expect(within(lineRegion()).getByText("详情栏里改的摘要")).toBeInTheDocument();
  });
});

/*
  jsdom 不排版：拖动要的位置在这里按 DOM 顺序摆出来。每一行 30 高（行身 28），左缘按层级缩进 26；每条线那一块的上下沿是它头一行和
  末一行；大纲（滚动区）铺满。种子在「全部」视图里从上到下：主线 1、1.1、1.1.1、2、2.1、3（第 0–5 行），北衙旧案 1、2（第 6–7 行）。
*/
const ROW = 30;
const TOP = 100;
const LEFT = 40;
/** 最外层那一行圆点的横坐标：左缘 + 三角那一格 16 + 圆点那一格的一半 9。 */
const HANDLE_X = LEFT + 25;
const rowMid = (index: number) => TOP + index * ROW + 14;

function stubLayout() {
  const box = (left: number, top: number, width: number, height: number) =>
    ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const rows = [...document.querySelectorAll("[data-outline-row]")];
    if (this.hasAttribute("data-outline-row")) {
      const depth = Number(this.closest('[role="treeitem"]')?.getAttribute("aria-level") ?? "1") - 1;
      return box(LEFT + depth * 26, TOP + rows.indexOf(this) * ROW, 500, 28);
    }
    if (this.hasAttribute("data-outline-body")) {
      const mine = rows.filter((row) => this.contains(row)).map((row) => rows.indexOf(row));
      if (mine.length === 0) return box(LEFT, TOP + rows.length * ROW + 40, 500, 30);
      return box(LEFT, TOP + Math.min(...mine) * ROW, 500, (Math.max(...mine) - Math.min(...mine)) * ROW + 28);
    }
    if (this.getAttribute("role") === "tree") return box(0, 0, 900, 2000);
    return box(0, 0, 0, 0);
  });
}

const handle = (id: string) => {
  const found = document.querySelector<HTMLElement>(`[data-drag-handle="${id}"]`);
  if (found === null) throw new Error(`没有 ${id} 的拖动手柄`);
  return found;
};

/** 按住 `id` 的圆点，挪到 `to`（不松手）。 */
function hold(id: string, from: { x: number; y: number }, to: { x: number; y: number }) {
  fireEvent.pointerDown(handle(id), { button: 0, clientX: from.x, clientY: from.y });
  fireEvent.pointerMove(window, { clientX: to.x, clientY: to.y });
}

/** 拖过去松手。 */
function drag(id: string, from: { x: number; y: number }, to: { x: number; y: number }) {
  hold(id, from, to);
  fireEvent.pointerUp(window, { clientX: to.x, clientY: to.y });
}

const dropLabel = () => document.querySelector("[data-drop-label]")?.textContent ?? null;
const toolbarDelete = () => within(screen.getByRole("toolbar", { name: "大纲编辑" })).getByRole("button", { name: "删除" });

describe("大纲 · 拖动（第二版）", () => {
  it("同级移动：「3」拖到 1 那一棵和 2 之间、不左右挪 → 排成第 2 个；插入线说「和……同级」", () => {
    openOutline();
    stubLayout();
    hold("n6", { x: HANDLE_X, y: rowMid(5) }, { x: HANDLE_X, y: 185 });
    expect(dropLabel()).toBe("和「沈砚入巡夜司」同级，排在它后面");
    fireEvent.pointerUp(window, { clientX: HANDLE_X, clientY: 185 });

    expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:当众揭穿", "3:青绫私信", "3.1:南市放火"]);
    expect(dropLabel()).toBeNull();
  });

  it("移动 + 缩进：同一个缝、往右两格 → 成 1.1.1 的同级", () => {
    openOutline();
    stubLayout();
    hold("n6", { x: HANDLE_X, y: rowMid(5) }, { x: HANDLE_X + 52, y: 185 });
    expect(dropLabel()).toBe("和「墨点是谁点的」同级，排在它后面");
    fireEvent.pointerUp(window, { clientX: HANDLE_X + 52, clientY: 185 });

    expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "1.1.2:当众揭穿", "2:青绫私信", "2.1:南市放火"]);
  });

  it("移动 + 提级：「2.1」拖到最下面、往左一格 → 成最外层最后一个", () => {
    openOutline();
    stubLayout();
    const x = HANDLE_X + 26;
    hold("n4", { x, y: rowMid(4) }, { x: x - 26, y: 275 });
    expect(dropLabel()).toBe("和「当众揭穿」同级，排在它后面");
    fireEvent.pointerUp(window, { clientX: x - 26, clientY: 275 });

    expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:青绫私信", "3:当众揭穿", "4:南市放火"]);
  });

  it("带着整棵子树走：「1」拖到最下面 → 1.1、1.1.1 跟着", () => {
    openOutline();
    stubLayout();
    drag("n1", { x: HANDLE_X, y: rowMid(0) }, { x: HANDLE_X, y: 275 });

    expect(titles()).toEqual(["1:青绫私信", "1.1:南市放火", "2:当众揭穿", "3:沈砚入巡夜司", "3.1:名册第三十七行", "3.1.1:墨点是谁点的"]);
  });

  it("「全部」视图里能跨线：北衙旧案的第一个拖进主线", () => {
    openOutline();
    stubLayout();
    hold("n5", { x: HANDLE_X, y: rowMid(6) }, { x: HANDLE_X, y: 185 });
    expect(dropLabel()).toBe("挪到「主线」，和「沈砚入巡夜司」同级，排在它后面");
    fireEvent.pointerUp(window, { clientX: HANDLE_X, clientY: 185 });

    expect(titles()).toContain("2:北衙抄档旧事");
    expect(titles("北衙旧案")).toEqual(["1:核心诡计 · 青绫辨伪"]);
  });

  it("Esc 取消：插入线收起，松手什么都不动", () => {
    openOutline();
    stubLayout();
    hold("n6", { x: HANDLE_X, y: rowMid(5) }, { x: HANDLE_X, y: 185 });
    expect(dropLabel()).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(dropLabel()).toBeNull();
    fireEvent.pointerUp(window, { clientX: HANDLE_X, clientY: 185 });

    expect(titles()).toEqual(ORIGINAL);
  });

  it("一次拖动一次撤回：⌘Z 回到拖之前", () => {
    openOutline();
    stubLayout();
    drag("n4", { x: HANDLE_X + 26, y: rowMid(4) }, { x: HANDLE_X, y: 275 });
    expect(titles()).not.toEqual(ORIGINAL);

    fireEvent.keyDown(document.body, { key: "z", metaKey: true });
    expect(titles()).toEqual(ORIGINAL);
  });

  /** 问的是「没起步」本身（插入线压根没出来），不只是结果没变：挪 2 像素就算起步了，也只会落回原处，结果一样。 */
  it("按下去没挪过起步那几像素：不算拖（不出插入线），只是选中", () => {
    openOutline();
    stubLayout();
    hold("n6", { x: HANDLE_X, y: rowMid(5) }, { x: HANDLE_X + 2, y: rowMid(5) + 1 });
    expect(dropLabel()).toBeNull();
    fireEvent.pointerUp(window, { clientX: HANDLE_X + 2, clientY: rowMid(5) + 1 });

    expect(titles()).toEqual(ORIGINAL);
    expect(screen.getByRole("textbox", { name: "节点标题" })).toHaveValue("当众揭穿");
  });
});

describe("大纲 · 四颗展开收起（第二版）", () => {
  const items = () => screen.queryAllByRole("treeitem").length;
  const button = (name: string) => screen.getByRole("button", { name });

  it("「全部」视图：收起全部只剩线名，展开一层一层一层摊开，收起一层一层一层收回", () => {
    openOutline();
    expect(items()).toBe(8);
    expect(button("展开一层")).toBeDisabled();

    fireEvent.click(button("收起全部"));
    expect(items()).toBe(0);
    expect(within(screen.getByRole("tree", { name: "故事线大纲" })).getByRole("heading", { name: "主线" })).toBeInTheDocument();
    expect(button("收起全部")).toBeDisabled();
    expect(button("收起一层")).toBeDisabled();

    fireEvent.click(button("展开一层"));
    expect(items()).toBe(5);
    fireEvent.click(button("展开一层"));
    expect(items()).toBe(7);
    fireEvent.click(button("展开一层"));
    expect(items()).toBe(8);
    expect(button("展开一层")).toBeDisabled();
    expect(button("展开全部")).toBeDisabled();

    fireEvent.click(button("收起一层"));
    expect(items()).toBe(7);
    fireEvent.click(button("收起一层"));
    expect(items()).toBe(5);
    fireEvent.click(button("收起一层"));
    expect(items()).toBe(0);

    fireEvent.click(button("展开全部"));
    expect(items()).toBe(8);
  });

  it("只看一条线：收起全部剩最外层（没有线那一层）", () => {
    openOutline();
    fireEvent.click(within(screen.getByRole("complementary", { name: "故事线" })).getByRole("button", { name: /^主线/ }));
    fireEvent.click(button("收起全部"));
    expect(titles()).toEqual(["1:沈砚入巡夜司", "2:青绫私信", "3:当众揭穿"]);
  });
});

describe("大纲 · 删除（第二版）", () => {
  const dialog = () => screen.queryByRole("alertdialog", { name: "删除节点" });

  it("非空节点先问：只说「连同 N 个子节点」，不提对应正文；取消不动，确认删掉连同子树，⌘Z 回来", () => {
    openOutline();
    placeCaret(titleField("2"), 0);
    fireEvent.click(toolbarDelete());

    expect(dialog()).toHaveTextContent("删除「青绫私信」，连同 1 个子节点？");
    expect(dialog()?.textContent).not.toMatch(/对应正文|时间/);
    fireEvent.click(within(dialog()!).getByRole("button", { name: "取消" }));
    expect(dialog()).toBeNull();
    expect(titles()).toEqual(ORIGINAL);

    fireEvent.click(toolbarDelete());
    fireEvent.click(within(dialog()!).getByRole("button", { name: "删除" }));
    expect(titles()).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:当众揭穿"]);

    fireEvent.keyDown(document.body, { key: "z", metaKey: true });
    expect(titles()).toEqual(ORIGINAL);
  });

  it("没有子节点的非空节点：问，不提「连同」", () => {
    openOutline();
    placeCaret(titleField("3"), 0);
    fireEvent.click(toolbarDelete());
    expect(dialog()).toHaveTextContent("删除「当众揭穿」？");
    expect(dialog()?.textContent).not.toContain("连同");
  });

  it("空节点不问，直接删", () => {
    openOutline();
    placeCaret(titleField("3"), 0);
    press(titleField("3"), "Enter");
    expect(titles()).toContain("4:");

    fireEvent.click(toolbarDelete());
    expect(dialog()).toBeNull();
    expect(titles()).toEqual(ORIGINAL);
  });

  it("详情栏那颗「删除」走同一套确认", () => {
    openOutline();
    placeCaret(titleField("2"), 0);
    fireEvent.click(within(screen.getByRole("complementary", { name: "节点详情" })).getByRole("button", { name: "删除" }));
    expect(dialog()).toHaveTextContent("删除「青绫私信」，连同 1 个子节点？");
  });
});
