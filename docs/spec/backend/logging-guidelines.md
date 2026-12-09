# Logging Guidelines

The backend writes to the local process log only. There is no telemetry client, analytics SDK, crash uploader, or remote log sink, and none may be added — `08-14-first-version-scope/prd.md:57` 「应用不建设使用遥测或自动崩溃上报」 makes this binding.

No module calls `logging.basicConfig`, installs logging middleware, or logs a request or response body. `backend/app.py` and `backend/routes/` do not log request or response bodies; its package-generation response-header middleware is not a logging middleware.

## Levels

- `INFO`: service lifecycle and schema-version transitions — event names and numeric versions only.
- `WARNING`: rejected package or client input — a reason code, never the input.
- `ERROR`: unexpected local failure — exception type and operation name, never a database row.
- `DEBUG`: off by default, and still forbidden from carrying author content.

## Never log

Chapter text, beat excerpts, material bodies, concept or relation descriptions, candidate text, context payloads, API keys, bearer tokens, cookies, or a whole request or response body.

If structured logging is ever added, the field set is: `event`, `schema_version`, entity type, count, duration, and a generated request id. Package paths are reduced to a basename.

## How this is held

`backend/tests/test_no_content_leaks.py::test_no_module_logs_a_body_and_no_remote_sink_exists` greps every `backend/*.py` for `request.body`, `response.body`, `logging.basicConfig`, `sentry` and `telemetry`, and greps [`backend/requirements.txt`](../../../backend/requirements.txt) for the common remote sinks. The other tests in that file capture logs at `DEBUG` across the read path and all three error paths and assert no fragment of the seeded work appears. Both fail loudly rather than drifting.

## Closed gap: uvicorn's access log

`python3 -m backend …` runs uvicorn, whose access log records the request line. The former package-opening flow used `GET /work?package=/Users/…/巡夜录.navelstar`, which put a package path — and so a work *title* — in the terminal. Package selection now uses `POST /packages/select` with the package directory name in the request body, so the package identity is no longer placed in the access-log request line. The old query-string behavior was retained temporarily because package opening originally followed the startup argument flow; the package-management routes close that gap. Do not paste historical access logs into a bug report unedited.
