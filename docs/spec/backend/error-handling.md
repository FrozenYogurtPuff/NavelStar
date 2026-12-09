# Error Handling

## The error types

[`backend/storage.py`](../../../backend/storage.py) raises domain errors; the error handlers registered by [`backend/routes/errors.py`](../../../backend/routes/errors.py) (and the few that belong to one area, next to its routes: data migration in `transfer.py`, cards in `world.py`) are the only place that turns them into HTTP.

| Raised | Meaning | Status | Body |
|---|---|---|---|
| `PackageNotFoundError` | Nothing to open at that path | 404 | `{"error":"package_not_found","detail":…}` |
| `FutureSchemaError` | The package was written by a newer build | 409 | `{"error":"unsupported_schema","detail":…}` |
| `PackageError` (other) | Bad suffix, missing work record, missing migration | 422 | `{"error":"invalid_package","detail":…}` |
| — | No package path given at all | 400 | FastAPI's `detail` |

`PackageNotFoundError` subclasses `PackageError`, and Starlette resolves handlers along the MRO, so the most specific handler wins. Register a new error's handler in `routes/errors.py` next to these (or in the area's `register` when only that area raises it); never let a raw `sqlite3` exception or a traceback reach the browser. Add a safe domain error instead.

`404` and `422` are deliberately different answers: "there is no package here" is a mistyped path, and the backend must not create one to make the error go away (see database-guidelines). "This is not a usable package" is a package that exists and is wrong.

### Why `FutureSchemaError` stays 409

The client cannot fix this by changing the request, which argues against 4xx generally; but the failure is not a server fault either, which rules out 5xx. RFC 9110 §15.5.10 defines 409 as a conflict with the state of the target resource — the target resource is the package, and its `schema_version` genuinely conflicts with what this build can serve. The browser branches on `error: "unsupported_schema"`, not on the number, so the code carries no behaviour of its own. Changing it now would invalidate the handoff already given to `08-15` and any front-end work in flight, for no gain. Keep 409.

## No manuscript, no keys, in any error

`08-14-first-version-scope/prd.md:300`. This is held structurally, not by good intentions:

1. Handlers interpolate only `str(exc)` from the domain errors above, and those messages are fixed strings plus schema *numbers* — no row, no field value, no request body.
2. `load_work` never constructs an error out of loaded data; the failure cases are decided before any content is read.
3. `create_package` deletes a package it failed to write, so a partially seeded book cannot be re-read into a later error message.

`backend/tests/test_no_content_leaks.py` makes it executable: it pulls every chapter paragraph, material body and plan-node body out of the seeded work and asserts none of them appear in the 404 response, the 409 response, a failed-seed exception, or the captured log — while separately asserting the 200 response *does* carry the manuscript, so the test cannot pass by the work being empty. Add a case there whenever you add a handler.

The app performs no telemetry and no crash reporting: a failure is answered to the caller and stays on the machine.
