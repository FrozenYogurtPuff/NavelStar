"""Shared strict request-body base for backend write endpoints."""

from pydantic import BaseModel, ConfigDict


class StrictRequest(BaseModel):
    """Reject fields that the selected endpoint does not persist."""

    model_config = ConfigDict(extra="forbid")
