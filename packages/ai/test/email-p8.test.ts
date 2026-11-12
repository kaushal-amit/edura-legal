// Phase 8 — M: SMTP transport against an in-process fake SMTP server, email status, kind mapping, attribution context.
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { EMAIL_TYPES, emailTypeForKind } from '@edura/shared';
import { channelsSmtpTransport, emailTransportStatus, smtpConfigFromEnv } from '../src/email-p8.js';
import { currentAttribution, withAttribution } from '../src/cost-attribution-p8.js';

interface Captured { from: string; to: string[]; data: string }

/** A tiny SMTP server: EHLO, MAIL FROM, RCPT TO, DATA, RSET, QUIT. No TLS, no auth. */
function fakeSmtp(opts: { rejectRcpt?: boolean } = {}): Promise<{ port: number; messages: Captured[]; close: () => Promise<void> }> {
  const messages: Captured[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => undefined);
    let cur: Captured = { from: '', to: [], data: '' };
    let inData = false;
    let buf = '';
    sock.write('220 fake.local ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          cur.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          messages.push(cur);
          cur = { from: '', to: [], data: '' };
          sock.write('250 2.0.0 queued\r\n');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) sock.write('250-fake.local\r\n250 8BITMIME\r\n');
        else if (cmd.startsWith('MAIL FROM')) { cur.from = /<([^>]*)>/.exec(line)?.[1] ?? ''; sock.write('250 ok\r\n'); }
        else if (cmd.startsWith('RCPT TO')) {
          if (opts.rejectRcpt) { sock.write('550 5.1.1 no such user\r\n'); continue; }
          cur.to.push(/<([^>]*)>/.exec(line)?.[1] ?? ''); sock.write('250 ok\r\n');
        } else if (cmd === 'DATA') { inData = true; sock.write('354 go ahead\r\n'); }
        else if (cmd === 'RSET') sock.write('250 ok\r\n');
        else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const port = (server.address() as net.AddressInfo).port;
    resolve({ port, messages, close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }) });
  }));
}

const SAVED = { ...process.env };
afterEach(() => { process.env = { ...SAVED }; });

describe('SMTP transport (nodemailer) against a fake server', () => {
  it('delivers a message with threading headers and a stable Message-ID', async () => {
    const smtp = await fakeSmtp();
    try {
      const t = channelsSmtpTransport({ url: `smtp://127.0.0.1:${smtp.port}` });
      expect(t.name).toBe('smtp');
      const r = await t.send({
        from: 'Edura <no-reply@edura.test>', to: 'lawyer@firm.test', replyTo: 'inbox@edura.test', subject: 'Task assigned: NDA review',
        text: 'Task assigned: NDA review\n\nOpen it: https://app.test/matters/1', messageId: '<edura.abc@edura.test>',
        inReplyTo: '<edura.prev@edura.test>', references: ['<edura.prev@edura.test>'],
      });
      expect(r.status).toBe('sent');
      expect(smtp.messages).toHaveLength(1);
      const m = smtp.messages[0]!;
      expect(m.from).toBe('no-reply@edura.test');
      expect(m.to).toEqual(['lawyer@firm.test']);
      expect(m.data).toMatch(/^Subject: Task assigned: NDA review/m);
      expect(m.data).toMatch(/^Message-ID: <edura\.abc@edura\.test>/im);
      expect(m.data).toMatch(/^In-Reply-To: <edura\.prev@edura\.test>/im);
      expect(m.data).toMatch(/^Reply-To: inbox@edura\.test/im);
      expect(m.data).toContain('Open it: https://app.test/matters/1');
    } finally { await smtp.close(); }
  });

  it('works from host/port settings and fails when the server rejects the recipient', async () => {
    const smtp = await fakeSmtp({ rejectRcpt: true });
    try {
      process.env.SMTP_HOST = '127.0.0.1';
      process.env.SMTP_PORT = String(smtp.port);
      const cfg = smtpConfigFromEnv();
      expect(cfg).toEqual({ host: '127.0.0.1', port: smtp.port, secure: false });
      await expect(channelsSmtpTransport(cfg!).send({
        from: 'a@edura.test', to: 'nobody@firm.test', replyTo: null, subject: 's', text: 't', messageId: '<x@edura.test>',
      })).rejects.toThrow();
      expect(smtp.messages).toHaveLength(0);
    } finally { await smtp.close(); }
  });
});

describe('email status (admin banner)', () => {
  it('flags the log transport, a misconfigured transport, and a working one', () => {
    delete process.env.EMAIL_TRANSPORT; delete process.env.SMTP_URL; delete process.env.SMTP_HOST; delete process.env.POSTMARK_SERVER_TOKEN;
    expect(emailTransportStatus()).toMatchObject({ transport: 'log', banner: true, misconfigured: false });
    process.env.EMAIL_TRANSPORT = 'smtp';
    expect(emailTransportStatus()).toMatchObject({ transport: 'log', banner: true, misconfigured: true });
    process.env.SMTP_URL = 'smtp://user:secret@mail.example.test:587';
    const ok = emailTransportStatus();
    expect(ok).toMatchObject({ transport: 'smtp', banner: false, misconfigured: false });
    expect(JSON.stringify(ok)).not.toContain('secret');
    process.env.EMAIL_TRANSPORT = 'postmark'; delete process.env.POSTMARK_SERVER_TOKEN;
    expect(emailTransportStatus()).toMatchObject({ transport: 'log', misconfigured: true });
    process.env.POSTMARK_SERVER_TOKEN = 'x';
    expect(emailTransportStatus()).toMatchObject({ transport: 'postmark', banner: false });
  });
});

describe('notification kind to email type', () => {
  it('maps the documented kinds and leaves the rest in-app only', () => {
    expect(emailTypeForKind('task.assigned')).toBe('task_assigned');
    expect(emailTypeForKind('grid.assigned')).toBe('task_assigned');
    expect(emailTypeForKind('task.review_requested')).toBe('review_requested');
    expect(emailTypeForKind('space.invite')).toBe('sharing');
    expect(emailTypeForKind('agent_builder.shared')).toBe('sharing');
    expect(emailTypeForKind('share.created')).toBe('sharing');
    expect(emailTypeForKind('intake.message')).toBe('intake_update');
    expect(emailTypeForKind('retention.upcoming')).toBe('retention_deadline');
    expect(emailTypeForKind('contract.obligation_due')).toBe('retention_deadline');
    expect(emailTypeForKind('grid.export_ready')).toBe('export_ready');
    expect(emailTypeForKind('schedule.run_done')).toBe('agent_finished');
    expect(emailTypeForKind('comment.mention')).toBeNull();
    expect(emailTypeForKind('security.limit')).toBeNull();
    for (const k of ['task.assigned', 'grid.export_ready', 'retention.upcoming']) expect(EMAIL_TYPES).toContain(emailTypeForKind(k));
  });
});

describe('cost attribution context', () => {
  it('is ambient inside withAttribution and empty outside; nesting overrides', async () => {
    expect(currentAttribution()).toEqual({});
    await withAttribution({ matterId: 'm1', clientMatterId: 'c1' }, async () => {
      await Promise.resolve();
      expect(currentAttribution()).toEqual({ matterId: 'm1', clientMatterId: 'c1' });
      await withAttribution({ matterId: 'm2' }, async () => { expect(currentAttribution().matterId).toBe('m2'); });
      expect(currentAttribution().matterId).toBe('m1');
    });
    await withAttribution({}, async () => { expect(currentAttribution()).toEqual({}); });
    expect(currentAttribution()).toEqual({});
  });
});
