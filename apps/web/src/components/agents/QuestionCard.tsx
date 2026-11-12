'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import { Button, Card, Textarea } from '@/components/ui';
import { cn } from '@/lib/utils';

/** "Nudge": the agent has paused to ask the user something. */
export function QuestionCard({ question, options, sending, onAnswer }: {
  question: string; options?: string[]; sending?: boolean; onAnswer: (answer: string) => void;
}) {
  const t = useTranslations('agentsL.question');
  const [choice, setChoice] = useState<string | null>(null);
  const [text, setText] = useState('');
  const answer = text.trim() || choice || '';

  return (
    <Card className="border-caution/50 p-4" role="group" aria-label={t('needsInput')}>
      <div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-caution">
        <MessageCircleQuestion className="h-4 w-4" />{t('inputNeeded')}
      </div>
      <p className="whitespace-pre-wrap text-sm text-fg">{question}</p>

      {options && options.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label={t('suggested')}>
          {options.map((o) => (
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={choice === o && !text.trim()}
              onClick={() => { setChoice(o); setText(''); }}
              className={cn(
                'rounded-[var(--radius)] border px-3 py-1.5 text-left text-[13px] transition-colors',
                choice === o && !text.trim() ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg hover:border-border-strong hover:bg-surface-2',
              )}
            >
              {o}
            </button>
          ))}
        </div>
      )}

      <form className="mt-3" onSubmit={(e) => { e.preventDefault(); if (answer) onAnswer(answer); }}>
        <Textarea
          value={text}
          maxLength={10_000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && answer) { e.preventDefault(); onAnswer(answer); } }}
          placeholder={options?.length ? t('orType') : t('typeAnswer')}
          aria-label={t('yourAnswer')}
          className="min-h-16"
        />
        <div className="mt-2 flex items-center justify-between">
          <span className="text-xs text-fg-subtle">{t('continues')}</span>
          <Button type="submit" size="sm" loading={sending} disabled={!answer}>{t('send')}</Button>
        </div>
      </form>
    </Card>
  );
}
