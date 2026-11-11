// Fake Slack Web API (auth.test, chat.postMessage, users.info) and a signed Events API sender.
import { createHmac } from 'node:crypto';
import { bearer, sendJson, startFake, type FakeServer } from './http.js';

export interface FakeSlack extends FakeServer {
  /** Base URL to use as SLACK_API_BASE. */
  apiBase: string;
  posts: Array<{ channel: string; text: string; thread_ts?: string; ts: string }>;
  team: { id: string; name: string; botUserId: string };
}

export async function startFakeSlack(opts: { botToken: string; teamId: string; users?: Record<string, { name: string; email: string }> }): Promise<FakeSlack> {
  const posts: FakeSlack['posts'] = [];
  const team = { id: opts.teamId, name: 'Fake Slack Team', botUserId: 'UBOT0001' };
  let seq = 1000;
  const srv = await startFake((req, res) => {
    if (bearer(req) !== opts.botToken) return sendJson(res, 200, { ok: false, error: 'invalid_auth' });
    const body = req.headers['content-type']?.includes('json') ? req.json<Record<string, string>>() : Object.fromEntries(req.form());
    switch (req.url.pathname) {
      case '/api/auth.test':
        return sendJson(res, 200, { ok: true, team_id: team.id, team: team.name, user_id: team.botUserId, bot_id: 'B0001' });
      case '/api/chat.postMessage': {
        if (!body.channel || !body.text) return sendJson(res, 200, { ok: false, error: 'invalid_arguments' });
        const ts = `17000000${seq++}.000100`;
        posts.push({ channel: body.channel, text: body.text, thread_ts: body.thread_ts, ts });
        return sendJson(res, 200, { ok: true, channel: body.channel, ts });
      }
      case '/api/users.info': {
        const u = opts.users?.[body.user ?? req.url.searchParams.get('user') ?? ''];
        if (!u) return sendJson(res, 200, { ok: false, error: 'user_not_found' });
        return sendJson(res, 200, { ok: true, user: { id: body.user, name: u.name.toLowerCase(), real_name: u.name, profile: { real_name: u.name, email: u.email } } });
      }
      default:
        return sendJson(res, 404, { ok: false, error: 'unknown_method' });
    }
  });
  return { ...srv, apiBase: `${srv.url}/api`, posts, team };
}

/** Headers Slack would send for this raw body (v0 signature). */
export function slackHeaders(signingSecret: string, rawBody: string, timestamp = Math.floor(Date.now() / 1000)): Record<string, string> {
  const sig = `v0=${createHmac('sha256', signingSecret).update(`v0:${timestamp}:${rawBody}`).digest('hex')}`;
  return { 'X-Slack-Request-Timestamp': String(timestamp), 'X-Slack-Signature': sig, 'Content-Type': 'application/json' };
}

export function appMentionEvent(a: { teamId: string; eventId: string; text: string; user?: string; channel?: string; ts?: string; threadTs?: string }): string {
  return JSON.stringify({
    token: 'deprecated', team_id: a.teamId, api_app_id: 'A0001', type: 'event_callback', event_id: a.eventId, event_time: Math.floor(Date.now() / 1000),
    authorizations: [{ team_id: a.teamId, user_id: 'UBOT0001', is_bot: true }],
    event: { type: 'app_mention', user: a.user ?? 'UALICE', text: `<@UBOT0001> ${a.text}`, ts: a.ts ?? '1700000000.000001', channel: a.channel ?? 'C0LEGAL', ...(a.threadTs ? { thread_ts: a.threadTs } : {}) },
  });
}
