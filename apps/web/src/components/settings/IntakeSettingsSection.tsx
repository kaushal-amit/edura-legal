'use client';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type {
  IntakeConditionDTO, IntakeFieldDTO, IntakeFieldType, IntakePortalDTO, IntakePriorityLevel,
  IntakeRouteKind, IntakeRuleDTO, IntakeTypeDTO, PlaybookDTO, WorkflowDTO,
} from '@edura/shared';
import {
  Badge, Button, Card, Checkbox, Dialog, DialogContent, Field, Input, Label, Select, Skeleton, Switch, Textarea,
} from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useIntakeMembers, useIntakePortal, useIntakeRules, useIntakeTypes } from '@/components/intake/hooks';


const FIELD_TYPES: Array<{ value: IntakeFieldType }> = [
  { value: 'text' }, { value: 'textarea' }, { value: 'select' }, { value: 'date' }, { value: 'number' }, { value: 'checkbox' }, { value: 'file' },
];

const errText = (e: unknown, ti: ReturnType<typeof useTranslations>) => (e instanceof ApiError ? e.message : ti('somethingWrong'));

export function IntakeSettingsSection() {
  return (
    <div className="space-y-6">
      <PortalCard />
      <TypesCard />
      <RulesCard />
    </div>
  );
}

// ───────────── portal ─────────────

function PortalCard() {
  const ti = useTranslations('settingsL.intake');
  const qc = useQueryClient();
  const portal = useIntakePortal();
  const [form, setForm] = useState<{ enabled: boolean; slug: string; title: string; intro: string; domains: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (portal.data && !form) setForm(toForm(portal.data));
  }, [portal.data, form]);

  const save = async () => {
    if (!form) return;
    setBusy(true);
    try {
      const saved = await api.put<IntakePortalDTO>('/intake/portal', {
        enabled: form.enabled,
        slug: form.slug.trim(),
        title: form.title.trim(),
        intro: form.intro.trim(),
        allowedDomains: form.domains.split(/[\s,]+/).map((d) => d.trim().toLowerCase()).filter(Boolean),
      });
      setForm(toForm(saved));
      await qc.invalidateQueries({ queryKey: ['intake', 'portal'] });
      toast.success(ti('portalSaved'));
    } catch (e) {
      toast.error(errText(e, ti));
    } finally {
      setBusy(false);
    }
  };

  const link = form ? `${typeof window === 'undefined' ? '' : window.location.origin}/portal/${form.slug.trim()}` : '';

  return (
    <Card className="p-5">
      <div className="mb-1 flex items-center justify-between gap-3">
        <h3 className="font-display text-lg">{ti('portalTitle')}</h3>
        {form && <Badge tone={form.enabled ? 'positive' : 'neutral'}>{form.enabled ? ti('on') : ti('off')}</Badge>}
      </div>
      <p className="mb-4 text-sm text-fg-muted">{ti('portalDescription')}</p>
      {!form ? <Skeleton className="h-40 w-full" /> : (
        <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="flex items-center justify-between gap-3 sm:col-span-2">
            <Label htmlFor="portal-enabled" className="text-sm text-fg">{ti('portalAccept')}</Label>
            <Switch id="portal-enabled" checked={form.enabled} onCheckedChange={(v) => setForm({ ...form, enabled: v })} />
          </div>
          <Field label={ti('linkName')} htmlFor="portal-slug" hint={ti('linkNameHint')}>
            <Input id="portal-slug" value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} maxLength={60} />
          </Field>
          <Field label={ti('publicLink')} htmlFor="portal-link">
            <div className="flex gap-2">
              <Input id="portal-link" readOnly value={link} className="font-mono text-xs" />
              <Button type="button" variant="secondary" aria-label={ti('copyLink')} onClick={() => {
                void navigator.clipboard?.writeText(link).then(() => toast.success(ti('linkCopied')), () => toast.error(ti('linkCopyFailed')));
              }}>
                <Copy className="h-4 w-4" aria-hidden />
              </Button>
            </div>
          </Field>
          <Field label={ti('titleLabel')} htmlFor="portal-title">
            <Input id="portal-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={120} />
          </Field>
          <Field label={ti('allowedDomains')} htmlFor="portal-domains" hint={ti('allowedDomainsHint')}>
            <Textarea id="portal-domains" rows={2} value={form.domains} onChange={(e) => setForm({ ...form, domains: e.target.value })} placeholder="client.example.com" />
          </Field>
          <Field label={ti('introduction')} htmlFor="portal-intro" className="sm:col-span-2">
            <Textarea id="portal-intro" rows={2} value={form.intro} onChange={(e) => setForm({ ...form, intro: e.target.value })} maxLength={1000} />
          </Field>
          <div className="sm:col-span-2 flex justify-end">
            <Button type="submit" loading={busy}>{ti('savePortal')}</Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function toForm(p: IntakePortalDTO) {
  return { enabled: p.enabled, slug: p.slug, title: p.title, intro: p.intro, domains: p.allowedDomains.join('\n') };
}

// ───────────── request types ─────────────

interface TypeForm {
  name: string;
  description: string;
  public: boolean;
  active: boolean;
  slaHours: string;
  sortOrder: string;
  routeKind: IntakeRouteKind;
  workflowId: string;
  playbookId: string;
  autoRun: boolean;
  defaultAssigneeId: string;
  defaultReviewerId: string;
  fields: FieldDraft[];
}

interface FieldDraft {
  key: string;
  label: string;
  type: IntakeFieldType;
  required: boolean;
  options: string;
  help: string;
}

function blankType(): TypeForm {
  return {
    name: '', description: '', public: true, active: true, slaHours: '', sortOrder: '0',
    routeKind: 'lawyer', workflowId: '', playbookId: '', autoRun: false, defaultAssigneeId: '', defaultReviewerId: '',
    fields: [],
  };
}

function typeToForm(t: IntakeTypeDTO): TypeForm {
  return {
    name: t.name, description: t.description, public: t.public, active: t.active,
    slaHours: t.slaHours ? String(t.slaHours) : '', sortOrder: String(t.sortOrder),
    routeKind: t.route.kind, workflowId: t.route.workflowId ?? '', playbookId: t.route.playbookId ?? '', autoRun: t.route.autoRun,
    defaultAssigneeId: t.defaultAssigneeId ?? '', defaultReviewerId: t.defaultReviewerId ?? '',
    fields: t.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, required: f.required, options: (f.options ?? []).join('\n'), help: f.help ?? '' })),
  };
}

/** A stable key from a label, unique among the other fields. Existing keys never change. */
function keyFor(label: string, taken: Set<string>): string {
  let base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 36) || 'field';
  if (!/^[a-z]/.test(base)) base = `f_${base}`;
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}_${i}`.slice(0, 40);
  return key;
}

function TypesCard() {
  const ti = useTranslations('settingsL.intake');
  const qc = useQueryClient();
  const types = useIntakeTypes();
  const [editing, setEditing] = useState<IntakeTypeDTO | 'new' | null>(null);

  const remove = async (t: IntakeTypeDTO) => {
    if (!window.confirm(ti('deleteTypeConfirm', { name: t.name }))) return;
    try {
      await api.del(`/intake/types/${t.id}`);
      toast.success(ti('typeDeleted'));
      await qc.invalidateQueries({ queryKey: ['intake'] });
    } catch (e) {
      toast.error(errText(e, ti));
    }
  };

  return (
    <Card className="p-5">
      <div className="mb-1 flex items-center justify-between gap-3">
        <h3 className="font-display text-lg">{ti('typesTitle')}</h3>
        <Button size="sm" onClick={() => setEditing('new')}><Plus className="h-3.5 w-3.5" aria-hidden />{ti('newType')}</Button>
      </div>
      <p className="mb-4 text-sm text-fg-muted">{ti('typesDescription')}</p>
      {types.isLoading ? <Skeleton className="h-32 w-full" /> : (
        <ul className="divide-y divide-border">
          {(types.data ?? []).map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{t.name}</span>
                  {!t.active && <Badge>{ti('inactive')}</Badge>}
                  {!t.public && <Badge>{ti('internalOnly')}</Badge>}
                </div>
                <div className="text-xs text-fg-muted">
                  {ti(`routes.${t.route.kind}`)}{t.slaHours ? ` · ${ti('hoursTarget', { hours: t.slaHours })}` : ''} · {ti('fieldCount', { count: t.fields.length })} · {ti('openCount', { count: t.openCount })}
                </div>
              </div>
              <div className="flex gap-1.5">
                <Button size="sm" variant="secondary" onClick={() => setEditing(t)} aria-label={ti('editName', { name: t.name })}><Pencil className="h-3.5 w-3.5" aria-hidden />{ti('edit')}</Button>
                <Button size="sm" variant="ghost" onClick={() => void remove(t)} aria-label={ti('deleteName', { name: t.name })}><Trash2 className="h-3.5 w-3.5" aria-hidden /></Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <TypeDialog
          key={editing === 'new' ? 'new' : editing.id}
          type={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

function TypeDialog({ type, onClose }: { type: IntakeTypeDTO | null; onClose: () => void }) {
  const ti = useTranslations('settingsL.intake');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const members = useIntakeMembers();
  const workflows = useQuery({ queryKey: ['workflows'], queryFn: () => api.get<WorkflowDTO[]>('/workflows') });
  const playbooks = useQuery({ queryKey: ['playbooks'], queryFn: () => api.get<PlaybookDTO[]>('/playbooks') });
  const [form, setForm] = useState<TypeForm>(() => (type ? typeToForm(type) : blankType()));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const setField = (i: number, patch: Partial<FieldDraft>) => setForm((f) => ({ ...f, fields: f.fields.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
  const move = (i: number, d: -1 | 1) => setForm((f) => {
    const next = [...f.fields];
    const j = i + d;
    if (j < 0 || j >= next.length) return f;
    [next[i], next[j]] = [next[j]!, next[i]!];
    return { ...f, fields: next };
  });

  const save = async () => {
    setErr(null);
    if (!form.name.trim()) { setErr(ti('errTypeName')); return; }
    const taken = new Set<string>();
    const fields: IntakeFieldDTO[] = form.fields.map((f) => {
      const label = f.label.trim();
      const key = f.key || keyFor(label, taken);
      taken.add(key);
      const base: IntakeFieldDTO = { key, label, type: f.type, required: f.required };
      if (f.type === 'select') base.options = f.options.split('\n').map((o) => o.trim()).filter(Boolean);
      if (f.help.trim()) base.help = f.help.trim();
      return base;
    });
    if (fields.some((f) => !f.label)) { setErr(ti('errFieldLabel')); return; }
    const route = {
      kind: form.routeKind,
      ...(form.workflowId && form.routeKind === 'agent' ? { workflowId: form.workflowId } : {}),
      ...(form.playbookId && form.routeKind === 'contract_review' ? { playbookId: form.playbookId } : {}),
      autoRun: form.routeKind === 'agent' ? form.autoRun : false,
    };
    const body = {
      name: form.name.trim(),
      description: form.description.trim(),
      public: form.public,
      active: form.active,
      slaHours: form.slaHours ? Number(form.slaHours) : null,
      sortOrder: Number(form.sortOrder) || 0,
      fields,
      route,
      defaultAssigneeId: form.defaultAssigneeId || null,
      defaultReviewerId: form.defaultReviewerId || null,
    };
    setBusy(true);
    try {
      if (type) await api.patch(`/intake/types/${type.id}`, body);
      else await api.post('/intake/types', body);
      toast.success(type ? ti('typeSaved') : ti('typeCreated'));
      await qc.invalidateQueries({ queryKey: ['intake'] });
      onClose();
    } catch (e) {
      setErr(errText(e, ti));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent title={type ? ti('editTitle', { name: type.name }) : ti('newRequestType')} description={ti('typeDialogDescription')} className="max-w-3xl">
        <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={ti('name')} htmlFor="type-name">
              <Input id="type-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={120} />
            </Field>
            <Field label={ti('sortOrder')} htmlFor="type-sort" hint={ti('sortOrderHint')}>
              <Input id="type-sort" type="number" min={0} value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} />
            </Field>
            <Field label={ti('descriptionLabel')} htmlFor="type-desc" className="sm:col-span-2" hint={ti('descriptionHint')}>
              <Textarea id="type-desc" rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </Field>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="type-public" className="text-sm text-fg">{ti('offerPublic')}</Label>
              <Switch id="type-public" checked={form.public} onCheckedChange={(v) => setForm({ ...form, public: v })} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="type-active" className="text-sm text-fg">{ti('active')}</Label>
              <Switch id="type-active" checked={form.active} onCheckedChange={(v) => setForm({ ...form, active: v })} />
            </div>
            <Field label={ti('turnaround')} htmlFor="type-sla" hint={ti('turnaroundHint')}>
              <Input id="type-sla" type="number" min={1} value={form.slaHours} onChange={(e) => setForm({ ...form, slaHours: e.target.value })} />
            </Field>
          </div>

          <fieldset className="space-y-3 rounded-lg border border-border p-4">
            <legend className="px-1 text-sm font-medium">{ti('whereGoes')}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={ti('route')} htmlFor="type-route">
                <Select id="type-route" value={form.routeKind} onChange={(e) => setForm({ ...form, routeKind: e.target.value as IntakeRouteKind })}>
                  <option value="lawyer">{ti('routeLawyerLong')}</option>
                  <option value="agent">{ti('routeAgentLong')}</option>
                  <option value="contract_review">{ti('routeContractLong')}</option>
                </Select>
              </Field>
              {form.routeKind === 'agent' && (
                <Field label={ti('workflow')} htmlFor="type-workflow">
                  <Select id="type-workflow" value={form.workflowId} onChange={(e) => setForm({ ...form, workflowId: e.target.value })}>
                    <option value="">{ti('chooseWorkflow')}</option>
                    {(workflows.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </Select>
                </Field>
              )}
              {form.routeKind === 'contract_review' && (
                <Field label={ti('playbook')} htmlFor="type-playbook" hint={ti('playbookHint')}>
                  <Select id="type-playbook" value={form.playbookId} onChange={(e) => setForm({ ...form, playbookId: e.target.value })}>
                    <option value="">{ti('noPlaybook')}</option>
                    {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                </Field>
              )}
              {form.routeKind === 'agent' && (
                <div className="flex items-center gap-2.5 self-end">
                  <Checkbox id="type-autorun" checked={form.autoRun} onCheckedChange={(v) => setForm({ ...form, autoRun: v === true })} />
                  <Label htmlFor="type-autorun" className="text-sm text-fg">{ti('autoRun')}</Label>
                </div>
              )}
              <Field label={ti('defaultOwner')} htmlFor="type-owner">
                <Select id="type-owner" value={form.defaultAssigneeId} onChange={(e) => setForm({ ...form, defaultAssigneeId: e.target.value })}>
                  <option value="">{ti('noDefault')}</option>
                  {(members.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </Select>
              </Field>
              <Field label={ti('defaultReviewer')} htmlFor="type-reviewer">
                <Select id="type-reviewer" value={form.defaultReviewerId} onChange={(e) => setForm({ ...form, defaultReviewerId: e.target.value })}>
                  <option value="">{ti('noDefault')}</option>
                  {(members.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </Select>
              </Field>
            </div>
          </fieldset>

          <fieldset className="space-y-3">
            <div className="flex items-center justify-between">
              <legend className="text-sm font-medium">{ti('fields')}</legend>
              <Button type="button" size="sm" variant="secondary" onClick={() => setForm((f) => ({ ...f, fields: [...f.fields, { key: '', label: '', type: 'text', required: false, options: '', help: '' }] }))}>
                <Plus className="h-3.5 w-3.5" aria-hidden />{ti('addField')}
              </Button>
            </div>
            {form.fields.length === 0 && <p className="text-sm text-fg-muted">{ti('noFields')}</p>}
            <ol className="space-y-3">
              {form.fields.map((f, i) => (
                <li key={i} className="rounded-lg border border-border p-3">
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_160px]">
                    <Field label={ti('labelN', { n: i + 1 })} htmlFor={`field-label-${i}`}>
                      <Input id={`field-label-${i}`} value={f.label} onChange={(e) => setField(i, { label: e.target.value })} maxLength={120} />
                    </Field>
                    <Field label={ti('type')} htmlFor={`field-type-${i}`}>
                      <Select id={`field-type-${i}`} value={f.type} onChange={(e) => setField(i, { type: e.target.value as IntakeFieldType })}>
                        {FIELD_TYPES.map((ft) => <option key={ft.value} value={ft.value}>{ti(`fieldTypes.${ft.value}`)}</option>)}
                      </Select>
                    </Field>
                  </div>
                  {f.type === 'select' && (
                    <Field label={ti('optionsLabel')} htmlFor={`field-opts-${i}`} className="mt-3">
                      <Textarea id={`field-opts-${i}`} rows={3} value={f.options} onChange={(e) => setField(i, { options: e.target.value })} />
                    </Field>
                  )}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox checked={f.required} onCheckedChange={(v) => setField(i, { required: v === true })} aria-label={ti('fieldRequired', { label: f.label || ti('fieldFallback') })} />
                      {ti('required')}
                    </label>
                    <div className="flex gap-1">
                      <Button type="button" size="icon" variant="ghost" aria-label={ti('moveUp')} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" aria-hidden /></Button>
                      <Button type="button" size="icon" variant="ghost" aria-label={ti('moveDown')} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" aria-hidden /></Button>
                      <Button type="button" size="icon" variant="ghost" aria-label={ti('removeField')} onClick={() => setForm((x) => ({ ...x, fields: x.fields.filter((_, j) => j !== i) }))}><Trash2 className="h-3.5 w-3.5" aria-hidden /></Button>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </fieldset>

          {err && <p role="alert" className="text-sm text-negative">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <Button type="submit" loading={busy}>{ti('saveType')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ───────────── routing rules ─────────────

interface ConditionForm { field: string; op: IntakeConditionDTO['op']; value: string }

interface RuleForm {
  name: string;
  typeId: string;
  priority: string;
  active: boolean;
  conditions: ConditionForm[];
  assigneeId: string;
  reviewerId: string;
  setPriority: '' | IntakePriorityLevel;
  routeKind: '' | IntakeRouteKind;
  escalateTo: string[];
}

const OPS: Array<{ value: IntakeConditionDTO['op'] }> = [
  { value: 'equals' }, { value: 'not_equals' }, { value: 'contains' }, { value: 'in' }, { value: 'gt' }, { value: 'lt' },
];

const COND_FIELD_KEYS: Record<string, string> = {
  type: 'condType', priority: 'condPriority', title: 'condTitle', 'requester.email': 'condRequesterEmail', 'requester.domain': 'condRequesterDomain',
};

function ruleToForm(r: IntakeRuleDTO): RuleForm {
  return {
    name: r.name, typeId: r.typeId ?? '', priority: String(r.priority), active: r.active,
    conditions: r.conditions.map((c) => ({ field: c.field, op: c.op, value: Array.isArray(c.value) ? c.value.join(', ') : String(c.value) })),
    assigneeId: r.action.assigneeId ?? '', reviewerId: r.action.reviewerId ?? '', setPriority: r.action.priority ?? '',
    routeKind: r.action.route?.kind ?? '', escalateTo: r.action.escalateTo,
  };
}

function blankRule(): RuleForm {
  return { name: '', typeId: '', priority: '100', active: true, conditions: [], assigneeId: '', reviewerId: '', setPriority: '', routeKind: '', escalateTo: [] };
}

function conditionValue(c: ConditionForm): string | number | boolean | string[] {
  if (c.op === 'in') return c.value.split(',').map((s) => s.trim()).filter(Boolean);
  if (c.op === 'gt' || c.op === 'lt') return Number(c.value);
  return c.value.trim();
}

function ruleSummary(r: IntakeRuleDTO, names: Map<string, string>, ti: ReturnType<typeof useTranslations>): string {
  const fieldLabel = (field: string) => (COND_FIELD_KEYS[field] ? ti(COND_FIELD_KEYS[field]!) : field.startsWith('answers.') ? ti('condAnswer', { key: field.slice('answers.'.length) }) : field);
  const when = r.conditions.length
    ? r.conditions.map((c) => `${fieldLabel(c.field)} ${OPS.some((o) => o.value === c.op) ? ti(`ops.${c.op}`) : c.op} ${Array.isArray(c.value) ? c.value.join(', ') : String(c.value)}`).join(` ${ti('and')} `)
    : ti('always');
  const then: string[] = [];
  if (r.action.assigneeId) then.push(ti('thenAssign', { name: names.get(r.action.assigneeId) ?? ti('aTeamMember') }));
  if (r.action.reviewerId) then.push(ti('thenReview', { name: names.get(r.action.reviewerId) ?? ti('aTeamMember') }));
  if (r.action.priority) then.push(ti('thenPriority', { priority: ti(`priorities.${r.action.priority}`).toLowerCase() }));
  if (r.action.route) then.push(ti('thenRoute', { route: ti(`routes.${r.action.route.kind}`).toLowerCase() }));
  if (r.action.escalateTo.length) then.push(ti('thenEscalate'));
  return `${when} → ${then.join(', ') || ti('noChange')}`;
}

function RulesCard() {
  const ti = useTranslations('settingsL.intake');
  const qc = useQueryClient();
  const rules = useIntakeRules();
  const types = useIntakeTypes();
  const members = useIntakeMembers();
  const [editing, setEditing] = useState<IntakeRuleDTO | 'new' | null>(null);
  const names = new Map((members.data ?? []).map((m) => [m.id, m.name]));

  const remove = async (r: IntakeRuleDTO) => {
    if (!window.confirm(ti('deleteRuleConfirm', { name: r.name }))) return;
    try {
      await api.del(`/intake/rules/${r.id}`);
      toast.success(ti('ruleDeleted'));
      await qc.invalidateQueries({ queryKey: ['intake', 'rules'] });
    } catch (e) {
      toast.error(errText(e, ti));
    }
  };

  return (
    <Card className="p-5">
      <div className="mb-1 flex items-center justify-between gap-3">
        <h3 className="font-display text-lg">{ti('rulesTitle')}</h3>
        <Button size="sm" onClick={() => setEditing('new')}><Plus className="h-3.5 w-3.5" aria-hidden />{ti('newRule')}</Button>
      </div>
      <p className="mb-4 text-sm text-fg-muted">{ti('rulesDescription')}</p>
      {rules.isLoading ? <Skeleton className="h-24 w-full" /> : !rules.data?.length ? (
        <p className="text-sm text-fg-muted">{ti('noRules')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {rules.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{r.name}</span>
                  <Badge>#{r.priority}</Badge>
                  <Badge>{r.typeName ?? ti('allTypes')}</Badge>
                  {!r.active && <Badge>{ti('off')}</Badge>}
                </div>
                <p className="mt-1 text-xs text-fg-muted">{ruleSummary(r, names, ti)}</p>
              </div>
              <div className="flex gap-1.5">
                <Button size="sm" variant="secondary" onClick={() => setEditing(r)} aria-label={ti('editRule', { name: r.name })}><Pencil className="h-3.5 w-3.5" aria-hidden />{ti('edit')}</Button>
                <Button size="sm" variant="ghost" onClick={() => void remove(r)} aria-label={ti('deleteRule', { name: r.name })}><Trash2 className="h-3.5 w-3.5" aria-hidden /></Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <RuleDialog
          key={editing === 'new' ? 'new' : editing.id}
          rule={editing === 'new' ? null : editing}
          types={types.data ?? []}
          members={members.data ?? []}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

function RuleDialog({
  rule, types, members, onClose,
}: { rule: IntakeRuleDTO | null; types: IntakeTypeDTO[]; members: Array<{ id: string; name: string }>; onClose: () => void }) {
  const ti = useTranslations('settingsL.intake');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [form, setForm] = useState<RuleForm>(() => (rule ? ruleToForm(rule) : blankRule()));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fieldOptions = ['type', 'priority', 'title', 'requester.email', 'requester.domain'];
  const typeFields = types.find((t) => t.id === form.typeId)?.fields ?? [];

  const setCond = (i: number, patch: Partial<ConditionForm>) => setForm((f) => ({ ...f, conditions: f.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));

  const save = async () => {
    setErr(null);
    if (!form.name.trim()) { setErr(ti('errRuleName')); return; }
    const priority = Number(form.priority);
    if (!Number.isInteger(priority) || priority < 0) { setErr(ti('errPriority')); return; }
    const conditions = form.conditions.filter((c) => c.field.trim());
    const body = {
      name: form.name.trim(),
      typeId: form.typeId || null,
      priority,
      active: form.active,
      conditions: conditions.map((c) => ({ field: c.field.trim(), op: c.op, value: conditionValue(c) })),
      action: {
        assigneeId: form.assigneeId || null,
        reviewerId: form.reviewerId || null,
        ...(form.setPriority ? { priority: form.setPriority } : {}),
        ...(form.routeKind ? { route: { kind: form.routeKind } } : {}),
        escalateTo: form.escalateTo,
      },
    };
    setBusy(true);
    try {
      if (rule) await api.patch(`/intake/rules/${rule.id}`, body);
      else await api.post('/intake/rules', body);
      toast.success(rule ? ti('ruleSaved') : ti('ruleCreated'));
      await qc.invalidateQueries({ queryKey: ['intake', 'rules'] });
      onClose();
    } catch (e) {
      setErr(errText(e, ti));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent title={rule ? ti('editTitle', { name: rule.name }) : ti('newRoutingRule')} className="max-w-2xl">
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={ti('name')} htmlFor="rule-name" className="sm:col-span-2">
              <Input id="rule-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={120} />
            </Field>
            <Field label={ti('priority')} htmlFor="rule-priority" hint={ti('priorityHint')}>
              <Input id="rule-priority" type="number" min={0} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} />
            </Field>
            <Field label={ti('appliesTo')} htmlFor="rule-type">
              <Select id="rule-type" value={form.typeId} onChange={(e) => setForm({ ...form, typeId: e.target.value })}>
                <option value="">{ti('allTypes')}</option>
                {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </Field>
            <div className="flex items-center justify-between gap-3 self-end">
              <Label htmlFor="rule-active" className="text-sm text-fg">{ti('active')}</Label>
              <Switch id="rule-active" checked={form.active} onCheckedChange={(v) => setForm({ ...form, active: v })} />
            </div>
          </div>

          <fieldset className="space-y-3 rounded-lg border border-border p-4">
            <legend className="px-1 text-sm font-medium">{ti('whenAll')}</legend>
            {form.conditions.length === 0 && <p className="text-xs text-fg-muted">{ti('noConditions')}</p>}
            {form.conditions.map((c, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[minmax(0,1.2fr)_150px_minmax(0,1fr)_auto]">
                <Input
                  aria-label={ti('conditionField', { n: i + 1 })}
                  list={`rule-fields-${i}`}
                  value={c.field}
                  placeholder={ti('conditionFieldPlaceholder')}
                  onChange={(e) => setCond(i, { field: e.target.value })}
                />
                <datalist id={`rule-fields-${i}`}>
                  {[...fieldOptions, ...typeFields.map((f) => `answers.${f.key}`)].map((o) => <option key={o} value={o} />)}
                </datalist>
                <Select aria-label={ti('conditionOperator', { n: i + 1 })} value={c.op} onChange={(e) => setCond(i, { op: e.target.value as IntakeConditionDTO['op'] })}>
                  {OPS.map((o) => <option key={o.value} value={o.value}>{ti(`ops.${o.value}`)}</option>)}
                </Select>
                <Input
                  aria-label={ti('conditionValue', { n: i + 1 })}
                  value={c.value}
                  placeholder={c.op === 'in' ? ti('commaSeparated') : ti('value')}
                  onChange={(e) => setCond(i, { value: e.target.value })}
                />
                <Button type="button" size="icon" variant="ghost" aria-label={ti('removeCondition', { n: i + 1 })} onClick={() => setForm((f) => ({ ...f, conditions: f.conditions.filter((_, j) => j !== i) }))}>
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </Button>
              </div>
            ))}
            <Button type="button" size="sm" variant="secondary" onClick={() => setForm((f) => ({ ...f, conditions: [...f.conditions, { field: 'requester.domain', op: 'equals', value: '' }] }))}>
              <Plus className="h-3.5 w-3.5" aria-hidden />{ti('addCondition')}
            </Button>
          </fieldset>

          <fieldset className="grid gap-4 rounded-lg border border-border p-4 sm:grid-cols-2">
            <legend className="px-1 text-sm font-medium">{ti('then')}</legend>
            <Field label={ti('assignTo')} htmlFor="rule-assignee">
              <Select id="rule-assignee" value={form.assigneeId} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}>
                <option value="">{ti('leaveAsIs')}</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </Field>
            <Field label={ti('reviewer')} htmlFor="rule-reviewer">
              <Select id="rule-reviewer" value={form.reviewerId} onChange={(e) => setForm({ ...form, reviewerId: e.target.value })}>
                <option value="">{ti('leaveAsIs')}</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </Field>
            <Field label={ti('setPriority')} htmlFor="rule-setpriority">
              <Select id="rule-setpriority" value={form.setPriority} onChange={(e) => setForm({ ...form, setPriority: e.target.value as '' | IntakePriorityLevel })}>
                <option value="">{ti('leaveAsIs')}</option>
                {(['low', 'normal', 'high', 'urgent'] as IntakePriorityLevel[]).map((p) => <option key={p} value={p}>{ti(`priorities.${p}`)}</option>)}
              </Select>
            </Field>
            <Field label={ti('routeTo')} htmlFor="rule-route" hint={ti('routeToHint')}>
              <Select id="rule-route" value={form.routeKind} onChange={(e) => setForm({ ...form, routeKind: e.target.value as '' | IntakeRouteKind })}>
                <option value="">{ti('leaveAsIs')}</option>
                <option value="lawyer">{ti('routes.lawyer')}</option>
                <option value="agent">{ti('routes.agent')}</option>
                <option value="contract_review">{ti('routes.contract_review')}</option>
              </Select>
            </Field>
            <fieldset className="sm:col-span-2">
              <legend className="mb-1.5 text-xs font-medium text-fg-muted">{ti('alsoEscalate')}</legend>
              <div className="flex flex-wrap gap-3">
                {members.map((m) => (
                  <label key={m.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={form.escalateTo.includes(m.id)}
                      onCheckedChange={(v) => setForm((f) => ({ ...f, escalateTo: v === true ? [...f.escalateTo, m.id] : f.escalateTo.filter((x) => x !== m.id) }))}
                    />
                    {m.name}
                  </label>
                ))}
              </div>
            </fieldset>
          </fieldset>

          {err && <p role="alert" className="text-sm text-negative">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <Button type="submit" loading={busy}>{ti('saveRule')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

