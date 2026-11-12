// Phase 3 — Word and Outlook add-ins: zod schemas, DTOs and pure helpers shared by the API, the AI
// package and the task panes. Owned by the Office add-ins agent (see docs/04-phase3-contracts.md).
import { z } from 'zod';
import type { Citation } from '../citations.js';
import type { FileDTO } from '../dto.js';

// ───────────────────────── Limits ─────────────────────────

/** Characters of document text accepted by the edit-suggestion endpoint. */
export const ADDIN_MAX_TEXT_CHARS = 400_000;
/** Characters of email body read from Outlook (long threads are capped). */
export const ADDIN_EMAIL_MAX_CHARS = 50_000;
/** Attachments saved with an email, and bytes per attachment. */
export const ADDIN_MAX_ATTACHMENTS = 10;
export const ADDIN_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Vault projects a reply draft may be grounded in. */
export const ADDIN_MAX_REPLY_PROJECTS = 5;
/** Word's `body.search()` refuses search strings longer than this. */
export const ADDIN_WORD_SEARCH_LIMIT = 255;
/** localStorage key holding the add-in's bearer token (never shared with the web app's cookie). */
export const ADDIN_TOKEN_STORAGE_KEY = 'edura-addin-token';
/** `type` of the message the /addin/connect dialog sends to the task pane. */
export const ADDIN_DIALOG_MESSAGE = 'edura-addin-code';

// ───────────────────────── Word: edit suggestions ─────────────────────────

export const ADDIN_EDIT_SCOPES = ['selection', 'document'] as const;
export type AddinEditScope = (typeof ADDIN_EDIT_SCOPES)[number];

export const AddinSuggestionsSchema = z.object({
  text: z.string().min(1, 'The document is empty').max(ADDIN_MAX_TEXT_CHARS, 'The document is too long for one request; select a part of it'),
  scope: z.enum(ADDIN_EDIT_SCOPES).default('document'),
  instruction: z.string().trim().min(1, 'Say what to change').max(4000),
  playbookId: z.string().uuid().nullish(),
});
export type AddinSuggestionsInput = z.infer<typeof AddinSuggestionsSchema>;

export interface AddinSuggestionDTO {
  id: string;
  /** Exact substring of the submitted text. */
  original: string;
  replacement: string;
  rationale: string;
  /** 0-based occurrence of `original` in the submitted text (Word may find it more than once). */
  occurrence: number;
  /** Offset of `original` in the submitted text. */
  start: number;
}

export interface AddinSuggestionsDTO {
  suggestions: AddinSuggestionDTO[];
  /** Suggestions the model returned that were dropped (original not found exactly, overlap, no-op). */
  dropped: number;
}

// ───────────────────────── Word: playbook review ─────────────────────────

/** JSON form of POST /api/addin/word/playbook-review (the panes send multipart with field `files` instead). */
export const AddinPlaybookReviewSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  docxBase64: z.string().min(1).optional(),
  /** Fallback when the host cannot export the file: the body text, stored as .txt. */
  text: z.string().min(1).max(ADDIN_MAX_TEXT_CHARS).optional(),
  playbookId: z.string().uuid(),
  projectId: z.string().uuid().nullish(),
}).refine((b) => Boolean(b.docxBase64) || Boolean(b.text), { message: 'Send the document (docxBase64) or its text' });
export type AddinPlaybookReviewInput = z.infer<typeof AddinPlaybookReviewSchema>;

export interface AddinPlaybookReviewDTO { contractId: string; fileId: string }

// ───────────────────────── Outlook ─────────────────────────

export const AddinEmailSchema = z.object({
  subject: z.string().max(1000).default(''),
  from: z.string().max(500).default(''),
  to: z.array(z.string().max(500)).max(100).default([]),
  cc: z.array(z.string().max(500)).max(100).default([]),
  date: z.string().max(100).nullish(),
  body: z.string().max(ADDIN_EMAIL_MAX_CHARS + 1000).default(''),
});
export type AddinEmailInput = z.infer<typeof AddinEmailSchema>;

export const AddinSummarizeSchema = z.object({ email: AddinEmailSchema });

export interface AddinEmailSummaryDTO {
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  needsJudgment: boolean;
  judgmentReasons: string[];
}

export const AddinDraftReplySchema = z.object({
  email: AddinEmailSchema,
  instruction: z.string().trim().max(4000).nullish(),
  projectIds: z.array(z.string().uuid()).max(ADDIN_MAX_REPLY_PROJECTS).default([]),
});
export type AddinDraftReplyInput = z.infer<typeof AddinDraftReplySchema>;

export interface AddinDraftReplyDTO {
  /** Markdown with [[c:n]] citation markers. */
  body: string;
  citations: Citation[];
}

/** JSON form of POST /api/addin/outlook/save (the panes send multipart: `projectId`, `email` as JSON, attachments in `files`). */
export const AddinSaveEmailSchema = z.object({
  projectId: z.string().uuid(),
  email: AddinEmailSchema,
  attachments: z.array(z.object({ name: z.string().trim().min(1).max(255), contentBase64: z.string().min(1) })).max(ADDIN_MAX_ATTACHMENTS).default([]),
});
export type AddinSaveEmailInput = z.infer<typeof AddinSaveEmailSchema>;

export interface AddinSaveEmailDTO {
  files: FileDTO[];
  /** Attachments that were not stored, with the reason (unsupported type, too large). */
  skipped: { name: string; reason: string }[];
}

// ───────────────────────── Pure helpers ─────────────────────────

/**
 * How to find a quote with Word's `search()`, which refuses strings over 255 characters and cannot
 * match across paragraph breaks. Short single-paragraph quotes are searched as is. Otherwise search
 * the start and the end separately and expand the first range to the second.
 */
export interface AddinSearchPlan { start: string; end: string | null }

const SEARCH_PIECE = 200;

function cutHead(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.5 ? cut.slice(0, sp) : cut).trimEnd();
}

function cutTail(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(s.length - max);
  const sp = cut.indexOf(' ');
  return (sp >= 0 && sp < max * 0.5 ? cut.slice(sp + 1) : cut).trimStart();
}

/** Non-breaking spaces, and paragraph / line breaks (Word cannot search across them). */
const NBSP_RE = new RegExp(String.fromCharCode(0xa0), 'g');
const BREAK_RE = new RegExp('[' + [13, 10, 11, 12, 0x2028, 0x2029].map((c) => String.fromCharCode(c)).join('') + ']+');

export function addinSearchPlan(quote: string, limit = ADDIN_WORD_SEARCH_LIMIT): AddinSearchPlan {
  const q = quote.replace(NBSP_RE, ' ').trim();
  const lines = q.split(BREAK_RE).map((l) => l.trim()).filter(Boolean);
  if (lines.length <= 1 && q.length <= limit) return { start: q, end: null };
  const piece = Math.min(SEARCH_PIECE, limit);
  const first = lines[0] ?? q;
  const last = lines[lines.length - 1] ?? q;
  const start = cutHead(first, piece);
  const end = cutTail(last, piece);
  return { start, end: lines.length === 1 && end === start ? null : end };
}

/** Word search syntax treats `^` as a special-character prefix; escape it. */
export function addinEscapeWordSearch(s: string): string {
  return s.replace(/\^/g, '^^');
}

export type AddinHost = 'word' | 'outlook';

/** Stable add-in ids (one per host). Changing them makes Office treat the add-in as a new one. */
export const ADDIN_MANIFEST_IDS: Record<AddinHost, string> = {
  word: '6d7f2f0e-3c1b-4e7a-9a43-2b1d8c5e7f10',
  outlook: '9b2e4a61-5f0d-4c38-8e17-7a6c3d2b1e94',
};
export const ADDIN_MANIFEST_VERSION = '1.0.0.0';
export const ADDIN_DEFAULT_ORIGIN = 'https://localhost:3000';

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** Normalise a configured origin: https only (Office refuses http except for localhost), no trailing slash or path. */
export function addinOrigin(raw: string | undefined | null): string {
  const v = (raw ?? '').trim() || ADDIN_DEFAULT_ORIGIN;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return ADDIN_DEFAULT_ORIGIN;
    return u.origin;
  } catch {
    return ADDIN_DEFAULT_ORIGIN;
  }
}

/** Add-in-only XML manifest: a TaskPaneApp for Word, a MailApp (message read) for Outlook. */
export function buildAddinManifest(host: AddinHost, rawOrigin: string): string {
  const o = xmlEscape(addinOrigin(rawOrigin));
  const icon = (n: number) => `${o}/addin/icon-${n}.png`;
  const common = (description: string) => `  <Id>${ADDIN_MANIFEST_IDS[host]}</Id>
  <Version>${ADDIN_MANIFEST_VERSION}</Version>
  <ProviderName>Edura Legal</ProviderName>
  <DefaultLocale>en-US</DefaultLocale>
  <DisplayName DefaultValue="Edura Legal"/>
  <Description DefaultValue="${xmlEscape(description)}"/>
  <IconUrl DefaultValue="${icon(32)}"/>
  <HighResolutionIconUrl DefaultValue="${icon(64)}"/>
  <SupportUrl DefaultValue="${o}/settings?tab=addins"/>
  <AppDomains>
    <AppDomain>${o}</AppDomain>
  </AppDomains>`;
  const icons = `<Icon>
                    <bt:Image size="16" resid="Icon.16"/>
                    <bt:Image size="32" resid="Icon.32"/>
                    <bt:Image size="80" resid="Icon.80"/>
                  </Icon>`;
  const resources = (taskpane: string) => `    <Resources>
      <bt:Images>
        <bt:Image id="Icon.16" DefaultValue="${icon(16)}"/>
        <bt:Image id="Icon.32" DefaultValue="${icon(32)}"/>
        <bt:Image id="Icon.80" DefaultValue="${icon(80)}"/>
      </bt:Images>
      <bt:Urls>
        <bt:Url id="Commands.Url" DefaultValue="${o}/addin/commands.html"/>
        <bt:Url id="Taskpane.Url" DefaultValue="${o}${taskpane}"/>
      </bt:Urls>
      <bt:ShortStrings>
        <bt:String id="Group.Label" DefaultValue="Edura"/>
        <bt:String id="Button.Label" DefaultValue="Open Edura"/>
      </bt:ShortStrings>
      <bt:LongStrings>
        <bt:String id="Button.Tooltip" DefaultValue="Open the Edura Legal task pane."/>
      </bt:LongStrings>
    </Resources>`;
  const button = (id: string, withTaskpaneId: boolean) => `<Control xsi:type="Button" id="${id}">
                  <Label resid="Button.Label"/>
                  <Supertip>
                    <Title resid="Button.Label"/>
                    <Description resid="Button.Tooltip"/>
                  </Supertip>
                  ${icons}
                  <Action xsi:type="ShowTaskpane">${withTaskpaneId ? '\n                    <TaskpaneId>EduraTaskpane</TaskpaneId>' : ''}
                    <SourceLocation resid="Taskpane.Url"/>
                  </Action>
                </Control>`;

  if (host === 'word') {
    return `<?xml version="1.0" encoding="UTF-8"?>
<OfficeApp xmlns="http://schemas.microsoft.com/office/appforoffice/1.1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:bt="http://schemas.microsoft.com/office/officeappbasictypes/1.0" xmlns:ov="http://schemas.microsoft.com/office/taskpaneappversionoverrides" xsi:type="TaskPaneApp">
${common('Ask about, edit and review the open document with Edura Legal. Suggested edits go in as tracked changes.')}
  <Hosts>
    <Host Name="Document"/>
  </Hosts>
  <Requirements>
    <Sets DefaultMinVersion="1.1">
      <Set Name="WordApi" MinVersion="1.3"/>
    </Sets>
  </Requirements>
  <DefaultSettings>
    <SourceLocation DefaultValue="${o}/addin/word"/>
  </DefaultSettings>
  <Permissions>ReadWriteDocument</Permissions>
  <VersionOverrides xmlns="http://schemas.microsoft.com/office/taskpaneappversionoverrides" xsi:type="VersionOverridesV1_0">
    <Hosts>
      <Host xsi:type="Document">
        <DesktopFormFactor>
          <FunctionFile resid="Commands.Url"/>
          <ExtensionPoint xsi:type="PrimaryCommandSurface">
            <OfficeTab id="TabHome">
              <Group id="Edura.Word.Group">
                <Label resid="Group.Label"/>
                ${icons}
                ${button('Edura.Word.Open', true)}
              </Group>
            </OfficeTab>
          </ExtensionPoint>
        </DesktopFormFactor>
      </Host>
    </Hosts>
${resources('/addin/word')}
  </VersionOverrides>
</OfficeApp>
`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<OfficeApp xmlns="http://schemas.microsoft.com/office/appforoffice/1.1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:bt="http://schemas.microsoft.com/office/officeappbasictypes/1.0" xmlns:mailappor="http://schemas.microsoft.com/office/mailappversionoverrides/1.0" xsi:type="MailApp">
${common('Summarise emails, draft grounded replies, run agents, review drafts and save messages to the Vault with Edura Legal.')}
  <Hosts>
    <Host Name="Mailbox"/>
  </Hosts>
  <Requirements>
    <Sets>
      <Set Name="Mailbox" MinVersion="1.1"/>
    </Sets>
  </Requirements>
  <FormSettings>
    <Form xsi:type="ItemRead">
      <DesktopSettings>
        <SourceLocation DefaultValue="${o}/addin/outlook"/>
        <RequestedHeight>450</RequestedHeight>
      </DesktopSettings>
    </Form>
    <Form xsi:type="ItemEdit">
      <DesktopSettings>
        <SourceLocation DefaultValue="${o}/addin/outlook"/>
      </DesktopSettings>
    </Form>
  </FormSettings>
  <Permissions>ReadWriteItem</Permissions>
  <Rule xsi:type="RuleCollection" Mode="Or">
    <Rule xsi:type="ItemIs" ItemType="Message" FormType="Read"/>
    <Rule xsi:type="ItemIs" ItemType="Message" FormType="Edit"/>
  </Rule>
  <DisableEntityHighlighting>false</DisableEntityHighlighting>
  <VersionOverrides xmlns="http://schemas.microsoft.com/office/mailappversionoverrides" xsi:type="VersionOverridesV1_0">
    <Requirements>
      <bt:Sets DefaultMinVersion="1.3">
        <bt:Set Name="Mailbox"/>
      </bt:Sets>
    </Requirements>
    <Hosts>
      <Host xsi:type="MailHost">
        <DesktopFormFactor>
          <FunctionFile resid="Commands.Url"/>
          <ExtensionPoint xsi:type="MessageComposeCommandSurface">
            <OfficeTab id="TabDefault">
              <Group id="Edura.Mail.Compose.Group">
                <Label resid="Group.Label"/>
                ${button('Edura.Mail.Compose.Open', false)}
              </Group>
            </OfficeTab>
          </ExtensionPoint>
          <ExtensionPoint xsi:type="MessageReadCommandSurface">
            <OfficeTab id="TabDefault">
              <Group id="Edura.Mail.Group">
                <Label resid="Group.Label"/>
                ${button('Edura.Mail.Open', false)}
              </Group>
            </OfficeTab>
          </ExtensionPoint>
        </DesktopFormFactor>
      </Host>
    </Hosts>
${resources('/addin/outlook')}
  </VersionOverrides>
</OfficeApp>
`;
}
