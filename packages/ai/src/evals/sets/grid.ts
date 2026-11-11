import { GRID_RUBRIC } from '../rubrics.js';
import type { EvalSetDef } from '../types.js';

type Col = { title: string; prompt: string; type: string; options?: string[] };

/** Grid extraction: one review column per expected value. Expected `null` means the document does not state it. */
export const GRID_EXTRACTION_BASIC: EvalSetDef = {
  slug: 'grid-extraction-basic',
  feature: 'grid',
  name: 'Grid extraction (basic)',
  description: 'Five short documents, each with typed review columns. Checks every extracted cell against the expected value.',
  version: 1,
  cases: [
    {
      input: {
        document: 'nda-helix.txt',
        columns: [
          { title: 'Effective date', prompt: 'What is the effective date of the agreement?', type: 'date' },
          { title: 'Governing law', prompt: 'Which law governs this agreement?', type: 'text' },
          { title: 'Confidentiality term', prompt: 'How long do the confidentiality obligations last?', type: 'text' },
          { title: 'Non-solicitation', prompt: 'Does the agreement contain a non-solicitation covenant?', type: 'yes_no' },
        ] satisfies Col[],
      },
      expected: { values: { 'Effective date': '2024-03-01', 'Governing law': 'Ireland', 'Confidentiality term': 'three years', 'Non-solicitation': null } },
      rubric: GRID_RUBRIC,
      fixtures: [{
        name: 'nda-helix.txt',
        text: `MUTUAL NON-DISCLOSURE AGREEMENT

This Mutual Non-Disclosure Agreement is made on 1 March 2024 between Helix Biotech Ltd and Orchard Capital LLP.
The Parties exchange confidential information for evaluating a possible investment.
Confidentiality obligations last for three years from the date of disclosure.
This Agreement is governed by the laws of Ireland.
`,
      }],
    },
    {
      input: {
        document: 'lease-riverside.txt',
        columns: [
          { title: 'Monthly rent', prompt: 'What is the monthly rent?', type: 'currency' },
          { title: 'Commencement date', prompt: 'When does the lease term start?', type: 'date' },
          { title: 'Landlord', prompt: 'Who is the landlord?', type: 'text' },
          { title: 'Break clause', prompt: 'Does the lease contain a tenant break clause?', type: 'yes_no' },
        ] satisfies Col[],
      },
      expected: { values: { 'Monthly rent': 'GBP 2,400', 'Commencement date': '2025-06-01', Landlord: 'Riverside Estates Limited', 'Break clause': null } },
      rubric: GRID_RUBRIC,
      fixtures: [{
        name: 'lease-riverside.txt',
        text: `LEASE OF OFFICE PREMISES

Landlord: Riverside Estates Limited. Tenant: Brightline Studio Ltd.
The Tenant shall pay monthly rent of GBP 2,400, payable in advance on the first day of each month.
The term of the lease is five years commencing on 1 June 2025.
`,
      }],
    },
    {
      input: {
        document: 'supply-acme.txt',
        columns: [
          { title: 'Document type', prompt: 'What type of document is this?', type: 'classification', options: ['NDA', 'Lease', 'Supply agreement', 'Employment contract'] },
          { title: 'Minimum order', prompt: 'What is the annual minimum order?', type: 'text' },
          { title: 'Payment terms', prompt: 'What are the payment terms?', type: 'text' },
          { title: 'Governing law', prompt: 'Which law governs this agreement?', type: 'text' },
        ] satisfies Col[],
      },
      expected: { values: { 'Document type': 'Supply agreement', 'Minimum order': '500 units', 'Payment terms': 'net 45 days', 'Governing law': 'Dutch law' } },
      rubric: GRID_RUBRIC,
      fixtures: [{
        name: 'supply-acme.txt',
        text: `SUPPLY AGREEMENT

Supplier: Acme Components SA. Buyer: Foundry Works Ltd.
The Buyer shall place an annual minimum order of 500 units.
Payment terms are net 45 days from the date of invoice.
This Agreement is governed by Dutch law.
`,
      }],
    },
    {
      input: {
        document: 'employment-shah.txt',
        columns: [
          { title: 'Base salary', prompt: 'What is the base salary?', type: 'currency' },
          { title: 'Notice period', prompt: 'What notice period applies after probation?', type: 'text' },
          { title: 'Employer', prompt: 'Who is the employer?', type: 'text' },
          { title: 'Non-compete', prompt: 'Does the contract contain a non-compete?', type: 'yes_no' },
        ] satisfies Col[],
      },
      expected: { values: { 'Base salary': 'USD 98,000', 'Notice period': 'one month', Employer: 'Meridian Labs Inc.', 'Non-compete': null } },
      rubric: GRID_RUBRIC,
      fixtures: [{
        name: 'employment-shah.txt',
        text: `EMPLOYMENT CONTRACT

Employer: Meridian Labs Inc. Employee: Priya Shah.
The Employee's base salary is USD 98,000 per year, paid monthly.
Either party may end employment by giving one month's notice after the probation period.
`,
      }],
    },
    {
      input: {
        document: 'loan-bluewater.txt',
        columns: [
          { title: 'Principal amount', prompt: 'What is the principal amount?', type: 'currency' },
          { title: 'Maturity date', prompt: 'When is the principal repayable in full?', type: 'date' },
          { title: 'Interest margin', prompt: 'What margin is added to the reference rate?', type: 'text' },
          { title: 'Lender', prompt: 'Who is the lender?', type: 'text' },
        ] satisfies Col[],
      },
      expected: { values: { 'Principal amount': 'EUR 5,000,000', 'Maturity date': '2029-06-30', 'Interest margin': '2.10 percent', Lender: 'Bluewater Bank plc' } },
      rubric: GRID_RUBRIC,
      fixtures: [{
        name: 'loan-bluewater.txt',
        text: `TERM LOAN FACILITY AGREEMENT

Lender: Bluewater Bank plc. Borrower: Harbour Foods Group.
The principal amount of EUR 5,000,000 is repayable in full on 30 June 2029.
Interest accrues at EURIBOR plus a margin of 2.10 percent per annum.
`,
      }],
    },
  ],
};
