export type ReportType = "lost" | "found";

export type ItemCategory =
  | "electronics"
  | "id_cards_documents"
  | "wallets_bags"
  | "keys"
  | "books_stationery"
  | "accessories_clothing"
  | "other";

export type RecoveryStatus =
  | "reported"
  | "potential_match"
  | "verification_pending"
  | "claim_review"
  | "approved"
  | "recovered"
  | "rejected"
  | "cancelled";

export type AIAnalysisStatus =
  | "pending"
  | "completed"
  | "degraded"
  | "failed"
  | "not_applicable";

export type AgentName =
  | "ItemIntelligenceAgent"
  | "MatchDetectiveAgent"
  | "OwnershipVerificationAgent"
  | "RecoveryCoordinatorAgent";

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  campusRole: "student" | "staff" | "admin";
  passwordHash: string;
  passwordSalt: string;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  campusRole: "student" | "staff" | "admin";
  isDemo?: boolean;
  demoWorkspaceId?: string;
}

export interface ItemAttributes {
  normalizedCategory: ItemCategory;
  objectType: string;
  primaryColors: string[];
  brand: string | null;
  material: string | null;
  distinguishingCues: string[];
  suggestedSensitive: boolean;
  summary: string;
  source: "gemini" | "deterministic";
  modelUsed?: string;
  analyzedAt: string;
}

export interface ImageRecord {
  id: string;
  ownerId: string;
  reportId: string;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  mimeType: string;
  sizeBytes: number;
  dataBase64: string;
  isSensitive: boolean;
  createdAt: string;
}

export interface ReportRecord {
  id: string;
  userId: string;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  isArchived?: boolean;
  type: ReportType;
  itemName: string;
  category: ItemCategory;
  description: string;
  color: string;
  brand: string;
  location: string;
  eventDateTime: string;
  additionalInfo: string;
  /** Only populated on found reports; NEVER exposed to public or claimants */
  privateCharacteristics: string;
  /** Safe campus pickup/handover instructions shown only after approval */
  handoverInstructions: string;
  isSensitiveDocument: boolean;
  /** Explicit user-selected sensitivity choice that AI cannot auto-downgrade */
  userMarkedSensitive?: boolean;
  imageId: string | null;
  imageMimeType: string | null;
  extractedAttributes: ItemAttributes | null;
  aiAnalysisStatus: AIAnalysisStatus;
  aiErrorMessage: string | null;
  status: RecoveryStatus;
  createdAt: string;
  updatedAt: string;
}

export interface SanitizedReport {
  id: string;
  userId: string;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  isArchived?: boolean;
  type: ReportType;
  itemName: string;
  category: ItemCategory;
  description: string;
  color: string;
  brand: string;
  location: string;
  eventDateTime: string;
  additionalInfo: string;
  /** Redacted unless requester is owner */
  privateCharacteristics?: string;
  /** Redacted unless requester is owner or approved claimant */
  handoverInstructions?: string;
  isSensitiveDocument: boolean;
  userMarkedSensitive?: boolean;
  hasImage: boolean;
  imageUrl: string | null;
  imageRestricted: boolean;
  extractedAttributes: ItemAttributes | null;
  aiAnalysisStatus: AIAnalysisStatus;
  aiErrorMessage: string | null;
  status: RecoveryStatus;
  createdAt: string;
  updatedAt: string;
}

export interface MatchFactorScores {
  image: number | null;
  description: number;
  attributes?: number;
  location: number;
  time: number;
  weightedBaseScore?: number;
  contradictionPenalty?: number;
  categoryBonus: number;
  brandColorBonus: number;
}

export type ImageComparisonStatus =
  | "completed"
  | "missing_photo"
  | "ai_unavailable"
  | "skipped_low_text";

export interface MatchWeights {
  image: number;
  description: number;
  attributes?: number;
  location: number;
  time: number;
}

export type MatchStatus =
  | "potential_match"
  | "verification_pending"
  | "claim_review"
  | "approved"
  | "recovered"
  | "rejected"
  | "cancelled"
  | "dismissed";

export interface MatchRecord {
  id: string;
  lostReportId: string;
  foundReportId: string;
  lostUserId: string;
  foundUserId: string;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  overallScore: number;
  factorScores: MatchFactorScores;
  weightsUsed: MatchWeights;
  explanation: string;
  aiVisualComparisonUsed: boolean;
  imageComparisonStatus?: ImageComparisonStatus;
  imageComparisonNote?: string;
  disclaimer: string;
  status: MatchStatus;
  createdAt: string;
  updatedAt: string;
}

export interface VerificationQuestion {
  id: string;
  prompt: string;
  focusArea: string;
}

export interface VerificationAnswer {
  questionId: string;
  answer: string;
}

export type VerificationRecommendation = "likely_owner" | "uncertain" | "mismatch";

export interface VerificationEvaluation {
  recommendation: VerificationRecommendation;
  confidenceBand: "high" | "medium" | "low";
  matchRatio: number;
  insufficientEvidence?: boolean;
  reviewerSummary: string;
  evaluatedBy: "gemini" | "deterministic";
  evaluatedAt: string;
}

export type ClaimStatus =
  | "verification_pending"
  | "claim_review"
  | "approved"
  | "rejected"
  | "cancelled"
  | "recovered";

export interface ClaimRecord {
  id: string;
  matchId: string;
  lostReportId: string;
  foundReportId: string;
  claimantId: string;
  finderId: string;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  questions: VerificationQuestion[];
  answers: VerificationAnswer[];
  attemptCount: number;
  maxAttempts: number;
  evaluation: VerificationEvaluation | null;
  status: ClaimStatus;
  decisionNote: string | null;
  handoverInstructions: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SanitizedClaim {
  id: string;
  matchId: string;
  lostReportId: string;
  foundReportId: string;
  claimantId: string;
  finderId: string;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  questions: VerificationQuestion[];
  answers: VerificationAnswer[];
  attemptCount: number;
  maxAttempts: number;
  evaluation: VerificationEvaluation | null;
  status: ClaimStatus;
  decisionNote: string | null;
  handoverInstructions: string | null;
  createdAt: string;
  updatedAt: string;
}

export type NotificationType =
  | "potential_match"
  | "verification_available"
  | "claim_submitted"
  | "claim_approved"
  | "claim_rejected"
  | "item_recovered";

export interface NotificationRecord {
  id: string;
  userId: string;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  type: NotificationType;
  title: string;
  message: string;
  linkUrl: string;
  relatedReportId?: string;
  relatedMatchId?: string;
  relatedClaimId?: string;
  read: boolean;
  createdAt: string;
}

export interface AgentEventRecord {
  id: string;
  workflowId: string;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  participantIds?: string[];
  agentName: AgentName;
  action: string;
  status: "completed" | "degraded" | "failed" | "skipped";
  summary: string;
  details?: Record<string, string | number | boolean | null>;
  relatedReportId?: string;
  relatedMatchId?: string;
  relatedClaimId?: string;
  durationMs: number;
  createdAt: string;
}

export interface RateLimitBucket {
  key: string;
  timestamps: number[];
}

export interface PersistedDatabase {
  users: UserRecord[];
  reports: ReportRecord[];
  images: ImageRecord[];
  matches: MatchRecord[];
  claims: ClaimRecord[];
  notifications: NotificationRecord[];
  agentEvents: AgentEventRecord[];
}
