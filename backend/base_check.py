"""保存时检查内容有没有过时（BASECHECK，采纳设计 `docs/ai-decide/design-adopt-on-backend.md` 第八节「2½ 底稿校验」；合同 `contracts/base-check.json`）。

整格覆盖的那几笔保存（正文、章纲、卷纲、节点、卡片描述……，合同里列全）可以带一格 `base`：**这一笔是从哪一份改来的**，键是这一笔写的那几格，值是
改之前的原值（写入链里那一格的已确认值）。后端在写之前、同一个写事务里比：

- 规整（底稿）等于库里存着的 → 照写；
- 不等，但规整（来的值）已经等于存着的 → 也照写（回包丢了、重发的那一笔；另一个窗口刚好存了同一份）；
- 都不等 → 这一格过时了：整笔 409 `base_changed`，一个字不写，回包带 `fields`（过时的那几格）和 `current`（那几格库里现在的值），页面拿它把那一格
  读回来，不用再读一次整本。

「规整」用的是这个接口落库时本来就用的那个函数（章名去编号、卷名去首尾空白、别名逐条去空白去重、多选按选项表排……）：前端已确认值里存的是规整之前
那一份，不先规整就比，这几格每存一次都是误报——所以底稿带原值、不带指纹（CONTROL 11-25 定）。

不带 `base`、或 `base` 里没有某一格：那一格不比（刚升级、没刷新的老页面照旧收）。`base` 里有、这一笔不写的那一格也不比——不写就盖不掉谁。
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable, Mapping
from typing import Any

BASE_CHANGED = "base_changed"

# 409 `detail` 只放原因句，前缀（「保存失败：」「「第三章」的章纲……」）前端加（409 detail 只放原因句，CONTROL 11-12）。
BASE_CHANGED_REASON = "这一项在你编辑期间已被其他地方修改"

# e2e 防误报守卫（单子第 4 步）：设了这个环境变量，每回一次 `base_changed` 就往那个文件里记一行；`frontend/e2e/lib/world.ts` 收尾时读它，
# 没声明「我要撞」的用例却有记录就红。产品里不设。
E2E_LOG_ENV = "NAVELSTAR_E2E_BASE_CHANGED_LOG"

Normalizer = Callable[[Any], Any]


class BaseChanged(Exception):
    """底稿对不上：这一笔一个字不写。`fields` 是过时的那几格（合同里的格名），`current` 是那几格库里现在的值（形状同请求里那一格）。"""

    def __init__(self, fields: list[str], current: dict[str, Any]) -> None:
        super().__init__(BASE_CHANGED_REASON)
        self.fields = fields
        self.current = current


def same(left: Any, right: Any) -> bool:
    """两份 JSON 值一样不一样。按 JSON 比（`True` 和 `1` 不是一回事，键的先后不算）。"""
    return json.dumps(left, ensure_ascii=False, sort_keys=True) == json.dumps(right, ensure_ascii=False, sort_keys=True)


def lenient(normalize: Normalizer) -> Normalizer:
    """底稿那一份按规整函数规整；规整不了（底稿是老页面那一份，现在已经不合规矩了）就原样拿去比——比不上就是过时，不是 422。"""

    def run(value: Any) -> Any:
        try:
            return normalize(value)
        except Exception:  # noqa: BLE001 — 规整函数各自抛各自的校验错，这里一律当「原样」
            return value

    return run


def stale_fields(
    base: Mapping[str, Any] | None,
    incoming: Mapping[str, Any],
    stored: Mapping[str, Any],
    normalize: Mapping[str, Normalizer] | None = None,
) -> list[str]:
    """`base` 里每一格（这一笔也写它的那几格）对不对得上：交回过时的那几格的名字。`stored` 是库里现在的值（形状同请求里那一格）。"""
    if not base:
        return []
    rules = normalize or {}
    out: list[str] = []
    for field, held in base.items():
        if field not in incoming:
            continue
        rule = lenient(rules.get(field, _identity))
        now = stored.get(field)
        if same(rule(held), now):
            continue
        if same(rule(incoming[field]), now):
            continue
        out.append(field)
    return out


class Check:
    """一笔保存里几样底稿一起比，比完一起说：`cells` 比一格一格的，`values` 比一格里按键分的那种（节点、卡上的字段值），`done` 有过时的就抛。"""

    def __init__(self) -> None:
        self.fields: list[str] = []
        self.current: dict[str, Any] = {}

    def cells(
        self,
        base: Mapping[str, Any] | None,
        incoming: Mapping[str, Any],
        stored: Mapping[str, Any],
        normalize: Mapping[str, Normalizer] | None = None,
    ) -> Check:
        for field in stale_fields(base, incoming, stored, normalize):
            self.fields.append(field)
            self.current[field] = stored.get(field)
        return self

    def values(
        self,
        name: str,
        base: Mapping[str, Any] | None,
        incoming: Mapping[str, Any],
        stored: Mapping[str, Any],
        normalize: Normalizer | None = None,
    ) -> Check:
        """`name` 那一格里按键（字段 id）比：`base` / `incoming` 里同一个键都有才比，库里没有这个键算 `None`。过时的记成 `name.键`，`current[name][键]`。"""
        if not base:
            return self
        rule = lenient(normalize or _identity)
        for key, held in base.items():
            if key not in incoming:
                continue
            now = stored.get(key)
            if same(rule(held), now) or same(rule(incoming[key]), now):
                continue
            self.fields.append(f"{name}.{key}")
            self.current.setdefault(name, {})[key] = now
        return self

    def done(self) -> None:
        if self.fields:
            raise BaseChanged(self.fields, self.current)


def verify(
    base: Mapping[str, Any] | None,
    incoming: Mapping[str, Any],
    stored: Mapping[str, Any],
    normalize: Mapping[str, Normalizer] | None = None,
) -> None:
    """同 `stale_fields`，有过时的就抛 `BaseChanged`（带那几格现在的值）。"""
    Check().cells(base, incoming, stored, normalize).done()


def _identity(value: Any) -> Any:
    return value


def response_body(error: BaseChanged) -> dict[str, Any]:
    return {"error": BASE_CHANGED, "detail": BASE_CHANGED_REASON, "fields": error.fields, "current": error.current}


def note_for_e2e(method: str, path: str, error: BaseChanged) -> None:
    """e2e 守卫那一行（见 `E2E_LOG_ENV`）。记不下就算了：守卫是测试那一侧的事，不许因为它让保存回 500。"""
    target = os.environ.get(E2E_LOG_ENV)
    if not target:
        return
    try:
        with open(target, "a", encoding="utf-8") as handle:
            handle.write(json.dumps({"method": method, "path": path, "fields": error.fields}, ensure_ascii=False) + "\n")
    except OSError:
        pass
