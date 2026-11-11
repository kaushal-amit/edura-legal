import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'Edura add-in',
  description: 'Edura Legal for Word and Outlook',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

const OFFICE_JS = 'https://appsforoffice.microsoft.com/lib/1/hosted/office.js';

/**
 * Layout for the Office task panes and the sign-in dialog. Office.js is loaded here only (never in
 * the main app). office.js replaces history.pushState/replaceState with null in some hosts, which
 * breaks the Next router, so the originals are saved before it loads and restored after.
 * A failed load is flagged on the restore script so the panes can say so (see components/addin/office.ts).
 */
export default function AddinLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        dangerouslySetInnerHTML={{
          __html: 'window.__eduraHistory={push:history.pushState,replace:history.replaceState};',
        }}
      />
      {/* eslint-disable-next-line @next/next/no-sync-scripts */}
      <script src={OFFICE_JS} />
      <script
        dangerouslySetInnerHTML={{
          __html: "(function(){var h=window.__eduraHistory;if(h){if(!history.pushState)history.pushState=h.push;if(!history.replaceState)history.replaceState=h.replace;}if(!window.Office&&document.currentScript)document.currentScript.setAttribute('data-office-failed','1');})();",
        }}
      />
      {children}
    </>
  );
}
