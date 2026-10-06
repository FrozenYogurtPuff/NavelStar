"""故事节点「挪」：换上级、换位置、换线一步完成（`POST /plan-nodes/{node_id}/move`，CONTROL 10-06 那一单）。

大纲（故事线竖向大纲正式版）里的缩进、提级、拖动（移动 + 缩进 / 提级、跨线）都走它。请求体
`{ "lineId": str, "parentId": str | null, "afterId": str | null }`：把这个节点**连同整棵子树**挪到 `lineId` 那条线、`parentId`
底下（null = 顶层），排在兄弟 `afterId` 后面（null = 排第一个）；换线时子孙一起换；原来那一组、新的那一组次序都重排成连续的。

样例书《巡夜录》的两条线：
- l1「主线」：n1（底下 n2，n2 底下 n7）、n3（底下 n4）、n6；
- l2「北衙旧案」：n5、n8。

全走真路由（`TestClient`）；断言读的是库（`plan_node` 那几行），不是回包。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.history import list_versions
from backend.storage import connect


def _move(client: TestClient, node_id: str, line_id: str, parent_id: str | None, after_id: str | None) -> Any:
    return client.post(
        f"/plan-nodes/{node_id}/move",
        json={"lineId": line_id, "parentId": parent_id, "afterId": after_id},
    )


def _group(package: Path, line_id: str, parent_id: str | None) -> list[tuple[str, int]]:
    """一组兄弟：(id, position)，按 position 排。"""
    with connect(package) as conn:
        return [
            (str(row["id"]), int(row["position"]))
            for row in conn.execute(
                "SELECT id, position FROM plan_node WHERE line_id=? AND parent_id IS ? ORDER BY position, id",
                (line_id, parent_id),
            )
        ]


def _ids(group: list[tuple[str, int]]) -> list[str]:
    return [node_id for node_id, _ in group]


def _contiguous(group: list[tuple[str, int]]) -> bool:
    return [position for _, position in group] == list(range(len(group)))


def _node(package: Path, node_id: str) -> dict[str, Any]:
    with connect(package) as conn:
        row = conn.execute("SELECT * FROM plan_node WHERE id=?", (node_id,)).fetchone()
    assert row is not None
    return dict(row)


def _revision(package: Path) -> int:
    with connect(package) as conn:
        return int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])


def _dump(package: Path) -> list[str]:
    """整个库，一行一句 SQL（`iterdump`）：拒绝之后要一个字都没变。"""
    with connect(package) as conn:
        return list(conn.iterdump())


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def test_move_within_the_same_sibling_group(seeded: Path, client: TestClient) -> None:
    before = _revision(seeded)
    response = _move(client, "n6", "l1", None, None)
    assert response.status_code == 200, response.text
    assert response.json() == {"revision": before + 1}
    roots = _group(seeded, "l1", None)
    assert _ids(roots) == ["n6", "n1", "n3"]
    assert _contiguous(roots)


def test_indent_into_the_previous_sibling_as_its_last_child(seeded: Path, client: TestClient) -> None:
    # n3 缩进：成为它上一个兄弟 n1 的最后一个子节点（排在 n1 现有的 n2 后面）；n3 底下的 n4 跟着走。
    response = _move(client, "n3", "l1", "n1", "n2")
    assert response.status_code == 200, response.text
    assert _ids(_group(seeded, "l1", "n1")) == ["n2", "n3"]
    assert _contiguous(_group(seeded, "l1", "n1"))
    roots = _group(seeded, "l1", None)
    assert _ids(roots) == ["n1", "n6"]
    assert _contiguous(roots)
    assert _node(seeded, "n4")["parent_id"] == "n3"


def test_outdent_to_right_after_the_old_parent(seeded: Path, client: TestClient) -> None:
    # n2 提级：从 n1 底下出来，排在原上级 n1 后面；n2 底下的 n7 跟着走。
    response = _move(client, "n2", "l1", None, "n1")
    assert response.status_code == 200, response.text
    roots = _group(seeded, "l1", None)
    assert _ids(roots) == ["n1", "n2", "n3", "n6"]
    assert _contiguous(roots)
    assert _group(seeded, "l1", "n1") == []
    assert _node(seeded, "n7")["parent_id"] == "n2"


def test_moving_to_another_line_carries_the_whole_subtree(seeded: Path, client: TestClient) -> None:
    with connect(seeded) as conn:
        refs_before = sorted(
            (str(row["id"]), str(row["node_id"]))
            for row in conn.execute("SELECT id, node_id FROM text_ref WHERE node_id IN ('n1','n2','n7')")
        )
    time_points = {node_id: _node(seeded, node_id)["time_point_id"] for node_id in ("n1", "n2", "n7")}
    response = _move(client, "n1", "l2", None, "n5")
    assert response.status_code == 200, response.text

    # 整棵子树（n1、n2、n7）都换到 l2；层级原样。
    assert {node_id: _node(seeded, node_id)["line_id"] for node_id in ("n1", "n2", "n7")} == {"n1": "l2", "n2": "l2", "n7": "l2"}
    assert _node(seeded, "n2")["parent_id"] == "n1"
    assert _node(seeded, "n7")["parent_id"] == "n2"
    # 两边那一组次序都连续。
    l2_roots = _group(seeded, "l2", None)
    assert _ids(l2_roots) == ["n5", "n1", "n8"]
    assert _contiguous(l2_roots)
    l1_roots = _group(seeded, "l1", None)
    assert _ids(l1_roots) == ["n3", "n6"]
    assert _contiguous(l1_roots)
    # 原来那条线上一个子孙都没留下。
    with connect(seeded) as conn:
        assert conn.execute("SELECT COUNT(*) FROM plan_node WHERE line_id='l1' AND id IN ('n1','n2','n7')").fetchone()[0] == 0
        refs_after = sorted(
            (str(row["id"]), str(row["node_id"]))
            for row in conn.execute("SELECT id, node_id FROM text_ref WHERE node_id IN ('n1','n2','n7')")
        )
    # 对应正文、时间点跟着节点走，一行没动。
    assert refs_after == refs_before
    assert {node_id: _node(seeded, node_id)["time_point_id"] for node_id in ("n1", "n2", "n7")} == time_points
    # 回 /work 照样读得出来：l2 那条线上有这棵子树。
    work = client.get("/work").json()
    assert {node["id"] for node in work["nodes"] if node["lineId"] == "l2"} >= {"n1", "n2", "n7"}


def test_moving_a_child_to_another_line_under_a_parent_there(seeded: Path, client: TestClient) -> None:
    # 换线 + 换上级：n4（n3 底下）挪到 l2 的 n8 底下当第一个子节点。
    response = _move(client, "n4", "l2", "n8", None)
    assert response.status_code == 200, response.text
    assert _ids(_group(seeded, "l2", "n8")) == ["n4"]
    assert _node(seeded, "n4")["line_id"] == "l2"
    assert _group(seeded, "l1", "n3") == []


def test_moving_to_the_same_place_succeeds_and_still_counts_as_a_write(seeded: Path, client: TestClient) -> None:
    # 挪了等于没挪：照常成功，revision 照常往前走一格（同改字段没改任何格、重排给原样次序：都照常算一笔）。
    before_rows = _group(seeded, "l1", None)
    before = _revision(seeded)
    response = _move(client, "n3", "l1", None, "n1")
    assert response.status_code == 200, response.text
    assert response.json() == {"revision": before + 1}
    assert _group(seeded, "l1", None) == before_rows


@pytest.mark.parametrize(
    ("node_id", "line_id", "parent_id", "after_id", "status", "error", "detail"),
    [
        pytest.param("nope", "l1", None, None, 404, "not_found", "没有这个节点", id="节点不存在"),
        pytest.param("n6", "nope", None, None, 404, "not_found", "没有这条故事线", id="线不存在"),
        pytest.param("n4", "l2", "n1", None, 422, "constraint_violated", "上级节点不在这条故事线上", id="上级不在这条线上"),
        pytest.param("n6", "l1", "nope", None, 422, "constraint_violated", "上级节点不在这条故事线上", id="上级不存在"),
        pytest.param("n1", "l1", "n7", None, 422, "constraint_violated", "不能挪进它自己或它下面的节点里", id="挪进自己的子孙"),
        pytest.param("n1", "l1", "n1", None, 422, "constraint_violated", "不能挪进它自己或它下面的节点里", id="挪进它自己"),
        pytest.param("n1", "l2", "n2", None, 422, "constraint_violated", "不能挪进它自己或它下面的节点里", id="换线时挪进自己的子孙"),
        pytest.param("n6", "l1", None, "n2", 422, "constraint_violated", "排在它前面的那个节点不在新的那一组兄弟里", id="afterId 不是新那一组的兄弟"),
        pytest.param("n6", "l2", None, "n1", 422, "constraint_violated", "排在它前面的那个节点不在新的那一组兄弟里", id="afterId 在别的线上"),
        pytest.param("n6", "l1", None, "nope", 422, "constraint_violated", "排在它前面的那个节点不在新的那一组兄弟里", id="afterId 不存在"),
        pytest.param("n6", "l1", None, "n6", 422, "constraint_violated", "不能排在它自己后面", id="afterId 是它自己"),
    ],
)
def test_rejections_leave_the_book_untouched(
    seeded: Path,
    client: TestClient,
    node_id: str,
    line_id: str,
    parent_id: str | None,
    after_id: str | None,
    status: int,
    error: str,
    detail: str,
) -> None:
    client.get("/work")  # 开过一次书再取底：开书那一下不算这一笔
    before = _dump(seeded)
    response = _move(client, node_id, line_id, parent_id, after_id)
    assert response.status_code == status, response.text
    assert response.json() == {"error": error, "detail": detail}
    assert _dump(seeded) == before


@pytest.mark.parametrize(
    "body",
    [
        {"lineId": "l1", "parentId": None},
        {"lineId": "l1", "afterId": None},
        {"parentId": None, "afterId": None},
        {"lineId": "l1", "parentId": None, "afterId": None, "position": 0},
    ],
    ids=["少 afterId", "少 parentId", "少 lineId", "多一格"],
)
def test_the_body_shape_is_exactly_the_three_keys(seeded: Path, client: TestClient, body: dict[str, Any]) -> None:
    # 形状是 fe 照着写的那一份：三格都得给（parentId / afterId 可以是 null，不是可以不给），多一格也不收。
    before = _dump(seeded)
    response = client.post("/plan-nodes/n6/move", json=body)
    assert response.status_code == 422
    assert _dump(seeded) == before


def test_move_takes_the_first_change_of_the_day_history_point_like_other_writes(seeded: Path, client: TestClient) -> None:
    # 计划那一族的写入怎么进作品历史，挪就怎么进：当天第一笔写入之前打一份「当天第一次改动前」（`history_write_guard`）。
    assert list_versions(seeded) == []
    response = _move(client, "n6", "l1", None, None)
    assert response.status_code == 200, response.text
    versions = list_versions(seeded)
    assert [(row["source"], row["label"]) for row in versions] == [("session", "当天第一次改动前")]
