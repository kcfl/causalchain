# CausalChain — Antigravity Instructions (`GEMINI.md`)

Follow the canonical workflow and constraints in [`AGENTS.md`](./AGENTS.md).

## Key Reminders for Antigravity

- Read and respect `AGENTS.md` before planning or editing.
- Keep diffs minimal and scoped strictly to the approved phase.
- Use `ponytail` discipline for implementation and verify every non-trivial change with real tests.
- Never alter machine-global settings or unrelated Docker containers/volumes.
- Never commit secrets, `.env` files, absolute local paths, or unreviewed scripts.
- Clearly distinguish unit tests (mocked) from integration tests (live containers) in all reports.
