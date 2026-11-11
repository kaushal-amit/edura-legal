// AWS Signature Version 4 over fetch (no SDK dependency). Covers POST JSON APIs such as KMS.
import { createHash, createHmac } from 'node:crypto';

export interface AwsCredentials { accessKeyId: string; secretAccessKey: string; sessionToken?: string }

const sha256Hex = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const hmac = (key: Buffer | string, s: string) => createHmac('sha256', key).update(s).digest();

/** RFC 3986 encoding of each path segment, as SigV4 requires. */
function canonicalPath(path: string): string {
  return path.split('/').map((seg) => encodeURIComponent(decodeURIComponent(seg)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/') || '/';
}
function canonicalQuery(search: URLSearchParams): string {
  const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return [...search.entries()].map(([k, v]) => [enc(k), enc(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`).join('&');
}

export function amzDate(d = new Date()): string {
  return d.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

/**
 * Returns the headers to send (including Authorization). `headers` must not include host/x-amz-date;
 * they are added. Header names are lower-cased.
 */
export function signV4(input: {
  method: string; url: string; headers: Record<string, string>; body: string;
  region: string; service: string; credentials: AwsCredentials; date?: Date;
}): Record<string, string> {
  const u = new URL(input.url);
  const t = amzDate(input.date);
  const day = t.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers)) headers[k.toLowerCase()] = v.trim().replace(/\s+/g, ' ');
  headers.host = u.host;
  headers['x-amz-date'] = t;
  if (input.credentials.sessionToken) headers['x-amz-security-token'] = input.credentials.sessionToken;
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(';');
  const canonical = [
    input.method.toUpperCase(),
    canonicalPath(u.pathname),
    canonicalQuery(u.searchParams),
    names.map((n) => `${n}:${headers[n]}\n`).join(''),
    signedHeaders,
    sha256Hex(input.body),
  ].join('\n');
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', t, scope, sha256Hex(canonical)].join('\n');
  const kDate = hmac('AWS4' + input.credentials.secretAccessKey, day);
  const kSigning = hmac(hmac(hmac(kDate, input.region), input.service), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(toSign).digest('hex');
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}
