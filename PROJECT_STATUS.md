# FindBack AI — Project Status

**Last Updated:** 2026-12-10  
**Current Phase:** Master Prompt 2 — Final Optimization, Security, Report Management, Testing & Deployment Readiness Complete

## Completed Milestones

- [x] **P0 — Production Persistence & Cloud Run Readiness:**
  - Verified live Firestore Native (`findback-ai-4163a`, `asia-south1`) persistence and restart-safe recovery workflow (`tests/integration/firestore-smoke.test.ts`).
  - Replaced full-collection Firestore scans with targeted single-field `:runQuery` queries, added optimistic concurrency preconditions (`currentDocument.updateTime`), and enforced `< 680 KB` compressed inline image limits (`< 1 MiB` Firestore document safety).
  - Hardened `getStorage()` to fail closed in production if `FIREBASE_PROJECT_ID` is unset, added `storage.ping()` to `/api/health`, rate-limited `/api/health?checkAi=true`, added `.dockerignore`, and fixed `Dockerfile` (`node:22-slim`, `public/`, `sharp` compatibility).
- [x] **P0 — Security, Matching Accuracy & Verification Quality:**
  - Added same-origin CSRF guard (`src/lib/auth/csrf.ts`), demo/real cohort isolation (`isDemo`), strong production `AUTH_SECRET` enforcement, and `zod@^4.6.7` upgrade resolving high-severity dependency advisory.
  - Replaced additive bonus inflation with strictly normalized `[0, 1]` weights (`Image 35% / Description 25% / Attributes 15% / Location 15% / Time 10%`) and explicit contradiction penalties.
  - Upgraded Ownership Verification to ask 1–3 non-leading, non-repetitive questions proportional to independent clues, evaluate vague/public-echo answers conservatively, and escalate thin evidence.
- [x] **P1 — My Reports Management & Expanded Testing:**
  - Added `GET/PATCH/DELETE /api/reports/[id]` supporting report editing, image replacement/removal, conditional reanalysis without duplicate matches/notifications, safe withdrawal of active-claim reports, archiving of recovered reports, and authorized deletion cleanup.
  - Added search, type/category/status filtering, sorting, edit modal, and accessible delete confirmation `<dialog>` in `src/app/reports/page.tsx`.
  - Expanded test suite to 30 Vitest unit/integration tests + 2 Playwright E2E/accessibility tests.
- [x] **P2 — Premium UI/UX & Accessibility Upgrade:**
  - Redesigned homepage with 2-column hero ("Lost doesn't mean gone."), illustrative SVG/CSS workflow preview, non-blocking skeleton metrics with retry, connected 4-agent pipeline, and 6-stage lifecycle timeline.
  - Upgraded `/matches` with side-by-side comparison and transparent score math, `/verify` with progress bar & attempt meter, `/claims` with 6-stage progress bar, `/auth` with isolated demo box, and `/agents` with expandable telemetry.

- [x] **Vercel Deployment Readiness & Multi-Mode Firestore Auth:**
  - Added server-only `src/lib/storage/firestore-auth.ts` supporting Vercel OIDC + GCP Workload Identity Federation (`wif-vercel-oidc` via `ExternalAccountClient`), `FIREBASE_SERVICE_ACCOUNT_JSON` (raw or base64 JSON), and local/Cloud Run ADC (`adc`) in priority order.
  - Configured `next.config.ts` (`VERCEL` builder compatibility while retaining Cloud Run `standalone` on Linux), added `export const maxDuration = 30` to AI-invoking API routes, and documented exact Vercel environment variables in `README.md` and `.env.example`.

## Actual Test Results

- `pnpm typecheck` (`tsc --noEmit`): **Passed** (0 errors).
- `pnpm lint` (`eslint`): **Passed** (0 errors, 0 warnings).
- `pnpm test` (`vitest run`): **29 passed | 1 skipped (live Firestore test gated by env)** across 5+1 files (`tests/unit/scoring.test.ts` 12 tests, `tests/unit/verification-and-security.test.ts` 7 tests, `tests/unit/gemini.test.ts` 5 tests, `tests/integration/workflow.test.ts` 2 tests, `tests/integration/report-management.test.ts` 3 tests).
- `RUN_LIVE_FIRESTORE_TEST=true vitest run tests/integration/firestore-smoke.test.ts`: **1/1 passed** (`25.4s` against live Firestore `findback-ai-4163a` in `asia-south1`).
- `pnpm build` (`next build`): **Passed** (all routes compiled cleanly).
- `pnpm exec playwright test` (`tests/e2e/recovery-flow.spec.ts`): **2/2 passed** (`8.4s` in Chromium).
- `pnpm audit --prod`: **0 high/critical vulnerabilities** (1 moderate transitive advisory in `google-auth-library > gaxios > uuid`).

## Known Blockers & Limitations

- **Cloud Run Billing / API Enablement:** `findback-ai-4163a` currently has `billingEnabled: false` and `run.googleapis.com` disabled; live Cloud Run deployment awaits billing/credits activation.
- **Previously Exposed Local Keys:** Any Gemini key previously used during local testing should be rotated in Google AI Studio and injected via Cloud Run Secret Manager before public deployment.

## Current Git Checkpoint

- Branch: `main` (updating with Master Prompt 2 commit next).

## Next Priority

1. Activate billing/credits on `findback-ai-4163a`, enable Cloud Run APIs, rotate `GEMINI_API_KEY` + generate fresh `AUTH_SECRET`, and execute the `gcloud run deploy` command in `README.md`.
2. Proceed to Master Prompt 3 after evaluating the live Cloud Run deployment.
