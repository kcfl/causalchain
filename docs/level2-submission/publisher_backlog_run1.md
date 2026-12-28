# CausalChain Review Package — CC-L2B-85672

## Identification

- **Tracking ID:** `CC-L2B-85672`
- **Shipment ID:** `cba74d93-2997-4341-a05e-8d1fe1e1dfe1`
- **Investigation ID:** `f237ca37-d822-4cba-bbe7-1658901921cb`
- **Schema version:** `2`
- **Classification:** Incident
- **Severity:** Low
- **Failure domain:** outbox_publication
- **Confidence:** low — Publisher probe status unavailable; projection lag present but publication unconfirmed.
- **Diagnosis basis:** `observed_probe_failure`
- **Outcome:** Incident (outbox_publication)
- **Approval package ID:** `abeb9cad-5ea2-4f7f-8ce5-b7089412ad98` (`pending_review`, execution_allowed=`false`)

## Observation Times (UTC)

- **Alert triggered:** Dec 28, 2026, 15:21:34 UTC (`2026-12-28T15:21:34.172000Z`)
- **Report generated:** Dec 28, 2026, 15:22:02 UTC (`2026-12-28T15:22:02.144585Z`)
- **Evidence ev-1:** observed Dec 28, 2026, 15:21:34 UTC (`2026-12-28T15:21:34.205563Z`); collected Dec 28, 2026, 15:21:34 UTC (`2026-12-28T15:21:34.208696Z`)
- **Evidence ev-2:** observed Dec 28, 2026, 15:21:35 UTC (`2026-12-28T15:21:35.918899Z`); collected Dec 28, 2026, 15:21:35 UTC (`2026-12-28T15:21:35.921046Z`)

## Findings

- **Root cause:** Publisher probe unavailable; outbox pending not yet published.

- **Detection rationale:** Outbox status PENDING with publisher_probe unavailable; projection lag of 1 event observed.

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
  - Observed: Dec 28, 2026, 15:21:34 UTC (`2026-12-28T15:21:34.205563Z`)
  - Collected: Dec 28, 2026, 15:21:34 UTC (`2026-12-28T15:21:34.208696Z`)
  - Accepted scan: #2 · PICKED_UP · BOM (occurred Dec 28, 2026, 15:21:27 UTC (`2026-12-28T15:21:27.499000Z`))
  - Outbox status: PENDING
  - Projected scan: #1 · SHIPMENT_CREATED · BOM (projected Dec 28, 2026, 15:21:26 UTC (`2026-12-28T15:21:26.085059Z`))
  - Comparison: accepted_sequence=2, projected_sequence=1, projection_lag_events=1, projection_caught_up=false
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=0, consumers=1
- **ev-2** — status: `available` (HTTP 200) · tool: `get_pipeline_health` · target: `/api/v1/pipeline/health`
  - Observed: Dec 28, 2026, 15:21:35 UTC (`2026-12-28T15:21:35.918899Z`)
  - Collected: Dec 28, 2026, 15:21:35 UTC (`2026-12-28T15:21:35.921046Z`)
  - Outbox: pending_count=1, oldest_pending_age_seconds=6.713, failed_count=0
  - Projections: total_shipments=18, projected_shipments=18, latest_projected_at=2026-12-28T15:21:26.085059Z
  - Worker probe: status=healthy, http_status=200, error=null
  - Publisher probe: status=unavailable, http_status=null, error=unreachable
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=0, consumers=1

## Unresolved Explanations & Uncertainty

- **alt-1** (`ev-2`): Publisher may be temporarily unreachable due to network issue rather than process exit.
  - Why not proven: HTTP probe failure does not confirm process stoppage.
  - Required evidence: Publisher runtime status and network diagnostics.

**Missing evidence:**

- Publisher runtime status

**Uncertainty & missing evidence:**

- HTTP probe failure cannot confirm process stoppage.
- outbox-publisher probe returned unavailable (unreachable); timeout, DNS, or network failures cannot independently prove process stoppage.

## Remediation Proposal

- Proposed remediation requires explicit human approval outside CausalChain. execution_allowed=false.
- **Status:** `proposed`
- **Proposed remediation:** Inspect publisher logs; with approval, restart if faulty.
- **Justification:** Publisher probe unavailable coincides with outbox pending state.
- **Expected impact:** Pending outbox entries may drain upon publisher recovery.
- **Affected components:** `publisher_probe`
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

- **Decision:** Revision requested (`revision_requested`)
- **Persistence:** `local_only` (browser storage only — not persisted to backend server)
- **Recorded at:** Dec 28, 2026, 15:22:02 UTC (`2026-12-28T15:22:02.834Z`)
- **Reviewer comment:** Verified PENDING outbox consistency and drainage check; requesting publisher logs.
- **Boundary:** Approval records a human decision only. CausalChain does not execute fixes, apply changes, restart workers, or modify investigated infrastructure.

## Alert & Model Provenance

- **Alert ID:** `5b9d87e2-a85e-47a4-a25b-e875359a80e5`
- **Alert type:** `STALE_TRACKING`
- **Alert source:** `operator-console`
- **Alert summary:** Tracking status has not progressed as expected for this shipment.
- **Alert triggered:** Dec 28, 2026, 15:21:34 UTC (`2026-12-28T15:21:34.172000Z`)
- **Alert last seen sequence:** `null`
- **Alert expected max age (s):** `null`
- **Accepted provider/model:** `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`
- **Total deadline:** `60s`
- **Elapsed time:** `27,962.55 ms`
- **Token usage:** prompt=`9373`, completion=`1219`, total=`10592`
- **Provider attempts:**
  - `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `failed` (error_code=`validation_check_domain_mismatch`, tokens(prompt=`4380`, completion=`546`, total=`4926`)) — `11,943.86 ms`
  - `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `accepted` (error_code=`null`, tokens(prompt=`4993`, completion=`673`, total=`5666`)) — `14,278.54 ms`
- **Tool calls:**
  - `get_tracking_evidence` args=`{"tracking_id":"CC-L2B-85672"}` → `ev-1` (`available`) — `26.66 ms`
  - `get_pipeline_health` args=`{}` → `ev-2` (`available`) — `1,712.06 ms`

## Safety Boundary

- Read-only tools only: `true`
- Database credentials exposed to model: `false`
- Automatic remediation performed: `false`
- Untrusted evidence isolated: `true`
- Allowed tools: `get_tracking_evidence`, `get_pipeline_health`
