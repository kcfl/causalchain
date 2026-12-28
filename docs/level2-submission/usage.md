# Level 2 Model, Tool & Token Usage Declaration

> **Current status on Laptop B (backend branch `feat/level2-investigator`):**
> **0 live Level 2 model-backed investigations executed.** **Live Level 2 token counts are unrecorded.**

Level 1 retained usage remains separately documented in [`../submission/usage.md`](../submission/usage.md) (`3` accepted provider attempts, `4` read-only lookups, unrecorded token counts).

## Live Level 2 Usage Totals (To Be Completed After Laptop A Live Runs)

| Metric | Value | Notes |
| --- | --- | --- |
| Retained live Level 2 reports | `0` (pending Laptop A) | Illustrative fixtures in `docs/level2-examples/` are excluded. |
| Accepted provider attempts | `0` (pending) | Record actual count once live reports are added. |
| Failed / retried provider attempts | `0` (pending) | Include `429`, `502`, `503`, `504` retries separately. |
| Read-only evidence tool calls | `0` (pending) | Only `get_tracking_evidence` and `get_pipeline_health`. |
| Prompt tokens | **Unrecorded** | Set to integer sum only if every attempt returned `prompt_tokens`. |
| Completion tokens | **Unrecorded** | Set to integer sum only if every attempt returned `completion_tokens`. |
| Total tokens | **Unrecorded** | Set to integer sum only if every attempt returned `total_tokens`. |
| Provider billed cost / revisions | **Unrecorded** | Disclose explicitly if unavailable from provider dashboard. |
| Development-assistant tokens | **Unrecorded** | Not tracked by repository runtime. |

## Accounting Rules Enforced in Code

`services/investigator/app/llm_client.py` and `app/investigator_v2.py` enforce strict honesty:

1. `TokenUsage` reads optional `usage.{prompt_tokens,completion_tokens,total_tokens}` from OpenAI-compatible responses, rejecting `bool`, negative numbers, and non-integers.
2. Across multiple turns inside one provider attempt, a field is summed only when **every** turn reported an integer count; otherwise that field is `null`.
3. Across multiple attempts (e.g., primary failover), `UsageMetadataV2` sets `tokens_reported: true` and computes aggregate totals **only** when **every** attempt (including failed/timed-out attempts) reported integer counts. Otherwise all three totals stay `null` and `tokens_reported` is `false`.
4. Missing usage is **never** coerced to `0`.
5. Each counter (`prompt_tokens`, `completion_tokens`, `total_tokens`) is preserved verbatim without enforcing `total_tokens == prompt_tokens + completion_tokens`, because thinking-capable providers (such as Gemini's OpenAI-compatible endpoint) count internal reasoning/thinking tokens inside `total_tokens` while excluding them from `completion_tokens`.
