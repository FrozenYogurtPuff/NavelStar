"""Typed response models for the read-only ``GET /work`` aggregate."""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field


class ResponseModel(BaseModel):
    """Accept the storage layer's camelCase JSON while documenting that shape."""

    model_config = ConfigDict(
        alias_generator=lambda name: "".join(
            part if index == 0 else part[:1].upper() + part[1:]
            for index, part in enumerate(name.split("_"))
        ),
        populate_by_name=True,
    )


class BeatTextRange(ResponseModel):
    start: int
    end: int


class ChapterRow(ResponseModel):
    id: str
    volume_id: str | None
    position: int
    title: str
    text: str
    outline: str
    time_point_id: str | None


class BeatRow(ResponseModel):
    id: str
    chapter_id: str
    position: int
    title: str
    range_start: int | None
    range_end: int | None
    color: str
    tail_following: bool


class TextRefRow(ResponseModel):
    id: str
    node_id: str
    position: int
    from_chapter_id: str
    from_beat_id: str | None
    to_chapter_id: str
    to_beat_id: str | None
    time_point_id: str | None


class ChapterStructure(ResponseModel):
    volume_id: str | None
    siblings: list[str]
    chapters: list[ChapterRow]
    beats: list[BeatRow]
    text_refs: list[TextRefRow]


class ChapterStructureChange(ResponseModel):
    revision: int
    before: ChapterStructure
    after: ChapterStructure


class ChapterPairStructure(ResponseModel):
    """「拆分内容并入下一章」那一下的前后（作者 11-12 拆章重做，`manuscript_structure.capture_chapter_pair`）：这一章、全书顺序的下一章（可以不在
    同一卷，每章带着自己的卷和位置），两章的节拍（先这一章、再下一章，各按先后），碰到两章任一章的对应正文。没有 `siblings`：这一下不增删章、不挪章。"""

    chapters: list[ChapterRow]
    beats: list[BeatRow]
    text_refs: list[TextRefRow]


class ChapterSplitIntoNextChange(ResponseModel):
    """`POST /chapters/{id}/split-into-next` 的回包；撤销把 `before` / `after` 原样带给 `POST /chapters/structure-undo`（kind `chapterSplitIntoNext`）。"""

    revision: int
    before: ChapterPairStructure
    after: ChapterPairStructure


class NoNextChapter(ResponseModel):
    """全书最后一章「拆分内容并入下一章」：409，一笔不写。`detail` 是上屏的那一句（「已是全书最后一章，没有下一章。」）。"""

    error: Literal["no_next_chapter"]
    detail: str


class BeatStructure(ResponseModel):
    chapter_id: str
    beats: list[BeatRow]
    text_refs: list[TextRefRow]


class RestoreStructureResponse(ResponseModel):
    revision: int
    restored: ChapterStructure | BeatStructure


class ChapterStructureUndoResponse(ResponseModel):
    """`POST /chapters/structure-undo`（作者自己拆 / 合 / 并入下一章之后撤销）的回包：新的 revision、还原后的那一份结构（等于 `before`）。拆分内容
    独立成章、合并是 `ChapterStructure`，并入下一章是 `ChapterPairStructure`。~~同 AI 采纳的撤回 `RestoreStructureResponse`~~：作者 11-12 拆章重做
    加了并入下一章，那一条（AI 采纳的撤回）照旧只回章 / 节拍两种。"""

    revision: int
    restored: ChapterStructure | ChapterPairStructure


class StructureAlreadyModified(ResponseModel):
    """撤回拆 / 合时书在那之后被动过（`POST /chapters/structure-undo` 的 409，EXP-BATCH10 单 29）：一笔不写。`detail` 是原因那几句
    （「chapter structure changed」「chapter missing: …」之类，给日志看，前端不读）。"""

    error: Literal["already_modified"]
    detail: list[str]


class BeatStructureChange(ResponseModel):
    revision: int
    before: BeatStructure
    after: BeatStructure


class Beat(ResponseModel):
    id: str
    position: int
    title: str
    range: BeatTextRange | None
    color: str
    tail_following: bool


class Volume(ResponseModel):
    id: str
    position: int
    title: str
    outline: str


class Chapter(ResponseModel):
    id: str
    volume_id: str | None
    position: int
    title: str
    outline: str
    word_count: int
    version: int
    time_point_id: str | None
    # 章节状态（CHAPTERSTATE）：草稿 / 定稿 / 已发布，缺省草稿（`storage._migration_15`）。
    status: Literal["draft", "final", "published"]
    beats: list[Beat]
    text: str


class TodayWords(ResponseModel):
    """`GET /today-words`（CHAPTERSTATE 第 2 节）：今天是哪一天（这台机器的本地日历，`YYYY-MM-DD`）、今天的起点（全书正文字数，今天还没改过这本书是
    `null`）、此刻存下的全书字数。「今日 +N」= 全书字数 − 起点，前端拿自己手上那一份（含还没存下去的草稿）现减。"""

    day: str
    baseline: int | None
    total: int


class SearchHit(ResponseModel):
    """一条命中：哪一张（`kind` + `id`）、哪一格（`field`，字段值那一条另有 `fieldId` / `fieldName`）、哪一刻（`timePointId`）。"""

    kind: Literal[
        "chapter", "volume", "planNode", "concept", "relation", "material", "line", "timeNode", "writingRule", "note"
    ] = Field(description=(
        "命中的是哪一类。单子 SEARCHALL（EXP-BATCH46 第 3 条）起多四类：`line`（故事线）、`timeNode`（时间轴的时间点和文件夹）、"
        "`writingRule`（写作守则）、`note`（笔记），类名同前端卡的类名。"
    ))
    id: str
    title: str = Field(description="这一条叫什么。守则、笔记没有单独的名字，是正文第一行不空的那一行。")
    path: str = Field(description=(
        "上面几层，「 / 」隔开、最后是自己；没有上一层是空串。章是「卷 / 章」，计划节点是「线 / 上层节点… / 自己」，"
        "时间轴、笔记是所在的文件夹一层层往下再到自己。"
    ))
    field: str = Field(description=(
        "命中的那一格，每一域的取值和次序见 `backend/search.py` 的 `SEARCH_FIELDS`。单子 be-search 起多四种："
        "设定卡 / 关系卡的 `aliases`（别名，几个用「、」连成一条）、`fieldValue`（分类字段表里的一格值），关系卡的 `value`（关系的值），"
        "计划节点的 `fieldValue`（所在那条线节点模板里的一格值）。SEARCHALL 起：故事线 `title` / `description`（作用描述）、"
        "时间轴 `title` / `description`、写作守则 `text`、笔记 `body`。"
    ))
    time_point_id: str | None = Field(description=(
        "哪一刻。快照、卡的字段值在某一刻那一份是那一刻的 id；卡的字段值最初那一份、计划节点的字段值（不随时间）和别的格子是 null。"
    ))
    count: int
    excerpt: str
    match: str = Field(description=(
        "第一处中的那几个字，照那一格里的原样（名字、别名两边不看空白，中的可能是「吉冈 枫」）。前端点过去时拿它在那一格里找、滚过去、亮一下。"
    ))
    field_id: str | None = Field(default=None, description=(
        "`field` 是 `fieldValue` 时是哪一格字段（模板里的字段 id，改名不变）；别的命中不带这一格。"
    ))
    field_name: str | None = Field(default=None, description=(
        "`field` 是 `fieldValue` 时那一格字段的名字（搜的那一刻模板里的）；别的命中不带这一格。单选 / 多选按选项文字搜，`excerpt` 截的也是选项文字。"
    ))


class SearchGroup(ResponseModel):
    """`hits` 里挨着的一类（单子 FINDWRITE 第 1 节）。"""

    kind: Literal[
        "chapter", "volume", "planNode", "concept", "relation", "material", "line", "timeNode", "writingRule", "note"
    ]
    count: int = Field(description="这一类在 `hits` 里列了几条（挨着排，次序同 `groups`）。")
    more: int = Field(description="这一类还有几条没列（每一类最多列 `limit` 条）；0 是列全了。")


class SearchResults(ResponseModel):
    query: str
    truncated: bool = Field(description="有没有哪一类没列全（`groups` 里有 `more` 大于 0 的）。")
    hits: list[SearchHit] = Field(description=(
        "一类挨着一类：有名字、别名对得上的那几类在前，再是别的，两段里各按 `backend/search.py` 的 `SEARCH_FIELDS` 次序；"
        "一类里名字对得上的在前。每一类最多 `limit` 条。"
    ))
    groups: list[SearchGroup]


class TimeNode(ResponseModel):
    id: str
    parent_id: str | None
    position: int
    kind: Literal["point", "folder"]
    title: str
    description: str


class NarrativePoint(ResponseModel):
    chapter_id: str
    beat_id: str | None


class TextRef(ResponseModel):
    id: str
    position: int
    from_: Annotated[NarrativePoint, Field(alias="from")]
    to: NarrativePoint
    time_point_id: str | None


FieldValue = str | list[str] | None
"""一格字段值（C2）：任意值是字符串，单选是选项 id 或 null，多选是选项 id 的数组。"""


class FieldOption(ResponseModel):
    id: str
    label: str


class FieldDef(ResponseModel):
    """模板里的一个字段（设定卡分类、故事线共用）。值按 `id` 存，改名不动值；任意值字段 `options` 恒为空表。"""

    id: str
    name: str
    type: Literal["text", "single", "multi"]
    options: list[FieldOption]


class StoryLine(ResponseModel):
    id: str
    position: int
    title: str
    color: str
    description: str = Field(description="作用描述：这条线管什么（C2 B 步）；空串 = 没写。")
    fields: list[FieldDef] = Field(description="节点模板（C2 B 步）：线上每个计划节点按它填字段值，有先后。")


class PlanNode(ResponseModel):
    id: str
    line_id: str
    parent_id: str | None
    position: int
    title: str
    body: str
    text_refs: list[TextRef]
    time_point_id: str | None
    field_values: dict[str, FieldValue] = Field(
        description="字段值（C2 B 步）：字段 id → 值，不随时间；字段在节点所在那条线的模板里。没填的格子没有键。",
    )


class Tensed(ResponseModel):
    description: str
    snapshots: dict[str, str]
    exists_from: str | None
    exists_until: str | None
    field_values: dict[str, dict[str, FieldValue]] = Field(
        description="卡上的字段值（C2）：字段 id → {时间点 id → 值}，空串键是「最初那一份」。按某一刻读，每个字段各自取那一刻之前（含）最近的一次。",
    )


class Concept(Tensed):
    id: str
    title: str
    type: str = Field(description="分类名（卡上的小标签）；空串 = 未分类。")
    aliases: list[str] = []


class Relation(Tensed):
    id: str
    a_id: str
    b_id: str
    type: str = Field(description="分类名（卡上的小标签，如「人物关系」）；空串 = 未分类。")
    value: str = Field(description="关系线上的字（如「怀疑」）；空串 = 线上不写字。")
    directed: bool
    aliases: list[str] = []


class CardCategory(ResponseModel):
    """分类清单里的一个分类。卡上的分类存的是名字（`Concept.type` / `Relation.type`），和这里的 `name` 对得上。"""

    id: str
    kind: Literal["concept", "relation"]
    name: str
    template: str = Field(description="正文模板：新建这一类的卡、换成这一类时按规矩套进卡的正文；空串 = 没有模板。")
    position: int
    description: str = Field(description="分类描述：这一类卡记什么、怎么写（C2）；空串 = 没写。")
    fields: list[FieldDef] = Field(description="这一类卡的字段表（C2），有先后。")


class CardCategories(ResponseModel):
    card_categories: list[CardCategory]


class Material(ResponseModel):
    id: str
    position: int
    title: str
    use_when: str
    body: str


class Note(ResponseModel):
    """一张笔记。标题不单独存：正文第一行非空的字就是（前端算）。"""

    id: str
    body: str
    created_at: str
    updated_at: str
    folder_id: str | None = Field(description="放在哪个笔记文件夹里；空 = 最外层。")


class NoteFolder(ResponseModel):
    """一个笔记文件夹。能套文件夹；没有位置——同一层按名字排（后端排好）。"""

    id: str
    parent_id: str | None = Field(description="上一层文件夹；空 = 最外层。")
    title: str


class Revision(ResponseModel):
    id: str
    at: str
    source: str
    summary: str
    bookmark: str | None


class ContextItem(ResponseModel):
    id: str
    kind: Literal["focus", "neighbor", "retrieval", "setting", "material", "plan"]
    title: str
    excerpt: str
    included: bool


class CandidateVersion(ResponseModel):
    id: str
    label: str
    text: str


class AnalysisPoint(ResponseModel):
    id: str
    title: str
    body: str
    evidence: str


class ThreadEntry(ResponseModel):
    id: str
    role: Literal["author", "assistant"]
    kind: Literal["note", "candidate", "analysis"]
    text: str


class ThreadSourceView(ResponseModel):
    """外部对话从哪个 AI 工具来（`thread_source`，MCP 那一路开的对话；设计 docs/ai-decide/design-mcp.md 4.3，MCP 第一步 1b）：客户端自报的名字和版本，
    只拿来显示（「来自 Claude Code」），规范也说不许拿它做安全判断。没报是 null。有这一格的就是外部对话：网页上只能看，不能接着聊（作者 11-26 定第 9 条）。"""

    clientName: str | None = None
    clientVersion: str | None = None


class AgentThreadSummary(ResponseModel):
    threadId: str
    focus: dict[str, object]
    createdAt: str
    updatedAt: str
    roundCount: int
    firstMessage: str | None
    # 最新一轮没单删的作者原话（多标签页第二期，CONTROL 11-16；同「协作对话管理」的 `lastMessage`，单 37）：截 200 字；一轮都没有是 null。
    # 真可选（`X | None = None`）：生成的 schema.ts 里是可选的一格，旧前端不认它也照样读得动。
    lastMessage: str | None = None
    # AI 起的标题（作者 11-18，单子 order-ai-thread-title，`thread_title.py`）：还没起过（第一轮的还没回来、老对话从没生成过）是 null，前端照旧写第一句。
    # `titleAt` 是最近一次换标题那一刻。读到的是现在的标题，不说「刚换了」——刚换了没有看 `GET …/runs/{run_id}/title` 的 `changed`。真可选，同 `lastMessage`。
    title: str | None = None
    titleAt: str | None = None


class RevisionResponse(ResponseModel):
    revision: int


class CollabDeleteResponse(ResponseModel):
    """删一轮 / 删整条对话（`DELETE /agent/threads/{id}`、`…/rounds/{round_id}`）：删了几轮、几条提议。"""
    deletedRounds: int
    deletedItems: int


class CardCategoryCreated(RevisionResponse):
    id: str


class CardCategoryDeleted(RevisionResponse):
    cleared: int = Field(description="变成未分类的卡有几张。")
    tombstoneId: str | None = Field(default=None, description="带 ?tombstone=1 删的：这一笔的墓碑（拿回走 POST /tombstones/{id}/restore）；不带是空。")


class TombstonedRevisionResponse(RevisionResponse):
    """带 `?tombstone=1` 删的那几条（单 31 第一步 ①：卷、解散时间段、卡的某一刻）：删之前记下的那一块墓碑，拿回走通用口子；不带是空。"""

    tombstoneId: str | None = None


class FieldImpactField(ResponseModel):
    id: str
    name: str
    cards: int


class FieldImpactOption(ResponseModel):
    field_id: str
    field_name: str
    option_id: str
    label: str
    cards: int


class NodeFieldImpactField(ResponseModel):
    id: str
    name: str
    nodes: int


class NodeFieldImpactOption(ResponseModel):
    field_id: str
    field_name: str
    option_id: str
    label: str
    nodes: int


class StoryLineFieldsImpact(ResponseModel):
    """把故事线的节点模板换成给的那一份，会清掉哪些节点上的值（确认框用，C2 B 步）。只列有值的字段 / 选项。"""

    nodes: int = Field(description="会被清掉值的节点一共几个（同一个节点几格都要清只算一个）。")
    fields: list[NodeFieldImpactField]
    options: list[NodeFieldImpactOption]


class CardCategoryFieldsImpact(ResponseModel):
    """把分类的字段表换成给的那一份，会清掉哪些值（确认框用）。只列有值的字段 / 选项。"""

    cards: int = Field(description="会被清掉值的卡一共几张（连各时间点的历史一起算，同一张卡几格都要清只算一张）。")
    fields: list[FieldImpactField]
    options: list[FieldImpactOption]


class CardCategoryDeleteImpact(ResponseModel):
    """删这个分类会怎样（删分类确认框用，EXP-BATCH3 单 11 · T9，`contracts/field-drop.json` 的 `categoryDelete`）。只数现在用着这个分类的卡。"""

    cards: int = Field(description="会变成未分类的卡有几张。")
    value_cards: int = Field(description="其中卡上填着这个分类字段值的有几张（各时间点的历史一起算）。")
    value_cells: int = Field(description="一共几格值会一起清掉：一张卡一个字段算一格。")
    fields: list[FieldImpactField] = Field(description="逐个列有值的字段、各几张；没有值是 []。")


class WritingRule(ResponseModel):
    id: str
    text: str
    enabled: bool
    created_at: str
    updated_at: str
    source_change_item_id: str | None
    # 适用范围（第 14 版，作者 10-21 使用意见第 8 条）：text / outline / plan / setting 的几档，空 = 全部（`rule_scopes`）。
    scope: list[str]


class PackageNameResponse(ResponseModel):
    name: str


class SamplePackageResponse(ResponseModel):
    """`POST /packages/sample`（书架上「打开示例书」，EXP-BATCH46 第 2 条）：作品文件夹里那本示例书的盘上名字（带后缀，拿去
    `POST /packages/select`）。"""

    name: str
    created: bool = Field(description="这一次新造的是真；作品文件夹里已经有同名的那一本、原样回它（不覆盖、不另造）是假。")


class BackupStatus(ResponseModel):
    """书架上「上次备份」那一行（`auto_backup.backup_status`）。`off`：没设备份文件夹，不画；`missing`：备份文件夹找不到；
    `never`：还没备份过；`done`：`at` 是上一份的时间（UTC，`Z` 结尾）。只看备份文件夹，不碰书。
    最近一次没备成（BACKUP2 第 5 条）：`failure` 是给作者看的原因（同「立即备份」里那几句），`failedAt` 是那一刻；之后备成了两格都是空的。"""

    state: Literal["off", "missing", "never", "done"]
    at: str | None
    failure: str | None = None
    failed_at: str | None = None


class PackageDetail(ResponseModel):
    name: str
    title: str
    chapter_count: int | None
    word_count: int | None
    updated_at: str | None
    backup: BackupStatus


class BackupRootResponse(ResponseModel):
    """设置「作品文件夹」那一页的「备份文件夹」：作者填的原文、展开以后的绝对路径（没填是空串）、在不在。不替作者建。"""

    backup_root: str
    effective: str
    exists: bool


class BackupRunItem(ResponseModel):
    """「立即备份」里的一本：`name` 是包名，`title` 是书架上的书名；没备成时 `reason` 是给作者看的那一句。"""

    name: str
    title: str
    ok: bool
    reason: str | None


class BackupRunResponse(ResponseModel):
    results: list[BackupRunItem]


class BackupCopy(ResponseModel):
    """备份文件夹里一本书的一份（书架上「从备份恢复」，RESTORE）：`file` 是文件名（恢复时原样交回），`day` 是文件名上的日子（本地日历，
    `YYYY-MM-DD`），`at` 是备份那一刻（zip 的修改时间，UTC，`Z` 结尾），`bytes` 是 zip 多大。"""

    file: str
    day: str
    at: str
    bytes: int


class BackupBook(ResponseModel):
    """备份文件夹里认得的一本（一个子文件夹）。`title` 是最新那一份里的书名（读不出来是子文件夹名）；`shelf_name` 是书架上认这个子文件夹的那一本
    （包名，带后缀），书架上没有是 null。`copies` 新的在前。"""

    folder: str
    title: str
    shelf_name: str | None
    copies: list[BackupCopy]


class BackupListResponse(ResponseModel):
    """`GET /packages/backups`：`off` 没设备份文件夹、`missing` 找不到（`detail` 是给作者看的那一句，`books` 是空的）、`ok`。"""

    state: Literal["off", "missing", "ok"]
    detail: str | None
    books: list[BackupBook]


class BackupCopyFacts(ResponseModel):
    """`GET /packages/backups/copy`：那一份里的书名、几卷几章、多少字（字数同书架上那个数）。"""

    title: str
    volume_count: int
    chapter_count: int
    word_count: int


class PackageListResponse(ResponseModel):
    packages: list[str]
    current: str | None
    details: list[PackageDetail]


class PackageSelectionResponse(ResponseModel):
    name: str
    generation: int


class WorksRootResponse(ResponseModel):
    works_root: str
    effective: str
    source: Literal["env", "settings", "default"]
    exists: bool
    # 不填作品文件夹时用的那个（运行文件夹的 data/）里有几本书：作品文件夹找不到了，选书那一页拿它问要不要改回去。
    default_package_count: int


class DataImportBook(ResponseModel):
    """数据迁移导入摘要里的一本书。``replaces``：这边作品文件夹里有同名的，导入会换掉它。"""

    name: str
    title: str
    replaces: bool


class DataImportSkill(ResponseModel):
    name: str
    replaces: bool


class DataImportSummary(ResponseModel):
    """数据迁移导入第一步（选文件）回的摘要：作者看过、点「导入」才动手（`backend/data_migration.py`）。"""

    token: str
    # 是「数据迁移」导出的文件，还是旧版本的 data 文件夹压成的 zip。
    source: Literal["export", "dataFolder"]
    # 导出它的那个版本（`VERSION`，开发时是 dev）；旧版 data 文件夹不知道。
    app_version: str | None
    books: list[DataImportBook]
    has_settings: bool
    profile_count: int
    skills: list[DataImportSkill]
    warnings: list[str]


class DataImported(ResponseModel):
    """数据迁移导入做完：导入了几本书、导入前的备份存在哪（完整路径）、开着的书关掉之后的代次。"""

    books: int
    backup: str
    generation: int


class DataImportCancelled(ResponseModel):
    cancelled: bool


class DataExportPrepared(ResponseModel):
    """数据迁移导出第一步（打包）回的编号：拿它去 `GET /data-migration/export/{token}` 取那份做好的 zip（保留两分钟，重复取都是同一份）。"""

    token: str


class SkillSummary(ResponseModel):
    """技能清单上的一项（`docs/skills-design.md` §5）。"""

    id: str
    name: str
    description: str
    source: Literal["file", "builtin", "managed"]
    folder: str | None
    enabled: bool
    mode: Literal["on-demand", "always"]
    error: str | None
    manage_in: Literal["writing-rules"] | None
    rule_count: int | None


class SkillListResponse(ResponseModel):
    root: str
    root_exists: bool
    skills: list[SkillSummary]


class SkillDetailResponse(ResponseModel):
    id: str
    name: str
    description: str
    body: str
    files: list[str]


class ChangeItemView(ResponseModel):
    id: str
    set_id: str
    position: int
    kind: str
    target: dict[str, object]
    payload: dict[str, object]
    rationale: str
    base: dict[str, object]
    variant_group: str
    variant_index: int
    edited_by_author: bool
    # 作者直接改过这一条时 AI 给的那一份（作者 10-15 第 4 条）；没改过是 null。`payload` 是现在这一份（改过的），采纳用它。
    original_payload: dict[str, object] | None = None
    status: Literal["pending", "adopted", "rejected", "superseded", "stale", "reverted"]
    application: dict[str, object] | None = None
    adopted_at: str | None = None
    reverted_at: str | None = None
    outcome_note: str | None = None
    derived_from_item_id: str | None = None
    # 同一家第几版（作者 10-28：继续抽卡出来的几版并行，「改名叫版本1、版本2」；`change_set._versions_of`）：这一家最早那一版的 id，
    # 按记下的先后从 1 数。没有别的版本的是自己的 id、1。一家就是 `derivedFromItemId` 两头连着的那一片，前端不自己认亲。
    version_root_id: str
    version_number: int


class ListedChangeItem(ChangeItemView):
    """协作栏直接显示「撤回这一批」，不必为读批号逐条做撤回判定。"""

    batch_id: str | None
    batch_size: int


class ChangeSetView(ResponseModel):
    id: str
    thread_id: str
    round_id: str
    created_at: str
    status: Literal["pending", "adopted", "rejected", "superseded", "stale", "reverted"]
    # 这一组所在那一轮 / 那一条已删除（「协作对话管理」，单 35）。每一组都带；不带 `includeDeleted=true` 读的那一份本来就只有活着的，全是 false。
    # ~~只有带 `includeDeleted=true` 读的时候才有~~：声明了的格子每一行都要有（`test_response_shapes`）。
    deleted: bool | None = None
    items: list[ListedChangeItem] | None = None


class RejectVersionsResponse(ResponseModel):
    """「舍弃全部」（`POST /change-items/{id}/reject-versions`）：拒了几条、拒的是哪几条（按第几版排）。一条都没拒是 0 和空表。"""

    count: int
    items: list[ChangeItemView]


# 采纳搬到后端（作者 11-01「按理说AI调用工具不需要走前端，你这样太耦合了」，设计 `docs/ai-decide/design-adopt-on-backend.md` 3.1、第七节）：
# 卡上「应用」、AI 的 `decide_proposals`、全自动替身三条路都调 `adopt.adopt_items`；撤回同理 `adopt.undo_item`。下面是 HTTP 那一路的回包。
AdoptRefusal = Literal[
    "missing", "other_thread", "not_pending", "not_on_backend", "locked", "readonly", "migration_busy", "package_switched",
    "target_missing", "ambiguous", "unrecognised", "stale", "needs_author", "no_point", "write_failed", "record_failed",
]
"""一条没采纳成，是哪一种（给页面认的；给人看的是 `why`）。

- `missing` 提议不见了；`other_thread` 不在这条对话里（只有带对话的那两路会有）；`not_pending` 已经有结论了；`not_on_backend` 这一类还没搬到后端
  （`contracts/adopt-on-backend.json` 里没有），照旧走前端那条路；
- `locked` 动到的东西锁着；`readonly` 只读锁定中；`migration_busy` 正在导出 / 导入数据；`package_switched` 开着的已经不是这本书；
- `target_missing` / `ambiguous` / `unrecognised` 后端此刻判成「找不到」「有好几处一样的」「认不出」；`stale` 按下「应用」那一刻是能应用的、
  这一刻原文又变了（设计 2.2 那张表）；`needs_author` AI、替身替作者采纳时后端判成「原文已变」：作者在提议之后改过这一处，不写，要作者自己看过
  点「覆盖应用」（作者 11-03 定 D-1，`contracts/no-overwrite.json`）；
- `no_point` 「应用变更前」那个历史点没打成，一个字没写；`write_failed` 写书那一步没成（书没动）；`record_failed` 书已经写了、记「已采纳」那一步没成
  （设计 3.4：照实说、不补偿）。"""

UndoRefusal = Literal[
    "missing", "not_adopted", "no_application", "not_on_backend", "modified", "locked", "readonly", "migration_busy",
    "package_switched", "no_point", "write_failed", "record_failed",
]
"""一条没撤回成，是哪一种。`not_adopted` 不是已采纳（含老库里的「已撤回」）；`no_application` 没有采纳记录（老条目）；`modified` 采纳之后那一处
被改过了（「已经修改，无法撤回」）。别的同 `AdoptRefusal`。"""


class AdoptResult(ResponseModel):
    """一趟采纳里的一条。"""

    item_id: str
    outcome: Literal["adopted", "refused"]
    code: AdoptRefusal | None = Field(description="没采纳成时是哪一种；采纳成了是 null。")
    why: str | None = Field(description="没采纳成时给作者看的那一句；采纳成了是 null。")
    item: ChangeItemView | None = Field(description="这一条现在的样子（采纳成了就是已采纳那一份）；提议不见了是 null。")


class AdoptResponse(ResponseModel):
    """`POST /change-items/adopt`：按 `itemIds` 的先后逐条做，一条不成就停，前面写成的不回滚（同「一起采纳」）。"""

    results: list[AdoptResult] = Field(description="走到的那几条，先后同 itemIds；停下那一条是最后一条，后面没走的不在里面。")
    stopped_at: int | None = Field(description="停在 itemIds 的第几条（从 0 数，就是 results 最后那一条）；全成了是 null。")
    revision: int = Field(description="这一趟走完以后作品的 revision。")
    history_version_id: str | None = Field(
        description="这一趟打的、或沿用的「应用变更前」那个历史点；一条都没走到写书那一步是 null。",
    )
    batch_id: str | None = Field(
        default=None,
        description="这一趟一起采纳的批号（请求里带的 batchId；一次给了好几条又没带时后端起的）：「撤回这一批」认它。一条一条单采纳没带是 null。",
    )


class AdoptBatchUndoResponse(ResponseModel):
    """`POST /change-items/batches/{batchId}/undo`「撤回这一批」：倒着逐条撤回，已经各自撤回过的跳过；撞上撤不回的那一条停在那儿（前面撤回的照旧撤回了）。"""

    batch_id: str
    undone: list[str] = Field(description="撤回了的条目 id，照撤的先后（倒着）。")
    skipped: list[str] = Field(description="已经不是已采纳的（各自撤回过），跳过。")
    stopped_at: str | None = Field(description="停在哪一条（撤不回的那一条）；全撤回了是 null。")
    code: UndoRefusal | None = Field(description="停下那一条是哪一种撤不回（同单条撤回的 code）；全撤回了是 null。")
    why: str | None = Field(description="停下那一条给作者看的那一句；全撤回了是 null。")
    reasons: list[str] = Field(description="停下那一条哪几样变了（短语，给日志、测试看）。")
    plain: str | None = Field(description="reasons 说成的一句人话；没有是 null。")
    revision: int = Field(description="走完以后作品的 revision。")
    history_version_id: str | None = Field(description="这一趟打的「撤回变更前」那个历史点（整批一个）；一条都没走到写回是 null。")


BatchDeletionKind = Literal["storyLine", "planNode", "chapter", "timePoint", "relation", "concept", "material"]


class BatchDeletionRef(ResponseModel):
    """批量删除里的一样：哪一类、哪一个。"""

    kind: BatchDeletionKind
    id: str


class BatchDeletionImpactSection(ResponseModel):
    """影响面里的一类：勾了几样（`count`），连带动到什么（`impact`，键同那一类单个删除的影响框；这一批已经带走的不再算，每样只数一次）。"""

    kind: BatchDeletionKind
    count: int
    impact: dict[str, int]


class BatchDeletionImpactResponse(ResponseModel):
    """`POST /deletions/impact`：按类合起来的数（只列勾了的那几类，先后同删的先后），外加批里已经不在的那几样。"""

    sections: list[BatchDeletionImpactSection]
    missing: list[BatchDeletionRef]


class BatchDeletionResponse(ResponseModel):
    """`POST /deletions`：一个事务删了一批。`deleted`：每一类删掉的全部 id（这一样连同它连带删掉的，同单个删除回包的 deleted）；`cleared`：引用被清空 /
    跟着删掉的那几样（同单个删除回包的 cleared，按键合起来）；`skipped`：被同一批前面那一样连带删掉、没单另记的那几样。"""

    revision: int
    batch_id: str
    deleted: dict[str, list[str]]
    cleared: dict[str, list[str]]
    skipped: list[BatchDeletionRef]


class BatchDeletionRestored(ResponseModel):
    kind: str = Field(description="放回的那一块是哪一种删除（墓碑的种类，如 chapterRemove）。")
    id: str


class BatchDeletionRestoreResponse(ResponseModel):
    """`POST /deletions/{batchId}/restore`：整批放回（倒着逐块、一个事务）。"""

    revision: int
    batch_id: str
    restored: list[BatchDeletionRestored] = Field(description="放回的每一块，照放的先后（倒着）。")


class UndoResponse(ResponseModel):
    """`POST /change-items/{id}/undo`：判 → 打「撤回变更前」的点 → 写回 → 条目回到待处理，一趟做完。"""

    outcome: Literal["reverted", "refused"]
    code: UndoRefusal | None = Field(description="没撤回成时是哪一种；撤回成了是 null。")
    why: str | None = Field(description="没撤回成时给作者看的那一句；撤回成了是 null。")
    item: ChangeItemView | None = Field(description="这一条现在的样子（撤回成了就是回到待处理那一份）；提议不见了是 null。")
    revision: int = Field(description="走完以后作品的 revision。")
    history_version_id: str | None = Field(description="打的「撤回变更前」那个历史点；没走到写回那一步是 null。")


class MaskedApiKey(ResponseModel):
    configured: bool
    hint: str | None = None


class ProviderProfileView(ResponseModel):
    id: str
    name: str
    base_url: str
    api_key: MaskedApiKey
    enabled_models: list[str]
    available_models: list[str]
    keyless: bool
    enabled: bool
    # 这一档走哪种协议（作者 10-05；`gemini` 作者 11-24）；旧档没有这一格的读出来是 `openai`（`settings.profile_protocol`）。
    protocol: Literal["openai", "anthropic", "gemini"]
    # 作者给这一档哪几个模型填了「能接多长」（单 33 第一步 ②，`settings.CONTEXT_WINDOWS_KEY`）：模型名 → token；没填过是空的。
    context_windows: dict[str, int] | None = None


class ModelStatus(ResponseModel):
    usable: bool
    reason: str | None


# 「能接多长」那个数是哪来的（单 33 第一步 ②）。
ContextWindowSource = Literal["setting", "table", "default", "learned"]


class ModelOption(ResponseModel):
    qualified: str
    provider_id: str
    provider_name: str
    model: str
    # 这个模型能接多长（单 33 第一步 ②，`context_length.effective_context_window`）：token 数，和这个数是哪来的——setting 作者在设置里填的、
    # table 内置的表、default 不知道（按 128k）、learned 撞过一次「太长」记下的（比上面那个小）。
    context_window: int | None = None
    context_window_source: ContextWindowSource | None = None


class ChatLines(ResponseModel):
    """三条线（单 33 第二步 ③，token）：过 `prompt` 对话底下出提示；过 `auto` 一轮说完后台自动压；压的时候留下的尾巴不超过 `control`。"""

    prompt: int
    auto: int
    control: int


class ActiveSummary(ResponseModel):
    """正在用的那一份摘要（单 33 第二步 ⑤）：管第 `first_round`–`last_round` 轮（显示中的轮次从 1 数），分隔线画在 `last_round_id` 那一轮后面。"""

    summary_id: str
    first_round: int
    last_round: int
    last_round_id: str
    reason: Literal["auto", "manual", "too_long"] = Field(description="为什么压的：auto 过了自动线 / manual 作者点的 / too_long 一轮因为太长失败。")
    created_at: str
    model: str | None = Field(description="压的那一下用的模型名（服务商回包里说的）；不知道是 null。")
    input_tokens: int | None = Field(description="压的那一下用了多少（同每轮气泡底下那一行）；服务商没报是 null。")
    output_tokens: int | None
    cache_read_tokens: int | None


class CompactionAttempt(ResponseModel):
    """最近一次试压的结果（单 33 第二步：不换的那几种前端提示里说一句 `detail`）。"""

    outcome: Literal["replaced", "nothing", "not_shorter", "mismatch", "failed", "interrupted"] = Field(
        description="replaced 换上了 / nothing 没什么可压 / not_shorter 没明显变短 / mismatch 条号章名对不上书 / failed 生成失败或超时 / interrupted 压的时候作者又发了一句（或一直在回答）。")
    reason: Literal["auto", "manual", "too_long"]
    detail: str | None = Field(description="给作者看的那一句；replaced 是 null。")
    at: str


class CompactionState(ResponseModel):
    running: bool = Field(description="这条对话现在在不在压（后台那一个）。正在压时「压缩」灰着；全自动在两步之间等它。")
    active: ActiveSummary | None = Field(description="正在用的那一份；没压过、撤回了、作废了是 null。")
    last: CompactionAttempt | None = Field(description="最近一次试的结果；没试过是 null。")


class ThreadSummaryView(ActiveSummary):
    """摘要只读能看（`GET /agent/threads/{thread_id}/summary`）：两块，和重发时那一段的全文。"""

    program_block: str = Field(description="程序写的那一块：作者原话逐字、读过什么、提议现读、方向 / 交接单 / 全自动。")
    ai_block: str = Field(description="AI 归纳的那一块。")
    text: str = Field(description="重发时放进留下的第一轮里的那一段全文（开头那一行、两块）。")


class CompactionStarted(ResponseModel):
    status: Literal["started", "running"] = Field(description="started 开压了；running 已经在压（不另起）。")


class CompactionUndone(ResponseModel):
    undone: bool


class TightWindow(ResponseModel):
    """固定那一截快把窗口占满了（留给对话的空间不到窗口的 20%，单子 order-compaction-fix 第 4 条）：前端出「留给对话的空间很少」那一句、
    「前往设置」。`limit_source` 是 learned 时是请求超长后自动调低的。"""

    limit: int = Field(description="模型能接多长（token）。")
    fixed: int = Field(description="每次请求固定要带的那一截（token）：系统提示、工具说明、技能、开场上下文、作者那一句。")
    limit_source: ContextWindowSource = Field(description="limit 是哪来的：setting / table / default（128k）/ learned。")


class ThreadLength(ResponseModel):
    """这条对话现在多长（`GET /agent/threads/{thread_id}/length`，单 33 第一步 ②，`context_length.thread_length`）。

    压缩只按能压的那几轮判断（作者 11-14「只计算可压缩的轮次内容，固定使用的token不要算在压缩的判断里」，单子 order-compaction-fix）：`tokens` 是上次
    摘要之后、重发的那几轮，三条线的基数是窗口里留给历史的空间；提示看 `suggestCompress`。"""

    tokens: int = Field(description="能压的那几轮一共多大：上次摘要之后、重发的历史（瘦身、指针之后），乘过校准。三条线都拿它比。")
    source: Literal["reported", "estimated"] = Field(description="reported 校准用的真数有（最近那一轮第一次请求服务商报了）；estimated 按字估、没校准。")
    estimated_tokens: int = Field(description="tokens 没乘校准的那一份（按字估）。")
    calibration: float = Field(description="校准：最近那一轮第一次请求的真数 ÷ 按字估的那一次整份；没真数是 1。")
    round_tokens: list[int] = Field(description="重发的历史里每一轮多大（发出去的那几轮、按先后，瘦身、指针之后；压过的，第一轮里带着摘要），乘过校准。")
    request_tokens: int = Field(description="下一轮第一次请求大约多大（固定那一截 + 重发的历史，乘过校准）。只给看，不拿它判断。")
    fixed_tokens: int = Field(description="每次请求固定要带的那一截（系统提示、工具说明、技能、开场上下文、作者那一句），乘过校准；这条对话还没记过就按这一刻估。")
    history_space: int = Field(description="窗口里留给历史的空间：limit − fixedTokens（不小于 0）。三条线的基数。")
    limit: int = Field(description="模型能接多长（token）。")
    limit_source: ContextWindowSource = Field(description="limit 是哪来的：setting / table / default（128k）/ learned。")
    lines: ChatLines = Field(description="三条线（token）：提示 / 自动 / 控制，基数是 historySpace（compaction.lines_for）。")
    compressible_rounds: int = Field(description="现在按控制线切会压掉几轮（compaction.choose_cut）；0 = 没什么可压。")
    suggest_compress: bool = Field(description="该不该提示「这条对话已经很长了」：tokens 过提示线、compressibleRounds > 0、不是 tightWindow。")
    tight_window: TightWindow | None = Field(description="留给历史的空间不到窗口的 20% 时是那一份说明，否则 null。这时不提示压缩。")
    compaction: CompactionState = Field(description="压缩的状态：在不在压、正在用的那一份摘要、最近一次试的结果。")


class ModelSettingsResponse(ResponseModel):
    model: str | None
    profile_name: str | None
    model_name: str | None
    # ~~embedding_model: str | None~~：第 2f 步（作者 10-26 定删掉嵌入模型）不回了。
    reasoning_effort: str | None
    config_path: str
    settings_recovery: dict[str, str] | None = None
    profiles: list[ProviderProfileView] = Field(default_factory=list)
    models: list[ModelOption] = Field(default_factory=list)
    model_status: ModelStatus
    # ~~embedding_model_status: ModelStatus~~：同上。
    # 索引模型（作者 10-26，`settings.ORGANIZER_KEY`）：限定名或 `null`（没指定 = 不整理）；思考深度 `null` 是不指定、不发。
    organizer_model: str | None
    organizer_reasoning_effort: str | None
    organizer_model_status: ModelStatus
    # 正文模型（作者 10-26，`settings.WRITER_KEY`）：限定名或 `null`（没指定 = 交接写正文时用这一轮的对话模型，状态照样是能用）；
    # 思考深度 `null` 是不指定、不发。
    writer_model: str | None
    writer_reasoning_effort: str | None
    writer_model_status: ModelStatus


# ~~class CollaborationSettingsResponse~~（`GET /settings/collaboration`）：作者 11-10 取消「跨章 + 超时另开」（EXP-BATCH13 单 32），整条路由拿掉了。


class ModelStatusResponse(ResponseModel):
    """`GET /agent/model-status`（BACKUP2 第 2 条）：这本书能说话。不能说话时回 503，回包同 `/agent/chat` 那两种（`error` + `detail`）。"""

    configured: Literal[True]


class OpenThreadState(ResponseModel):
    """这本书上次开着哪条对话（`GET` / `PUT /agent/open-thread`，单 32）：`kind` 是 thread（`threadId` 那一条）/ list（停在对话目录）/
    new（一条还没说过话的新对话）；`threadId` 只有 thread 那一种有，别的是 `null`。"""

    kind: Literal["thread", "list", "new"]
    thread_id: str | None


class SkippedVolume(ResponseModel):
    line: int
    title: str


class TxtPreviewResponse(ResponseModel):
    """拆好的卷章照导进去以后的样子摆好（`txt_import.place_in_book`，T2，`contracts/txt-import-placement.json`）：第一卷之前的章已经放进
    第一卷；书里已有「未分卷」的章时这一次不建卷，`volumes` 是空的、稿子里的卷标题在 `skippedVolumes`。"""

    text_hash: str
    volumes: list[dict[str, object]]
    chapters: list[dict[str, object]]
    rejected: list[dict[str, object]]
    skipped_volumes: list[SkippedVolume] = Field(description="稿子里认出来、但这一次不建的卷（书里已有「未分卷」的章）；没有是 []。")


class TxtImportResponse(ResponseModel):
    revision: int
    volumes: int = Field(description="这一次真建了几卷（书里已有「未分卷」的章、这一次不建卷时是 0）。")
    chapters: int


class WordExtractResponse(ResponseModel):
    """`POST /import/manuscript/extract`：Word 文档读成的纯文本（一段一行），接着走 TXT 那条路预览、导入。

    `format` 是按**文件内容**认出来的（`word_import.py`）：金山 WPS 的 .wps 和 .doc 是同一个格式，这里也是 `doc`。
    """

    text: str
    filename: str
    format: Literal["docx", "doc"]


# ~~IndexRebuildResponse / SemanticSearchHit / SemanticSearchResults / IndexStatus~~：语义索引的重建、按意思找、索引状态那三个接口第 2f 步删了。


class SettingsSavedResponse(ResponseModel):
    saved: bool


# 智能体人设（作者 11-12，单子 order-be-persona，`backend/persona.py`，合同 contracts/persona.json `settings`）。
class PersonaItem(ResponseModel):
    """一个人设：名称、人设描述（作者自由填写；作者 11-12 改：~~性格 / 语气 / 口头禅 / 补充说明~~ 不分固定字段）。`updatedAt` 是最近一次新建 / 编辑那一刻
    （ISO，UTC）。"""

    id: str
    name: str
    description: str
    updated_at: str


class WorkRevisionResponse(ResponseModel):
    """`GET /work/revision`（推送那一头，设计 docs/ai-decide/design-mcp.md 第四节）：书现在的 revision、开着的书的代次。页面断线重连、切回前台时比一次，变了才整本重读。"""

    revision: int
    generation: int


class McpConnectionResponse(ResponseModel):
    """`GET /settings/mcp`、`POST /settings/mcp/key`（外面的 AI 工具经 MCP 连进来，设计 docs/ai-decide/design-mcp.md 第一节；作者 11-26 定要钥匙）：
    连接钥匙和入口路径。

    ~~地址的主机和端口照浏览器开着的那一个拼~~：开发版页面开在 5174（vite），MCP 要直连后台 8000，页面拼不出来。`url` 是后台照这一次请求进来的那个监听地址
    （`scope["server"]`，经 vite 反代进来的也是后台自己那个端口）拼好的整条地址；`dataDir` 是设置（连服务商 API Key）所在的那个文件夹——开发版是仓库的
    `data/`，便携版是运行文件夹的 `data/`；设置页照它生成各家 AI 工具「不许读写」的权限配置（设计原则 P2）。书的位置另看作品文件夹（`GET /settings/works-root`
    的 `effective`）。两格都是 MCP 第一步 1b 加的（fe 代做后端，CONTROL 11-26 定），真可选。"""

    key: str
    path: str
    url: str | None = None
    dataDir: str | None = None
    confirmElicit: bool = False


class McpRefusedCall(ResponseModel):
    """`GET /agent/mcp-refused` 的一条（MCP 第一步 1b，fe 代做后端，CONTROL 11-26 定）：外面的 AI 工具没先开一轮就调别的工具、或者带了认不得的轮次，
    没有对话可挂，记进 `mcp_refused` 那本账（`mcp_record.record_refused`）。「协作对话管理」里给作者看它试过什么、被退回的那一句。"""

    at: str
    toolName: str
    arguments: dict[str, object]
    why: str
    clientName: str | None = None


class PersonaSettingsResponse(ResponseModel):
    """`GET /settings/personas` 和几样写入的回包：开关、选用哪一个（`null` = 没选；删掉正在用的那一个也变 `null`）、全部人设（按新建的先后）。"""

    enabled: bool
    active_id: str | None
    personas: list[PersonaItem]
    # 改写用的模型（作者 11-12 补）：限定名（`档案 id:模型名`，同 `writerModel`），没指定是 `null`（用这一轮的对话模型）；状态同 `writerModelStatus`。
    rewrite_model: str | None
    rewrite_model_status: ModelStatus
    # 「未改写完成前显示原文」（作者 11-12，单子 order-persona-3）：缺省 `true`；只有存着 `false` 才是关着。
    show_original_while_rewriting: bool


class PersonaCreatedResponse(PersonaSettingsResponse):
    """新建：同上，另带新建那一个的 `id`（不自动选用）。"""

    id: str


# 后台整理器（作者 10-26，`backend/organizer.py`）：进度和只读翻看。界面（1c）照这几个做。
class OrganizerBlocked(ResponseModel):
    """停下了（密钥被拒、找不到模型、连着两章错满三次……）：等作者改索引模型的设置或者点「继续」。"""
    code: str
    message: str


class OrganizerCurrent(ResponseModel):
    chapter_id: str
    title: str
    index: int


class OrganizerLastError(ResponseModel):
    chapter_id: str
    title: str
    code: str
    message: str
    detail: str
    at: str | None


class LedgerChapter(ResponseModel):
    """未回收事项账（第 2b 步，`open_threads.py`）说到的一章：书序第几章（1 起，空章也算号）。"""
    chapter_number: int
    chapter_id: str
    title: str


class LedgerStoppedAt(LedgerChapter):
    """账停在这一章：`index_not_ready` 这一章的索引还没做好或过期 / `not_recorded` 还没记到 / `changed` 这一章的索引变了、等重记 /
    `failed` 记这一章连错满三次。"""
    reason: Literal["index_not_ready", "not_recorded", "changed", "failed"]


class LedgerError(ResponseModel):
    code: str
    # 给界面摆的那一句人话（账自己的句子，格名同章索引那一格 `lastError.message`）。
    message: str
    detail: str
    at: str | None
    attempts: int


class OrganizerThreadsStatus(ResponseModel):
    # 「账记到第 N 章」（还一章没记是「账还没开始记」）。界面原样摆。
    through: LedgerChapter | None
    stopped_at: LedgerStoppedAt | None
    open: int
    resolved: int
    progress: str
    last_error: LedgerError | None


class OrganizerMapStatus(ResponseModel):
    # 段数按状态：已做 / 过期 / 还没做；「地图做了 d / t 段」界面原样摆。
    done: int
    stale: int
    pending: int
    total: int
    progress: str


class OrganizerStatus(ResponseModel):
    model_configured: bool
    model_status: ModelStatus
    paused: bool
    running: bool
    blocked: OrganizerBlocked | None
    retry_in_seconds: int | None
    reason: str | None
    chapters: int
    done: int
    stale: int
    pending: int
    failed: int
    empty: int
    # 「已索引 N / M 章」：N 是已索引的，M 是有正文的章（空章不算）。界面原样摆。
    progress: str
    current: OrganizerCurrent | None
    pending_chars: int
    last_error: OrganizerLastError | None
    threads: OrganizerThreadsStatus
    map: OrganizerMapStatus


class OrganizerKeyEvent(ResponseModel):
    from_paragraph: int
    to_paragraph: int
    text: str


class OrganizerName(ResponseModel):
    name: str
    kind: Literal["人物", "地点", "物品", "其他"]


class OrganizerThread(ResponseModel):
    text: str
    paragraph: int


class OrganizerChapterError(ResponseModel):
    code: str
    message: str
    detail: str
    at: str | None
    attempts: int


class OrganizerChapter(ResponseModel):
    index: int
    chapter_id: str
    title: str
    state: Literal["done", "stale", "pending", "failed", "empty"]
    working: bool
    paragraph_count: int | None
    summary: str | None
    key_events: list[OrganizerKeyEvent]
    names: list[OrganizerName]
    opened: list[OrganizerThread]
    resolved: list[OrganizerThread]
    model: str | None
    built_at: str | None
    error: OrganizerChapterError | None


# 名字索引（第 2a 步，`name_index.py`）：名字表和一个「谁」的出现位置。界面（2d）照这两个做。
class IndexedNamePlace(ResponseModel):
    chapter_number: int
    chapter_id: str
    title: str
    paragraph_no: int


class IndexedName(ResponseModel):
    id: str
    canonical: str
    aliases: list[str]
    kind: Literal["人物", "地点", "物品", "其他"]
    card_id: str | None
    count: int
    chapter_count: int
    first: IndexedNamePlace | None
    last: IndexedNamePlace | None


class IndexedNameList(ResponseModel):
    total: int
    offset: int
    limit: int
    names: list[IndexedName]


class IndexedNameOccurrence(IndexedNamePlace):
    excerpt: str


class IndexedNameDetail(IndexedName):
    offset: int
    limit: int
    occurrences: list[IndexedNameOccurrence]


class LedgerPlace(LedgerChapter):
    paragraph_no: int


class LedgerThread(ResponseModel):
    id: str
    text: str
    state: Literal["open", "resolved"]
    opened: LedgerPlace
    resolved: LedgerPlace | None


class LedgerThreadList(ResponseModel):
    """`GET /organizer/threads`：账到第 `asOf` 章为止（含；不超过账记到的那一章）的一页事，按埋下的先后。"""
    recorded_through: LedgerChapter | None
    stopped_at: LedgerStoppedAt | None
    progress: str
    as_of: LedgerChapter | None
    status: Literal["open", "resolved", "all"]
    open_count: int
    resolved_count: int
    total: int
    offset: int
    limit: int
    threads: list[LedgerThread]


class MapSegmentError(ResponseModel):
    code: str
    # 给界面摆的那一句人话（地图自己的句子，格名同章索引那一格 `lastError.message`）。
    message: str
    detail: str
    at: str | None
    attempts: int


class MapSegment(ResponseModel):
    """全书地图的一段（第 2b 步，`book_map.py`）：一卷，或者十章一段。`summary` 截过的标 `cut`；还没做的是 `null`。"""
    id: str
    number: int
    volume_id: str | None
    volume_title: str | None
    from_chapter: int
    to_chapter: int
    chapter_count: int
    state: Literal["done", "stale", "pending"]
    summary: str | None
    cut: bool
    built_at: str | None
    error: MapSegmentError | None


class BookMap(ResponseModel):
    """`GET /organizer/map`：各段按书序；整份（每段一行「第 a–b 章 · 卷名：摘要」）不超过 `maxChars` 字，`omitted` 是放不下省掉的段数。"""
    segments: list[MapSegment]
    done: int
    stale: int
    pending: int
    total: int
    omitted: int
    total_chars: int
    max_chars: int
    progress: str


class OrganizerChapters(ResponseModel):
    total: int
    first: int
    last: int
    chapters: list[OrganizerChapter]


class ProfileDeletedResponse(ResponseModel):
    saved: bool
    reason: str | None = None


class ProviderModelsResponse(ResponseModel):
    models: list[str] = Field(default_factory=list)
    error: str | None = None
    reason: str | None = None


class DeletionResponse(RevisionResponse):
    deleted: list[str]


class TombstoneView(ResponseModel):
    id: str
    kind: str
    target_id: str
    created_at: str
    payload: dict[str, object]


class RestoredSnapshot(ResponseModel):
    card_id: str
    card_kind: Literal["concept", "relation"]
    time_point_id: str | None
    text: str


class RestoredFieldValue(ResponseModel):
    card_id: str
    card_kind: Literal["concept", "relation"]
    field_id: str
    time_point_id: str = Field(description="空串 = 最初那一份。")
    value: FieldValue


class RestoredTimeLink(ResponseModel):
    kind: Literal["planNode", "textRef", "chapter"]
    id: str
    time_point_id: str | None


class RestoredExistenceFields(ResponseModel):
    exists_from: str | None = None
    exists_until: str | None = None


class RestoredExistence(ResponseModel):
    card_kind: Literal["concept", "relation"]
    id: str
    fields: RestoredExistenceFields


class RestoredBeat(Beat):
    chapter_id: str


class RestoredTextRef(TextRef):
    node_id: str


class RestoredRows(ResponseModel):
    time_nodes: list[TimeNode]
    plan_nodes: list[PlanNode]
    # 撤回「概念删除」（E 单）放回的那张概念卡；别的几类删除这一组是空的。
    concepts: list[Concept]
    relations: list[Relation]
    chapters: list[Chapter]
    beats: list[RestoredBeat]
    text_refs: list[RestoredTextRef]
    snapshots: list[RestoredSnapshot]
    time_links: list[RestoredTimeLink]
    existence: list[RestoredExistence]
    field_values: list[RestoredFieldValue]


class RestoreRemovedResponse(ResponseModel):
    revision: int
    restored: RestoredRows


class Cleared(ResponseModel):
    plan_nodes: list[str]
    text_refs: list[str]
    chapters: list[str]
    # Cards use `kind:id` because one field reports both card tables.
    cards: list[str] = Field(
        description="Card identifiers encoded as kind:id because this field combines concepts and relations."
    )


class CascadeDeletionResponse(DeletionResponse):
    cleared: Cleared
    tombstoneId: str | None = None


class PlanDeletionResponse(DeletionResponse):
    tombstoneId: str | None = None


class NoteFolderDeletionResponse(DeletionResponse):
    """删一个笔记文件夹：`deleted` 是删掉的文件夹（它自己在最前），里面的笔记一起没了。"""

    deletedNotes: list[str]
    beforeDeleteId: str | None = Field(description="删之前存的那一份存档点；空文件夹不存，是空。")
    tombstoneId: str | None = None


class TombstonedDeletionResponse(DeletionResponse):
    """带 `?tombstone=1` 删的那几条（单 31 第一步 ①：故事线、资料、笔记、守则）：同 `TombstonedRevisionResponse`。"""

    tombstoneId: str | None = None


class RelationDeletionResponse(DeletionResponse):
    tombstoneId: str | None = None


class ConceptDeletionResponse(DeletionResponse):
    """删概念卡：带 `?tombstone=1`（采纳「概念删除」，E 单）才有墓碑 id，撤回照它把这张卡连同连带删掉的关系卡整套放回。"""

    tombstoneId: str | None = None


class TextRefDeletionResponse(DeletionResponse):
    """删一段对应正文：带 `?tombstone=1`（采纳「删对应正文」）才有墓碑 id，撤回照它放回原位。"""

    tombstoneId: str | None = None


class ChapterCleared(ResponseModel):
    text_refs: list[str]
    beats: list[str]


class ChapterCascadeDeletionResponse(DeletionResponse):
    cleared: ChapterCleared
    tombstone_id: str | None = None


class BeatDeletionResponse(DeletionResponse):
    tombstone_id: str | None = None


class DeleteImpact(ResponseModel):
    time_nodes: int
    plan_nodes: int
    text_refs: int
    chapters: int
    cards: int


class ConceptDeleteImpact(ResponseModel):
    relations: int


class ChapterDeleteImpact(ResponseModel):
    text_refs: int
    plan_nodes: int
    beats: int
    threads: int


class StoryLineDeleteImpact(ResponseModel):
    """Only cascaded rows: beats belong to chapters, and threads only have chapter focus."""

    text_refs: int
    plan_nodes: int


class CardExistenceImpact(ResponseModel):
    snapshots_outside_range: int = Field(description="Number of card snapshots that would become inactive outside the proposed existence range.")


class InvertedCard(ResponseModel):
    """挪了以后在场区间会颠倒的一张卡（EXP-BATCH3 单 10 · T6）：`title` 是屏幕上的名字（关系卡是「A → B」/「A — B」）。"""

    kind: Literal["concept", "relation"]
    id: str
    title: str


class TimeNodeLocationImpact(ResponseModel):
    """`GET /time-nodes/{node_id}/location-impact`：照这一份最终先后挪以后在场区间会颠倒的卡，不会颠倒是空的。"""

    inverted_cards: list[InvertedCard]


class CardExistenceInvertedRefusal(ResponseModel):
    """`PUT /time-nodes/{node_id}/location` 的 409：会颠倒的卡没被 `confirmInverted` 全盖住，书不动。`detail` 是给作者看的那一句。"""

    error: Literal["card_existence_inverts"]
    detail: str
    cards: list[InvertedCard]


class CardTextTargetMissing(ResponseModel):
    """`PUT /cards/{kind}/{card_id}/text` 的 404（EXP-BATCH8 单 26 · R6）：`not_found` 是卡不在；`time_point_not_found` 是卡在、`timePointId`
    那个时间点书里已经没有了（先查卡，两样都不在时说卡不在）。时间点在、但是个文件夹的不是 404，是 422 `constraint_violated`。"""

    error: Literal["not_found", "time_point_not_found"]
    detail: str


LockKind = Literal["volume", "chapter", "beat", "story_line", "plan_node", "time_point", "card", "card_version", "material"]


class LockRef(ResponseModel):
    """一把显式锁（作者 10-21「锁定」，`backend/locks.py`）：锁的是哪一种、哪一个。"""

    kind: LockKind = Field(description="锁的哪一种：卷、章、节拍、故事线、计划节点、时间点（分组也是它）、整张卡（设定卡或关系卡）、卡的某一版、参考资料。")
    id: str = Field(description="那一样的 id；card_version 是卡的 id。")
    version_key: str | None = Field(description="只有 card_version 有：那一版的时间点 id，最初那一版是 origin；别的种类是 null。")


class UpdateResult(ResponseModel):
    """最近一次升级的结果（本地更新包自动升级，`backend/updater.py` 写在 `data/update-result.json`）：``upgraded`` 升级成功 / ``rolled_back``
    没成功、已回到旧版本 / ``unused`` update 文件夹里的包没用上；从哪个版本（``fromVersion``）到哪个版本（``toVersion``）、为什么、什么时候、作者看过没有。"""

    kind: Literal["upgraded", "rolled_back", "unused"]
    from_version: str | None
    to_version: str | None
    reason: str | None
    at: str | None
    seen: bool


class UpdateStatus(ResponseModel):
    """`GET /update/status`：最近一次升级的结果，没有（从没升级过、开发时）是 ``null``。"""

    result: UpdateResult | None


class AppVersionResponse(ResponseModel):
    """`GET /app/version`（单子 order-stale-page-cache）：服务这边是哪一版。便携版是版本号（`日期-短 sha`，同打包时页面里记下的那一个），开发时是 `dev`。"""

    version: str


class AppChangelogResponse(ResponseModel):
    """`GET /app/changelog`（设置里「关于」那一页、升级提示的「看看改了什么」，EXP-BATCH46 第 2 条）：这一版的版本号和更新说明。只读。"""

    version: str = Field(description="同 `GET /app/version`：便携版是版本号，开发时是 `dev`。")
    changelog: str = Field(description=(
        "这一版的更新说明，Markdown 原文（包里 `versions/<版本>/CHANGELOG.md`，出包时签名之前放进去）；开发时没有，是空串。"
    ))


class UpdateSeenResponse(ResponseModel):
    """`POST /update/seen`：记成看过了；没有结果可记时 ``seen`` 是 ``false``（什么都没写）。"""

    seen: bool


AiMode =Literal["readonly", "review", "continuous"]
EditMode = Literal["review", "continuous"]


class AiModeState(ResponseModel):
    """`GET` / `PUT /ai-mode`：这本书现在是哪一档（作者 10-26，调研报告第十一节；单子 order-be-ai-modes）。全自动模式不在这里：它是「跑一次」，跑的那几轮
    请求里带 `forwardedProps.auto`。"""

    mode: AiMode = Field(description="readonly 只读锁定 / review 允许修改·复核（交接单要作者批准才写）/ continuous 允许修改·连贯（交接单起草了就写）。")
    edit_mode: EditMode = Field(description="上一次选的「允许修改」子选项：直接点「允许修改」沿用它；第一次是 review。")
    updated_at: str | None = Field(description="上一次换档的时间；还没换过（照旧的只读锁定升上来的、从来没开过）是 null。")


class LockToggleResponse(ResponseModel):
    """点一下之后（`POST /locks/toggle`）：新的 revision，和这一下之后全书的显式锁（同 `GET /work` 的 `locks`，不用再读一遍作品）。"""

    revision: int
    locks: list[LockRef]


class Work(ResponseModel):
    title: str
    package_name: str
    revision: int
    volumes: list[Volume]
    chapters: list[Chapter]
    time_nodes: list[TimeNode]
    lines: list[StoryLine]
    nodes: list[PlanNode]
    concepts: list[Concept]
    relations: list[Relation]
    card_categories: list[CardCategory] = Field(
        description="设定卡的分类清单：概念那一串在前、关系那一串在后，各按作者排的先后；卡上用到的分类都在里面。",
    )
    materials: list[Material]
    notes: list[Note] = Field(description="笔记，最后改过的排最前（同一刻改的，后建的在前）。")
    note_folders: list[NoteFolder] = Field(
        description="笔记文件夹，上层在前、下层紧跟在它后面；同一层按名字（数字按数值、先不分大小写、中文按码位），同名的先建的在前。",
    )
    writing_rules: list[WritingRule] = []
    locks: list[LockRef] = Field(
        description="作者落的显式锁，只放显式的（作者点上的那一把）。此刻锁没锁（有效锁）= 自己有，或者任一祖先有；前端照 "
        "`contracts/effective-locks-golden.json` 那一份对拍用例自己算。",
    )
    revisions: list[Revision]
    context: list[ContextItem]
    candidates: list[CandidateVersion]
    analysis: list[AnalysisPoint]
    thread: list[ThreadEntry]
