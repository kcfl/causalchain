# CausalChain Architecture

CausalChain is an autonomous, **read-only** incident investigation framework for the IITM FedEx SMART Center Hackathon. Its core invariant is strict separation between observation/investigation and the investigated system — the investigator must never modify production services or data.

## Component Status

| Component | Purpose | Status |
|---|---|---|
| **Investigation API (`services/api`)** | Strictly read-only FastAPI service (`api_readonly` DB role) with health checks, readiness probing, `GET /api/v1/tracking/{tracking_id}`, `GET /api/v1/tracking/{tracking_id}/evidence`, structured UTC logs, and OpenAPI docs | **Implemented** |
| **Shipment Scanner (`services/scanner`)** | Authoritative simulated shipment ingestion API with transactional outbox, idempotency, state transitions, and least-privilege DB role | **Implemented** |
| **PostgreSQL 17 (`postgres`)** | Authoritative event store (`shipments`, append-only `shipment_events`, `shipment_outbox`) and tracking projections (`tracking_projections`, `tracking_events`, `tracking_pending_events`) | **Implemented (migrated via `scanner-migrate`)** |
| **Redis 7.4 (`redis`)** | Durable Streams broker (`causalchain:shipments:v1`, AOF `everysec`, `redis_data` volume, `noeviction`) | **Implemented** |
| **Outbox Publisher & Tracking Worker (`services/pipeline`)** | Separate `outbox-publisher` (claims `shipment_outbox`, publishes to Redis Streams, reconciles missing entries) and `tracking-worker` (consumer group `tracking-projector-v1`, idempotent gap-buffered projections) | **Implemented** |
| **AI Investigation Engine (`services/investigator`)** | Read-only single-tool investigator (`POST /api/v1/investigations`, zero DB/Redis credentials, calls merged `/evidence` API; see [`docs/investigation-report.md`](./investigation-report.md) and [`docs/submission/traces.md`](./submission/traces.md)) | **Implemented (live reports retained in `docs/submission/`)** |
| **Web Dashboard (`apps/web`)** | React/Vite app with landing page (`/`), customer tracking (`/track`), and operator console (`/console`) with evidence view, investigation runner, and local Markdown review-package export (see [`docs/review-package-mapping.md`](./review-package-mapping.md)) | **Implemented** |
| **Independent Observability** | Prometheus metrics, structured logs, and traces outside the investigator | *Planned (not implemented)* |
| **Read-Only Investigation Gateway** | Potential Rust + Axum boundary enforcing strict read-only queries | *Planned (not implemented)* |
| **Isolated Fault Simulator** | Separate harness for reproducing controlled failures against the demo platform | *Planned (not implemented)* |

## Current Runtime Topology

See the Mermaid topology diagram in [`README.md`](../README.md#architecture) for all running services (`api`, `scanner`, `outbox-publisher`, `tracking-worker`, `investigator`, `postgres`, `redis`, and `apps/web`). Only `127.0.0.1:8000` (`api`), `127.0.0.1:8001` (`scanner`), and `127.0.0.1:8002` (`investigator`) are published to the host; PostgreSQL, Redis, `outbox-publisher`, and `tracking-worker` remain internal to the Compose network.

## Target Separation of Concerns (Planned)

```mermaid
flowchart TB
    Sim["Isolated Fault Simulator"] -. "controlled faults" .-> Platform["Live Shipment Platform"]
    Platform --> Obs["Independent Observability<br/>(Prometheus / Logs)"]
    Platform --> Store[("Platform Data Stores")]
    GW["Read-Only Investigation Gateway<br/>(Rust + Axum, planned)"] --> Obs
    GW --> Store
    Engine["AI Investigation Engine<br/>(no DB creds, no write tools)"] --> GW
    Engine --> API["CausalChain API (FastAPI)<br/>Postgres + Redis"]
    UI["Dashboard"] --> API
```

- The AI engine never receives database credentials or write/remediation tools.
- Every diagnostic claim must cite real observed telemetry.
- Remediation requires explicit human approval outside the automated loop.
