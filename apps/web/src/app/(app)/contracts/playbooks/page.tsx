'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpenCheck, ChevronLeft, MessagesSquare, Plus, ShieldCheck, Sparkles, Wand2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useFeature } from '@/lib/features';
import { toast } from 'sonner';
import type { PlaybookDTO, PlaybookDetailDTO, PlaybookTemplateDTO } from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { errText } from '@/components/contracts/shared';

export default function PlaybooksPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const canCreate = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';
  const list = useQuery({ queryKey: ['playbooks'], queryFn: () => api.get<PlaybookDTO[]>('/playbooks') });
  const templates = useQuery({ queryKey: ['playbook-templates'], queryFn: () => api.get<PlaybookTemplateDTO[]>('/playbooks/templates'), enabled: canCreate });
  const [genOpen, setGenOpen] = useState(false);
  const tp = useTranslations('playbookP7');
  const builderOn = useFeature('playbook_builder');
  const isAdmin = me.data?.role === 'owner' || me.data?.role === 'admin';

  const create = useMutation({
    mutationFn: () => api.post<PlaybookDetailDTO>('/playbooks', { name: 'Untitled playbook', rules: [] }),
    onSuccess: (p) => { void qc.invalidateQueries({ queryKey: ['playbooks'] }); router.push(`/contracts/playbooks/${p.id}`); },
    onError: (e) => toast.error(errText(e)),
  });
  const seed = useMutation({
    mutationFn: (name: string) => api.post<PlaybookDTO[]>('/playbooks/seed', { templates: [name] }),
    onSuccess: (rows) => {
      void qc.invalidateQueries({ queryKey: ['playbooks'] }); void qc.invalidateQueries({ queryKey: ['playbook-templates'] });
      toast.success(rows.length ? `Created ${rows[0]!.name}` : 'Already exists');
    },
    onError: (e) => toast.error(errText(e)),
  });
  const missing = (templates.data ?? []).filter((t) => !t.exists);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Playbooks"
        subtitle="Your negotiation positions, rule by rule. Contracts are reviewed against them."
        actions={canCreate ? (
          <>
            {isAdmin && <Link href="/contracts/playbooks/admin"><Button variant="ghost"><ShieldCheck className="h-4 w-4" />{tp('admin.link')}</Button></Link>}
            {builderOn && <Link href="/contracts/playbooks/builder"><Button variant="secondary"><MessagesSquare className="h-4 w-4" />{tp('builder.link')}</Button></Link>}
            <Button variant="secondary" onClick={() => setGenOpen(true)}><Wand2 className="h-4 w-4" />Generate from contract</Button>
            <Button onClick={() => create.mutate()} loading={create.isPending}><Plus className="h-4 w-4" />New playbook</Button>
          </>
        ) : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-8 py-6">
        <Link href="/contracts" className="mb-4 inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />Contracts</Link>
        {list.isLoading ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-32" />)}</div>
        ) : !list.data?.length ? (
          <EmptyState icon={<BookOpenCheck className="h-8 w-8" />} title="No playbooks" description="Create one, generate it from your gold-standard contract, or start from a template." />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {list.data.map((p) => (
              <Link key={p.id} href={`/contracts/playbooks/${p.id}`} className="rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                <Card className="h-full px-4 py-3 transition-colors hover:border-border-strong">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-display text-[17px] leading-snug">{p.name}</div>
                    {!p.published && <Badge>Draft</Badge>}
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-fg-muted">{p.description || 'No description'}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <Badge tone="accent">{p.contractType}</Badge>
                    {p.partySide && <Badge>For the {p.partySide}</Badge>}
                    <Badge>{p.ruleCount} rules</Badge>
                    {p.template && <Badge><Sparkles className="h-3 w-3" />Template</Badge>}
                  </div>
                </Card>
              </Link>
            ))}
          </div>
        )}

        {canCreate && missing.length > 0 && (
          <div className="mt-8">
            <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Create from template</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {missing.map((t) => (
                <Card key={t.name} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="font-medium">{t.name}</div>
                    <p className="line-clamp-2 text-xs text-fg-muted">{t.description}</p>
                  </div>
                  <Button variant="secondary" size="sm" loading={seed.isPending && seed.variables === t.name} onClick={() => seed.mutate(t.name)}>Create ({t.ruleCount} rules)</Button>
                </Card>
              ))}
            </div>
          </div>
        )}
      </div>
      <GenerateDialog open={genOpen} onOpenChange={setGenOpen} onDone={(p) => { void qc.invalidateQueries({ queryKey: ['playbooks'] }); router.push(`/contracts/playbooks/${p.id}`); }} />
    </div>
  );
}

function GenerateDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; onDone: (p: PlaybookDetailDTO) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [side, setSide] = useState('');
  const m = useMutation({
    mutationFn: () => api.upload<PlaybookDetailDTO>('/playbooks/generate', [file!], { ...(name ? { name } : {}), ...(side ? { partySide: side } : {}) }),
    onSuccess: (p) => { toast.success(`Drafted ${p.rules.length} rules. Review them before publishing.`); onOpenChange(false); setFile(null); onDone(p); },
    onError: (e) => toast.error(errText(e, 'Could not generate a playbook')),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Generate a playbook" description="Upload your gold-standard (preferred form) contract. Edura drafts standard positions, fallbacks and red flags for its key clauses.">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (file) m.mutate(); }}>
          <div>
            <Button type="button" variant="secondary" onClick={() => ref.current?.click()}>{file ? 'Change file' : 'Choose contract'}</Button>
            {file && <span className="ml-3 text-sm">{file.name}</span>}
            <input ref={ref} type="file" className="hidden" accept=".pdf,.docx,.doc,.txt,.md,.rtf,.html" onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ''; }} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name (optional)" htmlFor="gname"><Input id="gname" value={name} onChange={(e) => setName(e.target.value)} placeholder="Our SaaS MSA" /></Field>
            <Field label="We act for (optional)" htmlFor="gside"><Input id="gside" value={side} onChange={(e) => setSide(e.target.value)} placeholder="customer" /></Field>
          </div>
          {m.isPending && <p className="text-sm text-fg-muted">Drafting rules from the contract. This can take a minute…</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!file} loading={m.isPending}>Generate</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
