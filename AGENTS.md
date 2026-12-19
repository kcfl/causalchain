# CausalChain — Engineering Instructions (`AGENTS.md`)

Canonical development workflow and engineering constraints for all contributors and AI coding agents.

## Workflow

1. **Understand acceptance criteria** before writing code.
2. **Inspect existing implementation** and contracts first.
3. **Select only relevant skills** and rely on official documentation.
4. **Prefer minimal working changes** — no speculative abstractions, unused scaffolding, or unrelated edits.
5. **Preserve security and validation** at trust boundaries; never weaken error handling.
6. **Test the real workflow** through actual entry points and failure paths.
7. **Review the final diff** (including checking for secrets and unintended files).
8. **Report unverified limitations honestly** — clearly distinguish mocked unit tests from live integration checks.

## Non-Negotiable Project Constraints

- **No hard-coded diagnoses**: investigation outputs must come from real evidence.
- **No fabricated telemetry**: never generate fake metrics, latencies, or synthetic passing checks.
- **No secrets committed**: keep `.env`, keys, tokens, and real credentials out of Git; preserve `.env.example`.
- **No unrestricted AI tools**: agents only receive tightly scoped, read-only investigation tools.
- **No DB credentials in LLMs**: database access stays inside controlled backend services.
- **No automatic remediation**: CausalChain prepares human approval packages and never modifies investigated systems.
- **Evidence-backed claims**: every material diagnostic statement must reference observed telemetry or logs.
- **Sanitized errors**: HTTP responses and logs must never expose connection strings, passwords, tokens, or raw tracebacks.
- **Public repository hygiene**: never commit machine-specific absolute paths, user data, or temporary archives.
