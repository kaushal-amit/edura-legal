'use client';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { ConnectorDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Switch, Tooltip } from '@/components/ui';
import { BlockedToolBadge, ConnectorGovernanceBar } from '@/components/security-p8/ConnectorGovernance'; // Phase 8 — S

const th = 'px-3 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-fg-subtle';
const td = 'px-3 py-2.5 align-top text-[13px]';

/** Allowed / Confirm toggles for every tool the server listed. Saves both lists together. */
export function ConnectorToolTable({ connector }: { connector: ConnectorDTO }) {
  const tr = useTranslations('connectors');
  const qc = useQueryClient();
  const [allowed, setAllowed] = useState<Set<string>>(new Set(connector.allowedTools));
  const [confirm, setConfirm] = useState<Set<string>>(new Set(connector.confirmTools));
  useEffect(() => {
    setAllowed(new Set(connector.allowedTools));
    setConfirm(new Set(connector.confirmTools));
  }, [connector.allowedTools, connector.confirmTools]);

  const dirty = useMemo(() => {
    const same = (a: Set<string>, b: string[]) => a.size === b.length && b.every((x) => a.has(x));
    return !same(allowed, connector.allowedTools) || !same(confirm, connector.confirmTools);
  }, [allowed, confirm, connector.allowedTools, connector.confirmTools]);

  const save = useMutation({
    mutationFn: () => api.patch<ConnectorDTO>(`/connectors/${connector.id}`, {
      allowedTools: [...allowed], confirmTools: [...confirm].filter((t) => allowed.has(t)),
    }),
    onSuccess: () => { toast.success(tr('tools.saved')); qc.invalidateQueries({ queryKey: ['connectors'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, name: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(name); else next.delete(name);
    setter(next);
  };

  if (!connector.tools.length) {
    return <p className="px-4 py-3 text-[13px] text-fg-muted">{tr.rich('tools.empty', { b: (c) => <span className="font-medium text-fg">{c}</span> })}</p>;
  }

  return (
    <div>
      <ConnectorGovernanceBar connector={connector} />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px]">
          <thead className="border-y border-border bg-surface-2/60">
            <tr>
              <th className={th}>{tr('tools.tool')}</th>
              <th className={`${th} w-24 text-center`}>{tr('tools.allowed')}</th>
              <th className={`${th} w-28 text-center`}>
                <Tooltip content={tr('tools.confirmTip')}>
                  <span className="cursor-help underline decoration-dotted underline-offset-2">{tr('tools.confirm')}</span>
                </Tooltip>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {connector.tools.map((t) => {
              const isAllowed = allowed.has(t.name);
              return (
                <tr key={t.name}>
                  <td className={td}>
                    <div className="font-medium">{t.name}</div>
                    {t.description && <div className="mt-0.5 line-clamp-2 text-xs text-fg-muted">{t.description}</div>}
                    <code className="mt-1 block truncate text-[11px] text-fg-subtle">{t.exposedName}</code>
                    {t.blocked && <BlockedToolBadge connector={connector} tool={t.name} />}
                  </td>
                  <td className={`${td} text-center`}>
                    <Switch checked={isAllowed} onCheckedChange={(v) => toggle(allowed, setAllowed, t.name, v)} aria-label={tr('tools.allowName', { name: t.name })} />
                  </td>
                  <td className={`${td} text-center`}>
                    <Switch checked={isAllowed && confirm.has(t.name)} disabled={!isAllowed} onCheckedChange={(v) => toggle(confirm, setConfirm, t.name, v)} aria-label={tr('tools.confirmName', { name: t.name })} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-2.5">
        <p className="text-xs text-fg-subtle">{tr('tools.summary', { allowed: allowed.size, total: connector.tools.length })}</p>
        <Button size="sm" onClick={() => save.mutate()} disabled={!dirty} loading={save.isPending}>{tr('tools.save')}</Button>
      </div>
    </div>
  );
}
