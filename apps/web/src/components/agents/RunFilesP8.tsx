'use client';
/** Phase 8 — F: files a run created (file-output steps and Office edits), with download links. */
import { useTranslations } from 'next-intl';
import { FileDown } from 'lucide-react';
import type { AgentStepDTO, GeneratedFileDTO } from '@edura/shared';
import { Card } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/utils';

export function RunFilesP8({ steps }: { steps: AgentStepDTO[] }) {
  const t = useTranslations('workflowsP8.run');
  const files = steps.flatMap((s) => (s.kind === 'worker' ? ((s.output as { files?: GeneratedFileDTO[] } | null)?.files ?? []) : []));
  if (!files.length) return null;
  return (
    <section aria-label={t('files')}>
      <h2 className="mb-2 text-sm font-medium">{t('files')}</h2>
      <Card className="divide-y divide-border">
        {files.map((f) => (
          <a key={f.fileId} href={api.url(`/files/${f.fileId}/content`)} download={f.name} className="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-surface-2">
            <FileDown className="h-4 w-4 shrink-0 text-accent" />
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            <span className="shrink-0 text-xs text-fg-subtle">{f.projectId ? t('inProject') : t('inMyFiles')} · {formatBytes(f.sizeBytes)}</span>
          </a>
        ))}
      </Card>
    </section>
  );
}
