import type { MetadataRoute } from 'next';
import { LEGAL_DOCS, PRODUCT_SLUGS, productHref } from '@/components/site/products';
import { SITE_ORIGIN } from '@/components/site/meta';

// Phase 11 - B4: public pages only (the signed-in app is excluded in robots.ts).
export default function sitemap(): MetadataRoute.Sitemap {
  const paths = [
    '/welcome', '/product', ...PRODUCT_SLUGS.map(productHref), '/security', '/security/subprocessors', '/pricing',
    '/developers', '/academy', '/changelog', '/status', '/legal', ...LEGAL_DOCS.map((d) => `/legal/${d}`),
  ];
  const now = new Date();
  return paths.map((p) => ({ url: `${SITE_ORIGIN}${p}`, lastModified: now, changeFrequency: p === '/status' ? 'always' : 'monthly', priority: p === '/welcome' ? 1 : 0.6 }));
}
