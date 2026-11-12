'use client';
// Phase 7 — D6: every playbook in the workspace with owner / editor / viewer roles, filters and usage. Admins only.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { BookOpenCheck, Search, ShieldCheck } from 'lucide-react';
import type { PlaybookAdminDTO } from '@edura/shared';
import {
  EmptyState, ErrorState, Input, PageHeader, Select, SkeletonRows, StatusDot, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow,
} from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/hooks';

export default function PlaybooksAdminPage() {
  const t = useTranslations('playbookP7');
  const tr = useTranslations();
  const me = useMe();
  const isAdmin = me.data?.role === 'owner' || me.data?.role === 'admin';
  const [q, setQ] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [contractType, setContractType] = useState('');
  const [status, setStatus] = useState('');
  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (q.trim()) p.set('q', q.trim());
    if (ownerId) p.set('ownerId', ownerId);
    if (contractType) p.set('contractType', contractType);
    if (status) p.set('status', status);
    return p.toString();
  }, [q, ownerId, contractType, status]);
  const data = useQuery({
    queryKey: ['playbook-admin', query],
    queryFn: () => api.get<PlaybookAdminDTO>(`/playbook-admin${query ? `?${query}` : ''}`),
    enabled: isAdmin, placeholderData: (prev) => prev,
  });

  if (me.data && !isAdmin) return <EmptyState icon={<ShieldCheck />} title={t('admin.forbidden')} />;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: tr('contracts.title'), href: '/contracts' }, { label: t('common.playbooks'), href: '/contracts/playbooks' }, { label: t('admin.link') }]}
        title={t('admin.title')} subtitle={t('admin.subtitle')}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        <div className="mb-4 flex flex-wrap gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
            <Input aria-label={t('admin.search')} placeholder={t('admin.search')} value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
          </div>
          <Select aria-label={t('admin.owner')} value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className="w-48">
            <option value="">{t('admin.anyOwner')}</option>
            {(data.data?.owners ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
          <Select aria-label={t('admin.type')} value={contractType} onChange={(e) => setContractType(e.target.value)} className="w-40">
            <option value="">{t('admin.anyType')}</option>
            {(data.data?.contractTypes ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
          <Select aria-label={t('admin.status')} value={status} onChange={(e) => setStatus(e.target.value)} className="w-36">
            <option value="">{t('admin.anyStatus')}</option>
            <option value="published">{t('admin.published')}</option>
            <option value="draft">{t('admin.draft')}</option>
          </Select>
        </div>
        {data.isLoading ? <SkeletonRows rows={6} />
          : data.error ? <ErrorState description={data.error instanceof ApiError ? data.error.message : String(data.error)} onRetry={() => void data.refetch()} />
          : !data.data?.playbooks.length ? <EmptyState icon={<BookOpenCheck />} title={t('admin.empty')} />
          : (
            <TableContainer className="max-h-[70vh]">
              <Table className="min-w-[900px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('admin.colName')}</TableHead>
                    <TableHead>{t('admin.colOwner')}</TableHead>
                    <TableHead>{t('roles.editor')}</TableHead>
                    <TableHead>{t('roles.viewer')}</TableHead>
                    <TableHead numeric>{t('admin.colRules')}</TableHead>
                    <TableHead numeric>{t('admin.colContracts')}</TableHead>
                    <TableHead numeric>{t('admin.colUpdated')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.data.playbooks.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="max-w-[300px] py-2.5">
                        <Link href={`/contracts/playbooks/${p.id}`} className="block truncate font-medium text-fg hover:text-accent hover:underline" title={p.name}>{p.name}</Link>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-fg-subtle">
                          <span>{p.contractType}</span>
                          {p.template && <span>· {t('admin.template')}</span>}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-[220px] py-2.5">
                        <div className="truncate" title={p.ownerName}>{p.ownerName}</div>
                        <div className="truncate text-xs text-fg-subtle" title={p.ownerEmail}>{p.ownerEmail}</div>
                      </TableCell>
                      <TableCell truncate title={p.editors.map((e) => e.name).join(', ')} className="max-w-[200px] text-fg-muted">{p.editors.map((e) => e.name).join(', ') || '—'}</TableCell>
                      <TableCell truncate className="max-w-[200px] text-fg-muted" title={p.viewers.map((e) => e.name).join(', ')}>
                        {p.viewers.map((e) => e.name).join(', ') || (p.published ? t('admin.everyone') : <StatusDot tone="neutral" label={t('admin.draft')} />)}
                      </TableCell>
                      <TableCell numeric>{p.ruleCount}</TableCell>
                      <TableCell numeric>{p.contractCount}</TableCell>
                      <TableCell numeric className="whitespace-nowrap text-fg-muted">{new Date(p.updatedAt).toLocaleDateString()}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
      </div>
    </div>
  );
}
