import { Module } from '@nestjs/common';
import { GridsP7Controller } from './grids-p7.controller.js';
import { GridsP7Service } from './grids-p7.service.js';

// Phase 7 — B: review grid upgrades (cell state, comments, rows and file groups, settings, conditional columns,
// grids home, background exports, natural-language table actions). Register in AppModule imports.
@Module({ controllers: [GridsP7Controller], providers: [GridsP7Service], exports: [GridsP7Service] })
export class GridsP7Module {}
