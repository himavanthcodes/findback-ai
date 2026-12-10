import { MAX_STORED_IMAGE_BYTES } from "../config";
import type {
  AgentEventRecord,
  ClaimRecord,
  ImageRecord,
  MatchRecord,
  NotificationRecord,
  RateLimitBucket,
  RecoveryStatus,
  ReportRecord,
  UserRecord,
  VerificationAnswer,
  VerificationEvaluation,
} from "../types";
import {
  isReportTransitionAllowed,
  WorkflowTransactionError,
} from "../workflow-transitions";
import {
  createFirestoreAuthProvider,
  type FirestoreAuthProvider,
} from "./firestore-auth";
import { FirestoreRestClient, type FirestoreDoc } from "./firestore-client";
import {
  assertReportOwnershipAndWorkspace,
  matchesNotificationCohort,
  prepareClaimCreation,
  prepareClaimDecisionAuthorization,
  prepareVerificationFinalization,
  prepareVerificationReservation,
  resolveReopenedReportStatus,
} from "./transaction-logic";
import type {
  AtomicClaimDecisionResult,
  AtomicClaimReservationResult,
  AtomicDeleteReportResult,
  AtomicEvaluationResult,
  AtomicWithdrawReportResult,
  ReportFilter,
  StorageAdapter,
  StorageDiagnostics,
} from "./types";

/**
 * Google Cloud Firestore storage adapter supporting:
 * - Vercel Workload Identity Federation (OIDC, zero static keys)
 * - FIREBASE_SERVICE_ACCOUNT_JSON (server-only JSON credentials)
 * - Application Default Credentials (local gcloud ADC / Cloud Run identity)
 */
export class FirestoreStorageAdapter implements StorageAdapter {
  private readonly projectId: string;
  private readonly gcsBucketName: string;
  private readonly client: FirestoreRestClient;

  constructor(
    projectId: string,
    gcsBucketName = "",
    authProvider?: FirestoreAuthProvider
  ) {
    this.projectId = projectId;
    this.gcsBucketName = gcsBucketName;
    const provider =
      authProvider ??
      createFirestoreAuthProvider({
        scopes: [
          "https://www.googleapis.com/auth/datastore",
          ...(gcsBucketName
            ? ["https://www.googleapis.com/auth/devstorage.read_write"]
            : []),
        ],
      });
    this.client = new FirestoreRestClient(projectId, provider);
  }

  getDiagnostics(): StorageDiagnostics {
    return {
      mode: "firestore",
      authMode: this.client.authProvider.mode,
      persistentInProd: true,
      imageStorage: this.gcsBucketName ? "gcs" : "firestore-inline",
      detail: `Connected to Google Cloud Firestore (project: ${this.projectId}, auth: ${this.client.authProvider.mode}).`,
    };
  }

  async ping(): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.client.requestJson(`${this.client.baseDocUrl}/users?pageSize=1`);
      return {
        ok: true,
        detail: `Firestore reachable (project: ${this.projectId}, auth: ${this.client.authProvider.mode}).`,
      };
    } catch (err) {
      return {
        ok: false,
        detail:
          err instanceof Error
            ? err.message
            : "Firestore connectivity check failed.",
      };
    }
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const users = await this.client.queryEqual<UserRecord>(
      "users",
      "email",
      email.trim().toLowerCase(),
      5
    );
    return users[0] ?? null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    return this.client.getDoc<UserRecord>("users", id);
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    const existing = await this.findUserByEmail(user.email);
    if (existing) throw new Error("A user with this email already exists.");
    return this.client.putDoc("users", user);
  }

  async listDemoUsers(): Promise<UserRecord[]> {
    return this.client.queryEqual<UserRecord>("users", "isDemo", true, 50);
  }

  async createReport(report: ReportRecord): Promise<ReportRecord> {
    return this.client.putDoc("reports", report);
  }

  async updateReport(
    id: string,
    patch: Partial<ReportRecord>
  ): Promise<ReportRecord | null> {
    const existing = await this.client.getDocWithMeta<ReportRecord>("reports", id);
    if (!existing) return null;
    const updated: ReportRecord = {
      ...existing.data,
      ...patch,
      id: existing.data.id,
      updatedAt: new Date().toISOString(),
    };
    return this.client.putDoc("reports", updated, existing.updateTime);
  }

  async deleteReport(id: string): Promise<boolean> {
    return this.client.deleteDoc("reports", id);
  }

  async getReportById(id: string): Promise<ReportRecord | null> {
    return this.client.getDoc<ReportRecord>("reports", id);
  }

  async listReports(filter?: ReportFilter): Promise<ReportRecord[]> {
    let list: ReportRecord[];
    if (filter?.userId) {
      list = await this.client.queryAllEqual<ReportRecord>("reports", "userId", filter.userId);
    } else if (filter?.demoWorkspaceId) {
      list = await this.client.queryAllEqual<ReportRecord>(
        "reports",
        "demoWorkspaceId",
        filter.demoWorkspaceId
      );
    } else if (filter?.type) {
      list = await this.client.queryAllEqual<ReportRecord>("reports", "type", filter.type);
    } else if (filter?.category) {
      list = await this.client.queryAllEqual<ReportRecord>(
        "reports",
        "category",
        filter.category
      );
    } else {
      list = await this.client.listCollection<ReportRecord>("reports", 200);
    }

    if (filter?.userId) list = list.filter((r) => r.userId === filter.userId);
    if (filter?.type) list = list.filter((r) => r.type === filter.type);
    if (filter?.category) list = list.filter((r) => r.category === filter.category);
    if (filter?.status) list = list.filter((r) => r.status === filter.status);
    if (filter?.demoWorkspaceId !== undefined) {
      list = list.filter((r) => (r.demoWorkspaceId || "") === filter.demoWorkspaceId);
    }
    if (filter?.includeArchived === false) list = list.filter((r) => !r.isArchived);

    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const offset = filter?.offset && filter.offset > 0 ? filter.offset : 0;
    if (filter?.limit && filter.limit > 0) {
      return list.slice(offset, offset + filter.limit);
    }
    return offset > 0 ? list.slice(offset) : list;
  }

  async saveImage(image: ImageRecord): Promise<ImageRecord> {
    const rawBytes = Buffer.from(image.dataBase64, "base64").length;
    if (!this.gcsBucketName && rawBytes > MAX_STORED_IMAGE_BYTES) {
      throw new Error(
        `Image payload (${Math.round(rawBytes / 1024)} KB) exceeds the ${Math.round(
          MAX_STORED_IMAGE_BYTES / 1024
        )} KB Firestore inline document safety limit.`
      );
    }

    if (this.gcsBucketName) {
      const token = await this.client.getAccessToken();
      const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(
        this.gcsBucketName
      )}/o?uploadType=media&name=${encodeURIComponent(`images/${image.id}`)}`;
      const res = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": image.mimeType,
        },
        body: Buffer.from(image.dataBase64, "base64"),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`GCS image upload failed (${res.status})`);
      await this.client.putDoc("images", { ...image, dataBase64: "" });
      return image;
    }
    return this.client.putDoc("images", image);
  }

  async getImageById(id: string): Promise<ImageRecord | null> {
    const meta = await this.client.getDoc<ImageRecord>("images", id);
    if (!meta) return null;
    if (this.gcsBucketName && !meta.dataBase64) {
      const token = await this.client.getAccessToken();
      const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
        this.gcsBucketName
      )}/o/${encodeURIComponent(`images/${meta.id}`)}?alt=media`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return null;
      return {
        ...meta,
        dataBase64: Buffer.from(await res.arrayBuffer()).toString("base64"),
      };
    }
    return meta;
  }

  async updateImage(
    id: string,
    patch: Partial<ImageRecord>
  ): Promise<ImageRecord | null> {
    const existing = await this.client.getDocWithMeta<ImageRecord>("images", id);
    if (!existing) return null;
    const updated: ImageRecord = {
      ...existing.data,
      ...patch,
      id: existing.data.id,
    };
    await this.client.putDoc("images", updated, existing.updateTime);
    return updated;
  }

  async deleteImage(id: string): Promise<boolean> {
    return this.client.deleteDoc("images", id);
  }

  async createMatch(match: MatchRecord): Promise<MatchRecord> {
    const existing = await this.findMatchByReports(
      match.lostReportId,
      match.foundReportId
    );
    if (existing) return existing;
    const { record } = await this.client.putDocIfNotExists("matches", match);
    return record;
  }

  async updateMatch(
    id: string,
    patch: Partial<MatchRecord>
  ): Promise<MatchRecord | null> {
    const existing = await this.client.getDocWithMeta<MatchRecord>("matches", id);
    if (!existing) return null;
    const updated: MatchRecord = {
      ...existing.data,
      ...patch,
      id: existing.data.id,
      updatedAt: new Date().toISOString(),
    };
    return this.client.putDoc("matches", updated, existing.updateTime);
  }

  async getMatchById(id: string): Promise<MatchRecord | null> {
    return this.client.getDoc<MatchRecord>("matches", id);
  }

  async findMatchByReports(
    lostReportId: string,
    foundReportId: string
  ): Promise<MatchRecord | null> {
    const matches = await this.client.queryAllEqual<MatchRecord>(
      "matches",
      "lostReportId",
      lostReportId
    );
    return matches.find((m) => m.foundReportId === foundReportId) ?? null;
  }

  async listMatchesByReportId(
    reportId: string,
    tx?: string
  ): Promise<MatchRecord[]> {
    const [asLost, asFound] = await Promise.all([
      this.client.queryAllEqual<MatchRecord>("matches", "lostReportId", reportId, tx),
      this.client.queryAllEqual<MatchRecord>("matches", "foundReportId", reportId, tx),
    ]);
    const map = new Map<string, MatchRecord>();
    for (const m of [...asLost, ...asFound]) map.set(m.id, m);
    return Array.from(map.values());
  }

  async deleteMatchesByReportId(reportId: string): Promise<number> {
    const matches = await this.listMatchesByReportId(reportId);
    let count = 0;
    for (const m of matches) {
      if (await this.client.deleteDoc("matches", m.id)) count += 1;
    }
    return count;
  }

  async listMatchesForUser(userId: string): Promise<MatchRecord[]> {
    const [asLost, asFound] = await Promise.all([
      this.client.queryAllEqual<MatchRecord>("matches", "lostUserId", userId),
      this.client.queryAllEqual<MatchRecord>("matches", "foundUserId", userId),
    ]);
    const map = new Map<string, MatchRecord>();
    for (const m of [...asLost, ...asFound]) map.set(m.id, m);
    return Array.from(map.values()).sort(
      (a, b) => b.overallScore - a.overallScore
    );
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    const list = await this.client.listCollection<MatchRecord>("matches", 200);
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createClaim(claim: ClaimRecord): Promise<ClaimRecord> {
    const { record } = await this.client.putDocIfNotExists("claims", claim);
    return record;
  }

  async createClaimAtomic(params: {
    claim: ClaimRecord;
    matchId: string;
    lostReportId: string;
    foundReportId: string;
  }): Promise<{ created: boolean; claim: ClaimRecord }> {
    return this.client.runTransaction<{ created: boolean; claim: ClaimRecord }>(
      async (tx) => {
        const existingByMatch = await this.client.queryEqual<ClaimRecord>(
          "claims",
          "matchId",
          params.matchId,
          5,
          tx
        );
        if (existingByMatch.length > 0) {
          return { writes: [], result: { created: false, claim: existingByMatch[0] } };
        }

        const [foundSnap, lostSnap, matchSnap, foundClaims] = await Promise.all([
          this.client.getDocWithMeta<ReportRecord>("reports", params.foundReportId, tx),
          this.client.getDocWithMeta<ReportRecord>("reports", params.lostReportId, tx),
          this.client.getDocWithMeta<MatchRecord>("matches", params.matchId, tx),
          this.client.queryAllEqual<ClaimRecord>(
            "claims",
            "foundReportId",
            params.foundReportId,
            tx
          ),
        ]);

        const { updatedMatch, updatedLostReport, updatedFoundReport } =
          prepareClaimCreation({
            claim: params.claim,
            foundReport: foundSnap?.data ?? null,
            lostReport: lostSnap?.data ?? null,
            match: matchSnap?.data ?? null,
            existingFoundClaims: foundClaims,
          });

        const writes: Array<Record<string, unknown>> = [
          {
            update: {
              name: this.client.docPath("claims", params.claim.id),
              ...this.client.encodeDoc(params.claim),
            },
            currentDocument: { exists: false },
          },
          {
            update: {
              name: this.client.docPath("matches", updatedMatch.id),
              ...this.client.encodeDoc(updatedMatch),
            },
          },
        ];
        if (updatedLostReport) {
          writes.push({
            update: {
              name: this.client.docPath("reports", updatedLostReport.id),
              ...this.client.encodeDoc(updatedLostReport),
            },
          });
        }
        if (updatedFoundReport) {
          writes.push({
            update: {
              name: this.client.docPath("reports", updatedFoundReport.id),
              ...this.client.encodeDoc(updatedFoundReport),
            },
          });
        }

        return { writes, result: { created: true, claim: params.claim } };
      }
    );
  }

  async reserveVerificationAttemptAtomic(params: {
    claimId: string;
    claimantId: string;
    actorDemoWorkspaceId?: string;
    maxAttempts: number;
    answers: VerificationAnswer[];
  }): Promise<AtomicClaimReservationResult> {
    return this.client.runTransaction(async (tx) => {
      const snap = await this.client.getDocWithMeta<ClaimRecord>(
        "claims",
        params.claimId,
        tx
      );
      const { updatedClaim, attemptNumber } = prepareVerificationReservation({
        claim: snap?.data ?? null,
        claimantId: params.claimantId,
        actorDemoWorkspaceId: params.actorDemoWorkspaceId,
        maxAttempts: params.maxAttempts,
        answers: params.answers,
      });

      return {
        writes: [
          {
            update: {
              name: this.client.docPath("claims", updatedClaim.id),
              ...this.client.encodeDoc(updatedClaim),
            },
          },
        ],
        result: { claim: updatedClaim, attemptNumber },
      };
    });
  }

  async finalizeVerificationEvaluationAtomic(params: {
    claimId: string;
    expectedAttemptCount: number;
    evaluation: VerificationEvaluation;
  }): Promise<AtomicEvaluationResult> {
    return this.client.runTransaction<AtomicEvaluationResult>(async (tx) => {
      const snap = await this.client.getDocWithMeta<ClaimRecord>(
        "claims",
        params.claimId,
        tx
      );
      const { applied, updatedClaim } = prepareVerificationFinalization({
        claim: snap?.data ?? null,
        expectedAttemptCount: params.expectedAttemptCount,
        evaluation: params.evaluation,
      });
      if (!applied) return { writes: [], result: { applied: false, claim: updatedClaim } };

      const now = updatedClaim.updatedAt;
      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: this.client.docPath("claims", updatedClaim.id),
            ...this.client.encodeDoc(updatedClaim),
          },
        },
      ];

      const [matchSnap, lostSnap, foundSnap] = await Promise.all([
        this.client.getDocWithMeta<MatchRecord>("matches", updatedClaim.matchId, tx),
        this.client.getDocWithMeta<ReportRecord>("reports", updatedClaim.lostReportId, tx),
        this.client.getDocWithMeta<ReportRecord>("reports", updatedClaim.foundReportId, tx),
      ]);
      if (matchSnap && matchSnap.data.status === "verification_pending") {
        writes.push({
          update: {
            name: this.client.docPath("matches", matchSnap.data.id),
            ...this.client.encodeDoc({ ...matchSnap.data, status: "claim_review", updatedAt: now }),
          },
        });
      }
      for (const rSnap of [lostSnap, foundSnap]) {
        if (rSnap && isReportTransitionAllowed(rSnap.data.status, "claim_review")) {
          writes.push({
            update: {
              name: this.client.docPath("reports", rSnap.data.id),
              ...this.client.encodeDoc({ ...rSnap.data, status: "claim_review", updatedAt: now }),
            },
          });
        }
      }

      return { writes, result: { applied: true, claim: updatedClaim } };
    });
  }

  async commitClaimDecisionAtomic(params: {
    claimId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
    action: "approve" | "reject" | "recover" | "cancel";
    decisionNote?: string;
  }): Promise<AtomicClaimDecisionResult> {
    return this.client.runTransaction(async (tx) => {
      const claimSnap = await this.client.getDocWithMeta<ClaimRecord>(
        "claims",
        params.claimId,
        tx
      );
      const rawClaim = claimSnap?.data ?? null;
      const [matchSnap, lostSnap, foundSnap, foundClaims, lostClaims] =
        rawClaim
          ? await Promise.all([
              this.client.getDocWithMeta<MatchRecord>("matches", rawClaim.matchId, tx),
              this.client.getDocWithMeta<ReportRecord>("reports", rawClaim.lostReportId, tx),
              this.client.getDocWithMeta<ReportRecord>("reports", rawClaim.foundReportId, tx),
              this.client.queryAllEqual<ClaimRecord>("claims", "foundReportId", rawClaim.foundReportId, tx),
              this.client.queryAllEqual<ClaimRecord>("claims", "lostReportId", rawClaim.lostReportId, tx),
            ])
          : [null, null, null, [], []];

      const lostReport = lostSnap?.data ?? null;
      const foundReport = foundSnap?.data ?? null;

      const { claim, targetStatus } = prepareClaimDecisionAuthorization({
        claim: rawClaim,
        actorId: params.actorId,
        actorDemoWorkspaceId: params.actorDemoWorkspaceId,
        action: params.action,
        foundReport,
        lostReport,
        competingClaims: [...foundClaims, ...lostClaims],
      });

      const now = new Date().toISOString();
      const handoverInstructions =
        targetStatus === "approved" || targetStatus === "recovered"
          ? foundReport?.handoverInstructions || claim.handoverInstructions
          : null;

      const updatedClaim: ClaimRecord = {
        ...claim,
        status: targetStatus,
        decisionNote: params.decisionNote ?? claim.decisionNote,
        handoverInstructions,
        updatedAt: now,
      };
      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: this.client.docPath("claims", updatedClaim.id),
            ...this.client.encodeDoc(updatedClaim),
          },
        },
      ];

      let updatedMatch: MatchRecord | null = matchSnap?.data ?? null;
      if (matchSnap) {
        updatedMatch = { ...matchSnap.data, status: targetStatus, updatedAt: now };
        writes.push({
          update: {
            name: this.client.docPath("matches", updatedMatch.id),
            ...this.client.encodeDoc(updatedMatch),
          },
        });
      }

      let updatedLost = lostReport;
      let updatedFound = foundReport;
      let reopenedLostStatus: RecoveryStatus | undefined;
      let reopenedFoundStatus: RecoveryStatus | undefined;

      if (targetStatus === "approved" || targetStatus === "recovered") {
        if (lostReport && isReportTransitionAllowed(lostReport.status, targetStatus)) {
          updatedLost = { ...lostReport, status: targetStatus, updatedAt: now };
          writes.push({
            update: { name: this.client.docPath("reports", updatedLost.id), ...this.client.encodeDoc(updatedLost) },
          });
        }
        if (foundReport && isReportTransitionAllowed(foundReport.status, targetStatus)) {
          updatedFound = { ...foundReport, status: targetStatus, updatedAt: now };
          writes.push({
            update: { name: this.client.docPath("reports", updatedFound.id), ...this.client.encodeDoc(updatedFound) },
          });
        }
      } else {
        const excluded = new Set([claim.matchId]);
        const [lostMatches, foundMatches] = await Promise.all([
          lostReport ? this.listMatchesByReportId(lostReport.id, tx) : Promise.resolve([]),
          foundReport ? this.listMatchesByReportId(foundReport.id, tx) : Promise.resolve([]),
        ]);
        if (lostReport) {
          const next = resolveReopenedReportStatus(lostReport, lostMatches, excluded);
          if (next) {
            reopenedLostStatus = next;
            updatedLost = { ...lostReport, status: next, updatedAt: now };
            writes.push({ update: { name: this.client.docPath("reports", updatedLost.id), ...this.client.encodeDoc(updatedLost) } });
          }
        }
        if (foundReport) {
          const next = resolveReopenedReportStatus(foundReport, foundMatches, excluded);
          if (next) {
            reopenedFoundStatus = next;
            updatedFound = { ...foundReport, status: next, updatedAt: now };
            writes.push({ update: { name: this.client.docPath("reports", updatedFound.id), ...this.client.encodeDoc(updatedFound) } });
          }
        }
      }

      return {
        writes,
        result: {
          claim: updatedClaim,
          match: updatedMatch,
          lostReport: updatedLost,
          foundReport: updatedFound,
          reopenedLostStatus,
          reopenedFoundStatus,
        },
      };
    });
  }

  async withdrawReportAtomic(params: {
    reportId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
  }): Promise<AtomicWithdrawReportResult> {
    return this.client.runTransaction<AtomicWithdrawReportResult>(async (tx) => {
      const snap = await this.client.getDocWithMeta<ReportRecord>("reports", params.reportId, tx);
      const existing = snap?.data ?? null;
      assertReportOwnershipAndWorkspace(existing, params.actorId, params.actorDemoWorkspaceId, "withdraw");
      if (existing.status === "approved" || existing.status === "recovered") {
        throw new WorkflowTransactionError(
          "Approved or recovered reports cannot be withdrawn; archive instead.",
          409
        );
      }

      const relatedMatches = await this.listMatchesByReportId(existing.id, tx);
      const relatedClaims = (
        await Promise.all(
          relatedMatches.map((m) => this.client.queryEqual<ClaimRecord>("claims", "matchId", m.id, 5, tx))
        )
      ).flat();

      if (relatedClaims.some((c) => c.status === "approved" || c.status === "recovered")) {
        throw new WorkflowTransactionError(
          "Approved or recovered claims exist on this report; archive instead.",
          409
        );
      }

      const now = new Date().toISOString();
      const writes: Array<Record<string, unknown>> = [];
      const cancelledClaimIds: string[] = [];
      for (const c of relatedClaims) {
        if (c.status === "verification_pending" || c.status === "claim_review") {
          writes.push({
            update: {
              name: this.client.docPath("claims", c.id),
              ...this.client.encodeDoc({ ...c, status: "cancelled", decisionNote: "Parent report withdrawn by owner.", updatedAt: now }),
            },
          });
          cancelledClaimIds.push(c.id);
        }
      }

      const cancelledMatchIds: string[] = [];
      const counterpartIds = new Set<string>();
      for (const m of relatedMatches) {
        if (m.status !== "approved" && m.status !== "recovered" && m.status !== "cancelled") {
          writes.push({ update: { name: this.client.docPath("matches", m.id), ...this.client.encodeDoc({ ...m, status: "cancelled", updatedAt: now }) } });
          cancelledMatchIds.push(m.id);
          counterpartIds.add(m.lostReportId === existing.id ? m.foundReportId : m.lostReportId);
        }
      }

      const excluded = new Set(cancelledMatchIds);
      for (const otherId of counterpartIds) {
        const otherSnap = await this.client.getDocWithMeta<ReportRecord>("reports", otherId, tx);
        if (!otherSnap || otherSnap.data.status === "approved" || otherSnap.data.status === "cancelled") continue;
        const otherMatches = await this.listMatchesByReportId(otherId, tx);
        const next = resolveReopenedReportStatus(otherSnap.data, otherMatches, excluded);
        if (next && next !== otherSnap.data.status) {
          writes.push({ update: { name: this.client.docPath("reports", otherId), ...this.client.encodeDoc({ ...otherSnap.data, status: next, updatedAt: now }) } });
        }
      }

      const withdrawn: ReportRecord = { ...existing, status: "cancelled", updatedAt: now };
      writes.push({ update: { name: this.client.docPath("reports", withdrawn.id), ...this.client.encodeDoc(withdrawn) } });
      return { writes, result: { report: withdrawn, cancelledMatchIds, cancelledClaimIds } };
    });
  }

  async deleteReportAtomic(params: {
    reportId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
  }): Promise<AtomicDeleteReportResult> {
    const result = await this.client.runTransaction<AtomicDeleteReportResult>(async (tx) => {
      const snap = await this.client.getDocWithMeta<ReportRecord>("reports", params.reportId, tx);
      const existing = snap?.data ?? null;
      assertReportOwnershipAndWorkspace(existing, params.actorId, params.actorDemoWorkspaceId, "delete");
      if (existing.status === "approved" || existing.status === "recovered") {
        throw new WorkflowTransactionError(
          "Approved or recovered reports cannot be deleted to preserve recovery records; archive instead.",
          409
        );
      }

      const [relatedMatches, relatedNotifications] = await Promise.all([
        this.listMatchesByReportId(existing.id, tx),
        this.client.queryAllEqual<NotificationRecord>("notifications", "relatedReportId", existing.id, tx),
      ]);
      const relatedClaims = (
        await Promise.all(
          relatedMatches.map((m) => this.client.queryEqual<ClaimRecord>("claims", "matchId", m.id, 5, tx))
        )
      ).flat();

      if (relatedClaims.some((c) => c.status !== "rejected" && c.status !== "cancelled")) {
        throw new WorkflowTransactionError(
          "This report has an active claim. Withdraw or cancel the claim before deleting.",
          409
        );
      }

      const now = new Date().toISOString();
      const writes: Array<Record<string, unknown>> = [];
      const deletedMatchIds = new Set(relatedMatches.map((m) => m.id));
      const counterpartIds = new Set(
        relatedMatches.map((m) => (m.lostReportId === existing.id ? m.foundReportId : m.lostReportId))
      );

      for (const otherId of counterpartIds) {
        const otherSnap = await this.client.getDocWithMeta<ReportRecord>("reports", otherId, tx);
        if (otherSnap && !otherSnap.data.isArchived && otherSnap.data.status === "potential_match") {
          const next = resolveReopenedReportStatus(otherSnap.data, await this.listMatchesByReportId(otherId, tx), deletedMatchIds);
          if (next === "reported") {
            writes.push({ update: { name: this.client.docPath("reports", otherId), ...this.client.encodeDoc({ ...otherSnap.data, status: "reported", updatedAt: now }) } });
          }
        }
      }

      for (const m of relatedMatches) writes.push({ delete: this.client.docPath("matches", m.id) });
      for (const c of relatedClaims) writes.push({ delete: this.client.docPath("claims", c.id) });
      for (const n of relatedNotifications) writes.push({ delete: this.client.docPath("notifications", n.id) });
      if (existing.imageId) writes.push({ delete: this.client.docPath("images", existing.imageId) });
      writes.push({ delete: this.client.docPath("reports", existing.id) });

      return {
        writes,
        result: {
          deletedMatches: relatedMatches.length,
          deletedClaims: relatedClaims.length,
          deletedImageId: existing.imageId,
          reportItemName: existing.itemName,
          isDemo: Boolean(existing.isDemo),
          demoWorkspaceId: existing.demoWorkspaceId,
        },
      };
    });

    if (this.gcsBucketName && result.deletedImageId) {
      const token = await this.client.getAccessToken().catch(() => "");
      if (token) {
        await fetch(
          `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.gcsBucketName)}/o/${encodeURIComponent(`images/${result.deletedImageId}`)}`,
          { method: "DELETE", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) }
        ).catch(() => {});
      }
    }

    return result;
  }

  async updateClaim(id: string, patch: Partial<ClaimRecord>): Promise<ClaimRecord | null> {
    const existing = await this.client.getDocWithMeta<ClaimRecord>("claims", id);
    if (!existing) return null;
    return this.client.putDoc(
      "claims",
      { ...existing.data, ...patch, id: existing.data.id, updatedAt: new Date().toISOString() },
      existing.updateTime
    );
  }

  async getClaimById(id: string): Promise<ClaimRecord | null> {
    return this.client.getDoc<ClaimRecord>("claims", id);
  }

  async getClaimByMatchId(matchId: string): Promise<ClaimRecord | null> {
    const claims = await this.client.queryEqual<ClaimRecord>("claims", "matchId", matchId, 5);
    return claims[0] ?? null;
  }

  async listClaimsByFoundReportId(foundReportId: string): Promise<ClaimRecord[]> {
    return this.client.queryAllEqual<ClaimRecord>("claims", "foundReportId", foundReportId);
  }

  async deleteClaim(id: string): Promise<boolean> {
    return this.client.deleteDoc("claims", id);
  }

  async listClaimsForUser(userId: string): Promise<ClaimRecord[]> {
    const [asClaimant, asFinder] = await Promise.all([
      this.client.queryAllEqual<ClaimRecord>("claims", "claimantId", userId),
      this.client.queryAllEqual<ClaimRecord>("claims", "finderId", userId),
    ]);
    const map = new Map<string, ClaimRecord>();
    for (const c of [...asClaimant, ...asFinder]) map.set(c.id, c);
    return Array.from(map.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createNotification(notification: NotificationRecord): Promise<NotificationRecord> {
    const { record } = await this.client.putDocIfNotExists("notifications", notification);
    return record;
  }

  async deleteNotificationsByReportId(reportId: string): Promise<number> {
    const items = await this.client.queryAllEqual<NotificationRecord>("notifications", "relatedReportId", reportId);
    let count = 0;
    for (const item of items) {
      if (await this.client.deleteDoc("notifications", item.id)) count += 1;
    }
    return count;
  }

  async listNotificationsForUser(userId: string): Promise<NotificationRecord[]> {
    const list = await this.client.queryAllEqual<NotificationRecord>("notifications", "userId", userId);
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async countUnreadNotifications(userId: string, isDemo = false, demoWorkspaceId?: string): Promise<number> {
    const list = await this.client.queryAllEqual<NotificationRecord>("notifications", "userId", userId);
    return list.filter((n) => !n.read && matchesNotificationCohort(n, userId, isDemo, demoWorkspaceId)).length;
  }

  async markNotificationRead(id: string, userId: string, isDemo?: boolean, demoWorkspaceId?: string): Promise<NotificationRecord | null> {
    const existing = await this.client.getDocWithMeta<NotificationRecord>("notifications", id);
    if (!existing || !matchesNotificationCohort(existing.data, userId, isDemo, demoWorkspaceId)) return null;
    return this.client.putDoc("notifications", { ...existing.data, read: true }, existing.updateTime);
  }

  async markAllNotificationsRead(userId: string, isDemo?: boolean, demoWorkspaceId?: string): Promise<number> {
    const mine = await this.listNotificationsForUser(userId);
    let count = 0;
    for (const item of mine) {
      if (!item.read && matchesNotificationCohort(item, userId, isDemo, demoWorkspaceId)) {
        await this.client.putDoc("notifications", { ...item, read: true });
        count += 1;
      }
    }
    return count;
  }

  async recordAgentEvent(event: AgentEventRecord): Promise<AgentEventRecord> {
    return this.client.putDoc("agentEvents", event);
  }

  async listAgentEvents(limit = 60): Promise<AgentEventRecord[]> {
    try {
      const rows = await this.client.requestJson<Array<{ document?: FirestoreDoc }>>(
        `${this.client.baseDocUrl}:runQuery`,
        {
          method: "POST",
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: "agentEvents" }],
              orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
              limit,
            },
          }),
        }
      );
      return rows
        .map((r) => (r.document ? this.client.decodeDoc<AgentEventRecord>(r.document) : null))
        .filter((x): x is AgentEventRecord => Boolean(x));
    } catch {
      const all = await this.client.listCollection<AgentEventRecord>("agentEvents", 200);
      return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
    }
  }

  async consumeRateLimit(key: string, maxRequests: number, windowMs: number): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
    const safeId = `rl_${Buffer.from(key).toString("base64url").slice(0, 64)}`;
    return this.client.runTransaction<{ allowed: boolean; remaining: number; retryAfterSeconds: number }>(async (tx) => {
      const now = Date.now();
      const cutoff = now - windowMs;
      const snap = await this.client.getDocWithMeta<RateLimitBucket>("rateLimits", safeId, tx);
      const existing = (snap?.data?.timestamps || []).filter((t) => t > cutoff);

      if (existing.length >= maxRequests) {
        const oldest = existing[0] ?? now;
        return {
          writes: [],
          result: { allowed: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)) },
        };
      }

      const nextBucket: RateLimitBucket = { key: safeId, timestamps: [...existing, now] };
      return {
        writes: [{ update: { name: this.client.docPath("rateLimits", safeId), ...this.client.encodeDoc({ id: safeId, ...nextBucket }) } }],
        result: { allowed: true, remaining: Math.max(0, maxRequests - nextBucket.timestamps.length), retryAfterSeconds: 0 },
      };
    });
  }
}
