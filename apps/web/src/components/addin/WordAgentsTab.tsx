'use client';
// Phase 7 — D7: run a text-based custom agent (Agent Builder) over the open Word document.
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Bot, Copy, Search } from 'lucide-react';
import { toast } from 'sonner';
import type { AddinWordAgentDTO, AddinWordAgentRunDTO } from '@edura/shared';
import { cn } from '@/lib/utils';
import { Button, Input, Select, Switch, Textarea } from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { addinApi, addinErrorMessage } from './api';
import { Notice, SectionTitle } from './ui';
import { readWordText, selectQuoteInWord } from './word-host';

const NO_CITES: never[] = [];

export function WordAgentsTab() {
  const t = useTranslations('playbookP7');
  const agents = useQuery({ queryKey: ['addin', 'word-agents'], queryFn: () => addinApi.get<AddinWordAgentDTO[]>('/addin/word/agents') });
  const [agentId, setAgentId] = useState('');
  const [scope, setScope] = useState<'selection' | 'document'>('document');
  const [task, setTask] = useState('');
  const [inputs, setInputs] = useState<Record<string, string | boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [out, setOut] = useState<AddinWordAgentRunDTO | null>(null);
  const agent = agents.data?.find((a) => a.id === agentId) ?? null;

  async function runAgent() {
    if (!agent) return;
    setError(null); setBusy(true);
    try {
      const text = await readWordText(scope);
      if (!text.trim()) { setError(scope === 'selection' ? t('word.selectFirst') : t('word.empty')); return; }
      setOut(await addinApi.post<AddinWordAgentRunDTO>(`/addin/word/agents/${agent.id}/run`, { text, scope, task, inputs }));
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // [[p:n]] markers become plain "[n]" references; the passages are listed below with a Find button.
  const shown = useMemo(() => out?.markdown.replace(/\[\[p:(\d+)\]\]/g, ' [$1]') ?? '', [out]);

  return (
    <div className="flex flex-col gap-3 p-3">
      {agents.isSuccess && !agents.data.length && <Notice>{t('word.noAgents')}</Notice>}
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void runAgent(); }}>
        <Select value={agentId} onChange={(e) => { setAgentId(e.target.value); setInputs({}); setOut(null); }} aria-label={t('word.agent')} className="h-8 text-xs">
          <option value="">{t('word.chooseAgent')}</option>
          {(agents.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name} (@{a.handle})</option>)}
        </Select>
        {agent?.description && <p className="text-[12px] text-fg-muted">{agent.description}</p>}
        <fieldset className="flex gap-1 rounded-md bg-surface-2 p-0.5 text-xs" aria-label={t('word.scope')}>
          {(['selection', 'document'] as const).map((s) => (
            <label key={s} className={cn('flex-1 cursor-pointer rounded px-2 py-1 text-center font-medium', scope === s ? 'bg-surface text-fg shadow-card' : 'text-fg-muted')}>
              <input type="radio" name="agent-scope" value={s} checked={scope === s} onChange={() => setScope(s)} className="sr-only" />
              {t(`word.scopes.${s}`)}
            </label>
          ))}
        </fieldset>
        {agent?.inputs.map((f) => (
          <label key={f.key} className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-fg-muted">{f.label}{f.required ? ' *' : ''}</span>
            {f.type === 'checkbox' ? (
              <Switch checked={inputs[f.key] === true} onCheckedChange={(v) => setInputs((m) => ({ ...m, [f.key]: v }))} aria-label={f.label} />
            ) : f.type === 'select' ? (
              <Select value={String(inputs[f.key] ?? '')} onChange={(e) => setInputs((m) => ({ ...m, [f.key]: e.target.value }))} className="h-8 text-xs" aria-label={f.label}>
                <option value="" />
                {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
              </Select>
            ) : f.type === 'textarea' ? (
              <Textarea value={String(inputs[f.key] ?? '')} onChange={(e) => setInputs((m) => ({ ...m, [f.key]: e.target.value }))} className="min-h-14 text-xs" aria-label={f.label} />
            ) : (
              <Input type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'} value={String(inputs[f.key] ?? '')}
                onChange={(e) => setInputs((m) => ({ ...m, [f.key]: e.target.value }))} className="h-8 text-xs" aria-label={f.label} />
            )}
          </label>
        ))}
        {agent && <Textarea value={task} onChange={(e) => setTask(e.target.value)} placeholder={t('word.taskPlaceholder')} aria-label={t('word.task')} className="min-h-14 text-[13px]" />}
        <Button type="submit" loading={busy} disabled={!agent}><Bot className="h-4 w-4" />{t('word.runAgent')}</Button>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      {out && (
        <section aria-label={t('word.result')}>
          <SectionTitle action={<Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard?.writeText(out.markdown.replace(/\s?\[\[p:\d+\]\]/g, '')).then(() => toast.success(t('word.copied'))); }}><Copy className="h-3.5 w-3.5" />{t('word.copy')}</Button>}>
            {out.agentName} · v{out.version}
          </SectionTitle>
          <div className="rounded-lg border border-border bg-surface p-2.5"><Markdown content={shown} citations={NO_CITES} onCite={() => undefined} className="text-[13px]" /></div>
          {out.passages.length > 0 && (
            <ol className="mt-2 flex flex-col gap-1.5">
              {out.passages.map((p) => (
                <li key={p.index} className="flex items-start gap-2 rounded border border-border bg-surface-2 px-2 py-1.5 text-[11.5px]">
                  <span className="font-semibold text-fg-subtle">[{p.index}]</span>
                  <span className="line-clamp-2 flex-1">{p.text}</span>
                  <Button size="sm" variant="ghost" aria-label={t('word.find')} onClick={async () => {
                    const first = p.text.split('\n')[0]!.slice(0, 200);
                    if (!(await selectQuoteInWord(first).catch(() => false))) toast.error(t('word.notFound'));
                  }}><Search className="h-3.5 w-3.5" /></Button>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}
