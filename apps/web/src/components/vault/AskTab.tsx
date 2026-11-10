'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import type { ProjectDTO, QueryContext, SendMessageInput, ThreadDetailDTO } from '@edura/shared';
import { PromptBox } from '@/components/assist/PromptBox';
import { api } from '@/lib/api';
import { threadUrlWithPrompt } from '@/lib/assist';
import { errMsg } from './shared';

const SUGGESTIONS = [
  'Summarise the key commercial terms across these documents.',
  'Which documents contain a change-of-control or assignment restriction?',
  'List every termination right and the notice period that applies.',
  'Draft a chronology of the key dates mentioned in these documents.',
];

/**
 * Ask tab: a PromptBox scoped to the project. Creates a thread, then hands the first
 * message to the thread page as `/t/<id>?send=1` (prompt passed via sessionStorage);
 * the thread page sends it and strips the parameter.
 */
export function AskTab({ project }: { project: ProjectDTO }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const defaultContext: QueryContext = { sources: [], projectIds: [project.id], fileIds: [] };

  async function submit(input: SendMessageInput) {
    if (busy) return;
    setBusy(true);
    try {
      const thread = await api.post<ThreadDetailDTO>('/threads', {});
      router.push(threadUrlWithPrompt(thread.id, input));
    } catch (e) {
      toast.error(errMsg(e, 'Could not start the thread'));
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col px-8 py-12">
      <h2 className="font-display text-2xl">Ask {project.name}</h2>
      <p className="mb-5 mt-1.5 text-sm text-fg-muted">
        Answers draw on the {project.readyCount} processed document{project.readyCount === 1 ? '' : 's'} in this project and cite the passages they rely on.
      </p>
      <PromptBox onSubmit={submit} defaultContext={defaultContext} placeholder="Ask a question about the documents in this project…" busy={busy} />
      <div className="mt-6">
        <div className="mb-2 text-xs font-medium uppercase tracking-wide text-fg-subtle">Try asking</div>
        <ul className="grid grid-cols-2 gap-2">
          {SUGGESTIONS.map((s) => (
            <li key={s}>
              <button
                type="button"
                disabled={busy}
                onClick={() => submit({ content: s, context: defaultContext, mode: 'auto' })}
                className="h-full w-full rounded-[var(--radius)] border border-border bg-surface px-3 py-2.5 text-left text-[13px] text-fg-muted transition-colors hover:border-border-strong hover:text-fg disabled:opacity-50"
              >
                {s}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
