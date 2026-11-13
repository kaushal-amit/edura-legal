'use client';
import { confirmAsync } from '@/components/common/confirm';
import { useState } from 'react';
import { z } from 'zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { useFieldArray } from 'react-hook-form';
import {
  INTAKE_CONDITION_OPS, INTAKE_FIELD_TYPES, INTAKE_PRIORITIES, INTAKE_ROUTE_KINDS,
  type IntakeConditionDTO, type IntakeFieldDTO, type IntakeFieldType, type IntakePortalDTO, type IntakePriorityLevel,
  type IntakeRuleDTO, type IntakeTypeDTO, type PlaybookDTO, type WorkflowDTO,
} from '@edura/shared';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, ErrorState, Field, SettingsSection, Input, Label, Select, Skeleton, Switch, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, translateMessage, useZodForm } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';
import { useIntakeMembers, useIntakePortal, useIntakeRules, useIntakeTypes } from '@/components/intake/hooks';
import { AutoReplySettings } from '@/components/intake/IntakeP13'; // Phase 13 — L1
import { AskLegalSettings } from '@/components/ask-legal/AskLegalSettings'; // Phase 13 — L1


const FIELD_TYPES: Array<{ value: IntakeFieldType }> = [
  { value: 'text' }, { value: 'textarea' }, { value: 'select' }, { value: 'date' }, { value: 'number' }, { value: 'checkbox' }, { value: 'file' },
];

const errText = (e: unknown, ti: ReturnType<typeof useTranslations>) => (e instanceof ApiError ? e.message : ti('somethingWrong'));

export function IntakeSettingsSection() {
  return (
    <div className="space-y-10">
      <PortalCard />
      <TypesCard />
      <RulesCard />
      <AutoReplySettings />
      <AskLegalSettings />
    </div>
  );
}

// ───────────── portal ─────────────

const portalSchema = z.object({
  enabled: z.boolean(),
  slug: z.string().trim().min(1).max(60),
  title: z.string().trim().min(1).max(120),
  intro: z.string().trim().max(1000),
  domains: z.string(),
});

function PortalCard() {
  const ti = useTranslations('settingsL.intake');
  const portal = useIntakePortal();
  return (
    <SettingsSection title={ti('portalTitle')} description={ti('portalDescription')} actions={portal.data && <Badge variant="dot" tone={portal.data.enabled ? 'positive' : 'neutral'}>{portal.data.enabled ? ti('on') : ti('off')}</Badge>}>
      <Card className="p-4">
        {portal.isError
          ? <ErrorState compact title={ti('somethingWrong')} onRetry={() => portal.refetch()} />
          : !portal.data ? <Skeleton className="h-40 w-full" /> : <PortalForm portal={portal.data} />}
      </Card>
    </SettingsSection>
  );
}

function PortalForm({ portal }: { portal: IntakePortalDTO }) {
  const ti = useTranslations('settingsL.intake');
  const qc = useQueryClient();
  const form = useZodForm(portalSchema, { defaultValues: toForm(portal) });
  const slug = form.watch('slug');
  const link = `${typeof window === 'undefined' ? '' : window.location.origin}/portal/${(slug ?? '').trim()}`;

  async function save(v: z.output<typeof portalSchema>) {
    try {
      const saved = await api.put<IntakePortalDTO>('/intake/portal', {
        enabled: v.enabled, slug: v.slug, title: v.title, intro: v.intro,
        allowedDomains: v.domains.split(/[\s,]+/).map((d) => d.trim().toLowerCase()).filter(Boolean),
      });
      form.reset(toForm(saved));
      await qc.invalidateQueries({ queryKey: ['intake', 'portal'] });
      toast.success(ti('portalSaved'));
    } catch (e) {
      form.setError('root', { message: errText(e, ti) });
    }
  }

  return (
    <Form form={form} className="grid gap-4 sm:grid-cols-2" onSubmit={save}>
      <div className="flex items-center justify-between gap-3 sm:col-span-2">
        <Label htmlFor="portal-enabled" className="text-sm text-fg">{ti('portalAccept')}</Label>
        <Switch id="portal-enabled" checked={form.watch('enabled')} onCheckedChange={(v) => form.setValue('enabled', v, { shouldDirty: true })} />
      </div>
      <FormField form={form} name="slug" label={ti('linkName')} hint={ti('linkNameHint')} required>
        {(f) => <Input maxLength={60} {...f} />}
      </FormField>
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
      <FormField form={form} name="title" label={ti('titleLabel')} required>
        {(f) => <Input maxLength={120} {...f} />}
      </FormField>
      <FormField form={form} name="domains" label={ti('allowedDomains')} hint={ti('allowedDomainsHint')}>
        {(f) => <Textarea rows={2} placeholder="client.example.com" {...f} />}
      </FormField>
      <FormField form={form} name="intro" label={ti('introduction')} className="sm:col-span-2">
        {(f) => <Textarea rows={2} maxLength={1000} {...f} />}
      </FormField>
      <FormRootError form={form} className="sm:col-span-2" />
      <div className="flex justify-end sm:col-span-2">
        <SubmitButton form={form}>{ti('savePortal')}</SubmitButton>
      </div>
    </Form>
  );
}

function toForm(p: IntakePortalDTO) {
  return { enabled: p.enabled, slug: p.slug, title: p.title, intro: p.intro, domains: p.allowedDomains.join('\n') };
}

// ───────────── request types ─────────────

/** An optional whole number typed into a text box ('' = not set); limits as in the API schema. */
const intText = (min: number, max: number, required = false) => z.string().trim().superRefine((v, ctx) => {
  if (!v) { if (required) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'validation.required' }); return; }
  const n = Number(v);
  if (!Number.isInteger(n)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'validation.number' });
  else if (n < min) ctx.addIssue({ code: z.ZodIssueCode.too_small, type: 'number', minimum: min, inclusive: true });
  else if (n > max) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'number', maximum: max, inclusive: true });
});

const splitLines = (s: string) => s.split('\n').map((o) => o.trim()).filter(Boolean);

// Mirrors CreateIntakeTypeSchema / IntakeFieldSchema (select options are typed one per line).
const fieldDraftSchema = z.object({
  key: z.string(),
  label: z.string().trim().min(1).max(120),
  type: z.enum(INTAKE_FIELD_TYPES),
  required: z.boolean(),
  options: z.string(),
  help: z.string().trim().max(300),
}).superRefine((f, ctx) => {
  if (f.type !== 'select') return;
  const opts = splitLines(f.options);
  if (opts.length > 50) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'array', maximum: 50, inclusive: true, path: ['options'] });
  else if (opts.some((o) => o.length > 120)) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'string', maximum: 120, inclusive: true, path: ['options'] });
});

const typeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000),
  public: z.boolean(),
  active: z.boolean(),
  slaHours: intText(1, 24 * 365),
  sortOrder: intText(0, 10_000),
  routeKind: z.enum(INTAKE_ROUTE_KINDS),
  workflowId: z.string(),
  playbookId: z.string(),
  autoRun: z.boolean(),
  defaultAssigneeId: z.string(),
  defaultReviewerId: z.string(),
  fields: z.array(fieldDraftSchema).max(40),
});
type TypeForm = z.input<typeof typeSchema>;
type FieldDraft = TypeForm['fields'][number];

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
    if (!(await confirmAsync(ti('deleteTypeConfirm', { name: t.name })))) return;
    try {
      await api.del(`/intake/types/${t.id}`);
      toast.success(ti('typeDeleted'));
      await qc.invalidateQueries({ queryKey: ['intake'] });
    } catch (e) {
      toast.error(errText(e, ti));
    }
  };

  return (
    <SettingsSection title={ti('typesTitle')} description={ti('typesDescription')} actions={<><Button size="sm" onClick={() => setEditing('new')}><Plus className="h-3.5 w-3.5" aria-hidden />{ti('newType')}</Button></>}>
    <Card className="p-4">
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
    </SettingsSection>
  );
}

function TypeDialog({ type, onClose }: { type: IntakeTypeDTO | null; onClose: () => void }) {
  const ti = useTranslations('settingsL.intake');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const members = useIntakeMembers();
  const workflows = useQuery({ queryKey: ['workflows'], queryFn: () => api.get<WorkflowDTO[]>('/workflows') });
  const playbooks = useQuery({ queryKey: ['playbooks'], queryFn: () => api.get<PlaybookDTO[]>('/playbooks') });
  // The dialog mounts per type (keyed), so the defaults are fresh each time it opens.
  const form = useZodForm(typeSchema, { defaultValues: type ? typeToForm(type) : blankType() });
  const fieldRows = useFieldArray({ control: form.control, name: 'fields' });
  const [routeKind, isPublic, active, autoRun] = form.watch(['routeKind', 'public', 'active', 'autoRun']);
  const drafts = form.watch('fields');

  async function save(v: z.output<typeof typeSchema>) {
    const taken = new Set<string>();
    const fields: IntakeFieldDTO[] = v.fields.map((f) => {
      const label = f.label.trim();
      const key = f.key || keyFor(label, taken);
      taken.add(key);
      const base: IntakeFieldDTO = { key, label, type: f.type, required: f.required };
      if (f.type === 'select') base.options = splitLines(f.options);
      if (f.help.trim()) base.help = f.help.trim();
      return base;
    });
    const route = {
      kind: v.routeKind,
      ...(v.workflowId && v.routeKind === 'agent' ? { workflowId: v.workflowId } : {}),
      ...(v.playbookId && v.routeKind === 'contract_review' ? { playbookId: v.playbookId } : {}),
      autoRun: v.routeKind === 'agent' ? v.autoRun : false,
    };
    const body = {
      name: v.name,
      description: v.description,
      public: v.public,
      active: v.active,
      slaHours: v.slaHours ? Number(v.slaHours) : null,
      sortOrder: Number(v.sortOrder) || 0,
      fields,
      route,
      defaultAssigneeId: v.defaultAssigneeId || null,
      defaultReviewerId: v.defaultReviewerId || null,
    };
    try {
      if (type) await api.patch(`/intake/types/${type.id}`, body);
      else await api.post('/intake/types', body);
      toast.success(type ? ti('typeSaved') : ti('typeCreated'));
      await qc.invalidateQueries({ queryKey: ['intake'] });
      onClose();
    } catch (e) {
      form.setError('root', { message: errText(e, ti) });
    }
  }

  const blankField: FieldDraft = { key: '', label: '', type: 'text', required: false, options: '', help: '' };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent title={type ? ti('editTitle', { name: type.name }) : ti('newRequestType')} description={ti('typeDialogDescription')} className="max-w-3xl">
        <Form form={form} className="space-y-6" onSubmit={save}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField form={form} name="name" label={ti('name')} required>
              {(f) => <Input maxLength={120} {...f} />}
            </FormField>
            <FormField form={form} name="sortOrder" label={ti('sortOrder')} hint={ti('sortOrderHint')}>
              {(f) => <Input type="number" min={0} {...f} />}
            </FormField>
            <FormField form={form} name="description" label={ti('descriptionLabel')} className="sm:col-span-2" hint={ti('descriptionHint')}>
              {(f) => <Textarea rows={2} maxLength={1000} {...f} />}
            </FormField>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="type-public" className="text-sm text-fg">{ti('offerPublic')}</Label>
              <Switch id="type-public" checked={isPublic} onCheckedChange={(v) => form.setValue('public', v, { shouldDirty: true })} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="type-active" className="text-sm text-fg">{ti('active')}</Label>
              <Switch id="type-active" checked={active} onCheckedChange={(v) => form.setValue('active', v, { shouldDirty: true })} />
            </div>
            <FormField form={form} name="slaHours" label={ti('turnaround')} hint={ti('turnaroundHint')}>
              {(f) => <Input type="number" min={1} {...f} />}
            </FormField>
          </div>

          <fieldset className="space-y-3 rounded-lg border border-border p-4">
            <legend className="px-1 text-sm font-medium">{ti('whereGoes')}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField form={form} name="routeKind" label={ti('route')}>
                {(f) => (
                  <Select {...f}>
                    <option value="lawyer">{ti('routeLawyerLong')}</option>
                    <option value="agent">{ti('routeAgentLong')}</option>
                    <option value="contract_review">{ti('routeContractLong')}</option>
                  </Select>
                )}
              </FormField>
              {routeKind === 'agent' && (
                <FormField form={form} name="workflowId" label={ti('workflow')}>
                  {(f) => (
                    <Select {...f}>
                      <option value="">{ti('chooseWorkflow')}</option>
                      {(workflows.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                    </Select>
                  )}
                </FormField>
              )}
              {routeKind === 'contract_review' && (
                <FormField form={form} name="playbookId" label={ti('playbook')} hint={ti('playbookHint')}>
                  {(f) => (
                    <Select {...f}>
                      <option value="">{ti('noPlaybook')}</option>
                      {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </Select>
                  )}
                </FormField>
              )}
              {routeKind === 'agent' && (
                <div className="flex items-center gap-2.5 self-end">
                  <Checkbox id="type-autorun" checked={autoRun} onCheckedChange={(v) => form.setValue('autoRun', v === true, { shouldDirty: true })} />
                  <Label htmlFor="type-autorun" className="text-sm text-fg">{ti('autoRun')}</Label>
                </div>
              )}
              <FormField form={form} name="defaultAssigneeId" label={ti('defaultOwner')}>
                {(f) => (
                  <Select {...f}>
                    <option value="">{ti('noDefault')}</option>
                    {(members.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </Select>
                )}
              </FormField>
              <FormField form={form} name="defaultReviewerId" label={ti('defaultReviewer')}>
                {(f) => (
                  <Select {...f}>
                    <option value="">{ti('noDefault')}</option>
                    {(members.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </Select>
                )}
              </FormField>
            </div>
          </fieldset>

          <fieldset className="space-y-3">
            <div className="flex items-center justify-between">
              <legend className="text-sm font-medium">{ti('fields')}</legend>
              <Button type="button" size="sm" variant="secondary" disabled={fieldRows.fields.length >= 40} onClick={() => fieldRows.append(blankField)}>
                <Plus className="h-3.5 w-3.5" aria-hidden />{ti('addField')}
              </Button>
            </div>
            {fieldRows.fields.length === 0 && <p className="text-sm text-fg-muted">{ti('noFields')}</p>}
            <ol className="space-y-3">
              {fieldRows.fields.map((row, i) => {
                const d = drafts[i] ?? blankField;
                return (
                  <li key={row.id} className="rounded-lg border border-border p-3">
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_160px]">
                      <FormField form={form} name={`fields.${i}.label`} label={ti('labelN', { n: i + 1 })} required>
                        {(f) => <Input maxLength={120} {...f} />}
                      </FormField>
                      <FormField form={form} name={`fields.${i}.type`} label={ti('type')}>
                        {(f) => (
                          <Select {...f}>
                            {FIELD_TYPES.map((ft) => <option key={ft.value} value={ft.value}>{ti(`fieldTypes.${ft.value}`)}</option>)}
                          </Select>
                        )}
                      </FormField>
                    </div>
                    {d.type === 'select' && (
                      <FormField form={form} name={`fields.${i}.options`} label={ti('optionsLabel')} className="mt-3">
                        {(f) => <Textarea rows={3} {...f} />}
                      </FormField>
                    )}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={d.required}
                          onCheckedChange={(v) => form.setValue(`fields.${i}.required`, v === true, { shouldDirty: true })}
                          aria-label={ti('fieldRequired', { label: d.label || ti('fieldFallback') })}
                        />
                        {ti('required')}
                      </label>
                      <div className="flex gap-1">
                        <Button type="button" size="icon" variant="ghost" aria-label={ti('moveUp')} disabled={i === 0} onClick={() => fieldRows.move(i, i - 1)}><ArrowUp className="h-3.5 w-3.5" aria-hidden /></Button>
                        <Button type="button" size="icon" variant="ghost" aria-label={ti('moveDown')} disabled={i === fieldRows.fields.length - 1} onClick={() => fieldRows.move(i, i + 1)}><ArrowDown className="h-3.5 w-3.5" aria-hidden /></Button>
                        <Button type="button" size="icon" variant="ghost" aria-label={ti('removeField')} onClick={() => fieldRows.remove(i)}><Trash2 className="h-3.5 w-3.5" aria-hidden /></Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </fieldset>

          <FormRootError form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <SubmitButton form={form}>{ti('saveType')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

// ───────────── routing rules ─────────────

// Mirrors CreateIntakeRuleSchema / IntakeConditionSchema. Condition rows with no field are dropped on save.
const conditionSchema = z.object({
  field: z.string().trim().max(120),
  op: z.enum(INTAKE_CONDITION_OPS),
  value: z.string(),
}).superRefine((c, ctx) => {
  if (!c.field) return;
  if (c.op === 'gt' || c.op === 'lt') {
    if (!c.value.trim() || !Number.isFinite(Number(c.value))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['value'], message: 'validation.number' });
  } else if (c.op === 'in') {
    const items = c.value.split(',').map((s) => s.trim()).filter(Boolean);
    if (items.length > 50) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'array', maximum: 50, inclusive: true, path: ['value'] });
    else if (items.some((s) => s.length > 200)) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'string', maximum: 200, inclusive: true, path: ['value'] });
  } else if (c.value.trim().length > 500) {
    ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'string', maximum: 500, inclusive: true, path: ['value'] });
  }
});

const ruleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  typeId: z.string(),
  priority: intText(0, 10_000, true),
  active: z.boolean(),
  conditions: z.array(conditionSchema).max(10),
  assigneeId: z.string(),
  reviewerId: z.string(),
  setPriority: z.union([z.literal(''), z.enum(INTAKE_PRIORITIES)]),
  routeKind: z.union([z.literal(''), z.enum(INTAKE_ROUTE_KINDS)]),
  escalateTo: z.array(z.string()).max(10),
});
type RuleForm = z.input<typeof ruleSchema>;
type ConditionForm = RuleForm['conditions'][number];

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
    if (!(await confirmAsync(ti('deleteRuleConfirm', { name: r.name })))) return;
    try {
      await api.del(`/intake/rules/${r.id}`);
      toast.success(ti('ruleDeleted'));
      await qc.invalidateQueries({ queryKey: ['intake', 'rules'] });
    } catch (e) {
      toast.error(errText(e, ti));
    }
  };

  return (
    <SettingsSection title={ti('rulesTitle')} description={ti('rulesDescription')} actions={<><Button size="sm" onClick={() => setEditing('new')}><Plus className="h-3.5 w-3.5" aria-hidden />{ti('newRule')}</Button></>}>
    <Card className="p-4">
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
    </SettingsSection>
  );
}

function RuleDialog({
  rule, types, members, onClose,
}: { rule: IntakeRuleDTO | null; types: IntakeTypeDTO[]; members: Array<{ id: string; name: string }>; onClose: () => void }) {
  const ti = useTranslations('settingsL.intake');
  const tc = useTranslations('common');
  const tv = useTranslations('validation') as unknown as (key: string) => string;
  const qc = useQueryClient();
  const form = useZodForm(ruleSchema, { defaultValues: rule ? ruleToForm(rule) : blankRule() });
  const condRows = useFieldArray({ control: form.control, name: 'conditions' });
  const [typeId, active, escalateTo, conditions] = form.watch(['typeId', 'active', 'escalateTo', 'conditions']);
  const fieldOptions = ['type', 'priority', 'title', 'requester.email', 'requester.domain'];
  const typeFields = types.find((t) => t.id === typeId)?.fields ?? [];

  async function save(v: z.output<typeof ruleSchema>) {
    const kept = v.conditions.filter((c) => c.field);
    const body = {
      name: v.name,
      typeId: v.typeId || null,
      priority: Number(v.priority),
      active: v.active,
      conditions: kept.map((c) => ({ field: c.field, op: c.op, value: conditionValue(c) })),
      action: {
        assigneeId: v.assigneeId || null,
        reviewerId: v.reviewerId || null,
        ...(v.setPriority ? { priority: v.setPriority } : {}),
        ...(v.routeKind ? { route: { kind: v.routeKind } } : {}),
        escalateTo: v.escalateTo,
      },
    };
    try {
      if (rule) await api.patch(`/intake/rules/${rule.id}`, body);
      else await api.post('/intake/rules', body);
      toast.success(rule ? ti('ruleSaved') : ti('ruleCreated'));
      await qc.invalidateQueries({ queryKey: ['intake', 'rules'] });
      onClose();
    } catch (e) {
      form.setError('root', { message: errText(e, ti) });
    }
  }

  const condError = (i: number) => {
    const e = form.formState.errors.conditions?.[i];
    return translateMessage(e?.field?.message ?? e?.value?.message, tv);
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent title={rule ? ti('editTitle', { name: rule.name }) : ti('newRoutingRule')} className="max-w-2xl">
        <Form form={form} className="space-y-5" onSubmit={save}>
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField form={form} name="name" label={ti('name')} className="sm:col-span-2" required>
              {(f) => <Input maxLength={120} {...f} />}
            </FormField>
            <FormField form={form} name="priority" label={ti('priority')} hint={ti('priorityHint')} required>
              {(f) => <Input type="number" min={0} {...f} />}
            </FormField>
            <FormField form={form} name="typeId" label={ti('appliesTo')}>
              {(f) => (
                <Select {...f}>
                  <option value="">{ti('allTypes')}</option>
                  {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              )}
            </FormField>
            <div className="flex items-center justify-between gap-3 self-end">
              <Label htmlFor="rule-active" className="text-sm text-fg">{ti('active')}</Label>
              <Switch id="rule-active" checked={active} onCheckedChange={(v) => form.setValue('active', v, { shouldDirty: true })} />
            </div>
          </div>

          <fieldset className="space-y-3 rounded-lg border border-border p-4">
            <legend className="px-1 text-sm font-medium">{ti('whenAll')}</legend>
            {condRows.fields.length === 0 && <p className="text-xs text-fg-muted">{ti('noConditions')}</p>}
            {condRows.fields.map((row, i) => {
              const message = condError(i);
              const op = conditions[i]?.op;
              return (
                <div key={row.id} className="space-y-1">
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1.2fr)_150px_minmax(0,1fr)_auto]">
                    <Input
                      aria-label={ti('conditionField', { n: i + 1 })}
                      list={`rule-fields-${i}`}
                      maxLength={120}
                      placeholder={ti('conditionFieldPlaceholder')}
                      aria-invalid={form.formState.errors.conditions?.[i]?.field ? true : undefined}
                      {...form.register(`conditions.${i}.field`)}
                    />
                    <datalist id={`rule-fields-${i}`}>
                      {[...fieldOptions, ...typeFields.map((f) => `answers.${f.key}`)].map((o) => <option key={o} value={o} />)}
                    </datalist>
                    <Select aria-label={ti('conditionOperator', { n: i + 1 })} {...form.register(`conditions.${i}.op`)}>
                      {OPS.map((o) => <option key={o.value} value={o.value}>{ti(`ops.${o.value}`)}</option>)}
                    </Select>
                    <Input
                      aria-label={ti('conditionValue', { n: i + 1 })}
                      placeholder={op === 'in' ? ti('commaSeparated') : ti('value')}
                      aria-invalid={form.formState.errors.conditions?.[i]?.value ? true : undefined}
                      {...form.register(`conditions.${i}.value`)}
                    />
                    <Button type="button" size="icon" variant="ghost" aria-label={ti('removeCondition', { n: i + 1 })} onClick={() => condRows.remove(i)}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  </div>
                  {message && <p role="alert" className="text-xs text-negative">{message}</p>}
                </div>
              );
            })}
            <Button
              type="button" size="sm" variant="secondary" disabled={condRows.fields.length >= 10}
              onClick={() => condRows.append({ field: 'requester.domain', op: 'equals', value: '' })}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />{ti('addCondition')}
            </Button>
          </fieldset>

          <fieldset className="grid gap-4 rounded-lg border border-border p-4 sm:grid-cols-2">
            <legend className="px-1 text-sm font-medium">{ti('then')}</legend>
            <FormField form={form} name="assigneeId" label={ti('assignTo')}>
              {(f) => (
                <Select {...f}>
                  <option value="">{ti('leaveAsIs')}</option>
                  {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </Select>
              )}
            </FormField>
            <FormField form={form} name="reviewerId" label={ti('reviewer')}>
              {(f) => (
                <Select {...f}>
                  <option value="">{ti('leaveAsIs')}</option>
                  {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </Select>
              )}
            </FormField>
            <FormField form={form} name="setPriority" label={ti('setPriority')}>
              {(f) => (
                <Select {...f}>
                  <option value="">{ti('leaveAsIs')}</option>
                  {INTAKE_PRIORITIES.map((p: IntakePriorityLevel) => <option key={p} value={p}>{ti(`priorities.${p}`)}</option>)}
                </Select>
              )}
            </FormField>
            <FormField form={form} name="routeKind" label={ti('routeTo')} hint={ti('routeToHint')}>
              {(f) => (
                <Select {...f}>
                  <option value="">{ti('leaveAsIs')}</option>
                  <option value="lawyer">{ti('routes.lawyer')}</option>
                  <option value="agent">{ti('routes.agent')}</option>
                  <option value="contract_review">{ti('routes.contract_review')}</option>
                </Select>
              )}
            </FormField>
            <fieldset className="sm:col-span-2">
              <legend className="mb-1.5 text-xs font-medium text-fg-muted">{ti('alsoEscalate')}</legend>
              <div className="flex flex-wrap gap-3">
                {members.map((m) => (
                  <label key={m.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={escalateTo.includes(m.id)}
                      onCheckedChange={(v) => form.setValue('escalateTo', v === true ? [...escalateTo, m.id] : escalateTo.filter((x) => x !== m.id), { shouldDirty: true, shouldValidate: form.formState.isSubmitted })}
                    />
                    {m.name}
                  </label>
                ))}
              </div>
              {form.formState.errors.escalateTo && <p role="alert" className="mt-1.5 text-xs text-negative">{translateMessage(form.formState.errors.escalateTo.message, tv)}</p>}
            </fieldset>
          </fieldset>

          <FormRootError form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <SubmitButton form={form}>{ti('saveRule')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
