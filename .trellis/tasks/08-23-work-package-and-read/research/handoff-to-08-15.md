# Backend foundation handoff — for `08-15-relation-cards-injection`

Wave 1 of `08-23-backend-backfill` has landed the foundation: the package layout, the SQLite schema, migrations, `GET /work`, and the two extension points you plug into. Nothing here needs re-deciding; adapt to it rather than building a second foundation (parent design 4.3(2)).

Everything named below exists on this branch and is covered by `backend/tests/`.

## 1. Package layout

A project package is a **directory** ending in `.navelstar`:

```text
巡夜录.navelstar/
  work.sqlite3        ← authoritative. Your card tables go here.
  derived/            ← rebuildable. Delete it and the work survives.
    index.sqlite3     ← reserved for FTS/vector indexes. Not built yet.
```

The rule for placing a table: **can it be regenerated from `work.sqlite3` alone?** If yes it belongs in `derived/` and must not be created in the authoritative database. Card snapshots and existence ranges are authored data, so they are authoritative tables.

**Opening and creating are two different operations, and must stay so:**

| | Function | Behaviour |
|---|---|---|
| Open | `backend.storage.connect(path)` / `open_package(path)` / `load_work(path)` | Requires an existing package. Raises `PackageNotFoundError` (HTTP 404). Creates nothing but `derived/`. |
| Create | `backend.storage.create_package(path, seed)` | Refuses an existing package; cleans up after itself if creation fails. |

The package path is **always an argument**. `create_app(default_package)` keeps a default only as runtime app state and `GET /work?package=…` selects another per request (design 2.1). Do not introduce a module-level current-package singleton — a package-opening UI is coming.

Connections are opened with `journal_mode=WAL` and `foreign_keys=ON`.

## 2. Migrations

[`backend/storage.py`](../../../../backend/storage.py) owns `CURRENT_SCHEMA_VERSION` and the `MIGRATIONS: dict[int, Migration]` map. To add your tables:

1. Write `_migration_2(conn)` creating `concept`, `relation`, `card_snapshot`, and your existence-range columns.
2. Register it: `MIGRATIONS = {1: _migration_1, 2: _migration_2}`.
3. `CURRENT_SCHEMA_VERSION = 2`.

Applied versions are recorded in `schema_migration`. Opening an older package runs every missing migration in order inside a transaction and updates `work.schema_version`; opening a newer one raises `FutureSchemaError` → HTTP 409 `unsupported_schema` and reads nothing. A package whose `work` table has no row is reported as incomplete rather than crashing.

**Both trees share one version sequence and one map.** Numbers go by whoever lands first; if `08-23`'s later waves take 2, yours is 3.

Two schema rules that will bite you if you miss them, both in [`database-guidelines.md`](../../../spec/backend/database-guidelines.md):

- SQLite treats NULLs as distinct, so `UNIQUE(parent_id, position)` **does not constrain a tree's root**. Any nullable-parent ordering needs a partial unique index beside it (`… WHERE parent_id IS NULL`).
- Sibling reordering goes through a temporary negative range inside one transaction. Do not drop constraints to get a reorder through.

## 3. Cascade hooks — how to register cleanup

`backend.aggregate.cascade_registry` is the extension point, and it now has a real caller: **`backend/timeline.py:delete_time_node`**, which runs every registered action for every doomed node inside one transaction, then deletes the subtree and bumps `work.revision`.

```python
# in your own module
import sqlite3
from backend.aggregate import cascade_registry

def _clear_card_snapshots(conn: sqlite3.Connection, time_node_id: str) -> None:
    conn.execute("DELETE FROM card_snapshot WHERE time_point_id=?", (time_node_id,))

def _clear_existence_bounds(conn: sqlite3.Connection, time_node_id: str) -> None:
    conn.execute("UPDATE concept SET exists_from=NULL WHERE exists_from=?", (time_node_id,))
    # …and exists_until, and the same for relation

for action in (_clear_card_snapshots, _clear_existence_bounds):
    cascade_registry.register(action)
```

Three things to know:

- **Registration happens at module import, next to the actions** — that is how `backend/timeline.py` installs this tree's three (`plan_node`, `text_ref`, `chapter` time-point clearing). Make sure something imports your module; `backend/app.py` is the composition root.
- Your action runs **inside the caller's transaction**. Raise and the whole deletion rolls back — `test_the_cascade_is_one_transaction` proves it. Do not commit, and do not open a second connection.
- 初始 description is never touched by a deletion (`frontend/src/types.ts:131`). Only snapshots keyed on the doomed point and existence bounds pointing at it go.

`backend/timeline.py:time_node_impact` is the "what will this delete" half (design 3.3, step 1). It returns `{"timeNodes","planNodes","textRefs","chapters","cards"}`; **`cards` is hard-coded 0 today** and is yours to fill in — the key exists now so that adding it is not a change to this tree's response shape.

Dissolving a folder is a *different* operation that touches no reference at all. It is not a flag on deletion and must not become one.

Tests: `backend/tests/test_aggregate.py`.

## 4. Aggregate assembly — how to add cards to `GET /work`

`load_work` no longer builds the response inline. It assembles it from loaders registered on `backend.aggregate.aggregate_assembler`, and this tree's eight sections are registered exactly the same way you will register yours (`SECTION_LOADERS` in `backend/storage.py`).

```python
from backend.aggregate import aggregate_assembler

def _load_cards(conn: sqlite3.Connection) -> dict[str, Any]:
    return {"concepts": [...], "relations": [...]}

aggregate_assembler.register(_load_cards)
```

- A loader takes a connection and returns the fragment of the aggregate it owns.
- **Later loaders win on a shared key.** This tree registers `concepts: []` and `relations: []` as placeholders; your loader is registered afterwards and overrides them. Do not delete the placeholders — they keep the response shape complete while your backend is absent.
- Do not add a route, do not open a second connection to the package, and do not edit `load_work`.

Tests: `backend/tests/test_aggregate.py::test_a_later_module_can_add_and_override_sections`.

## 5. What this tree owns, and the seed

`work`, `volume`, `chapter`, `beat`, `story_line`, `plan_node`, `text_ref`, `material`, and **`time_node`**. You read `time_node`; you do not write it.

`backend/seed/sample_work.json` is 《巡夜录》 — the same work as `frontend/src/fixture.ts`, minus the cards. It deliberately carries the awkward cases (a three-level plan nest, one node with five scattered 对应正文, an empty timeline folder, a beat with a null range). **The fixture's 5 concepts and 2 relations are not in it** because their tables are yours. When you land, extend the seed with them so the sample work is whole again.

`GET /work` also carries `revision`, the global counter on `work` (design 3.2). It rides along with every read and is bumped by structural writes; the browser uses it as a weak "your view is stale" hint. It blocks nothing.
