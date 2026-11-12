'use client';
// Phase 4 — Settings → Integrations (admin): email inboxes, Slack, DMS connections and syncs, the outbound log. Owned by agent X.
import { useTranslations } from 'next-intl';
import { DmsCard } from '@/components/integrations/DmsCard';
import { EmailChannelCard } from '@/components/integrations/EmailChannelCard';
import { OutboundLog } from '@/components/integrations/OutboundLog';
import { SlackCard } from '@/components/integrations/SlackCard';
import { TeamsCard } from '@/components/integrations/TeamsCard';
import { SectionHeading } from './ProfileMemory';

export function IntegrationsSection() {
  const t = useTranslations('settingsL.integrations');
  return (
    <section>
      <SectionHeading
        title={t('title')}
        description={t('description')}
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
