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
