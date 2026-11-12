'use client';
// Phase 8 — G (G16): Improve-prompt for a review-table column question.
import { useMutation } from '@tanstack/react-query';
import { WandSparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { GridColumnInput, ImprovedGridQuestionDTO } from '@edura/shared';
import { Button } from '@/components/ui';
import { api } from '@/lib/api';
import { errMsg } from '@/components/vault/shared';

export function ImproveQuestionButton({ value, onChange }: { value: GridColumnInput; onChange: (c: GridColumnInput) => void }) {
  const t = useTranslations('gridP8.improve');
  const improve = useMutation({
    mutationFn: () => api.post<ImprovedGridQuestionDTO>('/grids/improve-question', { prompt: value.prompt.trim(), title: value.title.trim() || undefined, type: value.type }),
    onSuccess: (r) => {
      if (!r.changed) { toast.message(t('unchanged')); return; }
      const before = value;
      onChange({ ...value, prompt: r.prompt });
      toast.success(t('done'), { action: { label: t('undo'), onClick: () => onChange(before) } });
    },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  return (
    <Button type="button" variant="ghost" size="sm" disabled={!value.prompt.trim()} loading={improve.isPending} onClick={() => improve.mutate()}>
      {!improve.isPending && <WandSparkles className="h-3.5 w-3.5" />}{t('button')}
    </Button>
  );
}
