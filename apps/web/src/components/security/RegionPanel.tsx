'use client';
// Phase 5 — data residency: where this workspace's files and model calls go.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Globe2 } from 'lucide-react';
import type { SecurityRegion, SecurityRegionDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, EmptyState, Field, Select, Skeleton } from '@/components/ui';
import { SectionHeading } from '@/components/settings/ProfileMemory';

const NAMES: Record<SecurityRegion, string> = { us: 'United States', eu: 'European Union', uk: 'United Kingdom', au: 'Australia' };

export function RegionPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'region'], queryFn: () => api.get<SecurityRegionDTO>('/security/region') });
  const [choice, setChoice] = useState<SecurityRegion | ''>('');
  const save = useMutation({
    mutationFn: (region: SecurityRegion) => api.put<SecurityRegionDTO>('/security/region', { region }),
    onSuccess: (d) => { qc.setQueryData(['security', 'region'], d); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); setChoice(''); toast.success(`Region set to ${NAMES[d.region]}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading) return <Skeleton className="h-48 rounded-lg" />;
  if (q.isError || !q.data) return <EmptyState title="Region could not be loaded" description={errorMessage(q.error)} action={<Button variant="outline" onClick={() => q.refetch()}>Retry</Button>} />;
  const d = q.data;
  const target = (choice || d.region) as SecurityRegion;
  const preview = d.options.find((o) => o.region === target) ?? d.current;

  return (
    <section>
      <SectionHeading title="Data region" description="The region selects where file blobs are stored and which model endpoint is used. It can only change while the workspace holds no files." actions={<Badge tone="accent"><Globe2 className="h-3 w-3" /> {d.region.toUpperCase()}</Badge>} />
      <Card className="p-4">
        <dl className="grid gap-3 text-[13px] sm:grid-cols-2">
          <div><dt className="text-xs text-fg-subtle">Files are stored in</dt><dd className="mt-0.5 break-all font-mono text-xs">{d.current.storageLocation}</dd>
            {!d.current.storageRegional && <dd className="mt-1 text-xs text-caution">No {d.region.toUpperCase()}-specific location is configured; the default location is used.</dd>}</div>
          <div><dt className="text-xs text-fg-subtle">Model calls go to</dt><dd className="mt-0.5 break-all font-mono text-xs">{d.current.modelEndpoint}</dd>
            {!d.current.modelRegional && <dd className="mt-1 text-xs text-caution">No {d.region.toUpperCase()}-specific model endpoint is configured; the default is used.</dd>}</div>
        </dl>
        <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-4">
          <Field label="Region" htmlFor="region" hint={d.canChange ? undefined : `Locked: the workspace has ${d.fileCount} file${d.fileCount === 1 ? '' : 's'}.`} className="min-w-[220px]">
            <Select id="region" value={target} disabled={!d.canChange} onChange={(e) => setChoice(e.target.value as SecurityRegion)}>
              {d.options.map((o) => <option key={o.region} value={o.region}>{NAMES[o.region]} ({o.region.toUpperCase()}){o.storageRegional ? '' : ' — default storage'}</option>)}
            </Select>
          </Field>
          <Button onClick={() => save.mutate(target)} disabled={!d.canChange || target === d.region} loading={save.isPending}>Save region</Button>
        </div>
        {target !== d.region && (
          <p className="mt-3 text-xs text-fg-muted">{NAMES[target]}: files in <span className="font-mono">{preview.storageLocation}</span>; model <span className="font-mono">{preview.modelEndpoint}</span>.</p>
        )}
      </Card>
    </section>
  );
}
