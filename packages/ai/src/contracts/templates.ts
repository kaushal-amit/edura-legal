import type { PlaybookRuleInput, PlaybookSeverity } from '@edura/shared';

/** A built-in playbook that a workspace can create with POST /playbooks/seed. */
export interface ContractPlaybookTemplate {
  name: string;
  description: string;
  contractType: string;
  partySide: string;
  rules: Array<Required<Omit<PlaybookRuleInput, 'id'>> & { severity: PlaybookSeverity }>;
}

/**
 * Rules are written so that both a real model and the deterministic mock heuristic can apply them:
 * titles name the clause topic plainly, red flags are short and concrete.
 */
export const CONTRACT_PLAYBOOK_TEMPLATES: ContractPlaybookTemplate[] = [
  {
    name: 'Mutual NDA (recipient)',
    description: 'Positions for reviewing a mutual non-disclosure agreement where we mainly receive confidential information (e.g. evaluating a deal or a vendor).',
    contractType: 'NDA',
    partySide: 'recipient',
    rules: [
      {
        title: 'Definition of confidential information',
        standardPosition: 'Confidential Information is limited to non-public information disclosed for the Purpose that is marked or identified as confidential at the time of disclosure, or that a reasonable person would understand to be confidential.',
        fallbackPositions: ['Oral or visual disclosures are covered only if identified as confidential at the time and summarised in writing within 30 days.'],
        redFlags: ['all information whether or not marked as confidential', 'information disclosed before the effective date without limit'],
        guidance: 'A very broad definition makes compliance impossible to track. Push for marking or a reasonableness standard.',
        severity: 'medium',
      },
      {
        title: 'Exclusions from confidential information',
        standardPosition: 'Information is excluded if it is or becomes public through no fault of the recipient, was already known to the recipient, is independently developed without use of the Confidential Information, or is lawfully received from a third party without restriction.',
        fallbackPositions: ['The recipient bears the burden of proving an exclusion applies, using contemporaneous written records.'],
        redFlags: ['no exclusions from confidential information', 'independently developed information is not excluded'],
        guidance: 'All four customary exclusions are essential for a recipient. Missing exclusions are a high-priority fix.',
        severity: 'high',
      },
      {
        title: 'Permitted use of confidential information',
        standardPosition: 'The recipient may use Confidential Information solely for the purpose of evaluating, negotiating and carrying out the proposed transaction (the Purpose).',
        fallbackPositions: ['Use for the Purpose and for related internal compliance and record-keeping.'],
        redFlags: ['use restricted without any defined purpose', 'any use requires prior written consent'],
        guidance: 'Make sure the Purpose is wide enough to cover the actual work, including negotiation and implementation.',
        severity: 'medium',
      },
      {
        title: 'Disclosure to representatives',
        standardPosition: 'The recipient may disclose Confidential Information to its affiliates, directors, employees, professional advisers, auditors and financing sources who need to know it for the Purpose and are bound by confidentiality obligations.',
        fallbackPositions: ['Disclosure to employees and professional advisers only, with the recipient responsible for their compliance.'],
        redFlags: ['disclosure to representatives requires prior written consent', 'no disclosure to professional advisers'],
        guidance: 'We must be able to involve advisers and affiliates without asking each time.',
        severity: 'medium',
      },
      {
        title: 'Compelled disclosure by law',
        standardPosition: 'The recipient may disclose Confidential Information where required by law, regulation, court order or a stock exchange, after giving prompt notice to the discloser where legally permitted and disclosing only what is required.',
        fallbackPositions: ['Reasonable cooperation, at the discloser\'s cost, if the discloser seeks a protective order.'],
        redFlags: ['no exception for disclosure required by law', 'must obtain consent before any legally required disclosure'],
        guidance: 'A legally compelled disclosure exception is mandatory for regulated clients.',
        severity: 'medium',
      },
      {
        title: 'Confidentiality term',
        standardPosition: 'The confidentiality obligations last for three years from the date of disclosure, except that trade secrets remain protected for as long as they qualify as trade secrets under applicable law.',
        fallbackPositions: ['Up to five years from the date of disclosure.'],
        redFlags: ['confidentiality obligations survive indefinitely', 'perpetual confidentiality obligations'],
        guidance: 'Perpetual obligations for all information are a red flag; limit to a fixed period with a trade-secret carve-out.',
        severity: 'high',
      },
      {
        title: 'Return or destruction of information',
        standardPosition: 'On written request the recipient will return or destroy the Confidential Information, but may keep copies held in automatic electronic back-up systems and copies it must keep by law or regulation, which remain confidential.',
        fallbackPositions: ['Certification of destruction by an officer on request.'],
        redFlags: ['immediate return or destruction of all copies with no retention exception', 'destruction of back-up copies'],
        guidance: 'Deleting all back-up copies is usually technically impossible; insist on the retention carve-out.',
        severity: 'low',
      },
      {
        title: 'Non-solicitation of employees',
        standardPosition: 'The agreement contains no non-solicitation or non-compete obligations.',
        fallbackPositions: ['A 12-month restriction on actively soliciting employees met through the Purpose, with an exception for general advertisements.'],
        redFlags: ['shall not solicit or employ any employee', 'non-compete restriction'],
        guidance: 'Non-solicitation does not belong in an NDA. Delete, or narrow to active solicitation of people we actually met.',
        severity: 'high',
      },
      {
        title: 'Remedies and injunctive relief',
        standardPosition: 'Each party may seek injunctive relief for an actual or threatened breach, in addition to other remedies, without any indemnity or liquidated damages.',
        fallbackPositions: ['Equitable relief available without the need to post a bond.'],
        redFlags: ['liquidated damages for breach', 'recipient shall indemnify the discloser'],
        guidance: 'Indemnities and liquidated damages are not market for an NDA.',
        severity: 'medium',
      },
      {
        title: 'Governing law and jurisdiction',
        standardPosition: 'The agreement is governed by the laws of England and Wales and the courts of England and Wales have exclusive jurisdiction.',
        fallbackPositions: ['The laws of the State of New York with the courts of New York County.'],
        redFlags: ['governed by the laws of a jurisdiction where neither party is established', 'arbitration seated offshore'],
        guidance: 'Prefer our home law and courts; accept New York as a neutral fallback.',
        severity: 'medium',
      },
    ],
  },
  {
    name: 'SaaS MSA (customer)',
    description: 'Customer-side positions for a software-as-a-service master subscription or services agreement.',
    contractType: 'MSA',
    partySide: 'customer',
    rules: [
      {
        title: 'Limitation of liability',
        standardPosition: 'Each party\'s aggregate liability is capped at the greater of the fees paid or payable in the 12 months before the claim and USD 1,000,000, with uncapped liability for breach of confidentiality, data protection breaches, indemnities, fraud and wilful misconduct.',
        fallbackPositions: ['A cap equal to the fees paid in the 12 months before the claim, with a super-cap of three times annual fees for data protection breaches.'],
        redFlags: ['supplier liability capped at fees paid in the previous month', 'no liability for data breaches', 'customer liability unlimited'],
        guidance: 'The cap must be mutual and the carve-outs must cover data and confidentiality.',
        severity: 'high',
      },
      {
        title: 'Indemnification',
        standardPosition: 'The supplier will defend and indemnify the customer against third-party claims that the service infringes intellectual property rights, and against losses from the supplier\'s breach of data protection obligations.',
        fallbackPositions: ['Intellectual property infringement indemnity only, with the supplier controlling the defence.'],
        redFlags: ['customer shall indemnify the supplier for any claim', 'no intellectual property indemnity from the supplier'],
        guidance: 'An IP infringement indemnity from the vendor is non-negotiable for SaaS.',
        severity: 'high',
      },
      {
        title: 'Termination rights',
        standardPosition: 'The customer may terminate for convenience on 30 days\' written notice, and either party may terminate for material breach not cured within 30 days of notice.',
        fallbackPositions: ['Termination for convenience at the end of each subscription year on 60 days\' notice.'],
        redFlags: ['no termination for convenience', 'supplier may terminate for convenience at any time'],
        guidance: 'Ensure exit rights and an orderly data return on termination.',
        severity: 'medium',
      },
      {
        title: 'Change of control',
        standardPosition: 'The customer may terminate without penalty within 90 days after the supplier undergoes a change of control, and the supplier must notify the customer of any change of control.',
        fallbackPositions: ['Notice of a change of control within 30 days, with termination rights if the acquirer is a customer competitor.'],
        redFlags: ['supplier may assign on change of control without notice', 'change of control requires customer consent'],
        guidance: 'We need an exit if the vendor is acquired by a competitor.',
        severity: 'medium',
      },
      {
        title: 'Data protection and security',
        standardPosition: 'The supplier processes personal data only on the customer\'s documented instructions under a data processing agreement compliant with applicable data protection law, maintains appropriate technical and organisational security measures, and notifies the customer of a personal data breach without undue delay and in any event within 48 hours.',
        fallbackPositions: ['Breach notification within 72 hours with SOC 2 Type II certification maintained.'],
        redFlags: ['no data processing agreement', 'supplier may use customer data for any purpose'],
        guidance: 'A missing DPA is a compliance blocker for personal data.',
        severity: 'high',
      },
      {
        title: 'Intellectual property ownership',
        standardPosition: 'The customer owns all customer data and outputs generated from it; the supplier owns the service and its pre-existing intellectual property.',
        fallbackPositions: ['The customer owns customer data and receives a perpetual licence to outputs.'],
        redFlags: ['supplier owns all customer data', 'supplier owns all intellectual property in customer data'],
        guidance: 'Customer data and its derivatives must stay ours.',
        severity: 'high',
      },
      {
        title: 'Assignment',
        standardPosition: 'Neither party may assign the agreement without the other\'s prior written consent, except to an affiliate or a successor in a merger or sale of substantially all assets, on notice.',
        fallbackPositions: ['Mutual consent requirement with no unreasonable withholding.'],
        redFlags: ['supplier may assign without consent', 'customer may not assign to an affiliate'],
        guidance: 'Assignment rights should be mutual.',
        severity: 'low',
      },
      {
        title: 'Payment terms',
        standardPosition: 'Fees are invoiced annually in advance and payable within 45 days of a valid invoice; disputed amounts may be withheld in good faith; fee increases on renewal are capped at 5 percent.',
        fallbackPositions: ['Payment within 30 days with renewal increases capped at the consumer price index plus 2 percent.'],
        redFlags: ['payment within 7 days', 'late payment interest of 2 percent per month', 'unlimited price increases on renewal'],
        guidance: 'Watch renewal uplifts and aggressive late payment interest.',
        severity: 'medium',
      },
      {
        title: 'Service levels',
        standardPosition: 'The supplier commits to 99.9 percent monthly availability with service credits for failures and a termination right for repeated failures.',
        fallbackPositions: ['99.5 percent availability with service credits as the sole remedy.'],
        redFlags: ['no service level commitment', 'service levels may be changed by the supplier at any time'],
        guidance: 'Uptime commitments must be contractual, not a link to a web page the vendor can change.',
        severity: 'medium',
      },
      {
        title: 'Governing law and jurisdiction',
        standardPosition: 'The agreement is governed by the laws of the State of New York and the state and federal courts in New York County have exclusive jurisdiction.',
        fallbackPositions: ['The laws of England and Wales with the courts of England and Wales.'],
        redFlags: ['governed by the laws of a jurisdiction where neither party is established', 'supplier may bring claims in any jurisdiction'],
        guidance: 'Prefer New York law; accept English law as a fallback.',
        severity: 'medium',
      },
      {
        title: 'Confidentiality',
        standardPosition: 'Each party protects the other\'s confidential information with at least reasonable care, uses it only to perform the agreement, and the obligations survive for five years after termination.',
        fallbackPositions: ['Obligations survive for three years after termination.'],
        redFlags: ['confidentiality obligations apply only to the customer', 'no confidentiality obligations on the supplier'],
        guidance: 'Confidentiality must bind the vendor at least as strictly as us.',
        severity: 'medium',
      },
    ],
  },
];
