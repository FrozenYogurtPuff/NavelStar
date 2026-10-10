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
from collections.abc import Mapping, Sequence
from typing import Any, Literal, cast

from .storage import PackageError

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
