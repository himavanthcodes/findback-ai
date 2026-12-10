import type {
  AgentEventRecord,
  AgentName,
  ReportRecord,
} from "../types";

export interface CreateAgentEventInput {
  workflowId: string;
  agentName: AgentName;
  action: string;
  status: AgentEventRecord["status"];
  summary: string;
  startedAt: number;
  isDemo?: boolean;
  demoWorkspaceId?: string;
  participantIds: string[];
  details?: Record<string, string | number | boolean | null>;
  relatedReportId?: string;
  relatedMatchId?: string;
  relatedClaimId?: string;
}

/**
 * Constructs a standardized AgentEventRecord with measured elapsed duration
 * and strictly isolated demo-workspace cohort metadata.
 */
export function createAgentEvent(input: CreateAgentEventInput): AgentEventRecord {
  return {
    id: `evt_${crypto.randomUUID()}`,
    workflowId: input.workflowId,
    isDemo: Boolean(input.isDemo),
    ...(input.demoWorkspaceId ? { demoWorkspaceId: input.demoWorkspaceId } : {}),
    participantIds: input.participantIds,
    agentName: input.agentName,
    action: input.action,
    status: input.status,
    summary: input.summary,
    ...(input.details ? { details: input.details } : {}),
    ...(input.relatedReportId ? { relatedReportId: input.relatedReportId } : {}),
    ...(input.relatedMatchId ? { relatedMatchId: input.relatedMatchId } : {}),
    ...(input.relatedClaimId ? { relatedClaimId: input.relatedClaimId } : {}),
    durationMs: Math.max(0, Date.now() - input.startedAt),
    createdAt: new Date().toISOString(),
  };
}

export function buildReportEventScope(report: ReportRecord): {
  isDemo: boolean;
  demoWorkspaceId?: string;
  participantIds: string[];
} {
  return {
    isDemo: Boolean(report.isDemo),
    ...(report.demoWorkspaceId ? { demoWorkspaceId: report.demoWorkspaceId } : {}),
    participantIds: [report.userId],
  };
}
