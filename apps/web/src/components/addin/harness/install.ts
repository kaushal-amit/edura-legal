/**
 * Installs the in-memory Office fake (window.Office / window.Word). Called by ../office.ts only when
 * `?harness=1` is set and Office reported no host, so it can never replace the real Office.js.
 */
import type { AddinKind } from '../office';
import { buildDocx } from './docx';
import { FakeMailbox } from './fake-outlook';
import { createFakeWord, FakeWordDocument } from './fake-word';

export const HARNESS_DIALOG_MESSAGE = 'edura-harness-dialog';

let wordDoc: FakeWordDocument | null = null;
let mailbox: FakeMailbox | null = null;

export function harnessWord(): FakeWordDocument | null { return wordDoc; }
export function harnessMailbox(): FakeMailbox | null { return mailbox; }

const ok = <T>(value: T) => ({ status: 'succeeded', value, error: null as unknown, asyncContext: undefined });
const fail = (code: number, message: string) => ({ status: 'failed', value: undefined, error: { code, message, name: 'HarnessError' }, asyncContext: undefined });

export function installHarness(kind: AddinKind): void {
  const legacy = () => (kind === 'word' ? wordDoc?.legacyApi : kind === 'outlook' ? mailbox?.legacyApi : false) === true;
  if (kind === 'word') wordDoc ??= new FakeWordDocument();
  if (kind === 'outlook') mailbox ??= new FakeMailbox();

  const host = kind === 'word' ? 'Word' : kind === 'outlook' ? 'Outlook' : null;
  const log = (detail: string) => {
    wordDoc?.addLog({ kind: 'dialog', detail });
    wordDoc?.store.emit();
    mailbox?.addLog({ kind: 'dialog', detail });
  };

  const fakeOffice = {
    __harness: true,
    /** Word has no mailbox object; the harness records "Outlook opened a new message" in the document's activity log instead. */
    __harnessNewMessage: kind === 'word' ? (m: { subject?: string; to?: string[] }) => {
      wordDoc?.addLog({ kind: 'reply', detail: `Outlook draft: "${m.subject ?? ''}" to ${(m.to ?? []).join(', ') || '(no recipients)'}` });
      wordDoc?.store.emit();
    } : undefined,
    HostType: { Word: 'Word', Outlook: 'Outlook', Excel: 'Excel', PowerPoint: 'PowerPoint' },
    AsyncResultStatus: { Succeeded: 'succeeded', Failed: 'failed' },
    FileType: { Compressed: 'compressed', Text: 'text', Pdf: 'pdf' },
    CoercionType: { Text: 'text', Html: 'html' },
    EventType: { DialogMessageReceived: 'dialogMessageReceived', DialogEventReceived: 'dialogEventReceived', ItemChanged: 'olkItemSelectedChanged' },
    onReady(cb?: (i: { host: string | null; platform: string | null }) => void) {
      const info = { host, platform: host ? 'OfficeOnline' : null };
      cb?.(info);
      return Promise.resolve(info);
    },
    context: {
      host,
      requirements: {
        isSetSupported(name: string, version?: string): boolean {
          const v = Number(version ?? '1.1');
          if (name === 'WordApi') return kind === 'word' && v <= (legacy() ? 1.3 : 1.4);
          if (name === 'Mailbox') return kind === 'outlook' && v <= (legacy() ? 1.5 : 1.8);
          if (name === 'DialogApi' || name === 'File') return true;
          if (name === 'OpenBrowserWindowApi') return false;
          return false;
        },
      },
      document: kind === 'word' ? {
        get url() { return wordDoc?.fileName ?? 'Document.docx'; },
        getFileAsync(fileType: string, opts?: unknown, cb?: unknown) {
          const done = (typeof opts === 'function' ? opts : cb) as (r: unknown) => void;
          const sliceSize = (typeof opts === 'object' && opts && 'sliceSize' in opts ? Number((opts as { sliceSize: number }).sliceSize) : 0) || 65536;
          if (fileType !== 'compressed') { done(fail(5001, 'The harness only exports .docx')); return; }
          const bytes = buildDocx(wordDoc!.text());
          const count = Math.max(1, Math.ceil(bytes.length / sliceSize));
          wordDoc!.addLog({ kind: 'file', detail: `getFileAsync: ${bytes.length} bytes in ${count} slice(s)` });
          wordDoc!.store.emit();
          setTimeout(() => done(ok({
            size: bytes.length,
            sliceCount: count,
            getSliceAsync(i: number, scb: (r: unknown) => void) {
              setTimeout(() => scb(ok({ index: i, size: Math.min(sliceSize, bytes.length - i * sliceSize), data: Array.from(bytes.slice(i * sliceSize, (i + 1) * sliceSize)) })), 5);
            },
            closeAsync(ccb?: (r: unknown) => void) { ccb?.(ok(undefined)); },
          })), 20);
        },
      } : undefined,
      mailbox: kind === 'outlook' ? mailbox!.mailbox() : undefined,
      ui: {
        displayDialogAsync(url: string, opts?: unknown, cb?: unknown) {
          const done = (typeof opts === 'function' ? opts : cb) as (r: unknown) => void;
          const u = new URL(url, window.location.origin);
          if (u.origin !== window.location.origin) { done(fail(12004, 'The dialog URL must be on the add-in domain')); return; }
          u.searchParams.set('harness', '1');
          const popup = window.open(u.toString(), 'edura-addin-dialog', 'popup,width=480,height=640');
          if (!popup) { done(fail(12009, 'The browser blocked the sign-in window. Allow pop-ups or paste a pairing code instead.')); return; }
          log(`displayDialogAsync(${u.pathname})`);
          const handlers = new Map<string, (arg: unknown) => void>();
          const onMessage = (e: MessageEvent) => {
            if (e.origin !== window.location.origin || e.source !== popup) return;
            const data = e.data as { type?: string; message?: string } | null;
            if (data?.type !== HARNESS_DIALOG_MESSAGE) return;
            handlers.get('dialogMessageReceived')?.({ message: String(data.message ?? ''), origin: e.origin });
          };
          window.addEventListener('message', onMessage);
          const closedTimer = window.setInterval(() => {
            if (popup.closed) {
              window.clearInterval(closedTimer);
              window.removeEventListener('message', onMessage);
              handlers.get('dialogEventReceived')?.({ error: 12006 });
            }
          }, 500);
          const dialog = {
            addEventHandler(type: string, h: (arg: unknown) => void) { handlers.set(type, h); },
            close() {
              window.clearInterval(closedTimer);
              window.removeEventListener('message', onMessage);
              popup.close();
              log('dialog.close()');
            },
            messageChild() {},
          };
          done(ok(dialog));
        },
        messageParent(message: string) {
          if (!window.opener) throw new Error('messageParent: this window was not opened by the add-in');
          (window.opener as Window).postMessage({ type: HARNESS_DIALOG_MESSAGE, message }, window.location.origin);
        },
        openBrowserWindow(url: string) { window.open(url, '_blank', 'noopener,noreferrer'); },
      },
    },
  };

  (window as unknown as { Office: unknown }).Office = fakeOffice;
  if (kind === 'word') (window as unknown as { Word: unknown }).Word = createFakeWord(wordDoc!);
}
