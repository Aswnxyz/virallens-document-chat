# ViralLens

ViralLens is a private document intelligence workspace. The G1 slice covers registration, private PDF upload, background indexing, document-scoped chat and the original cited page. See the [approved architecture](docs/architecture.md) and [project instructions](AGENTS.md).

**G0 is approved and complete.** The initial transcript proves the image build. The owner reported the database, queue and four Linux media passes from the earlier run. The targeted follow-up transcript independently proves volume persistence and resource sampling. Later G1 and G2 verification used the Windows host Docker Engine.

## Run G1

Use Node 24 and pnpm 12.21.0. Run `pnpm install --frozen-lockfile` and `pnpm run g0:model` to prepare the pinned assets in `.models/`. If `.env` is missing, copy `.env.example` to `.env`. Replace the database password placeholders in the ignored `.env` file with distinct local passwords. Match the migration URL password to `POSTGRES_PASSWORD` and percent-encode URL password characters as needed. Keep those settings for subsequent launches of the same database volume.

Set `LLM_PROVIDER=mock` for local, extractive demo answers. Set `LLM_PROVIDER=groq` for live inference. An operator must verify the Groq Free plan, model access and limits before setting `GROQ_FREE_TIER_CONFIRMED=true` and providing the API-only key. Until then the application starts with live answers disabled. [Groq model permissions](https://console.groq.com/docs/model-permissions) · [Groq rate limits](https://console.groq.com/docs/rate-limits)

### Persistent stack for manual inspection

Run these commands from the repository in a normal PowerShell terminal with Docker access. Keep `GROQ_API_KEY` blank in `.env`. After verifying the Groq Free plan, model access and limits, enter the key at the masked prompt.

```powershell
$env:LLM_PROVIDER = 'groq'
$env:GROQ_FREE_TIER_CONFIRMED = 'true'
$g1InspectionKey = Read-Host 'Groq API key' -AsSecureString
$env:GROQ_API_KEY = [System.Net.NetworkCredential]::new('', $g1InspectionKey).Password
try {
    docker compose --env-file .env --project-name virallens-g1-inspect up --build -d
    if ($LASTEXITCODE -ne 0) { throw 'The inspection stack failed to start.' }
} finally {
    Remove-Item Env:GROQ_API_KEY -ErrorAction SilentlyContinue
    $g1InspectionKey.Dispose()
}
```

With the default `APP_PORT=8080` and `APP_ORIGIN=http://127.0.0.1:8080`, open [ViralLens](http://127.0.0.1:8080). The [readiness endpoint](http://127.0.0.1:8080/health/ready) should report `status: ready` and `provider: groq`. If you change the port, update both settings and use the configured origin. This Compose project keeps its named database volume across stops and starts.

Register an account, open Documents, upload a synthetic PDF with selectable text, and wait for **Ready**. Start a chat, ask a question with a known answer in the PDF, and select its page citation to compare the excerpt and original page.

To stop the services and preserve the account, documents, and chats for the next inspection, run:

```powershell
docker compose --env-file .env --project-name virallens-g1-inspect stop
```

### G1 verification

Run `pnpm run g1:typecheck`, `pnpm run g1:test`, and `pnpm --filter @virallens/web exec next build` for non-Docker checks. The tests use synthetic PDFs, local MiniLM and a mocked Groq transport.

From a normal PowerShell terminal with Docker access:

```powershell
.\scripts\g1-verify.ps1
```

The runner creates a fresh Compose project with generated fixture-only database passwords, starts the application, and verifies signup, origin checks, private upload, the worker, one grounded answer, idempotent replay, citation file headers and exact bytes, and access isolation. It removes the temporary project and its fixture volume on exit. Use `-Port` if port 8089 is occupied. After Free-plan verification and process-local Groq configuration, run the same script with `-Live` for one synthetic live question. Browser rendering still requires opening the citation in the running application.

Local verification passed for eight G1 tests, TypeScript, the production web build, the frozen lockfile, Compose configuration and the PowerShell script syntax. An embedded PostgreSQL/pgvector rehearsal exercised the migration, role grants, pg-boss calls and retrieval through citation lookup. A browser fixture rendered the cited physical page at 1600, 1440, 1280, 1024, 390 and 320 px. At 1280 px the overlay preserved the workspace width and returned keyboard focus to the citation on close.

**Live Groq Compose smoke test passed.** The operator supplied these terminal lines:

```text
Verifying isolated project virallens-g1-cdae825fd824 in groq mode at http://127.0.0.1:8089
PASS G1 groq: signup, origin, private upload, automatic index, failure, grounded answer, replay, citation bytes and physical page, tenant isolation, logout
```

The smoke test requires provider `groq` at readiness and registration and checks that the synthetic question returns **42** with a citation to physical page **2** and the original PDF bytes. In this mode the API makes a direct request to Groq and has no mock fallback.

**G1 closure passed on December 11, 2026.** The owner manually verified registration, upload and indexing, real Groq resume answers and follow-ups, salary abstention, claim-level citations, original-page rendering, and responsive source viewing. The owner also observed rate limiting. In isolated Docker project `virallens-g1-d9918ca4dcdb`, the automated live smoke verified a synthetic education answer with page **1** evidence, salary abstention, `429` with `Retry-After`, recovery using the same turn ID, and exactly one persisted exchange after replay. All 10 G1 unit tests, both TypeScript checks, and the staged exclusions and secret scan passed. The inspection volume was left in place.

## G2 lifecycle inspection

The document **Manage** dialog shows processing state and retained versions. Replacing a PDF excludes the previous version immediately. Existing chats retain their citations and become read-only. Historical originals are available from saved citations. Retry appears for exhausted, retryable processing failures. Deleting a document removes all retained files, index rows, jobs, and chats that included the document from live storage.

Use a separate Compose project to inspect G2 while G1 is still running. With the local database credentials in the ignored `.env`, run from a PowerShell terminal with Docker access:

```powershell
$env:APP_PORT = '8092'
$env:APP_ORIGIN = 'http://127.0.0.1:8092'
$env:LLM_PROVIDER = 'mock'
docker compose --env-file .env --project-name virallens-g2-inspect up --build -d
```

Open [ViralLens G2](http://127.0.0.1:8092), register, and upload a synthetic PDF. Ask a question and open the citation. Replace the PDF with a second version that changes the answer. Check the old citation in the read-only chat, start a fresh chat after the replacement is Ready, then use **Manage → Delete document**. Stop the project with `docker compose --env-file .env --project-name virallens-g2-inspect stop` to retain your inspection data.

For isolated verification, run `pnpm run g2:test`, `pnpm run g1:typecheck`, and `.\scripts\g1-verify.ps1 -Lifecycle` from the repository. The Lifecycle runner uses the deterministic mock and cleans up only its own fixture volume. With operator-confirmed Groq Free access, `-Live -Adversarial` runs a single synthetic prompt-injection smoke in a separate disposable project.

### G2 migration and verification

Migration `002_g2.sql` adds the creation timestamp and an index for pending-version reconciliation. For existing versions it uses the previously recorded update timestamp as the creation-time estimate. It preserves the latest-version pointer, original bytes, and saved conversations. The migration runner grants the API specific lifecycle updates and deletes. Version identity and original file metadata remain immutable for runtime roles. Page counts, indexing timestamps, and index writes remain assigned to the worker.

Fourteen unit and regression tests and both TypeScript checks passed. The live Groq adversarial fixture initially returned an instructed false count alongside the correct count. The API now excludes excerpts containing explicit model-control instructions from generation and eligible citations. The corrected Free-plan smoke passed in `virallens-g2-bd319d88c0dd` with the authored answer and its original-page citation. This filter covers explicit directives. Broader semantic and adversarial evaluation remains part of the release verification gate.

Docker project `virallens-g2-7be8372582d8` passed the G1 regression smoke and the G2 HTTP and PostgreSQL suites. These exercised a populated-schema upgrade, version cutover, historical and cross-user access, enqueue and publication rollback, retry exhaustion and recovery, concurrent replacement, deletion during indexing and inference, and document and storage quotas. A browser check at 1280 px passed replacement, read-only history, historical PDF rendering, confirmation, and chat purge.

**G2 manual owner acceptance passed** against the persistent inspection stack for the implementation at `7dc5d83`. The owner uploaded and indexed Version 1 and confirmed retrieval of its expected values. After replacement, a new conversation retrieved the updated Version 2 values and its citation opened the original Version 2 PDF. The original conversation retained its historical Version 1 citation and original PDF. After deleting the logical document, the owner confirmed that both the Documents and Chats dashboards were empty. G2 is closed.

## G3 release verification

G3 adds repeatable Chromium and axe checks, a labeled retrieval evaluation, a PostgreSQL benchmark, and a clean Compose startup rehearsal. Chromium 143 exposed a missing `Map.prototype.getOrInsertComputed` in the modern PDF.js build. The citation viewer now loads the pinned library's bundled compatibility build and matching worker. The longer-excerpt fixture also exposed a keyboard access issue. The excerpt and rendered PDF now have independently labeled keyboard-scrollable regions. The retrieval query now materializes the query inputs and eligible tenant/version scope once and fetches full excerpt text after choosing the top candidates. Exact cosine distance, lexical rank, the 20-candidate limits, citation provenance, and authorization predicates are preserved. G3 adds no migrations.

### Retrieval and answer evidence

The mock fixtures exercise the real PostgreSQL, pgvector, local embedding, indexing, retrieval, evidence, and citation paths. A deterministic oracle produces the expected response shape from the evidence it received. The mock outcome column measures application contracts. The separate live column measures the sampled Groq responses.

| Scenario | Expected pages found, mock | Expected outcome, mock | Expected outcome, final Groq Free run |
|---|---:|---:|---:|
| Answerable | 9/9 | 9/9 | 0 sampled |
| Unanswerable | 0 eligible | 3/3 | 1/1 |
| Conflicting | 2/2 | 2/2 | 1/1 |
| Misleading | 1/1 | 2/2 | 1/1 |
| Stale-version | 1/1 | 2/2 | 1/1 |
| Total | 13/13 eligible | 18/18 | 4/4 |

Mock expected-page retrieval was **11/11 answerable questions**, above the 90% target. All 7/7 questions expected to abstain did so without citations. The tests verified **12/12 current citations and 1/1 historical citation** against the original PDF bytes, version, and physical page. Zero of 179 raw candidates were stale or cross-account. Zero of 72 final excerpts were stale, cross-account, or from the hostile fixture. A follow-up recovered the correct current page in 1/1 tests with a deliberately wrong prior assistant claim. The same test demonstrates that an authentic quote can accompany a semantically wrong claim. Provenance validation accepts that shape, and independent semantic evaluation remains necessary.

**Final live Groq Free-plan verification passed.** The operator reported project `virallens-g3-e0c47e0eee64` using the final retrieval query. The live suite passed **4/4** outcomes, **2/2** answerable retrieval checks, **2/2** current citation checks, and **1/1** historical citation check. Citation checks covered the original PDF, version, and physical page. The suite reported 30 raw candidates and 13 final candidates, with zero cross-tenant leakage, stale candidates, or hostile candidates. The failure list was empty. Readiness took 13.84 seconds. The operator confirmed disposal of the project's containers, networks, and volume. The separate pre-change live run `virallens-g3-7e0f454adbb2` also passed 4/4.

### Automated, responsive, and accessibility checks

- The local compatibility checks passed 7/7 G0 tests and 14/14 G1/G2 unit and regression tests. Both TypeScript checks passed. Isolated mock project `virallens-g3-a222c4009c26` passed the G1 HTTP smoke, the G2 HTTP lifecycle checks, and all five G2 PostgreSQL transaction groups against a real database. The lifecycle checks included purge, version cutover and indexing races, permissions, queue fencing and quotas.
- Chromium 143 passed 1/1 browser workflow test covering sign-up, private PDF upload and indexing, question and follow-up, replacement, original and historical citation rendering, foreign-user isolation, failed indexing, and deletion. After deletion it verified 404s for both citation URLs and both conversations.
- The same workflow checked the source viewer at 1600, 1440, 1280, 1024, 640, 390, and 320 CSS px. It checked stable transcript geometry and scroll position at 1280, Escape and focus restoration at every width, Tab access to both scrolling regions, a long filename at 320, reduced-motion emulation, and PDF page and zoom controls. Axe found zero violations in four checked views (sign-in, library, and the source viewer at 1280 and 320).
- Native screen-reader speech, a physical phone keyboard, and other browser engines remain untested. The axe and keyboard findings cover the audited Chromium states.

### Performance workload

Windows Docker Desktop used Linux Docker 29.9.3 with 12 logical CPUs and about 3.68 GiB visible to Docker. The retrieval workload seeds 20 versions with 1,500 chunks each, 32 deterministic 384-dimensional vector patterns, and dense shared keyword terms. It runs the local MiniLM encoder and actual exact SQL and turns with deterministic mock abstention. It excludes browser, edge, and upstream provider latency from the turn timings. After four warm-ups per scope, each of the six cells runs 30 sequential turns and two SQL retrievals per turn. Quantiles use nearest rank.

For each concurrent cell, a different account queues three 200-page PDFs of 10,099,205 bytes each. The fixture yields 600 chunks per PDF in local extraction. The benchmark reports measurements for the entire cell and separately identifies turns that started and ended during the same active indexing job. It runs in a disposable database and records aggregate `docker stats` CPU and sampled memory by service. The benchmark client performs query encoding and chat work directly, so its resource use is separate from the API process.

The original query's idle SQL p95 reached 1,015 ms at five documents and 3,413 ms at 20 documents. The initial full-scope concurrent run hit a statement timeout. The initial plan repeated keyword expansion and document/version lookups for each of 30,000 chunks and wrote temporary blocks. The query change reduced the full-scope plan's shared block hits from roughly 150,000 to 30,600 in an isolated diagnostic. The follow-up run using a single brief indexing job completed the 20-document turns but captured zero with full indexing overlap. The final workload uses three multiline near-limit PDFs to make the overlap reproducible.

| Scope | Indexing load | SQL p50 / p95 (ms) | Turn p50 / p95 (ms) | Fully overlapping turns |
|---|---|---:|---:|---:|
| 1 document, 1,500 chunks | Idle | 94.75 / 146.75 | 163.67 / 201.19 | 0/30 |
| 1 document, 1,500 chunks | Concurrent | 124.61 / 250.50 | 219.68 / 349.85 | 30/30 |
| 5 documents, 7,500 chunks | Idle | 296.44 / 659.86 | 646.75 / 732.23 | 0/30 |
| 5 documents, 7,500 chunks | Concurrent | 595.69 / 1,180.47 | 1,022.05 / 1,342.82 | 26/30 |
| 20 documents, 30,000 chunks | Idle | 1,468.38 / 3,188.69 | 2,419.32 / 3,603.17 | 0/30 |
| 20 documents, 30,000 chunks | Concurrent | 2,244.90 / 4,663.72 | 2,611.49 / 5,127.39 | 11/30 |

All six recorded cells returned **180/180 turns without a statement timeout**. The command recorder stopped during the last cell in `virallens-g3-d1484c905941`. The missing cell was rerun with `-Mode Benchmark -FullScopeConcurrentOnly` in `virallens-g3-5d77a82ff8e1`. Of the 52 retrieval statements fully overlapping at five documents, p50 was 640.29 ms and p95 was 1,186.27 ms. Of the 22 fully overlapping at 20 documents, p50 was 2,327.13 ms and p95 was 5,032.22 ms. The 20-document overlapping turns were 4,405.46 / 6,321.72 ms at p50 / p95. The investigated SQL p95 remains above 750 ms at five documents with concurrent ingestion and at 20 documents in both conditions. The final full-scope plan materialized 30,000 candidates, wrote 389 temporary blocks, and took 2,132.85 ms in its separate post-run sample.

| Service | Original run CPU p50 / p95 | Original sampled peak MiB | Full-scope recovery CPU p50 / p95 | Recovery sampled peak MiB |
|---|---:|---:|---:|---:|
| PostgreSQL | 115.64% / 188.08% | 219.6 | 123.06% / 195.33% | 195.2 |
| Worker | 1.10% / 601.05% | 318.7 | 0.66% / 600.23% | 284.2 |
| Benchmark client | 61.85% / 503.58% | 362.6 | 2.07% / 309.96% | 289.8 |
| API | 0.09% / 6.34% | 153.9 | 0.04% / 4.17% | 134.2 |
| Web | 0.00% / 0.00% | 57.7 | 0.00% / 0.00% | 52.87 |
| Caddy | 0.00% / 4.43% | 20.44 | 0.00% / 2.19% | 16.74 |

Docker reports 100% CPU per logical core. Resource sampling covered 115 original snapshots and 46 recovery snapshots, with one fewer client sample in each run. Windows available physical memory reached 264.67 MiB and 259.09 MiB respectively. Docker reported zero OOM events for those projects in the queried event window. These pressure-test results describe this host and dense synthetic workload.

### Clean checkout and release status

Clean startup passed on `8db4ff9` in project `virallens-g3-c3750724e9ec` with an isolated volume and no Groq credential. The fresh checkout ran `docker compose up --build`, reached `provider=disabled` readiness in 14.31 seconds using the Docker build cache, and returned the ViralLens homepage with HTTP 200. It removed only its temporary volume and networks. The owner inspection volume was still present after cleanup.

The separate cold run `virallens-g3-16ec185e4174` reached keyless readiness after 306.48 seconds. Its PowerShell homepage probe failed on assignment to read-only `$HOME`. The corrected probe passed in the fresh checkout above. Eight host samples near the end of the cold build recorded a low of 594 MiB available and peaks of 20,932 pages read and 58,265 pages written per second. This sampling window did not cover the entire cold build.

**G3 is closed with owner approval.** Live Groq verification, automated browser and database checks, benchmarking, and clean startup are complete. The owner deferred manual Narrator, extended keyboard and native 200% browser zoom, and physical mobile-keyboard verification. These checks remain **untested**. The owner accepted the measured full-scope latency as a performance limitation. The isolated accessibility stack was stopped with its volume retained.

### Manual accessibility verification

Start the current checkout in a separate loopback-only project. Use the existing ignored `.env` for database configuration and a fresh PowerShell session. The mock can answer questions about synthetic PDFs for this pass.

```powershell
$env:APP_PORT = '8094'
$env:APP_ORIGIN = 'http://127.0.0.1:8094'
$env:COOKIE_SECURE = 'false'
$env:LLM_PROVIDER = 'mock'
$env:GROQ_API_KEY = 'mock-only'
$env:GROQ_FREE_TIER_CONFIRMED = 'false'
docker compose --env-file .env --project-name virallens-g3-a11y up --build -d
```

1. **Desktop screen reader and keyboard.** Open `http://127.0.0.1:8094` in a desktop browser with NVDA or Narrator. Without the mouse, register a synthetic account, upload a two-page synthetic PDF with a known fact, wait for indexing, then ask about that fact. Check the skip link, landmarks, input labels, visible focus, and focus order. Listen for upload, ready or failed indexing, and answer announcements. Check that repeated polling does not repeat the same status. Use a synthetic PDF with no extractable text to exercise the failure path.
2. **Citation and zoom.** Open a citation with the keyboard. Check that the screen reader identifies the source, version, and page. Tab to the excerpt, page controls, and original PDF region. Scroll the regions with the keyboard, switch PDF pages, and verify that Escape closes the viewer and returns focus to the citation. Replace the PDF and repeat with a citation in the original read-only chat. Set the browser itself to 200% zoom and repeat with a long filename and excerpt. Check that the transcript and controls remain reachable. At 1280 CSS px, check that opening the viewer preserves transcript width and scroll position.
3. **Physical mobile keyboard.** On an Android phone, use Chrome's USB port forwarding to map device port `8094` to desktop `127.0.0.1:8094`. On the phone open `http://127.0.0.1:8094` so it matches the configured origin. In portrait mode use the on-screen keyboard to sign in, type and submit a question, and confirm that the focused input and send action stay reachable when the keyboard opens. Dismiss the keyboard and open a citation. Verify that the source, excerpt, page controls, PDF, and back action remain reachable without the layout overflowing horizontally. [Chrome DevTools USB port forwarding](https://developer.chrome.com/docs/devtools/remote-debugging/local-server)

Record each check as passed, failed, or untested, with the OS or phone model, browser, screen reader and version, and brief reproduction steps for any failure. When finished, disable USB port forwarding and stop the test project while retaining its volume.

```powershell
docker compose --env-file .env --project-name virallens-g3-a11y stop
```

### Reproduce the checks

Run from a PowerShell terminal in the repository with Docker Desktop's Linux engine running. The benchmark and checkout are separate runs so their CPU and memory loads stay separate. Use free loopback ports if the defaults are occupied.

```powershell
pnpm install --frozen-lockfile
pnpm run g0:model
pnpm exec playwright install chromium
pnpm run g2:test
pnpm run g1:typecheck
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\g3-verify.ps1 -Mode Mock -Port 8095
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\g3-verify.ps1 -Mode Benchmark -Port 8099
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\g3-clean-checkout.ps1 -Port 8098
```

Each run uses a generated Docker project, private database volume, and synthetic data. It removes its own containers, networks, and volume on exit. Clean checkout fetches committed `HEAD` from a local Git bundle into a fresh repository, copies the pinned local model assets, runs `docker compose up --build` and checks keyless readiness. The existing inspection stack and its volume stay in place. Benchmark resource samples are written to the ignored `artifacts/g3/` directory. Summarize the run's actual `-stats.jsonl` path with `node tests/g3/summarize-stats.ts <path>`.

Run the separate live smoke only from a PowerShell process already configured with an operator-confirmed Groq Free plan. The runner verifies readiness in `groq` mode, asserts that the real provider is selected, and uses synthetic PDFs. Clear the process credentials when finished.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\g3-verify.ps1 -Mode Live -Port 8096
```

## Submission and hosting

The premium UI redesign is available for local visual acceptance at `http://127.0.0.1:8095` while the isolated `virallens-premium-review` Compose project is running in mock mode. It uses its own database volume. Sign-in, the workspace shell, document library and upload, chats, settings, and the original citation viewer were redesigned around a quiet zinc and off-white system with restrained emerald accents. Existing API calls, authorization, lifecycle behavior, and browser test selectors are unchanged. The production Docker build, both TypeScript checks, 14 unit and regression tests, and the full Chromium and axe workflow at seven viewport widths passed.

The submission can use the verified Docker Compose startup. After preparing the local `.env` and pinned embedding model in [Run G1](#run-g1), set `LLM_PROVIDER=mock` in `.env` for a keyless review and run `docker compose up --build`. This keeps the web UI, API, ingestion worker, PostgreSQL with pgvector, and Caddy together, with a named data volume and a loopback entry point.

For an optional public URL, a single OCI Always Free Ampere A1 VM is the closest fit. Oracle documents up to 2 OCPUs and 12 GB RAM for Always Free tenancies, subject to regional capacity and idle reclamation. It needs an ARM64 build and smoke check for the pinned images, native PDF renderer, and ONNX runtime, plus a public HTTPS endpoint and secure cookies. Free Render instances do not offer a persistent disk for the stack, and free Render PostgreSQL expires after 30 days. Public hosting was assessed only. [Oracle Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) · [Render free instance limits](https://render.com/docs/free)

## G0 setup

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

`.env.example` contains placeholders for the service configuration. The G0 checks need no Groq key and perform no provider calls.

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

The G0 runner targets the isolated infrastructure fixture. Use the G1 instructions above for the application stack.
