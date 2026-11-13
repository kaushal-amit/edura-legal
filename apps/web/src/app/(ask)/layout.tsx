// Phase 13 — L1: Ask Legal for business colleagues — a branded, signed-in page outside the legal team's app shell.
import { AskLegalShell } from '@/components/ask-legal/AskLegalShell';
import { LocaleSync } from '@/i18n/LocaleSync';

export default function AskLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <AskLegalShell>{children}</AskLegalShell>
      <LocaleSync />
    </>
  );
}
