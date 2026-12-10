# ViralLens — Product and Engineering Architecture

## 1. Product definition and architecture

ViralLens is a private document workspace. Users register, upload PDFs, ask questions across their documents, and verify answers against original pages. Replacing a document immediately excludes its previous version from retrieval. Existing conversations remain read-only with access to their original citations. Deleting a document removes every version, its files and index, and all conversations scoped to it.

| Decision | Recommendation and trade-off |
|---|---|
| Application | TypeScript pnpm monorepo, Next.js App Router, Tailwind CSS, Express, and a separate Node.js worker, with Node 24 LTS as the target runtime. Express owns APIs and authorization. Caddy provides one browser origin and routes PDF requests directly to Express. |
| Database and files | PostgreSQL with pgvector, parameterized SQL through `pg`, and versioned migrations. Private bounded PDF bytes live in `bytea` so file acceptance and application deletion each have one commit. Retained originals increase database and backup size. Private object storage is a later scaling option. |
| Background processing | Prefer pg-boss on the same database. Verify transaction adapters and attempt-scoped operations against the pinned release and runtime roles. |
| Retrieval | Implement extraction, chunking, exact cosine and full-text search, rank fusion, prompt assembly, and citation validation in application code. Exact search gives predictable ownership and freshness filtering. Measure full-account performance before considering approximate indexing. |
| Generation | Call Groq directly through a provider interface. Return one validated, persisted, non-streaming response per turn. Streaming is P2 and requires a protocol that keeps unchecked claims out of the transcript. |
| Delivery | One API instance and one ingestion slot under Docker Compose. An explicitly labeled offline mock supports reproducible assessment. |

```mermaid
flowchart LR
    B[Browser] --> C[Same-origin Caddy proxy]
    C --> N[Next.js and Tailwind]
    C --> A[Express API]
    A --> P[(PostgreSQL, pgvector, and pg-boss)]
    W[Single ingestion worker] --> P
    W --> D[Bounded PDF.js subprocess]
    W --> E[Local MiniLM encoder]
    A --> E
    A -->|Question, bounded history, fresh excerpts| G[Groq]
```

## 2. Product design and frontend architecture

Use flat zinc-and-white surfaces with restrained emerald accents, hairline separators, and strong typography. Reserve shadows for menus and dialogs. Use Geist Sans for reading, Geist Mono for page and version metadata, and Lucide icons with visible labels or accessible names. Keep decoration secondary to reading and evidence inspection.

| Token | Specification |
|---|---|
| Surfaces | `#FAFAFA` canvas, `#FFFFFF` primary, `#F4F4F5` subtle |
| Text and borders | `#18181B` primary, `#52525B` secondary, `#E4E4E7` separators, `#71717A` meaningful control boundaries |
| Accent and status | `#047857` primary, `#065F46` hover, `#ECFDF5` selected, `#92400E` warning, `#B91C1C` error and delete. Use text and icons with every status. |
| Type | Headings 28/36, sections 18/26, answers 16/26, UI 14/20, metadata 12/18 |
| Spacing and controls | 4 px base with 8, 12, 16, 24, 32, and 48 px steps. Use 6–8 px radii, 2 px visible focus outline, and 44 px mobile primary tap areas. |

| Screen | Behavior |
|---|---|
| Login and registration | Centered forms, labeled inputs, password visibility, inline validation, predictable focus on errors. |
| Dashboard and library | Documents, Chats, and Settings are primary navigation. Library doubles as dashboard. Show Upload PDF, title search, version, status, last update, and row actions. Stack rows on small screens. |
| Upload and processing | Native picker and optional drag-and-drop, name and size, measured transfer progress, acceptance pending state, and server-reported processing status after acceptance. |
| Detail and version history | Current status and next action above a compact chronological list. Offer replacement, eligible retry, and deletion. Explain read-only chats after replacement and the effect of deletion. Show the replacement limit at five retained versions. |
| Chat workspace | Scope header, flat transcript, buttons adjacent to sourced claims, and visible composer. Default to all ready documents, with custom selection. Show the count and bound versions. Suggestions fill the composer for review. |
| Conversation history | Recent chats in the rail where space permits and a full Chats view. Read-only state preserves saved messages and citations. Offer a fresh chat against currently ready versions. |
| Source viewer | Original filename, immutable version, page, exact excerpt, zoom and page controls. Label a superseded PDF Historical version. Restore transcript scroll and origin focus on close. |
| Settings | Signed-in email, sign-out, and external AI and deletion disclosures. Provider settings are server-side. |

Show the pending question and one indeterminate status, **Finding sources and preparing an answer**. Render the complete answer and citations after validation and announce completion once. Preserve failed questions and reuse the client turn ID on transport retry. Display abstention and clarification as ordinary results. When a chat becomes read-only, preserve saved history and discard any pending answer.

Fetch the original PDF through the citation route and open the saved physical page. Keep the excerpt selectable outside the canvas. P1 passage highlighting maps a unique quote to PDF.js positions. Ambiguous and reconstructed table text use page plus excerpt alone. Rendering errors preserve the excerpt with retry. Clear a purged citation from the viewer.

| Width | Layout |
|---|---|
| ≥1600 px | Persistent 224 px rail and side-by-side transcript and 440–520 px source pane |
| 1440–1599 px | Full rail with viewer closed. With viewer open, a 64 px rail, history drawer, and 400–440 px source pane |
| 1024–1439 px, including 1280 | 64 px rail, history drawer, up to 720 px reading width, and right-side source overlay up to 540 px. Preserve transcript width and scroll. |
| 768–1023 px | Compact header, navigation drawer, modal source sheet |
| <768 px | Single-column workspace and full-screen source viewer with Back to chat. Account for safe areas and keyboard. Horizontal scrolling is limited to zoomed PDF content. |

Target WCAG 2.2 AA. Use semantic controls, labeled inputs, landmarks, skip link, visible focus, modal Escape and focus return, and nonmodal keyboard navigation in inline panes. Announce meaningful status changes without polling chatter. Check contrast, reduced motion, keyboard and screen-reader usage, 200% zoom, and 320 px reflow. [WCAG 2.2](https://www.w3.org/TR/WCAG22/)

Share the shell, buttons, inputs, dialogs, menus, statuses, alerts, empty states, and skeletons. Keep library and history components near document routes and the scope picker, transcript, composer, citations, and viewer near chat routes. Use route-local state, shared request/response schemas, and a typed same-origin API client. Express is authoritative. Poll active documents every two seconds, slow prolonged polling, and stop on terminal state or unmount. Load PDF.js on first source inspection and release resources on close.

## 3. Ingestion, versioning, and deletion

Enforce **10 MiB per file, 200 pages, 1,500 chunks per version, 20 logical documents and 100 MiB retained PDF bytes per account, and five retained versions per document**. Authenticate and check origin before multipart parsing, bound fields, buffering and time, and check the PDF signature before acceptance. PDF.js performs deeper validation.

Pending, Ready, Failed, and Superseded versions count toward retention and their bytes count toward the account total. Manual retry reuses the file and version. Lock the owner and check the projected account bytes and document count, or expected latest version and retained-version count, **before changing the latest pointer or enqueuing**. Reject a sixth version with `409 VERSION_LIMIT_REACHED` and an explanation. Reject excess account bytes with `422 STORAGE_QUOTA_EXCEEDED`. Rejections leave prior files, pointer, queue, and chat access intact. Never evict historical versions silently.

```mermaid
sequenceDiagram
    actor User
    participant API as Express
    participant DB as PostgreSQL and pg-boss
    participant W as Worker
    participant PDF as PDF.js subprocess
    participant E as Local MiniLM
    User->>API: Upload or replace
    API->>DB: Lock owner and check version and storage limits
    alt Accepted
        API->>DB: Commit file, latest pointer and job
        API-->>User: Accepted and queued
        W->>DB: Claim job and verify current version
        W->>PDF: Extract bounded page text and layout
        PDF-->>W: Page text and table candidates
        W->>E: Embed page-local chunks
        W->>DB: Fence attempt and commit index, Ready and job completion
    else Rejected
        API-->>User: Actionable error
    end
```

Group positioned items into lines and blocks. Preserve physical page numbers, clear column ordering, and recognizable headers, row labels, values, and units. Use positional text for ambiguous tables. Use page-local chunks with a **180-wordpiece target, 220 cap including headers and special tokens, and roughly 30 wordpieces of prose overlap**. Reject image-only and encrypted PDFs with actionable errors. Index readable pages of mixed PDFs and report textless pages. OCR and complex table reconstruction are deferred.

| State machine | Transitions |
|---|---|
| Version | Absent → Pending on acceptance. Pending → Ready on atomic publication or Failed on permanent failure or exhaustion. Current Failed → Pending on eligible retry. Pending, Ready, or Failed → Superseded on replacement. Superseded cannot become active again. Delete removes all versions. Only the latest Ready version is eligible for retrieval. |
| Job | Absent → Created → Active. Active → Completed for indexed success or acknowledged permanent file error. Active → Retry → Active for transient failure, timeout, or heartbeat loss. Active → terminal Failed on exhaustion. Remove jobs for superseded pending versions, replace terminal jobs on manual retry, and delete retained jobs with the document. |
| Conversation | Absent → Valid when bound to current ready versions. Valid → irreversible Read-only when any binding is superseded. Read-only retains saved messages and sources. Start a new conversation for fresh scope and history. Deleting any scoped logical document purges the whole conversation. |

Uploading, Replacing, and Deleting are client request states. Queued and Retrying come from the job. Extracting and Embedding are attempt-bound worker checkpoints. Indexing covers the active interval before phase confirmation. Ready, Failed, and Superseded come from the version.

Evaluate pg-boss **12.41.0** with its per-call transaction adapter on the checked-out `pg` client. Fetch one job at a time, poll every two seconds, heartbeat every ten seconds with an initial 30-second window, and start with a three-minute deadline. Allow two automatic retries with backoff. Reconcile still-current pending versions with exhausted or missing jobs. Job output contains safe codes only. Parse and embed outside transactions. For writes, verify the current version, job ID and attempt. Publication locks the owner and atomically writes pages, chunks, Ready, and attempt-scoped completion. Roll back unless completion affects one row. Prove enqueue rollback, publication rollback, stale-attempt rejection, and transactional deletion. If pg-boss cannot satisfy these through supported APIs, use a single FK-backed job table with `FOR UPDATE SKIP LOCKED`, expiring leases and attempt tokens. [pg-boss transactions](https://pgboss.io/api/jobs) · [PostgreSQL locking](https://www.postgresql.org/docs/current/sql-select.html)

Replacement excludes the previous version at acceptance, even if the new version fails. Current document preview serves the current Ready PDF. The historical citation route verifies session → conversation → saved message and citation → owned chunk/version/file and checks saved scope; superseded source versions must previously have been indexed. Historical access never feeds retrieval. Delete under the owner lock: purge all chats scoped to the logical document and their messages and citations, then remove jobs, versions, files, pages, chunks and embeddings. Return success after commit. Old source URLs return 404 and in-flight jobs or turns cannot recreate deleted state.

## 4. Conversational RAG, citation guarantees, and AI privacy

```mermaid
sequenceDiagram
    actor User
    participant API as Express
    participant DB as PostgreSQL
    participant E as Local MiniLM
    participant G as Groq
    User->>API: Question and client turn ID
    API->>DB: Verify writable scope and load recent turns
    API->>E: Embed current and contextual queries
    API->>DB: Find fresh evidence from owned latest Ready versions
    alt Evidence qualifies
        API->>DB: Recheck scope before dispatch
        API->>G: Question, reference context, and fresh excerpts
        G-->>API: Complete strict JSON
        API->>API: Check source membership and quote provenance
    else No eligible evidence
        API->>API: Prepare insufficient-evidence result
    end
    API->>DB: Recheck scope under lock and commit complete turn
    API-->>User: Validated answer or actionable error
```

Select any subset of ready documents up to the **20-document account quota**. Default to all ready documents and bind versions transactionally. Later uploads do not join the existing scope. Exact search may examine up to **30,000** eligible chunks under the theoretical per-version caps. Benchmark SQL latency, CPU and memory at 1, 5, and 20 documents, including concurrent ingestion. Start with a **750 ms p95 investigation threshold**. Inspect plans and contention first. Consider a lower scope limit only after measuring a constraint that cannot be addressed within the delivery window.

- Use the current question verbatim as the primary query, capped at **1,000 characters and 200 MiniLM wordpieces**.
- When history exists, form a second query locally from the full current question and reference text from at most **two recent completed exchanges and 1,200 UTF-8 bytes of history**, newest first. Earlier questions and shortened assistant claims can resolve entities or dates. Omit old quotes and source IDs. Trim history first to fit the encoder. Keep the primary search independent.
- Run exact cosine and `simple` full-text search with up to **20 candidates per modality per query**. Use reciprocal rank fusion with `k = 60` and twice the weight for the current query. Deduplicate and calibrate an initial relevance gate of a positive keyword match or cosine similarity of at least `0.35`.
- Historical assistant text only helps resolve references. It never enters evidence or supports a citation. Supply at most **five freshly retrieved excerpts and 4,500 UTF-8 bytes of excerpt text**. Separate system policy, question, historical context, and fresh evidence. Abstain when evidence is missing and request clarification when context is ambiguous. Skip Groq if no evidence qualifies.

Validate strict JSON status, shape and size. Every answered claim has request-local source IDs and exact quotes. Check membership in current retrieved excerpts, verify whitespace-normalized quote containment, and resolve coordinates in the backend. Reject the entire response on invalid provenance. Provenance does not establish semantic support. Evaluate claim subject, dates, units, qualifiers, contradictions, and scope separately. Use application-owned text for valid abstention or clarification. Discard responses that lose writable scope before persistence.

Use pinned `Xenova/all-MiniLM-L6-v2` CPU ONNX `q8`, mean pooling, L2 normalization, and finite 384-element vectors. Bundle model assets, disable runtime downloads, and reindex after configuration changes. [ONNX model](https://huggingface.co/Xenova/all-MiniLM-L6-v2)

Use configurable Groq `openai/gpt-oss-20b`, strict JSON Schema, a fixed Groq host, and a backend-only key. Public Free-plan limits are 30 RPM, 1,000 requests/day, 8,000 TPM, and 200,000 tokens/day, subject to account-specific limits. Verify Free-plan status, model permissions, and limits before enabling live inference. Use an **18-second deadline**, **768 completion-token cap**, one active turn per user, two concurrent provider calls, **two dispatches/minute and 60/day** across the app including retries. Permit one quick transient retry within budget and surface `429` and `Retry-After`. No paid fallback or OpenAI API call. [Models](https://console.groq.com/docs/models) · [Limits](https://console.groq.com/docs/rate-limits) · [Structured outputs](https://console.groq.com/docs/structured-outputs)

Before first chat and in Settings, disclose that the question, shortened recent exchanges, and selected excerpts may go to Groq. Original PDFs and embeddings stay local. Groq documents limited reliability and abuse-monitoring retention for up to 30 days subject to legal exceptions. Claim ZDR only after the account owner verifies Data Controls. Application deletion removes live records. Provider copies, WAL, and backups follow their retention policies. [Groq data controls](https://console.groq.com/docs/your-data)

## 5. Database, API, and security contracts

Use UUIDs, timestamps, owner-consistent composite FKs, and indexes for tenant lookup, job identity and deletion. Use a deferred composite FK for the latest-version pointer. Keep migrations and pg-boss schema ownership separate from runtime roles.

| Tables | Contract |
|---|---|
| `users`, `sessions` | Unique normalized email, password hash, digest-only expiring sessions |
| `documents`, `document_versions` | Owner, title, latest pointer, immutable filename/byte count/hash, version number, state, job ID, attempt phase, counts, error code, pipeline and encoder revisions, timestamps |
| `document_files`, `document_pages`, `document_chunks` | Private original bytes by version, normalized page text and layout, page-local chunks with ordinal, kind, text, metadata, `vector(384)`, GIN-indexed `tsvector` |
| `conversations`, `conversation_documents` | Owner, title, timestamps, fixed document/version scope, indexed document references for purge. Derive read-only state from bindings. |
| `messages`, `message_citations` | User/assistant rows unique by conversation, client turn ID and role. Citation IDs tie claim positions to owned chunks and validated quotes. Cascade from conversation. |

| API under `/api/v1` | Contract |
|---|---|
| `/auth/register`, `/auth/login`, `/auth/logout`, `/auth/me` | Register, create and revoke sessions, return identity |
| `/documents`, `/documents/{id}` | Paginated owned library/title search, upload, detail, atomic delete |
| `/documents/{id}/versions` and subroutes | History, replace with `expectedLatestVersionId`, retry eligible failures, current-ready file preview |
| `/conversations`, `/conversations/{id}`, `/conversations/{id}/messages` | Fixed ready scope up to 20, valid and read-only history, writable turns, and idempotent replay of matching committed turns |
| `GET /conversations/{id}/citations/{citationId}/file` | Authorize saved source and return its original private PDF, including eligible superseded versions |
| `/health/live`, `/health/ready` | Liveness and database/encoder readiness |

Authorize before fetching PDF bytes. Return the complete bounded file as 200 with `Content-Type: application/pdf`, exact `Content-Length`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition: attachment` with sanitized filename and UTF-8 `filename*`, and `Accept-Ranges: none`. Ignore Range and return the same full response without 206 or Content-Range. The same-origin viewer fetches with the session and opens the saved physical page locally. Apply the same headers to current previews. Return 404 for missing, purged or other-user sources.

Set `private, no-store` on protected responses. Use stable error codes and request IDs. Distinguish stale writes, competing replacements, quota limits, provider rate limits, timeouts, invalid responses, and unavailable inference. Log only safe codes and operational metadata.

Use asynchronous scrypt and unique salts, opaque HttpOnly/SameSite cookies, Secure cookies on HTTPS, exact-origin mutation checks, and auth/chat throttling. Tenant identity comes from the session. Use scoped parameterized SQL, composite FKs and narrow runtime grants. Defer RLS until pooled tenant context and worker permissions can be tested. Parse PDFs with resource bounds, a non-root subprocess, scrubbed environment, and no worker internet route. Disable PDF scripting, interactive actions, and attachment execution in the viewer. Treat documents and history as untrusted, keep the model tool-free, and render escaped output. [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)

## 6. Docker, hardware, and repository

Verify Docker first. Check daemon access, Linux-container mode, target architecture, pgvector, PDF.js, and native ONNX. **4 GiB is a combined runtime ceiling to investigate.** Initial service caps and measurements follow.

| Service | Initial cap | Measurement |
|---|---:|---|
| Express API | 896 MiB | Idle, warm encoder, upload, chat and full-scope retrieval. One local embedding operation at a time. |
| Worker and parser | 1,280 MiB | Separate parser and encoder peaks plus total cgroup memory on near-limit ingress. One job and parser, batches of four. |
| PostgreSQL | 768 MiB | Memory, connections, temporary writes and latency. Start at 128 MiB shared buffers and small pools. |
| Next.js server | 512 MiB | Idle and concurrent requests. Measure build separately. |
| Caddy | 96 MiB | Upload and PDF transfer peaks. Avoid explicit buffering. |
| Migration service | 256 MiB | One-shot startup peak. Gate API and worker startup. |

Steady caps total **3,552 MiB**. Measure OOMs, host free RAM, paging, latency and service memory during clean builds, warm idle, near-limit ingestion and concurrent 20-document chat. Account for VM, page cache, browser and build separately. Run heavyweight tasks separately on 8 GB. Reduce parser and batch pressure and retest if needed. If daemon access remains blocked, rehearse on an authorized host and document the actual environment. [Docker requirements](https://docs.docker.com/desktop/setup/install/windows-install/) · [Docker stats](https://docs.docker.com/reference/cli/docker/container/stats/)

Use `apps/web`, `apps/api`, `apps/worker`, `packages/shared`, a server-only adapter package, `database/migrations`, `tests`, and `docs`. Track the pnpm lockfile, Compose config, `.env.example`, README, AGENTS, AI_USAGE, and canonical prompts. Configure `APP_ORIGIN`, `COOKIE_SECURE`, separate database role URLs, and read-only `EMBEDDING_MODEL_DIR`. Pass `LLM_PROVIDER`, `GROQ_API_KEY`, `GROQ_MODEL`, and `GROQ_FREE_TIER_CONFIRMED` only to Express.

Assessment startup is **`docker compose up --build`**. Expose only the loopback proxy, persist PostgreSQL in a named volume, and gate startup on database health and migrations. The app starts without a key and explains live chat setup. Provide a labeled mock profile.

## 7. Verification, critical path, and submission

| Layer | Required checks |
|---|---|
| Unit and component | Auth and upload bounds, file layout and tables, token/history limits, query construction, rank fusion, status labels, output provenance, retry, focus restoration and accessible citations |
| Database and API | Cross-user isolation, queue rollback and fencing, retries/exhaustion, atomic indexing, replacement/deletion during processing, turn replay, 429 and timeouts |
| Retention and quotas | Reject the sixth retained version including failed predecessors. Reject excessive storage, including concurrent uploads. Verify original pointers, files, citation access, and jobs are preserved on rejection. |
| Historical sources | Replace a PDF after citing it. Old transcript and original page stay readable and new turns fail. New chats use only replacement. Reject forged and other-user citations. Check headers and full body with or without Range. Delete and verify both originals, chats, source URLs and derived rows are gone. |
| Accuracy | Reject invented IDs or absent quotes. Review authentic irrelevant quotes, wrong table periods or units, missing qualifiers, partial support, contradictions, and correct multi-source claims separately. Include wrong prior assistant text and verify fresh evidence controls the answer. |
| RAG and browser | At least 16 labeled questions, initial target 90% expected-page retrieval for answerable cases, zero stale and cross-user candidates. Mock generation in CI. Use a small synthetic live smoke after Free-plan verification. Playwright covers upload through citation, follow-up, replacement, historical source, failed indexing and deletion. |
| Visual and accessibility | Review actual flows at 1600, 1440, 1280, 1024, 390 and 320 px. At 1280 check overlay preserves transcript width and scroll. Check long files/excerpts, keyboard, mobile keyboard and announcements. Use automated accessibility tools and manual keyboard and screen-reader passes. |

Cross-user leakage, stale retrieval, incomplete deletion, accepted invalid provenance, and materially unsupported required live-smoke answers are release blockers. Correct and rerun the affected checks before reporting verification.

Budget **34–43 focused P0 hours** with a Dec 12 **3 PM IST verification target** and approximately **6:11 PM IST submission**. Keep account verification and documentation moving alongside development.

| Checkpoint | Effort and target | Go condition and response |
|---|---|---|
| G0 runtime and queue | 4–6 h, Dec 10 evening IST | Run a compatible container stack, local embedding, rendered PDF, and queue invariant checks. Switch to an authorized host if daemon access is denied. Use the specified minimal queue only if pg-boss fails the contracts. |
| G1 vertical slice | 8–10 h, Dec 11 afternoon IST | Registration → private upload → automatic processing → embeddings → retrieval → live Groq answer → original cited page. If account verification is pending, proceed with mock integration and leave live acceptance open. Defer optional UI on slippage. |
| G2 lifecycle and privacy | 8–10 h, Dec 11 evening into Dec 12 morning IST | Prove isolation, replacement, historical citations, failed processing, quota checks and concurrent deletion. Freeze optional UI until these pass. |
| G3 verification | 9–11 h, by Dec 12 3 PM IST | Automated release suite, semantic review, accessibility and responsive checks, full-scope benchmark, and clean Compose rehearsal. Report outstanding checks explicitly. |
| G4 submission | 5–6 h, finalize by Dec 12 ~6:11 PM IST | Rehearse reviewer setup, verify repository/video links, and check the tracked tree for secrets and private PDFs. |

**P0:** Full workflow, responsive evidence viewer, historical citations, follow-ups, settings/disclosure, authorization, versioning, complete deletion, and required tests. **P1:** Passage highlighting, deeper extraction/retrieval calibration, broader visual coverage. **P2:** Validated streaming, richer PDF navigation, optional hosting. Cut P1/P2 before reducing security, lifecycle or verification scope.

Submit GitHub with reviewable commits and reviewer access, README covering startup and actual trade-offs, AGENTS and real AI_USAGE records, provider config and canonical prompts, one genuine AI coding mistake with detection and correction evidence, observed test/evaluation results, and a short demo of the vertical slice plus version cutover or deletion.

## 8. Remaining unverified assumptions

- Docker access and Linux-container compatibility, PDF.js and ONNX native behavior, model asset availability, and the measured 8 GB memory/build envelope require G0 verification.
- The documented pg-boss operations require runtime verification of rollback, fencing, deletion, and least-privilege grants.
- Groq Free-plan status, model permissions, exact limits, live strict outputs, and ZDR setting are account checks still to be performed.
- Full-quota retrieval performance, the initial relevance threshold, table layout coverage, semantic support, and highlight accuracy require fixtures and measured runs. The default selection is all 20 ready documents.
- Clean-checkout startup, repository/demo links and final mock/live reviewer paths require rehearsal.
