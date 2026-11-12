'use client';
// Phase 8 — I (Q12): a redline is made of Word tracked changes, so a PDF contract cannot be redlined in place. This
// explains why and offers "convert to Word and redline" (a text-based .docx made from the extracted text).
import { FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button, Dialog, DialogContent } from '@/components/ui';

export function ConvertToWordDialog({ open, onOpenChange, format, busy, onConvert }: {
  open: boolean; onOpenChange: (v: boolean) => void; format: string; busy?: boolean; onConvert: () => void;
}) {
  const t = useTranslations('ingestP8.redline');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description', { format: format.toUpperCase() })}>
        <div className="space-y-3 text-sm">
          <p>{t('why')}</p>
          <ul className="list-disc space-y-1 pl-5 text-fg-muted">
            <li>{t('convertNote')}</li>
            <li>{t('originalNote')}</li>
          </ul>
        </div>
        <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
          <Button type="button" onClick={onConvert} loading={busy}>{!busy && <FileText className="h-4 w-4" />}{t('convert')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
