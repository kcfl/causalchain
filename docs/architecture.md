# CausalChain Architecture

CausalChain is an autonomous, **read-only** incident investigation framework for the IITM FedEx SMART Center Hackathon. Its core invariant is strict separation between observation/investigation and the investigated system — the investigator must never modify production services or data.

## Component Status

| Component | Purpose | Status (Phase 2A) |
|---|---|---|
| **API Foundation (`services/api`)** | FastAPI service with health checks, readiness probing, structured UTC logs, and OpenAPI docs | **Implemented** |
| **PostgreSQL 17 (`postgres`)** | Persistent relational store (future incident/evidence records) | **Running (empty foundation)** |
| **Redis 7.4 (`redis`)** | Low-latency store/broker (future Redis Streams event ingestion) | **Running (empty foundation)** |
| **Live Shipment Platform** | Realistic logistics data pipeline producing shipments and operational state | *Planned (not implemented)* |
| **Independent Observability** | Prometheus metrics, structured logs, and traces outside the investigator | *Planned (not implemented)* |
| **Read-Only Investigation Gateway** | Potential Rust + Axum boundary enforcing strict read-only queries | *Planned (not implemented)* |
| **AI Investigation Engine** | Provider-independent agent gathering evidence, testing hypotheses, preparing human approval packages | *Planned (not implemented)* |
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
