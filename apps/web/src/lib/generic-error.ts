/**
 * The translated "Something went wrong" used by the error helpers (errMsg / errText / errorMessage) when
 * they are called without an explicit fallback. `Providers` keeps it in sync with the active UI language.
 */
let genericError = 'Something went wrong';

export function setGenericError(text: string): void {
  if (text) genericError = text;
}

export function genericErrorText(): string {
  return genericError;
}
