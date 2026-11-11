import { INTAKE_PUBLIC_MAX_FILE_BYTES } from '@edura/shared';

/** Team submissions: up to 10 files. The server enforces the same caps. */
export const INTAKE_MAX_FILES_CLIENT = 10;
export const INTAKE_MAX_FILE_BYTES_CLIENT = INTAKE_PUBLIC_MAX_FILE_BYTES;
