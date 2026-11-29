import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applySwapSnapshot,
  captureFocusSnapshot,
  captureScrollerAnchor,
  captureSwapSnapshot,
  isSwapScrollAdjustment,
  measureRangeTop,
  restoreFocusSnapshot,
  restoreSwapAnchor,
} from "./swapAnchor";

function rect(top: number, height: number, left = 0, width = 400): DOMRect {
  return {
    top,
    bottom: top + height,
    left,
    right: left + width,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function makeScroller(options: { scrollTop: number; scrollHeight: number; clientHeight: number; rectTop?: number }): HTMLDivElement {
  const scroller = document.createElement("div");
  scroller.dataset.pageScroll = "test:scroller";
  scroller.style.overflowY = "auto";
  let scrollTop = options.scrollTop;
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (next: number) => {
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scrollTop = Math.max(0, Math.min(max, next));
    },
  });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, writable: true, value: options.scrollHeight });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, writable: true, value: options.clientHeight });
  scroller.getBoundingClientRect = () => rect(options.rectTop ?? 100, options.clientHeight);
  return scroller;
}

describe("swapAnchor · 重排焦点与阅读位置保持", () => {
  const originalGetClientRects = Range.prototype.getClientRects;
  const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    Range.prototype.getClientRects = originalGetClientRects;
    Range.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("优先 1（光标与选区锚点）：contentEditable 重排后根据原视觉偏移修正 scrollTop 并保留选区与焦点", () => {
    const root = document.createElement("div");
    const group = document.createElement("div");
    group.dataset.tabGroup = "left";
    const scroller = makeScroller({ scrollTop: 500, scrollHeight: 4000, clientHeight: 600, rectTop: 100 });
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    editor.tabIndex = 0;
    const text = document.createTextNode("第一段内容\n第二段目标文字在这里\n第三段内容");
    editor.appendChild(text);
    scroller.appendChild(editor);
    group.appendChild(scroller);
    root.appendChild(group);
    document.body.appendChild(root);

    // 聚焦编辑区并选中「目标文字」（偏移 8..12）。
    editor.focus();
    const selRange = document.createRange();
    selRange.setStart(text, 8);
    selRange.setEnd(text, 12);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(selRange);

    // 模拟重排前：目标选区内容纵坐标在 760，减去 scrollTop 500 = 相对视口 260（相对 scroller 顶部 160）。
    let contentY = 760;
    const measure = () => rect(100 + contentY - scroller.scrollTop, 28);
    Range.prototype.getClientRects = () => [measure()] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => measure();

    const preFocus = captureFocusSnapshot(root);
    // 模拟鼠标点互换钮把焦点偷走。
    editor.blur();
    const snapshot = captureSwapSnapshot(root, preFocus, false);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.anchors).toHaveLength(1);
    expect(snapshot!.anchors[0].kind).toBe("range");

    // 模拟变窄折行后：目标文字内容纵坐标下移到 1140（+380px）。
    contentY = 1140;
    const cancel = applySwapSnapshot(snapshot!, { settleFrames: 0 });
    cancel();

    // 原本 scrollTop=500，下移 380px → 应调到 880，视觉偏移保持 160。
    expect(scroller.scrollTop).toBe(880);
    expect(document.activeElement).toBe(editor);
    const nowSel = window.getSelection()!;
    expect(nowSel.rangeCount).toBe(1);
    expect(nowSel.getRangeAt(0).startOffset).toBe(8);
    expect(nowSel.getRangeAt(0).endOffset).toBe(12);
  });

  it("零矩形兜底（空行 / 折叠光标）：getBoundingClientRect 返回全 0 时，依次从相邻字符或块元素量出真实纵坐标", () => {
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    editor.tabIndex = 0;
    const text = document.createTextNode("第一行\n\n第三行");
    editor.appendChild(text);
    document.body.appendChild(editor);
    editor.getBoundingClientRect = () => rect(200, 300);

    // 折叠光标落在两个 `\n` 之间（偏移 4）。
    const collapsed = document.createRange();
    collapsed.setStart(text, 4);
    collapsed.collapse(true);

    // 模拟浏览器对折叠 range 返回全 0，但对相邻非零字符 span 返回有效矩形。
    Range.prototype.getClientRects = function (this: Range) {
      if (this.collapsed) return [] as unknown as DOMRectList;
      if (this.startOffset === 4 && this.endOffset === 5) return [rect(340, 24)] as unknown as DOMRectList;
      return [] as unknown as DOMRectList;
    };
    Range.prototype.getBoundingClientRect = function (this: Range) {
      if (this.collapsed) return rect(0, 0, 0, 0);
      if (this.startOffset === 4 && this.endOffset === 5) return rect(340, 24);
      return rect(0, 0, 0, 0);
    };

    expect(measureRangeTop(collapsed)).toBe(340);

    // 即使单字符也全 0（例如空块内仅 `<br>`），兜底到子元素或块祖先矩形。
    const emptyBlock = document.createElement("p");
    const br = document.createElement("br");
    emptyBlock.appendChild(br);
    document.body.appendChild(emptyBlock);
    br.getBoundingClientRect = () => rect(410, 22);
    const onBr = document.createRange();
    onBr.setStart(emptyBlock, 0);
    onBr.collapse(true);
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => rect(0, 0, 0, 0);

    expect(measureRangeTop(onBr)).toBe(410);
  });

  it("优先 1（聚焦 textarea）：保留选区起止、内部滚动比例与外层滚动容器中的位置", () => {
    const root = document.createElement("div");
    const group = document.createElement("div");
    group.dataset.tabGroup = "left";
    const scroller = makeScroller({ scrollTop: 300, scrollHeight: 2000, clientHeight: 500, rectTop: 80 });
    const textarea = document.createElement("textarea");
    textarea.value = "甲乙丙丁戊己庚辛壬癸".repeat(20);
    let innerTop = 100;
    Object.defineProperty(textarea, "scrollTop", {
      configurable: true,
      get: () => innerTop,
      set: (v: number) => {
        innerTop = v;
      },
    });
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, writable: true, value: 400 });
    Object.defineProperty(textarea, "clientHeight", { configurable: true, writable: true, value: 200 });
    let boxContentY = 460;
    textarea.getBoundingClientRect = () => rect(80 + boxContentY - scroller.scrollTop, 200);
    scroller.appendChild(textarea);
    group.appendChild(scroller);
    root.appendChild(group);
    document.body.appendChild(root);

    textarea.focus();
    textarea.setSelectionRange(15, 22);
    const snap = captureSwapSnapshot(root, null, false)!;
    expect(snap.anchors[0].kind).toBe("input");

    // 模拟互换后变窄：textarea 整体下移 +240px，且内部总高拉长到 600（可滚 400px，原比例 0.5 → 应滚到 200）。
    boxContentY = 700;
    (textarea as unknown as { scrollHeight: number }).scrollHeight = 600;
    textarea.blur();
    applySwapSnapshot(snap, { settleFrames: 0 })();

    expect(scroller.scrollTop).toBe(540);
    expect(textarea.scrollTop).toBe(200);
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(15);
    expect(textarea.selectionEnd).toBe(22);
  });

  it("优先 2（贴底对话保持贴底；无焦点时定位阅读线处的段落或回合块）", () => {
    // 1. 贴底对话：scrollHeight 变化后依然贴底。
    const collab = makeScroller({ scrollTop: 998, scrollHeight: 1500, clientHeight: 500, rectTop: 80 });
    collab.dataset.collabScroll = "live";
    document.body.appendChild(collab);
    const bottomAnchor = captureScrollerAnchor(collab, null);
    expect(bottomAnchor?.kind).toBe("bottom");

    // 变宽后对话变矮到 1100 → 贴底为 600；再变窄长高到 1900 → 贴底为 1400。
    (collab as unknown as { scrollHeight: number }).scrollHeight = 1100;
    restoreSwapAnchor(bottomAnchor!);
    expect(collab.scrollTop).toBe(600);
    (collab as unknown as { scrollHeight: number }).scrollHeight = 1900;
    restoreSwapAnchor(bottomAnchor!);
    expect(collab.scrollTop).toBe(1400);

    // 2. 非贴底协作回合：捕获视口顶部可见的 article[data-round-index] 并保持其视觉偏移。
    const roundsScroller = makeScroller({ scrollTop: 400, scrollHeight: 2400, clientHeight: 500, rectTop: 100 });
    const round0 = document.createElement("article");
    round0.dataset.roundIndex = "0";
    round0.getBoundingClientRect = () => rect(100 + 50 - roundsScroller.scrollTop, 160);
    const round1 = document.createElement("article");
    round1.dataset.roundIndex = "1";
    let round1Y = 440;
    round1.getBoundingClientRect = () => rect(100 + round1Y - roundsScroller.scrollTop, 160);
    roundsScroller.append(round0, round1);
    document.body.appendChild(roundsScroller);

    const blockAnchor = captureScrollerAnchor(roundsScroller, null);
    expect(blockAnchor?.kind).toBe("element");
    if (blockAnchor?.kind === "element") expect(blockAnchor.element).toBe(round1);

    // 换入宽栏后 round1 内容纵坐标上移到 300（-140px）→ scrollTop 应调到 260。
    round1Y = 300;
    restoreSwapAnchor(blockAnchor!);
    expect(roundsScroller.scrollTop).toBe(260);
  });

  it("优先 2（无焦点正文）：通过二分查找定位阅读线处文本偏移，重排后拉回同一行", () => {
    const scroller = makeScroller({ scrollTop: 600, scrollHeight: 4000, clientHeight: 500, rectTop: 100 });
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    editor.tabIndex = 0;
    const nodes = Array.from({ length: 10 }, (_, idx) => {
      const t = document.createTextNode(`第${idx + 1}段：这是一段用于重排锚定测试的较长段落。`);
      editor.appendChild(t);
      return t;
    });
    scroller.appendChild(editor);
    document.body.appendChild(scroller);

    // 每个段落节点重排前占 150px（第 5 段在 y=600..750，正好位于 scrollTop=600 下的阅读线）。
    let paraHeight = 150;
    const rectForRange = (r: Range) => {
      const idx = nodes.indexOf(r.startContainer as Text);
      if (idx < 0) return rect(0, 0, 0, 0);
      const charFrac = r.collapsed ? 0 : r.startOffset / Math.max(1, (r.startContainer.textContent ?? "").length);
      const top = 100 + idx * paraHeight + charFrac * (paraHeight - 24) - scroller.scrollTop;
      const height = r.endOffset - r.startOffset === 1 ? 24 : paraHeight;
      return rect(top, height);
    };
    Range.prototype.getClientRects = function (this: Range) {
      const one = rectForRange(this);
      return (one.height > 0 ? [one] : []) as unknown as DOMRectList;
    };
    Range.prototype.getBoundingClientRect = function (this: Range) {
      return rectForRange(this);
    };

    const anchor = captureScrollerAnchor(scroller, null);
    expect(anchor?.kind).toBe("range");
    if (anchor?.kind === "range") {
      expect(anchor.range.startContainer).toBe(nodes[4]);
    }

    // 变窄后每段拉高到 240px：第 5 段原本在 600，现在在 960（+360px）→ scrollTop 应随之调高约 +360px。
    paraHeight = 240;
    restoreSwapAnchor(anchor!);
    expect(scroller.scrollTop).toBeGreaterThan(920);
    expect(scroller.scrollTop).toBeLessThan(1020);
  });

  it("centerSqueeze 模糊禁用与键盘互换行为：被挤压时不强抢焦点，键盘互换保留按钮焦点", () => {
    const squeezedBox = document.createElement("div");
    squeezedBox.setAttribute("data-squeezed", "");
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    editor.tabIndex = 0;
    squeezedBox.appendChild(editor);
    document.body.appendChild(squeezedBox);

    expect(restoreFocusSnapshot({ kind: "element", element: editor })).toBe(false);
    expect(document.activeElement).not.toBe(editor);

    // 键盘点互换按钮（keepButtonFocus = true）：不夺走按钮焦点。
    const swapBtn = document.createElement("button");
    document.body.appendChild(swapBtn);
    swapBtn.focus();
    const root = document.createElement("div");
    const scroller = makeScroller({ scrollTop: 0, scrollHeight: 1200, clientHeight: 500, rectTop: 0 });
    root.appendChild(scroller);
    document.body.appendChild(root);

    const snap = captureSwapSnapshot(root, { kind: "element", element: editor }, true)!;
    expect(snap.keepButtonFocus).toBe(true);
    expect(snap.focus).toBeNull();
    applySwapSnapshot(snap, { settleFrames: 0 })();
    expect(document.activeElement).toBe(swapBtn);
  });

  it("rAF 二次重排微调与用户滚轮立即中断：不跟用户抢滚动条", () => {
    const scroller = makeScroller({ scrollTop: 400, scrollHeight: 3000, clientHeight: 500, rectTop: 100 });
    const block = document.createElement("article");
    block.dataset.roundIndex = "2";
    let blockY = 460;
    block.getBoundingClientRect = () => rect(100 + blockY - scroller.scrollTop, 120);
    scroller.appendChild(block);
    document.body.appendChild(scroller);

    const anchor = captureScrollerAnchor(scroller, null)!;
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    // 模拟首帧重排到 620，第二帧因抬头折行再下移到 670。
    blockY = 620;
    const cancel = applySwapSnapshot({ focus: null, keepButtonFocus: false, anchors: [anchor] }, { settleFrames: 3, settleMs: 500 });
    expect(scroller.scrollTop).toBe(560);
    expect(frames).toHaveLength(1);

    // 跑第 1 帧 rAF：吸收二次重排（+50px → 610）；即便重排/scroll-anchoring 自行改动 scrollTop，微调期内仍识别为互换补偿。
    blockY = 670;
    frames.shift()!(16);
    expect(scroller.scrollTop).toBe(610);
    scroller.scrollTop = 550;
    expect(isSwapScrollAdjustment(scroller)).toBe(true);
    expect(frames).toHaveLength(1);

    // 用户触发滚轮并滚到 900：微调立即取消且清除编程滚动标记，后续就算再有重排也不再回拉。
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));
    expect(isSwapScrollAdjustment(scroller)).toBe(false);
    scroller.scrollTop = 900;
    blockY = 800;
    while (frames.length > 0) frames.shift()!(32);
    expect(scroller.scrollTop).toBe(900);
    cancel();
  });
});
