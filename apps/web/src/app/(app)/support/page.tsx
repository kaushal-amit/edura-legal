'use client';
// Phase 11 — B3: Help & support — the caller's support requests (admins: the whole workspace), a new-request form,
// the support tier with target times, and links to the help guide and the status page.
import { Suspense, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { ArrowUpRight, BookOpen, Headset, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button, PageHeader, PageSkeleton, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger, buttonVariants } from '@/components/ui';
import { SupportList } from '@/components/p11/SupportRequests';
import { useSupportOverview } from '@/components/p11/SupportOverview';
import { isAdminRole, useMe } from '@/lib/hooks';

const NewSupportRequestDialog = dynamic(() => import('@/components/p11/SupportRequests').then((m) => m.NewSupportRequestDialog));
const TargetsTable = dynamic(() => import('@/components/p11/SupportOverview').then((m) => m.TargetsTable), { loading: () => <Skeleton className="h-56 rounded-lg" /> });

export default function SupportPage() {
  return <Suspense fallback={<PageSkeleton variant="list" />}><Support /></Suspense>;
}

function Support() {
  const t = useTranslations('p11.support');
  const me = useMe();
  const params = useSearchParams();
  const overview = useSupportOverview();
  const admin = isAdminRole(me.data?.role);
  const [open, setOpen] = useState(params.get('new') === '1');
  const [tab, setTab] = useState<'mine' | 'workspace'>('mine');
  if (me.isLoading) return <PageSkeleton variant="list" />;
  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{t('newRequest')}</Button>}
        overflow={[
          { id: 'help', label: t('helpGuide'), icon: <BookOpen className="h-4 w-4" />, href: '/help' },
          { id: 'status', label: t('uptime.statusPage'), icon: <ArrowUpRight className="h-4 w-4" />, href: '/status' },
          ...(overview.data?.operator ? [{ id: 'operator', label: t('operator.link'), icon: <Headset className="h-4 w-4" />, href: '/support/operator' }] : []),
        ]}
      />
      <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-8 px-4 py-6 sm:px-8">
        {admin ? (
          <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
            <TabsList className="mb-4">
              <TabsTrigger value="mine">{t('tabMine')}</TabsTrigger>
              <TabsTrigger value="workspace">{t('tabWorkspace')}</TabsTrigger>
            </TabsList>
            <TabsContent value="mine" className="focus:outline-none">{tab === 'mine' && <SupportList scope="mine" />}</TabsContent>
            <TabsContent value="workspace" className="focus:outline-none">{tab === 'workspace' && <SupportList scope="workspace" />}</TabsContent>
          </Tabs>
        ) : <SupportList scope="mine" />}

        <section aria-labelledby="support-tier" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 id="support-tier" className="font-display text-lg">{t('tier.title')}</h2>
              {overview.data && <p className="mt-0.5 text-ui text-fg-muted">{t('tier.description', { plan: overview.data.planName || '—', tier: t(`tier.names.${overview.data.tier}`) })}</p>}
            </div>
            <Link href="/settings?tab=support" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>{t('settingsLink')}</Link>
          </div>
          {overview.data ? <TargetsTable overview={overview.data} /> : <Skeleton className="h-56 rounded-lg" />}
        </section>
      </div>
      {open && <NewSupportRequestDialog open={open} onOpenChange={setOpen} defaults={{ objectLink: params.get('link') ?? undefined }} />}
    </div>
  );
}
