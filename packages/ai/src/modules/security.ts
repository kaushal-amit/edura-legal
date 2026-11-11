// Phase 5 — Enterprise hardening: AI-side functions. Owned by agent S (see docs/06-phase5-contracts.md).
export { registerSecurityHooks, unregisterSecurityHooks, securityHooksRegistered } from '../security/hooks.js';
export {
  scanText as dlpScanText, redactText as dlpRedactText, DlpTokenizer, luhnValid, ibanValid, ssnValid, mapSegments as dlpMapSegments,
  compileCustomPattern as dlpCompileCustomPattern, validateCustomPatterns as dlpValidateCustomPatterns, tokenLabel as dlpTokenLabel,
  type DlpMatch, type DlpCustomPattern,
} from '../security/dlp.js';
export {
  applyDlpToRequest, dlpPromptFilter, loadDlpPolicy, invalidateDlpPolicy, previewDlp, policyFromRow as dlpPolicyFromRow,
  policyDTO as dlpPolicyDTO, dlpCheckUpload, dlpFilterExport, describeCounts as dlpDescribeCounts, DEFAULT_DLP_SCOPE, type DlpPolicy,
} from '../security/filter.js';
export { usageLimitGuard, usageSince, limitRatio, periodBounds, invalidateUsageLimits, type UsageTotals } from '../security/usage.js';
export {
  sendToSiem, shipSiemDestination, siemDestinationsDue, sendSiemTestEvent, pendingSiemEvents, signWebhook, siemBackoffMs,
  sealSiemSecret, siemOptions, validateSiemConfig, eventCategory as siemEventCategory, SIEM_BATCH, type SiemEvent, type ShipResult, type SiemOptions,
} from '../security/siem.js';
export {
  workspaceRegion, modelEndpointForRegion, modelEndpointForWorkspace, regionLocation, allRegionLocations, workspaceFileCount, invalidateWorkspaceRegion,
} from '../security/region.js';
export {
  resolveWorkspaceDataKey, testKeyConfig, enableCustomerKey, rotateCustomerKey, checkCustomerKey, disableCustomerKey, getKeyStatus,
  checkAllCustomerKeys, KeyUnavailableError, CMK_ONLY_SENTINEL, isCmkSentinel,
} from '../security/keys/service.js';
export { KeyProviderError, VaultTransitProvider, AwsKmsProvider, keyProviderFor, type KeyProvider, type ExternalKeySettings } from '../security/keys/providers.js';
export { signV4, type AwsCredentials } from '../security/keys/sigv4.js';
export { SecurityConfigError, assertEndpoint as securityAssertEndpoint, securityAudit } from '../security/common.js';
