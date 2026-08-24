"""FastAPI application factory. Package path remains request/runtime state."""
from __future__ import annotations

import argparse
from pathlib import Path
from typing import Annotated, Any

from fastapi import Body, FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse

# This module is the composition root. Modules that register aggregate loaders
# or cascade actions do so at import, so every one of them must be imported
# here — a module nobody imports would have its cleanup silently skipped during
# a cascade. `08-15` adds its card module to this list.
from . import timeline as _timeline  # noqa: F401  (imported for its registrations)
from .plan import (
    create_plan_node,
    create_story_line,
    create_text_ref,
    delete_plan_node,
    delete_story_line,
    delete_text_ref,
    reorder_plan_nodes,
    reorder_story_lines,
    reorder_text_refs,
    update_plan_node,
    update_story_line,
    update_text_ref,
)
from .response_models import Work
from .storage import (
    ConflictError,
    EntityNotFoundError,
    FutureSchemaError,
    PackageError,
    PackageNotFoundError,
    RequestError,
    load_work,
)

PackageQuery = Annotated[str | None, Query(description="Path to a .navelstar package")]


def create_app(default_package: str | Path | None = None) -> FastAPI:
    app = FastAPI(title="NavelStar Backend", version="0.1.0")
    app.state.default_package = Path(default_package).expanduser() if default_package else None

    # Every handler interpolates only schema numbers and fixed validation
    # messages. Manuscript text, card descriptions and keys never reach a
    # response body (08-14-first-version-scope/prd.md:300 「日志与错误信息不得写出作品正文或密钥」).
    @app.exception_handler(ConflictError)
    async def conflict_handler(_: Any, exc: ConflictError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"error": "duplicate_id", "detail": str(exc)})

    @app.exception_handler(EntityNotFoundError)
    async def entity_not_found_handler(_: Any, exc: EntityNotFoundError) -> JSONResponse:
        return JSONResponse(status_code=404, content={"error": "not_found", "detail": str(exc)})

    @app.exception_handler(RequestError)
    async def request_error_handler(_: Any, exc: RequestError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"error": "invalid_request", "detail": str(exc)})

    @app.exception_handler(KeyError)
    async def key_error_handler(_: Any, __: KeyError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"error": "invalid_request", "detail": "required field is missing"})

    @app.exception_handler(ValueError)
    async def value_error_handler(_: Any, __: ValueError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"error": "invalid_request", "detail": "field has an invalid value"})

    @app.exception_handler(FutureSchemaError)
    async def future_schema_handler(_: Any, exc: FutureSchemaError) -> JSONResponse:
        return JSONResponse(
            status_code=409, content={"error": "unsupported_schema", "detail": str(exc)}
        )

    @app.exception_handler(PackageNotFoundError)
    async def package_missing_handler(_: Any, exc: PackageNotFoundError) -> JSONResponse:
        # Opening is not creating: a mistyped path is a miss, not a new book.
        return JSONResponse(
            status_code=404, content={"error": "package_not_found", "detail": str(exc)}
        )

    @app.exception_handler(PackageError)
    async def package_handler(_: Any, exc: PackageError) -> JSONResponse:
        return JSONResponse(
            status_code=422, content={"error": "invalid_package", "detail": str(exc)}
        )

    def selected_package(package: str | None) -> Path:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            raise HTTPException(status_code=400, detail="package path is required")
        return selected

    @app.get("/work", response_model=None, responses={200: {"model": Work}})
    def get_work(package: PackageQuery = None) -> dict[str, Any]:
        return load_work(selected_package(package))

    @app.post("/story-lines")
    def post_story_line(data: Annotated[dict[str, Any], Body()], package: PackageQuery = None) -> dict[str, Any]:
        return create_story_line(selected_package(package), data)

    @app.patch("/story-lines/{line_id}")
    def patch_story_line(line_id: str, data: Annotated[dict[str, Any], Body()], package: PackageQuery = None) -> dict[str, Any]:
        return update_story_line(selected_package(package), line_id, data)

    @app.delete("/story-lines/{line_id}")
    def remove_story_line(line_id: str, package: PackageQuery = None) -> dict[str, Any]:
        return delete_story_line(selected_package(package), line_id)

    @app.put("/story-lines/order")
    def put_story_line_order(data: Annotated[dict[str, Any], Body()], package: PackageQuery = None) -> dict[str, Any]:
        return reorder_story_lines(selected_package(package), list(data["lineIds"]))

    @app.post("/plan-nodes")
    def post_plan_node(data: Annotated[dict[str, Any], Body()], package: PackageQuery = None) -> dict[str, Any]:
        return create_plan_node(selected_package(package), data)

    @app.patch("/plan-nodes/{node_id}")
    def patch_plan_node(node_id: str, data: Annotated[dict[str, Any], Body()], package: PackageQuery = None) -> dict[str, Any]:
        return update_plan_node(selected_package(package), node_id, data)

    @app.delete("/plan-nodes/{node_id}")
    def remove_plan_node(node_id: str, package: PackageQuery = None) -> dict[str, Any]:
        return delete_plan_node(selected_package(package), node_id)

    @app.put("/story-lines/{line_id}/node-order")
    def put_node_order(line_id: str, data: Annotated[dict[str, Any], Body()], package: PackageQuery = None) -> dict[str, Any]:
        if "parentId" not in data:
            raise RequestError("parentId is required")
        return reorder_plan_nodes(selected_package(package), line_id, data["parentId"], list(data["nodeIds"]))

    @app.post("/plan-nodes/{node_id}/text-refs")
    def post_text_ref(node_id: str, data: Annotated[dict[str, Any], Body()], package: PackageQuery = None) -> dict[str, Any]:
        return create_text_ref(selected_package(package), node_id, data)

    @app.patch("/text-refs/{ref_id}")
    def patch_text_ref(ref_id: str, data: Annotated[dict[str, Any], Body()], package: PackageQuery = None) -> dict[str, Any]:
        return update_text_ref(selected_package(package), ref_id, data)

    @app.delete("/text-refs/{ref_id}")
    def remove_text_ref(ref_id: str, package: PackageQuery = None) -> dict[str, Any]:
        return delete_text_ref(selected_package(package), ref_id)

    @app.put("/plan-nodes/{node_id}/text-refs/order")
    def put_text_ref_order(node_id: str, data: Annotated[dict[str, Any], Body()], package: PackageQuery = None) -> dict[str, Any]:
        return reorder_text_refs(selected_package(package), node_id, list(data["textRefIds"]))

    return app


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Serve a NavelStar package")
    parser.add_argument("package", type=Path, help="path ending in .navelstar")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args()
    uvicorn.run(create_app(args.package), host=args.host, port=args.port)


app = create_app()

if __name__ == "__main__":
    main()
