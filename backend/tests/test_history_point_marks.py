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


# 下面几个路由模块里「真的打点的写接口」→ 为什么这一条改的是书。表外的写接口一律标 `skips_history_point`，标了 `takes_history_point`
# 又不在表里（或者表里的那条没标）就红、点名。新加一条真改书的，写进表、写明理由。

# `routes/settings.py`：一条都没有（SETPOINT，作者 12-24「改设置不算改书」）。
SETTINGS_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {}

# `routes/collab.py`：删对话、删一轮、改 / 放弃 / 撤回放弃交接单只动协作库，不打点（COLLABPOINT，作者 12-24）。下面四条作者没批，照旧打点。
COLLAB_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {
    "POST /agent/chat": "一轮对话里 AI 可以采纳提议、写书（作者没批改，照旧，COLLABPOINT）",
    "POST /agent/threads/{thread_id}/handoffs/{handoff_id}/approve": "批准交接单接着开写（作者没批改，照旧，COLLABPOINT）",
    "POST /agent/threads/{thread_id}/handoffs/{handoff_id}/record": "把写好的内容记进提议列表（作者没批改，照旧，COLLABPOINT）",
    "POST /agent/threads/{thread_id}/auto-step": "全自动模式一步里替作者采纳、写书（作者没批改，照旧，COLLABPOINT）",
}

# `routes/proposals.py`：改提议结论、舍弃全部、改提议内容、换回原稿只动协作库，不打点（COLLABPOINT，作者 12-24）。
PROPOSALS_ROUTES_THAT_WRITE_THE_BOOK: dict[str, str] = {
    "POST /deletions": "一次删好几样（章、卡……），删的是书里的东西",
    "POST /deletions/{batch_id}/restore": "把一批删掉的放回书里",
    "POST /tombstones/{tombstone_id}/restore": "把删掉的一样放回书里",
    "POST /chapters/structure-undo": "撤回章节的拆、合、挪，改的是书",
}

ROUTES_THAT_WRITE_THE_BOOK = {
    # 模块 → （那张表，筛法没坏的下限：ab82401 上 settings 22 条、collab 20 条、proposals 15 条写接口）
    "backend.routes.settings": (SETTINGS_ROUTES_THAT_WRITE_THE_BOOK, 15),
    "backend.routes.collab": (COLLAB_ROUTES_THAT_WRITE_THE_BOOK, 15),
    "backend.routes.proposals": (PROPOSALS_ROUTES_THAT_WRITE_THE_BOOK, 10),
}


@pytest.mark.parametrize("module", sorted(ROUTES_THAT_WRITE_THE_BOOK))
def test_only_the_listed_write_routes_take_the_history_point(module: str) -> None:
    """防以后再犯（SETPOINT、COLLABPOINT）：改设置、删对话、处理提议、改交接单不算改书——当天还没写字就做这几样，不该替开着的那一本打
    「当天第一次改动前」、记今日起点。这几个模块里标 `takes_history_point` 的写接口要和上面那张表一条不差。"""
    table, at_least = ROUTES_THAT_WRITE_THE_BOOK[module]
    routes = [
        route for route in create_app().routes
        if isinstance(route, APIRoute) and route.endpoint.__module__ == module and (route.methods or set()) & WRITE_METHODS
    ]
    assert len(routes) > at_least  # 筛法没坏（少一大截说明按模块筛不灵了，不是路由少了）
    taking = sorted(
        f"{method} {route.path}"
        for route in routes
        for method in sorted((route.methods or set()) & WRITE_METHODS)
        if history_point_of(route) is True
    )
    assert taking == sorted(table), f"{module} 里只有真改书的写接口打点：别的标 @skips_history_point；真改书的写进那张表、写明理由"
