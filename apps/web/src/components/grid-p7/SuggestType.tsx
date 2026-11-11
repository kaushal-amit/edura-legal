'use client';
// Phase 7 — B1/B5: model-suggested answer type, and the hint shown for manual-input columns.
import { useMutation } from '@tanstack/react-query';
import { Keyboard, Wand2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { ColumnTypeSuggestionDTO, GridColumnInput } from '@edura/shared';
import { Button } from '@/components/ui';
import { api } from '@/lib/api';
import { errMsg } from '@/components/vault/shared';

export function SuggestTypeButton({ value, onChange }: { value: GridColumnInput; onChange: (c: GridColumnInput) => void }) {
  const t = useTranslations('gridP7');
  const suggest = useMutation({
    mutationFn: () => api.post<ColumnTypeSuggestionDTO>('/grids/suggest-type', { prompt: value.prompt.trim(), title: value.title.trim() || undefined }),
    onSuccess: (s) => {
      onChange({ ...value, type: s.type, ...(s.options ? { options: s.options } : {}) });
      toast.success(t('suggestType.applied', { type: t(`types.${s.type}`) }), { description: s.reason });
    },
    onError: (e) => toast.error(errMsg(e, t('suggestType.failed'))),
  });
  return (
    <div className="flex justify-end">
      <Button type="button" variant="ghost" size="sm" disabled={!value.prompt.trim()} loading={suggest.isPending} onClick={() => suggest.mutate()}>
        {!suggest.isPending && <Wand2 className="h-3.5 w-3.5" />}{t('suggestType.button')}
      </Button>
    </div>
  );
}

export function ManualColumnHint() {
  const t = useTranslations('gridP7');
  return (
    <p className="flex items-start gap-2 rounded-[var(--radius)] border border-border bg-surface-2 px-3 py-2 text-xs text-fg-muted">
      <Keyboard className="mt-0.5 h-3.5 w-3.5 shrink-0" />{t('manualHint')}
    </p>
  );
}
