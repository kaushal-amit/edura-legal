import { buildAddinManifest, type AddinHost } from '@edura/shared';

const FILES: Record<string, AddinHost> = { 'word.xml': 'word', 'outlook.xml': 'outlook' };

/**
 * GET /addin/manifest/word.xml and /addin/manifest/outlook.xml: add-in-only XML manifests whose URLs
 * point at NEXT_PUBLIC_ADDIN_ORIGIN (default https://localhost:3000). `?download=1` saves the file.
 */
export async function GET(req: Request, ctx: { params: Promise<{ file: string }> }): Promise<Response> {
  const { file } = await ctx.params;
  const host = FILES[file];
  if (!host) return new Response('Not found', { status: 404 });
  const xml = buildAddinManifest(host, process.env.NEXT_PUBLIC_ADDIN_ORIGIN ?? '');
  const download = new URL(req.url).searchParams.get('download') === '1';
  return new Response(xml, {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': 'no-store',
      ...(download ? { 'content-disposition': `attachment; filename="edura-${host}-manifest.xml"` } : {}),
    },
  });
}
