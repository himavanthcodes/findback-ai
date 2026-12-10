# FindBack AI

**Lost doesn't mean gone.**  
*Intelligent matching. Secure verification. Successful reunions.*

FindBack AI is a full-stack AI-powered Lost & Found platform built for educational institutions, public spaces, and large events. It connects lost-item reports with found-item submissions using multimodal intelligence, normalized explainable matching, private ownership verification, persistent in-app notifications, and a coordinated four-agent recovery workflow.

---

## Official Problem Statement

**The Lost & Found Detective** (Domain: Campus Life | Automation | Image Intelligence | Multi-Agent Collaboration)

Educational institutions, public spaces, and large events frequently experience cases of lost and misplaced belongings, such as identification cards, electronic devices, wallets, books, and personal accessories. Identifying and returning these items to their rightful owners is often a manual and time-consuming process, as lost and found reports are maintained separately and matching information is difficult.

FindBack AI autonomously analyzes images, descriptions, timestamps, and locations to identify potential matches, verify ownership through non-leading questions derived from private clues, notify users, and facilitate recovery through a secure human-confirmed lifecycle.

---

## Application Architecture & Four-Agent Workflow

- **Frontend:** Next.js 16.5 (App Router, React 19, TypeScript, Tailwind CSS v4) with WCAG 2.2 AA semantics, responsive mobile layout, native `<dialog>` confirmation/edit modals, and live backend metrics.
- **Backend APIs:** Next.js Route Handlers with server-side session validation, CSRF origin checks, sliding-window rate limiting, and Zod input validation.
- **Coordinated Multi-Agent Pipeline (`src/lib/agents/coordinator.ts`):**
  1. **Item Intelligence Agent (`src/lib/agents/item-intelligence.ts`):** Compresses images (`sharp`), analyzes uploaded photos once via Gemini multimodal JSON extraction, normalizes item attributes, classifies genuine sensitive IDs/documents accurately, and falls back deterministically when AI is unavailable.
  2. **Match Detective Agent (`src/lib/agents/match-detective.ts`):** Pre-filters compatible opposite-type reports (with demo/real cohort isolation and archived-item exclusion), performs bounded pairwise Gemini visual comparisons only when both reports include photos, recalculates existing matches on edit/retry without creating duplicates, and computes explainable normalized scores.
  3. **Ownership Verification Agent (`src/lib/agents/ownership-verification.ts`):** Generates 1–3 non-leading, non-repetitive questions from private clues without revealing expected answers, evaluates claimant responses conservatively on the server (with prompt-injection delimiting), enforces attempt limits (`MAX_VERIFICATION_ATTEMPTS=3`), and escalates uncertain/thin-evidence claims for human review.
  4. **Recovery Coordinator Agent (`src/lib/agents/recovery-coordinator.ts`):** Dispatches persistent notifications, guards lifecycle transitions (`Reported → Potential Match → Verification Pending → Claim Review → Approved → Recovered`, plus `Rejected`/`Cancelled`), prevents duplicate recovery and conflicting claims, and logs real execution events.

---

## Normalized Matching Algorithm (`src/lib/agents/scoring.ts`)

- **Normalized Weights (Sum = 1.00):**
  - **Image Intelligence:** 35% (when both reports have images and visual AI comparison succeeds)
  - **Description Similarity:** 25%
  - **Attributes (Category, Brand & Color):** 15% (consolidated without double-counting)
  - **Location Compatibility:** 15%
  - **Timestamp Alignment:** 10%
- **Missing Image Handling:** Weights are re-normalized proportionally across Description, Attributes, Location, and Time (`Image = 0%`). No artificial image similarity is ever assigned.
- **Contradiction Penalties:** Explicit brand mismatches, disjoint primary colors, incompatible categories, or implausible timelines (`found` >24h before `lost`) apply transparent subtractive adjustments (`weightedBaseScore - contradictionPenalty = overallScore`).
- **UI Transparency:** Every match card explicitly distinguishes `No Photo`, `AI Unavailable`, `Not Compared`, and completed visual scores (`%`), displaying the exact arithmetic breakdown and reminding users that even identical images never prove physical item ownership.

---

## Google Services Integration

- **Google Gemini API (`@google/genai`):**
  - Interactions API (`gemini-3.5-flash-lite` primary, `gemini-3.8-flash` fallback) with Zod schema enforcement, `retries: { strategy: "none" }` + `timeout_ms` + `AbortSignal.timeout`, per-model daily-quota cooldown circuit breaker, and deterministic fallback.
- **Google Cloud Firestore (`src/lib/storage/firestore-adapter.ts` & `firestore-auth.ts`):**
  - Native mode (`asia-south1`, project `findback-ai-4163a`) via `google-auth-library` REST client with single-field `runQuery` filters, optimistic concurrency (`currentDocument.updateTime`) on critical updates, and inline image compression enforcing `< 680 KB` raw (`< 1 MiB` Firestore document safety limit).
  - Supports three server-only authentication modes automatically:
    1. **Vercel OIDC + GCP Workload Identity Federation (`wif-vercel-oidc`):** Zero static private keys using `GCP_WORKLOAD_IDENTITY_PROVIDER` + `GCP_SERVICE_ACCOUNT_EMAIL`.
    2. **Service Account JSON (`service-account-json`):** Server-only `FIREBASE_SERVICE_ACCOUNT_JSON` (raw or base64 JSON).
    3. **Application Default Credentials (`adc`):** Local `gcloud` ADC (`GOOGLE_APPLICATION_CREDENTIALS`) and Cloud Run attached service account identity.
  - Local dev adapter (`src/lib/storage/local-adapter.ts`) is strictly isolated to local development and automated tests; production fails closed if `FIREBASE_PROJECT_ID` is unset.

---

## Security & Accessibility Measures

- **Security:** `scrypt` salted password hashing, HMAC-SHA256 `HttpOnly` `SameSite=Lax` session cookies, production `AUTH_SECRET` strength guard, same-origin CSRF checks (`src/lib/auth/csrf.ts`), magic-byte image validation, sliding-window rate limits (including `/api/health?checkAi=true`), demo-to-real cohort isolation, strict redaction of `privateCharacteristics`, `handoverInstructions`, and sensitive ID/document images (`src/lib/sanitize.ts`).
- **Accessibility:** Semantic landmarks (`<header>`, `<nav>`, `<main>`, `<search>`, `<footer>`), skip-to-content link, single `<h1>` per page, explicit `<label for>` + `aria-describedby` associations, native `<dialog>` modals with `autoFocus` on safe Cancel buttons, high-contrast `:focus-visible` outlines, icon+text status badges, `prefers-reduced-motion` support, and verified zero horizontal overflow at `375px` mobile width.

---

## Automated Test Results & Performance

- `pnpm install --frozen-lockfile`: **Passed** (pinned `packageManager: pnpm@12.9.1`, `.github/workflows/ci.yml` CI verified on clean Linux checkout)
- `pnpm typecheck` (`tsc --noEmit`): **Passed** (0 errors)
- `pnpm lint` (`eslint`): **Passed** (0 errors, 0 warnings)
- `pnpm test` (`vitest run`): **44/44 passed** across 8 unit/integration files (plus 1 live Firestore test gated by `RUN_LIVE_FIRESTORE_TEST=true`)
- Live Firestore Smoke Test (`tests/integration/firestore-smoke.test.ts`): **1/1 passed** (`12.29s` atomic transactions + full Lost → Found → Match → Verification → Approval → Recovery + inline compressed image + oversized rejection against `findback-ai-4163a`)
- `pnpm exec playwright test` (`tests/e2e/recovery-flow.spec.ts`): **2/2 passed** (`4.9s` using Playwright managed Chromium — full recovery workflow + My Reports search/edit/delete + mobile overflow & keyboard skip-link check)
- `axe-core` WCAG 2.2 AA Audit: **0 violations** across all 9 routes (`/`, `/auth`, `/report/lost`, `/report/found`, `/reports`, `/matches`, `/verify`, `/claims`, `/agents`)
- `pnpm build` & `VERCEL=1 pnpm build`: **Passed**
- **Gemini Multimodal Latency:** Optimized from **74–93s** down to **~5.5s** total round-trip, strictly bounded within shared serverless deadlines (`20s` pipeline deadline inside `maxDuration=30`).

---

## Local & Evaluator Setup (No Private Credentials Required)

Evaluators can run the full test suite, build, and local app without Gemini or Google Cloud credentials (the app automatically runs in deterministic matching mode and can use an isolated local file adapter for test/evaluation runs, while preserving fail-closed production persistence when `ALLOW_LOCAL_STORAGE_IN_PROD` is unset):

1. Install dependencies (Node.js >= 20, `pnpm@12.9.1`):
   ```bash
   pnpm install --frozen-lockfile
   ```
2. Run static checks, automated unit/integration tests, and production build:
   ```bash
   pnpm typecheck
   pnpm lint
   pnpm test
   pnpm build
   ```
3. Run Playwright end-to-end tests using managed Chromium:
   ```bash
   pnpm exec playwright install chromium
   pnpm exec playwright test
   ```
4. For local development with optional Gemini/Firestore integration, copy `.env.example` to `.env.local` and configure:
   - `PORT=8080`
   - `AUTH_SECRET=<cryptographically-random-secret-min-32-chars>`
   - `GEMINI_API_KEY=<your-gemini-api-key>`
   - `GEMINI_MODEL=gemini-3.5-flash-lite`
   - `GEMINI_FALLBACK_MODEL=gemini-3.8-flash`
   - `FIREBASE_PROJECT_ID=findback-ai-4163a` (or omit locally to use isolated `.local-data` dev storage)
5. Start development server:
   ```bash
   pnpm dev
   ```
   Open [http://localhost:8080](http://localhost:8080).

---

## Vercel Deployment (Serverless with Firestore Persistence)

FindBack AI is fully compatible with Vercel (`next.config.ts` skips `standalone` output when `VERCEL=1`, uses `serverExternalPackages: ["sharp"]`, and sets `maxDuration = 30` on AI endpoints).

1. **Recommended Auth — Workload Identity Federation (Zero Static Keys):**
   - Enable **OIDC** in your Vercel project settings (uses Vercel's OIDC issuer `https://oidc.vercel.com/<team-slug>`).
   - In GCP (`findback-ai-4163a`), create a Workload Identity Pool & OIDC Provider for your Vercel issuer and grant `roles/iam.workloadIdentityUser` on `findback-vercel@findback-ai-4163a.iam.gserviceaccount.com` (which already holds `roles/datastore.user`).
   - Set these **server-only** Vercel Environment Variables:
     - `FIREBASE_PROJECT_ID=findback-ai-4163a`
     - `GCP_SERVICE_ACCOUNT_EMAIL=findback-vercel@findback-ai-4163a.iam.gserviceaccount.com`
     - `GCP_WORKLOAD_IDENTITY_PROVIDER=projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/<POOL_ID>/providers/<PROVIDER_ID>`
     - `AUTH_SECRET=<32+-char-random-secret>`
     - `GEMINI_API_KEY=<your-gemini-api-key>`
     - `GEMINI_MODEL=gemini-3.5-flash-lite`
     - `GEMINI_FALLBACK_MODEL=gemini-3.8-flash`
2. **Alternative Auth — `FIREBASE_SERVICE_ACCOUNT_JSON`:**
   - If Workload Identity Federation cannot be configured immediately, omit `GCP_*` variables and set `FIREBASE_SERVICE_ACCOUNT_JSON` (raw or base64-encoded JSON for `findback-vercel@findback-ai-4163a.iam.gserviceaccount.com`) alongside `FIREBASE_PROJECT_ID=findback-ai-4163a`, `AUTH_SECRET`, and `GEMINI_API_KEY`.
   - Never prefix any of these variables with `NEXT_PUBLIC_`.

---

## Cloud Run Deployment Instructions

1. Ensure the GCP project (`findback-ai-4163a`) has billing enabled and `run.googleapis.com`, `artifactregistry.googleapis.com`, `cloudbuild.googleapis.com`, and `firestore.googleapis.com` enabled.
2. Create a dedicated least-privilege runtime service account with `roles/datastore.user` (no local JSON key files in container; `.dockerignore` excludes `.env*` and `.local-data`).
   - *Cross-project note:* If Cloud Run deploys in a different GCP project than Firestore (`findback-ai-4163a`), grant the Cloud Run service account `roles/datastore.user` on project `findback-ai-4163a` and set `FIREBASE_PROJECT_ID=findback-ai-4163a`.
3. Build and deploy from source using the included `Dockerfile` (`node:22-slim`, `output: "standalone"`, `PORT=8080`):
   ```bash
   gcloud run deploy findback-ai \
     --source . \
     --region asia-south1 \
     --platform managed \
     --allow-unauthenticated \
     --port 8080 \
     --min-instances 0 \
     --max-instances 5 \
     --concurrency 40 \
     --memory 512Mi \
     --service-account findback-runner@findback-ai-4163a.iam.gserviceaccount.com \
     --set-env-vars "NODE_ENV=production,FIREBASE_PROJECT_ID=findback-ai-4163a,GEMINI_MODEL=gemini-3.5-flash-lite,GEMINI_FALLBACK_MODEL=gemini-3.8-flash" \
     --set-secrets "AUTH_SECRET=findback-auth-secret:latest,GEMINI_API_KEY=findback-gemini-key:latest"
   ```

---

## Known Limitations

- **Cloud Run Billing / API Enablement:** `gcloud billing projects describe findback-ai-4163a` shows `billingEnabled: false` and `run.googleapis.com` is not yet enabled, so live Cloud Run deployment awaits billing/credits activation.
- **Firestore Inline Image Cap:** Without Cloud Storage (`GCS_BUCKET_NAME`), compressed images are stored inline in Firestore (`<= 680 KB` raw to stay within Firestore's `1 MiB` document limit).
- **Gemini Primary Model Quota:** `gemini-3.8-flash` has a 20 RPD Free Tier quota; `gemini-3.5-flash-lite` is configured as the reliable primary multimodal model with `gemini-3.8-flash` as fallback.
