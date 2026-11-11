// Phase 3 — Intake: pure field validation for request answers (no I/O, unit tested).
import type { IntakeFieldDTO } from '@edura/shared';

export interface AnswerIssue { key: string; message: string }

export const INTAKE_ANSWER_MAX_CHARS = 5000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Check the format of the answers for a request type and normalise them. Unknown keys are dropped, and file
 * fields are not answers (their files are the attachments). Missing required details are NOT rejected here:
 * the requester can submit incomplete, and triage asks for what is missing (see `intakeAnswerGaps`).
 */
export function normalizeIntakeAnswers(
  fields: IntakeFieldDTO[],
  raw: Record<string, unknown>,
): { answers: Record<string, unknown>; issues: AnswerIssue[] } {
  const answers: Record<string, unknown> = {};
  const issues: AnswerIssue[] = [];
  for (const f of fields) {
    if (f.type === 'file') continue;
    const value = raw[f.key];
    const empty = value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
    if (empty) {
      if (f.type === 'checkbox' && raw[f.key] === false) answers[f.key] = false;
      continue;
    }
    switch (f.type) {
      case 'text':
      case 'textarea': {
        const s = String(value).trim();
        if (s.length > INTAKE_ANSWER_MAX_CHARS) issues.push({ key: f.key, message: `${f.label} is too long` });
        else answers[f.key] = s;
        break;
      }
      case 'select': {
        const s = String(value).trim();
        if (!(f.options ?? []).includes(s)) issues.push({ key: f.key, message: `${f.label} must be one of the listed options` });
        else answers[f.key] = s;
        break;
      }
      case 'date': {
        const s = String(value).trim();
        if (!isValidDate(s)) issues.push({ key: f.key, message: `${f.label} must be a date (YYYY-MM-DD)` });
        else answers[f.key] = s;
        break;
      }
      case 'number': {
        const n = typeof value === 'number' ? value : Number(String(value).trim());
        if (!Number.isFinite(n)) issues.push({ key: f.key, message: `${f.label} must be a number` });
        else answers[f.key] = n;
        break;
      }
      case 'checkbox':
        answers[f.key] = value === true || value === 'true' || value === 'on';
        break;
    }
  }
  return { answers, issues };
}

/**
 * Plain-English questions for required details still missing from a request: empty required answers and
 * required file fields when no file is attached.
 */
export function intakeAnswerGaps(fields: IntakeFieldDTO[], answers: Record<string, unknown>, fileCount: number): string[] {
  const gaps: string[] = [];
  for (const f of fields) {
    if (!f.required) continue;
    if (f.type === 'file') {
      if (fileCount === 0) gaps.push(`Please attach the file for: ${f.label}`);
      continue;
    }
    if (f.type === 'checkbox') {
      if (answers[f.key] !== true) gaps.push(`Please confirm: ${f.label}`);
      continue;
    }
    const v = answers[f.key];
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
      gaps.push(`What is the ${f.label.toLowerCase()}?`);
    }
  }
  return gaps;
}
