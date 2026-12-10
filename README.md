# ViralLens

ViralLens is a private document intelligence workspace. This checkout contains the G0 workspace and runtime checks. See the [approved architecture](docs/architecture.md) and [project instructions](AGENTS.md).

**G0 is approved and complete.** The initial transcript proves the image build. The owner reported the database, queue and four Linux media passes from the earlier run. The targeted follow-up transcript independently proves volume persistence and resource sampling. Codex cannot access the Docker daemon in this workspace.

## Setup

Use Node 24 LTS for the target runtime and pnpm 12.21.0. The native smoke tests in this session used Node 26.13.1 on Windows x64. Docker with the Compose plugin is required for the remaining infrastructure checks.

```sh
pnpm install --frozen-lockfile
pnpm run g0:host
pnpm run g0:check
pnpm run g0:pdf
pnpm run g0:model
pnpm run g0:embedding
```

`g0:model` fetches public assets for the pinned model revision into the ignored `.models/` directory, or into the local root in `EMBEDDING_MODEL_DIR`. It checks the model weights against the published SHA-256 before accepting them and rechecks locally cached weights. `g0:embedding` requires local assets, verifies the weights again, and sets Transformers.js to local-only mode. The PDF check generates a two-page synthetic fixture in memory and writes the rendered table page to ignored `artifacts/g0/`.

On Node 26, this command runs the same embedding test with Node network access disabled:

```sh
node --permission --allow-fs-read=* --allow-addons --test-isolation=none --test tests/g0/embedding.test.ts
```

`.env.example` contains placeholders for the service configuration. G0 needs no Groq key. The backend configuration defaults to `openai/gpt-oss-20b` and keeps Groq disabled unless a key and explicit Free-plan confirmation are supplied. The code performs no provider calls.

## G0 evidence

| Check | Status | Observed result |
|---|---|---|
| Documentation and workspace | Passed | The five requested documents, three application manifests, two package manifests, and lockfile are present. `pnpm install` and `pnpm install --frozen-lockfile` exited zero across six workspace projects. |
| Windows host | Passed | Node `v26.13.1`, pnpm `12.21.0`, Windows x64. `g0:host` reported 8,268,419,072 bytes total RAM and 1,430,290,432 bytes free in the final sample. |
| PDF.js | Passed | `g0:pdf` passed three checks. It extracted both page numbers, matched the positioned table cells, rendered the table page, rejected a corrupt PDF, and rejected oversized input before parsing. |
| Local embeddings | Passed | Revision `751bff37182d3f1213fa05d7196b954e230abad9`, weight SHA-256 `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1`. The model returned 384 finite values with L2 norm approximately 1. The network-disabled Node test passed with peak RSS of 162,884 KiB. |
| Groq configuration | Passed | The dependency-free checks covered disabled-by-default readiness, placeholder handling, credential omission from returned configuration, and explicit mock selection. No inference requests were sent. |
| Docker daemon and G0 image build, normal PowerShell | Transcript verified | `artifacts/g0/virallens-g0-da4a9e8cd79d.log` records Linux Docker `29.9.3`, Compose `v5.7.0`, successful frozen install during build, and successful export of `virallens-g0-checks:node24`. The transcript ends after the build with `The pipeline has been stopped`. |
| Docker daemon, Codex | Failed | The retry reported permission denied at `npipe:////./pipe/docker_engine` and access denied reading the Docker config. The approval policy rejected the elevated invocation of the same read-only command. |
| G0 Compose config and runner syntax | Passed, static only | `docker compose -f infra/g0/compose.yaml -p virallens-g0-static --profile checks config --quiet` exited zero with temporary fixture placeholders. The PowerShell parser and `node --check packages/server/src/g0-database.ts` also passed. The updated PowerShell scripts parsed successfully. |
| PostgreSQL, pgvector, and Compose runtime | Passed, owner reported | Database startup and readiness, PostgreSQL 17 with pgvector 0.8.7, `vector(384)` insertion, cosine ranking, and dimension rejection. These lines are absent from the workspace transcript. |
| pg-boss | Passed, owner reported | Atomic enqueue and publication rollback, exclusive claiming and duplicate completion, transactional deletion and rollback, retry, new attempt, stale settlement rejection, and terminal failure. The pinned package imported on the Windows host. The runtime lines are absent from the workspace transcript. |
| Linux Node 24.23.0 media | Passed, owner reported | All four media checks passed. PDF.js extracted pages and positioned table cells, rendered the table, and rejected corrupt and oversized PDFs. Local MiniLM returned a finite, normalized 384-dimensional vector with reported process peak RSS of approximately 177 MiB. The media lines are absent from the workspace transcript. |
| Windows memory sampler | Fixed and verified | Invoking the version-manager shim directly in the repo reproduced `Node.js v24.x.x is not installed or cannot be found`. The shim selects `.node-version` while Codex also has a direct Node 26 executable on PATH. The full runner now uses Windows physical-memory counters without invoking Node. The new sampler measured 8,268,419,072 bytes total and 1,527,140,352 bytes available. The Node 24.23.0 Linux image is unchanged. |
| Persistence | Passed, follow-up transcript | Distinct database containers `e9064534…` and `c3802e0a…` read both original 384-dimensional vectors from `virallens-g0-da4a9e8cd79d_g0-data`. Both preserved pg-boss state `failed`, retry count `1`. |
| Runtime resource samples | Passed, follow-up transcript | Baseline database cgroup peak 99,352,576 bytes. Recreated peak 28,610,560 bytes. Offline embedding cgroup peak 322,228,224 bytes. Embedding process peak 194,132 KiB, dimensions 384, norm 1.0000000374067748. Final host free memory 759,009,280 bytes (724 MiB) of 8,268,419,072 bytes (7.70 GiB). Full product-stack measurements are a later verification gate. |

The workspace disallows the ONNX Runtime and protobufjs install scripts. The Windows check used the bundled CPU binaries, and the owner reported the same local model working in the Linux container.

## Run the remaining G0 checks

Use the original named fixture volume and cached images. From the normal PowerShell terminal where Docker works:

```powershell
Set-Location -LiteralPath 'C:\CodeBase\projects\virallens-document-chat'
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\g0-persistence.ps1 -Project virallens-g0-da4a9e8cd79d
```

The targeted runner checks the volume's Compose labels, refuses a missing or actively mounted fixture volume, and uses two distinct short-lived PostgreSQL containers against that volume. It reads and validates the original vectors on both starts without inserting replacement fixtures. It records PostgreSQL memory samples, Windows physical memory, and one offline embedding-container peak using the existing image. It does not build or pull images or rerun the queue and PDF checks. Temporary containers stop automatically and the fixture volume remains. Results go to `artifacts/g0/virallens-g0-da4a9e8cd79d-persistence.log`.

If the guard reports a running fixture container, verify it belongs to that project and stop it before retrying. If the volume is absent, check the original terminal output for the project that actually ran the tests. Do not point the runner at a different database.

### Fresh fixture run

From the normal PowerShell terminal where Docker works:

```powershell
Set-Location -LiteralPath 'C:\CodeBase\projects\virallens-document-chat'
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\g0-infrastructure.ps1
```

The full runner creates a fresh isolated project with no published database ports and process-only fixture credentials. It runs the database, queue, offline media, memory, and persistence checks and retains the fixture volume and transcript. It is unnecessary for the targeted follow-up if the earlier fixture volume and image are present. No Groq key is needed.

The planned assessment command remains `docker compose up --build` once the application stack is implemented. This G0 runner is for the isolated verification stack. G1 requires separate approval.
