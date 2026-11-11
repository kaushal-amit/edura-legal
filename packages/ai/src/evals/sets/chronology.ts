import { CHRONOLOGY_RUBRIC } from '../rubrics.js';
import type { EvalSetDef } from '../types.js';

/**
 * Chronology facts: each expected fact has the ISO date it must carry and keywords the fact's description or
 * source quote must contain. Each fact sits in its own sentence so the expectation is about one sentence.
 */
export const CHRONOLOGY_FACTS_BASIC: EvalSetDef = {
  slug: 'chronology-facts-basic',
  feature: 'chronology',
  name: 'Chronology facts (basic)',
  description: 'Five short documents with dated events. Checks that each dated event is extracted with the right date and an exact source quote.',
  version: 1,
  cases: [
    {
      input: { document: 'patel-statement.txt' },
      expected: {
        facts: [
          { dateIso: '2024-01-03', keywords: ['Master Services Agreement'] },
          { dateIso: '2024-02-15', keywords: ['first invoice', '120,000'] },
          { dateIso: '2024-03-01', keywords: ['paid', 'first invoice'] },
          { dateIso: '2024-09-30', keywords: ['termination'] },
        ],
      },
      rubric: CHRONOLOGY_RUBRIC,
      fixtures: [{
        name: 'patel-statement.txt',
        text: `WITNESS STATEMENT OF PRIYA PATEL

1. I am the Chief Financial Officer of Contoso Legal LLP. I make this statement about our dispute with Northwind Analytics Inc.
2. On 3 January 2024 Contoso Legal LLP signed the Master Services Agreement with Northwind Analytics Inc. for analytics services.
3. On 15 February 2024 Daniel Okafor of Northwind Analytics Inc. sent the first invoice for USD 120,000.
4. Contoso Legal LLP paid the first invoice on 1 March 2024.
5. In April 2024 the service suffered three outages, which Ms Patel reported to Daniel Okafor by email.
6. On 20 May 2024 Daniel Okafor confirmed by email that the outages had been fixed.
7. Northwind Analytics Inc. sent a notice of termination on 30 September 2024, citing non-payment of the second invoice.
`,
      }],
    },
    {
      input: { document: 'okafor-emails.txt' },
      expected: {
        facts: [
          { dateIso: '2024-01-10', keywords: ['signed', 'Master Services Agreement'] },
          { dateIso: '2024-03-01', keywords: ['paid', 'first invoice'] },
          { dateIso: '2024-05-20', keywords: ['outages', 'fixed'] },
        ],
      },
      rubric: CHRONOLOGY_RUBRIC,
      fixtures: [{
        name: 'okafor-emails.txt',
        text: `From: Daniel Okafor
To: Accounts, Northwind Analytics Inc.
Subject: Contoso account history

On 10 January 2024 Contoso Legal LLP signed the Master Services Agreement with Northwind Analytics Inc. for analytics services.
On 1 March 2024 Contoso Legal LLP paid the first invoice in full.
On 20 May 2024 Daniel Okafor confirmed by email that the outages had been fixed.
`,
      }],
    },
    {
      input: { document: 'board-minutes.txt' },
      expected: {
        facts: [
          { dateIso: '2023-06-12', keywords: ['refinancing'] },
          { dateIso: '2023-09-04', keywords: ['signed', 'facility agreement'] },
          { dateIso: '2023-12-18', keywords: ['covenant breach'] },
        ],
      },
      rubric: CHRONOLOGY_RUBRIC,
      fixtures: [{
        name: 'board-minutes.txt',
        text: `MINUTES OF A BOARD MEETING OF HARBOUR FOODS GROUP

On 12 June 2023 the Board approved the refinancing of the term loan.
On 4 September 2023 the Finance Director signed the facility agreement with Bluewater Bank plc.
On 18 December 2023 the Board noted a covenant breach in the second quarter report.
`,
      }],
    },
    {
      input: { document: 'termination-notice.txt' },
      expected: {
        facts: [
          { dateIso: '2022-02-01', keywords: ['signed', 'supply agreement'] },
          { dateIso: '2023-10-03', keywords: ['failed', 'deliver'] },
          { dateIso: '2023-11-30', keywords: ['termination'] },
        ],
      },
      rubric: CHRONOLOGY_RUBRIC,
      fixtures: [{
        name: 'termination-notice.txt',
        text: `LETTER OF NOTICE

Dear Harbour Foods,
The supply agreement was signed on 1 February 2022.
On 3 October 2023 you failed to deliver 40 pallets of stock.
We give notice of termination of the supply agreement with effect from 30 November 2023.
We reserve all rights, including our right to claim damages.
`,
      }],
    },
    {
      input: { document: 'incident-log.txt' },
      expected: {
        facts: [
          { dateIso: '2024-03-07', keywords: ['outage'] },
          { dateIso: '2024-03-11', keywords: ['root cause', 'failed disk'] },
          { dateIso: '2024-04-02', keywords: ['review', 'closed'] },
        ],
      },
      rubric: CHRONOLOGY_RUBRIC,
      fixtures: [{
        name: 'incident-log.txt',
        text: `INCIDENT LOG, DATA CENTRE

On 7 March 2024 the monitoring team recorded a database outage lasting four hours.
On 11 March 2024 the vendor replied that the root cause was a failed disk.
The post-incident review was closed on 2 April 2024.
`,
      }],
    },
  ],
};
