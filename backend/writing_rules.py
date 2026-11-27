from __future__ import annotations

import json
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

from . import base_check, tombstone_more
from .rule_scopes import RuleScopeError, normalize_scope
from .storage import NotFoundError, PackageError, open_package


class WritingRuleConstraintError(PackageError): pass

def _now() -> str: return datetime.now(UTC).isoformat().replace('+00:00','Z')
def _text(value: str) -> str:
    value=value.strip()
    if not value: raise WritingRuleConstraintError('writing rule text must not be empty')
    return value

def _given_time(value: str | None) -> str | None:
    """建守则时带来的 `createdAt` / `updatedAt`：不给是 `None`（照旧记现在）；给了要是 ISO 时间，否则 422——守则按 `created_at, id` 排，
    一串不是时间的字会把它排到别处去（同 `notes._given_time`）。"""
    if value is None:
        return None
    try:
        datetime.fromisoformat(str(value))  # 3.11 起认结尾的「Z」（`_now` 写的就是它）
    except ValueError as exc:
        raise WritingRuleConstraintError('createdAt / updatedAt must be an ISO timestamp') from exc
    return str(value)


def _scope(value: Any) -> str:
    """收进来的适用范围存成 JSON（`rule_scopes.normalize_scope`）；不认识的档 422。"""
    try:
        return json.dumps(normalize_scope(value))
    except RuleScopeError as exc:
        raise WritingRuleConstraintError(str(exc)) from exc


def create_writing_rule(
    package_path: str, text: str, rule_id: str | None = None, source_change_item_id: str | None = None,
    *, enabled: bool | None = None, created_at: str | None = None, updated_at: str | None = None,
    scope: list[str] | None = None,
) -> dict[str, int]:
    """建一条守则。不给 `enabled` 是启用，不给时间是现在。

    ~~启用、时间由后端记~~：撤回 AI 提议的「删守则」要一样不少地放回（F 单，作者 10-15「建议做的全做」）——同 id、同正文、同启用、
    同 createdAt / updatedAt、同 sourceChangeItemId。守则按 `created_at, id` 排，时刻记成现在它就跑到最后去了。所以多三格可选，
    **只有撤回删守则时前端带**（照 G 单 `notes.create_note` 收 createdAt / updatedAt 的写法）；只给一格时间的，另一格是现在。

    `scope`：适用范围（`rule_scopes`），不给 / 空 = 全部。
    """
    value = _text(text); created, updated = _given_time(created_at), _given_time(updated_at); rid = rule_id or uuid.uuid4().hex
    scope_json = _scope(scope)
    now = _now() if created is None or updated is None else ''
    with open_package(package_path) as c:
        c.execute('BEGIN IMMEDIATE')
        if c.execute('SELECT 1 FROM writing_rule WHERE id=?', (rid,)).fetchone() is not None:
            raise PackageError('rule_exists')
        # 按列名插（~~按位置插 6 个值~~）：第 14 版多了 `scope` 一列。
        c.execute(
            'INSERT INTO writing_rule(id,text,enabled,created_at,updated_at,source_change_item_id,scope) VALUES (?,?,?,?,?,?,?)',
            (rid, value, 0 if enabled is False else 1, created or now, updated or now, source_change_item_id, scope_json),
        )
        c.execute('UPDATE work SET revision=revision+1 WHERE id=1'); rev = c.execute('SELECT revision FROM work WHERE id=1').fetchone()[0]; c.commit()
    return {'revision': rev}

def _base_text(value: Any) -> Any:
    """守则正文那种「去首尾空白再存」的格：底稿也照它规整了再比（BASECHECK）。"""
    return value.strip() if isinstance(value, str) else value


def _base_scope(value: Any) -> Any:
    """适用范围底稿照 `normalize_scope` 规整（去重、按固定次序）再比；规整不了原样（`base_check.lenient`）。"""
    return normalize_scope(value)


def update_writing_rule(package_path: str, rid: str, changes: dict[str,Any], base: Mapping[str, Any] | None = None) -> dict[str,int]:
    """改一条守则的正文 / 启用 / 适用范围（`scope`，空 = 全部）。`updatedAt`（F 单）：**只有撤回 AI 提议的「改守则一格」时前端带**，连最后修改时间一起写回去（照 G 单
    `notes.update_note` 收的 `updatedAt`）——不然撤回之后那一格回去了、最后修改时间却成了撤回那一刻，不是原样。不给照旧是现在；
    只给它、不给正文 / 启用照旧是空更新。"""
    if not changes or not any(k in changes for k in ('text','enabled','scope')): raise WritingRuleConstraintError('writing rule update is empty')
    given = _given_time(changes.get('updatedAt'))
    with open_package(package_path) as c:
        c.execute('BEGIN IMMEDIATE'); row=c.execute('SELECT text,enabled,scope FROM writing_rule WHERE id=?',(rid,)).fetchone()
        if row is None: raise NotFoundError('no such writing rule')
        # BASECHECK：正文 / 开关 / 范围三格收底稿；`updatedAt` 不收（只存不比，撤回时写回旧时间用的，会往回走）。
        base_check.verify(
            base,
            {key: changes[key] for key in ('text', 'enabled', 'scope') if key in changes},
            {'text': row[0], 'enabled': bool(row[1]), 'scope': base_check.lenient(_base_scope)(json.loads(row[2] or '[]'))},
            {'text': _base_text, 'enabled': bool, 'scope': _base_scope},
        )
        vals: list[str | int] = []; sets: list[str] = []
        if 'text' in changes: sets.append('text=?'); vals.append(_text(changes['text']))
        if 'enabled' in changes: sets.append('enabled=?'); vals.append(1 if changes['enabled'] else 0)
        if 'scope' in changes: sets.append('scope=?'); vals.append(_scope(changes['scope']))
        sets.append('updated_at=?'); vals.append(given or _now()); vals.append(rid)
        c.execute(f'UPDATE writing_rule SET {", ".join(sets)} WHERE id=?',vals); c.execute('UPDATE work SET revision=revision+1 WHERE id=1'); rev=c.execute('SELECT revision FROM work WHERE id=1').fetchone()[0]; c.commit()
    return {'revision':rev}

def _delete_writing_rule_conn(c: Any, rid: str, *, tombstone: bool = False) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """在给定的写事务里删一条守则：不提交、不 bump、不存墓碑（采纳「删守则」那一笔在同一个事务里先核判定读的那一份，单子 order-adopt-b5）。"""
    if c.execute('SELECT 1 FROM writing_rule WHERE id=?',(rid,)).fetchone() is None: raise NotFoundError('no such writing rule')
    payload = tombstone_more.capture(c, 'writingRuleRemove', rid) if tombstone else None  # 单 31 第一步 ①
    c.execute('DELETE FROM writing_rule WHERE id=?',(rid,))
    return {'deleted':[rid]}, payload

def delete_writing_rule(package_path: str, rid: str, *, tombstone: bool = False) -> dict[str,Any]:
    with open_package(package_path) as c:
        c.execute('BEGIN IMMEDIATE')
        body, payload = _delete_writing_rule_conn(c, rid, tombstone=tombstone)
        c.execute('UPDATE work SET revision=revision+1 WHERE id=1'); rev=c.execute('SELECT revision FROM work WHERE id=1').fetchone()[0]; c.commit()
    return tombstone_more.attach(package_path, {'revision':rev,**body}, 'writingRuleRemove', rid, payload)
