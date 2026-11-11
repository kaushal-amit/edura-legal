import { ASSIST_RUBRIC } from '../rubrics.js';
import type { EvalSetDef } from '../types.js';

const MSA = `MASTER SERVICES AGREEMENT

This Master Services Agreement is made on 3 January 2024 between Northwind Analytics Inc. ("Supplier") and Contoso Legal LLP ("Customer").

1. Services. The Supplier provides hosted analytics services as described in the Schedule.

2. Fees. The Customer pays an annual fee of USD 120,000. Each invoice is payable within 30 days of receipt.

3. Termination. Either party may terminate this Agreement for convenience by giving 60 days written notice.

4. Liability. Each party's aggregate liability is capped at the fees paid in the 12 months before the claim.

5. Governing law. This Agreement is governed by the laws of England and Wales.
`;

const EMAILS = `From: Daniel Okafor, Northwind Analytics Inc.
To: Accounts, Contoso Legal LLP
Date: 20 May 2024
Subject: Outages fixed

The three service outages reported in April 2024 have been fixed.
I confirm the platform has been stable since 20 May 2024.
`;

/** Assist Q&A: answers must state the facts in the fixtures and cite the document that states them. */
export const ASSIST_BASIC: EvalSetDef = {
  slug: 'assist-basic',
  feature: 'assist',
  name: 'Assist Q&A (basic)',
  description: 'Six questions answered from one or two short documents. Checks required facts, exact quotes and that the right document is cited.',
  version: 1,
  cases: [
    {
      input: { question: 'What notice period must either party give to terminate the Northwind agreement for convenience?' },
      expected: { requiredFacts: ['60 days'], citeFileNames: ['msa-northwind.txt'] },
      rubric: ASSIST_RUBRIC,
      fixtures: [{ name: 'msa-northwind.txt', text: MSA }],
    },
    {
      input: { question: 'What is the aggregate liability cap in the Northwind agreement?' },
      expected: { requiredFacts: ['12 months'], citeFileNames: ['msa-northwind.txt'] },
      rubric: ASSIST_RUBRIC,
      fixtures: [{ name: 'msa-northwind.txt', text: MSA }],
    },
    {
      input: { question: 'Which law governs the Northwind agreement?' },
      expected: { requiredFacts: ['England and Wales'], citeFileNames: ['msa-northwind.txt'] },
      rubric: ASSIST_RUBRIC,
      fixtures: [{ name: 'msa-northwind.txt', text: MSA }],
    },
    {
      input: { question: 'When was the Master Services Agreement made?' },
      expected: { requiredFacts: ['3 January 2024'], citeFileNames: ['msa-northwind.txt'] },
      rubric: ASSIST_RUBRIC,
      fixtures: [{ name: 'msa-northwind.txt', text: MSA }],
    },
    {
      input: { question: 'What is the annual fee, and how long does the customer have to pay each invoice?' },
      expected: { requiredFacts: ['USD 120,000', '30 days'], citeFileNames: ['msa-northwind.txt'] },
      rubric: ASSIST_RUBRIC,
      fixtures: [{ name: 'msa-northwind.txt', text: MSA }],
    },
    {
      input: { question: 'Did Northwind confirm that the April outages were fixed, and on what date?' },
      expected: { requiredFacts: ['20 May 2024', 'fixed'], citeFileNames: ['okafor-emails.txt'] },
      rubric: ASSIST_RUBRIC,
      fixtures: [{ name: 'msa-northwind.txt', text: MSA }, { name: 'okafor-emails.txt', text: EMAILS }],
    },
  ],
};
