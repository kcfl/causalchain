# Live investigation traces

The entries below follow the tool calls and field references returned by the service. Each Markdown example is the operator console download from the same investigation.

## Lagging

[JSON report](lagging.json) · [Downloaded Markdown](lagging.md)

Alert from operator-console — Tracking status has not progressed as expected for this shipment.

- `get_tracking_evidence(CC-PR10-LIVE-01)` returned `ev-1`, HTTP 200, `available`, in 36.66 ms.
- `get_tracking_evidence(CC-PR10-LIVE-01)` returned `ev-2`, HTTP 200, `available`, in 27.47 ms.

Accepted sequence 2 is ahead of projected sequence 1 (lag=1 event, projection_caught_up=false). Outbox status is PUBLISHED.

Field references: `ev-2:data.comparison.accepted_sequence`, `ev-2:data.comparison.projected_sequence`, `ev-2:data.comparison.projection_lag_events`, `ev-2:data.comparison.projection_caught_up`, `ev-2:data.accepted.outbox.status`.

Decision: `published_projection_trailing` / `outbox_published`.

Verify projection catch-up status and consumer group details (read-only)

Investigation requests after execution, opening the package, and export: 1, 1, 1.

## Recovered

[JSON report](recovered.json) · [Downloaded Markdown](recovered.md)

Alert from operator-console — Tracking status has not progressed as expected for this shipment.

- `get_tracking_evidence(CC-PR10-CAUGHT-02)` returned `ev-1`, HTTP 200, `available`, in 24.59 ms.

Accepted sequence 2 matches projected sequence 2 (projection_caught_up=true). Outbox status is PUBLISHED.

Field references: `ev-1:data.comparison.accepted_sequence`, `ev-1:data.comparison.projected_sequence`, `ev-1:data.comparison.projection_lag_events`, `ev-1:data.comparison.projection_caught_up`, `ev-1:data.accepted.outbox.status`.

Decision: `caught_up` / `projected`.

Review the stale-alert threshold and scanner logs (read-only).

Investigation requests after execution, opening the package, and export: 1, 1, 1.

## Unknown

[JSON report](unknown.json) · [Downloaded Markdown](unknown.md)

Alert from operator-console — Tracking status has not progressed as expected for this shipment.

- `get_tracking_evidence(CC-PR12-UNKNOWN-01)` returned `ev-1`, HTTP 404, `not_found`, in 20.69 ms.

Evidence source reported status=not_found (error_code=NOT_FOUND); sequence comparison is unavailable.

Field references: `ev-1:status`, `ev-1:error_code`, `ev-1:http_status`.

Decision: `insufficient_evidence` / `unknown`.

Verify the tracking ID and inspect scanner ingestion logs (read-only).

Investigation requests after execution, opening the package, and export: 1, 1, 1.

## Run history

The recovered shipment passed on retry after an earlier request returned `max_tool_rounds_exceeded`. Before PR #12, three unknown-ID runs failed (two stage mismatches and one tool-round limit). The published unknown-ID report passed on the first live request on the fix. The lagging and recovered IDs are different isolated test shipments.
