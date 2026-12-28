# Level 2 Model, Tool & Token Usage Declaration

Retained live Level 2 usage below covers all **6 audited HTTP `200` investigations** produced on frozen backend runtime **`c766cea20b94271360943231caa94dc8f5e09617`** (PR #15) paired with frontend PR #14 **`52828fd6fe0cf099bdccd7d840ea38cef8172f85`**, using **`nvidia_nemotron` / `nvidia/nemotron-3.5-lightning-30b-a3b`** (`disable_thinking=True`, `json_mode=True`, `max_tokens=1600`, fallback disabled, `total_timeout_seconds=60.0`). Every attempt returned integer token counts (`tokens_reported: true` on all 6 reports).

Level 1 retained usage remains separately documented in [`../submission/usage.md`](../submission/usage.md) (`3` accepted provider attempts, `4` read-only lookups, unrecorded token counts).

## 1. Retained Live Level 2 Usage Totals (`c766cea` + `52828fd`)

| Metric | Value | Notes |
| --- | --- | --- |
| Retained live Level 2 reports | **`6`** (`6/6 HTTP 200`) | Audited via `scripts/audit_level2_evidence.py` (`6/6 ok: true`, zero errors/warnings). Illustrative fixtures in `docs/level2-examples/` are excluded. |
| Accepted provider attempts | **`6`** | One accepted synthesis call per retained report. |
| Failed / repaired provider attempts | **`2`** | Turn 1 `validation_check_domain_mismatch` on `B1` (`4,926` tokens) and `B2` (`4,919` tokens); both repaired cleanly on Turn 2. Included in totals below. |
| Total model calls | **`8`** | `6` accepted + `2` repaired (`1+1+2+2+1+1`). Zero extra model calls on Markdown export. |
| Read-only evidence tool calls | **`11`** | `6` `get_tracking_evidence` + `5` `get_pipeline_health` (`D` skips `get_pipeline_health` on `404 not_found`). |
| Prompt tokens | **`30,951`** | Exact sum across all 8 model calls (`tokens_reported: true` on 6/6 reports). |
| Completion tokens | **`3,851`** | Exact sum across all 8 model calls (`tokens_reported: true` on 6/6 reports). |
| Total tokens | **`34,802`** | `30,951 + 3,851 = 34,802` across all 8 model calls. |
| Provider billed cost / snapshot revisions | **Unrecorded** | Not exposed in OpenAI-compatible response payloads. |
| Development-assistant tokens | **Unrecorded** | Not tracked by repository runtime. |

## 2. Per-Run Breakdown (`c766cea` + `52828fd`)

| Run | Tracking ID | Report | Attempts | Tool Calls | `elapsed_ms` | `prompt_tokens` | `completion_tokens` | `total_tokens` | `tokens_reported` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **C1** | `CC-L2A-48345` | [`recovered_run1.json`](./recovered_run1.json) | `1` | `2` | `6,029.63` | `3,145` | `278` | `3,423` | `true` |
| **C2** | `CC-L2A-48345` | [`recovered_run2.json`](./recovered_run2.json) | `1` | `2` | `9,378.46` | `3,146` | `241` | `3,387` | `true` |
| **B1** | `CC-L2B-85672` | [`publisher_backlog_run1.json`](./publisher_backlog_run1.json) | `2` *(1 repair)* | `2` | `27,962.55` | `9,373` | `1,219` | `10,592` | `true` |
| **B2** | `CC-L2B-85672` | [`publisher_backlog_run2.json`](./publisher_backlog_run2.json) | `2` *(1 repair)* | `2` | `21,448.10` | `9,377` | `1,227` | `10,604` | `true` |
| **A** | `CC-L2A-52603` | [`worker_probe_failure.json`](./worker_probe_failure.json) | `1` | `2` | `18,597.38` | `4,415` | `664` | `5,079` | `true` |
| **D** | `CC-L2D-MISS-5572` | [`insufficient_evidence.json`](./insufficient_evidence.json) | `1` | `1` | `10,636.80` | `1,495` | `222` | `1,717` | `true` |
| **Total** | — | **6 audited packages** | **`8`** | **`11`** | — | **`30,951`** | **`3,851`** | **`34,802`** | **6/6 `true`** |

### Prompt-Size Optimization Impact (`d5ae7a1` Withheld-Only Prompt)

- **`C1` / `C2` (`false_alarm`):** `3,145` / `3,146` prompt tokens (`3,423` / `3,387` total) on `c766cea` vs `4,577` total on `7b0ce64` (`C2` previously failed after `4,779 + 5,427 = 10,206` tokens).
- **`D` (`inconclusive`, unknown ID):** `1,495` prompt tokens (`1,717` total) on `c766cea` vs `2,991` total on `7b0ce64` and `13,820` total on pre-optimization `19766ed`.

## 3. Earlier Development Runs (Excluded from Totals Above)

Earlier iterations (`b29e9e6` through `0b0528c`) are preserved separately in [`traces.md`](./traces.md) and **excluded** from the `34,802` retained total above. Known prior recorded subtotals include: `19766ed` `D` (`13,820`), `9141e7c` 5 successful reports (`27,355`, excluding failed `C`), and `7b0ce64` 4 successful reports (`17,486`) plus failed `C2` (`4,779 + 5,427 = 10,206`). Earlier timed-out/rejected calls where provider responses lacked usage payloads remain disclosed as **unrecorded** in [`traces.md`](./traces.md).

## 4. Accounting Rules Enforced in Code

`services/investigator/app/llm_client.py` and `app/investigator_v2.py` enforce strict honesty:

1. `TokenUsage` reads optional `usage.{prompt_tokens,completion_tokens,total_tokens}` from OpenAI-compatible responses, rejecting `bool`, negative numbers, and non-integers.
2. Across multiple turns inside one provider attempt, a field is summed only when **every** turn reported an integer count; otherwise that field is `null`.
3. Across multiple attempts (e.g., repair retry or primary failover), `UsageMetadataV2` sets `tokens_reported: true` and computes aggregate totals **only** when **every** attempt (including failed/timed-out attempts) reported integer counts. Otherwise all three totals stay `null` and `tokens_reported` is `false`.
4. Missing usage is **never** coerced to `0`.
5. Each counter (`prompt_tokens`, `completion_tokens`, `total_tokens`) is preserved verbatim without enforcing `total_tokens == prompt_tokens + completion_tokens`, because thinking-capable providers (such as Gemini's OpenAI-compatible endpoint) count internal reasoning/thinking tokens inside `total_tokens` while excluding them from `completion_tokens`.
