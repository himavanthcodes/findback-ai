import fs from "node:fs";
import path from "node:path";
import { MAX_STORED_IMAGE_BYTES } from "../config";
import type {
  AgentEventRecord,
  ClaimRecord,
  ImageRecord,
  MatchRecord,
  NotificationRecord,
  PersistedDatabase,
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

const EMPTY_DB: PersistedDatabase = {
  users: [],
  reports: [],
  images: [],
  matches: [],
  claims: [],
  notifications: [],
  agentEvents: [],
};

/**
 * Isolated JSON file storage adapter used exclusively in local development
 * and automated test suites. Uses serialized async write locks for atomic transactions.
 */
export class LocalJsonStorageAdapter implements StorageAdapter {
  private readonly filePath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(filePath?: string) {
    this.filePath =
      filePath ||
      process.env.FINDBACK_LOCAL_DB_PATH ||
      path.join(process.cwd(), ".local-data", "findback-db.json");
  }

  getDiagnostics(): StorageDiagnostics {
    return {
      mode: "local-dev",
      authMode: "none",
      persistentInProd: false,
      imageStorage: "local-dev",
      detail:
        "Using local JSON file adapter (.local-data). Suitable for local dev and automated tests; configure FIREBASE_PROJECT_ID for Cloud Run / Vercel production persistence.",
    };
  }

  async ping(): Promise<{ ok: boolean; detail: string }> {
    this.ensureDir();
    return { ok: true, detail: "Local JSON storage writable." };
  }

  private ensureDir(): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  private readDb(): PersistedDatabase {
    this.ensureDir();
    if (!fs.existsSync(this.filePath)) {
      return structuredClone(EMPTY_DB);
    }
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedDatabase>;
      return {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        reports: Array.isArray(parsed.reports) ? parsed.reports : [],
        images: Array.isArray(parsed.images) ? parsed.images : [],
        matches: Array.isArray(parsed.matches) ? parsed.matches : [],
        claims: Array.isArray(parsed.claims) ? parsed.claims : [],
        notifications: Array.isArray(parsed.notifications)
          ? parsed.notifications
          : [],
        agentEvents: Array.isArray(parsed.agentEvents) ? parsed.agentEvents : [],
      };
    } catch {
      return structuredClone(EMPTY_DB);
    }
  }

  private async withWriteLock<T>(
    mutator: (db: PersistedDatabase) => T
  ): Promise<T> {
    let result!: T;
    const next = this.writeQueue.then(() => {
      const db = this.readDb();
      result = mutator(db);
      this.ensureDir();
      const tmpPath = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), "utf8");
      fs.renameSync(tmpPath, this.filePath);
    });
    this.writeQueue = next.catch(() => {});
    await next;
    return result;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const normalized = email.trim().toLowerCase();
    return (
      this.readDb().users.find((u) => u.email.toLowerCase() === normalized) ??
      null
    );
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    return this.readDb().users.find((u) => u.id === id) ?? null;
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    return this.withWriteLock((db) => {
      const dup = db.users.find(
        (u) => u.email.toLowerCase() === user.email.toLowerCase()
      );
      if (dup) throw new Error("A user with this email already exists.");
      db.users.push(user);
      return user;
    });
  }

  async listDemoUsers(): Promise<UserRecord[]> {
    return this.readDb().users.filter((u) => Boolean(u.isDemo));
  }

  async createReport(report: ReportRecord): Promise<ReportRecord> {
    return this.withWriteLock((db) => {
      db.reports.push(report);
      return report;
    });
  }

  async updateReport(
    id: string,
    patch: Partial<ReportRecord>
  ): Promise<ReportRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.reports.findIndex((r) => r.id === id);
      if (idx === -1) return null;
      db.reports[idx] = {
        ...db.reports[idx],
        ...patch,
        id: db.reports[idx].id,
        updatedAt: new Date().toISOString(),
      };
      return db.reports[idx];
    });
  }

  async getReportById(id: string): Promise<ReportRecord | null> {
    return this.readDb().reports.find((r) => r.id === id) ?? null;
  }

  async deleteReport(id: string): Promise<boolean> {
    return this.withWriteLock((db) => {
      const before = db.reports.length;
      db.reports = db.reports.filter((r) => r.id !== id);
      return db.reports.length < before;
    });
  }

  async listReports(filter?: ReportFilter): Promise<ReportRecord[]> {
    let list = this.readDb().reports.slice();
    if (filter?.userId) list = list.filter((r) => r.userId === filter.userId);
    if (filter?.type) list = list.filter((r) => r.type === filter.type);
    if (filter?.category) {
      list = list.filter((r) => r.category === filter.category);
    }
    if (filter?.status) list = list.filter((r) => r.status === filter.status);
    if (filter?.demoWorkspaceId !== undefined) {
      list = list.filter(
        (r) => (r.demoWorkspaceId || "") === filter.demoWorkspaceId
      );
    }
    if (filter?.includeArchived === false) {
      list = list.filter((r) => !r.isArchived);
    }
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const offset = filter?.offset && filter.offset > 0 ? filter.offset : 0;
    if (filter?.limit && filter.limit > 0) {
      return list.slice(offset, offset + filter.limit);
    }
    return offset > 0 ? list.slice(offset) : list;
  }

  async saveImage(image: ImageRecord): Promise<ImageRecord> {
    const rawBytes = Buffer.from(image.dataBase64, "base64").length;
    if (rawBytes > MAX_STORED_IMAGE_BYTES) {
      throw new Error(
        `Image payload (${Math.round(rawBytes / 1024)} KB) exceeds the ${Math.round(
          MAX_STORED_IMAGE_BYTES / 1024
        )} KB inline storage limit.`
      );
    }
    return this.withWriteLock((db) => {
      db.images.push(image);
      return image;
    });
  }

  async deleteImage(id: string): Promise<boolean> {
    return this.withWriteLock((db) => {
      const before = db.images.length;
      db.images = db.images.filter((img) => img.id !== id);
      return db.images.length < before;
    });
  }

  async getImageById(id: string): Promise<ImageRecord | null> {
    return this.readDb().images.find((img) => img.id === id) ?? null;
  }

  async updateImage(
    id: string,
    patch: Partial<ImageRecord>
  ): Promise<ImageRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.images.findIndex((img) => img.id === id);
      if (idx === -1) return null;
      db.images[idx] = { ...db.images[idx], ...patch, id: db.images[idx].id };
      return db.images[idx];
    });
  }

  async createMatch(match: MatchRecord): Promise<MatchRecord> {
    return this.withWriteLock((db) => {
      const dup = db.matches.find(
        (m) =>
          m.lostReportId === match.lostReportId &&
          m.foundReportId === match.foundReportId
      );
      if (dup) return dup;
      db.matches.push(match);
      return match;
    });
  }

  async updateMatch(
    id: string,
    patch: Partial<MatchRecord>
  ): Promise<MatchRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.matches.findIndex((m) => m.id === id);
      if (idx === -1) return null;
      db.matches[idx] = {
        ...db.matches[idx],
        ...patch,
        id: db.matches[idx].id,
        updatedAt: new Date().toISOString(),
      };
      return db.matches[idx];
    });
  }

  async getMatchById(id: string): Promise<MatchRecord | null> {
    return this.readDb().matches.find((m) => m.id === id) ?? null;
  }

  async findMatchByReports(
    lostReportId: string,
    foundReportId: string
  ): Promise<MatchRecord | null> {
    return (
      this.readDb().matches.find(
        (m) =>
          m.lostReportId === lostReportId && m.foundReportId === foundReportId
      ) ?? null
    );
  }

  async listMatchesByReportId(reportId: string): Promise<MatchRecord[]> {
    return this.readDb().matches.filter(
      (m) => m.lostReportId === reportId || m.foundReportId === reportId
    );
  }

  async deleteMatchesByReportId(reportId: string): Promise<number> {
    return this.withWriteLock((db) => {
      const before = db.matches.length;
      db.matches = db.matches.filter(
        (m) => m.lostReportId !== reportId && m.foundReportId !== reportId
      );
      return before - db.matches.length;
    });
  }

  async listMatchesForUser(userId: string): Promise<MatchRecord[]> {
    return this.readDb()
      .matches.filter((m) => m.lostUserId === userId || m.foundUserId === userId)
      .sort((a, b) => b.overallScore - a.overallScore);
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    return this.readDb()
      .matches.slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createClaim(claim: ClaimRecord): Promise<ClaimRecord> {
    return this.withWriteLock((db) => {
      const dup = db.claims.find(
        (c) => c.id === claim.id || c.matchId === claim.matchId
      );
      if (dup) return dup;
      db.claims.push(claim);
      return claim;
    });
  }

  async createClaimAtomic(params: {
    claim: ClaimRecord;
    matchId: string;
    lostReportId: string;
    foundReportId: string;
  }): Promise<{ created: boolean; claim: ClaimRecord }> {
    return this.withWriteLock((db) => {
      const existingByMatch = db.claims.find(
        (c) => c.matchId === params.matchId
      );
      if (existingByMatch) return { created: false, claim: existingByMatch };

      const foundIdx = db.reports.findIndex((r) => r.id === params.foundReportId);
      const lostIdx = db.reports.findIndex((r) => r.id === params.lostReportId);
      const matchIdx = db.matches.findIndex((m) => m.id === params.matchId);

      const { updatedMatch, updatedLostReport, updatedFoundReport } =
        prepareClaimCreation({
          claim: params.claim,
          foundReport: foundIdx !== -1 ? db.reports[foundIdx] : null,
          lostReport: lostIdx !== -1 ? db.reports[lostIdx] : null,
          match: matchIdx !== -1 ? db.matches[matchIdx] : null,
          existingFoundClaims: db.claims.filter(
            (c) => c.foundReportId === params.foundReportId
          ),
        });

      db.claims.push(params.claim);
      db.matches[matchIdx] = updatedMatch;
      if (updatedLostReport && lostIdx !== -1) {
        db.reports[lostIdx] = updatedLostReport;
      }
      if (updatedFoundReport && foundIdx !== -1) {
        db.reports[foundIdx] = updatedFoundReport;
      }
      return { created: true, claim: params.claim };
    });
  }

  async reserveVerificationAttemptAtomic(params: {
    claimId: string;
    claimantId: string;
    actorDemoWorkspaceId?: string;
    maxAttempts: number;
    answers: VerificationAnswer[];
  }): Promise<AtomicClaimReservationResult> {
    return this.withWriteLock((db) => {
      const idx = db.claims.findIndex((c) => c.id === params.claimId);
      const { updatedClaim, attemptNumber } = prepareVerificationReservation({
        claim: idx !== -1 ? db.claims[idx] : null,
        claimantId: params.claimantId,
        actorDemoWorkspaceId: params.actorDemoWorkspaceId,
        maxAttempts: params.maxAttempts,
        answers: params.answers,
      });
      db.claims[idx] = updatedClaim;
      return { claim: updatedClaim, attemptNumber };
    });
  }

  async finalizeVerificationEvaluationAtomic(params: {
    claimId: string;
    expectedAttemptCount: number;
    evaluation: VerificationEvaluation;
  }): Promise<AtomicEvaluationResult> {
    return this.withWriteLock((db) => {
      const idx = db.claims.findIndex((c) => c.id === params.claimId);
      const { applied, updatedClaim } = prepareVerificationFinalization({
        claim: idx !== -1 ? db.claims[idx] : null,
        expectedAttemptCount: params.expectedAttemptCount,
        evaluation: params.evaluation,
      });
      if (!applied) return { applied: false, claim: updatedClaim };

      db.claims[idx] = updatedClaim;
      const now = updatedClaim.updatedAt;
      const mIdx = db.matches.findIndex((m) => m.id === updatedClaim.matchId);
      if (mIdx !== -1 && db.matches[mIdx].status === "verification_pending") {
        db.matches[mIdx] = { ...db.matches[mIdx], status: "claim_review", updatedAt: now };
      }
      for (const repId of [updatedClaim.lostReportId, updatedClaim.foundReportId]) {
        const rIdx = db.reports.findIndex((r) => r.id === repId);
        if (rIdx !== -1 && isReportTransitionAllowed(db.reports[rIdx].status, "claim_review")) {
          db.reports[rIdx] = { ...db.reports[rIdx], status: "claim_review", updatedAt: now };
        }
      }
      return { applied: true, claim: updatedClaim };
    });
  }

  async commitClaimDecisionAtomic(params: {
    claimId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
    action: "approve" | "reject" | "recover" | "cancel";
    decisionNote?: string;
  }): Promise<AtomicClaimDecisionResult> {
    return this.withWriteLock((db) => {
      const cIdx = db.claims.findIndex((c) => c.id === params.claimId);
      const rawClaim = cIdx !== -1 ? db.claims[cIdx] : null;
      const lIdx = rawClaim
        ? db.reports.findIndex((r) => r.id === rawClaim.lostReportId)
        : -1;
      const fIdx = rawClaim
        ? db.reports.findIndex((r) => r.id === rawClaim.foundReportId)
        : -1;
      const lostReport = lIdx !== -1 ? db.reports[lIdx] : null;
      const foundReport = fIdx !== -1 ? db.reports[fIdx] : null;

      const { claim, targetStatus } = prepareClaimDecisionAuthorization({
        claim: rawClaim,
        actorId: params.actorId,
        actorDemoWorkspaceId: params.actorDemoWorkspaceId,
        action: params.action,
        foundReport,
        lostReport,
        competingClaims: rawClaim
          ? db.claims.filter(
              (c) =>
                c.foundReportId === rawClaim.foundReportId ||
                c.lostReportId === rawClaim.lostReportId
            )
          : [],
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
      db.claims[cIdx] = updatedClaim;

      const mIdx = db.matches.findIndex((m) => m.id === claim.matchId);
      const updatedMatch =
        mIdx !== -1
          ? (db.matches[mIdx] = { ...db.matches[mIdx], status: targetStatus, updatedAt: now })
          : null;

      let updatedLost = lostReport;
      let updatedFound = foundReport;
      let reopenedLostStatus: RecoveryStatus | undefined;
      let reopenedFoundStatus: RecoveryStatus | undefined;

      if (targetStatus === "approved" || targetStatus === "recovered") {
        if (lIdx !== -1 && isReportTransitionAllowed(db.reports[lIdx].status, targetStatus)) {
          updatedLost = db.reports[lIdx] = { ...db.reports[lIdx], status: targetStatus, updatedAt: now };
        }
        if (fIdx !== -1 && isReportTransitionAllowed(db.reports[fIdx].status, targetStatus)) {
          updatedFound = db.reports[fIdx] = { ...db.reports[fIdx], status: targetStatus, updatedAt: now };
        }
      } else {
        const excluded = new Set([claim.matchId]);
        if (lIdx !== -1) {
          const next = resolveReopenedReportStatus(db.reports[lIdx], db.matches.filter((m) => m.lostReportId === db.reports[lIdx].id || m.foundReportId === db.reports[lIdx].id), excluded);
          if (next) {
            reopenedLostStatus = next;
            updatedLost = db.reports[lIdx] = { ...db.reports[lIdx], status: next, updatedAt: now };
          }
        }
        if (fIdx !== -1) {
          const next = resolveReopenedReportStatus(db.reports[fIdx], db.matches.filter((m) => m.lostReportId === db.reports[fIdx].id || m.foundReportId === db.reports[fIdx].id), excluded);
          if (next) {
            reopenedFoundStatus = next;
            updatedFound = db.reports[fIdx] = { ...db.reports[fIdx], status: next, updatedAt: now };
          }
        }
      }

      return {
        claim: updatedClaim,
        match: updatedMatch,
        lostReport: updatedLost,
        foundReport: updatedFound,
        reopenedLostStatus,
        reopenedFoundStatus,
      };
    });
  }

  async withdrawReportAtomic(params: {
    reportId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
  }): Promise<AtomicWithdrawReportResult> {
    return this.withWriteLock((db) => {
      const rIdx = db.reports.findIndex((r) => r.id === params.reportId);
      const existing = rIdx !== -1 ? db.reports[rIdx] : null;
      assertReportOwnershipAndWorkspace(
        existing,
        params.actorId,
        params.actorDemoWorkspaceId,
        "withdraw"
      );
      if (existing.status === "approved" || existing.status === "recovered") {
        throw new WorkflowTransactionError(
          "Approved or recovered reports cannot be withdrawn; archive instead.",
          409
        );
      }

      const relatedMatchIds = new Set(
        db.matches
          .filter((m) => m.lostReportId === existing.id || m.foundReportId === existing.id)
          .map((m) => m.id)
      );
      if (
        db.claims.some(
          (c) =>
            relatedMatchIds.has(c.matchId) &&
            (c.status === "approved" || c.status === "recovered")
        )
      ) {
        throw new WorkflowTransactionError(
          "Approved or recovered claims exist on this report; archive instead.",
          409
        );
      }

      const now = new Date().toISOString();
      const cancelledClaimIds: string[] = [];
      for (let i = 0; i < db.claims.length; i += 1) {
        const c = db.claims[i];
        if (
          relatedMatchIds.has(c.matchId) &&
          (c.status === "verification_pending" || c.status === "claim_review")
        ) {
          db.claims[i] = { ...c, status: "cancelled", decisionNote: "Parent report withdrawn by owner.", updatedAt: now };
          cancelledClaimIds.push(c.id);
        }
      }

      const cancelledMatchIds: string[] = [];
      const counterpartIds = new Set<string>();
      for (let i = 0; i < db.matches.length; i += 1) {
        const m = db.matches[i];
        if (
          relatedMatchIds.has(m.id) &&
          m.status !== "approved" &&
          m.status !== "recovered" &&
          m.status !== "cancelled"
        ) {
          db.matches[i] = { ...m, status: "cancelled", updatedAt: now };
          cancelledMatchIds.push(m.id);
          counterpartIds.add(m.lostReportId === existing.id ? m.foundReportId : m.lostReportId);
        }
      }

      const excluded = new Set(cancelledMatchIds);
      for (const otherId of counterpartIds) {
        const oIdx = db.reports.findIndex((r) => r.id === otherId);
        if (oIdx === -1) continue;
        const other = db.reports[oIdx];
        if (other.status === "approved" || other.status === "cancelled") continue;
        const next = resolveReopenedReportStatus(other, db.matches.filter((m) => m.lostReportId === other.id || m.foundReportId === other.id), excluded);
        if (next && next !== other.status) {
          db.reports[oIdx] = { ...other, status: next, updatedAt: now };
        }
      }

      const withdrawn: ReportRecord = { ...existing, status: "cancelled", updatedAt: now };
      db.reports[rIdx] = withdrawn;
      return { report: withdrawn, cancelledMatchIds, cancelledClaimIds };
    });
  }

  async deleteReportAtomic(params: {
    reportId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
  }): Promise<AtomicDeleteReportResult> {
    return this.withWriteLock((db) => {
      const rIdx = db.reports.findIndex((r) => r.id === params.reportId);
      const existing = rIdx !== -1 ? db.reports[rIdx] : null;
      assertReportOwnershipAndWorkspace(
        existing,
        params.actorId,
        params.actorDemoWorkspaceId,
        "delete"
      );
      if (existing.status === "approved" || existing.status === "recovered") {
        throw new WorkflowTransactionError(
          "Approved or recovered reports cannot be deleted to preserve recovery records; archive instead.",
          409
        );
      }

      const relatedMatches = db.matches.filter(
        (m) => m.lostReportId === existing.id || m.foundReportId === existing.id
      );
      const relatedMatchIds = new Set(relatedMatches.map((m) => m.id));
      if (
        db.claims.some(
          (c) =>
            relatedMatchIds.has(c.matchId) &&
            c.status !== "rejected" &&
            c.status !== "cancelled"
        )
      ) {
        throw new WorkflowTransactionError(
          "This report has an active claim. Withdraw or cancel the claim before deleting.",
          409
        );
      }

      const now = new Date().toISOString();
      const counterpartIds = new Set(
        relatedMatches.map((m) =>
          m.lostReportId === existing.id ? m.foundReportId : m.lostReportId
        )
      );

      db.matches = db.matches.filter((m) => !relatedMatchIds.has(m.id));
      const beforeClaims = db.claims.length;
      db.claims = db.claims.filter((c) => !relatedMatchIds.has(c.matchId));
      const deletedClaims = beforeClaims - db.claims.length;
      db.notifications = db.notifications.filter(
        (n) => n.relatedReportId !== existing.id
      );

      for (const otherId of counterpartIds) {
        const oIdx = db.reports.findIndex((r) => r.id === otherId);
        if (oIdx !== -1 && !db.reports[oIdx].isArchived && db.reports[oIdx].status === "potential_match") {
          const next = resolveReopenedReportStatus(
            db.reports[oIdx],
            db.matches.filter((m) => m.lostReportId === otherId || m.foundReportId === otherId),
            relatedMatchIds
          );
          if (next === "reported") {
            db.reports[oIdx] = { ...db.reports[oIdx], status: "reported", updatedAt: now };
          }
        }
      }

      if (existing.imageId) {
        db.images = db.images.filter((img) => img.id !== existing.imageId);
      }
      db.reports = db.reports.filter((r) => r.id !== existing.id);

      return {
        deletedMatches: relatedMatches.length,
        deletedClaims,
        deletedImageId: existing.imageId,
        reportItemName: existing.itemName,
        isDemo: Boolean(existing.isDemo),
        demoWorkspaceId: existing.demoWorkspaceId,
      };
    });
  }

  async updateClaim(
    id: string,
    patch: Partial<ClaimRecord>
  ): Promise<ClaimRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.claims.findIndex((c) => c.id === id);
      if (idx === -1) return null;
      db.claims[idx] = {
        ...db.claims[idx],
        ...patch,
        id: db.claims[idx].id,
        updatedAt: new Date().toISOString(),
      };
      return db.claims[idx];
    });
  }

  async getClaimById(id: string): Promise<ClaimRecord | null> {
    return this.readDb().claims.find((c) => c.id === id) ?? null;
  }

  async getClaimByMatchId(matchId: string): Promise<ClaimRecord | null> {
    return this.readDb().claims.find((c) => c.matchId === matchId) ?? null;
  }

  async listClaimsByFoundReportId(foundReportId: string): Promise<ClaimRecord[]> {
    return this.readDb().claims.filter((c) => c.foundReportId === foundReportId);
  }

  async deleteClaim(id: string): Promise<boolean> {
    return this.withWriteLock((db) => {
      const before = db.claims.length;
      db.claims = db.claims.filter((c) => c.id !== id);
      return db.claims.length < before;
    });
  }

  async listClaimsForUser(userId: string): Promise<ClaimRecord[]> {
    return this.readDb()
      .claims.filter((c) => c.claimantId === userId || c.finderId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createNotification(
    notification: NotificationRecord
  ): Promise<NotificationRecord> {
    return this.withWriteLock((db) => {
      const dup = db.notifications.find((n) => n.id === notification.id);
      if (dup) return dup;
      db.notifications.push(notification);
      return notification;
    });
  }

  async deleteNotificationsByReportId(reportId: string): Promise<number> {
    return this.withWriteLock((db) => {
      const before = db.notifications.length;
      db.notifications = db.notifications.filter(
        (n) => n.relatedReportId !== reportId
      );
      return before - db.notifications.length;
    });
  }

  async listNotificationsForUser(userId: string): Promise<NotificationRecord[]> {
    return this.readDb()
      .notifications.filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async countUnreadNotifications(
    userId: string,
    isDemo = false,
    demoWorkspaceId?: string
  ): Promise<number> {
    return this.readDb().notifications.filter(
      (n) => !n.read && matchesNotificationCohort(n, userId, isDemo, demoWorkspaceId)
    ).length;
  }

  async markNotificationRead(
    id: string,
    userId: string,
    isDemo?: boolean,
    demoWorkspaceId?: string
  ): Promise<NotificationRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.notifications.findIndex(
        (n) =>
          n.id === id &&
          matchesNotificationCohort(n, userId, isDemo, demoWorkspaceId)
      );
      if (idx === -1) return null;
      db.notifications[idx] = { ...db.notifications[idx], read: true };
      return db.notifications[idx];
    });
  }

  async markAllNotificationsRead(
    userId: string,
    isDemo?: boolean,
    demoWorkspaceId?: string
  ): Promise<number> {
    return this.withWriteLock((db) => {
      let count = 0;
      db.notifications = db.notifications.map((n) => {
        if (!n.read && matchesNotificationCohort(n, userId, isDemo, demoWorkspaceId)) {
          count += 1;
          return { ...n, read: true };
        }
        return n;
      });
      return count;
    });
  }

  async recordAgentEvent(event: AgentEventRecord): Promise<AgentEventRecord> {
    return this.withWriteLock((db) => {
      db.agentEvents.push(event);
      if (db.agentEvents.length > 500) {
        db.agentEvents = db.agentEvents.slice(-500);
      }
      return event;
    });
  }

  async listAgentEvents(limit = 60): Promise<AgentEventRecord[]> {
    return this.readDb()
      .agentEvents.slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}
