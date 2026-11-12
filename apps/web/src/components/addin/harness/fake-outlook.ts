/** In-memory fake of the Outlook read-mode item the task pane uses. Dev harness only. */
import { HarnessStore, type HarnessLogEntry } from './store';

export interface FakeAttachment { id: string; name: string; size: number; contentType: string; isInline: boolean; attachmentType: 'file' | 'item' | 'cloud'; content: string }

const DRAFT_AMENDMENT = `AMENDMENT No. 1 TO THE MASTER SERVICES AGREEMENT

1. The term of the Agreement is extended by twelve (12) months.
2. Clause 9.1 is replaced: "Each party's aggregate liability is capped at two times (2x) the fees paid in the twelve months before the claim."
3. All other terms remain unchanged.`;

const toBase64 = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
};

export class FakeMailbox {
  readonly store = new HarnessStore();
  log: HarnessLogEntry[] = [];
  /** The HTML handed to displayReplyForm, shown by the harness as the reply window. */
  replyHtml: string | null = null;
  /** Harness toggle: pretend Outlook lacks Mailbox 1.8 (no attachment content). */
  legacyApi = false;

  // Phase 8 — W: compose mode (a new message being written) and the new-message windows opened by displayNewMessageForm.
  composeMode = false;
  composeSubject = 'Amendment to the MSA';
  composeTo: { displayName: string; emailAddress: string }[] = [];
  composeBody = 'Hi Dana,\n\nPlease find attached the draft amendment. We guarantee the cap is as agreed [confirm the cap].\n\nBest,\nYou';
  composeAttachments: { name: string }[] = [];
  newMessages: { subject: string; to: string[]; htmlBody: string }[] = [];
  /** ItemChanged handlers registered by the pane; fired when the harness switches between a message and a draft. */
  private itemChanged: Array<() => void> = [];
  fireItemChanged(): void { for (const h of this.itemChanged) h(); }

  subject = 'MSA renewal: liability cap and term';
  from = { displayName: 'Dana Smith', emailAddress: 'dana.smith@northwind.example' };
  to = [{ displayName: 'You', emailAddress: 'you@contoso-legal.example' }];
  cc = [{ displayName: 'Lee Park', emailAddress: 'lee.park@northwind.example' }];
  date = new Date('2026-11-10T09:12:00Z');
  body = `Hi,

Thanks for your help on the renewal. Our board has approved a twelve-month extension of the Master Services Agreement, but they want the liability cap raised to two times the annual fees, and they are asking whether the 90-day termination notice still applies.

Could you review the attached draft amendment and send us your comments by Friday? We would also like to know whether the change needs a formal signature from both parties or can be agreed by email.

This is urgent for us because the current term ends on 30 November.

Best regards,
Dana Smith
Head of Procurement, Northwind Analytics

> On 3 Nov, you wrote:
> Happy to help with the renewal once you have the board's view.`;

  attachments: FakeAttachment[] = [
    { id: 'att-1', name: 'Draft amendment No 1.txt', size: DRAFT_AMENDMENT.length, contentType: 'text/plain', isInline: false, attachmentType: 'file', content: toBase64(DRAFT_AMENDMENT) },
    { id: 'att-2', name: 'Pricing schedule.csv', size: 64, contentType: 'text/csv', isInline: false, attachmentType: 'file', content: toBase64('Item,Annual fee\nPlatform,120000\nSupport,24000\n') },
    { id: 'att-3', name: 'northwind-logo.gif', size: 2048, contentType: 'image/gif', isInline: true, attachmentType: 'file', content: '' },
  ];

  addLog(e: Omit<HarnessLogEntry, 'id' | 'at'>): void {
    this.log = [{ ...e, id: this.log.length + 1, at: new Date().toLocaleTimeString() }, ...this.log];
    this.store.emit();
  }

  /** The Office.context.mailbox shape. */
  mailbox() {
    const self = this;
    const ok = <T>(value: T) => ({ status: 'succeeded', value, error: null, asyncContext: undefined });
    const fail = (message: string) => ({ status: 'failed', value: undefined, error: { message, code: 9000, name: 'HarnessError' }, asyncContext: undefined });
    const cbOf = (a: unknown, b: unknown) => (typeof a === 'function' ? a : b) as ((r: unknown) => void) | undefined;
    const composeField = <T,>(get: () => T, set?: (v: T) => void) => ({
      getAsync(opts?: unknown, cb?: unknown) { const done = cbOf(opts, cb); setTimeout(() => done?.(ok(get())), 10); },
      setAsync(v: T, opts?: unknown, cb?: unknown) { const done = cbOf(opts, cb); set?.(v); self.store.emit(); setTimeout(() => done?.(ok(undefined)), 10); },
    });
    const composeItem = {
      itemType: 'message',
      subject: composeField(() => self.composeSubject, (v) => { self.composeSubject = v; }),
      to: composeField(() => self.composeTo),
      cc: composeField(() => [] as { displayName: string; emailAddress: string }[]),
      body: {
        getAsync(_coercion: string, opts?: unknown, cb?: unknown) { const done = cbOf(opts, cb); setTimeout(() => done?.(ok(self.composeBody)), 10); },
        setAsync(data: string, opts?: unknown, cb?: unknown) {
          const done = cbOf(opts, cb);
          self.composeBody = data;
          self.addLog({ kind: 'insert', detail: 'body.setAsync called', inserted: data.slice(0, 80) });
          setTimeout(() => done?.(ok(undefined)), 10);
        },
      },
      getAttachmentsAsync(opts?: unknown, cb?: unknown) {
        const done = cbOf(opts, cb);
        setTimeout(() => done?.(ok(self.composeAttachments.map((a, i) => ({ id: `c${i}`, name: a.name, isInline: false })))), 10);
      },
    };
    const item = {
      itemType: 'message',
      get subject() { return self.subject; },
      get from() { return self.from; },
      get sender() { return self.from; },
      get to() { return self.to; },
      get cc() { return self.cc; },
      get dateTimeCreated() { return self.date; },
      internetMessageId: '<harness-0001@northwind.example>',
      get attachments() { return self.attachments.map(({ content: _c, ...a }) => a); },
      body: {
        getAsync(coercion: string, opts?: unknown, cb?: unknown) {
          const done = cbOf(opts, cb);
          setTimeout(() => done?.(coercion === 'html' ? ok(`<pre>${self.body}</pre>`) : ok(self.body)), 20);
        },
      },
      getAttachmentContentAsync(id: string, opts?: unknown, cb?: unknown) {
        const done = cbOf(opts, cb);
        if (self.legacyApi) throw new Error('getAttachmentContentAsync requires Mailbox 1.8');
        const a = self.attachments.find((x) => x.id === id);
        setTimeout(() => done?.(a ? ok({ format: 'base64', content: a.content }) : fail('Attachment not found')), 20);
      },
      displayReplyForm(arg: string | { htmlBody?: string }) {
        self.replyHtml = typeof arg === 'string' ? arg : arg.htmlBody ?? '';
        self.addLog({ kind: 'reply', detail: 'displayReplyForm called' });
      },
      displayReplyAllForm(arg: string | { htmlBody?: string }) {
        self.replyHtml = typeof arg === 'string' ? arg : arg.htmlBody ?? '';
        self.addLog({ kind: 'reply', detail: 'displayReplyAllForm called' });
      },
    };
    return {
      get item() { return self.composeMode ? composeItem : item; },
      /** Opens the compose window with the given parts (the harness shows it next to the message). */
      displayNewMessageForm(p: { toRecipients?: string[]; subject?: string; htmlBody?: string }) {
        self.newMessages = [...self.newMessages, { subject: p.subject ?? '', to: p.toRecipients ?? [], htmlBody: p.htmlBody ?? '' }];
        self.addLog({ kind: 'reply', detail: `displayNewMessageForm: "${p.subject ?? ''}"` });
      },
      userProfile: { displayName: 'You (harness)', emailAddress: 'you@contoso-legal.example' },
      addHandlerAsync(_type: string, handler: unknown, cb?: (r: unknown) => void) {
        if (typeof handler === 'function') self.itemChanged.push(handler as () => void);
        cb?.(ok(undefined));
      },
      removeHandlerAsync(_type: string, cb?: (r: unknown) => void) { cb?.(ok(undefined)); },
    };
  }
}
