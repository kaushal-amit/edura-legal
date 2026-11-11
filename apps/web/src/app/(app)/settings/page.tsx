'use client';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppWindow, BadgeCheck, BarChart3, Cable, HardDrive, Mail, ShieldCheck, Brain, Inbox, KeyRound, Plug, ScrollText, ShieldBan, SlidersHorizontal, UserRound, Users } from 'lucide-react';
import { isAdminRole, useMe } from '@/lib/hooks';
import { cn } from '@/lib/utils';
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

const TABS = [
  { id: 'profile', label: 'Profile', icon: UserRound, admin: false },
  { id: 'memory', label: 'Memory', icon: Brain, admin: false },
  { id: 'addins', label: 'Office add-ins', icon: AppWindow, admin: false },
  { id: 'dms', label: 'Document sync', icon: HardDrive, admin: false },
  { id: 'mailboxes', label: 'Mailboxes', icon: Mail, admin: false },
  { id: 'members', label: 'Members', icon: Users, admin: true },
  { id: 'workspace', label: 'Workspace', icon: SlidersHorizontal, admin: true },
  { id: 'audit', label: 'Audit log', icon: ScrollText, admin: true },
  { id: 'usage', label: 'Usage', icon: BarChart3, admin: true },
  { id: 'groups', label: 'Groups & walls', icon: ShieldBan, admin: true },
  { id: 'connectors', label: 'Connectors', icon: Plug, admin: true },
  { id: 'identity', label: 'SSO & SCIM', icon: KeyRound, admin: true },
  { id: 'intake', label: 'Intake', icon: Inbox, admin: true },
  { id: 'integrations', label: 'Integrations', icon: Cable, admin: true },
  { id: 'agent-approvals', label: 'Agent approvals', icon: BadgeCheck, admin: true },
  { id: 'security', label: 'Security', icon: ShieldCheck, admin: true },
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
  const router = useRouter();
  const params = useSearchParams();
  if (!me.data) return null;

  const admin = isAdminRole(me.data.role);
  const tabs = TABS.filter((t) => !t.admin || admin);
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
        <t.icon className="h-4 w-4" /> {t.label}
      </button>
    );
  };

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title="Settings" subtitle={admin ? `Your account and the ${me.data.workspace.name} workspace.` : 'Your account and preferences.'} />
      <div className="flex flex-1 flex-col lg:flex-row">
        <div role="tablist" aria-label="Settings sections" aria-orientation="vertical" className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-4 py-2 lg:w-52 lg:flex-col lg:overflow-visible lg:border-b-0 lg:border-r lg:px-3 lg:py-5">
          <div className="hidden px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wide text-fg-subtle lg:block">Personal</div>
          {personal.map(link)}
          {workspace.length > 0 && <div className="hidden px-2.5 pb-1 pt-4 text-[11px] font-medium uppercase tracking-wide text-fg-subtle lg:block">Workspace</div>}
          {workspace.map(link)}
        </div>
        <div role="tabpanel" className="min-w-0 flex-1 px-4 py-6 sm:px-8">
          <div className={cn('mx-auto w-full', tab === 'audit' || tab === 'usage' || tab === 'members' || tab === 'groups' || tab === 'connectors' || tab === 'intake' || tab === 'integrations' || tab === 'agent-approvals' || tab === 'security' ? 'max-w-[1040px]' : 'max-w-[820px]')}>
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
          </div>
        </div>
      </div>
    </div>
  );
}
