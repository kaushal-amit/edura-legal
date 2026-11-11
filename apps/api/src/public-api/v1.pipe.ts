import { BadRequestException, Body, Injectable, type PipeTransform } from '@nestjs/common';
import type { z as z4 } from 'zod/v4';

/** Validates a body with a public (zod v4) schema; 400 `invalid_request` with the issues as details. */
@Injectable()
export class V1ValidationPipe implements PipeTransform {
  constructor(private readonly schema: z4.ZodType) {}

  transform(value: unknown): unknown {
    return parseV1(this.schema, value ?? {});
  }
}

export function parseV1<T extends z4.ZodType>(schema: T, value: unknown): z4.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({ path: i.path.map(String), message: i.message, code: i.code }));
    const message = issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
    throw new BadRequestException({ statusCode: 400, message: message || 'Validation failed', details: issues });
  }
  return result.data as z4.infer<T>;
}

/** `@V1Body(Schema) body: z4.infer<typeof Schema>` */
export const V1Body = (schema: z4.ZodType) => Body(new V1ValidationPipe(schema));
