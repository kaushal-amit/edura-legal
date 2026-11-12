import { Module } from '@nestjs/common';
import { OrgContextController } from './org-context.controller.js';
import { PlaybookInterviewController } from './playbook-interview.controller.js';

// Phase 8 - H1: organisation context document and the playbook builder interview. Imported by WatchModule (agent H's module);
// the lead can move the import to AppModule.
@Module({ controllers: [OrgContextController, PlaybookInterviewController] })
export class OrgContextP8Module {}
