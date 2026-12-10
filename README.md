# FindBack AI

**Tagline:** *Lost something? Let AI find the connection.*

FindBack AI is an AI-powered Lost & Found platform built for educational institutions, public spaces, and large events. It connects lost-item reports with found-item submissions using multimodal intelligence, explainable weighted matching, private ownership verification, real-time in-app notifications, and a coordinated four-agent recovery workflow.

---

## Official Problem Statement

**The Lost & Found Detective** (Domain: Campus Life | Automation | Image Intelligence | Multi-Agent Collaboration)

Educational institutions, public spaces, and large events frequently experience cases of lost and misplaced belongings, such as identification cards, electronic devices, wallets, books, and personal accessories. Identifying and returning these items to their rightful owners is often a manual and time-consuming process, as lost and found reports are maintained separately and matching information is difficult.

FindBack AI autonomously analyzes images, descriptions, timestamps, and locations to identify potential matches, verify ownership through private evidence questions, notify users, and coordinate recovery through a secure human-confirmed lifecycle.

---

## Key Features

- **Secure Campus Authentication:** Server-side HMAC-signed `HttpOnly` session cookies (`scrypt` password hashing, rate limiting, and zero client-controlled `userId` trust), plus one-click demo campus accounts for evaluation.
- **Lost Item Reporting (`/report/lost`):** Structured form with optional photo upload (never blocked if user lacks a photo), dynamic weight adjustment, validation, and immediate matching.
- **Found Item Reporting (`/report/found`):** Captures public appearance separately from **private distinguishing characteristics** and **safe handover instructions**. Automatically restricts sensitive document/ID images.
- **Explainable Automatic Matching (`/matches`):** Configurable default weights (**Image 40% / Description 30% / Location 20% / Time 10%**), dynamic re-normalization when images are missing, candidate pre-filtering, duplicate-match prevention, and explicit separation of similarity score from verified ownership.
- **Ownership Verification (`/verify`):** Server-generated verification questions from hidden evidence (never revealing answers or asking for PINs/passwords), attempt limits (max 3 attempts), and AI recommendation escalation.
- **Recovery Lifecycle & Notifications (`/claims`, `/notifications`):** Persistent in-app notifications with unread counters and enforced state transitions: `Reported → Potential Match → Verification Pending → Claim Review → Approved → Recovered` (plus `Rejected` / `Cancelled`), preventing duplicate recovery.
- **Real Backend Agent Activity (`/agents`):** Live audit timeline derived exclusively from actual backend workflow executions.

---

## Multi-Agent Architecture

| Agent | File | Responsibilities |
| :--- | :--- | :--- |
| **1. Item Intelligence Agent** | `src/lib/agents/item-intelligence.ts` | Analyzes uploaded photos once via Gemini multimodal structured JSON, extracts normalized attributes, detects ID/document sensitivity, and falls back deterministically if Gemini is unavailable. |
| **2. Match Detective Agent** | `src/lib/agents/match-detective.ts` | Pre-filters compatible opposite-type reports, performs bounded pairwise Gemini visual comparisons only when both items have photos, computes explainable weighted scores, and prevents duplicate matches. |
| **3. Ownership Verification Agent** | `src/lib/agents/ownership-verification.ts` | Generates non-leaking questions from private clues, evaluates claimant answers securely on the server with prompt-injection delimiting, and escalates uncertain or likely claims for human finder confirmation. |
| **4. Recovery Coordinator Agent** | `src/lib/agents/recovery-coordinator.ts` | Enforces valid lifecycle transitions, prevents duplicate recovery, dispatches persistent notifications, and records immutable workflow events. |

Orchestrated by `src/lib/agents/coordinator.ts`.

---

## Google Services Used

- **Google Gemini API (`@google/genai`)**: Uses `ai.interactions.create` with structured JSON schemas (`gemini-3.8-flash` primary, `gemini-3.5-flash-lite` fallback) for multimodal image/text extraction, visual pair comparison, verification question generation, and answer evaluation.
- **Google Cloud Firestore & Cloud Storage (Production Adapter)**: `src/lib/storage/firestore-adapter.ts` connects via `google-auth-library` (Cloud Run ADC or `GOOGLE_APPLICATION_CREDENTIALS`) when `FIREBASE_PROJECT_ID` is configured, with a clean local JSON development adapter (`src/lib/storage/local-adapter.ts`) for local runs and automated tests.
- **Google Cloud Run Ready**: Configured with `output: "standalone"`, `PORT=8080`, and `Dockerfile`.

---

## Requirements Traceability Matrix

| Requirement Area | Implemented Module / Route | Verification Test |
| :--- | :--- | :--- |
| Authentication & Server Authorization | `src/lib/auth/*`, `src/app/api/auth/*`, `src/lib/sanitize.ts` | `tests/integration/workflow.test.ts`, `tests/e2e/recovery-flow.spec.ts` |
| Lost & Found Reporting + Validation | `src/lib/validation.ts`, `src/app/api/reports/route.ts`, `src/components/ReportForm.tsx` | `tests/unit/scoring.test.ts`, `tests/e2e/recovery-flow.spec.ts` |
| Sensitive Image & Private Clue Protection | `src/lib/sanitize.ts`, `src/app/api/images/[id]/route.ts` | `tests/integration/workflow.test.ts`, `tests/e2e/recovery-flow.spec.ts` |
| Multimodal Matching & Missing-Image Weighting | `src/lib/agents/scoring.ts`, `src/lib/agents/match-detective.ts` | `tests/unit/scoring.test.ts`, `tests/integration/workflow.test.ts` |
| Gemini Resilience, Retries & Fallback | `src/lib/ai/gemini.ts`, `src/lib/ai/deterministic.ts` | `tests/unit/gemini.test.ts`, `tests/integration/workflow.test.ts` |
| Ownership Verification & Attempt Limits | `src/lib/agents/ownership-verification.ts`, `src/app/api/claims/[id]/verify/route.ts` | `tests/integration/workflow.test.ts`, `tests/e2e/recovery-flow.spec.ts` |
| Notifications & Recovery Lifecycle | `src/lib/agents/recovery-coordinator.ts`, `src/app/api/claims/[id]/decision/route.ts`, `src/app/api/notifications/route.ts` | `tests/unit/scoring.test.ts`, `tests/integration/workflow.test.ts`, `tests/e2e/recovery-flow.spec.ts` |

---

## Local Setup & Environment Variables

1. Install dependencies:
   ```bash
   pnpm install
   ```
2. Copy `.env.example` to `.env.local` and configure values as needed:
   - `PORT=8080`
   - `AUTH_SECRET=<random-32+-char-secret>`
   - `GEMINI_API_KEY=<your-gemini-api-key>` (optional locally; deterministic fallback remains active if omitted)
   - `GEMINI_MODEL=gemini-3.8-flash`
   - `GEMINI_FALLBACK_MODEL=gemini-3.5-flash-lite`
   - `FIREBASE_PROJECT_ID=` (optional; enables Google Cloud Firestore persistence)
   - `GCS_BUCKET_NAME=` (optional; enables Google Cloud Storage for images)
3. Start development server:
   ```bash
   pnpm dev
   ```
   Open [http://localhost:8080](http://localhost:8080).

---

## Testing & Production Build

- **Typecheck & Lint:** `pnpm typecheck && pnpm lint`
- **Unit & Integration Tests (Vitest):** `pnpm test`
- **End-to-End Tests (Playwright):** `pnpm test:e2e`
- **Production Build:** `pnpm build`

---

## Deployment Guidance (Google Cloud Run)

1. Provision a Firestore database (Native mode) in your GCP project and optionally a GCS bucket for images.
2. Deploy from source or `Dockerfile` with environment variables `FIREBASE_PROJECT_ID`, `GCS_BUCKET_NAME`, `AUTH_SECRET`, `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.8-flash`, `GEMINI_FALLBACK_MODEL=gemini-3.5-flash-lite`.
3. Ensure the Cloud Run service account has `roles/datastore.user` and `roles/storage.objectAdmin`.

---

## Known Limitations

- **Local Persistence Mode:** When `FIREBASE_PROJECT_ID` is not set, FindBack AI uses `.local-data/findback-db.json` for local development. Local filesystem storage is non-persistent across Cloud Run container restarts; Firestore must be configured for production persistence.
- **Gemini Live API Key Verification:** If `GEMINI_API_KEY` is unset or external network is restricted, multimodal calls automatically degrade to deterministic attribute, description, location, and timestamp matching while allowing safe manual retry once credentials are configured.
