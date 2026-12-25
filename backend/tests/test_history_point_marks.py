"""写接口打不打「当天第一次改动前」那个点，标在路由上（EXP-BATCH46 第 6 条，SPLITROUTES）。

~~`history_write_guard` 里一长串路径字符串~~：新加一个不改书的写接口，忘了登记就会悄悄多打一个点。改成每条写路由在
`@app.post(...)` 下面贴 `takes_history_point` / `skips_history_point`（`backend/routes/common.py`），守卫照标记办。
这里列出全部写路由，有一条没标就红。打点、不打点各自的效果由各区域的测试管（不打点那几种：预览、数据迁移、备份、协作库、历史……）。
"""

from __future__ import annotations

import pytest
from fastapi.routing import APIRoute

from backend.app import create_app
from backend.routes.common import history_point_of

WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def test_every_write_route_says_whether_it_takes_the_history_point() -> None:
    routes = [route for route in create_app().routes if isinstance(route, APIRoute) and (route.methods or set()) & WRITE_METHODS]
    # 清点办法没坏：3ab3f24 上是 152 条写路由（少一大截说明上面那个筛法不灵了，不是路由少了）。
    assert len(routes) > 140
    unmarked = sorted(
        f"{method} {route.path}"
        for route in routes
        for method in sorted((route.methods or set()) & WRITE_METHODS)
        if history_point_of(route) is None
    )
    assert unmarked == [], "这几条写接口没标打不打「当天第一次改动前」那个点：在 @app.post(...) 下面贴 @takes_history_point 或 @skips_history_point"


# 全部路由模块（NOWRITE，作者 12-25「没动书的操作一律不打点」；~~只管 settings / collab / proposals 三个~~）：每个模块里「真的打点的写接口」→ 为什么
# 这一条改的是书。表外的写接口一律标 `skips_history_point`，标了 `takes_history_point` 又不在表里（或者表里的那条没标）就红、点名。新加一条真改书的，
# 写进表、写明理由；新加一个路由模块，先登记在下面 `ROUTES_THAT_WRITE_THE_BOOK`。表只管「标得和登记的一致」；登记的真改不改书由 conftest 的
# 「打点闸」在全量里按行为查（`history_point_routes_change_the_book`：标着打点的每一条整轮至少真改一次书的内容）。

# 纯写书的模块（正文与章节、故事计划、时间线、世界观里的设定卡 / 写作规则 / 素材 / 笔记）：整模块登记，除了下面点名的几条不改书的，写接口一律打点。
WHOLE_MODULES_EXCEPT: dict[str, dict[str, str]] = {
    "backend.routes.manuscript": {},
    "backend.routes.plan": {"POST /story-lines/{line_id}/fields-impact": "只数字段表一改会清掉什么，什么都不写"},
    "backend.routes.timeline": {},
    "backend.routes.world": {"POST /card-categories/{category_id}/fields-impact": "只数字段表一改会清掉什么，什么都不写"},
}

# `routes/settings.py`：一条都没有（SETPOINT，作者 12-24「改设置不算改书」）。
SETTINGS_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {}

# `routes/collab.py`：一条都没有。删对话、删一轮、改 / 放弃 / 撤回放弃交接单（COLLABPOINT，作者 12-24），聊天、批准 / 加入提议列表、全自动一步
# （NOWRITE，作者 12-25）都只动协作库；这几条里 AI 采纳写书走 `adopt.adopt_items`，写之前自己打点（`adopt._session_point`）。
COLLAB_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {}

# `routes/proposals.py`：改提议结论、舍弃全部、改提议内容、换回原稿、放回待处理（revert）只动协作库，不打点（COLLABPOINT、NOWRITE）；采纳、撤回走 `adopt.py`，入口自己打点。
PROPOSALS_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {
    "POST /deletions": "一次删好几样（章、卡……），删的是书里的东西",
    "POST /deletions/{batch_id}/restore": "把一批删掉的放回书里",
    "POST /tombstones/{tombstone_id}/restore": "把删掉的一样放回书里",
    "POST /chapters/structure-undo": "撤回章节的拆、合、挪，改的是书",
    "POST /change-items/{item_id}/restore-removed": "提议卡上撤回删除：把删掉的放回书里（NOWRITE 清点：原来标着不打点，写之前谁都没记点）",
    "POST /change-items/{item_id}/restore-structure": "提议卡上撤回 AI 的拆章 / 合章，改的是书（NOWRITE 清点，同上）",
}

# `routes/work.py`：换档（只写协作库）、锁（锁不是书的内容）、记下看过版本说明（这台电脑的设置）不打点（SETPOINT、NOWRITE）。
WORK_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {
    "PATCH /work": "改书名",
}

# `routes/search_replace.py`：预览只算、不写。
SEARCH_REPLACE_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {
    "POST /book-replace": "全书替换，改正文、章名、大纲……",
    "POST /book-replace/{replace_id}/undo": "撤回一次全书替换，把换掉的字放回去",
}

# `routes/transfer.py`：新建 / 打开示例书 / 从备份恢复 / 切书动的是另一本或者只换开着哪一本；数据迁移那几条换的是整个 data、另存全量备份；
# 预览、拆 Word 只算不写（SWITCHPOINT 等）。
TRANSFER_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {
    "POST /packages/import": "把一个作品包导进开着的这一本，整本内容换掉",
    "POST /import/manuscript": "导入一份正文，往开着的这一本里加章",
}

# `routes/history.py`：历史自己的操作（存一份、还原、取回一章……）各自打自己的那一份，不经守卫。`routes/usage.py`：单价是这台电脑的设置。
HISTORY_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {}
USAGE_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {}

ROUTES_THAT_WRITE_THE_BOOK = {
    # 模块 → （那张表，筛法没坏的下限：feed3ef 上 settings 22 条、collab 20 条、proposals 15 条、work 4 条、search_replace 3 条、transfer 13 条、
    # history 6 条、usage 1 条写接口）
    "backend.routes.settings": (SETTINGS_ROUTES_THAT_WRITE_THE_BOOK, 15),
    "backend.routes.collab": (COLLAB_ROUTES_THAT_WRITE_THE_BOOK, 15),
    "backend.routes.proposals": (PROPOSALS_ROUTES_THAT_WRITE_THE_BOOK, 10),
    "backend.routes.work": (WORK_ROUTES_THAT_WRITE_THE_BOOK, 3),
    "backend.routes.search_replace": (SEARCH_REPLACE_ROUTES_THAT_WRITE_THE_BOOK, 2),
    "backend.routes.transfer": (TRANSFER_ROUTES_THAT_WRITE_THE_BOOK, 10),
    "backend.routes.history": (HISTORY_ROUTES_THAT_WRITE_THE_BOOK, 5),
    "backend.routes.usage": (USAGE_ROUTES_THAT_WRITE_THE_BOOK, 0),
}


def _write_routes(module: str) -> list[APIRoute]:
    return [
        route for route in create_app().routes
        if isinstance(route, APIRoute) and route.endpoint.__module__ == module and (route.methods or set()) & WRITE_METHODS
    ]


def _names(routes: list[APIRoute], mark: bool) -> list[str]:
    return sorted(
        f"{method} {route.path}"
        for route in routes
        for method in sorted((route.methods or set()) & WRITE_METHODS)
        if history_point_of(route) is mark
    )


def test_every_route_module_is_registered() -> None:
    """新加一个路由模块，得先在上面登记（整模块打点，还是逐条写理由）：不登记就红。"""
    modules = {route.endpoint.__module__ for route in create_app().routes
               if isinstance(route, APIRoute) and (route.methods or set()) & WRITE_METHODS}
    assert len(modules) >= 12  # 筛法没坏（feed3ef 上 12 个模块有写接口）
    assert sorted(modules) == sorted(set(WHOLE_MODULES_EXCEPT) | set(ROUTES_THAT_WRITE_THE_BOOK))
    assert not set(WHOLE_MODULES_EXCEPT) & set(ROUTES_THAT_WRITE_THE_BOOK)


@pytest.mark.parametrize("module", sorted(ROUTES_THAT_WRITE_THE_BOOK))
def test_only_the_listed_write_routes_take_the_history_point(module: str) -> None:
    """防以后再犯（SETPOINT、COLLABPOINT、NOWRITE）：改设置、聊天、删对话、处理提议、改交接单、换档、锁不算改书——当天还没写字就做这几样，不该替
    开着的那一本打「当天第一次改动前」、记今日起点。这几个模块里标 `takes_history_point` 的写接口要和上面那张表一条不差。"""
    table, at_least = ROUTES_THAT_WRITE_THE_BOOK[module]
    routes = _write_routes(module)
    assert len(routes) > at_least  # 筛法没坏（少一大截说明按模块筛不灵了，不是路由少了）
    assert _names(routes, True) == sorted(table), f"{module} 里只有真改书的写接口打点：别的标 @skips_history_point；真改书的写进那张表、写明理由"


@pytest.mark.parametrize("module", sorted(WHOLE_MODULES_EXCEPT))
def test_whole_book_modules_take_the_point_on_every_write_but_the_named_ones(module: str) -> None:
    routes = _write_routes(module)
    assert len(routes) > 5
    assert _names(routes, False) == sorted(WHOLE_MODULES_EXCEPT[module]), f"{module} 整模块改书：不打点的只能是登记了理由的那几条"
