import { BookOpen, FileSearch, FolderLock, Gavel, Layers, Plug, Table2, Workflow, FileText, type LucideIcon } from 'lucide-react';

// Phase 11 — B4: the nine product areas (slug = route segment = message key under site.product).
export const PRODUCT_SLUGS = ['assist', 'vault', 'grids', 'workflows', 'contracts', 'litigation', 'knowledge', 'office', 'platform'] as const;
export type ProductSlug = (typeof PRODUCT_SLUGS)[number];

export const PRODUCT_ROUTE: Record<ProductSlug, string> = {
  assist: 'assist', vault: 'vault', grids: 'review-grids', workflows: 'workflows-agents', contracts: 'contracts',
  litigation: 'litigation', knowledge: 'knowledge', office: 'office', platform: 'platform',
};
export const ROUTE_TO_SLUG = Object.fromEntries(Object.entries(PRODUCT_ROUTE).map(([k, v]) => [v, k])) as Record<string, ProductSlug>;
export const productHref = (s: ProductSlug) => `/product/${PRODUCT_ROUTE[s]}`;

export const PRODUCT_ICON: Record<ProductSlug, LucideIcon> = {
  assist: FileSearch, vault: FolderLock, grids: Table2, workflows: Workflow, contracts: FileText,
  litigation: Gavel, knowledge: BookOpen, office: Plug, platform: Layers,
};

export const LEGAL_DOCS = ['terms', 'privacy', 'dpa', 'acceptable-use', 'ai-terms'] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];
export const LEGAL_KEY: Record<LegalDoc, string> = { terms: 'terms', privacy: 'privacy', dpa: 'dpa', 'acceptable-use': 'acceptableUse', 'ai-terms': 'aiTerms' };
