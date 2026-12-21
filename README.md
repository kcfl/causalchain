# CausalChain

CausalChain is an autonomous, **read-only** incident investigation framework built for the IITM FedEx SMART Center Hackathon. Its goal is to investigate failures in a live logistics data platform using real telemetry, test competing hypotheses, and produce evidence-backed human approval packages without ever modifying investigated systems.

## Current Status (Phase 3B.2)

### Implemented
- Investigation API (`services/api`, `127.0.0.1:8000`) with strict health/readiness/status endpoints, clean startup config redaction, and read-only `GET /api/v1/tracking/{tracking_id}` reading projected tracking history.
- Shipment scanner ingestion service (`services/scanner`, `127.0.0.1:8001`) backed by PostgreSQL 17 with versioned idempotent SQL migrations (`0001` + `0002`, `scanner-migrate`), least-privilege DB roles (`scanner_app`, `api_readonly`, `publisher_app`, `worker_app`), append-only `shipment_events`, and transactional `shipment_outbox`.
- Asynchronous tracking pipeline (`services/pipeline`): separate non-root `outbox-publisher` (internal `:9101`) and `tracking-worker` (internal `:9102`) containers using Redis Streams (`causalchain:shipments:v1`, consumer group `tracking-projector-v1`), AOF persistence (`redis_data`), PG-backed replay reconciliation, idempotent atomic projection updates, and sequence-gap buffering.
- Non-root, read-only Docker containers orchestrated with `postgres:17-alpine` and `redis:7.4-alpine` (`noeviction`, AOF) on an isolated Compose network.
- See [`docs/shipment-ingestion.md`](./docs/shipment-ingestion.md) and [`docs/tracking-pipeline.md`](./docs/tracking-pipeline.md) for schemas, stream contracts, recovery behavior, and API examples.

### Planned (Not Implemented)
- Continuous traffic generator
- Independent Prometheus observability stack
- Read-only investigation gateway (potential Rust + Axum)
- Provider-independent AI investigation engine & hypothesis challenger
- Dashboard UI and human approval workflow
- Isolated fault simulator

> The AI investigator is **not** implemented yet. This repository currently provides the executable backend and infrastructure foundation only.

## Architecture

```mermaid
flowchart LR
    Client["Host / Browser<br/>127.0.0.1:8000"] --> API["api<br/>FastAPI + Uvicorn"]
    subgraph Internal["Isolated Compose Network"]
        API --> PG[("postgres:17-alpine")]
        API --> RD[("redis:7.4-alpine")]
    end
```

See [`docs/architecture.md`](./docs/architecture.md) for the full target architecture and [`DECISIONS.md`](./DECISIONS.md) for design trade-offs.

## Prerequisites

- Docker Desktop with Compose v2+ and WSL2 backend (Linux containers)
- No AI API keys, GPU, or manual `.env` file required for local startup

## Quick Start

```bash
docker compose up --build
```

Detached startup with readiness wait:

```bash
docker compose up -d --build --wait
```

Only `127.0.0.1:8000` is published. PostgreSQL and Redis remain internal to the Compose network.

## Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/health/live` | Process liveness (`200`), independent of databases |
| `GET` | `/health/ready` | Bounded Postgres (`SELECT 1`) + Redis (`PING`) checks (`200` or `503`) |
| `GET` | `/api/v1/system/status` | Service name, version, UTC timestamp, uptime, readiness, and latencies |
| `GET` | `/docs` | Interactive OpenAPI (Swagger UI) documentation |

## Testing & Quality Checks

From `services/api/` (with `uv` installed):

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest -m "not integration"   # unit tests (mocked dependencies)
uv run pytest -m integration         # live integration tests (requires running stack)
```

## Troubleshooting

- **Port `8000` already in use**: stop the conflicting process or verify no stale stack is running with `docker compose ps`.
- **Daemon unreachable**: ensure Docker Desktop is running and switched to Linux containers.
- **`/health/ready` returns `503`**: check `docker compose ps` and `docker compose logs api`; `/health/live` stays `200` by design when dependencies are down.
- **Dependency lock drift in build**: regenerate `services/api/uv.lock` with `uv lock` inside `services/api/`.

## Shutdown

Stop containers while preserving the PostgreSQL volume:

```bash
docker compose down
```
