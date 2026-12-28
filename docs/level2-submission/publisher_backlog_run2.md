# CausalChain Review Package — CC-L2B-85672

## Identification

- **Tracking ID:** `CC-L2B-85672`
- **Shipment ID:** `cba74d93-2997-4341-a05e-8d1fe1e1dfe1`
- **Investigation ID:** `8967536b-1859-4d72-93c0-444b8e96af82`
- **Schema version:** `2`
- **Classification:** Incident
- **Severity:** High
- **Failure domain:** outbox_publication
- **Confidence:** medium — HTTP probe failure matches trailing projection lag.
- **Diagnosis basis:** `observed_probe_failure`
- **Outcome:** Incident (outbox_publication)
- **Approval package ID:** `deee385c-4e95-4e5c-a558-4a957a0b391a` (`pending_review`, execution_allowed=`false`)

## Observation Times (UTC)

- **Alert triggered:** Dec 28, 2026, 15:22:06 UTC (`2026-12-28T15:22:06.369000Z`)
- **Report generated:** Dec 28, 2026, 15:22:27 UTC (`2026-12-28T15:22:27.828621Z`)
- **Evidence ev-1:** observed Dec 28, 2026, 15:22:06 UTC (`2026-12-28T15:22:06.403286Z`); collected Dec 28, 2026, 15:22:06 UTC (`2026-12-28T15:22:06.405774Z`)
- **Evidence ev-2:** observed Dec 28, 2026, 15:22:08 UTC (`2026-12-28T15:22:08.191971Z`); collected Dec 28, 2026, 15:22:08 UTC (`2026-12-28T15:22:08.196742Z`)

## Findings

- **Root cause:** Publisher probe failed across the outbox publication boundary; process exit is unconfirmed.

- **Detection rationale:** Accepted event trails in projection while publisher probe is unavailable and outbox status is PENDING.

- **[Observed] f-1** (`ev-1`): Accepted sequence 2 is ahead of projected sequence 1 (lag=1 event, projection_caught_up=false). Outbox status is PENDING.
  - `ev-1:data.comparison.accepted_sequence` = `2`
  - `ev-1:data.comparison.projected_sequence` = `1`
  - `ev-1:data.comparison.projection_lag_events` = `1`
  - `ev-1:data.comparison.projection_caught_up` = `false`
  - `ev-1:data.accepted.outbox.status` = `"PENDING"`
- **[Observed] f-2** (`ev-2`): Independent pipeline health observed worker_probe=healthy (error=None), publisher_probe=unavailable (error=unreachable), outbox_pending=1.
  - `ev-2:data.worker_probe.status` = `"healthy"`
  - `ev-2:data.worker_probe.error` = `null`
  - `ev-2:data.publisher_probe.status` = `"unavailable"`
  - `ev-2:data.publisher_probe.error` = `"unreachable"`
  - `ev-2:data.outbox.pending_count` = `1`

## Cited Evidence

- **ev-1** — status: `available` (HTTP 200) · tool: `get_tracking_evidence` · target: `/api/v1/tracking/CC-L2B-85672/evidence`
  - Observed: Dec 28, 2026, 15:22:06 UTC (`2026-12-28T15:22:06.403286Z`)
  - Collected: Dec 28, 2026, 15:22:06 UTC (`2026-12-28T15:22:06.405774Z`)
  - Accepted scan: #2 · PICKED_UP · BOM (occurred Dec 28, 2026, 15:21:27 UTC (`2026-12-28T15:21:27.499000Z`))
  - Outbox status: PENDING
  - Projected scan: #1 · SHIPMENT_CREATED · BOM (projected Dec 28, 2026, 15:21:26 UTC (`2026-12-28T15:21:26.085059Z`))
  - Comparison: accepted_sequence=2, projected_sequence=1, projection_lag_events=1, projection_caught_up=false
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=0, consumers=1
- **ev-2** — status: `available` (HTTP 200) · tool: `get_pipeline_health` · target: `/api/v1/pipeline/health`
  - Observed: Dec 28, 2026, 15:22:08 UTC (`2026-12-28T15:22:08.191971Z`)
  - Collected: Dec 28, 2026, 15:22:08 UTC (`2026-12-28T15:22:08.196742Z`)
  - Outbox: pending_count=1, oldest_pending_age_seconds=38.912, failed_count=0
  - Projections: total_shipments=18, projected_shipments=18, latest_projected_at=2026-12-28T15:21:26.085059Z
  - Worker probe: status=healthy, http_status=200, error=null
  - Publisher probe: status=unavailable, http_status=null, error=unreachable
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=0, consumers=1

## Unresolved Explanations & Uncertainty

- **alt-1** (`ev-2`): Publisher may be unreachable due to network or DNS issue rather than exit.
  - Why not proven: HTTP probes do not expose container exit codes.
  - Required evidence: Container runtime status and publisher logs.

**Missing evidence:**

- Container runtime status and publisher logs.

**Uncertainty & missing evidence:**

- HTTP probe failure cannot confirm process stoppage.
- outbox-publisher probe returned unavailable (unreachable); timeout, DNS, or network failures cannot independently prove process stoppage.

## Remediation Proposal

- Proposed remediation requires explicit human approval outside CausalChain. execution_allowed=false.
- **Status:** `proposed`
- **Proposed remediation:** Inspect logs; with approval, restart if faulty.
- **Justification:** Probe failure coincides with the observed outbox boundary.
- **Expected impact:** Brief pause as pending outbox entries drain.
- **Affected components:** `publisher-probe`
- **Prerequisites:**
  - Human operator approval.
- **Ordered steps (human-executed only):**
  1. Inspect publisher logs (read-only).
  2. With approval, restart publisher only if confirmed faulty.
- **Risks & mitigations:**
  - Crash loop on restart. → Inspect logs first.
- **Validation checks (`read_only: true`):**
  - [ ] `GET /api/v1/pipeline/health` — success criteria: publisher_probe.status==healthy and outbox.pending_count==0 or outbox.status==PUBLISHED
- **Rollback conditions:**
  - Repeated crash or rising failure counts.
- **Proposed rollback procedure:**
  1. Stop restarted publisher and escalate; outbox entries remain durable.

## Human Review Decision (Local-Only)

- **Decision:** Rejected recommendation (`rejected`)
- **Persistence:** `local_only` (browser storage only — not persisted to backend server)
- **Recorded at:** Dec 28, 2026, 15:22:28 UTC (`2026-12-28T15:22:28.335Z`)
- **Reviewer comment:** Second publisher check complete; rejecting restart until logs are reviewed.
- **Boundary:** Approval records a human decision only. CausalChain does not execute fixes, apply changes, restart workers, or modify investigated infrastructure.

## Alert & Model Provenance

- **Alert ID:** `3897e2a1-943f-4248-8e13-5bc311d0c29b`
- **Alert type:** `STALE_TRACKING`
- **Alert source:** `operator-console`
- **Alert summary:** Tracking status has not progressed as expected for this shipment.
- **Alert triggered:** Dec 28, 2026, 15:22:06 UTC (`2026-12-28T15:22:06.369000Z`)
- **Alert last seen sequence:** `null`
- **Alert expected max age (s):** `null`
- **Accepted provider/model:** `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`
- **Total deadline:** `60s`
- **Elapsed time:** `21,448.1 ms`
- **Token usage:** prompt=`9377`, completion=`1227`, total=`10604`
- **Provider attempts:**
  - `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `failed` (error_code=`validation_check_domain_mismatch`, tokens(prompt=`4382`, completion=`537`, total=`4919`)) — `7,120.47 ms`
  - `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `accepted` (error_code=`null`, tokens(prompt=`4995`, completion=`690`, total=`5685`)) — `12,510.38 ms`
- **Tool calls:**
  - `get_tracking_evidence` args=`{"tracking_id":"CC-L2B-85672"}` → `ev-1` (`available`) — `25.24 ms`
  - `get_pipeline_health` args=`{}` → `ev-2` (`available`) — `1,790.78 ms`

## Safety Boundary

- Read-only tools only: `true`
- Database credentials exposed to model: `false`
- Automatic remediation performed: `false`
- Untrusted evidence isolated: `true`
- Allowed tools: `get_tracking_evidence`, `get_pipeline_health`
