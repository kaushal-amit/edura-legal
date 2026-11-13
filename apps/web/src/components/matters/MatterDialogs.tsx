'use client';
// Phase 10: the matter page's edit / add-phase / save-as-template dialogs, as react-hook-form + zod forms.
// Loaded on demand (mounted only while open).
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import type { MatterDetailDTO, ProjectDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, DialogFooter, Input, Select, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { RoleSelect, partyQueryKey, usePartyContext } from '@/components/party/Party'; // Phase 14 — P1

// Same limits as the API (UpdateMatterSchema, CreateMatterPhaseSchema, SaveMatterAsTemplateSchema).
const editSchema = z.object({
  name: z.string().trim().min(1).max(200),
  clientName: z.string().trim().max(200),
  matterNumber: z.string().trim().max(80),
  description: z.string().max(4000),
  projectId: z.string(),
  clientParty: z.string().trim().max(200), // Phase 14 — P1
  ourRole: z.string(),
});
const phaseSchema = z.object({ title: z.string().trim().min(1).max(200) });
const templateSchema = z.object({ name: z.string().trim().min(1).max(200), description: z.string().trim().max(2000) });

export function EditMatterDialog({ open, onOpenChange, matter }: { open: boolean; onOpenChange: (o: boolean) => void; matter: MatterDetailDTO }) {
  const tn = useTranslations('matters.detail');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const tp = useTranslations('partyP14');
  const party = usePartyContext('matter', matter.id); // Phase 14 — P1
  const values = {
    name: matter.name, clientName: matter.clientName, matterNumber: matter.matterNumber ?? '', description: matter.description, projectId: matter.projectId ?? '',
    clientParty: party.data?.own?.name ?? '', ourRole: party.data?.own?.role ?? '',
  };
  const form = useZodForm(editSchema, { defaultValues: values });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });
  useEffect(() => { if (open) form.reset(values); }, [open, party.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: (v: z.output<typeof editSchema>) => api.patch<MatterDetailDTO>('/matters/' + matter.id, {
      name: v.name, clientName: v.clientName, matterNumber: v.matterNumber || null, description: v.description, projectId: v.projectId || null,
    }),
    onSuccess: async (d, v) => {
      const own = party.data?.own;
      if ((own?.name ?? '') !== v.clientParty || (own?.role ?? '') !== v.ourRole) {
        const p = await api.put(`/party/matter/${matter.id}`, { name: v.clientParty, role: v.ourRole || null, roleOther: v.ourRole === 'other' ? own?.roleOther ?? '' : '' }).catch(() => null);
        if (p) qc.setQueryData(partyQueryKey('matter', matter.id), p);
        void qc.invalidateQueries({ queryKey: ['party'] });
      }
      qc.setQueryData(['matter', matter.id], d); void qc.invalidateQueries({ queryKey: ['matters'] }); toast.success(tn('matterUpdated')); onOpenChange(false); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tn('editMatter')}>
        <Form form={form} className="flex flex-col gap-3" onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)}>
          <FormField form={form} name="name" label={tn('name')} required>{(f) => <Input maxLength={200} autoFocus {...f} />}</FormField>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FormField form={form} name="clientName" label={tn('client')} className="sm:col-span-2">{(f) => <Input maxLength={200} {...f} />}</FormField>
            <FormField form={form} name="matterNumber" label={tn('matterNumber')}>{(f) => <Input maxLength={80} {...f} />}</FormField>
            <FormField form={form} name="clientParty" label={tp('matterClientParty')} hint={tp('matterClientPartyHint')} className="sm:col-span-2">{(f) => <Input maxLength={200} {...f} />}</FormField>
            <FormField form={form} name="ourRole" label={tp('ourRole')}>{(f) => <RoleSelect {...f} className="w-full" />}</FormField>
          </div>
          <FormField form={form} name="description" label={tn('description')}>{(f) => <Textarea rows={3} maxLength={4000} {...f} />}</FormField>
          <FormField form={form} name="projectId" label={tn('linkedProject')}>
            {(f) => (
              <Select {...f}>
                <option value="">{tn('noProject')}</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                {matter.projectId && !projects.data?.some((p) => p.id === matter.projectId) && <option value={matter.projectId}>{matter.projectName ?? tn('currentProject')}</option>}
              </Select>
            )}
          </FormField>
          <FormRootError form={form} />
          <DialogFooter className="mt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{tc('save')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export function AddPhaseDialog({ open, onOpenChange, matterId }: { open: boolean; onOpenChange: (o: boolean) => void; matterId: string }) {
  const tn = useTranslations('matters.detail');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(phaseSchema, { defaultValues: { title: '' } });
  useEffect(() => { if (open) form.reset({ title: '' }); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const add = useMutation({
    mutationFn: (v: z.output<typeof phaseSchema>) => api.post(`/matters/${matterId}/phases`, v),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['matter', matterId] }); onOpenChange(false); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tn('addPhase')} description={tn('addPhaseDescription')}>
        <Form form={form} className="flex flex-col gap-3" onSubmit={(v) => add.mutateAsync(v).catch(() => undefined)}>
          <FormField form={form} name="title" label={tn('title')} required>{(f) => <Input autoFocus maxLength={200} placeholder={tn('phasePlaceholder')} {...f} />}</FormField>
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={add.isPending}>{tn('addPhase')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export function SaveTemplateDialog({ open, onOpenChange, matter }: { open: boolean; onOpenChange: (o: boolean) => void; matter: MatterDetailDTO }) {
  const tn = useTranslations('matters.detail');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(templateSchema, { defaultValues: { name: '', description: '' } });
  useEffect(() => {
    if (open) form.reset({ name: tn('templateDefaultName', { name: matter.templateName ?? matter.name }), description: '' });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: (v: z.output<typeof templateSchema>) => api.post(`/matters/${matter.id}/save-template`, { name: v.name, description: v.description || undefined }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['matter-templates'] }); toast.success(tn('templateSaved')); onOpenChange(false); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tn('saveAsTemplate')} description={tn('saveTemplateDescription')}>
        <Form form={form} className="flex flex-col gap-3" onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)}>
          <FormField form={form} name="name" label={tn('templateName')} required>{(f) => <Input maxLength={200} autoFocus {...f} />}</FormField>
          <FormField form={form} name="description" label={tn('description')}>{(f) => <Textarea rows={2} maxLength={2000} {...f} />}</FormField>
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{tn('saveTemplate')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
