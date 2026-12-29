"""Strict Pydantic v2 request and response models for the scanner service."""

from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.events import EVENT_SCHEMA_VERSION, EventType, normalize_utc

_TRACKING_ID_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{2,63}$")
_FACILITY_ID_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{1,31}$")
_IDEMPOTENCY_KEY_RE = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_MAX_METADATA_KEYS = 16
_MAX_METADATA_BYTES = 2048


def validate_tracking_id(value: str) -> str:
    cleaned = value.strip()
    if not _TRACKING_ID_RE.match(cleaned):
        raise ValueError("tracking_id must match ^[A-Z0-9][A-Z0-9_-]{2,63}$")
    return cleaned


def validate_facility_id(value: str) -> str:
    cleaned = value.strip()
    if not _FACILITY_ID_RE.match(cleaned):
        raise ValueError("facility code must match ^[A-Z0-9][A-Z0-9_-]{1,31}$")
    return cleaned


def validate_idempotency_key(value: str) -> str:
    cleaned = value.strip()
    if not _IDEMPOTENCY_KEY_RE.match(cleaned):
        raise ValueError("Idempotency-Key must match ^[A-Za-z0-9._:-]{1,128}$")
    return cleaned


class LiveResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["alive"] = "alive"
    service: str


class DependencyCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["healthy", "unhealthy"]
    latency_ms: float | None = None
    error: Literal["not_configured", "timeout", "unavailable"] | None = None


class ReadyResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["ready", "not_ready"]
    postgres: DependencyCheck


class ErrorResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    detail: str
    error_code: str


def _validate_metadata_text(value: Any) -> None:
    # PostgreSQL jsonb cannot store NUL or an unpaired Unicode surrogate.
    if isinstance(value, str):
        if "\x00" in value:
            raise ValueError("metadata contains a NUL character")
        value.encode("utf-8")
    elif isinstance(value, dict):
        for key, item in value.items():
            _validate_metadata_text(key)
            _validate_metadata_text(item)
    elif isinstance(value, list):
        for item in value:
            _validate_metadata_text(item)


class CreateShipmentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tracking_id: str
    origin_facility: str
    destination_facility: str
    occurred_at: datetime | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("tracking_id")
    @classmethod
    def _check_tracking(cls, v: str) -> str:
        return validate_tracking_id(v)

    @field_validator("origin_facility", "destination_facility")
    @classmethod
    def _check_facility(cls, v: str) -> str:
        return validate_facility_id(v)

    @field_validator("occurred_at")
    @classmethod
    def _check_tz_aware(cls, v: datetime | None) -> datetime | None:
        if v is None:
            return None
        if v.tzinfo is None or v.utcoffset() is None:
            raise ValueError("occurred_at must include a timezone offset (UTC recommended)")
        return normalize_utc(v)

    @field_validator("metadata")
    @classmethod
    def _check_metadata(cls, v: dict[str, Any]) -> dict[str, Any]:
        if len(v) > _MAX_METADATA_KEYS:
            raise ValueError(f"metadata may contain at most {_MAX_METADATA_KEYS} keys")
        encoded = json.dumps(v, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
        if len(encoded.encode("utf-8")) > _MAX_METADATA_BYTES:
            raise ValueError(f"metadata must not exceed {_MAX_METADATA_BYTES} bytes")
        _validate_metadata_text(v)
        return v


class AppendEventRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_type: EventType
    facility_id: str
    occurred_at: datetime
    schema_version: int = Field(default=EVENT_SCHEMA_VERSION, ge=1, le=10)

    @field_validator("facility_id")
    @classmethod
    def _check_facility(cls, v: str) -> str:
        return validate_facility_id(v)

    @field_validator("occurred_at")
    @classmethod
    def _check_tz_aware(cls, v: datetime) -> datetime:
        if v.tzinfo is None or v.utcoffset() is None:
            raise ValueError("occurred_at must include a timezone offset (UTC recommended)")
        return normalize_utc(v)


class ShipmentRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    tracking_id: str
    origin_facility: str
    destination_facility: str
    schema_version: int
    created_at: datetime
    metadata: dict[str, Any]
    current_state: EventType
    last_sequence: int


class EventRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    shipment_id: UUID
    sequence: int
    event_type: EventType
    facility_id: str
    occurred_at: datetime
    ingested_at: datetime
    correlation_id: UUID
    idempotency_key: str
    schema_version: int


class OutboxRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    event_id: UUID
    status: Literal["PENDING", "PUBLISHED", "FAILED"]
    created_at: datetime
    published_at: datetime | None = None
    attempt_count: int


class ShipmentCreatedResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    replayed: bool
    shipment: ShipmentRecord
    initial_event: EventRecord
    outbox: OutboxRecord


class EventCreatedResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    replayed: bool
    tracking_id: str
    event: EventRecord
    outbox: OutboxRecord


class ShipmentEventsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tracking_id: str
    shipment_id: UUID
    total: int
    events: list[EventRecord]
