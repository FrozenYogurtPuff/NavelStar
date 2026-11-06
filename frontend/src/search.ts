import type { SearchHitKind, WriteFailure } from "./api/writes";
import { nodeById, timeNodeById } from "./model";
import type { Session } from "./session";
import type { Work } from "./types";

/**
 * 全书搜索这一格说的话，和「点一条去哪里」这件事的判断。**一条 React 都不含**
 * （同 `manuscriptExport.ts`、`packages/transfer.ts`、`history/versions.ts`）。
 *
 * ## 这一格最要紧的一条规矩：顺序是后端的
 *
 * `GET /search` 回来的 `hits` 已经排好了——域序（章 → 卷 → 计划节点 → 设定 →
 * 关系 → 资料）、每一域内的字段序、卡的多份快照按故事时间序。**前端不许重排。**
 *
 * 这不是洁癖。那个顺序是后端一处写死的知识（`backend/search.py` 的 `SEARCH_FIELDS`
 * 加上 `point_ranks`），前端再排一次就有了第二个顺序，而两者哪一个是「对的」没有
 * 任何测试问得出来——作者只会看见同一次搜索在两个版本里给出两份排名，并以为其中
 * 一份是相关度。所以这个文件里**没有一个 `sort`**，界面那一层照着 `hits` 的下标
 * 画。要分组展示是可以的，但也用不着：后端给的次序本身就是按域分好组的。
 *
 * 同一条规矩的另一头：`excerpt` 里的 `…` 是后端截出来的标记（`_excerpt` 前后各
 * 留 30 字），原样显示。前端再截一次，作者看见的省略号就有两个来源，而短的那一个
 * 会把后端本来给足了的上下文吃掉。
 *
 * ## ~~这一格里有两段，它们不是同一件事~~
 *
 * ~~`GET /search` 按词找、`GET /search/semantic` 按意思找，两段各排各的、各用各的角标~~——作者 10-26 定删掉嵌入模型（第 2f 步，
 * `docs/调研-分层索引替换上下文检索-20261025.md` 第八节），按意思找那一段连同那条接口删了。现在只有按词找这一段。
 */

/**
 * `truncated` 为真时必须出现的那一句。
 *
 * **不许静默截断。** 后端只回前 `limit` 条，剩下的连数都没数（`len(hits) > limit`
 * 是个布尔，不是差值），所以这里也说不出「还有几条」——能说的只有「没全列」。作者
 * 看不见这一句，就会把眼前这一屏当成全部，然后据此断定某个词全书只出现过这些次。
 */
export const SEARCH_TRUNCATED_NOTICE = "还有更多，没全列——把词写得更长一些能少一些。";

/**
 * 还没搜的时候那一格里写什么。
 *
 * **空词不是「没找到」。** 后端对空 `q` 回的是空 `hits` 且不报错，和「搜了一个词、
 * 全书没有」在数据上一模一样，只有回包里那个 `query` 分得开。混成一句「没找到」，
 * 作者刚打开搜索框、一个字还没敲，就被告知找不到——那是句假话。
 */
export const SEARCH_IDLE_HINT =
  "正文、卷纲与章纲、计划节点、设定、关系、参考资料，一起找。";

/** 搜了、真没有。这一句只有在词非空的时候才说得出口。 */
export function searchNothingFoundMessage(query: string): string {
  return `没有找到「${query}」。`;
}

/**
 * 点了一条，却没能把作者送到任何地方时说的那一句。
 *
 * 这条路走得到：搜索问的是后端手上那个包，而屏幕上这一份是前端的 `planWork`。作者
 * 刚删掉一个计划节点、那一笔还压在写入链里（或者干脆失败了）的那几百毫秒里，后端
 * 仍然会把它搜出来。**这时候面板不关**——关掉再让作者对着一个没有任何变化的页面
 * 猜刚才那一下算不算数，比多说一句话糟得多。
 */
export const SEARCH_STRANDED_NOTICE =
  "这一条在眼前这份作品里已经找不到了（可能刚刚删掉），点不过去。";

/**
 * 一次搜索没能回来时说的那一句。
 *
 * **不复用 `manuscriptExport.ts` 的那一份。** 那条路回的是纯文本，不经过
 * `checked()`，`invalid_response` 在它那里根本产生不出来；这条路回的是 JSON，形状
 * 对不上就是 `invalid_response`，而且那一支必须说话——一个 200 但读不懂的回包，静
 * 悄悄显示成「没找到」，作者会以为全书里真的没有这个词。两份措辞里有一支只在一边
 * 到得了，合成一份就得留一个到不了的分支，下一个人会以为它是活的。
 */
export function searchFailureMessage(failure: WriteFailure): string {
  return `没能搜：${reasonOf(failure)}。`;
}

/**
 * 一次失败的「为什么」。句末那个句号归上面那一句管，这里只说原因。
 *
 * 分成两半（同 `manuscriptExport.ts`）是因为句号只能有一个来源：拼在各支里，早晚
 * 有一支忘了写。
 */
function reasonOf(failure: WriteFailure): string {
  switch (failure.kind) {
    case "unreachable":
      return "连不上本机服务（后端没起来？）";
    // 后端自己那几句中文已经说清楚是哪个包出了什么事，原样交出去。
    case "package_not_found":
    case "unsupported_schema":
    case "invalid_response":
      return said(failure.detail);
    default: {
      const status = /^http_(\d+)$/.exec(failure.kind)?.[1];
      if (status === undefined) return `服务返回了错误：${said(failure.detail)}`;
      return `服务返回了 ${status}：${said(failure.detail)}`;
    }
  }
}

/**
 * 后端那句话原样用，只把句末那个「。」摘掉。
 *
 * 两种 `detail` 的标点不一致：后端 `{error, detail}` 里那句不带句号（「这个作品包
 * 已经不在原来的位置」），而 `checked()` 自己造的那句带（「全书搜索的响应形状不
 * 对。」）。不摘，后一种就会写成「……形状不对。。」。
 */
function said(detail: string): string {
  return detail.replace(/。$/, "");
}

// ~~按意思找的那一段（`SEMANTIC_HEADING` / `SEMANTIC_DEBOUNCE_MS` / `SEMANTIC_TRUNCATED_NOTICE` / `SEMANTIC_SILENT_NOTICE` /
// `semanticScoreLabel` / `semanticFailureMessage`）~~：第 2f 步删了（作者 10-26 定删掉嵌入模型）。

/**
 * 一条命中里画得出来、点得过去的那几格：`kind`、`id`、`title`、`field`、`timePointId`、`path`、`excerpt`。
 *
 * ~~关键词命中和语义命中共有的那几格~~：按意思找那一段第 2f 步删了，现在只有关键词命中用它；类型照旧单列，下面那几件事（这一行读出来是什么、
 * 它在列表里的身份、点下去去哪里）只认这几格。
 */
export type ShownHit = {
  kind: SearchHitKind;
  id: string;
  title: string;
  field: string;
  timePointId: string | null;
  path: string;
  excerpt: string;
  /**
   * `field` 是 `fieldValue`（字段值）时是哪一格字段、它叫什么（EXP-BATCH4 单 21 · B4，be 5374f8a）：`fieldId` 是模板里那一格的 id（改名不变），
   * `fieldName` 是搜的那一刻模板里的名字。别的命中不带这两格。
   */
  fieldId?: string | null;
  fieldName?: string | null;
};

/** 六种命中在作者眼里各叫什么。 */
const KIND_LABELS: Record<SearchHitKind, string> = {
  chapter: "章",
  volume: "卷",
  planNode: "计划节点",
  concept: "设定",
  relation: "关系",
  material: "参考资料",
};

export function hitKindLabel(kind: SearchHitKind): string {
  return KIND_LABELS[kind];
}

/**
 * 命中落在这一条的哪一段字上。
 *
 * 键名是后端 `SEARCH_FIELDS` 里那些英文字段名。**认不出来就照抄那个英文名**，不
 * 编、也不含糊成「其他」：后端哪天多搜一个字段，作者至少看得见它叫什么，而不是看
 * 见六行长得一模一样的结果。
 *
 * 卡的 `snapshot` 这一支只写「说明」，是因为它旁边一定跟着「在「某一刻」」——那半
 * 句由 `hitActionLabel` 拼，两处都写「某一刻」就成了重复的话。
 */
const FIELD_LABELS: Record<SearchHitKind, Record<string, string>> = {
  chapter: { title: "章名", text: "正文", outline: "章纲" },
  volume: { title: "卷名", outline: "卷纲" },
  planNode: { title: "节点名", body: "正文" },
  // 「别名」同设定卡编辑区那几格（`TensedEditor` 的「别名 N」），「关系的值」同关系那一格（`RelationValueInline`）。字段值（`fieldValue`）不在这张表里：
  // 叫那一格字段自己的名字（`hitFieldLabel`）。EXP-BATCH4 单 21 · B4。
  concept: { title: "卡名", description: "说明", snapshot: "说明", aliases: "别名" },
  relation: { description: "说明", snapshot: "说明", aliases: "别名", value: "关系的值" },
  material: { title: "参考资料名", useWhen: "什么时候用", body: "正文" },
};

/** 字段值那一条没带字段名时（后端说总会带；带不了就不编一个）叫什么。 */
const UNNAMED_FIELD = "字段";

/**
 * 命中落在哪一格上，作者眼里叫什么。字段值（`fieldValue`，卡的分类字段、计划节点的模板字段）叫那一格字段的名字（`hit.fieldName`，「境界」）——
 * ~~原样画成英文 `fieldValue`~~（EXP-BATCH4 单 21 · B4）。
 */
export function hitFieldLabel(hit: Pick<ShownHit, "kind" | "field" | "fieldName">): string {
  if (hit.field === "fieldValue") return hit.fieldName ?? UNNAMED_FIELD;
  return FIELD_LABELS[hit.kind][hit.field] ?? hit.field;
}

/** 「初始」那一份：同世界观页时刻那一栏、选时刻那一格的叫法。 */
export const INITIAL_MOMENT = "初始";

/**
 * 卡上的字段值最初那一份（`timePointId` 是 `null`）：随时间变的那一格在「初始」那一份上的值，不是「此刻的值」。画出来写「初始」，点过去世界观页
 * 停在「初始」（`jumpToHit` 拨 `setWorldTimeId(null)`）。计划节点的字段值不随时间，照旧不写（EXP-BATCH4 单 21 · B4）。
 */
function isInitialCardValue(hit: ShownHit): boolean {
  return hit.field === "fieldValue" && hit.timePointId === null && (hit.kind === "concept" || hit.kind === "relation");
}

/**
 * 命中所在的那一刻叫什么名字，`null` = 这一条不属于某一刻。
 *
 * 时刻的标题只能从 `planWork` 里查——后端的 hit 上只有 `timePointId`。查不到就当
 * 没有名字（那一刻可能刚被删掉），别把 id 摆到作者眼前。
 */
export function hitMomentTitle(work: Work, hit: ShownHit): string | null {
  if (isInitialCardValue(hit)) return INITIAL_MOMENT;
  if (hit.timePointId === null) return null;
  return timeNodeById(work, hit.timePointId)?.title ?? null;
}

/**
 * 这一行按钮读出来是什么。
 *
 * 同一条卡的多份快照会连着出现（后端按故事时间序排），只靠「设定「沈砚」的说明」
 * 分不开，所以「在「某一刻」」这半句在这里是承重的，不是修饰。
 */
export function hitActionLabel(work: Work, hit: ShownHit): string {
  const moment = hitMomentTitle(work, hit);
  const when = isInitialCardValue(hit)
    ? `在「${INITIAL_MOMENT}」那一份`
    : hit.timePointId === null
      ? ""
      : moment === null
        ? "在某一刻"
        : `在「${moment}」那一刻`;
  return `打开${hitKindLabel(hit.kind)}「${hit.title}」${when}的${hitFieldLabel(hit)}`;
}

/**
 * 一条命中在列表里的身份。
 *
 * 光有 `id` 不够：同一章的章名、正文、章纲是三条，同一张卡的多份快照也是好几条，
 * 它们的 `id` 完全一样。同一张卡同一刻两格字段值都中也是两条，`field` 都是 `fieldValue`，要带上是哪一格（`fieldId`，EXP-BATCH4 单 21 · B4）。
 */
export function hitKey(hit: ShownHit): string {
  return `${hit.kind}:${hit.id}:${hit.field}:${hit.fieldId ?? ""}:${hit.timePointId ?? ""}`;
}

/**
 * `jumpToHit` 用得到的那几条路。
 *
 * 收窄成 `Pick<Session, …>` 而不是收整个 `Session`，是为了让「这一格到底动了
 * session 上的哪几样东西」在签名里就写着——顺带，测试里那个记录用的替身不必假造
 * 八十个成员，也不必 `as unknown as Session` 把类型检查关掉。
 */
export type SearchRoads = Pick<
  Session,
  | "planWork"
  | "openWritingAt"
  | "openOutlineAt"
  | "setSurface"
  | "setPlanPane"
  | "setLineId"
  | "setPlanFocus"
  | "setNodeId"
  | "setWorldPane"
  | "setSettingView"
  | "setConceptId"
  | "setRelationId"
  | "setMaterialId"
  | "setWorldTimeId"
>;

/** 这一条指的东西，在眼前这份作品里还在不在。 */
function holds(work: Work, hit: ShownHit): boolean {
  switch (hit.kind) {
    case "chapter":
      return work.chapters.some((chapter) => chapter.id === hit.id);
    case "volume":
      return work.volumes.some((volume) => volume.id === hit.id);
    case "planNode":
      return nodeById(work, hit.id) !== undefined;
    case "concept":
      return work.concepts.some((concept) => concept.id === hit.id);
    case "relation":
      return work.relations.some((relation) => relation.id === hit.id);
    case "material":
      return work.materials.some((material) => material.id === hit.id);
  }
}

/**
 * 点一条，把作者送过去。返回值是**这一下有没有真的送出去**。
 *
 * 六种 kind 各有落点：
 *
 * | kind | 去哪里 |
 * | --- | --- |
 * | `chapter` | 创作页，那一章的正文（`openWritingAt`）；**命中的是章纲**就去故事计划「卷与章」那一章的章纲（`openOutlineAt`） |
 * | `volume` | 故事计划的「卷与章」那一格，滚到那一卷（`openOutlineAt`） |
 * | `planNode` | 故事计划的节点树，选中那个节点 |
 * | `concept` / `relation` | 世界观页的设定，那张卡 |
 * | `material` | 世界观页的资料，那一份 |
 *
 * **`setWorldTimeId(hit.timePointId)` 不是顺手加的。** 命中落在某一份快照上时，那
 * 段字只在那一刻的版本里；不拨过去，作者点开卡看见的是此刻那一版，上面根本没有他
 * 刚搜到的那句话。命中不在快照上时 `timePointId` 是 `null`：拨成 `null` 是停在「初始」那一份（`session.setWorldTimeId`：`null` 是「初始」，
 * 等于此刻那一刻时才回到跟着此刻）——卡的说明、字段值最初那一份都在那里。~~拨成 `null` 就是「跟着此刻走」~~：读 `session.tsx` 的
 * `worldTimeOverride`，`undefined` 才是跟着此刻，`null` 是「初始」（EXP-BATCH4 单 21 · B4 核的）。
 *
 * 卡与计划节点这两条路的次序照 `VariantAWrite` 里 `jumpToCard` / `jumpToPlan` ——
 * 那两处是同一件事的既有写法，第二种写法就是第二套要各自维护的规矩。
 *
 * `false` 那一路见 `SEARCH_STRANDED_NOTICE`：后端搜的是它手上那个包，前端画的是
 * `planWork`，两者能差开一小会儿。
 */
export function jumpToHit(session: SearchRoads, hit: ShownHit): boolean {
  const work = session.planWork;
  if (!holds(work, hit)) return false;
  switch (hit.kind) {
    case "chapter":
      /*
        命中的是章纲，就落到章纲：大纲页「卷与章」那一格里这一章的章纲框——和创作页那颗「去故事计划改…的章纲」（`OutlineJump`）
        同一条路。~~章纲也进正文~~：作者搜到的那句话在章纲里，正文里根本没有（fe 浮窗卡片化设计里顺带查出来的，作者 09-29
        同意修）。章名、正文照旧进正文。
      */
      if (hit.field === "outline") {
        session.openOutlineAt({ scope: "chapter", id: hit.id });
        return true;
      }
      // 落到章，不落到节拍：命中给的是章里某一段字的位置，不是某一个节拍的区间。
      session.openWritingAt({ chapterId: hit.id, beatId: null });
      return true;
    case "volume":
      session.openOutlineAt({ scope: "volume", id: hit.id });
      return true;
    case "planNode": {
      const node = nodeById(work, hit.id);
      // `holds` 刚查过，这里查不到不可能——但 `lineId` 和 `parentId` 只有节点自己
      // 知道，为了拿它们还是要查一次。
      if (node === undefined) return false;
      session.setSurface("plan");
      session.setPlanPane("tree");
      session.setLineId(node.lineId);
      session.setPlanFocus(node.parentId);
      session.setNodeId(node.id);
      return true;
    }
    case "concept":
      session.setSurface("world");
      session.setWorldPane("setting");
      session.setSettingView("concept");
      session.setConceptId(hit.id);
      session.setWorldTimeId(hit.timePointId);
      return true;
    case "relation":
      session.setSurface("world");
      session.setWorldPane("setting");
      session.setSettingView("relation");
      session.setRelationId(hit.id);
      session.setWorldTimeId(hit.timePointId);
      return true;
    case "material":
      session.setSurface("world");
      session.setWorldPane("material");
      session.setMaterialId(hit.id);
      return true;
  }
}
