# Development Guide

## Windows & Docker Setup

- Target environment: Windows 11 with WSL2 (`Default Version: 2`) and Docker Desktop (Linux containers, Kubernetes disabled).
- Store Docker WSL2 data on a secondary drive when available (configured during Phase 1B via `--wsl-default-data-root`).
- Host tools: `git`, `uv`, and Docker Desktop (`docker compose` v2+). No local Rust toolchain is required for Phase 2A.
- Keep Docker Desktop running before running Compose or integration tests.

## Branch Naming

- `main`: protected integration baseline (commits must pass CI).
- `feat/<short-topic>`: new features (e.g., `feat/telemetry-ingestion`).
- `fix/<short-topic>`: bug fixes.
- `docs/<short-topic>`: documentation updates.
- `chore/<short-topic>`: tooling, dependency, or CI maintenance.

## Ownership Boundaries

- **Backend & infrastructure** (`services/api/`, `compose.yaml`, `.github/workflows/`, `docs/`): Laptop B.
- **Frontend / dashboard** (future `apps/web/` or equivalent): Laptop A (not created in Phase 2A).
- Shared contracts (OpenAPI schemas, event payloads) are versioned under `/api/v1/` and reviewed before cross-team changes.

## Environment Handling

- Copy `.env.example` to `.env` only when overriding local defaults.
- Never commit `.env`, API keys, tokens, or real database passwords.
- `compose.yaml` provides explicit local-only defaults so a clean checkout starts with `docker compose up --build` with zero manual edits.

## Dependency Management

Dependencies live in `services/api/pyproject.toml` with the resolved lockfile committed at `services/api/uv.lock`.

```powershell
cd services/api
uv lock          # update lockfile after editing pyproject.toml
uv sync          # install dev + runtime dependencies into .venv
```

Docker builds run `uv sync --frozen --no-dev` so builds fail fast if `uv.lock` drifts from `pyproject.toml`.

## Testing Workflow

From `services/api/`:

```powershell
# Lint & formatting
uv run ruff check .
uv run ruff format --check .

# Unit tests (mocked dependencies — fast, no Docker required)
uv run pytest -m "not integration"

# Integration tests (requires running Docker Compose stack)
uv run pytest -m integration
```

Unit tests verify API contracts, status codes, timeout handling, recovery logic, and secret redaction. Integration tests verify actual HTTP → FastAPI → PostgreSQL/Redis connectivity against the live containers.
