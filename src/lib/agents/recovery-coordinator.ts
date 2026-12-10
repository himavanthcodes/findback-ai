import type { StorageAdapter } from "../storage/types";
import type {
  AgentEventRecord,
  ClaimStatus,
  MatchRecord,
  NotificationRecord,
  NotificationType,
  RecoveryStatus,
} from "../types";

const ALLOWED_REPORT_TRANSITIONS: Record<RecoveryStatus, RecoveryStatus[]> = {
  reported: ["potential_match", "cancelled"],
  potential_match: [
    "potential_match",
    "verification_pending",
    "rejected",
    "cancelled",
  ],
  verification_pending: [
    "verification_pending",
    "claim_review",
    "rejected",
    "cancelled",
  ],
  claim_review: ["approved", "rejected", "cancelled"],
  approved: ["recovered", "rejected", "cancelled"],
  recovered: [], // Terminal state — prevents duplicate recovery
  rejected: ["potential_match"],
  cancelled: [],
};

const ALLOWED_CLAIM_TRANSITIONS: Record<ClaimStatus, ClaimStatus[]> = {
  verification_pending: ["verification_pending", "claim_review", "cancelled"],
  claim_review: ["approved", "rejected", "cancelled"],
  approved: ["recovered", "rejected", "cancelled"],
  recovered: [],
  rejected: [],
  cancelled: [],
};

export function isReportTransitionAllowed(
  from: RecoveryStatus,
  to: RecoveryStatus
): boolean {
  return ALLOWED_REPORT_TRANSITIONS[from]?.includes(to) ?? false;
}

export function isClaimTransitionAllowed(
  from: ClaimStatus,
  to: ClaimStatus
): boolean {
  return ALLOWED_CLAIM_TRANSITIONS[from]?.includes(to) ?? false;
}

export async function sendNotification(params: {
  storage: StorageAdapter;
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  linkUrl: string;
  relatedReportId?: string;
  relatedMatchId?: string;
  relatedClaimId?: string;
}): Promise<NotificationRecord> {
  const notif: NotificationRecord = {
    id: `notif_${crypto.randomUUID()}`,
    userId: params.userId,
    type: params.type,
    title: params.title,
    message: params.message,
    linkUrl: params.linkUrl,
    relatedReportId: params.relatedReportId,
    relatedMatchId: params.relatedMatchId,
    relatedClaimId: params.relatedClaimId,
    read: false,
    createdAt: new Date().toISOString(),
  };
  return params.storage.createNotification(notif);
}

/**
 * Agent 4 — Recovery Coordinator Agent
 * Coordinates notifications, enforces valid state transitions, and records recovery workflow events.
 */
export async function coordinateMatchesCreated(params: {
  matches: MatchRecord[];
  storage: StorageAdapter;
  workflowId: string;
}): Promise<AgentEventRecord> {
  const start = Date.now();
  const { matches, storage, workflowId } = params;

  let notificationsSent = 0;

  for (const match of matches) {
    const [lostReport, foundReport] = await Promise.all([
      storage.getReportById(match.lostReportId),
      storage.getReportById(match.foundReportId),
    ]);

    if (
      lostReport &&
      isReportTransitionAllowed(lostReport.status, "potential_match")
    ) {
      await storage.updateReport(lostReport.id, { status: "potential_match" });
    }
    if (
      foundReport &&
      isReportTransitionAllowed(foundReport.status, "potential_match")
    ) {
      await storage.updateReport(foundReport.id, { status: "potential_match" });
    }

    const scorePct = (match.overallScore * 100).toFixed(0);
    await sendNotification({
      storage,
      userId: match.lostUserId,
      type: "potential_match",
      title: "Potential Match Identified",
      message: `AI detected a ${scorePct}% similarity match for your lost "${
        lostReport?.itemName || "item"
      }". Complete ownership verification to claim.`,
      linkUrl: `/matches`,
      relatedReportId: match.lostReportId,
      relatedMatchId: match.id,
    });
    await sendNotification({
      storage,
      userId: match.foundUserId,
      type: "potential_match",
      title: "Potential Match for Found Item",
      message: `Your found "${
        foundReport?.itemName || "item"
      }" matched a lost report (${scorePct}% similarity).`,
      linkUrl: `/matches`,
      relatedReportId: match.foundReportId,
      relatedMatchId: match.id,
    });
    notificationsSent += 2;
  }

  const event: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    agentName: "RecoveryCoordinatorAgent",
    action: "coordinate_potential_matches",
    status: matches.length > 0 ? "completed" : "skipped",
    summary:
      matches.length > 0
        ? `Updated ${matches.length} match pair(s) to "Potential Match" and dispatched ${notificationsSent} notification(s).`
        : "No new matches met threshold; reports remain in Reported state.",
    details: {
      matchesProcessed: matches.length,
      notificationsSent,
    },
    durationMs: Date.now() - start,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(event);
  return event;
}
