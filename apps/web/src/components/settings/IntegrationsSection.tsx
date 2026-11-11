'use client';
// Phase 4 — Settings → Integrations (admin): email inboxes, Slack, DMS connections and syncs, the outbound log. Owned by agent X.
import { DmsCard } from '@/components/integrations/DmsCard';
import { EmailChannelCard } from '@/components/integrations/EmailChannelCard';
import { OutboundLog } from '@/components/integrations/OutboundLog';
import { SlackCard } from '@/components/integrations/SlackCard';
import { TeamsCard } from '@/components/integrations/TeamsCard';
import { SectionHeading } from './ProfileMemory';

export function IntegrationsSection() {
  return (
    <section>
      <SectionHeading
        title="Integrations"
        description="Bring requests in from email and Slack, send updates back out, and keep document-management folders in sync with Vault. Secrets and tokens are encrypted and never shown again."
      />
      <div className="flex flex-col gap-4">
        <EmailChannelCard />
        <SlackCard />
        <TeamsCard />
        <DmsCard />
        <OutboundLog />
      </div>
    </section>
  );
}
