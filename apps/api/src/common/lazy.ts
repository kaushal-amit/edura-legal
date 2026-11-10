/**
 * Lazy accessors for the heavier sibling packages, so the API can boot (and the auth / CRUD
 * routes can be tested) without loading the AI, retrieval or sources stacks up front.
 */
type AiModule = typeof import('@edura/ai');
type RetrievalModule = typeof import('@edura/retrieval');
type SourcesModule = typeof import('@edura/sources');

let _ai: AiModule | undefined;
let _retrieval: RetrievalModule | undefined;
let _sources: SourcesModule | undefined;

export function ai(): AiModule {
  return (_ai ??= require('@edura/ai') as AiModule);
}
export function retrieval(): RetrievalModule {
  return (_retrieval ??= require('@edura/retrieval') as RetrievalModule);
}
export function sources(): SourcesModule {
  return (_sources ??= require('@edura/sources') as SourcesModule);
}
