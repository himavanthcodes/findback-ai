import type { StorageAdapter } from "../storage/types";
import type {
  AgentEventRecord,
  MatchRecord,
  NotificationRecord,
  NotificationType,
} from "../types";
import { isReportTransitionAllowed } from "../workflow-transitions";

export { isClaimTransitionAllowed, isReportTransitionAllowed } from "../workflow-transitions";

export async function sendNotification(params: {
  storage: StorageAdapter;
  userId: string;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  dedupKey?: string;
  type: NotificationType;
  title: string;
  message: string;
  linkUrl: string;
  relatedReportId?: string;
  relatedMatchId?: string;
  relatedClaimId?: string;
}): Promise<NotificationRecord> {
  const notif: NotificationRecord = {
    id: params.dedupKey
      ? `notif_${params.dedupKey}`
      : `notif_${crypto.randomUUID()}`,
    userId: params.userId,
    ...(params.isDemo !== undefined ? { isDemo: params.isDemo } : {}),
    ...(params.demoWorkspaceId
      ? { demoWorkspaceId: params.demoWorkspaceId }
      : {}),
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
  reactivatedMatches?: MatchRecord[];
  storage: StorageAdapter;
  workflowId: string;
}): Promise<AgentEventRecord> {
  const start = Date.now();
  const { matches, reactivatedMatches = [], storage, workflowId } = params;
  const combined: Array<{ match: MatchRecord; isReactivated: boolean }> = [
    ...matches.map((match) => ({ match, isReactivated: false })),
    ...reactivatedMatches.map((match) => ({ match, isReactivated: true })),
  ];

  let notificationsSent = 0;

  for (const { match, isReactivated } of combined) {
    const [lostReport, foundReport] = await Promise.all([
      storage.getReportById(match.lostReportId),
      storage.getReportById(match.foundReportId),
    ]);

    if (
      lostReport &&
      !lostReport.isArchived &&
      isReportTransitionAllowed(lostReport.status, "potential_match")
    ) {
      await storage.updateReport(lostReport.id, { status: "potential_match" });
    }
    if (
      foundReport &&
      !foundReport.isArchived &&
      isReportTransitionAllowed(foundReport.status, "potential_match")
    ) {
      await storage.updateReport(foundReport.id, { status: "potential_match" });
    }

    const scorePct = (match.overallScore * 100).toFixed(0);
    const keyPrefix = isReactivated ? "pm_react" : "pm";
    await sendNotification({
      storage,
      userId: match.lostUserId,
      isDemo: match.isDemo,
      demoWorkspaceId: match.demoWorkspaceId,
      dedupKey: `${keyPrefix}_${match.id}_${match.lostUserId}`,
      type: "potential_match",
      title: isReactivated
        ? "Potential Match Reactivated"
        : "Potential Match Identified",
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
      isDemo: match.isDemo,
      demoWorkspaceId: match.demoWorkspaceId,
      dedupKey: `${keyPrefix}_${match.id}_${match.foundUserId}`,
      type: "potential_match",
      title: isReactivated
        ? "Match Reactivated for Found Item"
        : "Potential Match for Found Item",
      message: `Your found "${
        foundReport?.itemName || "item"
      }" matched a lost report (${scorePct}% similarity).`,
      linkUrl: `/matches`,
      relatedReportId: match.foundReportId,
      relatedMatchId: match.id,
    });
    notificationsSent += 2;
  }

  const allMatches = combined.map((c) => c.match);
  const firstMatch = allMatches[0];
  const event: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    ...(firstMatch
      ? {
          isDemo: Boolean(firstMatch.isDemo),
          ...(firstMatch.demoWorkspaceId
            ? { demoWorkspaceId: firstMatch.demoWorkspaceId }
            : {}),
          participantIds: Array.from(
            new Set(allMatches.flatMap((m) => [m.lostUserId, m.foundUserId]))
          ),
        }
      : {}),
    agentName: "RecoveryCoordinatorAgent",
    action: "coordinate_potential_matches",
    status: allMatches.length > 0 ? "completed" : "skipped",
    summary:
      allMatches.length > 0
        ? `Updated ${allMatches.length} match pair(s) (${reactivatedMatches.length} reactivated) to "Potential Match" and dispatched ${notificationsSent} notification(s).`
        : "No new matches met threshold; reports remain in Reported state.",
    details: {
      matchesProcessed: allMatches.length,
      reactivatedMatches: reactivatedMatches.length,
      notificationsSent,
    },
    durationMs: Date.now() - start,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(event);
  return event;
}
