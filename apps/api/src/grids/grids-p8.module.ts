import { Module } from '@nestjs/common';
import { GridsP7Module } from './grids-p7.module.js';
import { GridsP8Controller } from './grids-p8.controller.js';

// Phase 8 — G: review grid paging, row previewer, per-column answer language, folder → file groups, Improve-prompt.
// Register in AppModule imports. (Standalone tables and search_grid are in grids.controller.ts and @edura/ai.)
@Module({ imports: [GridsP7Module], controllers: [GridsP8Controller] })
export class GridsP8Module {}
