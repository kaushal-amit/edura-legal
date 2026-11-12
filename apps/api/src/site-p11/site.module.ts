import { Module } from '@nestjs/common';
import { AcademyController, StatusController } from './site.controller.js';

/** Phase 11 — B4: public status endpoint and Academy lesson progress. */
@Module({ controllers: [StatusController, AcademyController] })
export class SiteP11Module {}
