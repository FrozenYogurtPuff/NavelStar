"""FastAPI application factory. Package path remains request/runtime state."""

from __future__ import annotations

import argparse
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

# This module is the composition root. Modules that register aggregate loaders
# or cascade actions do so at import, so every one of them must be imported
# here — a module nobody imports would have its cleanup silently skipped during
# a cascade. `08-15` adds its card module to this list.
from . import timeline as _timeline  # noqa: F401  (imported for its registrations)
from .response_models import Work
from .storage import FutureSchemaError, PackageError, PackageNotFoundError, load_work
from .timeline import (
    DuplicateTimeNodeError,
    TimeNodeConstraintError,
    TimeNodeNotFoundError,
    create_time_node,
    delete_time_node,
    dissolve_folder,
    relocate_time_node,
    time_node_impact,
    update_time_node,
)


class StrictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TimeNodeCreate(StrictRequest):
    id: str
    parentId: str | None = None
    position: int = Field(ge=0)
    kind: str
    title: str
    description: str = ""


class TimeNodePatch(StrictRequest):
    title: str | None = None
    description: str | None = None


class TimeNodeLocation(StrictRequest):
    parentId: str | None
    orderedSiblingIds: list[str]


def create_app(default_package: str | Path | None = None) -> FastAPI:
    app = FastAPI(title="NavelStar Backend", version="0.1.0")
    app.state.default_package = Path(default_package).expanduser() if default_package else None

    # Every handler interpolates only schema numbers and fixed validation
    # messages. Manuscript text, card descriptions and keys never reach a
    # response body (08-14-first-version-scope/prd.md:300 「日志与错误信息不得写出作品正文或密钥」).
    @app.exception_handler(FutureSchemaError)
    async def future_schema_handler(_: Any, exc: FutureSchemaError) -> JSONResponse:
        return JSONResponse(
            status_code=409, content={"error": "unsupported_schema", "detail": str(exc)}
        )

    @app.exception_handler(RequestValidationError)
    async def request_validation_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
        details = []
        for error in exc.errors():
            details.append(
                {"type": error.get("type"), "loc": error.get("loc"), "msg": error.get("msg")}
            )
        return JSONResponse(
            status_code=422, content={"error": "invalid_request", "detail": details}
        )

    @app.exception_handler(DuplicateTimeNodeError)
    async def duplicate_time_node_handler(_: Any, exc: DuplicateTimeNodeError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"error": "duplicate_id", "detail": str(exc)})

    @app.exception_handler(TimeNodeNotFoundError)
    async def time_node_missing_handler(_: Any, exc: TimeNodeNotFoundError) -> JSONResponse:
        return JSONResponse(status_code=404, content={"error": "not_found", "detail": str(exc)})

    @app.exception_handler(TimeNodeConstraintError)
    async def time_node_constraint_handler(_: Any, exc: TimeNodeConstraintError) -> JSONResponse:
        return JSONResponse(
            status_code=422, content={"error": "constraint_violated", "detail": str(exc)}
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

    @app.post("/time-nodes")
    def post_time_node(body: TimeNodeCreate, package: str | None = None) -> dict[str, int]:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            raise HTTPException(status_code=400, detail="package path is required")
        return create_time_node(
            selected,
            node_id=body.id,
            kind=body.kind,
            parent_id=body.parentId,
            position=body.position,
            title=body.title,
            description=body.description,
        )

    @app.patch("/time-nodes/{node_id}")
    def patch_time_node(
        node_id: str, body: TimeNodePatch, package: str | None = None
    ) -> dict[str, int]:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            raise HTTPException(status_code=400, detail="package path is required")
        return update_time_node(selected, node_id, title=body.title, description=body.description)

    @app.put("/time-nodes/{node_id}/location")
    def put_time_node_location(
        node_id: str, body: TimeNodeLocation, package: str | None = None
    ) -> dict[str, int]:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            raise HTTPException(status_code=400, detail="package path is required")
        return relocate_time_node(
            selected, node_id, parent_id=body.parentId, ordered_sibling_ids=body.orderedSiblingIds
        )

    @app.post("/time-nodes/{node_id}/dissolve")
    def post_time_node_dissolve(node_id: str, package: str | None = None) -> dict[str, int]:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            raise HTTPException(status_code=400, detail="package path is required")
        return dissolve_folder(selected, node_id)

    @app.get("/time-nodes/{node_id}/delete-impact")
    def get_time_node_impact(node_id: str, package: str | None = None) -> dict[str, int]:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            raise HTTPException(status_code=400, detail="package path is required")
        return time_node_impact(selected, node_id)

    @app.delete("/time-nodes/{node_id}")
    def remove_time_node(node_id: str, package: str | None = None) -> dict[str, Any]:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            raise HTTPException(status_code=400, detail="package path is required")
        return delete_time_node(selected, node_id)

    @app.get("/work", response_model=None, responses={200: {"model": Work}})
    def get_work(
        package: Annotated[str | None, Query(description="Path to a .navelstar package")] = None,
    ) -> dict[str, Any]:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            raise HTTPException(status_code=400, detail="package path is required")
        # The model is registered for OpenAPI documentation, while the
        # assembler remains an extension point: later modules may contribute
        # fields before their own response model is available.
        return load_work(selected)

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
