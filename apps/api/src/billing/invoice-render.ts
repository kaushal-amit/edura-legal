// Phase 11 — B1: invoice documents (HTML for the browser, PDF for download). Plain and printable; no external assets.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { formatMoney, type InvoiceDetailDTO } from '@edura/shared';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '—');
const STATUS: Record<string, string> = { draft: 'Draft', open: 'Open', paid: 'Paid', void: 'Void' };

export interface Seller { name: string; address: string; email: string; bankDetails: string }

/** The seller block comes from env (BILLING_SELLER_*), so self-hosted installs can invoice under their own name. */
export function sellerFromEnv(): Seller {
  return {
    name: process.env.BILLING_SELLER_NAME || 'Edura Legal',
    address: process.env.BILLING_SELLER_ADDRESS || '',
    email: process.env.BILLING_SELLER_EMAIL || '',
    bankDetails: process.env.BILLING_BANK_DETAILS || 'Pay by bank transfer quoting the invoice number. Bank details are on your order form.',
  };
}

function billToLines(inv: InvoiceDetailDTO): string[] {
  const b = inv.billTo;
  if (!b) return [];
  return [b.companyName, b.addressLine1, b.addressLine2, [b.postalCode, b.city].filter(Boolean).join(' '), [b.region, b.country].filter(Boolean).join(', '),
    b.taxId ? `Tax ID: ${b.taxId}` : '', b.poNumber ? `PO: ${b.poNumber}` : '', b.billingEmail].filter(Boolean);
}

export function invoiceHtml(inv: InvoiceDetailDTO, seller = sellerFromEnv()): string {
  const m = (c: number) => esc(formatMoney(c, inv.currency));
  const rows = inv.lines.map((l) => `<tr><td>${esc(l.description)}</td><td class="n">${l.quantity}</td><td class="n">${m(l.unitCents)}</td><td class="n">${m(l.amountCents)}</td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Invoice ${esc(inv.number)}</title>
<style>body{font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#16161a;max-width:780px;margin:40px auto;padding:0 24px}
h1{font-size:24px;margin:0 0 4px}table{width:100%;border-collapse:collapse;margin-top:24px}th,td{padding:8px 6px;border-bottom:1px solid #e6e3dc;text-align:left;vertical-align:top}
th{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#57544e}.n{text-align:right;white-space:nowrap}.grid{display:flex;gap:40px;flex-wrap:wrap;margin-top:24px}
.muted{color:#6f6b63}.tot td{border:0}.tot .big{font-weight:600;font-size:16px}@media print{body{margin:0}}</style></head><body>
<h1>Invoice ${esc(inv.number)}</h1><div class="muted">${esc(STATUS[inv.status] ?? inv.status)} · Issued ${day(inv.issuedAt)} · Due ${day(inv.dueAt)}${inv.paidAt ? ` · Paid ${day(inv.paidAt)}` : ''}</div>
<div class="grid"><div><div class="muted">From</div><div>${esc(seller.name)}</div>${seller.address ? `<div>${esc(seller.address)}</div>` : ''}${seller.email ? `<div>${esc(seller.email)}</div>` : ''}</div>
<div><div class="muted">Bill to</div>${billToLines(inv).map((l) => `<div>${esc(l)}</div>`).join('') || '<div class="muted">—</div>'}</div>
${inv.periodStart ? `<div><div class="muted">Period</div><div>${day(inv.periodStart)} – ${day(inv.periodEnd)}</div></div>` : ''}</div>
<table><thead><tr><th>Description</th><th class="n">Qty</th><th class="n">Unit</th><th class="n">Amount</th></tr></thead><tbody>${rows}</tbody></table>
<table class="tot"><tbody><tr><td></td><td class="n muted">Subtotal</td><td class="n" style="width:140px">${m(inv.subtotalCents)}</td></tr>
<tr><td></td><td class="n muted">Tax</td><td class="n">${m(inv.taxCents)}</td></tr><tr><td></td><td class="n big">Total</td><td class="n big">${m(inv.totalCents)}</td></tr></tbody></table>
${inv.status === 'open' ? `<p class="muted" style="margin-top:24px">${esc(seller.bankDetails)}</p>` : ''}
${inv.paymentReference ? `<p class="muted">Payment reference: ${esc(inv.paymentReference)}</p>` : ''}
</body></html>`;
}

/** WinAnsi-safe text for the standard PDF fonts. */
const pdfText = (s: string) => s.replace(/[^\x20-\x7E -ÿ–—‘’“”•€]/g, '?');

export async function invoicePdf(inv: InvoiceDetailDTO, seller = sellerFromEnv()): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Invoice ${inv.number}`);
  doc.setProducer('Edura Legal');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([595.28, 841.89]); // A4
  const left = 50;
  const right = 545;
  let y = 790;
  const ink = rgb(0.09, 0.09, 0.1);
  const muted = rgb(0.43, 0.42, 0.39);
  const text = (p: PDFPage, s: string, x: number, yy: number, f: PDFFont = font, size = 10, color = ink) => p.drawText(pdfText(s), { x, y: yy, size, font: f, color });
  const rightText = (p: PDFPage, s: string, xr: number, yy: number, f: PDFFont = font, size = 10, color = ink) => {
    const t = pdfText(s);
    p.drawText(t, { x: xr - f.widthOfTextAtSize(t, size), y: yy, size, font: f, color });
  };
  const m = (c: number) => formatMoney(c, inv.currency);

  text(page, `Invoice ${inv.number}`, left, y, bold, 20);
  y -= 18;
  text(page, `${STATUS[inv.status] ?? inv.status} · Issued ${day(inv.issuedAt)} · Due ${day(inv.dueAt)}${inv.paidAt ? ` · Paid ${day(inv.paidAt)}` : ''}`, left, y, font, 9, muted);
  y -= 30;
  const top = y;
  text(page, 'From', left, y, font, 9, muted);
  for (const l of [seller.name, seller.address, seller.email].filter(Boolean)) { y -= 13; text(page, l.slice(0, 60), left, y); }
  let y2 = top;
  text(page, 'Bill to', 300, y2, font, 9, muted);
  for (const l of billToLines(inv)) { y2 -= 13; text(page, l.slice(0, 55), 300, y2); }
  y = Math.min(y, y2) - 26;
  if (inv.periodStart) { text(page, `Period: ${day(inv.periodStart)} – ${day(inv.periodEnd)}`, left, y, font, 9, muted); y -= 20; }

  const header = () => {
    text(page, 'DESCRIPTION', left, y, bold, 8, muted);
    rightText(page, 'QTY', 360, y, bold, 8, muted);
    rightText(page, 'UNIT', 450, y, bold, 8, muted);
    rightText(page, 'AMOUNT', right, y, bold, 8, muted);
    y -= 8;
    page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 0.5, color: muted });
    y -= 14;
  };
  header();
  for (const l of inv.lines) {
    if (y < 120) { page = doc.addPage([595.28, 841.89]); y = 790; header(); }
    const desc = pdfText(l.description);
    const words = desc.split(' ');
    const wrapped: string[] = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (font.widthOfTextAtSize(next, 10) > 270 && cur) { wrapped.push(cur); cur = w; } else cur = next;
    }
    if (cur) wrapped.push(cur);
    text(page, wrapped[0] ?? '', left, y);
    rightText(page, String(l.quantity), 360, y);
    rightText(page, m(l.unitCents), 450, y);
    rightText(page, m(l.amountCents), right, y);
    for (const extra of wrapped.slice(1)) { y -= 12; text(page, extra, left, y); }
    y -= 18;
  }
  y -= 6;
  page.drawLine({ start: { x: 330, y: y + 10 }, end: { x: right, y: y + 10 }, thickness: 0.5, color: muted });
  for (const [label, cents, f] of [['Subtotal', inv.subtotalCents, font], ['Tax', inv.taxCents, font], ['Total', inv.totalCents, bold]] as const) {
    rightText(page, label, 450, y, f, label === 'Total' ? 12 : 10, label === 'Total' ? ink : muted);
    rightText(page, m(cents), right, y, f, label === 'Total' ? 12 : 10);
    y -= 18;
  }
  if (inv.status === 'open') { y -= 10; text(page, seller.bankDetails.slice(0, 110), left, y, font, 9, muted); }
  if (inv.paymentReference) { y -= 14; text(page, `Payment reference: ${inv.paymentReference}`.slice(0, 110), left, y, font, 9, muted); }
  return Buffer.from(await doc.save());
}
