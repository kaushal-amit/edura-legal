'use client';
// Phase 7 — B2/B4: a column's context — answers of other columns (conditional column) and a reference file.
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { FileDTO, GridColumnDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { Check, Field, Select } from '@/components/vault/shared';

export interface ColumnContextValue { dependsOn: string[]; referenceFileId: string | null }

export function ColumnContextFields({ projectId, columns, selfId, value, onChange }: {
  /** Phase 8 — G: null for a standalone table (no reference files: they come from the project). */
  projectId: string | null; columns: GridColumnDTO[]; selfId: string | null; value: ColumnContextValue; onChange: (v: ColumnContextValue) => void;
}) {
  const t = useTranslations('gridP7');
  const filesQ = useQuery({ queryKey: ['project-files', projectId], queryFn: () => api.get<FileDTO[]>(`/projects/${projectId}/files`), enabled: !!projectId });
  const others = columns.filter((c) => c.id !== selfId);
  const ready = (filesQ.data ?? []).filter((f) => f.status === 'ready');
  return (
    <div className="space-y-3 rounded-[var(--radius)] border border-border bg-surface-2 p-3">
      <div className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('context.title')}</div>
      {others.length > 0 && (
        <Field label={t('context.dependsOn')} hint={t('context.dependsOnHint')}>
          <div className="flex max-h-32 flex-wrap gap-x-4 gap-y-1.5 overflow-auto">
            {others.map((c) => {
              const on = value.dependsOn.includes(c.id);
              return (
                <label key={c.id} className="flex items-center gap-1.5 text-sm">
                  <Check checked={on} onChange={() => onChange({ ...value, dependsOn: on ? value.dependsOn.filter((d) => d !== c.id) : [...value.dependsOn, c.id] })} />
                  {c.title}
                </label>
              );
            })}
          </div>
        </Field>
      )}
      {projectId && <Field label={t('context.reference')} hint={t('context.referenceHint')}>
        <Select value={value.referenceFileId ?? ''} onChange={(e) => onChange({ ...value, referenceFileId: e.target.value || null })}>
          <option value="">{t('context.noReference')}</option>
          {ready.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </Select>
      </Field>}
    </div>
  );
}
