import type { Metadata } from 'next';

/** Public origin for canonical and Open Graph URLs. */
export const SITE_ORIGIN = (process.env.WEB_ORIGIN ?? process.env.NEXT_PUBLIC_WEB_ORIGIN ?? 'http://localhost:3000').replace(/\/$/, '');

export function pageMeta(title: string, description: string, path: string): Metadata {
  return {
    title: `${title} | Edura Legal`,
    description,
    alternates: { canonical: path },
    openGraph: { title, description, url: path, siteName: 'Edura Legal', type: 'website', images: [{ url: '/og.png', width: 1200, height: 630, alt: 'Edura Legal' }] },
    twitter: { card: 'summary_large_image', title, description, images: ['/og.png'] },
  };
}
