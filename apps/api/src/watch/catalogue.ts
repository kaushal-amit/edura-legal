import type { WatchFeedKind } from '@edura/shared';

/**
 * Phase 8 - H2: seed catalogue of public feeds by regulator and jurisdiction. Admins switch them on with one click, which
 * creates a workspace feed. Every URL below was fetched with the Watch fetcher and parsed on 2026-11-12; entries that
 * returned errors, bot checks or non-feed pages (OFAC, FinCEN, ICO, ASIC, ACCC, EUR-Lex OJ, legislation.gov.uk, EDPS,
 * European Parliament, EDPB news) were left out.
 */
export interface CatalogueEntry {
  key: string;
  name: string;
  regulator: string;
  jurisdiction: string;
  url: string;
  kind: WatchFeedKind;
  description: string;
}

const fr = (agency: string) => `https://www.federalregister.gov/api/v1/documents.json?conditions%5Bagencies%5D%5B%5D=${agency}&order=newest&per_page=40`;

export const WATCH_CATALOGUE: CatalogueEntry[] = [
  // United States
  { key: 'us-fr-sec', name: 'Federal Register: SEC documents', regulator: 'Securities and Exchange Commission', jurisdiction: 'US', url: fr('securities-and-exchange-commission'), kind: 'federal_register', description: 'Rules, proposed rules and notices published by the SEC.' },
  { key: 'us-fr-cfpb', name: 'Federal Register: CFPB documents', regulator: 'Consumer Financial Protection Bureau', jurisdiction: 'US', url: fr('consumer-financial-protection-bureau'), kind: 'federal_register', description: 'Consumer finance rules and notices.' },
  { key: 'us-fr-ftc', name: 'Federal Register: FTC documents', regulator: 'Federal Trade Commission', jurisdiction: 'US', url: fr('federal-trade-commission'), kind: 'federal_register', description: 'Competition and consumer protection rules and notices.' },
  { key: 'us-fr-treasury', name: 'Federal Register: Treasury documents', regulator: 'Department of the Treasury', jurisdiction: 'US', url: fr('treasury-department'), kind: 'federal_register', description: 'Sanctions, tax and banking notices (including OFAC actions).' },
  { key: 'us-fr-fincen', name: 'Federal Register: FinCEN documents', regulator: 'Financial Crimes Enforcement Network', jurisdiction: 'US', url: fr('financial-crimes-enforcement-network'), kind: 'federal_register', description: 'Anti-money-laundering rules and special measures.' },
  { key: 'us-fr-doj', name: 'Federal Register: DOJ documents', regulator: 'Department of Justice', jurisdiction: 'US', url: fr('justice-department'), kind: 'federal_register', description: 'Rules and notices from the Department of Justice.' },
  { key: 'us-fr-epa', name: 'Federal Register: EPA documents', regulator: 'Environmental Protection Agency', jurisdiction: 'US', url: fr('environmental-protection-agency'), kind: 'federal_register', description: 'Environmental rules and approvals.' },
  { key: 'us-fr-hhs', name: 'Federal Register: HHS documents', regulator: 'Department of Health and Human Services', jurisdiction: 'US', url: fr('health-and-human-services-department'), kind: 'federal_register', description: 'Health and privacy (HIPAA) rules and notices.' },
  { key: 'us-fr-labor', name: 'Federal Register: Labor documents', regulator: 'Department of Labor', jurisdiction: 'US', url: fr('labor-department'), kind: 'federal_register', description: 'Employment and workplace rules and notices.' },
  { key: 'us-sec-enforcement', name: 'SEC litigation releases', regulator: 'Securities and Exchange Commission', jurisdiction: 'US', url: 'https://www.sec.gov/enforcement-litigation/litigation-releases/rss', kind: 'rss', description: 'Civil enforcement actions filed by the SEC.' },
  { key: 'us-sec-speeches', name: 'SEC speeches and statements', regulator: 'Securities and Exchange Commission', jurisdiction: 'US', url: 'https://www.sec.gov/news/speeches-statements.rss', kind: 'rss', description: 'Commissioner and staff speeches and statements.' },
  { key: 'us-cfpb-news', name: 'CFPB newsroom', regulator: 'Consumer Financial Protection Bureau', jurisdiction: 'US', url: 'https://www.consumerfinance.gov/about-us/newsroom/feed/', kind: 'rss', description: 'Press releases from the CFPB.' },
  { key: 'us-doj-news', name: 'DOJ press releases', regulator: 'Department of Justice', jurisdiction: 'US', url: 'https://www.justice.gov/news/rss?m=1', kind: 'rss', description: 'Enforcement and policy announcements from the Department of Justice.' },
  { key: 'us-ftc-press', name: 'FTC press releases', regulator: 'Federal Trade Commission', jurisdiction: 'US', url: 'https://www.ftc.gov/feeds/press-release.xml', kind: 'rss', description: 'Enforcement and policy announcements from the FTC.' },
  { key: 'us-nist-news', name: 'NIST news', regulator: 'National Institute of Standards and Technology', jurisdiction: 'US', url: 'https://www.nist.gov/news-events/news/rss.xml', kind: 'rss', description: 'Cybersecurity and AI standards news.' },
  // European Union
  { key: 'eu-esma', name: 'ESMA news', regulator: 'European Securities and Markets Authority', jurisdiction: 'EU', url: 'https://www.esma.europa.eu/rss.xml', kind: 'rss', description: 'Securities markets supervision and consultations.' },
  { key: 'eu-eba', name: 'EBA news', regulator: 'European Banking Authority', jurisdiction: 'EU', url: 'https://www.eba.europa.eu/rss.xml', kind: 'rss', description: 'Banking regulation news and consultations.' },
  { key: 'eu-ecb', name: 'ECB press, speeches and interviews', regulator: 'European Central Bank', jurisdiction: 'EU', url: 'https://www.ecb.europa.eu/rss/press.html', kind: 'rss', description: 'Central bank and banking supervision announcements.' },
  { key: 'eu-edpb', name: 'EDPB news', regulator: 'European Data Protection Board', jurisdiction: 'EU', url: 'https://www.edpb.europa.eu/rss.xml', kind: 'rss', description: 'GDPR guidance, opinions and statements.' },
  { key: 'eu-council', name: 'Council of the EU press releases', regulator: 'Council of the European Union', jurisdiction: 'EU', url: 'https://www.consilium.europa.eu/en/rss/pressreleases.ashx', kind: 'rss', description: 'Adopted legislation and sanctions decisions.' },
  // United Kingdom
  { key: 'uk-cma', name: 'CMA: publications and cases', regulator: 'Competition and Markets Authority', jurisdiction: 'UK', url: 'https://www.gov.uk/government/organisations/competition-and-markets-authority.atom', kind: 'atom', description: 'Merger inquiries, market studies and enforcement.' },
  { key: 'uk-hmt', name: 'HM Treasury: publications', regulator: 'HM Treasury', jurisdiction: 'UK', url: 'https://www.gov.uk/government/organisations/hm-treasury.atom', kind: 'atom', description: 'Financial services policy, sanctions and tax.' },
  { key: 'uk-dsit', name: 'DSIT: publications', regulator: 'Department for Science, Innovation and Technology', jurisdiction: 'UK', url: 'https://www.gov.uk/government/organisations/department-for-science-innovation-and-technology.atom', kind: 'atom', description: 'Digital, data and AI policy.' },
  { key: 'uk-ofcom', name: 'Ofcom: publications', regulator: 'Ofcom', jurisdiction: 'UK', url: 'https://www.gov.uk/government/organisations/ofcom.atom', kind: 'atom', description: 'Communications and online safety regulation.' },
  { key: 'uk-boe', name: 'Bank of England news', regulator: 'Bank of England', jurisdiction: 'UK', url: 'https://www.bankofengland.co.uk/rss/news', kind: 'rss', description: 'Monetary policy and prudential regulation news.' },
  // Other
  { key: 'ca-gazette', name: 'Canada Gazette, Part I', regulator: 'Government of Canada', jurisdiction: 'CA', url: 'https://gazette.gc.ca/rss/p1-eng.xml', kind: 'rss', description: 'Proposed federal regulations and notices.' },
];

export const catalogueEntry = (key: string) => WATCH_CATALOGUE.find((e) => e.key === key);
