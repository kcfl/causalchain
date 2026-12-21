# Tracking Pipeline Evidence API (Proposed Schema for Laptop A)

Endpoint: **`GET /api/v1/tracking/{tracking_id}/evidence`** (served by `services/api` on `127.0.0.1:8000`, strictly read-only).

Preserves the existing customer tracking contract (`GET /api/v1/tracking/{tracking_id}`) unchanged and uses the existing `api_readonly` role with zero schema migrations or additional permissions.

## Design Rules

- **Consistent PostgreSQL snapshot**: Reads `shipments`, latest accepted `shipment_events` + `shipment_outbox` (`LEFT JOIN`), `tracking_projections`, and matching `tracking_events` inside one `REPEATABLE READ` `readonly=True` transaction.
- **Observation timestamp boundary**: `observed_at` records response assembly after both the PostgreSQL and Redis reads complete. Only the PostgreSQL reads share the `REPEATABLE READ` transaction snapshot; the Redis `XINFO GROUPS` read runs after that transaction closes.
- **Consistency guard**: If the projected sequence exceeds the latest accepted sequence, or equal sequences have different `event_id` values, the endpoint logs a sanitized inconsistency error and returns HTTP `503` (`DATABASE_UNAVAILABLE`). `comparison.projection_caught_up` is `true` only when both `sequence` and `event_id` match.
- **Explicit missing observations**: Missing `accepted`, `accepted.outbox`, `outbox.published_at`, `projection`, or Redis measurements are returned as `null` (with `redis_consumer_group.status = "unavailable"` and a sanitized `error` code). Values are never fabricated or defaulted to `0`.
- **Cross-stage linkage**: Reuses authoritative `shipment_id`, `event_id`, and `correlation_id` across `accepted` and `projection` records so an operator can connect ingestion, outbox, stream, and projection records.
- **Group-wide Redis scope**: `redis_consumer_group` reports `XINFO GROUPS` measurements scoped explicitly to `"scope": "consumer_group_wide"`. A `pending_entries: 0` or `lag: 0` value alone **cannot** establish that this specific shipment was processed; `comparison.projection_caught_up` is derived solely from shipment-level PostgreSQL records (`projected_sequence == accepted_sequence` and matching `event_id`).

## HTTP Status Codes

| Status | Meaning | Body |
| --- | --- | --- |
| `200 OK` | Shipment exists (caught up, lagging, awaiting first projection, or Redis unavailable) | `TrackingEvidenceResponse` |
| `404 Not Found` | Shipment does not exist | `{"detail": "Shipment not found.", "error_code": "NOT_FOUND"}` |
| `422 Unprocessable Entity` | Invalid tracking ID (`^[A-Z0-9][A-Z0-9_-]{2,63}$`, stripped) | `{"detail": "...", "error_code": "INVALID_INPUT"}` |
| `503 Service Unavailable` | PostgreSQL evidence store unavailable or timed out | `{"detail": "Tracking evidence is temporarily unavailable.", "error_code": "DATABASE_TIMEOUT" \| "DATABASE_UNAVAILABLE"}` |

## Proposed Response Schema (`TrackingEvidenceResponse`)

```json
{
  "tracking_id": "CC-EVID-001",
  "shipment_id": "UUID",
  "observed_at": "2026-12-21T05:45:00.123456Z",
  "accepted": {
    "event_id": "UUID",
    "sequence": 3,
    "event_type": "IN_TRANSIT",
    "facility_id": "BLR",
    "correlation_id": "UUID",
    "occurred_at": "2026-12-21T05:40:00Z",
    "ingested_at": "2026-12-21T05:40:01.000000Z",
    "outbox": {
      "outbox_id": "UUID",
      "status": "PUBLISHED",
      "created_at": "2026-12-21T05:40:01.000000Z",
      "published_at": "2026-12-21T05:40:01.250000Z",
      "attempt_count": 1,
      "stream_message_id": "1734759601250-0",
      "last_error": null
    }
  },
  "projection": {
    "event_id": "UUID",
    "sequence": 2,
    "event_type": "PICKED_UP",
    "facility_id": "DEL",
    "correlation_id": "UUID",
    "occurred_at": "2026-12-21T05:35:00Z",
    "ingested_at": "2026-12-21T05:35:01.000000Z",
    "projected_at": "2026-12-21T05:35:01.400000Z"
  },
  "comparison": {
    "accepted_sequence": 3,
    "projected_sequence": 2,
    "projection_lag_events": 1,
    "projection_caught_up": false
  },
  "redis_consumer_group": {
    "scope": "consumer_group_wide",
    "status": "available",
    "stream": "causalchain:shipments:v1",
    "consumer_group": "tracking-projector-v1",
    "pending_entries": 1,
    "lag": 0,
    "consumers": 1,
    "error": null
  }
}
```

### Nullable / Explicit Missing Cases

- **Awaiting first projection**: `projection` is `null`; `comparison` has `accepted_sequence: 1`, `projected_sequence: null`, `projection_lag_events: 1`, `projection_caught_up: false`.
- **Outbox not yet published**: `accepted.outbox.status` is `"PENDING"` and `published_at` is `null`.
- **Missing outbox row**: `accepted.outbox` is `null`.
- **Missing accepted event**: `accepted` is `null`; `comparison.accepted_sequence`, `projection_lag_events`, and `projection_caught_up` are `null`.
- **Redis unreachable / timeout / missing group**: `redis_consumer_group.status` is `"unavailable"`, `pending_entries` / `lag` / `consumers` are `null`, and `error` is `"not_configured" | "timeout" | "group_not_found" | "unavailable"`.
- **Redis returns unknown lag**: `redis_consumer_group.lag` stays `null` (never coerced to `0`).
