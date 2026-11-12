'use client';
/** Phase 8 — F: the workflow builder's retry policy fields and its "edit / improve this workflow" assistant. */
import { useTranslations } from 'next-intl';
import { DEFAULT_RETRY_POLICY, type RetryPolicy, type WorkflowDTO } from '@edura/shared';
import { Input } from '@/components/ui';
import { Check, Field } from '@/components/vault/shared';
import { ProposalAssistant } from './ProposalView';

export function RetryPolicyFields({ value, onChange }: { value: RetryPolicy | undefined; onChange: (v: RetryPolicy | undefined) => void }) {
  const t = useTranslations('workflowsP8.retry');
  const v = value ?? DEFAULT_RETRY_POLICY;
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-xs font-medium text-fg-muted">
        <Check checked={!!value} onChange={(e) => onChange(e.target.checked ? { ...DEFAULT_RETRY_POLICY } : undefined)} />{t('custom')}
      </label>
      {value ? (
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('attempts')}><Input type="number" min={1} max={6} value={v.maxAttempts} onChange={(e) => onChange({ ...v, maxAttempts: Math.min(6, Math.max(1, Number(e.target.value) || 1)) })} /></Field>
          <Field label={t('backoff')}><Input type="number" min={0} max={120} value={Math.round(v.backoffMs / 1000)} onChange={(e) => onChange({ ...v, backoffMs: Math.min(120_000, Math.max(0, (Number(e.target.value) || 0) * 1000)) })} /></Field>
        </div>
      ) : (
        <p className="text-xs text-fg-subtle">{t('default', { attempts: DEFAULT_RETRY_POLICY.maxAttempts, seconds: DEFAULT_RETRY_POLICY.backoffMs / 1000 })}</p>
      )}
    </div>
  );
}

export function WorkflowAssistant({ workflow, dirty, onAccepted }: { workflow: WorkflowDTO; dirty: boolean; onAccepted: (w: WorkflowDTO) => void }) {
  const t = useTranslations('workflowsP8.assistant');
  return (
    <ProposalAssistant<{ workflow: WorkflowDTO }>
      title={t('workflowTitle')}
      listPath={`/workflows/${workflow.id}/proposals`}
      createPath={`/workflows/${workflow.id}/proposals`}
      decidePath="/workflow-proposals"
      queryKey={['workflow-proposals', workflow.id]}
      dirty={dirty}
      onAccepted={(r) => onAccepted(r.workflow)}
    />
  );
}
