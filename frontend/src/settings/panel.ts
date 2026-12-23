import { SHORTCUT_GROUPS } from "../shortcuts";
import { PERSONA_CATEGORY_LABEL } from "./persona";
import {
  REASONING_EFFORTS,
  type MaskedApiKey,
  type ProviderProfile,
  type QualifiedModel,
  type ReasoningEffort,
} from "../api/settings";
import type { ProviderProtocol } from "../api/providerProtocol";
import type { SkillSummary } from "../api/skills";
import type {
  BookMap,
  IndexedName,
  LedgerStopReason,
  LedgerThreadList,
  LedgerThreadStatus,
  MapSegment,
  MapSegmentState,
  OrganizerChapterState,
  OrganizerStatus,
} from "../api/organizer";

/**
 * 设置面板的判断，一条 React 都不含。
 *
 * 和 `history/versions.ts` 分家的理由相同：界面点得动、判断验不动。「没碰输入框
 * 时该发什么」「启用池该由哪几份并出来」「那句常驻说明怎么写」都是能单独钉住的
 * 事实，混进组件里之后唯一的验证方式就是点一遍界面——而那种测试问的是渲染。
 */

/*
  ~~`SETTINGS_TITLE = "项目设置"`：书里那个设置框的标题，也是作品菜单里那一项的字~~——作者 11-15「设置也做成全局页面吧」：书里的设置是图标栏「设置」那一页，
  那个框（`SettingsModal` 的 `scope="work"`）和这个名字一起删了（CONTROL 11-15）；屏幕上不再有「项目设置」四个字。
*/

/**
 * 「设置」：书架上那颗按钮和它开的框的标题（`packages/library.ts` 的 `HOME_SETTINGS_LABEL` 就是它），也是书里图标栏那一项、设置页列表栏抬头上的字。
 *
 * 作者 2026-09-12 对着主页那颗「⚙ 项目设置」：「这个不应该是项目设置，应该是通用的吧？修改为设置即
 * 可」。主页上没有打开着的书，框里跟书绑定的那几块也就不在（见 `INDEX_BOOK_BOUND_ON_HOME`）。~~在一本书里面从「作品菜单 → 项目设置」打开时照旧叫「项目设置」~~
 * ——11-15 起书里也叫「设置」（设置页）。
 */
/** 「在 AI 工具里连接」那一类的名字（MCP 第一步 1b，`ConnectPanel.tsx` 里那一份是同一个）。 */
export const CONNECT_CATEGORY_LABEL = "在 AI 工具里连接";

export const GENERAL_SETTINGS_TITLE = "设置";

/*
 * ~~`BOOK_BOUND_ON_HOME`：从主页打开设置时，向量检索那一节换成的那一句~~——作者 10-26 定删掉嵌入模型（第 2f 步，`docs/调研-分层索引替换上下文检索-20261025.md`
 * 第八节），向量检索那一节整个没了。主页上跟书走的只剩索引层的进度和翻看（`INDEX_BOOK_BOUND_ON_HOME`）。
 */

/**
 * 设置框是**从哪儿打开的**。
 *
 * ~~定义在 `ModelPanel.tsx`~~ —— 搬到这里（⑤ 写作守则那一栏）。左边那一列现在要按它过滤
 * 分类，而这个文件是判断层：`ModelPanel` import 它，它不能反过来 import `ModelPanel`，
 * 否则两个文件互相 import。搬过来而不是在这边另写一个同样的联合类型——同一件事写两遍，
 * 迟早只有一处跟着改。`ModelPanel` 仍旧 re-export 它，已经从那儿 import 的人不用动。
 */
export type SettingsScope = "work" | "home";

/** 左侧分类。**由数组驱动**：加一项是加数据，不是改结构（design 8.7）。 */
// ~~`"collab"`~~：「协作」那一类单 32 整个拿掉了（里面只有那两项设置）。
// `"connect"`：「在 AI 工具里连接」（MCP 第一步 1b，`ConnectPanel.tsx`）。
// `"about"`：「关于」（EXP-BATCH46 第 2 条，作者 12-08 批）：版本号 + 这一版的更新说明（`AboutPanel.tsx`）。
// `"shortcuts"`：「快捷键」（单子 FINDWRITE 第 6 节）：一张表列出现有的快捷键（`ShortcutsPanel.tsx`，列哪几条在 `shortcuts.ts`）。
// `"usage"`：「用量」（EXPORTUSE 第 2 节）：按月、按书、按模型列 token，能填单价（`UsagePanel.tsx`）。
export type SettingsCategoryId = "appearance" | "typography" | "model" | "connect" | "works" | "usage" | "rules" | "skills" | "persona" | "shortcuts" | "developer" | "about";

/**
 * 打开设置框以后落到哪一节（单子 order-compaction-fix：对话底下「窗口太小」那一句的「前往设置」）。
 * - `context-windows`：「模型」那一类里某一档的「上下文窗口设置」。那一节只在作者点开一档以后才画（作者 10-04「只有点击已有档案……才会显示下面的模型列表」），
 *   所以带上是哪一档（`profileId`：这本书对话用的那个模型所在的档；找不到是 `null`，那就只落到「模型」那一类，不替作者挑一档）。
 */
export type SettingsLanding = { section: "context-windows"; profileId: string | null };

export type SettingsCategory = {
  id: SettingsCategoryId;
  label: string;
  /** 列表栏收起时那一条竖条上的那一个字（`SettingsPage`）；不给是类名头一个字。「在 AI 工具里连接」头一个字是「在」，看不出是什么，给「连」。 */
  mark?: string;
  /**
   * 这一类**跟着一本书走**：主页上没有打开的书，整类不画。
   *
   * 和 `INDEX_BOOK_BOUND_ON_HOME` 那一句不是一回事，别混（~~`BOOK_BOUND_ON_HOME`，「向量检索」那一节，第 2f 步删了~~）：那句话是给
   * 「索引层」**一节**写的——那一节所在的「模型」这一类在主页上照样有意义（服务商、启用哪些模型、索引模型都跟机器走），
   * 所以那里画出来再说一句「打开一本书之后在这里看」。写作守则**整栏**在主页上都没有意义
   * （守则存在作品包里），画出来再说一句等于请作者去改一份不存在的东西。
   */
  bookBound?: true;
};

/**
 * 「作品文件夹」这四个字，**只有这一份**。
 *
 * 左边那个分类按钮用它，`packages/library.ts` 那句「名单是空的」也用它——因为那
 * 句话的全部作用就是把作者送到这一格来。两处各写一遍，改一次名字就有一处会留在
 * 原地，而作者会照着一句指路的话去找一个不存在的分类。
 */
export const WORKS_CATEGORY_LABEL = "作品文件夹";

/**
 * 现在有两项。
 *
 * **不预置灰掉的「外观 / 导出」占位。** 一个点不开的分类在作者眼里不是「以后会
 * 有」，是「这里坏了」——空分类比没有分类更像 bug（design 8.7）。第二项不是占位：
 * 它点得开，里面有一个真的输入框和一句「程序现在去这儿找」。
 *
 * 「模型」在前：`SettingsModal` 的 `initialCategory` 缺省是 `"model"`，停用态那句
 * 「前往设置」也落在它上面。
 */
/*
 * ~~「协作」这一节（⑤：接着哪条对话）：`COLLAB_CATEGORY_LABEL = "协作"`，里面两项「超时时间（分钟）」「跨章超过超时时间时，直接开新对话」~~——
 * EXP-BATCH13 单 32（作者 11-10「取消这个设定，只要用户不换对话，就应该永远在这个对话里」）：「跨章 + 超时另开」整条删了，这一类里没有别的东西，
 * 整类拿掉（同 10-15 live mode 开关拿掉那样，老设置文件里带着那两个键后端照样读得了）。
 */

/**
 * 「写作守则」（C1）。**跟着书走**：守则存在作品包里（`design.md §5`：作品包内的
 * `writing_rule` 表），所以主页上整栏不画（`bookBound`）。
 */
export const RULES_CATEGORY_LABEL = "写作守则";

/**
 * 「技能」（`docs/skills-design.md` §4）。**两个页面上都画**：技能放在全程序一份的
 * `data/skills` 里，跟着人走、不跟着书走（~~同「协作」~~：那一类单 32 拿掉了）。~~只有清单里写作守则那一项跟着书走，主页上滤掉那一项~~：作者 10-11
 * 把写作守则从技能列表里拿掉了（`skillsShown`），清单里没有跟着书走的东西了。
 */
export const SKILLS_CATEGORY_LABEL = "技能";

/** 「外观」（主题）这两个字只有这一份：设置页列表栏、书架设置框、别处指路都用它。 */
export const APPEARANCE_CATEGORY_LABEL = "外观";

/**
 * 「正文排版」（作者 11-19：「这一部分可以也同步在设置中提供，双方共享相同的设置值」，单子 order-1119-layout-text B 第 1 条）：正文工具栏「字」那一片的
 * 同一套（`TextSettings.tsx`），读写同一份值。单开一类、不塞进「外观」：外观那一类讲的是颜色（主题），这一套是排字（字号、缩进、间距），十来格加一块预览，
 * 放进外观要往下翻一屏才找得到。跟着这台电脑，主页和书里都画。
 */
export const TYPOGRAPHY_CATEGORY_LABEL = "正文排版";

/**
 * 「关于」那一类（EXP-BATCH46 第 2 条，作者 12-08 批：「设置里加一页『关于』：版本号 + 更新说明」）的几个字。
 * 更新说明是出包时带进包里的那一份（`GET /app/changelog`），用协作栏同一套 Markdown 画；开发时没有。
 */
export const ABOUT_CATEGORY_LABEL = "关于";
export const ABOUT_VERSION_LABEL = "版本";
export const ABOUT_NOTES_TITLE = "更新说明";
/** 后端说 `dev`（开发时跑的源码，不是包）时版本那一格印的字。 */
export const ABOUT_DEV_VERSION = "开发版";
/** 这一版没带更新说明（开发版、12-09 以前出的包）。 */
export const ABOUT_NO_NOTES = "这个版本没有附带更新说明。";
export const ABOUT_LOADING = "正在读取…";
export const ABOUT_LOAD_FAILED = "无法读取版本信息。";

/** 版本那一格怎么印：`dev` 印「开发版」，别的原样（`20261209-1a2b3c4` 那样，日期-短 sha）。 */
export function aboutVersionText(version: string): string {
  return version === "dev" ? ABOUT_DEV_VERSION : version;
}

/** 「用量」那一类（EXPORTUSE 第 2 节，`UsagePanel.tsx`、`usage.ts`）。 */
export const USAGE_CATEGORY_LABEL = "用量";

/** 「快捷键」那一类（FINDWRITE 第 6 节）。 */
export const SHORTCUTS_CATEGORY_LABEL = "快捷键";
/** 「快捷键」那一页的小节标题（`shortcuts.ts` 的各组），给设置页的搜索。 */
const SHORTCUT_SECTION_TITLES: readonly string[] = SHORTCUT_GROUPS.map((group) => group.title);

export const SETTINGS_CATEGORIES: readonly SettingsCategory[] = [
  // 外观（主题，单子 order-themes 第 4 节，作者 11-15 批）：「通用 · 所有书都用这一份」那一组的第一类；跟着这台电脑（`appearance.ts`），主页和书里都画。
  { id: "appearance", label: APPEARANCE_CATEGORY_LABEL },
  // 正文排版（单子 order-1119-layout-text B 第 1 条）：紧跟外观。
  { id: "typography", label: TYPOGRAPHY_CATEGORY_LABEL },
  { id: "model", label: "模型" },
  // 在 AI 工具里连接（MCP 第一步 1b，设计第一节「设置里加一页」）：连接钥匙、地址跟着这台电脑走，主页和书里都画。
  { id: "connect", label: CONNECT_CATEGORY_LABEL, mark: "连" },
  { id: "works", label: WORKS_CATEGORY_LABEL },
  // 用量（EXPORTUSE 第 2 节）：书架上每一本都算，单价跟着这台电脑；主页和书里都画。
  { id: "usage", label: USAGE_CATEGORY_LABEL },
  { id: "rules", label: RULES_CATEGORY_LABEL, bookBound: true },
  { id: "skills", label: SKILLS_CATEGORY_LABEL },
  // AI 人设（单子 order-fe-persona，作者 11-12）：存在用户设置里，跟着人走，主页和书里都画。
  { id: "persona", label: PERSONA_CATEGORY_LABEL },
  // 快捷键（FINDWRITE 第 6 节）：跟着程序走，主页和书里都画。
  { id: "shortcuts", label: SHORTCUTS_CATEGORY_LABEL },
  // 开发者（单子 order-debug-mode 第 1 节，作者 11-15）：跟着这台电脑（`developerMode.ts`），主页和书里都画。
  { id: "developer", label: "开发者" },
  // 关于（EXP-BATCH46 第 2 条）：这一份程序的版本号和更新说明，跟着程序走，主页和书里都画；照常见软件放在最后。
  { id: "about", label: ABOUT_CATEGORY_LABEL },
];

/** 「开发者」那一类里那一个开关（单子 order-debug-mode 第 1 节）。 */
export const DEVELOPER_MODE_LABEL = "开发者模式";
/** 开关底下那一句说明。 */
export const DEVELOPER_MODE_HINT = "打开后，左侧图标栏多一个「调试」，可以查看每一轮发给 AI 的全部内容。只对这台电脑生效。";

/**
 * 设置页列表栏的分组和先后（作者 11-15 批，单子 order-history-settings-pages，exp 截图 10 / 11）：「本书」写作守则；「通用 · 所有书都用这一份」模型、技能、
 * 人设、作品文件夹。~~设置框左边一列按 `SETTINGS_CATEGORIES` 的先后~~（书架上那个框照旧按它）。名字照 `SETTINGS_CATEGORIES`（人设那一类叫「智能体人设」，
 * 单子：照 panel.ts 现在的名字）。
 */
export const SETTINGS_PAGE_GROUPS: readonly { readonly key: "book" | "general"; readonly title: string; readonly ids: readonly SettingsCategoryId[] }[] = [
  { key: "book", title: "本书", ids: ["rules"] },
  // 「开发者」排在通用那一组~~最后~~（单子 order-debug-mode 第 1 节）倒数第二：12-09 「关于」排到了它后面。
  // 「外观」排在通用那一组最前（单子 order-themes 第 4 节）。
  // 「正文排版」紧跟「外观」（单子 order-1119-layout-text B 第 1 条）。
  // 「在 AI 工具里连接」紧跟「模型」（MCP 第一步 1b）。
  // 「关于」排在通用那一组最后、「开发者」之后（EXP-BATCH46 第 2 条）。
  // 「快捷键」排在「作品文件夹」之后、「开发者」之前（FINDWRITE 第 6 节）。
  // 「用量」紧跟「作品文件夹」（EXPORTUSE 第 2 节）。
  { key: "general", title: "通用 · 所有书都用这一份", ids: ["appearance", "typography", "model", "connect", "skills", "persona", "works", "usage", "shortcuts", "developer", "about"] },
];

/**
 * 设置页的搜索（单子：「按分类名和每一类里的小节标题筛，例搜「上下文窗口」剩「模型」」）：每一类里屏幕上那几节的标题。字照各面板里画的那几个
 * （改了面板里的标题这里跟着改；设置页的单元测试按几个常用词查）。
 */
export const SETTINGS_SECTION_TITLES: Readonly<Record<SettingsCategoryId, readonly string[]>> = {
  appearance: ["主题", "自定义", "主配色", "正文纸面", "最左栏", "强调色", "背景图", "深色", "图标栏位置", "布局互换", "交换区域时不修改布局宽度"],
  typography: ["字体", "字号", "宽度", "缩进", "首行缩进", "悬挂缩进", "段前", "段后", "行距", "段落间显示空行", "预览"],
  model: ["服务商档案", "对话模型", "正文模型", "索引层", "上下文窗口设置", "启用的模型", "思考深度"],
  connect: ["地址", "连接钥匙", "采纳与交接单确认", "弹框确认", "MCP", "Claude Code", "Codex", "Gemini CLI", "Antigravity", "权限配置"],
  rules: ["适用范围", "新的写作守则"],
  skills: ["技能文件夹", "重新读取"],
  persona: ["人设列表", "改写用的模型", "新建人设"],
  works: ["作品文件夹的路径", "现在去这儿找"],
  usage: ["输入", "输出", "缓存读", "缓存写", "轮数", "单价", "金额", "token"],
  shortcuts: SHORTCUT_SECTION_TITLES,
  developer: [DEVELOPER_MODE_LABEL, "调试"],
  about: [ABOUT_VERSION_LABEL, ABOUT_NOTES_TITLE],
};

/** 这一类搜得到 `query` 没有（分类名或小节标题里有它；不分大小写；空的算搜得到）。 */
export function settingsCategoryMatches(category: SettingsCategory, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return [category.label, ...SETTINGS_SECTION_TITLES[category.id]].some((title) => title.toLowerCase().includes(needle));
}

/**
 * 这一次打开该列哪几类。
 *
 * **判断落在这里，不落在 `SettingsModal` 的 JSX 里**：同 `SETTINGS_CATEGORIES` 头上那条
 * ——左边那一列是数据驱动的，「哪几类算数」也是数据上的事，验得动。在一本书里面（缺省）
 * 一类不少；主页上滤掉跟着书走的那些。
 */
export function categoriesFor(
  scope: SettingsScope,
): readonly SettingsCategory[] {
  return scope === "home"
    ? SETTINGS_CATEGORIES.filter((category) => category.bookBound !== true)
    : SETTINGS_CATEGORIES;
}

// ---------------------------------------------------------------------------
// 写作守则这一栏的人话
// ---------------------------------------------------------------------------

/**
 * 说明摆在作者动手之前，同 `WORKS_ROOT_EXPLANATION` 的位置（~~`COLLAB_EXPLANATION`~~：「协作」那一类单 32 拿掉了）。
 *
 * 两件事一句话说完：**全书一份**（不分章、不分对话、不按时间点生效——作者定过「全书一份」，
 * `design.md §9.1`），以及**每一轮都会带给 AI**（它进开场清单，所有对话同享）。
 */
export const RULES_EXPLANATION = "全书一份，每一轮都会带给 AI。可以给一条守则勾上适用范围，它就只在写那几类内容时照做；不勾是全部。";

/**
 * 适用范围那一排小签（作者 10-21 使用意见第 8 条，四档见 `ruleScopes.ts`）的名字：读屏念「第 N 条写作守则的适用范围」。
 * 小签本身的字就是那一档的名字（「正文」「大纲」……）加一颗「全部」，按下去的那几颗 `aria-pressed`。
 */
export const RULES_SCOPE_LABEL = "适用范围";

/** 一条都还没有时那一句。**说清它还有另一条来路**：AI 会提议，作者不必全手写。 */
export const RULES_EMPTY = "还没有写作守则。作者在对话里说出偏好时，AI 会提议加进来。";

export const RULES_ADD_LABEL = "＋ 新增一条";

/** 新增那一行里的输入框自己的名字。**不能和列表里已有那些同名**，否则读屏和测试都分不开。 */
export const RULES_DRAFT_LABEL = "新的写作守则";

/** 打完字按这一颗才发出去（服务端不收空正文，所以先打字、再添加）。 */
export const RULES_SUBMIT_LABEL = "添加";

/** 停用的那一条灰着**留在原处**，不挪到最后（§8.1 第 2 条，作者看到再改）。 */
export const RULES_ENABLED_LABEL = "启用";

export const RULES_DELETE_LABEL = "删除";

/**
 * 正文全是空白的守则不发。
 *
 * 后端 `writing_rules.py` 收之前先 `strip()`，空的 422（`test_writing_rules.py` 逐条钉着）。
 * 前端先挡一道不是为了省一次往返，是为了**别把一条发不出去的空行画进列表**：作者按下
 * 「＋ 新增一条」、什么都没打就走开，屏幕上那一行会留着，而包里没有它。
 */
export function writingRuleTextProblem(typed: string): string | null {
  return typed.trim().length === 0 ? "守则不能是空的。" : null;
}

// ---------------------------------------------------------------------------
// 技能这一栏的人话与判断（`docs/skills-design.md` §4）
// ---------------------------------------------------------------------------

/*
  用字：界面上一律叫「技能」，不出现「frontmatter」「YAML」这类词（设计 §4 最后一条）。
  认不出那一行的原因是后端写的、原样显示，那几句由后端负责避开这些词。
*/

/** 路径底下那一句：怎么加一个技能。 */
export const SKILLS_HOW_TO = "在这个文件夹里建一个文件夹、放一个 SKILL.md 就是一个技能。";

/**
 * 文件夹还不存在时那一句。**不替作者建**：同作品文件夹那一格（`WORKS_ROOT_MISSING`）的裁决
 * ——磁盘上的文件夹由作者自己建，程序不动；设计 §5 也没有建文件夹的接口。路径照样摆在上面，
 * 他照着去 Finder 里建就行。
 */
export const SKILLS_ROOT_MISSING = "还没有这个文件夹，建一个就行。";

export const SKILLS_RELOAD_LABEL = "重新读取";

export const SKILLS_ENABLED_LABEL = "启用";

/** 内置技能的来源：随程序一起发的，不在作者的技能文件夹里。 */
export const SKILLS_BUILTIN_SOURCE = "内置";

/**
 * 技能分两类（作者 10-11：「所谓外部技能，就是用户在 data/skills 里自己放的技能」「内置技能是现在的这些技能」）：
 *
 * - **内置技能**：随程序一起发的（`source: "builtin"`，`backend/builtin_skills`）；
 * - **外部技能**：作者放进技能文件夹的（`source: "file"`，`data/skills/<文件夹>`）。同一个文件夹名两边都有时后端只列作者那份，
 *   它就是外部的（现有规矩，后端 `scan_file_skills`）。
 *
 * ~~写作守则那一项（`source: "managed"`）也列在技能里~~：作者 10-11「写作守则拆分回普通功能，在项目设置-写作守则中管理就好，不必硬凑
 * skill」。后端照旧回它（常驻、进上下文清单那一段，作者「不用刻意去改掉其 skill 属性」），**前端两类里都不列**。
 *
 * 设置「技能」一栏分割线下面那一组（`SkillsPanel`）、上下文「技能」那一块底下那两颗（`ForcedSkillsBlock` → `PickerHost`）都按这两类分。
 */
export type SkillKind = "builtin" | "file";

export const SKILL_KINDS: readonly { id: SkillKind; label: string }[] = [
  { id: "builtin", label: "内置技能" },
  { id: "file", label: "外部技能" },
];

/**
 * 「内置技能总览」（作者 10-11：「在内置技能中，保证「技能总览」是在顶端第一个的。在添加内置技能的选择modal中也一样」「技能总览改名为
 * 「内置技能总览」」）。按 id 认（id 就是文件夹名）、只在内置那一类里认：作者放一个同名文件夹盖掉它，那一份是外部的，不排第一。
 */
export const BUILTIN_OVERVIEW_ID = "内置技能总览";

/** 内置那一类：「内置技能总览」挪到最前面，其余的先后不动。外部那一类原样。 */
export function overviewFirst<T extends Pick<SkillSummary, "id" | "source">>(kind: SkillKind, skills: readonly T[]): T[] {
  if (kind !== "builtin") return [...skills];
  const isOverview = (skill: T) => skill.source === "builtin" && skill.id === BUILTIN_OVERVIEW_ID;
  return [...skills.filter(isOverview), ...skills.filter((skill) => !isOverview(skill))];
}

/**
 * 外部那一类空着时那一句（作者 10-11 要的「外部技能」那一格，CONTROL 定的字）。设置里路径就摆在上面，说「上面的技能文件夹」；上下文
 * 「添加外部技能」框里没有路径，把后端给的那一条整个写出来（`externalSkillsEmptyIn`）。叫法照这一栏：「技能文件夹」。
 */
export const SKILLS_FILE_EMPTY = "还没有外部技能：在上面的技能文件夹里建一个文件夹、放一个 SKILL.md，就会出现在这里。";

export function externalSkillsEmptyIn(root: string): string {
  return `还没有外部技能：在技能文件夹 ${root} 里建一个文件夹、放一个 SKILL.md，就会出现在这里。`;
}

/**
 * 设置里这一类列哪几项、按什么先后：只列这一类的（写作守则那一项两类里都不在），按名字排；内置那一类「内置技能总览」在最前面。
 *
 * 名字按拼音排（`zh` 的排序规则），同名的按 id 兜底，不靠数组顺序。后端也按名字排（码位），这里再排一次，是因为「先后」是屏幕上的事、
 * 这一层验得动。~~写作守则那一项在最上面~~、~~主页上滤掉写作守则那一项（`scope`）~~：作者 10-11 拿掉了这一项，两处都不列，也就不用分主页。
 */
const BY_NAME = new Intl.Collator("zh-Hans-CN");

export function skillsShown<T extends Pick<SkillSummary, "id" | "name" | "source">>(kind: SkillKind, skills: readonly T[]): T[] {
  const sorted = skills
    .filter((skill) => skill.source === kind)
    .sort((a, b) => BY_NAME.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return overviewFirst(kind, sorted);
}

/**
 * 这一项**有没有开关**：认不出的那一项有、但灰着——这个函数回答的是「点不点得动」。内置技能和作者的技能一样有开关（开关按 id 记在
 * 全局设置里）。写作守则那一项（后端照旧回、前端不列）也回 `false`：它没有总开关，开不开由每条守则自己定（设计 §3）。
 */
export function skillToggleable(skill: Pick<SkillSummary, "source" | "error">): boolean {
  return skill.source !== "managed" && skill.error === null;
}

/**
 * 来源那一格：`skills/<文件夹>`（和磁盘上那个小写的文件夹同名）或「内置」。内置技能**不写文件夹名**：它不在上面那条路径底下，
 * 写成 `skills/…` 作者会去那里找。~~写作守则那一项写「由写作守则管理（本书）」~~：那一项不列了。
 */
export function skillSourceLabel(skill: Pick<SkillSummary, "source" | "folder">): string {
  if (skill.source === "builtin") return SKILLS_BUILTIN_SOURCE;
  return skill.folder === null ? "skills" : `skills/${skill.folder}`;
}

// ~~协作 · 接着哪条对话：`COLLAB_TIMEOUT_LABEL`「超时时间（分钟）」、`COLLAB_CROSS_CHAPTER_LABEL`「跨章超过超时时间时，直接开新对话（不勾就先问一下）」、
// `COLLAB_EXPLANATION`「距上一句超过超时时间、这一句又换了一章时，这句话另起一条对话。」、`collabTimeoutProblem`~~——单 32 连同那一类拿掉了。

// ---------------------------------------------------------------------------
// 作品文件夹这一格的人话
// ---------------------------------------------------------------------------

/**
 * 这一格存在的理由，写给作者看的那一版。
 *
 * 作者 2026-09-08 的裁决：「设置里我自己填个文件夹」。他的书在一个文件夹里，而
 * 「切换作品」只认另一个，于是名单空了、连切回他正开着的那一部都是 404——**而屏幕
 * 上没有一个字说程序去哪儿找过**。所以这一格的说明和下面那行 `effective` 是一件
 * 事的两半：一句说「你可以改」，一行说「现在到底是哪儿」。
 */
export const WORKS_ROOT_EXPLANATION =
  "程序去这个文件夹里找你的作品。改了之后，「切换作品」列出来的就是这儿的。";

/** 输入框自己的名字。**不能跟左边那个分类按钮同名**，否则读屏和测试都分不开这两个。 */
export const WORKS_ROOT_LABEL = "作品文件夹的路径";

/** 那一行「程序现在去哪儿找」前面的四个字。 */
export const WORKS_ROOT_EFFECTIVE_LABEL = "现在去这儿找";

/**
 * 输入框空着时里面那行灰字。
 *
 * 它要在作者打第一个字**之前**就把「空着 = 用默认位置」说清楚——不然清空输入框
 * 这个动作看着像「什么都没填，那就别动」，而它真正的意思是「退回默认」。
 */
export const WORKS_ROOT_PLACEHOLDER = "留空就用默认位置";

/** 和 placeholder 同一件事，说给已经填过东西、正打算清掉的人听。 */
export const WORKS_ROOT_BLANK_NOTE = "清空这一栏，就退回默认位置。";

/**
 * 文件夹还不存在时那句。
 *
 * **只是说一声，不拦保存，也不问「要不要建」。** 作者这一轮的裁决后半句是硬的：
 * 磁盘上一个文件都不动。他可能是先填好路径再去 Finder 里建那个文件夹，也可能是外
 * 接盘还没插——这两种情况下弹一个「要不要建」都是在替他做决定。
 */
export const WORKS_ROOT_MISSING = "这个文件夹还不存在。";

/**
 * 被环境变量顶着时那句。
 *
 * 提环境变量的**名字**，不提它的值：值是一条绝对路径，而这一屏已经有 `effective`
 * 在说真正生效的是哪儿了，再印一遍只是多一处会和真相分家的地方。
 */
export const WORKS_ROOT_ENV_NOTE =
  "现在由环境变量 NAVELSTAR_WORKS_HOME 说了算，在这里改不生效。";

/**
 * 这一格是不是只能看不能改。
 *
 * **写成一个函数、收一个裸字符串**，和 `effortChoice` 同一条：`source` 从后端来，
 * 哪天多一个来源（比如命令行参数赢过设置），这里只是「不是 env，所以能改」——而
 * 把它收成三选一的联合类型，那一天整份响应会被判成畸形，作者的设置整格打不开，
 * 而后端一个字都没错。
 */
export function worksRootLocked(source: string): boolean {
  return source === "env";
}

// ---------------------------------------------------------------------------
// 备份文件夹（EXP-BATCH46 第 1 条，作者 12-08 批；后端 `backend/auto_backup.py`）。和作品文件夹在同一页、同一个口径：
// 作者自己填路径，不替他建文件夹，找不到就照实说。字照常见软件的说法（作者 11-11）。
// ---------------------------------------------------------------------------

/** 这一格的小标题（作品文件夹那一页上的第二格）。 */
export const BACKUP_ROOT_TITLE = "备份文件夹";

/**
 * 说明摆在作者动手之前：备什么、什么时候备、不备什么、怎么拿回来、建议放哪儿。~~「每小时自动把每本书备份一份」「可以用「导入作品包」恢复」~~（RESTORE，CONTROL 定）：
 * BACKUP2 起按内容比对、停笔 10 分钟就补，不是每小时；恢复走书架上的「从备份恢复」（恢复成新书），导入作品包是覆盖当前那本。
 */
export const BACKUP_ROOT_EXPLANATION =
  "书有改动时，自动备份到这个文件夹（包括正文、设定和协作对话，不包括历史版本和 API Key），可以在书架上「从备份恢复」。建议选另一块磁盘或网盘同步的文件夹。";

/** 保留几份。 */
export const BACKUP_ROOT_KEEP_NOTE = "保留最近 7 天每天一份，更早的每周一份，保留 8 周。";

/** 输入框的名字（不能和小标题同名，读屏和测试分不开）。 */
export const BACKUP_ROOT_LABEL = "备份文件夹的路径";

export const BACKUP_ROOT_PLACEHOLDER = "留空就不自动备份";

/** 后端展开以后的那条路径前面那几个字。 */
export const BACKUP_ROOT_EFFECTIVE_LABEL = "备份到";

/** 填了、但文件夹找不到。只说一声，不拦保存、不问要不要建（同 `WORKS_ROOT_MISSING`）。 */
export const BACKUP_ROOT_MISSING = "找不到这个文件夹。请确认磁盘已连接、路径正确；程序不会自动创建它。";

export const BACKUP_NOW_LABEL = "立即备份";
export const BACKUP_NOW_RUNNING = "正在备份…";

/**
 * 「立即备份」灰着时旁边那一句（为什么点不了）。`null` 是能点。按**存下来的**那一份判断：输入框里改了没保存的不算。
 */
export function backupNowBlocked(saved: { backupRoot: string; exists: boolean } | null): string | null {
  if (saved === null) return null;
  if (saved.backupRoot.trim() === "") return "先填写备份文件夹并保存，才能备份。";
  if (!saved.exists) return "备份文件夹找不到，无法备份。";
  return null;
}

/** 「立即备份」做完以后按钮旁边那一句：几本成功、哪本没成功、为什么。 */
export function backupRunSentence(results: readonly { title: string; ok: boolean; reason: string | null }[]): string {
  if (results.length === 0) return "书架上没有书，没有可备份的。";
  const done = results.filter((one) => one.ok).length;
  const failed = results.filter((one) => !one.ok);
  if (failed.length === 0) return `已备份 ${done} 本。`;
  const why = failed.map((one) => `《${one.title}》${one.reason ?? "备份失败。"}`).join("");
  return `已备份 ${done} 本，${failed.length} 本未备份：${why}`;
}

/**
 * key 输入框的状态。
 *
 * 「有没有被碰过」是一个**独立于内容**的事实，不能从「输入框是不是空的」推出来：
 * 空输入框既可能是「作者没管它」（要保持不变），也可能是「作者把它清空了」
 * （要显式清除）。两者发出去的东西不一样，所以这里记的是有没有碰过。
 */
export type KeyEdit = { touched: false } | { touched: true; value: string };

export const UNTOUCHED_KEY: KeyEdit = { touched: false };

/**
 * 这一次 PUT 该把 `apiKey` 发成什么（后端 `settings.py:104` 的三态）。
 *
 * - 没碰过 → `null` → 后端保持已存的那一份不变。
 * - 碰过、空串 → `""` → 显式清除。
 * - 碰过、非空 → 覆盖。
 *
 * **绝不能把 `hint` 当成「当前值」回填进输入框再原样发回来**：那会把遮蔽串
 * `…f4a2` 当成真 key 存进配置文件，而界面上一切看起来都正常——下一次对话才会
 * 以一句 401 的形式露出来，而那时没人会想到是设置面板把 key 吃掉了。
 */
export function apiKeyForSave(edit: KeyEdit): string | null {
  return edit.touched ? edit.value : null;
}

/**
 * 输入框里的 Base URL 已经和**读回来的那一份**不一样了。
 *
 * 比的是「读回来的那一份」而不是「上一次渲染的那一份」：作者在框里敲字的过程中
 * 每一帧都在变，但那不叫换了服务商；换没换，只有和服务端存着的那一份比才知道。
 * `null` ＝ 还没读到，那时什么都不知道，一律当没换。
 */
export function baseUrlChanged(typed: string, stored: string | null): boolean {
  return stored !== null && typed !== stored;
}

/**
 * 发给服务商那两条路（拉列表 / 保存）时，`apiKey` 该是什么。
 *
 * 比 `apiKeyForSave` 多问一件事：**Base URL 换了没有。**
 *
 * 换了、而 key 输入框没被碰过，发的是 `""` 而不是 `null`。两者在界面上都是「作者
 * 没动那个框」，发出去必须不一样：`null` 的意思是「用已存的那把」，而已存的那把
 * 是**上一个服务商的**——照 `null` 发出去，本机后端会拿着 A 家的密钥去连 B 家，
 * 而 B 家在自己的日志里就收到了 A 家的密钥。作者做的事只是改了个地址。
 *
 * `""` 的意思是「这一次别用已存的那把」。它落到保存上就是把那把 key 清掉——本来
 * 也该清：它跟着上一个地址走，留着只会在下一次被再发一遍。面板上那句
 * `OTHER_PROVIDER_KEY_NOTE` 就是为这件事写的，两者必须同时在。
 */
export function apiKeyForProvider(edit: KeyEdit, typed: string, stored: string | null): string | null {
  if (edit.touched) return apiKeyForSave(edit);
  return baseUrlChanged(typed, stored) ? "" : apiKeyForSave(edit);
}

/**
 * Base URL 换了、key 还没重填时，面板上**一直**挂着的那句话。
 *
 * 不做成 toast、不做成一闪而过的东西：作者可能先改地址、去别处翻一遍新 key、
 * 几分钟后才回来。一句只出现两秒的提示，在他回来的时候什么都不剩，而屏幕上
 * 「已配置 · …cdef」还挂在那儿——他会以为 key 是好的。
 */
export const OTHER_PROVIDER_KEY_NOTE =
  "Base URL 变了。已存的那把 key 是上一个服务商的——保存时会把它清掉，不会拿去连新地址。请填一把这个服务商的 key。";

/** 那句话现在该不该在。没存过 key 就没什么可警告的，那时不写。 */
export function showsOtherProviderKeyNote(
  edit: KeyEdit,
  typed: string,
  stored: string | null,
  configured: boolean,
): boolean {
  return !edit.touched && configured && baseUrlChanged(typed, stored);
}

/**
 * 协议那两颗切换上的字（作者 2026-10-05 要的「endpoint 格式选项」）。屏幕上只有这一份，档案那一行的小标也用它。
 */
export const PROTOCOL_LABELS: Record<ProviderProtocol, string> = {
  openai: "OpenAI 兼容",
  anthropic: "Anthropic",
  gemini: "Gemini",
};

/*
  ~~`PROTOCOL_HINT`：「编辑」里协议下面那一句「Anthropic 填 https://api.anthropic.com 或中转站给的地址；OpenAI 兼容的
  地址一般以 /v1 结尾。」~~ —— 作者 2026-10-05：「删去 Anthropic 填 https://api.anthropic.com 或中转站给的地址；OpenAI
  兼容的地址一般以 /v1 结尾。」整句删掉，不拿别的话顶替；地址长什么样，只留 Base URL 那一格的空态示例说。
*/

/**
 * Base URL 那一格空着时的样子，跟着这一次选的协议走。**域名两种都是 `api.example.com`**，只差有没有 `/v1`：OpenAI 兼容
 * 的地址一般带到 `/v1`，Anthropic 那条填到根就行。
 *
 * ~~Anthropic 时是 `https://api.anthropic.com`~~ —— 作者 2026-10-05：「Anthropic 的时候，placeholder 的域名依旧是
 * api.example.com」。示例只是个样子，不替作者挑哪一家。Gemini（作者 11-24 加的第三种）照这一条：同 Anthropic 填到根
 * （后端自己接 `/v1beta/…`，`settings.gemini_base_url`），~~官方地址作缺省提示~~（CONTROL 11-24 照作者 10-05 改回）。
 */
export function baseUrlPlaceholder(protocol: ProviderProtocol): string {
  return protocol === "openai" ? "https://api.example.com/v1" : "https://api.example.com";
}

/*
  **换协议不算换服务商，key 照旧。** 「换了 Base URL 就不用已存的那把 key」（`apiKeyForProvider`）那条只看地址：
  同一家中转常常两种协议都给，地址不变、key 也是同一把；把换协议也当成换了一家，作者只是切了一下协议，存着的
  key 就被清掉了。地址一起换了，照旧由地址那一条清。

  ~~`protocolPart`：后端没说过这一档是哪种、作者也没点过，就整格不发（老后端多一格就 422）~~ —— 后端那一半合进来
  之后拆了：前后端一起出包，不会有「新前端配老后端」，每一档都带着协议，保存和拉列表一律带上（`ModelPanel`）。
*/

/**
 * 「这一档不需要 key」这件事，作者在屏幕上看到的那几个字。
 *
 * **只有这一份。** 勾选框的标签、key 那一栏的状态说明、输入框里的空态提示，三处
 * 说的是同一件事，写三遍就会有一天只改到其中两遍——而它们挨在一起，作者一眼就看见
 * 两种说法。
 *
 * 它对应的是后端那个**落盘的** `keyless`，不是一次渲染的临时勾选（合同 §2）。
 */
export const KEY_NOT_NEEDED = "无需 key";

/**
 * key 的状态说明。**只用遮蔽串，永远不碰明文**——前端根本没有拿到明文的路。
 *
 * **这一版界面上不显示它**（作者说「不需要在这里显示」，换成了输入框里的圆点占位，
 * 见 `keyPlaceholder`）。留着的理由和后端那个 `hint` 字段一样：它是前端这一侧唯一
 * 把「回显只能是遮蔽串」这条契约写成代码的地方，「这一版不显示」不等于「不要了」。
 *
 * 「无需」排在最前面，**先于 `configured`**：一档 keyless 的档案磁盘上可能还留着
 * 一把旧 key（作者手工写进配置文件的），后端读模型列表时不会发它，这里也不该把它
 * 说成「已配置」——说了，作者就会以为那把 key 还在被用。
 *
 * **注意这个函数今天一个像素都渲染不到屏幕上**（全仓引用只有 `panel.test.ts`）。
 * 「无需」这一态真正落在作者眼前的地方是 `keyPlaceholder` 和那个勾选框——只往这里
 * 加一个分支是**静默的空改**：测试能绿，界面一个字不变。
 */
export function keyStatusLabel(key: MaskedApiKey, keyless: boolean): string {
  if (keyless) return KEY_NOT_NEEDED;
  if (!key.configured) return "未配置";
  return key.hint === null ? "已配置" : `已配置 · ${key.hint}`;
}

/**
 * 已配置时，key 输入框里那串**只是形状**的圆点。
 *
 * 两件必须一起成立、少一件这个占位就从「看得见的状态」变成事故的事：
 *
 * 1. **它是 `placeholder`，不是 `value`。** 一个「看起来已经填好了」的输入框，作者
 *    按下保存就会把这串圆点当成真 key 存回配置文件——界面上一切正常，下一轮对话才
 *    以一句 401 露出来。`apiKeyForSave` 那条三态说的是同一件事：没碰过就发 `null`。
 * 2. **个数写死，和真 key 的长度无关。** 长度本身也是信息：照着长度画，屏幕上就多
 *    了一条关于那把 key 的事实，而前端连它有多长都不该知道。
 */
export const KEY_CONFIGURED_PLACEHOLDER = "••••••";

/** 没配过 key 时输入框里那句空态提示。 */
export const KEY_EMPTY_PLACEHOLDER = "留空则不改动已存的那一份";

/**
 * 勾了「无需 key」之后那一格里写什么。
 *
 * **绝不能是圆点。** 那一格此刻是 `disabled` 的，作者填不进东西；再画上一串圆点，
 * 屏幕上就同时说着「这儿有一把 key」和「这儿不需要 key」，而他能做的只有猜。
 * 后半句是这次勾选**真正会发生的事**（合同 §7：`keyless:true` 无条件把磁盘上那一份
 * 写成空串）——不说，作者会以为只是「这次不发」，取消勾选就能拿回来。
 */
export const KEY_NOT_NEEDED_PLACEHOLDER = `${KEY_NOT_NEEDED}——保存时会清掉已存的那一份`;

/**
 * key 输入框的 placeholder。**只看两个布尔**——它拿不到、也不该拿到真 key 的任何
 * 一部分。
 *
 * `keyless` 排在前面：一档 keyless 的档案磁盘上可能还留着一把旧 key（作者手工写进
 * 配置文件的），后端读模型列表时不会发它——这一格也就不该画出「已配置」那串圆点。
 *
 * **为什么是扩这一个函数，而不是另写一个三态的。** 上一版还有个 `keyStatusLabel`
 * 也在讲同一件事，但它一个像素都渲染不到屏幕上；再添第三个「讲 key 状态」的函数，
 * 下一个人改文案时改中哪一个全凭运气。作者看得见的那一格只有这里，所以三态必须
 * 全落在这里。代价是 `panel.test.ts` 那条 arity 守卫要跟着重写——重写的口径写在
 * 那条测试里。
 */
export function keyPlaceholder(configured: boolean, keyless: boolean): string {
  if (keyless) return KEY_NOT_NEEDED_PLACEHOLDER;
  return configured ? KEY_CONFIGURED_PLACEHOLDER : KEY_EMPTY_PLACEHOLDER;
}

/**
 * 「已保存。」在屏幕上待多久。
 *
 * **只管成功那一句。** 失败那句「没能保存：…」不走这条路，也不许走：一句自己消失
 * 的报错，作者回头看到的是一块空白，他会读成「存上了」。两条提示共用一个槽位，但
 * 它们的去留是两件事。
 */
export const SAVED_NOTICE_MS = 3000;

/**
 * 勾选启用池时列出来的候选。
 *
 * 三份并起来，顺序稳定、去重：拉回来的（`availableModels`）、已经勾上的
 * （`enabledModels`，可能是上一台机器上拉到、这次没拉的）、以及作者这次手填的。
 *
 * **已经勾上的那些必须在**：否则一次拉取失败就会让作者眼睁睁看着自己的选择从
 * 列表里消失，而配置文件里其实还在。
 */
export function modelPool(
  available: readonly string[],
  enabled: readonly string[],
  added: readonly string[],
): string[] {
  const seen = new Set<string>();
  const pool: string[] = [];
  for (const name of [...available, ...enabled, ...added]) {
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    pool.push(name);
  }
  return pool;
}

/**
 * 存着的那一格，滑动条停在哪一档。**永远是五档里的一个**——不画一个空的、也不画「不指定」。
 *
 * ~~界面只出三档 + 「不指定」，认不出来的一律显示成「不指定」（design 8.5）~~ —— 作者 10-05 改成五档滑动条，「不指定」和
 * `none` 不再出现在界面上。旧设置照合同 `reasoningEffort.legacy` 读：`null`（不指定）当 `medium`、`"none"` 当 `low`、
 * 认不出的同 `null`。**只是读的时候这么当，不往回写**——作者在滑动条上动一下，才发五档里的一个。后端发给服务商时按同一份
 * 规矩读（`settings.effective_reasoning_effort`），屏幕上写的和发出去的是同一档。
 */
export function effortChoice(stored: string | null): ReasoningEffort {
  if (stored !== null && (REASONING_EFFORTS as readonly string[]).includes(stored)) return stored as ReasoningEffort;
  return stored === "none" ? "low" : "medium";
}

/*
  ~~`EFFORT_UNSPECIFIED`：下拉里「不指定」那一项的值（空串），选中它发出去的是 `null`。~~ —— 五档滑动条没有这一项了（作者 10-05）。
*/

/**
 * 屏幕上那五个词，就是作者给的那五个（10-05：「low, mid, high, xhigh, max」）。~~低 / 中 / 高~~。`medium` 写作 `mid`，
 * 存和发的还是 `medium`。合同 `reasoningEffort.labels`。
 */
export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  low: "low",
  medium: "mid",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/*
  思考深度下拉旁边那句常驻说明（`EFFORT_APPLIES_NOTE`）**删掉了**——作者
  2026-09-09 对着 dev server 实测之后点名要它走。原文是「只有推理模型认这个档位
  （o 系列 / GPT-5 / R1 之类）；普通模型会忽略它。」

  连带的代价和它上面那两条路一起记在这儿，省得下一个人从头再推一遍：

  1. design 8.5 本来承诺的是「试出来不支持之后把控件标成『此模型不支持』」。**那条
     先被删了**：后端那份记忆是个模块级 set，没有任何读路交到前端，作者永远看不见；
     而且判据是文本匹配，一次误判会把那个 `(baseUrl, model)` 的档位永久静默禁掉直到
     重启——变灰本身也可能是误判变的，补出口救不了这一条。
  2. 当时的替代是「事先说明白」，也就是这句常驻说明。**现在这条也被删了。**

  于是界面上再没有任何地方告诉作者「你选的这个模型认不认这个档位」。这是作者自己
  裁的，行为一个字没变（档位照发照存）。要往回加，先回去看这两条各自为什么落选。
*/

/**
 * 哪一半跟机器走、哪一半跟书走，以及 key 存在哪个文件。
 *
 * **这一版面板上不渲染它了**——作者连着三次要求删掉解释性文字，这是其中一段。
 * 代价记在这儿，不必下一个人重新猜：删掉之后，界面上**再没有**任何地方告诉作者
 * 「你的 key 是明文存在磁盘上的哪个文件里」。安全行为一个字没变（key 仍然只进
 * `0600` 的用户级配置文件、仍然不进作品包），少的是这条知情告知。这是作者自己的
 * 选择，不要当成遗漏补回去。
 *
 * 函数和 `configPath` 一起留着，理由和 `keyStatusLabel` 相同：这一版不显示 ≠ 它
 * 没用了。路径是后端给的，**不在这里拼**；字段还没到位时退到不写绝对路径的那一
 * 句，而不是猜一条出来——指错地方比不指更糟（design 8.2）。
 */
export function storageNote(configPath: string | null): string {
  const where =
    configPath === null ? "用户级配置文件" : `用户级配置文件（${configPath}）`;
  return (
    `Base URL、API key、启用哪些模型跟这台机器走，明文存在${where}；` +
    `这本书选中的模型与 thinking effort 跟这本书走，存在作品包里，换台机器打开还是它。`
  );
}

/*
  这里曾经有 `activeProfileOf()` 和一句「原来钉着的那一档已经不在了」。

  两样一起删掉了：**「当前那一档」这个概念没有了。** 档案改成各自启用，多档可以同时
  算数，后端连 active 指针带那次回退（以及 `activeProfileFallback`）一并撤了。面板里
  剩下的那个「我现在编辑的是哪一档」是纯前端状态，不落盘、不发请求、刷新可以丢——它
  不是这个指针换了个名字，别再照着它长回来一份。
*/

/**
 * 一档都还没有时，档案那一段里的那句话。
 *
 * **这一段不许因为空就整段不画。** 全新安装上后端的档案列表就是空的（用户级配置文件
 * 还不存在），而 `profileId` 是必填的：整段不画，作者手里既没有「新建档案」可点，
 * 「保存」也永远发不出去——一个刚装好的作品打开设置面板是条死路。
 *
 * 话里说的是**接下来做什么**，不是「这里是空的」。空这件事作者自己看得见。
 */
export const NO_PROFILES_YET = "还没有服务商档案。新建一个，填上 Base URL 和 key，再勾几个模型。";

/** 新建档案时那个默认名字。后端缺省也是这四个字（合同 §3）。 */
export const NEW_PROFILE_NAME = "新档案";

/**
 * 改名时把空名字挡回去的那一句。
 *
 * **前端这一道是真闸门，不是提示。** 后端也会拦（400「档案名称不能为空」），但那是
 * 兜底：一档名字被清空之后，作者在列表里只能靠位置去认它，而「按位置认档案」正是
 * 这一版要拔掉的东西——让它先飞到后端再弹回来，中间那一拍屏幕上就已经没有那一行的
 * 名字了。
 *
 * **只有这一道。** 不再给「保存」按钮加一个 `disabled={空名}`：两道等价的闸门
 * 拆掉任何一道另一道还挡着，判据 2 那条变异会假绿——而且作者点了没反应也不知道
 * 为什么。
 */
export const BLANK_PROFILE_NAME = "档案名不能是空的。";

/** 新建时前端自己拟的那一档。id 是身份，name 是作者看的那几个字，两者一起定。 */
export type DraftProfile = { id: string; name: string };

/**
 * 新建一档时用哪个 id、叫什么名字。
 *
 * **id 由前端拟、且和位置无关。** 后端的 `PUT /settings/provider` 见到一个不存在的
 * `profileId` 就当新建（合同 §3），所以这里必须先有一个不会撞上现有档案的 id。取
 * 「没被占用的最小那个 `profile-N`」而不是 `crypto.randomUUID()`：一来它是纯函数，
 * 同一份输入永远同一个输出，守卫能直接断言；二来 id 一旦写进磁盘就再也不动，随机
 * 与否对作者没有任何区别。
 *
 * **名字也去重，而且这件事是有分量的**：两档同名时，界面上那两行长得一模一样，
 * 作者点「删除」只能靠位置去认——而「按位置认」正是这一版要连根拔掉的东西。名字唯一
 * 之后，那一行才认得出、也才守得住。
 */
export function newProfile(profiles: readonly ProviderProfile[]): DraftProfile {
  const ids = new Set(profiles.map((profile) => profile.id));
  let n = 1;
  while (ids.has(`profile-${n}`)) n += 1;

  const names = new Set(profiles.map((profile) => profile.name));
  if (!names.has(NEW_PROFILE_NAME)) return { id: `profile-${n}`, name: NEW_PROFILE_NAME };
  let m = 2;
  while (names.has(`${NEW_PROFILE_NAME} ${m}`)) m += 1;
  return { id: `profile-${n}`, name: `${NEW_PROFILE_NAME} ${m}` };
}

/*
  ── ~~向量检索~~ ─────────────────────────────────────────────────────────────

  ~~「嵌入模型 + 那个索引」的判断（`EMBEDDING_SCOPE_NOTE`、`REBUILD_TAKES_MINUTES`、`rebuildLedgerLine`、`indexSituation` / `indexSentence` /
  `indexActionLabel`、`indexProfileName`）~~：作者 10-26 定删掉嵌入模型（第 2f 步）。留下的两样是索引层那一节借用的：一个模型都选不到时那句话、
  选中的模型请求发往哪个地址（原来叫 `NO_MODELS_FOR_EMBEDDING` / `embeddingEndpoint`）。
*/

/**
 * 一个模型都选不到时那句话（索引模型那个下拉）。
 *
 * **不许只留一个空下拉框。** 空下拉在作者眼里是「这儿坏了」，不是「我还没配」——而这两种情况下他该做的事完全不同。话里说的是接下来做什么，
 * 空这件事他自己看得见。~~`NO_MODELS_FOR_EMBEDDING`~~（嵌入模型那个下拉先用的，第 2f 步删了那一节，改了名）。
 */
// 「模型」那一页里的几处下拉（索引模型、正文模型）：档案就在上方（CONTROL 11-12，~~还没有可用的模型。先在上面启用一个档案、勾上要用的模型，这里才选得到。~~）。
export const NO_MODELS_TO_CHOOSE = "暂无可用的模型。请先在上方启用档案并勾选要用的模型。";

/**
 * 选中的这个模型，请求会发到哪个地址（索引模型旁边那一行「索引请求发往：…」）。
 *
 * 两个下拉长得一样、列的是同一张表，光看「档案名 · 模型名」分不出请求最后打到哪儿去；把那一档的 `baseUrl` 摆出来，本机和服务商一眼就是两回事。
 * 走的是 `qualified → profileId → profiles`，**不拿 `providerName` 去 `profiles` 里按名字找**：档案随时能改名，而且两档同名并不违法。
 * ~~`embeddingEndpoint`~~（嵌入模型那一节先用的，第 2f 步改了名）。
 */
export function modelEndpoint(
  qualified: string | null,
  models: readonly QualifiedModel[],
  profiles: readonly ProviderProfile[],
): string | null {
  if (qualified === null) return null;
  const chosen = models.find((one) => one.qualified === qualified);
  if (chosen === undefined) return null;
  const profile = profiles.find((one) => one.id === chosen.profileId);
  return profile === undefined || profile.baseUrl === "" ? null : profile.baseUrl;
}

/*
  ── 索引层（索引模型 + 后台逐章索引，作者 10-26）──────────────────────────────────────

  作者 10-26：「0-3都做，添加一个整理模型，在设置里需要指定。整理出来的内容用户能翻看，但是目前仅只读即可，也要显示进度。」
  「整理模型改名叫索引模型」「整理层改名叫索引层」。屏幕上一律「索引 / 索引模型 / 索引层」，不出「整理」（后端代码名 organizer 不改）。

  同一页上的模型各一句话说清它管什么、花不花额度（单子 1c 第 1 条：「三样要一眼分得清」）：对话模型（不在这一页选，在协作框底栏）、
  索引模型（这一节）。~~嵌入模型（「向量检索」那一节）~~：第 2f 步删了（作者 10-26），删完设置「模型」页只剩对话模型和索引层两节。
*/

/** 对话模型那一句。它不在设置里选（`AgentPicker` 在协作框底栏），这一句只是让两样摆在一处、分得清。 */
export const CHAT_MODEL_PURPOSE = "对话模型在协作框底栏那一格选：和你说话、提议改稿的是它，每说一轮都花额度。";

// ~~`EMBEDDING_PURPOSE`（嵌入模型那一句）~~：第 2f 步删了。

/** 这一节的小标题。~~「向量检索」那一节自己也有「建立索引」「重建索引」~~（第 2f 步删了），这一节叫「索引层」。 */
export const INDEX_LAYER_TITLE = "索引层";

/** 索引模型那一句：做什么、花额度、跟谁走（全局设置 `organizer` 那一格，所有书共用）。 */
export const INDEX_PURPOSE =
  "索引模型管「给每章做摘要、名字、伏笔账」：后台每章问它一次、改过的章再问一次，会花额度。这台电脑上所有书共用这一个。";

/**
 * 没指定索引模型时这一节明说的那一句（单子 1c 第 1 条原文）。**不默认、不拿对话模型顶**：后端也不顶（be 1a 刀 K3），这一侧的下拉也不替作者
 * 预选一个。
 */
export const NO_INDEX_MODEL = "还没指定索引模型，索引不会开始。";

/** 下拉里「不指定」那一项。选它等于清掉索引模型（`PUT /settings/organizer` 发 `model: null`），索引停下。 */
export const INDEX_MODEL_NONE = "不指定（不索引）";

/**
 * 索引模型的思考深度里「不指定」那一档的名字（`EffortSlider` 的 `unset`）。`null` = 不发、走服务商默认（be 1a）。
 *
 * **给这一档，和对话那一格不一样**（对话那一格作者 10-05 定了五档、没有「不指定」）：索引模型多半挑便宜的普通模型，很多不认思考深度，
 * 带上了有的服务商会整个拒掉这一次——一章错满三次就停在那一章。所以缺省不发，要的人自己拨。
 */
export const INDEX_EFFORT_UNSET = "不指定";

/*
  ── 正文模型（作者 10-26，调研 `docs/调研-正文模型与交接-20261026.md` 第 2 步）─────────────────────────────────────────

  作者 10-26 改（调研第九节）：「没有定义正文模型的时候，使用同一个模型，也建议使用相同的handoff方法，迫使在handoff过程中take notes相关思路和
  细节，提升一致性」。所以**选不选都走交接**：对话模型先写交接单和交接笔记，再交出去写；选了正文模型交给它，没选交给这一轮的对话模型。
  ~~不选就照现在，由对话模型自己写~~（同日那一版，第九节作废了它）。
*/

/** 这一节的小标题。屏幕上叫「正文模型」，工具那一步叫「交给正文模型写」。 */
export const WRITER_TITLE = "正文模型";

/** 正文模型那一句：什么时候用到它、不选怎样、花谁的额度、跟谁走（全局设置 `writer` 那一格，同索引模型）。 */
export const WRITER_PURPOSE =
  "AI 写长段新正文时，先写一份交接笔记（思路、要前后一致的细节），再照着笔记写。选了正文模型就交给它写；不选就用这一轮的对话模型写，照样先写笔记。" +
  "写的那一下花的是写的那个模型的额度。这台电脑上所有书共用这一个。";

/** 下拉里「不选」那一项。选它等于清掉正文模型（`PUT /settings/writer` 发 `model: null`），写正文回到这一轮的对话模型。 */
export const WRITER_MODEL_NONE = "不选（用对话模型写）";

/**
 * 正文模型的思考深度里「不指定」那一档（`EffortSlider` 的 `unset`）：`null` = 那一格不发、走服务商默认，同索引模型那一档（`INDEX_EFFORT_UNSET`）。
 * 没选正文模型时这一格不出：用的是对话那一格选的深度。
 */
export const WRITER_EFFORT_UNSET = "不指定";

/** 主页上（没有打开的书）这一节只摆索引模型的选择（它跟人走），进度和翻看跟书走，说一句什么时候能看。 */
export const INDEX_BOOK_BOUND_ON_HOME = "进度和翻看跟着一本书走：打开一本书之后在这里看。";

/**
 * 开着设置（「模型」那一页）时多久问一次进度。**关了设置、换到别的分类就不问**（`IndexSection` 卸掉，定时器跟着收）。
 *
 * 5 秒：后端每 10 秒看一次书、一章问一次模型要几秒到几十秒，5 秒问一次「正在索引第几章」看得出在走；问一次进度很便宜（书没变时只 stat 两个
 * 文件，be 1a 量过中位 0.05 ms）。翻看那一窗跟着这一份刷新（进度变了才重读那一页），不另起一个定时器。
 */
export const ORGANIZER_POLL_MS = 5000;

/** 每章的状态在屏幕上叫什么。`empty`（空章）是 be 1a 单列的：没有正文不用索引，不算进「已索引 N / M 章」的 M。 */
export const ORGANIZER_STATE_LABELS: Record<OrganizerChapterState, string> = {
  done: "已索引",
  stale: "过期",
  pending: "待索引",
  failed: "失败",
  empty: "空章",
};

/** 过期、待索引、失败三样的章数，一行。三样都写、是 0 也写（单子要的就是这三个数）；空章另说一句，免得作者对不上总章数。 */
export function organizerCountsLine(status: Pick<OrganizerStatus, "stale" | "pending" | "failed" | "empty">): string {
  const line = `过期 ${status.stale} 章 · 待索引 ${status.pending} 章 · 失败 ${status.failed} 章`;
  return status.empty > 0 ? `${line}（另有 ${status.empty} 章空章，不用索引）` : line;
}

/** 一个字数：一万以下照写，以上写成「N 万」（一位小数，整数不带「.0」）。后端数的是作者看得到的字，不算空白（同字数统计）。 */
export function charCountLabel(chars: number): string {
  if (chars < 10000) return `${chars} 字`;
  return `${(chars / 10000).toFixed(1).replace(/\.0$/, "")} 万字`;
}

/** 待索引还有多少字（让作者心里有数会花多少）。后端算的是待索引 + 过期的章，不含失败的（失败的要等正文再变才重试）。没有就不说。 */
export function pendingCharsLine(chars: number): string | null {
  return chars > 0 ? `待索引的章还有约 ${charCountLabel(chars)}（含过期的章），会按这些字数花额度。` : null;
}

/** 「第 N 章「标题」」。 */
export function organizerChapterLabel(index: number, title: string): string {
  return `第 ${index} 章「${title}」`;
}

/**
 * 「现在在干什么」那一句，按先后取一句：
 *
 * 1. 没指定索引模型：`NO_INDEX_MODEL`（单子原文，不印后端那句「还没指定索引模型」——同一屏上一句就够）；
 * 2. 指定了但用不了（档案停用 / 模型没勾 / 档案删了）：后端那句 `modelStatus.reason`，原样；
 * 3. 作者点了暂停、或者出错停下了：后端那句 `reason`，原样（「索引已暂停」、停下的那一句人话）；
 * 4. 正在索引：「正在索引第 k 章「…」」；
 * 5. 出错以后在退避：「上一次出错了，约 N 秒后再试」。
 *
 * 都不是就没有这一句（进度那一行自己说得清）。暂停和停下同时成立时后端的 `reason` 说的是暂停，停下那一句另起一行（`IndexSection`）。
 */
export function organizerActivityLine(status: OrganizerStatus): string | null {
  if (!status.modelConfigured) return NO_INDEX_MODEL;
  if (!status.modelStatus.usable) return status.modelStatus.reason;
  if (status.reason !== null) return status.reason;
  if (status.current !== null) return `正在索引${organizerChapterLabel(status.current.index, status.current.title)}。`;
  if (status.retryInSeconds !== null) return `上一次出错了，约 ${status.retryInSeconds} 秒后再试。`;
  return null;
}

/**
 * 「全部重建」先确认的那一句：**说清会重新花一遍额度**（单子 1c 第 2 条）。M 是要索引的章（不含空章），同进度那一行的分母。
 */
export function rebuildConfirmLine(status: Pick<OrganizerStatus, "chapters" | "empty">): string {
  return `全部重建会清掉这本书已有的索引，把 ${status.chapters - status.empty} 章从头再索引一遍，会重新花一遍额度。`;
}

/** 段落链接上那几个字：「第 a—b 段」，只有一段时「第 a 段」。 */
export function paragraphRangeLabel(from: number, to: number): string {
  return from === to ? `第 ${from} 段` : `第 ${from}—${to} 段`;
}

/**
 * 过期的那几章写清「这是改之前的样子」（单子 1c 第 3 条）。段号也是改之前那一版的，点过去会对不上，所以这几章的段号**不画成链接**。
 */
export const STALE_CHAPTER_NOTE = "这是改之前的样子：这一章后来改过，下面是改之前那一版的索引，段号也是那一版的，所以不能点着跳过去。重新索引好了会换成新的。";

/** 一个时刻（后端给的 ISO，UTC）照本机时区写成「10-26 01:28」。读不出来就原样。 */
export function organizerTimeLabel(at: string): string {
  const time = new Date(at);
  if (Number.isNaN(time.getTime())) return at;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`;
}

/*
  ── 翻看索引层的四块（第 2d 步，作者 10-26：「整理出来的内容用户能翻看，但是目前仅只读即可，也要显示进度」）──

  各章（1c 那一块）、名字（2a 的名字表）、伏笔（2b 的未回收事项账：屏幕上不说「账」「未回收事项」，说「伏笔」——埋下了、后面还没交代的事）、全书地图
  （2b 的卷 / 十章一段的摘要）。后端拼好的那几句（「账记到第 N 章」「地图做了 d / t 段」）原样上屏，这里只放界面自己的字。
*/

export type IndexViewerTab = "chapters" | "names" | "threads" | "map";

/** 四块的名字，按这个先后排。 */
export const INDEX_VIEWER_TABS: readonly { id: IndexViewerTab; label: string }[] = [
  { id: "chapters", label: "各章" },
  { id: "names", label: "名字" },
  { id: "threads", label: "伏笔" },
  { id: "map", label: "全书地图" },
];

/** 名字那一块按种类筛的那一排里「不筛」那一个。 */
export const NAME_KIND_ALL = "全部";

/** 名字那一行的次数和首末：「出现 12 处（3 章）· 第 1—30 章」；一处都没有时说清楚（设定卡的名字正文里可能还没写到）。 */
export function nameSpanLine(name: Pick<IndexedName, "count" | "chapterCount" | "first" | "last">): string {
  if (name.count === 0 || name.first === null || name.last === null) return "正文里还没出现过";
  const span = name.first.chapterNumber === name.last.chapterNumber
    ? `都在第 ${name.first.chapterNumber} 章`
    : `第 ${name.first.chapterNumber}—${name.last.chapterNumber} 章`;
  return `出现 ${name.count} 处（${name.chapterCount} 章）· ${span}`;
}

/** 有没有设定卡。 */
export function nameCardLabel(cardId: string | null): string {
  return cardId === null ? "还没有设定卡" : "有设定卡";
}

/**
 * 名字那一块一个都没有时为什么。筛了、搜了没有是一句；整张表是空的看是没指定索引模型（名字表只认设定卡的名字和别名）还是索引还没做出来。
 */
export function namesEmptyLine(status: OrganizerStatus | null, filtered: boolean): string {
  if (filtered) return "没有符合的名字。";
  if (status === null) return "名字表还是空的。";
  if (!status.modelConfigured) return `名字表还是空的：${NO_INDEX_MODEL.replace(/。$/, "")}，这时名字表只认设定卡的名字和别名，这本书也还没有设定卡。`;
  return `名字表还是空的：索引还没做出名字（${status.progress}）。`;
}

/** 伏笔那一块头上那一句说明（单子原话的意思：这是 AI 记的，作者自己记的才是定稿）。 */
export const THREADS_NOTE = "这是 AI 按各章的索引记的，可能漏记、错记；你自己记的期待卡、计划节点才是定稿。";

/** 三种看法。默认看还开着的。 */
export const THREAD_STATUS_LABELS: Record<LedgerThreadStatus, string> = { open: "还开着", resolved: "已回收", all: "全部" };

/** 账停在一章的四种缘由（后端 `LedgerStoppedAt.reason`）。 */
export const LEDGER_STOP_REASON_LABELS: Record<LedgerStopReason, string> = {
  index_not_ready: "这一章的索引还没做好（或者改过、过期了），等它索引好了接着记",
  not_recorded: "还没记到这一章",
  changed: "这一章的索引变了，等重记",
  failed: "记这一章连着出错三次，先不试了，这一章再改动会重新试",
};

/** 「停在第 N 章「标题」：为什么」。 */
export function ledgerStoppedLine(stopped: NonNullable<LedgerThreadList["stoppedAt"]>): string {
  return `停在${organizerChapterLabel(stopped.chapterNumber, stopped.title)}：${LEDGER_STOP_REASON_LABELS[stopped.reason]}`;
}

/** 开着几件、回收了几件（到「到第几章为止」那一章）。 */
export function ledgerCountsLine(list: Pick<LedgerThreadList, "openCount" | "resolvedCount">): string {
  return `还开着 ${list.openCount} 件 · 已回收 ${list.resolvedCount} 件`;
}

/** 一件伏笔埋在哪、回收在哪：这两个字后面跟着那一处（「第 N 章「标题」」点了回各章那一块、「第 M 段」点了跳到正文）。 */
export const THREAD_OPENED_LEAD = "埋在";
export const THREAD_RESOLVED_LEAD = "回收在";

/** 账那一格上一回出的错（`/organizer/status` 的 `threads.lastError`，后端那一句人话原样）。 */
export function ledgerErrorLine(message: string): string {
  return `上一回记伏笔出错：${message}`;
}

/** 伏笔那一块一件都没有时为什么。 */
export function threadsEmptyLine(list: LedgerThreadList, status: OrganizerStatus | null): string {
  if (list.recordedThrough === null) {
    if (status !== null && !status.modelConfigured) return `${list.progress}：${NO_INDEX_MODEL.replace(/。$/, "")}。`;
    return list.stoppedAt === null ? `${list.progress}。` : `${list.progress}：${ledgerStoppedLine(list.stoppedAt)}。`;
  }
  if (list.status === "open") return "到这一章为止没有还开着的伏笔。";
  if (list.status === "resolved") return "到这一章为止还没有回收的伏笔。";
  return "到这一章为止账上还没有记下伏笔。";
}

/** 「第 a—b 章」，一章的段写「第 a 章」。 */
export function segmentRangeLabel(segment: Pick<MapSegment, "fromChapter" | "toChapter">): string {
  return segment.fromChapter === segment.toChapter ? `第 ${segment.fromChapter} 章` : `第 ${segment.fromChapter}—${segment.toChapter} 章`;
}

/** 地图一段的标记（做好了的不标）。 */
export const MAP_STATE_LABELS: Record<MapSegmentState, string | null> = { done: null, stale: "过期", pending: "还没做" };
export const MAP_CUT_LABEL = "截短了";
/** 过期那一段的说明：摘要是改之前那一版的。 */
export const MAP_STALE_NOTE = "这一段里有章改过了，下面是改之前那一版的摘要，空闲时会重做。";
/** 截短了那一段：整张地图有字数上限，长的段先让。 */
export function mapCutNote(maxChars: number): string {
  return `整张地图最多 ${maxChars} 字，这一段的摘要截短了。`;
}

/** 地图一段上一回出的错：后端那一句人话（`error.message`）原样，带上是第几次；原文收在「详情」里。 */
export function mapSegmentErrorLine(error: NonNullable<MapSegment["error"]>): string {
  return `上一次做这一段出错了（第 ${error.attempts} 次）：${error.message}`;
}

/** 地图放不下的那几段（整段省掉的，不在列表里）。 */
export function mapOmittedLine(map: Pick<BookMap, "omitted">): string | null {
  return map.omitted > 0 ? `后面还有 ${map.omitted} 段，地图放不下。` : null;
}

/** 全书地图一段都没有、或者一段都没做时为什么。 */
export function mapEmptyLine(map: Pick<BookMap, "total" | "done" | "stale">, status: OrganizerStatus | null): string | null {
  if (map.total === 0) return "这本书还没有正文，地图里还没有段。";
  if (map.done + map.stale > 0) return null;
  if (status !== null && !status.modelConfigured) return `一段都还没做：${NO_INDEX_MODEL.replace(/。$/, "")}。`;
  return "一段都还没做：一段里的章都索引好了才做这一段。";
}
