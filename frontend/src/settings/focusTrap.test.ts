import { describe, expect, it } from "vitest";
import { focusables, trapTarget } from "./focusTrap";

/**
 * 焦点环的算术。
 *
 * 这些断言在这里、而不是在「按一串 Tab 看看落到哪」的组件测试里，是因为 **jsdom
 * 不实现原生 Tab 移动**：那种测试真正问的是「我的处理函数被调用了吗」，顺序对不
 * 对它一个字都答不上来。顺序在这一层答。
 */

function ring(html: string): { root: HTMLElement; all: HTMLElement[] } {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return { root, all: Array.from(root.querySelectorAll<HTMLElement>("*")) };
}

describe("focusables", () => {
  it("按文档顺序列出能被 Tab 停下的控件", () => {
    const { root } = ring(`
      <button id="a">a</button>
      <div><input id="b" /><a id="c" href="#x">c</a></div>
      <textarea id="d"></textarea>
    `);

    expect(focusables(root).map((element) => element.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("跳过禁用控件和 `tabindex=\"-1\"`", () => {
    const { root } = ring(`
      <div tabindex="-1" id="shell">
        <button id="a">a</button>
        <button id="off" disabled>off</button>
        <input id="frozen" disabled />
        <button id="b">b</button>
      </div>
    `);

    // 「正在获取…」时那个按钮是 `disabled` 的：留在环里，Tab 会在它上面停一下然后
    // 什么都做不了。对话框容器自己带 `tabindex="-1"`，它是 `focus()` 的兜底目标，
    // 不是 Tab 序列里的一站。
    expect(focusables(root).map((element) => element.id)).toEqual(["a", "b"]);
  });
});

describe("trapTarget", () => {
  const make = (count: number) =>
    Array.from({ length: count }, () => document.createElement("button"));

  it("正向停在最后一个 → 绕回第一个", () => {
    const order = make(3);
    expect(trapTarget(order, order[2], false)).toBe(order[0]);
  });

  it("反向停在第一个 → 绕到最后一个", () => {
    const order = make(3);
    expect(trapTarget(order, order[0], true)).toBe(order[2]);
  });

  it("环内的普通一步不接管", () => {
    const order = make(3);
    // 自己算「下一个是谁」＝重新实现一遍 tabindex 的排序规则，那份实现迟早和浏览器
    // 分家。中间这些步交回给浏览器。
    expect(trapTarget(order, order[1], false)).toBeNull();
    expect(trapTarget(order, order[1], true)).toBeNull();
    expect(trapTarget(order, order[0], false)).toBeNull();
    expect(trapTarget(order, order[2], true)).toBeNull();
  });

  it("**焦点已经在环外时拉回第一个**——这是「Tab 出不去」的那一条", () => {
    const order = make(3);
    const outside = document.createElement("button");

    // 点了遮罩、或者上一次渲染把当时聚焦的控件换掉了，焦点就会落在环外。这一条
    // 要是返回 `null`，下一次 Tab 就从框外面继续往下走——框就漏了。
    expect(trapTarget(order, outside, false)).toBe(order[0]);
    expect(trapTarget(order, outside, true)).toBe(order[0]);
    expect(trapTarget(order, null, false)).toBe(order[0]);
  });

  it("空环不接管", () => {
    expect(trapTarget([], null, false)).toBeNull();
  });
});
