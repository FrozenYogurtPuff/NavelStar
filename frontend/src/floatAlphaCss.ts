import type { AtRule, ChildNode, Container, Plugin, Rule } from "postcss";

/**
 * 浮窗里的整页也跟着透明度走（作者 11-17：问「里面那一页要不要也跟着透」，选「里面也跟着透」；单子 order-float-page-alpha）。
 *
 * 规矩同卡片浮窗那一套两层（`floatLayout.ts` 的 `floatOpacities`，作者 09-29「文字衰减速度是背景区域的一半」）：
 * - 字、图（故事线 / 时间轴 / 时序图的线和节点）= `text`（(1 + s) / 2）：`FloatWindows` 在整页那一格上挂 `opacity: var(--float-text)`；
 * - 那一页自己的底色、各块的底色 / 描边 / 投影、自己那一栏的底 = `shell`（s）：它们坐在文字那一层里，颜色再乘 `--float-bg-in-text`（= s / text），乘出来是 s；
 * - 两层不许相乘：文字那一层的祖先上不挂 s（窗口那一层本来就不挂 opacity）。
 *
 * **怎么让每一页的底色都乘上那个数**：不一页一页改（几十个组件、上千处写死的颜色，后面主题那一单要把它们收成变量）。这里在构建那一步给样式表里每一条
 * 「设了底色 / 描边色 / 投影」的规则配一条同名的孪生规则，前面加上 `:where([data-float-alpha])`，只改那几样颜色：`color-mix(in srgb, 原来的颜色
 * calc(var(--float-bg-in-text) * 100%), transparent)`。孪生规则紧跟在原规则后面、同一层（`@layer`）、同样的优先级（`:where` 不加优先级），所以
 * 哪一条规则赢还是哪一条赢，只是颜色淡了。原来的颜色是变量（主题那一单收成变量以后）也照样乘得上。
 *
 * - **只在浮窗里、滑条不到 100% 时生效**：`data-float-alpha` 只在那时挂（`FloatWindows`）。100% 时孪生规则一条都对不上，像素和原来一样；不在浮窗里的页从来对不上。
 * - **不动的**：字色、`fill` / `stroke`（图算字那一层）、焦点圈（`outline`、`ring`：键盘焦点在哪不能跟着淡）、渐变底（`background-image`）、写在元素
 *   `style` 上的颜色（没过样式表）。
 * - 开发（vite serve，Tailwind 出的是嵌套写法）和构建（已经展开、压缩过）两种样式表都认：整条顶层规则连里面嵌着的一起配孪生。
 */

/** 浮窗里整页那一格上的记号（`FloatWindows`，滑条不到 100% 时才挂）。 */
export const FLOAT_ALPHA_ATTR = "data-float-alpha";

const SCOPE = `:where([${FLOAT_ALPHA_ATTR}])`;
const FACTOR = "calc(var(--float-bg-in-text, 1) * 100%)";

/** 整个值就是一个颜色的那几格：底色、描边色（四边 / 逻辑方向）、Tailwind 投影色。 */
const COLOR_PROPS = /^(?:background-color|border-color|border-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?-color|--tw-shadow-color|--tw-inset-shadow-color)$/;
/** 值里夹着颜色的那几格：投影（颜色在偏移量后面）。 */
const SHADOW_PROPS = /^(?:box-shadow|--tw-shadow|--tw-inset-shadow|--tw-drop-shadow)$/;
/** `background` 简写只在整个值就是一个颜色时改（带图、渐变、位置的不动）。 */
const SINGLE_COLOR = /^(?:#[0-9a-fA-F]{3,8}|[a-z][a-z-]*\([^()]*(?:\([^()]*\)[^()]*)*\)|[a-zA-Z]+)$/;
const KEYWORDS = /^(?:inherit|initial|unset|revert|revert-layer|none|transparent)$/i;
/**
 * 投影值里的颜色（没有嵌套括号的那种；`var(--x, rgb(…))` 里头那个 `rgb(…)` 也认得出）：字面量，外加**调色板和角色名的 var()**（`var(--c-…)`、`var(--color-…)`）
 * ——主题第 1 段把写死的颜色收成了调色板，`shadow-[0_10px_28px_rgba(…)]` 成了 `shadow-[0_10px_28px_var(--c-…)]`，Tailwind 出来是
 * `var(--tw-shadow-color, var(--c-…))`；~~只认字面量~~ 那一下浮窗里的投影就不跟着透明度淡了（底色、描边色那几样值是什么都乘，不受影响）。
 * `var(--tw-shadow-color, …)` 外面那一层不是颜色本身，不认。
 */
const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|\bvar\(--(?:c|color)-[\w-]+\)/g;

/** 一个颜色乘上「文字那一层里的底色」那个数。 */
export function fadeColor(value: string): string {
  return `color-mix(in srgb, ${value} ${FACTOR}, transparent)`;
}

/** 一条声明换成什么（`null` = 不是要改的那几样，孪生规则里删掉）。 */
export function fadeDeclaration(prop: string, value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "" || KEYWORDS.test(trimmed)) return null;
  if (COLOR_PROPS.test(prop)) return fadeColor(trimmed);
  if (prop === "background") return SINGLE_COLOR.test(trimmed) ? fadeColor(trimmed) : null;
  if (SHADOW_PROPS.test(prop)) {
    const faded = trimmed.replace(COLOR_LITERAL, (color) => fadeColor(color));
    return faded === trimmed ? null : faded;
  }
  return null;
}

function insideRuleOrKeyframes(node: ChildNode): boolean {
  let parent = node.parent as Container | undefined;
  while (parent !== undefined && parent.type !== "root") {
    if (parent.type === "rule") return true;
    if (parent.type === "atrule" && /keyframes$/i.test((parent as AtRule).name)) return true;
    parent = parent.parent as Container | undefined;
  }
  return false;
}

/** 删掉孪生规则里空下来的嵌套规则 / at 规则（只剩要改的那几样颜色）。 */
function pruneEmpty(container: Container): void {
  for (const child of [...(container.nodes ?? [])]) {
    if (child.type === "rule" || child.type === "atrule") {
      pruneEmpty(child as Container);
      const kids = (child as Container).nodes as ChildNode[] | undefined;
      if (kids !== undefined && kids.length === 0) child.remove();
    } else if (child.type === "comment") {
      child.remove();
    }
  }
}

/** 给一条顶层规则配孪生（没有要改的颜色就 `null`）。 */
export function twinOf(rule: Rule): Rule | null {
  let touched = false;
  rule.walkDecls((decl) => {
    if (!touched && fadeDeclaration(decl.prop, decl.value) !== null) touched = true;
  });
  if (!touched) return null;
  const twin = rule.clone();
  twin.walkDecls((decl) => {
    const faded = fadeDeclaration(decl.prop, decl.value);
    if (faded === null) decl.remove();
    else decl.value = faded;
  });
  pruneEmpty(twin);
  twin.selectors = rule.selectors.map((selector) => `${SCOPE} ${selector}`);
  return twin;
}

/** PostCSS 插件（`vite.config.ts` 的 `css.postcss.plugins`）。 */
export function floatAlphaCss(): Plugin {
  return {
    postcssPlugin: "navelstar-float-alpha",
    OnceExit(root) {
      const tops: Rule[] = [];
      root.walkRules((rule) => {
        if (!insideRuleOrKeyframes(rule)) tops.push(rule);
      });
      for (const rule of tops) {
        const twin = twinOf(rule);
        if (twin !== null) rule.after(twin);
      }
    },
  };
}
