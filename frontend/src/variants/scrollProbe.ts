/**
 * 滚动的探针。**记两样东西：谁的 `scrollTop` 被写过、谁被量过。**
 *
 * 只给测试用（`vitest.config.ts` 的 `include` 只收 `*.test.{ts,tsx}`，所以这个文件
 * 自己不是一条测试；应用代码一次都没 import 过它，打包时它不在里面）。
 *
 * ## 它为什么长这样
 *
 * ~~从前各处桩的是 `scrollIntoView`，记它在哪个元素上被调用。~~ 那一版跟着被换掉的
 * 实现一起作废了：`scrollIntoView` 按规范会把目标**每一个**可滚的祖先都滚一遍，
 * `overflow: hidden` 的也在内——作者 2026-09-09 实测撞上的就是这件事（「整个页面会
 * 向上错误推动……无法还原」），浏览器里最外层那个没有滚动条的 `overflow-hidden` 被
 * 推了 481px。改法是自己算 `scrollTop`、只写想滚的那一个容器，所以探针要问的问题也
 * 跟着换了：**不是「滚过没有」，是「只有它被滚过」。**
 *
 * 于是断言通常是两条：
 *
 * - `written` **只有一个元素**，就是那个该滚的容器。把 `scrollIntoView` 放回去，
 *   一个 `scrollTop` 都不会被写，这里当场空。
 * - `measured` 里那个不是容器的元素，就是被滚到的那一行——jsdom 没有排版、
 *   `scrollTop` 恒为 0，钉不了「滚到了第几像素」，但**钉得住「量的是哪一行」**。
 *
 * ## 用法
 *
 * ```ts
 * afterEach(restoreScrollProbe);
 * const probe = recordScrolls();
 * ```
 *
 * `restoreScrollProbe` 得每个用它的文件自己挂 `afterEach`：`Element.prototype` 是
 * 整个 jsdom 共用的一份，装上不卸会漏给同一个 worker 里后面跑的每一条测试。
 */
export type ScrollProbe = { written: Element[]; measured: Element[] };

const NATIVE_SCROLL_TOP = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollTop",
);
const NATIVE_RECT = Element.prototype.getBoundingClientRect;

export function recordScrolls(): ScrollProbe {
  const probe: ScrollProbe = { written: [], measured: [] };
  const tops = new WeakMap<Element, number>();
  Object.defineProperty(Element.prototype, "scrollTop", {
    get(this: Element) {
      return tops.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      tops.set(this, value);
      probe.written.push(this);
    },
    configurable: true,
  });
  Object.defineProperty(Element.prototype, "getBoundingClientRect", {
    value: function (this: Element) {
      probe.measured.push(this);
      return NATIVE_RECT.call(this);
    },
    writable: true,
    configurable: true,
  });
  return probe;
}

export function restoreScrollProbe(): void {
  if (NATIVE_SCROLL_TOP !== undefined) {
    Object.defineProperty(Element.prototype, "scrollTop", NATIVE_SCROLL_TOP);
  }
  Object.defineProperty(Element.prototype, "getBoundingClientRect", {
    value: NATIVE_RECT,
    writable: true,
    configurable: true,
  });
}

/**
 * 被滚到的那一行：量过、但不是那个被写 `scrollTop` 的容器。
 *
 * 抛的是普通 `Error` 而不是 `expect`：这个文件不是一条测试，不该把 vitest 的全局
 * 断言拽进来；失败信息一样会印在那条测试的名字底下。
 */
export function scrolledRow(probe: ScrollProbe): HTMLElement {
  if (probe.written.length !== 1) {
    throw new Error(
      `该有且只有一个容器被写 scrollTop，实际写了 ${probe.written.length} 个`,
    );
  }
  const row = probe.measured.find((el) => el !== probe.written[0]);
  if (row === undefined) throw new Error("没有任何一行被量过");
  return row as HTMLElement;
}
