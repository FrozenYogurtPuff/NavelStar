/**
 * 一条提议算成「主界面该跳到哪、该拿什么画」。
 *
 * L1（`liveMode.ts`）管的是「什么时候亮、亮多久」，它手里的 `target` 是不透明的。
 * 这一层就是那个 `target`：30 类提议每一类落在哪一页、哪一格、要选中哪个 id，以及
 * 下游画红删绿增时手里得有的那几样东西。
 *
 * ## 这一层不自己解析 payload
 *
 * 「这条提议要改谁、改前是什么、改后是什么」判定层（`changeList.ts` 的 `assess`）
 * 已经算过一遍了：`ChangeVerdict.apply` 是 29 种写法，每一种把该写的 id 都摊平在
 * 字段上；`ChangeVerdict.detail` 是给作者看的前后。这一层**只从它出来的东西派生**，
 * `item.target` / `item.payload` 一格都不碰——正文那两类要的锚点位置也走判定层补出来
 * 的 `textPlacement`。
 *
 * 理由不是洁癖：两份判定会各自漂。同一条提议在侧栏卡上说「换这一处」、在主界面上
 * 画到另一处，作者看见的是两个互相矛盾的屏幕，而两边都不报错。
 *
 * 也因此这一层**一个 kind 的名字都不出现**：分岔全走 `apply.to`，「是不是正文类」问
 * `textPlacement` 回不回 `null`。注册表哪天多一类，编译器会在 `apply.to` 的穷举上
 * 指出来。
 *
 * ## 定位不住就说定位不住
 *
 * 目标不在、锚点在正文里命中 0 次或多次、结构和提议那一刻对不上，一律回
 * `{ unlocatable: 一句理由 }`，**不猜**。L1 把它们计数、不亮；卡上照现有的话说。
 *
 * 唯一一处和派单口径不同、写在这里留痕：派单把「`drifted`」整档算定位不住，这里按
 * **`apply` 是不是 `null`** 分：
 * - `apply === null` 的 `drifted` 只有拆 / 合那四类（`structureVerdict`），它的意思正是
 *   「结构和 base 对不上 / 拆分点漂了」，判定层连采纳都不给——这一档算定位不住；
 * - 其余的 `drifted`（正文、节点正文、卡面描述、各结构类）目标是找得到的，只是提议
 *   之后那一处被作者动过。普通模式今天照样给它画正文预览（`ChangeListPanel` 的预览
 *   条件是 ready / drifted 两档都进），这里跟着给目标、另记一格 `drifted: true` 让下游
 *   说一句「这一处提议之后变过」。把它们一起算成定位不住，是把已有的行为往回退。
 *
 * **判定层把两件事并成了一档，这里分不开，如实记一笔**：拆 / 合那四类走的
 * `structureVerdict` 对「拆分点漂了」和「参与的章节变过」回的是同一个 `drifted`
 * （`changedField` 都是 `null`），所以这两种情形在这里只能给同一句话。要分开得在判定层
 * 多递一格，那是改判定，不在本单范围内。
 */

import type { ChangeItemView } from "./api/writes";
import type { ChangeApply, ChangeDetail, Fields, StructureLine, StructureUnit, WorkText } from "./changeList";
import { assess, beatAddShownAfter, beatMoveShows, categoryGroup, parseApplication, textPlacement } from "./changeList";
import type { FieldDef, FieldValue, PlanPane, SettingView, Surface, WorldPane } from "./types";

/* ==========================================================================
 * 落点
 * ========================================================================== */

/**
 * 跳到哪。
 *
 * 每一格都对着 `session` 上现成的一个导航入口，**名字照抄**：`page` → `setSurface`，
 * `chapterId` → `setChapterId`，`planPane` → `setPlanPane`，`worldTimeId` →
 * `setWorldTimeId`……下游拿到它就能直接调，不用再翻译一道。翻译那一道要是存在，它就是
 * 第二份「这一类落在哪儿」的说法。
 *
 * 几处 `Extract<...>` 不是花样：把落点的字面量钉在 `types.ts` 那几个真union 上，哪天
 * `PlanPane` 改了名字，这里编译期就红，而不是运行期跳到一个不存在的格子里。
 *
 * **id 为 `null` = 不动作者当前的选中**。两种情形会这样：
 * - 新添那几类（新章、新节拍、新时刻、新参考资料）——对象还不在书里，选中一个
 *   不存在的 id 只会让那一页空掉；绿影画在 `paint` 的 `to` 那个位置上。~~新节点~~（10-15 起选中提议铸好的那个 id，节点详情照提议
 *   画一份绿的，理由在 `placeOf` 那一支；设定卡分类新增同样带 `cardCategoryId`）；
 * - 这一条与那一格无关（比如改章名不必选中某个节拍）。
 *
 * 大纲页（`planPane: "volumes"`）**不在这里**：章、节拍类在大纲页也有一份影子，但
 * 自动跳只跳创作页一处（prd「范围细则」）。就地画是下游的事，不是落点。
 */
export type LivePlace =
  | {
      page: Extract<Surface, "write">;
      /** `setChapterId` */
      chapterId: string | null;
      /** `setBeatId` */
      beatId: string | null;
    }
  | {
      page: Extract<Surface, "plan">;
      planPane: Extract<PlanPane, "tree">;
      /**
       * `setLineId`。~~脉络一定在——判定层放行的那一刻它就在。~~ 提议卡 fe-newkinds 起可以是 `null`：「故事线新增」那一条的
       * 线还不在书里，落到故事线那一栏、**不动作者当前选中的那条线**（同 `nodeId` 为 `null` 那一句）。别的类仍是一条在书里的线。
       */
      lineId: string | null;
      /** `setNodeId` */
      nodeId: string | null;
    }
  /**
   * 故事计划的「大纲」那一格（`planPane: "volumes"`，提议卡 fe-newkinds）：卷那四类画在左边那条快速道上；章纲 / 卷纲那两类
   * **默认用单编模式看**（作者 09-23：「在切换到章纲/卷纲编辑diff预览的时候默认用全屏方式预览」），`outline` 说开哪一篇。
   *
   * `outline` 为 `null` = 停在总览（卷那几类）。作者在这一次 live 里自己缩小回总览过，就不再拽回单编——那是下游（会话记着）
   * 的事，这一层只说「这一条想开哪一篇」。
   */
  | {
      page: Extract<Surface, "plan">;
      planPane: Extract<PlanPane, "volumes">;
      outline: { scope: "chapter" | "volume"; id: string } | null;
    }
  | {
      page: Extract<Surface, "plan">;
      planPane: Extract<PlanPane, "timeline">;
      /** `setTimeNodeId` */
      timeNodeId: string | null;
    }
  | {
      page: Extract<Surface, "world">;
      worldPane: Extract<WorldPane, "setting">;
      /**
       * `setSettingView`。`"category"` 那一档是分类那一段（作者 10-06），设定卡分类那五类提议（`card_category.*`，D，作者 10-14）落在它上面。
       * ~~分类清单 AI 不提议（spec「live mode」最后一条），没有哪一类提议落在它上面，写死 `Exclude<SettingView, "category">`~~——D 推翻了那一条。
       * ~~`"now"`（「此刻」总览）~~：那一格 10-06 退成了「仅显示此刻」勾选框。
       */
      settingView: SettingView;
      /**
       * `setCardCategoryId`：分类那一段中间打开哪一个分类（只有 `settingView: "category"` 那几类带这一格）。「分类新增」那一条给的是提议里铸好的
       * 那个 id——它还不在书里，中间那一块照提议画一份绿的（`WorldSettingRail.tsx` 的 `CategoryEditor`），左栏那一行绿影跟着标成选中。
       * `null` = 不动作者当前打开的那一个。
       */
      cardCategoryId?: string | null;
      /** `setConceptId` */
      conceptId: string | null;
      /** `setRelationId` */
      relationId: string | null;
      /**
       * `setWorldTimeId`：跳过去要落到**提议说的那一刻**，不是作者现在停的那一刻
       * （`assessCardDescription` 裁决 Q5 那一段）。`null` 是初始那一份，是真值。
       *
       * `undefined` = 这一条不指定时刻，别动作者停的地方。
       */
      worldTimeId?: string | null;
    }
  | {
      page: Extract<Surface, "world">;
      worldPane: Extract<WorldPane, "material">;
      /** `setMaterialId` */
      materialId: string | null;
    }
  /**
   * 设置框里的「写作守则」那一栏。**设置框不算一个页面**（prd）：它 portal 到 body、
   * 盖在当前那一页上面，跳过去 = 打开它并落到这一栏。会话上今天还没有这个入口
   * （设置框开没开是两处组件各自的局部状态），那是 L6 要补的一格。
   */
  | { page: "settings"; category: "rules" }
  /**
   * 笔记（G 单）。**笔记不在哪一页上**，只在浮窗里（作者 09-29：「目前只显示在浮窗里」）：跳过去 = 浮窗打开、目录侧栏打开、摊开到那一层
   * （`folderId`，`null` = 最外层）；改正文那一类另在标签页里打开那张笔记（`noteId`），正文那一框画 diff。同设置框那一支，**不换页**：
   * 浮窗盖在当前那一页上面，作者还停在原来那一页。
   */
  | { page: "notes"; noteId: string | null; folderId: string | null }
  /**
   * 书名（F 单，`work.title`）。书名就在顶栏（`WorkTitleField`），任何页面都在：**不换页**，原地在顶栏那一格画 diff（同设置框、笔记那两支
   * 不换 `surface`）。
   */
  | { page: "title" };

/** 「书名修改」那一类的主体：全书只有一个书名，顶栏那一格按它认这一条（`liveFieldsOf`）。 */
export const WORK_TITLE_SUBJECT = "work";

/* ==========================================================================
 * 画什么
 * ========================================================================== */

/** 正文里的一段，UTF-16 半开区间。节拍范围和拆分点都是它。`start === end` 是一个点。 */
export type LiveSpan = { chapterId: string; start: number; end: number };

/**
 * 一个位置：某一组兄弟里排在谁后面。**`afterId` 为 `null` 是「排在这一组的最前」，是真值。**
 *
 * 存 `afterId` 而不是槽号，理由和 `ChangeApply` 那几段一字不差：判定层没有兄弟顺序，
 * 换成槽号是渲染那一刻的事。
 */
export type LiveSlot =
  | { in: "chapters"; volumeId: string | null; afterId: string | null }
  | { in: "beats"; chapterId: string; afterId: string | null }
  | { in: "timePoints"; parentId: string | null; afterId: string | null }
  | { in: "planNodes"; lineId: string; parentId: string | null; afterId: string | null }
  /** 参考资料全书一组，没有分组这一维。 */
  | { in: "materials"; afterId: string | null }
  /**
   * 设定卡（`card.add`）。**这一维没有 `afterId`，不是漏写**：设定卡没有作者可见的
   * 顺序——`Concept` 上没有 `position`，`POST /concepts` 也不收，采纳记录里那一格恒
   * `null`（理由写在 `changeList.ts` 的 `ChangeApply.cardAdd` 抬头）。摆一个永远是
   * `null` 的 `afterId`，下游会以为「排在这一组的最前」是一个位置，而它其实是「这一族
   * 没有位置这回事」。
   *
   * **带的是这张卡自己那几格排序键，不是一个位置**（2026-09-20 改）。~~带 `cardType`，
   * 下游把浅影摆在它那一分类那一组的末尾。~~ 那一版的前提是错的：设定页有**三档排序**
   * （`title` 缺省 / `type` / `entrance`，`VariantA.tsx` 的 `SettingList`），「那一分类
   * 那一组」只在选了 `type` 那一档才存在，而作者缺省看到的是按标题排的一列。
   *
   * 口径由 CONTROL 2026-09-20 定：**绿影摆在「这张卡采纳之后会出现的那个位置」，跟着
   * 当前那一档排序走**——这一块的本分是让作者先看见它会落在哪儿；摆在一个跟排序无关的
   * 固定位置，等他采纳完发现卡跳到别处，这条绿影就白给了。
   *
   * 所以这里给的是那三档各自要的键：`title`（按标题）、`cardType`（按分类）、
   * `existsFrom`（按登场时间，**是时刻 id，不是翻好的标题**——排序要拿它去
   * `pointRank`）。位置由渲染那一头拿它和真实那一列**跑同一个比较器**现算。
   */
  | { in: "concepts"; cardType: string; title: string; existsFrom: string | null }
  /** 关系不排序，它的「位置」就是两端是谁。 */
  | { in: "relations"; aId: string; bId: string }
  /** 守则只追加，没有落点（`assessWritingRuleAdd`：这一类连「找不到」都判不出来）。 */
  | { in: "writingRules" }
  /** 故事线、卷（提议卡 fe-newkinds）：全书各一组，没有分组这一维（同参考资料）。 */
  | { in: "storyLines"; afterId: string | null }
  | { in: "volumes"; afterId: string | null }
  /** 设定卡的分类（D）：概念、关系各一组（世界观左栏「分类」那一段的两组），组里按清单的先后。 */
  | { in: "cardCategories"; kind: "concept" | "relation"; afterId: string | null }
  /**
   * 一个计划节点的对应正文那一组（作者 10-05）。加的那一段排在最后，所以 `afterId` 是这个节点现在最后那一段；删的那一段
   * 是它前面那一段（`null` 是它排在第一处）。
   */
  | { in: "textRefs"; nodeId: string; afterId: string | null }
  /**
   * 笔记、笔记文件夹（G 单）：**没有「排在谁后面」**——笔记按最后修改时间排、文件夹同一层按名字排，都不手排（同设定卡那一支没有
   * `afterId` 的道理）。位置就是放在哪个文件夹里（`null` = 最外层）。
   */
  | { in: "notes"; folderId: string | null }
  | { in: "noteFolders"; parentId: string | null };

/**
 * 下游要画的东西，四族。
 *
 * 分族的理由和 `ChangeDetail` 那一段同源：**没有一种共同的形状能同时说清这四件事**。
 * 硬凑一个形状，「把第三章挪到第四章后面」和「把第三章改名成第四章」在屏幕上会长得
 * 几乎一样。
 */
export type LivePaint =
  /**
   * 正文两类：章 id + 锚点区间 + 前后文。
   *
   * `span` 是要被顶掉的那一截在**当前正文**里的位置（追加那一类是章末的一个点），
   * `text` 是顶上去的字；`current` / `proposed` 是判定层切好的那一段前后文，下游拿它
   * 做逐字 diff（`diff.ts`），不必自己再切一次段。
   */
  | { of: "manuscript"; span: LiveSpan; text: string; current: string; proposed: string }
  /**
   * 一整格字的旧值 → 新值：节点正文、卡面描述。
   *
   * 和上面分开，是因为它不在正文里——没有章、没有偏移，下游画的是那个 textarea 的
   * 前后对照，不是正文上的一段。
   */
  | {
      of: "value";
      subject: string;
      before: string;
      after: string;
      /**
       * 这一整块字是那条记录上的**哪一格**：只有设定卡分类那一类（`card_category.settings`，D）带——一个分类上有两格整块字（描述、正文模板），
       * 分类编辑那一块按它画在对应那一框的位置上。别的类一条记录只有一格整块字，不带。
       */
      cell?: "description" | "template";
    }
  /**
   * 结构族：几行字段的旧值 → 新值，外加位置。
   *
   * `before` / `after` 是判定层算好的**给人看的**那几行（时刻 id 已经翻成时刻标题），
   * 卡上和主界面共用；`from` / `to` 是**给机器用的**位置，下游拿它画原位置红影、新位置
   * 绿影。两样都要：只有前者画不出影子，只有后者说不清改了什么。
   *
   * 原地改动（改名、改描述、改在场区间、改参考资料）两头都是 `null`——它没挪窝。
   * 新添只有 `to`，删除只有 `from`。
   */
  | {
      of: "fields";
      subject: string;
      before: Fields;
      after: Fields;
      from: LiveSlot | null;
      to: LiveSlot | null;
      /** 节拍那两类另带正文里的色带范围。两头 `null` 是「还没定范围」，是真值。 */
      band?: { from: LiveSpan | null; to: LiveSpan | null };
      /**
       * 改设定卡几格（`card.fields`）那一条里跟着换分类带出来的模板正文（卡「最初那一份」的前后）：一整块正文，画在描述那一块，
       * 照正文的对比规矩（按段），不在字段那几行里（`withoutText`）。别的类没有这一格。
       */
      text?: { before: string; after: string };
      /**
       * 挪的是一拍**有范围的**节拍（`beat.move`）：它按正文位置排，采纳完在列表上不会挪（`changeList.ts` 的 `beatMoveShows`）。
       * 列表上不画「原位红 + 新位置绿」的挪动影子，只标出是哪一行；`from` / `to` 照旧给（那是提议说的，不是屏幕上会发生的）。
       */
      pinned?: true;
      /**
       * 计划节点的字段值（C2 B 步），**存 id 的那一份**：改字段值（`plan.node.fields` 的 `values`）是节点现在的值（`before`）和要写的那几格
       * （`after`，键就是改了哪几格）；新添节点（`plan.node.add` 的 `values`）只有 `after`（`before` 是 `{}`）。大纲那一行的小标签按线的
       * 模板把它画成一枚一枚的选项（`NodeFieldTags`）——`before` / `after` 那几行是拼好的字，画不出「一枚旧的划掉、一枚新的绿」。别的类没有。
       */
      nodeValues?: { before: Record<string, FieldValue>; after: Record<string, FieldValue> };
      /**
       * 新添的那条故事线带的作用描述、节点模板（`story_line.add`，C2 B 步）：大纲里新线那一块绿影写模板名和作用描述，挂在它上面的新节点
       * 绿影按这份模板画字段小标签（线还不在书里，模板只有提议里这一份）。别的类没有。
       */
      line?: { description: string; fields: readonly FieldDef[] };
      /**
       * 解散一个时间轴分组（H 单，`time.folder.dissolve`）：原位置那一行罩红，行尾说「解散」，不说「要删掉」——里面的那几个不删，是接到它
       * 原来的位置上。别的类没有。
       */
      dissolve?: true;
      /**
       * 改设定卡几格（`card.fields`，E 单）里那几格「不是一行字」的，**存原样的那一份**：别名（一串，逐个画「去掉的划掉、加的绿」）、关系两端
       * （两张卡的 id，画在 a 端 / b 端那两颗钮上）、方向（真假，画在「关系方向」那颗钮上、箭头跟着画成提议后的方向）。`before` / `after`
       * 那几行是拼好的字，拆不回一个一个别名、也认不出是哪一端（同 `nodeValues` 的理由）。只带提议里改了的那几格；别的类没有。
       */
      card?: LiveCardCells;
      /**
       * 删概念卡（`card.remove`，E 单）时外键会**连带删掉**的那几张关系卡（书里现在两端有它的，`WorkText.conceptRelations`）：列表上那几行
       * 跟着罩红「要删掉」（`liveShadow.ts` 的 `withCascade`）。连内容删文件夹（`time.point.remove`，EXP-BATCH4 P1）是里面一起删掉的时间点和
       * 下级文件夹（`WorkText.timeDelete`）。别的类没有。
       */
      cascade?: readonly string[];
    }
  /**
   * 拆 / 合四类：整份前后结构。
   *
   * 直接用判定层的 `StructureDetail`——上下两栏「现在」「改完之后」，每行带 `changed`，
   * 红影绿影按它标。不自己再算一份，理由同上。
   *
   * `splitAt` 只有拆那两类有：正文里的切点。
   */
  | {
      of: "structure";
      subject: string;
      unit: StructureUnit;
      before: StructureLine[];
      after: StructureLine[];
      refsMoved: number;
      splitAt?: LiveSpan;
      /**
       * 合章（EXP-BATCH4 P3）：合出来那一章的正文（`StructureDetail.merged`）。正文那一块照它在留下那一章上画 diff（`session.tsx` 的 `changePreview`），
       * 补的那个换行看得出来是两段。老提议没有。
       */
      merged?: { chapterId: string; text: string };
    };

/**
 * `LivePaint` 的 `card` 那一格（E 单）。三格各自可缺：提议里没改那一格就不带。两端那一格**方向那一条起点换到另一端时也带**（payload 里连两端
 * 一起给，`{directed, aId, bId}`）——画的那一头据此分得出「换了哪两张卡」和「只是谁指向谁对调了」。
 */
export type LiveCardCells = {
  aliases?: { before: readonly string[]; after: readonly string[] };
  ends?: { before: { aId: string; bId: string }; after: { aId: string; bId: string } };
  directed?: { before: boolean; after: boolean };
};

/* ==========================================================================
 * 出口
 * ========================================================================== */

export type LiveTarget = {
  itemId: string;
  /** 注册表里的那个 kind，原样带出去给下游认（这一层自己不按它分岔）。 */
  kind: string;
  place: LivePlace;
  paint: LivePaint;
  /**
   * 判定层说「提议之后这一处被动过」。照跳照画，下游该在胶囊上说一句。
   * 拆 / 合那四类的 `drifted` 到不了这里——它们是定位不住的那一档。
   */
  drifted: boolean;
  /**
   * 它挂在这条对话里待定的新故事线 / 新节点上（C1 1.2，`planChain.ts`）：链上那几条各自的目标，按次序（线先、上级先、前一个兄弟先）。
   * 下游（`liveShadowOf`）把它们和这一条一起画——不画，挂在待定上级底下的这一行绿影就没有地方挂。别的提议没有这一格。
   */
  chain?: readonly LiveTarget[];
  /**
   * 在这几章正文里打字会让它作废（作者 11-01：预览拆章 / 合章 / 节拍范围这几类时锁正文，单子 order-fe-preview-lock）：拆章那一章、合章那几章、
   * 节拍那几类那一拍所在的那一章。只有打字会作废的那几类有这一格（`typingVoidsOf`），锁不锁、锁哪一章由会话和正文那一屏照它算
   * （`liveMode.ts` 的 `liveTypingLock`）。
   */
  typingVoids?: readonly string[];
  /**
   * 在这几章的**章纲**上改字也会让它作废（EXP-BATCH4 P7）：拆章 / 合章比的整份 `ChapterStructure` 里有章纲（`manuscriptStructure.ts` 的
   * `CHAPTER_ROW_KEYS`，合章预览带着合出来的章纲，不能从比对里拿掉）；节拍那几类比的 `BeatStructure` 不带章纲，不锁。大纲页那两处章纲编辑框照它只读
   * （`VolumesWorkbench.tsx`）。~~只锁正文~~：在大纲页改一个字，拆 / 合章那张卡就变「原文已变」、连「应用」都没有。
   */
  outlineVoids?: readonly string[];
};

/** 定位不住：一句给作者看的理由，**不给目标**。 */
export type LiveUnlocatable = { unlocatable: string };

export function isUnlocatable(result: LiveTarget | LiveUnlocatable): result is LiveUnlocatable {
  return "unlocatable" in result;
}

/**
 * 定位不住时说的那几句话，全模块一处说了算。
 *
 * 每一句对着一种情形，**互不重复**：作者看到的是这一句，L1 数的是这一条，两边说的
 * 得是同一件事。凑成一句通用的「定位不住」等于把四种不同的处境抹平。
 */
const WHY = {
  gone: "这一条要改的东西已经不在书里了",
  chapterGone: "这一条要改的那一章已经不在了",
  anchorGone: "这段原文在这一章里已经找不到了",
  anchorMany: (n: number) => `这段原文在这一章里有 ${n} 处，不能替作者挑一处`,
  /**
   * 段号那一路（T4）的两句。**和 `drifted` 那一句分开**：那一句说的是拆 / 合
   * （「拆 / 合落在哪儿说不准」），拿它去说一条改正文的提议，作者读到的是一件没发生
   * 过的事。
   *
   * ~~「——这中间它被改过」~~：对不上不一定是谁改过——它也可能接在一条已经不在清单上的提议后面（单子
   * order-be-chained-paragraph-ui）。只说看得见的那一件：开头对不上。
   */
  headMoved: (paragraph: number) => `第 ${paragraph} 段现在的开头和提议里记的对不上`,
  outOfRange: (count: number) =>
    count === 0
      ? "这一章现在一段字都没有，提议指的那一段不存在"
      : `这一章只有 ${count} 段，提议指的那一段不在里面`,
  drifted: "书稿结构和提议那一刻对不上了，拆 / 合落在哪儿说不准",
  /**
   * 说段号的正文提议接在同一章前面那一块后面（`planChain.ts` 的段号链）：它的段号对着「书 + 前面那几块」算，前面那几块还没落进正文，
   * 正文里没有它的位置。不画（画在书里的哪一处都是错的），照实说为什么。
   */
  afterPending: "接在清单上前面那一块后面：前面那一块采纳了才落得下",
  unknown: (kind: string) => `这一类提议主界面还不认识：${kind}`,
  /**
   * 判定层放行了，但它的从属关系这一层查不到——一条节拍查不到它在哪一章、一个节点查不到
   * 它在哪根脉络。**不猜一个**：跳错页比不跳更难看懂。
   */
  nowhere: "查不到这一条挂在哪一格里",
} as const;

/**
 * 一条提议 → 主界面该跳到哪、该拿什么画。
 *
 * `work` 就是判定层那一份（屏幕上的正文，不是落盘的那一份）。
 */
/**
 * 挂在待定的新故事线 / 新节点上的那一条新节点（C1 1.2）：对着作者的作品它定位不住（上级、线还不在书里），对着链叠出来的那一份
 * （`chain.work`）定得住。目标照那一份算，链上每一条也各算一份（各自落下之前的那一份作品，`chain.steps`），挂在 `chain` 上一起交出去。
 *
 * **落点上的线是待定的那一条时不交出去**（`lineId: null`）：会话拿它去 `setLineId`，选中一条书里没有的线，大纲那一头没有这条线可摆。
 * 绿影照旧画在 `paint.to` 那个位置上（同「故事线新增」那一类 `lineId` 为 `null` 的理由）。
 */
export function liveChainTargetOf(
  item: ChangeItemView,
  /** `planChain.ts` 的 `PlanChain`（`needs` 那一支）里这一层要的两格。按形状收，不 import 它：这一层只从判定层和类型那两处取东西。 */
  chain: { readonly work: WorkText; readonly steps: readonly { readonly itemId: string; readonly work: WorkText }[] },
  itemOf: (itemId: string) => ChangeItemView | undefined,
  work: WorkText,
): LiveTarget | LiveUnlocatable {
  const inBook = (target: LiveTarget): LiveTarget =>
    target.place.page === "plan" &&
    target.place.planPane === "tree" &&
    target.place.lineId !== null &&
    work.storyLine(target.place.lineId) === undefined
      ? { ...target, place: { ...target.place, lineId: null } }
      : target;
  // 正文那两类的链（段号接在前面那一块后面）：位置是叠出来的那一份里的，正文里没有它。
  if (item.kind === "text.insert" || item.kind === "text.replace") return { unlocatable: WHY.afterPending };
  const own = liveTargetOf(item, chain.work);
  if (isUnlocatable(own)) return own;
  const steps = chain.steps.flatMap((step) => {
    const one = itemOf(step.itemId);
    if (one === undefined) return [];
    const located = liveTargetOf(one, step.work);
    return isUnlocatable(located) ? [] : [inBook(located)];
  });
  return { ...inBook(own), chain: steps };
}

export function liveTargetOf(item: ChangeItemView, work: WorkText): LiveTarget | LiveUnlocatable {
  const verdict = assess(item, work);
  // 正文那两类的锚点位置，顺带也是「它是不是正文类」的判据：不是就回 `null`。
  const placement = textPlacement(item, work);

  if (verdict.outcome === "unrecognised") return { unlocatable: WHY.unknown(verdict.kind) };
  if (verdict.outcome === "ambiguous") {
    return { unlocatable: WHY.anchorMany(verdict.occurrences.length) };
  }
  /*
    段号那一路定位不住的两种（T4-c）。**排在 `apply === null` 那一句前面**：判定层对它们
    回的是 `drifted` + `apply: null`，和拆 / 合撞在同一档上，而那一档的话说的是
    「拆 / 合落在哪儿说不准」——拿它去说一条改正文的提议，作者读到的是一件没发生过的事。

    分得开靠的是 `textPlacement` 递出来的那两支，**这一层照旧一格 `target` 都不碰**。
  */
  if (placement?.at === "head-mismatch") {
    return { unlocatable: WHY.headMoved(placement.paragraph) };
  }
  if (placement?.at === "out-of-range") {
    return { unlocatable: WHY.outOfRange(placement.count) };
  }
  if (verdict.outcome === "missing") {
    // 判定层把「章不在」和「锚点一处都没命中」并成了一档；`textPlacement` 分得开，
    // 而作者要听的正是这两句不同的话。
    if (placement?.at === "no-chapter") return { unlocatable: WHY.chapterGone };
    if (placement?.at === "no-anchor") return { unlocatable: WHY.anchorGone };
    return { unlocatable: WHY.gone };
  }
  // 拆 / 合：结构和 base 对不上，判定层连采纳都不给（`apply === null` 只从
  // `structureVerdict` 那一支来），这里也不给目标。
  const apply = verdict.apply;
  // 不给采纳、带着一句理由的那一种（删线时线下有节点、删卷时卷里有章）：说那一句，不说拆 / 合那句。
  if (apply === null) return { unlocatable: verdict.outcome === "drifted" && verdict.why !== undefined ? verdict.why : WHY.drifted };

  const place = placeOf(apply, work);
  if (place === null) return { unlocatable: WHY.nowhere };
  const paint = paintOf(apply, verdict.detail, placement, work);
  if (paint === null) return { unlocatable: WHY.nowhere };

  return { itemId: item.id, kind: item.kind, place, paint, drifted: verdict.outcome === "drifted", ...typingVoidsOf(apply, place) };
}

/**
 * 一条**已应用**的提议在主界面上怎么画「已应用」（淡一档，作者 2026-09-23：「对其中某个卡片
 * 通过之后……在第 i 个的位置显示背景更淡的 diff，表示已被应用」）。
 *
 * `chapterText` 是画这一份 diff 的**底**：正文那一族是「把新文换回旧文」的那一份（等于撤回
 * 之后的样子），`paint.span` 指的是旧文在它里面的位置——`changePreview` 照旧拿底拼出整章，
 * 拼出来的正好是现在的正文，红删绿增画的就是这一条自己改掉的那一截。别的族是 `null`。
 */
export type LiveApplied = { target: LiveTarget; chapterText: string | null };

/**
 * 一条提议在 live 面板那一行上摆什么（作者 2026-09-23 P4）：哪一类（图标跟着提议类型走）、卡上那个标题。面板报落点 / 结论时一起报上去，
 * 和 `LiveApplied` 一样是面板交给会话的东西，所以放在这一层。
 */
export type LiveFace = {
  kind: string;
  title: string;
  /** 类名（卡抬头那一半，`categoryNameOf`）：输入框上面那一条弹出来那一栏每一行的名字（第二期 2c，单子 order-tabs 5.2「名字、改哪里、一句说明」）。没报是不写。 */
  name?: string | null;
  /** AI 那一句理由（条目的 `rationale`）：那一栏每一行的「一句说明」。空的不写。 */
  note?: string;
};

/**
 * 已应用的那一条拿它**自己记下的前后两版**（`application`）来画，不跟当前正文重新比
 * （CONTROL 2026-09-23 B）。对不上——后来又有别的改动动过那一截——就回 `null`：宁可只在
 * 胶囊上说「已应用」，也不画一份错位的红绿。
 *
 * 核对的口径**照 `assessUndo`**（撤回判定）：正文找「前文 + 新文 + 后文」整串、全章恰好一处；
 * 节点正文、卡面描述比当前那一格是不是还等于 `after`。两处判「这一条改的东西还在不在原样」
 * 必须是一把尺，不然卡上说「撤得回」、主界面却说「对不上」。
 *
 * **结构族（改名、挪动、新添、删除、拆合）今天回 `null`**：影子那一层的画法是按「还没采纳」
 * 设计的（新添画绿影、删除罩红），采纳之后真实列表已经变了，照原样画会在真实那一行旁边
 * 再画一行、或者红影落空。它们的淡影另起一单（交活报告里记着）。
 */
export function liveAppliedTargetOf(item: ChangeItemView, work: WorkText): LiveApplied | null {
  if (item.status !== "adopted") return null;
  const application = parseApplication(item.application);
  if (application === null) return null;
  const drawn = (place: LivePlace, paint: LivePaint, chapterText: string | null): LiveApplied => ({
    target: { itemId: item.id, kind: item.kind, place, paint, drifted: false },
    chapterText,
  });
  switch (application.kind) {
    case "chapter": {
      const text = work.chapters[application.chapterId];
      if (text === undefined) return null;
      const needle = application.contextBefore + application.after + application.contextAfter;
      let start: number;
      if (needle === "") {
        if (text !== "") return null;
        start = 0;
      } else {
        const first = text.indexOf(needle);
        if (first < 0 || text.indexOf(needle, first + 1) >= 0) return null;
        start = first + application.contextBefore.length;
      }
      const base =
        text.slice(0, start) + application.before + text.slice(start + application.after.length);
      return drawn(
        write(application.chapterId, null),
        {
          of: "manuscript",
          span: {
            chapterId: application.chapterId,
            start,
            end: start + application.before.length,
          },
          text: application.after,
          current: application.before,
          proposed: application.after,
        },
        base,
      );
    }
    case "node": {
      if (work.nodeBodies[application.nodeId] !== application.after) return null;
      const node = work.planNode(application.nodeId);
      if (node === undefined) return null;
      return drawn(
        { page: "plan", planPane: "tree", lineId: node.lineId, nodeId: application.nodeId },
        {
          of: "value",
          subject: application.nodeId,
          before: application.before,
          after: application.after,
        },
        null,
      );
    }
    case "card": {
      const now = work.cardTextAt(application.cardKind, application.cardId, application.at);
      if (now !== application.after) return null;
      return drawn(
        settingCard(application.cardKind, application.cardId, application.at),
        {
          of: "value",
          subject: application.cardId,
          before: application.before ?? "",
          after: application.after,
        },
        null,
      );
    }
    default:
      return null;
  }
}

/**
 * 已处理的卡 ↗「查看历史修改」（作者 10-29：「已经放弃的卡片也应该能显示当时的diff」「点击↗ 的时候应该跳转到当时的diff」）里**整格字换一份**
 * 那几种记录（节点正文、卡面描述、章纲、卷纲）：照记录画当时的前 → 后，**不问那一格现在是不是还等于 `after`**——后来又改过也照当时的画（`liveAppliedTargetOf`
 * 那一问是「淡影对不对得上现在」，这里要的是「当时」）。那个节点 / 那张卡 / 那一章 / 那一卷整个没了是 `null`（↗ 不画）。别的记录不在这里：正文那一族另有落点
 * 那一套（`liveThen.ts`），结构那几族画不出当时的样子。
 */
export function liveRecordedValueOf(item: ChangeItemView, work: WorkText): LiveTarget | null {
  if (item.status !== "adopted") return null;
  const application = parseApplication(item.application);
  if (application === null) return null;
  const drawn = (place: LivePlace, subject: string, before: string, after: string): LiveTarget => ({
    itemId: item.id,
    kind: item.kind,
    place,
    paint: { of: "value", subject, before, after },
    drifted: false,
  });
  switch (application.kind) {
    case "node": {
      const node = work.planNode(application.nodeId);
      if (node === undefined) return null;
      return drawn(
        { page: "plan", planPane: "tree", lineId: node.lineId, nodeId: application.nodeId },
        application.nodeId,
        application.before,
        application.after,
      );
    }
    case "card":
      if (work.cardExistence(application.cardKind, application.cardId) === undefined) return null;
      return drawn(
        settingCard(application.cardKind, application.cardId, application.at),
        application.cardId,
        application.before ?? "",
        application.after,
      );
    // 章纲、卷纲（提议卡 fe-newkinds）：同一种「整格字换一份」，落点同待处理那一条（大纲那一格、开那一篇）。
    case "chapterOutline":
      if (work.chapter(application.chapterId) === undefined) return null;
      return drawn(
        { page: "plan", planPane: "volumes", outline: { scope: "chapter", id: application.chapterId } },
        application.chapterId,
        application.before,
        application.after,
      );
    case "volumeOutline":
      if (work.volume(application.volumeId) === undefined) return null;
      return drawn(
        { page: "plan", planPane: "volumes", outline: { scope: "volume", id: application.volumeId } },
        application.volumeId,
        application.before,
        application.after,
      );
    default:
      return null;
  }
}

/* ==========================================================================
 * 落点：一个 `apply.to` 一支
 * ========================================================================== */

/** 创作页那一支，写一次省得下面重复。 */
function write(chapterId: string | null, beatId: string | null): LivePlace {
  return { page: "write", chapterId, beatId };
}

function timeline(timeNodeId: string | null): LivePlace {
  return { page: "plan", planPane: "timeline", timeNodeId };
}

function settingCard(kind: "concept" | "relation", id: string, at?: string | null): LivePlace {
  return {
    page: "world",
    worldPane: "setting",
    settingView: kind,
    conceptId: kind === "concept" ? id : null,
    relationId: kind === "relation" ? id : null,
    ...(at === undefined ? {} : { worldTimeId: at }),
  };
}

/**
 * 跳到哪。
 *
 * 回 `null` = 从属关系查不到（见 `WHY.nowhere`）。这几处查的都是**这条记录现在挂在
 * 哪儿**，走的是判定层同一份 `work`，不是第二次解析 payload。
 */
function placeOf(apply: ChangeApply, work: WorkText): LivePlace | null {
  switch (apply.to) {
    /* ---- 正文（`text.replace` / `text.insert` 共用） ---- */
    case "chapter":
      return write(apply.chapterId, null);

    /* ---- 故事计划节点 ---- */
    case "node": {
      const node = work.planNode(apply.nodeId);
      if (node === undefined) return null;
      return { page: "plan", planPane: "tree", lineId: node.lineId, nodeId: apply.nodeId };
    }
    case "planNodeAdd":
      /*
        新节点还不在书里，绿影画在 `paint.to` 那个位置。**选中的是提议里铸好的那个 id**（作者 10-15：「故事线的节点详情仍然不会显示这个
        新增节点的内容」）：右边节点详情认出它书里没有、屏幕上正画着它，就照提议画一份绿的（`OutlineWorkbench` 的 `liveNodeAddOf`），
        大纲那一行绿影标成选中；采纳之后书里就是这个 id，详情接着画真节点。同设定卡分类新增那一支（`cardCategoryId`）。~~`nodeId: null`，
        只落到那根脉络上~~——详情那一栏就停在作者原来选的那一个（或者「点大纲里的一个节点」），新节点写了什么作者看不到。
      */
      return { page: "plan", planPane: "tree", lineId: apply.lineId, nodeId: apply.id };
    case "planNodeRemove":
    // 挪动落在它**原来**那条线上、选中它（原位那一行挂着「将挪到哪」的小签）；跨线时目标那条线由大纲的镜头临时一起摆出来（`cameraOf`）。
    case "planNodeMove":
    // 改标题 / 时间（作者 10-07）：选中那个节点——大纲那一行和详情里那两格都在屏幕上。
    case "planNodeFields": {
      const node = work.planNode(apply.id);
      if (node === undefined) return null;
      return { page: "plan", planPane: "tree", lineId: node.lineId, nodeId: apply.id };
    }
    /*
     * 对应正文那三类（作者 10-05）：落到故事计划页那棵树、选中那个节点——详情里「对应正文」那一块就在屏幕上，改动画在它
     * 平时显示的地方（live-fields 那一单定的规矩）。
     */
    case "planNodeRefAdd":
    case "planNodeRefUpdate":
    case "planNodeRefRemove": {
      const node = work.planNode(apply.nodeId);
      if (node === undefined) return null;
      return { page: "plan", planPane: "tree", lineId: node.lineId, nodeId: apply.nodeId };
    }

    /* ---- 时间轴 ---- */
    case "timePointAdd":
      // 新时刻还不在书里（`id` 可能已经铸好了也一样）。
      return timeline(null);
    case "timePointEdit":
    case "timePointMove":
    case "timePointRemove":
      return timeline(apply.id);

    /* ---- 卡面（世界观页·设定卡） ---- */
    case "card":
      return settingCard(apply.cardKind, apply.id, apply.at);
    case "cardExistence":
      // 在场区间是一整条线，不是某一刻；不动作者停的那一刻。
      // `card.existence` 在时间轴的卡片分组里也有一份影子，但自动跳只跳这一处（prd）。
      return settingCard(apply.cardKind, apply.id);
    case "cardFields":
      // 分类、值是整张卡的（不分时刻），不动作者停的那一刻；带着模板正文的那一条写的是「最初那一份」——停到初始（`null`），描述那一块
      // 画的就是那一份（同 `card` 那一支跟着 `at` 走）。
      return settingCard(apply.cardKind, apply.id, apply.patch.description === undefined ? undefined : null);
    case "cardFieldValues":
      /*
        改字段值（C2）**跟着 `at` 走**，同 `card` 那一支：停到提议说的那一刻（`null` = 最初那一份），卡片上那几格画的正是那一刻的值——
        停在作者原来那一刻的话，那一刻的值可能接着用的是更晚写的另一行，画出来的「旧」不是这一笔要顶掉的那一个。
      */
      return settingCard(apply.cardKind, apply.id, apply.at);

    case "cardAdd":
      /*
        新卡还不在书里，落到设定卡那一栏、**不动作者当前选中的那张卡**——同
        `materialAdd` / `chapterAdd` 那两支。选中一个还不存在的 id 只会让那一页空掉；
        浅影画在 `paint.to` 那个位置上（`{in: "concepts"}`）。

        `settingCard` 收的 id 不可空，所以这一支自己摆，不走它。
      */
      return {
        page: "world",
        worldPane: "setting",
        settingView: "concept",
        conceptId: null,
        relationId: null,
      };

    /* ---- 关系卡（同一页、同一种卡） ---- */
    case "relationAdd":
      // 关系还不在书里，落到 a 端那张概念卡——新建关系的入口就长在它的关系那一段上。
      return settingCard("concept", apply.aId);
    case "relationRemove":
      return settingCard("relation", apply.id);
    // 删概念卡（E 单）：落到那张卡、选中它——世界观卡片那一列那一行罩红（同 `relation.remove`），连带的关系卡那几行跟着标（`paint.cascade`）。
    case "conceptRemove":
      return settingCard("concept", apply.id);

    /* ---- 参考资料 ---- */
    case "materialEdit":
      return { page: "world", worldPane: "material", materialId: apply.materialId };
    case "materialAdd":
      return { page: "world", worldPane: "material", materialId: null };
    // 挪 / 删（H 单）：落到那一份（删之前它还在书里）。
    case "materialMove":
    case "materialRemove":
      return { page: "world", worldPane: "material", materialId: apply.materialId };
    // 改节拍的一格（H 单）：落到那一章、选中那一拍（同节拍那几类）。
    case "beatFields":
      return beatPlace(apply.beatId, work);
    // 时间轴分组（H 单）：新建不动当前选中（还不在书里）；解散选中那个分组。
    case "timeFolderAdd":
      return timeline(null);
    case "timeFolderDissolve":
      return timeline(apply.folderId);

    /* ---- 写作守则（设置框一栏）。改一格、删（F 单）落同一栏，那一条那一行原地画 ---- */
    case "writingRuleAdd":
    case "writingRuleEdit":
    case "writingRuleRemove":
      return { page: "settings", category: "rules" };
    // 书名（F 单）：顶栏那一格，不换页。
    case "workTitle":
      return { page: "title" };

    /*
      ---- 笔记（G 单）：浮窗目录侧栏的笔记那一组，摊开到它在的那一层（挪的摊开到要挪去的那一层：原处那一行的红影它自己在的那一层
      照旧摊着就看得见，见 `FloatSidebar`）。改正文的另在标签页里打开那张笔记 ----
    */
    case "noteAdd":
      return { page: "notes", noteId: null, folderId: apply.folderId };
    case "noteEdit": {
      const note = work.note?.(apply.noteId);
      if (note === undefined) return null;
      return { page: "notes", noteId: apply.noteId, folderId: note.folderId };
    }
    case "noteMove":
      return { page: "notes", noteId: null, folderId: apply.folderId };
    case "noteRemove": {
      const note = work.note?.(apply.noteId);
      if (note === undefined) return null;
      return { page: "notes", noteId: null, folderId: note.folderId };
    }
    case "noteFolderAdd":
      return { page: "notes", noteId: null, folderId: apply.parentId };
    case "noteFolderMove":
      return { page: "notes", noteId: null, folderId: apply.parentId };
    case "noteFolderRename":
    case "noteFolderRemove": {
      const folder = work.noteFolder?.(apply.folderId);
      if (folder === undefined) return null;
      return { page: "notes", noteId: null, folderId: folder.parentId };
    }

    /* ---- 章（创作页章树；大纲页那一份影子不作为自动跳落点） ---- */
    case "chapterRename":
      return write(apply.chapterId, null);
    case "chapterAdd":
      // 新章还不在书里，不动当前选中。
      return write(null, null);
    case "chapterMove":
      return write(apply.chapterId, null);
    case "chapterRemove":
      return write(apply.id, null);
    case "chapterSplit":
      return write(apply.chapterId, null);
    case "chapterMerge":
      return write(apply.keepChapterId, null);

    /* ---- 节拍（章树节拍行 + 正文色带），同样落创作页 ---- */
    case "beatAdd":
      return write(apply.chapterId, null);
    case "beatMove":
      return write(apply.chapterId, apply.beatId);
    case "beatRange":
      return beatPlace(apply.beatId, work);
    case "beatRemove":
      return beatPlace(apply.id, work);
    case "beatSplit":
      return beatPlace(apply.beatId, work);
    case "beatMerge":
      return beatPlace(apply.keepBeatId, work);

    /* ---- 章纲 / 卷纲：大纲页，默认开那一篇的单编（提议卡 fe-newkinds） ---- */
    case "chapterOutline":
      return { page: "plan", planPane: "volumes", outline: { scope: "chapter", id: apply.chapterId } };
    case "volumeOutline":
      return { page: "plan", planPane: "volumes", outline: { scope: "volume", id: apply.volumeId } };

    /* ---- 卷：大纲页的快速道，停在总览 ---- */
    case "volumeAdd":
    case "volumeRename":
    case "volumeMove":
    case "volumeRemove":
      return { page: "plan", planPane: "volumes", outline: null };

    /* ---- 故事线：故事计划页的线那一栏 ---- */
    case "storyLineAdd":
      // 新线还不在书里，不动作者当前选中的那条线；绿影画在 `paint.to` 那个位置上。
      return { page: "plan", planPane: "tree", lineId: null, nodeId: null };
    case "storyLineRename":
    case "storyLineMove":
    case "storyLineRemove":
    // 改故事线的作用描述 / 节点模板（C2 B 步）：跳到那条线，线的抬头上说清改了什么（`outline/LineSettingsLive.tsx`）。
    case "storyLineSettings":
      return { page: "plan", planPane: "tree", lineId: apply.id, nodeId: null };

    /*
     * ---- 设定卡的分类（D）：世界观左栏「分类」那一段，中间打开那个分类 ----
     * 新建那一条也打开它（提议里铸好的 id）：它还不在书里，中间那一块照提议画一份绿的（`LivePlace` 的 `cardCategoryId` 那一段）。
     */
    case "cardCategoryAdd":
    case "cardCategoryRename":
    case "cardCategoryMove":
    case "cardCategoryRemove":
    case "cardCategorySettings":
      return categoryPlace(apply.id);
  }
}

/** 分类那一段那一支，写一次省得上面重复。 */
function categoryPlace(categoryId: string): LivePlace {
  return {
    page: "world",
    worldPane: "setting",
    settingView: "category",
    conceptId: null,
    relationId: null,
    cardCategoryId: categoryId,
  };
}

/** 节拍那几类的落点：章 id 只有去书里查，`apply` 上没有。 */
function beatPlace(beatId: string, work: WorkText): LivePlace | null {
  const beat = work.beat(beatId);
  if (beat === undefined) return null;
  return write(beat.chapterId, beatId);
}

/* ==========================================================================
 * 打字会不会让它作废（作者 11-01）
 * ========================================================================== */

/**
 * 预览时在它动到的那一章正文里打字，卡上的「应用」就没了的那几类（作者 11-01 三选一里的第 1 个：「只锁打字会让提议作废的那几类」；
 * 单子 order-fe-preview-lock 第 3 条那张表）：
 *
 * - 拆章 / 合章：判定比的是整份 `ChapterStructure`，里面有整章正文（`manuscriptStructure.ts` 的 `CHAPTER_ROW_KEYS`）——敲一个字就
 *   `drifted`，连「覆盖应用」都不给（`changeList.ts` 的 `structureVerdict`）。
 * - 拆节拍 / 合节拍：比的是那一章的 `BeatStructure`，里面是这一章每一拍的范围，而范围跟着打字挪（`session.tsx` 的 `setDraftText`）。同上。
 * - 改节拍范围：那一拍自己的范围跟着打字挪、提议里那两个数不挪，在那一拍前面 / 里面打字就「已经变过 · 范围」，只剩「覆盖应用」，按下去
 *   写的是对着打字之前的正文算的两个数（`assessBeatRange`）。
 * - 新添带范围的节拍：同一个毛病，提议里那两个数不跟着挪。挪过来的相邻那一拍压上去就「原文已变」（`assessBeatAdd`）；没压上更糟：「应用」
 *   还在，落下去的那一段已经不是提议那一段字。没定范围的不看正文，不锁。
 *
 * 别的类判定不读正文、也不读节拍范围（改章名 / 挪章 / 删章、挪节拍 / 删节拍 / 改节拍那一格、对应正文那三类的两端记的是章和节拍，不是字的
 * 位置……），打字动不了它们，不锁：作者同一句话的后半句，「改章名、挪章、删章预览时照样能写」。
 */
function voidedByTyping(apply: ChangeApply): boolean {
  switch (apply.to) {
    case "chapterSplit":
    case "chapterMerge":
    case "beatSplit":
    case "beatMerge":
    case "beatRange":
      return true;
    case "beatAdd":
      return apply.rangeStart !== null;
    default:
      return false;
  }
}

/** 它动到哪几章的正文：落在创作页的那一章（节拍那几类是那一拍所在那一章，`beatPlace`）；合章是参与的那几章，任一章上打字都作废。 */
function chaptersTouched(apply: ChangeApply, place: LivePlace): readonly string[] {
  if (apply.to === "chapterMerge") return apply.chapterIds;
  return place.page === "write" && place.chapterId !== null ? [place.chapterId] : [];
}

function typingVoidsOf(apply: ChangeApply, place: LivePlace): { typingVoids?: readonly string[]; outlineVoids?: readonly string[] } {
  if (!voidedByTyping(apply)) return {};
  const chapters = chaptersTouched(apply, place);
  return apply.to === "chapterSplit" || apply.to === "chapterMerge" ? { typingVoids: chapters, outlineVoids: chapters } : { typingVoids: chapters };
}

/* ==========================================================================
 * 位置：原位置 / 新位置
 * ========================================================================== */

type Slots = { from: LiveSlot | null; to: LiveSlot | null };

const NOWHERE: Slots = { from: null, to: null };

/**
 * 增删挪各自的原位置 / 新位置。
 *
 * **新位置从 `apply` 来，原位置去 `work` 里查**：提议说的是「挪到哪儿」，「本来在哪儿」
 * 只有书里现在那一份知道。原地改动两头都是 `null`。
 *
 * 回 `null` = 查不到从属关系（同 `placeOf`）。
 */
function slotsOf(apply: ChangeApply, work: WorkText): Slots | null {
  switch (apply.to) {
    /* ---- 原地改动：没挪窝 ---- */
    case "chapter":
    case "node":
    case "card":
    case "cardExistence":
    case "cardFields":
    case "cardFieldValues":
    case "timePointEdit":
    case "chapterRename":
    case "materialEdit":
    case "beatRange":
    case "planNodeFields":
      return NOWHERE;

    /* ---- 章 ---- */
    case "chapterAdd":
      return { from: null, to: { in: "chapters", volumeId: apply.volumeId, afterId: apply.afterId } };
    case "chapterRemove": {
      const now = work.chapter(apply.id);
      if (now === undefined) return null;
      return { from: { in: "chapters", volumeId: now.volumeId, afterId: now.afterId }, to: null };
    }
    case "chapterMove": {
      const now = work.chapter(apply.chapterId);
      if (now === undefined) return null;
      return {
        from: { in: "chapters", volumeId: now.volumeId, afterId: now.afterId },
        to: { in: "chapters", volumeId: apply.volumeId, afterId: apply.afterId },
      };
    }

    /* ---- 节拍 ---- */
    case "beatAdd":
      /*
        绿影摆在**采纳之后它在列表上的位置**（`beatAddShownAfter`，和卡上「排在谁后面」那一格同一个函数）。~~照提议里的
        `afterId`~~：章下节拍按正文位置显示（作者 09-27），有范围的新拍采纳完出现在正文起点那一处，模型给的 `afterId` 和它对不上时，
        预览摆在一处、采纳后出现在另一处（调度员 09-27 定：前端按正文起点摆）。
      */
      return {
        from: null,
        to: {
          in: "beats",
          chapterId: apply.chapterId,
          afterId: beatAddShownAfter(work, apply.chapterId, apply.afterId, apply.rangeStart, apply.rangeEnd),
        },
      };
    case "beatRemove": {
      const now = work.beat(apply.id);
      if (now === undefined) return null;
      return { from: { in: "beats", chapterId: now.chapterId, afterId: now.afterId }, to: null };
    }
    case "beatMove": {
      const now = work.beat(apply.beatId);
      if (now === undefined) return null;
      return {
        from: { in: "beats", chapterId: now.chapterId, afterId: now.afterId },
        to: { in: "beats", chapterId: apply.chapterId, afterId: apply.afterId },
      };
    }

    /* ---- 时间轴 ---- */
    case "timePointAdd":
      return { from: null, to: { in: "timePoints", parentId: apply.parentId, afterId: apply.afterId } };
    case "timePointRemove": {
      const now = work.timePoint(apply.id);
      if (now === undefined) return null;
      return { from: { in: "timePoints", parentId: now.parentId, afterId: now.afterId }, to: null };
    }
    case "timePointMove": {
      const now = work.timePoint(apply.id);
      if (now === undefined) return null;
      return {
        from: { in: "timePoints", parentId: now.parentId, afterId: now.afterId },
        to: { in: "timePoints", parentId: apply.parentId, afterId: apply.afterId },
      };
    }

    /* ---- 计划节点 ---- */
    case "planNodeAdd":
      return {
        from: null,
        to: { in: "planNodes", lineId: apply.lineId, parentId: apply.parentId, afterId: apply.afterId },
      };
    case "planNodeRemove": {
      const now = work.planNode(apply.id);
      if (now === undefined) return null;
      return {
        from: { in: "planNodes", lineId: now.lineId, parentId: now.parentId, afterId: now.afterId },
        to: null,
      };
    }
    case "planNodeMove": {
      const now = work.planNode(apply.id);
      if (now === undefined) return null;
      /*
        新位置照 `apply` 那三格（作者 10-07：跨层、跨线都行；老提议那一种判定层已经把它现在的线和上级填进来了）。~~脉络和上级仍是它
        现在那两个~~——那样绿影永远画在原来那一层，缩进、跨线的提议在屏幕上全长成「同一层里换了个位置」。
      */
      return {
        from: { in: "planNodes", lineId: now.lineId, parentId: now.parentId, afterId: now.afterId },
        to: { in: "planNodes", lineId: apply.lineId, parentId: apply.parentId, afterId: apply.afterId },
      };
    }

    /* ---- 参考资料 ---- */
    case "materialAdd":
      return { from: null, to: { in: "materials", afterId: apply.afterId } };
    // 挪 / 删（H 单）：原位置去书里查（同卷那两类）。
    case "materialMove": {
      const now = work.material(apply.materialId);
      if (now === undefined) return null;
      return { from: { in: "materials", afterId: now.afterId }, to: { in: "materials", afterId: apply.afterId } };
    }
    case "materialRemove": {
      const now = work.material(apply.materialId);
      if (now === undefined) return null;
      return { from: { in: "materials", afterId: now.afterId }, to: null };
    }
    // 改节拍的一格（H 单）：原地改，没挪窝。
    case "beatFields":
      return NOWHERE;
    /* ---- 时间轴分组（H 单）：新建只有新位置；解散只有原位置（那一行罩红，行尾说「解散」，见 `LivePaint` 的 `dissolve`） ---- */
    case "timeFolderAdd":
      return { from: null, to: { in: "timePoints", parentId: apply.parentId, afterId: apply.afterId } };
    case "timeFolderDissolve": {
      const now = work.timePoint(apply.folderId);
      if (now === undefined) return null;
      return { from: { in: "timePoints", parentId: now.parentId, afterId: now.afterId }, to: null };
    }

    /* ---- 设定卡 ---- */
    case "cardAdd":
      /*
        新建只有 `to`，同上面几条「新添」。给的是**这张卡自己那几格排序键**，不是一个
        槽号——这一族没有存下来的顺序，它排在哪儿由作者当下选的那一档排序说了算，理由
        写在 `LiveSlot` 的 `concepts` 那一支抬头。

        `existsFrom` 取的是 `apply` 上那一格（**时刻 id**），不是判定层翻好的标题：
        按登场时间排要拿它去 `pointRank`，翻成标题就排不动了。
      */
      return {
        from: null,
        to: {
          in: "concepts",
          cardType: apply.cardType,
          title: apply.title,
          existsFrom: apply.existsFrom,
        },
      };

    /* ---- 关系 ---- */
    case "relationAdd":
      return { from: null, to: { in: "relations", aId: apply.aId, bId: apply.bId } };
    case "relationRemove": {
      const now = work.relation(apply.id);
      if (now === undefined) return null;
      return { from: { in: "relations", aId: now.aId, bId: now.bId }, to: null };
    }
    /*
      删概念卡（E 单）：只有原位置，罩红那一行（同 `relation.remove`）。概念卡那一列没有存下来的顺序，`from` 给的是这张卡那几格排序键（同
      `cardAdd` 的 `to`）——罩红认的是行 id（`subject`），这几格只为让这一格是一个真的「它在哪」。
    */
    case "conceptRemove": {
      const now = work.concept(apply.id);
      if (now === undefined) return null;
      return {
        from: {
          in: "concepts",
          cardType: now.type,
          title: now.title,
          existsFrom: work.cardExistence("concept", apply.id)?.existsFrom ?? null,
        },
        to: null,
      };
    }

    /* ---- 守则：只追加，没有落点 ---- */
    case "writingRuleAdd":
      return { from: null, to: { in: "writingRules" } };
    // 改一格（F 单）：原地改，没挪窝；删：那一行罩红（这一组没有「排在谁后面」，同新增那一支）。
    case "writingRuleEdit":
      return NOWHERE;
    case "writingRuleRemove":
      return { from: { in: "writingRules" }, to: null };
    // 书名（F 单）：顶栏一格，不在哪个列表上。
    case "workTitle":
      return NOWHERE;

    /* ---- 笔记（G 单）：位置就是在哪个文件夹里，原位置去书里查。改正文走 `value` 那一支（`paintOf`），到不了这里 ---- */
    case "noteEdit":
    case "noteFolderRename":
      return NOWHERE;
    case "noteAdd":
      return { from: null, to: { in: "notes", folderId: apply.folderId } };
    case "noteMove": {
      const now = work.note?.(apply.noteId);
      if (now === undefined) return null;
      return { from: { in: "notes", folderId: now.folderId }, to: { in: "notes", folderId: apply.folderId } };
    }
    case "noteRemove": {
      const now = work.note?.(apply.noteId);
      if (now === undefined) return null;
      return { from: { in: "notes", folderId: now.folderId }, to: null };
    }
    case "noteFolderAdd":
      return { from: null, to: { in: "noteFolders", parentId: apply.parentId } };
    case "noteFolderMove": {
      const now = work.noteFolder?.(apply.folderId);
      if (now === undefined) return null;
      return { from: { in: "noteFolders", parentId: now.parentId }, to: { in: "noteFolders", parentId: apply.parentId } };
    }
    case "noteFolderRemove": {
      const now = work.noteFolder?.(apply.folderId);
      if (now === undefined) return null;
      return { from: { in: "noteFolders", parentId: now.parentId }, to: null };
    }

    /* ---- 拆 / 合：位置说不清，整份前后结构由 `paintOf` 那一支给 ---- */
    case "chapterSplit":
    case "beatSplit":
    case "chapterMerge":
    case "beatMerge":
      return NOWHERE;

    /* ---- 故事线、卷（提议卡 fe-newkinds）：全书各一组，原位置去书里查 ---- */
    case "chapterOutline":
    case "volumeOutline":
    case "storyLineRename":
    case "storyLineSettings":
    case "volumeRename":
      return NOWHERE;
    case "storyLineAdd":
      return { from: null, to: { in: "storyLines", afterId: apply.afterId } };
    case "storyLineMove": {
      const now = work.storyLine(apply.id);
      if (now === undefined) return null;
      return { from: { in: "storyLines", afterId: now.afterId }, to: { in: "storyLines", afterId: apply.afterId } };
    }
    case "storyLineRemove": {
      const now = work.storyLine(apply.id);
      if (now === undefined) return null;
      return { from: { in: "storyLines", afterId: now.afterId }, to: null };
    }
    case "volumeAdd":
      return { from: null, to: { in: "volumes", afterId: apply.afterId } };
    case "volumeMove": {
      const now = work.volume(apply.volumeId);
      if (now === undefined) return null;
      return { from: { in: "volumes", afterId: now.afterId }, to: { in: "volumes", afterId: apply.afterId } };
    }
    case "volumeRemove": {
      const now = work.volume(apply.volumeId);
      if (now === undefined) return null;
      return { from: { in: "volumes", afterId: now.afterId }, to: null };
    }

    /* ---- 设定卡的分类（D）：同一类那一组，原位置去书里查（同故事线） ---- */
    case "cardCategoryRename":
    case "cardCategorySettings":
      return NOWHERE;
    case "cardCategoryAdd":
      return { from: null, to: { in: "cardCategories", kind: apply.cardKind, afterId: apply.afterId } };
    case "cardCategoryMove": {
      const now = categorySlot(apply.id, work);
      if (now === null) return null;
      return { from: now, to: { ...now, afterId: apply.afterId } };
    }
    case "cardCategoryRemove": {
      const now = categorySlot(apply.id, work);
      if (now === null) return null;
      return { from: now, to: null };
    }

    /* ---- 对应正文：改是原地改；加排在这个节点最后；删的那一段原位置去书里查 ---- */
    case "planNodeRefUpdate":
      return NOWHERE;
    case "planNodeRefAdd": {
      const node = work.planNode(apply.nodeId);
      if (node === undefined) return null;
      const refs = [...node.textRefs].sort((a, b) => a.position - b.position);
      return { from: null, to: { in: "textRefs", nodeId: apply.nodeId, afterId: refs.at(-1)?.id ?? null } };
    }
    case "planNodeRefRemove": {
      const node = work.planNode(apply.nodeId);
      if (node === undefined) return null;
      const refs = [...node.textRefs].sort((a, b) => a.position - b.position);
      const at = refs.findIndex((ref) => ref.id === apply.refId);
      if (at < 0) return null;
      return { from: { in: "textRefs", nodeId: apply.nodeId, afterId: at > 0 ? refs[at - 1].id : null }, to: null };
    }
  }
}

/**
 * 一个分类现在在哪：哪一类、排在哪个分类后面（同一类那一组按清单的先后）。查不到回 `null`。「排在谁后面」的算术只有 `changeList.ts` 的
 * `categoryGroup` 那一份先后，这里只是取它前面那一个。
 */
function categorySlot(categoryId: string, work: WorkText): Extract<LiveSlot, { in: "cardCategories" }> | null {
  const category = (work.cardCategories ?? []).find((one) => one.id === categoryId);
  if (category === undefined) return null;
  const order = categoryGroup(work.cardCategories, category.kind).map((one) => one.id);
  const at = order.indexOf(categoryId);
  return { in: "cardCategories", kind: category.kind, afterId: at > 0 ? order[at - 1] : null };
}

/* ==========================================================================
 * 画什么
 * ========================================================================== */

/**
 * 画什么。
 *
 * 分岔看的是判定层给的 `detail.of`（三族），位置那一格再按 `apply.to` 补
 * ——两件正交的事分成两次分岔，比一个 28 支的大开关读得懂。
 */
function paintOf(
  apply: ChangeApply,
  detail: ChangeDetail,
  placement: ReturnType<typeof textPlacement>,
  work: WorkText,
): LivePaint | null {
  if (detail.of === "structure") {
    return {
      of: "structure",
      subject: subjectOf(apply),
      unit: detail.unit,
      before: detail.before,
      after: detail.after,
      refsMoved: detail.refsMoved,
      ...splitAt(apply, work),
      ...(detail.merged === undefined ? {} : { merged: detail.merged }),
    };
  }

  if (detail.of === "text") {
    // 正文那两类：`placement` 一定是 `found`——判定层放行的前提就是它命中了一处。
    if (placement !== null) {
      if (placement.at !== "found") return null;
      return {
        of: "manuscript",
        span: { chapterId: placement.chapterId, start: placement.start, end: placement.end },
        text: placement.text,
        current: detail.current,
        proposed: detail.proposed,
      };
    }
    // 节点正文、卡面描述：一整格字的前后，不在正文里。分类的描述 / 正文模板（D）另带是哪一格（`cell`）。
    return { of: "value", subject: subjectOf(apply), before: detail.current, after: detail.proposed, ...cellOf(apply) };
  }

  const slots = slotsOf(apply, work);
  if (slots === null) return null;
  return {
    of: "fields",
    subject: subjectOf(apply),
    ...withoutText(apply, detail.before, detail.after),
    from: slots.from,
    to: slots.to,
    ...band(apply, work),
    ...pinned(apply, work),
    ...nodeValuesOf(apply, work),
    ...lineOf(apply),
    ...(apply.to === "timeFolderDissolve" ? { dissolve: true as const } : {}),
    ...cardCellsOf(apply, work),
    ...cascadeOf(apply, work),
  };
}

/**
 * 改设定卡几格（`card.fields`，E 单）那一份存原样的前后（见 `LivePaint` 的 `card`）。`after` 是 `apply.patch` 里那一格（判定层放行的那一份，
 * 原样），`before` 是书里这张卡现在那一格——「原来是什么」去书里查，同 `nodeValuesOf`。卡查不到（判定层放行的前提就是它在）就不带。
 */
function cardCellsOf(apply: ChangeApply, work: WorkText): { card?: LiveCardCells } {
  if (apply.to !== "cardFields") return {};
  const { aliases, aId, bId, directed } = apply.patch;
  if (aliases === undefined && aId === undefined && directed === undefined) return {};
  const relation = apply.cardKind === "relation" ? work.relation(apply.id) : undefined;
  const concept = apply.cardKind === "concept" ? work.concept(apply.id) : undefined;
  if (relation === undefined && concept === undefined) return {};
  const cells: LiveCardCells = {};
  if (aliases !== undefined) cells.aliases = { before: [...((relation ?? concept)?.aliases ?? [])], after: [...aliases] };
  if (relation !== undefined && aId !== undefined && bId !== undefined) {
    cells.ends = { before: { aId: relation.aId, bId: relation.bId }, after: { aId, bId } };
  }
  if (relation !== undefined && directed !== undefined) cells.directed = { before: relation.directed, after: directed };
  return { card: cells };
}

/**
 * 删概念卡（E 单）连带删掉的那几张关系卡（见 `LivePaint` 的 `cascade`）：书里现在两端有它的那几张。连内容删一个文件夹（`timePointRemove`，
 * EXP-BATCH4 P1）连带删掉的是里面的时间点和下级文件夹（`WorkText.timeDelete`，同卡上点名的那几个）：时间轴上那几行跟着罩红「要删掉」。
 * ~~只标文件夹那一行~~：文件夹展开着，里面那几行照常画，作者看见的是「删一个空壳」。别的类、一个都没有就不带。
 */
function cascadeOf(apply: ChangeApply, work: WorkText): { cascade?: readonly string[] } {
  if (apply.to === "timePointRemove") {
    const impact = work.timeDelete?.(apply.id);
    const inside = impact === undefined ? [] : [...impact.points, ...impact.folders].map((one) => one.id);
    return inside.length === 0 ? {} : { cascade: inside };
  }
  if (apply.to !== "conceptRemove") return {};
  const ties = work.conceptRelations?.(apply.id) ?? [];
  return ties.length === 0 ? {} : { cascade: [...ties] };
}

/**
 * 计划节点字段值那一份存 id 的前后（见 `LivePaint` 的 `nodeValues`）。`after` 就是 `apply` 上那一格（判定层放行的那一份，原样），`before` 是
 * 节点现在整份的值（同判定那一层拿来比的那一份，`PlanNodeNow.fieldValues`）——小标签只在 `after` 有的那几格上画前后，别的格照常画。
 */
function nodeValuesOf(apply: ChangeApply, work: WorkText): { nodeValues?: { before: Record<string, FieldValue>; after: Record<string, FieldValue> } } {
  if (apply.to === "planNodeFields" && apply.patch.values !== undefined) {
    return { nodeValues: { before: { ...(work.planNode(apply.id)?.fieldValues ?? {}) }, after: { ...apply.patch.values } } };
  }
  if (apply.to === "planNodeAdd" && apply.values !== undefined) return { nodeValues: { before: {}, after: { ...apply.values } } };
  return {};
}

/** 改分类的描述 / 正文模板（D）那一整块字是哪一格（见 `LivePaint` 的 `value` 那一支的 `cell`）。别的类不带。 */
function cellOf(apply: ChangeApply): { cell?: "description" | "template" } {
  if (apply.to !== "cardCategorySettings") return {};
  if (apply.description !== undefined) return { cell: "description" };
  return apply.template !== undefined ? { cell: "template" } : {};
}

/** 新添那条故事线带的作用描述、节点模板（见 `LivePaint` 的 `line`）。老提议两格都没有就不带。 */
function lineOf(apply: ChangeApply): { line?: { description: string; fields: readonly FieldDef[] } } {
  if (apply.to !== "storyLineAdd" || (apply.description === undefined && apply.fields === undefined)) return {};
  return { line: { description: apply.description ?? "", fields: apply.fields ?? [] } };
}

/**
 * 改设定卡几格（`card.fields`）那一条带着的模板正文：**不当成一格字段画**（那是一整块正文，一行「描述：……→……」读不出改了哪几段），
 * 拿出来另成 `text`，按正文的对比规矩画在描述那一块（`liveValueOf`）；字段那几行只剩分类 / 值。别的类原样。
 */
function withoutText(
  apply: ChangeApply,
  before: Fields,
  after: Fields,
): { before: Fields; after: Fields; text?: { before: string; after: string } } {
  if (apply.to !== "cardFields" || after.description === undefined) return { before, after };
  const { description: was, ...restBefore } = before;
  const { description: will, ...restAfter } = after;
  return { before: restBefore, after: restAfter, text: { before: was?.value ?? "", after: will.value ?? "" } };
}

/** 挪一拍有范围的节拍：列表上看不出挪动（见 `LivePaint` 的 `pinned`）。判据只有 `beatMoveShows` 一份。 */
function pinned(apply: ChangeApply, work: WorkText): { pinned?: true } {
  if (apply.to !== "beatMove") return {};
  const beat = work.beat(apply.beatId);
  return beat !== undefined && !beatMoveShows(beat) ? { pinned: true } : {};
}

/** 这一条改的是哪一条记录。删除那几类画红影要按它找行，新添那几类是还没出生的那个 id。 */
function subjectOf(apply: ChangeApply): string {
  switch (apply.to) {
    case "chapter":
      return apply.chapterId;
    // 对应正文那三类：改的是那一段（加的那一段是提议铸好的那个 id）。
    case "planNodeRefAdd":
    case "planNodeRefUpdate":
    case "planNodeRefRemove":
      return apply.refId;
    case "node":
      return apply.nodeId;
    case "card":
    case "cardExistence":
    case "cardFields":
    // 改字段值（C2）：落在那张卡上，卡片 / 浮窗 / 列表行按卡 id 认这一层（`liveFieldsOf`），那几格按 `field:<字段 id>` 认。
    case "cardFieldValues":
    case "planNodeFields":
      return apply.id;
    case "timePointAdd":
      // 提议里没铸 id 的那一支（`ChangeApply.timePointAdd` 那一段说了它可空）：
      // 空串是「还没有 id」，不编一个。
      return apply.id ?? "";
    case "timePointEdit":
    case "timePointMove":
    case "timePointRemove":
    case "planNodeAdd":
    case "planNodeRemove":
    case "planNodeMove":
    case "relationAdd":
    case "relationRemove":
    case "conceptRemove":
    case "chapterRemove":
    case "beatRemove":
      return apply.id;
    case "chapterRename":
    case "chapterAdd":
    case "chapterMove":
    case "chapterSplit":
      return apply.chapterId;
    case "chapterMerge":
      return apply.keepChapterId;
    case "materialEdit":
    case "materialAdd":
    case "materialMove":
    case "materialRemove":
      return apply.materialId;
    case "beatFields":
      return apply.beatId;
    case "timeFolderAdd":
    case "timeFolderDissolve":
      return apply.folderId;
    case "cardAdd":
      // 后端提议那一刻就铸好的那个 id（`propose_card` 的 `add` 支），不是 `card` /
      // `cardExistence` 那两支的 `apply.id`——这一支的字段名是 `cardId`。
      return apply.cardId;
    case "writingRuleAdd":
    case "writingRuleEdit":
    case "writingRuleRemove":
      return apply.ruleId;
    case "workTitle":
      return WORK_TITLE_SUBJECT;
    case "beatAdd":
    case "beatRange":
    case "beatMove":
    case "beatSplit":
      return apply.beatId;
    case "beatMerge":
      return apply.keepBeatId;
    case "chapterOutline":
      return apply.chapterId;
    case "storyLineAdd":
    case "storyLineRename":
    case "storyLineMove":
    case "storyLineRemove":
    case "storyLineSettings":
    // 设定卡的分类（D）：那个分类（新建那一条是提议里铸好的那个 id）。
    case "cardCategoryAdd":
    case "cardCategoryRename":
    case "cardCategoryMove":
    case "cardCategoryRemove":
    case "cardCategorySettings":
      return apply.id;
    case "volumeOutline":
    case "volumeAdd":
    case "volumeRename":
    case "volumeMove":
    case "volumeRemove":
      return apply.volumeId;
    case "noteAdd":
    case "noteEdit":
    case "noteMove":
    case "noteRemove":
      return apply.noteId;
    case "noteFolderAdd":
    case "noteFolderRename":
    case "noteFolderMove":
    case "noteFolderRemove":
      return apply.folderId;
  }
}

/** 拆那两类：正文里的切点。合并没有切点。 */
function splitAt(apply: ChangeApply, work: WorkText): { splitAt?: LiveSpan } {
  if (apply.to === "chapterSplit") {
    return { splitAt: { chapterId: apply.chapterId, start: apply.offset, end: apply.offset } };
  }
  if (apply.to === "beatSplit") {
    const beat = work.beat(apply.beatId);
    if (beat === undefined) return {};
    return { splitAt: { chapterId: beat.chapterId, start: apply.offset, end: apply.offset } };
  }
  return {};
}

/** 节拍那两类带的正文色带范围。两头同为 `null` 是「还没定范围」，是真值。 */
function band(apply: ChangeApply, work: WorkText): { band?: { from: LiveSpan | null; to: LiveSpan | null } } {
  if (apply.to === "beatAdd") {
    return { band: { from: null, to: span(apply.chapterId, apply.rangeStart, apply.rangeEnd) } };
  }
  if (apply.to === "beatRange") {
    const beat = work.beat(apply.beatId);
    if (beat === undefined) return {};
    return {
      band: {
        from: span(beat.chapterId, beat.rangeStart, beat.rangeEnd),
        to: span(beat.chapterId, apply.rangeStart, apply.rangeEnd),
      },
    };
  }
  return {};
}

function span(chapterId: string, start: number | null, end: number | null): LiveSpan | null {
  if (start === null || end === null) return null;
  return { chapterId, start, end };
}
