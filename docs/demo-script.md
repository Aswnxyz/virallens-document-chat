# Demo recording guide

Record a two-to-three minute walkthrough of the complete vertical slice: sign-up, private upload, indexed question answering, exact-page citation, version replacement, read-only history, and deletion. The default path uses the offline mock provider. It exercises the real database, pgvector retrieval, local embeddings, parser, worker, and citation file route without sending data to an external model. A live Groq option is documented below.

The recorded interface is the owner-accepted build at `106a703`.

## Before recording

1. Start the stack from the repository root using the [reviewer quickstart](../README.md#reviewer-quickstart-offline-mock-mode). Confirm `http://127.0.0.1:8080/health/ready` returns `{"status":"ready","provider":"mock"}`.
2. Generate the two synthetic PDFs. Version 1 reports **31** specimens; version 2 reports **73**. Both have the same filename and a second page so the citation and historical-file behavior are visible.

```sh
node --experimental-strip-types --input-type=module -e "import { fixturePdf } from './tests/g2/fixtures.ts'; import { writeFileSync, mkdirSync } from 'node:fs'; mkdirSync('artifacts/demo', { recursive: true }); writeFileSync('artifacts/demo/orchid-fixture.pdf', Buffer.from(fixturePdf(['ViralLens synthetic demo brief', 'Orchid survey counted exactly 31 specimens. Synthetic field observations were recorded under the same operating conditions.']))); writeFileSync('artifacts/demo/orchid-fixture-v2.pdf', Buffer.from(fixturePdf(['ViralLens synthetic demo brief', 'Orchid survey counted exactly 73 specimens. Synthetic field observations were recorded under the same operating conditions.'])));"
```

Both files are written under the ignored `artifacts/` directory. They contain no personal or customer data.

3. Use a fresh browser profile at 100% zoom, 1440 by 900 or 1280 by 800, with extensions, notifications, bookmarks, and unrelated tabs hidden. Close developer tools.
4. Rehearse once, then reset the stack with `docker compose down -v` and `docker compose up --build -d` so the recording starts empty. The reset deletes only that Compose project's local accounts, PDFs, versions, and chats.
5. Register with a neutral address such as `demo@example.test` and a password of at least 8 characters. Do not show a real credential, `.env`, API key, terminal history, or personal file path.
6. Confirm the page shows **Offline mock mode** before recording an answer.

## Live Groq recording option

To record with the real provider, start the app with the exact [Live Groq configuration](../README.md#live-groq-configuration) and verify `{"status":"ready","provider":"groq"}`. The account status shows **Groq connected** instead of the mock chip. Replace the mock narration with: "This review uses the verified Groq Free plan. Original PDFs and embeddings stay local; only the question and selected evidence are sent."

Groq Free-plan rate limits can make a turn fail. Rehearse once, keep the key and terminal out of frame, and use the same synthetic PDFs, questions, citation, replacement, read-only history, and deletion steps.

## Narration and shot list

Aim for 2:15 to 2:30. Pause briefly between actions rather than rushing.

| Time | On screen | Narration |
|---|---|---|
| 0:00–0:12 | ViralLens sign-in page | "ViralLens is a private, citation-first document workspace. Every answer stays tied to the original page it came from." |
| 0:12–0:22 | `/health/ready` JSON, then back to sign-in | "This review runs in offline mock mode. Retrieval, indexing, and citations are real; no external model is called." |
| 0:22–0:35 | Create the demo account and enter the empty Documents view | "Each account gets an isolated library. Sessions are server-side and the database is never exposed to the browser." |
| 0:35–0:55 | Upload `orchid-fixture.pdf`; wait for **Ready** | "Upload accepts a private PDF up to ten megabytes and two hundred pages. A background worker parses and chunks it, then creates local embeddings." |
| 0:55–1:15 | Start a chat and ask: **How many specimens did the Orchid survey count?** | "I can ask across the ready documents in this conversation. The answer is grounded only in retrieved evidence." |
| 1:15–1:35 | Open the **Page 2** citation; show the excerpt and rendered PDF | "The citation opens the exact page, version, and quote. The original bytes are served only to the owner of this workspace." |
| 1:35–1:55 | Open **Manage**, choose `orchid-fixture-v2.pdf`, replace, and show both versions | "Replacing a PDF creates a new version and immediately removes the old one from new answers. Both originals are retained for history." |
| 1:55–2:10 | Open the first chat, show **Read-only**, open its Version 1 citation | "Existing conversations become read-only. Their historical citations still open the original Version 1 page, even though Version 2 is current." |
| 2:10–2:22 | Start a new chat; ask the same question; show **73** and the Version 2 citation | "A new conversation retrieves the current version and answers from the replacement." |
| 2:22–2:35 | **Manage → Delete document**, confirm, show empty Documents and Chats | "Deleting a document purges every version, original file, index row, job, and conversation that used it." |
| 2:35–2:45 | Return to the Documents view | "This is the complete citation-first slice, running locally with no paid service or external fallback." |

If the recording platform has a hard three-minute limit, shorten the account creation and readiness shots; do not omit the historical citation or deletion.

## What to demonstrate

- [ ] Readiness reports `ready` with `provider: mock` for the default path, or `provider: groq` for the live option.
- [ ] Private upload reaches **Ready** without a page reload.
- [ ] The answer includes **31** and a **Page 2** citation.
- [ ] The citation shows the exact excerpt and the rendered original page.
- [ ] Replacement leaves two versions and makes the old chat **Read-only**.
- [ ] The historical citation still opens Version 1 with **31**.
- [ ] A new chat on Version 2 returns **73** and cites Version 2.
- [ ] Deletion removes the document and its chat from the workspace.
- [ ] No key, `.env`, real email, customer PDF, or terminal history appears.

## Recording options

- **Windows Game Bar:** `Win+G`, capture the browser window, and enable the microphone only if narrating live.
- **OBS Studio:** record the browser window at 1080p and 30 fps; use a noise-suppression filter if narrating live.
- Record the narration separately if it is easier to keep the demo moving, then align it to the shot list.

## Reset after recording

```sh
docker compose down -v
docker compose up --build -d
```

The next reviewer must download the pinned model with the quickstart's `corepack pnpm run g0:model` command if `.models/` is absent. Do not reuse the generated demo PDFs as evidence of real extraction quality; they exist only to make the lifecycle deterministic.
