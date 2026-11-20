import { createElement, StrictMode, useState, type ReactNode } from "react";
import { act, render, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  DRAFT_HISTORY_PAUSE_MS,
  useDraftHistory,
  type DraftHistory,
} from "./draftHistory";

/**
 * 正文的撤销 / 重做。
 *
 * **这是一件仓库里以前没有的事**——之前全仓没有任何一份撤销栈，正文那条
 * `contentEditable` 靠的是浏览器自己那份编辑历史，而那份历史没见过换章、查找替换、
 * 采纳提议这几次整段替换。所以这里不是「补一条断言」，是把这件新能力的判据钉住。
 *
 * 这一份夹具照真实的接线搭：`text` 是外面拿着的状态（真实里是 `session.drafts`），
 * `onRestore` 把文本写回**同一个**状态。撤销之后 `text` 变了，钩子会再看见一次
 * ——这一圈闭环正是最容易出错的地方（撤完又被记成一格新改动，作者就撤不动了）。
 *
 * 钟从外面注入。jsdom 里连打三段落在同一毫秒上，用真实 `Date.now` 的话三段会被
 * 「停顿之内合并」吃成一格，量出来的不是行为，是时钟精度。
 */

type Harness = {
  text: string;
  type: (next: string) => void;
  history: DraftHistory;
};

/** 造一个「外面拿着文本」的宿主，钟走多少由测试说了算。 */
function harness(options: { pauseMs?: number; limit?: number } = {}) {
  let clock = 1_000;
  const now = () => clock;
  /** 让钟往前走。走过 `pauseMs` 就是「作者停下来了」。 */
  const wait = (ms: number) => {
    clock += ms;
  };

  const view = renderHook(
    (): Harness => {
      const [text, setText] = useState("");
      const history = useDraftHistory({
        chapterId: "c1",
        text,
        onRestore: setText,
        now,
        ...options,
      });
      return { text, type: setText, history };
    },
    {
      // StrictMode 是真实运行时的形态（`main.tsx`）。它会把 `setStack` 的更新函数
      // 跑两遍——撤销那一句要是写在更新函数里，这里会看见两次 `onRestore`。
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(StrictMode, null, children),
    },
  );

  const type = (next: string) => {
    act(() => {
      view.result.current.type(next);
    });
  };
  const undo = () => {
    act(() => {
      view.result.current.history.undo();
    });
  };
  const redo = () => {
    act(() => {
      view.result.current.history.redo();
    });
  };
  const text = () => view.result.current.text;

  return { view, wait, type, undo, redo, text };
}

const PAST = DRAFT_HISTORY_PAUSE_MS + 1;

const P1 = "老鸦落在檐角，他没有抬头。";
const P2 = "雨停了，风也停了。";
const P3 = "他才推门进去。";

describe("正文撤销 / 重做", () => {
  /**
   * 派工单上那一条，一个字没改：「打三段、撤两次、重做一次，文本必须逐步对得上」。
   *
   * 「逐步」是这条测试的重点：它不是只看最后落在哪儿，而是每走一步都把整段正文
   * 对一遍。只对末态的话，一份「撤销直接跳回空白」的实现也能过。
   */
  it("打三段、撤两次、重做一次，每一步的正文都对得上", () => {
    const h = harness();

    h.type(P1);
    h.wait(PAST);
    h.type(`${P1}\n\n${P2}`);
    h.wait(PAST);
    h.type(`${P1}\n\n${P2}\n\n${P3}`);
    expect(h.text()).toBe(`${P1}\n\n${P2}\n\n${P3}`);

    h.undo();
    expect(h.text()).toBe(`${P1}\n\n${P2}`);

    h.undo();
    expect(h.text()).toBe(P1);

    h.redo();
    expect(h.text()).toBe(`${P1}\n\n${P2}`);
  });

  /** 撤到头、重做到头之后按钮要说得出来自己不能按了，而不是点下去没反应。 */
  it("撤到头就 canUndo=false，重做到头就 canRedo=false", () => {
    const h = harness();

    expect(h.view.result.current.history.canUndo).toBe(false);
    expect(h.view.result.current.history.canRedo).toBe(false);

    h.type(P1);
    expect(h.view.result.current.history.canUndo).toBe(true);
    expect(h.view.result.current.history.canRedo).toBe(false);

    h.undo();
    expect(h.text()).toBe("");
    expect(h.view.result.current.history.canUndo).toBe(false);
    expect(h.view.result.current.history.canRedo).toBe(true);

    // 已经到头了还按：文本不动，不是回到某一格别的东西。
    h.undo();
    expect(h.text()).toBe("");

    h.redo();
    expect(h.text()).toBe(P1);
    h.redo();
    expect(h.text()).toBe(P1);
  });

  /**
   * **一个字一格是不能用的。** 作者写完一段想撤回去要按三百下。停顿之内的连续
   * 输入换掉同一格，停顿之外才另起一格。
   */
  it("停顿之内连着敲只落一格，停顿之外才另起一格", () => {
    const h = harness();

    h.type("老");
    h.wait(10);
    h.type("老鸦");
    h.wait(10);
    h.type("老鸦落");
    // 三次输入之间没有停顿：撤一次就回到这一章打开时的样子，不是回到「老鸦」。
    h.undo();
    expect(h.text()).toBe("");

    h.redo();
    expect(h.text()).toBe("老鸦落");

    h.wait(PAST);
    h.type("老鸦落在");
    h.undo();
    expect(h.text()).toBe("老鸦落");
  });

  /**
   * 撤销 / 重做之后钟归零：紧接着敲的那一下必须另起一格，不能把它合并进刚撤回来
   * 的那一格里——那等于作者撤了一步，然后再打一个字就把撤回来的东西又弄没了。
   */
  it("撤销之后紧接着敲，不会并进刚撤回来的那一格", () => {
    const h = harness();

    h.type(P1);
    h.wait(PAST);
    h.type(`${P1}${P2}`);
    h.undo();
    expect(h.text()).toBe(P1);

    // 撤完立刻敲，钟没走。
    h.type(`${P1}${P3}`);
    h.undo();
    expect(h.text()).toBe(P1);
  });

  /**
   * 谁改的都算。作者按错了「全部替换」，或者采纳了一条不该采纳的提议，撤销要
   * 撤得回来——这两条路走的都是同一个 `session.setDraftText`，在这一层看来跟
   * 敲字没有分别。
   */
  it("整段被换掉（查找替换 / 采纳提议）也进同一条历史", () => {
    const h = harness();

    h.type(`${P1}\n\n${P2}`);
    h.wait(PAST);
    // 「全部替换」：一次改多处，整段文本换新。
    h.type(`${P1.replace("老鸦", "寒鸦")}\n\n${P2}`);
    expect(h.text()).toContain("寒鸦");

    h.undo();
    expect(h.text()).toBe(`${P1}\n\n${P2}`);
  });

  /** 换章整摞重来。撤销撤到别的章去，是最坏的一种「有反应」。 */
  it("换一章，历史不跨章", () => {
    let chapterId = "c1";
    const view = renderHook(() => {
      const [text, setText] = useState("第一章的字");
      const history = useDraftHistory({
        chapterId,
        text,
        onRestore: setText,
      });
      return { text, type: setText, history };
    });

    act(() => {
      view.result.current.type("第一章的字，又添了一句");
    });
    expect(view.result.current.history.canUndo).toBe(true);

    chapterId = "c2";
    act(() => {
      view.result.current.type("第二章的字");
    });
    view.rerender();

    expect(view.result.current.text).toBe("第二章的字");
    expect(view.result.current.history.canUndo).toBe(false);
  });

  /** 满了从最老的一头丢，丢完还能继续撤——不是撤到某一格就卡死。 */
  it("超过上限就丢最老的那几格", () => {
    const h = harness({ limit: 3 });

    for (const value of ["一", "二", "三", "四"]) {
      h.wait(PAST);
      h.type(value);
    }
    expect(h.text()).toBe("四");

    h.undo();
    expect(h.text()).toBe("三");
    h.undo();
    expect(h.text()).toBe("二");
    // 只剩三格：「一」和一开始那个空串都被挤出去了。
    expect(h.view.result.current.history.canUndo).toBe(false);
  });

  /**
   * **一次撤销只能往写入队列里塞一条写。** `StrictMode` 下 `setStack` 的更新函数
   * 会被跑两遍；把 `onRestore` 写在更新函数里，作者每撤一步就会发两条一模一样的
   * 正文写入。这条测试就是那个写法的绊子。
   */
  it("一次撤销只调一次 onRestore（StrictMode 下也是一次）", () => {
    const onRestore = vi.fn();
    let text = "第一版";
    const view = renderHook(
      () =>
        useDraftHistory({
          chapterId: "c1",
          text,
          onRestore,
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(StrictMode, null, children),
      },
    );

    text = "第二版";
    view.rerender();
    onRestore.mockClear();

    act(() => {
      view.result.current.undo();
    });
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith("第一版");
  });
});

/**
 * 同一章开两份（作者 11-19「允许同一个页面多开」，单子 order-1119-layout-text D 第 3 条「撤销各撤各的还是共用（fe 定、写理由）」）：两个正文页拿同一摞（`share`）。
 * 夹具照真实的接线：两份读写**同一份**字（真实里是 `session.drafts` 那一章），各自一个 `resetKey`（真实里各自数的拆合那一步）。
 */
describe("同一章开两份：共用一摞（share）", () => {
  type Copies = { text: string; type: (next: string) => void; a: DraftHistory | null; b: DraftHistory | null };

  function Copy({ name, out, text, setText, now, resetKey }: { name: "a" | "b"; out: Copies; text: string; setText: (next: string) => void; now: () => number; resetKey: number }) {
    out[name] = useDraftHistory({ chapterId: "c1", text, onRestore: setText, now, resetKey, share: true });
    return null;
  }

  function twoCopies() {
    let clock = 1_000;
    const now = () => clock;
    const out: Copies = { text: "", type: () => {}, a: null, b: null };
    let setShown: (next: { a: boolean; b: boolean; resetA: number; resetB: number }) => void = () => {};
    function Host() {
      const [text, setText] = useState("");
      const [shown, show] = useState({ a: true, b: true, resetA: 0, resetB: 0 });
      out.text = text;
      out.type = setText;
      setShown = show;
      if (!shown.a) out.a = null;
      if (!shown.b) out.b = null;
      return createElement(
        "div",
        null,
        shown.a ? createElement(Copy, { name: "a", out, text, setText, now, resetKey: shown.resetA }) : null,
        shown.b ? createElement(Copy, { name: "b", out, text, setText, now, resetKey: shown.resetB }) : null,
      );
    }
    render(createElement(StrictMode, null, createElement(Host)));
    return {
      out,
      wait: (ms: number) => {
        clock += ms;
      },
      type: (next: string) => act(() => out.type(next)),
      show: (next: { a: boolean; b: boolean; resetA?: number; resetB?: number }) => act(() => setShown({ resetA: 0, resetB: 0, ...next })),
      undo: (who: "a" | "b") => act(() => out[who]!.undo()),
      redo: (who: "a" | "b") => act(() => out[who]!.redo()),
    };
  }

  it("在一份里打的字、另一份里撤：撤的是这一章最近那一下；接着在头一份里撤，接着往回撤（不是把另一份刚撤掉的那一下又撤回来）", () => {
    const h = twoCopies();
    h.type(P1);
    h.wait(PAST);
    h.type(`${P1}\n\n${P2}`);
    expect(h.out.a!.canUndo).toBe(true);
    expect(h.out.b!.canUndo).toBe(true);
    h.undo("b");
    expect(h.out.text).toBe(P1);
    // 共用一摞：另一份也看得见「能重做」，再撤接着往回走。
    expect(h.out.a!.canRedo).toBe(true);
    h.undo("a");
    expect(h.out.text).toBe("");
    expect([h.out.a!.canUndo, h.out.b!.canUndo]).toEqual([false, false]);
    h.redo("b");
    expect(h.out.text).toBe(P1);
    h.redo("a");
    expect(h.out.text).toBe(`${P1}\n\n${P2}`);
  });

  it("两份各自数的拆合那一步不一样多（后挂上的从 0 数起）：不会你清我、我清你；其中一份的数变了（拆合落地）整摞清成眼前这一份", () => {
    const h = twoCopies();
    h.show({ a: true, b: false, resetA: 3 });
    h.show({ a: true, b: true, resetA: 3, resetB: 0 });
    h.type(P1);
    h.wait(PAST);
    h.type(`${P1}\n\n${P2}`);
    h.undo("b");
    expect(h.out.text).toBe(P1);
    expect(h.out.a!.canUndo).toBe(true);
    // a 那一份的数变了：清成眼前这一份（两份都撤不动了）。
    h.show({ a: true, b: true, resetA: 4, resetB: 0 });
    expect([h.out.a!.canUndo, h.out.a!.canRedo, h.out.b!.canUndo, h.out.b!.canRedo]).toEqual([false, false, false, false]);
    expect(h.out.text).toBe(P1);
  });

  it("这一章最后一份卸掉：那一摞扔掉；再挂上的从眼前这一份字起一摞新的（不接卸掉以前那一摞）", () => {
    const h = twoCopies();
    h.type(P1);
    h.wait(PAST);
    h.type(`${P1}\n\n${P2}`);
    h.show({ a: false, b: false });
    h.show({ a: true, b: false });
    expect(h.out.a!.canUndo).toBe(false);
    h.wait(PAST);
    h.type(`${P1}\n\n${P2}\n\n${P3}`);
    h.undo("a");
    expect(h.out.text).toBe(`${P1}\n\n${P2}`);
    expect(h.out.a!.canUndo).toBe(false);
  });

  it("只卸掉一份：另一份手上那一摞照旧（同一组里两个同章标签互切、左右两组各一份关掉一份）", () => {
    const h = twoCopies();
    h.type(P1);
    h.wait(PAST);
    h.type(`${P1}\n\n${P2}`);
    h.show({ a: false, b: true });
    h.undo("b");
    expect(h.out.text).toBe(P1);
    h.show({ a: true, b: true });
    // 新挂上的那一份接的是共用的那一摞（b 还挂着）：能撤、能重做。
    expect([h.out.a!.canUndo, h.out.a!.canRedo]).toEqual([true, true]);
  });
});
