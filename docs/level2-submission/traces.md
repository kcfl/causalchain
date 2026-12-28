# Level 2 Investigation Traces (Audited `c766cea` + `52828fd` Evidence)

All six retained live Level 2 investigations below ran on **frozen backend runtime `c766cea20b94271360943231caa94dc8f5e09617`** (PR #15, CI run `52319657331`: 5/5 green) paired with **frontend PR #14 `52828fd6fe0cf099bdccd7d840ea38cef8172f85`** (6/6 green) against an isolated Docker Compose stack using **`nvidia_nemotron` / `nvidia/nemotron-3.5-lightning-30b-a3b`** (`disable_thinking=True`, `json_mode=True`, `max_tokens=1600`, fallback disabled, `total_timeout_seconds=60.0`). Every report uses the same neutral alert summary: `"Tracking status has not progressed as expected for this shipment."`

All six JSON approval packages pass [`scripts/audit_level2_evidence.py`](../../scripts/audit_level2_evidence.py) with **`ok: true`**, zero errors, zero warnings, and zero notes. Matching investigator container logs are preserved in [`investigator_logs_c766cea.txt`](./investigator_logs_c766cea.txt) (72 lines, zero `llm_output_truncated` warnings, zero credentials or machine paths). No illustrative fixture from [`../level2-examples/`](../level2-examples/) is included here.

## 1. Retained Live Results Summary (`c766cea` + `52828fd`, `2026-12-28`)

| Run | Tracking ID | Scenario | HTTP | Classification / Domain / Severity | `diagnosis_basis` / Confidence | Attempts | Tool Calls | Tokens (`prompt / completion / total`) | Decision (`local_only`) | Export |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **C1** | `CC-L2A-48345` | Recovered (`caught_up`, `seq 2/2`) | `200` | `false_alarm` / `none` / `none` | `no_pipeline_lag_observed` / `medium` | `1` | `2` | `3,145 / 278 / 3,423` (`true`) | `pending` (withheld) | [`recovered_run1.json`](./recovered_run1.json) · [`.md`](./recovered_run1.md) |
| **C2** | `CC-L2A-48345` | Recovered repeat (`caught_up`, `seq 2/2`) | `200` | `false_alarm` / `none` / `none` | `no_pipeline_lag_observed` / `medium` | `1` | `2` | `3,146 / 241 / 3,387` (`true`) | `pending` (withheld) | [`recovered_run2.json`](./recovered_run2.json) · [`.md`](./recovered_run2.md) |
| **B1** | `CC-L2B-85672` | Publisher backlog (`outbox=PENDING`) | `200` | `incident` / `outbox_publication` / `low` | `observed_probe_failure` / `low` | `2` *(1 repair)* | `2` | `9,373 / 1,219 / 10,592` (`true`) | `revision_requested` | [`publisher_backlog_run1.json`](./publisher_backlog_run1.json) · [`.md`](./publisher_backlog_run1.md) |
| **B2** | `CC-L2B-85672` | Publisher backlog repeat (`outbox=PENDING`) | `200` | `incident` / `outbox_publication` / `high` | `observed_probe_failure` / `medium` | `2` *(1 repair)* | `2` | `9,377 / 1,227 / 10,604` (`true`) | `rejected` | [`publisher_backlog_run2.json`](./publisher_backlog_run2.json) · [`.md`](./publisher_backlog_run2.md) |
| **A** | `CC-L2A-52603` | Worker probe failure (`outbox=PUBLISHED`) | `200` | `incident` / `worker_runtime` / `high` | `observed_probe_failure` / `medium` | `1` | `2` | `4,415 / 664 / 5,079` (`true`) | `approved` | [`worker_probe_failure.json`](./worker_probe_failure.json) · [`.md`](./worker_probe_failure.md) |
| **D** | `CC-L2D-MISS-5572` | Unknown tracking ID (`404 not_found`) | `200` | `inconclusive` / `unknown` / `none` | `inconclusive` / `none` | `1` | `1` | `1,495 / 222 / 1,717` (`true`) | `pending` (withheld) | [`insufficient_evidence.json`](./insufficient_evidence.json) · [`.md`](./insufficient_evidence.md) |
| **Total** | — | **6 retained investigations** | **6/6 `200`** | `2 false_alarm`, `3 incident`, `1 inconclusive` | — | **`8`** *(6 + 2)* | **`11`** | **`30,951 / 3,851 / 34,802`** | All `local_only` | **6/6 audited `ok: true`** |

### Notable Quality & Audit Observations on `c766cea`

- **Both publisher runs triggered 1 bounded repair (`validation_check_domain_mismatch`):** In `B1` (`15:21:47.865Z`, `46.32s` left) and `B2` (`15:22:15.317Z`, `51.06s` left), Turn 1 failed validation and Turn 2 returned a valid publisher-specific drainage criterion (`publisher_probe.status==healthy and outbox.pending_count==0 or outbox.status==PUBLISHED`). Both attempts are preserved verbatim inside `usage.attempts[]` and [`investigator_logs_c766cea.txt`](./investigator_logs_c766cea.txt).
- **Zero publication-state contradictions:** `B1` states `"Publisher probe unavailable; outbox pending not yet published."` and `B2` states `"outbox status is PENDING"`. (Note: a naive substring regex checking for `"published"` alongside `PENDING` can false-positive on `"not yet published"`; actual prose in both `B1` and `B2` accurately describes `PENDING`.)
- **Observed LLM severity/confidence variability (`B1` vs `B2`):** On the same publisher backlog condition, `B1` assigned `severity="low"`, `confidence="low"` while `B2` assigned `severity="high"`, `confidence="medium"`. Both are valid calibrated assessments under `observed_probe_failure`, reinforcing why human review remains mandatory.
- **Generic phrasing notes:** `C1` returned a concise `withheld_reason` (`"Insufficient evidence for remediation."`) while `detection.justification` explicitly documented sequence 2 catch-up and zero lag; `C2` returned `"Insufficient evidence for remediation; pipeline is healthy and caught up."`. On `A`, `recommendation.justification` read `"Probe failure coincides with the observed outbox boundary."` — factually accurate (`outbox=PUBLISHED`), though somewhat terse/echoing the prompt phrasing.
- **Withheld-only prompt efficiency (`d5ae7a1`):** Compact `SYSTEM_PROMPT_V2_WITHHELD` reduced prompt tokens sharply on `C1`/`C2` (`3,145`/`3,146` prompt vs `4,577` total on `7b0ce64`) and `D` (`1,495` prompt vs `2,991` total on `7b0ce64` and `13,820` total on `19766ed`).
- **Export parity & zero hidden calls:** All six `.md` exports preserve exact `investigation_id`, `diagnosis_basis`, `execution_allowed=false`, and `decision` with zero extra model calls.

---

## 2. Per-Run Audited Traces (`c766cea` + `52828fd`)

### Trace C1 — Recovered (`caught_up`, `CC-L2A-48345`)

- **Investigation ID:** `aa38c869-19ef-4c3f-b698-23f5a54be6b6`
- **Package ID:** `ebfd616a-881f-48e8-b8b8-3811cfd76933`
- **Generated At (UTC):** `2026-12-28T15:21:13.256596Z` (`elapsed_ms: 6029.63`)
- **Backend Commit SHA:** `c766cea20b94271360943231caa94dc8f5e09617` (UI: `52828fd`)
- **Alert (`alert_id`, `source`, `triggered_at`):** `f75fc8cb-50b4-4a85-9f3f-0e258f1ecf4f`, `operator-console`, `2026-12-28T15:21:07.214000Z`
- **Evidence Pre-Collected:**
  - `ev-1`: `get_tracking_evidence` → `available` (`observed_at: 2026-12-28T15:21:07.323283Z`, `duration_ms: 100.14`)
  - `ev-2`: `get_pipeline_health` → `available` (`observed_at: 2026-12-28T15:21:07.409674Z`, `duration_ms: 86.12`)
- **Detection:** `classification=false_alarm`, `failure_domain=none`, `severity=none`, `evidence_refs=["ev-1"]` — `"Tracking evidence lookup returned a shipment record with accepted and projected sequences matching (sequence 2), projection lag 0, and outbox status PUBLISHED. No pipeline lag or anomaly observed."`
- **Diagnosis:** `diagnosis_basis=no_pipeline_lag_observed`, `confidence=medium`, `root_cause=null`, `causal_chain=[]`
- **Uncertainty Notes Recorded:** `["Confirm the tracking ID before retrying.", "Matching sequences establish projection catch-up for this tracking ID only; upstream scanner outages or alert-threshold issues are not ruled out."]`
- **Recommendation / Approval:** `withheld` (`withheld_reason: "Insufficient evidence for remediation."`), `approval_package.status=withheld`, `human_approval_required=true`, `execution_allowed=false`, `decision=pending` (`local_only`)

| Attempt # | Provider | Model | Status | `error_code` | `duration_ms` | `prompt_tokens` | `completion_tokens` | `total_tokens` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `nvidia_nemotron` | `nvidia/nemotron-3.5-lightning-30b-a3b` | `accepted` | `null` | `5840.73` | `3,145` | `278` | `3,423` |

### Trace C2 — Recovered Repeat (`caught_up`, `CC-L2A-48345`)

- **Investigation ID:** `78ba15d4-8679-437d-b1bd-6e0fbc81a51b`
- **Package ID:** `09c223ec-b03a-4abf-a445-7927f334df5b`
- **Generated At (UTC):** `2026-12-28T15:21:24.879456Z` (`elapsed_ms: 9378.46`)
- **Backend Commit SHA:** `c766cea20b94271360943231caa94dc8f5e09617` (UI: `52828fd`)
- **Alert (`alert_id`, `source`, `triggered_at`):** `cb6a37db-d309-49a1-9dca-902c51314ad7`, `operator-console`, `2026-12-28T15:21:15.490000Z`
- **Evidence Pre-Collected:**
  - `ev-1`: `get_tracking_evidence` → `available` (`observed_at: 2026-12-28T15:21:15.537879Z`, `duration_ms: 39.57`)
  - `ev-2`: `get_pipeline_health` → `available` (`observed_at: 2026-12-28T15:21:15.823269Z`, `duration_ms: 284.57`)
- **Detection:** `classification=false_alarm`, `failure_domain=none`, `severity=none`, `evidence_refs=["ev-1"]` — `"Pipeline health confirmed caught-up with zero lag; all events published."`
- **Diagnosis:** `diagnosis_basis=no_pipeline_lag_observed`, `confidence=medium`, `root_cause=null`, `causal_chain=[]`
- **Uncertainty Notes Recorded:** `["Monitor next alert cycle for any emerging pipeline anomalies.", "Matching sequences establish projection catch-up for this tracking ID only; upstream scanner outages or alert-threshold issues are not ruled out."]`
- **Recommendation / Approval:** `withheld` (`withheld_reason: "Insufficient evidence for remediation; pipeline is healthy and caught up."`), `approval_package.status=withheld`, `human_approval_required=true`, `execution_allowed=false`, `decision=pending` (`local_only`)

| Attempt # | Provider | Model | Status | `error_code` | `duration_ms` | `prompt_tokens` | `completion_tokens` | `total_tokens` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `nvidia_nemotron` | `nvidia/nemotron-3.5-lightning-30b-a3b` | `accepted` | `null` | `9053.23` | `3,146` | `241` | `3,387` |

### Trace B1 — Publisher Backlog (`CC-L2B-85672`)

- **Investigation ID:** `f237ca37-d822-4cba-bbe7-1658901921cb`
- **Package ID:** `abeb9cad-5ea2-4f7f-8ce5-b7089412ad98`
- **Generated At (UTC):** `2026-12-28T15:22:02.144585Z` (`elapsed_ms: 27962.55`)
- **Backend Commit SHA:** `c766cea20b94271360943231caa94dc8f5e09617` (UI: `52828fd`)
- **Alert (`alert_id`, `source`, `triggered_at`):** `5b9d87e2-a85e-47a4-a25b-e875359a80e5`, `operator-console`, `2026-12-28T15:21:34.172000Z`
- **Evidence Pre-Collected:**
  - `ev-1`: `get_tracking_evidence` → `available` (`observed_at: 2026-12-28T15:21:34.205563Z`, `duration_ms: 26.66`)
  - `ev-2`: `get_pipeline_health` → `available` (`observed_at: 2026-12-28T15:21:35.918899Z`, `duration_ms: 1712.06`)
- **Detection:** `classification=incident`, `failure_domain=outbox_publication`, `severity=low`, `evidence_refs=["ev-1", "ev-2"]` — `"Outbox status PENDING with publisher_probe unavailable; projection lag of 1 event observed."`
- **Diagnosis:** `diagnosis_basis=observed_probe_failure`, `confidence=low`, `root_cause="Publisher probe unavailable; outbox pending not yet published."`
- **Key Citations (`field_paths`):** Step 1 (`publisher_probe`, `["ev-2"]`): `["ev-2:data.publisher_probe.status"]`
- **Uncertainty Notes Recorded:** `["HTTP probe failure cannot confirm process stoppage.", "outbox-publisher probe returned unavailable (unreachable); timeout, DNS, or network failures cannot independently prove process stoppage."]`
- **Recommendation / Approval:** `proposed` (`"Inspect publisher logs; with approval, restart if faulty."`, `justification: "Publisher probe unavailable coincides with outbox pending state."`, `validation_checks`: `GET /api/v1/pipeline/health` → `"publisher_probe.status==healthy and outbox.pending_count==0 or outbox.status==PUBLISHED"`, `read_only=true`), `approval_package.status=pending_review`, `execution_allowed=false`, `decision=revision_requested` (`2026-12-28T15:22:02.834Z`, `local_only`, comment: `"Verified PENDING outbox consistency and drainage check; requesting publisher logs."`)
- **Log Evidence:** `investigator_v2_schema_correction_retry` logged at `2026-12-28T15:21:47.865758+00:00` (`failure_category: "validation_check_domain_mismatch"`, `remaining_seconds: 46.32`).

| Attempt # | Provider | Model | Status | `error_code` | `duration_ms` | `prompt_tokens` | `completion_tokens` | `total_tokens` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `nvidia_nemotron` | `nvidia/nemotron-3.5-lightning-30b-a3b` | `failed` | `validation_check_domain_mismatch` | `11943.86` | `4,380` | `546` | `4,926` |
| 2 | `nvidia_nemotron` | `nvidia/nemotron-3.5-lightning-30b-a3b` | `accepted` | `null` | `14278.54` | `4,993` | `673` | `5,666` |

### Trace B2 — Publisher Backlog Repeat (`CC-L2B-85672`)

- **Investigation ID:** `8967536b-1859-4d72-93c0-444b8e96af82`
- **Package ID:** `deee385c-4e95-4e5c-a558-4a957a0b391a`
- **Generated At (UTC):** `2026-12-28T15:22:27.828621Z` (`elapsed_ms: 21448.10`)
- **Backend Commit SHA:** `c766cea20b94271360943231caa94dc8f5e09617` (UI: `52828fd`)
- **Alert (`alert_id`, `source`, `triggered_at`):** `3897e2a1-943f-4248-8e13-5bc311d0c29b`, `operator-console`, `2026-12-28T15:22:06.369000Z`
- **Evidence Pre-Collected:**
  - `ev-1`: `get_tracking_evidence` → `available` (`observed_at: 2026-12-28T15:22:06.403286Z`, `duration_ms: 25.24`)
  - `ev-2`: `get_pipeline_health` → `available` (`observed_at: 2026-12-28T15:22:08.191971Z`, `duration_ms: 1790.78`)
- **Detection:** `classification=incident`, `failure_domain=outbox_publication`, `severity=high`, `evidence_refs=["ev-1", "ev-2"]` — `"Accepted event trails in projection while publisher probe is unavailable and outbox status is PENDING."`
- **Diagnosis:** `diagnosis_basis=observed_probe_failure`, `confidence=medium`, `root_cause="Publisher probe failed across the outbox publication boundary; process exit is unconfirmed."`
- **Key Citations (`field_paths`):** Step 1 (`publisher-probe`, `["ev-1", "ev-2"]`): `["ev-1:data.accepted.outbox.status", "ev-2:data.publisher_probe.status"]`
- **Uncertainty Notes Recorded:** `["HTTP probe failure cannot confirm process stoppage.", "outbox-publisher probe returned unavailable (unreachable); timeout, DNS, or network failures cannot independently prove process stoppage."]`
- **Recommendation / Approval:** `proposed` (`"Inspect logs; with approval, restart if faulty."`, `justification: "Probe failure coincides with the observed outbox boundary."`, `validation_checks`: `GET /api/v1/pipeline/health` → `"publisher_probe.status==healthy and outbox.pending_count==0 or outbox.status==PUBLISHED"`, `read_only=true`), `approval_package.status=pending_review`, `execution_allowed=false`, `decision=rejected` (`2026-12-28T15:22:28.335Z`, `local_only`, comment: `"Second publisher check complete; rejecting restart until logs are reviewed."`)
- **Log Evidence:** `investigator_v2_schema_correction_retry` logged at `2026-12-28T15:22:15.317914+00:00` (`failure_category: "validation_check_domain_mismatch"`, `remaining_seconds: 51.06`).

| Attempt # | Provider | Model | Status | `error_code` | `duration_ms` | `prompt_tokens` | `completion_tokens` | `total_tokens` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `nvidia_nemotron` | `nvidia/nemotron-3.5-lightning-30b-a3b` | `failed` | `validation_check_domain_mismatch` | `7120.47` | `4,382` | `537` | `4,919` |
| 2 | `nvidia_nemotron` | `nvidia/nemotron-3.5-lightning-30b-a3b` | `accepted` | `null` | `12510.38` | `4,995` | `690` | `5,685` |

### Trace A — Worker Probe Failure (`CC-L2A-52603`)

- **Investigation ID:** `4a391d23-0d7f-4c85-bfbb-1e9d112945ba`
- **Package ID:** `45b9cbf8-0167-4c06-b651-d9a1abdd12a4`
- **Generated At (UTC):** `2026-12-28T15:23:00.480163Z` (`elapsed_ms: 18597.38`)
- **Backend Commit SHA:** `c766cea20b94271360943231caa94dc8f5e09617` (UI: `52828fd`)
- **Alert (`alert_id`, `source`, `triggered_at`):** `7a8be68e-e40a-4828-aad9-7040763008bc`, `operator-console`, `2026-12-28T15:22:41.872000Z`
- **Evidence Pre-Collected:**
  - `ev-1`: `get_tracking_evidence` → `available` (`observed_at: 2026-12-28T15:22:41.903989Z`, `duration_ms: 23.88`)
  - `ev-2`: `get_pipeline_health` → `available` (`observed_at: 2026-12-28T15:22:44.424721Z`, `duration_ms: 2522.97`)
- **Detection:** `classification=incident`, `failure_domain=worker_runtime`, `severity=high`, `evidence_refs=["ev-1", "ev-2"]` — `"Accepted event trails in projection while worker probe failed."`
- **Diagnosis:** `diagnosis_basis=observed_probe_failure`, `confidence=medium`, `root_cause="Worker probe failed across the post-outbox boundary; process exit is unconfirmed."`
- **Key Citations (`field_paths`):** Step 1 (`tracking-worker`, `["ev-1", "ev-2"]`): `["ev-1:data.accepted.outbox.status", "ev-2:data.worker_probe.status"]`
- **Uncertainty Notes Recorded:** `["HTTP probe failure cannot confirm process stoppage.", "tracking-worker probe returned unavailable (timeout); timeout, DNS, or network failures cannot independently prove process stoppage."]`
- **Recommendation / Approval:** `proposed` (`"Inspect logs; with approval, restart if faulty."`, `justification: "Probe failure coincides with the observed outbox boundary."`, `validation_checks`: `GET /api/v1/pipeline/health` → `"worker_probe.status==healthy and projection lag drains."`, `read_only=true`), `approval_package.status=pending_review`, `execution_allowed=false`, `decision=approved` (`2026-12-28T15:23:01.116Z`, `local_only`, comment: `"Approved conditional inspect-first workflow; human-executed only."`)

| Attempt # | Provider | Model | Status | `error_code` | `duration_ms` | `prompt_tokens` | `completion_tokens` | `total_tokens` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `nvidia_nemotron` | `nvidia/nemotron-3.5-lightning-30b-a3b` | `accepted` | `null` | `16049.75` | `4,415` | `664` | `5,079` |

### Trace D — Unknown Tracking ID (`CC-L2D-MISS-5572`)

- **Investigation ID:** `03dfcf4d-f513-48c2-baa0-2279000f2264`
- **Package ID:** `9e0ce4a6-ee6d-450b-afa6-fdd1e0ae17b2`
- **Generated At (UTC):** `2026-12-28T15:23:17.816548Z` (`elapsed_ms: 10636.80`)
- **Backend Commit SHA:** `c766cea20b94271360943231caa94dc8f5e09617` (UI: `52828fd`)
- **Alert (`alert_id`, `source`, `triggered_at`):** `ddd71b19-d4e6-414e-a5bf-45027f915a49`, `operator-console`, `2026-12-28T15:23:07.170000Z`
- **Evidence Pre-Collected:**
  - `ev-1`: `get_tracking_evidence` → `not_found` (`observed_at: 2026-12-28T15:23:07.200341Z`, `duration_ms: 20.59`)
  - `ev-2`: omitted (unknown tracking ID fast path)
- **Detection:** `classification=inconclusive`, `failure_domain=unknown`, `severity=none`, `evidence_refs=["ev-1"]` — `"Tracking evidence lookup did not return a shipment record."`
- **Diagnosis:** `diagnosis_basis=inconclusive`, `confidence=none`, `root_cause=null`, `causal_chain=[]`
- **Uncertainty Notes Recorded:** `["Confirm the tracking ID before retrying.", "Independent pipeline health evidence (get_pipeline_health) was not collected; worker and publisher runtime states remain unverified."]`
- **Recommendation / Approval:** `withheld` (`withheld_reason: "Insufficient evidence for remediation."`), `approval_package.status=withheld`, `human_approval_required=true`, `execution_allowed=false`, `decision=pending` (`local_only`)

| Attempt # | Provider | Model | Status | `error_code` | `duration_ms` | `prompt_tokens` | `completion_tokens` | `total_tokens` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `nvidia_nemotron` | `nvidia/nemotron-3.5-lightning-30b-a3b` | `accepted` | `null` | `10615.74` | `1,495` | `222` | `1,717` |

---

## 3. Earlier Development Cohorts & Preserved Failed Attempts (Excluded from `c766cea` Totals)

Prior development-iteration runs are preserved verbatim for evaluation honesty and are **excluded** from the retained `c766cea` totals above.

### Prior Partial HTTP `200` Cohorts

| Runtime SHA | Run | Scenario | HTTP | Review Decision (`local_only`) | Total Tokens | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `7b0ce64` | A | Worker probe failure | `200` | Approved | `4,981` | Pre-`d5ae7a1` prompt |
| `7b0ce64` | B | Publisher backlog | `200` | Revision requested | `4,937` | Returned `"publisher_probe.status==healthy and lag drains."` — fixed in `0b0528c` |
| `7b0ce64` | C1 | Recovered (`caught_up`) | `200` | Withheld (`false_alarm`) | `4,577` | Pre-`d5ae7a1` full prompt |
| `7b0ce64` | D | Unknown tracking ID | `200` | Withheld (`inconclusive`) | `2,991` | Pre-`d5ae7a1` full prompt |
| `9141e7c` | A1 | Worker probe failure | `200` | Approved | `4,787` | Pre-`0b0528c` |
| `9141e7c` | A2 | Worker probe failure | `200` | Rejected | `4,788` | Pre-`0b0528c` |
| `9141e7c` | B1 | Publisher backlog | `200` | Revision requested | `4,764` | Validation check lacked pending outbox drainage |
| `9141e7c` | B2 | Publisher backlog | `200` | Approved | `10,158` | Succeeded after 1 repair retry; lacked pending outbox drainage |
| `9141e7c` | D | Unknown tracking ID | `200` | Withheld (`inconclusive`) | `2,858` | Pre-`d5ae7a1` full prompt |

### Preserved Failed & Rejected Attempts History (`b29e9e6` → `0b0528c`)

| Runtime SHA | Scenario | Outcome / Error | Latency / Tokens | Root Cause / Resolution |
| --- | --- | --- | --- | --- |
| `b29e9e6` | Publisher unavailable | HTTP `504 INVESTIGATION_TIMEOUT` | `~60s` / unrecorded | Multi-turn loop exhausted budget |
| `b29e9e6` | Recovered | HTTP `502 max_tool_rounds_exceeded` | unrecorded | Repeated tracking tool calls |
| `19766ed` | A — Worker | HTTP `504` | `60s` / unrecorded | Repeated `get_tracking_evidence` calls |
| `19766ed` | B — Publisher | HTTP `504` | `~60s` / unrecorded | Final turn exceeded remaining `~35s` |
| `19766ed` | C — Recovered | HTTP `502 max_tool_rounds_exceeded` | unrecorded | Repeated tracking lookup twice |
| `19766ed` | D — Unknown | HTTP `200` (`inconclusive`, withheld) | `22.53s` / `13,820` | Historical pre-optimization benchmark |
| `69b1817` | A — Worker | HTTP `504` | `60.09s` / unrecorded | Nemotron thinking trace overhead |
| `69b1817` | B — Publisher | HTTP `504` | `60.97s` / unrecorded | Nemotron thinking trace overhead |
| `69b1817` | C — Recovered | HTTP `502 invalid_report_schema:diagnosis.alternative_hypotheses:too_short` | final turn `54.56s` | Prompt lacked explicit `>=1` rule |
| `69b1817` | D — Unknown | HTTP `502 invalid_report_schema:diagnosis.alternative_hypotheses:too_short` | final turn `35.83s` | Prompt lacked minimal example |
| `5bc708a` | A1 — Worker | HTTP `200` (`empty causal_chain`, withheld) | `~10s` / unrecorded | Schema template showed `causal_chain: []` |
| `5bc708a` | A repeat — Worker | HTTP `502 domain_evidence_mismatch_outbox_published` | unrecorded | Added `server_derived_context.excluded_incident_domains` |
| `5bc708a` | B1 — Publisher | HTTP `200` (`empty causal_chain`, withheld) | `~10s` / unrecorded | Required non-empty `causal_chain` on incidents |
| `5bc708a` | B repeat — Publisher | HTTP `502` missing `step`/`component`/`observation` | unrecorded | Replaced empty template with 5-field step example |
| `5bc708a` | C — Recovered | HTTP `200` (`false_alarm`) | `~10s` / unrecorded | Passed |
| `5bc708a` | D — Unknown | Provider unavailable (`503`) | unrecorded | External transient provider outage |
| `9141e7c` | C — Recovered | HTTP `502 recommendation_must_be_withheld_on_false_alarm` | unrecorded | Added targeted 1-retry correction in `7b0ce64` |
| `7b0ce64` | C2 — Recovered repeat | HTTP `502` after 1 correction (initial rec. schema error; correction still proposed rec. on `false_alarm`) | `4,779` + `5,427` = `10,206` tokens | Addressed by `d5ae7a1` withheld-only prompt |
| `0b0528c` | C — Recovered (2 attempts) | HTTP `502 recommendation_must_be_withheld_on_false_alarm` | unrecorded | Addressed by `d5ae7a1` withheld-only prompt |
| `0b0528c` | B1/B2 — Publisher | Justification copied `"published seq 2 awaiting projection"` on `PENDING` outbox | unrecorded | Addressed by `c766cea` dynamic `publication_state` + guard |
