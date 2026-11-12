'use client';
import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { useTranslations } from 'next-intl';

export function ThemeToggle() {
  const t = useTranslations('site.footer');
  const [theme, setTheme] = useState<'light' | 'dark' | null>(null);
  useEffect(() => { setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'); }, []);
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      aria-label={`${t('theme')}: ${next === 'dark' ? t('themeDark') : t('themeLight')}`}
      onClick={() => {
        document.documentElement.dataset.theme = next;
        try { localStorage.setItem('edura-theme', next); } catch { /* storage blocked */ }
        setTheme(next);
      }}
      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border-strong bg-surface text-fg-muted hover:bg-surface-2 hover:text-fg"
    >
      {theme === 'dark' ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
    </button>
  );
}
