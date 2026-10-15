"""自定义模板的结构化字段（作者 2026-10-10，C2）：设定卡分类和故事线共用的一套字段定义、一份校验。

一个模板 = 有序字段表，每个字段 `{id, name, type, options}`：

- `id` 稳定（ULID，前端发）：**值按字段 id 存**，改字段名不动值；
- `type`：`text`（任意值，一段字）/ `single`（单选）/ `multi`（多选，零到多个）；
- `options`：`[{id, label}]`，选项也有稳定 id，**值存选项 id**，改选项文字不动值；任意值字段这一格恒为空表（键总在）。

值的形状：任意值 → 字符串（`""` = 没填）；单选 → 一个选项 id 或 `None`；多选 → 选项 id 的列表（不重复、按选项表次序，`[]` = 没填）。

同一个模板里字段名不重复、同一个字段里选项文字不重复，比的是**空白折叠**之后（`fold`）；名字、选项文字不许空。前端
`frontend/src/fieldTemplates.ts` 同一套规矩。

**AI 那一侧收发的是字段名和选项文字**（`values_from_names` / `values_to_names`）：后端换成 id 存，不认识的字段名、单选给了选项外的、
多选里有选项外的一律拒，回话逐字列出这个模板的字段和合法选项（`describe_fields`），模型照着重提。
"""
from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any, Literal, cast

from .storage import PackageError, new_ulid

FieldType = Literal["text", "single", "multi"]
FIELD_TYPES: tuple[FieldType, ...] = ("text", "single", "multi")
FIELD_TYPE_WORDS: dict[str, str] = {"text": "任意值", "single": "单选", "multi": "多选"}

_ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")

# 预设（合同 `contracts/field-template-presets.json`，前端 `fieldTemplates.ts` 的 `FIELD_TEMPLATE_PRESETS` 同一份；测试钉着三边逐字相等）。
# 派单第二版「故事线」一节的三套，选项文字一字不差；「故事卡」CONTROL 定用任意值（故事卡一百多张，选项表维护不过来）。套用预设 = 照这里
# 铸一份新的字段（新 id），之后作者随便改，和预设再无关系。
PRESETS: list[dict[str, Any]] = [
    {"name": "情绪折线", "fields": [
        {"name": "方向", "type": "single", "options": ["↗ 上行", "↘ 下行", "→ 平"]},
        {"name": "作用", "type": "single", "options": [
            "铺垫", "悬念", "冲突", "转折", "爽点", "反应", "收获", "余韵", "日常", "过渡", "钩子",
        ]},
    ]},
    {"name": "期待账", "fields": [
        {"name": "类型", "type": "single", "options": ["确定", "悬念"]},
        {"name": "期待卡", "type": "text", "options": []},
        {"name": "阶段", "type": "single", "options": ["埋", "加码", "兑现"]},
        {"name": "尺度", "type": "single", "options": ["短线", "长线"]},
    ]},
    {"name": "单元故事", "fields": [
        {"name": "结构", "type": "single", "options": [
            "七步法", "阻碍", "危机", "装B", "探明", "取得", "义举", "好感变化", "受益", "争风吃醋", "发展受阻", "关系危机", "狗粮", "其他",
        ]},
        {"name": "故事卡", "type": "text", "options": []},
    ]},
]


class FieldTemplateError(PackageError):
    """字段表本身不合规矩：名字空 / 重名、类型不认识、选项文字空 / 重复、id 不对、改了类型。"""


class FieldValueError(PackageError):
    """值不合这个字段：单选给了选项外的 id、多选里有选项外的、任意值给的不是字、字段不在模板里。"""


class FieldValuesWouldDropError(PackageError):
    """改字段表要删掉有值的字段 / 选项，但没带 `dropValues: true`（作者没确认）。`impact` 是确认框要的那几个数。

    设定卡分类（`card_categories.update_category`，数的是卡）和故事线的节点模板（`plan.update_story_line`，数的是节点，B 步）共用，
    都回 409 `field_values_would_drop`。
    """

    def __init__(self, impact: dict[str, Any]) -> None:
        super().__init__("removing these fields or options would clear values; confirm with dropValues")
        self.impact = impact


def fold(text: str) -> str:
    """空白折叠：首尾去掉、中间连续空白并成一个空格。字段名、选项文字比重复、AI 按名字找都用它。"""
    return " ".join(text.split())


# ---------------------------------------------------------------------------
# 字段表
# ---------------------------------------------------------------------------


def _require_id(value: Any, what: str) -> str:
    if not isinstance(value, str) or not _ULID.fullmatch(value):
        raise FieldTemplateError(f"{what} id must be a ULID")
    return value


def normalize_template(raw: Any) -> list[dict[str, Any]]:
    """校验一份字段表并整理成存库的样子（名字、选项文字去首尾空白；任意值字段 `options` 为空表）。不合规矩抛 `FieldTemplateError`。"""
    if not isinstance(raw, list):
        raise FieldTemplateError("fields must be a list")
    fields: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_names: set[str] = set()
    for item in raw:
        if not isinstance(item, Mapping):
            raise FieldTemplateError("each field must be an object")
        if set(item) - {"id", "name", "type", "options"}:
            raise FieldTemplateError("field has unknown keys")
        field_id = _require_id(item.get("id"), "field")
        if field_id in seen_ids:
            raise FieldTemplateError("field ids must be unique")
        seen_ids.add(field_id)
        name = item.get("name")
        if not isinstance(name, str) or not fold(name):
            raise FieldTemplateError("field name must not be empty")
        if fold(name) in seen_names:
            raise FieldTemplateError("field names must be unique")
        seen_names.add(fold(name))
        field_type = item.get("type")
        if field_type not in FIELD_TYPES:
            raise FieldTemplateError("field type must be text, single or multi")
        raw_options = item.get("options", [])
        if not isinstance(raw_options, list):
            raise FieldTemplateError("field options must be a list")
        if field_type == "text" and raw_options:
            raise FieldTemplateError("a text field has no options")
        options: list[dict[str, str]] = []
        option_ids: set[str] = set()
        labels: set[str] = set()
        for option in raw_options:
            if not isinstance(option, Mapping) or set(option) != {"id", "label"}:
                raise FieldTemplateError("each option must be {id, label}")
            option_id = _require_id(option.get("id"), "option")
            label = option.get("label")
            if not isinstance(label, str) or not fold(label):
                raise FieldTemplateError("option label must not be empty")
            if option_id in option_ids or fold(label) in labels:
                raise FieldTemplateError("option ids and labels must be unique within a field")
            option_ids.add(option_id)
            labels.add(fold(label))
            options.append({"id": option_id, "label": label.strip()})
        fields.append({"id": field_id, "name": name.strip(), "type": field_type, "options": options})
    return fields


def loads(text: str | None) -> list[dict[str, Any]]:
    """库里存的字段表（JSON 文本）读回来；空 / 坏了都当没有字段（库里只会有校验过的那一份）。"""
    if not text:
        return []
    try:
        value = json.loads(text)
    except ValueError:
        return []
    return cast(list[dict[str, Any]], value) if isinstance(value, list) else []


def dumps(fields: Sequence[Mapping[str, Any]]) -> str:
    return json.dumps(list(fields), ensure_ascii=False)


def require_same_types(old: Sequence[Mapping[str, Any]], new: Sequence[Mapping[str, Any]]) -> None:
    """改模板时同一个字段（同 id）不许换类型：要换就删了重建（删有值的字段先确认，见 `removal`）。"""
    old_types = {str(field["id"]): field["type"] for field in old}
    for field in new:
        before = old_types.get(str(field["id"]))
        if before is not None and before != field["type"]:
            raise FieldTemplateError("a field's type cannot change; delete it and add a new one")


def removal(old: Sequence[Mapping[str, Any]], new: Sequence[Mapping[str, Any]]) -> tuple[list[dict[str, Any]], list[tuple[dict[str, Any], dict[str, Any]]]]:
    """新字段表比旧的少了哪些字段、留下来的字段少了哪些选项：`(删掉的字段, [(字段, 删掉的选项)])`。"""
    new_by_id = {str(field["id"]): field for field in new}
    removed_fields = [dict(field) for field in old if str(field["id"]) not in new_by_id]
    removed_options: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for field in old:
        kept = new_by_id.get(str(field["id"]))
        if kept is None:
            continue
        kept_options = {str(option["id"]) for option in kept.get("options", [])}
        for option in field.get("options", []):
            if str(option["id"]) not in kept_options:
                removed_options.append((dict(field), dict(option)))
    return removed_fields, removed_options


# ---------------------------------------------------------------------------
# 值
# ---------------------------------------------------------------------------


def empty_value(field: Mapping[str, Any]) -> Any:
    return "" if field["type"] == "text" else [] if field["type"] == "multi" else None


def is_empty(value: Any) -> bool:
    return value is None or value == "" or value == []


def normalize_value(field: Mapping[str, Any], value: Any) -> Any:
    """按字段校验一个值（存 id 的那种），回整理过的：多选按选项表次序。不合抛 `FieldValueError`。"""
    field_type = field["type"]
    option_ids = [str(option["id"]) for option in field.get("options", [])]
    if field_type == "text":
        if not isinstance(value, str):
            raise FieldValueError("a text field takes a string")
        return value
    if field_type == "single":
        if value is None:
            return None
        if not isinstance(value, str) or value not in option_ids:
            raise FieldValueError("a single-choice value must be one of the field's option ids")
        return value
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise FieldValueError("a multi-choice value must be a list of option ids")
    if len(set(value)) != len(value):
        raise FieldValueError("a multi-choice value repeats an option")
    if any(item not in option_ids for item in value):
        raise FieldValueError("a multi-choice value must only hold the field's option ids")
    return [option_id for option_id in option_ids if option_id in value]


def normalize_values(fields: Sequence[Mapping[str, Any]], values: Mapping[str, Any]) -> dict[str, Any]:
    """一组值（字段 id → 值）按模板校验：字段 id 必须在这份模板里。"""
    by_id = {str(field["id"]): field for field in fields}
    result: dict[str, Any] = {}
    for field_id, value in values.items():
        field = by_id.get(field_id)
        if field is None:
            raise FieldValueError("value names a field that is not in this template")
        result[field_id] = normalize_value(field, value)
    return result


def value_text(field: Mapping[str, Any], value: Any) -> Any:
    """存的值换成给人 / 给模型看的：任意值原样，单选 → 选项文字或 None，多选 → 选项文字的列表。认不出的选项 id 跳过。"""
    labels = {str(option["id"]): str(option["label"]) for option in field.get("options", [])}
    if field["type"] == "text":
        return value if isinstance(value, str) else ""
    if field["type"] == "single":
        return labels.get(value) if isinstance(value, str) else None
    return [labels[item] for item in value if item in labels] if isinstance(value, list) else []


def values_to_names(fields: Sequence[Mapping[str, Any]], values: Mapping[str, Any]) -> dict[str, Any]:
    """`{字段 id: 值}` → `{字段名: 值的文字}`，按模板次序、只列模板里有的字段（没填的给空值）。"""
    return {str(field["name"]): value_text(field, values.get(str(field["id"]), empty_value(field))) for field in fields}


def summary_line(fields: Sequence[Mapping[str, Any]], values: Mapping[str, Any]) -> str:
    """一行看清字段值：「阵营：正派；境界：金丹；标签：甲、乙」。按模板次序，没填的不列；一格都没填是空串。

    上下文清单里卡的条目用它（前端 `fieldTemplates.ts` 的 `fieldSummaryLine` 同一个拼法，`contracts/context-list-golden.json` 的
    `fieldCase` 钉着两边一样）。
    """
    parts = []
    for field in fields:
        text = value_text(field, values.get(str(field["id"])))
        shown = "、".join(text) if isinstance(text, list) else (text or "")
        if shown:
            parts.append(f"{field['name']}：{shown}")
    return "；".join(parts)


def describe_fields(fields: Sequence[Mapping[str, Any]]) -> str:
    """回话里列模板：「阵营（单选：正派 / 反派）、境界（任意值）」。选项文字逐字。"""
    if not fields:
        return "（这个模板一个字段都没有）"
    parts = []
    for field in fields:
        word = FIELD_TYPE_WORDS[str(field["type"])]
        if field["type"] == "text":
            parts.append(f"{field['name']}（{word}）")
        else:
            labels = " / ".join(str(option["label"]) for option in field.get("options", [])) or "还没有选项"
            parts.append(f"{field['name']}（{word}：{labels}）")
    return "、".join(parts)


def field_for_reader(field: Mapping[str, Any]) -> dict[str, Any]:
    """给模型看的字段：名字、类型、选项文字（不给 id）。"""
    return {"name": field["name"], "type": field["type"], "options": [str(option["label"]) for option in field.get("options", [])]}


class NamedValuesError(ValueError):
    """AI 给的字段名 / 选项文字对不上模板；消息就是回给模型的那一句。"""


def values_from_names(fields: Sequence[Mapping[str, Any]], named: Mapping[str, Any], *, owner: str) -> dict[str, Any]:
    """AI 给的 `{字段名: 值}` 换成 `{字段 id: 值}`（存 id）。`owner` 是回话里怎么叫这个模板（「分类「人物」」）。

    任意值收字符串；单选收选项文字，`None` / 空串 = 清掉；多选收选项文字的数组（单个字符串当一项），`None` = 清掉。名字、选项文字按
    空白折叠比。不认识的字段名、选项外的值抛 `NamedValuesError`，消息逐字列出这个模板的字段和合法选项。
    """
    listing = f"{owner}的字段：{describe_fields(fields)}"
    by_name = {fold(str(field["name"])): field for field in fields}
    result: dict[str, Any] = {}
    for name, value in named.items():
        field = by_name.get(fold(str(name)))
        if field is None:
            raise NamedValuesError(f"{owner}里没有「{name}」这个字段。{listing}")
        options = {fold(str(option["label"])): str(option["id"]) for option in field.get("options", [])}
        labels = " / ".join(str(option["label"]) for option in field.get("options", [])) or "还没有选项"
        if field["type"] == "text":
            if value is None:
                value = ""
            if not isinstance(value, str):
                raise NamedValuesError(f"「{field['name']}」是任意值，要给一段字。{listing}")
            result[str(field["id"])] = value
        elif field["type"] == "single":
            if value is None or value == "":
                result[str(field["id"])] = None
                continue
            if not isinstance(value, str) or fold(value) not in options:
                raise NamedValuesError(f"「{field['name']}」是单选，「{value}」不在选项里，只能从这几个里选一个：{labels}。{listing}")
            result[str(field["id"])] = options[fold(value)]
        else:
            items = [] if value is None else [value] if isinstance(value, str) else value
            if not isinstance(items, list) or not all(isinstance(item, str) for item in items):
                raise NamedValuesError(f"「{field['name']}」是多选，要给选项文字的数组。{listing}")
            outside = [item for item in items if fold(item) not in options]
            if outside:
                raise NamedValuesError(
                    f"「{field['name']}」是多选，「{'、'.join(outside)}」不在选项里，只能从这几个里选：{labels}。{listing}"
                )
            chosen = {options[fold(item)] for item in items}
            result[str(field["id"])] = [str(option["id"]) for option in field.get("options", []) if str(option["id"]) in chosen]
    return result


# ---------------------------------------------------------------------------
# 不随时间的一组值（计划节点，B 步）：`{字段 id: 值}`，没填的格子不存键
# ---------------------------------------------------------------------------


def clean_values(fields: Sequence[Mapping[str, Any]], values: Mapping[str, Any]) -> dict[str, Any]:
    """按模板校验一组值（`normalize_values`），再把空的那几格去掉：节点上没填 = 没有这个键（存库、`GET /work` 都是这样）。"""
    return {field_id: value for field_id, value in normalize_values(fields, values).items() if not is_empty(value)}


def merge_values(current: Mapping[str, Any], changes: Mapping[str, Any]) -> dict[str, Any]:
    """在一组值上改几格（已校验过的）：空值 = 删掉那一格，别的格子（含不在现在模板里、留着不显示的）原样。"""
    merged = dict(current)
    for field_id, value in changes.items():
        if is_empty(value):
            merged.pop(field_id, None)
        else:
            merged[field_id] = value
    return merged


def dropped(old: Sequence[Mapping[str, Any]], new: Sequence[Mapping[str, Any]], values: Mapping[str, Any]) -> dict[str, Any]:
    """字段表从 `old` 换成 `new`，这一组值会变成什么样：删掉的字段那一格没了；删掉的选项，单选那一格没了、多选去掉那一项（去空了
    那一格也没了）。同卡上的 `card_categories._drop_values` 一个规矩。"""
    removed_fields, removed_options = removal(old, new)
    result = {key: value for key, value in values.items() if key not in {str(field["id"]) for field in removed_fields}}
    for field, option in removed_options:
        field_id, option_id = str(field["id"]), str(option["id"])
        value = result.get(field_id)
        if value == option_id:
            result.pop(field_id)
        elif isinstance(value, list) and option_id in value:
            kept = [item for item in value if item != option_id]
            if kept:
                result[field_id] = kept
            else:
                result.pop(field_id)
    return result


def values_impact(
    old: Sequence[Mapping[str, Any]], new: Sequence[Mapping[str, Any]], holders: Iterable[tuple[str, Mapping[str, Any]]],
) -> dict[str, Any]:
    """字段表从 `old` 换成 `new`，会清掉哪几处的值（不随时间的那一种：`holders` 是 `(节点 id, {字段 id: 值})`）：
    `{nodes, fields: [{id, name, nodes}], options: [{fieldId, fieldName, optionId, label, nodes}]}`。`nodes` 是总数（同一个节点几格都要清
    只算一个），`fields` / `options` 只列真有值的那几个——同分类那一套（`card_categories._fields_impact`），数的单位换成节点。"""
    removed_fields, removed_options = removal(old, new)
    rows = [(holder_id, values) for holder_id, values in holders]
    every: set[str] = set()
    fields = []
    for field in removed_fields:
        hit = {holder_id for holder_id, values in rows if not is_empty(values.get(str(field["id"])))}
        every |= hit
        if hit:
            fields.append({"id": field["id"], "name": field["name"], "nodes": len(hit)})
    options = []
    for field, option in removed_options:
        field_id, option_id = str(field["id"]), str(option["id"])
        hit = {
            holder_id for holder_id, values in rows
            if values.get(field_id) == option_id or (isinstance(values.get(field_id), list) and option_id in values[field_id])
        }
        every |= hit
        if hit:
            options.append({"fieldId": field_id, "fieldName": field["name"], "optionId": option_id, "label": option["label"], "nodes": len(hit)})
    return {"nodes": len(every), "fields": fields, "options": options}


def impact_words(impact: Mapping[str, Any]) -> str:
    """影响数说成一句：「「方向」3 个节点、「作用」的选项「爽点」1 个节点」。没有影响是空串。"""
    parts = [f"「{item['name']}」{item['nodes']} 个节点" for item in impact.get("fields", [])]
    parts += [f"「{item['fieldName']}」的选项「{item['label']}」{item['nodes']} 个节点" for item in impact.get("options", [])]
    return "、".join(parts)


# ---------------------------------------------------------------------------
# AI 给的模板（`propose_story_line` 的 template，B 步）：预设名，或字段表 `[{name, type, options}]`（不带 id）
# ---------------------------------------------------------------------------

# 模型有时把类型写成中文：照收，存的照旧是三个英文词。
_TYPE_ALIASES: dict[str, FieldType] = {"text": "text", "single": "single", "multi": "multi", "任意值": "text", "单选": "single", "多选": "multi"}


def preset_named(name: str) -> dict[str, Any] | None:
    return next((preset for preset in PRESETS if fold(str(preset["name"])) == fold(name)), None)


def preset_listing() -> str:
    """回话里列预设：「情绪折线（方向（单选：↗ 上行 / ↘ 下行 / → 平）、作用（单选：…））；期待账（…）；…」。选项文字逐字。"""
    return "；".join(f"{preset['name']}（{describe_fields(_preset_shape(preset))}）" for preset in PRESETS)


def _preset_shape(preset: Mapping[str, Any]) -> list[dict[str, Any]]:
    return [
        {"id": "", "name": field["name"], "type": field["type"], "options": [{"id": "", "label": label} for label in field["options"]]}
        for field in preset["fields"]
    ]


def template_from_names(
    spec: Any, existing: Sequence[Mapping[str, Any]] = (), *, new_id: Callable[[], str] = new_ulid,
) -> list[dict[str, Any]]:
    """AI 给的模板铸成存库的字段表（带 id）。`spec` 是预设名（「情绪折线」），或字段表 `[{name, type, options: [选项文字]}]`。

    `existing` 是这条线现在的模板（`set_template` 时给）：**同名（空白折叠）且同类型**的字段沿用原来的 id，它的选项按文字沿用原来的
    id——模型把模板整份重写一遍、只改了一两处时，没动的那几格值一个不丢；名字或类型变了的就是删了重建（新 id，有值的要清掉，提议里
    说清几处）。别的照预设 / 照字段表铸新 id（套用预设 = 铸一份新的，之后和预设再无关系）。

    不合规矩抛 `NamedValuesError`，消息是回给模型的那一句（中文，说清哪一格、怎么改）。
    """
    if isinstance(spec, str):
        preset = preset_named(spec)
        if preset is None:
            raise NamedValuesError(
                f"没有叫「{spec}」的预设。预设有：{preset_listing()}。也可以直接给字段表：[{{name, type, options}}]，"
                "type 写 text（任意值）、single（单选）或 multi（多选）。"
            )
        raw: list[Any] = list(preset["fields"])
    elif isinstance(spec, list):
        raw = spec
    else:
        raise NamedValuesError(
            f"template 要给预设名（{' / '.join(str(preset['name']) for preset in PRESETS)}），或者字段表 [{{name, type, options}}]。"
        )
    old_by_name = {fold(str(field["name"])): field for field in existing}
    fields: list[dict[str, Any]] = []
    names: set[str] = set()
    for item in raw:
        if not isinstance(item, Mapping):
            raise NamedValuesError("字段表里每一项要写成 {name, type, options}。")
        name = item.get("name")
        if not isinstance(name, str) or not fold(name):
            raise NamedValuesError("字段表里每个字段都要有名字（name）。")
        if fold(name) in names:
            raise NamedValuesError(f"字段名「{name.strip()}」重复了：同一个模板里字段名不能重复。")
        names.add(fold(name))
        field_type = _TYPE_ALIASES.get(str(item.get("type", "")).strip())
        if field_type is None:
            raise NamedValuesError(f"字段「{name.strip()}」的 type 要写 text（任意值）、single（单选）或 multi（多选）。")
        labels = item.get("options") if item.get("options") is not None else []
        if not isinstance(labels, list) or not all(isinstance(label, str) for label in labels):
            raise NamedValuesError(f"字段「{name.strip()}」的 options 要给选项文字的数组。")
        if field_type == "text" and labels:
            raise NamedValuesError(f"字段「{name.strip()}」是任意值（text），没有选项；要从几个里选就写 single 或 multi。")
        if field_type != "text" and not labels:
            raise NamedValuesError(f"字段「{name.strip()}」是{FIELD_TYPE_WORDS[field_type]}，options 至少要给一个选项文字。")
        if any(not fold(label) for label in labels):
            raise NamedValuesError(f"字段「{name.strip()}」的选项文字不能是空的。")
        if len({fold(label) for label in labels}) != len(labels):
            raise NamedValuesError(f"字段「{name.strip()}」的选项文字重复了。")
        old = old_by_name.get(fold(name))
        kept = old if old is not None and old["type"] == field_type else None
        old_options = {fold(str(option["label"])): str(option["id"]) for option in (kept or {}).get("options", [])}
        fields.append({
            "id": str(kept["id"]) if kept is not None else new_id(),
            "name": name.strip(),
            "type": field_type,
            "options": [{"id": old_options.get(fold(label)) or new_id(), "label": label.strip()} for label in labels],
        })
    return normalize_template(fields)


def require_fresh_field_ids(
    conn: sqlite3.Connection, field_ids: Sequence[str], *, category_id: str | None = None, line_id: str | None = None,
    held_values_are_own: bool = False,
) -> None:
    """新加进一个模板（`category_id` 那个分类，或 `line_id` 那条线）的字段 id：不许是别的分类、别的线的模板在用的，也不许已经有值（卡上
    `card_field_value`、节点上 `plan_node.fields_json`——删掉的分类、改掉的模板留下的）。值按字段 id 存，撞了就会读到别人的值。

    `held_values_are_own`：照原 id 把一个删掉的分类建回来（撤回 AI 提议的删分类，作者 10-14 分类工具）。卡上留着的这些字段 id 的值就是
    它自己的——删分类只删分类、不删值（卡先用 set_type 挪走的，值照旧留在卡上、不显示）——建回来等于回到删之前，不算撞；别的分类、
    别的线的模板在用这些 id 照旧拒。"""
    wanted = set(field_ids)
    if not wanted:
        return
    for table, own in (("card_category", category_id), ("story_line", line_id)):
        for row in conn.execute(f"SELECT id, fields FROM {table}"):
            if row["id"] != own and {str(field["id"]) for field in loads(row["fields"])} & wanted:
                raise FieldTemplateError("field id is already used by another category" if table == "card_category" else "field id is already used by another story line")
    if held_values_are_own:
        return
    for field_id in wanted:
        if conn.execute("SELECT 1 FROM card_field_value WHERE field_id=? LIMIT 1", (field_id,)).fetchone() is not None:
            raise FieldTemplateError("field id already holds values")
    for row in conn.execute("SELECT fields_json FROM plan_node WHERE fields_json<>'{}'"):
        if set(loads_values(row["fields_json"])) & wanted:
            raise FieldTemplateError("field id already holds values")


def loads_values(text: str | None) -> dict[str, Any]:
    """节点上存的一组值（`plan_node.fields_json`）读回来；空 / 坏了都当没填（库里只会有校验过的那一份）。"""
    if not text:
        return {}
    try:
        value = json.loads(text)
    except ValueError:
        return {}
    return cast(dict[str, Any], value) if isinstance(value, dict) else {}
