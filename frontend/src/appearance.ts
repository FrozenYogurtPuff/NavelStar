import { useInTabs, useTabSide } from "./tabs/inTabs";
import { useSyncExternalStore } from "react";
import { DIFF_VIEWS, type DiffView } from "./diff";
import { sameTheme, sanitizeTheme } from "./theme/choice";
import { DEFAULT_THEME, type ThemeChoice } from "./theme/engine";
import {
  DEFAULT_TEXT_LAYOUT,
  FIRST_LINES,
  LEGACY_MEASURE_WIDTH,
  LEGACY_SPACING_SHARE,
  LINE_SPACINGS,
  TEXT_RANGES,
  fitNumber,
  legacySpaceAfter,
  type FirstLine,
  type LineSpacing,
  type TextLayout,
} from "./textLayout";

/**
 * 「程序设置」——**跟着人走，不跟着书走**。
 *
 * 作者 2026-09-20 提的两件事落在同一份状态上：左右侧栏各自多宽（「应当在与正文部分的
 * 分割线上能够拖动」），以及正文的排版（字体、字号、宽度、背景色、首行缩进；09-28 加了段距）。
 *
 * ## 为什么不存进作品包
 *
 * 这几样描述的是**这个人怎么看**，不是这本书是什么。存进包里的后果很具体：同一个人打开
 * 第二本书，侧栏和字号会跳回去；把包发给别人，别人的屏幕被这台机器的宽度定死。作品内容
 * 与程序设置分家这条线是早就划好的（`api/settings.ts` 头上那三条、design 8.3：「设置不是
 * 作品内容」），这一份接着那条线走。
 *
 * ## 为什么落在 localStorage，而不是 `/settings`
 *
 * 后端那份全局设置（`~/.config/navelstar/settings.json`）是**模型与服务商**的家，今天正由
 * 另一条线在改；而且它每一项都要过一遍合同（`contracts/`）。排版和栏宽是纯粹的看法，既不
 * 需要服务端知道，也不该为它开一条合同。**代价照实记**：换一台机器、换一个浏览器档案就是
 * 另一份，这几样不会跟过去。作者要跨机同步的时候再往上搬，那时候搬的是这一个模块，界面
 * 一处都不用动——这也是它自己成一层的理由。
 *
 * ## 为什么是模块级 store 而不是 context
 *
 * 读它的人分散在三页：左栏在 `VariantAWrite` 的 `StructureTree`，右栏在 `UnifiedSidebar`，
 * 协作那一格在 `CollabDock`（它挂在三页**外面**），正文在 `PlainTextManuscript`。能同时盖住
 * 这四处的 provider 只有根，而根上并没有一个「设置」该待的组件。同一个理由写在
 * `settings/store.ts` 头上，这里照它。
 */

/*
 * ~~正文那一列多宽：宽 / 标准 / 窄三档（`Measure`、`MEASURE_WIDTH` 900 / 760 / 620、`MEASURES`）~~——作者 11-19「宽度可调节更多档位（包括手工设置数字）」：
 * 换成按 px 存的一个数（`measureWidth`），档位和范围在 `textLayout.ts`（`MEASURE_PRESETS`、`TEXT_RANGES`）。老版本存的那一档升级时换成它的 px
 * （`textLayout.ts` 的 `LEGACY_MEASURE_WIDTH`），一个像素不变。
 */

/**
 * 可选的正文字体。**一份列表，不是自由输入**：作者敲进去的字体名这台机器上没有的话，
 * 屏幕上会悄悄掉回默认字体，而设置面板里还写着那个名字——他会以为是别的地方坏了。
 *
 * 每一档都是一串回退：自托管的那一份排在最前，然后是 macOS、Windows 各自的系统字体，
 * 最后是通用族。只写一个名字的话，换一台机器就没有这一档。
 *
 * **自托管那一份的名字是 `"Noto Serif SC Variable"` / `"Noto Sans SC Variable"`**——`src/main.tsx` 挂的
 * `@fontsource-variable` 两个包注册的就是这两个名字（`index.css` 的 `@theme` 早就跟着改了）。~~`"Noto Serif SC"` /
 * `"Noto Sans SC"`~~ 是 Google Fonts 那一版的名字：字体改成自托管之后（143-FE，09-13）这张表没跟上，页面里再没有一个
 * 字体叫这个名字，正文从那天起一直悄悄掉在第二个名字上——Mac 上宋体是 Songti SC、黑体是 PingFang SC，Windows 上是
 * SimSun / 微软雅黑；只有走 `font-serif` 的标题用上了思源宋体（fe-beat-remeasure 查出来，作者 09-29：「用自带思源宋体
 * 和思源黑体」）。楷体、仿宋两档照旧首选系统字体，排在它们后面兜底的思源宋体同样改成带 `Variable` 的名字。
 */
export const FONTS = [
  {
    id: "serif",
    label: "宋体",
    stack: '"Noto Serif SC Variable", "Songti SC", "SimSun", "STSong", serif',
  },
  {
    id: "sans",
    label: "黑体",
    stack: '"Noto Sans SC Variable", "PingFang SC", "Microsoft YaHei", "Heiti SC", sans-serif',
  },
  {
    id: "kai",
    label: "楷体",
    stack: '"Kaiti SC", "STKaiti", "KaiTi", "Noto Serif SC Variable", serif',
  },
  {
    id: "fangsong",
    label: "仿宋",
    stack: '"FangSong", "STFangsong", "Noto Serif SC Variable", serif',
  },
] as const;

export type FontId = (typeof FONTS)[number]["id"];

/*
 * ~~正文背景 `BACKGROUNDS`（纸白 / 纯白 / 米黄 / 豆绿 / 夜间，每一档连着墨色）、`background` 那一格~~——并进了主题的「正文纸面」（主题第 2 段，单子补：
 * 两样管的是同一块）。「字」里那一排色块现在是正文纸面的快捷入口，老存着的那一格读到时搬一次（`theme/choice.ts` 头上）。
 */

/*
 * ~~可选字号 `FONT_SIZES`（16–28 六档，「给档位不给输入框」）、首行缩进 `INDENTS`（0–4 字）、段距三档 `ParagraphSpacing` / `PARAGRAPH_SPACINGS` /
 * `PARAGRAPH_SPACING_SHARE`~~——作者 11-19：「可以调节字号（支持手工输入）……参考 Word 的段落设置，可支持手工设置缩进，首行缩进，段落间距、行距。这些都要
 * 支持手工设置数字，取代现在粗糙简陋的文本设置」（单子 order-1119-layout-text B）。原来「给档位不给输入框」怕的是填进一个屏幕上看不出错的值：现在每一格
 * 都有范围，越界当场夹回来、面板上照实说（`textLayout.ts` 的 `TEXT_RANGES` / `fitNumber`）。新的几格和换算都在 `textLayout.ts`。
 */

export type Appearance = {
  /**
   * 左栏多宽（px）。~~只是左边章树~~：创作页的章树和故事计划几页（故事线、卷与章、时间轴）的左栏共用这一个数（作者 10-12：「故事计划
   * 的系列页面中，左侧栏不像创作页中的左侧栏那样能够调整宽度，也不能在不同页面切换时继承现在的宽度」）——在哪一页拖都改它，换页照它画。
   * 放不下自己内容的那一页画的时候夹到它自己的最窄（`variants/LeftRail.tsx`），这里存的数不改。~~世界观清单不读它（定宽 340）~~：世界观
   * 的清单（总览、单编）也读它（作者 10-12：「故事计划几页的左栏能拖宽，并且和创作页共用同一个宽度：世界观的页面也这样改下啊」）。
   */
  leftWidth: number;
  /**
   * 「缺省左栏宽 232 → 240」那一次换过没有（作者 11-14 批的左侧导航：七页的列表栏同一个骨架，缺省 240，单子 order-left-rail）。规矩同
   * `rightWidthMigrated`（CONTROL 11-14 为右栏定的那一条）：存着的正好是旧缺省 232、又没有这个记号的，当没拖过、换成 240，**只换一次**，
   * 换完记上并当场写回去；作者以后自己拖回 232 不再被改；别的数一律不动。新存的、新开的一份一开始就是 `true`。
   */
  leftWidthMigrated: boolean;
  /** 右边侧栏多宽（px）。缺省 ~~316~~ 400（作者 11-14 · A：输入框挪进协作栏最底下，右栏跟着加宽）。 */
  rightWidth: number;
  /**
   * 「缺省右栏宽 316 → 400」那一次换过没有（CONTROL 11-14）。外观设置是**整份**存的：作者只要改过字号之类，没拖过的那个 316 也一起存下了，
   * 分不出「拖到 316」和「没拖过」。所以读到存着的正好是旧缺省 316、又没有这个记号的，当没拖过、换成 400，**只换一次**：换完记上它
   * 并当场写回去，以后作者自己拖回 316 也不再被改。别的数一律不动（`sanitize`、`load`）。新存的、新开的一份一开始就是 `true`。
   */
  rightWidthMigrated: boolean;
  font: FontId;
  /** 字号（px，整数，`TEXT_RANGES.fontSize`）。行高、段距、节拍标签都跟着它走。 */
  fontSize: number;
  /** 正文那一列最宽多少 px（`TEXT_RANGES.measureWidth`）。~~`measure` 三档~~。 */
  measureWidth: number;
  /**
   * 主题（单子 order-themes 第 2–4 节，作者 11-15 批）：选的哪一套预设，或者「自定义」五项。跟着这台电脑这个浏览器、不跟着书走，同字号、栏宽（单子第 4 节
   * 「照 appearance.ts 的规矩」）。~~`background` 正文背景那一格~~并进了这里的「正文纸面」（`theme/choice.ts`）。背景图本身太大，存在 IndexedDB
   * （`theme/themeImage.ts`），这里只记透明度。
   */
  theme: ThemeChoice;
  /*
    正文排版的段落那几格（作者 11-19 附图：Word「段落」对话框，单子 order-1119-layout-text B）。~~`indent` 首行缩进几个字、`paragraphSpacing` 段距三档~~。
    缩进都存**几个字**（不是 px）：换字号时缩进跟着字走，用 `em` 画。怎么落到像素上见 `textLayout.ts` 的 `textMetrics`。
  */
  /** 文本之前缩进几个字（左边）。 */
  indentBefore: number;
  /** 文本之后缩进几个字（右边）。 */
  indentAfter: number;
  /** 特殊格式：无 / 首行缩进 / 悬挂缩进。 */
  firstLine: FirstLine;
  /** 特殊格式那一格缩几个字（选「无」时留着，换回来还是这个数）。 */
  firstLineChars: number;
  /** 段前、段后几行（一行 = 单倍行距那一行，`textLayout.ts` 的 `oneLinePx`）。 */
  spaceBefore: number;
  spaceAfter: number;
  /** 行距那一种；多倍的倍数、固定值的 px 各存一格，换来换去各自留着。 */
  lineSpacing: LineSpacing;
  lineMultiple: number;
  lineFixed: number;
  /** 段落间显示空行：只是显示时段与段之间多空一行，**不往正文里加任何字**（复制、导出、字数、AI 读到的都不变）。缺省不勾。 */
  blankLineBetween: boolean;
  /**
   * 协作那一格上半（上下文卡 + live mode 面板）最多占这一格多高，**按这一格的比例**存（作者 2026-09-26：「这个上半部分和下半部分的栏
   * 之间的分割线，也变成可以上下拖拽调整高度的」）。`null` = 默认，最多一半（作者 2026-09-17 定的）。
   *
   * 存比例不存 px：同一个人会在不同高的窗口里开，拖出来的「上半占多少」跟着窗口走才是他拖的那个意思；px 在矮窗口里会把对话挤没。
   * 两头的像素下限（上半露出抬头、对话留出一张卡）在拖的时候量着夹，见 `CollabSplitHandle`。
   */
  collabSplit: number | null;
  /**
   * 右边协作栏和中间那一块**换没换位置**（作者 2026-10-01：「中部再添加一个交换icon按钮，点击后侧边协作栏与中心区域交换位置，方便用户
   * 在与ai对话时集中精力看中央部分；交换后……点击交换按钮还能交换回去」）。换了是「（左栏）｜协作栏（占中间那一大块）｜原来中间的
   * 那一块（占 `rightWidth`）」——**宽度跟着位置走，不跟着内容走**：`rightWidth` 永远是右边那一格多宽，拖那条线改的也永远是它。
   * 摆法见 `paneSwap.ts`。三页共用这一份，和栏宽一样跟着人走。
   */
  panesSwapped: boolean;
  /**
   * **换过位置时**右边那一格多宽（px）；`null` = 还没拖过，按窗口宽的 `SWAPPED_RIGHT_SHARE`（`defaultSwappedRightWidth`）。
   *
   * 和 `rightWidth` 分开记（CONTROL 2026-10-01 返修）：没换时右边那一格放的是协作栏，316 合适；换过去放的是正文 / 计划 / 世界观的主体，
   * 沿用 316 就挤坏了。拖线时换没换各改各的那一个，换回来没换时的宽度原样。
   */
  rightWidthSwapped: number | null;
  /**
   * 世界观「卡片」那一列勾没勾「仅显示此刻」（作者 10-06：「左侧栏中的 此刻 选项退化为勾选按钮……如果勾选了下方 仅显示此刻 的按钮，则仅显示当前
   * 出现的卡片」）。记住作者的选择（order-fe-card-categories）：同栏宽、换位置，跟着人走、不跟着书走。缺省不勾（列全部，同原来的「概念 / 关系」两格）。
   */
  worldNowOnly: boolean;
  /**
   * 故事计划「大纲」页「显示全部节拍」（作者 10-07：「显示节拍改名为显示全部节拍。勾选时，侧边栏和中间区域应显示所有章的节拍；取消勾选时
   * 仅显示当前章节的节拍」）。勾上：每一章都列；不勾：只列当前章（创作页开着的那一章）。一个开关管整页三处——左边章树、右边章卡、
   * 章纲单编抬头底下那一条。缺省 `false`，跟着人走、不跟着书走，同栏宽和换位置。
   *
   * **换了一个新键**（CONTROL 10-07 定）。~~`outlineBeats`（缺省 `true`：勾上列当前章、不勾一章都不列）~~：作者现在存着的是 `true`，沿用
   * 老键的话一升级就成了「全部展开」；新键缺省不勾，升级后看到的正是今天勾着时的样子（只列当前章），想看全部再勾。读到老键一律不认。
   */
  outlineAllBeats: boolean;
  /**
   * 故事计划「故事线」那一块**左右排**（这一块 ≥ 700，`paneFit.ts` 的 `STORY_LINE_SIDE_BY_SIDE_WIDTH`）时右边节点详情那一栏多宽（px），
   * 中间那条竖线拖的就是它（作者 10-12：「中间区域的左侧显示各种故事线和右侧显示节点具体内容的分割线，也应该能左右移动」）。`null` = 缺省
   * 348（`STORY_LINE_DETAILS_WIDTH`）。
   *
   * 画的时候夹（大纲那一列至少 352、详情至少它的最窄，`outline/StorySplit.tsx`），**这里存的数不改**：这一块变宽了，回到作者拖的那个宽
   * （同 `leftWidth` 的规矩）。换没换位置共用这一个数。
   */
  storyDetailsWidth: number | null;
  /**
   * 同一块**上下排**（窄过 700）时上面大纲那一块占这一块多高，**按比例**存；中间那条横线拖的就是它（作者同一句：「在整体较窄时自动变为了
   * 上下布局，上下也应该能移动」）。`null` = 缺省：大纲按内容多高画、最多 60%。存比例不存 px，理由同 `collabSplit`：同一个人在不同高的
   * 窗口里开，比例才是他拖的那个意思。两头的像素下限拖的时候量着夹（`outline/StorySplit.tsx`）。和 `storyDetailsWidth` 各记各的。
   */
  storyOutlineShare: number | null;
  /**
   * diff 怎么看（作者 10-15 第 3 条）：显示对照 / 显示新版 + / 显示旧版 −（`diff.ts` 的 `DiffView`），开关在 live 胶囊条上（`DiffViewPicker`）。
   * 记住作者的选择，下次打开还是上次那一种：同栏宽、换位置，跟着人走、不跟着书走。缺省「显示对照」。
   */
  diffView: DiffView;
  /**
   * 图标栏摆在窗口哪一边（作者 11-19：「最左侧边栏可以指定位置，默认在最上（以后就是最上边栏），也可以改为最左、最下、最右，在设置中进行调整」，单子
   * order-1119-layout-text A）。跟着这台电脑，同主题、字号。**缺省「上」，升级上来的也是「上」**：老版本存的那一份里没有这一格，读成缺省（`sanitize`），
   * 不看它以前一直在左——作者要的就是「以后就是最上边栏」。~~图标栏固定在最左（作者 11-14 左侧导航）~~。
   */
  railPosition: RailPosition;
  /**
   * 正文抬头钉住没有（作者 11-19：「添加pin固定钉按钮在历史按钮旁边，若未按下（默认）状态，向下滚动时表头也随滚动渐隐藏，只剩下工具栏」，单子
   * order-1119-layout-text C）。正文工具栏右头「本章历史」旁边那颗图钉（`ManuscriptToolbar`）。跟着这台电脑，同主题、字号；缺省不钉（往下滚抬头收起）。
   */
  headerPinned: boolean;
  /**
   * 协作输入框上面那张提议列表各段开着没有（作者 11-21：「待处理、已采纳的那个列表，可以在内部进行聚类section显示：> 已采纳 (xx 条) v 待处理 (xx 条)」，单子
   * order-proposal-sections）。只记作者点过的那几段；没点过的照缺省（待处理开着、别的收着，`proposalSectionOpen`）。跟着这台电脑，同正文抬头钉没钉。
   */
  proposalSections: Partial<Record<ProposalSection, boolean>>;
  /**
   * 点击左右互换按钮时是否保持两栏当前布局宽度不变（作者 11-29：「设置-外观中添加 checkbox 交换区域时不修改布局宽度，默认不勾选。
   * 勾选后，再点击交换按钮交换左右区域时，两边区域宽度不变，页面重新调整（请尽可能保持原来用户焦点对应的位置段落等）」；
   * 单子 order-fe-swap-keep-width）。缺省 `false`（宽度比例跟着页面互换）；跟着这台电脑，存进 localStorage。
   */
  swapKeepLayoutWidth: boolean;
};

/**
 * 提议列表的几段（`Appearance.proposalSections`，画法在 `variants/LiveProgressCard.tsx` 的 `StatusSections`）：一种状态一段，「失败」算进待处理那一段（显示层那一档，
 * 后端还是 pending）。先后是那张列表里从上到下的先后。
 */
export const PROPOSAL_SECTIONS = ["adopted", "rejected", "superseded", "stale", "reverted", "pending"] as const;
export type ProposalSection = (typeof PROPOSAL_SECTIONS)[number];

/** 这一段此刻开着没有：作者点过就照点的，没点过待处理开着、别的收着（单子 order-proposal-sections「缺省：待处理开着，别的段收着」）。 */
export function proposalSectionOpen(remembered: Partial<Record<ProposalSection, boolean>>, section: ProposalSection): boolean {
  return remembered[section] ?? section === "pending";
}

/** 图标栏的四个位置（`Appearance.railPosition`）。先后就是设置里那四格的先后。 */
export type RailPosition = "top" | "left" | "bottom" | "right";
export const RAIL_POSITIONS: readonly { id: RailPosition; label: string }[] = [
  { id: "top", label: "顶部" },
  { id: "left", label: "左侧" },
  { id: "bottom", label: "底部" },
  { id: "right", label: "右侧" },
];
/** 竖着（在左、在右）：占着那一行的宽（`ICON_RAIL_WIDTH`）；横着（在上、在下）占的是高，那一行不少宽。 */
export function railIsVertical(position: RailPosition): boolean {
  return position === "left" || position === "right";
}
/** 图标栏占掉那一行多宽：宽度账（`rightMaxWidth`、`fitWidths`、`groupWidth`）从窗口宽里先减它。横着时是 0。 */
export function railInRow(position: RailPosition): number {
  return railIsVertical(position) ? ICON_RAIL_WIDTH : 0;
}

export const DEFAULT_APPEARANCE: Appearance = {
  // ~~232~~ 240（作者 11-14 批的左侧导航，`leftWidthMigrated`）。
  leftWidth: 240,
  leftWidthMigrated: true,
  rightWidth: 400,
  rightWidthMigrated: true,
  font: "serif",
  theme: DEFAULT_THEME,
  // 正文排版那几格：和改之前缺省那一份一模一样的样子（`textLayout.ts` 的 `DEFAULT_TEXT_LAYOUT`）。
  ...DEFAULT_TEXT_LAYOUT,
  collabSplit: null,
  panesSwapped: false,
  rightWidthSwapped: null,
  worldNowOnly: false,
  outlineAllBeats: false,
  storyDetailsWidth: null,
  storyOutlineShare: null,
  diffView: "compare",
  railPosition: "top",
  headerPinned: false,
  proposalSections: {},
  swapKeepLayoutWidth: false,
};

/*
 * 两栏的上下限，和中间那一格「最少多宽才显示」。
 *
 * **左栏 [180, 420]**。下限 180 是从那一行自己的账算出来的：章节行里除了章名，还有 ▼、号、
 * 字数、↗ ×、两头的内边距，实测一共吃掉 128px（2026-09-20 量的，写在
 * `VariantAWrite` 那一行的注释里）。180 时章名还剩 52px，14px 的字**不到四个**——再窄就是
 * 把作者刚要求加宽的那一格重新削没。上限 420：再宽章名那一格已经装得下整行章名，多出来的
 * 宽度只是从正文身上拿。
 *
 * **右栏最窄 260，最宽是窗口宽的 70%**。下限 260：协作那一格里提议卡要并排摆「原文 / 改后」两栏
 * （`diff.ts` 头上记着 316px 下已经很挤），260 是两栏还分得开的地板。
 * ~~上限 560：再宽就该考虑换布局，不是拖宽一栏~~——作者 2026-10-01：「如果用户执意用侧边栏的话，右侧侧边栏的比例应该能至少拖动到
 * 60%甚至70%左右。中间部分如果被挤压得比较小，可以暂时不显示内容，只显示高斯模糊效果」。所以上限跟着窗口走（`rightMaxWidth`），
 * 另外也不超过「窗口减左栏」：再宽这一行就装不下了。协作栏和中间那一块换过位置（`variants/paneSwap.ts`）时右边那一格放的是原来
 * 中间的那一块，同一个上限。
 *
 * ~~**正文至少 520px**，拖的时候两栏一起让出来~~——作者要的正是把中间挤小，这一条不再挡拖动，改成**挤小了就盖一层模糊**
 * （`variants/centerSqueeze.ts`）：中间那一格窄过它「最少多宽才显示」时内容照旧挂着，只是模糊、点不动、读屏跳过，拉回来立刻恢复。
 * 正文在中间时这个数是 `MIN_VISIBLE_CENTER_WIDTH`；故事计划、世界观各视图各有自己的数（`variants/paneFit.ts`，量的是那一块、不算那一页
 * 自己的左栏）；换过位置、协作栏在中间时是 `MIN_VISIBLE_COLLAB_WIDTH`。换过位置以后右边那一格（正文 / 计划 / 世界观）窄过同一个数也糊。
 */
export const LEFT_RANGE = { min: 180, max: 420 } as const;
/**
 * 某一页的左栏此刻画多宽：共用的那个宽（`leftWidth`），这一页放不下自己的内容时夹到它自己的最窄（`floor`，各页的数和理由写在用它的
 * 那一处）。只在画的时候夹，存的数不改：回到放得下的那一页，照旧是作者拖的那个宽。
 */
export function railWidth(leftWidth: number, floor: number = LEFT_RANGE.min): number {
  return Math.max(leftWidth, floor);
}
export const RIGHT_RANGE = { min: 260 } as const;
/** 右边那一格最宽占窗口宽的多少（作者 2026-10-01：「至少拖动到60%甚至70%左右」）。 */
export const RIGHT_MAX_SHARE = 0.7;
/**
 * 最左边那一条图标栏多宽（作者 11-14：「把创作 故事计划 世界观及对应的子类别改到左侧边栏里」「顶栏也拆掉吧」，`variants/IconRail.tsx`）。
 * 不能拖、不存，每一页都在：两栏的宽度账（`rightMaxWidth`、`fitWidths`）先从窗口里减掉它，剩下的才分给左栏、中间、右栏。
 */
export const ICON_RAIL_WIDTH = 68;
/**
 * 图标栏横着（在上 / 在下，作者 11-19）时多高：一项 47 + 上下各 5 + 那一道边线 1。`IconRail` 横着时照这个数写死高，窗口边上那几样常驻的提示（升级提示、页面不是最新）
 * 照它让开（`railInset`）。
 */
export const ICON_RAIL_HEIGHT = 58;
/**
 * 图标栏占掉窗口哪一边、多少（作者 11-19 四个位置）：贴着窗口边摆的常驻提示（`UpdateNotice` 左下角、`StaleVersionNotice` 顶上）从这一边让开这么多，不压着图标栏。
 * 书架上没有图标栏，让开了也只是离边远一点。
 */
export function railInset(position: RailPosition): { top: number; left: number; bottom: number; right: number } {
  return {
    top: position === "top" ? ICON_RAIL_HEIGHT : 0,
    left: position === "left" ? ICON_RAIL_WIDTH : 0,
    bottom: position === "bottom" ? ICON_RAIL_HEIGHT : 0,
    right: position === "right" ? ICON_RAIL_WIDTH : 0,
  };
}
/**
 * 正文那一列最少多宽才显示内容（在中间、换过位置在右边那一格都是这个数）；再窄就盖模糊（`variants/centerSqueeze.ts`）。~~计划 / 世界观
 * 那一块也是这个数~~：那几块各有自己的数（`variants/paneFit.ts`），单编章纲 / 卷纲 / 参考资料正文和正文是同一个编辑器，用这一个。
 *
 * 520 是从前「正文至少留多宽」那个数（~~`MIN_MAIN_WIDTH`~~）：减掉正文那一列的 `px-14`（两边各 56）还剩 408px，20px 的字一行 20 个
 * ——再窄一句话要断三次，那时候作者读的不是正文，是碎片。
 */
export const MIN_VISIBLE_CENTER_WIDTH = 520;
/**
 * 协作栏换到中间时（`variants/paneSwap.ts`），最少多宽才显示。就是它在右边当侧栏时的最窄（`RIGHT_RANGE.min`）：协作栏本来就是照
 * 这个宽度做的，在右边 260 用得了，到中间 260 也用得了——拿正文那个 520 来卡它，它在 300 宽时明明好好的也会被糊上。
 */
export const MIN_VISIBLE_COLLAB_WIDTH = RIGHT_RANGE.min;
/** `collabSplit` 读回来时认的范围（比例）。越界的当坏数据，回到默认——真正的像素上下限在拖的时候量着夹。 */
export const COLLAB_SPLIT_RANGE = { min: 0.05, max: 0.95 } as const;
/**
 * `storyDetailsWidth` 读回来时认的范围（px）。越界的当坏数据、回到缺省；真正的夹（大纲至少 352、详情至少它的最窄）跟着那一块的宽，画的时候
 * 夹、拖的时候夹（`outline/StorySplit.tsx`）。下限 200 比详情的最窄还窄、上限 4000 比哪块屏都宽：只挡写坏了的值，不替作者挑。
 */
export const STORY_DETAILS_WIDTH_RANGE = { min: 200, max: 4000 } as const;
/** `storyOutlineShare` 读回来时认的范围（比例），同 `COLLAB_SPLIT_RANGE`。 */
export const STORY_OUTLINE_SHARE_RANGE = { min: 0.05, max: 0.95 } as const;

const KEY = "navelstar.appearance.v1";

let current: Appearance = DEFAULT_APPEARANCE;
let loaded = false;
const listeners = new Set<() => void>();

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** 改成 400 之前的右栏缺省（`rightWidthMigrated`）：存着的正好是它、又没有记号，就当没拖过。 */
export const OLD_DEFAULT_RIGHT_WIDTH = 316;
/** 改成 240 之前的左栏缺省（`leftWidthMigrated`）：同上。 */
export const OLD_DEFAULT_LEFT_WIDTH = 232;

/**
 * 读回来的那一份要**逐项过筛**，不是 `{...DEFAULT, ...parsed}` 了事。
 *
 * localStorage 里那串字是上一版程序写的、也可能是人手改的：一个越界的宽度会把侧栏拖没，
 * 一个不认识的字体 id 会让正文掉回默认字体而面板上还高亮着它。筛一遍的成本是这几行。
 */
function sanitize(raw: unknown): Appearance {
  if (typeof raw !== "object" || raw === null) return DEFAULT_APPEARANCE;
  const value = raw as Record<string, unknown>;
  const pick = <T extends string>(
    key: string,
    allowed: readonly T[],
    fallback: T,
  ): T => {
    const got = value[key];
    return allowed.includes(got as T) ? (got as T) : fallback;
  };
  return {
    // 存着的正好是旧缺省 232、又没换过（`leftWidthMigrated`）：当没拖过，换成新的缺省（只这一次，同右栏那一条）。
    leftWidth: widenedLeftWidth(value),
    leftWidthMigrated: true,
    // 右栏只夹下限：上限跟着窗口走，读的时候还不知道窗口多宽——画的时候按那一刻的窗口夹（`effectiveRightWidth`）。
    // 存着的正好是旧缺省 316、又没换过（`rightWidthMigrated`）：当没拖过，换成新的缺省（只这一次，见那一格）。
    rightWidth: widenedRightWidth(value),
    // 过了这一遍就是换过了：没换的那种上面已经换成 400，别的数本来就不动。
    rightWidthMigrated: true,
    font: pick(
      "font",
      FONTS.map((one) => one.id),
      DEFAULT_APPEARANCE.font,
    ),
    // 正文排版那几格：新的认新的；老版本存的（宽度三档、首行缩进、段距三档）换算过来，一个像素不变（`sanitizeTextLayout`）。
    ...sanitizeTextLayout(value),
    // 老版本存的是正文背景 `background`（纸白 / 纯白 / 米黄 / 豆绿 / 夜间）：没存过主题时搬成「自定义」的正文纸面（`theme/choice.ts`）。
    theme: sanitizeTheme(value.theme, value.background),
    collabSplit:
      typeof value.collabSplit === "number" &&
      Number.isFinite(value.collabSplit) &&
      value.collabSplit >= COLLAB_SPLIT_RANGE.min &&
      value.collabSplit <= COLLAB_SPLIT_RANGE.max
        ? value.collabSplit
        : DEFAULT_APPEARANCE.collabSplit,
    // 只认 `true`：一个写坏了的值（字符串 "true"、数字）当没换——换错了比没换难找出路。
    panesSwapped: value.panesSwapped === true,
    // 同 `rightWidth`：只夹下限，上限跟着窗口走。
    rightWidthSwapped:
      typeof value.rightWidthSwapped === "number" && Number.isFinite(value.rightWidthSwapped)
        ? Math.max(RIGHT_RANGE.min, Math.round(value.rightWidthSwapped))
        : DEFAULT_APPEARANCE.rightWidthSwapped,
    // 同 `panesSwapped`：只认 `true`，写坏了的值当缺省（列全部——少列了比多列了难发现）。
    worldNowOnly: value.worldNowOnly === true,
    // 只认 `true`：写坏了的值（字符串、数字）当不勾——只列当前章，同缺省。~~老键 `outlineBeats`~~ 不读（见上面那一格的说明）。
    outlineAllBeats: value.outlineAllBeats === true,
    storyDetailsWidth:
      typeof value.storyDetailsWidth === "number" &&
      Number.isFinite(value.storyDetailsWidth) &&
      value.storyDetailsWidth >= STORY_DETAILS_WIDTH_RANGE.min &&
      value.storyDetailsWidth <= STORY_DETAILS_WIDTH_RANGE.max
        ? Math.round(value.storyDetailsWidth)
        : DEFAULT_APPEARANCE.storyDetailsWidth,
    storyOutlineShare:
      typeof value.storyOutlineShare === "number" &&
      Number.isFinite(value.storyOutlineShare) &&
      value.storyOutlineShare >= STORY_OUTLINE_SHARE_RANGE.min &&
      value.storyOutlineShare <= STORY_OUTLINE_SHARE_RANGE.max
        ? value.storyOutlineShare
        : DEFAULT_APPEARANCE.storyOutlineShare,
    // 认不得的（写坏了、老版本没有这一格）当缺省：显示对照——红绿都在，作者看得出哪里改了。
    diffView: pick(
      "diffView",
      DIFF_VIEWS.map((one) => one.id),
      DEFAULT_APPEARANCE.diffView,
    ),
    // 认不得的、老版本没有这一格的（升级上来的）一律当缺省「上」（作者 11-19「以后就是最上边栏」）。
    railPosition: pick(
      "railPosition",
      RAIL_POSITIONS.map((one) => one.id),
      DEFAULT_APPEARANCE.railPosition,
    ),
    // 只认 `true`：写坏了的值、老版本没有这一格的（升级上来的）当不钉，同缺省。
    headerPinned: value.headerPinned === true,
    // 只留认得的段、值是真假的那几格；整格写坏了（不是对象）当没点过。
    proposalSections: proposalSectionsFrom(value.proposalSections),
    // 只认 `true`：写坏了的值或旧版存储缺失该键一律当缺省不勾选（`false`）。
    swapKeepLayoutWidth: value.swapKeepLayoutWidth === true,
  };
}

function proposalSectionsFrom(value: unknown): Partial<Record<ProposalSection, boolean>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const kept: Partial<Record<ProposalSection, boolean>> = {};
  for (const section of PROPOSAL_SECTIONS) {
    const one = (value as Record<string, unknown>)[section];
    if (typeof one === "boolean") kept[section] = one;
  }
  return kept;
}

function sameSections(a: Partial<Record<ProposalSection, boolean>>, b: Partial<Record<ProposalSection, boolean>>): boolean {
  return PROPOSAL_SECTIONS.every((section) => a[section] === b[section]);
}

/**
 * 正文排版那几格过筛（单子 order-1119-layout-text B 第 1–3 条）。存着新的那一格就认它（不是数的、越界的掉回缺省）；没有那一格的是老版本存的，
 * 从老的几格换算（`textLayout.ts` 头上「升级」那一段），屏幕上一个像素不变：
 * - 字号：老的六档都在新范围里，原样；
 * - 宽度：`measure` 那一档换成它的 px（宽 900 / 标准 760 / 窄 620）；
 * - 首行缩进：`indent` 1–4 换成「首行缩进 N 字符」，0（缺省）是「无」；
 * - 段距：`paragraphSpacing` 那一档在这个字号下的 px 换成「段后几行」（`legacySpaceAfter`），段前 0；
 * - 行距「1.5 倍」（= 原来的 2.15），文本之前 / 之后 0，不勾「段落间显示空行」。
 */
function sanitizeTextLayout(value: Record<string, unknown>): TextLayout {
  const has = (key: string) => Object.prototype.hasOwnProperty.call(value, key);
  // 存着的数越界、不是数：掉回缺省（同别的几格「读回来过筛」）。面板上手填越界是夹回范围（`NumberField`），存下的永远在范围里，越界的只会是写坏了的。
  const number = (key: keyof typeof TEXT_RANGES & keyof TextLayout, fallback: number) => {
    const fit = fitNumber(TEXT_RANGES[key], value[key]);
    return fit === null || fit.clamped !== null ? fallback : fit.value;
  };
  const fontSize = number("fontSize", DEFAULT_TEXT_LAYOUT.fontSize);
  const legacyMeasure = LEGACY_MEASURE_WIDTH[value.measure as keyof typeof LEGACY_MEASURE_WIDTH] ?? DEFAULT_TEXT_LAYOUT.measureWidth;
  const legacyIndent = typeof value.indent === "number" && Number.isInteger(value.indent) && value.indent >= 1 && value.indent <= 4 ? value.indent : 0;
  const legacySpacing = (Object.keys(LEGACY_SPACING_SHARE) as (keyof typeof LEGACY_SPACING_SHARE)[]).includes(value.paragraphSpacing as keyof typeof LEGACY_SPACING_SHARE)
    ? (value.paragraphSpacing as keyof typeof LEGACY_SPACING_SHARE)
    : "wide";
  const firstLine: FirstLine = FIRST_LINES.some((one) => one.id === value.firstLine)
    ? (value.firstLine as FirstLine)
    : has("firstLine")
      ? DEFAULT_TEXT_LAYOUT.firstLine
      : legacyIndent > 0
        ? "first"
        : "none";
  return {
    fontSize,
    measureWidth: has("measureWidth") ? number("measureWidth", DEFAULT_TEXT_LAYOUT.measureWidth) : legacyMeasure,
    indentBefore: number("indentBefore", DEFAULT_TEXT_LAYOUT.indentBefore),
    indentAfter: number("indentAfter", DEFAULT_TEXT_LAYOUT.indentAfter),
    firstLine,
    firstLineChars: has("firstLineChars") ? number("firstLineChars", DEFAULT_TEXT_LAYOUT.firstLineChars) : legacyIndent > 0 ? legacyIndent : DEFAULT_TEXT_LAYOUT.firstLineChars,
    spaceBefore: number("spaceBefore", DEFAULT_TEXT_LAYOUT.spaceBefore),
    spaceAfter: has("spaceAfter") ? number("spaceAfter", DEFAULT_TEXT_LAYOUT.spaceAfter) : legacySpaceAfter(fontSize, legacySpacing),
    lineSpacing: LINE_SPACINGS.some((one) => one.id === value.lineSpacing) ? (value.lineSpacing as LineSpacing) : DEFAULT_TEXT_LAYOUT.lineSpacing,
    lineMultiple: number("lineMultiple", DEFAULT_TEXT_LAYOUT.lineMultiple),
    lineFixed: number("lineFixed", DEFAULT_TEXT_LAYOUT.lineFixed),
    // 只认 `true`：写坏了的值当不勾（同 `panesSwapped`）。
    blankLineBetween: value.blankLineBetween === true,
  };
}

function sameTextLayout(a: TextLayout, b: TextLayout): boolean {
  return (Object.keys(DEFAULT_TEXT_LAYOUT) as (keyof TextLayout)[]).every((key) => a[key] === b[key]);
}

function widenedRightWidth(value: Record<string, unknown>): number {
  if (typeof value.rightWidth !== "number" || !Number.isFinite(value.rightWidth)) return DEFAULT_APPEARANCE.rightWidth;
  const stored = Math.max(RIGHT_RANGE.min, Math.round(value.rightWidth));
  return value.rightWidthMigrated !== true && stored === OLD_DEFAULT_RIGHT_WIDTH ? DEFAULT_APPEARANCE.rightWidth : stored;
}

function widenedLeftWidth(value: Record<string, unknown>): number {
  if (typeof value.leftWidth !== "number") return DEFAULT_APPEARANCE.leftWidth;
  const stored = clamp(value.leftWidth, LEFT_RANGE.min, LEFT_RANGE.max);
  return value.leftWidthMigrated !== true && stored === OLD_DEFAULT_LEFT_WIDTH ? DEFAULT_APPEARANCE.leftWidth : stored;
}

/**
 * 存着的那一份还没换过右栏缺省（没有 `rightWidthMigrated: true`），或者还没换过左栏缺省（没有 `leftWidthMigrated: true`，作者 11-14
 * 批的左侧导航加的）：读完要当场写回去，把记号记上（只换一次）。
 */
function storedBeforeMigration(raw: string | null): boolean {
  if (raw === null) return false;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return false;
    const record = value as Record<string, unknown>;
    return record.rightWidthMigrated !== true || record.leftWidthMigrated !== true;
  } catch {
    return false;
  }
}

/** 存下的那串字落成一份：没存过（`null`）、不是 JSON 都是默认。开页时读（`load`）和别的窗口写了之后重读（`onStorage`）都走它。 */
function parseStored(raw: string | null): Appearance {
  if (raw === null) return DEFAULT_APPEARANCE;
  try {
    return sanitize(JSON.parse(raw));
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = window.localStorage.getItem(KEY);
    current = parseStored(raw);
    // 右栏缺省换成 400 那一次（`rightWidthMigrated`）：换没换都把记号写回去，下次读就不再动这个数。
    if (storedBeforeMigration(raw)) save();
  } catch {
    // 读不到（隐私模式、配额、坏掉的 JSON）就用默认值。**不报错**：作者没做错什么，
    // 屏幕上照旧是一份能用的默认排版。
    current = DEFAULT_APPEARANCE;
  }
}

/**
 * 别的窗口改了这一份：同一个地址开着两页（NavelStar 开着时包再双击一次，会在浏览器里再开一页，`backend/launcher.py` 头上「单实例」那一条）。浏览器只在
 * **别的**窗口里发 `storage`，写的那一页自己收不到。这边重读、过筛、通知重画，**不写回去**——写回去那边又收到一次，两页来回回声。
 *
 * ~~开页时读一次，之后只认自己这一页改的~~（作者 10-30 转来的用户反馈：「字体设置不同步，有时候切换了一些页面之类的情况，字体设置就又
 * 改回去了」）：甲页换了字体，乙页手里还是开页时那一整份，屏幕上照旧是旧字体；乙页随便改一格（拖栏宽、勾「仅显示此刻」），`save`
 * 把乙页那一整份写回去，甲页换的字体就被盖掉，下次打开又是旧的。
 *
 * - 只认这一把钥匙。`key === null` 是那边 `localStorage.clear()`，这一把也在里面。
 * - 键被清掉（`newValue === null`）：回默认，同从没存过。
 * - 这一页还没读过：不用管，头一次读的就是那边写下的那一份。
 */
function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== KEY) return;
  if (!loaded) return;
  current = parseStored(event.newValue);
  listeners.forEach((listener) => listener());
}

if (typeof window !== "undefined") window.addEventListener("storage", onStorage);

function save(): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // 存不下就这一次不存。界面已经按新值画了，下次打开回到默认——这比在作者调字号时
    // 弹一个他帮不上忙的错要好。
  }
}

export function getAppearance(): Appearance {
  load();
  return current;
}

export function setAppearance(patch: Partial<Appearance>): void {
  load();
  const next = { ...current, ...patch };
  if (
    next.leftWidth === current.leftWidth &&
    next.rightWidth === current.rightWidth &&
    next.rightWidthMigrated === current.rightWidthMigrated &&
    next.font === current.font &&
    sameTextLayout(next, current) &&
    sameTheme(next.theme, current.theme) &&
    next.collabSplit === current.collabSplit &&
    next.panesSwapped === current.panesSwapped &&
    next.rightWidthSwapped === current.rightWidthSwapped &&
    next.worldNowOnly === current.worldNowOnly &&
    next.outlineAllBeats === current.outlineAllBeats &&
    next.storyDetailsWidth === current.storyDetailsWidth &&
    next.storyOutlineShare === current.storyOutlineShare &&
    next.diffView === current.diffView &&
    next.railPosition === current.railPosition &&
    next.headerPinned === current.headerPinned &&
    sameSections(next.proposalSections, current.proposalSections) &&
    next.swapKeepLayoutWidth === current.swapKeepLayoutWidth
  ) {
    return;
  }
  current = next;
  save();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribe, getAppearance, () => DEFAULT_APPEARANCE);
}

/**
 * 只订阅「协作栏和中间那一块换没换」这一位（`variants/paneSwap.ts`）。三页的主体（`WriteSurface`、`PlanWorkbench`、
 * `WorldWorkbench`）要知道它，而它们都是大组件：订阅整份的话，拖栏宽时每一帧都在改这一份，整页跟着每一帧重画一遍、正文每一帧重量
 * 一趟节拍标签（`e2e/beat-label-remeasure.spec.ts` 数的「拖一次只量个位数趟」就是这么红的）。一位布尔值变了才重画。
 */
export function usePanesSwapped(): boolean {
  const swapped = useSyncExternalStore(
    subscribe,
    () => getAppearance().panesSwapped,
    () => DEFAULT_APPEARANCE.panesSwapped,
  );
  // 标签页布局里不换位置（作者 11-15 批，单子 order-tabs 第 2 节：左右互换是两组标签页整组对换，`paneSwap.ts` 那一套退休）。
  return useInTabs() ? false : swapped;
}

/**
 * 这一页贴着窗口右边、而且多半是窄的那一格：没有标签页那一层时是「换过位置」（正文 / 计划 / 世界观排到右边那一格），标签页布局里是「在右组」。
 * 只管**方向和折行**（往右长的弹层改往左长、抬头那几样折到下一行），不管排法——排法那一套（`swapRowStyle` 那几样）标签页里不用，读 `usePanesSwapped`。
 */
export function usePageOnRight(): boolean {
  const swapped = usePanesSwapped();
  const side = useTabSide();
  return swapped || side === "right";
}

/**
 * 只订阅定宽那一组的宽（标签页布局，`tabs/TabsWorkbench.tsx` 的 `TabGroups`；谁定宽见 `tabs/tabModel.ts` 的 `fixedGroup`）：`"collab"` 是协作那一格的宽
 * （`rightWidth`），`"page"` 是右组放页面时的宽（`rightWidthSwapped`，缺省窗口一半）。算法同 `effectiveRightWidth`（按窗口夹）。理由同 `usePanesSwapped`：
 * 拖故事线那几条线、改别的外观时不跟着重画；拖两组中间那条线时只有这一个数变，两组的页面另有 `memo` 挡着（`TabBody`）。
 */
export function useGroupWidth(width: "collab" | "page", windowWidth: number, pairSpace = 0): number {
  return useSyncExternalStore(
    subscribe,
    () => groupWidth(getAppearance(), width, windowWidth, pairSpace),
    () => groupWidth(DEFAULT_APPEARANCE, width, windowWidth, pairSpace),
  );
}

/** 只订阅图标栏位置（`railPosition`）这一格：图标栏、整页那一层的排法、往外弹的那几样看它；拖栏宽时不跟着重画（理由同 `usePanesSwapped`）。 */
export function useRailPosition(): RailPosition {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().railPosition,
    () => DEFAULT_APPEARANCE.railPosition,
  );
}

/** 只订阅「正文抬头钉住没有」这一位（`headerPinned`）：正文工具栏那颗图钉、抬头收不收看它。理由同 `usePanesSwapped`：拖栏宽时不跟着重画。 */
export function useHeaderPinned(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().headerPinned,
    () => DEFAULT_APPEARANCE.headerPinned,
  );
}

/** 只订阅提议列表各段开没开（`proposalSections`）：弹出栏那一块常驻在协作那一格里，拖栏宽时不跟着重画（理由同 `usePanesSwapped`）。存的那一份没换就是同一个对象。 */
export function useProposalSections(): Partial<Record<ProposalSection, boolean>> {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().proposalSections,
    () => DEFAULT_APPEARANCE.proposalSections,
  );
}

/** 只订阅「交换区域时不修改布局宽度」这一位（`swapKeepLayoutWidth`）：外观设置页与互换按钮看它，拖栏宽时不跟着重画（理由同 `usePanesSwapped`）。 */
export function useSwapKeepLayoutWidth(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().swapKeepLayoutWidth,
    () => DEFAULT_APPEARANCE.swapKeepLayoutWidth,
  );
}

/**
 * 只订阅左栏宽（`leftWidth`）这一个数：创作页章树和故事计划几页的左栏共用它（`variants/LeftRail.tsx`）。订阅的只是左栏那一层
 * 小组件，里面的内容是外面那个大组件画好递进来的，左栏跟着拖动每一帧重画时它们原样不动（理由同 `usePanesSwapped`）。
 */
export function useLeftWidth(): number {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().leftWidth,
    () => DEFAULT_APPEARANCE.leftWidth,
  );
}

/** 只订阅「仅显示此刻」这一位（世界观那一列）。理由同 `usePanesSwapped`：拖栏宽时不跟着每一帧重画。 */
export function useWorldNowOnly(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().worldNowOnly,
    () => DEFAULT_APPEARANCE.worldNowOnly,
  );
}

/** 只订阅「大纲页显示全部节拍」这一位（`outlineAllBeats`）：大纲页是大组件，拖栏宽时别跟着每一帧重画（理由同 `usePanesSwapped`）。 */
export function useOutlineAllBeats(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().outlineAllBeats,
    () => DEFAULT_APPEARANCE.outlineAllBeats,
  );
}

/**
 * 只订阅故事线那一块的两个数（左右排的详情宽、上下排的大纲比例）：订阅的只是那一块最外面那一层（`outline/StorySplit.tsx`），大纲那棵树、
 * 详情是大纲那一页画好递进去的，拖的时候每一帧只重画那一层（理由同 `useLeftWidth`）。两个数各订各的：返回的是原始值，不是新拼的对象。
 */
export function useStoryDetailsWidth(): number | null {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().storyDetailsWidth,
    () => DEFAULT_APPEARANCE.storyDetailsWidth,
  );
}

export function useStoryOutlineShare(): number | null {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().storyOutlineShare,
    () => DEFAULT_APPEARANCE.storyOutlineShare,
  );
}

/** 只订阅 diff 怎么看（`diffView`）这一格：胶囊条那颗开关、往 `<html>` 上挂那一格的那一处要它。理由同 `usePanesSwapped`。 */
export function useDiffView(): DiffView {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().diffView,
    () => DEFAULT_APPEARANCE.diffView,
  );
}

/** 只订阅主题这一格（外观页、「字」里正文纸面那一排、`theme/apply.ts`）。理由同 `usePanesSwapped`：拖栏宽时不跟着每一帧重画。 */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(
    subscribe,
    () => getAppearance().theme,
    () => DEFAULT_APPEARANCE.theme,
  );
}

/** 主题那一格变了就叫一声（`theme/apply.ts` 挂样式用；不是 React 组件）。 */
export function subscribeAppearance(listener: () => void): () => void {
  return subscribe(listener);
}

/** 只给测试：把这一份抹回默认，并且**忘掉「已经读过」**，好让下一条用例重新读一次。 */
export function resetAppearanceStore(): void {
  current = DEFAULT_APPEARANCE;
  loaded = false;
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* 读写不了就算了，`current` 已经回到默认。 */
  }
  listeners.forEach((listener) => listener());
}

/**
 * 只给测试：忘掉「已经读过」，**但不抹 localStorage**——等于刷新一次页面，下一次读从存下的那一份重来。判「重开之后还是拖过的
 * 那样」要它：只看内存里那一份的话，没存下去也照样对。
 */
export function reloadAppearanceStore(): void {
  current = DEFAULT_APPEARANCE;
  loaded = false;
  listeners.forEach((listener) => listener());
}

/**
 * 右边那一格此刻最宽多少：窗口宽的 `RIGHT_MAX_SHARE`，也不超过「窗口减图标栏、减左栏」（再宽这一行装不下）；无论如何不低于下限。
 * ~~「窗口减左栏」~~：作者 11-14 起最左边多一条图标栏（`ICON_RAIL_WIDTH`），这一行装得下的也少它那么宽。
 */
export function rightMaxWidth(windowWidth: number, leftWidth: number, rail: number): number {
  return Math.max(
    RIGHT_RANGE.min,
    // `+ 1e-9`：1440 × 0.7 在浮点里是 1007.999…，不垫这一点会落成 1007。
    Math.min(Math.floor(windowWidth * RIGHT_MAX_SHARE + 1e-9), Math.floor(windowWidth - rail - leftWidth)),
  );
}

/**
 * 两栏宽度落到这一刻的窗口上：左栏夹进 [180, 420]（窗口窄到连右栏的下限都让不出来时再收），右栏夹进 [260, `rightMaxWidth`]。
 *
 * ~~再一起让出正文那 520px，「谁更宽谁先让」~~——2026-10-01 起中间那一格可以被挤小（挤小了盖模糊，见上面那一段），这里只保证
 * 两栏加起来不超过窗口：拖左栏拖宽时，右栏要是因此装不下，右栏让（它的上限里本来就减着左栏）。
 *
 * 拖的时候按它夹（`ResizeHandle`）；画的时候也按它夹（`effectiveRightWidth`）——窗口变窄了，存下的那个数不改，屏幕上按这一刻的窗口
 * 夹回去，窗口再拉宽，作者拖的那个宽度还在。
 */
export function fitWidths(
  left: number,
  right: number,
  windowWidth: number,
  rail: number,
): { left: number; right: number } {
  const fitLeft = clamp(
    left,
    LEFT_RANGE.min,
    // 图标栏竖着时也占着这一行（`rail` = `railInRow(位置)`：在左 / 在右是 `ICON_RAIL_WIDTH`，在上 / 在下是 0，作者 11-19）。
    Math.max(LEFT_RANGE.min, Math.min(LEFT_RANGE.max, windowWidth - rail - RIGHT_RANGE.min)),
  );
  const fitRight = clamp(right, RIGHT_RANGE.min, rightMaxWidth(windowWidth, fitLeft, rail));
  return { left: fitLeft, right: fitRight };
}

/**
 * 换过位置、还没拖过时，右边那一格占窗口宽的多少。放的是正文 / 计划 / 世界观的主体：一半上下，正文一行三十来个字（1440 宽时 720，
 * 减掉 `px-14` 还剩 608）；无论如何不少于 `MIN_VISIBLE_CENTER_WIDTH`——那是正文一行二十个字的宽度，再窄中间就该糊上了。
 */
export const SWAPPED_RIGHT_SHARE = 0.5;

/** 换过位置、还没拖过时右边那一格多宽（按这一刻的窗口算，不存）。 */
export function defaultSwappedRightWidth(windowWidth: number): number {
  return Math.max(MIN_VISIBLE_CENTER_WIDTH, Math.round(windowWidth * SWAPPED_RIGHT_SHARE));
}

/** 存下的那个右栏宽：换过位置读 `rightWidthSwapped`（没拖过就是默认那一半），没换读 `rightWidth`。拖线改的也是这一个。 */
export function storedRightWidth(
  appearance: Pick<Appearance, "panesSwapped" | "rightWidth" | "rightWidthSwapped">,
  windowWidth: number,
): number {
  if (!appearance.panesSwapped) return appearance.rightWidth;
  return appearance.rightWidthSwapped ?? defaultSwappedRightWidth(windowWidth);
}

/**
 * 标签页布局里定宽那一组此刻画多宽（谁定宽见 `tabs/tabModel.ts` 的 `fixedGroup`）：`"collab"` 是协作那一格的宽（`rightWidth`，同原来协作栏）；`"page"` 是两组都是
 * 页面时右组那一页的宽（`rightWidthSwapped`），**没拖过是两组平分**剩下那一块（窗口 − 图标栏 − 列表栏，一人一半）——~~窗口一半~~（原来「换过位置」时右边那一格
 * 的缺省）：两组都放正文时左组只剩 1440 − 308 − 720 = 412，窄过 520 就糊了（TABS-1 截图 7）。按这一刻的窗口夹（`fitWidths`）。两组中间那条线拖的也是这一个
 * （`variants/ResizeHandle.tsx` 的 `group`）。
 */
export function groupWidth(
  appearance: Pick<Appearance, "leftWidth" | "rightWidth" | "rightWidthSwapped" | "railPosition">,
  width: "collab" | "page",
  windowWidth: number,
  pairSpace = 0,
): number {
  const rail = railInRow(appearance.railPosition);
  const stored =
    width === "collab"
      ? appearance.rightWidth
      : (appearance.rightWidthSwapped ?? Math.round((windowWidth - rail - railWidth(appearance.leftWidth)) / 2));
  return fitGroupWidth(appearance, stored, windowWidth, pairSpace);
}

/**
 * 定宽那一组想要 `wanted` 宽，按这一刻的窗口夹成画得出来的那个数。两组放的是同一种（`pairSpace` 是两组合起来多宽，见 `pairedRange`）时按两组同一套上下限夹，
 * 不然照旧按右栏那一套（`fitWidths`：最窄 260、最宽窗口 70%）。画（`groupWidth`）和拖（`ResizeHandle` 的 `group`）都走这一处。
 */
export function fitGroupWidth(
  appearance: Pick<Appearance, "leftWidth" | "railPosition">,
  wanted: number,
  windowWidth: number,
  pairSpace = 0,
): number {
  const rail = railInRow(appearance.railPosition);
  const fit = fitWidths(appearance.leftWidth, wanted, windowWidth, rail);
  if (!(pairSpace > 0)) return fit.right;
  const range = pairedRange(pairSpace, windowWidth, fit.left, rail);
  return clamp(Math.round(wanted), range.min, range.max);
}

/**
 * 两组放的是同一种（都是页面 / 都是协作，`tabs/tabModel.ts` 的 `pairedGroups`）时，定宽那一组的上下限——**两组同一套**（作者 11-19 看 RAILPOS 截图时同意、
 * CONTROL 定「取较严的那个」，单子 order-1119-layout-text B 第 0 条）：互换是把定宽那一组写成另一组的宽（`swapWidthPatch`），两组各有各的上下限的话，互换前
 * 摆得出来的摆法互换后夹掉一截、换回去也回不到原样（RAILPOS 报：右组拖到最宽 1008，左组只剩 192，互换后右组夹到 260）。
 *
 * - 定宽那一组本来是 [260, `rightMaxWidth`]，另一组占剩下的，也就是 [`space` − `rightMaxWidth`, `space` − 260]；两组同一套就是最窄取两个最窄里大的那个、最宽取
 *   两个最宽里小的那个。`space` 是两组合起来多宽（中间那条线不占宽），量的是那一层（`TabGroups`），不从窗口往回算：列表栏收没收、这一页的列表栏最窄多宽
 *   （`railWidth` 的 `floor`）都已经在里面。
 * - 1440 宽、图标栏在上：侧栏开着两组共 1200，各在 [260, 940]；侧栏收着共 1396（~~1440~~：作者 11-21 起收着留一条 44 宽的竖条，`tabs/ListStrip.tsx`；`rightMaxWidth` 照旧减着列表栏那 240，最宽 1008），各在 [388, 1008]（~~[432, 1008]~~）。
 * - 窄到两组连 260 都给不起（`space` < 520）：两组一样宽（一人一半），互换照样不变样。
 */
export function pairedRange(space: number, windowWidth: number, leftWidth: number, rail: number): { min: number; max: number } {
  const whole = Math.round(space);
  const min = Math.min(Math.max(RIGHT_RANGE.min, whole - rightMaxWidth(windowWidth, leftWidth, rail)), Math.floor(whole / 2));
  return { min, max: whole - min };
}

/**
 * 右边那一格此刻画多宽：存下的那个（`storedRightWidth`，换没换各一个）按这一刻的窗口夹（`fitWidths`）。所有按右栏宽度摆位置的地方
 * 都读它，不读存下的数。
 */
export function effectiveRightWidth(
  appearance: Pick<Appearance, "leftWidth" | "rightWidth" | "panesSwapped" | "rightWidthSwapped" | "railPosition">,
  windowWidth: number,
): number {
  return fitWidths(appearance.leftWidth, storedRightWidth(appearance, windowWidth), windowWidth, railInRow(appearance.railPosition)).right;
}
