# Model and tool usage

These are three retained, live, accepted investigation reports from isolated demo shipments. Times are the service-reported elapsed times. An accepted provider attempt may contain several model turns.

| Case | Provider / model | Accepted attempts | Evidence calls | Elapsed ms |
|---|---|---:|---:|---:|
| [lagging](lagging.json) | nvidia_nemotron / `nvidia/nemotron-3.5-lightning-30b-a3b` | 1 | 2 | 33655.76 |
| [recovered](recovered.json) | nvidia_nemotron / `nvidia/nemotron-3.5-lightning-30b-a3b` | 1 | 1 | 34174.17 |
| [unknown](unknown.json) | nvidia_nemotron / `nvidia/nemotron-3.5-lightning-30b-a3b` | 1 | 1 | 25947.5 |

Total across the retained successful reports: 3 accepted attempts and 4 read-only tool calls. Prompt, completion, and total tokens were unrecorded. Provider-side billed usage, total model turns, costs, and aggregate usage across failed requests are unknown. The live reports identify the model slug; provider snapshot revisions are unrecorded.

The model received one shipment-scoped tool, `get_tracking_evidence`. Backend validation checked evidence references and derived sequence comparisons. An operator initiated the requests and exported the Markdown. AI coding assistance was used for implementation, tests, documentation and submission preparation. Development-assistant token totals and a complete development-session model inventory were unrecorded.
