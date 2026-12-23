import type { ButtonHTMLAttributes, ReactNode } from "react";

const glyphs: Record<string, string> = {
  book: "▥",
  write: "✎",
  plan: "⌘",
  // 放大镜、齿轮、时钟、文件四个 12-23 起画出来（`drawnGlyphs`，UIPOLISH 2），这里的字只在画的那一张缺了时兜底。
  search: "⌕",
  settings: "⚙",
  plus: "+",
  arrow: "↗",
  back: "←",
  forward: "→",
  close: "×",
  more: "···",
  clock: "◷",
  history: "↺",
  spark: "✦",
  link: "⌁",
  check: "✓",
  filter: "≡",
  file: "▤",
  export: "⇩",
  import: "⇧",
  target: "⊙",
  note: "▱",
  /*
   * 正文按钮条那四颗（`ManuscriptToolbar`）2026-09-09 图标化时加的。
   *
   * ~~撤销 / 重做用半圆箭头 `↶` `↷`~~——作者 10-07：「所有undo和redo的tool icon换个比例正常一点的，现在的太丑了」（那两个字符
   * 在字体里又扁又偏）。改成画的，见下面 `drawnGlyphs` 的 `undo` / `redo`。不用 `history` 那个 `↺` 的理由照旧：`↺` 在创作页上已经
   * 是「重置上下文清单 / 退回默认时点」的记号。
   * ~~复制 / 粘贴这一对刻意同族（都在 Misc Math Symbols-B 里）：两个方块并排是「多出
   * 一份」，方块套方块是「放进去」，读法互为对照；分属两个字块的话字体缺一个就只缺
   * 一个，两颗按钮里会有一颗是空框。~~——作者 10-29（「icon也用新的」）：复制换成各处那一颗 `CopyButton` 的两个叠着的圆角方块，粘贴照
   * 同一种画法画（`PasteIcon`，同在 `CopyButton.tsx`），`copy` ⧉ / `paste` ⧈ 两个字符没人用了，一起拿掉。
   */
  /*
   * 排版设置那一颗（`ManuscriptToolbar`，2026-09-20）。**这一个是汉字，不是符号**：
   * 这张表里没有一个记号读得出「排版」，现编一个作者得先猜（同一条理由写在这张表
   * 上面那一段）。而「字」正是这颗按钮要调的东西——字体、字号、缩进，全是字。
   */
  typography: "字",
  /*
   * 协作输入框那颗发送（`CollabThread` 的 `Composer`）2026-09-11 图标化时加的。形状是
   * 作者点名的：「发送按钮改为 发送 (向上箭头）icon」。
   *
   * 不复用 `import` 那个 `⇧`：意思不同是一层，更要紧的是 `⇧` 就是 Shift 键的记号，而
   * 这颗按钮左边那个输入框里 **Shift+Enter 是换行**——同一个框边上印一个 Shift，读起来
   * 像「按它换行」，正好说反了。
   *
   * 撞记号的账照实记：创作页上还有两处裸写的 `↑`——章内查找的「上一处」
   * （`FindReplaceBar.tsx`）和故事计划页节点卡上「回到上一层」（`VariantA.tsx`）。前者
   * 和这颗在同一屏上。形状是作者定的，没法换一个字符躲开；这颗靠的是它长在输入框那颗
   * 白胶囊里、深底圆钮，和查找条那一排浅色小按钮不在一处。
   */
  send: "↑",
  /*
   * 底栏输入框上方那条引用（`CollabThread` 的 `Composer`，作者 2026-09-12）。形状照作者配的
   * 那张图：一个 `↳` 打头，后面是引号括起来的那段字。别处没有用 `↳` 的地方，不和谁撞义。
   */
  quote: "↳",
  /*
   * 提议卡首行「提议类型」那个 badge 打头的记号（作者 2026-09-23：「提议类型的 badge 开头加对应 icon，提升观感」）。七类里四类
   * 借已有的——正文 `write`（✎，同「创作」）、计划节点 `plan`（⌘，同「故事计划」）、参考资料 `book`（▥）、时间线 `clock`（◷，同
   * 「过程」里读时间轴那一步）——同一样东西在各处是同一个记号。剩下三个这里补：大纲（章、卷、章纲卷纲；~~章、节拍~~）一叠横线 `☰`；
   * 写作守则 `§`（条款的记号）；设定卡画出来（见下面 `card`），字符里没有一张卡片。节拍 2026-09-27 单成一类，也画出来（见下面 `beat`）。
   */
  outline: "☰",
  rule: "§",
};

/*
 * 画出来的那几个，不是字。
 *
 * `world` 从前是 `◌`（虚线圆）——作者 2026-09-14 在顶栏上点名：「「世界观」的图标 ◌ 换成地球，
 * 或别的更像世界观的图标，和旁边几个图标同一风格。」字符里没有能用的地球：🌐🌍 是彩色 emoji，
 * 和旁边单色的 ✎ ⌘ 不是一家；`♁` / `⊕` 是天文符号，读起来是「加号」或「十字架」。所以画一个：
 * 一个圆、一道经线椭圆、一道赤道——描边、`currentColor`、`1em` 见方，跟着同一个 `className`
 * 走字号和颜色，站在 ✎ ⌘ 旁边笔画粗细差不多。
 */
const drawnGlyphs: Record<string, ReactNode> = {
  /*
   * 放大镜、齿轮、时钟、文件、回到此刻（通读清单 12-22 第 15 条，单子 UIPOLISH 2）：~~`⌕` `⚙` `◷` `▤` `⟳` 五个字符~~——字体里本来就画得小，
   * 同一个字号下墨只占框的一半上下（`shots/30-toolbar.png`、`33-plan.png`），看不清。改成画的，规格同这一族（viewBox 16、stroke 1.4、圆头圆角、
   * `1em` 见方），图形占满同样大小的框：放大镜、钟面、文件都画到 2–14 那一圈，同旁边图标栏那几颗。名字照旧（`search` / `settings` / `clock` /
   * `file`，画的排在字的前面，`Glyph` 先找这一张），用到它们的地方不用改；`refresh` 是新起的，给原来裸写 `⟳` 的那两处（时间轴「此刻」、时间轨「回到此刻」）。
   * 时钟和图标栏「历史」（`railHistory`）分得开：历史那一颗带逆时针箭头、钟面开口；这一颗是整圈钟面。
   */
  search: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="search" className="h-[1em] w-[1em]">
      <circle cx="7" cy="7" r="4.6" />
      <path d="M10.4 10.4l3.4 3.4" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="settings" className="h-[1em] w-[1em]">
      <path d="M6.26 3.64 6.67 1.74h2.66l.41 1.9 1.17.67 1.84-.6 1.34 2.32-1.44 1.3v1.34l1.44 1.3-1.34 2.32-1.84-.6-1.17.67-.41 1.9H6.67l-.41-1.9-1.17-.67-1.84.6-1.34-2.32 1.44-1.3V7.33L1.91 6.03l1.34-2.32 1.84.6z" />
      <circle cx="8" cy="8" r="2" />
    </svg>
  ),
  clock: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="clock" className="h-[1em] w-[1em]">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.6V8l2.4 1.6" />
    </svg>
  ),
  file: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="file" className="h-[1em] w-[1em]">
      <rect x="2.8" y="2" width="10.4" height="12" rx="1.6" />
      <path d="M5.4 5.6h5.2M5.4 8.2h5.2M5.4 10.8h3.2" />
    </svg>
  ),
  refresh: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="refresh" className="h-[1em] w-[1em]">
      <path d="M13.2 8A5.2 5.2 0 1 1 11.6 4.3" />
      <path d="M13 1.9v2.8h-2.8" />
    </svg>
  ),
  /*
   * 又画掉七个（单子 UIPOLISH 返修 3）：~~`▥` `⌘` `⊙` `▱` `⌁` `☰` `✦`~~ 同样偏小。规格同上面这一族。名字照旧，用到它们的地方不用改。
   * - `outline`（大纲那一类：章纲、卷卡）画成带圆点的三行，和浮窗目录那颗三道等长细线的 `menu` 分得开（`menu` 头上那一段说的就是这一件）。
   * - `spark`：形状照旧是四角星，只是画出来（~~「✦ 那一颗仍旧是 ✦：那是作者在正文里认得的那个记号」~~——正文里那个 ✦ 小标记 2026-09-12 已经撤了）。
   * - **`history` 的 ↺ 不动**：作者 11-16（exp EXP-BATCH34）点名用过它——「那个 ↺ 挪到了时间点那一行的最后……在箭头后面的一定距离后有 ↺」。
   */
  book: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="book" className="h-[1em] w-[1em]">
      <rect x="3" y="2" width="10" height="12" rx="1.6" />
      <path d="M5.6 2v12M7.8 5.4h3M7.8 8h3" />
    </svg>
  ),
  plan: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="plan" className="h-[1em] w-[1em]">
      <path d="M2.6 3.8h3.6M2.6 12.2h3.6M6.2 3.8v8.4M6.2 8h3.6" />
      <circle cx="11.8" cy="8" r="1.8" />
    </svg>
  ),
  target: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="target" className="h-[1em] w-[1em]">
      <circle cx="8" cy="8" r="5.8" />
      <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  ),
  note: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="note" className="h-[1em] w-[1em]">
      <path d="M3 3.6A1.6 1.6 0 0 1 4.6 2h6.8A1.6 1.6 0 0 1 13 3.6v6.6L9.2 14H4.6A1.6 1.6 0 0 1 3 12.4z" />
      <path d="M13 10.2H10a.8.8 0 0 0-.8.8V14" />
    </svg>
  ),
  link: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="link" className="h-[1em] w-[1em]">
      <path d="M6.6 9.4l2.8-2.8" />
      <path d="M7.6 4.4l1-1a2.6 2.6 0 0 1 3.7 3.7l-1 1" />
      <path d="M8.4 11.6l-1 1a2.6 2.6 0 0 1-3.7-3.7l1-1" />
    </svg>
  ),
  outline: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="outline" className="h-[1em] w-[1em]">
      <path d="M6 4h7.4M6 8h7.4M6 12h7.4" />
      <circle cx="3.2" cy="4" r=".9" fill="currentColor" stroke="none" />
      <circle cx="3.2" cy="8" r=".9" fill="currentColor" stroke="none" />
      <circle cx="3.2" cy="12" r=".9" fill="currentColor" stroke="none" />
    </svg>
  ),
  spark: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="spark" className="h-[1em] w-[1em]">
      <path d="M8 2.2c.5 3.3 2.5 5.3 5.8 5.8-3.3.5-5.3 2.5-5.8 5.8-.5-3.3-2.5-5.3-5.8-5.8 3.3-.5 5.3-2.5 5.8-5.8z" />
    </svg>
  ),
  /*
   * 最左边图标栏那十一个（作者 11-14 批的左侧导航，单子 order-left-rail；图形照 exp 原型 `proto-rail4.mjs` 的 `I` 那一段）：书架 左箭头、
   * 正文 笔、故事线 两条交织的线、大纲 缩进列表、时间轴 竖线两节点、时序图 坐标轴折线、设定卡 叠卡、参考资料 翻开的书、浮窗 两个叠窗、
   * 设置 滑块、更多 三点。规格同这一组别的（viewBox 16、stroke 1.4、圆头圆角）。
   * 时间轴那两个节点是空心圈：~~原型拿图标栏底色填圈、竖线从圈底下穿过~~——那一项选中时是白底、悬停时是半透明白，填一种底色总有一种不对；
   * 改成竖线在两个圈那里断开，什么底上都一样。
   */
  railBack: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-back" className="h-[1em] w-[1em]">
      <path d="M9.6 3.4 5 8l4.6 4.6" />
      <path d="M5.4 8h7.2" />
    </svg>
  ),
  railWrite: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-write" className="h-[1em] w-[1em]">
      <path d="M10.6 2.7l2.7 2.7-7.4 7.4-3.4.7.7-3.4z" />
      <path d="M9.2 4.1l2.7 2.7" />
    </svg>
  ),
  railLines: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-lines" className="h-[1em] w-[1em]">
      <path d="M2.4 4.6h2.9c2.2 0 3.2 6.8 5.4 6.8h2.9" />
      <path d="M2.4 11.4h2.9c2.2 0 3.2-6.8 5.4-6.8h2.9" />
    </svg>
  ),
  railOutline: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-outline" className="h-[1em] w-[1em]">
      <path d="M6 4h7.6" />
      <path d="M8 8h5.6" />
      <path d="M8 12h5.6" />
      <circle cx="3.3" cy="4" r=".9" fill="currentColor" stroke="none" />
      <circle cx="5.3" cy="8" r=".9" fill="currentColor" stroke="none" />
      <circle cx="5.3" cy="12" r=".9" fill="currentColor" stroke="none" />
    </svg>
  ),
  railTimeline: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-timeline" className="h-[1em] w-[1em]">
      <path d="M4.6 2.4v.9M4.6 6.3v3.4M4.6 12.7v.9" />
      <circle cx="4.6" cy="4.8" r="1.5" />
      <circle cx="4.6" cy="11.2" r="1.5" />
      <path d="M8 4.8h5.6" />
      <path d="M8 11.2h4" />
    </svg>
  ),
  railChart: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-chart" className="h-[1em] w-[1em]">
      <path d="M2.6 2.6v10.8h10.8" />
      <path d="M5 10.6l2.6-3.4 2.2 1.8 3-4.4" />
    </svg>
  ),
  railCards: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-cards" className="h-[1em] w-[1em]">
      <rect x="2.6" y="4.4" width="8.6" height="9.2" rx="1.6" />
      <path d="M5.2 2.4h7.2a1.2 1.2 0 0 1 1.2 1.2v7.4" />
      <path d="M4.8 8h4.2M4.8 10.6h2.8" />
    </svg>
  ),
  /** 「智能体 · 协作」（作者 11-15 批，单子 order-tabs 第 3 节：机器人图标，线条规格同这一族）；协作标签上也是它。 */
  railBot: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-bot" className="h-[1em] w-[1em]">
      <rect x="2.8" y="5" width="10.4" height="7.8" rx="2.2" />
      <path d="M8 5V2.8M6.6 2.6h2.8" />
      <path d="M6 8.6v.6M10 8.6v.6M6.4 11h3.2" />
      <path d="M1.6 8v2.2M14.4 8v2.2" />
    </svg>
  ),
  /** 「侧栏」（作者 11-15 批，单子 order-tabs 第 3 节：汉堡图标）：收起 / 展开列表栏。 */
  railSidebar: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-sidebar" className="h-[1em] w-[1em]">
      <path d="M2.6 4h10.8M2.6 8h10.8M2.6 12h10.8" />
    </svg>
  ),
  railBook: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-book" className="h-[1em] w-[1em]">
      <path d="M2.6 3.4c1.9-.8 3.7-.6 5.4.8 1.7-1.4 3.5-1.6 5.4-.8v9.4c-1.9-.8-3.7-.6-5.4.8-1.7-1.4-3.5-1.6-5.4-.8z" />
      <path d="M8 4.2v9.4" />
    </svg>
  ),
  /*
    历史：带逆时针箭头的钟（作者 11-15「历史在浮窗的上面；正文按钮上的▤：改成历史时间的icon」，exp 原型 `rail5-inject.mjs` 的 I.history）。图标栏「历史」、
    正文按钮条「本章历史」同一个。
  */
  railHistory: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-history" className="h-[1em] w-[1em]">
      <path d="M3.3 5.4A5.3 5.3 0 1 1 2.7 8.3" />
      <path d="M2.9 2.8v2.8h2.8" />
      <path d="M8 5.1v3.1l2.1 1.4" />
    </svg>
  ),
  /*
    调试：一只小虫子（单子 order-debug-mode 第 1 节「小虫子或终端那一类线条图标，同 ui.tsx 规格」）——身子一个竖着的圆角块、中间一道缝，头一道弧、两根触须，
    两边各三条腿。图标栏「调试」、设置里「开发者」那一类同一个。
  */
  railDebug: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-debug" className="h-[1em] w-[1em]">
      <rect x="5" y="5.8" width="6" height="7.8" rx="3" />
      <path d="M6.3 5.9a1.7 1.7 0 0 1 3.4 0" />
      <path d="M6.7 4.2 5.8 2.7M9.3 4.2l.9-1.5" />
      <path d="M8 8.2v5.2" />
      <path d="M5 7.4 3 6.4M5 9.7H2.6M5 12l-2 1.1M11 7.4l2-1M11 9.7h2.4M11 12l2 1.1" />
    </svg>
  ),
  /*
    标签组两头那两颗（作者 11-16 看第二期截图：「原来原型里面标签页的折叠按钮很好看，现在改成最小化按钮不好看了，请改回去。最大化同理」，order-tabs2-fixups ③F）：
    「侧边面板」样子——一个方框 + 靠一侧一道竖条 + 一个小箭头。图形照 exp 原型 `proto-tabs.mjs` 的 `minL` / `minR` / `maxR`（`maxL` 是 `maxR` 左右翻过来）。
    `groupFoldLeft`：左组最左那一颗（收起左组，箭头朝左）；`groupFoldRight`：右组最右那一颗；`groupUnfoldLeft` / `groupUnfoldRight`：收起以后那一条竖条最上面的「还原」。
  */
  groupFoldLeft: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="group-fold-left" className="h-[1em] w-[1em]">
      <rect x="2.5" y="3" width="11" height="10" rx="1.6" />
      <path d="M6 3v10" />
      <path d="M10.6 6.4 9 8l1.6 1.6" />
    </svg>
  ),
  groupFoldRight: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="group-fold-right" className="h-[1em] w-[1em]">
      <rect x="2.5" y="3" width="11" height="10" rx="1.6" />
      <path d="M10 3v10" />
      <path d="M5.4 6.4 7 8l-1.6 1.6" />
    </svg>
  ),
  groupUnfoldLeft: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="group-unfold-left" className="h-[1em] w-[1em]">
      <rect x="2.5" y="3" width="11" height="10" rx="1.6" />
      <path d="M6 3v10" />
      <path d="M9 6.4 10.6 8 9 9.6" />
    </svg>
  ),
  groupUnfoldRight: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="group-unfold-right" className="h-[1em] w-[1em]">
      <rect x="2.5" y="3" width="11" height="10" rx="1.6" />
      <path d="M10 3v10" />
      <path d="M7 6.4 5.4 8 7 9.6" />
    </svg>
  ),
  railWindows: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-windows" className="h-[1em] w-[1em]">
      <rect x="2.4" y="5.4" width="8.2" height="8.2" rx="1.5" />
      <path d="M5.4 5.4V3.6a1.2 1.2 0 0 1 1.2-1.2h5.8a1.2 1.2 0 0 1 1.2 1.2v5.8a1.2 1.2 0 0 1-1.2 1.2h-1.8" />
    </svg>
  ),
  railSliders: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-sliders" className="h-[1em] w-[1em]">
      <path d="M2.6 4.6h5.2M11.6 4.6h1.8" />
      <circle cx="9.7" cy="4.6" r="1.6" />
      <path d="M2.6 11.4h1.8M8.2 11.4h5.2" />
      <circle cx="6.3" cy="11.4" r="1.6" />
    </svg>
  ),
  railMore: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="rail-more" className="h-[1em] w-[1em]">
      <circle cx="3.6" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="12.4" cy="8" r="1" fill="currentColor" stroke="none" />
    </svg>
  ),
  /*
   * 停止回复（作者 2026-10-15：「发送消息后，发送栏的按钮变成停止，实装回答中停止功能，可以停止回复」）：协作输入框那颗发送键一轮在跑时换成它
   * （`CollabThread` 的 `Composer`）。画的是一个实心圆角方块，各家「停止」都是这个样子；~~字符 `■`~~：字体里大小、基线各家不一，坐在 `↑`
   * 那颗圆钮里会偏。`currentColor`、`1em` 见方、居中，同下面那几颗。
   */
  stop: (
    <svg viewBox="0 0 16 16" fill="currentColor" data-icon="stop" className="h-[1em] w-[1em]">
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.6" />
    </svg>
  ),
  /*
   * 作者自己拆章 / 合章（EXP-BATCH10 单 29）。字符里没有现成的：拆章画一页纸从中间一道虚线断成上下两截（正文工具条那一颗，「拆分章节」，~~「从光标处拆成两章」~~）；
   * 合章画上下两截之间一个朝里的小三角（章树那一行，「和下一章合并」）。描边、`currentColor`、`1em` 见方，粗细同撤销 / 重做（1.4）。
   */
  splitChapter: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="split-chapter" className="h-[1em] w-[1em]">
      <path d="M3.5 6.2V2.8h9v3.4" />
      <path d="M3.5 9.8v3.4h9V9.8" />
      <path d="M1.6 8h1.6M5.6 8h1.6M8.8 8h1.6M12.8 8h1.6" />
    </svg>
  ),
  mergeChapter: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="merge-chapter" className="h-[1em] w-[1em]">
      <path d="M3.5 5.2V2.4h9v2.8" />
      <path d="M3.5 10.8v2.8h9v-2.8" />
      <path d="M6 6.6 8 8.4l2-1.8" />
    </svg>
  ),
  /*
   * 撤销 / 重做（作者 10-07：「所有undo和redo的tool icon换个比例正常一点的，现在的太丑了」）。~~字符 `↶` `↷`~~：字体里又扁又偏、
   * 坐得比旁边的图标低，大小也随字体变。画的是常见那一对弯箭头：箭头头朝外、一道横线接一个半圆弯回来——撤销头朝左、重做头朝右，
   * **左右镜像**（同一条路径，重做那一颗翻过来画，两颗永远一样大）。描边、`currentColor`、`1em` 见方、上下左右居中，粗细、圆头圆角
   * 同大纲工具栏那几颗（提级 / 上移，1.4）；禁用时跟着按钮的 `opacity` 淡。三处（正文按钮条、大纲工具栏、live 胶囊）都走这一份。
   */
  undo: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="undo" className="h-[1em] w-[1em]">
      <path d="M6 9.4 2.6 6 6 2.6" />
      <path d="M2.6 6h7.1a3.7 3.7 0 0 1 0 7.4H7.4" />
    </svg>
  ),
  redo: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="redo" className="h-[1em] w-[1em]">
      <g transform="matrix(-1 0 0 1 16 0)">
        <path d="M6 9.4 2.6 6 6 2.6" />
        <path d="M2.6 6h7.1a3.7 3.7 0 0 1 0 7.4H7.4" />
      </g>
    </svg>
  ),
  /*
   * 底部协作栏收起之后那颗浮动按钮（`variants/CollabDock.tsx`）。作者 2026-09-18：「icon 为铅笔周围有一些小星星，pencil sparkling
   * representing artificial intelligence writing」。字符里没有：✎ 是单独一支笔（创作页顶栏已经在用，指「创作」），✦ 是单独一颗星
   * （「AI 辅助」那颗工具条按钮）；拼两个字符摆不出「星星围着笔」。所以画：一支斜着的笔（描边），周围三颗大小不一的四角星（实心
   * ——描边的小星在 1em 里糊成一个点）。笔画比 `world` 粗一档（1.4）、星比第一版大一圈：放在 44px 深底圆钮里按 24px 画，
   * 在 4 倍截图里对过，1.3 那一版的两颗小星已经认不出是星。
   */
  aiWrite: (
    <svg viewBox="0 0 16 16" fill="none" className="h-[1em] w-[1em]">
      <g stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round">
        <path d="M2.6 13.4l.8-3 5.6-5.6a1.4 1.4 0 0 1 2 0l.2.2a1.4 1.4 0 0 1 0 2l-5.6 5.6-3 .8z" />
        <path d="M8.2 5.6l2.2 2.2" />
      </g>
      <g fill="currentColor">
        <path d="M12.9 8.2l.62 1.68 1.68.62-1.68.62-.62 1.68-.62-1.68-1.68-.62 1.68-.62z" />
        <path d="M4.4 .9l.5 1.35 1.35.5-1.35.5-.5 1.35-.5-1.35-1.35-.5 1.35-.5z" />
        <path d="M13.4 1.1l.36.94.94.36-.94.36-.36.94-.36-.94-.94-.36.94-.36z" />
      </g>
    </svg>
  ),
  /*
   * 协作栏「过程」里「想了想」那一步（`agent/CollabRound.tsx` 的 `ThinkingStep`）。作者 2026-09-18：「想了想可以加个 thought bubble
   * 的 icon」。字符里没有单色的思考气泡（💭 是彩色 emoji，和同一列的 ≡ ▤ ✦ 不是一家），所以画：一个横着的椭圆泡（描边，粗细同
   * `world`），左下方拖两颗由大到小的圆点（实心——描边的小圆在 12px 里糊成一个点，同 `aiWrite` 的小星）。
   */
  thought: (
    <svg viewBox="0 0 16 16" fill="none" className="h-[1em] w-[1em]">
      <ellipse cx="9.4" cy="5.9" rx="6.2" ry="4.5" stroke="currentColor" strokeWidth="1.3" />
      <g fill="currentColor">
        <circle cx="4.2" cy="11.9" r="1.4" />
        <circle cx="1.5" cy="14.8" r="0.9" />
      </g>
    </svg>
  ),
  /*
   * 设定卡（提议类型 badge）：一张横放的卡片，上面两道字行。描边、`currentColor`、`1em` 见方，粗细同 `world`。字符里的 ▭ ▯ 在不同
   * 字体里宽窄差一倍，站在 ✎ ⌘ 旁边不像一家。
   */
  card: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" className="h-[1em] w-[1em]">
      <rect x="1.6" y="3.2" width="12.8" height="9.6" rx="1.6" />
      <path d="M4.2 6.6h7.6M4.2 9.4h4.8" strokeLinecap="round" />
    </svg>
  ),
  /*
   * 故事线（提议类型 badge，提议卡 fe-newkinds：故事线四类单成一类）。一条起伏的线、两头各一个节点——计划页上一条线就是一串节点
   * 挂在同一根线上。字符里的 〰 ∿ 在不同字体里粗细差得远、有的还是彩色，站在 ✎ ⌘ 旁边不像一家，所以画：描边、`currentColor`、
   * `1em` 见方，粗细同 `card`；两头的节点实心（描边的小圆在 11px 里糊成一个点，同 `thought`）。
   */
  storyline: (
    <svg viewBox="0 0 16 16" fill="none" className="h-[1em] w-[1em]">
      <path d="M2.6 11.2C5.2 11.2 5.4 4.8 8 4.8s2.8 6.4 5.4 6.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <g fill="currentColor">
        <circle cx="2.4" cy="11.2" r="1.5" />
        <circle cx="13.6" cy="11.2" r="1.5" />
      </g>
    </svg>
  ),
  /*
   * 节拍（提议类型 badge；作者 2026-09-27：「节拍proposal的badge也改成节拍，不要还叫大纲」）。三根高低不一的竖条，站在同一条底线上
   * ——一章里一拍接一拍、有起有落。字符里的 ♩ 是音符（读起来是「音乐」），▁▃▅ 这类块字在不同字体里高矮宽窄差得远，所以画：描边、
   * `currentColor`、`1em` 见方，粗细同 `card`，端头圆的（1em 里方头的短竖像三个点）。
   */
  beat: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="h-[1em] w-[1em]">
      <path d="M3.4 12.4V7.6M8 12.4V3.6M12.6 12.4V9.2" />
    </svg>
  ),
  /*
   * 「连同前面的一起同意」（~~「一次同意到这一条」~~，10-29 改名）（胶囊上紧跟在 ✓ 后面，作者 2026-09-27：「✓ 后面再加一个 重叠的 ✓ icon按钮（也就是 icon上有多个 ✓），表示从
   * 开始到现在的都一次性同意」）。两个勾叠在一起、往右错开：后一个的短笔压在前一个的长笔上。字符拼的 ✓✓ 在不同字体里挨得远近不一、
   * 有的还要占两格宽，所以画：描边、`currentColor`、`1em` 见方，粗细同 `aiWrite` 那支笔（1.4）；端头、拐角都圆，和旁边字符的 ✓ 站在一起不打架。
   */
  checkAll: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="h-[1em] w-[1em]">
      <path d="M0.9 8.6l2.6 2.7 5.2-6.6" />
      <path d="M5.6 8.6l2.6 2.7 5.2-6.6" />
    </svg>
  ),
  world: (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      className="h-[1em] w-[1em]"
    >
      <circle cx="8" cy="8" r="6.4" />
      <ellipse cx="8" cy="8" rx="2.7" ry="6.4" />
      <path d="M1.6 8h12.8" />
    </svg>
  ),
  /*
   * 正文界面那颗浮窗按钮（`variants/FloatWindows.tsx`；作者 2026-09-29：「icon是个窗口」）。线框：一个圆角框、上面一道标题栏。
   * 和 `aiWrite` 住在同一种深底圆钮里、按同样的 24px 画，所以粗细照它（1.4）。字符里的 ▭ ▢ 🗔 要么宽窄随字体变、要么是彩色 emoji。
   */
  floatWindow: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" className="h-[1em] w-[1em]">
      <rect x="1.8" y="2.6" width="12.4" height="10.8" rx="1.8" />
      <path d="M1.8 6.2h12.4" />
    </svg>
  ),
  /*
   * live mode 卡抬头上的「退出 live mode」（`variants/LiveHead.tsx`，2026-10-05 胶囊并进协作栏那张卡，一行里放不下「退出 live mode」
   * 五个字）：一扇门框、一支往外的箭头（各家「退出登录」的那个样子）。**不用 `close` 的 ×**：同一行上紧挨着「放弃」那颗 ✕，两个叉一个是
   * 「这一条不要」、一个是「整个 live 收掉」，作者得先猜。粗细同 `floatWindow`（1.4）。
   */
  exit: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="h-[1em] w-[1em]">
      <path d="M6.6 2.6H3.8a1.2 1.2 0 0 0-1.2 1.2v8.4a1.2 1.2 0 0 0 1.2 1.2h2.8" />
      <path d="M10.2 5l3 3-3 3" />
      <path d="M13.2 8H6.8" />
    </svg>
  ),
  /*
   * 胶囊条上「进入 live mode」那一颗（`variants/LiveHead.tsx` 的 `LiveBar`，作者 2026-10-15：「可以点击 进入 icon 按钮进入 livemode」）：`exit`
   * 那一扇门左右翻过来、箭头往里走（各家「登录」的那个样子），和退出那一颗一眼是一对。粗细同 `exit`。
   */
  enter: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="enter" className="h-[1em] w-[1em]">
      <path d="M9.4 2.6h2.8a1.2 1.2 0 0 1 1.2 1.2v8.4a1.2 1.2 0 0 1-1.2 1.2H9.4" />
      <path d="M6 5l3 3-3 3" />
      <path d="M9 8H2.6" />
    </svg>
  ),
  /*
   * 「提议列表」每一行最右边那一颗状态（`variants/LiveProgressCard.tsx`，作者 2026-10-15：「待处理列表中，最右侧点不够醒目，可以已经通过的显示
   * ✓ icon。拒绝的显示 错误 icon等」）。~~一颗墨点~~：待处理亮绿、已采纳灰绿，读起来正好反了。形状自己分得出（颜色照旧是各档的墨点色）：
   * 待处理一个空心圈（还没处理，不画结论）、已采纳 ✓、已拒绝 ✕、失败 !（圈里一道竖一个点）、已作废 / 已过期 ⊘、已撤回走 `undo`。
   * 比别的图标粗一档（1.8）：这几颗只有 10px 上下，1.4 细得看不清。
   *
   * 协作历史目录每一行「N 轮」后面那一排（每轮一颗，`agent/CollabHistory.tsx` 的 `RoundMarks`，作者 2026-10-19）也是这一套，另多一颗
   * `statusPartial`（见下面）。
   */
  statusPending: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" data-icon="status-pending" className="h-[1em] w-[1em]">
      <circle cx="8" cy="8" r="4.2" />
    </svg>
  ),
  statusAdopted: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" data-icon="status-adopted" className="h-[1em] w-[1em]">
      <path d="M3.2 8.6l3.1 3.1 6.5-7.4" />
    </svg>
  ),
  statusRejected: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" data-icon="status-rejected" className="h-[1em] w-[1em]">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  ),
  statusFailed: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" data-icon="status-failed" className="h-[1em] w-[1em]">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.8v3.8" />
      <path d="M8 11.2v0.1" />
    </svg>
  ),
  statusVoid: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" data-icon="status-void" className="h-[1em] w-[1em]">
      <circle cx="8" cy="8" r="5.6" />
      <path d="M4 12l8-8" />
    </svg>
  ),
  /*
   * 部分采纳（只给协作历史目录那一排用，`agent/CollabHistory.tsx` 的 `RoundMarks`；作者 2026-10-19：「这个东西也改成更通俗易懂的icon」）：
   * 一轮里采纳了一部分、其余收了口没采纳。提议列表里没有这一档（一条提议要么采纳了、要么没有），只有「一轮」才有「一部分」。
   *
   * 画的是批改作业的「**半对**」：一个 ✓（和 `statusAdopted` 同一笔），✓ 长的那一笔正中斜着划一小道「\」横穿过去——对了，只对了一部分。
   * 那一道不到长笔的一半（不算圆头约 4 个单位，长笔约 10）：再长，两道一交叉整颗就成了 ✕。和 ✓（已采纳）差的就是那一道，和 ✕（已拒绝）、
   * ⊘（未采纳）、空心圈（待处理）一眼分得开。粗细、圆头圆角同那几颗（1.8）。
   *
   * ~~画的是待处理那个空心圈、左半边填实：同一个圈，一半落定了——采纳了的那一半。不另画 ✓ 加点什么：✓ 已经是「全部采纳」，带个尾巴
   * 作者得先猜是「采纳了」还是「采纳了一半」~~——作者 2026-10-20：「部分采纳的icon改成半对，现在这种半圆icon让人误解」。半实心圈读不出
   * 「采纳了一部分」；「半对」是作者点名要的记号，批改作业里人人认得。
   */
  statusPartial: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" data-icon="status-partial" className="h-[1em] w-[1em]">
      <path d="M3.2 8.6l3.1 3.1 6.5-7.4" />
      <path d="M8.2 6.6l2.7 2.9" />
    </svg>
  ),
  /*
   * 协作栏里的「压缩」（长对话，单 33 第二步；作者原话「建议 （icon）压缩」）：中间一道横线、上下两支箭头朝它收（同各家「收起 / 压缩」那一枚）。
   * 粗细同 `undo` 那一对（1.4）。
   */
  compress: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="compress" className="h-[1em] w-[1em]">
      <path d="M8 1.8v4M5.8 3.8 8 6l2.2-2.2" />
      <path d="M8 14.2v-4M5.8 12.2 8 10l2.2 2.2" />
      <path d="M2.8 8h10.4" />
    </svg>
  ),
  /* 浮窗左上、列表每一行上的「最小化」：一道横线（同各家窗口的最小化）。粗细同 `floatWindow`。 */
  minimize: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" className="h-[1em] w-[1em]">
      <path d="M3.6 8h8.8" />
    </svg>
  ),
  /* 列表那一行最小化之后换成的「放大」（还原）：一个方框（同各家窗口的还原 / 最大化）。粗细同 `floatWindow`。 */
  restore: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" className="h-[1em] w-[1em]">
      <rect x="3.6" y="3.6" width="8.8" height="8.8" rx="1.4" />
    </svg>
  ),
  /*
   * 浮窗卡片区左上那颗开 / 收目录侧栏的（设计 §3「三道杠」、单子 F2 的「☰」）。**画出来，不用字符 ☰**：字符 ☰ 在这张表里已经是
   * `outline`（大纲那一类的记号，章纲 / 卷卡的小图标就是它），同一条工具栏上两个 ☰ 一个是「目录」一个是「章纲」，作者得先猜。
   * 画的是三道等长的细线（同各家的汉堡菜单），比 `outline` 那个实心的三爻细一档、疏一档。粗细同 `floatWindow`。
   */
  menu: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" className="h-[1em] w-[1em]">
      <path d="M2.8 4.2h10.4M2.8 8h10.4M2.8 11.8h10.4" />
    </svg>
  ),
  /*
   * 浮窗目录里笔记文件夹那一行打头的（作者 09-29：「笔记支持文件夹……可以多层次嵌套」）。线框：一个带左上小耳朵的夹子（同各家的文件夹）。
   * 字符里的 📁 🗀 要么是彩色 emoji、要么很多字体里没有；`file`（▤）已经是别的意思。粗细同 `floatWindow`。
   */
  folder: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" className="h-[1em] w-[1em]">
      <path d="M1.9 4.4c0-.7.5-1.2 1.2-1.2h3.1l1.5 1.6h5.2c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H3.1c-.7 0-1.2-.5-1.2-1.2z" />
    </svg>
  ),
  /*
   * 浮窗目录文件夹行、笔记行上那颗 20px 的「···」（改名 / 移到… / 删除）。**画出来，不用字符 `more`（···）**：那是三个 U+00B7，中文字体里
   * 每个占满 1em，10px 字号 + 收紧字距量出来还有 27px 宽，塞在 20px 的按钮里右边伸出 7px，压到侧栏右边线（CONTROL 09-30）。画的三个
   * 实心圆点（描边的小圆在 12px 里糊成一个点，同 `thought`）落在 `1em` 见方里，外框永远是那个方块。顶栏「作品菜单」那颗还用字符。
   */
  moreDots: (
    <svg viewBox="0 0 16 16" fill="currentColor" className="h-[1em] w-[1em]">
      <circle cx="3" cy="8" r="1.45" />
      <circle cx="8" cy="8" r="1.45" />
      <circle cx="13" cy="8" r="1.45" />
    </svg>
  ),
  /*
   * 「历史版本」列表里手动保存的那几行名字后面那枚小别针（H2a，作者 09-30；手动保存的「一直留着」）。一枚图钉的侧影：顶上一道帽、
   * 往下收窄再张开成底座、底下一根针。字符里的 📌 是彩色 emoji，和同一行的淡色小签不是一家；描边、`currentColor`、`1em` 见方，
   * 粗细同 `card`（1.3）。
   */
  pin: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" className="h-[1em] w-[1em]">
      <path d="M5.4 2h5.2M6.4 2v4.4L4 9.4h8L9.6 6.4V2M8 9.4v5" />
    </svg>
  ),
  /*
   * 「继续抽卡」（live mode 卡抬头上那一颗，`variants/LiveHead.tsx`；作者 2026-10-11：「笔的icon改为重试的icon」）。~~字符 ✎~~。画的是各家
   * 「重试 / 刷新」那个样子：顺时针绕将近一整圈的环，收尾处一个直角箭头。**和同一排上的「撤销」（`undo`）一眼分得开**（CONTROL 定：两颗
   * 可能同时在一排，长得像作者会按错）：那一颗是一道往左的钩（横线 + 半圈、头朝左，开口很大），这一颗是闭得差不多的一整个环、头在右上；
   * 也不是转圈（`Spinner`）——那个没有箭头、只在应用 / 放弃那两颗上出现。不用字符 `↻` / `⟳`：字体里大小、粗细随字体变，同 `undo` 那条
   * 理由。描边、`currentColor`、`1em` 见方，粗细同 `undo`（1.4）。
   */
  reroll: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="reroll" className="h-[1em] w-[1em]">
      <path d="M13.6 8.2a5.6 5.6 0 1 1-5.6-5.6c1.57 0 3.07.62 4.19 1.71L13.6 5.6" />
      <path d="M13.6 2.4v3.2h-3.2" />
    </svg>
  ),
  /*
   * 「放弃」（提议卡上那一颗、live 胶囊上那一颗和多选那一颗；作者 11-05：「放弃加上垃圾箱icon」）。~~胶囊上是字符 `✕`~~。画的是各家
   * 「删除」那只垃圾桶：一道桶盖、盖上一个提手、往下略收的桶身、桶身里两道竖纹。和同一排的「继续抽卡」（`reroll`，一整个环）、「撤销」
   * （`undo`，往左的钩）一眼分得开。描边、`currentColor`、`1em` 见方，粗细同 `reroll`（1.4）。
   */
  trash: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="trash" className="h-[1em] w-[1em]">
      <path d="M2.8 4.4h10.4" />
      <path d="M6.2 4.4V3.1a.9.9 0 0 1 .9-.9h1.8a.9.9 0 0 1 .9.9v1.3" />
      <path d="M4.3 4.4l.7 8.5a1.1 1.1 0 0 0 1.1 1h3.8a1.1 1.1 0 0 0 1.1-1l.7-8.5" />
      <path d="M6.7 6.9v4.4M9.3 6.9v4.4" />
    </svg>
  ),
  /*
   * 「看那一版」「看这一版」（提议卡上被替掉的那一条、版本卡组里收进前面那张卡的那一版；作者 11-05：「检查这个类似的按钮，没有加icon的……也添加
   * 对应的icon」）：去别处看那一处，同卡头右上角那颗 ↗（「在正文里看这一处」，那一颗是字符 `arrow`）。这里画：字符会进按钮的 `textContent`，
   * 按字找按钮的地方就多一个字。一道斜线、右上角一个直角。描边、`currentColor`、`1em` 见方，粗细同 `reroll`（1.4）。
   */
  jump: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="jump" className="h-[1em] w-[1em]">
      <path d="M4.6 11.4 11.2 4.8" />
      <path d="M6.2 4.6h5.2v5.2" />
    </svg>
  ),
  /*
   * 协作栏 live 那张卡上「多选」「全选」那两颗（`variants/LiveProgressCard.tsx`；作者 11-05 同上）。「多选」是一个勾上的方框（打开以后每一行前面
   * 出一个选择框）；「全选」是两个叠着的勾选框。~~全选用 ✓✓（`checkAll`）~~：那一颗在胶囊上是「连同前面的一起同意」，借来作全选，作者会以为
   * 点下去就采纳了。描边、`currentColor`、`1em` 见方，粗细同 `reroll`（1.4）。
   */
  checkbox: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="checkbox" className="h-[1em] w-[1em]">
      <rect x="2.6" y="2.6" width="10.8" height="10.8" rx="2" />
      <path d="M5.3 8.2l1.9 1.9 3.6-4.1" />
    </svg>
  ),
  checkboxAll: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="checkbox-all" className="h-[1em] w-[1em]">
      <path d="M5.4 2.4h6.6a1.6 1.6 0 0 1 1.6 1.6v6.6" />
      <rect x="2.4" y="5" width="8.6" height="8.6" rx="1.6" />
      <path d="M4.6 9.4l1.6 1.6 2.9-3.3" />
    </svg>
  ),
  /*
   * 协作栏和中间那一块之间那条线上的「交换」（`variants/ResizeHandle.tsx` 的 `CollabBoundary`；作者 2026-10-01：「中部再添加一个交换icon
   * 按钮」）。上一道往右、下一道往左，⇄。字符 ⇄ 在不同字体里箭头大小、两道的间距差得远，有的字体里两道挤成一团；画：描边、
   * `currentColor`、`1em` 见方，粗细同 `floatWindow`（1.4）。
   */
  swap: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="h-[1em] w-[1em]">
      <path d="M2.6 5.4h10.4M10.4 2.8l2.6 2.6-2.6 2.6" />
      <path d="M13.4 10.6H3M5.6 8l-2.6 2.6 2.6 2.6" />
    </svg>
  ),
  /*
   * 锁定（作者 10-21：「可以对卷、章节、节拍落锁……落锁后ai工具将在这些内容上面只读」）：各处那一行上的锁（`LockToggle`）。锁上那一颗
   * 锁身实心、锁梁合着；打开那一颗锁身描边、锁梁右脚抬起来；部分锁定（底下有锁、自己没锁）那一颗锁身描边、锁梁合着、中间一个点，
   * 画得比另两颗小一圈（`LockToggle` 里缩）。描边、`currentColor`、`1em` 见方，粗细同 `undo`（1.4）。不用字符 🔒 🔓：彩色表情、
   * 大小随字体变。
   */
  lock: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="lock" className="h-[1em] w-[1em]">
      <path d="M5.2 7.2V5.2a2.8 2.8 0 0 1 5.6 0v2" />
      <rect x="3.4" y="7.2" width="9.2" height="6.6" rx="1.4" fill="currentColor" />
    </svg>
  ),
  lockOpen: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="lock-open" className="h-[1em] w-[1em]">
      <path d="M5.2 7.2V5.2a2.8 2.8 0 0 1 5.5-.8" />
      <rect x="3.4" y="7.2" width="9.2" height="6.6" rx="1.4" />
    </svg>
  ),
  lockPartial: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="lock-partial" className="h-[1em] w-[1em]">
      <path d="M5.2 7.2V5.2a2.8 2.8 0 0 1 5.6 0v2" />
      <rect x="3.4" y="7.2" width="9.2" height="6.6" rx="1.4" />
      <circle cx="8" cy="10.5" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  ),
  /*
   * 三个模式那个下拉（`agent/ModeMenu.tsx`；作者 10-27：「不同模式请使用不同 icon」）。只读锁定用上面那把合上的锁；下面四个是这一处新画的，
   * 一个模式一个、四个两两不一样（vitest `ai-modes.test.tsx` 按 `data-icon` 认）：
   *
   * - `pen`：一支斜着的笔，「允许修改」第一层那一行。笔身同 `aiWrite` 那支的画法（笔尖朝左下、圆头笔帽、一道箍），不带星——`aiWrite` 在「过程」里
   *   是「交给正文模型写」那一步，借过来两处会读成同一件事。
   * - `penReview` / `penContinuous`：**同一支笔**（就是 `pen` 那一支），右下角一个实心小点分两档——「正文需复核」暖黄、「连贯修改」绿（作者
   *   10-27：「正文需复核，是笔右下角一个黄点；连贯修改是笔右下角一个绿点」）。点的颜色写死在图标里（`fill`），不跟 `currentColor`：笔是墨色，
   *   点是这一档的记号。点外面垫一圈底色（`--glyph-halo`，调用处按它坐在什么底上设；没设是菜单的暖白），把点和笔画隔开，小尺寸下也看得清。
   *   ~~笔加右下角一个对勾（`penCheck`）、笔尖拖一道波浪线（`penFlow`）~~：单子第一版的画法，作者看了改成靠点分，没上线。
   * - `sparkle`：四角星，「全自动模式」。四条边往里凹的那种；~~字符 `✦`~~：大小随字体变，站在画的笔旁边粗细对不上。
   *
   * 描边、`currentColor`、`1em` 见方、1.4 粗、圆头圆角，同 `undo` / `lock` 那一套。
   */
  pen: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="pen" className="h-[1em] w-[1em]">
      <path d="M2.4 13.6l.9-3.3 7.3-7.3a1.6 1.6 0 0 1 2.3 0l.1.1a1.6 1.6 0 0 1 0 2.3l-7.3 7.3z" />
      <path d="M9.4 4.2l2.4 2.4" />
    </svg>
  ),
  penReview: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="pen-review" className="h-[1em] w-[1em]">
      <path d="M2.4 13.6l.9-3.3 7.3-7.3a1.6 1.6 0 0 1 2.3 0l.1.1a1.6 1.6 0 0 1 0 2.3l-7.3 7.3z" />
      <path d="M9.4 4.2l2.4 2.4" />
      <circle cx="12.6" cy="12.6" r="3.3" stroke="none" style={{ fill: "var(--glyph-halo, var(--c-fffdf9))" }} />
      <circle data-mode-dot="review" cx="12.6" cy="12.6" r="2.4" stroke="none" style={{ fill: "var(--c-e2a81f)" }} />
    </svg>
  ),
  penContinuous: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="pen-continuous" className="h-[1em] w-[1em]">
      <path d="M2.4 13.6l.9-3.3 7.3-7.3a1.6 1.6 0 0 1 2.3 0l.1.1a1.6 1.6 0 0 1 0 2.3l-7.3 7.3z" />
      <path d="M9.4 4.2l2.4 2.4" />
      <circle cx="12.6" cy="12.6" r="3.3" stroke="none" style={{ fill: "var(--glyph-halo, var(--c-fffdf9))" }} />
      <circle data-mode-dot="continuous" cx="12.6" cy="12.6" r="2.4" stroke="none" style={{ fill: "var(--c-3f9a6b)" }} />
    </svg>
  ),
  sparkle: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="sparkle" className="h-[1em] w-[1em]">
      <path d="M8 1.8c.45 3.15 1.75 4.45 6.2 6.2-4.45 1.75-5.75 3.05-6.2 6.2-.45-3.15-1.75-4.45-6.2-6.2 4.45-1.75 5.75-3.05 6.2-6.2z" />
    </svg>
  ),
  /*
   * 「外观」（主题第 2 段，单子 order-themes 第 4 节）：设置页列表栏那一类、外观页「自定义」那张卡。一块调色盘——圆盘缺一角当拇指孔，上面三个色点。描边、
   * `currentColor`、`1em` 见方，粗细同 `sparkle`（1.4）。
   */
  palette: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" data-icon="palette" className="h-[1em] w-[1em]">
      <path d="M8 2.2a5.8 5.8 0 1 0 0 11.6c1 0 1.5-.6 1.5-1.3 0-.9-.8-1.2-.8-2 0-.7.6-1.2 1.4-1.2h1.5c1.6 0 2.6-1.1 2.6-2.6C14.2 4.4 11.4 2.2 8 2.2z" />
      <circle cx="5.2" cy="7" r=".7" />
      <circle cx="7.6" cy="4.9" r=".7" />
      <circle cx="10.4" cy="5.6" r=".7" />
    </svg>
  ),
};

/**
 * 深底圆钮那一身皮：形状、尺寸、底色、字色、投影、悬停。**两颗按钮共用这一份**——底部协作栏收起后那颗（`CollabDock` 的
 * `CollabFab`，作者 09-18 定的样子）、正文界面的浮窗按钮（`FloatWindows`，作者 09-29：「显示按钮风格参考关闭协作底部回话栏时的
 * action button」）。抄一份的话，哪天改了一颗的底色另一颗不会跟着改，同一屏上两颗「同一种按钮」就不再是同一种。
 *
 * 不含定位（`fixed` / 坐标 / 层级）和光标：那颗能拖（`cursor-grab`），这颗不能，各自在调用处加。焦点照浏览器默认的那一圈，两颗一样。
 */
export const ACTION_FAB_CLASS =
  "grid h-11 w-11 place-items-center rounded-full bg-(color:--c-172c2a) text-[24px] text-(color:--c-f6e7b0) shadow-[0_10px_28px_var(--c-r73-58-43-0_22)] transition-colors hover:bg-(color:--c-22403c)";

/**
 * 「正在做」那一颗转圈（作者 2026-09-28：「点击审批按钮应用时，应该有加载动画」）：胶囊 / live 面板上按下去那一颗按钮、胶囊下面
 * 「正在应用 3 / 7」那一行。描边、`currentColor`、`1em` 见方，粗细同 `aiWrite` 那支笔（1.4），缺一角的圆绕着转。
 *
 * **减少动态效果时不转**：系统设了 `prefers-reduced-motion`，转圈藏掉，换一个静态的「…」——有事在做这件事照样说得出来，只是不动。
 * 两样都 `aria-hidden`：「正在做」由按钮上的 `aria-busy` / 那一行的文字说。
 */
export function Spinner() {
  return (
    <>
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        aria-hidden="true"
        data-spinner=""
        className="h-[1em] w-[1em] motion-safe:animate-spin motion-reduce:hidden"
      >
        <path d="M8 1.8a6.2 6.2 0 1 1-6.2 6.2" />
      </svg>
      <span aria-hidden="true" className="hidden motion-reduce:inline">
        …
      </span>
    </>
  );
}

/**
 * 一句以「◷ 」打头的字（上下文清单那一格时间「◷ 青绫抵司」，`contextList.ts` 的 `badge`）：打头那个字符画成钟（`clock`，UIPOLISH 2），后面照字。
 * 数据里照旧带着 `◷`（发出去的、读屏标签里那一份不变），只有画的时候换。不以它打头的原样。
 */
export function ClockText({ text }: { text: string }) {
  if (!text.startsWith("◷")) return <>{text}</>;
  return (
    <span className="inline-flex items-center gap-0.5">
      <Glyph name="clock" />
      {text.slice(1).trimStart()}
    </span>
  );
}

export function Glyph({
  name,
  className = "",
}: {
  name: string;
  className?: string;
}) {
  return (
    <span aria-hidden="true" className={`inline-flex leading-none ${className}`}>
      {drawnGlyphs[name] ?? glyphs[name] ?? "·"}
    </span>
  );
}

/**
 * The fold arrow for every tree in the app: the timeline, both pickers, and
 * both axes of the chart. It lives here because it has been resized twice
 * already — a caret that reads clearly in one tree and not in another is one
 * control pretending to be two.
 *
 * A solid triangle, drawn rather than typed. Both arrow families are SVG now,
 * so the split from `Chevron` is no longer implementation: it is shape and
 * occasion. This one is filled and asymmetric and marks a *tree* fold, where
 * the ink is what makes it legible at a glance down a column of rows; that one
 * is a stroked, symmetric mark for a bar that opens or a field that drops a
 * list. Keep them apart.
 *
 * Why they were both drawn in the first place, since it is the reason nobody
 * should type either of them back in: `⌄` (U+2304) and `⌵` (U+2335) live in
 * the technical-symbol block, never meant for an interface, and no two fonts
 * agree on how big they draw or where they sit against the baseline. **A
 * chevron has no correct character spelling at all.** The triangles did have
 * one — ▼ and ► — but a family split across a character and a path is the
 * kind of thing that drifts, so they moved too.
 *
 * Two paths rather than one path rotated, which is what `Chevron` does. The
 * two states are not the same shape: the open mark was ▼ (U+25BC, the triangle
 * family) and the closed one ► (U+25BA, the *pointer* family, drawn slimmer),
 * so a rotation could only reproduce one of them. A filled shape is also
 * fussier about where its mass sits than a stroked one — its centroid is a
 * third of the way from the base — so any optical nudge belongs to one
 * orientation and cannot be carried round by a transform.
 *
 * Geometry is in twelfths of an em (`viewBox="0 0 12 12"` against a `1em`
 * box), so at the 12px this renders at, one unit is one pixel. The ink is
 * centred in the em box, which is where the characters' ink sat too: they
 * centre on the math axis, about half an em up, and the surrounding rows
 * centre this box rather than aligning its baseline.
 *
 * The numbers are measured, not guessed, and the first guess was badly wrong —
 * it drew both marks at about half the ink and the fold markers went faint.
 * ▼ is a *full em* wide and ► five sixths of one, both 10.5/12 tall, so ▼ fills
 * the box edge to edge and ► keeps one twelfth of margin each side. Down is
 * wider than right, as the characters were; they are not one shape turned.
 *
 * Screenshot ink came out ~11% above the ideal triangle area for both marks —
 * the same fraction twice, which is the antialiased edge being counted, and
 * which is also what says the glyphs really were plain triangles. Match the
 * bounding box and the ink follows.
 */
export const CARET_DOWN = "M0 0.75h12L6 11.25Z";
export const CARET_RIGHT = "M1 0.75v10.5L11 6Z";
/**
 * `CARET_DOWN` 上下翻过来：底边落在 11.25、尖在 0.75，墨的外框和朝下那一面一模一样。只给
 * `DrawerCaret` 用（「上下文」卡摊开时那一面，作者 2026-09-17）。
 *
 * **补一条路径，不拿 `CARET_DOWN` 转 180°**，照上面「Two paths rather than one path rotated」
 * 那一条：这一族每个朝向是自己的一条路径，光学上的挪动只属于那一个朝向；再说一族里一半靠路径、
 * 一半靠 `transform`，下一个加朝向的人不知道该照哪一半。
 */
export const CARET_UP = "M0 11.25h12L6 0.75Z";

/** 三个朝向各自那一条路径。 */
const CARET_PATHS = { down: CARET_DOWN, right: CARET_RIGHT, up: CARET_UP } as const;

/**
 * 两个开关共用的那一个记号：同一个方框、同一个 `1em` 的 SVG，只是朝向不同。
 *
 * `data-caret-points` 说**画的是哪个朝向**，和说状态的 `data-caret` 分开：同是「摊开」，树那一族
 * 画朝下、`DrawerCaret` 画朝上——测试要问「箭头朝哪」，不能拿状态去猜。
 */
function CaretMark({
  state,
  points,
  className,
}: {
  state: "open" | "closed";
  points: keyof typeof CARET_PATHS;
  className: string;
}) {
  return (
    <span
      data-caret={state}
      data-caret-points={points}
      className={`inline-flex w-3.5 shrink-0 justify-center leading-none ${className}`}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 12 12"
        fill="currentColor"
        className="h-[1em] w-[1em]"
      >
        <path d={CARET_PATHS[points]} />
      </svg>
    </span>
  );
}

/**
 * Still a character, ~~and not a fold mark~~: the write page uses it to say which
 * chapter the caret is in, opposite a `·` on every other row. Left alone here
 * pending a ruling — the arrow family that moved to SVG is the one that folds
 * a tree.
 *
 * 2026-09-14 起它**也是**折叠记号了：作者「章旁边的 ▼ 开关，点了收不起节拍。要能点一下收起、再点
 * 展开」。当前章那一行点一下，节拍收起，这一格换成 `CARET_CLOSED`。仍是字符不是 SVG——那一行的
 * 测试和读屏文本都认这个字（`/^[▼·]/`），换成 `Caret` 是另一件事。
 */
export const CARET_OPEN = "▼";
/** `CARET_OPEN` 收起来的那一面。► 是 pointer 那一族（U+25BA），和 ▼ 一样没有 emoji 形态。 */
export const CARET_CLOSED = "►";

/**
 * Sized well below the text it sits beside. A solid triangle carries far more
 * ink than a letter of the same font size, so matching sizes makes the arrow
 * shout; at 12px against 13px text it reads as the subordinate mark it is.
 * The fixed width keeps the label from jogging when ► swaps for ▼.
 *
 * The mark is `1em`, not a fixed pixel size, so the one caller that asks for
 * 13px still gets 13px.
 *
 * `data-caret` carries the state that used to ride along in the row's text:
 * a tree row is one button that both selects and unfolds, so it has no
 * `aria-expanded`, and while the arrow was ▼ / ► the text said which it was.
 * Now the text says nothing, and this is what a test reads to ask "is this row
 * open" without having to recognise the geometry.
 */
export function Caret({
  open,
  className = "",
}: {
  open: boolean;
  className?: string;
}) {
  return (
    <CaretMark
      state={open ? "open" : "closed"}
      points={open ? "down" : "right"}
      className={`text-[12px] ${className}`}
    />
  );
}

/**
 * 摊开 / 收回**一整块**的开关（「上下文」卡抬头那一颗）：**收着朝下**（点它往下摊开），**摊开朝上**
 * （点它收回去）。和树那一族的 `Caret`（收着朝右、摊开朝下）是两种说法——那边的箭头说「这一行底下
 * 有东西」，这边说「点它会往哪边动」。
 *
 * 作者 2026-09-17：「上下文·X项旁边的展开按钮改成向下的箭头，收回改成向上的箭头，现在有点看不懂」。
 *
 * **字号由调用方给，这里不带**：`Caret` 自带 `text-[12px]`，调用方再传一个更小的字号时两个类谁赢
 * 看样式表的先后，不看类名的先后——那一格原来是 11px，照原样给就得让它说了算。
 */
export function DrawerCaret({
  open,
  className = "",
}: {
  open: boolean;
  className?: string;
}) {
  return (
    <CaretMark
      state={open ? "open" : "closed"}
      points={open ? "up" : "down"}
      className={className}
    />
  );
}

/**
 * 折叠块头上那个 ▾ / ▸ 的字号。
 *
 * 作者 2026-09-09 对着 dev server 实测，原话是「▾ 太小」。它原来不带自己的字号，
 * 跟着那一行 12px 的字走——同字号的一个三角比一个汉字轻得多，看起来就小一圈。
 * 放大的只有这个记号：`leading-none` 让它不把行高撑开，固定宽度让 ▾ 换成 ▸ 的时候
 * 后面的字不左右跳。
 *
 * **四处共用这一个常量，不是各写各的**：`ThinkingBlock`、`ToolBlock`、每一轮卡片
 * 那颗收起键、创作页侧栏那颗「历史」。作者只看见了其中一处，但四处长得不一样比
 * 「小」更糟；共用一个常量之后，下一个人想只改一处得先把它拆开。
 *
 * 和上面的 `Caret` 是两族，别合并：那一族是树行的折叠三角，早就搬去 SVG 了，理由
 * 写在它自己头上。这一族还是字符。
 */
export const DISCLOSURE_MARK =
  "inline-flex w-3.5 shrink-0 justify-center text-[15px] leading-none";

/**
 * The other arrow family — a bar that opens, or a field that drops a list.
 * Stroked and symmetric, where `Caret` is filled and asymmetric; see the note
 * there for why the two stay apart, and why neither is typed as a character.
 *
 * Pass `open` for something that opens and closes — the mark turns over
 * rather than swapping to a second path, so both states are the same shape
 * and cannot drift apart. Leave it off for a dropdown, which points down
 * whether or not its list is showing.
 */
export function Chevron({
  open,
  className = "",
}: {
  open?: boolean;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""} ${className}`}
    >
      <path d="M4 6.5 8 10.5 12 6.5" />
    </svg>
  );
}

/**
 * 左右翻页那一对箭头（版本卡组的胶囊、正文胶囊上的版本翻页；作者 10-28：「调整 <> 和 文本的高度，现在高度没有对齐」；单子
 * order-fe-reroll-version-deck-fix2）。画的，同 `Chevron` 那一族线条（16 见方、1.75 粗、圆头圆角）。~~字符「‹」「›」~~：字符的墨落在 x 高那一截，比旁边
 * 的字低，放进同一行看着不齐；画的这两笔上下对称，框的中心就是墨的中心，`items-center` 一摆就齐。
 */
export function SideArrow({ to, className = "" }: { to: "left" | "right"; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      data-icon={`arrow-${to}`}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      <path d={to === "left" ? "M10 3.5 5.5 8 10 12.5" : "M6 3.5 10.5 8 6 12.5"} />
    </svg>
  );
}

/**
 * 圆钮里的那个加号，画出来的。理由和 `Caret` 那一族同一条，只是这一次是量出来的。
 *
 * 作者 2026-09-09 报的原话：「添加按钮圆圈+的+不居中，轻微向下偏移，不美观。」
 * 上游的判断是三处都缺一个 `leading-none`。**浏览器里量下来，这两半各对了一点、也
 * 各错了一点。** 墨心相对钮的几何中心，往下为正：
 *
 * | 处 | 钮 | 墨偏下 |
 * | --- | --- | --- |
 * | `VariantA` 插入位 | 24×24 | **2.72px** |
 * | 节点卡 ↑/↓/+ 里的 `+` | 36×28 | 0.97px |
 * | 正文那颗 ✦ | 28×28（量时正处在 `scale-90`，25×25） | 0.64px |
 *
 * 「三处都偏」是对的，三处都偏；但**只有第一处偏到看得见**，另外两处不到 1px，而且
 * 那不到 1px 是治不掉的那一部分（往下看）。所以只换了插入位那一颗。
 *
 * 这 2.72px 是两项叠出来的，分开量过：
 *
 * - **1.75px 是行盒没塞进去。** `text-[17px]` 带的行高是 25.5px，这颗钮的内容盒只
 *   有 22px（24 减两条 1px 边）。行盒比格子高的时候 `place-items-center` 就不再是
 *   居中——浏览器把行盒上沿顶在格子上沿，免得溢出的那一半从头上被裁掉，整个行盒于
 *   是下移 (25.5−22)/2 = 1.75px。另外两颗钮 28px 高、内容盒 26px，行盒塞得下，这
 *   一项恰好是 0。**三处不一样就是被这一项拉开的，跟字号和 `leading-none` 无关。**
 * - **0.97px 是墨在行盒里本来就偏下。** `+` 的墨压着数学轴排，行盒中线却按
 *   ascent/descent 分——这一版正文用的 Noto Sans SC 两边差得远（17px 上 ascent 20、
 *   descent 5），墨于是落在行盒中线下面。
 *
 * `leading-none` 治的正是第一项，而且治得动：实测把插入位那颗从 2.72px 收到
 * 0.72px（七成半）。**上一版这段话写「只挪了不到一半，仍然肉眼可见地低」，是错的，
 * 按实测改过来。** 它治不到的是第二项，而另外两颗钮偏的**全部**就是第二项——
 * 也就是说，上游那个方子给对了地方，只是给的是唯一一处它本来就不必给的钮。
 *
 * 画出来就没有第二项：`viewBox` 正中画一个十字，`place-items-center` 摆的是 svg
 * 这个替换元素本身，盒心即墨心，实测 0.00px，换字体也不漂。几何写成十六分之一 em
 * （`viewBox="0 0 16 16"` 配 `1em` 的框），和 `Chevron` 同一套坐标。
 *
 * **只换了插入位那一颗。** 另外两颗差不到 1px，作者报的是「看着不美观」，这一档看
 * 不出来；何况节点卡那颗的 `+` 是 ↑ / ↓ / + 三态里的一态，单换一态就是在同一颗按
 * 钮里混两种画法。三态一起改成画的是另一件事，不在这一波里。
 *
 * 量法留一句，好让下一个人复得出来。基线不靠字体表估：把钮里的内容临时换成
 * `<span style="display:inline-block">+<i style="display:inline-block;width:0;height:0"></i></span>`，
 * 那个 0×0 的 `<i>` 的下沿就落在基线上（外面得包一层，因为这颗钮是 grid，探针直接
 * 塞进去会变成第二个格子，量出来的数会大一倍不止）；墨相对基线的上下界取 canvas
 * `measureText` 的 `actualBoundingBoxAscent/Descent`。
 */
export function Plus({ className = "" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      className={`h-[0.65em] w-[0.65em] shrink-0 ${className}`}
    >
      <path d="M8 2.6v10.8M2.6 8h10.8" />
    </svg>
  );
}

export function Kicker({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`text-[12px] font-semibold uppercase tracking-[0.18em] ${className}`}
    >
      {children}
    </div>
  );
}

export function Tag({
  children,
  tone = "neutral",
  className = "",
}: {
  children: ReactNode;
  tone?: "neutral" | "accent" | "green" | "pink" | "dark" | "paper";
  className?: string;
}) {
  const tones = {
    neutral: "bg-black/[0.05] text-current/60",
    accent: "bg-(color:--c-f4b942)/20 text-(color:--c-9a5a00)",
    green: "bg-emerald-700/10 text-emerald-800",
    pink: "bg-rose-700/10 text-rose-800",
    dark: "bg-white/10 text-white/70",
    paper: "bg-(color:--c-55483f)/[0.08] text-(color:--c-55483f)/70",
  };
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-1 text-[12px] font-medium ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function TinyButton({
  children,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode }) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] transition ${className}`}
    >
      {children}
    </button>
  );
}

export function Rule({ className = "" }: { className?: string }) {
  return <div className={`h-px bg-current opacity-10 ${className}`} />;
}

export function Meter({ value, className = "" }: { value: number; className?: string }) {
  return (
    <div className={`h-1.5 overflow-hidden rounded-full bg-current/10 ${className}`}>
      <div
        className="h-full rounded-full bg-current/60 transition-all"
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </div>
  );
}

/**
 * 放大 / 收起（章纲、资料正文那几处单编模式的入口，交接单卡抬头那一颗也是它；原在 `variants/DocumentEditorMode.tsx`，那边照旧转出去）。
 */
export function FullscreenIcon({ mode }: { mode: "expand" | "shrink" }) {
  return (
    <svg
      aria-hidden="true"
      data-testid={`fullscreen-${mode}-icon`}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
    >
      {mode === "expand" ? (
        <>
          {/* 只留右上与左下两支向外箭头；四角框会读成「进入全屏」。 */}
          <path d="M9.5 2.5h4v4M13.5 2.5 9 7" />
          <path d="M6.5 13.5h-4v-4M2.5 13.5 7 9" />
        </>
      ) : (
        <>
          <path d="M13.5 2.5 9 7M9 3v4h4" />
          <path d="M2.5 13.5 7 9M3 9h4v4" />
        </>
      )}
    </svg>
  );
}
