import type { MetadataRoute } from 'next';
import { SITE_ORIGIN } from '@/components/site/meta';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{
      userAgent: '*',
      allow: ['/welcome', '/product', '/security', '/pricing', '/developers', '/academy', '/changelog', '/status', '/legal'],
      disallow: ['/api/', '/addin/', '/portal/', '/settings', '/oauth/'],
    }],
    sitemap: `${SITE_ORIGIN}/sitemap.xml`,
  };
}
