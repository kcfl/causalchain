# The recorded shipment

The redesigned console created test shipment `CC-DEL-57063` for Delhi to Chennai. The scanner returned 201 for creation and 200 for a replay with the same key and shipment ID. The operator stopped and started individual containers in a disposable test stack outside CausalChain. Decisions stayed in the browser and did not execute changes.

| Observation | Accepted / projected | What the operator could verify | Report |
| --- | --- | --- | --- |
| Pickup delayed | 2 / 1 | The scan was published and the worker probe failed. The probe alone cannot prove a process stopped. The reviewer approved a conditional plan. | [JSON](worker.json) · [Markdown](worker.md) |
| Worker restored | 2 / 2 | The sequences matched and the investigator withheld a recommendation. | [JSON](recovered.json) · [Markdown](recovered.md) |
| Publisher unavailable | 3 / 2 | The outbox row was pending. The worker was reachable. The reviewer requested publication checks. | [JSON](publisher-revision.json) · [Markdown](publisher-revision.md) |
| Same publisher report, alternate review | 3 / 2 | The reviewer reset the local decision and recorded a rejection. This is the same investigation. | [JSON](publisher-rejection.json) · [Markdown](publisher-rejection.md) |
| Unknown ID | No shipment | The missing ID returned no evidence of an incident. Approval was disabled. | [JSON](unknown.json) · [Markdown](unknown.md) |
| Level 1 follow-up | 3 / 3 | The post-recovery report confirmed matching events. | [JSON](level1.json) · [Markdown](level1.md) |

The test continued through arrival, out for delivery and delivery in Chennai. Both views reached sequence 6. The tracking page stopped offering further scans.

## Investigation traces and usage

These local recordings used a working tree based on `8565ec2`. Level 2 read shipment evidence first and obtained pipeline health for known shipments. The unknown-ID case stopped after the first lookup. Open the JSON links above for the tool records, evidence, field citations, elapsed times and model attempts.

The four distinct Level 2 responses reported one accepted attempt each with `nvidia/nemotron-3.5-lightning-30b-a3b`. They are separate from the [original Level 2 runs](../level2-submission/usage.md).

| Case | Prompt tokens | Completion tokens | Total |
| --- | ---: | ---: | ---: |
| Worker | 4,415 | 664 | 5,079 |
| Recovered | 3,131 | 303 | 3,434 |
| Publisher, counted once | 4,376 | 538 | 4,914 |
| Unknown | 1,497 | 222 | 1,719 |
| **Four reports** | **13,419** | **1,727** | **15,146** |

The initial Level 1 run rejected invalid JSON and then exceeded the tool-round limit. Two intermediate attempts failed the outcome check. The revised final request used the server's snapshot comparison, and the next post-recovery request passed. These attempts and other development runs are outside the table. Their complete token totals were not recorded. Exporting a package triggered no additional investigation request.

## Verify the five Level 2 exports

From the repository root, run

```sh
uv run --project services/investigator --frozen python scripts/audit_level2_evidence.py docs/live-demo/worker.json docs/live-demo/recovered.json docs/live-demo/publisher-revision.json docs/live-demo/publisher-rejection.json docs/live-demo/unknown.json
```
