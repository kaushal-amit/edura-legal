// Phase 11 - B4: the one public layout (marketing, trust and legal pages, /pricing). Signed-out friendly, no app shell.
import type { Metadata } from 'next';
import { SiteHeader } from '@/components/site/SiteHeader';
import { SiteFooter } from '@/components/site/SiteFooter';
import { SITE_ORIGIN } from '@/components/site/meta';

export const metadata: Metadata = { metadataBase: new URL(SITE_ORIGIN) };

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-col bg-bg">
      <SiteHeader />
      <main id="main" className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  );
}
