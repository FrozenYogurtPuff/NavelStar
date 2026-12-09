# Directory Structure

## Actual layout

```text
backend/
├── app.py              # FastAPI factory: app-level guards, middleware, mounts each area in order; CLI entry point
├── routes/             # the HTTP routes, one file per product area, each with `register(app)` (EXP-BATCH46 item 6)
│   ├── common.py       # shared request classes, `package_selector`, the history-point markers
│   ├── errors.py       # the general error handlers
│   └── search_replace.py, transfer.py, settings.py, collab.py, history.py, proposals.py,
│       work.py, world.py, manuscript.py, plan.py, timeline.py
├── storage.py          # package paths, connection, migrations, section loaders
├── aggregate.py        # AggregateAssembler and CascadeRegistry — the two extension points
├── timeline.py         # delete-a-time-node use case; the real caller of cascade_registry
├── response_models.py  # pydantic models documenting the GET /work shape for OpenAPI
├── __main__.py         # python -m backend
├── pyproject.toml      # pytest, ruff, mypy configuration
├── requirements.txt
├── seed/
│   └── sample_work.json   # 《巡夜录》, mirroring frontend/src/fixture.ts
└── tests/
    ├── conftest.py             # `seeded` package fixture, types.ts parsing
    ├── test_seed.py            # the sample work is real content
    ├── test_package.py         # open vs create, copying, derived/
    ├── test_schema.py          # position constraints, migrations
    ├── test_contract.py        # GET /work against frontend/src/types.ts
    ├── test_aggregate.py       # assembler and cascade, through the real paths
    └── test_no_content_leaks.py
```

## Where code goes

- HTTP translation stays in `backend/routes/`: routes, status codes, error handlers. No SQL. `backend/app.py` only builds the app, its app-level guards and middleware, and calls each area's `register(app)`.
- A route goes into the file of its product area (正文结构 `manuscript.py`, 故事计划 `plan.py`, 时间轴 `timeline.py`, 设定与资料 `world.py`, 提议与采纳 `proposals.py`, 历史 `history.py`, 协作 `collab.py`, 设置 `settings.py`, 导入导出与作品包 `transfer.py`, 整本书与应用状态 `work.py`, 全书搜索与替换 `search_replace.py`), inside that file's `register(app)`, decorated with `@app.<method>(...)` as before. Its request / response classes live in the same file; a class two areas need goes into `common.py`. `routes/` never imports `backend.app`.
- The order of the `register(app)` calls in `create_app` is the route-matching order and the order of paths in OpenAPI (`frontend/src/api/schema.ts` is generated from it, `npm run api:check` compares). Do not reorder them; a new route goes where it should appear.
- Every write route (POST / PUT / PATCH / DELETE) carries `@takes_history_point` or `@skips_history_point` (`routes/common.py`) right under its `@app.<method>(...)`: whether `history_write_guard` takes the once-a-day 「当天第一次改动前」 point and counts the request as a write (hourly autosave, auto backup). A route that does not change the book (preview, read-only count, collab-only, this computer's settings, history's own actions) skips it, with the reason as a comment on the marker. `backend/tests/test_history_point_marks.py` fails on an unmarked write route.
- SQLite access and DTO assembly stay in `backend/storage.py`.
- The response *shape* is declared separately, in `backend/response_models.py`: pydantic models attached to the route for OpenAPI only, which is what `frontend/src/api/schema.ts` is generated from (design 3.5). They document the aggregate; they do not validate it, so the assembler stays open to sections whose model has not landed yet. A new section adds its model here alongside its loader.
- A use case that changes several tables at once gets its own module, like `backend/timeline.py`. Routes call it; it owns the transaction.
- A new entity contributes to `GET /work` by registering a loader on [`aggregate_assembler`](../../../backend/aggregate.py). Never edit `load_work` to add a section — it only assembles.
- Cleanup that must happen when a time point disappears registers a callable on [`cascade_registry`](../../../backend/aggregate.py). Registration lives next to the actions, at module import (see the loop at the top of `backend/timeline.py`), so importing the module is what installs them.
- Tests live in `backend/tests/` and assert contracts. `backend/tests/__init__.py` makes them a package so `from .conftest import ...` works.

Python files and functions are snake_case. JSON keys stay camelCase because they are read directly by `frontend/src/types.ts`.

## Runtime

`create_app(default_package)` holds the default package as **runtime app state**, not a module-level constant, and `GET /work?package=/path/书.navelstar` selects another package per request (design 2.1). Storage functions always take the package path as an argument. `backend/tests/test_package.py::test_the_open_package_is_a_runtime_argument_not_a_global` holds this.

`?package=` takes only two kinds of path (EXP-BATCH46 item 5, 2026-12-09): a book on the shelf (a folder `storage.package_names` lists under the works root) or the open one (`app.state.default_package`: the startup argument, or what `POST /packages/select` switched to). Anything else is refused with 409 `package_not_in_works_root` by `package_param_guard`, the **first** app-level dependency, so a refused request runs no other dependency and no route and creates nothing (no collab database, no session snapshot). The frontend never sends the parameter; tests that need a second book put it in the works root (`NAVELSTAR_WORKS_HOME`, set per test by conftest) or pass it as the startup argument. `backend/tests/test_harden_1103.py` holds the rule across every route that declares `package`.

Without a package argument, startup (the `reopen_last_package` lifespan, so every `uvicorn --reload` restart too) reopens the user settings' `lastPackage`, which `POST /packages/select` writes. It reopens only a package still under the works root **and already at `CURRENT_SCHEMA_VERSION`**, probed read-only by `package_schema_version`: an older package would be migrated on first read, and that write is the author's to start by selecting it. A record whose package is gone is cleared. This runs at startup, never at import, so pytest collection cannot touch the author's settings. `backend/tests/test_startup_reopens_last_package.py` holds the three cases.

The package generation (`X-NavelStar-Package-Generation`) is saved next to `lastPackage` as `packageGeneration` and read back at that same startup, so it never restarts at 0: a reopened package keeps the number its open tabs hold, and a tab from before a restart can never match a later selection. The last two tests in that file hold both halves.

```bash
python3 -m backend path/to/作品.navelstar --port 8000
curl -s http://127.0.0.1:8000/work
curl -s http://127.0.0.1:8000/openapi.json    # source for frontend/src/api/schema.ts
```
