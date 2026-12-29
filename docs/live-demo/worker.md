# CausalChain Review Package — CC-DEL-57063

## Identification

- **Tracking ID:** `CC-DEL-57063`
- **Shipment ID:** `43a12e63-0138-4b51-bcd9-3000daf03c04`
- **Investigation ID:** `b8398bbc-ec44-400d-b15e-997857f0bf8c`
- **Schema version:** `2`
- **Classification:** Incident
- **Severity:** High
- **Failure domain:** worker_runtime
- **Confidence:** medium — HTTP probe failure matches trailing projection.
- **Diagnosis basis:** `observed_probe_failure`
- **Outcome:** Incident (worker_runtime)
- **Approval package ID:** `2eaa8681-a491-4221-b19a-5d27d1d58862` (`pending_review`, execution_allowed=`false`)

## Observation Times (UTC)

- **Alert triggered:** Dec 29, 2026, 13:55:30 UTC (`2026-12-29T13:55:30.663000Z`)
- **Report generated:** Dec 29, 2026, 13:55:46 UTC (`2026-12-29T13:55:46.276960Z`)
- **Evidence ev-1:** observed Dec 29, 2026, 13:55:30 UTC (`2026-12-29T13:55:30.740951Z`); collected Dec 29, 2026, 13:55:30 UTC (`2026-12-29T13:55:30.745731Z`)
- **Evidence ev-2:** observed Dec 29, 2026, 13:55:33 UTC (`2026-12-29T13:55:33.352659Z`); collected Dec 29, 2026, 13:55:33 UTC (`2026-12-29T13:55:33.356313Z`)

## Findings

- **Root cause:** Worker probe failed across the post-outbox boundary; process exit is unconfirmed.

- **Detection rationale:** Projection lag of 1 event observed while worker_probe is unavailable.

- **[Observed] f-1** (`ev-1`): Accepted sequence 2 is ahead of projected sequence 1 (lag=1 event, projection_caught_up=false). Outbox status is PUBLISHED.
  - `ev-1:data.comparison.accepted_sequence` = `2`
  - `ev-1:data.comparison.projected_sequence` = `1`
  - `ev-1:data.comparison.projection_lag_events` = `1`
  - `ev-1:data.comparison.projection_caught_up` = `false`
  - `ev-1:data.accepted.outbox.status` = `"PUBLISHED"`
- **[Observed] f-2** (`ev-2`): Independent pipeline health observed worker_probe=unavailable (error=timeout), publisher_probe=healthy (error=None), outbox_pending=0.
  - `ev-2:data.worker_probe.status` = `"unavailable"`
  - `ev-2:data.worker_probe.error` = `"timeout"`
  - `ev-2:data.publisher_probe.status` = `"healthy"`
  - `ev-2:data.publisher_probe.error` = `null`
  - `ev-2:data.outbox.pending_count` = `0`

## Cited Evidence

- **ev-1** — status: `available` (HTTP 200) · tool: `get_tracking_evidence` · target: `/api/v1/tracking/CC-DEL-57063/evidence`
  - Observed: Dec 29, 2026, 13:55:30 UTC (`2026-12-29T13:55:30.740951Z`)
  - Collected: Dec 29, 2026, 13:55:30 UTC (`2026-12-29T13:55:30.745731Z`)
  - Accepted scan: #2 · PICKED_UP · DEL (occurred Dec 29, 2026, 13:53:44 UTC (`2026-12-29T13:53:44.940000Z`))
  - Outbox status: PUBLISHED (published Dec 29, 2026, 13:53:46 UTC (`2026-12-29T13:53:46.048776Z`))
  - Projected scan: #1 · SHIPMENT_CREATED · DEL (projected Dec 29, 2026, 13:53:00 UTC (`2026-12-29T13:53:00.922695Z`))
  - Comparison: accepted_sequence=2, projected_sequence=1, projection_lag_events=1, projection_caught_up=false
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=1, consumers=1
- **ev-2** — status: `available` (HTTP 200) · tool: `get_pipeline_health` · target: `/api/v1/pipeline/health`
  - Observed: Dec 29, 2026, 13:55:33 UTC (`2026-12-29T13:55:33.352659Z`)
  - Collected: Dec 29, 2026, 13:55:33 UTC (`2026-12-29T13:55:33.356313Z`)
  - Outbox: pending_count=0, oldest_pending_age_seconds=null, failed_count=0
  - Projections: total_shipments=8, projected_shipments=8, latest_projected_at=2026-12-29T13:53:00.922695Z
  - Worker probe: status=unavailable, http_status=null, error=timeout
  - Publisher probe: status=healthy, http_status=200, error=null
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=1, consumers=1

## Unresolved Explanations & Uncertainty

- **alt-1** (`ev-2`): Worker may be unreachable due to network or DNS issue rather than exit.
  - Why not proven: HTTP probes do not expose container exit codes.
  - Required evidence: Container runtime status and worker logs.

**Missing evidence:**

- Container runtime status and worker logs.

**Uncertainty & missing evidence:**

- HTTP probe failure cannot confirm process stoppage.
- tracking-worker probe returned unavailable (timeout); timeout, DNS, or network failures cannot independently prove process stoppage.

## Remediation Proposal

- Proposed remediation requires explicit human approval outside CausalChain. execution_allowed=false.
- **Status:** `proposed`
- **Proposed remediation:** Inspect logs; with approval, restart if faulty.
- **Justification:** Probe failure coincides with the observed outbox boundary.
- **Expected impact:** Brief pause as stream entries drain.
- **Affected components:** `tracking-worker`
- **Prerequisites:**
  - Human operator approval.
- **Ordered steps (human-executed only):**
  1. Inspect tracking-worker logs (read-only).
  2. With approval, restart tracking-worker only if confirmed faulty.
- **Risks & mitigations:**
  - Crash loop on restart → Inspect logs first.
- **Validation checks (`read_only: true`):**
  - [ ] `GET /api/v1/pipeline/health` — success criteria: worker_probe.status==healthy and projection lag drains.
- **Rollback conditions:**
  - Repeated crash or rising failure counts.
- **Proposed rollback procedure:**
  1. Stop restarted worker and escalate; stream entries remain durable.

## Human Review Decision (Local-Only)

- **Decision:** Approved recommendation (`approved`)
- **Persistence:** `local_only` (browser storage only — not persisted to backend server)
- **Recorded at:** Dec 29, 2026, 13:56:31 UTC (`2026-12-29T13:56:31.064Z`)
- **Reviewer comment:** Demo review. Inspect the worker logs first. Any intervention requires a human operator.
- **Boundary:** Approval records a human decision only. CausalChain does not execute fixes, apply changes, restart workers, or modify investigated infrastructure.

## Alert & Model Provenance

- **Alert ID:** `ce93689f-5ae6-4464-95cd-16138183c5e7`
- **Alert type:** `STALE_TRACKING`
- **Alert source:** `operator-console`
- **Alert summary:** Tracking status has not progressed as expected for this shipment.
- **Alert triggered:** Dec 29, 2026, 13:55:30 UTC (`2026-12-29T13:55:30.663000Z`)
- **Alert last seen sequence:** `null`
- **Alert expected max age (s):** `null`
- **Accepted provider/model:** `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`
- **Total deadline:** `60s`
- **Elapsed time:** `15,597.76 ms`
- **Token usage:** prompt=`4415`, completion=`664`, total=`5079`
- **Provider attempts:**
  - `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `accepted` (error_code=`null`, tokens(prompt=`4415`, completion=`664`, total=`5079`)) — `12,911.55 ms`
- **Tool calls:**
  - `get_tracking_evidence` args=`{"tracking_id":"CC-DEL-57063"}` → `ev-1` (`available`) — `66.24 ms`
  - `get_pipeline_health` args=`{}` → `ev-2` (`available`) — `2,574.68 ms`

## Safety Boundary

- Read-only tools only: `true`
- Database credentials exposed to model: `false`
- Automatic remediation performed: `false`
- Untrusted evidence isolated: `true`
- Allowed tools: `get_tracking_evidence`, `get_pipeline_health`
