# CausalChain Review Package — CC-PR10-LIVE-01

## Identification

- **Tracking ID:** `CC-PR10-LIVE-01`
- **Shipment ID:** `e7639641-1168-4fd7-801d-2fc6ee91037a`
- **Investigation ID:** `4b3b2818-332d-4d63-9870-dccb6848bbb2`
- **Outcome:** Published — projection trailing
- **Last observed stage:** `outbox_published`

## Observation Times (UTC)

- **Alert triggered:** Dec 23, 2026, 17:20:15 UTC (`2026-12-23T17:20:15.217000Z`)
- **Report generated:** Dec 23, 2026, 17:20:48 UTC (`2026-12-23T17:20:48.883929Z`)
- **Evidence ev-1:** observed Dec 23, 2026, 17:20:20 UTC (`2026-12-23T17:20:20.394207Z`); collected Dec 23, 2026, 17:20:20 UTC (`2026-12-23T17:20:20.396596Z`)
- **Evidence ev-2:** observed Dec 23, 2026, 17:20:29 UTC (`2026-12-23T17:20:29.138581Z`); collected Dec 23, 2026, 17:20:29 UTC (`2026-12-23T17:20:29.142027Z`)

## Findings

- **[Observed] f-1** (`ev-2`): Accepted sequence 2 is ahead of projected sequence 1 (lag=1 event, projection_caught_up=false). Outbox status is PUBLISHED.
  - `ev-2:data.comparison.accepted_sequence` = `2`
  - `ev-2:data.comparison.projected_sequence` = `1`
  - `ev-2:data.comparison.projection_lag_events` = `1`
  - `ev-2:data.comparison.projection_caught_up` = `false`
  - `ev-2:data.accepted.outbox.status` = `"PUBLISHED"`

## Cited Evidence

- **ev-1** — status: `available` (HTTP 200) · tool: `get_tracking_evidence` · target: `/api/v1/tracking/CC-PR10-LIVE-01/evidence`
  - Observed: Dec 23, 2026, 17:20:20 UTC (`2026-12-23T17:20:20.394207Z`)
  - Collected: Dec 23, 2026, 17:20:20 UTC (`2026-12-23T17:20:20.396596Z`)
  - Accepted scan: #2 · PICKED_UP · DEL (occurred Dec 23, 2026, 17:20:06 UTC (`2026-12-23T17:20:06Z`))
  - Outbox status: PUBLISHED (published Dec 23, 2026, 17:20:09 UTC (`2026-12-23T17:20:09.960145Z`))
  - Projected scan: #1 · SHIPMENT_CREATED · DEL (projected Dec 23, 2026, 17:20:07 UTC (`2026-12-23T17:20:07.171564Z`))
  - Comparison: accepted_sequence=2, projected_sequence=1, projection_lag_events=1, projection_caught_up=false
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=1, consumers=1
- **ev-2** — status: `available` (HTTP 200) · tool: `get_tracking_evidence` · target: `/api/v1/tracking/CC-PR10-LIVE-01/evidence`
  - Observed: Dec 23, 2026, 17:20:29 UTC (`2026-12-23T17:20:29.138581Z`)
  - Collected: Dec 23, 2026, 17:20:29 UTC (`2026-12-23T17:20:29.142027Z`)
  - Accepted scan: #2 · PICKED_UP · DEL (occurred Dec 23, 2026, 17:20:06 UTC (`2026-12-23T17:20:06Z`))
  - Outbox status: PUBLISHED (published Dec 23, 2026, 17:20:09 UTC (`2026-12-23T17:20:09.960145Z`))
  - Projected scan: #1 · SHIPMENT_CREATED · DEL (projected Dec 23, 2026, 17:20:07 UTC (`2026-12-23T17:20:07.171564Z`))
  - Comparison: accepted_sequence=2, projected_sequence=1, projection_lag_events=1, projection_caught_up=false
  - Redis consumer group (`consumer_group_wide`): status=available, pending_entries=0, lag=1, consumers=1

## Unresolved Explanations & Uncertainty

- **alt-1** (`ev-1`, `ev-2`): Redis consumer group lag of 1 may be contributing to delayed projection catch-up
  - Why not proven: Lag alone does not confirm root cause; outbox already PUBLISHED
  - Required evidence: Direct worker liveness logs or per-consumer offset details
- **alt-2** (`ev-1`, `ev-2`): No new physical scan occurred after the latest recorded event (sequence 2)
  - Why not proven: Evidence API omits upstream scanner logs and alert thresholds
  - Required evidence: Recent scanner ingestion logs and stale-alert configuration

**Uncertainty & missing evidence:**

- Redis consumer group lag of 1 is observed but not directly confirmed as the cause of stalled projection catch-up
- Upstream scanner activity and alert thresholds are not included in this evidence
- No direct tracking-worker liveness observation is included in the collected evidence; naming a stopped worker as the confirmed cause requires additional evidence.

## Next Read-Only Check (Verification Step)

- **Type:** Suggested verification step (`read_only: true`) — **not a remediation proposal**
- **Action:** Verify projection catch-up status and consumer group details (read-only)
- **Rationale:** Outbox is PUBLISHED but projection_caught_up is false; need to confirm whether lag is persistent or transient
- **Cited evidence:** `ev-1`, `ev-2`

## Remediation Proposal

- None — this read-only investigation suggests a verification step only and does not propose, approve, or execute any remediation.

## Alert & Model Provenance

- **Alert ID:** `31dc544f-d4d9-4ae9-ace5-968e6996d17b`
- **Alert type:** `STALE_TRACKING`
- **Alert source:** `operator-console`
- **Alert summary:** Tracking status has not progressed as expected for this shipment.
- **Alert triggered:** Dec 23, 2026, 17:20:15 UTC (`2026-12-23T17:20:15.217000Z`)
- **Alert last seen sequence:** `null`
- **Alert expected max age (s):** `null`
- **Accepted provider/model:** `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`
- **Total deadline:** `60s`
- **Elapsed time:** `33,655.76 ms`
- **Provider attempts:**
  - `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `accepted` (error_code=`null`) — `33,655.71 ms`
- **Tool calls:**
  - `get_tracking_evidence` args=`{"tracking_id":"CC-PR10-LIVE-01"}` → `ev-1` (`available`) — `36.66 ms`
  - `get_tracking_evidence` args=`{"tracking_id":"CC-PR10-LIVE-01"}` → `ev-2` (`available`) — `27.47 ms`

## Safety Boundary

- Read-only tools only: `true`
- Database credentials exposed to model: `false`
- Automatic remediation performed: `false`
- Allowed tools: `get_tracking_evidence`
