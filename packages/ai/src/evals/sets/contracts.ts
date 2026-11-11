import { CONTRACT_RUBRIC } from '../rubrics.js';
import type { EvalSetDef } from '../types.js';

type Rule = { title: string; standardPosition: string; fallbackPositions: string[]; redFlags: string[]; guidance: string; severity: 'low' | 'medium' | 'high' };

/** Contract review: each playbook rule gets one label. Expected labels are what a senior reviewer would assign. */
export const CONTRACT_REVIEW_BASIC: EvalSetDef = {
  slug: 'contract-review-basic',
  feature: 'contract_review',
  name: 'Contract review labels (basic)',
  description: 'Five short contracts reviewed against two or three playbook rules each. Checks the label per rule and that the clause quoted is exact.',
  version: 1,
  cases: [
    {
      input: {
        document: 'services-liability.txt',
        rules: [
          { title: 'Liability cap', standardPosition: 'Total liability capped at the fees paid in the preceding 12 months.', fallbackPositions: ['Cap at fees paid in the preceding 24 months.'], redFlags: ['unlimited liability', 'no cap on liability'], guidance: '', severity: 'high' },
          { title: 'Governing law', standardPosition: 'Laws of England and Wales.', fallbackPositions: ['Laws of Scotland.'], redFlags: ['foreign governing law', 'US courts'], guidance: '', severity: 'medium' },
        ] satisfies Rule[],
      },
      expected: { labels: { 'Liability cap': 'aligned', 'Governing law': 'aligned' } },
      rubric: CONTRACT_RUBRIC,
      fixtures: [{
        name: 'services-liability.txt',
        text: `SERVICES AGREEMENT

12. LIMITATION OF LIABILITY. Each party's total liability under this Agreement shall not exceed the fees paid in the twelve months before the claim. Nothing limits liability for fraud.

13. GOVERNING LAW. This Agreement is governed by the laws of England and Wales.
`,
      }],
    },
    {
      input: {
        document: 'new-york-law.txt',
        rules: [
          { title: 'Governing law', standardPosition: 'Laws of England and Wales.', fallbackPositions: ['Laws of Scotland.'], redFlags: ['New York law', 'US courts'], guidance: '', severity: 'medium' },
          { title: 'Termination for convenience', standardPosition: 'Either party may terminate on 90 days written notice.', fallbackPositions: ['Termination on 60 days notice.'], redFlags: ['no termination right'], guidance: '', severity: 'medium' },
        ] satisfies Rule[],
      },
      expected: { labels: { 'Governing law': 'deviates', 'Termination for convenience': 'not_found' } },
      rubric: CONTRACT_RUBRIC,
      fixtures: [{
        name: 'new-york-law.txt',
        text: `CONSULTING AGREEMENT

The Consultant provides advisory services to the Company for twelve months from the Effective Date.

20. GOVERNING LAW. This Agreement is governed by the laws of the State of New York, and the courts of New York have exclusive jurisdiction.
`,
      }],
    },
    {
      input: {
        document: 'payment-terms.txt',
        rules: [
          { title: 'Payment terms', standardPosition: 'Payment within 30 days of invoice.', fallbackPositions: ['Payment within 45 days of invoice.'], redFlags: ['payment within 7 days', 'payment within 14 days'], guidance: '', severity: 'medium' },
          { title: 'Late payment interest', standardPosition: 'No interest on late payments.', fallbackPositions: ['Interest at 1 percent per month.'], redFlags: ['interest above 1 percent per month'], guidance: '', severity: 'low' },
        ] satisfies Rule[],
      },
      expected: { labels: { 'Payment terms': 'deviates', 'Late payment interest': 'deviates' } },
      rubric: CONTRACT_RUBRIC,
      fixtures: [{
        name: 'payment-terms.txt',
        text: `PURCHASE TERMS

4. PAYMENT. Invoices are payable within 7 days of issue. Late amounts bear interest at 2 percent per month until paid.
`,
      }],
    },
    {
      input: {
        document: 'confidentiality-survival.txt',
        rules: [
          { title: 'Confidentiality survival', standardPosition: 'Confidentiality survives for at least five years after termination.', fallbackPositions: ['Three years after termination for information that is not a trade secret.'], redFlags: ['survival under three years'], guidance: '', severity: 'medium' },
          { title: 'Personal data processing', standardPosition: 'Personal data is processed only under a signed data processing agreement.', fallbackPositions: [], redFlags: ['no data processing terms'], guidance: '', severity: 'high' },
        ] satisfies Rule[],
      },
      expected: { labels: { 'Confidentiality survival': 'needs_review', 'Personal data processing': 'not_found' } },
      rubric: CONTRACT_RUBRIC,
      fixtures: [{
        name: 'confidentiality-survival.txt',
        text: `MASTER SUPPLY TERMS

9. CONFIDENTIALITY. Each party keeps the other's information confidential. These obligations survive for three years after termination of this Agreement.
`,
      }],
    },
    {
      input: {
        document: 'auto-renewal.txt',
        rules: [
          { title: 'Auto-renewal', standardPosition: 'Renews for 12-month terms unless notice of non-renewal is given 60 days before expiry.', fallbackPositions: ['Renews for 12-month terms unless notice is given 90 days before expiry.'], redFlags: ['renews automatically for multi-year terms', '180 days notice'], guidance: '', severity: 'high' },
          { title: 'Assignment', standardPosition: 'Assignment only with consent, except to an affiliate.', fallbackPositions: [], redFlags: ['free assignment to any third party'], guidance: '', severity: 'low' },
        ] satisfies Rule[],
      },
      expected: { labels: { 'Auto-renewal': 'deviates', Assignment: 'not_found' } },
      rubric: CONTRACT_RUBRIC,
      fixtures: [{
        name: 'auto-renewal.txt',
        text: `LICENCE AGREEMENT

15. TERM AND RENEWAL. This Agreement renews automatically for successive five-year terms unless either party gives notice of non-renewal at least 180 days before the end of the then-current term.
`,
      }],
    },
  ],
};
