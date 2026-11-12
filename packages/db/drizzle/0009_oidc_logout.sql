-- Phase 9: OIDC sessions keep the ID token for RP-initiated logout (id_token_hint).
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "oidc_id_token" text;
