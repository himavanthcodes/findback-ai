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
  isClaimTransitionAllowed,
  isReportTransitionAllowed,
  TERMINAL_REPORT_STATUSES,
  validateSubmittedVerificationAnswers,
  WorkflowTransactionError,
} from "../workflow-transitions";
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

  private ensureDir() {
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
    const db = this.readDb();
    return (
      db.users.find((u) => u.email.toLowerCase() === normalized) ?? null
    );
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const db = this.readDb();
    return db.users.find((u) => u.id === id) ?? null;
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    return this.withWriteLock((db) => {
      const existing = db.users.find(
        (u) => u.email.toLowerCase() === user.email.toLowerCase()
      );
      if (existing) {
        throw new Error("A user with this email already exists.");
      }
      db.users.push(user);
      return user;
    });
  }

  async listDemoUsers(): Promise<UserRecord[]> {
    const db = this.readDb();
    return db.users.filter((u) => Boolean(u.isDemo));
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
    const db = this.readDb();
    return db.reports.find((r) => r.id === id) ?? null;
  }

  async deleteReport(id: string): Promise<boolean> {
    return this.withWriteLock((db) => {
      const before = db.reports.length;
      db.reports = db.reports.filter((r) => r.id !== id);
      return db.reports.length < before;
    });
  }

  async listReports(filter?: ReportFilter): Promise<ReportRecord[]> {
    const db = this.readDb();
    let list = db.reports.slice();
    if (filter?.userId) {
      list = list.filter((r) => r.userId === filter.userId);
    }
    if (filter?.type) {
      list = list.filter((r) => r.type === filter.type);
    }
    if (filter?.category) {
      list = list.filter((r) => r.category === filter.category);
    }
    if (filter?.status) {
      list = list.filter((r) => r.status === filter.status);
    }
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
      list = list.slice(offset, offset + filter.limit);
    } else if (offset > 0) {
      list = list.slice(offset);
    }
    return list;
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
    const db = this.readDb();
    return db.images.find((img) => img.id === id) ?? null;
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
    const db = this.readDb();
    return db.matches.find((m) => m.id === id) ?? null;
  }

  async findMatchByReports(
    lostReportId: string,
    foundReportId: string
  ): Promise<MatchRecord | null> {
    const db = this.readDb();
    return (
      db.matches.find(
        (m) =>
          m.lostReportId === lostReportId && m.foundReportId === foundReportId
      ) ?? null
    );
  }

  async listMatchesByReportId(reportId: string): Promise<MatchRecord[]> {
    const db = this.readDb();
    return db.matches.filter(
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
    const db = this.readDb();
    return db.matches
      .filter((m) => m.lostUserId === userId || m.foundUserId === userId)
      .sort((a, b) => b.overallScore - a.overallScore);
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    const db = this.readDb();
    return db.matches.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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
      if (existingByMatch) {
        return { created: false, claim: existingByMatch };
      }

      const foundIdx = db.reports.findIndex((r) => r.id === params.foundReportId);
      const lostIdx = db.reports.findIndex((r) => r.id === params.lostReportId);
      const matchIdx = db.matches.findIndex((m) => m.id === params.matchId);
      if (foundIdx === -1 || lostIdx === -1 || matchIdx === -1) {
        throw new WorkflowTransactionError("Match or related reports missing.", 404);
      }

      const foundReport = db.reports[foundIdx];
      const lostReport = db.reports[lostIdx];
      if (
        foundReport.isArchived ||
        TERMINAL_REPORT_STATUSES.has(foundReport.status) ||
        lostReport.isArchived ||
        TERMINAL_REPORT_STATUSES.has(lostReport.status)
      ) {
        throw new WorkflowTransactionError(
          "This item already has an approved or closed claim and cannot accept new claims.",
          409
        );
      }

      const conflictingClaim = db.claims.find(
        (c) =>
          c.foundReportId === params.foundReportId &&
          (c.status === "approved" || c.status === "recovered")
      );
      if (conflictingClaim) {
        throw new WorkflowTransactionError(
          "This item already has an approved or recovered claim.",
          409
        );
      }

      db.claims.push(params.claim);
      if (isReportTransitionAllowed(lostReport.status, "verification_pending")) {
        db.reports[lostIdx] = {
          ...lostReport,
          status: "verification_pending",
          updatedAt: params.claim.createdAt,
        };
      }
      if (isReportTransitionAllowed(foundReport.status, "verification_pending")) {
        db.reports[foundIdx] = {
          ...foundReport,
          status: "verification_pending",
          updatedAt: params.claim.createdAt,
        };
      }
      db.matches[matchIdx] = {
        ...db.matches[matchIdx],
        status: "verification_pending",
        updatedAt: params.claim.createdAt,
      };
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
      if (idx === -1) {
        throw new WorkflowTransactionError("Claim record not found.", 404);
      }
      const claim = db.claims[idx];
      if (claim.claimantId !== params.claimantId) {
        throw new WorkflowTransactionError(
          "Only the claimant may submit verification answers.",
          403
        );
      }
      if (
        claim.isDemo &&
        (claim.demoWorkspaceId || "") !== (params.actorDemoWorkspaceId || "")
      ) {
        throw new WorkflowTransactionError(
          "Demo workspace isolation prevents accessing this claim.",
          403
        );
      }
      if (
        claim.status !== "verification_pending" &&
        claim.status !== "claim_review"
      ) {
        throw new WorkflowTransactionError(
          `Verification is no longer open for claims in '${claim.status}' status.`,
          409
        );
      }
      const effectiveMax = Math.min(claim.maxAttempts, params.maxAttempts);
      if (claim.attemptCount >= effectiveMax) {
        throw new WorkflowTransactionError(
          `Maximum verification attempts (${effectiveMax}) reached for this claim.`,
          400
        );
      }

      const validatedAnswers = validateSubmittedVerificationAnswers(
        claim,
        params.answers
      );
      const nextAttempt = claim.attemptCount + 1;
      const now = new Date().toISOString();
      const updated: ClaimRecord = {
        ...claim,
        answers: validatedAnswers,
        attemptCount: nextAttempt,
        updatedAt: now,
      };
      db.claims[idx] = updated;
      return { claim: updated, attemptNumber: nextAttempt };
    });
  }

  async finalizeVerificationEvaluationAtomic(params: {
    claimId: string;
    expectedAttemptCount: number;
    evaluation: VerificationEvaluation;
  }): Promise<AtomicEvaluationResult> {
    return this.withWriteLock((db) => {
      const idx = db.claims.findIndex((c) => c.id === params.claimId);
      if (idx === -1) {
        throw new WorkflowTransactionError("Claim record not found.", 404);
      }
      const claim = db.claims[idx];
      // Discard stale out-of-order evaluations or evaluations arriving after terminal claim decisions
      if (
        claim.attemptCount !== params.expectedAttemptCount ||
        (claim.status !== "verification_pending" &&
          claim.status !== "claim_review")
      ) {
        return { applied: false, claim };
      }

      const now = new Date().toISOString();
      const updated: ClaimRecord = {
        ...claim,
        evaluation: params.evaluation,
        status: "claim_review",
        updatedAt: now,
      };
      db.claims[idx] = updated;

      const mIdx = db.matches.findIndex((m) => m.id === claim.matchId);
      if (mIdx !== -1 && db.matches[mIdx].status === "verification_pending") {
        db.matches[mIdx] = {
          ...db.matches[mIdx],
          status: "claim_review",
          updatedAt: now,
        };
      }
      const lIdx = db.reports.findIndex((r) => r.id === claim.lostReportId);
      if (
        lIdx !== -1 &&
        isReportTransitionAllowed(db.reports[lIdx].status, "claim_review")
      ) {
        db.reports[lIdx] = {
          ...db.reports[lIdx],
          status: "claim_review",
          updatedAt: now,
        };
      }
      const fIdx = db.reports.findIndex((r) => r.id === claim.foundReportId);
      if (
        fIdx !== -1 &&
        isReportTransitionAllowed(db.reports[fIdx].status, "claim_review")
      ) {
        db.reports[fIdx] = {
          ...db.reports[fIdx],
          status: "claim_review",
          updatedAt: now,
        };
      }
      return { applied: true, claim: updated };
    });
  }

  async withdrawReportAtomic(params: {
    reportId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
  }): Promise<AtomicWithdrawReportResult> {
    return this.withWriteLock((db) => {
      const rIdx = db.reports.findIndex((r) => r.id === params.reportId);
      if (rIdx === -1) {
        throw new WorkflowTransactionError("Report not found.", 404);
      }
      const existing = db.reports[rIdx];
      if (existing.userId !== params.actorId) {
        throw new WorkflowTransactionError(
          "Only the report owner can withdraw this report.",
          403
        );
      }
      if (
        existing.isDemo &&
        params.actorDemoWorkspaceId !== undefined &&
        (existing.demoWorkspaceId || "") !== params.actorDemoWorkspaceId
      ) {
        throw new WorkflowTransactionError(
          "Demo workspace isolation prevents withdrawing this report.",
          403
        );
      }
      if (existing.status === "approved" || existing.status === "recovered") {
        throw new WorkflowTransactionError(
          "Approved or recovered reports cannot be withdrawn; archive instead.",
          409
        );
      }

      const relatedMatches = db.matches.filter(
        (m) => m.lostReportId === existing.id || m.foundReportId === existing.id
      );
      const relatedMatchIds = new Set(relatedMatches.map((m) => m.id));
      const approvedOrRecoveredClaim = db.claims.find(
        (c) =>
          relatedMatchIds.has(c.matchId) &&
          (c.status === "approved" || c.status === "recovered")
      );
      if (approvedOrRecoveredClaim) {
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
          db.claims[i] = {
            ...c,
            status: "cancelled",
            decisionNote: "Parent report withdrawn by owner.",
            updatedAt: now,
          };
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
          counterpartIds.add(
            m.lostReportId === existing.id ? m.foundReportId : m.lostReportId
          );
        }
      }

      for (const otherId of counterpartIds) {
        const oIdx = db.reports.findIndex((r) => r.id === otherId);
        if (oIdx === -1) continue;
        const other = db.reports[oIdx];
        if (
          !other.isArchived &&
          other.status !== "approved" &&
          other.status !== "recovered" &&
          other.status !== "cancelled"
        ) {
          const stillOpen = db.matches.some(
            (om) =>
              (om.lostReportId === other.id || om.foundReportId === other.id) &&
              om.status !== "cancelled" &&
              om.status !== "rejected" &&
              om.status !== "dismissed"
          );
          if (!stillOpen && other.status !== "reported") {
            db.reports[oIdx] = { ...other, status: "reported", updatedAt: now };
          }
        }
      }

      const withdrawn: ReportRecord = {
        ...existing,
        status: "cancelled",
        updatedAt: now,
      };
      db.reports[rIdx] = withdrawn;

      return {
        report: withdrawn,
        cancelledMatchIds,
        cancelledClaimIds,
      };
    });
  }

  async deleteReportAtomic(params: {
    reportId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
  }): Promise<AtomicDeleteReportResult> {
    return this.withWriteLock((db) => {
      const rIdx = db.reports.findIndex((r) => r.id === params.reportId);
      if (rIdx === -1) {
        throw new WorkflowTransactionError("Report not found.", 404);
      }
      const existing = db.reports[rIdx];
      if (existing.userId !== params.actorId) {
        throw new WorkflowTransactionError(
          "Only the report owner can delete this report.",
          403
        );
      }
      if (
        existing.isDemo &&
        params.actorDemoWorkspaceId !== undefined &&
        (existing.demoWorkspaceId || "") !== params.actorDemoWorkspaceId
      ) {
        throw new WorkflowTransactionError(
          "Demo workspace isolation prevents deleting this report.",
          403
        );
      }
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
      const activeClaim = db.claims.find(
        (c) =>
          relatedMatchIds.has(c.matchId) &&
          c.status !== "rejected" &&
          c.status !== "cancelled"
      );
      if (activeClaim) {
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
        if (oIdx === -1) continue;
        const other = db.reports[oIdx];
        if (!other.isArchived && other.status === "potential_match") {
          const stillOpen = db.matches.some(
            (om) =>
              (om.lostReportId === other.id || om.foundReportId === other.id) &&
              om.status !== "dismissed" &&
              om.status !== "rejected" &&
              om.status !== "cancelled"
          );
          if (!stillOpen && isReportTransitionAllowed(other.status, "reported")) {
            db.reports[oIdx] = { ...other, status: "reported", updatedAt: now };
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

  async commitClaimDecisionAtomic(params: {
    claimId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
    action: "approve" | "reject" | "recover" | "cancel";
    decisionNote?: string;
  }): Promise<AtomicClaimDecisionResult> {
    return this.withWriteLock((db) => {
      const cIdx = db.claims.findIndex((c) => c.id === params.claimId);
      if (cIdx === -1) {
        throw new WorkflowTransactionError("Claim record not found.", 404);
      }
      const claim = db.claims[cIdx];
      if (
        claim.isDemo &&
        (claim.demoWorkspaceId || "") !== (params.actorDemoWorkspaceId || "")
      ) {
        throw new WorkflowTransactionError(
          "Demo workspace isolation prevents acting on this claim.",
          403
        );
      }

      if (params.action === "cancel") {
        if (
          params.actorId !== claim.claimantId &&
          params.actorId !== claim.finderId
        ) {
          throw new WorkflowTransactionError(
            "Only claim participants can cancel a claim.",
            403
          );
        }
      } else if (params.actorId !== claim.finderId) {
        throw new WorkflowTransactionError(
          "Only the item finder may approve, reject, or confirm final recovery.",
          403
        );
      }

      const targetStatus =
        params.action === "approve"
          ? "approved"
          : params.action === "reject"
            ? "rejected"
            : params.action === "recover"
              ? "recovered"
              : "cancelled";

      if (!isClaimTransitionAllowed(claim.status, targetStatus)) {
        throw new WorkflowTransactionError(
          `Cannot transition claim from '${claim.status}' to '${targetStatus}'.`,
          409
        );
      }

      const mIdx = db.matches.findIndex((m) => m.id === claim.matchId);
      const lIdx = db.reports.findIndex((r) => r.id === claim.lostReportId);
      const fIdx = db.reports.findIndex((r) => r.id === claim.foundReportId);
      const lostReport = lIdx !== -1 ? db.reports[lIdx] : null;
      const foundReport = fIdx !== -1 ? db.reports[fIdx] : null;

      if (params.action === "approve") {
        if (
          foundReport &&
          (foundReport.status === "approved" || foundReport.status === "recovered")
        ) {
          throw new WorkflowTransactionError(
            "Another claim for this found item has already been approved or recovered.",
            409
          );
        }
        if (
          lostReport &&
          (lostReport.status === "approved" || lostReport.status === "recovered")
        ) {
          throw new WorkflowTransactionError(
            "This lost report already has an approved or recovered claim.",
            409
          );
        }
        const competing = db.claims.find(
          (other) =>
            other.id !== claim.id &&
            (other.foundReportId === claim.foundReportId ||
              other.lostReportId === claim.lostReportId) &&
            (other.status === "approved" || other.status === "recovered")
        );
        if (competing) {
          throw new WorkflowTransactionError(
            "Another claimant already holds an approved claim for this item.",
            409
          );
        }
      }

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

      let updatedMatch: MatchRecord | null = null;
      if (mIdx !== -1) {
        updatedMatch = {
          ...db.matches[mIdx],
          status: targetStatus,
          updatedAt: now,
        };
        db.matches[mIdx] = updatedMatch;
      }

      let updatedLost = lostReport;
      let updatedFound = foundReport;
      let reopenedLostStatus: RecoveryStatus | undefined;
      let reopenedFoundStatus: RecoveryStatus | undefined;

      if (targetStatus === "approved" || targetStatus === "recovered") {
        if (lIdx !== -1 && isReportTransitionAllowed(db.reports[lIdx].status, targetStatus)) {
          updatedLost = { ...db.reports[lIdx], status: targetStatus, updatedAt: now };
          db.reports[lIdx] = updatedLost;
        }
        if (fIdx !== -1 && isReportTransitionAllowed(db.reports[fIdx].status, targetStatus)) {
          updatedFound = { ...db.reports[fIdx], status: targetStatus, updatedAt: now };
          db.reports[fIdx] = updatedFound;
        }
      } else {
        // Claim rejected or cancelled -> reopen eligible reports to potential_match or reported so future matching continues
        const hasOpenMatch = (repId: string) =>
          db.matches.some(
            (m) =>
              (m.lostReportId === repId || m.foundReportId === repId) &&
              m.id !== claim.matchId &&
              m.status !== "rejected" &&
              m.status !== "cancelled" &&
              m.status !== "dismissed"
          );

        if (lIdx !== -1 && !db.reports[lIdx].isArchived && db.reports[lIdx].status !== "recovered") {
          reopenedLostStatus = hasOpenMatch(db.reports[lIdx].id)
            ? "potential_match"
            : "reported";
          updatedLost = {
            ...db.reports[lIdx],
            status: reopenedLostStatus,
            updatedAt: now,
          };
          db.reports[lIdx] = updatedLost;
        }
        if (fIdx !== -1 && !db.reports[fIdx].isArchived && db.reports[fIdx].status !== "recovered") {
          reopenedFoundStatus = hasOpenMatch(db.reports[fIdx].id)
            ? "potential_match"
            : "reported";
          updatedFound = {
            ...db.reports[fIdx],
            status: reopenedFoundStatus,
            updatedAt: now,
          };
          db.reports[fIdx] = updatedFound;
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
    const db = this.readDb();
    return db.claims.find((c) => c.id === id) ?? null;
  }

  async getClaimByMatchId(matchId: string): Promise<ClaimRecord | null> {
    const db = this.readDb();
    return db.claims.find((c) => c.matchId === matchId) ?? null;
  }

  async listClaimsByFoundReportId(foundReportId: string): Promise<ClaimRecord[]> {
    const db = this.readDb();
    return db.claims.filter((c) => c.foundReportId === foundReportId);
  }

  async deleteClaim(id: string): Promise<boolean> {
    return this.withWriteLock((db) => {
      const before = db.claims.length;
      db.claims = db.claims.filter((c) => c.id !== id);
      return db.claims.length < before;
    });
  }

  async listClaimsForUser(userId: string): Promise<ClaimRecord[]> {
    const db = this.readDb();
    return db.claims
      .filter((c) => c.claimantId === userId || c.finderId === userId)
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
    const db = this.readDb();
    return db.notifications
      .filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async countUnreadNotifications(
    userId: string,
    isDemo = false,
    demoWorkspaceId?: string
  ): Promise<number> {
    const db = this.readDb();
    return db.notifications.filter((n) => {
      if (n.userId !== userId || n.read) return false;
      if (isDemo) {
        return (n.demoWorkspaceId || "") === (demoWorkspaceId || "");
      }
      return !n.isDemo;
    }).length;
  }

  async markNotificationRead(
    id: string,
    userId: string,
    isDemo?: boolean,
    demoWorkspaceId?: string
  ): Promise<NotificationRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.notifications.findIndex((n) => {
        if (n.id !== id || n.userId !== userId) return false;
        if (isDemo === true) {
          return (n.demoWorkspaceId || "") === (demoWorkspaceId || "");
        }
        if (isDemo === false) {
          return !n.isDemo;
        }
        return true;
      });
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
        const matchesCohort =
          isDemo === true
            ? (n.demoWorkspaceId || "") === (demoWorkspaceId || "")
            : isDemo === false
              ? !n.isDemo
              : true;
        if (n.userId === userId && !n.read && matchesCohort) {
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
    const db = this.readDb();
    return db.agentEvents
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}
