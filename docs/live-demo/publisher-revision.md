# CausalChain Review Package — CC-DEL-57063

## Identification

- **Tracking ID:** `CC-DEL-57063`
- **Shipment ID:** `43a12e63-0138-4b51-bcd9-3000daf03c04`
- **Investigation ID:** `5b9304ce-cf85-4aa9-8788-d9ce138c5843`
- **Schema version:** `2`
- **Classification:** Incident
- **Severity:** High
- **Failure domain:** outbox_publication
- **Confidence:** medium — HTTP probe failure matches trailing projection.
- **Diagnosis basis:** `observed_probe_failure`
- **Outcome:** Incident (outbox_publication)
- **Approval package ID:** `b8716082-f3dc-4d8f-9686-786942033295` (`pending_review`, execution_allowed=`false`)

## Observation Times (UTC)

- **Alert triggered:** Dec 29, 2026, 13:58:18 UTC (`2026-12-29T13:58:18.873000Z`)
- **Report generated:** Dec 29, 2026, 13:58:29 UTC (`2026-12-29T13:58:29.924948Z`)
- **Evidence ev-1:** observed Dec 29, 2026, 13:58:18 UTC (`2026-12-29T13:58:18.960994Z`); collected Dec 29, 2026, 13:58:18 UTC (`2026-12-29T13:58:18.972659Z`)
- **Evidence ev-2:** observed Dec 29, 2026, 13:58:21 UTC (`2026-12-29T13:58:21.524577Z`); collected Dec 29, 2026, 13:58:21 UTC (`2026-12-29T13:58:21.527536Z`)

## Findings

- **Root cause:** Publisher probe failed across the outbound boundary; process exit is unconfirmed.

- **Detection rationale:** Accepted event trails in projection while publisher probe is unavailable.

- **[Observed] f-1** (`ev-1`): Accepted sequence 3 is ahead of projected sequence 2 (lag=1 event, projection_caught_up=false). Outbox status is PENDING.
  - `ev-1:data.comparison.accepted_sequence` = `3`
  - `ev-1:data.comparison.projected_sequence` = `2`
  - `ev-1:data.comparison.projection_lag_events` = `1`
  - `ev-1:data.comparison.projection_caught_up` = `false`
  - `ev-1:data.accepted.outbox.status` = `"PENDING"`
- **[Observed] f-2** (`ev-2`): Independent pipeline health observed worker_probe=healthy (error=None), publisher_probe=unavailable (error=timeout), outbox_pending=1.
  - `ev-2:data.worker_probe.status` = `"healthy"`
  - `ev-2:data.worker_probe.error` = `null`
  - `ev-2:data.publisher_probe.status` = `"unavailable"`
  - `ev-2:data.publisher_probe.error` = `"timeout"`
  - `ev-2:data.outbox.pending_count` = `1`

## Cited Evidence

- **ev-1** — status: `available` (HTTP 200) · tool: `get_tracking_evidence` · target: `/api/v1/tracking/CC-DEL-57063/evidence`
  - Observed: Dec 29, 2026, 13:58:18 UTC (`2026-12-29T13:58:18.960994Z`)
  - Collected: Dec 29, 2026, 13:58:18 UTC (`2026-12-29T13:58:18.972659Z`)
  - Accepted scan: #3 · IN_TRANSIT · DEL (occurred Dec 29, 2026, 13:57:56 UTC (`2026-12-29T13:57:56.313000Z`))
  - Outbox status: PENDING
  - Projected scan: #2 · PICKED_UP · DEL (projected Dec 29, 2026, 13:56:58 UTC (`2026-12-29T13:56:58.379883Z`))
  - Comparison: accepted_sequence=3, projected_sequence=2, projection_lag_events=1, projection_caught_up=false
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=0, consumers=1
- **ev-2** — status: `available` (HTTP 200) · tool: `get_pipeline_health` · target: `/api/v1/pipeline/health`
  - Observed: Dec 29, 2026, 13:58:21 UTC (`2026-12-29T13:58:21.524577Z`)
  - Collected: Dec 29, 2026, 13:58:21 UTC (`2026-12-29T13:58:21.527536Z`)
  - Outbox: pending_count=1, oldest_pending_age_seconds=22.552, failed_count=0
  - Projections: total_shipments=8, projected_shipments=8, latest_projected_at=2026-12-29T13:56:58.379883Z
  - Worker probe: status=healthy, http_status=200, error=null
  - Publisher probe: status=unavailable, http_status=null, error=timeout
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=0, consumers=1

## Unresolved Explanations & Uncertainty

- **alt-1** (`ev-2`): Publisher may be unreachable due to network or DNS issue rather than exit.
  - Why not proven: HTTP probes do not expose container exit codes.
  - Required evidence: Container runtime status and publisher logs.

**Missing evidence:**

- Container runtime status and publisher logs.

**Uncertainty & missing evidence:**

- HTTP probe failure cannot confirm process stoppage.
- outbox-publisher probe returned unavailable (timeout); timeout, DNS, or network failures cannot independently prove process stoppage.

## Remediation Proposal

- Proposed remediation requires explicit human approval outside CausalChain. execution_allowed=false.
- **Status:** `proposed`
- **Proposed remediation:** Inspect logs; with approval, restart if faulty.
- **Justification:** Probe failure coincides with the observed outbox boundary.
- **Expected impact:** Brief pause as pending entries drain.
- **Affected components:** `publisher`
- **Prerequisites:**
  - Human operator approval.
- **Ordered steps (human-executed only):**
  1. Inspect publisher logs (read-only).
  2. With approval, restart publisher only if confirmed faulty.
- **Risks & mitigations:**
  - Crash loop on restart → Inspect logs first.
- **Validation checks (`read_only: true`):**
  - [ ] `GET /api/v1/pipeline/health` — success criteria: publisher_probe.status==healthy and outbox pending drains.
- **Rollback conditions:**
  - Repeated crash or rising failure counts.
- **Proposed rollback procedure:**
  1. Stop restarted publisher and escalate; outbox entries remain durable.

## Human Review Decision (Local-Only)

- **Decision:** Revision requested (`revision_requested`)
- **Persistence:** `local_only` (browser storage only — not persisted to backend server)
- **Recorded at:** Dec 29, 2026, 13:58:58 UTC (`2026-12-29T13:58:58.686Z`)
- **Reviewer comment:** Please attach publisher logs and verify that pending rows drain.
- **Boundary:** Approval records a human decision only. CausalChain does not execute fixes, apply changes, restart workers, or modify investigated infrastructure.

## Alert & Model Provenance

- **Alert ID:** `af969e15-86b7-4223-9356-16a6ed9df9b4`
- **Alert type:** `STALE_TRACKING`
- **Alert source:** `operator-console`
- **Alert summary:** Tracking status has not progressed as expected for this shipment.
- **Alert triggered:** Dec 29, 2026, 13:58:18 UTC (`2026-12-29T13:58:18.873000Z`)
- **Alert last seen sequence:** `null`
- **Alert expected max age (s):** `null`
- **Accepted provider/model:** `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`
- **Total deadline:** `60s`
- **Elapsed time:** `11,039.21 ms`
- **Token usage:** prompt=`4376`, completion=`538`, total=`4914`
- **Provider attempts:**
  - `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `accepted` (error_code=`null`, tokens(prompt=`4376`, completion=`538`, total=`4914`)) — `8,394.27 ms`
- **Tool calls:**
  - `get_tracking_evidence` args=`{"tracking_id":"CC-DEL-57063"}` → `ev-1` (`available`) — `86.72 ms`
  - `get_pipeline_health` args=`{}` → `ev-2` (`available`) — `2,553.84 ms`

## Safety Boundary

- Read-only tools only: `true`
- Database credentials exposed to model: `false`
- Automatic remediation performed: `false`
- Untrusted evidence isolated: `true`
- Allowed tools: `get_tracking_evidence`, `get_pipeline_health`
