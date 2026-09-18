/**
 * 工具的**中文名**——屏幕上写在「工具 · …」和「· 工具：…」两处的那个词。
 *
 * 作者 2026-09-09 实测提的（原话）：「前端显示工具调用时应渲染对应工具中文名，并且
 * 更人性化显示：如 调用工具 读取计划任务  读取计划节点 · 南市放火」。他看见的是
 * `read_plan_node` 这种后端函数名——那是给模型看的接口名，不是给作者看的字。
 *
 * ## 认不出就说认不出
 *
 * 表里没有的名字**原样退回英文**，不编一个中文名。这是这一族已经写下的规矩
 * （`toolSummary.ts` 文件头、`CollabThread.tsx` 的 `ToolLine`）：不认识的工具编一个
 * 像模像样的名字**比留着英文更糟，它看起来像知道**。英文名难看，但它是真的；编出来
 * 的中文名会让作者以为界面认得这次调用，而实际上没人登记过它。
 *
 * 后端新加一个工具、前端还没跟上的那段窗口里，作者看见的就是那个英文名——那正是
 * 应该看见的东西。
 *
 * ## 这张表和摘要句的关系
 *
 * 摘要句（`toolSummary.ts`）是**这一次**调用干了什么（「读取计划节点 · 南市放火」），
 * 这张表是**这个工具**叫什么（「读取计划节点」）。两者有一部分字重合是自然的，作者
 * 举的例子里也是这样。所以这里选词一律**跟着摘要句里已有的说法走**：摘要说「设定卡」
 * 就不写「概念卡」，~~摘要说「时刻」就不写「时间点」。~~（2026-09-12 起这一族和摘要句一起换成「时间点」：作者照
 * 08-15 PRD「界面上不再出现『时刻』」裁定屏幕上的「时刻」都改掉。跟着摘要句走这条规矩
 * 没变，变的是摘要句本身。）同一样东西在同一屏上换个叫法，
 * 比英文名还难认。
 *
 * ## 齐不齐由合同说了算
 *
 * 名单不在这里数个数：`contracts/agent-tools.json` 是后端生成的那份工具名单，
 * `toolNames.test.ts` 遍历它的每一个键去查这张表。所以后端加一个工具而这里没跟上，
 * 是一条会红的测试，不是一个要靠人记得的约定。
 */
/*
  **T7 合并之后，这张表写的是「族名」**（`资料卡提议`），不是「这一次干了什么」
  （`提议新添资料卡`）。

  因为屏幕上这一句和摘要**二选一**（`CollabRound.tsx` 的 `const line = summary ??
  toolDisplayName(...)`）：摘要出得来就只印摘要，这一句只在摘要出不来时露面——而那种时候
  `action` 本来就可能是坏的或缺的，印「提议删时间点」是替模型编一件它没说过的事。
  一次调用具体做了什么，由 `toolSummary` 按 `action` 分开说。

  族名里**保留「提议」二字**：屏幕上「提议」意味着侧栏会长出一张待处理的卡，读工具没有
  这两个字（`offer_directions` 那次定下来的区分，方向不是提议）。
*/
export const TOOL_NAMES_IN_CHINESE: Readonly<Record<string, string>> = {
  // 读的那几个。
  search_text: "搜索正文",
  semantic_search: "按意思找正文",
  read_appearances: "查出场",
  check_draft: "检查草稿",
  read_writing_rules: "读写作守则",
  read_aliases_terms: "查别名和称谓",
  find_style_examples: "找文风样本",
  read_chapter: "读取章节",
  read_setting_card: "读取设定卡",
  read_plan_node: "读取计划节点",
  read_material: "读取资料卡",
  read_timeline: "读取时间点",
  read_card_versions: "读取设定卡版本",
  read_context_list: "重算上下文清单",
  // 提议的那几个。动词跟摘要句一致：加 / 挪 / 改 / 删 / 建 / 移，各是各的。
  propose_writing_rule: "提议加写作守则",
  propose_material: "资料卡提议",
  propose_text_change: "提议改正文",
  propose_chapter_rename: "提议改章名",
  propose_chapter_move: "提议挪章",
  propose_chapter_add: "提议新添一章",
  propose_chapter_remove: "提议删章",
  propose_chapter_split: "提议拆章",
  propose_chapter_merge: "提议合并章",
  propose_beat_add: "提议新添节拍",
  propose_beat_remove: "提议删节拍",
  propose_beat_split: "提议拆节拍",
  propose_beat_merge: "提议合并节拍",
  propose_beat_move: "提议挪节拍",
  propose_beat_range: "提议改节拍范围",
  propose_description_change: "提议改描述",
  propose_time_point: "时间点提议",
  propose_card_existence: "提议改卡片在场区间",
  propose_plan_node_add: "提议建计划节点",
  propose_plan_node_remove: "提议删计划节点",
  propose_plan_node_move: "提议移计划节点",
  propose_relation: "关系提议",
  /*
    方向**不是提议**（T8 设计 §7：不进变更清单、没有采纳 / 放弃、不画 diff），所以这个
    名字不带「提议」二字——那两个字在这张表里是有意思的，它意味着侧栏会长出一张待处理
    的卡。叫法跟着摘要句走（本文件抬头那条规矩）：摘要句说「方向」，这里就写「方向」。
  */
  offer_directions: "给几个方向",
};

/**
 * 屏幕上写哪个词。**认不出就原样退回英文名**，理由见上面。
 *
 * ~~两个渲染口（折叠标题 `toolBlockTitle`、展开行 `ToolLine`）走的都是这一句：两处各
 * 查一次表的话，迟早只改得动一处，而作者默认看见的是折叠着的那一行。~~
 * **2026-09-19 核过：`toolBlockTitle` 全仓已经没有了**，今天只有一处在用这一句——
 * `agent/CollabRound.tsx` 的 `ToolStep`。「只查一次表」那条规矩不变，只是眼下没有第二处。
 *
 * 那一处是 `const line = summary ?? toolDisplayName(tool.name)`：**中文名和摘要二选一**，
 * 不拼接。摘要出得来就只印摘要，这一句只在摘要出不来（参数坏了、这个工具没登记）时露面。
 * 所以这张表写的是「这是哪一族工具」，不是「这一次干了什么」——后者由 `toolSummary` 说。
 * T7 把一族动作合并成一个带 `action` 的工具之后，这条分工才是它们各自该写什么的依据
 * （`.trellis/tasks/09-18-ai-tools-rework/research/t7-frontend-surface.md` §2）。
 *
 * `Object.hasOwn` 而不是 `TOOL_NAMES_IN_CHINESE[name] ?? name`：后者会摸到原型链，
 * `constructor` 查出来是 `Object` 那个函数，`__proto__` 查出来是整个原型对象，屏幕
 * 上就出现一段 `function Object() { [native code] }`。工具名是模型自己吐的字，后端
 * 只是原样转发，这几个词进得来。
 */
export function toolDisplayName(name: string): string {
  return Object.hasOwn(TOOL_NAMES_IN_CHINESE, name) ? TOOL_NAMES_IN_CHINESE[name] : name;
}
