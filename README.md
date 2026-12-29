# CausalChain

## Run the redesigned dashboard shown in the live demo

Use Docker Compose and Node.js 24 or later. Follow the [provider setup](#prerequisites) for AI investigations. The tracking and scanner workflows can run without a provider.

From the repository root, run

```sh
docker compose up -d --build --wait
npm --prefix apps/experience ci
npm --prefix apps/experience run dev
```

Open [the home page](http://127.0.0.1:5180/) and then [Live Console](http://127.0.0.1:5180/console). Choose **Add shipment**, select the origin and destination, and submit. Record the pickup in the shipment list. Open [Track shipment](http://127.0.0.1:5180/track) and look up the same ID. On a fresh database, the list starts empty.

The dashboard reads recent shipments and pipeline totals from the API. Operator scan buttons submit real events through a local scanner proxy. Use disposable test data on a trusted machine. The landing page labels its illustrations separately. The investigator remains read-only and approval decisions stay in the browser. Keep `apps/web` in place because the two clients share the investigation and export code. The original client remains available on port 5173.

CausalChain is an autonomous, **read-only** incident investigation framework built for the IITM FedEx SMART Center Hackathon 2027. It investigates failures in a live logistics data platform using real telemetry, separates observed failure boundaries from unproven hypotheses, recommends conditional domain-aligned remediation only when supported, and prepares human approval packages (`execution_allowed: false`) without ever modifying investigated systems.

## For Judges — Start Here

The [recorded redesign walkthrough](./docs/live-demo/README.md) follows `CC-DEL-57063` from Delhi to Chennai. It includes the exported packages, observed scan counts, review decisions, and model usage for that recording. The six previously audited Level 2 examples below are a separate set.

1. **Follow one shipment.** In the [worker incident](./docs/level2-submission/worker_probe_failure.md), the outbox published scan 2 while tracking still showed scan 1. The worker probe timed out, leaving the cause of the timeout unconfirmed.
2. **Inspect the decision.** Compare the [approved package](./docs/level2-submission/worker_probe_failure.json) with a [separate recovered case](./docs/level2-submission/recovered_run1.md), where approval was disabled. Decisions stay in the browser. Only a human operator can apply a fix.
3. **Check the evidence.** Review the [three-page design](./docs/level2-design.pdf), [six live runs and exports](./docs/level2-submission/README.md), [investigation traces](./docs/level2-submission/traces.md) and [usage declaration](./docs/level2-submission/usage.md).
4. **Reproduce the results.** [Audit the saved packages](#audit-the-level-2-packages) with `uv` and no API key, or [run the isolated demo](./docs/level2-submission/live-demo-runbook.md). Generating new AI reports requires a configured provider.

## Level 2 Submission Quick Links & Audited Evidence

All six retained live Level 2 investigations ran on frozen backend runtime **`c766cea`** (PR #15) paired with frontend **`52828fd`** (PR #14) using `nvidia_nemotron` / `nvidia/nemotron-3.5-lightning-30b-a3b`, and pass [`scripts/audit_level2_evidence.py`](./scripts/audit_level2_evidence.py) with **`6/6 ok: true`** (zero errors, zero warnings, zero notes).

- **3-page Level 2 design & safety PDF:** [`docs/level2-design.pdf`](./docs/level2-design.pdf)
- **Quick start** — [Redesigned dashboard on port 5180](#run-the-redesigned-dashboard-shown-in-the-live-demo) · [Original dashboard on port 5173](#web-console--vite-proxy)
- **Investigation traces (incl. pre-`c766cea` failure history):** [`docs/level2-submission/traces.md`](./docs/level2-submission/traces.md)
- **Model, tool & token usage declaration:** [`docs/level2-submission/usage.md`](./docs/level2-submission/usage.md) — **`30,951` prompt + `3,851` completion = `34,802` total tokens**, **`8` model calls** (`6` accepted + `2` Turn-1 `validation_check_domain_mismatch` repairs on `B1`/`B2`), **`11` read-only tool calls** (`tokens_reported: true` on 6/6; billed costs, snapshot revisions, and development-assistant tokens unrecorded).
- **Sanitized container log & submission index:** [`investigator_logs_c766cea.txt`](./docs/level2-submission/investigator_logs_c766cea.txt) · [`docs/level2-submission/README.md`](./docs/level2-submission/README.md) · [`docs/level2-status.md`](./docs/level2-status.md)

| Run | Scenario | Tracking ID | Outcome (`schema_version: "2"`) | Attempts / Tokens | Decision (`local_only`) | Approval Package & Export |
| --- | --- | --- | --- | --- | --- | --- |
| **A** | Worker probe failure (`outbox=PUBLISHED`) | `CC-L2A-52603` | `incident` / `worker_runtime` / `high` (`observed_probe_failure`, `medium`) | `1` / `5,079` | `approved` | [`worker_probe_failure.json`](./docs/level2-submission/worker_probe_failure.json) · [`.md`](./docs/level2-submission/worker_probe_failure.md) |
| **B1** | Publisher backlog (`outbox=PENDING`) | `CC-L2B-85672` | `incident` / `outbox_publication` / `low` (`observed_probe_failure`, `low`) | `2` *(1 repair)* / `10,592` | `revision_requested` | [`publisher_backlog_run1.json`](./docs/level2-submission/publisher_backlog_run1.json) · [`.md`](./docs/level2-submission/publisher_backlog_run1.md) |
| **B2** | Publisher backlog repeat (`outbox=PENDING`) | `CC-L2B-85672` | `incident` / `outbox_publication` / `high` (`observed_probe_failure`, `medium`) | `2` *(1 repair)* / `10,604` | `rejected` | [`publisher_backlog_run2.json`](./docs/level2-submission/publisher_backlog_run2.json) · [`.md`](./docs/level2-submission/publisher_backlog_run2.md) |
| **C1** | Recovered (`caught_up`, `seq 2/2`) | `CC-L2A-48345` | `false_alarm` / `none` / `none` (`no_pipeline_lag_observed`) | `1` / `3,423` | `pending` (withheld) | [`recovered_run1.json`](./docs/level2-submission/recovered_run1.json) · [`.md`](./docs/level2-submission/recovered_run1.md) |
| **C2** | Recovered repeat (`caught_up`, `seq 2/2`) | `CC-L2A-48345` | `false_alarm` / `none` / `none` (`no_pipeline_lag_observed`) | `1` / `3,387` | `pending` (withheld) | [`recovered_run2.json`](./docs/level2-submission/recovered_run2.json) · [`.md`](./docs/level2-submission/recovered_run2.md) |
| **D** | Unknown tracking ID (`404 not_found`) | `CC-L2D-MISS-5572` | `inconclusive` / `unknown` / `none` (`inconclusive`) | `1` / `1,717` | `pending` (withheld) | [`insufficient_evidence.json`](./docs/level2-submission/insufficient_evidence.json) · [`.md`](./docs/level2-submission/insufficient_evidence.md) |

Companion Level 2 references: [`docs/level2-investigation-contract.md`](./docs/level2-investigation-contract.md) · [`docs/level2-examples/`](./docs/level2-examples/) *(illustrative schema fixtures, not live outputs)* · [`prompts-and-config.md`](./docs/level2-submission/prompts-and-config.md) · [`live-demo-runbook.md`](./docs/level2-submission/live-demo-runbook.md) · [`demo-script.md`](./docs/level2-submission/demo-script.md).

## Quick Start

### Prerequisites

- Docker Desktop with Compose v2+ and WSL2 backend (Linux containers)
- Node.js 24+ and npm for either web client
- No AI API keys, GPU, or manual `.env` file required to start the backend stack (`investigator` starts healthy on `/health/live` and returns `503` on `/health/ready`, `POST /api/v2/investigations`, and `POST /api/v1/investigations` until an LLM provider is configured)
- To run model-backed investigations, supply `INVESTIGATOR_LLM_BASE_URL`, `INVESTIGATOR_LLM_MODEL`, and `INVESTIGATOR_LLM_API_KEY` (and optional `INVESTIGATOR_FALLBACK_LLM_*`, `INVESTIGATOR_LLM_DISABLE_THINKING`, `INVESTIGATOR_LLM_JSON_MODE`, `INVESTIGATOR_LLM_MAX_TOKENS`) via process environment or an ignored local `.env` — never commit keys to Git (re-run `docker compose up -d --force-recreate investigator` after changing env vars)

### Start Backend Stack

```bash
docker compose up -d --build --wait
```

Only `127.0.0.1:8000` (`api`), `127.0.0.1:8001` (`scanner`), and `127.0.0.1:8002` (`investigator`) are published. PostgreSQL, Redis, `outbox-publisher` (`:9101`), and `tracking-worker` (`:9102`) stay internal to the Compose network.

### Web Console & Vite Proxy

```bash
cd apps/web
npm ci
npm run dev
```

Open `http://127.0.0.1:5173/console` for pipeline health monitoring, recent shipments, `POST /api/v2/investigations` execution with citation navigation, the human approval gate (`local_only` decisions), and JSON/Markdown approval-package exports (zero extra model calls).

Vite dev (`127.0.0.1:5173`) and preview (`127.0.0.1:4173`) proxy routes defined in `apps/web/vite.config.ts`:

| Path Prefix | Default Target | Env Override |
| --- | --- | --- |
| `/api/v2/investigations` | `http://127.0.0.1:8002` (`investigator`) | `CAUSALCHAIN_INVESTIGATOR_TARGET` |
| `/api/v1/investigations` | `http://127.0.0.1:8002` (`investigator`, legacy Level 1) | `CAUSALCHAIN_INVESTIGATOR_TARGET` |
| `/api` | `http://127.0.0.1:8000` (`api`) | `CAUSALCHAIN_API_TARGET` |
| `/health` | `http://127.0.0.1:8000` (`api`) | `CAUSALCHAIN_API_TARGET` |

## Current Status (Level 2)

### Implemented
- **Read-only investigator v2 (`services/investigator`, `127.0.0.1:8002`)**: Non-root, read-only container with **zero** PostgreSQL/Redis credentials, Docker socket access, or remediation tools. Exposes `POST /api/v2/investigations` (plus CLI `python -m app.cli --schema-version 2`) and preserves legacy `POST /api/v1/investigations`:
  - **Deterministic evidence pre-collection:** Collects `ev-1` (`get_tracking_evidence` → `GET /api/v1/tracking/{tracking_id}/evidence`) and, when `status == "available"`, `ev-2` (`get_pipeline_health` → `GET /api/v1/pipeline/health`) once per investigation; unknown/unavailable shipments skip `ev-2`.
  - **Classification-scoped synthesis (`tools=[]`):** Derives `server_derived_context` (`publication_state`, `valid_field_paths`, `allowed_classifications`, `recommendation_eligible`, `excluded_incident_domains`) and selects either full `SYSTEM_PROMPT_V2` (`8,019` chars) or compact withheld-only `SYSTEM_PROMPT_V2_WITHHELD` (`3,135` chars), allowing at most **1** bounded repair retry inside the shared `60s` monotonic deadline (`20s` primary cap when optional fallback is configured; primary default `gemini`, optional fallback `nvidia_nemotron`).
  - **Calibrated diagnosis & qualified citations:** Enforces `diagnosis.diagnosis_basis` (`observed_probe_failure`, `suspected_component_failure`, `no_pipeline_lag_observed`, `inconclusive`), rejects confirmed stopped-worker/publisher claims and `high` confidence on HTTP probes alone, requires non-empty `causal_chain` with resolved `ev-N:<dotted.path>` citations on incidents, builds `timeline[]` and `findings[]` deterministically in UTC, and isolates untrusted alert/evidence envelopes.
  - **Domain-aligned remediation & approval safety:** Withholds recommendations on `false_alarm` / `inconclusive`, enforces pending outbox drainage checks on `outbox_publication`, enforces `outbox.status` prose consistency, rejects destructive SQL/Redis or auto-execution phrases, locks `validation_checks[].read_only: true`, `human_approval_required: true`, and `execution_allowed: false`, and records honest nullable token totals (`tokens_reported: true` only when every attempt returned integer counts; preserves `total_tokens > prompt + completion` verbatim).
- **Investigation & pipeline-health API (`services/api`, `127.0.0.1:8000`)**: Strictly read-only FastAPI service (`api_readonly` DB role) exposing health/readiness/status endpoints, `GET /api/v1/tracking/{tracking_id}`, `GET /api/v1/tracking/{tracking_id}/evidence` (`REPEATABLE READ` PostgreSQL snapshot + group-wide Redis Streams metrics; see [`docs/tracking-evidence.md`](./docs/tracking-evidence.md)), and Level 2 **`GET /api/v1/pipeline/health`** (outbox/projection summary, Redis `XINFO GROUPS`/`CONSUMERS`, and bounded internal HTTP probes of `outbox-publisher:9101` and `tracking-worker:9102` with zero DB migrations or new host ports).
- **Shipment scanner (`services/scanner`, `127.0.0.1:8001`)**: Simulated shipment ingestion backed by PostgreSQL 17, versioned idempotent SQL migrations (`0001` + `0002`, `scanner-migrate`), least-privilege DB roles (`scanner_app`, `api_readonly`, `publisher_app`, `worker_app`), append-only `shipment_events`, and transactional `shipment_outbox` (see [`docs/shipment-ingestion.md`](./docs/shipment-ingestion.md)).
- **Asynchronous tracking pipeline (`services/pipeline`)**: Non-root `outbox-publisher` (internal `:9101`) and `tracking-worker` (internal `:9102`) using Redis Streams (`causalchain:shipments:v1`, consumer group `tracking-projector-v1`), AOF persistence (`redis_data`), `noeviction`, PG-backed replay reconciliation, idempotent atomic projections, and sequence-gap buffering (see [`docs/tracking-pipeline.md`](./docs/tracking-pipeline.md)).
- **Web dashboard (`apps/web`)**: React/Vite app with landing page (`/`), customer tracking view (`/track`), and Level 2 operator console (`/console`) featuring the live pipeline health board, recent shipments rail, `POST /api/v2/investigations` report runner with qualified citation navigation, human review gate (`local_only` decisions, Approve locked when withheld, required comment for reject/revision), and JSON + Markdown approval-package exports (zero extra model calls).

### Current Scope & Limitations
- **Probe semantics:** Stopping a Docker Compose container removes its DNS entry, surfacing `unavailable / timeout` (or `unreachable`). Neither HTTP probe independently proves process exit without container runtime logs.
- **Observed LLM variance:** Across identical publisher-backlog conditions, `B1` (`low`/`low`) and `B2` (`high`/`medium`) differed on severity/confidence and `C1` returned a generic `withheld_reason` (`"Insufficient evidence for remediation."`), reinforcing why human review remains mandatory.
- **Token-budget caveat:** `max_tokens=1600` covers hidden thinking tokens + visible JSON on Gemini thinking models; monitor `llm_output_truncated` (`INVESTIGATOR_LLM_MAX_TOKENS` is configurable up to `8192`).
- **Readiness boundary:** `investigator /health/ready` checks only **provider configuration presence** and **`api` `/health/live` reachability** — it does **not** call the LLM. Running `POST /api/v2/investigations` exercises the configured provider.
- **Approval persistence & Case E:** Operator review decisions in `/console` are explicitly **`local_only`** (no backend write/execution endpoints exist). Runbook Case E (out-of-order sequence-gap lag with a healthy worker) is pipeline-test-only because `scanner` auto-assigns contiguous sequence numbers.
- **Unrecorded metadata:** Provider billed costs, model snapshot revisions, and development-assistant token totals are unrecorded.

### Planned (Not Implemented)
- Container log, schema, config, and dependency evidence adapters
- Multi-operator persisted approval workflow (still human-approved, no auto-execution)
- Continuous traffic generator and isolated fault simulator
- Read-only investigation gateway (potential Rust + Axum)

## Architecture

```mermaid
flowchart LR
    Web["apps/web<br/>/, /track, /console<br/>(human review + JSON/MD export)"] -- "/api, /health" --> API["api<br/>127.0.0.1:8000<br/>(api_readonly)"]
    Web -- "/api/v2/investigations<br/>/api/v1/investigations (legacy)" --> INV["investigator<br/>127.0.0.1:8002<br/>(no DB/Redis creds)"]
    INV -- "ev-1: GET /api/v1/tracking/{id}/evidence<br/>ev-2: GET /api/v1/pipeline/health" --> API
    INV -. "tools=[] JSON synthesis<br/>(≤1 bounded repair)" .-> LLM["LLM Provider<br/>Gemini / Nemotron"]
    Client["Scanner Client<br/>127.0.0.1:8001"] --> SCAN["scanner<br/>(ingestion + outbox)"]
    subgraph Internal["Isolated Compose Network"]
        SCAN --> PG[("postgres:17-alpine")]
        API -- "api_readonly" --> PG
        API -- "XINFO GROUPS/CONSUMERS" --> RD[("redis:7.4-alpine<br/>AOF + noeviction")]
        PUB["outbox-publisher (:9101)"] --> PG
        PUB --> RD
        WRK["tracking-worker (:9102)"] --> RD
        WRK --> PG
        API -. "bounded HTTP probe" .-> PUB
        API -. "bounded HTTP probe" .-> WRK
    end
```

See [`docs/architecture.md`](./docs/architecture.md) for the full target architecture and [`DECISIONS.md`](./DECISIONS.md) for design trade-offs.

## Key Endpoints

| Service | Method | Path | Description |
|---|---|---|---|
| `api` (`:8000`) | `GET` | `/health/live` | Process liveness (`200`), independent of databases |
| `api` (`:8000`) | `GET` | `/health/ready` | Bounded Postgres (`SELECT 1`) + Redis (`PING`) checks (`200` or `503`) |
| `api` (`:8000`) | `GET` | `/api/v1/system/status` | Service name, version, UTC timestamp, uptime, readiness, and latencies |
| `api` (`:8000`) | `GET` | `/api/v1/tracking/{tracking_id}` | Projected tracking history (`200`, `202 PROCESSING`, `404`, `422`, `503`) |
| `api` (`:8000`) | `GET` | `/api/v1/tracking/{tracking_id}/evidence` | Read-only snapshot across ingestion, outbox, projection, and group-wide Redis |
| `api` (`:8000`) | `GET` | `/api/v1/pipeline/health` | **Level 2:** Read-only outbox/projection/Redis summary + internal worker & publisher probes |
| `api` (`:8000`) | `GET` | `/api/v1/shipments?limit=8` | Recent shipments with separate accepted and projected sequences. Limit 1–50. |
| `api` (`:8000`) | `GET` | `/api/v1/pipeline/stats` | Database totals and nullable Redis stream length. Stream length includes retained history. |
| `scanner` (`:8001`) | `POST` | `/api/v1/shipments` | Create shipment + initial event + transactional outbox row |
| `scanner` (`:8001`) | `POST` | `/api/v1/shipments/{tracking_id}/events` | Append valid shipment event + transactional outbox row |
| `investigator` (`:8002`) | `GET` | `/health/live` | Investigator process liveness (`200`) |
| `investigator` (`:8002`) | `GET` | `/health/ready` | Checks LLM config presence and `api` reachability only (does **not** call the model) |
| `investigator` (`:8002`) | `POST` | `/api/v2/investigations` | **Level 2:** Run one read-only v2 investigation (`200`, `422`, `502`, `503`, `504`) |
| `investigator` (`:8002`) | `POST` | `/api/v1/investigations` | **Legacy Level 1:** Single-tool `STALE_TRACKING` investigation (`200`, `422`, `502`, `503`, `504`) |

Interactive OpenAPI documentation is available at `/docs` on each HTTP service.

## Legacy Level 1 (Preserved)

Level 1 keeps its original API and CLI contract. After the read-only tracking lookup, the final model request omits tools and includes the outcome and stage derived from the observed snapshot. The same evidence and citation checks validate the result. The original audited examples remain available below.

- **Level 1 design & safety PDF (3 pages):** [`docs/submission/design.pdf`](./docs/submission/design.pdf)
- **Contract & review mapping:** [`docs/investigation-report.md`](./docs/investigation-report.md) · [`docs/review-package-mapping.md`](./docs/review-package-mapping.md)
- **Level 1 retained reports (`nvidia_nemotron` / `nvidia/nemotron-3.5-lightning-30b-a3b`):**

| Case | Outcome / Stage | Tracking ID | Report & Export |
| --- | --- | --- | --- |
| **Lagging** | `published_projection_trailing` / `outbox_published` (`seq 2` vs `seq 1`) | `CC-PR10-LIVE-01` | [`lagging.json`](./docs/submission/lagging.json) · [`lagging.md`](./docs/submission/lagging.md) |
| **Recovered** | `caught_up` / `projected` (`seq 2` vs `seq 2`, `lag=0`) | `CC-PR10-CAUGHT-02` | [`recovered.json`](./docs/submission/recovered.json) · [`recovered.md`](./docs/submission/recovered.md) |
| **Unknown ID** | `insufficient_evidence` / `unknown` (HTTP `404` `NOT_FOUND`) | `CC-PR12-UNKNOWN-01` | [`unknown.json`](./docs/submission/unknown.json) · [`unknown.md`](./docs/submission/unknown.md) |

- **Level 1 traces & usage:** [`docs/submission/traces.md`](./docs/submission/traces.md) · [`docs/submission/usage.md`](./docs/submission/usage.md) (`3` accepted provider attempts, `4` read-only lookups, excluding earlier failed requests; **token counts unrecorded**).

## Testing & Quality Checks

Python services (`services/api`, `services/scanner`, `services/pipeline`, `services/investigator`) with `uv`:

```bash
uv run --directory services/investigator --frozen ruff check .
uv run --directory services/investigator --frozen ruff format --check .
uv run --directory services/investigator --frozen pytest -m "not integration"
```

Run the same commands against `services/api`, `services/scanner`, and `services/pipeline` (and `-m integration` against an isolated running Compose stack).

### Audit the Level 2 packages

Run this command from the repository root with `uv`. It checks the six saved packages locally without Docker or a provider key. Expect six `"ok": true` results and exit code `0`.

```bash
uv run --directory services/investigator --frozen python ../../scripts/audit_level2_evidence.py ../../docs/level2-submission/worker_probe_failure.json ../../docs/level2-submission/publisher_backlog_run1.json ../../docs/level2-submission/publisher_backlog_run2.json ../../docs/level2-submission/recovered_run1.json ../../docs/level2-submission/recovered_run2.json ../../docs/level2-submission/insufficient_evidence.json
```

### Web checks

For the redesigned dashboard, use a disposable Compose stack. The browser test creates a shipment and records a pickup. Run these commands from the repository root with the stack running.

```sh
npm --prefix apps/experience ci
npm --prefix apps/experience run build
npm --prefix apps/web ci
npm --prefix apps/web run test:e2e:experience
```

The test uses local Chrome or Playwright Chromium in CI. The original dashboard checks follow.

Run these commands from `apps/web/`.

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
- **`investigator /health/ready` returns `503`**: confirm `INVESTIGATOR_LLM_BASE_URL` and `INVESTIGATOR_LLM_MODEL` are set and `api` is reachable; note that invalid API keys or provider outages only surface on `POST /api/v2/investigations` (or legacy `POST /api/v1/investigations`).
- **`investigator` returns `502 INVALID_MODEL_OUTPUT` or `504 INVESTIGATION_TIMEOUT`**: inspect the sanitized `error_code` / `detail` reason (no raw model text or credentials are exposed).

## Shutdown

Stop containers while preserving PostgreSQL and Redis volumes:

```bash
docker compose down
```
