'use client';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppWindow, BadgeCheck, BarChart3, Building2, Cable, FileType2, Code2, Globe, Palette, Sparkles, ToggleRight, HardDrive, Mail, Webhook, ShieldCheck, Brain, Inbox, KeyRound, Plug, ScrollText, ShieldBan, SlidersHorizontal, UserRound, Users } from 'lucide-react';
import { isAdminRole, useMe } from '@/lib/hooks';
import { useFeatureFlags } from '@/lib/features';
import { FEATURE_DEFINITIONS, type FeatureKey } from '@edura/shared';
import { cn } from '@/lib/utils';
import { useTranslations } from 'next-intl';
import { PageHeader, Skeleton } from '@/components/ui';
import { MemorySection, ProfileSection } from '@/components/settings/ProfileMemory';
import { MembersSection, WorkspaceSettingsSection } from '@/components/settings/AdminSections';
import { AuditSection, UsageSection } from '@/components/settings/AuditUsage';
// Phase 2 sections (one file per owning agent)
import { GroupsWallsSection } from '@/components/settings/GroupsWallsSection';
import { ConnectorsSection } from '@/components/settings/ConnectorsSection';
import { IdentitySection } from '@/components/settings/IdentitySection';
import { AddinsSection } from '@/components/settings/AddinsSection';
import { IntakeSettingsSection } from '@/components/settings/IntakeSettingsSection';
import { IntegrationsSection } from '@/components/settings/IntegrationsSection';
import { AgentApprovalsSection } from '@/components/settings/AgentApprovalsSection';
import { DmsCard } from '@/components/integrations/DmsCard';
import { SecuritySection } from '@/components/settings/SecuritySection';
import { MailboxesSection } from '@/components/settings/MailboxesSection';
import { ApiKeysSection } from '@/components/settings/ApiKeysSection';
import { WebhooksSection } from '@/components/settings/WebhooksSection';
import { LanguageSection } from '@/components/settings/LanguageSection';
import { ExperienceSection, FeaturesSection } from '@/components/settings/AdminP7Sections';
import { MemoryGroupsPanel } from '@/components/files-p7/MemoryGroupsPanel';
import { AssistSettingsSection } from '@/components/settings/AssistSettingsSection';
import { EmailPrefsSection } from '@/components/settings/EmailPrefsSection';
import { OrgContextSection } from '@/components/settings/OrgContextSection';
import { AccountSecuritySection } from '@/components/security-p8/AccountSecuritySection';
import { ExportSettingsPanel } from '@/components/office-p8/ExportSettingsPanel';

const TABS = [
  { id: 'profile', label: 'settings.tabs.profile', icon: UserRound, admin: false },
  { id: 'memory', label: 'settings.tabs.memory', icon: Brain, admin: false },
  { id: 'account-security', label: 'securityP8.tabs.account', icon: ShieldCheck, admin: false },
  { id: 'addins', label: 'settings.tabs.addins', icon: AppWindow, admin: false },
  { id: 'dms', label: 'settings.tabs.dms', icon: HardDrive, admin: false },
  { id: 'mailboxes', label: 'settings.tabs.mailboxes', icon: Mail, admin: false },
  { id: 'language', label: 'settings.tabs.language', icon: Globe, admin: false },
  { id: 'email', label: 'emailP8.title', icon: Mail, admin: false },
  { id: 'export', label: 'officeP8.settings.tab', icon: FileType2, admin: false },
  { id: 'members', label: 'settings.tabs.members', icon: Users, admin: true },
  { id: 'workspace', label: 'settings.tabs.workspace', icon: SlidersHorizontal, admin: true },
  { id: 'audit', label: 'settings.tabs.audit', icon: ScrollText, admin: true },
  { id: 'usage', label: 'settings.tabs.usage', icon: BarChart3, admin: true },
  { id: 'groups', label: 'settings.tabs.groups', icon: ShieldBan, admin: true },
  { id: 'connectors', label: 'settings.tabs.connectors', icon: Plug, admin: true },
  { id: 'identity', label: 'settings.tabs.identity', icon: KeyRound, admin: true },
  { id: 'intake', label: 'settings.tabs.intake', icon: Inbox, admin: true },
  { id: 'integrations', label: 'settings.tabs.integrations', icon: Cable, admin: true },
  { id: 'agent-approvals', label: 'settings.tabs.agent-approvals', icon: BadgeCheck, admin: true },
  { id: 'security', label: 'settings.tabs.security', icon: ShieldCheck, admin: true },
  // Members create their own keys (admins see all); viewers and guests cannot create keys.
  { id: 'api-keys', label: 'settings.tabs.api-keys', icon: Code2, admin: false, editor: true, feature: 'public_api' },
  { id: 'webhooks', label: 'settings.tabs.webhooks', icon: Webhook, admin: true, feature: 'public_api' },
  { id: 'features', label: 'adminP7.tabs.features', icon: ToggleRight, admin: true },
  { id: 'experience', label: 'adminP7.tabs.experience', icon: Palette, admin: true },
  { id: 'assist', label: 'assistP7.settings.tab', icon: Sparkles, admin: true },
  { id: 'org-context', label: 'orgContextP8.tab', icon: Building2, admin: true, feature: 'organisation_context' },
  { id: 'memory-policy', label: 'filesP7.tabs.memoryPolicy', icon: Brain, admin: true },
] as const;
type TabId = (typeof TABS)[number]['id'];

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="p-8"><Skeleton className="h-8 w-40" /></div>}>
      <Settings />
    </Suspense>
  );
}

function Settings() {
  const me = useMe();
  const features = useFeatureFlags();
  const router = useRouter();
  const params = useSearchParams();
  const tr = useTranslations();
  if (!me.data) return null;

  const admin = isAdminRole(me.data.role);
  const editor = me.data.role !== 'viewer' && me.data.role !== 'guest';
  const flags = features.data?.flags;
  const tabs = TABS.filter((t) => (!t.admin || admin) && (!('editor' in t) || editor)
    && (!('feature' in t) || (flags?.[t.feature as FeatureKey] ?? FEATURE_DEFINITIONS[t.feature as FeatureKey].defaultEnabled)));
  const requested = params.get('tab');
  const tab: TabId = tabs.find((t) => t.id === requested)?.id ?? 'profile';
  const personal = tabs.filter((t) => !t.admin);
  const workspace = tabs.filter((t) => t.admin);

  const link = (t: (typeof TABS)[number]) => {
    const active = t.id === tab;
    return (
      <button
        key={t.id}
        type="button"
        role="tab"
        aria-selected={active}
        onClick={() => router.replace(t.id === 'profile' ? '/settings' : `/settings?tab=${t.id}`, { scroll: false })}
        className={cn(
          'flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium transition-colors',
          active ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
        )}
      >
        <t.icon className="h-4 w-4" /> {tr(t.label)}
      </button>
    );
  };

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title={tr('settings.title')} subtitle={admin ? tr('settings.subtitleAdmin', { workspace: me.data.workspace.name }) : tr('settings.subtitle')} />
      <div className="flex flex-1 flex-col lg:flex-row">
        <div role="tablist" aria-label={tr('settings.sections')} aria-orientation="vertical" className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-4 py-2 lg:w-52 lg:flex-col lg:overflow-visible lg:border-b-0 lg:border-r lg:px-3 lg:py-5">
          <div className="hidden px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wide text-fg-subtle lg:block">{tr('settings.personal')}</div>
          {personal.map(link)}
          {workspace.length > 0 && <div className="hidden px-2.5 pb-1 pt-4 text-[11px] font-medium uppercase tracking-wide text-fg-subtle lg:block">{tr('settings.workspace')}</div>}
          {workspace.map(link)}
        </div>
        <div role="tabpanel" className="min-w-0 flex-1 px-4 py-6 sm:px-8">
          <div className={cn('mx-auto w-full', tab === 'audit' || tab === 'usage' || tab === 'members' || tab === 'groups' || tab === 'connectors' || tab === 'intake' || tab === 'integrations' || tab === 'agent-approvals' || tab === 'security' || tab === 'api-keys' || tab === 'webhooks' || tab === 'features' || tab === 'experience' ? 'max-w-[1040px]' : 'max-w-[820px]')}>
            {tab === 'profile' && <ProfileSection me={me.data} />}
            {tab === 'memory' && <MemorySection me={me.data} />}
            {tab === 'members' && <MembersSection me={me.data} />}
            {tab === 'workspace' && <WorkspaceSettingsSection />}
            {tab === 'audit' && <AuditSection />}
            {tab === 'usage' && <UsageSection />}
            {tab === 'groups' && <GroupsWallsSection />}
            {tab === 'connectors' && <ConnectorsSection />}
            {tab === 'identity' && <IdentitySection />}
            {tab === 'addins' && <AddinsSection />}
            {tab === 'dms' && <DmsCard />}
            {tab === 'mailboxes' && <MailboxesSection />}
            {tab === 'security' && <SecuritySection />}
            {tab === 'intake' && <IntakeSettingsSection />}
            {tab === 'integrations' && <IntegrationsSection />}
            {tab === 'agent-approvals' && <AgentApprovalsSection />}
            {tab === 'language' && <LanguageSection />}
            {tab === 'api-keys' && <ApiKeysSection />}
            {tab === 'webhooks' && <WebhooksSection />}
            {tab === 'features' && <FeaturesSection />}
            {tab === 'experience' && <ExperienceSection />}
            {tab === 'memory-policy' && <MemoryGroupsPanel />}
            {tab === 'assist' && <AssistSettingsSection />}
            {tab === 'email' && <EmailPrefsSection />}
            {tab === 'account-security' && <AccountSecuritySection />}
            {tab === 'export' && <ExportSettingsPanel />}
            {tab === 'org-context' && <OrgContextSection />}
          </div>
        </div>
      </div>
    </div>
  );
}
