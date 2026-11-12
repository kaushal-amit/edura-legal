'use client';
// Phase 5 — Settings → Security (admin), owned by agent S: dashboard, keys, region, DLP, SIEM and usage limits.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { SecurityOverview } from '@/components/security/SecurityOverview';
import { KeysPanel } from '@/components/security/KeysPanel';
import { RegionPanel } from '@/components/security/RegionPanel';
import { DlpPanel } from '@/components/security/DlpPanel';
import { SiemPanel } from '@/components/security/SiemPanel';
import { LimitsPanel } from '@/components/security/LimitsPanel';

const TABS = [
  { id: 'overview', node: <SecurityOverview /> },
  { id: 'keys', node: <KeysPanel /> },
  { id: 'region', node: <RegionPanel /> },
  { id: 'dlp', node: <DlpPanel /> },
  { id: 'siem', node: <SiemPanel /> },
  { id: 'limits', node: <LimitsPanel /> },
] as const;

export function SecuritySection() {
  const ts = useTranslations('settingsL.securityTabs');
  const [tab, setTab] = useState<string>('overview');
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList className="mb-5 overflow-x-auto">
        {TABS.map((t) => <TabsTrigger key={t.id} value={t.id} className="focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">{ts(t.id)}</TabsTrigger>)}
      </TabsList>
      {TABS.map((t) => <TabsContent key={t.id} value={t.id} className="focus:outline-none">{tab === t.id ? t.node : null}</TabsContent>)}
    </Tabs>
  );
}
