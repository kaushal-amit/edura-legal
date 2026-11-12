'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import Placeholder from '@tiptap/extension-placeholder';
import { marked } from 'marked';
import TurndownService from 'turndown';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Bold, ChevronDown, Copy, Download, Heading1, Heading2, Heading3, Highlighter, Italic, List, ListOrdered, Quote,
  Redo2, RotateCcw, Underline as UnderlineIcon, Undo2, X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button, Menu, MenuContent, MenuItem, MenuTrigger, Spinner, Tooltip } from '@/components/ui';
import './draft.css';

export interface DraftEditorProps {
  threadId: string;
  /** Persisted assistant message id; absent while the draft is still streaming. */
  messageId?: string;
  title: string;
  markdown: string;
  streaming?: boolean;
  onClose(): void;
  className?: string;
}

function toHtml(markdown: string): string {
  const cleaned = markdown.replace(/\[\[c:(\d+)\]\]/g, '[$1]').replace(/\[\[?(c(:\d*\]?)?)?$/, '');
  return marked.parse(cleaned, { async: false, gfm: true }) as string;
}

const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', emDelimiter: '*' });

/** Editor HTML -> markdown, restoring "[n]" citation references to [[c:n]] markers. */
function toMarkdown(html: string): string {
  return turndown.turndown(html).replace(/\\?\[(\d+)\\?\]/g, '[[c:$1]]');
}

export function DraftEditor({ threadId, messageId, title, markdown, streaming, onClose, className }: DraftEditorProps) {
  const t = useTranslations('docViewer.draft');
  const original = useMemo(() => toHtml(markdown), [markdown]);
  const [edited, setEdited] = useState(false);
  const applying = useRef(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const qc = useQueryClient();

  async function persist(html: string) {
    const id = idRef.current;
    if (!id) return;
    setSaveState('saving');
    try {
      await api.patch(`/threads/${threadId}/messages/${id}/draft`, { draft: toMarkdown(html) });
      setSaveState('saved');
      void qc.invalidateQueries({ queryKey: ['thread', threadId] });
    } catch {
      setSaveState('error');
    }
  }
  const idRef = useRef(messageId);
  idRef.current = messageId;

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit,
      Underline,
      Highlight,
      Placeholder.configure({ placeholder: t('placeholder') }),
    ],
    editable: !streaming,
    editorProps: { attributes: { class: 'prose-edura draft-doc min-h-full focus:outline-none', 'aria-label': t('draftDocument') } },
    onUpdate: ({ editor: e }) => {
      if (applying.current || !idRef.current) return;
      setEdited(true);
      const html = e.getHTML();
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => { saveTimer.current = null; void persist(html); }, 1200);
    },
  });

  // Load the saved draft whenever the source changes (skip while the user has unsaved edits in flight).
  useEffect(() => {
    if (!editor || saveTimer.current) return;
    if (!streaming && editor.isFocused && edited) return;
    applying.current = true;
    editor.commands.setContent(original, false);
    applying.current = false;
  }, [editor, original, messageId, streaming]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  useEffect(() => { editor?.setEditable(!streaming); }, [editor, streaming]);

  function reset() {
    if (!editor) return;
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    applying.current = true;
    editor.commands.setContent(original, false);
    applying.current = false;
    setEdited(false);
  }

  async function copy() {
    if (!editor) return;
    try {
      const html = editor.getHTML();
      const plain = editor.getText({ blockSeparator: '\n\n' });
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([plain], { type: 'text/plain' }) })]);
      } else {
        await navigator.clipboard.writeText(plain);
      }
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  }

  const exportHref = (withCitations: boolean) =>
    api.url(`/threads/${threadId}/export?${messageId ? `messageId=${encodeURIComponent(messageId)}&` : ''}citations=${withCitations ? 1 : 0}`);

  return (
    <section aria-label={t('editor')} className={cn('flex h-full w-full min-w-0 flex-col border-l border-border bg-surface', className)}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border pl-4 pr-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium">{title || t('draft')}</div>
        </div>
        {streaming && <span className="flex items-center gap-1.5 text-xs text-fg-subtle"><Spinner className="h-3.5 w-3.5" /> {t('drafting')}</span>}
        {edited && !streaming && (
          <Tooltip content={t('resetHint')}>
            <Button variant="ghost" size="sm" onClick={reset}><RotateCcw className="h-3.5 w-3.5" /> {t('reset')}</Button>
          </Tooltip>
        )}
        <Tooltip content={t('copyWithFormatting')}>
          <Button variant="ghost" size="icon" onClick={copy} aria-label={t('copyDraft')} disabled={!editor}><Copy className="h-4 w-4" /></Button>
        </Tooltip>
        <Menu>
          <MenuTrigger asChild>
            <Button variant="outline" size="sm" disabled={streaming || !messageId}>
              <Download className="h-3.5 w-3.5" /> {t('export')} <ChevronDown className="h-3 w-3 opacity-60" />
            </Button>
          </MenuTrigger>
          <MenuContent align="end" className="w-60">
            <MenuItem asChild><a href={exportHref(true)} download>{t('wordWithCitations')}</a></MenuItem>
            <MenuItem asChild><a href={exportHref(false)} download>{t('wordWithoutCitations')}</a></MenuItem>
          </MenuContent>
        </Menu>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('close')}><X className="h-4 w-4" /></Button>
      </header>

      <Toolbar editor={editor} disabled={Boolean(streaming)} />

      {edited && !streaming && saveState !== 'idle' && (
        <div className={cn('shrink-0 border-b border-border px-4 py-1.5 text-xs', saveState === 'error' ? 'bg-negative-soft text-negative' : 'bg-surface-2 text-fg-muted')}>
          {saveState === 'saving' && t('saving')}
          {saveState === 'saved' && t('saved')}
          {saveState === 'error' && t('saveError')}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto bg-bg px-3 py-4 sm:px-6 sm:py-6">
        <div className="mx-auto min-h-full max-w-[760px] rounded-md border border-border bg-surface px-6 py-8 shadow-card sm:px-12 sm:py-12">
          <EditorContent editor={editor} />
        </div>
      </div>
    </section>
  );
}

function Toolbar({ editor, disabled }: { editor: Editor | null; disabled: boolean }) {
  const t = useTranslations('docViewer.draft');
  // Re-render on selection/transaction so active states stay current.
  const [, force] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const bump = () => force((n) => n + 1);
    editor.on('transaction', bump);
    return () => { editor.off('transaction', bump); };
  }, [editor]);

  const btn = (label: string, icon: React.ReactNode, active: boolean, run: () => void, off = false) => (
    <Tooltip key={label} content={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled || !editor || off}
        onMouseDown={(e) => e.preventDefault()}
        onClick={run}
        className={cn(
          'flex h-7 w-7 items-center justify-center rounded text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-40',
          active && 'bg-surface-3 text-fg',
        )}
      >
        {icon}
      </button>
    </Tooltip>
  );
  const is = (name: string, attrs?: Record<string, unknown>) => Boolean(editor?.isActive(name, attrs));
  const chain = () => editor!.chain().focus();
  const sep = <span className="mx-1 h-4 w-px shrink-0 bg-border" />;
  const ic = 'h-3.5 w-3.5';

  return (
    <div role="toolbar" aria-label={t('formatting')} className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border px-3 py-1">
      {btn(t('undo'), <Undo2 className={ic} />, false, () => chain().undo().run(), !editor?.can().undo())}
      {btn(t('redo'), <Redo2 className={ic} />, false, () => chain().redo().run(), !editor?.can().redo())}
      {sep}
      {btn(t('heading1'), <Heading1 className={ic} />, is('heading', { level: 1 }), () => chain().toggleHeading({ level: 1 }).run())}
      {btn(t('heading2'), <Heading2 className={ic} />, is('heading', { level: 2 }), () => chain().toggleHeading({ level: 2 }).run())}
      {btn(t('heading3'), <Heading3 className={ic} />, is('heading', { level: 3 }), () => chain().toggleHeading({ level: 3 }).run())}
      {sep}
      {btn(t('bold'), <Bold className={ic} />, is('bold'), () => chain().toggleBold().run())}
      {btn(t('italic'), <Italic className={ic} />, is('italic'), () => chain().toggleItalic().run())}
      {btn(t('underline'), <UnderlineIcon className={ic} />, is('underline'), () => chain().toggleUnderline().run())}
      {btn(t('highlight'), <Highlighter className={ic} />, is('highlight'), () => chain().toggleHighlight().run())}
      {sep}
      {btn(t('bulletedList'), <List className={ic} />, is('bulletList'), () => chain().toggleBulletList().run())}
      {btn(t('numberedList'), <ListOrdered className={ic} />, is('orderedList'), () => chain().toggleOrderedList().run())}
      {btn(t('quote'), <Quote className={ic} />, is('blockquote'), () => chain().toggleBlockquote().run())}
    </div>
  );
}
