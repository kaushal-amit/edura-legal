/**
 * A tiny test identity provider: an RSA key with a self-signed X.509 certificate (built with node
 * crypto and a minimal DER encoder) and signed SAML 2.0 Responses (signed with node-saml's xml-crypto
 * helper, the same library node-saml verifies with).
 */
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

const require = createRequire(import.meta.url);
// node-saml has no "exports" map, so its internal signer is reachable; it wraps xml-crypto's SignedXml.
const samlEntry = require.resolve('@node-saml/node-saml');
const { signXml } = createRequire(samlEntry)('./xml') as {
  signXml: (xml: string, xpath: string, location: { reference: string; action: 'append' | 'prepend' | 'before' | 'after' }, options: {
    privateKey: string; publicCert?: string; signatureAlgorithm?: 'sha256'; digestAlgorithm?: string;
  }) => string;
};

// ── minimal DER ──
function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag: number, body: Buffer) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
const int = (b: Buffer) => tlv(0x02, b[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
const nul = () => Buffer.from([0x05, 0x00]);
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
const bitString = (b: Buffer) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
function oid(dotted: string): Buffer {
  const parts = dotted.split('.').map(Number);
  const out = [parts[0]! * 40 + parts[1]!];
  for (const p of parts.slice(2)) {
    const stack: number[] = [];
    let v = p;
    stack.unshift(v & 0x7f);
    while ((v >>= 7) > 0) stack.unshift((v & 0x7f) | 0x80);
    out.push(...stack);
  }
  return tlv(0x06, Buffer.from(out));
}
function utcTime(d: Date): Buffer {
  const p = (n: number) => String(n).padStart(2, '0');
  const s = `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(s, 'ascii'));
}
const name = (cn: string) => seq(set(seq(oid('2.5.4.3'), utf8(cn))));

export interface TestKeyPair { privateKeyPem: string; certPem: string; key: KeyObject }

/** RSA-2048 key and a self-signed (sha256WithRSAEncryption) certificate valid for a year. */
export function makeSelfSignedCert(cn = 'Edura Test IdP'): TestKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sha256WithRsa = seq(oid('1.2.840.113549.1.1.11'), nul());
  const now = Date.now();
  const tbs = seq(
    tlv(0xa0, int(Buffer.from([2]))), // v3
    int(randomBytes(8)),
    sha256WithRsa,
    name(cn),
    seq(utcTime(new Date(now - 60_000)), utcTime(new Date(now + 365 * 86_400_000))),
    name(cn),
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const signature = sign('sha256', tbs, privateKey);
  const der = seq(tbs, sha256WithRsa, bitString(signature));
  const certPem = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
  return { privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), certPem, key: privateKey };
}

export interface ResponseOptions {
  idpEntityId: string;
  audience: string;
  acsUrl: string;
  email: string;
  name?: string;
  inResponseTo?: string;
  /** Offset of NotOnOrAfter from now (ms). Default +5 minutes. */
  notOnOrAfterMs?: number;
  /** Offset of NotBefore from now (ms). Default -1 minute. */
  notBeforeMs?: number;
  assertionId?: string;
}

const iso = (offset = 0) => new Date(Date.now() + offset).toISOString().replace(/\.\d{3}Z$/, 'Z');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A SAML Response whose Assertion is signed (enveloped signature after the assertion's Issuer). */
export function signedResponse(signer: TestKeyPair, o: ResponseOptions): { xml: string; base64: string; assertionId: string } {
  const assertionId = o.assertionId ?? '_a' + randomBytes(16).toString('hex');
  const responseId = '_r' + randomBytes(16).toString('hex');
  const notOnOrAfter = iso(o.notOnOrAfterMs ?? 5 * 60_000);
  const irt = o.inResponseTo ? ` InResponseTo="${esc(o.inResponseTo)}"` : '';
  const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${responseId}" Version="2.0" IssueInstant="${iso()}" Destination="${esc(o.acsUrl)}"${irt}>`
    + `<saml:Issuer>${esc(o.idpEntityId)}</saml:Issuer>`
    + `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>`
    + `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${assertionId}" Version="2.0" IssueInstant="${iso()}">`
    + `<saml:Issuer>${esc(o.idpEntityId)}</saml:Issuer>`
    + `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${esc(o.email)}</saml:NameID>`
    + `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${notOnOrAfter}" Recipient="${esc(o.acsUrl)}"${irt}/></saml:SubjectConfirmation></saml:Subject>`
    + `<saml:Conditions NotBefore="${iso(o.notBeforeMs ?? -60_000)}" NotOnOrAfter="${notOnOrAfter}"><saml:AudienceRestriction><saml:Audience>${esc(o.audience)}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`
    + `<saml:AuthnStatement AuthnInstant="${iso()}" SessionIndex="_s${randomBytes(6).toString('hex')}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>`
    + `<saml:AttributeStatement>`
    + `<saml:Attribute Name="email"><saml:AttributeValue>${esc(o.email)}</saml:AttributeValue></saml:Attribute>`
    + (o.name ? `<saml:Attribute Name="displayName"><saml:AttributeValue>${esc(o.name)}</saml:AttributeValue></saml:Attribute>` : '')
    + `</saml:AttributeStatement>`
    + `</saml:Assertion></samlp:Response>`;
  const signed = signXml(
    xml,
    "//*[local-name(.)='Assertion']",
    { reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']", action: 'after' },
    { privateKey: signer.privateKeyPem, publicCert: signer.certPem, signatureAlgorithm: 'sha256', digestAlgorithm: 'sha256' },
  );
  return { xml: signed, base64: Buffer.from(signed, 'utf8').toString('base64'), assertionId };
}

/** Reads the AuthnRequest ID out of an HTTP-Redirect binding URL. */
export function authnRequestId(redirectUrl: string): { id: string; relayState: string | null; xml: string } {
  const u = new URL(redirectUrl);
  const xml = inflateRawSync(Buffer.from(u.searchParams.get('SAMLRequest') ?? '', 'base64')).toString('utf8');
  const id = /\sID="([^"]+)"/.exec(xml)?.[1] ?? '';
  return { id, relayState: u.searchParams.get('RelayState'), xml };
}
