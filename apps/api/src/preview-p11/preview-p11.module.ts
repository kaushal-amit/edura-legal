import { Module } from '@nestjs/common';
import { InsightsP11Controller } from './insights-p11.controller.js';
import { PreviewP11Controller } from './preview.controller.js';
import { SupportController } from './support.controller.js';

// Phase 11 — B3: preview terms, optional AI services, releases, sensitive exports, in-app support, Insights extras.
@Module({ controllers: [PreviewP11Controller, SupportController, InsightsP11Controller] })
export class PreviewP11Module {}
