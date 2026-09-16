from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from .storage import NotFoundError, PackageError, open_package


class WritingRuleConstraintError(PackageError): pass

def _now() -> str: return datetime.now(UTC).isoformat().replace('+00:00','Z')
def _text(value: str) -> str:
    value=value.strip()
    if not value: raise WritingRuleConstraintError('writing rule text must not be empty')
    return value

def create_writing_rule(package_path: str, text: str, rule_id: str | None = None, source_change_item_id: str | None = None) -> dict[str, int]:
    value = _text(text); now = _now(); rid = rule_id or uuid.uuid4().hex
    with open_package(package_path) as c:
        c.execute('BEGIN IMMEDIATE')
        if c.execute('SELECT 1 FROM writing_rule WHERE id=?', (rid,)).fetchone() is not None:
            raise PackageError('rule_exists')
        c.execute('INSERT INTO writing_rule VALUES (?,?,?,?,?,?)', (rid, value, 1, now, now, source_change_item_id))
        c.execute('UPDATE work SET revision=revision+1 WHERE id=1'); rev = c.execute('SELECT revision FROM work WHERE id=1').fetchone()[0]; c.commit()
    return {'revision': rev}

def update_writing_rule(package_path: str, rid: str, changes: dict[str,Any]) -> dict[str,int]:
    if not changes or not any(k in changes for k in ('text','enabled')): raise WritingRuleConstraintError('writing rule update is empty')
    with open_package(package_path) as c:
        c.execute('BEGIN IMMEDIATE'); row=c.execute('SELECT text,enabled FROM writing_rule WHERE id=?',(rid,)).fetchone()
        if row is None: raise NotFoundError('no such writing rule')
        vals: list[str | int] = []; sets: list[str] = []
        if 'text' in changes: sets.append('text=?'); vals.append(_text(changes['text']))
        if 'enabled' in changes: sets.append('enabled=?'); vals.append(1 if changes['enabled'] else 0)
        sets.append('updated_at=?'); vals.append(_now()); vals.append(rid)
        c.execute(f'UPDATE writing_rule SET {", ".join(sets)} WHERE id=?',vals); c.execute('UPDATE work SET revision=revision+1 WHERE id=1'); rev=c.execute('SELECT revision FROM work WHERE id=1').fetchone()[0]; c.commit()
    return {'revision':rev}

def delete_writing_rule(package_path: str, rid: str) -> dict[str,Any]:
    with open_package(package_path) as c:
        c.execute('BEGIN IMMEDIATE')
        if c.execute('SELECT 1 FROM writing_rule WHERE id=?',(rid,)).fetchone() is None: raise NotFoundError('no such writing rule')
        c.execute('DELETE FROM writing_rule WHERE id=?',(rid,)); c.execute('UPDATE work SET revision=revision+1 WHERE id=1'); rev=c.execute('SELECT revision FROM work WHERE id=1').fetchone()[0]; c.commit()
    return {'revision':rev,'deleted':[rid]}
