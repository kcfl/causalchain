"""Shipment event taxonomy, transition policy, and canonical request hashing."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any


class EventType(StrEnum):
    SHIPMENT_CREATED = "SHIPMENT_CREATED"
    PICKED_UP = "PICKED_UP"
    ARRIVED_AT_FACILITY = "ARRIVED_AT_FACILITY"
    DEPARTED_FACILITY = "DEPARTED_FACILITY"
    IN_TRANSIT = "IN_TRANSIT"
    OUT_FOR_DELIVERY = "OUT_FOR_DELIVERY"
    DELIVERED = "DELIVERED"
    DELIVERY_EXCEPTION = "DELIVERY_EXCEPTION"


EVENT_SCHEMA_VERSION = 1

# Explicit transition policy. DELIVERED is terminal.
# Repeated facility scans and linehaul updates are permitted.
# DELIVERY_EXCEPTION has explicit recovery paths.
ALLOWED_TRANSITIONS: dict[EventType, frozenset[EventType]] = {
    EventType.SHIPMENT_CREATED: frozenset(
        {
            EventType.PICKED_UP,
            EventType.DELIVERY_EXCEPTION,
        }
    ),
    EventType.PICKED_UP: frozenset(
        {
            EventType.ARRIVED_AT_FACILITY,
            EventType.IN_TRANSIT,
            EventType.DELIVERY_EXCEPTION,
        }
    ),
    EventType.ARRIVED_AT_FACILITY: frozenset(
        {
            EventType.ARRIVED_AT_FACILITY,
            EventType.DEPARTED_FACILITY,
            EventType.OUT_FOR_DELIVERY,
            EventType.DELIVERY_EXCEPTION,
        }
    ),
    EventType.DEPARTED_FACILITY: frozenset(
        {
            EventType.IN_TRANSIT,
            EventType.ARRIVED_AT_FACILITY,
            EventType.OUT_FOR_DELIVERY,
            EventType.DELIVERY_EXCEPTION,
        }
    ),
    EventType.IN_TRANSIT: frozenset(
        {
            EventType.IN_TRANSIT,
            EventType.ARRIVED_AT_FACILITY,
            EventType.DEPARTED_FACILITY,
            EventType.OUT_FOR_DELIVERY,
            EventType.DELIVERY_EXCEPTION,
        }
    ),
    EventType.OUT_FOR_DELIVERY: frozenset(
        {
            EventType.DELIVERED,
            EventType.DELIVERY_EXCEPTION,
            EventType.ARRIVED_AT_FACILITY,
        }
    ),
    EventType.DELIVERY_EXCEPTION: frozenset(
        {
            EventType.DELIVERY_EXCEPTION,
            EventType.PICKED_UP,
            EventType.ARRIVED_AT_FACILITY,
            EventType.IN_TRANSIT,
            EventType.OUT_FOR_DELIVERY,
        }
    ),
    EventType.DELIVERED: frozenset(),
}


def is_transition_allowed(current: EventType, nxt: EventType) -> bool:
    """Return True if transitioning from current to nxt is allowed by policy."""
    return nxt in ALLOWED_TRANSITIONS[current]


def normalize_utc(value: datetime) -> datetime:
    """Convert an aware datetime to UTC."""
    return value.astimezone(UTC)


def canonical_request_hash(payload: dict[str, Any]) -> str:
    """Compute a deterministic SHA-256 hex digest for idempotency payload comparison."""
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()
