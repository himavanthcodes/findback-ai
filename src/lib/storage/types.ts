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
} from "../types";

export interface ReportFilter {
  userId?: string;
  type?: ReportType;
  category?: ItemCategory;
  status?: RecoveryStatus;
  limit?: number;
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
  updateClaim(
    id: string,
    patch: Partial<ClaimRecord>
  ): Promise<ClaimRecord | null>;
  getClaimById(id: string): Promise<ClaimRecord | null>;
  getClaimByMatchId(matchId: string): Promise<ClaimRecord | null>;
  listClaimsForUser(userId: string): Promise<ClaimRecord[]>;

  // Notifications
  createNotification(
    notification: NotificationRecord
  ): Promise<NotificationRecord>;
  listNotificationsForUser(userId: string): Promise<NotificationRecord[]>;
  markNotificationRead(
    id: string,
    userId: string
  ): Promise<NotificationRecord | null>;
  markAllNotificationsRead(userId: string): Promise<number>;

  // Agent Activity Events
  recordAgentEvent(event: AgentEventRecord): Promise<AgentEventRecord>;
  listAgentEvents(limit?: number): Promise<AgentEventRecord[]>;
}
