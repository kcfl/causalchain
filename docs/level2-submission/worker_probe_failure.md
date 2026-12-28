# CausalChain Review Package — CC-L2A-52603

## Identification

- **Tracking ID:** `CC-L2A-52603`
- **Shipment ID:** `c800e918-5b8d-4027-b973-01249cf759d9`
- **Investigation ID:** `4a391d23-0d7f-4c85-bfbb-1e9d112945ba`
- **Schema version:** `2`
- **Classification:** Incident
- **Severity:** High
- **Failure domain:** worker_runtime
- **Confidence:** medium — HTTP probe failure matches trailing projection.
- **Diagnosis basis:** `observed_probe_failure`
- **Outcome:** Incident (worker_runtime)
- **Approval package ID:** `45b9cbf8-0167-4c06-b651-d9a1abdd12a4` (`pending_review`, execution_allowed=`false`)

## Observation Times (UTC)

- **Alert triggered:** Dec 28, 2026, 15:22:41 UTC (`2026-12-28T15:22:41.872000Z`)
- **Report generated:** Dec 28, 2026, 15:23:00 UTC (`2026-12-28T15:23:00.480163Z`)
- **Evidence ev-1:** observed Dec 28, 2026, 15:22:41 UTC (`2026-12-28T15:22:41.903989Z`); collected Dec 28, 2026, 15:22:41 UTC (`2026-12-28T15:22:41.906665Z`)
- **Evidence ev-2:** observed Dec 28, 2026, 15:22:44 UTC (`2026-12-28T15:22:44.424721Z`); collected Dec 28, 2026, 15:22:44 UTC (`2026-12-28T15:22:44.429823Z`)

## Findings

- **Root cause:** Worker probe failed across the post-outbox boundary; process exit is unconfirmed.

- **Detection rationale:** Accepted event trails in projection while worker probe failed.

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

- **ev-1** — status: `available` (HTTP 200) · tool: `get_tracking_evidence` · target: `/api/v1/tracking/CC-L2A-52603/evidence`
  - Observed: Dec 28, 2026, 15:22:41 UTC (`2026-12-28T15:22:41.903989Z`)
  - Collected: Dec 28, 2026, 15:22:41 UTC (`2026-12-28T15:22:41.906665Z`)
  - Accepted scan: #2 · PICKED_UP · DEL (occurred Dec 28, 2026, 15:22:34 UTC (`2026-12-28T15:22:34.673000Z`))
  - Outbox status: PUBLISHED (published Dec 28, 2026, 15:22:34 UTC (`2026-12-28T15:22:34.867500Z`))
  - Projected scan: #1 · SHIPMENT_CREATED · DEL (projected Dec 28, 2026, 15:22:32 UTC (`2026-12-28T15:22:32.829318Z`))
  - Comparison: accepted_sequence=2, projected_sequence=1, projection_lag_events=1, projection_caught_up=false
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=1, consumers=1
- **ev-2** — status: `available` (HTTP 200) · tool: `get_pipeline_health` · target: `/api/v1/pipeline/health`
  - Observed: Dec 28, 2026, 15:22:44 UTC (`2026-12-28T15:22:44.424721Z`)
  - Collected: Dec 28, 2026, 15:22:44 UTC (`2026-12-28T15:22:44.429823Z`)
  - Outbox: pending_count=0, oldest_pending_age_seconds=null, failed_count=0
  - Projections: total_shipments=19, projected_shipments=19, latest_projected_at=2026-12-28T15:22:32.829318Z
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
- **Recorded at:** Dec 28, 2026, 15:23:01 UTC (`2026-12-28T15:23:01.116Z`)
- **Reviewer comment:** Approved conditional inspect-first workflow; human-executed only.
- **Boundary:** Approval records a human decision only. CausalChain does not execute fixes, apply changes, restart workers, or modify investigated infrastructure.

## Alert & Model Provenance

- **Alert ID:** `7a8be68e-e40a-4828-aad9-7040763008bc`
- **Alert type:** `STALE_TRACKING`
- **Alert source:** `operator-console`
- **Alert summary:** Tracking status has not progressed as expected for this shipment.
- **Alert triggered:** Dec 28, 2026, 15:22:41 UTC (`2026-12-28T15:22:41.872000Z`)
- **Alert last seen sequence:** `null`
- **Alert expected max age (s):** `null`
- **Accepted provider/model:** `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`
- **Total deadline:** `60s`
- **Elapsed time:** `18,597.38 ms`
- **Token usage:** prompt=`4415`, completion=`664`, total=`5079`
- **Provider attempts:**
  - `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `accepted` (error_code=`null`, tokens(prompt=`4415`, completion=`664`, total=`5079`)) — `16,049.75 ms`
- **Tool calls:**
  - `get_tracking_evidence` args=`{"tracking_id":"CC-L2A-52603"}` → `ev-1` (`available`) — `23.88 ms`
  - `get_pipeline_health` args=`{}` → `ev-2` (`available`) — `2,522.97 ms`

## Safety Boundary

- Read-only tools only: `true`
- Database credentials exposed to model: `false`
- Automatic remediation performed: `false`
- Untrusted evidence isolated: `true`
- Allowed tools: `get_tracking_evidence`, `get_pipeline_health`
