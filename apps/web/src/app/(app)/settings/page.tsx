'use client';
import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Globe2, LifeBuoy } from 'lucide-react'; // Phase 11 — B3
import { PreviewBadge } from '@/components/p11/PreviewBadge'; // Phase 11 — B3
import { AppWindow, BadgeCheck, Bot, Server, BarChart3, Building2, Cable, FileType2, Code2, Globe, Palette, Search, Sparkles, ToggleRight, HardDrive, Mail, Webhook, ShieldCheck, Brain, Inbox, KeyRound, Plug, ScrollText, ShieldBan, SlidersHorizontal, UserRound, Users, CreditCard, Coins, Receipt, Landmark, UsersRound } from 'lucide-react';
import { isAdminRole, useMe } from '@/lib/hooks';
import { useFeatureFlags } from '@/lib/features';
import { FEATURE_DEFINITIONS, type FeatureKey } from '@edura/shared';
import { cn } from '@/lib/utils';
import { useTranslations } from 'next-intl';
import { Input, Select, Skeleton } from '@/components/ui';
import dynamic from 'next/dynamic';

// Each section is its own chunk: opening Settings loads the shell and only the active tab's code.
const SectionSkeleton = () => (
  <div className="flex flex-col gap-4" aria-busy="true">
    <Skeleton className="h-8 w-56" />
    <Skeleton className="h-4 w-80 max-w-full" />
    <Skeleton className="h-40 w-full" />
    <Skeleton className="h-28 w-full" />
  </div>
);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const lazy = (load: () => Promise<React.ComponentType<any>>) => dynamic(load, { loading: SectionSkeleton });
const ProfileSection = lazy(() => import('@/components/settings/ProfileMemory').then((m) => m.ProfileSection));
const MemorySection = lazy(() => import('@/components/settings/ProfileMemory').then((m) => m.MemorySection));
const MembersSection = lazy(() => import('@/components/settings/AdminSections').then((m) => m.MembersSection));
const WorkspaceSettingsSection = lazy(() => import('@/components/settings/AdminSections').then((m) => m.WorkspaceSettingsSection));
const AuditSection = lazy(() => import('@/components/settings/AuditUsage').then((m) => m.AuditSection));
const UsageSection = lazy(() => import('@/components/settings/AuditUsage').then((m) => m.UsageSection));
const GroupsWallsSection = lazy(() => import('@/components/settings/GroupsWallsSection').then((m) => m.GroupsWallsSection));
const ConnectorsSection = lazy(() => import('@/components/settings/ConnectorsSection').then((m) => m.ConnectorsSection));
const IdentitySection = lazy(() => import('@/components/settings/IdentitySection').then((m) => m.IdentitySection));
const AddinsSection = lazy(() => import('@/components/settings/AddinsSection').then((m) => m.AddinsSection));
const IntakeSettingsSection = lazy(() => import('@/components/settings/IntakeSettingsSection').then((m) => m.IntakeSettingsSection));
const IntegrationsSection = lazy(() => import('@/components/settings/IntegrationsSection').then((m) => m.IntegrationsSection));
const AgentApprovalsSection = lazy(() => import('@/components/settings/AgentApprovalsSection').then((m) => m.AgentApprovalsSection));
const DmsCard = lazy(() => import('@/components/integrations/DmsCard').then((m) => m.DmsCard));
const SecuritySection = lazy(() => import('@/components/settings/SecuritySection').then((m) => m.SecuritySection));
const MailboxesSection = lazy(() => import('@/components/settings/MailboxesSection').then((m) => m.MailboxesSection));
const ConnectedAssistantsSection = lazy(() => import('@/components/settings/ConnectedAssistantsSection').then((m) => m.ConnectedAssistantsSection)); // Phase 11 — B2
const McpServerSection = lazy(() => import('@/components/settings/McpServerSection').then((m) => m.McpServerSection)); // Phase 11 — B2
const ApiKeysSection = lazy(() => import('@/components/settings/ApiKeysSection').then((m) => m.ApiKeysSection));
const WebhooksSection = lazy(() => import('@/components/settings/WebhooksSection').then((m) => m.WebhooksSection));
const LanguageSection = lazy(() => import('@/components/settings/LanguageSection').then((m) => m.LanguageSection));
const ExperienceSection = lazy(() => import('@/components/settings/AdminP7Sections').then((m) => m.ExperienceSection));
const FeaturesSection = lazy(() => import('@/components/settings/AdminP7Sections').then((m) => m.FeaturesSection));
const MemoryGroupsPanel = lazy(() => import('@/components/files-p7/MemoryGroupsPanel').then((m) => m.MemoryGroupsPanel));
const AssistSettingsSection = lazy(() => import('@/components/settings/AssistSettingsSection').then((m) => m.AssistSettingsSection));
const EmailPrefsSection = lazy(() => import('@/components/settings/EmailPrefsSection').then((m) => m.EmailPrefsSection));
const OrgContextSection = lazy(() => import('@/components/settings/OrgContextSection').then((m) => m.OrgContextSection));
const AccountSecuritySection = lazy(() => import('@/components/security-p8/AccountSecuritySection').then((m) => m.AccountSecuritySection));
const ExportSettingsPanel = lazy(() => import('@/components/office-p8/ExportSettingsPanel').then((m) => m.ExportSettingsPanel));
// Phase 11 — B1: Plan & billing
const PlanSection = lazy(() => import('@/components/billing/PlanSection').then((m) => m.PlanSection));
const SeatsSection = lazy(() => import('@/components/billing/BillingSections').then((m) => m.SeatsSection));
const CreditsSection = lazy(() => import('@/components/billing/BillingSections').then((m) => m.CreditsSection));
const InvoicesSection = lazy(() => import('@/components/billing/BillingSections').then((m) => m.InvoicesSection));
const BillingDetailsSection = lazy(() => import('@/components/billing/BillingSections').then((m) => m.BillingDetailsSection));
const UpgradePrompt = lazy(() => import('@/components/billing/UpgradePrompt').then((m) => m.UpgradePrompt));
// Phase 11 — B3: AI services, Help & support, sensitive exports
const AiServicesSection = lazy(() => import('@/components/p11/AiServicesSection').then((m) => m.AiServicesSection));
const SupportSettingsSection = lazy(() => import('@/components/p11/SupportOverview').then((m) => m.SupportSettingsSection));
const ExportPolicyCard = lazy(() => import('@/components/p11/ExportPolicyCard').then((m) => m.ExportPolicyCard));
// Phase 11 — B5: default agent guardrails; the workspace's region and regional API base URL
const GuardrailsDefaults = lazy(() => import('@/components/guardrails-p11/GuardrailsEditor').then((m) => () => <m.GuardrailsPanel target={null} />));
const RegionCard = lazy(() => import('@/components/guardrails-p11/RegionCard').then((m) => m.RegionCard));

// Phase 9: a grouped rail (Account, Workspace, Security & compliance, Integrations & API, AI & data) with a filter box.
// Every tab and its gating (admin / editor / feature flag) is unchanged; only the grouping and layout are new.
type Group = 'account' | 'workspace' | 'billing' | 'security' | 'integrations' | 'ai';
const GROUPS: Group[] = ['account', 'workspace', 'billing', 'security', 'integrations', 'ai'];
const TABS = [
  { id: 'profile', label: 'settings.tabs.profile', icon: UserRound, admin: false, group: 'account' },
  { id: 'account-security', label: 'securityP8.tabs.account', icon: ShieldCheck, admin: false, group: 'account' },
  { id: 'language', label: 'settings.tabs.language', icon: Globe, admin: false, group: 'account' },
  { id: 'email', label: 'emailP8.title', icon: Mail, admin: false, group: 'account' },
  { id: 'export', label: 'officeP8.settings.tab', icon: FileType2, admin: false, group: 'account' },
  { id: 'support', label: 'p11.support.title', icon: LifeBuoy, admin: false, group: 'account' }, // Phase 11 — B3
  { id: 'members', label: 'settings.tabs.members', icon: Users, admin: true, group: 'workspace' },
  { id: 'workspace', label: 'settings.tabs.workspace', icon: SlidersHorizontal, admin: true, group: 'workspace' },
  { id: 'groups', label: 'settings.tabs.groups', icon: ShieldBan, admin: true, group: 'workspace' },
  { id: 'experience', label: 'adminP7.tabs.experience', icon: Palette, admin: true, group: 'workspace' },
  { id: 'features', label: 'adminP7.tabs.features', icon: ToggleRight, admin: true, group: 'workspace' },
  { id: 'intake', label: 'settings.tabs.intake', icon: Inbox, admin: true, group: 'workspace' },
  { id: 'usage', label: 'settings.tabs.usage', icon: BarChart3, admin: true, group: 'workspace' },
  { id: 'security', label: 'settings.tabs.security', icon: ShieldCheck, admin: true, group: 'security' },
  { id: 'identity', label: 'settings.tabs.identity', icon: KeyRound, admin: true, group: 'security' },
  { id: 'audit', label: 'settings.tabs.audit', icon: ScrollText, admin: true, group: 'security' },
  { id: 'agent-approvals', label: 'settings.tabs.agent-approvals', icon: BadgeCheck, admin: true, group: 'security' },
  { id: 'integrations', label: 'settings.tabs.integrations', icon: Cable, admin: true, group: 'integrations' },
  { id: 'connectors', label: 'settings.tabs.connectors', icon: Plug, admin: true, group: 'integrations' },
  { id: 'dms', label: 'settings.tabs.dms', icon: HardDrive, admin: false, group: 'integrations' },
  { id: 'mailboxes', label: 'settings.tabs.mailboxes', icon: Mail, admin: false, group: 'integrations' },
  { id: 'addins', label: 'settings.tabs.addins', icon: AppWindow, admin: false, group: 'integrations' },
  // Members create their own keys (admins see all); viewers and guests cannot create keys.
  { id: 'api-keys', label: 'settings.tabs.api-keys', icon: Code2, admin: false, editor: true, feature: 'public_api', group: 'integrations' },
  { id: 'webhooks', label: 'settings.tabs.webhooks', icon: Webhook, admin: true, feature: 'public_api', group: 'integrations' },
  // Phase 11 — B2: hosted MCP server (connected assistants for everyone; the MCP page shows the URL, admins also get the switch).
  { id: 'assistants', label: 'settings.tabs.assistants', icon: Bot, admin: false, group: 'integrations' },
  { id: 'mcp', label: 'settings.tabs.mcp', icon: Server, admin: false, group: 'integrations', preview: true }, // Phase 11 — B3: preview
  { id: 'memory', label: 'settings.tabs.memory', icon: Brain, admin: false, group: 'ai' },
  { id: 'assist', label: 'assistP7.settings.tab', icon: Sparkles, admin: true, group: 'ai' },
  { id: 'org-context', label: 'orgContextP8.tab', icon: Building2, admin: true, feature: 'organisation_context', group: 'ai' },
  { id: 'memory-policy', label: 'filesP7.tabs.memoryPolicy', icon: Brain, admin: true, group: 'ai' },
  { id: 'ai-services', label: 'p11.services.tab', icon: Globe2, admin: true, group: 'ai' }, // Phase 11 — B3
  { id: 'guardrails', label: 'guardrailsP11.settingsTab', icon: ShieldCheck, admin: true, group: 'ai' }, // Phase 11 — B5
  // Phase 11 — B1: Plan & billing (owners and admins)
  { id: 'plan', label: 'billingP11.tabs.plan', icon: CreditCard, admin: true, group: 'billing' },
  { id: 'seats', label: 'billingP11.tabs.seats', icon: UsersRound, admin: true, group: 'billing' },
  { id: 'credits', label: 'billingP11.tabs.credits', icon: Coins, admin: true, group: 'billing' },
  { id: 'invoices', label: 'billingP11.tabs.invoices', icon: Receipt, admin: true, group: 'billing' },
  { id: 'billing-details', label: 'billingP11.tabs.details', icon: Landmark, admin: true, group: 'billing' },
] as const;
type TabId = (typeof TABS)[number]['id'];
/** Table-heavy sections get a little more room than the 880px reading width. */
const WIDE: TabId[] = ['audit', 'usage', 'plan', 'credits', 'invoices'];

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="p-4 sm:p-8"><SectionSkeleton /></div>}>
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
  const [filter, setFilter] = useState('');
  if (!me.data) return <div className="p-4 sm:p-8"><SectionSkeleton /></div>;

  const admin = isAdminRole(me.data.role);
  const editor = me.data.role !== 'viewer' && me.data.role !== 'guest';
  const flags = features.data?.flags;
  // Phase 11 — B1: tabs of features the plan does not include stay visible and show an upgrade prompt.
  const locked = features.data?.locked ?? [];
  const tabs = TABS.filter((t) => (!t.admin || admin) && (!('editor' in t) || editor)
    && (!('feature' in t) || locked.includes(t.feature as FeatureKey) || (flags?.[t.feature as FeatureKey] ?? FEATURE_DEFINITIONS[t.feature as FeatureKey].defaultEnabled)));
  const requested = params.get('tab');
  const tab: TabId = tabs.find((t) => t.id === requested)?.id ?? 'profile';
  const current = tabs.find((t) => t.id === tab) ?? tabs[0]!;
  const lockedTab = 'feature' in current && locked.includes(current.feature as FeatureKey);
  const needle = filter.trim().toLowerCase();
  const shown = needle
    ? tabs.filter((t) => tr(t.label).toLowerCase().includes(needle) || tr(`settings.groups.${t.group}`).toLowerCase().includes(needle))
    : tabs;
  const go = (id: TabId) => router.replace(id === 'profile' ? '/settings' : `/settings?tab=${id}`, { scroll: false });
  const subtitle = admin ? tr('settings.subtitleAdmin', { workspace: me.data.workspace.name }) : tr('settings.subtitle');

  const link = (t: (typeof TABS)[number]) => {
    const active = t.id === tab;
    return (
      <button
        key={t.id}
        type="button"
        role="tab"
        aria-selected={active}
        onClick={() => go(t.id)}
        className={cn(
          'flex h-8 w-full shrink-0 items-center gap-2.5 whitespace-nowrap rounded-md px-2.5 text-left text-ui font-medium transition-colors',
          active ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
        )}
      >
        <t.icon className={cn('h-4 w-4 shrink-0', active ? 'text-fg' : 'text-fg-subtle')} />
        <span className="truncate">{tr(t.label)}</span>
        {'preview' in t && t.preview && <PreviewBadge compact className="ml-auto" />}
      </button>
    );
  };

  return (
    <div className="flex min-h-full flex-col lg:flex-row">
      {/* Rail (desktop) */}
      <aside className="hidden w-64 shrink-0 border-r border-border lg:sticky lg:top-0 lg:flex lg:max-h-[calc(100dvh-var(--topbar-h))] lg:flex-col lg:self-start">
        <div className="shrink-0 px-4 pb-3 pt-7">
          <h1 className="font-display text-2xl">{tr('settings.title')}</h1>
          <p className="mt-1 text-xs leading-relaxed text-fg-subtle">{subtitle}</p>
          <div className="relative mt-4">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
            <Input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={tr('settings.filter')} aria-label={tr('settings.filter')} className="pl-8" />
          </div>
        </div>
        <div role="tablist" aria-label={tr('settings.sections')} aria-orientation="vertical" className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
          {GROUPS.map((g) => {
            const items = shown.filter((t) => t.group === g);
            if (!items.length) return null;
            return (
              <div key={g} className="mt-4 first:mt-1">
                <div className="eyebrow px-2.5 pb-1">{tr(`settings.groups.${g}`)}</div>
                <div className="flex flex-col gap-px">{items.map(link)}</div>
              </div>
            );
          })}
          {shown.length === 0 && <p className="px-2.5 py-3 text-xs text-fg-subtle">{tr('settings.noMatches')}</p>}
        </div>
      </aside>

      {/* Section picker (phones and tablets) */}
      <div className="border-b border-border px-4 pb-4 pt-6 sm:px-8 lg:hidden">
        <h1 className="font-display text-2xl">{tr('settings.title')}</h1>
        <p className="mt-1 text-ui text-fg-muted">{subtitle}</p>
        <Select value={tab} onChange={(e) => go(e.target.value as TabId)} aria-label={tr('settings.sections')} className="mt-4 w-full max-w-sm">
          {GROUPS.map((g) => {
            const items = tabs.filter((t) => t.group === g);
            return items.length ? (
              <optgroup key={g} label={tr(`settings.groups.${g}`)}>
                {items.map((t) => <option key={t.id} value={t.id}>{tr(t.label)}</option>)}
              </optgroup>
            ) : null;
          })}
        </Select>
      </div>

      <div role="tabpanel" aria-label={tr(current.label)} className="min-w-0 flex-1 px-4 py-6 sm:px-8 lg:py-8">
        <div className={cn('mx-auto w-full', WIDE.includes(tab) ? 'max-w-[1040px]' : 'max-w-[880px]')}>
          <div className="eyebrow mb-1.5 hidden lg:block">{tr(`settings.groups.${current.group}`)}</div>
          {tab === 'profile' && <ProfileSection me={me.data} />}
          {tab === 'memory' && <MemorySection me={me.data} />}
          {tab === 'members' && <MembersSection me={me.data} />}
          {tab === 'workspace' && <WorkspaceSettingsSection />}
          {tab === 'workspace' && <div className="mt-10"><RegionCard /></div>}
          {tab === 'guardrails' && <GuardrailsDefaults />}
          {tab === 'audit' && <AuditSection />}
          {tab === 'audit' && <div className="mt-10"><ExportPolicyCard /></div>}
          {tab === 'ai-services' && <AiServicesSection />}
          {tab === 'support' && <SupportSettingsSection />}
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
          {lockedTab && <UpgradePrompt feature={(current as { feature: FeatureKey }).feature} />}
          {tab === 'api-keys' && !lockedTab && <ApiKeysSection />}
          {tab === 'api-keys' && !lockedTab && <div className="mt-10"><RegionCard /></div>}
          {tab === 'webhooks' && !lockedTab && <WebhooksSection />}
          {tab === 'assistants' && <ConnectedAssistantsSection />}
          {tab === 'mcp' && <McpServerSection />}
          {tab === 'features' && <FeaturesSection />}
          {tab === 'experience' && <ExperienceSection />}
          {tab === 'memory-policy' && <MemoryGroupsPanel />}
          {tab === 'assist' && <AssistSettingsSection />}
          {tab === 'email' && <EmailPrefsSection />}
          {tab === 'account-security' && <AccountSecuritySection />}
          {tab === 'export' && <ExportSettingsPanel />}
          {tab === 'org-context' && <OrgContextSection />}
          {tab === 'plan' && <PlanSection />}
          {tab === 'seats' && <SeatsSection />}
          {tab === 'credits' && <CreditsSection />}
          {tab === 'invoices' && <InvoicesSection />}
          {tab === 'billing-details' && <BillingDetailsSection />}
        </div>
      </div>
    </div>
  );
}
