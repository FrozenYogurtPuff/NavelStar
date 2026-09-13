/**
 * 模态框的焦点算术，一条 React 都不含。
 *
 * 和 `panel.ts` 分家的理由相同：「Tab 该落到哪儿」是一条能单独钉住的规则，
 * 混进组件之后唯一的验证方式就是在 jsdom 里模拟一串按键——而 jsdom **不实现
 * 原生 Tab 移动**，那种测试问的其实是「我的处理函数被调用了吗」，不是「顺序
 * 对不对」。
 *
 * `role="dialog"` + `aria-modal="true"` 是**声明**，不是实现：读屏软件据此把
 * 背景内容藏起来，但键盘焦点该怎么走，浏览器一个字都不管。所以下面这些必须
 * 自己写。
 */

/**
 * 「能被 Tab 停下来的元素」的选择器。
 *
 * `[tabindex="-1"]` 排除在外：那是「可以用脚本聚焦、但不进 Tab 序列」的意思，
 * 对话框容器自己就是这么标的。禁用控件也不进序列——一个 `disabled` 的「保存」
 * 按钮要是留在环里，Tab 会在它上面停一下然后什么都做不了。
 */
export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * `root` 里按文档顺序排列的可聚焦元素。
 *
 * 每次按键都重新查一遍，不缓存：面板里的控件是随状态出现和消失的（拉取失败那
 * 条提示、启用池那一串复选框、「正在获取…」时被禁用的按钮）。缓存一份下来，
 * 环就会停在打开那一瞬间的样子，而作者看到的是现在这一份。
 */
export function focusables(root: HTMLElement): HTMLElement[] {
  // **不按可见性再过滤一遍。** 常见的写法是排掉 `offsetParent === null` 的元素，
  // 但 jsdom 不跑布局，那里每一个元素的 `offsetParent` 都是 null——同一行代码在
  // 浏览器里挑掉隐藏控件，在测试里把整个环清空。这个对话框里没有藏起来的控件
  // （分类是按钮、面板是按状态整段换掉的），所以这一层过滤只会带来那种
  // 「测试和线上行为不一样」的差别，而不解决任何真实问题。
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

/**
 * 这一次 Tab 该把焦点放到哪个元素上；`null` ＝ 不接管，让浏览器自己走下一步。
 *
 * 只有三种情况要接管：
 *
 * - 焦点已经跑到环外了 → 拉回第一个。（点了遮罩、或者上一次渲染把当时聚焦的
 *   控件换掉了，都会落到这里。）
 * - 正向 Tab 停在最后一个 → 回到第一个。
 * - 反向 Tab 停在第一个 → 跳到最后一个。
 *
 * 其余情况一律 `null`：**不要**替浏览器决定「下一个是谁」。自己算下一个意味着
 * 要重新实现一遍 tabindex 的排序规则，而那份实现迟早和浏览器的分家。
 */
export function trapTarget(
  order: readonly HTMLElement[],
  current: Element | null,
  shiftKey: boolean,
): HTMLElement | null {
  if (order.length === 0) return null;
  const first = order[0];
  const last = order[order.length - 1];
  const at = current === null ? -1 : order.indexOf(current as HTMLElement);
  if (at === -1) return first;
  if (shiftKey) return current === first ? last : null;
  return current === last ? first : null;
}
