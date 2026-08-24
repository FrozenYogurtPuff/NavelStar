"""FastAPI application factory. Package path remains request/runtime state."""
from __future__ import annotations

import argparse
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse

# This module is the composition root. Modules that register aggregate loaders
# or cascade actions do so at import, so every one of them must be imported
# here — a module nobody imports would have its cleanup silently skipped during
# a cascade. `08-15` adds its card module to this list.
from . import timeline as _timeline  # noqa: F401  (imported for its registrations)
from .response_models import Work
from .storage import FutureSchemaError, PackageError, PackageNotFoundError, load_work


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
