/**
 * Phase 8 — M: notification emails from the worker, end to end against Postgres and an in-process fake SMTP server.
 * Preferences (type off, daily digest), titles-and-links-only bodies, idempotence, retention warnings, SMTP delivery.
 * Skipped when Postgres is unreachable. Scoped to the workspace this test creates.
 */
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { channelsSmtpTransport, deliverChannelsMessage } from '@edura/ai';
import { DEFAULT_WORKSPACE_SETTINGS } from '@edura/shared';
import { sendNotificationEmails, warnRetentionDeadlines } from '../src/handlers/email-p8.js';

db.loadEnv();
async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from email_preferences limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[email-p8.test] Postgres (or the phase8-m tables) not reachable: skipping');

interface Captured { from: string; to: string[]; data: string }
function fakeSmtp(): Promise<{ port: number; messages: Captured[]; close: () => Promise<void> }> {
  const messages: Captured[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => undefined);
    let cur: Captured = { from: '', to: [], data: '' };
    let inData = false;
    let buf = '';
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          cur.data = buf.slice(0, end); buf = buf.slice(end + 5); inData = false;
          messages.push(cur); cur = { from: '', to: [], data: '' };
          sock.write('250 queued\r\n');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) sock.write('250-fake\r\n250 8BITMIME\r\n');
        else if (cmd.startsWith('MAIL FROM')) { cur.from = /<([^>]*)>/.exec(line)?.[1] ?? ''; sock.write('250 ok\r\n'); }
        else if (cmd.startsWith('RCPT TO')) { cur.to.push(/<([^>]*)>/.exec(line)?.[1] ?? ''); sock.write('250 ok\r\n'); }
        else if (cmd === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({ port: (server.address() as net.AddressInfo).port, messages, close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }) });
  }));
}

describe.skipIf(!hasDb)('notification emails (worker)', () => {
  const d = new Proxy({} as ReturnType<typeof db.getDb>, { get: (_t, k) => { const real = db.getDb(); const v = Reflect.get(real, k); return typeof v === 'function' ? v.bind(real) : v; } });
  const tag = randomUUID().slice(0, 8);
  const SECRET = 'PRIVILEGED-CONTRACT-TEXT-9f3a';
  let workspaceId: string;
  const uid: Record<'alice' | 'bob' | 'carol', string> = { alice: '', bob: '', carol: '' };
  const nid: Record<string, string> = {};

  beforeAll(async () => {
    const [w] = await d.insert(db.workspaces).values({ name: `Email ${tag}`, settings: { ...DEFAULT_WORKSPACE_SETTINGS, retentionDays: 30 }, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    for (const who of ['alice', 'bob', 'carol'] as const) {
      const [u] = await d.insert(db.users).values({ email: `${who}-${tag}@email-p8.edura.test`, name: who }).returning();
      uid[who] = u!.id;
      await d.insert(db.memberships).values({ workspaceId, userId: u!.id, role: 'member' });
    }
    // bob turned task assignment emails off; carol wants a daily digest.
    await d.insert(db.emailPreferences).values({ workspaceId, userId: uid.bob, types: { task_assigned: false } });
    await d.insert(db.emailPreferences).values({ workspaceId, userId: uid.carol, digest: true });
    const n = async (key: string, userId: string, kind: string, title: string, link: string | null) => {
      const [r] = await d.insert(db.notifications).values({ workspaceId, userId, kind, title, body: SECRET, link }).returning();
      nid[key] = r!.id;
    };
    await n('aliceTask', uid.alice, 'task.assigned', 'Assigned to you: Review the NDA', '/matters/abc?task=def');
    await n('aliceExport', uid.alice, 'grid.export_ready', 'Your export of "Leases" is ready', '/grids/xyz');
    await n('aliceMention', uid.alice, 'comment.mention', 'Someone mentioned you', '/t/1');
    await n('bobTask', uid.bob, 'task.assigned', 'Assigned to you: Draft the DPA', '/matters/abc?task=ghi');
    await n('bobShare', uid.bob, 'space.invite', 'You were added to Deal Room', '/spaces/1');
    await n('carol1', uid.carol, 'task.assigned', 'Assigned to you: Check clause 4', '/matters/abc?task=jkl');
    await n('carol2', uid.carol, 'schedule.run_done', 'Scheduled agent "Weekly digest" finished', '/agents/schedules');
  });

  afterAll(async () => {
    if (workspaceId) {
      await d.delete(db.outboundMessages).where(db.eq(db.outboundMessages.workspaceId, workspaceId));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${tag}@email-p8.edura.test`));
    await db.closeDb();
  });

  const rowsFor = async (userId: string) => (await d.select().from(db.outboundMessages).where(db.eq(db.outboundMessages.workspaceId, workspaceId)))
    .filter((r) => (r.metadata as { userId?: string }).userId === userId);

  it('emails per type, honours opt-outs and the daily digest, and never includes bodies', async () => {
    const queued = await sendNotificationEmails(new Date(), { workspaceId, enqueue: false });
    expect(queued).toBe(4); // alice: task + export; bob: the share only; carol: one digest

    const alice = await rowsFor(uid.alice);
    expect(alice.map((r) => (r.metadata as { emailType: string }).emailType).sort()).toEqual(['export_ready', 'task_assigned']);
    const bob = await rowsFor(uid.bob);
    expect(bob.map((r) => (r.metadata as { emailType: string }).emailType)).toEqual(['sharing']); // task_assigned is off

    const carol = await rowsFor(uid.carol);
    expect(carol).toHaveLength(1);
    expect((carol[0]!.metadata as { kind: string; notificationIds: string[] }).kind).toBe('digest');
    expect((carol[0]!.metadata as { notificationIds: string[] }).notificationIds.sort()).toEqual([nid.carol1, nid.carol2].sort());
    expect(carol[0]!.body).toContain('Check clause 4');
    expect(carol[0]!.body).toContain('Weekly digest');

    const all = await d.select().from(db.outboundMessages).where(db.eq(db.outboundMessages.workspaceId, workspaceId));
    for (const r of all) {
      expect(r.status).toBe('queued');
      expect(r.body).not.toContain(SECRET);
      expect(r.subject).not.toContain(SECRET);
    }
    const task = alice.find((r) => (r.metadata as { emailType: string }).emailType === 'task_assigned')!;
    expect(task.subject).toBe('Assigned to you: Review the NDA');
    expect(task.body).toMatch(/Open it: https?:\/\/[^\s]+\/matters\/abc\?task=def/);
    expect(task.to).toBe(`alice-${tag}@email-p8.edura.test`);
  });

  it('is idempotent and does not send a second digest within a day', async () => {
    expect(await sendNotificationEmails(new Date(), { workspaceId, enqueue: false })).toBe(0);
    const [pref] = await d.select().from(db.emailPreferences).where(db.and(db.eq(db.emailPreferences.workspaceId, workspaceId), db.eq(db.emailPreferences.userId, uid.carol)));
    expect(pref!.lastDigestAt).not.toBeNull();
    // A new notification for carol is held until the next digest window.
    await d.insert(db.notifications).values({ workspaceId, userId: uid.carol, kind: 'grid.export_ready', title: 'Another export', link: '/grids/z' });
    expect(await sendNotificationEmails(new Date(), { workspaceId, enqueue: false })).toBe(0);
    expect(await sendNotificationEmails(new Date(Date.now() + 23.5 * 3600_000), { workspaceId, enqueue: false })).toBe(1);
  });

  it('delivers the queued mail over SMTP to the fake server', async () => {
    const smtp = await fakeSmtp();
    try {
      const transport = channelsSmtpTransport({ url: `smtp://127.0.0.1:${smtp.port}` });
      const rows = await d.select().from(db.outboundMessages).where(db.and(db.eq(db.outboundMessages.workspaceId, workspaceId), db.eq(db.outboundMessages.status, 'queued')));
      expect(rows.length).toBeGreaterThanOrEqual(4);
      for (const r of rows) expect(await deliverChannelsMessage(r.id, transport)).toBe('sent');
      expect(smtp.messages).toHaveLength(rows.length);
      const toAlice = smtp.messages.filter((m) => m.to.includes(`alice-${tag}@email-p8.edura.test`));
      expect(toAlice).toHaveLength(2);
      expect(toAlice.some((m) => /Subject: Assigned to you: Review the NDA/.test(m.data))).toBe(true);
      for (const m of smtp.messages) expect(m.data).not.toContain(SECRET);
      const sent = await d.select().from(db.outboundMessages).where(db.and(db.eq(db.outboundMessages.workspaceId, workspaceId), db.eq(db.outboundMessages.status, 'sent')));
      expect(sent.length).toBe(rows.length);
    } finally { await smtp.close(); }
  });

  it('warns thread owners before retention removes their conversations, once', async () => {
    await d.insert(db.threads).values({ workspaceId, ownerId: uid.alice, title: 'Old chat', updatedAt: new Date(Date.now() - 25 * 86_400_000) });
    await d.insert(db.threads).values({ workspaceId, ownerId: uid.bob, title: 'Fresh chat', updatedAt: new Date() });
    expect(await warnRetentionDeadlines(new Date(), { workspaceId })).toBe(1);
    expect(await warnRetentionDeadlines(new Date(), { workspaceId })).toBe(0);
    const n = await d.select().from(db.notifications).where(db.and(db.eq(db.notifications.workspaceId, workspaceId), db.eq(db.notifications.kind, 'retention.upcoming')));
    expect(n).toHaveLength(1);
    expect(n[0]!.userId).toBe(uid.alice);
    // ...and that notification becomes a retention_deadline email.
    expect(await sendNotificationEmails(new Date(), { workspaceId, enqueue: false })).toBe(1);
  });
});
