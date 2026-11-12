'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { ConnectorDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Checkbox, Dialog, DialogContent, Field, Input, Switch } from '@/components/ui';

/** Add or edit a connector. The Authorization value is write-only: it is never shown again. */
export function ConnectorDialog({ open, onOpenChange, connector, onSaved }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connector: ConnectorDTO | null;
  onSaved?: (c: ConnectorDTO) => void;
}) {
  const t = useTranslations('connectors');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [auth, setAuth] = useState('');
  const [clearAuth, setClearAuth] = useState(false);
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    if (!open) return;
    setName(connector?.name ?? '');
    setUrl(connector?.url ?? '');
    setAuth('');
    setClearAuth(false);
    setEnabled(connector?.enabled ?? true);
  }, [open, connector]);

  const save = useMutation({
    mutationFn: async () => {
      if (!connector) {
        return api.post<ConnectorDTO>('/connectors', { name: name.trim(), url: url.trim(), enabled, ...(auth.trim() ? { authorization: auth.trim() } : {}) });
      }
      const body: Record<string, unknown> = { name: name.trim(), url: url.trim(), enabled };
      if (clearAuth) body.authorization = null;
      else if (auth.trim()) body.authorization = auth.trim();
      return api.patch<ConnectorDTO>(`/connectors/${connector.id}`, body);
    },
    onSuccess: (c) => {
      toast.success(connector ? t('dialog.updated') : t('dialog.added'));
      qc.invalidateQueries({ queryKey: ['connectors'] });
      onOpenChange(false);
      onSaved?.(c);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const urlChanged = connector && url.trim() !== connector.url;
  const valid = name.trim().length > 0 && /^https?:\/\/\S+$/i.test(url.trim());

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={connector ? t('dialog.editTitle', { name: connector.name }) : t('dialog.addTitle')}
        description={t('dialog.description')}
      >
        <form method="post" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(); }} className="flex flex-col gap-4">
          <Field label={t('dialog.name')} htmlFor="connector-name" hint={t('dialog.nameHint')}>
            <Input id="connector-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('dialog.namePlaceholder')} maxLength={80} autoFocus />
          </Field>
          <Field label={t('dialog.url')} htmlFor="connector-url" hint={urlChanged ? t('dialog.urlChanged') : undefined}>
            <Input id="connector-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" inputMode="url" spellCheck={false} />
          </Field>
          <Field
            label={t('dialog.auth')}
            htmlFor="connector-auth"
            hint={connector?.hasAuth ? t('dialog.authStored') : t('dialog.authHint')}
          >
            <Input id="connector-auth" type="password" autoComplete="off" value={auth} onChange={(e) => { setAuth(e.target.value); if (e.target.value) setClearAuth(false); }} placeholder={connector?.hasAuth ? '••••••••' : 'Bearer …'} disabled={clearAuth} />
          </Field>
          {connector?.hasAuth && (
            <label className="flex items-center gap-2 text-[13px] text-fg-muted">
              <Checkbox checked={clearAuth} onCheckedChange={(v) => { setClearAuth(v === true); if (v === true) setAuth(''); }} />
              {t('dialog.removeAuth')}
            </label>
          )}
          <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
            <span>
              <span className="block text-[13px] font-medium">{t('dialog.enabled')}</span>
              <span className="block text-xs text-fg-subtle">{t('dialog.enabledHint')}</span>
            </span>
            <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={t('dialog.enabled')} />
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={save.isPending} disabled={!valid}>{connector ? tc('save') : t('dialog.addButton')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
