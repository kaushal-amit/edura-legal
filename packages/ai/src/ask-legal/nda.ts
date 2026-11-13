// Phase 13 — L1: "Request an NDA" self-service. The NDA is generated from the legal team's approved template (no model
// call: the business user's details only fill placeholders), and anything outside the approved positions is flagged so the
// request goes to Legal for approval instead of being self-served.
import type { AskLegalNdaSettings, AskNdaInput } from '@edura/shared';

export const DEFAULT_NDA_TEMPLATE = `# {{title}}

This agreement is made on {{effectiveDate}} between **{{company}}** and **{{counterparty}}**{{counterpartyAddressClause}}.

## 1. Purpose
The parties wish to share information for the following purpose: {{purpose}} (the "Purpose").

## 2. Confidential information
{{mutuality}} "Confidential Information" means any information disclosed for the Purpose that is marked confidential or that a reasonable person would understand to be confidential. It does not include information that is public, already known to the recipient, independently developed, or lawfully received from a third party without restriction.

## 3. Obligations
The recipient will use Confidential Information only for the Purpose, keep it secure with at least reasonable care, and disclose it only to employees and advisers who need to know it and are bound by equivalent duties of confidence.

## 4. Required disclosure
The recipient may disclose Confidential Information when required by law or a regulator, after giving the discloser prompt notice where lawful.

## 5. Return and destruction
On request, the recipient will return or destroy the Confidential Information, except copies kept under a legal obligation or automatic back-up.

## 6. Term
This agreement lasts for {{termYears}} years from the date above. The duties of confidence survive for the same period after it ends.

## 7. No licence or warranty
No licence or other right is granted, and information is provided "as is".

## 8. Governing law
This agreement is governed by the laws of {{governingLaw}}, whose courts have exclusive jurisdiction.

Signed for {{company}}: ______________________

Signed for {{counterparty}}: ______________________
`;

export interface NdaCheck { standard: boolean; issues: string[] }

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Departures from the approved NDA positions. Any departure routes the request to Legal for approval. */
export function checkNdaRequest(input: AskNdaInput, settings: AskLegalNdaSettings): NdaCheck {
  const issues: string[] = [];
  if (!settings.allowedGoverningLaws.some((g) => sameText(g, input.governingLaw))) issues.push('governing_law');
  if (input.termYears > settings.maxTermYears) issues.push('term');
  if (!input.mutual && !settings.allowOneWay) issues.push('one_way');
  if (input.changes.trim()) issues.push('changes');
  return { standard: issues.length === 0, issues };
}

/** The NDA in Markdown from the approved template (placeholders filled; unknown placeholders left blank). */
export function renderNda(a: { template: string; title: string; company: string; input: AskNdaInput; today?: Date }): string {
  const effective = a.input.effectiveDate ?? (a.today ?? new Date()).toISOString().slice(0, 10);
  const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/[{}]/g, '').trim();
  const values: Record<string, string> = {
    title: clean(a.title),
    company: clean(a.company),
    counterparty: clean(a.input.counterparty),
    counterpartyAddress: clean(a.input.counterpartyAddress),
    counterpartyAddressClause: a.input.counterpartyAddress.trim() ? ` of ${clean(a.input.counterpartyAddress)}` : '',
    purpose: clean(a.input.purpose),
    termYears: String(a.input.termYears),
    governingLaw: clean(a.input.governingLaw),
    effectiveDate: effective,
    mutuality: a.input.mutual
      ? 'Each party may disclose information to the other, and each acts as both discloser and recipient.'
      : `${clean(a.company)} discloses information to ${clean(a.input.counterparty)}, which acts as recipient.`,
  };
  const template = a.template.trim() || DEFAULT_NDA_TEMPLATE;
  return template.replace(/\{\{\s*([A-Za-z]+)\s*\}\}/g, (_m, k: string) => values[k] ?? '');
}
