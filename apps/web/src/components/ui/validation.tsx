'use client';
/**
 * Translated validation messages (Phase 10). Kept apart from form.tsx so the app layout can install the zod error
 * map without pulling react-hook-form into every page.
 */
import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { z, type ZodErrorMap } from 'zod';

// ── Translated zod messages ─────────────────────────────
export type T = (key: string, values?: Record<string, string | number>) => string;

/** Builds a zod error map that answers in the UI language (keys under `validation`). */
export function makeZodErrorMap(t: T): ZodErrorMap {
  return (issue, ctx) => {
    if (issue.message?.startsWith('validation.')) return { message: t(issue.message.slice('validation.'.length)) };
    switch (issue.code) {
      case z.ZodIssueCode.invalid_type:
        if (issue.received === 'undefined' || issue.received === 'null') return { message: t('required') };
        if (issue.expected === 'number') return { message: t('number') };
        return { message: t('invalid') };
      case z.ZodIssueCode.too_small:
        if (issue.type === 'string') return { message: Number(issue.minimum) <= 1 ? t('required') : t('minChars', { count: Number(issue.minimum) }) };
        if (issue.type === 'array' || issue.type === 'set') return { message: t('minItems', { count: Number(issue.minimum) }) };
        if (issue.type === 'number') return { message: t('minNumber', { min: Number(issue.minimum) }) };
        return { message: t('invalid') };
      case z.ZodIssueCode.too_big:
        if (issue.type === 'string') return { message: t('maxChars', { count: Number(issue.maximum) }) };
        if (issue.type === 'array' || issue.type === 'set') return { message: t('maxItems', { count: Number(issue.maximum) }) };
        if (issue.type === 'number') return { message: t('maxNumber', { max: Number(issue.maximum) }) };
        return { message: t('invalid') };
      case z.ZodIssueCode.invalid_string:
        if (issue.validation === 'email') return { message: t('email') };
        if (issue.validation === 'url') return { message: t('url') };
        return { message: t('invalid') };
      case z.ZodIssueCode.invalid_enum_value:
        return { message: t('choose') };
      default:
        return { message: issue.message && !issue.message.includes(' ') ? ctx.defaultError : (issue.message ?? ctx.defaultError) };
    }
  };
}

/**
 * Messages may be translation keys (`validation.passwordsMatch`): zod 3 does not run the error map for issues
 * that carry their own message, so keys are translated here when the error is shown.
 */
export function translateMessage(message: string | undefined, t: T): string | undefined {
  if (!message) return message;
  return message.startsWith('validation.') ? t(message.slice('validation.'.length)) : message;
}

/** Installs the translated zod error map for the current UI language (rendered once in Providers). */
export function ValidationMessages() {
  const t = useTranslations('validation') as unknown as T;
  useEffect(() => {
    z.setErrorMap(makeZodErrorMap(t));
  }, [t]);
  return null;
}

