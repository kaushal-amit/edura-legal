// Phase 13 — L1: Ask Legal (business self-service) — routing rules, topic classifier, guarded answers, NDA template.
export {
  classifyAskLegalTopic, matchAskLegalRule, defaultAskLegalRules, amountsIn as askLegalAmounts, routeTopicsOf as askLegalRouteTopics,
  containsPhrase as askLegalContainsPhrase, ROUTE_TOPIC_LEXICON as ASK_LEGAL_ROUTE_LEXICON, type AskLegalRuleMatch,
} from './rules.js';
export {
  relevantKnowledge, mockAskLegalAnswer, draftAskLegalAnswer, checkAskLegalAnswer, askLegalTerms, bestSentence as askLegalBestSentence,
  NOT_COVERED as ASK_LEGAL_NOT_COVERED, ASK_LEGAL_SYSTEM,
  type AskLegalKnowledge, type AskLegalNumberedSource, type AskLegalCheck, type AskLegalAnswerInput,
} from './answer.js';
export { DEFAULT_NDA_TEMPLATE, checkNdaRequest, renderNda, type NdaCheck } from './nda.js';
