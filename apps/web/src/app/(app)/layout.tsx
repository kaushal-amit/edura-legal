import { AppShell } from '@/components/shell/AppShell';
import { MobileTabBar } from '@/components/pwa/MobileTabBar';
import { PwaRegistrar } from '@/components/pwa/PwaRegistrar';
import { LocaleSync } from '@/i18n/LocaleSync';
import { MatterContextBanner } from '@/components/matters/MatterContextBanner'; // Phase 14 — M

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <AppShell>
        {/* Phones: leave room for the fixed bottom tab bar (3.5rem plus the safe area). */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0">{children}</div>
      </AppShell>
      <MobileTabBar />
      <PwaRegistrar />
      <LocaleSync />
      <MatterContextBanner />
    </>
  );
}
