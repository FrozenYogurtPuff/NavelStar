"""FastAPI application factory. Package path remains request/runtime state."""
from __future__ import annotations

import argparse
import sqlite3
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

# This module is the composition root. Modules that register aggregate loaders
# or cascade actions do so at import, so every one of them must be imported
# here — a module nobody imports would have its cleanup silently skipped during
# a cascade. `08-15` adds its card module to this list.
from . import manuscript as _manuscript
from . import timeline as _timeline  # noqa: F401  (imported for its registrations)
from .manuscript import DuplicateIdError
from .response_models import Work
from .storage import FutureSchemaError, NotFoundError, PackageError, PackageNotFoundError, load_work


class TextBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str


class BeatBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    position: int
    title: str
    range: dict[str, int] | None = None
    color: str = "#64748b"
    tailFollowing: bool = False


class BeatPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = None
    range: dict[str, int] | None = None
    color: str | None = None
    tailFollowing: bool | None = None


class BeatOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")
    beatIds: list[str]


def create_app(default_package: str | Path | None = None) -> FastAPI:
    app = FastAPI(title="NavelStar Backend", version="0.1.0")
    app.state.default_package = Path(default_package).expanduser() if default_package else None

    # Every handler interpolates only schema numbers and fixed validation
    # messages. Manuscript text, card descriptions and keys never reach a
    # response body (08-14-first-version-scope/prd.md:300).
    @app.exception_handler(FutureSchemaError)
    async def future_schema_handler(_: Any, exc: FutureSchemaError) -> JSONResponse:
        return JSONResponse(
            status_code=409, content={"error": "unsupported_schema", "detail": str(exc)}
        )

    @app.exception_handler(PackageNotFoundError)
    async def package_missing_handler(_: Any, exc: PackageNotFoundError) -> JSONResponse:
        return JSONResponse(
            status_code=404, content={"error": "package_not_found", "detail": str(exc)}
        )

    @app.exception_handler(NotFoundError)
    async def not_found_handler(_: Any, exc: NotFoundError) -> JSONResponse:
        return JSONResponse(
            status_code=404, content={"error": "not_found", "detail": str(exc)}
        )

    @app.exception_handler(DuplicateIdError)
    async def duplicate_id_handler(_: Any, exc: DuplicateIdError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"error": "id_conflict", "detail": str(exc)})

    @app.exception_handler(sqlite3.IntegrityError)
    async def integrity_error_handler(
        _: Any, exc: sqlite3.IntegrityError
    ) -> JSONResponse:
        del exc
        return JSONResponse(
            status_code=422,
            content={
                "error": "invalid_package",
                "detail": "database constraint rejected the write",
            },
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
    def get_work(
        package: Annotated[
            str | None, Query(description="Path to a .navelstar package")
        ] = None,
    ) -> dict[str, Any]:
        return load_work(selected_package(package))

    # The write routes below follow the same no-content response constraint.
    @app.put("/chapters/{chapter_id}/text")
    def put_chapter_text(
        chapter_id: str, body: TextBody, package: str | None = None
    ) -> dict[str, Any]:
        return _manuscript.save_chapter_text(str(selected_package(package)), chapter_id, body.text)

    @app.post("/chapters/{chapter_id}/beats")
    def post_beat(chapter_id: str, body: BeatBody, package: str | None = None) -> dict[str, Any]:
        return _manuscript.create_beat(
            str(selected_package(package)), chapter_id, body.model_dump()
        )

    @app.patch("/beats/{beat_id}")
    def patch_beat(beat_id: str, body: BeatPatch, package: str | None = None) -> dict[str, Any]:
        return _manuscript.update_beat(
            str(selected_package(package)), beat_id, body.model_dump(exclude_unset=True)
        )

    @app.delete("/beats/{beat_id}")
    def remove_beat(beat_id: str, package: str | None = None) -> dict[str, Any]:
        return _manuscript.delete_beat(str(selected_package(package)), beat_id)

    @app.put("/chapters/{chapter_id}/beats/order")
    def put_beat_order(
        chapter_id: str, body: BeatOrder, package: str | None = None
    ) -> dict[str, Any]:
        return _manuscript.reorder_beats(str(selected_package(package)), chapter_id, body.beatIds)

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
