/**
 * 胶囊那一枚的**布局常量**，单独一个模块。
 *
 * 为什么不放在 `LiveCapsule.tsx` 里：e2e 那一侧要读它（判据不能在自己那边抄一份——
 * 抄的那一份看不见产品改了，2026-09-20 实测过：把产品阈值调低到 1200，照抄 1280 的那
 * 一族照绿）。而从 e2e 去 import 一个 `.tsx` 要给 e2e 的 tsconfig 开 JSX，还会把
 * `import.meta.env` 那一串依赖一起拖进来。这个文件没有 JSX、没有依赖，两边都 import 得动。
 */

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

/**
 * 「全部处理完」那一枚（作者 2026-09-27：「live mode 全部完成后，胶囊颜色可以变绿色表示已经可以结束」；判据是会话的
 * `liveNav.done`）。**停在一条已采纳的条目上时也用这一套**（`liveNav.status` 是已采纳，作者 2026-09-27：「显示已同意的条目时badge不是添加一个
 * 新的「已应用的小气泡」，而是整个badge变绿，就像全局完成时候的那个badge背景变绿一样」）——同一组常量，不另起一套；那时退出钮照旧
 * 平常样子（`EXIT_BUTTON_DONE_CLASS` 只给全部处理完）。
 *
 * **只换颜色，形一格不动**：除了 `border` / `bg` / 投影那三格，和上面 `CAPSULE_BODY_CLASS` 逐字一样——胶囊纵向只剩 1px 余量
 * （上面那张表），换色时长高一点就盖住世界观页的「回到此刻」。
 *
 * 颜色和正文 diff 的新增绿同一色系（`diff.ts` 的 `markClass("added")`：底 `#dff0e2`、字 `#2f6b41`），但要读成「完成了」，
 * 不是又一处「新增」，所以比新增那一档**更淡**、不刺眼：
 *
 * | 格 | 平常 | 全部处理完 |
 * |---|---|---|
 * | 底 | `#ffffff` | `#eef7f0`（新增底 `#dff0e2` 再淡一档） |
 * | 描边 | `#dbd0c2` | `#b7d9bf` |
 * | 投影 | `rgba(73,58,43,0.18)` | `rgba(47,107,65,0.2)`（新增字色 `#2f6b41` 那一色） |
 *
 * 底色的切换带一段 300ms 的淡入淡出（`transition-colors`，减少动态效果时不动）：最后一条一处理完就整枚闪成绿的，读起来像出了事。
 */
export const CAPSULE_DONE_BODY_CLASS =
  "flex max-w-full items-center gap-1 overflow-hidden rounded-full border border-[#b7d9bf] bg-[#eef7f0] px-2.5 py-1 text-[14px] text-[#6b6157] shadow-[0_10px_28px_rgba(47,107,65,0.2)] transition-colors duration-300 motion-reduce:transition-none";

/**
 * 停在一条**已拒绝**的条目上（还没全部处理完）：整枚淡红（作者 2026-09-27：「已拒绝的也是显示成淡红色的，失效显示成淡灰色的，不再显示
 * 状态小签」）。和正文 diff 的删除色同一色系（`diff.ts` 的 `markClass("removed")`：底 `#f6e0e0`、字 `#9c4c4c`），比删除那一档更淡，
 * 读成「这一条放弃了」，不是警告。形同 `CAPSULE_BODY_CLASS`，只换颜色那三格：
 *
 * | 格 | 取值 |
 * |---|---|
 * | 底 | `#fbf2f2`（删除底 `#f6e0e0` 再淡一档） |
 * | 描边 | `#e9c9c9` |
 * | 投影 | `rgba(156,76,76,0.16)`（删除字色 `#9c4c4c` 那一色） |
 */
export const CAPSULE_REJECTED_BODY_CLASS =
  "flex max-w-full items-center gap-1 overflow-hidden rounded-full border border-[#e9c9c9] bg-[#fbf2f2] px-2.5 py-1 text-[14px] text-[#6b6157] shadow-[0_10px_28px_rgba(156,76,76,0.16)] transition-colors duration-300 motion-reduce:transition-none";

/**
 * 停在一条**失效**的条目上（失败：定位不住 / 目标没了；另外被顶掉、过期、旧的撤回那几档也归这一套）：整枚淡灰（作者 2026-09-27，同上）。
 * 灰取纸面那一路的暖灰，和胶囊平常的暖白、米色描边一家，不用冷灰：
 *
 * | 格 | 取值 |
 * |---|---|
 * | 底 | `#f2f1ef` |
 * | 描边 | `#d8d3cc` |
 * | 投影 | `rgba(73,58,43,0.12)`（平常那一份 0.18 的投影再淡一档） |
 */
export const CAPSULE_FAILED_BODY_CLASS =
  "flex max-w-full items-center gap-1 overflow-hidden rounded-full border border-[#d8d3cc] bg-[#f2f1ef] px-2.5 py-1 text-[14px] text-[#6b6157] shadow-[0_10px_28px_rgba(73,58,43,0.12)] transition-colors duration-300 motion-reduce:transition-none";

/**
 * 「退出 live mode」那一颗。平常是次级动作（浅底 + 描边，见 `LiveCapsule.tsx` 那一颗上的注释）；**全部处理完之后它就是作者下一步
 * 该按的那一颗**，顺势成为整枚里最醒目的：实心的新增字色 `#2f6b41` 底、白字，悬停深一档 `#275a37`。
 *
 * 同 `CAPSULE_DONE_BODY_CLASS`：两份只差颜色那几格，大小、内边距、字号一格不动（它是胶囊里最高的一格，长高就是整枚长高）。
 */
export const EXIT_BUTTON_CLASS =
  "ml-1 shrink-0 rounded-full border border-[#d6cbbc] bg-[#efe8de] px-3 py-1 text-[13px] font-medium text-[#4f463d] transition-colors hover:border-[#c8bba8] hover:bg-[#e5dccf]";
export const EXIT_BUTTON_DONE_CLASS =
  "ml-1 shrink-0 rounded-full border border-[#2f6b41] bg-[#2f6b41] px-3 py-1 text-[13px] font-medium text-white transition-colors hover:border-[#275a37] hover:bg-[#275a37]";

/**
 * 胶囊外面那一层：浮着 / 占一行两种。
 *
 * **`items-start` 不是可有可无的那一笔。** 浮着那一支把这一层压成 `h-0`（位置不变、
 * 不再占高度），而 flex 子项默认 `align-items: stretch`——在一个 0 高的容器里，那就是
 * 把胶囊拉成 **0 高**。2026-09-20 作者看到的「很细的描边片、样子没撑起来」就是它：
 * 实测占一行时 34px、压成 h-0 之后 **10px**、加上 `items-start` 回到 34px。
 * 白底和投影一直都在，只是只有 10px 可发挥。
 */
export function capsuleShellClass(floats: boolean): string {
  return floats
    ? "pointer-events-none relative z-40 flex h-0 shrink-0 items-start justify-center overflow-visible px-10"
    : "flex shrink-0 justify-center px-10 pb-2 pt-3";
}
