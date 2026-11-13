// Phase 13 — A1: pre-written starter-pack content. Everything here is original sample text about fictional
// companies, clearly labelled "Sample", so loading a pack costs no model calls (ingestion and embedding run as usual).
import type { IntakeField, IntakeRoute } from '@edura/db';
import type { StarterPackId } from '@edura/shared';

export const SAMPLE_PREFIX = 'Sample';

export interface SampleDocument {
  /** Stable key used to link contracts and chronologies to the stored file. */
  key: 'nda' | 'msa' | 'dpa' | 'witness' | 'email' | 'supply';
  name: string;
  text: string;
  /** Also registered as a contract in Contracts, reviewed against this sample playbook (by key). */
  contract?: { title: string; counterparty: string; contractType: string; playbook: SamplePlaybook['key'] | null };
}

export interface SamplePlaybookRule {
  title: string;
  standardPosition: string;
  fallbackPositions: string[];
  redFlags: string[];
  guidance: string;
  severity: 'low' | 'medium' | 'high';
}

export interface SamplePlaybook {
  key: 'nda' | 'dpa';
  name: string;
  description: string;
  contractType: string;
  partySide: string;
  rules: SamplePlaybookRule[];
}

export interface SampleIntakeType {
  name: string;
  description: string;
  fields: IntakeField[];
  /** The playbook (by key) a contract_review route uses. */
  route: Omit<IntakeRoute, 'playbookId'> & { playbook?: SamplePlaybook['key'] };
  slaHours: number;
}

export interface StarterPackContent {
  project: { name: string; description: string };
  documents: SampleDocument[];
  playbooks: SamplePlaybook[];
  intakeTypes: SampleIntakeType[];
  portal: { title: string; intro: string } | null;
  /** Built-in workflows to pin, by name. */
  workflows: string[];
  matter: { name: string; clientName: string; description: string; template: string };
  chronology: { name: string; description: string; perspective: string; documents: SampleDocument['key'][] } | null;
}

// ───────────────────────── Documents ─────────────────────────

const NDA = `SAMPLE DOCUMENT - FICTIONAL PARTIES - FOR TRAINING ONLY

MUTUAL NON-DISCLOSURE AGREEMENT

This Mutual Non-Disclosure Agreement (the "Agreement") is made on 4 March 2026 between Larkspur Analytics GmbH, Rosenstrasse 12, 10178 Berlin, Germany ("Larkspur") and Corvane Systems Ltd, 40 Wharf Road, London N1 7GR, United Kingdom ("Corvane"). Each is a "Party".

1. PURPOSE
The Parties wish to exchange information to evaluate a possible joint offering of fleet analytics software (the "Purpose").

2. CONFIDENTIAL INFORMATION
2.1 "Confidential Information" means all information disclosed by one Party to the other, in any form, whether or not marked as confidential, including business plans, source code, pricing and customer data.
2.2 Confidential Information does not include information that (a) is or becomes public other than through a breach of this Agreement, (b) the recipient already lawfully knew, or (c) the recipient develops independently.

3. OBLIGATIONS
3.1 The recipient shall use Confidential Information only for the Purpose and protect it with at least reasonable care.
3.2 The recipient may disclose Confidential Information to its employees, affiliates, advisers and contractors who need to know it for the Purpose.
3.3 Neither Party shall disclose Confidential Information when required by law unless it has first obtained the written consent of the disclosing Party.

4. RESIDUAL KNOWLEDGE
Either Party may freely use any ideas, concepts or know-how retained in the unaided memory of its personnel after access to Confidential Information.

5. TERM
5.1 This Agreement lasts for one (1) year from its date.
5.2 The obligations in clause 3 survive for one (1) year after expiry.

6. RETURN OF INFORMATION
On request the recipient shall return the disclosing Party's Confidential Information. No certificate of destruction is required.

7. NON-SOLICITATION
For two (2) years after the date of this Agreement neither Party shall solicit or employ any employee of the other Party.

8. REMEDIES
Each Party's total liability under this Agreement is limited to EUR 10,000.

9. GOVERNING LAW
This Agreement is governed by the laws of the State of New York, and the courts of New York County have exclusive jurisdiction.

Signed for Larkspur Analytics GmbH: ____________    Signed for Corvane Systems Ltd: ____________
`;

const MSA = `SAMPLE DOCUMENT - FICTIONAL PARTIES - FOR TRAINING ONLY

MASTER SERVICES AGREEMENT

This Master Services Agreement (the "Agreement") is entered into on 12 May 2026 between Larkspur Analytics GmbH ("Customer") and Telmar Cloud B.V., Keizersgracht 210, 1016 DX Amsterdam, the Netherlands ("Supplier").

1. SERVICES
1.1 Supplier will provide the hosted data platform described in each Order Form (the "Services").
1.2 Supplier will meet the service levels in Schedule 2. Availability below 99.5% in a calendar month entitles Customer to service credits of 5% of the monthly fee for each full 0.5% shortfall, up to 30%.

2. TERM AND RENEWAL
2.1 The initial term is thirty-six (36) months from the first Order Form.
2.2 The Agreement renews automatically for successive twelve (12) month periods unless either Party gives at least ninety (90) days' written notice before the end of the current term.

3. FEES AND PAYMENT
3.1 Customer will pay the fees in each Order Form within forty-five (45) days of a valid invoice.
3.2 Supplier may increase fees once per renewal term by no more than 4% or the annual change in the euro area HICP, whichever is lower.

4. DATA PROTECTION
Where Supplier processes personal data for Customer it does so under the Data Processing Agreement signed with this Agreement, which prevails on data protection matters.

5. INTELLECTUAL PROPERTY
5.1 Each Party keeps its pre-existing intellectual property.
5.2 Customer owns all Customer Data and all reports generated from it.

6. LIMITATION OF LIABILITY
6.1 Each Party's aggregate liability in any contract year is limited to the fees paid or payable in the twelve (12) months before the claim.
6.2 The cap in 6.1 does not apply to breach of confidentiality, breach of the Data Processing Agreement, or either Party's indemnity obligations, for which the cap is three (3) times the annual fees.
6.3 Neither Party is liable for loss of profit or indirect loss.

7. TERMINATION
7.1 Either Party may terminate for material breach not cured within thirty (30) days of notice.
7.2 Customer may terminate on sixty (60) days' notice if Supplier undergoes a change of control in favour of a competitor of Customer.
7.3 On termination Supplier will make Customer Data available for export for sixty (60) days and then delete it.

8. GOVERNING LAW
This Agreement is governed by Dutch law. The courts of Amsterdam have exclusive jurisdiction.
`;

const DPA = `SAMPLE DOCUMENT - FICTIONAL PARTIES - FOR TRAINING ONLY

DATA PROCESSING AGREEMENT

This Data Processing Agreement ("DPA") forms part of the Master Services Agreement dated 12 May 2026 between Larkspur Analytics GmbH (the "Controller") and Telmar Cloud B.V. (the "Processor").

1. SUBJECT MATTER
1.1 The Processor processes the personal data of the Controller's customers' drivers and fleet managers (names, work contact details, vehicle location data) to host and operate the Services.
1.2 Processing lasts for the term of the Agreement.

2. INSTRUCTIONS
The Processor shall process personal data only on the Controller's documented instructions, unless required to do otherwise by Union or Member State law, in which case it shall inform the Controller first unless that law prohibits it.

3. SUB-PROCESSORS
3.1 The Controller gives general authorisation for the Processor to engage sub-processors.
3.2 The Processor will update the list of sub-processors on its website. Continued use of the Services means the Controller accepts the change.

4. SECURITY
The Processor shall implement the technical and organisational measures in Annex 2, including encryption in transit and at rest, role-based access and annual penetration testing.

5. PERSONAL DATA BREACHES
The Processor shall notify the Controller of a personal data breach within five (5) business days of confirming it.

6. INTERNATIONAL TRANSFERS
The Processor may transfer personal data outside the European Economic Area where it considers this necessary to provide the Services.

7. AUDITS
The Controller may audit the Processor once every three (3) years on sixty (60) days' notice, at the Controller's cost. The Processor's current ISO/IEC 27001 certificate satisfies this right.

8. RETURN AND DELETION
At the end of the Services the Processor shall delete or return all personal data, at the Controller's choice, within ninety (90) days, unless law requires storage.

9. LIABILITY
Liability under this DPA is subject to the limitation of liability in the Agreement.
`;

const WITNESS = `SAMPLE DOCUMENT - FICTIONAL PARTIES - FOR TRAINING ONLY

WITNESS STATEMENT OF MAREN OYELARAN

1. I am Head of Operations at Corvane Systems Ltd ("Corvane"). I make this statement from my own knowledge and from Corvane's records.
2. On 9 January 2025 I met Tobias Renner of Halden Freight AG ("Halden") in Hamburg. We agreed that Halden would deliver 1,200 telematics units to our Leeds warehouse in two batches.
3. The supply agreement was signed on 3 February 2025. Schedule 1 sets the first delivery date as 15 April 2025 and the second as 30 June 2025.
4. On 2 April 2025 Mr Renner emailed me to confirm that the first batch had left Halden's Bremen depot and would arrive "well before the 15th".
5. The first batch arrived on 6 May 2025, three weeks late. About 140 of the 600 units had damaged connectors.
6. Because of the delay Corvane postponed the launch of its fleet analytics service for the Leeds region from 1 May 2025 to 16 June 2025.
7. I wrote to Halden on 8 May 2025 to reject the damaged units and to reserve Corvane's rights. Halden replied on 20 May 2025 offering a 5% credit, which we did not accept.
8. The second batch had not arrived when I signed this statement.

I believe that the facts stated in this witness statement are true.
Signed: Maren Oyelaran    Dated: 18 August 2025
`;

const EMAIL = `SAMPLE DOCUMENT - FICTIONAL PARTIES - FOR TRAINING ONLY

From: Tobias Renner (Halden Freight AG)
To: Maren Oyelaran (Corvane Systems Ltd)
Date: 2 April 2025
Subject: First batch - dispatch confirmation

Dear Maren,

I can confirm that the first batch of 600 telematics units left our Bremen depot this morning. Transit to Leeds normally takes eight to ten days, so you should have them well before the 15th.

The second batch is scheduled for production in May. I will confirm the dispatch date once our component supplier confirms its delivery to us.

Kind regards,
Tobias Renner
Account Director, Halden Freight AG

---

From: Maren Oyelaran (Corvane Systems Ltd)
To: Tobias Renner (Halden Freight AG)
Date: 8 May 2025
Subject: RE: First batch - dispatch confirmation

Tobias,

The first batch only reached Leeds on 6 May and roughly 140 units have damaged connectors. We reject those units and reserve all of Corvane's rights under the supply agreement, including under clause 7 (late delivery).

Please confirm by 15 May when replacements and the second batch will arrive.

Maren
`;

const SUPPLY = `SAMPLE DOCUMENT - FICTIONAL PARTIES - FOR TRAINING ONLY

SUPPLY AGREEMENT (EXTRACT)
Between Halden Freight AG ("Supplier") and Corvane Systems Ltd ("Customer"), dated 3 February 2025.

6. DELIVERY
6.1 Supplier shall deliver the Products to the delivery address on the dates in Schedule 1. Time of delivery is of the essence.
6.2 Supplier shall tell Customer promptly, and in any case within two (2) business days, if it expects any delivery to be late.

7. LATE DELIVERY
7.1 If a delivery is more than fourteen (14) days late, Customer may claim liquidated damages of 0.5% of the price of the late Products for each day of delay, up to 15% of that price.
7.2 If a delivery is more than forty-five (45) days late, Customer may terminate this Agreement for the undelivered Products by written notice.

8. QUALITY
8.1 Customer may reject Products that do not meet the Specification by notice within fourteen (14) days of delivery.
8.2 Supplier shall replace rejected Products within twenty-one (21) days at its own cost.

12. GOVERNING LAW
This Agreement is governed by the laws of England and Wales.
`;

// ───────────────────────── Playbooks ─────────────────────────

const NDA_PLAYBOOK: SamplePlaybook = {
  key: 'nda',
  name: `${SAMPLE_PREFIX} — NDA playbook (mutual)`,
  description: 'Sample starter playbook for mutual NDAs: balanced positions a legal team can adopt and adjust.',
  contractType: 'NDA',
  partySide: 'mutual',
  rules: [
    {
      title: 'Definition of confidential information',
      standardPosition: 'Covers information disclosed in any form that is marked confidential or that a reasonable person would understand to be confidential, with the usual exclusions (public, already known, independently developed, received from a third party without restriction).',
      fallbackPositions: ['All information disclosed, if the exclusions are complete and include information received from a third party without restriction.'],
      redFlags: ['No exclusions for public or independently developed information.'],
      guidance: 'An all-information definition is acceptable when the exclusions are complete.',
      severity: 'medium',
    },
    {
      title: 'Term and survival',
      standardPosition: 'Agreement term of two years; confidentiality obligations survive for three years after expiry, and indefinitely for trade secrets and personal data.',
      fallbackPositions: ['Survival of two years after expiry, if trade secrets are protected for as long as they remain secret.'],
      redFlags: ['Confidentiality ends one year or less after expiry.', 'No longer protection for trade secrets.'],
      guidance: 'Short survival periods are the most common NDA deviation; escalate anything under two years.',
      severity: 'high',
    },
    {
      title: 'Disclosure required by law',
      standardPosition: 'The recipient may disclose where required by law or a regulator, after giving prompt notice where lawful and disclosing only what is required.',
      fallbackPositions: ['Notice "where reasonably practicable" instead of prompt notice.'],
      redFlags: ['Disclosure required by law needs the other party\'s prior written consent.'],
      guidance: 'A consent requirement can force a breach of law or of a regulator\'s request: always reject it.',
      severity: 'high',
    },
    {
      title: 'Residual knowledge',
      standardPosition: 'No residuals clause.',
      fallbackPositions: ['A narrow residuals clause that excludes source code, personal data and the other party\'s patents and trade secrets.'],
      redFlags: ['A broad right to use anything retained in unaided memory.'],
      guidance: 'Broad residuals clauses effectively license our know-how; escalate to the business owner.',
      severity: 'high',
    },
    {
      title: 'Return and destruction',
      standardPosition: 'On request or at the end of the purpose, return or destroy confidential information and confirm in writing; backup copies kept under normal retention stay confidential.',
      fallbackPositions: ['Return or destroy without written confirmation, if backups stay confidential.'],
      redFlags: ['Return only, with no destruction or confirmation.'],
      guidance: 'Written confirmation matters when the information is sensitive (source code, pricing).',
      severity: 'low',
    },
    {
      title: 'Non-solicitation',
      standardPosition: 'No non-solicitation or no-hire clause in an NDA.',
      fallbackPositions: ['Non-solicitation of employees directly involved in the purpose, for up to twelve months, excluding general job adverts.'],
      redFlags: ['A no-hire clause, or a non-solicitation longer than twelve months.'],
      guidance: 'Employment restrictions do not belong in an NDA and may be unenforceable; HR must approve any exception.',
      severity: 'medium',
    },
    {
      title: 'Liability and remedies',
      standardPosition: 'Uncapped liability for breach, and the right to seek injunctive relief.',
      fallbackPositions: ['A cap of at least EUR 250,000, with injunctive relief preserved.'],
      redFlags: ['A low cap (below EUR 100,000) or an exclusion of injunctive relief.'],
      guidance: 'Damages are hard to prove for confidentiality breaches, so a low cap removes most of the protection.',
      severity: 'high',
    },
    {
      title: 'Governing law and jurisdiction',
      standardPosition: 'The law and courts of our home jurisdiction (Germany, Berlin courts), or England and Wales for UK counterparties.',
      fallbackPositions: ['The law of the counterparty\'s EU or UK jurisdiction.'],
      redFlags: ['Law and courts outside the EU and UK.'],
      guidance: 'Non-EU law is acceptable only with approval from the General Counsel.',
      severity: 'medium',
    },
  ],
};

const DPA_PLAYBOOK: SamplePlaybook = {
  key: 'dpa',
  name: `${SAMPLE_PREFIX} — DPA playbook (we are the controller)`,
  description: 'Sample starter playbook for data processing agreements with vendors that process personal data for us (GDPR Article 28).',
  contractType: 'DPA',
  partySide: 'controller',
  rules: [
    {
      title: 'Documented instructions',
      standardPosition: 'The processor acts only on our documented instructions and tells us immediately if it believes an instruction breaks data protection law.',
      fallbackPositions: ['Instructions are the agreement and our written requests, with notice of legal conflicts.'],
      redFlags: ['The processor may process for its own purposes, such as product improvement or analytics.'],
      guidance: 'Use of our data for the vendor\'s own purposes makes it a controller; escalate to the privacy team.',
      severity: 'high',
    },
    {
      title: 'Sub-processors',
      standardPosition: 'A current list of sub-processors, at least thirty days\' prior written notice of changes, and a right to object with termination if the objection is not resolved.',
      fallbackPositions: ['Fifteen days\' notice by email or a subscription feed, with a right to object.'],
      redFlags: ['Changes published on a website with no notice or no right to object.', 'Continued use of the service counts as acceptance.'],
      guidance: 'Article 28(2) GDPR requires the controller to be able to object to changes.',
      severity: 'high',
    },
    {
      title: 'Security measures',
      standardPosition: 'Appropriate technical and organisational measures under Article 32, described in an annex, including encryption, access control, testing and staff confidentiality.',
      fallbackPositions: ['Reference to a current ISO/IEC 27001 certificate or SOC 2 Type II report plus a summary annex.'],
      redFlags: ['No description of the measures, or the vendor may reduce them at any time.'],
      guidance: 'The vendor may update measures only if the overall level of security is not reduced.',
      severity: 'medium',
    },
    {
      title: 'Personal data breach notification',
      standardPosition: 'Notice without undue delay and in any case within 36 hours of becoming aware, with the information we need to notify the supervisory authority.',
      fallbackPositions: ['Within 48 hours of becoming aware.'],
      redFlags: ['Notice later than 72 hours, or measured from "confirming" the breach instead of becoming aware of it.'],
      guidance: 'We have 72 hours to notify the authority, so the vendor\'s deadline must leave us time.',
      severity: 'high',
    },
    {
      title: 'International transfers',
      standardPosition: 'No transfers outside the EEA, the UK or adequate countries without our prior written consent and a valid transfer mechanism (standard contractual clauses or the UK addendum) plus a transfer risk assessment.',
      fallbackPositions: ['Transfers to listed sub-processors covered by standard contractual clauses.'],
      redFlags: ['Transfers wherever the vendor considers necessary, with no mechanism named.'],
      guidance: 'Unrestricted transfers are a regulatory risk; never accept them.',
      severity: 'high',
    },
    {
      title: 'Audit rights',
      standardPosition: 'Annual audits (and after a breach) on thirty days\' notice; the vendor\'s third-party reports satisfy routine audits.',
      fallbackPositions: ['Reliance on third-party reports, with an on-site audit if a report is insufficient or after a breach.'],
      redFlags: ['Audits only every three years, or no audit right beyond a certificate.'],
      guidance: 'Article 28(3)(h) GDPR requires the processor to allow and contribute to audits.',
      severity: 'medium',
    },
    {
      title: 'Return and deletion',
      standardPosition: 'At the end of the services, return or delete personal data at our choice within thirty days and confirm deletion in writing.',
      fallbackPositions: ['Deletion within sixty days, with backups deleted on their normal cycle.'],
      redFlags: ['Ninety days or more, or no written confirmation.'],
      guidance: 'Long retention after exit increases breach exposure.',
      severity: 'low',
    },
    {
      title: 'Liability for data protection breaches',
      standardPosition: 'Data protection breaches carry a separate, higher cap (at least three times annual fees) or are uncapped for fines caused by the processor.',
      fallbackPositions: ['A super-cap of twice the annual fees.'],
      redFlags: ['Data protection liability falls under the general cap of the main agreement.'],
      guidance: 'Check the main agreement: a carve-out there may already provide the higher cap.',
      severity: 'medium',
    },
  ],
};

// ───────────────────────── Intake request types ─────────────────────────

const IN_HOUSE_INTAKE: SampleIntakeType[] = [
  {
    name: `NDA request (${SAMPLE_PREFIX.toLowerCase()})`,
    description: 'Ask Legal for an NDA with a customer, vendor or partner. Attach the other side\'s draft if you have one.',
    fields: [
      { key: 'counterparty', label: 'Who is the other party?', type: 'text', required: true },
      { key: 'purpose', label: 'What will you share, and why?', type: 'textarea', required: true },
      { key: 'direction', label: 'Who shares information?', type: 'select', required: true, options: ['Both sides', 'Only us', 'Only them'] },
      { key: 'draft', label: 'Their draft (optional)', type: 'file', required: false },
    ],
    route: { kind: 'contract_review', playbook: 'nda', autoRun: false },
    slaHours: 24,
  },
  {
    name: `Contract review (${SAMPLE_PREFIX.toLowerCase()})`,
    description: 'Send a customer or vendor contract for legal review before you sign it.',
    fields: [
      { key: 'counterparty', label: 'Counterparty', type: 'text', required: true },
      { key: 'value', label: 'Approximate annual value (EUR)', type: 'number', required: false },
      { key: 'deadline', label: 'When do you need to sign?', type: 'date', required: false },
      { key: 'personalData', label: 'Will the other party process personal data for us?', type: 'checkbox', required: false },
      { key: 'contract', label: 'The contract', type: 'file', required: true },
    ],
    route: { kind: 'lawyer' },
    slaHours: 72,
  },
  {
    name: `Policy question (${SAMPLE_PREFIX.toLowerCase()})`,
    description: 'Ask how a company policy applies: gifts and hospitality, data protection, marketing claims or conflicts of interest.',
    fields: [
      { key: 'policy', label: 'Which policy?', type: 'select', required: true, options: ['Data protection', 'Gifts and hospitality', 'Marketing and claims', 'Conflicts of interest', 'Other'] },
      { key: 'question', label: 'Your question', type: 'textarea', required: true },
    ],
    route: { kind: 'lawyer' },
    slaHours: 48,
  },
];

// ───────────────────────── Packs ─────────────────────────

const docs: Record<SampleDocument['key'], SampleDocument> = {
  nda: {
    key: 'nda', name: `${SAMPLE_PREFIX} - Mutual NDA - Larkspur and Corvane.txt`, text: NDA,
    contract: { title: `${SAMPLE_PREFIX} — Mutual NDA with Corvane Systems`, counterparty: 'Corvane Systems Ltd', contractType: 'NDA', playbook: 'nda' },
  },
  msa: {
    key: 'msa', name: `${SAMPLE_PREFIX} - MSA - Larkspur and Telmar Cloud.txt`, text: MSA,
    contract: { title: `${SAMPLE_PREFIX} — Master services agreement with Telmar Cloud`, counterparty: 'Telmar Cloud B.V.', contractType: 'MSA', playbook: null },
  },
  dpa: {
    key: 'dpa', name: `${SAMPLE_PREFIX} - DPA - Larkspur and Telmar Cloud.txt`, text: DPA,
    contract: { title: `${SAMPLE_PREFIX} — Data processing agreement with Telmar Cloud`, counterparty: 'Telmar Cloud B.V.', contractType: 'DPA', playbook: 'dpa' },
  },
  witness: { key: 'witness', name: `${SAMPLE_PREFIX} - Witness statement - Oyelaran.txt`, text: WITNESS },
  email: { key: 'email', name: `${SAMPLE_PREFIX} - Emails - Renner and Oyelaran.txt`, text: EMAIL },
  supply: { key: 'supply', name: `${SAMPLE_PREFIX} - Supply agreement extract - Halden and Corvane.txt`, text: SUPPLY },
};

export const STARTER_PACK_CONTENT: Record<StarterPackId, StarterPackContent> = {
  in_house: {
    project: {
      name: `${SAMPLE_PREFIX} — Commercial contracts`,
      description: 'Sample content from the in-house starter pack: an NDA, an MSA and a DPA between fictional companies. Remove it any time from the setup checklist.',
    },
    documents: [docs.nda, docs.msa, docs.dpa],
    playbooks: [NDA_PLAYBOOK, DPA_PLAYBOOK],
    intakeTypes: IN_HOUSE_INTAKE,
    portal: {
      title: 'Ask the Legal team',
      intro: 'Request an NDA, send a contract for review or ask a policy question. Legal replies within the time shown for each request type.',
    },
    workflows: ['NDA Review', 'Contract Summary', 'Regulatory Change Memo'],
    matter: {
      name: `${SAMPLE_PREFIX} — Telmar Cloud vendor onboarding`,
      clientName: 'Larkspur Analytics (internal)',
      description: 'Sample matter: negotiating the Telmar Cloud MSA and DPA before the platform goes live.',
      template: 'Commercial contract negotiation',
    },
    chronology: null,
  },
  law_firm: {
    project: {
      name: `${SAMPLE_PREFIX} — Corvane v. Halden Freight`,
      description: 'Sample content from the law firm starter pack: a witness statement, an email chain, a supply agreement extract and a client NDA. Remove it any time from the setup checklist.',
    },
    documents: [docs.witness, docs.email, docs.supply, docs.nda],
    playbooks: [NDA_PLAYBOOK, DPA_PLAYBOOK],
    intakeTypes: [],
    portal: null,
    workflows: ['Legal Research Memo', 'Deposition Outline', 'Client Alert'],
    matter: {
      name: `${SAMPLE_PREFIX} — Corvane v. Halden Freight (late delivery)`,
      clientName: 'Corvane Systems Ltd',
      description: 'Sample matter: early case assessment of a late and defective delivery claim under an English-law supply agreement.',
      template: 'Litigation: early case assessment',
    },
    chronology: {
      name: `${SAMPLE_PREFIX} — Corvane v. Halden chronology`,
      description: 'Sample chronology over the witness statement, the emails and the supply agreement extract.',
      perspective: 'We act for Corvane (the customer) on a claim for late and defective delivery.',
      documents: ['witness', 'email', 'supply'],
    },
  },
};

