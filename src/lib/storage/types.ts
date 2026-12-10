import type {
  AgentEventRecord,
  ClaimRecord,
  ImageRecord,
  ItemCategory,
  MatchRecord,
  NotificationRecord,
  RecoveryStatus,
  ReportRecord,
  ReportType,
  UserRecord,
  VerificationAnswer,
  VerificationEvaluation,
} from "../types";

export interface ReportFilter {
  userId?: string;
  type?: ReportType;
  category?: ItemCategory;
  status?: RecoveryStatus;
  demoWorkspaceId?: string;
  includeArchived?: boolean;
  offset?: number;
  limit?: number;
}

export interface AtomicClaimReservationResult {
  claim: ClaimRecord;
  attemptNumber: number;
}

export interface AtomicEvaluationResult {
  applied: boolean;
  claim: ClaimRecord;
}

export interface AtomicWithdrawReportResult {
  report: ReportRecord;
  cancelledMatchIds: string[];
  cancelledClaimIds: string[];
}

export interface AtomicDeleteReportResult {
  deletedMatches: number;
  deletedClaims: number;
  deletedImageId: string | null;
  reportItemName: string;
  isDemo: boolean;
  demoWorkspaceId?: string;
}

export interface AtomicClaimDecisionResult {
  claim: ClaimRecord;
  match: MatchRecord | null;
  lostReport: ReportRecord | null;
  foundReport: ReportRecord | null;
  reopenedLostStatus?: RecoveryStatus;
  reopenedFoundStatus?: RecoveryStatus;
}

export interface StorageDiagnostics {
  mode: "firestore" | "local-dev";
  authMode?: "wif-vercel-oidc" | "service-account-json" | "adc" | "none";
  persistentInProd: boolean;
  imageStorage: "gcs" | "firestore-inline" | "local-dev";
  detail: string;
}

export interface StorageAdapter {
  getDiagnostics(): StorageDiagnostics;
  ping(): Promise<{ ok: boolean; detail: string }>;

  // Users
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  createUser(user: UserRecord): Promise<UserRecord>;
  listDemoUsers(): Promise<UserRecord[]>;

  // Reports
  createReport(report: ReportRecord): Promise<ReportRecord>;
  updateReport(
    id: string,
    patch: Partial<ReportRecord>
  ): Promise<ReportRecord | null>;
  deleteReport(id: string): Promise<boolean>;
  getReportById(id: string): Promise<ReportRecord | null>;
  listReports(filter?: ReportFilter): Promise<ReportRecord[]>;

  // Images
  saveImage(image: ImageRecord): Promise<ImageRecord>;
  getImageById(id: string): Promise<ImageRecord | null>;
  updateImage(
    id: string,
    patch: Partial<ImageRecord>
  ): Promise<ImageRecord | null>;
  deleteImage(id: string): Promise<boolean>;

  // Matches
  createMatch(match: MatchRecord): Promise<MatchRecord>;
  updateMatch(
    id: string,
    patch: Partial<MatchRecord>
  ): Promise<MatchRecord | null>;
  getMatchById(id: string): Promise<MatchRecord | null>;
  findMatchByReports(
    lostReportId: string,
    foundReportId: string
  ): Promise<MatchRecord | null>;
  listMatchesByReportId(reportId: string): Promise<MatchRecord[]>;
  deleteMatchesByReportId(reportId: string): Promise<number>;
  listMatchesForUser(userId: string): Promise<MatchRecord[]>;
  listAllMatches(): Promise<MatchRecord[]>;

  // Claims
  createClaim(claim: ClaimRecord): Promise<ClaimRecord>;
  createClaimAtomic(params: {
    claim: ClaimRecord;
    matchId: string;
    lostReportId: string;
    foundReportId: string;
  }): Promise<{ created: boolean; claim: ClaimRecord }>;
  reserveVerificationAttemptAtomic(params: {
    claimId: string;
    claimantId: string;
    actorDemoWorkspaceId?: string;
    maxAttempts: number;
    answers: VerificationAnswer[];
  }): Promise<AtomicClaimReservationResult>;
  finalizeVerificationEvaluationAtomic(params: {
    claimId: string;
    expectedAttemptCount: number;
    evaluation: VerificationEvaluation;
  }): Promise<AtomicEvaluationResult>;
  withdrawReportAtomic(params: {
    reportId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
  }): Promise<AtomicWithdrawReportResult>;
  deleteReportAtomic(params: {
    reportId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
  }): Promise<AtomicDeleteReportResult>;
  commitClaimDecisionAtomic(params: {
    claimId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
    action: "approve" | "reject" | "recover" | "cancel";
    decisionNote?: string;
  }): Promise<AtomicClaimDecisionResult>;
  updateClaim(
    id: string,
    patch: Partial<ClaimRecord>
  ): Promise<ClaimRecord | null>;
  getClaimById(id: string): Promise<ClaimRecord | null>;
  getClaimByMatchId(matchId: string): Promise<ClaimRecord | null>;
  listClaimsByFoundReportId(foundReportId: string): Promise<ClaimRecord[]>;
  listClaimsForUser(userId: string): Promise<ClaimRecord[]>;
  deleteClaim?(id: string): Promise<boolean>;

  // Notifications
  createNotification(
    notification: NotificationRecord
  ): Promise<NotificationRecord>;
  deleteNotificationsByReportId(reportId: string): Promise<number>;
  listNotificationsForUser(userId: string): Promise<NotificationRecord[]>;
  countUnreadNotifications(
    userId: string,
    isDemo?: boolean,
    demoWorkspaceId?: string
  ): Promise<number>;
  markNotificationRead(
    id: string,
    userId: string,
    isDemo?: boolean,
    demoWorkspaceId?: string
  ): Promise<NotificationRecord | null>;
  markAllNotificationsRead(
    userId: string,
    isDemo?: boolean,
    demoWorkspaceId?: string
  ): Promise<number>;

  // Agent Activity Events
  recordAgentEvent(event: AgentEventRecord): Promise<AgentEventRecord>;
  listAgentEvents(limit?: number): Promise<AgentEventRecord[]>;

  // Serverless-safe rate limit check (best-effort persistent for critical quota routes)
  consumeRateLimit?(
    key: string,
    maxRequests: number,
    windowMs: number
  ): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }>;
}
