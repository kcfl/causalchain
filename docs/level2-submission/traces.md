# Level 2 Investigation Traces (Template)

> **No live Level 2 model-backed traces recorded yet.** Populate each section below verbatim from real `POST /api/v2/investigations` responses produced by an authorized configured provider. Do **not** populate from `docs/level2-examples/` fixtures.

## Run History Summary

| Run # | Date (UTC) | Tracking ID | Scenario | Provider / Model | Final Status | `diagnosis_basis` | Attempts | Tool Calls | Tokens (`tokens_reported`) | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| _TBD_ | _TBD_ | _TBD_ | Worker probe failure | _TBD_ | _Pending_ | _TBD_ | _TBD_ | _TBD_ | _Unrecorded_ | Supply from live run |
| _TBD_ | _TBD_ | _TBD_ | Publisher backlog | _TBD_ | _Pending_ | _TBD_ | _TBD_ | _TBD_ | _Unrecorded_ | Supply from live run |
| _TBD_ | _TBD_ | _TBD_ | Healthy worker lag | _TBD_ | _Pending_ | _TBD_ | _TBD_ | _TBD_ | _Unrecorded_ | Supply from live run |
| _TBD_ | _TBD_ | _TBD_ | Caught up (no anomaly) | _TBD_ | _Pending_ | _TBD_ | _TBD_ | _TBD_ | _Unrecorded_ | Supply from live run |
| _TBD_ | _TBD_ | _TBD_ | Unknown tracking ID | _TBD_ | _Pending_ | _TBD_ | _TBD_ | _TBD_ | _Unrecorded_ | Supply from live run |

## Per-Run Trace Template

Copy once per retained investigation (and also log earlier failed/rejected attempts in the Attempt History table):

### Trace `<N>` — `<scenario>` (`<tracking_id>`)

- **Investigation ID:** `<uuid>`
- **Package ID:** `<uuid>`
- **Backend Commit SHA:** `<full-sha>` (current PR #15 candidate: `5bc708a3fe9d74a25504127b4b4647b3b4d3d2df`)
- **Alert (`alert_id`, `source`, `triggered_at`):** `<values>`
- **Evidence Sources Pre-Collected:**
  - `ev-1`: `get_tracking_evidence` → HTTP `<status>` (`observed_at: <utc>`, `duration_ms: <ms>`)
  - `ev-2`: `get_pipeline_health` → HTTP `<status>` (`observed_at: <utc>`, `duration_ms: <ms>`; omitted on `not_found`/`unavailable` `ev-1`)
- **Detection:** `classification=<...>`, `failure_domain=<...>`, `severity=<...>`
- **Diagnosis:** `diagnosis_basis=<...>`, `confidence=<...>`, `root_cause=<string|null>`
- **Key Citations (`field_paths`):** `<list every ev-N:path used in causal_chain[], or [] if empty>`
- **Uncertainty Notes Recorded:** `<verbatim list>`
- **Recommendation / Approval:** `recommendation_status=<proposed|withheld>`, `approval_package.status=<pending_review|withheld>`, `execution_allowed=false`

#### Attempt History (Include Failed & Timed-Out Calls)

Note: on thinking-capable providers (e.g., Gemini), `total_tokens` may exceed `prompt_tokens + completion_tokens` because reasoning/thinking tokens are counted in `total_tokens` and excluded from `completion_tokens`. Record provider values verbatim.

| Attempt # | Provider | Model | Status | `error_code` | `duration_ms` | `prompt_tokens` | `completion_tokens` | `total_tokens` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `<provider>` | `<model>` | `<accepted/failed/timed_out>` | `<code|null>` | `<ms>` | `<int|null>` | `<int|null>` | `<int|null>` |

#### Earlier Failed / Rejected Requests Excluded from Retained JSON

Record any HTTP `502` (`INVALID_MODEL_OUTPUT`), `503` (`MODEL_UNAVAILABLE`), or `504` (`INVESTIGATION_TIMEOUT`) attempts executed during testing so judges see complete run honesty.
