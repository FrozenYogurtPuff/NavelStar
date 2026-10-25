import {
  REASONING_EFFORTS,
  type MaskedApiKey,
  type ProviderProfile,
  type QualifiedModel,
  type ReasoningEffort,
} from "../api/settings";
import type { ProviderProtocol } from "../api/providerProtocol";
import type { SkillSummary } from "../api/skills";
import type { OrganizerChapterState, OrganizerStatus } from "../api/organizer";

/**
 * 设置面板的判断，一条 React 都不含。
 *
 * 和 `history/versions.ts` 分家的理由相同：界面点得动、判断验不动。「没碰输入框
 * 时该发什么」「启用池该由哪几份并出来」「那句常驻说明怎么写」都是能单独钉住的
 * 事实，混进组件里之后唯一的验证方式就是点一遍界面——而那种测试问的是渲染。
 */

/** 模态框的标题，也是入口按钮上的那四个字——两处必须是同一份。 */
export const SETTINGS_TITLE = "项目设置";

/**
 * 从作品选择主页打开时，框的标题和那颗按钮上的字（`packages/library.ts` 的 `HOME_SETTINGS_LABEL` 就是它）。
 *
 * 作者 2026-09-12 对着主页那颗「⚙ 项目设置」：「这个不应该是项目设置，应该是通用的吧？修改为设置即
 * 可」。主页上没有打开着的书，框里跟书绑定的那几块也就不在（见 `BOOK_BOUND_ON_HOME`）；按钮叫「设置」、
 * 框却自称「项目设置」，两处说的不是一回事。在一本书里面从「作品菜单 → 项目设置」打开时照旧叫「项目设置」。
 */
export const GENERAL_SETTINGS_TITLE = "设置";

/**
 * 从主页打开设置时，向量检索那一节换成的这一句。
 *
 * 向量检索整节都跟**某一本书**走：用哪个嵌入模型存在那本书的包里（`PUT /settings/embedding?package=`），
 * 索引就是那本书磁盘上的一个文件。主页上一本书都没打开——退出作品回到主页时，后端手里还开着刚才那一本，
 * 这一节会读出**刚才那一本**的状态，摆在主页上等于替一本没打开的书说话。所以主页上不画这一节，只说一句
 * 什么时候能设。
 */
/*
 * 这一句就摆在「向量检索」那个小标题底下，所以不再以「向量检索」开头——第一版这么写，浏览器里一看是两个
 * 「向量检索」挨着。
 */
export const BOOK_BOUND_ON_HOME = "它跟着一本书走（用哪个嵌入模型、那本书的索引）：打开一本书之后才能设这些。";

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
export type SettingsCategoryId = "model" | "works" | "collab" | "rules" | "skills";

export type SettingsCategory = {
  id: SettingsCategoryId;
  label: string;
  /**
   * 这一类**跟着一本书走**：主页上没有打开的书，整类不画。
   *
   * 和 `BOOK_BOUND_ON_HOME` 那一句不是一回事，别混：那句话是给「向量检索」**一节**写的
   * ——那一节所在的「模型」这一类在主页上照样有意义（服务商、启用哪些模型都跟机器走），
   * 所以那里画出来再说一句「打开一本书之后才能设」。写作守则**整栏**在主页上都没有意义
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
 * 「去设置里配」也落在它上面。
 */
/**
 * 「协作」这一节（⑤：接着哪条对话）。
 *
 * **两个页面上都画**，不进 `BOOK_BOUND_ON_HOME` 那一族：这两项跟着**人**走、不跟着书走
 * （后端存在用户设置里，守卫见 `backend/tests/test_settings.py` 的
 * `test_collaboration_settings_follow_the_author_not_the_book`）。
 */
export const COLLAB_CATEGORY_LABEL = "协作";

/**
 * 「写作守则」（C1）。**跟着书走**：守则存在作品包里（`design.md §5`：作品包内的
 * `writing_rule` 表），所以主页上整栏不画（`bookBound`）。
 */
export const RULES_CATEGORY_LABEL = "写作守则";

/**
 * 「技能」（`docs/skills-design.md` §4）。**两个页面上都画**：技能放在全程序一份的
 * `data/skills` 里，跟着人走、不跟着书走，同「协作」。~~只有清单里写作守则那一项跟着书走，主页上滤掉那一项~~：作者 10-11
 * 把写作守则从技能列表里拿掉了（`skillsShown`），清单里没有跟着书走的东西了。
 */
export const SKILLS_CATEGORY_LABEL = "技能";

export const SETTINGS_CATEGORIES: readonly SettingsCategory[] = [
  { id: "model", label: "模型" },
  { id: "works", label: WORKS_CATEGORY_LABEL },
  { id: "collab", label: COLLAB_CATEGORY_LABEL },
  { id: "rules", label: RULES_CATEGORY_LABEL, bookBound: true },
  { id: "skills", label: SKILLS_CATEGORY_LABEL },
];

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
 * 说明摆在作者动手之前，同 `COLLAB_EXPLANATION` / `WORKS_ROOT_EXPLANATION` 的位置。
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

// ---------------------------------------------------------------------------
// 协作 · 接着哪条对话
// ---------------------------------------------------------------------------

/*
  **用字一律照作者自己的词**：他说的是「超时时间」「超时后对跨章默认开启新的对话」。不另造
  说法（同 D67：用字照产品现有的，不换成我们自己的叫法）。
*/

export const COLLAB_TIMEOUT_LABEL = "超时时间（分钟）";

export const COLLAB_CROSS_CHAPTER_LABEL = "跨章超过超时时间时，直接开新对话（不勾就先问一下）";

/*
 * ~~live mode 那个开关上的字（L9）：`LIVE_MODE_LABEL = "AI 提议时，主界面跟着自己跳到那一处（live mode）"`~~——作者 2026-10-15：「删除设置中的
 * live mode 开关」。开关连同这一句拿掉了（判据「设置里找不到 live mode 开关」按这一句的字找）。
 */

/** 说明摆在作者动手之前，同 `WORKS_ROOT_EXPLANATION` 的位置。 */
export const COLLAB_EXPLANATION =
  "距上一句超过超时时间、这一句又换了一章时，这句话另起一条对话。";

export const COLLAB_TIMEOUT_PROBLEM = "填一个 0 或更大的整数。";

/**
 * 超时那一格里这串字有什么毛病；`null` = 能存。
 *
 * **只收十进制的非负整数**：`1.5`、`-1`、`1e3`、全角数字、空串全不收。`0` 收——它是一个有意义
 * 的设置（「跨章就一定换对话」），也正是后端下限取 `ge=0` 而不是 `ge=1` 的理由。
 *
 * 不设上限：填 `999999` 的作者要的就是「基本不自动换」，那是个有意义的意图；拦下来只会把他
 * 推去关掉那个开关，而那两件事不一样。
 */
export function collabTimeoutProblem(typed: string): string | null {
  return /^\d+$/.test(typed.trim()) ? null : COLLAB_TIMEOUT_PROBLEM;
}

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
 * api.example.com」。示例只是个样子，不替作者挑哪一家。
 */
export function baseUrlPlaceholder(protocol: ProviderProtocol): string {
  return protocol === "anthropic" ? "https://api.example.com" : "https://api.example.com/v1";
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
  ── 向量检索 ─────────────────────────────────────────────────────────────────

  下面这一段是「嵌入模型 + 那个索引」的判断。和上面那些放在同一个文件里，理由一样：
  「哪一档的地址」「空表时说什么」「索引是谁建的」都是能单独钉住的事实。
*/

/**
 * 「向量检索」那一段开头那句话：**哪一半跟机器走、哪一半跟这本书走。**
 *
 * 这句话不是装饰。作者的两件事**必然**落在两个档案里——对话在 DeepSeek，嵌入在本机
 * ollama（DeepSeek 那把 key 的 `/v1/embeddings` 实测 404）。而屏幕上这两处长得一模
 * 一样：都是一个下拉，列的还是同一张表。没有这句话，他改完这里的选择，会以为对话
 * 也跟着换了服务商；或者反过来，以为在别的书里也已经配好了。
 *
 * 两句话的分界是真的：服务商档案在用户级配置文件里（这台机器上每本书共用），嵌入
 * 模型写在作品包里（`PUT /settings/embedding?package=`）。
 *
 * 措辞上**避开了 `storageNote` 那几个字**（「跟这台机器走」「用户级配置文件」）。
 * 那一段是作者自己要求删掉的解释性文字，`ModelPanel.test.tsx` 里那条「整段都不在，
 * 不是换了个说法」拿那几个字当绊线——这一句是另一件事（作用域），不该去踩它的线，
 * 也不该反过来把那条线放松。
 */
export const EMBEDDING_SCOPE_NOTE =
  "上面那些服务商档案是这台电脑上所有书共用的；下面选的嵌入模型只属于这一个作品包，换一本书要再选一次。";

/**
 * 一个模型都选不到时那句话。
 *
 * **不许只留一个空下拉框。** 空下拉在作者眼里是「这儿坏了」，不是「我还没配」——
 * 而这两种情况下他该做的事完全不同。话里说的是接下来做什么，空这件事他自己看得见。
 */
export const NO_MODELS_FOR_EMBEDDING =
  "还没有可用的模型。先在上面启用一个档案、勾上要用的模型，这里才选得到。";

/**
 * 重建要多久。**写实测的数，不写「可能较慢」。**
 *
 * 这颗按钮按下去之后几分钟里屏幕上没有别的动静，作者不知道该等还是该重来。一个量级
 * 摆在那儿他才等得下去：作者本机 ollama + `qwen3-embedding:0.6b`，六百段中文实测
 * 37.7 秒；一本一百万字的书是一千六百多段。
 */
/*
 * ~~「重建要把整本书重新算一遍：……」~~ 这半句从来就不对：重建是**增量**的（「增量重建 + 过期也出结果」那条
 * 裁决），只有第一次建、或者换了嵌入模型才整本重算，之后只补改过的那几段。2026-09-12 屏幕上改说「需要增量
 * 更新」之后，这一句再说「整本书重新算一遍」就成了同一屏上的两种说法，一起改对。
 */
export const REBUILD_TAKES_MINUTES =
  "第一次建立（或者换了嵌入模型）要把整本书算一遍：本机小模型六百段中文约半分钟，一本长篇要几分钟；之后的增量更新只算改过的那几段。";

/**
 * 建完那一次的流水，一句话。
 *
 * **两个数都要说出来，不许只说一个。** 「新算 4 段」单独摆着看不出增量重建有没有生
 * 效——4 段可能是全书只有 4 段，也可能是 612 段里只重算了 4 段，作者关心的恰好是后
 * 者：他刚改了一章，等了几秒而不是几分钟，这句话要能替他确认「其余那些真的没重算」。
 * 两个数摆在一起才回答得了这件事。
 *
 * 和 `REBUILD_TAKES_MINUTES` 的分工：那一句是按之前的估计，这一句是按之后的实况。
 *
 * ~~「复用 N 段，新算 M 段」~~：2026-10-26 起索引一块是连续几段（约 400 字），数的是块，不是正文的段——和上面
 * 那一句「共 N 块」同一个数、同一个字（CONTROL 10-26）。
 */
export function rebuildLedgerLine(reused: number, embedded: number): string {
  return `建好了：复用 ${reused} 块，新算 ${embedded} 块。`;
}

/*
 * ~~索引状态那两枚小字（`INDEX_STALE_BADGE`「已过期」/ `INDEX_MISMATCH_BADGE`「配置对不上」）……它们只说
 * 状态，不解释：解释是后端那一句的活。~~
 * ~~重建那颗按钮上写什么（`rebuildLabel`）：没建是「建立索引」，建过是「重建索引」。~~
 *
 * 作者 2026-09-12 对着这一节里那句「作品现在是第 35 版」：「删掉版本，就变成已经建立，需要增量等等描述即可，根据你的实际情况来写，不要写版本号」。
 *
 * 这一节从此**按结构字段拼一句人话**（`indexSituation` → `indexSentence`），不再印版本号、不再印后端那句
 * `reason`、也不再挂那两枚小字——三样说的是同一件事，同一屏上并存就是两三种说法（比如后端那句「需要**重建**
 * 索引」和这一句「需要**增量更新**」）。按钮上的字跟着同一个状态走（`indexActionLabel`）。
 */

/**
 * 这一本书的索引现在是哪一种情况。**只看结构字段**：`built`、`stale`、`mismatch`，加上这本书选没选嵌入模型。
 *
 * - `no-model`：没选嵌入模型（后端这时 `built` 一定是 `false`：没模型它连索引文件都不看）。
 * - `absent`：选了，但没有可用的索引——**没建过、或者读不出来（损坏）两种合在这里**：后端给这两种的结构
 *   字段一模一样（`built: false`、`chunks: 0`），只有那句 `reason` 的中文不同，而这一侧不拿后端的原文当判据。
 *   两种的出路也是同一条（建一次）。
 * - `mismatch`：建过，但用的嵌入模型（或服务商档案）和现在设置的不一样，或者那一档已经不在了——要**重建**。
 *   和 `stale` 同时成立时说这一件：重建把增量那件事一起做了。
 * - `old-chunking`：建过、配置也没变，但是旧版建的（2026-10-26 之前那时整章算一块，段号对不上）——也要**重建**。
 *   后端那一侧也是 `mismatch`，靠 `mismatchKind: "chunking"` 分出来（CONTROL 10-26：「换了模型」那句对这一种不准）。
 *   两种都成立时后端给 `"config"`，说换了模型那一句：那才是作者要动手的那一件，重建把切法一起换了。
 * - `stale`：建过、模型也对，作品之后改过——要**增量更新**；搜索照样能用，只是结果可能不含最新改动。
 * - `fresh`：建过，和作品一致。
 *
 * `embeddingModel` 是 `undefined` 时（设置那一份还没读到）不说「没选」：没读到不等于没选。
 */
export type IndexSituation = "no-model" | "absent" | "mismatch" | "old-chunking" | "stale" | "fresh";

export function indexSituation(
  status: { built: boolean; stale: boolean; mismatch: boolean; mismatchKind: "config" | "chunking" | null },
  embeddingModel: string | null | undefined,
): IndexSituation {
  if (!status.built) return embeddingModel === null ? "no-model" : "absent";
  if (status.mismatch) return status.mismatchKind === "chunking" ? "old-chunking" : "mismatch";
  if (status.stale) return "stale";
  return "fresh";
}

/**
 * 屏幕上那一句。**不带任何版本号**（作者：「不要写版本号」）；块数不是版本号，建过的时候带着——建完之后
 * 作者拿它和重建那一次的流水（`rebuildLedgerLine`）对得上，就知道这一次真的动了。
 *
 * ~~「共 N 段」~~：2026-10-26 起索引一块是连续几段（约 400 字），N 数的是块（CONTROL 10-26：「共 N 段」都改成「共 N 块」）。
 */
export function indexSentence(situation: IndexSituation, chunks: number): string {
  switch (situation) {
    case "no-model":
      return "还没选嵌入模型，先在上面选一个。";
    case "absent":
      return "还没有可用的索引（没建过，或者读不出来了），需要建立。";
    case "mismatch":
      return `已经建立（共 ${chunks} 块），但用的嵌入模型和现在设置的不一样，需要重建。`;
    case "old-chunking":
      return `已经建立（共 ${chunks} 块），但这是旧版建的（那时整章算一块），需要重建一次才能按段落找。`;
    case "stale":
      return `已经建立（共 ${chunks} 块）；作品之后改过，需要增量更新。搜索照样能用，结果可能不含最新改动。`;
    case "fresh":
      return `已经建立，和作品一致，共 ${chunks} 块。`;
  }
}

/**
 * 那颗按钮上写什么，跟着同一个状态走。按下去发的都是同一条 `POST /search/index/rebuild`（后端自己增量），
 * 字不一样是因为作者要知道这一下大概要多久：「增量更新」只算改过的几段，「重建」要整本重算。
 *
 * 还没读到状态（`null`）时写「建立索引」——和从前一样，按钮不按「配没配好」去禁用。
 */
export function indexActionLabel(situation: IndexSituation | null, running: boolean): string {
  const action =
    situation === "fresh"
      ? "更新索引"
      : situation === "stale"
        ? "增量更新"
        : situation === "mismatch" || situation === "old-chunking"
          ? "重建索引"
          : "建立索引";
  if (!running) return action;
  return action === "建立索引" ? "正在建立索引…" : `正在${action}…`;
}

/**
 * 这个索引是**哪一档**建的——拿 `profileId` 去换作者看得见的那个名字。
 *
 * **`profileId` 和 `model` 是后端分好的两个字段，这一侧不许把它们拼成一个字符串。**
 * 拼出来的 `profile-a:qwen3-embedding:0.6b` 有两处坏：一是屏幕上那几个字不再是作者
 * 认得的档案名（他给档案起的名字叫「自建 Ollama」），二是模型名自己带冒号，拼进去
 * 之后谁也拆不回来。而这两个字段正是作者分得清「这份索引是 ollama 建的还是 DeepSeek
 * 建的」的唯一线索。
 *
 * 那一档已经不在了时退回 id 本身：**那仍然是数据**，不是这一侧编的一句话，而且后端
 * 的 `reason` 那时正好在说「那个服务商档案已经不在了」。
 */
export function indexProfileName(
  profileId: string | null,
  profiles: readonly ProviderProfile[],
): string | null {
  if (profileId === null) return null;
  return profiles.find((profile) => profile.id === profileId)?.name ?? profileId;
}

/**
 * 选中的这个嵌入模型，请求会发到哪个地址。
 *
 * **这是作者今晚唯一能确认「嵌入没走 DeepSeek」的地方。** 两个下拉长得一样、列的是
 * 同一张表，光看「档案名 · 模型名」他分不出请求最后打到哪儿去；把那一档的 `baseUrl`
 * 摆出来，`http://127.0.0.1:11434/v1` 和 `https://api.deepseek.com` 一眼就是两回事。
 *
 * 走的是 `qualified → profileId → profiles`，**不拿 `providerName` 去 `profiles` 里
 * 按名字找**：档案随时能改名，而且两档同名并不违法。
 */
export function embeddingEndpoint(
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

  同一页上有三样模型，各一句话说清它管什么、花不花额度（单子 1c 第 1 条：「三样要一眼分得清」）：对话模型（不在这一页选，在协作框底栏）、
  嵌入模型（「向量检索」那一节）、索引模型（这一节）。
*/

/** 对话模型那一句。它不在设置里选（`AgentPicker` 在协作框底栏），这一句只是让三样摆在一处、分得清。 */
export const CHAT_MODEL_PURPOSE = "对话模型在协作框底栏那一格选：和你说话、提议改稿的是它，每说一轮都花额度。";

/** 嵌入模型那一句，摆在「向量检索」小标题底下、作用域那句（`EMBEDDING_SCOPE_NOTE`）前面。 */
export const EMBEDDING_PURPOSE = "嵌入模型管「按意思找」：建索引时把全书算一遍，之后每次按意思搜也要算一下，用服务商的模型会花额度。";

/** 这一节的小标题。「向量检索」那一节自己也有「建立索引」「重建索引」，这一节叫「索引层」，按钮也都带着这几个字之外的说法，两样不混。 */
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
