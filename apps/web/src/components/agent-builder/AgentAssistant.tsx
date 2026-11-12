'use client';
/** Phase 8 — F: "Edit with AI" for a custom agent: conversational edit / improve proposals shown as a diff. */
import { useTranslations } from 'next-intl';
import type { CustomAgentDTO } from '@edura/shared';
import { ProposalAssistant } from '@/components/workflows/ProposalView';

export function AgentAssistant({ agentId, onAccepted }: { agentId: string; onAccepted: (agent: CustomAgentDTO) => void }) {
  const t = useTranslations('workflowsP8.assistant');
  return (
    <div className="max-w-2xl">
      <ProposalAssistant<{ agent: CustomAgentDTO }>
        title={t('agentTitle')}
        listPath={`/agent-builder/agents/${agentId}/proposals`}
        createPath={`/agent-builder/agents/${agentId}/proposals`}
        decidePath="/agent-builder/proposals"
        queryKey={['agent-proposals', agentId]}
        onAccepted={(r) => onAccepted(r.agent)}
      />
    </div>
  );
}
