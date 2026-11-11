'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';
import type { CustomAgentDTO } from '@edura/shared';
import { PageHeader } from '@/components/ui';
import { AgentEditor, type AgentSavePayload } from '@/components/agent-builder/AgentEditor';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';

export default function NewAgentPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const [saving, setSaving] = useState(false);
  const canBuild = me.data ? me.data.role !== 'viewer' && me.data.role !== 'guest' : true;

  async function save(payload: AgentSavePayload) {
    setSaving(true);
    try {
      const { note: _note, ...body } = payload;
      const created = await api.post<CustomAgentDTO>('/agent-builder/agents', body);
      await qc.invalidateQueries({ queryKey: ['agent-builder'] });
      toast.success(`Created @${created.handle}`);
      router.replace(`/agents/builder/${created.id}`);
    } catch (e) {
      toast.error(errorMessage(e));
      setSaving(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="New agent"
        subtitle="Describe the goal and how to judge it, the inputs it needs, what it may read, and the shape of the deliverable."
        actions={<Link href="/agents/builder" className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius)] border border-border px-3 text-sm font-medium text-fg-muted hover:bg-surface-2 hover:text-fg"><ArrowLeft className="h-4 w-4" aria-hidden />All agents</Link>}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8">
          {canBuild
            ? <AgentEditor initial={null} isNew saving={saving} onSave={save} />
            : <p className="text-sm text-fg-muted">Your role is read-only, so you cannot build agents.</p>}
        </div>
      </div>
    </div>
  );
}
