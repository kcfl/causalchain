# Asynchronous Shipment Tracking Pipeline (`services/pipeline`)

Phase 3B.2 completes the live asynchronous shipment-processing path:

```mermaid
flowchart LR
    Scanner["scanner (127.0.0.1:8001)"] --> PG1[("PostgreSQL<br/>shipments / shipment_events<br/>shipment_outbox")]
    PG1 -- "FOR UPDATE SKIP LOCKED + lease" --> Pub["outbox-publisher<br/>(internal :9101)"]
    Pub -- "XADD (at-least-once, no XTRIM)" --> RD[("Redis Streams<br/>causalchain:shipments:v1<br/>AOF + noeviction")]
    RD -- "XREADGROUP / XAUTOCLAIM<br/>tracking-projector-v1" --> Wrk["tracking-worker<br/>(internal :9102)"]
    Wrk -- "atomic tx + advisory lock" --> PG2[("PostgreSQL<br/>tracking_projections<br/>tracking_events<br/>tracking_pending_events")]
    Wrk -. "XACK after commit" .-> RD
    API["api (127.0.0.1:8000)<br/>read-only"] -- "SELECT only" --> PG2
    Pub -. "reconcile missing stream entries" .-> PG2
```

## Redis Streams Contract

| Setting | Default | Purpose |
|---|---|---|
| Stream name | `causalchain:shipments:v1` | Versioned durable event transport (`PIPELINE_STREAM_NAME`) |
| Consumer group | `tracking-projector-v1` | Created with `id='0' MKSTREAM` so earlier entries are never skipped |
| Consumer name | `worker-<hostname>-<pid>` | Unique per worker instance (`PIPELINE_CONSUMER_NAME`) |
| Trimming | None (no `MAXLEN`/`MINID`) | Prevents premature eviction of unconsumed entries |
| Persistence | `appendonly yes`, `appendfsync everysec`, volume `redis_data` | Survives container restarts and recreations |
| Memory policy | `maxmemory 128mb`, `noeviction` | Fails loudly with `OOM` (`last_error='redis_oom'`); outbox keeps row `PENDING` |

### Message Schema (Flat String Map)

| Field | Format | Notes |
|---|---|---|
| `event_id` | UUID | Authoritative `shipment_events.id` (idempotency key) |
| `shipment_id` | UUID | Authoritative `shipments.id` |
| `tracking_id` | string | Public tracking ID |
| `sequence` | integer string (`>= 1`) | Per-shipment monotonic sequence |
| `event_type` | `EventType` string | One of the 8 shipment event types |
| `facility_id` | string | Facility code |
| `occurred_at` | UTC ISO-8601 | Event occurrence timestamp |
| `ingested_at` | UTC ISO-8601 | Authoritative ingestion timestamp |
| `correlation_id` | UUID | Propagated across scanner, outbox, stream, worker, and logs |
| `schema_version` | integer string (`>= 1`) | Event payload version |
| `outbox_id` | UUID | `shipment_outbox.id` |
| `replayed` | `"true"` / `"false"` | `"true"` when re-enqueued by PostgreSQL reconciliation |

### Acknowledgement, Reclaim & Ordering Policy

- **Publisher (`outbox-publisher`)**: Claims bounded batches (`PIPELINE_BATCH_SIZE=25`) with `FOR UPDATE SKIP LOCKED` and a lease (`claimed_at`, `PIPELINE_CLAIM_LEASE_SECONDS=30`). Commits the claim before calling Redis `XADD`, and updates `status = 'PUBLISHED'` only after Redis returns a message ID. Transient failures increment `attempt_count`, release the claim, set bounded exponential backoff (`next_attempt_at`), and record a sanitized `last_error` (`redis_oom`, `redis_timeout`, `redis_unavailable`).
- **Crash window safety**: If the publisher crashes between `XADD` and the PostgreSQL `UPDATE`, the row stays `PENDING`; once the lease expires, a restarted or peer publisher re-publishes the same `event_id`, and the worker safely skips the duplicate.
- **Redis loss recovery**: Both services keep `XGROUP CREATE ... 0 MKSTREAM` idempotent. On startup and every `PIPELINE_RECONCILE_INTERVAL_SECONDS` (5 s), the publisher checks `PUBLISHED` rows older than `PIPELINE_RECONCILE_MIN_AGE_SECONDS` (5 s) absent from both `tracking_events` and `tracking_pending_events`. If `XRANGE` cannot find `stream_message_id` in Redis, the publisher replays the authoritative PostgreSQL event with `replayed="true"` and updates `stream_message_id`.
- **Worker (`tracking-worker`)**: Drains its own pending entries (`0`) on startup, reclaims abandoned entries from crashed consumers via `XAUTOCLAIM` (`PIPELINE_CLAIM_IDLE_MS=15000`), and reads new entries (`>`). Every event runs inside one PostgreSQL transaction serialized per shipment via `pg_advisory_xact_lock(hashtextextended('tracking:' || shipment_id, 0))`:
  - Duplicate `event_id` in `tracking_events` or `tracking_pending_events` → skip safely, increment `duplicate_deliveries_total`, then `XACK`.
  - Future `sequence > expected` (sequence gap) → buffer durably in `tracking_pending_events` without advancing `tracking_projections`, log `sequence_gap_detected`, then `XACK`. Missing earlier events are **never** silently skipped.
  - Exact `sequence == expected` → append to `tracking_events` (preserving `occurred_at` and `ingested_at`, recording actual `projected_at`), drain all contiguous buffered rows from `tracking_pending_events`, monotonically upsert `tracking_projections` (`WHERE last_sequence < EXCLUDED.last_sequence`), then `XACK` **only after commit**.
  - Conflicting older `sequence < expected` with a different `event_id` → refuse without regressing state, leave unacked.

## Migration `0002_tracking_projection.sql` & Least-Privilege Roles

`0001_shipment_ingestion.sql` is untouched (checksum preserved). `0002_tracking_projection.sql` adds nullable lease/replay columns to `shipment_outbox` plus three tables: `tracking_projections`, append-only `tracking_events` (with `BEFORE UPDATE OR DELETE` trigger), and `tracking_pending_events`.

`scanner-migrate` manages four distinct roles in `public.managed_db_roles` (widening Phase 3B.1's 2-purpose CHECK constraint only after metadata ownership verification passes):

| Purpose | Default Role | Privileges |
|---|---|---|
| `scanner` | `scanner_app` | `SELECT, INSERT` on `shipments`, `shipment_events`, `shipment_outbox` |
| `investigation_api` | `api_readonly` | `SELECT` on `shipments`, `shipment_events`, `shipment_outbox`, `tracking_projections`, `tracking_events` (no access to `tracking_pending_events`) |
| `outbox_publisher` | `publisher_app` | `SELECT` on `shipments`, `shipment_events`, `shipment_outbox`, `tracking_events`, `tracking_pending_events`; column-level `UPDATE` only on outbox state/claim/error columns (`status`, `published_at`, `attempt_count`, `last_error`, `claimed_at`, `claimed_by`, `next_attempt_at`, `stream_message_id`) |
| `tracking_worker` | `worker_app` | `SELECT` on `shipments`; `SELECT, INSERT, UPDATE` on `tracking_projections`; `SELECT, INSERT` on `tracking_events`; `SELECT, INSERT, DELETE` on `tracking_pending_events` |

All four roles have `CREATE` on `public`, DDL, `schema_migrations`, and `managed_db_roles` revoked.

## Shared Tracking API (`GET /api/v1/tracking/{tracking_id}`)

Served by `services/api` on `127.0.0.1:8000` (read-only PostgreSQL access only; unaffected by Redis outages):

- `200 OK`: complete projected timeline (`events[]` ascending by `sequence`, `event_id`, `sequence`, `event_type`, `facility_id`, `occurred_at`, `projected_at`) plus summary fields derived from `tracking_projections`.
- `202 Accepted`: `{"tracking_id": "...", "status": "PROCESSING"}` when the shipment exists in `shipments` but `sequence = 1` has not yet projected.
- `404 Not Found`: `{"detail": "Shipment not found.", "error_code": "NOT_FOUND"}`.
- `422 Unprocessable Entity`: `{"detail": "...", "error_code": "INVALID_INPUT"}` (`^[A-Z0-9][A-Z0-9_-]{2,63}$`, stripped).
- `503 Service Unavailable`: `{"detail": "Tracking data is temporarily unavailable.", "error_code": "DATABASE_TIMEOUT" | "DATABASE_UNAVAILABLE"}`.

## Observability

Internal-only HTTP endpoints (`GET /health/live`, `GET /health/ready`, `GET /metrics` JSON) and UTC JSON logs propagating `correlation_id`:

- **`outbox-publisher` (`127.0.0.1:9101` inside container)**: `pending_outbox_count`, `oldest_pending_outbox_age_seconds`, `published_total`, `publish_failures_total`, `replayed_missing_total`, `last_publish_success_at`, `last_error_category`.
- **`tracking-worker` (`127.0.0.1:9102` inside container)**: `redis_consumer_pending_entries`, `redis_stream_length`, `projected_total`, `projection_failures_total`, `duplicate_deliveries_total`, `sequence_gaps_detected_total`, `buffered_sequence_gaps_count`, `reclaimed_messages_total`, `ingestion_to_projection_latency_ms` (`count`, `last_ms`, `avg_ms`, `max_ms`), `last_projected_at`, `last_error_category`.

## Local Integration Check (Laptop A)

```bash
docker compose up -d --build --wait
curl -fsS -X POST http://127.0.0.1:8001/api/v1/shipments \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-track-001" \
  -d '{"tracking_id":"CC-DEMO-001","origin_facility":"DEL","destination_facility":"MAA"}'
curl -i http://127.0.0.1:8000/api/v1/tracking/CC-DEMO-001
```

## Known Limitations

- Prometheus scraping server and Grafana dashboards are not deployed yet (metrics are served as live JSON on internal ports `9101`/`9102` and emitted as structured logs).
- `ingested_at` is stored in `tracking_events` / `tracking_projections` and used to measure latency, and omitted from the `GET /api/v1/tracking/{tracking_id}` wire payload per the agreed Phase 3 contract.
- Unbounded Redis stream growth without retention policy could eventually hit `maxmemory 128mb` (`noeviction`) in long-running soak tests; stream trimming must wait until safe cursor-based retention is specified.
- Malformed stream payloads and integrity conflicts remain unacked for manual operator inspection rather than routed to a dead-letter stream yet.
