# Architectural Decisions (`DECISIONS.md`)

## ADR-001: Containerized FastAPI Foundation on Isolated Compose Network
- **Context**: Phase 2A requires a clean, reproducible backend foundation on a 16 GB Windows laptop using WSL2 Docker Desktop.
- **Decision**: Run `api` (Python 3.12 + FastAPI + Uvicorn), `postgres:17-alpine`, and `redis:7.4-alpine` on an isolated Compose bridge network, publishing only `127.0.0.1:8000` for `api`.
- **Rationale**: Prevents accidental external exposure and avoids host-level version conflicts while keeping memory budgets explicit (`512m` API, `512m` Postgres, `192m` Redis).
- **Trade-off**: Host-side tools cannot reach Postgres/Redis directly without running inside Compose or an explicit temporary debug command.

## ADR-002: `uv` + Committed `uv.lock` for Dependency Reproducibility
- **Context**: Python dependencies must install consistently in local dev, Docker builds, and GitHub Actions CI.
- **Decision**: Manage dependencies with `services/api/pyproject.toml` and commit `services/api/uv.lock`; Docker uses `uv sync --frozen --no-dev`.
- **Rationale**: Fast deterministic installs and verified resolution for Python 3.12.
- **Trade-off**: Requires `uv` (or the pinned `ghcr.io/astral-sh/uv` image stage) when updating dependencies.

## ADR-003: Non-Blocking Lifespan and Lazy Recovery for Dependencies
- **Context**: A failing database or Redis instance must not crash process startup, hang requests, or prevent recovery when the dependency returns.
- **Decision**: Use FastAPI `lifespan` with opportunistic warm-up, `min_size=0` for `asyncpg.Pool`, lazy pool initialization behind an `asyncio.Lock`, concurrent `asyncio.gather` checks, and bounded `asyncio.wait_for` timeouts.
- **Rationale**: `/health/live` stays independent (`200`), `/health/ready` fails cleanly (`503`) with sanitized error codes (`not_configured`, `timeout`, `unavailable`), and recovery requires no API restart.
- **Trade-off**: Cold-start reconnection after a Postgres outage adds one pool creation round-trip within the configured timeout.

## ADR-004: Explicit Empty Defaults for DSNs in Python Config
- **Context**: This is a public repository; hard-coded credentials should stay out of application source code.
- **Decision**: `Settings.postgres_dsn` and `Settings.redis_url` default to `""`. Local-only development credentials are supplied via Compose environment substitution (`${VAR:-default}`) and documented in `.env.example`.
- **Rationale**: Clean checkouts run `docker compose up --build` immediately without manual edits, while Python source contains no credentials.
- **Trade-off**: Starting `uvicorn` outside Compose without setting env vars reports `not_configured` on `/health/ready` instead of auto-connecting.

## ADR-005: Non-Root, Read-Only API Container
- **Context**: Follow defensive security defaults from day one.
- **Decision**: Run `uvicorn` as UID `10001` (`appuser`) with `read_only: true`, `/tmp` tmpfs, and `no-new-privileges:true`. No Docker socket mounts or GPU requirements.
- **Rationale**: Minimizes blast radius and ensures the API stays stateless on disk.
- **Trade-off**: Future features needing temporary scratch files must write to `/tmp`.

## ADR-006: Redis `noeviction` Policy and Disabled Persistence Limitations
- **Context**: Phase 2A configured `allkeys-lru` with `--save ""` and `--appendonly no` to stay lightweight. Future phases plan to use Redis Streams for shipment event transport.
- **Decision**: Switch `--maxmemory-policy` to `noeviction` while keeping `maxmemory 128mb` and persistence disabled for the foundation phase. **Architect decision (Phase 2B.2)**: PostgreSQL is the authoritative event store; Redis Streams will serve as the transport layer with replay and idempotency added in a later phase.
- **Rationale**: Under `allkeys-lru`, memory pressure silently evicts arbitrary keys — including unconsumed queue entries and consumer-group metadata. With `noeviction`, writes (`XADD`, `SET`) fail loudly with Redis `OOM` instead of silently dropping events, while reads, `ACK`s, and `PING` continue so consumers can drain backlogs.
- **Trade-off / Limitation**: Because persistence remains disabled (`--save ""`, `--appendonly no`), **all in-memory Redis data is lost on container restart**. Future queue phases must implement PostgreSQL-backed replay/idempotency (and/or enable AOF if required) and handle `OOM` write errors with backpressure.

## ADR-007: Discrete PostgreSQL Credentials, `SecretStr`, and Validation Error Redaction
- **Context**: Interpolating `POSTGRES_PASSWORD` into a URL inside `compose.yaml` breaks when passwords contain reserved URL characters (`@`, `:`, `/`, `#`, `%`). In addition, `db_pool_min_size > db_pool_max_size` was not validated, and Pydantic v2 `ValidationError` embeds raw `input_value` (including partial DSNs) in formatted errors.
- **Decision**: Pass discrete `CAUSALCHAIN_POSTGRES_{HOST,PORT,DB,USER,PASSWORD}` parameters directly to `asyncpg.create_pool`, wrap sensitive settings in Pydantic `SecretStr`, enforce `db_pool_min_size <= db_pool_max_size` with a model validator, set `hide_input_in_errors=True` in `SettingsConfigDict`, and wrap startup `Settings()` loading in `_load_settings()` using `exc.errors(include_input=False)` and `raise ... from None`.
- **Rationale**: Eliminates URL-encoding bugs and prevents credential leakage in `repr()`, formatted `ValidationError` strings, startup exceptions, and structured logs.
- **Trade-off**: Direct `CAUSALCHAIN_POSTGRES_DSN` overrides must still be validly percent-encoded by the caller, and callers inspecting `ValidationError.errors()` directly must pass `include_input=False` (Pydantic v2 still includes `input` by default on `.errors()` even with `hide_input_in_errors=True`).

## ADR-008: Separate Scanner Service, Transactional Outbox, and Least-Privilege DB Roles
- **Context**: Phase 3B.1 introduces real shipment event ingestion backed by PostgreSQL while preserving the read-only invariant of the investigation API (`services/api`).
- **Decision**: Add `services/scanner/` as a separate FastAPI service (`127.0.0.1:8001`), run versioned idempotent SQL migrations via a one-shot `scanner-migrate` container using admin credentials, and atomically provision distinct least-privilege roles tracked in migrator-owned `managed_db_roles (purpose, role_name, role_oid)` (revoked from `PUBLIC` and all runtime roles). Reruns require matching `(purpose, role_name, pg_roles.oid)` plus privilege/ownership checks before altering passwords or grants, and existing unrecorded logins are never adopted silently:
  - `scanner_app`: `SELECT, INSERT` only on `shipments`, `shipment_events`, and `shipment_outbox` (`UPDATE`, `DELETE`, `TRUNCATE`, DDL, `schema_migrations`, and `managed_db_roles` revoked).
  - `api_readonly` (used by `services/api`): `SELECT` only on `shipments`, `shipment_events`, `shipment_outbox`, `tracking_projections`, and `tracking_events` (`INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, DDL, `tracking_pending_events`, `schema_migrations`, and `managed_db_roles` revoked).
  - `publisher_app` (used by `outbox-publisher`): `SELECT` on `shipments`, `shipment_events`, `shipment_outbox`, `tracking_events`, `tracking_pending_events`, and column-level `UPDATE` on `shipment_outbox` state/claim/error columns.
  - `worker_app` (used by `tracking-worker`): `SELECT` on `shipments`, `SELECT, INSERT, UPDATE` on `tracking_projections`, `SELECT, INSERT` on append-only `tracking_events`, and `SELECT, INSERT, DELETE` on `tracking_pending_events`.
  Write shipment/event rows and `PENDING` `shipment_outbox` rows inside a single transaction, serialized per shipment with `pg_advisory_xact_lock(hashtextextended($1, 0))`.
- **Rationale**: Keeps write and superuser permissions strictly out of the investigation API, makes migration re-execution safe on existing databases without recreating volumes or mutating unrelated roles, guarantees zero lost outbox events, and prevents Redis outages from blocking ingestion.
- **Trade-off**: Adds Compose services and one one-shot migration step; `api` waits for `scanner-migrate` on startup so `api_readonly` exists on fresh databases.

## ADR-009: Redis AOF Persistence, Authoritative PG Reconciliation, and Sequence-Gap Buffering
- **Context**: Phase 3B.2 moves Redis Streams (`causalchain:shipments:v1`) into active event transport. Disabled persistence in Phase 2B.1 would lose published-but-unprocessed entries on Redis restart/recreation, and out-of-order deliveries must never skip missing sequences or regress tracking state.
- **Decision**: Enable `--appendonly yes --appendfsync everysec` with named volume `redis_data` while preserving `--maxmemory 128mb --maxmemory-policy noeviction` and no premature `MAXLEN`/`XTRIM`. Pair this with periodic PostgreSQL-backed reconciliation inside `outbox-publisher` (re-enqueuing `PUBLISHED` rows absent from Redis and unprojected in PostgreSQL) and durable gap buffering inside `tracking_pending_events` (draining strictly contiguous sequences atomically into `tracking_events` + `tracking_projections` before `XACK`).
- **Rationale**: AOF prevents routine loss across container restarts, while PostgreSQL reconciliation handles catastrophic Redis volume loss (including the <1s `everysec` window). Buffering gaps guarantees the read-only tracking API never skips a missing event or regresses state.
- **Trade-off**: Adds modest disk I/O for AOF and a periodic read-only reconciliation query; without retention trimming, long-running soak workloads will eventually require cursor-based stream retention.
