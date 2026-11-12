// Phase 8 — M: email delivery, per-user email preferences, cost attribution roll-ups, recommendations.
// Browser-safe (the web app imports this module).
import { z } from 'zod';

// ───────────────────────── Email types ─────────────────────────

export const EMAIL_TYPES = ['task_assigned', 'review_requested', 'sharing', 'intake_update', 'retention_deadline', 'export_ready', 'agent_finished', 'support_update'] as const;
export type EmailType = (typeof EMAIL_TYPES)[number];

export const EMAIL_TYPE_INFO: Record<EmailType, { label: string; description: string }> = {
  task_assigned: { label: 'Task assignments', description: 'A matter task, review row or intake request is assigned to you.' },
  review_requested: { label: 'Review requests', description: 'Someone asks you to review a task, an approval or a result.' },
  sharing: { label: 'Sharing', description: 'Something is shared with you, or you are added to a Space.' },
  intake_update: { label: 'Intake updates', description: 'A request you follow gets a message or is resolved.' },
  retention_deadline: { label: 'Deadlines and retention', description: 'Task due dates, contract obligations and data about to be removed by retention.' },
  export_ready: { label: 'Exports ready', description: 'A table export you asked for is ready to download.' },
  agent_finished: { label: 'Agent runs finished', description: 'A scheduled agent, research run, contract review or chronology finished.' },
  support_update: { label: 'Support requests', description: 'A support request you opened (or, for admins, any in the workspace) gets a reply or changes status; weekly analytics reports.' }, // Phase 11 — B3
};

/** Notification kinds (notifications.kind) that can be emailed, by email type. Anything else stays in-app only. */
export function emailTypeForKind(kind: string): EmailType | null {
  switch (kind) {
    case 'task.assigned': case 'grid.assigned': case 'intake.assigned': return 'task_assigned';
    case 'task.review_requested': case 'task.reviewed': case 'intake.review': case 'space.approval': case 'agent_builder.publish_requested': return 'review_requested';
    case 'space.invite': case 'space.approved': case 'agent_builder.shared': case 'space.joined': return 'sharing';
    case 'intake.message': case 'intake.resolved': case 'intake.ack': return 'intake_update';
    case 'task.due': case 'contract.obligation_due': return 'retention_deadline';
    case 'grid.export_ready': return 'export_ready';
    case 'schedule.run_done': case 'schedule.run_failed': case 'schedule.needs_input': case 'research.done': case 'contract.reviewed': case 'chronology.ready': case 'task.completed': case 'task.blocked': return 'agent_finished';
    default:
      if (kind.startsWith('share.')) return 'sharing';
      if (kind.startsWith('retention.')) return 'retention_deadline';
      if (kind.startsWith('export.') && kind.endsWith('_ready')) return 'export_ready';
      if (kind.startsWith('support.') || kind === 'insights.weekly_report') return 'support_update'; // Phase 11 — B3
      return null;
  }
}

export const UpdateEmailPreferencesSchema = z.object({
  /** Only the keys present change. */
  types: z.record(z.enum(EMAIL_TYPES), z.boolean()).optional(),
  digest: z.boolean().optional(),
});
export type UpdateEmailPreferencesInput = z.infer<typeof UpdateEmailPreferencesSchema>;

export type EmailTransportName = 'log' | 'postmark' | 'smtp';
export interface EmailPreferencesDTO {
  types: { type: EmailType; label: string; description: string; enabled: boolean }[];
  digest: boolean;
  /** Emails really leave the server (transport is not `log`). */
  delivering: boolean;
}
export interface EmailStatusDTO {
  transport: EmailTransportName;
  /** The transport is `log`: messages are stored but never sent. Admins see a banner. */
  banner: boolean;
  /** The configured transport is missing settings (for example no SMTP_URL) and fell back to `log`. */
  misconfigured: boolean;
  message: string;
  from: string;
}

// ───────────────────────── Cost attribution ─────────────────────────

export interface MatterCostRowDTO {
  /** null = usage with no matter context. */
  matterId: string | null;
  clientMatterId: string | null;
  label: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}
export interface MatterCostReportDTO {
  days: number;
  rows: MatterCostRowDTO[];
  attributedCostUsd: number;
  unattributedCostUsd: number;
  byClientMatter: MatterCostRowDTO[];
}
export const COST_BREAKDOWN_DIMENSIONS = ['jobTitle', 'practiceArea', 'department'] as const;
export type CostBreakdownDimension = (typeof COST_BREAKDOWN_DIMENSIONS)[number];
export interface CostBreakdownRowDTO { key: string; users: number; calls: number; tokens: number; costUsd: number }
export interface CostBreakdownDTO { days: number; dimension: CostBreakdownDimension; rows: CostBreakdownRowDTO[] }

export interface FeatureRecommendationDTO { key: string; label: string; description: string; reason: string; settingsPath: string }
export interface FeatureRecommendationsDTO { items: FeatureRecommendationDTO[] }

/** SCIM profile attributes saved for a member. */
export interface UserProfileAttrsDTO { userId: string; jobTitle: string; practiceArea: string; department: string; source: 'scim' | 'admin' }
