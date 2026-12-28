# CausalChain Level 2 — Technical Demo Script (3–5 Minutes)

Concise walkthrough for judges. Keeps **verified live telemetry** distinct from **model-backed investigator outputs** and emphasizes **read-only safety (`execution_allowed=false`)**.

## Setup (Before Presenting)

- Start the isolated stack using [`live-demo-runbook.md`](./live-demo-runbook.md) (`API_PORT=18000`, `SCANNER_PORT=18001`, `INVESTIGATOR_PORT=18002`).
- Open `/console` (frontend `apps/web`) pointed at the stack, or keep `Invoke-RestMethod`/`curl` ready alongside `docs/level2-design.pdf`.
- Confirm **no** database credentials, Docker socket, or write tools exist inside `investigator`.

---

## Segment 1 — Architecture & Safety Boundary (30s)

- **Show:** `GET /api/v1/pipeline/health` (`200`), `tracking-worker:9102` and `outbox-publisher:9101` (internal bridge only, no host ports).
- **Say:** *"CausalChain separates ingestion (`scanner`), authoritative storage (`postgres:17`), relay (`outbox-publisher` → Redis Streams AOF/`noeviction`), projection (`tracking-worker`), read-only evidence (`api` using `api_readonly`), and AI investigation (`investigator` with zero DB/Redis credentials). The model receives only two read-only HTTP tools and untrusted-data envelopes."*

## Segment 2 — Worker Probe Failure & Recovery (75s)

- **Action:** Stop `tracking-worker`, append event `seq 2` (`PICKED_UP`) through `scanner`, poll until `outbox.status == "PUBLISHED"`, `accepted_sequence == 2`, `projected_sequence == 1`, `redis_consumer_group.lag == 1`, and `worker_probe.status == "unavailable"`.
- **Call:** `POST /api/v2/investigations` with a **neutral** `STALE_TRACKING` alert (no hint of the stopped worker).
- **Point out:**
  - `diagnosis.diagnosis_basis == "observed_probe_failure"` (not `confirmed_root_cause`).
  - `root_cause` never claims the worker process definitely stopped — a timeout/DNS error cannot prove process exit without container logs.
  - `confidence` stays below `"high"`.
  - Conditional human-review recommendation includes prerequisites, risks/mitigations, `read_only=true` validation checks, and rollback steps.
- **Recovery:** Start `tracking-worker`, wait until `projection_caught_up == true` (`seq 2 == seq 2`) and `worker_probe.status == "healthy"`.

## Segment 3 — Publisher Backlog with Healthy Worker (60s)

- **Action:** Stop `outbox-publisher`, append event `seq 3` (`IN_TRANSIT`), observe `outbox.pending_count >= 1`, `redis_consumer_group.lag == 0`, `publisher_probe.status == "unavailable"`, and **`worker_probe.status == "healthy"`**.
- **Point out:**
  - CausalChain pinpoints `outbox_publication` instead of blaming the healthy worker.
  - Backend guardrails reject any recommendation attempting to restart `tracking-worker` when `outbox.status == "PENDING"` and `worker_probe` is `healthy`.
- **Recovery:** Start `outbox-publisher` and confirm `outbox.pending_count == 0`, `seq 3 == seq 3`, and `publisher_probe.status == "healthy"`.

## Segment 4 — Insufficient Evidence & Withheld Remediation (45s)

- **Action:** Run `POST /api/v2/investigations` for unknown ID `CC-L2-DEMO-UNKNOWN-99` (`GET .../evidence` → `404`).
- **Point out:**
  - `classification == "inconclusive"`, `diagnosis_basis == "inconclusive"`, `severity == "none"`, `confidence == "none"`.
  - `root_cause == null`, **`recommendation == null`**, `approval_package.status == "withheld"`, explicit `withheld_reason`.
  - Mention false-alarm discipline: even `caught_up == true` cannot be labeled `false_alarm` when `get_pipeline_health` reports an active platform anomaly.

## Segment 5 — Human Approval Boundary & Honest Usage (45s)

- **Show:** Approval package JSON (`human_approval_required: true`, `execution_allowed: false`), `/console` **Human Review Gate** (`local_only` decision + required comment for reject/revision), and `usage` block.
- **Say:** *"CausalChain prepares reviewable evidence packages; it never executes remediation. Token counts are reported only when every provider turn and attempt supplies integer counts — otherwise totals stay `null` and `tokens_reported: false`. Local operator decisions are explicitly marked `local_only`."*

## Segment 6 — Teardown Reminder (10s)

- Run `docker compose down -v --remove-orphans` only on the isolated `cc-l2-demo` project.
