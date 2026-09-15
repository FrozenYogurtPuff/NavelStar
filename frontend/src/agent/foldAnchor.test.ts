import { describe, expect, it } from "vitest";
import { FOLD_MARGIN, foldBlockOf, foldScrollTarget, scrollPaneOf } from "./foldAnchor";

/**
 * 收起回位的判据（D59）。组件上接没接上在 `CollabRound.test.tsx`「收起回位」、`ChangeListPanel.test.tsx`「长改动
 * 收回回位」；真位置在副本上量（B8-5）。
 */
describe("收起回位 · 滚到哪", () => {
  it("那一块的顶端已经在可视顶端之上：放回可视顶端下方 10px", () => {
    // 副本上量到的第 1 轮「想了想」：块顶离可视顶端 −224，scrollTop 561.5。
    expect(foldScrollTarget({ blockTop: 100 - 224, paneTop: 100, scrollTop: 561.5 })).toBe(327.5);
    expect(FOLD_MARGIN).toBe(10);
  });

  it("顶端还在可视区里：一动不动", () => {
    expect(foldScrollTarget({ blockTop: 180, paneTop: 100, scrollTop: 900 })).toBeNull();
  });

  it("顶端正好齐着可视顶端：也不动（本来就看得见开头）", () => {
    expect(foldScrollTarget({ blockTop: 100, paneTop: 100, scrollTop: 900 })).toBeNull();
  });

  it("滚不到负数", () => {
    expect(foldScrollTarget({ blockTop: 50, paneTop: 100, scrollTop: 20 })).toBe(0);
  });

  it("留白可以另给", () => {
    expect(foldScrollTarget({ blockTop: 0, paneTop: 100, scrollTop: 500, margin: 0 })).toBe(400);
  });
});

describe("收起回位 · 认块、认滚动区", () => {
  it("被收起的那一块 = 最近的 data-fold-block；没有就是自己", () => {
    const card = document.createElement("li");
    card.setAttribute("data-fold-block", "");
    const inner = document.createElement("div");
    const button = document.createElement("button");
    inner.appendChild(button);
    card.appendChild(inner);
    expect(foldBlockOf(button)).toBe(card);

    const loose = document.createElement("div");
    expect(foldBlockOf(loose)).toBe(loose);
  });

  it("滚动区 = 最近的纵向可滚的祖先；一个都没有给 null", () => {
    const pane = document.createElement("div");
    pane.style.overflowY = "auto";
    const block = document.createElement("div");
    pane.appendChild(block);
    document.body.appendChild(pane);
    expect(scrollPaneOf(block)).toBe(pane);
    pane.remove();

    const alone = document.createElement("div");
    expect(scrollPaneOf(alone)).toBeNull();
  });
});
