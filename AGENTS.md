# ViralLens project instructions

Read [docs/architecture.md](docs/architecture.md) before changing the system. It is the approved architecture and release contract. Keep it current with approved decisions. Record actual AI-assisted work and verified mistakes in [AI_USAGE.md](AI_USAGE.md).

- G0 through G3 are closed. The owner authorized focused UI refinement, essential regression checks, and a zero-cost hosting feasibility assessment for submission. Keep deployment and optional features outside this scope.
- Use TypeScript, pnpm workspaces, Next.js, Tailwind, Express, PostgreSQL, and pgvector as specified. Keep database, provider, and embedding code server-side. Use pinned dependencies and reproducible model assets.
- Apply authorization and version predicates to every tenant query. Keep job enqueue and version writes atomic, fence worker publication, and preserve historical citations only through the approved read path. Verify deletion end to end.
- Use Groq only after an operator verifies the Free plan. Never use the OpenAI API, paid AI services, or a paid fallback. Keep credentials out of output, fixtures, logs, tracked files, and build arguments. Run mocked provider tests by default.
- Use synthetic PDFs in tests. Keep model files, dependency directories, local environment files, and generated artifacts out of the repository.
- Report checks as passed, failed, blocked, or untested based on observed results. If Docker is inaccessible, stop dependent work and record the exact failure. Do not advance a release checkpoint on a mock or an unexecuted test.
