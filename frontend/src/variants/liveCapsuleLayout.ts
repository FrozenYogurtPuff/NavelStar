/**
 * 胶囊那一枚的**布局常量**，单独一个模块。
 *
 * 为什么不放在 `LiveCapsule.tsx` 里：e2e 那一侧要读它（判据不能在自己那边抄一份——
 * 抄的那一份看不见产品改了，2026-09-20 实测过：把产品阈值调低到 1200，照抄 1280 的那
 * 一族照绿）。而从 e2e 去 import 一个 `.tsx` 要给 e2e 的 tsconfig 开 JSX，还会把
 * `import.meta.env` 那一串依赖一起拖进来。这个文件没有 JSX、没有依赖，两边都 import 得动。~~没有依赖~~ 09-29 起引了 `statusWords.ts`（胶囊按墨点色换色）：那一个同样
 * 没有依赖，照样两边都 import 得动。09-30 又引了 `layers.ts`（胶囊的层级），同样没有依赖。
 */

import { LAYER } from "../layers";
import { inkShade, inkTint, inkWash, type CardStatus } from "../statusWords";

/**
 * 够宽才浮。**这个数是量出来的，不是挑的。**
 *
 * 2026-09-20（headless chromium，样例书，高 900）先量胶囊自己有多宽，**两种形态都量，
 * 取最宽的那一种**：
 *
 * | 形态 | 宽（`py-1 text-[13px]` 那一版） |
 * |---|---|
 * | 满编（「版 1 2」+「还有 N 处没看」都在） | 407px |
 * | 无「版」那一格 | 324px |
 * | 无「还有 N 处没看」 | 308px |
 * | 最简 | 225px |
 *
 * **这张表是拿手抄的一份标记量的，而且是改高之前那一版**（2026-09-20 把胶囊抬到
 * `px-2.5 text-[14px]`、退出钮 13px + 描边之后，真的那一枚「无版」形态从 315 变成
 * **331**）。所以下面 `CAPSULE_WIDEST` 现在是一个**上界**，不是一次测量，理由写在它头上。
 *
 * ~~早先注释里那个 264~~ 是 2026-09-18 那一版、而且只估到一部分，别再拿它算账。
 * 逐格的数（位置 50 / 两颗箭头 48 / 「还有 12 处没看」95 / 退出 105）记在
 * `research/l11-acceptance.md`。**「还有 N 处没看」那一格 2026-09-22 撤了**（作者原话见
 * `LiveCapsule.tsx` 抬头），真的那一枚因此窄了 95px 上下；`CAPSULE_WIDEST` 仍是上界，不改。
 *
 * 再拿 407 逐档试「浮在顶栏底下、水平居中」会盖住三页抬头上的哪些**可点元素**：
 *
 * | 窗宽 | 创作 | 故事计划 | 世界观 |
 * |---|---|---|---|
 * | 1440 | 0 | 0 | 0 |
 * | **1280** | **0** | **0** | **0** |
 * | 1200 | 1（「本章历史」） | 0 | 0 |
 * | 1024 | 1 | 1 | 1 |
 *
 * 所以取 **1280**：它是量到的**第一档三页全清**，1200 就已经撞。该档下创作页那条空隙
 * 约 487px、胶囊 407px，**余量 80px**——余量会随章名变长而缩小（面包屑是变长的），
 * 真不够时退回占一行，不会盖住东西。
 *
 * **「浮低一点、躲进抬头下面那条空带」这条路先被排除了**：空带只有创作 12px /
 * 故事计划 1px / 世界观 2px（同日量的），而胶囊高 34px（今天 40px），三页都塞不下。
 *
 * ## 纵向也有一个天花板，而且它比横向这个紧得多（2026-09-20 量）
 *
 * 胶囊顶 = 顶栏底 + 6px，**它最高能长到多少才碰上第一个可点元素**：
 *
 * | 窗宽 | 创作 | 故事计划 | 世界观 | 三页最小 |
 * |---|---|---|---|---|
 * | 1440 | 115 | 75 | 80 | **75** |
 * | **1280** | 46（宽 ≥470 掉到 18） | 75 | **41**（「回到此刻」） | **41** |
 *
 * 横向 407 / 440 / 470 / 500 都试过，1280 档那个 41 不随宽度变。**今天这一枚 40px，
 * 只剩 1px**——所以 `live-capsule-float.spec.ts` 那一族拿真的那一枚在三页各钉一次
 * 「没盖住任何东西」，再有人加高当场红。要更高就得先抬 `FLOAT_MIN_WIDTH`（1440 档
 * 天花板是 75），而那会让 1280–1439 这一段退回占一行——作者看得见，得他点头。
 */
export const FLOAT_MIN_WIDTH = 1280;

/**
 * 满编那一枚有多宽。判据拿它算「浮起来会占哪一块」。
 *
 * **这是一个上界，不是一次测量**，说清楚省得有人把它当实测值去算账：满编要有「版 1 2」
 * 那一格，而那一格要同一处有两版提议，夹具今天造不出来——**这一种形态点不亮，就量不到**。
 * 上界怎么来的：改高之前手抄标记量到满编 407、真的那一枚「无版」315；改高之后真的那一枚
 * 「无版」量到 331（+16），所以满编约 423。取 **440** 留一档余量。
 *
 * 它**不许比真的那一枚窄**：`live-capsule-float.spec.ts` 拿点亮的那一枚逐次比
 * （`expect(floating.width).toBeLessThanOrEqual(CAPSULE_WIDEST)`）——哪天胶囊长过了这个
 * 上界，那一族当场红，而不是让碰撞判据按一个偏窄的框算出「没盖住」。
 */
export const CAPSULE_WIDEST = 440;

/**
 * 胶囊本体那一串类。
 *
 * **导出是给判据用的**：阈值和这一串类都归它管，e2e 那边读产品这一份、不在自己那边抄
 * ——抄一份的话量的就是判据自己那一份，产品改了它看不见（2026-09-20 实测过：把阈值调低
 * 到 1200，照抄 1280 的那一族照绿）。
 *
 * ~~判据只能自己把这一串类渲染出来量，因为点不亮真的那一枚。~~ **这半句 2026-09-20 作废**：
 * `startGatedWorld()` 就是那套「页面开着时收到提议」的桩，胶囊点得亮，样子那一条量的已经
 * 是页面上真的那一枚了。
 */
export const CAPSULE_BODY_CLASS =
  "flex max-w-full items-center gap-1 overflow-hidden rounded-full border border-[#dbd0c2] bg-white px-2.5 py-1 text-[14px] text-[#6b6157] shadow-[0_10px_28px_rgba(73,58,43,0.18)] transition-colors duration-300 motion-reduce:transition-none";

/*
  ~~「全部处理完」/ 已采纳那一枚 `CAPSULE_DONE_BODY_CLASS`（底 `#eef7f0`、描边 `#b7d9bf`、投影 `rgba(47,107,65,0.2)`，正文 diff 新增绿那一色系）、
  已拒绝那一枚 `CAPSULE_REJECTED_BODY_CLASS`（底 `#fbf2f2`、描边 `#e9c9c9`、投影 `rgba(156,76,76,0.16)`，删除色那一色系）、失效那一枚
  `CAPSULE_FAILED_BODY_CLASS`（底 `#f2f1ef`、描边 `#d8d3cc`，暖灰；被顶掉 / 过期 / 旧的撤回也归它）~~——三套写死的色值换成从墨点色取
  （`capsuleInkStyle`）：作者 2026-09-28 把墨点改了色（已拒绝深灰、失败偏红……），胶囊还是那三套的话，已拒绝在墨点上是灰、在胶囊上是红，
  失败正好反过来。作者 09-29：「跟，但是待处理的是现在默认颜色，不跟着换；其他的都跟着变」。
*/

/**
 * 按状态整枚换色的那几枚：形状和 `CAPSULE_BODY_CLASS` 逐字一样，只去掉颜色那三格（描边色、底色、投影）——三格由 `capsuleInkStyle` 按
 * 那一档的墨点色给。胶囊纵向只剩 1px 余量（上面那张表），换色时长高一点就盖住世界观页的「回到此刻」，所以形一格不动。
 *
 * **待处理（平常那一枚）不走这里**：照旧 `CAPSULE_BODY_CLASS`，白底，一个字节不变（作者 09-29：「待处理的是现在默认颜色，不跟着换」）。
 */
export const CAPSULE_INK_BODY_CLASS =
  "flex max-w-full items-center gap-1 overflow-hidden rounded-full border px-2.5 py-1 text-[14px] text-[#6b6157] transition-colors duration-300 motion-reduce:transition-none";

/**
 * 胶囊那三格各取墨点色的几成：底 0.16、描边 0.5（都是混进白底、不透明——胶囊浮在正文上，半透明会透出底下的字，`inkWash`），投影
 * 0.2（`inkTint`）。底要淡：胶囊上的字（`#6b6157`）在最深那一档（已拒绝的深灰）上对比度 4.8，其余几档 5.0–5.6。
 */
export const CAPSULE_WASH = 0.16;
export const CAPSULE_EDGE = 0.5;
export const CAPSULE_GLOW = 0.2;

/** 这一档那一枚的颜色三格（全部处理完用已采纳那一档）。 */
export function capsuleInkStyle(status: CardStatus): { backgroundColor: string; borderColor: string; boxShadow: string } {
  return {
    backgroundColor: inkWash(status, CAPSULE_WASH),
    borderColor: inkWash(status, CAPSULE_EDGE),
    boxShadow: `0 10px 28px ${inkTint(status, CAPSULE_GLOW)}`,
  };
}

/**
 * 「退出 live mode」那一颗。平常是次级动作（浅底 + 描边，见 `LiveCapsule.tsx` 那一颗上的注释）；**全部处理完之后它就是作者下一步
 * 该按的那一颗**，顺势成为整枚里最醒目的：实心、白字。
 *
 * 实心那一份的颜色跟着「完成」走——完成那一枚现在是已采纳墨点色，这一颗就是已采纳墨点色压深四成（`inkShade`，`#556259`，白字对比度
 * 6.4；墨点色本身太浅，白字只有 2.6），悬停压深五成（`#47524a`，白字 8.2）。~~实心的新增字色 `#2f6b41` 底，悬停 `#275a37`~~——那是旧的完成绿。
 *
 * 形同平常那一颗：两份只差颜色那几格，大小、内边距、字号一格不动（它是胶囊里最高的一格，长高就是整枚长高）。颜色走 CSS 变量
 * （`exitButtonInkStyle`），悬停那一档才接得上。
 */
export const EXIT_BUTTON_CLASS =
  "ml-1 shrink-0 rounded-full border border-[#d6cbbc] bg-[#efe8de] px-3 py-1 text-[13px] font-medium text-[#4f463d] transition-colors hover:border-[#c8bba8] hover:bg-[#e5dccf]";
export const EXIT_BUTTON_DONE_CLASS =
  "ml-1 shrink-0 rounded-full border border-[var(--exit-ink)] bg-[var(--exit-ink)] px-3 py-1 text-[13px] font-medium text-white transition-colors hover:border-[var(--exit-ink-hover)] hover:bg-[var(--exit-ink-hover)]";
export const EXIT_INK_SHADE = 0.4;
export const EXIT_INK_SHADE_HOVER = 0.5;

/** 全部处理完时那一颗实心退出钮的两个颜色（`EXIT_BUTTON_DONE_CLASS` 读的那两个变量）。 */
export function exitButtonInkStyle(): Record<"--exit-ink" | "--exit-ink-hover", string> {
  return { "--exit-ink": inkShade("adopted", EXIT_INK_SHADE), "--exit-ink-hover": inkShade("adopted", EXIT_INK_SHADE_HOVER) };
}

/**
 * 胶囊外面那一层：浮着 / 占一行两种。
 *
 * **`items-start` 不是可有可无的那一笔。** 浮着那一支把这一层压成 `h-0`（位置不变、
 * 不再占高度），而 flex 子项默认 `align-items: stretch`——在一个 0 高的容器里，那就是
 * 把胶囊拉成 **0 高**。2026-09-20 作者看到的「很细的描边片、样子没撑起来」就是它：
 * 实测占一行时 34px、压成 h-0 之后 **10px**、加上 `items-start` 回到 34px。
 * 白底和投影一直都在，只是只有 10px 可发挥。
 *
 * **层级**（`layers.ts` 的 `LAYER`，CONTROL 09-30 定：浮窗压在 live 胶囊上面，但在所有临时弹出的东西下面）：
 *
 * - 浮着：平时 `dock`——压着页面、在浮窗底下（~~`z-40`，浮窗 `z-[25]` 在它底下~~：浮窗右上角的 ↗ 挪到胶囊底下就点不到）。
 * - 占一行：平时不带层级，它就是页面里的一行。
 * - **`raised`（胶囊底下此刻弹着东西：批阅框、拖动条、进度 / 停下那一句）：两种都整层抬到 `popup`**，压着浮窗。弹的那几样长在这一层
 *   里面，这一层带着层级就自成层叠上下文，里面的东西跑不出它那一档——只能连胶囊一起抬，收了再落回去。
 */
export function capsuleShellClass(floats: boolean, raised = false): string {
  return floats
    ? `pointer-events-none relative ${raised ? LAYER.popup : LAYER.dock} flex h-0 shrink-0 items-start justify-center overflow-visible px-10`
    : `${raised ? `relative ${LAYER.popup} ` : ""}flex shrink-0 justify-center px-10 pb-2 pt-3`;
}
