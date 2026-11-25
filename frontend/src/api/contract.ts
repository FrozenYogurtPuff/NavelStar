import type {
  Beat,
  Chapter,
  Material,
  Note,
  NoteFolder,
  PlanNode,
  StoryLine,
  TextRef,
  TimeNode,
  Work,
} from "../types";
import type { components, operations } from "./schema";
import type {
  BeatCreateBody,
  BeatOrderBody,
  BeatMergeBody,
  BeatPatchBody,
  BeatSplitBody,
  ChapterCreateBody,
  ChapterLocationBody,
  ChapterMergeBody,
  ChapterSplitBody,
  VolumeCreateBody,
  VolumeOrderBody,
  VolumePatchBody,
  ChapterPatchBody,
  ChapterTextBody,
  ManuscriptDraft,
  ManuscriptExtracted,
  SkippedVolume,
  MaterialCreateBody,
  MaterialPatch,
  NoteCreateBody,
  NoteFolderCreateBody,
  NoteFolderDeletion,
  NoteFolderLocationBody,
  NoteFolderPatch,
  NoteLocationBody,
  NotePatch,
  PlanNodeCreateBody,
  PlanNodeOrderBody,
  PlanNodePatchBody,
  StoryLineCreateBody,
  StoryLineOrderBody,
  StoryLinePatchBody,
  TextRefCreateBody,
  TextRefPatchBody,
  TimeNodeCreateBody,
  TimeNodeLocationBody,
  TimeNodePatchBody,
  WorkPatchBody,
} from "./writes";

/**
 * The consistency layer between the two halves of the contract (parent design
 * 3.5): the generated transport DTO in `schema.ts`, and the hand-written
 * domain model in `types.ts`. Types only — nothing here reaches the bundle.
 */

/** The transport shape of `GET /work`, read out of the generated schema. */
export type WorkDto =
  operations["get_work_work_get"]["responses"][200]["content"]["application/json"];

type Assert<T extends true> = T;

/** True only when `T` has no members left. Wrapped so a naked `never` cannot
 * distribute the conditional away and answer `never` instead of `true`. */
type Empty<T> = [T] extends [never] ? true : false;

/** Mutual assignability. A one-way `extends` between key sets says only that
 * nothing unknown appeared; it stays true when a key the client still needs
 * silently disappears, which is exactly one of the drifts this file exists to
 * catch. Every key-set check below is therefore mutual. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** The keys of `T` a caller cannot omit. */
type RequiredKeys<T> = {
  [K in keyof T]-?: Record<never, never> extends Pick<T, K> ? never : K;
}[keyof T];

/**
 * What design 3.5 asks for: the domain model must fit the shape the server
 * sends, and `npm run typecheck` goes red the day they part company.
 */
// ~~夹具阶段比 spec 补过的那一份（`WorkDtoPerCardCategorySpec`）~~：be 合进来、`schema.ts` 重新生成了，照旧比生成的那一份。
type _WorkFitsTheTransportShape = Assert<Work extends WorkDto ? true : false>;

/**
 * The same guarantee for the write half (design 5.1), and the reason it needs
 * saying separately: `writes.ts` reads every request body out of `schema.ts`,
 * but a `Body<O>` alias on its own **cannot fail**. Rename a field on a backend
 * model and the alias renames with it; a wrapper that forwards its argument
 * goes on compiling, and so does every caller that does not exist yet. The
 * check has to be pinned to something that did not move — the domain model —
 * or the acceptance criterion「后端改一个字段就当场红」is decoration.
 *
 * Each body is pinned twice, because one pin alone leaves a hole:
 *
 *  - **The key set, spelled out and exact.** The literal list is the point: it
 *    is the one thing that does not move when the schema does. A one-way
 *    `keyof Body extends keyof Domain` would pass a *deleted* field — the set
 *    only got smaller — and a field the client still has to send would go
 *    missing with nothing to say so.
 *  - **The values, against the domain model.** That is what notices a field
 *    which kept its name and changed its type.
 *
 * Patch bodies get a third: **no key may be required.** `Patch<>` in
 * `writes.ts` is homomorphic, so a field the server starts demanding arrives
 * here required, and every partial update in the app would begin failing with
 * a 422. The assertion turns that into a compile error instead.
 *
 * Adding a key is red too, and deliberately: a new writable field is a decision
 * about whether this client should be writing it, not a detail to absorb.
 */

// --- 创建 / 正文：键集合逐字写死，值靠领域对象钉住 ---------------------------

type _ChapterCreateBodyKeys = Assert<
  Same<keyof ChapterCreateBody, "id" | "volumeId" | "position" | "title" | "text" | "outline">
>;
/**
 * 建卷（2026-09-12「+ 新增卷」，be `cbedb52` 的 `POST /volumes`）。三格全是必填，照
 * 建章那条的样子钉两道：键集合，和「今天哪几格必须发」。后端哪天给 `position` 一个缺省
 * 值、或者多要一格，红在这里，不是红在某次建卷的 422 上。
 */
type _VolumeCreateBodyKeys = Assert<Same<keyof VolumeCreateBody, "id" | "position" | "title">>;
type _VolumeCreateBodyRequired = Assert<
  Same<RequiredKeys<VolumeCreateBody>, "id" | "position" | "title">
>;
/**
 * 键集合还不够，因为 **`keyof` 把可选键也算进来**：后端把 `position` 从必填放宽成
 * `int | None = None`，上面那条一个字都不变，而 `Chapter extends ChapterCreateBody`
 * 也照样成立——放宽只会让 `extends` 更容易过。**两条一起对这种漂移是瞎的**，这不是
 * 推演，是构造出来的变异实测（返修 r1 的 F1，三个数据点连原始输出在
 * `research/mutation-red-green.md` 的「3.4 返修 r1」）。
 *
 * 补的是这份文件对 patch body 早就在用的那一格——`RequiredKeys<>`，下面
 * `_MaterialPatchIsAllOptional` 那一组用的同一个工具——只是问的问题反过来：patch 那边
 * 问「有没有哪一格变成必填」，建章这边问「今天哪几格必须发」。两个方向都盯得住：
 * 必填变可选红，可选变必填也红。
 *
 * `volumeId` 不在这个集合里是**今天的事实**，不是漏写：后端 `ChapterCreate.volumeId`
 * 带默认 `None`，卷外章发的是显式的 `null`。它哪天变成必填，这条就该红。
 *
 * **其余 create body 这一格还是空的**：material / beat / story-line / plan-node /
 * time-node / text-ref 都只有 `Same<keyof …>`，同一个变异对它们同样看不见。这轮不扫是
 * 范围问题（S5 只收建章这一条，diff 要收紧），不是它们不需要——一条一条补要各自定出
 * 今天正确的必填集合、各自造一次变异才算数。**延后，不是不做。**
 */
type _ChapterCreateBodyRequired = Assert<
  Same<RequiredKeys<ChapterCreateBody>, "id" | "position" | "title">
>;
/**
 * 存正文（BEATUNDO，be TEXTRANGES，合同 `contracts/text-with-ranges.json`）：多一格可选的 `beatRanges`（这一章全部节拍按新正文的范围，同一个事务写）。
 * 键集合和必填集合都钉：`text` 必填、`beatRanges` 可选——后端哪天把 `beatRanges` 变成必填（老前端、只改正文的那一路就全 422），红在这里。
 * （be 55e8f16 也补了这两条，同一处；合并时留这一份。）
 */
type _ChapterTextBodyKeys = Assert<Same<keyof ChapterTextBody, "text" | "beatRanges" | "base">>;
type _ChapterTextBodyRequired = Assert<Same<RequiredKeys<ChapterTextBody>, "text">>;
type _MaterialCreateBodyKeys = Assert<
  Same<keyof MaterialCreateBody, "id" | "position" | "title" | "useWhen" | "body">
>;
/**
 * 建笔记（2026-09-29，N1）：只有 id 和正文——没有标题（正文第一行就是）、没有位置（按最后修改时间排）、时间由后端记。键集合和
 * 必填集合都钉：后端 `NoteCreate.body` 有缺省值 `""`，生成器照样把它写成必填，**今天的事实是两格都得发**。
 * 笔记文件夹那一单（同日）多了一格 `folderId`：可以直接建在某个文件夹里；它是 `str | None = None`，真可选，不给就是最外层。
 * G 单（10-15）又多两格真可选的 `createdAt` / `updatedAt`：只有撤回 AI 提议的「删笔记」时带（原样放回去，列表按最后修改时间排）；必填集合不变。
 */
type _NoteCreateBodyKeys = Assert<Same<keyof NoteCreateBody, "id" | "body" | "folderId" | "createdAt" | "updatedAt">>;
type _NoteCreateBodyRequired = Assert<Same<RequiredKeys<NoteCreateBody>, "id" | "body">>;
type _NoteFitsItsCreateBody = Assert<Note extends NoteCreateBody ? true : false>;
/**
 * 笔记文件夹（2026-09-29）：建的时候 id、名字必发，放在哪个文件夹底下可选（不给 = 最外层）；没有位置（同一层按名字排）。
 * 挪（笔记、文件夹）各走各的 `…/location`，那一格**必填**：`null` 是「挪回最外层」，不给是 422——和「不给 = 不动」分开（同
 * `ChapterLocation`）。
 */
type _NoteFolderCreateBodyKeys = Assert<Same<keyof NoteFolderCreateBody, "id" | "title" | "parentId">>;
type _NoteFolderCreateBodyRequired = Assert<Same<RequiredKeys<NoteFolderCreateBody>, "id" | "title">>;
type _NoteFolderFitsItsCreateBody = Assert<NoteFolder extends NoteFolderCreateBody ? true : false>;
type _NoteLocationBodyKeys = Assert<Same<keyof NoteLocationBody, "folderId">>;
type _NoteLocationBodyRequired = Assert<Same<RequiredKeys<NoteLocationBody>, "folderId">>;
type _NoteLocationTakesNull = Assert<null extends NoteLocationBody["folderId"] ? true : false>;
type _NoteFolderLocationBodyKeys = Assert<Same<keyof NoteFolderLocationBody, "parentId">>;
type _NoteFolderLocationBodyRequired = Assert<Same<RequiredKeys<NoteFolderLocationBody>, "parentId">>;
type _NoteFolderLocationTakesNull = Assert<null extends NoteFolderLocationBody["parentId"] ? true : false>;
/** 删文件夹的回包：删掉的文件夹、跟着没了的笔记、删之前那一份存档点（空文件夹没有，是 null）；带 `?tombstone=1` 删的多一格墓碑 id（单 31 第一步）。 */
type _NoteFolderDeletionKeys = Assert<
  Same<keyof NoteFolderDeletion, "revision" | "deleted" | "deletedNotes" | "beforeDeleteId" | "tombstoneId">
>;
type _BeatCreateBodyKeys = Assert<
  Same<
    keyof BeatCreateBody,
    "id" | "position" | "title" | "range" | "color" | "tailFollowing"
  >
>;
type _PlanNodeCreateBodyKeys = Assert<
  Same<
    keyof PlanNodeCreateBody,
    "id" | "lineId" | "parentId" | "position" | "title" | "body" | "timePointId" | "fieldValues"
  >
>;
/** 作用描述、节点模板（C2 B 步）：采纳「新建故事线」时提议里套好的一笔带上；作者在左栏新建是空的，照样要发（后端有默认值，这一端必填）。 */
type _StoryLineCreateBodyKeys = Assert<
  Same<keyof StoryLineCreateBody, "id" | "position" | "title" | "color" | "description" | "fields">
>;
type _WorkPatchBodyKeys = Assert<Same<keyof WorkPatchBody, "title" | "base">>;
type _TextRefCreateBodyKeys = Assert<
  Same<keyof TextRefCreateBody, "id" | "position" | "from" | "to" | "timePointId">
>;
type _TimeNodeCreateBodyKeys = Assert<
  Same<
    keyof TimeNodeCreateBody,
    "id" | "parentId" | "position" | "kind" | "title" | "description"
  >
>;


type _MaterialFitsItsCreateBody = Assert<
  Material extends MaterialCreateBody ? true : false
>;
type _BeatFitsItsCreateBody = Assert<Beat extends BeatCreateBody ? true : false>;
/**
 * 建线的 body **就是**领域里那条线的全部四个字段——两边互为子类型，不是单向的。
 * 单向只说明「没多出没见过的键」，一个还得发的字段悄悄消失时它照样成立。
 */
type _StoryLineFitsItsCreateBody = Assert<
  StoryLine extends StoryLineCreateBody ? true : false
>;
type _StoryLineCreateBodyFitsTheDomain = Assert<
  StoryLineCreateBody extends StoryLine ? true : false
>;
/** 改名改的是作品的 `title`，值的类型也得是它的。 */
type _WorkPatchBodyFitsTheDomain = Assert<
  WorkPatchBody extends Pick<Work, "title"> ? true : false
>;
type _TextRefFitsItsCreateBody = Assert<
  TextRef extends TextRefCreateBody ? true : false
>;
type _TimeNodeFitsItsCreateBody = Assert<
  TimeNode extends TimeNodeCreateBody ? true : false
>;

/**
 * Minus its nested collection, which the write contract is explicit about: a
 * new node has no 对应正文, and one that did would still build each ref through
 * `POST /plan-nodes/{id}/text-refs`. The `Omit` is the point of the assertion —
 * it says the two differ by exactly that.
 */
type _PlanNodeFitsItsCreateBody = Assert<
  Omit<PlanNode, "textRefs"> extends PlanNodeCreateBody ? true : false
>;

/**
 * And the far side must keep refusing the key. A server that started accepting
 * `textRefs` would answer 200 for refs it never stored — the silent failure the
 * contract calls out as costing more than a loud one.
 *
 * The exact key set above would already catch that. This one is kept because it
 * fails under a different mutation: widening the expected list to make that
 * assertion green again, which is the lazy way out and the one that loses the
 * rule. Here the rule is named, with its reason attached.
 */
type _PlanNodeCreateTakesNoNestedRefs = Assert<
  Empty<Extract<keyof PlanNodeCreateBody, "textRefs">>
>;

/**
 * 建一章的四个字段，值取领域里那一章的。**单向**：反过来不成立，一章还有
 * `wordCount` / `version` / `beats` / 正文这些服务端派生或另走路由的东西，建的时候
 * 一个都不发（写入模型 `extra="forbid"`，多发一个就是 422）。少了一个还得发的字段
 * 由上面那条键集合负责——两条一起才是完整的一对。
 *
 * `volumeId` 在生成类型里是可选的（后端 `ChapterCreate` 给了默认 `None`），在领域里
 * 是必有的一格；`Chapter` 那一格填 `null` 就是「卷外」，落到 body 里仍是显式的
 * `volumeId: null`，不是把键省掉。
 *
 * **这一条只管一个方向**，够不着的那一半在下面 `_ChapterCreateBodyValues`。
 */
type _ChapterFitsItsCreateBody = Assert<
  Chapter extends ChapterCreateBody ? true : false
>;

/**
 * 反方向：**body 的值也不许比领域宽**。
 *
 * 上面那条 `Chapter extends ChapterCreateBody` 挡得住**收窄**（后端把 `position` 改成
 * `str`，领域里的 `number` 塞不进去，红），**挡不住放宽**：后端把 `title` 改成
 * `str | int`，生成类型变成 `string | number`，而领域里的 `string` 照样塞得进去——
 * 单向 `extends` 只会因为放宽而**更容易**成立。键集合和必填集合那两条也一个字不变，
 * 于是三条守卫一起是绿的。这不是推演，是构造出来的变异实测（复评 r2 的 F1，原始输出在
 * `research/mutation-red-green.md` 的「3.5 返修 r2」）。
 *
 * 反向这一半这份文件早就在用——`_StoryLineCreateBodyFitsTheDomain` 是显式补的第二个
 * 方向，`_WorkPatchBodyFitsTheDomain` 干脆只写反向；建章这条当时只拿了一半。
 *
 * `Required<>` 剥的是 `volumeId?` 那个 `?` 带来的 `undefined`：领域里那一格是必有的
 * （值可以是 `null`），不剥就是今天就红的误报。**它剥不掉 `| null`**，所以后端把某一格
 * 从必填放宽成 `X | None`，这条和 `_ChapterCreateBodyRequired` 会**一起**红——放宽必填性
 * 本来就同时改了值，两行都红是预期，不是重复断言。
 *
 * ## 有两类漂移这一层根本看不见（延后，不是不做）
 *
 * `position: int` → `float`，以及给 `title` 加 `Field(max_length=1)`：这两条变异之后
 * **`schema.ts` 一个字节都没变**（shasum 与基线相同，见 3.5 的对照）。所以它们不是
 * 「这几条守卫不够」——`int`/`float` 都映射成 `number`、`maxLength` 压根不进类型，
 * **再加多少条类型断言都不可能红**。
 *
 * 能抓住它们的机制不在这一层：`api:check` 今天字节比对的是**生成出来的**
 * `schema.ts`，而这两类漂移恰好在生成那一步被抹平了。**把 OpenAPI 文档本身也提交一份、
 * 也字节比对**就能抓住——同样两条变异在那份 JSON 里是看得见的
 * （`"type": "integer"` → `"number"`，`title` 多出 `"maxLength": 1`，3.5 里有原始输出），
 * 一条类型断言都不用加。
 *
 * **这轮不做**：那会把 `api:check` 的敏感度扩到全仓每一次后端模型改动，是个有代价的
 * 决定，要单独立一次改动、单独定它自己的红绿判据。留这一段是为了下一个人不必重新
 * 构造一遍变异才知道这里为什么是空的。
 */
type _ChapterCreateBodyValues = Assert<
  Same<
    Required<ChapterCreateBody>,
    Pick<Chapter, "id" | "volumeId" | "position" | "title"> & {
      text: string | null;
      outline: string | null;
    }
  >
>;

/** The chapter body is the text and nothing else; `wordCount` is derived. */
type _ChapterTextIsJustTheText = Assert<
  Pick<Chapter, "text"> extends ChapterTextBody ? true : false
>;

// --- 补丁：可写键集合精确到字，且一个都不许是必填 ---------------------------

type _MaterialPatchKeys = Assert<
  Same<keyof MaterialPatch, "title" | "useWhen" | "body" | "base">
>;
/** 笔记整张卡能改的只有正文：时间是后端记的，不从这里写；放在哪个文件夹走 `PUT /notes/{id}/location`，也不从这里写。 */
// `updatedAt`（G 单）：只有撤回 AI 提议的「改正文」带，连最后修改时间写回去；真可选。
type _NotePatchKeys = Assert<Same<keyof NotePatch, "body" | "updatedAt" | "base">>;
/** 文件夹能改的只有名字：挪走 location。 */
type _NoteFolderPatchKeys = Assert<Same<keyof NoteFolderPatch, "title" | "base">>;
type _BeatPatchKeys = Assert<
  Same<keyof BeatPatchBody, "title" | "range" | "color" | "tailFollowing" | "base">
>;
/**
 * 章的补丁今天只有名字一格。**这一行就是「今天只能改名」这句话本身**：后端哪天往
 * `ChapterPatch` 里加一格（比方说把 `timePointId` 也放进来），红的是这里，而不是某
 * 个调用点在半年后发现自己少发了一个字段。
 */
type _ChapterPatchKeys = Assert<Same<keyof ChapterPatchBody, "title" | "base">>;
/**
 * 故事线、卷的补丁（提议卡 fe-newkinds）。线今天改得动名字和颜色两格（颜色这一端没有入口，提议只改名）；卷只有名字
 * ——后端哪天往 `VolumePatch` 里加一格卷纲，红在这里：卷纲另有 `PUT /volumes/{id}/outline` 那一条路。
 */
type _StoryLinePatchKeys = Assert<Same<keyof StoryLinePatchBody, "title" | "color" | "description" | "fields" | "dropValues" | "base">>;
type _VolumePatchKeys = Assert<Same<keyof VolumePatchBody, "title" | "base">>;
type _PlanNodePatchKeys = Assert<
  Same<keyof PlanNodePatchBody, "title" | "body" | "timePointId" | "fieldValues" | "base">
>;
type _TextRefPatchKeys = Assert<
  Same<keyof TextRefPatchBody, "from" | "to" | "timePointId" | "base">
>;
type _TimeNodePatchKeys = Assert<
  Same<keyof TimeNodePatchBody, "title" | "description" | "base">
>;

/**
 * 部分更新的定义就是每一项都可以不带（写入契约 · 通则）。一个变必填的字段会让
 * 「只改 description」这类请求当场 422，而调用点可能要到几波之后才出现——那时
 * 已经没人记得是这次漂移。
 */
type _MaterialPatchIsAllOptional = Assert<Empty<RequiredKeys<MaterialPatch>>>;
type _NotePatchIsAllOptional = Assert<Empty<RequiredKeys<NotePatch>>>;
type _NoteFolderPatchIsAllOptional = Assert<Empty<RequiredKeys<NoteFolderPatch>>>;
type _BeatPatchIsAllOptional = Assert<Empty<RequiredKeys<BeatPatchBody>>>;
type _ChapterPatchIsAllOptional = Assert<Empty<RequiredKeys<ChapterPatchBody>>>;
type _PlanNodePatchIsAllOptional = Assert<Empty<RequiredKeys<PlanNodePatchBody>>>;
type _TextRefPatchIsAllOptional = Assert<Empty<RequiredKeys<TextRefPatchBody>>>;
type _TimeNodePatchIsAllOptional = Assert<Empty<RequiredKeys<TimeNodePatchBody>>>;

/**
 * And the values each key still takes are the domain's own. `Patch<>` in
 * `writes.ts` decides nullability from the domain but keeps the wire's type
 * otherwise, so this is where a backend field that changed *type* rather than
 * name goes red — nothing else would notice until a caller exists.
 */
type _NotePatchTakesNoteValues = Assert<
  Pick<Note, keyof Omit<NotePatch, "base"> & keyof Note> extends Required<Omit<NotePatch, "base">> ? true : false
>;
type _NoteFolderPatchTakesNoteFolderValues = Assert<
  Pick<NoteFolder, keyof NoteFolderPatch & keyof NoteFolder> extends Required<Omit<NoteFolderPatch, "base">> ? true : false
>;
type _MaterialPatchTakesMaterialValues = Assert<
  Pick<Material, keyof MaterialPatch & keyof Material> extends Required<Omit<MaterialPatch, "base">>
    ? true
    : false
>;
type _BeatPatchTakesBeatValues = Assert<
  Pick<Beat, keyof BeatPatchBody & keyof Beat> extends Required<Omit<BeatPatchBody, "base">>
    ? true
    : false
>;
/**
 * 顺带钉住**标题不可为空**这件事：`Chapter.title` 是 `string`，所以
 * `Required<ChapterPatchBody>` 里的 `title` 也必须是 `string`。线上那个
 * `string | null` 要是漏了进来，`Pick<Chapter, "title">` 就装不进去，这一行红。
 */
type _ChapterPatchTakesChapterValues = Assert<
  Pick<Chapter, keyof ChapterPatchBody & keyof Chapter> extends Required<Omit<ChapterPatchBody, "base">>
    ? true
    : false
>;
type _PlanNodePatchTakesPlanNodeValues = Assert<
  Pick<PlanNode, keyof PlanNodePatchBody & keyof PlanNode> extends Required<Omit<PlanNodePatchBody, "base">>
    ? true
    : false
>;
type _TextRefPatchTakesTextRefValues = Assert<
  Pick<TextRef, keyof TextRefPatchBody & keyof TextRef> extends Required<Omit<TextRefPatchBody, "base">>
    ? true
    : false
>;
type _TimeNodePatchTakesTimeNodeValues = Assert<
  Pick<TimeNode, keyof TimeNodePatchBody & keyof TimeNode> extends Required<Omit<TimeNodePatchBody, "base">>
    ? true
    : false
>;

/**
 * The timeline's first hard rule (write contract, 时间轴): `PATCH` may not move
 * a node. Moving crosses parents, so it needs the target parent *and* that
 * parent's complete new order together — a patch that could set `parentId`
 * alone would land a reparent with no sibling order.
 *
 * Kept alongside the exact key set for the same reason as the `textRefs` one:
 * it survives someone widening the expected list, and it carries the reason.
 */
type _TimeNodePatchCannotMoveANode = Assert<
  Empty<Extract<keyof TimeNodePatchBody, "parentId" | "position">>
>;

// --- 重排与移动：整组完整顺序，不是「挪到第 N 位」 ---------------------------

type _PlanNodeOrderCarriesAWholeSiblingOrder = Assert<
  Same<PlanNodeOrderBody, { parentId: string | null; nodeIds: string[] }>
>;

type _TimeNodeLocationCarriesParentAndWholeOrder = Assert<
  Same<
    TimeNodeLocationBody,
    { parentId: string | null; orderedSiblingIds: string[] }
  >
>;

// 提议卡 S5 接上的两条：挪章带目标卷 + 那一组完整顺序，挪节拍带本章全部节拍的完整顺序。
type _ChapterLocationCarriesVolumeAndWholeOrder = Assert<
  Same<
    ChapterLocationBody,
    { volumeId: string | null; orderedSiblingIds: string[] }
  >
>;

type _BeatOrderCarriesTheWholeChapter = Assert<Same<BeatOrderBody, { beatIds: string[] }>>;
/** 全书线 / 全书卷的完整顺序：一个 id 列表，恰好这一个键（同上面节拍那一条）。 */
type _StoryLineOrderCarriesEveryLine = Assert<Same<StoryLineOrderBody, { lineIds: string[] }>>;
type _VolumeOrderCarriesEveryVolume = Assert<Same<VolumeOrderBody, { volumeIds: string[] }>>;

/*
 * 提议卡 S7 接上的两条拆分：意图三格，恰好这三个键（后端 `ChapterSplitBody` / `BeatSplitBody` 是 `StrictRequest`，多一个键
 * 就 422）。id 是提议那一刻后端铸好的那一个，偏移是 UTF-16。回包的两份结构不在这里断——它们逐键验在
 * `manuscriptStructure.ts`，那一份是运行时的，这里只管请求体。
 */
type _ChapterSplitCarriesIntentOnly = Assert<
  Same<ChapterSplitBody, { newChapterId: string; offset: number; newTitle: string }>
>;

type _BeatSplitCarriesIntentOnly = Assert<
  Same<BeatSplitBody, { newBeatId: string; offset: number; newTitle: string }>
>;

/*
 * 提议卡 S8 接上的两条合并：意图两格，恰好这两个键（后端 `ChapterMergeBody` / `BeatMergeBody` 同样是 `StrictRequest`）。
 * id 组是有序的——后端按这个先后拼正文、判相邻，采纳绑定也比「有序全等」，所以是数组不是集合。回包复用拆分那两份验型。
 */
type _ChapterMergeCarriesIdsAndKeep = Assert<Same<ChapterMergeBody, { chapterIds: string[]; keepChapterId: string }>>;

type _BeatMergeCarriesIdsAndKeep = Assert<Same<BeatMergeBody, { beatIds: string[]; keepBeatId: string }>>;

/*
 * 导入 TXT 那两条路上的 `filename`——**手写的 `ManuscriptDraft` 和生成的请求体唯一
 * 相接的那一格**（`ManuscriptDraft` 整份是手写的，理由在 `writes.ts` 它头上）。
 *
 * 钉的是「那一格还在，而且还是字符串」。后端两个 body 上它是 `str | None = None`
 * （缺了退到「未命名.txt」），所以这里比的是 `NonNullable`：前端永远送一个真名字。
 *
 * **为什么非要有这一句**：后端哪天把它改名或拿掉，`schema.ts` 重新生成之后下面两处
 * 索引当场编不过。没有它的话，改名那一天线上是 422（两个 body 都是 `StrictRequest`、
 * `extra="forbid"`，多一个键就 422），拿掉那一天更坏——请求照样 200，后端悄悄退回
 * 「未命名.txt」，作者导进去的是一章「未命名」，而屏幕上一切正常。
 */
type ManuscriptPreviewWire =
  operations["preview_manuscript_import_manuscript_preview_post"]["requestBody"]["content"]["application/json"];

type ManuscriptImportWire =
  operations["import_manuscript_route_import_manuscript_post"]["requestBody"]["content"]["application/json"];

type _DraftFilenameFitsThePreviewWire = Assert<
  Same<ManuscriptDraft["filename"], NonNullable<ManuscriptPreviewWire["filename"]>>
>;

type _DraftFilenameFitsTheImportWire = Assert<
  Same<ManuscriptDraft["filename"], NonNullable<ManuscriptImportWire["filename"]>>
>;

/*
 * Word 读成字那一条的回包（`extractManuscript`）：手写的 `ManuscriptExtracted` 和后端的 `WordExtractResponse` 逐格一样。后端哪天改了
 * 一格（比如 `format` 多一种），重新生成 `schema.ts` 之后这里当场编不过——不然前端那道验型会把新的一种判成「形状不对」。
 */
type _ExtractedIsTheWire = Assert<Same<ManuscriptExtracted, components["schemas"]["WordExtractResponse"]>>;

/*
 * 预览回包里这一次不建的卷（`skippedVolumes`，EXP-BATCH3 单 8 · T2）：手写的 `SkippedVolume` 和后端的 `SkippedVolume` 逐格一样。预览回包
 * 别的几格后端声明成不透明的 `list[dict]`、钉不住，这一格是有形状的，钉上——后端哪天给它改名或加一格，`schema.ts` 重新生成之后这里当场编不过。
 */
type _SkippedVolumeIsTheWire = Assert<Same<SkippedVolume, components["schemas"]["SkippedVolume"]>>;
