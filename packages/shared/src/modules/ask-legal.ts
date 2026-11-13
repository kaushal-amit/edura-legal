// Phase 13 — L1: "Ask Legal", a branded self-service for business colleagues (sales, HR, procurement). Answers come only
// from the knowledge the legal team approved (policy / FAQ / playbook Vault projects and published playbooks), with
// citations and a coverage check; anything not covered, or caught by a routing rule, goes to Legal as an intake request.
import { z } from 'zod';

export const ASK_LEGAL_SOURCE_KINDS = ['policy', 'faq', 'playbook'] as const;
export type AskLegalSourceKind = (typeof ASK_LEGAL_SOURCE_KINDS)[number];

/** Topics the built-in classifier assigns to every question (analytics: top topics). */
export const ASK_LEGAL_TOPICS = [
  'nda', 'contracts', 'privacy', 'employment', 'procurement', 'marketing', 'ip', 'compliance', 'litigation', 'regulatory', 'corporate', 'other',
] as const;
export type AskLegalTopic = (typeof ASK_LEGAL_TOPICS)[number];

/** Sensitive topics a routing rule can send straight to a lawyer (built-in classifier lexicons). */
export const ASK_LEGAL_ROUTE_TOPICS = [
  'litigation', 'employment_dispute', 'regulatory_investigation', 'data_breach', 'whistleblowing', 'criminal',
] as const;
export type AskLegalRouteTopic = (typeof ASK_LEGAL_ROUTE_TOPICS)[number];

export const ASK_LEGAL_RULE_KINDS = ['keyword', 'topic', 'value_threshold'] as const;
export type AskLegalRuleKind = (typeof ASK_LEGAL_RULE_KINDS)[number];

/** answered = shown to the business user; not_covered = no approved source covers it; routed = a rule sent it to Legal. */
export const ASK_LEGAL_STATUSES = ['answered', 'not_covered', 'routed', 'blocked'] as const;
export type AskLegalStatus = (typeof ASK_LEGAL_STATUSES)[number];

export const ASK_LEGAL_TEMPLATES = ['policy', 'nda', 'contract_review'] as const;
export type AskLegalTemplate = (typeof ASK_LEGAL_TEMPLATES)[number];

export const ASK_LEGAL_TONES = ['friendly', 'neutral', 'formal'] as const;
export type AskLegalTone = (typeof ASK_LEGAL_TONES)[number];

export const ASK_LEGAL_CONFIDENCE = ['high', 'medium', 'low'] as const;
export type AskLegalConfidence = (typeof ASK_LEGAL_CONFIDENCE)[number];

/** Free requester seats per paid (full) seat, with a floor (plan rule; null full-seat cap = unlimited). */
export const REQUESTER_SEATS_PER_FULL_SEAT = 10;
export const REQUESTER_SEATS_MIN = 25;

export const ASK_LEGAL_DEFAULT_DISCLAIMER =
  'Ask Legal gives general guidance from our internal policies for colleagues. It is not legal advice and must not be shared outside the company or relied on for external use. For anything specific, send it to Legal.';

const DOMAIN_RE = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;
const uuid = z.string().uuid();

export const AskLegalRoutingRuleSchema = z.object({
  id: z.string().trim().max(40).regex(/^[A-Za-z0-9_-]*$/).default(''),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(ASK_LEGAL_RULE_KINDS),
  keywords: z.array(z.string().trim().min(2).max(80)).max(50).default([]),
  topic: z.enum(ASK_LEGAL_ROUTE_TOPICS).nullable().default(null),
  /** value_threshold: questions mentioning (or with a contract value of) this amount or more go to a lawyer. */
  threshold: z.number().positive().max(1e13).nullable().default(null),
  /** Shown to the business user when the rule routes their question. */
  message: z.string().trim().max(300).default(''),
  active: z.boolean().default(true),
}).superRefine((r, ctx) => {
  if (r.kind === 'keyword' && !r.keywords.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['keywords'], message: 'Add at least one keyword' });
  if (r.kind === 'topic' && !r.topic) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['topic'], message: 'Choose a topic' });
  if (r.kind === 'value_threshold' && !r.threshold) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['threshold'], message: 'Enter an amount' });
});
export type AskLegalRoutingRule = z.output<typeof AskLegalRoutingRuleSchema>;

export const AskLegalSourceSchema = z.object({ projectId: uuid, kind: z.enum(ASK_LEGAL_SOURCE_KINDS) });
export type AskLegalSource = z.output<typeof AskLegalSourceSchema>;

export const ASK_LEGAL_NDA_PLACEHOLDERS = ['company', 'counterparty', 'counterpartyAddress', 'purpose', 'termYears', 'governingLaw', 'effectiveDate', 'mutuality'] as const;

export const AskLegalNdaSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  title: z.string().trim().min(1).max(160).default('Mutual non-disclosure agreement'),
  /** Approved template (Markdown) with {{placeholders}}; empty = the built-in template. */
  body: z.string().max(40_000).default(''),
  allowedGoverningLaws: z.array(z.string().trim().min(2).max(80)).max(30).default(['England and Wales', 'Ireland', 'Germany', 'France', 'Netherlands']),
  standardTermYears: z.number().int().min(1).max(10).default(2),
  maxTermYears: z.number().int().min(1).max(10).default(3),
  allowOneWay: z.boolean().default(false),
  /** Optional approved playbook the template follows (shown to the reviewing lawyer). */
  playbookId: uuid.nullable().default(null),
});
export type AskLegalNdaSettings = z.output<typeof AskLegalNdaSettingsSchema>;

export const AskLegalAudienceSchema = z.object({
  /** Internal users (owners, admins, members, viewers) may use Ask Legal too. */
  internalUsers: z.boolean().default(true),
  /** Invited (or SSO-provisioned) requester seats may use Ask Legal. */
  requesters: z.boolean().default(true),
  /** When set, only people whose email is in one of these domains may ask. */
  emailDomains: z.array(z.string().trim().toLowerCase().refine((d) => DOMAIN_RE.test(d), { message: 'Enter a domain such as company.com' })).max(20).default([]),
});

export const AskLegalConfigSchema = z.object({
  enabled: z.boolean().default(false),
  title: z.string().trim().min(1).max(120).default('Ask Legal'),
  intro: z.string().trim().max(1000).default('Ask a question about our contracts and policies. Answers come from the policies the legal team has approved.'),
  tone: z.enum(ASK_LEGAL_TONES).default('friendly'),
  disclaimer: z.string().trim().min(1).max(1000).default(ASK_LEGAL_DEFAULT_DISCLAIMER),
  /** Approved knowledge: Vault projects marked as policies, FAQs or playbooks. Matter projects are never allowed. */
  sources: z.array(AskLegalSourceSchema).max(20).default([]),
  /** Approved (published) playbooks whose standard positions may be quoted. */
  playbookIds: z.array(uuid).max(20).default([]),
  /** Where promoted lawyer answers are filed (must be one of the approved FAQ sources). */
  faqProjectId: uuid.nullable().default(null),
  routingRules: z.array(AskLegalRoutingRuleSchema).max(50).default([]),
  audience: AskLegalAudienceSchema.default({}),
  /** Share of factual statements that must carry a citation before an answer is shown. */
  minCoverage: z.number().min(0.5).max(1).default(0.8),
  /** Questions per user per hour. */
  ratePerHour: z.number().int().min(1).max(500).default(30),
  nda: AskLegalNdaSettingsSchema.default({}),
  contractReview: z.boolean().default(true),
});
export type AskLegalConfig = z.output<typeof AskLegalConfigSchema>;
export type AskLegalConfigInput = z.input<typeof AskLegalConfigSchema>;

export interface AskLegalSourceProjectDTO {
  projectId: string; name: string; kind: AskLegalSourceKind; fileCount: number; readyCount: number;
  /** Why the project cannot be used (linked to a matter, deleted). Ineligible projects are never searched. */
  problem: 'matter' | 'deleted' | 'missing' | null;
}
export interface AskLegalConfigDTO extends AskLegalConfig {
  updatedAt: string | null;
  sourceProjects: AskLegalSourceProjectDTO[];
  playbooks: Array<{ id: string; name: string; published: boolean }>;
  askPath: string;
}

export interface AskLegalKnowledgeOptionsDTO {
  projects: Array<{ id: string; name: string; isKnowledgeBase: boolean; fileCount: number; eligible: boolean; reason: 'matter' | null }>;
  playbooks: Array<{ id: string; name: string; published: boolean }>;
}

export const AskLegalContextSchema = z.object({
  department: z.string().trim().max(120).optional(),
  country: z.string().trim().max(120).optional(),
  counterparty: z.string().trim().max(200).optional(),
  contractValue: z.number().nonnegative().max(1e13).nullable().optional(),
  neededBy: z.string().trim().max(40).optional(),
}).default({});
export type AskLegalContext = z.output<typeof AskLegalContextSchema>;
export const ASK_LEGAL_CONTEXT_FIELDS = ['department', 'country', 'counterparty', 'contractValue', 'neededBy'] as const;

export const AskQuestionSchema = z.object({
  question: z.string().trim().min(5).max(2000),
  context: AskLegalContextSchema,
});

export const SendToLegalSchema = z.object({
  note: z.string().trim().max(4000).default(''),
  context: AskLegalContextSchema.optional(),
});

export const AskFeedbackSchema = z.object({
  helpful: z.boolean(),
  comment: z.string().trim().max(1000).default(''),
});

export const AskNdaSchema = z.object({
  counterparty: z.string().trim().min(2).max(200),
  counterpartyAddress: z.string().trim().max(400).default(''),
  purpose: z.string().trim().min(5).max(1000),
  mutual: z.boolean().default(true),
  termYears: z.number().int().min(1).max(20),
  governingLaw: z.string().trim().min(2).max(80),
  effectiveDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Anything that departs from the standard template ("they want a 5-year term", "their paper"). */
  changes: z.string().trim().max(2000).default(''),
  context: AskLegalContextSchema.optional(),
});
export type AskNdaInput = z.output<typeof AskNdaSchema>;

/** Contract review request (multipart): these fields plus up to 10 files. */
export const AskContractReviewSchema = z.object({
  counterparty: z.string().trim().min(2).max(200),
  contractType: z.string().trim().min(2).max(120),
  summary: z.string().trim().min(5).max(4000),
  contractValue: z.coerce.number().nonnegative().max(1e13).optional(),
  neededBy: z.string().trim().max(40).default(''),
  department: z.string().trim().max(120).default(''),
});

export const PromoteFaqSchema = z.object({
  question: z.string().trim().min(5).max(2000),
  answer: z.string().trim().min(5).max(20_000),
  projectId: uuid.optional(),
});

export const InviteRequestersSchema = z.object({
  emails: z.array(z.string().trim().toLowerCase().email()).min(1).max(100),
});

export const AskLegalAnalyticsQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });

export interface AskLegalCitationDTO {
  n: number;
  kind: 'document' | 'playbook';
  title: string;
  fileId: string | null;
  projectId: string | null;
  playbookId: string | null;
  page: number | null;
  quote: string;
}

export interface AskLegalRequestRefDTO { id: string; reference: string; status: string; resolution: string | null; updatedAt: string }

export interface AskLegalQuestionDTO {
  id: string;
  template: AskLegalTemplate;
  status: AskLegalStatus;
  question: string;
  context: AskLegalContext;
  /** The answer shown to the business user (with [[c:N]] markers) — null unless status is 'answered'. */
  answer: string | null;
  citations: AskLegalCitationDTO[];
  /** Share of factual statements carrying a citation (0..1); null when no answer was produced. */
  coverage: number | null;
  confidence: AskLegalConfidence | null;
  topic: AskLegalTopic;
  /** Why there is no answer: 'not_covered' | 'rule' | 'dlp' | 'low_coverage' | 'nda_non_standard' | 'disabled'. */
  reason: string | null;
  matchedRule: { name: string; kind: AskLegalRuleKind; message: string } | null;
  canSendToLegal: boolean;
  request: AskLegalRequestRefDTO | null;
  feedback: { helpful: boolean; comment: string } | null;
  /** NDA template: the generated document can be downloaded. */
  documentPath: string | null;
  issues: string[];
  disclaimer: string;
  createdAt: string;
}

export interface AskLegalPortalDTO {
  enabled: boolean;
  canUse: boolean;
  /** Why the viewer cannot ask: 'disabled' | 'audience' | 'guest' | 'domain'. */
  blockedReason: string | null;
  title: string;
  intro: string;
  disclaimer: string;
  workspaceName: string;
  templates: { policy: boolean; nda: boolean; contractReview: boolean };
  nda: { allowedGoverningLaws: string[]; standardTermYears: number; maxTermYears: number; allowOneWay: boolean } | null;
  portalPath: string | null;
  isRequester: boolean;
  isTeam: boolean;
}

export interface AskLegalSourceTextDTO { fileId: string; name: string; projectName: string; kind: AskLegalSourceKind; text: string; truncated: boolean }

export interface AskLegalAnalyticsDTO {
  days: number;
  total: number;
  answered: number;
  routed: number;
  notCovered: number;
  blocked: number;
  sentToLegal: number;
  /** answered / total (questions resolved without Legal). */
  deflectionRate: number | null;
  helpful: number;
  notHelpful: number;
  helpfulRate: number | null;
  byTemplate: Record<AskLegalTemplate, number>;
  topTopics: Array<{ topic: AskLegalTopic; total: number; answered: number; routed: number }>;
  byDay: Array<{ day: string; answered: number; routed: number; notCovered: number }>;
  unanswered: Array<{
    id: string; question: string; topic: AskLegalTopic; status: AskLegalStatus; reason: string | null; createdAt: string;
    request: AskLegalRequestRefDTO | null; promoted: boolean;
  }>;
  feedback: Array<{ id: string; question: string; helpful: boolean; comment: string; createdAt: string }>;
  requesters: { used: number; cap: number | null };
}

export interface AskLegalRequestersDTO {
  members: Array<{ userId: string; email: string; name: string; joinedAt: string }>;
  invitations: Array<{ id: string; email: string; createdAt: string }>;
  used: number;
  cap: number | null;
}

export interface AskLegalPromoteResultDTO { fileId: string; projectId: string; name: string }
