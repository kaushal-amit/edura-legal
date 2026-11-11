import type { MetadataRoute } from 'next';

// Installable web app manifest (served at /manifest.webmanifest). Colours match the design tokens:
// accent #0f766e (light and dark) and the light background #f7f8fa.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Edura Legal',
    short_name: 'Edura',
    description: 'AI workspace for legal teams',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#f7f8fa',
    theme_color: '#0f766e',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
