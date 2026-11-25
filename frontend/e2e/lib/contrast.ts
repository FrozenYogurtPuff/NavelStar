import type { Page } from "@playwright/test";

/**
 * 主题的自动对比度检查（单子 order-themes 第 5 节：「每套主题下，九页里每个有字的元素，字和它实际背后那层底色的对比度达标（正文 4.5:1，提示字 3:1），
 * 不达标的列出来」）。
 *
 * 在页面里量：每个直接带字的元素（看得见、在窗口里、没禁用），取第一段字的中心那一点，`elementsFromPoint` 拿到那一点上从上往下叠着的每一层，**按真实叠放**
 * 把底色合成出来（半透明的一层层往下叠，叠到不透明的那一层为止）——不按 DOM 祖先猜：弹层、浮窗、吸顶条盖在别的东西上面时，字背后是谁只有这样才对。
 * 字色带透明度的叠在这层底上再算。哪一层铺了图（背景图、渐变）记 `image`，那几处只按颜色算（报告里单列）。
 *
 * 要求多少：大字（≥ 24px，或 ≥ 18.66px 且加粗）和单个记号（✓ ✕ › 这种图标字）3:1；其余 4.5:1。「提示字」按默认主题认：同一个元素在默认主题里本来就
 * 没到 4.5 的，算提示字、要 3:1（`thresholdOf`，比的时候拿默认主题那一遍当底）。
 */
export type TextSample = {
  /** 元素在这一页上的位置（标签 + 第几个同类，从 body 往下），换主题前后同一个元素同一个键。 */
  key: string;
  text: string;
  fg: [number, number, number];
  bg: [number, number, number];
  ratio: number;
  /** 大字或单个记号：3:1 就够。 */
  loose: boolean;
  /** 底下有一层铺了图（背景图、渐变）：只按颜色算的。 */
  image: boolean;
  /** 这一条量的是一个 SVG 小图标（`svg: true` 才有），不是字。 */
  svg?: true;
};

/**
 * `skip`：另外不量的那几处（CSS 选择器，落在它里面的都跳过），比如「字正文排版」预览里前后两段示意文字（`[data-text-preview]`，aria-hidden、故意画淡）。
 * `only`：只量落在它里面的（CSS 选择器），比如 AI 提议新设定卡的预览只量那张卡（`[data-proposed-card]`；协作栏那一轮的淡字是 CONTRAST3 的事）。
 * `placeholders`：空着的输入框的占位字也量（`::placeholder` 的颜色，压在输入框里左边那一点上；键是那个输入框的键加 `::placeholder`）。不给就不量——九页上
 * 别的占位字还没过一遍（CONTRAST3），守卫这一次只在空书引导页那一块用它。
 * `svg`：SVG 画的小图标也量（单子 CONTRAST3：只量字的时候，历史行的小三角这种画出来的记号量不到）。每个最外层的 `<svg>`、宽高都不过 `SVG_ICON_MAX`
 * 的算一个记号：取它里面每一笔实际算出来的 `stroke` / `fill`（`currentColor` 算出来就是字色；带上这一笔和它上面几层的透明度、`stroke-opacity` /
 * `fill-opacity`），叠在图标中心那一点背后的底上，取最显眼的那一笔（有的图标拿一块底色的形状垫在下面），按单个记号 3:1。比它大的（时序图、连线那种图）
 * 不是记号，不量。键是那个 `<svg>` 的键，字写成「svg:」加它的 `aria-label` / `title` / 头一个 `data-*`。
 * 都不给就和原来一样。
 */
export async function sampleText(
  page: Page,
  options: { skip?: string; only?: string; placeholders?: boolean; svg?: boolean } = {},
): Promise<TextSample[]> {
  return page.evaluate(([skip, only, withPlaceholders, withSvg, svgMax]) => {
    const parse = (value: string): [number, number, number, number] | null => {
      const m = /rgba?\(([^)]+)\)/.exec(value);
      if (m !== null) {
        const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
      }
      const srgb = /color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/.exec(value);
      if (srgb !== null) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, srgb[4] === undefined ? 1 : Number(srgb[4])];
      /*
        Tailwind 4 的透明度写法（`bg-white/50`、`text-(color:--c-55483f)/70` 都是 `color-mix(in oklab, …)`）和它自带的具名色（`emerald-500` 那些是 oklch）
        算出来是 `oklab(L a b / α)` / `oklch(L C h / α)`。~~只认 rgb() / color(srgb)~~：读不出来的底层被当成没有（引导页那一块 `bg-white/50`
        量成了底下那一栏的底），读不出来的字整个跳过（CONTRAST2 发现）。按 OKLab 的定义换回 sRGB。
      */
      const ok = /okl(ab|ch)\(([-\d.e]+%?) ([-\d.e]+%?) ([-\d.e]+|none)(?: \/ ([\d.]+%?))?\)/.exec(value);
      if (ok !== null) {
        const num = (s: string, full: number) => (s === "none" ? 0 : s.endsWith("%") ? (Number(s.slice(0, -1)) / 100) * full : Number(s));
        const L = num(ok[2], 1);
        let a = num(ok[3], 0.4);
        let b = num(ok[4], 0.4);
        if (ok[1] === "ch") {
          const c = num(ok[3], 0.4);
          const h = (num(ok[4], 1) * Math.PI) / 180;
          a = c * Math.cos(h);
          b = c * Math.sin(h);
        }
        const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
        const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
        const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
        const linear = [
          4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
          -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
          -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
        ];
        const enc = linear.map((v) => {
          const c = Math.min(1, Math.max(0, v));
          return (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255;
        });
        const alpha = ok[5] === undefined ? 1 : ok[5].endsWith("%") ? Number(ok[5].slice(0, -1)) / 100 : Number(ok[5]);
        return [enc[0], enc[1], enc[2], alpha];
      }
      return null;
    };
    const lin = (c: number) => {
      const v = c / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const lum = (c: number[]) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
    const ratioOf = (a: number[], b: number[]) => {
      const x = lum(a);
      const y = lum(b);
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const keyOf = (el: Element): string => {
      const parts: string[] = [];
      let node: Element | null = el;
      while (node !== null && node !== document.body) {
        const parent: Element | null = node.parentElement;
        const tag = node.tagName.toLowerCase();
        const same = parent === null ? [] : [...parent.children].filter((one) => one.tagName === node!.tagName);
        parts.unshift(same.length > 1 ? `${tag}:${same.indexOf(node)}` : tag);
        node = parent;
      }
      return parts.join(">");
    };
    const out: {
      key: string;
      text: string;
      fg: [number, number, number];
      bg: [number, number, number];
      ratio: number;
      loose: boolean;
      image: boolean;
      svg?: true;
    }[] = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // 那一点从上往下叠着的每一层，按真实叠放合成出底色（半透明的一层层往下叠，叠到不透明的那一层为止）；哪一层铺了图记 `image`。
    const backdrop = (stack: Element[]): { bg: number[]; image: boolean } => {
      const layers: [number, number, number, number][] = [];
      let image = false;
      for (const layer of stack) {
        const ls = getComputedStyle(layer);
        if (ls.backgroundImage !== "none") image = true;
        const c = parse(ls.backgroundColor);
        if (c === null || c[3] === 0) continue;
        layers.push(c);
        if (c[3] >= 0.999) break;
      }
      let bg: number[] = [255, 255, 255];
      const opaque = layers.length > 0 && layers[layers.length - 1][3] >= 0.999;
      if (!opaque) {
        const root = parse(getComputedStyle(document.documentElement).backgroundColor);
        const body = parse(getComputedStyle(document.body).backgroundColor);
        bg = body !== null && body[3] > 0 ? body.slice(0, 3) : root !== null && root[3] > 0 ? root.slice(0, 3) : [255, 255, 255];
      }
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        const [r, g, b, a] = layers[i];
        bg = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
      }
      return { bg, image };
    };
    const SKIPPED = ":disabled, [aria-disabled='true'], [inert], [data-theme-swatch], label:has(input:disabled)";
    for (const el of document.body.querySelectorAll("*")) {
      if (el instanceof HTMLScriptElement || el instanceof HTMLStyleElement) continue;
      const textNode = [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "");
      const holder =
        withPlaceholders && textNode === undefined && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.placeholder.trim() !== "" && el.value === ""
          ? el
          : null;
      if (textNode === undefined && holder === null) continue;
      // 禁用的控件不量（WCAG 1.4.3 不管不能用的控件）。包着一颗禁用单选 / 勾选框的 label 也是那颗控件（模型档案「看」的时候锁着的那几种协议，CONTRAST2）。
      if (el.closest(SKIPPED) !== null) continue;
      if (skip !== null && el.closest(skip) !== null) continue;
      if (only !== null && el.closest(only) === null) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility !== "visible" || cs.display === "none") continue;
      let rect: DOMRect | undefined;
      if (textNode !== undefined) {
        const range = document.createRange();
        range.selectNodeContents(textNode);
        rect = [...range.getClientRects()].find((r) => r.width > 1 && r.height > 1);
      } else {
        const box = el.getBoundingClientRect();
        rect = box.width > 1 && box.height > 1 ? box : undefined;
      }
      if (rect === undefined) continue;
      const x = Math.min(vw - 1, Math.max(0, rect.left + Math.min(rect.width / 2, 12)));
      const y = rect.top + rect.height / 2;
      if (x < 0 || y < 0 || x >= vw || y >= vh || rect.right < 0 || rect.bottom < 0) continue;
      // 被别的东西盖住了（模糊遮罩、弹层底下）就不算：那一点最上面那一层得是它自己或者它里面的。
      const stack = document.elementsFromPoint(x, y);
      if (stack.length === 0 || !(stack[0] === el || el.contains(stack[0]) || stack[0].contains(el))) continue;
      // 透明度（整页浮窗、淡掉的那几样）：一路连乘，淡过一半的不算（多半是禁用、拖着的影子）。
      let opacity = 1;
      for (let node: Element | null = el; node !== null; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
      if (opacity < 0.5) continue;
      const { bg, image } = backdrop(stack);
      const fgc = parse(holder !== null ? getComputedStyle(el, "::placeholder").color : cs.color);
      if (fgc === null) continue;
      const fg = [fgc[0] * fgc[3] + bg[0] * (1 - fgc[3]), fgc[1] * fgc[3] + bg[1] * (1 - fgc[3]), fgc[2] * fgc[3] + bg[2] * (1 - fgc[3])];
      const size = parseFloat(cs.fontSize);
      const bold = Number(cs.fontWeight) >= 700;
      const text = holder !== null ? holder.placeholder.trim() : (textNode?.textContent ?? "").trim();
      const symbol = [...text].length === 1 && !/[\p{L}\p{N}]/u.test(text);
      out.push({
        key: holder !== null ? `${keyOf(el)}::placeholder` : keyOf(el),
        text: text.slice(0, 30),
        fg: fg.map(Math.round) as [number, number, number],
        bg: bg.map(Math.round) as [number, number, number],
        ratio: Math.round(ratioOf(fg, bg) * 100) / 100,
        loose: size >= 24 || (size >= 18.66 && bold) || symbol,
        image,
      });
    }
    if (withSvg) {
      for (const icon of document.body.querySelectorAll("svg")) {
        if (icon.parentElement?.closest("svg") != null) continue;
        if (icon.closest(SKIPPED) !== null) continue;
        if (skip !== null && icon.closest(skip) !== null) continue;
        if (only !== null && icon.closest(only) === null) continue;
        const cs = getComputedStyle(icon);
        if (cs.visibility !== "visible" || cs.display === "none") continue;
        const box = icon.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1 || box.width > svgMax || box.height > svgMax) continue;
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        if (x < 0 || y < 0 || x >= vw || y >= vh) continue;
        // 同字那一支：那一点最上面得是它自己、它里面的，或者包着它的（图标常带 pointer-events: none，点到的是外面那颗按钮）。
        const stack = document.elementsFromPoint(x, y);
        if (stack.length === 0 || !(stack[0] === icon || icon.contains(stack[0]) || stack[0].contains(icon))) continue;
        let opacity = 1;
        for (let node: Element | null = icon; node !== null; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
        if (opacity < 0.5) continue;
        const { bg, image } = backdrop(stack);
        let best: { fg: number[]; ratio: number } | null = null;
        let painted = false;
        for (const shape of icon.querySelectorAll("path, line, polyline, polygon, circle, ellipse, rect")) {
          const ss = getComputedStyle(shape);
          if (ss.display === "none" || ss.visibility !== "visible") continue;
          let own = 1;
          for (let node: Element | null = shape; node !== null && node !== icon; node = node.parentElement) own *= Number(getComputedStyle(node).opacity);
          const paints: [string, number][] = [];
          if (ss.stroke !== "none" && parseFloat(ss.strokeWidth) > 0) paints.push([ss.stroke, Number(ss.strokeOpacity)]);
          if (ss.fill !== "none") paints.push([ss.fill, Number(ss.fillOpacity)]);
          for (const [value, alpha] of paints) {
            const c = parse(value);
            if (c === null) continue;
            const a = c[3] * alpha * own;
            if (a <= 0) continue;
            painted = true;
            const fg = [c[0] * a + bg[0] * (1 - a), c[1] * a + bg[1] * (1 - a), c[2] * a + bg[2] * (1 - a)];
            const ratio = ratioOf(fg, bg);
            if (best === null || ratio > best.ratio) best = { fg, ratio };
          }
        }
        if (!painted || best === null) continue;
        const mark = [...icon.attributes].find((one) => one.name.startsWith("data-"));
        const label = icon.getAttribute("aria-label") ?? icon.querySelector("title")?.textContent ?? (mark === undefined ? "" : `${mark.name}=${mark.value}`);
        out.push({
          key: keyOf(icon),
          text: `svg:${label}`.slice(0, 30),
          fg: best.fg.map(Math.round) as [number, number, number],
          bg: bg.map(Math.round) as [number, number, number],
          ratio: Math.round(best.ratio * 100) / 100,
          loose: true,
          image,
          svg: true,
        });
      }
    }
    return out;
  }, [options.skip ?? null, options.only ?? null, options.placeholders === true, options.svg === true, SVG_ICON_MAX] as const);
}

/** 量 SVG 图标时多大以内算一个记号（宽高都不过它，CSS 像素）。九页上的图标 10–20，时序图、连线那种图比它大得多。 */
export const SVG_ICON_MAX = 32;

/** 这一个元素要够多少：大字 / 记号 3；默认主题里同一个元素本来就没到 4.5 的（提示字）3；其余 4.5。 */
export function thresholdOf(sample: TextSample, baseline?: Map<string, TextSample>): number {
  if (sample.loose) return 3;
  const before = baseline?.get(sample.key);
  if (before !== undefined && before.ratio < 4.5) return 3;
  return 4.5;
}

export type ContrastFailure = TextSample & { need: number; defaultRatio: number | null };

/** 这一页不达标的（`baseline`：默认主题下同一页量的那一遍）。 */
export function contrastFailures(samples: readonly TextSample[], baseline?: readonly TextSample[]): ContrastFailure[] {
  const base = baseline === undefined ? undefined : new Map(baseline.map((one) => [one.key, one] as const));
  return samples
    .map((one) => ({ ...one, need: thresholdOf(one, base), defaultRatio: base?.get(one.key)?.ratio ?? null }))
    .filter((one) => one.ratio < one.need - 0.005);
}
