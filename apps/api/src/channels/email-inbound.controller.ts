// Phase 4 — Channels: the inbound email webhook (Postmark-style JSON). Public: the inbox token in the path selects
// the inbox and the per-inbox secret (basic-auth password or X-Edura-Inbound-Secret header) authenticates the call.
import {
  BadRequestException, Controller, ForbiddenException, HttpCode, Param, Post, Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { channelInboxes, eq, getDb } from '@edura/db';
import { ai } from '../common/lazy.js';
import { clientIp, Public } from '../common/types.js';
import { rateLimit } from '../intake/intake.service.js';
import { EmailInboundService, type InboundOutcome } from './email-inbound.service.js';

const TOKEN_RE = /^[a-f0-9]{32}$/;
const INBOUND_LIMIT_PER_MINUTE = Number(process.env.CHANNEL_INBOUND_LIMIT ?? 120);
/** Postmark stops retrying on 403, so every authentication failure answers 403 with the same message. */
const DENIED = 'Not accepted';

@Controller('channels/email')
export class EmailInboundController {
  constructor(private readonly inbound: EmailInboundService) {}

  @Post(':token')
  @Public()
  @HttpCode(200)
  async receive(@Req() req: Request, @Param('token') token: string): Promise<{ ok: true } & Partial<InboundOutcome>> {
    const ip = clientIp(req);
    await rateLimit('email-inbound', ip, INBOUND_LIMIT_PER_MINUTE, 60);
    if (!TOKEN_RE.test(token)) throw new ForbiddenException(DENIED);
    const [inbox] = await getDb().select().from(channelInboxes).where(eq(channelInboxes.token, token)).limit(1);
    const secret = ai().channelsInboundSecret(req.headers as Record<string, string>);
    // Compare even when the inbox is unknown, so timing does not reveal which tokens exist.
    const valid = ai().channelsSafeEqual(ai().channelsSha256(secret ?? ''), inbox?.secretHash ?? '0'.repeat(64));
    if (!inbox || !secret || !valid || !inbox.enabled) throw new ForbiddenException(DENIED);

    const parsed = ai().ChannelsPostmarkInboundSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequestException('The body is not a supported inbound email payload');
    const email = ai().normalizeChannelsInboundEmail(parsed.data);
    const outcome = await this.inbound.handle(inbox, email, parsed.data.Headers, ip);
    const { status } = outcome;
    // Only the outcome kind and reference go back to the provider.
    return { ok: true, status, ...('reference' in outcome ? { reference: outcome.reference } : {}) } as { ok: true } & Partial<InboundOutcome>;
  }
}
