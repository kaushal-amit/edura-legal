import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ExportContextInterceptor } from './export-context.interceptor.js';
import { OfficeP8Controller } from './office-p8.controller.js';

// Phase 8 — F: Office files edited in place (new versions), file versions, export formatting and Word templates.
// The interceptor is global: every .docx export picks up the caller's saved formatting and template.
@Module({ controllers: [OfficeP8Controller], providers: [{ provide: APP_INTERCEPTOR, useClass: ExportContextInterceptor }] })
export class OfficeP8Module {}
