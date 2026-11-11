'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Workflow } from 'lucide-react';
import type { SendMessageInput, ThreadDetailDTO, WorkflowDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { threadUrlWithPrompt, usePromptDraft } from '@/lib/assist';
import { useMe } from '@/lib/hooks';
import { Card, Skeleton } from '@/components/ui';
import { PromptBox } from '@/components/assist/PromptBox';
import { GuestRedirect } from '@/components/spaces/GuestRedirect';
import { AssistQuickLinks } from '@/components/assist-p7/AssistQuickLinks';

const STARTERS = [
  { label: 'Summarise a contract', prompt: 'Summarise the key commercial terms, termination rights and liability caps in the attached agreement. Cite the clause for each point.' },
  { label: 'Compare positions', prompt: 'Compare the indemnification and limitation of liability provisions across the selected documents and flag where they deviate from a market-standard position.' },
  { label: 'Research a question', prompt: 'What are the disclosure obligations for a material cybersecurity incident, and what is the filing deadline? Cite the governing rules.' },
  { label: 'Draft a memo', prompt: 'Draft a short memo to the client explaining the risks identified in the attached documents and recommending next steps.' },
];

function greeting(hour: number): string {
  if (hour < 5) return 'Working late';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export default function AssistHome() {
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const queue = usePromptDraft((s) => s.queue);
  // Hour is read on the client only, so server and client markup agree.
  const [hour, setHour] = useState<number | null>(null);
  useEffect(() => setHour(new Date().getHours()), []);

  // A thread is created early only if the user attaches a file before sending.
  const pendingThread = useRef<Promise<string> | null>(null);
  const ensureThread = () => {
    pendingThread.current ??= api.post<ThreadDetailDTO>('/threads', {}).then((t) => t.id).catch((e) => {
      pendingThread.current = null;
      throw e;
    });
    return pendingThread.current;
  };

  async function submit(input: SendMessageInput) {
    const id = await ensureThread();
    pendingThread.current = null;
    void qc.invalidateQueries({ queryKey: ['threads'] });
    router.push(threadUrlWithPrompt(id, input));
  }

  // Guests (external collaborators) never use Assist: nothing is fetched or shown until the role is known.
  const isGuest = me.data?.role === 'guest';
  const workflows = useQuery({ queryKey: ['workflows'], queryFn: () => api.get<WorkflowDTO[]>('/workflows'), enabled: !!me.data && !isGuest });
  const suggested = (workflows.data ?? []).filter((w) => w.published || w.system).slice(0, 6);
  const firstName = me.data?.user.name.trim().split(/\s+/)[0];
  const readOnly = me.data?.role === 'viewer';

  if (!me.data || isGuest) return <GuestRedirect />;

  return (
    <div className="mx-auto flex w-full max-w-[860px] flex-1 flex-col px-4 pb-12 pt-[9vh] sm:px-8">
      <h1 className="text-center font-display text-[32px] sm:text-[38px]">
        {hour === null ? <span className="invisible">Welcome</span> : <>{greeting(hour)}{firstName ? `, ${firstName}` : ''}</>}
      </h1>
      <p className="mt-2 text-center text-sm text-fg-muted">Ask, draft, or delegate. Every answer is grounded in sources you can open.</p>

      <div className="mt-8">
        {readOnly ? (
          <Card className="px-5 py-4 text-center text-sm text-fg-muted">
            Your role is view-only. You can read threads and projects shared with you from the sidebar.
          </Card>
        ) : (
          <>
            <PromptBox onSubmit={submit} ensureThread={ensureThread} autoFocus />
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              {STARTERS.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => queue(s.prompt)}
                  className="rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
                >
                  {s.label}
                </button>
              ))}
            </div>
            <AssistQuickLinks />
          </>
        )}
      </div>

      {(workflows.isLoading || suggested.length > 0) && (
        <section aria-labelledby="suggested-workflows" className="mt-12">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 id="suggested-workflows" className="text-[13px] font-medium text-fg-muted">Suggested workflows</h2>
            <Link href="/workflows" className="inline-flex items-center gap-1 text-xs font-medium text-fg-muted hover:text-fg">
              Browse all <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {workflows.isLoading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-[104px] rounded-lg" />)}
            {suggested.map((w) => (
              <Link key={w.id} href={`/workflows/${w.id}`} className="group rounded-lg focus-visible:outline-offset-2">
                <Card className="flex h-full flex-col gap-1.5 p-4 transition-colors group-hover:border-border-strong">
                  <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
                    <Workflow className="h-3.5 w-3.5 text-accent" /> {w.category}
                  </div>
                  <div className="text-sm font-medium leading-snug">{w.name}</div>
                  <p className="line-clamp-2 text-xs leading-relaxed text-fg-muted">{w.description}</p>
                </Card>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
