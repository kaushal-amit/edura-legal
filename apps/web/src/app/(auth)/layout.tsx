import { FileSearch, ShieldCheck, Table2 } from 'lucide-react';
import { getTranslations } from 'next-intl/server';

const POINTS = [
  { key: 'cited', icon: FileSearch },
  { key: 'scale', icon: Table2 },
  { key: 'governed', icon: ShieldCheck },
] as const;

// Phase 9: editorial split layout. Left: warm paper panel with a serif headline and three quiet points.
// Right: the form, centred, with 40px fields and an ink primary button.
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getTranslations('auth.layout');
  return (
    <div className="grid min-h-full bg-surface lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <aside className="relative hidden flex-col justify-between overflow-hidden border-r border-border bg-surface-sunken px-14 py-12 lg:flex">
        <div className="font-display text-[22px] font-semibold">Edura <span className="font-normal text-fg-subtle">Legal</span></div>
        <div className="max-w-[460px]">
          <h2 className="font-display text-4xl leading-[1.08] tracking-[-0.025em] text-fg xl:text-[46px]">{t('headline')}</h2>
          <ul className="mt-12 space-y-6 border-t border-border-strong pt-8">
            {POINTS.map(({ key, icon: Icon }) => (
              <li key={key} className="flex gap-4">
                <Icon className="mt-0.5 h-[18px] w-[18px] shrink-0 text-accent" aria-hidden />
                <div>
                  <div className="text-sm font-medium text-fg">{t(`points.${key}.title`)}</div>
                  <p className="mt-1 text-ui leading-relaxed text-fg-muted">{t(`points.${key}.body`)}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="max-w-[460px] text-xs leading-relaxed text-fg-subtle">{t('disclaimer')}</p>
      </aside>
      <main className="flex items-center justify-center px-5 py-12 sm:px-8">
        <div className="w-full max-w-[380px] [&_input:not([type=checkbox]):not([type=radio])]:h-10 [&_input:not([type=checkbox]):not([type=radio])]:text-sm">
          <div className="mb-10 font-display text-[22px] font-semibold lg:hidden">Edura <span className="font-normal text-fg-subtle">Legal</span></div>
          {children}
        </div>
      </main>
    </div>
  );
}
