'use client';
// Phase 7 — D6: every playbook in the workspace with owner / editor / viewer roles, filters and usage. Admins only.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ChevronLeft, ShieldCheck } from 'lucide-react';
import type { PlaybookAdminDTO } from '@edura/shared';
import { Badge, EmptyState, Input, PageHeader, Select, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/hooks';

export default function PlaybooksAdminPage() {
  const t = useTranslations('playbookP7');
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

  if (me.data && !isAdmin) return <EmptyState icon={<ShieldCheck className="h-8 w-8" />} title={t('admin.forbidden')} />;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader title={t('admin.title')} subtitle={t('admin.subtitle')} />
      <div className="min-h-0 flex-1 overflow-auto px-8 py-6">
        <Link href="/contracts/playbooks" className="mb-4 inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />{t('common.playbooks')}</Link>
        <div className="mb-4 flex flex-wrap gap-2">
          <Input aria-label={t('admin.search')} placeholder={t('admin.search')} value={q} onChange={(e) => setQ(e.target.value)} className="w-64" />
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
        {data.isLoading ? <Skeleton className="h-64 w-full" />
          : data.error ? <p role="alert" className="text-sm text-negative">{data.error instanceof ApiError ? data.error.message : String(data.error)}</p>
          : !data.data?.playbooks.length ? <EmptyState title={t('admin.empty')} />
          : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <thead className="bg-surface-2 text-left text-xs text-fg-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">{t('admin.colName')}</th>
                    <th className="px-3 py-2 font-medium">{t('admin.colOwner')}</th>
                    <th className="px-3 py-2 font-medium">{t('roles.editor')}</th>
                    <th className="px-3 py-2 font-medium">{t('roles.viewer')}</th>
                    <th className="px-3 py-2 font-medium">{t('admin.colRules')}</th>
                    <th className="px-3 py-2 font-medium">{t('admin.colContracts')}</th>
                    <th className="px-3 py-2 font-medium">{t('admin.colUpdated')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.data.playbooks.map((p) => (
                    <tr key={p.id} className="align-top">
                      <td className="px-3 py-2">
                        <Link href={`/contracts/playbooks/${p.id}`} className="font-medium hover:underline">{p.name}</Link>
                        <div className="mt-1 flex flex-wrap gap-1">
                          <Badge tone="accent">{p.contractType}</Badge>
                          {!p.published && <Badge>{t('admin.draft')}</Badge>}
                          {p.template && <Badge>{t('admin.template')}</Badge>}
                        </div>
                      </td>
                      <td className="px-3 py-2">{p.ownerName}<div className="text-xs text-fg-subtle">{p.ownerEmail}</div></td>
                      <td className="px-3 py-2 text-xs">{p.editors.map((e) => e.name).join(', ') || '—'}</td>
                      <td className="px-3 py-2 text-xs">{p.viewers.map((e) => e.name).join(', ') || (p.published ? t('admin.everyone') : '—')}</td>
                      <td className="px-3 py-2 tabular-nums">{p.ruleCount}</td>
                      <td className="px-3 py-2 tabular-nums">{p.contractCount}</td>
                      <td className="px-3 py-2 text-xs text-fg-muted">{new Date(p.updatedAt).toLocaleDateString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>
    </div>
  );
}
