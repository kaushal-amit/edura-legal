import { Module } from '@nestjs/common';
import { CaseLawP14Controller } from './caselaw-p14.controller.js';

// Phase 14 — P3: case-law connection per workspace and review-grid risk flags.
@Module({ controllers: [CaseLawP14Controller] })
export class CaseLawP14Module {}
