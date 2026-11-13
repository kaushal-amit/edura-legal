'use client';
// Phase 13 — A1: workflows pinned for the whole workspace (starter packs pin a few built-ins). A pin button for the
// workflow cards, and a starter prompt on the Workflows page while the workspace has nothing of its own yet.
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Pin, PinOff } from 'lucide-react';
import type { WorkflowDTO, WorkflowPinDTO } from '@edura/shared';
import { useActivation, useToggleWorkflowPin, workflowPinsQuery } from '@/lib/activation';
import { Button, Card, Tooltip } from '@/components/ui';
import { StarterPackAction } from './StarterPacks';

export function useWorkflowPins(enabled = true) {
  return useQuery({ ...workflowPinsQuery(), enabled });
}

/** Pinned workflows, in pin order (pins of workflows the person cannot see are left out). */
export function pinnedWorkflows(list: WorkflowDTO[] | undefined, pins: WorkflowPinDTO[] | undefined): WorkflowDTO[] {
  if (!list || !pins?.length) return [];
  const byId = new Map(list.map((w) => [w.id, w]));
  return pins.map((p) => byId.get(p.workflowId)).filter((w): w is WorkflowDTO => !!w);
}

export function PinButton({ workflow, pinned, className }: { workflow: WorkflowDTO; pinned: boolean; className?: string }) {
  const t = useTranslations('activationP13.pins');
  const toggle = useToggleWorkflowPin();
  const label = t(pinned ? 'unpinNamed' : 'pinNamed', { name: workflow.name });
  return (
    <Tooltip content={t(pinned ? 'unpin' : 'pin')}>
      <Button variant="ghost" size="icon-sm" aria-label={label} aria-pressed={pinned} className={className}
        onClick={(e) => { e.preventDefault(); toggle.mutate({ id: workflow.id, pinned: !pinned }); }}>
        {pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
      </Button>
    </Tooltip>
  );
}

/** Shown above the library while the workspace has no pins and no workflows of its own (owners and admins). */
export function WorkflowStarter({ workflows, pins }: { workflows: WorkflowDTO[] | undefined; pins: WorkflowPinDTO[] | undefined }) {
  const t = useTranslations('activationP13.pins');
  const a = useActivation().data;
  if (!a?.canManagePacks || a.packs.some((p) => p.loaded) || !workflows || !pins || pins.length || workflows.some((w) => !w.system)) return null;
  return (
    <Card className="mb-6 px-4 py-5 text-center sm:px-6">
      <p className="font-display text-lg text-fg">{t('starterTitle')}</p>
      <p className="mx-auto mt-1 max-w-md text-ui leading-relaxed text-fg-muted">{t('starterBody')}</p>
      <div className="mt-3"><StarterPackAction area="workflows" /></div>
    </Card>
  );
}
