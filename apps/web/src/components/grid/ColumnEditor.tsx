'use client';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { GRID_COLUMN_TYPES, type GridColumnInput, type GridColumnType } from '@edura/shared';
import { Button, Input, Textarea } from '@/components/ui';
import { Field, Select } from '@/components/vault/shared';
import { ManualColumnHint, SuggestTypeButton } from '@/components/grid-p7/SuggestType';
import { ImproveQuestionButton } from '@/components/grid-p8/ImproveQuestion'; // Phase 8 — G

export const COLUMN_TYPE_LABELS: Record<GridColumnType, string> = {
  text: 'Text',
  yes_no: 'Yes / No',
  date: 'Date',
  number: 'Number',
  currency: 'Currency',
  classification: 'Classification',
  list: 'List',
  // Phase 7 — B
  duration: 'Duration',
  verbatim: 'Exact quote',
  manual: 'Manual input',
};

export const emptyColumn = (): GridColumnInput => ({ title: '', prompt: '', type: 'text' });

export function isColumnValid(c: GridColumnInput): boolean {
  return c.title.trim().length > 0 && (c.type === 'manual' || c.prompt.trim().length > 0);
}

/** Trim and drop empty classification options before sending to the API. */
export function cleanColumn(c: GridColumnInput): GridColumnInput {
  const options = c.type === 'classification' ? (c.options ?? []).map((o) => o.trim()).filter(Boolean) : undefined;
  // Manual-input columns have no question for the model; the title doubles as the prompt.
  const prompt = c.type === 'manual' && !c.prompt.trim() ? c.title.trim() : c.prompt.trim();
  return { title: c.title.trim(), prompt, type: c.type, ...(options && options.length ? { options } : {}) };
}

/** Fields for a single column definition. */
export function ColumnFields({ value, onChange, autoFocus }: { value: GridColumnInput; onChange: (c: GridColumnInput) => void; autoFocus?: boolean }) {
  const t = useTranslations('grid.columns');
  const tg = useTranslations('grid');
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[1fr_160px] gap-3">
        <Field label={t('columnTitle')}>
          <Input autoFocus={autoFocus} value={value.title} maxLength={120} onChange={(e) => onChange({ ...value, title: e.target.value })} placeholder={t('titlePlaceholder')} />
        </Field>
        <Field label={t('answerType')}>
          <Select value={value.type} onChange={(e) => onChange({ ...value, type: e.target.value as GridColumnType })}>
            {GRID_COLUMN_TYPES.map((k) => <option key={k} value={k}>{tg(`columnType.${k}`)}</option>)}
          </Select>
        </Field>
      </div>
      {value.type === 'manual' ? (
        <ManualColumnHint />
      ) : (
        <>
          <Field label={t('questionLabel')}>
            <Textarea value={value.prompt} maxLength={4000} onChange={(e) => onChange({ ...value, prompt: e.target.value })} placeholder={t('questionPlaceholder')} className="min-h-16" />
          </Field>
          <div className="flex justify-end gap-1">{/* Phase 8 — G: Improve-prompt for the question */}
            <ImproveQuestionButton value={value} onChange={onChange} />
            <SuggestTypeButton value={value} onChange={onChange} />
          </div>
        </>
      )}
      {value.type === 'classification' && (
        <Field label={t('allowedValues')} hint={t('allowedValuesHint')}>
          <Input
            value={(value.options ?? []).join(', ')}
            onChange={(e) => onChange({ ...value, options: e.target.value.split(',').map((s) => s.replace(/^\s+/, '')) })}
            placeholder={t('optionsPlaceholder')}
          />
        </Field>
      )}
    </div>
  );
}

/** Editable ordered list of columns (new grid, workflow grid step). */
export function ColumnListEditor({ columns, onChange }: { columns: GridColumnInput[]; onChange: (c: GridColumnInput[]) => void }) {
  const t = useTranslations('grid.columns');
  const set = (i: number, c: GridColumnInput) => onChange(columns.map((x, j) => (j === i ? c : x)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= columns.length) return;
    const next = [...columns];
    [next[i], next[j]] = [next[j]!, next[i]!];
    onChange(next);
  };
  return (
    <div className="space-y-2">
      {columns.map((c, i) => (
        <div key={i} className="rounded-[var(--radius)] border border-border bg-surface p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('columnN', { n: i + 1 })}</span>
            <div className="flex items-center gap-0.5">
              <IconBtn label={t('moveUp')} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label={t('moveDown')} disabled={i === columns.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label={t('removeColumn')} onClick={() => onChange(columns.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
            </div>
          </div>
          <ColumnFields value={c} onChange={(v) => set(i, v)} />
        </div>
      ))}
      <Button type="button" variant="secondary" size="sm" onClick={() => onChange([...columns, emptyColumn()])}>
        <Plus className="h-3.5 w-3.5" />{t('addColumn')}
      </Button>
    </div>
  );
}

export function IconBtn({ label, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-40"
      {...props}
    >
      {children}
    </button>
  );
}
