import { FileSearch, ShieldCheck, Table2 } from 'lucide-react';
import { getTranslations } from 'next-intl/server';

const POINTS = [
  { key: 'cited', icon: FileSearch },
  { key: 'scale', icon: Table2 },
  { key: 'governed', icon: ShieldCheck },
] as const;

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getTranslations('auth.layout');
  return (
    <div className="grid min-h-full lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="hidden flex-col justify-between border-r border-border bg-surface px-12 py-10 lg:flex">
        <div className="font-display text-2xl">Edura <span className="text-fg-subtle">Legal</span></div>
        <div className="max-w-md">
          <h2 className="font-display text-[34px]">{t('headline')}</h2>
          <ul className="mt-8 space-y-5">
            {POINTS.map(({ key, icon: Icon }) => (
              <li key={key} className="flex gap-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                  <Icon className="h-4 w-4" />
                </span>
                <div>
                  <div className="text-sm font-medium">{t(`points.${key}.title`)}</div>
                  <p className="mt-0.5 text-[13px] leading-relaxed text-fg-muted">{t(`points.${key}.body`)}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-fg-subtle">{t('disclaimer')}</p>
      </aside>
      <main className="flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-sm">
          <div className="mb-8 font-display text-2xl lg:hidden">Edura <span className="text-fg-subtle">Legal</span></div>
          {children}
        </div>
      </main>
    </div>
  );
}
