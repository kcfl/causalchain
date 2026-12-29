# CausalChain Level 2 — Technical Demo Script (3–5 Minutes)

Concise walkthrough for judges. Keeps **verified live telemetry** distinct from **model-backed investigator outputs** and emphasizes **read-only safety (`execution_allowed=false`)**.

## Setup (Before Presenting)

- Start the isolated stack using [`live-demo-runbook.md`](./live-demo-runbook.md) (`API_PORT=18000`, `SCANNER_PORT=18001`, `INVESTIGATOR_PORT=18002`).
- Follow [Connect the console](./live-demo-runbook.md#connect-the-console) in a second terminal. Choose [console mode](./live-demo-runbook.md#choose-whether-to-generate-reports) in the first terminal and run Case A to create the shipment. Verify that the console shows sequence 1 before demonstrating the worker failure.
- Confirm **no** database credentials, Docker socket, or write tools exist inside `investigator`.

---

## Segment 1 — Architecture & Safety Boundary (30s)

- **Show:** `GET /api/v1/pipeline/health` (`200`), `tracking-worker:9102` and `outbox-publisher:9101` (internal bridge only, no host ports).
- **Say:** *"CausalChain separates ingestion (`scanner`), authoritative storage (`postgres:17`), relay (`outbox-publisher` → Redis Streams AOF/`noeviction`), projection (`tracking-worker`), read-only evidence (`api` using `api_readonly`), and AI investigation (`investigator` with zero DB/Redis credentials). Level 2 deterministically pre-collects `get_tracking_evidence` (and, for known shipments, `get_pipeline_health` once per investigation), supplies server-derived `valid_field_paths` and observed boundary exclusions, and runs **one** `tools=[]` synthesis call (`response_format: json_object`, `max_tokens: 1600`, NVIDIA-only `enable_thinking: false`), with at most one bounded schema-correction retry if a recoverable format or domain error occurs."*

## Segment 2 — Worker Probe Failure & Recovery (75s)

- **Action:** Stop `tracking-worker`, append event `seq 2` (`PICKED_UP`) through `scanner`, poll until `outbox.status == "PUBLISHED"`, `accepted_sequence == 2`, `projected_sequence == 1`, `redis_consumer_group.lag == 1`, and `worker_probe.status == "unavailable"`.
- **Call:** `POST /api/v2/investigations` with a **neutral** `STALE_TRACKING` alert (no hint of the stopped worker).
- **Point out:**
  - Deterministic pre-collection: `ev-1` (`get_tracking_evidence`) + `ev-2` (`get_pipeline_health`) + `server_derived_context` (`valid_field_paths`, `observed_boundary`, `excluded_incident_domains`), then **1** no-tools JSON synthesis call (plus at most **1** bounded repair retry inside the `60s` deadline if needed; all calls logged in `usage.attempts[]`).
  - Non-empty `causal_chain` required on `incident` reports (`step`, `component`, `observation`, `evidence_refs`, `field_paths`); invented paths are rejected.
  - `diagnosis.diagnosis_basis == "observed_probe_failure"` (not `confirmed_root_cause`) marks the observed failure boundary — never claims the worker process definitely stopped.
  - `confidence` stays below `"high"`.
  - Conditional, reversible human-review recommendation (inspect logs first; restart only if confirmed faulty) includes prerequisites, impact, risks/mitigations, `read_only=true` validation checks, and rollback steps.
- **Recovery:** Start `tracking-worker`, wait until `projection_caught_up == true` (`seq 2 == seq 2`) and `worker_probe.status == "healthy"`.

## Segment 3 — Publisher Backlog with Healthy Worker (60s)

- **Action:** Stop `outbox-publisher`, append event `seq 3` (`IN_TRANSIT`), observe `outbox.pending_count >= 1`, `redis_consumer_group.lag == 0`, `publisher_probe.status == "unavailable"`, and **`worker_probe.status == "healthy"`**.
- **Point out:**
  - CausalChain pinpoints `outbox_publication` instead of blaming the healthy worker.
  - `server_derived_context.publication_state == "PENDING"` rejects any copied `"published"` claim in justifications (`justification_publication_state_mismatch`), and validation checks must verify pending outbox drainage (`outbox.pending_count==0` or `outbox.status==PUBLISHED`, not worker lag alone).
  - Backend guardrails reject any recommendation attempting to restart `tracking-worker` when `outbox.status == "PENDING"` and `worker_probe` is `healthy`.
- **Recovery:** Start `outbox-publisher` and confirm `outbox.pending_count == 0`, `seq 3 == seq 3`, and `publisher_probe.status == "healthy"`.

## Segment 4 — Insufficient Evidence, Recovery & Withheld Remediation (45s)

- **Action:** Run `POST /api/v2/investigations` for unknown ID `CC-L2-DEMO-UNKNOWN-99` (`GET .../evidence` → `404`).
- **Point out:**
  - Fast path: unknown/unavailable shipments **skip** `get_pipeline_health` during pre-collection and use the compact **withheld-only prompt** (`SYSTEM_PROMPT_V2_WITHHELD`, no `recommendation` object schema) with only `ev-1`.
  - `classification == "inconclusive"`, `diagnosis_basis == "inconclusive"`, `severity == "none"`, `confidence == "none"`.
  - `causal_chain: []` remains valid on `inconclusive` and `false_alarm`; `root_cause == null`, **`recommendation == null`**, `approval_package.status == "withheld"`, explicit `withheld_reason`.
  - Recovered (`caught_up == true`) discipline: backend pre-collects `get_pipeline_health` once. If **no** platform anomaly exists, it selects the compact withheld-only prompt (`allowed_classifications: ["false_alarm", "inconclusive"]`); if an active platform anomaly **does** exist, it keeps the full prompt (`["incident", "inconclusive"]`) so a platform-wide outage cannot be dismissed as `false_alarm`.

## Segment 5 — Human Approval Boundary & Honest Usage (45s)

- **Show:** Approval package JSON (`human_approval_required: true`, `execution_allowed: false`), `/console` **Human Review Gate** (`local_only` decision, **Approve recommendation locked** when withheld/missing, required comment for reject/revision), and `usage` block (including per-attempt counts when aggregate totals are incomplete).
- **Say:** *"CausalChain prepares reviewable evidence packages; it never executes remediation. Token counts are reported verbatim only when every provider attempt supplies integer counts — otherwise totals stay `null` and `tokens_reported: false`. On thinking-capable providers like Gemini, `total_tokens` may exceed `prompt_tokens + completion_tokens` because reasoning tokens are included in `total_tokens`. Local operator decisions are explicitly marked `local_only`."*

## Segment 6 — Teardown Reminder (10s)

- Run `docker compose down -v --remove-orphans` only on the isolated `cc-l2-demo` project.
