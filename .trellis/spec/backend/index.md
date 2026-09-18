# Backend Development Guidelines

A local Python 3.11 FastAPI service under [`backend/`](../../../backend/). It opens a `.navelstar` directory package and serves the whole `Work` aggregate at `GET /work` ([`backend/app.py`](../../../backend/app.py)). One machine, one author, no accounts, no sync.

## Pre-development checklist

1. `python3 ./.trellis/scripts/task.py current` — work under an `in_progress` task.
2. Read [`database-guidelines.md`](./database-guidelines.md) before touching the schema or any query; read [`error-handling.md`](./error-handling.md) and [`logging-guidelines.md`](./logging-guidelines.md) before adding a route or a failure path.
3. Install once: `python3 -m pip install -r backend/requirements.txt`.
4. Verify from the repository root:

   ```bash
   ruff check backend
   mypy backend
   python3 -m pytest backend/tests
   ```

## Guides

| Guide | Description | Status |
|---|---|---|
| [Directory Structure](./directory-structure.md) | Module layout, where code goes, how to run the service | Complete |
| [Database Guidelines](./database-guidelines.md) | Package layout, `position` constraints, transactions, migrations | Complete |
| [Error Handling](./error-handling.md) | Domain errors, status codes, the no-content-in-errors rule | Complete |
| [Logging Guidelines](./logging-guidelines.md) | Local-only logs and what may never be logged | Complete |
| [Quality Guidelines](./quality-guidelines.md) | Lint/test policy for write paths | Wave 2 (child 2) |
| [Agent Tool Contracts](./agent-tools.md) | Proposal addressing, lineage, streaming persistence, prompt tests, and read-only usage statistics | Active |

## The two extension points

Both live in [`backend/aggregate.py`](../../../backend/aggregate.py) and both have a real caller today:

- `aggregate_assembler` — `load_work` assembles the response out of registered section loaders and nothing else. A new entity registers its own loader; a later loader wins on a shared key.
- `cascade_registry` — `backend/timeline.py:delete_time_node` calls it inside its transaction for every disappearing time node. A module registers the cleanup of its own references.

`08-15-relation-cards-injection` plugs into these rather than building a second foundation. See `.trellis/tasks/08-23-work-package-and-read/research/handoff-to-08-15.md`.

## Standing constraints

- The open package is runtime state, never a module-level singleton (design 2.1).
- Anything rebuildable from `work.sqlite3` belongs under `derived/`, never in the authoritative database.
- Errors and logs carry no manuscript text and no keys (`08-14-first-version-scope/prd.md:300`).
- IDs come from the front end as ULIDs; the backend validates, it does not mint (design 3.1).
