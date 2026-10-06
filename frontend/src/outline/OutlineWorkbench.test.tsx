import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { WRITE_DELAY } from "../api/writeQueue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { OutlineWorkbench, type OutlineDetailsArgs } from "./OutlineWorkbench";
import { blockedWrites, clearBlockedWrites, installWriteGate } from "./protoGate";

/**
 * 大纲原型的键盘（作者 10-06 定的那几条）：回车新建同级、Tab / Shift+Tab 改层级、退格删空节点的条件、**输入法选字时的回车 / Tab
 * 不算**、⌘Z 撤回；以及详情栏改摘要、大纲那一行跟着变，和整套操作一个写请求都不发。
 *
 * 种子里主线：1 沈砚入巡夜司 > 1.1 名册第三十七行 > 1.1.1 墨点是谁点的；2 青绫私信 > 2.1 南市放火；3 当众揭穿。
 */

/** 详情栏换成一个最小的替身：只要「改摘要」那一格，问的是它和大纲是不是同一份。真详情栏那一条在最后一族里。 */
function DetailsStub({ node, edit }: OutlineDetailsArgs) {
  return (
    <textarea
      aria-label="详情摘要"
      value={node.body}
      onChange={(event) => edit.updateNode(node.id, { body: event.target.value })}
    />
  );
}

function openOutline() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <OutlineWorkbench renderDetails={(args) => <DetailsStub {...args} />} />
    </SessionProvider>,
  );
}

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
    expect(screen.getByRole("textbox", { name: "详情摘要" })).toHaveValue("大纲里写的");

    press(summary, "Escape");
    fireEvent.change(screen.getByRole("textbox", { name: "详情摘要" }), { target: { value: "详情栏里改的" } });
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
      fireEvent.change(screen.getByRole("textbox", { name: "详情摘要" }), { target: { value: "详情" } });
      press(titleField("1.1"), "z", { metaKey: true });
      fireEvent.click(screen.getByRole("button", { name: "缩进" }));
      fireEvent.click(screen.getByRole("button", { name: "提级" }));
      fireEvent.click(screen.getByRole("button", { name: "展开到第 1 层" }));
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
  it("「故事线」那一格换成大纲：没有横向「当前层」，详情栏是原来那一栏、改摘要大纲跟着变", () => {
    vi.stubEnv("VITE_OUTLINE_PROTO", "1");
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    expect(screen.queryByText("当前层")).toBeNull();
    expect(screen.getByRole("tree", { name: "故事线大纲" })).toBeInTheDocument();

    placeCaret(titleField("3"), 0);
    const details = screen.getByRole("textbox", { name: "节点正文" });
    expect(details).toHaveValue("还没写到。放在结案前夜之后。");
    fireEvent.change(details, { target: { value: "详情栏里改的摘要" } });
    expect(within(lineRegion()).getByText("详情栏里改的摘要")).toBeInTheDocument();
  });
});
