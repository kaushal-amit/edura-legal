'use client';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Scale } from 'lucide-react';
import { toast } from 'sonner';
import type { CiteCheckDTO, CiteCheckSourceKind } from '@edura/shared';
import { Button, type ButtonProps } from '@/components/ui';
import { api } from '@/lib/api';

export interface CiteCheckButtonProps extends Omit<ButtonProps, 'onClick'> {
  sourceKind: CiteCheckSourceKind;
  /** File, message or research run id (not for 'text'). */
  sourceId?: string;
  /** For sourceKind 'text'. */
  text?: string;
  title?: string;
  label?: string;
  /** Called with the new check instead of navigating to its page. */
  onCreated?: (check: CiteCheckDTO) => void;
}

/** Start a cite check and open its page (for menu items: `onSelect={() => start({ sourceKind: 'file', sourceId })}`). */
export function useStartCiteCheck() {
  const t = useTranslations('citator.button');
  const router = useRouter();
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (a: { sourceKind: CiteCheckSourceKind; sourceId?: string; text?: string; title?: string }) => api.post<CiteCheckDTO>('/citator/checks', a),
    onSuccess: (c) => { void qc.invalidateQueries({ queryKey: ['cite-checks'] }); router.push(`/research/cite-checks/${c.id}`); },
    onError: (e) => toast.error(e instanceof Error ? e.message : t('startFailed')),
  });
  return { start: m.mutate, pending: m.isPending };
}

/**
 * "Cite check" action for Assist answers and drafts (sourceKind 'message'), Vault files ('file'), research
 * reports ('research') or any text. Starts a check and opens its page.
 */
export function CiteCheckButton({ sourceKind, sourceId, text, title, label, onCreated, variant = 'secondary', size = 'sm', ...rest }: CiteCheckButtonProps) {
  const t = useTranslations('citator.button');
  const router = useRouter();
  const qc = useQueryClient();
  const start = useMutation({
    mutationFn: () => api.post<CiteCheckDTO>('/citator/checks', { sourceKind, sourceId, text, title }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ['cite-checks'] });
      if (onCreated) onCreated(c);
      else router.push(`/research/cite-checks/${c.id}`);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : t('startFailed')),
  });
  return (
    <Button variant={variant} size={size} loading={start.isPending} onClick={() => start.mutate()} {...rest}>
      {!start.isPending && <Scale className="h-3.5 w-3.5" aria-hidden />}{label ?? t('citeCheck')}
    </Button>
  );
}
