"""锁定（作者 10-21）：卷、章、节拍、故事线、计划节点、时间点、设定卡（整张或某一版）、参考资料可以落锁；落了锁，AI 那一侧只能读。

> 可以给一个锁定icon，可以对卷、章节、节拍落锁，可以对故事计划落锁，可以对时间轴落锁，可以对卡片整体或某个版本落锁，可以对参考资料落锁。
> 落锁后ai工具将在这些内容上面只读，ai工具能够看到这些已经定版不能修改（只有用户本人通过前端能修改），并且ai工具在这些修改上的尝试都会
> 回报错误。对卷落锁时，就会自动给所有章节落继承锁……总之就是其他软件中老生常谈的层次中多选的那些逻辑。

这一份管四样，后端各处只认这里：

- **层级**（`LockTree`）：卷 → 章 → 节拍；故事线 → 计划节点 → 子节点；分组 → 时间点（时间轴的上一级只会是分组，锁一个分组就是锁它底下所有
  时间点）；设定卡 / 关系卡 → 它的每一版（最初那一版 `origin`，再加有描述快照或字段值的那几个时间点）；参考资料单独一层。
- **有效锁**（`effective_locks`）：自己有显式锁，或者任一祖先有。库里只存显式的（`storage.LOCK_TABLE`），前端照同一份对拍用例
  （`contracts/effective-locks-golden.json`）自己算。
- **点一下**（`toggled_locks` / `toggle_lock`）：层次多选那一套，见 `toggled_locks`。
- **AI 那一侧**：记提议之前按「这一条会动到哪几样」（`PROPOSAL_TOUCHES`，69 类提议各一行）查有效锁，锁着就回一句中文（`LockedTarget`，
  走普通的工具错误，不抛 `ModelRetry`——连错会整轮中断）；读工具给锁着的那几样带上 `locked` 标记（`LockState.mark`）。作者从界面改不查锁。
"""
from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NamedTuple

from . import cards as _cards  # noqa: F401  # 卡的 loader 跟着 cards 登记：这里读的作品里要有卡
from .change_set import InvalidTarget
from .storage import LOCK_KINDS, LOCK_TABLE, NotFoundError, load_work, open_package, read_lock_rows

ORIGIN_VERSION = "origin"
"""卡的最初那一版（没有时间点的那一份描述、字段值）的版本键。同 AI 工具里 `at` 写的 `origin`。"""

LOCKED_NOTE = "定版，只读"
"""读工具给锁着的那一样带的那一句（`locked_note`）。"""

OPENING_LOCKS_LINE = "带『定版』的内容作者已锁定，只能读、不能改、也不要提议改。"
"""书里有锁时，每一轮开场那一段里的一句（`agent.dispatch` 的 `round_text`）。没有锁的书不出现，开场一个字都不变。"""


class LockRef(NamedTuple):
    """一把锁的目标：种类、id，卡的某一版另带版本键（时间点 id 或 `origin`），别的种类是 None。"""

    kind: str
    id: str
    version: str | None = None


class LockedTarget(InvalidTarget):
    """AI 想动锁着的东西：那一句中文原样回给模型（各个 propose 工具照 `InvalidTarget` 那样接住，回普通的工具错误）。"""


def lock_ref(kind: str, target_id: str, version_key: str | None = None) -> LockRef:
    """接口传进来的 `{kind, id, versionKey}` 认成一个 `LockRef`；种类不认识、版本键该有没有、id 是空的，都是 `ValueError`。"""
    if kind not in LOCK_KINDS:
        raise ValueError(f"kind 只能是 {', '.join(LOCK_KINDS)}")
    if not target_id:
        raise ValueError("id 不能是空的")
    if kind == "card_version":
        if not version_key:
            raise ValueError("card_version 要带 versionKey：时间点 id，最初那一版写 origin")
        return LockRef(kind, target_id, version_key)
    if version_key:
        raise ValueError("只有 card_version 带 versionKey")
    return LockRef(kind, target_id, None)


def locks_of(work: Mapping[str, Any]) -> list[LockRef]:
    """作品（`GET /work` 那一份）里的显式锁。"""
    out: list[LockRef] = []
    for row in work.get("locks") or []:
        if isinstance(row, Mapping) and isinstance(row.get("kind"), str) and isinstance(row.get("id"), str):
            version = row.get("versionKey")
            out.append(LockRef(str(row["kind"]), str(row["id"]), version if isinstance(version, str) and version else None))
    return out


def lock_json(ref: LockRef) -> dict[str, Any]:
    return {"kind": ref.kind, "id": ref.id, "versionKey": ref.version}


def sorted_locks(refs: Iterable[LockRef]) -> list[LockRef]:
    """同 `storage.read_lock_rows` 的排法：种类先后、id、版本。"""
    order = {kind: index for index, kind in enumerate(LOCK_KINDS)}
    return sorted(set(refs), key=lambda ref: (order.get(ref.kind, len(order)), ref.id, ref.version or ""))


def card_versions(card: Mapping[str, Any]) -> list[str]:
    """一张卡有哪几版：最初那一版（`origin`），再加有描述快照或字段值的那几个时间点（按 id 排）。"""
    keys: set[str] = set()
    snapshots = card.get("snapshots")
    if isinstance(snapshots, Mapping):
        keys.update(str(key) for key in snapshots if key)
    values = card.get("fieldValues")
    if isinstance(values, Mapping):
        for by_time in values.values():
            if isinstance(by_time, Mapping):
                keys.update(str(key) for key in by_time if key)
    return [ORIGIN_VERSION, *sorted(keys - {ORIGIN_VERSION})]


def _items(work: Mapping[str, Any], key: str) -> list[Mapping[str, Any]]:
    return [item for item in work.get(key) or [] if isinstance(item, Mapping)]


def _position(item: Mapping[str, Any]) -> tuple[int, str]:
    value = item.get("position")
    return (value if isinstance(value, int) else 0, str(item.get("id", "")))


def _quoted(word: str, title: Any) -> str:
    text = str(title or "").strip()
    return f"{word}「{text}」" if text else f"未命名的{word}"


class LockTree:
    """作品里能锁的每一样、它的上一级和下一级、叫什么（报错里说的名字，对作者说的那种）。"""

    def __init__(self, work: Mapping[str, Any]) -> None:
        self.parent: dict[LockRef, LockRef] = {}
        self.children: dict[LockRef, list[LockRef]] = {}
        self.names: dict[LockRef, str] = {}
        links: list[tuple[LockRef, LockRef | None]] = []

        def add(ref: LockRef, parent: LockRef | None, name: str) -> None:
            self.names[ref] = name
            self.children.setdefault(ref, [])
            links.append((ref, parent))

        volumes = sorted(_items(work, "volumes"), key=_position)
        volume_ids = {str(volume.get("id")) for volume in volumes}
        for volume in volumes:
            add(LockRef("volume", str(volume.get("id"))), None, _quoted("卷", volume.get("title")))
        volume_rank = {str(volume.get("id")): index for index, volume in enumerate(volumes)}

        def narrative(chapter: Mapping[str, Any]) -> tuple[int, int, int, str]:
            # 同 `list_chapters` 的目录先后：有卷的按卷序、卷里的章序，没卷的排在最后。
            volume_id = str(chapter.get("volumeId"))
            if volume_id in volume_rank:
                return (0, volume_rank[volume_id], *_position(chapter))
            return (1, 0, *_position(chapter))

        for number, chapter in enumerate(sorted(_items(work, "chapters"), key=narrative), start=1):
            chapter_ref = LockRef("chapter", str(chapter.get("id")))
            title = str(chapter.get("title") or "").strip()
            volume_id = str(chapter.get("volumeId"))
            add(chapter_ref, LockRef("volume", volume_id) if volume_id in volume_ids else None,
                f"第{number}章「{title}」" if title else f"第{number}章")
            for beat in sorted((beat for beat in chapter.get("beats") or [] if isinstance(beat, Mapping)), key=_position):
                add(LockRef("beat", str(beat.get("id"))), chapter_ref, _quoted("节拍", beat.get("title")))

        lines = sorted(_items(work, "lines"), key=_position)
        line_ids = {str(line.get("id")) for line in lines}
        for line in lines:
            add(LockRef("story_line", str(line.get("id"))), None, _quoted("故事线", line.get("title")))
        nodes = sorted(_items(work, "nodes"), key=_position)
        node_ids = {str(node.get("id")) for node in nodes}
        for node in nodes:
            parent_id, line_id = str(node.get("parentId")), str(node.get("lineId"))
            parent = (LockRef("plan_node", parent_id) if parent_id in node_ids
                      else LockRef("story_line", line_id) if line_id in line_ids else None)
            add(LockRef("plan_node", str(node.get("id"))), parent, _quoted("计划节点", node.get("title")))

        time_nodes = sorted(_items(work, "timeNodes"), key=_position)
        time_ids = {str(node.get("id")) for node in time_nodes}
        self.time_names = {str(node.get("id")): str(node.get("title") or "").strip() for node in time_nodes}
        for node in time_nodes:
            parent_id = str(node.get("parentId"))
            add(LockRef("time_point", str(node.get("id"))), LockRef("time_point", parent_id) if parent_id in time_ids else None,
                _quoted("分组" if node.get("kind") == "folder" else "时间点", node.get("title")))

        concepts = _items(work, "concepts")
        concept_titles = {str(card.get("id")): str(card.get("title") or "").strip() or "未命名" for card in concepts}
        self.card_versions: dict[str, list[str]] = {}
        for word, card in [("设定卡", card) for card in concepts] + [("关系卡", card) for card in _items(work, "relations")]:
            card_id = str(card.get("id"))
            card_ref = LockRef("card", card_id)
            if word == "设定卡":
                name = _quoted(word, card.get("title"))
            else:
                ends = "—".join(concept_titles.get(str(card.get(end)), "未命名") for end in ("aId", "bId"))
                name = f"{word}「{ends}」"
            add(card_ref, None, name)
            versions = card_versions(card)
            self.card_versions[card_id] = versions
            for version in versions:
                when = "最初那一版" if version == ORIGIN_VERSION else f"「{self.time_names.get(version) or version}」那一版"
                add(LockRef("card_version", card_id, version), card_ref, f"{name}{when}")

        for material in sorted(_items(work, "materials"), key=_position):
            add(LockRef("material", str(material.get("id"))), None, _quoted("参考资料", material.get("title")))

        for ref, parent in links:
            if parent is not None and parent in self.names:
                self.parent[ref] = parent
                self.children[parent].append(ref)

    def __contains__(self, ref: object) -> bool:
        return ref in self.names

    def ancestors(self, ref: LockRef) -> list[LockRef]:
        """从上一级往上，一直到最上面那一级。"""
        out: list[LockRef] = []
        seen = {ref}
        current = self.parent.get(ref)
        while current is not None and current not in seen:
            out.append(current)
            seen.add(current)
            current = self.parent.get(current)
        return out

    def descendants(self, ref: LockRef) -> list[LockRef]:
        """它底下的每一样（不含它自己），先上后下。"""
        out: list[LockRef] = []
        seen = {ref}
        stack = list(reversed(self.children.get(ref, [])))
        while stack:
            current = stack.pop()
            if current in seen:
                continue
            seen.add(current)
            out.append(current)
            stack.extend(reversed(self.children.get(current, [])))
        return out

    def subtree(self, ref: LockRef) -> list[LockRef]:
        return [ref, *self.descendants(ref)]


def effective_locks(work: Mapping[str, Any], locks: Iterable[LockRef] | None = None, tree: LockTree | None = None) -> frozenset[LockRef]:
    """此刻锁着的每一样：显式锁本身，加上它底下的每一样。`locks` 不给就用作品里那一份（`work["locks"]`）。

    纯函数：前端那一份（`frontend/src/locks.ts` 的 `effectiveLocks`）和它用同一份对拍用例（`contracts/effective-locks-golden.json`）守着。
    """
    tree = tree if tree is not None else LockTree(work)
    out: set[LockRef] = set()
    for ref in (locks_of(work) if locks is None else locks):
        out.add(ref)
        out.update(tree.descendants(ref))
    return frozenset(out)


def _normalized(tree: LockTree, explicit: set[LockRef]) -> set[LockRef]:
    """规整：祖先已经有显式锁的，自己那一把是多余的，删掉（有效锁一样不变）。"""
    return {ref for ref in explicit if not any(ancestor in explicit for ancestor in tree.ancestors(ref))}


def toggled_locks(work: Mapping[str, Any], locks: Iterable[LockRef], ref: LockRef, tree: LockTree | None = None) -> set[LockRef]:
    """作者点了一下 `ref` 之后的显式锁（单子「点一下的规矩」，层次多选那一套）：

    1. 它此刻没锁：给它加一把，它底下多余的显式锁删掉（规整）。
    2. 它自己有显式锁：删掉。
    3. 它只是继承来的锁（祖先 A 有显式锁）：删掉 A 的锁；从 A 往下到它的上一级，每一层把路径之外的兄弟都加上显式锁；它自己不锁。结果是它开了锁，
       兄弟和旁支照旧锁着，A 和路径上的各级不再锁——作者那一句「点其中一个节拍，这一章取消锁定，其他节拍有锁，刚开锁的那个没锁」。

    不自动往上并：子项全锁了，不把上一级改成显式锁。祖先里有不止一把显式锁的（只有直接改库才造得出），从最上面那一把算起。
    """
    tree = tree if tree is not None else LockTree(work)
    if ref not in tree:
        raise NotFoundError("没有这一样可以锁")
    explicit = set(locks)
    if ref in explicit:
        explicit.discard(ref)
        return _normalized(tree, explicit)
    path = tree.ancestors(ref)
    locked = [ancestor for ancestor in path if ancestor in explicit]
    if not locked:
        explicit.add(ref)
        explicit.difference_update(tree.descendants(ref))
        return _normalized(tree, explicit)
    chain = list(reversed(path[: path.index(locked[-1]) + 1]))
    explicit.difference_update(chain)
    for level, on_path in zip(chain, [*chain[1:], ref], strict=True):
        explicit.update(child for child in tree.children.get(level, []) if child != on_path)
    return _normalized(tree, explicit)


# ---------------------------------------------------------------------------
# 库：点一下（`POST /locks/toggle`）
# ---------------------------------------------------------------------------


def _now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def toggle_lock(package_path: str | Path, kind: str, target_id: str, version_key: str | None = None) -> dict[str, Any]:
    """点一下（`toggled_locks`），一个事务里写完：增删显式锁、`revision` 加一。回 `{revision, locks}`（这一下之后的显式锁）。

    事务一开头就拿写锁（`BEGIN IMMEDIATE`），作品照拿到写锁之后那一刻读：别的写入者排在后面，读到的层级到提交为止都不会变。
    """
    ref = lock_ref(kind, target_id, version_key)
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            work = load_work(package_path)
            before = {LockRef(*row) for row in read_lock_rows(conn)}
            after = toggled_locks(work, before, ref)
            for gone in before - after:
                conn.execute(f"DELETE FROM {LOCK_TABLE} WHERE kind=? AND target_id=? AND version_key=?",
                             (gone.kind, gone.id, gone.version or ""))
            stamp = _now()
            conn.executemany(
                f"INSERT INTO {LOCK_TABLE}(kind, target_id, version_key, created_at) VALUES(?,?,?,?)",
                [(new.kind, new.id, new.version or "", stamp) for new in sorted_locks(after - before)],
            )
            conn.execute("UPDATE work SET revision = revision + 1 WHERE id = 1")
            revision = int(conn.execute("SELECT revision FROM work WHERE id = 1").fetchone()[0])
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision, "locks": [lock_json(one) for one in sorted_locks(after)]}


# ---------------------------------------------------------------------------
# AI 那一侧
# ---------------------------------------------------------------------------


class LockState:
    """一份作品此刻的锁：层级、显式锁、有效锁，加上报错、读工具标记要的几样。"""

    def __init__(self, work: Mapping[str, Any]) -> None:
        self.work = work
        self.tree = LockTree(work)
        self.explicit = frozenset(locks_of(work))
        self.effective = effective_locks(work, self.explicit, self.tree)

    def locked(self, ref: LockRef) -> bool:
        return ref in self.effective

    def cause(self, ref: LockRef) -> LockRef | None:
        """锁着它的那一把显式锁：它自己的，或者最近一个有显式锁的祖先。没锁是 None。"""
        if ref in self.explicit:
            return ref
        return next((ancestor for ancestor in self.tree.ancestors(ref) if ancestor in self.explicit), None)

    def name(self, ref: LockRef) -> str:
        return self.tree.names.get(ref, ref.id)

    def mark(self, kind: str, target_id: Any, version: str | None = None) -> dict[str, Any]:
        """读工具给一样东西带的标记：锁着是 `{locked: true, locked_note: 定版，只读}`，没锁什么都不加（没有锁的书，读工具的回包一个字不变）。"""
        if not self.locked(LockRef(kind, str(target_id), version)):
            return {}
        return {"locked": True, "locked_note": LOCKED_NOTE}

    def message(self, ref: LockRef, how: str) -> str:
        """AI 想动 `ref` 时回的那一句。`how`：edit 改它、into 往它里面加（或挪进去）、version 给这张卡加它还没有的一版、inside 这一条会连带动到它。"""
        cause = self.cause(ref)
        verb = {
            "into": "不能往里面加、也不能把东西挪进来", "version": "不能给它加新的一版", "inside": "这一条会连带动到它，不能这样改",
        }.get(how, "不能改")
        if cause is None or cause == ref:
            return f"『{self.name(ref)}』已经由作者锁定（定版），只能读，{verb}；别再对它提议。"
        return f"『{self.name(ref)}』在作者锁定（定版）的『{self.name(cause)}』里，只能读，{verb}；别再对它提议。"


Touch = tuple[LockRef, str]
"""一条提议会动到的一样：`(那一样, 怎么动)`，怎么动见 `LockState.message`。"""
Toucher = Callable[[LockState, Mapping[str, Any], Mapping[str, Any]], list[Touch]]


def _s(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _one(kind: str, *keys: str, how: str = "edit", where: str = "target") -> Toucher:
    """target（或 payload）里 `keys` 头一个有值的那一格指的那一样。"""
    def touches(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
        source = target if where == "target" else payload
        value = next((found for found in (_s(source.get(key)) for key in keys) if found is not None), None)
        return [] if value is None else [(LockRef(kind, value), how)]
    return touches


def _whole(kind: str, key: str) -> Toucher:
    """删掉 / 拆开那一样：它自己，加它底下的每一样（底下有一把显式锁也不行）。"""
    def touches(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
        value = _s(target.get(key))
        if value is None:
            return []
        ref = LockRef(kind, value)
        return [(ref, "edit"), *((one, "inside") for one in state.tree.descendants(ref))]
    return touches


def _all(*touchers: Toucher) -> Toucher:
    def touches(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
        return [touch for toucher in touchers for touch in toucher(state, target, payload)]
    return touches


def _none(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
    return []


def _many(kind: str, key: str) -> Toucher:
    """合并那几样：每一样连它底下的。"""
    def touches(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
        out: list[Touch] = []
        values = target.get(key)
        for value in values if isinstance(values, list) else []:
            if not _s(value):
                continue
            ref = LockRef(kind, value)
            out.append((ref, "edit"))
            out.extend((one, "inside") for one in state.tree.descendants(ref))
        return out
    return touches


# --- 正文 -------------------------------------------------------------------


def _utf16_len(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def _paragraph_spans(text: str) -> list[tuple[int, int]]:
    """各段的 UTF-16 区间 [起, 止)，编号同 `read_chapter` 给的、`propose_text_change` 认的段号（`agent_tools._paragraph_spans`）。"""
    spans: list[tuple[int, int]] = []
    offset = 0
    for piece in re.split(r"(\n(?:[\t ]*\n)*)", text):
        size = _utf16_len(piece)
        if piece and not piece.startswith("\n"):
            spans.append((offset, offset + size))
        offset += size
    return spans


def _int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _anchor_spans(text: str, anchor: str) -> list[tuple[int, int]]:
    """锚点（抄原文改的那一句）在正文里的每一处，UTF-16 的 [起, 止)：从前往后找、不重叠，同前端 `changeList.countOccurrences`（作者「就用这一处」
    挑的就是这几处，第 i 处就是那边的 `index` i）。"""
    out: list[tuple[int, int]] = []
    if not anchor:
        return out
    size = _utf16_len(anchor)
    seen, offset = 0, 0
    at = text.find(anchor)
    while at != -1:
        offset += _utf16_len(text[seen:at])
        out.append((offset, offset + size))
        seen = at
        at = text.find(anchor, at + len(anchor))
    return out


def _text_spans(text: str, target: Mapping[str, Any]) -> list[tuple[int, int]]:
    """一条正文提议改到哪几截（UTF-16）。挨着的也算：插在两段之间的，前后两段都算碰到（插进来的字归谁，要等采纳时前端重排节拍才定）。

    锚点在章里不止一处的不走这里，每一处各量（`_occurrence_spans`，EXP-BATCH4 单 19 · P4）。"""
    spans = _paragraph_spans(text)
    count = len(spans)
    after = _int(target.get("after_paragraph"))
    start = _int(target.get("replace_from"))
    end = _int(target.get("replace_to"))
    if start is None:
        start, end = _int(target.get("delete_from")), _int(target.get("delete_to"))
    if after is not None:
        return [spans[number - 1] for number in (after, after + 1) if 1 <= number <= count]
    if start is not None and end is not None:
        return [spans[number - 1] for number in range(max(start, 1), min(end, count) + 1)]
    anchor = target.get("anchor")
    hits = _anchor_spans(text, anchor) if isinstance(anchor, str) else []
    if len(hits) == 1:
        return hits
    # 没有锚、没有段号的插入落在章末（前端 `assessTextInsert`）：最后一段，和停在章末的那一点。锚在章里找不到的（书在记下以后改过）照旧也按这里量。
    tail = _utf16_len(text)
    return [*spans[-1:], (tail, tail)]


def _occurrence_spans(text: str, target: Mapping[str, Any]) -> list[tuple[int, int]] | None:
    """抄原文改的那一句在章里不止一处时，每一处各一截（`_anchor_spans`）；说段号的、没有锚的、锚只有一处或者一处都没有的是 None（照 `_text_spans` 量）。"""
    start, end = _int(target.get("replace_from")), _int(target.get("replace_to"))
    if start is None:
        start, end = _int(target.get("delete_from")), _int(target.get("delete_to"))
    if _int(target.get("after_paragraph")) is not None or (start is not None and end is not None):
        return None
    anchor = target.get("anchor")
    hits = _anchor_spans(text, anchor) if isinstance(anchor, str) else []
    return hits if len(hits) > 1 else None


def _beat_touches(chapter: Mapping[str, Any], spans: list[tuple[int, int]]) -> list[Touch]:
    """这几截碰到这一章里的哪几个节拍（放下了的，range 有起有止）。"""
    out: list[Touch] = []
    for beat in chapter.get("beats") or []:
        rng = beat.get("range") if isinstance(beat, Mapping) else None
        if not isinstance(rng, Mapping):
            continue
        low, high = rng.get("start"), rng.get("end")
        if not isinstance(low, int) or not isinstance(high, int):
            continue
        if any((low < stop and high > begin) or (begin == stop and low <= begin <= high) for begin, stop in spans):
            out.append((LockRef("beat", str(beat.get("id"))), "edit"))
    return out


def _text_chapter(state: LockState, target: Mapping[str, Any]) -> tuple[str | None, Mapping[str, Any] | None]:
    chapter_id = _s(target.get("chapter_id"))
    if chapter_id is None:
        return None, None
    return chapter_id, next((item for item in _items(state.work, "chapters") if item.get("id") == chapter_id), None)


def _text_touches(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
    """正文提议：章锁着就挡；只锁了节拍的，改动范围碰到任一锁着的节拍管的那一截就挡，不碰放行。

    抄原文改的那一句在章里不止一处（作者采纳时自己挑「就用这一处」）：每一处各量（`text_occurrence_locks`）。每一处都碰到锁着的才挡，报第一处碰到的
    头一样（同锚点唯一时那一句）；有一处没碰到就放行，作者只能挑没锁的那几处。~~不唯一就按末段 + 章末量~~：那是给没有锚的插入的，一处在锁着的
    节拍里照样放行、作者挑它就写进定版的字里（EXP-BATCH4 单 19 · P4）。"""
    chapter_id, chapter = _text_chapter(state, target)
    if chapter_id is None:
        return []
    out: list[Touch] = [(LockRef("chapter", chapter_id), "edit")]
    if chapter is None:
        return out
    text = str(chapter.get("text") or "")
    each = _occurrence_spans(text, target)
    if each is None:
        return [*out, *_beat_touches(chapter, _text_spans(text, target))]
    per = [_beat_touches(chapter, [span]) for span in each]
    if all(any(state.locked(ref) for ref, _ in touches) for touches in per):
        return [*out, *per[0]]
    return out


def text_occurrence_locks(work: Mapping[str, Any], kind: str, target: Mapping[str, Any]) -> list[dict[str, Any]] | None:
    """正文提议抄原文改的那一句在章里不止一处时，每一处锁没锁：`[{index, start, end, message}]`，`index` 从 0 数、同前端 `countOccurrences`，
    `start` / `end` 是 UTF-16，`message` 是这一处碰到的、锁着的头一样回的那一句（同 `LockState.message`），没锁是 None。前端照它灰掉锁着那几处的
    「就用这一处」；合同 `contracts/proposal-locks-golden.json` 的 `occurrences` 就是它。不是正文提议、锚点不是不止一处的是 None。"""
    found = _occurrence_hits(work, kind, target)
    if found is None:
        return None
    state, rows = found
    return [{"index": index, "start": span[0], "end": span[1], "message": None if hit is None else state.message(*hit)}
            for index, (span, hit) in enumerate(rows)]


def _occurrence_hits(work: Mapping[str, Any], kind: str, target: Mapping[str, Any]
                     ) -> tuple[LockState, list[tuple[tuple[int, int], Touch | None]]] | None:
    """锚点不止一处时每一处（UTF-16 那一截）和它碰到的、锁着的头一样（章在前，再按节拍的先后；没锁是 None）。不是不止一处的是 None。"""
    if kind not in {"text.replace", "text.insert"}:
        return None
    state = LockState(work)
    chapter_id, chapter = _text_chapter(state, target)
    if chapter_id is None or chapter is None:
        return None
    each = _occurrence_spans(str(chapter.get("text") or ""), target)
    if each is None:
        return None
    rows: list[tuple[tuple[int, int], Touch | None]] = []
    for span in each:
        touches = [(LockRef("chapter", chapter_id), "edit"), *_beat_touches(chapter, [span])]
        rows.append((span, next(((ref, how) for ref, how in touches if state.locked(ref)), None)))
    return state, rows


def ambiguous_anchor_note(work: Mapping[str, Any], kind: str, target: Mapping[str, Any]) -> str | None:
    """记提议那一刻抄的原文在章里不止一处（`agent_tools.propose_text_change` 照旧退回，要 AI 给只有一处的一句）、其中一部分锁着：退回那句话
    后面加的那一句，说第几处在锁着的哪一样里、别挑它（CONTROL 11-07）。每一处都锁着的不走这里，照 `proposal_lock_message` 回锁的那一句（同锚点唯一
    时）；一处都没锁、锚点不是不止一处的是 None。第几处从 1 数，从前往后、不重叠（同 `_anchor_spans`）。"""
    if not work.get("locks"):
        return None
    found = _occurrence_hits(work, kind, target)
    if found is None:
        return None
    state, rows = found
    locked = [(number, hit[0]) for number, (_, hit) in enumerate(rows, 1) if hit is not None]
    if not locked or len(locked) == len(rows):
        return None
    where = "、".join(f"第 {number} 处在『{state.name(ref)}』里" for number, ref in locked)
    if len(locked) == 1:
        return f"其中{where}，是作者锁定（定版）的，别挑它。"
    return f"其中{where}，都是作者锁定（定版）的，别挑这几处。"


# --- 计划、时间轴、卡 ------------------------------------------------------------


def _plan_parent(line_key: str, parent_key: str, where: str, how: str) -> Toucher:
    """计划节点的上一级：给了上级节点就是它，没给就是那条线。"""
    def touches(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
        source = target if where == "target" else payload
        parent_id, line_id = _s(source.get(parent_key)), _s(source.get(line_key))
        if parent_id is not None:
            return [(LockRef("plan_node", parent_id), how)]
        if line_id is None and where == "payload":
            current = state.tree.parent.get(LockRef("plan_node", str(target.get("id"))))
            while current is not None and current.kind == "plan_node":
                current = state.tree.parent.get(current)
            return [] if current is None else [(current, how)]
        return [] if line_id is None else [(LockRef("story_line", line_id), how)]
    return touches


def _line_nodes(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
    """换节点模板：删掉的字段 / 选项上的值跟着清掉，线上每一个节点都可能被动到。"""
    if "fields" not in payload:
        return []
    line_id = _s(target.get("id"))
    return [] if line_id is None else [(one, "inside") for one in state.tree.descendants(LockRef("story_line", line_id))]


def _time_parent_into(key: str, where: str = "target") -> Toucher:
    def touches(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
        value = _s((target if where == "target" else payload).get(key))
        return [] if value is None else [(LockRef("time_point", value), "into")]
    return touches


def _text_refs(node: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """计划节点的对应正文（`GET /work` 里节点的 `textRefs`）。"""
    return [ref for ref in node.get("textRefs") or [] if isinstance(ref, Mapping)]


def _ref_chapters(ref: Mapping[str, Any]) -> list[str | None]:
    """一段对应正文起止两头落在哪一章。"""
    return [_s(end.get("chapterId")) if isinstance(end, Mapping) else None for end in (ref.get("from"), ref.get("to"))]


def _time_removal(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
    """删一个时间点或分组（`timeline.delete_time_node`）：它和它底下的每一样一起删。底下每一刻采纳时还要连带两样：

    - 删掉：每张卡在这几刻的那一版（`cards` 登记的清理删描述快照、字段值）。~~只看分组自己那一刻~~：分组上不会有卡的版本，锁着的那一版在
      底下的时间点上，删分组照样连带删掉它（fe 读代码看出来的洞，CONTROL 10-21 派单）。
    - 清掉：卡的登场 / 退场、章的时间点、计划节点的时间点、计划节点每一段对应正文的时间点，指着这几刻的那一格清空（`cards`、`timeline` 登记的清理）。
    """
    time_id = _s(target.get("id"))
    if time_id is None:
        return []
    root = LockRef("time_point", time_id)
    moments = [ref.id for ref in state.tree.subtree(root)]
    gone = set(moments)
    out: list[Touch] = [(root, "edit"), *((one, "inside") for one in state.tree.descendants(root))]
    for moment in moments:
        out.extend((LockRef("card_version", card_id, moment), "inside")
                   for card_id, versions in state.tree.card_versions.items() if moment in versions)
    for card in [*_items(state.work, "concepts"), *_items(state.work, "relations")]:
        if _s(card.get("existsFrom")) in gone or _s(card.get("existsUntil")) in gone:
            out.append((LockRef("card", str(card.get("id"))), "inside"))
    for chapter in _items(state.work, "chapters"):
        if _s(chapter.get("timePointId")) in gone:
            out.append((LockRef("chapter", str(chapter.get("id"))), "inside"))
    for node in _items(state.work, "nodes"):
        if _s(node.get("timePointId")) in gone or any(_s(ref.get("timePointId")) in gone for ref in _text_refs(node)):
            out.append((LockRef("plan_node", str(node.get("id"))), "inside"))
    return out


def _chapter_refs(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
    """删一章（`manuscript.delete_chapter`）：计划节点上起止落在这一章的对应正文跟着删，那几个节点都被动到。

    ~~拆章、并章、拆节拍、并节拍也算~~：那几样把对应正文改指到新的章 / 节拍上，跟着正文走，节点指的还是那几段字，不算动到节点（报告里交 CONTROL 定）。
    """
    chapter_id = _s(target.get("chapterId"))
    if chapter_id is None:
        return []
    return [(LockRef("plan_node", str(node.get("id"))), "inside") for node in _items(state.work, "nodes")
            if any(chapter_id in _ref_chapters(ref) for ref in _text_refs(node))]


def _folder_children(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
    """解散分组：分组里的那几样挪到上一级去。"""
    folder_id = _s(target.get("folderId"))
    if folder_id is None:
        return []
    return [(one, "edit") for one in state.tree.children.get(LockRef("time_point", folder_id), [])]


def _card_version(at_key: str, where: str) -> Toucher:
    """卡的某一版：`at` 是时间点 id，空就是最初那一版。

    卡还没有这一版的（那一刻还没写过描述、字段值），采纳时给它新加一版，落在这张卡底下：按卡问锁（`version`）。~~只问那一版自己~~：
    还没有的那一版不在层级里，整张卡锁着也挡不住（fe 读代码看出来的洞，CONTROL 10-21 派单）。
    """
    def touches(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
        card_id = _s(target.get("id"))
        if card_id is None:
            return []
        at = _s((target if where == "target" else payload).get(at_key))
        version, card = LockRef("card_version", card_id, at or ORIGIN_VERSION), LockRef("card", card_id)
        if version not in state.tree and card in state.tree:
            return [(card, "version")]
        return [(version, "edit")]
    return touches


def _card_fields(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
    """改卡的名字、别名、关系两端、方向、值：整张卡那一层。换分类另外会搬、会藏各版的字段值，每一版都算。"""
    card_id = _s(target.get("id"))
    if card_id is None:
        return []
    ref = LockRef("card", card_id)
    if "cardType" in payload:
        return [(ref, "edit"), *((one, "inside") for one in state.tree.descendants(ref))]
    return [(ref, "edit")]


def _card_removal(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
    """删概念卡：它的每一版，连着挂在它身上的关系卡（外键级联删掉）。"""
    card_id = _s(target.get("id"))
    if card_id is None:
        return []
    out: list[Touch] = [(LockRef("card", card_id), "edit"),
                        *((one, "inside") for one in state.tree.descendants(LockRef("card", card_id)))]
    for relation in _items(state.work, "relations"):
        if card_id in (relation.get("aId"), relation.get("bId")):
            out.extend((one, "inside") for one in state.tree.subtree(LockRef("card", str(relation.get("id")))))
    return out


def _category_cards(with_versions: bool, only_fields: bool = False) -> Toucher:
    """改分类：分类是按名字记在卡上的。改名、删掉那一类，那一类的每一张卡都跟着变；换字段表（`fields`）各版的字段值也跟着变。"""
    def touches(state: LockState, target: Mapping[str, Any], payload: Mapping[str, Any]) -> list[Touch]:
        if only_fields and "fields" not in payload:
            return []
        category = next((row for row in _items(state.work, "cardCategories") if row.get("id") == target.get("id")), None)
        if category is None:
            return []
        name, key = category.get("name"), "concepts" if category.get("kind") == "concept" else "relations"
        out: list[Touch] = []
        for card in _items(state.work, key):
            if card.get("type") == name:
                ref = LockRef("card", str(card.get("id")))
                out.append((ref, "inside"))
                if with_versions:
                    out.extend((one, "inside") for one in state.tree.descendants(ref))
        return out
    return touches


# 69 类提议各会动到哪几样（类别、target / payload 的形状同 `history_labels.SUBJECTS`、`contracts/proposal-payloads.json`）。
#
# - 改、删、挪、拆、并一样东西：它自己；删、拆、并另算它底下的每一样（底下有一把显式锁也不行）。~~再算它的上一级~~：上一级锁着，它自己就是
#   继承来的锁，在它那一下已经挡住了——多一道是一道打不红的门。
# - 往一个上一级里加东西（新章、新节拍、新节点、新时间点、新分组）、把东西挪进另一个上一级：那个上一级（`into`）。锁着的章里加节拍、锁着的线上
#   加节点、锁着的卷里加章都挡。给卡加它还没有的那一版：那张卡（`version`）。新东西还不在层级里，只能按它要落进的那一级问。
# - 删一样东西，采纳时连带删掉、清掉的别处的东西也算（`inside`）：删时间点 / 分组连带底下每一刻上卡的那几版，和卡、章、计划节点、对应正文上指着
#   这几刻的那一格（`_time_removal`）；删章连带计划节点上指着它的对应正文（`_chapter_refs`）；删概念卡连带挂在它身上的关系卡（`_card_removal`）。
# - 写作守则、笔记、书名、新建的卷 / 线 / 卡 / 关系 / 资料 / 分类、给分类排先后不在能锁的那几种里，一样都不动（`_none`）。
#
# 测试钉着这张表的键和那一张清单一样多：新加一类提议不进这张表就红。
PROPOSAL_TOUCHES: dict[str, Toucher] = {
    "text.replace": _text_touches,
    "text.insert": _text_touches,
    "chapter.outline": _one("chapter", "chapter_id"),
    "chapter.rename": _one("chapter", "chapterId"),
    "chapter.move": _all(_one("chapter", "chapterId"), _one("volume", "volumeId", how="into", where="payload")),
    "chapter.remove": _all(_whole("chapter", "chapterId"), _chapter_refs),
    "chapter.split": _whole("chapter", "chapterId"),
    "chapter.merge": _many("chapter", "chapterIds"),
    "chapter.add": _one("volume", "volumeId", how="into"),
    "volume.outline": _one("volume", "volume_id"),
    "volume.rename": _one("volume", "volumeId"),
    "volume.move": _one("volume", "volumeId"),
    "volume.remove": _whole("volume", "volumeId"),
    "volume.add": _none,
    "beat.range": _one("beat", "beatId"),
    "beat.fields": _one("beat", "beatId"),
    "beat.move": _one("beat", "beatId"),
    "beat.remove": _one("beat", "beatId"),
    "beat.split": _one("beat", "beatId"),
    "beat.merge": _many("beat", "beatIds"),
    "beat.add": _one("chapter", "chapterId", how="into"),
    "story_line.rename": _one("story_line", "id"),
    "story_line.move": _one("story_line", "id"),
    "story_line.remove": _whole("story_line", "id"),
    "story_line.settings": _all(_one("story_line", "id"), _line_nodes),
    "story_line.add": _none,
    "plan.node.body": _one("plan_node", "id", "node_id"),
    "plan.node.fields": _one("plan_node", "id"),
    "plan.node.move": _all(_one("plan_node", "id"), _plan_parent("line_id", "parent_id", "payload", "into")),
    "plan.node.remove": _whole("plan_node", "id"),
    "plan.node.add": _plan_parent("line_id", "parent_id", "target", "into"),
    "plan.node.ref.add": _one("plan_node", "node_id"),
    "plan.node.ref.update": _one("plan_node", "node_id"),
    "plan.node.ref.remove": _one("plan_node", "node_id"),
    "time.point.rename": _one("time_point", "id"),
    "time.point.move": _all(_one("time_point", "id"), _time_parent_into("parent_id", where="payload")),
    "time.point.remove": _time_removal,
    "time.point.add": _time_parent_into("parent_id"),
    "time.folder.add": _time_parent_into("parentId"),
    "time.folder.dissolve": _all(_one("time_point", "folderId"), _folder_children),
    "card.description": _card_version("at", "target"),
    "card.field_values": _card_version("at", "payload"),
    "card.existence": _one("card", "id"),
    "card.fields": _card_fields,
    "card.remove": _card_removal,
    "relation.remove": _whole("card", "id"),
    "card.add": _none,
    "relation.add": _none,
    "material.edit": _one("material", "materialId"),
    "material.move": _one("material", "materialId"),
    "material.remove": _one("material", "materialId"),
    "material.add": _none,
    "card_category.rename": _category_cards(with_versions=False),
    "card_category.remove": _category_cards(with_versions=False),
    "card_category.settings": _category_cards(with_versions=True, only_fields=True),
    "card_category.add": _none,
    "card_category.move": _none,
    "writing.rule.add": _none,
    "writing.rule.edit": _none,
    "writing.rule.remove": _none,
    "note.add": _none,
    "note.edit": _none,
    "note.move": _none,
    "note.remove": _none,
    "note.folder.add": _none,
    "note.folder.rename": _none,
    "note.folder.move": _none,
    "note.folder.remove": _none,
    "work.title": _none,
}


def proposal_lock_message(work: Mapping[str, Any], kind: str, target: Mapping[str, Any], payload: Mapping[str, Any]) -> str | None:
    """这一条提议动到锁着的东西了吗：动到了回那一句（第一样锁着的），没有回 None。不认识的类按「动不到」算（测试钉着表是全的）。"""
    toucher = PROPOSAL_TOUCHES.get(kind)
    if toucher is None or not work.get("locks"):
        return None
    state = LockState(work)
    for ref, how in toucher(state, target, payload):
        if state.locked(ref):
            return state.message(ref, how)
    return None


def has_locks(package_path: str | Path) -> bool:
    with open_package(package_path) as conn:
        return bool(read_lock_rows(conn))


# 全局锁定（作者 10-21「全局锁定（只读模式）」）开着时，AI 想记任何一条提议回的那一句，同锁着的那一句一个形状。
GLOBAL_LOCK_MESSAGE = "只读锁定中：整本书已经由作者锁定，只能读，不能改；别再对它提议。"


def check_proposal(package_path: str | Path, kind: str, target: Mapping[str, Any], payload: Mapping[str, Any], *,
                   unmapped: bool = False) -> None:
    """记一条 AI 提议之前（`change_set.append_item`）：动到锁着的就抛 `LockedTarget`。书里一把锁都没有的，不读作品，直接放行。

    只读锁定时，什么都不放行——那一轮本来就只给了读工具（`agent._global_lock_tools`），这一道是兜底：工具清单哪天漏了一个写入工具，提议照样记
    不进来。一轮里照这一轮开跑时定的那一档（`collab.readonly_now`：全自动模式那几轮不是只读，书里存的是只读锁定也照常记，单子 order-be-ai-modes）。

    `unmapped`：说段号的正文提议，段号换算不回原书（`agent_tools.book_lock_target`）——量不了碰到哪一截，按 `unmapped_text_lock_message` 量。
    """
    from .collab import readonly_now

    if readonly_now(package_path):
        raise LockedTarget(GLOBAL_LOCK_MESSAGE)
    if not has_locks(package_path):
        return
    work = load_work(package_path)
    if unmapped:
        message = unmapped_text_lock_message(work, str(target.get("chapter_id")))
    else:
        message = proposal_lock_message(work, kind, target, payload)
    if message is not None:
        raise LockedTarget(message)


def unmapped_text_lock_message(work: Mapping[str, Any], chapter_id: str) -> str | None:
    """说段号的正文提议，段号是叠完那一份的、换算不回原书的段时（这条对话里这一章叠过老写法、抄原文当锚点的待定提议）：整章锁着（或在锁着的
    卷里）照常回那一句；只锁了节拍的，量不了碰没碰到，这一章有一拍锁着就挡（宁可错挡），那一句说实话：是换算不出来才挡的。只在后端记提议那一刻用，
    前端 `lockTouches.ts` 没有这一支（采纳时段号对着当时的书，用不着换算）。"""
    if not work.get("locks"):
        return None
    state = LockState(work)
    chapter_ref = LockRef("chapter", chapter_id)
    if state.locked(chapter_ref):
        return state.message(chapter_ref, "edit")
    chapter = next((item for item in _items(work, "chapters") if item.get("id") == chapter_id), None)
    for beat in (chapter or {}).get("beats") or []:
        ref = LockRef("beat", str(beat.get("id"))) if isinstance(beat, Mapping) else None
        if ref is not None and state.locked(ref):
            return (f"『{state.name(ref)}』已经由作者锁定（定版）。这条对话里这一章还有没采纳的提议是抄原文当锚点改的，你给的段号换算不回书里的"
                    "位置，算不清这一条碰没碰到锁着的那一截，所以先不记；等作者处理了这一章前面那几条提议再写。")
    return None


def item_lock_message(work: Mapping[str, Any], item: Mapping[str, Any]) -> str | None:
    """清单上已经记下的一条（AI 要采纳 / 拒绝它时）：它动到的东西现在锁着吗。"""
    def mapping(value: Any) -> Mapping[str, Any]:
        return value if isinstance(value, Mapping) else {}
    return proposal_lock_message(work, str(item.get("kind")), mapping(item.get("target")), mapping(item.get("payload")))


def lock_line(work: Mapping[str, Any]) -> str | None:
    """开场那一段里的那一句：书里有锁才说。"""
    return OPENING_LOCKS_LINE if work.get("locks") else None
