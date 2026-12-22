import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLIPBOARD_EMPTY,
  CLIPBOARD_READ_DENIED,
  COPY_CHAPTER_LABEL,
  COPY_SELECTION_LABEL,
} from "./ManuscriptToolbar";
import { work } from "./fixture";
import { SessionProvider } from "./session";
import { VariantA } from "./variants/VariantA";
import { selectManuscriptRange } from "./test-setup";

/**
 * 正文上头那条编辑按钮条，接到真正的创作页上。
 *
 * 这个文件问的是**接线**：七颗按钮（~~八颗~~：10-28 加了「复制本章全文」，10-29 两颗复制合成一颗）各自作用在什么上、什么时候按不动、按不动的那几颗
 * 为什么按不动。撤销那摞快照自己的算术在 `draftHistory.test.ts`，查找那一条的行为在
 * `findReplace.test.tsx`，这里不重复。
 *
 * 剪贴板那两颗是这条按钮条上唯一**真的会失败**的：`navigator.clipboard` 在 jsdom 里
 * 根本不存在，在浏览器里也可能被拒。所以这里几种情况各钉一条——**失败必须在屏幕上
 * 说出来**（粘贴在这一条下面说一句；复制在按钮上换成 ✕「复制失败」，同各处那一颗）。静默失败最贵：作者以为粘上了，接着往下写。
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** 记账用不上，这里只要请求别炸。历史版本那一路要一份空名单。 */
function stub() {
  let revision = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.endsWith("/history")) return json(200, []);
      revision += 1;
      return json(200, { revision });
    }),
  );
}

/**
 * **补上 jsdom 缺的那点几何。**
 *
 * jsdom 的 `Range` 没有 `getClientRects`，`syncSelection` 一进去就抛——不补的话光标
 * 压根报不出来，「没有光标时粘贴按不动」会因为「这条路根本不通」而绿，不是因为守住
 * 了什么（`docs/spec/guides/can-this-check-fail.md`）。所以下面每一条用到光标的
 * 都带一步正向对照：先看见那颗按钮**活过来**，再问它别的。
 */
const rangeProto = Range.prototype as unknown as {
  getClientRects?: () => DOMRect[];
  getBoundingClientRect?: () => DOMRect;
};
let heldRects: (() => DOMRect[]) | undefined;
let heldBox: (() => DOMRect) | undefined;

/** `navigator.clipboard` 是装上去的，跑完必须还原：它是全局的。 */
const navigatorTarget = navigator as unknown as Record<string, unknown>;
let hadClipboard = false;
let heldClipboard: unknown;

function setClipboard(board: Record<string, unknown> | null) {
  if (board === null) {
    delete navigatorTarget["clipboard"];
    return;
  }
  Object.defineProperty(navigator, "clipboard", {
    value: board,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  heldRects = rangeProto.getClientRects;
  heldBox = rangeProto.getBoundingClientRect;
  rangeProto.getClientRects = () => [];
  rangeProto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 18);

  hadClipboard = Object.prototype.hasOwnProperty.call(
    navigatorTarget,
    "clipboard",
  );
  heldClipboard = navigatorTarget["clipboard"];
  // 默认就是「这台浏览器没有剪贴板」——真实里也常常是这样。要用的那几条自己装。
  setClipboard(null);
});

afterEach(() => {
  rangeProto.getClientRects = heldRects;
  rangeProto.getBoundingClientRect = heldBox;
  if (hadClipboard) {
    Object.defineProperty(navigator, "clipboard", {
      value: heldClipboard,
      configurable: true,
      writable: true,
    });
  } else {
    delete navigatorTarget["clipboard"];
  }
  vi.unstubAllGlobals();
});

function openWriteSurface() {
  stub();
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名「青绫纸」不在一颗按钮里");
  fireEvent.click(row);
}

const toolbar = () => screen.getByRole("toolbar", { name: "正文编辑" });
/*
 * 按**可及名字**取按钮，不是按看得见的字。七颗按钮 2026-09-09 全改成了图标，`Glyph`
 * 是 `aria-hidden` 的，屏幕上再没有可读的字；`getByRole(…, { name })` 算的正是
 * `aria-label`，所以这个找法跨过那一次改动没变——而这正是要它做的事：测试盯的是
 * 「这颗按钮叫什么」，不是「这颗按钮上印着什么」。
 */
const key = (name: string) =>
  within(toolbar()).getByRole("button", { name }) as HTMLButtonElement;
const editorBox = () => screen.getByRole("textbox", { name: "章节正文" });

/** 把光标放在正文第 `offset` 个字前面，并让界面知道。 */
function placeCaret(editor: HTMLElement, offset: number) {
  const range = selectManuscriptRange(editor, offset, offset);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  fireEvent.keyUp(editor);
}

/** 选中 `[from, to)` 这一段，并让界面知道。 */
function selectRange(editor: HTMLElement, from: number, to: number) {
  const range = selectManuscriptRange(editor, from, to);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  fireEvent.mouseUp(editor);
}

describe("正文按钮条 · 摆在哪、有哪几颗", () => {
  it("在正文上头，该有的按钮都在，且一颗改字样子的都没有", () => {
    openWriteSurface();

    /*
     * 读 `aria-label` 不读 `textContent`：图标化之后 `textContent` 是一串记号，
     * 断言那几个记号等于把这道闸门变成「图标别改」——那不是要钉的东西。要钉的是
     * **十颗、就这十件事、按这个顺序**（~~九颗~~：11-19 加了「固定标题栏」，单子 order-1119-layout-text C；~~八颗~~：10-28 加了「复制本章全文」，10-29 两颗复制合成一颗、和粘贴一起挪到「字」后面；~~七颗~~：11-10 加了
     * 「从光标处拆成两章」，EXP-BATCH10 单 29；~~八颗~~：11-12 作者重做拆合，那一颗改叫「拆分章节」、旁边加「合并章节」）。名字一个不改：
     * 少一颗、多一颗、换个次序，这一条都要红。刚打开一章没选区，复制那一颗叫「复制本章全文」。
     */
    const names = within(toolbar())
      .getAllByRole("button")
      .map((node) => node.getAttribute("aria-label"));
    expect(names).toEqual([
      "撤销",
      "重做",
      "章内查找",
      // 2026-09-20 加的（作者：「可以在一些工具栏添加一些排版设置」）。它**改的是怎么
      // 画，不是正文里的字**——和上面那句「一颗改字样子的都没有」不冲突：加粗斜体会往
      // 正文里写样式，排版只改这块屏幕怎么显示，取出来的字一个不变（判据在
      // `appearance.test.tsx`）。
      "排版设置",
      // 作者 10-29：「合并成一个吧，但是复制和粘贴位置改到最后，icon也用新的。没有选中的时候，默认复制全部。」（~~「复制」「复制本章全文」两颗挨着查找~~）
      COPY_CHAPTER_LABEL,
      "粘贴",
      // 作者 11-10「允许作者自己合拆章」（EXP-BATCH10 单 29）：对这一章做一件事，摆在剪贴板那一段后面、历史版本前面。它不改字的样子（拆的是章）。
      // 作者 11-12 重做：拆章那一颗在原来那一格（~~「从光标处拆成两章」~~），旁边加合并那一颗（~~章树每一行「和下一章合并」~~）。
      "拆分章节",
      "合并章节",
      // 作者 11-19「添加pin固定钉按钮在历史按钮旁边」（单子 order-1119-layout-text C）：钉住正文抬头，不改字的样子（改的是抬头收不收）。
      "固定标题栏",
      "本章历史",
    ]);

    /*
     * 作者原话：「当然本正文区域仍然不是富文本」。摆一颗加粗上去就是承诺一件这块
     * 正文做不到的事——点下去只能什么都不发生。
     *
     * 查的是 `aria-label` 和 `title`，不是 `queryByText`：按钮上现在没有字，
     * `queryByText("加粗")` 从此永远返回 `null`，那是一道永远绿的假闸门。真加一颗
     * 加粗按钮上去，它带的名字和悬停提示会写着「加粗」——查那两处才拦得住。
     */
    const labels = within(toolbar())
      .getAllByRole("button")
      .flatMap((node) => [
        node.getAttribute("aria-label") ?? "",
        node.getAttribute("title") ?? "",
      ]);
    /*
     * ~~「字号」从前也在这张单子上~~——2026-09-20 它从单子上挪走了，理由要写清楚，
     * 不然下一个人会以为这道闸门被偷偷放宽了：
     *
     * 这张单子拦的是**会往正文里写东西的按钮**。加粗、斜体、下划线、居中、对齐，
     * 除了「给选中的这一段做标记」之外没有第二种意思——真做出来，正文那串字就不再是
     * 纯文本。「排版设置」里那个字号不是那一类：它管的是**整块正文怎么画**，改完
     * `innerText` / `textContent` / `Range#toString()` 一个字符都不差（判据在
     * `appearance.test.tsx` 那几条「取出来的字一个不变」，以及 e2e
     * `manuscript-roundtrip.spec.ts` 把五样设置各开一遍再取一次字）。
     *
     * 换句话说：单子还是那张单子，只是把判据换到了更靠谱的地方——「有没有这几个字」
     * 只是筛子，「取出来的字变没变」才是闸门。
     */
    for (const forbidden of ["加粗", "斜体", "下划线", "居中", "对齐"]) {
      expect(labels.filter((label) => label.includes(forbidden))).toEqual([]);
    }
  });
});

describe("正文按钮条 · 撤销 / 重做", () => {
  it("刚打开一章时两颗都按不动，改一次之后撤得回去", () => {
    openWriteSurface();
    expect(key("撤销")).toBeDisabled();
    expect(key("重做")).toBeDisabled();

    const editor = editorBox();
    const before = editor.textContent ?? "";
    editor.textContent = `${before}\n\n落款那一行还没写。`;
    fireEvent.input(editor);

    expect(key("撤销")).not.toBeDisabled();
    fireEvent.click(key("撤销"));

    expect(editorBox().textContent).toBe(before);
    expect(key("重做")).not.toBeDisabled();

    fireEvent.click(key("重做"));
    expect(editorBox().textContent).toContain("落款那一行还没写。");
  });

  it("两颗的图标是画的那一对（`data-icon`），不是字符 ↶ ↷；名字、悬停提示照旧", () => {
    openWriteSurface();
    for (const [name, icon, title] of [
      // 键照这台电脑印（FINDWRITE 第 6 节）：jsdom 的 `navigator.platform` 是空串，当 Ctrl 那一边。
      ["撤销", "undo", "撤销（Ctrl+Z）"],
      ["重做", "redo", "重做（Ctrl+Shift+Z）"],
    ] as const) {
      expect(key(name).querySelector(`svg[data-icon="${icon}"]`), `${name}那一颗不是画的`).not.toBeNull();
      expect(key(name).textContent).not.toMatch(/[↶↷]/);
      expect(key(name)).toHaveAttribute("title", title);
    }
  });

  it("⌘Z / ⇧⌘Z 走的是同一摞快照", () => {
    openWriteSurface();
    const editor = editorBox();
    const before = editor.textContent ?? "";
    editor.textContent = `${before}\n\n他把灯吹了。`;
    fireEvent.input(editor);

    /*
     * 这条键必须拦下来。浏览器给 contentEditable 自带的那份撤销记的是「谁在这个
     * DOM 上敲过什么」，它没见过换章、查找替换、采纳提议这几次整段替换——不拦的话
     * 作者按 ⌘Z 撤出来的是一段从来没存在过的东西。
     */
    fireEvent.keyDown(editorBox(), { key: "z", metaKey: true });
    expect(editorBox().textContent).toBe(before);

    fireEvent.keyDown(editorBox(), { key: "z", metaKey: true, shiftKey: true });
    expect(editorBox().textContent).toContain("他把灯吹了。");
  });
});

/*
 * ~~「没选区就按不动，选中一段之后活过来」「浏览器不让写的时候，当场说一句人话」（`CLIPBOARD_WRITE_DENIED`）~~：作者 10-29 两颗复制合成一颗——一直点得动，
 * 没选复制全文；写不进去按钮上换成 ✕「复制失败」，同各处那一颗（单子 order-fe-copy-everywhere-fix2）。
 */
describe("正文按钮条 · 复制（一颗：选着一段复制那一段，没选复制全文）", () => {
  /** 名字「复制」开头的那几颗：只该有一颗。 */
  const copyKeys = () =>
    within(toolbar())
      .getAllByRole("button")
      .filter((node) => (node.getAttribute("aria-label") ?? "").startsWith("复制"));

  /** 那一颗，按记号认（点过以后名字换成「已复制」，按名字认不出它）。 */
  const copyKey = () => toolbar().querySelector("[data-copy-button]");

  /** 装一个记下写进去什么的剪贴板。 */
  const writable = () => {
    const writeText = vi.fn(async () => undefined);
    setClipboard({ writeText });
    return writeText;
  };

  it("只有一颗，是各处那一颗（`CopyButton`，两个叠着的方块）；没选区也按得动、叫「复制本章全文」，选中一段换成「复制选中的字（⌘C）」", () => {
    openWriteSurface();
    expect(copyKeys()).toHaveLength(1);
    const [copy] = copyKeys();
    expect(copy).toBe(copyKey());
    expect(copy.querySelector('svg[data-icon="copy"]')).not.toBeNull();
    expect(copy).not.toBeDisabled();
    expect(copy).toHaveAccessibleName(COPY_CHAPTER_LABEL);
    expect(copy).toHaveAttribute("title", COPY_CHAPTER_LABEL);

    selectRange(editorBox(), 0, 4);
    expect(copyKeys()).toHaveLength(1);
    expect(copyKeys()[0]).toHaveAccessibleName(COPY_SELECTION_LABEL);
    expect(copyKeys()[0]).toHaveAttribute("title", COPY_SELECTION_LABEL);
    expect(copyKeys()[0]).not.toBeDisabled();
  });

  it("选中一段：写进剪贴板的就是选中的那几个字，按钮换成 ✓「已复制」", async () => {
    openWriteSurface();
    const editor = editorBox();
    const wanted = (editor.textContent ?? "").slice(0, 4);
    selectRange(editor, 0, 4);
    const writeText = writable();

    fireEvent.click(key(COPY_SELECTION_LABEL));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledWith(wanted);
    await waitFor(() => expect(copyKey()).toHaveAttribute("data-copy-state", "copied"));
    expect(copyKey()).toHaveAccessibleName("已复制");
    // 顺手的：没出错就不该冒出那句提示。
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("没选：写进剪贴板的是这一章此刻编辑器里的全文，含刚打的还没存下去的字", async () => {
    openWriteSurface();
    const editor = editorBox();
    const typed = `${editor.textContent ?? ""}\n\n他把灯吹了。`;
    editor.textContent = typed;
    fireEvent.input(editor);
    const writeText = writable();

    fireEvent.click(key(COPY_CHAPTER_LABEL));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledWith(typed);
  });

  /*
   * 点按钮那一下正文失焦，原生选区可能已经不在正文里了（先点过协作栏的框：浏览器把选区搬进那个框）。这时正文那层浮层还画着选中的那一段、名字还是「复制选中
   * 的字」，复制的就得是那一段——用会话上记着的那一份，不在点的那一刻去读原生选区（读到的是空，就成了复制全文）。
   */
  it("选中一段以后焦点、原生选区搬到了别处的框里，再点：复制的照旧是选着的那一段", async () => {
    openWriteSurface();
    const editor = editorBox();
    const wanted = (editor.textContent ?? "").slice(2, 7);
    selectRange(editor, 2, 7);
    const elsewhere = document.createElement("textarea");
    elsewhere.value = "协作栏里打的字";
    document.body.appendChild(elsewhere);
    try {
      elsewhere.focus();
      fireEvent.blur(editor);
      window.getSelection()?.removeAllRanges();
      elsewhere.select();
      expect(window.getSelection()?.toString() ?? "").not.toContain(wanted);
      const writeText = writable();

      fireEvent.click(key(COPY_SELECTION_LABEL));
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText).toHaveBeenCalledWith(wanted);
    } finally {
      elsewhere.remove();
    }
  });

  it("浏览器不让写（`writeText` 被拒、也没有 `execCommand`）：按钮上换成 ✕「复制失败」，同各处那一颗；这一条下面不冒那句提示", async () => {
    openWriteSurface();
    selectRange(editorBox(), 0, 4);
    setClipboard({
      writeText: vi.fn(async () => {
        throw new Error("NotAllowedError");
      }),
    });

    fireEvent.click(key(COPY_SELECTION_LABEL));
    await waitFor(() => expect(copyKey()).toHaveAttribute("data-copy-state", "failed"));
    expect(copyKey()).toHaveAccessibleName("复制失败");
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("正文按钮条 · 粘贴", () => {
  it("图标是画的剪贴板（`data-icon=\"paste\"`），不是字符 ⧈；和复制那一颗同一套（同一个 16×16 框、线宽 1.5）；悬停「粘贴（⌘V）」照旧", () => {
    openWriteSurface();
    const icon = key("粘贴").querySelector('svg[data-icon="paste"]');
    expect(icon, "粘贴那一颗不是画的").not.toBeNull();
    expect(key("粘贴").textContent).not.toMatch(/[⧈⧉]/);
    expect(key("粘贴")).toHaveAttribute("title", "粘贴（Ctrl+V）");
    const copyIcon = key(COPY_CHAPTER_LABEL).querySelector("svg");
    for (const attribute of ["viewBox", "stroke-width", "stroke-linecap", "stroke-linejoin", "fill", "class"]) {
      expect(icon?.getAttribute(attribute), attribute).toBe(copyIcon?.getAttribute(attribute));
    }
  });

  it("没有光标就按不动", () => {
    openWriteSurface();
    expect(key("粘贴")).toBeDisabled();

    // 正向对照：光标一落下这颗就活了——上面那条绿不是因为这条路不通。
    placeCaret(editorBox(), 3);
    expect(key("粘贴")).not.toBeDisabled();
  });

  it("读到什么就插在光标处，不是整段追加到章末", async () => {
    openWriteSurface();
    const editor = editorBox();
    const before = editor.textContent ?? "";
    placeCaret(editor, 3);
    setClipboard({ readText: vi.fn(async () => "（插进来的）") });

    fireEvent.click(key("粘贴"));
    await waitFor(() =>
      expect(editorBox().textContent).toBe(
        `${before.slice(0, 3)}（插进来的）${before.slice(3)}`,
      ),
    );
  });

  /**
   * **这一条是这个文件存在的主要理由。** `navigator.clipboard.readText()` 要权限，
   * 被拒、没有这个 API、不在安全上下文——三种都是常态。派工单原话：「失败时必须
   * 当面说人话……不许静默失败」。
   */
  it("整个没有剪贴板 API 时，屏幕上出现那句话，而不是什么都不发生", async () => {
    openWriteSurface();
    placeCaret(editorBox(), 3);
    const before = editorBox().textContent;

    fireEvent.click(key("粘贴"));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        CLIPBOARD_READ_DENIED,
      ),
    );
    expect(CLIPBOARD_READ_DENIED).toContain("Ctrl+V");
    expect(CLIPBOARD_READ_DENIED).not.toContain("⌘");
    // 而且正文一个字都没动——没有半路插进去一个 "undefined"。
    expect(editorBox().textContent).toBe(before);
  });

  it("被浏览器拒了也一样要说出来", async () => {
    openWriteSurface();
    placeCaret(editorBox(), 3);
    setClipboard({
      readText: vi.fn(async () => {
        throw new Error("NotAllowedError: Read permission denied.");
      }),
    });

    fireEvent.click(key("粘贴"));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        CLIPBOARD_READ_DENIED,
      ),
    );
  });

  it("剪贴板是空的，也照直说，不是假装粘了", async () => {
    openWriteSurface();
    placeCaret(editorBox(), 3);
    const before = editorBox().textContent;
    setClipboard({ readText: vi.fn(async () => "") });

    fireEvent.click(key("粘贴"));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(CLIPBOARD_EMPTY),
    );
    expect(editorBox().textContent).toBe(before);
  });
});

describe("正文按钮条 · 查找 / ✦ / 历史版本", () => {
  it("查找这颗是开关，开的是同一条查找替换栏", () => {
    openWriteSurface();
    expect(key("章内查找")).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(key("章内查找"));
    expect(screen.getByLabelText("替换为")).toBeTruthy();
    expect(key("章内查找")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(key("章内查找"));
    expect(screen.queryByLabelText("替换为")).toBeNull();
  });

  /*
   * ~~「AI 辅助 ✦ 把光标放进底栏那个输入框」~~——**2026-09-19 作者把这颗按钮删了**
   * （「工具栏上AI辅助按钮删除」）。它底下那条 focus 通道没有第二个调用方，一并清掉。
   *
   * 留一条反面的：**这颗按钮不许再回来**。上面那条「按钮条上有哪几颗」逐个列名，加回来
   * 会红在那一条；这一条单管「按名字找不到它」，报文更直白。
   */
  it("工具条上没有「AI 辅助 ✦」——2026-09-19 删了", () => {
    openWriteSurface();
    expect(screen.queryByRole("button", { name: "AI 辅助 ✦" })).toBeNull();
  });

  /*
    ~~查看历史版本 开的是作品级那一个面板~~——作者 11-15：「正文按钮上的▤：改成历史时间的icon，点击变成打开本章的历史，应该切换到历史按钮的界面里」。
    换到历史页（图标栏亮「历史」）、单项、选中这一章；不弹框。
  */
  it("本章历史：换到历史页（图标栏亮「历史」）、单项、选中这一章；钟形图标，不弹框", async () => {
    openWriteSurface();
    expect(key("本章历史").querySelector("[data-icon='rail-history']")).not.toBeNull();
    fireEvent.click(key("本章历史"));

    await waitFor(() => expect(screen.getByRole("navigation", { name: "页面" }).querySelector("[data-rail-item='history']")).toHaveAttribute("aria-current", "page"));
    expect(screen.getByRole("tab", { name: "单项" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(document.querySelector("[data-history-item='chapter:c3']")).toHaveAttribute("aria-selected", "true"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
