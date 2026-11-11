import { Module } from '@nestjs/common';
import { ExportsP7Controller } from './exports-p7.controller.js';
import { MemoryP7Controller } from './memory-p7.controller.js';
import { OutlookP7Controller } from './outlook-p7.controller.js';

// Phase 7 — F: generated files (.xlsx / .pptx / .pdf), memory confirmation + citations + group switch, Outlook inbox triage.
@Module({ controllers: [ExportsP7Controller, MemoryP7Controller, OutlookP7Controller] })
export class FilesP7Module {}
