'use client';
/**
 * Last-resort error page: shown only when the root layout itself fails (so translations, fonts and the design system
 * may be unavailable). It renders its own <html>/<body> with inline styles and plain English plus a retry, per the
 * Next.js contract. Page-level errors are handled by app/(app)/error.tsx inside the normal app shell.
 */
import { useEffect } from 'react';

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#F7F6F3', color: '#16161A', fontFamily: 'system-ui, -apple-system, Segoe UI, sans-serif' }}>
        <main style={{ maxWidth: 420, padding: 24, textAlign: 'center' }}>
          <h1 style={{ fontSize: 22, fontWeight: 600, margin: '0 0 8px' }}>Edura could not load</h1>
          <p style={{ fontSize: 14, lineHeight: 1.5, color: '#57544E', margin: '0 0 20px' }}>
            Something went wrong while starting the app. Try again; if it keeps happening, contact your administrator.
            {error.digest ? <><br /><span style={{ fontSize: 12, color: '#8B877E' }}>Reference: {error.digest}</span></> : null}
          </p>
          <button type="button" onClick={reset} style={{ height: 36, padding: '0 16px', borderRadius: 6, border: 0, background: '#16161A', color: '#fff', fontSize: 14, cursor: 'pointer' }}>
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
