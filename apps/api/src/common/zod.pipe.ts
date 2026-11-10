import { BadRequestException, Body, Injectable, Query, type PipeTransform } from '@nestjs/common';
import type { ZodTypeAny } from 'zod';

/** Validates (and transforms, applying defaults) a value with a zod schema; 400 on failure. */
@Injectable()
export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema: ZodTypeAny) {}

  transform(value: unknown): unknown {
    const result = this.schema.safeParse(value ?? {});
    if (!result.success) {
      const issues = result.error.issues;
      const message = issues
        .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
        .join('; ');
      throw new BadRequestException({ statusCode: 400, message: message || 'Validation failed', details: issues });
    }
    return result.data;
  }
}

/** `@ZBody(Schema) body: z.infer<typeof Schema>` */
export const ZBody = (schema: ZodTypeAny) => Body(new ZodValidationPipe(schema));
/** `@ZQuery(Schema) query` */
export const ZQuery = (schema: ZodTypeAny) => Query(new ZodValidationPipe(schema));
