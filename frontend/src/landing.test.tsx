import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alignInScroll, firstLiveMark, LANDING_TOP, landOn, useLandOnReveal } from "./landing";

/*
  `useLandOnReveal` 只读会话上的一格（`liveReveal`）：桩成一个这里改得动的值，不起整个会话。
*/
let reveal: { itemId: string; requestId: number } | null = null;
vi.mock("./session", () => ({ useSession: () => ({ liveReveal: reveal }) }));

/**
 * 落到改动上（`landing.ts`，作者 10-12）。真排版、真滚在 `e2e/diff-landing.spec.ts`；jsdom 不排版，这里给几层元素安矩形和滚动高度
 * （`frame`），问：落的是哪几层、写进去多少、什么时候不落。
 */

type Rect = { top: number; height: number; left?: number; width?: number };
function rectOf({ top, height, left = 0, width = 600 }: Rect): DOMRect {
  return { top, height, left, width, bottom: top + height, right: left + width, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

/** 一层会滚的容器：`client` 高、内容 `content` 高，矩形顶在 `top`。改动的矩形跟着各层的 `scrollTop` 走（`markAt` 算）。 */
function scroller(element: HTMLElement, top: number, client: number, content: number) {
  element.style.overflowY = "auto";
  Object.defineProperty(element, "clientHeight", { configurable: true, get: () => client });
  Object.defineProperty(element, "scrollHeight", { configurable: true, get: () => content });
  element.getBoundingClientRect = () => rectOf({ top, height: client });
}

let rafs: FrameRequestCallback[] = [];
beforeEach(() => {
  reveal = null;
  rafs = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    rafs.push(callback);
    return rafs.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

/** 跑完排着的那几帧（跑的时候又排的也跑，最多 `limit` 帧）。 */
function flushFrames(limit = 100) {
  for (let at = 0; at < limit && rafs.length > 0; at += 1) {
    const next = rafs.shift()!;
    act(() => next(0));
  }
}

/**
 * 两层：外面那一栏（窗口坐标 100 起、600 高、内容 2000）里，一个小框（在外面那一栏内容里 300 处、256 高、内容 1500），改动在小框内容里
 * `at` 处、36 高。
 */
function nested(at: number) {
  const outer = document.createElement("div");
  const inner = document.createElement("div");
  const mark = document.createElement("span");
  inner.append(mark);
  outer.append(inner);
  document.body.append(outer);
  scroller(outer, 100, 600, 2000);
  Object.defineProperty(inner, "clientHeight", { configurable: true, get: () => 256 });
  Object.defineProperty(inner, "scrollHeight", { configurable: true, get: () => 1500 });
  inner.style.overflowY = "auto";
  inner.getBoundingClientRect = () => rectOf({ top: 100 + 300 - outer.scrollTop, height: 256 });
  mark.getBoundingClientRect = () => rectOf({ top: 100 + 300 - outer.scrollTop + at - inner.scrollTop, height: 36 });
  return { outer, inner, mark };
}

describe("firstLiveMark：正看着的那一条画的第一块", () => {
  it("跳过浅的那几层（本轮走过的那几处挂着 data-live-faint，同一张卡上前一条那一格排在前面）", () => {
    const scope = document.createElement("div");
    scope.innerHTML =
      '<span data-live-faint=""><span data-diff="added">前一条</span></span>' +
      '<div data-live-mark="changed" data-live-faint="">浅的那一行</div>' +
      '<span><span data-diff="removed">这一条</span></span>' +
      '<div data-live-ghost="新的">绿影</div>';
    expect(firstLiveMark(scope)?.textContent).toBe("这一条");
  });

  it("一块不浅的都没有（正看着的那一条已经应用、整条画浅）：认浅的头一块", () => {
    const scope = document.createElement("div");
    scope.innerHTML = '<span data-live-faint=""><span data-diff="added">已采纳</span></span>';
    expect(firstLiveMark(scope)?.textContent).toBe("已采纳");
    expect(firstLiveMark(document.createElement("div"))).toBeNull();
  });
});

describe("landOn：从改动往外，每一层会滚的各落一次", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("改动在小框里看不见：小框滚到它离框顶 LANDING_TOP；之后它在外面那一栏里看得见，外面那一栏不动", () => {
    const { outer, inner, mark } = nested(800);
    landOn(mark, outer);
    expect(inner.scrollTop).toBe(800 - LANDING_TOP);
    expect(outer.scrollTop).toBe(0);
  });

  it("小框整个在外面那一栏看不见的那一截（作者滚到了下面）：先落小框，再把外面那一栏滚到改动离它顶 LANDING_TOP", () => {
    const { outer, inner, mark } = nested(800);
    outer.scrollTop = 1200;
    landOn(mark, outer);
    expect(inner.scrollTop).toBe(800 - LANDING_TOP);
    // 小框落完：改动在外面那一栏内容里 300 + 72 处，摆到离外面那一栏顶 72。
    expect(outer.scrollTop).toBe(300);
  });

  it("改动整个已经看得见：哪一层都不动（不往下推走）", () => {
    const { outer, inner, mark } = nested(40);
    landOn(mark, outer);
    expect(inner.scrollTop).toBe(0);
    expect(outer.scrollTop).toBe(0);
  });

  /*
    ~~「压在底部协作栏底下的那一截不算看得见：改动在那里就照样落」~~——作者 11-14（单子 order-collab-layout-abcf · A）：输入框挪进协作栏最底下、
    不再浮，压不到任何一层滚动区，`visibleBand` 不再扣它。反过来钉住：页面上摆着那一截（`[data-collab-dock]`，就算横着落在改动那一竖条上）
    也不算，改动整个在那一栏看得见的那一截里就不动。
  */
  it("页面上有协作栏那一截也不扣：改动整个在那一栏看得见的那一截里，就不动", () => {
    // 一层：那一栏窗口 100 起、600 高；改动直接在它内容里 560 处（窗口 660，栏底 700 以内）。原来从 600 起压着的那一截现在不算。
    const outer = document.createElement("div");
    const plain = document.createElement("span");
    outer.append(plain);
    document.body.append(outer);
    scroller(outer, 100, 600, 2000);
    plain.getBoundingClientRect = () => rectOf({ top: 100 + 560 - outer.scrollTop, height: 30 });
    const dock = document.createElement("div");
    dock.setAttribute("data-collab-dock", "");
    dock.getBoundingClientRect = () => rectOf({ top: 600, height: 120 });
    document.body.append(dock);
    landOn(plain, outer);
    expect(outer.scrollTop).toBe(0);
  });

  it("压在浮窗按钮底下（左栏最后几行，开头被那颗小圆钮盖着）不算看得见：照样落；按钮挪开了就不动", () => {
    // 一层：那一栏窗口 100 起、600 高；改动在它内容里 520 处（窗口 620，整行在栏里），浮窗按钮 24 起、44 见方，压着它的开头。
    const outer = document.createElement("div");
    const row = document.createElement("span");
    outer.append(row);
    document.body.append(outer);
    scroller(outer, 100, 600, 2000);
    row.getBoundingClientRect = () => rectOf({ top: 100 + 520 - outer.scrollTop, height: 30, left: 8, width: 220 });
    const launcher = document.createElement("button");
    launcher.setAttribute("data-float-launcher-button", "");
    launcher.getBoundingClientRect = () => rectOf({ top: 610, height: 44, left: 24, width: 44 });
    document.body.append(launcher);
    landOn(row, outer);
    expect(outer.scrollTop).toBe(520 - LANDING_TOP);
    // 按钮被拖到了别处（和这一行不相交）：整行看得见，不动。
    outer.scrollTop = 0;
    launcher.getBoundingClientRect = () => rectOf({ top: 610, height: 44, left: 900, width: 44 });
    landOn(row, outer);
    expect(outer.scrollTop).toBe(0);
  });

  it("`stop` 外面那一层一个字节都不碰", () => {
    const { outer, inner, mark } = nested(800);
    outer.scrollTop = 1200;
    landOn(mark, inner);
    expect(inner.scrollTop).toBe(800 - LANDING_TOP);
    expect(outer.scrollTop).toBe(1200);
  });

  it("alignInScroll：改动的顶摆到离那一层顶 LANDING_TOP，滚不到负的就停在 0", () => {
    const { inner, mark } = nested(30);
    alignInScroll(inner, mark);
    expect(inner.scrollTop).toBe(0);
    const far = nested(900);
    alignInScroll(far.inner, far.mark);
    expect(far.inner.scrollTop).toBe(900 - LANDING_TOP);
  });
});

/** 一页：挂着那几层，`find` 找改动。`hasMark` 为 false 时改动还没画出来（新那一页还没画好）。 */
function Page({ active = true, version = 0, hasMark = true }: { active?: boolean; version?: number; hasMark?: boolean }) {
  const root = useRef<HTMLDivElement | null>(null);
  useLandOnReveal(root, active, (box) => box.querySelector<HTMLElement>("[data-diff]"));
  return (
    <div ref={root} data-version={version}>
      <div data-scroll="">{hasMark && <span data-diff="added">改</span>}</div>
    </div>
  );
}

/** 给挂上的那几层安矩形：那一层 0 起 400 高、内容 3000；改动在内容 1000 处。 */
function layout(container: HTMLElement) {
  const scroll = container.querySelector<HTMLElement>("[data-scroll]")!;
  scroller(scroll, 0, 400, 3000);
  const mark = scroll.querySelector<HTMLElement>("[data-diff]");
  if (mark !== null) mark.getBoundingClientRect = () => rectOf({ top: 1000 - scroll.scrollTop, height: 30 });
  return scroll;
}

describe("useLandOnReveal：认令牌，不认内容", () => {
  it("换到这一条（号变了）落一次；同一个号重画不再落——作者滚过的位置不动；号再变（同一条又亮一次）再落", () => {
    reveal = { itemId: "a", requestId: 1 };
    const view = render(<Page />);
    const scroll = layout(view.container);
    flushFrames();
    expect(scroll.scrollTop).toBe(1000 - LANDING_TOP);

    // 作者滚走；生成中字还在长、这一页重画（号没变）：不拉回。
    scroll.scrollTop = 200;
    view.rerender(<Page version={1} />);
    view.rerender(<Page version={2} />);
    flushFrames();
    expect(scroll.scrollTop).toBe(200);

    // 同一条又亮一次：号涨了，再落。
    reveal = { itemId: "a", requestId: 2 };
    view.rerender(<Page version={3} />);
    flushFrames();
    expect(scroll.scrollTop).toBe(1000 - LANDING_TOP);
  });

  it("这一页还没画出改动（换页那一拍）：逐帧再找，画出来了才落，不在空的那一帧上把号用掉", () => {
    reveal = { itemId: "a", requestId: 1 };
    const view = render(<Page hasMark={false} />);
    layout(view.container);
    // 跑几帧：还没有改动，不落、号还没作废。
    for (let at = 0; at < 3; at += 1) {
      const next = rafs.shift();
      if (next !== undefined) act(() => next(0));
    }
    expect(rafs.length).toBe(1);
    view.rerender(<Page />);
    const scroll = layout(view.container);
    flushFrames();
    expect(scroll.scrollTop).toBe(1000 - LANDING_TOP);
  });

  it("不归这一页（`active` 是 false）：号变了也不落", () => {
    reveal = { itemId: "a", requestId: 1 };
    const view = render(<Page active={false} />);
    const scroll = layout(view.container);
    flushFrames();
    expect(scroll.scrollTop).toBe(0);
  });

  it("等满了还画不出来就算了：号作废，之后画出来也不落（不在下一次重画时冒出来拽一下）", () => {
    reveal = { itemId: "a", requestId: 1 };
    const view = render(<Page hasMark={false} />);
    layout(view.container);
    flushFrames(500);
    expect(rafs.length).toBe(0);
    view.rerender(<Page />);
    const scroll = layout(view.container);
    flushFrames();
    expect(scroll.scrollTop).toBe(0);
  });
});
