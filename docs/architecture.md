# CausalChain Architecture

CausalChain is an autonomous, **read-only** incident investigation framework for the IITM FedEx SMART Center Hackathon. Its core invariant is strict separation between observation/investigation and the investigated system — the investigator must never modify production services or data.

## Component Status

| Component | Purpose | Status (Phase 3B.2) |
|---|---|---|
| **Investigation API (`services/api`)** | Read-only-boundary FastAPI service with health checks, readiness probing, `GET /api/v1/tracking/{tracking_id}`, structured UTC logs, and OpenAPI docs | **Implemented** |
| **Shipment Scanner (`services/scanner`)** | Authoritative simulated shipment ingestion API with transactional outbox, idempotency, state transitions, and least-privilege DB role | **Implemented** |
| **PostgreSQL 17 (`postgres`)** | Authoritative event store (`shipments`, append-only `shipment_events`, `shipment_outbox`) and tracking projections (`tracking_projections`, `tracking_events`, `tracking_pending_events`) | **Implemented (migrated via `scanner-migrate`)** |
| **Redis 7.4 (`redis`)** | Durable Streams broker (`causalchain:shipments:v1`, AOF `everysec`, `redis_data` volume, `noeviction`) | **Implemented** |
| **Outbox Publisher & Tracking Worker (`services/pipeline`)** | Separate `outbox-publisher` (claims `shipment_outbox`, publishes to Redis Streams, reconciles missing entries) and `tracking-worker` (consumer group `tracking-projector-v1`, idempotent gap-buffered projections) | **Implemented** |
| **Independent Observability** | Prometheus metrics, structured logs, and traces outside the investigator | *Planned (not implemented)* |
| **Read-Only Investigation Gateway** | Potential Rust + Axum boundary enforcing strict read-only queries | *Planned (not implemented)* |
| **AI Investigation Engine** | Read-only single-tool investigator (`services/investigator`, `POST /api/v1/investigations`, zero DB/Redis credentials, calls merged `/evidence` API) | **Implemented (fixture-verified; live model-backed run pending LLM config)** |
| **Dashboard** | Web UI for inspecting investigations, causal graphs, and approval packages | *Planned (not implemented)* |
| **Isolated Fault Simulator** | Separate harness for reproducing controlled failures against the demo platform | *Planned (not implemented)* |

## Current Runtime Topology (Phase 2A)

```mermaid
flowchart LR
    Host["Local Host<br/>127.0.0.1:8000"] --> API["causalchain-api<br/>FastAPI / Uvicorn<br/>(non-root, read-only)"]
    subgraph Net["Isolated Compose Network (internal)"]
        API -- "SELECT 1 (asyncpg)" --> PG[("postgres:17-alpine<br/>named volume")]
        API -- "PING (redis-py async)" --> RD[("redis:7.4-alpine")]
    end
```

Only `127.0.0.1:8000` is published to the host. PostgreSQL and Redis have no host port bindings.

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
