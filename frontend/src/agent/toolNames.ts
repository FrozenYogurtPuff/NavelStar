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
  **T7 合并之后，这张表写的是「族名」**（`参考资料提议`），不是「这一次干了什么」
  （`提议新添参考资料`）。

  因为屏幕上这一句和摘要**二选一**（`CollabRound.tsx` 的 `const line = summary ??
  toolDisplayName(...)`）：摘要出得来就只印摘要，这一句只在摘要出不来时露面——而那种时候
  `action` 本来就可能是坏的或缺的，印「提议删时间点」是替模型编一件它没说过的事。
  一次调用具体做了什么，由 `toolSummary` 按 `action` 分开说。

  族名里**保留「提议」二字**：屏幕上「提议」意味着侧栏会长出一张待处理的卡，读工具没有
  这两个字（`offer_directions` 那次定下来的区分，方向不是提议）。
*/
export const TOOL_NAMES_IN_CHINESE: Readonly<Record<string, string>> = {
  // 读的那几个。
  search_manuscript: "搜索正文",
  // 「对象 + 动作」的叫法同「读写作守则」（CONTROL 2026-09-24）：它读的是全书卷 → 章那一份目录，不是某一章的正文。
  list_chapters: "读章节目录",
  // 「对象 + 动作」（CONTROL 2026-09-24）：它读的是全书那几条故事线（各挂几个计划节点），新增计划节点要的 line_id 从这里来。
  list_story_lines: "读故事线",
  // 「对象 + 动作」（作者 10-06）：它读的是设定卡的分类清单——两类各有哪些分类、各自的正文模板、几张卡用它。
  list_card_categories: "读设定卡分类",
  check_draft: "检查草稿",
  read_writing_rules: "读写作守则",
  // 「对象 + 动作」同「读写作守则」：读的是作者放进技能文件夹的一项技能（`docs/skills-design.md` §2）。
  read_skill: "读技能",
  find_style_examples: "找文风样本",
  read_chapter: "读取章节",
  // 读的是索引层（第 1b 步，作者 10-26：「整理模型改名叫索引模型」）：后台按章整理的摘要、事件段号、名字，给 AI 定位用。
  read_chapter_index: "读章索引",
  // 查的是名字索引（第 2a 步，作者 10-26）：一个名字归在哪个「谁」下面、出现在哪章哪段。
  lookup_name: "查名字",
  // 第 2b 步（作者 10-26）：全书地图是卷 / 十章一段的摘要排起来；未回收的事是后台按书序记的那本账（埋下了、还没回收的）。
  read_book_map: "看全书地图",
  read_open_threads: "看未回收的事",
  read_card: "读取设定卡",
  read_plan_node: "读取计划节点",
  read_material: "读取参考资料",
  // 读作者的笔记（草稿本，2026-10-05）。同「读取参考资料」那一种说法。
  read_note: "读取笔记",
  // 同一处的每一版（作者 10-28，单子 order-be-ai-sees-versions）：作者点「继续抽卡」出来的那几版，AI 融合、取长补短之前先看。
  read_proposal_versions: "看同一处的几个版本",
  // 按轮号读这条对话前面的对话（单 33 第二步）：对话压缩过以后前面几轮只剩摘要，AI 要细节就翻回去读。
  read_earlier_rounds: "查看前面的对话",
  read_timeline: "读取时间点",
  read_context_list: "重算上下文清单",
  // 提议的那几个。动词跟摘要句一致：加 / 挪 / 改 / 删 / 建 / 移，各是各的。
  // ~~「提议加写作守则」~~：F 单（作者 10-15）起它也改字、停用启用、删，同「参考资料提议」那一种说法。
  propose_writing_rule: "写作守则提议",
  // 改书名（F 单）。
  propose_work_title: "提议改书名",
  propose_material: "参考资料提议",
  // 笔记、笔记文件夹（G 单）：同「参考资料提议」那一种说法。
  propose_note: "笔记提议",
  propose_text_change: "提议改正文",
  propose_chapter: "章提议",
  propose_outline: "章纲 / 卷纲提议",
  propose_story_line: "故事线提议",
  // 设定卡的分类（D，作者 10-14）：新建、改名、挪、删、改描述 / 正文模板 / 字段，同故事线那一族一个族名。「读设定卡分类」那一个是读，这一个是提议。
  propose_card_category: "设定卡分类提议",
  propose_volume: "卷提议",
  propose_chapter_structure: "章结构提议",
  propose_beat: "节拍提议",
  propose_beat_structure: "节拍结构提议",
  propose_time_point: "时间点提议",
  propose_card: "概念 / 关系提议",
  propose_plan_node: "计划节点提议",
  // 对应正文（作者 10-05）：计划节点落在书稿哪里。和上一个分开叫，那一个改的是节点自己。
  propose_text_ref: "对应正文提议",
  propose_relation: "关系提议",
  /*
    方向**不是提议**（T8 设计 §7：不进变更清单、没有采纳 / 放弃、不画 diff），所以这个
    名字不带「提议」二字——那两个字在这张表里是有意思的，它意味着侧栏会长出一张待处理
    的卡。叫法跟着摘要句走（本文件抬头那条规矩）：摘要句说「方向」，这里就写「方向」。
  */
  offer_directions: "给几个方向",
  /*
    照作者的话采纳 / 拒绝之前的提议（作者 2026-10-11）。不带「提议」二字：它不生出新卡，是对已有的卡拍板。摘要句说采纳 / 拒绝了几条，
    底下那一行逐条说采纳了「谁」、拒绝了「谁」（`stepDescription`）。
  */
  decide_proposals: "照你的话拍板",
  /*
    正文模型（作者 10-26，调研第 2 步；同日再改：交接分两段）。写交接单：AI 先把写在哪、要完成什么、交接笔记写成一张交接单给作者看（不写正文、不调正文模型）；
    交给正文模型写：作者批准那一轮里才挂上（`contracts/agent-tools-approval-only.json`），照批准的那一版交出去写。两个都不带「提议」二字：交接单不进变更清单，
    写回来的那一段记成提议是正文模型那一边的事，卡在「回复」里另有一张。
  */
  draft_handoff: "写交接单",
  write_prose: "交给正文模型写",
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
/**
 * 外面的 AI 工具经 MCP 才有的那几个工具（MCP 第一步 1b；`backend/mcp_server.py` 的 `start_turn` / `end_turn`，交接单那一路的 `start_writing` / `submit_prose`）。
 * 网页里的对话模型手上没有它们，所以不在 `contracts/agent-tools.json`（网页那一路的工具合同）里，另记一张——上面那张表「和合同一字不差」的两条判据照旧管得住。
 * 外部对话的回合卡（`CollabRound` 的 `ToolStep`）里，摘要句（`toolSummary`）没说出来时退回到这个名字。
 */
export const MCP_ONLY_TOOL_NAMES: Readonly<Record<string, string>> = {
  start_turn: "开始一轮",
  end_turn: "结束一轮",
  start_writing: "拿写作要求",
  submit_prose: "交回正文",
};

export function toolDisplayName(name: string): string {
  if (Object.hasOwn(TOOL_NAMES_IN_CHINESE, name)) return TOOL_NAMES_IN_CHINESE[name];
  return Object.hasOwn(MCP_ONLY_TOOL_NAMES, name) ? MCP_ONLY_TOOL_NAMES[name] : name;
}
