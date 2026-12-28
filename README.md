# CausalChain

CausalChain is an autonomous, **read-only** incident investigation framework built for the IITM FedEx SMART Center Hackathon. Its goal is to investigate failures in a live logistics data platform using real telemetry, keep unproven hypotheses clearly separated from observed facts, and prepare evidence-backed human review packages without ever modifying investigated systems.

## Current Status

### Implemented
- **Investigation API (`services/api`, `127.0.0.1:8000`)**: Strictly read-only FastAPI service (`api_readonly` DB role) with health/readiness/status endpoints, sanitized config startup errors, `GET /api/v1/tracking/{tracking_id}`, and `GET /api/v1/tracking/{tracking_id}/evidence` (consistent `REPEATABLE READ` PostgreSQL snapshot + group-wide Redis Streams metrics; see [`docs/tracking-evidence.md`](./docs/tracking-evidence.md)).
- **Shipment scanner (`services/scanner`, `127.0.0.1:8001`)**: Simulated shipment ingestion service backed by PostgreSQL 17 with versioned idempotent SQL migrations (`0001` + `0002`, `scanner-migrate`), least-privilege DB roles (`scanner_app`, `api_readonly`, `publisher_app`, `worker_app`), append-only `shipment_events`, and transactional `shipment_outbox` (see [`docs/shipment-ingestion.md`](./docs/shipment-ingestion.md)).
- **Asynchronous tracking pipeline (`services/pipeline`)**: Separate non-root `outbox-publisher` (internal `:9101`) and `tracking-worker` (internal `:9102`) services using Redis Streams (`causalchain:shipments:v1`, consumer group `tracking-projector-v1`), AOF persistence (`redis_data`), `noeviction`, PG-backed replay reconciliation, idempotent atomic projections, and sequence-gap buffering (see [`docs/tracking-pipeline.md`](./docs/tracking-pipeline.md)).
- **Read-only investigator (`services/investigator`, `127.0.0.1:8002`)**: Separate non-root, read-only container with **zero** PostgreSQL/Redis credentials, Docker socket access, or remediation tools. Exposes `POST /api/v1/investigations`, `GET /health/live`, `GET /health/ready`, and CLI `python -m app.cli`. Gives the configured model a single read-only tool (`get_tracking_evidence` calling `GET /api/v1/tracking/{tracking_id}/evidence`), supports ordered provider failover (primary default `gemini`, optional fallback `nvidia_nemotron`), enforces one `60s` total monotonic deadline (`20s` primary attempt cap when fallback is configured), validates qualified `ev-N:<dotted.path>` citations, logs sanitized schema validation errors, and derives operator-facing sequence comparisons deterministically from collected evidence (see [`docs/investigation-report.md`](./docs/investigation-report.md) and [`docs/review-package-mapping.md`](./docs/review-package-mapping.md)).
- **Web dashboard (`apps/web`)**: React/Vite app with landing page (`/`), customer tracking view (`/track`), and read-only operator console (`/console`) covering system readiness, per-shipment pipeline evidence, investigation report execution with citation navigation, and a local **Review package** panel with Markdown export (zero extra model calls).

### Current Investigator Scope & Limitations
- Uses **one** read-only tool (`get_tracking_evidence`); direct `tracking-worker` liveness, container state, and logs are **not** collected by the investigator today.
- Because direct worker liveness is absent, a published scan with a trailing projection establishes only where progress was last observed — "the worker stopped" remains an unproven hypothesis until additional evidence is checked.
- `investigator` `/health/ready` checks only **provider configuration presence** and **evidence-API reachability** (`/health/live` on `api`). It does **not** invoke the LLM; running `POST /api/v1/investigations` is what exercises the configured provider.
- Reports prepare one read-only `next_check` for a human operator; there is no automatic remediation or in-app approval execution.

### Planned (Not Implemented)
- Direct worker-liveness / Prometheus observability evidence tools
- Continuous traffic generator
- Read-only investigation gateway (potential Rust + Axum)
- Multi-tool hypothesis challenger and persisted human approval workflow
- Isolated fault simulator

## Architecture

```mermaid
flowchart LR
    Web["apps/web<br/>/, /track, /console"] --> API["api<br/>127.0.0.1:8000<br/>(read-only)"]
    Web --> INV["investigator<br/>127.0.0.1:8002<br/>(no DB/Redis creds)"]
    INV -- "GET /api/v1/tracking/{id}/evidence" --> API
    INV -. "OpenAI-compatible HTTPS<br/>(optional provider)" .-> LLM["LLM Provider<br/>Gemini / Nemotron"]
    Client["Scanner Client<br/>127.0.0.1:8001"] --> SCAN["scanner<br/>(ingestion + outbox)"]
    subgraph Internal["Isolated Compose Network"]
        SCAN --> PG[("postgres:17-alpine")]
        API -- "api_readonly" --> PG
        API -- "XINFO GROUPS" --> RD[("redis:7.4-alpine<br/>AOF + noeviction")]
        PUB["outbox-publisher (:9101)"] --> PG
        PUB --> RD
        WRK["tracking-worker (:9102)"] --> RD
        WRK --> PG
    end
```

See [`docs/architecture.md`](./docs/architecture.md) for the full target architecture and [`DECISIONS.md`](./DECISIONS.md) for design trade-offs.

## Prerequisites

- Docker Desktop with Compose v2+ and WSL2 backend (Linux containers)
- Node.js 24+ and npm (only required if running the optional `apps/web` dashboard locally)
- No AI API keys, GPU, or manual `.env` file required to start the backend stack (`investigator` starts healthy on `/health/live` and reports `503` on `/health/ready` / `POST /api/v1/investigations` / `POST /api/v2/investigations` until an LLM provider is configured)
- To run model-backed investigations, supply `INVESTIGATOR_LLM_BASE_URL`, `INVESTIGATOR_LLM_MODEL`, and `INVESTIGATOR_LLM_API_KEY` (and optional `INVESTIGATOR_FALLBACK_LLM_*`, `INVESTIGATOR_LLM_DISABLE_THINKING`, `INVESTIGATOR_LLM_JSON_MODE`, `INVESTIGATOR_LLM_MAX_TOKENS`) via process environment or an ignored local `.env` — never commit keys to Git (re-run `docker compose up -d --force-recreate investigator` after changing env vars)

## Quick Start

```bash
docker compose up --build
```

Detached startup with readiness wait:

```bash
docker compose up -d --build --wait
```

Only `127.0.0.1:8000` (`api`), `127.0.0.1:8001` (`scanner`), and `127.0.0.1:8002` (`investigator`) are published. PostgreSQL, Redis, `outbox-publisher`, and `tracking-worker` remain internal to the Compose network.

To run the web dashboard locally against the running stack (serves `http://127.0.0.1:5173` and proxies `/api/v1/investigations` to `:8002` and `/api` + `/health` to `:8000`):

```bash
cd apps/web
npm ci
npm run dev
```

Open `http://127.0.0.1:5173/console` for readiness, per-shipment pipeline evidence, investigation execution, and Markdown review-package export.

## Submission Evidence

- **System design & safety architecture (3-page PDF):** [`docs/submission/design.pdf`](./docs/submission/design.pdf) (topology, end-to-end flow, single-tool validation, safety boundaries, audited live evidence, limitations, and roadmap)

Retained, sanitized live model-backed reports and operator-console Markdown exports from isolated demo shipments (`nvidia_nemotron` / `nvidia/nemotron-3.5-lightning-30b-a3b`):

| Case | Outcome / Stage | Tracking ID | Report & Export |
| --- | --- | --- | --- |
| **Lagging** | `published_projection_trailing` / `outbox_published` (`seq 2` vs `seq 1`) | `CC-PR10-LIVE-01` | [`lagging.json`](./docs/submission/lagging.json) · [`lagging.md`](./docs/submission/lagging.md) |
| **Recovered** | `caught_up` / `projected` (`seq 2` vs `seq 2`, `lag=0`) | `CC-PR10-CAUGHT-02` | [`recovered.json`](./docs/submission/recovered.json) · [`recovered.md`](./docs/submission/recovered.md) |
| **Unknown ID** | `insufficient_evidence` / `unknown` (HTTP `404` `NOT_FOUND`) | `CC-PR12-UNKNOWN-01` | [`unknown.json`](./docs/submission/unknown.json) · [`unknown.md`](./docs/submission/unknown.md) |

- **Investigation traces:** [`docs/submission/traces.md`](./docs/submission/traces.md) (tool calls, field citations, decisions, run history including earlier failed attempts before retry / PR #12)
- **Model & tool usage declaration:** [`docs/submission/usage.md`](./docs/submission/usage.md) — **3 accepted provider attempts** and **4 read-only evidence lookups** (`2 + 1 + 1`) across the three retained successful reports (**excluding earlier failed requests**). **Prompt, completion, and total token counts are unrecorded**; billed usage, total model turns, costs, provider snapshot revisions, and development-assistant token totals are also unrecorded.

## Level 2 Backend Extension (`feat/level2-investigator`)

Backward-compatible Level 2 additions (`schema_version: "2"` — Level 1 endpoints and `docs/submission/` evidence remain unchanged):

- **Contract & fixtures:** [`docs/level2-investigation-contract.md`](./docs/level2-investigation-contract.md) and 4 validated illustrative fixtures in `docs/level2-examples/` (schema fixtures, not live provider outputs).
- **Updated design overview (PDF):** [`docs/level2-design.pdf`](./docs/level2-design.pdf)
- **Verification status & live infrastructure evidence:** [`docs/level2-status.md`](./docs/level2-status.md)
- **New read-only endpoints:** `GET /api/v1/pipeline/health` on `api` (`:8000`, `api_readonly` PG + Redis `XINFO GROUPS`/`CONSUMERS` + bounded internal probes of `outbox-publisher:9101` and `tracking-worker:9102`) and `POST /api/v2/investigations` on `investigator` (`:8002`, CLI `--schema-version 2`, deterministic pre-collection + single `tools=[]` synthesis call with `valid_field_paths` context and at most 1 bounded repair retry, `execution_allowed: false`, untrusted-data isolation, honest nullable token accounting).
- **Submission templates & audit tool:** [`docs/level2-submission/`](./docs/level2-submission/) (`README.md`, `prompts-and-config.md`, `demo-script.md`, `live-demo-runbook.md`, `traces.md`, `usage.md`) and `scripts/audit_level2_evidence.py`.
- **Current limitation:** Live model-backed Level 2 runs require locally configured `INVESTIGATOR_LLM_*` credentials; live token totals remain pending Laptop A verification on `9141e7c`.

## Key Endpoints

| Service | Method | Path | Description |
|---|---|---|---|
| `api` (`:8000`) | `GET` | `/health/live` | Process liveness (`200`), independent of databases |
| `api` (`:8000`) | `GET` | `/health/ready` | Bounded Postgres (`SELECT 1`) + Redis (`PING`) checks (`200` or `503`) |
| `api` (`:8000`) | `GET` | `/api/v1/system/status` | Service name, version, UTC timestamp, uptime, readiness, and latencies |
| `api` (`:8000`) | `GET` | `/api/v1/tracking/{tracking_id}` | Projected tracking history (`200`, `202 PROCESSING`, `404`, `422`, `503`) |
| `api` (`:8000`) | `GET` | `/api/v1/tracking/{tracking_id}/evidence` | Read-only snapshot across ingestion, outbox, projection, and group-wide Redis |
| `api` (`:8000`) | `GET` | `/api/v1/pipeline/health` | Read-only outbox/projection/Redis summary + internal worker & publisher probes (Level 2) |
| `scanner` (`:8001`) | `POST` | `/api/v1/shipments` | Create shipment + initial event + transactional outbox row |
| `scanner` (`:8001`) | `POST` | `/api/v1/shipments/{tracking_id}/events` | Append valid shipment event + transactional outbox row |
| `investigator` (`:8002`) | `GET` | `/health/live` | Investigator process liveness (`200`) |
| `investigator` (`:8002`) | `GET` | `/health/ready` | Checks LLM config presence and `api` reachability only (does **not** call the model) |
| `investigator` (`:8002`) | `POST` | `/api/v1/investigations` | Run one read-only Level 1 `STALE_TRACKING` investigation (`200`, `422`, `502`, `503`, `504`) |
| `investigator` (`:8002`) | `POST` | `/api/v2/investigations` | Run one read-only Level 2 investigation (`200`, `422`, `502`, `503`, `504`) |

Interactive OpenAPI documentation is available at `/docs` on each HTTP service.

## Testing & Quality Checks

Python services (`services/api`, `services/scanner`, `services/pipeline`, `services/investigator`) with `uv`:

```bash
uv run --directory services/investigator --frozen ruff check .
uv run --directory services/investigator --frozen ruff format --check .
uv run --directory services/investigator --frozen pytest -m "not integration"
```

Run the same commands against `services/api`, `services/scanner`, and `services/pipeline` (and `-m integration` against an isolated running Compose stack). For `apps/web/`:

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e
```

## Troubleshooting

- **Ports `8000`/`8001`/`8002` already in use**: stop the conflicting process or override `API_PORT`, `SCANNER_PORT`, or `INVESTIGATOR_PORT`.
- **Daemon unreachable**: ensure Docker Desktop is running and switched to Linux containers.
- **`api /health/ready` returns `503`**: check `docker compose ps` and `docker compose logs api`; `/health/live` stays `200` by design when dependencies are down.
- **`investigator /health/ready` returns `503`**: confirm `INVESTIGATOR_LLM_BASE_URL` and `INVESTIGATOR_LLM_MODEL` are set and `api` is reachable; note that invalid API keys or provider outages only surface on `POST /api/v1/investigations`.
- **`investigator` returns `502 INVALID_MODEL_OUTPUT` or `504 INVESTIGATION_TIMEOUT`**: inspect the sanitized `error_code` / `detail` reason (no raw model text or credentials are exposed).

## Shutdown

Stop containers while preserving PostgreSQL and Redis volumes:

```bash
docker compose down
```
