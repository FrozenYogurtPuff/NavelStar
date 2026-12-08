"""写接口打不打「当天第一次改动前」那个点，标在路由上（EXP-BATCH46 第 6 条，SPLITROUTES）。

~~`history_write_guard` 里一长串路径字符串~~：新加一个不改书的写接口，忘了登记就会悄悄多打一个点。改成每条写路由在
`@app.post(...)` 下面贴 `takes_history_point` / `skips_history_point`（`backend/routes/common.py`），守卫照标记办。
这里列出全部写路由，有一条没标就红。打点、不打点各自的效果由各区域的测试管（不打点那几种：预览、数据迁移、备份、协作库、历史……）。
"""

from __future__ import annotations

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
